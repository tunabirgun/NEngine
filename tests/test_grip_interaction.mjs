import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from 'nengine';

const K = core.createAtelier(), stage = K.group();
const figure = C.createFigure(K, stage, {
  height: 1.72, hands: 'articulated', upperBody: 'articulated', garments: 'panels',
});
const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
const idle = t => C.poseIdle(figure, base, 'standing_waiting', t);
const snapshot = JSON.stringify(base);
assert.equal(C.GRASP_TYPES.length, 33);

for (const hand of [0, 1]) {
  const side = hand ? 1 : -1;
  const prop = K.group();
  stage.add(prop);
  function move(t) {
    prop.position.set(side * 0.21, 1.10 + 0.02 * Math.sin(1.6 * t), 0.33);
    prop.rotation.y = 0.08 * Math.sin(1.8 * t);
  }

  for (const type of C.GRASP_TYPES) {
    move(0);
    const label = `${type.name} hand ${hand}`;
    L.tagAnchors(prop, { grips: {
      hands: 1, role: 'operate', handPose: 'handle_grip', y: [0, 1, 0], z: [side, 0, 0],
      radius: type.aperture / 2, length: type.length, graspType: type.id,
    } });
    const anchor = L.anchorsOf(prop).grips.at(-1);
    figure.applyPose(base);
    const plan = C.planGripInteraction(figure, idle, { hand, anchor });
    const { contactAt, releaseAt, withdrawAt, duration } = plan;
    assert.equal(figure.pose, base, 'setup must restore the figure');
    assert.ok(contactAt < releaseAt && releaseAt < withdrawAt && withdrawAt < duration && duration < 4, label);
    for (const t of [0, duration]) assert.deepEqual(plan.pose(t), C.clonePose(idle(t)), label);
    assert.deepEqual(plan.pose(duration, base), C.clonePose(base));
    const frame = t => {
      move(t);
      return plan.apply(t);
    };
    const sample = t => {
      const p = frame(t), h = p.hands[hand];
      assert.deepEqual(p.feet, C.clonePose(idle(t)).feet);
      assert.ok(Number.isFinite(p.head.pitch) && Number.isFinite(p.spine.yaw));
      if (t >= contactAt && t <= releaseAt) {
        assert.equal(h.grip.contactFrame, anchor);
        assert.ok(figure.state.hands[hand].grasp.distanceTo(L.anchorPoint(anchor, K.V())) < 0.0015, label);
        const audit = V.auditObjectGrip({ figure, hand, anchor });
        assert.ok(audit.ok, label + JSON.stringify(audit.violations));
      } else {
        assert.ok(!h.grip && !p.gripTargets?.some(g => g.hand === hand), label);
      }
      return [figure.arms[hand].end.matrixWorld.toArray(), Array.from(figure.arms[hand].rig.frame.points)];
    };
    const times = [0, 0.4 * contactAt, contactAt, (contactAt + releaseAt) / 2,
      releaseAt, withdrawAt, (withdrawAt + duration) / 2, duration];
    const reference = times.map(sample);
    for (const i of [5, 2, 1, 6, 4, 0, 3, 7]) assert.deepEqual(sample(times[i]), reference[i], label);
    const envelope = V.auditMotionEnvelope(figure, i => {
      const t = i / 60, p = frame(t);
      // An open hand need not touch the object, but individual phalanges
      // must not enter it on the way to the grip or back out to idle.
      const { gaps } = V.auditObjectGrip({ figure, anchor, hand });
      assert.ok(Math.min(...gaps) >= -0.001, label + ' clips during ' + plan.phase(t) + ' at ' + i);
      return p;
    }, -2, Math.ceil(duration * 60) + 2, { fps: 60 });
    assert.ok(envelope.ok, label + JSON.stringify(envelope.violations));
    const flips = V.auditHandFlips(figure, i => frame(i / 60), -2, Math.ceil(duration * 60) + 2, { fps: 60 });
    assert.ok(flips.ok, label + JSON.stringify(flips.violations));

    if ([3, 9, 20].includes(type.id)) {
      const aperture = t => C.gripAperture(frame(t).hands[hand].shape);
      const closed = aperture(contactAt);
      assert.ok(aperture(0.66 * contactAt) > closed + 0.01, label + ' should open before grasping');
      assert.ok(aperture(withdrawAt) > closed + 0.001, label + ' should open before withdrawal');
      assert.equal(plan.phase(releaseAt + 0.01), 'release');
      frame(contactAt);
      prop.position.x += 0.03;
      assert.equal(V.auditObjectGrip({ figure, hand, anchor }).ok, false, 'displaced prop passed contact check');
    }
  }
}
assert.equal(JSON.stringify(base), snapshot);
assert.throws(() => C.planGripInteraction(figure, base, { anchor: {} }), /dimensioned/);
console.log('PASS all 33 grip transitions on both hands, moving anchors, live idle, motion envelope and shuffled seeks');
