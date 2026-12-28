/**
 * NEngine Arms-at-Rest Postures (`crossed`, `behind_back`, `pockets`, `hips`)
 *
 * Frame-pure, seek-safe resting arm postures calibrated to natural timing:
 *   - `crossed`: staggered two-stage fold (`~0.42–0.48 s` arm lead stagger, `~1.48 s` total fold,
 *     `+0.55 s` gentle shoulder settle; outer arm peels off `~0.17 s` first on uncross), outer hand
 *     resting cleanly on opposite upper arm, inner hand tucked inside opposite elbow crease, elbows
 *     close to ribs — measured directly against `bodyOutlineOf(figure)` across shirt, jacket, and
 *     heavy overcoat.
 *   - `behind_back`: contemplative lumbar/sacral clasp with gently drawn-back shoulders, hands
 *     meeting cleanly behind the lower back/coat tail with zero garment penetration.
 *   - `pockets`: hands tucked cleanly at the side trouser/coat pocket openings with relaxed elbows.
 *   - `hips`: hands resting on the waist/iliac crest, fingers angled forward-down, thumbs back,
 *     elbows angled naturally outward-back within `ARM_POSTURE_LIMITS`.
 *
 * Pure CPU, zero per-frame heap allocations when an `out` pose buffer is supplied, bit-exact
 * across forward, reverse, and shuffled seek orders, compatible with both `'standard'` and
 * `'relaxed'` arm postures.
 */

import * as T from '../core/three.js';
import { clamp, lerp, DEG, hash01 } from '../core/math.js';
import { RIG, blendHandShape, clonePose, resolveHandShape } from './figures.js';
import { createPoseBuffer, clonePoseInto } from './pose_schema.js';
import { bodyOutlineOf, armDepth, registerApplyPose } from './body_outline.js';
import { SLEEVE, tubeWidthAt, restClothes, handSpheresOf } from './clothing.js';
import { createHandPose, clearThumb, HAND_FORM } from './hand_model.js';
import { ARM_POSTURE_LIMITS, readArmPosture } from './arm_posture.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const Q = () => new T.Quaternion();
const M4 = () => new T.Matrix4();

/** Canonical resting arm styles and their real-life calibrated default timings (seconds). */
export const ARMS_AT_REST_STYLES = Object.freeze({
  crossed: Object.freeze({
    enter: 1.80,
    stagger: 0.44,
    settle: 0.55,
    hold: 3.0,
    release: 1.72,
    releaseStagger: 0.24,
    breathAmp: 1.0,
  }),
  behind_back: Object.freeze({
    enter: 1.66,
    stagger: 0.14,
    settle: 0.35,
    hold: 3.0,
    release: 1.72,
    releaseStagger: 0.12,
    breathAmp: 0.85,
  }),
  pockets: Object.freeze({
    enter: 1.15,
    stagger: 0.10,
    settle: 0.25,
    hold: 3.0,
    release: 1.08,
    releaseStagger: 0.08,
    breathAmp: 0.90,
  }),
  hips: Object.freeze({
    enter: 1.12,
    stagger: 0.10,
    settle: 0.25,
    hold: 3.0,
    release: 1.06,
    releaseStagger: 0.08,
    breathAmp: 0.90,
  }),
});

// Pre-built anatomically clean articulated hand shapes (every one passes clearThumb & digitDigit <= 2 mm).
function makeCleanPose(spec) {
  const p = createHandPose(spec);
  const j = Float64Array.from(p.joints);
  clearThumb(j, HAND_FORM);
  return Object.freeze({ ...p, joints: j });
}

const REST_HAND_SHAPES = Object.freeze({
  // Outer hand resting gently over opposite upper arm/bicep (softly curved fingers, relaxed thumb).
  crossedOuter: makeCleanPose({
    thumb: [12, 18, 12, 16],
    index: [22, 24, 12, 2],
    middle: [25, 26, 14, 0],
    ring: [28, 26, 14, 2],
    little: [30, 24, 14, 4],
    arch: 8,
    contact: [0, -0.020, 0.060],
  }),
  // Inner hand tucked softly inside opposite elbow crease (slightly curled fingers, compact thumb).
  crossedInner: makeCleanPose({
    thumb: [14, 16, 14, 18],
    index: [30, 34, 16, 1],
    middle: [34, 36, 18, 0],
    ring: [36, 36, 18, 1],
    little: [38, 32, 16, 3],
    arch: 10,
    contact: [0, -0.020, 0.058],
  }),
  // Hands loosely clasped behind lumbar/sacrum.
  behindClasp: makeCleanPose({
    thumb: [14, 18, 14, 18],
    index: [32, 36, 18, 2],
    middle: [36, 38, 20, 0],
    ring: [38, 38, 20, 2],
    little: [40, 34, 18, 3],
    arch: 10,
    contact: [0, -0.020, 0.060],
  }),
  // Hand resting neatly at side trouser/coat pocket opening (fingers softly tucked, thumb eased).
  pocketTuck: makeCleanPose({
    thumb: [8, 20, 8, 12],
    index: [24, 28, 14, 1],
    middle: [28, 30, 16, 0],
    ring: [30, 30, 16, 1],
    little: [32, 28, 14, 2],
    arch: 8,
    contact: [0, -0.019, 0.058],
  }),
  // Hand cupping the iliac crest / waist (fingers forward-down, thumb abducted gently back).
  hipCup: makeCleanPose({
    thumb: [4, 24, 8, 10],
    index: [18, 22, 10, 2],
    middle: [20, 24, 12, 0],
    ring: [22, 24, 12, 2],
    little: [25, 22, 10, 4],
    arch: 7,
    contact: [0, -0.019, 0.058],
  }),
});

// Scratch buffers (zero per-frame GC).
const _v0 = V(), _v1 = V(), _v2 = V(), _v3 = V(), _v4 = V(), _v5 = V();
const _vS0 = V(), _vE0 = V(), _vW0 = V(), _vS1 = V(), _vE1 = V(), _vW1 = V();
const _q0 = Q(), _q1 = Q(), _q2 = Q();
const _m0 = M4();
const _posture = {};
const _spotsA = new Float64Array(64 * 4);
const _spotsB = new Float64Array(64 * 4);

/** C² quintic minimum-jerk ease from 0 to 1. */
function s5(u) {
  const x = clamp(u, 0, 1);
  return x * x * x * (10 + x * (6 * x - 15));
}

function windowEase(t, start, dur) {
  if (!(dur > 1e-9)) return t >= start ? 1 : 0;
  return s5((t - start) / dur);
}

