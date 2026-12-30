import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from 'nengine';

const K = core.createAtelier();
let checked = 0;
for (const proportions of ['classic', 'natural']) for (const height of [1.57, 1.72, 1.89]) {
  const stage = K.group();
  stage.position.set(0.35, 0.1, -0.1);
  stage.rotation.y = 0.4;
  stage.updateMatrixWorld(true);
  const figure = C.createFigure(K, stage, { height, proportions, hands: 'articulated' });
  for (const [kind, ergo] of Object.entries(C.VEHICLE_ERGO)) {
    const vehicle = L.createVehicle(K, stage, kind);
    const frames = L.anchorsOf(vehicle).grips;
    const board = C.planVehicleBoard(kind, { yaw: 0.25 });
    const exit = C.planVehicleExit(kind, { yaw: 0.25 });
    const check = (hand, name) => {
      const anchor = frames.find(g => g.name === name);
      assert.ok(anchor, kind + '.' + name);
      const label = [kind, name, height, proportions].join(' ');
      const binding = figure.state.hands[hand].grip;
      assert.ok(binding?.contactFrame === anchor && binding.obj === vehicle, label + ' live grip binding');
      assert.ok(binding.anchor === anchor.node && binding.localPoint === anchor.origin && binding.hand === hand);
      assert.ok(figure.state.hands[hand].residual < 0.001, label + ' wrist reach');
      const report = V.auditObjectGrip({ figure, hand, anchor });
      assert.ok(report.ok, label + ' ' + JSON.stringify(report.violations));
      assert.equal(report.profile, name.startsWith('rein') ? 'lateral' : 'wrap');
      if (report.profile === 'wrap') {
        assert.ok(report.gaps.every(g => g >= -0.001 && g <= 0.002), label);
        // A reversed but centered hand can still pass a distance-only check.
        const thumb = K.V(hand ? -1 : 1, 0, 0).transformDirection(figure.arms[hand].rig.root.matrixWorld);
        assert.ok(thumb.dot(L.anchorAxis(anchor, 'y', K.V())) > 0.999, label + ' thumb direction');
        if (kind === 'bicycle' || kind === 'motor_scooter') {
          const rubber = vehicle.getObjectByName(vehicle.name + (hand ? '.gripL' : '.gripR'));
          const inward = K.V(0, -1, 0).transformDirection(rubber.matrixWorld);
          assert.ok(thumb.dot(inward) > 0.999, label + ' follows the swept rubber grip');
          assert.ok(rubber.getWorldPosition(K.V()).distanceTo(L.anchorPoint(anchor, K.V())) < 1e-6);
        }
      }
      checked++;
    };

    for (const { side, anchor, p1, p2 } of ergo.handTracks) {
      const end = Math.min(p2, 1);
      for (const p of [p1, (p1 + end) / 2, end]) {
        board.apply(figure, vehicle, board.duration * p);
        check(side, anchor);
        exit.apply(figure, vehicle, exit.duration * (1 - p));
        check(side, anchor);
      }
    }
    for (const { side, p0, p1 } of ergo.handTracks) {
      board.apply(figure, vehicle, board.duration * (p0 + p1) / 2);
      assert.ok(!figure.state.hands[side].grip, 'no contact during approach');
    }

    if (kind === 'parked_car' || kind === 'delivery_van') {
      const pull = ergo.handTracks.find(t => t.anchor === 'doorPullInL');
      const p = (pull.p2 + pull.p3) / 2;
      const forward = board.apply(figure, vehicle, board.duration * p).pose.hands[1];
      const reverse = exit.apply(figure, vehicle, exit.duration * (1 - p)).pose.hands[1];
      assert.ok(forward.hold > 0 && forward.hold < 0.5, 'left hand opens between door pull and steering wheel');
      assert.ok(!forward.grip && !reverse.grip, 'hand in transit has no binding');
      assert.ok(Math.abs(forward.hold - reverse.hold) < 1e-10);
      assert.ok(forward.quat.every((v, i) => Math.abs(v - reverse.quat[i]) < 1e-10));
      // A custom vehicle can still expose a legacy door marker without a grip frame.
      const catalog = vehicle.userData.nx.anchors;
      vehicle.userData.nx.anchors = { ...catalog, grips: frames.filter(g => g.name !== pull.anchor) };
      const partial = board.apply(figure, vehicle, board.duration * p).pose.hands[1];
      assert.ok(!partial.grip && partial.hold > 0 && partial.hold < forward.hold,
        'only the incoming wheel controls wrist rotation when the pull lacks a fitted grip');
      vehicle.userData.nx.anchors = catalog;
    }

    const example = C.VEHICLE_USE_EXAMPLES.find(e => e.kind === kind);
    const plan = C.planVehicleOperate(kind, { curvature: example.curvature, cruiseSpeed: example.cruiseSpeed });
    const sample = u => {
      plan.apply(figure, vehicle, plan.duration * u);
      if (kind === 'horse_carriage') C.seatCoachman(figure, vehicle);
      const names = kind === 'horse_carriage' ? ['reinR', 'reinL'] : ergo.operateHandAnchors;
      names.forEach((name, hand) => check(hand, name));
      return figure.arms.map(a => a.rig.root.matrixWorld.toArray());
    };
    const mid = sample(0.5);
    const shape = figure.pose.hands[0].shape;
    for (const u of [1, 0.17, 0.72, 0]) sample(u);
    assert.deepEqual(sample(0.5), mid);
    assert.equal(figure.pose.hands[0].shape, shape, kind + ' reuses its fitted hand');

    if (kind === 'motor_scooter') {
      const lost = C.clonePose(figure.pose);
      lost.hands[0].shape = 'handle_grip';
      figure.applyPose(lost);
      assert.ok(V.auditObjectGrip({ figure, hand: 0, anchor: frames.find(g => g.name === 'handleR') })
        .violations.some(v => v.code === 'GRIP_CONTACT'));
    }
  }
}
console.log('PASS', checked, 'live vehicle grips, mirrored hands, shuffled seeks and misplaced digits');
