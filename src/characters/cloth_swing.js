/**
 * NEngine Dynamic Pendulum Cloth Swing (`clothSwing`)
 *
 * Pure, seek-safe, zero-state secondary cloth dynamics driven by a time-sampled
 * pelvis path `path(tau)`. Reuses the closed-form Duhamel coupled pendulum
 * (`evalCoupledPendulum` in `src/kinematics/secondary.js`) at two garment depths
 * (mid-length and full hem) plus damped torsional yaw lag, aerodynamic stride-drag
 * modulated by vertical pelvis bob, and radial centrifugal flare during turns.
 *
 * Coordinate convention (right-handed Y-up, character local frame):
 *   +Z = character forward (`fwd`), +X = character left (`lat`), +Y = up (`-g`).
 *   - `hemZ > 0`: hem swings forward (e.g. post-stop inertial overshoot)
 *   - `hemZ < 0`: hem trails backward (acceleration lag and forward air drag)
 *   - `hemX > 0`: hem swings left (+X_local); `hemX < 0`: hem swings right (-X_local)
 *   - `twist < 0`: hem lags behind a +yaw (left) turn; `twist > 0`: lags behind -yaw turn
 *   - `flare >= 0`: radial outward bell flare from turning centrifugal load or downward drop
 *
 * Deterministic across forward, reverse, and shuffled frame orders with zero cross-frame
 * mutable state and zero per-frame allocations when `out` is supplied.
 */

import { evalCoupledPendulum } from '../kinematics/secondary.js';
import { clamp } from '../kinematics/springs.js';
import { SOFTNESS_TABLE, bendingLength } from '../library/softness.js';

const PI = Math.PI;
const TAU = Math.PI * 2;
const GRAVITY = 9.81;

/**
 * Calibrated cloth swing profiles.
 *
 * Lighter, lower-areal-mass weaves (`shirt`, `cotton`, `linen`, `silk`) experience stronger
 * air-drag damping relative to their inertia and settle quickly after a stop. Heavier wools
 * (`wool`, `jacket`, `overcoat`, `heavy_wool`, `velvet`, `drape`) carry higher momentum,
 * rebound more noticeably, and settle measurably later.
 */
export const CLOTH_SWING_FABRICS = Object.freeze({
  shirt: Object.freeze({
    key: 'shirt',
    defaultLength: 0.38,
    damping: 0.43,
    lengthScale: 0.26,
    inertiaGain: 0.56,
    dragCoeff: 0.85,
    twistDamping: 0.48,
    twistGain: 0.80,
    flareGain: 0.70,
    maxMidAngle: 0.32,
    maxHemAngle: 0.42,
    maxTwist: 0.36,
    maxFlare: 0.14,
  }),
  cotton: Object.freeze({
    key: 'cotton',
    defaultLength: 0.40,
    damping: 0.42,
    lengthScale: 0.27,
    inertiaGain: 0.58,
    dragCoeff: 0.82,
    twistDamping: 0.46,
    twistGain: 0.82,
    flareGain: 0.72,
    maxMidAngle: 0.33,
    maxHemAngle: 0.43,
    maxTwist: 0.38,
    maxFlare: 0.15,
  }),
  linen: Object.freeze({
    key: 'linen',
    defaultLength: 0.44,
    damping: 0.40,
    lengthScale: 0.28,
    inertiaGain: 0.60,
    dragCoeff: 0.76,
    twistDamping: 0.44,
    twistGain: 0.86,
    flareGain: 0.78,
    maxMidAngle: 0.34,
    maxHemAngle: 0.44,
    maxTwist: 0.40,
    maxFlare: 0.16,
  }),
  wool: Object.freeze({
    key: 'wool',
    defaultLength: 0.52,
    damping: 0.34,
    lengthScale: 0.30,
    inertiaGain: 0.64,
    dragCoeff: 0.62,
    twistDamping: 0.38,
    twistGain: 0.96,
    flareGain: 0.88,
    maxMidAngle: 0.35,
    maxHemAngle: 0.46,
    maxTwist: 0.44,
    maxFlare: 0.18,
  }),
  jacket: Object.freeze({
    key: 'jacket',
    defaultLength: 0.52,
    damping: 0.34,
    lengthScale: 0.30,
    inertiaGain: 0.64,
    dragCoeff: 0.60,
    twistDamping: 0.38,
    twistGain: 0.94,
    flareGain: 0.86,
    maxMidAngle: 0.35,
    maxHemAngle: 0.46,
    maxTwist: 0.44,
    maxFlare: 0.18,
  }),
  overcoat: Object.freeze({
    key: 'overcoat',
    defaultLength: 0.70,
    damping: 0.26,
    lengthScale: 0.32,
    inertiaGain: 0.72,
    dragCoeff: 0.48,
    twistDamping: 0.29,
    twistGain: 1.10,
    flareGain: 1.00,
    maxMidAngle: 0.36,
    maxHemAngle: 0.50,
    maxTwist: 0.48,
    maxFlare: 0.20,
  }),
  heavy_wool: Object.freeze({
    key: 'heavy_wool',
    defaultLength: 0.72,
    damping: 0.25,
    lengthScale: 0.33,
    inertiaGain: 0.74,
    dragCoeff: 0.46,
    twistDamping: 0.28,
    twistGain: 1.12,
    flareGain: 1.02,
    maxMidAngle: 0.36,
    maxHemAngle: 0.50,
    maxTwist: 0.48,
    maxFlare: 0.20,
  }),
  silk: Object.freeze({
    key: 'silk',
    defaultLength: 0.56,
    damping: 0.41,
    lengthScale: 0.25,
    inertiaGain: 0.58,
    dragCoeff: 1.05,
    twistDamping: 0.42,
    twistGain: 1.08,
    flareGain: 1.18,
    maxMidAngle: 0.38,
    maxHemAngle: 0.50,
    maxTwist: 0.48,
    maxFlare: 0.22,
  }),
  velvet: Object.freeze({
    key: 'velvet',
    defaultLength: 0.66,
    damping: 0.29,
    lengthScale: 0.31,
    inertiaGain: 0.68,
    dragCoeff: 0.54,
    twistDamping: 0.32,
    twistGain: 1.04,
    flareGain: 0.96,
    maxMidAngle: 0.36,
    maxHemAngle: 0.48,
    maxTwist: 0.46,
    maxFlare: 0.19,
  }),
  drape: Object.freeze({
    key: 'drape',
    defaultLength: 0.68,
    damping: 0.28,
    lengthScale: 0.31,
    inertiaGain: 0.70,
    dragCoeff: 0.56,
    twistDamping: 0.31,
    twistGain: 1.06,
    flareGain: 1.00,
    maxMidAngle: 0.36,
    maxHemAngle: 0.48,
    maxTwist: 0.46,
    maxFlare: 0.20,
  }),
});

