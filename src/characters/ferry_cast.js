import * as T from '../core/three.js';
import { clamp, DEG, glide, lerp } from '../core/math.js';
import { bearingRadius, createMooringEye, eyeRadius, gripOffset } from '../library/mooring_eye.js';
import { blendHandShape, clonePose } from './figures.js';
import { fitCylinderGrasp } from './hand_grasp.js';
import { createHandPose } from './hand_model.js';

const release = 3.46;

// Match the mushroom head, flared foot and neck anchor on the ferry pier.
function makeBollard(K, stage, at, yaw) {
  const base = K.anchor(stage, 'mooringPost');
  base.position.copy(at);
  base.rotation.y = yaw;
  K.roundedBox(base, K.m.castIron, 0, 0.032, 0, 0.54, 0.064, 0.43, { radius: 0.021, segments: 1 });
  K.lathe(base, K.m.castIron, [[0, 0.06], [0.17, 0.06], [0.137, 0.104], [0.118, 0.315],
    [0.217, 0.355], [0.22, 0.4], [0.183, 0.434], [0, 0.448]]);
  for (const x of [-0.212, 0.212]) for (const z of [-0.156, 0.156])
    K.cyl(base, K.m.steel, x, 0.072, z, 0.023, 0.026, 6);
  return K.anchor(base, 'bollard', 0, 0.258, 0);
}

/**
 * Swing a spliced eye over a pier bollard and let the ferry draw it tight.
 * Placement is in the figure parent's metres, facing +Z at yaw zero. The
 * default post is 0.96 m ahead. To use a pier's bollards[i] instead, stand
 * that distance behind its neck anchor, on the same deck. The standing part
 * runs on to lead (an Object3D or [x,y,z] in the parent, beyond the post).
 * Update moving anchors before apply(t). Times are seconds.
 */
