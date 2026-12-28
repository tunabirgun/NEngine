/**
 * NEngine Deterministic Flame, Gas & Discharge Flicker (Stateless, Zero-GC)
 *
 * One evaluator drives a flame's height, its lean, its light output, and the warm bounce it
 * causes, so mesh and light can never drift apart. Every value is a closed form of time and
 * seed: forward, reverse, and shuffled seeks agree bit for bit.
 *
 * Buoyant diffusion flames puff at f = 1.5 / sqrt(D) with D the burner diameter in metres
 * (Xia & Zhang 2018, "Flickering of buoyant diffusion flames"). A lone small candle burns
 * steadily and only oscillates when disturbed or bundled (Araya, Ito & Kitahata 2022,
 * "Bifurcation structure of the flame oscillation"), so `draught` gates the puffing term.
 * Modulation depths are design values; no measured intensity spectrum was available.
 *
 * Mains and raster flicker (50 to 120 Hz) cannot be sampled at 60 fps without aliasing into
 * a slow visible beat, so those classes render as steady light with authored faults only.
 */

import { hash2 } from './math.js';

const TAU = Math.PI * 2;

export const PUFFING_COEFFICIENT = 1.5;
export const FLICKER_MAX_HZ = 12;
export const FLICKER_CLASSES = Object.freeze(['steady', 'candle', 'flame', 'gas', 'arc', 'tube', 'raster']);

const model = (cls, modulation, drift, basis) => Object.freeze({ class: cls, modulation, drift, basis });

/**
 * Peak-to-peak modulation `(max - min) / (max + min)` of the puffing term at draught 1 and
 * of the slow drift that is always present.
 */
export const FLICKER_MODELS = Object.freeze({
  steady: model('steady', 0, 0, 'design'),
  candle: model('candle', 0.10, 0.02, 'design'),
  flame: model('flame', 0.24, 0.06, 'design'),
  gas: model('gas', 0.05, 0.01, 'design'),
  arc: model('arc', 0.12, 0.05, 'design'),
  tube: model('tube', 0, 0, 'design'),
  raster: model('raster', 0, 0.01, 'design'),
});

/** Puffing frequency in Hz of a flame of burner diameter `diameter` metres, capped at 12 Hz. */
export function puffingFrequency(diameter) {
  if (typeof diameter !== 'number' || !Number.isFinite(diameter) || diameter <= 0) {
    throw new RangeError(`puffingFrequency: diameter must be a positive number of metres (got ${String(diameter)})`);
  }
  return Math.min(FLICKER_MAX_HZ, PUFFING_COEFFICIENT / Math.sqrt(diameter));
}

/** Mean flame height in metres from heat release (kW) and burner diameter (m), Heskestad form. */
export function flameHeight(heatReleaseKw, diameter) {
  if (!(heatReleaseKw >= 0) || !(diameter > 0)) {
    throw new RangeError('flameHeight: heatReleaseKw must be >= 0 and diameter > 0');
  }
  return Math.max(0, 0.235 * heatReleaseKw ** 0.4 - 1.02 * diameter);
}

// C2 value noise in [-1, 1] on the integer lattice hash (no string or array allocation).
function noise(x, seed) {
  const i = Math.floor(x);
  const f = x - i;
  const s = f * f * f * (f * (f * 6 - 15) + 10);
  return (hash2(i, 17, seed) * (1 - s) + hash2(i + 1, 17, seed) * s) * 2 - 1;
}

// C2 periodic value noise in [-1, 1] wrapping smoothly over `cells` integer lattice intervals.
function noisePeriodic(u, cells, seed) {
  const x = u * cells;
  const i = Math.floor(x);
  const f = x - i;
  const s = f * f * f * (f * (f * 6 - 15) + 10);
  const i0 = ((i % cells) + cells) % cells;
  const i1 = (i0 + 1) % cells;
  return (hash2(i0, 17, seed) * (1 - s) + hash2(i1, 17, seed) * s) * 2 - 1;
}

export function createFlickerState() {
  return { gain: 1, height: 1, width: 1, leanX: 0, leanZ: 0, puff: 0, frequency: 0 };
}

/**
 * Evaluates one source at time `t` seconds into `out` and returns it.
 *
 *   class      one of `FLICKER_CLASSES`
 *   diameter   burner diameter in metres; sets the puffing frequency
 *   draught    0 still air .. 1 disturbed .. 2 strong; scales puffing and lean
 *   flames     independent flames pooled into one light; modulation falls as 1 / sqrt(n)
 *   modulation overrides the class depth
 *   fault      tube only: 0 healthy .. 1 failing, authored dropouts below 3 Hz
 *   windLeanX, windLeanZ   steady lean in radians from a wind (see `applyDraught`)
 *   gutter     0 burning .. 1 almost blown out; shrinks the flame and its light together
 *   loopPeriod optional period in seconds; when > 0, snaps puffing and noise rates to exact
 *              integer harmonics and wraps lattice phases so t = 0 and t = loopPeriod match
 *              bit-for-bit with smooth continuity across the seam
 *
 * `gain` multiplies flux; `height`, `width`, `leanX`, and `leanZ` (radians) shape the mesh.
 * Height leads the light with the same phase, so gain and height always correlate.
 */
