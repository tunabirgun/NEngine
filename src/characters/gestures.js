/**
 * NEngine Expressive Emotional Gestures & Anti-Clipping Interpersonal Interactions
 *
 * Pure, side-effect-free, deterministic, seek-safe pose controllers built on NEngine's
 * verified biomechanics conventions:
 * - Right-handed Y-up, +Z forward, hand 0 = Right (side = -1, -X), hand 1 = Left (side = +1, +X)
 * - Euler 'YXZ': +pitch forward/bow, -pitch lean back/chin up, +yaw left, +roll tilt top right
 * - Forearm roll: 0 = palm down, -1.4 = neutral thumb-up, -2.35..-3.05 = anatomical supination
 * - Skull ellipsoid: (rx = 0.10, ry = 0.136, rz = 0.11) * s (mean headR = 0.112 * s)
 * - Upper torso ellipse: (a_x = 0.206 * build * s, a_z = 0.144 * s)
 * - White & Panjabi 3-bone spine with strict +/- 8 deg lumbar facet yaw cap
 * - Zero Math.random() / Date.now(): all asymmetry & micro-variation via hash01(seed, k)
 * - Exact boundary identity (< 1e-9) at u <= 0 and u >= 1; zero basePose mutation
 */

import * as T from '../core/three.js';
import { clamp, lerp, lerpAngle, wrapAngle, glide, hash01, pi, tau } from '../core/math.js';
import { solve2BoneSoftIK, distributeSpine, LUMBAR_FACET_YAW_CAP } from '../kinematics/index.js';
import { RIG, HAND_PRESETS, resolveHandShape, blendHandShape, clonePose } from './figures.js';
import { bodyOutlineOf, armDepth } from './body_outline.js';
import { handSpheresOf, restClothes } from './clothing.js';
import { ARM_POSTURE_LIMITS, readArmPosture } from './arm_posture.js';
import { createSolid, depthAtXYZ } from '../validation/solid_depth.js';
import { bodyPartsOf } from '../validation/body_map.js';
import { rootPoint, stagePointOf, setStageTransform, alignAnchorTo, setPoseGrip, carryPoint } from './motions.js';
import { resolveDrinkHoldFit } from './vessel_grips.js';

// ── Public Constants & Catalog Metadata ──────────────────────────────────────

export const EMOTIONAL_GESTURES = Object.freeze([
  'surprise',
  'anger',
  'explain',
  'laugh',
  'grief_sigh',
  'shrug',
  'beckon',
  'dismiss',
]);

export const INTERACTION_GESTURES = Object.freeze([
  'hug',
  'kiss',
  'rest_head_on_instrument',
  'glass_toast',
  'comfort_pat',
]);

const mkShape = (curl, cup, thumbAbduct, thumbOppose, grasp, wristPitch = 0, wristYaw = 0) =>
  Object.freeze({
    curl,
    cup,
    thumbAbduct,
    thumbOppose,
    wristPitch,
    wristYaw,
    grasp: Object.freeze(grasp),
  });

/**
 * Watertight sculptural hand presets for emotional and interpersonal gestures.
 * Every shape lies inside the verified closed-manifold curl/cup envelope of `buildHand`.
 */
export const GESTURE_HAND_SHAPES = Object.freeze({
  palm_open: mkShape(0.10, 0.08, 0.56, 0.06, [0, -0.014, 0.060], -0.18, 0.0),
  palm_supine: mkShape(0.20, 0.18, 0.48, 0.14, [0, -0.016, 0.060], -0.08, 0.04),
  fist: mkShape(1.52, 0.44, 0.18, 1.12, [0, -0.025, 0.056], 0.04, 0.0),
  point: mkShape(1.05, 0.34, 0.24, 0.85, [0, -0.022, 0.072], -0.04, 0.0),
  beckon_open: mkShape(0.18, 0.14, 0.42, 0.15, [0, -0.016, 0.062], -0.22, 0.0),
  beckon_curl: mkShape(1.18, 0.42, 0.28, 0.52, [0, -0.024, 0.060], 0.22, 0.0),
  dismiss_flat: mkShape(0.12, 0.06, 0.46, 0.08, [0, -0.014, 0.060], -0.24, -0.08),
  brow_touch: mkShape(0.42, 0.26, 0.24, 0.34, [0, -0.018, 0.064], 0.06, 0.0),
  cheek_cup: mkShape(0.32, 0.30, 0.32, 0.28, [0, -0.018, 0.060], 0.02, 0.0),
  back_rest: mkShape(0.24, 0.18, 0.34, 0.20, [0, -0.016, 0.060], 0.0, 0.0),
  pat_palm: mkShape(0.26, 0.22, 0.32, 0.22, [0, -0.016, 0.060], -0.04, 0.0),
  guitar_drape: mkShape(0.46, 0.28, 0.26, 0.30, [0, -0.018, 0.062], 0.08, 0.0),
  glass_hold: mkShape(0.92, 0.54, 0.28, 0.64, [0, -0.024, 0.062], 0.0, 0.0),
});

// Anatomical constants matching `figures.js`
const SKULL_RX = 0.10;
const SKULL_RY = 0.136;
const SKULL_RZ = 0.11;
const HEAD_MEAN_R = 0.112;
const TORSO_AX = 0.206;
const TORSO_AZ = 0.144;
// Anterior lip contact point in body-scaled head-local coordinates (just on the front lip ovoid)
const LIP_LOCAL_Y = -0.042;
const LIP_LOCAL_Z = 0.106;

// Pre-allocated zero-GC scratch math buffers (strictly ephemeral per synchronous call)
const _v0 = new T.Vector3();
const _v1 = new T.Vector3();
const _v2 = new T.Vector3();
const _v3 = new T.Vector3();
const _v4 = new T.Vector3();
const _v5 = new T.Vector3();
const _v6 = new T.Vector3();
const _vZero = new T.Vector3(0, 0, 0);
const _vOne = new T.Vector3(1, 1, 1);
const _vUp = new T.Vector3(0, 1, 0);
const _vFwd = new T.Vector3(0, 0, 1);
const _q0 = new T.Quaternion();
const _q1 = new T.Quaternion();
const _q2 = new T.Quaternion();
const _q3 = new T.Quaternion();
const _q4 = new T.Quaternion();
const _q5 = new T.Quaternion();
const _e0 = new T.Euler(0, 0, 0, 'YXZ');
const _e1 = new T.Euler(0, 0, 0, 'XYZ');
const _m0 = new T.Matrix4();
const _m1 = new T.Matrix4();
const _m2 = new T.Matrix4();
const _m3 = new T.Matrix4();
const _m4 = new T.Matrix4();
const _m5 = new T.Matrix4();
const _m6 = new T.Matrix4();
const _m7 = new T.Matrix4();
const _m8 = new T.Matrix4();
const _mBasis = new T.Matrix4();

const _ikOrig = [0, 0, 0];
const _ikTgt = [0, 0, 0];
const _ikOut = {
  mid: [0, 0, 0],
  end: [0, 0, 0],
  upperDir: [0, 0, 0],
  lowerDir: [0, 0, 0],
  bendDir: [0, 0, 0],
  rawDist: 0,
  effDist: 0,
  upperAngle: 0,
  hingeAngle: 0,
  softClamped: false,
};

const _swOrigV = new T.Vector3();
const _swGoalV = new T.Vector3();
const _swWristV = new T.Vector3();
const _swEffV = new T.Vector3();
const _swMidV = new T.Vector3();
const _swDirV = new T.Vector3();
const _swLowV = new T.Vector3();
const _swPoleV = new T.Vector3();
const _swAcrossV = new T.Vector3();
const _swTmpV = new T.Vector3();
const _swEndQ = new T.Quaternion();
const _swAuxQ = new T.Quaternion();
const _swTransQ = new T.Quaternion();
const _swLocalDirV = new T.Vector3();
const _swRestDir = new T.Vector3(0, -0.6, 0.8);
const _swRestPoleR = new T.Vector3(-0.28, -0.8, -0.6).normalize();
const _swRestPoleL = new T.Vector3(0.28, -0.8, -0.6).normalize();
const _postureTmp = {};
const _handSpots = new Float64Array(64 * 4);
const _soloClearCache = new WeakMap();
const _headSolidsCache = new WeakMap();

const isRelaxedArm = (figure) => Boolean(figure?.standingSwivel != null && figure.standingSwivel > -0.4);

const _spineLegacyOpts = {
  gazeStabilize: 0,
  pitchWeights: [0.42, 0.58, 0.0],
  yawWeights: [0.14, 0.86, 0.0],
  rollWeights: [0.35, 0.65, 0.0],
  cervicalCoupling: 0,
};

const _spineTmpOut = {
  lumbar: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  thoracic: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  cervical: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  lumbarYawClamped: false,
};

// ── General Math & Envelope Helpers ──────────────────────────────────────────

function c2CosRamp(u, r = 0.34) {
  if (!(u > 0)) return 0;
  if (u >= 1) return 1;
  const rr = clamp(r, 0.08, 0.5);
  const ramp = (s) => 0.5 * s - (rr / tau) * Math.sin((pi * s) / rr);
  const area = u < rr ? ramp(u) : u <= 1 - rr ? 0.5 * rr + (u - rr) : 1 - rr - ramp(1 - u);
  return area / (1 - rr);
}

/**
 * Smooth C2 plateau window with configurable onset delay (in ms) normalized by `duration`.
 * Strictly 0 for u <= delayU and u >= 1, peaking at 1 across [delayU + rise, 1 - fall].
 */
function phasedWindow(u, delayMs, durationSec, rise = 0.28, fall = 0.28) {
  const uc = clamp(u, 0, 1);
  if (uc <= 0 || uc >= 1) return 0;
  const dur = Math.max(0.6, durationSec);
  const maxDelay = Math.max(0, 1 - rise - fall - 0.06);
  const dU = clamp((delayMs / 1000) / dur, 0, Math.min(0.14, maxDelay));
  if (uc <= dU) return 0;
  const rEnd = dU + rise;
  const fStart = 1 - fall;
  if (uc < rEnd) return glide(dU, rEnd, uc);
  if (uc <= fStart) return 1;
  return 1 - glide(fStart, 1, uc);
}

/**
 * Smooth C2 bell curve over [a, b] with peak 1 at midpoint and 0 outside [a, b].
 */
function smoothBell(u, a, b) {
  if (u <= a || u >= b) return 0;
  const s = (u - a) / (b - a);
  return Math.sin(pi * s) ** 2 * glide(0, 0.18, s) * (1 - glide(0.82, 1, s)) +
    Math.sin(pi * s) ** 2 * (1 - glide(0, 0.18, s) * (1 - glide(0.82, 1, s))) * Math.sin(pi * s) ** 2;
}

/**
 * Smooth C2 cosine-ramped plateau window rising on [a, b], holding on [b, c], falling on [c, d].
 * Uses `c2CosRamp` (peak slope ~1.35 vs quintic's 1.875) for strictly lower peak angular velocity
 * while maintaining exact C2 continuity (zero velocity & acceleration) at all endpoints.
 */
function smoothTrap(u, a, b, c, d) {
  if (u <= a || u >= d) return 0;
  if (u < b) return c2CosRamp((u - a) / (b - a), 0.26);
  if (u <= c) return 1;
  return 1 - c2CosRamp((u - c) / (d - c), 0.26);
}

function resolveDominantHand(figure, opts = {}) {
  const dom = opts.dominantHand ?? opts.hand;
  if (dom === 0 || dom === 'right' || dom === 'R') return 0;
  if (dom === 1 || dom === 'left' || dom === 'L') return 1;
  return 0;
}

function resolveAsymmetry(figure, opts = {}) {
  const seed = opts.seed ?? figure?.name ?? 'gesture';
  return {
    seed,
    lagPhase: 0.08 + 0.07 * hash01(seed, 1),
    ampScale: 0.60 + 0.20 * hash01(seed, 2),
    offsetY: (0.02 + 0.02 * hash01(seed, 3)) * (hash01(seed, 5) >= 0.5 ? 1 : -1),
    offsetX: (0.02 + 0.02 * hash01(seed, 4)) * (hash01(seed, 6) >= 0.5 ? 1 : -1),
    microPhase: hash01(seed, 7) * tau,
  };
}

function materializeBaseSpine(basePose) {
  if (basePose?.spineDistribution) {
    const b = basePose.spineDistribution;
    return {
      lumbar: { pitch: b.lumbar?.pitch || 0, yaw: b.lumbar?.yaw || 0, roll: b.lumbar?.roll || 0 },
      thoracic: { pitch: b.thoracic?.pitch || 0, yaw: b.thoracic?.yaw || 0, roll: b.thoracic?.roll || 0 },
      cervical: { pitch: b.cervical?.pitch || 0, yaw: b.cervical?.yaw || 0, roll: b.cervical?.roll || 0 },
    };
  }
  const sp = basePose?.spine || {};
  const d = distributeSpine(sp.pitch || 0, sp.yaw || 0, sp.roll || 0, {
    gazeStabilize: 0,
    pitchWeights: [0.42, 0.58, 0.0],
    yawWeights: [0.14, 0.86, 0.0],
    rollWeights: [0.35, 0.65, 0.0],
    lumbarYawCap: LUMBAR_FACET_YAW_CAP,
    cervicalCoupling: 0,
  });
  return {
    lumbar: { pitch: d.lumbar.pitch, yaw: d.lumbar.yaw, roll: d.lumbar.roll },
    thoracic: { pitch: d.thoracic.pitch, yaw: d.thoracic.yaw, roll: d.thoracic.roll },
    cervical: { pitch: d.cervical.pitch, yaw: d.cervical.yaw, roll: d.cervical.roll },
  };
}

function buildSpineDist(spine, basePoseOrDist = null, opts = null) {
  const hasBasePose = Boolean(basePoseOrDist && basePoseOrDist.spine && !basePoseOrDist.lumbar);
  const startDist = hasBasePose ? materializeBaseSpine(basePoseOrDist) : basePoseOrDist;
  let d;
  if (hasBasePose && opts?.blendBase == null && !opts?.pitchWeights) {
    // Delta-additive mode: guarantees C0/C1 continuity at u=0+ and u=1- for any basePose.spineDistribution
    const bs = basePoseOrDist.spine || {};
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
    d = {
      lumbar: {
        pitch: startDist.lumbar.pitch + delta.lumbar.pitch,
        yaw: startDist.lumbar.yaw + delta.lumbar.yaw,
        roll: startDist.lumbar.roll + delta.lumbar.roll,
      },
      thoracic: {
        pitch: startDist.thoracic.pitch + delta.thoracic.pitch,
        yaw: startDist.thoracic.yaw + delta.thoracic.yaw,
        roll: startDist.thoracic.roll + delta.thoracic.roll,
      },
      cervical: {
        pitch: startDist.cervical.pitch + delta.cervical.pitch,
        yaw: startDist.cervical.yaw + delta.cervical.yaw,
        roll: startDist.cervical.roll + delta.cervical.roll,
      },
    };
  } else {
    d = distributeSpine(spine.pitch || 0, spine.yaw || 0, spine.roll || 0, {
      gazeStabilize: 0,
      pitchWeights: opts?.pitchWeights || [0.40, 0.60, 0.0],
      yawWeights: opts?.yawWeights || [0.12, 0.88, 0.0],
      rollWeights: opts?.rollWeights || [0.34, 0.66, 0.0],
      lumbarYawCap: LUMBAR_FACET_YAW_CAP,
      cervicalCoupling: 0,
    });
    if (startDist && opts?.blendBase != null) {
      const w = clamp(opts.blendBase, 0, 1);
      for (const seg of ['lumbar', 'thoracic', 'cervical']) {
        d[seg].pitch = lerp(startDist[seg].pitch || 0, d[seg].pitch, w);
        d[seg].yaw = lerp(startDist[seg].yaw || 0, d[seg].yaw, w);
        d[seg].roll = lerp(startDist[seg].roll || 0, d[seg].roll, w);
      }
    }
  }
  if (opts?.cervicalAdd) {
    d.cervical.pitch += opts.cervicalAdd.pitch || 0;
    d.cervical.yaw += opts.cervicalAdd.yaw || 0;
    d.cervical.roll += opts.cervicalAdd.roll || 0;
  }
  // Enforce strict +/- 8 deg lumbar facet yaw cap unconditionally
  if (Math.abs(d.lumbar.yaw) > LUMBAR_FACET_YAW_CAP) {
    const excess = d.lumbar.yaw - clamp(d.lumbar.yaw, -LUMBAR_FACET_YAW_CAP, LUMBAR_FACET_YAW_CAP);
    d.lumbar.yaw = clamp(d.lumbar.yaw, -LUMBAR_FACET_YAW_CAP, LUMBAR_FACET_YAW_CAP);
    d.thoracic.yaw += excess * 0.65;
    d.cervical.yaw += excess * 0.35;
  }
  return {
    lumbar: { pitch: d.lumbar.pitch, yaw: d.lumbar.yaw, roll: d.lumbar.roll },
    thoracic: { pitch: d.thoracic.pitch, yaw: d.thoracic.yaw, roll: d.thoracic.roll },
    cervical: { pitch: d.cervical.pitch, yaw: d.cervical.yaw, roll: d.cervical.roll },
  };
}

/**
 * Pure forward kinematics matching `figures.js:applyPose` exactly (zero scene mutation).
 * Returns reusable or fresh transforms for shoulders, thoracic frame, and head frame.
 */
function evalPoseFK(figure, pose, out = null) {
  const s = figure.dims.scale;
  const r = pose.root;
  const h = pose.hips;
  const sp = pose.spine;
  const hd = pose.head;

  _q0.setFromAxisAngle(_vUp, r.yaw || 0);
  _m0.compose(_v0.set(r.x || 0, r.y || 0, r.z || 0), _q0, _vOne);
  _m1.compose(_vZero, _q1.identity(), _v1.set(s, s, s));
  _m2.multiplyMatrices(_m0, _m1); // mLocal: body -> stage
  _m3.copy(_m2).invert(); // mInv: stage -> body

  _e0.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ');
  _q0.setFromEuler(_e0);
  _m4.compose(_v0.set((h.dx || 0) / s, (h.dy || 0) / s, (h.dz || 0) / s), _q0, _vOne); // hips

  const dist =
    pose.spineDistribution ||
    distributeSpine(sp.pitch || 0, sp.yaw || 0, sp.roll || 0, _spineLegacyOpts, _spineTmpOut);

  _e0.set(dist.lumbar.pitch || 0, dist.lumbar.yaw || 0, dist.lumbar.roll || 0, 'YXZ');
  _q1.setFromEuler(_e0);
  _m5.compose(_vZero, _q1, _vOne); // lumbar

  _e0.set(dist.thoracic.pitch || 0, dist.thoracic.yaw || 0, dist.thoracic.roll || 0, 'YXZ');
  _q2.setFromEuler(_e0);
  _m6.compose(_v0.set(0, RIG.lumbarY + (pose.chestLift || 0) / s, 0), _q2, _vOne); // thoracic

  _e0.set(
    (dist.cervical.pitch || 0) + (hd.pitch || 0) * 0.35,
    (dist.cervical.yaw || 0) + (hd.yaw || 0) * 0.35,
    (dist.cervical.roll || 0) + (hd.roll || 0) * 0.35,
    'YXZ',
  );
  _q3.setFromEuler(_e0);
  _m7.compose(_v0.set(0, RIG.cervicalY, 0.004), _q3, _vOne); // cervical

  _e0.set((hd.pitch || 0) * 0.65, (hd.yaw || 0) * 0.65, (hd.roll || 0) * 0.65, 'YXZ');
  _q4.setFromEuler(_e0);
  _m8.compose(_v0.set(0, RIG.headFromCervicalY, 0.004), _q4, _vOne); // head

  // Chain body-local transforms: hips -> lumbar -> thoracic -> cervical -> head
  _m5.premultiply(_m4); // lumbar in body
  _m6.premultiply(_m5); // thoracic in body
  _m7.premultiply(_m6); // cervical in body
  _m8.premultiply(_m7); // head in body

  // Torso body-local quaternion (hips * lumbar * thoracic)
  _q5.copy(_q0).multiply(_q1).multiply(_q2);

  const res = out || {
    mLocal: new T.Matrix4(),
    mInv: new T.Matrix4(),
    torsoQuat: new T.Quaternion(),
    thoraxStageMat: new T.Matrix4(),
    thoraxStageInv: new T.Matrix4(),
    chestStagePos: new T.Vector3(),
    headStageMat: new T.Matrix4(),
    headStageInv: new T.Matrix4(),
    headStagePos: new T.Vector3(),
    lipStagePos: new T.Vector3(),
    shoulderBody: [new T.Vector3(), new T.Vector3()],
    shoulderStage: [new T.Vector3(), new T.Vector3()],
  };

  res.mLocal.copy(_m2);
  res.mInv.copy(_m3);
  res.torsoQuat.copy(_q5);
  res.thoraxStageMat.multiplyMatrices(_m2, _m6);
  res.thoraxStageInv.copy(res.thoraxStageMat).invert();
  res.chestStagePos.set(0, 0.16, 0).applyMatrix4(res.thoraxStageMat);
  res.headStageMat.multiplyMatrices(_m2, _m8);
  res.headStageInv.copy(res.headStageMat).invert();
  res.headStagePos.set(0, 0, 0).applyMatrix4(res.headStageMat);
  res.lipStagePos.set(0, LIP_LOCAL_Y, LIP_LOCAL_Z).applyMatrix4(res.headStageMat);

  const shX = RIG.shoulderX * figure.build;
  const shY = RIG.shoulderY - RIG.lumbarY;
  res.shoulderBody[0].set(-shX, shY, 0).applyMatrix4(_m6);
  res.shoulderBody[1].set(shX, shY, 0).applyMatrix4(_m6);
  res.shoulderStage[0].copy(res.shoulderBody[0]).applyMatrix4(_m2);
  res.shoulderStage[1].copy(res.shoulderBody[1]).applyMatrix4(_m2);
  return res;
}

/**
 * Ensures standing `hips.dy` never exceeds the leg-reach ceiling for planted feet,
 * preventing any floating sole or IK residual whenever hips shift horizontally.
 */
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
  if (pose.hips.dy > maxDy) {
    pose.hips.dy = maxDy;
  }
  return maxDy;
}

/**
 * Exact body-local arm solver matching `figures.js:chain().solve()` (zero GC).
 * Writes solved elbow (`outMid`) and wrist (`outEnd`) in body-local space.
 */
function evalArmSolvedBody(
  originBody,
  goalBody,
  torsoQuat,
  side,
  swivelParam,
  roll,
  shape,
  floorBody,
  outMid,
  outEnd = null,
  relaxed = false,
) {
  const l1 = RIG.upperArm;
  const l2 = RIG.forearm;
  const softZone = 0.004 * (l1 + l2);
  const shp = resolveHandShape(shape);

  _e1.set(shp.wristPitch || 0, -side * (shp.wristYaw || 0), 0, 'XYZ');
  _swTmpV.set(shp.grasp[0], shp.grasp[1], shp.grasp[2]).applyEuler(_e1);
  const gx = _swTmpV.x;
  const gy = _swTmpV.y;
  const gz = _swTmpV.z;

  _swOrigV.copy(originBody);
  _swGoalV.copy(goalBody);
  _swWristV.copy(goalBody);
  _ikOrig[0] = originBody.x;
  _ikOrig[1] = originBody.y;
  _ikOrig[2] = originBody.z;

  const swivelRad = -side * (0.28 + (swivelParam || 0));

  const solveOne = (tgt) => {
    _ikTgt[0] = tgt.x;
    _ikTgt[1] = tgt.y;
    _ikTgt[2] = tgt.z;
    solve2BoneSoftIK(_ikOrig, _ikTgt, l1, l2, swivelRad, { limbType: 'arm', torsoQuat, softZone }, _ikOut);
    _swEffV.set(_ikOut.end[0], _ikOut.end[1], _ikOut.end[2]);
    _swMidV.set(_ikOut.mid[0], _ikOut.mid[1], _ikOut.mid[2]);
    if (relaxed || floorBody != null) {
      _swDirV.subVectors(_swEffV, _swOrigV);
      const length = Math.max(1e-5, _swDirV.length());
      _swDirV.divideScalar(length);
      const along = (l1 * l1 - l2 * l2 + length * length) / (2 * length);
      const radius = Math.sqrt(Math.max(0, l1 * l1 - along * along));
      if (relaxed) {
        _swTransQ.copy(torsoQuat).invert();
        _swLocalDirV.copy(_swDirV).applyQuaternion(_swTransQ);
        _swTransQ.setFromUnitVectors(_swRestDir, _swLocalDirV);
        _swPoleV.copy(side > 0 ? _swRestPoleL : _swRestPoleR).applyQuaternion(_swTransQ);
        if (swivelParam) _swPoleV.applyAxisAngle(_swLocalDirV, side * swivelParam);
        _swPoleV.applyQuaternion(torsoQuat).normalize();
        _swMidV.copy(_swOrigV).addScaledVector(_swDirV, along).addScaledVector(_swPoleV, radius);
      } else {
        _swPoleV.set(_ikOut.bendDir[0], _ikOut.bendDir[1], _ikOut.bendDir[2]).normalize();
      }
      if (floorBody != null && radius > 1e-4) {
        _swLowV.set(0, 1, 0).addScaledVector(_swDirV, -_swDirV.y);
        const spanU = _swLowV.length();
        if (spanU > 0.05) {
          _swLowV.divideScalar(spanU);
          const fY = Math.min(floorBody, _swOrigV.y - 0.03);
          _swAcrossV.crossVectors(_swDirV, _swLowV);
          const c = _swPoleV.dot(_swLowV);
          const lim = Math.min(0.94, (fY - _swOrigV.y - along * _swDirV.y) / (radius * spanU));
          const lifted = Math.min(0.94, 0.5 * (c + lim + Math.hypot(c - lim, 0.14)));
          if (lifted > c) {
            const turn = Math.sign(_swAcrossV.x * side) || 1;
            _swPoleV
              .copy(_swLowV)
              .multiplyScalar(lifted)
              .addScaledVector(_swAcrossV, turn * Math.sqrt(Math.max(0, 1 - lifted * lifted)));
            _swMidV.copy(_swOrigV).addScaledVector(_swDirV, along).addScaledVector(_swPoleV, radius);
          }
        }
      }
    }
  };

  for (let pass = 0; pass < 3; pass++) {
    solveOne(_swWristV);
    _swTmpV.subVectors(_swEffV, _swMidV).normalize();
    _swEndQ.setFromUnitVectors(_vFwd, _swTmpV);
    if (roll) {
      _swEndQ.multiply(_swAuxQ.setFromAxisAngle(_vFwd, side * roll));
    }
    _swWristV.copy(_swGoalV).sub(_swTmpV.set(gx, gy, gz).applyQuaternion(_swEndQ));
  }
  solveOne(_swWristV);
  outMid.copy(_swMidV);
  if (outEnd) outEnd.copy(_swEffV);
  return outMid;
}

/**
 * Clamps a stage-space hand target cleanly inside `[minR, maxR]` from shoulder `sh`
 * so IK never approaches the near-full-extension Law-of-Cosines velocity spike or residual > 0.
 */
