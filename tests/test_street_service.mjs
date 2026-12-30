import assert from 'node:assert/strict';
import { core, library as L, validation as V } from 'nengine';
import { passPointsOf } from 'nengine/pass_points';

const T = core.THREE;
const near = (a, b, eps = 1e-7) => assert.ok(Math.abs(a - b) < eps, a + ' differs from ' + b);
const bounds = obj => new T.Box3().setFromObject(obj, true);
const travel = [0, 0.21, 1.7, -0.32, 0.085 * Math.PI];
const night = core.createAtelier(), paper = core.createAtelier('archival_paper');

for (const [K, x, z, yaw, wood] of [
  [night, 0, 0, 0, night.m.walnut],
  [paper, 2, -1, Math.PI / 2, paper.m.oak],
  [night, -3, 2, Math.PI, night.m.mahogany],
]) {
  const stage = K.group();
  const opts = { x, z, yaw, wood };
  const shelter = L.createStreetShelter(K, stage, opts);
  const cart = L.createServiceTrolley(K, stage, opts);
  const box = L.createLiddedBox(K, stage, { wood });
  const { setTravel } = cart.userData.api;
  const { wheelRadius } = cart.userData.info;
  const { wheels } = cart.userData.anchors;
  stage.updateMatrixWorld(true);
  for (const obj of [shelter, cart, box]) {
    const geom = V.auditManifolds(obj);
    assert.ok(geom.ok && geom.checked > 0 && geom.triangles > 0, JSON.stringify(geom));
    assert.ok(V.auditTransforms(obj).ok);
    near(bounds(obj).min.y, 0);
    L.eachAnchor(obj, (kind, frame) => assert.deepEqual(L.frameErrors(kind, frame), []));
  }
  const roof = shelter.userData.api.rainRoof();
  const plate = bounds(shelter.getObjectByName('roof'));
  near(roof.y, 2.25);
  near(roof.y, plate.max.y);
  for (const key of ['min', 'max']) {
    near(roof[key + 'X'], plate[key].x);
    near(roof[key + 'Z'], plate[key].z);
  }
  const route = new T.Box3(K.V(-2, 0, -0.50), K.V(2, 1.95, 0.50)).applyMatrix4(shelter.matrixWorld);
  shelter.traverse(o => {
    if (!o.isMesh) return;
    const intersects = V.createTriangleBoxProbe(o.geometry);
    assert.ok(!intersects(o.matrixWorld, route.min, route.max), o.name + ' blocks the route');
  });
  const blocked = K.anchor(stage, 'blocked');
  blocked.position.set(x, 0.5, z);
  blocked.updateMatrixWorld(true);
  assert.ok(V.createTriangleBoxProbe(new T.BoxGeometry(0.1, 0.1, 0.1))(blocked.matrixWorld, route.min, route.max));
  for (const s of shelter.userData.nx.furniture.solids) {
    const proxy = new T.Box3(K.V(...s.min), K.V(...s.max)).applyMatrix4(shelter.matrixWorld);
    assert.ok(!route.intersectsBox(proxy), s.name + ' collision box blocks the route');
  }
  const braces = shelter.userData.nx.furniture.solids.filter(s => s.name.startsWith('knee'));
  const inverse = shelter.matrixWorld.clone().invert(), v = K.V();
  let braceSamples = 0;
  shelter.traverse(o => {
    if (o.name !== 'archedBrace') return;
    const p = o.geometry.attributes.position;
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld).applyMatrix4(inverse);
      assert.ok(braces.some(s => s.min.every((n, j) => v.getComponent(j) >= n - 1e-6 &&
        v.getComponent(j) <= s.max[j] + 1e-6)), 'brace escapes collision proxy at ' + v.toArray());
      braceSamples++;
    }
  });
  assert.ok(braceSamples > 0);

  const { rest, grips } = L.anchorsOf(cart);
  assert.equal(grips.length, 2);
  assert.deepEqual(grips.map(g => g.name), ['right', 'left']);
  assert.equal(wheels.length, 4);
  const bar = cart.getObjectByName('pushBar');
  for (const grip of grips) {
    const p = bar.worldToLocal(L.anchorPoint(grip, K.V()));
    near(Math.hypot(p.x, p.z), 0);
    near(bar.geometry.parameters.radiusTop, grip.radius);
    assert.ok(Math.abs(p.y) + grip.length / 2 < bar.geometry.parameters.height / 2 - 0.02);
  }
  const pass = passPointsOf(box);
  assert.ok(pass.passable && !pass.twoHanded && !pass.spillable);
  assert.deepEqual(pass.grips.map(g => g.name), ['foreEdge', 'spineEdge']);
  for (const g of pass.grips) {
    assert.equal(g.handPose, 'book_hold');
    near(g.origin[0], g.z[0] * 0.10);
    near(g.radius, bounds(box).max.y / 2);
  }
  assert.ok(box.userData.nx.prop.mass > 0 && box.userData.nx.prop.mass < 1);
  assert.equal(cart.getObjectByName('top').material, wood);
  assert.ok(wood.map?.isDataTexture);
  assert.equal(cart.userData.nx.surfaces.length, 2);
  for (const surface of cart.userData.nx.surfaces) {
    L.placePropSafely(box, cart, { surfaceId: surface.id, strict: true });
    assert.ok(V.auditSceneSpatial(stage).ok);
    near(bounds(box).min.y, surface.topY);
  }
  L.placePropSafely(box, cart, { strict: true });
  near(rest[0].origin[1], 0.84);
  const [min, , max] = cart.userData.nx.surfaces[0].polygon;
  near(rest[0].width, max[0] - min[0]);
  near(rest[0].depth, max[1] - min[1]);
  near(bounds(cart.getObjectByName('top')).max.y, rest[0].origin[1]);
  const frame = distance => {
    setTravel(distance);
    stage.updateMatrixWorld(true);
    near(cart.position.x, x + Math.cos(yaw) * distance);
    near(cart.position.z, z - Math.sin(yaw) * distance);
    near(L.anchorPoint(rest[0], K.V()).distanceTo(box.getWorldPosition(K.V())), 0);
    for (const wheel of wheels) {
      near(wheel.position.y, wheelRadius);
      near(wheel.rotation.z * wheelRadius, -distance);
      near(bounds(wheel).min.y, 0, 0.0002);
    }
    return [cart, box, ...wheels].map(o => o.matrixWorld.toArray());
  };
  const reference = travel.map(frame);
  for (const i of [4, 3, 2, 1, 0, 3, 1, 4, 0, 2]) assert.deepEqual(frame(travel[i]), reference[i]);
  assert.throws(() => setTravel(NaN), RangeError);
  shelter.rotation.y += 0.1;
  assert.throws(() => shelter.userData.api.rainRoof(), RangeError);
}
console.log('PASS street service geometry, rain, placement, grip frames and wheel travel across three setups');
