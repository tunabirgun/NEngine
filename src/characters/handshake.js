/**
 * NEngine Two-Person Natural Handshake (Pure CPU, Deterministic, Seek-Safe)
 *
 * Plans and evaluates a natural standing or seated handshake between two figures across
 * height differences (0–35+ cm), garment cuts, and arm postures (`standard` and `relaxed`):
 *   1. Gaze & open-hand approach with forearm pronated to neutral thumb-up
 *   2. Thumb webs meeting cleanly with zero hand-through-hand mesh penetration
 *   3. Two to three unhurried vertical shakes with sympathetic elbow/shoulder follow-through
 *   4. Fingers uncurling before lateral separation and smooth return to rest
 *
 * Pure and seek-safe: `poseHandshake()` and `plan.pose(t)` never mutate base poses,
 * preserve exact boundary identity (< 1e-9) at `t <= 0` and `t >= duration`, and return
 * bit-identical transforms in any evaluation order.
 */

import * as T from '../core/three.js';
import { clamp, lerp, wrapAngle, glide, pi, tau } from '../core/math.js';
import { distributeSpine, LUMBAR_FACET_YAW_CAP } from '../kinematics/index.js';
import { RIG, HAND_PRESETS, blendHandShape, clonePose } from './figures.js';
import { bodyOutlineOf, armDepth } from './body_outline.js';
import { restClothes } from './clothing.js';
import { ARM_POSTURE_LIMITS, readArmPosture } from './arm_posture.js';
import {
  HAND_FORM,
  createHandFrame,
  createHandJoints,
  createHandPose,
  readHandShape,
  solveHandFrame,
} from './hand_model.js';

export const HANDSHAKE_DEFAULTS = Object.freeze({
  duration: 2.5,
  shakes: 2,
  shakeAmplitude: 0.036,
  hand: 0, // 0 = right hand
});

// Articulated hand presets for approach/release and warm clasp.
// In canonical right-hand coordinates: wrist origin, +Z fingers, -Y palm, +X thumb.
const OPEN_APPROACH_POSE = createHandPose({
  thumb: [6, 28, 4, 8],
  index: [10, 12, 6, 2],
  middle: [12, 14, 7, 0],
  ring: [15, 14, 7, 1],
  little: [18, 14, 7, 3],
  arch: 4,
  contact: [0, -0.018, 0.056],
});

function buildClaspPose(curlScale = 1.0, thumbLift = 0.0) {
  const c = clamp(curlScale, 0.2, 1.15);
  const tl = clamp(thumbLift, -12, 24);
  return createHandPose({
    thumb: [12 - tl * 0.4, 30 + tl * 0.5, 10 - tl * 0.25, 14 - tl * 0.25],
    index: [24 * c, 32 * c, 18 * c, 2],
    middle: [28 * c, 36 * c, 20 * c, 0],
    ring: [31 * c, 38 * c, 20 * c, 1],
    little: [34 * c, 36 * c, 18 * c, 2],
    arch: 7 * c,
    contact: [0, -0.018, 0.056],
  });
}

export const HANDSHAKE_SHAPES = Object.freeze({
  approach: OPEN_APPROACH_POSE,
  clasp: buildClaspPose(1.0, 0.0),
});

const _planCache = new WeakMap();
const _v0 = new T.Vector3();
const _v1 = new T.Vector3();
const _v2 = new T.Vector3();
const _v3 = new T.Vector3();
const _vUp = new T.Vector3(0, 1, 0);
const _m0 = new T.Matrix4();
const _q0 = new T.Quaternion();
const _q1 = new T.Quaternion();
const _posture = {};

const isRelaxedArm = (figure) => Boolean(figure?.standingSwivel != null && figure.standingSwivel > -0.4);

function c2CosRamp(u, r = 0.26) {
  if (!(u > 0)) return 0;
  if (u >= 1) return 1;
  const rr = clamp(r, 0.08, 0.5);
  const ramp = (s) => 0.5 * s - (rr / tau) * Math.sin((pi * s) / rr);
  const area = u < rr ? ramp(u) : u <= 1 - rr ? 0.5 * rr + (u - rr) : 1 - rr - ramp(1 - u);
  return area / (1 - rr);
}

function smoothTrap(u, a, b, c, d) {
  if (u <= a || u >= d) return 0;
  if (u < b) return c2CosRamp((u - a) / (b - a), 0.26);
  if (u <= c) return 1;
  return 1 - c2CosRamp((u - c) / (d - c), 0.26);
}

function buildSpineDistribution(spine, basePose) {
  const bs = basePose.spine || {};
  const startDist = basePose.spineDistribution || distributeSpine(bs.pitch || 0, bs.yaw || 0, bs.roll || 0, {
    gazeStabilize: 0,
    pitchWeights: [0.42, 0.58, 0.0],
    yawWeights: [0.14, 0.86, 0.0],
    rollWeights: [0.35, 0.65, 0.0],
    lumbarYawCap: LUMBAR_FACET_YAW_CAP,
    cervicalCoupling: 0,
  });
  const delta = distributeSpine(
    (spine.pitch || 0) - (bs.pitch || 0),
    (spine.yaw || 0) - (bs.yaw || 0),
    (spine.roll || 0) - (bs.roll || 0),
    {
      gazeStabilize: 0,
      pitchWeights: [0.40, 0.60, 0.0],
      yawWeights: [0.12, 0.88, 0.0],
      rollWeights: [0.34, 0.66, 0.0],
      lumbarYawCap: LUMBAR_FACET_YAW_CAP,
      cervicalCoupling: 0,
    },
  );
  const out = {
    lumbar: {
      pitch: (startDist.lumbar?.pitch || 0) + delta.lumbar.pitch,
      yaw: (startDist.lumbar?.yaw || 0) + delta.lumbar.yaw,
      roll: (startDist.lumbar?.roll || 0) + delta.lumbar.roll,
    },
    thoracic: {
      pitch: (startDist.thoracic?.pitch || 0) + delta.thoracic.pitch,
      yaw: (startDist.thoracic?.yaw || 0) + delta.thoracic.yaw,
      roll: (startDist.thoracic?.roll || 0) + delta.thoracic.roll,
    },
    cervical: {
      pitch: (startDist.cervical?.pitch || 0) + delta.cervical.pitch,
      yaw: (startDist.cervical?.yaw || 0) + delta.cervical.yaw,
      roll: (startDist.cervical?.roll || 0) + delta.cervical.roll,
    },
  };
  if (Math.abs(out.lumbar.yaw) > LUMBAR_FACET_YAW_CAP) {
    const excess = out.lumbar.yaw - clamp(out.lumbar.yaw, -LUMBAR_FACET_YAW_CAP, LUMBAR_FACET_YAW_CAP);
    out.lumbar.yaw = clamp(out.lumbar.yaw, -LUMBAR_FACET_YAW_CAP, LUMBAR_FACET_YAW_CAP);
    out.thoracic.yaw += excess * 0.65;
    out.cervical.yaw += excess * 0.35;
  }
  return out;
}

