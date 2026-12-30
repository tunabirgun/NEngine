import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from 'nengine';

const K = core.createAtelier(), stage = K.group(), mount = K.group(stage), node = K.group(mount);
stage.position.set(0.37, 0.7, 0.11);
stage.rotation.y = 0.42;
stage.scale.setScalar(1.6);
mount.position.set(-0.21, 1.13, 0.34);
mount.scale.setScalar(1.25);
const props = { at: [0.005, 0, 0], y: [0, 1, 0], z: [0, 0, 1], role: 'operate',
  handPose: 'handle_grip', hands: 1, radius: 0.018, length: 0.11 };
const tag = extra => L.tagAnchors(node, { grips: { ...props, ...extra } }).grips.at(-1);
const bar = tag({ graspType: 3 });
const cylinder = tag({ gripShape: 'cylinder', radius: 0.015 });
const short = tag({ length: 0.058, radius: 0.011 });
const pen = tag({ handPose: 'tripod', radius: 0.004, length: 0.036 });
const knob = Object.freeze({ ...short, kind: 'knob', radius: 0.020 });
const close = (x, y) => assert.ok(Math.abs(x - y) < 1e-10, x + ' differs from ' + y);
const buffer = C.createGraspBuffer();
for (const proportions of ['classic', 'natural']) {
  const figure = C.createFigure(K, stage, { height: C.RIG.height, hands: 'articulated', proportions });
  const base = figure.restPose({ x: 0, z: 0 });
  const handScale = figure.scale * figure.dims.handScale;
  for (const anchor of [bar, cylinder, short, pen, knob]) {
    for (const hand of [0, 1]) {
      mount.position.x = hand ? 0.21 : -0.21;
      for (const size of [1, 1.3, 0.8, 1]) {
        node.scale.setScalar(size / mount.scale.x);
        const pose = C.poseReachAndGrasp(figure, base, { hand, target: anchor, u: 1 });
        figure.applyPose(pose);
        const result = V.auditObjectGrip({ figure, hand, anchor });
        assert.ok(result.ok, proportions + ' ' + size + ' ' + JSON.stringify(result.violations));
        if (anchor === knob) {
          assert.equal(result.profile, size === 1.3 ? 'sphere' : 'pinch');
          if (result.profile === 'sphere') {
            const points = figure.arms[hand].rig.frame.points, save = points.slice(3, 6);
            points.set(points.slice(15, 18), 3);
            assert.ok(V.auditObjectGrip({ figure, hand, anchor }).violations.some(v => v.code === 'GRIP_OPPOSITION'));
            points.set(save, 3);
          }
        }
        if (anchor === cylinder) assert.equal(result.profile, size === 0.8 ? 'small_diameter' : 'medium_wrap');
        if (anchor === short && size === 0.8) assert.ok(result.gaps[4] > 0.002, 'little finger is free');
        if (anchor !== bar) continue;
        const fit = C.fitGrasp(anchor, { figure });
        close(fit.object.radius * handScale, size * anchor.radius);
        close(fit.object.half * handScale, size * anchor.length / 2);
        node.rotation.z += 0.02;
        stage.scale.setScalar(1.2 + size);
        C.fitGraspInto(buffer, anchor, { figure });
        assert.deepEqual(Array.from(buffer.shape.joints), fit.shape.joints);
        assert.equal(C.fitGrasp(anchor, { figure }), fit, 'rigid motion and a common stage scale retain the fit');
        if (size === 1.3) {
          node.scale.multiplyScalar(0.8);
          assert.ok(!V.auditObjectGrip({ figure, hand, anchor }).ok, 'a stale pose failed to follow the bar');
        }
      }
    }
  }
  const tilted = C.fitGrasp(short, { figure, tilt: 10, digits: [1, 2], half: 0.04 });
  close(tilted.object.axis[2], Math.sin(10 * core.DEG));
  close(tilted.object.half * handScale, 0.04);
  const writing = C.fitGrasp(pen, { figure, tip: 0.02, half: 0.075 });
  close(writing.object.half * handScale, 0.075);
  const options = { figure, wristPitch: 0.1, wristYaw: -0.1 };
  const first = C.fitGrasp(bar, options);
  options.wristYaw = 0.2;
  C.fitGraspInto(buffer, bar, options);
  close(first.shape.wristYaw, -0.1);
  close(buffer.shape.wristYaw, 0.2);
  node.scale.set(1, 1.1, 1);
  assert.throws(() => C.fitGrasp(bar, { figure }), /uniform positive scale/);
}
console.log('PASS scaled grips on nested stages, typed fits, moving props, natural hands and stale-contact controls');
