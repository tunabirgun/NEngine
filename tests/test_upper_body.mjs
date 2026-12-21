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
