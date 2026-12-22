/**
 * NEngine Lip Contact — head frame, skull clearance and the rim pivot shared by every sip.
 *
 * A vessel is drunk from by resting its near rim on the lower lip and turning it about that rim
 * toward the face. `poseDrinkSequence` and `poseCupSip` both use `pivotRimAtLip`.
 */

import * as T from '../core/three.js';
import { distributeSpine } from '../kinematics/index.js';
import { RIG } from './figures.js';

const V = (x = 0, y = 0, z = 0) => new T.Vector3(x, y, z);
const _one = V(1, 1, 1);
const _zero = V(0, 0, 0);
const _xAxis = V(1, 0, 0);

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
const _fkPos = V();
const _fkScale = V();
const _fkSpineOut = {
  lumbar: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  thoracic: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  cervical: { pitch: 0, yaw: 0, roll: 0, phaseOffset: 0 },
  lumbarYawClamped: false,
};
const _fkSpineLegacy = {
  gazeStabilize: 0,
  pitchWeights: [0.42, 0.58, 0.0],
  yawWeights: [0.14, 0.86, 0.0],
  rollWeights: [0.35, 0.65, 0.0],
  cervicalCoupling: 0,
};

// Skull ellipsoid semi-axes in head-local unscaled body space (matches figures.js `K.egg(head, skin, 0, 0, 0, 0.1, RIG.headR, 0.11)`).
const SKULL_RX = 0.100;
const SKULL_RY = RIG.headR; // 0.136
const SKULL_RZ = 0.110;
const LOWER_LIP_LOCAL = Object.freeze([0, -0.055, 0.101]); // (0, -0.055, 0.101) * s in stage metres

/**
 * Pure side-effect-free FK for the head stage matrix, orientation quaternion, and
 * lower-lip anchor, matching `figures.js:applyPose` identically.
 */
export function evalHeadStageFrame(figure, pose) {
  const s = figure.dims.scale;
  const r = pose.root;
  const h = pose.hips;
  const sp = pose.spine;
  const hd = pose.head;

  _fkEuler.set(0, r.yaw || 0, 0, 'YXZ');
  _fkQ0.setFromEuler(_fkEuler);
  _fkMRoot.compose(_fkPos.set(r.x || 0, r.y || 0, r.z || 0), _fkQ0, _one);
  _fkMBody.compose(_zero, _fkQ1.identity(), _fkScale.set(s, s, s));
  _fkMLocal.multiplyMatrices(_fkMRoot, _fkMBody);

  _fkEuler.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ');
  _fkQ0.setFromEuler(_fkEuler);
  _fkMHips.compose(_fkPos.set((h.dx || 0) / s, (h.dy || 0) / s, (h.dz || 0) / s), _fkQ0, _one);

  const dist = pose.spineDistribution || distributeSpine(sp.pitch || 0, sp.yaw || 0, sp.roll || 0, _fkSpineLegacy, _fkSpineOut);
  _fkEuler.set(dist.lumbar.pitch || 0, dist.lumbar.yaw || 0, dist.lumbar.roll || 0, 'YXZ');
  _fkQ1.setFromEuler(_fkEuler);
  _fkMLumb.compose(_zero, _fkQ1, _one);

  _fkEuler.set(dist.thoracic.pitch || 0, dist.thoracic.yaw || 0, dist.thoracic.roll || 0, 'YXZ');
  _fkQ2.setFromEuler(_fkEuler);
  _fkMThor.compose(_fkPos.set(0, RIG.lumbarY + (pose.chestLift || 0) / s, 0), _fkQ2, _one);

  _fkEuler.set(
    (dist.cervical.pitch || 0) + (hd.pitch || 0) * 0.35,
    (dist.cervical.yaw || 0) + (hd.yaw || 0) * 0.35,
    (dist.cervical.roll || 0) + (hd.roll || 0) * 0.35,
    'YXZ',
  );
  _fkQ3.setFromEuler(_fkEuler);
  _fkMCerv.compose(_fkPos.set(0, RIG.cervicalY, 0.004), _fkQ3, _one);

  _fkEuler.set((hd.pitch || 0) * 0.65, (hd.yaw || 0) * 0.65, (hd.roll || 0) * 0.65, 'YXZ');
  _fkQ4.setFromEuler(_fkEuler);
  _fkMHead.compose(_fkPos.set(0, RIG.headFromCervicalY, 0.004), _fkQ4, _one);

  _fkMTmp.multiplyMatrices(_fkMHips, _fkMLumb);
  _fkMThor.premultiply(_fkMTmp);
  _fkMCerv.premultiply(_fkMThor);
  _fkMHead.premultiply(_fkMCerv);

  const headStageMat = new T.Matrix4().multiplyMatrices(_fkMLocal, _fkMHead);
  const headStageMatInv = headStageMat.clone().invert();
  const headPos = V();
  const headQuat = new T.Quaternion();
  const headScale = V();
  headStageMat.decompose(headPos, headQuat, headScale);
  headQuat.normalize();

  const lipStage = V(LOWER_LIP_LOCAL[0], LOWER_LIP_LOCAL[1], LOWER_LIP_LOCAL[2]).applyMatrix4(headStageMat);
  const headForward = V(0, 0, 1).applyQuaternion(headQuat).normalize();
  const headUp = V(0, 1, 0).applyQuaternion(headQuat).normalize();

  return { headStageMat, headStageMatInv, headPos, headQuat, lipStage, headForward, headUp, scale: s };
}

