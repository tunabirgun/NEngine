import * as T from '../core/three.js';
import { clamp, DEG, glide } from '../core/math.js';
import { createMooringLine } from '../library/mooring_line.js';
import { blendHandShape, clonePose } from './figures.js';
import { fitCylinderGrasp } from './hand_grasp.js';
import { createHandPose } from './hand_model.js';

// Draw, check, reach for another bite with the lead hand, then move the tail
// hand up. Times describe a seven-second take and stretch with the action.
const pulls = [
  { start: 1.12, check: 1.83, change: 2.40, ready: 2.98, draw: 0.27 },
  { start: 3.02, check: 3.73, change: 4.34, ready: 4.88, draw: 0.29 },
  { start: 4.94, check: 5.56, change: 6.10, ready: 6.72, draw: 0.21 },
];
const radius = 0.024;
const initialLength = 4.72; // metres from the inner turn to the centre of the stance

function stroke(t) {
  const grip = [-0.032, 0.303], open = [0, 0];
  let feed = 0, load = 0, tension = 0;
  for (const { start, check, change, ready, draw } of pulls) {
    const pull = glide(start, check, t);
    feed += draw * pull;
    load += glide(start - 0.15, check - 0.09, t) - glide(change - 0.14, ready, t);
    tension += glide(start, check - 0.04, t) - glide(check + 0.08, change + 0.22, t);
    for (let i = 0; i < 2; i++) {
      // Check the new grip under both hands before the other hand opens.
      const a = i ? check : change + 0.045, b = i ? change - 0.045 : ready;
      open[i] += glide(a, a + 0.17, t) - glide(b - 0.17, b, t);
      grip[i] += draw * (glide(a + 0.09, b - 0.09, t) - pull);
    }
  }
  return { grip, open, feed, load, tension };
}

/**
 * Recover slack through a fairlead, staying to one side of the coil.
 * Times are seconds. The worker faces +Z at zero yaw on the figure's parent.
 * Supply a moving Object3D or a point [x,y,z] in that parent's metres, off to
 * the worker's +X. The default outlet is [2.85, 0.53, 0.76] in worker space.
 * Allow a clear patch of deck extending 1.25 m to -X for the coil.
 * Update the vessel before apply(t). pose(t) samples just the figure.
 * The live grips on the line are ordered right (tail), left (lead).
 */
