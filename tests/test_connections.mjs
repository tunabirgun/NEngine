#!/usr/bin/env node
/**
 * NEngine Connection & Overlap Verification Suite
 *
 *   1. Connected lines on synthetic scenes in 3 conditions, each with controls that must fail: a
 *      short rope, a hook off its wall, a weight below its rope, and a rope that lets go in a swing
 *   2. Overlaps on synthetic scenes in 3 conditions, with a stem through a box wall, a rod wholly
 *      inside a block, a leaf that cuts its jamb only when open, and exemptions by name alone
 *   3. Every hanging light under a ceiling, swinging and lowered, in 3 conditions
 *   4. No floating piece in the lights, holders, windows, doors, and seating, beyond named clearances
 *   5. Windows with the curtain, shutters, or planter box before them, in every open state
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THREE, createAtelier } from '../src/core/index.js';
import { createWindField } from '../src/kinematics/index.js';
import * as L from '../src/library/index.js';
import * as V from '../src/validation/index.js';

const CONDITIONS = [
  { theme: 'night_study', yaw: 0, scale: 1 },
  { theme: 'archival_paper', yaw: Math.PI / 2, scale: 1.04 },
  { theme: 'night_study', yaw: -0.63, scale: 0.96 },
];

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const clean = (report, message) => ok(report.ok, `${message}: ${report.violations.slice(0, 5).map((v) => v.message).join(' | ')}`);
const throws = (fn, pattern, message) => { assert.throws(fn, pattern, message); passed++; };
const codes = (report) => [...new Set(report.violations.map((v) => v.code))].sort().join(',');

function stage({ yaw, scale }) {
  const root = new THREE.Group();
  root.position.set(0.7, 0.1, -0.4);
  root.rotation.y = yaw;
  root.scale.setScalar(scale);
  return root;
}

// ── Synthetic scenes ─────────────────────────────────────────────────────────

/** A weight on a rope from a hook under a beam; each argument breaks one joint. */
function hoist(K, root, { short = 0, off = 0, low = 0, pivot = 0 } = {}) {
  const beam = K.box(root, K.m.oak, 0, 2.1, 0, 1, 0.2, 0.2);
  const owner = K.group(root);
  const hook = K.box(owner, K.m.brass, 0, 1.98 - off, 0, 0.03, 0.04, 0.03);
  const swing = K.group(owner, 0, 1.97 + pivot, 0);
  const rope = K.rod(swing, K.m.linen, [0, -pivot - short, 0], [0, -0.8 - pivot, 0], 0.006, 8);
  const weight = K.box(swing, K.m.castIron, 0, -0.848 - low - pivot, 0, 0.1, 0.1, 0.1);
  V.tagLine(owner, { id: 'hoist', line: rope, ends: [{ fixing: hook, support: beam }], hung: weight });
  return { owner, swing };
}

function testLines() {
  for (const c of CONDITIONS) {
    const K = createAtelier(c.theme);
    const run = (opts, angles = [0]) => {
      const root = stage(c);
      const { swing } = hoist(K, root, opts);
      return V.auditConnections(root, { poses: angles.map((a) => () => { swing.rotation.z = a; }) });
    };
    const good = run({}, [0, 0.2, -0.2]);
    clean(good, `${c.theme} a rope on its hook`);
    ok(good.metrics.lines === 1 && good.metrics.checks === 3, 'the end, the hook, and the weight are each measured');
    const short = run({ short: 0.02 });
    ok(codes(short) === 'LINE_END_LOOSE' && Math.abs(short.violations[0].gap - 0.01 * c.scale) < 1e-3, `a rope 10 mm short of its hook: ${JSON.stringify(short.violations)}`);
    ok(codes(run({ off: 0.008 })) === 'FIXING_UNSUPPORTED', 'a hook off its beam');
    ok(codes(run({ low: 0.012 })) === 'HUNG_LOOSE', 'a weight below its rope');
    ok(run({ pivot: 0.3 }).ok && codes(run({ pivot: 0.3 }, [0, 0.35])) === 'LINE_END_LOOSE', 'a rope swung about the wrong point holds at rest only');
    const root = stage(c);
    hoist(K, root);
    clean(V.auditLooseParts(root), 'the hoist is one connected thing');
    K.box(root, K.m.oak, 0.1, 1.5, 0, 0.02, 0.02, 0.02);
    const stray = V.auditLooseParts(root);
    ok(codes(stray) === 'LOOSE_PART' && stray.violations.length === 1, 'a floating block is named once');
    ok(V.auditLooseParts(root, { ignore: (o) => o.geometry.boundingBox?.max.x < 0.02 || o.position.x > 0.05 }).ok, 'a thing meant to be apart can be named');
  }
  throws(() => V.tagLine(new THREE.Group(), { line: new THREE.Group(), ends: [] }), /at least one end/, 'a line needs an end');
}