function clampHandTargetToReach(pos, sh, armReach, maxRatio = 0.88, minRatio = 0.20) {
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

/**
 * Geodesic spherical-shoulder hand blend with Law-of-Cosines sensitivity ease near
 * standing rest extension so arm angular velocity stays smoothly <= 3 deg/f.
 */
function blendHandArc(fromPos, toPos, sh, w, scale, { bow = 0, lift = 0, rootYaw = 0, side = -1, nearExtended = false, maxReach = null } = {}) {
  if (w <= 0) return fromPos.slice();
  if (w >= 1) return toPos.slice();

  const r0x = fromPos[0] - sh.x;
  const r0y = fromPos[1] - sh.y;
  const r0z = fromPos[2] - sh.z;
  const r1x = toPos[0] - sh.x;
  const r1y = toPos[1] - sh.y;
  const r1z = toPos[2] - sh.z;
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
  let ox = dx * rad + side * lx * bow * scale * arc;
  let oy = dy * rad + lift * scale * arc;
  let oz = dz * rad + side * lz * bow * scale * arc;
  if (maxReach != null) {
    // Keep arc strictly inside the larger of rest reach and maxReach so w=0/1 never snap while mid-arc residual === 0
    const cap = Math.max(rad + 1e-6, maxReach);
    const cur = Math.hypot(ox, oy, oz);
    if (cur > cap && cur > 1e-6) {
      const k = cap / cur;
      ox *= k; oy *= k; oz *= k;
    }
  }
  return [sh.x + ox, sh.y + oy, sh.z + oz];
}

/**
 * Builds a right-handed stage quaternion [x, y, z, w] for a hand whose palm (-Y) faces
 * `palmInwardDir` (i.e. +Y_hand = -palmInwardDir = outward normal) and fingers (+Z) align
 * with `fingerHint`.
 */
function buildPalmQuat(outwardNormal, fingerHint) {
  const yx = outwardNormal.x, yy = outwardNormal.y, yz = outwardNormal.z;
  const yLen = Math.hypot(yx, yy, yz) || 1;
  const uyx = yx / yLen, uyy = yy / yLen, uyz = yz / yLen;

  // Project fingerHint orthogonal to +Y_hand
  const dot = fingerHint.x * uyx + fingerHint.y * uyy + fingerHint.z * uyz;
  let zx = fingerHint.x - dot * uyx;
  let zy = fingerHint.y - dot * uyy;
  let zz = fingerHint.z - dot * uyz;
  let zLen = Math.hypot(zx, zy, zz);
  if (zLen < 1e-5) {
    // Fallback perpendicular axis
    if (Math.abs(uyy) < 0.9) { zx = 0; zy = 1; zz = 0; }
    else { zx = 1; zy = 0; zz = 0; }
    const d2 = zx * uyx + zy * uyy + zz * uyz;
    zx -= d2 * uyx; zy -= d2 * uyy; zz -= d2 * uyz;
    zLen = Math.hypot(zx, zy, zz) || 1;
  }
  const uzx = zx / zLen, uzy = zy / zLen, uzz = zz / zLen;

  // +X = +Y x +Z
  const uxx = uyy * uzz - uyz * uzy;
  const uxy = uyz * uzx - uyx * uzz;
  const uxz = uyx * uzy - uyy * uzx;

  _mBasis.set(
    uxx, uyx, uzx, 0,
    uxy, uyy, uzy, 0,
    uxz, uyz, uzz, 0,
    0, 0, 0, 1,
  );
  _q0.setFromRotationMatrix(_mBasis).normalize();
  return [_q0.x, _q0.y, _q0.z, _q0.w];
}

/**
 * Evaluates exact normalized ellipse clearance of a stage point against a partner's
 * upper-torso ellipse `(a_x = 0.206 * build * s, a_z = 0.144 * s)` inflated by `padMeters`.
 * Returns `q = hypot(lx / (a_x + pad), lz / (a_z + pad))` (>= 1 means strictly outside).
 */
function torsoEllipseRatio(ptStage, partnerFig, partnerFK, padMeters = 0) {
  const sP = partnerFig.dims.scale;
  const aX = TORSO_AX * partnerFig.build + padMeters / sP;
  const aZ = TORSO_AZ + padMeters / sP;
  _v5.copy(ptStage).applyMatrix4(partnerFK.thoraxStageInv);
  // Only enforce strict ellipse clearance over the vertical ribcage/waist band [-0.30, 0.42]
  if (_v5.y < -0.34 || _v5.y > 0.44) return 2.5;
  return Math.hypot(_v5.x / aX, _v5.z / aZ);
}

/**
 * 10-step bisection elbow swivel keeping elbow and mid-forearm/upper-arm strictly outside
 * partner's torso ellipse (zero arm-through-ribcage slicing).
 */
function bisectElbowSwivelOutsideTorso(
  fig,
  fk,
  handIdx,
  goalStage,
  nominalSwivel,
  roll,
  shape,
  floorStage,
  partnerFig,
  partnerFK,
  { armPad = 0.048, targetQ = 1.04, maxOutwardDelta = 1.55 } = {},
) {
  const s = fig.dims.scale;
  const side = handIdx ? 1 : -1;
  const originBody = fk.shoulderBody[handIdx];
  _v3.set(goalStage[0], goalStage[1], goalStage[2]).applyMatrix4(fk.mInv);
  const floorBody = floorStage != null ? (floorStage - (fig.pose?.root?.y || 0)) / s : null;
  const pad = armPad * s;

  const relaxed = isRelaxedArm(fig);
  const outSign = relaxed ? 1 : -1;

  const evalMinQ = (swivelVal) => {
    evalArmSolvedBody(originBody, _v3, fk.torsoQuat, side, swivelVal, roll, shape, floorBody, _v4, _v6, relaxed);
    // Transform elbow (`_v4`) and wrist (`_v6`) into stage space
    _v4.applyMatrix4(fk.mLocal);
    _v6.applyMatrix4(fk.mLocal);
    const qElbow = torsoEllipseRatio(_v4, partnerFig, partnerFK, pad);
    // Mid-forearm check
    _v2.lerpVectors(_v4, _v6, 0.45);
    const qFore = torsoEllipseRatio(_v2, partnerFig, partnerFK, pad * 0.82);
    // Mid-upper-arm check
    _v2.lerpVectors(fk.shoulderStage[handIdx], _v4, 0.55);
    const qUpper = torsoEllipseRatio(_v2, partnerFig, partnerFK, pad * 0.82);
    return Math.min(qElbow, qFore, qUpper);
  };

  const q0 = evalMinQ(nominalSwivel);
  if (q0 >= targetQ) {
    return { swivel: nominalSwivel, minQ: q0 };
  }

  // Monotonic single-branch outward search: walk outward from nominalSwivel to find the FIRST
  // crossing where q >= targetQ (preventing wrap-around jumps past the lateral peak), then
  // run exact 10-step bisection on that first bracket!
  const nSteps = 8;
  const maxSweep = Math.min(maxOutwardDelta, 1.25);
  let prevSw = nominalSwivel;
  let prevQ = q0;
  let bestSw = nominalSwivel;
  let bestQ = q0;
  let bracketLo = null;
  let bracketHi = null;

  for (let k = 1; k <= nSteps; k++) {
    const sw = nominalSwivel + outSign * (maxSweep * k) / nSteps;
    const q = evalMinQ(sw);
    if (q > bestQ) {
      bestQ = q;
      bestSw = sw;
    }
    if (q >= targetQ) {
      bracketLo = prevSw;
      bracketHi = sw;
      bestQ = q;
      break;
    }
    prevSw = sw;
    prevQ = q;
  }

  if (bracketLo == null) {
    return { swivel: bestSw, minQ: bestQ };
  }

  // Exact 10-step bisection on the first outward crossing [bracketLo, bracketHi]
  let lo = bracketLo;
  let hi = bracketHi;
  for (let step = 0; step < 10; step++) {
    const mid = 0.5 * (lo + hi);
    const q = evalMinQ(mid);
    if (q >= targetQ) {
      hi = mid;
      bestQ = q;
    } else {
      lo = mid;
    }
  }
  return { swivel: hi, minQ: bestQ };
}

/**
 * Signed distance from a stage point to a figure's skull ellipsoid (in metres, > 0 outside).
 */
function skullSignedDistance(ptStage, fig, fk) {
  const s = fig.dims.scale;
  _v5.copy(ptStage).applyMatrix4(fk.headStageInv);
  const q = Math.hypot(_v5.x / SKULL_RX, _v5.y / SKULL_RY, _v5.z / SKULL_RZ);
  if (q < 1e-8) return -Math.min(SKULL_RX, SKULL_RY, SKULL_RZ) * s;
  const dBody = Math.hypot(_v5.x, _v5.y, _v5.z) * (1 - 1 / q);
  return dBody * s;
}

/**
 * Projects a stage point strictly outside a figure's skull ellipsoid by at least `clearanceM`.
 */
function ensureOutsideSkull(ptArr, fig, fk, clearanceM) {
  const s = fig.dims.scale;
  _v5.set(ptArr[0], ptArr[1], ptArr[2]).applyMatrix4(fk.headStageInv);
  const rx = SKULL_RX + clearanceM / s;
  const ry = SKULL_RY + clearanceM / s;
  const rz = SKULL_RZ + clearanceM / s;
  const q = Math.hypot(_v5.x / rx, _v5.y / ry, _v5.z / rz);
  if (q >= 1) return ptArr;
  const inv = q > 1e-6 ? 1 / q : 1;
  _v5.multiplyScalar(inv).applyMatrix4(fk.headStageMat);
  return [_v5.x, _v5.y, _v5.z];
}

// ── 1. Eight Solo Emotional Gestures ─────────────────────────────────────────

const SOLO_DEFAULT_DURATION = Object.freeze({
  surprise: 2.2,
  anger: 2.6,
  explain: 3.2,
  laugh: 2.8,
  grief_sigh: 3.4,
  shrug: 2.4,
  beckon: 2.4,
  dismiss: 2.4,
});

const SOLO_PROBE_U = Object.freeze({
  surprise: Object.freeze([0.14, 0.17, 0.22, 0.25, 0.36, 0.48, 0.66, 0.84]),
  anger: Object.freeze([0.14, 0.24, 0.38, 0.48, 0.64, 0.78]),
  explain: Object.freeze([0.14, 0.24, 0.38, 0.50, 0.66, 0.78]),
  laugh: Object.freeze([0.14, 0.24, 0.40, 0.52, 0.68, 0.82]),
  grief_sigh: Object.freeze([0.14, 0.24, 0.42, 0.56, 0.66, 0.80]),
  shrug: Object.freeze([0.14, 0.26, 0.44, 0.56, 0.72]),
  beckon: Object.freeze([0.14, 0.26, 0.44, 0.56, 0.72]),
  dismiss: Object.freeze([0.14, 0.22, 0.30, 0.45, 0.62, 0.76]),
});

function headSolidsOf(figure) {
  let cached = _headSolidsCache.get(figure);
  if (cached) return cached;
  const solids = [];
  if (figure?.head) {
    figure.head.traverse((o) => {
      if (o.isMesh && o.visible && o.geometry?.attributes?.position) {
        solids.push(createSolid(o, { space: 10, tag: o.name || 'head' }));
      }
    });
  }
  _headSolidsCache.set(figure, solids);
  return solids;
}

function handHeadDepth(figure, hand) {
  const solids = headSolidsOf(figure);
  if (!solids.length) return -1;
  figure.root.updateMatrixWorld(true);
  for (let i = 0; i < solids.length; i++) {
    solids[i].load();
    solids[i].refit();
  }
  const n = handSpheresOf(figure, hand, null, _handSpots, 0, figure.dims.scale, 0.004);
  let worst = -1;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const x = _handSpots[o], y = _handSpots[o + 1], z = _handSpots[o + 2], r = _handSpots[o + 3];
    for (let si = 0; si < solids.length; si++) {
      const s = solids[si];
      const b = s.box;
      if (x + r < b[0] || x - r > b[3] || y + r < b[1] || y - r > b[4] || z + r < b[2] || z - r > b[5]) continue;
      const d = depthAtXYZ(s, x, y, z);
      if (d > 0 && d + r > worst) worst = d + r;
      else if (d <= 0) {
        // Approximate exterior clearance via 6-axis sphere probe when within r of bbox
        const dx = Math.max(b[0] - x, 0, x - b[3]);
        const dy = Math.max(b[1] - y, 0, y - b[4]);
        const dz = Math.max(b[2] - z, 0, z - b[5]);
        if (dx * dx + dy * dy + dz * dz < r * r) {
          for (let k = 0; k < 6; k++) {
            const px = x + (k === 0 ? r : k === 1 ? -r : 0);
            const py = y + (k === 2 ? r : k === 3 ? -r : 0);
            const pz = z + (k === 4 ? r : k === 5 ? -r : 0);
            const dp = depthAtXYZ(s, px, py, pz);
            if (dp > worst) worst = dp;
          }
        }
      }
    }
  }
  return worst;
}

function evalArmPosturePenalty(figure, hand) {
  readArmPosture(figure, hand, _postureTmp);
  let pen = 0;
  if (_postureTmp.inside > -0.002) pen += (_postureTmp.inside + 0.002) * 500;
  if (_postureTmp.drawnIn > 0.41 && _postureTmp.goesOut > 0.21) {
    pen += ((_postureTmp.drawnIn - 0.41) + (_postureTmp.goesOut - 0.21)) * 220;
  }
  if (_postureTmp.abduction > 45) pen += (_postureTmp.abduction - 45) * 4;
  if (_postureTmp.flexion > 73) pen += (_postureTmp.flexion - 73) * 4;
  if (_postureTmp.extension > 50) pen += (_postureTmp.extension - 50) * 4;
  if (_postureTmp.level > -0.058 && _postureTmp.raised < 0.03) {
    pen += (_postureTmp.level + 0.058) * 180;
  }
  if (_postureTmp.behind > 0.22) pen += (_postureTmp.behind - 0.22) * 180;
  const res = figure.state.hands[hand]?.residual || 0;
  if (res > 0.0005) pen += (res - 0.0005) * 600;
  return pen;
}

function evalSoloGestureCore(figure, basePose, kind, uc, opts, clearPlan) {
  const out = clonePose(basePose);
  const d = figure.dims;
  const s = d.scale;
  const r = basePose.root;
  const intensity = clamp(opts.intensity ?? 1, 0, 1.25);
  const dur = Math.max(1.0, opts.duration ?? SOLO_DEFAULT_DURATION[kind]);
  const dom = resolveDominantHand(figure, opts);
  const nonDom = 1 - dom;
  const domSide = dom ? 1 : -1;
  const nonSide = -domSide;
  const asym = resolveAsymmetry(figure, opts);
  const isSeated = basePose.hips.dy < d.hipStand * 0.82;
  const deskY = opts.deskY != null && Number.isFinite(opts.deskY) ? opts.deskY : null;
  const nearExt = !isSeated;

  const baseFloor = (idx) => {
    if (deskY != null) return deskY + 0.032 * s;
    return basePose.hands[idx].floor ?? null;
  };

  // Helper to apply non-dominant lagged phase cleanly while preserving u=0 and u=1 identity
  const nonDomPhase = (rawU) => {
    const lag = asym.lagPhase;
    if (rawU <= lag || rawU >= 1) return 0;
    return clamp((rawU - lag) / (1 - lag), 0, 1);
  };

  let dSpinePitch = 0;
  let dSpineYaw = 0;
  let dSpineRoll = 0;
  let dHeadPitch = 0;
  let dHeadYaw = 0;
  let dHeadRoll = 0;
  let dCervPitch = 0;
  let dCervYaw = 0;
  let dCervRoll = 0;
  let dChestLift = 0;
  let dHipDx = 0;
  let dHipDz = 0;
  let shElev = [0, 0];
  let contactsMeta = { active: true, kind, allow: [] };

  // Target hand specifications (populated per gesture)
  const handGoal = [null, null];

  if (kind === 'surprise') {
    // Orienting gesture: distal-first lead (head 0ms -> cervical 40ms -> thorax 90ms -> hands 120ms)
    const wHead = phasedWindow(uc, 0, dur, 0.24, 0.34) * intensity;
    const wNeck = phasedWindow(uc, 40, dur, 0.24, 0.34) * intensity;
    const wThorax = phasedWindow(uc, 90, dur, 0.26, 0.34) * intensity;
    const wHandDom = phasedWindow(uc, 120, dur, 0.28, 0.34) * intensity;
    const wHandNon = phasedWindow(nonDomPhase(uc), 120, dur, 0.26, 0.32) * intensity * asym.ampScale;

    const stimYaw = opts.targetYaw != null ? clamp(opts.targetYaw, -0.35, 0.35) : (hash01(asym.seed, 19) - 0.5) * 0.18;
    dHipDz = -0.032 * Math.max(0.95, s) * wThorax;
    dHipDx = -domSide * 0.010 * s * wThorax;
    dChestLift = 0.024 * Math.max(0.95, s) * wThorax;
    dSpinePitch = -0.075 * wThorax;
    dSpineYaw = stimYaw * 0.25 * wThorax;
    dSpineRoll = -domSide * 0.025 * wThorax;
    dCervPitch = -0.045 * wNeck;
    dCervYaw = stimYaw * 0.25 * wNeck;
    dHeadPitch = -0.135 * wHead;
    dHeadYaw = stimYaw * 0.50 * wHead;
    dHeadRoll = domSide * 0.04 * wHead;
    shElev[dom] = 0.020 * s * wThorax;
    shElev[nonDom] = 0.015 * s * wThorax;

    handGoal[dom] = {
      w: wHandDom,
      pos: rootPoint(
        r,
        domSide * 0.215 * figure.build * s,
        basePose.hips.dy + 0.355 * s,
        (basePose.hips.dz || 0) + 0.265 * s,
      ),
      swivel: -0.52,
      roll: -1.45,
      shape: GESTURE_HAND_SHAPES.palm_open,
      bow: 0.035,
      lift: 0.02,
    };
    handGoal[nonDom] = {
      w: wHandNon,
      pos: rootPoint(
        r,
        nonSide * (0.205 * figure.build * s) + asym.offsetX * s,
        basePose.hips.dy + 0.305 * s + asym.offsetY * s,
        (basePose.hips.dz || 0) + 0.235 * s,
      ),
      swivel: -0.56,
      roll: -1.35,
      shape: GESTURE_HAND_SHAPES.palm_open,
      bow: 0.028,
      lift: 0.015,
    };
  } else if (kind === 'anger') {
    // Effort gesture: proximal-first lead (pelvis 0ms -> thorax 40ms -> shoulder 70ms -> hand 100ms)
    const wPelvis = phasedWindow(uc, 0, dur, 0.26, 0.30) * intensity;
    const wThorax = phasedWindow(uc, 40, dur, 0.26, 0.30) * intensity;
    const wShoulder = phasedWindow(uc, 70, dur, 0.26, 0.30) * intensity;
    const wHandDom = phasedWindow(uc, 100, dur, 0.26, 0.30) * intensity;
    const wHandNon = phasedWindow(nonDomPhase(uc), 100, dur, 0.24, 0.28) * intensity * asym.ampScale;

    dHipDz = (isSeated ? 0.016 : 0.026) * s * wPelvis;
    dHipDx = domSide * 0.012 * s * wPelvis;
    dSpinePitch = 0.165 * wThorax;
    dSpineYaw = -domSide * 0.08 * wThorax;
    dSpineRoll = domSide * 0.03 * wThorax;
    dChestLift = -0.008 * s * wShoulder;
    // Chin thrust & focused forward gaze counter-pitching trunk lean
    dHeadPitch = -0.065 * wThorax;
    dHeadYaw = domSide * 0.06 * wThorax;
    dHeadRoll = -domSide * 0.035 * wThorax;
    shElev[dom] = -0.014 * s * wShoulder;
    shElev[nonDom] = -0.011 * s * wShoulder;

    // Emphatic downward chop curve inside the active strike window (smooth C2)
    const strikeLift = smoothTrap(uc, 0.10, 0.34, 0.42, 0.56);
    const strikeDrop = smoothTrap(uc, 0.40, 0.58, 0.72, 0.90);
    const chopY = basePose.hips.dy + (0.24 + 0.11 * strikeLift - 0.08 * strikeDrop) * s;
    const chopZ = (basePose.hips.dz || 0) + (0.28 + 0.07 * strikeDrop) * s;
    const isPoint = opts.variant === 'point';

    handGoal[dom] = {
      w: wHandDom,
      pos: rootPoint(r, domSide * 0.195 * figure.build * s, chopY, chopZ),
      swivel: -0.54,
      roll: isPoint ? -0.95 : -1.48,
      shape: isPoint ? GESTURE_HAND_SHAPES.point : GESTURE_HAND_SHAPES.fist,
      bow: 0.026,
      lift: 0.018,
    };
    handGoal[nonDom] = {
      w: wHandNon,
      pos: rootPoint(
        r,
        nonSide * (0.215 * figure.build * s) + asym.offsetX * s,
        basePose.hips.dy + (isSeated ? 0.12 : 0.06) * s + asym.offsetY * s,
        (basePose.hips.dz || 0) + 0.19 * s,
      ),
      swivel: -0.64,
      roll: -1.42,
      shape: GESTURE_HAND_SHAPES.fist,
      bow: 0.018,
      lift: 0.010,
    };
  } else if (kind === 'explain') {
    // McNeill multi-beat co-speech rhetoric: proximal-first lead (pelvis 0 -> thorax 40 -> shoulder 70 -> hand 100 ms)
    const wPelvis = phasedWindow(uc, 0, dur, 0.24, 0.26) * intensity;
    const wThorax = phasedWindow(uc, 40, dur, 0.24, 0.26) * intensity;
    const wShoulder = phasedWindow(uc, 70, dur, 0.24, 0.26) * intensity;
    const wHandDom = phasedWindow(uc, 100, dur, 0.25, 0.26) * intensity;
    const wHandNon = phasedWindow(nonDomPhase(uc), 100, dur, 0.24, 0.26) * intensity * asym.ampScale;

    // Two conversational beats during stroke/hold phase [0.24, 0.76]
    const strokeEnv = smoothTrap(uc, 0.20, 0.30, 0.72, 0.84) * intensity;
    const beat1 = Math.sin(tau * 1.5 * clamp((uc - 0.20) / 0.64, 0, 1)) * strokeEnv;
    const beat2 = Math.sin(tau * 1.5 * clamp((nonDomPhase(uc) - 0.16) / 0.68, 0, 1) + 0.6) * strokeEnv * asym.ampScale;

    dHipDx = 0.008 * s * Math.sin(pi * uc) * wPelvis * domSide;
    dSpinePitch = (0.055 + 0.018 * Math.max(0, beat1)) * wThorax;
    dSpineYaw = (0.07 * domSide * Math.sin(tau * 0.75 * uc)) * wThorax;
    dSpineRoll = 0.018 * beat1 * domSide;
    dChestLift = 0.006 * s * wShoulder;
    // Conversational nod & gaze sweep
    dHeadPitch = (0.035 * Math.sin(tau * 1.8 * uc) - 0.015) * wThorax;
    dHeadYaw = 0.11 * Math.sin(tau * 0.85 * uc + 0.35) * wThorax;
    dHeadRoll = -0.04 * Math.sin(tau * 0.85 * uc) * wThorax;

    handGoal[dom] = {
      w: wHandDom,
      wRoll: wHandDom,
      pos: rootPoint(
        r,
        domSide * (0.21 + 0.045 * beat1) * figure.build * s,
        basePose.hips.dy + (0.245 + 0.028 * beat1) * s,
        (basePose.hips.dz || 0) + (0.315 + 0.025 * Math.abs(beat1)) * s,
      ),
      swivel: -0.58,
      roll: -2.68, // True anatomical supination (-2.35..-3.05)
      shape: GESTURE_HAND_SHAPES.palm_supine,
      bow: 0.030,
      lift: 0.022,
    };
    handGoal[nonDom] = {
      w: wHandNon,
      wRoll: phasedWindow(nonDomPhase(uc), 100, dur, 0.24, 0.26) * intensity,
      pos: rootPoint(
        r,
        nonSide * (0.195 + 0.032 * beat2) * figure.build * s + asym.offsetX * s,
        basePose.hips.dy + (0.205 + 0.022 * beat2) * s + asym.offsetY * s,
        (basePose.hips.dz || 0) + (0.275 + 0.018 * Math.abs(beat2)) * s,
      ),
      swivel: -0.60,
      roll: -2.56,
      shape: GESTURE_HAND_SHAPES.palm_supine,
      bow: 0.024,
      lift: 0.018,
    };
  } else if (kind === 'laugh') {
    const env = smoothTrap(uc, 0.0, 0.22, 0.76, 1.0) * intensity;
    const holdEnv = smoothTrap(uc, 0.14, 0.24, 0.74, 0.88) * intensity;
    // Rhythmic 5.0 Hz chuckle bursts (>= 3 sign reversals during hold)
    const chuckleHz = 5.0;
    const burst = Math.sin(tau * chuckleHz * (uc * dur)) * holdEnv;
    const backTilt = smoothTrap(uc, 0.06, 0.24, 0.46, 0.66) * intensity;
    const slightBow = smoothTrap(uc, 0.56, 0.72, 0.82, 0.96) * intensity;

    dHipDz = -0.012 * s * backTilt;
    dSpinePitch = (-0.055 * backTilt + 0.055 * slightBow) + 0.024 * burst;
    dSpineRoll = 0.022 * domSide * Math.sin(pi * uc) * env;
    dChestLift = (0.010 * env + 0.008 * burst) * s;
    dHeadPitch = (-0.155 * backTilt + 0.095 * slightBow) + 0.025 * burst;
    dHeadYaw = 0.06 * domSide * env;
    dHeadRoll = -0.065 * domSide * backTilt + 0.03 * domSide * slightBow;
    shElev[dom] = (0.008 * env + 0.004 * burst) * s;
    shElev[nonDom] = (0.006 * env + 0.003 * burst) * s;

    const wHandDom = smoothTrap(uc, 0.0, 0.28, 0.74, 1.0) * intensity;
    const wHandNon = smoothTrap(nonDomPhase(uc), 0.0, 0.28, 0.74, 1.0) * intensity * asym.ampScale;

    handGoal[dom] = {
      w: wHandDom,
      pos: rootPoint(
        r,
        domSide * 0.135 * figure.build * s,
        basePose.hips.dy + (0.285 + 0.004 * burst) * s,
        (basePose.hips.dz || 0) + 0.235 * s,
      ),
      swivel: -0.56,
      roll: -1.65,
      shape: GESTURE_HAND_SHAPES.palm_open,
      bow: 0.035,
      lift: 0.016,
    };
    handGoal[nonDom] = {
      w: wHandNon,
      pos: rootPoint(
        r,
        nonSide * 0.185 * figure.build * s + asym.offsetX * s,
        basePose.hips.dy + (isSeated ? 0.13 : 0.10) * s + asym.offsetY * s,
        (basePose.hips.dz || 0) + 0.21 * s,
      ),
      swivel: -0.62,
      roll: -1.40,
      shape: HAND_PRESETS.relaxed,
      bow: 0.022,
      lift: 0.012,
    };
  } else if (kind === 'grief_sigh') {
    // Stage 1: deep inhale peaking around u ~ 0.24 (u_inhale < u_slump)
    // Stage 2: weary slumped thoracic flexion + bowed head peaking around u ~ 0.62
    const wInhale = smoothTrap(uc, 0.0, 0.20, 0.26, 0.48) * intensity;
    const wSlump = smoothTrap(uc, 0.26, 0.54, 0.70, 1.0) * intensity;

    dChestLift = (0.024 * wInhale - 0.009 * wSlump) * s;
    dSpinePitch = -0.045 * wInhale + 0.175 * wSlump;
    dSpineRoll = -domSide * 0.028 * wSlump;
    dHeadPitch = -0.055 * wInhale + 0.220 * wSlump;
    dHeadRoll = domSide * 0.055 * wSlump;
    shElev[dom] = (0.014 * wInhale - 0.015 * wSlump) * s;
    shElev[nonDom] = (0.012 * wInhale - 0.013 * wSlump) * s;

    if (opts.variant === 'brow') {
      // Hand rises smoothly to meet the bowing brow during the exhale/slump (strictly >= 2 mm outside skull)
      const wBrow = smoothTrap(uc, 0.04, 0.50, 0.62, 1.0) * intensity;
      handGoal[dom] = {
        w: wBrow,
        isBrowTarget: true,
        swivel: -0.72,
        roll: -1.65,
        shape: GESTURE_HAND_SHAPES.brow_touch,
        bow: 0.075,
        lift: -0.025,
      };
    } else {
      // Subtle heavy drop of arms during slump
      const wDrop = wSlump * 0.65;
      handGoal[dom] = {
        w: wDrop,
        pos: rootPoint(
          r,
          domSide * 0.195 * figure.build * s,
          basePose.hips.dy + (isSeated ? 0.075 : -0.255) * s,
          (basePose.hips.dz || 0) + (isSeated ? 0.29 : 0.095) * s,
        ),
        swivel: basePose.hands[dom].swivel ?? -0.68,
        roll: basePose.hands[dom].roll ?? -1.32,
        shape: HAND_PRESETS.relaxed,
        bow: 0.01,
        lift: 0.0,
      };
    }
  } else if (kind === 'shrug') {
    const env = smoothTrap(uc, 0.0, 0.28, 0.68, 1.0) * intensity;
    const wHandDom = smoothTrap(uc, 0.0, 0.30, 0.68, 1.0) * intensity;
    const wHandNon = smoothTrap(nonDomPhase(uc), 0.0, 0.28, 0.68, 1.0) * intensity * asym.ampScale;

    dChestLift = 0.024 * Math.max(0.95, s) * env;
    dSpinePitch = -0.025 * env;
    dSpineRoll = domSide * 0.032 * env;
    dHeadRoll = -domSide * 0.145 * env;
    dHeadYaw = domSide * 0.085 * env;
    dHeadPitch = -0.045 * env;
    // Asymmetric shoulder elevation
    shElev[dom] = 0.028 * s * env;
    shElev[nonDom] = 0.020 * s * env * (0.78 + 0.12 * hash01(asym.seed, 29));

    handGoal[dom] = {
      w: wHandDom,
      wRoll: wHandDom,
      pos: rootPoint(
        r,
        domSide * 0.305 * figure.build * s,
        basePose.hips.dy + (isSeated ? 0.19 : 0.13) * s,
        (basePose.hips.dz || 0) + 0.22 * s,
      ),
      swivel: -0.68,
      roll: -2.72, // True anatomical supination (< -2.4)
      shape: GESTURE_HAND_SHAPES.palm_supine,
      bow: 0.032,
      lift: 0.018,
    };
    handGoal[nonDom] = {
      w: wHandNon,
      wRoll: smoothTrap(nonDomPhase(uc), 0.0, 0.28, 0.68, 1.0) * intensity,
      pos: rootPoint(
        r,
        nonSide * 0.275 * figure.build * s + asym.offsetX * s,
        basePose.hips.dy + (isSeated ? 0.165 : 0.105) * s + asym.offsetY * s,
        (basePose.hips.dz || 0) + 0.20 * s,
      ),
      swivel: -0.66,
      roll: -2.58, // True anatomical supination (< -2.4)
      shape: GESTURE_HAND_SHAPES.palm_supine,
      bow: 0.024,
      lift: 0.014,
    };
  } else if (kind === 'beckon') {
    // Orienting gesture: distal-first lead (head 0ms -> cervical 40ms -> thorax 90ms -> hands 120ms)
    const wHead = phasedWindow(uc, 0, dur, 0.24, 0.30) * intensity;
    const wNeck = phasedWindow(uc, 40, dur, 0.24, 0.30) * intensity;
    const wThorax = phasedWindow(uc, 90, dur, 0.24, 0.30) * intensity;
    const wHandDom = phasedWindow(uc, 120, dur, 0.28, 0.30) * intensity;

    const targetYaw = opts.targetYaw != null ? clamp(opts.targetYaw, -0.45, 0.45) : domSide * 0.12;
    const curlWave = smoothTrap(uc, 0.24, 0.34, 0.70, 0.82) *
      (0.5 - 0.5 * Math.cos(tau * 2.0 * clamp((uc - 0.24) / 0.58, 0, 1)));

    dSpinePitch = 0.045 * wThorax;
    dSpineYaw = targetYaw * 0.28 * wThorax;
    dCervYaw = targetYaw * 0.24 * wNeck;
    dHeadYaw = targetYaw * 0.48 * wHead;
    dHeadPitch = (-0.045 + 0.035 * curlWave) * wHead;
    dHeadRoll = -domSide * 0.05 * wHead;

    handGoal[dom] = {
      w: wHandDom,
      pos: rootPoint(
        r,
        domSide * 0.195 * figure.build * s,
        basePose.hips.dy + (0.295 + 0.015 * curlWave) * s,
        (basePose.hips.dz || 0) + (0.355 - 0.045 * curlWave) * s,
      ),
      swivel: -0.56,
      roll: -2.62, // Supinated palm inviting inward
      shape: blendHandShape(GESTURE_HAND_SHAPES.beckon_open, GESTURE_HAND_SHAPES.beckon_curl, curlWave),
      bow: 0.032,
      lift: 0.020,
    };
  } else if (kind === 'dismiss') {
    const wHead = phasedWindow(uc, 0, dur, 0.24, 0.30) * intensity;
    const wThorax = phasedWindow(uc, 50, dur, 0.26, 0.30) * intensity;
    const wHandDom = phasedWindow(uc, 90, dur, 0.28, 0.30) * intensity;

    // Sweep outward from near midline across to lateral dismiss point
    const sweep = glide(0.24, 0.72, uc);
    const waveX = domSide * lerp(0.11, 0.365, sweep) * figure.build * s;
    const waveY = basePose.hips.dy + lerp(0.275, 0.215, sweep) * s + 0.022 * s * Math.sin(pi * sweep);
    const waveZ = (basePose.hips.dz || 0) + lerp(0.29, 0.25, sweep) * s;

    dSpineYaw = -domSide * 0.075 * wThorax;
    dSpineRoll = -domSide * 0.025 * wThorax;
    dHeadYaw = -domSide * 0.16 * wHead;
    dHeadPitch = -0.055 * wHead;
    dHeadRoll = domSide * 0.05 * wHead;
    shElev[nonDom] = -0.008 * s * wThorax;

    handGoal[dom] = {
      w: wHandDom,
      pos: rootPoint(r, waveX, waveY, waveZ),
      swivel: -0.54,
      roll: -0.35, // Backhand/palm angled outward & down
      shape: GESTURE_HAND_SHAPES.dismiss_flat,
      bow: 0.024,
      lift: 0.016,
    };
  }

  // Apply pelvis, chest, spine, head updates
  out.hips.dx = (basePose.hips.dx || 0) + dHipDx;
  out.hips.dz = (basePose.hips.dz || 0) + dHipDz;
  clampHipHeightForFeet(figure, out);

  out.chestLift = (basePose.chestLift || 0) + dChestLift;
  out.spine.pitch = (basePose.spine.pitch || 0) + dSpinePitch;
  out.spine.yaw = (basePose.spine.yaw || 0) + dSpineYaw;
  out.spine.roll = (basePose.spine.roll || 0) + dSpineRoll;
  out.head.pitch = (basePose.head.pitch || 0) + dHeadPitch;
  out.head.yaw = (basePose.head.yaw || 0) + dHeadYaw;
  out.head.roll = (basePose.head.roll || 0) + dHeadRoll;

  out.spineDistribution = buildSpineDist(out.spine, basePose, {
    cervicalAdd: { pitch: dCervPitch, yaw: dCervYaw, roll: dCervRoll },
  });
  out.shoulders = [
    { elev: (basePose.shoulders?.[0]?.elev || 0) + shElev[0] },
    { elev: (basePose.shoulders?.[1]?.elev || 0) + shElev[1] },
  ];

  // Evaluate exact FK before and after torso/head updates so resting standing hands track shoulder displacement
  const fkBase = evalPoseFK(figure, basePose);
  const fk = evalPoseFK(figure, out);
  const yaw = r.yaw || 0;
  const cs = Math.cos(yaw);
  const sn = Math.sin(yaw);
  const wRestBody = smoothTrap(uc, 0.0, 0.22, 0.78, 1.0) * intensity;

  for (let i = 0; i < 2; i++) {
    const g = handGoal[i];
    const fromH = basePose.hands[i];
    const side = i ? 1 : -1;
    const sh = fk.shoulderStage[i];
    const sh0 = fkBase.shoulderStage[i];
    const effFloor = baseFloor(i);

    // Standing ungrounded hands carry naturally with their moving shoulder (zero recoil stretch residual!)
    const trackShoulder = !isSeated && deskY == null && !fromH.grip;
    const fromPos = trackShoulder
      ? [
          fromH.pos[0] + (sh.x - sh0.x),
          fromH.pos[1] + (sh.y - sh0.y),
          fromH.pos[2] + (sh.z - sh0.z),
        ]
      : fromH.pos;

    if (!g) {
      const restAdj = clearPlan?.rest?.[i];
      if (trackShoulder) {
        const pos = fromPos.slice();
        let sw = fromH.swivel;
        if (restAdj && wRestBody > 1e-9) {
          const outM = side * restAdj.out * wRestBody;
          const fwdM = restAdj.fwd * wRestBody;
          pos[0] += outM * cs + fwdM * sn;
          pos[2] += -outM * sn + fwdM * cs;
          if (restAdj.swivelDelta) sw = (sw ?? (figure.standingSwivel ?? -0.72)) + restAdj.swivelDelta * wRestBody;
        }
        out.hands[i] = { ...fromH, pos, swivel: sw, floor: effFloor };
      }
      continue;
    }

    const adj = clearPlan?.hands?.[i] || null;
    const wLag = adj && (adj.lagOut || adj.lagSw)
      ? smoothTrap(uc, 0.06, 0.16, 0.84, 0.94) * (1 - g.w)
      : 0;

    if (g.w <= 1e-9) {
      if (trackShoulder) {
        const pos = fromPos.slice();
        let sw = fromH.swivel;
        if (wLag > 1e-9) {
          const outM = side * (adj.lagOut || 0) * wLag;
          pos[0] += outM * cs;
          pos[2] += -outM * sn;
          if (adj.lagSw) sw = (sw ?? (figure.standingSwivel ?? -0.72)) + adj.lagSw * wLag;
        }
        out.hands[i] = { ...fromH, pos, swivel: sw, floor: effFloor };
      }
      continue;
    }

    let tgtPos;
    let handQuat = null;
    let handHold = 0;

    if (g.isBrowTarget) {
      const bOut = adj?.browOut || 0;
      const bDrop = adj?.browDrop || 0;
      const bFwd = adj?.browFwd || 0;
      // Lateral temple/brow point strictly outside skull & hair ellipsoid
      const browLocal = _v0.set(side * (0.106 + bOut), 0.022 - bDrop, 0.088 + bFwd);
      const browStage = browLocal.clone().applyMatrix4(fk.headStageMat);
      tgtPos = ensureOutsideSkull([browStage.x, browStage.y, browStage.z], figure, fk, (0.016 + bOut * 0.5) * s);
      // Outward normal from skull center to temple point; tilt finger hint slightly outward when clearing hair
      _v1.set(tgtPos[0] - fk.headStagePos.x, tgtPos[1] - fk.headStagePos.y, tgtPos[2] - fk.headStagePos.z).normalize();
      _v2.set(0, 1, 0).applyMatrix4(_mBasis.extractRotation(fk.headStageMat)).normalize();
      if (adj?.browTilt) _v2.addScaledVector(_v1, adj.browTilt).normalize();
      handQuat = buildPalmQuat(_v1, _v2);
      handHold = g.w * 0.55;

      // Record exact skull clearance metadata
      const clr = skullSignedDistance(_v3.set(tgtPos[0], tgtPos[1], tgtPos[2]), figure, fk);
      contactsMeta = {
        active: true,
        kind: 'grief_sigh_brow',
        skullClearance: clr,
        allow: [[figure.name, figure.name, i ? 'handL' : 'handR', 'head']],
      };
    } else {
      tgtPos = g.pos;
    }

    if (adj && !g.isBrowTarget && (adj.out || adj.up || adj.fwd)) {
      const lx = side * adj.out;
      tgtPos = [
        tgtPos[0] + lx * cs + adj.fwd * sn,
        tgtPos[1] + adj.up,
        tgtPos[2] - lx * sn + adj.fwd * cs,
      ];
    }

    // Keep hand strictly above desk surface when seated at a desk
    if (deskY != null && tgtPos[1] < deskY + 0.006 * s) {
      tgtPos = [tgtPos[0], deskY + 0.006 * s, tgtPos[2]];
    }

    const lagFromPos = wLag > 1e-9
      ? [fromPos[0] + side * (adj.lagOut || 0) * wLag * cs, fromPos[1], fromPos[2] - side * (adj.lagOut || 0) * wLag * sn]
      : fromPos;
    tgtPos = clampHandTargetToReach(tgtPos, sh, d.armReach, 0.88, 0.20);
    let blended = blendHandArc(lagFromPos, tgtPos, sh, g.w, s, {
      bow: adj?.bow ?? g.bow ?? 0.025,
      lift: g.lift || 0.015,
      rootYaw: yaw,
      side,
      nearExtended: nearExt,
    });
    if (g.isBrowTarget) {
      blended = ensureOutsideSkull(blended, figure, fk, (0.014 + (adj?.browOut || 0) * 0.5) * s);
    }
    if (deskY != null && blended[1] < deskY + 0.002 * s) {
      blended[1] = deskY + 0.002 * s;
    }

    const wRoll = g.wRoll != null ? clamp(g.wRoll, 0, 1) : g.w;
    const goalSwivel = adj?.swivel != null ? adj.swivel : g.swivel;
    const baseSw = (fromH.swivel ?? (isSeated ? -0.58 : (figure.standingSwivel ?? -0.72))) + (adj?.lagSw || 0) * wLag;
    out.hands[i] = {
      ...fromH,
      pos: blended,
      quat: handQuat || fromH.quat,
      hold: handQuat ? handHold : (fromH.hold || 0),
      floor: effFloor,
      swivel: lerp(baseSw, goalSwivel, g.w),
      roll: lerp(fromH.roll ?? (isSeated ? 0 : -1.32), g.roll, wRoll),
      shape: blendHandShape(fromH.shape, g.shape, g.w),
    };
  }

  out.contacts = contactsMeta;
  return out;
}

