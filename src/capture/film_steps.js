/**
 * NEngine Film Steps: Constant-Quality Encode & Lossless Picture Audio Mux
 *
 * Splits delivery mastering from browser capture so a high-bitrate capture can
 * be encoded once at constant quality (`encodeFilm`) and remuxed with new sound
 * mixes in seconds without re-encoding picture packets (`muxFilm`).
 *
 * Both functions write atomically via `<name>.part.mp4`, verify the output with
 * `ffprobe` before renaming, stop ffmpeg and remove only the part file they
 * created on failure or SIGINT/SIGTERM while keeping any existing output intact,
 * and check for `ffmpeg` / `libx264` only when called (never at import time).
 */

import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, realpathSync, renameSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path';

const X264_PRESETS = new Set([
  'ultrafast',
  'superfast',
  'veryfast',
  'faster',
  'fast',
  'medium',
  'slow',
  'slower',
  'veryslow',
  'placebo',
]);

// One AAC-LC audio frame holds 1024 PCM samples (21.33 ms at 48 kHz).
const ONE_AAC_PACKET_SAMPLES = 1024;

const WIN_RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);

function sleepSync(ms) {
  if (!(ms > 0)) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.ceil(ms));
  } catch {
    const end = performance.now() + ms;
    while (performance.now() < end) {}
  }
}

function renameSyncSafe(src, dst) {
  const maxRetries = process.platform === 'win32' ? 6 : 0;
  for (let attempt = 0; ; attempt++) {
    try {
      renameSync(src, dst);
      return;
    } catch (err) {
      const retryable = process.platform === 'win32' && WIN_RENAME_RETRY_CODES.has(err?.code);
      if (!retryable) throw err;
      if (attempt >= maxRetries) {
        const lockedErr = new Error(
          `Failed to rename temporary file to locked destination "${dst}" after ${attempt + 1} attempts (${err.code}): ${err.message}`,
          { cause: err },
        );
        lockedErr.code = err.code;
        lockedErr.path = dst;
        throw lockedErr;
      }
      sleepSync(50 * (attempt + 1));
    }
  }
}

// Cache ffmpeg/libx264 checks per PATH value so repeated calls stay fast while
// tests or callers that change PATH observe the new environment immediately.
const _toolCache = new Map();

function resolveWindowsSpawn(command, args) {
  if (process.platform !== 'win32') return { bin: command, spawnArgs: args };
  const hasSep = command.includes('\\') || command.includes('/');
  const hasExt = Boolean(extname(command));
  const checkFile = (full) => {
    try {
      return existsSync(full) && statSync(full).isFile();
    } catch {
      return false;
    }
  };
  const wrapCmd = (full) => ({
    bin: process.env.ComSpec || 'cmd.exe',
    spawnArgs: ['/d', '/c', full, ...args],
  });

  if (hasSep || isAbsolute(command)) {
    const ext = extname(command).toLowerCase();
    if (ext === '.cmd' || ext === '.bat') return wrapCmd(command);
    return { bin: command, spawnArgs: args };
  }

  const pathDirs = (process.env.PATH || '').split(';').map((d) => d.trim()).filter(Boolean);
  const exts = hasExt ? [''] : ['.exe', '.com', '.cmd', '.bat'];
  for (const dir of pathDirs) {
    for (const ext of exts) {
      const full = join(dir, `${command}${ext}`);
      if (!checkFile(full)) continue;
      const lower = full.toLowerCase();
      if (lower.endsWith('.cmd') || lower.endsWith('.bat')) return wrapCmd(full);
      return { bin: full, spawnArgs: args };
    }
  }
  return { bin: command, spawnArgs: args };
}

/**
 * Spawns an external tool asynchronously with bounded output buffers.
 */
