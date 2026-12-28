/**
 * NEngine Self-Adjusting Concurrency & Memory Governor
 *
 * Adapts worker concurrency for headless captures and test runs without touching
 * anything that reaches pixels or the encoder.
 *
 * Algorithm & sources (MIT-clean rewrite, zero external packages):
 *   - TCP congestion control (additive increase, back off, hold with backoff):
 *     Chiu & Jain (1989) AIMD, Jacobson (1988) / RFC 6298 backoff, Brakmo &
 *     Peterson (1995) TCP Vegas, and Netflix `concurrency-limits` (`AIMDLimit`,
 *     `VegasLimit`, `Gradient2Limit`, Apache-2.0). Steps up by +1 when memory
 *     (with hysteresis margin), CPU, and pressure are clear; backs off by 1 on
 *     pressure, swap growth, reserve breach, or CPU contention; holds cooldown
 *     (120 s, doubling on repeat memory drops) and a memory barrier so it does
 *     not swing.
 *   - Gain probe: each capture +1 step is judged on 2 whole units per worker
 *     started after the new browser delivers, kept only for >= 20% fps gain
 *     (replayed over all 36 pairs of 23 December measurements).
 *   - Mutable pool cap: analogous to `p-queue` dynamic concurrency.
 *
 * Telemetry (every 2 s, monotonic `performance.now()`):
 *   - Free memory: `process.availableMemory()` (macOS Node < 23 supplements via
 *     `vm_stat`; Node >= 23 takes `Math.min` with `vm_stat`). Never `os.freemem()`.
 *   - Pressure: macOS `kern.memorystatus_vm_pressure_level` (1/2/4); Linux PSI
 *     (`some avg10 > 10` -> 2, `full avg10 > 5` -> 4); Windows free ratio
 *     (`< 10%` -> 2, `< 5%` -> 4). Linux/Windows thresholds are unmeasured design values.
 *   - Swap: macOS `vm.swapusage`, Linux `/proc/vmstat` `pswpout`, Windows CIM
 *     `Win32_PageFileUsage` (or `Win32_OperatingSystem` paging/virtual fallback).
 *   - Idle cores & own CPU share: `os.cpus()` and process-tree deltas (never `os.loadavg()`).
 */

const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node);
const _cp = IS_NODE ? await import('node:child_process') : null;
const _fs = IS_NODE ? await import('node:fs/promises') : null;
const _os = IS_NODE ? (await import('node:os')).default : null;
const _util = IS_NODE ? await import('node:util') : null;
const execFileAsync = _cp && _util ? _util.promisify(_cp.execFile) : null;
const readFile = _fs ? _fs.readFile : null;

export const GiB = 1024 ** 3;
export const MiB = 1024 ** 2;
export const DEFAULT_GAIN_THRESHOLD = 0.20;
export const DEFAULT_TICK_MS = 2000;
export const DEFAULT_COOLDOWN_MS = 120_000;
export const SWAP_WINDOW_MS = 10_000;
export const SWAP_GROWTH_LIMIT_BYTES = 64 * MiB;
export const CONTENTION_WINDOW_MS = 10_000;
export const GRACEFUL_DROP_SETTLE_MS = 10_000;
export const TEST_STEP_SETTLE_MS = 10_000;

const monoNow = () => performance.now();
const fmtGB = (bytes) => (bytes / GiB).toFixed(1);

/** Initial per-worker memory estimate: 0.75 GB + 0.14 GB per megapixel. */
export function estimateCaptureWorkerBytes(width, height) {
  const mp = (Math.max(1, Number(width) || 1920) * Math.max(1, Number(height) || 1080)) / 1e6;
  return Math.round((0.75 + 0.14 * mp) * GiB);
}

/** Untouched memory reserve: larger of 3 GB and 15% of total memory. */
export function reserveBytesFor(totalBytes) {
  return Math.max(3 * GiB, Math.round(0.15 * (Number(totalBytes) || 0)));
}

/** Combines macOS `process.availableMemory()` and `vm_stat`: Node < 23 max, Node >= 23 min. */
export function pickMacFreeBytes(availBytes, vmAvailBytes, nodeMajor = 25) {
  if (availBytes === null) return vmAvailBytes;
  if (vmAvailBytes === null) return availBytes;
  return nodeMajor < 23 ? Math.max(availBytes, vmAvailBytes) : Math.min(availBytes, vmAvailBytes);
}

/** Hysteresis margin above `reserve + need` required before stepping up. */
export function stepUpMarginFor(needBytes) {
  return Math.max(Math.round(0.5 * GiB), Math.round(0.25 * (Number(needBytes) || 0)));
}

export function parseMacSwapUsage(text) {
  const m = typeof text === 'string' && /\bused\s*=\s*([\d.]+)\s*([BKMGT])?/i.exec(text);
  const val = m ? Number(m[1]) : NaN;
  if (!Number.isFinite(val) || val < 0) return null;
  const mult = { T: 1024 ** 4, G: GiB, M: MiB, K: 1024, B: 1 }[(m[2] || 'B').toUpperCase()] ?? 1;
  return Math.round(val * mult);
}

export function parseMacVmStatAvailable(text) {
  if (typeof text !== 'string') return null;
  const pm = /page size of\s+(\d+)\s+bytes/i.exec(text);
  const pageSize = pm ? Number(pm[1]) : 16384;
  if (!Number.isFinite(pageSize) || pageSize <= 0) return null;
  const grab = (k) => Number(new RegExp(`${k}:\\s+(\\d+)`, 'i').exec(text)?.[1] || 0);
  const free = grab('Pages free');
  const inactive = grab('Pages inactive');
  const spec = grab('Pages speculative');
  return free === 0 && inactive === 0 ? null : (free + inactive + spec) * pageSize;
}