/**
 * Plans one constant arm swivel (and minimal outward/forward clearance offset if needed) per solo
 * gesture act against the figure's measured dressed body outline (`bodyOutlineOf` / `armDepth`)
 * and `ARM_POSTURE_LIMITS`. Cached per figure and immutable act parameters so repeated frames
 * stay O(1), deterministic, and bit-identical across forward/reverse/shuffled seeks.
 * Standard-arm figures that already pass cleanly return `null` (bit-identical to baseline).
 */
function planSoloClearance(figure, basePose, kind, opts) {
  const relaxed = isRelaxedArm(figure);
  if (!relaxed && !figure.garments) return null;

  const dom = resolveDominantHand(figure, opts);
  const intensity = clamp(opts.intensity ?? 1, 0, 1.25);
  const isSeated = basePose.hips.dy < figure.dims.hipStand * 0.82;
  const deskY = opts.deskY != null && Number.isFinite(opts.deskY) ? opts.deskY : null;
  const variant = opts.variant || '';
  const seed = opts.seed ?? figure?.name ?? 'gesture';
  const targetYaw = opts.targetYaw != null ? Number(opts.targetYaw).toFixed(3) : '';
  const key = [
    kind, variant, dom, intensity.toFixed(3), isSeated ? 1 : 0,
    deskY != null ? deskY.toFixed(3) : '', basePose.hips.dy.toFixed(4),
    (basePose.root.yaw || 0).toFixed(3), (figure.standingSwivel ?? -0.72).toFixed(3),
    figure.garments ? 1 : 0, figure.build.toFixed(3), figure.dims.height.toFixed(4),
    seed, targetYaw,
  ].join('|');

  let cache = _soloClearCache.get(figure);
  if (!cache) {
    cache = new Map();
    _soloClearCache.set(figure, cache);
  }
  if (cache.has(key)) return cache.get(key);

  const s = figure.dims.scale;
  const outline = bodyOutlineOf(figure);
  const uSamples = SOLO_PROBE_U[kind] || [0.25, 0.45, 0.65];
  const savedPose = figure.pose;
  const isBrow = kind === 'grief_sigh' && variant === 'brow';
  const hasGoal = [
    kind === 'beckon' || kind === 'dismiss' || kind === 'grief_sigh' ? dom === 0 : true,
    kind === 'beckon' || kind === 'dismiss' || kind === 'grief_sigh' ? dom === 1 : true,
  ];

  let result = null;

  const checkHand = relaxed || figure.upperBody === 'articulated';
  const probePose = (u, plan) => {
    const p = evalSoloGestureCore(figure, basePose, kind, u, opts, plan);
    if (!checkHand) {
      p.hands[0].shape = HAND_PRESETS.relaxed;
      p.hands[1].shape = HAND_PRESETS.relaxed;
    }
    return p;
  };

  restClothes(figure, () => {
    // Evaluate raw baseline across all sample phases first (preserves clean standard-arm figures bit-exact).
    const measurePlan = (plan, handsToCheck) => {
      const worstBody = [-Infinity, -Infinity];
      const worstHead = [-Infinity, -Infinity];
      const worstPost = [0, 0];
      for (let ui = 0; ui < uSamples.length; ui++) {
        const p = probePose(uSamples[ui], plan);
        figure.applyPose(p);
        outline.update(null, { unpressed: true });
        for (const h of handsToCheck) {
          const dB = armDepth(figure, h, { outline, includeHand: checkHand, from06: false, signed: true, skipUpdate: true });
          if (dB > worstBody[h]) worstBody[h] = dB;
          if (isBrow && h === dom) {
            const dH = handHeadDepth(figure, h);
            if (dH > worstHead[h]) worstHead[h] = dH;
          }
          const pp = evalArmPosturePenalty(figure, h);
          if (pp > worstPost[h]) worstPost[h] = pp;
        }
      }
      return { worstBody, worstHead, worstPost };
    };

    const rawM = measurePlan(null, [0, 1]);
    const rawOk = [0, 1].every((h) => rawM.worstBody[h] <= 0.001 && rawM.worstHead[h] <= 0.001 && rawM.worstPost[h] <= 1e-6);
    if (!relaxed && rawOk) {
      result = null;
      return;
    }

    const plan = { hands: [null, null], rest: [null, null] };
    const swivelGrid = relaxed
      ? [0.06, 0.14, 0.22, 0.30, 0.38, 0.48, 0.58, 0.68, -0.02]
      : [-0.56, -0.66, -0.76, -0.86, -0.96, -0.46, -0.36];

    // Pre-build a peak outline at the most demanding sample phase to screen candidates quickly,
    // then verify top candidates across all uSamples.
    const peakU = uSamples[Math.floor(uSamples.length / 2)];
    const peakBase = probePose(peakU, null);
    figure.applyPose(peakBase);
    outline.update(null, { unpressed: true });

    const scoreCandidateAll = (h, cand) => {
      plan.hands[h] = cand;
      let maxB = -Infinity, maxH = -Infinity, maxP = 0;
      for (let ui = 0; ui < uSamples.length; ui++) {
        const p = probePose(uSamples[ui], plan);
        figure.applyPose(p);
        outline.update(null, { unpressed: true });
        const dB = armDepth(figure, h, { outline, includeHand: checkHand, from06: false, signed: true, skipUpdate: true });
        if (dB > maxB) maxB = dB;
        if (isBrow && h === dom) {
          const dH = handHeadDepth(figure, h);
          if (dH > maxH) maxH = dH;
        }
        const pp = evalArmPosturePenalty(figure, h);
        if (pp > maxP) maxP = pp;
      }
      const penB = Math.max(0, maxB + 0.0085) * 1400;
      const penH = isBrow && h === dom ? Math.max(0, maxH + 0.004) * 1400 : 0;
      const disp = (cand.out || 0) * 10 + (cand.fwd || 0) * 8 + Math.abs(cand.up || 0) * 12
        + (cand.browOut || 0) * 14 + (cand.browDrop || 0) * 10 + (cand.browFwd || 0) * 8
        + Math.abs(cand.swivel - (relaxed ? 0.14 : -0.60)) * 0.4;
      return { cost: penB + penH + maxP + disp, clean: maxB <= -0.008 && maxH <= -0.003 && maxP <= 1e-5, maxB, maxH, maxP };
    };

    for (let h = 0; h < 2; h++) {
      if (!relaxed && rawM.worstBody[h] <= 0.001 && rawM.worstHead[h] <= 0.001 && rawM.worstPost[h] <= 1e-6) continue;

      if (!hasGoal[h]) {
        // Inactive hanging hand: tiny outward nudge so torso twist/slump never clips the hanging arm.
        let bestRest = { out: 0, fwd: 0, swivelDelta: 0 };
        let bestCost = Infinity;
        for (const outM of [0, 0.012, 0.024, 0.036, 0.050]) {
          for (const swD of relaxed ? [0, 0.08, 0.18] : [0, -0.08]) {
            plan.rest[h] = { out: outM * s, fwd: 0, swivelDelta: swD };
            const m = measurePlan(plan, [h]);
            const pen = Math.max(0, m.worstBody[h] + 0.0045) * 1400 + m.worstPost[h] + outM * 12 + Math.abs(swD) * 0.6;
            if (pen < bestCost) {
              bestCost = pen;
              bestRest = plan.rest[h];
            }
            if (m.worstBody[h] <= -0.0045 && m.worstPost[h] <= 1e-5) break;
          }
        }
        plan.rest[h] = bestRest;
        continue;
      }

      let bestCand = { swivel: swivelGrid[0], out: 0, up: 0, fwd: 0 };
      let bestEval = { cost: Infinity, clean: false };

      if (isBrow && h === dom) {
        // Brow touch: clear skull + hair AND keep upper-arm flexion <= 73 deg.
        const browPresets = [
          { browOut: 0.022, browDrop: 0.045, browFwd: 0.015, browTilt: 0.32, bow: 0.075 },
          { browOut: 0.032, browDrop: 0.055, browFwd: 0.024, browTilt: 0.36, bow: 0.080 },
          { browOut: 0.044, browDrop: 0.068, browFwd: 0.032, browTilt: 0.42, bow: 0.085 },
          { browOut: 0.056, browDrop: 0.078, browFwd: 0.040, browTilt: 0.46, bow: 0.090 },
        ];
        for (const bp of browPresets) {
          for (const sw of swivelGrid) {
            const cand = { ...bp, swivel: sw, out: 0, up: 0, fwd: 0 };
            const ev = scoreCandidateAll(h, cand);
            if (ev.cost < bestEval.cost) {
              bestEval = ev;
              bestCand = cand;
            }
          }
          if (bestEval.clean) break;
        }
      } else {
        // Stage 1: pure swivel sweep at peakU first, then verify top 3 across all uSamples.
        const swScored = [];
        for (const sw of swivelGrid) {
          plan.hands[h] = { swivel: sw, out: 0, up: 0, fwd: 0 };
          const p = probePose(peakU, plan);
          figure.applyPose(p);
          const dB = armDepth(figure, h, { outline, includeHand: checkHand, from06: false, signed: true, skipUpdate: true });
          const pp = evalArmPosturePenalty(figure, h);
          swScored.push({ sw, score: Math.max(0, dB + 0.005) * 1400 + pp + Math.abs(sw - (relaxed ? 0.14 : -0.60)) * 0.4 });
        }
        swScored.sort((a, b) => a.score - b.score);
        for (let k = 0; k < Math.min(3, swScored.length); k++) {
          const cand = { swivel: swScored[k].sw, out: 0, up: 0, fwd: 0 };
          const ev = scoreCandidateAll(h, cand);
          if (ev.cost < bestEval.cost) {
            bestEval = ev;
            bestCand = cand;
          }
        }
        // Stage 2: if pure swivel still clips dressed trunk/overcoat, search minimal (out, fwd, up, bow) shift.
        if (!bestEval.clean) {
          const outGrid = [0, 0.025, 0.050, 0.075, 0.105];
          const fwdGrid = [0, 0.025, 0.055, 0.085];
          const topSw = swScored.slice(0, 3).map((x) => x.sw);
          if (relaxed && !topSw.includes(0.30)) topSw.push(0.30);
          if (relaxed && !topSw.includes(0.46)) topSw.push(0.46);
          for (const outM of outGrid) {
            for (const fwdM of fwdGrid) {
              if (outM === 0 && fwdM === 0) continue;
              const bow = Math.max(0.035, 0.035 + outM * 0.4);
              for (const sw of topSw) {
                const cand = { swivel: sw, out: outM * s, up: 0, fwd: fwdM * s, bow };
                const ev = scoreCandidateAll(h, cand);
                if (ev.cost < bestEval.cost) {
                  bestEval = ev;
                  bestCand = cand;
                }
              }
            }
            if (bestEval.clean) break;
          }
        }
        // Stage 3: if lagged arm (g.w ~= 0 during early torso recoil) still clips dressed jacket, add smooth lag clearance
        if (!bestEval.clean && relaxed) {
          for (const lagOut of [0.020, 0.036, 0.052]) {
            for (const lagSw of [0.14, 0.28, 0.42]) {
              const cand = { ...bestCand, lagOut: lagOut * s, lagSw };
              const ev = scoreCandidateAll(h, cand);
              if (ev.cost < bestEval.cost) {
                bestEval = ev;
                bestCand = cand;
              }
            }
            if (bestEval.clean) break;
          }
        }
      }
      plan.hands[h] = bestCand;
    }

    result = plan;
  });

  if (savedPose) {
    figure.applyPose(savedPose);
    figure.root.updateMatrixWorld(true);
  }
  if (cache.size > 64) cache.clear();
  cache.set(key, result);
  return result;
}

/**
 * Evaluates one of the 8 expressive solo emotional gestures without mutating `basePose`.
 *
 * @param {object} figure - Figure from `createFigure`
 * @param {object} basePose - Source pose (strictly read-only)
 * @param {string} kind - One of `EMOTIONAL_GESTURES`
 * @param {number} u - Normalized phase in [0, 1] (boundary identity at u <= 0 and u >= 1)
 * @param {object} [opts] - `{ intensity, dominantHand, duration, seed, variant, deskY, targetYaw }`
 */
export function poseEmotionalGesture(figure, basePose, kind, u, opts = {}) {
  if (!EMOTIONAL_GESTURES.includes(kind)) {
    throw new RangeError(`poseEmotionalGesture: unknown gesture kind "${kind}"`);
  }
  const uc = clamp(Number.isFinite(u) ? u : 0, 0, 1);
  if (uc <= 0 || uc >= 1) {
    const out = clonePose(basePose);
    out.contacts = { active: false, kind, allow: [] };
    return out;
  }
  const clearPlan = planSoloClearance(figure, basePose, kind, opts);
  return evalSoloGestureCore(figure, basePose, kind, uc, opts, clearPlan);
}

// Convenience aliases for all 8 emotional gestures
export const poseSurprise = (figure, basePose, u, opts = {}) =>
  poseEmotionalGesture(figure, basePose, 'surprise', u, opts);
export const poseAnger = (figure, basePose, u, opts = {}) =>
  poseEmotionalGesture(figure, basePose, 'anger', u, opts);
export const poseRhetoric = (figure, basePose, u, opts = {}) =>
  poseEmotionalGesture(figure, basePose, 'explain', u, opts);
export const poseLaugh = (figure, basePose, u, opts = {}) =>
  poseEmotionalGesture(figure, basePose, 'laugh', u, opts);
export const poseGriefSigh = (figure, basePose, u, opts = {}) =>
  poseEmotionalGesture(figure, basePose, 'grief_sigh', u, opts);
export const poseShrug = (figure, basePose, u, opts = {}) =>
  poseEmotionalGesture(figure, basePose, 'shrug', u, opts);
export const poseBeckon = (figure, basePose, u, opts = {}) =>
  poseEmotionalGesture(figure, basePose, 'beckon', u, opts);
export const poseDismiss = (figure, basePose, u, opts = {}) =>
  poseEmotionalGesture(figure, basePose, 'dismiss', u, opts);

// ── 2. Interpersonal & Prop Interactions (Zero-Clipping) ─────────────────────

const _pairClearCache = new WeakMap();
const _armSpotsA = new Float64Array(64 * 4);
const _armSpotsB = new Float64Array(64 * 4);
const _pArmS = new T.Vector3();
const _pArmE = new T.Vector3();
const _pArmW = new T.Vector3();

function getPairCacheMap(figA, figB) {
  let mA = _pairClearCache.get(figA);
  if (!mA) { mA = new WeakMap(); _pairClearCache.set(figA, mA); }
  let mB = mA.get(figB);
  if (!mB) { mB = new Map(); mA.set(figB, mB); }
  return mB;
}

/**
 * Samples world-space spheres along upper arm (from shoulder/deltoid to elbow), forearm, and hand.
 * Uses `outline.upperArmR` / `outline.forearmR` so clothed sleeves match `auditBodies`.
 */
function sampleArmWorldSpots(figure, outline, hand, outBuf, includeShoulder = false) {
  const s = figure.dims.scale;
  const arm = figure.arms[hand];
  arm.start.getWorldPosition(_pArmS);
  arm.joint.getWorldPosition(_pArmE);
  arm.end.getWorldPosition(_pArmW);
  let n = 0;
  const push = (x, y, z, r) => {
    const o = n++ * 4;
    outBuf[o] = x; outBuf[o + 1] = y; outBuf[o + 2] = z; outBuf[o + 3] = r;
  };
  const upR = outline.upperArmR[hand];
  const loR = outline.forearmR[hand];
  const startT = includeShoulder ? 0.05 : Math.max(0.32, 0.10 / arm.l1);
  const steps = includeShoulder ? 7 : 4;
  const sleevePad = includeShoulder ? 0.004 : 0;
  for (let i = 0; i < steps; i++) {
    const t = lerp(startT, 1.0, i / (steps - 1));
    const ri = t < 0.65 ? upR[0] : t < 0.88 ? upR[1] : upR[2];
    push(lerp(_pArmS.x, _pArmE.x, t), lerp(_pArmS.y, _pArmE.y, t), lerp(_pArmS.z, _pArmE.z, t), ri * s + sleevePad);
  }
  for (let i = 0; i < 4; i++) {
    const t = (i + 1) * 0.25;
    push(lerp(_pArmE.x, _pArmW.x, t), lerp(_pArmE.y, _pArmW.y, t), lerp(_pArmE.z, _pArmW.z, t), loR[i] * s + sleevePad);
  }
  return handSpheresOf(figure, hand, null, outBuf, n, s, 0.004);
}

/** Exact signed overlap (> 0 inside, < 0 clear) between arm+hand A and arm+hand B in world metres. */
function measureArmVsArmDepth(figA, handA, outA, figB, handB, outB, includeShoulderB = false) {
  const nA = sampleArmWorldSpots(figA, outA, handA, _armSpotsA, includeShoulderB);
  const nB = sampleArmWorldSpots(figB, outB, handB, _armSpotsB, includeShoulderB);
  let worst = -Infinity;
  for (let i = 0; i < nA; i++) {
    const oa = i * 4;
    const ax = _armSpotsA[oa], ay = _armSpotsA[oa + 1], az = _armSpotsA[oa + 2], ra = _armSpotsA[oa + 3];
    for (let j = 0; j < nB; j++) {
      const ob = j * 4;
      const d = (ra + _armSpotsB[ob + 3]) - Math.hypot(ax - _armSpotsB[ob], ay - _armSpotsB[ob + 1], az - _armSpotsB[ob + 2]);
      if (d > worst) worst = d;
    }
  }
  return worst;
}

/** Exact signed depth (> 0 inside, < 0 clear) of `fig`'s arm+hand against another figure's dressed body outline. */
function measureArmVsOtherOutline(fig, hand, ownOut, otherOut, sleeveMargin = 0) {
  const n = sampleArmWorldSpots(fig, ownOut, hand, _armSpotsA, false);
  let worst = -Infinity;
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const d = otherOut.depthXYZ(_armSpotsA[o], _armSpotsA[o + 1], _armSpotsA[o + 2], _armSpotsA[o + 3] + sleeveMargin);
    if (d > worst) worst = d;
  }
  return worst;
}

/** Samples front/side trunk surface vertices of A against B's outline and B against A's outline. */
function measureTrunkVsTrunkDepth(outA, outB) {
  let worst = -Infinity;
  const check = (src, dst) => {
    for (let si = 0; si < src.solids.length; si++) {
      const s = src.solids[si];
      if (!s.nt || s.tag === 'thigh' || s.tag === 'bend' || s.tag === 'shin') continue;
      if (!s.loaded) s.load();
      const p = s.p;
      const step = Math.max(1, Math.floor((p.length / 3) / 140)) * 3;
      for (let i = 0; i < p.length; i += step) {
        const d = dst.depthXYZ(p[i], p[i + 1], p[i + 2], 0);
        if (d > worst) worst = d;
      }
    }
  };
  check(outA, outB);
  check(outB, outA);
  return worst;
}

/** Samples head & hair meshes of A against B's head & hair solids (> 0 inside, <= 0 clear). */
function measureHeadVsHeadDepth(figA, figB) {
  const sA = headSolidsOf(figA);
  const sB = headSolidsOf(figB);
  if (!sA.length || !sB.length) return -1;
  for (let i = 0; i < sA.length; i++) { sA[i].load(); sA[i].refit(); }
  for (let i = 0; i < sB.length; i++) { sB[i].load(); sB[i].refit(); }
  let worst = -1;
  const check = (srcList, dstList) => {
    for (let a = 0; a < srcList.length; a++) {
      const sa = srcList[a];
      const p = sa.p;
      const step = Math.max(1, Math.floor((p.length / 3) / 90)) * 3;
      for (let b = 0; b < dstList.length; b++) {
        const sb = dstList[b];
        const bx = sb.box;
        if (sa.box[0] > bx[3] || bx[0] > sa.box[3] || sa.box[1] > bx[4] || bx[1] > sa.box[4] || sa.box[2] > bx[5] || bx[2] > sa.box[5]) continue;
        for (let i = 0; i < p.length; i += step) {
          const d = depthAtXYZ(sb, p[i], p[i + 1], p[i + 2]);
          if (d > worst) worst = d;
        }
      }
    }
  };
  check(sA, sB);
  check(sB, sA);
  return worst;
}

/** Samples head & hair meshes of `fig` against another figure's dressed body outline (> 0 inside). */
function measureHeadVsOutlineDepth(fig, otherOut) {
  const solids = headSolidsOf(fig);
  if (!solids.length) return -1;
  let worst = -1;
  for (let i = 0; i < solids.length; i++) {
    const s = solids[i];
    s.load(); s.refit();
    const p = s.p;
    const step = Math.max(1, Math.floor((p.length / 3) / 80)) * 3;
    for (let k = 0; k < p.length; k += step) {
      const d = otherOut.depthXYZ(p[k], p[k + 1], p[k + 2], 0);
      if (d > worst) worst = d;
    }
  }
  return worst;
}

const _bvhStack = new Int32Array(256);
const _bvhPt = new Float64Array(3);
const _upperArmSolidsCache = new WeakMap();

function closestPtOnTriLocal(p, a, b, c, x, y, z) {
  const ax = p[a], ay = p[a + 1], az = p[a + 2], bx = p[b], by = p[b + 1], bz = p[b + 2], cx = p[c], cy = p[c + 1], cz = p[c + 2];
  const abx = bx - ax, aby = by - ay, abz = bz - az, acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = x - ax, apy = y - ay, apz = z - az, d1 = abx * apx + aby * apy + abz * apz, d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) { _bvhPt[0] = ax; _bvhPt[1] = ay; _bvhPt[2] = az; return; }
  const bpx = x - bx, bpy = y - by, bpz = z - bz, d3 = abx * bpx + aby * bpy + abz * bpz, d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) { _bvhPt[0] = bx; _bvhPt[1] = by; _bvhPt[2] = bz; return; }
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) { const v = d1 / (d1 - d3 || 1); _bvhPt[0] = ax + v * abx; _bvhPt[1] = ay + v * aby; _bvhPt[2] = az + v * abz; return; }
  const cpx = x - cx, cpy = y - cy, cpz = z - cz, d5 = abx * cpx + aby * cpy + abz * cpz, d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) { _bvhPt[0] = cx; _bvhPt[1] = cy; _bvhPt[2] = cz; return; }
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) { const w = d2 / (d2 - d6 || 1); _bvhPt[0] = ax + w * acx; _bvhPt[1] = ay + w * acy; _bvhPt[2] = az + w * acz; return; }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) { const w = (d4 - d3) / (d4 - d3 + (d5 - d6) || 1); _bvhPt[0] = bx + w * (cx - bx); _bvhPt[1] = by + w * (cy - by); _bvhPt[2] = bz + w * (cz - bz); return; }
  const den = 1 / (va + vb + vc || 1), v = vb * den, w = vc * den;
  _bvhPt[0] = ax + abx * v + acx * w; _bvhPt[1] = ay + aby * v + acy * w; _bvhPt[2] = az + abz * v + acz * w;
}

function bvhBoxDistSq(bb, node, x, y, z) {
  const o = 6 * node;
  const dx = x < bb[o] ? bb[o] - x : x > bb[o + 3] ? x - bb[o + 3] : 0;
  const dy = y < bb[o + 1] ? bb[o + 1] - y : y > bb[o + 4] ? y - bb[o + 4] : 0;
  const dz = z < bb[o + 2] ? bb[o + 2] - z : z > bb[o + 5] ? z - bb[o + 5] : 0;
  return dx * dx + dy * dy + dz * dz;
}