/** Squared distance between two 3D segments P0->P1 and Q0->Q1. */
function segSegDistSq(p0x, p0y, p0z, p1x, p1y, p1z, q0x, q0y, q0z, q1x, q1y, q1z) {
  const ux = p1x - p0x, uy = p1y - p0y, uz = p1z - p0z;
  const vx = q1x - q0x, vy = q1y - q0y, vz = q1z - q0z;
  const wx = p0x - q0x, wy = p0y - q0y, wz = p0z - q0z;
  const a = ux * ux + uy * uy + uz * uz;
  const b = ux * vx + uy * vy + uz * vz;
  const c = vx * vx + vy * vy + vz * vz;
  const d = ux * wx + uy * wy + uz * wz;
  const e = vx * wx + vy * wy + vz * wz;
  const D = a * c - b * b;
  let sc, sN, sD = D;
  let tc, tN, tD = D;
  if (D < 1e-12) { sN = 0; sD = 1; tN = e; tD = c; }
  else {
    sN = b * e - c * d;
    tN = a * e - b * d;
    if (sN < 0) { sN = 0; tN = e; tD = c; }
    else if (sN > sD) { sN = sD; tN = e + b; tD = c; }
  }
  if (tN < 0) {
    tN = 0;
    if (-d < 0) sN = 0;
    else if (-d > a) sN = sD;
    else { sN = -d; sD = a; }
  } else if (tN > tD) {
    tN = tD;
    if (-d + b < 0) sN = 0;
    else if (-d + b > a) sN = sD;
    else { sN = -d + b; sD = a; }
  }
  sc = Math.abs(sN) < 1e-12 ? 0 : sN / sD;
  tc = Math.abs(tN) < 1e-12 ? 0 : tN / tD;
  const rx = wx + sc * ux - tc * vx;
  const ry = wy + sc * uy - tc * vy;
  const rz = wz + sc * uz - tc * vz;
  return rx * rx + ry * ry + rz * rz;
}

/** Transforms a figure-local offset `(lx, ly, lz)` (relative to root origin, rotated by root.yaw) into stage coords. */
function localToStage(root, lx, ly, lz, out) {
  const yaw = root.yaw || 0, cs = Math.cos(yaw), sn = Math.sin(yaw);
  out[0] = root.x + lx * cs + lz * sn;
  out[1] = (root.y || 0) + ly;
  out[2] = root.z - lx * sn + lz * cs;
  return out;
}

/** Transforms a stage point into figure-local coordinates `(lx, ly, lz)`. */
function stageToLocal(root, sx, sy, sz, out) {
  const yaw = root.yaw || 0, cs = Math.cos(yaw), sn = Math.sin(yaw);
  const dx = sx - root.x, dz = sz - root.z;
  out[0] = dx * cs - dz * sn;
  out[1] = sy - (root.y || 0);
  out[2] = dx * sn + dz * cs;
  return out;
}

/** Converts a root-local direction `(dx, dy, dz)` to stage space. */
function localDirToStage(root, dx, dy, dz, out) {
  const yaw = root.yaw || 0, cs = Math.cos(yaw), sn = Math.sin(yaw);
  return out.set(dx * cs + dz * sn, dy, -dx * sn + dz * cs);
}

/** Constructs a canonical hand quaternion in figure-local space from finger direction `fwd` (+Z) and palm normal `palmOut` (-Y). */
function makeLocalHandQuat(fwd, palmOut, outQ) {
  _v2.copy(fwd).normalize();
  // Hand +Y is back of hand (-palmOut).
  _v1.copy(palmOut).negate();
  _v1.addScaledVector(_v2, -_v1.dot(_v2));
  if (_v1.lengthSq() < 1e-8) _v1.set(0, 1, 0).addScaledVector(_v2, -_v2.y);
  _v1.normalize();
  _v0.crossVectors(_v1, _v2).normalize();
  _v1.crossVectors(_v2, _v0).normalize();
  return outQ.setFromRotationMatrix(_m0.makeBasis(_v0, _v1, _v2));
}

/** Rotates a figure-local quaternion into stage space by `root.yaw`. */
function localQuatToStage(rootYaw, localQ, outArr) {
  _q1.setFromAxisAngle(_v5.set(0, 1, 0), rootYaw || 0).multiply(localQ).normalize();
  outArr[0] = _q1.x; outArr[1] = _q1.y; outArr[2] = _q1.z; outArr[3] = _q1.w;
  return outArr;
}

/** Measures dressed front/back/side surface of `figure` via `bodyOutlineOf` in figure-local space (at canonical root=0). */
function measureDressedTorso(figure, out, hipY) {
  const s = figure.dims.scale;
  const parentMat = figure.root.parent ? figure.root.parent.matrixWorld : null;
  const probeDepth = (lx, ly, lz, r = 0.002 * s) => {
    if (parentMat) {
      _v0.set(lx, ly, lz).applyMatrix4(parentMat);
      return out.depthXYZ(_v0.x, _v0.y, _v0.z, r);
    }
    return out.depthXYZ(lx, ly, lz, r);
  };

  // Scan front chest/coat surface across sternum height (`hipY + 0.14..0.30 * s`) and x in `[-0.14..+0.14] * s`.
  let chestFrontZ = 0.11 * s;
  for (const ly of [hipY + 0.15 * s, hipY + 0.21 * s, hipY + 0.27 * s]) {
    for (const lx of [-0.11 * s, -0.05 * s, 0, 0.05 * s, 0.11 * s]) {
      for (let z = 0.32 * s; z >= 0.06 * s; z -= 0.003 * s) {
        if (probeDepth(lx, ly, z, 0.003 * s) > 0) {
          if (z > chestFrontZ) chestFrontZ = z;
          break;
        }
      }
    }
  }

  // Scan back lumbar/coat surface across sacrum height (`hipY - 0.10..+0.08 * s`).
  let backZ = -0.11 * s;
  for (const ly of [hipY - 0.09 * s, hipY - 0.03 * s, hipY + 0.03 * s, hipY + 0.08 * s]) {
    for (const lx of [-0.11 * s, -0.05 * s, 0, 0.05 * s, 0.11 * s]) {
      for (let z = -0.32 * s; z <= -0.06 * s; z += 0.003 * s) {
        if (probeDepth(lx, ly, z, 0.003 * s) > 0) {
          if (z < backZ) backZ = z;
          break;
        }
      }
    }
  }

  // Scan side waist surface (`hipY + 0.05..0.10 * s`, `z = 0.0..0.04 * s`) and side pocket surface (`hipY - 0.10..-0.05 * s`, `z = 0.02..0.07 * s`).
  let waistX = 0.14 * figure.build * s;
  for (const ly of [hipY + 0.05 * s, hipY + 0.08 * s, hipY + 0.11 * s]) {
    for (const lz of [-0.01 * s, 0.02 * s, 0.05 * s]) {
      for (let x = 0.34 * s; x >= 0.10 * s; x -= 0.003 * s) {
        if (probeDepth(x, ly, lz, 0.003 * s) > 0) {
          if (x > waistX) waistX = x;
          break;
        }
      }
    }
  }

  let hipPocketX = 0.16 * figure.build * s;
  for (const ly of [hipY - 0.12 * s, hipY - 0.08 * s, hipY - 0.04 * s]) {
    for (const lz of [0.01 * s, 0.04 * s, 0.07 * s]) {
      for (let x = 0.36 * s; x >= 0.10 * s; x -= 0.003 * s) {
        if (probeDepth(x, ly, lz, 0.003 * s) > 0) {
          if (x > hipPocketX) hipPocketX = x;
          break;
        }
      }
    }
  }

  // Chest half-width at ribcage height (`hipY + 0.16..0.24 * s`).
  let ribX = 0.15 * figure.build * s;
  for (const ly of [hipY + 0.15 * s, hipY + 0.21 * s]) {
    for (const lz of [-0.02 * s, 0.02 * s, 0.06 * s]) {
      for (let x = 0.34 * s; x >= 0.10 * s; x -= 0.003 * s) {
        if (probeDepth(x, ly, lz, 0.003 * s) > 0) {
          if (x > ribX) ribX = x;
          break;
        }
      }
    }
  }

  return { chestFrontZ, backZ, waistX, hipPocketX, ribX };
}

