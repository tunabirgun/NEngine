import * as T from '../core/three.js';
import { clamp, glide, lerp } from '../core/math.js';
import { createCleatHitch, hitchPath } from '../library/cleat_hitch.js';
import { blendHandShape, clonePose } from './figures.js';
import { fitWrapGrasp } from './hand_grasp.js';
import { createHandPose } from './hand_model.js';

/**
 * Making fast a small boat line. The raised fitting stands in front of the
 * worker (+Z at zero yaw). Leave room to +X for the lead and -X for the tail.
 * Times in seconds. pose() samples the figure alone, apply() also dresses
 * the line and refreshes the two grip anchors, right hand first. The lead
 * and free end are live points in cleat space. The line can slide through
 * curled guiding fingers while the opposing hand seats a turn.
 */
export function planFerryHitch(K, figure, {
  x = 0, y = 0, z = 0, yaw = 0, depart = 0, arrive = 8,
} = {}) {
  const stage = figure?.root?.parent;
  if (!stage || figure.arms?.length !== 2 || !figure.arms.every(arm => arm.rig?.articulated))
    throw new TypeError("A deckhand needs a parent and hands: 'articulated'");
  if (![x, y, z, yaw, depart, arrive].every(Number.isFinite) || arrive <= depart)
    throw new RangeError('Expected a finite placement and increasing times');
  const duration = arrive - depart, scale = figure.scale;
  const root = K.anchor(stage, 'makingFast', x, y, z);
  root.rotation.y = yaw;
  const { cleat, line, anchors, update } = createCleatHitch(K, root, 0.94 * scale, 0.435 * scale);
  const stagePoint = p => p.applyQuaternion(root.quaternion).add(root.position).toArray();
  const rest = figure.restPose({ x, y, z, yaw }, { posture: 'standing' });
  const handScale = scale * figure.dims.handScale;
  const shape = fitWrapGrasp(anchors.radius + 0.00047, { figure, scale: handScale }).shape;
  const guide = fitWrapGrasp(anchors.radius + 0.001, { figure, scale: handScale, seat: shape.contact[2] }).shape;
  const loose = createHandPose({
    thumb: [0, 39, 0, 0], index: [17, 19, 11, -4], middle: [22, 25, 12],
    ring: [24, 30, 15, 2], little: [19, 29, 14, 5], arch: 8, contact: shape.contact,
  });
  const grips = [-1, 1].map((side, i) => {
    rest.feet[i].pos = stagePoint(K.V(side * 0.165, 0, side * 0.045).multiplyScalar(scale));
    rest.feet[i].yaw = yaw + side * 0.16;
    return { node: line, name: i ? 'lockingTurn' : 'firstTurn', radius: anchors.radius,
      length: 0.118, handPose: 'handle_grip', origin: [], x: [], y: [], z: [], closed: false };
  });

  function sample(time) {
    if (!Number.isFinite(time)) throw new RangeError('Expected finite time');
    const t = 8 * clamp((time - depart) / duration);
    const frame = hitchPath(t), { path, first, second, end } = frame;
    const p = clonePose(rest);
    const across = glide(0.24, 2.8, t) - glide(3.14, 4.57, t);
    const lock = glide(3.9, 5.8, t) - glide(6.17, 7.16, t);
    const pull = glide(6.04, 7.18, t) - glide(7.32, 8, t);
    const work = 1 - glide(7.27, 8, t), lean = lock - across - 0.72 * pull;
    p.hips.dx = 0.038 * scale * lean;
    p.hips.dy -= scale * (0.036 + 0.031 * work + 0.017 * (across + lock));
    p.hips.dz = scale * (0.013 * work - 0.031 * pull);
    p.hips.pitch = 0.062 * work;
    p.hips.yaw = -0.065 * lean;
    p.spine.pitch = 0.13 + 0.17 * work + 0.085 * (lock + across) - 0.112 * pull;
    p.spine.yaw = -0.095 * lean;
    p.spine.roll = -0.06 * lean;
    p.chestLift = 0.0025 * scale * Math.sin(2.06 * t);
    p.head.pitch = 0.46 + 0.045 * work - 0.08 * (lock + across);
    p.head.yaw = 0.37 * (glide(3, 4.8, t) - glide(5.52, 6.98, t))
      - 0.31 * (glide(0.14, 1.83, t) - glide(3.24, 4.88, t)) - 0.12 * pull;

    // Free the right fingers before changing from the bight to the tail.
    // The left hand keeps the other bight until the right has taken up.
    const change = glide(3.13, 3.93, t), finish = glide(6.16, 7.77, t);
    const open = [glide(2.76, 3.12, t) - glide(3.87, 4.15, t) + glide(7.23, 7.5, t),
      glide(5.74, 6.09, t)];
    const feed = [glide(3.9, 4.14, t) - glide(6.7, 6.9, t), 1 - glide(5.76, 6.1, t)];
    const contacts = [change < 0.5 ? first : end, second];
    for (let i = 0; i < 2; i++) {
      const h = p.hands[i], side = i ? 1 : -1;
      const free = i ? finish : glide(7.48, 8, t);
      const swing = i ? 0 : change;
      const grip = i ? frame.left : frame.right;
      const at = grip.clone().lerp(path[end], swing);
      // Rotate about the line, keeping the knuckle line transverse to the
      // forearm. Aim the fingers forward even when the tail hangs nearly down.
      const roll = i ? frame.roll : -frame.dip;
      const along = K.V(Math.cos(roll), Math.sin(roll), 0);
      const tail = K.V().subVectors(path[end - 1], path[end + 1]).normalize();
      along.lerp(tail, swing).lerp(K.V(1, 0, 0), free).normalize();
      const arc = Math.sin(swing * Math.PI);
      const rise = 3 * at.y - 0.15 - 0.16 * swing + 0.24 * open[i] + 0.29 * arc;
      const forward = K.V(-side * 0.11, lerp(rise, 0.055, free), 1);
      const up = K.V().crossVectors(forward, along).normalize();
      forward.crossVectors(along, up);
      const wrist = new T.Quaternion().setFromRotationMatrix(new T.Matrix4().makeBasis(along, up, forward));
      at.add(K.V(0, 0.092 * open[i] ** 1.8, -0.026 * open[i] ** 2).multiplyScalar(handScale).applyQuaternion(wrist));
      at.y += 0.043 * arc;
      at.lerp(K.V(side * 0.3, 0.105, -0.16), free);
      h.pos = stagePoint(at.add(cleat.position));
      h.quat = wrist.premultiply(root.quaternion).toArray();
      h.hold = 1;
      h.roll = 0;
      h.elbowCarry = 1;
      h.swivel = h.elbowSpread = -0.19 + 0.04 * open[i];
      h.shape = blendHandShape(blendHandShape(shape, guide, feed[i]), loose, open[i]);
    }
    return { frame, pose: p, contacts, open, feed };
  }
  function place({ frame, contacts, open, feed }) {
    update(frame);
    for (let i = 0; i < 2; i++) {
      const j = contacts[i], g = grips[i];
      const axis = K.V().subVectors(frame.path[j + 1], frame.path[j - 1]).normalize();
      const cross = K.V().crossVectors(axis, K.V(0, 1, 0)).normalize();
      frame.path[j].toArray(g.origin);
      axis.toArray(g.y);
      cross.toArray(g.x);
      cross.cross(axis).toArray(g.z);
      g.closed = open[i] === 0;
      g.guiding = g.closed && feed[i] > 0;
    }
  }
  function apply(time) {
    const state = sample(time);
    place(state);
    return figure.applyPose(state.pose);
  }
  place(sample(depart));
  return Object.freeze({ figure, root, cleat, line, rope: line, anchors, grips, depart, arrive,
    duration, pose: time => sample(time).pose, apply });
}
