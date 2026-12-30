import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from 'nengine';
import { createScene } from 'nengine/grasp-gallery';

const K = core.createAtelier(), stage = K.group(), node = K.group(stage);
stage.rotation.y = 0.38;
stage.position.set(0.32, 0.1, -0.26);
node.rotation.z = 0.30;
const frame = { origin: [0.01, 0.02, 0], x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1],
  node, role: 'operate', handPose: 'handle_grip', hands: 1, radius: 0.016, length: 0.11 };

assert.equal(C.GRASP_TYPES.length, 33);
const poses = new Set();
for (const type of C.GRASP_TYPES) {
  assert.equal(C.graspType(type.name), type);
  const fit = C.fitGraspType(type.id);
  assert.ok(Object.isFrozen(fit) && Object.isFrozen(fit.shape.joints));
  assert.ok(V.auditHandRange(fit.shape.joints).ok);
  poses.add(fit.shape.joints.map(x => Math.round(100 * x)).join(','));
}
assert.equal(poses.size, 33, 'each type has a distinct joint solution');
assert.throws(() => C.fitGraspType(34), RangeError);
assert.throws(() => C.fitGraspType(2, { radius: -1 }), RangeError);
assert.throws(() => C.selectGrasp({ diameter: NaN }), RangeError);
for (const [geometry, task, diameter, length, id] of [
  ['cylinder', 'power', 0.023, 0.10, 2], ['cylinder', 'power', 0.037, 0.10, 3],
  ['cylinder', 'power', 0.062, 0.10, 1], ['sphere', 'precision', 0.03, 0.03, 14],
  ['sphere', 'precision', 0.043, 0.043, 27], ['sphere', 'precision', 0.061, 0.061, 13],
  ['sphere', 'power', 0.061, 0.061, 11], ['disk', 'precision', 0.06, 0.012, 12],
  ['disk', 'power', 0.06, 0.012, 10], ['prism', 'precision', 0.012, 0.042, 8],
  ['prism', 'precision', 0.012, 0.063, 7], ['prism', 'precision', 0.012, 0.086, 6],
  ['sheet', 'precision', 0.006, 0.12, 22], ['bar', 'hook', 0.012, 0.11, 15],
  ['sphere', undefined, 0.026, 0.026, 14], ['disk', undefined, 0.024, 0.002, 24],
  ['bar', undefined, 0.018, 0.03, 31], ['cylinder', 'precision', 0.009, 0.11, 29],
]) {
  assert.equal(C.selectGrasp({ geometry, task, diameter, length }).id, id);
  const a = { ...frame, gripShape: geometry, task, radius: diameter / 2, length };
  const fit = C.fitGrasp(a);
  assert.equal(fit.profile.id, id);
  if (['bar', 'cylinder', 'disk'].includes(geometry)) assert.equal(fit.object.kind, 'cylinder');
  for (const d of fit.profile.active) assert.ok(Math.abs(fit.gaps[d]) < 0.002, geometry + ' ' + d);
}