export function runToolAsync(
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
    const { bin, spawnArgs } = resolveWindowsSpawn(command, args);
    const child = spawn(bin, spawnArgs, {
      stdio: captureStdout ? ['ignore', 'pipe', 'pipe'] : ['ignore', 'ignore', 'pipe'],
      windowsHide: true,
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

// Single shared signal registry so concurrent guarded runs clean up every child
// and part file before exiting, and a caller with its own signal handler gets a
// clean rejection instead of an unsettled promise.
const _activeGuards = new Set();
let _signalHandlersInstalled = false;
let _signalCleanupActive = false;
let _inFlightCleanupTargets = [];

function makeInterruptedError(signal) {
  const err = new Error(`Capture interrupted by ${signal}`);
  err.code = 'CAPTURE_INTERRUPTED';
  err.signal = signal;
  return err;
}

function onSharedSigInt() {
  handleSharedSignal('SIGINT');
}

function onSharedSigTerm() {
  handleSharedSignal('SIGTERM');
}

function installSharedSignalHandlers() {
  if (_signalHandlersInstalled) return;
  _signalHandlersInstalled = true;
  process.on('SIGINT', onSharedSigInt);
  process.on('SIGTERM', onSharedSigTerm);
}

function removeSharedSignalHandlers() {
  if (!_signalHandlersInstalled) return;
  _signalHandlersInstalled = false;
  process.off('SIGINT', onSharedSigInt);
  process.off('SIGTERM', onSharedSigTerm);
}

function hasCallerSignalListener(signal) {
  return process
    .listeners(signal)
    .some((fn) => fn !== onSharedSigInt && fn !== onSharedSigTerm);
}

function reRaiseOrExit(signal) {
  if (process.platform === 'win32') {
    const code = signal === 'SIGTERM' ? 143 : 130;
    process.exitCode = code;
    process.exit(code);
  }
  process.kill(process.pid, signal);
}

function killChildProcess(child, signal) {
  if (!child || child.exitCode !== null || child.signalCode) return;
  if (process.platform === 'win32' && child.pid) {
    try {
      execFileSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], {
        stdio: 'ignore',
        timeout: 5000,
        windowsHide: true,
      });
      return;
    } catch {
      // Fall back to direct child kill.
    }
  }
  try {
    child.kill(signal);
  } catch {
    // already exited
  }
}

function handleSharedSignal(signal) {
  // A second Ctrl-C or signal while cleaning up immediately escalates children
  // to SIGKILL while keeping the handler attached until part files are unlinked.
  if (_signalCleanupActive) {
    for (const guard of _inFlightCleanupTargets) {
      guard.forceKill();
    }
    return;
  }

  const targets = [..._activeGuards];
  if (targets.length === 0) {
    removeSharedSignalHandlers();
    if (!hasCallerSignalListener(signal)) {
      reRaiseOrExit(signal);
    }
    return;
  }

  _signalCleanupActive = true;
  _inFlightCleanupTargets = targets;
  for (const guard of targets) {
    guard.interrupted = true;
    guard.signal = signal;
    _activeGuards.delete(guard);
  }

  // Stop every active child and unlink every owned part file with a short time
  // limit before re-raising the signal or rejecting interrupted caller promises.
  let timer = null;
  const deadline = new Promise((resolveDeadline) => {
    timer = setTimeout(resolveDeadline, 750);
    timer.unref?.();
  });

  Promise.race([
    Promise.allSettled(targets.map((guard) => guard.stopAndUnlink())),
    deadline,
  ]).finally(() => {
    if (timer) clearTimeout(timer);
    for (const guard of targets) {
      guard.unlinkOwnedPart();
    }
    _inFlightCleanupTargets = [];
    _signalCleanupActive = false;
    if (_activeGuards.size === 0) {
      removeSharedSignalHandlers();
    }

    if (!hasCallerSignalListener(signal)) {
      removeSharedSignalHandlers();
      reRaiseOrExit(signal);
      return;
    }

    const err = makeInterruptedError(signal);
    for (const guard of targets) {
      guard.rejectInterrupted(err);
    }
  });
}

/**
 * Guards a run that writes to `partPath` against SIGINT and SIGTERM using a
 * module-level set and one shared listener per signal. On signal, stops all
 * active child processes, removes only the part files owned by active runs,
 * leaves any existing output intact, and either terminates with the signal (when
 * no caller listener exists) or rejects each interrupted promise cleanly. The
 * shared listener is removed as soon as the last guard finishes.
 */
export async function withPartSignalGuard(partPath, work) {
  const { promise: interruptPromise, reject: rejectInterrupted } = Promise.withResolvers();
  interruptPromise.catch(() => {});

  const entry = {
    partPath,
    activeChild: null,
    ownsPart: false,
    interrupted: false,
    signal: null,
    rejectInterrupted,
    unlinkOwnedPart() {
      if (!entry.ownsPart) return;
      try {
        rmSync(entry.partPath, { force: true, maxRetries: 5, retryDelay: 40 });
      } catch {
        // best-effort cleanup during interruption
      }
      entry.ownsPart = false;
    },
    forceKill() {
      killChildProcess(entry.activeChild, 'SIGKILL');
    },
    stopAndUnlink() {
      return new Promise((resolveStop) => {
        const child = entry.activeChild;
        if (!child || child.exitCode !== null || child.signalCode) {
          entry.unlinkOwnedPart();
          resolveStop();
          return;
        }
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(escalate);
          clearTimeout(hardTimeout);
          entry.unlinkOwnedPart();
          resolveStop();
        };
        child.once('close', finish);
        killChildProcess(child, 'SIGTERM');
        const escalate = setTimeout(() => {
          if (!done) entry.forceKill();
        }, 150);
        escalate.unref?.();
        const hardTimeout = setTimeout(finish, 500);
        hardTimeout.unref?.();
      });
    },
  };

  const registerChild = (child) => {
    entry.activeChild = child;
    child.once('close', () => {
      if (entry.activeChild === child) entry.activeChild = null;
    });
    if (entry.interrupted) {
      entry.forceKill();
    }
  };

  const markPartOwned = () => {
    entry.ownsPart = true;
  };

  const releasePart = () => {
    entry.ownsPart = false;
    _activeGuards.delete(entry);
    if (_activeGuards.size === 0 && !_signalCleanupActive) {
      removeSharedSignalHandlers();
    }
  };

  _activeGuards.add(entry);
  installSharedSignalHandlers();

  const workRunner = (async () => {
    try {
      return await work({
        registerChild,
        markPartOwned,
        releasePart,
        isInterrupted: () => entry.interrupted,
      });
    } catch (err) {
      if (entry.interrupted) {
        return await interruptPromise;
      }
      entry.unlinkOwnedPart();
      throw err;
    }
  })();

  try {
    return await Promise.race([workRunner, interruptPromise]);
  } finally {
    _activeGuards.delete(entry);
    if (_activeGuards.size === 0 && !_signalCleanupActive) {
      removeSharedSignalHandlers();
    }
  }
}

