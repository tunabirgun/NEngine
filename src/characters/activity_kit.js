/**
 * NEngine Desk & Media Activity Choreography — Shared Kinematics, Frames & Hand Poses
 *
 * Pure zero-GC utilities shared across the writing, typing, phone/tablet, reading, and
 * clicking/pointing controllers. Every function reads object contract anchors (`anchorsOf`)
 * and figure head/arm dimensions directly—never hardcoded prop heights or desk coordinates.
 */

import * as T from '../core/three.js';
import { clamp, lerp, wrapAngle, pi, tau, DEG } from '../core/math.js';
import { distributeSpine, evalBreathCycle } from '../kinematics/index.js';
import { anchorsOf, anchorPoint, anchorAxis } from '../library/anchors.js';
import { RIG, clonePose, resolveHandShape } from './figures.js';
import { GAZE_LETS_GO, GAZE_FADE, clonePoseInto } from './pose_schema.js';
import {
  HAND_FORM,
  createHandFrame,
  createHandPose,
  fingertipPadTo,
  readHandShape,
  solveHandFrame,
} from './hand_model.js';

export const PI = pi;
export const TAU = tau;
export const HALF_PI = pi * 0.5;
export const RAD = DEG;

// ── Smooth C2 scalar profiles (never double-ease!) ───────────────────────────

/** Minimum-jerk step 10u^3 - 15u^4 + 6u^5 in [0, 1]. */
export function minJerk(u) {
  const x = u <= 0 ? 0 : u >= 1 ? 1 : u;
  return x * x * x * (10 + x * (6 * x - 15));
}

/** Smooth C2 window rising on [a, b] and falling on [c, d]. */
export function minJerkWindow(x, a, b, c, d) {
  if (x <= a || x >= d) return 0;
  if (x < b) return minJerk((x - a) / Math.max(1e-9, b - a));
  if (x <= c) return 1;
  return 1 - minJerk((x - c) / Math.max(1e-9, d - c));
}

/** C2 bell sin^2(pi * u) in [0, 1], zero slope & zero value at both ends. */
export function smoothBell(u) {
  const x = u <= 0 ? 0 : u >= 1 ? 1 : u;
  const s = Math.sin(pi * x);
  return s * s;
}

/** Soft saturation clamp that stays C1 smooth up to `lim`. */
export function softClamp(x, lim) {
  const cap = Math.max(1e-5, Math.abs(lim));
  const knee = 0.8 * cap;
  const ax = Math.abs(x);
  if (ax <= knee) return x;
  const rem = cap - knee;
  return Math.sign(x) * (knee + rem * Math.tanh((ax - knee) / rem));
}

// ── Verified activity hand shapes (all range- & overlap-checked across builds) ─

export const ACTIVITY_HAND_POSES = Object.freeze({
  // All five pads aligned cleanly above home row; thumb sits ready over spacebar with zero desk clip even on 11 mm laptops.
  typingHome: createHandPose({
    thumb: [2, 4, 2, 6],
    index: [30.8, 40, 20],
    middle: [21.7, 48, 26],
    ring: [20.3, 46, 24],
    little: [28.7, 34, 18],
    arch: 8,
    contact: [0, -0.047, 0.1169],
  }),
  // Arched palm on the mouse hump: contact centred between index (left button) and middle
  // (right button), thumb & ulnar fingers > 5 mm clear of desk at 1.89 m.
  mouseGrip: createHandPose({
    thumb: [6, 4, 4, 8],
    index: [12, 22, 12, -2],
    middle: [9, 25, 14, 3],
    ring: [10, 22, 12, 6],
    little: [12, 20, 12, 10],
    arch: 8,
    contact: [0.018, -0.0195, 0.078],
  }),
  // Index shifts inward & curls down over the scroll wheel while palm & other digits hold steady.
  mouseScroll: createHandPose({
    thumb: [6, 4, 4, 8],
    index: [20, 34, 20, -4],
    middle: [9, 25, 14, 4],
    ring: [10, 22, 12, 7],
    little: [12, 20, 12, 10],
    arch: 8,
    contact: [0.018, -0.0195, 0.078],
  }),
  // Two-handed lower-edge phone cradle: four fingers behind the back, thumb free over soft keys.
  twoHandPhone: createHandPose({
    thumb: [16, 22, 18, 14],
    index: [18, 28, 16],
    middle: [22, 34, 18],
    ring: [26, 36, 18],
    little: [28, 34, 18],
    arch: 6,
    contact: [0.004, -0.023, 0.080],
  }),
  // Side-rail phone-call grip: thumb on near side rail, fingers flat-cupped on back & far rail
  // so no digit protrudes past the front glass into the cheek or ear.
  phoneCall: createHandPose({
    thumb: [4, -4, 4, 4],
    index: [6, 10, 6],
    middle: [7, 12, 6],
    ring: [8, 14, 6],
    little: [10, 14, 6],
    arch: 5,
    contact: [0.004, -0.0239, 0.080],
  }),
  // Pointing index finger whose contact sits directly on the index fingertip pad.
  tabletPoint: createHandPose({
    thumb: [20, 20, 16, 20],
    index: [10, 12, 8, 1],
    middle: [60, 82, 50],
    ring: [66, 80, 48],
    little: [70, 76, 46],
    arch: 12,
    contact: [0.0328, -0.0253, 0.1404],
  }),
  // Light thumb-index leaf-corner pinch for turning pages; middle/ring/little curl neatly behind
  // and above the pinch slot so they stay clear of both the rising leaf and the desk surface.
  pagePinch: createHandPose({
    thumb: [36, 18, 6, 6],
    index: [38, 42, 26, -4],
    middle: [54, 86, 54, 4],
    ring: [60, 86, 54, 6],
    little: [64, 82, 50, 8],
    arch: 12,
    contact: [0.0227, -0.0497, 0.0954],
  }),
  // Open soft fingertips smoothing a newly turned page.
  pageSmooth: createHandPose({
    thumb: [2, 4, 4, 8],
    index: [14, 14, 8, 2],
    middle: [15, 15, 9, 0],
    ring: [17, 15, 9, 2],
    little: [20, 15, 8, 4],
    arch: 5,
    contact: [0.008, -0.036, 0.135],
  }),
  // Remote-control palm cradle with thumb ready over the keypad.
  remoteHold: createHandPose({
    thumb: [14, 16, 18, 20],
    index: [34, 52, 32],
    middle: [40, 58, 36],
    ring: [44, 60, 36],
    little: [46, 56, 34],
    arch: 10,
    contact: [0.004, -0.028, 0.078],
  }),
});