/** Unmeasured Linux PSI design thresholds: `some avg10 > 10` -> 2, `full avg10 > 5` -> 4. */
export function parseLinuxPsiMemory(text) {
  if (typeof text !== 'string') return null;
  const sm = /\bsome\b[^\n]*\bavg10=([\d.]+)/.exec(text);
  const fm = /\bfull\b[^\n]*\bavg10=([\d.]+)/.exec(text);
  if (!sm && !fm) return null;
  const some10 = sm ? Number(sm[1]) : 0;
  const full10 = fm ? Number(fm[1]) : 0;
  if (!Number.isFinite(some10) || !Number.isFinite(full10)) return null;
  return full10 > 5 ? 4 : some10 > 10 ? 2 : 1;
}

export function parseLinuxVmstatSwapout(text, pageSize = 4096) {
  const m = typeof text === 'string' && /^\s*pswpout\s+(\d+)/m.exec(text);
  const pages = m ? Number(m[1]) : NaN;
  return Number.isFinite(pages) && pages >= 0 ? pages * pageSize : null;
}

/**
 * Parses Windows pagefile / swap usage (bytes) from CIM `Win32_PageFileUsage`
 * (`CurrentUsage` in MiB) or fallback `Win32_OperatingSystem` paging/virtual fields (KiB).
 */
export function parseWindowsSwapUsage(raw) {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) && raw >= 0 ? Math.round(raw) : null;
  }
  let parsed = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== 'object') return null;

  const pageFiles = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed.pageFiles)
      ? parsed.pageFiles
      : parsed.pageFiles && typeof parsed.pageFiles === 'object'
        ? [parsed.pageFiles]
        : 'CurrentUsage' in parsed
          ? [parsed]
          : [];

  let sawPageFile = false;
  let pfUsedMiB = 0;
  for (const pf of pageFiles) {
    if (!pf || typeof pf !== 'object') continue;
    const cur = Number(pf.CurrentUsage);
    if (Number.isFinite(cur) && cur >= 0) {
      sawPageFile = true;
      pfUsedMiB += cur;
    }
  }
  if (sawPageFile) return Math.round(pfUsedMiB * MiB);

  const osObj = parsed.os && typeof parsed.os === 'object' ? parsed.os : parsed;
  const storedKiB = Number(osObj.SizeStoredInPagingFiles);
  const freePagingKiB = Number(osObj.FreeSpaceInPagingFiles);
  if (Number.isFinite(storedKiB) && storedKiB >= 0 && Number.isFinite(freePagingKiB) && freePagingKiB >= 0) {
    return Math.round(Math.max(0, storedKiB - freePagingKiB) * 1024);
  }

  const totalVirtKiB = Number(osObj.TotalVirtualMemorySize);
  const freeVirtKiB = Number(osObj.FreeVirtualMemory);
  const totalPhysKiB = Number(osObj.TotalVisibleMemorySize);
  const freePhysKiB = Number(osObj.FreePhysicalMemory);
  if (
    Number.isFinite(totalVirtKiB) && totalVirtKiB > 0 &&
    Number.isFinite(freeVirtKiB) && freeVirtKiB >= 0 &&
    Number.isFinite(totalPhysKiB) && totalPhysKiB > 0 &&
    Number.isFinite(freePhysKiB) && freePhysKiB >= 0
  ) {
    const usedCommitKiB = Math.max(0, totalVirtKiB - freeVirtKiB);
    const usedPhysKiB = Math.max(0, totalPhysKiB - freePhysKiB);
    return Math.round(Math.max(0, usedCommitKiB - usedPhysKiB) * 1024);
  }
  return null;
}

async function defaultReadWindowsSwapBytes() {
  if (!IS_NODE || !execFileAsync) return null;
  const script =
    'try { ' +
    '$pf = @(Get-CimInstance Win32_PageFileUsage | Select-Object CurrentUsage,AllocatedBaseSize); ' +
    '$os = Get-CimInstance Win32_OperatingSystem | Select-Object SizeStoredInPagingFiles,FreeSpaceInPagingFiles,TotalVirtualMemorySize,FreeVirtualMemory,TotalVisibleMemorySize,FreePhysicalMemory; ' +
    '@{ pageFiles = $pf; os = $os } | ConvertTo-Json -Depth 3 -Compress ' +
    "} catch { '' }";
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 2000, maxBuffer: 2 * MiB, windowsHide: true },
    );
    return parseWindowsSwapUsage(stdout);
  } catch {
    return null;
  }
}

function readCpuSnapshot() {
  const cpus = _os?.cpus?.();
  if (!Array.isArray(cpus) || cpus.length === 0) return null;
  let total = 0;
  let idle = 0;
  for (const { times: t } of cpus) {
    total += t.user + t.nice + t.sys + t.idle + t.irq;
    idle += t.idle;
  }
  return { count: cpus.length, total, idle };
}

async function readLinuxContainerTotalBytes() {
  const hostTotal = _os ? _os.totalmem() : 0;
  if (!readFile) return hostTotal;
  for (const file of ['/sys/fs/cgroup/memory.max', '/sys/fs/cgroup/memory/memory.limit_in_bytes']) {
    try {
      const raw = (await readFile(file, 'utf8')).trim();
      const n = raw && raw !== 'max' ? Number(raw) : NaN;
      if (Number.isFinite(n) && n > 0 && n < hostTotal) return n;
    } catch {}
  }
  return hostTotal;
}

/**
 * Parses PowerShell/CIM `Win32_Process` JSON output (`ProcessId`, `ParentProcessId`,
 * `WorkingSetSize`, `KernelModeTime`, `UserModeTime`) into normalized rows.
 */
