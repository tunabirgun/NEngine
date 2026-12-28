/**
 * NEngine Finished-Film Audit & Frame-by-Frame Pixel Diff
 *
 * `auditFilm()` verifies a finished film against delivery and visual invariants:
 * shape (size, rate, frame count), decode cleanliness (video and audio),
 * container + first-frame BT.709 limited-range colour tags, absence of leaked
 * tool names or non-neutral metadata tags, abrupt dark flashes, black stretches,
 * frozen runs (including across loop seams, without false-alarming slow smooth
 * motion), single repeated frames (warning), loop joins (luma, chroma, seam
 * neighbors, and 8x8 local blocks), AAC audio shape/duration parity, and
 * optional EBU R128 loudness & true peak.
 *
 * `diffFilms()` compares two films as luma + chroma (`yuv420p` / `yuv444p`)
 * streams from ffmpeg without collecting frames in memory, refusing unequal
 * decoded frame counts unless an offset or explicit range is requested,
 * reporting differing stretches with full-resolution bounding boxes, and
 * optionally writing a PNG diff map directly with `node:zlib`.
 *
 * Both functions check for `ffmpeg` and `ffprobe` lazily when called so
 * importing the engine never requires ffmpeg.
 */

import { spawn } from 'node:child_process';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { deflateSync } from 'node:zlib';

import { withChecked } from '../validation/proof.js';

/**
 * Default limits for `auditFilm()`. Every field may be overridden via `limits`.
 *
 * Documented detection limits & sources:
 *   - `darkMaxSeconds: 0.5`: shortest interior dark scene that counts as meant
 *     is `> 0.5 s` (unless mean grey < `blackMean`, which `BLACK` catches).
 *     `DARK_FRAME` requires a hard single-frame step (`>= max(darkStepMin,
 *     darkStepRatio * ref)`) at entry or exit so smooth fades, dips, and slow
 *     ramps pass cleanly; non-loop boundaries flag only a dark first or last
 *     frame beside a bright neighbor. Documented false-alarm limits accepted at
 *     defaults: an intentional night/dark cut of `<= 0.5 s` (e.g. a 0.4 s night
 *     cut) and a brief abrupt brightness drop below `darkRatio: 0.7` (more than
 *     30% drop, e.g. a two-frame flicker of 38%) are flagged as `DARK_FRAME`.
 *   - `blackMean: 2`, `blackMinSeconds: 0.5`: blackout over half a second.
 *   - `stillSeconds: 2`, `stillPixelFraction: 0.00004` (0.004%), `stillPixelDiff: 12`:
 *     an accepted quiet film has an 86-frame (1.43 s) quiet stretch, so 1 s is a
 *     false alarm. Anchor-frame drift check ensures slow smooth motion is not
 *     flagged as standing still; `loop: true` merges still runs across the seam.
 *   - `repeatMaxMean: 0.2`, `repeatNeighborMinMean: 0.5`: single repeated frame
 *     inside active movement emits a `REPEATED_FRAME` warning.
 *   - `joinRatio: 1.1`, `joinPad: 0.75`: accepted CRF-3 looping films have join
 *     mean diff 0.10–0.13 (max step 0.14–0.15); `joinPad: 0.75` (< 1/255 step)
 *     stays above CRF-18 I/P-frame chroma drift (~0.55/255) on still loops.
 *   - `joinLocalBlock: 8`, `joinLocalDiff: 24`: checks 8x8 luma (4x4 chroma)
 *     blocks on stride 4 across the 4 seam frames in the `longSide` (720 px)
 *     working picture, comparing each hot cell against symmetric motion-matched
 *     neighborhoods in `dPrev` and `dNext` (up to ±36 working pixels, covering
 *     smooth moving edges up to 32 px/frame across horizontal, diagonal, and
 *     circular paths). Catches any >= 12x12 glitch box far above noise at native
 *     size; isolated features much smaller than 8x8 working pixels (e.g. < 4x4
 *     in the 720-px picture, or < ~16x16 full-res pixels on a 2160x2880 film
 *     scaled 4x down to 540x720) are too small to reach `joinLocalDiff` and
 *     cannot be found by `JOIN_JUMPS`.
 *   - `soundSampleDiff: 1024`: one AAC-LC packet (1024 PCM samples, 21.33 ms at 48 kHz).
 *   - `diffFilms` defaults (`scale: 0.5, threshold: 12`): 2x2 area downscaling
 *     attenuates isolated 1-pixel features by ~4x, so a single pixel under
 *     ~49/255 grey is not seen at default settings; pass `{ scale: 1, threshold: 0 }`
 *     to detect 1-pixel, 1-step luma or chroma differences on lossless video.
 */
export const FILM_LIMITS = Object.freeze({
  longSide: 720,
  fpsTolerance: 1e-3,
  darkRatio: 0.7,
  darkWindowSeconds: 0.5,
  darkMaxSeconds: 0.5,
  darkStepRatio: 0.2,
  darkStepMin: 8,
  blackMean: 2,
  blackMinSeconds: 0.5,
  stillSeconds: 2,
  stillPixelFraction: 0.00004,
  stillPixelDiff: 12,
  repeatMaxMean: 0.2,
  repeatNeighborMinMean: 0.5,
  joinRatio: 1.1,
  joinPad: 0.75,
  joinLocalBlock: 8,
  joinLocalDiff: 24,
  soundSampleDiff: 1024,
});

const ALLOWED_FORMAT_TAGS = new Set(['major_brand', 'minor_version', 'compatible_brands']);
const NEUTRAL_HANDLER_NAMES = new Set([
  'VideoHandler',
  'SoundHandler',
  'DataHandler',
  'SubtitleHandler',
]);

// Metadata/box scan catches tool names including short tokens while avoiding healthy words
// like "Monochrome", "Chromium", "Lavender", "Enclave", or lowercase "chrome".
const META_TOOL_RE =
  /(?:x264\s*-\s*core|\blibx26[45]\b|\bx26[45]\b|\b[Ff][Ff]mpeg\b|\bVideoToolbox\b|\bHeadlessChrome\b|\bChrome\b|\bLav[fc](?:\d+(?:\.\d+)*)?\b|\bNEngine\b)/g;

// Compressed bitstream (`mdat`) scan uses >= 6-byte structured tokens so random H.264/AAC
// entropy over 170+ MB never triggers false positives while still catching SEI and AAC FIL leaks.
const MDAT_TOOL_RE =
  /(?:x264\s*-\s*core|Lavf\d{2,}|Lavc\d{2,}|libx26[45]|FFmpeg|VideoToolbox|HeadlessChrome|NEngine)/g;

const IDENTITY_LUT = (() => {
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) lut[i] = i;
  return lut;
})();

