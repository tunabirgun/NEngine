import assert from 'node:assert/strict';
import { THREE, createAtelier } from '../src/core/index.js';
import {
  createAshtray, createBottle, createBottleShelf, createShadedTableLamp, createSnackDish, createTumbler,
} from '../src/library/hospitality.js';
import { auditManifolds, auditSceneSpatial, auditTransforms } from '../src/validation/index.js';

const K = createAtelier();
const close = (a, b) => assert(Math.abs(a - b) < 1e-6, a + ' differs from ' + b);

for (const [columns, pitches, yaw] of [
  [1, [0.38], 0],
  [7, [0.44, 0.40], 0.62],
  [21, [0.50, 0.47, 0.42], Math.PI / 2],
]) {
  const root = new THREE.Group();
  const shelf = createBottleShelf(K, root, {
    columns, pitches, yaw, x: 0.15, y: 1.1, z: -0.55,
    skip: ({ row, index }) => row === 1 && index === 0,
    snacks: columns > 1 ? [{ row: 0, index: 2, kind: 'olives' }] : [],
  });
  const items = shelf.children.filter((child) => child.userData.nx?.prop);
  assert.equal(items.length, columns * pitches.length - (pitches.length > 1 ? 1 : 0));
  assert.equal(shelf.userData.info.shelfIds.length, pitches.length);
  assert.equal(items.some((item) => item.userData.info.kind === 'olives'), columns > 1);
  for (const item of items) {
    const row = shelf.userData.info.shelfIds.indexOf(item.userData.nx.prop.shelfRow);
    assert(row >= 0);
    close(item.position.y, shelf.userData.info.shelfTops[row]);
  }
  assert(auditSceneSpatial(root).ok);
  assert(auditManifolds(root).ok);
  assert(auditTransforms(root).ok);
  const original = items[0].position.y;
  items[0].position.y += 0.04;
  assert(!auditSceneSpatial(root).ok);
  items[0].position.y = original;
  K.bakeStaticGroup(root);
  assert(auditSceneSpatial(root).ok);
}

for (const [variant, shape, kind] of [[0, 'round', 'nuts'], [2, 'square', 'olives'], [11, 'triangle', 'nuts']]) {
  const root = new THREE.Group();
  const bottle = createBottle(K, root, { variant, x: -0.6 });
  const dish = createSnackDish(K, root, { kind, x: -0.3 });
  const lamp = createShadedTableLamp(K, root);
  const cup = createTumbler(K, root, { x: 0.3 });
  const tray = createAshtray(K, root, { shape, x: 0.6 });
  assert.equal(bottle.userData.info.square, variant === 2);
  assert.equal(tray.userData.info.shape, shape);
  assert.equal(dish.userData.info.kind, kind);
  close(lamp.userData.anchors.light.position.y, 0.17);
  close(cup.userData.anchors.rim.position.y, 0.084);
  assert(bottle.userData.anchors.grip.userData.grip);
  for (const prop of root.children) close(new THREE.Box3().setFromObject(prop, true).min.y, 0);
  assert(auditManifolds(root).ok);
  const { setLevel } = cup.userData.api;
  const liquid = cup.userData.liquid;
  for (const level of [0.5, 0.91, 0, 0.24, 1, 0.5]) {
    setLevel(level);
    assert.equal(liquid.visible, level > 0);
    close(liquid.position.y, 0.012 + level * 0.036);
    if (level > 0) close(liquid.position.y - liquid.scale.y * 0.018, 0.012);
    assert(auditTransforms(root).ok);
  }
  assert.throws(() => setLevel(NaN), TypeError);
}

assert.throws(() => createBottleShelf(K, null, { pitches: [0.17] }), RangeError);
assert.throws(() => createBottleShelf(K, null, { columns: 0 }), RangeError);
assert.throws(() => createBottleShelf(K, null, { snacks: [{ row: 0, index: 21, kind: 'nuts' }] }), RangeError);
assert.throws(() => createBottle(K, null, { variant: -1 }), RangeError);
assert.throws(() => createSnackDish(K, null, { kind: 'unknown' }), RangeError);
assert.throws(() => createAshtray(K, null, { shape: 'unknown' }), RangeError);
console.log('Hospitality furniture and prop checks passed');
