import assert from 'node:assert/strict';
import { createAtelier, createSurfaceWeather, createWeather, SHELTER_SLOTS, THREE } from 'nengine/core';
import { createGasLitStreetSetting } from 'nengine/library';

const roof = { minX: -2, maxX: 2, minZ: -1, maxZ: 1, y: 2.5 };
const porch = { minX: 1, maxX: 3, minZ: -1, maxZ: 1, y: 3 };
const K = createAtelier();
const material = K.mat('#595959', 0.8, 0);
const programs = new Set();
for (const shelters of [[], [roof], [roof, porch]]) {
  const root = new THREE.Group();
  const ground = K.box(root, material, 0, -0.02, 0, 8, 0.04, 5);
  const weather = createSurfaceWeather({ shelters, feather: 0.1 });
  assert.equal(weather.apply(root), 1);
  programs.add(ground.material.customProgramCacheKey());
  const shader = { ...THREE.ShaderLib.physical, uniforms: {} };
  ground.material.onBeforeCompile(shader);
  assert.equal(shader.fragmentShader.includes('#define WX_ROOFS ' + shelters.length), !!shelters.length);
  assert.equal(shader.uniforms.uWxHeight?.value.length ?? 0, shelters.length);
  assert.equal(weather.exposureAt(0, 0, 0), shelters.length ? 0 : 1);
  assert.equal(weather.exposureAt(0, roof.y, 0), 1, 'the roof itself is exposed');
  assert.equal(weather.exposureAt(0, 0, 1.01), 1);
  assert.equal(weather.exposureAt(1.5, 2.7, 0), shelters.length === 2 ? 0 : 1);
  if (shelters.length) {
    assert.ok(Math.abs(weather.exposureAt(-1.95, 0, 0) - 0.5) < 1e-12);
    assert.equal(weather.exposureAt(1.99, 0, 0) === 0, shelters.length === 2);
  }
  weather.restore();
  assert.equal(ground.material, material);
}
assert.equal(programs.size, 3);
for (const join of [2, 1.97, 1.5]) {
  const w = createSurfaceWeather({ shelters: [roof, { ...porch, minX: join }] });
  for (const x of [1.95, 1.99, 2, 2.01, 2.05]) assert.equal(w.exposureAt(x, 0, 0), 0, 'dry joint');
}
const frame = K.group();
const moving = createSurfaceWeather({ shelters: [roof], shelterFrame: frame });
frame.position.set(4, 2, 1);
frame.rotation.y = Math.PI / 2;
moving.set({ wetness: 1 });
assert.equal(moving.exposureAt(4, 3, 2.5), 0);
assert.equal(moving.exposureAt(5.5, 3, 1), 1);
assert.equal(moving.exposureAt(4, 4.5, 1), 1);
const hard = createSurfaceWeather({ shelters: [roof], feather: 0 });
assert.equal(hard.exposureAt(2, 0, 0), 0);
assert.equal(hard.exposureAt(2.001, 0, 0), 1);
assert.throws(() => hard.exposureAt(0, NaN, 0), RangeError);
for (const opts of [
  { shelters: Array(SHELTER_SLOTS + 1).fill(roof) }, { shelters: [{}] }, { shelters: null },
  { shelters: [{ ...roof, y: NaN }] }, { shelters: [{ ...roof, minZ: 1 }] }, { feather: -1 },
]) assert.throws(() => createSurfaceWeather(opts), RangeError);
const stops = createSurfaceWeather({ feather: 0, shelters: [
  { ...roof, minX: -3, maxX: -1 / 3 }, { ...roof, minX: 1 / 3, maxX: 4 },
] });
for (const preset of ['drizzle', 'steady_rain', 'downpour']) {
  const weather = createWeather({ timeline: { preset }, duration: 5 });
  const wet = weather.wetnessAlong(t => stops.exposureAt(t - 2, 0, 0));
  const samples = [0, 1, 2, 2.4, 3, 5].map(wet);
  assert.equal(samples[1], 0);
  assert.ok(samples[3] > samples[2] && samples[2] > 0);
  assert.ok(samples[4] > 0 && samples[4] < samples[3], 'damp after reaching shelter');
  assert.deepEqual([5, 3, 2.4, 2, 1, 0].map(wet), samples.reverse());
  assert.throws(() => weather.wetnessAlong(() => NaN), RangeError);
}
const street = createGasLitStreetSetting(K, K.group());
const awning = street.getObjectByName(street.name + '.shopAwning');
const rain = street.getObjectByName(street.name + '.streetRain');
const surface = awning.userData.info.rainSurface;
let tested = 0;
for (const t of [1, 2.3, 4.7]) {
  rain.userData.api.update(t, { rate: 60 });
  const { streaks, rings } = rain.userData.info.batches;
  for (const batch of [streaks, rings]) {
    for (let i = 0; i < batch.count; i++) {
      const p = new THREE.Vector3().fromArray(batch.buffers.iPos.array, 3 * i).sub(awning.position);
      if (p.x < surface.minX || p.x > surface.maxX || p.z < surface.minZ || p.z > surface.maxZ) continue;
      const u = (p.z - surface.minZ) / (surface.maxZ - surface.minZ);
      assert.ok(p.y >= surface.y + u * (surface.yEnd - surface.y) - 1e-5, 'rain under the sloped canopy');
      tested++;
    }
  }
}
assert.ok(tested > 0);
console.log('PASS shelter coverage, joined roofs, moving wetness and', tested, 'awning samples');
