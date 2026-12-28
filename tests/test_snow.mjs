import assert from 'node:assert/strict';
import { core, library as L, kinematics as P } from 'nengine';

const K = core.createAtelier('night_study');
const root = new core.THREE.Group();
const sum = (a) => a.reduce((x, y) => x + y, 0);
const near = (a, b, eps = 1e-12) => assert.ok(Math.abs(a - b) < eps, `${a} differs from ${b}`);
const bounds = { x0: -2, x1: 2, z0: -1, z1: 1, step: 0.5 };
const ridge = L.createField(bounds, (x) => x === -1 ? 1 : 0);
const cover = (opts) => L.createSnowCover(K, root, { field: ridge, ...opts }).userData;

// Full shadow, penumbra and open sky on a cross-section through the ridge.
const { api, info } = cover({ drift: [1, 0], depth: 0.1 });
const mid = 2 * (ridge.nx + 1);
assert.equal(info.exposure[mid + 3], 0);
assert.ok(info.exposure[mid + 4] > 0 && info.exposure[mid + 4] < 1);
assert.equal(info.exposure[mid + 5], 1);
assert.equal(cover({ drift: [-1, 0] }).info.exposure[mid + 3], 1);
near(sum(info.depth), sum(info.exposure) * 0.1);
assert.ok(info.depth[mid + 2] < 0.001 && info.depth[mid + 3] > 0);
const saved = info.depth.slice();
api.setDepth(0);
assert.equal(info.mesh.visible, false);
assert.equal(api.heightAt(-1, 0), 1);
api.setDepth(0.1);
assert.deepEqual(info.depth, saved);
assert.equal(api.heightAt(3, 0), -Infinity);
const ray = new core.THREE.Raycaster(new core.THREE.Vector3(-0.75, 2, 0.1), new core.THREE.Vector3(0, -1, 0));
near(ray.intersectObject(info.mesh)[0].point.y, api.heightAt(-0.75, 0.1), 1e-6);

// A rectangular cell permits a larger drop along Z. No flux crosses the edges.
const flat = L.createField({ ...bounds, step: [0.5, 1] }, () => 0);
const deposit = new Float64Array(flat.h.length);
const centre = (deposit.length - 1) / 2;
deposit[centre] = 0.75;
const layer = cover({ field: flat, depth: deposit, repose: 45, iterations: 1 }).info.depth;
assert.ok(layer[centre - 1] > 0);
assert.equal(layer[centre - 1], layer[centre + 1]);
assert.equal(layer[centre + flat.nx + 1], 0);
for (const iterations of [0, 1, 64]) {
  const snow = cover({ field: flat, depth: deposit, iterations, repose: 0 }).info.depth;
  assert.ok(snow.every((v) => v >= 0));
  near(sum(snow), 0.75);
}
assert.equal(deposit[centre], 0.75);
assert.ok(flat.h.every((h) => h === 0));

const patch = L.createField({ x0: -1, x1: 1, z0: -1, z1: 1, step: .02 }, () => 0);
const prints = cover({ field: patch, depth: .022, iterations: 0 }).api;
const strike = { time: .1, x: 0, z: 0 };
prints.setFootfalls([{ ...strike, time: .3 }, strike, { ...strike, x: .6, surface: 'tile' }]);
for (const t of [.1, .2, .8, 0, .2]) {
  prints.setTime(t);
  near(prints.heightAt(0, 0), t >= .2 ? 0 : .022);
  near(prints.heightAt(.6, 0), .022);
}
assert.ok(prints.heightAt(.1, .04) > .022);
prints.setDepth(.05);
near(prints.heightAt(0, 0), .023);
assert.throws(() => prints.setFootfalls([{ ...strike, scale: -2 }]), RangeError);
assert.throws(() => prints.setTime(NaN), RangeError);
prints.setFootfalls([]);
near(prints.heightAt(0, 0), .05);
assert.ok(patch.h.every(h => h === 0));

const weather = core.createWeather({ timeline: [
  { preset: 'snowfall', wind: 0 }, { at: 1, glide: 0.5, wind: 2, toward: 90 },
] });
const flakes = (opts) => L.createSnowfall(K, root, { capacity: 150, surface: api.heightAt, ...opts }).userData;
function sample(snow, t, wind = weather.wind) {
  snow.api.update(t, { intensity: 1, wind });
  const b = snow.info.batches.flakes;
  return b.buffers.iPos.array.slice(0, 3 * b.count);
}
const snow = flakes({ seed: 7 });
const first = sample(snow, 3);
assert.ok(first.length > 90);
for (let i = 0; i < first.length; i += 3) {
  assert.ok(first[i + 1] > Math.max(0, api.heightAt(first[i], first[i + 2])));
}
sample(snow, 12);
sample(snow, -2);
assert.deepEqual(sample(snow, 3), first);
assert.deepEqual(sample(flakes({ seed: 7 }), 3), first);
assert.notDeepEqual(sample(flakes({ seed: 8 }), 3), first);
const calm = P.createWindField({ speed: 0 });
assert.deepEqual(sample(snow, 0), sample(snow, 0, calm));
assert.notDeepEqual(sample(snow, 3, calm), first);

// In still air two flakes sway independently while falling at their own speed.
const pair = flakes({ seed: 7, capacity: 2, surface: () => 0 });
const a = sample(pair, 2, calm), b = sample(pair, 2.125, calm);
assert.equal(a.length, 6);
assert.equal(b.length, 6);
for (const i of [0, 1]) {
  near(a[3 * i + 1] - b[3 * i + 1], pair.info.fallSpeed(i) * 0.125, 1e-6);
  assert.ok(Math.abs(a[3 * i] - b[3 * i]) > 0.001);
}
assert.ok((a[2] - b[2]) * (a[5] - b[5]) < 0);

// A moving receiver briefly intercepts every flake in the air. Only new
// emissions can be visible afterwards, even when seeking directly to t=3.
const caught = sample(flakes({ surface: (x, z, t) => t >= 2 && t <= 2.5 ? 6 : -Infinity }), 3);
assert.ok(caught.length > 0 && caught.length < first.length);
for (let i = 1; i < caught.length; i += 3) assert.ok(caught[i] > 5);
assert.equal(sample(flakes({ surface: () => 6 }), 3).length, 0);

for (const opts of [{ field: null }, { field: L.createField(bounds, () => NaN) }, { repose: 90 },
  { depth: -1 }, { drift: [1, NaN] }, { iterations: 0.5 }, { steps: 0 }, { spread: -1 }]) {
  assert.throws(() => cover(opts), RangeError);
}
for (const amount of [NaN, Infinity, [0], new Array(saved.length), saved.map(() => -1)]) {
  assert.throws(() => api.setDepth(amount), RangeError);
  assert.deepEqual(info.depth, saved);
}
for (const opts of [{ surface: 1 }, { collisionStep: 0 }, { collisionStep: Infinity }, { seed: NaN }, { capacity: 0 }, { type: 'constructor' }]) {
  assert.throws(() => flakes(opts), RangeError);
}
assert.throws(() => sample(flakes({ surface: () => NaN }), 3), RangeError);
assert.throws(() => snow.api.update(0, { intensity: Infinity }), RangeError);
console.log('pass  snow exposure, redistribution, mesh, collision, seeks and invalid inputs');
