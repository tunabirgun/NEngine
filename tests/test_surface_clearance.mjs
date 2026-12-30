import assert from 'node:assert/strict';
import {
  Bone, BoxGeometry, BufferGeometry, Float32BufferAttribute, Group, Mesh, PlaneGeometry,
  Skeleton, SkinnedMesh, Uint16BufferAttribute,
} from '../src/core/three.js';
import { auditSeekParity } from '../src/validation/physics_audit.js';
import { proveAudit } from '../src/validation/proof.js';
import { auditScene, surfaceClearanceGate } from '../src/validation/scene_gates.js';
import { createSurfaceClearanceProbe } from '../src/validation/surface_clearance.js';

function walk(pairs, frames, pose = () => {}, options) {
  const probe = createSurfaceClearanceProbe(pairs, options);
  for (const f of frames) {
    pose(f);
    probe.frame(f);
  }
  const report = probe.report();
  assert.deepEqual(probe.report(), report);
  return report;
}

function triangle(...vertices) {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  return new Mesh(geometry);
}

// The world transform and joint translation cancel in the relative motion.
// The moving plane passes the other at 1/5 of the step, even at zero thickness.
function fixture(angle, scale, offset) {
  const root = new Group(), carrier = new Group();
  const a = new Mesh(new PlaneGeometry(1, 1)), b = new Mesh(new PlaneGeometry(0.25, 0.25));
  root.rotation.set(angle, -angle / 2, angle / 3);
  root.scale.set(scale, scale / 2, scale * 2);
  root.add(a, carrier);
  carrier.add(b);
  const pair = { a, b, id: 'strap-coat' };
  function pose(f) {
    root.position.set(offset + f, -offset, 2 * f);
    carrier.position.z = f - 0.2;
  }
  return { root, pair, pose };
}

for (const config of [[0, 1, 0], [0.7, 0.4, 5], [-1.2, 2, -3]]) {
  const { pair, pose } = fixture(...config);
  for (const sample of [0, 0.5, 1]) assert.ok(walk([pair], [sample], pose).ok);
  const run = frames => walk([pair], frames, pose);
  const hit = run([0, 1]);
  assert.equal(hit.ok, false);
  assert.deepEqual(hit.checked, { frames: 2, pairs: 2, triangles: 8, intervals: 1 });
  assert.equal(hit.violations.length, 1);
  const v = hit.violations[0];
  assert.equal(v.id, pair.id);
  assert.equal(v.code, 'SURFACE_PASS_THROUGH');
  assert.ok(Math.abs(v.frame - 0.2) < 1e-10);
  assert.deepEqual(v.interval, [0, 1]);
  assert.deepEqual(run([1, 0]), hit);
  pose(31);
  assert.deepEqual(run([0, 1]), hit);
  const parity = auditSeekParity(f => JSON.stringify(run([f, f + 1])), [-1, 0, 1, 2, 3]);
  assert.ok(parity.ok && parity.distinct >= 2);
  assert.deepEqual(run([0, 0.2, 1]), run([1, 0.2, 0]));
}

// The triangles' boxes overlap. Their closest edges lie on x+y=1 and x+y=1.125.
const a = triangle(0, 0, 0, 1, 0, 0, 0, 1, 0);
const b = triangle(1, 1, 0, 1, 0.125, 0, 0.125, 1, 0);
const gap = 0.125 / Math.sqrt(2);
const grazing = clearance => walk([{ a, b, clearance }], [0, 1], f => {
  b.position.set(-0.1 * f, 0.1 * f, 0);
});
assert.ok(grazing(gap - 1e-7).ok);
const near = grazing(gap + 1e-7);
assert.ok(!near.ok && Math.abs(near.violations[0].measured - gap) < 1e-12);
const pierce = triangle(0.2, 0.2, -1, 0.2, 0.2, 1, 0.5, 0.2, 1);
const overlap = () => walk([{ a, b: pierce }], [1]);
const coplanar = () => walk([{ a, b: a.clone() }], [0]);

function slide(z, clearance) {
  const small = new Mesh(new PlaneGeometry(0.1, 0.1));
  return walk([{ a, b: small }], [0, 1], f => {
    small.position.set(10 * f - 2, 0.2, z);
  }, { clearance });
}
assert.ok(slide(0.005001, 0.005).ok);
assert.ok(slide(0.004, 0).ok);
const skim = slide(0.004, 0.005);
assert.equal(skim.violations[0].code, 'SURFACE_PASS_THROUGH');
assert.ok(Math.abs(skim.violations[0].measured - 0.004) < 1e-12);