const FABRIC_ALIASES = Object.freeze({
  woollenTweedHeavyOvercoatCloth: 'overcoat',
  heavyWool: 'heavy_wool',
  heavyOvercoat: 'overcoat',
  skirt: 'wool',
  waistcoat: 'jacket',
  woolCloth: 'wool',
  wool_cloth: 'wool',
  silkChiffon: 'silk',
  cottonSingleJersey: 'shirt',
  cottonTwill: 'jacket',
  woolSweaterKnit: 'wool',
  denim: 'overcoat',
  heavyDraperyBlackoutCurtain: 'drape',
  sheerCurtain: 'silk',
});

// Ephemeral module-level scratch containers — overwritten completely on every evaluation,
// never retaining cross-frame state.
const _rawSample = { x: 0, y: 0, z: 0, yaw: 0, pos: [0, 0, 0] };
const _sPrev = { x: 0, y: 0, z: 0, yaw: 0 };
const _sNow = { x: 0, y: 0, z: 0, yaw: 0 };
const _sNext = { x: 0, y: 0, z: 0, yaw: 0 };
const _pelvisOut = {
  x: 0, y: 0, z: 0, yaw: 0,
  vx: 0, vy: 0, vz: 0,
  ax: 0, ay: 0, az: 0,
  velFwd: 0, velLat: 0,
  accFwd: 0, accLat: 0, accUp: 0,
  yawRate: 0, yawAccel: 0,
  speed: 0, centripetalLat: 0,
};
const _sampleOpts = { dt: 1 / 60 };
const _midPend = { thetaX: 0, thetaZ: 0, rawThetaX: 0, rawThetaZ: 0, omegaN: 0, omegaD: 0, windowSec: 0 };
const _hemPend = { thetaX: 0, thetaZ: 0, rawThetaX: 0, rawThetaZ: 0, omegaN: 0, omegaD: 0, windowSec: 0 };
const _pendOpts = {
  length: 0.5,
  damping: 0.4,
  gravity: GRAVITY,
  taps: 28,
  maxAngle: 0.5,
  dtAccel: 1 / 60,
  windowDecay: 4.2,
  method: 'ibp',
};
const _derivedProfile = {
  key: 'wool',
  defaultLength: 0.52,
  damping: 0.40,
  lengthScale: 0.88,
  inertiaGain: 1.05,
  dragCoeff: 0.62,
  twistDamping: 0.42,
  twistGain: 0.98,
  flareGain: 0.92,
  maxMidAngle: 0.36,
  maxHemAngle: 0.48,
  maxTwist: 0.44,
  maxFlare: 0.20,
};

const _figureSwingSpecs = new WeakMap();
const _windHeading = [0, 0, 0];
const _specScratch = { fabric: 'wool', length: 0.52 };
const _figSwingOpts = {
  fabric: 'wool',
  length: 0.52,
  gravity: GRAVITY,
  dt: 1 / 60,
  taps: undefined,
  windowDecay: 4.2,
  dragScale: 1,
  swingScale: 1,
  wind: null,
};

let _activePath = null;

function wrapAngle(rad) {
  let a = (rad + PI) % TAU;
  if (a < 0) a += TAU;
  return a - PI;
}

/**
 * Extracts world-space `{ x, y, z, yaw }` from any pelvis path sample shape:
 * - `{ x, y, z, yaw }`
 * - `{ pos: [x, y, z] | { x, y, z }, yaw }`
 * - Full NEngine pose `{ root: { x, y, z, yaw }, hips: { dx, dy, dz, yaw } }`
 * - Numeric 3-tuple `[x, y, z]` / TypedArray
 */
