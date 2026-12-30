import assert from 'node:assert/strict';
import { THREE as T, applyAssemblyUVs, createAtelier } from 'nengine/core';

const K = createAtelier(), board = new T.BoxGeometry(1, 0.1, 0.6);
const original = board.attributes.uv.array.slice();
for (const [angle, width, scale] of [[0, 1, 1], [0.43, 0.75, 2.5], [-1.1, 1.7, 0.6]]) {
  const group = K.group();
  group.position.set(0.3, 0.6, -2);
  group.rotation.y = angle;
  const a = K.mesh(group, board, K.m.walnut, -width / 2, 0, 0);
  const b = K.mesh(group, board, K.m.walnut, width / 2, 0, 0);
  a.scale.x = b.scale.x = width;
  b.rotation.y = Math.PI;
  for (const part of [a, b]) applyAssemblyUVs(part, group, scale);
  assert.deepEqual(board.attributes.uv.array, original, 'unrelated instances are unchanged');
  function top(mesh) {
    const { position: p, uv, normal } = mesh.geometry.attributes;
    const edge = [];
    for (let i = 0; i < p.count; i++) {
      if (normal.getY(i) < 0.99) continue;
      const v = K.V().fromBufferAttribute(p, i).applyMatrix4(mesh.matrix);
      assert.ok(Math.abs(uv.getX(i) * scale - v.x) < 1e-6 && Math.abs(uv.getY(i) * scale - v.z) < 1e-6,
        'wrong scale or phase');
      if (Math.abs(v.x) < 1e-6) edge.push(uv.getY(i));
    }
    return edge.sort((a, b) => a - b);
  }
  const edge = top(a);
  assert.equal(edge.length, 2);
  assert.deepEqual(edge, top(b));
  group.position.x += 1.5;
  group.rotation.y += 0.9;
  group.updateMatrixWorld(true);
  assert.deepEqual(edge, top(b));
  b.geometry.attributes.uv.array.fill(0);
  assert.throws(() => top(b), /wrong scale or phase/);
  assert.throws(() => applyAssemblyUVs(a, group, 0), RangeError);
}
console.log('PASS assembly coordinates at shared edges, rotated parts and shared geometry');