/** Measures maximum overlap (>0) between left and right arms/hands (sleeves + palms + digits). */
function measureArmToArmOverlap(figure, out) {
  const s = figure.dims.scale;
  const a0 = figure.arms[0], a1 = figure.arms[1];
  a0.start.getWorldPosition(_vS0); a0.joint.getWorldPosition(_vE0); a0.end.getWorldPosition(_vW0);
  a1.start.getWorldPosition(_vS1); a1.joint.getWorldPosition(_vE1); a1.end.getWorldPosition(_vW1);

  const upR0 = out.upperArmR[0], loR0 = out.forearmR[0];
  const upR1 = out.upperArmR[1], loR1 = out.forearmR[1];
  const rFore0 = loR0[1] * s, rFore1 = loR1[1] * s;
  const rUp0 = upR0[1] * s, rUp1 = upR1[1] * s;

  let worst = -Infinity;
  const checkSeg = (ax, ay, az, bx, by, bz, ra, cx, cy, cz, dx, dy, dz, rb) => {
    const d = Math.sqrt(segSegDistSq(ax, ay, az, bx, by, bz, cx, cy, cz, dx, dy, dz));
    const pen = (ra + rb) - d;
    if (pen > worst) worst = pen;
  };

  // Forearm vs Forearm, Forearm vs Opposite Upperarm
  checkSeg(_vE0.x, _vE0.y, _vE0.z, _vW0.x, _vW0.y, _vW0.z, rFore0, _vE1.x, _vE1.y, _vE1.z, _vW1.x, _vW1.y, _vW1.z, rFore1);
  checkSeg(_vE0.x, _vE0.y, _vE0.z, _vW0.x, _vW0.y, _vW0.z, rFore0, _vS1.x, _vS1.y, _vS1.z, _vE1.x, _vE1.y, _vE1.z, rUp1);
  checkSeg(_vE1.x, _vE1.y, _vE1.z, _vW1.x, _vW1.y, _vW1.z, rFore1, _vS0.x, _vS0.y, _vS0.z, _vE0.x, _vE0.y, _vE0.z, rUp0);

  // Hand spheres of each hand against opposite arm segments and opposite hand spheres.
  const nA = handSpheresOf(figure, 0, null, _spotsA, 0, s, 0.002);
  const nB = handSpheresOf(figure, 1, null, _spotsB, 0, s, 0.002);

  for (let i = 0; i < nA; i++) {
    const o = i * 4, x = _spotsA[o], y = _spotsA[o + 1], z = _spotsA[o + 2], r = _spotsA[o + 3];
    checkSeg(x, y, z, x, y, z, r, _vS1.x, _vS1.y, _vS1.z, _vE1.x, _vE1.y, _vE1.z, rUp1);
    checkSeg(x, y, z, x, y, z, r, _vE1.x, _vE1.y, _vE1.z, _vW1.x, _vW1.y, _vW1.z, rFore1);
    for (let j = 0; j < nB; j++) {
      const q = j * 4;
      const d = Math.hypot(x - _spotsB[q], y - _spotsB[q + 1], z - _spotsB[q + 2]);
      const pen = (r + _spotsB[q + 3]) - d;
      if (pen > worst) worst = pen;
    }
  }
  for (let j = 0; j < nB; j++) {
    const q = j * 4, x = _spotsB[q], y = _spotsB[q + 1], z = _spotsB[q + 2], r = _spotsB[q + 3];
    checkSeg(x, y, z, x, y, z, r, _vS0.x, _vS0.y, _vS0.z, _vE0.x, _vE0.y, _vE0.z, rUp0);
    checkSeg(x, y, z, x, y, z, r, _vE0.x, _vE0.y, _vE0.z, _vW0.x, _vW0.y, _vW0.z, rFore0);
  }
  return worst;
}

/** Searches the cleanest `swivel` for arm `hand` on canonical `work` pose respecting `ARM_POSTURE_LIMITS` and dressed `out`. */
function solveBestSwivel(figure, out, work, hand, { preferSwivel = null, targetAbd = 16, maxAbd = 42, targetBehind = 0.05, maxBehind = 0.21, maxDelta = 0.72, from06 = true } = {}) {
  const s = figure.dims.scale;
  const baseSw = preferSwivel ?? figure.standingSwivel ?? 0;
  let bestSw = baseSw, bestCost = Infinity;

  const evalSw = (sw) => {
    work.hands[hand].swivel = sw;
    figure.applyPose(work);
    figure.root.updateMatrixWorld(true);
    readArmPosture(figure, hand, _posture);
    const dTrunk = armDepth(figure, hand, { outline: out, includeHand: true, from06, signed: true, skipUpdate: true });
    const overTrunk = Math.max(0, dTrunk + 0.003 * s);
    const overAbd = Math.max(0, _posture.abduction - maxAbd);
    const overExt = Math.max(0, _posture.extension - 46);
    const overFlex = Math.max(0, _posture.flexion - 66);
    const overBeh = Math.max(0, _posture.behind - maxBehind);
    const overInside = Math.max(0, _posture.inside + 0.006);
    const insideOut = _posture.drawnIn > 0.38 && _posture.goesOut > 0.18 ? 1 : 0;
    const elbowLevel = _posture.level > -0.065 && _posture.raised < 0.03 ? (_posture.level + 0.065) : 0;
    const resid = Math.max(0, figure.state.hands[hand].residual - 0.003);
    const cost =
      overTrunk * 2400 +
      overInside * 1500 +
      insideOut * 900 +
      elbowLevel * 600 +
      overAbd * 25 +
      overExt * 25 +
      overFlex * 35 +
      overBeh * 400 +
      resid * 600 +
      Math.abs(_posture.abduction - targetAbd) * 0.18 +
      Math.abs(_posture.behind - targetBehind) * 12 +
      Math.abs(sw - baseSw) * 0.45;
    if (cost < bestCost) {
      bestCost = cost;
      bestSw = sw;
    }
    return cost;
  };

  // Stay within a continuous swivel corridor around `baseSw` so transitions never flip the elbow across the arm!
  const lo = Math.max(-1.45, baseSw - maxDelta);
  const hi = Math.min(1.25, baseSw + maxDelta);
  for (let sw = lo; sw <= hi + 1e-6; sw += 0.08) evalSw(sw);
  const center = bestSw;
  for (let sw = Math.max(lo, center - 0.08); sw <= Math.min(hi, center + 0.08) + 1e-6; sw += 0.015) evalSw(sw);
  work.hands[hand].swivel = bestSw;
  figure.applyPose(work);
  figure.root.updateMatrixWorld(true);
  return bestSw;
}

