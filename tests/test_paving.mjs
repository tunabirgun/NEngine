#!/usr/bin/env node
/**
 * NEngine Stone Paving Test Suite (`createPaving`, `createKerb`, `createGully`, `auditPaving`, `auditKerbs`, `auditGullies`)
 *
 *   1. The register of stones: period, place, own stones, wrong input
 *   2. Stones are as long as ordered when measured on the ground, on the flat and on two hills, in every way of laying
 *   3. `planPatch()` decides cause, outline and step of a repair; the paving closes it in stone
 *   4. Steps and the gutter are real: the drawn ground is the ground `heightAt()` gives, and the limit is a setting
 *   5. Rain runs off by the gutter and the gully, also where a trench crosses the gutter
 *   6. Kerbs follow the ground and can be lowered; grates lie level in their opening; all solids are closed
 *   7. The four streets of the sheet pass every audit, and equal seeds give equal streets
 *   8. Planted faults: every code of the audit is found
 */

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as T from 'three';
import { createAtelier, createTheme } from '../src/core/index.js';
import * as S from '../src/library/streetscape/index.js';
import { PAVING_VIOLATION_CODES, auditGullies, auditKerbs, auditManifolds, auditPaving, auditWalkableRepairs, measureStones, proveAudit, standingWater } from '../src/validation/index.js';
import { STREETS, buildStreet } from '../showcase/paving_sheet.js';

let checks = 0;
const ok = (value, message) => { checks++; assert.ok(value, message); };
const equal = (a, b, message) => { checks++; assert.equal(a, b, message); };
const near = (a, b, tolerance, message) => ok(Math.abs(a - b) <= tolerance, `${message}: ${a} instead of ${b}`);
const refuses = (fn, pattern) => { checks++; assert.throws(fn, pattern); };
const passes = (r, label) => ok(r.ok, `${label}: ${JSON.stringify(r.violations?.slice(0, 3) ?? r).slice(0, 400)}`);
const measured = {};
const audit = (run, root) => {
  const r = run(root);
  for (const [k, n] of Object.entries(r.checked)) measured[k] = (measured[k] ?? 0) + n;
  return r;
};

const K = createAtelier(createTheme('night_study'));
const small = { rect: [-1, 1, -1.2, 1.2], ppm: 150 };
const pave = (o) => S.createPaving(K, new T.Group(), { ...small, main: { stone: 'granite', lay: 'rows', age: 60 }, ...o });
const recordOf = (g) => g.userData.nxPaving;
const median = (list) => list.sort((a, b) => a - b)[Math.floor((list.length - 1) / 2)];

// ── 1: the register ─────────────────────────────────────────────────────────
ok(S.stoneKeys({ year: 1890 }).includes('granite') && !S.stoneKeys({ year: 1890 }).includes('greyBlock'), 'concrete blocks in 1890');
ok(S.stoneKeys({ year: 1960, group: 'cast' }).includes('greyBlock') && !S.stoneKeys({ group: 'cast' }).includes('basalt'));
S.registerStone('test.lava', { label: 'red lava', group: 'natural', tones: ['#7A4A42', '#6E433C'], era: [1700, 1950], places: ['Lava coast'] });
assert.deepEqual(S.stoneBelongs('test.lava', { year: 1800, place: 'Lava coast' }), { inTime: true, inPlace: true });
assert.deepEqual(S.stoneBelongs('test.lava', { year: 1980, place: 'Elsewhere' }), { inTime: false, inPlace: false });
ok(!S.stoneKeys({ place: 'Elsewhere' }).includes('test.lava'));
for (const wrong of [{}, { group: 'glass' }, { group: 'cast', tones: ['red'] }, { group: 'cast', tones: ['#112233'], era: [1900, 1800], places: null }, { group: 'cast', tones: ['#112233'], era: [1900, null], places: [] }]) {
  refuses(() => S.registerStone('test.wrong', wrong), RangeError);
}
refuses(() => S.registerStone('granite', {}), /exists already/);
refuses(() => S.stoneSpec('cheese'), /unknown stone/);