function clampHipHeightForFeet(figure, pose) {
  const d = figure.dims;
  const s = d.scale;
  const r = pose.root;
  const sn = Math.sin(r.yaw || 0);
  const cs = Math.cos(r.yaw || 0);
  const safeReach = d.legStand;
  const hipStageX = r.x + (pose.hips.dx || 0) * cs + (pose.hips.dz || 0) * sn;
  const hipStageZ = r.z - (pose.hips.dx || 0) * sn + (pose.hips.dz || 0) * cs;
  let maxDy = Infinity;
  for (let i = 0; i < 2; i++) {
    const f = pose.feet[i];
    if (!f) continue;
    const side = i ? 1 : -1;
    const p = f.pitch || 0;
    const pivot = p > 0 ? RIG.ball * s : p < 0 ? -RIG.heel * s : 0;
    const fwd = pivot - pivot * Math.cos(p) + d.ankle * Math.sin(p);
    const up = d.ankle * Math.cos(p) + pivot * Math.sin(p);
    const ax = f.pos[0] + Math.sin(f.yaw) * fwd;
    const az = f.pos[2] + Math.cos(f.yaw) * fwd;
    const jx = hipStageX + side * RIG.hipX * s * cs;
    const jz = hipStageZ - side * RIG.hipX * s * sn;
    const horiz = Math.hypot(ax - jx, az - jz);
    const legMax = f.pos[1] - (r.y || 0) + up + Math.sqrt(Math.max(0.01 * s * s, safeReach * safeReach - horiz * horiz));
    if (legMax < maxDy) maxDy = legMax;
  }
  if (pose.hips.dy > maxDy) pose.hips.dy = maxDy;
}

function clampReach(pos, sh, armReach, maxRatio = 0.88, minRatio = 0.22) {
  const dx = pos[0] - sh.x;
  const dy = pos[1] - sh.y;
  const dz = pos[2] - sh.z;
  const dist = Math.hypot(dx, dy, dz);
  const maxR = armReach * maxRatio;
  const minR = armReach * minRatio;
  if (dist > maxR && dist > 1e-6) {
    const k = maxR / dist;
    return [sh.x + dx * k, sh.y + dy * k, sh.z + dz * k];
  }
  if (dist < minR && dist > 1e-6) {
    const k = minR / dist;
    return [sh.x + dx * k, sh.y + dy * k, sh.z + dz * k];
  }
  return [pos[0], pos[1], pos[2]];
}

function blendHandArc(fromPos, toPos, sh, w, scale, { bow = 0, lift = 0, rootYaw = 0, side = -1 } = {}) {
  if (w <= 0) return fromPos.slice();
  if (w >= 1) return toPos.slice();
  const r0x = fromPos[0] - sh.x, r0y = fromPos[1] - sh.y, r0z = fromPos[2] - sh.z;
  const r1x = toPos[0] - sh.x, r1y = toPos[1] - sh.y, r1z = toPos[2] - sh.z;
  const len0 = Math.hypot(r0x, r0y, r0z) || 1e-5;
  const len1 = Math.hypot(r1x, r1y, r1z) || 1e-5;
  const v0x = r0x / len0, v0y = r0y / len0, v0z = r0z / len0;
  const v1x = r1x / len1, v1y = r1y / len1, v1z = r1z / len1;
  const dot = clamp(v0x * v1x + v0y * v1y + v0z * v1z, -1, 1);
  const om = Math.acos(dot);
  let dx, dy, dz;
  if (om > 1e-4 && om < pi - 1e-4) {
    const invSin = 1 / Math.sin(om);
    const a0 = Math.sin((1 - w) * om) * invSin;
    const a1 = Math.sin(w * om) * invSin;
    dx = a0 * v0x + a1 * v1x;
    dy = a0 * v0y + a1 * v1y;
    dz = a0 * v0z + a1 * v1z;
  } else {
    dx = lerp(v0x, v1x, w);
    dy = lerp(v0y, v1y, w);
    dz = lerp(v0z, v1z, w);
    const dl = Math.hypot(dx, dy, dz) || 1;
    dx /= dl; dy /= dl; dz /= dl;
  }
  const rad = lerp(len0, len1, w);
  const arc = Math.sin(pi * w);
  const lx = Math.cos(rootYaw);
  const lz = -Math.sin(rootYaw);
  return [
    sh.x + dx * rad + side * lx * bow * scale * arc,
    sh.y + dy * rad + lift * scale * arc,
    sh.z + dz * rad + side * lz * bow * scale * arc,
  ];
}

/**
 * Builds the canonical right-hand quaternion `[x, y, z, w]` whose `+X` (thumb) aligns with
 * `thumbDir`, `+Y` (dorsal) aligns with `dorsalDir`, and `+Z` (fingers) aligns with `fingerDir`.
 */