export function planFerryLines(K, figure, {
  x = 0, y = 0, z = 0, yaw = 0, lead, depart = 0, arrive = 7,
} = {}) {
  const stage = figure?.root?.parent;
  if (!stage || figure.arms?.length !== 2 || !figure.arms.every(arm => arm.rig?.articulated))
    throw new TypeError("A deckhand needs a parent and hands: 'articulated'");
  if (![x, y, z, yaw, depart, arrive].every(Number.isFinite) || arrive <= depart)
    throw new RangeError('Expected a finite placement and increasing times');
  if (lead !== undefined && !lead?.isObject3D &&
      !(Array.isArray(lead) && lead.length === 3 && lead.every(Number.isFinite)))
    throw new TypeError('Expected a fairlead object or a finite [x, y, z] point');

  const scale = figure.scale;
  const rest = figure.restPose({ x, y, z, yaw }, { posture: 'standing' });
  const origin = K.V(x, y, z), forward = new T.Quaternion().setFromAxisAngle(K.V(0, 1, 0), yaw);
  const toStage = p => p.applyQuaternion(forward).add(origin);
  const toLocal = forward.clone().invert();
  const along = K.V(1, 0, 0);
  const handScale = scale * figure.dims.handScale, tilt = 16;
  const shape = fitCylinderGrasp({ figure, scale: handScale, tilt, radius }).shape;
  const loose = createHandPose({
    thumb: [0, 44, 0, 0], index: [18, 22, 10, -3], middle: [20, 25, 15],
    ring: [22, 26, 15, 2], little: [13, 22, 14, 4], arch: 8, contact: shape.contact,
  });
  const wrists = [1, -1].map(side => new T.Quaternion().setFromAxisAngle(K.V(0, 1, 0), side * tilt * DEG));
  const tailSpread = 0.31 + 0.6 * clamp(figure.build - 1, 0, 0.16);
  for (let i = 0; i < 2; i++) {
    const side = i ? 1 : -1;
    const foot = rest.feet[i];
    foot.pos = toStage(K.V(side * 0.194, 0, side * 0.105).multiplyScalar(scale)).toArray();
    foot.yaw = yaw + side * 0.21;
  }

  function sample(time) {
    if (!Number.isFinite(time)) throw new RangeError('Expected finite time');
    const t = (time - depart) * 7 / (arrive - depart);
    const { grip, open, feed, load, tension } = stroke(t);
    const work = glide(0.11, 1.03, t) - glide(5.97, 6.89, t);
    const reach = glide(0.26, 0.95, t) - glide(6.28, 6.97, t);
    const watch = glide(0, 0.63, t) - glide(6.33, 6.91, t);
    const breath = Math.sin(1.86 * time + 0.42);
    const p = clonePose(rest);
    p.hips.dx = (0.045 * work - 0.111 * load + 0.006 * breath) * scale;
    p.hips.dy -= (0.029 + 0.049 * work - 0.034 * load) * scale;
    p.hips.dz = -(0.012 + 0.018 * work + 0.022 * load) * scale;
    p.hips.yaw = 0.08 * work - 0.15 * load;
    p.hips.pitch = 0.055 * work - 0.04 * load;
    p.spine.pitch = 0.051 + 0.20 * work - 0.175 * load + 0.009 * breath;
    p.spine.yaw = 0.08 + 0.11 * work - 0.36 * load;
    p.spine.roll = -0.05 * work + 0.102 * load;
    p.chestLift = 0.0023 * scale * breath;
    p.head.pitch = 0.11 + 0.31 * watch - 0.14 * tension + 0.032 * breath;
    p.head.yaw = 0.49 - 0.43 * watch + 0.23 * open[1] - 0.25 * open[0] + 0.046 * breath;

    // A common work plane keeps both power grips coaxial. Positive slope
    // brings the incoming part higher, reversing as the tail is lifted.
    const axis = K.V(1, 0.10 + 0.16 * (1 - work) - 0.23 * load, 0.14 * work - 0.19 * load).normalize();
    const center = K.V(0, 0.884 + 0.053 * work + 0.131 * load + 0.006 * breath,
      0.316 + 0.126 * work - 0.087 * load).multiplyScalar(scale);
    const contacts = grip.map(d => center.clone().addScaledVector(axis, d * scale));
    const turn = forward.clone().multiply(new T.Quaternion().setFromUnitVectors(along, axis));
    // Raise the returning hand above the line before crossing it. The lead
    // hand stays on the line during both the initial reach and the last release.
    open[0] = Math.max(open[0], 1 - glide(0.95, 1.11, t) + glide(6.145, 6.3, t));
    for (let i = 0; i < 2; i++) {
      open[i] = clamp(open[i]);
      const h = p.hands[i], w = i ? 1 : reach;
      const pitch = 0.105 - 0.29 * load + 0.045 * open[i];
      const wrist = turn.clone().multiply(new T.Quaternion().setFromAxisAngle(along, pitch)).multiply(wrists[i]);
      // Ease the thumb back before lifting the palm past the rope's crown.
      const at = toStage(contacts[i].clone()).add(K.V(0, 0.082 * open[i] ** 1.5, -0.016 * open[i])
        .multiplyScalar(handScale).applyQuaternion(wrist));
      const arc = Math.sin(Math.PI * w);
      h.pos = K.V(...h.pos).lerp(at, w).add(K.V(-0.098 * (1 - w) - 0.035 * arc, 0.105 * arc, 0)
        .multiplyScalar(scale).applyQuaternion(forward)).toArray();
      h.elbowCarry = 1;
      h.swivel = h.elbowSpread = i ? 0.12 : tailSpread;
      h.roll *= 1 - w;
      h.quat = wrist.toArray();
      h.hold = w;
      h.shape = blendHandShape(h.shape, blendHandShape(shape, loose, open[i]), w);
    }
    // Let the tail hang closer to the supporting hand when the other arm
    // returns to the side. The remaining grip keeps the same material mark.
    const free = 0.19 * (1 - reach);
    contacts[0].addScaledVector(axis, free * scale);
    return { pose: p, contacts, axis, open, paid: initialLength + (feed + grip[0] + free) * scale, tension };
  }

  const rope = createMooringLine(K, stage, { radius, scale }), line = rope.mesh;
  line.position.copy(origin);
  line.quaternion.copy(forward);
  const grips = [0, 1].map(i => ({
    node: line, name: i ? 'lead' : 'tail', origin: [], x: [], y: [], z: [],
    radius, length: 0.15 * scale, handPose: 'handle_grip', closed: false,
  }));
  const fairlead = K.V();
  function updateLine(frame) {
    if (lead?.isObject3D) stage.worldToLocal(lead.getWorldPosition(fairlead));
    else if (lead) fairlead.fromArray(lead);
    if (lead) fairlead.sub(origin).applyQuaternion(toLocal);
    else fairlead.set(2.85, 0.53, 0.76);
    rope.update(frame, fairlead);
    for (let i = 0; i < 2; i++) {
      const g = grips[i];
      frame.contacts[i].toArray(g.origin);
      frame.axis.toArray(g.y);
      const cross = K.V().crossVectors(frame.axis, K.V(0, 1, 0)).normalize();
      cross.toArray(g.x);
      cross.cross(frame.axis).toArray(g.z);
      g.closed = frame.open[i] === 0;
    }
  }
  function apply(time) {
    const frame = sample(time);
    updateLine(frame);
    return figure.applyPose(frame.pose);
  }
  updateLine(sample(depart));
  return Object.freeze({ figure, line, grips, depart, arrive, pose: time => sample(time).pose, apply });
}
