import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createAtelier, THREE as T } from '../src/core/index.js';
import { planVoyage } from '../src/kinematics/voyage.js';
import { createDoubleEndedFerry, KUCUKSU } from '../src/library/double_ended_ferry.js';
import { auditManifolds, auditTransforms } from '../src/validation/physics_audit.js';

function near(a, b) {
  assert.ok(Math.abs(a - b) < 1e-5, `${a} differs from ${b}`);
}

function checkScale(ship) {
  const { info, anchors } = ship.userData;
  assert.equal(info, KUCUKSU);
  assert.ok(Object.isFrozen(info));
  assert.equal(info.variant, 'kucuksu');
  assert.equal(info.year, 2015);
  near(info.cruiseSpeed * 3600 / 1852, 13);
  const { min, max } = new T.Box3().setFromObject(ship, true);
  near(info.length, 41.2);
  near(info.beam, 10);
  near(max.z, info.length / 2);
  near(min.z, -info.length / 2);
  near(max.x, info.beam / 2);
  near(min.x, -info.beam / 2);
  near(min.y, -info.draft);
  near(anchors.deck.position.y, info.deckHeight);
  assert.ok(anchors.bow.position.z > 20 && anchors.stern.position.z < -20);
  assert.ok(anchors.bridge.position.y > anchors.deck.position.y);
  assert.ok(auditManifolds(ship).ok);
  assert.ok(auditTransforms(ship).ok);
  // Check the exposed silhouette on both sides after static batching.
  for (const side of [-1, 1]) {
    const finish = (y, z) => {
      const ray = new T.Raycaster(new T.Vector3(side * 6, y, z), new T.Vector3(-side, 0, 0), 0, 3);
      return ray.intersectObject(ship, true)[0]?.object.material;
    };
    const pane = finish(2, .7);
    assert.ok(pane);
    assert.equal(finish(5.8, .7), pane);
    assert.notEqual(finish(3.76, .7), pane);
    for (const end of [-1, 1]) {
      assert.equal(finish(2, end * 12.4), pane);
      assert.notEqual(finish(4.6, end * 12.4), pane);
      assert.equal(finish(2, end * 17.3), finish(3.76, .7));
    }
  }
  ship.traverse(o => {
    if (!o.isInstancedMesh) return;
    assert.ok(o.instanceMatrix.array.every(Number.isFinite));
    assert.ok(o.instanceColor.array.every(Number.isFinite));
  });
}

function checkRamps(ship) {
  const { anchors, api, info } = ship.userData;
  const tip = end => anchors[end + 'RampTip'].getWorldPosition(new T.Vector3());
  const bow = tip('bow'), stern = tip('stern');
  assert.ok(bow.y > info.deckHeight + 2);
  near(stern.y, bow.y);
  near(stern.z, -bow.z);
  api.setRamp(.5, 'bow');
  const mid = tip('bow');
  near(mid.y - info.deckHeight, mid.z - bow.z);
  assert.deepEqual(tip('stern'), stern);
  api.setRamp(1, 'bow');
  near(tip('bow').y, info.deckHeight);
  assert.ok(tip('bow').z > info.length / 2 + 2);
  api.setRamp(2, 'stern');
  near(tip('stern').y, info.deckHeight);
  near(tip('stern').z, -tip('bow').z);
  api.setRamp(-1);
  assert.deepEqual(tip('stern'), stern);
  assert.deepEqual(tip('bow'), bow);
  assert.throws(() => api.setRamp(1, 'port'), RangeError);
  for (const setter of [api.setRamp, api.setPropellerSpin, api.setRudder, api.setRadar]) {
    assert.throws(() => setter(NaN), RangeError);
  }
}

function checkVoyage(ship) {
  const { propellers, rudders, radar, ramps } = ship.userData.anchors;
  const voyage = planVoyage(ship, { curvature: .007, segments: [{ duration: 10, fromSpeed: 4 }] });
  near(voyage.cruiseSpeed, KUCUKSU.cruiseSpeed);
  function pose(t) {
    const m = voyage.apply(t);
    ship.updateMatrixWorld(true);
    near(propellers[0].rotation.z, m.propellerSpin);
    near(propellers[1].rotation.z, -m.propellerSpin);
    near(rudders[0].rotation.y, -m.rudder);
    near(rudders[1].rotation.y, m.rudder);
    return [...propellers, ...rudders, radar, ...ramps].map(o => o.matrixWorld.toArray());
  }
  const first = pose(6);
  assert.ok(Math.abs(rudders[0].rotation.y) > .01);
  assert.notDeepEqual(pose(9), first);
  pose(0);
  assert.deepEqual(pose(6), first);
}

export function runDoubleEndedFerryTests() {
  const K = createAtelier('night_study'), scene = new T.Group();
  for (const opts of [{ yaw: Infinity }, { ramp: NaN }, { rudder: null }, { variant: 'unknown' }]) {
    assert.throws(() => createDoubleEndedFerry(K, scene, opts), RangeError);
  }
  assert.equal(scene.children.length, 0);
  const ferry = createDoubleEndedFerry(K, scene, { name: 'shuttle', x: 1, y: 2, z: 3, yaw: .31 });
  assert.equal(ferry.parent, scene);
  assert.equal(ferry.name, 'shuttle');
  assert.deepEqual(ferry.position.toArray(), [1, 2, 3]);
  near(ferry.rotation.y, .31);
  ferry.position.set(0, 0, 0);
  ferry.rotation.set(0, 0, 0);
  checkScale(ferry);
  checkRamps(ferry);
  checkVoyage(ferry);
  console.log('pass  double-ended ferry geometry, ramps and voyage');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runDoubleEndedFerryTests();
