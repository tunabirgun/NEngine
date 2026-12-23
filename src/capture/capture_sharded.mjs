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
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { appendFile, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import {
  dirname,
  extname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
  sep,
} from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { probeHardware, recommendSchedule, runParallelPool } from '../runtime/silicon.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const NENGINE_ROOT = resolve(__dirname, '../..');

export const GOP = 120;
export const FPS = 60;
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
 * Discovers a Chromium / Google Chrome executable without hardcoded user paths.
 * Priority: explicit override -> env (`NENGINE_CHROME_PATH` / `CHROME_PATH`) ->
 * standard OS installation paths -> PATH lookup (`which`).
 */
export function findChromeExecutable(explicitPath = null) {
  const candidates = [
    explicitPath,
    process.env.NENGINE_CHROME_PATH,
    process.env.CHROME_PATH,
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
  ].filter(Boolean);

  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }

  for (const bin of ['google-chrome', 'chromium', 'chromium-browser']) {
    try {
      const found = execFileSync('which', [bin], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      }).trim();
      if (found && existsSync(found)) return found;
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
  /(?:^|[^\w$.])(?:import|export)\s*(?:[^;'"`]*?(?:[^\w$.]|[\s}*])from\s*)?(?:['"](\.\.?\/[^'"]+)['"])|(?:^|[^\w$.])import\s*\(\s*(?:['"](\.\.?\/[^'"]+)['"]|`(\.\.?\/[^`$]+)`)\s*\)|new\s+URL\s*\(\s*(?:['"](\.\.?\/[^'"]+)['"]|`(\.\.?\/[^`$]+)`)\s*,\s*import\.meta\.url\s*\)/gm;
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

/**
 * Writes `content` to `filePath` atomically via sibling temp file + `renameSync`.
 */
export function writeFileAtomicSync(filePath, content) {
  const abs = resolve(filePath);
  mkdirSync(dirname(abs), { recursive: true });
  const tmpPath = `${abs}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
  writeFileSync(tmpPath, content);
  renameSync(tmpPath, abs);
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
  return { reusable: true, reason: 'verified' };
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
  { captureStdout = false, maxStdoutBytes = 16 * 1024 * 1024, maxStderrBytes = 64 * 1024 } = {},
) {
  return new Promise((resolveProc, rejectProc) => {
    const child = spawn(command, args, {
      stdio: captureStdout ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'ignore', 'pipe'],
    });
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

function parseFfprobeValidation(
  raw,
  file,
  { width, height, fps = FPS, frameCount, withAudio = false, codecName = 'h264' },
) {
  const probe = JSON.parse(raw);
  const video = probe.streams?.find((s) => s.codec_type === 'video');
  const readFrames = Number(video?.nb_read_frames ?? video?.nb_frames);
  const bFrames = Number(video?.has_b_frames ?? -1);

  if (
    !video ||
    video.codec_name !== codecName ||
    video.width !== width ||
    video.height !== height ||
    video.avg_frame_rate !== `${fps}/1` ||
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
  if (withAudio && !probe.streams.some((s) => s.codec_type === 'audio')) {
    throw new Error(`Expected audio stream missing in ${file}`);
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
  const { stdout } = await runProcessAsync(
    'ffprobe',
    ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', file],
    { captureStdout: true },
  );
  return parseFfprobeValidation(stdout, file, opts);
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

function buildFontLookup(fontsDir) {
  const dirs = [
    fontsDir,
    process.env.NENGINE_FONTS_DIR,
    join(homedir(), 'Library', 'Fonts'),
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
        const file = join(dir, candidate);
        if (existsSync(file) && statSync(file).isFile()) return file;
      }
    }
    return null;
  };
}

/**
 * Whether a frame can be captured: positive even integers whose longer side is at
 * most 3840 and whose shorter side is at most 2160, in either orientation.
 */
export function isCaptureSize(width, height) {
  return (
    [width, height].every((n) => Number.isInteger(n) && n > 0 && n % 2 === 0) &&
    Math.max(width, height) <= 3840 &&
    Math.min(width, height) <= 2160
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
    workers: workersOpt = 'auto',
    bitrate: explicitBitrate = null,
    codec = 'avc1.640034',
    quantizer = null,
    theme = 'night_study',
    audio = null,
    force = false,
    keepShards = false,
    shardDir = null,
    resume = false,
    requireMetal = process.platform === 'darwin',
    chromePath = null,
    threePath = null,
    fontsDir = null,
    bake = true,
    shadowCaching = true,
    maxShardFrames = null,
    extraArgs = null,
    logger = console,
  } = options;

  if (!scene) throw new Error('captureSharded requires a `scene` module path');
  const sceneAbs = resolve(scene);
  if (!existsSync(sceneAbs)) throw new Error(`Missing scene module: ${sceneAbs}`);

  const chrome = findChromeExecutable(chromePath);
  if (!chrome) {
    throw new Error(
      'Missing Google Chrome / Chromium executable (install Chrome or set NENGINE_CHROME_PATH)',
    );
  }
  const threeRoot = resolveThreePackageRoot(threePath);

  if (!isCaptureSize(width, height)) {
    throw new RangeError('Dimensions must be positive even integers up to 3840x2160, or 2160x3840 upright');
  }
  if (![1, 4, 8, 16].includes(samples)) {
    throw new RangeError('samples must be one of 1, 4, 8, or 16');
  }

  const isStills = Boolean(stillsOnly || (Array.isArray(frames) && frames.length > 0));
  let stillFrames = null;
  let stillOutputs = null;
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
    const outDir = resolve(dir);
    stillOutputs = stillNames.map((n) => resolve(outDir, `${n}.png`));
    for (const f of stillOutputs) {
      if (existsSync(f) && !force) {
        throw new Error(`Output exists (pass force/--force to overwrite): ${f}`);
      }
    }
    mkdirSync(outDir, { recursive: true });
  } else {
    if (!out || !out.endsWith('.mp4')) {
      throw new RangeError('Video mode requires an `.mp4` `out` path');
    }
    if (!(end > start) || start % gop !== 0) {
      throw new RangeError(`Frame range [${start}, ${end}) must start on a ${gop}-frame GOP boundary`);
    }
    outPath = resolve(out);
    if (existsSync(outPath) && !force) {
      throw new Error(`Output exists (pass force/--force to overwrite): ${outPath}`);
    }
    if (audio) {
      audioPath = resolve(audio);
      if (!existsSync(audioPath)) throw new Error(`Missing audio track: ${audioPath}`);
    }
    mkdirSync(dirname(outPath), { recursive: true });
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

  const concurrency = isStills
    ? 1
    : workersOpt === 'auto' || workersOpt == null
      ? schedule.captureWorkers
      : Math.max(1, Math.min(8, Math.floor(Number(workersOpt))));

  const defaultBitrate =
    explicitBitrate ??
    Math.round((schedule.videoToolbox.bitrateMbps || (width >= 3840 ? 32 : 18)) * 1_000_000);
  const shardSpanLimit = maxShardFrames ?? (width >= 3840 ? 4800 : 6000);
  const isHevc = /^hvc1|^hev1/i.test(codec);
  const ffFormat = isHevc ? 'hevc' : 'h264';
  const ffCodecName = isHevc ? 'hevc' : 'h264';

  const shardSpecs = isStills
    ? [{ index: 0, frames: stillFrames, start: 0, end: stillFrames.length, count: stillFrames.length }]
    : planShards(start, end, concurrency, gop, shardSpanLimit);

  logger.log(
    `[nengine:capture] ${width}x${height} @ ${fps}fps | ${samples}x4=${samples * 4}x AA | ` +
      `${isStills ? `${stillFrames.length} still(s)` : `${totalFrames} frames across ${shardSpecs.length} GOP shard(s), ${concurrency} worker(s)`} | ` +
      `host: ${hwProfile.cpu.brand} (${hwProfile.gpu.metalVersion || 'generic'})`,
  );

  // Determine how the scene module is served to the headless page.
  const relToNEngine = relative(NENGINE_ROOT, sceneAbs);
  const sceneInsideNEngine = !relToNEngine.startsWith('..') && !isAbsolute(relToNEngine);
  const sceneMountRoot = sceneInsideNEngine
    ? NENGINE_ROOT
    : resolve(explicitRoot || dirname(sceneAbs));
  const sceneUrl = sceneInsideNEngine
    ? `nengine/${relToNEngine.split(sep).join('/')}`
    : `scene/${relative(sceneMountRoot, sceneAbs).split(sep).join('/')}`;

  // Deterministic shard-cache manifest + per-manifest shard directory isolation:
  // every distinct scene/dependency/engine/Three.js/font/encoding hash writes into
  // `path.join(baseWorkDir, manifestHash.slice(0, 16))` and commits `.mp4.ok` +
  // `manifest.json` atomically ONLY AFTER each shard passes verification.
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
      extraArgs: {
        bitrate: defaultBitrate,
        codec,
        quantizer: quantizer ?? null,
        theme,
        bake: Boolean(bake),
        shadowCaching: Boolean(shadowCaching),
        requireMetal: Boolean(requireMetal),
        maxShardFrames: shardSpanLimit,
        ...(extraArgs ? { custom: extraArgs } : {}),
      },
    });
  }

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
  const shardStates = shardSpecs.map((spec) => {
    const tag = isStills
      ? `stills_${String(spec.index).padStart(4, '0')}`
      : `shard_${String(spec.start).padStart(7, '0')}_${String(spec.end).padStart(7, '0')}`;
    const mp4 = join(workDir, `${tag}.mp4`);
    return {
      ...spec,
      completed: 0,
      stream: join(workDir, `${tag}.${ffFormat}`),
      mp4,
      okMarker: shardOkMarkerPath(mp4),
      done: null,
      stats: null,
      resumed: false,
      touched: Date.now(),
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
          `[nengine:capture] --resume refused: stale manifest.json mismatch (${check.mismatchedFields.join(', ')}); re-rendering shards cleanly`,
        );
        for (const s of shardStates) {
          rmSync(s.okMarker, { force: true });
          rmSync(s.mp4, { force: true });
          rmSync(s.stream, { force: true });
        }
      }
    }
  }

  // Bound concurrent async ffmpeg/ffprobe wrap processes without stalling HTTP uploads.
  const runWrapTask = createAsyncSemaphore(Math.max(1, Math.min(2, concurrency)));
  const runManifestCommit = createAsyncSemaphore(1);

  let origin = null;
  const startedAt = Date.now();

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
    const shard = shardStates[Number(url.searchParams.get('shard') || 0)];

    try {
      if (req.method === 'GET') {
        res.setHeader(
          'Content-Security-Policy',
          "default-src 'self'; script-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'",
        );
        res.setHeader('Cache-Control', 'no-store');

        if (reqPath === 'config.json') {
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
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
              highWaterQueue: schedule.videoToolbox.highWaterQueue,
              lowWaterQueue: schedule.videoToolbox.lowWaterQueue,
              theme,
              sceneUrl,
              requireMetal,
              bake,
              shadowCaching,
              frames: shard.frames || null,
              start: shard.start,
              count: shard.count,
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

      if (req.method !== 'POST' || !shard) {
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

      if (reqPath === 'error') {
        throw new Error(`Shard ${shard.index}: ${body.toString('utf8')}`);
      }
      if (reqPath === 'done') {
        if (shard.completed !== shard.count) {
          throw new Error(`Shard ${shard.index} finished with ${shard.completed}/${shard.count} frames`);
        }
        shard.stats = JSON.parse(body.toString('utf8') || '{}');
        res.end('ok');
        shard.done.resolve();
        return;
      }
      if (!totalBytes) throw new Error('Empty capture upload');

      if (shard.frames && reqPath === `still/${shard.frames[shard.completed]}`) {
        await writeFile(stillOutputs[shard.completed], body);
        shard.completed++;
        logger.log(
          `[nengine:capture] still ${shard.completed}/${shard.count}: ${stillOutputs[shard.completed - 1]} (${((Date.now() - startedAt) / 1000).toFixed(1)} s)`,
        );
      } else if (!shard.frames && /^chunk\/\d+$/.test(reqPath)) {
        const next = Number(reqPath.slice('chunk/'.length));
        if (next <= shard.completed || next > shard.count) {
          throw new Error(`Shard ${shard.index}: out-of-order chunk (${next}, had ${shard.completed})`);
        }
        if (shard.completed) {
          await appendFile(shard.stream, body);
        } else {
          await writeFile(shard.stream, body);
        }
        shard.completed = next;
      } else {
        throw new Error(`Unexpected capture endpoint: ${reqPath}`);
      }

      shard.touched = Date.now();
      res.end('ok');
    } catch (err) {
      res.writeHead(500).end();
      if (shard?.done) shard.done.reject(err);
      else logger.error(err);
    }
  });

  async function runShard(shard) {
    // Resumable shard fast-skip ONLY when manifest.json AND per-shard `.mp4.ok`
    // binding match 100% AND the existing GOP-aligned shard passes full async ffprobe verification.
    if (!shard.frames && resume) {
      const reuse = isShardReusable({
        shardMp4: shard.mp4,
        okMarkerPath: shard.okMarker,
        manifestPath,
        expectedManifest,
        shardSpec: shard,
      });
      if (reuse.reusable) {
        try {
          await runWrapTask(() =>
            verifyVideoAsync(shard.mp4, {
              width,
              height,
              fps,
              frameCount: shard.count,
              withAudio: false,
              codecName: ffCodecName,
            }),
          );
          shard.resumed = true;
          shard.completed = shard.count;
          logger.log(
            `[nengine:capture] shard ${shard.index}: resumed verified frames ${shard.start}-${shard.end - 1}`,
          );
          return shard;
        } catch {
          // Corrupt or incomplete shard; remove stale artifacts and re-render cleanly.
          rmSync(shard.okMarker, { force: true });
          rmSync(shard.mp4, { force: true });
          rmSync(shard.stream, { force: true });
        }
      }
    }

    if (!shard.frames) {
      rmSync(shard.okMarker, { force: true });
      rmSync(shard.mp4, { force: true });
      rmSync(shard.stream, { force: true });
    }

    shard.done = Promise.withResolvers();
    shard.completed = 0;
    shard.touched = Date.now();

    const profileDir = mkdtempSync(join(workDir, 'profile-'));
    const chromeArgs = [
      '--headless=new',
      ...(process.platform === 'darwin'
        ? ['--use-gl=angle', '--use-angle=metal']
        : ['--use-gl=angle']),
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
      `${origin}${prefix}nengine/src/capture/capture.html?shard=${shard.index}`,
    ];

    const browser = spawn(chrome, chromeArgs, { stdio: ['ignore', 'ignore', 'pipe'] });
    let stderrTail = '';
    browser.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1500);
    });
    browser.on('error', shard.done.reject);
    browser.on('exit', (code) => {
      shard.done.reject(new Error(`Browser for shard ${shard.index} exited (${code}): ${stderrTail}`));
    });

    const watchdog = setInterval(() => {
      if (Date.now() - shard.touched > 180_000) {
        shard.done.reject(new Error(`Shard ${shard.index}: no frame data for 180 s`));
      }
    }, 5000);

    try {
      await shard.done.promise;
    } finally {
      clearInterval(watchdog);
      browser.removeAllListeners('exit');
      if (browser.exitCode === null && !browser.signalCode) {
        const closed = once(browser, 'exit');
        browser.kill();
        const killTimer = setTimeout(() => browser.kill('SIGKILL'), 5000);
        await closed;
        clearTimeout(killTimer);
      }
      browser.stderr.destroy();
      removeWorkDir(profileDir, logger);
    }

    if (shard.frames) return shard;

    // Wrap raw Annex-B elementary stream into MP4 without re-encoding, enforcing monotonic PTS/DTS.
    const wrapArgs = [
      '-y',
      '-loglevel',
      'error',
      '-r',
      String(fps),
      '-f',
      ffFormat,
      '-i',
      shard.stream,
      '-c:v',
      'copy',
      '-bsf:v',
      `setts=pts=N/(${fps}*TB):dts=N/(${fps}*TB)`,
      ...(isHevc ? ['-tag:v', 'hvc1'] : []),
      '-map_metadata',
      '-1',
      '-fflags',
      '+bitexact',
      shard.mp4,
    ];
    await runWrapTask(async () => {
      await runProcessAsync('ffmpeg', wrapArgs);
      await verifyVideoAsync(shard.mp4, {
        width,
        height,
        fps,
        frameCount: shard.count,
        withAudio: false,
        codecName: ffCodecName,
      });
    });
    await runManifestCommit(async () => {
      commitVerifiedShard({
        shardMp4: shard.mp4,
        okMarkerPath: shard.okMarker,
        manifestPath,
        expectedManifest,
        shardSpec: shard,
      });
    });
    if (!keepShards && !shardDir) {
      rmSync(shard.stream, { force: true });
    }

    const rate = shard.stats?.seconds > 0 ? (shard.count / shard.stats.seconds).toFixed(1) : '?';
    logger.log(
      `[nengine:capture] shard ${shard.index}: frames ${shard.start}-${shard.end - 1} verified (${rate} fps, ` +
        `shadowUpdates=${shard.stats?.shadowUpdates ?? 0}, shadowSkips=${shard.stats?.shadowSkips ?? 0}, ` +
        `fastFrames=${shard.stats?.fastFrames ?? 0})`,
    );
    return shard;
  }

  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${server.address().port}`;

    // Execute all shards in bounded concurrency waves sized by silicon.js.
    await runParallelPool(shardStates, concurrency, runShard);

    if (isStills) {
      const s = shardStates[0].stats || {};
      logger.log(
        `[nengine:capture] renderer=${s.device}; calls=${s.calls}, triangles=${s.triangles}, ` +
          `seconds=${(s.seconds ?? 0).toFixed(2)}`,
      );
      return { mode: 'stills', outputs: stillOutputs, stats: s, schedule };
    }

    const concatList = join(workDir, 'shards.txt');
    writeFileSync(
      concatList,
      shardStates.map((s) => `file '${s.mp4.replace(/'/g, "'\\''")}'`).join('\n') + '\n',
    );

    const ffArgs = [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'concat',
      '-safe',
      '0',
      '-i',
      concatList,
    ];
    if (audioPath) {
      ffArgs.push(
        '-ss',
        String(start / fps),
        '-t',
        String((end - start) / fps),
        '-i',
        audioPath,
        '-map',
        '0:v',
        '-map',
        '1:a',
        '-c:a',
        'copy',
      );
    }
    ffArgs.push(
      '-c:v',
      'copy',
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
      outPath,
    );
    await runProcessAsync('ffmpeg', ffArgs);

    await verifyVideoAsync(outPath, {
      width,
      height,
      fps,
      frameCount: end - start,
      withAudio: Boolean(audioPath),
      codecName: ffCodecName,
    });

    const elapsedSec = (Date.now() - startedAt) / 1000;
    const aggFps = (end - start) / Math.max(0.001, elapsedSec);
    const totalShadowUpdates = shardStates.reduce((acc, s) => acc + (s.stats?.shadowUpdates ?? 0), 0);
    const totalShadowSkips = shardStates.reduce((acc, s) => acc + (s.stats?.shadowSkips ?? 0), 0);
    const totalFastFrames = shardStates.reduce((acc, s) => acc + (s.stats?.fastFrames ?? 0), 0);
    logger.log(
      `[nengine:capture] verified ${outPath}: ${end - start} frames, has_b_frames=0, ` +
        `${aggFps.toFixed(1)} fps aggregate across ${concurrency} worker(s) ` +
        `(shadowUpdates=${totalShadowUpdates}, shadowSkips=${totalShadowSkips}, fastFrames=${totalFastFrames})`,
    );

    return {
      mode: 'video',
      out: outPath,
      frames: end - start,
      shards: shardStates.length,
      workers: concurrency,
      elapsedSeconds: elapsedSec,
      aggregateFps: aggFps,
      shadowUpdates: totalShadowUpdates,
      shadowSkips: totalShadowSkips,
      fastFrames: totalFastFrames,
      resumedShards: shardStates.filter((s) => s.resumed).length,
      manifest: expectedManifest,
      schedule,
    };
  } finally {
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
      width: { type: 'string', default: '1920' },
      height: { type: 'string' },
      samples: { type: 'string' },
      fps: { type: 'string', default: String(FPS) },
      gop: { type: 'string', default: String(GOP) },
      bitrate: { type: 'string' },
      codec: { type: 'string', default: 'avc1.640034' },
      quantizer: { type: 'string' },
      theme: { type: 'string', default: 'night_study' },
      audio: { type: 'string' },
      'shard-dir': { type: 'string' },
      'fonts-dir': { type: 'string' },
      resume: { type: 'boolean', default: false },
      force: { type: 'boolean', default: false },
      'keep-shards': { type: 'boolean', default: false },
      'no-metal-check': { type: 'boolean', default: false },
      'no-shadow-cache': { type: 'boolean', default: false },
    },
  });

  const width = Number(args.width);
  const height = args.height ? Number(args.height) : Math.round((width * 9) / 16);
  const samples = args.samples ? Number(args.samples) : width >= 3840 ? 4 : 1;
  const fps = Number(args.fps);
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
    workers: args.workers === 'auto' ? 'auto' : Number(args.workers),
    bitrate: args.bitrate ? Number(args.bitrate) : null,
    codec: args.codec,
    quantizer: args.quantizer ? Number(args.quantizer) : null,
    theme: args.theme,
    audio: args.audio,
    shardDir: args['shard-dir'],
    fontsDir: args['fonts-dir'],
    resume: args.resume,
    force: args.force,
    keepShards: args['keep-shards'],
    requireMetal: !args['no-metal-check'] && process.platform === 'darwin',
    shadowCaching: !args['no-shadow-cache'],
  });
}

const isMain = process.argv[1] && resolve(process.argv[1]) === __filename;
if (isMain) {
  runCli().catch((err) => {
    console.error(err?.message || err);
    process.exit(1);
  });
}