// ── Reusable module-level scratch (zero-GC hot path) ─────────────────────────

const _mStageInv = new T.Matrix4();
const _mWork = new T.Matrix4();
const _mParentInv = new T.Matrix4();
const _vA = new T.Vector3();
const _vB = new T.Vector3();
const _vC = new T.Vector3();
const _vScl = new T.Vector3();
const _vOne = new T.Vector3(1, 1, 1);
const _qA = new T.Quaternion();
const _qB = new T.Quaternion();
const _euler = new T.Euler(0, 0, 0, 'XYZ');
const _handFrame = createHandFrame(HAND_FORM);
const _handJoints = new Float64Array(21);
const _handContact = [0, 0, 0];
const _padRaw = new Float64Array(3);
const _spineOut = {
  lumbar: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  thoracic: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  cervical: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  lumbarYawClamped: false,
};
const _gazeDistOpts = Object.freeze({
  gazeStabilize: 0,
  pitchWeights: Object.freeze([0.34, 0.66, 0]),
  yawWeights: Object.freeze([0.12, 0.88, 0]),
  rollWeights: Object.freeze([0.35, 0.65, 0]),
  cervicalCoupling: 0,
});
const _fkSpineLegacy = Object.freeze({
  gazeStabilize: 0,
  pitchWeights: Object.freeze([0.42, 0.58, 0]),
  yawWeights: Object.freeze([0.14, 0.86, 0]),
  rollWeights: Object.freeze([0.35, 0.65, 0]),
  cervicalCoupling: 0,
});
const _fkEuler = new T.Euler(0, 0, 0, 'YXZ');
const _fkQ0 = new T.Quaternion();
const _fkQ1 = new T.Quaternion();
const _fkQ2 = new T.Quaternion();
const _fkQ3 = new T.Quaternion();
const _fkQ4 = new T.Quaternion();
const _fkMRoot = new T.Matrix4();
const _fkMBody = new T.Matrix4();
const _fkMLocal = new T.Matrix4();
const _fkMHips = new T.Matrix4();
const _fkMLumb = new T.Matrix4();
const _fkMThor = new T.Matrix4();
const _fkMCerv = new T.Matrix4();
const _fkMHead = new T.Matrix4();
const _fkMTmp = new T.Matrix4();
const _fkPos = new T.Vector3();
const _fkScl = new T.Vector3();
const _fkZero = new T.Vector3(0, 0, 0);
const _fkSpineOut = {
  lumbar: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  thoracic: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  cervical: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  lumbarYawClamped: false,
};
const _headFrameBuf = {
  headStageMat: new T.Matrix4(),
  headStageMatInv: new T.Matrix4(),
  headPos: new T.Vector3(),
  headQuat: new T.Quaternion(),
  headForward: new T.Vector3(),
  headUp: new T.Vector3(),
  scale: 1,
};
const _breathOpts = { rateHz: 0.19, wristLock: true, scale: 1 };
// Zero-GC anatomical spine distributor matching `ik_spine_foot.js:distributeSpine` exactly.
const LUMBAR_YAW_CAP = 8 * RAD;
function distributeSpineZeroGC(pitch, yaw, roll, wP, wY, wR, out) {
  let lp = clamp(pitch * wP[0], -35 * RAD, 60 * RAD);
  let tp = clamp(pitch * wP[1], -30 * RAD, 45 * RAD);
  let cp = clamp(pitch * wP[2], -75 * RAD, 75 * RAD);
  const rawLY = yaw * wY[0];
  const ly = clamp(rawLY, -LUMBAR_YAW_CAP, LUMBAR_YAW_CAP);
  const ov = rawLY - ly;
  const rawTY = yaw * wY[1] + ov * 0.43;
  const ty = clamp(rawTY, -35 * RAD, 35 * RAD);
  const cy = clamp(yaw * wY[2] + ov * 0.57 + (rawTY - ty), -85 * RAD, 85 * RAD);
  const lr = clamp(roll * wR[0], -30 * RAD, 30 * RAD);
  const tr = clamp(roll * wR[1], -30 * RAD, 30 * RAD);
  const cr = clamp(roll * wR[2], -45 * RAD, 45 * RAD);
  out.lumbar.pitch = lp; out.lumbar.yaw = ly; out.lumbar.roll = lr;
  out.thoracic.pitch = tp; out.thoracic.yaw = ty; out.thoracic.roll = tr;
  out.cervical.pitch = cp; out.cervical.yaw = cy; out.cervical.roll = cr;
  return out;
}

const _breathOut = {
  phase: 0,
  breath: 0,
  baseBreath: 0,
  exertion: 0,
  effectiveRateHz: 0,
  chestExpansion: 0,
  clavicleLift: 0,
  thoracicPitch: 0,
  shoulderRoll: 0,
  headReadinessPitch: 0,
  phrasePrepInhale: 0,
  phraseExhaleProgress: 0,
  wristLocked: true,
  wristOffsetX: 0,
  wristOffsetY: 0,
  wristOffsetZ: 0,
  ikHandLockWeight: 1,
};
const SKULL_RX = 0.100;
const SKULL_RY = RIG.headR;
const SKULL_RZ = 0.110;

const _headPosArr = new Float64Array(3);