function testOverlaps() {
  for (const c of CONDITIONS) {
    const K = createAtelier(c.theme);
    const box = (root) => { const g = K.group(root); K.box(g, K.m.oak, 0, 0.1, 0.1, 0.6, 0.2, 0.02); K.box(g, K.m.oak, 0, 0.1, -0.1, 0.6, 0.2, 0.02); return g; };
    const over = (from, to) => { const root = stage(c); return V.auditOverlaps({ box: box(root), stem: K.rod(root, K.m.linen, from, to, 0.004, 8) }); };
    clean(over([0, 0.1, 0], [0, 0.4, 0.05]), 'a stem that rises clear of the box');
    const through = over([0, 0.1, 0], [0, 0.12, 0.2]);
    ok(codes(through) === 'PASS_THROUGH' && through.violations[0].depth > 0.004, 'a stem through the front board');
    const root = stage(c);
    const block = K.box(root, K.m.oak, 0, 0.5, 0, 0.4, 0.4, 0.4);
    const inside = K.box(root, K.m.brass, 0.05, 0.5, 0, 0.04, 0.04, 0.04);
    ok(codes(V.auditOverlaps({ block, inside })) === 'PASS_THROUGH', 'a thing swallowed whole, whose faces never cross');
    ok(V.auditOverlaps({ block, inside }, { allow: [['inside', 'block']] }).ok, 'a named pair may overlap');
    inside.userData.nxNoCollide = true;
    ok(!V.auditOverlaps({ block, inside }).ok, 'a flag exempts nothing');
    const door = K.group(stage(c));
    const jamb = K.box(door, K.m.oak, -0.05, 1, 0, 0.1, 2, 0.1);
    const swing = (at) => { const n = K.group(door, at, 0, 0); K.box(n, K.m.oak, 0.4, 1, 0, 0.796, 1.98, 0.04); return n; };
    const poses = (n) => [0, 0.6, 1.4].map((a) => () => { n.rotation.y = a; });
    const hung = swing(0.03);
    clean(V.auditMovingParts(door, { poses: poses(hung) }), 'a leaf hung clear of its jamb');
    hung.position.x = 0.001;
    ok(codes(V.auditMovingParts(door, { poses: poses(hung) })) === 'PASS_THROUGH', 'a leaf that cuts its jamb only when open');
    ok(jamb.parent === door, 'the audits leave the scene as it was');
  }
  throws(() => V.auditOverlaps({ one: new THREE.Group() }), /at least two/, 'one thing cannot overlap');
}

// ── The catalogue ────────────────────────────────────────────────────────────

// Flames stand over their oil, and a thing that moves keeps the clearance it moves in.
const FLAME = (o) => /flame/i.test(o.name);
const CLEARANCES = {
  'door.swahili_pair': 0.0045, 'door.barn_slider': 0.0225, 'storage.drawer_unit': 0.0035,
  'window.mashrabiya': 0.0035, 'window.clerestory': 0.0035, 'window.curtain_wall': 0.0035,
};

const LET_DOWN = new Set(['polycandelon', 'iron_ring', 'cross_beam', 'latten_branch', 'brass_ball', 'cut_crystal', 'mosque_lamp']);

// Flames against the rest of a fixture: only the wick stands in its flame.
function flamesClear(o, id) {
  const parts = { flame: [], rest: [] };
  o.traverse((m) => { if (m.isMesh && !/wick/.test(m.name)) parts[/flame/i.test(m.name) ? 'flame' : 'rest'].push(m); });
  if (parts.flame.length) clean(V.auditOverlaps(parts), `${id} burns clear of its metalwork`);
}

function testLights() {
  for (const c of CONDITIONS) {
    const K = createAtelier(c.theme);
    for (const variant of L.HANGING_LIGHT_KEYS) {
      const root = stage(c);
      const o = L.createHangingLight(K, root, { variant, name: 'Lamp', ...(LET_DOWN.has(variant) ? { lowering: 0.7 } : {}) });
      const { api, anchors } = o.userData;
      const ceiling = K.box(root, K.m.plaster, 0, 0.05, 0, 4, 0.1, 4);
      const poses = [() => { api.setSwing(0, 0); if (LET_DOWN.has(variant)) api.setLowered(0); }, () => api.setSwing(0.12, -0.08), () => api.setSwing(-0.2, 0.15), () => { if (LET_DOWN.has(variant)) api.setLowered(1); api.setSwing(0.05, 0.05); }];
      const report = V.auditConnections(root, { poses });
      clean(report, `${c.theme} ${variant} holds while it swings and is lowered`);
      ok(report.metrics.lines >= 1 && anchors, `${variant} declares what carries it`);
      if (c.yaw === 0) clean(V.auditLooseParts(o, { ignore: FLAME }), `${variant} has no floating piece`);
      if (c.yaw === 0) flamesClear(o, variant);
      if (c.yaw === 0) { ceiling.position.y += 0.02; ok(codes(V.auditConnections(root)) === 'FIXING_UNSUPPORTED', `${variant} under a ceiling out of reach is caught`); }
    }
  }
}

