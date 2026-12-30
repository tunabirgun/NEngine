/**
 * NEngine Kinematics — Closed-Form Fluid Slosh, Ballistic Pour Stream & Spill Puddle Dynamics
 *
 * Strictly zero-dependency pure numeric ESM (zero Three.js imports), frame-pure,
 * zero-persistent-state, zero-GC when caller supplies `out`, and 100% deterministic
 * under arbitrary forward / reverse / shuffled seek evaluation.
 *
 * Physics references:
 * - Dodge, F. T. (2000). The New "Dynamic Behavior of Liquids in Moving Containers"
 *   (fundamental antisymmetric Bessel mode epsilon_11 = 1.8412).
 * - Bernoulli + continuity tapering for free-falling laminar pour streams.
 * - Area-preserving sessile equilibrium film puddle spread with deterministic ballistic droplets.
 */

import { clamp } from './springs.js';
import { pourFraction, pourSlope, pourSlopeBound } from './beverage_flow.js';

const PI = Math.PI;
const TAU = Math.PI * 2;
const EPSILON_11 = 1.8412; // First root of J_1'(x) = 0 (fundamental antisymmetric slosh mode)
const DEFAULT_GRAVITY = 9.81;

/**
 * Physical fluid property presets.
 * - viscosityDamping: fundamental slosh damping ratio zeta in [0.04, 0.25]
 * - filmThickness: equilibrium sessile puddle film thickness h_film (metres)
 * - contactAngleDeg: static wetting contact angle on sealed wood/stone (degrees)
 * - density: liquid mass density (kg / m^3)
 */
export const FLUID_PRESETS = Object.freeze({
  water: Object.freeze({
    viscosityDamping: 0.05,
    filmThickness: 0.003,
    contactAngleDeg: 68,
    density: 998,
  }),
  whiskey: Object.freeze({
    viscosityDamping: 0.08,
    filmThickness: 0.0024,
    contactAngleDeg: 42,
    density: 940,
  }),
  wine: Object.freeze({
    viscosityDamping: 0.065,
    filmThickness: 0.0028,
    contactAngleDeg: 54,
    density: 990,
  }),
  coffee: Object.freeze({
    viscosityDamping: 0.09,
    filmThickness: 0.003,
    contactAngleDeg: 65,
    density: 1005,
  }),
  syrup: Object.freeze({
    viscosityDamping: 0.24,
    filmThickness: 0.0055,
    contactAngleDeg: 84,
    density: 1370,
  }),
});

// Art-directed defaults for a typical serving. Foam contributes to damping
// independently of the bulk liquid's resistance to flow. Times are in seconds.
const thin = { pourSeconds: 1.5, pourSkew: 0, pourPulse: 0, spreadTau: 0.3, splash: 1,
  sipMl: 19, sipSeconds: 0.40 };
const hot = { ...thin, pourSkew: 0.04, sipMl: 9, sipSeconds: 0.48 };
const spirit = { ...thin, pourSkew: -0.12, sipMl: 7, sipSeconds: 0.43 };
const fizzy = { ...thin, pourSeconds: 1.8, pourSkew: 0.08, pourPulse: 0.20,
  splash: 0.92, sipMl: 14, sipSeconds: 0.46 };
const malt = { ...fizzy, pourSeconds: 1.95, pourPulse: 0.13, spreadTau: 0.36,
  splash: 0.77, sipMl: 18, sipSeconds: 0.448 };
const creamy = { ...thin, pourSeconds: 1.75, pourSkew: 0.19, spreadTau: 0.41,
  splash: 0.76, sipMl: 16, sipSeconds: 0.47 };
const thick = { ...creamy, pourSeconds: 2.7, pourSkew: 0.48, pourPulse: 0.09,
  spreadTau: 0.78, splash: 0.36, sipMl: 10, sipSeconds: 0.55 };

function drink(base, flow, properties) {
  return Object.freeze({ ...base, ...flow, ...properties });
}

const { water, coffee, wine, whiskey } = FLUID_PRESETS;
export const BEVERAGE_PRESETS = Object.freeze({
  water: drink(water, thin),
  coffee: drink(coffee, hot),
  tea: drink(water, hot, { viscosityDamping: 0.06, density: 997, pourSkew: -0.04, sipMl: 11 }),
  wine: drink(wine, thin, { pourSkew: -0.08, sipMl: 12, sipSeconds: 0.45 }),
  whiskey: drink(whiskey, spirit),
  liquor: drink(whiskey, spirit, { viscosityDamping: 0.075, pourSkew: -0.09, sipMl: 8 }),
  vodka: drink(whiskey, spirit, { viscosityDamping: 0.07, density: 950, pourSkew: -0.15, sipMl: 6 }),
  rum: drink(whiskey, spirit, { viscosityDamping: 0.085, pourSkew: -0.06, filmThickness: 0.0026 }),
  beer: drink(water, malt, { viscosityDamping: 0.115, density: 1010, filmThickness: 0.00325 }),
  lager: drink(water, malt, { viscosityDamping: 0.10, density: 1008, filmThickness: 0.0031, pourPulse: 0.16, sipMl: 20 }),
  stout: drink(water, malt, { viscosityDamping: 0.15, density: 1016, filmThickness: 0.0037,
    pourPulse: 0.07, pourSkew: 0.18, spreadTau: 0.45, splash: 0.65, sipMl: 15, sipSeconds: 0.49 }),
  espresso: drink(coffee, hot, { viscosityDamping: 0.12, filmThickness: 0.0033, pourSkew: 0.12, sipMl: 6 }),
  cappuccino: drink(coffee, creamy, { viscosityDamping: 0.19, density: 1020, filmThickness: 0.0039,
    pourSkew: 0.26, splash: 0.6, sipMl: 9, sipSeconds: 0.51 }),
  latte: drink(coffee, creamy, { viscosityDamping: 0.13, density: 1025, filmThickness: 0.0035,
    pourSkew: 0.16, sipMl: 11, sipSeconds: 0.5 }),
  hotChocolate: drink(coffee, creamy, { viscosityDamping: 0.17, density: 1050, filmThickness: 0.0042,
    pourSkew: 0.32, pourSeconds: 2.1, spreadTau: 0.55, splash: 0.56, sipMl: 8, sipSeconds: 0.53 }),
  matcha: drink(water, hot, { viscosityDamping: 0.107, density: 1003, filmThickness: 0.0032,
    pourSkew: 0.09, splash: 0.86, sipMl: 10 }),
  milk: drink(water, creamy, { viscosityDamping: 0.095, density: 1030, filmThickness: 0.0034, pourSkew: 0.13 }),
  oatMilk: drink(water, creamy, { viscosityDamping: 0.125, density: 1020, filmThickness: 0.0037, sipMl: 15 }),
  orangeJuice: drink(water, creamy, { viscosityDamping: 0.11, density: 1045, filmThickness: 0.00355,
    pourSkew: 0.17, pourPulse: 0.04, sipMl: 17 }),
  appleJuice: drink(water, thin, { viscosityDamping: 0.072, density: 1040, filmThickness: 0.00315, pourSkew: 0.055, sipMl: 18 }),
  lemonade: drink(water, thin, { viscosityDamping: 0.067, density: 1030, filmThickness: 0.00305, pourSkew: 0.025, sipMl: 17 }),
  smoothie: drink(water, thick, { viscosityDamping: 0.22, density: 1060, filmThickness: 0.0052 }),
  milkshake: drink(water, thick, { viscosityDamping: 0.245, density: 1050, filmThickness: 0.006,
    pourSeconds: 3.1, pourSkew: 0.59, pourPulse: 0.06, spreadTau: 0.94, splash: 0.25, sipMl: 8, sipSeconds: 0.58 }),
  ayran: drink(water, creamy, { viscosityDamping: 0.145, density: 1035, filmThickness: 0.004,
    pourSeconds: 2, pourSkew: 0.24, spreadTau: 0.5, sipMl: 14, sipSeconds: 0.5 }),
  sparklingWater: drink(water, fizzy, { viscosityDamping: 0.062, pourSkew: 0, sipMl: 16 }),
  cola: drink(water, fizzy, { viscosityDamping: 0.088, density: 1040, filmThickness: 0.0033, pourPulse: 0.24 }),
  gingerAle: drink(water, fizzy, { viscosityDamping: 0.082, density: 1035, filmThickness: 0.0032, sipMl: 15 }),
  champagne: drink(wine, fizzy, { viscosityDamping: 0.092, pourSeconds: 2.15, pourPulse: 0.27, sipMl: 10 }),
  whiteWine: drink(wine, thin, { viscosityDamping: 0.058, pourSkew: -0.11, sipMl: 13, sipSeconds: 0.44 }),
  roseWine: drink(wine, thin, { viscosityDamping: 0.061, pourSkew: -0.095, sipMl: 12, sipSeconds: 0.44 }),
  cider: drink(water, fizzy, { viscosityDamping: 0.098, density: 1012, filmThickness: 0.0031, pourPulse: 0.14, sipMl: 16 }),
});