export function parseWindowsProcessSnapshot(raw) {
  let parsed = raw;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return [];
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      return [];
    }
  }
  const list = Array.isArray(parsed) ? parsed : parsed && typeof parsed === 'object' ? [parsed] : [];
  const rows = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const pid = Number(item.ProcessId ?? item.pid);
    const ppid = Number(item.ParentProcessId ?? item.ppid ?? 0);
    if (!Number.isInteger(pid) || pid <= 0 || !Number.isInteger(ppid) || ppid < 0) continue;
    const ws = Number(item.WorkingSetSize ?? item.workingSetBytes ?? 0);
    const workingSetBytes = Number.isFinite(ws) && ws > 0 ? Math.round(ws) : 0;
    const kTicks = Number(item.KernelModeTime ?? 0);
    const uTicks = Number(item.UserModeTime ?? 0);
    // Win32_Process KernelModeTime / UserModeTime are in 100-ns ticks (1e-4 ms).
    const cpuMs = Number.isFinite(item.cpuMs)
      ? Math.max(0, Number(item.cpuMs))
      : (Number.isFinite(kTicks) && kTicks > 0 ? kTicks : 0) / 10_000 +
        (Number.isFinite(uTicks) && uTicks > 0 ? uTicks : 0) / 10_000;
    rows.push({ pid, ppid, workingSetBytes, cpuMs });
  }
  return rows;
}

/**
 * Walks parent->child links from `rootPids` over Windows process rows, returning
 * the transitive tree set, combined working-set memory in bytes, and per-PID CPU ms.
 */
export function buildWindowsProcessTree(rootPids, rows) {
  const roots = rootPids.filter((p) => Number.isInteger(p) && p > 0);
  if (roots.length === 0 || !Array.isArray(rows) || rows.length === 0) return null;
  const tree = new Set(roots);
  for (let grew = true; grew;) {
    grew = false;
    for (const row of rows) {
      if (tree.has(row.ppid) && !tree.has(row.pid)) {
        tree.add(row.pid);
        grew = true;
      }
    }
  }
  let memoryBytes = 0;
  let matched = 0;
  const cpuMsByPid = new Map();
  for (const row of rows) {
    if (!tree.has(row.pid)) continue;
    matched++;
    memoryBytes += row.workingSetBytes;
    cpuMsByPid.set(row.pid, row.cpuMs);
  }
  if (matched === 0) return null;
  return {
    tree,
    rows,
    memoryBytes: memoryBytes > 0 ? memoryBytes : null,
    cpuMsByPid,
  };
}

async function defaultReadWindowsProcesses() {
  if (!IS_NODE || !execFileAsync) return null;
  try {
    const { stdout } = await execFileAsync(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        'Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime | ConvertTo-Json -Compress',
      ],
      { timeout: 2500, maxBuffer: 8 * MiB, windowsHide: true },
    );
    return parseWindowsProcessSnapshot(stdout);
  } catch {
    return null;
  }
}

async function readProcessTree(rootPids, col, { platform = IS_NODE ? process.platform : 'browser', winProcessReader = null } = {}) {
  const roots = rootPids.filter((p) => Number.isInteger(p) && p > 0);
  if (!IS_NODE || roots.length === 0) return null;
  if (platform === 'win32') {
    const raw = typeof winProcessReader === 'function' ? await winProcessReader() : await defaultReadWindowsProcesses();
    const rows = Array.isArray(raw) && raw.length > 0 && typeof raw[0]?.workingSetBytes === 'number'
      ? raw
      : parseWindowsProcessSnapshot(raw);
    return buildWindowsProcessTree(roots, rows);
  }
  if (!execFileAsync) return null;
  const { stdout } = await execFileAsync('ps', ['-Ao', `pid=,ppid=,${col}=`], { timeout: 1500, maxBuffer: 8 * MiB });
  const rows = [];
  for (const line of stdout.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)/.exec(line);
    if (m) rows.push([Number(m[1]), Number(m[2]), Number(m[3])]);
  }
  const tree = new Set(roots);
  for (let grew = true; grew;) {
    grew = false;
    for (const [pid, ppid] of rows) {
      if (tree.has(ppid) && !tree.has(pid)) { tree.add(pid); grew = true; }
    }
  }
  return { tree, rows };
}

/** Best-effort memory footprint (bytes) of a process tree (`footprint` on macOS, CIM WorkingSet on Windows, `ps` RSS fallback). */
export async function readWorkerMemoryBytes(rootPid, options = {}) {
  const platform = options.platform ?? (IS_NODE ? process.platform : 'browser');
  try {
    const res = await readProcessTree([rootPid], 'rss', {
      platform,
      winProcessReader: options.winProcessReader ?? null,
    });
    if (!res) return null;
    if (platform === 'win32') {
      return res.memoryBytes ?? null;
    }
    if (platform === 'darwin') {
      try {
        const args = [...res.tree].flatMap((p) => ['-p', String(p)]);
        const { stdout } = await execFileAsync('footprint', args, { timeout: 2000, maxBuffer: 8 * MiB })
          .catch((e) => ({ stdout: e?.stdout || '' }));
        const mults = { GB: GiB, MB: MiB, KB: 1024, B: 1 };
        let total = 0;
        for (const m of stdout.matchAll(/\[(\d+)\][^\n]*Footprint:\s+([\d.]+)\s+(B|KB|MB|GB)/gi)) {
          const v = Number(m[2]) * (mults[m[3].toUpperCase()] ?? 1);
          if (Number.isFinite(v)) total += v;
        }
        if (total > 0) return Math.round(total);
      } catch {}
    }
    let rssKiB = 0;
    for (const [pid, , rss] of res.rows) if (res.tree.has(pid)) rssKiB += rss;
    return rssKiB > 0 ? rssKiB * 1024 : null;
  } catch {
    return null;
  }
}

