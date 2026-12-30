import assert from 'node:assert/strict';
import { createAtelier, THREE as T } from '../src/core/index.js';
import { createFlag } from '../src/library/flags.js';
import { createIstanbulFerry } from '../src/library/istanbul_ferries.js';
import { auditManifolds, auditTransforms, computeSceneSignature } from '../src/validation/physics_audit.js';

const K = createAtelier('night_study'), root = K.group();
for (const opts of [{ variant: 'toString' }, { width: 0 }, { height: -1 }, { x: NaN }, { yaw: Infinity },
  { seed: NaN }, { wind: -1 }, { wind: Infinity }]) {
  assert.throws(() => createFlag(K, root, opts), RangeError);
}
assert.equal(root.children.length, 0);

const flag = createFlag(K, root, { x: 2, y: 3, z: -1, yaw: 0.52 });
const { api: { update }, info: { width, height } } = flag.userData;
assert.deepEqual(flag.position.toArray(), [2, 3, -1]);
assert.deepEqual([width, height], [1.8, 1.2]);
const cloth = flag.getObjectByName('flagCloth'), { geometry, material } = cloth;
const { position, normal, uv } = geometry.attributes;
const restUV = uv.array.slice();
K.bakeStaticGroup(root);
assert.equal(flag.getObjectByName('flagCloth'), cloth);
assert.ok(cloth.userData.nxDynamicVertices && cloth.userData.nxSolid);
assert.ok(position.count < 2000);

// Read the actual cloth by its UVs, independent of index order or subdivision count.
const ids = Array.from({ length: uv.count }, (_, i) => i);
const hoist = ids.filter(i => uv.getX(i) === 0);
const seam = hoist.map(i => new T.Vector3().fromBufferAttribute(position, i));
const strip = ids.filter(i => uv.getY(i) === 0.5 && normal.getZ(i) > 0)
  .sort((a, b) => uv.getX(a) - uv.getX(b));
const point = u => strip[Math.round(u * (strip.length - 1))];
const tip = point(1);
assert.equal(uv.getX(tip), 1);
assert.equal(Math.min(...seam.map(v => v.y)), 0);
assert.ok(Math.abs(Math.max(...seam.map(v => v.y)) - height) < 1e-6);
for (const wind of [0, 1, 3, 6, 12, 22]) {
  update(4.8, { wind, yaw: 1.14 });
  assert.equal(flag.rotation.y, 1.14);
  assert.ok(auditManifolds(flag).ok && auditTransforms(flag).ok);
  assert.ok(normal.array.every(Number.isFinite));
  assert.deepEqual(uv.array, restUV);
  for (const [k, i] of hoist.entries()) assert.deepEqual(new T.Vector3().fromBufferAttribute(position, i), seam[k]);
  const line = strip.map(i => new T.Vector3().fromBufferAttribute(position, i));
  const length = line.slice(1).reduce((s, v, i) => s + v.distanceTo(line[i]), 0);
  assert.ok(Math.abs(length - width) < 0.001, 'constant cut length');
  assert.deepEqual(geometry.boundingBox, new T.Box3().setFromBufferAttribute(position));
  if (wind === 0) {
    assert.ok(position.getX(tip) < width * 0.3 && position.getY(tip) < height / 2 - 0.85 * width);
    const still = position.array.slice();
    update(18, { wind });
    assert.deepEqual(position.array, still);
  }
  if (wind >= 6) assert.ok(position.getX(tip) > width * 0.8 && position.getY(tip) > 0);
}

const samples = [];
for (let i = 0; i < 180; i++) {
  update(i / 60);
  const fly = position.getZ(tip);
  if (i) assert.ok(Math.abs(fly - samples[i - 1].fly) < 0.05, 'smooth at 60 Hz');
  samples.push({ fly, near: position.getZ(point(0.13)),
    a: position.getZ(point(2 / 3)), b: position.getZ(point(0.76)) });
}
const energy = key => samples.reduce((s, p) => s + p[key] ** 2, 0);
const mismatch = lag => samples.slice(5, -5).reduce((s, p, i) => s + (p.a - samples[i + 5 + lag].b) ** 2, 0);
assert.ok(energy('fly') > 4 * energy('near'), 'wave grows towards the fly');
assert.ok(mismatch(5) < mismatch(0) && mismatch(0) < mismatch(-5), 'wave travels away from the pole');
assert.equal(flag.rotation.y, 0.52);