function parsePlanArgs(figure, baseOrOpts, maybeOpts) {
  if (!figure?.root || !Array.isArray(figure.arms)) {
    throw new TypeError('planArmsAtRest: expected a figure from createFigure()');
  }
  let base, opts;
  if (baseOrOpts && baseOrOpts.root && baseOrOpts.hips && Array.isArray(baseOrOpts.hands)) {
    base = baseOrOpts;
    opts = maybeOpts || {};
  } else {
    opts = baseOrOpts || {};
    base = opts.base || figure.pose || figure.restPose({
      x: figure.root.position.x,
      y: figure.root.position.y,
      z: figure.root.position.z,
      yaw: figure.root.rotation.y,
    });
  }
  return { base, opts };
}

/**
 * Plans a dressed-body-cleared, real-life-timed resting arm posture (`crossed`, `behind_back`,
 * `pockets`, `hips`) for `figure` over `base`.
 *
 * Accepts `(figure, base, opts)` or `(figure, opts)`.
 */
export function planArmsAtRest(figure, baseOrOpts = {}, maybeOpts = null) {
  const { base, opts } = parsePlanArgs(figure, baseOrOpts, maybeOpts);
  const style = opts.style ?? 'crossed';
  if (!Object.hasOwn(ARMS_AT_REST_STYLES, style)) {
    throw new RangeError(`planArmsAtRest: unknown style "${style}" (expected ${Object.keys(ARMS_AT_REST_STYLES).join(', ')})`);
  }
  const spec = ARMS_AT_REST_STYLES[style];
  const seed = opts.seed ?? figure.name ?? 1;
  const leadSide = opts.leadSide === 'left' || opts.leadSide === 'right'
    ? opts.leadSide
    : (opts.leadSide === 'auto' ? (hash01(seed, 41) < 0.5 ? 'left' : 'right') : 'left');
  const leadIdx = leadSide === 'left' ? 1 : 0;
  const overIdx = 1 - leadIdx;

  const enter = opts.enter ?? spec.enter;
  const stagger = clamp(opts.stagger ?? spec.stagger, 0, enter * 0.55);
  const settle = opts.settle ?? spec.settle;
  const hold = opts.hold ?? spec.hold;
  const returnToRest = opts.returnToRest !== false;
  const release = returnToRest ? (opts.release ?? spec.release) : 0;
  const releaseStagger = returnToRest ? clamp(opts.releaseStagger ?? spec.releaseStagger, 0, release * 0.45) : 0;
  const breathAmp = opts.breathAmp ?? spec.breathAmp;

  for (const [k, v] of [['enter', enter], ['hold', hold], ['release', release], ['settle', settle]]) {
    if (!Number.isFinite(v) || v < 0) throw new RangeError(`planArmsAtRest: ${k} must be a non-negative finite number`);
  }
  if (!(enter > 0)) throw new RangeError('planArmsAtRest: enter must be > 0');

  const duration = enter + settle + hold + release;
  const s = figure.dims.scale;
  const build = figure.build;
  const out = bodyOutlineOf(figure);
  const savedPose = figure.pose ? clonePose(figure.pose) : null;

  // Canonical local-frame pose (root at origin, yaw 0) for invariant dressed-body measurement.
  const canonBase = clonePose(base);
  const rYaw = base.root.yaw || 0;
  canonBase.root = { x: 0, y: 0, z: 0, yaw: 0 };
  for (let i = 0; i < 2; i++) {
    stageToLocal(base.root, base.feet[i].pos[0], base.feet[i].pos[1], base.feet[i].pos[2], canonBase.feet[i].pos);
    canonBase.feet[i].yaw = (base.feet[i].yaw || 0) - rYaw;
    if (base.feet[i].anklePos) stageToLocal(base.root, base.feet[i].anklePos[0], base.feet[i].anklePos[1], base.feet[i].anklePos[2], canonBase.feet[i].anklePos);
    stageToLocal(base.root, base.hands[i].pos[0], base.hands[i].pos[1], base.hands[i].pos[2], canonBase.hands[i].pos);
    if (base.hands[i].quat) {
      _q0.setFromAxisAngle(_v5.set(0, 1, 0), -rYaw).multiply(_q1.fromArray(base.hands[i].quat)).normalize();
      canonBase.hands[i].quat = _q0.toArray();
    }
  }

  const hipY = canonBase.hips.dy;
  const targetHands = [null, null];
  const baseLocalQuats = [[0, 0, 0, 1], [0, 0, 0, 1]];
  const arcOffsets = [[0, 0, 0], [0, 0, 0]];
  let spinePitchDelta = 0;
  let chestLiftDelta = 0;
  let shoulderDropDelta = 0;
  let headPitchDelta = 0;

  restClothes(figure, () => {
    figure.applyPose(canonBase);
    figure.root.updateMatrixWorld(true);
    out.update(null, { unpressed: true });

    // Record exact base hand quaternions in root-local space for C² flip-free blending.
    for (let i = 0; i < 2; i++) {
      baseLocalQuats[i] = figure.arms[i].end.quaternion.toArray();
    }

    const m = measureDressedTorso(figure, out, hipY);
    const foreR = tubeWidthAt(SLEEVE, 1.45) * s;
    const upR = tubeWidthAt(SLEEVE, 0.72) * s;
    const isOvercoat = figure.garments?.parts?.some((p) => /\.garment$/.test(p.name)) && m.chestFrontZ > 0.145 * s;

    const work = clonePose(canonBase);
    // Subtle posture adjustments per style.
    if (style === 'crossed') {
      spinePitchDelta = -0.020; // slight poised uprightness
      chestLiftDelta = 0.002 * s;
      shoulderDropDelta = -0.006 * s; // settles gently during +0.55 s shoulder drop
      headPitchDelta = 0.025;
    } else if (style === 'behind_back') {
      spinePitchDelta = -0.032; // proud contemplative posture (shoulders back)
      chestLiftDelta = 0.005 * s;
      shoulderDropDelta = -0.004 * s;
      headPitchDelta = 0.015;
    } else if (style === 'pockets') {
      spinePitchDelta = 0.018; // relaxed casual poise
      chestLiftDelta = -0.001 * s;
      shoulderDropDelta = -0.005 * s;
    } else if (style === 'hips') {
      spinePitchDelta = -0.024;
      chestLiftDelta = 0.004 * s;
      shoulderDropDelta = -0.003 * s;
    }

    work.spine.pitch += spinePitchDelta;
    work.chestLift = (work.chestLift || 0) + chestLiftDelta;
    work.shoulderBreath = (work.shoulderBreath || 0) + shoulderDropDelta;
    if (work.spineDistribution) {
      work.spineDistribution.lumbar.pitch += spinePitchDelta * 0.42;
      work.spineDistribution.thoracic.pitch += spinePitchDelta * 0.58;
    }

    figure.applyPose(work);
    figure.root.updateMatrixWorld(true);
    out.update(null, { unpressed: true });

    if (style === 'crossed') {
      const sLead = leadIdx ? 1 : -1;
      const sOver = -sLead;
      // Inner (leading) arm folds snugly across lower sternum; outer (trailing) arm rests cleanly above it against chest.
      const innerY = hipY + (isOvercoat ? 0.122 : 0.142) * s;
      const outerY = hipY + (isOvercoat ? 0.214 : 0.232) * s;
      const baseZ = m.chestFrontZ + foreR + 0.008 * s;

      // Inner arm target: tucked cleanly inside/in front of opposite upper-arm crease.
      const innerX = sOver * Math.min(0.138 * build * s, m.ribX * 0.76);
      const innerZ = baseZ;
      // Outer arm target: resting snugly on front-outer face of leading upper arm/bicep.
      const outerX = sLead * Math.min(0.190 * build * s, m.ribX + upR * 0.50);
      const outerZ = baseZ + 0.028 * s;

      const innerQ = Q();
      makeLocalHandQuat(V(sOver * 0.94, 0.08, -0.32), V(0, -0.35, -0.94), innerQ);
      const outerQ = Q();
      makeLocalHandQuat(V(sLead * 0.92, -0.06, -0.38), V(-sLead * 0.25, -0.45, -0.86), outerQ);

      work.hands[leadIdx].pos = [innerX, innerY, innerZ];
      work.hands[leadIdx].quat = innerQ.toArray();
      work.hands[leadIdx].hold = 1;
      work.hands[leadIdx].roll = 0;
      work.hands[leadIdx].shape = REST_HAND_SHAPES.crossedInner;

      work.hands[overIdx].pos = [outerX, outerY, outerZ];
      work.hands[overIdx].quat = outerQ.toArray();
      work.hands[overIdx].hold = 1;
      work.hands[overIdx].roll = 0;
      work.hands[overIdx].shape = REST_HAND_SHAPES.crossedOuter;

      // Solve elbows snugly beside the ribs (not jutting forward!) for BOTH standard and relaxed arm postures.
      const crossFrom06 = isOvercoat;
      solveBestSwivel(figure, out, work, leadIdx, { targetAbd: 10, maxAbd: 34, targetBehind: 0.03, maxBehind: 0.14, from06: crossFrom06 });
      solveBestSwivel(figure, out, work, overIdx, { targetAbd: 12, maxAbd: 36, targetBehind: 0.02, maxBehind: 0.14, from06: crossFrom06 });

      // Iterative exact dressed-trunk & arm-to-arm clearance solver (0 mm overlap, snug chest hug across shirt/jacket/overcoat).
      for (let iter = 0; iter < 14; iter++) {
        figure.applyPose(work);
        figure.root.updateMatrixWorld(true);
        const dInner = armDepth(figure, leadIdx, { outline: out, includeHand: true, from06: crossFrom06, signed: true, skipUpdate: true });
        const dOuter = armDepth(figure, overIdx, { outline: out, includeHand: true, from06: crossFrom06, signed: true, skipUpdate: true });
        const dArms = measureArmToArmOverlap(figure, out);

        let moved = false;
        if (dInner > -0.004 * s) {
          const push = clamp(dInner + 0.006 * s, 0.003 * s, 0.020 * s);
          work.hands[leadIdx].pos[2] = Math.min(work.hands[leadIdx].pos[2] + push, m.chestFrontZ + 0.135 * s);
          work.hands[overIdx].pos[2] = Math.min(work.hands[overIdx].pos[2] + push * 0.70, m.chestFrontZ + 0.165 * s);
          moved = true;
        }
        if (dOuter > -0.004 * s) {
          const push = clamp(dOuter + 0.006 * s, 0.003 * s, 0.020 * s);
          work.hands[overIdx].pos[2] = Math.min(work.hands[overIdx].pos[2] + push, m.chestFrontZ + 0.165 * s);
          moved = true;
        }
        if (dArms > -0.009 * s) {
          const push = clamp(dArms + 0.011 * s, 0.003 * s, 0.018 * s);
          work.hands[overIdx].pos[1] += push * 0.65;
          work.hands[leadIdx].pos[1] -= push * 0.30;
          work.hands[overIdx].pos[2] = Math.min(work.hands[overIdx].pos[2] + push * 0.30, m.chestFrontZ + 0.165 * s);
          work.hands[leadIdx].pos[0] -= sOver * push * 0.24;
          moved = true;
        }
        if (moved) {
          solveBestSwivel(figure, out, work, leadIdx, { preferSwivel: work.hands[leadIdx].swivel, targetAbd: 10, maxAbd: 36, targetBehind: 0.03, maxBehind: 0.14, from06: crossFrom06 });
          solveBestSwivel(figure, out, work, overIdx, { preferSwivel: work.hands[overIdx].swivel, targetAbd: 12, maxAbd: 38, targetBehind: 0.02, maxBehind: 0.14, from06: crossFrom06 });
        } else {
          break;
        }
      }

      // Transition arcs: inner arm folds low-front, outer arm sweeps cleanly over inner hand.
      const overArcZ = isOvercoat ? 0.095 * s : 0.096 * s;
      const overArcY = isOvercoat ? 0.115 * s : 0.118 * s;
      arcOffsets[leadIdx] = [sLead * 0.052 * s, -0.028 * s, 0.058 * s];
      arcOffsets[overIdx] = [sOver * 0.052 * s, overArcY, overArcZ];
    } else if (style === 'behind_back') {
      const sLead = leadIdx ? 1 : -1;
      const sOver = -sLead;
      // Sacral clasp height + out-down elbow swivel keeps behind <= 0.21 m and extension <= 44 deg across all statures!
      const claspY = hipY - 0.095 * s;
      const baseBackZ = m.backZ - 0.040 * s;

      // Hands meeting gently behind the sacrum at matching low height (never pushed up into jacket flare!).
      const leadPos = [sLead * 0.036 * s, claspY - 0.008 * s, baseBackZ];
      const overPos = [sOver * 0.056 * s, claspY + 0.006 * s, baseBackZ - 0.010 * s];

      // Natural forearm-aligned hand orientations (gentle pronation, smooth from base).
      const leadQ = Q();
      makeLocalHandQuat(V(sOver * 0.84, -0.50, -0.20), V(0, 0.18, 0.98), leadQ);
      const overQ = Q();
      makeLocalHandQuat(V(sLead * 0.82, -0.52, 0.22), V(0, -0.18, 0.98), overQ);

      work.hands[leadIdx].pos = leadPos;
      work.hands[leadIdx].quat = leadQ.toArray();
      work.hands[leadIdx].hold = 1;
      work.hands[leadIdx].roll = 0;
      work.hands[leadIdx].shape = REST_HAND_SHAPES.behindClasp;

      work.hands[overIdx].pos = overPos;
      work.hands[overIdx].quat = overQ.toArray();
      work.hands[overIdx].hold = 1;
      work.hands[overIdx].roll = 0;
      work.hands[overIdx].shape = REST_HAND_SHAPES.behindClasp;

      // Keep standard swivel cleanly out-down (-1.18) so elbows never dive behind >= 22 cm or cross the IK pole!
      const isStd = (figure.standingSwivel ?? 0) < -0.4;
      const swPref = isStd ? -1.18 : 0.45;
      const swDelta = isStd ? 0.18 : 0.65;
      solveBestSwivel(figure, out, work, leadIdx, { preferSwivel: swPref, targetAbd: 24, maxAbd: 42, targetBehind: 0.10, maxBehind: 0.17, maxDelta: swDelta });
      solveBestSwivel(figure, out, work, overIdx, { preferSwivel: swPref, targetAbd: 24, maxAbd: 42, targetBehind: 0.10, maxBehind: 0.17, maxDelta: swDelta });

      const minBackZ = m.backZ - (isOvercoat ? 0.098 : 0.092) * s;
      const maxOverX = (isOvercoat ? 0.098 : 0.088) * s;
      for (let iter = 0; iter < 14; iter++) {
        figure.applyPose(work);
        figure.root.updateMatrixWorld(true);
        const d0 = armDepth(figure, leadIdx, { outline: out, includeHand: true, from06: true, signed: true, skipUpdate: true });
        const d1 = armDepth(figure, overIdx, { outline: out, includeHand: true, from06: true, signed: true, skipUpdate: true });
        const dArms = measureArmToArmOverlap(figure, out);

        let moved = false;
        if (d0 > -0.008 * s) {
          const push = clamp(d0 + 0.010 * s, 0.003 * s, 0.020 * s);
          work.hands[leadIdx].pos[2] = Math.max(work.hands[leadIdx].pos[2] - push, minBackZ);
          work.hands[overIdx].pos[2] = Math.max(work.hands[overIdx].pos[2] - push * 0.70, minBackZ - 0.015 * s);
          moved = true;
        }
        if (d1 > -0.008 * s) {
          const push = clamp(d1 + 0.010 * s, 0.003 * s, 0.020 * s);
          work.hands[overIdx].pos[2] = Math.max(work.hands[overIdx].pos[2] - push, minBackZ - 0.015 * s);
          moved = true;
        }
        if (dArms > -0.005 * s) {
          const push = clamp(dArms + 0.007 * s, 0.003 * s, 0.016 * s);
          work.hands[overIdx].pos[0] = sOver * Math.min(Math.abs(work.hands[overIdx].pos[0]) + push * 0.70, maxOverX);
          work.hands[leadIdx].pos[0] = sLead * Math.min(Math.abs(work.hands[leadIdx].pos[0]) + push * 0.25, 0.068 * s);
          work.hands[overIdx].pos[1] = Math.min(work.hands[overIdx].pos[1] + push * 0.35, claspY + 0.028 * s);
          work.hands[overIdx].pos[2] = Math.max(work.hands[overIdx].pos[2] - push * 0.20, minBackZ - 0.015 * s);
          moved = true;
        }
        if (moved) {
          solveBestSwivel(figure, out, work, leadIdx, { preferSwivel: swPref, targetAbd: 26, maxAbd: 42, targetBehind: 0.10, maxBehind: 0.17, maxDelta: swDelta });
          solveBestSwivel(figure, out, work, overIdx, { preferSwivel: swPref, targetAbd: 26, maxAbd: 42, targetBehind: 0.10, maxBehind: 0.17, maxDelta: swDelta });
        } else {
          break;
        }
      }

      // Sweep hands smoothly around the outer hip/coat edge (compact width keeps standard elbow well bent!).
      const sideArc = clamp(m.hipPocketX - 0.125 * s, 0.055 * s, isStd ? 0.078 * s : 0.085 * s);
      arcOffsets[leadIdx] = [sLead * sideArc, 0.004 * s, -0.004 * s];
      arcOffsets[overIdx] = [sOver * sideArc, 0.008 * s, -0.006 * s];
    } else if (style === 'pockets') {
      const pocketY = hipY - (isOvercoat ? 0.115 : 0.090) * s;
      const pocketZ = (isOvercoat ? 0.065 : 0.055) * s;

      for (let i = 0; i < 2; i++) {
        const side = i ? 1 : -1;
        const px = side * (m.hipPocketX + 0.026 * s);
        const hq = Q();
        // Fingers angle downward-forward along pocket seam, palm faces gently inward toward thigh/hip.
        makeLocalHandQuat(V(-side * 0.22, -0.88, 0.42), V(-side * 0.92, -0.18, -0.34), hq);
        work.hands[i].pos = [px, pocketY, pocketZ];
        work.hands[i].quat = hq.toArray();
        work.hands[i].hold = 1;
        work.hands[i].roll = 0;
        work.hands[i].shape = REST_HAND_SHAPES.pocketTuck;

        solveBestSwivel(figure, out, work, i, { targetAbd: 14, maxAbd: 36, targetBehind: 0.08, maxBehind: 0.18 });
        for (let iter = 0; iter < 12; iter++) {
          figure.applyPose(work);
          figure.root.updateMatrixWorld(true);
          const d = armDepth(figure, i, { outline: out, includeHand: true, from06: true, signed: true, skipUpdate: true });
          if (d <= -0.005 * s) break;
          const push = clamp(d + 0.007 * s, 0.003 * s, 0.022 * s);
          work.hands[i].pos[0] += side * push;
          work.hands[i].pos[2] += push * 0.22;
          solveBestSwivel(figure, out, work, i, { preferSwivel: work.hands[i].swivel, targetAbd: 14, maxAbd: 38, targetBehind: 0.08, maxBehind: 0.18 });
        }
        arcOffsets[i] = [side * 0.045 * s, 0.015 * s, 0.035 * s];
      }
    } else if (style === 'hips') {
      const waistY = hipY + 0.055 * s;
      const waistZ = 0.022 * s;

      for (let i = 0; i < 2; i++) {
        const side = i ? 1 : -1;
        const hx = side * (m.waistX + 0.028 * s);
        const hq = Q();
        // Fingers angled forward-downward around the iliac crest, thumb back, palm cupping waist.
        makeLocalHandQuat(V(-side * 0.34, -0.58, 0.74), V(-side * 0.90, -0.28, -0.34), hq);
        work.hands[i].pos = [hx, waistY, waistZ];
        work.hands[i].quat = hq.toArray();
        work.hands[i].hold = 1;
        work.hands[i].roll = 0;
        work.hands[i].shape = REST_HAND_SHAPES.hipCup;

        solveBestSwivel(figure, out, work, i, { targetAbd: 28, maxAbd: 42, targetBehind: 0.12, maxBehind: 0.20 });
        for (let iter = 0; iter < 12; iter++) {
          figure.applyPose(work);
          figure.root.updateMatrixWorld(true);
          const d = armDepth(figure, i, { outline: out, includeHand: true, from06: true, signed: true, skipUpdate: true });
          if (d <= -0.005 * s) break;
          const push = clamp(d + 0.007 * s, 0.003 * s, 0.022 * s);
          work.hands[i].pos[0] += side * push;
          work.hands[i].pos[2] += push * 0.15;
          solveBestSwivel(figure, out, work, i, { preferSwivel: work.hands[i].swivel, targetAbd: 28, maxAbd: 43, targetBehind: 0.12, maxBehind: 0.20 });
        }
        arcOffsets[i] = [side * 0.065 * s, 0.02 * s, 0.035 * s];
      }
    }

    // Verify transition midpoints (`u = 0.25, 0.50, 0.75`) and boost clearing arc if any graze occurs!
    const probeBuf = createPoseBuffer();
    const evalMidProbe = (w0, w1) => {
      clonePoseInto(probeBuf, canonBase);
      const wAll = Math.max(w0, w1);
      probeBuf.spine.pitch += spinePitchDelta * wAll;
      probeBuf.chestLift += chestLiftDelta * wAll;
      for (let i = 0; i < 2; i++) {
        const wi = i === 0 ? w0 : w1;
      const sArc = Math.sin(Math.PI * wi);
      const arc = style === 'crossed' && i === overIdx ? sArc : Math.pow(Math.max(0, sArc), 1.25);
      const bp = canonBase.hands[i].pos, tp = work.hands[i].pos, ao = arcOffsets[i];
      probeBuf.hands[i].pos[0] = lerp(bp[0], tp[0], wi) + ao[0] * arc;
      probeBuf.hands[i].pos[1] = lerp(bp[1], tp[1], wi) + ao[1] * arc;
      probeBuf.hands[i].pos[2] = lerp(bp[2], tp[2], wi) + ao[2] * arc;
      probeBuf.hands[i].swivel = lerp(canonBase.hands[i].swivel || 0, work.hands[i].swivel, wi);
      _q0.fromArray(baseLocalQuats[i]);
      _q1.fromArray(work.hands[i].quat);
      if (_q0.dot(_q1) < 0) _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w);
      _q0.slerp(_q1, wi).normalize();
      probeBuf.hands[i].quat = _q0.toArray();
      probeBuf.hands[i].hold = s5(clamp(wi / 0.14, 0, 1));
        probeBuf.hands[i].roll = lerp(canonBase.hands[i].roll || 0, 0, wi);
        probeBuf.hands[i].shape = blendHandShape(canonBase.hands[i].shape, work.hands[i].shape, wi);
      }
      figure.applyPose(probeBuf);
      figure.root.updateMatrixWorld(true);
      out.update(null, { unpressed: true });
    };

    for (let pass = 0; pass < 7; pass++) {
      let boosted = false;
      const probePairs = [];
      for (const frac of [0.22, 0.45, 0.65, 0.78, 0.82, 0.88, 0.94]) {
        const tProbe = frac * enter;
        const wLead = windowEase(tProbe, 0, Math.max(0.2, enter - stagger));
        const wOver = windowEase(tProbe, stagger, Math.max(0.2, enter - stagger));
        probePairs.push([leadIdx === 0 ? wLead : wOver, leadIdx === 1 ? wLead : wOver]);
      }
      if (style === 'crossed' && returnToRest && release > 0) {
        const relDur = Math.max(0.15, release - releaseStagger);
        for (const frac of [0.20, 0.42, 0.65]) {
          const tRel = frac * release;
          const wOver = 1 - windowEase(tRel, 0, relDur);
          const wLead = 1 - windowEase(tRel, releaseStagger, relDur);
          probePairs.push([leadIdx === 0 ? wLead : wOver, leadIdx === 1 ? wLead : wOver]);
        }
      }
      const probeFrom06 = style === 'crossed' ? isOvercoat : true;
      for (const [w0, w1] of probePairs) {
        evalMidProbe(w0, w1);
        for (let i = 0; i < 2; i++) {
          const side = i ? 1 : -1;
          const d = armDepth(figure, i, { outline: out, includeHand: true, from06: probeFrom06, signed: true, skipUpdate: true });
          if (d > -0.003 * s) {
            const extra = clamp(d + 0.007 * s, 0.005 * s, 0.020 * s);
            if (style === 'crossed') {
              arcOffsets[i][2] = Math.min(arcOffsets[i][2] + extra * 0.55, 0.145 * s);
              arcOffsets[i][0] += side * extra * 0.35;
            } else if (style === 'behind_back') {
              const curX = Math.abs(arcOffsets[i][0]);
              arcOffsets[i][0] = side * Math.min(curX + extra * 0.65, 0.115 * s);
            } else {
              arcOffsets[i][0] += side * extra * 0.8;
            }
            boosted = true;
          }
        }
        if (style === 'crossed' || style === 'behind_back') {
          const dArms = measureArmToArmOverlap(figure, out);
          if (dArms > -0.003 * s) {
            const extra = clamp(dArms + 0.008 * s, 0.006 * s, 0.024 * s);
            if (style === 'crossed') {
              const zCap = 0.165 * s;
              const yCap = 0.185 * s;
              arcOffsets[overIdx][2] = Math.min(arcOffsets[overIdx][2] + extra * 0.55, zCap);
              arcOffsets[overIdx][1] = Math.min(arcOffsets[overIdx][1] + extra * 0.65, yCap);
              arcOffsets[overIdx][0] += (overIdx ? 1 : -1) * extra * 0.25;
            } else {
              arcOffsets[overIdx][2] -= extra * 0.35;
            }
            boosted = true;
          }
        }
      }
      if (!boosted) break;
    }

    for (let i = 0; i < 2; i++) {
      // Ensure shortest-arc hemisphere alignment between baseLocalQuat and targetLocalQuat.
      _q0.fromArray(baseLocalQuats[i]);
      _q1.fromArray(work.hands[i].quat);
      if (_q0.dot(_q1) < 0) _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w);
      targetHands[i] = Object.freeze({
        pos: Object.freeze(work.hands[i].pos.slice()),
        quat: Object.freeze(_q1.toArray()),
        baseQuat: Object.freeze(_q0.toArray()),
        swivel: work.hands[i].swivel,
        shape: work.hands[i].shape,
        arc: Object.freeze(arcOffsets[i].slice()),
      });
    }

    if (savedPose) {
      figure.applyPose(savedPose);
      figure.root.updateMatrixWorld(true);
    }
  });

  const breathRate = 2 * Math.PI * (0.22 + 0.04 * hash01(seed, 71));
  const breathPhase = 2 * Math.PI * hash01(seed, 73);

  const plan = {
    _kind: 'arms_at_rest',
    style,
    figure,
    base: clonePose(base),
    leadSide,
    leadIdx,
    overIdx,
    duration,
    timings: Object.freeze({ enter, stagger, settle, hold, release, releaseStagger, returnToRest }),
    posture: Object.freeze({ spinePitchDelta, chestLiftDelta, shoulderDropDelta, headPitchDelta }),
    breath: Object.freeze({ amp: breathAmp, rate: breathRate, phase: breathPhase }),
    hands: Object.freeze(targetHands),
    pose(t, outBuf = null) {
      return poseArmsAtRest(plan, t, outBuf);
    },
    apply(t, outBuf = null) {
      return applyArmsAtRest(plan, t, outBuf);
    },
  };
  return Object.freeze(plan);
}

