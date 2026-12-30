import { Quaternion, Vector3 } from '../core/three.js';
import { clamp, glide } from '../core/math.js';
import { anchorPoint } from '../library/anchors.js';
import { clonePose, blendHandShape } from './figures.js';
import { restClothes } from './clothing.js';
import { gripProfile, gripScale } from './hand_grasp.js';
import { selectGrasp } from './grasp_types.js';
import { createReachGrasp, planHandTransition } from './hand_motion.js';
import { poseReachAndGrasp, setPoseGrip } from './motions.js';
import { armAngles, wristStrain } from './prop_choreography.js';
import { planGripClearance } from './grip_clearance.js';

// Rotate only through symmetries of the contact surface. A sheet can
// exchange faces, a pen can roll about its shaft, a fixed handle stays put.
function wristOptions(anchor, type, scale) {
  const profile = type ? null : gripProfile(anchor, scale);
  const flat = type ? ['prism', 'sheet', 'key'].includes(type.geometry)
    : ['pinch', 'chuck', 'lateral', 'book'].includes(profile);
  const round = type ? ['pen', 'sphere', 'cylinder'].includes(type.geometry)
    : ['tripod', 'sphere', 'scissor'].includes(profile);
  const options = [];
  if (flat || type?.geometry === 'sphere' || type?.id === 21 || profile === 'sphere')
    options.push([anchor.z, Math.PI]);
  if (flat && type?.geometry !== 'sheet' && profile !== 'book')
    options.push([anchor.x, Math.PI], [anchor.y, Math.PI]);
  if (round && !anchor.kind) options.push([anchor.y, Math.PI / 2], [anchor.y, -Math.PI / 2], [anchor.y, Math.PI]);
  return options;
}

// A few thumb paths take a long detour around the index. For these, route
// through the open hand with two rate-limited moves instead.
function fingerPath(figure, from, grasp, tier, disk) {
  const path = createReachGrasp({ figure, from, grasp, tier, peak: disk ? 0.55 : 0.66, overshoot: disk ? 0.035 : 0.018 });
  if (path.duration <= 1.3) return path;
  const open = path.sample(path.peakTime);
  const spread = planHandTransition(from, open, { figure, tier });
  const close = planHandTransition(open, grasp, { figure, tier });
  const duration = spread.duration + close.duration;
  if (duration >= path.duration) return path;
  return {
    duration,
    sample: t => t < spread.duration ? spread.sample(t) : close.sample(t - spread.duration),
  };
}

/**
 * Reach from idle, hold a live grips/handle frame, open the fingers and return.
 * All times are seconds. `base` is an idle pose or a pure function of time.
 * Set the prop transform before sampling. The figure follows it during the
 * hold, and the prop stays under the caller's control throughout.
 *
 * `pose(t, currentBase?)` returns a fresh pose. `apply(t, currentBase?)`
 * applies that pose to the figure. Reach and withdrawal may lengthen to
 * respect joint rates. Use contactAt, releaseAt, withdrawAt and duration
 * to time the prop's motion and the next action.
 */