function readPelvisSample(sample, out) {
  if (!sample) {
    out.x = 0; out.y = 0; out.z = 0; out.yaw = 0;
    return out;
  }
  if (Array.isArray(sample) || ArrayBuffer.isView(sample)) {
    out.x = sample[0] || 0;
    out.y = sample[1] || 0;
    out.z = sample[2] || 0;
    out.yaw = 0;
    return out;
  }
  if (sample.root && typeof sample.root === 'object') {
    const r = sample.root;
    const h = sample.hips;
    const ry = Number.isFinite(r.yaw) ? r.yaw : 0;
    const rx = r.x || 0;
    const ryy = r.y || 0;
    const rz = r.z || 0;
    if (h) {
      const dx = h.dx || 0;
      const dy = h.dy || 0;
      const dz = h.dz || 0;
      const cs = Math.cos(ry);
      const sn = Math.sin(ry);
      out.x = rx + dx * cs + dz * sn;
      out.y = ryy + dy;
      out.z = rz - dx * sn + dz * cs;
      out.yaw = ry + (h.yaw || 0);
    } else {
      out.x = rx; out.y = ryy; out.z = rz; out.yaw = ry;
    }
    return out;
  }
  if (sample.pos) {
    const p = sample.pos;
    if (Array.isArray(p) || ArrayBuffer.isView(p)) {
      out.x = p[0] || 0;
      out.y = p[1] || 0;
      out.z = p[2] || 0;
    } else {
      out.x = p.x || 0;
      out.y = p.y || 0;
      out.z = p.z || 0;
    }
    out.yaw = Number.isFinite(sample.yaw) ? sample.yaw : 0;
    return out;
  }
  out.x = sample.x || 0;
  out.y = sample.y || 0;
  out.z = sample.z || 0;
  out.yaw = Number.isFinite(sample.yaw) ? sample.yaw : 0;
  return out;
}

function evalPathInto(path, tau, out) {
  _rawSample.x = 0; _rawSample.y = 0; _rawSample.z = 0; _rawSample.yaw = 0;
  _rawSample.pos[0] = 0; _rawSample.pos[1] = 0; _rawSample.pos[2] = 0;
  const s = path(tau, _rawSample);
  return readPelvisSample(s, out);
}

// Re-entrant zero-alloc adapter passed to `evalCoupledPendulum` in `src/kinematics/secondary.js`.
function activePosAdapter(tau, scratch) {
  const s = evalPathInto(_activePath, tau, _sPrev);
  if (scratch) {
    scratch.x = s.x;
    scratch.y = s.y;
    scratch.z = s.z;
    return scratch;
  }
  return { x: s.x, y: s.y, z: s.z };
}

/**
 * Resolves a cloth swing fabric profile by name, alias, softness-table cloth name,
 * or inline override object. Throws `RangeError` for unknown string fabric names.
 */
export function resolveClothFabric(fabric = 'wool') {
  if (fabric == null) return CLOTH_SWING_FABRICS.wool;
  if (typeof fabric === 'object') {
    const base = typeof fabric.base === 'string'
      ? resolveClothFabric(fabric.base)
      : (typeof fabric.key === 'string' && Object.hasOwn(CLOTH_SWING_FABRICS, fabric.key)
        ? CLOTH_SWING_FABRICS[fabric.key]
        : CLOTH_SWING_FABRICS.wool);
    _derivedProfile.key = fabric.key || base.key;
    _derivedProfile.defaultLength = fabric.defaultLength ?? base.defaultLength;
    _derivedProfile.damping = clamp(fabric.damping ?? base.damping, 0.08, 0.95);
    _derivedProfile.lengthScale = clamp(fabric.lengthScale ?? base.lengthScale, 0.4, 2.0);
    _derivedProfile.inertiaGain = clamp(fabric.inertiaGain ?? base.inertiaGain, 0.2, 2.5);
    _derivedProfile.dragCoeff = clamp(fabric.dragCoeff ?? base.dragCoeff, 0, 2.5);
    _derivedProfile.twistDamping = clamp(fabric.twistDamping ?? base.twistDamping, 0.08, 0.95);
    _derivedProfile.twistGain = clamp(fabric.twistGain ?? base.twistGain, 0, 2.5);
    _derivedProfile.flareGain = clamp(fabric.flareGain ?? base.flareGain, 0, 2.5);
    _derivedProfile.maxMidAngle = clamp(fabric.maxMidAngle ?? base.maxMidAngle, 0.05, 0.65);
    _derivedProfile.maxHemAngle = clamp(fabric.maxHemAngle ?? base.maxHemAngle, 0.05, 0.75);
    _derivedProfile.maxTwist = clamp(fabric.maxTwist ?? base.maxTwist, 0.05, 0.70);
    _derivedProfile.maxFlare = clamp(fabric.maxFlare ?? base.maxFlare, 0, 0.35);
    return _derivedProfile;
  }
  if (typeof fabric !== 'string' || fabric.length === 0) {
    throw new RangeError(`clothSwing: fabric must be a profile name or object (got ${fabric})`);
  }
  if (Object.hasOwn(CLOTH_SWING_FABRICS, fabric)) return CLOTH_SWING_FABRICS[fabric];
  if (Object.hasOwn(FABRIC_ALIASES, fabric)) return CLOTH_SWING_FABRICS[FABRIC_ALIASES[fabric]];
  // Derive from NEngine's physical softness table when given a valid cloth entry.
  if (Object.hasOwn(SOFTNESS_TABLE, fabric)) {
    const c = bendingLength(fabric);
    const row = SOFTNESS_TABLE[fabric];
    const areaMass = row?.areaMass?.value;
    if (c !== null && typeof areaMass === 'number' && areaMass > 0) {
      // Higher areal density (kg/m^2) lowers air-drag damping ratio and raises inertial persistence.
      const massNorm = clamp((areaMass - 0.08) / 0.32, 0, 1);
      _derivedProfile.key = fabric;
      _derivedProfile.defaultLength = 0.42 + 0.28 * massNorm;
      _derivedProfile.damping = 0.43 - 0.18 * massNorm;
      _derivedProfile.lengthScale = 0.26 + 0.07 * massNorm;
      _derivedProfile.inertiaGain = 0.56 + 0.18 * massNorm;
      _derivedProfile.dragCoeff = 0.88 - 0.42 * massNorm;
      _derivedProfile.twistDamping = 0.47 - 0.19 * massNorm;
      _derivedProfile.twistGain = 0.82 + 0.30 * massNorm;
      _derivedProfile.flareGain = 1.05 - 0.18 * clamp(c / 0.03, 0, 1);
      _derivedProfile.maxMidAngle = 0.35;
      _derivedProfile.maxHemAngle = 0.46;
      _derivedProfile.maxTwist = 0.44;
      _derivedProfile.maxFlare = 0.19;
      return _derivedProfile;
    }
  }
  throw new RangeError(`clothSwing: unknown fabric "${fabric}"`);
}

