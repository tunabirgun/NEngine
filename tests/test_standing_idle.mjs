import assert from 'node:assert/strict';
import { characters, core } from '../src/index.js';

const K = core.createAtelier();
for (const [height, yaw, seed] of [[1.55, .3, 12], [1.72, -1.5, 0], [1.94, 2.82, 'guest']]) {
  const figure = characters.createFigure(K, new core.THREE.Group(), { height, armPosture: 'relaxed' });
  const base = figure.restPose({ x: .42, y: .15, z: -.3, yaw });
  base.hands[0].grip = { id: 'carried' };
  const original = structuredClone(base);
  const at = t => characters.poseStandingIdle(figure, base, t, { seed, loopPeriod: 40 });
  let left = 0;
  let right = 0;
  let previous = at(0);
  for (let i = 0; i <= 1200; i++) {
    const pose = at(i / 30);
    figure.applyPose(pose);
    const dx = pose.hips.dx / figure.scale;
    if (dx > .02) left++;
    if (dx < -.02) right++;
    assert(Math.abs(dx) < .06);
    assert(Math.abs(pose.hips.dx - previous.hips.dx) < .005 * figure.scale);
    assert.deepEqual(pose.hands[0].pos, base.hands[0].pos);
    assert.deepEqual(pose.hands[0].grip, base.hands[0].grip);
    for (let j = 0; j < 2; j++) {
      assert.deepEqual(pose.feet[j].pos, base.feet[j].pos);
      assert(Math.abs(figure.state.feet[j].soleY - .15) < 1e-6);
      assert(figure.state.hands[j].residual < .001);
    }
    previous = pose;
  }
  assert(left > 90 && right > 90);
  assert.deepEqual(at(40), at(0));
  assert.deepEqual(at(-1), at(39));
  const saved = at(9);
  figure.applyPose(at(18));
  assert.deepEqual(at(9), saved);
  for (const foot of [0, 1]) {
    const departure = { at: 12, foot };
    const prepare = t => characters.poseStandingIdle(figure, base, t, { seed, departure });
    assert(prepare(11.62).hips.dx * (foot ? -1 : 1) > .02 * figure.scale);
    assert.deepEqual(prepare(11.83).hands[0].grip, base.hands[0].grip);
    assert.deepEqual(prepare(12), characters.clonePose(base));
    assert(Math.abs(prepare(11.999).hips.dx) < 1e-6);
  }
  assert.deepEqual(base, original);
  assert.throws(() => characters.poseStandingIdle(figure, base, 3, { dwell: 0 }), RangeError);
}