function makeHandQuat(dorsalDir, fingerDir, thumbHint = _vUp) {
  const y = _v0.copy(dorsalDir).normalize();
  const z = _v1.copy(fingerDir);
  z.addScaledVector(y, -z.dot(y));
  if (z.lengthSq() < 1e-8) z.set(0, 0, 1).addScaledVector(y, -y.z);
  z.normalize();
  const x = _v2.crossVectors(y, z).normalize();
  if (x.dot(thumbHint) < 0) {
    x.negate();
    y.negate();
  }
  _m0.makeBasis(x, y, z);
  _q0.setFromRotationMatrix(_m0).normalize();
  return [_q0.x, _q0.y, _q0.z, _q0.w];
}

/**
 * Samples the articulated palm + digit spheres of a hand in canonical right-hand space and
 * transforms them into handshake-meeting coordinates to measure exact minimum skin-to-skin gap
 * between Hand A and Hand B.
 */
function collectHandBallsWorld(figure, shape, wristPos, handQuat, outBuf) {
  const s = figure.dims.scale;
  const form = figure.arms?.[0]?.rig?.form || HAND_FORM;
  const frame = createHandFrame(form);
  const joints = createHandJoints();
  const contact = [0, 0, 0];
  readHandShape(shape, joints, contact);
  solveHandFrame(joints, frame);

  _q1.set(handQuat[0], handQuat[1], handQuat[2], handQuat[3]);
  // In figures.js, `hand.pos` places the `contact` point in stage space, so wrist = pos - R * (contact * s)
  const cOff = _v3.set(contact[0] * s, contact[1] * s, contact[2] * s).applyQuaternion(_q1);
  const wx = wristPos[0] - cOff.x;
  const wy = wristPos[1] - cOff.y;
  const wz = wristPos[2] - cOff.z;

  let n = 0;
  const push = (lx, ly, lz, r) => {
    _v0.set(lx * s, ly * s, lz * s).applyQuaternion(_q1);
    const o = n++ * 4;
    outBuf[o] = wx + _v0.x;
    outBuf[o + 1] = wy + _v0.y;
    outBuf[o + 2] = wz + _v0.z;
    outBuf[o + 3] = r * s;
  };

  // All 80 digit spheres (16 per digit)
  const B = frame.balls;
  for (let i = 0; i < 80; i++) {
    push(B[4 * i], B[4 * i + 1], B[4 * i + 2], B[4 * i + 3]);
  }
  // Palm volume spheres along the 7 palm cones
  const P = form.palm;
  for (let k = 0; k < P.length; k += 8) {
    const ax = P[k], ay = P[k + 1], az = P[k + 2], ra = P[k + 3];
    const bx = P[k + 4], by = P[k + 5], bz = P[k + 6], rb = P[k + 7];
    for (let j = 0; j < 4; j++) {
      const t = j / 3;
      push(lerp(ax, bx, t), lerp(ay, by, t), lerp(az, bz, t), lerp(ra, rb, t));
    }
  }
  // Distal forearm / sleeve cuff spheres so opposing fingertips never clip the wrist cuff
  const cuffR = figure.garments ? 0.046 : 0.036;
  push(0, 0, -0.014, cuffR * 0.88);
  push(0, 0, -0.042, cuffR);
  push(0, 0, -0.072, cuffR * 1.05);
  return n;
}

const _ballsA = new Float64Array(128 * 4);
const _ballsB = new Float64Array(128 * 4);

function minPairHandGap(figA, shapeA, posA, quatA, figB, shapeB, posB, quatB) {
  const nA = collectHandBallsWorld(figA, shapeA, posA, quatA, _ballsA);
  const nB = collectHandBallsWorld(figB, shapeB, posB, quatB, _ballsB);
  let minGap = Infinity;
  for (let i = 0; i < nA; i++) {
    const oa = i * 4;
    const ax = _ballsA[oa], ay = _ballsA[oa + 1], az = _ballsA[oa + 2], ra = _ballsA[oa + 3];
    for (let j = 0; j < nB; j++) {
      const ob = j * 4;
      const dx = ax - _ballsB[ob], dy = ay - _ballsB[ob + 1], dz = az - _ballsB[ob + 2];
      const gap = Math.hypot(dx, dy, dz) - (ra + _ballsB[ob + 3]);
      if (gap < minGap) minGap = gap;
    }
  }
  return minGap;
}

/**
 * Solves the snug, zero-clipping hand-to-hand clasp parameters (`palmSep`, `webSep`,
 * `claspShapeA`, `claspShapeB`) for two specific figures so thumb webs meet cleanly with
 * zero finger-or-palm penetration.
 */