/**
 * Pure central-difference pelvis kinematics sampler at time `t`.
 *
 * Returns position, world velocity/acceleration, character-local forward/lateral
 * velocity & acceleration, yaw rate/acceleration, horizontal speed, and lateral
 * centripetal acceleration (`velFwd * yawRate`). Zero allocations when `out` is passed.
 *
 * @param {function(number, object=): object} path - Pelvis sampler `path(tau, scratch)`
 * @param {number} t - Evaluation time (s)
 * @param {object} [opts]
 * @param {number} [opts.dt=1/60] - Finite-difference step (s)
 * @param {object} [out] - Optional reusable output object
 */
export function samplePelvisMotion(path, t, opts = null, out = null) {
  if (typeof path !== 'function') {
    throw new TypeError('samplePelvisMotion: path must be a function(tau)');
  }
  const dt = Math.max(1e-4, opts?.dt ?? 1 / 60);
  const inv2Dt = 0.5 / dt;
  const invDt2 = 1 / (dt * dt);

  evalPathInto(path, t - dt, _sPrev);
  evalPathInto(path, t, _sNow);
  evalPathInto(path, t + dt, _sNext);

  const vx = (_sNext.x - _sPrev.x) * inv2Dt;
  const vy = (_sNext.y - _sPrev.y) * inv2Dt;
  const vz = (_sNext.z - _sPrev.z) * inv2Dt;

  const ax = (_sNext.x - 2 * _sNow.x + _sPrev.x) * invDt2;
  const ay = (_sNext.y - 2 * _sNow.y + _sPrev.y) * invDt2;
  const az = (_sNext.z - 2 * _sNow.z + _sPrev.z) * invDt2;

  const dyPrev = wrapAngle(_sNow.yaw - _sPrev.yaw);
  const dyNext = wrapAngle(_sNext.yaw - _sNow.yaw);
  const yawRate = (dyNext + dyPrev) * inv2Dt;
  const yawAccel = (dyNext - dyPrev) * invDt2;

  const yaw = _sNow.yaw;
  const sn = Math.sin(yaw);
  const cs = Math.cos(yaw);

  // Character-local +Z (forward) = (sin(yaw), cos(yaw)), +X (left) = (cos(yaw), -sin(yaw)).
  const velFwd = vx * sn + vz * cs;
  const velLat = vx * cs - vz * sn;
  const accFwd = ax * sn + az * cs;
  const accLat = ax * cs - az * sn;
  const speed = Math.hypot(vx, vz);

  const target = out || {
    x: 0, y: 0, z: 0, yaw: 0,
    vx: 0, vy: 0, vz: 0,
    ax: 0, ay: 0, az: 0,
    velFwd: 0, velLat: 0,
    accFwd: 0, accLat: 0, accUp: 0,
    yawRate: 0, yawAccel: 0,
    speed: 0, centripetalLat: 0,
  };
  target.x = _sNow.x;
  target.y = _sNow.y;
  target.z = _sNow.z;
  target.yaw = yaw;
  target.vx = vx;
  target.vy = vy;
  target.vz = vz;
  target.ax = ax;
  target.ay = ay;
  target.az = az;
  target.velFwd = velFwd;
  target.velLat = velLat;
  target.accFwd = accFwd;
  target.accLat = accLat;
  target.accUp = ay;
  target.yawRate = yawRate;
  target.yawAccel = yawAccel;
  target.speed = speed;
  target.centripetalLat = velFwd * yawRate;
  return target;
}

/**
 * Damped torsional pendulum response to yaw angular acceleration via exact 2-moment-corrected
 * integration-by-parts quadrature over unwrapped yaw history. Zero on stationary and constant
 * angular velocity paths; lags turn onset and overshoots/settles on turn stop.
 */
function evalTorsionalPendulum(path, t, yawNow, wn, zeta, taps, windowDecay) {
  const wd = wn * Math.sqrt(Math.max(1e-8, 1 - zeta * zeta));
  const decayRate = Math.max(1e-4, zeta * wn);
  const windowSec = windowDecay / decayRate;
  const dTau = windowSec / taps;

  const c0 = 2 * zeta * wn;
  const c1 = (wn * wn * (1 - 2 * zeta * zeta)) / wd;

  let wSum = 0;
  let wtSum = 0;
  let tSum = 0;
  let ttSum = 0;
  for (let k = 0; k < taps; k++) {
    const tau = (k + 0.5) * dTau;
    const e = Math.exp(-zeta * wn * tau);
    const h2 = -e * (c0 * Math.cos(wd * tau) + c1 * Math.sin(wd * tau));
    const w = h2 * dTau;
    wSum += w;
    wtSum += w * tau;
    tSum += tau;
    ttSum += tau * tau;
  }

  const r0 = -1 - wSum;
  const r1 = -wtSum;
  const det = taps * ttSum - tSum * tSum;
  const corrA = det > 1e-12 ? (r0 * ttSum - r1 * tSum) / det : r0 / taps;
  const corrB = det > 1e-12 ? (taps * r1 - tSum * r0) / det : 0;

  // Walk backward tap-by-tap so multi-revolution turns unwrap continuously without +-pi jumps.
  let prevYaw = yawNow;
  let relYaw = 0;
  let conv = 0;
  for (let k = 0; k < taps; k++) {
    const tau = (k + 0.5) * dTau;
    const e = Math.exp(-zeta * wn * tau);
    const h2 = -e * (c0 * Math.cos(wd * tau) + c1 * Math.sin(wd * tau));
    const w = h2 * dTau + corrA + corrB * tau;
    evalPathInto(path, t - tau, _sPrev);
    relYaw += wrapAngle(_sPrev.yaw - prevYaw);
    prevYaw = _sPrev.yaw;
    conv += w * relYaw;
  }
  // Positive yaw acceleration (+yaw'') makes cloth lag in -yaw direction.
  return -conv;
}

