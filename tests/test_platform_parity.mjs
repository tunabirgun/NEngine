#!/usr/bin/env node
/**
 * NEngine Cross-Platform Parity Verification Suite (Windows + macOS + Linux)
 *
 * Deterministically verifies Windows hardware profiling (NVIDIA RTX, AMD Radeon,
 * Intel Arc / UHD, CPU-only fallback), Apple Silicon preservation, Windows
 * Chrome/Chromium/Edge discovery & `where.exe` lookup, cross-platform font
 * directory lookup, FFmpeg concat quoting, `isMain` drive-letter case folding,
 * `pathToFileURL` dynamic ESM import, and Windows governor process-tree memory
 * and CPU accounting.
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  assertHardwareRenderer,
  buildChromeLaunchArgs,
  buildFontLookup,
  findChromeExecutable,
  formatConcatLine,
  getSystemFontDirs,
  isSameEntryFile,
  renameWithRetry,
} from '../src/capture/capture_sharded.mjs';
import {
  GiB,
  MiB,
  buildWindowsProcessTree,
  createSystemReadings,
  parseWindowsProcessSnapshot,
  parseWindowsSwapUsage,
  readWorkerMemoryBytes,
} from '../src/runtime/governor.js';
import {
  parseNvidiaSmiCsv,
  probeHardware,
  recommendSchedule,
} from '../src/runtime/silicon.js';
import { isSameScriptPath } from '../scripts/run_tests.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

let checks = 0;
const ok = (cond, msg) => {
  checks++;
  assert.ok(cond, msg);
};
const eq = (a, b, msg) => {
  checks++;
  assert.equal(a, b, msg);
};
const deepEq = (a, b, msg) => {
  checks++;
  assert.deepEqual(a, b, msg);
};

// ---------------------------------------------------------------------------
// 1. Windows Hardware Auto-Profiler (NVIDIA RTX, AMD, Intel Arc/UHD, CPU-only)
// ---------------------------------------------------------------------------
{
  // 1a. parseNvidiaSmiCsv: multi-GPU, whitespace, empty/invalid
  const parsed = parseNvidiaSmiCsv(
    'NVIDIA GeForce GTX 1650, 4096\r\nNVIDIA GeForce RTX 3060 Ti, 8192\n',
  );
  eq(parsed.length, 2, 'parseNvidiaSmiCsv parses multi-GPU CSV');
  eq(parsed[1].name, 'NVIDIA GeForce RTX 3060 Ti', 'parseNvidiaSmiCsv keeps GPU name');
  eq(parsed[1].vramMB, 8192, 'parseNvidiaSmiCsv parses VRAM in MiB');
  deepEq(parseNvidiaSmiCsv(''), [], 'parseNvidiaSmiCsv empty string returns []');
  deepEq(parseNvidiaSmiCsv(null), [], 'parseNvidiaSmiCsv null returns []');

  // 1b. Windows 11 x64 + i7-14700K (20P/28T) + 80 GB RAM + RTX 3060 Ti (8 GB)
  const rtx3060Ti = probeHardware({
    mock: {
      platform: 'win32',
      arch: 'x64',
      logicalCores: 28,
      memBytes: 80 * GiB,
      cpus: [{ model: 'Intel(R) Core(TM) i7-14700K' }],
    },
    nvidiaSmiReader: () => 'NVIDIA GeForce RTX 3060 Ti, 8192\n',
    windowsCimReader: () => ({
      cpu: [
        {
          Name: 'Intel(R) Core(TM) i7-14700K',
          NumberOfCores: 20,
          NumberOfLogicalProcessors: 28,
        },
      ],
      gpu: [
        {
          Name: 'Intel(R) UHD Graphics 770',
          AdapterRAM: 1073741824,
          AdapterCompatibility: 'Intel Corporation',
        },
        {
          Name: 'NVIDIA GeForce RTX 3060 Ti',
          AdapterRAM: 4293918720,
          AdapterCompatibility: 'NVIDIA',
        },
      ],
    }),
  });
  eq(rtx3060Ti.platform, 'win32', 'RTX 3060 Ti profile platform is win32');
  eq(rtx3060Ti.isAppleSilicon, false, 'Windows profile is not Apple Silicon');
  eq(rtx3060Ti.cpu.physicalCores, 20, 'Windows physical cores come from NumberOfCores');
  eq(rtx3060Ti.cpu.logicalCores, 28, 'Windows logical cores come from NumberOfLogicalProcessors');
  eq(rtx3060Ti.cpu.highPerfCores, 20, 'Windows highPerfCores uses physical cores');
  eq(rtx3060Ti.gpu.model, 'NVIDIA GeForce RTX 3060 Ti', 'RTX 3060 Ti GPU model detected');
  eq(rtx3060Ti.gpu.vendor, 'NVIDIA', 'RTX 3060 Ti vendor is NVIDIA');
  eq(rtx3060Ti.gpu.vramMB, 8192, 'RTX 3060 Ti VRAM comes from nvidia-smi (not 4 GB uint32 cap)');
  eq(rtx3060Ti.gpu.encoder, 'nvenc', 'RTX 3060 Ti encoder is nvenc');
  eq(rtx3060Ti.gpu.isDiscrete, true, 'RTX 3060 Ti marked discrete');
  ok(rtx3060Ti.mediaEngine.estimatedEncodeEngines >= 2, 'RTX 3060 Ti has >= 2 NVENC engines');
  ok(rtx3060Ti.mediaEngine.max4kShards >= 2, 'RTX 3060 Ti allows >= 2 4K shards');
  ok(rtx3060Ti.mediaEngine.max1080pShards >= 4, 'RTX 3060 Ti allows >= 4 1080p shards');

  const sched4k = recommendSchedule({ width: 3840, height: 2160, totalFrames: 1200, samples: 4, profile: rtx3060Ti });
  const sched1080 = recommendSchedule({ width: 1920, height: 1080, totalFrames: 1200, samples: 1, profile: rtx3060Ti });
  ok(sched4k.captureWorkers >= 2, `RTX 3060 Ti 4K schedule must not throttle to 1 (got ${sched4k.captureWorkers})`);
  ok(sched1080.captureWorkers >= 4, `RTX 3060 Ti 1080p schedule gets >= 4 workers (got ${sched1080.captureWorkers})`);

  // 1c. High-VRAM NVIDIA RTX 4090 (24 GB VRAM, 64 GB RAM, 16 physical / 32 logical)
  const rtx4090 = probeHardware({
    mock: { platform: 'win32', arch: 'x64', logicalCores: 32, memBytes: 64 * GiB },
    nvidiaSmiReader: () => 'NVIDIA GeForce RTX 4090, 24576\n',
    windowsCimReader: () => ({
      cpu: [{ Name: 'AMD Ryzen 9 7950X', NumberOfCores: 16, NumberOfLogicalProcessors: 32 }],
      gpu: [{ Name: 'NVIDIA GeForce RTX 4090', AdapterRAM: 4293918720, AdapterCompatibility: 'NVIDIA' }],
    }),
  });
  ok(rtx4090.mediaEngine.estimatedEncodeEngines >= 3, 'RTX 4090 has >= 3 encode engines');
  ok(rtx4090.mediaEngine.max4kShards >= 3, 'RTX 4090 scales 4K shards >= 3');
  ok(rtx4090.mediaEngine.max1080pShards >= 6, 'RTX 4090 scales 1080p shards >= 6');

  // 1d. Discrete AMD Radeon RX 7900 XTX via CIM (no nvidia-smi)
  const amdRx = probeHardware({
    mock: { platform: 'win32', arch: 'x64', logicalCores: 24, memBytes: 64 * GiB },
    nvidiaSmiReader: () => null,
    windowsCimReader: () => ({
      cpu: [{ Name: 'AMD Ryzen 9 7900X', NumberOfCores: 12, NumberOfLogicalProcessors: 24 }],
      gpu: [
        { Name: 'Microsoft Basic Display Adapter', AdapterRAM: 0, AdapterCompatibility: 'Microsoft' },
        { Name: 'AMD Radeon RX 7900 XTX', AdapterRAM: 4293918720, AdapterCompatibility: 'Advanced Micro Devices, Inc.' },
      ],
    }),
  });
  eq(amdRx.gpu.model, 'AMD Radeon RX 7900 XTX', 'AMD discrete GPU selected over basic adapter');
  eq(amdRx.gpu.vendor, 'AMD', 'AMD vendor detected');
  eq(amdRx.gpu.encoder, 'amf', 'AMD AMF encoder detected');
  eq(amdRx.gpu.isDiscrete, true, 'AMD RX 7900 XTX detected as discrete');
  ok(amdRx.mediaEngine.estimatedEncodeEngines >= 2, 'Discrete AMD has >= 2 encode engines');
  ok(amdRx.mediaEngine.max4kShards >= 1 && amdRx.mediaEngine.max1080pShards >= 2, 'Discrete AMD scales shards');

  // 1e. Intel Arc A770 (discrete QSV) vs Intel UHD Graphics 770 (integrated QSV)
  const intelArc = probeHardware({
    mock: { platform: 'win32', arch: 'x64', logicalCores: 16, memBytes: 32 * GiB },
    nvidiaSmiReader: () => null,
    windowsCimReader: () => ({
      cpu: [{ Name: 'Intel(R) Core(TM) i7-13700K', NumberOfCores: 16, NumberOfLogicalProcessors: 24 }],
      gpu: [{ Name: 'Intel(R) Arc(TM) A770 Graphics', AdapterRAM: 4293918720, AdapterCompatibility: 'Intel Corporation' }],
    }),
  });
  eq(intelArc.gpu.vendor, 'Intel', 'Intel Arc vendor detected');
  eq(intelArc.gpu.encoder, 'qsv', 'Intel Arc QSV encoder detected');
  eq(intelArc.gpu.isDiscrete, true, 'Intel Arc detected as discrete');
  ok(intelArc.mediaEngine.estimatedEncodeEngines >= 2, 'Intel Arc has >= 2 encode engines');

  const intelUhd = probeHardware({
    mock: { platform: 'win32', arch: 'x64', logicalCores: 8, memBytes: 16 * GiB },
    nvidiaSmiReader: () => null,
    windowsCimReader: () => ({
      cpu: [{ Name: 'Intel(R) Core(TM) i5-12400', NumberOfCores: 6, NumberOfLogicalProcessors: 12 }],
      gpu: [{ Name: 'Intel(R) UHD Graphics 730', AdapterRAM: 1073741824, AdapterCompatibility: 'Intel Corporation' }],
    }),
  });
  eq(intelUhd.gpu.vendor, 'Intel', 'Intel UHD vendor detected');
  eq(intelUhd.gpu.encoder, 'qsv', 'Intel UHD QSV encoder detected');
  eq(intelUhd.gpu.isDiscrete, false, 'Intel UHD detected as integrated');
  eq(intelUhd.mediaEngine.estimatedEncodeEngines, 1, 'Intel UHD has 1 encode engine');
  eq(intelUhd.mediaEngine.max4kShards, 1, 'Intel UHD caps 4K shards at 1');

  // 1f. Windows CPU-only / CIM unavailable fallback (graceful fallback to os.cpus())
  const cpuOnly = probeHardware({
    mock: {
      platform: 'win32',
      arch: 'x64',
      logicalCores: 8,
      memBytes: 16 * GiB,
      cpus: [{ model: 'Virtual CPU @ 3.0GHz' }],
    },
    nvidiaSmiReader: () => null,
    windowsCimReader: () => null,
  });
  eq(cpuOnly.cpu.brand, 'Virtual CPU @ 3.0GHz', 'CPU-only fallback keeps os.cpus() brand');
  eq(cpuOnly.cpu.physicalCores, 8, 'CPU-only fallback uses logicalCores for physicalCores');
  eq(cpuOnly.gpu.model, 'Generic GPU', 'CPU-only fallback reports Generic GPU');
  eq(cpuOnly.gpu.encoder, null, 'CPU-only fallback has no hardware encoder');
  eq(cpuOnly.mediaEngine.estimatedEncodeEngines, 0, 'CPU-only fallback has 0 encode engines');
  eq(cpuOnly.mediaEngine.max4kShards, 1, 'CPU-only fallback caps 4K at 1 shard');

  // 1g. Apple Silicon regression check (macOS path untouched)
  const macM5Pro = probeHardware({
    mock: {
      platform: 'darwin',
      arch: 'arm64',
      sysctl: {
        'machdep.cpu.brand_string': 'Apple M5 Pro',
        'hw.perflevel0.name': 'Super',
        'hw.perflevel0.physicalcpu': 6,
        'hw.perflevel1.name': 'Performance',
        'hw.perflevel1.physicalcpu': 9,
        'hw.physicalcpu': 15,
        'hw.logicalcpu': 15,
        'hw.memsize': 24 * GiB,
        'hw.memsize_usable': 23 * GiB,
      },
      displays: {
        SPDisplaysDataType: [
          {
            spdisplays_vendor: 'sppci_vendor_Apple',
            sppci_model: 'Apple M5 Pro',
            sppci_cores: '20',
            spdisplays_mtlgpufamilysupport: 'spdisplays_metal4',
          },
        ],
      },
    },
  });
  eq(macM5Pro.isAppleSilicon, true, 'Apple Silicon detection intact');
  eq(macM5Pro.cpu.isSuperPerformanceHybrid, true, 'M5+ Super+Performance hybrid intact');
  eq(macM5Pro.cpu.highPerfCores, 15, 'M5 Pro highPerfCores = 15');
  eq(macM5Pro.gpu.metalVersion, 'Metal 4', 'M5 Pro Metal 4 intact');
  eq(macM5Pro.mediaEngine.max4kShards, 2, 'M5 Pro 4K shards = 2');
  eq(macM5Pro.mediaEngine.max1080pShards, 4, 'M5 Pro 1080p shards = 4');
}

// ---------------------------------------------------------------------------
// 2. Windows Chrome / Chromium / Edge Discovery & `where.exe` Lookup
// ---------------------------------------------------------------------------
{
  const winEnv = {
    ProgramFiles: 'C:\\Program Files',
    'ProgramFiles(x86)': 'C:\\Program Files (x86)',
    LOCALAPPDATA: 'C:\\AppData\\Local',
  };

  // Priority order on win32
  const pfChrome = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
  const pf86Chrome = 'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe';
  const localChrome = 'C:\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe';
  const pfChromium = 'C:\\Program Files\\Chromium\\Application\\chrome.exe';
  const edge86 = 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
  const edge64 = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe';

  const expectPath = (present, want, label, extraEnv = {}, explicit = null) => {
    const presentSet = new Set(present);
    const found = findChromeExecutable(explicit, {
      platform: 'win32',
      env: { ...winEnv, ...extraEnv },
      exists: (p) => presentSet.has(p),
      exec: () => {
        throw new Error('should not invoke where.exe when candidate exists');
      },
    });
    eq(found, want, label);
  };

  expectPath([pfChrome, edge86], pfChrome, 'win32 prefers ProgramFiles Chrome over Edge');
  expectPath([pf86Chrome, edge86], pf86Chrome, 'win32 finds ProgramFiles(x86) Chrome');
  expectPath([localChrome, edge86], localChrome, 'win32 finds LOCALAPPDATA Chrome');
  expectPath([pfChromium, edge86], pfChromium, 'win32 finds ProgramFiles Chromium');
  expectPath([edge86], edge86, 'win32 falls back to ProgramFiles(x86) Edge');
  expectPath([edge64], edge64, 'win32 falls back to ProgramFiles Edge');
  expectPath(['D:\\Custom\\chrome.exe', pfChrome], 'D:\\Custom\\chrome.exe', 'win32 honors explicit path', {}, 'D:\\Custom\\chrome.exe');
  expectPath(['D:\\Env\\chrome.exe', pfChrome], 'D:\\Env\\chrome.exe', 'win32 honors NENGINE_CHROME_PATH', { NENGINE_CHROME_PATH: 'D:\\Env\\chrome.exe' });

  // where.exe fallback on win32 (never POSIX `which`)
  const whereCalls = [];
  const whereTarget = 'D:\\Tools\\Edge\\msedge.exe';
  const viaWhere = findChromeExecutable(null, {
    platform: 'win32',
    env: winEnv,
    exists: (p) => p === whereTarget,
    exec: (cmd, args) => {
      whereCalls.push({ cmd, bin: args[0] });
      if (args[0] === 'msedge.exe') return `C:\\Missing\\msedge.exe\r\n${whereTarget}\r\n`;
      throw new Error('not found');
    },
  });
  eq(viaWhere, whereTarget, 'win32 where.exe fallback resolves multi-line output');
  ok(whereCalls.every((c) => c.cmd === 'where.exe'), 'win32 lookup always invokes where.exe (never which)');
  deepEq(
    whereCalls.map((c) => c.bin),
    ['chrome.exe', 'chrome', 'chromium.exe', 'msedge.exe'],
    'win32 where.exe searches chrome.exe, chrome, chromium.exe, msedge.exe in order',
  );

  // POSIX `which` remains intact on Linux
  const whichCalls = [];
  const viaWhich = findChromeExecutable(null, {
    platform: 'linux',
    env: {},
    exists: (p) => p === '/opt/bin/chromium',
    exec: (cmd, args) => {
      whichCalls.push({ cmd, bin: args[0] });
      if (args[0] === 'chromium') return '/opt/bin/chromium\n';
      throw new Error('not found');
    },
  });
  eq(viaWhich, '/opt/bin/chromium', 'linux uses POSIX which lookup');
  ok(whichCalls.every((c) => c.cmd === 'which'), 'linux invokes which');
}

// ---------------------------------------------------------------------------
// 3. Cross-Platform Font Lookup (win32 / darwin / linux)
// ---------------------------------------------------------------------------
{
  const winDirs = getSystemFontDirs({
    platform: 'win32',
    env: { WINDIR: 'C:\\Windows', LOCALAPPDATA: 'C:\\AppData\\Local' },
  });
  deepEq(
    winDirs,
    ['C:\\Windows\\Fonts', 'C:\\AppData\\Local\\Microsoft\\Windows\\Fonts'],
    'win32 font dirs include %WINDIR%\\Fonts and %LOCALAPPDATA%\\Microsoft\\Windows\\Fonts',
  );

  const macDirs = getSystemFontDirs({ platform: 'darwin', env: {}, home: '/mockhome' });
  deepEq(macDirs, ['/mockhome/Library/Fonts', '/System/Library/Fonts'], 'darwin font dirs keep ~/Library/Fonts + /System/Library/Fonts');

  const linuxDirs = getSystemFontDirs({ platform: 'linux', env: {}, home: '/mockhome' });
  deepEq(linuxDirs, ['/usr/share/fonts', '/mockhome/.local/share/fonts'], 'linux font dirs include /usr/share/fonts + ~/.local/share/fonts');

  const winFontFile = 'C:\\Windows\\Fonts\\EBGaramond-VariableFont_wght.ttf';
  const winUserFont = 'C:\\AppData\\Local\\Microsoft\\Windows\\Fonts\\CustomSerif.otf';
  const mockFontSet = new Set([winFontFile, winUserFont]);
  const lookupWin = buildFontLookup(null, {
    platform: 'win32',
    env: { WINDIR: 'C:\\Windows', LOCALAPPDATA: 'C:\\AppData\\Local' },
    exists: (p) => mockFontSet.has(p),
    isFile: (p) => mockFontSet.has(p),
  });
  eq(lookupWin('EBGaramond.ttf'), winFontFile, 'win32 buildFontLookup resolves Garamond alias in C:\\Windows\\Fonts');
  eq(lookupWin('CustomSerif.otf'), winUserFont, 'win32 buildFontLookup resolves per-user Windows font');
  eq(lookupWin('..\\Windows\\Fonts\\evil.ttf'), null, 'buildFontLookup blocks backslash traversal');
  eq(lookupWin('../etc/passwd'), null, 'buildFontLookup blocks slash traversal');
}

// ---------------------------------------------------------------------------
// 4. FFmpeg Concat Escaping, `isMain` Case-Folding & `pathToFileURL`
// ---------------------------------------------------------------------------
{
  eq(
    formatConcatLine("C:\\Work\\Render's\\unit_0000000_0000240.mp4", 'win32'),
    "file 'C:/Work/Render'\\''s/unit_0000000_0000240.mp4'",
    'formatConcatLine converts Windows backslashes to forward slashes and escapes quotes',
  );
  eq(
    formatConcatLine("/var/render's/unit_0.mp4", 'darwin'),
    "file '/var/render'\\''s/unit_0.mp4'",
    'formatConcatLine preserves POSIX paths and escapes quotes',
  );

  ok(
    isSameScriptPath('c:\\Work\\NEngine\\scripts\\run_tests.mjs', 'C:\\work\\NEngine\\scripts\\run_tests.mjs', 'win32'),
    'run_tests isSameScriptPath is drive-letter / case invariant on win32',
  );
  ok(
    !isSameScriptPath('/Work/NEngine/scripts/run_tests.mjs', '/work/NEngine/scripts/run_tests.mjs', 'linux'),
    'run_tests isSameScriptPath stays case-sensitive on POSIX',
  );
  ok(
    isSameEntryFile('d:\\Repo\\src\\capture\\capture_sharded.mjs', 'D:\\repo\\src\\capture\\capture_sharded.mjs', 'win32'),
    'capture_sharded isSameEntryFile is case invariant on win32',
  );
  ok(
    !isSameEntryFile('/Repo/src/capture/capture_sharded.mjs', '/repo/src/capture/capture_sharded.mjs', 'darwin'),
    'capture_sharded isSameEntryFile stays case-sensitive on darwin',
  );

  // Dynamic import via pathToFileURL works on absolute filesystem paths across all OSes
  const runnerPath = path.join(REPO_ROOT, 'scripts', 'run_tests.mjs');
  const runnerUrl = pathToFileURL(runnerPath).href;
  ok(runnerUrl.startsWith('file://'), 'pathToFileURL produces file:// URL');
  const runnerMod = await import(runnerUrl);
  eq(runnerMod.DEFAULT_LIMIT_SECONDS, 20 * 60, 'dynamic import(pathToFileURL(...).href) loads module cleanly');
}

// ---------------------------------------------------------------------------
// 5. Windows Governor Process Tree, Working-Set Memory & Child CPU Accounting
// ---------------------------------------------------------------------------
{
  const cimJson = JSON.stringify([
    // Chrome root (pid 1000) -> GPU (1001) + Renderer (1002) -> Utility child (1003)
    { ProcessId: 1000, ParentProcessId: 500, WorkingSetSize: 150 * MiB, KernelModeTime: 5_000_000, UserModeTime: 15_000_000 },
    { ProcessId: 1001, ParentProcessId: 1000, WorkingSetSize: 400 * MiB, KernelModeTime: 10_000_000, UserModeTime: 50_000_000 },
    { ProcessId: 1002, ParentProcessId: 1000, WorkingSetSize: 350 * MiB, KernelModeTime: 10_000_000, UserModeTime: 40_000_000 },
    { ProcessId: 1003, ParentProcessId: 1002, WorkingSetSize: 100 * MiB, KernelModeTime: 2_000_000, UserModeTime: 8_000_000 },
    // Unrelated host process (pid 9999)
    { ProcessId: 9999, ParentProcessId: 1, WorkingSetSize: 4 * GiB, KernelModeTime: 999_000_000, UserModeTime: 999_000_000 },
  ]);

  const rows = parseWindowsProcessSnapshot(cimJson);
  eq(rows.length, 5, 'parseWindowsProcessSnapshot parses all 5 rows');
  eq(rows[0].cpuMs, 2000, 'KernelModeTime + UserModeTime converts 100-ns ticks to ms (20M / 10k = 2000 ms)');

  // Single-object JSON (PowerShell ConvertTo-Json omits [] for 1 item)
  const singleRow = parseWindowsProcessSnapshot(
    JSON.stringify({ ProcessId: 42, ParentProcessId: 1, WorkingSetSize: 64 * MiB, KernelModeTime: 0, UserModeTime: 10_000_000 }),
  );
  eq(singleRow.length, 1, 'parseWindowsProcessSnapshot handles single-object JSON');
  eq(singleRow[0].workingSetBytes, 64 * MiB, 'single-object WorkingSetSize parsed');
  deepEq(parseWindowsProcessSnapshot('not json'), [], 'parseWindowsProcessSnapshot handles malformed text');

  const treeRes = buildWindowsProcessTree([1000], rows);
  ok(treeRes !== null, 'buildWindowsProcessTree finds tree');
  deepEq([...treeRes.tree].sort((a, b) => a - b), [1000, 1001, 1002, 1003], 'tree includes root, children, and grandchild; excludes unrelated pid 9999');
  eq(treeRes.memoryBytes, 1000 * MiB, 'tree working-set sum is exact 1000 MiB');

  // readWorkerMemoryBytes on win32 with injectable probe
  const memBytes = await readWorkerMemoryBytes(1000, {
    platform: 'win32',
    winProcessReader: async () => cimJson,
  });
  eq(memBytes, 1000 * MiB, 'readWorkerMemoryBytes(win32) returns exact process-tree WorkingSet bytes');

  const memFallback = await readWorkerMemoryBytes(1000, {
    platform: 'win32',
    winProcessReader: async () => null,
  });
  eq(memFallback, null, 'readWorkerMemoryBytes(win32) falls back cleanly to null when probe unavailable');

  // createSystemReadings on win32 computes child CPU busy cores from CIM deltas
  let now = 10_000;
  let tickNum = 0;
  const snapshots = [
    // Initial seed at t=10_000 (gap=0 -> seeds prevWinChildCpu)
    [
      { ProcessId: 1000, ParentProcessId: 500, WorkingSetSize: 200 * MiB, KernelModeTime: 0, UserModeTime: 10_000_000 }, // 1000 ms
      { ProcessId: 1001, ParentProcessId: 1000, WorkingSetSize: 400 * MiB, KernelModeTime: 0, UserModeTime: 20_000_000 }, // 2000 ms
    ],
    // After 2000 ms wall time: pid 1000 used +1000 ms (0.5 core) and pid 1001 used +3000 ms (1.5 cores) -> 2.0 child busy cores!
    [
      { ProcessId: 1000, ParentProcessId: 500, WorkingSetSize: 200 * MiB, KernelModeTime: 0, UserModeTime: 20_000_000 }, // 2000 ms (+1000)
      { ProcessId: 1001, ParentProcessId: 1000, WorkingSetSize: 400 * MiB, KernelModeTime: 0, UserModeTime: 50_000_000 }, // 5000 ms (+3000)
    ],
  ];
  const readWinHost = createSystemReadings({
    platform: 'win32',
    childPids: () => [1000],
    clock: () => now,
    winProcessReader: async () => snapshots[Math.min(tickNum, snapshots.length - 1)],
    winSwapReader: async () => null,
  });
  const sample0 = await readWinHost();
  eq(sample0.swapSupported, false, 'win32 marks an unavailable pagefile probe as unsupported');
  eq(sample0.swapBytes, null, 'unavailable pagefile usage is distinct from zero usage');
  ok(sample0.pressure === 1 || sample0.pressure === 2 || sample0.pressure === 4 || sample0.pressure === null, 'win32 pressure is valid level');

  now += 2000;
  tickNum = 1;
  const sample1 = await readWinHost();
  ok(
    sample1.ownBusyCores >= 1.95 && sample1.ownBusyCores <= 2.5,
    `win32 ownBusyCores tracks child tree CPU deltas (~2.0 cores, got ${sample1.ownBusyCores?.toFixed(3)})`,
  );

  // 5b. Windows pagefile / swap usage parsing & live governor swap signal
  eq(
    parseWindowsSwapUsage(
      JSON.stringify({
        pageFiles: [
          { CurrentUsage: 128, AllocatedBaseSize: 4096 },
          { CurrentUsage: 64, AllocatedBaseSize: 2048 },
        ],
      }),
    ),
    192 * MiB,
    'parseWindowsSwapUsage sums multi-pagefile CurrentUsage (MiB -> bytes)',
  );
  eq(
    parseWindowsSwapUsage({ pageFiles: [{ CurrentUsage: 0, AllocatedBaseSize: 4096 }] }),
    0,
    'parseWindowsSwapUsage returns 0 bytes when pagefile exists with zero usage',
  );
  eq(
    parseWindowsSwapUsage({
      pageFiles: [],
      os: { SizeStoredInPagingFiles: 8_388_608, FreeSpaceInPagingFiles: 8_126_464 },
    }),
    262_144 * 1024,
    'parseWindowsSwapUsage falls back to Win32_OperatingSystem paging file fields (KiB -> bytes)',
  );
  eq(
    parseWindowsSwapUsage({
      os: {
        TotalVirtualMemorySize: 20_000_000,
        FreeVirtualMemory: 10_000_000,
        TotalVisibleMemorySize: 16_000_000,
        FreePhysicalMemory: 7_000_000,
      },
    }),
    1_000_000 * 1024,
    'parseWindowsSwapUsage falls back to virtual minus physical commit delta',
  );
  eq(parseWindowsSwapUsage('invalid'), null, 'parseWindowsSwapUsage returns null on invalid JSON');

  let swapMiB = 256;
  const readWinWithSwap = createSystemReadings({
    platform: 'win32',
    clock: () => now,
    winSwapReader: async () => ({ pageFiles: [{ CurrentUsage: swapMiB, AllocatedBaseSize: 8192 }] }),
  });
  const sSwap0 = await readWinWithSwap();
  eq(sSwap0.swapSupported, true, 'win32 readings mark swapSupported=true when pagefile probe succeeds');
  eq(sSwap0.swapBytes, 256 * MiB, 'win32 readings report exact pagefile usage in bytes');
  swapMiB = 384;
  const sSwap1 = await readWinWithSwap();
  eq(sSwap1.swapBytes, 384 * MiB, 'win32 readings observe pagefile growth');
}

// ---------------------------------------------------------------------------
// 6. Windows Hardware Renderer Enforcement, ANGLE Backend & Rename Retry
// ---------------------------------------------------------------------------
{
  // 6a. Hardware renderer enforcement on win32 & darwin
  for (const sw of [
    'ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)',
    'ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)',
    'llvmpipe (LLVM 17.0.6, 256 bits)',
  ]) {
    assert.throws(
      () => assertHardwareRenderer(sw, { platform: 'win32' }),
      /Hardware GPU renderer required on Windows/i,
      `win32 must refuse software renderer: ${sw}`,
    );
    checks++;
    const allowed = assertHardwareRenderer(sw, { platform: 'win32', allowSoftware: true });
    eq(allowed.ok, true, `win32 allows software renderer when allowSoftware=true: ${sw}`);
  }

  for (const hw of [
    'ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Ti Direct3D11 vs_5_0 ps_5_0)',
    'ANGLE (AMD, AMD Radeon RX 7900 XTX Direct3D11 vs_5_0 ps_5_0)',
    'ANGLE (Intel, Intel(R) Arc(TM) A770 Graphics Direct3D11 vs_5_0 ps_5_0)',
  ]) {
    const res = assertHardwareRenderer(hw, { platform: 'win32' });
    eq(res.ok, true, `win32 accepts hardware GPU renderer: ${hw}`);
  }

  assert.throws(
    () => assertHardwareRenderer('SwiftShader', { platform: 'darwin' }),
    /Apple Metal renderer required/i,
    'darwin still enforces Apple Metal renderer',
  );
  checks++;
  eq(
    assertHardwareRenderer('ANGLE (Apple, ANGLE Metal Renderer: Apple M5 Pro)', { platform: 'darwin' }).ok,
    true,
    'darwin accepts Apple Metal renderer',
  );

  // 6b. Windows ANGLE launch flags & override
  const winDefaultArgs = buildChromeLaunchArgs('C:\\Temp\\prof', 'http://127.0.0.1:1/p', {
    platform: 'win32',
    env: {},
  });
  ok(
    winDefaultArgs.includes('--use-gl=angle') && winDefaultArgs.includes('--use-angle=d3d11'),
    'win32 Chrome launch args default to --use-gl=angle --use-angle=d3d11',
  );
  const winEnvArgs = buildChromeLaunchArgs('C:\\Temp\\prof', 'http://127.0.0.1:1/p', {
    platform: 'win32',
    env: { NENGINE_ANGLE_BACKEND: 'vulkan' },
  });
  ok(
    winEnvArgs.includes('--use-angle=vulkan'),
    'win32 Chrome launch args honor NENGINE_ANGLE_BACKEND env override',
  );
  const winOptArgs = buildChromeLaunchArgs('C:\\Temp\\prof', 'http://127.0.0.1:1/p', {
    platform: 'win32',
    angleBackend: 'gl',
    env: { NENGINE_ANGLE_BACKEND: 'vulkan' },
  });
  ok(
    winOptArgs.includes('--use-angle=gl'),
    'explicit angleBackend option takes precedence over env',
  );
  const macArgs = buildChromeLaunchArgs('/tmp-prof', 'http://127.0.0.1:1/p', {
    platform: 'darwin',
    env: {},
  });
  ok(
    macArgs.includes('--use-gl=angle') && macArgs.includes('--use-angle=metal'),
    'darwin Chrome launch args stay --use-gl=angle --use-angle=metal',
  );

  // 6c. Windows renameWithRetry (transient EPERM/EBUSY recovery + locked-file error)
  const delays = [];
  let calls = 0;
  renameWithRetry('C:\\Work\\out.part.mp4', 'C:\\Work\\out.mp4', {
    platform: 'win32',
    maxRetries: 6,
    baseDelayMs: 50,
    sleepSync: (ms) => delays.push(ms),
    rename: () => {
      calls++;
      if (calls === 1) {
        const e = new Error('resource busy');
        e.code = 'EBUSY';
        throw e;
      }
      if (calls === 2) {
        const e = new Error('operation not permitted');
        e.code = 'EPERM';
        throw e;
      }
    },
  });
  eq(calls, 3, 'renameWithRetry retries EBUSY/EPERM on win32 until success');
  deepEq(delays, [50, 100], 'renameWithRetry uses linear 50 ms backoff');

  const exhaustDelays = [];
  let exhaustCalls = 0;
  let lockedErr = null;
  try {
    renameWithRetry('C:\\Work\\film.part.mp4', 'C:\\Work\\locked_film.mp4', {
      platform: 'win32',
      maxRetries: 3,
      baseDelayMs: 50,
      sleepSync: (ms) => exhaustDelays.push(ms),
      rename: () => {
        exhaustCalls++;
        const e = new Error('busy lock');
        e.code = 'EBUSY';
        throw e;
      },
    });
  } catch (err) {
    lockedErr = err;
  }
  eq(exhaustCalls, 4, 'renameWithRetry tries initial attempt + maxRetries');
  deepEq(exhaustDelays, [50, 100, 150], 'renameWithRetry sleeps between all retries');
  eq(lockedErr?.code, 'EBUSY', 'exhausted renameWithRetry preserves error code');
  ok(
    lockedErr?.message.includes('C:\\Work\\locked_film.mp4') && /locked destination/i.test(lockedErr.message),
    `exhausted renameWithRetry names locked destination file (got: ${lockedErr?.message})`,
  );

  // Non-retryable ENOENT fails immediately without sleeping
  let enoentCalls = 0;
  assert.throws(
    () =>
      renameWithRetry('C:\\Work\\missing.tmp', 'C:\\Work\\out.mp4', {
        platform: 'win32',
        sleepSync: () => {
          throw new Error('must not sleep on ENOENT');
        },
        rename: () => {
          enoentCalls++;
          const e = new Error('no such file');
          e.code = 'ENOENT';
          throw e;
        },
      }),
    (err) => err?.code === 'ENOENT',
    'renameWithRetry does not retry ENOENT on win32',
  );
  checks++;
  eq(enoentCalls, 1, 'ENOENT fails on attempt 1');

  // POSIX never retries EPERM
  let posixCalls = 0;
  assert.throws(
    () =>
      renameWithRetry('/a.tmp', '/a.mp4', {
        platform: 'darwin',
        sleepSync: () => {
          throw new Error('must not sleep on darwin');
        },
        rename: () => {
          posixCalls++;
          const e = new Error('perm');
          e.code = 'EPERM';
          throw e;
        },
      }),
    (err) => err?.code === 'EPERM',
    'renameWithRetry does not retry EPERM on darwin',
  );
  checks++;
  eq(posixCalls, 1, 'darwin EPERM fails on attempt 1');
}

console.log(`[nengine:platform_parity] PASS (${checks}/${checks} checks: win32 hardware profiler, Chrome/Edge discovery, fonts, concat/isMain/pathToFileURL, win32 governor tree/swap, GPU enforcement, ANGLE backend, renameWithRetry)`);