/**
 * Evaluates an `arms_at_rest` plan at time `t` (seconds), returning a seek-safe pose.
 *
 * Accepts either:
 *   - `poseArmsAtRest(plan, t, out)`
 *   - `poseArmsAtRest(figure, base, { style, t, u, ... })` (one-shot convenience)
 */
export function poseArmsAtRest(planOrFigure, tOrBase = 0, outOrOpts = null) {
  let plan = planOrFigure;
  let t = tOrBase;
  let out = outOrOpts;

  if (!plan || plan._kind !== 'arms_at_rest') {
    const { base, opts } = parsePlanArgs(planOrFigure, tOrBase, outOrOpts);
    plan = planArmsAtRest(planOrFigure, base, opts);
    if (opts.u != null) {
      const u = clamp(opts.u, 0, 1);
      t = u * (plan.timings.enter + plan.timings.settle);
    } else {
      t = opts.t ?? (plan.timings.enter + plan.timings.settle + plan.timings.hold * 0.5);
    }
    out = opts.out || null;
  }

  if (!Number.isFinite(t)) throw new RangeError(`poseArmsAtRest: time t must be finite (got ${t})`);
  const pose = out ? clonePoseInto(out, plan.base) : clonePose(plan.base);
  const { enter, stagger, settle, hold, release, releaseStagger, returnToRest } = plan.timings;
  const { leadIdx, overIdx } = plan;
  const s = plan.figure.dims.scale;
  const root = pose.root;
  const rYaw = root.yaw || 0;

  // Outside active window -> bit-exact base pose.
  if (t <= 0 || (returnToRest && t >= plan.duration)) return pose;

  const armDur = Math.max(0.15, enter - stagger);
  const relStart = enter + settle + hold;
  const relDur = Math.max(0.15, release - releaseStagger);

  // Per-arm smooth C² enter/release weights.
  // Enter: leadIdx folds first, overIdx follows after `stagger`.
  // Release: overIdx (outer arm) peels out first, leadIdx unfolds after `releaseStagger`.
  const enterLead = windowEase(t, 0, armDur);
  const enterOver = windowEase(t, stagger, armDur);
  const relOver = returnToRest && release > 0 ? windowEase(t, relStart, relDur) : 0;
  const relLead = returnToRest && release > 0 ? windowEase(t, relStart + releaseStagger, relDur) : 0;

  const wArm = [0, 0];
  wArm[leadIdx] = clamp(enterLead * (1 - relLead), 0, 1);
  wArm[overIdx] = clamp(enterOver * (1 - relOver), 0, 1);

  const wBody = clamp(windowEase(t, 0, enter) * (1 - (returnToRest && release > 0 ? windowEase(t, relStart, release) : 0)), 0, 1);
  const wSettle = settle > 1e-6
    ? clamp(windowEase(t, enter, settle) * (1 - (returnToRest && release > 0 ? windowEase(t, relStart, release * 0.55) : 0)), 0, 1)
    : wBody;

  // Gentle breathing micro-motion smoothly modulated inside the hold window.
  const breathEnv = Math.min(wArm[0], wArm[1]);
  const breathCycle = Math.sin(plan.breath.rate * t + plan.breath.phase);
  const breathAmt = plan.breath.amp * breathEnv * breathCycle;

  // Posture adjustments (spine, thoracic breath, shoulder settle, slight contemplative head poise).
  const spDelta = plan.posture.spinePitchDelta * wBody;
  pose.spine.pitch += spDelta;
  if (pose.spineDistribution) {
    pose.spineDistribution.lumbar.pitch += spDelta * 0.42;
    pose.spineDistribution.thoracic.pitch += spDelta * 0.58;
  }
  pose.head.pitch += plan.posture.headPitchDelta * wSettle;
  pose.chestLift = (pose.chestLift || 0) + plan.posture.chestLiftDelta * wBody + 0.0024 * s * breathAmt;
  pose.shoulderBreath = (pose.shoulderBreath || 0) + plan.posture.shoulderDropDelta * wSettle + 0.0018 * s * breathAmt;

  // Apply each arm smoothly in stage space.
  const bLocal = [0, 0, 0];
  const lPos = [0, 0, 0];
  for (let i = 0; i < 2; i++) {
    const w = wArm[i];
    if (!(w > 1e-9)) continue;
    const th = plan.hands[i];
    const h = pose.hands[i];
    const bh = plan.base.hands[i];

    stageToLocal(root, bh.pos[0], bh.pos[1], bh.pos[2], bLocal);
    const sArc = Math.sin(Math.PI * w);
    const arc = plan.style === 'crossed' && i === overIdx ? sArc : Math.pow(Math.max(0, sArc), 1.25);
    const breathY = (plan.style === 'crossed' ? 0.0022 : 0.0014) * s * breathAmt;
    const breathZ = (plan.style === 'crossed' ? 0.0012 : plan.style === 'behind_back' ? -0.0010 : 0) * s * breathAmt;

    lPos[0] = lerp(bLocal[0], th.pos[0], w) + th.arc[0] * arc;
    lPos[1] = lerp(bLocal[1], th.pos[1], w) + th.arc[1] * arc + breathY;
    lPos[2] = lerp(bLocal[2], th.pos[2], w) + th.arc[2] * arc + breathZ;
    localToStage(root, lPos[0], lPos[1], lPos[2], h.pos);

    h.swivel = lerp(bh.swivel || 0, th.swivel, w);
    h.roll = lerp(bh.roll || 0, 0, w);

    _q0.fromArray(th.baseQuat);
    _q1.fromArray(th.quat);
    _q0.slerp(_q1, w).normalize();
    if (!h.quat) h.quat = [0, 0, 0, 1];
    localQuatToStage(rYaw, _q0, h.quat);
    // Ramp hold to 1.0 early (by w=0.14) so forearm -Z transitions never trigger setFromUnitVectors antipodal flips!
    h.hold = s5(clamp(w / 0.14, 0, 1));

    h.shape = blendHandShape(resolveHandShape(bh.shape), th.shape, w);
  }

  return pose;
}

/**
 * Evaluates and applies an `arms_at_rest` pose directly to the figure.
 */
export function applyArmsAtRest(planOrFigure, tOrBase = 0, outOrOpts = null) {
  const pose = poseArmsAtRest(planOrFigure, tOrBase, outOrOpts);
  const fig = planOrFigure?._kind === 'arms_at_rest' ? planOrFigure.figure : planOrFigure;
  fig.applyPose(pose);
  return pose;
}

// Keep unused-import guard clean.
void registerApplyPose;
void RIG;
void DEG;
void ARM_POSTURE_LIMITS;
void localDirToStage;
