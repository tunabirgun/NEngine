import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createAtelier, THREE as T } from '../src/core/index.js';
import { createIstanbulFerry, ISTANBUL_FERRIES } from '../src/library/istanbul_ferries.js';
import { eachAnchor, frameErrors } from '../src/library/anchors.js';
import { auditLooseParts } from '../src/validation/connection_audit.js';
import { auditManifolds, auditTransforms, computeSceneSignature, shuffled } from '../src/validation/physics_audit.js';

const dimensions = {
  pasabahce: [73.84, 13.17, 2.228, 18],
  barisManco: [64.4, 12.2, 1.943, 14],
  denizTaksi: [11, 3.75, 0.75, 16],
};

function near(value, expected, tolerance = 1e-5) {
  assert.ok(Math.abs(value - expected) < tolerance, `${value} differs from ${expected}`);
}

function geometry(ship, variant) {
  const { anchors, info } = ship.userData;
  const [length, beam, draft, knots] = dimensions[variant];
  assert.deepEqual(info, { variant, ...ISTANBUL_FERRIES[variant] });
  near(info.length, length);
  near(info.beam, beam);
  near(info.draft, draft);
  near(info.cruiseSpeed, knots * 1852 / 3600);
  const { min, max } = new T.Box3().setFromObject(ship, true);
  near(min.z, -length / 2);
  near(max.z, length / 2);
  near(min.x, -beam / 2, 0.001);
  near(max.x, beam / 2, 0.001);
  near(min.y, -draft);
  near(anchors.keel.position.y, -draft);
  near(anchors.stern.position.z, -length / 2);
  near(anchors.bow.position.z, length / 2);
  assert.ok(anchors.mast.position.y > anchors.bridge.position.y);
  assert.ok(anchors.bridge.position.y > anchors.deck.position.y);
  assert.ok(anchors.portLight.position.x < 0 && anchors.starboardLight.position.x > 0);
  const report = auditManifolds(ship);
  assert.ok(report.ok, JSON.stringify([report.open.slice(0, 4), report.inverted.slice(0, 4)]));
  assert.ok(auditTransforms(ship).ok);

  const names = new Set(), materials = new Map();
  let meshes = 0;
  ship.traverse(node => {
    if (!node.isMesh) return;
    meshes++;
    const { geometry, material } = node;
    materials.set(material.name, material);
    assert.ok(geometry.attributes.uv.array.every(Number.isFinite));
    assert.ok(geometry.attributes.normal.array.every(Number.isFinite));
    for (const part of geometry.userData.nxShells) {
      assert.ok(part.solid && !part.open);
      names.add(part.name);
    }
  });
  assert.ok(meshes <= 32, 'static fittings and rigid mechanisms share material batches');
  const port = materials.get('ferry.port').color, starboard = materials.get('ferry.starboard').color;
  assert.ok(port.r > port.g && starboard.g > starboard.r);
  const { data } = materials.get('ferry.lettering').map.image;
  assert.ok(data.some(v => v < 40) && data.some(v => v > 235));
  const common = ['vesselName', 'lifering', 'screwBlade', 'rudderBlade', 'wheelhouseWindows', 'sill'];
  const distinct = variant === 'denizTaksi' ? ['panoramicGlass', 'chine'] :
    ['forecastle', 'funnel', 'galleryStanchion', 'benchSlat', 'fluke', 'mainmast', 'tenderHull'];
  for (const name of [...common, ...distinct]) assert.ok(names.has(name), name);
  if (variant !== 'denizTaksi') assert.ok(anchors.seats.length > 20);
  let count = 0;
  eachAnchor(ship, (kind, frame) => {
    count++;
    assert.deepEqual(frameErrors(kind, frame), []);
    assert.ok(ship.getObjectById(frame.node.id));
  });
  assert.ok(count >= 6);
}