/**
 * Verifies that `ffmpeg`, `ffprobe`, and optionally `libx264` are available on
 * `PATH`. Called lazily at runtime so importing the engine never requires ffmpeg.
 */
export async function assertFfmpegAvailable({ libx264 = false } = {}) {
  const key = process.env.PATH || '';
  let state = _toolCache.get(key);
  if (!state) {
    state = { ffmpeg: false, ffprobe: false, libx264: null };
    _toolCache.set(key, state);
  }

  if (!state.ffmpeg) {
    try {
      await runToolAsync('ffmpeg', ['-version']);
      state.ffmpeg = true;
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw new Error('ffmpeg is required for this step but was not found on PATH');
      }
      throw new Error(`ffmpeg check failed: ${err?.message || err}`);
    }
  }

  if (!state.ffprobe) {
    try {
      await runToolAsync('ffprobe', ['-version']);
      state.ffprobe = true;
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw new Error('ffprobe is required for this step but was not found on PATH');
      }
      throw new Error(`ffprobe check failed: ${err?.message || err}`);
    }
  }

  if (libx264 && state.libx264 === null) {
    const { stdout } = await runToolAsync('ffmpeg', ['-hide_banner', '-encoders'], {
      captureStdout: true,
    });
    state.libx264 = /\blibx264\b/.test(stdout);
  }

  if (libx264 && !state.libx264) {
    throw new Error('ffmpeg does not include the libx264 encoder required by encodeFilm()');
  }
}