function nearestDistToSolid(solid, x, y, z) {
  if (!solid.nt) return Infinity;
  if (!solid.loaded) solid.load();
  if (solid.fit < 0) solid.refit();
  const { bb, na, nb, nr, order, tri, p, cap } = solid;
  let bestD2 = Infinity;
  let top = 0;
  _bvhStack[top++] = 0;
  while (top > 0) {
    const node = _bvhStack[--top];
    if (bvhBoxDistSq(bb, node, x, y, z) >= bestD2) continue;
    const right = nr[node];
    if (right < 0) {
      for (let i = na[node], end = nb[node]; i < end; i++) {
        const t = order[i];
        if (cap[t]) continue;
        closestPtOnTriLocal(p, 3 * tri[3 * t], 3 * tri[3 * t + 1], 3 * tri[3 * t + 2], x, y, z);
        const dx = _bvhPt[0] - x, dy = _bvhPt[1] - y, dz = _bvhPt[2] - z, d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD2) bestD2 = d2;
      }
      continue;
    }
    const left = node + 1, dl = bvhBoxDistSq(bb, left, x, y, z), dr = bvhBoxDistSq(bb, right, x, y, z);
    if (dl < dr) { if (dr < bestD2) _bvhStack[top++] = right; if (dl < bestD2) _bvhStack[top++] = left; }
    else { if (dl < bestD2) _bvhStack[top++] = left; if (dr < bestD2) _bvhStack[top++] = right; }
  }
  return Math.sqrt(bestD2);
}

/** Caches closed solids for a figure's upper-arm / shoulder sleeve meshes (`hand` 0=R, 1=L). */
function shoulderSolidsOf(figure, hand) {
  let pair = _upperArmSolidsCache.get(figure);
  if (!pair) { pair = [null, null]; _upperArmSolidsCache.set(figure, pair); }
  if (pair[hand]) return pair[hand];
  const partName = hand ? 'upperarmL' : 'upperarmR';
  let solids = [];
  try {
    const parts = bodyPartsOf(figure, { includeHidden: true });
    const found = parts.find((p) => p.name === partName);
    if (found?.solids?.length) solids = found.solids;
  } catch {
    solids = [];
  }
  pair[hand] = solids;
  return solids;
}

/**
 * Exact signed surface depth (> 0 inside, < 0 outside air gap) of `fig`'s hand spheres against
 * another figure's dressed trunk outline (returns `{ maxD, palmGap, tipGap }`).
 */
function measureHandToOutlineStats(fig, hand, otherOut) {
  const n = handSpheresOf(fig, hand, null, _handSpots, 0, fig.dims.scale, 0.004);
  let maxD = -Infinity;
  let tipMaxD = -Infinity;
  const tipStart = Math.max(0, Math.floor(n * 0.45));
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const d = otherOut.depthXYZ(_handSpots[o], _handSpots[o + 1], _handSpots[o + 2], _handSpots[o + 3]);
    if (d > maxD) maxD = d;
    if (i >= tipStart && d > tipMaxD) tipMaxD = d;
  }
  return { maxD, palmGap: Math.max(0, -maxD), tipGap: Math.max(0, -tipMaxD) };
}

/**
 * Exact signed depth (> 0 inside, < 0 outside air gap) of `giver`'s hand spheres against
 * `receiver`'s dressed target shoulder (`upperarm`) AND trunk outline.
 */
function measureHandToShoulderStats(giver, handG, receiver, targetShIdx, outR) {
  const solids = shoulderSolidsOf(receiver, targetShIdx);
  receiver.root.updateMatrixWorld(true);
  for (let i = 0; i < solids.length; i++) { solids[i].load(); solids[i].refit(); }
  const n = handSpheresOf(giver, handG, null, _handSpots, 0, giver.dims.scale, 0.004);
  let maxD = -Infinity;
  let tipMaxD = -Infinity;
  const tipStart = Math.max(0, Math.floor(n * 0.45));
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const x = _handSpots[o], y = _handSpots[o + 1], z = _handSpots[o + 2], r = _handSpots[o + 3];
    let dBest = outR.depthXYZ(x, y, z, r);
    for (let si = 0; si < solids.length; si++) {
      const s = solids[si];
      const dIn = depthAtXYZ(s, x, y, z);
      const dS = dIn > 0 ? dIn + r : r - nearestDistToSolid(s, x, y, z);
      if (dS > dBest) dBest = dS;
    }
    if (dBest > maxD) maxD = dBest;
    if (i >= tipStart && dBest > tipMaxD) tipMaxD = dBest;
  }
  return { maxD, palmGap: Math.max(0, -maxD), tipGap: Math.max(0, -tipMaxD) };
}

/**
 * Bisects along the outward dorsal ray `(sideOnPartner * sin(theta), localY, -cos(theta))` in
 * `partnerFK.thoraxStageMat` to locate the exact dressed back surface point & outward normal.
 */
function findBackSurfaceLocal(partnerFK, partnerOut, localY, sideOnPartner, theta) {
  const rayAt = (th) => {
    const dx = sideOnPartner * Math.sin(th);
    const dz = -Math.cos(th);
    let lo = 0.04, hi = 0.34;
    for (let k = 0; k < 12; k++) {
      const mid = 0.5 * (lo + hi);
      _v0.set(dx * mid, localY, dz * mid).applyMatrix4(partnerFK.thoraxStageMat);
      if (partnerOut.depthXYZ(_v0.x, _v0.y, _v0.z, 0) > 0) lo = mid;
      else hi = mid;
    }
    const r = 0.5 * (lo + hi);
    return [dx * r, localY, dz * r];
  };
  const pt = rayAt(theta);
  const p0 = rayAt(Math.max(0.15, theta - 0.10));
  const p1 = rayAt(Math.min(1.30, theta + 0.10));
  const tx = p1[0] - p0[0], tz = p1[2] - p0[2];
  // Outward normal in XZ perpendicular to tangent (oriented toward -Z / dorsal back)
  let nx = -tz, nz = tx;
  if (nx * Math.sin(theta) * sideOnPartner + nz * (-Math.cos(theta)) < 0) { nx = -nx; nz = -nz; }
  const nl = Math.hypot(nx, nz) || 1;
  return { backLocal: pt, backNormLocal: [nx / nl, 0, nz / nl] };
}

/**
 * Helper: point on partner's back torso ellipse at height `localY` and lateral `localX`
 * pushed outward by `padMeters` along the back-side surface normal, automatically sliding
 * along the outside ellipse contour if needed to remain cleanly inside `maxReach`.
 */
function resolvePartnerBackPoint(myShoulder, partnerFig, partnerFK, localY, sideOnPartner, padMeters, maxReach) {
  const sP = partnerFig.dims.scale;
  const aX = TORSO_AX * partnerFig.build + padMeters / sP;
  const aZ = TORSO_AZ + padMeters / sP;
  const minMidlineX = Math.max(0.068, 0.074 * sP) / sP; // Strictly >= 6 cm from spine midline

  // Continuous search along the outside ellipse contour (strictly >= 6 cm from spine midline)
  // with 10-step bisection at the reachability boundary so backPt never teleports across frames!
  const evalAtTheta = (th) => {
    const lx = sideOnPartner * aX * Math.sin(th);
    const lz = -aZ * Math.cos(th);
    _v0.set(lx, localY, lz).applyMatrix4(partnerFK.thoraxStageMat);
    return _v0.distanceTo(myShoulder);
  };
  const thetaStart = Math.asin(clamp(minMidlineX / aX, 0.25, 0.85));
  const thetaEnd = pi * 0.56; // Up to flank
  if (evalAtTheta(thetaStart) <= maxReach) {
    return [_v0.x, _v0.y, _v0.z];
  }
  let prevTh = thetaStart;
  let bestTh = thetaStart;
  let bestDist = Infinity;
  let hitLo = null;
  let hitHi = null;
  for (let k = 1; k <= 12; k++) {
    const th = lerp(thetaStart, thetaEnd, k / 12);
    const d = evalAtTheta(th);
    if (d < bestDist) {
      bestDist = d;
      bestTh = th;
    }
    if (d <= maxReach) {
      hitLo = prevTh;
      hitHi = th;
      break;
    }
    prevTh = th;
  }
  if (hitLo != null) {
    let lo = hitLo;
    let hi = hitHi;
    for (let s = 0; s < 10; s++) {
      const mid = 0.5 * (lo + hi);
      if (evalAtTheta(mid) <= maxReach) hi = mid;
      else lo = mid;
    }
    evalAtTheta(hi);
    return [_v0.x, _v0.y, _v0.z];
  }
  evalAtTheta(bestTh);
  return clampHandTargetToReach([_v0.x, _v0.y, _v0.z], myShoulder, maxReach / 0.90, 0.90, 0.20);
}

function hugPhaseWeights(uc, opts = {}) {
  // 5-beat natural flow: approach -> first contact -> press -> configurable hold (default 3.0 s) -> staged release (heads -> torsos -> hands outward)
  const holdDur = Math.max(0.6, opts.holdDuration ?? 3.0);
  const appDur = 1.05;
  const pressDur = 0.65;
  const relDur = 1.85;
  const totalDur = Math.max(2.6, opts.duration ?? (appDur + pressDur + holdDur + relDur));

  // Keep u = 0.50 strictly inside the full hold plateau while giving arms generous C2 ramps
  const uPressEnd = clamp((appDur + pressDur) / totalDur, 0.30, 0.36);
  const uHoldEnd = clamp(1 - relDur / totalDur, 0.62, 0.66);

  // Staged release beats over [uHoldEnd, 1.0]:
  //   1. Heads lift back for eye contact first
  //   2. Torsos ease apart
  //   3. Hands linger slightly, then open outward and drop smoothly to rest
  const relHeadEnd = lerp(uHoldEnd, 1.0, 0.65);
  const relTorsoStart = lerp(uHoldEnd, 1.0, 0.04);
  const relTorsoEnd = lerp(uHoldEnd, 1.0, 0.86);
  const relArmsStart = lerp(uHoldEnd, 1.0, 0.08);

  const wHead = smoothTrap(uc, 0.0, uPressEnd * 0.90, uHoldEnd, relHeadEnd);
  const wBody = smoothTrap(uc, 0.02, uPressEnd, relTorsoStart, relTorsoEnd);
  // Real-life over-under transit separation: over-arm rises slightly earlier & wider, under-arm enters just underneath and leaves first!
  const wArmsOver = smoothTrap(uc, 0.0, uPressEnd * 0.94, relArmsStart, 1.0);
  const wArmsUnder = smoothTrap(uc, 0.07, Math.min(0.42, uPressEnd + 0.04), Math.max(uHoldEnd, relArmsStart - 0.04), 0.93);
  const wHold = smoothTrap(uc, uPressEnd * 0.94, Math.min(0.46, uPressEnd + 0.07), uHoldEnd - 0.03, Math.min(1.0, uHoldEnd + 0.05));
  return { wHead, wBody, wArms: wArmsOver, wArmsOver, wArmsUnder, wHold, uPressEnd, uHoldEnd, totalDur, holdDur };
}

function evalHugCore(figureA, figureB, baseA, baseB, uc, opts, hugPlan) {
  const poseA = clonePose(baseA);
  const poseB = clonePose(baseB);
  const sA = figureA.dims.scale;
  const sB = figureB.dims.scale;
  const torsoDepthA = TORSO_AZ * sA;
  const torsoDepthB = TORSO_AZ * sB;
  const minChestReq = torsoDepthA + torsoDepthB + 0.015;
  const headR_A = HEAD_MEAN_R * sA;
  const headR_B = HEAD_MEAN_R * sB;
  const minHeadReq = headR_A + headR_B + 0.010;

  const headSide = (opts.headSide ?? 1) >= 0 ? 1 : -1;
  const beats = hugPhaseWeights(uc, opts);
  const { wHead, wBody, wArmsOver, wArmsUnder, wHold } = beats;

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

  const hA = figureA.dims.height;
  const hB = figureB.dims.height;
  const dh = hA - hB;
  const heightAsym = Math.abs(dh) > 0.08;
  const breathSync = 0.008 * Math.sin(tau * 1.4 * uc) * wHold;

  // Over-under arm tiering decided once and kept!
  const forceDiag = opts.wrap === 'diagonal';
  const wrapA = !forceDiag && heightAsym
    ? dh > 0 ? ['over', 'over'] : ['under', 'under']
    : ['over', 'under'];
  const wrapB = !forceDiag && heightAsym
    ? dh < 0 ? ['over', 'over'] : ['under', 'under']
    : ['over', 'under'];

  const targetChestClear = minChestReq + 0.006 + (hugPlan?.extraChestGap || 0);
  const desiredCloseTotal = Math.max(0, dist0 - (targetChestClear + 0.035));
  const perPartnerAdvance = clamp(desiredCloseTotal * 0.5, 0, 0.16);

  const extraTallLeanA = heightAsym && dh > 0 ? clamp(dh * 0.45, 0, 0.18) : 0;
  const extraTallLeanB = heightAsym && dh < 0 ? clamp(-dh * 0.45, 0, 0.18) : 0;
  const isSeatedA = baseA.hips.dy < figureA.dims.hipStand * 0.82;
  const isSeatedB = baseB.hips.dy < figureB.dims.hipStand * 0.82;

  const applyTorsoAndHead = (wB, wH, leanScale, headRollBoost, extraRecoil = 0) => {
    const ls = leanScale * wB;
    const advA = perPartnerAdvance * ls;
    const advB = perPartnerAdvance * ls;

    const hipDzA = (isSeatedA ? clamp(advA * 0.25, -0.02, 0.025 * sA) : clamp(advA * 0.35, -0.035 * sA, 0.048 * sA)) - extraRecoil * wB;
    const hipDzB = (isSeatedB ? clamp(advB * 0.25, -0.02, 0.025 * sB) : clamp(advB * 0.35, -0.035 * sB, 0.048 * sB)) - extraRecoil * wB;

    poseA.hips.dx = (baseA.hips.dx || 0);
    poseA.hips.dz = (baseA.hips.dz || 0) + hipDzA;
    poseA.hips.dy = baseA.hips.dy - (heightAsym && dh > 0 && !isSeatedA ? clamp(dh * 0.18, 0, 0.075) * wB : 0);
    clampHipHeightForFeet(figureA, poseA);

    poseB.hips.dx = (baseB.hips.dx || 0);
    poseB.hips.dz = (baseB.hips.dz || 0) + hipDzB;
    poseB.hips.dy = baseB.hips.dy - (heightAsym && dh < 0 && !isSeatedB ? clamp(-dh * 0.18, 0, 0.075) * wB : 0);
    clampHipHeightForFeet(figureB, poseB);

    const pitchA = clamp(0.10 + advA * 1.15 + extraTallLeanA, 0.04, 0.34) * ls;
    const pitchB = clamp(0.10 + advB * 1.15 + extraTallLeanB, 0.04, 0.34) * ls;

    const idealYawA = Math.atan2(dirX, dirZ);
    const idealYawB = Math.atan2(-dirX, -dirZ);
    const yawAlignA = clamp(wrapAngle(idealYawA - (baseA.root.yaw || 0)), -0.35, 0.35) * wB;
    const yawAlignB = clamp(wrapAngle(idealYawB - (baseB.root.yaw || 0)), -0.35, 0.35) * wB;

    // Opposite-side head offset (heads slip cleanly past opposite shoulders, returning first during release)
    const headYawMag = (0.42 + (hugPlan?.extraHeadYaw || 0)) * headSide * wH;
    const headRollMag = (0.14 + headRollBoost) * headSide * wH;
    const spineRollMag = (0.045 + headRollBoost * 0.35) * headSide * wB;

    poseA.chestLift = (baseA.chestLift || 0) + breathSync * sA;
    poseB.chestLift = (baseB.chestLift || 0) + breathSync * sB;

    poseA.spine.pitch = (baseA.spine.pitch || 0) + pitchA;
    poseA.spine.yaw = (baseA.spine.yaw || 0) + yawAlignA;
    poseA.spine.roll = (baseA.spine.roll || 0) + spineRollMag;
    poseA.head.pitch = (baseA.head.pitch || 0) + (heightAsym && dh > 0 ? 0.08 : -0.02) * wH;
    poseA.head.yaw = (baseA.head.yaw || 0) + headYawMag;
    poseA.head.roll = (baseA.head.roll || 0) + headRollMag;
    poseA.spineDistribution = buildSpineDist(poseA.spine, baseA);

    poseB.spine.pitch = (baseB.spine.pitch || 0) + pitchB;
    poseB.spine.yaw = (baseB.spine.yaw || 0) + yawAlignB;
    poseB.spine.roll = (baseB.spine.roll || 0) + spineRollMag;
    poseB.head.pitch = (baseB.head.pitch || 0) + (heightAsym && dh < 0 ? 0.08 : -0.02) * wH;
    poseB.head.yaw = (baseB.head.yaw || 0) + headYawMag;
    poseB.head.roll = (baseB.head.roll || 0) + headRollMag;
    poseB.spineDistribution = buildSpineDist(poseB.spine, baseB);

    if (hugPlan) {
      // Natural scapulothoracic rhythm: over-arm shoulder elevates slightly while under-arm shoulder drops
      poseA.shoulders = [
        { elev: (baseA.shoulders?.[0]?.elev || 0) + (wrapA[0] === 'over' ? 0.034 : -0.014) * sA * wB },
        { elev: (baseA.shoulders?.[1]?.elev || 0) + (wrapA[1] === 'over' ? 0.034 : -0.014) * sA * wB },
      ];
      poseB.shoulders = [
        { elev: (baseB.shoulders?.[0]?.elev || 0) + (wrapB[0] === 'over' ? 0.034 : -0.014) * sB * wB },
        { elev: (baseB.shoulders?.[1]?.elev || 0) + (wrapB[1] === 'over' ? 0.034 : -0.014) * sB * wB },
      ];
    }
  };

  let leanScale = 1.0;
  let headRollBoost = hugPlan?.extraHeadRoll || 0.0;
  let extraRecoil = hugPlan?.extraRecoil || 0.0;
  const fkBaseA = evalPoseFK(figureA, baseA);
  const fkBaseB = evalPoseFK(figureB, baseB);
  const fkA = evalPoseFK(figureA, poseA);
  const fkB = evalPoseFK(figureB, poseB);

  const checkPeak = (ls, hrb, rec = 0) => {
    applyTorsoAndHead(1.0, 1.0, ls, hrb, rec);
    evalPoseFK(figureA, poseA, fkA);
    evalPoseFK(figureB, poseB, fkB);
    const cXZ = Math.hypot(fkB.chestStagePos.x - fkA.chestStagePos.x, fkB.chestStagePos.z - fkA.chestStagePos.z);
    const hD = fkA.headStagePos.distanceTo(fkB.headStagePos);
    return { cXZ, hD };
  };

  let pk = checkPeak(leanScale, headRollBoost, extraRecoil);
  if (pk.cXZ < targetChestClear) {
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 10; k++) {
      const mid = 0.5 * (lo + hi);
      if (checkPeak(mid, headRollBoost, extraRecoil).cXZ >= targetChestClear) lo = mid;
      else hi = mid;
    }
    leanScale = lo;
    pk = checkPeak(leanScale, headRollBoost, extraRecoil);
    if (pk.cXZ < targetChestClear) {
      extraRecoil += (targetChestClear - pk.cXZ) * 0.55;
      pk = checkPeak(leanScale, headRollBoost, extraRecoil);
    }
  }
  if (pk.hD < minHeadReq + 0.005) {
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 10; k++) {
      const mid = 0.5 * (lo + hi);
      const res = checkPeak(leanScale * (1 - 0.55 * mid), headRollBoost + 0.24 * mid, extraRecoil);
      if (res.hD >= minHeadReq + 0.005 && res.cXZ >= targetChestClear) hi = mid;
      else lo = mid;
    }
    leanScale = leanScale * (1 - 0.55 * hi);
    headRollBoost += 0.24 * hi;
  }

  applyTorsoAndHead(1.0, 1.0, leanScale, headRollBoost, extraRecoil);
  const peakFKA = evalPoseFK(figureA, poseA);
  const peakFKB = evalPoseFK(figureB, poseB);

  applyTorsoAndHead(wBody, wHead, leanScale, headRollBoost, extraRecoil);
  evalPoseFK(figureA, poseA, fkA);
  evalPoseFK(figureB, poseB, fkB);
  const chestXZ = Math.hypot(fkB.chestStagePos.x - fkA.chestStagePos.x, fkB.chestStagePos.z - fkA.chestStagePos.z);
  const headDist = fkA.headStagePos.distanceTo(fkB.headStagePos);

  const patHoldU = clamp((uc - beats.uPressEnd) / Math.max(0.1, beats.uHoldEnd - beats.uPressEnd), 0, 1);
  const patLift = wHold * (hugPlan ? 0.003 : 0.012) * (0.5 - 0.5 * Math.cos(tau * 2.0 * patHoldU));

  let minElbowQ = Infinity;

  const solvePartnerArms = (meFig, myBase, myPose, myBaseFK, myPeakFK, myFK, myWrap, partnerFig, partnerPeakFK, partnerFK, isA) => {
    const sMe = meFig.dims.scale;
    const isSeatedMe = myBase.hips.dy < meFig.dims.hipStand * 0.82;
    const nearExtMe = !isSeatedMe;
    const relaxedMe = isRelaxedArm(meFig);
    const armPlans = isA ? hugPlan?.armsA : hugPlan?.armsB;

    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const fromH = myBase.hands[i];
      const sh = myFK.shoulderStage[i];
      const sh0 = myBaseFK.shoulderStage[i];
      const isOver = myWrap[i] === 'over';
      const wArmI = hugPlan ? (isOver ? wArmsOver : wArmsUnder) : wArmsOver;
      const sideOnPartner = -side;
      const ap = armPlans?.[i] || null;

      // Distinct vertical tiers: over-arm rides high over shoulder/scapula, under-arm sweeps low around waist
      const localY = ap?.localY ?? (isOver ? 0.24 : -0.02);
      const extraPat = isA && i === 0 ? patLift : 0;
      const basePad = ap?.padM ?? (0.024 * sMe);
      const padM = basePad + extraPat;

      let backPt;
      let palmQuat;

      if (ap?.backLocal && ap?.backNormLocal) {
        // Exact dressed-back contact placement: palm center flush on partner's back, fingers wrapping medially!
        _v0.set(ap.backNormLocal[0], ap.backNormLocal[1], ap.backNormLocal[2])
          .transformDirection(partnerFK.thoraxStageMat)
          .normalize();
        _v2.crossVectors(_vUp, _v0).multiplyScalar(-side)
          .addScaledVector(_vUp, isOver ? -0.18 : 0.12);
        _v2.addScaledVector(_v0, -_v2.dot(_v0)).normalize();
        // Slight inward curve toward spine so fingertips hug the convex back flat rather than poking out
        _v0.addScaledVector(_v2, 0.14).normalize();
        _v2.addScaledVector(_v0, -_v2.dot(_v0)).normalize();
        palmQuat = buildPalmQuat(_v0, _v2);

        const offN = (ap.palmOff ?? 0.015) + extraPat;
        const palmShift = 0.040 * sMe;
        _v1.set(ap.backLocal[0], ap.backLocal[1], ap.backLocal[2])
          .applyMatrix4(partnerFK.thoraxStageMat)
          .addScaledVector(_v0, offN)
          .addScaledVector(_v2, -palmShift);
        backPt = clampHandTargetToReach([_v1.x, _v1.y, _v1.z], sh, meFig.dims.armReach, 0.945, 0.20);
      } else {
        backPt = resolvePartnerBackPoint(
          sh,
          partnerFig,
          partnerFK,
          localY,
          sideOnPartner,
          padM,
          meFig.dims.armReach * 0.90,
        );
      }

      let targetSwivel;
      if (ap?.swivel != null) {
        targetSwivel = ap.swivel;
      } else {
        const peakBackPt = resolvePartnerBackPoint(
          myPeakFK.shoulderStage[i],
          partnerFig,
          partnerPeakFK,
          localY,
          sideOnPartner,
          basePad,
          meFig.dims.armReach * 0.90,
        );
        const peakNomSwivel = relaxedMe ? (isOver ? 0.42 : 0.22) : (isOver ? -0.95 : -0.78);
        const peakSwRes = bisectElbowSwivelOutsideTorso(
          meFig,
          myPeakFK,
          i,
          peakBackPt,
          peakNomSwivel,
          -1.55,
          GESTURE_HAND_SHAPES.back_rest,
          fromH.floor,
          partnerFig,
          partnerPeakFK,
          { armPad: 0.044, targetQ: 1.04, maxOutwardDelta: 1.25 },
        );
        targetSwivel = peakSwRes.swivel;
      }

      const fromPos = nearExtMe
        ? [fromH.pos[0] + (sh.x - sh0.x), fromH.pos[1] + (sh.y - sh0.y), fromH.pos[2] + (sh.z - sh0.z)]
        : fromH.pos;

      // Open-arm anticipation & wide curved embrace arc separating over vs under tiers in transit!
      const handPos = blendHandArc(fromPos, backPt, sh, wArmI, sMe, {
        bow: ap?.bow ?? (isOver ? 0.16 : 0.14),
        lift: ap?.lift ?? (isOver ? 0.12 : -0.01),
        rootYaw: myBase.root.yaw || 0,
        side,
        nearExtended: nearExtMe,
        maxReach: meFig.dims.armReach * 0.95,
      });

      const effSwivel = lerp(fromH.swivel ?? (meFig.standingSwivel ?? -0.72), targetSwivel, wArmI);
      const handRoll = lerp(fromH.roll ?? -1.32, -1.55, wArmI);
      const handShape = blendHandShape(fromH.shape, GESTURE_HAND_SHAPES.back_rest, wArmI);

      _v3.set(handPos[0], handPos[1], handPos[2]).applyMatrix4(myFK.mInv);
      evalArmSolvedBody(myFK.shoulderBody[i], _v3, myFK.torsoQuat, side, effSwivel, handRoll, handShape, null, _v4, null, relaxedMe);
      _v4.applyMatrix4(myFK.mLocal);
      const curQ = torsoEllipseRatio(_v4, partnerFig, partnerFK, 0);
      if (curQ < minElbowQ) minElbowQ = curQ;

      if (!palmQuat) {
        // Flat palm resting flush on partner's back (+Y_hand outward from partner back)
        _v0.set(handPos[0], handPos[1], handPos[2]).applyMatrix4(partnerFK.thoraxStageInv);
        _v0.y = 0;
        if (_v0.lengthSq() < 1e-6) _v0.set(0, 0, -1);
        _v0.normalize().transformDirection(partnerFK.thoraxStageMat);
        _v2.crossVectors(_vUp, _v0).multiplyScalar(-side).addScaledVector(_vUp, isOver ? -0.22 : 0.18).normalize();
        palmQuat = buildPalmQuat(_v0, _v2);
      }

      myPose.hands[i] = {
        ...fromH,
        pos: handPos,
        quat: palmQuat,
        hold: glide(0.15, 0.90, wArmI) * 0.92,
        swivel: effSwivel,
        roll: handRoll,
        shape: handShape,
      };
    }
  };

  solvePartnerArms(figureA, baseA, poseA, fkBaseA, peakFKA, fkA, wrapA, figureB, peakFKB, fkB, true);
  solvePartnerArms(figureB, baseB, poseB, fkBaseB, peakFKB, fkB, wrapB, figureA, peakFKA, fkA, false);

  const allow = [
    [figureA.name, figureB.name, 'handR', 'torsoUpper'],
    [figureA.name, figureB.name, 'handL', 'torsoUpper'],
    [figureA.name, figureB.name, 'handR', 'torsoLower'],
    [figureA.name, figureB.name, 'handL', 'torsoLower'],
    [figureA.name, figureB.name, 'forearmR', 'torsoUpper'],
    [figureA.name, figureB.name, 'forearmL', 'torsoUpper'],
    [figureA.name, figureB.name, 'forearmR', 'torsoLower'],
    [figureA.name, figureB.name, 'forearmL', 'torsoLower'],
    [figureA.name, figureB.name, 'torsoUpper', 'handR'],
    [figureA.name, figureB.name, 'torsoUpper', 'handL'],
    [figureA.name, figureB.name, 'torsoLower', 'handR'],
    [figureA.name, figureB.name, 'torsoLower', 'handL'],
  ];

  // Explicit <= 10 mm soft hug press accept list for `auditBodies()` (ZERO arm-through-arm allowed!).
  const softPressAccept = hugPlan?.softPressAccept || [];

  const contacts = {
    active: true,
    kind: 'hug',
    interChestXZ: chestXZ,
    minChestReq,
    headDist,
    minHeadReq,
    minElbowEllipseQ: minElbowQ,
    holdDuration: beats.holdDur,
    duration: beats.totalDur,
    wrapA,
    wrapB,
    softPressAccept,
    allow,
  };
  poseA.contacts = contacts;
  poseB.contacts = contacts;
  return { poseA, poseB, contacts };
}

/**
 * Plans dressed-body, skull/hair, and zero arm-through-arm hug parameters once per figure pair
 * and base placement, cached weakly for O(1) seek-safe frame evaluation.
 */