// ── 2: sizes on the ground ──────────────────────────────────────────────────
const WAYS = [['rows', { l: 0.2, w: 0.1, vary: 0, rowVary: 0 }], ['rows', { l: 0.17, w: 0.09, vary: 0.4 }], ['slabs', { angle: 0.3 }], ['arcs', {}], ['herringbone', {}], ['zigzag', {}]];
for (const slope of [0, 0.14, 0.3]) {
  for (const lay of WAYS) {
    const g = pave({ height: (x, z) => slope * z, main: { stone: 'granite', lay } });
    const r = auditPaving(g);
    ok(!r.violations.some((v) => v.code === 'STRETCHED'), `${lay[0]} on a slope of ${slope}: ${JSON.stringify(r.violations)}`);
    ok(r.checked.stones > 12, `${lay[0]}: only ${r.checked.stones} whole stones`);
  }
}
{ // the same block, its long side up the hill: the plan shows it shorter, the ground does not
  const [flat, hill] = [0, 0.3].map((slope) => pave({ height: (x, z) => slope * z, main: { stone: 'greyBlock', lay: ['rows', { l: 0.2, w: 0.1, vary: 0, rowVary: 0, angle: Math.PI / 2 }] } }));
  for (const g of [flat, hill]) near(median(measureStones(g).map((s) => s.length)), 0.2, 0.002, 'a block of 200 mm');
  near(recordOf(hill).size[1], 2.4 * Math.hypot(1, 0.3), 1e-6, 'length of the street up the hill');
}

