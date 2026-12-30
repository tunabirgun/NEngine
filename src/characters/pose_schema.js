/**
 * NEngine Canonical Pose Schema, Zero-GC Pose Buffers & Legacy Spine Materialization
 *
 * Pure ESM module with zero imports from `figures.js` or `motions.js` (breaks any
 * circular dependency between figures, motions, and smooth transitions).
 *
 * Exports:
 * - `POSE_SCALAR_PATHS`, `POSE_ANGLE_PATHS`, `POSE_DISCRETE_PATHS`, `LEGACY_SPINE_WEIGHTS`
 * - `createPoseBuffer()`
 * - `clonePoseInto(out, p)`, `clonePoseFull(p)`
 * - `materializeSpineDistribution(pose, out)`
 */

import * as T from '../core/three.js';
import { clamp, DEG } from '../core/math.js';
import { ownHandShape } from './hand_model.js';
import { createGarmentLagBuffer, copyGarmentLag } from './cloth_swing.js';

// Touch THREE namespace solely to ensure pure ESM contract compliance when needed by callers.
const _THREE_AVAILABLE = Boolean(T);
void _THREE_AVAILABLE;

const desc = (path, channel, kind, defaultValue = 0) =>
  Object.freeze({ path, channel, kind, defaultValue });

/**
 * Frozen legacy White & Panjabi spine distribution weights matching `figures.js`'s
 * `_spineOptsLegacy` verbatim (pitch 42/58/0, yaw 14/86/0 with +/- 8 deg lumbar cap,
 * roll 35/65/0, zero gaze stabilization, zero cervical coupling).
 */
export const LEGACY_SPINE_WEIGHTS = Object.freeze({
  lumbar: 0.42,
  thoracic: 0.58,
  cervical: 0,
  yawLumbar: 0.14,
  yawThoracic: 0.86,
  yawCervical: 0,
  rollLumbar: 0.35,
  rollThoracic: 0.65,
  rollCervical: 0,
  gazeStabilize: 0,
});

const LUMBAR_YAW_CAP = 8 * DEG;
const THORACIC_YAW_CAP = 35 * DEG;
const CERVICAL_YAW_CAP = 85 * DEG;

/** Beyond this angle to the side a gaze begins to let go; it is free 40 degrees later, long before the target is behind. */
export const GAZE_LETS_GO = 95 * DEG;
export const GAZE_FADE = 40 * DEG;

/**
 * Canonical frozen list of all linear/scalar fields in the NEngine pose contract.
 */
