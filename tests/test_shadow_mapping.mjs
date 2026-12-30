import assert from 'node:assert/strict';
import { composeLighting, createLightingRig } from '../src/core/lighting_rig.js';
import { createDigest } from '../src/core/math.js';
import { Vector3 } from '../src/core/three.js';

function hash(rig, method = 'mixShadowInto') {
  const digest = createDigest();
  rig[method](digest);
  return digest.hex();
}

const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} != ${expected}`);
const scene = composeLighting('lectureHall', {
  shadowSpan: 4,
  keyShadow: { angularSize: 0.04, intensity: 0.9 },
  spots: [{ pos: [1, 3, 1], target: [1, 0, 1], shadowRadius: 6 }],
});
const options = {
  shadowMapSize: 2048,
  softShadows: true,
  shadowMapping: {
    stable: true, spotMapSize: 1024, contactGap: 0.6, softness: 0.75,
    keyBias: -0.0001, keyNormalBias: 0.006, spotBias: 0, spotNormalBias: 0,
  },
};
const rig = createLightingRig(options);
const key = rig.key;
const spot = rig.spots[0];
rig.apply(scene);
assert.deepEqual(key.shadow.mapSize.toArray(), [2048, 2048]);
assert.deepEqual(spot.shadow.mapSize.toArray(), [1024, 1024]);
assert.equal(key.shadow.bias, -0.0001);
assert.equal(key.shadow.normalBias, 0.006);
assert.equal(spot.shadow.bias, 0);
assert.equal(spot.shadow.normalBias, 0);
near(key.shadow.radius, 0.42 * 0.75 * 0.3 * 0.04 * 2048 / 8);
near(spot.shadow.radius, 0.42 * 0.75 * 6);
const contact = createLightingRig({ shadowMapping: { contactGap: 0 } });
contact.apply(scene);
assert.equal(contact.key.shadow.radius, 0);
assert.equal(contact.spots[0].shadow.radius, 4);
const reduced = createLightingRig(options);
reduced.key.shadow.mapSize.set(1024, 1024);
reduced.apply(scene);
near(reduced.key.shadow.radius, key.shadow.radius / 2);
assert.notEqual(hash(reduced), hash(rig));

const plain = createLightingRig();
plain.apply(composeLighting('lectureHall'));
assert.deepEqual([plain.key.shadow.mapSize.x, plain.key.shadow.radius, plain.key.shadow.normalBias], [4096, 3, 0.022]);
assert.deepEqual([plain.spots[0].shadow.mapSize.x, plain.spots[0].shadow.radius], [2048, 3.2]);
for (const invalid of [
  { shadowMapSize: 0 }, { shadowMapping: { spotMapSize: 0.5 } }, { shadowMapping: { spotNormalBias: -0.1 } },
  { shadowMapping: { keyBias: NaN } }, { shadowMapping: { softness: Infinity } }, { shadowMapping: { contactGap: -1 } },
]) assert.throws(() => createLightingRig(invalid), RangeError);
assert.throws(() => createLightingRig({ shadowMapping: { stable: 'off' } }), TypeError);
assert.throws(() => plain.apply({ ...scene, shadowSpan: 0 }), RangeError);

// Capture a fixed world point in normalized shadow coordinates. Use Three's
// actual lookAt transform, including the difficult overhead directions.
const probe = (light) => new Vector3(0.25, 0.1, -0.25).applyMatrix4(light.shadow.matrix);
for (const dir of [[1, 2, -3], [0.04, 1, -0.02], [0, 1, 0], [0, -1, 0]]) {
  const state = composeLighting('lectureHall', { key: { dir }, shadowSpan: 4 });
  const sample = (focus) => {
    rig.apply(state, { focus });
    key.shadow.updateMatrices(key);
    return probe(key);
  };
  const origin = sample([0, 0, 0]);
  const base = hash(rig);
  const texel = 8 / key.shadow.mapSize.x;
  const right = new Vector3().setFromMatrixColumn(key.shadow.camera.matrixWorld, 0);
  assert.deepEqual(sample([0.16 * texel, 0.18 * texel, -0.16 * texel]), origin);
  assert.equal(hash(rig), base);
  const shifted = sample(right.multiplyScalar(0.75 * texel).toArray());
  near((origin.x - shifted.x) * key.shadow.mapSize.x, 1);
  near(shifted.y, origin.y);
  assert.notEqual(hash(rig), base);
  assert.deepEqual(sample([0, 0, 0]), origin);
  assert.equal(hash(rig), base);
}

rig.apply(scene);
const depth = hash(rig);
const full = hash(rig, 'mixInto');
spot.shadow.bias += 0.01;
key.shadow.radius += 1;
assert.equal(hash(rig), depth, 'lookup changes reuse depth');
assert.notEqual(hash(rig, 'mixInto'), full);
spot.shadow.mapSize.set(512, 512);
assert.notEqual(hash(rig), depth);
spot.shadow.mapSize.set(1024, 1024);
spot.shadow.focus = 0.7;
assert.notEqual(hash(rig), depth);
spot.shadow.focus = 1;
assert.equal(hash(rig), depth);

for (const redraw of [false, true]) {
  for (const count of [4, 8, 16]) {
    rig.apply(scene);
    const lights = [key, spot];
    for (const light of lights) light.shadow.updateMatrices(light);
    const base = lights.map((light) => light.shadow.matrix.clone());
    const mean = lights.map(() => new Vector3());
    for (let pass = 0; pass < count; pass++) {
      rig.jitterShadows(pass, count);
      lights.forEach((light, i) => {
        if (redraw) light.shadow.updateMatrices(light);
        const p = probe(light);
        mean[i].addScaledVector(p, 1 / count);
        if (pass > 0) assert.ok(!light.shadow.matrix.equals(base[i]));
      });
      assert.equal(hash(rig), depth);
    }
    rig.jitterShadows(count, count);
    lights.forEach((light, i) => {
      assert.deepEqual(light.shadow.matrix, base[i]);
      near(mean[i].distanceTo(probe(light)), 0);
    });
  }
}

const sharp = createLightingRig({ softShadows: true, shadowMapping: { softness: 0 } });
sharp.apply(scene);
const sharpLights = [sharp.key, sharp.spots[0]];
const matrices = sharpLights.map((light) => {
  light.shadow.updateMatrices(light);
  return light.shadow.matrix.clone();
});
sharp.jitterShadows(1, 4);
sharpLights.forEach((light, i) => {
  assert.equal(light.shadow.radius, 0);
  assert.deepEqual(light.shadow.matrix, matrices[i]);
});
console.log('Shadow mapping passed');