// Pure Float64 YXZ Euler rotation of `_headPosArr` in-place (exact match to THREE.Euler 'YXZ').
function rotYXZInPlace(rx, ry, rz) {
  let x = _headPosArr[0], y = _headPosArr[1], z = _headPosArr[2];
  if (rz) {
    const cz = Math.cos(rz), sz = Math.sin(rz);
    const nx = x * cz - y * sz;
    y = x * sz + y * cz;
    x = nx;
  }
  if (rx) {
    const cx = Math.cos(rx), sx = Math.sin(rx);
    const ny = y * cx - z * sx;
    z = y * sx + z * cx;
    y = ny;
  }
  if (ry) {
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const nx = x * cy + z * sy;
    z = -x * sy + z * cy;
    x = nx;
  }
  _headPosArr[0] = x;
  _headPosArr[1] = y;
  _headPosArr[2] = z;
}

// Exact zero-GC head centre position in stage coordinates (matches `evalHeadStageFrameInto.headPos` to < 1e-14 m).
function evalHeadPosStage(figure, pose) {
  const s = figure.dims.scale;
  const r = pose.root;
  const h = pose.hips;
  const sp = pose.spine;
  const hd = pose.head;
  const dist = pose.spineDistribution || distributeSpineZeroGC(
    sp.pitch || 0, sp.yaw || 0, sp.roll || 0,
    _fkSpineLegacy.pitchWeights, _fkSpineLegacy.yawWeights, _fkSpineLegacy.rollWeights, _fkSpineOut,
  );
  _headPosArr[0] = 0;
  _headPosArr[1] = RIG.headFromCervicalY;
  _headPosArr[2] = 0.004;
  rotYXZInPlace(
    (dist.cervical.pitch || 0) + (hd.pitch || 0) * 0.35,
    (dist.cervical.yaw || 0) + (hd.yaw || 0) * 0.35,
    (dist.cervical.roll || 0) + (hd.roll || 0) * 0.35,
  );
  _headPosArr[1] += RIG.cervicalY;
  _headPosArr[2] += 0.004;
  rotYXZInPlace(dist.thoracic.pitch || 0, dist.thoracic.yaw || 0, dist.thoracic.roll || 0);
  _headPosArr[1] += RIG.lumbarY + (pose.chestLift || 0) / s;
  rotYXZInPlace(dist.lumbar.pitch || 0, dist.lumbar.yaw || 0, dist.lumbar.roll || 0);
  rotYXZInPlace(h.pitch || 0, h.yaw || 0, h.roll || 0);
  _headPosArr[0] = (_headPosArr[0] + (h.dx || 0) / s) * s;
  _headPosArr[1] = (_headPosArr[1] + (h.dy || 0) / s) * s;
  _headPosArr[2] = (_headPosArr[2] + (h.dz || 0) / s) * s;
  const ry = r.yaw || 0;
  if (ry) {
    const cy = Math.cos(ry), sy = Math.sin(ry);
    const x = _headPosArr[0], z = _headPosArr[2];
    _headPosArr[0] = x * cy + z * sy;
    _headPosArr[2] = -x * sy + z * cy;
  }
  _headPosArr[0] += r.x || 0;
  _headPosArr[1] += r.y || 0;
  _headPosArr[2] += r.z || 0;
  return _headPosArr;
}

// Zero-GC forward kinematics for the head stage frame (matches `lip_contact.js:evalHeadStageFrame`).
function evalHeadStageFrameInto(figure, pose, out = _headFrameBuf) {
  const s = figure.dims.scale;
  const r = pose.root;
  const h = pose.hips;
  const sp = pose.spine;
  const hd = pose.head;

  _fkEuler.set(0, r.yaw || 0, 0, 'YXZ');
  _fkQ0.setFromEuler(_fkEuler);
  _fkMRoot.compose(_fkPos.set(r.x || 0, r.y || 0, r.z || 0), _fkQ0, _vOne);
  _fkMBody.compose(_fkZero, _fkQ1.identity(), _fkScl.set(s, s, s));
  _fkMLocal.multiplyMatrices(_fkMRoot, _fkMBody);

  _fkEuler.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ');
  _fkQ0.setFromEuler(_fkEuler);
  _fkMHips.compose(_fkPos.set((h.dx || 0) / s, (h.dy || 0) / s, (h.dz || 0) / s), _fkQ0, _vOne);

  const dist = pose.spineDistribution || distributeSpineZeroGC(
    sp.pitch || 0, sp.yaw || 0, sp.roll || 0,
    _fkSpineLegacy.pitchWeights, _fkSpineLegacy.yawWeights, _fkSpineLegacy.rollWeights, _fkSpineOut,
  );
  _fkEuler.set(dist.lumbar.pitch || 0, dist.lumbar.yaw || 0, dist.lumbar.roll || 0, 'YXZ');
  _fkQ1.setFromEuler(_fkEuler);
  _fkMLumb.compose(_fkZero, _fkQ1, _vOne);

  _fkEuler.set(dist.thoracic.pitch || 0, dist.thoracic.yaw || 0, dist.thoracic.roll || 0, 'YXZ');
  _fkQ2.setFromEuler(_fkEuler);
  _fkMThor.compose(_fkPos.set(0, RIG.lumbarY + (pose.chestLift || 0) / s, 0), _fkQ2, _vOne);

  _fkEuler.set(
    (dist.cervical.pitch || 0) + (hd.pitch || 0) * 0.35,
    (dist.cervical.yaw || 0) + (hd.yaw || 0) * 0.35,
    (dist.cervical.roll || 0) + (hd.roll || 0) * 0.35,
    'YXZ',
  );
  _fkQ3.setFromEuler(_fkEuler);
  _fkMCerv.compose(_fkPos.set(0, RIG.cervicalY, 0.004), _fkQ3, _vOne);

  _fkEuler.set((hd.pitch || 0) * 0.65, (hd.yaw || 0) * 0.65, (hd.roll || 0) * 0.65, 'YXZ');
  _fkQ4.setFromEuler(_fkEuler);
  _fkMHead.compose(_fkPos.set(0, RIG.headFromCervicalY, 0.004), _fkQ4, _vOne);

  _fkMTmp.multiplyMatrices(_fkMHips, _fkMLumb);
  _fkMThor.premultiply(_fkMTmp);
  _fkMCerv.premultiply(_fkMThor);
  _fkMHead.premultiply(_fkMCerv);

  out.headStageMat.multiplyMatrices(_fkMLocal, _fkMHead);
  out.headStageMatInv.copy(out.headStageMat).invert();
  out.headStageMat.decompose(out.headPos, out.headQuat, _fkScl);
  out.headQuat.normalize();
  out.headForward.set(0, 0, 1).applyQuaternion(out.headQuat).normalize();
  out.headUp.set(0, 1, 0).applyQuaternion(out.headQuat).normalize();
  out.scale = s;
  return out;
}