const pose = t => computeSceneSignature(update(t));
const times = [0, 0.12, 1.17, 8.32, 54.9], poses = new Map(times.map(t => [t, pose(t)]));
assert.equal(new Set(poses.values()).size, times.length);
for (const t of times.toReversed()) {
  update(18, { wind: 0, yaw: 0 });
  assert.equal(pose(t), poses.get(t));
}
for (const action of [() => update(NaN), () => update(1, { wind: -2 }), () => update(1, { yaw: Infinity })]) {
  assert.throws(action, RangeError);
  assert.equal(computeSceneSignature(flag), poses.get(0));
}
for (const seed of [1, 2]) {
  const other = createFlag(K, null, { seed });
  assert.equal(other.children[0].material, material);
  const otherPositions = other.children[0].geometry.attributes.position.array;
  assert.notEqual(otherPositions, position.array);
  assert.equal(otherPositions.every((v, i) => v === position.array[i]), seed === 1);
}

function pixel(mat, x, y) {
  const { data, width: w, height: h } = mat.map.image;
  const i = 4 * (Math.floor(y * h) * w + Math.floor(x * w / 1.5));
  return Array.from(data.subarray(i, i + 3));
}
assert.ok(material.map.generateMipmaps && material.bumpMap && material.roughnessMap);
assert.equal(material.map.colorSpace, T.SRGBColorSpace);
const white = (x, y) => pixel(material, x + 1 / 30, y).every(c => c > 200);
assert.ok(pixel(material, 0.01, 0.5)[1] > 175, 'linen hoist tape');
assert.ok(!white(0.24, 0.5) && white(0.26, 0.5) && white(0.35, 0.5) && !white(0.37, 0.5));
assert.ok(white(0.5, 0.26) && !white(0.5, 0.24) && !white(0.5, 0.5));
assert.ok(!white(0.68, 0.5) && white(0.72, 0.5) && white(0.82, 0.5) && !white(0.93, 0.5));
const wide = createFlag(K, null, { width: 2, height: 1 }).children[0];
assert.ok(pixel(wide.material, (1 / 30 + 0.3) * 1.5 / 2, 0.5)[1] > 200, 'crescent uses hoist units');
assert.ok(pixel(wide.material, (1 / 30 + 0.4) * 1.5 / 2, 0.5)[1] < 50);
for (const variant of ['municipal', 'ferry', 'plain']) {
  const { material: mat } = createFlag(K, null, { variant, color: variant === 'plain' ? '#197950' : undefined }).children[0];
  const [r, g, b] = pixel(mat, 0.25, 0.2);
  if (variant === 'municipal') assert.ok(b > g && g > r && pixel(mat, 0.75, 0.25)[0] > 200);
  if (variant === 'ferry') assert.ok(r > g && g > b && pixel(mat, 0.75, 0.5)[2] > 200);
  if (variant === 'plain') assert.ok(g > b && b > r);
}

const ship = createIstanbulFerry(K, null, { variant: 'denizTaksi' });
const { api, anchors } = ship.userData;
api.setFlagYaw(0.7);
api.setFlagTime(0.4, 6);
const initial = computeSceneSignature(ship);
api.setFlagTime(0.8, 6);
assert.notEqual(computeSceneSignature(ship), initial);
api.setFlagTime(0.4, 6);
assert.equal(computeSceneSignature(ship), initial);
assert.equal(anchors.flag.rotation.y, 0.7);
assert.throws(() => api.setFlagTime(0, NaN), RangeError);
assert.equal(computeSceneSignature(ship), initial);
console.log('pass  flag artwork, hoist, drape, travelling waves and ferry seek');