function planHugClearance(figureA, figureB, baseA, baseB, opts) {
  const needsSolve = Boolean(
    isRelaxedArm(figureA) ||
    isRelaxedArm(figureB) ||
    figureA.hands?.[0]?.articulated ||
    figureB.hands?.[0]?.articulated,
  );
  if (!needsSolve) return null;

  const map = getPairCacheMap(figureA, figureB);
  const key = [
    'hug',
    baseA.root.x.toFixed(4), baseA.root.z.toFixed(4), (baseA.root.yaw || 0).toFixed(3), baseA.hips.dy.toFixed(4),
    baseB.root.x.toFixed(4), baseB.root.z.toFixed(4), (baseB.root.yaw || 0).toFixed(3), baseB.hips.dy.toFixed(4),
    (opts.headSide ?? 1) >= 0 ? 1 : -1,
    opts.wrap || '',
    (opts.holdDuration ?? 3.0).toFixed(2),
    (opts.duration ?? 0).toFixed(2),
  ].join('|');
  if (map.has(key)) return map.get(key);

  const sA = figureA.dims.scale;
  const sB = figureB.dims.scale;
  const dh = figureA.dims.height - figureB.dims.height;
  const heightAsym = Math.abs(dh) > 0.08;
  const forceDiag = opts.wrap === 'diagonal';
  const wrapA = !forceDiag && heightAsym ? (dh > 0 ? ['over', 'over'] : ['under', 'under']) : ['over', 'under'];
  const wrapB = !forceDiag && heightAsym ? (dh < 0 ? ['over', 'over'] : ['under', 'under']) : ['over', 'under'];

  const savedA = figureA.pose;
  const savedB = figureB.pose;
  const plan = {
    extraChestGap: 0,
    extraRecoil: 0,
    extraHeadYaw: 0,
    extraHeadRoll: 0,
    armsA: [null, null],
    armsB: [null, null],
    softPressAccept: [],
  };

  const uProbe = [0.14, 0.23, 0.27, 0.34, 0.50, 0.59, 0.72, 0.838];
  const uFast = [0.27, 0.59, 0.838];

  restClothes([figureA, figureB], () => {
    const outA = bodyOutlineOf(figureA);
    const outB = bodyOutlineOf(figureB);

    // Step 1: Ensure dressed trunks press at most <= 6 mm (strictly inside <= 10 mm soft hug press)
    // and skulls/hair have ZERO penetration against partner head OR trunk at peak u = 0.50!
    for (let step = 0; step < 14; step++) {
      const r = evalHugCore(figureA, figureB, baseA, baseB, 0.50, opts, plan);
      figureA.applyPose(r.poseA);
      figureB.applyPose(r.poseB);
      outA.update(null, { unpressed: true });
      outB.update(null, { unpressed: true });
      const dTrunk = measureTrunkVsTrunkDepth(outA, outB);
      const dHead = measureHeadVsHeadDepth(figureA, figureB);
      const dHeadTrunk = Math.max(measureHeadVsOutlineDepth(figureA, outB), measureHeadVsOutlineDepth(figureB, outA));
      let changed = false;
      if (dTrunk > 0.005) {
        plan.extraChestGap += Math.max(0.008, dTrunk - 0.003);
        changed = true;
      }
      if (dHead > -0.005 || dHeadTrunk > -0.006) {
        if (plan.extraHeadRoll < 0.18) plan.extraHeadRoll += 0.035;
        if (plan.extraHeadYaw < 0.14) plan.extraHeadYaw += 0.025;
        plan.extraChestGap += 0.010;
        changed = true;
      }
      if (!changed) break;
    }

    // Step 2: Sample exact dressed-back surface patches at peak u = 0.50 and initialize over-under tiers
    const rPeak0 = evalHugCore(figureA, figureB, baseA, baseB, 0.50, opts, plan);
    figureA.applyPose(rPeak0.poseA);
    figureB.applyPose(rPeak0.poseB);
    outA.update(null, { unpressed: true });
    outB.update(null, { unpressed: true });
    let peakFKA = evalPoseFK(figureA, rPeak0.poseA);
    let peakFKB = evalPoseFK(figureB, rPeak0.poseB);

    const makeBackPatch = (isA, idx, localY, theta) => {
      const side = idx ? 1 : -1;
      const sideOnPartner = -side;
      const pFK = isA ? peakFKB : peakFKA;
      const pOut = isA ? outB : outA;
      return findBackSurfaceLocal(pFK, pOut, localY, sideOnPartner, theta);
    };

    const initArm = (isA, idx, isOver) => {
      const fig = isA ? figureA : figureB;
      const rel = isRelaxedArm(fig);
      const localY = isOver ? 0.22 : -0.10;
      const theta = isOver ? 0.54 : 0.60;
      const surf = makeBackPatch(isA, idx, localY, theta);
      return {
        swivel: rel ? (isOver ? 0.44 : 0.10) : (isOver ? -0.96 : -0.70),
        localY,
        theta,
        palmOff: 0.015,
        backLocal: surf.backLocal,
        backNormLocal: surf.backNormLocal,
        bow: isOver ? 0.20 : 0.14,
        lift: isOver ? 0.20 : -0.07,
      };
    };
    for (let i = 0; i < 2; i++) {
      plan.armsA[i] = initArm(true, i, wrapA[i] === 'over');
      plan.armsB[i] = initArm(false, i, wrapB[i] === 'over');
    }

    // Step 3: Coordinate search per arm against BOTH dressed body outlines + ALL partner arms +
    // exact flush palm-on-back contact (<= 5 mm gap, flat fingertips) + ARM_POSTURE_LIMITS!
    const evalArmSet = (isA, idx, cand, phases = uProbe) => {
      const prev = isA ? plan.armsA[idx] : plan.armsB[idx];
      if (isA) plan.armsA[idx] = cand; else plan.armsB[idx] = cand;

      const me = isA ? figureA : figureB;
      const other = isA ? figureB : figureA;
      const ownOut = isA ? outA : outB;
      const otherOut = isA ? outB : outA;

      let maxOwn = -Infinity;
      let maxOther = -Infinity;
      let maxArmArm = -Infinity;
      let peakPalmGap = Infinity;
      let peakTipGap = Infinity;
      let maxPost = 0;
      let minQ = Infinity;

      for (let ui = 0; ui < phases.length; ui++) {
        const up = phases[ui];
        const r = evalHugCore(figureA, figureB, baseA, baseB, up, opts, plan);
        figureA.applyPose(r.poseA);
        figureB.applyPose(r.poseB);
        outA.update(null, { unpressed: true });
        outB.update(null, { unpressed: true });

        const dOwn = armDepth(me, idx, { outline: ownOut, includeHand: true, from06: false, signed: true, skipUpdate: true });
        if (dOwn > maxOwn) maxOwn = dOwn;

        const dOther = measureArmVsOtherOutline(me, idx, ownOut, otherOut, 0.005);
        if (dOther > maxOther) maxOther = dOther;

        if (Math.abs(up - 0.50) < 0.02 || Math.abs(up - 0.59) < 0.02) {
          const hs = measureHandToOutlineStats(me, idx, otherOut);
          if (hs.palmGap < peakPalmGap) peakPalmGap = hs.palmGap;
          if (hs.tipGap < peakTipGap) peakTipGap = hs.tipGap;
        }

        // Check against BOTH partner arms (and own opposite arm!)
        const dA0 = measureArmVsArmDepth(me, idx, ownOut, other, 0, otherOut, true);
        const dA1 = measureArmVsArmDepth(me, idx, ownOut, other, 1, otherOut, true);
        const dSelf = measureArmVsArmDepth(me, idx, ownOut, me, 1 - idx, ownOut, false);
        const dAA = Math.max(dA0, dA1, dSelf);
        if (dAA > maxArmArm) maxArmArm = dAA;

        // Arm posture check: enforce ARM_POSTURE_LIMITS (abduction <= 55, flexion <= 85, zero ELBOW_INSIDE/OUT/BEHIND)
        readArmPosture(me, idx, _postureTmp);
        let pp = 0;
        if (_postureTmp.inside > -0.002) pp += (_postureTmp.inside + 0.002) * 500;
        if (_postureTmp.drawnIn > 0.42 && _postureTmp.goesOut > 0.22) {
          pp += ((_postureTmp.drawnIn - 0.42) + (_postureTmp.goesOut - 0.22)) * 220;
        }
        if (_postureTmp.abduction > 49.0) pp += (_postureTmp.abduction - 49.0) * 100;
        if (_postureTmp.flexion > 81.5) pp += (_postureTmp.flexion - 81.5) * 100;
        if (_postureTmp.behind > 0.22) pp += (_postureTmp.behind - 0.22) * 300;
        const res = me.state.hands[idx]?.residual || 0;
        if (res > 0.0005) pp += (res - 0.0005) * 2000;
        if (pp > maxPost) maxPost = pp;
        if (r.contacts.minElbowEllipseQ < minQ) minQ = r.contacts.minElbowEllipseQ;
      }

      if (isA) plan.armsA[idx] = prev; else plan.armsB[idx] = prev;

      if (!Number.isFinite(peakPalmGap)) peakPalmGap = 0;
      if (!Number.isFinite(peakTipGap)) peakTipGap = 0;

      // Hard requirements:
      // - ZERO arm-through-arm collision (target <= -0.007)
      // - ZERO self-trunk penetration (target <= -0.004)
      // - Soft trunk/arm-on-back press <= 0.008 (strictly inside 10 mm accept)
      // - Flush flat palm on partner's back: palmGap <= 5 mm, tipGap <= 16 mm!
      const penAA = Math.max(0, maxArmArm + 0.007) * 45000;
      const penOwn = Math.max(0, maxOwn + 0.0045) * 25000;
      const penOther = Math.max(0, maxOther - 0.0065) * 42000;
      const penPalm = Math.max(0, peakPalmGap - 0.0045) * 38000;
      const penTip = Math.max(0, peakTipGap - 0.016) * 9000;
      const penQ = Math.max(0, 1.00 - minQ) * 1500;
      const styleCost = Math.max(0, cand.theta - 0.65) * 6 + Math.max(0, cand.bow - 0.20) * 8;
      const cost = penAA + penOwn + penOther + penPalm + penTip + penQ + maxPost + styleCost;
      const clean =
        maxArmArm <= -0.006 &&
        maxOwn <= -0.004 &&
        maxOther <= 0.007 &&
        peakPalmGap <= 0.0048 &&
        peakTipGap <= 0.018 &&
        minQ >= 0.995 &&
        maxPost <= 1e-4;
      return { cost, clean, maxOwn, maxOther, maxArmArm, peakPalmGap };
    };

    // Up to 3 alternating rounds so A's arms and B's arms settle cleanly around each other's tiers
    for (let round = 0; round < 3; round++) {
      let roundWorstAA = -Infinity;
      const surfCache = new Map();
      const getSurf = (isA, idx, ly, th) => {
        const k = `${isA ? 1 : 0}|${idx}|${ly.toFixed(3)}|${th.toFixed(3)}`;
        let v = surfCache.get(k);
        if (!v) { v = makeBackPatch(isA, idx, ly, th); surfCache.set(k, v); }
        return v;
      };

      for (const isA of [true, false]) {
        const me = isA ? figureA : figureB;
        const rel = isRelaxedArm(me);
        const wrap = isA ? wrapA : wrapB;
        const swGrid = rel ? [-0.06, 0.12, 0.26, 0.38, 0.52, 0.68] : [-0.52, -0.72, -0.92, -1.12, -1.28];

        for (let idx = 0; idx < 2; idx++) {
          const isOver = wrap[idx] === 'over';
          let bestCand = isA ? plan.armsA[idx] : plan.armsB[idx];
          let bestEv = evalArmSet(isA, idx, bestCand, uProbe);
          if (bestEv.clean) {
            roundWorstAA = Math.max(roundWorstAA, bestEv.maxArmArm);
            continue;
          }

          const yGrid = isOver ? [0.16, 0.21, 0.26] : [-0.02, -0.07, -0.12];
          const thGrid = isOver ? [0.34, 0.50, 0.66] : [0.42, 0.60, 0.78, 0.96];
          const bowGrid = isOver ? [0.14, 0.20, 0.26] : [0.14, 0.20, 0.28];
          const liftGrid = isOver ? [0.14, 0.20, 0.26] : [-0.06, -0.11];

          for (const localY of yGrid) {
            for (const theta of thGrid) {
              const surf = getSurf(isA, idx, localY, theta);
              for (const sw of swGrid) {
                // Bisect `palmOff` directly at u = 0.50 so palm sits flush (0..3 mm gap, <= 4 mm press) on dressed back!
                const otherOut = isA ? outB : outA;
                const meFig = isA ? figureA : figureB;
                const prevArm = isA ? plan.armsA[idx] : plan.armsB[idx];
                let lo = -0.032, hi = 0.072;
                const baseC = {
                  swivel: sw,
                  localY,
                  theta,
                  palmOff: 0.015,
                  backLocal: surf.backLocal,
                  backNormLocal: surf.backNormLocal,
                  bow: bestCand.bow,
                  lift: bestCand.lift,
                };
                for (let k = 0; k < 8; k++) {
                  const mid = 0.5 * (lo + hi);
                  baseC.palmOff = mid;
                  if (isA) plan.armsA[idx] = baseC; else plan.armsB[idx] = baseC;
                  const rp = evalHugCore(figureA, figureB, baseA, baseB, 0.50, opts, plan);
                  figureA.applyPose(rp.poseA);
                  figureB.applyPose(rp.poseB);
                  otherOut.update(null, { unpressed: true });
                  const hs = measureHandToOutlineStats(meFig, idx, otherOut);
                  // Target maxD === -0.0010 (1.0 mm crisp flush contact, 0 mm press!)
                  if (hs.maxD > -0.0010) lo = mid;
                  else hi = mid;
                }
                if (isA) plan.armsA[idx] = prevArm; else plan.armsB[idx] = prevArm;
                const cand = { ...baseC, palmOff: hi };
                const evFast = evalArmSet(isA, idx, cand, uFast);
                if (evFast.cost < bestEv.cost + 15) {
                  const ev = evalArmSet(isA, idx, cand, uProbe);
                  if (ev.cost < bestEv.cost) {
                    bestEv = ev;
                    bestCand = cand;
                  }
                }
              }
              if (bestEv.clean) break;
            }
            if (bestEv.clean) break;
          }
          if (!bestEv.clean) {
            for (const lift of liftGrid) {
              for (const bow of bowGrid) {
                const cand = { ...bestCand, bow, lift };
                const evFast = evalArmSet(isA, idx, cand, uFast);
                if (evFast.cost < bestEv.cost + 12) {
                  const ev = evalArmSet(isA, idx, cand, uProbe);
                  if (ev.cost < bestEv.cost) {
                    bestEv = ev;
                    bestCand = cand;
                  }
                }
              }
              if (bestEv.clean) break;
            }
          }
          if (isA) plan.armsA[idx] = bestCand; else plan.armsB[idx] = bestCand;
          roundWorstAA = Math.max(roundWorstAA, bestEv.maxArmArm);
        }
      }
      if (roundWorstAA <= -0.006) break;
      if (round < 2 && roundWorstAA > -0.005) {
        plan.extraChestGap += Math.min(0.022, Math.max(0.010, roundWorstAA + 0.012));
        const rUp = evalHugCore(figureA, figureB, baseA, baseB, 0.50, opts, plan);
        figureA.applyPose(rUp.poseA);
        figureB.applyPose(rUp.poseB);
        outA.update(null, { unpressed: true });
        outB.update(null, { unpressed: true });
        peakFKA = evalPoseFK(figureA, rUp.poseA);
        peakFKB = evalPoseFK(figureB, rUp.poseB);
      }
    }

    // Standard explicit soft-press accept specification (<= 10 mm trunk/arm-on-back ONLY; NEVER arm-through-arm!)
    const nA = figureA.name, nB = figureB.name;
    plan.softPressAccept = Object.freeze([
      Object.freeze({ who: nA, part: 'trunk', with: `${nB}.trunk`, depth: 0.010, why: 'soft chest-to-chest press during embrace' }),
      Object.freeze({ who: nA, part: 'forearmR', with: `${nB}.trunk`, depth: 0.010, why: 'soft forearm wrap against partner back during embrace' }),
      Object.freeze({ who: nA, part: 'forearmL', with: `${nB}.trunk`, depth: 0.010, why: 'soft forearm wrap against partner back during embrace' }),
      Object.freeze({ who: nA, part: 'handR', with: `${nB}.trunk`, depth: 0.010, why: 'flat palm resting flush on partner back during embrace' }),
      Object.freeze({ who: nA, part: 'handL', with: `${nB}.trunk`, depth: 0.010, why: 'flat palm resting flush on partner back during embrace' }),
      Object.freeze({ who: nB, part: 'forearmR', with: `${nA}.trunk`, depth: 0.010, why: 'soft forearm wrap against partner back during embrace' }),
      Object.freeze({ who: nB, part: 'forearmL', with: `${nA}.trunk`, depth: 0.010, why: 'soft forearm wrap against partner back during embrace' }),
      Object.freeze({ who: nB, part: 'handR', with: `${nA}.trunk`, depth: 0.010, why: 'flat palm resting flush on partner back during embrace' }),
      Object.freeze({ who: nB, part: 'handL', with: `${nA}.trunk`, depth: 0.010, why: 'flat palm resting flush on partner back during embrace' }),
    ]);
  });

  if (savedA) { figureA.applyPose(savedA); figureA.root.updateMatrixWorld(true); }
  if (savedB) { figureB.applyPose(savedB); figureB.root.updateMatrixWorld(true); }

  if (map.size > 32) map.clear();
  map.set(key, plan);
  return plan;
}

/**
 * Interpersonal Hug (`poseHug`):
 * - Real-life over-under arm tiering (decided once and kept; diagonal for matched height,
 *   taller over-shoulder / shorter under-arm for asymmetric heights > 8 cm).
 * - 5-beat flow: open-arm approach -> first contact -> press -> configurable hold (default 3.0 s)
 *   -> staged release (heads pull back first, then trunks, then hands outward).
 * - Solved against BOTH dressed body outlines and all 4 arms: zero arm-through-arm collision,
 *   zero skull/hair collision, flat palms flush on partner's back (<= 10 mm soft trunk/back press).
 */
export function poseHug(figureA, figureB, baseA, baseB, u, opts = {}) {
  const uc = clamp(Number.isFinite(u) ? u : 0, 0, 1);
  if (uc <= 0 || uc >= 1) {
    const poseA = clonePose(baseA);
    const poseB = clonePose(baseB);
    const sA = figureA.dims.scale;
    const sB = figureB.dims.scale;
    const minChestReq = TORSO_AZ * (sA + sB) + 0.015;
    const minHeadReq = HEAD_MEAN_R * (sA + sB) + 0.010;
    const fkA0 = evalPoseFK(figureA, poseA);
    const fkB0 = evalPoseFK(figureB, poseB);
    const chestXZ = Math.hypot(fkB0.chestStagePos.x - fkA0.chestStagePos.x, fkB0.chestStagePos.z - fkA0.chestStagePos.z);
    const headDist = fkA0.headStagePos.distanceTo(fkB0.headStagePos);
    const beats = hugPhaseWeights(0, opts);
    const contacts = {
      active: false,
      kind: 'hug',
      interChestXZ: chestXZ,
      minChestReq,
      headDist,
      minHeadReq,
      holdDuration: beats.holdDur,
      duration: beats.totalDur,
      allow: [],
    };
    poseA.contacts = contacts;
    poseB.contacts = contacts;
    return { poseA, poseB, contacts };
  }
  const hugPlan = planHugClearance(figureA, figureB, baseA, baseB, opts);
  return evalHugCore(figureA, figureB, baseA, baseB, uc, opts, hugPlan);
}

function evalKissCore(figureA, figureB, baseA, baseB, uc, opts, kissPlan) {
  const poseA = clonePose(baseA);
  const poseB = clonePose(baseB);

  const sA = figureA.dims.scale;
  const sB = figureB.dims.scale;
  const torsoDepthA = TORSO_AZ * sA;
  const torsoDepthB = TORSO_AZ * sB;
  const minChestReq = torsoDepthA + torsoDepthB + 0.025;
  const minSkullReq = 0.100 * (sA + sB);

  // Smooth C2 envelope peaking cleanly at u = 0.60 (hold plateau [0.46, 0.62], generous release [0.62, 1.0])
  const wKiss = smoothTrap(uc, 0.0, 0.46, 0.62, 1.0);
  const wHands = smoothTrap(uc, 0.0, 0.44, 0.61, 1.0);
  const tiltSign = (opts.tiltSign ?? 1) >= 0 ? 1 : -1;

  // Same-sign local yaw (0.25 rad in [0.22, 0.35]) & roll (~14 deg = 0.244 rad) -> opposite world tilts!
  const localYaw = clamp((opts.headYaw ?? 0.25) + (kissPlan?.extraHeadYaw || 0), 0.22, 0.35) * tiltSign;
  const localRoll = ((opts.headRoll ?? (14 * pi) / 180) + (kissPlan?.extraHeadRoll || 0)) * tiltSign;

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
  const rightX = dirZ;
  const rightZ = -dirX;

  const idealYawA = Math.atan2(dirX, dirZ);
  const idealYawB = Math.atan2(-dirX, -dirZ);
  const baseAlignA = clamp(wrapAngle(idealYawA - (baseA.root.yaw || 0)), -0.35, 0.35);
  const baseAlignB = clamp(wrapAngle(idealYawB - (baseB.root.yaw || 0)), -0.35, 0.35);

  const isSeatedA = baseA.hips.dy < figureA.dims.hipStand * 0.82;
  const isSeatedB = baseB.hips.dy < figureB.dims.hipStand * 0.82;

  const peakA = clonePose(baseA);
  const peakB = clonePose(baseB);
  const fkBaseA = evalPoseFK(figureA, baseA);
  const fkBaseB = evalPoseFK(figureB, baseB);
  const fkA = evalPoseFK(figureA, peakA);
  const fkB = evalPoseFK(figureB, peakB);

  const hA = figureA.dims.height;
  const hB = figureB.dims.height;
  const dh = hA - hB;

  let spPitchA = clamp(0.14 + Math.max(0, dh) * 0.90, 0.02, 0.56);
  let spPitchB = clamp(0.14 + Math.max(0, -dh) * 0.90, 0.02, 0.56);
  let hdPitchA = dh > 0.06 ? -0.05 : dh < -0.06 ? -0.28 : -0.16;
  let hdPitchB = dh < -0.06 ? -0.05 : dh > 0.06 ? -0.28 : -0.16;
  let hipDropA = !isSeatedA && dh > 0.06 ? clamp(dh * 0.42, 0, 0.22 * sA) : 0;
  let hipDropB = !isSeatedB && dh < -0.06 ? clamp(-dh * 0.42, 0, 0.22 * sB) : 0;
  let hipLiftA = !isSeatedA && dh < -0.06 ? 0.008 * sA : 0;
  let hipLiftB = !isSeatedB && dh > 0.06 ? 0.008 * sB : 0;
  let hipDzA = isSeatedA ? 0.015 * sA : clamp((dist0 - 0.38) * 0.22, -0.03 * sA, 0.055 * sA);
  let hipDzB = isSeatedB ? 0.015 * sB : clamp((dist0 - 0.38) * 0.22, -0.03 * sB, 0.055 * sB);
  let spYawA = baseAlignA;
  let spYawB = baseAlignB;
  let hipDxA = 0;
  let hipDxB = 0;

  const evalPeak = () => {
    peakA.hips.dx = (baseA.hips.dx || 0) + hipDxA;
    peakA.hips.dz = (baseA.hips.dz || 0) + hipDzA;
    peakA.hips.dy = baseA.hips.dy - hipDropA + hipLiftA;
    clampHipHeightForFeet(figureA, peakA);

    peakB.hips.dx = (baseB.hips.dx || 0) + hipDxB;
    peakB.hips.dz = (baseB.hips.dz || 0) + hipDzB;
    peakB.hips.dy = baseB.hips.dy - hipDropB + hipLiftB;
    clampHipHeightForFeet(figureB, peakB);

    peakA.chestLift = (baseA.chestLift || 0) + (dh < -0.06 ? 0.018 * sA : 0.006 * sA);
    peakB.chestLift = (baseB.chestLift || 0) + (dh > 0.06 ? 0.018 * sB : 0.006 * sB);

    peakA.spine.pitch = (baseA.spine.pitch || 0) + spPitchA;
    peakA.spine.yaw = (baseA.spine.yaw || 0) + spYawA;
    peakA.spine.roll = (baseA.spine.roll || 0) + 0.03 * tiltSign;
    peakA.head.pitch = (baseA.head.pitch || 0) + hdPitchA;
    peakA.head.yaw = (baseA.head.yaw || 0) + localYaw;
    peakA.head.roll = (baseA.head.roll || 0) + localRoll;
    peakA.spineDistribution = buildSpineDist(peakA.spine, baseA);

    peakB.spine.pitch = (baseB.spine.pitch || 0) + spPitchB;
    peakB.spine.yaw = (baseB.spine.yaw || 0) + spYawB;
    peakB.spine.roll = (baseB.spine.roll || 0) + 0.03 * tiltSign;
    peakB.head.pitch = (baseB.head.pitch || 0) + hdPitchB;
    peakB.head.yaw = (baseB.head.yaw || 0) + localYaw;
    peakB.head.roll = (baseB.head.roll || 0) + localRoll;
    peakB.spineDistribution = buildSpineDist(peakB.spine, baseB);

    evalPoseFK(figureA, peakA, fkA);
    evalPoseFK(figureB, peakB, fkB);
  };

  const chestTarget = minChestReq + 0.005 + (kissPlan?.extraChestGap || 0);
  for (let it = 0; it < 16; it++) {
    evalPeak();
    const diffX = fkB.lipStagePos.x - fkA.lipStagePos.x;
    const diffY = fkB.lipStagePos.y - fkA.lipStagePos.y;
    const diffZ = fkB.lipStagePos.z - fkA.lipStagePos.z;
    const errAlong = diffX * dirX + diffZ * dirZ;
    const errLat = diffX * rightX + diffZ * rightZ;

    if (Math.abs(diffY) > 0.0004) {
      if (diffY > 0) {
        if (!isSeatedB && hipDropB < 0.25 * sB) {
          hipDropB = clamp(hipDropB + diffY * 0.72, 0, 0.25 * sB);
        }
        hdPitchA = clamp(hdPitchA - diffY * 1.1, -0.38, 0.12);
        hdPitchB = clamp(hdPitchB + diffY * 0.75, -0.32, 0.18);
        if (Math.abs(diffY) > 0.015) {
          spPitchB = clamp(spPitchB + diffY * 0.55, -0.06, 0.62);
        }
      } else {
        const ady = -diffY;
        if (!isSeatedA && hipDropA < 0.25 * sA) {
          hipDropA = clamp(hipDropA + ady * 0.72, 0, 0.25 * sA);
        }
        hdPitchB = clamp(hdPitchB - ady * 1.1, -0.38, 0.12);
        hdPitchA = clamp(hdPitchA + ady * 0.75, -0.32, 0.18);
        if (ady > 0.015) {
          spPitchA = clamp(spPitchA + ady * 0.55, -0.06, 0.62);
        }
      }
    }

    const curChestXZ = Math.hypot(
      fkB.chestStagePos.x - fkA.chestStagePos.x,
      fkB.chestStagePos.z - fkA.chestStagePos.z,
    );
    if (curChestXZ < chestTarget) {
      const pushBack = (chestTarget - curChestXZ) * 0.55;
      hipDzA = clamp(hipDzA - pushBack, -0.06 * sA, 0.06 * sA);
      hipDzB = clamp(hipDzB - pushBack, -0.06 * sB, 0.06 * sB);
    }
    if (Math.abs(errAlong) > 0.0004) {
      const dPitch = clamp(errAlong * 0.62, -0.08, 0.08);
      spPitchA = clamp(spPitchA + dPitch, -0.08, 0.62);
      spPitchB = clamp(spPitchB + dPitch, -0.08, 0.62);
      hdPitchA = clamp(hdPitchA - dPitch * 0.55, -0.38, 0.16);
      hdPitchB = clamp(hdPitchB - dPitch * 0.55, -0.38, 0.16);
      if (errAlong > 0.015 && curChestXZ > chestTarget + 0.025) {
        const dHip = clamp(errAlong * 0.18, 0, 0.02);
        if (!isSeatedA) hipDzA = clamp(hipDzA + dHip, -0.06 * sA, 0.065 * sA);
        if (!isSeatedB) hipDzB = clamp(hipDzB + dHip, -0.06 * sB, 0.065 * sB);
      } else if (errAlong < -0.005) {
        const dHip = clamp(-errAlong * 0.20, 0, 0.02);
        if (!isSeatedA) hipDzA = clamp(hipDzA - dHip, -0.06 * sA, 0.065 * sA);
        if (!isSeatedB) hipDzB = clamp(hipDzB - dHip, -0.06 * sB, 0.065 * sB);
      }
    }

    if (Math.abs(errLat) > 0.0004) {
      const latStep = clamp(errLat * 0.35, -0.015, 0.015);
      const lxA = Math.cos(baseA.root.yaw || 0);
      const lzA = -Math.sin(baseA.root.yaw || 0);
      const signA = lxA * rightX + lzA * rightZ >= 0 ? 1 : -1;
      const lxB = Math.cos(baseB.root.yaw || 0);
      const lzB = -Math.sin(baseB.root.yaw || 0);
      const signB = lxB * rightX + lzB * rightZ >= 0 ? 1 : -1;
      hipDxA = clamp(hipDxA + signA * latStep * 0.5, -0.045 * sA, 0.045 * sA);
      hipDxB = clamp(hipDxB - signB * latStep * 0.5, -0.045 * sB, 0.045 * sB);
      spYawA = clamp(spYawA - signA * latStep * 1.1, baseAlignA - 0.25, baseAlignA + 0.25);
      spYawB = clamp(spYawB + signB * latStep * 1.1, baseAlignB - 0.25, baseAlignB + 0.25);
    }

    const curSkull = fkA.headStagePos.distanceTo(fkB.headStagePos);
    if (curSkull < minSkullReq + 0.005) {
      hdPitchA = clamp(hdPitchA - 0.04, -0.40, 0.12);
      hdPitchB = clamp(hdPitchB - 0.04, -0.40, 0.12);
    }
  }
  evalPeak();

  for (let k = 0; k < 6 && fkA.headStagePos.distanceTo(fkB.headStagePos) < minSkullReq + 0.003; k++) {
    hdPitchA = clamp(hdPitchA - 0.03, -0.42, 0.10);
    hdPitchB = clamp(hdPitchB - 0.03, -0.42, 0.10);
    spPitchA -= 0.005;
    spPitchB -= 0.005;
    evalPeak();
  }

  poseA.hips.dx = lerp(baseA.hips.dx || 0, peakA.hips.dx, wKiss);
  poseA.hips.dy = lerp(baseA.hips.dy, peakA.hips.dy, wKiss);
  poseA.hips.dz = lerp(baseA.hips.dz || 0, peakA.hips.dz, wKiss);
  clampHipHeightForFeet(figureA, poseA);

  poseB.hips.dx = lerp(baseB.hips.dx || 0, peakB.hips.dx, wKiss);
  poseB.hips.dy = lerp(baseB.hips.dy, peakB.hips.dy, wKiss);
  poseB.hips.dz = lerp(baseB.hips.dz || 0, peakB.hips.dz, wKiss);
  clampHipHeightForFeet(figureB, poseB);

  poseA.chestLift = lerp(baseA.chestLift || 0, peakA.chestLift, wKiss);
  poseB.chestLift = lerp(baseB.chestLift || 0, peakB.chestLift, wKiss);

  for (const key of ['pitch', 'yaw', 'roll']) {
    poseA.spine[key] = lerp(baseA.spine[key] || 0, peakA.spine[key], wKiss);
    poseA.head[key] = lerp(baseA.head[key] || 0, peakA.head[key], wKiss);
    poseB.spine[key] = lerp(baseB.spine[key] || 0, peakB.spine[key], wKiss);
    poseB.head[key] = lerp(baseB.head[key] || 0, peakB.head[key], wKiss);
  }
  poseA.spineDistribution = buildSpineDist(poseA.spine, baseA);
  poseB.spineDistribution = buildSpineDist(poseB.spine, baseB);

  const curFKA = evalPoseFK(figureA, poseA);
  const curFKB = evalPoseFK(figureB, poseB);

  // Cheek hand (A's cheekHand, default 0 = right): cups B's cheek, separated above B's opposing waist arm!
  const cheekHand = opts.cheekHand ?? 0;
  const cheekSideOnB = cheekHand === 0 ? 1 : -1;
  const cp = kissPlan?.armsA?.[cheekHand] || null;
  const cheekPad = cp?.padM ?? 0.012;
  const cheekLocal = _v0.set(cheekSideOnB * (SKULL_RX + cheekPad), -0.022 + (cp?.yOff || 0), 0.036 + (cp?.zOff || 0));
  const cheekStage = cheekLocal.clone().applyMatrix4(curFKB.headStageMat);
  const cheekTarget = ensureOutsideSkull([cheekStage.x, cheekStage.y, cheekStage.z], figureB, curFKB, cheekPad * sB);
  const cheekClamped = clampHandTargetToReach(cheekTarget, curFKA.shoulderStage[cheekHand], figureA.dims.armReach, 0.90, 0.20);
  const cheekFromPos = !isSeatedA
    ? [
        baseA.hands[cheekHand].pos[0] + (curFKA.shoulderStage[cheekHand].x - fkBaseA.shoulderStage[cheekHand].x),
        baseA.hands[cheekHand].pos[1] + (curFKA.shoulderStage[cheekHand].y - fkBaseA.shoulderStage[cheekHand].y),
        baseA.hands[cheekHand].pos[2] + (curFKA.shoulderStage[cheekHand].z - fkBaseA.shoulderStage[cheekHand].z),
      ]
    : baseA.hands[cheekHand].pos;
  const cheekArc = blendHandArc(cheekFromPos, cheekClamped, curFKA.shoulderStage[cheekHand], wHands, sA, {
    bow: cp?.bow ?? 0.09,
    lift: cp?.lift ?? 0.015,
    rootYaw: baseA.root.yaw || 0,
    side: cheekHand ? 1 : -1,
    nearExtended: !isSeatedA,
    maxReach: figureA.dims.armReach * 0.94,
  });
  const cheekSafe = ensureOutsideSkull(cheekArc, figureB, curFKB, cheekPad * sB);
  _v1.set(cheekSafe[0] - curFKB.headStagePos.x, cheekSafe[1] - curFKB.headStagePos.y, cheekSafe[2] - curFKB.headStagePos.z).normalize();
  _v2.set(0, 1, -0.25).transformDirection(curFKB.headStageMat).normalize();
  if (cp?.tilt) _v2.addScaledVector(_v1, cp.tilt).normalize();
  const cheekQuat = buildPalmQuat(_v1, _v2);
  const relaxedA = isRelaxedArm(figureA);
  const nomCheekSw = lerp(
    baseA.hands[cheekHand].swivel ?? (figureA.standingSwivel ?? -0.72),
    cp?.swivel ?? (relaxedA ? 0.34 : -0.82),
    wHands,
  );
  let cheekSwivel = nomCheekSw;
  if (!cp) {
    const cheekSwivelRes = bisectElbowSwivelOutsideTorso(
      figureA,
      curFKA,
      cheekHand,
      cheekSafe,
      nomCheekSw,
      lerp(baseA.hands[cheekHand].roll ?? -1.32, -1.65, wHands),
      blendHandShape(baseA.hands[cheekHand].shape, GESTURE_HAND_SHAPES.cheek_cup, wHands),
      baseA.hands[cheekHand].floor,
      figureB,
      curFKB,
      { armPad: 0.044, targetQ: 1.03 },
    );
    cheekSwivel = lerp(nomCheekSw, cheekSwivelRes.swivel, glide(0, 0.14, wHands));
  }
  poseA.hands[cheekHand] = {
    ...baseA.hands[cheekHand],
    pos: cheekSafe,
    quat: cheekQuat,
    hold: 0.90 * glide(0.2, 1, wHands),
    swivel: cheekSwivel,
    roll: lerp(baseA.hands[cheekHand].roll ?? -1.32, -1.65, wHands),
    shape: blendHandShape(baseA.hands[cheekHand].shape, GESTURE_HAND_SHAPES.cheek_cup, wHands),
  };

  const placeWaistHand = (meFig, myBase, myPose, myBaseFK, myFK, handIdx, partnerFig, partnerFK, wp) => {
    const sMe = meFig.dims.scale;
    const sP = partnerFig.dims.scale;
    const side = handIdx ? 1 : -1;
    const sideOnP = -side;
    const padM = wp?.padM ?? 0.026;
    const localY = wp?.localY ?? -0.02;
    const th = wp?.th ?? 1.25;
    const aX = TORSO_AX * partnerFig.build + padM / sP;
    const aZ = TORSO_AZ + padM / sP;
    _v0.set(sideOnP * aX * Math.sin(th), localY, aZ * Math.cos(th)).applyMatrix4(partnerFK.thoraxStageMat);
    const waistPt = clampHandTargetToReach([_v0.x, _v0.y, _v0.z], myFK.shoulderStage[handIdx], meFig.dims.armReach, 0.90, 0.20);
    const fromH = myBase.hands[handIdx];
    const nearExtMe = myBase.hips.dy >= meFig.dims.hipStand * 0.82;
    const sh = myFK.shoulderStage[handIdx];
    const sh0 = myBaseFK.shoulderStage[handIdx];
    const fromPos = nearExtMe
      ? [fromH.pos[0] + (sh.x - sh0.x), fromH.pos[1] + (sh.y - sh0.y), fromH.pos[2] + (sh.z - sh0.z)]
      : fromH.pos;
    const handPos = blendHandArc(fromPos, waistPt, sh, wHands, sMe, {
      bow: wp?.bow ?? 0.075,
      lift: wp?.lift ?? 0.02,
      rootYaw: myBase.root.yaw || 0,
      side,
      nearExtended: nearExtMe,
      maxReach: meFig.dims.armReach * 0.94,
    });
    const rel = isRelaxedArm(meFig);
    const nomSw = lerp(fromH.swivel ?? (meFig.standingSwivel ?? -0.72), wp?.swivel ?? (rel ? 0.22 : -0.76), wHands);
    const roll = lerp(fromH.roll ?? -1.32, -1.42, wHands);
    const shp = blendHandShape(fromH.shape, GESTURE_HAND_SHAPES.back_rest, wHands);
    let effSw = nomSw;
    if (!wp) {
      const swRes = bisectElbowSwivelOutsideTorso(
        meFig,
        myFK,
        handIdx,
        handPos,
        nomSw,
        roll,
        shp,
        fromH.floor,
        partnerFig,
        partnerFK,
        { armPad: 0.044, targetQ: 1.03 },
      );
      effSw = lerp(nomSw, swRes.swivel, glide(0, 0.14, wHands));
    }
    myPose.hands[handIdx] = {
      ...fromH,
      pos: handPos,
      swivel: effSw,
      roll,
      shape: shp,
    };
  };

  placeWaistHand(figureA, baseA, poseA, fkBaseA, curFKA, 1 - cheekHand, figureB, curFKB, kissPlan?.armsA?.[1 - cheekHand]);
  placeWaistHand(figureB, baseB, poseB, fkBaseB, curFKB, 0, figureA, curFKA, kissPlan?.armsB?.[0]);
  placeWaistHand(figureB, baseB, poseB, fkBaseB, curFKB, 1, figureA, curFKA, kissPlan?.armsB?.[1]);

  const lipDist = curFKA.lipStagePos.distanceTo(curFKB.lipStagePos);
  const skullDist = curFKA.headStagePos.distanceTo(curFKB.headStagePos);
  const interChestXZ = Math.hypot(
    curFKB.chestStagePos.x - curFKA.chestStagePos.x,
    curFKB.chestStagePos.z - curFKA.chestStagePos.z,
  );
  const cheekClearance = skullSignedDistance(_v0.set(cheekSafe[0], cheekSafe[1], cheekSafe[2]), figureB, curFKB);

  const allow = [
    [figureA.name, figureB.name, 'head', 'head'],
    [figureA.name, figureB.name, cheekHand ? 'handL' : 'handR', 'head'],
    [figureA.name, figureB.name, cheekHand ? 'handR' : 'handL', 'torsoLower'],
    [figureA.name, figureB.name, 'torsoLower', 'handR'],
    [figureA.name, figureB.name, 'torsoLower', 'handL'],
  ];

  const contacts = {
    active: true,
    kind: 'kiss',
    lipDist,
    skullDist,
    minSkullReq,
    interChestXZ,
    minChestReq,
    cheekClearance,
    lipPosA: [curFKA.lipStagePos.x, curFKA.lipStagePos.y, curFKA.lipStagePos.z],
    lipPosB: [curFKB.lipStagePos.x, curFKB.lipStagePos.y, curFKB.lipStagePos.z],
    allow,
  };
  poseA.contacts = contacts;
  poseB.contacts = contacts;
  return { poseA, poseB, contacts };
}