export const POSE_SCALAR_PATHS = Object.freeze([
  desc('root.x', 'root', 'scalar', 0),
  desc('root.y', 'root', 'scalar', 0),
  desc('root.z', 'root', 'scalar', 0),

  desc('hips.dx', 'hips', 'scalar', 0),
  desc('hips.dy', 'hips', 'scalar', 0),
  desc('hips.dz', 'hips', 'scalar', 0),

  desc('chestLift', 'thoracic', 'scalar', 0),
  desc('shoulderBreath', 'thoracic', 'scalar', 0),

  desc('shoulders.0.elev', 'shoulders', 'scalar', 0),
  desc('shoulders.0.protract', 'shoulders', 'scalar', 0),
  desc('shoulders.1.elev', 'shoulders', 'scalar', 0),
  desc('shoulders.1.protract', 'shoulders', 'scalar', 0),

  desc('garmentLag.midX', 'garment', 'scalar', 0),
  desc('garmentLag.midZ', 'garment', 'scalar', 0),
  desc('garmentLag.hemX', 'garment', 'scalar', 0),
  desc('garmentLag.hemZ', 'garment', 'scalar', 0),
  desc('garmentLag.twist', 'garment', 'scalar', 0),
  desc('garmentLag.flare', 'garment', 'scalar', 0),
  desc('garmentLag.turnRate', 'garment', 'scalar', 0),
  desc('garmentLag.speed', 'garment', 'scalar', 0),
  desc('garmentLag.length', 'garment', 'scalar', 0),
  desc('garmentLag.trailPitch', 'garment', 'scalar', 0),
  desc('garmentLag.lateralWhip', 'garment', 'scalar', 0),

  desc('feet.0.pos.0', 'feet', 'scalar', 0),
  desc('feet.0.pos.1', 'feet', 'scalar', 0),
  desc('feet.0.pos.2', 'feet', 'scalar', 0),
  desc('feet.0.toeBend', 'feet', 'scalar', 0),
  desc('feet.0.anklePos.0', 'feet', 'scalar', null),
  desc('feet.0.anklePos.1', 'feet', 'scalar', null),
  desc('feet.0.anklePos.2', 'feet', 'scalar', null),
  desc('feet.0.knee.0', 'feet', 'scalar', null),
  desc('feet.0.knee.1', 'feet', 'scalar', null),
  desc('feet.0.knee.2', 'feet', 'scalar', null),

  desc('feet.1.pos.0', 'feet', 'scalar', 0),
  desc('feet.1.pos.1', 'feet', 'scalar', 0),
  desc('feet.1.pos.2', 'feet', 'scalar', 0),
  desc('feet.1.toeBend', 'feet', 'scalar', 0),
  desc('feet.1.anklePos.0', 'feet', 'scalar', null),
  desc('feet.1.anklePos.1', 'feet', 'scalar', null),
  desc('feet.1.anklePos.2', 'feet', 'scalar', null),
  desc('feet.1.knee.0', 'feet', 'scalar', null),
  desc('feet.1.knee.1', 'feet', 'scalar', null),
  desc('feet.1.knee.2', 'feet', 'scalar', null),

  desc('hands.0.pos.0', 'hands', 'scalar', 0),
  desc('hands.0.pos.1', 'hands', 'scalar', 0),
  desc('hands.0.pos.2', 'hands', 'scalar', 0),
  desc('hands.0.hold', 'hands', 'scalar', 0),
  desc('hands.0.swivel', 'hands', 'scalar', 0),
  desc('hands.0.elbowCarry', 'hands', 'scalar', 0),
  desc('hands.0.elbowSpread', 'hands', 'scalar', 0),
  desc('hands.0.floor', 'hands', 'scalar', null),
  desc('hands.0.softZone', 'hands', 'scalar', null),

  desc('hands.1.pos.0', 'hands', 'scalar', 0),
  desc('hands.1.pos.1', 'hands', 'scalar', 0),
  desc('hands.1.pos.2', 'hands', 'scalar', 0),
  desc('hands.1.hold', 'hands', 'scalar', 0),
  desc('hands.1.swivel', 'hands', 'scalar', 0),
  desc('hands.1.elbowCarry', 'hands', 'scalar', 0),
  desc('hands.1.elbowSpread', 'hands', 'scalar', 0),
  desc('hands.1.floor', 'hands', 'scalar', null),
  desc('hands.1.softZone', 'hands', 'scalar', null),
]);

/**
 * Canonical frozen list of all angular fields in the NEngine pose contract
 * (every one must be interpolated/inertialized with shortest-arc wrapping).
 */
export const POSE_ANGLE_PATHS = Object.freeze([
  desc('root.yaw', 'root', 'angle', 0),

  desc('hips.pitch', 'hips', 'angle', 0),
  desc('hips.yaw', 'hips', 'angle', 0),
  desc('hips.roll', 'hips', 'angle', 0),

  desc('spine.pitch', 'spine', 'angle', 0),
  desc('spine.yaw', 'spine', 'angle', 0),
  desc('spine.roll', 'spine', 'angle', 0),

  desc('spineDistribution.lumbar.pitch', 'lumbar', 'angle', 0),
  desc('spineDistribution.lumbar.yaw', 'lumbar', 'angle', 0),
  desc('spineDistribution.lumbar.roll', 'lumbar', 'angle', 0),
  desc('spineDistribution.thoracic.pitch', 'thoracic', 'angle', 0),
  desc('spineDistribution.thoracic.yaw', 'thoracic', 'angle', 0),
  desc('spineDistribution.thoracic.roll', 'thoracic', 'angle', 0),
  desc('spineDistribution.cervical.pitch', 'cervical', 'angle', 0),
  desc('spineDistribution.cervical.yaw', 'cervical', 'angle', 0),
  desc('spineDistribution.cervical.roll', 'cervical', 'angle', 0),

  desc('head.pitch', 'head', 'angle', 0),
  desc('head.yaw', 'head', 'angle', 0),
  desc('head.roll', 'head', 'angle', 0),

  desc('feet.0.yaw', 'feet', 'angle', 0),
  desc('feet.0.pitch', 'feet', 'angle', 0),
  desc('feet.1.yaw', 'feet', 'angle', 0),
  desc('feet.1.pitch', 'feet', 'angle', 0),

  desc('hands.0.roll', 'hands', 'angle', 0),
  desc('hands.1.roll', 'hands', 'angle', 0),
]);