/**
 * Signed Euclidean clearance (in metres) of a stage point outside the figure's skull ellipsoid.
 * Positive = outside skull, 0 = on surface, negative = penetrating skull.
 */
export function skullEllipsoidClearance(stagePoint, headFrame) {
  const lp = V(stagePoint[0], stagePoint[1], stagePoint[2]).applyMatrix4(headFrame.headStageMatInv);
  const ux = lp.x / SKULL_RX;
  const uy = lp.y / SKULL_RY;
  const uz = lp.z / SKULL_RZ;
  const q = Math.hypot(ux, uy, uz);
  if (q < 1e-9) return -Math.min(SKULL_RX, SKULL_RY, SKULL_RZ) * headFrame.scale;
  const gx = lp.x / (SKULL_RX * SKULL_RX);
  const gy = lp.y / (SKULL_RY * SKULL_RY);
  const gz = lp.z / (SKULL_RZ * SKULL_RZ);
  const gradNorm = Math.hypot(gx, gy, gz);
  return ((q * (q - 1)) / Math.max(1e-9, gradNorm)) * headFrame.scale;
}

/**
 * Pose of an upright-symmetric vessel whose near rim rests on the lower lip.
 *
 * @param {object} headFrame - from `evalHeadStageFrame`
 * @param {object} opts
 * - `qUpright`: upright vessel orientation facing the drinker's way (its -Z rim meets the lip)
 * - `follow`: 0 keeps the vessel upright, 1 turns it with the head
 * - `tilt`: further turn about the rim toward the face, in radians
 * - `rimY`, `rimRadius`: rim height above the base and outer rim radius; `gap`: skin clearance
 * Returns `{ basePos, quat, nearRim, farRim }`; the far rim stays at least 6 mm outside the skull.
 */
export function pivotRimAtLip(headFrame, { qUpright, follow, tilt, rimY, rimRadius, gap = 0.004 }) {
  const near = V(0, rimY, -rimRadius);
  const across = V(0, 0, 2 * rimRadius);
  const quat = qUpright.clone().slerp(headFrame.headQuat, follow).multiply(new T.Quaternion().setFromAxisAngle(_xAxis, -tilt));
  const nearRim = headFrame.lipStage.clone().addScaledVector(headFrame.headForward, gap);
  const farRim = across.applyQuaternion(quat).add(nearRim);
  for (const [rim, margin] of [[farRim, 0.006], [nearRim, 0.001]]) {
    const push = margin - skullEllipsoidClearance([rim.x, rim.y, rim.z], headFrame);
    if (push > 0) {
      nearRim.addScaledVector(headFrame.headForward, push);
      farRim.addScaledVector(headFrame.headForward, push);
    }
  }
  return { basePos: nearRim.clone().sub(near.applyQuaternion(quat)), quat, nearRim, farRim };
}