/** Live host readings on a monotonic clock (Node built-ins + platform probes). */
export function createSystemReadings({
  platform = IS_NODE ? process.platform : 'browser',
  childPids = null,
  clock = monoNow,
  winProcessReader = null,
  winSwapReader = null,
} = {}) {
  let prevCpu = readCpuSnapshot();
  let prevCpuAt = clock();
  let cachedIdle = null;
  let cachedBusy = null;
  let prevNodeCpu = IS_NODE && typeof process.cpuUsage === 'function' ? process.cpuUsage() : null;
  let prevOwnAt = clock();
  let prevWinChildCpu = new Map();
  let cachedOwnBusy = 0;
  const nodeMajor = IS_NODE ? Number(String(process.versions?.node || '22').split('.')[0]) || 22 : 0;

  return async function readHost() {
    if (!IS_NODE || !_os) {
      return {
        totalBytes: null, freeBytes: null, pressure: null, swapBytes: null,
        swapSupported: false, idleCores: null, busyCores: null, ownBusyCores: null,
      };
    }

    const totalBytes = platform === 'linux' ? await readLinuxContainerTotalBytes() : _os.totalmem();
    let freeBytes = null;
    try {
      const avail = typeof process.availableMemory === 'function' ? process.availableMemory() : NaN;
      if (Number.isFinite(avail) && avail >= 0) freeBytes = avail;
    } catch {}

    let pressure = null;
    let swapBytes = null;
    let swapSupported = platform !== 'win32';

    if (platform === 'darwin') {
      try {
        const { stdout } = await execFileAsync(
          'sysctl', ['-n', 'kern.memorystatus_vm_pressure_level', 'vm.swapusage'], { timeout: 1500 },
        );
        const [pLine, sLine] = stdout.trim().split(/\r?\n/);
        const pVal = Number(pLine);
        if (pVal === 1 || pVal === 2 || pVal === 4) pressure = pVal;
        if (sLine) swapBytes = parseMacSwapUsage(sLine);
      } catch {}
      // Node < 23 libuv reports free-only pages on macOS -> supplement via vm_stat.
      // Node >= 23 takes the smaller, careful value between availableMemory and vm_stat.
      if (nodeMajor < 23 || freeBytes === null || (totalBytes > 0 && freeBytes < totalBytes * 0.2)) {
        try {
          const { stdout } = await execFileAsync('vm_stat', [], { timeout: 1500 });
          const vmAvail = parseMacVmStatAvailable(stdout);
          if (vmAvail !== null) freeBytes = pickMacFreeBytes(freeBytes, vmAvail, nodeMajor);
        } catch {}
      }
    } else if (platform === 'linux') {
      try { pressure = parseLinuxPsiMemory(await readFile('/proc/pressure/memory', 'utf8')); } catch {}
      try { swapBytes = parseLinuxVmstatSwapout(await readFile('/proc/vmstat', 'utf8')); } catch {}
    } else if (platform === 'win32') {
      if (freeBytes !== null && totalBytes > 0) {
        const ratio = freeBytes / totalBytes;
        pressure = ratio < 0.05 ? 4 : ratio < 0.10 ? 2 : 1;
      }
      try {
        const rawSwap = typeof winSwapReader === 'function'
          ? await winSwapReader()
          : await defaultReadWindowsSwapBytes();
        const parsedSwap = parseWindowsSwapUsage(rawSwap);
        if (parsedSwap !== null) {
          swapBytes = parsedSwap;
          swapSupported = true;
        }
      } catch {}
    }

    const nowAt = clock();
    const cpuGap = nowAt - prevCpuAt;
    if (cpuGap <= 0 || cpuGap > 10_000) {
      prevCpu = readCpuSnapshot();
      prevCpuAt = nowAt;
      cachedIdle = null;
      cachedBusy = null;
    } else if (cachedIdle === null || cpuGap >= 500) {
      const curCpu = readCpuSnapshot();
      if (prevCpu && curCpu && curCpu.count === prevCpu.count) {
        const dt = curCpu.total - prevCpu.total;
        const di = Math.max(0, curCpu.idle - prevCpu.idle);
        if (dt > 0) {
          cachedIdle = (di / dt) * curCpu.count;
          cachedBusy = ((dt - di) / dt) * curCpu.count;
        }
      }
      prevCpu = curCpu;
      prevCpuAt = nowAt;
    }

    const ownGap = nowAt - prevOwnAt;
    if (ownGap <= 0 || ownGap > 10_000) {
      prevNodeCpu = typeof process.cpuUsage === 'function' ? process.cpuUsage() : null;
      prevOwnAt = nowAt;
      prevWinChildCpu = new Map();
      cachedOwnBusy = 0;
      if (platform === 'win32') {
        try {
          const roots = typeof childPids === 'function' ? childPids() : [];
          const res = roots?.length
            ? await readProcessTree(roots, 'cpu', { platform, winProcessReader })
            : null;
          if (res?.cpuMsByPid) prevWinChildCpu = res.cpuMsByPid;
        } catch {}
      }
    } else if (ownGap >= 500) {
      const nowCpu = typeof process.cpuUsage === 'function' ? process.cpuUsage() : null;
      const nodeBusy = nowCpu && prevNodeCpu
        ? ((nowCpu.user - prevNodeCpu.user) + (nowCpu.system - prevNodeCpu.system)) / 1000 / ownGap
        : 0;
      let childBusy = 0;
      try {
        const roots = typeof childPids === 'function' ? childPids() : [];
        if (platform === 'win32') {
          const res = roots?.length
            ? await readProcessTree(roots, 'cpu', { platform, winProcessReader })
            : null;
          const nextMap = new Map();
          if (res?.cpuMsByPid) {
            for (const [pid, cpuMs] of res.cpuMsByPid.entries()) {
              nextMap.set(pid, cpuMs);
              if (prevWinChildCpu.has(pid)) {
                const deltaMs = Math.max(0, cpuMs - prevWinChildCpu.get(pid));
                childBusy += deltaMs / ownGap;
              }
            }
          }
          prevWinChildCpu = nextMap;
        } else {
          const res = roots?.length ? await readProcessTree(roots, 'pcpu', { platform }) : null;
          if (res) for (const [pid, , pcpu] of res.rows) if (res.tree.has(pid)) childBusy += pcpu / 100;
        }
      } catch {}
      prevNodeCpu = nowCpu;
      prevOwnAt = nowAt;
      cachedOwnBusy = Math.max(0, nodeBusy + childBusy);
    }

    return {
      totalBytes, freeBytes, pressure, swapBytes, swapSupported,
      idleCores: cachedIdle, busyCores: cachedBusy, ownBusyCores: cachedOwnBusy,
    };
  };
}