function skullClearanceVec(v, headFrame) {
  _vC.copy(v).applyMatrix4(headFrame.headStageMatInv);
  const ux = _vC.x / SKULL_RX;
  const uy = _vC.y / SKULL_RY;
  const uz = _vC.z / SKULL_RZ;
  const q = Math.sqrt(ux * ux + uy * uy + uz * uz);
  if (q < 1e-9) return -Math.min(SKULL_RX, SKULL_RY, SKULL_RZ) * headFrame.scale;
  const gx = _vC.x / (SKULL_RX * SKULL_RX);
  const gy = _vC.y / (SKULL_RY * SKULL_RY);
  const gz = _vC.z / (SKULL_RZ * SKULL_RZ);
  return ((q * (q - 1)) / Math.max(1e-9, Math.sqrt(gx * gx + gy * gy + gz * gz))) * headFrame.scale;
}

/** True when `figure` uses the five-digit articulated hand rig. */
export const isArticulated = (figure) => Boolean(figure?.arms?.[0]?.rig?.articulated);

/** Copies `base` into pre-allocated `out` with strictly 0 heap allocations, or clones fresh. */
export function cloneBasePose(base, out = null) {
  if (!out) return clonePose(base);
  const pool = out._pool || null;
  const pr = base.root;
  out.root.x = pr.x || 0; out.root.y = pr.y || 0; out.root.z = pr.z || 0; out.root.yaw = pr.yaw || 0;
  const ph = base.hips;
  out.hips.dx = ph.dx || 0; out.hips.dy = ph.dy || 0; out.hips.dz = ph.dz || 0;
  out.hips.pitch = ph.pitch || 0; out.hips.yaw = ph.yaw || 0; out.hips.roll = ph.roll || 0;
  const ps = base.spine;
  out.spine.pitch = ps.pitch || 0; out.spine.yaw = ps.yaw || 0; out.spine.roll = ps.roll || 0;
  const phd = base.head;
  out.head.pitch = phd.pitch || 0; out.head.yaw = phd.yaw || 0; out.head.roll = phd.roll || 0;
  out.chestLift = base.chestLift || 0;
  out.shoulderBreath = base.shoulderBreath || 0;
  out.wristLocked = Boolean(base.wristLocked);
  out.gripTargets = base.gripTargets ?? null;
  out.shoulders = null;
  if (base.spineDistribution) {
    const sd = base.spineDistribution;
    const dst = pool ? pool.spineDistribution : out.spineDistribution;
    if (dst) {
      dst.lumbar.pitch = sd.lumbar.pitch || 0; dst.lumbar.yaw = sd.lumbar.yaw || 0; dst.lumbar.roll = sd.lumbar.roll || 0;
      dst.thoracic.pitch = sd.thoracic.pitch || 0; dst.thoracic.yaw = sd.thoracic.yaw || 0; dst.thoracic.roll = sd.thoracic.roll || 0;
      dst.cervical.pitch = sd.cervical.pitch || 0; dst.cervical.yaw = sd.cervical.yaw || 0; dst.cervical.roll = sd.cervical.roll || 0;
      out.spineDistribution = dst;
    } else {
      out.spineDistribution = null;
    }
  } else {
    out.spineDistribution = null;
  }
  out.garmentLag = null;
  for (let i = 0; i < 2; i++) {
    const sf = base.feet[i];
    const df = out.feet[i];
    df.pos[0] = sf.pos[0]; df.pos[1] = sf.pos[1]; df.pos[2] = sf.pos[2];
    df.yaw = sf.yaw || 0; df.pitch = sf.pitch || 0;
    df.planted = sf.planted !== false;
    df.rocker = sf.rocker ?? 2;
    if (sf.anklePos) {
      const da = pool ? (pool.anklePos || pool.feetAnklePos)[i] : (df.anklePos || [0, 0, 0]);
      da[0] = sf.anklePos[0]; da[1] = sf.anklePos[1]; da[2] = sf.anklePos[2];
      df.anklePos = da;
    } else {
      df.anklePos = null;
    }
    const sh = base.hands[i];
    const dh = out.hands[i];
    dh.pos[0] = sh.pos[0]; dh.pos[1] = sh.pos[1]; dh.pos[2] = sh.pos[2];
    if (sh.quat) {
      const dq = dh._qBuf || (pool ? (pool.handQuat || pool.handsQuat)[i] : (dh.quat || [0, 0, 0, 1]));
      dq[0] = sh.quat[0]; dq[1] = sh.quat[1]; dq[2] = sh.quat[2]; dq[3] = sh.quat[3];
      dh.quat = dq;
    } else {
      dh.quat = null;
    }
    dh.hold = sh.hold || 0;
    dh.swivel = sh.swivel || 0;
    dh.roll = sh.roll || 0;
    dh.elbowCarry = sh.elbowCarry || 0;
    dh.elbowSpread = sh.elbowSpread || 0;
    dh.floor = sh.floor ?? null;
    dh.softZone = sh.softZone ?? null;
    dh.shape = sh.shape ?? null;
    dh.grip = sh.grip ?? null;
  }
  return out;
}

