import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { createAtelier, THREE } from '../src/core/index.js';
import { createSeaField, createSeaSurface, SEA_PRESETS } from '../src/library/sea_surface.js';

const near = (x, y, tol = 1e-8) => assert.ok(Math.abs(x - y) <= tol, `${x} differs from ${y}`);
const swell = { height: 0.26, wavelength: 6, toward: 0 };

function testOrbit() {
  const flat = createSeaField({ wind: 0, swell: null });
  const calm = flat.sampleAt(0.5, -3, 2);
  assert.deepEqual(calm.position, [0.5, 0, -3]);
  assert.equal(calm.foam, 0);
  assert.deepEqual(calm.velocity, [0, 0, 0]);
  for (const depth of [0.8, 3, 40]) {
    const f = createSeaField({ depth, wind: 0, swell, choppiness: 1 });
    const k = 2 * Math.PI / swell.wavelength;
    const omega = Math.sqrt((9.81 * k + 7.28e-5 * k ** 3) * Math.tanh(k * depth));
    const a = swell.height / 2;
    const p = f.particleAt(0, 0, 0);
    near(p.position[2], a);
    near(p.velocity[1], -a * omega);
    near(f.heightAt(0, a, 0), 0);
    const crest = f.sampleAt(0, 1.5, 0);
    near(crest.height, a);
    near(crest.normal[1], 1);
    near(crest.velocity[2], a * omega);
    near(f.heightAt(0, 3, Math.PI / (2 * omega)), a);
    near(f.heightAt(0, 1.5, Math.PI / omega), -a);
  }
  const cross = createSeaField({ wind: 0, swell: { ...swell, toward: 90 } });
  near(cross.heightAt(1.5, -7, 0), swell.height / 2);
}

function testInversion() {
  const dt = 1e-5;
  for (const opts of [{}, { preset: 'ocean' }, { preset: 'ocean', shore: { depth: 0.16, slope: 0.12 } }]) {
    const field = createSeaField(opts);
    const { heightAt, sampleAt, particleAt } = field;
    for (const [u, v, t] of [[-1.2, -4.1, -2.2], [1, 0.5, 1.72], [0.48, 8.52, 2.33]]) {
      const p = particleAt(u, v, t);
      const [x, y, z] = p.position;
      const s = sampleAt(x, z, t);
      near(s.height, y);
      near(Math.hypot(...s.normal), 1);
      const diff = fn => (fn(dt) - fn(-dt)) / (2 * dt);
      near(s.slope[0], diff(q => heightAt(x + q, z, t)), 2e-6);
      near(s.slope[1], diff(q => heightAt(x, z + q, t)), 2e-6);
      near(s.heightRate, diff(q => heightAt(x, z, t + q)), 2e-6);
      near(s.normal[0] + s.slope[0] * s.normal[1], 0);
      near(s.normal[2] + s.slope[1] * s.normal[1], 0);
      for (let j = 0; j < 3; j++) near(s.velocity[j], diff(q => particleAt(u, v, t + q).position[j]), 2e-6);
      sampleAt(3, 6, 19);
      assert.deepEqual(sampleAt(x, z, t), s);
    }
  }
}

function testWindAndChop() {
  const opts = { preset: 'ocean', seed: 17, wind: 9, fetch: 30000, swell: null };
  const field = createSeaField(opts);
  const smooth = createSeaField({ ...opts, choppiness: 0 });
  const point = [0.6, -0.8, 1.7];
  const p = field.particleAt(...point);
  const q = smooth.sampleAt(...point);
  assert.deepEqual(p, createSeaField(opts).particleAt(...point));
  assert.notEqual(p.height, createSeaField({ ...opts, seed: 18 }).particleAt(...point).height);
  assert.notEqual(p.height, createSeaField({ ...opts, toward: -60 }).particleAt(...point).height);
  assert.ok(createSeaField({ ...opts, fetch: 80 }).info.amplitude < field.info.amplitude);
  near(p.height, q.height);
  near(q.velocity[0], 0);
  near(q.velocity[2], 0);
  assert.ok(Math.hypot(p.velocity[0], p.velocity[2]) > 0.01);
  const steep = createSeaField({ wind: 0, choppiness: 3, swell: { height: 2, wavelength: 3, toward: 0 } });
  for (let i = 0; i < 100; i++) {
    const a = steep.particleAt(0, i * 0.03, 0);
    assert.ok(a.jacobian > 0 && a.normal[1] > 0);
    near(steep.heightAt(0, a.position[2], 0), a.height);
  }
}

