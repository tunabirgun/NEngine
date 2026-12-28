import * as T from '../core/three.js';
import { clamp } from '../core/math.js';
import { solve2BoneSoftIK } from '../kinematics/index.js';
import { RIG, HAND_PRESETS, legJoints } from './figures.js';
import { evalIdleProfile, IDLE_PRESETS } from './idle_engine.js';
import { withIdle } from './motions.js';
import { applySeatedLapHands } from './body_outline.js';

const hip = new T.Vector3();
const ankle = new T.Vector3();
const axis = new T.Vector3();
const up = new T.Vector3(0, 1, 0);
const orientation = new T.Quaternion();
const angles = new T.Euler(0, 0, 0, 'YXZ');
const leg = { mid: [], end: [], upperDir: [], lowerDir: [], bendDir: [] };
const legOptions = { limbType: 'leg', refVector: new T.Vector3(), softZone: 0 };

// Solve from the pose being authored. The figure may still display an unrelated frame.
function restOnThigh(figure, pose, index, along) {
  const hand = pose.hands[index];
  const foot = pose.feet[index];
  const side = index ? 1 : -1;
  const { root, hips } = pose;
  const { scale } = figure.dims;
  const forward = foot.yaw - root.yaw;
  angles.set(hips.pitch, hips.yaw, hips.roll, 'YXZ');
  hip.set(side * RIG.hipX * scale, 0, 0).applyEuler(angles);
  hip.x += hips.dx;
  hip.y += hips.dy;
  hip.z += hips.dz;
  ankle.fromArray(foot.anklePos ?? foot.pos);
  ankle.x -= root.x;
  ankle.y -= root.y;
  ankle.z -= root.z;
  ankle.applyAxisAngle(up, -root.yaw);
  if (!foot.anklePos) ankle.y += figure.dims.ankle;
  legOptions.refVector.set(side * .08, 0, 1).applyAxisAngle(up, forward);
  legOptions.softZone = .004 * (RIG.thigh + RIG.shin) * scale;
  solve2BoneSoftIK(hip, ankle, RIG.thigh * scale, RIG.shin * scale, 0, legOptions, leg);
  axis.fromArray(leg.upperDir);
  hip.addScaledVector(axis, along * RIG.thigh * scale);

  // Match the tapered trouser profile between the two central lathe rings.
  const thickness = .088 * (.94 + .06 * figure.build) * (1.04 - .08 * (along - .36) / .28);
  const normal = ankle.copy(up).addScaledVector(axis, -axis.y).normalize();
  hip.addScaledVector(normal, (thickness + .008) * scale);
  hip.applyAxisAngle(up, root.yaw);
  hand.pos[0] = root.x + hip.x;
  hand.pos[1] = root.y + hip.y;
  hand.pos[2] = root.z + hip.z;
  angles.set(-Math.asin(clamp(axis.y, -1, 1)), root.yaw + Math.atan2(axis.x, axis.z), 0, 'YXZ');
  hand.quat = orientation.setFromEuler(angles).toArray();
  hand.hold = 1;
  hand.shape = HAND_PRESETS.rest_flat;
}

/** Hands that lie on a thigh, or on the hand that does, go along when the hips shift; else the leg would move into them. */
function rideOnLap(figure, base, pose) {
  const s = figure.scale, [a, b] = base.hands.map((h) => h.pos);
  const rests = base.hands.map((h) => {
    if (!h.quat || !h.hold) return { d: Infinity };
    return [0, 1].map((l) => {
      const { hip, knee } = legJoints(figure, base, l), u = knee.map((k, c) => k - hip[c]);
      const t = clamp(u.reduce((sum, x, c) => sum + x * (h.pos[c] - hip[c]), 0) / u.reduce((sum, x) => sum + x * x, 0), 0, 1);
      return { l, t, d: Math.hypot(...h.pos.map((x, c) => x - hip[c] - t * u[c])) };
    }).sort((p, q) => p.d - q.d)[0];
  });
  const lower = rests[0].d < rests[1].d ? 0 : 1, touching = Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < 0.15 * s;
  for (let i = 0; i < 2; i++) {
    const { l, t, d } = rests[touching && rests[i].d > rests[lower].d + 0.025 * s ? lower : i]; // the upper hand goes with the lower one
    if (d > 0.158 * s) continue;
    const was = legJoints(figure, base, l), now = legJoints(figure, pose, l);
    const go = now.hip.map((x, c) => x - was.hip[c]), u = was.knee.map((x, c) => (x - was.hip[c]) / (RIG.thigh * s));
    const raised = u[1] > 0.15;
    const rawSlide = t * (go[0] * u[0] + go[1] * u[1] + go[2] * u[2]); // along the thigh they keep their distance to the belly
    const slide = raised ? Math.max(0, -rawSlide) * 0.55 : rawSlide;
    pose.hands[i].pos = pose.hands[i].pos.map((x, c) => x + (1 - t) * go[c] + t * (now.knee[c] - was.knee[c]) + slide * (raised && c === 1 ? 0.25 * u[c] : u[c]));
  }
}

/**
 * Layer small weight adjustments and two independent hand rests onto a seated
 * pose. Pass lapHands in right/left order to reserve a hand for another action.
 * Fixed grips, supported wrists and explicit targets take precedence.
 */
export function poseSeatedIdle(figure, base, t, options = {}) {
  const preset = options.preset ?? 'seated_listener_nod';
  if (!Object.hasOwn(IDLE_PRESETS, preset) || IDLE_PRESETS[preset].posture === 'standing') {
    throw new RangeError('Expected a seated or shared idle preset');
  }
  const profile = evalIdleProfile(preset, t, { seed: figure.name, ...options, scale: figure.scale });
  const pose = withIdle(base, profile);
  const { primary, primaryVariant, secondary } = profile.habits;
  const shift = primary * (2 * primaryVariant - 1);
  pose.hips.dx = base.hips.dx + .018 * figure.scale * shift;
  pose.hips.dz += .014 * figure.scale * secondary;
  pose.hips.roll += .023 * shift;
  pose.hips.pitch += .038 * secondary;
  pose.head.roll -= .015 * shift;
  pose.head.pitch -= .022 * secondary;

  const free = [0, 1].map((i) => {
    const hand = pose.hands[i];
    const foot = pose.feet[i];
    return !(options.lapHands?.[i] === false || pose.wristLocked || profile.wristLocked || hand.grip || hand.gripAnchor ||
      hand.hold || hand.quat || hand.floor != null || pose.gripTargets?.some(g => g?.hand === i) ||
      !foot.planted || foot.pitch || foot.toeBend);
  });

  if (figure.garments) {
    applySeatedLapHands(figure, base, pose, free, shift, profile.persona.side, secondary);
    rideOnLap(figure, base, pose);
    return pose;
  }

  for (let i = 0; i < 2; i++) {
    if (!free[i]) continue;
    const offset = (i ? 1 : -1) * profile.persona.side;
    restOnThigh(figure, pose, i, .592 + .022 * offset + .018 * shift);
  }
  rideOnLap(figure, base, pose);
  return pose;
}