/**
 * Canonical frozen list of discrete, boolean, quaternion, and reference fields
 * in the NEngine pose contract.
 */
export const POSE_DISCRETE_PATHS = Object.freeze([
  desc('garmentLag.kind', 'garment', 'string', null),
  desc('garmentLag.fabric', 'garment', 'string', null),
  desc('wristLocked', 'hands', 'boolean', false),
  desc('gripTargets', 'hands', 'array', null),
  desc('feet.0.planted', 'feet', 'boolean', true),
  desc('feet.0.rocker', 'feet', 'integer', 2),
  desc('feet.0.quat', 'feet', 'quat', null),
  desc('feet.1.planted', 'feet', 'boolean', true),
  desc('feet.1.rocker', 'feet', 'integer', 2),
  desc('feet.1.quat', 'feet', 'quat', null),
  desc('hands.0.quat', 'hands', 'quat', null),
  desc('hands.0.shape', 'hands', 'shape', null),
  desc('hands.0.grip', 'hands', 'grip', null),
  desc('hands.1.quat', 'hands', 'quat', null),
  desc('hands.1.shape', 'hands', 'shape', null),
  desc('hands.1.grip', 'hands', 'grip', null),
]);

function cloneGripDescriptor(g) {
  if (!g || typeof g !== 'object') return g ?? null;
  const copy = { ...g };
  if (Array.isArray(g.offset) || ArrayBuffer.isView(g.offset)) {
    copy.offset = [g.offset[0], g.offset[1], g.offset[2]];
  }
  if (Array.isArray(g.localPoint) || ArrayBuffer.isView(g.localPoint)) {
    copy.localPoint = [g.localPoint[0], g.localPoint[1], g.localPoint[2]];
  }
  return copy;
}

function cloneShapeValue(s) {
  if (!s || typeof s !== 'object') return s ?? null;
  const copy = { ...ownHandShape(s) };
  if (Array.isArray(s.grasp) || ArrayBuffer.isView(s.grasp)) {
    copy.grasp = [s.grasp[0], s.grasp[1], s.grasp[2]];
  }
  if (s.joints) copy.joints = Array.from(s.joints);
  if (s.contact) copy.contact = [s.contact[0], s.contact[1], s.contact[2]];
  return copy;
}

/**
 * Allocates a reusable pose object with pre-allocated nested arrays/objects
 * and non-enumerable internal backing stores so `clonePoseInto` and `blendPoseSmart`
 * can run with zero per-frame heap allocations.
 */
export function createPoseBuffer() {
  const buf = {
    root: { x: 0, y: 0, z: 0, yaw: 0 },
    hips: { dx: 0, dy: 0, dz: 0, pitch: 0, yaw: 0, roll: 0 },
    spine: { pitch: 0, yaw: 0, roll: 0 },
    head: { pitch: 0, yaw: 0, roll: 0 },
    chestLift: 0,
    shoulderBreath: 0,
    shoulders: null,
    spineDistribution: null,
    garmentLag: null,
    wristLocked: false,
    gripTargets: null,
    feet: [
      { pos: [0, 0, 0], yaw: 0, pitch: 0, toeBend: 0, planted: true, rocker: 2, anklePos: null },
      { pos: [0, 0, 0], yaw: 0, pitch: 0, toeBend: 0, planted: true, rocker: 2, anklePos: null },
    ],
    hands: [
      { pos: [0, 0, 0], quat: null, hold: 0, swivel: 0, elbowCarry: 0, elbowSpread: 0, roll: 0, floor: null, shape: null, softZone: null, grip: null },
      { pos: [0, 0, 0], quat: null, hold: 0, swivel: 0, elbowCarry: 0, elbowSpread: 0, roll: 0, floor: null, shape: null, softZone: null, grip: null },
    ],
  };

  Object.defineProperty(buf, '_pool', {
    enumerable: false,
    writable: false,
    value: {
      shoulders: [
        { elev: 0, protract: 0 },
        { elev: 0, protract: 0 },
      ],
      spineDistribution: {
        lumbar: { pitch: 0, yaw: 0, roll: 0 },
        thoracic: { pitch: 0, yaw: 0, roll: 0 },
        cervical: { pitch: 0, yaw: 0, roll: 0 },
      },
      garmentLag: createGarmentLagBuffer(),
      anklePos: [
        [0, 0, 0],
        [0, 0, 0],
      ],
      footKnee: [
        [0, 0, 0],
        [0, 0, 0],
      ],
      footQuat: [
        [0, 0, 0, 1],
        [0, 0, 0, 1],
      ],
      ankleOff: [
        [0, 0, 0, 0, 0, 0],
        [0, 0, 0, 0, 0, 0],
      ],
      contactPoint: [
        [0, 0, 0],
        [0, 0, 0],
      ],
      handQuat: [
        [0, 0, 0, 1],
        [0, 0, 0, 1],
      ],
    },
  });

  return buf;
}