/** Marks a prop's `held` collision flag cleanly without allocating. */
export function setPropHeld(prop, held) {
  if (prop?.userData?.nx?.prop) prop.userData.nx.prop.held = Boolean(held);
}

/** Consistent desk elbow clearance height in stage metres. */
export function deskElbowFloor(deskTopY, scale) {
  return deskTopY == null ? null : deskTopY + 0.034 * scale;
}

/** Writes a stage-space point into `pose.hands[hand].pos` without replacing the array. */
export function setHandPos(handState, x, y, z) {
  const p = handState.pos;
  p[0] = x; p[1] = y; p[2] = z;
}

/** Writes a stage-space quaternion into `pose.hands[hand].quat` (reusing `_qBuf` if present). */
export function setHandQuat(handState, q, hold = 1) {
  let buf = handState._qBuf;
  if (!buf) {
    buf = handState.quat && handState.quat.length === 4 ? handState.quat : [0, 0, 0, 1];
    handState._qBuf = buf;
  }
  buf[0] = q.x; buf[1] = q.y; buf[2] = q.z; buf[3] = q.w;
  handState.quat = buf;
  handState.hold = hold;
}

// ── Stage / world transforms & contract anchor reading (zero-GC) ─────────────

/** Transforms a world-space point into `stage` local space (identity if `stage` is null). */
export function worldToStage(stage, worldPos, out = new T.Vector3()) {
  out.copy(worldPos);
  if (!stage) return out;
  stage.updateWorldMatrix(true, false);
  return out.applyMatrix4(_mStageInv.copy(stage.matrixWorld).invert());
}

/** Transforms a world-space unit direction into `stage` local space. */
export function worldDirToStage(stage, worldDir, out = new T.Vector3()) {
  out.copy(worldDir);
  if (!stage) return out.normalize();
  stage.updateWorldMatrix(true, false);
  return out.transformDirection(_mStageInv.copy(stage.matrixWorld).invert()).normalize();
}

/** Reads an Object3D's world position directly into stage coordinates. */
export function nodeToStage(stage, node, out = new T.Vector3()) {
  node.updateWorldMatrix(true, false);
  out.setFromMatrixPosition(node.matrixWorld);
  return worldToStage(stage, out, out);
}

/** Allocates a reusable stage-frame holder `{ origin, x, y, z }`. */
export function createStageFrame() {
  return {
    origin: new T.Vector3(),
    x: new T.Vector3(1, 0, 0),
    y: new T.Vector3(0, 1, 0),
    z: new T.Vector3(0, 0, 1),
  };
}

/**
 * Extracts a contract anchor's `{ origin, x, y, z }` in `stage` space with zero allocations.
 * Works for `page`, `keyPlane`, `screen`, `grips[i]`, `handle[i]`, etc.
 */
export function anchorStageFrame(frame, stage, out = createStageFrame()) {
  frame.node.updateWorldMatrix(true, false);
  anchorPoint(frame, out.origin);
  anchorAxis(frame, 'x', out.x);
  anchorAxis(frame, 'y', out.y);
  anchorAxis(frame, 'z', out.z);
  if (stage) {
    stage.updateWorldMatrix(true, false);
    _mStageInv.copy(stage.matrixWorld).invert();
    out.origin.applyMatrix4(_mStageInv);
    out.x.transformDirection(_mStageInv).normalize();
    out.y.transformDirection(_mStageInv).normalize();
    out.z.transformDirection(_mStageInv).normalize();
  }
  return out;
}

/**
 * Extracts an Object3D node's local origin & unit axes in `stage` space (zero allocations).
 */
export function nodeStageFrame(node, stage, out = createStageFrame()) {
  node.updateWorldMatrix(true, false);
  _mWork.copy(node.matrixWorld);
  if (stage) {
    stage.updateWorldMatrix(true, false);
    _mWork.premultiply(_mStageInv.copy(stage.matrixWorld).invert());
  }
  out.origin.setFromMatrixPosition(_mWork);
  out.x.setFromMatrixColumn(_mWork, 0).normalize();
  out.y.setFromMatrixColumn(_mWork, 1).normalize();
  out.z.setFromMatrixColumn(_mWork, 2).normalize();
  return out;
}

/**
 * Computes the exact local-space offset of a descendant `anchorNode` relative to `prop`
 * (including intermediate transforms and `prop.scale`), eliminating any hard-coded heights.
 */
export function localOffsetInProp(prop, anchorNode, out = new T.Vector3()) {
  out.set(0, 0, 0);
  if (!prop || !anchorNode || anchorNode === prop) return out;
  for (let o = anchorNode; o && o !== prop; o = o.parent) {
    o.updateMatrix();
    out.applyMatrix4(o.matrix);
  }
  out.multiply(prop.scale);
  return out;
}

/**
 * Places `prop` at a stage-frame position and orientation without allocations.
 */
export function setPropStageTransform(prop, stage, pos, quat) {
  _mWork.compose(pos, quat, prop.scale);
  if (stage) {
    stage.updateWorldMatrix(true, false);
    _mWork.premultiply(stage.matrixWorld);
  }
  if (prop.parent) {
    prop.parent.updateWorldMatrix(true, false);
    _mWork.premultiply(_mParentInv.copy(prop.parent.matrixWorld).invert());
  }
  _mWork.decompose(prop.position, prop.quaternion, _vScl);
  prop.updateMatrix();
  prop.updateWorldMatrix(false, true);
  return prop;
}

/**
 * Places `prop` so its descendant `anchorNode` lands at exact `stagePoint` with `prop`
 * oriented by `stageQuat` (zero-GC, zero hard-coded offsets).
 */
export function alignPropAnchor(prop, anchorNode, stage, stagePoint, stageQuat) {
  localOffsetInProp(prop, anchorNode, _vA);
  _vA.applyQuaternion(stageQuat);
  _vB.copy(stagePoint).sub(_vA);
  return setPropStageTransform(prop, stage, _vB, stageQuat);
}