/**
 * Evaluates multi-point dynamic cloth swing for a garment at time `t` from a pelvis path `path(tau)`.
 *
 * Uses `evalCoupledPendulum()` at half-length (`midX, midZ`) and full-length (`hemX, hemZ`) so
 * the hem trails the upper garment in phase, oscillates at step cadence during walks, whips
 * outward on curved turns, and carries forward / rebounds / settles after abrupt stops.
 *
 * @param {function(number, object=): object} path - Pelvis sampler `path(tau, scratch)`
 * @param {object} [opts]
 * @param {string|object} [opts.fabric='wool'] - Fabric profile key, softness cloth name, or custom params
 * @param {number} [opts.length] - Hanging garment drop length (m); defaults to fabric's typical drop
 * @param {number} [opts.gravity=9.81] - Gravitational acceleration (m/s^2)
 * @param {number} [opts.dt=1/60] - Finite-difference step for pelvis motion sampling (s)
 * @param {number} [opts.taps] - Quadrature tap count override for pendulum integration
 * @param {number} [opts.windowDecay=4.2] - Exponential memory window cutoff
 * @param {number} [opts.dragScale=1] - Optional multiplier on aerodynamic stride drag
 * @param {object} [opts.wind] - Scene WindField, sampled in stage metres and seconds
 * @param {number} [opts.swingScale=1] - Optional multiplier on overall dynamic swing amplitude
 * @param {number} t - Evaluation time in seconds
 * @param {object} [out] - Optional reusable output object for zero-GC evaluation
 * @returns {object} Dynamic cloth swing descriptor accepted directly by `pose.garmentLag`
 */
