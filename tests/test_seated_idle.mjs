import assert from 'node:assert/strict';
import { characters, core } from '../src/index.js';

const T = core.THREE;
const K = core.createAtelier();
const point = new T.Vector3();
const toThigh = new T.Matrix4();

function handGap(figure, i) {
  const mitt = figure.hands[i].mitt;
  const thigh = figure.legs[i].a;
  const vertices = mitt.geometry.attributes.position;
  toThigh.copy(thigh.matrixWorld).invert().multiply(mitt.matrixWorld);
  let gap = Infinity;
  for (let j = 0; j < vertices.count; j++) {
    point.fromBufferAttribute(vertices, j).applyMatrix4(toThigh);
    const radius = .088 * (.94 + .06 * figure.build) * (1.04 - .08 * (point.y + .14) / .28);
    gap = Math.min(gap, Math.hypot(point.x, point.z) - radius);
  }
  return gap;
}

let frames = 0;
for (const [height, build, yaw, seatHeight] of [[1.52, .9, 0, .39], [1.74, 1, .7, .45], [1.96, 1.15, -.95, .53]]) {
  const stage = new T.Group();
  stage.rotation.y = .43;
  stage.position.set(-.7, .13, .5);
  const figure = characters.createFigure(K, stage, { height, build, armPosture: 'relaxed' });
  const base = figure.restPose({ x: .5, y: .12, z: -.2, yaw }, { posture: 'seated', seatHeight });
  const saved = structuredClone(base);
  const at = t => characters.poseSeatedIdle(figure, base, t, { seed: 25, loopPeriod: 36 });
  let travel = 0;
  for (let frame = 0; frame <= 720; frame++) {
    frames++;
    const pose = at(frame / 20);
    figure.applyPose(pose);
    assert.equal(pose.hips.dy, base.hips.dy);
    travel = Math.max(travel, Math.hypot(pose.hips.dx, pose.hips.dz));
    for (let i = 0; i < 2; i++) {
      assert.deepEqual(pose.feet[i].pos, base.feet[i].pos);
      assert(Math.abs(figure.state.feet[i].soleY - .12) < 1e-6);
      assert(figure.state.hands[i].residual < 1e-6);
      const gap = handGap(figure, i);
      // The coat hangs across the lap about 13 mm over the thigh, and the palm lies on it.
      assert(gap >= 0 && gap < .016, 'palm should rest on the clothed thigh');
    }
  }
  assert(travel > .003 && travel < .03);
  assert.deepEqual(base, saved);
  assert.deepEqual(at(0), at(36));
  const sample = at(8.31);
  figure.applyPose(at(30));
  assert.deepEqual(at(8.31), sample);
  const held = { ...base, gripTargets: [{ hand: 1 }] };
  const busy = characters.poseSeatedIdle(figure, held, 2, { lapHands: [false, true] });
  assert.deepEqual(busy.hands.map(h => h.pos), base.hands.map(h => h.pos));
  assert.throws(() => characters.poseSeatedIdle(figure, base, 0, { preset: 'standing_waiting' }));
}
console.log(`pass  Seated idle: ${frames} frames across 3 figures, palm on thigh, loop & seek parity`);
