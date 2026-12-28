/**
 * NEngine Cross-Platform Hardware Auto-Profiler & Adaptive Parallel Scheduler
 *
 * Probes macOS Apple Silicon sysctl performance clusters (M1..M4 Performance+Efficiency
 * and M5+ Super+Performance), unified memory, GPU core counts, and Metal generation
 * via system_profiler; probes Windows discrete/integrated GPUs, VRAM, CPU physical vs
 * logical topology, and NVENC/AMF/QSV media engines via nvidia-smi and CIM; with
 * graceful fallback to os.cpus() / os.totalmem() on Linux or when probes are absent.
 */

const IS_NODE = typeof process !== 'undefined' && Boolean(process.versions?.node);
const _childProcess = IS_NODE ? await import('node:child_process') : null;
const _os = IS_NODE ? (await import('node:os')).default : null;
const execFileSync = _childProcess ? _childProcess.execFileSync : null;

const GIB = 1024 ** 3;
let _cachedProfile = null;

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj)) {
      deepFreeze(value);
    }
  }
  return obj;
}

function defaultReadSysctl(key) {
  if (!execFileSync) return null;
  try {
    return execFileSync('sysctl', ['-n', key], {
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return null;
  }
}

function defaultReadDisplayProfile() {
  if (!execFileSync) return null;
  try {
    const raw = execFileSync('system_profiler', ['SPDisplaysDataType', '-json'], {
      encoding: 'utf8',
      timeout: 4500,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function defaultReadNvidiaSmi() {
  if (!execFileSync) return null;
  try {
    return execFileSync(
      'nvidia-smi',
      ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'],
      {
        encoding: 'utf8',
        timeout: 2000,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      },
    ).trim();
  } catch {
    return null;
  }
}

function defaultReadWindowsCim() {
  if (!execFileSync) return null;
  const script =
    'try { ' +
    '$cpu = @(Get-CimInstance Win32_Processor | Select-Object Name,NumberOfCores,NumberOfLogicalProcessors); ' +
    '$gpu = @(Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM,AdapterCompatibility); ' +
    '@{ cpu = $cpu; gpu = $gpu } | ConvertTo-Json -Depth 4 -Compress ' +
    "} catch { '' }";
  try {
    const raw = execFileSync(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        encoding: 'utf8',
        timeout: 3500,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      },
    ).trim();
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/**
 * Parses `nvidia-smi --query-gpu=name,memory.total --format=csv,noheader,nounits` output.
 */
export function parseNvidiaSmiCsv(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const gpus = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const lastComma = trimmed.lastIndexOf(',');
    if (lastComma <= 0) continue;
    const name = trimmed.slice(0, lastComma).trim();
    const vramMB = parsePositiveInt(trimmed.slice(lastComma + 1).trim(), 0);
    if (name) gpus.push({ name, vramMB });
  }
  return gpus;
}

function normalizeCimList(val) {
  if (!val) return [];
  return Array.isArray(val) ? val : [val];
}

function isVirtualWindowsAdapter(name) {
  return /\b(microsoft basic|remote display|parsec|virtual|hyper-v|rdp|citrix|vmware|vbox|indirect display)\b/i.test(
    name,
  );
}

function classifyWindowsGpu(name, adapterCompat = '', vramMB = 0) {
  const combined = `${name} ${adapterCompat}`;
  if (/\b(nvidia|geforce|quadro|rtx|gtx|tesla|titan)\b/i.test(combined)) {
    return {
      model: name,
      vendor: 'NVIDIA',
      vramMB,
      vramGB: vramMB > 0 ? Number((vramMB / 1024).toFixed(2)) : 0,
      encoder: 'nvenc',
      isDiscrete: true,
    };
  }
  if (/\b(amd|radeon|ati)\b/i.test(combined)) {
    const discreteModel =
      /\b(rx\s*\d|pro\s*w|firepro|vega|radeon\s*(?:vii|r[579]|hd\s*\d{4})|xt\b|xtx\b)\b/i.test(name);
    const integratedHint = /\bradeon(?:\(tm\))?\s+graphics\b/i.test(name) && !discreteModel;
    return {
      model: name,
      vendor: 'AMD',
      vramMB,
      vramGB: vramMB > 0 ? Number((vramMB / 1024).toFixed(2)) : 0,
      encoder: 'amf',
      isDiscrete: discreteModel || (!integratedHint && vramMB >= 3072),
    };
  }
  if (/\bintel\b/i.test(combined)) {
    const isArc = /\barc\b/i.test(name);
    return {
      model: name,
      vendor: 'Intel',
      vramMB,
      vramGB: vramMB > 0 ? Number((vramMB / 1024).toFixed(2)) : 0,
      encoder: 'qsv',
      isDiscrete: isArc,
    };
  }
  return {
    model: name,
    vendor: 'Unknown',
    vramMB,
    vramGB: vramMB > 0 ? Number((vramMB / 1024).toFixed(2)) : 0,
    encoder: null,
    isDiscrete: false,
  };
}

function extractWindowsGpuInfo(nvidiaRaw, cimData, fallbackBrand) {
  const nvidiaGpus = parseNvidiaSmiCsv(nvidiaRaw);
  if (nvidiaGpus.length > 0) {
    nvidiaGpus.sort((a, b) => b.vramMB - a.vramMB);
    const best = classifyWindowsGpu(nvidiaGpus[0].name, 'NVIDIA', nvidiaGpus[0].vramMB);
    return {
      ...best,
      cores: 0,
      metalVersion: null,
      metalMajor: null,
      isAppleGpu: false,
    };
  }

  const cimGpus = normalizeCimList(cimData?.gpu)
    .map((entry) => {
      const name = String(entry?.Name || '').trim();
      if (!name) return null;
      const compat = String(entry?.AdapterCompatibility || '').trim();
      const ramBytes = Number(entry?.AdapterRAM);
      const vramMB =
        Number.isFinite(ramBytes) && ramBytes > 0 ? Math.round(ramBytes / (1024 * 1024)) : 0;
      return { ...classifyWindowsGpu(name, compat, vramMB), virtual: isVirtualWindowsAdapter(name) };
    })
    .filter(Boolean);

  if (cimGpus.length > 0) {
    const rank = (g) => {
      if (g.virtual) return 0;
      if (g.vendor === 'NVIDIA') return 5;
      if (g.isDiscrete && g.vendor === 'AMD') return 4;
      if (g.isDiscrete && g.vendor === 'Intel') return 3;
      if (g.encoder) return 2;
      return 1;
    };
    cimGpus.sort((a, b) => rank(b) - rank(a) || b.vramMB - a.vramMB);
    const { virtual: _ignored, ...best } = cimGpus[0];
    if (!_ignored) {
      return {
        ...best,
        cores: 0,
        metalVersion: null,
        metalMajor: null,
        isAppleGpu: false,
      };
    }
  }

  return {
    model: fallbackBrand || 'Generic GPU',
    cores: 0,
    metalVersion: null,
    metalMajor: null,
    isAppleGpu: false,
    vendor: 'Unknown',
    vramMB: 0,
    vramGB: 0,
    encoder: null,
    isDiscrete: false,
  };
}

function extractWindowsCpuTopology(cimData) {
  const procs = normalizeCimList(cimData?.cpu);
  let physicalCores = 0;
  let logicalCores = 0;
  let brand = null;
  for (const p of procs) {
    if (!p || typeof p !== 'object') continue;
    if (!brand && typeof p.Name === 'string' && p.Name.trim()) {
      brand = p.Name.trim();
    }
    physicalCores += parsePositiveInt(p.NumberOfCores, 0);
    logicalCores += parsePositiveInt(p.NumberOfLogicalProcessors, 0);
  }
  return { physicalCores, logicalCores, brand };
}

function computeWindowsMediaEngineProfile(gpu, usableGB, physicalCores) {
  const ramCap4k = Math.max(1, Math.floor(usableGB / 6));
  const ramCap1080p = Math.max(1, Math.floor(usableGB / 3));
  const coreCap4k = Math.max(1, Math.floor(physicalCores / 3));
  const coreCap1080p = Math.max(1, Math.floor(physicalCores / 1.5));
  const vramGB = gpu?.vramMB > 0 ? gpu.vramMB / 1024 : 0;

  if (gpu?.encoder === 'nvenc') {
    const dualNvencModel =
      /\b(4090|4080|4070\s*ti|5090|5080|5070\s*ti|a6000|a5000|l40|h100|a100)\b/i.test(
        gpu.model || '',
      );
    const estimatedEncodeEngines = dualNvencModel || vramGB >= 16 ? 3 : 2;
    const vramCap4k = vramGB >= 16 ? 4 : vramGB >= 10 ? 3 : vramGB >= 6 || vramGB === 0 ? 2 : 1;
    const vramCap1080p = vramGB >= 12 ? 6 : vramGB >= 6 || vramGB === 0 ? 4 : vramGB >= 4 ? 3 : 2;
    return {
      estimatedEncodeEngines,
      max4kShards: Math.max(1, Math.min(4, vramCap4k, ramCap4k, coreCap4k)),
      max1080pShards: Math.max(1, Math.min(6, vramCap1080p, ramCap1080p, coreCap1080p)),
    };
  }

  if (gpu?.encoder === 'amf') {
    if (gpu.isDiscrete) {
      const vramCap4k = vramGB >= 12 ? 3 : vramGB >= 6 || vramGB === 0 ? 2 : 1;
      const vramCap1080p = vramGB >= 12 ? 4 : vramGB >= 6 || vramGB === 0 ? 3 : 2;
      return {
        estimatedEncodeEngines: 2,
        max4kShards: Math.max(1, Math.min(3, vramCap4k, ramCap4k, coreCap4k)),
        max1080pShards: Math.max(1, Math.min(4, vramCap1080p, ramCap1080p, coreCap1080p)),
      };
    }
    return {
      estimatedEncodeEngines: 1,
      max4kShards: 1,
      max1080pShards: Math.max(1, Math.min(2, ramCap1080p, coreCap1080p)),
    };
  }

  if (gpu?.encoder === 'qsv') {
    if (gpu.isDiscrete) {
      const vramCap4k = vramGB >= 12 ? 3 : vramGB >= 6 || vramGB === 0 ? 2 : 1;
      const vramCap1080p = vramGB >= 8 || vramGB === 0 ? 4 : 3;
      return {
        estimatedEncodeEngines: 2,
        max4kShards: Math.max(1, Math.min(3, vramCap4k, ramCap4k, coreCap4k)),
        max1080pShards: Math.max(1, Math.min(4, vramCap1080p, ramCap1080p, coreCap1080p)),
      };
    }
    return {
      estimatedEncodeEngines: 1,
      max4kShards: 1,
      max1080pShards: Math.max(1, Math.min(2, Math.floor(usableGB / 4))),
    };
  }

  return {
    estimatedEncodeEngines: 0,
    max4kShards: 1,
    max1080pShards: Math.max(1, Math.min(2, Math.floor(usableGB / 4))),
  };
}

function parsePositiveInt(value, fallback = 0) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

function parseAppleChipMeta(brand = '') {
  const match = /\bApple\s+M(\d+)\s*(Ultra|Max|Pro)?\b/i.exec(brand);
  if (!match) {
    return {
      isAppleSilicon: false,
      generation: null,
      tier: 'generic',
    };
  }
  const generation = Number(match[1]);
  const tier = (match[2] || 'base').toLowerCase();
  return {
    isAppleSilicon: true,
    generation,
    tier,
  };
}

function parseMetalVersion(rawFlag) {
  if (typeof rawFlag !== 'string' || !rawFlag) {
    return { metalVersion: null, metalMajor: null };
  }
  const m = /metal\s*(\d+)/i.exec(rawFlag);
  if (!m) return { metalVersion: rawFlag, metalMajor: null };
  const major = Number(m[1]);
  return { metalVersion: `Metal ${major}`, metalMajor: major };
}

function extractGpuInfo(displayJson, fallbackBrand) {
  const displays = displayJson?.SPDisplaysDataType;
  if (Array.isArray(displays) && displays.length > 0) {
    const preferred =
      displays.find((d) => /apple/i.test(String(d.spdisplays_vendor || d.sppci_model || ''))) ||
      displays[0];
    const model = String(preferred.sppci_model || preferred._name || fallbackBrand || 'Unknown GPU');
    const cores = parsePositiveInt(preferred.sppci_cores, 0);
    const { metalVersion, metalMajor } = parseMetalVersion(
      preferred.spdisplays_mtlgpufamilysupport || preferred.spdisplays_metal,
    );
    const isAppleGpu =
      /apple/i.test(String(preferred.spdisplays_vendor || '')) || /apple/i.test(model);
    return { model, cores, metalVersion, metalMajor, isAppleGpu };
  }
  return {
    model: fallbackBrand || 'Generic GPU',
    cores: 0,
    metalVersion: null,
    metalMajor: null,
    isAppleGpu: false,
  };
}

function computeMediaEngineProfile(isAppleSilicon, tier, gpuCores, usableGB) {
  if (!isAppleSilicon) {
    return {
      estimatedEncodeEngines: 0,
      max4kShards: 1,
      max1080pShards: Math.max(1, Math.min(2, Math.floor(usableGB / 4))),
    };
  }
  if (tier === 'ultra') {
    return {
      estimatedEncodeEngines: 4,
      max4kShards: Math.max(1, Math.min(4, Math.floor(usableGB / 6))),
      max1080pShards: Math.max(1, Math.min(6, Math.floor(usableGB / 3))),
    };
  }
  if (tier === 'max') {
    return {
      estimatedEncodeEngines: 2,
      max4kShards: Math.max(1, Math.min(3, Math.floor(usableGB / 6))),
      max1080pShards: Math.max(1, Math.min(4, Math.floor(usableGB / 3))),
    };
  }
  if (tier === 'pro') {
    // Pro Media Engine + UMA bandwidth cap: max 2 concurrent 4K VideoToolbox shards, 4 at 1080p.
    return {
      estimatedEncodeEngines: 1,
      max4kShards: Math.max(1, Math.min(2, gpuCores >= 12 ? 2 : 1)),
      max1080pShards: Math.max(1, Math.min(4, gpuCores >= 12 ? 4 : 2)),
    };
  }
  // Base Apple Silicon (M1..M5 base)
  return {
    estimatedEncodeEngines: 1,
    max4kShards: 1,
    max1080pShards: Math.max(1, Math.min(2, usableGB >= 14 ? 2 : 1)),
  };
}

/**
 * Probes host CPU topology, memory, GPU cores/VRAM, and hardware media engines.
 *
 * Accepts optional `{ refresh, mock, sysctlReader, displayReader, nvidiaSmiReader, windowsCimReader }`
 * for deterministic testing across M1..M5+, Windows discrete/integrated GPUs, and Linux profiles.
 */
export function probeHardware(options = {}) {
  const hasCustom = Boolean(
    options.mock ||
      options.sysctlReader ||
      options.displayReader ||
      options.nvidiaSmiReader ||
      options.windowsCimReader,
  );
  if (!hasCustom && !options.refresh && _cachedProfile) {
    return _cachedProfile;
  }

  const mock = options.mock || null;
  const platform = mock?.platform ?? (IS_NODE ? process.platform : 'browser');
  const arch = mock?.arch ?? (IS_NODE ? process.arch : 'unknown');
  const isDarwin = platform === 'darwin';
  const isWindows = platform === 'win32';

  const readSysctl =
    options.sysctlReader ||
    (mock?.sysctl ? (k) => (mock.sysctl[k] != null ? String(mock.sysctl[k]) : null) : null) ||
    (isDarwin ? defaultReadSysctl : () => null);

  const readDisplay =
    options.displayReader ||
    (mock?.displays !== undefined ? () => mock.displays : null) ||
    (isDarwin ? defaultReadDisplayProfile : () => null);

  const readNvidiaSmi =
    options.nvidiaSmiReader ||
    (mock?.nvidiaSmi !== undefined ? () => mock.nvidiaSmi : null) ||
    (isWindows ? defaultReadNvidiaSmi : () => null);

  const readWindowsCim =
    options.windowsCimReader ||
    (mock?.windowsCim !== undefined ? () => mock.windowsCim : null) ||
    (isWindows ? defaultReadWindowsCim : () => null);

  const osCpuList = mock?.cpus ?? (_os ? _os.cpus() : []);
  const fallbackLogical =
    mock?.logicalCores ??
    (_os
      ? typeof _os.availableParallelism === 'function'
        ? _os.availableParallelism()
        : osCpuList.length || 1
      : typeof navigator !== 'undefined' && Number.isFinite(navigator.hardwareConcurrency)
        ? navigator.hardwareConcurrency
        : 4);
  const fallbackMemBytes =
    mock?.memBytes ??
    (_os
      ? _os.totalmem()
      : (typeof navigator !== 'undefined' && Number.isFinite(navigator.deviceMemory)
          ? navigator.deviceMemory
          : 8) * GIB);

  const winCim = isWindows ? readWindowsCim() : null;
  const winCpu = isWindows ? extractWindowsCpuTopology(winCim) : null;

  const brand =
    readSysctl('machdep.cpu.brand_string') ||
    winCpu?.brand ||
    osCpuList?.[0]?.model ||
    `${platform}-${arch}`;

  const perfLevel0Name = readSysctl('hw.perflevel0.name');
  const perfLevel0Cores = parsePositiveInt(readSysctl('hw.perflevel0.physicalcpu'), 0);
  const perfLevel1Name = readSysctl('hw.perflevel1.name');
  const perfLevel1Cores = parsePositiveInt(readSysctl('hw.perflevel1.physicalcpu'), 0);
  const physicalCores = parsePositiveInt(
    readSysctl('hw.physicalcpu') || mock?.physicalCores || winCpu?.physicalCores,
    fallbackLogical,
  );
  const logicalCores = parsePositiveInt(
    readSysctl('hw.logicalcpu') || winCpu?.logicalCores,
    fallbackLogical,
  );

  const totalBytes = parsePositiveInt(readSysctl('hw.memsize'), fallbackMemBytes);
  const usableBytes = parsePositiveInt(readSysctl('hw.memsize_usable'), Math.floor(totalBytes * 0.96));
  const totalGB = Number((totalBytes / GIB).toFixed(2));
  const usableGB = Number((usableBytes / GIB).toFixed(2));

  const chipMeta = parseAppleChipMeta(brand);
  const isAppleSilicon =
    chipMeta.isAppleSilicon || (isDarwin && arch === 'arm64' && /apple/i.test(brand));
  const isSuperPerformanceHybrid =
    perfLevel0Name === 'Super' && perfLevel1Name === 'Performance';

  let highPerfCores;
  let efficiencyCores;
  if (isSuperPerformanceHybrid) {
    // M5+ architecture: Super cores + Performance cores are all high-throughput compute cores.
    highPerfCores = perfLevel0Cores + perfLevel1Cores;
    efficiencyCores = 0;
  } else if (perfLevel0Cores > 0) {
    // M1..M4 architecture: Performance + Efficiency clusters.
    highPerfCores = perfLevel0Cores;
    efficiencyCores = perfLevel1Cores;
  } else {
    highPerfCores = Math.max(1, physicalCores);
    efficiencyCores = 0;
  }

  const gpu = isWindows
    ? extractWindowsGpuInfo(readNvidiaSmi(), winCim, null)
    : extractGpuInfo(readDisplay(), isAppleSilicon ? brand : null);
  const mediaEngine = isWindows
    ? computeWindowsMediaEngineProfile(gpu, usableGB, physicalCores)
    : computeMediaEngineProfile(
        isAppleSilicon,
        chipMeta.tier,
        gpu.cores,
        usableGB,
      );

  const memoryWorkerCap = Math.max(1, Math.floor(totalGB / 1.5));
  let cpuAuditWorkers;
  if (isSuperPerformanceHybrid) {
    // Leave 2-3 cores for OS/main thread, scaling up to 12 audit workers on 15-core M5 Pro.
    cpuAuditWorkers = Math.max(1, Math.min(12, highPerfCores - 2, memoryWorkerCap));
  } else if (isAppleSilicon && perfLevel0Cores > 0) {
    cpuAuditWorkers = Math.max(1, Math.min(12, perfLevel0Cores, memoryWorkerCap));
  } else {
    cpuAuditWorkers = Math.max(1, Math.min(12, Math.max(1, logicalCores - 1), memoryWorkerCap));
  }

  const decodeQaWorkers = Math.max(1, Math.min(4, cpuAuditWorkers));

  const profile = deepFreeze({
    platform,
    arch,
    isAppleSilicon,
    cpu: {
      brand,
      generation: chipMeta.generation,
      tier: chipMeta.tier,
      physicalCores,
      logicalCores,
      perfLevel0Name: perfLevel0Name || null,
      perfLevel0Cores,
      perfLevel1Name: perfLevel1Name || null,
      perfLevel1Cores,
      highPerfCores,
      efficiencyCores,
      isSuperPerformanceHybrid,
    },
    gpu,
    memory: {
      totalBytes,
      usableBytes,
      totalGB,
      usableGB,
      isUnified: isAppleSilicon,
    },
    mediaEngine,
    defaults: {
      cpuAuditWorkers,
      decodeQaWorkers,
    },
  });

  if (!hasCustom) {
    _cachedProfile = profile;
  }
  return profile;
}

function buildGopShards(totalFrames, captureWorkers, gopFrames, targetShardFrames) {
  if (!Number.isFinite(totalFrames) || totalFrames <= 0) return [];
  const total = Math.floor(totalFrames);
  const gop = Math.max(1, Math.floor(gopFrames));

  if (total <= gop || captureWorkers <= 1) {
    return [
      {
        index: 0,
        startFrame: 0,
        endFrame: total,
        frameCount: total,
        isGopAligned: true,
      },
    ];
  }

  // Choose shard span aligned to exact GOP boundaries while balancing across workers.
  const minBalancedSpan = Math.ceil(total / captureWorkers / gop) * gop;
  const maxAllowedSpan = Math.max(gop, Math.floor(targetShardFrames / gop) * gop);
  const shardSpan = Math.max(gop, Math.min(minBalancedSpan, maxAllowedSpan));

  const shards = [];
  for (let start = 0, index = 0; start < total; start += shardSpan, index++) {
    const end = Math.min(total, start + shardSpan);
    shards.push({
      index,
      startFrame: start,
      endFrame: end,
      frameCount: end - start,
      isGopAligned: start % gop === 0,
    });
  }
  return shards;
}

/**
 * Recommends capture shard concurrency, GOP-aligned shard ranges, and CPU audit
 * worker counts for the target resolution, frame count, and AA sample depth.
 */
export function recommendSchedule({
  width = 3840,
  height = 2160,
  totalFrames = 0,
  samples = 4,
  gopFrames = 120,
  fps = 60,
  mode = 'pbr_world',
  profile = null,
} = {}) {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const spp = Math.max(1, Math.floor(samples));
  const gop = Math.max(1, Math.floor(gopFrames));
  const hw = profile || probeHardware();

  const pixels = w * h;
  const isUhd4k = pixels >= 3840 * 2160 * 0.75;
  const is1080pOrBelow = pixels <= 1920 * 1080 * 1.15;

  let resolutionTier;
  let perWorkerRamGB;
  let mediaCap;
  let gpuCap;
  let targetShardFrames;

  if (isUhd4k) {
    resolutionTier = '4k';
    perWorkerRamGB = spp >= 4 ? 4.5 : 3.2;
    mediaCap = hw.mediaEngine.max4kShards;
    gpuCap = hw.gpu.cores > 0 ? Math.max(1, Math.floor(hw.gpu.cores / 8)) : mediaCap;
    targetShardFrames = 4800;
  } else if (is1080pOrBelow) {
    resolutionTier = '1080p';
    perWorkerRamGB = spp >= 4 ? 2.4 : 1.8;
    mediaCap = hw.mediaEngine.max1080pShards;
    gpuCap = hw.gpu.cores > 0 ? Math.max(1, Math.floor(hw.gpu.cores / 4)) : mediaCap;
    targetShardFrames = 6000;
  } else {
    resolutionTier = '1440p';
    perWorkerRamGB = spp >= 4 ? 3.2 : 2.4;
    mediaCap = Math.min(3, hw.mediaEngine.max1080pShards);
    gpuCap = hw.gpu.cores > 0 ? Math.max(1, Math.floor(hw.gpu.cores / 6)) : mediaCap;
    targetShardFrames = 5400;
  }

  const memCap = Math.max(1, Math.floor(hw.memory.usableGB / perWorkerRamGB));
  const maxCaptureWorkers = Math.max(
    1,
    Math.min(mediaCap, gpuCap, memCap, hw.cpu.highPerfCores),
  );

  const shards = buildGopShards(totalFrames, maxCaptureWorkers, gop, targetShardFrames);
  const captureWorkers = shards.length > 0
    ? Math.min(maxCaptureWorkers, shards.length)
    : maxCaptureWorkers;

  const cpuAuditWorkers = hw.defaults.cpuAuditWorkers;
  const seekParityWorkers = Math.max(1, Math.min(3, cpuAuditWorkers));
  const postQaWorkers = hw.defaults.decodeQaWorkers;

  // Estimate realistic active RSS footprint (per-process Chrome+Metal working set)
  const estWorkerRssGB = isUhd4k ? 1.1 : 1.05;
  const estimatedPeakRamGB = Number((captureWorkers * estWorkerRssGB).toFixed(2));

  return deepFreeze({
    resolution: { width: w, height: h, pixels, tier: resolutionTier },
    render: { mode, samples: spp, fps, gopFrames: gop, totalFrames: Math.max(0, Math.floor(totalFrames)) },
    captureWorkers,
    maxCaptureWorkers,
    cpuAuditWorkers,
    seekParityWorkers,
    postQaWorkers,
    auditChunkHaloFrames: 2,
    estimatedPeakRamGB,
    shards,
    videoToolbox: {
      codec: 'avc1.640034',
      hardwareAcceleration: 'prefer-hardware',
      latencyMode: 'quality',
      highWaterQueue: 10,
      lowWaterQueue: 4,
      gopFrames: gop,
      bitrateMbps: isUhd4k ? 32 : 18,
    },
    hardwareSummary: {
      brand: hw.cpu.brand,
      highPerfCores: hw.cpu.highPerfCores,
      gpuCores: hw.gpu.cores,
      metalVersion: hw.gpu.metalVersion,
      totalGB: hw.memory.totalGB,
    },
  });
}

/**
 * Executes `tasks` with bounded `concurrency` using `workerFn(task, index)`.
 * Preserves input ordering in the returned results array and stops claiming
 * new work cleanly if any worker rejects.
 */
export async function runParallelPool(tasks, concurrency, workerFn) {
  if (typeof workerFn !== 'function') {
    throw new TypeError('runParallelPool requires a workerFn function');
  }
  const list = Array.isArray(tasks) ? tasks : Array.from(tasks || []);
  const limit = Math.max(1, Math.floor(Number(concurrency) || 1));
  if (list.length === 0) return [];

  const results = new Array(list.length);
  let nextIndex = 0;
  let firstError = null;
  let hasError = false;

  const workerCount = Math.min(limit, list.length);

  async function workerLoop() {
    while (!hasError) {
      const idx = nextIndex++;
      if (idx >= list.length) return;
      try {
        results[idx] = await workerFn(list[idx], idx);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        return;
      }
    }
  }

  const loops = [];
  for (let w = 0; w < workerCount; w++) {
    loops.push(workerLoop());
  }
  await Promise.all(loops);

  if (hasError) {
    throw firstError;
  }
  return results;
}

export const profileHardware = probeHardware;
export const planConcurrency = recommendSchedule;