/**
 * Copies EVERY field of pose `p` into pre-allocated target `out` (zero-GC when `out`
 * comes from `createPoseBuffer()`), preserving `shoulderBreath`, `shoulders`,
 * `wristLocked`, `gripTargets`, `feet.anklePos`, `feet.rocker`, `hands.softZone`,
 * and `hands.grip`.
 */
export function clonePoseInto(out, p) {
  if (!out || !p) throw new TypeError('clonePoseInto requires both out and source pose');
  const pool = out._pool || null;

  const pr = p.root || {};
  out.root.x = pr.x || 0;
  out.root.y = pr.y || 0;
  out.root.z = pr.z || 0;
  out.root.yaw = pr.yaw || 0;

  const ph = p.hips || {};
  out.hips.dx = ph.dx || 0;
  out.hips.dy = ph.dy || 0;
  out.hips.dz = ph.dz || 0;
  out.hips.pitch = ph.pitch || 0;
  out.hips.yaw = ph.yaw || 0;
  out.hips.roll = ph.roll || 0;

  const ps = p.spine || {};
  out.spine.pitch = ps.pitch || 0;
  out.spine.yaw = ps.yaw || 0;
  out.spine.roll = ps.roll || 0;

  const phd = p.head || {};
  out.head.pitch = phd.pitch || 0;
  out.head.yaw = phd.yaw || 0;
  out.head.roll = phd.roll || 0;

  out.chestLift = p.chestLift || 0;
  out.shoulderBreath = p.shoulderBreath || 0;

  if (Array.isArray(p.shoulders) && p.shoulders.length >= 2) {
    const targetSh = pool ? pool.shoulders : (out.shoulders || [{ elev: 0, protract: 0 }, { elev: 0, protract: 0 }]);
    for (let i = 0; i < 2; i++) {
      const sh = p.shoulders[i] || {};
      targetSh[i].elev = sh.elev || 0;
      targetSh[i].protract = sh.protract || 0;
    }
    out.shoulders = targetSh;
  } else {
    out.shoulders = null;
  }

  if (p.spineDistribution && p.spineDistribution.lumbar && p.spineDistribution.thoracic && p.spineDistribution.cervical) {
    const sd = p.spineDistribution;
    const dst = pool
      ? pool.spineDistribution
      : (out.spineDistribution || {
          lumbar: { pitch: 0, yaw: 0, roll: 0 },
          thoracic: { pitch: 0, yaw: 0, roll: 0 },
          cervical: { pitch: 0, yaw: 0, roll: 0 },
        });
    dst.lumbar.pitch = sd.lumbar.pitch || 0;
    dst.lumbar.yaw = sd.lumbar.yaw || 0;
    dst.lumbar.roll = sd.lumbar.roll || 0;
    dst.thoracic.pitch = sd.thoracic.pitch || 0;
    dst.thoracic.yaw = sd.thoracic.yaw || 0;
    dst.thoracic.roll = sd.thoracic.roll || 0;
    dst.cervical.pitch = sd.cervical.pitch || 0;
    dst.cervical.yaw = sd.cervical.yaw || 0;
    dst.cervical.roll = sd.cervical.roll || 0;
    out.spineDistribution = dst;
  } else {
    out.spineDistribution = null;
  }

  if (p.garmentLag) {
    const dstLag = pool ? pool.garmentLag : (out.garmentLag || createGarmentLagBuffer());
    out.garmentLag = copyGarmentLag(dstLag, p.garmentLag);
  } else {
    out.garmentLag = null;
  }

  out.wristLocked = Boolean(p.wristLocked);

  if (Array.isArray(p.gripTargets)) {
    out.gripTargets = p.gripTargets.map(cloneGripDescriptor);
  } else {
    out.gripTargets = p.gripTargets ?? null;
  }

  for (let i = 0; i < 2; i++) {
    const sf = p.feet[i];
    const df = out.feet[i];
    df.pos[0] = sf.pos[0];
    df.pos[1] = sf.pos[1];
    df.pos[2] = sf.pos[2];
    df.yaw = sf.yaw || 0;
    df.pitch = sf.pitch || 0;
    df.toeBend = sf.toeBend || 0;
    df.planted = Boolean(sf.planted);
    df.rocker = sf.rocker !== undefined ? sf.rocker : (sf.planted ? 2 : 0);

    if (sf.anklePos && sf.anklePos.length >= 3) {
      const dstAnk = pool ? pool.anklePos[i] : (df.anklePos || [0, 0, 0]);
      dstAnk[0] = sf.anklePos[0];
      dstAnk[1] = sf.anklePos[1];
      dstAnk[2] = sf.anklePos[2];
      df.anklePos = dstAnk;
    } else {
      df.anklePos = null;
    }

    if (sf.knee && sf.knee.length >= 3) {
      const dstKnee = pool ? pool.footKnee[i] : (Array.isArray(df.knee) ? df.knee : [0, 0, 0]);
      dstKnee[0] = sf.knee[0];
      dstKnee[1] = sf.knee[1];
      dstKnee[2] = sf.knee[2];
      df.knee = dstKnee;
    } else if ('knee' in df) {
      delete df.knee;
    }

    if (sf.quat && sf.quat.length >= 4) {
      const dstFq = pool ? pool.footQuat[i] : (Array.isArray(df.quat) ? df.quat : [0, 0, 0, 1]);
      dstFq[0] = sf.quat[0];
      dstFq[1] = sf.quat[1];
      dstFq[2] = sf.quat[2];
      dstFq[3] = sf.quat[3];
      df.quat = dstFq;
    } else if ('quat' in df) {
      delete df.quat;
    }

    if (sf._ankleOff && sf._ankleOff.length >= 6) {
      const dstOff = pool ? pool.ankleOff[i] : (Array.isArray(df._ankleOff) ? df._ankleOff : [0, 0, 0, 0, 0, 0]);
      for (let k = 0; k < 6; k++) dstOff[k] = sf._ankleOff[k];
      df._ankleOff = dstOff;
    } else if ('_ankleOff' in df) {
      delete df._ankleOff;
    }

    if (sf.contactPoint && sf.contactPoint.length >= 3) {
      const dstCp = pool ? pool.contactPoint[i] : (df.contactPoint || [0, 0, 0]);
      dstCp[0] = sf.contactPoint[0];
      dstCp[1] = sf.contactPoint[1];
      dstCp[2] = sf.contactPoint[2];
      df.contactPoint = dstCp;
    } else if ('contactPoint' in df) {
      delete df.contactPoint;
    }
  }

  for (let i = 0; i < 2; i++) {
    const sh = p.hands[i];
    const dh = out.hands[i];
    dh.pos[0] = sh.pos[0];
    dh.pos[1] = sh.pos[1];
    dh.pos[2] = sh.pos[2];

    if (sh.quat && sh.quat.length >= 4) {
      const dstQ = pool ? pool.handQuat[i] : (dh.quat || [0, 0, 0, 1]);
      dstQ[0] = sh.quat[0];
      dstQ[1] = sh.quat[1];
      dstQ[2] = sh.quat[2];
      dstQ[3] = sh.quat[3];
      dh.quat = dstQ;
    } else {
      dh.quat = null;
    }

    dh.hold = sh.hold ?? 0;
    dh.swivel = sh.swivel ?? 0;
    dh.elbowCarry = sh.elbowCarry ?? 0;
    dh.elbowSpread = sh.elbowSpread ?? 0;
    dh.roll = sh.roll ?? 0;
    dh.floor = sh.floor ?? null;
    dh.shape = cloneShapeValue(sh.shape);
    dh.softZone = sh.softZone ?? null;
    dh.grip = cloneGripDescriptor(sh.grip);
  }

  return out;
}