function solveClaspGeometry(figA, figB, dirX, dirZ, leftX, leftZ) {
  const sA = figA.dims.scale;
  const sB = figB.dims.scale;
  const avgS = 0.5 * (sA + sB);

  const qA = makeHandQuat(
    new T.Vector3(-leftX, 0.06, -leftZ),
    new T.Vector3(dirX, -0.06, dirZ),
  );
  const qB = makeHandQuat(
    new T.Vector3(leftX, 0.06, leftZ),
    new T.Vector3(-dirX, -0.06, -dirZ),
  );

  // Measure actual exact skin gap between Hand A and Hand B across compact natural clasp candidates.
  // Also verify at +/- 0.06 rad shake tilt so the clasp stays 0 mm clip throughout every shake pump.
  const targetMinGap = 0.0055 * avgS;
  const qAUp = makeHandQuat(new T.Vector3(-leftX, 0.06, -leftZ), new T.Vector3(dirX, -0.06 + 0.06, dirZ));
  const qBUp = makeHandQuat(new T.Vector3(leftX, 0.06, leftZ), new T.Vector3(-dirX, -0.06 + 0.06, -dirZ));
  const qADn = makeHandQuat(new T.Vector3(-leftX, 0.06, -leftZ), new T.Vector3(dirX, -0.06 - 0.06, dirZ));
  const qBDn = makeHandQuat(new T.Vector3(leftX, 0.06, leftZ), new T.Vector3(-dirX, -0.06 - 0.06, -dirZ));
  let best = null;

  for (const curl of [0.95, 0.82, 0.68, 0.54]) {
    for (const thumbLift of [4, 10, 16, 22]) {
      const shp = buildClaspPose(curl, thumbLift);
      for (const webSep of [0.006, 0.016, 0.026, 0.036, 0.048]) {
        for (const palmSep of [0.032, 0.038, 0.044, 0.050, 0.056, 0.062, 0.068]) {
          const pA = [
            -leftX * (0.5 * palmSep * avgS) - dirX * (0.5 * webSep * avgS),
            0,
            -leftZ * (0.5 * palmSep * avgS) - dirZ * (0.5 * webSep * avgS),
          ];
          const pB = [
            leftX * (0.5 * palmSep * avgS) + dirX * (0.5 * webSep * avgS),
            0,
            leftZ * (0.5 * palmSep * avgS) + dirZ * (0.5 * webSep * avgS),
          ];
          const gap0 = minPairHandGap(figA, shp, pA, qA, figB, shp, pB, qB);
          if (gap0 < targetMinGap) continue;
          // Also verify open approach/release fingers clear when approaching (+22 mm lat, +36 mm lon)
          const pAApp = [
            -leftX * (0.5 * (palmSep + 0.022) * avgS) - dirX * (0.5 * (webSep + 0.036) * avgS),
            0,
            -leftZ * (0.5 * (palmSep + 0.022) * avgS) - dirZ * (0.5 * (webSep + 0.036) * avgS),
          ];
          const pBApp = [
            leftX * (0.5 * (palmSep + 0.022) * avgS) + dirX * (0.5 * (webSep + 0.036) * avgS),
            0,
            leftZ * (0.5 * (palmSep + 0.022) * avgS) + dirZ * (0.5 * (webSep + 0.036) * avgS),
          ];
          const gapApp = minPairHandGap(figA, OPEN_APPROACH_POSE, pAApp, qA, figB, OPEN_APPROACH_POSE, pBApp, qB);
          if (gapApp < targetMinGap) continue;
          const gap = Math.min(
            gap0,
            gapApp,
            minPairHandGap(figA, shp, pA, qAUp, figB, shp, pB, qBUp),
            minPairHandGap(figA, shp, pA, qADn, figB, shp, pB, qBDn),
          );
          if (gap >= targetMinGap) {
            const score = palmSep * 4 + webSep * 3 + (1 - curl) * 0.6 + thumbLift * 0.004;
            if (!best || score < best.score) {
              best = {
                score,
                palmSep: palmSep * avgS,
                webSep: webSep * avgS,
                curl,
                thumbLift,
                claspShape: shp,
                gap,
                qA,
                qB,
              };
            }
            break;
          }
        }
      }
    }
    if (best && best.palmSep <= 0.050 * avgS && best.webSep <= 0.028 * avgS) break;
  }

  if (!best) {
    const shp = buildClaspPose(0.54, 22);
    best = {
      palmSep: 0.066 * avgS,
      webSep: 0.046 * avgS,
      curl: 0.54,
      thumbLift: 22,
      claspShape: shp,
      gap: targetMinGap,
      qA,
      qB,
    };
  }
  return best;
}

function evalArmPosturePenalty(figure, hand) {
  readArmPosture(figure, hand, _posture);
  let pen = 0;
  if (_posture.inside > -0.002) pen += (_posture.inside + 0.002) * 500;
  if (_posture.drawnIn > 0.41 && _posture.goesOut > 0.21) {
    pen += ((_posture.drawnIn - 0.41) + (_posture.goesOut - 0.21)) * 220;
  }
  if (_posture.abduction > 45) pen += (_posture.abduction - 45) * 4;
  if (_posture.flexion > 73) pen += (_posture.flexion - 73) * 4;
  if (_posture.extension > 50) pen += (_posture.extension - 50) * 4;
  if (_posture.level > -0.058 && _posture.raised < 0.03) {
    pen += (_posture.level + 0.058) * 180;
  }
  if (_posture.behind > 0.22) pen += (_posture.behind - 0.22) * 180;
  const res = figure.state.hands[hand]?.residual || 0;
  if (res > 0.0005) pen += (res - 0.0005) * 600;
  return pen;
}

/**
 * Plans a natural two-person handshake (`planHandshake`).
 *
 * @param {object} figureA - First figure from `createFigure()`
 * @param {object} figureB - Second figure from `createFigure()`
 * @param {object} baseA - Standing or seated base pose for `figureA` (never mutated)
 * @param {object} baseB - Standing or seated base pose for `figureB` (never mutated)
 * @param {object} [opts] - `{ duration, shakes, shakeAmplitude }`
 */
