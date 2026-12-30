import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createAtelier, THREE as T } from '../src/core/index.js';
import { SHIPS, createShip } from '../src/library/ships.js';
import { auditManifolds, auditTransforms } from '../src/validation/physics_audit.js';

function near(a, b, tolerance = 1e-6) {
  assert.ok(Math.abs(a - b) < tolerance, `${a} differs from ${b}`);
}

function checkScale(ship, variant) {
  const { info, anchors } = ship.userData;
  assert.deepEqual(info, { variant, ...SHIPS[variant] });
  const { length, beam, draft, cruiseSpeed } = info;
  assert.ok(cruiseSpeed > 5 && cruiseSpeed < 12);
  const { min, max } = new T.Box3().setFromObject(ship, true);
  // Nominal moulded dimensions exclude rail caps and small fittings.
  near(max.x, beam / 2, .12);
  near(min.x, -beam / 2, .12);
  near(max.z, length / 2, .12);
  near(min.z, -length / 2, .12);
  near(min.y, -draft);
  assert.ok(anchors.bow.position.z > .4 * length && anchors.stern.position.z < -.4 * length);
  assert.ok(anchors.port.position.x < 0 && anchors.starboard.position.x > 0);
  assert.ok(anchors.bridge.position.y > anchors.deck.position.y);
  const plating = ship.getObjectByName(ship.name + '.plating');
  for (const key of ['bow', 'stern', 'deck', 'port', 'starboard', 'bridge']) {
    const origin = anchors[key].position.clone();
    origin.y += .1;
    const ray = new T.Raycaster(origin, new T.Vector3(0, -1, 0), 0, .11);
    assert.ok(ray.intersectObject(plating).some(hit => Math.abs(hit.distance - .1) < 1e-4),
      variant + ' ' + key + ' rests on deck plating');
  }
  assert.ok(auditTransforms(ship).ok);
  assert.ok(auditManifolds(ship).ok);
  let meshes = 0, instances = 0;
  ship.traverse(o => {
    if (o.isMesh) meshes++;
    if (o.isInstancedMesh) {
      instances += o.count;
      assert.ok(o.instanceMatrix.array.every(Number.isFinite));
      assert.ok(o.instanceColor.array.every(Number.isFinite));
    }
  });
  assert.ok(meshes <= 24 && instances > 400);
}

function checkSeeking(ship) {
  const { api, anchors, info } = ship.userData;
  const { propellerPort, propellerStarboard, rudderPort, rudderStarboard, radar } = anchors;
  const pivots = [propellerPort, propellerStarboard, rudderPort, rudderStarboard, radar];
  ship.position.set(21, 2, -14);
  ship.rotation.set(.04, -.81, .015);
  function sample(t) {
    api.setPropellerSpin(t * 8);
    api.setRadar(t * 1.42);
    api.setRudder(.31 * Math.sin(t));
    ship.updateMatrixWorld(true);
    return pivots.map(o => o.matrixWorld.toArray());
  }
  const first = sample(1.9);
  near(propellerPort.rotation.z, 1.9 * 8);
  near(propellerStarboard.rotation.z, -1.9 * 8);
  near(rudderPort.rotation.y, .31 * Math.sin(1.9));
  near(rudderStarboard.rotation.y, rudderPort.rotation.y);
  near(radar.rotation.y, 1.9 * 1.42);
  assert.equal(propellerPort.parent, info.variant === 'harbour_tug' ? rudderPort : ship);
  const next = sample(41);
  for (let i = 0; i < pivots.length; i++) {
    assert.notDeepEqual(first[i], next[i]);
    assert.deepEqual(first[i].slice(12), next[i].slice(12));
  }
  sample(-.52);
  assert.deepEqual(sample(1.9), first);
  for (const set of [api.setRudder, api.setRadar, api.setPropellerSpin]) assert.throws(() => set(NaN), RangeError);
}

export function runShipTests() {
  const K = createAtelier('night_study'), scene = new T.Group();
  assert.throws(() => createShip(K, scene, { variant: 'unknown' }), RangeError);
  assert.equal(scene.children.length, 0);
  for (const variant of ['ocean_cruise', 'expedition', 'harbour_tug']) {
    const ship = createShip(K, scene, { variant, name: variant, x: 2, y: 3, z: 4, yaw: .7 });
    assert.equal(ship.name, variant);
    assert.deepEqual(ship.position.toArray(), [2, 3, 4]);
    near(ship.rotation.y, .7);
    ship.position.set(0, 0, 0);
    ship.rotation.set(0, 0, 0);
    checkScale(ship, variant);
    checkSeeking(ship);
    console.log('pass  ship geometry and seek', variant);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runShipTests();
