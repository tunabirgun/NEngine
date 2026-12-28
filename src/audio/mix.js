/**
 * NEngine Mix: One Distance for Every Sound, and Checks on a Finished Mix
 *
 * Voices, steps, and hand sounds are recorded close to a microphone. Turned down, they still sound
 * close; what makes them distant is the tone they lose on the way, a softer beginning, and the
 * echoes of the place. `planPlacement` gives every source its tone; this module applies it, plans a
 * sound that comes out of a room through an opening, and measures a mix: voices over the street, what the last limiter
 * has to take off, and the join of a loop.
 *
 * It contains no sound. Samples are plain arrays, one `Float32Array` or `Float64Array` per channel.
 *
 * Basis: the tone curves, openings, and limits are working values, set by ear on three finished
 * street scenes of one minute, heard from 7 m. Two listeners judged the mixes, without recordings
 * of real streets to compare with. They are starting points, not measurements of air or walls.
 * The join is the weakest check: two earlier mixes in which one listener heard the join pass it too.
 */

import { withChecked } from '../validation/proof.js';
import { GAIN_LAW, levelAtListener, levelClass, playbackLufs } from './levels.js';
import { distanceTone, equalPowerPan, resolveSpace, SPEED_OF_SOUND_AIR } from './placement.js';

export const MIX_VIOLATION_CODES = Object.freeze(['VOICES_TOO_CLOSE', 'VOICES_SUNK', 'LINE_BURIED', 'LIMITER_DEEP', 'JOIN_LEVEL', 'JOIN_EVENT', 'JOIN_CLICK']);

const db = (power) => 10 * Math.log10(Math.max(power, 1e-14));
const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const isPoint = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite);
const apart = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

// ── Tone of a distance ───────────────────────────────────────────────────────

const biquad = (b0, b1, b2, a0, a1, a2) => Object.freeze({ b: [b0 / a0, b1 / a0, b2 / a0], a: [1, a1 / a0, a2 / a0] });