function testPieces() {
  const K = createAtelier('night_study');
  const check = (id, o) => clean(V.auditLooseParts(o, { ignore: FLAME, tolerance: CLEARANCES[id] ?? V.CONNECTION_TOLERANCE, id }), `${id} has no floating piece`);
  for (const variant of L.CANDLE_HOLDER_KEYS) if (!/pair/.test(variant)) { const o = L.createCandleHolder(K, null, { variant }); check(variant, o); flamesClear(o, variant); }
  for (const r of Object.values(L.WINDOW_VARIANTS)) check(r.id, L.createWindow(K, null, { variant: r.id.split('.').at(-1) }));
  for (const r of Object.values(L.DOOR_VARIANTS)) check(r.id, (L[r.factory] ?? L.createDoor)(K, null, { variant: r.id.split('.').at(-1) }));
  for (const [id, make] of Object.entries(L.SEATING_CATALOG)) if (typeof make === 'function') check(id, make(K, null, {}));
}

function testFronts() {
  const S = [0, 0.4, 1];
  for (const c of CONDITIONS) {
    const K = createAtelier(c.theme);
    const opening = { w: 1.1, h: 1.6, arch: 'square', depth: 0.32, sill: 0.8 };
    const front = (variant) => {
      const root = stage(c);
      const wall = K.group(root);
      for (const s of [-1, 1]) K.boxOn(wall, K.m.plaster, s * 1.3, 0, 0, 1.5, 3.4, opening.depth);
      K.boxOn(wall, K.m.plaster, 0, 0, 0, opening.w, opening.sill, opening.depth);
      K.boxOn(wall, K.m.plaster, 0, opening.sill + opening.h, 0, opening.w, 1, opening.depth);
      const put = (v) => L.createWindow(K, root, { variant: v, name: v, y: opening.sill, opening });
      return { root, wall, window: put(variant), put };
    };
    const wind = createWindField({ speed: 5, seed: 4 });
    for (const variant of ['georgian_sash', 'victorian_sash', 'lancet', 'picture']) {
      const { wall, window, put } = front(variant);
      const curtain = put('curtain');
      const { setOpen, setWind } = curtain.userData.api;
      const { travel } = curtain.userData.info;
      const poses = S.flatMap((u) => [null, wind, () => [0, 0, -4]].map((air) => () => { setOpen(u * travel); setWind(2.3, air); }));
      clean(V.auditOverlaps({ wall, window, curtain }, { poses }), `${variant} with a curtain drawn, open, and blown`);
      clean(V.auditLooseParts(curtain, { poses }), `${variant}: the curtain stays on its rings and rail`);
    }
    for (const depth of [0.1, 0.32, 0.44]) {
      const root = stage(c);
      const wall = K.group(root);
      for (const s of [-1, 1]) K.boxOn(wall, K.m.plaster, s * 1.3, 0, 0, 1.5, 1.6, depth);
      const shutters = L.createWindow(K, root, { variant: 'shutters', opening: { ...opening, depth } });
      const poses = [0, 0.5, 1.57, 2.3, 3].map((a) => () => shutters.userData.api.setOpen(a, a));
      clean(V.auditOverlaps({ wall, shutters }, { poses }), `shutters fold back on a wall ${depth} m deep`);
      shutters.position.z -= 0.06;
      ok(!V.auditOverlaps({ wall, shutters }, { poses }).ok, 'shutters hung inside the reveal are caught');
    }
    for (const opts of [{}, { width: 1.2, depth: 0.2, seed: 5 }]) {
      const root = stage(c);
      const box = L.createWindowPlanterBox(K, root, opts);
      const parts = {};
      box.traverse((o) => { if (o.isMesh) (parts[/herb/.test(o.name) ? 'herbs' : /ivy/.test(o.name) ? 'ivy' : /soil/.test(o.name) ? 'soil' : 'box'] ??= []).push(o); });
      ok(parts.herbs && parts.ivy && parts.soil && parts.box, 'the planter names its plants, soil, and box');
      const poses = [0, 1.7, 4.1].map((t) => () => box.userData.api.setWind(t, t ? wind : 0));
      const allow = [['herbs', 'soil'], ['ivy', 'soil'], ['box', 'soil'], ['herbs', 'ivy']];
      clean(V.auditOverlaps(parts, { poses, allow }), 'plants stay out of the boards of their box');
      clean(V.auditLooseParts(box, { poses }), 'every leaf and bloom sits on its stem');
      for (const o of parts.ivy) o.position.z -= 0.012;
      ok(!V.auditOverlaps(parts, { allow }).ok, 'ivy through the front board is caught');
    }
  }
}

export async function runConnectionTests() {
  passed = 0;
  testLines();
  testOverlaps();
  testLights();
  testPieces();
  testFronts();
  console.log(`Connection and overlap suite passed (${passed} checks, 3-condition sweep + negative controls).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runConnectionTests();