export function clothSwing(path, opts = null, t = 0, out = null) {
  if (typeof path !== 'function') {
    throw new TypeError('clothSwing: path must be a function(tau)');
  }
  if (typeof t !== 'number' || !Number.isFinite(t)) {
    throw new RangeError(`clothSwing: time t must be finite (got ${t})`);
  }

  const o = opts || {};
  const prof = resolveClothFabric(o.fabric ?? 'wool');
  const length = Math.max(0.10, o.length ?? prof.defaultLength);
  const gravity = Math.max(0.5, o.gravity ?? GRAVITY);
  const dt = Math.max(1e-4, o.dt ?? 1 / 60);
  const windowDecay = Math.max(2.5, o.windowDecay ?? 4.2);
  const dragScale = o.dragScale ?? 1;
  const swingScale = o.swingScale ?? 1;

  // 1. Sample instantaneous pelvis kinematics at t.
  _sampleOpts.dt = dt;
  const kin = samplePelvisMotion(path, t, _sampleOpts, _pelvisOut);
  const sn = Math.sin(kin.yaw);
  const cs = Math.cos(kin.yaw);

  // 2. Two-point coupled Duhamel pendulums (mid-length & full hem) via `evalCoupledPendulum`.
  const effHemLen = Math.max(0.08, length * prof.lengthScale);
  const effMidLen = Math.max(0.05, effHemLen * 0.55);
  const hemDamp = clamp(prof.damping, 0.08, 0.95);
  const midDamp = clamp(prof.damping * 1.18, 0.10, 0.95);

  const hemWn = Math.sqrt(gravity / effHemLen);
  const hemWin = windowDecay / Math.max(1e-4, hemDamp * hemWn);
  const autoHemTaps = clamp(Math.ceil(hemWin / 0.065), 20, 36);
  const hemTaps = o.taps ? Math.max(12, Math.round(o.taps)) : autoHemTaps;
  const midTaps = o.taps ? Math.max(10, Math.round(o.taps * 0.75)) : clamp(Math.round(hemTaps * 0.75), 16, 30);

  const prevActive = _activePath;
  _activePath = path;
  try {
    // Full-length hem pendulum.
    _pendOpts.length = effHemLen;
    _pendOpts.damping = hemDamp;
    _pendOpts.gravity = gravity;
    _pendOpts.taps = hemTaps;
    _pendOpts.maxAngle = prof.maxHemAngle * 1.35;
    _pendOpts.dtAccel = dt;
    _pendOpts.windowDecay = windowDecay;
    _pendOpts.method = 'ibp';
    evalCoupledPendulum(activePosAdapter, t, _pendOpts, _hemPend);

    // Half-length mid-garment pendulum (faster natural frequency, leads hem in phase).
    _pendOpts.length = effMidLen;
    _pendOpts.damping = midDamp;
    _pendOpts.taps = midTaps;
    _pendOpts.maxAngle = prof.maxMidAngle * 1.35;
    evalCoupledPendulum(activePosAdapter, t, _pendOpts, _midPend);
  } finally {
    _activePath = prevActive;
  }

  // Convert world-space pendulum angles into character-local horizontal lean components.
  // In Y-up right-handed coordinates: worldLeanX = +thetaZ, worldLeanZ = -thetaX.
  const gain = prof.inertiaGain * swingScale;
  const wMidX = _midPend.thetaZ * gain;
  const wMidZ = -_midPend.thetaX * gain;
  const wHemX = _hemPend.thetaZ * gain;
  const wHemZ = -_hemPend.thetaX * gain;

  const pendMidZ = wMidX * sn + wMidZ * cs;
  const pendMidX = wMidX * cs - wMidZ * sn;
  const pendHemZ = wHemX * sn + wHemZ * cs;
  const pendHemX = wHemX * cs - wHemZ * sn;

  // 3. Aerodynamic drag modulated by step-cadence vertical pelvis acceleration (`g + accUp`).
  const gEff = Math.max(3.5, gravity + clamp(kin.accUp, -5.0, 5.0));
  const dragNorm = (prof.dragCoeff * dragScale * swingScale) / gEff;
  let hemFwd = kin.velFwd, hemLat = kin.velLat, midFwd = hemFwd, midLat = hemLat;
  let hemSpeed = kin.speed, midSpeed = kin.speed;
  const wind = o.wind;
  if (wind != null) {
    if (!wind.isWindField) throw new TypeError('clothSwing: expected a scene WindField');
    // Relative velocity follows Keckeisen et al. (2004). Each pendulum
    // filters the gust separately.
    wind.heading(t, _windHeading);
    const fwd = _windHeading[0] * sn + _windHeading[2] * cs;
    const lat = _windHeading[0] * cs - _windHeading[2] * sn;
    const mean = wind.mean(kin.y, t);
    const hem = mean + wind.respond(kin.x, kin.y, kin.z, t, hemWn / TAU, hemDamp);
    const mid = mean + wind.respond(kin.x, kin.y, kin.z, t, Math.sqrt(gravity / effMidLen) / TAU, midDamp);
    if (hem || mid) {
      hemFwd -= hem * fwd; hemLat -= hem * lat;
      midFwd -= mid * fwd; midLat -= mid * lat;
      hemSpeed = Math.hypot(hemFwd, hemLat);
      midSpeed = Math.hypot(midFwd, midLat);
    }
  }
  const dragHemZ = -dragNorm * hemFwd * Math.min(2.6, hemSpeed);
  const dragHemX = -dragNorm * hemLat * Math.min(2.6, hemSpeed);
  const dragMidZ = -dragNorm * midFwd * Math.min(2.6, midSpeed) * 0.45;
  const dragMidX = -dragNorm * midLat * Math.min(2.6, midSpeed) * 0.45;

  // 4. Axial torsional lag & overshoot on turns (inertial yaw pendulum + rotational air drag).
  const twistTaps = clamp(Math.round(midTaps * 0.65), 12, 20);
  const twistWn = Math.sqrt(gravity / effHemLen) * 1.15;
  const twistInertial = evalTorsionalPendulum(
    path,
    t,
    kin.yaw,
    twistWn,
    clamp(prof.twistDamping, 0.12, 0.92),
    twistTaps,
    windowDecay,
  );
  const twistDrag = -0.14 * Math.tanh(kin.yawRate / 2.2);
  const rawTwist = (twistInertial * 0.62 + twistDrag) * prof.twistGain * swingScale;
  const twist = prof.maxTwist * Math.tanh(rawTwist / prof.maxTwist);

  // 5. Radial centrifugal bell flare during turns + downward vertical-velocity billow.
  const turnCentrifugal = kin.yawRate * kin.yawRate * 0.055;
  const dropBillow = Math.max(0, -kin.vy) * 0.12;
  const rawFlare = (turnCentrifugal + dropBillow) * prof.flareGain * swingScale;
  const flare = prof.maxFlare * Math.tanh(rawFlare / Math.max(1e-4, prof.maxFlare));

  // Smooth saturation keeps gravity tilt physical under extreme impulses.
  const midX = prof.maxMidAngle * Math.tanh((pendMidX * 0.65 + dragMidX) / prof.maxMidAngle);
  const midZ = prof.maxMidAngle * Math.tanh((pendMidZ * 0.65 + dragMidZ) / prof.maxMidAngle);
  const hemX = prof.maxHemAngle * Math.tanh((pendHemX + dragHemX) / prof.maxHemAngle);
  const hemZ = prof.maxHemAngle * Math.tanh((pendHemZ + dragHemZ) / prof.maxHemAngle);

  const target = out || {
    kind: 'clothSwing',
    fabric: prof.key,
    length,
    midX: 0,
    midZ: 0,
    hemX: 0,
    hemZ: 0,
    twist: 0,
    flare: 0,
    turnRate: 0,
    speed: 0,
    trailPitch: 0,
    lateralWhip: 0,
  };

  target.kind = 'clothSwing';
  target.fabric = prof.key;
  target.length = length;
  target.midX = midX;
  target.midZ = midZ;
  target.hemX = hemX;
  target.hemZ = hemZ;
  target.twist = twist;
  target.flare = flare;
  target.turnRate = kin.yawRate;
  target.speed = kin.speed;
  // Populate legacy summary channels for pose caches and panel-garment fallback readers.
  target.trailPitch = clamp(-hemZ, -0.55, 0.55);
  target.lateralWhip = clamp(twist + 0.5 * hemX, -0.55, 0.55);
  return target;
}

