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

// With both hands free the knees stay nearly straight, and shoes and hands stay where they are asked to be.
{
  const V = core.THREE.Vector3;
  const kneeOf = (figure, leg) => {
    figure.root.updateMatrixWorld(true);
    const knee = leg.mid.clone().applyMatrix4(figure.body.matrixWorld);
    return 180 - leg.start.getWorldPosition(new V()).sub(knee).angleTo(leg.end.getWorldPosition(new V()).sub(knee)) * 180 / Math.PI;
  };
  let count = 0;
  let most = 0;
  let sum = 0;
  for (const height of [1.52, 1.72, 1.94]) {
    const figure = characters.createFigure(K, new core.THREE.Group(), { name: `free${height}`, height, armPosture: 'relaxed' });
    const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: .4 });
    for (let t = 0; t < 60; t += .25) {
      const pose = characters.poseStandingIdle(figure, base, t);
      figure.applyPose(pose);
      for (let i = 0; i < 2; i++) {
        const bend = kneeOf(figure, figure.legs[i]);
        most = Math.max(most, bend);
        sum += bend;
        count++;
        assert(bend > 4, `knee locked at ${bend.toFixed(1)} deg`);
        assert(figure.state.feet[i].residual < .001 && figure.state.hands[i].residual < .001);
      }
    }
    // Control: the pelvis 14 mm lower, as before.
    const low = characters.poseStandingIdle(figure, base, 9);
    low.hips.dy -= .014 * figure.scale;
    figure.applyPose(low);
    assert(figure.legs.every((leg) => kneeOf(figure, leg) > 21), 'the control has to bend the knees past the limit');
  }
  assert(most < 21 && sum / count < 18, `knees bend to ${most.toFixed(0)} deg, ${(sum / count).toFixed(0)} on average`);
  console.log(`pass  Standing with free hands: ${count} knees, ${(sum / count).toFixed(0)} deg on average, ${most.toFixed(0)} at most`);
}
