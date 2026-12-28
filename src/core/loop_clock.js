/**
 * NEngine Seamless Loop Closure Harness (`src/core/loop_clock.js`)
 *
 * Frame-pure periodic clock and C2-smooth envelope primitives for bit-exact
 * seamless loops (59 s, 89 s, or any duration):
 *   - `createLoopClock({ durationSec, fps, seamQuietStart, seamQuietEnd })`
 *   - Exact integer-cycle harmonics (`harmonic`, `harmonicCos`) where
 *     `frame 0` and `frame totalFrames` evaluate identically
 *   - C2 raised-cosine pulse (`pulseEnvelope`) and quintic window (`smoothWindow`)
 *   - Physiological lub-dub `heartbeatEnvelope` strictly zero at the loop seam
 *   - Numerical seam continuity audit (`auditLoopClosure`)
 *
 * Zero external dependencies, zero per-frame allocations, browser- and Node-safe.
 */

const TAU = Math.PI * 2;

function assertFiniteNumber(value, label, fnName) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${fnName}: ${label} must be a finite number (got ${String(value)})`);
  }
  return value;
}

function assertPositive(value, label, fnName) {
  assertFiniteNumber(value, label, fnName);
  if (!(value > 0)) {
    throw new RangeError(`${fnName}: ${label} must be positive (got ${String(value)})`);
  }
  return value;
}

function assertNonNegative(value, label, fnName) {
  assertFiniteNumber(value, label, fnName);
  if (value < 0) {
    throw new RangeError(`${fnName}: ${label} must be >= 0 (got ${String(value)})`);
  }
  return value;
}

/** C2 quintic smootherstep on [0, 1]. */
function quintic(u) {
  if (u <= 0) return 0;
  if (u >= 1) return 1;
  return u * u * u * (u * (u * 6 - 15) + 10);
}

/** Analytical integral of quintic(s) ds from 0 to u in [0, 1]. */
function quinticIntegral(u) {
  if (u <= 0) return 0;
  if (u >= 1) return 0.5;
  const u4 = u * u * u * u;
  return u4 * (2.5 - 3 * u + u * u);
}

/**
 * C2 raised-cosine pulse centered at `center` with support `[center - halfWidth, center + halfWidth]`.
 * Strictly `0` outside the support and `1` at `center`.
 */
export function pulseEnvelope(t, center, halfWidth, power = 2) {
  if (!(halfWidth > 0)) return 0;
  const x = (t - center) / halfWidth;
  if (x <= -1 || x >= 1) return 0;
  const c = 0.5 * (1 + Math.cos(Math.PI * x));
  if (power === 1) return c;
  if (power === 2) return c * c;
  return Math.pow(c, power);
}

/**
 * C2 quintic window that is strictly `0` for `t <= start` and `t >= end`,
 * smoothly ramping in over `rampIn` seconds and out over `rampOut` seconds.
 * When `rampIn + rampOut > end - start`, both ramps scale proportionally so
 * the transition stays smooth without kinks.
 */
export function smoothWindow(t, start, end, rampIn = 0.4, rampOut = 0.4) {
  if (!(end > start) || t <= start || t >= end) return 0;
  const span = end - start;
  let rIn = Math.max(0, rampIn);
  let rOut = Math.max(0, rampOut);
  const sum = rIn + rOut;
  if (sum > span && sum > 0) {
    const scale = span / sum;
    rIn *= scale;
    rOut *= scale;
  }
  const into = rIn > 0 ? quintic((t - start) / rIn) : 1;
  const out = rOut > 0 ? quintic((end - t) / rOut) : 1;
  return into < out ? into : out;
}

/**
 * Smooth physiological lub-dub heartbeat curve over `[start, end]`, peaking in
 * rate and amplitude at `peak`. Strictly `0.0` at and outside `[start, end]`
 * (so placing `[start, end]` inside the non-quiet interior keeps the loop seam
 * strictly `0.0`). Pure closed-form analytical integral of instantaneous BPM:
 * forward, reverse, and shuffled seeks agree bit for bit.
 */
export function heartbeatEnvelope(
  t,
  {
    start = 1.5,
    peak = null,
    end = 10,
    bpmStart = 60,
    bpmPeak = 108,
    doublePeakDelay = 0.23,
  } = {},
) {
  if (!(end > start) || t <= start || t >= end) return 0;
  const mid = peak !== null && peak !== undefined
    ? Math.max(start + 1e-6, Math.min(end - 1e-6, peak))
    : 0.5 * (start + end);
  const riseSpan = Math.max(1e-6, mid - start);
  const fallSpan = Math.max(1e-6, end - mid);

  // Macro intensity envelope: C2 quintic rise to 1 at `peak`, then C2 quintic fall to 0 at `end`.
  const macro = t <= mid
    ? quintic((t - start) / riseSpan)
    : quintic((end - t) / fallSpan);
  if (macro <= 0) return 0;

  // Analytical beat phase integral of f(s) = (bpmStart + (bpmPeak - bpmStart) * macro(s)) / 60.
  const f0 = bpmStart / 60;
  const df = (bpmPeak - bpmStart) / 60;
  let beatPhase;
  if (t <= mid) {
    const u = (t - start) / riseSpan;
    beatPhase = f0 * (t - start) + df * riseSpan * quinticIntegral(u);
  } else {
    const riseArea = 0.5 * riseSpan;
    const u = (t - mid) / fallSpan;
    // Integral of quintic(1 - s) from 0 to u equals 0.5 - quinticIntegral(1 - u).
    const fallArea = fallSpan * (0.5 - quinticIntegral(1 - u));
    beatPhase = f0 * (t - start) + df * (riseArea + fallArea);
  }

  const phi = beatPhase - Math.floor(beatPhase);
  const lubCenter = 0.08;
  const dubCenter = Math.min(0.82, lubCenter + Math.max(0.08, doublePeakDelay));
  const lub = pulseEnvelope(phi, lubCenter, 0.08, 2);
  const dub = 0.62 * pulseEnvelope(phi, dubCenter, 0.075, 2);
  const beat = lub > dub ? lub : dub;
  return macro * beat;
}

/** Recursively collects comparable numeric values from a frame evaluation sample. */
function flattenSample(value, prefix, out) {
  if (typeof value === 'number') {
    out.push({ path: prefix || 'value', value });
    return;
  }
  if (value === null || value === undefined || typeof value !== 'object') {
    return;
  }
  if (ArrayBuffer.isView(value) || Array.isArray(value)) {
    const len = value.length;
    for (let i = 0; i < len; i++) {
      const v = value[i];
      if (typeof v === 'number') {
        out.push({ path: `${prefix}[${i}]`, value: v });
      } else {
        flattenSample(v, `${prefix}[${i}]`, out);
      }
    }
    return;
  }
  const keys = Object.keys(value).sort();
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    const nextPath = prefix ? `${prefix}.${k}` : k;
    flattenSample(value[k], nextPath, out);
  }
}

function compareSamples(sampleA, sampleB, eps) {
  const a = [];
  const b = [];
  flattenSample(sampleA, '', a);
  flattenSample(sampleB, '', b);
  const len = Math.max(a.length, b.length);
  let maxDelta = 0;
  const mismatches = [];
  for (let i = 0; i < len; i++) {
    const ea = a[i];
    const eb = b[i];
    if (!ea || !eb || ea.path !== eb.path) {
      const path = (ea || eb)?.path || `[${i}]`;
      mismatches.push({ path, a: ea?.value ?? null, b: eb?.value ?? null, delta: Infinity });
      maxDelta = Infinity;
      continue;
    }
    const va = ea.value;
    const vb = eb.value;
    const delta = Object.is(va, vb) ? 0 : Math.abs(va - vb);
    if (!Number.isFinite(delta) || delta > maxDelta) maxDelta = delta;
    if (!Number.isFinite(delta) || delta > eps) {
      mismatches.push({ path: ea.path, a: va, b: vb, delta });
    }
  }
  return { maxDelta, mismatches, compared: len };
}

/**
 * Creates a deterministic, frame-pure seamless loop clock.
 *
 * Accepts either an options object `{ durationSec, fps, seamQuietStart, seamQuietEnd }`
 * or positional `(durationSec, fps)` for one-line authoring ergonomics.
 */
export function createLoopClock(optsOrDuration, fpsArg) {
  const opts =
    typeof optsOrDuration === 'number'
      ? { durationSec: optsOrDuration, fps: fpsArg ?? 60 }
      : (optsOrDuration || {});

  const durationSec = assertPositive(opts.durationSec, 'durationSec', 'createLoopClock');
  const fps = assertPositive(opts.fps ?? 60, 'fps', 'createLoopClock');
  const seamQuietStart = assertNonNegative(opts.seamQuietStart ?? 1.2, 'seamQuietStart', 'createLoopClock');
  const seamQuietEnd = assertNonNegative(opts.seamQuietEnd ?? 1.5, 'seamQuietEnd', 'createLoopClock');

  const totalFrames = Math.max(2, Math.round(durationSec * fps));
  const periodSec = totalFrames / fps;
  const loopSpan = (totalFrames - 1) / fps;

  /** Wraps any integer or fractional frame index cleanly into `[0, totalFrames)`. */
  function wrapFrame(frame) {
    const m = frame % totalFrames;
    const w = m < 0 ? m + totalFrames : m;
    return w === 0 || w === totalFrames ? 0 : w;
  }

  /** Normalized periodic phase `u(f) = wrapFrame(f) / totalFrames` in `[0, 1)`. */
  function wrapPhase(frame) {
    return wrapFrame(frame) / totalFrames;
  }

  /** Periodic phase in `[0, 1)`; `phase(0) === 0` and `phase(totalFrames) === 0` bit-identically. */
  function phase(frame) {
    return wrapFrame(frame) / totalFrames;
  }

  /** Closed endpoint phase `f / (totalFrames - 1)` in `[0, 1]`. */
  function closedPhase(frame) {
    if (frame <= 0) return 0;
    if (frame >= totalFrames - 1) return 1;
    return frame / (totalFrames - 1);
  }

  /** Periodic time in seconds for `frame`, wrapping identically across `frame 0` and `frame totalFrames`. */
  function time(frame) {
    return wrapFrame(frame) / fps;
  }

  /**
   * Exact integer-cycle sine harmonic `sin(2*pi*k*u + phaseRad)`.
   * Guarantees bit-identical `harmonic(k, 0, p) === harmonic(k, totalFrames, p)`.
   */
  function harmonic(k, frame, phaseRad = 0) {
    if (!Number.isInteger(k)) {
      throw new RangeError(`loopClock.harmonic: cycle count k must be an integer (got ${String(k)})`);
    }
    const u = phase(frame);
    return Math.sin(TAU * k * u + phaseRad);
  }

  /**
   * Exact integer-cycle cosine harmonic `cos(2*pi*k*u + phaseRad)`.
   * Guarantees bit-identical `harmonicCos(k, 0, p) === harmonicCos(k, totalFrames, p)`.
   */
  function harmonicCos(k, frame, phaseRad = 0) {
    if (!Number.isInteger(k)) {
      throw new RangeError(`loopClock.harmonicCos: cycle count k must be an integer (got ${String(k)})`);
    }
    const u = phase(frame);
    return Math.cos(TAU * k * u + phaseRad);
  }

  /** True when time `t` (in seconds) falls inside the quiet seam buffer near loop start or end. */
  function isSeamQuiet(t) {
    const m = t % periodSec;
    const tw = m < 0 ? m + periodSec : m;
    return tw <= seamQuietStart || tw >= periodSec - seamQuietEnd;
  }

  /**
   * Bound heartbeat envelope defaulting to the seam-safe interior
   * `[seamQuietStart, periodSec - seamQuietEnd]`.
   */
  function boundHeartbeat(t, cfg = {}) {
    const start = cfg.start ?? seamQuietStart;
    const end = cfg.end ?? Math.max(start + 0.5, periodSec - seamQuietEnd);
    return heartbeatEnvelope(t, { ...cfg, start, end });
  }

  /**
   * Audits numerical loop closure on an evaluator `evalAtFrame(frame)`.
   *
   * Compares `frame 0` against `frame totalFrames - 1` (`seamMaxDelta`) and
   * `frame 0` against `frame totalFrames` (`wrapMaxDelta`).
   *
   * `mode`:
   *   - `'endpoint'` (default): requires `seamMaxDelta <= eps` (`Frame N-1 === Frame 0`)
   *   - `'periodic'`: requires `wrapMaxDelta <= eps` (`Frame N === Frame 0`)
   */
  function auditLoopClosure(evalAtFrame, { eps = 1e-6, mode = 'endpoint' } = {}) {
    if (typeof evalAtFrame !== 'function') {
      throw new TypeError('auditLoopClosure: evalAtFrame must be a function');
    }
    assertNonNegative(eps, 'eps', 'auditLoopClosure');
    if (mode !== 'endpoint' && mode !== 'periodic') {
      throw new RangeError(`auditLoopClosure: mode must be "endpoint" or "periodic" (got "${String(mode)}")`);
    }

    const sample0 = evalAtFrame(0);
    const sample1 = totalFrames > 1 ? evalAtFrame(1) : sample0;
    const sampleEnd = evalAtFrame(totalFrames - 1);
    const sampleWrap = evalAtFrame(totalFrames);

    const seam = compareSamples(sample0, sampleEnd, eps);
    const wrap = compareSamples(sample0, sampleWrap, eps);
    const step = compareSamples(sample0, sample1, Infinity);

    const active = mode === 'periodic' ? wrap : seam;
    return {
      ok: active.mismatches.length === 0 && active.maxDelta <= eps,
      mode,
      eps,
      totalFrames,
      fps,
      frame0: 0,
      frameEnd: totalFrames - 1,
      frameWrap: totalFrames,
      maxDelta: active.maxDelta,
      seamMaxDelta: seam.maxDelta,
      wrapMaxDelta: wrap.maxDelta,
      stepMaxDelta: step.maxDelta,
      seamOk: seam.mismatches.length === 0 && seam.maxDelta <= eps,
      wrapOk: wrap.mismatches.length === 0 && wrap.maxDelta <= eps,
      compared: active.compared,
      mismatches: active.mismatches,
    };
  }

  return Object.freeze({
    durationSec: periodSec,
    requestedDurationSec: durationSec,
    fps,
    totalFrames,
    loopSpan,
    periodSec,
    seamQuietStart,
    seamQuietEnd,
    wrapFrame,
    wrapPhase,
    phase,
    closedPhase,
    time,
    harmonic,
    harmonicCos,
    pulseEnvelope,
    smoothWindow,
    heartbeatEnvelope: boundHeartbeat,
    isSeamQuiet,
    auditLoopClosure,
  });
}

export default createLoopClock;
