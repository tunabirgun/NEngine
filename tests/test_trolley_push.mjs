import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from 'nengine';

const K = core.createAtelier();
for (const [height, yaw, fps] of [[1.57, 0, 24], [1.72, 0.61, 30], [1.89, -1.28, 60]]) {
  const root = K.group(), distance = 3;
  const trolley = L.createServiceTrolley(K, root, { yaw, x: 1, z: -0.7 });
  const person = C.createFigure(K, root, { height, hands: 'articulated', upperBody: 'articulated', garments: 'panels' });
  const push = C.planTrolleyPush(person, trolley, { depart: 1, arrive: 5, distance, fps });
  const { grips } = L.anchorsOf(trolley);
  const here = K.V();
  const soles = [[], []];
  person.root.traverse(mesh => {
    if (mesh.isMesh && /\.(midSole|foreSole|heel)$/.test(mesh.name)) {
      soles[mesh.name.includes('.R.') ? 0 : 1].push({ mesh, hits: V.createTriangleBoxProbe(mesh.geometry) });
    }
  });
  const chassis = trolley.userData.nx.furniture.solids
    .filter(s => ['wheel', 'axle', 'lower'].includes(s.name))
    .map(s => ({ name: s.name, min: K.V(...s.min), max: K.V(...s.max) }));
  const inverse = new core.THREE.Matrix4(), local = new core.THREE.Matrix4();
  const frame = f => {
    push.apply(f / fps);
    root.updateMatrixWorld(true);
    const grip = V.auditTrolleyGrip(push);
    assert.ok(grip.ok && grip.checked.digits === 10, JSON.stringify(grip.violations));
    inverse.copy(trolley.matrixWorld).invert();
    let planted = 0;
    for (let i = 0; i < 2; i++) {
      assert.ok(person.state.hands[i].grasp.distanceTo(L.anchorPoint(grips[i], here)) < 0.0015, 'hand drift');
      let floor = Infinity;
      for (const { mesh, hits } of soles[i]) {
        local.multiplyMatrices(inverse, mesh.matrixWorld);
        for (const s of chassis) assert.ok(!hits(local, s.min, s.max), mesh.name + ' through ' + s.name);
        const p = mesh.geometry.attributes.position;
        for (let j = 0; j < p.count; j++) floor = Math.min(floor, here.fromBufferAttribute(p, j).applyMatrix4(mesh.matrixWorld).y);
      }
      assert.ok(floor >= -0.003, 'sole through floor');
      if (person.pose.feet[i].planted) {
        assert.ok(floor <= 0.005, 'planted sole above floor');
        planted++;
      }
    }
    assert.ok(planted, 'both feet airborne');
    for (const wheel of trolley.userData.anchors.wheels) {
      assert.ok(Math.abs(wheel.rotation.z * trolley.userData.info.wheelRadius + push.travel(f / fps)) < 1e-10);
    }
    return [trolley, person.root, ...person.arms.map(a => a.end)].map(o => o.matrixWorld.toArray());
  };
  const forward = Array.from({ length: 6 * fps }, (_, i) => frame(i));
  for (const i of [5, 4, 3, 2, 1, 0, 3, 5, 2, 0]) assert.deepEqual(frame(i * fps), forward[i * fps]);
  // A correct grasp target alone used to allow a fist intersecting the push bar.
  const bad = C.clonePose(person.pose);
  bad.hands[0].shape = 'handle_grip';
  bad.hands[0].hold = 0;
  person.applyPose(bad);
  const faults = V.auditTrolleyGrip(push).violations;
  assert.ok(faults.some(v => v.code === 'TROLLEY_CONTACT'));
  // Move the thumb's middle joint onto the same side as the fingers.
  frame(0);
  const joints = person.arms[0].rig.frame.points;
  const thumb = joints.slice(3, 6);
  joints.set(joints.slice(15, 18), 3);
  assert.ok(V.auditTrolleyGrip(push).violations.some(v => v.code === 'TROLLEY_OPPOSITION' && v.id.endsWith('.thumb')));
  joints.set(thumb, 3);
  frame(0);
  const canopy = L.createStreetShelter(K, root, { x: 1, z: -0.7, yaw });
  assert.ok(V.auditTrolleyRoute(push, [canopy]).ok);
  assert.equal(V.auditTrolleyRoute(push, []).ok, false);
  // A thin vertical board midway along the route. Neither parked trolley touches it.
  const board = K.anchor(root, 'Board');
  const mid = trolley.userData.api.positionAt(distance / 2, K.V());
  board.rotation.y = yaw;
  V.tagFurniture(board, { solids: [L.solidBox('rail', 0, 0.68, 0, 0.01, 1.36, 0.1)] });
  for (const [z, clear] of [[0, false], [0.4, true], [-0.4, true]]) {
    board.position.set(0, 0, z).applyQuaternion(board.quaternion).add(mid);
    const report = V.auditTrolleyRoute(push, [board]);
    assert.equal(report.ok, clear);
    if (!clear) assert.equal(report.violations[0].code, 'TROLLEY_BLOCKED');
  }
  assert.throws(() => C.planTrolleyPush(person, trolley, { distance, depart: 1, arrive: 1.05 }), RangeError);
  const mitts = C.createFigure(K, root, { height, hands: 'mitt' });
  assert.throws(() => C.planTrolleyPush(mitts, trolley, { distance, depart: 1, arrive: 5 }), /articulated/);
}
console.log('PASS three push routes, grips, wheel travel, shuffled seeks and mid-route obstructions');