export function evalFlicker(t, opts = null, out = null, loopPeriodOverride = 0) {
  const o = opts || FLICKER_MODELS.steady;
  const res = out || createFlickerState();
  const spec = FLICKER_MODELS[o.class || 'steady'];
  if (!spec) {
    throw new RangeError(`evalFlicker: unknown class "${String(o.class)}" (expected ${FLICKER_CLASSES.join(', ')})`);
  }
  const seed = (o.seed ?? 1) | 0;
  const draught = o.draught ?? (spec.class === 'flame' || spec.class === 'arc' ? 1 : 0);
  const flames = Math.max(1, o.flames ?? 1);
  const pooled = 1 / Math.sqrt(flames);
  const depth = (o.modulation ?? spec.modulation) * draught;
  const lp = loopPeriodOverride > 0 ? loopPeriodOverride : (o.loopPeriod > 0 ? o.loopPeriod : 0);

  res.gain = 1;
  res.height = 1;
  res.width = 1;
  res.leanX = 0;
  res.leanZ = 0;
  res.puff = 0;
  res.frequency = 0;

  if (spec.class === 'steady') return res;

  let time = t;
  let u = 0;
  if (lp > 0) {
    time = ((t % lp) + lp) % lp;
    if (time >= lp) time = 0;
    u = time / lp;
  }

  if (spec.class === 'tube') {
    const fault = Math.min(1, Math.max(0, o.fault ?? 0));
    if (fault > 0) {
      let cell;
      let f;
      if (lp > 0) {
        const cells = Math.max(2, Math.round(2.6 * lp));
        const x = u * cells;
        const idx = Math.floor(x);
        cell = ((idx % cells) + cells) % cells;
        f = x - idx;
      } else {
        cell = Math.floor(t * 2.6);
        f = t * 2.6 - cell;
      }
      const drop = hash2(cell, 29, seed) < 0.55 * fault ? 1 : 0;
      const env = f < 0.12 ? f / 0.12 : f > 0.70 ? Math.max(0, (1 - f) / 0.30) : 1;
      res.gain = 1 - 0.75 * drop * env * fault;
    }
    return res;
  }

  const slow = lp > 0
    ? noisePeriodic(u, Math.max(2, Math.round(0.83 * lp)), seed * 31 + 7)
    : noise(t * 0.83, seed * 31 + 7);
  if (spec.class === 'raster') {
    res.gain = 1 + spec.drift * slow;
    return res;
  }

  const rawF0 = spec.class === 'arc' ? 4.2 : puffingFrequency(o.diameter ?? 0.02);
  const f0 = lp > 0 ? Math.max(1, Math.round(rawF0 * lp)) / lp : rawF0;
  const phaseJitter = lp > 0
    ? noisePeriodic(u, Math.max(2, Math.round(0.7 * lp)), seed * 17 + 3)
    : noise(t * 0.7, seed * 17 + 3);
  const phase = TAU * f0 * time + 1.6 * phaseJitter + seed * 0.7;
  const puff = 0.78 * Math.sin(phase) + 0.22 * Math.sin(2 * phase + 0.6);
  res.frequency = f0;
  res.puff = puff;
  res.gain = Math.max(0, 1 + pooled * (depth * puff + spec.drift * slow));
  if (spec.class === 'arc') return res;

  // Taller flames radiate more; the mesh swings further than the light it emits.
  const stretch = depth * puff + spec.drift * slow;
  res.height = Math.max(0.2, 1 + 1.35 * stretch);
  res.width = Math.max(0.4, 1 - 0.45 * stretch);
  const lean = 0.05 * draught;
  const leanNoiseX = lp > 0
    ? noisePeriodic(u, Math.max(2, Math.round(1.3 * lp)), seed * 13 + 11)
    : noise(t * 1.3, seed * 13 + 11);
  const leanNoiseZ = lp > 0
    ? noisePeriodic(u, Math.max(2, Math.round(1.1 * lp)), seed * 19 + 23)
    : noise(t * 1.1, seed * 19 + 23);
  res.leanX = lean * (0.7 * leanNoiseX + 0.3 * puff);
  res.leanZ = lean * leanNoiseZ;
  if (o.windLeanX) res.leanX += o.windLeanX;
  if (o.windLeanZ) res.leanZ += o.windLeanZ;
  if (o.gutter > 0) {
    const keep = 1 - 0.82 * Math.min(1, o.gutter);
    res.gain *= keep;
    res.height *= 0.35 + 0.65 * keep;
    res.width *= 0.6 + 0.4 * keep;
  }
  return res;
}

/** Light output alone, for callers that do not move a mesh. */
const _gainScratch = createFlickerState();
export function flickerGain(t, opts) {
  return evalFlicker(t, opts, _gainScratch).gain;
}