// All scene transforms are stationary. Vertex edits need no GPU upload.
function deform() {
  const patch = triangle(0.1, 0.1, 0, 0.4, 0.1, 0, 0.1, 0.4, 0);
  const p = patch.geometry.attributes.position;
  return walk([{ a, b: patch }], [0, 1], f => {
    for (let i = 0; i < 3; i++) p.setZ(i, f * (1 + i) - 0.25);
  });
}

function morph() {
  const geometry = new PlaneGeometry(0.25, 0.25);
  const positions = geometry.attributes.position.clone();
  for (let i = 0; i < positions.count; i++) positions.setZ(i, 1);
  geometry.morphAttributes.position = [positions];
  const patch = new Mesh(geometry);
  patch.position.set(0.25, 0.25, -0.2);
  return walk([{ a, b: patch }], [0, 1], f => { patch.morphTargetInfluences[0] = f; });
}

function skin() {
  const geometry = new PlaneGeometry(0.25, 0.25);
  const n = geometry.attributes.position.count;
  geometry.setAttribute('skinIndex', new Uint16BufferAttribute(new Uint16Array(4 * n), 4));
  geometry.setAttribute('skinWeight', new Float32BufferAttribute(Array.from({ length: 4 * n }, (_, i) => +(i % 4 === 0)), 4));
  const bone = new Bone(), patch = new SkinnedMesh(geometry);
  patch.add(bone);
  patch.bind(new Skeleton([bone]));
  patch.position.set(0.25, 0.25, 0);
  return walk([{ a, b: patch }], [0, 1], f => { bone.position.z = f - 0.2; });
}

const { root, pair, pose } = fixture(0, 1, 0);
const faults = [
  ['static piercing', 'SURFACE_OVERLAP', overlap],
  ['coplanar overlap', 'SURFACE_OVERLAP', coplanar],
  ['clearance lost', 'SURFACE_OVERLAP', () => near],
  ['between-frame clearance', 'SURFACE_PASS_THROUGH', () => skim],
  ['fast crossing', 'SURFACE_PASS_THROUGH', () => walk([pair], [0, 1], pose)],
  ['vertex deformation', 'SURFACE_PASS_THROUGH', deform],
  ['morph target', 'SURFACE_PASS_THROUGH', morph],
  ['bone motion', 'SURFACE_PASS_THROUGH', skin],
  ['interval budget', 'SURFACE_UNRESOLVED', () => walk([pair], [0, 1], pose, { maxSteps: 1 })],
  ['empty list', 'NOTHING_CHECKED', () => walk([], [0])],
  ['no samples', 'NOTHING_CHECKED', () => walk([pair], [])],
].map(([name, code, run]) => ({ name, code, run }));
const proof = proveAudit(() => grazing(0), faults);
assert.ok(proof.ok, JSON.stringify(proof.violations));
assert.equal(proof.planted.length, faults.length);

const scene = frames => auditScene({ root, frames, evalFrame: pose, surfacePairs: [pair] },
  { gates: [surfaceClearanceGate], expect: ['surfaceClearance'] });
assert.equal(scene([1, 2]).gates[0].state, 'clean');
assert.equal(scene([0, 1]).gates[0].state, 'found');
assert.equal(scene([0, 2]).gates[0].state, 'blind');

const far = new Mesh(new BoxGeometry());
far.position.x = 10;
const multi = walk([{ a, b: far }, { a, b: pierce, id: 'hand-prop' }], [0]);
assert.deepEqual(multi.violations.map(v => v.id), ['hand-prop']);
assert.deepEqual(multi.checked, { frames: 1, pairs: 2, triangles: 14 });
assert.throws(() => walk([{ a, b, clearance: -1 }], [0]), /clearance/);
assert.throws(() => walk([{ a, b: a }], [0]), /distinct/);
assert.throws(() => walk([{ a, b: new Mesh() }], [0]), /triangle/);
assert.throws(() => walk([{ a, b }], [0], () => { b.position.x = NaN; }), /finite/);
assert.throws(() => walk([pair], [0, 1], f => {
  if (f) pair.a.geometry.index.setX(0, 1);
}), /topology/);
console.log(`Surface clearance passed 3 transforms, seek and reverse checks and ${faults.length} planted faults.`);