export function planGripInteraction(figure, base, {
  hand = 0, anchor, reach = 0.9, hold = 0.6, release = 0.14, withdraw = 0.82,
  lift = 0.055, bow = -0.03, floor = null, tier = 'everyday',
} = {}) {
  if ((hand !== 0 && hand !== 1) || !figure?.root?.parent || !figure.arms?.[hand]?.rig?.articulated)
    throw new TypeError('Expected a staged figure with an articulated hand (0 or 1)');
  if (!anchor?.node?.isObject3D ||
      ![anchor.origin, anchor.x, anchor.y, anchor.z].every(v => v?.length === 3 && v.every(Number.isFinite)) ||
      !Number.isFinite(anchor.radius) || !Number.isFinite(anchor.length) || anchor.radius <= 0 || anchor.length <= 0)
    throw new TypeError('Expected a dimensioned grip anchor');
  if (![reach, hold, release, withdraw, lift, bow].every(Number.isFinite) ||
      reach <= 0 || hold < 0 || release <= 0 || withdraw <= 0)
    throw new RangeError('Expected positive grip timings and a nonnegative hold');

  const idle = typeof base === 'function' ? base : () => base;
  const initial = idle(0);
  if (!initial?.hands?.[hand]) throw new TypeError('Expected a base pose or a function of time');
  // The shared reach solver caches the fit and places it on the live frame.
  const options = { hand, target: anchor, lift, bow, floor };
  const loaded = poseReachAndGrasp(figure, initial, { ...options, u: 1 });
  const frame = loaded.hands[hand];
  const scale = gripScale(anchor, figure);
  const type = anchor.graspType != null || anchor.gripShape || anchor.task ? selectGrasp({ ...anchor, scale }) : null;
  const disk = type?.geometry === 'disk';
  const fingers = fingerPath(figure, initial.hands[hand].shape, frame.shape, tier, disk);
  // Keep the same turning direction even when the forearm passes through
  // a half-turn relative to a pinch. Probe the idle wrist only at setup.
  const saved = figure.pose, start = new Quaternion(), up = new Vector3(0, 1, 0);
  const target = new Quaternion().fromArray(frame.quat), end = target.clone();
  const toStage = figure.root.parent.getWorldQuaternion(new Quaternion()).invert();
  let swivel = 0;
  restClothes(figure, () => {
    try {
      figure.applyPose(initial);
      start.copy(figure.arms[hand].end.quaternion);
      figure.applyPose(loaded);
      let cost = wristStrain(armAngles(figure, hand));
      for (const [axis, angle] of wristOptions(anchor, type, scale)) {
        const turn = new Vector3(...axis).transformDirection(anchor.node.matrixWorld).applyQuaternion(toStage);
        const q = new Quaternion().setFromAxisAngle(turn, angle).multiply(target);
        frame.quat = q.toArray();
        figure.applyPose(loaded);
        const strain = wristStrain(armAngles(figure, hand)) + 0.08 * Math.abs(angle);
        if (strain < cost) { cost = strain; end.copy(q); }
      }
      // Let a loaded wrist recruit the elbow instead of twisting the
      // forearm as the fingers turn across the edge of a flat object.
      if (cost > 1) {
        const home = frame.swivel;
        frame.quat = end.toArray();
        for (const offset of [-0.34, 0.34, 0.68]) {
          frame.swivel = home + offset;
          figure.applyPose(loaded);
          const strain = wristStrain(armAngles(figure, hand)) + Math.abs(offset);
          if (strain < cost) { cost = strain; swivel = offset; }
        }
      }
    } finally {
      if (saved) figure.applyPose(saved);
    }
  });
  const reference = target.clone();
  const adjustment = target.invert().multiply(end);
  end.premultiply(new Quaternion().setFromAxisAngle(up, -initial.root.yaw));
  const middle = start.clone().slerp(end, 0.5);
  const contactAt = Math.max(reach, fingers.duration);
  const releaseAt = contactAt + hold;
  const withdrawAt = releaseAt + release;
  const duration = withdrawAt + Math.max(withdraw, fingers.duration - release);

  function phase(t) {
    if (!Number.isFinite(t)) throw new RangeError('Expected a finite time');
    if (t <= 0 || t >= duration) return 'idle';
    if (t < contactAt) return 'reach';
    if (t <= releaseAt) return 'hold';
    return t < withdrawAt ? 'release' : 'withdraw';
  }

  let approach, retreat;
  function pose(t, currentBase) {
    const part = phase(t);
    const rest = currentBase ?? idle(t);
    if (part === 'idle') return clonePose(rest);
    const outbound = t < contactAt;
    const arm = outbound ? t / contactAt : Math.min(1, (duration - t) / (duration - withdrawAt));
    const digits = outbound ? arm : Math.min(1, (duration - t) / (duration - releaseAt));
    const p = poseReachAndGrasp(figure, rest, { ...options, u: arm, duration: outbound ? contactAt : duration - withdrawAt });
    const h = p.hands[hand];
    const rotation = h.quat ? new Quaternion().fromArray(h.quat) : reference;
    h.swivel += swivel * glide(0, 0.45, arm);
    if (h.quat) h.quat = new Quaternion().fromArray(h.quat).multiply(adjustment).toArray();
    if (part !== 'hold') {
      setPoseGrip(p, hand, null);
      h.shape = blendHandShape(rest.hands[hand].shape, fingers.sample(digits * fingers.duration), glide(0, 0.2, digits));
      const turn = glide(0.14, disk ? 0.76 : 0.95, arm);
      const heading = new Quaternion().setFromAxisAngle(up, rest.root.yaw);
      const wrist = turn <= 0.5
        ? heading.multiply(start.clone().slerp(middle, 2 * turn))
        : heading.multiply(middle).slerp(new Quaternion().fromArray(h.quat), 2 * turn - 1);
      h.quat = wrist.toArray();
      h.hold = glide(0, 0.32, arm);
      const correct = outbound ? approach : retreat;
      if (correct) correct(h, rotation, digits);
    }

    // Look toward the target first. A smaller trunk turn follows the gaze
    // while both feet and the other hand keep the live idle animation.
    anchor.node.updateWorldMatrix(true, false);
    const target = figure.root.parent.worldToLocal(anchorPoint(anchor, new Vector3()));
    const { root, hips } = rest;
    const dx = target.x - root.x, dz = target.z - root.z;
    const c = Math.cos(root.yaw), s = Math.sin(root.yaw);
    const forward = Math.max(0.05, dx * s + dz * c);
    const yaw = clamp(Math.atan2(dx * c - dz * s, forward), -0.65, 0.65);
    const shoulder = root.y + hips.dy + figure.dims.shoulderHeight - figure.dims.hipStand;
    const pitch = clamp(Math.atan2(shoulder - target.y, forward), -0.4, 0.8);
    const look = glide(0, 0.5, arm), lean = glide(0.08, 0.85, arm);
    p.head.yaw += 0.48 * yaw * look;
    p.head.pitch += 0.35 * pitch * look;
    p.spine.yaw += 0.14 * yaw * lean;
    p.spine.pitch += 0.06 * lean;
    if (p.spineDistribution) {
      p.spineDistribution.thoracic.yaw += 0.14 * yaw * lean;
      p.spineDistribution.thoracic.pitch += 0.06 * lean;
    }
    return p;
  }

  const path = time => planGripClearance(figure, hand, anchor, reference, frame.pos, u => pose(time(u), initial).hands[hand]);
  approach = path(u => u * contactAt);
  retreat = path(u => duration - u * (duration - releaseAt));

  return Object.freeze({
    figure, hand, anchor, contactAt, releaseAt, withdrawAt, duration, phase, pose,
    apply: (t, currentBase) => figure.applyPose(pose(t, currentBase)),
  });
}