function planKissClearance(figureA, figureB, baseA, baseB, opts) {
  const needsSolve = Boolean(
    isRelaxedArm(figureA) ||
    isRelaxedArm(figureB) ||
    figureA.hands?.[0]?.articulated ||
    figureB.hands?.[0]?.articulated,
  );
  if (!needsSolve) return null;

  const map = getPairCacheMap(figureA, figureB);
  const cheekHand = opts.cheekHand ?? 0;
  const key = [
    'kiss',
    baseA.root.x.toFixed(4), baseA.root.z.toFixed(4), (baseA.root.yaw || 0).toFixed(3), baseA.hips.dy.toFixed(4),
    baseB.root.x.toFixed(4), baseB.root.z.toFixed(4), (baseB.root.yaw || 0).toFixed(3), baseB.hips.dy.toFixed(4),
    cheekHand, (opts.tiltSign ?? 1) >= 0 ? 1 : -1,
  ].join('|');
  if (map.has(key)) return map.get(key);

  const savedA = figureA.pose;
  const savedB = figureB.pose;
  const relA = isRelaxedArm(figureA);
  const relB = isRelaxedArm(figureB);
  const padB = (figureB.coat === 'overcoat' ? 0.068 : figureB.coat === 'jacket' ? 0.052 : 0.040) * figureB.dims.scale;
  const padA = (figureA.coat === 'overcoat' ? 0.068 : figureA.coat === 'jacket' ? 0.052 : 0.040) * figureA.dims.scale;

  // Separate cheek arm (HIGH & WIDE) from opposing waist arm (LOW & TUCKED), and diagonal over-under on the other side!
  const plan = {
    extraChestGap: 0,
    extraHeadYaw: 0,
    extraHeadRoll: 0,
    armsA: [null, null],
    armsB: [null, null],
  };
  plan.armsA[cheekHand] = { swivel: relA ? 0.42 : -0.82, padM: 0.036, yOff: -0.030, zOff: 0.016, tilt: 0.36, bow: 0.24, lift: 0.12 };
  plan.armsA[1 - cheekHand] = { swivel: relA ? 0.28 : -0.78, padM: padB, localY: 0.06, th: 1.48, bow: 0.22, lift: 0.09 };
  // Both of B's waist hands stay LOW on A's outer hips so they pass strictly underneath A's higher arms!
  plan.armsB[1 - cheekHand] = { swivel: relB ? 0.14 : -0.72, padM: padA, localY: -0.22, th: 1.56, bow: 0.08, lift: -0.07 };
  plan.armsB[cheekHand] = { swivel: relB ? 0.14 : -0.72, padM: padA, localY: -0.22, th: 1.56, bow: 0.08, lift: -0.07 };

  const uProbe = [0.14, 0.24, 0.38, 0.56, 0.78, 0.88];

  restClothes([figureA, figureB], () => {
    const outA = bodyOutlineOf(figureA);
    const outB = bodyOutlineOf(figureB);

    // Ensure tilted heads/hair never clip into each other while keeping lips meeting cleanly (<= 6 mm)
    for (let step = 0; step < 6; step++) {
      const r = evalKissCore(figureA, figureB, baseA, baseB, 0.56, opts, plan);
      figureA.applyPose(r.poseA);
      figureB.applyPose(r.poseB);
      const dHH = measureHeadVsHeadDepth(figureA, figureB);
      if (dHH <= -0.002) break;
      plan.extraHeadYaw = Math.min(0.09, plan.extraHeadYaw + 0.025);
      plan.extraHeadRoll = Math.min(0.10, plan.extraHeadRoll + 0.025);
    }

    const evalOne = (isA, idx, cand) => {
      const prev = isA ? plan.armsA[idx] : plan.armsB[idx];
      if (isA) plan.armsA[idx] = cand; else plan.armsB[idx] = cand;
      const me = isA ? figureA : figureB;
      const other = isA ? figureB : figureA;
      const ownOut = isA ? outA : outB;
      const otherOut = isA ? outB : outA;

      let maxOwn = -Infinity, maxOther = -Infinity, maxAA = -Infinity, maxHead = -Infinity, maxPost = 0;
      for (let ui = 0; ui < uProbe.length; ui++) {
        const r = evalKissCore(figureA, figureB, baseA, baseB, uProbe[ui], opts, plan);
        figureA.applyPose(r.poseA);
        figureB.applyPose(r.poseB);
        outA.update(null, { unpressed: true });
        outB.update(null, { unpressed: true });
        maxOwn = Math.max(maxOwn, armDepth(me, idx, { outline: ownOut, includeHand: true, from06: false, signed: true, skipUpdate: true }));
        maxOther = Math.max(maxOther, measureArmVsOtherOutline(me, idx, ownOut, otherOut));
        maxAA = Math.max(
          maxAA,
          measureArmVsArmDepth(me, idx, ownOut, other, 0, otherOut, true),
          measureArmVsArmDepth(me, idx, ownOut, other, 1, otherOut, true),
        );
        if (isA && idx === cheekHand) {
          // Check cheek hand against B's head + hair solids
          const solidsB = headSolidsOf(figureB);
          for (let s = 0; s < solidsB.length; s++) { solidsB[s].load(); solidsB[s].refit(); }
          const nH = handSpheresOf(figureA, cheekHand, null, _handSpots, 0, figureA.dims.scale, 0.004);
          for (let k = 0; k < nH; k++) {
            const o = k * 4, hx = _handSpots[o], hy = _handSpots[o + 1], hz = _handSpots[o + 2], hr = _handSpots[o + 3];
            for (let s = 0; s < solidsB.length; s++) {
              const sb = solidsB[s], b = sb.box;
              if (hx + hr < b[0] || hx - hr > b[3] || hy + hr < b[1] || hy - hr > b[4] || hz + hr < b[2] || hz - hr > b[5]) continue;
              const d = depthAtXYZ(sb, hx, hy, hz);
              if (d > 0) maxHead = Math.max(maxHead, d + hr);
            }
          }
        }
        maxPost = Math.max(maxPost, evalArmPosturePenalty(me, idx));
      }
      if (isA) plan.armsA[idx] = prev; else plan.armsB[idx] = prev;

      const cost =
        Math.max(0, maxAA + 0.006) * 2600 +
        Math.max(0, maxOwn + 0.005) * 2000 +
        Math.max(0, maxOther + 0.005) * 2000 +
        Math.max(0, maxHead + 0.003) * 1800 +
        maxPost +
        (cand.padM || 0) * 8;
      const clean = maxAA <= -0.005 && maxOwn <= -0.004 && maxOther <= -0.004 && maxHead <= -0.002 && maxPost <= 1e-4;
      return { cost, clean };
    };

    for (let round = 0; round < 2; round++) {
      for (const isA of [true, false]) {
        const me = isA ? figureA : figureB;
        const other = isA ? figureB : figureA;
        const rel = isRelaxedArm(me);
        const swGrid = rel ? [0.10, 0.24, 0.38, 0.52, 0.66] : [-0.66, -0.78, -0.90, -1.04];

        for (let idx = 0; idx < 2; idx++) {
          let bestCand = isA ? plan.armsA[idx] : plan.armsB[idx];
          let bestEv = evalOne(isA, idx, bestCand);
          if (bestEv.clean) continue;

          if (isA && idx === cheekHand) {
            for (const padM of [0.038, 0.050, 0.064, 0.078]) {
              for (const bow of [0.22, 0.28, 0.34, 0.40]) {
                for (const sw of swGrid) {
                  const cand = { ...bestCand, swivel: sw, padM, bow, lift: 0.16 };
                  const ev = evalOne(isA, idx, cand);
                  if (ev.cost < bestEv.cost) { bestEv = ev; bestCand = cand; }
                }
                if (bestEv.clean) break;
              }
              if (bestEv.clean) break;
            }
          } else {
            const pads = [0.048, 0.064, 0.080, 0.098].map((v) => v * other.dims.scale);
            const ys = isA ? [0.06, 0.12, 0.18] : [-0.22, -0.28, -0.34];
            const bows = isA ? [0.22, 0.28, 0.34] : [0.06, 0.12, 0.18];
            const liftV = isA ? 0.14 : -0.10;
            for (const padM of pads) {
              for (const localY of ys) {
                for (const bow of bows) {
                  for (const sw of swGrid) {
                    const cand = { ...bestCand, swivel: sw, padM, localY, th: 1.56, bow, lift: liftV };
                    const ev = evalOne(isA, idx, cand);
                    if (ev.cost < bestEv.cost) { bestEv = ev; bestCand = cand; }
                  }
                  if (bestEv.clean) break;
                }
                if (bestEv.clean) break;
              }
              if (bestEv.clean) break;
            }
          }
          if (isA) plan.armsA[idx] = bestCand; else plan.armsB[idx] = bestCand;
        }
      }
    }
  });

  if (savedA) { figureA.applyPose(savedA); figureA.root.updateMatrixWorld(true); }
  if (savedB) { figureB.applyPose(savedB); figureB.root.updateMatrixWorld(true); }

  if (map.size > 32) map.clear();
  map.set(key, plan);
  return plan;
}

/**
 * Interpersonal Kiss (`poseKiss`):
 * - Works across symmetric AND asymmetric height pairs (`1.56 + 1.88 m`, `1.52 + 1.95 m`).
 * - Both partners apply same-sign local yaw (0.22–0.35 rad) & roll (~14 deg) so world-space
 *   head tilts are strictly opposite.
 * - Automatic spine pitch & knee-height compensation for height differences.
 * - At peak contact (u = 0.60): lip-anchor distance <= 6 mm, skull center distance >= 0.100 * (sA + sB),
 *   chest distance >= torsoDepthA + torsoDepthB + 0.025, zero arm-through-arm or trunk penetration.
 */
export function poseKiss(figureA, figureB, baseA, baseB, u, opts = {}) {
  const uc = clamp(Number.isFinite(u) ? u : 0, 0, 1);
  if (uc <= 0 || uc >= 1) {
    const poseA = clonePose(baseA);
    const poseB = clonePose(baseB);
    const sA = figureA.dims.scale;
    const sB = figureB.dims.scale;
    const minChestReq = TORSO_AZ * (sA + sB) + 0.025;
    const minSkullReq = 0.100 * (sA + sB);
    const fkA0 = evalPoseFK(figureA, poseA);
    const fkB0 = evalPoseFK(figureB, poseB);
    const contacts = {
      active: false,
      kind: 'kiss',
      lipDist: fkA0.lipStagePos.distanceTo(fkB0.lipStagePos),
      skullDist: fkA0.headStagePos.distanceTo(fkB0.headStagePos),
      minSkullReq,
      interChestXZ: Math.hypot(fkB0.chestStagePos.x - fkA0.chestStagePos.x, fkB0.chestStagePos.z - fkA0.chestStagePos.z),
      minChestReq,
      allow: [],
    };
    poseA.contacts = contacts;
    poseB.contacts = contacts;
    return { poseA, poseB, contacts };
  }
  const kissPlan = planKissClearance(figureA, figureB, baseA, baseB, opts);
  return evalKissCore(figureA, figureB, baseA, baseB, uc, opts, kissPlan);
}

/**
 * Computes exact skull-ellipsoid surface point & signed distance against a plane (P_c, N_c).
 */
function evalSkullToPlane(fk, s, planePt, planeNormal) {
  // Transform inward direction -N_c into head-local orthonormal directions
  _m0.extractRotation(fk.headStageMat);
  _m1.copy(_m0).invert();
  _v0.set(-planeNormal.x, -planeNormal.y, -planeNormal.z).applyMatrix4(_m1).normalize();
  const rx = SKULL_RX * s;
  const ry = SKULL_RY * s;
  const rz = SKULL_RZ * s;
  const support = Math.hypot(rx * _v0.x, ry * _v0.y, rz * _v0.z) || 1e-6;
  // Exact contact point on skull surface in head-local (body-scaled) coordinates
  _v1.set((SKULL_RX * SKULL_RX * _v0.x * s) / support, (SKULL_RY * SKULL_RY * _v0.y * s) / support, (SKULL_RZ * SKULL_RZ * _v0.z * s) / support);
  const contactStage = _v1.clone().applyMatrix4(fk.headStageMat);
  const signedDist =
    (fk.headStagePos.x - planePt.x) * planeNormal.x +
    (fk.headStagePos.y - planePt.y) * planeNormal.y +
    (fk.headStagePos.z - planePt.z) * planeNormal.z -
    support;
  const distToPoint = contactStage.distanceTo(planePt);
  return { contactStage, signedDist, distToPoint, support };
}

/**
 * Resolves instrument contact point, outward surface normal, and hand drape points
 * in the figure's stage space for `createParlorGuitar` ('upper_bout' or 'headstock'),
 * `createUprightBass`, or any generic Object3D / anchor descriptor.
 */
function resolveInstrumentContact(figure, basePose, instrument, opts = {}) {
  const stage = figure.root.parent;
  const fk0 = evalPoseFK(figure, basePose);
  const headPos = fk0.headStagePos;
  const mode = opts.mode ?? opts.anchor ?? (basePose.hips.dy < figure.dims.hipStand * 0.82 ? 'upper_bout' : 'headstock');

  // Explicit point + normal override
  if (opts.contactPoint) {
    const pt = Array.isArray(opts.contactPoint)
      ? new T.Vector3(opts.contactPoint[0], opts.contactPoint[1], opts.contactPoint[2])
      : opts.contactPoint.clone();
    const nrm = opts.contactNormal
      ? new T.Vector3(opts.contactNormal[0], opts.contactNormal[1], opts.contactNormal[2]).normalize()
      : new T.Vector3().subVectors(headPos, pt).normalize();
    return {
      mode: typeof mode === 'string' ? mode : 'custom',
      point: pt,
      normal: nrm,
      handRTarget: null,
      handLTarget: null,
    };
  }

  if (!instrument || !instrument.isObject3D) {
    // Fallback generic point in front of figure
    const s = figure.dims.scale;
    const fallback = rootPoint(basePose.root, 0.08 * s, basePose.hips.dy + 0.44 * s, 0.24 * s);
    const pt = new T.Vector3(fallback[0], fallback[1], fallback[2]);
    return {
      mode: typeof mode === 'string' ? mode : 'generic',
      point: pt,
      normal: new T.Vector3(0, 1, 0),
      handRTarget: null,
      handLTarget: null,
    };
  }

  instrument.updateWorldMatrix(true, true);
  const toStage = (localVec) => {
    const w = localVec.clone().applyMatrix4(instrument.matrixWorld);
    return stage ? stage.worldToLocal(w) : w;
  };
  const dirToStage = (localDir) => {
    const w0 = new T.Vector3(0, 0, 0).applyMatrix4(instrument.matrixWorld);
    const w1 = localDir.clone().applyMatrix4(instrument.matrixWorld);
    if (stage) {
      stage.worldToLocal(w0);
      stage.worldToLocal(w1);
    }
    return w1.sub(w0).normalize();
  };

  const info = instrument.userData?.info || {};
  const originY = info.originY || 0;
  const isGuitar = info.stringCount === 6;
  const isBass = info.stringCount === 4;

  if (mode && typeof mode === 'object' && mode.isObject3D) {
    const pt = stagePointOf(stage, mode, new T.Vector3());
    const nrm = new T.Vector3().subVectors(headPos, pt);
    if (nrm.lengthSq() < 1e-6) nrm.set(0, 1, 0);
    else nrm.normalize();
    return { mode: 'anchor', point: pt, normal: nrm, handRTarget: null, handLTarget: null };
  }

  if (isGuitar) {
    const halfW = 0.335 * 0.43; // Upper bout rim X = 0.144
    const faceTopZ = 0.0385 + 0.0155; // +0.054 front soundboard
    const backZ = -0.0385 - 0.005; // -0.0435 back shell
    const boardZ = info.boardZ ?? 0.0645;

    if (mode === 'headstock') {
      const headY = originY + 0.315 + 0.235 + 0.051; // 0.601 + originY
      const topLocal = new T.Vector3(0, headY + 0.054, boardZ - 0.012);
      const backLocal = new T.Vector3(0, headY + 0.015, boardZ - 0.030);
      const frontLocal = new T.Vector3(0, headY + 0.015, boardZ + 0.008);
      const candidates = [
        { pt: toStage(topLocal), nrm: dirToStage(new T.Vector3(0, 1, 0)) },
        { pt: toStage(backLocal), nrm: dirToStage(new T.Vector3(0, 0, -1)) },
        { pt: toStage(frontLocal), nrm: dirToStage(new T.Vector3(0, 0, 1)) },
      ];
      // Pick the face whose outward normal aligns best toward the head
      let best = candidates[0];
      let bestScore = -Infinity;
      for (const c of candidates) {
        const toHead = new T.Vector3().subVectors(headPos, c.pt).normalize();
        const score = toHead.dot(c.nrm) - 0.5 * c.pt.distanceTo(headPos);
        if (score > bestScore) {
          bestScore = score;
          best = c;
        }
      }
      // Hands drape around neck/upper bout cleanly outside body
      const hR = toStage(new T.Vector3(-0.048, originY + 0.42, boardZ + 0.018));
      const hL = toStage(new T.Vector3(0.048, originY + 0.32, boardZ + 0.018));
      return { mode: 'headstock', point: best.pt, normal: best.nrm, handRTarget: hR, handLTarget: hL };
    }

    // Default: 'upper_bout' — sample upper-bout rim points on both sides (+X and -X) and front/back
    // and pick the rim point closest & most facing the figure's head.
    const rimCandidates = [
      { pt: toStage(new T.Vector3(halfW, originY + 0.135, 0.005)), nrm: dirToStage(new T.Vector3(1, 0.15, 0).normalize()) },
      { pt: toStage(new T.Vector3(-halfW, originY + 0.135, 0.005)), nrm: dirToStage(new T.Vector3(-1, 0.15, 0).normalize()) },
      { pt: toStage(new T.Vector3(0.09, originY + 0.195, 0.005)), nrm: dirToStage(new T.Vector3(0.45, 0.89, 0).normalize()) },
      { pt: toStage(new T.Vector3(-0.09, originY + 0.195, 0.005)), nrm: dirToStage(new T.Vector3(-0.45, 0.89, 0).normalize()) },
      { pt: toStage(new T.Vector3(0, originY + 0.14, faceTopZ)), nrm: dirToStage(new T.Vector3(0, 0, 1)) },
      { pt: toStage(new T.Vector3(0, originY + 0.14, backZ)), nrm: dirToStage(new T.Vector3(0, 0, -1)) },
    ];
    let best = rimCandidates[0];
    let bestScore = -Infinity;
    for (const c of rimCandidates) {
      const toHead = new T.Vector3().subVectors(headPos, c.pt).normalize();
      const align = toHead.dot(c.nrm);
      const score = align * 0.65 - c.pt.distanceTo(headPos);
      if (score > bestScore) {
        bestScore = score;
        best = c;
      }
    }
    const hR = toStage(new T.Vector3(-0.06, originY - 0.08, faceTopZ + 0.022));
    const hL = toStage(new T.Vector3(0.03, originY + 0.36, boardZ + 0.022));
    return { mode: 'upper_bout', point: best.pt, normal: best.nrm, handRTarget: hR, handLTarget: hL };
  }

  if (isBass) {
    const loc = mode === 'headstock'
      ? new T.Vector3(0, originY + (info.nutY || 0.976) + 0.18, 0.12)
      : new T.Vector3(0.247, originY + 0.32, 0.01);
    const nLoc = mode === 'headstock' ? new T.Vector3(0, 0.5, 0.86).normalize() : new T.Vector3(1, 0.15, 0).normalize();
    return { mode, point: toStage(loc), normal: dirToStage(nLoc), handRTarget: null, handLTarget: null };
  }

  // Generic Object3D prop: pick the face center on the prop's bounding box facing the figure's head
  const box = new T.Box3().setFromObject(instrument, true);
  const cx = 0.5 * (box.min.x + box.max.x);
  const cy = 0.5 * (box.min.y + box.max.y);
  const cz = 0.5 * (box.min.z + box.max.z);
  const toStageW = (wx, wy, wz) => {
    const v = new T.Vector3(wx, wy, wz);
    return stage ? stage.worldToLocal(v) : v;
  };
  const faces = [
    { pt: toStageW(cx, box.max.y, cz), nrm: new T.Vector3(0, 1, 0) },
    { pt: toStageW(cx, cy, box.max.z), nrm: new T.Vector3(0, 0, 1) },
    { pt: toStageW(cx, cy, box.min.z), nrm: new T.Vector3(0, 0, -1) },
    { pt: toStageW(box.max.x, cy, cz), nrm: new T.Vector3(1, 0, 0) },
    { pt: toStageW(box.min.x, cy, cz), nrm: new T.Vector3(-1, 0, 0) },
  ];
  let bestFace = faces[0];
  let bestScore = -Infinity;
  for (const f of faces) {
    const toH = new T.Vector3().subVectors(headPos, f.pt);
    const dist = toH.length() || 1e-6;
    const align = toH.dot(f.nrm) / dist;
    const score = align * 0.75 - dist;
    if (score > bestScore) {
      bestScore = score;
      bestFace = f;
    }
  }
  return { mode: typeof mode === 'string' ? mode : 'generic', point: bestFace.pt, normal: bestFace.nrm, handRTarget: null, handLTarget: null };
}

/**
 * Rest Head on Instrument (`poseRestHeadOnInstrument`):
 * - Supports `createParlorGuitar` ('upper_bout' seated AND 'headstock' upright) or generic prop anchor.
 * - Cervical-heavy flexion (`spineDistribution` cervical weight >= 0.50).
 * - Places cheek/temple within `[0.000, 0.0035] m` of instrument contact point with strictly zero
 *   skull-into-soundbox clipping (`signedDist >= 0`).
 * - Breathing contact-lock: modulates `Δpitch = -chestLift / (0.30 * s)` so breathing never
 *   slides the head across the guitar!
 * - Hands drape gently over instrument body/neck without clipping.
 */