/**
 * Returns the sibling atomic temporary filename `<name>.part.mp4` in the same
 * directory as `outAbs` so rename is atomic and ffmpeg selects the MP4 muxer.
 */
export function partPathFor(outAbs) {
  const abs = resolve(outAbs);
  const stem = basename(abs, extname(abs));
  return join(dirname(abs), `${stem}.part.mp4`);
}

function canonicalPath(filePath) {
  const abs = resolve(filePath);
  if (existsSync(abs)) {
    try {
      return realpathSync(abs);
    } catch {
      return abs;
    }
  }
  const tail = [];
  let cur = abs;
  while (!existsSync(cur)) {
    const parent = dirname(cur);
    if (parent === cur) return abs;
    tail.push(basename(cur));
    cur = parent;
  }
  try {
    return join(realpathSync(cur), ...tail.reverse());
  } catch {
    return abs;
  }
}

/**
 * Returns true if `a` and `b` refer to the same file, resolving symlinks on
 * existing files or parent directories and comparing device/inode when both exist.
 */
export function sameFilePath(a, b) {
  const canA = canonicalPath(a);
  const canB = canonicalPath(b);
  if (process.platform === 'win32' ? canA.toLowerCase() === canB.toLowerCase() : canA === canB) {
    return true;
  }
  if (existsSync(canA) && existsSync(canB)) {
    try {
      const stA = statSync(canA);
      const stB = statSync(canB);
      return stA.dev === stB.dev && stA.ino === stB.ino;
    } catch {
      return false;
    }
  }
  return false;
}

function parseRational(rateStr) {
  if (typeof rateStr !== 'string' || !rateStr) return NaN;
  const parts = rateStr.split('/');
  if (parts.length === 1) return Number(parts[0]);
  if (parts.length !== 2) return NaN;
  const num = Number(parts[0]);
  const den = Number(parts[1]);
  return den > 0 ? num / den : NaN;
}

/**
 * Probes a media file with `ffprobe` and returns normalized video/audio metadata.
 */
export async function probeMedia(file, { countFrames = true, onSpawn = null } = {}) {
  const args = [
    '-v',
    'error',
    ...(countFrames ? ['-count_frames'] : []),
    '-show_streams',
    '-show_format',
    '-of',
    'json',
    resolve(file),
  ];
  const { stdout } = await runToolAsync('ffprobe', args, { captureStdout: true, onSpawn });
  const raw = JSON.parse(stdout);
  const streams = Array.isArray(raw.streams) ? raw.streams : [];
  const video = streams.find((s) => s.codec_type === 'video') || null;
  const audio = streams.find((s) => s.codec_type === 'audio') || null;
  const formatDur = Number(raw.format?.duration);

  const fps = video
    ? parseRational(video.avg_frame_rate) || parseRational(video.r_frame_rate)
    : NaN;
  const frames = video ? Number(video.nb_read_frames ?? video.nb_frames) : NaN;
  const rawVideoDur = video ? Number(video.duration) : NaN;
  const videoSeconds = Number.isFinite(rawVideoDur) && rawVideoDur > 0
    ? rawVideoDur
    : Number.isFinite(formatDur) && formatDur > 0
      ? formatDur
      : Number.isFinite(frames) && Number.isFinite(fps) && fps > 0
        ? frames / fps
        : NaN;

  const rawAudioDur = audio ? Number(audio.duration) : NaN;
  const audioSeconds = Number.isFinite(rawAudioDur) && rawAudioDur > 0
    ? rawAudioDur
    : Number.isFinite(formatDur) && formatDur > 0
      ? formatDur
      : NaN;

  return {
    raw,
    video,
    audio,
    width: video ? Number(video.width) : NaN,
    height: video ? Number(video.height) : NaN,
    frames,
    fps,
    videoCodec: video?.codec_name || null,
    videoSeconds,
    audioCodec: audio?.codec_name || null,
    audioSampleRate: audio ? Number(audio.sample_rate) : NaN,
    audioSeconds,
  };
}

/**
 * Verifies that a muxed AAC track's length lies within one AAC packet (1024
 * samples) of the expected duration and does not overshoot the picture.
 */
