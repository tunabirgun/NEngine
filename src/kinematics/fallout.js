/**
 * NEngine Falling & Drifting Matter (Closed Form)
 *
 * Fall speeds, drop sizes, and carrying limits for rain, snow, leaves, dust, and sand.
 * Values carry a basis tag: `measured`, `compiled`, `derived`, `design`, or `unverified`.
 */

import { clamp } from './springs.js';

function finite(v, label, fn, min = -Infinity, max = Infinity) {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) {
    throw new RangeError(`${fn}: ${label} must be finite within [${min}, ${max}] (got ${String(v)})`);
  }
  return v;
}

/**
 * Terminal speed in m/s of a raindrop of diameter `mm`: v = 9.65 - 10.3 exp(-0.6 D), the
 * fit used by Bringi, Thurai & Baumgardner (2018) for 0.5 to 5 mm; smaller drops go linearly
 * to zero.
 */
export function rainFallSpeed(mm) {
  finite(mm, 'diameter', 'rainFallSpeed', 0, 9);
  const at = (d) => 9.65 - 10.3 * Math.exp(-0.6 * d);
  return mm >= 0.5 ? at(mm) : (at(0.5) * mm) / 0.5;
}

/** Snow fall-speed laws V = a D^b with D in mm (Locatelli & Hobbs 1974). */
export const SNOW_TYPES = Object.freeze({
  dendrite: Object.freeze({ label: 'Rimed dendrites', a: 0.62, b: 0.33, size: Object.freeze([2, 8]), sway: 0.16, basis: 'measured' }),
  aggregate: Object.freeze({ label: 'Aggregates', a: 0.82, b: 0.12, size: Object.freeze([3, 12]), sway: 0.12, basis: 'measured' }),
  graupel: Object.freeze({ label: 'Graupel', a: 1.3, b: 0.66, size: Object.freeze([1, 3]), sway: 0.02, basis: 'measured' }),
});

/** Terminal speed in m/s of a snow particle of `mm` across. */
export function snowFallSpeed(mm, type = 'aggregate') {
  finite(mm, 'diameter', 'snowFallSpeed', 0.1, 40);
  const law = SNOW_TYPES[type];
  if (!law) throw new RangeError(`snowFallSpeed: unknown type "${String(type)}" (expected ${Object.keys(SNOW_TYPES).join(', ')})`);
  return law.a * mm ** law.b;
}

/** Leaf fall in still air; no field measurement was found, so these are design values. */
export const LEAF_FALL = Object.freeze({ speed: Object.freeze([0.8, 1.6]), flutter: Object.freeze([1, 2]), basis: 'design' });

const rate = (id, mm, label) => Object.freeze({ id, rate: mm, label });

/** Rain rates in mm/h: light under 2.5, moderate to 7.6 or 10, heavy to 50, violent above. */
export const RAIN_RATES = Object.freeze({
  drizzle: rate('drizzle', 0.6, 'Drizzle'),
  light: rate('light', 2, 'Light rain'),
  steady: rate('steady', 6, 'Steady rain'),
  heavy: rate('heavy', 20, 'Heavy rain'),
  downpour: rate('downpour', 60, 'Downpour'),
});

export const MARSHALL_PALMER_N0 = 8000;

/** Slope in 1/mm of the Marshall-Palmer drop-size distribution for a rate in mm/h. */
export const dropSizeSlope = (mmPerHour) => 4.1 * Math.max(0.05, mmPerHour) ** -0.21;

/** Drops per cubic metre between two diameters (mm) at a rain rate. */
export function dropConcentration(mmPerHour, from = 0.5, to = 5) {
  if (!(mmPerHour > 0)) return 0;
  const s = dropSizeSlope(mmPerHour);
  return (MARSHALL_PALMER_N0 / s) * (Math.exp(-s * from) - Math.exp(-s * to));
}

/** Diameter in mm below which a share `q` of the drops between two diameters lies. */
export function dropQuantile(q, mmPerHour, from = 0.5, to = 5) {
  const s = dropSizeSlope(mmPerHour);
  return from - Math.log(1 - clamp(q, 0, 1) * (1 - Math.exp(-s * (to - from)))) / s;
}

/** Angle from the vertical, in radians, of anything falling at `fall` in a wind `speed`. */
export const slantAngle = (speed, fall) => Math.atan2(speed, fall);

/** Length in metres a drop smears over an exposure in seconds. */
export const streakLength = (speed, exposure) => speed * exposure;

/** 10 m wind in m/s at which dust and dry sand start to move (Beaufort 4 land sign). */
export const DUST_LIFT_SPEED = 5.5;

/** Share 0..1 of full sand or dust transport at a 10 m wind speed; cubic above threshold. */
export function dustTransport(speed, threshold = DUST_LIFT_SPEED, full = 14) {
  if (!(speed > threshold)) return 0;
  return clamp((speed ** 3 - threshold ** 2 * speed) / (full ** 3 - threshold ** 2 * full), 0, 1);
}

/** Angle of repose in degrees; the steepest slope a heap of the material keeps. */
export const REPOSE_ANGLE = Object.freeze({
  dry_sand: 34, wet_sand: 45, gravel: 30, crushed_stone: 45, soil: 45, ash: 40, snow: 38,
});

/** Breath shows as mist in cold air: 0 above 12 degrees C, full below 0 (design ramp). */
export const breathVisibility = (celsius) => 1 - clamp(celsius / 12, 0, 1);