export function poseRestHeadOnInstrument(figure, basePose, instrument, u, opts = {}) {
  const uc = clamp(Number.isFinite(u) ? u : 0, 0, 1);
  const out = clonePose(basePose);
  if (uc <= 0 || uc >= 1) {
    out.contacts = { active: false, kind: 'rest_head_on_instrument', allow: [] };
    return out;
  }

  const d = figure.dims;
  const s = d.scale;
  const isSeated = basePose.hips.dy < d.hipStand * 0.82;
  const spec = resolveInstrumentContact(figure, basePose, instrument, opts);
  const P_c = spec.point;
  const N_c = spec.normal;

  const wRest = smoothTrap(uc, 0.0, 0.34, 0.72, 1.0);
  const wHold = smoothTrap(uc, 0.32, 0.42, 0.66, 0.76);
  const wHands = smoothTrap(uc, 0.04, 0.36, 0.70, 0.98);

  // Cervical-heavy White & Panjabi spine distribution (cervical >= 0.50)
  const cervHeavyOpts = {
    pitchWeights: [0.20, 0.24, 0.56],
    yawWeights: [0.10, 0.34, 0.56],
    rollWeights: [0.16, 0.28, 0.56],
  };

  // Determine natural lateral head roll direction so cheek/temple rests smoothly against N_c
  const r = basePose.root;
  const lx = Math.cos(r.yaw || 0);
  const lz = -Math.sin(r.yaw || 0);
  const fx = Math.sin(r.yaw || 0);
  const fz = Math.cos(r.yaw || 0);

  const fkBase = evalPoseFK(figure, basePose);
  const relHeadToContact = _v0.subVectors(P_c, fkBase.headStagePos);
  const latToInst = relHeadToContact.x * lx + relHeadToContact.z * lz;
  const rollDir = latToInst >= 0 ? -1 : 1; // +roll tilts top right (-X), so roll toward +X is negative

  // Solve peak head-to-instrument contact using 3x3 weighted damped Gauss-Newton (Levenberg-Marquardt)
  // placing skull surface at P_c + targetGap * N_c to < 0.2 mm accuracy with signedDist >= 0!
  const targetGap = 0.0016;
  const peak = clonePose(basePose);
  const fkPeak = evalPoseFK(figure, peak);
  const desiredContact = new T.Vector3().copy(P_c).addScaledVector(N_c, targetGap);

  // State vector x = [spPitch, spRoll, hdPitch, hdRoll, hipDz, hipDx, hipDrop]
  const x = [
    0.26,
    rollDir * 0.14,
    0.14,
    rollDir * 0.24,
    0,
    0,
    0,
  ];
  const spYaw = clamp(latToInst * 0.55, -0.32, 0.32);
  const hdYaw = clamp(latToInst * 0.35, -0.25, 0.25);
  const loB = [-0.15, -0.52, -0.40, -0.58, -(isSeated ? 0.045 : 0.075) * s, -(isSeated ? 0.045 : 0.065) * s, 0];
  const hiB = [0.88, 0.52, 0.62, 0.58, (isSeated ? 0.055 : 0.085) * s, (isSeated ? 0.045 : 0.065) * s, isSeated ? 0.015 * s : 0.28 * s];
  const wVar = [1.0, 1.0, 0.55, 0.65, 0.025, 0.025, isSeated ? 0.002 : 0.055];
  const epsFD = [1e-3, 1e-3, 1e-3, 1e-3, 5e-4, 5e-4, 5e-4];

  const evalState = (vec, extraChest = 0, extraHeadPitch = 0) => {
    peak.hips.dx = (basePose.hips.dx || 0) + vec[5];
    peak.hips.dz = (basePose.hips.dz || 0) + vec[4];
    peak.hips.dy = basePose.hips.dy - vec[6];
    clampHipHeightForFeet(figure, peak);

    peak.chestLift = (basePose.chestLift || 0) + extraChest;
    peak.spine.pitch = (basePose.spine.pitch || 0) + vec[0];
    peak.spine.yaw = (basePose.spine.yaw || 0) + spYaw;
    peak.spine.roll = (basePose.spine.roll || 0) + vec[1];
    peak.head.pitch = (basePose.head.pitch || 0) + vec[2] + extraHeadPitch;
    peak.head.yaw = (basePose.head.yaw || 0) + hdYaw;
    peak.head.roll = (basePose.head.roll || 0) + vec[3];
    peak.spineDistribution = buildSpineDist(peak.spine, basePose, cervHeavyOpts);
    evalPoseFK(figure, peak, fkPeak);
    return evalSkullToPlane(fkPeak, s, P_c, N_c);
  };

  const solve3x3 = (a00, a01, a02, a11, a12, a22, b0, b1, b2) => {
    const c00 = a11 * a22 - a12 * a12;
    const c01 = -(a01 * a22 - a12 * a02);
    const c02 = a01 * a12 - a11 * a02;
    const c11 = a00 * a22 - a02 * a02;
    const c12 = -(a00 * a12 - a01 * a02);
    const c22 = a00 * a11 - a01 * a01;
    const det = a00 * c00 + a01 * c01 + a02 * c02;
    if (Math.abs(det) < 1e-14) return [0, 0, 0];
    const inv = 1 / det;
    return [
      (c00 * b0 + c01 * b1 + c02 * b2) * inv,
      (c01 * b0 + c11 * b1 + c12 * b2) * inv,
      (c02 * b0 + c12 * b1 + c22 * b2) * inv,
    ];
  };

  const Jx = new Float64Array(7);
  const Jy = new Float64Array(7);
  const Jz = new Float64Array(7);
  const xTmp = [0, 0, 0, 0, 0, 0, 0];

  for (let it = 0; it < 10; it++) {
    const ev = evalState(x, 0, 0);
    const ex = desiredContact.x - ev.contactStage.x;
    const ey = desiredContact.y - ev.contactStage.y;
    const ez = desiredContact.z - ev.contactStage.z;
    if (ex * ex + ey * ey + ez * ez < 1e-8) break;

    for (let j = 0; j < 7; j++) {
      for (let k = 0; k < 7; k++) xTmp[k] = x[k];
      xTmp[j] += epsFD[j];
      const evJ = evalState(xTmp, 0, 0);
      const invE = 1 / epsFD[j];
      Jx[j] = (evJ.contactStage.x - ev.contactStage.x) * invE;
      Jy[j] = (evJ.contactStage.y - ev.contactStage.y) * invE;
      Jz[j] = (evJ.contactStage.z - ev.contactStage.z) * invE;
    }

    // Normal equations A = J * W * J^T + lambda * I
    let a00 = 1e-4, a01 = 0, a02 = 0, a11 = 1e-4, a12 = 0, a22 = 1e-4;
    for (let j = 0; j < 7; j++) {
      const wj = wVar[j];
      a00 += wj * Jx[j] * Jx[j];
      a01 += wj * Jx[j] * Jy[j];
      a02 += wj * Jx[j] * Jz[j];
      a11 += wj * Jy[j] * Jy[j];
      a12 += wj * Jy[j] * Jz[j];
      a22 += wj * Jz[j] * Jz[j];
    }
    const [y0, y1, y2] = solve3x3(a00, a01, a02, a11, a12, a22, ex, ey, ez);
    for (let j = 0; j < 7; j++) {
      const step = wVar[j] * (Jx[j] * y0 + Jy[j] * y1 + Jz[j] * y2);
      x[j] = clamp(x[j] + step * 0.85, loB[j], hiB[j]);
    }
  }
  evalState(x, 0, 0);

  // Breathing Contact-Lock:
  // Modulates Δpitch = -chestLift / (0.30 * s) and compensates spine pitch slightly so
  // breathing expands the ribcage without sliding or lifting the head across the guitar!
  const breathCycleVal = 0.5 - 0.5 * Math.cos(tau * 1.5 * uc);
  const breathChestLift = 0.006 * s * breathCycleVal * wHold;
  const breathPitchLock = -breathChestLift / (0.30 * s);

  if (wHold > 1e-5) {
    // 3 micro-steps locking cheek contact on P_c + targetGap * N_c under active chestLift + breathPitchLock
    const xB = x.slice();
    for (let it = 0; it < 3; it++) {
      const ev = evalState(xB, breathChestLift, breathPitchLock);
      const ex = desiredContact.x - ev.contactStage.x;
      const ey = desiredContact.y - ev.contactStage.y;
      const ez = desiredContact.z - ev.contactStage.z;
      if (ex * ex + ey * ey + ez * ez < 1e-8) break;
      // Only adjust spine pitch/roll & hipDz/Dx (preserving head.pitch breathPitchLock verbatim!)
      for (const j of [0, 1, 4, 5]) {
        for (let k = 0; k < 7; k++) xTmp[k] = xB[k];
        xTmp[j] += epsFD[j];
        const evJ = evalState(xTmp, breathChestLift, breathPitchLock);
        const invE = 1 / epsFD[j];
        Jx[j] = (evJ.contactStage.x - ev.contactStage.x) * invE;
        Jy[j] = (evJ.contactStage.y - ev.contactStage.y) * invE;
        Jz[j] = (evJ.contactStage.z - ev.contactStage.z) * invE;
      }
      let a00 = 1e-4, a01 = 0, a02 = 0, a11 = 1e-4, a12 = 0, a22 = 1e-4;
      for (const j of [0, 1, 4, 5]) {
        const wj = wVar[j];
        a00 += wj * Jx[j] * Jx[j];
        a01 += wj * Jx[j] * Jy[j];
        a02 += wj * Jx[j] * Jz[j];
        a11 += wj * Jy[j] * Jy[j];
        a12 += wj * Jy[j] * Jz[j];
        a22 += wj * Jz[j] * Jz[j];
      }
      const [y0, y1, y2] = solve3x3(a00, a01, a02, a11, a12, a22, ex, ey, ez);
      for (const j of [0, 1, 4, 5]) {
        xB[j] = clamp(xB[j] + wVar[j] * (Jx[j] * y0 + Jy[j] * y1 + Jz[j] * y2), loB[j], hiB[j]);
      }
    }
    evalState(xB, breathChestLift, breathPitchLock);
  }

  // Blend smoothly from basePose -> peak rest pose
  out.hips.dx = lerp(basePose.hips.dx || 0, peak.hips.dx, wRest);
  out.hips.dy = lerp(basePose.hips.dy, peak.hips.dy, wRest);
  out.hips.dz = lerp(basePose.hips.dz || 0, peak.hips.dz, wRest);
  clampHipHeightForFeet(figure, out);

  out.chestLift = (basePose.chestLift || 0) + breathChestLift;
  out.spine.pitch = lerp(basePose.spine.pitch || 0, peak.spine.pitch, wRest);
  out.spine.yaw = lerp(basePose.spine.yaw || 0, peak.spine.yaw, wRest);
  out.spine.roll = lerp(basePose.spine.roll || 0, peak.spine.roll, wRest);
  out.head.pitch = lerp(basePose.head.pitch || 0, (basePose.head.pitch || 0) + x[2], wRest) + breathPitchLock;
  out.head.yaw = lerp(basePose.head.yaw || 0, peak.head.yaw, wRest);
  out.head.roll = lerp(basePose.head.roll || 0, peak.head.roll, wRest);
  out.spineDistribution = buildSpineDist(out.spine, basePose, { ...cervHeavyOpts, blendBase: wRest });

  // Verify strict zero-clipping (signedDist >= 0) even during transition / breathing!
  const fkOut = evalPoseFK(figure, out);
  let evNow = evalSkullToPlane(fkOut, s, P_c, N_c);
  if (evNow.signedDist < 0.0002) {
    for (let k = 0; k < 6 && evNow.signedDist < 0.0004; k++) {
      const need = 0.0010 - evNow.signedDist;
      const cFwd = N_c.x * need * fx + N_c.z * need * fz;
      const cY = N_c.y * need;
      out.spine.pitch += cFwd * 0.7 - cY * 1.1;
      out.spineDistribution = buildSpineDist(out.spine, basePose, { ...cervHeavyOpts, blendBase: wRest });
      evalPoseFK(figure, out, fkOut);
      evNow = evalSkullToPlane(fkOut, s, P_c, N_c);
    }
  }

  // Drape both hands gently over instrument body / neck without clipping
  const handTargets = [spec.handRTarget, spec.handLTarget];
  for (let i = 0; i < 2; i++) {
    const fromH = basePose.hands[i];
    const side = i ? 1 : -1;
    const sh = fkOut.shoulderStage[i];
    const sh0 = fkBase.shoulderStage[i];
    const fromPos = !isSeated
      ? [fromH.pos[0] + (sh.x - sh0.x), fromH.pos[1] + (sh.y - sh0.y), fromH.pos[2] + (sh.z - sh0.z)]
      : fromH.pos;
    let targetArr;
    if (handTargets[i]) {
      targetArr = [handTargets[i].x, handTargets[i].y, handTargets[i].z];
    } else {
      targetArr = rootPoint(
        r,
        side * 0.16 * figure.build * s,
        basePose.hips.dy + (isSeated ? 0.14 : 0.04) * s,
        (basePose.hips.dz || 0) + 0.28 * s,
      );
    }
    targetArr = clampHandTargetToReach(targetArr, sh, d.armReach, 0.88, 0.22);
    const pos = blendHandArc(fromPos, targetArr, sh, wHands, s, {
      bow: 0.045,
      lift: 0.024,
      rootYaw: r.yaw || 0,
      side,
      nearExtended: !isSeated,
    });
    out.hands[i] = {
      ...fromH,
      pos,
      swivel: lerp(fromH.swivel ?? (isSeated ? -0.58 : -0.72), -0.68, wHands),
      roll: lerp(fromH.roll ?? (isSeated ? 0 : -1.32), -0.65, wHands),
      shape: blendHandShape(fromH.shape, GESTURE_HAND_SHAPES.guitar_drape, wHands),
    };
  }

  const instId = instrument?.userData?.nx?.prop?.id || instrument?.name || 'instrument';
  out.contacts = {
    active: true,
    kind: 'rest_head_on_instrument',
    mode: spec.mode,
    signedDist: evNow.signedDist,
    contactDist: evNow.distToPoint,
    breathChestLift,
    breathPitchLock,
    allow: [
      [figure.name, instId, 'head', instId],
      [figure.name, instId, 'handR', instId],
      [figure.name, instId, 'handL', instId],
    ],
  };
  return out;
}

/**
 * Resolves tumbler rim radius and grip/rim local offsets without mutating the tumbler.
 */
function inspectTumbler(glass) {
  const s = glass?.scale ? Math.max(glass.scale.x, glass.scale.z) : 1;
  const r = 0.044 * s;
  const gripY = (glass?.userData?.anchors?.grip?.position?.y ?? 0.042) * (glass?.scale?.y ?? 1);
  const rimY = (glass?.userData?.anchors?.rim?.position?.y ?? 0.084) * (glass?.scale?.y ?? 1);
  return { r, gripLocal: [0, gripY, 0], rimLocal: [0, rimY, 0] };
}

// An upright wrap places the wrist below the grip. A dangling rest target
// would lock the elbow at full extension until the glass was partway up.
function prepareToastHand(figure, pose, hand) {
  const h = pose.hands[hand];
  if (!figure.arms[hand].rig.articulated || h.grip || h.hold || pose.hips.dy < figure.dims.hipStand * 0.82) return;
  const home = carryPoint(figure, pose, hand, { drop: 0 });
  if (h.pos[1] < home[1]) h.pos = home;
}

// The toast starts and ends with a glass in each hand. Keep the palm on
// the shoulder side of the glass as the two rims lean toward each other.
function holdToastGlass(figure, pose, glass, state, hand) {
  const fit = resolveDrinkHoldFit(figure, 'tumbler', null, 'wrap_body', hand, glass, 'toast');
  if (!fit) return;
  const h = pose.hands[hand];
  const heading = new T.Quaternion().setFromAxisAngle(_vUp, pose.root.yaw || 0);
  h.quat = new T.Quaternion().fromArray(state.quat).multiply(heading).multiply(fit.qHandInVessel).toArray();
  h.hold = 1;
  h.shape = fit.shape;
  const anchor = glass?.userData?.anchors?.grip;
  if (anchor) setPoseGrip(pose, hand, { obj: glass, hand, anchor });
}

/**
 * Pure Glass Toast (`poseGlassToast`, zero side effects on `baseA`, `baseB`, `glassA`, `glassB`):
 * - Curves both tumblers to shared clink midpoint at `u = 0.45`.
 * - At clink (`u = 0.45`): rim gap <= 5 mm, horizontal rim center distance strictly >= rA + rB + 0.001
 *   across ALL u in [0, 1], grip slip <= 1.5 mm (0.000 mm when applied via `applyGlassToast`).
 * - Brief hold, smooth return to the starting position with both glasses still in hand.
 */
export function poseGlassToast(figureA, figureB, baseA, baseB, glassA, glassB, u, opts = {}) {
  const uc = clamp(Number.isFinite(u) ? u : 0, 0, 1);
  const poseA = clonePose(baseA);
  const poseB = clonePose(baseB);

  const handA = opts.handA ?? 0;
  const handB = opts.handB ?? 0;
  const infoA = inspectTumbler(glassA);
  const infoB = inspectTumbler(glassB);
  const minHorizReq = infoA.r + infoB.r + 0.001;
  prepareToastHand(figureA, poseA, handA);
  prepareToastHand(figureB, poseB, handB);

  // Identity upright glass orientation helper
  const makeGlassState = (gripPos, tiltAxis, tiltRad, info) => {
    const q = new T.Quaternion().setFromAxisAngle(tiltAxis, tiltRad);
    const gripOff = new T.Vector3(info.gripLocal[0], info.gripLocal[1], info.gripLocal[2]).applyQuaternion(q);
    const rimOff = new T.Vector3(info.rimLocal[0], info.rimLocal[1], info.rimLocal[2]).applyQuaternion(q);
    const rootPos = [gripPos[0] - gripOff.x, gripPos[1] - gripOff.y, gripPos[2] - gripOff.z];
    const rimPos = [rootPos[0] + rimOff.x, rootPos[1] + rimOff.y, rootPos[2] + rimOff.z];
    return {
      pos: rootPos,
      quat: [q.x, q.y, q.z, q.w],
      gripPos: gripPos.slice(),
      rimPos,
      held: true,
    };
  };

  if (uc <= 0 || uc >= 1) {
    const gA0 = makeGlassState(poseA.hands[handA].pos, _vUp, 0, infoA);
    const gB0 = makeGlassState(poseB.hands[handB].pos, _vUp, 0, infoB);
    holdToastGlass(figureA, poseA, glassA, gA0, handA);
    holdToastGlass(figureB, poseB, glassB, gB0, handB);
    const horizDist0 = Math.hypot(gB0.rimPos[0] - gA0.rimPos[0], gB0.rimPos[2] - gA0.rimPos[2]);
    const rimGap0 = Math.hypot(gB0.rimPos[0] - gA0.rimPos[0], gB0.rimPos[1] - gA0.rimPos[1], gB0.rimPos[2] - gA0.rimPos[2]) - (infoA.r + infoB.r);
    const contacts = {
      active: false,
      kind: 'glass_toast',
      rimGap: rimGap0,
      rimCenterHorizDist: horizDist0,
      minHorizReq,
      allow: [],
    };
    poseA.contacts = contacts;
    poseB.contacts = contacts;
    return { poseA, poseB, glassA: gA0, glassB: gB0, contacts };
  }

  const sA = figureA.dims.scale;
  const sB = figureB.dims.scale;
  const isSeatedA = baseA.hips.dy < figureA.dims.hipStand * 0.82;
  const isSeatedB = baseB.hips.dy < figureB.dims.hipStand * 0.82;

  // Smooth C2 trajectory peaking at u = 0.45 (hold [0.40, 0.56], return [0.56, 1.0])
  const wToast = smoothTrap(uc, 0.0, 0.40, 0.56, 1.0);
  const wTilt = smoothTrap(uc, 0.12, 0.36, 0.58, 0.82);
  const wNod = smoothTrap(uc, 0.36, 0.46, 0.56, 0.74);

  // Direction A -> B in XZ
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

  // Slight celebratory forward lean if partners are spaced comfortably apart (e.g., 0.85..1.25 m)
  const reachSlack = Math.max(0, dist0 - 0.65 * Math.min(sA, sB));
  const leanPitch = clamp(0.06 + reachSlack * 0.35, 0.05, 0.26) * wToast;
  const hipFwdA = !isSeatedA ? clamp(reachSlack * 0.06, 0, 0.04 * sA) * wToast : 0.012 * sA * wToast;
  const hipFwdB = !isSeatedB ? clamp(reachSlack * 0.06, 0, 0.04 * sB) * wToast : 0.012 * sB * wToast;

  poseA.hips.dz = (baseA.hips.dz || 0) + hipFwdA;
  poseB.hips.dz = (baseB.hips.dz || 0) + hipFwdB;
  clampHipHeightForFeet(figureA, poseA);
  clampHipHeightForFeet(figureB, poseB);

  const idealYawA = Math.atan2(dirX, dirZ);
  const idealYawB = Math.atan2(-dirX, -dirZ);
  const alignA = clamp(wrapAngle(idealYawA - (baseA.root.yaw || 0)), -0.35, 0.35) * wToast;
  const alignB = clamp(wrapAngle(idealYawB - (baseB.root.yaw || 0)), -0.35, 0.35) * wToast;

  poseA.spine.pitch = (baseA.spine.pitch || 0) + leanPitch;
  poseA.spine.yaw = (baseA.spine.yaw || 0) + alignA * 0.45;
  poseA.head.pitch = (baseA.head.pitch || 0) - 0.03 * wToast + 0.065 * wNod;
  poseA.head.yaw = (baseA.head.yaw || 0) + alignA * 0.55;
  poseA.chestLift = (baseA.chestLift || 0) + 0.008 * sA * wToast;
  poseA.spineDistribution = buildSpineDist(poseA.spine, baseA);

  poseB.spine.pitch = (baseB.spine.pitch || 0) + leanPitch;
  poseB.spine.yaw = (baseB.spine.yaw || 0) + alignB * 0.45;
  poseB.head.pitch = (baseB.head.pitch || 0) - 0.03 * wToast + 0.065 * wNod;
  poseB.head.yaw = (baseB.head.yaw || 0) + alignB * 0.55;
  poseB.chestLift = (baseB.chestLift || 0) + 0.008 * sB * wToast;
  poseB.spineDistribution = buildSpineDist(poseB.spine, baseB);

  const fkBaseA = evalPoseFK(figureA, baseA);
  const fkBaseB = evalPoseFK(figureB, baseB);
  const fkA = evalPoseFK(figureA, poseA);
  const fkB = evalPoseFK(figureB, poseB);
  const shA = fkA.shoulderStage[handA];
  const shB = fkB.shoulderStage[handB];

  // Shared clink midpoint reachable comfortably by BOTH partners (weighted by arm reach)
  const reachA = figureA.dims.armReach * 0.88;
  const reachB = figureB.dims.armReach * 0.88;
  const shDist = shA.distanceTo(shB);
  const wMid = clamp(reachA / Math.max(1e-4, reachA + reachB), 0.35, 0.65);

  const clinkMid = new T.Vector3(
    lerp(shA.x, shB.x, wMid),
    Math.min(shA.y, shB.y) - 0.06 * Math.min(sA, sB),
    lerp(shA.z, shB.z, wMid),
  );
  // Both height rules ramp in: the shoulders move with the lean, and a switch would jump the hands.
  // If shoulders are far vertically (e.g. seated + standing), bias clink height comfortably between both shoulders
  const betweenY = lerp(shA.y, shB.y, wMid);
  clinkMid.y = lerp(clinkMid.y, betweenY - 0.04 * Math.min(sA, sB), glide(0.12, 0.22, Math.abs(shA.y - shB.y)));
  // Ensure midpoint is well inside both reaches
  clinkMid.y = lerp(clinkMid.y, betweenY, glide(reachA + reachB - 0.22, reachA + reachB - 0.10, shDist));

  // Exact horizontal clink separation: rims kiss at ~4.4 mm (<= 5 mm) while tilted glasses keep hands cleanly apart!
  const targetRimSep = infoA.r + infoB.r + 0.0044;
  let clinkDirX = shB.x - shA.x;
  let clinkDirZ = shB.z - shA.z;
  const clinkHorizLen = Math.hypot(clinkDirX, clinkDirZ);
  if (clinkHorizLen > 1e-4) {
    clinkDirX /= clinkHorizLen;
    clinkDirZ /= clinkHorizLen;
  } else {
    clinkDirX = dirX;
    clinkDirZ = dirZ;
  }

  // Axis = up x clinkDir (+clinkDirZ, 0, -clinkDirX) tilts A's rim INWARD toward B and keeps A's grip/hand AWAY from B!
  const tiltAxisA = new T.Vector3(clinkDirZ, 0, -clinkDirX).normalize();
  const tiltAxisB = new T.Vector3(-clinkDirZ, 0, clinkDirX).normalize();
  const peakTilt = 0.20;
  const tiltRad = peakTilt * wTilt;

  // Target rim positions at clink
  const clinkRimA = [
    clinkMid.x - clinkDirX * (0.5 * targetRimSep),
    clinkMid.y + 0.042,
    clinkMid.z - clinkDirZ * (0.5 * targetRimSep),
  ];
  const clinkRimB = [
    clinkMid.x + clinkDirX * (0.5 * targetRimSep),
    clinkMid.y + 0.042,
    clinkMid.z + clinkDirZ * (0.5 * targetRimSep),
  ];

  // Derive corresponding clink grip positions accounting for glass tilt (clamped to reach at peak only)
  const qPeakA = new T.Quaternion().setFromAxisAngle(tiltAxisA, peakTilt);
  const qPeakB = new T.Quaternion().setFromAxisAngle(tiltAxisB, peakTilt);
  const deltaRimGripA = new T.Vector3(0, infoA.rimLocal[1] - infoA.gripLocal[1], 0).applyQuaternion(qPeakA);
  const deltaRimGripB = new T.Vector3(0, infoB.rimLocal[1] - infoB.gripLocal[1], 0).applyQuaternion(qPeakB);

  const clinkGripA = clampHandTargetToReach(
    [clinkRimA[0] - deltaRimGripA.x, clinkRimA[1] - deltaRimGripA.y, clinkRimA[2] - deltaRimGripA.z],
    shA,
    figureA.dims.armReach,
    0.90,
    0.20,
  );
  const clinkGripB = clampHandTargetToReach(
    [clinkRimB[0] - deltaRimGripB.x, clinkRimB[1] - deltaRimGripB.y, clinkRimB[2] - deltaRimGripB.z],
    shB,
    figureB.dims.armReach,
    0.90,
    0.20,
  );

  // Smooth shoulder-tracked curved trajectories from home grip -> clink grip -> home grip (zero boundary snap!)
  const startGripA = !isSeatedA
    ? [
        poseA.hands[handA].pos[0] + (shA.x - fkBaseA.shoulderStage[handA].x),
        poseA.hands[handA].pos[1] + (shA.y - fkBaseA.shoulderStage[handA].y),
        poseA.hands[handA].pos[2] + (shA.z - fkBaseA.shoulderStage[handA].z),
      ]
    : baseA.hands[handA].pos;
  const startGripB = !isSeatedB
    ? [
        poseB.hands[handB].pos[0] + (shB.x - fkBaseB.shoulderStage[handB].x),
        poseB.hands[handB].pos[1] + (shB.y - fkBaseB.shoulderStage[handB].y),
        poseB.hands[handB].pos[2] + (shB.z - fkBaseB.shoulderStage[handB].z),
      ]
    : baseB.hands[handB].pos;

  let curGripA = blendHandArc(startGripA, clinkGripA, shA, wToast, sA, {
    bow: 0.056,
    lift: 0.024,
    rootYaw: baseA.root.yaw || 0,
    side: handA ? 1 : -1,
    nearExtended: !isSeatedA,
  });
  let curGripB = blendHandArc(startGripB, clinkGripB, shB, wToast, sB, {
    bow: 0.056,
    lift: 0.024,
    rootYaw: baseB.root.yaw || 0,
    side: handB ? 1 : -1,
    nearExtended: !isSeatedB,
  });

  // Track non-toasting standing hands with their own shoulders so residual === 0
  if (!isSeatedA && !baseA.hands[1 - handA].grip) {
    const oh = 1 - handA;
    poseA.hands[oh] = {
      ...baseA.hands[oh],
      pos: [
        baseA.hands[oh].pos[0] + (fkA.shoulderStage[oh].x - fkBaseA.shoulderStage[oh].x),
        baseA.hands[oh].pos[1] + (fkA.shoulderStage[oh].y - fkBaseA.shoulderStage[oh].y),
        baseA.hands[oh].pos[2] + (fkA.shoulderStage[oh].z - fkBaseA.shoulderStage[oh].z),
      ],
    };
  }
  if (!isSeatedB && !baseB.hands[1 - handB].grip) {
    const oh = 1 - handB;
    poseB.hands[oh] = {
      ...baseB.hands[oh],
      pos: [
        baseB.hands[oh].pos[0] + (fkB.shoulderStage[oh].x - fkBaseB.shoulderStage[oh].x),
        baseB.hands[oh].pos[1] + (fkB.shoulderStage[oh].y - fkBaseB.shoulderStage[oh].y),
        baseB.hands[oh].pos[2] + (fkB.shoulderStage[oh].z - fkBaseB.shoulderStage[oh].z),
      ],
    };
  }

  let gStateA = makeGlassState(curGripA, tiltAxisA, tiltRad, infoA);
  let gStateB = makeGlassState(curGripB, tiltAxisB, tiltRad, infoB);

  // Enforce strict invariant across ALL u: horizontal rim center distance >= rA + rB + 0.0044
  let hdx = gStateB.rimPos[0] - gStateA.rimPos[0];
  let hdz = gStateB.rimPos[2] - gStateA.rimPos[2];
  let horizDist = Math.hypot(hdx, hdz);
  const safeHoriz = infoA.r + infoB.r + 0.0042;
  if (horizDist < safeHoriz) {
    const nx = horizDist > 1e-5 ? hdx / horizDist : clinkDirX;
    const nz = horizDist > 1e-5 ? hdz / horizDist : clinkDirZ;
    const push = 0.5 * (safeHoriz - horizDist);
    curGripA[0] -= nx * push;
    curGripA[2] -= nz * push;
    curGripB[0] += nx * push;
    curGripB[2] += nz * push;
    gStateA = makeGlassState(curGripA, tiltAxisA, tiltRad, infoA);
    gStateB = makeGlassState(curGripB, tiltAxisB, tiltRad, infoB);
    hdx = gStateB.rimPos[0] - gStateA.rimPos[0];
    hdz = gStateB.rimPos[2] - gStateA.rimPos[2];
    horizDist = Math.hypot(hdx, hdz);
  }

  const rimDist3D = Math.hypot(
    gStateB.rimPos[0] - gStateA.rimPos[0],
    gStateB.rimPos[1] - gStateA.rimPos[1],
    gStateB.rimPos[2] - gStateA.rimPos[2],
  );
  const rimGap = rimDist3D - (infoA.r + infoB.r);

  const gripAnchorA = glassA?.userData?.anchors?.grip || null;
  const gripAnchorB = glassB?.userData?.anchors?.grip || null;
  const toastPlan = opts._toastPlan === undefined
    ? planToastClearance(figureA, figureB, baseA, baseB, glassA, glassB, opts)
    : opts._toastPlan;

  const targetSwA = toastPlan?.swivelA ?? (isRelaxedArm(figureA) ? 0.16 : -0.62);
  const targetSwB = toastPlan?.swivelB ?? (isRelaxedArm(figureB) ? 0.16 : -0.62);
  if (toastPlan?.restOutA && !isSeatedA && !baseA.hands[1 - handA].grip) {
    const oh = 1 - handA, sideO = oh ? 1 : -1;
    const csA = Math.cos(baseA.root.yaw || 0), snA = Math.sin(baseA.root.yaw || 0);
    poseA.hands[oh].pos[0] += sideO * toastPlan.restOutA * wToast * csA;
    poseA.hands[oh].pos[2] -= sideO * toastPlan.restOutA * wToast * snA;
  }
  if (toastPlan?.restOutB && !isSeatedB && !baseB.hands[1 - handB].grip) {
    const oh = 1 - handB, sideO = oh ? 1 : -1;
    const csB = Math.cos(baseB.root.yaw || 0), snB = Math.sin(baseB.root.yaw || 0);
    poseB.hands[oh].pos[0] += sideO * toastPlan.restOutB * wToast * csB;
    poseB.hands[oh].pos[2] -= sideO * toastPlan.restOutB * wToast * snB;
  }

  poseA.hands[handA] = {
    ...baseA.hands[handA],
    pos: curGripA,
    swivel: lerp(baseA.hands[handA].swivel ?? (isSeatedA ? -0.58 : (figureA.standingSwivel ?? -0.72)), targetSwA, wToast),
    roll: lerp(baseA.hands[handA].roll ?? (isSeatedA ? 0 : -1.32), -1.12, wToast),
    shape: blendHandShape(baseA.hands[handA].shape, GESTURE_HAND_SHAPES.glass_hold, wToast),
    grip: gripAnchorA ? { obj: glassA, hand: handA, anchor: gripAnchorA } : baseA.hands[handA].grip,
  };
  poseB.hands[handB] = {
    ...baseB.hands[handB],
    pos: curGripB,
    swivel: lerp(baseB.hands[handB].swivel ?? (isSeatedB ? -0.58 : (figureB.standingSwivel ?? -0.72)), targetSwB, wToast),
    roll: lerp(baseB.hands[handB].roll ?? (isSeatedB ? 0 : -1.32), -1.12, wToast),
    shape: blendHandShape(baseB.hands[handB].shape, GESTURE_HAND_SHAPES.glass_hold, wToast),
    grip: gripAnchorB ? { obj: glassB, hand: handB, anchor: gripAnchorB } : baseB.hands[handB].grip,
  };

  holdToastGlass(figureA, poseA, glassA, gStateA, handA);
  holdToastGlass(figureB, poseB, glassB, gStateB, handB);
  if (gripAnchorA) poseA.gripTargets = [{ obj: glassA, hand: handA, anchor: gripAnchorA }];
  if (gripAnchorB) poseB.gripTargets = [{ obj: glassB, hand: handB, anchor: gripAnchorB }];

  const gAId = glassA?.userData?.nx?.prop?.id || glassA?.name || 'glassA';
  const gBId = glassB?.userData?.nx?.prop?.id || glassB?.name || 'glassB';
  const allow = [
    [gAId, gBId],
    [figureA.name, gAId, handA ? 'handL' : 'handR', gAId],
    [figureB.name, gBId, handB ? 'handL' : 'handR', gBId],
  ];

  const contacts = {
    active: true,
    kind: 'glass_toast',
    clinkPoint: [clinkMid.x, clinkMid.y + 0.042, clinkMid.z],
    rimGap,
    rimCenterHorizDist: horizDist,
    minHorizReq,
    allow,
  };
  poseA.contacts = contacts;
  poseB.contacts = contacts;
  return { poseA, poseB, glassA: gStateA, glassB: gStateB, clinkPoint: contacts.clinkPoint, contacts };
}