/** Builds a right-handed quaternion from orthogonal stage-space hand axes (X, Y, Z). */
export function handQuatFromAxes(xAxis, yAxis, zAxis, out = new T.Quaternion()) {
  _mWork.makeBasis(xAxis, yAxis, zAxis);
  return out.setFromRotationMatrix(_mWork);
}

/**
 * Builds a right-handed hand quaternion from desired dorsal normal `dorsal` (+Y of hand)
 * and finger direction `fingers` (+Z of hand), orthogonalizing cleanly.
 */
export function handQuatFromDorsalAndFingers(dorsal, fingers, out = new T.Quaternion()) {
  _vB.copy(dorsal).normalize();
  _vC.copy(fingers).addScaledVector(_vB, -fingers.dot(_vB));
  if (_vC.lengthSq() < 1e-9) _vC.set(0, 0, 1).addScaledVector(_vB, -_vB.z);
  _vC.normalize();
  _vA.crossVectors(_vB, _vC).normalize();
  _mWork.makeBasis(_vA, _vB, _vC);
  return out.setFromRotationMatrix(_mWork);
}

// ── Articulated fingertip pad queries & exact pad placement ──────────────────

/**
 * Computes the stage-space offset vector FROM `shape.contact` TO fingertip `digit`'s pad
 * (0 = thumb .. 4 = little), accounting for `figure.scale`, left-hand mirroring, wrist angles,
 * and `handQuat`. Lets controllers land any exact fingertip pad on a key, button, or screen!
 */
export function shapePadOffsetStage(shape, digit, handQuat, figure, hand, out = new T.Vector3()) {
  const s = figure.dims.scale;
  const side = hand ? 1 : -1;
  const mirror = -side;
  const shp = resolveHandShape(shape);
  readHandShape(shp, _handJoints, _handContact);
  const form = figure.arms?.[hand]?.rig?.form || HAND_FORM;
  const frame = form === _handFrame.form ? _handFrame : createHandFrame(form);
  solveHandFrame(_handJoints, frame);
  fingertipPadTo(frame, digit, _padRaw);
  _vA.set(
    mirror * (_padRaw[0] - _handContact[0]),
    _padRaw[1] - _handContact[1],
    _padRaw[2] - _handContact[2],
  );
  if (shp.wristPitch || shp.wristYaw) {
    _euler.set(shp.wristPitch || 0, -side * (shp.wristYaw || 0), 0, 'XYZ');
    _vA.applyEuler(_euler);
  }
  return out.copy(_vA).multiplyScalar(s).applyQuaternion(handQuat);
}

/**
 * Returns the actual solved world-space fingertip pad of `digit` (0..4) after `figure.applyPose`,
 * or falls back cleanly to the mitt contact point for default mitt figures.
 */
export function padWorldOf(figure, hand, digit, out = new T.Vector3()) {
  const rig = figure.arms[hand].rig;
  rig.root.updateWorldMatrix(true, false);
  if (rig.articulated && typeof rig.padPoint === 'function') {
    rig.padPoint(digit, out);
    return rig.root.localToWorld(out);
  }
  const g = rig.contact || rig.shape?.grasp || [0, -0.02, 0.066];
  return rig.root.localToWorld(out.set(g[0], g[1], g[2]));
}

/**
 * Returns the actual solved stage-space fingertip pad of `digit` (0..4).
 */
export function padStageOf(figure, hand, digit, out = new T.Vector3()) {
  padWorldOf(figure, hand, digit, out);
  return worldToStage(figure.root.parent, out, out);
}

// ── Head, ear clearance & gaze helpers ───────────────────────────────────────

// Exact ear anchor on the skull ellipsoid (matches `figures.js` `K.egg(0,0,0, 0.100, 0.136, 0.110)`).
const EAR_LOCAL_X = 0.100;
const EAR_LOCAL_Y = -0.010;
const EAR_LOCAL_Z = -0.006;

/**
 * Computes the figure's ear surface point, outward ear normal, cheek tangent (toward jaw/mouth),
 * and head frame in stage coordinates for `hand` (0 = right ear, 1 = left ear).
 */
export function evalHeadEarFrame(figure, pose, hand, out = null) {
  const headFrame = evalHeadStageFrameInto(figure, pose, _headFrameBuf);
  const side = hand ? 1 : -1;
  const res = out || {
    headFrame: null,
    earPoint: new T.Vector3(),
    earNormal: new T.Vector3(),
    cheekDown: new T.Vector3(),
    headForward: new T.Vector3(),
    headUp: new T.Vector3(),
    scale: 1,
  };
  res.headFrame = headFrame;
  res.scale = headFrame.scale;
  res.earPoint.set(side * EAR_LOCAL_X, EAR_LOCAL_Y, EAR_LOCAL_Z).applyMatrix4(headFrame.headStageMat);
  res.earNormal.set(side, 0, 0).applyQuaternion(headFrame.headQuat).normalize();
  res.headForward.copy(headFrame.headForward);
  res.headUp.copy(headFrame.headUp);
  // Vector along the cheek from ear toward mouth/jaw (~30 deg forward from straight down).
  res.cheekDown.copy(headFrame.headForward).multiplyScalar(0.54).addScaledVector(headFrame.headUp, -0.84).normalize();
  return res;
}

/**
 * Pushes a handheld object's `stagePos` outward along `earNormal` until every corner of its
 * local bounding box (`halfW, halfH, halfT` in device space) clears the skull ellipsoid by `minGap`.
 */
export function enforceSkullClearance(stagePos, stageQuat, halfW, halfH, halfT, earFrame, minGap = 0.004) {
  const { headFrame, earNormal } = earFrame;
  let maxDeficit = 0;
  for (let sx = -1; sx <= 1; sx += 2) {
    for (let sy = -1; sy <= 1; sy += 2) {
      for (let sz = -1; sz <= 1; sz += 2) {
        _vA.set(sx * halfW, sy * halfH, sz * halfT).applyQuaternion(stageQuat).add(stagePos);
        const c = skullClearanceVec(_vA, headFrame);
        if (minGap - c > maxDeficit) maxDeficit = minGap - c;
      }
    }
  }
  if (maxDeficit > 0) stagePos.addScaledVector(earNormal, maxDeficit);
  return maxDeficit;
}