export function lowpass(hz, rate) {
  const w = (2 * Math.PI * Math.min(hz, 0.45 * rate)) / rate, c = Math.cos(w), al = Math.sin(w) * Math.SQRT1_2;
  return biquad((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al);
}

function highpass(hz, rate, q = Math.SQRT1_2) {
  const w = (2 * Math.PI * hz) / rate, c = Math.cos(w), al = Math.sin(w) / (2 * q);
  return biquad((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al);
}

function lowShelf(hz, gainDb, rate) {
  const A = 10 ** (gainDb / 40), w = (2 * Math.PI * hz) / rate, c = Math.cos(w), al = Math.sin(w) * Math.SQRT1_2, r = 2 * Math.sqrt(A) * al;
  return biquad(A * (A + 1 - (A - 1) * c + r), 2 * A * (A - 1 - (A + 1) * c), A * (A + 1 - (A - 1) * c - r), A + 1 + (A - 1) * c + r, -2 * (A - 1 + (A + 1) * c), A + 1 + (A - 1) * c - r);
}

function peak(hz, gainDb, q, rate) {
  const A = 10 ** (gainDb / 40), w = (2 * Math.PI * hz) / rate, c = Math.cos(w), al = Math.sin(w) / (2 * q);
  return biquad(1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A);
}

const checkRate = (rate) => { if (!(rate >= 8000)) throw new RangeError(`mix: expected a sample rate in Hz (got ${String(rate)})`); };

/** Biquad coefficients `{ b: [3], a: [3] }` of a tone, for any mixer or audio library. */
export function toneFilters(tone, sampleRate = 48000) {
  checkRate(sampleRate);
  return Object.freeze([highpass(tone.lowHz, sampleRate), lowShelf(tone.bodyHz, -tone.bodyDb, sampleRate), lowpass(tone.highHz, sampleRate)]);
}

/** Runs biquads over one channel and returns a new array. */
export function filterSamples(samples, filters) {
  const out = Float64Array.from(samples);
  for (const { b, a } of filters) {
    let x1 = 0, x2 = 0, y1 = 0, y2 = 0;
    for (let i = 0; i < out.length; i++) {
      const x = out[i];
      const y = b[0] * x + b[1] * x1 + b[2] * x2 - a[1] * y1 - a[2] * y2;
      x2 = x1; x1 = x; y2 = y1; y1 = y;
      out[i] = y;
    }
  }
  return out;
}

/** One channel as it sounds from the distance of `tone`; its level is left to `planPlacement`. */
export function applyTone(samples, tone, sampleRate = 48000) {
  const out = filterSamples(samples, toneFilters(tone, sampleRate));
  const n = Math.min(out.length, Math.round((tone.softenMs / 1000) * sampleRate));
  for (let i = 0; i < n; i++) out[i] *= 0.2 + 0.8 * Math.sin((Math.PI / 2) * (i / n)) ** 2;
  return out;
}

// ── Echoes of house fronts and rooms ─────────────────────────────────────────

/**
 * Close walls ring between about 500 and 1200 Hz and turn a street into a corridor. In the open
 * that part escapes upwards; both listeners called the boxy sound gone once it was taken out of the
 * echoes, and only of the echoes.
 */
export const ECHO_DIP = Object.freeze({ hz: 780, db: -7, q: 0.7 });
export const echoFilters = (sampleRate = 48000) => Object.freeze([lowpass(3800, sampleRate), peak(ECHO_DIP.hz, ECHO_DIP.db, ECHO_DIP.q, sampleRate)]);

/**
 * First echoes from flat surfaces, by mirror sources. A surface is `{ axis, at, strength }`: 0, 1, or
 * 2 for x, y, or z, its position, and the share of the sound it throws back. Surfaces between source
 * and listener give none. `delay` is in seconds after the direct sound, `gain` relative to it.
 */
export function firstEchoes(source, listener, surfaces) {
  if (!isPoint(source) || !isPoint(listener) || !Array.isArray(surfaces)) throw new RangeError('firstEchoes: expected two points and a list of surfaces');
  const direct = Math.max(0.3, apart(source, listener));
  return surfaces.filter((s) => (source[s.axis] - s.at) * (listener[s.axis] - s.at) > 0).map((s) => {
    const image = [...source];
    image[s.axis] = 2 * s.at - image[s.axis];
    const way = apart(image, listener);
    return Object.freeze({ delay: (way - direct) / SPEED_OF_SOUND_AIR, gain: (s.strength * direct) / Math.max(way, direct), from: Object.freeze(image) });
  }).sort((a, b) => a.delay - b.delay);
}

// ── Out of a room ────────────────────────────────────────────────────────────

/** Loss in dB and highest frequency that comes through, for what stands between a room and the street. */
export const OPENINGS = Object.freeze({
  open_door: Object.freeze({ lossDb: 6, highHz: 2600 }),
  at_the_door: Object.freeze({ lossDb: 3, highHz: 3800 }), // the source stands just inside
  open_window: Object.freeze({ lossDb: 5, highHz: 3000 }),
  glass: Object.freeze({ lossDb: 14, highHz: 900 }),
});

/** A small furnished room around a source, `[ms, gain]`: heard with the sound that leaves it. */
export const ROOM_ECHOES = Object.freeze([[3.7, 0.3], [6.1, 0.26], [9.4, 0.2], [13.8, 0.15], [19.5, 0.1]].map(Object.freeze));

/**
 * A source inside a room, heard outside. The sound goes to the opening and from there to the
 * listener: it comes from the direction of the opening, over the length of both ways, with the
 * treble the opening lets through and the echoes of the room on it.
 *
 *   source    `{ level, position, offsetDb, event }`, as for `planPlacement`
 *   opening   `{ position, kind }`, a key of `OPENINGS`
 *   room      acoustics data or a space for `resolveSpace`; without it `ROOM_ECHOES` stand alone
 */
export function planThroughOpening({ level, position, offsetDb = 0, event = levelClass(level).measure === 'fast' }, { opening, room = null, listener = {}, space = 'street', law = GAIN_LAW } = {}) {
  const fn = 'planThroughOpening';
  const { position: ear = [0, 1.6, 0], right = [1, 0, 0] } = listener;
  if (!isPoint(position) || !isPoint(opening?.position) || !isPoint(ear) || !isPoint(right)) throw new RangeError(`${fn}: source, opening, listener, and right axis must be [x, y, z]`);
  if (!Object.hasOwn(OPENINGS, opening.kind ?? 'open_door')) throw new RangeError(`${fn}: unknown opening "${String(opening.kind)}" (expected ${Object.keys(OPENINGS).join(', ')})`);
  const { lossDb, highHz } = OPENINGS[opening.kind ?? 'open_door'];
  const inside = apart(position, opening.position);
  const outside = apart(opening.position, ear);
  const distance = Math.max(0.3, inside + outside);
  const s = resolveSpace(space);
  const side = [0, 1, 2].reduce((sum, i) => sum + (opening.position[i] - ear[i]) * right[i], 0) / Math.max(0.3, outside);
  const pan = clamp(side, -s.maxPan, s.maxPan);
  const levelDb = levelAtListener(level, { distance, offsetDb, obstructionDb: lossDb });
  const inner = room ? resolveSpace(room) : null;
  return Object.freeze({
    level, distance, inside, outside, levelDb, lufs: playbackLufs(levelDb, law), audible: levelDb >= law.audibleDb,
    pan, gains: Object.freeze(equalPowerPan(pan)), delay: distance / SPEED_OF_SOUND_AIR, tone: distanceTone(distance, { event, highHz }),
    echoes: ROOM_ECHOES, roomRt60: inner?.rt60 ?? null, roomReverbDb: inner ? Math.max(-30, 20 * Math.log10(Math.max(0.3, inside) / inner.criticalDistance)) : null,
    rt60: s.rt60, preDelayMs: s.preDelayMs, space: s.id,
  });
}

// ── Stepping back ────────────────────────────────────────────────────────────

/** How the rest of a mix gives way to a voice. At 5 dB listeners heard the street pump. */
export const STEP_BACK = Object.freeze({ db: 2, before: 0.5, after: 0.6 });

/** Gain in dB of everything but the voices at time `t`; `period` wraps the lines around a loop. */
export function stepBackDb(t, lines, { db: amount = STEP_BACK.db, before = STEP_BACK.before, after = STEP_BACK.after, period = null } = {}) {
  let near = 0;
  for (const { start, end } of lines) {
    for (const shift of period ? [-period, 0, period] : [0]) {
      const x = t + shift;
      near = Math.max(near, clamp(Math.min((x - start + before) / before, (end + after - x) / after), 0, 1));
    }
  }
  return -amount * (0.5 - 0.5 * Math.cos(Math.PI * near));
}

// ── Measuring ────────────────────────────────────────────────────────────────

/** K-weighting of ITU-R BS.1770 at any sample rate. */
function kFilters(rate) {
  const shelf = () => {
    const f = 1681.974450955533, g = 3.999843853973347, q = 0.7071752369554196;
    const K = Math.tan((Math.PI * f) / rate), Vh = 10 ** (g / 20), Vb = Vh ** 0.4996667741545416;
    return biquad(Vh + (Vb * K) / q + K * K, 2 * (K * K - Vh), Vh - (Vb * K) / q + K * K, 1 + K / q + K * K, 2 * (K * K - 1), 1 - K / q + K * K);
  };
  const high = () => {
    const K = Math.tan((Math.PI * 38.13547087602444) / rate), q = 0.5003270373238773, n = 1 + K / q + K * K;
    return Object.freeze({ b: [1, -2, 1], a: [1, (2 * (K * K - 1)) / n, (1 - K / q + K * K) / n] });
  };
  return [shelf(), high()];
}

const channelsOf = (x) => (Array.isArray(x) && x.length && typeof x[0] !== 'number' ? x : [x]);

/** Weighted power summed over channels, as a running sum so that any span costs two look-ups. */
function weighted(channels, rate) {
  const filters = kFilters(rate);
  const ways = channelsOf(channels).map((c) => filterSamples(c, filters));
  const n = ways[0].length;
  if (ways.some((w) => w.length !== n)) throw new RangeError('mix: channels differ in length');
  const sum = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) { let p = 0; for (const w of ways) p += w[i] * w[i]; sum[i + 1] = sum[i] + p; }
  return { sum, n, rate };
}

const spanPower = (w, from, to) => { const a = clamp(Math.round(from), 0, w.n), b = clamp(Math.round(to), 0, w.n); return b > a ? (w.sum[b] - w.sum[a]) / (b - a) : 0; };

/** Loudness of the part that sounds, LUFS: 50 ms blocks within 20 dB of the loudest one. */
function activeLoudness(w, from, to) {
  const hop = Math.round(0.05 * w.rate), blocks = [];
  for (let i = Math.round(from * w.rate); i < Math.min(w.n, Math.round(to * w.rate)); i += hop) blocks.push(spanPower(w, i, Math.min(i + hop, Math.round(to * w.rate))));
  const top = Math.max(0, ...blocks);
  const kept = blocks.filter((p) => p > 0.01 * top);
  return -0.691 + db(kept.length ? kept.reduce((s, p) => s + p, 0) / kept.length : 0);
}

/** Integrated loudness of a mix in LUFS, gated as in ITU-R BS.1770. */
export function integratedLoudness(channels, sampleRate = 48000) {
  checkRate(sampleRate);
  return integrated(weighted(channels, sampleRate));
}

function integrated(w) {
  const size = Math.round(0.4 * w.rate), hop = Math.round(0.1 * w.rate), blocks = [];
  for (let i = 0; i + size <= w.n; i += hop) blocks.push(spanPower(w, i, i + size));
  const loud = blocks.filter((p) => -0.691 + db(p) > -70);
  if (!loud.length) return -Infinity;
  const gate = loud.reduce((s, p) => s + p, 0) / loud.length / 10;
  const kept = loud.filter((p) => p > gate);
  return -0.691 + db(kept.reduce((s, p) => s + p, 0) / kept.length);
}

/**
 * How far the voices stand over everything else while they speak: weighted loudness of voices and
 * rest, one value per line, then the plain mean over the lines. Without the weighting the figure
 * moves by about 4 dB with the low hum of a town, so compare only values taken this way.
 *
 *   voices, rest   samples as they go into the mix, with the same gain on both
 *   lines          `{ id, start, end }` in seconds
 */
export function voicesOverStreet(voices, rest, lines, { sampleRate = 48000 } = {}) {
  checkRate(sampleRate);
  if (!Array.isArray(lines)) throw new TypeError('voicesOverStreet: expected a list of lines');
  const v = weighted(voices, sampleRate), r = weighted(rest, sampleRate);
  const rows = lines.map((l, i) => {
    if (!(l.end > l.start)) throw new RangeError(`voicesOverStreet: line "${l.id ?? i}" needs start < end`);
    return { id: l.id ?? `line.${i}`, start: l.start, end: l.end, over: activeLoudness(v, l.start, l.end) - activeLoudness(r, l.start, l.end) };
  });
  return { mean: rows.length ? rows.reduce((s, x) => s + x.over, 0) / rows.length : NaN, lines: rows };
}

/** Four points between two samples, by windowed sinc: enough to see peaks between samples. */
const BETWEEN = [1, 2, 3].map((k) => Array.from({ length: 16 }, (_, j) => { const x = j - 7 - k / 4; return (Math.sin(Math.PI * x) / (Math.PI * x)) * (0.5 + 0.5 * Math.cos((Math.PI * x) / 8.5)); }));

/**
 * What a limiter in front of the ceiling has to take off once the mix is raised to `targetLufs`.
 * A few dB on single peaks pass unnoticed; at 6.5 dB both listeners heard loud calls pressed flat.
 */
export function limiterReserve(channels, { targetLufs = null, ceilingDbtp = GAIN_LAW.maxTruePeakDbtp, sampleRate = 48000 } = {}) {
  checkRate(sampleRate);
  const ways = channelsOf(channels);
  const gainDb = targetLufs === null ? 0 : targetLufs - integratedLoudness(ways, sampleRate);
  if (!Number.isFinite(gainDb)) return { gainDb: 0, deepestDb: 0, peakDbtp: -Infinity, spots: [] };
  const gain = 10 ** (gainDb / 20), ceiling = 10 ** (ceilingDbtp / 20);
  const n = ways[0].length, gap = Math.round(0.1 * sampleRate), spots = [];
  let top = 0;
  for (let i = 0; i < n; i++) {
    let p = 0;
    for (const w of ways) {
      const x = Math.abs(w[i]) * gain;
      p = Math.max(p, x);
      // Look between samples only where a peak could reach the ceiling at all.
      if (x > 0.5 * ceiling) for (const h of BETWEEN) { let s = 0; for (let j = 0; j < 16; j++) s += h[j] * (w[i - 7 + j] ?? 0); p = Math.max(p, Math.abs(s) * gain); }
    }
    top = Math.max(top, p);
    if (p <= ceiling) continue;
    const over = 20 * Math.log10(p / ceiling), last = spots.at(-1);
    if (last && i - last.at < gap) { last.at = i; if (over > last.overDb) { last.overDb = over; last.time = i / sampleRate; } } else spots.push({ at: i, time: i / sampleRate, overDb: over });
  }
  return { gainDb, deepestDb: Math.max(0, ...spots.map((s) => s.overDb)), peakDbtp: 20 * Math.log10(Math.max(top, 1e-9)), spots: spots.map(({ time, overDb }) => ({ time, overDb })) };
}

/**
 * The join of a loop: the end against the beginning.
 *
 *   floorDb    quiet level (20th percentile of 50 ms blocks) of the first `span` seconds minus that of
 *              the last ones: the bed that must run through
 *   eventDb    loudest 125 ms in the last or first half second over that bed
 *   stepRatio  step from the last to the first sample over the largest usual step around it
 */
export function measureJoin(channels, { sampleRate = 48000, span = 2, edge = 0.5 } = {}) {
  checkRate(sampleRate);
  const ways = channelsOf(channels), w = weighted(ways, sampleRate), seconds = w.n / sampleRate;
  if (!(seconds >= 2 * span)) throw new RangeError(`measureJoin: expected at least ${2 * span} s of sound`);
  const block = Math.round(0.05 * sampleRate);
  const quiet = (from, to) => { const p = []; for (let i = Math.round(from * sampleRate); i + block <= Math.round(to * sampleRate); i += block) p.push(spanPower(w, i, i + block)); p.sort((a, b) => a - b); return -0.691 + db(p[Math.floor(0.2 * p.length)]); };
  const loudest = (from, to) => { const size = Math.round(0.125 * sampleRate), hop = Math.round(0.02 * sampleRate); let best = 0; for (let i = Math.round(from * sampleRate); i + size <= Math.round(to * sampleRate); i += hop) best = Math.max(best, spanPower(w, i, i + size)); return -0.691 + db(best); };
  const before = quiet(seconds - span, seconds), after = quiet(0, span), bed = Math.min(before, after);
  let ratio = 0;
  for (const c of ways) {
    const near = Math.round(0.05 * sampleRate), n = c.length;
    let usual = 1e-7;
    for (let i = 1; i < near; i++) usual = Math.max(usual, Math.abs(c[i] - c[i - 1]), Math.abs(c[n - i] - c[n - i - 1]));
    ratio = Math.max(ratio, Math.abs(c[0] - c[n - 1]) / usual);
  }
  return { floorDb: after - before, endEventDb: loudest(seconds - edge, seconds) - bed, startEventDb: loudest(0, edge) - bed, stepRatio: ratio };
}

/** Limits of `auditSoundtrack`. `over` is the band in which all three finished mixes lay. */
export const SOUNDTRACK_LIMITS = Object.freeze({
  over: Object.freeze([5, 8]), // dB, mean of voices over the rest
  lineOver: 2, // dB, the least any line may stand over the rest
  limiterDb: 3.5, // dB, the most the last limiter may take off
  joinFloorDb: 2, // dB, the finished mixes stayed under 0.8
  joinEventDb: 5, // dB, the finished mixes stayed under 2.1
  joinStep: 3,
});

/**
 * Checks a finished mix from two stems.
 *
 *   voices, rest   samples as they go into the mix, with the same gain
 *   lines          `{ id, start, end }`, seconds
 *   loop           true when the end meets the start
 *   targetLufs     loudness the mix is raised to before the limiter; null leaves it as it is
 */
export function auditSoundtrack({ voices, rest, lines }, { sampleRate = 48000, loop = false, targetLufs = null, ceilingDbtp = GAIN_LAW.maxTruePeakDbtp, limits = null } = {}) {
  const t = { ...SOUNDTRACK_LIMITS, ...limits };
  const v = channelsOf(voices), r = channelsOf(rest), violations = [];
  const add = (code, message, value, limit, more = {}) => violations.push({ code, message, value: Number(value.toFixed(2)), limit, ...more });
  const over = voicesOverStreet(v, r, lines, { sampleRate });
  if (lines.length) {
    if (over.mean > t.over[1]) add('VOICES_TOO_CLOSE', `the voices stand ${over.mean.toFixed(1)} dB over the rest and sound pasted on`, over.mean, t.over[1]);
    if (over.mean < t.over[0]) add('VOICES_SUNK', `the voices stand only ${over.mean.toFixed(1)} dB over the rest`, over.mean, t.over[0]);
    for (const l of over.lines) if (l.over < t.lineOver) add('LINE_BURIED', `"${l.id}" stands ${l.over.toFixed(1)} dB over the rest`, l.over, t.lineOver, { id: l.id, time: l.start });
  }
  const ways = Math.max(v.length, r.length);
  const mix = Array.from({ length: ways }, (_, k) => { const a = v[Math.min(k, v.length - 1)], b = r[Math.min(k, r.length - 1)]; if (a.length !== b.length) throw new RangeError('auditSoundtrack: voices and rest differ in length'); return Float64Array.from(a, (x, i) => x + b[i]); });
  const limiter = limiterReserve(mix, { targetLufs, ceilingDbtp, sampleRate });
  if (limiter.deepestDb > t.limiterDb) {
    const worst = limiter.spots.reduce((a, b) => (b.overDb > a.overDb ? b : a));
    add('LIMITER_DEEP', `the limiter has to take ${worst.overDb.toFixed(1)} dB off at ${worst.time.toFixed(2)} s; lower that sound before it`, worst.overDb, t.limiterDb, { time: worst.time });
  }
  let join = null;
  if (loop) {
    join = measureJoin(mix, { sampleRate });
    if (Math.abs(join.floorDb) > t.joinFloorDb) add('JOIN_LEVEL', `the bed ${join.floorDb > 0 ? 'rises' : 'falls'} by ${Math.abs(join.floorDb).toFixed(1)} dB where the loop begins again`, join.floorDb, t.joinFloorDb);
    for (const [where, value] of [['last', join.endEventDb], ['first', join.startEventDb]]) if (value > t.joinEventDb) add('JOIN_EVENT', `a sound ${value.toFixed(1)} dB over the bed lies in the ${where} half second and marks the join`, value, t.joinEventDb, { where });
    if (join.stepRatio > t.joinStep) add('JOIN_CLICK', 'the wave steps where the end meets the start and will click', join.stepRatio, t.joinStep);
  }
  return withChecked({ ok: violations.length === 0, violations, voicesOver: over, limiter, join }, { lines: lines.length, samples: mix[0].length }, { name: 'auditSoundtrack' });
}