/**
 * Registers the hanging garment's physical fabric key and drop length for a figure
 * (called automatically by `createBodySurface()` in `hanging_cloth.js`).
 */
export function registerGarmentSwingSpec(figure, { fabric = 'wool', length = 0.52 } = {}) {
  if (!figure || typeof figure !== 'object') return;
  _figureSwingSpecs.set(figure, Object.freeze({
    fabric,
    length: Math.max(0.10, Number.isFinite(length) ? length : 0.52),
  }));
}

/**
 * Resolves `{ fabric, length }` for a figure from its registered continuous garment cut,
 * or falls back cleanly from panel-figure cues (`panels.tailL`, `panels.coatFrontL`, `scale`).
 * Zero allocations when `out` is provided.
 */
export function figureClothSpec(figure, out = null) {
  const target = out || { fabric: 'wool', length: 0.52 };
  const recorded = figure && typeof figure === 'object' ? _figureSwingSpecs.get(figure) : null;
  if (recorded) {
    target.fabric = recorded.fabric;
    target.length = recorded.length;
    return target;
  }
  const scale = Math.max(0.4, figure?.scale ?? figure?.dims?.scale ?? 1);
  if (figure?.panels?.tailL) {
    target.fabric = 'overcoat';
    target.length = 0.70 * scale;
  } else if (figure?.panels?.coatFrontL || figure?.panels?.apronFront) {
    target.fabric = 'jacket';
    target.length = 0.52 * scale;
  } else {
    target.fabric = 'shirt';
    target.length = 0.38 * scale;
  }
  return target;
}

/**
 * Evaluates `clothSwing()` using the figure's actual dressed garment fabric & drop length.
 * Accepts optional overrides in `opts` (`dt`, `dragScale`, `swingScale`, `gravity`, `taps`,
 * `windowDecay`, `fabric`, `length`, `wind`) and writes into `out` when provided (zero GC).
 * Defaults to figure.garments.wind. Pass wind: null to shelter this motion.
 */
export function clothSwingForFigure(figure, path, t = 0, opts = null, out = null) {
  const spec = figureClothSpec(figure, _specScratch);
  _figSwingOpts.fabric = opts?.fabric ?? spec.fabric;
  _figSwingOpts.length = opts?.length ?? spec.length;
  _figSwingOpts.gravity = opts?.gravity ?? GRAVITY;
  _figSwingOpts.dt = opts?.dt ?? 1 / 60;
  _figSwingOpts.taps = opts?.taps;
  _figSwingOpts.windowDecay = opts?.windowDecay ?? 4.2;
  _figSwingOpts.dragScale = opts?.dragScale ?? 1;
  _figSwingOpts.swingScale = opts?.swingScale ?? 1;
  _figSwingOpts.wind = opts?.wind === undefined ? figure?.garments?.wind : opts.wind;
  return clothSwing(path, _figSwingOpts, t, out);
}

/** True when `lag` carries full dynamic `clothSwing()` channels. */
export const isClothSwing = (lag) => Boolean(lag && typeof lag === 'object' && lag.kind === 'clothSwing');

/** Allocates a reusable garmentLag buffer carrying all dynamic `clothSwing()` + legacy channels. */
export function createGarmentLagBuffer() {
  return {
    kind: null,
    fabric: null,
    length: 0,
    midX: 0,
    midZ: 0,
    hemX: 0,
    hemZ: 0,
    twist: 0,
    flare: 0,
    turnRate: 0,
    speed: 0,
    trailPitch: 0,
    lateralWhip: 0,
  };
}

const finite0 = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * Copies every dynamic or legacy field from `src` into `out` (returns `null` when `!src`).
 * Allocates nothing when `out` is supplied.
 */
export function copyGarmentLag(out, src) {
  if (!src || typeof src !== 'object') return null;
  const dst = out || createGarmentLagBuffer();
  if (src.kind === 'clothSwing') {
    dst.kind = 'clothSwing';
    dst.fabric = typeof src.fabric === 'string' ? src.fabric : 'wool';
    dst.length = Math.max(0, finite0(src.length));
    dst.midX = finite0(src.midX);
    dst.midZ = finite0(src.midZ);
    dst.hemX = finite0(src.hemX);
    dst.hemZ = finite0(src.hemZ);
    dst.twist = finite0(src.twist);
    dst.flare = Math.max(0, finite0(src.flare));
    dst.turnRate = finite0(src.turnRate);
    dst.speed = Math.max(0, finite0(src.speed));
    dst.trailPitch = Number.isFinite(src.trailPitch) ? src.trailPitch : clamp(-dst.hemZ, -0.55, 0.55);
    dst.lateralWhip = Number.isFinite(src.lateralWhip) ? src.lateralWhip : clamp(dst.twist + 0.5 * dst.hemX, -0.55, 0.55);
  } else {
    dst.kind = null;
    dst.fabric = null;
    dst.length = 0;
    dst.midX = 0;
    dst.midZ = 0;
    dst.hemX = 0;
    dst.hemZ = 0;
    dst.twist = 0;
    dst.flare = 0;
    dst.turnRate = 0;
    dst.speed = 0;
    dst.trailPitch = finite0(src.trailPitch);
    dst.lateralWhip = finite0(src.lateralWhip);
  }
  return dst;
}