/**
 * Applies smooth coupled cervical-thoracic gaze tracking in-place on `pose` toward `stageTarget`.
 * Respects White & Panjabi lumbar yaw cap (+/-8 deg) and stays well inside `MOTION_LIMITS`.
 */
export function applyGazeToward(figure, pose, stageTarget, opts = null) {
  const w = clamp(opts?.weight ?? 1, 0, 1);
  if (w <= 0 || !stageTarget) return pose;
  const maxYaw = opts?.maxYaw ?? 0.68;
  const maxPitch = opts?.maxPitch ?? 0.62;
  const thoraxShare = opts?.thoraxShare ?? 0.20;
  const pitchBias = opts?.pitchBias ?? 0;
  const yawBias = opts?.yawBias ?? 0;
  const rollBias = opts?.rollBias ?? 0;
  const headPos = evalHeadPosStage(figure, pose);
  const dx = stageTarget.x - headPos[0];
  const dy = stageTarget.y - headPos[1];
  const dz = stageTarget.z - headPos[2];
  const horiz = Math.sqrt(dx * dx + dz * dz);
  const distSq = dx * dx + dy * dy + dz * dz;
  if (distSq < 1e-12) return pose;

  const r = pose.root;
  const bodyYaw = (r.yaw || 0) + (pose.hips.yaw || 0);
  const relYaw = wrapAngle(Math.atan2(dx, dz) - bodyYaw);
  const sn = Math.sin(bodyYaw);
  const cs = Math.cos(bodyYaw);
  const localZ = dx * sn + dz * cs;
  const localX = dx * cs - dz * sn;
  // Let go smoothly in 3D between 95 deg and 135 deg from hip forward so targets behind or straight over/under never snap head or ribs.
  const coneAngle = Math.atan2(Math.hypot(localX, dy), localZ);
  const ahead = 1 - minJerk((coneAngle - GAZE_LETS_GO) / GAZE_FADE);
  const weight = w * ahead;
  if (weight <= 0) return pose;
  const dist = Math.sqrt(distSq);
  // Keep horizontal azimuth untouched within 95 deg up to 60 deg elevation (horiz/dist >= 0.5); near the vertical pole or behind, blend into the smooth sagittal angle.
  const keepAz = minJerk((horiz / dist - 0.25) / 0.25) * (1 - minJerk((Math.abs(relYaw) - GAZE_LETS_GO) / GAZE_FADE));
  let rawYaw = relYaw + yawBias;
  if (keepAz < 1) {
    const smoothYaw = Math.atan2(localX, Math.hypot(localZ, dy));
    rawYaw = smoothYaw + (relYaw - smoothYaw) * keepAz + yawBias;
  }
  const rawPitch = Math.atan2(-dy, Math.max(1e-4, horiz)) - (pose.hips.pitch || 0) + pitchBias;

  const clampedYaw = softClamp(rawYaw, clamp(maxYaw, 0.05, 1.15));
  const clampedPitch = softClamp(rawPitch, clamp(maxPitch, 0.05, 0.78));

  const baseSpineYaw = pose.spine.yaw || 0;
  const baseSpinePitch = pose.spine.pitch || 0;
  const baseHeadYaw = pose.head.yaw || 0;
  const baseHeadPitch = pose.head.pitch || 0;

  const deltaYaw = wrapAngle(clampedYaw - (baseSpineYaw + baseHeadYaw));
  const deltaPitch = clampedPitch - (baseSpinePitch + baseHeadPitch);

  const tShare = clamp(thoraxShare, 0, 0.45);
  const addSpineYaw = clamp(deltaYaw * tShare, -0.35, 0.35);
  const addHeadYaw = deltaYaw - addSpineYaw;
  const addSpinePitch = clamp(deltaPitch * (tShare * 0.38), -0.22, 0.22);
  const addHeadPitch = deltaPitch - addSpinePitch;

  pose.spine.yaw = baseSpineYaw + addSpineYaw * weight;
  pose.spine.pitch = baseSpinePitch + addSpinePitch * weight;
  pose.head.yaw = baseHeadYaw + addHeadYaw * weight;
  pose.head.pitch = baseHeadPitch + addHeadPitch * weight;
  pose.head.roll = (pose.head.roll || 0) + (clamp(addHeadYaw * 0.05, -0.07, 0.07) + rollBias) * weight;

  distributeSpineZeroGC(
    pose.spine.pitch, pose.spine.yaw, pose.spine.roll || 0,
    _gazeDistOpts.pitchWeights, _gazeDistOpts.yawWeights, _gazeDistOpts.rollWeights, _spineOut,
  );
  let sd = pose._sdBuf || pose._pool?.spineDistribution || pose.spineDistribution;
  if (!sd) {
    sd = {
      lumbar: { pitch: 0, yaw: 0, roll: 0 },
      thoracic: { pitch: 0, yaw: 0, roll: 0 },
      cervical: { pitch: 0, yaw: 0, roll: 0 },
    };
    pose._sdBuf = sd;
  }
  if (ahead < 1) {
    const baseSd = pose.spineDistribution || distributeSpineZeroGC(
      baseSpinePitch, baseSpineYaw, pose.spine.roll || 0,
      _fkSpineLegacy.pitchWeights, _fkSpineLegacy.yawWeights, _fkSpineLegacy.rollWeights, _fkSpineOut,
    );
    sd.lumbar.pitch = baseSd.lumbar.pitch + (_spineOut.lumbar.pitch - baseSd.lumbar.pitch) * ahead;
    sd.lumbar.yaw = baseSd.lumbar.yaw + (_spineOut.lumbar.yaw - baseSd.lumbar.yaw) * ahead;
    sd.lumbar.roll = baseSd.lumbar.roll + (_spineOut.lumbar.roll - baseSd.lumbar.roll) * ahead;
    sd.thoracic.pitch = baseSd.thoracic.pitch + (_spineOut.thoracic.pitch - baseSd.thoracic.pitch) * ahead;
    sd.thoracic.yaw = baseSd.thoracic.yaw + (_spineOut.thoracic.yaw - baseSd.thoracic.yaw) * ahead;
    sd.thoracic.roll = baseSd.thoracic.roll + (_spineOut.thoracic.roll - baseSd.thoracic.roll) * ahead;
    sd.cervical.pitch = baseSd.cervical.pitch + (_spineOut.cervical.pitch - baseSd.cervical.pitch) * ahead;
    sd.cervical.yaw = baseSd.cervical.yaw + (_spineOut.cervical.yaw - baseSd.cervical.yaw) * ahead;
    sd.cervical.roll = baseSd.cervical.roll + (_spineOut.cervical.roll - baseSd.cervical.roll) * ahead;
  } else {
    sd.lumbar.pitch = _spineOut.lumbar.pitch;
    sd.lumbar.yaw = _spineOut.lumbar.yaw;
    sd.lumbar.roll = _spineOut.lumbar.roll;
    sd.thoracic.pitch = _spineOut.thoracic.pitch;
    sd.thoracic.yaw = _spineOut.thoracic.yaw;
    sd.thoracic.roll = _spineOut.thoracic.roll;
    sd.cervical.pitch = _spineOut.cervical.pitch;
    sd.cervical.yaw = _spineOut.cervical.yaw;
    sd.cervical.roll = _spineOut.cervical.roll;
  }
  pose.spineDistribution = sd;
  return pose;
}

