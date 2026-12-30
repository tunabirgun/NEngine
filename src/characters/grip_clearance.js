/** Plan a smooth approach in the object's frame, starting at the loaded hand
 * and working backwards. This keeps a finger on the same side of a narrow bar
 * as the aperture opens. The track is immutable and can be read in either order.
 */
import { Quaternion, Vector3 } from '../core/three.js';
import { glide } from '../core/math.js';
import { createHandFrame, solveHandFrame } from './hand_model.js';
import { fitGrasp, graspDistance } from './hand_grasp.js';

const STEPS = 48;
const vec = () => new Vector3();
const epsilon = 0.00001;

function project(row, object, u, normal, margin) {
  const { points, delta } = row;
  const air = margin * (1 - glide(0.65, 0.97, u));
  for (let step = 0; step < 10; step++) {
    let depth = 0.00001, x = 0, y = 0, z = 0;
    for (let i = 0; i < points.length; i += 4) {
      const a = points[i] + delta.x, b = points[i + 1] + delta.y, c = points[i + 2] + delta.z;
      const d = points[i + 3] + air - graspDistance(object, a, b, c);
      if (d > depth) { depth = d; x = a; y = b; z = c; }
    }
    if (depth <= 0.00001) break;
    const base = graspDistance(object, x, y, z);
    normal.set(graspDistance(object, x + epsilon, y, z) - base, graspDistance(object, x, y + epsilon, z) - base,
      graspDistance(object, x, y, z + epsilon) - base).normalize();
    delta.addScaledVector(normal, depth);
  }
}

export function planGripClearance(figure, hand, anchor, reference, position, sample) {
  const { object, shape, profile } = fitGrasp(anchor, { figure });
  const rig = figure.arms[hand].rig, scale = figure.scale * figure.dims.handScale;
  const inverse = reference.clone().invert(), pivot = vec().fromArray(position);
  const fk = createHandFrame(rig.form), ball = vec(), normal = vec(), mirror = hand ? -1 : 1;
  const rows = [];
  const margin = profile?.id <= 4 ? 0.002 : 0.003;
  for (let i = 0; i <= STEPS; i++) {
    const u = i / STEPS;
    const h = sample(u);
    const origin = vec().fromArray(h.pos).sub(pivot).applyQuaternion(inverse).multiplyScalar(1 / scale);
    const q = new Quaternion().fromArray(h.quat || [0, 0, 0, 1]).premultiply(inverse);
    const points = [];
    if (u > 0.32 && u < 1) {
      const c = h.shape.contact;
      solveHandFrame(h.shape.joints, fk);
      for (let d = 0; d < 5; d++) {
        for (let j = (16 * d + fk.form.from[d]) * 4; j < 64 * (d + 1); j += 4) {
          const b = fk.balls;
          ball.set((b[j] - c[0]) * mirror, b[j + 1] - c[1], b[j + 2] - c[2]).applyQuaternion(q).add(origin);
          points.push(ball.x * mirror + shape.contact[0], ball.y + shape.contact[1], ball.z + shape.contact[2], b[j + 3]);
        }
      }
    }
    rows.push({ points, delta: vec(), turn: q });
  }
  // Approach from the open palm side. Without this initial bend a straight
  // line can reach the back of a sphere before the fingertips have spread.
  // Lead with the thumb edge around a disk so the little finger does not
  // have to cross its broad face on the way to the rim.
  const outward = new Vector3(profile?.geometry === 'disk' ? 1.5 * mirror : 0, 1, 0).applyQuaternion(rows[STEPS].turn);
  outward.x *= mirror;
  for (let i = STEPS - 1; i >= 1; i--) {
    const row = rows[i];
    const u = i / STEPS;
    row.delta.copy(outward).multiplyScalar(0.085 * glide(0.14, 0.5, u) * (1 - glide(0.50, 0.93, u)));
    project(row, object, i / STEPS, normal, margin);
  }
  // Relax adjacent samples together. Re-project each pass to preserve the
  // necessary clearance, leaving zero corrections at idle and at contact.
  for (let pass = 0; pass < 52; pass++) {
    for (let j = 1; j < STEPS; j++) {
      const i = pass % 2 ? j : STEPS - j, row = rows[i];
      row.delta.add(rows[i - 1].delta).add(rows[i + 1].delta).multiplyScalar(0.332);
      project(row, object, i / STEPS, normal, margin);
    }
  }
  const path = rows.map((row, i) => {
    const delta = vec();
    for (let j = -2; j <= 2; j++) delta.addScaledVector(rows[Math.max(0, Math.min(STEPS, i + j))].delta, [1, 4, 6, 4, 1][j + 2] / 16);
    delta.x *= mirror;
    return delta.multiplyScalar(scale * glide(0, 0.24, i / STEPS) * (1 - glide(0.94, 1, i / STEPS)));
  });
  return function correct(h, orientation, u) {
    const t = u * STEPS, i = Math.min(STEPS - 1, Math.floor(t));
    const off = vec().lerpVectors(path[i], path[i + 1], t - i).applyQuaternion(orientation);
    h.pos[0] += off.x; h.pos[1] += off.y; h.pos[2] += off.z;
  };
}