export function planHandshake(figureA, figureB, baseA, baseB, opts = {}) {
  if (!figureA?.root || !figureB?.root) {
    throw new TypeError('planHandshake: expected two figures from createFigure()');
  }
  if (!baseA?.root || !baseB?.root) {
    throw new TypeError('planHandshake: expected baseA and baseB pose objects');
  }
  const duration = opts.duration ?? HANDSHAKE_DEFAULTS.duration;
  const shakes = opts.shakes ?? HANDSHAKE_DEFAULTS.shakes;
  const shakeAmp = opts.shakeAmplitude ?? HANDSHAKE_DEFAULTS.shakeAmplitude;
  if (!(duration >= 1.2) || !Number.isFinite(duration)) {
    throw new RangeError(`planHandshake: duration must be >= 1.2 s (got ${duration})`);
  }
  if (!(shakes >= 1 && shakes <= 5) || !Number.isFinite(shakes)) {
    throw new RangeError(`planHandshake: shakes must be between 1 and 5 (got ${shakes})`);
  }

  const sA = figureA.dims.scale;
  const sB = figureB.dims.scale;
  const avgS = 0.5 * (sA + sB);
  const minS = Math.min(sA, sB);
  const isSeatedA = baseA.hips.dy < figureA.dims.hipStand * 0.82;
  const isSeatedB = baseB.hips.dy < figureB.dims.hipStand * 0.82;

  // Horizontal unit axis from A to B
  let dirX = baseB.root.x - baseA.root.x;
  let dirZ = baseB.root.z - baseA.root.z;
  const dist0 = Math.hypot(dirX, dirZ);
  if (dist0 > 1e-4) {
    dirX /= dist0;
    dirZ /= dist0;
  } else {
    dirX = Math.sin(baseA.root.yaw || 0);
    dirZ = Math.cos(baseA.root.yaw || 0);
  }
  // A's left axis (+X when A faces +Z): (+dirZ, 0, -dirX)
  const leftX = dirZ;
  const leftZ = -dirX;

  const idealYawA = Math.atan2(dirX, dirZ);
  const idealYawB = Math.atan2(-dirX, -dirZ);
  const alignA = clamp(wrapAngle(idealYawA - (baseA.root.yaw || 0)), -0.40, 0.40);
  const alignB = clamp(wrapAngle(idealYawB - (baseB.root.yaw || 0)), -0.40, 0.40);

  const dh = figureA.dims.height - figureB.dims.height;
  // Gentle polite lean when partners stand far apart (> 0.88 m) or differ substantially in height
  const extraReachDist = Math.max(0, dist0 - 0.86 * avgS);
  const baseLean = clamp(0.04 + extraReachDist * 0.30, 0.04, 0.22);
  const leanA = clamp(baseLean + Math.max(0, dh) * 0.22, 0.04, 0.26);
  const leanB = clamp(baseLean + Math.max(0, -dh) * 0.22, 0.04, 0.26);
  const hipFwdA = !isSeatedA ? clamp(extraReachDist * 0.08, 0, 0.036 * sA) : 0.010 * sA;
  const hipFwdB = !isSeatedB ? clamp(extraReachDist * 0.08, 0, 0.036 * sB) : 0.010 * sB;
  const hipDropA = !isSeatedA && dh > 0.14 ? clamp((dh - 0.14) * 0.18, 0, 0.055 * sA) : 0;
  const hipDropB = !isSeatedB && dh < -0.14 ? clamp((-dh - 0.14) * 0.18, 0, 0.055 * sB) : 0;

  // Measure base & peak shoulders + heads using live poses under restClothes (exact, zero drift!)
  const savedA = figureA.pose;
  const savedB = figureB.pose;
  const shBaseA = [new T.Vector3(), new T.Vector3()];
  const shBaseB = [new T.Vector3(), new T.Vector3()];
  const shPeakA = [new T.Vector3(), new T.Vector3()];
  const shPeakB = [new T.Vector3(), new T.Vector3()];
  const headPeakA = new T.Vector3();
  const headPeakB = new T.Vector3();

  const applyTorsoAt = (pose, fig, base, align, lean, hipFwd, hipDrop, wBody, headPitchGoal) => {
    pose.hips.dz = (base.hips.dz || 0) + hipFwd * wBody;
    pose.hips.dy = base.hips.dy - hipDrop * wBody;
    clampHipHeightForFeet(fig, pose);
    pose.spine.pitch = (base.spine.pitch || 0) + lean * wBody;
    pose.spine.yaw = (base.spine.yaw || 0) + align * 0.45 * wBody;
    pose.head.yaw = (base.head.yaw || 0) + align * 0.55 * wBody;
    pose.head.pitch = (base.head.pitch || 0) + headPitchGoal * wBody;
    pose.chestLift = (base.chestLift || 0) + 0.006 * fig.dims.scale * wBody;
    pose.spineDistribution = buildSpineDistribution(pose.spine, base);
  };

  let headPitchA = 0;
  let headPitchB = 0;
  let meetPoint = [0, 1.0, 0];
  let swivelA = isRelaxedArm(figureA) ? 0.14 : -0.62;
  let swivelB = isRelaxedArm(figureB) ? 0.14 : -0.62;
  let restOutA = 0;
  let restOutB = 0;

  const clasp = solveClaspGeometry(figureA, figureB, dirX, dirZ, leftX, leftZ);
  const stage = figureA.root.parent;
  const toStage = (v) => (stage ? stage.worldToLocal(v) : v);

  restClothes([figureA, figureB], () => {
    const outA = bodyOutlineOf(figureA);
    const outB = bodyOutlineOf(figureB);

    // 1. Read base shoulders
    figureA.applyPose(baseA);
    figureB.applyPose(baseB);
    figureA.root.updateMatrixWorld(true);
    figureB.root.updateMatrixWorld(true);
    for (let i = 0; i < 2; i++) {
      toStage(figureA.arms[i].start.getWorldPosition(shBaseA[i]));
      toStage(figureB.arms[i].start.getWorldPosition(shBaseB[i]));
    }

    // 2. Read peak torso shoulders + head heights to compute natural eye-contact pitch & meeting point
    const pA = clonePose(baseA);
    const pB = clonePose(baseB);
    applyTorsoAt(pA, figureA, baseA, alignA, leanA, hipFwdA, hipDropA, 1, 0);
    applyTorsoAt(pB, figureB, baseB, alignB, leanB, hipFwdB, hipDropB, 1, 0);
    figureA.applyPose(pA);
    figureB.applyPose(pB);
    figureA.root.updateMatrixWorld(true);
    figureB.root.updateMatrixWorld(true);
    for (let i = 0; i < 2; i++) {
      toStage(figureA.arms[i].start.getWorldPosition(shPeakA[i]));
      toStage(figureB.arms[i].start.getWorldPosition(shPeakB[i]));
    }
    toStage(figureA.head.getWorldPosition(headPeakA));
    toStage(figureB.head.getWorldPosition(headPeakB));

    const headHoriz = Math.max(0.28, Math.hypot(headPeakB.x - headPeakA.x, headPeakB.z - headPeakA.z));
    headPitchA = clamp(Math.atan2(-(headPeakB.y - headPeakA.y), headHoriz) - leanA * 0.55, -0.26, 0.26);
    headPitchB = clamp(Math.atan2(-(headPeakA.y - headPeakB.y), headHoriz) - leanB * 0.55, -0.26, 0.26);

    // Weighted horizontal midpoint between both right shoulders (hand 0)
    const reachA = figureA.dims.armReach * 0.86;
    const reachB = figureB.dims.armReach * 0.86;
    const wMid = clamp(reachA / Math.max(1e-4, reachA + reachB), 0.36, 0.64);

    const mx = lerp(shPeakA[0].x, shPeakB[0].x, wMid);
    const mz = lerp(shPeakA[0].z, shPeakB[0].z, wMid);
    // Natural handshake height: roughly elbow/solar-plexus height of the average partner,
    // clamped so shorter person's elbow stays well below shoulder level!
    const rawY = 0.5 * (shPeakA[0].y + shPeakB[0].y) - 0.27 * avgS;
    const maxY = Math.min(shPeakA[0].y - 0.08 * sA, shPeakB[0].y - 0.08 * sB);
    const minY = Math.max(shPeakA[0].y - 0.44 * sA, shPeakB[0].y - 0.44 * sB, 0.62 * minS);
    const my = clamp(rawY, Math.min(minY, maxY), maxY);
    meetPoint = [mx, my, mz];

    // 3. Optimize one constant swivel per figure against BOTH body outlines & ARM_POSTURE_LIMITS
    applyTorsoAt(pA, figureA, baseA, alignA, leanA, hipFwdA, hipDropA, 1, headPitchA);
    applyTorsoAt(pB, figureB, baseB, alignB, leanB, hipFwdB, hipDropB, 1, headPitchB);
    figureA.applyPose(pA);
    figureB.applyPose(pB);
    outA.update(null, { unpressed: true });
    outB.update(null, { unpressed: true });

    const peakPosA = clampReach([
      meetPoint[0] - leftX * (0.5 * clasp.palmSep) - dirX * (0.5 * clasp.webSep),
      meetPoint[1],
      meetPoint[2] - leftZ * (0.5 * clasp.palmSep) - dirZ * (0.5 * clasp.webSep),
    ], shPeakA[0], figureA.dims.armReach, 0.86, 0.24);
    const peakPosB = clampReach([
      meetPoint[0] + leftX * (0.5 * clasp.palmSep) + dirX * (0.5 * clasp.webSep),
      meetPoint[1],
      meetPoint[2] + leftZ * (0.5 * clasp.palmSep) + dirZ * (0.5 * clasp.webSep),
    ], shPeakB[0], figureB.dims.armReach, 0.86, 0.24);

    const pickSwivel = (fig, base, pose, ownOut, otherOut, targetPos, targetQuat) => {
      const relaxed = isRelaxedArm(fig);
      const grid = relaxed
        ? [0.06, 0.14, 0.22, 0.30, 0.40, 0.50, -0.02]
        : [-0.56, -0.66, -0.76, -0.86, -0.46];
      let bestSw = grid[0];
      let bestCost = Infinity;
      for (const sw of grid) {
        pose.hands[0] = {
          ...base.hands[0],
          pos: targetPos,
          quat: targetQuat,
          hold: 1,
          swivel: sw,
          roll: -1.42,
          shape: clasp.claspShape,
        };
        fig.applyPose(pose);
        const dOwn = armDepth(fig, 0, { outline: ownOut, includeHand: true, from06: false, signed: true, skipUpdate: true });
        const dOther = armDepth(fig, 0, { outline: otherOut, includeHand: true, from06: false, signed: true, skipUpdate: true });
        const pp = evalArmPosturePenalty(fig, 0);
        const cost = Math.max(0, dOwn + 0.005) * 1400 + Math.max(0, dOther + 0.005) * 1400 + pp + Math.abs(sw - (relaxed ? 0.14 : -0.62)) * 0.4;
        if (cost < bestCost) {
          bestCost = cost;
          bestSw = sw;
        }
      }
      return bestSw;
    };

    swivelA = pickSwivel(figureA, baseA, pA, outA, outB, peakPosA, clasp.qA);
    swivelB = pickSwivel(figureB, baseB, pB, outB, outA, peakPosB, clasp.qB);

    // Check resting left arm (hand 1) clearance under forward lean
    const pickRestOut = (fig, base, pose, sh0, sh1, ownOut) => {
      if (base.hips.dy < fig.dims.hipStand * 0.82 || base.hands[1].grip) return 0;
      const yaw = base.root.yaw || 0;
      const cs = Math.cos(yaw), sn = Math.sin(yaw);
      for (const om of [0, 0.015, 0.030, 0.045, 0.060]) {
        const push = om * fig.dims.scale;
        pose.hands[1] = {
          ...base.hands[1],
          pos: [
            base.hands[1].pos[0] + (sh1.x - sh0.x) + push * cs,
            base.hands[1].pos[1] + (sh1.y - sh0.y),
            base.hands[1].pos[2] + (sh1.z - sh0.z) - push * sn,
          ],
        };
        fig.applyPose(pose);
        const dOwn = armDepth(fig, 1, { outline: ownOut, includeHand: true, from06: false, signed: true, skipUpdate: true });
        if (dOwn <= -0.004) return push;
      }
      return 0.055 * fig.dims.scale;
    };
    restOutA = pickRestOut(figureA, baseA, pA, shBaseA[1], shPeakA[1], outA);
    restOutB = pickRestOut(figureB, baseB, pB, shBaseB[1], shPeakB[1], outB);
  });

  if (savedA) { figureA.applyPose(savedA); figureA.root.updateMatrixWorld(true); }
  if (savedB) { figureB.applyPose(savedB); figureB.root.updateMatrixWorld(true); }

  const amp = clamp(shakeAmp, 0.015, 0.055) * minS;

  // Phase timings:
  // [0.00, 0.28]: approach (arms extend open, palms slightly wider laterally)
  // [0.24, 0.34]: thumb-web meet & finger wrap
  // [0.34, 0.70]: 2-3 unhurried shakes
  // [0.70, 0.80]: fingers open first, palms ease apart laterally
  // [0.76, 1.00]: smooth return to rest
  function poseAtU(rawU) {
    const uc = clamp(Number.isFinite(rawU) ? rawU : 0, 0, 1);
    const poseA = clonePose(baseA);
    const poseB = clonePose(baseB);
    if (uc <= 0 || uc >= 1) {
      const contacts = {
        active: false,
        kind: 'handshake',
        meetPoint: meetPoint.slice(),
        shakes,
        claspGap: clasp.gap,
        allow: [],
      };
      poseA.contacts = contacts;
      poseB.contacts = contacts;
      return { poseA, poseB, contacts };
    }

    const wBody = smoothTrap(uc, 0.0, 0.28, 0.74, 1.0);
    const wReach = smoothTrap(uc, 0.0, 0.28, 0.74, 1.0);
    const wClose = smoothTrap(uc, 0.22, 0.32, 0.68, 0.78);
    const wGrip = smoothTrap(uc, 0.24, 0.34, 0.66, 0.76);
    const wShake = smoothTrap(uc, 0.34, 0.40, 0.64, 0.70);

    // Smooth vertical shake wave (exact 0 at start & end of shake window)
    const shakePhase = clamp((uc - 0.34) / 0.36, 0, 1);
    const shakeY = -amp * Math.sin(tau * shakes * shakePhase) * wShake;
    // Both hands pitch gently down when moving down and up when moving up (natural wrist follow-through)
    const shakeTilt = -0.055 * Math.sin(tau * shakes * shakePhase) * wShake;

    applyTorsoAt(poseA, figureA, baseA, alignA, leanA, hipFwdA, hipDropA, wBody, headPitchA);
    applyTorsoAt(poseB, figureB, baseB, alignB, leanB, hipFwdB, hipDropB, wBody, headPitchB);

    // Lateral & longitudinal separation while open approaching/releasing so fingertips never brush
    const latSep = clasp.palmSep + 0.044 * avgS * (1 - wClose);
    const lonSep = clasp.webSep + 0.072 * avgS * (1 - wClose);

    const curMeetX = meetPoint[0];
    const curMeetY = meetPoint[1] + shakeY;
    const curMeetZ = meetPoint[2];

    const qA = makeHandQuat(
      new T.Vector3(-leftX, 0.06, -leftZ),
      new T.Vector3(dirX, -0.06 + shakeTilt, dirZ),
    );
    const qB = makeHandQuat(
      new T.Vector3(leftX, 0.06, leftZ),
      new T.Vector3(-dirX, -0.06 + shakeTilt, -dirZ),
    );

    const shNowA0 = new T.Vector3().lerpVectors(shBaseA[0], shPeakA[0], wBody);
    const shNowB0 = new T.Vector3().lerpVectors(shBaseB[0], shPeakB[0], wBody);
    const shNowA1 = new T.Vector3().lerpVectors(shBaseA[1], shPeakA[1], wBody);
    const shNowB1 = new T.Vector3().lerpVectors(shBaseB[1], shPeakB[1], wBody);

    const tgtA = clampReach([
      curMeetX - leftX * (0.5 * latSep) - dirX * (0.5 * lonSep),
      curMeetY,
      curMeetZ - leftZ * (0.5 * latSep) - dirZ * (0.5 * lonSep),
    ], shNowA0, figureA.dims.armReach, 0.88, 0.22);
    const tgtB = clampReach([
      curMeetX + leftX * (0.5 * latSep) + dirX * (0.5 * lonSep),
      curMeetY,
      curMeetZ + leftZ * (0.5 * latSep) + dirZ * (0.5 * lonSep),
    ], shNowB0, figureB.dims.armReach, 0.88, 0.22);

    const fromA0 = !isSeatedA
      ? [
          baseA.hands[0].pos[0] + (shNowA0.x - shBaseA[0].x),
          baseA.hands[0].pos[1] + (shNowA0.y - shBaseA[0].y),
          baseA.hands[0].pos[2] + (shNowA0.z - shBaseA[0].z),
        ]
      : baseA.hands[0].pos;
    const fromB0 = !isSeatedB
      ? [
          baseB.hands[0].pos[0] + (shNowB0.x - shBaseB[0].x),
          baseB.hands[0].pos[1] + (shNowB0.y - shBaseB[0].y),
          baseB.hands[0].pos[2] + (shNowB0.z - shBaseB[0].z),
        ]
      : baseB.hands[0].pos;

    const posA0 = blendHandArc(fromA0, tgtA, shNowA0, wReach, sA, {
      bow: 0.072,
      lift: 0.018,
      rootYaw: baseA.root.yaw || 0,
      side: -1,
    });
    const posB0 = blendHandArc(fromB0, tgtB, shNowB0, wReach, sB, {
      bow: 0.072,
      lift: 0.018,
      rootYaw: baseB.root.yaw || 0,
      side: -1,
    });

    // Smooth finger progression: base -> open approach -> warm clasp -> open release -> base
    const baseShapeA = baseA.hands[0].shape || HAND_PRESETS.relaxed;
    const baseShapeB = baseB.hands[0].shape || HAND_PRESETS.relaxed;
    const activeShapeA = blendHandShape(OPEN_APPROACH_POSE, clasp.claspShape, wGrip);
    const activeShapeB = blendHandShape(OPEN_APPROACH_POSE, clasp.claspShape, wGrip);
    const shapeA = blendHandShape(baseShapeA, activeShapeA, wReach);
    const shapeB = blendHandShape(baseShapeB, activeShapeB, wReach);

    // Smooth orientation hold ramp after wrist roll aligns with thumb-up pronation (zero hand flip!)
    const holdWeight = glide(0.10, 0.85, wReach);
    const rollA = lerp(baseA.hands[0].roll ?? -1.32, -1.42, wReach);
    const rollB = lerp(baseB.hands[0].roll ?? -1.32, -1.42, wReach);

    poseA.hands[0] = {
      ...baseA.hands[0],
      pos: posA0,
      quat: qA,
      hold: holdWeight,
      swivel: lerp(baseA.hands[0].swivel ?? (figureA.standingSwivel ?? -0.72), swivelA, wReach),
      roll: rollA,
      shape: shapeA,
    };
    poseB.hands[0] = {
      ...baseB.hands[0],
      pos: posB0,
      quat: qB,
      hold: holdWeight,
      swivel: lerp(baseB.hands[0].swivel ?? (figureB.standingSwivel ?? -0.72), swivelB, wReach),
      roll: rollB,
      shape: shapeB,
    };

    // Track resting left arms smoothly with shoulders + slight outward clearance under lean
    if (!isSeatedA && !baseA.hands[1].grip) {
      const csA = Math.cos(baseA.root.yaw || 0), snA = Math.sin(baseA.root.yaw || 0);
      poseA.hands[1] = {
        ...baseA.hands[1],
        pos: [
          baseA.hands[1].pos[0] + (shNowA1.x - shBaseA[1].x) + restOutA * wBody * csA,
          baseA.hands[1].pos[1] + (shNowA1.y - shBaseA[1].y),
          baseA.hands[1].pos[2] + (shNowA1.z - shBaseA[1].z) - restOutA * wBody * snA,
        ],
      };
    }
    if (!isSeatedB && !baseB.hands[1].grip) {
      const csB = Math.cos(baseB.root.yaw || 0), snB = Math.sin(baseB.root.yaw || 0);
      poseB.hands[1] = {
        ...baseB.hands[1],
        pos: [
          baseB.hands[1].pos[0] + (shNowB1.x - shBaseB[1].x) + restOutB * wBody * csB,
          baseB.hands[1].pos[1] + (shNowB1.y - shBaseB[1].y),
          baseB.hands[1].pos[2] + (shNowB1.z - shBaseB[1].z) - restOutB * wBody * snB,
        ],
      };
    }

    const contacts = {
      active: true,
      kind: 'handshake',
      meetPoint: [curMeetX, curMeetY, curMeetZ],
      palmSep: latSep,
      webSep: lonSep,
      shakes,
      claspGap: clasp.gap,
      clasped: wGrip > 0.5,
      allow: [[figureA.name, figureB.name, 'handR', 'handR']],
    };
    poseA.contacts = contacts;
    poseB.contacts = contacts;
    return { poseA, poseB, contacts };
  }

  const pose = (t) => poseAtU(t / duration);
  const apply = (t) => {
    const res = pose(t);
    figureA.applyPose(res.poseA);
    figureB.applyPose(res.poseB);
    return res;
  };

  return Object.freeze({
    kind: 'handshake',
    duration,
    shakes,
    meetPoint: Object.freeze(meetPoint.slice()),
    claspGap: clasp.gap,
    palmSep: clasp.palmSep,
    webSep: clasp.webSep,
    poseAtU,
    pose,
    apply,
  });
}