function frustumCapacityMl(rBottom, rTop, yMin, yMax) {
  const h = yMax - yMin;
  return (PI * h / 3) * (rBottom * rBottom + rBottom * rTop + rTop * rTop) * 1e6;
}

/**
 * Exact inner wall frustum profiles for drinking & pouring vessels (1:1 metres).
 * Linear inner wall generator: rInner(y) = rBottom + (rTop - rBottom) * (y - yMin) / (yMax - yMin).
 */
export const VESSEL_PROFILES = Object.freeze({
  tumbler: Object.freeze({
    rBottom: 0.031,
    rTop: 0.039,
    yMin: 0.012,
    yMax: 0.084,
    capacityMl: frustumCapacityMl(0.031, 0.039, 0.012, 0.084),
    rimOuterRadius: 0.044,
    baseOuterRadius: 0.035,
    gripY: 0.042,
    spoutRadius: 0.006,
  }),
  mug: Object.freeze({
    rBottom: 0.036,
    rTop: 0.038,
    yMin: 0.010,
    yMax: 0.095,
    capacityMl: frustumCapacityMl(0.036, 0.038, 0.010, 0.095),
    rimOuterRadius: 0.043,
    baseOuterRadius: 0.040,
    gripY: 0.052,
    spoutRadius: 0.0065,
  }),
  wine_glass: Object.freeze({
    rBottom: 0.024,
    rTop: 0.035,
    yMin: 0.095,
    yMax: 0.185,
    capacityMl: frustumCapacityMl(0.024, 0.035, 0.095, 0.185),
    rimOuterRadius: 0.037,
    baseOuterRadius: 0.034,
    gripY: 0.062,
    spoutRadius: 0.0055,
  }),
  bottle: Object.freeze({
    rBottom: 0.036,
    rTop: 0.015,
    yMin: 0.014,
    yMax: 0.255,
    capacityMl: frustumCapacityMl(0.036, 0.015, 0.014, 0.255),
    rimOuterRadius: 0.018,
    baseOuterRadius: 0.042,
    gripY: 0.110,
    spoutRadius: 0.006,
  }),
  pitcher: Object.freeze({
    rBottom: 0.056,
    rTop: 0.044,
    yMin: 0.012,
    yMax: 0.212,
    capacityMl: frustumCapacityMl(0.056, 0.044, 0.012, 0.212),
    rimOuterRadius: 0.049,
    baseOuterRadius: 0.061,
    gripY: 0.112,
    spoutRadius: 0.0085,
  }),
});

// --- Pure numeric validation & zero-GC scratch helpers ---

function assertFinite(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${label} must be a finite number (got ${value})`);
  }
}

function assertPositive(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${label} must be a positive finite number (got ${value})`);
  }
}

