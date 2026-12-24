#!/usr/bin/env node
/**
 * NEngine Sweeping Verification Suite
 *
 * `planSweep()` and `auditSweep()` on three statures, with either hand lower, on a turned and a moving base, and on
 * the demo over its whole length. Each rule of the audit gets a planted fault.
 *
 * Run: node tests/test_sweeping.mjs
 */

import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from '../src/index.js';
import * as cleaning from '../src/library/cleaning.js';
import { createPaving } from '../src/library/streetscape/paving.js';
import createDemo, { SWEEPING_DEMO } from '../showcase/sweeping_scene.js';

const T = core.THREE;
let passed = 0;
let failed = 0;
function test(name, run) {
  try {
    const note = run();
    passed++;
    console.log(`  [PASS] ${name}${note ? `: ${note}` : ''}`);
  } catch (error) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${error.message.split('\n').slice(0, 6).join('\n         ')}`);
  }
}

const K = core.createAtelier();
function sweeper(height, options = {}) {
  const root = new T.Group();
  const figure = C.createFigure(K, root, { name: `Sweeper${height}`, height, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt' });
  const broom = L.createBroom(K, root, { fan: options.fan ?? 'straw', length: L.fitBroom(height) });
  const litter = L.createLitter(K, root, { count: 60, area: [-0.3, 0.4, 1.0, 1.1], y: options.y ?? 0 });
  const base = figure.restPose({ x: 0.3, y: options.y ?? 0, z: 0.1, yaw: options.yaw ?? 0 });
  return { figure, broom, litter, base, plan: C.planSweep(figure, base, { broom, litter, lower: options.lower ?? 0, bouts: [[1.2, 4], [9.4, 3]] }) };
}
const CASES = [[1.72, {}], [1.56, { lower: 1, fan: 'flat', yaw: 0.6 }], [1.88, { yaw: -1.1, y: 0.42 }]].map(([h, o]) => [`${h} m${o.lower ? ', left hand lower' : ''}${o.y ? ', on a step' : ''}`, sweeper(h, o)]);
const codes = (r) => r.violations.map((v) => v.code);

console.log('\nBroom and litter');
test('bristles give to the ground and come back to their shape', () => {
  const { broom } = CASES[0][1];
  const p = broom.children.find((o) => o.name.endsWith('.bristles')).geometry.attributes.position;
  broom.userData.api.settle([0, 1, 0, 1], 0);
  const free = Array.from(p.array);
  broom.userData.api.settle([0, 1, 0, -0.03], 0.05);
  let low = Infinity;
  for (let i = 0; i < p.count; i++) low = Math.min(low, p.getY(i));
  assert.ok(low >= 0.03 - 1e-6, `tips at ${low}`);
  broom.userData.api.settle([0, 1, 0, 1], 0);
  assert.deepEqual(Array.from(p.array), free);
  return `${p.count} points`;
});
test('tools refuse sizes that cannot work', () => {
  const g = new T.Group();
  for (const o of [{ length: 0.4 }, { fan: 'feather' }, { grips: [1.0, 0.95] }, { bristles: 1.2 }]) assert.throws(() => L.createBroom(K, g, o), RangeError);
  assert.throws(() => L.createLitter(K, g, { count: 0 }), RangeError);
  assert.throws(() => L.createLitter(K, g, { ground: 12 }), TypeError);
  for (const o of [{ width: 0.02 }, { depth: 0.02 }, { height: 0.5 }, { stick: 0.05 }]) assert.throws(() => cleaning.createDustpan(K, g, o), RangeError);
  assert.throws(() => cleaning.fitDustpan(0.2), RangeError);
  assert.throws(() => cleaning.fitDustpan(Number.NaN), RangeError);
  for (const h of [1.0, 1.70, 2.3]) {
    const len = L.fitBroom(h);
    assert.ok(Math.abs(len - 0.814 * h) < 1e-12);
    assert.ok(L.createBroom(K, g, { length: len }), `createBroom must accept fitBroom(${h})`);
  }
  const fig = C.createFigure(K, g, { name: 'FitCheck' });
  for (const bad of [undefined, fig.height, null, NaN, Infinity, '1.7', 0.8, 0.98, 0.99, 2.31]) {
    assert.throws(() => L.fitBroom(bad), RangeError, `fitBroom(${String(bad)}) should throw RangeError`);
  }
  return '12 tool refusals, 10 fitBroom refusals';
});
test('dustpan: closed solids, floor height, grip and fitDustpan across three statures', () => {
  assert.equal(cleaning.CLEANING_CATALOG.createDustpan, cleaning.createDustpan);
  const ray = new T.Raycaster();
  const origin = new T.Vector3();
  const down = new T.Vector3(0, -1, 0);
  let checkedFloors = 0;
  for (const height of [1.56, 1.66, 1.88]) {
    const root = new T.Group();
    const stick = cleaning.fitDustpan(height);
    const pan = cleaning.createDustpan(K, root, { name: `Pan_${height}`, stick });
    const info = pan.userData.info;
    assert.equal(info.kind, 'dustpan');
    assert.equal(info.stick, stick);
    assert.equal(typeof info.floor, 'function');
    const man = V.auditManifolds(pan);
    assert.ok(man.ok, `open/inverted dustpan parts: ${JSON.stringify({ open: man.open, inverted: man.inverted })}`);
    assert.ok(V.auditTransforms(pan).ok, 'dustpan transforms');
    pan.updateMatrixWorld(true);
    const box = new T.Box3().setFromObject(pan);
    assert.ok(Math.abs(box.min.y) < 1e-4, `lip bottom at ${(box.min.y * 1000).toFixed(2)} mm`);
    assert.ok(Math.abs(box.min.z) < 1e-4, `lip z at ${(box.min.z * 1000).toFixed(2)} mm`);
    assert.ok(Math.abs(box.min.x + info.width / 2) < 1e-4 && Math.abs(box.max.x - info.width / 2) < 1e-4, 'symmetric width');
    const grips = L.anchorsOf(pan)?.grips ?? [];
    assert.equal(grips.length, 1);
    const grip = grips[0];
    assert.equal(grip.name, 'top');
    assert.equal(grip.handPose, 'power_16');
    assert.equal(grip.radius, 0.0105);
    const gp = L.anchorPoint(grip, new T.Vector3());
    assert.ok(Math.abs(gp.y - (info.height + info.stick - 0.06)) < 1e-5, `grip y=${gp.y} vs ${info.height + info.stick - 0.06}`);
    assert.ok(Math.abs(gp.y - 0.473 * height) < 1e-4, `fitted grip y=${gp.y.toFixed(4)} vs ${(0.473 * height).toFixed(4)}`);
    if (height === 1.66) assert.ok(Math.abs(gp.y - 0.785) < 0.001, `accepted 1.66 m grip=${gp.y.toFixed(4)}`);
    // Check that info.floor(z) matches the top of the floor mesh across the pan depth.
    const floorMesh = pan.children.find((o) => o.name.endsWith('.floor'));
    assert.ok(floorMesh, 'floor mesh missing');
    for (const f of [0.05, 0.25, 0.5, 0.75, 0.95]) {
      const z = f * info.depth;
      ray.set(origin.set(0, 0.5, z), down);
      const hit = ray.intersectObject(floorMesh)[0];
      assert.ok(hit, `no floor hit at z=${z}`);
      assert.ok(Math.abs(hit.point.y - info.floor(z)) < 2e-4, `floor(${z.toFixed(3)})=${info.floor(z).toFixed(5)} vs mesh ${hit.point.y.toFixed(5)}`);
      checkedFloors++;
    }
    // Check that a figure can hold the dustpan grip cleanly.
    const fig = C.createFigure(K, root, { name: `Holder_${height}`, height, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt' });
    const hold = C.createHold(fig, 1, pan, 'top');
    assert.equal(hold.frame.name, 'top');
  }
  // fitDustpan(stature, height) honours custom pan heights so grip stays at 0.473 x stature (kills M8).
  for (const hPan of [0.06, 0.12]) {
    const root = new T.Group();
    const stick = cleaning.fitDustpan(1.66, hPan);
    assert.ok(Math.abs(stick - (cleaning.fitDustpan(1.66) - (hPan - 0.085))) < 1e-6, `fitDustpan(1.66, ${hPan})=${stick}`);
    const pan = cleaning.createDustpan(K, root, { name: `PanH_${hPan}`, height: hPan, stick });
    pan.updateMatrixWorld(true);
    const gp = L.anchorPoint(L.anchorsOf(pan).grips[0], new T.Vector3());
    assert.ok(Math.abs(gp.y - 0.473 * 1.66) < 1e-4, `custom height ${hPan} grip y=${gp.y}`);
  }
  return `3 statures + 2 pan heights, ${checkedFloors} floor samples, closed manifolds`;
});

// Exact 3D triangle-triangle intersection test (segment-vs-triangle in both directions) for leaf-heap verification.
function segHitsTri(a, b, t0, t1, t2) {
  const dx = b[0] - a[0], dy = b[1] - a[1], dz = b[2] - a[2];
  const e1x = t1[0] - t0[0], e1y = t1[1] - t0[1], e1z = t1[2] - t0[2];
  const e2x = t2[0] - t0[0], e2y = t2[1] - t0[1], e2z = t2[2] - t0[2];
  const px = dy * e2z - dz * e2y, py = dz * e2x - dx * e2z, pz = dx * e2y - dy * e2x;
  const det = e1x * px + e1y * py + e1z * pz;
  if (Math.abs(det) < 1e-12) return false;
  const inv = 1 / det;
  const tx = a[0] - t0[0], ty = a[1] - t0[1], tz = a[2] - t0[2];
  const u = (tx * px + ty * py + tz * pz) * inv;
  if (u < -1e-6 || u > 1 + 1e-6) return false;
  const qx = ty * e1z - tz * e1y, qy = tz * e1x - tx * e1z, qz = tx * e1y - ty * e1x;
  const v = (dx * qx + dy * qy + dz * qz) * inv;
  if (v < -1e-6 || u + v > 1 + 1e-6) return false;
  const w = (e2x * qx + e2y * qy + e2z * qz) * inv;
  return w > 1e-5 && w < 1 - 1e-5;
}
function trisOverlap(A, B) {
  for (let i = 0; i < A.tris.length; i++) {
    const a = A.tris[i];
    for (let j = 0; j < B.tris.length; j++) {
      const b = B.tris[j];
      if (segHitsTri(a[0], a[1], b[0], b[1], b[2]) || segHitsTri(a[1], a[2], b[0], b[1], b[2]) || segHitsTri(a[2], a[0], b[0], b[1], b[2])
        || segHitsTri(b[0], b[1], a[0], a[1], a[2]) || segHitsTri(b[1], b[2], a[0], a[1], a[2]) || segHitsTri(b[2], b[0], a[0], a[1], a[2])) return true;
    }
  }
  return false;
}
function extractLeaves(lit) {
  const leaves = [];
  for (const m of lit.children) {
    if (!m.isMesh) continue;
    const p = m.geometry.attributes.position;
    const idx = m.geometry.index.array;
    const count = p.count / 18;
    const trisPer = idx.length / count / 3;
    for (let k = 0; k < count; k++) {
      const base = k * 18;
      const verts = [];
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
      for (let v = 0; v < 18; v++) {
        const pt = [p.getX(base + v), p.getY(base + v), p.getZ(base + v)];
        verts.push(pt);
        if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0];
        if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1];
        if (pt[2] < minZ) minZ = pt[2]; if (pt[2] > maxZ) maxZ = pt[2];
      }
      const tris = [];
      const tStart = k * trisPer * 3;
      for (let t = 0; t < trisPer; t++) {
        const a = idx[tStart + 3 * t] - base;
        const b = idx[tStart + 3 * t + 1] - base;
        const c = idx[tStart + 3 * t + 2] - base;
        tris.push([verts[a], verts[b], verts[c]]);
      }
      leaves.push({ verts, tris, box: [minX, maxX, minY, maxY, minZ, maxZ] });
    }
  }
  return leaves;
}
function ptInTriXZ(x, z, a, b, c) {
  const d1 = (x - b[0]) * (a[2] - b[2]) - (a[0] - b[0]) * (z - b[2]);
  const d2 = (x - c[0]) * (b[2] - c[2]) - (b[0] - c[0]) * (z - c[2]);
  const d3 = (x - a[0]) * (c[2] - a[2]) - (c[0] - a[0]) * (z - a[2]);
  const neg = (d1 < -1e-7) || (d2 < -1e-7) || (d3 < -1e-7);
  const pos = (d1 > 1e-7) || (d2 > 1e-7) || (d3 > 1e-7);
  if (neg && pos) return null;
  const den = (b[2] - c[2]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[2] - c[2]);
  if (Math.abs(den) < 1e-12) return null;
  const w0 = ((b[2] - c[2]) * (x - c[0]) + (c[0] - b[0]) * (z - c[2])) / den;
  const w1 = ((c[2] - a[2]) * (x - c[0]) + (a[0] - c[0]) * (z - c[2])) / den;
  return w0 * a[1] + w1 * b[1] + (1 - w0 - w1) * c[1];
}
function segCrossXZ(a0, a1, b0, b1) {
  const rx = a1[0] - a0[0], rz = a1[2] - a0[2];
  const sx = b1[0] - b0[0], sz = b1[2] - b0[2];
  const den = rx * sz - rz * sx;
  if (Math.abs(den) < 1e-12) return null;
  const qpx = b0[0] - a0[0], qpz = b0[2] - a0[2];
  const t = (qpx * sz - qpz * sx) / den;
  const u = (qpx * rz - qpz * rx) / den;
  if (t < -1e-6 || t > 1 + 1e-6 || u < -1e-6 || u > 1 + 1e-6) return null;
  return [a0[1] + t * (a1[1] - a0[1]), b0[1] + u * (b1[1] - b0[1])];
}
function supportGapOf(leaf, floorFn, others) {
  let gap = Infinity;
  for (const v of leaf.verts) gap = Math.min(gap, v[1] - floorFn(v[2]));
  for (const o of others) {
    if (o === leaf || o.box[1] < leaf.box[0] || o.box[0] > leaf.box[1] || o.box[5] < leaf.box[4] || o.box[4] > leaf.box[5]) continue;
    for (const v of leaf.verts) for (const t of o.tris) {
      const y = ptInTriXZ(v[0], v[2], t[0], t[1], t[2]);
      if (y !== null && v[1] >= y - 1e-4) gap = Math.min(gap, v[1] - y);
    }
    for (const v of o.verts) for (const t of leaf.tris) {
      const y = ptInTriXZ(v[0], v[2], t[0], t[1], t[2]);
      if (y !== null && y >= v[1] - 1e-4) gap = Math.min(gap, y - v[1]);
    }
    for (const ta of leaf.tris) for (const tb of o.tris) {
      for (let ea = 0; ea < 3; ea++) for (let eb = 0; eb < 3; eb++) {
        const hit = segCrossXZ(ta[ea], ta[(ea + 1) % 3], tb[eb], tb[(eb + 1) % 3]);
        if (hit && hit[0] >= hit[1] - 1e-4) gap = Math.min(gap, hit[0] - hit[1]);
      }
    }
  }
  return gap;
}
function leafMeshOf(lit, i) {
  const probe = 99.5 + i;
  lit.userData.api.place(i, probe, probe, 0, 0);
  for (const m of lit.children) {
    if (!m.isMesh) continue;
    const p = m.geometry.attributes.position;
    for (let j = 0; j < p.count; j += 18) if (Math.abs(p.getX(j + 8) - probe) < 0.05) return { mesh: m, base: j };
  }
  throw new Error(`leaf ${i} not found`);
}
function readPiece(mesh, base) {
  const p = mesh.geometry.attributes.position;
  const idx = mesh.geometry.index.array;
  const trisPer = idx.length / (p.count / 18) / 3;
  const verts = [];
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let v = 0; v < 18; v++) {
    const pt = [p.getX(base + v), p.getY(base + v), p.getZ(base + v)];
    verts.push(pt);
    if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0];
    if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1];
    if (pt[2] < minZ) minZ = pt[2]; if (pt[2] > maxZ) maxZ = pt[2];
  }
  const tris = [];
  const tStart = (base / 18) * trisPer * 3;
  for (let t = 0; t < trisPer; t++) {
    tris.push([verts[idx[tStart + 3 * t] - base], verts[idx[tStart + 3 * t + 1] - base], verts[idx[tStart + 3 * t + 2] - base]]);
  }
  return { verts, tris, box: [minX, maxX, minY, maxY, minZ, maxZ] };
}
function dropOntoHeap(cand, floorFn, placed) {
  let yDrop = -Infinity;
  for (const v of cand.verts) yDrop = Math.max(yDrop, floorFn(v[2]) + 0.0001 - v[1]);
  for (const o of placed) {
    if (o.box[1] < cand.box[0] || o.box[0] > cand.box[1] || o.box[5] < cand.box[4] || o.box[4] > cand.box[5]) continue;
    for (const v of cand.verts) for (const t of o.tris) {
      const y = ptInTriXZ(v[0], v[2], t[0], t[1], t[2]);
      if (y !== null) yDrop = Math.max(yDrop, y + 0.0006 - v[1]);
    }
    for (const v of o.verts) for (const t of cand.tris) {
      const y = ptInTriXZ(v[0], v[2], t[0], t[1], t[2]);
      if (y !== null) yDrop = Math.max(yDrop, v[1] + 0.0006 - y);
    }
    for (const ta of cand.tris) for (const tb of o.tris) {
      for (let ea = 0; ea < 3; ea++) for (let eb = 0; eb < 3; eb++) {
        const hit = segCrossXZ(ta[ea], ta[(ea + 1) % 3], tb[eb], tb[(eb + 1) % 3]);
        if (hit) yDrop = Math.max(yDrop, hit[1] + 0.0006 - hit[0]);
      }
    }
  }
  return yDrop;
}

test('litter put() rotates normals, normalizes quaternions, and place() restores resting normals', () => {
  const root = new T.Group();
  const lit = L.createLitter(K, root, { name: 'NormLitter', count: 6, area: [-0.2, 0.1, 0.2, 0.4] });
  // Locate leaf 0's mesh and vertex offset (first piece of whichever color bucket it landed in).
  lit.userData.api.place(0, 9.5, 9.5, 0, 0);
  let mesh = null;
  let base = -1;
  for (const m of lit.children) {
    if (!m.isMesh) continue;
    const p = m.geometry.attributes.position;
    for (let j = 0; j < p.count; j += 18) if (Math.abs(p.getX(j + 8) - 9.5) < 0.05) { mesh = m; base = j; break; }
    if (mesh) break;
  }
  assert.ok(mesh && base >= 0, 'could not locate leaf 0');
  const nrm = mesh.geometry.attributes.normal;
  const pos = mesh.geometry.attributes.position;
  const topCenter = base + 8;
  const origNormal = [nrm.getX(topCenter), nrm.getY(topCenter), nrm.getZ(topCenter)];
  assert.ok(origNormal[1] > 0.95, `resting top normal y=${origNormal[1]}`);

  // 180 deg flip about X must invert top-center normal to -Y (kills M7).
  const q180 = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI);
  lit.userData.api.put(0, [0, 0.05, 0], q180);
  assert.ok(nrm.getY(topCenter) < -0.95, `180X normal y=${nrm.getY(topCenter)}`);

  // 90 deg turn about X must point top-center normal along +Z (kills M7).
  const q90 = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), Math.PI / 2);
  lit.userData.api.put(0, [0, 0.05, 0], q90);
  assert.ok(nrm.getZ(topCenter) > 0.95 && Math.abs(nrm.getY(topCenter)) < 0.05, `90X normal=(${nrm.getX(topCenter)},${nrm.getY(topCenter)},${nrm.getZ(topCenter)})`);

  // Non-unit quaternion array must be normalized so vertices do not scale and normals stay unit length.
  lit.userData.api.put(0, [0, 0.05, 0], [0, 0, 0, 1]);
  const unitSpan = Math.hypot(pos.getX(base) - pos.getX(topCenter), pos.getY(base) - pos.getY(topCenter), pos.getZ(base) - pos.getZ(topCenter));
  lit.userData.api.put(0, [0, 0.05, 0], [0, 1, 0, 1]);
  const nonUnitSpan = Math.hypot(pos.getX(base) - pos.getX(topCenter), pos.getY(base) - pos.getY(topCenter), pos.getZ(base) - pos.getZ(topCenter));
  const nonUnitNLen = Math.hypot(nrm.getX(topCenter), nrm.getY(topCenter), nrm.getZ(topCenter));
  assert.ok(Math.abs(nonUnitSpan - unitSpan) < 1e-5, `non-unit quat scaled leaf: ${nonUnitSpan} vs ${unitSpan}`);
  assert.ok(Math.abs(nonUnitNLen - 1) < 1e-4, `non-unit quat normal len=${nonUnitNLen}`);

  // put(180X) followed by place() must restore resting normals bit-identically.
  lit.userData.api.put(0, [0, 0.05, 0], q180);
  lit.userData.api.place(0, 0.1, 0.2, 0.4, 0);
  for (let k = 0; k < 3; k++) {
    const got = k === 0 ? nrm.getX(topCenter) : k === 1 ? nrm.getY(topCenter) : nrm.getZ(topCenter);
    assert.ok(Math.abs(got - origNormal[k]) < 1e-6, `normal[${k}] not restored: ${got} vs ${origNormal[k]}`);
  }
  return '180X, 90X, non-unit quat normalized, resting normals restored after place()';
});

test('litter put() places pieces at any 3D position and turn, and heaps cleanly on a dustpan', () => {
  const root = new T.Group();
  const pan = cleaning.createDustpan(K, root, { name: 'HeapPan' });
  const lit = L.createLitter(K, root, { name: 'HeapLitter', count: 24, area: [-0.2, 0.1, 0.2, 0.4] });
  assert.equal(typeof lit.userData.api.put, 'function');
  // Pure Y-turn via put() matches place() to floating-point precision.
  const qY = new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), 1.23);
  lit.userData.api.place(0, 0.15, 0.25, 1.23, 0.011);
  const mesh0 = lit.children.find((m) => m.isMesh && m.geometry.attributes.position.count > 0);
  const snapPlace = Array.from(lit.children.flatMap((m) => Array.from(m.geometry.attributes.position.array)));
  lit.userData.api.put(0, new T.Vector3(0.15, 0.011, 0.25), qY);
  const snapPut = Array.from(lit.children.flatMap((m) => Array.from(m.geometry.attributes.position.array)));
  for (let k = 0; k < snapPlace.length; k++) assert.ok(Math.abs(snapPlace[k] - snapPut[k]) < 1e-6, `place vs put mismatch at ${k}`);
  // Drop leaves sequentially onto pan.info.floor(z) and earlier leaves: zero floating, two-point rest, zero intersections.
  const qTilt = new T.Quaternion();
  const qBest = new T.Quaternion();
  const upAxis = new T.Vector3(0, 1, 0);
  const tiltAxis = new T.Vector3();
  const orthoAxis = new T.Vector3();
  const slots = Array.from({ length: 24 }, (_, i) => leafMeshOf(lit, i));
  const placed = [];
  const targets = [];
  const supportStats = (piece, yOff) => {
    const pts = [];
    for (const [vx, vy, vz] of piece.verts) {
      const yv = vy + yOff;
      let g = yv - pan.userData.info.floor(vz);
      for (const o of placed) {
        if (o.box[1] < vx || o.box[0] > vx || o.box[5] < vz || o.box[4] > vz) continue;
        for (const t of o.tris) { const y = ptInTriXZ(vx, vz, t[0], t[1], t[2]); if (y !== null && yv >= y - 1e-4) g = Math.min(g, yv - y); }
      }
      pts.push([vx, vz, g]);
    }
    for (const o of placed) {
      if (o.box[1] < piece.box[0] || o.box[0] > piece.box[1] || o.box[5] < piece.box[4] || o.box[4] > piece.box[5]) continue;
      for (const [ox, oy, oz] of o.verts) for (const t of piece.tris) {
        const y = ptInTriXZ(ox, oz, t[0], t[1], t[2]);
        if (y !== null && y + yOff >= oy - 1e-4) pts.push([ox, oz, y + yOff - oy]);
      }
    }
    let first = 0;
    for (let k = 1; k < pts.length; k++) if (pts[k][2] < pts[first][2]) first = k;
    let second = Infinity;
    const [fx, fz] = pts[first];
    for (let k = 0; k < pts.length; k++) {
      if (Math.hypot(pts[k][0] - fx, pts[k][1] - fz) >= 0.012) second = Math.min(second, pts[k][2]);
    }
    return { first, second, fx, fz };
  };
  const qYaw = new T.Quaternion();
  for (let i = 0; i < 24; i++) {
    const baseLayer = i < 12;
    const col = i % 4;
    const row = Math.floor((i % 12) / 4);
    const x = baseLayer
      ? -0.078 + 0.052 * col + 0.008 * ((i % 3) - 1)
      : -0.048 + 0.032 * col + 0.006 * ((i % 3) - 1);
    const z = baseLayer
      ? 0.052 + 0.054 * row + 0.006 * ((col % 2) - 0.5)
      : 0.076 + 0.036 * row + 0.005 * ((col % 2) - 0.5);
    const dx = x, dz = z - 0.112;
    const r = Math.hypot(dx, dz) || 1;
    tiltAxis.set(-dz / r, 0, dx / r);
    qYaw.setFromAxisAngle(upAxis, i * 0.91);
    let bestY = 0;
    if (baseLayer) {
      qBest.setFromAxisAngle(tiltAxis, 0.03).multiply(qYaw);
      lit.userData.api.put(i, [x, 0, z], qBest);
      bestY = dropOntoHeap(readPiece(slots[i].mesh, slots[i].base), pan.userData.info.floor, placed);
    } else {
      // Drop flat first to find the first contact, then tilt about the gravity pivot so two separated spots rest.
      lit.userData.api.put(i, [x, 0, z], qYaw);
      const flat = readPiece(slots[i].mesh, slots[i].base);
      const flatY = dropOntoHeap(flat, pan.userData.info.floor, placed);
      const st0 = supportStats(flat, flatY);
      let bestSecond = st0.second;
      bestY = flatY;
      qBest.copy(qYaw);
      for (let ai = 0; ai < 6; ai++) {
        const phi = (ai * Math.PI) / 6;
        orthoAxis.set(Math.cos(phi), 0, Math.sin(phi));
        for (const a of [0.06, 0.14, 0.22, 0.32, -0.06, -0.14, -0.22, -0.32]) {
          qTilt.setFromAxisAngle(orthoAxis, a).multiply(qYaw);
          lit.userData.api.put(i, [x, 0, z], qTilt);
          const cand = readPiece(slots[i].mesh, slots[i].base);
          const y = dropOntoHeap(cand, pan.userData.info.floor, placed);
          const sec = supportStats(cand, y).second;
          if (sec < bestSecond) { bestSecond = sec; bestY = y; qBest.copy(qTilt); }
        }
      }
      assert.ok(bestSecond <= 0.0025, `upper leaf ${i} balances on one tip (second support gap ${(1000 * bestSecond).toFixed(2)} mm)`);
    }
    targets.push([i, [x, bestY, z], qBest.toArray()]);
    if (i % 2 === 0) lit.userData.api.put(i, new T.Vector3(x, bestY, z), qBest);
    else lit.userData.api.put(i, [x, bestY, z], qBest.toArray());
    placed.push(readPiece(slots[i].mesh, slots[i].base));
  }
  const forward = lit.children.map((m) => Float32Array.from(m.geometry.attributes.position.array));
  // Frame-pure: applying in reverse order gives bit-identical vertices.
  for (let i = 23; i >= 0; i--) lit.userData.api.put(targets[i][0], targets[i][1], targets[i][2]);
  lit.children.forEach((m, idx) => assert.deepEqual(Array.from(m.geometry.attributes.position.array), Array.from(forward[idx])));
  assert.ok(V.auditManifolds(lit).ok, 'litter remains closed manifold after put()');
  // Every leaf must sit on the floor or on a leaf beneath it (no floating >2 mm, no floor piercing, 0 intersections).
  const leaves = extractLeaves(lit);
  let onFloor = 0;
  let maxGap = 0;
  for (const lf of leaves) {
    let floorMin = Infinity;
    for (const v of lf.verts) floorMin = Math.min(floorMin, v[1] - pan.userData.info.floor(v[2]));
    assert.ok(floorMin >= -0.0005, `leaf pierces pan floor by ${(-1000 * floorMin).toFixed(2)} mm`);
    if (floorMin <= 0.001) onFloor++;
    const gap = supportGapOf(lf, pan.userData.info.floor, leaves);
    maxGap = Math.max(maxGap, gap);
    assert.ok(gap <= 0.002, `leaf floats ${(1000 * gap).toFixed(2)} mm above support`);
  }
  assert.ok(onFloor >= 8, `only ${onFloor} leaves touch pan floor`);
  let pairs = 0;
  for (let i = 0; i < leaves.length; i++) for (let j = i + 1; j < leaves.length; j++) {
    const a = leaves[i].box, b = leaves[j].box;
    if (a[1] < b[0] || a[0] > b[1] || a[3] < b[2] || a[2] > b[3] || a[5] < b[4] || a[4] > b[5]) continue;
    if (trisOverlap(leaves[i], leaves[j])) pairs++;
  }
  assert.equal(pairs, 0, `${pairs} leaf pairs intersect in dustpan heap`);
  // Normals stay unit length.
  const nrm = mesh0.geometry.attributes.normal;
  for (let k = 0; k < nrm.count; k++) {
    const len = Math.hypot(nrm.getX(k), nrm.getY(k), nrm.getZ(k));
    assert.ok(Math.abs(len - 1) < 1e-4, `non-unit normal ${len}`);
  }
  return `24 pieces heaped (${onFloor} on floor, max gap ${(1000 * maxGap).toFixed(2)} mm, 0 intersections)`;
});
test('createLitter with ground lays pieces onto sloped and seated surfaces', () => {
  const surfaces = [
    ['4% slope', (x, z) => 0.04 * z + 0.025 * (x + 1.5), {}],
    ['-6% cross-slope', (x, z) => -0.06 * x + 0.03 * z + 0.1, {}],
    ['seated on slope', (x, z) => 0.04 * z - 0.02 * x + 0.3, { x: 0.4, y: 0.12, z: -0.2, yaw: 0.5 }],
  ];
  const v = new T.Vector3();
  let pieces = 0;
  for (const [label, ground, seatOpts] of surfaces) {
    const root = new T.Group();
    const lit = L.createLitter(K, root, { name: `Lit_${label}`, count: 30, area: [-0.3, 0.2, 0.5, 0.9], ground, ...seatOpts });
    lit.updateMatrixWorld(true);
    const checkAll = (maxOver) => {
      for (const m of lit.children) {
        if (!m.isMesh) continue;
        const p = m.geometry.attributes.position;
        for (let j = 0; j < p.count; j += 18) {
          let low = Infinity;
          for (let k = 0; k < 18; k++) {
            v.fromBufferAttribute(p, j + k).applyMatrix4(m.matrixWorld);
            low = Math.min(low, v.y - ground(v.x, v.z));
          }
          assert.ok(low >= -0.001 && low <= maxOver, `${label}: leaf low=${(1000 * low).toFixed(2)} mm`);
          pieces++;
        }
      }
    };
    checkAll(0.002);
    lit.userData.api.place(0, 0.1, 0.5, 1.1, 0.006);
    checkAll(0.008);
  }
  return `${pieces} piece checks across 3 surfaces`;
});

console.log('\nStrokes');
test('no two strokes are alike, and bouts must not overlap', () => {
  const s = C.planStrokes([[1, 6], [14, 6]], 3);
  assert.equal(s.length, 12);
  assert.equal(new Set(s.map((k) => k.pull.toFixed(4))).size, 12);
  assert.ok(s.some((k) => k.wide < 0.75) && s.some((k) => k.wide > 0.85));
  assert.throws(() => C.planStrokes([[1, 6], [3, 2]], 3), RangeError);
  assert.throws(() => C.planStrokes([[1, 0]], 3), RangeError);
  return `${s.length} strokes of ${Math.min(...s.map((k) => k.pull)).toFixed(2)} to ${Math.max(...s.map((k) => k.pull)).toFixed(2)} s`;
});

console.log('\nSweeping');
for (const [name, { figure, plan }] of CASES) {
  test(`hands, bristles, legs and wrists, ${name}`, () => {
    assert.deepEqual(plan.warnings, []);
    const r = C.auditSweep(figure, plan);
    assert.ok(r.ok, r.violations.map((v) => v.message).join('\n'));
    assert.ok(r.checked.sweeping > 150 && r.checked.strokes === 7 && r.checked.litter > 10000);
    return `${r.checked.hands} hands, ${r.checked.sweeping} sweeping frames and ${r.checked.litter} litter checks, grip ${(1000 * r.worst.grip).toFixed(2)} mm, ${(100 * r.worst.bearing).toFixed(0)} percent bearing, legs ${(1000 * r.worst.legs).toFixed(0)} mm`;
  });
  test(`pace of a person, no darts, ${name}`, () => {
    const end = Math.floor(plan.duration * 60);
    const m = V.auditMotionEnvelope(figure, (f) => { plan.apply(f / 60); }, 0, end);
    assert.ok(m.ok, m.violations.slice(0, 3).map((v) => `${v.code} ${v.frame} ${v.measured}`).join('\n'));
    const d = V.auditDarts(V.recordTalk({ A: figure }, (f) => plan.apply(f / 60), 0, end));
    assert.ok(d.ok, d.violations.map((v) => v.message).join('\n'));
    return `${d.checked.limbs} limbs in ${d.checked.frames} frames`;
  });
}
test('the same in any order of the frames', () => {
  let n = 0;
  for (const [, { figure, plan, broom }] of CASES) {
    const seen = (t) => { plan.apply(t); return [...broom.position.toArray(), ...broom.quaternion.toArray(), ...figure.state.hands.flatMap((h) => h.grasp.toArray()), ...plan.litterAt(7, t)]; };
    const times = [0.3, 1.7, 2.9, 5.2, 9.9, 12.4];
    const first = times.map(seen);
    for (const i of [4, 0, 5, 2, 1, 3]) { seen(times[(i + 2) % 6]); assert.deepEqual(seen(times[i]), first[i]); n++; }
  }
  return `${n} jumps`;
});
test('litter goes the way of the strokes and only while one is near', () => {
  let moved = 0;
  for (const [, { plan, litter, figure }] of CASES) {
    const side = C.clonePose(figure.pose).root.yaw;
    const across = [(plan.lower ? -1 : 1) * Math.cos(side), (plan.lower ? 1 : -1) * Math.sin(side)];
    litter.userData.info.start.forEach((p, i) => {
      const e = plan.litterAt(i, plan.duration);
      const way = (e[0] - p[0]) * across[0] + (e[1] - p[1]) * across[1];
      if (Math.hypot(e[0] - p[0], e[1] - p[1]) > 1e-6) { moved++; assert.ok(way > -0.05, `piece ${i} goes back by ${way.toFixed(3)} m`); }
      assert.deepEqual(plan.litterAt(i, 0.5), [...p, 0]);
      let last = plan.litterAt(i, 0);
      for (let f = 1; f <= plan.duration * 60; f++) {
        const q = plan.litterAt(i, f / 60);
        assert.ok(Math.hypot(q[0] - last[0], q[1] - last[1]) * 60 < 2.6, `piece ${i} jumps at ${(f / 60).toFixed(2)} s`);
        last = q;
      }
    });
  }
  assert.ok(moved > 30, `${moved} pieces moved`);
  return `${moved} of 180 pieces moved`;
});

console.log('\nSloped ground and honest warnings');
function slopedSweeper({ name, height, x, z, yaw, lower = 0, fan = 'straw', ground, area, bouts = [[1.0, 4]] }) {
  const root = new T.Group();
  const figure = C.createFigure(K, root, { name, height, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt' });
  const broom = L.createBroom(K, root, { name: `${name}.Broom`, fan, length: L.fitBroom(height) });
  const litter = L.createLitter(K, root, { name: `${name}.Leaves`, count: 60, area, ground });
  const base = C.groundStandPose(figure, { x, z, yaw, ground });
  const plan = C.planSweep(figure, base, { broom, litter, lower, bouts, ground, seed: name });
  return { root, figure, broom, litter, base, plan, ground };
}

const pavingRoot = new T.Group();
const streetPaving = createPaving(K, pavingRoot, {
  name: 'SlopeTestStreet',
  rect: [-1.5, 1.5, -0.5, 3.0],
  height: (x, z) => 0.04 * z + 0.025 * (x + 1.5),
  year: 1995,
  main: { stone: 'basalt', lay: 'arcs', age: 60 },
  open: ['minZ', 'maxZ'],
});
const SLOPED_CASES = [
  ['4% sloped basalt street, 1.70 m', slopedSweeper({ name: 'SlopeStreet', height: 1.70, x: 0.15, z: 1.35, yaw: 0, ground: streetPaving.userData.api.heightAt, area: [-0.28, 1.72, 0.58, 2.18] })],
  ['-5% downhill slope, 1.56 m, left lower', slopedSweeper({ name: 'SlopeDown', height: 1.56, x: 0.2, z: 0.4, yaw: 0.5, lower: 1, fan: 'flat', ground: (x, z) => -0.05 * z + 0.03 * x + 0.15, area: [-0.1, 0.6, 0.9, 1.2] })],
  ['+6% cross-slope, 1.88 m, turned', slopedSweeper({ name: 'SlopeCross', height: 1.88, x: -0.2, z: 0.3, yaw: -0.9, ground: (x, z) => 0.06 * x - 0.03 * z + 0.25, area: [-1.1, 0.0, -0.3, 0.9] })],
];

for (const [label, sc] of SLOPED_CASES) {
  test(`sloped ground follows paving/slope: ${label}`, () => {
    assert.deepEqual(sc.plan.warnings, []);
    const r = C.auditSweep(sc.figure, sc.plan, { ground: sc.ground });
    assert.ok(r.ok, r.violations.map((v) => v.message).join('\n'));
    assert.ok(r.checked.sweeping > 80 && r.checked.strokes === 4 && r.checked.litter > 5000);
    // Also passes without repeating ground (uses plan.ground).
    const r2 = C.auditSweep(sc.figure, sc.plan);
    assert.ok(r2.ok, r2.violations.map((v) => v.message).join('\n'));
    // Shuffled evaluation order gives bit-identical broom & litter transforms.
    const snap = (t) => { sc.plan.apply(t); return [...sc.broom.position.toArray(), ...sc.broom.quaternion.toArray(), ...sc.plan.litterAt(5, t)]; };
    const ts = [0.2, 1.4, 2.5, 4.1];
    const ref = ts.map(snap);
    for (const i of [3, 0, 2, 1]) assert.deepEqual(snap(ts[i]), ref[i]);
    return `${r.checked.frames} frames, ${r.checked.litter} litter checks, under ${(1000 * r.worst.under).toFixed(2)} mm, litter [${(-1000 * r.worst.litterUnder).toFixed(1)}, +${(1000 * r.worst.litterOver).toFixed(1)}] mm`;
  });
}
test('pace and no darts on 4% sloped basalt street', () => {
  const sc = SLOPED_CASES[0][1];
  const end = Math.floor(sc.plan.duration * 60);
  const m = V.auditMotionEnvelope(sc.figure, (f) => { sc.plan.apply(f / 60); }, 0, end);
  assert.ok(m.ok, m.violations.slice(0, 3).map((v) => `${v.code} ${v.frame} ${v.measured}`).join('\n'));
  const d = V.auditDarts(V.recordTalk({ A: sc.figure }, (f) => sc.plan.apply(f / 60), 0, end));
  assert.ok(d.ok, d.violations.map((v) => v.message).join('\n'));
  return `${d.checked.limbs} limbs in ${d.checked.frames} frames`;
});

test('proveAudit on 4% sloped street catches leaves at height 0, buried broom and floating leaves', () => {
  const sc = SLOPED_CASES[0][1];
  const proof = V.proveAudit(
    () => C.auditSweep(sc.figure, sc.plan, { ground: sc.ground }),
    [
      {
        name: 'leaves at height 0 on the 4% slope',
        code: 'LITTER_OFF_GROUND',
        run: () => C.auditSweep(sc.figure, sc.plan, {
          ground: sc.ground,
          observe: (t) => {
            sc.plan.apply(t);
            const flat = () => 0;
            for (let i = 0; i < sc.litter.userData.info.count; i++) {
              const s = sc.plan.litterAt(i, t);
              sc.litter.userData.api.place(i, s[0], s[1], s[2], s[3], flat);
            }
          },
        }),
      },
      {
        name: 'leaves floating 30 mm over the slope',
        code: 'LITTER_OFF_GROUND',
        run: () => C.auditSweep(sc.figure, sc.plan, {
          ground: sc.ground,
          observe: (t) => {
            sc.plan.apply(t);
            for (let i = 0; i < sc.litter.userData.info.count; i++) {
              const s = sc.plan.litterAt(i, t);
              sc.litter.userData.api.place(i, s[0], s[1], s[2], s[3] + 0.03, sc.ground);
            }
          },
        }),
      },
      {
        name: 'planSweep without ground on the 4% slope',
        code: ['BRISTLES_UNDER_GROUND', 'LITTER_OFF_GROUND'],
        run: () => {
          const r = new T.Group();
          const fig = C.createFigure(K, r, { name: 'FlatOnSlope', height: 1.70, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt' });
          const br = L.createBroom(K, r, { name: 'FlatBroom', length: L.fitBroom(1.70) });
          const lit = L.createLitter(K, r, { name: 'FlatLit', count: 60, area: [-0.28, 1.72, 0.58, 2.18] });
          const base = C.groundStandPose(fig, { x: 0.15, z: 1.35, yaw: 0, ground: sc.ground });
          const badPlan = C.planSweep(fig, base, { broom: br, litter: lit, bouts: [[1.0, 4]], seed: 'SlopeStreet' });
          return C.auditSweep(fig, badPlan, { ground: sc.ground });
        },
      },
    ],
    { name: 'auditSweep(slope)' },
  );
  assert.ok(proof.ok, proof.violations.map((v) => v.message).join('\n'));
  assert.ok(proof.planted.every((p) => p.found));
  return `${proof.planted.length}/${proof.planted.length} planted faults caught, checked=${JSON.stringify(proof.checked)}`;
});

test('planSweep warns honestly on unfitted broom or classic upperBody', () => {
  // 1. Short figure with unfitted default 1.40 m broom
  {
    const r = new T.Group();
    const fig = C.createFigure(K, r, { name: 'ShortWarn', height: 1.56, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt' });
    const br = L.createBroom(K, r, { name: 'TooLongBroom' });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const p = C.planSweep(fig, base, { broom: br, bouts: [[1.0, 4]] });
    assert.ok(Object.isFrozen(p.warnings));
    assert.ok(p.warnings.length > 0, 'expected wrist warning for 1.56 m with 1.40 m broom');
    assert.match(p.warnings[0], /\b(left|right)\b/);
    assert.match(p.warnings[0], /\d+\.\d\s*s/);
    assert.match(p.warnings[0], /fitBroom\(\)/);
    assert.match(p.warnings[0], /upperBody:\s*'articulated'/);
  }
  // 2. Classic default upperBody figure with fitted broom
  {
    const r = new T.Group();
    const fig = C.createFigure(K, r, { name: 'ClassicWarn', height: 1.72, hands: 'articulated', coat: 'shirt' });
    const br = L.createBroom(K, r, { name: 'FitBroom', length: L.fitBroom(1.72) });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const p = C.planSweep(fig, base, { broom: br, bouts: [[1.0, 4]] });
    assert.ok(p.warnings.length > 0, 'expected wrist warning for classic upperBody');
    assert.match(p.warnings[0], /fitBroom\(\)/);
    assert.match(p.warnings[0], /upperBody:\s*'articulated'/);
    return p.warnings[0];
  }
});

test('planSweep warnings scan all 60 fps frames: backswings, bouts past stroke 12, mitt hands and fast pace', () => {
  const ground4 = streetPaving.userData.api.heightAt;
  // 1. Backswing wrist peaks on 4% sloped basalt street (bouts [[1, 4], [9, 4]]).
  // Simple figures here: in one-piece clothes the grip is searched further and these wrists stay within the limit.
  for (const seed of ['WorkerA', 'SlopeStreet']) {
    const r = new T.Group();
    const fig = C.createFigure(K, r, { name: seed, height: 1.70, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt', garments: 'panels' });
    const br = L.createBroom(K, r, { name: `${seed}B`, length: L.fitBroom(1.70) });
    const base = C.groundStandPose(fig, { x: 0.15, z: 1.35, yaw: 0, ground: ground4 });
    const p = C.planSweep(fig, base, { broom: br, bouts: [[1.0, 4], [9.0, 4]], seed, ground: ground4 });
    const a = C.auditSweep(fig, p, { ground: ground4 });
    assert.ok(!a.ok && codes(a).includes('WRIST_STRAIN'), `expected auditSweep WRIST_STRAIN for ${seed}`);
    assert.ok(p.warnings.length > 0, `planSweep stayed silent on backswing WRIST_STRAIN (${seed}, worst=${a.worst.wrist.toFixed(3)})`);
  }
  // 2. Wrist exceedance in bout 4 (strokes 12..15, past old slice(0, 12)).
  {
    const r = new T.Group();
    const fig = C.createFigure(K, r, { name: 'LateBout', height: 1.70, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt', garments: 'panels' });
    const br = L.createBroom(K, r, { name: 'LateB', length: L.fitBroom(1.70) });
    const slopeLate = (x, z) => (z > 1.5 ? 0.10 * (z - 1.5) : 0);
    const flatBase = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const slopeBase = C.groundStandPose(fig, { x: 0, z: 1.5, yaw: 0, ground: slopeLate });
    const moveBase = (t) => (t < 24.5 ? flatBase : slopeBase);
    const p = C.planSweep(fig, moveBase, { broom: br, bouts: [[1.0, 4], [9.0, 4], [17.0, 4], [25.0, 4]], seed: 3, ground: slopeLate });
    const a = C.auditSweep(fig, p, { ground: slopeLate });
    assert.ok(!a.ok && codes(a).includes('WRIST_STRAIN'), 'expected WRIST_STRAIN after stroke 12');
    assert.ok(p.warnings.length > 0, `planSweep stayed silent past stroke 12 (worst=${a.worst.wrist.toFixed(3)})`);
  }
  // 3. Mitten hands on 4% slope.
  {
    const r = new T.Group();
    const gMitt = (x, z) => 0.04 * z + 0.02 * x;
    const fig = C.createFigure(K, r, { name: 'MittSlope', height: 1.70, upperBody: 'articulated', hands: 'mitt', armPosture: 'relaxed', coat: 'shirt' });
    const br = L.createBroom(K, r, { name: 'MittB', length: L.fitBroom(1.70) });
    const base = C.groundStandPose(fig, { x: 0.15, z: 1.35, yaw: 0, ground: gMitt });
    const p = C.planSweep(fig, base, { broom: br, bouts: [[1.0, 4], [9.0, 4]], seed: 11, ground: gMitt });
    const a = C.auditSweep(fig, p, { ground: gMitt });
    assert.ok(!a.ok && codes(a).includes('WRIST_STRAIN'), 'expected mitt WRIST_STRAIN');
    assert.ok(p.warnings.length > 0, `planSweep stayed silent on mitt hands (worst=${a.worst.wrist.toFixed(3)})`);
  }
  // 4. Excessive tip speed (pace: 1.6 -> TOO_FAST).
  {
    const { figure: f0, broom: b0, base: bs0 } = CASES[0][1];
    const fast = C.planSweep(f0, bs0, { broom: b0, bouts: [[1.2, 4]], pace: 1.6 });
    const a = C.auditSweep(f0, fast);
    assert.ok(!a.ok && codes(a).includes('TOO_FAST'));
    assert.ok(fast.warnings.length > 0, 'planSweep stayed silent on TOO_FAST');
  }
  return 'backswing, >12 strokes, mitt hands, and TOO_FAST all warned';
});

test('uneven ground, kerbs and steps emit GROUND_UNEVEN warning and fail auditSweep', () => {
  const gutterRoot = new T.Group();
  const gutterStreet = createPaving(K, gutterRoot, {
    name: 'GutterStreet', rect: [-1.5, 1.5, -1, 3], stepMax: 0.035,
    height: (x, z) => 0.04 * z + 0.025 * (x + 1.5), year: 1995,
    main: { stone: 'basalt', lay: 'arcs', age: 80 }, gutter: { side: 'middleX', depth: 0.025 }, open: ['minZ', 'maxZ'],
    repairs: [{ cause: 'pipeTrench', at: [0, 1.9], turn: Math.PI / 2, age: 9, stone: 'greyBlock', lay: 'herringbone', level: 0.03 }],
  });
  const cases = [
    ['rough cobbles +-12 mm', (x, z) => 0.012 * Math.sin(18 * x) * Math.cos(18 * z), 0, 0],
    ['3 cm kerb across X=0.05', (x) => (x > 0.05 ? 0.03 : 0), 0, 0],
    ['5 cm step along Z=0.60', (_x, z) => (z > 0.60 ? 0.05 : 0), 0, 0],
    ['paving gutter + 30 mm repair', gutterStreet.userData.api.heightAt, 0.0, 1.3],
  ];
  const notes = [];
  for (const [label, g, x0, z0] of cases) {
    const r = new T.Group();
    const fig = C.createFigure(K, r, { name: `Uneven_${label}`, height: 1.70, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt' });
    const br = L.createBroom(K, r, { name: `UnevenB_${label}`, length: L.fitBroom(1.70) });
    const base = C.groundStandPose(fig, { x: x0, z: z0, yaw: 0, ground: g });
    const p = C.planSweep(fig, base, { broom: br, bouts: [[1.0, 3]], seed: 5, ground: g });
    const uneven = p.warnings.find((w) => w.includes('GROUND_UNEVEN'));
    assert.ok(uneven, `${label}: missing GROUND_UNEVEN warning (got ${JSON.stringify(p.warnings)})`);
    assert.match(uneven, /\d+\.\d\s*mm/, `${label}: warning must include measured height in mm`);
    const a = C.auditSweep(fig, p, { ground: g });
    assert.ok(!a.ok && codes(a).includes('BRISTLES_UNDER_GROUND'), `${label}: auditSweep missed buried broom (${codes(a).join(', ')})`);
    notes.push(`${label} (${(1000 * a.worst.under).toFixed(1)} mm under)`);
  }
  return notes.join('; ');
});

test('GROUND_UNEVEN upward (3 mm) and downward (5 mm) band at 2.5, 2.9, 3.1, 4.0, 4.9, 5.1 mm never fails silently', () => {
  const heights = [0.0025, 0.0029, 0.0031, 0.0040, 0.0049, 0.0051];
  let checked = 0;
  let warnedUp = 0;
  let warnedDown = 0;
  // Smooth C1 bowl/dome: R = 0.169 m matches the outer bristle tip reach (0.5*width + bundle radius + lean/bend)
  // so `h` is the actual departure under the head, plus R = 0.15 m to cover the tighter bowl.
  for (const [R, checkExact] of [[0.169, true], [0.15, false]]) {
    for (const sign of [1, -1]) {
      for (const h of heights) {
        const g = (_x, z) => sign * (h / (R * R)) * Math.max(0, z - 0.45) ** 2;
        const r = new T.Group();
        const fig = C.createFigure(K, r, { name: `Band_${R}_${sign}_${h}`, height: 1.70, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt' });
        const br = L.createBroom(K, r, { name: `BandB_${R}_${sign}_${h}`, length: L.fitBroom(1.70) });
        const base = C.groundStandPose(fig, { x: 0, z: 0, yaw: 0, ground: g });
        const p = C.planSweep(fig, base, { broom: br, bouts: [[1.0, 2]], seed: 5, ground: g });
        const a = C.auditSweep(fig, p, { ground: g });
        const hasUneven = p.warnings.some((w) => w.includes('GROUND_UNEVEN'));
        if (!a.ok) assert.ok(p.warnings.length > 0, `R=${R} sign=${sign} h=${(h * 1000).toFixed(1)} mm failed auditSweep (${codes(a).join(',')}) with warnings=[]`);
        if (checkExact) {
          if (sign > 0 && h <= 0.0029) assert.ok(a.ok && !hasUneven, `upward ${(h * 1000).toFixed(1)} mm should pass without warning`);
          if (sign > 0 && h >= 0.0031) assert.ok(hasUneven, `upward ${(h * 1000).toFixed(1)} mm must warn GROUND_UNEVEN`);
          if (sign < 0 && h <= 0.0049) assert.ok(a.ok && !hasUneven, `downward ${(h * 1000).toFixed(1)} mm should pass without warning`);
          if (sign < 0 && h >= 0.0051) assert.ok(hasUneven, `downward ${(h * 1000).toFixed(1)} mm must warn GROUND_UNEVEN`);
        }
        if (hasUneven) { if (sign > 0) warnedUp++; else warnedDown++; }
        checked++;
      }
    }
  }
  // Local bowl right under the swept patch (2.8 mm over 0.15 m radius) must also never fail silently.
  {
    const g = (x, z) => (0.0028 / 0.0225) * ((x - 0.05) ** 2 + (z - 0.60) ** 2);
    const r = new T.Group();
    const fig = C.createFigure(K, r, { name: 'LocalBowl', height: 1.70, upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt' });
    const br = L.createBroom(K, r, { name: 'LocalBowlB', length: L.fitBroom(1.70) });
    const base = C.groundStandPose(fig, { x: 0, z: 0, yaw: 0, ground: g });
    const p = C.planSweep(fig, base, { broom: br, bouts: [[1.0, 2]], seed: 5, ground: g });
    const a = C.auditSweep(fig, p, { ground: g });
    if (!a.ok) assert.ok(p.warnings.some((w) => w.includes('GROUND_UNEVEN')), `local 2.8 mm bowl failed auditSweep (${codes(a).join(',')}) without GROUND_UNEVEN`);
    checked++;
  }
  return `${checked} band cases (${warnedUp} up, ${warnedDown} down warned, 0 silent failures)`;
});

test('LITTER_OFF_GROUND boundaries at -3, -6, +19 and +21 mm (kills M1 and M2)', () => {
  // Use a static unmoved leaf (leaf 0 placed outside stroke path) and compensate for its +0.4 mm local base height.
  const { figure: fig, plan: pl, litter: lit } = CASES[0][1];
  const runAt = (exactDy) => C.auditSweep(fig, pl, {
    from: 0,
    to: pl.strokes[0].until + 0.1,
    observe: (t) => {
      pl.apply(t);
      lit.userData.api.place(0, -1.5, -1.5, 0, exactDy - 0.0004);
    },
  });
  const okUnder = runAt(-0.003);
  const badUnder = runAt(-0.006);
  const okOver = runAt(0.019);
  const badOver = runAt(0.021);
  assert.ok(okUnder.ok, `-3 mm should pass: ${codes(okUnder).join(', ')}`);
  assert.ok(!badUnder.ok && codes(badUnder).includes('LITTER_OFF_GROUND'), `-6 mm must fail LITTER_OFF_GROUND`);
  assert.ok(okOver.ok, `+19 mm should pass: ${codes(okOver).join(', ')}`);
  assert.ok(!badOver.ok && codes(badOver).includes('LITTER_OFF_GROUND'), `+21 mm must fail LITTER_OFF_GROUND`);
  return '-3/+19 mm pass, -6/+21 mm caught';
});

console.log('\nPlanted faults');
const { figure, plan, broom, base } = CASES[0][1];
const mid = plan.strokes[1].t + 0.5 * plan.strokes[1].pull;
const FAULTS = {
  HAND_OFF_HANDLE: { observe: (t) => { plan.apply(t); if (t > 2) { const p = plan.pose(t); p.hands[1].pos[1] += 0.01; figure.applyPose(p); } } },
  WRIST_STRAIN: { observe: (t) => { const p = plan.pose(t); plan.apply(t); const q = new T.Quaternion(...p.hands[0].quat).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), 1.9)); p.hands[0].quat = q.toArray(); figure.applyPose(p); } },
  BRISTLES_UNDER_GROUND: { observe: (t) => { plan.apply(t); broom.userData.api.settle([0, 1, 0, 1], 0); } },
  BRISTLES_OFF_GROUND: { observe: (t) => { plan.apply(t); broom.position.y += 0.03; } },
  TOO_FAST: { plan: C.planSweep(figure, base, { broom, bouts: [[1.2, 4]], pace: 1.6 }) },
  BROOM_IN_LEGS: { observe: (t) => { plan.apply(t); broom.position.set(base.root.x - 0.09, 0, base.root.z); broom.quaternion.identity(); } },
  NOT_LIFTED: { observe: (t) => { plan.apply(t); broom.position.y = Math.min(broom.position.y, 0.0); } },
  LITTER_OFF_GROUND: { observe: (t) => { plan.apply(t); const s = plan.litterAt(0, t); CASES[0][1].litter.userData.api.place(0, s[0], s[1], s[2], -0.015); } },
  NOTHING_CHECKED: { from: 0, to: 0.8 },
};
for (const [code, { plan: other = plan, ...options }] of Object.entries(FAULTS)) {
  test(code, () => {
    const r = C.auditSweep(figure, other, { from: 0, to: code === 'NOT_LIFTED' ? other.duration : mid + 1, ...options });
    assert.ok(codes(r).includes(code), `found ${codes(r).join(', ') || 'nothing'}`);
    return r.violations.find((v) => v.code === code).message;
  });
}
test('proveAudit on flat ground proves every fault rule with non-zero counts', () => {
  const faults = Object.entries(FAULTS)
    .filter(([code]) => code !== 'NOTHING_CHECKED')
    .map(([code, { plan: other = plan, ...options }]) => ({
      name: code,
      code,
      run: () => C.auditSweep(figure, other, { from: 0, to: code === 'NOT_LIFTED' ? other.duration : mid + 1, ...options }),
    }));
  const proof = V.proveAudit(() => C.auditSweep(figure, plan), faults, { name: 'auditSweep(flat)' });
  assert.ok(proof.ok, proof.violations.map((v) => v.message).join('\n'));
  return `${proof.planted.length}/${proof.planted.length} faults caught, checked=${JSON.stringify(proof.checked)}`;
});
test('DART', () => {
  const still = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const twitch = (f) => { const p = C.clonePose(still); const u = (f - 60) / 18; if (u > 0 && u < 1) p.hands[0].pos[2] += 0.09 * Math.sin(Math.PI * u) ** 2; figure.applyPose(p); };
  const r = V.auditDarts(V.recordTalk({ A: figure }, twitch, 0, 150));
  assert.deepEqual(codes(r), ['DART']);
  assert.ok(V.auditDarts(V.recordTalk({ A: figure }, () => figure.applyPose(still), 0, 150)).ok);
  assert.deepEqual(codes(V.auditDarts(V.recordTalk({ A: figure }, twitch, 0, 10))), ['NOTHING_CHECKED']);
  return r.violations[0].message;
});
test('plans refuse what cannot be done', () => {
  assert.throws(() => C.planSweep(figure, base, { broom: figure.root, bouts: [[1, 2]] }), RangeError);
  assert.throws(() => C.planSweep(figure, base, { broom, bouts: [[1, 2]], lower: 2 }), RangeError);
  assert.throws(() => C.planSweep(figure, base, { broom, bouts: [[1, 2]], pace: 0 }), RangeError);
  assert.throws(() => C.planSweep(figure, base, { broom, bouts: [[1, 2]], ground: 'flat' }), TypeError);
  assert.throws(() => C.auditSweep(figure, plan, { ground: 'flat' }), TypeError);
  return '5 refusals';
});

console.log('\nDemo');
test('the whole demo passes, the step between the bouts included', () => {
  const s = createDemo({ width: 640, height: 360, garments: 'panels' });
  const end = SWEEPING_DEMO.seconds * 60;
  const r = C.auditSweep(s.figure, s.plan);
  assert.deepEqual(s.plan.warnings, []);
  assert.ok(r.ok, r.violations.map((v) => v.message).join('\n'));
  const m = V.auditMotionEnvelope(s.figure, (f) => { s.pose(f / 60); }, 0, end);
  assert.ok(m.ok, m.violations.slice(0, 3).map((v) => `${v.code} ${v.side} ${v.frame} ${v.measured}`).join('\n'));
  const rec = V.recordTalk({ A: s.figure }, (f) => s.pose(f / 60), 0, end);
  const d = V.auditDarts(rec);
  assert.ok(d.ok, d.violations.map((v) => v.message).join('\n'));
  // A foot that carries stays where it is.
  let slip = 0;
  for (let f = 1; f <= end; f++) for (const i of [0, 1]) {
    const [a, b] = [rec.rows.A[f - 1].ankles[i], rec.rows.A[f].ankles[i]];
    if (s.plan.pose(f / 60).feet[i].planted !== false && s.plan.pose((f - 1) / 60).feet[i].planted !== false) slip = Math.max(slip, Math.hypot(a[0] - b[0], a[2] - b[2]));
  }
  assert.ok(slip < 0.001, `a planted foot slips by ${(1000 * slip).toFixed(1)} mm a frame`);
  return `${r.checked.strokes} strokes in ${end} frames, feet slip ${(1000 * slip).toFixed(2)} mm a frame at most`;
});

console.log(`\nSWEEPING TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} tests passed)`);
process.exit(failed ? 1 : 0);