let hands = 0;
for (const [height, k] of [[1.55, 0.91], [1.72, 1], [1.89, 1.09]]) {
  const figure = C.createFigure(K, stage, { name: 'Grips', height, hands: 'articulated' });
  const base = figure.restPose({ x: 0, z: 0, yaw: 0 });
  for (const type of C.GRASP_TYPES) {
    const spec = { ...frame, radius: k * type.aperture / 2, length: type.length * k, graspType: type.id };
    const anchor = L.tagAnchors(node, { grips: spec }).grips.at(-1);
    const fit = C.fitGrasp(anchor, { figure });
    assert.equal(fit.profile, type);
    assert.ok(V.auditHandSelfOverlap(fit.shape).ok, type.name);
    const buf = C.fitGraspInto(C.createGraspBuffer(), anchor, { figure });
    assert.deepEqual(Array.from(buf.shape.joints), fit.shape.joints);
    for (const hand of [0, 1]) {
      node.position.set(hand ? 0.22 : -0.22, 1.12 * figure.scale, 0.34);
      node.updateWorldMatrix(true, false);
      const pose = C.clonePose(base);
      C.placeGrasp(pose.hands[hand], fit, anchor, figure, { hand });
      figure.applyPose(pose);
      const audit = () => V.auditObjectGrip({ figure, anchor, hand });
      const report = audit();
      assert.ok(report.ok && report.checked.digits === 5, type.name + ' ' + JSON.stringify(report.violations));
      hands++;
      if (type.id === 3 || type.id === 24 || type.id === 15) {
        const faults = [{ name: 'grip moves away from wrist', code: 'GRIP_CONTACT', plant() {
          const y = node.position.y;
          node.position.y += 0.17;
          return () => { node.position.y = y; node.updateWorldMatrix(true, false); };
        } }];
        if (type.id === 3) faults.push({ name: 'thumb alongside fingers', code: 'GRIP_OPPOSITION', plant() {
          const points = figure.arms[hand].rig.frame.points, save = points.slice(3, 6);
          points.set(points.slice(15, 18), 3);
          return () => points.set(save, 3);
        } });
        const proof = V.proveAudit(audit, faults);
        assert.ok(proof.ok && proof.planted.every(p => p.found), JSON.stringify(proof));
      }
    }
  }
  for (const [handPose, radius, length, profile] of [
    ['point', 0.005, 0.018, 'press'], ['rest_flat', 0.06, 0.08, 'palm'],
    ['book_hold', 0.012, 0.22, 'book'], ['pinch', 0.005, 0.024, 'pinch'],
    ['tripod', 0.004, 0.036, 'tripod'], ['cigar_hold', 0.007, 0.038, 'scissor'],
    ['cup_cradle', 0.01, 0.03, 'loop'], ['handle_grip', 0.012, 0.11, 'wrap'],
  ]) {
    const anchor = { ...frame, handPose, radius, length };
    const pose = C.poseReachAndGrasp(figure, base, { hand: 1, target: anchor, u: 1 });
    figure.applyPose(pose);
    const report = V.auditObjectGrip({ figure, anchor, hand: 1 });
    assert.equal(report.profile, profile);
    assert.ok(report.ok, JSON.stringify(report.violations));
    const partial = C.poseReachAndGrasp(figure, base, { hand: 1, target: anchor, u: 0.999 });
    figure.applyPose(partial);
    assert.ok(V.measureGripSlip(figure, 1, partial.hands[1].grip) < 0.0001);
    assert.ok(!partial.hands[1].grip.contactFrame);
  }
  const bar = { ...frame, motion: 'push', kind: 'bar' };
  assert.equal(C.gripProfile(bar), 'wrap');
  const held = C.poseReachAndGrasp(figure, base, { hand: 1, target: bar, u: 1 });
  const run = broken => V.auditHandFlips([figure], i => {
    node.position.z = broken && i === 3 ? 0.65 : 0.34;
    return [held];
  }, 0, 5);
  const clean = run(false);
  assert.ok(clean.ok && clean.checked.loadedDigits === 30, JSON.stringify(clean));
  assert.ok(run(true).violations.some(v => v.code === 'GRIP_CONTACT' && v.frame === 3));
}

// The crank arm turns in the wheel plane. The fingers wrap around the
// roller perpendicular to it, even when the whole stage is rotated.
{
  const crank = L.createHandCrankAutomaton(K, stage, { name: 'Crank' });
  crank.rotation.y = Math.PI;
  crank.position.set(0, 0.97, 0.48);
  const [anchor] = L.anchorsOf(crank).handle;
  const knob = crank.getObjectByName('Crank.crankKnob');
  const figure = C.createFigure(K, stage, { hands: 'articulated', upperBody: 'articulated', armPosture: 'relaxed' });
  const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  for (const value of [0, 0.45, 1.1, 2.2, 4.6]) {
    figure.applyPose(C.poseLeverPull(figure, base, {
      hand: 0, grip: crank.userData.anchors.grip, drive: crank.userData.api.setCrank, value,
    }));
    knob.updateWorldMatrix(true, false);
    const axis = K.V(0, 1, 0).transformDirection(knob.matrixWorld);
    assert.ok(Math.abs(axis.dot(L.anchorAxis(anchor, 'z', K.V()))) > 0.9999);
    const check = target => V.auditObjectGrip({ figure, hand: 0, anchor: target });
    assert.ok(check(anchor).ok);
    assert.ok(check({ ...anchor, kind: 'bar', y: anchor.z }).ok);
    assert.ok(!check({ ...anchor, kind: 'bar' }).ok);
  }
}

const gallery = createScene();
assert.equal(gallery.totalFrames, 33);
console.log('33 GRASP types, ' + hands + ' loaded hands, 3 heights, bilateral live contacts, replay and planted faults passed');