// ── 3: patches decide, stones close ─────────────────────────────────────────
for (const [cause, edge] of [['pipeTrench', 'cut'], ['manhole', 'cut'], ['reset', 'unit'], ['root', 'unit'], ['pothole', 'unit'], ['gully', 'cut'], ['brokenEdge', 'unit'], ['doorway', 'unit']]) {
  const plan = S.planPatch({ kind: 'paving', w: 2, h: 2.4, seed: 10, cell: (u, v) => [u, v] }, { seed: 101, cause, at: [1, 1.2], age: 15, stones: true });
  equal(plan.edge.kind, edge, cause);
  ok(plan.fill === null && plan.material === 'stones' && plan.why.length > 10);
  const g = pave({ repairs: [{ cause, at: [0, 0], age: 15, stone: 'basalt', lay: ['rows', { l: 0.1, w: 0.1 }] }] });
  const made = g.userData.nxPatches[0];
  equal(made.why, plan.why);
  near(made.heightStep, Math.sign(plan.heightStep) * Math.min(S.LEVEL_CHANGE_MAX, Math.abs(plan.heightStep)), 1e-9, `${cause}: step`);
  made.size.forEach((v, k) => near(v, plan.size[k], 1e-6, `${cause}: size`));
  const p = recordOf(g);
  const layer = new Set();
  let wrong = 0;
  for (let j = 0; j < p.H; j += 3) {
    for (let i = 0; i < p.W; i += 3) {
      const q = p.stones[p.id[j * p.W + i]];
      layer.add(q.layer);
      if (edge === 'cut' && (q.layer === 1) !== (p.layers[1].outline(((i + 0.5) / p.W) * p.size[0], ((j + 0.5) / p.H) * p.size[1]) > 0)) wrong++;
      if (edge === 'unit' && q.layer === 0 && p.layers[1].outline(q.x, q.z) > 0) wrong++;
    }
  }
  ok(layer.size === 2 && wrong === 0, `${cause}: ${wrong} points on the wrong side of the edge`);
}
{ // without `stones` a patch is what it was
  const a = S.planPatch({ kind: 'granite', w: 2, h: 2, seed: 3 }, { cause: 'pothole', age: 5 });
  ok(a.material === 'asphalt' && a.edge.kind === 'smear' && typeof a.fill === 'function' && /^#/.test(a.colour));
}

// ── 4: the ground is real ───────────────────────────────────────────────────
const trench = (o = {}) => ({ cause: 'pipeTrench', at: [0, 0.2], turn: Math.PI / 2, size: [0.5, 9], age: 20, stone: 'greyBlock', lay: 'herringbone', ...o });
{
  const g = pave({ height: (x, z) => 0.05 * z, gutter: { side: 'minX' }, repairs: [trench()] });
  const { heightAt } = g.userData.api;
  const ray = new T.Raycaster();
  g.updateMatrixWorld(true);
  let worst = 0;
  let hits = 0;
  for (let i = 0; i < 24; i++) {
    for (let j = 0; j < 24; j++) {
      const [x, z] = [-0.98 + (1.96 * i) / 23, -1.18 + (2.36 * j) / 23];
      ray.set(new T.Vector3(x, 1, z), new T.Vector3(0, -1, 0));
      const hit = ray.intersectObject(g, true)[0];
      hits++;
      worst = Math.max(worst, Math.abs(hit.point.y - heightAt(x, z)));
    }
  }
  ok(hits === 576 && worst < 0.004, `the drawn ground lies up to ${(worst * 1000).toFixed(1)} mm off`);
  near(heightAt(0.5, 0.2) - 0.05 * 0.2, g.userData.nxPatches[0].heightStep, 1e-6, 'step of the trench');
  near(heightAt(-1 + 0.108, 0.9) - 0.05 * 0.9, -0.016, 1e-6, 'hollow of the gutter');
  near(heightAt(-1 + 0.108, 0.2) - 0.05 * 0.2, -0.016 + g.userData.nxPatches[0].heightStep, 1e-6, 'hollow of the gutter in the trench');
}
for (const stepMax of [0.003, 0.006, S.LEVEL_CHANGE_MAX]) {
  const g = pave({ stepMax, repairs: [trench({ age: 20 }), { cause: 'root', at: [0.5, -0.8], age: 20, stone: 'brick' }] });
  ok(g.userData.nxPatches.every((p) => Math.abs(p.heightStep) <= stepMax + 1e-12) && Math.abs(g.userData.nxPatches[1].heightStep) === stepMax, `steps beyond ${stepMax}`);
  passes(auditWalkableRepairs(g), `steps held to ${stepMax}`);
  refuses(() => pave({ stepMax, repairs: [trench({ level: stepMax + 0.001 })] }), /the limit is/);
}
refuses(() => pave({ main: {} }), TypeError);
refuses(() => pave({ rect: [0, -1, 0, 1] }), RangeError);
refuses(() => pave({ main: { stone: 'granite', lay: 'heap' } }), /way of laying/);
refuses(() => pave({ repairs: [{ cause: 'pipeTrench', at: [0, 0] }] }), /needs a stone/);
refuses(() => pave({ repairs: [{ cause: 'whim', at: [0, 0], stone: 'brick' }] }), /unknown cause/);
refuses(() => pave({ repairs: [{ cause: 'pole', at: [9, 9], stone: 'brick', size: [0.2, 0.2] }] }), RangeError);
refuses(() => pave({ ppm: 4000 }), /4096/);

// ── 5: rain ─────────────────────────────────────────────────────────────────
const drained = (o = {}) => {
  const gully = { at: [-0.83, -0.9], size: 0.3 };
  const height = (x, z) => 0.02 * z + 0.025 * (x + 1);
  return pave({ height, open: [], gutter: { side: 'minX' }, gullies: [gully], repairs: [trench(), { cause: 'gully', ...gully, size: [0.5, 0.5], turn: 0, age: 9, stone: 'darkBasalt', lay: ['rows', { l: 0.1, w: 0.1 }] }], ...o });
};
{
  const water = standingWater(drained());
  ok(water.cells > 2500 && water.area < 0.03, `${(water.deepest * 1000).toFixed(1)} mm of water stay on ${water.area.toFixed(3)} m2`);
}

// ── 6: kerbs and grates ─────────────────────────────────────────────────────
for (const [slope, drops] of [[0, []], [0.12, [{ at: 2, width: 0.9 }]], [0.25, [{ at: 1.4, width: 0.6, upstand: 0 }]]]) {
  const root = new T.Group();
  const kerb = S.createKerb(K, root, { from: [1, -2], to: [1, 2], ground: (x, z) => slope * z, drops, seed: 5 });
  passes(audit(auditKerbs, root), `kerb on a slope of ${slope}`);
  passes(auditManifolds(root), 'kerbstones are closed');
  const { stones } = kerb.userData.nxKerb;
  if (drops.length) {
    const low = stones.filter((s) => s.over.every((h) => Math.abs(h - (drops[0].upstand ?? 0.006)) < 1e-9));
    near(low.reduce((sum, s) => sum + s.to - s.from, 0), drops[0].width, 1e-6, 'width of the lowered stretch');
  }
  ok(new Set(stones.map((s) => s.length.toFixed(3))).size >= stones.length - 3, 'kerbstones of one length');
}
{ // askew in plan, and through one shared atlas
  const root = new T.Group();
  const atlas = S.createSheetAtlas(K, { width: 1024 });
  S.createKerb(K, root, { from: [-1, 0], to: [1.4, 1.8], width: 0.3, atlas });
  S.createGully(K, root, { at: [0, -1], ground: (x) => 0.03 * x, atlas });
  atlas.finish(root);
  passes(auditKerbs(root), 'kerb askew');
  passes(auditManifolds(root), 'kerb and grate are closed');
}
refuses(() => S.createKerb(K, null, { from: [0, 0], to: [0.1, 0] }), /shorter/);
refuses(() => S.createKerb(K, null, { from: [0, 0], to: [3, 0], drops: [{ at: 0.2, width: 0.6 }] }), /lowered stretch/);
refuses(() => S.createGully(K, null, { at: [0, 0], size: 0.05 }), RangeError);

// ── 7: whole streets ────────────────────────────────────────────────────────
const digest = (g) => {
  const h = createHash('sha256');
  g.traverse((o) => {
    if (!o.isMesh) return;
    for (const key of ['position', 'uv']) h.update(Buffer.from(o.geometry.attributes[key].array.buffer));
    for (const map of [o.material.map, o.material.normalMap]) if (map) h.update(map.image.data);
  });
  return h.digest('hex');
};
STREETS.forEach((spec, i) => {
  const root = new T.Group();
  buildStreet(K, root, spec);
  for (const run of [auditPaving, auditKerbs, auditGullies]) passes(audit(run, root), `${spec.name}, ${run.name}`);
  passes(auditManifolds(root), spec.name);
  passes(auditWalkableRepairs(root), spec.name);
  if (i === 0) {
    const again = new T.Group();
    buildStreet(K, again, spec);
    equal(digest(root), digest(again), 'two runs differ');
  }
});

// ── 8: planted faults ───────────────────────────────────────────────────────
const found = new Set();
function plant(code, run, clean, spoil) {
  const before = run(clean());
  ok(!before.violations.some((v) => v.code === code), `${code} was there before the fault`);
  const root = clean();
  const other = spoil(root) ?? root;
  const r = run(other);
  ok(r.violations.some((v) => v.code === code), `${code} went unnoticed: ${JSON.stringify(r.violations)}`);
  found.add(code);
}
const inGroup = (...objects) => { const g = new T.Group(); g.add(...objects); return g; };
// Laid in plan and only then draped over the hill, as a first version did
plant('STRETCHED', auditPaving, () => pave({ height: (x, z) => 0.3 * z, main: { stone: 'greyBlock', lay: ['rows', { l: 0.2, w: 0.1, vary: 0, rowVary: 0, angle: Math.PI / 2 }] } }), () => {
  const flat = pave({ main: { stone: 'greyBlock', lay: ['rows', { l: 0.2, w: 0.1, vary: 0, rowVary: 0, angle: Math.PI / 2 }] } });
  const p = flat.children[0].geometry.attributes.position;
  for (let i = 0; i < p.count; i++) p.setY(i, p.getY(i) + 0.3 * p.getZ(i));
  return flat;
});
const mended = (o) => pave({ year: 2000, repairs: [trench(o)] });
plant('SAME_AS_AROUND', auditPaving, () => mended(), () => mended({ stone: 'granite', lay: 'rows' }));
plant('NO_CAUSE', auditPaving, () => mended(), (g) => { recordOf(g).layers[1].why = null; });
plant('STEP', auditPaving, () => mended(), (g) => { recordOf(g).layers[1].level = 0.02; });
plant('STONE_ERA', auditPaving, () => mended(), () => pave({ year: 1890, repairs: [trench()] }));
plant('STONE_ERA', auditPaving, () => mended(), () => pave({ year: 1951, main: { stone: 'greyBlock', lay: 'zigzag' } }));
plant('STONE_PLACE', auditPaving, () => pave({ year: 1900, place: 'Lava coast', repairs: [trench({ stone: 'test.lava', lay: 'rows' })] }), () => pave({ year: 1900, place: 'Elsewhere', repairs: [trench({ stone: 'test.lava', lay: 'rows' })] }));
plant('PUDDLE', auditPaving, () => drained(), () => drained({ gullies: [], open: ['maxX'] })); // the opening was forgotten
plant('PUDDLE', auditPaving, () => drained(), () => drained({ height: (x, z) => -0.02 * z + 0.025 * (x + 1) })); // the street falls away from its gully
plant('PUDDLE', auditPaving, () => pave({ height: (x, z) => 0.02 * z, open: ['minZ'] }), () => pave({ height: (x, z) => 0.02 * z - 0.03 * Math.exp(-(x * x + z * z) / 0.1), open: ['minZ'] })); // a hollow
const kerb = (o = {}) => { const root = new T.Group(); S.createKerb(K, root, { name: 'kerb', from: [0, -2], to: [0, 2], ground: (x, z) => 0.1 * z, ...o }); return root; };
const kerbOf = (root) => root.children[0].userData.nxKerb;
plant('KERB_GAP', auditKerbs, kerb, (root) => { kerbOf(root).stones.splice(2, 1); });
plant('KERB_LENGTH', auditKerbs, kerb, (root) => { kerbOf(root).stones[1].length = 2.4; });
plant('KERB_HEIGHT', auditKerbs, kerb, (root) => root.traverse((o) => { if (o.isMesh) o.geometry.translate(0, 0.02, 0); }));
plant('KERB_HEIGHT', auditKerbs, kerb, (root) => { kerbOf(root).road = (s) => 0.12 * (s - 2); }); // the road was laid again, the kerb was not
const grate = (o = {}, hole = 0.3) => {
  const ground = (x, z) => 0.03 * z;
  const g = pave({ height: ground, gullies: hole ? [{ at: [0, 0], size: hole }] : [] });
  const root = inGroup(g);
  S.createGully(K, root, { at: [0, 0], ground: g.userData.api.heightAt, size: 0.3, ...o });
  return root;
};
plant('GRATE_OPENING', auditGullies, grate, () => grate({ slot: 0.03 }));
plant('GRATE_OPENING', auditGullies, grate, (root) => { root.children[1].userData.nxGully.slotsAcross = 'z'; });
plant('GRATE_LEVEL', auditGullies, grate, () => grate({ ground: () => 0.015 }));
plant('GRATE_MISSED', auditGullies, grate, () => grate({}, 0));
plant('GRATE_MISSED', auditGullies, grate, () => grate({}, 0.5));
for (const run of [auditPaving, auditKerbs, auditGullies]) plant('NOTHING_TESTED', run, { auditPaving: mended, auditKerbs: kerb, auditGullies: grate }[run.name], () => new T.Group());
assert.deepEqual([...found].sort(), [...PAVING_VIOLATION_CODES].sort(), 'a kind of fault was never planted');

// ── 9: auditKerbs ignores posts, walls and base plates on kerbs (own & shared atlas) ──
for (const shared of [false, true]) {
  const buildWithObstacles = ({ mergeObstacles = false } = {}) => {
    const root = new T.Group();
    const atlas = shared ? S.createSheetAtlas(K, { width: 1024 }) : undefined;
    S.createKerb(K, root, { name: 'kerb', from: [0, -2], to: [0, 2], atlas });
    if (shared && mergeObstacles) {
      atlas.box(root, '#66605A', 0, 0.725, -1.0, 0.10, 1.20, 0.10).name = 'post';
      atlas.box(root, '#8B7D6B', 0.05, 1.375, 0.5, 0.20, 2.50, 1.50).name = 'wall';
      atlas.box(root, '#4A4845', 0, 0.135, 0.0, 0.10, 0.02, 0.10).name = 'basePlate';
    }
    if (shared) atlas.finish(root);
    if (!mergeObstacles) {
      const post = new T.Mesh(new T.BoxGeometry(0.10, 1.20, 0.10), K.mat('#66605A'));
      post.name = 'post';
      post.position.set(0, 0.725, -1.0);
      root.add(post);
      const wall = new T.Mesh(new T.BoxGeometry(0.20, 2.50, 1.50), K.mat('#8B7D6B'));
      wall.name = 'wall';
      wall.position.set(0.05, 1.375, 0.5);
      root.add(wall);
      const basePlate = new T.Mesh(new T.BoxGeometry(0.10, 0.02, 0.10), K.mat('#4A4845'));
      basePlate.name = 'basePlate';
      basePlate.position.set(0, 0.135, 0.0);
      root.add(basePlate);
    }
    return root;
  };
  const raiseStone = (root, stoneIdx, dy) => {
    let raised = 0;
    root.traverse((m) => {
      if (!m.isMesh || !Array.isArray(m.geometry?.userData?.nxShells)) return;
      const p = m.geometry.attributes.position;
      for (const sh of m.geometry.userData.nxShells) {
        if (sh.name === `kerb.${stoneIdx}` && sh.ancestorNames?.includes('kerb')) {
          for (let i = sh.vertexStart; i < sh.vertexStart + sh.vertexCount; i++) p.setY(i, p.getY(i) + dy);
          p.needsUpdate = true;
          raised++;
        }
      }
    });
    ok(raised === 1, `expected to raise 1 shell for kerb.${stoneIdx} (shared=${shared}), raised ${raised}`);
  };
  for (const mergeObstacles of shared ? [false, true] : [false]) {
    const cleanRoot = buildWithObstacles({ mergeObstacles });
    const proof = proveAudit(
      () => auditKerbs(cleanRoot),
      [{
        name: `one stone raised 20 mm (shared=${shared}, merged=${mergeObstacles})`,
        code: 'KERB_HEIGHT',
        plant: () => {
          raiseStone(cleanRoot, 2, 0.02);
          return () => raiseStone(cleanRoot, 2, -0.02);
        },
      }],
      { name: 'auditKerbs' },
    );
    passes(proof, `kerb with post, wall, base plate (shared=${shared}, merged=${mergeObstacles})`);
    ok(proof.checked['kerb points'] > 0 && proof.planted[0].found);
  }
}
{ // Unmerged kerbstone meshes directly under kerb group, plus a non-stone child mesh; and missing stones -> NOTHING_TESTED.
  const root = new T.Group();
  const atlas = S.createSheetAtlas(K, { width: 1024 });
  const kGroup = S.createKerb(K, root, { name: 'Kerb.9', from: [0, -2], to: [0, 2], atlas }); // not finished: unmerged meshes
  const extra = new T.Mesh(new T.BoxGeometry(0.1, 0.5, 0.1), K.mat('#555555'));
  extra.name = 'Kerb.9.post';
  extra.position.set(0, 0.4, 0);
  kGroup.add(extra);
  passes(auditKerbs(root), 'unmerged kerbstones with child post');
  const stone1 = kGroup.children.find((c) => c.name === 'Kerb.9.1');
  stone1.position.y += 0.02;
  ok(auditKerbs(root).violations.some((v) => v.code === 'KERB_HEIGHT'), 'unmerged stone raised 20 mm fails');
  // Remove all stone meshes -> NOTHING_TESTED
  for (const child of [...kGroup.children]) if (/^Kerb\.9\.\d+$/.test(child.name)) kGroup.remove(child);
  ok(auditKerbs(root).violations.some((v) => v.code === 'NOTHING_TESTED'), 'kerb with no stone meshes fails NOTHING_TESTED');
}

// ── 10: missing stones, drawn gaps wider than a joint, duplicate kerb names, and outside kerb.0 (kills M4) ──
{
  // 10a. Missing 1 stone (stone 2) fails KERB_GAP across own atlas, shared atlas, and unmerged modes.
  for (const mode of ['own', 'shared', 'unmerged']) {
    const root = new T.Group();
    const atlas = mode === 'own' ? undefined : S.createSheetAtlas(K, { width: 1024 });
    const kGroup = S.createKerb(K, root, { name: 'kerb', from: [0, -2], to: [0, 2], atlas });
    if (mode === 'unmerged') {
      const s2 = kGroup.children.find((c) => c.name === 'kerb.2');
      ok(Boolean(s2), 'expected kerb.2 mesh');
      kGroup.remove(s2);
    } else {
      if (mode === 'shared') atlas.finish(root);
      let dropped = 0;
      root.traverse((m) => {
        if (!m.isMesh || !Array.isArray(m.geometry?.userData?.nxShells)) return;
        const before = m.geometry.userData.nxShells.length;
        m.geometry.userData.nxShells = m.geometry.userData.nxShells.filter((sh) => sh.name !== 'kerb.2');
        dropped += before - m.geometry.userData.nxShells.length;
      });
      ok(dropped === 1, `expected to remove 1 kerb.2 shell (${mode}), removed ${dropped}`);
    }
    const r = auditKerbs(root);
    ok(!r.ok && r.violations.some((v) => v.code === 'KERB_GAP'), `missing 1 stone (${mode}) must fail KERB_GAP`);
  }

  // 10b. Drawn gap wider than a joint (30 mm) with contiguous stone numbers and untouched metadata fails KERB_GAP.
  {
    const root = new T.Group();
    const atlas = S.createSheetAtlas(K, { width: 1024 });
    const kGroup = S.createKerb(K, root, { name: 'kerbGap', from: [0, -2], to: [0, 2], atlas });
    passes(auditKerbs(root), 'clean unmerged kerb before gap');
    const stone1 = kGroup.children.find((c) => c.name === 'kerbGap.1');
    const pos = stone1.geometry.attributes.position;
    let maxX = -Infinity;
    for (let i = 0; i < pos.count; i++) maxX = Math.max(maxX, pos.getX(i));
    for (let i = 0; i < pos.count; i++) {
      if (pos.getX(i) > maxX - 0.1) pos.setX(i, pos.getX(i) - 0.03);
    }
    pos.needsUpdate = true;
    const r = auditKerbs(root);
    ok(!r.ok && r.violations.some((v) => v.code === 'KERB_GAP'), `30 mm drawn gap must fail KERB_GAP (got ${JSON.stringify(r.violations)})`);
  }

  // 10c. Two kerbs with the exact same name on opposite sides of a cross-sloped road in a shared atlas do not mix.
  {
    const root = new T.Group();
    const atlas = S.createSheetAtlas(K, { width: 1024 });
    const road = (x) => 0.08 * x;
    S.createKerb(K, root, { name: 'kerb', from: [-1.5, -2], to: [-1.5, 2], ground: road, atlas });
    S.createKerb(K, root, { name: 'kerb', from: [1.5, -2], to: [1.5, 2], ground: road, atlas });
    atlas.finish(root);
    const clean = auditKerbs(root);
    passes(clean, 'two kerbs with the same name in a shared atlas stay separate');
    // Raising stone 0 on the right kerb (x = +1.5) must still fail KERB_HEIGHT (not masked by left kerb).
    let raised = 0;
    root.traverse((m) => {
      if (!m.isMesh || !Array.isArray(m.geometry?.userData?.nxShells)) return;
      const p = m.geometry.attributes.position;
      for (const sh of m.geometry.userData.nxShells) {
        if (sh.name === 'kerb.0' && sh.bounds?.min?.[0] > 0) {
          for (let i = sh.vertexStart; i < sh.vertexStart + sh.vertexCount; i++) p.setY(i, p.getY(i) + 0.02);
          p.needsUpdate = true;
          raised++;
        }
      }
    });
    ok(raised === 1, 'expected to raise 1 stone on right kerb');
    const bad = auditKerbs(root);
    ok(!bad.ok && bad.violations.some((v) => v.code === 'KERB_HEIGHT'), 'raised stone on one of two same-named kerbs must fail KERB_HEIGHT');
  }

  // 10d. Non-kerb shell named "kerb.0" outside the kerb group in a shared atlas is ignored (kills M4).
  {
    const root = new T.Group();
    const atlas = S.createSheetAtlas(K, { width: 1024 });
    const kGroup = S.createKerb(K, root, { name: 'kerb', from: [0, -2], to: [0, 2], atlas });
    const outside = atlas.box(root, '#7A7268', 0, 0.50, -2, 0.2, 0.2, 0.2);
    outside.name = 'kerb.0';
    outside.rotation.y = kGroup.rotation.y;
    atlas.finish(root);
    passes(auditKerbs(root), 'outside shell named kerb.0 is ignored by ancestorNames guard (kills M4)');
  }

  // 10e. Exact 15 mm kerbGap boundary tolerates Float32 rounding; 16 mm still fails KERB_GAP.
  for (const shared of [false, true]) {
    const root = new T.Group();
    const atlas = shared ? S.createSheetAtlas(K, { width: 1024 }) : undefined;
    S.createKerb(K, root, { name: 'kerbExact', from: [0, -2], to: [0, 2], gap: 0.015, atlas });
    if (shared) atlas.finish(root);
    passes(auditKerbs(root), `exact 15 mm kerbGap passes (shared=${shared})`);
  }
  {
    const root = new T.Group();
    S.createKerb(K, root, { name: 'kerbWide', from: [0, -2], to: [0, 2], gap: 0.016 });
    const r = auditKerbs(root);
    ok(!r.ok && r.violations.some((v) => v.code === 'KERB_GAP'), '16 mm kerbGap must fail KERB_GAP');
  }

  // 10f. Drawn overlap between adjacent kerbstones fails KERB_GAP (kills M17).
  {
    const root = new T.Group();
    const atlas = S.createSheetAtlas(K, { width: 1024 });
    const kGroup = S.createKerb(K, root, { name: 'kerbOverlap', from: [0, -2], to: [0, 2], atlas });
    const stone1 = kGroup.children.find((c) => c.name === 'kerbOverlap.1');
    const pos = stone1.geometry.attributes.position;
    let maxX = -Infinity;
    for (let i = 0; i < pos.count; i++) maxX = Math.max(maxX, pos.getX(i));
    for (let i = 0; i < pos.count; i++) {
      if (pos.getX(i) > maxX - 0.1) pos.setX(i, pos.getX(i) + 0.012);
    }
    pos.needsUpdate = true;
    const r = auditKerbs(root);
    ok(!r.ok && r.violations.some((v) => v.code === 'KERB_GAP' && /overlap/.test(v.message)), `drawn overlap must fail KERB_GAP (kills M17), got ${JSON.stringify(r.violations)}`);
  }

  // 10g. Drawn kerb starting past 0 or ending short of plan fails KERB_GAP (kills M18).
  for (const which of ['start', 'end']) {
    const root = new T.Group();
    const atlas = S.createSheetAtlas(K, { width: 1024 });
    const kGroup = S.createKerb(K, root, { name: `kerbEnd_${which}`, from: [0, -2], to: [0, 2], atlas });
    const countStones = kGroup.userData.nxKerb.stones.length;
    const stone = kGroup.children.find((c) => c.name === `kerbEnd_${which}.${which === 'start' ? 0 : countStones - 1}`);
    const pos = stone.geometry.attributes.position;
    if (which === 'start') {
      let minX = Infinity;
      for (let i = 0; i < pos.count; i++) minX = Math.min(minX, pos.getX(i));
      for (let i = 0; i < pos.count; i++) {
        if (pos.getX(i) < minX + 0.1) pos.setX(i, pos.getX(i) + 0.03);
      }
    } else {
      let maxX = -Infinity;
      for (let i = 0; i < pos.count; i++) maxX = Math.max(maxX, pos.getX(i));
      for (let i = 0; i < pos.count; i++) {
        if (pos.getX(i) > maxX - 0.1) pos.setX(i, pos.getX(i) - 0.03);
      }
    }
    pos.needsUpdate = true;
    const r = auditKerbs(root);
    ok(!r.ok && r.violations.some((v) => v.code === 'KERB_GAP' && (which === 'start' ? /starts/ : /ends/).test(v.message)), `drawn ${which} shortage must fail KERB_GAP (kills M18), got ${JSON.stringify(r.violations)}`);
  }
}

console.log(`measured in the four streets and three kerbs: ${Object.entries(measured).map(([k, n]) => `${k} ${n.toLocaleString('en')}`).join(', ')}`);
console.log(`[test_paving] PASS — ${checks} checks, ${found.size} kinds of planted fault found`);