function boarding(ship) {
  const { anchors, api, info } = ship.userData;
  const sides = ['port', 'starboard'];
  for (const [i, side] of sides.entries()) {
    const sign = i * 2 - 1, step = anchors[side + 'Landing'];
    near(step.position.y, info.deckHeight);
    assert.ok(sign * step.position.x > 0.37 * info.beam);
    const support = new T.Raycaster(step.position.clone().add(new T.Vector3(0, 0.08, 0)), new T.Vector3(0, -1, 0), 0, 0.09);
    assert.ok(support.intersectObject(ship).some(hit => Math.abs(hit.distance - 0.08) < 1e-5));
    const leaves = anchors.gates.filter(gate => sign * gate.position.x > 0);
    assert.equal(leaves.length, 2);
    const centre = step.position.z;
    const closed = () => leaves.every(leaf => {
      const box = new T.Box3().setFromObject(leaf, true);
      return box.min.z < centre + 0.01 && box.max.z > centre - 0.01;
    });
    api.setGate(-0.2);
    assert.ok(closed());
    api.setGate(1.3, side);
    assert.ok(!closed());
    for (const leaf of leaves) {
      const box = new T.Box3().setFromObject(leaf, true);
      assert.ok(box.max.z < centre - 0.48 || box.min.z > centre + 0.48);
      assert.ok(Math.max(-box.min.z, box.max.z) < info.length / 2);
      near(Math.abs(leaf.rotation.y), Math.PI / 2);
    }
    for (const leaf of anchors.gates.filter(gate => sign * gate.position.x < 0)) near(leaf.rotation.y, 0);
  }
}

function seeking(ship) {
  const { api, anchors } = ship.userData;
  function pose(t) {
    api.setPropellerSpin(11.23 * t);
    api.setRudder(0.49 * Math.sin(t));
    api.setRadar(2.46 * t);
    api.setGate((1 + Math.sin(2 * t)) / 2, 'port');
    api.setGate((1 + Math.cos(3 * t)) / 2, 'starboard');
    api.setFlagYaw(0.37 * Math.cos(1.47 * t));
    near(anchors.propellerPort.rotation.z, 11.23 * t);
    near(anchors.propellerStarboard.rotation.z, -11.23 * t);
    for (const rudder of anchors.rudders) near(rudder.rotation.y, 0.49 * Math.sin(t));
    near(anchors.radar.rotation.y, 2.46 * t);
    near(anchors.flag.rotation.y, 0.37 * Math.cos(1.47 * t));
    return computeSceneSignature(ship);
  }
  const poses = [0, 0.5, 1].map(fraction => () => { pose(fraction); api.setGate(fraction); });
  const contacts = auditLooseParts(ship, { poses });
  assert.ok(contacts.ok, contacts.violations.map(v => v.message).join('\n'));
  ship.position.set(-24.5, 0.71, 32.2);
  ship.rotation.set(0.059, 1.49, -0.108, 'YXZ');
  const times = [0, 0.12, 0.47, 1.33, 3, 4.74, 10.25, 40, 113.19];
  const expected = new Map(times.map(t => [t, pose(t)]));
  assert.equal(new Set(expected.values()).size, times.length);
  for (const t of [...times.toReversed(), ...shuffled(times)]) assert.equal(pose(t), expected.get(t));
  const before = computeSceneSignature(ship);
  for (const set of Object.values(api)) assert.throws(() => set(NaN), RangeError);
  assert.throws(() => api.setGate(1, 'aft'), RangeError);
  assert.equal(computeSceneSignature(ship), before);
}

export function runIstanbulFerryTests() {
  const K = createAtelier('night_study'), root = new T.Group();
  for (const options of [{ variant: 'toString' }, { variant: 'missing' }, { yaw: Infinity }, { gate: NaN }])
    assert.throws(() => createIstanbulFerry(K, root, options), RangeError);
  assert.equal(root.children.length, 0);
  for (const variant of Object.keys(dimensions)) {
    const ship = createIstanbulFerry(K, root, { name: variant, variant, x: 3, y: 1, z: 5, yaw: 0.3 });
    assert.equal(ship.parent, root);
    assert.equal(ship.name, variant);
    assert.deepEqual(ship.position.toArray(), [3, 1, 5]);
    near(ship.rotation.y, 0.3);
    ship.position.set(0, 0, 0);
    ship.rotation.set(0, 0, 0);
    geometry(ship, variant);
    boarding(ship);
    seeking(ship);
    console.log('pass  Istanbul ferry geometry, gates and seek', variant);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runIstanbulFerryTests();