function testBreaking() {
  const opts = { wind: 0, swell, depth: 2, length: 20, shore: { depth: 0.12, slope: 0.12 } };
  const f = createSeaField(opts);
  const dry = createSeaField({ ...opts, foam: 0 });
  const period = 2 * Math.PI / f.info.waves[0].omega;
  const peaks = [];
  for (const z of [-9, 6.4, 9.8]) {
    let high = 0, foam = 0, steepness = 0;
    for (let j = 0; j < 128; j++) {
      const t = period * j / 128;
      const p = f.particleAt(0, z, t);
      assert.ok(p.jacobian > 0 && p.normal[1] > 0);
      assert.ok(Math.abs(p.height) <= 0.39 * f.depthAt(0, z) + 1e-8);
      assert.ok(p.foam >= 0 && p.foam <= 1);
      if (p.height < 0) assert.equal(p.foam, 0);
      assert.equal(dry.particleAt(0, z, t).foam, 0);
      high = Math.max(high, p.height);
      foam = Math.max(foam, p.foam);
      steepness = Math.max(steepness, Math.abs(p.slope[1]));
      near(f.particleAt(0, z, t + period).height, p.height);
    }
    peaks.push({ high, foam, steepness });
  }
  assert.ok(peaks[1].steepness > peaks[0].steepness);
  assert.ok(peaks[2].high < peaks[0].high);
  assert.equal(peaks[0].foam, 0);
  assert.ok(peaks[2].foam > 0.85);
}

function testMesh() {
  const K = createAtelier('night_study'), root = new THREE.Group();
  for (const opts of [{ preset: 'unknown' }, { cell: 0 }, { wind: NaN }, { depth: -1 }, { shore: { depth: -1 } },
    { swell: { height: 1, wavelength: 0 } }, { foam: -1 }, { choppiness: Infinity }]) {
    assert.throws(() => createSeaSurface(K, root, opts), RangeError);
  }
  assert.equal(root.children.length, 0);
  for (const preset of Object.keys(SEA_PRESETS)) {
    const g = createSeaSurface(K, root, { preset, width: 7, length: 5, cell: 0.14, x: 8, y: 1.2, yaw: 0.9 });
    const { api } = g.userData, mesh = g.children[0];
    const { material, geometry } = mesh;
    assert.ok(material.isMeshPhysicalMaterial && mesh.receiveShadow && !mesh.castShadow);
    near(material.ior, 1.333);
    const shader = { ...THREE.ShaderLib.physical, uniforms: {} };
    material.onBeforeCompile(shader);
    assert.ok(shader.vertexShader.includes('vSea = vec3(uv, aFoam)'));
    assert.ok(shader.fragmentShader.includes('roughnessFactor = mix'));
    assert.ok(shader.fragmentShader.includes('outgoingLight += (sky - totalDiffuse)'));
    const { position, normal, aFoam } = geometry.attributes;
    const snapshot = () => [position, normal, aFoam, geometry.attributes.color].map(attr => attr.array.slice());
    api.update(1.7);
    const first = snapshot(), phase = shader.uniforms.seaPhase.value.clone();
    for (let i = 0; i < position.count; i += 13) {
      const x = position.getX(i), z = position.getZ(i);
      const s = api.sampleAt(x, z);
      near(s.height, position.getY(i), 1e-6);
      near(api.heightAt(x, z, 1.7), s.height);
      near(s.foam, aFoam.getX(i), 2e-6);
      near(s.normal[1], normal.getY(i), 1e-6);
      assert.ok(geometry.boundingBox.containsPoint(new THREE.Vector3().fromBufferAttribute(position, i)));
    }
    api.setTime(-3.2);
    assert.notDeepEqual(first[0], position.array);
    api.update(4.5, { tones: { zenith: [0.3, 0.4, 0.5], horizon: [0.6, 0.7, 0.8] } });
    assert.deepEqual(shader.uniforms.seaZenith.value.toArray(), [0.3, 0.4, 0.5]);
    api.setTime(1.7);
    assert.deepEqual(snapshot(), first);
    assert.deepEqual(shader.uniforms.seaPhase.value, phase);
    assert.throws(() => api.setTime(NaN), RangeError);
    assert.throws(() => api.heightAt(NaN, 0), RangeError);
  }
}

export function runSeaSurfaceTests() {
  for (const test of [testOrbit, testInversion, testWindAndChop, testBreaking, testMesh]) {
    test();
    console.log('pass  sea surface', test.name);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) runSeaSurfaceTests();
