import assert from 'node:assert/strict';
import { THREE as T, createAtelier, createPBRMaterial } from 'nengine/core';
import { CRAFTED_SURFACES } from '../src/core/crafted_surfaces.js';

const plain = createAtelier();
const night = createAtelier('night_study', { pbr: true });
const paper = createAtelier('archival_paper', { pbr: true });
const units = {
  travertine: [0.96, 0.48], terracotta: [0.66, 0.4], flutedGlass: [0.192, 0.096],
  herringboneOak: [0.7 * Math.SQRT2, 0.7 * Math.SQRT2], verdigris: [0.6, 0.6], zellige: [0.5, 0.5],
};
const visible = (object, key) => Object.prototype.propertyIsEnumerable.call(object, key);
for (const [name, tile] of Object.entries(units)) {
  assert.ok(!visible(night.m, name) && !visible(night.tex, name));
  const normal = night.tex[name + 'Normal'];
  assert.ok(!visible(night.m, name), 'texture access must not create a material');
  const m = night.m[name];
  const standard = plain.m[name];
  const light = paper.m[name];
  assert.ok(visible(night.m, name) && visible(night.tex, name));
  assert.equal(m, night.m[name]);
  assert.equal(m.name, name);
  assert.equal(m.normalMap, normal);
  assert.equal(m.map, night.tex[name]);
  assert.equal(m.aoMap, night.tex[name + 'ORM']);
  assert.equal(m.metalnessMap, m.roughnessMap);
  assert.equal(m.roughnessMap, m.aoMap);
  assert.ok(m.isMeshPhysicalMaterial && createPBRMaterial(name).isMeshPhysicalMaterial);
  assert.equal(standard.type, 'MeshStandardMaterial');
  for (const channel of ['map', 'normalMap', 'roughnessMap']) {
    const map = m[channel];
    assert.equal(map.colorSpace, channel === 'map' ? T.SRGBColorSpace : T.NoColorSpace);
    assert.equal(map.wrapS, T.RepeatWrapping);
    assert.equal(map.wrapT, T.RepeatWrapping);
    assert.deepEqual(map.repeat.toArray(), tile.map(n => 1 / n));
    assert.deepEqual(map.image.data, standard[channel].image.data);
    assert.notEqual(map, light[channel]);
    if (channel === 'map') assert.notDeepEqual(map.image.data, light[channel].image.data);
    else assert.deepEqual(map.image.data, light[channel].image.data);
  }

  // A changing texture can still tile continuously. Compare the analytic fields
  // across whole periods including each height sample used for a border normal.
  const { sample } = CRAFTED_SURFACES[name];
  const { width: w, height: h, data } = normal.image;
  for (let i = 0; i < 39; i++) {
    const t = (i + 0.37) / 39;
    for (const [u,v] of [[0,t], [t,0], [-0.5/w,t], [t,-0.5/h], [0.5/w,t], [t,0.5/h]]) {
      const a = sample(u,v), b = sample(u + 1,v), c = sample(u,v + 1);
      for (const key of Object.keys(a))
        assert.ok(Math.abs(a[key] - b[key]) < 1e-6 && Math.abs(a[key] - c[key]) < 1e-6,
          `${name} ${key} discontinuity at ${u}, ${v}`);
    }
  }
  for (const [i,j] of [[0,0], [w-1,h-1], [0,Math.floor(h/3)], [Math.floor(w/3),0]]) {
    const mm = (x,y) => sample((x+0.5)/w, (y+0.5)/h).relief;
    const p = 4 * (j*w+i);
    const nx = (mm(i-1,j) - mm(i+1,j)) * w / (2000 * tile[0]);
    const ny = (mm(i,j-1) - mm(i,j+1)) * h / (2000 * tile[1]);
    assert.ok(Math.abs(nx - (data[p]-127.5)/(data[p+2]-127.5)) < 0.012);
    assert.ok(Math.abs(ny - (data[p+1]-127.5)/(data[p+2]-127.5)) < 0.012);
  }
}

const panel = night.box(null, night.m.flutedGlass, 0, 0, 0, 0.55, 1.55, 0.006);
night.applyShadowDefaults(panel);
assert.ok(!panel.castShadow && panel.material.transmission > 0 && !plain.m.flutedGlass.depthWrite);
const reeds = panel.material.normalMap.image;
const pitch = reeds.width / 16;
for (let i = 0; i < reeds.width; i++)
  assert.equal(reeds.data[4*i], reeds.data[4*(i % pitch)]);

// No extra grooves where a long oak block crosses internal grid lines.
const block = (p,q) => CRAFTED_SURFACES.herringboneOak.sample((p-q)/20, (p+q)/20).ao;
for (let i = 1; i < 5; i++) {
  assert.equal(block(i,0.5), 1);
  assert.equal(block(9.5,i), 1);
}
assert.ok(block(5,0.5) < 0.8 && block(9.5,5) < 0.8);
const glaze = night.m.zellige.clearcoatMap.image.data;
const joint = glaze.findIndex((v, i) => i % 4 === 0 && v === 0);
assert.ok(joint >= 0 && glaze[joint+1] > 220, 'mortar is matte and unglazed');
const copper = night.m.verdigris.metalnessMap.image.data;
const oxide = copper.findIndex((v, i) => i % 4 === 2 && v === 0);
const exposed = copper.findIndex((v, i) => i % 4 === 2 && v === 255);
assert.ok(oxide >= 0 && exposed >= 0 && copper[oxide-1] > copper[exposed-1]);
console.log('PASS six lazy surfaces, metre scale, repeated fields, normal seams, palette and PBR channels');
