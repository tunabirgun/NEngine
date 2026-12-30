import assert from 'node:assert/strict';
import {
  THREE as T, createAtelier, createPBRMaterial, PBR_FINISHES, createSurfaceWeather, steadyVertexColors,
} from 'nengine/core';
import { createRoundTable } from 'nengine/library';

const standard = createAtelier();
const K = createAtelier(undefined, { pbr: true });
const other = createAtelier('archival_paper', { pbr: true });
assert.equal(standard.m.oak.type, 'MeshStandardMaterial');
assert.equal(standard.m.oak.roughness, 0.56);
assert.equal(standard.m.oak.normalMap, null);
assert.ok(!('oakNormal' in standard.tex));
assert.ok(!('pine' in K.tex), 'extended stock stays lazy');
assert.throws(() => createAtelier(undefined, { pbr: 'on' }), TypeError);
for (const [key, preset] of Object.entries(PBR_FINISHES)) {
  assert.ok(Object.isFrozen(preset));
  const m = K.m[key];
  assert.ok(m.isMeshPhysicalMaterial && m.isMeshStandardMaterial, key);
  assert.equal(m.name, key);
  assert.equal(m, K.m[key]);
  assert.notEqual(m, other.m[key]);
  if (m.map) assert.equal(m.map.colorSpace, T.SRGBColorSpace);
  for (const slot of ['normalMap', 'roughnessMap', 'aoMap', 'metalnessMap', 'clearcoatMap']) {
    const map = m[slot];
    if (!map) continue;
    assert.equal(map.colorSpace, T.NoColorSpace);
    assert.deepEqual(map.repeat, m.map.repeat);
    assert.notEqual(map, other.m[key][slot]);
    assert.deepEqual(map.image.data, other.m[key][slot].image.data);
  }
  if (!m.normalMap) continue;
  const normals = m.normalMap.image.data;
  let variation = false;
  for (let i = 0; i < normals.length; i += 4) {
    const x = normals[i] / 127.5 - 1, y = normals[i + 1] / 127.5 - 1, z = normals[i + 2] / 127.5 - 1;
    assert.ok(z > 0 && Math.abs(Math.hypot(x, y, z) - 1) < 0.008, key);
    variation ||= Math.abs(x) + Math.abs(y) > 0.015;
  }
  assert.ok(variation, key);
}
assert.notDeepEqual(K.tex.oak.image.data, other.tex.oak.image.data, 'theme still controls wood colour');
assert.ok(K.m.stainless.anisotropy > 0 && K.m.velvet.sheen > K.m.linen.sheen);
assert.equal(K.m.gold.emissive.getHex(), 0);
assert.equal(K.m.wetSlate.clearcoatMap, K.m.wetSlate.roughnessMap);
assert.equal(K.m.tile.aoMap, K.m.tile.roughnessMap);
const { data: tile, width } = K.m.tile.clearcoatMap.image;
const inside = (16 * width + 16) * 4;
assert.ok(tile[0] < tile[inside] && tile[1] > tile[inside + 1], 'grout is recessed, matte and unglazed');
const copper = K.m.copper.metalnessMap.image.data;
const oxide = copper.findIndex((n, i) => i % 4 === 2 && n === 0);
const clean = copper.findIndex((n, i) => i % 4 === 2 && n === 255);
assert.ok(oxide >= 0 && clean >= 0 && copper[oxide - 1] > copper[clean - 1]);
assert.ok(K.m.copper.map.image.data[oxide - 2] < K.m.copper.map.image.data[clean - 2]);

// Standalone materials borrow input textures. Packed channels use absolute values.
const map = new T.Texture(), ormMap = new T.Texture(), normalMap = new T.Texture();
map.colorSpace = T.SRGBColorSpace;
const options = Object.freeze({ map, ormMap, normalMap });
const standalone = createPBRMaterial('oak', options);
assert.equal(standalone.color.getHex(), 0xffffff);
assert.equal(standalone.map, map);
assert.equal(standalone.normalMap, normalMap);
for (const key of ['aoMap', 'roughnessMap', 'metalnessMap']) assert.equal(standalone[key], ormMap);
assert.equal(standalone.roughness, 1);
assert.equal(standalone.metalness, 1);
const custom = createPBRMaterial('oak', { ...options, roughnessMap: normalMap, aoMap: null, metalness: 0 });
assert.notEqual(standalone, custom);
assert.equal(custom.roughnessMap, normalMap);
assert.equal(custom.aoMap, null);
assert.equal(custom.metalness, 0);
const emissiveMap = new T.Texture();
emissiveMap.colorSpace = T.LinearSRGBColorSpace;
assert.equal(createPBRMaterial('tile', { emissiveMap }).emissive.getHex(), 0xffffff);
for (const texture of [map, ormMap, normalMap]) texture.addEventListener('dispose', () => assert.fail('borrowed map'));
standalone.dispose();
for (const bad of [{ normalMap: map }, { map: ormMap }, { ormMap: map }, { roughnessMap: {} }])
  assert.throws(() => createPBRMaterial('oak', bad), TypeError);
assert.equal(map.colorSpace, T.SRGBColorSpace);
assert.equal(ormMap.colorSpace, T.NoColorSpace);
for (const bad of [{ roughness: -1 }, { metalness: NaN }, { ior: 0 }, { sheen: 2 }])
  assert.throws(() => createPBRMaterial('linen', bad), RangeError);
assert.throws(() => createPBRMaterial('constructor'), RangeError);

const root = K.group();
createRoundTable(K, root, { wood: 'walnut', metal: 'stainless' });
const result = K.bakeStaticGroup(root);
assert.ok(result.bakedMeshes < result.sourceMeshes);
const batched = new Set();
root.traverse(o => { if (o.isMesh) batched.add(o.material); });
assert.ok(batched.has(K.m.walnut) && batched.has(K.m.stainless));
assert.equal(K.mat('#112233'), K.mat('#112233'));
assert.notEqual(K.mat('#112233'), K.mat('#112233', 0.68, 0.02, { unique: true }));

const fabric = steadyVertexColors(createPBRMaterial('woolTwill', { vertexColors: true, normalMap }));
const patch = K.box(root, fabric, 0, 1, 0, 0.1);
const weather = createSurfaceWeather();
weather.apply(root);
assert.notEqual(patch.material, fabric);
assert.equal(patch.material.sheen, fabric.sheen);
assert.equal(patch.material.normalMap, normalMap);
const shader = { ...T.ShaderLib.physical, uniforms: {} };
patch.material.onBeforeCompile(shader);
assert.ok(shader.uniforms.uWxState && shader.fragmentShader.includes('centroid varying'));
weather.restore();
assert.equal(patch.material, fabric);
console.log('PASS physical catalogue finishes, map channels, texture ownership, batching and weather');