function parseReading(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const nonNeg = (v) => (v == null ? null : Number.isFinite(v) && v >= 0 ? v : NaN);
  const totalBytes = raw.totalBytes == null ? null : Number.isFinite(raw.totalBytes) && raw.totalBytes > 0 ? raw.totalBytes : NaN;
  const freeBytes = nonNeg(raw.freeBytes);
  const swapBytes = nonNeg(raw.swapBytes);
  const idleCores = nonNeg(raw.idleCores);
  const busyCores = nonNeg(raw.busyCores);
  const ownBusyCores = nonNeg(raw.ownBusyCores);
  const pressure = raw.pressure == null ? null : (raw.pressure === 1 || raw.pressure === 2 || raw.pressure === 4 ? raw.pressure : NaN);
  if ([totalBytes, freeBytes, swapBytes, idleCores, busyCores, ownBusyCores, pressure].some(Number.isNaN)) return null;
  if (freeBytes !== null && totalBytes !== null && freeBytes > totalBytes) return null;
  return { totalBytes, freeBytes, pressure, swapBytes, swapSupported: raw.swapSupported !== false, idleCores, busyCores, ownBusyCores };
}

function validateOptions({ kind, maxOpt, initialOpt, needBytesOpt, gainThreshold, tickMs }) {
  if (kind !== 'capture' && kind !== 'tests') throw new RangeError(`governor kind must be 'capture' or 'tests' (got ${kind})`);
  if (maxOpt != null && (!Number.isInteger(maxOpt) || maxOpt < 1)) throw new RangeError(`governor max must be a positive integer (got ${maxOpt})`);
  if (initialOpt != null && (!Number.isInteger(initialOpt) || initialOpt < 1)) throw new RangeError(`governor initial must be a positive integer (got ${initialOpt})`);
  if (needBytesOpt != null && (!Number.isFinite(needBytesOpt) || needBytesOpt <= 0)) throw new RangeError(`governor needBytes must be a positive finite number (got ${needBytesOpt})`);
  if (!Number.isFinite(gainThreshold) || gainThreshold < 0) throw new RangeError(`governor gainThreshold must be a finite number >= 0 (got ${gainThreshold})`);
  if (!Number.isFinite(tickMs) || tickMs < 0) throw new RangeError(`governor tickMs must be a finite number >= 0 (got ${tickMs})`);
}