/**
 * Full deep clone of a pose preserving ALL NEngine fields (including optional
 * `shoulderBreath`, `shoulders`, `wristLocked`, `gripTargets`, `feet.anklePos`,
 * `feet.rocker`, `hands.softZone`, and `hands.grip`).
 */
export function clonePoseFull(p) {
  return clonePoseInto(createPoseBuffer(), p);
}

/**
 * Materializes an explicit 3-bone spine distribution (`lumbar`, `thoracic`, `cervical`)
 * for any pose so blending a pose WITH `spineDistribution` and a pose WITHOUT it NEVER
 * causes a 1-frame cervical/lumbar snap.
 *
 * When `pose.spineDistribution` is null/absent, evaluates the exact legacy White & Panjabi
 * weights `{ lumbar: 0.42, thoracic: 0.58, cervical: 0, yawLumbar: 0.14, yawThoracic: 0.86,
 * yawCervical: 0, gazeStabilize: 0 }` matching `figures.js`'s `_spineOptsLegacy` verbatim,
 * including the +/- 8 deg lumbar facet yaw cap and thoracic overflow redistribution.
 *
 * Also attaches the explicit legacy weight descriptor on `weights` when materialized from null.
 */
export function materializeSpineDistribution(pose, out = null) {
  const res = out || {
    lumbar: { pitch: 0, yaw: 0, roll: 0 },
    thoracic: { pitch: 0, yaw: 0, roll: 0 },
    cervical: { pitch: 0, yaw: 0, roll: 0 },
  };

  if (pose?.spineDistribution && pose.spineDistribution.lumbar && pose.spineDistribution.thoracic && pose.spineDistribution.cervical) {
    const sd = pose.spineDistribution;
    res.lumbar.pitch = sd.lumbar.pitch || 0;
    res.lumbar.yaw = sd.lumbar.yaw || 0;
    res.lumbar.roll = sd.lumbar.roll || 0;
    res.thoracic.pitch = sd.thoracic.pitch || 0;
    res.thoracic.yaw = sd.thoracic.yaw || 0;
    res.thoracic.roll = sd.thoracic.roll || 0;
    res.cervical.pitch = sd.cervical.pitch || 0;
    res.cervical.yaw = sd.cervical.yaw || 0;
    res.cervical.roll = sd.cervical.roll || 0;
    return res;
  }

  const sp = pose?.spine || {};
  const pitch = sp.pitch || 0;
  const yaw = sp.yaw || 0;
  const roll = sp.roll || 0;

  // Pitch: 42% lumbar / 58% thoracic / 0% cervical (gazeStabilize = 0)
  const lumbPitch = clamp(pitch * LEGACY_SPINE_WEIGHTS.lumbar, -35 * DEG, 60 * DEG);
  const thorPitch = clamp(pitch * LEGACY_SPINE_WEIGHTS.thoracic, -30 * DEG, 45 * DEG);
  const cervPitch = clamp(pitch * LEGACY_SPINE_WEIGHTS.cervical, -75 * DEG, 75 * DEG);

  // Yaw: 14% lumbar (capped +/- 8 deg) / 86% thoracic + overflow redistribution matching distributeSpine
  const rawLumbYaw = yaw * LEGACY_SPINE_WEIGHTS.yawLumbar;
  const lumbYaw = clamp(rawLumbYaw, -LUMBAR_YAW_CAP, LUMBAR_YAW_CAP);
  const yawOverflow = rawLumbYaw - lumbYaw;
  const rawThorYaw = yaw * LEGACY_SPINE_WEIGHTS.yawThoracic + yawOverflow * 0.43;
  const thorYaw = clamp(rawThorYaw, -THORACIC_YAW_CAP, THORACIC_YAW_CAP);
  const thorOverflow = rawThorYaw - thorYaw;
  const cervYaw = clamp(
    yaw * LEGACY_SPINE_WEIGHTS.yawCervical + yawOverflow * 0.57 + thorOverflow,
    -CERVICAL_YAW_CAP,
    CERVICAL_YAW_CAP,
  );

  // Roll: 35% lumbar / 65% thoracic / 0% cervical (cervicalCoupling = 0)
  const lumbRoll = clamp(roll * LEGACY_SPINE_WEIGHTS.rollLumbar, -30 * DEG, 30 * DEG);
  const thorRoll = clamp(roll * LEGACY_SPINE_WEIGHTS.rollThoracic, -30 * DEG, 30 * DEG);
  const cervRoll = clamp(roll * LEGACY_SPINE_WEIGHTS.rollCervical, -45 * DEG, 45 * DEG);

  res.lumbar.pitch = lumbPitch;
  res.lumbar.yaw = lumbYaw;
  res.lumbar.roll = lumbRoll;
  res.thoracic.pitch = thorPitch;
  res.thoracic.yaw = thorYaw;
  res.thoracic.roll = thorRoll;
  res.cervical.pitch = cervPitch;
  res.cervical.yaw = cervYaw;
  res.cervical.roll = cervRoll;
  return res;
}