// Strictly monotonic injective TV-range -> full-range LUTs (slope > 1, so any 1-step
// change in [16, 235]/[16, 240] maps to >= 1 full-range step for threshold: 0).
const Y_TV_TO_FULL = (() => {
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const v = Math.round(((i - 16) * 255) / 219);
    lut[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return lut;
})();

const UV_TV_TO_FULL = (() => {
  const lut = new Uint8Array(256);
  for (let i = 0; i < 256; i++) {
    const v = Math.round(((i - 16) * 255) / 224);
    lut[i] = v < 0 ? 0 : v > 255 ? 255 : v;
  }
  return lut;
})();

const _toolCache = new Map();

// ---------------------------------------------------------------------------
// External process & lazy tool checks
// ---------------------------------------------------------------------------

function runToolAsync(
  command,
  args,
  { captureStdout = false, maxStdoutBytes = 32 * 1024 * 1024, maxStderrBytes = 256 * 1024 } = {},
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
    child.on('error', fail);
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

async function assertFfmpegTools() {
  const key = process.env.PATH || '';
  let state = _toolCache.get(key);
  if (!state) {
    state = { ffmpeg: false, ffprobe: false };
    _toolCache.set(key, state);
  }
  if (!state.ffmpeg) {
    try {
      await runToolAsync('ffmpeg', ['-version']);
      state.ffmpeg = true;
    } catch (err) {
      if (err?.code === 'ENOENT') {
        throw new Error('ffmpeg is required for film audit/diff but was not found on PATH');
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
        throw new Error('ffprobe is required for film audit/diff but was not found on PATH');
      }
      throw new Error(`ffprobe check failed: ${err?.message || err}`);
    }
  }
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

async function probeFilmOnce(fileAbs, { includeFirstFrame = false } = {}) {
  const args = ['-v', 'error'];
  if (includeFirstFrame) {
    // Request container/stream metadata plus only the colour tags of frames in
    // the first 0.25 s so we get the first video frame in a single ffprobe pass
    // regardless of stream interleaving order.
    args.push(
      '-show_entries',
      'format:format_tags:stream:stream_tags:frame=media_type,color_range,color_space,color_transfer,color_primaries',
      '-read_intervals',
      '%+0.25',
    );
  } else {
    args.push('-show_streams', '-show_format');
  }
  args.push('-of', 'json', fileAbs);

  const { stdout } = await runToolAsync('ffprobe', args, { captureStdout: true });
  const raw = JSON.parse(stdout);
  const streams = Array.isArray(raw.streams) ? raw.streams : [];
  const video = streams.find((s) => s.codec_type === 'video') || null;
  const audio = streams.find((s) => s.codec_type === 'audio') || null;
  let firstFrame = Array.isArray(raw.frames)
    ? raw.frames.find((f) => f.media_type === 'video') || null
    : null;

  if (includeFirstFrame && video && !firstFrame) {
    const fb = await runToolAsync(
      'ffprobe',
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-show_entries',
        'frame=media_type,color_range,color_space,color_transfer,color_primaries',
        '-read_intervals',
        '%+#1',
        '-of',
        'json',
        fileAbs,
      ],
      { captureStdout: true },
    );
    const fbJson = JSON.parse(fb.stdout);
    firstFrame = Array.isArray(fbJson.frames) ? fbJson.frames[0] || null : null;
  }

  const fps = video
    ? parseRational(video.avg_frame_rate) || parseRational(video.r_frame_rate)
    : NaN;
  const nbFrames = video ? Number(video.nb_frames) : NaN;
  const formatDur = Number(raw.format?.duration);
  const rawVideoDur = video ? Number(video.duration) : NaN;
  const videoSeconds =
    Number.isFinite(rawVideoDur) && rawVideoDur > 0
      ? rawVideoDur
      : Number.isFinite(formatDur) && formatDur > 0
        ? formatDur
        : Number.isFinite(nbFrames) && Number.isFinite(fps) && fps > 0
          ? nbFrames / fps
          : NaN;
  const rawAudioDur = audio ? Number(audio.duration) : NaN;
  const audioSeconds =
    Number.isFinite(rawAudioDur) && rawAudioDur > 0
      ? rawAudioDur
      : Number.isFinite(formatDur) && formatDur > 0
        ? formatDur
        : NaN;

  return {
    raw,
    format: raw.format || {},
    streams,
    video,
    audio,
    firstFrame,
    width: video ? Number(video.width) : NaN,
    height: video ? Number(video.height) : NaN,
    fps,
    nbFrames,
    pixFmt: video?.pix_fmt || null,
    colorRange: firstFrame?.color_range || video?.color_range || 'tv',
    videoSeconds,
    audioCodec: audio?.codec_name || null,
    audioSampleRate: audio ? Number(audio.sample_rate) : NaN,
    audioSeconds,
  };
}

// ---------------------------------------------------------------------------
// Pure-JS grayscale PNG writer using node:zlib (zero external dependencies)
// ---------------------------------------------------------------------------

const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function writeGrayPng(filePath, width, height, pixels) {
  const absPath = resolve(filePath);
  mkdirSync(dirname(absPath), { recursive: true });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth 8
  ihdr[9] = 0; // colour type 0 = grayscale
  ihdr[10] = 0; // compression deflate
  ihdr[11] = 0; // filter adaptive
  ihdr[12] = 0; // interlace none

  const stride = width + 1;
  const raw = Buffer.allocUnsafe(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter type None
    raw.set(pixels.subarray(y * width, (y + 1) * width), y * stride + 1);
  }
  const idat = deflateSync(raw, { level: 6 });

  const png = Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
  writeFileSync(absPath, png);
}

// ---------------------------------------------------------------------------
// Pull-based streaming frame reader with backpressure
// ---------------------------------------------------------------------------

function createFrameStreamReader(proc, frameBytes) {
  const stream = proc.stdout;
  let stderrTail = '';
  let closed = false;
  let exitCode = null;
  let exitSignal = null;
  let procError = null;
  let eof = false;

  const closePromise = new Promise((res) => {
    proc.on('error', (err) => {
      procError = err;
      closed = true;
      res();
    });
    proc.on('close', (code, signal) => {
      exitCode = code;
      exitSignal = signal;
      closed = true;
      res();
    });
  });

  if (proc.stderr) {
    proc.stderr.on('data', (chunk) => {
      stderrTail = (stderrTail + chunk.toString('utf8')).slice(-64 * 1024);
    });
  }

  const queue = [];
  let qHead = 0;
  let qOffset = 0;
  let buffered = 0;
  let waiter = null;

  const wake = () => {
    if (waiter) {
      const fn = waiter;
      waiter = null;
      fn();
    }
  };

  stream.on('data', (chunk) => {
    queue.push(chunk);
    buffered += chunk.length;
    if (buffered >= frameBytes * 2) {
      stream.pause();
    }
    wake();
  });
  stream.on('end', () => {
    eof = true;
    wake();
  });
  stream.on('error', (err) => {
    procError = procError || err;
    eof = true;
    wake();
  });

  async function nextFrame(dest) {
    let written = 0;
    while (written < frameBytes) {
      while (buffered === 0 && !eof) {
        if (stream.isPaused()) stream.resume();
        await new Promise((r) => {
          waiter = r;
        });
      }
      if (buffered === 0 && eof) {
        return false;
      }
      while (written < frameBytes && qHead < queue.length) {
        const chunk = queue[qHead];
        const avail = chunk.length - qOffset;
        const take = Math.min(avail, frameBytes - written);
        dest.set(chunk.subarray(qOffset, qOffset + take), written);
        written += take;
        qOffset += take;
        buffered -= take;
        if (qOffset >= chunk.length) {
          queue[qHead] = null;
          qHead++;
          qOffset = 0;
        }
      }
      if (qHead > 32 && qHead * 2 >= queue.length) {
        queue.splice(0, qHead);
        qHead = 0;
      }
      if (buffered < frameBytes && !eof && stream.isPaused()) {
        stream.resume();
      }
    }
    return true;
  }

  async function finish() {
    if (!closed) {
      if (stream.isPaused()) stream.resume();
      await closePromise;
    }
    return { exitCode, exitSignal, stderr: stderrTail.trim(), error: procError };
  }

  function abort() {
    if (!closed) {
      try {
        proc.kill('SIGKILL');
      } catch {
        // ignore if already exited
      }
    }
  }

  return { nextFrame, finish, abort };
}

// ---------------------------------------------------------------------------
// Helpers for auditFilm
// ---------------------------------------------------------------------------

function isPrintableFourCC(buf, off) {
  for (let i = 0; i < 4; i++) {
    const b = buf[off + i];
    if (b < 0x20 || b > 0x7e) return false;
  }
  return true;
}

/**
 * Streams the file in 1 MB chunks, applying the full tool-name regex to MP4
 * metadata/free/moov boxes and the high-specificity regex to compressed `mdat`
 * payloads (avoiding false 4-byte random hits in 170 MB H.264 entropy while
 * catching H.264 SEI, AAC FIL, and all free/udta/meta tool leaks).
 */
function scanFileForToolNames(fileAbs) {
  return new Promise((resolveScan, rejectScan) => {
    const totalSize = statSync(fileAbs).size;
    const hits = new Set();
    let bytes = 0;
    const OVERLAP = 64;

    // MP4 top-level box state machine
    let isMp4 = null; // null = undetermined, true = parsing MP4 boxes, false = raw stream
    let hdrBuf = Buffer.alloc(0);
    let boxRemaining = 0;
    let inMdat = false;
    let tailMeta = '';
    let tailMdat = '';

    const scanSlice = (slice, mdatMode) => {
      if (slice.length === 0) return;
      const text = (mdatMode ? tailMdat : tailMeta) + slice.toString('latin1');
      const re = mdatMode ? MDAT_TOOL_RE : META_TOOL_RE;
      re.lastIndex = 0;
      let m;
      while ((m = re.exec(text)) !== null) {
        hits.add(m[0]);
      }
      const nextTail = text.length > OVERLAP ? text.slice(-OVERLAP) : text;
      if (mdatMode) tailMdat = nextTail;
      else tailMeta = nextTail;
    };

    const rs = createReadStream(fileAbs, { highWaterMark: 1024 * 1024 });
    rs.on('data', (chunk) => {
      bytes += chunk.length;
      if (isMp4 === false) {
        scanSlice(chunk, true);
        return;
      }

      let pos = 0;
      while (pos < chunk.length) {
        if (boxRemaining > 0) {
          const take = Math.min(boxRemaining, chunk.length - pos);
          scanSlice(chunk.subarray(pos, pos + take), inMdat);
          boxRemaining -= take;
          pos += take;
          if (boxRemaining === 0) {
            if (inMdat) tailMdat = '';
            else tailMeta = '';
          }
          continue;
        }

        // Accumulate box header (8 bytes, or 16 bytes for 64-bit largesize)
        const need = hdrBuf.length < 8 ? 8 - hdrBuf.length : 16 - hdrBuf.length;
        const take = Math.min(need, chunk.length - pos);
        hdrBuf = hdrBuf.length === 0 ? chunk.subarray(pos, pos + take) : Buffer.concat([hdrBuf, chunk.subarray(pos, pos + take)]);
        pos += take;

        if (hdrBuf.length < 8) break;

        const size32 = hdrBuf.readUInt32BE(0);
        const valid4cc = isPrintableFourCC(hdrBuf, 4);
        if (isMp4 === null) {
          const type0 = hdrBuf.subarray(4, 8).toString('latin1');
          if (!valid4cc || (type0 !== 'ftyp' && type0 !== 'moov' && type0 !== 'mdat' && type0 !== 'free')) {
            isMp4 = false;
            scanSlice(hdrBuf, false);
            hdrBuf = Buffer.alloc(0);
            if (pos < chunk.length) {
              scanSlice(chunk.subarray(pos), true);
              pos = chunk.length;
            }
            break;
          }
          isMp4 = true;
        }

        if (!valid4cc) {
          isMp4 = false;
          scanSlice(hdrBuf, true);
          hdrBuf = Buffer.alloc(0);
          if (pos < chunk.length) {
            scanSlice(chunk.subarray(pos), true);
            pos = chunk.length;
          }
          break;
        }

        let boxSize = size32;
        let hdrLen = 8;
        if (size32 === 1) {
          if (hdrBuf.length < 16) continue;
          boxSize = Number(hdrBuf.readBigUInt64BE(8));
          hdrLen = 16;
        } else if (size32 === 0) {
          boxSize = totalSize - (bytes - chunk.length + pos - hdrBuf.length);
        }

        if (boxSize < hdrLen) {
          isMp4 = false;
          scanSlice(hdrBuf, true);
          hdrBuf = Buffer.alloc(0);
          if (pos < chunk.length) {
            scanSlice(chunk.subarray(pos), true);
            pos = chunk.length;
          }
          break;
        }

        const boxType = hdrBuf.subarray(4, 8).toString('latin1');
        inMdat = boxType === 'mdat';
        boxRemaining = boxSize - hdrLen;
        hdrBuf = Buffer.alloc(0);
      }
    });
    rs.on('error', rejectScan);
    rs.on('end', () => {
      if (hdrBuf.length > 0) scanSlice(hdrBuf, false);
      resolveScan({ bytes, hits: Array.from(hits).sort() });
    });
  });
}

function inspectMetadataTags(probe) {
  const bad = [];
  const fmtTags = probe.format?.tags;
  if (fmtTags && typeof fmtTags === 'object') {
    for (const [k, v] of Object.entries(fmtTags)) {
      if (!ALLOWED_FORMAT_TAGS.has(k.toLowerCase())) {
        bad.push(`format.${k}=${v}`);
      }
    }
  }
  for (const stream of probe.streams) {
    const tags = stream.tags;
    if (!tags || typeof tags !== 'object') continue;
    const prefix = `${stream.codec_type || 'stream'}${stream.index}`;
    for (const [k, v] of Object.entries(tags)) {
      const kl = k.toLowerCase();
      if (kl === 'language') continue;
      if (kl === 'handler_name') {
        if (!NEUTRAL_HANDLER_NAMES.has(String(v))) {
          bad.push(`${prefix}.handler_name=${v}`);
        }
        continue;
      }
      // FFmpeg 5/6 reports an empty all-zero QuickTime vendor_id as "[0][0][0][0]".
      if (kl === 'vendor_id' && (v === '' || v === '[0][0][0][0]')) continue;
      bad.push(`${prefix}.${k}=${v}`);
    }
  }
  return bad;
}

function checkColourTags(stream, firstFrame) {
  const issues = [];
  const check = (label, obj) => {
    if (!obj) {
      issues.push(`${label} missing`);
      return;
    }
    if (obj.color_space !== 'bt709') issues.push(`${label}.color_space=${obj.color_space ?? 'unset'}`);
    if (obj.color_transfer !== 'bt709') issues.push(`${label}.color_transfer=${obj.color_transfer ?? 'unset'}`);
    if (obj.color_primaries !== 'bt709') issues.push(`${label}.color_primaries=${obj.color_primaries ?? 'unset'}`);
    if (obj.color_range !== 'tv') issues.push(`${label}.color_range=${obj.color_range ?? 'unset'}`);
  };
  check('stream', stream);
  check('frame0', firstFrame);
  return issues;
}

function medianOf(arr, scratch) {
  const n = arr.length;
  if (n === 0) return NaN;
  for (let i = 0; i < n; i++) scratch[i] = arr[i];
  for (let i = 1; i < n; i++) {
    const key = scratch[i];
    let j = i - 1;
    while (j >= 0 && scratch[j] > key) {
      scratch[j + 1] = scratch[j];
      j--;
    }
    scratch[j + 1] = key;
  }
  const mid = n >> 1;
  return (n & 1) === 1 ? scratch[mid] : 0.5 * (scratch[mid - 1] + scratch[mid]);
}

function medianBefore(frameMeans, startIdx, win, loop, scratch) {
  const n = frameMeans.length;
  const buf = [];
  if (loop) {
    const span = Math.min(win, n - 1);
    for (let k = 1; k <= span; k++) buf.push(frameMeans[(startIdx - k + n) % n]);
  } else {
    const lo = Math.max(0, startIdx - win);
    for (let j = lo; j < startIdx; j++) buf.push(frameMeans[j]);
  }
  return buf.length > 0 ? medianOf(buf, scratch) : NaN;
}

function medianAfter(frameMeans, endIdx, win, loop, scratch) {
  const n = frameMeans.length;
  const buf = [];
  if (loop) {
    const span = Math.min(win, n - 1);
    for (let k = 0; k < span; k++) buf.push(frameMeans[(endIdx + k) % n]);
  } else {
    const hi = Math.min(n, endIdx + win);
    for (let j = endIdx; j < hi; j++) buf.push(frameMeans[j]);
  }
  return buf.length > 0 ? medianOf(buf, scratch) : NaN;
}

/**
 * Finds `BLACK` (> `blackMinSeconds` under `blackMean`) and `DARK_FRAME` stretches.
 *
 * A `DARK_FRAME` fault comes or goes at once:
 *   - interior (or loop-ring) dark stretch lasting `<= darkMaxSeconds` (0.5 s)
 *     under `darkRatio` of the 0.5 s medians strictly before entry and strictly
 *     after exit, with a hard single-frame step (`>= max(darkStepMin, darkStepRatio * ref)`)
 *     at entry or exit;
 *   - or, on a non-loop film, a single dark first frame (`0`) or last frame
 *     (`N - 1`) beside a bright neighbor with a hard step.
 * Smooth fades, mid-film dips, slow ramps, meant dark scenes (`> 0.5 s`), and
 * cuts near the end that stay darker for >= 2 frames pass cleanly.
 */
function findDarkAndBlackStretches(frameMeans, fps, loop, lim) {
  const n = frameMeans.length;
  const blackStretches = [];
  const darkStretches = [];
  if (n === 0 || !(fps > 0)) return { blackStretches, darkStretches };

  // 1. BLACK: mean grey under blackMean for more than blackMinSeconds
  let bStart = -1;
  let bMin = Infinity;
  for (let i = 0; i <= n; i++) {
    const isBlack = i < n && frameMeans[i] < lim.blackMean;
    if (isBlack) {
      if (bStart < 0) {
        bStart = i;
        bMin = frameMeans[i];
      } else if (frameMeans[i] < bMin) {
        bMin = frameMeans[i];
      }
    } else if (bStart >= 0) {
      const len = i - bStart;
      const secs = len / fps;
      if (secs > lim.blackMinSeconds + 1e-9) {
        blackStretches.push({ from: bStart, until: i, frames: len, seconds: secs, minMean: bMin });
      }
      bStart = -1;
      bMin = Infinity;
    }
  }

  // 2. DARK_FRAME: hard-step-bounded dark flashes (<= darkMaxSeconds) and single dark end frames
  if (n >= 2) {
    const win = Math.max(1, Math.round(lim.darkWindowSeconds * fps));
    const maxDarkFrames = Math.max(1, Math.round(lim.darkMaxSeconds * fps));
    const scratch = new Float64Array(Math.max(win, n));
    const candidates = [];

    const hardThreshold = (ref) => Math.max(lim.darkStepMin, lim.darkStepRatio * ref);

    // 2a. Entry-triggered scan: hard drop entering frame `s`
    const entryStart = loop ? 0 : 1;
    for (let s = entryStart; s < n; s++) {
      const prevIdx = (s - 1 + n) % n;
      const drop = frameMeans[prevIdx] - frameMeans[s];
      if (drop < lim.darkStepMin) continue;

      const medB = medianBefore(frameMeans, s, win, loop, scratch);
      if (!Number.isFinite(medB) || medB <= 0) continue;
      if (drop < hardThreshold(medB)) continue;
      if (frameMeans[s] >= lim.darkRatio * medB) continue;

      // Advance `len` while frames stay under `darkRatio * medB`
      let len = 1;
      let minM = frameMeans[s];
      const limitLen = Math.min(n - 1, maxDarkFrames + 1);
      while (len < limitLen) {
        const idx = s + len;
        if (!loop && idx >= n) break;
        const mVal = frameMeans[idx % n];
        if (mVal >= lim.darkRatio * medB) break;
        if (mVal < minM) minM = mVal;
        len++;
      }

      const endLinear = s + len;
      if (!loop && endLinear === n) {
        // Reached the end of a non-loop film: only a single dark last frame is a fault
        // (multi-frame cuts to a darker scene near the end are healthy).
        if (len === 1 && s === n - 1) {
          candidates.push({
            from: s,
            until: n,
            frames: 1,
            seconds: 1 / fps,
            minMean: minM,
            refMedian: medB,
          });
        }
        continue;
      }

      if (len > maxDarkFrames) continue; // Meant dark scene (> darkMaxSeconds)

      const medA = medianAfter(frameMeans, endLinear % n, win, loop, scratch);
      if (!Number.isFinite(medA) || medA <= 0) continue;
      const ref = Math.min(medB, medA);
      if (minM < lim.darkRatio * ref) {
        candidates.push({
          from: s,
          until: loop ? endLinear % n || n : endLinear,
          frames: len,
          seconds: len / fps,
          minMean: minM,
          refMedian: ref,
        });
      }
    }

    // 2b. Exit-triggered scan: hard rise leaving frame `e - 1` into bright frame `e`
    //     Catches soft-entry/hard-exit flashes AND single dark frame 0 on non-loop films.
    const exitEnd = loop ? n : n;
    for (let e = 1; e < exitEnd; e++) {
      const rise = frameMeans[e] - frameMeans[e - 1];
      if (rise < lim.darkStepMin) continue;

      const medA = medianAfter(frameMeans, e, win, loop, scratch);
      if (!Number.isFinite(medA) || medA <= 0) continue;
      if (rise < hardThreshold(medA)) continue;
      if (frameMeans[e - 1] >= lim.darkRatio * medA) continue;

      let len = 1;
      let minM = frameMeans[e - 1];
      const limitLen = Math.min(n - 1, maxDarkFrames + 1);
      while (len < limitLen) {
        const prev = e - 1 - len;
        if (!loop && prev < 0) break;
        const mVal = frameMeans[(prev + n) % n];
        if (mVal >= lim.darkRatio * medA) break;
        if (mVal < minM) minM = mVal;
        len++;
      }

      const startLinear = e - len;
      if (!loop && startLinear === 0) {
        // Reached the start of a non-loop film: only a single dark first frame is a fault.
        if (len === 1 && e === 1) {
          candidates.push({
            from: 0,
            until: 1,
            frames: 1,
            seconds: 1 / fps,
            minMean: minM,
            refMedian: medA,
          });
        }
        continue;
      }

      if (len > maxDarkFrames) continue;

      const medB = medianBefore(frameMeans, (startLinear + n) % n, win, loop, scratch);
      if (!Number.isFinite(medB) || medB <= 0) continue;
      const ref = Math.min(medB, medA);
      if (minM < lim.darkRatio * ref) {
        candidates.push({
          from: (startLinear + n) % n,
          until: e,
          frames: len,
          seconds: len / fps,
          minMean: minM,
          refMedian: ref,
        });
      }
    }

    // Deduplicate overlapping stretches found by both entry and exit scans.
    candidates.sort((a, b) => a.from - b.from || b.frames - a.frames);
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      const prev = darkStretches[darkStretches.length - 1];
      if (prev && c.from < prev.until && prev.until >= prev.from && c.until >= c.from) {
        prev.until = Math.max(prev.until, c.until);
        prev.frames = prev.until - prev.from;
        prev.seconds = prev.frames / fps;
        if (c.minMean < prev.minMean) prev.minMean = c.minMean;
        if (c.refMedian > prev.refMedian) prev.refMedian = c.refMedian;
      } else if (!prev || prev.from !== c.from || prev.frames !== c.frames) {
        darkStretches.push(c);
      }
    }
  }

  return { blackStretches, darkStretches };
}

/**
 * Ordinary step magnitude: drops the top `max(2, floor(0.5%))` steps so 1 or 2
 * outlier cuts/glitches cannot mask a broken loop join, while preserving
 * periodic H.264 GOP I-frame refresh steps (~1.67% at keyint=60).
 */
function ordinaryStepOf(steps) {
  const n = steps.length;
  if (n === 0) return 0;
  const sorted = steps.slice().sort((a, b) => a - b);
  if (n < 6) return sorted[n - 1];
  const drop = Math.min(n - 1, Math.max(2, Math.floor(0.005 * n)));
  return sorted[n - 1 - drop];
}

function maxPool3x3Wrap(src, nbx, nby) {
  const n = nbx * nby;
  const horiz = new Float32Array(n);
  const out = new Float32Array(n);
  for (let y = 0; y < nby; y++) {
    const row = y * nbx;
    for (let x = 0; x < nbx; x++) {
      const xm = x === 0 ? nbx - 1 : x - 1;
      const xp = x + 1 === nbx ? 0 : x + 1;
      const a = src[row + xm];
      const b = src[row + x];
      const c = src[row + xp];
      const m = a > b ? a : b;
      horiz[row + x] = c > m ? c : m;
    }
  }
  for (let y = 0; y < nby; y++) {
    const ym = (y === 0 ? nby - 1 : y - 1) * nbx;
    const y0 = y * nbx;
    const yp = (y + 1 === nby ? 0 : y + 1) * nbx;
    for (let x = 0; x < nbx; x++) {
      const a = horiz[ym + x];
      const b = horiz[y0 + x];
      const c = horiz[yp + x];
      const m = a > b ? a : b;
      out[y0 + x] = c > m ? c : m;
    }
  }
  return out;
}

/**
 * Builds a cell grid where each cell `(bx, by)` holds the maximum `block x block`
 * average absolute difference `|bufB - bufA|` over all 1-pixel alignments inside
 * `[bx*stride .. (bx+1)*stride - 1] x [by*stride .. (by+1)*stride - 1]`, with
 * toroidal wrap across image borders. Uses a summed-area table so sub-stride
 * moving corners/edges never lose magnitude to fixed block-grid phasing.
 */
function buildSubstrideMaxGrid(bufA, bufB, pOff, pw, ph, block, stride, lut, gx, gy) {
  const ew = pw + block;
  const eh = ph + block;
  const sw = ew + 1;
  const sat = new Int32Array(sw * (eh + 1));

  for (let y = 0; y < eh; y++) {
    const sy = y < ph ? y : y - ph;
    const srcRow = pOff + sy * pw;
    const prevSatRow = y * sw;
    const curSatRow = (y + 1) * sw;
    let rowSum = 0;
    for (let x = 0; x < ew; x++) {
      const sx = x < pw ? x : x - pw;
      const i = srcRow + sx;
      const d = lut[bufA[i]] - lut[bufB[i]];
      rowSum += d < 0 ? -d : d;
      sat[curSatRow + x + 1] = sat[prevSatRow + x + 1] + rowSum;
    }
  }

  const out = new Float32Array(gx * gy);
  const invArea = 1 / (block * block);
  for (let py = 0; py < ph; py++) {
    const by = Math.floor(py / stride);
    const cellRow = by * gx;
    const r0 = py * sw;
    const r1 = (py + block) * sw;
    for (let px = 0; px < pw; px++) {
      const bx = Math.floor(px / stride);
      const sum = sat[r1 + px + block] - sat[r0 + px + block] - sat[r1 + px] + sat[r0 + px];
      const val = sum * invArea;
      const idx = cellRow + bx;
      if (val > out[idx]) out[idx] = val;
    }
  }
  return out;
}

/**
 * Evaluates a single plane's local block seam jump across `(N-2, N-1, 0, 1)`.
 * Each cell where stationary `dJoin - joinRatio * min(dPrev, dNext) > joinLocalDiff`
 * is checked against symmetric motion-matched neighborhoods `min(dPrev(p - v),
 * dNext(p + v))` up to `±9` cells (`±36` working luma pixels) using 1-pixel
 * phase-invariant block maxima, allowing smooth fast edges (4–32 px/frame,
 * horizontal, diagonal, or circular) while catching unreciprocated local seam
 * glitches such as a 12x12 box at frame N-1.
 */
function measurePlaneLocalSeamJump(prev2Buf, prevBuf, firstBuf, secondBuf, pOff, pw, ph, block, stride, lut, lim) {
  if (pw < block || ph < block) return { worstExcess: 0, worstJoin: 0 };
  const nbx = Math.floor((pw - block) / stride) + 1;
  const nby = Math.floor((ph - block) / stride) + 1;
  const nCells = nbx * nby;
  const bArea = block * block;
  const dPrev = new Float32Array(nCells);
  const dJoin = new Float32Array(nCells);
  const dNext = new Float32Array(nCells);

  let worstJoin = 0;
  let worstStationary = 0;
  let hotCount = 0;

  for (let by = 0; by < nby; by++) {
    const y = by * stride;
    const cellRow = by * nbx;
    for (let bx = 0; bx < nbx; bx++) {
      const x = bx * stride;
      let dj = 0;
      let dp = 0;
      let dn = 0;
      for (let dy = 0; dy < block; dy++) {
        const row = pOff + (y + dy) * pw + x;
        for (let dx = 0; dx < block; dx++) {
          const i = row + dx;
          const vN2 = lut[prev2Buf[i]];
          const vN1 = lut[prevBuf[i]];
          const v0 = lut[firstBuf[i]];
          const v1 = lut[secondBuf[i]];
          const a = vN1 - v0;
          const b = vN2 - vN1;
          const c = v0 - v1;
          dj += a < 0 ? -a : a;
          dp += b < 0 ? -b : b;
          dn += c < 0 ? -c : c;
        }
      }
      dj /= bArea;
      dp /= bArea;
      dn /= bArea;
      const idx = cellRow + bx;
      dJoin[idx] = dj;
      dPrev[idx] = dp;
      dNext[idx] = dn;
      if (dj > worstJoin) worstJoin = dj;
      const ex0 = dj - lim.joinRatio * (dp < dn ? dp : dn);
      if (ex0 > worstStationary) worstStationary = ex0;
      if (ex0 > lim.joinLocalDiff) hotCount++;
    }
  }

  if (hotCount === 0) {
    return { worstExcess: worstStationary, worstJoin };
  }

  // Build exact 1-pixel phase-invariant block maxima on a full wrapped stride grid,
  // then max-pool to absorb sub-cell quantization (3x3) and tight circular curves (5x5).
  const gx = Math.ceil(pw / stride);
  const gy = Math.ceil(ph / stride);
  const prevSub = buildSubstrideMaxGrid(prev2Buf, prevBuf, pOff, pw, ph, block, stride, lut, gx, gy);
  const nextSub = buildSubstrideMaxGrid(firstBuf, secondBuf, pOff, pw, ph, block, stride, lut, gx, gy);
  const prevPool1 = maxPool3x3Wrap(prevSub, gx, gy);
  const nextPool1 = maxPool3x3Wrap(nextSub, gx, gy);
  const prevPool2 = maxPool3x3Wrap(prevPool1, gx, gy);
  const nextPool2 = maxPool3x3Wrap(nextPool1, gx, gy);

  const rx = Math.min(9, gx - 1);
  const ry = Math.min(9, gy - 1);
  const maxR = rx > ry ? rx : ry;
  const thresh = lim.joinLocalDiff;
  const ratio = lim.joinRatio;

  let worstExcess = 0;
  for (let by = 0; by < nby; by++) {
    const cellRow = by * nbx;
    for (let bx = 0; bx < nbx; bx++) {
      const idx = cellRow + bx;
      const dj = dJoin[idx];
      let bestSupport = dPrev[idx] < dNext[idx] ? dPrev[idx] : dNext[idx];
      let ex = dj - ratio * bestSupport;
      if (ex <= thresh) {
        if (ex > worstExcess) worstExcess = ex;
        continue;
      }

      // Search symmetric velocity shells r = 1..maxR, exiting as soon as explained.
      let explained = false;
      for (let r = 1; r <= maxR && !explained; r++) {
        const pSrc = r <= 4 ? prevPool1 : prevPool2;
        const nSrc = r <= 4 ? nextPool1 : nextPool2;
        const dyMax = r <= ry ? r : ry;
        const dxMax = r <= rx ? r : rx;
        for (let dy = -dyMax; dy <= dyMax && !explained; dy++) {
          const absDy = dy < 0 ? -dy : dy;
          let py = by - dy;
          if (py < 0) py += gy;
          else if (py >= gy) py -= gy;
          let ny = by + dy;
          if (ny < 0) ny += gy;
          else if (ny >= gy) ny -= gy;
          const pRow = py * gx;
          const nRow = ny * gx;

          for (let dx = -dxMax; dx <= dxMax; dx++) {
            const absDx = dx < 0 ? -dx : dx;
            if ((absDx > absDy ? absDx : absDy) !== r) continue;
            let px = bx - dx;
            if (px < 0) px += gx;
            else if (px >= gx) px -= gx;
            let nx = bx + dx;
            if (nx < 0) nx += gx;
            else if (nx >= gx) nx -= gx;
            const pv = pSrc[pRow + px];
            const nv = nSrc[nRow + nx];
            const s = pv < nv ? pv : nv;
            if (s > bestSupport) {
              bestSupport = s;
              ex = dj - ratio * bestSupport;
              if (ex <= thresh) {
                explained = true;
                break;
              }
            }
          }
        }
      }
      if (ex > worstExcess) worstExcess = ex;
    }
  }

  return { worstExcess, worstJoin };
}

/**
 * Computes the worst 8x8 luma (and 4x4 chroma) local seam jump excess over
 * motion-matched `joinRatio * min(dPrev, dNext)` across the 4 seam frames
 * `(N-2, N-1, 0, 1)`. Stride 4 ensures any >= 12x12 box fills at least one
 * full 8x8 block.
 */
function measureLocalSeamJump(prev2Buf, prevBuf, firstBuf, secondBuf, gw, gh, yLut, uvLut, lim) {
  const block = Math.max(2, Math.min(lim.joinLocalBlock, gw, gh));
  const stride = Math.max(1, block >> 1);
  const yBytes = gw * gh;
  const cw = gw >> 1;
  const ch = gh >> 1;
  const uvBytes = cw * ch;

  const yRes = measurePlaneLocalSeamJump(
    prev2Buf,
    prevBuf,
    firstBuf,
    secondBuf,
    0,
    gw,
    gh,
    block,
    stride,
    yLut,
    lim,
  );

  let worstUVExcess = 0;
  let worstUVJoin = 0;
  const cBlock = Math.max(2, Math.min(block >> 1, cw, ch));
  const cStride = Math.max(1, cBlock >> 1);
  if (cw >= cBlock && ch >= cBlock) {
    for (let plane = 0; plane < 2; plane++) {
      const res = measurePlaneLocalSeamJump(
        prev2Buf,
        prevBuf,
        firstBuf,
        secondBuf,
        yBytes + plane * uvBytes,
        cw,
        ch,
        cBlock,
        cStride,
        uvLut,
        lim,
      );
      if (res.worstExcess > worstUVExcess) worstUVExcess = res.worstExcess;
      if (res.worstJoin > worstUVJoin) worstUVJoin = res.worstJoin;
    }
  }

  return {
    worstYExcess: yRes.worstExcess,
    worstYJoin: yRes.worstJoin,
    worstUVExcess,
    worstUVJoin,
    worstExcess: Math.max(yRes.worstExcess, worstUVExcess),
  };
}

async function measureAudioLoudness(fileAbs) {
  const { stderr } = await runToolAsync('ffmpeg', [
    '-hide_banner',
    '-nostats',
    '-i',
    fileAbs,
    '-vn',
    '-af',
    'ebur128=peak=true:framelog=quiet',
    '-f',
    'null',
    '-',
  ]);
  const summaryIdx = stderr.lastIndexOf('Summary:');
  const block = summaryIdx >= 0 ? stderr.slice(summaryIdx) : stderr;
  const iMatch = block.match(/I:\s*(-?\d+(?:\.\d+)?|-inf)\s*LUFS/i);
  const pMatch = block.match(/Peak:\s*(-?\d+(?:\.\d+)?|-inf)\s*dBFS/i);
  const parseDb = (m) => {
    if (!m) return NaN;
    return m[1].toLowerCase() === '-inf' ? -Infinity : Number(m[1]);
  };
  return { lufs: parseDb(iMatch), peak: parseDb(pMatch) };
}

// ---------------------------------------------------------------------------
// Public API: auditFilm
// ---------------------------------------------------------------------------

// Top-left normalized crop on the actual decode grid. Only inspect areas
// expected to stay still. Do not count pedestrians as camera movement.
function trackedRegion({ id, x, y, width, height, maxStep = 2, maxMean = 255 }, w, h) {
  if (typeof id !== 'string' || !id || ![x, y, width, height, maxStep, maxMean].every(Number.isFinite)
      || Math.min(x, y, maxStep, maxMean) < 0 || width <= 0 || height <= 0 || x + width > 1 || y + height > 1)
    throw new RangeError('Expected an id, normalized static rectangle and nonnegative limits');
  const left = Math.floor(x * w), top = Math.floor(y * h);
  const right = Math.ceil((x + width) * w), bottom = Math.ceil((y + height) * h);
  const pixels = (right - left) * (bottom - top);
  const stats = { id, maxStep: 0, stepFrame: 0, maxMean: 0, meanFrame: 0 };
  return {
    stats, maxStep, maxMean,
    sample(curr, prev, lut, frame) {
      let total = 0, change = 0;
      for (let row = top; row < bottom; row++) {
        for (let i = row * w + left; i < row * w + right; i++) {
          total += lut[curr[i]];
          if (frame) change += Math.abs(lut[curr[i]] - lut[prev[i]]);
        }
      }
      if (change / pixels > stats.maxStep) Object.assign(stats, { maxStep: change / pixels, stepFrame: frame });
      if (total / pixels > stats.maxMean) Object.assign(stats, { maxMean: total / pixels, meanFrame: frame });
    },
  };
}

/**
 * Audits a finished film file and returns a `withChecked()` report.
 */
export async function auditFilm(
  file,
  { fps = null, frames = null, width = null, height = null, loop = false, sound = null, limits = null, staticRegions = [] } = {},
) {
  if (!file || typeof file !== 'string') {
    throw new TypeError('auditFilm requires a file path string');
  }
  const fileAbs = resolve(file);
  if (!existsSync(fileAbs)) {
    throw new Error(`auditFilm: file not found: ${fileAbs}`);
  }
  const lim = { ...FILM_LIMITS, ...(limits || {}) };
  await assertFfmpegTools();

  let probe;
  let byteScan;
  try {
    [probe, byteScan] = await Promise.all([
      probeFilmOnce(fileAbs, { includeFirstFrame: true }),
      scanFileForToolNames(fileAbs),
    ]);
  } catch (err) {
    const fileBytes = statSync(fileAbs).size;
    return withChecked(
      {
        violations: [
          {
            code: 'DECODE_ERROR',
            id: 'probe',
            message: `Could not read media container: ${err?.message || err}`,
            measured: 1,
            required: 0,
          },
        ],
        warnings: [],
        metrics: { bytes: fileBytes, frames: 0, steps: 0, decodeErrors: 1 },
      },
      { frames: 0, steps: 0, bytes: fileBytes },
      { name: 'auditFilm' },
    );
  }

  const violations = [];
  const warnings = [];
  const metrics = {
    width: probe.width,
    height: probe.height,
    fps: probe.fps,
    frames: 0,
    steps: 0,
    bytes: byteScan.bytes,
    decodeErrors: 0,
    colourIssues: [],
    toolHits: [],
    minMean: null,
    meanGrey: null,
    darkStretches: [],
    blackStretches: [],
    stillStretches: [],
    repeatedFrames: [],
    longestStillSteps: 0,
    longestStillSeconds: 0,
    maxStepMean: 0,
    ordinaryStepMean: 0,
    joinMeanDiff: null,
    ordinaryChromaStepMean: 0,
    joinChromaDiff: null,
    joinLocalExcess: 0,
    audioCodec: probe.audioCodec,
    audioSeconds: Number.isFinite(probe.audioSeconds) ? probe.audioSeconds : null,
    videoSeconds: Number.isFinite(probe.videoSeconds) ? probe.videoSeconds : null,
    soundDiffSeconds: null,
    lufs: null,
    peak: null,
  };

  // 1. Stream video as yuv420p at up to `longSide` px on the longer side (decoding
  //    audio to null in the same ffmpeg pass to catch audio decode errors too).
  let decodedFrames = 0;
  const frameMeans = [];
  const yStepMeans = [];
  const uvStepMeans = [];
  const stepChangedPx = [];
  const stillStretches = [];
  let longestStillSteps = 0;
  let maxStepMean = 0;
  let joinMeanDiff = null;
  let joinChromaDiff = null;
  let joinLocalExcess = 0;
  let joinSpikeLastY = Infinity;
  let joinSpikeFirstY = Infinity;
  let joinSpikeLastUV = Infinity;
  let joinSpikeFirstUV = Infinity;
  let decodeStderr = '';
  let decodeExitCode = 0;

  const isFullRange = probe.colorRange === 'pc';
  const yLut = isFullRange ? IDENTITY_LUT : Y_TV_TO_FULL;
  const uvLut = isFullRange ? IDENTITY_LUT : UV_TV_TO_FULL;

  if (probe.video && probe.width > 0 && probe.height > 0) {
    const maxSide = Math.max(probe.width, probe.height);
    const scale = maxSide > lim.longSide ? lim.longSide / maxSide : 1;
    let gw = Math.max(2, Math.round(probe.width * scale));
    let gh = Math.max(2, Math.round(probe.height * scale));
    if (gw & 1) gw = Math.max(2, gw - 1);
    if (gh & 1) gh = Math.max(2, gh - 1);
    const regions = staticRegions.map(r => trackedRegion(r, gw, gh));
    metrics.staticRegions = regions.map(r => r.stats);
    metrics.seconds = [];
    const cw = gw >> 1;
    const ch = gh >> 1;
    const yBytes = gw * gh;
    const uvBytes = cw * ch;
    const frameBytes = yBytes + 2 * uvBytes;

    const vfArgs =
      gw === probe.width && gh === probe.height
        ? ['-pix_fmt', 'yuv420p']
        : ['-vf', `scale=${gw}:${gh}:flags=area`, '-pix_fmt', 'yuv420p'];

    const ffArgs = [
      '-v',
      'error',
      '-i',
      fileAbs,
      '-map',
      '0:v:0',
      ...vfArgs,
      '-f',
      'rawvideo',
      'pipe:1',
    ];
    if (probe.audio) {
      ffArgs.push('-map', '0:a:0', '-f', 'null', '-');
    }

    const proc = spawn('ffmpeg', ffArgs, { stdio: ['ignore', 'pipe', 'pipe'] });
    const reader = createFrameStreamReader(proc, frameBytes);

    // Fixed ring of 6 working buffers (~3.5 MB max at 540x720) — never accumulates frames.
    const firstBuf = new Uint8Array(frameBytes);
    const secondBuf = new Uint8Array(frameBytes);
    const stillAnchorBuf = new Uint8Array(frameBytes);
    let prev2Buf = new Uint8Array(frameBytes);
    let prevBuf = new Uint8Array(frameBytes);
    let currBuf = new Uint8Array(frameBytes);

    const effectiveFpsForStill =
      Number.isFinite(probe.fps) && probe.fps > 0
        ? probe.fps
        : Number.isFinite(fps) && fps > 0
          ? fps
          : 60;
    const stillMaxChangedY = yBytes * lim.stillPixelFraction;
    const stillMaxChangedUV = uvBytes * lim.stillPixelFraction;
    const stillDiff = lim.stillPixelDiff;

    let stillRunStart = -1;
    let stillRunLen = 0;
    let leadingStillOpen = true;
    let leadingStillSteps = 0;

    try {
      while (await reader.nextFrame(currBuf)) {
        let sum = 0;
        for (let i = 0; i < yBytes; i++) sum += yLut[currBuf[i]];
        frameMeans.push(sum / yBytes);
        for (const region of regions) region.sample(currBuf, prevBuf, yLut, decodedFrames);
        const second = Math.floor(decodedFrames / effectiveFpsForStill);
        const segment = metrics.seconds[second] ??= { second, first: decodedFrames, frames: 0, maxStep: 0, peakFrame: decodedFrames };
        segment.frames++;

        if (decodedFrames === 0) {
          firstBuf.set(currBuf);
          stillAnchorBuf.set(currBuf);
        } else {
          if (decodedFrames === 1) secondBuf.set(currBuf);

          let yDiffSum = 0;
          let changedPrevY = 0;
          let changedAnchorY = 0;
          for (let i = 0; i < yBytes; i++) {
            const cVal = yLut[currBuf[i]];
            const pVal = yLut[prevBuf[i]];
            const aVal = yLut[stillAnchorBuf[i]];
            const dp = cVal - pVal;
            const adp = dp < 0 ? -dp : dp;
            yDiffSum += adp;
            if (adp > stillDiff) changedPrevY++;
            const da = cVal - aVal;
            const ada = da < 0 ? -da : da;
            if (ada > stillDiff) changedAnchorY++;
          }

          let uDiffSum = 0;
          let vDiffSum = 0;
          let changedPrevUV = 0;
          let changedAnchorUV = 0;
          const vOff = yBytes + uvBytes;
          for (let i = 0; i < uvBytes; i++) {
            const cu = uvLut[currBuf[yBytes + i]];
            const pu = uvLut[prevBuf[yBytes + i]];
            const au = uvLut[stillAnchorBuf[yBytes + i]];
            const dpu = cu - pu;
            const adpu = dpu < 0 ? -dpu : dpu;
            uDiffSum += adpu;
            if (adpu > stillDiff) changedPrevUV++;
            const dau = cu - au;
            if ((dau < 0 ? -dau : dau) > stillDiff) changedAnchorUV++;

            const cv = uvLut[currBuf[vOff + i]];
            const pv = uvLut[prevBuf[vOff + i]];
            const av = uvLut[stillAnchorBuf[vOff + i]];
            const dpv = cv - pv;
            const adpv = dpv < 0 ? -dpv : dpv;
            vDiffSum += adpv;
            if (adpv > stillDiff) changedPrevUV++;
            const dav = cv - av;
            if ((dav < 0 ? -dav : dav) > stillDiff) changedAnchorUV++;
          }

          const stepMean = yDiffSum / yBytes;
          const chromaStepMean = Math.max(uDiffSum, vDiffSum) / uvBytes;
          if (stepMean > segment.maxStep) Object.assign(segment, { maxStep: stepMean, peakFrame: decodedFrames });
          yStepMeans.push(stepMean);
          uvStepMeans.push(chromaStepMean);
          stepChangedPx.push(changedPrevY + changedPrevUV);
          if (stepMean > maxStepMean) maxStepMean = stepMean;

          // Step is still only if neither consecutive step nor cumulative drift from the
          // anchor frame exceeded `stillPixelDiff` on more than `stillPixelFraction` pixels.
          const stepStill =
            changedPrevY <= stillMaxChangedY &&
            changedAnchorY <= stillMaxChangedY &&
            changedPrevUV <= stillMaxChangedUV * 2 &&
            changedAnchorUV <= stillMaxChangedUV * 2;

          if (stepStill) {
            if (stillRunStart < 0) stillRunStart = decodedFrames - 1;
            stillRunLen++;
            if (leadingStillOpen) leadingStillSteps++;
            if (stillRunLen > longestStillSteps) longestStillSteps = stillRunLen;
          } else {
            leadingStillOpen = false;
            if (stillRunLen > 0) {
              const secs = stillRunLen / effectiveFpsForStill;
              if (secs >= lim.stillSeconds - 1e-9) {
                stillStretches.push({
                  from: stillRunStart,
                  until: decodedFrames,
                  steps: stillRunLen,
                  seconds: secs,
                });
              }
              stillRunStart = -1;
              stillRunLen = 0;
            }
            stillAnchorBuf.set(currBuf);
          }
        }

        // Rotate buffers: prev2 <- prev <- curr <- recycled prev2
        const recycled = prev2Buf;
        prev2Buf = prevBuf;
        prevBuf = currBuf;
        currBuf = recycled;
        decodedFrames++;
      }

      const trailingStillStart = stillRunStart;
      const trailingStillSteps = stillRunLen;
      if (trailingStillSteps > 0) {
        const secs = trailingStillSteps / effectiveFpsForStill;
        if (secs >= lim.stillSeconds - 1e-9) {
          stillStretches.push({
            from: trailingStillStart,
            until: decodedFrames,
            steps: trailingStillSteps,
            seconds: secs,
          });
        }
      }

      if (decodedFrames >= 2) {
        let jYSum = 0;
        let jChangedY = 0;
        let jAnchorChangedY = 0;
        for (let i = 0; i < yBytes; i++) {
          const vLast = yLut[prevBuf[i]];
          const vFirst = yLut[firstBuf[i]];
          const vAnchor = yLut[stillAnchorBuf[i]];
          const d = vLast - vFirst;
          const ad = d < 0 ? -d : d;
          jYSum += ad;
          if (ad > stillDiff) jChangedY++;
          const da = vFirst - vAnchor;
          if ((da < 0 ? -da : da) > stillDiff) jAnchorChangedY++;
        }
        let jUSum = 0;
        let jVSum = 0;
        let jChangedUV = 0;
        const vOff = yBytes + uvBytes;
        for (let i = 0; i < uvBytes; i++) {
          const du = uvLut[prevBuf[yBytes + i]] - uvLut[firstBuf[yBytes + i]];
          const adu = du < 0 ? -du : du;
          jUSum += adu;
          if (adu > stillDiff) jChangedUV++;
          const dv = uvLut[prevBuf[vOff + i]] - uvLut[firstBuf[vOff + i]];
          const adv = dv < 0 ? -dv : dv;
          jVSum += adv;
          if (adv > stillDiff) jChangedUV++;
        }
        joinMeanDiff = jYSum / yBytes;
        joinChromaDiff = Math.max(jUSum, jVSum) / uvBytes;

        // Loop wrap-around: merge trailing + join + leading still stretches into ONE stretch.
        if (loop && leadingStillSteps < decodedFrames - 1) {
          const joinStill =
            jChangedY <= stillMaxChangedY &&
            jAnchorChangedY <= stillMaxChangedY &&
            jChangedUV <= stillMaxChangedUV * 2;
          if (joinStill && (trailingStillSteps > 0 || leadingStillSteps > 0)) {
            const combinedSteps = trailingStillSteps + 1 + leadingStillSteps;
            if (combinedSteps > longestStillSteps) longestStillSteps = combinedSteps;
            const combinedSecs = combinedSteps / effectiveFpsForStill;
            if (combinedSecs >= lim.stillSeconds - 1e-9) {
              // Remove separate leading/trailing slices that belong to this wrapped run.
              for (let k = stillStretches.length - 1; k >= 0; k--) {
                const st = stillStretches[k];
                if (st.from === 0 || st.until === decodedFrames) stillStretches.splice(k, 1);
              }
              stillStretches.push({
                from: trailingStillSteps > 0 ? trailingStillStart : decodedFrames - 1,
                until: leadingStillSteps + 1,
                wrapped: true,
                steps: combinedSteps,
                seconds: combinedSecs,
              });
            }
          }
        }

        if (loop && decodedFrames >= 4) {
          const local = measureLocalSeamJump(
            prev2Buf,
            prevBuf,
            firstBuf,
            secondBuf,
            gw,
            gh,
            yLut,
            uvLut,
            lim,
          );
          joinLocalExcess = local.worstExcess;

          // Second-difference spike magnitude at seam vertices (N-1) and (0):
          // smooth motion through the seam has |2*f(i) - f(i-1) - f(i+1)|/2 ~ 0,
          // whereas an altered first or last frame reverses sign and gives ~ J.
          let spLastY = 0;
          let spFirstY = 0;
          for (let i = 0; i < yBytes; i++) {
            const vN2 = yLut[prev2Buf[i]];
            const vN1 = yLut[prevBuf[i]];
            const v0 = yLut[firstBuf[i]];
            const v1 = yLut[secondBuf[i]];
            const a = 2 * vN1 - vN2 - v0;
            const b = 2 * v0 - vN1 - v1;
            spLastY += a < 0 ? -a : a;
            spFirstY += b < 0 ? -b : b;
          }
          joinSpikeLastY = spLastY / (2 * yBytes);
          joinSpikeFirstY = spFirstY / (2 * yBytes);

          let spLastU = 0;
          let spLastV = 0;
          let spFirstU = 0;
          let spFirstV = 0;
          for (let i = 0; i < uvBytes; i++) {
            const uN2 = uvLut[prev2Buf[yBytes + i]];
            const uN1 = uvLut[prevBuf[yBytes + i]];
            const u0 = uvLut[firstBuf[yBytes + i]];
            const u1 = uvLut[secondBuf[yBytes + i]];
            const au = 2 * uN1 - uN2 - u0;
            const bu = 2 * u0 - uN1 - u1;
            spLastU += au < 0 ? -au : au;
            spFirstU += bu < 0 ? -bu : bu;

            const vN2 = uvLut[prev2Buf[vOff + i]];
            const vN1 = uvLut[prevBuf[vOff + i]];
            const v0 = uvLut[firstBuf[vOff + i]];
            const v1 = uvLut[secondBuf[vOff + i]];
            const av = 2 * vN1 - vN2 - v0;
            const bv = 2 * v0 - vN1 - v1;
            spLastV += av < 0 ? -av : av;
            spFirstV += bv < 0 ? -bv : bv;
          }
          joinSpikeLastUV = Math.max(spLastU, spLastV) / (2 * uvBytes);
          joinSpikeFirstUV = Math.max(spFirstU, spFirstV) / (2 * uvBytes);
        }
      }
    } finally {
      const done = await reader.finish();
      decodeStderr = done.stderr;
      decodeExitCode = done.exitCode ?? (done.error ? 1 : 0);
    }
    for (const { stats, maxStep, maxMean } of regions) {
      if (stats.maxStep > maxStep) violations.push({ code: 'STATIC_REGION_CHANGED', id: stats.id,
        frame: stats.stepFrame, measured: stats.maxStep, required: maxStep, message: 'Change in a locked region' });
      if (stats.maxMean > maxMean) violations.push({ code: 'BORDER_LEVEL', id: stats.id,
        frame: stats.meanFrame, measured: stats.maxMean, required: maxMean, message: 'Region brighter than specified' });
    }
  }

  const effectiveFps =
    Number.isFinite(probe.fps) && probe.fps > 0
      ? probe.fps
      : Number.isFinite(fps) && fps > 0
        ? fps
        : NaN;

  const ordinaryY = ordinaryStepOf(yStepMeans);
  const ordinaryUV = ordinaryStepOf(uvStepMeans);

  metrics.frames = decodedFrames;
  metrics.steps = Math.max(0, decodedFrames - 1);
  metrics.longestStillSteps = longestStillSteps;
  metrics.longestStillSeconds =
    Number.isFinite(effectiveFps) && effectiveFps > 0 ? longestStillSteps / effectiveFps : 0;
  metrics.stillStretches = stillStretches;
  metrics.maxStepMean = maxStepMean;
  metrics.ordinaryStepMean = ordinaryY;
  metrics.joinMeanDiff = joinMeanDiff;
  metrics.ordinaryChromaStepMean = ordinaryUV;
  metrics.joinChromaDiff = joinChromaDiff;
  metrics.joinLocalExcess = joinLocalExcess;

  if (frameMeans.length > 0) {
    let minM = Infinity;
    let sumM = 0;
    for (let i = 0; i < frameMeans.length; i++) {
      if (frameMeans[i] < minM) minM = frameMeans[i];
      sumM += frameMeans[i];
    }
    metrics.minMean = minM;
    metrics.meanGrey = sumM / frameMeans.length;
  }

  // 2. WRONG_SHAPE
  if (!probe.video) {
    violations.push({
      code: 'WRONG_SHAPE',
      id: 'video_stream',
      message: 'No video stream found in file',
      measured: 0,
      required: 1,
    });
  } else {
    if (width != null && probe.width !== width) {
      violations.push({
        code: 'WRONG_SHAPE',
        id: 'width',
        message: `Width ${probe.width} does not match expected ${width}`,
        measured: probe.width,
        required: width,
      });
    }
    if (height != null && probe.height !== height) {
      violations.push({
        code: 'WRONG_SHAPE',
        id: 'height',
        message: `Height ${probe.height} does not match expected ${height}`,
        measured: probe.height,
        required: height,
      });
    }
    if (fps != null && (!Number.isFinite(probe.fps) || Math.abs(probe.fps - fps) > lim.fpsTolerance)) {
      violations.push({
        code: 'WRONG_SHAPE',
        id: 'fps',
        message: `Frame rate ${probe.fps} does not match expected ${fps}`,
        measured: probe.fps,
        required: fps,
      });
    }
    if (frames != null && decodedFrames !== frames) {
      violations.push({
        code: 'WRONG_SHAPE',
        id: 'frames',
        message: `Frame count ${decodedFrames} does not match expected ${frames}`,
        measured: decodedFrames,
        required: frames,
      });
    }
  }

  // 3. DECODE_ERROR
  if (decodeStderr.length > 0 || decodeExitCode !== 0) {
    const lines = decodeStderr ? decodeStderr.split(/\r?\n/).filter(Boolean) : [];
    metrics.decodeErrors = Math.max(1, lines.length);
    violations.push({
      code: 'DECODE_ERROR',
      id: 'decode',
      message: `ffmpeg reported decode errors (exit ${decodeExitCode}): ${(lines[0] || 'decode failed').slice(0, 200)}`,
      measured: metrics.decodeErrors,
      required: 0,
    });
  }

  // 4. COLOUR_TAGS
  if (probe.video) {
    const colourIssues = checkColourTags(probe.video, probe.firstFrame);
    metrics.colourIssues = colourIssues;
    if (colourIssues.length > 0) {
      violations.push({
        code: 'COLOUR_TAGS',
        id: 'colour_tags',
        message: `BT.709 limited-range tags incomplete: ${colourIssues.join(', ')}`,
        measured: colourIssues.length,
        required: 0,
      });
    }
  }

  // 5. NAMES_A_TOOL
  const badTags = inspectMetadataTags(probe);
  const toolHits = [...byteScan.hits, ...badTags];
  metrics.toolHits = toolHits;
  if (toolHits.length > 0) {
    violations.push({
      code: 'NAMES_A_TOOL',
      id: 'tool_names',
      message: `Disallowed tool text or metadata tags found: ${toolHits.slice(0, 6).join(', ')}`,
      measured: toolHits.length,
      required: 0,
    });
  }

  // 6. DARK_FRAME and BLACK
  const { blackStretches, darkStretches } = findDarkAndBlackStretches(frameMeans, effectiveFps, loop, lim);
  metrics.blackStretches = blackStretches;
  metrics.darkStretches = darkStretches;

  for (const s of darkStretches) {
    violations.push({
      code: 'DARK_FRAME',
      id: 'dark_frame',
      frame: s.from,
      message: `Abrupt dark flash at frames ${s.from}..${s.until - 1} (${s.seconds.toFixed(3)} s): mean ${s.minMean.toFixed(2)} < ${(lim.darkRatio * s.refMedian).toFixed(2)}`,
      measured: s.minMean,
      required: lim.darkRatio * s.refMedian,
    });
  }

  for (const s of blackStretches) {
    violations.push({
      code: 'BLACK',
      id: 'black',
      frame: s.from,
      message: `Black stretch at frames ${s.from}..${s.until - 1} (${s.seconds.toFixed(2)} s, min mean ${s.minMean.toFixed(2)} < ${lim.blackMean})`,
      measured: s.seconds,
      required: lim.blackMinSeconds,
    });
  }

  // 7. STANDS_STILL and REPEATED_FRAME warning
  for (const s of stillStretches) {
    const spanText = s.wrapped
      ? `frames ${s.from}..${decodedFrames - 1} + 0..${s.until - 1} across loop join`
      : `frames ${s.from}..${s.until - 1}`;
    violations.push({
      code: 'STANDS_STILL',
      id: 'stands_still',
      frame: s.from,
      message: `Picture stands still for ${s.seconds.toFixed(2)} s (${spanText}, limit ${lim.stillSeconds} s)`,
      measured: s.seconds,
      required: lim.stillSeconds,
    });
  }

  // Single repeated frames inside active movement -> warning only
  const stepCount = yStepMeans.length;
  for (let s = 0; s < stepCount; s++) {
    if (yStepMeans[s] > lim.repeatMaxMean || uvStepMeans[s] > lim.repeatMaxMean) continue;
    const prevS = s > 0 ? yStepMeans[s - 1] : loop ? joinMeanDiff : null;
    const nextS = s + 1 < stepCount ? yStepMeans[s + 1] : loop ? joinMeanDiff : null;
    const isolated =
      prevS !== null && nextS !== null
        ? prevS >= lim.repeatNeighborMinMean && nextS >= lim.repeatNeighborMinMean
        : (prevS !== null && prevS >= lim.repeatNeighborMinMean) ||
          (nextS !== null && nextS >= lim.repeatNeighborMinMean);
    if (isolated) {
      metrics.repeatedFrames.push(s + 1);
      warnings.push({
        code: 'REPEATED_FRAME',
        id: 'repeated_frame',
        frame: s + 1,
        message: `Single repeated frame at frame ${s + 1} inside active movement (step mean ${yStepMeans[s].toFixed(3)})`,
        measured: yStepMeans[s],
      });
    }
  }

  // 8. JOIN_JUMPS (only when loop === true):
  //    Compare join against BOTH immediate neighbor steps AND ordinary steps (luma + chroma),
  //    guard against snap-back on the seam-adjacent steps (N-2->N-1 and 0->1), and check 8x8
  //    local blocks across the 4 seam frames so small (12x12) boxes far above noise are caught.
  if (loop && joinMeanDiff !== null && yStepMeans.length >= 2) {
    const sFirst = yStepMeans[0];
    const sLast = yStepMeans[yStepMeans.length - 1];
    const smoothFromLastY = joinMeanDiff <= lim.joinRatio * sLast + lim.joinPad && joinSpikeLastY <= 0.5 * joinMeanDiff + lim.joinPad;
    const smoothIntoFirstY = joinMeanDiff <= lim.joinRatio * sFirst + lim.joinPad && joinSpikeFirstY <= 0.5 * joinMeanDiff + lim.joinPad;
    const joinAllowedY = lim.joinRatio * ordinaryY + lim.joinPad;
    const joinFailsY = joinMeanDiff > joinAllowedY && !smoothFromLastY && !smoothIntoFirstY;

    const cFirst = uvStepMeans[0];
    const cLast = uvStepMeans[uvStepMeans.length - 1];
    const smoothFromLastUV = joinChromaDiff <= lim.joinRatio * cLast + lim.joinPad && joinSpikeLastUV <= 0.5 * joinChromaDiff + lim.joinPad;
    const smoothIntoFirstUV = joinChromaDiff <= lim.joinRatio * cFirst + lim.joinPad && joinSpikeFirstUV <= 0.5 * joinChromaDiff + lim.joinPad;
    const joinAllowedUV = lim.joinRatio * ordinaryUV + lim.joinPad;
    const joinFailsUV = joinChromaDiff > joinAllowedUV && !smoothFromLastUV && !smoothIntoFirstUV;

    let snapBackReason = null;
    if (yStepMeans.length >= 3) {
      const sPrevLast = yStepMeans[yStepMeans.length - 2];
      const sSecond = yStepMeans[1];
      const lastLimitY = lim.joinRatio * Math.max(sPrevLast, joinMeanDiff, ordinaryY) + lim.joinPad;
      const firstLimitY = lim.joinRatio * Math.max(joinMeanDiff, sSecond, ordinaryY) + lim.joinPad;
      if (sLast > lastLimitY) {
        snapBackReason = `Last step (${decodedFrames - 2}->${decodedFrames - 1}) jumps by ${sLast.toFixed(4)} vs limit ${lastLimitY.toFixed(4)}`;
      } else if (sFirst > firstLimitY) {
        snapBackReason = `First step (0->1) jumps by ${sFirst.toFixed(4)} vs limit ${firstLimitY.toFixed(4)}`;
      }

      if (!snapBackReason) {
        const cPrevLast = uvStepMeans[uvStepMeans.length - 2];
        const cSecond = uvStepMeans[1];
        const lastLimitUV = lim.joinRatio * Math.max(cPrevLast, joinChromaDiff, ordinaryUV) + lim.joinPad;
        const firstLimitUV = lim.joinRatio * Math.max(joinChromaDiff, cSecond, ordinaryUV) + lim.joinPad;
        if (cLast > lastLimitUV) {
          snapBackReason = `Last step chroma jumps by ${cLast.toFixed(4)} vs limit ${lastLimitUV.toFixed(4)}`;
        } else if (cFirst > firstLimitUV) {
          snapBackReason = `First step chroma jumps by ${cFirst.toFixed(4)} vs limit ${firstLimitUV.toFixed(4)}`;
        }
      }
    }

    if (joinFailsY) {
      violations.push({
        code: 'JOIN_JUMPS',
        id: 'loop_join',
        frame: decodedFrames - 1,
        message: `Loop join mean diff ${joinMeanDiff.toFixed(4)} exceeds limit ${joinAllowedY.toFixed(4)}`,
        measured: joinMeanDiff,
        required: joinAllowedY,
      });
    } else if (joinFailsUV) {
      violations.push({
        code: 'JOIN_JUMPS',
        id: 'loop_join_chroma',
        frame: decodedFrames - 1,
        message: `Loop join chroma diff ${joinChromaDiff.toFixed(4)} exceeds limit ${joinAllowedUV.toFixed(4)}`,
        measured: joinChromaDiff,
        required: joinAllowedUV,
      });
    } else if (snapBackReason) {
      violations.push({
        code: 'JOIN_JUMPS',
        id: 'loop_join_seam_step',
        frame: decodedFrames - 1,
        message: snapBackReason,
        measured: Math.max(sLast, sFirst, cLast, cFirst),
        required: joinAllowedY,
      });
    } else if (joinLocalExcess > lim.joinLocalDiff) {
      violations.push({
        code: 'JOIN_JUMPS',
        id: 'loop_join_local',
        frame: decodedFrames - 1,
        message: `Local ${lim.joinLocalBlock}x${lim.joinLocalBlock} block jump at loop join (${joinLocalExcess.toFixed(2)} > ${lim.joinLocalDiff})`,
        measured: joinLocalExcess,
        required: lim.joinLocalDiff,
      });
    }
  }

  // 9. SOUND_SHAPE and SOUND_LEVEL
  const soundAsked = Boolean(sound);
  const videoSecs =
    decodedFrames > 0 && Number.isFinite(effectiveFps) && effectiveFps > 0
      ? decodedFrames / effectiveFps
      : probe.videoSeconds;
  metrics.videoSeconds = Number.isFinite(videoSecs) ? videoSecs : null;

  if (soundAsked && !probe.audio) {
    violations.push({
      code: 'SOUND_SHAPE',
      id: 'sound_missing',
      message: 'Sound was requested but no audio stream is present',
      measured: 0,
      required: 1,
    });
  } else if (probe.audio) {
    if (probe.audioCodec !== 'aac') {
      violations.push({
        code: 'SOUND_SHAPE',
        id: 'sound_codec',
        message: `Audio codec "${probe.audioCodec || 'unknown'}" is not AAC`,
        measured: probe.audioCodec || 'unknown',
        required: 'aac',
      });
    }
    const sampleRate =
      Number.isFinite(probe.audioSampleRate) && probe.audioSampleRate > 0
        ? probe.audioSampleRate
        : 48000;
    const maxDiffSec = lim.soundSampleDiff / sampleRate;
    const diffSec =
      Number.isFinite(probe.audioSeconds) && Number.isFinite(videoSecs)
        ? Math.abs(probe.audioSeconds - videoSecs)
        : NaN;
    metrics.soundDiffSeconds = Number.isFinite(diffSec) ? diffSec : null;
    if (!Number.isFinite(diffSec) || diffSec > maxDiffSec + 1e-6) {
      violations.push({
        code: 'SOUND_SHAPE',
        id: 'sound_length',
        message: `Sound length ${Number.isFinite(probe.audioSeconds) ? probe.audioSeconds.toFixed(6) : 'unknown'} s differs from picture ${Number.isFinite(videoSecs) ? videoSecs.toFixed(6) : 'unknown'} s by ${Number.isFinite(diffSec) ? (diffSec * 1000).toFixed(2) : 'unknown'} ms (limit ${(maxDiffSec * 1000).toFixed(2)} ms / ${lim.soundSampleDiff} samples)`,
        measured: diffSec,
        required: maxDiffSec,
      });
    }

    const wantLufs = sound && typeof sound === 'object' && sound.lufs != null;
    const wantPeak = sound && typeof sound === 'object' && sound.peak != null;
    if (wantLufs || wantPeak) {
      const { lufs, peak } = await measureAudioLoudness(fileAbs);
      metrics.lufs = lufs;
      metrics.peak = peak;
      if (wantLufs) {
        if (!Array.isArray(sound.lufs) || sound.lufs.length !== 2) {
          throw new TypeError('auditFilm: sound.lufs must be a [low, high] pair');
        }
        const [low, high] = sound.lufs;
        if (!Number.isFinite(lufs) || lufs < low || lufs > high) {
          violations.push({
            code: 'SOUND_LEVEL',
            id: 'sound_lufs',
            message: `Integrated loudness ${lufs} LUFS is outside [${low}, ${high}] LUFS`,
            measured: lufs,
            required: [low, high],
          });
        }
      }
      if (wantPeak) {
        const peakLimit = Number(sound.peak);
        if (peak === -Infinity) {
          violations.push({
            code: 'SOUND_LEVEL',
            id: 'sound_silent',
            message: `Audio track is digital silence (true peak -Infinity dBFS; no signal to verify against ${peakLimit} dBFS peak limit)`,
            measured: peak,
            required: peakLimit,
          });
        } else if (!Number.isFinite(peak)) {
          violations.push({
            code: 'SOUND_LEVEL',
            id: 'sound_peak',
            message: 'Could not measure audio true peak from ebur128 output',
            measured: peak,
            required: peakLimit,
          });
        } else if (peak > peakLimit) {
          violations.push({
            code: 'SOUND_LEVEL',
            id: 'sound_peak',
            message: `True peak ${peak} dBFS exceeds limit ${peakLimit} dBFS`,
            measured: peak,
            required: peakLimit,
          });
        }
      }
    }
  }

  const checkedCounts = {
    frames: decodedFrames,
    steps: Math.max(0, decodedFrames - 1),
    bytes: byteScan.bytes,
  };
  if (soundAsked || probe.audio) {
    checkedCounts.soundSeconds =
      probe.audio && Number.isFinite(probe.audioSeconds) && probe.audioSeconds > 0
        ? probe.audioSeconds
        : 0;
  }

  return withChecked({ violations, warnings, metrics }, checkedCounts, { name: 'auditFilm' });
}

// ---------------------------------------------------------------------------
// Public API: diffFilms
// ---------------------------------------------------------------------------

/**
 * Compares two films frame by frame across luma and chroma planes.
 *
 * `from` and `until` (`until` exclusive) are frame numbers of `a`; `b` starts
 * at `from - offset`. Default `scale: 0.5, threshold: 12` compares half-size
 * Y/U/V planes (attenuating isolated 1-pixel features ~4x, so a single pixel
 * under ~49/255 is unseen); pass `{ scale: 1, threshold: 0 }` to find a 1-pixel,
 * 1-step luma or chroma difference on lossless video.
 *
 * Throws on mismatched size/rate or unequal decoded frame counts (unless an
 * offset or explicit range is asked for).
 */
export async function diffFilms(
  a,
  b,
  { from = 0, until = null, offset = 0, threshold = 12, scale = 0.5, map = null } = {},
) {
  if (!a || typeof a !== 'string') throw new TypeError('diffFilms requires first video path');
  if (!b || typeof b !== 'string') throw new TypeError('diffFilms requires second video path');
  if (!Number.isInteger(from) || from < 0) {
    throw new RangeError(`diffFilms: from must be a non-negative integer (got ${from})`);
  }
  if (until != null && (!Number.isInteger(until) || until <= from)) {
    throw new RangeError(`diffFilms: until must be an integer > from (got ${until}, from ${from})`);
  }
  if (!Number.isInteger(offset)) {
    throw new RangeError(`diffFilms: offset must be an integer (got ${offset})`);
  }
  if (typeof threshold !== 'number' || !Number.isFinite(threshold) || threshold < 0 || threshold > 255) {
    throw new RangeError(`diffFilms: threshold must be in [0, 255] (got ${threshold})`);
  }
  if (typeof scale !== 'number' || !Number.isFinite(scale) || scale <= 0 || scale > 1) {
    throw new RangeError(`diffFilms: scale must be in (0, 1] (got ${scale})`);
  }
  if (map != null && typeof map !== 'string') {
    throw new TypeError('diffFilms: map must be a file path string or null');
  }

  const aAbs = resolve(a);
  const bAbs = resolve(b);
  if (!existsSync(aAbs)) throw new Error(`diffFilms: file not found: ${aAbs}`);
  if (!existsSync(bAbs)) throw new Error(`diffFilms: file not found: ${bAbs}`);

  const bStart = from - offset;
  if (bStart < 0) {
    throw new RangeError(`diffFilms: b start frame (from - offset = ${bStart}) cannot be negative`);
  }

  await assertFfmpegTools();

  const [pa, pb] = await Promise.all([
    probeFilmOnce(aAbs, { includeFirstFrame: false }),
    probeFilmOnce(bAbs, { includeFirstFrame: false }),
  ]);

  if (!pa.video || !(pa.width > 0) || !(pa.height > 0)) {
    throw new Error(`diffFilms: no valid video stream in ${aAbs}`);
  }
  if (!pb.video || !(pb.width > 0) || !(pb.height > 0)) {
    throw new Error(`diffFilms: no valid video stream in ${bAbs}`);
  }
  if (pa.width !== pb.width || pa.height !== pb.height) {
    throw new Error(
      `diffFilms: video sizes differ (${pa.width}x${pa.height} vs ${pb.width}x${pb.height})`,
    );
  }
  if (!Number.isFinite(pa.fps) || !Number.isFinite(pb.fps) || Math.abs(pa.fps - pb.fps) > FILM_LIMITS.fpsTolerance) {
    throw new Error(`diffFilms: frame rates differ (${pa.fps} fps vs ${pb.fps} fps)`);
  }

  // When `until == null && offset === 0`, compare all decoded frames in lockstep to EOF
  // and refuse unequal decoded lengths even if one container (e.g. MKV) omits `nb_frames`.
  const compareToEof = until == null && offset === 0;
  let expectedFrames = null;

  if (compareToEof) {
    if (Number.isFinite(pa.nbFrames) && Number.isFinite(pb.nbFrames) && pa.nbFrames !== pb.nbFrames) {
      throw new Error(
        `diffFilms: frame counts differ (${pa.nbFrames} frames vs ${pb.nbFrames} frames)`,
      );
    }
    if (Number.isFinite(pa.nbFrames) && from >= pa.nbFrames) {
      throw new Error(`diffFilms: start frame ${from} is at or beyond first film length ${pa.nbFrames}`);
    }
    if (Number.isFinite(pb.nbFrames) && from >= pb.nbFrames) {
      throw new Error(`diffFilms: start frame ${from} is at or beyond second film length ${pb.nbFrames}`);
    }
  } else {
    const aUntil = until != null ? until : Number.isFinite(pb.nbFrames) ? offset + pb.nbFrames : pa.nbFrames;
    if (!Number.isInteger(aUntil) || aUntil <= from) {
      throw new Error(`diffFilms: cannot determine positive frame range (from ${from}, until ${aUntil})`);
    }
    expectedFrames = aUntil - from;
    if (Number.isFinite(pa.nbFrames) && aUntil > pa.nbFrames) {
      throw new Error(
        `diffFilms: first film has only ${pa.nbFrames} frames (need ${aUntil} for range ${from}..${aUntil})`,
      );
    }
    if (Number.isFinite(pb.nbFrames) && bStart + expectedFrames > pb.nbFrames) {
      throw new Error(
        `diffFilms: second film has only ${pb.nbFrames} frames (need ${bStart + expectedFrames} from frame ${bStart})`,
      );
    }
  }

  const width = pa.width;
  const height = pa.height;
  const fps = pa.fps;
  const fullSize = Math.abs(scale - 1) < 1e-9;
  const useYuv444 = fullSize && Boolean(pa.pixFmt && !pa.pixFmt.includes('420'));
  const pixFmt = useYuv444 ? 'yuv444p' : 'yuv420p';

  let hw = fullSize ? width : Math.max(2, Math.floor(width * scale));
  let hh = fullSize ? height : Math.max(2, Math.floor(height * scale));
  if (!useYuv444) {
    if (hw & 1) hw = Math.max(2, hw - 1);
    if (hh & 1) hh = Math.max(2, hh - 1);
  }
  const cw = useYuv444 ? hw : hw >> 1;
  const ch = useYuv444 ? hh : hh >> 1;
  const chromaScale = useYuv444 ? 1 : 2;
  const scaleX = width / hw;
  const scaleY = height / hh;
  const yBytes = hw * hh;
  const uvBytes = cw * ch;
  const frameBytes = yBytes + 2 * uvBytes;

  const isFullRangeA = pa.colorRange === 'pc';
  const isFullRangeB = pb.colorRange === 'pc';
  const yLutA = isFullRangeA ? IDENTITY_LUT : Y_TV_TO_FULL;
  const yLutB = isFullRangeB ? IDENTITY_LUT : Y_TV_TO_FULL;
  const uvLutA = isFullRangeA ? IDENTITY_LUT : UV_TV_TO_FULL;
  const uvLutB = isFullRangeB ? IDENTITY_LUT : UV_TV_TO_FULL;
  const sameLuts = isFullRangeA === isFullRangeB;

  const buildArgs = (filePath, startFrame) => {
    const args = ['-v', 'error'];
    if (startFrame > 0) {
      // Seek 0.05 frames before exact PTS so floating-point rounding never skips startFrame.
      args.push('-ss', Math.max(0, (startFrame - 0.05) / fps).toFixed(6));
    }
    args.push('-i', filePath, '-an');
    if (expectedFrames != null) {
      args.push('-frames:v', String(expectedFrames));
    }
    if (!fullSize || hw !== width || hh !== height) {
      args.push('-vf', `scale=${hw}:${hh}:flags=area`);
    }
    args.push('-pix_fmt', pixFmt, '-f', 'rawvideo', 'pipe:1');
    return args;
  };

  const procA = spawn('ffmpeg', buildArgs(aAbs, from), { stdio: ['ignore', 'pipe', 'pipe'] });
  const procB = spawn('ffmpeg', buildArgs(bAbs, bStart), { stdio: ['ignore', 'pipe', 'pipe'] });
  const readerA = createFrameStreamReader(procA, frameBytes);
  const readerB = createFrameStreamReader(procB, frameBytes);

  const alignedBytes = (frameBytes + 3) & ~3;
  const bufA = new Uint8Array(new ArrayBuffer(alignedBytes), 0, frameBytes);
  const bufB = new Uint8Array(new ArrayBuffer(alignedBytes), 0, frameBytes);
  const a32 = new Uint32Array(bufA.buffer);
  const b32 = new Uint32Array(bufB.buffer);
  const yRowAligned = sameLuts && (hw & 3) === 0;
  const yRowWords = hw >> 2;
  const uvRowAligned = sameLuts && (yBytes & 3) === 0 && (uvBytes & 3) === 0 && (cw & 3) === 0;
  const uvRowWords = cw >> 2;

  const diffCounts = map ? new Uint32Array(yBytes) : null;
  const stretches = [];
  let active = null;
  let quiet = -1;
  let compared = 0;
  let unequalEof = false;

  const markChromaHit = (cx, cy) => {
    const x0 = cx * chromaScale;
    const y0 = cy * chromaScale;
    if (diffCounts) {
      for (let dy = 0; dy < chromaScale && y0 + dy < hh; dy++) {
        const row = (y0 + dy) * hw;
        for (let dx = 0; dx < chromaScale && x0 + dx < hw; dx++) {
          diffCounts[row + x0 + dx]++;
        }
      }
    }
  };

  try {
    while (expectedFrames == null || compared < expectedFrames) {
      const [okA, okB] = await Promise.all([readerA.nextFrame(bufA), readerB.nextFrame(bufB)]);
      if (!okA || !okB) {
        if (okA !== okB) unequalEof = true;
        break;
      }

      let frameMax = 0;
      let changedPx = 0;
      let minX = hw;
      let maxX = -1;
      let minY = hh;
      let maxY = -1;

      // 1. Luma plane Y
      if (yRowAligned) {
        for (let y = 0; y < hh; y++) {
          const rowBase = y * hw;
          const wordBase = rowBase >> 2;
          let rowHit = false;
          for (let w = 0; w < yRowWords; w++) {
            const wi = wordBase + w;
            if (a32[wi] === b32[wi]) continue;
            const xBase = w << 2;
            const i0 = rowBase + xBase;
            for (let k = 0; k < 4; k++) {
              const idx = i0 + k;
              const d = yLutA[bufA[idx]] - yLutB[bufB[idx]];
              const ad = d < 0 ? -d : d;
              if (ad > frameMax) frameMax = ad;
              if (ad > threshold) {
                changedPx++;
                rowHit = true;
                const x = xBase + k;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (diffCounts) diffCounts[idx]++;
              }
            }
          }
          if (rowHit) {
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      } else {
        for (let y = 0; y < hh; y++) {
          const rowBase = y * hw;
          let rowHit = false;
          for (let x = 0; x < hw; x++) {
            const idx = rowBase + x;
            const d = yLutA[bufA[idx]] - yLutB[bufB[idx]];
            const ad = d < 0 ? -d : d;
            if (ad > frameMax) frameMax = ad;
            if (ad > threshold) {
              changedPx++;
              rowHit = true;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (diffCounts) diffCounts[idx]++;
            }
          }
          if (rowHit) {
            if (y < minY) minY = y;
            if (y > maxY) maxY = y;
          }
        }
      }

      // 2. Chroma planes U and V
      for (let plane = 0; plane < 2; plane++) {
        const pBase = yBytes + plane * uvBytes;
        if (uvRowAligned) {
          for (let cy = 0; cy < ch; cy++) {
            const rowBase = pBase + cy * cw;
            const wordBase = rowBase >> 2;
            let rowHit = false;
            for (let w = 0; w < uvRowWords; w++) {
              const wi = wordBase + w;
              if (a32[wi] === b32[wi]) continue;
              const xBase = w << 2;
              const i0 = rowBase + xBase;
              for (let k = 0; k < 4; k++) {
                const idx = i0 + k;
                const d = uvLutA[bufA[idx]] - uvLutB[bufB[idx]];
                const ad = d < 0 ? -d : d;
                if (ad > frameMax) frameMax = ad;
                if (ad > threshold) {
                  changedPx++;
                  rowHit = true;
                  const cx = xBase + k;
                  const lx0 = cx * chromaScale;
                  const lx1 = Math.min(hw - 1, lx0 + chromaScale - 1);
                  if (lx0 < minX) minX = lx0;
                  if (lx1 > maxX) maxX = lx1;
                  markChromaHit(cx, cy);
                }
              }
            }
            if (rowHit) {
              const ly0 = cy * chromaScale;
              const ly1 = Math.min(hh - 1, ly0 + chromaScale - 1);
              if (ly0 < minY) minY = ly0;
              if (ly1 > maxY) maxY = ly1;
            }
          }
        } else {
          for (let cy = 0; cy < ch; cy++) {
            const rowBase = pBase + cy * cw;
            let rowHit = false;
            for (let cx = 0; cx < cw; cx++) {
              const idx = rowBase + cx;
              const d = uvLutA[bufA[idx]] - uvLutB[bufB[idx]];
              const ad = d < 0 ? -d : d;
              if (ad > frameMax) frameMax = ad;
              if (ad > threshold) {
                changedPx++;
                rowHit = true;
                const lx0 = cx * chromaScale;
                const lx1 = Math.min(hw - 1, lx0 + chromaScale - 1);
                if (lx0 < minX) minX = lx0;
                if (lx1 > maxX) maxX = lx1;
                markChromaHit(cx, cy);
              }
            }
            if (rowHit) {
              const ly0 = cy * chromaScale;
              const ly1 = Math.min(hh - 1, ly0 + chromaScale - 1);
              if (ly0 < minY) minY = ly0;
              if (ly1 > maxY) maxY = ly1;
            }
          }
        }
      }

      const frameIndex = from + compared;
      if (frameMax > threshold) {
        if (!active) {
          active = {
            from: frameIndex,
            until: frameIndex + 1,
            most: frameMax,
            pixels: changedPx,
            minX,
            minY,
            maxX,
            maxY,
          };
        } else {
          active.until = frameIndex + 1;
          if (frameMax > active.most) active.most = frameMax;
          if (changedPx > active.pixels) active.pixels = changedPx;
          if (minX < active.minX) active.minX = minX;
          if (minY < active.minY) active.minY = minY;
          if (maxX > active.maxX) active.maxX = maxX;
          if (maxY > active.maxY) active.maxY = maxY;
        }
      } else {
        if (frameMax > quiet) quiet = frameMax;
        if (active) {
          stretches.push({
            from: active.from,
            until: active.until,
            most: active.most,
            pixels: active.pixels,
            box: [
              Math.floor(active.minX * scaleX),
              Math.floor(active.minY * scaleY),
              Math.min(width, Math.ceil((active.maxX + 1) * scaleX)),
              Math.min(height, Math.ceil((active.maxY + 1) * scaleY)),
            ],
          });
          active = null;
        }
      }

      compared++;
    }

    if (active) {
      stretches.push({
        from: active.from,
        until: active.until,
        most: active.most,
        pixels: active.pixels,
        box: [
          Math.floor(active.minX * scaleX),
          Math.floor(active.minY * scaleY),
          Math.min(width, Math.ceil((active.maxX + 1) * scaleX)),
          Math.min(height, Math.ceil((active.maxY + 1) * scaleY)),
        ],
      });
    }
  } catch (err) {
    readerA.abort();
    readerB.abort();
    throw err;
  }

  if (unequalEof) {
    readerA.abort();
    readerB.abort();
    await Promise.all([readerA.finish(), readerB.finish()]);
    throw new Error(
      `diffFilms: decoded frame counts differ after ${compared} frames (pass offset or until to compare sub-ranges)`,
    );
  }

  if (expectedFrames != null && compared !== expectedFrames) {
    readerA.abort();
    readerB.abort();
    await Promise.all([readerA.finish(), readerB.finish()]);
    throw new Error(
      `diffFilms: only ${compared} of ${expectedFrames} requested frames could be compared`,
    );
  }

  const [doneA, doneB] = await Promise.all([readerA.finish(), readerB.finish()]);
  if (doneA.error || (doneA.exitCode !== 0 && doneA.exitCode !== null)) {
    throw new Error(`diffFilms: ffmpeg decode failed on first film: ${doneA.stderr || doneA.error?.message}`);
  }
  if (doneB.error || (doneB.exitCode !== 0 && doneB.exitCode !== null)) {
    throw new Error(`diffFilms: ffmpeg decode failed on second film: ${doneB.stderr || doneB.error?.message}`);
  }
  if (compared === 0) {
    throw new Error('diffFilms: 0 frames could be compared');
  }

  if (map && diffCounts) {
    const img = new Uint8Array(yBytes);
    for (let i = 0; i < yBytes; i++) {
      const c = diffCounts[i];
      if (c > 0) {
        const v = 90 + c * 4;
        img[i] = v > 255 ? 255 : v;
      }
    }
    writeGrayPng(map, hw, hh, img);
  }

  return {
    same: stretches.length === 0,
    frames: compared,
    stretches,
    quiet: quiet >= 0 ? quiet : null,
    checked: Object.freeze({ frames: compared }),
  };
}