// Extracts an equivalent dynamic scalar for a channel from either a `clothSwing`, legacy, or null lag.
function lagChan(lag, field) {
  if (!lag) return 0;
  if (lag.kind === 'clothSwing') return finite0(lag[field]);
  if (field === 'trailPitch') return finite0(lag.trailPitch);
  if (field === 'lateralWhip') return finite0(lag.lateralWhip);
  if (field === 'hemZ') return -0.3 * finite0(lag.trailPitch);
  if (field === 'midZ') return -0.15 * finite0(lag.trailPitch);
  if (field === 'twist') return 0.8 * finite0(lag.lateralWhip);
  return 0;
}

/**
 * Smoothly interpolates two `garmentLag` objects at progress `u in [0, 1]`.
 * Preserves full `kind: 'clothSwing'` dynamics whenever either endpoint carries dynamic swing,
 * so swing never drops to zero or snaps across a transition blend boundary.
 */
export function blendGarmentLag(a, b, u, out = null) {
  if (!a && !b) return null;
  const w = clamp(u, 0, 1);
  const dst = out || createGarmentLagBuffer();
  const aSw = isClothSwing(a);
  const bSw = isClothSwing(b);
  if (!aSw && !bSw) {
    dst.kind = null;
    dst.fabric = null;
    dst.length = 0;
    dst.midX = 0;
    dst.midZ = 0;
    dst.hemX = 0;
    dst.hemZ = 0;
    dst.twist = 0;
    dst.flare = 0;
    dst.turnRate = 0;
    dst.speed = 0;
    dst.trailPitch = finite0(a?.trailPitch) * (1 - w) + finite0(b?.trailPitch) * w;
    dst.lateralWhip = finite0(a?.lateralWhip) * (1 - w) + finite0(b?.lateralWhip) * w;
    return dst;
  }
  const omt = 1 - w;
  dst.kind = 'clothSwing';
  dst.fabric = aSw && bSw
    ? (w < 0.5 ? a.fabric : b.fabric)
    : (bSw ? b.fabric : a.fabric);
  const lenA = aSw ? finite0(a.length) : 0;
  const lenB = bSw ? finite0(b.length) : 0;
  dst.length = lenA > 0 && lenB > 0 ? lenA * omt + lenB * w : (lenB > 0 ? lenB : lenA);
  dst.midX = lagChan(a, 'midX') * omt + lagChan(b, 'midX') * w;
  dst.midZ = lagChan(a, 'midZ') * omt + lagChan(b, 'midZ') * w;
  dst.hemX = lagChan(a, 'hemX') * omt + lagChan(b, 'hemX') * w;
  dst.hemZ = lagChan(a, 'hemZ') * omt + lagChan(b, 'hemZ') * w;
  dst.twist = lagChan(a, 'twist') * omt + lagChan(b, 'twist') * w;
  dst.flare = Math.max(0, lagChan(a, 'flare') * omt + lagChan(b, 'flare') * w);
  dst.turnRate = lagChan(a, 'turnRate') * omt + lagChan(b, 'turnRate') * w;
  dst.speed = Math.max(0, lagChan(a, 'speed') * omt + lagChan(b, 'speed') * w);
  dst.trailPitch = clamp(-dst.hemZ, -0.55, 0.55);
  dst.lateralWhip = clamp(dst.twist + 0.5 * dst.hemX, -0.55, 0.55);
  return dst;
}

/**
 * Inertializes `garmentLag` across a cut boundary using caller-supplied scalar inertializer
 * `sc(dstNow, srcCut, srcPrev, dstCut, dstNext, dur)` so dynamic cloth momentum decays smoothly
 * into the next movement without snapping to zero.
 */
export function inertializeGarmentLag(dstNow, srcCut, srcPrev, dstCut, dstNext, sc, dur, out = null) {
  if (!srcCut && !dstNow && !dstCut) return null;
  const dst = out || createGarmentLagBuffer();
  const anySwing = isClothSwing(srcCut) || isClothSwing(dstNow) || isClothSwing(dstCut);
  if (!anySwing) {
    dst.kind = null;
    dst.fabric = null;
    dst.length = 0;
    dst.midX = 0;
    dst.midZ = 0;
    dst.hemX = 0;
    dst.hemZ = 0;
    dst.twist = 0;
    dst.flare = 0;
    dst.turnRate = 0;
    dst.speed = 0;
    dst.trailPitch = sc(dstNow?.trailPitch, srcCut?.trailPitch, srcPrev?.trailPitch, dstCut?.trailPitch, dstNext?.trailPitch, dur);
    dst.lateralWhip = sc(dstNow?.lateralWhip, srcCut?.lateralWhip, srcPrev?.lateralWhip, dstCut?.lateralWhip, dstNext?.lateralWhip, dur);
    return dst;
  }
  const ref = isClothSwing(dstNow) ? dstNow : (isClothSwing(dstCut) ? dstCut : srcCut);
  dst.kind = 'clothSwing';
  dst.fabric = ref.fabric || 'wool';
  dst.length = finite0(ref.length);
  const run = (f) => sc(lagChan(dstNow, f), lagChan(srcCut, f), lagChan(srcPrev, f), lagChan(dstCut, f), lagChan(dstNext, f), dur);
  dst.midX = run('midX');
  dst.midZ = run('midZ');
  dst.hemX = run('hemX');
  dst.hemZ = run('hemZ');
  dst.twist = run('twist');
  dst.flare = Math.max(0, run('flare'));
  dst.turnRate = run('turnRate');
  dst.speed = Math.max(0, run('speed'));
  dst.trailPitch = clamp(-dst.hemZ, -0.55, 0.55);
  dst.lateralWhip = clamp(dst.twist + 0.5 * dst.hemX, -0.55, 0.55);
  return dst;
}