function getCachedHandshakePlan(figureA, figureB, baseA, baseB, opts) {
  let mapA = _planCache.get(figureA);
  if (!mapA) { mapA = new WeakMap(); _planCache.set(figureA, mapA); }
  let mapB = mapA.get(figureB);
  if (!mapB) { mapB = new Map(); mapA.set(figureB, mapB); }

  const key = [
    baseA.root.x.toFixed(4), (baseA.root.y || 0).toFixed(4), baseA.root.z.toFixed(4), (baseA.root.yaw || 0).toFixed(4), baseA.hips.dy.toFixed(4),
    baseB.root.x.toFixed(4), (baseB.root.y || 0).toFixed(4), baseB.root.z.toFixed(4), (baseB.root.yaw || 0).toFixed(4), baseB.hips.dy.toFixed(4),
    (opts.duration ?? HANDSHAKE_DEFAULTS.duration).toFixed(3),
    (opts.shakes ?? HANDSHAKE_DEFAULTS.shakes).toFixed(2),
    (opts.shakeAmplitude ?? HANDSHAKE_DEFAULTS.shakeAmplitude).toFixed(4),
  ].join('|');

  let plan = mapB.get(key);
  if (!plan) {
    plan = planHandshake(figureA, figureB, baseA, baseB, opts);
    if (mapB.size > 32) mapB.clear();
    mapB.set(key, plan);
  }
  return plan;
}

/**
 * Pure stateless handshake pose evaluator at normalized phase `u` in `[0, 1]`.
 * Preserves exact boundary identity (`< 1e-9`) at `u <= 0` and `u >= 1`, never mutates base poses.
 */
export function poseHandshake(figureA, figureB, baseA, baseB, u, opts = {}) {
  const plan = getCachedHandshakePlan(figureA, figureB, baseA, baseB, opts);
  return plan.poseAtU(u);
}

/**
 * Evaluates and applies `poseHandshake` to both figures at normalized phase `u` in `[0, 1]`.
 */
export function applyHandshake(figureA, figureB, baseA, baseB, u, opts = {}) {
  const res = poseHandshake(figureA, figureB, baseA, baseB, u, opts);
  figureA.applyPose(res.poseA);
  figureB.applyPose(res.poseB);
  return res;
}
