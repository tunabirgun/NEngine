#!/usr/bin/env node
/**
 * NEngine Apple Silicon Sharded Metal WebGL2 + VideoToolbox Capture Orchestrator
 *
 * Features:
 *   - Hardware-aware automatic M1-M5 worker sizing via `../runtime/silicon.js` (`recommendSchedule`)
 *   - Resumable 120-frame GOP-aligned shards executed in bounded concurrency waves (`runParallelPool`)
 *   - Isolated temporary browser profiles reclaimed after each shard (flat RSS across 100k+ frames)
 *   - `--stills-only` mode for crisp PNG keyframe capture
 *   - Per-shard & final `ffprobe` verification asserting exact frame count, rate, and `has_b_frames === 0`
 *   - Lossless `ffmpeg -f concat -c copy` assembly and `-c:a copy` audio muxing with BT.709 color tags
 *
 * Usage:
 *   Stills: node src/capture/capture_sharded.mjs --scene <path> --stills-only --frames 0,240 --dir out
 *   Video:  node src/capture/capture_sharded.mjs --scene <path> --total 1200 --out out/render.mp4
 */

import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, setPriority, tmpdir } from 'node:os';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  normalize,
  posix,
  relative,
  resolve,
  sep,
  win32,
} from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { pictureArgs, pictureFlags } from './picture_args.js';
import { probeHardware, recommendSchedule } from '../runtime/silicon.js';
import {
  normalizeCleanContourOption,
  normalizeShutterOption,
  resolveOcclusion,
} from '../core/render_pipeline.js';
import { normalizeColorGrade, normalizeScattering } from '../core/picture.js';
import {
  createGovernor,
  estimateCaptureWorkerBytes,
  readWorkerMemoryBytes,
} from '../runtime/governor.js';
import {
  muxFilmCore,
  partPathFor,
  probeMedia,
  sameFilePath,
  withPartSignalGuard,
} from './film_steps.js';
import {
  isEmptyDocument,
  loadStudioDocument,
  validateStudioDocument,
} from '../studio/document.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const NENGINE_ROOT = resolve(__dirname, '../..');

export const GOP = 120;
export const FPS = 60;
// Fixed unit length (multiple of GOP). Measured at 2160x2880 (32 Mbit/s vs 150 Mbit/s
// reference) on lively scenes: sweeping min 51.83 dB, ball_play min 53.39 dB after seam
// (both well above 45 dB, no visible pulse; quantizer: 20 stays within 0.52 dB).
export const DEFAULT_UNIT_FRAMES = 240;
export const CAPTURE_HTML_PATH = join(__dirname, 'capture.html');

const MIME_TYPES = Object.freeze({
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.woff2': 'font/woff2',
});

/**
 * Discovers a Chromium / Google Chrome (or Microsoft Edge fallback on Windows)
 * executable without hardcoded user paths.
 * Priority: explicit override -> env (`NENGINE_CHROME_PATH` / `CHROME_PATH`) ->
 * standard OS installation paths -> PATH lookup (`where.exe` on win32, `which` on POSIX).
 */
