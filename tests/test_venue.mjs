import assert from 'node:assert/strict';
import { createAtelier, THREE } from '../src/core/index.js';
import { auditManifolds, auditTransforms, auditSceneSpatial } from '../src/validation/index.js';
import {
  VENUE_CATALOG, createParquet, createWovenRug, createFramedPortrait, createJukebox,
  createCoatStand, createCashRegister, createRotaryPhone, placePropSafely,
} from '../src/library/index.js';

const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-5, `${a} differs from ${b}`);
const bounds = obj => new THREE.Box3().setFromObject(obj, true);
const pixels = obj => obj.children[0].material.map.image.data;
assert.equal(Object.keys(VENUE_CATALOG).length, 7);

for (const [theme, yaw, size] of [
  ['night_study', 0, 32],
  ['archival_paper', Math.PI / 2, 64],
  ['night_study', -.61, 127],
]) {
  const K = createAtelier(theme);
  const root = new THREE.Group();
  const floorOpts = { width: 5, depth: 5, pixelWidth: size, pixelHeight: size + 5 };
  const floor = createParquet(K, root, floorOpts);
  const rug = createWovenRug(K, root, { ...floorOpts, width: 2, depth: 1, x: 6, yaw });
  assert.equal(floor.userData.nx.surfaces[0].type, 'floor');
  assert.equal(pixels(floor).length, 4 * size * (size + 5));
  assert.deepEqual(pixels(floor), pixels(createParquet(K, null, floorOpts)));
  assert.notDeepEqual(pixels(rug), pixels(floor));
  assert.notDeepEqual(pixels(floor), pixels(createParquet(K, null, { ...floorOpts, color: '#803520' })));

  const photo = createFramedPortrait(K, root, { x: 8, y: 1.5, yaw, mirror: yaw !== 0, guitar: yaw >= 0 });
  assert.equal(photo.userData.nx.prop.mounted, true);
  close(bounds(photo).min.y, 1.5 - photo.userData.info.height / 2);
  const cabinet = createJukebox(K, root, { x: -1.1, z: -1, yaw, materials: { shade: K.m.wax } });
  const rack = createCoatStand(K, root, { x: 1.15, z: -1.1, yaw });
  let hasWax = false;
  cabinet.traverse(obj => { if (obj.material === K.m.wax) hasWax = true; });
  assert(hasWax);
  for (const object of [cabinet, rack]) {
    close(bounds(object).min.y, 0);
    assert(object.userData.nx.furniture.solids.length > 0);
  }
  const till = placePropSafely(createCashRegister(K, null), floor, { u: .29, v: .76, yaw, strict: true });
  const phone = placePropSafely(createRotaryPhone(K, null), floor, { u: .73, v: .76, yaw, strict: true });
  for (const prop of [till, phone]) {
    close(bounds(prop).min.y, 0);
    assert.equal(prop.userData.nx.prop.restOn, floor.userData.nx.surfaces[0].id);
  }
  assert(auditSceneSpatial(root).ok);
  assert(auditTransforms(root).ok);
  assert(auditManifolds(root).ok);
  const before = bounds(root);
  const { bakedMeshes, sourceMeshes } = K.bakeStaticGroup(root);
  assert(bakedMeshes < sourceMeshes);
  close(bounds(root).min.distanceTo(before.min), 0);
  close(bounds(root).max.distanceTo(before.max), 0);
  assert(auditTransforms(root).ok);
  assert(auditManifolds(root).ok);

  const count = root.children.length;
  assert.throws(() => createWovenRug(K, root, { width: 0 }), RangeError);
  assert.throws(() => createParquet(K, root, { pixelHeight: Infinity }), RangeError);
  assert.throws(() => createFramedPortrait(K, root, { height: .07 }), RangeError);
  assert.equal(root.children.length, count);
}
console.log('Venue geometry, surface placement, materials and static batching checks passed.');