export function verifyMuxedAudioDuration({
  audioSeconds,
  videoSeconds,
  expectedAudioSeconds,
  sampleRate = 48000,
  file = '',
}) {
  const rate = Number.isFinite(sampleRate) && sampleRate > 0 ? sampleRate : 48000;
  const onePacketSec = ONE_AAC_PACKET_SAMPLES / rate;
  if (
    !Number.isFinite(audioSeconds) ||
    Math.abs(audioSeconds - expectedAudioSeconds) > onePacketSec + 1e-6 ||
    audioSeconds > videoSeconds + onePacketSec + 1e-6
  ) {
    throw new Error(
      `Muxed audio length out of range for ${file}: sound ${Number(audioSeconds).toFixed(6)} s vs expected ${Number(expectedAudioSeconds).toFixed(6)} s (picture ${Number(videoSeconds).toFixed(6)} s, tolerance +/- ${(onePacketSec * 1000).toFixed(2)} ms)`,
    );
  }
}

/**
 * Encodes a captured video to H.264 High (`yuv420p`, BT.709 limited range, no
 * audio) at constant quality, stripping encoder SEI text so no tool names leak.
 *
 * CRF 3 is tuned for calm scenes (roughly 19-23 Mbit/s, SSIM ~0.9999 at
 * 2160x2880); lively motion should raise `crf` or set `maxRate`.
 */
export async function encodeFilm(
  input,
  out,
  { crf = 3, preset = 'slow', maxRate = null, level = null, gop = 60, force = false } = {},
) {
  if (!input || typeof input !== 'string') {
    throw new TypeError('encodeFilm requires an input video path');
  }
  if (!out || typeof out !== 'string') {
    throw new TypeError('encodeFilm requires an output path');
  }
  if (typeof crf !== 'number' || !Number.isFinite(crf) || crf < 0 || crf > 51) {
    throw new RangeError(`encodeFilm crf must be a finite number in [0, 51] (got ${crf})`);
  }
  if (typeof preset !== 'string' || !X264_PRESETS.has(preset)) {
    throw new RangeError(`encodeFilm preset "${preset}" is not a valid libx264 preset`);
  }
  if (!Number.isInteger(gop) || gop <= 0) {
    throw new RangeError(`encodeFilm gop must be a positive integer (got ${gop})`);
  }
  if (maxRate != null && (typeof maxRate === 'number' ? !(Number.isFinite(maxRate) && maxRate > 0) : !String(maxRate).trim())) {
    throw new RangeError(`encodeFilm maxRate must be a positive rate (got ${maxRate})`);
  }
  if (level != null && !String(level).trim()) {
    throw new RangeError(`encodeFilm level must be non-empty when set (got ${level})`);
  }

  const inputAbs = resolve(input);
  const outAbs = resolve(out);
  const partPath = partPathFor(outAbs);
  if (!existsSync(inputAbs)) {
    throw new Error(`Missing input video: ${inputAbs}`);
  }
  if (sameFilePath(inputAbs, outAbs)) {
    throw new RangeError(`encodeFilm input and output cannot be the same file: ${outAbs}`);
  }
  if (sameFilePath(inputAbs, partPath)) {
    throw new RangeError(
      `encodeFilm input cannot be the same file as the temporary part file: ${partPath}`,
    );
  }
  if (existsSync(outAbs) && !force) {
    throw new Error(`Output exists (pass force: true to overwrite): ${outAbs}`);
  }

  await assertFfmpegAvailable({ libx264: true });

  const src = await probeMedia(inputAbs, { countFrames: true });
  if (!src.video || !(src.width > 0) || !(src.height > 0) || !(src.frames > 0)) {
    throw new Error(`Invalid input video (no readable video frames): ${inputAbs}`);
  }

  mkdirSync(dirname(outAbs), { recursive: true });

  // filter_units=remove_types=6 strips x264 user-data unregistered SEI (NAL type 6)
  // so the finished stream contains no encoder/library names.
  const args = [
    '-y',
    '-v',
    'error',
    '-i',
    inputAbs,
    '-an',
    '-vf',
    'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    '-map_metadata',
    '-1',
    '-fflags',
    '+bitexact',
    '-c:v',
    'libx264',
    '-profile:v',
    'high',
    ...(level != null ? ['-level', String(level)] : []),
    '-preset',
    preset,
    '-crf',
    String(crf),
    ...(maxRate != null ? ['-maxrate', String(maxRate), '-bufsize', String(maxRate)] : []),
    '-x264-params',
    `aq-mode=3:aq-strength=0.9:deblock=-2,-2:keyint=${gop}`,
    '-pix_fmt',
    'yuv420p',
    '-flags:v',
    '+bitexact',
    '-bsf:v',
    'filter_units=remove_types=6',
    '-metadata:s:v',
    'encoder=',
    '-movflags',
    '+faststart',
    partPath,
  ];

  return withPartSignalGuard(partPath, async (guard) => {
    rmSync(partPath, { force: true });
    guard.markPartOwned();
    await runToolAsync('ffmpeg', args, { onSpawn: guard.registerChild });
    const outProbe = await probeMedia(partPath, { countFrames: true, onSpawn: guard.registerChild });
    const bytes = statSync(partPath).size;
    if (
      !outProbe.video ||
      outProbe.width !== src.width ||
      outProbe.height !== src.height ||
      outProbe.frames !== src.frames ||
      !(bytes > 0)
    ) {
      throw new Error(
        `Encoded output verification failed for ${outAbs}: expected ${src.width}x${src.height} (${src.frames} frames), ` +
          `got ${outProbe.width}x${outProbe.height} (${outProbe.frames} frames, ${bytes} bytes)`,
      );
    }
    if (guard.isInterrupted()) return await new Promise(() => {});
    renameSyncSafe(partPath, outAbs);
    guard.releasePart();
    return {
      out: outAbs,
      frames: outProbe.frames,
      seconds: outProbe.videoSeconds,
      bytes,
    };
  });
}