export function planFerryCast(K, figure, {
  x = 0, y = 0, z = 0, yaw = 0, depart = 0, arrive = 6, bollard, lead,
} = {}) {
  const stage = figure?.root?.parent;
  if (!stage || figure.arms?.length !== 2 || !figure.arms.every(a => a.rig?.articulated))
    throw new TypeError("A deckhand needs a parent and hands: 'articulated'");
  if (![x, y, z, yaw, depart, arrive].every(Number.isFinite) || arrive <= depart)
    throw new RangeError('Expected a finite placement and increasing times');
  if (bollard !== undefined && !bollard?.isObject3D) throw new TypeError('Expected a bollard neck anchor');
  if (lead !== undefined && !lead?.isObject3D &&
      !(Array.isArray(lead) && lead.length === 3 && lead.every(Number.isFinite)))
    throw new TypeError('Expected a fairlead object or a finite [x, y, z] point');

  const duration = arrive - depart, scale = figure.scale;
  const origin = K.V(x, y, z), up = K.V(0, 1, 0), along = K.V(1, 0, 0);
  const forward = new T.Quaternion().setFromAxisAngle(up, yaw);
  const inverse = forward.clone().invert();
  const toStage = p => p.applyQuaternion(forward).add(origin);
  function localPoint(anchor, out) {
    if (anchor.isObject3D) stage.worldToLocal(anchor.getWorldPosition(out));
    else out.fromArray(anchor);
    return out.sub(origin).applyQuaternion(inverse);
  }
  const rest = figure.restPose({ x, y, z, yaw }, { posture: 'standing' });
  const handScale = scale * figure.dims.handScale, tilt = 16;
  const closed = fitCylinderGrasp({ figure, scale: handScale, tilt, radius: eyeRadius }).shape;
  const loose = createHandPose({
    thumb: [0, 44, 0, 0], index: [18, 22, 10, -3], middle: [20, 25, 15],
    ring: [22, 26, 15, 2], little: [13, 22, 14, 4], arch: 8, contact: closed.contact,
  });
  const wrists = [1, -1].map(side => new T.Quaternion().setFromAxisAngle(up, side * tilt * DEG));
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    rest.feet[i].pos = toStage(K.V(0.18 * side, 0, 0.126 * side).multiplyScalar(scale)).toArray();
    rest.feet[i].yaw += side * 0.12;
  }

  function sample(time) {
    if (!Number.isFinite(time)) throw new RangeError('Expected finite time');
    const t = 6 * clamp((time - depart) / duration);
    const p = clonePose(rest);
    const check = glide(0.57, 1.48, t) - glide(1.49, 2.39, t);
    const load = glide(1.42, 2.32, t) - glide(2.39, 3.12, t);
    const cast = glide(2.32, 3.55, t), recover = glide(3.88, 5.62, t);
    const bend = glide(2.94, 3.74, t) - recover;
    const work = 1 - recover, breath = Math.sin(2.3 * t + 0.37);
    p.hips.dx = (0.047 * check - 0.062 * load + 0.031 * bend) * scale;
    p.hips.dy -= (0.031 + 0.018 * work + 0.033 * load + 0.077 * bend) * scale;
    p.hips.dz = (0.022 * check - 0.051 * load + 0.059 * bend) * scale;
    p.hips.yaw = 0.086 * check - 0.125 * load;
    p.hips.pitch = 0.04 * work + 0.084 * bend;
    p.spine.pitch = 0.035 + 0.083 * work + 0.081 * check - 0.058 * load + 0.29 * bend + 0.007 * breath;
    p.spine.yaw = 0.132 * check - 0.23 * load - 0.07 * bend;
    p.spine.roll = -0.059 * check + 0.075 * load - 0.032 * bend;
    p.chestLift = 0.0026 * breath * scale;
    p.head.pitch = 0.17 + 0.16 * work - 0.14 * check - 0.16 * load + 0.174 * bend;
    p.head.yaw = -0.21 * (1 - glide(0.11, 1.08, t)) - 0.15 * check + 0.23 * load + 0.19 * recover;

    // The second hand joins the crown, checks its weight and swings back.
    // Continue the arms beyond release while the line falls independently.
    const lift = glide(2.33, 3.08, t), lower = glide(3.04, 3.73, t);
    const gather = 1 - glide(0, 1.02, t);
    const center = K.V(0.043 * gather + 0.122 * check - 0.099 * load,
      1.006 + 0.147 * check - 0.067 * load + 0.202 * lift - 0.362 * lower,
      0.361 + 0.139 * check - 0.044 * load + 0.251 * cast).multiplyScalar(scale);
    const turn = new T.Quaternion().setFromEuler(new T.Euler(0,
      0.19 * check - 0.31 * load, 0.42 * gather + 0.133 * work + 0.056 * check - 0.27 * load - 0.133 * cast, 'YXZ'));
    const wristTurn = forward.clone().multiply(turn)
      .multiply(new T.Quaternion().setFromAxisAngle(along, 0.15 + 0.12 * load - 0.24 * lift + 0.26 * lower));
    const open = [clamp(1 - glide(0.67, 0.9, t) + glide(3.27, release, t)), clamp(glide(3.32, release, t))];
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1, h = p.hands[i];
      const w = clamp((i ? 1 : glide(0.04, 0.68, t)) - glide(3.51 + i * 0.08, 5.08 + i * 0.16, t));
      const wrist = wristTurn.clone().multiply(wrists[i]);
      const at = toStage(K.V(side * gripOffset, 0, 0).applyQuaternion(turn).add(center))
        .add(K.V(0, 0.082 * open[i] ** 1.5, -0.016 * open[i]).multiplyScalar(handScale).applyQuaternion(wrist));
      const arc = Math.sin(Math.PI * w);
      h.pos = K.V(...h.pos).lerp(at, w)
        .add(K.V(side * (0.108 * (1 - w) + 0.059 * arc), 0.115 * arc, 0)
          .multiplyScalar(scale).applyQuaternion(forward)).toArray();
      h.elbowCarry = 1;
      h.swivel = h.elbowSpread = 0.17 + 0.17 * load;
      h.roll *= 1 - w;
      h.quat = wrist.toArray();
      h.hold = w;
      h.shape = blendHandShape(h.shape, blendHandShape(closed, loose, open[i]), w);
    }
    return { pose: p, t, center, turn, open };
  }

  bollard ??= makeBollard(K, stage, toStage(K.V(0, 0, 0.96)), yaw);
  const rope = createMooringEye(K, stage), { mesh: line, grips } = rope;
  line.position.copy(origin);
  line.quaternion.copy(forward);
  const post = K.V(), outlet = K.V(), target = K.V();
  const launch = sample(depart + duration * release / 6);
  function updateLine({ t, center, turn, open }) {
    localPoint(bollard, post);
    if (lead) localPoint(lead, outlet);
    else outlet.set(0, 0.6, 3.2);
    const flight = Math.max(0, t - release), tension = glide(3.84, 5.44, t);
    const drift = glide(0, 0.29, flight);
    if (flight > 0) {
      const bearing = Math.atan2(outlet.x - post.x, outlet.z - post.z) * tension;
      turn.setFromAxisAngle(up, bearing);
      target.set(0, -0.148, -lerp(0.28, bearingRadius, tension)).applyQuaternion(turn).add(post);
      center.lerpVectors(launch.center, target, drift);
      center.y = Math.max(target.y, launch.center.y - 0.88 * scale * flight - 4.905 * flight * flight);
    }
    // The far end follows each wrist reversal late. Flatten the opening
    // above the head before gravity seats the crown below the lip.
    const swing = glide(0.85, 1.78, t) - glide(1.8, 2.65, t);
    const send = glide(2.65, 3.52, t);
    const incline = Math.min(0.61 - 0.37 * swing - 0.67 * send, Math.max(0, center.y - 0.54) / 0.79) * (1 - drift);
    const bow = (0.46 - 0.21 * swing - 0.29 * send) * (1 - drift);
    const spread = 0.4 + 0.3 * glide(0.29, 1.25, t) + 0.24 * swing + 0.3 * send;
    // The heavier crown drops first. The distant splice is already carried
    // by the vessel as the two legs take the strain and rise off the plate.
    const reach = Math.hypot(outlet.x - post.x, outlet.z - post.z);
    const slope = clamp(Math.atan2(outlet.y - post.y + 0.09, reach), 0, 0.45);
    const climb = glide(0.08, 0.39, flight) * (slope + 0.16 * (1 - glide(3.78, 4.32, t)));
    const sag = 0.17 + 0.062 * swing - 0.065 * drift - 0.065 * tension;
    rope.update({ center, turn, incline, bow, spread, climb, tension, open, lead: outlet, sag });
  }
  function apply(time) {
    const frame = sample(time);
    updateLine(frame);
    return figure.applyPose(frame.pose);
  }
  updateLine(sample(depart));
  return Object.freeze({ figure, line, rope, grips, bollard, depart, arrive, duration, pose: t => sample(t).pose, apply });
}