/** Creates a self-adjusting concurrency governor (rule + 2 s timer; starts no workers). */
export function createGovernor({
  kind = 'capture',
  max: maxOpt = null,
  initial: initialOpt = null,
  needBytes: initialNeedBytes = null,
  fixed = false,
  waitForDelivery = false,
  readings = null,
  log = (line) => console.log(line),
  clock = null,
  gainThreshold = DEFAULT_GAIN_THRESHOLD,
  tickMs = DEFAULT_TICK_MS,
  onUrgentDrop = null,
  onChange = null,
  childPids = null,
} = {}) {
  validateOptions({ kind, maxOpt, initialOpt, needBytesOpt: initialNeedBytes, gainThreshold, tickMs });

  const isTests = kind === 'tests';
  const cores = _os ? (typeof _os.availableParallelism === 'function' ? _os.availableParallelism() : _os.cpus()?.length || 1) : 1;
  const max = maxOpt ?? (isTests ? Math.max(1, cores - 2) : 4);
  const baseNeedBytes = initialNeedBytes ?? (isTests ? Math.round(0.6 * GiB) : Math.round(0.95 * GiB));
  const rawClock = typeof clock === 'function' ? clock : monoNow;
  const readHost = typeof readings === 'function' ? readings : createSystemReadings({ childPids });
  const idleMin = isTests ? 1.5 : 1.0;
  const sleepGapMs = Math.max(10_000, tickMs * 5);

  let workers = Math.min(max, initialOpt ?? (isTests ? Math.max(1, Math.floor(cores / 2)) : 1));
  let needBytes = baseNeedBytes;
  let needPeakAt = null;
  let windowPeakBytes = 0;
  let pending = Infinity;
  let stopped = false;
  let inFlightPromise = null;

  let steadyFps = null;
  let baseFrames = 0;
  let baseSeconds = 0;
  let baseReports = 0;
  let judging = null;

  let cooldownUntil = 0;
  let cooldownSnap = null;
  let memBarrier = null;
  let memFailCount = 0;
  let quietSince = null;
  let lastStepUpFree = null;
  let lastDropAt = -Infinity;
  let lastStepAt = -Infinity;

  const swapHistory = [];
  let lowIdleSince = null;
  let lastReading = null;
  const decisions = [];

  // Monotonic clock wrapper: immune to backward jumps and flags laptop sleep gaps.
  let lastRawTime = null;
  let monoTime = 0;
  let wakeReset = false;

  function resetWindows(newRaw = null) {
    swapHistory.length = 0;
    lowIdleSince = null;
    quietSince = null;
    baseFrames = 0; baseSeconds = 0; baseReports = 0;
    if (cooldownSnap) { cooldownSnap.memGoodTicks = 0; cooldownSnap.cpuGoodTicks = 0; }
    if (judging && judging.armedRaw !== null && newRaw !== null) {
      judging.armedRaw = newRaw; judging.reports = 0; judging.frames = 0; judging.seconds = 0;
    }
    lastReading = null;
  }

  function sampleClock({ advanceOnBack = Math.max(tickMs, 1), rebaseHint = null } = {}) {
    const raw = Number(rawClock());
    if (!Number.isFinite(raw)) return { t: monoTime, raw: lastRawTime ?? 0 };
    if (lastRawTime === null) {
      lastRawTime = raw;
      monoTime = raw;
      return { t: monoTime, raw };
    }
    const delta = raw - lastRawTime;
    lastRawTime = raw;
    if (delta < 0) {
      monoTime += advanceOnBack;
      wakeReset = true;
      const rebased = Number.isFinite(rebaseHint) ? Math.min(raw, rebaseHint) : raw;
      resetWindows(rebased);
      return { t: monoTime, raw };
    }
    monoTime += delta;
    if (delta > sleepGapMs) {
      wakeReset = true;
      resetWindows(raw);
    }
    return { t: monoTime, raw };
  }

  function emitDecision(from, to, detail, { urgent = false } = {}) {
    if (from === to) return;
    const clean = String(detail ?? '').split(/\r?\n/)[0].trim().slice(0, 200);
    const line = `[nengine:governor] ${from} -> ${to} workers: ${clean}`;
    decisions.push(line);
    if (typeof log === 'function') log(line);
    if (urgent && typeof onUrgentDrop === 'function') onUrgentDrop({ from, to, reason: clean });
    if (typeof onChange === 'function') onChange({ from, to, reason: clean, urgent });
  }

  const hostCoresOf = (r) => (r?.idleCores != null ? r.idleCores + (r.ownBusyCores ?? 0) : null);

  function enterHold(t, r, { retiredOne = false, forMemory = false, failedWorkers = null } = {}) {
    let holdMs = DEFAULT_COOLDOWN_MS;
    const reserve = r?.totalBytes != null ? reserveBytesFor(r.totalBytes) : 0;
    const baseFree = r?.freeBytes ?? null;
    if (forMemory && failedWorkers != null) {
      quietSince = null;
      memFailCount = memBarrier && memBarrier.atWorkers <= failedWorkers ? memFailCount + 1 : 1;
      holdMs = DEFAULT_COOLDOWN_MS * Math.min(4, 2 ** (memFailCount - 1));
      const margin = stepUpMarginFor(needBytes);
      const baseBar = Math.max(reserve, baseFree ?? 0) + needBytes + margin;
      const prevBar = memBarrier && memBarrier.atWorkers <= failedWorkers ? memBarrier.minFree + margin : 0;
      const attemptBar = memFailCount >= 2 && lastStepUpFree != null ? lastStepUpFree + margin : 0;
      memBarrier = { atWorkers: failedWorkers, minFree: Math.max(baseBar, prevBar, attemptBar) };
    }
    cooldownUntil = t + holdMs;
    const postFree = baseFree != null ? baseFree + (retiredOne ? needBytes : 0) : null;
    const floorFree = reserve > 0 ? reserve + needBytes : 0;
    cooldownSnap = {
      snapFree: postFree != null ? Math.max(floorFree, postFree) : floorFree > 0 ? floorFree : null,
      snapHostCores: hostCoresOf(r),
      memGoodTicks: 0,
      cpuGoodTicks: 0,
      allowEarlyBreak: !(forMemory && memFailCount >= 2),
    };
  }

  function isHolding(t, r) {
    if (t >= cooldownUntil) {
      cooldownSnap = null;
      return false;
    }
    if (!cooldownSnap || !cooldownSnap.allowEarlyBreak || !r) return true;
    const better = (cur, prev) => cur != null && prev != null && prev > 0 && cur - prev >= prev / 3;
    cooldownSnap.memGoodTicks = better(r.freeBytes, cooldownSnap.snapFree) ? cooldownSnap.memGoodTicks + 1 : 0;
    cooldownSnap.cpuGoodTicks = better(hostCoresOf(r), cooldownSnap.snapHostCores) ? cooldownSnap.cpuGoodTicks + 1 : 0;
    if (cooldownSnap.memGoodTicks >= 2 || cooldownSnap.cpuGoodTicks >= 2) {
      cooldownUntil = 0;
      cooldownSnap = null;
      return false;
    }
    return true;
  }

  function swapGrowth(t, r) {
    if (r.swapSupported === false) return { known: true, bytes: 0 };
    if (r.swapBytes === null) return { known: false, bytes: null };
    swapHistory.push({ t, bytes: r.swapBytes });
    while (swapHistory.length > 1 && swapHistory[0].t < t - SWAP_WINDOW_MS) swapHistory.shift();
    return { known: true, bytes: Math.max(0, r.swapBytes - swapHistory[0].bytes) };
  }

  function hostContended(t, r) {
    if (
      r.idleCores === null || r.busyCores === null || r.ownBusyCores === null ||
      !(r.idleCores < 0.5 && r.busyCores > 0 && r.ownBusyCores < (2 / 3) * r.busyCores)
    ) {
      lowIdleSince = null;
      return false;
    }
    if (lowIdleSince === null) {
      lowIdleSince = t;
      return false;
    }
    return t - lowIdleSince >= CONTENTION_WINDOW_MS;
  }

  function backOff(t, r, reason, { urgent = false, forMemory = false } = {}) {
    if (workers <= 1) return workers;
    const from = workers;
    workers = from - 1;
    judging = null;
    lastDropAt = t;
    lowIdleSince = null;
    enterHold(t, r, { retiredOne: true, forMemory, failedWorkers: from });
    emitDecision(from, workers, reason, { urgent });
    return workers;
  }

  function evaluateReading(raw) {
    if (stopped) return workers;
    const clk = sampleClock();
    if (wakeReset) {
      wakeReset = false;
      return workers;
    }
    const r = parseReading(raw);
    if (!r) return workers;

    const t = clk.t;
    lastReading = r;
    const reserve = r.totalBytes !== null ? reserveBytesFor(r.totalBytes) : null;
    const swap = swapGrowth(t, r);
    const contended = hostContended(t, r);

    const isMemQuiet =
      r.pressure === 1 &&
      swap.known && swap.bytes <= SWAP_GROWTH_LIMIT_BYTES &&
      (reserve === null || r.freeBytes === null || r.freeBytes >= reserve);
    if (!isMemQuiet) {
      quietSince = null;
    } else {
      if (quietSince === null) quietSince = t;
      // Expire memory barrier & backoff after two quiet cooldowns (240 s) without pressure.
      if (memBarrier && t - quietSince >= DEFAULT_COOLDOWN_MS * 2) {
        memBarrier = null;
        memFailCount = 0;
        cooldownUntil = 0;
        cooldownSnap = null;
      }
    }

    // 1. Critical pressure (level 4): drop youngest worker at once.
    if (r.pressure === 4) {
      return backOff(
        t, r,
        `critical memory pressure (level 4, ${r.freeBytes != null ? `${fmtGB(r.freeBytes)} GB free` : 'free unknown'}), dropping youngest worker at once`,
        { urgent: true, forMemory: true },
      );
    }

    // 2. Back off by one after running unit: pressure 2, swap > 64 MB / 10 s, under reserve, or CPU contended.
    const forMemory =
      r.pressure === 2 ||
      (swap.known && swap.bytes > SWAP_GROWTH_LIMIT_BYTES) ||
      (r.freeBytes !== null && reserve !== null && r.freeBytes < reserve);
    const dropReason =
      r.pressure === 2
        ? `memory pressure warning (level 2${r.freeBytes != null ? `, ${fmtGB(r.freeBytes)} GB free` : ''})`
        : swap.known && swap.bytes > SWAP_GROWTH_LIMIT_BYTES
          ? `swap grew ${Math.round(swap.bytes / MiB)} MB in 10 s`
          : r.freeBytes !== null && reserve !== null && r.freeBytes < reserve
            ? `${fmtGB(r.freeBytes)} GB free is under reserve ${fmtGB(reserve)} GB`
            : contended
              ? `other work needs the machine (${r.idleCores.toFixed(1)} idle cores, own ${r.ownBusyCores.toFixed(1)}/${r.busyCores.toFixed(1)} busy)`
              : null;

    if (dropReason) {
      return t - lastDropAt >= GRACEFUL_DROP_SETTLE_MS ? backOff(t, r, dropReason, { forMemory }) : workers;
    }

    // 3. Additive increase (+1) when clear and above reserve + need + hysteresis margin.
    if (workers >= max || pending <= workers || judging !== null || isHolding(t, r)) return workers;
    if (
      r.freeBytes === null || reserve === null || r.pressure !== 1 ||
      !swap.known || swap.bytes > 0 || r.idleCores === null || r.idleCores < idleMin
    ) {
      return workers;
    }
    if (r.freeBytes - needBytes - stepUpMarginFor(needBytes) <= reserve) return workers;
    if (memBarrier && workers + 1 >= memBarrier.atWorkers && r.freeBytes < memBarrier.minFree) return workers;
    if (!isTests && !fixed && steadyFps === null) return workers;
    if ((isTests || fixed) && t - lastStepAt < TEST_STEP_SETTLE_MS) return workers;

    const from = workers;
    workers = from + 1;
    lastStepUpFree = r.freeBytes;
    if (!isTests && !fixed) {
      judging = {
        from, to: workers, armedRaw: waitForDelivery ? null : clk.raw,
        baselineFps: steadyFps, targetReports: 2 * workers, reports: 0, frames: 0, seconds: 0,
      };
      emitDecision(from, workers, `${fmtGB(r.freeBytes)} GB free, need ${fmtGB(needBytes)}, reserve ${fmtGB(reserve)}; ${steadyFps.toFixed(1)} frames/s`);
    } else {
      lastStepAt = t;
      emitDecision(from, workers, `${fmtGB(r.freeBytes)} GB free, need ${fmtGB(needBytes)}, reserve ${fmtGB(reserve)}; ${r.idleCores.toFixed(1)} idle cores`);
    }
    return workers;
  }

  function tick() {
    if (stopped) return workers;
    if (inFlightPromise) return inFlightPromise;
    let res;
    try { res = readHost(); } catch { return workers; }
    if (res && typeof res.then === 'function') {
      inFlightPromise = res.then((r) => evaluateReading(r)).catch(() => workers).finally(() => { inFlightPromise = null; });
      return inFlightPromise;
    }
    return evaluateReading(res);
  }

  function workerDelivered() {
    if (stopped || !judging || judging.armedRaw !== null) return;
    judging.armedRaw = sampleClock().raw;
  }

  function report({ frames = 0, seconds = 0, bytes = null, startedAt = null, warmup = false } = {}) {
    if (stopped) return;
    const hint = Number.isFinite(startedAt) ? startedAt : null;
    const t = sampleClock({ rebaseHint: hint }).t;
    if (Number.isFinite(bytes) && bytes > 0) {
      if (bytes >= needBytes) {
        needBytes = bytes;
        needPeakAt = t;
        windowPeakBytes = 0;
      } else {
        if (needPeakAt === null) needPeakAt = t;
        windowPeakBytes = Math.max(windowPeakBytes, bytes);
        if (t - needPeakAt >= DEFAULT_COOLDOWN_MS) {
          needBytes = Math.max(baseNeedBytes, Math.round((needBytes + windowPeakBytes) / 2));
          needPeakAt = t;
          windowPeakBytes = 0;
        }
      }
    }
    if (isTests || fixed || warmup || !(frames > 0 && seconds > 0)) return;

    if (judging !== null) {
      if (judging.armedRaw === null) return;
      if (hint !== null && hint < judging.armedRaw) return;
      judging.reports++;
      judging.frames += frames;
      judging.seconds += seconds;
      if (judging.reports >= judging.targetReports) {
        const newFps = judging.to * (judging.frames / judging.seconds);
        const gain = (newFps - judging.baselineFps) / Math.max(1e-6, judging.baselineFps);
        const judged = judging;
        judging = null;
        if (gain >= gainThreshold) {
          steadyFps = newFps;
          if (memBarrier && judged.to >= memBarrier.atWorkers) {
            memBarrier = null;
            memFailCount = 0;
          }
        } else {
          const from = workers;
          workers = Math.max(1, judged.from);
          steadyFps = judged.baselineFps;
          enterHold(t, lastReading, { retiredOne: true });
          emitDecision(
            from, workers,
            `${newFps.toFixed(1)} against ${judged.baselineFps.toFixed(1)} frames/s, ${Math.round(gain * 100)} % is not worth ${fmtGB(needBytes)} GB`,
          );
        }
      }
      return;
    }

    baseFrames += frames;
    baseSeconds += seconds;
    baseReports++;
    if (baseReports >= workers) {
      steadyFps = workers * (baseFrames / baseSeconds);
      baseFrames = 0;
      baseSeconds = 0;
      baseReports = 0;
    }
  }

  function stepDown(reason = 'worker failed') {
    return stopped ? workers : backOff(sampleClock().t, lastReading, reason);
  }

  function setPending(count) {
    pending = Math.max(0, Number(count) || 0);
  }

  /**
   * Preflight memory check before launching workers:
   *   - capture: waits up to 60 s (monotonic) until 1 worker fits above reserve, then throws `INSUFFICIENT_MEMORY`.
   *   - tests: single non-throwing check capping initial jobs to what fits above reserve.
   */
  async function waitUntilFits({
    timeoutMs = 60_000,
    pollMs = tickMs,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  } = {}) {
    const startMs = sampleClock({ advanceOnBack: pollMs }).t;
    while (true) {
      let raw = null;
      try { raw = await readHost(); } catch { raw = null; }
      const r = parseReading(raw);
      if (!r || r.freeBytes === null || r.totalBytes === null) return workers;
      lastReading = r;
      const reserve = reserveBytesFor(r.totalBytes);

      if (isTests) {
        const cap = r.pressure >= 2 ? 1 : Math.max(1, Math.floor((r.freeBytes - reserve) / needBytes));
        if (cap < workers) {
          const from = workers;
          workers = cap;
          emitDecision(
            from, workers,
            r.pressure >= 2
              ? `memory pressure (level ${r.pressure}, ${fmtGB(r.freeBytes)} GB free)`
              : `${fmtGB(r.freeBytes)} GB free, need ${fmtGB(needBytes)}, reserve ${fmtGB(reserve)}`,
          );
        }
        return workers;
      }

      if (r.pressure !== 4 && r.freeBytes - needBytes >= reserve) {
        if (fixed && max > 1 && r.pressure === 1) {
          const cap = Number.isFinite(pending) ? Math.min(max, Math.max(1, pending)) : max;
          const fit = Math.max(1, Math.min(cap, Math.floor((r.freeBytes - reserve) / needBytes)));
          if (fit !== workers) {
            const from = workers;
            workers = fit;
            emitDecision(from, workers, `${fmtGB(r.freeBytes)} GB free, need ${fmtGB(needBytes)}, reserve ${fmtGB(reserve)}; fixed limit ${max}`);
          }
        }
        return workers;
      }

      if (sampleClock({ advanceOnBack: pollMs }).t - startMs >= timeoutMs) {
        const headroom = Math.max(0, r.freeBytes - reserve);
        const maxMp = Math.max(0, (headroom / GiB - 0.75) / 0.14);
        const advice = maxMp >= 1.5
          ? `about ${maxMp.toFixed(1)} MP (e.g. 1080x1440) would fit in ${fmtGB(headroom)} GB above reserve`
          : `only ${fmtGB(headroom)} GB fits above reserve (need at least ${fmtGB(reserve + needBytes)} GB free for one worker)`;
        const err = new Error(
          `Not enough memory for even one worker after ${Math.round(timeoutMs / 1000)} s: ` +
            `${fmtGB(r.freeBytes)} GB free, need ${fmtGB(needBytes)} GB, reserve ${fmtGB(reserve)} GB` +
            `${r.pressure === 4 ? ' (pressure level 4)' : ''}; ${advice}`,
        );
        err.code = 'INSUFFICIENT_MEMORY';
        err.freeBytes = r.freeBytes;
        err.needBytes = needBytes;
        err.reserveBytes = reserve;
        throw err;
      }
      await sleep(pollMs);
    }
  }

  let timer = null;
  if (clock === null && tickMs > 0) {
    timer = setInterval(() => { void tick(); }, tickMs);
    timer.unref?.();
  }
  function stop() {
    stopped = true;
    if (timer) { clearInterval(timer); timer = null; }
  }

  return {
    allowed: () => workers, report, workerDelivered, tick, stepDown, setPending, waitUntilFits, stop,
    get decisions() { return decisions; },
    state: () => ({
      workers, max, needBytes, steadyFps,
      judging: judging ? { ...judging } : null,
      cooldownUntil, memBarrier: memBarrier ? { ...memBarrier } : null, lastReading,
    }),
  };
}