/**
 * Internal mux implementation shared by `muxFilm()` and `captureSharded()`.
 * Accepts an optional `beforeRename(partPath, guard)` verification hook so
 * `captureSharded()` can validate the finished file before replacing an old one.
 */
export async function muxFilmCore(
  video,
  audio,
  out,
  {
    start = 0,
    bitrate = '320k',
    copyAudio = false,
    force = false,
    beforeRename = null,
    logger = console,
  } = {},
) {
  if (!video || typeof video !== 'string') {
    throw new TypeError('muxFilm requires a video path');
  }
  if (!audio || typeof audio !== 'string') {
    throw new TypeError('muxFilm requires an audio path');
  }
  if (!out || typeof out !== 'string') {
    throw new TypeError('muxFilm requires an output path');
  }
  if (typeof start !== 'number' || !Number.isFinite(start) || start < 0) {
    throw new RangeError(`muxFilm start must be a non-negative finite number (got ${start})`);
  }
  if (bitrate == null || (typeof bitrate === 'number' ? !(Number.isFinite(bitrate) && bitrate > 0) : !String(bitrate).trim())) {
    throw new RangeError(`muxFilm bitrate must be a positive rate (got ${bitrate})`);
  }

  const videoAbs = resolve(video);
  const audioAbs = resolve(audio);
  const outAbs = resolve(out);
  const partPath = partPathFor(outAbs);
  if (!existsSync(videoAbs)) {
    throw new Error(`Missing input video: ${videoAbs}`);
  }
  if (!existsSync(audioAbs)) {
    throw new Error(`Missing input audio: ${audioAbs}`);
  }
  if (sameFilePath(videoAbs, outAbs) || sameFilePath(audioAbs, outAbs)) {
    throw new RangeError(`muxFilm input and output cannot be the same file: ${outAbs}`);
  }
  if (sameFilePath(videoAbs, partPath) || sameFilePath(audioAbs, partPath)) {
    throw new RangeError(
      `muxFilm input cannot be the same file as the temporary part file: ${partPath}`,
    );
  }
  if (existsSync(outAbs) && !force) {
    throw new Error(`Output exists (pass force: true to overwrite): ${outAbs}`);
  }

  await assertFfmpegAvailable({ libx264: false });

  const [vProbe, aProbe] = await Promise.all([
    probeMedia(videoAbs, { countFrames: true }),
    probeMedia(audioAbs, { countFrames: false }),
  ]);

  if (!vProbe.video || !(vProbe.width > 0) || !(vProbe.height > 0) || !(vProbe.frames > 0) || !(vProbe.videoSeconds > 0)) {
    throw new Error(`Invalid input video (no readable video frames): ${videoAbs}`);
  }
  if (!aProbe.audio || !(aProbe.audioSeconds > 0)) {
    throw new Error(`Invalid input audio (no readable audio stream): ${audioAbs}`);
  }
  if (copyAudio && aProbe.audioCodec !== 'aac') {
    throw new RangeError(
      `muxFilm copyAudio requires AAC input, got "${aProbe.audioCodec || 'unknown'}"`,
    );
  }

  const available = aProbe.audioSeconds - start;
  const frameDuration = Number.isFinite(vProbe.fps) && vProbe.fps > 0 ? 1 / vProbe.fps : 1 / 60;
  if (available < vProbe.videoSeconds - frameDuration - 1e-6) {
    throw new Error(
      `Audio mix is too short from ${start.toFixed(3)} s: ${Math.max(0, available).toFixed(3)} s available for ${vProbe.videoSeconds.toFixed(3)} s picture (more than one frame shorter)`,
    );
  }

  if (copyAudio) {
    (logger.warn ?? logger.log ?? console.warn).call(
      logger,
      '[nengine:capture] copying AAC audio as-is: any tool or encoder text already inside the audio file stays in the output',
    );
  }

  mkdirSync(dirname(outAbs), { recursive: true });

  const args = [
    '-y',
    '-v',
    'error',
    '-i',
    videoAbs,
    ...(start > 0 ? ['-ss', String(start)] : []),
    '-i',
    audioAbs,
    '-t',
    vProbe.videoSeconds.toFixed(6),
    '-map',
    '0:v:0',
    '-map',
    '1:a:0',
    '-c:v',
    'copy',
    ...(vProbe.videoCodec === 'hevc' ? ['-tag:v', 'hvc1'] : []),
    ...(copyAudio
      ? ['-c:a', 'copy']
      : [
          '-c:a',
          'aac',
          '-profile:a',
          'aac_low',
          '-ar',
          '48000',
          '-b:a',
          String(bitrate),
          '-flags:a',
          '+bitexact',
        ]),
    '-map_metadata',
    '-1',
    '-fflags',
    '+bitexact',
    '-metadata:s:v',
    'encoder=',
    '-metadata:s:a',
    'encoder=',
    '-movflags',
    '+faststart',
    partPath,
  ];

  return withPartSignalGuard(partPath, async (guard) => {
    rmSync(partPath, { force: true });
    guard.markPartOwned();
    await runToolAsync('ffmpeg', args, { onSpawn: guard.registerChild });
    const outProbe = await probeMedia(partPath, { countFrames: true, onSpawn: guard.registerChild });
    const bytes = statSync(partPath).size;
    if (
      !outProbe.video ||
      outProbe.width !== vProbe.width ||
      outProbe.height !== vProbe.height ||
      outProbe.frames !== vProbe.frames ||
      !(bytes > 0)
    ) {
      throw new Error(
        `Muxed video verification failed for ${outAbs}: expected ${vProbe.width}x${vProbe.height} (${vProbe.frames} frames), ` +
          `got ${outProbe.width}x${outProbe.height} (${outProbe.frames} frames, ${bytes} bytes)`,
      );
    }
    if (!outProbe.audio || outProbe.audioCodec !== 'aac') {
      throw new Error(
        `Muxed audio verification failed for ${outAbs}: expected AAC audio, got "${outProbe.audioCodec || 'none'}"`,
      );
    }

    verifyMuxedAudioDuration({
      audioSeconds: outProbe.audioSeconds,
      videoSeconds: outProbe.videoSeconds,
      expectedAudioSeconds: Math.min(outProbe.videoSeconds, available),
      sampleRate: outProbe.audioSampleRate,
      file: outAbs,
    });

    if (typeof beforeRename === 'function') {
      await beforeRename(partPath, guard);
    }
    if (guard.isInterrupted()) return await new Promise(() => {});
    renameSyncSafe(partPath, outAbs);
    guard.releasePart();
    return {
      out: outAbs,
      frames: outProbe.frames,
      seconds: outProbe.videoSeconds,
      bytes,
    };
  });
}

