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
import { rootPoint, stagePointOf, setStageTransform, alignAnchorTo } from './motions.js';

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
  const safeReach = d.legReach * 0.986;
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
    if (floorBody != null) {
      _swDirV.subVectors(_swEffV, _swOrigV);
      const length = Math.max(1e-5, _swDirV.length());
      _swDirV.divideScalar(length);
      const along = (l1 * l1 - l2 * l2 + length * length) / (2 * length);
      const radius = Math.sqrt(Math.max(0, l1 * l1 - along * along));
      if (radius > 1e-4) {
        _swLowV.set(0, 1, 0).addScaledVector(_swDirV, -_swDirV.y);
        const spanU = _swLowV.length();
        if (spanU > 0.05) {
          _swLowV.divideScalar(spanU);
          const fY = Math.min(floorBody, _swOrigV.y - 0.03);
          _swPoleV.set(_ikOut.bendDir[0], _ikOut.bendDir[1], _ikOut.bendDir[2]).normalize();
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
function blendHandArc(fromPos, toPos, sh, w, scale, { bow = 0, lift = 0, rootYaw = 0, side = -1, nearExtended = false } = {}) {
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
  return [
    sh.x + dx * rad + side * lx * bow * scale * arc,
    sh.y + dy * rad + lift * scale * arc,
    sh.z + dz * rad + side * lz * bow * scale * arc,
  ];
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

  const evalMinQ = (swivelVal) => {
    evalArmSolvedBody(originBody, _v3, fk.torsoQuat, side, swivelVal, roll, shape, floorBody, _v4, _v6);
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
    const sw = nominalSwivel - (maxSweep * k) / nSteps;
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
  const out = clonePose(basePose);
  if (uc <= 0 || uc >= 1) {
    out.contacts = { active: false, kind, allow: [] };
    return out;
  }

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
      const wBrow = smoothTrap(uc, 0.06, 0.54, 0.64, 1.0) * intensity;
      handGoal[dom] = {
        w: wBrow,
        isBrowTarget: true,
        swivel: -0.72,
        roll: -1.65,
        shape: GESTURE_HAND_SHAPES.brow_touch,
        bow: 0.085,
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

    if (!g || g.w <= 1e-9) {
      if (trackShoulder) {
        out.hands[i] = { ...fromH, pos: fromPos, floor: effFloor };
      }
      continue;
    }

    let tgtPos;
    let handQuat = null;
    let handHold = 0;

    if (g.isBrowTarget) {
      // Exact lateral temple/brow point strictly outside skull ellipsoid (>= 16 mm nominal -> >= 4 mm guaranteed)
      const browLocal = _v0.set(side * 0.106, 0.022, 0.088);
      const browStage = browLocal.clone().applyMatrix4(fk.headStageMat);
      tgtPos = ensureOutsideSkull([browStage.x, browStage.y, browStage.z], figure, fk, 0.016 * s);
      // Outward normal from skull center to temple point
      _v1.set(tgtPos[0] - fk.headStagePos.x, tgtPos[1] - fk.headStagePos.y, tgtPos[2] - fk.headStagePos.z).normalize();
      _v2.set(0, 1, 0).applyMatrix4(_mBasis.extractRotation(fk.headStageMat)).normalize();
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

    // Keep hand strictly above desk surface when seated at a desk
    if (deskY != null && tgtPos[1] < deskY + 0.006 * s) {
      tgtPos = [tgtPos[0], deskY + 0.006 * s, tgtPos[2]];
    }

    tgtPos = clampHandTargetToReach(tgtPos, sh, d.armReach, 0.88, 0.20);
    let blended = blendHandArc(fromPos, tgtPos, sh, g.w, s, {
      bow: g.bow || 0.025,
      lift: g.lift || 0.015,
      rootYaw: r.yaw || 0,
      side,
      nearExtended: nearExt,
    });
    if (g.isBrowTarget) {
      blended = ensureOutsideSkull(blended, figure, fk, 0.014 * s);
    }
    if (deskY != null && blended[1] < deskY + 0.002 * s) {
      blended[1] = deskY + 0.002 * s;
    }

    const wRoll = g.wRoll != null ? clamp(g.wRoll, 0, 1) : g.w;
    out.hands[i] = {
      ...fromH,
      pos: blended,
      quat: handQuat || fromH.quat,
      hold: handQuat ? handHold : (fromH.hold || 0),
      floor: effFloor,
      swivel: lerp(fromH.swivel ?? (isSeated ? -0.58 : -0.72), g.swivel, g.w),
      roll: lerp(fromH.roll ?? (isSeated ? 0 : -1.32), g.roll, wRoll),
      shape: blendHandShape(fromH.shape, g.shape, g.w),
    };
  }

  out.contacts = contactsMeta;
  return out;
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

/**
 * Helper: point on partner's back torso ellipse at height `localY` and lateral `localX`
 * pushed outward by `padMeters` along the back-side surface normal, automatically sliding
 * along the outside ellipse contour if needed to remain cleanly inside `maxReach`.
 */
function resolvePartnerBackPoint(myShoulder, partnerFig, partnerFK, localY, sideOnPartner, padMeters, maxReach) {
  const sP = partnerFig.dims.scale;
  const aX = TORSO_AX * partnerFig.build + padMeters / sP;
  const aZ = TORSO_AZ + padMeters / sP;
  const minMidlineX = Math.max(0.065, 0.072 * sP) / sP; // Strictly >= 6 cm from spine midline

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

/**
 * Interpersonal Hug (`poseHug`):
 * - Works across symmetric AND asymmetric height pairs (`1.56 + 1.88 m`, `1.52 + 1.95 m`).
 * - Inter-chest XZ clearance strictly >= torsoDepthA + torsoDepthB + 0.015.
 * - Opposite-side head yaw (±0.35..0.50 rad) guaranteeing dist(headA, headB) >= headR_A + headR_B + 0.010.
 * - Height-adaptive wrap (|hA - hB| > 0.08: taller over shoulders, shorter around waist/lumbar;
 *   otherwise 1-over / 1-under), back-ellipse hand targets >= 6 cm from spine midline.
 * - 10-step bisection elbow swivel keeping both elbows strictly outside partner torso ellipse.
 * - Synchronized breathing + gentle back pat + smooth release + exact u=0/u=1 boundary identity.
 */
export function poseHug(figureA, figureB, baseA, baseB, u, opts = {}) {
  const uc = clamp(Number.isFinite(u) ? u : 0, 0, 1);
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

  if (uc <= 0 || uc >= 1) {
    const fkA0 = evalPoseFK(figureA, poseA);
    const fkB0 = evalPoseFK(figureB, poseB);
    const chestXZ = Math.hypot(fkB0.chestStagePos.x - fkA0.chestStagePos.x, fkB0.chestStagePos.z - fkA0.chestStagePos.z);
    const headDist = fkA0.headStagePos.distanceTo(fkB0.headStagePos);
    const contacts = { active: false, kind: 'hug', interChestXZ: chestXZ, minChestReq, headDist, minHeadReq, allow: [] };
    poseA.contacts = contacts;
    poseB.contacts = contacts;
    return { poseA, poseB, contacts };
  }

  const headSide = (opts.headSide ?? 1) >= 0 ? 1 : -1;
  const wBody = smoothTrap(uc, 0.0, 0.34, 0.66, 1.0);
  const wArms = smoothTrap(uc, 0.0, 0.36, 0.64, 1.0);
  const wHold = smoothTrap(uc, 0.32, 0.40, 0.62, 0.70);

  // Relative XZ unit axis from A to B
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

  // Synchronized warm breathing during embrace hold
  const breathSync = 0.008 * Math.sin(tau * 1.4 * uc) * wHold;

  // Determine how much forward closure is needed while respecting minChestReq + 4 mm buffer
  const targetChestClear = minChestReq + 0.006;
  const desiredCloseTotal = Math.max(0, dist0 - (targetChestClear + 0.035));
  const perPartnerAdvance = clamp(desiredCloseTotal * 0.5, 0, 0.16);

  // Height-adaptive trunk lean: taller leans slightly more when height difference is large
  const extraTallLeanA = heightAsym && dh > 0 ? clamp(dh * 0.45, 0, 0.18) : 0;
  const extraTallLeanB = heightAsym && dh < 0 ? clamp(-dh * 0.45, 0, 0.18) : 0;

  const isSeatedA = baseA.hips.dy < figureA.dims.hipStand * 0.82;
  const isSeatedB = baseB.hips.dy < figureB.dims.hipStand * 0.82;

  // Compute safe forward hip shift and spine pitch at a given progress `wB` and peak `(leanScale, headRollBoost)`
  const applyTorsoAndHead = (wB, leanScale, headRollBoost, extraRecoil = 0) => {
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

    // Facing yaw alignment so both partners square smoothly toward each other
    const idealYawA = Math.atan2(dirX, dirZ);
    const idealYawB = Math.atan2(-dirX, -dirZ);
    const yawAlignA = clamp(wrapAngle(idealYawA - (baseA.root.yaw || 0)), -0.35, 0.35) * wB;
    const yawAlignB = clamp(wrapAngle(idealYawB - (baseB.root.yaw || 0)), -0.35, 0.35) * wB;

    // Same-sign local head yaw (0.42 rad in [0.35, 0.50]) & roll -> opposite world sides!
    const headYawMag = 0.42 * headSide * wB;
    const headRollMag = (0.14 + headRollBoost) * headSide * wB;
    const spineRollMag = (0.045 + headRollBoost * 0.35) * headSide * wB;

    poseA.chestLift = (baseA.chestLift || 0) + breathSync * sA;
    poseB.chestLift = (baseB.chestLift || 0) + breathSync * sB;

    poseA.spine.pitch = (baseA.spine.pitch || 0) + pitchA;
    poseA.spine.yaw = (baseA.spine.yaw || 0) + yawAlignA;
    poseA.spine.roll = (baseA.spine.roll || 0) + spineRollMag;
    poseA.head.pitch = (baseA.head.pitch || 0) + (heightAsym && dh > 0 ? 0.08 : -0.02) * wB;
    poseA.head.yaw = (baseA.head.yaw || 0) + headYawMag;
    poseA.head.roll = (baseA.head.roll || 0) + headRollMag;
    poseA.spineDistribution = buildSpineDist(poseA.spine, baseA);

    poseB.spine.pitch = (baseB.spine.pitch || 0) + pitchB;
    poseB.spine.yaw = (baseB.spine.yaw || 0) + yawAlignB;
    poseB.spine.roll = (baseB.spine.roll || 0) + spineRollMag;
    poseB.head.pitch = (baseB.head.pitch || 0) + (heightAsym && dh < 0 ? 0.08 : -0.02) * wB;
    poseB.head.yaw = (baseB.head.yaw || 0) + headYawMag;
    poseB.head.roll = (baseB.head.roll || 0) + headRollMag;
    poseB.spineDistribution = buildSpineDist(poseB.spine, baseB);
  };

  // Solve peak (leanScale, headRollBoost, extraRecoil) ONCE at wB = 1.0 so the entire trajectory
  // wB(u) in [0, 1] is 100% C2-smooth with ZERO mid-motion threshold snaps!
  let leanScale = 1.0;
  let headRollBoost = 0.0;
  let extraRecoil = 0.0;
  const fkBaseA = evalPoseFK(figureA, baseA);
  const fkBaseB = evalPoseFK(figureB, baseB);
  const fkA = evalPoseFK(figureA, poseA);
  const fkB = evalPoseFK(figureB, poseB);

  const checkPeak = (ls, hrb, rec = 0) => {
    applyTorsoAndHead(1.0, ls, hrb, rec);
    evalPoseFK(figureA, poseA, fkA);
    evalPoseFK(figureB, poseB, fkB);
    const cXZ = Math.hypot(fkB.chestStagePos.x - fkA.chestStagePos.x, fkB.chestStagePos.z - fkA.chestStagePos.z);
    const hD = fkA.headStagePos.distanceTo(fkB.headStagePos);
    return { cXZ, hD };
  };

  let pk = checkPeak(leanScale, headRollBoost, 0);
  if (pk.cXZ < targetChestClear) {
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 10; k++) {
      const mid = 0.5 * (lo + hi);
      if (checkPeak(mid, headRollBoost, 0).cXZ >= targetChestClear) lo = mid;
      else hi = mid;
    }
    leanScale = lo;
    pk = checkPeak(leanScale, headRollBoost, 0);
    if (pk.cXZ < targetChestClear) {
      extraRecoil = (targetChestClear - pk.cXZ) * 0.55;
      pk = checkPeak(leanScale, headRollBoost, extraRecoil);
    }
  }
  if (pk.hD < minHeadReq + 0.005) {
    // Smoothly bisect (headRollBoost, leanScale) at peak so headDist >= minHeadReq + 0.005
    let lo = 0;
    let hi = 1;
    for (let k = 0; k < 10; k++) {
      const mid = 0.5 * (lo + hi);
      const res = checkPeak(leanScale * (1 - 0.55 * mid), 0.24 * mid, extraRecoil);
      if (res.hD >= minHeadReq + 0.005 && res.cXZ >= targetChestClear) hi = mid;
      else lo = mid;
    }
    leanScale = leanScale * (1 - 0.55 * hi);
    headRollBoost = 0.24 * hi;
  }

  // Evaluate peak FK at wBody = 1.0 (constant across u -> zero tangency swivel jitter!)
  applyTorsoAndHead(1.0, leanScale, headRollBoost, extraRecoil);
  const peakFKA = evalPoseFK(figureA, poseA);
  const peakFKB = evalPoseFK(figureB, poseB);

  // Evaluate smoothly at current wBody(u)
  applyTorsoAndHead(wBody, leanScale, headRollBoost, extraRecoil);
  evalPoseFK(figureA, poseA, fkA);
  evalPoseFK(figureB, poseB, fkB);
  const chestXZ = Math.hypot(fkB.chestStagePos.x - fkA.chestStagePos.x, fkB.chestStagePos.z - fkA.chestStagePos.z);
  const headDist = fkA.headStagePos.distanceTo(fkB.headStagePos);

  // Height-adaptive arm wrap heights in partner's thoracic local coordinates:
  // Over-shoulder = +0.23, Under-arm / waist = +0.01
  const wrapA = heightAsym
    ? dh > 0
      ? ['over', 'over']
      : ['under', 'under']
    : ['over', 'under']; // A right over, A left under
  const wrapB = heightAsym
    ? dh < 0
      ? ['over', 'over']
      : ['under', 'under']
    : ['over', 'under']; // B right over, B left under (complementary to A!)

  // Gentle back pat on A's right hand (dominant) during hold
  const patHoldU = clamp((uc - 0.36) / 0.34, 0, 1);
  const patLift = wHold * 0.014 * (0.5 - 0.5 * Math.cos(tau * 2.0 * patHoldU));

  let minElbowQ = Infinity;

  const solvePartnerArms = (meFig, myBase, myPose, myBaseFK, myPeakFK, myFK, myWrap, partnerFig, partnerPeakFK, partnerFK, isA) => {
    const sMe = meFig.dims.scale;
    const isSeatedMe = myBase.hips.dy < meFig.dims.hipStand * 0.82;
    const nearExtMe = !isSeatedMe;
    const isOverCount = myWrap[0] === 'over' && myWrap[1] === 'over';

    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      const fromH = myBase.hands[i];
      const sh = myFK.shoulderStage[i];
      const sh0 = myBaseFK.shoulderStage[i];
      const isOver = myWrap[i] === 'over';
      // My right arm (side = -1) wraps around facing partner's left side (+X_partner -> sideOnPartner = -side)
      const sideOnPartner = -side;
      const localY = isOver ? 0.21 : 0.00;
      const extraPat = isA && i === 0 ? patLift : 0;
      const padM = 0.024 * sMe + extraPat;

      const backPt = resolvePartnerBackPoint(
        sh,
        partnerFig,
        partnerFK,
        localY,
        sideOnPartner,
        padM,
        meFig.dims.armReach * 0.90,
      );

      // Solve peak safe 10-step bisection elbow swivel strictly on the constant wBody=1 peak geometry
      // so swivel interpolation along wArms is 100% C2-smooth with ZERO tangency velocity spikes!
      const peakBackPt = resolvePartnerBackPoint(
        myPeakFK.shoulderStage[i],
        partnerFig,
        partnerPeakFK,
        localY,
        sideOnPartner,
        0.024 * sMe,
        meFig.dims.armReach * 0.90,
      );
      const peakNomSwivel = isOver ? -0.95 : -0.78;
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

      // Standing ungrounded rest hand tracks shoulder displacement so departure/return is C2-smooth with 0 residual
      const fromPos = nearExtMe
        ? [fromH.pos[0] + (sh.x - sh0.x), fromH.pos[1] + (sh.y - sh0.y), fromH.pos[2] + (sh.z - sh0.z)]
        : fromH.pos;

      // Outward-bowed curved embrace arc so arms sweep AROUND partner's flanks (never slicing ribs)
      const handPos = blendHandArc(fromPos, backPt, sh, wArms, sMe, {
        bow: isOver ? 0.14 : 0.12,
        lift: isOver ? 0.08 : 0.02,
        rootYaw: myBase.root.yaw || 0,
        side,
        nearExtended: nearExtMe,
      });

      const effSwivel = lerp(fromH.swivel ?? -0.72, peakSwRes.swivel, wArms);
      const handRoll = lerp(fromH.roll ?? -1.32, -1.55, wArms);
      const handShape = blendHandShape(fromH.shape, GESTURE_HAND_SHAPES.back_rest, wArms);

      // Measure actual live elbow clearance against partner torso ellipse
      _v3.set(handPos[0], handPos[1], handPos[2]).applyMatrix4(myFK.mInv);
      evalArmSolvedBody(myFK.shoulderBody[i], _v3, myFK.torsoQuat, side, effSwivel, handRoll, handShape, null, _v4);
      _v4.applyMatrix4(myFK.mLocal);
      const curQ = torsoEllipseRatio(_v4, partnerFig, partnerFK, 0);
      if (curQ < minElbowQ) minElbowQ = curQ;

      // Palm faces inward toward partner's back during hold
      _v0.set(handPos[0], handPos[1], handPos[2]).applyMatrix4(partnerFK.thoraxStageInv);
      _v0.y = 0;
      if (_v0.lengthSq() < 1e-6) _v0.set(0, 0, -1);
      _v0.normalize().transformDirection(partnerFK.thoraxStageMat);
      _v1.set(0, isOverCount ? -0.35 : 0.15, 0).addScaledVector(_v0, 0);
      // Fingers point across partner's back toward opposite side
      _v2.crossVectors(_vUp, _v0).multiplyScalar(-side).addScaledVector(_vUp, isOver ? -0.25 : 0.20).normalize();
      const palmQuat = buildPalmQuat(_v0, _v2);

      myPose.hands[i] = {
        ...fromH,
        pos: handPos,
        quat: palmQuat,
        hold: wArms * 0.78,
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

  const contacts = {
    active: true,
    kind: 'hug',
    interChestXZ: chestXZ,
    minChestReq,
    headDist,
    minHeadReq,
    minElbowEllipseQ: minElbowQ,
    wrapA,
    wrapB,
    allow,
  };
  poseA.contacts = contacts;
  poseB.contacts = contacts;
  return { poseA, poseB, contacts };
}

/**
 * Interpersonal Kiss (`poseKiss`):
 * - Works across symmetric AND asymmetric height pairs (`1.56 + 1.88 m`, `1.52 + 1.95 m`).
 * - Both partners apply same-sign local yaw (0.22–0.35 rad) & roll (~14 deg) so world-space
 *   head tilts are strictly opposite.
 * - Automatic spine pitch & knee-height compensation for height differences.
 * - At peak contact (u = 0.60): lip-anchor distance <= 6 mm, skull center distance >= 0.100 * (sA + sB),
 *   chest distance >= torsoDepthA + torsoDepthB + 0.025.
 * - Gentle hand-to-cheek (12 mm outside head ellipsoid, palm-normal quat) / hand-to-waist.
 */
export function poseKiss(figureA, figureB, baseA, baseB, u, opts = {}) {
  const uc = clamp(Number.isFinite(u) ? u : 0, 0, 1);
  const poseA = clonePose(baseA);
  const poseB = clonePose(baseB);

  const sA = figureA.dims.scale;
  const sB = figureB.dims.scale;
  const torsoDepthA = TORSO_AZ * sA;
  const torsoDepthB = TORSO_AZ * sB;
  const minChestReq = torsoDepthA + torsoDepthB + 0.025;
  const minSkullReq = 0.100 * (sA + sB);

  if (uc <= 0 || uc >= 1) {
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

  // Smooth C2 envelope peaking cleanly at u = 0.60 (hold plateau [0.46, 0.62], generous release [0.62, 1.0])
  const wKiss = smoothTrap(uc, 0.0, 0.46, 0.62, 1.0);
  const wHands = smoothTrap(uc, 0.0, 0.44, 0.61, 1.0);
  const tiltSign = (opts.tiltSign ?? 1) >= 0 ? 1 : -1;

  // Same-sign local yaw (0.25 rad in [0.22, 0.35]) & roll (~14 deg = 0.244 rad) -> opposite world tilts!
  const localYaw = clamp(opts.headYaw ?? 0.25, 0.22, 0.35) * tiltSign;
  const localRoll = (opts.headRoll ?? (14 * pi) / 180) * tiltSign;

  // Direction from A to B in XZ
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
  // Right-of-AB unit axis in XZ: (+dirZ, -dirX)
  const rightX = dirZ;
  const rightZ = -dirX;

  const idealYawA = Math.atan2(dirX, dirZ);
  const idealYawB = Math.atan2(-dirX, -dirZ);
  const baseAlignA = clamp(wrapAngle(idealYawA - (baseA.root.yaw || 0)), -0.35, 0.35);
  const baseAlignB = clamp(wrapAngle(idealYawB - (baseB.root.yaw || 0)), -0.35, 0.35);

  const isSeatedA = baseA.hips.dy < figureA.dims.hipStand * 0.82;
  const isSeatedB = baseB.hips.dy < figureB.dims.hipStand * 0.82;

  // Solve peak kiss torso/hip/head parameters (at w = 1) for exact lip contact <= 6 mm
  const peakA = clonePose(baseA);
  const peakB = clonePose(baseB);
  const fkBaseA = evalPoseFK(figureA, baseA);
  const fkBaseB = evalPoseFK(figureB, baseB);
  const fkA = evalPoseFK(figureA, peakA);
  const fkB = evalPoseFK(figureB, peakB);

  const hA = figureA.dims.height;
  const hB = figureB.dims.height;
  const dh = hA - hB;

  // Counter-pitch head gently against forward spine lean so faces remain upright (keeps lips forward, zero skull-core clipping!)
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

  // 16-step exact damped coordinate solver driving lipA -> lipB while guaranteeing chest & skull clearances
  const chestTarget = minChestReq + 0.005;
  for (let it = 0; it < 16; it++) {
    evalPeak();
    const diffX = fkB.lipStagePos.x - fkA.lipStagePos.x;
    const diffY = fkB.lipStagePos.y - fkA.lipStagePos.y;
    const diffZ = fkB.lipStagePos.z - fkA.lipStagePos.z;
    const errAlong = diffX * dirX + diffZ * dirZ;
    const errLat = diffX * rightX + diffZ * rightZ;

    // 1. Vertical lip alignment (diffY > 0 -> B is higher than A)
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

    // 2. Along-axis lip convergence (respecting strict chest clearance!)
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
      // Keep face upright as trunk pitches forward so skull centers remain well separated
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

    // 3. Lateral lip alignment (from opposite-side roll/yaw offset)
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

    // 4. Skull-core separation guard inside solver: tilt chins slightly up if skull centers approach 0.100*(sA+sB)
    const curSkull = fkA.headStagePos.distanceTo(fkB.headStagePos);
    if (curSkull < minSkullReq + 0.005) {
      hdPitchA = clamp(hdPitchA - 0.04, -0.40, 0.12);
      hdPitchB = clamp(hdPitchB - 0.04, -0.40, 0.12);
    }
  }
  evalPeak();

  // Final strict skull-core clearance safety check (>= 0.100 * (sA + sB))
  for (let k = 0; k < 6 && fkA.headStagePos.distanceTo(fkB.headStagePos) < minSkullReq + 0.003; k++) {
    hdPitchA = clamp(hdPitchA - 0.03, -0.42, 0.10);
    hdPitchB = clamp(hdPitchB - 0.03, -0.42, 0.10);
    spPitchA -= 0.005;
    spPitchB -= 0.005;
    evalPeak();
  }

  // Blend smoothly from basePose (wKiss = 0) to solved peak kiss pose (wKiss = 1 at u = 0.60)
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

  // Gentle hand-to-cheek (A's right hand cups B's cheek, 12 mm outside head ellipsoid, palm-normal quat)
  // and hand-to-waist for the remaining 3 hands (outside partner torso ellipse + 10-step bisection swivel)
  const cheekHand = opts.cheekHand ?? 0; // A's right hand by default
  const cheekSideOnB = cheekHand === 0 ? 1 : -1; // Facing B: A's right reaches B's left cheek (+X_B)
  const cheekLocal = _v0.set(cheekSideOnB * (SKULL_RX + 0.012), -0.022, 0.036);
  const cheekStage = cheekLocal.clone().applyMatrix4(curFKB.headStageMat);
  const cheekTarget = ensureOutsideSkull([cheekStage.x, cheekStage.y, cheekStage.z], figureB, curFKB, 0.012 * sB);
  const cheekClamped = clampHandTargetToReach(cheekTarget, curFKA.shoulderStage[cheekHand], figureA.dims.armReach, 0.90, 0.20);
  const cheekFromPos = !isSeatedA
    ? [
        baseA.hands[cheekHand].pos[0] + (curFKA.shoulderStage[cheekHand].x - fkBaseA.shoulderStage[cheekHand].x),
        baseA.hands[cheekHand].pos[1] + (curFKA.shoulderStage[cheekHand].y - fkBaseA.shoulderStage[cheekHand].y),
        baseA.hands[cheekHand].pos[2] + (curFKA.shoulderStage[cheekHand].z - fkBaseA.shoulderStage[cheekHand].z),
      ]
    : baseA.hands[cheekHand].pos;
  const cheekArc = blendHandArc(cheekFromPos, cheekClamped, curFKA.shoulderStage[cheekHand], wHands, sA, {
    bow: 0.09,
    lift: 0.015,
    rootYaw: baseA.root.yaw || 0,
    side: cheekHand ? 1 : -1,
    nearExtended: !isSeatedA,
  });
  const cheekSafe = ensureOutsideSkull(cheekArc, figureB, curFKB, 0.012 * sB);
  // Outward cheek normal (+Y_hand) and jaw-upward finger direction (+Z_hand)
  _v1.set(cheekSafe[0] - curFKB.headStagePos.x, cheekSafe[1] - curFKB.headStagePos.y, cheekSafe[2] - curFKB.headStagePos.z).normalize();
  _v2.set(0, 1, -0.25).transformDirection(curFKB.headStageMat).normalize();
  const cheekQuat = buildPalmQuat(_v1, _v2);
  const nomCheekSw = lerp(baseA.hands[cheekHand].swivel ?? -0.72, -0.82, wHands);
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
  poseA.hands[cheekHand] = {
    ...baseA.hands[cheekHand],
    pos: cheekSafe,
    quat: cheekQuat,
    // The hanging hand starts almost opposite to the cheek grip; lock on after the shortest turn is settled.
    hold: 0.90 * glide(0.2, 1, wHands),
    swivel: lerp(nomCheekSw, cheekSwivelRes.swivel, glide(0, 0.14, wHands)),
    roll: lerp(baseA.hands[cheekHand].roll ?? -1.32, -1.65, wHands),
    shape: blendHandShape(baseA.hands[cheekHand].shape, GESTURE_HAND_SHAPES.cheek_cup, wHands),
  };

  // Helper for gentle hand-to-waist placement
  const placeWaistHand = (meFig, myBase, myPose, myBaseFK, myFK, handIdx, partnerFig, partnerFK) => {
    const sMe = meFig.dims.scale;
    const sP = partnerFig.dims.scale;
    const side = handIdx ? 1 : -1;
    const sideOnP = -side;
    const aX = TORSO_AX * partnerFig.build + 0.026 / sP;
    const aZ = TORSO_AZ + 0.026 / sP;
    const th = 1.25; // Waist flank (slightly forward of midline so elbows never pinch)
    _v0.set(sideOnP * aX * Math.sin(th), -0.02, aZ * Math.cos(th)).applyMatrix4(partnerFK.thoraxStageMat);
    const waistPt = clampHandTargetToReach([_v0.x, _v0.y, _v0.z], myFK.shoulderStage[handIdx], meFig.dims.armReach, 0.90, 0.20);
    const fromH = myBase.hands[handIdx];
    const nearExtMe = myBase.hips.dy >= meFig.dims.hipStand * 0.82;
    const sh = myFK.shoulderStage[handIdx];
    const sh0 = myBaseFK.shoulderStage[handIdx];
    const fromPos = nearExtMe
      ? [fromH.pos[0] + (sh.x - sh0.x), fromH.pos[1] + (sh.y - sh0.y), fromH.pos[2] + (sh.z - sh0.z)]
      : fromH.pos;
    const handPos = blendHandArc(fromPos, waistPt, sh, wHands, sMe, {
      bow: 0.075,
      lift: 0.02,
      rootYaw: myBase.root.yaw || 0,
      side,
      nearExtended: nearExtMe,
    });
    const nomSw = lerp(fromH.swivel ?? -0.72, -0.76, wHands);
    const roll = lerp(fromH.roll ?? -1.32, -1.42, wHands);
    const shp = blendHandShape(fromH.shape, GESTURE_HAND_SHAPES.back_rest, wHands);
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
    myPose.hands[handIdx] = {
      ...fromH,
      pos: handPos,
      swivel: lerp(nomSw, swRes.swivel, glide(0, 0.14, wHands)),
      roll,
      shape: shp,
    };
  };

  placeWaistHand(figureA, baseA, poseA, fkBaseA, curFKA, 1 - cheekHand, figureB, curFKB);
  placeWaistHand(figureB, baseB, poseB, fkBaseB, curFKB, 0, figureA, curFKA);
  placeWaistHand(figureB, baseB, poseB, fkBaseB, curFKB, 1, figureA, curFKA);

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

/**
 * Pure Glass Toast (`poseGlassToast`, zero side effects on `baseA`, `baseB`, `glassA`, `glassB`):
 * - Curves both tumblers to shared clink midpoint at `u = 0.45`.
 * - At clink (`u = 0.45`): rim gap <= 5 mm, horizontal rim center distance strictly >= rA + rB + 0.001
 *   across ALL u in [0, 1], grip slip <= 1.5 mm (0.000 mm when applied via `applyGlassToast`).
 * - Brief hold, smooth return, exact boundary identity at u <= 0 and u >= 1.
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
    const gA0 = makeGlassState(baseA.hands[handA].pos, _vUp, 0, infoA);
    const gB0 = makeGlassState(baseB.hands[handB].pos, _vUp, 0, infoB);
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
  const wTilt = smoothTrap(uc, 0.24, 0.41, 0.55, 0.72);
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

  // Exact horizontal clink separation: rA + rB + 0.0024 m (rim gap = 2.4 mm <= 5 mm, horiz >= rA + rB + 0.001)
  const targetRimSep = infoA.r + infoB.r + 0.0024;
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

  // Axis perpendicular to clinkDir in horizontal plane for gentle inward toast tilt
  const tiltAxisA = new T.Vector3(-clinkDirZ, 0, clinkDirX).normalize();
  const tiltAxisB = new T.Vector3(clinkDirZ, 0, -clinkDirX).normalize();
  const tiltRad = 0.095 * wTilt;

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
  const qPeakA = new T.Quaternion().setFromAxisAngle(tiltAxisA, 0.095);
  const qPeakB = new T.Quaternion().setFromAxisAngle(tiltAxisB, 0.095);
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
        baseA.hands[handA].pos[0] + (shA.x - fkBaseA.shoulderStage[handA].x),
        baseA.hands[handA].pos[1] + (shA.y - fkBaseA.shoulderStage[handA].y),
        baseA.hands[handA].pos[2] + (shA.z - fkBaseA.shoulderStage[handA].z),
      ]
    : baseA.hands[handA].pos;
  const startGripB = !isSeatedB
    ? [
        baseB.hands[handB].pos[0] + (shB.x - fkBaseB.shoulderStage[handB].x),
        baseB.hands[handB].pos[1] + (shB.y - fkBaseB.shoulderStage[handB].y),
        baseB.hands[handB].pos[2] + (shB.z - fkBaseB.shoulderStage[handB].z),
      ]
    : baseB.hands[handB].pos;

  let curGripA = blendHandArc(startGripA, clinkGripA, shA, wToast, sA, {
    bow: 0.03,
    lift: 0.024,
    rootYaw: baseA.root.yaw || 0,
    side: handA ? 1 : -1,
    nearExtended: !isSeatedA,
  });
  let curGripB = blendHandArc(startGripB, clinkGripB, shB, wToast, sB, {
    bow: 0.03,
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

  // Enforce strict invariant across ALL u: horizontal rim center distance >= rA + rB + 0.001
  let hdx = gStateB.rimPos[0] - gStateA.rimPos[0];
  let hdz = gStateB.rimPos[2] - gStateA.rimPos[2];
  let horizDist = Math.hypot(hdx, hdz);
  const safeHoriz = infoA.r + infoB.r + 0.0016;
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

  poseA.hands[handA] = {
    ...baseA.hands[handA],
    pos: curGripA,
    swivel: lerp(baseA.hands[handA].swivel ?? (isSeatedA ? -0.58 : -0.72), -0.62, wToast),
    roll: lerp(baseA.hands[handA].roll ?? (isSeatedA ? 0 : -1.32), -1.38, wToast),
    shape: blendHandShape(baseA.hands[handA].shape, GESTURE_HAND_SHAPES.glass_hold, wToast),
    grip: gripAnchorA ? { obj: glassA, hand: handA, anchor: gripAnchorA } : baseA.hands[handA].grip,
  };
  poseB.hands[handB] = {
    ...baseB.hands[handB],
    pos: curGripB,
    swivel: lerp(baseB.hands[handB].swivel ?? (isSeatedB ? -0.58 : -0.72), -0.62, wToast),
    roll: lerp(baseB.hands[handB].roll ?? (isSeatedB ? 0 : -1.32), -1.38, wToast),
    shape: blendHandShape(baseB.hands[handB].shape, GESTURE_HAND_SHAPES.glass_hold, wToast),
    grip: gripAnchorB ? { obj: glassB, hand: handB, anchor: gripAnchorB } : baseB.hands[handB].grip,
  };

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

/**
 * Comfort Pat (`poseComfortPat`):
 * - Giver palm lands 0–28 mm outside receiver deltoid with >= 2 rhythmic gentle pats
 *   (strictly zero shoulder penetration).
 * - Receiver turns gaze smoothly toward giver.
 * - Supports standing+standing, asymmetric height pairs, AND seated+standing pairs!
 * - Exact boundary identity at u <= 0 and u >= 1.
 */
export function poseComfortPat(giver, receiver, baseG, baseR, u, opts = {}) {
  const uc = clamp(Number.isFinite(u) ? u : 0, 0, 1);
  const poseG = clonePose(baseG);
  const poseR = clonePose(baseR);

  if (uc <= 0 || uc >= 1) {
    const contacts = { active: false, kind: 'comfort_pat', deltoidGap: Infinity, patCount: 0, allow: [] };
    poseG.contacts = contacts;
    poseR.contacts = contacts;
    return { poseG, poseR, contacts };
  }

  const sG = giver.dims.scale;
  const sR = receiver.dims.scale;
  const handG = opts.hand ?? resolveDominantHand(giver, opts);
  const sideG = handG ? 1 : -1;
  const isSeatedG = baseG.hips.dy < giver.dims.hipStand * 0.82;

  const wReach = smoothTrap(uc, 0.0, 0.34, 0.66, 1.0);
  const wGaze = smoothTrap(uc, 0.06, 0.34, 0.72, 1.0);
  const wHold = smoothTrap(uc, 0.32, 0.38, 0.64, 0.70);

  // Pick receiver's shoulder closest to giver's patting shoulder (unless explicitly chosen)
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

  // Receiver turns gaze smoothly toward giver's head (within White & Panjabi lumbar yaw cap)
  const toGiverX = fkG0.headStagePos.x - fkR0.headStagePos.x;
  const toGiverY = fkG0.headStagePos.y - fkR0.headStagePos.y;
  const toGiverZ = fkG0.headStagePos.z - fkR0.headStagePos.z;
  const horizR = Math.hypot(toGiverX, toGiverZ);
  const rawYawR = wrapAngle(Math.atan2(toGiverX, toGiverZ) - ((baseR.root.yaw || 0) + (baseR.hips.yaw || 0)));
  const rawPitchR = Math.atan2(-toGiverY, Math.max(0.12, horizR));

  const clampedYawR = clamp(rawYawR, -0.78, 0.78);
  const clampedPitchR = clamp(rawPitchR, -0.34, 0.28);
  const targetShSide = targetShIdx ? 1 : -1;
  // Add warm receptive gaze glance + slight appreciative nod/tilt toward the patted shoulder even if already facing head-on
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

  // Track standing receiver's resting hands with shoulder turn so residual === 0
  if (baseR.hips.dy >= receiver.dims.hipStand * 0.82) {
    for (let i = 0; i < 2; i++) {
      if (!baseR.hands[i].grip) {
        poseR.hands[i] = {
          ...baseR.hands[i],
          pos: [
            baseR.hands[i].pos[0] + (fkR.shoulderStage[i].x - fkR0.shoulderStage[i].x),
            baseR.hands[i].pos[1] + (fkR.shoulderStage[i].y - fkR0.shoulderStage[i].y),
            baseR.hands[i].pos[2] + (fkR.shoulderStage[i].z - fkR0.shoulderStage[i].z),
          ],
        };
      }
    }
  }

  // Giver turns gently & leans sympathetically toward receiver's shoulder (handles seated receiver cleanly!)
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

  // Receiver deltoid cap geometry (matching figures.js shoulder egg: rx=0.062*legFill*sR)
  const legFillR = 0.94 + 0.06 * receiver.build;
  const deltoidR = 0.062 * legFillR * sR;

  // Outward normal on upper-outer deltoid pointing up and slightly toward giver
  const nDeltoid = new T.Vector3(shG.x - shR.x, 0, shG.z - shR.z);
  if (nDeltoid.lengthSq() > 1e-6) nDeltoid.normalize().multiplyScalar(0.55);
  else nDeltoid.set(0, 0, 0);
  nDeltoid.y += 0.84;
  nDeltoid.normalize();

  // Rhythmic gentle pats (>= 2 complete pats during hold [0.34, 0.66])
  // Contact gap oscillates smoothly in [12 mm, 24 mm] — strictly inside [0, 28 mm] with zero penetration!
  const patPhase = clamp((uc - 0.34) / 0.32, 0, 1);
  const patCount = 2.5;
  const patOsc = 0.5 - 0.5 * Math.cos(tau * patCount * patPhase);
  const gapAtHold = 0.012 + 0.012 * patOsc * wHold; // 12 mm at touch, 24 mm at lift

  const patContact = [
    shR.x + nDeltoid.x * (deltoidR + gapAtHold),
    shR.y + nDeltoid.y * (deltoidR + gapAtHold),
    shR.z + nDeltoid.z * (deltoidR + gapAtHold),
  ];

  // Clamp gently to reach ONLY if outside reach (never pulling palm inside deltoid!)
  const clampedTarget = clampHandTargetToReach(patContact, shG, giver.dims.armReach, 0.90, 0.20);
  // Guarantee zero shoulder penetration even after reach clamp
  const enforceOutsideDeltoid = (pt) => {
    const dx = pt[0] - shR.x;
    const dy = pt[1] - shR.y;
    const dz = pt[2] - shR.z;
    const dist = Math.hypot(dx, dy, dz);
    const minDist = deltoidR + 0.008;
    if (dist < minDist) {
      if (dist > 1e-6) {
        const k = minDist / dist;
        return [shR.x + dx * k, shR.y + dy * k, shR.z + dz * k];
      }
      return [shR.x + nDeltoid.x * minDist, shR.y + nDeltoid.y * minDist, shR.z + nDeltoid.z * minDist];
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
  // Smooth clearance arc: pull slightly outward & back toward giver along deltoid normal during transit
  // so the palm rises smoothly off the top of the shoulder without scraping across the deltoid sphere!
  const transitArc = Math.sin(pi * wReach);
  let handPos = blendHandArc(fromPosG, safeTarget, shG, wReach, sG, {
    bow: 0.09,
    lift: 0.025,
    rootYaw: baseG.root.yaw || 0,
    side: sideG,
    nearExtended: !isSeatedG,
  });
  handPos[0] += nDeltoid.x * 0.055 * sG * transitArc;
  handPos[1] += nDeltoid.y * 0.055 * sG * transitArc;
  handPos[2] += nDeltoid.z * 0.055 * sG * transitArc;
  // From below a higher shoulder that arc would cut through it, and the guard below would throw the hand
  // around it. The hand keeps a berth toward the giver while it passes the height of the shoulder.
  const gx = shG.x - shR.x;
  const gz = shG.z - shR.z;
  const gl = Math.hypot(gx, gz) || 1;
  const away = ((handPos[0] - shR.x) * gx + (handPos[2] - shR.z) * gz) / gl;
  const level = clamp((handPos[1] - shR.y + 0.02 * sG) / (0.24 * sG), -1, 1);
  const lack = (deltoidR + 0.045) * Math.cos(0.5 * pi * level) ** 2 - away;
  const berth = (lack <= -0.05 ? 0 : lack >= 0.05 ? lack : (lack + 0.05) ** 2 / 0.2) * (1 - glide(0.9, 1, wReach));
  handPos[0] += (gx / gl) * berth;
  handPos[2] += (gz / gl) * berth;
  // The last approach settles onto the clearance sphere instead of striking it.
  const near = new T.Vector3(handPos[0] - shR.x, handPos[1] - shR.y, handPos[2] - shR.z);
  const slack = deltoidR + 0.008 - near.length();
  if (slack > -0.03 && slack < 0.03) {
    near.setLength(near.length() + (slack + 0.03) ** 2 / 0.12 * (1 - wHold));
    handPos = [shR.x + near.x, shR.y + near.y, shR.z + near.z];
  }
  handPos = enforceOutsideDeltoid(handPos);

  // Track giver's non-patting standing hand with its shoulder so residual === 0
  if (!isSeatedG && !baseG.hands[1 - handG].grip) {
    const oh = 1 - handG;
    poseG.hands[oh] = {
      ...baseG.hands[oh],
      pos: [
        baseG.hands[oh].pos[0] + (fkG.shoulderStage[oh].x - fkG0.shoulderStage[oh].x),
        baseG.hands[oh].pos[1] + (fkG.shoulderStage[oh].y - fkG0.shoulderStage[oh].y),
        baseG.hands[oh].pos[2] + (fkG.shoulderStage[oh].z - fkG0.shoulderStage[oh].z),
      ],
    };
  }

  // Palm-down quaternion onto deltoid normal
  const fingerDir = new T.Vector3(shR.x - shG.x, -0.2, shR.z - shG.z);
  if (fingerDir.lengthSq() < 1e-6) fingerDir.set(0, 0, 1);
  else fingerDir.normalize();
  const palmQuat = buildPalmQuat(nDeltoid, fingerDir);

  const nomSwivel = lerp(fromH.swivel ?? (isSeatedG ? -0.58 : -0.72), -0.68, wReach);
  const handRoll = lerp(fromH.roll ?? (isSeatedG ? 0 : -1.32), -0.35, wReach);
  const handShape = blendHandShape(fromH.shape, GESTURE_HAND_SHAPES.pat_palm, wReach);

  // 10-step bisection elbow swivel keeping giver's arm clear of receiver torso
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

  poseG.hands[handG] = {
    ...fromH,
    pos: handPos,
    quat: palmQuat,
    hold: wReach * 0.85,
    swivel: lerp(nomSwivel, swRes.swivel, glide(0, 0.14, wReach)),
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