function planToastClearance(figureA, figureB, baseA, baseB, glassA, glassB, opts) {
  const needsSolve = Boolean(figureA.garments || figureB.garments || isRelaxedArm(figureA) || isRelaxedArm(figureB));
  if (!needsSolve) return null;

  const map = getPairCacheMap(figureA, figureB);
  const handA = opts.handA ?? 0;
  const handB = opts.handB ?? 0;
  const key = [
    'toast', handA, handB,
    baseA.root.x.toFixed(4), baseA.root.z.toFixed(4), (baseA.root.yaw || 0).toFixed(3), baseA.hips.dy.toFixed(4),
    baseB.root.x.toFixed(4), baseB.root.z.toFixed(4), (baseB.root.yaw || 0).toFixed(3), baseB.hips.dy.toFixed(4),
  ].join('|');
  if (map.has(key)) return map.get(key);

  const savedA = figureA.pose;
  const savedB = figureB.pose;
  const plan = {
    swivelA: isRelaxedArm(figureA) ? 0.16 : -0.62,
    swivelB: isRelaxedArm(figureB) ? 0.16 : -0.62,
    restOutA: 0,
    restOutB: 0,
  };
  const uProbe = [0.22, 0.45, 0.72];

  restClothes([figureA, figureB], () => {
    const outA = bodyOutlineOf(figureA);
    const outB = bodyOutlineOf(figureB);

    const pickOne = (isA) => {
      const fig = isA ? figureA : figureB;
      const ownOut = isA ? outA : outB;
      const hand = isA ? handA : handB;
      const rel = isRelaxedArm(fig);
      const grid = rel ? [0.06, 0.16, 0.26, 0.36, 0.48, 0.60] : [-0.56, -0.64, -0.74, -0.84];
      let bestSw = grid[0], bestCost = Infinity;
      for (const sw of grid) {
        if (isA) plan.swivelA = sw; else plan.swivelB = sw;
        let maxD = -Infinity, maxP = 0;
        for (const up of uProbe) {
          const r = poseGlassToast(figureA, figureB, baseA, baseB, glassA, glassB, up, { ...opts, _toastPlan: plan });
          fig.applyPose(isA ? r.poseA : r.poseB);
          ownOut.update(null, { unpressed: true });
          maxD = Math.max(maxD, armDepth(fig, hand, { outline: ownOut, includeHand: true, from06: false, signed: true, skipUpdate: true }));
          maxP = Math.max(maxP, evalArmPosturePenalty(fig, hand));
        }
        const cost = Math.max(0, maxD + 0.0055) * 1800 + maxP + Math.abs(sw - (rel ? 0.16 : -0.62)) * 0.4;
        if (cost < bestCost) { bestCost = cost; bestSw = sw; }
      }
      if (isA) plan.swivelA = bestSw; else plan.swivelB = bestSw;

      // Also keep resting opposite hand clear during forward toast lean
      const oh = 1 - hand;
      for (const om of [0, 0.015, 0.030, 0.045, 0.060]) {
        if (isA) plan.restOutA = om * fig.dims.scale; else plan.restOutB = om * fig.dims.scale;
        let maxD = -Infinity;
        for (const up of [0.45]) {
          const r = poseGlassToast(figureA, figureB, baseA, baseB, glassA, glassB, up, { ...opts, _toastPlan: plan });
          fig.applyPose(isA ? r.poseA : r.poseB);
          ownOut.update(null, { unpressed: true });
          maxD = Math.max(maxD, armDepth(fig, oh, { outline: ownOut, includeHand: true, from06: false, signed: true, skipUpdate: true }));
        }
        if (maxD <= -0.004) break;
      }
    };

    pickOne(true);
    pickOne(false);
  });

  if (savedA) { figureA.applyPose(savedA); figureA.root.updateMatrixWorld(true); }
  if (savedB) { figureB.applyPose(savedB); figureB.root.updateMatrixWorld(true); }

  if (map.size > 32) map.clear();
  map.set(key, plan);
  return plan;
}

/**
 * Applies `poseGlassToast` to both figures AND aligns both tumblers cleanly to each
 * figure's solved grasp point (guaranteeing 0.000 mm grip slip).
 */
export function applyGlassToast(figureA, figureB, baseA, baseB, glassA, glassB, u, opts = {}) {
  const res = poseGlassToast(figureA, figureB, baseA, baseB, glassA, glassB, u, opts);
  const handA = opts.handA ?? 0;
  const handB = opts.handB ?? 0;
  const stage = figureA.root.parent;

  figureA.applyPose(res.poseA);
  figureB.applyPose(res.poseB);

  const alignGlass = (fig, handIdx, glass, gState) => {
    if (!glass || !glass.isObject3D) return;
    const q = new T.Quaternion(gState.quat[0], gState.quat[1], gState.quat[2], gState.quat[3]);
    const grip = glass.userData?.anchors?.grip;
    const solvedGrasp = fig.state.hands[handIdx].grasp;
    if (grip?.isObject3D) {
      alignAnchorTo(glass, grip, stage, [solvedGrasp.x, solvedGrasp.y, solvedGrasp.z], q);
    } else {
      setStageTransform(glass, stage, new T.Vector3(gState.pos[0], gState.pos[1], gState.pos[2]), q);
    }
    if (glass.userData?.nx?.prop) glass.userData.nx.prop.held = true;
  };

  alignGlass(figureA, handA, glassA, res.glassA);
  alignGlass(figureB, handB, glassB, res.glassB);
  return res;
}

function evalComfortPatCore(giver, receiver, baseG, baseR, uc, opts, patPlan) {
  const poseG = clonePose(baseG);
  const poseR = clonePose(baseR);

  const sG = giver.dims.scale;
  const sR = receiver.dims.scale;
  const handG = opts.hand ?? resolveDominantHand(giver, opts);
  const sideG = handG ? 1 : -1;
  const isSeatedG = baseG.hips.dy < giver.dims.hipStand * 0.82;

  const wReach = smoothTrap(uc, 0.0, 0.34, 0.66, 1.0);
  const wGaze = smoothTrap(uc, 0.06, 0.34, 0.72, 1.0);
  const wHold = smoothTrap(uc, 0.32, 0.38, 0.64, 0.70);

  const fkG0 = evalPoseFK(giver, baseG);
  const fkR0 = evalPoseFK(receiver, baseR);
  let targetShIdx;
  if (opts.targetShoulder === 0 || opts.targetShoulder === 'right') targetShIdx = 0;
  else if (opts.targetShoulder === 1 || opts.targetShoulder === 'left') targetShIdx = 1;
  else {
    const d0 = fkG0.shoulderStage[handG].distanceTo(fkR0.shoulderStage[0]);
    const d1 = fkG0.shoulderStage[handG].distanceTo(fkR0.shoulderStage[1]);
    targetShIdx = d0 <= d1 ? 0 : 1;
  }

  const toGiverX = fkG0.headStagePos.x - fkR0.headStagePos.x;
  const toGiverY = fkG0.headStagePos.y - fkR0.headStagePos.y;
  const toGiverZ = fkG0.headStagePos.z - fkR0.headStagePos.z;
  const horizR = Math.hypot(toGiverX, toGiverZ);
  const rawYawR = wrapAngle(Math.atan2(toGiverX, toGiverZ) - ((baseR.root.yaw || 0) + (baseR.hips.yaw || 0)));
  const rawPitchR = Math.atan2(-toGiverY, Math.max(0.12, horizR));

  const clampedYawR = clamp(rawYawR, -0.78, 0.78);
  const clampedPitchR = clamp(rawPitchR, -0.34, 0.28);
  const targetShSide = targetShIdx ? 1 : -1;
  const effYawR = Math.abs(clampedYawR) < 0.06 ? clampedYawR + targetShSide * 0.08 : clampedYawR;
  const rSpineYaw = clamp(effYawR * 0.30, -0.28, 0.28) * wGaze;
  const rHeadYaw = (effYawR - clamp(effYawR * 0.30, -0.28, 0.28)) * wGaze;
  const rHeadPitch = (clampedPitchR + 0.055) * wGaze;
  const rHeadRoll = clamp(effYawR * 0.08 + targetShSide * 0.04, -0.09, 0.09) * wGaze;

  poseR.spine.yaw = (baseR.spine.yaw || 0) + rSpineYaw;
  poseR.head.yaw = (baseR.head.yaw || 0) + rHeadYaw;
  poseR.head.pitch = (baseR.head.pitch || 0) + rHeadPitch;
  poseR.head.roll = (baseR.head.roll || 0) + rHeadRoll;
  poseR.spineDistribution = buildSpineDist(poseR.spine, baseR);

  const fkR = evalPoseFK(receiver, poseR);
  const shR = fkR.shoulderStage[targetShIdx];

  if (baseR.hips.dy >= receiver.dims.hipStand * 0.82) {
    const csR = Math.cos(baseR.root.yaw || 0), snR = Math.sin(baseR.root.yaw || 0);
    for (let i = 0; i < 2; i++) {
      if (!baseR.hands[i].grip) {
        const pushR = (patPlan?.restOutR?.[i] || 0) * wGaze * (i ? 1 : -1);
        poseR.hands[i] = {
          ...baseR.hands[i],
          pos: [
            baseR.hands[i].pos[0] + (fkR.shoulderStage[i].x - fkR0.shoulderStage[i].x) + pushR * csR,
            baseR.hands[i].pos[1] + (fkR.shoulderStage[i].y - fkR0.shoulderStage[i].y),
            baseR.hands[i].pos[2] + (fkR.shoulderStage[i].z - fkR0.shoulderStage[i].z) - pushR * snR,
          ],
        };
      }
    }
  }

  const toShX = shR.x - fkG0.shoulderStage[handG].x;
  const toShY = shR.y - fkG0.shoulderStage[handG].y;
  const toShZ = shR.z - fkG0.shoulderStage[handG].z;
  const distToSh = Math.hypot(toShX, toShY, toShZ);
  const giverLeanNeeded = Math.max(0, distToSh - giver.dims.armReach * 0.70);
  const downNeed = Math.max(0, -toShY - 0.14 * sG);

  const rawYawG = wrapAngle(Math.atan2(shR.x - baseG.root.x, shR.z - baseG.root.z) - (baseG.root.yaw || 0));
  const gSpinePitch = clamp(0.08 + giverLeanNeeded * 0.75 + downNeed * 0.55, 0.06, 0.38) * wReach;
  const gSpineYaw = clamp(rawYawG * 0.38, -0.32, 0.32) * wReach;
  const gHeadYaw = clamp(rawYawG * 0.45, -0.45, 0.45) * wReach;
  const gHeadPitch = clamp(Math.atan2(-(fkR.headStagePos.y - fkG0.headStagePos.y), Math.max(0.20, horizR)) - gSpinePitch * 0.5, -0.22, 0.32) * wReach;
  const gHipDrop = !isSeatedG && downNeed > 0.12 ? clamp((downNeed - 0.12) * 0.45, 0, 0.12 * sG) * wReach : 0;

  poseG.hips.dy = baseG.hips.dy - gHipDrop;
  poseG.hips.dz = (baseG.hips.dz || 0) + (!isSeatedG ? clamp(giverLeanNeeded * 0.12, 0, 0.04 * sG) * wReach : 0);
  clampHipHeightForFeet(giver, poseG);

  poseG.spine.pitch = (baseG.spine.pitch || 0) + gSpinePitch;
  poseG.spine.yaw = (baseG.spine.yaw || 0) + gSpineYaw;
  poseG.head.pitch = (baseG.head.pitch || 0) + gHeadPitch;
  poseG.head.yaw = (baseG.head.yaw || 0) + gHeadYaw;
  poseG.head.roll = (baseG.head.roll || 0) - sideG * 0.05 * wReach;
  poseG.spineDistribution = buildSpineDist(poseG.spine, baseG);

  const fkG = evalPoseFK(giver, poseG);
  const shG = fkG.shoulderStage[handG];

  const legFillR = 0.94 + 0.06 * receiver.build;
  const deltoidR = 0.062 * legFillR * sR;

  // Outward normal on outer-upper deltoid / shoulder cap (laterally away from receiver's neck!)
  const nDeltoid = new T.Vector3(shG.x - shR.x, 0, shG.z - shR.z);
  if (nDeltoid.lengthSq() > 1e-6) nDeltoid.normalize().multiplyScalar(patPlan ? 0.35 : 0.55);
  else nDeltoid.set(0, 0, 0);
  const outLatX = targetShSide * Math.cos(baseR.root.yaw || 0);
  const outLatZ = -targetShSide * Math.sin(baseR.root.yaw || 0);
  if (patPlan?.outBias) {
    // Bias squarely onto outer shoulder deltoid / upper shoulder blade, away from receiver's neck
    nDeltoid.x += outLatX * patPlan.outBias;
    nDeltoid.z += outLatZ * patPlan.outBias;
  }
  const upDiff = shR.y - shG.y;
  const nY = patPlan
    ? (upDiff > 0.06 ? clamp(0.72 - upDiff * 1.4, 0.36, 0.68) : 0.68)
    : 0.84;
  nDeltoid.y += nY;
  nDeltoid.normalize();

  // Palm-down tangent onto outer deltoid / upper shoulder blade: fingers drape backward & outward
  // across the shoulder crest rather than pointing upward beside the neck!
  const fingerDir = new T.Vector3(shR.x - shG.x, patPlan ? -0.22 : -0.2, shR.z - shG.z);
  if (patPlan) {
    fingerDir.x += outLatX * 0.28;
    fingerDir.z += outLatZ * 0.28;
    fingerDir.addScaledVector(nDeltoid, -fingerDir.dot(nDeltoid));
  }
  if (fingerDir.lengthSq() < 1e-6) fingerDir.set(0, 0, 1);
  else fingerDir.normalize();
  const palmQuat = buildPalmQuat(nDeltoid, fingerDir);

  // Rhythmic gentle pats (>= 2 complete pats during hold [0.34, 0.66]; patCount=2.0 puts peak touch right at u=0.50!)
  const patPhase = clamp((uc - 0.34) / 0.32, 0, 1);
  const patCount = patPlan ? 2.0 : 2.5;
  const patOsc = 0.5 - 0.5 * Math.cos(tau * patCount * patPhase);
  const baseTouchGap = patPlan?.touchGap ?? 0.012;
  const gapAtHold = baseTouchGap + (patPlan ? 0.014 : 0.012) * patOsc * wHold;

  // Center the palm pad (not the wrist bone!) directly on the outer deltoid cap when patPlan is active
  const wristBack = patPlan ? 0.042 * sG : 0;
  const patContact = [
    shR.x + nDeltoid.x * (deltoidR + gapAtHold) - fingerDir.x * wristBack,
    shR.y + nDeltoid.y * (deltoidR + gapAtHold) - fingerDir.y * wristBack,
    shR.z + nDeltoid.z * (deltoidR + gapAtHold) - fingerDir.z * wristBack,
  ];

  const clampedTarget = clampHandTargetToReach(patContact, shG, giver.dims.armReach, 0.92, 0.20);
  const minClear = patPlan ? 0 : deltoidR + 0.008;
  const enforceOutsideDeltoid = (pt) => {
    if (minClear <= 0) return pt;
    const dx = pt[0] - shR.x;
    const dy = pt[1] - shR.y;
    const dz = pt[2] - shR.z;
    const dist = Math.hypot(dx, dy, dz);
    if (dist < minClear) {
      if (dist > 1e-6) {
        const k = minClear / dist;
        return [shR.x + dx * k, shR.y + dy * k, shR.z + dz * k];
      }
      return [shR.x + nDeltoid.x * minClear, shR.y + nDeltoid.y * minClear, shR.z + nDeltoid.z * minClear];
    }
    return pt;
  };

  const safeTarget = enforceOutsideDeltoid(clampedTarget);
  const fromH = baseG.hands[handG];
  const fromPosG = !isSeatedG
    ? [
        fromH.pos[0] + (shG.x - fkG0.shoulderStage[handG].x),
        fromH.pos[1] + (shG.y - fkG0.shoulderStage[handG].y),
        fromH.pos[2] + (shG.z - fkG0.shoulderStage[handG].z),
      ]
    : fromH.pos;
  const transitArc = Math.sin(pi * wReach);
  let handPos = blendHandArc(fromPosG, safeTarget, shG, wReach, sG, {
    bow: patPlan?.bow ?? 0.09,
    lift: patPlan?.lift ?? 0.025,
    rootYaw: baseG.root.yaw || 0,
    side: sideG,
    nearExtended: !isSeatedG,
  });
  const transitLift = patPlan ? 0.105 : 0.055;
  handPos[0] += nDeltoid.x * transitLift * sG * transitArc;
  handPos[1] += nDeltoid.y * transitLift * sG * transitArc;
  handPos[2] += nDeltoid.z * transitLift * sG * transitArc;

  const gx = shG.x - shR.x;
  const gz = shG.z - shR.z;
  const gl = Math.hypot(gx, gz) || 1;
  const away = ((handPos[0] - shR.x) * gx + (handPos[2] - shR.z) * gz) / gl;
  const level = clamp((handPos[1] - shR.y + 0.02 * sG) / (0.24 * sG), -1, 1);
  const lack = (deltoidR + 0.045) * Math.cos(0.5 * pi * level) ** 2 - away;
  const berth = (lack <= -0.05 ? 0 : lack >= 0.05 ? lack : (lack + 0.05) ** 2 / 0.2) * (1 - glide(patPlan ? 0.87 : 0.9, 1, wReach));
  handPos[0] += (gx / gl) * berth;
  handPos[2] += (gz / gl) * berth;
  if (!patPlan) {
    const near = new T.Vector3(handPos[0] - shR.x, handPos[1] - shR.y, handPos[2] - shR.z);
    const slack = minClear - near.length();
    if (slack > -0.03 && slack < 0.03) {
      near.setLength(near.length() + (slack + 0.03) ** 2 / 0.12 * (1 - wHold));
      handPos = [shR.x + near.x, shR.y + near.y, shR.z + near.z];
    }
    handPos = enforceOutsideDeltoid(handPos);
  }

  if (!isSeatedG && !baseG.hands[1 - handG].grip) {
    const oh = 1 - handG;
    const pushG = (patPlan?.restOutG || 0) * wReach * (oh ? 1 : -1);
    const csG = Math.cos(baseG.root.yaw || 0), snG = Math.sin(baseG.root.yaw || 0);
    poseG.hands[oh] = {
      ...baseG.hands[oh],
      pos: [
        baseG.hands[oh].pos[0] + (fkG.shoulderStage[oh].x - fkG0.shoulderStage[oh].x) + pushG * csG,
        baseG.hands[oh].pos[1] + (fkG.shoulderStage[oh].y - fkG0.shoulderStage[oh].y),
        baseG.hands[oh].pos[2] + (fkG.shoulderStage[oh].z - fkG0.shoulderStage[oh].z) - pushG * snG,
      ],
    };
  }

  const relG = isRelaxedArm(giver);
  const nomSwivel = lerp(
    fromH.swivel ?? (isSeatedG ? -0.58 : (giver.standingSwivel ?? -0.72)),
    patPlan?.swivel ?? (relG ? 0.24 : -0.68),
    wReach,
  );
  const handRoll = lerp(fromH.roll ?? (isSeatedG ? 0 : -1.32), -0.35, wReach);
  const handShape = blendHandShape(fromH.shape, GESTURE_HAND_SHAPES.pat_palm, wReach);

  let effSwivel = nomSwivel;
  if (!patPlan) {
    const swRes = bisectElbowSwivelOutsideTorso(
      giver,
      fkG,
      handG,
      handPos,
      nomSwivel,
      handRoll,
      handShape,
      fromH.floor,
      receiver,
      fkR,
      { armPad: 0.042, targetQ: 1.03 },
    );
    effSwivel = lerp(nomSwivel, swRes.swivel, glide(0, 0.14, wReach));
  }

  poseG.hands[handG] = {
    ...fromH,
    pos: handPos,
    quat: palmQuat,
    hold: glide(0.14, 0.88, wReach) * 0.85,
    swivel: effSwivel,
    roll: handRoll,
    shape: handShape,
  };

  const deltoidGap = Math.hypot(handPos[0] - shR.x, handPos[1] - shR.y, handPos[2] - shR.z) - deltoidR;
  const allow = [
    [giver.name, receiver.name, handG ? 'handL' : 'handR', targetShIdx ? 'upperArmL' : 'upperArmR'],
    [giver.name, receiver.name, handG ? 'handL' : 'handR', 'torsoUpper'],
    [giver.name, receiver.name, handG ? 'forearmL' : 'forearmR', targetShIdx ? 'upperArmL' : 'upperArmR'],
  ];

  const contacts = {
    active: true,
    kind: 'comfort_pat',
    deltoidGap,
    deltoidRadius: deltoidR,
    targetShoulder: targetShIdx,
    patCount: 2,
    receiverGazeYaw: poseR.head.yaw + poseR.spine.yaw,
    allow,
  };
  poseG.contacts = contacts;
  poseR.contacts = contacts;
  return { poseG, poseR, contacts };
}

function planPatClearance(giver, receiver, baseG, baseR, opts) {
  const needsSolve = Boolean(
    isRelaxedArm(giver) ||
    isRelaxedArm(receiver) ||
    giver.hands?.[0]?.articulated ||
    receiver.hands?.[0]?.articulated,
  );
  if (!needsSolve) return null;

  const map = getPairCacheMap(giver, receiver);
  const handG = opts.hand ?? resolveDominantHand(giver, opts);
  const key = [
    'pat', handG, opts.targetShoulder ?? 'auto',
    baseG.root.x.toFixed(4), baseG.root.z.toFixed(4), (baseG.root.yaw || 0).toFixed(3), baseG.hips.dy.toFixed(4),
    baseR.root.x.toFixed(4), baseR.root.z.toFixed(4), (baseR.root.yaw || 0).toFixed(3), baseR.hips.dy.toFixed(4),
  ].join('|');
  if (map.has(key)) return map.get(key);

  const savedG = giver.pose;
  const savedR = receiver.pose;
  const relG = isRelaxedArm(giver);
  const plan = {
    swivel: relG ? 0.24 : -0.68,
    touchGap: 0.044,
    outBias: 0.42,
    bow: 0.12,
    lift: 0.05,
    restOutG: 0,
    restOutR: [0, 0],
  };
  const uProbe = [0.16, 0.295, 0.38, 0.50, 0.62, 0.705, 0.78];

  restClothes([giver, receiver], () => {
    const outG = bodyOutlineOf(giver);
    const outR = bodyOutlineOf(receiver);

    const swGrid = relG ? [0.08, 0.22, 0.36, 0.50, 0.64] : [-0.58, -0.70, -0.82, -0.94];
    const biasGrid = [0.58, 0.76, 0.94];

    let best = { ...plan };
    let bestCost = Infinity;

    for (const outBias of biasGrid) {
      let cleanFound = false;
      for (const sw of swGrid) {
        // Bisect `touchGap` directly at peak contact (u = 0.50) against exact dressed shoulder + trunk solids
        // so the palm pad sits 1.5..3.0 mm off the outer deltoid surface (<= 4 mm contact, 0 mm clip!).
        const probe0 = evalComfortPatCore(giver, receiver, baseG, baseR, 0.50, opts, { ...plan, swivel: sw, outBias, touchGap: 0.02, bow: 0.13, lift: 0.055 });
        const targetShIdx = probe0.contacts.targetShoulder;
        let lo = -0.015, hi = 0.065;
        for (let k = 0; k < 10; k++) {
          const mid = 0.5 * (lo + hi);
          const rc = evalComfortPatCore(giver, receiver, baseG, baseR, 0.50, opts, { ...plan, swivel: sw, outBias, touchGap: mid, bow: 0.13, lift: 0.055 });
          giver.applyPose(rc.poseG);
          receiver.applyPose(rc.poseR);
          outR.update(null, { unpressed: true });
          const st = measureHandToShoulderStats(giver, handG, receiver, targetShIdx, outR);
          // Target maxD === -0.0004 (~1.5..2.5 mm crisp surface contact, strictly <= 4 mm & 0 mm clip!)
          if (st.maxD > -0.0004) lo = mid;
          else hi = mid;
        }
        const cand = { ...plan, swivel: sw, outBias, touchGap: 0.5 * (lo + hi), bow: 0.13, lift: 0.055 };

        let maxOwn = -Infinity, maxOther = -Infinity, maxAA = -Infinity, maxSurfD = -Infinity;
        let peakGap = Infinity, peakTipGap = Infinity, maxPost = 0;
        for (const up of uProbe) {
          const r = evalComfortPatCore(giver, receiver, baseG, baseR, up, opts, cand);
          giver.applyPose(r.poseG);
          receiver.applyPose(r.poseR);
          outG.update(null, { unpressed: true });
          outR.update(null, { unpressed: true });
          maxOwn = Math.max(maxOwn, armDepth(giver, handG, { outline: outG, includeHand: true, from06: false, signed: true, skipUpdate: true }));
          // Check forearm/upperarm (without hand) against receiver trunk & non-target arm, and exact hand against target shoulder!
          const st = measureHandToShoulderStats(giver, handG, receiver, targetShIdx, outR);
          maxSurfD = Math.max(maxSurfD, st.maxD);
          if (Math.abs(up - 0.50) < 0.02) {
            peakGap = st.palmGap;
            peakTipGap = st.tipGap;
          }
          maxOther = Math.max(maxOther, measureArmVsOtherOutline(giver, handG, outG, outR));
          maxAA = Math.max(
            maxAA,
            measureArmVsArmDepth(giver, handG, outG, receiver, 1 - targetShIdx, outR, true),
          );
          maxPost = Math.max(maxPost, evalArmPosturePenalty(giver, handG));
        }

        const cost =
          Math.max(0, maxSurfD + 0.0002) * 45000 +
          Math.max(0, peakGap - 0.0032) * 42000 +
          Math.max(0, peakTipGap - 0.018) * 6000 +
          Math.max(0, maxAA + 0.006) * 35000 +
          Math.max(0, maxOther + 0.0006) * 30000 +
          Math.max(0, maxOwn + 0.005) * 25000 +
          maxPost +
          Math.abs(outBias - 0.74) * 0.5;
        if (cost < bestCost) {
          bestCost = cost;
          best = cand;
        }
        if (
          maxSurfD <= -0.0001 &&
          peakGap <= 0.0032 &&
          maxAA <= -0.005 &&
          maxOther <= -0.0004 &&
          maxOwn <= -0.004 &&
          maxPost <= 1e-4
        ) {
          cleanFound = true;
          break;
        }
      }
      if (cleanFound) break;
    }

    Object.assign(plan, best);

    // Clear resting hands of giver and receiver during sympathetic lean/turn
    for (const om of [0, 0.015, 0.030, 0.045]) {
      plan.restOutG = om * giver.dims.scale;
      const r = evalComfortPatCore(giver, receiver, baseG, baseR, 0.50, opts, plan);
      giver.applyPose(r.poseG);
      outG.update(null, { unpressed: true });
      if (armDepth(giver, 1 - handG, { outline: outG, includeHand: true, from06: false, signed: true, skipUpdate: true }) <= -0.004) break;
    }
    for (let h = 0; h < 2; h++) {
      for (const om of [0, 0.015, 0.030, 0.045]) {
        plan.restOutR[h] = om * receiver.dims.scale;
        const r = evalComfortPatCore(giver, receiver, baseG, baseR, 0.50, opts, plan);
        receiver.applyPose(r.poseR);
        outR.update(null, { unpressed: true });
        if (armDepth(receiver, h, { outline: outR, includeHand: true, from06: false, signed: true, skipUpdate: true }) <= -0.004) break;
      }
    }
  });

  if (savedG) { giver.applyPose(savedG); giver.root.updateMatrixWorld(true); }
  if (savedR) { receiver.applyPose(savedR); receiver.root.updateMatrixWorld(true); }

  if (map.size > 32) map.clear();
  map.set(key, plan);
  return plan;
}

/**
 * Comfort Pat (`poseComfortPat`):
 * - Giver palm lands cleanly outside receiver's dressed deltoid with >= 2 rhythmic gentle pats
 *   (strictly zero shoulder/arm/trunk penetration).
 * - Receiver turns gaze smoothly toward giver.
 * - Supports standing+standing, asymmetric height pairs, AND seated+standing pairs!
 * - Exact boundary identity at u <= 0 and u >= 1.
 */
export function poseComfortPat(giver, receiver, baseG, baseR, u, opts = {}) {
  const uc = clamp(Number.isFinite(u) ? u : 0, 0, 1);
  if (uc <= 0 || uc >= 1) {
    const poseG = clonePose(baseG);
    const poseR = clonePose(baseR);
    const contacts = { active: false, kind: 'comfort_pat', deltoidGap: Infinity, patCount: 0, allow: [] };
    poseG.contacts = contacts;
    poseR.contacts = contacts;
    return { poseG, poseR, contacts };
  }
  const patPlan = planPatClearance(giver, receiver, baseG, baseR, opts);
  return evalComfortPatCore(giver, receiver, baseG, baseR, uc, opts, patPlan);
}

// ── 3. Frozen Gesture Catalog ────────────────────────────────────────────────

export const GESTURE_CATALOG = Object.freeze({
  EMOTIONAL_GESTURES,
  INTERACTION_GESTURES,
  GESTURE_HAND_SHAPES,
  poseEmotionalGesture,
  poseSurprise,
  poseAnger,
  poseRhetoric,
  poseLaugh,
  poseGriefSigh,
  poseShrug,
  poseBeckon,
  poseDismiss,
  poseHug,
  poseKiss,
  poseRestHeadOnInstrument,
  poseGlassToast,
  applyGlassToast,
  poseComfortPat,
});