/**
 * Muxes a sound mix onto an encoded video while copying the picture packets
 * untouched. By default (`copyAudio: false`), audio is re-encoded to AAC-LC at
 * 48 kHz with `-flags:a +bitexact` (no tool text). When `copyAudio: true`, AAC
 * packets are copied untouched and keep whatever encoder text is already inside
 * the input audio stream.
 */
export async function muxFilm(
  video,
  audio,
  out,
  { start = 0, bitrate = '320k', copyAudio = false, force = false } = {},
) {
  return muxFilmCore(video, audio, out, { start, bitrate, copyAudio, force });
}

/**
 * Prepare a short local name in a fresh folder, without inheriting filesystem
 * attributes or sending anything. Use sanitized masters. Preserve picture and
 * sound packets, and reject tracks that a phone copy would silently drop.
 */
export async function stageForTransfer(source, directory, { name = 'Post' } = {}) {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(name)) throw new RangeError('Use a short filename without a path');
  const input = resolve(source), ext = extname(input).toLowerCase();
  if (!statSync(input).isFile() || !['.png', '.mp4', '.mov'].includes(ext))
    throw new TypeError('Expected a PNG, MP4 or MOV file');
  const { link, mkdtemp, readFile, writeFile, unlink } = await import('node:fs/promises');
  const folder = await mkdtemp(join(resolve(directory), 'transfer-'));
  const out = join(folder, name + (ext === '.png' ? '.png' : '.mov'));
  if (ext === '.png') {
    const data = await readFile(input);
    if (data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw new Error('Invalid PNG signature');
    await writeFile(out, data, { flag: 'wx' });
    if (!data.equals(await readFile(out))) throw new Error('Image copy differs');
    return out;
  }
  const probe = await probeMedia(input, { countFrames: false });
  if (!['h264', 'hevc'].includes(probe.videoCodec) || (probe.audio && probe.audioCodec !== 'aac')
      || probe.raw.streams.length !== 1 + Number(Boolean(probe.audio)))
    throw new Error('Use a single H.264 or HEVC video with optional AAC sound');
  const map = ['-map', '0:v:0', '-map', '0:a:0?', '-c', 'copy'];
  const packets = async path => (await runToolAsync('ffmpeg', [
    '-v', 'error', '-nostdin', '-i', path, ...map, '-f', 'streamhash', '-',
  ], { captureStdout: true })).stdout.trim();
  const part = join(folder, '.picture.part.mov');
  await runToolAsync('ffmpeg', [
    '-v', 'error', '-n', '-nostdin', '-i', input, ...map, '-map_metadata', '-1', '-map_metadata:s', '-1',
    '-map_chapters', '-1', '-fflags', '+bitexact', '-metadata:s:v', 'handler_name=VideoHandler',
    ...(probe.audio ? ['-metadata:s:a', 'handler_name=SoundHandler'] : []),
    ...(probe.videoCodec === 'hevc' ? ['-tag:v', 'hvc1'] : []), '-movflags', '+faststart', part,
  ]);
  try {
    const before = await packets(input);
    if (!before || before !== await packets(part)) throw new Error('Picture or sound packets changed');
    const next = await probeMedia(part, { countFrames: false });
    if (!Number.isFinite(next.videoSeconds) || Math.abs(probe.videoSeconds - next.videoSeconds) > .001 ||
        (probe.audio && Math.abs(probe.audioSeconds - next.audioSeconds) > .001))
      throw new Error('Transfer copy has a different duration');
    await link(part, out);
  } finally {
    await unlink(part);
  }
  return out;
}
