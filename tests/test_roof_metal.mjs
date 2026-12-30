import assert from 'node:assert/strict';
import { createAtelier } from '../src/core/atelier.js';
import { createFerryPier } from '../src/library/ferry_pier.js';
import { createRoofMetal } from '../src/library/roof_metal.js';

const K = createAtelier('night_study', { pbr: true });
const { T } = K;
const channels = ['map', 'roughnessMap', 'normalMap'];
const copper = { width: 16.9, depth: 3.7, seed: 17, finish: 'verdigris' };
const zinc = { width: 26.4, depth: 75.6, seed: 155, finish: 'zinc' };
for (const bad of [{ width: 0 }, { depth: Infinity }, { depth: -1 }, { finish: 'rust' }])
  assert.throws(() => createRoofMetal(K, { ...copper, ...bad }), RangeError);
assert.throws(() => createRoofMetal(K, { ...copper, seed: NaN }), TypeError);

for (const spec of [copper, zinc]) {
  const options = { ...spec, width: 2, depth: 1 };
  const a = createRoofMetal(K, options), b = createRoofMetal(K, options);
  const c = createRoofMetal(K, { ...options, seed: options.seed + 1 });
  for (const key of channels) {
    assert.deepEqual(a[key].image.data, b[key].image.data);
    assert.notDeepEqual(a[key].image.data, c[key].image.data);
  }
}

function checkField(material, { width, depth, finish }) {
  const { width: w, height: h, data } = material.map.image;
  const orm = material.roughnessMap.image.data, normals = material.normalMap.image.data;
  assert.equal(material.roughnessMap, material.metalnessMap);
  assert.equal(material.color.getHex(), 0xffffff);
  assert.equal(material.roughness, 1);
  assert.equal(material.metalness, 1);
  for (const key of channels) {
    const map = material[key];
    assert.equal(map.colorSpace, key === 'map' ? T.SRGBColorSpace : T.NoColorSpace);
    assert.equal(map.wrapS, T.ClampToEdgeWrapping);
    assert.equal(map.wrapT, T.ClampToEdgeWrapping);
    assert.deepEqual(map.repeat.toArray(), [1, 1]);
    assert.deepEqual([map.image.width, map.image.height], [w, h]);
    assert.ok(map.generateMipmaps && map.minFilter === T.LinearMipmapLinearFilter);
  }
  let sum = 0, squares = 0, glints = 0, green = 0;
  for (let k = 0; k < data.length; k += 4) {
    const r = data[k], g = data[k+1], b = data[k+2];
    sum += g;
    squares += g*g;
    assert.ok(Math.min(r, g, b) > 60 && normals[k+2] >= 240, 'no black cells or sharp dents');
    if (finish === 'zinc') {
      assert.ok(b > r && b - r < 18 && g > r && g < b, 'cool silver grey');
    } else if (g > b && b > r) {
      green++;
    } else if (r > g) {
      glints++;
      assert.ok(r > b && orm[k+1] < 150 && orm[k+2] > 80, 'smoother exposed copper');
    }
  }
  const mean = sum / (w*h), deviation = Math.sqrt(squares / (w*h) - mean*mean);
  assert.ok(deviation > 3 && deviation < 12, 'gentle tone variation');
  if (finish === 'verdigris') {
    assert.ok(mean > 120 && mean < 160 && glints > 0 && green > 0.95*w*h);
  } else assert.ok(mean > 155 && mean < 200);

  // Compare equal physical distances across and along the fall. A repeat at
  // the old 60 cm tile period would collapse the difference on that axis.
  function difference(dx, dz) {
    const x = Math.round(dx*w/width), z = Math.round(dz*h/depth);
    let total = 0;
    for (let j = 0; j < h-z; j++) for (let i = 0; i < w-x; i++) {
      const k = 4*(j*w + i) + 1;
      total += Math.abs(data[k] - data[k + 4*(z*w + x)]);
    }
    return total / ((w-x)*(h-z));
  }
  const u = difference(0.1, 0), v = difference(0, 0.1);
  assert.ok(width > depth ? u > 1.3*v : v > 1.3*u, 'runoff direction');
  assert.ok(difference(0.6, 0) > u && difference(0, 0.6) > v, 'no tile repeat');
  assert.ok(difference(2.05, 0) > 1.5*u && difference(0, 2.05) > 1.5*v, 'multi-bay variation');

  // Normals should point down the local relief gradient on both axes.
  for (const axis of [0, 1]) {
    const stride = axis ? 4*w : 4;
    let dot = 0, slope2 = 0, relief2 = 0;
    for (let j = 1; j < h-1; j++) for (let i = 1; i < w-1; i++) {
      const k = 4*(j*w + i);
      const slope = normals[k+axis] - 127.5;
      const relief = orm[k+1-stride] - orm[k+1+stride];
      dot += slope*relief;
      slope2 += slope*slope;
      relief2 += relief*relief;
    }
    assert.ok(dot > 0.3*Math.sqrt(slope2*relief2), 'aligned roughness and normal map');
  }
}

const stock = K.m.verdigris;
const pier = createFerryPier(K, null, { x: 5, yaw: 0.75 });
const canopy = pier.getObjectByName('canopy'), metal = canopy.getObjectByName('barrelCanopy').material;
assert.notEqual(metal, stock);
assert.equal(pier.getObjectByName('bayFlashing').material, stock);
assert.equal(stock.map.wrapS, T.RepeatWrapping);
for (const name of ['standingSeams', 'vaultSeams']) assert.equal(canopy.getObjectByName(name).material, metal);
const parts = canopy.children.filter(o => o.material === metal);
assert.equal(parts.filter(o => o.geometry.type === 'BoxGeometry').length, 2);
const bounds = new T.Box3();
for (const mesh of parts) {
  mesh.updateMatrix();
  const { position } = mesh.geometry.attributes;
  for (let i = 0; i < position.count; i++) bounds.expandByPoint(K.V().fromBufferAttribute(position, i).applyMatrix4(mesh.matrix));
}
const { x: width, z: depth } = bounds.getSize(K.V());
for (const mesh of parts) {
  const { position, uv } = mesh.geometry.attributes;
  for (let i = 0; i < uv.count; i++) {
    const p = K.V().fromBufferAttribute(position, i).applyMatrix4(mesh.matrix);
    assert.ok(Math.abs(uv.getX(i)*width + bounds.min.x - p.x) < 1e-5);
    assert.ok(Math.abs(uv.getY(i)*depth + bounds.min.z - p.z) < 1e-5);
  }
}
checkField(metal, { ...copper, width, depth });
checkField(createRoofMetal(K, zinc), zinc);
console.log('PASS seeded roof metals, shared canopy projection, directional weathering and relief');