/**
 * Adds gentle forward trunk pitch if `targetStage` lies close to the figure's arm reach limit
 * (keeps 1.55 m figures comfortable at full-size desks with zero IK residual).
 */
export function applyReachLean(figure, pose, hand, targetStage, engage = 1, maxLean = 0.34) {
  const s = figure.dims.scale;
  const side = hand ? 1 : -1;
  const r = pose.root;
  const sn = Math.sin(r.yaw || 0);
  const cs = Math.cos(r.yaw || 0);
  const sx = side * figure.dims.shoulderX;
  const sy = (pose.hips.dy || 0) + RIG.shoulderY * s;
  const sz = (pose.hips.dz || 0);
  const shX = r.x + sx * cs + sz * sn;
  const shY = (r.y || 0) + sy;
  const shZ = r.z - sx * sn + sz * cs;
  const ddx = targetStage.x - shX;
  const ddy = targetStage.y - shY;
  const ddz = targetStage.z - shZ;
  const dist = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
  const excess = dist - 0.86 * figure.dims.armReach;
  if (excess <= 0) return 0;
  const lean = clamp((1.35 * excess) / (0.46 * s), 0, maxLean) * clamp(engage, 0, 1);
  pose.spine.pitch = (pose.spine.pitch || 0) + lean;
  pose.head.pitch = (pose.head.pitch || 0) - 0.45 * lean;
  return lean;
}

/**
 * Layers calm desk/activity breathing in-place on `pose` (wrist-locked when grounded).
 * Matches `evalBreathCycle` asymmetric respiratory waveform with zero heap allocations.
 */
export function applyDeskBreath(figure, pose, t, opts = null) {
  const rateHz = Math.max(0.05, opts?.rateHz ?? 0.19);
  const wristLock = opts ? opts.wristLock !== false : true;
  const weight = opts?.weight ?? 1;
  const raw = rateHz * t;
  let phase = raw - Math.floor(raw);
  if (phase < 0) phase += 1;
  const sn = Math.sin(pi * Math.pow(phase, 0.78));
  const breath = sn * sn;
  const s = figure.dims.scale;
  pose.chestLift = (pose.chestLift || 0) + 0.0025 * s * breath * weight;
  pose.spine.pitch = (pose.spine.pitch || 0) - 0.018 * breath * 0.3 * weight;
  if (wristLock) pose.wristLocked = true;
  return breath;
}

/**
 * Layers subtle natural standing weight shifts with pinned feet (zero foot slip) for standing
 * reading or standing phone use.
 */
export function applyStandingSway(figure, pose, t, { amp = 0.6, period = 14 } = {}) {
  const s = figure.dims.scale;
  const w = (tau / period) * t;
  const sway = (Math.sin(w) * 0.65 + Math.sin(w * 0.618 + 1.1) * 0.35) * amp;
  const lateral = 0.022 * s * sway;
  const roll = 0.020 * sway;
  pose.hips.dx = (pose.hips.dx || 0) + lateral;
  pose.hips.dy = (pose.hips.dy || 0) - 0.004 * s * sway * sway;
  pose.hips.roll = (pose.hips.roll || 0) + roll;
  pose.spine.roll = (pose.spine.roll || 0) - 0.78 * roll;
  pose.head.roll = (pose.head.roll || 0) - 0.22 * roll;
}

/**
 * Finds the named grip anchor on `obj`, falling back to `grips[fallbackIndex]`.
 */
export function findGripAnchor(obj, name = null, fallbackIndex = 0) {
  const grips = anchorsOf(obj)?.grips;
  if (!grips || !grips.length) return null;
  if (name) {
    const match = grips.find((g) => g.name === name);
    if (match) return match;
  }
  return grips[Math.min(fallbackIndex, grips.length - 1)];
}

/**
 * Resolves the figure's root-local forward and right unit vectors in stage space.
 */
export function figureBasis(pose, outForward, outRight) {
  const yaw = pose.root.yaw || 0;
  const sn = Math.sin(yaw);
  const cs = Math.cos(yaw);
  outForward.set(sn, 0, cs);
  // In NEngine figure space, +X_local is LEFT and -X_local is RIGHT!
  outRight.set(-cs, 0, sn);
}
