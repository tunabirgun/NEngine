import * as T from '../core/three.js';
import { anchorPose, anchorsOf } from '../library/anchors.js';
import { setStageTransform } from './motions.js';

const up = new T.Vector3(0, 1, 0);

// Metres and radians. Continuity limits are in m/s and rad/s.
export const SUPPORT_TRANSFER_LIMITS = Object.freeze({
  gap: 0.002, penetration: 0.0002, drift: 0.0005, angle: 0.005,
  parked: 0.0005, parkedAngle: 0.001, speed: 3, spin: 6,
});

// Metres in the rest frame must remain metres in world space. Reject shear and reflections too.
export function rigidTransform(matrix) {
  const e = matrix.elements;
  if (!e.every(Number.isFinite) || Math.abs(matrix.determinant() - 1) > 1e-6) return false;
  for (let i = 0; i < 12; i += 4) {
    for (let j = i; j < 12; j += 4) {
      const dot = e[i] * e[j] + e[i + 1] * e[j + 1] + e[i + 2] * e[j + 2];
      if (Math.abs(dot - (i === j ? 1 : 0)) > 1e-6) return false;
    }
  }
  return true;
}

/**
 * A rigid, loose load on a rectangular rest anchor. Times are seconds. The support must
 * stay parked from settle to depart and again from arrive to lift. The audit checks this
 * against the evaluated motion. The footprint is centred on the prop's local Y axis.
 * bottom is the base's local Y, comHeight the centre of mass height above that base.
 */
export function planSupportTransfer({
  prop, support, rest = 0, footprint, x = 0, z = 0, yaw = 0, mu = 0.5,
  settle, depart, arrive, lift,
}) {
  const anchor = anchorsOf(support)?.rest?.[rest];
  if (!prop?.isObject3D || !support?.isObject3D || !Number.isInteger(rest) || !anchor) {
    throw new RangeError('planSupportTransfer requires a prop and a support with a rest anchor');
  }
  for (let p = anchor.node; p; p = p.parent) {
    if (p === prop) throw new RangeError('The prop cannot carry its own support');
  }
  if (![settle, depart, arrive, lift].every(Number.isFinite) || !(settle < depart && depart < arrive && arrive < lift)) {
    throw new RangeError('Expected settle < depart < arrive < lift with two parked intervals');
  }
  const { width, depth, bottom = 0, comHeight } = footprint ?? {};
  if (![width, depth, bottom, comHeight, x, z, yaw, mu].every(Number.isFinite) ||
      width <= 0 || depth <= 0 || comHeight <= 0 || mu < 0) {
    throw new RangeError('Expected positive footprint width, depth and comHeight, finite offsets and non-negative mu');
  }
  const c = Math.abs(Math.cos(yaw)), s = Math.abs(Math.sin(yaw));
  if (2 * Math.abs(x) + width * c + depth * s > anchor.width + 1e-9 ||
      2 * Math.abs(z) + width * s + depth * c > anchor.depth + 1e-9) {
    throw new RangeError('The rotated footprint extends beyond the support');
  }

  const turn = new T.Quaternion().setFromAxisAngle(up, yaw);
  const offset = new T.Vector3(), position = new T.Vector3(), quaternion = new T.Quaternion();

  // Read the current support, including moving ancestors, for a hand controller's contact key.
  function target(outPosition, outQuaternion) {
    anchor.node.updateWorldMatrix(true, false);
    if (!rigidTransform(anchor.node.matrixWorld)) throw new RangeError('The rest anchor needs a rigid transform');
    anchorPose(anchor, outPosition, outQuaternion);
    outPosition.add(offset.set(x, -bottom, z).applyQuaternion(outQuaternion));
    outQuaternion.multiply(turn);
    return outPosition;
  }

  // Outside the closed contact interval the caller's hand controller owns the prop.
  function place(t) {
    if (!Number.isFinite(t)) throw new RangeError('Expected a finite time in seconds');
    if (t < settle || t > lift) return false;
    target(position, quaternion);
    prop.parent?.updateWorldMatrix(true, false);
    if (!prop.matrixAutoUpdate || !prop.matrixWorldAutoUpdate ||
        (prop.parent && !rigidTransform(prop.parent.matrixWorld)) ||
        prop.scale.x !== 1 || prop.scale.y !== 1 || prop.scale.z !== 1) {
      throw new RangeError('The prop needs automatic matrix updates and a rigid transform');
    }
    setStageTransform(prop, null, position, quaternion);
    return true;
  }

  // Blender frame firstFrame corresponds to t = 0. Keep only complete contact samples.
  function contactSpec(fps, firstFrame = 1) {
    const named = (name) => typeof name === 'string' && name.trim() && !/[*?]/.test(name);
    if (!Number.isFinite(fps) || fps <= 0 || !Number.isSafeInteger(firstFrame) ||
        !named(prop.name) || !named(support.name) || prop.name.trim() === support.name.trim()) {
      throw new RangeError('Contact export requires positive fps, an integer firstFrame and distinct object names');
    }
    const start = firstFrame + Math.ceil(settle * fps - 1e-9), end = firstFrame + Math.floor(lift * fps + 1e-9);
    if (end < start || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) {
      throw new RangeError('No valid contact samples at the supplied fps');
    }
    return {
      kind: 'support', subject: prop.name, target: support.name, start_frame: start, end_frame: end,
      max_gap_m: SUPPORT_TRANSFER_LIMITS.gap, max_slip_m: SUPPORT_TRANSFER_LIMITS.drift,
      max_penetration_m: SUPPORT_TRANSFER_LIMITS.penetration,
    };
  }

  return Object.freeze({
    prop, support, anchor, x, z, yaw, mu, settle, depart, arrive, lift, target, place, contactSpec,
    footprint: Object.freeze({ width, depth, bottom, comHeight }),
  });
}