export function findChromeExecutable(explicitPath = null, options = {}) {
  const {
    platform = process.platform,
    env = process.env,
    exists = existsSync,
    exec = execFileSync,
  } = options;

  const isWin = platform === 'win32';
  const osCandidates = [];
  if (isWin) {
    const programFiles = env.ProgramFiles || env.PROGRAMFILES || 'C:\\Program Files';
    const programFilesX86 =
      env['ProgramFiles(x86)'] || env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)';
    const localAppData = env.LOCALAPPDATA || '';
    osCandidates.push(
      win32.join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      win32.join(programFilesX86, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      localAppData ? win32.join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : null,
      win32.join(programFiles, 'Chromium', 'Application', 'chrome.exe'),
      win32.join(programFilesX86, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      win32.join(programFiles, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    );
  } else {
    osCandidates.push(
      '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      '/Applications/Chromium.app/Contents/MacOS/Chromium',
      '/usr/bin/google-chrome',
      '/usr/bin/google-chrome-stable',
      '/usr/bin/chromium',
      '/usr/bin/chromium-browser',
    );
  }

  const candidates = [
    explicitPath,
    env.NENGINE_CHROME_PATH,
    env.CHROME_PATH,
    ...osCandidates,
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (exists(candidate)) return candidate;
  }

  const lookupCmd = isWin ? 'where.exe' : 'which';
  const lookupBins = isWin
    ? ['chrome.exe', 'chrome', 'chromium.exe', 'msedge.exe']
    : ['google-chrome', 'chromium', 'chromium-browser'];

  for (const bin of lookupBins) {
    try {
      const raw = exec(lookupCmd, [bin], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
        ...(isWin ? { windowsHide: true } : {}),
      });
      for (const line of String(raw || '').split(/\r?\n/)) {
        const found = line.trim();
        if (found && exists(found)) return found;
      }
    } catch {
      // continue searching
    }
  }
  return null;
}

/**
 * Resolves the `three` package root cleanly via `NENGINE_THREE_PATH` env var
 * or standard ESM package resolution (`import.meta.resolve('three')`).
 */
export function resolveThreePackageRoot(explicitPath = null) {
  const override = explicitPath || process.env.NENGINE_THREE_PATH || '';
  if (override) {
    const abs = resolve(override);
    const root = extname(abs) === '.js' || extname(abs) === '.mjs' ? resolve(abs, '..', '..') : abs;
    if (existsSync(join(root, 'build', 'three.module.js'))) return root;
    throw new Error(`Invalid NENGINE_THREE_PATH "${override}": missing build/three.module.js`);
  }

  try {
    const resolvedUrl = import.meta.resolve('three');
    const resolvedFile = fileURLToPath(resolvedUrl);
    let dir = dirname(resolvedFile);
    for (let i = 0; i < 4; i++) {
      if (existsSync(join(dir, 'build', 'three.module.js'))) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  } catch {
    // fall through to clear error
  }

  throw new Error(
    'Unable to resolve package "three". Install "three" as a dependency or set NENGINE_THREE_PATH.',
  );
}

/**
 * Plans GOP-aligned shard descriptors covering `[from, to)`.
 * Every shard starts on an exact multiple of `gop` frames.
 */
export function planShards(from, to, workerCount = 1, gop = GOP, maxShardFrames = 4800) {
  const start = Math.floor(from);
  const end = Math.floor(to);
  if (!(end > start)) {
    throw new RangeError(`planShards requires end (${end}) > start (${start})`);
  }
  if (start % gop !== 0) {
    throw new RangeError(`planShards requires start (${start}) aligned to GOP (${gop})`);
  }
  const total = end - start;
  const workers = Math.max(1, Math.floor(workerCount));
  const minBalanced = Math.ceil(total / workers / gop) * gop;
  const maxSpan = Math.max(gop, Math.floor(maxShardFrames / gop) * gop);
  const perShard = Math.max(gop, Math.min(minBalanced, maxSpan));

  const shards = [];
  for (let s = start, index = 0; s < end; s += perShard, index++) {
    const count = Math.min(perShard, end - s);
    shards.push({ index, start: s, end: s + count, count });
  }
  return shards;
}

/**
 * Plans fixed GOP-aligned capture units covering `[from, to)` without depending
 * on worker count. Every unit starts on an exact multiple of `gop` frames so
 * outputs and resumed runs keep identical borders for any number of workers.
 */
export function planUnits(from, to, { gop = GOP, unitFrames = null } = {}) {
  const g = Math.floor(Number(gop));
  if (!Number.isInteger(g) || g <= 0) {
    throw new RangeError(`planUnits requires a positive integer gop (got ${gop})`);
  }
  const start = Math.floor(from);
  const end = Math.floor(to);
  if (!(end > start)) {
    throw new RangeError(`planUnits requires end (${end}) > start (${start})`);
  }
  if (start % g !== 0) {
    throw new RangeError(`planUnits requires start (${start}) aligned to GOP (${g})`);
  }
  let span;
  if (unitFrames == null) {
    span = DEFAULT_UNIT_FRAMES % g === 0 ? DEFAULT_UNIT_FRAMES : Math.ceil(DEFAULT_UNIT_FRAMES / g) * g;
  } else {
    span = Number(unitFrames);
    if (!Number.isInteger(span) || span <= 0 || span % g !== 0) {
      throw new RangeError(`planUnits requires unitFrames (${unitFrames}) to be a positive multiple of GOP (${g})`);
    }
  }
  const units = [];
  for (let s = start, index = 0; s < end; s += span, index++) {
    const count = Math.min(span, end - s);
    units.push({ index, start: s, end: s + count, count });
  }
  return units;
}

/**
 * Runs fixed capture units across long-lived workers that pull one unit at a
 * time (`nextUnit`) until the queue is empty or concurrency steps down.
 *
 * Guarantees:
 *   - Every non-resumed unit is handed out at most once concurrently.
 *   - Results are always returned in frame order (`unit.index`), never arrival order.
 *   - A retryable failure closes the worker, returns the unit to the queue once,
 *     and steps concurrency down by one; a second failure of the same unit stops
 *     the capture with both reasons.
 *   - A non-retryable scene error stops immediately without retrying.
 *   - Urgent eviction (`evictYoungest`) drops the newest worker and returns its
 *     running unit without consuming a failure retry.
 */
/**
 * Monotonic silence watchdog that caps each tick's advance at `stepCapMs` (5 s)
 * without ever zeroing elapsed silence on stalled timers. A sleeping laptop adds
 * at most one step cap; a hung browser still dies after `limitMs` of awake ticks.
 */
export function createWatchdog({
  limitMs = 180_000,
  stepCapMs = 5_000,
  clock = () => performance.now(),
} = {}) {
  let lastCheck = clock();
  let silentMs = 0;
  return {
    touch() {
      lastCheck = clock();
      silentMs = 0;
    },
    expired() {
      const now = clock();
      const delta = now - lastCheck;
      lastCheck = now;
      if (!Number.isFinite(delta) || delta <= 0) return false;
      silentMs += Math.min(delta, stepCapMs);
      return silentMs >= limitMs;
    },
    silentMs: () => silentMs,
  };
}

export async function runUnitPool(units, options = {}) {
  const {
    allowedWorkers = 1,
    spawnWorker,
    onStepDown = null,
    onUnitDone = null,
    onPoolReady = null,
    clock = () => performance.now(),
  } = options;
  if (typeof spawnWorker !== 'function') {
    throw new TypeError('runUnitPool requires a spawnWorker function');
  }
  const getAllowed = typeof allowedWorkers === 'function'
    ? () => Math.max(1, Math.floor(Number(allowedWorkers()) || 1))
    : () => Math.max(1, Math.floor(Number(allowedWorkers) || 1));

  const list = Array.isArray(units) ? units : Array.from(units || []);
  if (list.length === 0) return [];

  const orderedResults = new Array(list.length);
  const states = list.map((u, i) => ({
    index: u.index ?? i,
    start: u.start,
    end: u.end,
    count: u.count,
    unit: u,
    status: u.resumed ? 'done' : 'queued',
    attempts: 0,
    errors: [],
    assignedTo: null,
  }));
  const queued = [];
  let remaining = 0;
  for (const st of states) {
    if (st.status === 'done') {
      orderedResults[st.index] = st.unit;
    } else {
      queued.push(st);
      remaining++;
    }
  }
  if (remaining === 0) return orderedResults;

  let failureCap = Infinity;
  let nextWorkerId = 1;
  let aborted = false;
  let abortError = null;
  const startupErrors = [];
  const workers = new Map();
  const workerPromises = [];

  const effectiveLimit = () => Math.max(1, Math.min(getAllowed(), failureCap));
  const activeWorkerCount = () => {
    let n = 0;
    for (const w of workers.values()) {
      if (!w.retired && !w.aborted) n++;
    }
    return n;
  };
  const runningUnitCount = () => {
    let n = 0;
    for (const w of workers.values()) {
      if (!w.retired && !w.aborted && w.currentUnit) n++;
    }
    return n;
  };

  function createAbortSignal() {
    const listeners = [];
    const sig = {
      aborted: false,
      onAbort(fn) {
        if (sig.aborted) {
          fn();
          return;
        }
        listeners.push(fn);
      },
      trigger() {
        if (sig.aborted) return;
        sig.aborted = true;
        while (listeners.length) {
          const fn = listeners.shift();
          try {
            fn();
          } catch {
            // ignore listener cleanup errors
          }
        }
      },
    };
    return sig;
  }

  function abortWorker(w) {
    if (w.aborted) return;
    w.aborted = true;
    w.retired = true;
    w.signal.trigger();
  }

  function abortAll(err) {
    if (!aborted) {
      aborted = true;
      abortError = err;
    }
    for (const w of workers.values()) {
      abortWorker(w);
    }
  }

  function stepDownAfterFailure(unit, workerId, reason) {
    const prevLimit = effectiveLimit();
    const nextLimit = Math.max(1, prevLimit - 1);
    if (!onStepDown) {
      failureCap = Math.min(failureCap, nextLimit);
    } else {
      onStepDown({ unit, workerId, reason, newLimit: nextLimit });
    }
  }

  function failUnitForWorker(w, unitRef, error, { retryable = true } = {}) {
    const idx = typeof unitRef === 'number' ? unitRef : unitRef?.index;
    const st = idx != null ? states[idx] : null;
    const reason = error instanceof Error ? error.message : String(error);

    if (aborted || w.evicted) return;

    if (!retryable) {
      const fatal = error instanceof Error ? error : new Error(reason);
      fatal.retryable = false;
      if (st) st.status = 'failed';
      abortAll(fatal);
      return;
    }

    w.failed = true;
    if (w.currentUnit === st) w.currentUnit = null;
    abortWorker(w);

    if (!st) {
      startupErrors.push(reason);
      if (startupErrors.length >= 2) {
        const err = new Error(
          `Capture worker failed twice on startup: (1) ${startupErrors[0]}; (2) ${startupErrors[1]}`,
        );
        err.reasons = [...startupErrors];
        abortAll(err);
        return;
      }
      stepDownAfterFailure(null, w.id, reason);
      reconcile();
      return;
    }

    if (st.status !== 'running' || st.assignedTo !== w.id) return;

    st.errors.push(reason);
    st.assignedTo = null;

    if (st.errors.length >= 2) {
      st.status = 'failed';
      const err = new Error(
        `Unit ${st.index} (frames ${st.start}-${st.end - 1}) failed twice: ` +
          `(1) ${st.errors[0]}; (2) ${st.errors[1]}`,
      );
      err.unit = st.index;
      err.reasons = [...st.errors];
      abortAll(err);
      return;
    }

    st.status = 'queued';
    queued.unshift(st);
    stepDownAfterFailure(st.unit, w.id, reason);
    reconcile();
  }

  function spawnOne() {
    const workerId = nextWorkerId++;
    const signal = createAbortSignal();
    const w = {
      id: workerId,
      startedAt: clock(),
      signal,
      currentUnit: null,
      retired: false,
      aborted: false,
      evicted: false,
      failed: false,
    };
    workers.set(workerId, w);

    const ctrl = {
      workerId,
      signal,
      isAborted: () => aborted || w.aborted,
      nextUnit() {
        if (aborted || w.aborted || w.retired) {
          w.retired = true;
          return { done: true };
        }
        if (activeWorkerCount() > effectiveLimit()) {
          w.retired = true;
          return { done: true };
        }
        if (queued.length === 0) {
          w.retired = true;
          return { done: true };
        }
        const st = queued.shift();
        st.status = 'running';
        st.assignedTo = workerId;
        st.attempts++;
        st.unit.attempts = st.attempts;
        w.currentUnit = st;
        return { done: false, unit: st.unit };
      },
      completeUnit(unitRef, result) {
        const idx = typeof unitRef === 'number' ? unitRef : unitRef?.index;
        const st = states[idx];
        if (!st || st.status !== 'running' || st.assignedTo !== workerId) return false;
        st.status = 'done';
        st.assignedTo = null;
        w.currentUnit = null;
        orderedResults[st.index] = result;
        remaining--;
        onUnitDone?.({ unit: st.unit, workerId, result });
        reconcile();
        return true;
      },
      failUnit(unitRef, error, opts = {}) {
        failUnitForWorker(w, unitRef, error, opts);
      },
    };

    const p = Promise.resolve()
      .then(() => spawnWorker(workerId, ctrl))
      .catch((err) => {
        if (aborted || w.evicted || w.failed) return;
        const retryable = err?.retryable !== false;
        failUnitForWorker(w, w.currentUnit?.unit ?? null, err, { retryable });
      })
      .finally(() => {
        const orphaned = w.currentUnit;
        w.currentUnit = null;
        w.retired = true;
        workers.delete(workerId);
        if (
          !aborted &&
          !w.evicted &&
          !w.failed &&
          orphaned &&
          orphaned.status === 'running' &&
          orphaned.assignedTo === workerId
        ) {
          failUnitForWorker(
            w,
            orphaned.unit,
            new Error(`Worker ${workerId} ended before completing unit ${orphaned.index}`),
            { retryable: true },
          );
        }
        reconcile();
      });

    workerPromises.push(p);
  }

  function reconcile() {
    if (aborted || remaining <= 0) return;
    const limit = effectiveLimit();
    while (!aborted && queued.length > 0) {
      const active = activeWorkerCount();
      const starting = active - runningUnitCount();
      if (active >= limit || starting >= queued.length) break;
      spawnOne();
    }
  }

  function evictYoungest() {
    if (aborted) return false;
    const candidates = [...workers.values()].filter((w) => !w.retired && !w.aborted);
    if (candidates.length <= 1) return false;
    candidates.sort((a, b) => b.id - a.id);
    const victim = candidates[0];
    victim.evicted = true;
    const st = victim.currentUnit;
    victim.currentUnit = null;
    abortWorker(victim);
    if (st && st.status === 'running' && st.assignedTo === victim.id) {
      st.status = 'queued';
      st.assignedTo = null;
      st.attempts = Math.max(0, st.attempts - 1);
      st.unit.attempts = st.attempts;
      queued.unshift(st);
    }
    return true;
  }

  onPoolReady?.({
    reconcile,
    evictYoungest,
    activeCount: activeWorkerCount,
    pendingCount: () => queued.length,
    runningCount: runningUnitCount,
  });

  reconcile();

  let seen = 0;
  while (seen < workerPromises.length) {
    const batch = workerPromises.slice(seen);
    seen = workerPromises.length;
    await Promise.all(batch);
  }

  if (abortError) throw abortError;
  if (remaining !== 0) {
    throw new Error(`Unit pool finished with ${remaining} incomplete unit(s)`);
  }
  return orderedResults;
}

function canonicalizeValue(value) {
  if (value === null || typeof value !== 'object') return value;
  if (Array.isArray(value)) return value.map(canonicalizeValue);
  const out = {};
  for (const key of Object.keys(value).sort()) {
    if (value[key] !== undefined) out[key] = canonicalizeValue(value[key]);
  }
  return out;
}

function canonicalStringify(value) {
  return JSON.stringify(canonicalizeValue(value));
}

const MANIFEST_SKIP_DIRS = new Set(['.git', 'node_modules', '__pycache__', 'renders', 'cache']);
const DEFAULT_CAPTURE_FONTS = Object.freeze(['EBGaramond.ttf', 'EBGaramond-Italic.ttf']);
const JS_EXTS = new Set(['.js', '.mjs', '.cjs']);
const LOCAL_IMPORT_RE =
  /(?:^|[^\w$.])(?:import|export)\s*(?:[^;'"`]*?(?:[^\w$.]|[\s}*])from\s*)?(?:['"]((?:\.\.?|nengine)\/[^'"]+)['"])|(?:^|[^\w$.])import\s*\(\s*(?:['"]((?:\.\.?|nengine)\/[^'"]+)['"]|`((?:\.\.?|nengine)\/[^`$]+)`)\s*\)|new\s+URL\s*\(\s*(?:['"](\.\.?\/[^'"]+)['"]|`(\.\.?\/[^`$]+)`)\s*,\s*import\.meta\.url\s*\)/gm;
const FONT_REF_RE = /['"]([^'"\\/\n]+\.(?:ttf|otf|woff2))['"]/gi;

function stripJsComments(source) {
  let out = '';
  let i = 0;
  const n = source.length;
  let quote = null;
  while (i < n) {
    const ch = source[i];
    const next = i + 1 < n ? source[i + 1] : '';
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < n) {
        out += next;
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < n && source[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i + 1 < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n';
        i++;
      }
      i += 2;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function resolveLocalSpecifier(fromFile, specifier) {
  const cleanSpec = specifier.split(/[?#]/)[0];
  // The engine hash already covers src/. Bare showcase imports also need to
  // follow the packaged scene and its dependencies when resuming a movie.
  if (cleanSpec.startsWith('nengine/')) {
    try {
      const target = fileURLToPath(import.meta.resolve(cleanSpec));
      return target.startsWith(join(NENGINE_ROOT, 'showcase') + sep) && existsSync(target) ? target : null;
    } catch {
      return null;
    }
  }
  if (!cleanSpec || (!cleanSpec.startsWith('./') && !cleanSpec.startsWith('../'))) return null;
  const base = resolve(dirname(fromFile), cleanSpec);
  const candidates = [
    base,
    `${base}.js`,
    `${base}.mjs`,
    `${base}.json`,
    join(base, 'index.js'),
    join(base, 'index.mjs'),
  ];
  for (const cand of candidates) {
    if (existsSync(cand) && statSync(cand).isFile()) return cand;
  }
  return null;
}

/**
 * Walks the transitive local ES import/export graph starting at `entryFilePath`,
 * returning every reachable local file in deterministic sorted order.
 */
export function collectTransitiveImports(entryFilePath) {
  const entryAbs = resolve(entryFilePath);
  const visited = new Set([entryAbs]);
  const queue = [entryAbs];

  while (queue.length > 0) {
    const current = queue.shift();
    if (!JS_EXTS.has(extname(current).toLowerCase())) continue;
    let source = '';
    try {
      source = readFileSync(current, 'utf8');
    } catch {
      continue;
    }
    const stripped = stripJsComments(source);
    LOCAL_IMPORT_RE.lastIndex = 0;
    let match;
    while ((match = LOCAL_IMPORT_RE.exec(stripped)) !== null) {
      const spec = match[1] || match[2] || match[3] || match[4] || match[5];
      const target = resolveLocalSpecifier(current, spec);
      if (target && !visited.has(target)) {
        visited.add(target);
        queue.push(target);
      }
    }
  }

  return [...visited].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Computes a deterministic SHA-256 hash over the full transitive local ES import
 * graph rooted at `sceneAbs`.
 */
export function hashSceneImportGraph(sceneAbs) {
  const entryAbs = resolve(sceneAbs);
  const baseDir = dirname(entryAbs);
  const files = collectTransitiveImports(entryAbs);
  const hash = createHash('sha256');
  for (const full of files) {
    const relPosix = relative(baseDir, full).split(sep).join('/');
    hash.update(relPosix);
    hash.update('\0');
    hash.update(readFileSync(full));
    hash.update('\0');
  }
  return { hash: hash.digest('hex'), files };
}

/**
 * Computes a deterministic SHA-256 hash covering the entire served `three`
 * package graph (`package.json`, `build/three.module.js`, `build/three.core.js`,
 * and `examples/jsm/` addons whenever present).
 */
export function hashThreePackage(threeRoot = null) {
  const root = threeRoot ? resolve(threeRoot) : resolveThreePackageRoot();
  const hash = createHash('sha256');
  for (const rel of [
    'package.json',
    join('build', 'three.module.js'),
    join('build', 'three.core.js'),
  ]) {
    const full = join(root, rel);
    hash.update(rel.split(sep).join('/'));
    hash.update('\0');
    if (existsSync(full) && statSync(full).isFile()) {
      hash.update(readFileSync(full));
    } else {
      hash.update('MISSING');
    }
    hash.update('\0');
  }
  const jsmDir = join(root, 'examples', 'jsm');
  hash.update('examples/jsm\0');
  if (existsSync(jsmDir) && statSync(jsmDir).isDirectory()) {
    hash.update(hashDirectoryTree(jsmDir));
  } else {
    hash.update('MISSING');
  }
  hash.update('\0');
  return hash.digest('hex');
}

/**
 * Computes a deterministic SHA-256 hash covering all capture fonts (default
 * Garamond faces, explicit font specs, and any `.ttf`/`.otf`/`.woff2` files
 * referenced by the scene's transitive import graph).
 */
export function hashReferencedFonts({ fontsDir = null, fonts = [], sceneFiles = [] } = {}) {
  const resolveFont = buildFontLookup(fontsDir);
  const names = new Set(DEFAULT_CAPTURE_FONTS);
  for (const item of fonts || []) {
    const name = typeof item === 'string' ? item : item?.file;
    if (name) names.add(name);
  }
  for (const file of sceneFiles || []) {
    if (!JS_EXTS.has(extname(file).toLowerCase())) continue;
    let src = '';
    try {
      src = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    FONT_REF_RE.lastIndex = 0;
    let match;
    while ((match = FONT_REF_RE.exec(src)) !== null) {
      if (match[1]) names.add(match[1]);
    }
  }
  const sorted = [...names].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const hash = createHash('sha256');
  for (const name of sorted) {
    hash.update(name);
    hash.update('\0');
    const resolved = resolveFont(name);
    if (resolved && existsSync(resolved) && statSync(resolved).isFile()) {
      hash.update(readFileSync(resolved));
    } else {
      hash.update('MISSING');
    }
    hash.update('\0');
  }
  return hash.digest('hex');
}

const DEFAULT_WIN_RENAME_RETRIES = 6;
const DEFAULT_WIN_RENAME_DELAY_MS = 50;
const WIN_RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
const SOFTWARE_RENDERER_RE = /SwiftShader|Microsoft Basic Render|llvmpipe/i;

function defaultSleepSync(ms) {
  if (!(ms > 0)) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.ceil(ms));
  } catch {
    const end = performance.now() + ms;
    while (performance.now() < end) {
      // fallback busy wait if SharedArrayBuffer is unavailable
    }
  }
}

/**
 * Atomically renames `src` to `dst`, retrying transient Windows file-lock errors
 * (`EPERM`/`EBUSY`/`EACCES`) with linear backoff before failing with a clear
 * message naming the locked destination path.
 */
export function renameWithRetry(
  src,
  dst,
  {
    platform = process.platform,
    maxRetries = DEFAULT_WIN_RENAME_RETRIES,
    baseDelayMs = DEFAULT_WIN_RENAME_DELAY_MS,
    rename = renameSync,
    sleepSync = defaultSleepSync,
  } = {},
) {
  const attempts = platform === 'win32' ? Math.max(0, Math.floor(maxRetries)) : 0;
  for (let attempt = 0; ; attempt++) {
    try {
      rename(src, dst);
      return dst;
    } catch (err) {
      const retryable = platform === 'win32' && WIN_RENAME_RETRY_CODES.has(err?.code);
      if (!retryable) throw err;
      if (attempt >= attempts) {
        const lockedErr = new Error(
          `Failed to rename temporary file to locked destination "${dst}" after ${attempt + 1} attempts (${err.code}): ${err.message}`,
          { cause: err },
        );
        lockedErr.code = err.code;
        lockedErr.path = dst;
        throw lockedErr;
      }
      sleepSync(baseDelayMs * (attempt + 1));
    }
  }
}

/**
 * Validates the browser's unmasked WebGL2 renderer string against platform
 * hardware-rendering requirements. On macOS with `requireMetal`, requires an
 * Apple Metal renderer; on Windows with `requireHardwareGpu`, refuses software
 * renderers (`SwiftShader`, `Microsoft Basic Render`, `llvmpipe`) unless
 * `allowSoftware` is explicitly set.
 */
export function assertHardwareRenderer(
  device,
  {
    platform = process.platform,
    requireMetal = platform === 'darwin',
    requireHardwareGpu = platform === 'win32',
    allowSoftware = false,
  } = {},
) {
  const name = String(device ?? 'unknown');
  if (allowSoftware) return { ok: true, device: name };
  if (requireMetal && !/Metal|Apple/i.test(name)) {
    throw new Error(`Apple Metal renderer required, got "${name}"`);
  }
  if (requireHardwareGpu && SOFTWARE_RENDERER_RE.test(name)) {
    throw new Error(`Hardware GPU renderer required on Windows (refusing software renderer "${name}")`);
  }
  return { ok: true, device: name };
}

/**
 * Builds headless Chrome launch arguments with platform-appropriate ANGLE flags
 * (`metal` on macOS, `d3d11` by default on Windows with override via option or
 * `NENGINE_ANGLE_BACKEND`).
 */
export function buildChromeLaunchArgs(
  profileDir,
  pageUrl,
  { platform = process.platform, angleBackend = null, env = process.env } = {},
) {
  const requestedAngle = angleBackend || env?.NENGINE_ANGLE_BACKEND || null;
  let angleArgs;
  if (platform === 'darwin') {
    angleArgs = ['--use-gl=angle', `--use-angle=${requestedAngle || 'metal'}`];
  } else if (platform === 'win32') {
    angleArgs = ['--use-gl=angle', `--use-angle=${requestedAngle || 'd3d11'}`];
  } else {
    angleArgs = requestedAngle
      ? ['--use-gl=angle', `--use-angle=${requestedAngle}`]
      : ['--use-gl=angle'];
  }
  return [
    '--headless=new',
    ...angleArgs,
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    '--disable-component-update',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-background-networking',
    '--disable-extensions',
    '--disable-sync',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    `--user-data-dir=${profileDir}`,
    pageUrl,
  ];
}

/**
 * Writes `content` to `filePath` atomically via sibling temp file + `renameWithRetry`.
 */
export function writeFileAtomicSync(filePath, content) {
  const abs = resolve(filePath);
  mkdirSync(dirname(abs), { recursive: true });
  const tmpPath = `${abs}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
  writeFileSync(tmpPath, content);
  renameWithRetry(tmpPath, abs);
  return abs;
}

/**
 * Returns the isolated per-manifest shard cache subdirectory
 * `path.join(baseShardDir, manifestHash.slice(0, 16))`.
 */
export function resolveManifestShardDir(baseShardDir, manifestHash) {
  if (typeof manifestHash !== 'string' || manifestHash.length < 16) {
    throw new RangeError(`resolveManifestShardDir requires a valid manifestHash (got ${manifestHash})`);
  }
  return join(resolve(baseShardDir), manifestHash.slice(0, 16));
}

export function shardOkMarkerPath(shardMp4Path) {
  return `${resolve(shardMp4Path)}.ok`;
}

/**
 * Atomically binds a verified shard's `.mp4.ok` marker and updates `manifest.json`
 * ONLY AFTER the shard has passed verification.
 */
export function commitVerifiedShard({
  shardMp4,
  okMarkerPath = shardOkMarkerPath(shardMp4),
  manifestPath,
  expectedManifest,
  shardSpec,
  proofHash = null,
}) {
  const mp4Abs = resolve(shardMp4);
  const mp4Size = statSync(mp4Abs).size;
  if (!(mp4Size > 0)) {
    throw new Error(`commitVerifiedShard: empty shard MP4 ${mp4Abs}`);
  }
  const marker = {
    version: expectedManifest.version,
    manifestHash: expectedManifest.manifestHash,
    start: shardSpec.start,
    end: shardSpec.end,
    count: shardSpec.count,
    width: expectedManifest.width,
    height: expectedManifest.height,
    fps: expectedManifest.fps,
    mp4Size,
    ...(proofHash ? { proofHash } : {}),
  };
  writeFileAtomicSync(okMarkerPath, JSON.stringify(marker, null, 2) + '\n');
  writeFileAtomicSync(manifestPath, JSON.stringify(expectedManifest, null, 2) + '\n');
  return marker;
}

/**
 * Checks whether an existing shard MP4 is provably bound to `expectedManifest`
 * via BOTH an exact `manifest.json` match and its per-shard `.mp4.ok` marker.
 */
export function isShardReusable({
  shardMp4,
  okMarkerPath = shardOkMarkerPath(shardMp4),
  manifestPath,
  expectedManifest,
  shardSpec,
  requireProof = false,
}) {
  if (!existsSync(manifestPath)) {
    return { reusable: false, reason: 'missing_manifest' };
  }
  let existingManifest = null;
  try {
    existingManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch {
    return { reusable: false, reason: 'corrupt_manifest' };
  }
  const check = manifestMatches(existingManifest, expectedManifest);
  if (!check.match) {
    return { reusable: false, reason: `manifest_mismatch:${check.mismatchedFields.join(',')}` };
  }
  if (!existsSync(shardMp4)) {
    return { reusable: false, reason: 'missing_mp4' };
  }
  if (!existsSync(okMarkerPath)) {
    return { reusable: false, reason: 'missing_ok_marker' };
  }
  let marker = null;
  try {
    marker = JSON.parse(readFileSync(okMarkerPath, 'utf8'));
  } catch {
    return { reusable: false, reason: 'corrupt_ok_marker' };
  }
  const mp4Size = statSync(shardMp4).size;
  if (
    !marker ||
    marker.manifestHash !== expectedManifest.manifestHash ||
    marker.start !== shardSpec.start ||
    marker.end !== shardSpec.end ||
    marker.count !== shardSpec.count ||
    marker.width !== expectedManifest.width ||
    marker.height !== expectedManifest.height ||
    marker.fps !== expectedManifest.fps ||
    !(mp4Size > 0) ||
    marker.mp4Size !== mp4Size
  ) {
    return { reusable: false, reason: 'ok_marker_mismatch' };
  }
  if (requireProof && (typeof marker.proofHash !== 'string' || !/^[0-9a-f]{64}$/i.test(marker.proofHash))) {
    return { reusable: false, reason: 'missing_proof_hash' };
  }
  return { reusable: true, reason: 'verified', proofHash: marker.proofHash || null };
}

/**
 * Returns the deterministic SHA-256 hex digest of a file's raw contents.
 */
export function hashFileContents(filePath) {
  return createHash('sha256').update(readFileSync(resolve(filePath))).digest('hex');
}

/**
 * Returns a deterministic SHA-256 hex digest covering every regular file under
 * `dirPath` in sorted POSIX relative path order.
 */
export function hashDirectoryTree(dirPath) {
  const root = resolve(dirPath);
  const files = [];
  const walk = (current) => {
    const entries = readdirSync(current, { withFileTypes: true }).sort((a, b) =>
      a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
    );
    for (const entry of entries) {
      if (MANIFEST_SKIP_DIRS.has(entry.name) || entry.name === '.DS_Store') continue;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        files.push(full);
      }
    }
  };
  walk(root);
  const hash = createHash('sha256');
  for (const full of files) {
    const relPosix = relative(root, full).split(sep).join('/');
    hash.update(relPosix);
    hash.update('\0');
    hash.update(readFileSync(full));
    hash.update('\0');
  }
  return hash.digest('hex');
}

/**
 * Builds a deterministic shard-cache manifest hashing the scene's full transitive
 * local ES import graph, the entire NEngine `src/` tree, Three.js package version/build,
 * referenced capture font files, and all capture/encoding parameters.
 */
export function computeCaptureManifest({
  sceneAbs,
  nengineSrcDir = join(NENGINE_ROOT, 'src'),
  threeRoot = null,
  fontsDir = null,
  fonts = [],
  width,
  height,
  fps = FPS,
  samples = 1,
  gopFrames = GOP,
  startFrame = 0,
  endFrame = 0,
  extraArgs = {},
}) {
  const sceneGraph = hashSceneImportGraph(sceneAbs);
  const payload = {
    version: 2,
    sceneFileContentHash: hashFileContents(sceneAbs),
    sceneGraphHash: sceneGraph.hash,
    NEngineSrcHash: hashDirectoryTree(nengineSrcDir),
    threePackageHash: hashThreePackage(threeRoot),
    fontsHash: hashReferencedFonts({ fontsDir, fonts, sceneFiles: sceneGraph.files }),
    width,
    height,
    fps,
    samples,
    gopFrames,
    startFrame,
    endFrame,
    extraArgs: canonicalizeValue(extraArgs || {}),
  };
  const manifestHash = createHash('sha256').update(canonicalStringify(payload)).digest('hex');
  return { ...payload, manifestHash };
}

/**
 * Verifies 100% exact equality between an on-disk `manifest.json` and the
 * expected capture manifest (including recomputed canonical SHA-256 check).
 */
export function manifestMatches(existing, expected) {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
    return { match: false, mismatchedFields: ['manifest'] };
  }
  const fields = [
    'version',
    'sceneFileContentHash',
    'sceneGraphHash',
    'NEngineSrcHash',
    'threePackageHash',
    'fontsHash',
    'width',
    'height',
    'fps',
    'samples',
    'gopFrames',
    'startFrame',
    'endFrame',
    'extraArgs',
    'manifestHash',
  ];
  const mismatchedFields = [];
  for (const field of fields) {
    if (canonicalStringify(existing[field]) !== canonicalStringify(expected[field])) {
      mismatchedFields.push(field);
    }
  }
  if (mismatchedFields.length === 0) {
    const { manifestHash: _ignored, ...rest } = existing;
    const recomputed = createHash('sha256').update(canonicalStringify(rest)).digest('hex');
    if (recomputed !== expected.manifestHash) {
      mismatchedFields.push('manifestHash');
    }
  }
  return { match: mismatchedFields.length === 0, mismatchedFields };
}

function createAsyncSemaphore(maxConcurrency = 1) {
  const limit = Math.max(1, Math.floor(maxConcurrency));
  let active = 0;
  const queue = [];
  const release = () => {
    active--;
    const next = queue.shift();
    if (next) next();
  };
  return async function withSlot(fn) {
    if (active >= limit) {
      await new Promise((resolveSlot) => queue.push(resolveSlot));
    }
    active++;
    try {
      return await fn();
    } finally {
      release();
    }
  };
}

/**
 * Runs a child process asynchronously via `spawn` without blocking the Node.js
 * HTTP upload event loop, enforcing bounded output buffering.
 */
export function runProcessAsync(
  command,
  args,
  {
    captureStdout = false,
    maxStdoutBytes = 16 * 1024 * 1024,
    maxStderrBytes = 64 * 1024,
    onSpawn = null,
  } = {},
) {
  return new Promise((resolveProc, rejectProc) => {
    const child = spawn(command, args, {
      stdio: captureStdout ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'ignore', 'pipe'],
    });
    if (typeof onSpawn === 'function') onSpawn(child);
    const outChunks = [];
    let outBytes = 0;
    let stderrTail = '';
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      rejectProc(err);
    };

    if (captureStdout && child.stdout) {
      child.stdout.on('data', (chunk) => {
        outBytes += chunk.length;
        if (outBytes > maxStdoutBytes) {
          child.kill('SIGKILL');
          fail(new Error(`${command} stdout exceeded ${maxStdoutBytes} bytes`));
          return;
        }
        outChunks.push(chunk);
      });
    }
    if (child.stderr) {
      child.stderr.on('data', (chunk) => {
        stderrTail = (stderrTail + chunk.toString('utf8')).slice(-maxStderrBytes);
      });
    }

    child.on('error', (err) => fail(err));
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true;
      if (code === 0) {
        resolveProc({
          stdout: captureStdout ? Buffer.concat(outChunks).toString('utf8') : '',
          stderr: stderrTail,
        });
      } else {
        const why = signal ? `signal ${signal}` : `exit code ${code}`;
        rejectProc(
          new Error(`${command} failed (${why})${stderrTail ? `: ${stderrTail.trim()}` : ''}`),
        );
      }
    });
  });
}

/**
 * Parses a frame rate given as a positive number or rational string (such as
 * `"30000/1001"`, `"2997/100"`, `"24000/1001"`, or `"60/1"`).
 */
export function parseFrameRate(rate) {
  if (typeof rate === 'number') return Number.isFinite(rate) && rate > 0 ? rate : NaN;
  if (typeof rate !== 'string') return NaN;
  const trimmed = rate.trim();
  if (!trimmed) return NaN;
  const parts = trimmed.split('/');
  if (parts.length === 1) {
    const n = Number(parts[0]);
    return Number.isFinite(n) && n > 0 ? n : NaN;
  }
  if (parts.length !== 2) return NaN;
  const num = Number(parts[0]);
  const den = Number(parts[1]);
  return Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0 ? num / den : NaN;
}

/**
 * Compares two frame rates numerically as fractions with a tight tolerance so
 * NTSC decimal/rational pairs (30000/1001 vs 29.97, 24000/1001 vs 23.976) match
 * while distinct rates (30 vs 29.97, 24 vs 23.976) still fail.
 */
export function frameRatesMatch(actual, expected) {
  const a = parseFrameRate(actual);
  const e = parseFrameRate(expected);
  if (!Number.isFinite(a) || !Number.isFinite(e)) return false;
  // 30000/1001 vs 29.97 differs by ~3e-5 fps; 30 vs 29.97 differs by ~3e-2 fps.
  const tol = Math.max(1e-3, e * 1e-4);
  return Math.abs(a - e) <= tol;
}

function parseFfprobeValidation(
  raw,
  file,
  { width, height, fps = FPS, frameCount, withAudio = false, codecName = 'h264' },
) {
  const probe = JSON.parse(raw);
  const video = probe.streams?.find((s) => s.codec_type === 'video');
  const readFrames = Number(video?.nb_read_frames ?? video?.nb_frames);
  const bFrames = Number(video?.has_b_frames ?? -1);
  const expectedFps = parseFrameRate(fps);

  if (
    !video ||
    video.codec_name !== codecName ||
    video.width !== width ||
    video.height !== height ||
    !frameRatesMatch(video.avg_frame_rate, expectedFps) ||
    readFrames !== frameCount ||
    bFrames !== 0
  ) {
    throw new Error(
      `Video validation failed for ${file}: ${JSON.stringify({
        codec: video?.codec_name,
        expectedCodec: codecName,
        size: [video?.width, video?.height],
        expectedSize: [width, height],
        rate: video?.avg_frame_rate,
        expectedRate: `${fps}/1`,
        frames: readFrames,
        expectedFrames: frameCount,
        has_b_frames: video?.has_b_frames,
      })}`,
    );
  }
  if (withAudio) {
    const audio = probe.streams?.find((s) => s.codec_type === 'audio');
    if (!audio) {
      throw new Error(`Expected audio stream missing in ${file}`);
    }
    if (audio.codec_name !== 'aac') {
      throw new Error(`Expected AAC audio stream in ${file}, got "${audio.codec_name}"`);
    }
    const videoDur = Number(video.duration);
    const audioDur = Number(audio.duration);
    const sampleRate = Number(audio.sample_rate) || 48000;
    const onePacketSec = 1024 / sampleRate;
    const oneFrameSec = Number.isFinite(expectedFps) && expectedFps > 0 ? 1 / expectedFps : 1 / 60;
    if (
      Number.isFinite(videoDur) &&
      Number.isFinite(audioDur) &&
      (audioDur > videoDur + onePacketSec + 1e-6 ||
        videoDur - audioDur > Math.max(onePacketSec, oneFrameSec) + 1e-6)
    ) {
      throw new Error(
        `Audio duration mismatch in ${file}: audio ${audioDur.toFixed(6)} s vs video ${videoDur.toFixed(6)} s`,
      );
    }
  }
  return { video, frames: readFrames, hasBFrames: bFrames };
}

/**
 * Validates an encoded MP4 via `ffprobe`: checks codec, exact dimensions,
 * exact frame rate, exact frame count, `has_b_frames === 0`, and optional audio.
 */
export function verifyVideo(file, opts) {
  const raw = execFileSync(
    'ffprobe',
    ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', file],
    { encoding: 'utf8' },
  );
  return parseFfprobeValidation(raw, file, opts);
}

/**
 * Non-blocking async `ffprobe` validation so concurrent shard workers are never
 * stalled during shard verification.
 */
export async function verifyVideoAsync(file, opts) {
  const { onSpawn = null, ...validationOpts } = opts || {};
  const { stdout } = await runProcessAsync(
    'ffprobe',
    ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', file],
    { captureStdout: true, onSpawn },
  );
  return parseFfprobeValidation(stdout, file, validationOpts);
}

function safeResolveUnder(baseDir, relPath) {
  const clean = normalize(relPath).replace(/^([/\\])+/, '');
  if (!clean || clean.startsWith('..') || clean.includes('\0') || isAbsolute(clean)) {
    return null;
  }
  const full = resolve(baseDir, clean);
  const rel = relative(baseDir, full);
  if (rel.startsWith('..') || isAbsolute(rel)) return null;
  return existsSync(full) && statSync(full).isFile() ? full : null;
}

export function getSystemFontDirs({
  platform = process.platform,
  env = process.env,
  home = homedir(),
} = {}) {
  if (platform === 'win32') {
    const winDir = env.WINDIR || env.SystemRoot || 'C:\\Windows';
    const localAppData = env.LOCALAPPDATA || '';
    return [
      win32.join(winDir, 'Fonts'),
      localAppData ? win32.join(localAppData, 'Microsoft', 'Windows', 'Fonts') : null,
    ].filter(Boolean);
  }
  if (platform === 'darwin') {
    return [
      posix.join(home, 'Library', 'Fonts'),
      '/System/Library/Fonts',
    ];
  }
  return [
    '/usr/share/fonts',
    posix.join(home, '.local', 'share', 'fonts'),
  ];
}

export function buildFontLookup(fontsDir = null, options = {}) {
  const {
    platform = process.platform,
    env = process.env,
    home = homedir(),
    exists = existsSync,
    isFile = (p) => statSync(p).isFile(),
  } = options;
  const pathJoin = platform === 'win32' ? win32.join : join;
  const dirs = [
    fontsDir,
    env.NENGINE_FONTS_DIR,
    ...getSystemFontDirs({ platform, env, home }),
  ].filter(Boolean);

  const aliases = {
    'EBGaramond.ttf': ['EBGaramond-VariableFont_wght.ttf', 'EBGaramond-Regular.ttf', 'EBGaramond.ttf'],
    'EBGaramond-Italic.ttf': [
      'EBGaramond-Italic-VariableFont_wght.ttf',
      'EBGaramond-Italic.ttf',
    ],
  };

  return (name) => {
    if (!name || name.includes('..') || name.includes('/') || name.includes('\\')) return null;
    const candidates = aliases[name] || [name];
    for (const dir of dirs) {
      for (const candidate of candidates) {
        const file = pathJoin(dir, candidate);
        if (exists(file) && isFile(file)) return file;
      }
    }
    return null;
  };
}

/**
 * Even UHD frames in either orientation, plus 3:4 and 4:3 masters
 * with a long edge up to 4096. Video also requires encoder support.
 */
export function isCaptureSize(width, height) {
  return (
    [width, height].every((n) => Number.isInteger(n) && n > 0 && n % 2 === 0) &&
    ((Math.max(width, height) <= 3840 && Math.min(width, height) <= 2160) ||
      (Math.max(width, height) <= 4096 && Math.max(width, height)*3 === Math.min(width, height)*4))
  );
}

/**
 * Removes a temporary folder of a capture. Helpers of the browser may still write for a moment after it has
 * ended, so the folder is tried again; what cannot be removed is reported and never costs a finished capture.
 */
export function removeWorkDir(dir, logger = console, { retries = 12, delay = 150 } = {}) {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: retries, retryDelay: delay });
    return true;
  } catch (error) {
    (logger.warn ?? logger.log).call(logger, `[nengine:capture] temporary folder left behind (${error.code}): ${dir}`);
    return false;
  }
}

function hasCheckedCount(checked, mayBeZero = null) {
  if (typeof checked === 'number') return Number.isFinite(checked) && checked > 0;
  if (checked && typeof checked === 'object' && !Array.isArray(checked)) {
    const allowed = new Set(Array.isArray(mayBeZero) ? mayBeZero : []);
    let positive = 0;
    for (const [key, n] of Object.entries(checked)) {
      if (typeof n !== 'number' || !Number.isFinite(n) || n < 0) return false;
      if (n > 0) positive++;
      else if (!allowed.has(key)) return false;
    }
    return positive > 0;
  }
  return false;
}

/**
 * Runs pre-capture gates in order before any browser launches. Every gate runs
 * even when an earlier gate fails or throws. A gate passes only when `ok === true`
 * and every count in `checked` is above zero (except names listed in `report.mayBeZero`),
 * with at least one positive count; otherwise this throws an Error with
 * `code: 'CAPTURE_REFUSED'`, `reports`, and the first five findings.
 */
export async function runCaptureGates(gates, context) {
  if (!gates || gates.length === 0) return [];
  if (!Array.isArray(gates)) {
    throw new TypeError('gates must be an array of { name, run } objects');
  }
  for (const gate of gates) {
    if (!gate || typeof gate.name !== 'string' || !gate.name.trim() || typeof gate.run !== 'function') {
      throw new TypeError('each gate must provide a non-empty string `name` and a `run` function');
    }
  }

  const reports = [];
  const findings = [];

  for (const gate of gates) {
    let raw = null;
    let threw = false;
    let caught = null;
    try {
      raw = await gate.run(context);
    } catch (err) {
      threw = true;
      caught = err;
    }

    const rawViolations = Array.isArray(raw?.violations)
      ? raw.violations
      : Array.isArray(raw?.faults)
        ? raw.faults
        : [];
    const checked = raw && typeof raw === 'object' ? (raw.checked ?? null) : null;
    const checkedOk = hasCheckedCount(checked, raw?.mayBeZero);
    const passed = !threw && raw?.ok === true && checkedOk && rawViolations.length === 0;

    const gateViolations = [...rawViolations];
    if (threw) {
      gateViolations.push({
        code: 'GATE_ERROR',
        frame: null,
        message: caught?.message || String(caught),
      });
    } else if (!checkedOk) {
      gateViolations.push({
        code: 'NOTHING_CHECKED',
        frame: null,
        message: 'gate report has no checked count above zero',
      });
    } else if (!passed && gateViolations.length === 0) {
      gateViolations.push({
        code: 'GATE_FAILED',
        frame: null,
        message: 'gate returned ok !== true',
      });
    }

    reports.push({
      name: gate.name,
      ok: passed,
      checked,
      violations: gateViolations,
      ...(threw ? { error: caught } : {}),
      ...(raw && typeof raw === 'object' ? { report: raw } : {}),
    });

    if (!passed) {
      for (const v of gateViolations) {
        findings.push({
          gate: gate.name,
          code: v?.code ?? 'GATE_FAILED',
          frame: v?.frame ?? null,
          message: v?.message ?? String(v),
        });
      }
    }
  }

  const failedGates = reports.filter((r) => !r.ok);
  if (failedGates.length > 0) {
    const shown = findings.slice(0, 5);
    const lines = shown.map(
      (f) => `  - [${f.gate}] ${f.code} frame ${f.frame ?? '-'}: ${f.message}`,
    );
    if (findings.length > 5) {
      lines.push(`  (+${findings.length - 5} more)`);
    }
    const err = new Error(
      `Capture refused by gate(s) (${failedGates.map((g) => g.name).join(', ')}): ${findings.length} finding(s)\n${lines.join('\n')}`,
    );
    err.code = 'CAPTURE_REFUSED';
    err.reports = reports;
    throw err;
  }

  return reports;
}

/**
 * Builds the provenance record saved beside a finished film.
 * Contains file names only: no folders, no user names, and no dates.
 */
export function buildCaptureRecord({
  sceneAbs,
  outPath = null,
  audioPath = null,
  manifest,
  gateReports = [],
  encoder = null,
  proof = null,
}) {
  return {
    version: 1,
    scene: basename(resolve(sceneAbs)),
    film: outPath
      ? { name: basename(resolve(outPath)), sha256: hashFileContents(outPath) }
      : null,
    sound: audioPath
      ? { name: basename(resolve(audioPath)), sha256: hashFileContents(audioPath) }
      : null,
    ...(encoder ? { encoder } : {}),
    manifest,
    gates: (gateReports || []).map(({ name, ok, checked }) => ({ name, ok, checked })),
    ...(proof ? { proof } : {}),
  };
}

function parseProofUnitLine(line) {
  if (typeof line !== 'string') return null;
  const m = /^(\d+\.\.\d+)\s+([0-9a-f]{64})$/i.exec(line.trim());
  if (!m) return null;
  return { range: m[1], hash: m[2].toLowerCase() };
}

/**
 * Compares raw-pixel unit proof hashes between two capture records (record
 * objects or JSON file paths) and names the first unit that differs.
 */
export function compareRecords(a, b) {
  const load = (item) => (typeof item === 'string' ? JSON.parse(readFileSync(resolve(item), 'utf8')) : item);
  const recA = load(a);
  const recB = load(b);
  const listA = recA?.proof?.units;
  const listB = recB?.proof?.units;
  if (!Array.isArray(listA) || !Array.isArray(listB) || listA.length === 0 || listB.length === 0) {
    return {
      ok: false,
      equal: false,
      unitsChecked: 0,
      firstDiff: {
        index: 0,
        unit: 0,
        range: null,
        a: Array.isArray(listA) ? listA.length : null,
        b: Array.isArray(listB) ? listB.length : null,
        reason: 'missing_proof',
      },
    };
  }
  const len = Math.max(listA.length, listB.length);
  for (let i = 0; i < len; i++) {
    const rawA = listA[i] ?? null;
    const rawB = listB[i] ?? null;
    if (rawA === rawB && parseProofUnitLine(rawA)) continue;
    const parsedA = parseProofUnitLine(rawA);
    const parsedB = parseProofUnitLine(rawB);
    let reason = 'pixel_hash_mismatch';
    if (rawA === null || rawB === null) reason = 'unit_count_mismatch';
    else if (!parsedA || !parsedB) reason = 'malformed_proof_line';
    else if (parsedA.range !== parsedB.range) reason = 'unit_range_mismatch';
    return {
      ok: false,
      equal: false,
      unitsChecked: i + 1,
      firstDiff: {
        index: i,
        unit: i,
        range: parsedA?.range ?? parsedB?.range ?? null,
        a: rawA,
        b: rawB,
        reason,
      },
    };
  }
  return {
    ok: true,
    equal: true,
    unitsChecked: listA.length,
    firstDiff: null,
  };
}

/**
 * Writes a capture provenance record JSON atomically.
 */
export function writeCaptureRecord(recordPath, recordObj) {
  return writeFileAtomicSync(recordPath, JSON.stringify(recordObj, null, 2) + '\n');
}

function resolveRecordPath(record, targetFileOrDir) {
  const isDir = existsSync(targetFileOrDir) && statSync(targetFileOrDir).isDirectory();
  const baseDir = isDir ? targetFileOrDir : dirname(targetFileOrDir);
  if (record === true) {
    const stem = isDir ? 'capture' : basename(targetFileOrDir, extname(targetFileOrDir));
    return join(baseDir, `${stem}.json`);
  }
  if (typeof record !== 'string' || !record.trim()) {
    throw new RangeError('record must be a filename or path');
  }
  if (!isAbsolute(record) && !record.includes('/') && !record.includes('\\')) {
    return join(baseDir, record);
  }
  return resolve(record);
}

/**
 * Verifies that the current NEngine source tree and Three.js package match an
 * earlier record JSON. Throws with `code: 'CAPTURE_REFUSED'` on any mismatch.
 */
export function checkCapturePin(
  pinPath,
  {
    nengineSrcDir = join(NENGINE_ROOT, 'src'),
    threeRoot = null,
    NEngineSrcHash = null,
    threePackageHash = null,
  } = {},
) {
  const pinAbs = resolve(pinPath);
  if (!existsSync(pinAbs)) {
    throw new Error(`Missing pin record: ${pinAbs}`);
  }
  let data;
  try {
    data = JSON.parse(readFileSync(pinAbs, 'utf8'));
  } catch (err) {
    throw new Error(`Invalid pin record JSON (${basename(pinAbs)}): ${err?.message || err}`);
  }

  const expectedEngine = data?.manifest?.NEngineSrcHash ?? data?.NEngineSrcHash;
  const expectedThree = data?.manifest?.threePackageHash ?? data?.threePackageHash;
  if (typeof expectedEngine !== 'string' || typeof expectedThree !== 'string') {
    throw new Error(`Invalid pin record (${basename(pinAbs)}): missing NEngineSrcHash or threePackageHash`);
  }

  const actualEngine = NEngineSrcHash ?? hashDirectoryTree(nengineSrcDir);
  const actualThree = threePackageHash ?? hashThreePackage(threeRoot);
  const mismatched = [];
  if (actualEngine !== expectedEngine) mismatched.push('NEngineSrcHash');
  if (actualThree !== expectedThree) mismatched.push('threePackageHash');

  if (mismatched.length > 0) {
    const err = new Error(
      `Capture refused: engine pin mismatch (${mismatched.join(', ')}) against ${basename(pinAbs)}`,
    );
    err.code = 'CAPTURE_REFUSED';
    err.mismatched = mismatched;
    err.expected = { NEngineSrcHash: expectedEngine, threePackageHash: expectedThree };
    err.actual = { NEngineSrcHash: actualEngine, threePackageHash: actualThree };
    throw err;
  }

  return { ok: true, NEngineSrcHash: actualEngine, threePackageHash: actualThree };
}

/**
 * Re-hashes scene, engine `src/`, and `three` right before joining shards so a
 * file edited mid-capture can never silently mix two versions into one film.
 */
export function verifyCaptureInputsUnchanged({
  sceneAbs,
  nengineSrcDir = join(NENGINE_ROOT, 'src'),
  threeRoot = null,
  expected,
}) {
  const changed = [];
  const currentSceneFile = hashFileContents(sceneAbs);
  const currentSceneGraph = hashSceneImportGraph(sceneAbs);
  if (
    currentSceneFile !== expected.sceneFileContentHash ||
    currentSceneGraph.hash !== expected.sceneGraphHash
  ) {
    changed.push('scene');
  }
  if (hashDirectoryTree(nengineSrcDir) !== expected.NEngineSrcHash) {
    changed.push('engine');
  }
  if (hashThreePackage(threeRoot) !== expected.threePackageHash) {
    changed.push('three');
  }
  if (changed.length > 0) {
    const err = new Error(
      `Capture aborted before join: input changed during capture (${changed.join(', ')})`,
    );
    err.code = 'CAPTURE_INPUT_CHANGED';
    err.changed = changed;
    throw err;
  }
  return { ok: true };
}

function looksLikeThemePath(value) {
  return (
    typeof value === 'string' &&
    (value.includes('/') || value.includes('\\') || /\.(?:mjs|js|cjs)$/i.test(value))
  );
}

/**
 * Resolves a `--theme` value: built-in theme names and theme objects pass
 * through unchanged; a path to an ESM module loads its default export.
 */
export async function resolveThemeOption(theme) {
  if (typeof theme !== 'string' || !looksLikeThemePath(theme)) {
    return theme;
  }
  const abs = resolve(theme);
  if (!existsSync(abs)) {
    throw new Error(`Missing theme module: ${abs}`);
  }
  const mod = await import(pathToFileURL(abs).href);
  if (!('default' in mod) || mod.default == null) {
    throw new TypeError(`Theme module ${theme} must have a default export`);
  }
  const val = mod.default;
  if (typeof val !== 'string' && (typeof val !== 'object' || Array.isArray(val))) {
    throw new TypeError(`Theme module ${theme} default export must be a theme object or name`);
  }
  return val;
}

/**
 * Loads a CLI `--gate <file.mjs>` module whose default export is `run`.
 */
export async function loadGateModule(gatePath) {
  const abs = resolve(gatePath);
  if (!existsSync(abs)) {
    throw new Error(`Missing gate module: ${abs}`);
  }
  const mod = await import(pathToFileURL(abs).href);
  const run = mod.default;
  if (typeof run !== 'function') {
    throw new TypeError(`Gate module ${gatePath} must export a default run() function`);
  }
  const name =
    typeof mod.name === 'string' && mod.name.trim()
      ? mod.name.trim()
      : run.name && run.name !== 'default' && run.name !== 'run'
        ? run.name
        : basename(abs, extname(abs));
  return { name, run };
}

/**
 * Encodes every path segment of a served scene path with `encodeURIComponent`
 * so `#`, `?`, `%`, and spaces never truncate or corrupt browser module URLs.
 */
export function encodeSceneUrlPath(mountPrefix, relNativePath) {
  const encoded = relNativePath
    .split(sep)
    .filter(Boolean)
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${mountPrefix}/${encoded}`;
}

/**
 * Formats one FFmpeg concat demuxer `file '...'` line safely across platforms,
 * converting Windows backslashes to forward slashes and escaping single quotes.
 */
export function formatConcatLine(filePath, platform = process.platform) {
  const normalized = platform === 'win32' ? String(filePath).replace(/\\/g, '/') : String(filePath);
  return `file '${normalized.replace(/'/g, "'\\''")}'`;
}

/**
 * Joins verified GOP shards, stamps BT.709 bitstream VUI, muxes optional audio,
 * verifies the finished file BEFORE replacing any existing output, and cleans up
 * on failure or SIGINT/SIGTERM.
 */
export async function finalizeCapturedFilm({
  concatList,
  workDir,
  outPath,
  audioPath = null,
  start,
  end,
  width,
  height,
  fps,
  isHevc = false,
  ffCodecName = 'h264',
  force = false,
  logger = console,
}) {
  // Stamp BT.709 limited-range VUI into the H.264/HEVC bitstream without re-encoding
  // so container and frame headers agree (decoded pixels remain identical).
  const vBsf = isHevc
    ? 'hevc_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0'
    : 'h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1:video_full_range_flag=0';

  const buildVideoJoinArgs = (destFile) => [
    '-y',
    '-loglevel',
    'error',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    concatList,
    '-c:v',
    'copy',
    '-bsf:v',
    vBsf,
    ...(isHevc ? ['-tag:v', 'hvc1'] : []),
    '-colorspace',
    'bt709',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-color_range',
    'tv',
    '-map_metadata',
    '-1',
    '-fflags',
    '+bitexact',
    '-movflags',
    '+faststart',
    destFile,
  ];

  if (audioPath) {
    const joinedVideo = join(workDir, 'joined_video.mp4');
    await withPartSignalGuard(joinedVideo, async (guard) => {
      rmSync(joinedVideo, { force: true });
      guard.markPartOwned();
      await runProcessAsync('ffmpeg', buildVideoJoinArgs(joinedVideo), {
        onSpawn: guard.registerChild,
      });
      guard.releasePart();
    });
    const audioProbe = await probeMedia(audioPath, { countFrames: false });
    const isAac = audioProbe.audioCodec === 'aac';
    await muxFilmCore(joinedVideo, audioPath, outPath, {
      start: start / fps,
      copyAudio: isAac,
      force,
      logger,
      beforeRename: async (partPath, guard) => {
        await verifyVideoAsync(partPath, {
          width,
          height,
          fps,
          frameCount: end - start,
          withAudio: true,
          codecName: ffCodecName,
          onSpawn: guard.registerChild,
        });
      },
    });
    return;
  }

  const partOut = partPathFor(outPath);
  await withPartSignalGuard(partOut, async (guard) => {
    rmSync(partOut, { force: true });
    guard.markPartOwned();
    await runProcessAsync('ffmpeg', buildVideoJoinArgs(partOut), {
      onSpawn: guard.registerChild,
    });
    await verifyVideoAsync(partOut, {
      width,
      height,
      fps,
      frameCount: end - start,
      withAudio: false,
      codecName: ffCodecName,
      onSpawn: guard.registerChild,
    });
    if (guard.isInterrupted()) return await new Promise(() => {});
    renameWithRetry(partOut, outPath);
    guard.releasePart();
  });
}

/**
 * Builds the canonical picture-option subset recorded in the capture manifest
 * and forwarded to browser workers. Omits disabled options so default hashes
 * remain bit-identical.
 */
export function buildCapturePictureOptions({
  surround = null, shutter = 0, cleanContour = false, ambientOcclusion, scattering, colorGrade,
} = {}) {
  const { legacy: surroundSpec, ao } = resolveOcclusion(surround, ambientOcclusion);
  const air = normalizeScattering(scattering);
  const grade = normalizeColorGrade(colorGrade);
  const shutterSpan = normalizeShutterOption(shutter);
  const cleanContourOn = normalizeCleanContourOption(cleanContour);
  return {
    ...(surroundSpec ? { surround: surroundSpec } : {}),
    ...(shutterSpan > 0 ? { shutter: shutterSpan } : {}),
    ...(cleanContourOn ? { cleanContour: true } : {}),
    ...(ao ? { ambientOcclusion: ao } : {}),
    ...(air ? { scattering: air } : {}),
    ...(grade ? { colorGrade: grade } : {}),
  };
}

/**
 * Loads and validates an optional studio document (file path or plain object),
 * returning `null` when absent or empty so default manifests stay bit-identical.
 */
export async function resolveCaptureDocument(document) {
  if (!document) return null;
  let normalized;
  if (typeof document === 'string') {
    normalized = await loadStudioDocument(document);
  } else {
    const check = validateStudioDocument(document);
    if (!check.ok) {
      throw new RangeError(`Invalid studio document: ${check.errors.join('; ')}`);
    }
    normalized = check.normalized;
  }
  return isEmptyDocument(normalized) ? null : normalized;
}

/**
 * Builds the canonical `extraArgs` object hashed into `computeCaptureManifest()`.
 */
export function buildCaptureExtraArgs({
  bitrate,
  codec,
  quantizer = null,
  hardwareAcceleration,
  unitFrames,
  theme,
  bake,
  shadowCaching,
  requireMetal,
  surround = null,
  shutter = 0,
  cleanContour = false,
  ambientOcclusion, scattering, colorGrade,
  document = null,
  extraArgs = null,
}) {
  return {
    bitrate,
    codec,
    quantizer: quantizer ?? null,
    hardwareAcceleration,
    unitFrames,
    theme,
    bake: Boolean(bake),
    shadowCaching: Boolean(shadowCaching),
    requireMetal: Boolean(requireMetal),
    ...buildCapturePictureOptions({ surround, shutter, cleanContour, ambientOcclusion, scattering, colorGrade }),
    ...(document && !isEmptyDocument(document) ? { document } : {}),
    ...(extraArgs ? { custom: extraArgs } : {}),
  };
}

/**
 * Programmatic sharded capture entry point.
 */
export async function captureSharded(options) {
  const {
    scene,
    root: explicitRoot = null,
    stillsOnly = false,
    frames = null,
    names = null,
    dir = null,
    out = null,
    start = 0,
    end = 0,
    width = 1920,
    height = Math.round((width * 9) / 16),
    samples = width >= 3840 ? 4 : 1,
    fps = FPS,
    gop = GOP,
    unitFrames = null,
    workers: workersOpt = 'auto',
    polite = false,
    bitrate: explicitBitrate = null,
    codec = 'avc1.640034',
    quantizer = null,
    hardwareAcceleration = 'prefer-hardware',
    proof = false,
    theme = 'night_study',
    document = null,
    audio = null,
    gates = null,
    record = null,
    pin = null,
    force = false,
    keepShards = false,
    shardDir = null,
    resume = false,
    requireMetal = process.platform === 'darwin',
    allowSoftware = false,
    requireHardwareGpu = process.platform === 'win32' && !allowSoftware && hardwareAcceleration !== 'prefer-software',
    angleBackend = null,
    chromePath = null,
    threePath = null,
    fontsDir = null,
    bake = true,
    shadowCaching = true,
    surround = null,
    shutter = 0,
    cleanContour = false,
    ambientOcclusion, scattering, colorGrade,
    maxShardFrames = null,
    extraArgs = null,
    logger = console,
  } = options;

  if (!scene) throw new Error('captureSharded requires a `scene` module path');
  const sceneAbs = resolve(scene);
  if (!existsSync(sceneAbs)) throw new Error(`Missing scene module: ${sceneAbs}`);

  const threeRoot = resolveThreePackageRoot(threePath);
  const resolvedThemeOpt = await resolveThemeOption(theme);
  const resolvedDocument = await resolveCaptureDocument(document);

  if (!isCaptureSize(width, height)) {
    throw new RangeError('Use positive even dimensions up to 3840x2160 or a 4:3 frame up to 4096x3072 in either orientation');
  }
  if (![1, 4, 8, 16].includes(samples)) {
    throw new RangeError('samples must be one of 1, 4, 8, or 16');
  }
  const pictureOptions = buildCapturePictureOptions({ surround, shutter, cleanContour, ambientOcclusion, scattering, colorGrade });
  if (pictureOptions.surround && ![4, 8, 16].includes(samples)) {
    throw new RangeError(`surround shading needs 4, 8, or 16 samples (got ${samples})`);
  }
  if (pictureOptions.shutter && samples !== 8 && samples !== 16) {
    throw new RangeError(`motion blur (shutter > 0) requires 8 or 16 samples (got ${samples})`);
  }

  const isStills = Boolean(stillsOnly || (Array.isArray(frames) && frames.length > 0));
  let stillFrames = null;
  let stillOutputs = null;
  let outDir = null;
  let outPath = null;
  let audioPath = null;

  if (isStills) {
    if (!Array.isArray(frames) || !frames.length || !dir) {
      throw new RangeError('Stills mode requires non-empty `frames` array and `dir`');
    }
    stillFrames = frames.map((f) => Number(f));
    const stillNames =
      Array.isArray(names) && names.length
        ? names
        : stillFrames.map((f) => `frame_${String(f).padStart(6, '0')}`);
    if (stillNames.length !== stillFrames.length || stillNames.some((n) => !/^[\w.-]+$/.test(n))) {
      throw new RangeError('names must contain one plain filename per frame');
    }
    outDir = resolve(dir);
    stillOutputs = stillNames.map((n) => resolve(outDir, `${n}.png`));
    for (const f of stillOutputs) {
      if (existsSync(f) && !force) {
        throw new Error(`Output exists (pass force/--force to overwrite): ${f}`);
      }
    }
  } else {
    if (!out || !out.endsWith('.mp4')) {
      throw new RangeError('Video mode requires an `.mp4` `out` path');
    }
    if (!(end > start) || start % gop !== 0) {
      throw new RangeError(`Frame range [${start}, ${end}) must start on a ${gop}-frame GOP boundary`);
    }
    outPath = resolve(out);
    const partOut = partPathFor(outPath);
    if (sameFilePath(sceneAbs, outPath) || sameFilePath(sceneAbs, partOut)) {
      throw new RangeError(
        `captureSharded scene cannot be the same file as output or its part file: ${outPath}`,
      );
    }
    if (audio) {
      audioPath = resolve(audio);
      if (!existsSync(audioPath)) throw new Error(`Missing audio track: ${audioPath}`);
      if (sameFilePath(audioPath, outPath) || sameFilePath(audioPath, partOut)) {
        throw new RangeError(
          `captureSharded audio cannot be the same file as output or its part file: ${outPath}`,
        );
      }
    }
    if (existsSync(outPath) && !force) {
      throw new Error(`Output exists (pass force/--force to overwrite): ${outPath}`);
    }
  }

  // Consult Apple Silicon hardware profiler for automatic worker & VideoToolbox sizing.
  const hwProfile = probeHardware();
  const totalFrames = isStills ? stillFrames.length : end - start;
  const schedule = recommendSchedule({
    width,
    height,
    totalFrames,
    samples,
    gopFrames: gop,
    fps,
    profile: hwProfile,
  });

  const isAutoWorkers = workersOpt === 'auto' || workersOpt == null;
  const concurrency = isStills
    ? 1
    : isAutoWorkers
      ? Math.min(4, Math.max(1, schedule.captureWorkers))
      : Math.max(1, Math.min(8, Math.floor(Number(workersOpt))));

  const defaultBitrate =
    explicitBitrate ??
    Math.round((schedule.videoToolbox.bitrateMbps || (width >= 3840 ? 32 : 18)) * 1_000_000);
  const resolvedUnitFrames = isStills
    ? null
    : (unitFrames ?? maxShardFrames ?? (DEFAULT_UNIT_FRAMES % gop === 0 ? DEFAULT_UNIT_FRAMES : Math.ceil(DEFAULT_UNIT_FRAMES / gop) * gop));
  const isHevc = /^hvc1|^hev1/i.test(codec);
  const ffFormat = isHevc ? 'hevc' : 'h264';
  const ffCodecName = isHevc ? 'hevc' : 'h264';
  const useQuantizer = Number.isFinite(quantizer) && quantizer > 0;
  const encoderInfo = {
    codec,
    hardwareAcceleration,
    bitrateMode: useQuantizer ? 'quantizer' : 'variable',
    ...(useQuantizer ? { quantizer } : { bitrate: defaultBitrate }),
  };

  const unitSpecs = isStills
    ? [{ index: 0, frames: stillFrames, start: 0, end: stillFrames.length, count: stillFrames.length }]
    : planUnits(start, end, { gop, unitFrames: resolvedUnitFrames });

  // Deterministic unit-cache manifest + per-manifest directory isolation:
  // every distinct scene/dependency/engine/Three.js/font/unit/encoding hash writes into
  // `path.join(baseWorkDir, manifestHash.slice(0, 16))` and commits `.mp4.ok` +
  // `manifest.json` atomically ONLY AFTER each unit passes verification.
  // Gates and worker count are intentionally omitted from the manifest so output
  // and resume behavior never depend on how many workers ran.
  let expectedManifest = null;
  let manifestPath = null;
  if (!isStills) {
    expectedManifest = computeCaptureManifest({
      sceneAbs,
      threeRoot,
      fontsDir,
      width,
      height,
      fps,
      samples,
      gopFrames: gop,
      startFrame: start,
      endFrame: end,
      extraArgs: buildCaptureExtraArgs({
        bitrate: defaultBitrate,
        codec,
        quantizer,
        hardwareAcceleration,
        unitFrames: resolvedUnitFrames,
        theme: resolvedThemeOpt,
        bake,
        shadowCaching,
        requireMetal,
        surround,
        shutter,
        cleanContour,
        ambientOcclusion, scattering, colorGrade,
        document: resolvedDocument,
        extraArgs,
      }),
    });
  }

  // Enforce engine pin and pre-capture gates before any browser launches.
  if (pin) {
    checkCapturePin(pin, {
      threeRoot,
      ...(expectedManifest
        ? {
            NEngineSrcHash: expectedManifest.NEngineSrcHash,
            threePackageHash: expectedManifest.threePackageHash,
          }
        : {}),
    });
  }

  let gateReports = [];
  if (gates && gates.length > 0) {
    const gateContext = isStills
      ? { scene: sceneAbs, frames: [...stillFrames], fps, width, height, theme: resolvedThemeOpt }
      : { scene: sceneAbs, start, end, fps, width, height, theme: resolvedThemeOpt };
    gateReports = await runCaptureGates(gates, gateContext);
  }

  const chrome = findChromeExecutable(chromePath);
  if (!chrome) {
    throw new Error(
      'Missing Google Chrome / Chromium executable (install Chrome or set NENGINE_CHROME_PATH)',
    );
  }

  if (isStills) {
    mkdirSync(outDir, { recursive: true });
  } else {
    mkdirSync(dirname(outPath), { recursive: true });
  }

  const gpuLabel =
    hwProfile.gpu.metalVersion ||
    (hwProfile.gpu.encoder
      ? `${hwProfile.gpu.model} / ${hwProfile.gpu.encoder.toUpperCase()}`
      : hwProfile.gpu.model || 'generic');
  logger.log(
    `[nengine:capture] ${width}x${height} @ ${fps}fps | ${samples}x4=${samples * 4}x AA | ` +
      `${isStills ? `${stillFrames.length} still(s)` : `${totalFrames} frames across ${unitSpecs.length} unit(s) (${resolvedUnitFrames} f/unit), up to ${concurrency} worker(s)`} | ` +
      `host: ${hwProfile.cpu.brand} (${gpuLabel})`,
  );

  // Determine how the scene module is served to the headless page.
  const relToNEngine = relative(NENGINE_ROOT, sceneAbs);
  const sceneInsideNEngine = !relToNEngine.startsWith('..') && !isAbsolute(relToNEngine);
  const sceneMountRoot = sceneInsideNEngine
    ? NENGINE_ROOT
    : resolve(explicitRoot || dirname(sceneAbs));
  const sceneUrl = sceneInsideNEngine
    ? encodeSceneUrlPath('nengine', relToNEngine)
    : encodeSceneUrlPath('scene', relative(sceneMountRoot, sceneAbs));

  const baseWorkDir = shardDir
    ? (mkdirSync(resolve(shardDir), { recursive: true }), resolve(shardDir))
    : mkdtempSync(join(tmpdir(), 'nengine-capture-'));
  const ownsWorkDir = !shardDir;
  const workDir = isStills
    ? baseWorkDir
    : (mkdirSync(resolveManifestShardDir(baseWorkDir, expectedManifest.manifestHash), { recursive: true }),
      resolveManifestShardDir(baseWorkDir, expectedManifest.manifestHash));
  if (!isStills) {
    manifestPath = join(workDir, 'manifest.json');
  }
  const resolveFont = buildFontLookup(fontsDir);

  const authToken = randomUUID();
  const prefix = `/${authToken}/`;
  const unitStates = unitSpecs.map((spec) => {
    const tag = isStills
      ? `stills_${String(spec.index).padStart(4, '0')}`
      : `unit_${String(spec.start).padStart(7, '0')}_${String(spec.end).padStart(7, '0')}`;
    const mp4 = join(workDir, `${tag}.mp4`);
    return {
      ...spec,
      completed: 0,
      attempts: 0,
      assignedWorker: null,
      stream: join(workDir, `${tag}.${ffFormat}`),
      mp4,
      okMarker: shardOkMarkerPath(mp4),
      done: null,
      stats: null,
      proofHash: null,
      resumed: false,
      startedAt: null,
    };
  });

  if (!isStills && resume) {
    if (!existsSync(manifestPath)) {
      logger.log(
        `[nengine:capture] --resume: no prior verified manifest for ${expectedManifest.manifestHash.slice(0, 16)} in ${workDir}; rendering cleanly`,
      );
    } else {
      let existing = null;
      try {
        existing = JSON.parse(readFileSync(manifestPath, 'utf8'));
      } catch {
        existing = null;
      }
      const check = manifestMatches(existing, expectedManifest);
      if (check.match) {
        logger.log(
          `[nengine:capture] --resume manifest verified 100% (${expectedManifest.manifestHash.slice(0, 16)})`,
        );
      } else {
        logger.log(
          `[nengine:capture] --resume refused: stale manifest.json mismatch (${check.mismatchedFields.join(', ')}); re-rendering units cleanly`,
        );
        for (const u of unitStates) {
          rmSync(u.okMarker, { force: true });
          rmSync(u.mp4, { force: true });
          rmSync(u.stream, { force: true });
        }
      }
    }
  }

  // Bound concurrent async ffmpeg/ffprobe wrap processes without stalling HTTP uploads.
  const runWrapTask = createAsyncSemaphore(Math.max(1, Math.min(2, concurrency)));
  const runManifestCommit = createAsyncSemaphore(1);

  if (!isStills && resume) {
    for (const unit of unitStates) {
      const reuse = isShardReusable({
        shardMp4: unit.mp4,
        okMarkerPath: unit.okMarker,
        manifestPath,
        expectedManifest,
        shardSpec: unit,
        requireProof: Boolean(proof),
      });
      if (reuse.reusable) {
        try {
          await runWrapTask(() =>
            verifyVideoAsync(unit.mp4, {
              width,
              height,
              fps,
              frameCount: unit.count,
              withAudio: false,
              codecName: ffCodecName,
            }),
          );
          unit.resumed = true;
          unit.completed = unit.count;
          unit.proofHash = reuse.proofHash;
          logger.log(
            `[nengine:capture] unit ${unit.index}: resumed verified frames ${unit.start}-${unit.end - 1}`,
          );
        } catch {
          rmSync(unit.okMarker, { force: true });
          rmSync(unit.mp4, { force: true });
          rmSync(unit.stream, { force: true });
        }
      }
    }
  }

  let origin = null;
  const startedAt = performance.now();
  const activeWorkers = new Map();
  let remainingUnits = isStills ? stillFrames.length : unitStates.filter((u) => !u.resumed).length;
  let poolCtrl = null;
  let peakWorkers = 1;

  const governor = isStills
    ? null
    : createGovernor({
        kind: 'capture',
        max: concurrency,
        initial: 1,
        needBytes: estimateCaptureWorkerBytes(width, height),
        fixed: !isAutoWorkers,
        waitForDelivery: true,
        log: (line) => logger.log(line),
        childPids: () => [...activeWorkers.values()].map((w) => w.browser?.pid).filter(Boolean),
        onUrgentDrop: () => {
          poolCtrl?.evictYoungest('critical memory pressure (level 4)');
        },
        onChange: ({ to }) => {
          if (to > peakWorkers) peakWorkers = to;
          poolCtrl?.reconcile();
        },
      });
  if (governor) {
    governor.setPending(remainingUnits);
    try {
      await governor.waitUntilFits();
    } catch (err) {
      governor.stop();
      throw err;
    }
    peakWorkers = Math.max(peakWorkers, governor.allowed());
  }

  function resolveHttpAsset(reqPath) {
    if (reqPath.startsWith('fonts/')) {
      return resolveFont(reqPath.slice('fonts/'.length));
    }
    if (reqPath.startsWith('__nengine_three__/')) {
      return safeResolveUnder(threeRoot, reqPath.slice('__nengine_three__/'.length));
    }
    if (reqPath.startsWith('nengine/')) {
      return safeResolveUnder(NENGINE_ROOT, reqPath.slice('nengine/'.length));
    }
    if (reqPath.startsWith('scene/')) {
      return safeResolveUnder(sceneMountRoot, reqPath.slice('scene/'.length));
    }
    return null;
  }

  async function wrapAndCommitUnit(unit) {
    const wrapArgs = [
      '-y',
      '-loglevel',
      'error',
      '-r',
      String(fps),
      '-f',
      ffFormat,
      '-i',
      unit.stream,
      '-c:v',
      'copy',
      '-bsf:v',
      `setts=pts=N/(${fps}*TB):dts=N/(${fps}*TB)`,
      ...(isHevc ? ['-tag:v', 'hvc1'] : []),
      '-map_metadata',
      '-1',
      '-fflags',
      '+bitexact',
      unit.mp4,
    ];
    await runWrapTask(async () => {
      await runProcessAsync('ffmpeg', wrapArgs);
      await verifyVideoAsync(unit.mp4, {
        width,
        height,
        fps,
        frameCount: unit.count,
        withAudio: false,
        codecName: ffCodecName,
      });
    });
    await runManifestCommit(async () => {
      commitVerifiedShard({
        shardMp4: unit.mp4,
        okMarkerPath: unit.okMarker,
        manifestPath,
        expectedManifest,
        shardSpec: unit,
        proofHash: unit.proofHash,
      });
    });
    if (!keepShards && !shardDir) {
      rmSync(unit.stream, { force: true });
    }
  }

  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    if (
      !url.pathname.startsWith(prefix) ||
      `http://${req.headers.host}` !== origin ||
      (req.method === 'POST' && req.headers.origin !== origin)
    ) {
      res.writeHead(403).end();
      return;
    }

    const reqPath = decodeURIComponent(url.pathname.slice(prefix.length));
    const workerParam = url.searchParams.get('worker');
    const isWorkerReq = workerParam !== null;
    const workerId = isWorkerReq ? Number(workerParam) : null;
    const worker = isWorkerReq ? activeWorkers.get(workerId) : null;
    const unitParam = url.searchParams.get('unit');
    const shard = !isWorkerReq ? unitStates[Number(url.searchParams.get('shard') || 0)] : null;

    try {
      if (req.method === 'GET') {
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'",
        );
        res.setHeader('Cache-Control', 'no-store');

        if (reqPath === 'ping') {
          res.setHeader('Content-Type', 'text/plain; charset=utf-8');
          res.end('ok');
          return;
        }

        if (reqPath === 'config.json') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          if (isWorkerReq) {
            if (!worker) {
              res.writeHead(404).end();
              return;
            }
            worker.watchdog.touch();
            res.end(
              JSON.stringify({
                width,
                height,
                samples,
                fps,
                gop,
                bitrate: defaultBitrate,
                codec,
                quantizer,
                hardwareAcceleration,
                highWaterQueue: schedule.videoToolbox.highWaterQueue,
                lowWaterQueue: schedule.videoToolbox.lowWaterQueue,
                theme: resolvedThemeOpt,
                ...(resolvedDocument ? { document: resolvedDocument } : {}),
                sceneUrl,
                requireMetal: Boolean(requireMetal && !allowSoftware),
                requireHardwareGpu: Boolean(requireHardwareGpu && !allowSoftware),
                bake,
                shadowCaching,
                ...pictureOptions,
                proof: Boolean(proof),
                frames: null,
              }),
            );
            return;
          }
          res.end(
            JSON.stringify({
              width,
              height,
              samples,
              fps,
              gop,
              bitrate: defaultBitrate,
              codec,
              quantizer,
              hardwareAcceleration,
              highWaterQueue: schedule.videoToolbox.highWaterQueue,
              lowWaterQueue: schedule.videoToolbox.lowWaterQueue,
              theme: resolvedThemeOpt,
              ...(resolvedDocument ? { document: resolvedDocument } : {}),
              sceneUrl,
              requireMetal: Boolean(requireMetal && !allowSoftware),
              requireHardwareGpu: Boolean(requireHardwareGpu && !allowSoftware),
              bake,
              shadowCaching,
              ...pictureOptions,
              proof: Boolean(proof),
              frames: shard.frames || null,
              start: shard.start,
              count: shard.count,
            }),
          );
          return;
        }

        if (reqPath === 'next' && isWorkerReq) {
          if (!worker) {
            res.writeHead(404).end();
            return;
          }
          worker.watchdog.touch();
          const job = worker.ctrl.nextUnit();
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          if (job.done) {
            worker.currentUnit = null;
            res.end(JSON.stringify({ done: true }));
            return;
          }
          const unit = job.unit;
          rmSync(unit.okMarker, { force: true });
          rmSync(unit.mp4, { force: true });
          rmSync(unit.stream, { force: true });
          unit.completed = 0;
          unit.proofHash = null;
          unit.stats = null;
          unit.assignedWorker = workerId;
          unit.startedAt = performance.now();
          worker.currentUnit = unit;
          res.end(
            JSON.stringify({
              done: false,
              unit: unit.index,
              start: unit.start,
              count: unit.count,
            }),
          );
          return;
        }

        const file = resolveHttpAsset(reqPath);
        if (!file) {
          res.writeHead(404).end();
          return;
        }
        const mime = MIME_TYPES[extname(file).toLowerCase()] || 'application/octet-stream';
        res.setHeader('Content-Type', mime);
        res.end(await readFile(file));
        return;
      }

      if (req.method !== 'POST') {
        res.writeHead(405).end();
        return;
      }

      const chunks = [];
      let totalBytes = 0;
      for await (const chunk of req) {
        totalBytes += chunk.length;
        if (totalBytes > 96 * 1024 * 1024) throw new Error('Oversized capture upload');
        chunks.push(chunk);
      }
      const body = Buffer.concat(chunks);

      if (isWorkerReq) {
        if (!worker) {
          res.writeHead(409).end();
          return;
        }
        worker.watchdog.touch();
        const unit = unitParam !== null ? unitStates[Number(unitParam)] : worker.currentUnit;

        if (reqPath === 'worker-done') {
          worker.cleanDone = true;
          res.end('ok');
          worker.done.resolve();
          return;
        }

        if (reqPath === 'error') {
          const msg = body.toString('utf8') || 'Unknown scene error';
          res.end('ok');
          worker.ctrl.failUnit(
            unit ?? null,
            new Error(`${unit ? `Unit ${unit.index}` : `Worker ${workerId}`}: ${msg}`),
            { retryable: false },
          );
          return;
        }

        if (reqPath === 'unit-error') {
          let detail = body.toString('utf8');
          try {
            const parsed = JSON.parse(detail);
            detail = parsed.message || detail;
          } catch {
            // keep raw string
          }
          res.end('ok');
          if (unit && unit.assignedWorker === workerId) {
            unit.assignedWorker = null;
            worker.currentUnit = null;
            worker.ctrl.failUnit(unit, new Error(`Unit ${unit.index}: ${detail}`), { retryable: true });
          } else {
            worker.ctrl.failUnit(null, new Error(`Worker ${workerId}: ${detail}`), { retryable: true });
          }
          return;
        }

        if (!unit || unit.assignedWorker !== workerId || worker.ctrl.isAborted()) {
          res.writeHead(409).end();
          return;
        }

        if (reqPath === 'done') {
          if (unit.completed !== unit.count) {
            const err = new Error(`Unit ${unit.index} finished with ${unit.completed}/${unit.count} frames`);
            unit.assignedWorker = null;
            worker.currentUnit = null;
            res.writeHead(409).end();
            worker.ctrl.failUnit(unit, err, { retryable: true });
            return;
          }
          const parsedStats = JSON.parse(body.toString('utf8') || '{}');
          if (parsedStats.device) {
            try {
              assertHardwareRenderer(parsedStats.device, {
                requireMetal,
                requireHardwareGpu,
                allowSoftware,
              });
            } catch (gpuErr) {
              unit.assignedWorker = null;
              worker.currentUnit = null;
              res.writeHead(409).end();
              worker.ctrl.failUnit(unit, gpuErr, { retryable: false });
              return;
            }
          }
          if (proof && (typeof parsedStats.proofHash !== 'string' || !/^[0-9a-f]{64}$/i.test(parsedStats.proofHash))) {
            const err = new Error(`Unit ${unit.index} missing valid raw-pixel proof hash`);
            unit.assignedWorker = null;
            worker.currentUnit = null;
            res.writeHead(409).end();
            worker.ctrl.failUnit(unit, err, { retryable: true });
            return;
          }
          unit.stats = parsedStats;
          unit.proofHash = parsedStats.proofHash || null;
          worker.watchdog.touch();
          let workerBytes = null;
          try {
            const [measuredBytes] = await Promise.all([
              worker.browser?.pid ? readWorkerMemoryBytes(worker.browser.pid) : Promise.resolve(null),
              wrapAndCommitUnit(unit),
            ]);
            workerBytes = measuredBytes;
          } catch (wrapErr) {
            if (unit.assignedWorker === workerId) {
              unit.assignedWorker = null;
              worker.currentUnit = null;
              worker.ctrl.failUnit(unit, wrapErr, { retryable: true });
            }
            res.writeHead(500).end();
            return;
          }
          if (unit.assignedWorker !== workerId || worker.ctrl.isAborted()) {
            res.writeHead(409).end();
            return;
          }
          worker.watchdog.touch();
          unit.assignedWorker = null;
          worker.currentUnit = null;
          worker.completedUnits++;
          const unitWallSec = unit.startedAt != null
            ? (performance.now() - unit.startedAt) / 1000
            : (unit.stats?.seconds ?? 0);
          const rate = unit.stats?.seconds > 0 ? (unit.count / unit.stats.seconds).toFixed(1) : '?';
          logger.log(
            `[nengine:capture] unit ${unit.index}: frames ${unit.start}-${unit.end - 1} verified (${rate} fps, ` +
              `shadowUpdates=${unit.stats?.shadowUpdates ?? 0}, shadowSkips=${unit.stats?.shadowSkips ?? 0}, ` +
              `fastFrames=${unit.stats?.fastFrames ?? 0})`,
          );
          worker.ctrl.completeUnit(unit, unit);
          if (governor) {
            remainingUnits = Math.max(0, remainingUnits - 1);
            governor.setPending(remainingUnits);
            governor.report({
              frames: unit.count,
              seconds: unitWallSec > 0 ? unitWallSec : (unit.stats?.seconds ?? 0),
              bytes: workerBytes,
              startedAt: unit.startedAt,
              warmup: worker.completedUnits === 1,
            });
            await governor.tick();
          }
          res.end('ok');
          return;
        }

        if (!totalBytes) {
          res.writeHead(400).end();
          unit.assignedWorker = null;
          worker.currentUnit = null;
          worker.ctrl.failUnit(unit, new Error(`Unit ${unit.index}: empty capture upload`), { retryable: true });
          return;
        }

        if (/^chunk\/\d+$/.test(reqPath)) {
          const next = Number(reqPath.slice('chunk/'.length));
          if (next <= unit.completed || next > unit.count) {
            const err = new Error(`Unit ${unit.index}: out-of-order chunk (${next}, had ${unit.completed})`);
            unit.assignedWorker = null;
            worker.currentUnit = null;
            res.writeHead(409).end();
            worker.ctrl.failUnit(unit, err, { retryable: true });
            return;
          }
          if (unit.completed) {
            await appendFile(unit.stream, body);
          } else {
            await writeFile(unit.stream, body);
          }
          unit.completed = next;
          worker.watchdog.touch();
          if (!worker.hasDelivered) {
            worker.hasDelivered = true;
            if (governor) {
              let delivered = 0;
              for (const w of activeWorkers.values()) {
                if (w.hasDelivered && !w.cleanDone && !w.ctrl.isAborted()) delivered++;
              }
              if (delivered >= governor.allowed()) {
                governor.workerDelivered();
              }
            }
          }
          res.end('ok');
          return;
        }

        res.writeHead(404).end();
        return;
      }

      // Stills mode (?shard=0)
      if (!shard) {
        res.writeHead(405).end();
        return;
      }
      if (reqPath === 'error') {
        throw new Error(`Shard ${shard.index}: ${body.toString('utf8')}`);
      }
      if (reqPath === 'done') {
        if (shard.completed !== shard.count) {
          throw new Error(`Shard ${shard.index} finished with ${shard.completed}/${shard.count} frames`);
        }
        shard.stats = JSON.parse(body.toString('utf8') || '{}');
        if (shard.stats?.device) {
          assertHardwareRenderer(shard.stats.device, {
            requireMetal,
            requireHardwareGpu,
            allowSoftware,
          });
        }
        res.end('ok');
        shard.done.resolve();
        return;
      }
      if (!totalBytes) throw new Error('Empty capture upload');

      if (shard.frames && reqPath === `still/${shard.frames[shard.completed]}`) {
        await writeFile(stillOutputs[shard.completed], body);
        shard.completed++;
        logger.log(
          `[nengine:capture] still ${shard.completed}/${shard.count}: ${stillOutputs[shard.completed - 1]} (${((performance.now() - startedAt) / 1000).toFixed(1)} s)`,
        );
      } else {
        throw new Error(`Unexpected capture endpoint: ${reqPath}`);
      }

      shard.watchdog?.touch();
      res.end('ok');
    } catch (err) {
      if (!res.headersSent) res.writeHead(500).end();
      if (shard?.done) shard.done.reject(err);
      else logger.error(err);
    }
  });

  function buildChromeArgs(profileDir, pageUrl) {
    return buildChromeLaunchArgs(profileDir, pageUrl, { angleBackend });
  }

  function reapBrowserTreeWin32(pid) {
    if (!pid) return false;
    try {
      execFileSync('taskkill', ['/T', '/F', '/PID', String(pid)], {
        stdio: 'ignore',
        timeout: 5000,
        windowsHide: true,
      });
      return true;
    } catch {
      return false;
    }
  }

  async function stopBrowser(browser, profileDir) {
    browser.removeAllListeners('exit');
    if (browser.exitCode === null && !browser.signalCode) {
      const closed = once(browser, 'exit');
      if (process.platform === 'win32') {
        if (!reapBrowserTreeWin32(browser.pid)) {
          try {
            browser.kill();
          } catch {
            // already exited
          }
        }
      } else {
        try {
          browser.kill();
        } catch {
          // already exited
        }
      }
      const killTimer = setTimeout(() => {
        if (process.platform === 'win32') {
          reapBrowserTreeWin32(browser.pid);
        }
        try {
          browser.kill('SIGKILL');
        } catch {
          // already exited
        }
      }, 5000);
      await closed;
      clearTimeout(killTimer);
    }
    browser.stderr?.destroy();
    removeWorkDir(profileDir, logger);
  }

  async function runStillsShard(shard) {
    shard.done = Promise.withResolvers();
    shard.completed = 0;
    shard.watchdog = createWatchdog();

    const profileDir = mkdtempSync(join(workDir, 'profile-'));
    const browser = spawn(
      chrome,
      buildChromeArgs(profileDir, `${origin}${prefix}nengine/src/capture/capture.html?shard=${shard.index}`),
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    if (polite && browser.pid) {
      try { setPriority(browser.pid, 10); } catch {}
    }
    let stderrTail = '';
    browser.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1500);
    });
    browser.on('error', shard.done.reject);
    browser.on('exit', (code) => {
      shard.done.reject(new Error(`Browser for stills exited (${code}): ${stderrTail}`));
    });

    const watchdog = setInterval(() => {
      if (shard.watchdog.expired()) {
        shard.done.reject(new Error(`Stills capture: no frame data for 180 s`));
      }
    }, 5000);

    try {
      await shard.done.promise;
    } finally {
      clearInterval(watchdog);
      await stopBrowser(browser, profileDir);
    }
    return shard;
  }

  async function spawnVideoWorker(workerId, ctrl) {
    const profileDir = mkdtempSync(join(workDir, `profile-w${workerId}-`));
    const done = Promise.withResolvers();
    const worker = {
      id: workerId,
      ctrl,
      done,
      profileDir,
      currentUnit: null,
      cleanDone: false,
      hasDelivered: false,
      completedUnits: 0,
      watchdog: createWatchdog(),
    };
    activeWorkers.set(workerId, worker);

    const browser = spawn(
      chrome,
      buildChromeArgs(profileDir, `${origin}${prefix}nengine/src/capture/capture.html?worker=${workerId}`),
      { stdio: ['ignore', 'ignore', 'pipe'] },
    );
    worker.browser = browser;
    if (polite && browser.pid) {
      try { setPriority(browser.pid, 10); } catch {}
    }

    let stderrTail = '';
    browser.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1500);
    });
    browser.on('error', (err) => {
      if (!worker.cleanDone && !ctrl.isAborted()) {
        const u = worker.currentUnit;
        if (u && u.assignedWorker === workerId) u.assignedWorker = null;
        worker.currentUnit = null;
        ctrl.failUnit(u ?? null, err, { retryable: true });
      }
      done.resolve();
    });
    browser.on('exit', (code, signal) => {
      if (!worker.cleanDone && !ctrl.isAborted()) {
        const why = signal ? `signal ${signal}` : `code ${code}`;
        const u = worker.currentUnit;
        if (u && u.assignedWorker === workerId) u.assignedWorker = null;
        worker.currentUnit = null;
        ctrl.failUnit(
          u ?? null,
          new Error(`Browser for worker ${workerId} exited (${why})${stderrTail ? `: ${stderrTail}` : ''}`),
          { retryable: true },
        );
      }
      done.resolve();
    });

    ctrl.signal.onAbort(() => {
      const u = worker.currentUnit;
      if (u && u.assignedWorker === workerId) u.assignedWorker = null;
      worker.currentUnit = null;
      done.resolve();
    });

    const watchdog = setInterval(() => {
      if (ctrl.isAborted() || worker.cleanDone) return;
      if (worker.watchdog.expired()) {
        const u = worker.currentUnit;
        if (u && u.assignedWorker === workerId) u.assignedWorker = null;
        worker.currentUnit = null;
        ctrl.failUnit(
          u ?? null,
          new Error(`${u ? `Unit ${u.index}` : `Worker ${workerId}`}: no frame data for 180 s`),
          { retryable: true },
        );
      }
    }, 5000);

    try {
      await done.promise;
    } finally {
      clearInterval(watchdog);
      activeWorkers.delete(workerId);
      await stopBrowser(browser, profileDir);
    }
  }

  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${server.address().port}`;

    if (isStills) {
      await runStillsShard(unitStates[0]);
      const s = unitStates[0].stats || {};
      logger.log(
        `[nengine:capture] renderer=${s.device}; calls=${s.calls}, triangles=${s.triangles}, ` +
          `seconds=${(s.seconds ?? 0).toFixed(2)}`,
      );
      return { mode: 'stills', outputs: stillOutputs, stats: s, schedule };
    }

    const joinedUnits = await runUnitPool(unitStates, {
      allowedWorkers: () => governor.allowed(),
      spawnWorker: spawnVideoWorker,
      onPoolReady(ctrl) {
        poolCtrl = ctrl;
      },
      onStepDown({ unit, workerId, reason }) {
        const firstLine = String(reason ?? '').split(/\r?\n/)[0].trim().slice(0, 200);
        const nextLimit = governor.stepDown(firstLine);
        logger.log(
          `[nengine:capture] worker ${workerId} failed${unit ? ` unit ${unit.index} (re-queued)` : ''}: ` +
            `${firstLine}; stepping down to ${nextLimit} worker(s)`,
        );
      },
    });

    // Re-hash scene, engine, and three right before joining so mid-capture edits
    // can never mix two versions into one film.
    verifyCaptureInputsUnchanged({
      sceneAbs,
      threeRoot,
      expected: expectedManifest,
    });

    const concatList = join(workDir, 'shards.txt');
    writeFileSync(
      concatList,
      joinedUnits.map((u) => formatConcatLine(u.mp4)).join('\n') + '\n',
    );

    await finalizeCapturedFilm({
      concatList,
      workDir,
      outPath,
      audioPath,
      start,
      end,
      width,
      height,
      fps,
      isHevc,
      ffCodecName,
      force,
      logger,
    });

    const proofObj = proof
      ? {
          algorithm: 'sha256',
          unitFrames: resolvedUnitFrames,
          units: joinedUnits.map((u) => `${u.start}..${u.end} ${u.proofHash}`),
        }
      : null;

    let recordPath = null;
    if (record) {
      const recordObj = buildCaptureRecord({
        sceneAbs,
        outPath,
        audioPath,
        manifest: expectedManifest,
        gateReports,
        encoder: encoderInfo,
        proof: proofObj,
      });
      recordPath = writeCaptureRecord(resolveRecordPath(record, outPath), recordObj);
    }

    const elapsedSec = (performance.now() - startedAt) / 1000;
    const aggFps = (end - start) / Math.max(0.001, elapsedSec);
    const totalShadowUpdates = joinedUnits.reduce((acc, u) => acc + (u.stats?.shadowUpdates ?? 0), 0);
    const totalShadowSkips = joinedUnits.reduce((acc, u) => acc + (u.stats?.shadowSkips ?? 0), 0);
    const totalFastFrames = joinedUnits.reduce((acc, u) => acc + (u.stats?.fastFrames ?? 0), 0);
    logger.log(
      `[nengine:capture] verified ${outPath}: ${end - start} frames, has_b_frames=0, ` +
        `${aggFps.toFixed(1)} fps aggregate across ${joinedUnits.length} unit(s), peak ${peakWorkers} worker(s) ` +
        `(shadowUpdates=${totalShadowUpdates}, shadowSkips=${totalShadowSkips}, fastFrames=${totalFastFrames})`,
    );

    return {
      mode: 'video',
      out: outPath,
      frames: end - start,
      shards: joinedUnits.length,
      units: joinedUnits.map((u) => ({
        index: u.index,
        start: u.start,
        end: u.end,
        count: u.count,
        resumed: Boolean(u.resumed),
        attempts: u.attempts,
        ...(proof ? { proofHash: u.proofHash } : {}),
      })),
      workers: peakWorkers,
      decisions: [...governor.decisions],
      elapsedSeconds: elapsedSec,
      aggregateFps: aggFps,
      shadowUpdates: totalShadowUpdates,
      shadowSkips: totalShadowSkips,
      fastFrames: totalFastFrames,
      resumedShards: joinedUnits.filter((u) => u.resumed).length,
      manifest: expectedManifest,
      schedule,
      ...(proofObj ? { proof: proofObj } : {}),
      ...(recordPath ? { record: recordPath } : {}),
    };
  } finally {
    governor?.stop();
    server.close();
    server.closeAllConnections?.();
    if (ownsWorkDir && !keepShards) {
      removeWorkDir(baseWorkDir, logger);
    } else if (keepShards || shardDir) {
      logger.log(`[nengine:capture] shard directory retained: ${workDir}`);
    }
  }
}

// ---------------------------------------------------------------------------
// CLI Entry Point (only executed when invoked directly)
// ---------------------------------------------------------------------------

async function runCli() {
  const { values: args } = parseArgs({
    options: {
      scene: { type: 'string' },
      root: { type: 'string' },
      'stills-only': { type: 'boolean', default: false },
      frames: { type: 'string' },
      names: { type: 'string' },
      dir: { type: 'string' },
      out: { type: 'string' },
      range: { type: 'string' },
      total: { type: 'string' },
      workers: { type: 'string', default: 'auto' },
      polite: { type: 'boolean', default: false },
      width: { type: 'string', default: '1920' },
      height: { type: 'string' },
      samples: { type: 'string' },
      fps: { type: 'string', default: String(FPS) },
      gop: { type: 'string', default: String(GOP) },
      'unit-frames': { type: 'string' },
      bitrate: { type: 'string' },
      codec: { type: 'string', default: 'avc1.640034' },
      quantizer: { type: 'string' },
      proof: { type: 'boolean', default: false },
      theme: { type: 'string', default: 'night_study' },
      document: { type: 'string' },
      audio: { type: 'string' },
      gate: { type: 'string', multiple: true },
      record: { type: 'string' },
      pin: { type: 'string' },
      'shard-dir': { type: 'string' },
      'fonts-dir': { type: 'string' },
      resume: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      'keep-shards': { type: 'boolean', default: false },
      'no-metal-check': { type: 'boolean', default: false },
      'allow-software': { type: 'boolean', default: false },
      'angle-backend': { type: 'string' },
      'no-shadow-cache': { type: 'boolean', default: false },
      surround: { type: 'string' },
      shutter: { type: 'string' },
      'clean-contour': { type: 'boolean', default: false },
      ...pictureFlags,
    },
  });

  const width = Number(args.width);
  const height = args.height ? Number(args.height) : Math.round((width * 9) / 16);
  const samples = args.samples ? Number(args.samples) : width >= 3840 ? 4 : 1;
  const fps = parseFrameRate(args.fps);
  const gop = Number(args.gop);
  const stillsOnly = Boolean(args['stills-only'] || args.frames);

  let frames = null;
  let names = null;
  let start = 0;
  let end = 0;

  if (stillsOnly) {
    if (!args.frames || !/^\d+(,\d+)*$/.test(args.frames) || !args.dir || args.out) {
      console.error('Stills mode requires --frames 0,240 --dir <folder> (without --out)');
      process.exit(2);
    }
    frames = args.frames.split(',').map(Number);
    names = args.names ? args.names.split(',') : null;
  } else {
    const total = Number(args.total || 0);
    if (!args.range && !total) {
      console.error('Video mode requires --out <file>.mp4 and either --range start:end or --total <frames>');
      process.exit(2);
    }
    [start, end] = args.range ? args.range.split(':').map(Number) : [0, total];
  }

  const gates = [];
  for (const gatePath of args.gate || []) {
    gates.push(await loadGateModule(gatePath));
  }
  const theme = await resolveThemeOption(args.theme);

  await captureSharded({
    scene: args.scene,
    root: args.root,
    stillsOnly,
    frames,
    names,
    dir: args.dir,
    out: args.out,
    start,
    end,
    width,
    height,
    samples,
    fps,
    gop,
    unitFrames: args['unit-frames'] ? Number(args['unit-frames']) : null,
    workers: args.workers === 'auto' ? 'auto' : Number(args.workers),
    polite: args.polite,
    bitrate: args.bitrate ? Number(args.bitrate) : null,
    codec: args.codec,
    quantizer: args.quantizer ? Number(args.quantizer) : null,
    proof: args.proof,
    theme,
    document: args.document || null,
    audio: args.audio,
    gates: gates.length ? gates : null,
    record: args.record || null,
    pin: args.pin || null,
    shardDir: args['shard-dir'],
    fontsDir: args['fonts-dir'],
    resume: args.resume,
    force: args.force,
    keepShards: args['keep-shards'],
    requireMetal: !args['no-metal-check'] && !args['allow-software'] && process.platform === 'darwin',
    allowSoftware: Boolean(args['allow-software']),
    angleBackend: args['angle-backend'] || null,
    shadowCaching: !args['no-shadow-cache'],
    surround:
      args.surround !== undefined
        ? args.surround.trim() === ''
          ? NaN
          : Number(args.surround)
        : null,
    shutter:
      args.shutter !== undefined
        ? args.shutter.trim() === ''
          ? NaN
          : Number(args.shutter)
        : 0,
    cleanContour: Boolean(args['clean-contour']),
    ...pictureArgs(args),
  });
}

export function isSameEntryFile(argv1, targetFile = __filename, platform = process.platform) {
  if (!argv1 || !targetFile) return false;
  const res = platform === 'win32' ? win32.resolve : resolve;
  const norm = (p) => {
    let out;
    if (platform === process.platform) {
      try {
        out = realpathSync(res(p));
      } catch {
        out = res(p);
      }
    } else {
      out = res(p);
    }
    return platform === 'win32' ? out.toLowerCase() : out;
  };
  return norm(argv1) === norm(targetFile);
}

const isMain = Boolean(process.argv[1]) && isSameEntryFile(process.argv[1], __filename);
if (isMain) {
  runCli().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}
