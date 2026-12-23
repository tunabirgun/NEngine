/**
 * NEngine Scissors Grasp
 *
 * Thumb and ring finger through the rings of a pair of scissors, forefinger and middle finger along the shank. The
 * thumb alone opens and shuts them.
 */

import * as T from '../core/three.js';
import { DEG } from '../core/math.js';
import { leastSquares } from './disc_grasp.js';
import { HAND_FORM, clampHandJoints, createHandFrame, createHandJoints, handShapeFromJoints, solveHandFrame } from './hand_model.js';

/**
 * `scissors` from `library.createHairScissors()`. `angles`: the smallest and the widest angle between the blades that
 * will be used, in radians. `lead`: where the blades point in the hand, 0 along the fingers to 90 towards the thumb
 * side, in degrees.
 *
 * Returns `{ shut, wide, place, turn, miss }`: hand shapes for both angles, place and turn of the half with the
 * finger ring in the hand (right hand, metres of a person of 1.768 m), and how far the middles of the rings are from
 * the bones that go through them, in stage metres. The contact of both shapes is the middle of the finger ring.
 */
export function fitScissorsGrasp(scissors, { figure = null, angles = [0.05, 0.45], lead = 50 } = {}) {
  const info = scissors?.userData?.info;
  if (info?.kind !== 'hair_scissors') throw new RangeError('fitScissorsGrasp: expected scissors from createHairScissors');
  const scale = figure?.scale ?? 1;
  const form = figure?.arms?.[0]?.rig?.form ?? HAND_FORM;
  const frame = createHandFrame(form);
  const q = createHandJoints();
  const rest = [18, 30, 8, 18, 22, -2, 34, 20, 34, 0, 44, 26, 46, 0, 52, 30, 50, 0, 50, 30, 10];
  const finger = 3;
  const V = () => new T.Vector3();
  const [e, m, c, axis, p, d] = [new T.Euler(), new T.Quaternion(), V(), V(), V(), V()];
  const halfTurn = new T.Quaternion();
  const Y = new T.Vector3(0, 1, 0);
  const MM = 1000;
  // Joints of the thumb and of the finger in the ring, then place and turn of the scissors.
  const start = [...[0, 1, 2, 3].map((i) => rest[i] * DEG), ...[0, 1, 2, 3].map((k) => rest[finger * 4 + k] * DEG), 0.01, -0.035, 0.085, 0, (90 - lead) * DEG, -0.4];
  let angle = angles[0];
  let known = null;
  const read = { miss: [0, 0], centre: [0, 0, 0] };
  /** Distance of a point to a digit's bone, and how far along its last two parts it is. */
  const toBone = (digit, at) => {
    let best = { gap: Infinity };
    for (const seg of [1, 2]) {
      const o = digit * 12 + 3 * seg;
      p.set(frame.points[o], frame.points[o + 1], frame.points[o + 2]);
      d.set(frame.points[o + 3], frame.points[o + 4], frame.points[o + 5]).sub(p);
      const l = d.length();
      d.divideScalar(l);
      const u = c.copy(at).sub(p).dot(d);
      const off = c.addScaledVector(d, -u);
      const past = Math.max(0, -u, u - l);
      const gap = Math.hypot(off.length(), past);
      if (gap < best.gap) best = { gap, off: off.toArray(), past, along: seg - 1 + u / l, dir: d.toArray() };
    }
    return best;
  };
  function residuals(v) {
    for (let i = 0; i < 21; i++) q[i] = rest[i] * DEG;
    for (let i = 0; i < 4; i++) { q[i] = v[i]; q[finger * 4 + i] = (known ?? v)[4 + i]; }
    const asked = Float64Array.from(q);
    clampHandJoints(q);
    const out = [];
    for (let i = 0; i < 20; i++) out.push(20 * (asked[i] - q[i]));
    for (let i = 0; i < 8; i++) out.push((i === 2 ? 4 : 0.7) * (v[i] - start[i])); // the root of the thumb moves, not its middle joint
    solveHandFrame(q, frame);
    const s = known ?? v;
    m.setFromEuler(e.set(s[11], s[12], s[13], 'YXZ'));
    out.push(1.5 * (s[11] - start[11]), 2.5 * (s[12] - start[12]), 1.0 * (s[13] - start[13]));
    // The half with the finger ring carries the frame; the other one turns against it.
    for (const [k, digit] of [[0, finger], [1, 0]]) {
      axis.fromArray(info.rings[k]).divideScalar(scale);
      if (k) axis.applyQuaternion(halfTurn.setFromAxisAngle(Y, info.half(1, angle) - info.half(0, angle)));
      axis.applyQuaternion(m).add(d.set(s[8], s[9], s[10]));
      const at = axis.clone();
      const b = toBone(digit, at);
      read.miss[k] = b.gap;
      if (!k) read.centre = at.toArray();
      const w = known && !k ? 0 : 1;
      out.push(...b.off.map((x) => w * MM * x), w * MM * b.past, w * 1.2 * (b.along - (k ? 1.35 : 1.25)));
      // The digit goes through the ring, not along it.
      const through = Math.abs(p.set(...b.dir).dot(d.copy(Y).applyQuaternion(m)));
      out.push(w * 3 * Math.max(0, 0.75 - through));
    }
    return out;
  }
  const v = [...start];
  leastSquares(residuals, v, 120);
  residuals(v);
  const place = v.slice(8, 11);
  const turn = new T.Quaternion().setFromEuler(new T.Euler(v[11], v[12], v[13], 'YXZ'));
  const contact = [...read.centre];
  const miss = [read.miss[0], read.miss[1]];
  const shut = handShapeFromJoints(q, contact);
  known = [...v];
  const w = [...v];
  const middle = [];
  for (const f of [0.5, 1]) {
    angle = angles[0] + f * (angles[1] - angles[0]);
    leastSquares(residuals, w, 80);
    residuals(w);
    miss.push(read.miss[1]);
    middle.push(handShapeFromJoints(q, contact));
  }
  return Object.freeze({ shut, half: middle[0], wide: middle[1], angles: Object.freeze([...angles]), place: Object.freeze(place), turn, contact: Object.freeze(contact), miss: Object.freeze(miss.map((x) => x * scale)), lead });
}
