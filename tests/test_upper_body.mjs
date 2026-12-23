import assert from 'node:assert/strict';
import { characters as C, core } from '../src/index.js';

const K = core.createAtelier();
const stage = new core.THREE.Group();
stage.rotation.y = -.83;
stage.position.set(2, .4, -1);
const classic = C.createFigure(K, stage);
const fixed = classic.arms[0].start.position.clone();
const high = classic.restPose({ x: 0, z: 0 });
high.hands[0].pos = [-.23, 1.6, .5];
high.shoulderBreath = .006;
classic.applyPose(high);
assert.deepEqual(classic.arms[0].start.position, fixed);
assert.equal(classic.arms[0].l1, C.RIG.upperArm);

for (const [height, build, yaw] of [[1.52, .9, -.3], [1.768, 1, 0], [1.96, 1.1, 2.56]]) {
  for (const armPosture of ['standard', 'relaxed']) {
    const f = C.createFigure(K, stage, { height, build, armPosture, upperBody: 'articulated' });
    const s = f.scale;
    const root = { x: -.38, y: .24, z: .21, yaw };
    const neutral = f.restPose(root);
    const breath = C.clonePose(neutral);
    breath.shoulderBreath = .004 * s;
    const partial = C.blendPose(neutral, C.clonePose(breath), .5);
    f.applyPose(neutral);
    const restY = f.state.hands[0].shoulder.y;
    f.applyPose(partial);
    assert(Math.abs(f.state.hands[0].shoulder.y - restY - .002 * s) < 1e-9);
    for (const hand of [0, 1]) {
      const arm = f.arms[hand];
      const state = f.state.hands[hand];
      assert(arm.l1 > arm.l2);
      assert(Math.abs(arm.l1 + arm.l2 - C.RIG.upperArm - C.RIG.forearm) < 1e-9);
      f.applyPose(neutral);
      const rest = arm.start.position.clone();
      const passive = f.state.hands[1 - hand].shoulder.clone();
      const previous = state.elbow.clone();
      const target = C.clonePose(neutral);
      target.hands[hand].pos = C.rootPoint(root, arm.side * .26 * s, 1.63 * s, .54 * s);
      // Out and back, including a turn through the horizontal reach.
      for (let i = 0; i <= 360; i++) {
        const w = .5 - .5 * Math.cos(i * Math.PI / 180);
        f.applyPose(C.blendPose(neutral, target, w));
        assert(state.residual < .001);
        assert(state.elbow.distanceTo(previous) < .025 * s);
        assert(f.state.hands[1 - hand].shoulder.distanceTo(passive) < 1e-9);
        previous.copy(state.elbow);
        if (i === 180) {
          assert(arm.start.position.z - rest.z > .025);
          assert(arm.start.position.y - rest.y > .025);
        }
      }
      assert(arm.start.position.distanceTo(rest) < 1e-9);
      const seat = f.restPose(root, { posture: 'seated', seatHeight: .45 * s });
      for (const h of [.72, .75, .78]) {
        const supportY = root.y + h * s;
        const pose = C.posePonderChin(f, seat, { hand, supportY, t: 1 });
        f.applyPose(pose);
        assert(Math.abs(state.elbow.y - supportY - .028 * s) < .001);
        const contact = state.elbow.clone();
        f.applyPose(target);
        f.applyPose(C.posePonderChin(f, seat, { hand, supportY, t: 1 }));
        assert(state.elbow.distanceTo(contact) < 1e-9);
      }
    }
  }
}
console.log('pass  Shoulder movement, elbow support, reach continuity and seek parity');

// A blend in which only one pose spells out its spine segments keeps the bend of both and starts without a step.
{
  const V = core.THREE.Vector3;
  const f = C.createFigure(K, stage, { height: 1.7, upperBody: 'articulated' });
  const plain = f.restPose({ x: 0, z: 0 });
  plain.spine = { pitch: .5, yaw: -.4, roll: .1 };
  const spelt = C.clonePose(plain);
  spelt.spine = { pitch: .3, yaw: .3, roll: 0 };
  spelt.spineDistribution = { lumbar: { pitch: .3, yaw: .05, roll: 0 }, thoracic: { pitch: .1, yaw: .4, roll: -.05 }, cervical: { pitch: -.1, yaw: 0, roll: 0 } };
  const headOf = (pose) => { f.applyPose(pose); f.root.updateMatrixWorld(true); return f.head.getWorldPosition(new V()); };
  // The former blend, which dropped the segments when one pose had none.
  const former = (a, b, w) => ({ ...C.blendPose(a, b, w), spineDistribution: null });
  const step = (blend, a, b) => {
    let most = 0;
    let last = headOf(a).clone();
    for (let i = 1; i <= 200; i++) { const p = headOf(blend(a, b, i / 200)); most = Math.max(most, p.distanceTo(last)); last.copy(p); }
    return most;
  };
  let count = 0;
  let worst = 0;
  for (const [a, b] of [[plain, spelt], [spelt, plain]]) {
    const good = step(C.blendPose, a, b);
    const bad = step((p, q, w) => (w >= 1 ? q : former(p, q, w)), a, b);
    assert(good < .004, `head steps ${(1000 * good).toFixed(1)} mm`);
    assert(bad > .02, 'the control has to jump');
    worst = Math.max(worst, good);
    const buffer = C.clonePoseFull(a);
    for (const w of [.1, .5, .9]) {
      const one = C.blendPose(a, b, w);
      C.blendPoseInto(buffer, a, b, w);
      for (const bone of ['lumbar', 'thoracic', 'cervical']) for (const axis of ['pitch', 'yaw', 'roll']) {
        assert(Math.abs(one.spineDistribution[bone][axis] - buffer.spineDistribution[bone][axis]) < 1e-12);
        count++;
      }
    }
    assert.equal(C.blendPose(plain, plain, .5).spineDistribution, null);
  }
  console.log(`pass  Blends with one spelt-out spine: ${count} angles, 400 steps, largest ${(1000 * worst).toFixed(1)} mm`);
}