function assertNonNegative(value, label) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative finite number (got ${value})`);
  }
}

function readVec3Validated(src, dst, label) {
  let x;
  let y;
  let z;
  if (Array.isArray(src) || ArrayBuffer.isView(src)) {
    x = src[0];
    y = src[1];
    z = src[2];
  } else if (src && typeof src === 'object') {
    x = src.x;
    y = src.y;
    z = src.z;
  } else {
    throw new RangeError(`${label} must be a 3D vector`);
  }
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
    throw new RangeError(`${label} components must be finite numbers`);
  }
  dst[0] = x;
  dst[1] = y;
  dst[2] = z;
}

function readMotionSample(sample, dstPos, dstTilt) {
  let px = 0;
  let py = 0;
  let pz = 0;
  let tx = 0;
  let tz = 0;
  if (Array.isArray(sample) || ArrayBuffer.isView(sample)) {
    px = sample[0];
    py = sample[1];
    pz = sample[2];
  } else if (sample && typeof sample === 'object') {
    if (sample.pos) {
      const p = sample.pos;
      if (Array.isArray(p) || ArrayBuffer.isView(p)) {
        px = p[0];
        py = p[1];
        pz = p[2];
      } else {
        px = p.x;
        py = p.y;
        pz = p.z;
      }
    } else {
      px = sample.x ?? 0;
      py = sample.y ?? 0;
      pz = sample.z ?? 0;
    }
    if (sample.tiltX !== undefined) tx = sample.tiltX;
    else if (sample.pitch !== undefined) tx = sample.pitch;
    if (sample.tiltZ !== undefined) tz = sample.tiltZ;
    else if (sample.roll !== undefined) tz = sample.roll;
  }
  if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
    throw new RangeError('containerMotionFn returned non-finite position');
  }
  if (!Number.isFinite(tx) || !Number.isFinite(tz)) {
    throw new RangeError('containerMotionFn returned non-finite tilt');
  }
  dstPos[0] = px;
  dstPos[1] = py;
  dstPos[2] = pz;
  if (dstTilt) {
    dstTilt[0] = tx;
    dstTilt[1] = tz;
  }
}

// Deterministic FNV-1a + Murmur3 finalizer hash matching core/math.js `hash01`.
function hashSeed(seed, salt = 0) {
  let h = (2166136261 ^ (salt | 0)) >>> 0;
  const text = typeof seed === 'string' ? seed : String(Math.round((Number(seed) || 0) * 10007));
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  h = (h + 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

function hash01(seed, salt = 0) {
  return hashSeed(seed, salt) / 4294967296;
}

function resolveFluidPreset(fluid) {
  if (fluid == null) return BEVERAGE_PRESETS.water;
  if (typeof fluid === 'string') {
    const p = Object.hasOwn(BEVERAGE_PRESETS, fluid) ? BEVERAGE_PRESETS[fluid] :
      Object.hasOwn(FLUID_PRESETS, fluid) ? FLUID_PRESETS[fluid] : null;
    if (!p) throw new RangeError(`Unknown fluid preset "${fluid}"`);
    return p;
  }
  if (typeof fluid === 'object') return fluid;
  throw new RangeError('Invalid fluid preset');
}

function validateDischarge(skew, pulse) {
  assertFinite(skew, 'pourSkew');
  assertNonNegative(pulse, 'pourPulse');
  if (Math.abs(skew) + pulse >= 1) throw new RangeError('Expected |pourSkew| + pourPulse < 1');
}

function resolveVesselProfile(vessel) {
  if (vessel == null) return VESSEL_PROFILES.tumbler;
  if (typeof vessel === 'string') {
    const p = VESSEL_PROFILES[vessel];
    if (!p) throw new RangeError(`Unknown vessel profile "${vessel}"`);
    return p;
  }
  if (typeof vessel === 'object') {
    assertPositive(vessel.rBottom, 'vessel.rBottom');
    assertPositive(vessel.rTop, 'vessel.rTop');
    assertFinite(vessel.yMin, 'vessel.yMin');
    assertFinite(vessel.yMax, 'vessel.yMax');
    if (vessel.yMax <= vessel.yMin) {
      throw new RangeError('vessel.yMax must be strictly greater than vessel.yMin');
    }
    return vessel;
  }
  throw new RangeError('Invalid vessel profile');
}

// A foot, belly and neck need separate frusta. Integrate the same inner
// rings used to turn the vessel, without counting its walls or foot.
function sectionVolume(a, b) {
  return PI * (b[1] - a[1]) * (a[0] ** 2 + a[0] * b[0] + b[0] ** 2) / 3;
}

/** Inner wall radius at local height `y`. */
export function vesselInnerRadiusAt(profileOrName, y) {
  const p = resolveVesselProfile(profileOrName);
  assertFinite(y, 'y');
  if (p.inner?.length > 2) {
    const rings = p.inner;
    let i = 1;
    while (i < rings.length - 1 && y > rings[i][1]) i++;
    const a = rings[i - 1], b = rings[i];
    return a[0] + (b[0] - a[0]) * clamp((y - a[1]) / (b[1] - a[1]), 0, 1);
  }
  const u = clamp((y - p.yMin) / (p.yMax - p.yMin), 0, 1);
  return p.rBottom + (p.rTop - p.rBottom) * u;
}

/**
 * Exact frustum fluid volume (m^3) from `yMin` up to height `y`.
 */
export function vesselVolumeAtHeight(profileOrName, y) {
  const p = resolveVesselProfile(profileOrName);
  assertFinite(y, 'y');
  const yc = clamp(y, p.yMin, p.yMax);
  const h = yc - p.yMin;
  if (h <= 0) return 0;
  if (p.inner?.length > 2) {
    let volume = 0;
    for (let i = 1; i < p.inner.length; i++) {
      const a = p.inner[i - 1], b = p.inner[i];
      if (yc < b[1]) return volume + sectionVolume(a, [vesselInnerRadiusAt(p, yc), yc]);
      volume += sectionVolume(a, b);
    }
    return volume;
  }
  const r0 = p.rBottom;
  const r1 = vesselInnerRadiusAt(p, yc);
  return (PI * h / 3) * (r0 * r0 + r0 * r1 + r1 * r1);
}

/**
 * Exact fluid surface height `y` in `[yMin, yMax]` corresponding to fill fraction in `[0, 1]`
 * (exact inversion of the conical frustum volume equation).
 */
export function vesselHeightForFill(profileOrName, fill) {
  const p = resolveVesselProfile(profileOrName);
  assertFinite(fill, 'fill');
  const f = clamp(fill, 0, 1);
  if (f <= 0) return p.yMin;
  if (f >= 1) return p.yMax;
  if (p.inner?.length > 2) {
    let remaining = f * vesselVolumeAtHeight(p, p.yMax);
    for (let i = 1; i < p.inner.length; i++) {
      const a = p.inner[i - 1], b = p.inner[i], v = sectionVolume(a, b);
      if (remaining <= v && v > 0) return sectionHeight(a[0], b[0], a[1], b[1], remaining / v);
      remaining -= v;
    }
    return p.yMax;
  }
  return sectionHeight(p.rBottom, p.rTop, p.yMin, p.yMax, f);
}

function sectionHeight(r0, r1, bottom, top, f) {
  const H = top - bottom;
  if (Math.abs(r1 - r0) < 1e-7) {
    return bottom + f * H;
  }
  // Exact cubic frustum volume inversion: (r(y)^3 - r0^3) / (r1^3 - r0^3) = f
  const r0_3 = r0 * r0 * r0;
  const r1_3 = r1 * r1 * r1;
  const rTarget = Math.cbrt(r0_3 + f * (r1_3 - r0_3));
  return bottom + H * clamp((rTarget - r0) / (r1 - r0), 0, 1);
}

// Ephemeral zero-GC scratch buffers (written before read within each call; zero retained state).
const _sloshPos0 = new Float64Array(3);
const _sloshPos1 = new Float64Array(3);
const _sloshPos2 = new Float64Array(3);
const _sloshTiltNow = new Float64Array(2);
const _sloshCbScratch0 = { x: 0, y: 0, z: 0, pos: [0, 0, 0], tiltX: 0, tiltZ: 0 };
const _sloshCbScratch1 = { x: 0, y: 0, z: 0, pos: [0, 0, 0], tiltX: 0, tiltZ: 0 };
const _sloshCbScratch2 = { x: 0, y: 0, z: 0, pos: [0, 0, 0], tiltX: 0, tiltZ: 0 };
const _pourSpoutPos = new Float64Array(3);
const _pourSpoutVel = new Float64Array(3);
const _puddleLobeFreq = new Int32Array([2, 3, 5, 7]);
const _puddleLobeAmp = new Float64Array(4);
const _puddleLobePhase = new Float64Array(4);

/**
 * Closed-form Duhamel convolution solver for fundamental antisymmetric container slosh.
 *
 * Natural frequency:
 *   omega1 = sqrt(1.8412 * (g / R) * tanh(1.8412 * h / R))
 *
 * Adaptive high-resolution causal midpoint quadrature (`taps >= 140`, `ceil(window * omega1 * 4)`)
 * eliminates temporal aliasing even for fast 3.5+ Hz rocks tumblers, with zero persistent state.
 *
 * @param {function(number, object=): (Array<number>|object)} containerMotionFn
 * @param {number} t - Evaluation time in seconds
 * @param {object} [opts]
 * @param {string|object} [opts.vessel='tumbler'] - Vessel profile key or descriptor
 * @param {string|object} [opts.fluid='water'] - Fluid preset key or descriptor
 * @param {number} [opts.fill=0.65] - Fill fraction in [0, 1]
 * @param {number} [opts.radius] - Optional override for effective inner radius R (m)
 * @param {number} [opts.height] - Optional override for inner vessel height H (m)
 * @param {number} [opts.fluidDepth] - Optional override for fluid depth h (m)
 * @param {number} [opts.damping] - Damping ratio zeta in [0.04, 0.25]
 * @param {number} [opts.gravity=9.81] - Gravitational acceleration g (m/s^2)
 * @param {number} [opts.dtAccel=1/120] - Central finite-difference step for acceleration (s)
 * @param {number} [opts.windowDecay=4.6] - Exponential memory window cutoff (~1% residual)
 * @param {number} [opts.taps] - Explicit quadrature tap count (default adaptive >= 140)
 * @param {number} [opts.phiMax] - Soft-clip saturation ceiling (rad)
 * @param {number} [opts.vesselTiltX=0] - Optional static/dynamic container pitch tilt (rad)
 * @param {number} [opts.vesselTiltZ=0] - Optional static/dynamic container roll tilt (rad)
 * @param {object} [out] - Optional reusable output object for zero-GC evaluation
 */
export function evalFluidSlosh(containerMotionFn, t, opts = null, out = null) {
  if (typeof containerMotionFn !== 'function') {
    throw new TypeError('containerMotionFn must be a function');
  }
  assertFinite(t, 't');

  const o = opts || {};
  const profile = resolveVesselProfile(o.vessel ?? o.profile);
  const fluid = resolveFluidPreset(o.fluid);

  const fill = o.fill !== undefined ? o.fill : 0.65;
  assertFinite(fill, 'fill');
  if (fill < 0 || fill > 1) {
    throw new RangeError(`fill must be in [0, 1] (got ${fill})`);
  }

  const H = o.height !== undefined ? o.height : (profile.yMax - profile.yMin);
  assertPositive(H, 'height');

  let h;
  if (o.fluidDepth !== undefined) {
    assertNonNegative(o.fluidDepth, 'fluidDepth');
    h = Math.min(H, o.fluidDepth);
  } else {
    h = vesselHeightForFill(profile, fill) - profile.yMin;
    if (o.height !== undefined) h = fill * H;
  }

  const R = o.radius !== undefined
    ? o.radius
    : vesselInnerRadiusAt(profile, profile.yMin + Math.max(0.5 * h, 0.001));
  assertPositive(R, 'radius');

  const g = o.gravity !== undefined ? o.gravity : DEFAULT_GRAVITY;
  assertPositive(g, 'gravity');

  const rawDamping = o.damping !== undefined ? o.damping : (fluid.viscosityDamping ?? 0.06);
  assertPositive(rawDamping, 'damping');
  const zeta = clamp(rawDamping, 0.04, 0.25);

  const dtAccel = o.dtAccel !== undefined ? o.dtAccel : (1 / 120);
  assertPositive(dtAccel, 'dtAccel');

  const windowDecay = o.windowDecay !== undefined ? o.windowDecay : 4.6;
  assertPositive(windowDecay, 'windowDecay');

  const spillAngle = Math.atan2(Math.max(0, H - h), R);
  const phiMax = o.phiMax !== undefined
    ? o.phiMax
    : Math.min(1.25, Math.max(spillAngle + 0.28, Math.atan2(H, R)));
  assertPositive(phiMax, 'phiMax');

  const res = out || {
    tilt: [0, 0],
    tiltX: 0,
    tiltZ: 0,
    rawTiltX: 0,
    rawTiltZ: 0,
    tiltMag: 0,
    omega1: 0,
    freqHz: 0,
    damping: 0,
    waveAmp: 0,
    crestHeight: 0,
    spillAngle: 0,
    phiMax: 0,
    spillRate: 0,
    spilling: false,
    taps: 0,
  };
  if (!res.tilt) res.tilt = [0, 0];

  // Empty vessel: zero slosh, zero spill.
  if (h <= 1e-9 || fill <= 0) {
    res.tilt[0] = 0;
    res.tilt[1] = 0;
    res.tiltX = 0;
    res.tiltZ = 0;
    res.rawTiltX = 0;
    res.rawTiltZ = 0;
    res.tiltMag = 0;
    res.omega1 = 0;
    res.freqHz = 0;
    res.damping = zeta;
    res.waveAmp = 0;
    res.crestHeight = 0;
    res.spillAngle = spillAngle;
    res.phiMax = phiMax;
    res.spillRate = 0;
    res.spilling = false;
    res.taps = 0;
    return res;
  }

  // Exact Dodge/Abramson fundamental antisymmetric cylindrical slosh angular frequency.
  const omega1 = Math.sqrt(EPSILON_11 * (g / R) * Math.tanh(EPSILON_11 * (h / R)));
  const omegaD = omega1 * Math.sqrt(Math.max(1e-8, 1 - zeta * zeta));
  const decayRate = zeta * omega1;
  const windowSec = windowDecay / Math.max(1e-4, decayRate);

  // Adaptive tap count >= 140 and >= ceil(windowSec * omega1 * 4) so 3.5+ Hz slosh has zero aliasing.
  let taps;
  if (o.taps !== undefined) {
    if (!Number.isFinite(o.taps) || o.taps < 1) {
      throw new RangeError(`taps must be a positive finite integer (got ${o.taps})`);
    }
    taps = Math.round(o.taps);
  } else {
    taps = Math.max(140, Math.min(560, Math.ceil(windowSec * omega1 * 4)));
  }

  const dTau = windowSec / taps;
  const invDt2 = 1 / (dtAccel * dtAccel);
  const gain = (omega1 * omega1) / (g * omegaD);

  // Sample container's own tilt at current time t (if supplied by containerMotionFn or opts).
  _sloshTiltNow[0] = 0;
  _sloshTiltNow[1] = 0;
  readMotionSample(containerMotionFn(t, _sloshCbScratch1), _sloshPos1, _sloshTiltNow);
  const vTiltX = (o.vesselTiltX !== undefined ? o.vesselTiltX : 0) + _sloshTiltNow[0];
  const vTiltZ = (o.vesselTiltZ !== undefined ? o.vesselTiltZ : 0) + _sloshTiltNow[1];
  assertFinite(vTiltX, 'vesselTiltX');
  assertFinite(vTiltZ, 'vesselTiltZ');

  // Causal midpoint Duhamel convolution over horizontal container acceleration.
  // Stack-local scalars preserve full re-entrancy even if containerMotionFn invokes nested evaluators.
  let convAx = 0;
  let convAz = 0;
  for (let k = 0; k < taps; k++) {
    const tau = (k + 0.5) * dTau;
    const tk = t - tau;
    const kernel = Math.exp(-decayRate * tau) * Math.sin(omegaD * tau) * dTau;

    readMotionSample(containerMotionFn(tk - dtAccel, _sloshCbScratch0), _sloshPos0, null);
    const x0 = _sloshPos0[0];
    const z0 = _sloshPos0[2];

    readMotionSample(containerMotionFn(tk, _sloshCbScratch1), _sloshPos1, null);
    const x1 = _sloshPos1[0];
    const z1 = _sloshPos1[2];

    readMotionSample(containerMotionFn(tk + dtAccel, _sloshCbScratch2), _sloshPos2, null);
    const x2 = _sloshPos2[0];
    const z2 = _sloshPos2[2];

    const ax = (x2 - 2 * x1 + x0) * invDt2;
    const az = (z2 - 2 * z1 + z0) * invDt2;

    convAx += kernel * ax;
    convAz += kernel * az;
  }

  // Inertial slosh tilt: +X accel pushes fluid toward -X (negative tiltZ); +Z accel pushes toward -Z (positive tiltX).
  const rawTiltZ = -gain * convAx + vTiltZ;
  const rawTiltX = gain * convAz + vTiltX;
  const rawMag = Math.hypot(rawTiltX, rawTiltZ);

  // Soft-clipped physical tilt: tilt = phiMax * tanh(rawTilt / phiMax) along slosh direction.
  let tiltX = 0;
  let tiltZ = 0;
  let tiltMag = 0;
  if (rawMag > 1e-12) {
    tiltMag = phiMax * Math.tanh(rawMag / phiMax);
    const scale = tiltMag / rawMag;
    tiltX = rawTiltX * scale;
    tiltZ = rawTiltZ * scale;
  }

  const waveAmp = R * Math.tan(tiltMag);
  const crestHeight = h + waveAmp;

  // Instantaneous rim overflow rate (m^3/s) via broad-crested weir law when exceeding spillAngle.
  let spillRate = 0;
  if (rawMag > spillAngle) {
    const effAngle = Math.min(1.45, rawMag);
    const hOver = Math.max(0, R * (Math.tan(effAngle) - Math.tan(spillAngle)));
    const excessAng = effAngle - spillAngle;
    const weirWidth = 2 * R * Math.sqrt(clamp(2 * excessAng, 0.05, 1));
    const mobility = thin.pourSeconds / (fluid.pourSeconds ?? thin.pourSeconds);
    spillRate = 0.62 * mobility * weirWidth * Math.sqrt(2 * g) * Math.pow(hOver, 1.5);
  }

  res.tilt[0] = tiltX;
  res.tilt[1] = tiltZ;
  res.tiltX = tiltX;
  res.tiltZ = tiltZ;
  res.rawTiltX = rawTiltX;
  res.rawTiltZ = rawTiltZ;
  res.tiltMag = tiltMag;
  res.omega1 = omega1;
  res.freqHz = omega1 / TAU;
  res.damping = zeta;
  res.waveAmp = waveAmp;
  res.crestHeight = crestHeight;
  res.spillAngle = spillAngle;
  res.phiMax = phiMax;
  res.spillRate = spillRate;
  res.spilling = spillRate > 0;
  res.taps = taps;
  return res;
}

/**
 * Exact volume-conserving ballistic pour stream evaluator.
 *
 * Guarantees exact volume conservation |V_src + V_inFlight + V_dst - V0| < 1e-9 across all t:
 *   V_released(t) = V0 * pourFraction((t - tStart) / (tEnd - tStart))
 *   V_arrived(t)  = V_released(t - t_flight)
 *   V_inFlight(t) = V_released(t) - V_arrived(t)
 *   V_src(t)      = V0 - V_released(t)
 *
 * With a fluid, each section carries the discharge at its launch time,
 * r² = Q(t - age) / (pi * speed). An explicit spout radius limits the
 * visual width. Omitting fluid keeps the legacy fixed inlet radius.
 * flowRate and arrivingRate are in m³/s, all masses in kg.
 *
 * @param {Array<number>|object} spoutPos - World/stage spout position [x, y, z]
 * @param {Array<number>|object} spoutVel - World/stage initial stream exit velocity [vx, vy, vz]
 * @param {number} targetY - Receiving liquid surface elevation (m)
 * @param {number} t - Evaluation time in seconds
 * @param {object} [opts]
 * @param {number} [opts.tStart=0] - Pour onset time (s)
 * @param {number} [opts.tEnd] - Shutoff time (s), defaults to the beverage duration after onset
 * @param {string|object} [opts.fluid] - Beverage key or fluid descriptor
 * @param {number} [opts.volume=0.00015] - Total poured volume V0 (m^3; 150 ml default)
 * @param {number} [opts.spoutRadius] - Spout radius (m), legacy default 0.006
 * @param {number} [opts.samples=16] - Number of centerline sample points (>= 2)
 * @param {number} [opts.gravity=9.81] - Gravitational acceleration (m/s^2)
 * @param {number} [opts.minFallSpeed=0.15] - Lower bound on exit speed v0 for continuity ratio
 * @param {object} [out] - Optional reusable output object for zero-GC evaluation
 */
export function evalPourStream(spoutPos, spoutVel, targetY, t, opts = null, out = null) {
  readVec3Validated(spoutPos, _pourSpoutPos, 'spoutPos');
  readVec3Validated(spoutVel, _pourSpoutVel, 'spoutVel');
  assertFinite(targetY, 'targetY');
  assertFinite(t, 't');

  const o = opts || {};
  const fluid = resolveFluidPreset(o.fluid);
  const skew = fluid.pourSkew ?? 0;
  const pulse = fluid.pourPulse ?? 0;
  const density = fluid.density ?? water.density;
  const splash = fluid.splash ?? 1;
  validateDischarge(skew, pulse);
  assertPositive(density, 'density');
  assertNonNegative(splash, 'splash');
  const tStart = o.tStart !== undefined ? o.tStart : 0;
  const tEnd = o.tEnd !== undefined ? o.tEnd : o.fluid == null ? 1.5 : tStart + (fluid.pourSeconds ?? 1.5);
  assertFinite(tStart, 'tStart');
  assertFinite(tEnd, 'tEnd');
  if (tEnd <= tStart) {
    throw new RangeError(`tEnd (${tEnd}) must be strictly greater than tStart (${tStart})`);
  }

  let V0;
  if (o.volume !== undefined) {
    V0 = o.volume;
  } else if (o.volumeMl !== undefined) {
    assertNonNegative(o.volumeMl, 'volumeMl');
    V0 = o.volumeMl * 1e-6;
  } else {
    V0 = 1.5e-4; // 150 ml
  }
  assertNonNegative(V0, 'volume');

  const spoutRadius = o.spoutRadius !== undefined ? o.spoutRadius : 0.006;
  assertPositive(spoutRadius, 'spoutRadius');

  const g = o.gravity !== undefined ? o.gravity : DEFAULT_GRAVITY;
  assertPositive(g, 'gravity');

  const samples = o.samples !== undefined ? Math.round(o.samples) : 16;
  if (!Number.isFinite(samples) || samples < 2) {
    throw new RangeError(`samples must be an integer >= 2 (got ${o.samples})`);
  }

  const minFallSpeed = o.minFallSpeed !== undefined ? o.minFallSpeed : 0.15;
  assertPositive(minFallSpeed, 'minFallSpeed');

  const x0 = _pourSpoutPos[0];
  const y0 = _pourSpoutPos[1];
  const z0 = _pourSpoutPos[2];
  const vx0 = _pourSpoutVel[0];
  const vy0 = _pourSpoutVel[1];
  const vz0 = _pourSpoutVel[2];

  // Exact ballistic fall time from y0 to targetY under vertical velocity vy0 and gravity g.
  const dropY = y0 - targetY;
  let tFlight = 0;
  if (dropY > 0) {
    const disc = vy0 * vy0 + 2 * g * dropY;
    tFlight = vy0 < 0 ? 2 * dropY / (Math.sqrt(disc) - vy0) : (vy0 + Math.sqrt(disc)) / g;
    if (tFlight < 0) tFlight = 0;
  } else if (vy0 > 0) {
    // Upward launch that still peaks above targetY and falls back down to targetY
    const disc = vy0 * vy0 + 2 * g * dropY;
    if (disc >= 0) {
      tFlight = (vy0 + Math.sqrt(disc)) / g;
    }
  }

  const duration = tEnd - tStart;
  const uNow = (t - tStart) / duration;
  const uArr = (t - tFlight - tStart) / duration;
  const vReleased = V0 * pourFraction(uNow, skew, pulse);
  const vDst = V0 * pourFraction(uArr, skew, pulse);
  const vInFlight = vReleased - vDst;
  const vSrc = V0 - vReleased;

  const meanRate = V0 / duration;
  const flowRate = meanRate * pourSlope(uNow, skew, pulse);
  const arrivingRate = meanRate * pourSlope(uArr, skew, pulse);
  const maxFlowRate = meanRate * pourSlopeBound(skew, pulse);
  const splashIntensity = maxFlowRate > 0 ? clamp(splash * arrivingRate / maxFlowRate, 0, 1) : 0;

  // Active flight age interval [tauMin, tauMax] along the ballistic parabola.
  const tauMin = Math.max(0, t - tEnd);
  const tauMax = Math.min(tFlight, Math.max(0, t - tStart));
  const active = V0 > 0 && t > tStart && t < tEnd + tFlight && tauMax > tauMin + 1e-9;

  // Prepare / reuse output structure with zero steady-state allocations.
  const res = out || {
    active: false,
    tFlight: 0,
    volumeTotal: 0,
    volumeSource: 0,
    volumeReleased: 0,
    volumeInFlight: 0,
    volumeArrived: 0,
    flowRate: 0,
    splashIntensity: 0,
    impactPoint: [0, 0, 0],
    points: [],
    radii: new Float64Array(samples),
    samples,
  };
  if (!res.impactPoint) res.impactPoint = [0, 0, 0];
  if (!res.points) res.points = [];
  if (res.points.length !== samples) {
    const oldLen = res.points.length;
    res.points.length = samples;
    for (let i = oldLen; i < samples; i++) res.points[i] = [0, 0, 0];
  }
  if (!res.radii || res.radii.length !== samples) {
    res.radii = new Float64Array(samples);
  }

  const v0Speed = Math.max(minFallSpeed, Math.hypot(vx0, vy0, vz0));
  const v0Sq = v0Speed * v0Speed;
  const areaScale = o.spoutRadius != null && maxFlowRate > 0
    ? Math.min(1, PI * spoutRadius * spoutRadius * v0Speed / maxFlowRate) : 1;
  const sMin = active ? tauMin : 0;
  const sMax = active ? tauMax : tFlight;
  const span = sMax - sMin;
  const invN = 1 / (samples - 1);

  for (let i = 0; i < samples; i++) {
    const s = i * invN;
    const tau = sMin + s * span;
    const px = x0 + vx0 * tau;
    const py = y0 + vy0 * tau - 0.5 * g * tau * tau;
    const pz = z0 + vz0 * tau;

    const pt = res.points[i];
    pt[0] = px;
    pt[1] = py;
    pt[2] = pz;

    if (o.fluid == null) {
      const speedDown = Math.sqrt(v0Sq + 2 * g * Math.max(0, y0 - py));
      res.radii[i] = spoutRadius * Math.sqrt(v0Speed / speedDown);
    } else {
      const speed = Math.max(minFallSpeed, Math.hypot(vx0, vy0 - g * tau, vz0));
      const rate = active ? meanRate * pourSlope((t - tau - tStart) / duration, skew, pulse) : 0;
      res.radii[i] = Math.sqrt(areaScale * rate / (PI * speed));
    }
  }

  res.impactPoint[0] = x0 + vx0 * tFlight;
  res.impactPoint[1] = targetY;
  res.impactPoint[2] = z0 + vz0 * tFlight;

  res.active = active;
  res.tFlight = tFlight;
  res.volumeTotal = V0;
  res.volumeSource = vSrc;
  res.volumeReleased = vReleased;
  res.volumeInFlight = vInFlight;
  res.volumeArrived = vDst;
  res.massTotal = V0 * density;
  res.massSource = vSrc * density;
  res.massInFlight = vInFlight * density;
  res.massArrived = vDst * density;
  res.flowRate = flowRate;
  res.arrivingRate = arrivingRate;
  res.splashIntensity = splashIntensity;
  res.samples = samples;
  return res;
}

/**
 * Frame-pure spilled puddle & deterministic ballistic splash droplet evaluator.
 *
 * - Cumulative spilled volume V(t) is monotonically non-decreasing and exact-volume-conserved
 *   with vessel drain (`vesselRemaining + volume === totalVolume`).
 * - Equilibrium radius R_eq = sqrt(V / (pi * h_film)), asymptotic spread
 *   R(t) = R_eq * (1 - exp(-dt / spreadTau)) with default spreadTau = 0.3 s.
 * - Multi-lobed radial outline normalized to exact polar area `pi * R(t)^2`, yielding
 *   `|area * h_film - V| / V < 1e-3` at equilibrium and `|area * currentThickness - V| / V < 1e-12` everywhere.
 * - Deterministic seeded (`hash01`) ballistic splash droplets with strict `pos[1] >= surfaceY`.
 *
 * @param {function(number): number|object|number} spillVolumeFnOrParams
 * @param {number} t - Evaluation time in seconds
 * @param {object} [opts]
 * @param {string|object} [opts.fluid='water'] - Fluid preset key or descriptor
 * @param {number} [opts.filmThickness] - Equilibrium film thickness h_film (m; ~0.003 m for water)
 * @param {number} [opts.spreadTau=0.3] - Exponential spread relaxation time constant (s)
 * @param {number} [opts.tStart=0] - Spill onset time (s)
 * @param {number} [opts.surfaceY=0] - Tabletop / floor elevation (m)
 * @param {Array<number>} [opts.center=[0, surfaceY, 0]] - Spill impact center
 * @param {number|string} [opts.seed=1729] - Deterministic seed for lobe harmonics & droplets
 * @param {number} [opts.lobeSamples=72] - Number of radial outline vertices (>= 8)
 * @param {number} [opts.dropletCount=12] - Number of deterministic ballistic droplets (>= 0)
 * @param {number} [opts.gravity=9.81] - Gravitational acceleration (m/s^2)
 * @param {object} [out] - Optional reusable output object for zero-GC evaluation
 */
export function evalSpillPuddle(spillVolumeFnOrParams, t, opts = null, out = null) {
  assertFinite(t, 't');

  const o = opts || {};
  const fluid = resolveFluidPreset(o.fluid);
  const hFilm = o.filmThickness !== undefined ? o.filmThickness : (fluid.filmThickness ?? 0.003);
  assertPositive(hFilm, 'filmThickness');

  const spreadTau = o.spreadTau !== undefined ? o.spreadTau : (fluid.spreadTau ?? 0.3);
  assertPositive(spreadTau, 'spreadTau');
  const splash = fluid.splash ?? 1;
  assertNonNegative(splash, 'splash');

  const surfaceY = o.surfaceY !== undefined ? o.surfaceY : 0;
  assertFinite(surfaceY, 'surfaceY');

  const g = o.gravity !== undefined ? o.gravity : DEFAULT_GRAVITY;
  assertPositive(g, 'gravity');

  const lobeSamples = o.lobeSamples !== undefined ? Math.round(o.lobeSamples) : 72;
  if (!Number.isFinite(lobeSamples) || lobeSamples < 8) {
    throw new RangeError(`lobeSamples must be an integer >= 8 (got ${o.lobeSamples})`);
  }

  const dropletCount = o.dropletCount !== undefined ? Math.round(o.dropletCount) : 12;
  if (!Number.isFinite(dropletCount) || dropletCount < 0) {
    throw new RangeError(`dropletCount must be an integer >= 0 (got ${o.dropletCount})`);
  }

  let cx = 0;
  let cz = 0;
  if (o.center) {
    if (Array.isArray(o.center) || ArrayBuffer.isView(o.center)) {
      if (o.center.length === 2) {
        cx = o.center[0];
        cz = o.center[1];
      } else {
        cx = o.center[0];
        cz = o.center[2];
      }
    } else if (typeof o.center === 'object') {
      cx = o.center.x ?? 0;
      cz = o.center.z ?? 0;
    }
    assertFinite(cx, 'center.x');
    assertFinite(cz, 'center.z');
  }

  let tStart = o.tStart !== undefined ? o.tStart : 0;
  let spillDuration = 0.6;
  let volume = 0;
  let totalVolume = null;

  if (typeof spillVolumeFnOrParams === 'function') {
    volume = spillVolumeFnOrParams(t);
    assertNonNegative(volume, 'spillVolumeFn(t)');
    if (o.totalVolume !== undefined) {
      assertNonNegative(o.totalVolume, 'totalVolume');
      totalVolume = o.totalVolume;
    }
  } else if (typeof spillVolumeFnOrParams === 'number') {
    assertNonNegative(spillVolumeFnOrParams, 'spillVolume');
    volume = t >= tStart ? spillVolumeFnOrParams : 0;
    totalVolume = spillVolumeFnOrParams;
  } else if (spillVolumeFnOrParams && typeof spillVolumeFnOrParams === 'object') {
    const p = spillVolumeFnOrParams;
    tStart = p.tStart !== undefined ? p.tStart : tStart;
    const tEnd = p.tEnd !== undefined ? p.tEnd : tStart + 0.6;
    assertFinite(tStart, 'tStart');
    assertFinite(tEnd, 'tEnd');
    if (tEnd <= tStart) {
      throw new RangeError(`tEnd (${tEnd}) must be strictly greater than tStart (${tStart})`);
    }
    spillDuration = tEnd - tStart;
    if (p.totalVolume !== undefined) {
      totalVolume = p.totalVolume;
    } else if (p.volume !== undefined) {
      totalVolume = p.volume;
    } else if (p.volumeMl !== undefined) {
      assertNonNegative(p.volumeMl, 'volumeMl');
      totalVolume = p.volumeMl * 1e-6;
    } else {
      totalVolume = 1.0e-4;
    }
    assertNonNegative(totalVolume, 'totalVolume');
    const skew = fluid.pourSkew ?? 0;
    const pulse = fluid.pourPulse ?? 0;
    validateDischarge(skew, pulse);
    volume = totalVolume * pourFraction((t - tStart) / spillDuration, skew, pulse);
  } else {
    throw new RangeError('spillVolumeFnOrParams must be a function, number, or parameter object');
  }
  assertFinite(tStart, 'tStart');

  const vesselRemaining = totalVolume !== null ? Math.max(0, totalVolume - volume) : 0;
  const dt = Math.max(0, t - tStart);
  const eqRadius = volume > 0 ? Math.sqrt(volume / (PI * hFilm)) : 0;
  const spreadFactor = dt > 0 ? 1 - Math.exp(-dt / spreadTau) : 0;
  const radius = eqRadius * spreadFactor;

  const seed = o.seed !== undefined ? o.seed : 1729;

  // Deterministic multi-lobed harmonic modulation normalized for exact polar area preservation.
  // Harmonics m in {2, 3, 5, 7} with modest amplitudes keep f(theta) strictly positive in [0.76, 1.24].
  _puddleLobeAmp[0] = 0.06 + 0.06 * hash01(seed, 101);
  _puddleLobeAmp[1] = 0.04 + 0.05 * hash01(seed, 102);
  _puddleLobeAmp[2] = 0.02 + 0.03 * hash01(seed, 103);
  _puddleLobeAmp[3] = 0.01 + 0.02 * hash01(seed, 104);
  _puddleLobePhase[0] = hash01(seed, 201) * TAU;
  _puddleLobePhase[1] = hash01(seed, 202) * TAU;
  _puddleLobePhase[2] = hash01(seed, 203) * TAU;
  _puddleLobePhase[3] = hash01(seed, 204) * TAU;

  // Exact discrete polar RMS normalization:
  //   0.5 * sum_j (alpha * f_j)^2 * dTheta === pi  ==>  alpha = sqrt(2 * pi / (sum_j f_j^2 * dTheta))
  const dTheta = TAU / lobeSamples;
  const res = out || {
    volume: 0,
    totalVolume: 0,
    vesselRemaining: 0,
    filmThickness: hFilm,
    currentThickness: hFilm,
    eqRadius: 0,
    radius: 0,
    area: 0,
    eqArea: 0,
    surfaceY,
    center: [cx, surfaceY, cz],
    radii: new Float64Array(lobeSamples),
    outline: [],
    lobeSamples,
    droplets: [],
    active: false,
  };
  if (!res.center) res.center = [cx, surfaceY, cz];
  res.center[0] = cx;
  res.center[1] = surfaceY;
  res.center[2] = cz;

  if (!res.radii || res.radii.length !== lobeSamples) {
    res.radii = new Float64Array(lobeSamples);
  }
  if (!res.outline) res.outline = [];
  if (res.outline.length !== lobeSamples) {
    const oldLen = res.outline.length;
    res.outline.length = lobeSamples;
    for (let i = oldLen; i < lobeSamples; i++) res.outline[i] = [0, 0];
  }
  if (!res.droplets) res.droplets = [];
  if (res.droplets.length !== dropletCount) {
    const oldLen = res.droplets.length;
    res.droplets.length = dropletCount;
    for (let i = oldLen; i < dropletCount; i++) {
      res.droplets[i] = { pos: [cx, surfaceY, cz], radius: 0.003, active: false };
    }
  }

  let fSqSum = 0;
  for (let j = 0; j < lobeSamples; j++) {
    const th = j * dTheta;
    let f = 1.0;
    for (let k = 0; k < 4; k++) {
      f += _puddleLobeAmp[k] * Math.cos(_puddleLobeFreq[k] * th + _puddleLobePhase[k]);
    }
    res.radii[j] = f;
    fSqSum += f * f;
  }

  const alpha = Math.sqrt(TAU / (fSqSum * dTheta));
  let polarArea = 0;
  for (let j = 0; j < lobeSamples; j++) {
    const th = j * dTheta;
    const rj = radius * alpha * res.radii[j];
    res.radii[j] = rj;
    const pt = res.outline[j];
    pt[0] = cx + rj * Math.cos(th);
    pt[1] = cz + rj * Math.sin(th);
    polarArea += 0.5 * rj * rj * dTheta;
  }

  const eqArea = PI * eqRadius * eqRadius;
  const currentThickness = polarArea > 1e-12 ? volume / polarArea : hFilm;

  // Deterministic seeded ballistic splash droplets (all strictly pos[1] >= surfaceY).
  const launchWindow = Math.min(0.45, Math.max(0.12, spillDuration * 0.65));
  for (let i = 0; i < dropletCount; i++) {
    const saltBase = 500 + i * 7;
    const tLaunch = tStart + hash01(seed, saltBase + 1) * launchWindow;
    const az = hash01(seed, saltBase + 2) * TAU;
    const speedH = splash * (0.16 + hash01(seed, saltBase + 3) * 0.38);
    const speedY = splash * (0.32 + hash01(seed, saltBase + 4) * 0.62);
    const dropR = 0.002 + hash01(seed, saltBase + 5) * 0.0028;
    const r0 = 0.01 + hash01(seed, saltBase + 6) * 0.024;
    const tLand = (2 * speedY) / g;

    const d = res.droplets[i];
    const dtDrop = t - tLaunch;
    const cAz = Math.cos(az);
    const sAz = Math.sin(az);

    if (volume > 1e-12 && dtDrop > 0 && dtDrop < tLand) {
      const rHoriz = r0 + speedH * dtDrop;
      const yArc = speedY * dtDrop - 0.5 * g * dtDrop * dtDrop;
      d.pos[0] = cx + rHoriz * cAz;
      d.pos[1] = surfaceY + (yArc > 0 ? yArc : 0);
      d.pos[2] = cz + rHoriz * sAz;
      d.radius = dropR;
      d.active = true;
    } else if (volume > 1e-12 && dtDrop >= tLand) {
      const rHoriz = r0 + speedH * tLand;
      d.pos[0] = cx + rHoriz * cAz;
      d.pos[1] = surfaceY;
      d.pos[2] = cz + rHoriz * sAz;
      d.radius = dropR;
      d.active = false;
    } else {
      d.pos[0] = cx + r0 * cAz;
      d.pos[1] = surfaceY;
      d.pos[2] = cz + r0 * sAz;
      d.radius = dropR;
      d.active = false;
    }
  }

  res.volume = volume;
  res.totalVolume = totalVolume !== null ? totalVolume : volume;
  res.vesselRemaining = vesselRemaining;
  res.filmThickness = hFilm;
  res.currentThickness = currentThickness;
  res.eqRadius = eqRadius;
  res.radius = radius;
  res.area = polarArea;
  res.eqArea = eqArea;
  res.surfaceY = surfaceY;
  res.lobeSamples = lobeSamples;
  res.active = volume > 1e-12 && radius > 1e-5;
  return res;
}
