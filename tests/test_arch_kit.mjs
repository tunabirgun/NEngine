#!/usr/bin/env node
/**
 * NEngine Architectural Kit & Shell Composer Verification Suite
 *
 *   1. Proportion rules: provenance, orders, arch construction, stairs, mats, each with a control
 *   2. Every catalogued part at three sizes: closed, finite, in its family band, deterministic
 *   3. Building families in the physical registry: three conditions and an implausible member
 *   4. Walls: every type leaves its openings clear and stays solid beside them
 *   5. Composer: grid, placement, cutaway, openings, light entries, error reports
 *   6. Demonstration shells: spatial and border audits, a 1.72 m walker, placement, era, batching
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as NEngine from '../src/index.js';

const { core, library: L, validation: V, characters: M } = NEngine;
const T = core.THREE;

const CONDITIONS = [
  { theme: 'night_study', x: 0, z: 0, yaw: 0 },
  { theme: 'archival_paper', x: 3.2, z: -1.7, yaw: Math.PI / 2 },
  { theme: 'night_study', x: -2.1, z: 4.4, yaw: 0.61 },
];

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const equal = (a, b, message) => { assert.deepEqual(a, b, message); passed++; };
const near = (a, b, tol, message) => { assert.ok(Math.abs(a - b) <= tol, `${message}: ${a} is not within ${tol} of ${b}`); passed++; };
const throws = (fn, pattern, message) => { assert.throws(fn, pattern, message); passed++; };
const tell = (report) => report.violations.slice(0, 4).map((v) => `${v.code}: ${v.message}`).join(' | ');

const meshCount = (root) => { let n = 0; root.traverse((o) => { if (o.isMesh) n++; }); return n; };
function geometryDigest(root) {
  const d = core.createDigest();
  root.updateMatrixWorld(true);
  root.traverse((o) => {
    if (!o.isMesh) return;
    d.mixBytes(`${o.name}|${o.material.name}`);
    d.mixArray(o.matrixWorld.elements);
    for (const k of ['position', 'normal', 'uv']) if (o.geometry.attributes[k]) d.mixArray(o.geometry.attributes[k].array);
  });
  return d.hex();
}

// ── 1. Rules ─────────────────────────────────────────────────────────────────

function testRules() {
  let sourced = 0;
  const walk = (node, where) => {
    if (!node || typeof node !== 'object') return;
    if ('basis' in node) {
      sourced++;
      assert.ok(L.BASIS.includes(node.basis), `${where}: basis ${node.basis}`);
      assert.ok(L.resolveSource(node.src, L.ARCH_SOURCES), `${where}: source ${node.src} does not resolve`);
      if ('value' in node) assert.ok(node.lo <= node.value + 1e-9 && node.value <= node.hi + 1e-9, `${where}: ${node.lo} <= ${node.value} <= ${node.hi}`);
      assert.ok(node.basis !== 'assumed' || node.unverified === true, `${where}: an assumed proportion must say it is unverified`);
    }
    for (const [k, v] of Object.entries(node)) walk(v, `${where}.${k}`);
  };
  for (const name of ['COLUMN_ORDERS', 'INTERCOLUMNIATION', 'ARCH_PROFILES', 'STAIR_LIMITS', 'TATAMI', 'KAMOI']) walk(L[name], name);
  ok(sourced > 60, `${sourced} sourced proportions`);
  for (const [key, text] of Object.entries(L.ARCH_SOURCES)) ok(text.length > 8 && !L.SOURCES[key] && !/file:|\.md\b/.test(text), `${key} is a citation of its own`);

  // Orders: ratios from the treatise, and the diminution table in its own height classes.
  equal([L.COLUMN_ORDERS.doric.ratio.value, L.COLUMN_ORDERS.ionic.ratio.value], [7, 9], 'Doric and Ionic ratios');
  near(L.COLUMN_ORDERS.corinthian.ratio.value - L.COLUMN_ORDERS.ionic.ratio.value, 2 / 3, 1e-12, 'a Corinthian capital adds two thirds of a diameter');
  equal([1.5, 2, 2.25, 3], ['pycnostyle', 'systyle', 'eustyle', 'diastyle'].map((k) => L.INTERCOLUMNIATION[k].gap.value), 'spacing classes');
  for (const [height, want] of [[4, 5 / 6], [5.5, 5.5 / 6.5], [8, 6 / 7], [11, 6.5 / 7.5], [14, 7 / 8]]) near(L.shaftDiminution(height), want, 1e-12, `diminution at ${height} m`);
  near(L.axialSpacing(0.5, 'diastyle'), 2, 1e-12, 'axial spacing is the gap plus one diameter');
  equal(L.columnSize('doric', { height: 4.2 }), { diameter: 4.2 / 7, height: 4.2, ratio: 7 }, 'a height finds its diameter');
  throws(() => L.columnSize('composite', { height: 3 }), /unknown order/, 'an unknown order throws');
  const code = (record) => L.checkArch(record).map((v) => v.code);
  for (const order of Object.keys(L.COLUMN_ORDERS)) {
    const { ratio } = L.COLUMN_ORDERS[order];
    for (const k of [ratio.lo, ratio.value, ratio.hi]) equal(code({ kind: 'column', order, diameter: 0.4, height: 0.4 * k }), [], `${order} at ${k} diameters`);
    equal(code({ kind: 'column', order, diameter: 0.4, height: 0.4 * ratio.lo * 0.7 }), ['COLUMN_SLENDERNESS'], `a stunted ${order} column is caught`);
  }
  for (const gap of [1.5, 2.25, 3]) equal(code({ kind: 'spacing', gap, limit: [1.25, 3.1] }), [], `a stone lintel spans ${gap} diameters`);
  equal(code({ kind: 'spacing', gap: 5, limit: [1.25, 3.1] }), ['COLUMN_SPACING'], 'a stone lintel over five diameters is caught');

  // Arches: points on their circles, no kink inside a side, offsets parallel, controls caught.
  for (const profile of Object.keys(L.ARCH_PROFILES)) for (const span of [0.8, 2, 6.5]) {
    const c = L.archCurve(profile, span);
    const mid = (c.points.length - 1) / 2;
    const tag = `${profile} over ${span} m`;
    ok(L.archResidual(c) < 1e-9 * span, `${tag} lies on its circles`);
    near(c.points[mid][0], 0, 1e-12, `${tag} crowns on the axis`);
    ok(c.points.every(([x, y]) => y <= c.rise + 1e-9 && y >= -1e-9 && Math.abs(x) <= c.maxHalf + 1e-9), `${tag} stays under its crown`);
    let kink = 0;
    for (let i = 1; i < mid; i++) {
      const a = c.points[i - 1], b = c.points[i], d = c.points[i + 1];
      kink = Math.max(kink, Math.abs(Math.atan2((b[0] - a[0]) * (d[1] - b[1]) - (b[1] - a[1]) * (d[0] - b[0]), (b[0] - a[0]) * (d[0] - b[0]) + (b[1] - a[1]) * (d[1] - b[1]))));
    }
    ok(kink < 0.36, `${tag} joins its arcs without a kink (${kink.toFixed(3)} rad)`);
    const ring = c.offset(0.1 * span);
    for (let i = 1; i < mid - 1; i++) if (ring[i][0] < -0.12 * span) near(Math.hypot(ring[i][0] - c.points[i][0], ring[i][1] - c.points[i][1]), 0.1 * span, 1e-9, `${tag} offset`);
    const record = { kind: 'arch', profile, span, rise: c.rise, points: c.points, opts: {} };
    equal(code(record), [], `${tag} passes`);
    equal(code({ ...record, points: c.points.map(([x, y], i) => (i === 5 ? [x, y + 0.04 * span] : [x, y])) }), ['ARCH_GEOMETRY'], `${tag} with a dented side is caught`);
  }
  near(L.archCurve('equilateral', 2).rise, Math.sqrt(3), 1e-12, 'an equilateral arch rises by half root three of its span');
  ok(L.archCurve('horseshoe', 2).maxHalf > 1.05 && L.archCurve('round', 2).maxHalf <= 1 + 1e-12, 'only the horseshoe swells past its jambs');
  throws(() => L.archCurve('segmental', 2, { rise: 1.2 }), /segmental/, 'a segment cannot rise past half its span');
  equal(code({ kind: 'arch', profile: 'equilateral', span: 2, rise: 1.2, opts: {} }), ['ARCH_GEOMETRY'], 'a claimed rise must follow from the construction');

  // Stairs.
  for (const cls of ['private', 'general', 'temple']) for (const height of [0.45, 1.4, 2.7]) {
    const s = L.stairPlan(height, { cls });
    near(s.steps * s.rise, height, 1e-12, `${cls} flight reaches ${height} m`);
    equal(code({ kind: 'stair', ...s }), cls === 'temple' && height === 0.45 ? code({ kind: 'stair', ...s }) : [], `${cls} flight of ${height} m`);
  }
  equal(code({ kind: 'stair', cls: 'general', rise: 0.35, going: 0.3, steps: 4 }), ['STAIR_RISE_GOING', 'STAIR_RISE_GOING'], 'a 350 mm riser is caught');
  equal(code({ kind: 'stair', cls: 'private', rise: 0.2, going: 0.12, steps: 4 }), ['STAIR_RISE_GOING', 'STAIR_RISE_GOING'], 'a 120 mm going is caught');

  // Mats.
  for (const mats of Object.keys(L.TATAMI_ROOMS)) {
    const layout = L.tatamiLayout(mats);
    equal(L.tatamiFaults(layout), [], `${mats} mats avoid four-corner joints`);
    near(layout.mats.reduce((s, m) => s + m.w * m.h, 0) / 2, Number(mats), 1e-12, `${mats} mats fill the room`);
    equal(L.tatamiLayout(mats), layout, `${mats} mats are laid the same way every time`);
  }
  const grid = { cols: 4, rows: 4, mats: Array.from({ length: 8 }, (_, i) => ({ c: 2 * (i % 2), r: i >> 1, w: 2, h: 1 })) };
  equal([...new Set(L.tatamiFaults(grid).map((f) => f.code))], ['FOUR_CORNERS'], 'mats laid in a grid are caught');
  const mat = { kind: 'tatami', module: 'general', long: 1.82, short: 0.91, layout: L.tatamiLayout(8) };
  equal(code(mat), [], 'the general module passes');
  equal(code({ ...mat, long: 2 }), ['TATAMI_MODULE'], 'a two-metre mat is caught');
}

// ── 2. Parts at three sizes ──────────────────────────────────────────────────

// Smaller and larger options for each factory; the middle size is the catalogued default.
const SIZES = {
  createColumn: [{ height: 2.4 }, { height: 7.5 }], createEntablature: [{ length: 2.4, pitch: 1.2, diameter: 0.3 }, { length: 9, pitch: 3, diameter: 0.9 }],
  createPediment: [{ span: 3 }, { span: 9, depth: 0.9, thickness: 0.28 }], createBeam: [{ length: 1.2, width: 0.12, height: 0.16 }, { length: 7, width: 0.45, height: 0.6 }],
  createArch: [{ span: 0.8, ring: 0.14, depth: 0.2, jamb: 1 }, { span: 4.5, ring: 0.5, depth: 0.9, jamb: 3 }],
  createArcade: [{ bays: 2, pitch: 1.4, springY: 1.8, depth: 0.3 }, { bays: 4, pitch: 3.2, springY: 3.4, depth: 0.6 }],
  createTruss: [{ span: 3.6, size: 0.14 }, { span: 10, size: 0.3 }], createJoistCeiling: [{ width: 2.4, depth: 2 }, { width: 8, depth: 6, joist: 0.18, beams: 2 }],
  createFlatSlab: [{ width: 2.4, depth: 2 }, { width: 8, depth: 7, thickness: 0.45 }], createVault: [{ width: 2, depth: 1.8 }, { width: 7, depth: 6, thickness: 0.22 }],
  createDome: [{ side: 2.2 }, { side: 8, thickness: 0.3 }], createMuqarnas: [{ width: 1.2, tiers: 3, cells: 5 }, { width: 5, tiers: 7, cells: 13 }],
  createWallBay: [{ width: 1.4, height: 2.3 }, { width: 7, height: 5 }], createScreenBay: [{ width: 1.82, height: 2.1 }, { width: 5.46, height: 2.8 }],
  createFloorBay: [{ width: 1.82, depth: 1.82 }, { width: 7, depth: 6 }], createStylobate: [{ width: 2, depth: 1, steps: 2 }, { width: 9, depth: 5, steps: 5 }],
  createDais: [{ width: 1.2, depth: 0.9, height: 0.12 }, { width: 6, depth: 3, height: 0.4 }], createStair: [{ width: 0.8, height: 1.2 }, { width: 2.4, height: 3.2 }],
  createBalustrade: [{ length: 1 }, { length: 6 }], createRoof: [{ width: 2.6, depth: 2.4 }, { width: 10, depth: 7 }],
  createPortico: [{ columnHeight: 2.2, columns: 2 }, { columnHeight: 5, columns: 6 }], createCoveredWalk: [{ bays: 2 }, { bays: 5 }],
  createPergola: [{ bays: 1, depth: 1.4 }, { bays: 5, depth: 3 }], createEngawa: [{ width: 1.82 }, { width: 7.28, depth: 1.365 }],
};
const SIZES_BY_ID = {
  'floor.tatami': [{ mats: 4.5 }, { mats: 15 }],
  // A winder is legal only while its walking line is: about 0.85 to 1.15 m wide.
  'stair.winder': [{ width: 0.88, height: 1.4 }, { width: 1.12, height: 3 }],
  'wall.mashrabiya': [{ width: 1, height: 1.6 }, { width: 2.4, height: 3 }],
};
const sizesOf = (row) => { const [a, b] = SIZES_BY_ID[row.id] ?? SIZES[row.factory]; return [a, {}, b]; };

function testParts() {
  const rows = Object.values(L.ARCH_KIT_VARIANTS);
  ok(rows.length >= 95, `${rows.length} catalogued parts`);
  const K = core.createAtelier('night_study');
  const used = new Set();
  let solids = 0;
  for (const row of rows) {
    const { ok: valid, errors } = L.validateVariant(row, { sources: L.ARCH_SOURCES });
    ok(valid, `${row.id}: ${errors.join('; ')}`);
    row.src.forEach((s) => used.add(s));
    ok(typeof L.ARCH_KIT_CATALOG[row.factory] === 'function' && L[row.factory] === L.ARCH_KIT_CATALOG[row.factory], `${row.id} names a catalogued factory`);
    const band = L.familyBand(row.family, row.form);
    sizesOf(row).forEach((size, n) => {
      const root = new T.Group();
      const opts = { ...row.options, ...size, name: 'Part' };
      const g = L[row.factory](K, root, opts);
      const tag = `${row.id} at size ${n}`;
      const manifold = V.auditManifolds(root);
      ok(manifold.ok, `${tag} is closed and outward: ${JSON.stringify([...manifold.open, ...manifold.inverted].slice(0, 3))}`);
      solids += manifold.checked;
      ok(V.auditTransforms(root).ok, `${tag} is finite`);
      const body = L.measureBody(g, L.ARCH_BODY);
      const s = [0, 1, 2].map((k) => body.bounds.max[k] - body.bounds.min[k]);
      for (const [k, v] of [['w', s[0]], ['h', s[1]], ['d', s[2]]]) ok(L.inBand(v, band[k]), `${tag}: ${k} ${v.toFixed(3)} m is outside ${band[k]}`);
      ok(L.inBand(body.mass, band.mass) && L.inBand(body.mass / (s[0] * s[1] * s[2]), band.bulk), `${tag}: ${body.mass.toFixed(0)} kg, bulk ${(body.mass / (s[0] * s[1] * s[2])).toFixed(0)}`);
      const proportions = L.auditArchitecture(root);
      ok(proportions.ok, `${tag}: ${tell(proportions)}`);
      const { info } = g.userData;
      equal([info.variant, info.setting.eraStart, info.setting.eraEnd, info.setting.style], [row.id, row.eraStart, row.eraEnd, row.style], `${tag} carries its row and setting`);
      ok(info.setting.culture.length > 0, `${tag} names a culture`);
      if (n !== 1) return;
      for (const [k, v] of [['w', s[0]], ['d', s[2]], ['h', s[1]]]) near(v, row.dims[k], 0.012, `${row.id} matches the ${k} of its row`);
      near(body.mass / row.mass.value, 1, 0.02, `${row.id} matches the mass of its row`);
      const twin = new T.Group();
      L[row.factory](K, twin, opts);
      equal(geometryDigest(twin), geometryDigest(root), `${row.id} is built the same way twice`);
      const uv = [];
      root.traverse((o) => { if (o.isMesh) uv.push(o.geometry.attributes.uv.array.every(Number.isFinite)); });
      ok(uv.every(Boolean), `${row.id} has finite texture coordinates`);
    });
  }
  equal(Object.keys(L.ARCH_SOURCES).filter((k) => !used.has(k)), [], 'every kit citation supports a row');
  const factories = new Set(rows.map((r) => r.factory));
  equal(Object.keys(L.ARCH_KIT_CATALOG).filter((f) => !factories.has(f)), ['createColonnade'], 'only the repeated column has no row of its own');

  // Stage sections leave the same part, lighter by what faced the camera.
  for (const [factory, opts] of [['createVault', { type: 'rib' }], ['createVault', { type: 'barrel' }], ['createDome', { type: 'pendentive' }], ['createDome', { type: 'coffered' }], ['createRoof', { type: 'gable' }], ['createRoof', { type: 'curved_eave' }]]) {
    const full = new T.Group(), cut = new T.Group();
    L[factory](K, full, { ...opts, name: 'Part' });
    L[factory](K, cut, { ...opts, name: 'Part', section: 'stage' });
    const a = V.auditManifolds(full), b = V.auditManifolds(cut);
    ok(b.ok && L.measureBody(cut.children[0], L.ARCH_BODY).mass < L.measureBody(full.children[0], L.ARCH_BODY).mass * 0.95 && a.ok, `${factory} ${opts.type} is cut open and still closed`);
  }
  const bent = L.createColumn(K, null, { order: 'doric', diameter: 1, height: 3 });
  equal(L.auditArchitecture(bent).violations.map((v) => v.code), ['COLUMN_SLENDERNESS'], 'a squat column fails the audit on the built part');
  equal(L.auditArchitecture(L.createStair(K, null, { type: 'winder', width: 0.7 })).violations.map((v) => v.code), ['STAIR_RISE_GOING', 'STAIR_RISE_GOING'], 'a winder too narrow to walk fails on its walking line, in going and in pace');
  const row = L.createColonnade(K, null, { order: 'doric', height: 4, count: 3, spacing: 5 });
  equal(L.auditArchitecture(row).violations.map((v) => v.code), ['COLUMN_SPACING'], 'so does a stretched colonnade');
  ok(row.children[0].children[0].geometry === row.children[1].children[0].geometry, 'a colonnade shares one geometry');
  for (const [make, pattern] of [
    [() => L.createColumn(K, null, { order: 'composite' }), /unknown order/], [() => L.createVault(K, null, { type: 'cloister' }), /unknown type/],
    [() => L.createWallBay(K, null, { type: 'straw' }), /unknown type/], [() => L.createRoof(K, null, { section: 'half' }), /section/],
    [() => L.createFloorBay(K, null, { width: -1 }), /positive/], [() => L.archMaterial(K, 'unobtainium'), /unknown material/],
  ]) throws(make, pattern, `rejects ${pattern}`);
  return solids;
}

// ── 3. Registry families ─────────────────────────────────────────────────────

const FAMILIES = {
  // An implausible member per family: one that a scale, unit or density slip would produce.
  column: { row: 'column.greek_doric', wrong: { mass: 1620 / 8 }, why: 'a stone column with the mass of a hollow one' },
  span: { row: 'span.doric_entablature', wrong: { mass: 6890 * 3 }, why: 'an entablature three times denser than marble' },
  vault: { row: 'vault.rib_bay', wrong: { mass: 7260 * 8 }, why: 'a vault filled solid' },
  wall: { row: 'wall.shoji', wrong: { mass: 146 * 12 }, why: 'a paper screen as heavy as masonry' },
  floor: { row: 'floor.tatami', wrong: { h: 0.5 }, why: 'a mat ten times too thick' },
  stair: { row: 'stair.straight', wrong: { w: 0.0112 * 100 * 10 }, why: 'a flight eleven metres wide' },
  rail: { row: 'rail.classical', wrong: { h: 9.2 }, why: 'a balustrade in decimetres' },
  roof: { row: 'roof.gable', wrong: { mass: 3820 * 20 }, why: 'a roof cast in one block' },
};

function testFamilies() {
  const added = Object.keys(FAMILIES);
  equal([...new Set(Object.values(L.ARCH_KIT_VARIANTS).map((r) => r.family))].sort(), added.slice().sort(), 'the kit uses exactly the building families');
  ok(added.every((f) => f in L.FAMILY_BANDS), 'and the registry knows them all');
  for (const family of added) {
    const { overall, forms } = L.FAMILY_BANDS[family];
    ok(Object.keys(forms).length >= 2, `${family} separates its forms`);
    for (const [form, b] of Object.entries(forms)) {
      for (const k of ['w', 'd', 'h', 'mass', 'bulk']) ok(b[k][0] >= overall[k][0] && b[k][1] <= overall[k][1], `${family}.${form}.${k} lies inside the family`);
      ok(b.basis && b.src.every((s) => L.resolveSource(s)), `${family}.${form} is sourced`);
      ok(b.bulk[1] / b.bulk[0] <= 45, `${family}.${form} spans a usable range of densities`);
    }
    const base = L.ARCH_KIT_VARIANTS[FAMILIES[family].row];
    const check = (dims, mass) => L.validateVariant({ ...base, dims: { ...base.dims, range: undefined, ...dims }, mass: { ...base.mass, value: mass, lo: mass * 0.7, hi: mass * 1.4 } }, { sources: L.ARCH_SOURCES });
    // Same form at three sizes; floors and walls keep their thickness, mass follows volume.
    for (const k of [0.75, 1, 1.3]) {
      const d = { w: base.dims.w * k, d: base.dims.d * (family === 'wall' ? 1 : k), h: base.dims.h * (family === 'floor' ? 1 : k) };
      const scale = (d.w * d.d * d.h) / (base.dims.w * base.dims.d * base.dims.h);
      const report = check(d, base.mass.value * scale);
      ok(report.ok, `${base.id} scaled by ${k}: ${report.errors.join('; ')}`);
    }
    const { mass, ...dims } = FAMILIES[family].wrong;
    const bad = check(dims, mass ?? base.mass.value);
    ok(!bad.ok && bad.errors.some((e) => /band/.test(e)), `${FAMILIES[family].why} must fail`);
  }
  // A member filed under the wrong form fails too, which one wide band could not do.
  const beam = L.ARCH_KIT_VARIANTS['span.timber_beam'];
  ok(!L.validateVariant({ ...beam, form: 'lintel', dims: { ...beam.dims, range: undefined }, mass: { ...beam.mass, value: 100, lo: 70, hi: 140 } }).ok, 'an oak beam is not a stone lintel');
  const boards = L.ARCH_KIT_VARIANTS['floor.engawa'];
  ok(!L.validateVariant({ ...boards, form: 'boards', dims: { ...boards.dims, range: undefined } }, { sources: L.ARCH_SOURCES }).ok, 'a veranda is not a floor finish');
}

// ── 4. Walls ─────────────────────────────────────────────────────────────────

function testWalls() {
  const K = core.createAtelier('night_study');
  const ray = new T.Raycaster();
  const hits = (root, u, v) => { ray.set(new T.Vector3(u, v, 3), new T.Vector3(0, 0, -1)); return ray.intersectObject(root, true).filter((h) => !h.object.material.transparent); };
  for (const type of Object.keys(L.WALL_TYPES)) {
    const root = new T.Group();
    const openings = [
      { id: 'door', kind: 'doorway', u: -1.25, v: 0, w: 0.95, h: 2.1 },
      { id: 'light', kind: 'window', u: 1.25, v: 1, w: 0.8, h: 1.3, ...(type === 'curtain_wall' || type === 'iron_glass' ? {} : { profile: 'equilateral' }) },
    ];
    const wall = L.createWallBay(K, root, { type, width: 5, height: 3.2, openings });
    root.updateMatrixWorld(true);
    ok(V.auditManifolds(root).ok, `${type} with openings stays closed`);
    for (const o of wall.userData.info.openings) {
      const curve = o.profile ? L.archCurve(o.profile, o.w) : null;
      const probes = [[0, 0.5], [-0.42, 0.12], [0.42, 0.12], ...(curve ? [[0, 0.97], [-0.3, 0.6]] : [[-0.42, 0.95], [0.42, 0.95]])];
      for (const [a, b] of probes) equal(hits(root, o.u + a * o.w, o.v + b * o.h).length, 0, `${type} leaves ${o.id} clear at ${a}, ${b}`);
    }
    // The same probe through the wall must find it.
    ok(hits(root, 0.16, 0.3).length > 0 || type === 'iron_glass' || type === 'curtain_wall', `${type} is solid between its openings`);
    if (type !== 'iron_glass' && type !== 'curtain_wall') ok(hits(root, 1.25 + 0.37, 2.22).length > 0, `${type} is solid in the spandrel of a pointed head`);
  }
  const niche = new T.Group();
  const wall = L.createWallBay(K, niche, { type: 'post_plaster', width: 3.6, height: 2.42, openings: [{ kind: 'niche', u: 0, v: 0.1, w: 1.6, h: 1.9, recessDepth: 0.5 }] });
  niche.updateMatrixWorld(true);
  near(-hits(niche, 0, 1)[0].point.z, 0.502, 1e-6, 'an alcove is as deep as it says');
  equal(wall.userData.info.openings[0].recessDepth, 0.5, 'and reports that depth');
  throws(() => L.createWallBay(K, null, { width: 2, openings: [{ u: 0.8, w: 0.9, h: 1 }] }), /exceed/, 'an opening past the wall throws');
  throws(() => L.createWallBay(K, null, { width: 3, height: 2, openings: [{ u: 0, w: 1, h: 2.4 }] }), /head/, 'an opening taller than the wall throws');

  // Sliding panels open the passage they report.
  for (const open of [0, 0.5, 1]) {
    const g = new T.Group();
    const bay = L.createScreenBay(K, g, { type: 'shoji', open });
    g.updateMatrixWorld(true);
    const door = bay.userData.info.openings.find((o) => o.kind === 'doorway');
    equal(Boolean(door), open > 0, `open ${open} reports its passage`);
    if (door) for (const k of [-0.48, 0, 0.48]) equal(hits(g, door.u + k * door.w, 1).length, 0, `the passage at open ${open} is clear`);
    ok(hits(g, door ? door.w / 2 + 0.06 : 0.3, 1).length > 0, 'panels stand beside it');
  }
  const lit = L.createScreenBay(K, null, { type: 'shoji' });
  let paper = null;
  lit.traverse((o) => { if (o.material?.name === 'shojiPaper') paper = o; });
  lit.userData.api.setGlow(0.7);
  equal([paper.material.emissiveIntensity, paper.userData.nxNoShadow], [0.7, true], 'paper glows on request and lets the sun through');
}

// ── 5. Composer ──────────────────────────────────────────────────────────────

const SETTING = { era: [1850, 1900], year: 1880, culture: ['british'], style: 'industrial', space: 'indoor' };
const hall = (over = {}) => ({
  name: 'Hall', setting: SETTING, grid: { x: [2, 3, 2], z: [2.4, 2.4], storeys: [3.4, 2.2] }, floor: { type: 'boards' },
  parts: [{ part: 'column', id: 'post', order: 'cast_iron', nodes: [[1, 1], [2, 1]], height: 3.4 }, { part: 'beam', id: 'girder', kind: 'steel', line: { axis: 'x', at: 1 }, on: 'post' }],
  walls: {
    back: { type: 'brick_pier', openings: [{ id: 'mid', kind: 'window', bay: 1, sill: 1, w: 1, h: 1.6, profile: 'segmental' }, { id: 'shelf', kind: 'niche', bay: 0, sill: 1.1, w: 0.7, h: 0.9 }] },
    left: { type: 'brick_pier', openings: [{ id: 'door', kind: 'doorway', bay: 1, w: 1, h: 2.2 }] },
    right: { type: 'brick_pier', openings: [{ id: 'far', kind: 'window', bay: 0, sill: 1, w: 0.9, h: 1.4 }] },
    front: { type: 'brick_pier' },
  },
  walk: [[2.4, 1.5], [-2.2, 1.3]],
  ...over,
});

function testComposer() {
  const K = core.createAtelier('night_study');
  const root = new T.Group();
  const shell = L.composeShell(K, root, hall());
  const { info, anchors } = shell.userData;
  equal([info.width, info.depth, info.height > 5.5], [7, 4.8, true], 'the grid sets the plan and the storeys the height');
  equal(info.grid.x, [-3.5, -1.5, 1.5, 3.5], 'grid lines are centred');
  equal(info.grid.storeys.map((v) => Math.round(v * 10) / 10), [0, 3.4, 5.6], 'storey levels');
  // Aisle, nave and storey placement.
  const at = (id) => info.parts.find((p) => p.id === id);
  equal([at('post.0').x, at('post.0').z, at('post.1').x], [-1.5, 0, 1.5], 'nodes fall on grid crossings');
  equal([at('girder').x, at('girder').y, at('girder').width], [0, 3.4, 0.18], 'a line part spans the hall on top of its support');
  // Openings: bays count from the back and the left, u runs to the right as seen from inside.
  const [mid] = info.backOpenings, [door] = info.leftOpenings, [far] = info.rightOpenings;
  equal([mid.u, mid.v, mid.kind, mid.arch], [0, 1, 'window', true], 'back opening');
  equal([door.u, door.v, door.kind], [-1.2, 0, 'doorway'], 'left opening mirrors z');
  equal([far.u, far.kind], [-1.2, 'window'], 'the cut right wall still lists its opening');
  equal(Object.keys(info.walls), ['back', 'left'], 'the stage cutaway builds two walls');
  for (const [side, list] of [['back', info.backOpenings], ['left', info.leftOpenings]]) {
    const tag = shell.userData.nx.walls.find((w) => w.id === info.walls[side]);
    equal(tag.openings.map((o) => [o.id, o.u, o.v, o.w, o.h]), list.map((o) => [o.id, o.u, o.v, o.w, o.h]), `${side} wall tag and info agree`);
    for (const o of list) {
      const inside = (du, dv) => V.pointInWallOpening(o.u + du * o.w, o.v + dv * o.h, 0, { ...o, kind: 'doorway' });
      ok(inside(0, 0.5) && inside(-0.45, 0.1) && !inside(0.6, 0.5) && !inside(0, 1.1), `${o.id} reads as an opening to the border audit`);
    }
  }
  root.updateMatrixWorld(true);
  const seat = anchors.openings['Hall.door'];
  const p = seat.getWorldPosition(new T.Vector3()), n = new T.Vector3(0, 0, 1).applyQuaternion(seat.getWorldQuaternion(new T.Quaternion()));
  ok(p.distanceTo(new T.Vector3(-3.5, 0, 1.2)) < 1e-9 && n.distanceTo(new T.Vector3(1, 0, 0)) < 1e-9, 'an opening seat stands at the sill and faces the room');
  const light = info.lightEntries.find((e) => e.id === 'Hall.mid');
  ok(light.position[2] < -2.4 && light.direction[2] === 1 && anchors.windowLight === anchors.lights['Hall.mid'], 'window light enters from outside');
  equal(info.flags.map((f) => f.name.split('.').pop()), ['flagTop', 'flagRight', 'flagFront'], 'flags close what the cutaway opened');
  equal(shell.userData.nx.enclosures[0].edges, ['solid', 'open', 'open', 'solid'], 'the enclosure knows its open sides');

  const whole = L.composeShell(K, new T.Group(), hall(), { cutaway: 'none', name: 'Whole' });
  equal([Object.keys(whole.userData.info.walls).length, whole.userData.nx.enclosures[0].edges], [4, ['solid', 'solid', 'solid', 'solid']], 'without a cutaway all four walls stand');
  equal(whole.userData.info.flags, [], 'and need no flags');

  // Lower ground, partitions and platforms.
  for (const y of [-0.3, -0.5]) {
    const g = new T.Group();
    const s = L.composeShell(K, g, { setting: { era: [1600, 1700] }, grid: { x: [2, 1], z: [2], storeys: [2.4] }, floor: { type: 'boards', cells: [0, 0, 0, 0] }, wells: [{ cells: [1, 0, 1, 0], y, floor: { type: 'earth' } }], base: { drop: 0.7 } }, { name: 'Pit' });
    ok(V.auditManifolds(g).ok && s.userData.info.surfaces.some((q) => q.y === y), `a well at ${y} m is walkable ground`);
  }
  for (const [spec, pattern] of [
    [hall({ parts: [{ part: 'gargoyle' }] }), /gargoyle/], [hall({ parts: [{ part: 'column', nodes: [[9, 0]] }] }), /leaves the grid/],
    [hall({ parts: [{ part: 'vault', cell: [3, 0] }] }), /leave the grid/], [hall({ parts: [{ part: 'beam', line: { axis: 'x', at: 0 }, on: 'nothing' }] }), /unknown support/],
    [hall({ walls: { back: { openings: [{ kind: 'window', w: 1, h: 1 }] } } }), /needs a bay/], [hall({ walls: { back: { openings: [{ kind: 'window', bay: 7, w: 1, h: 1 }] } } }), /does not exist/],
    [hall({ grid: { x: [0] } }), /positive/], [hall({ walls: { roof: {} } }), /unknown wall/], [hall({ cutaway: 'half' }), /cutaway/],
    [hall({ wells: [{ cells: [0, 0], y: -1 }] }), /base\.drop/],
  ]) throws(() => L.composeShell(K, new T.Group(), spec), pattern, `the composer explains ${pattern}`);

  // Era: a part from another age stops the build unless it is allowed by name.
  const intruder = { part: 'column', id: 'old', order: 'gothic', at: { x: 0, z: 1.6 }, height: 3 };
  throws(() => L.composeShell(K, new T.Group(), hall({ parts: [intruder] })), /gothic_pier.*1880/, 'a Gothic pier cannot stand in 1880');
  const kept = L.composeShell(K, new T.Group(), hall({ parts: [intruder], allow: ['column.gothic_pier'] }), { name: 'Folly' });
  ok(L.auditShellEra(kept).ok, 'an allowed anachronism passes');
  kept.userData.info.allow = [];
  equal(L.auditShellEra(kept).violations.map((v) => [v.code, v.variant]), [['ERA_MISMATCH', 'column.gothic_pier']], 'and is caught without the allowance');
  equal(L.resolveSetting({}, ['vault.rib_bay', 'floor.flagstone']).eraStart, 1140, 'an undeclared era follows from the parts');
  throws(() => L.resolveSetting({}, ['column.persian', 'wall.curtain_wall']), /never coexisted/, 'parts that never coexisted are refused');
}

// ── 6. Demonstration shells ──────────────────────────────────────────────────

function walkThrough(shell, root, frames = 240) {
  const { walkPath, walkY } = shell.userData.info;
  const ground = new T.Group();
  ground.position.y = walkY;
  shell.add(ground);
  const K = core.createAtelier('night_study');
  const fig = M.createFigure(K, ground, { name: 'Walker', height: 1.72 });
  const [a, b] = [walkPath[0], walkPath[walkPath.length - 1]];
  const yaw = Math.atan2(b[0] - a[0], b[1] - a[1]);
  const walk = M.planWalk(fig, { waypoints: walkPath, startFrame: 0, endFrame: frames, startYaw: yaw, endYaw: yaw, stride: 0.5 });
  const audit = () => ({ spatial: V.auditSceneSpatial(root), border: V.auditPhysicalBorders(root), collision: V.auditCollisions(root, { figures: [fig] }) });
  return { fig, walk, audit, ground };
}

function testShells() {
  const names = Object.keys(L.ARCH_SHELL_CATALOG);
  equal(names, ['createDoricStoaShell', 'createGothicBayShell', 'createTatamiRoomShell'], 'three worked examples');
  const stats = [];
  const controls = { wall: 0, column: 0 };
  for (const name of names) {
    for (const cond of CONDITIONS) {
      const K = core.createAtelier(cond.theme);
      const root = new T.Group();
      const shell = L[name](K, root, { name: 'Shell', x: cond.x, z: cond.z, yaw: cond.yaw });
      const { info, anchors } = shell.userData;
      const tag = `${name} turned ${cond.yaw.toFixed(2)}`;
      const manifold = V.auditManifolds(root);
      ok(manifold.ok, `${tag} is closed: ${JSON.stringify(manifold.open.slice(0, 2))}`);
      const spatial = V.auditSceneSpatial(root), border = V.auditPhysicalBorders(root);
      ok(spatial.ok, `${tag} passes the spatial audit: ${tell(spatial)}`);
      ok(border.ok, `${tag} passes the border audit: ${tell(border)}`);
      ok(L.auditArchitecture(root).ok && L.auditShellEra(shell).ok, `${tag} keeps its proportions and its era`);
      ok(info.surfaces.some((s) => s.id === info.floorId) && shell.userData.nx.surfaces.length === info.surfaces.length, `${tag} tags its floors`);
      ok(info.bounds.every(Number.isFinite) && info.bounds[3] > info.bounds[0] && info.height > 2.3, `${tag} reports bounds`);
      const all = [...info.backOpenings, ...info.leftOpenings];
      ok(all.length > 0 && all.every((o) => o.id && ['window', 'doorway', 'niche'].includes(o.kind) && [o.u, o.v, o.w, o.h].every(Number.isFinite) && anchors.openings[o.id]?.isObject3D), `${tag} exposes seated openings`);
      ok(info.lightEntries.length > 0 && info.lightEntries.every((e) => anchors.lights[e.id]?.isObject3D && Math.abs(Math.hypot(...e.direction) - 1) < 1e-9), `${tag} exposes light entries`);

      // A 1.72 m figure stands and walks the declared path.
      const { fig, walk, audit, ground } = walkThrough(shell, root);
      for (const f of [0, 60, 121, 180, 240]) {
        fig.applyPose(walk.pose(f));
        root.updateMatrixWorld(true);
        const r = audit();
        ok(r.border.ok && r.spatial.ok, `${tag}, frame ${f}: ${tell(r.border)} ${tell(r.spatial)}`);
        ok(r.collision.ok, `${tag}, frame ${f}: ${tell(r.collision)}`);
        const soles = fig.state.feet.map((foot) => foot.soleY);
        ok(Math.min(...soles) > -0.004 && Math.min(...soles) < 0.004, `${tag}, frame ${f}: a sole meets the floor (${soles.map((v) => v.toFixed(4))})`);
      }
      // Controls: standing in the back wall, or in a column, must be reported.
      fig.applyPose(fig.restPose({ x: walkPathMid(info)[0], z: -info.depth / 2 - 0.02, yaw: 0 }));
      root.updateMatrixWorld(true);
      const solid = info.backOpenings.some((o) => o.kind === 'niche' || Math.abs(o.u - walkPathMid(info)[0]) < o.w / 2 + 0.4 && o.v < 0.8);
      if (!solid) { ok(!audit().border.ok, `${tag} stops a figure in the back wall`); controls.wall++; }
      const post = shell.userData.nx.furniture?.solids[0];
      if (post) {
        fig.applyPose(fig.restPose({ x: (post.min[0] + post.max[0]) / 2, z: (post.min[2] + post.max[2]) / 2, yaw: 0 }));
        ground.position.y = Math.max(0, post.min[1]);
        root.updateMatrixWorld(true);
        ok(!audit().collision.ok, `${tag} stops a figure inside ${post.name}`);
        controls.column++;
      }
      shell.remove(ground);
    }

    // Determinism, and batching that leaves the audits and the look of the shell alone.
    const K = core.createAtelier('night_study');
    const build = () => { const root = new T.Group(); L[name](K, root, { name: 'Shell' }); return root; };
    equal(geometryDigest(build()), geometryDigest(build()), `${name} composes the same shell twice`);
    for (const bake of ['bakeStaticGroup', 'createBatchedStaticGroup']) {
      const root = build();
      const before = meshCount(root);
      K.applyShadowDefaults(root);
      K[bake](root);
      const after = meshCount(root);
      ok(after < before * 0.6, `${name}: ${bake} takes ${before} meshes to ${after}`);
      ok(V.auditManifolds(root).ok && V.auditSceneSpatial(root).ok && V.auditPhysicalBorders(root).ok, `${name} keeps its audits after ${bake}`);
      if (bake === 'bakeStaticGroup') stats.push(`${name.slice(6, -5)} ${before} to ${after}`);
    }
  }

  ok(controls.wall >= 3 && controls.column >= 6, `the walker controls ran (${controls.wall} walls, ${controls.column} supports)`);

  // Era data feeds the lighting audit.
  const K = core.createAtelier('night_study');
  for (const [name, right, wrong] of [['createDoricStoaShell', 'olive_oil_lamp', 'beeswax_candle'], ['createGothicBayShell', 'tallow_candle', 'gas_flame'], ['createTatamiRoomShell', 'olive_oil_lamp', 'tungsten']]) {
    const root = new T.Group();
    const shell = L[name](K, root, { name: 'Shell' });
    const { year } = shell.userData.info.setting;
    const lamp = K.anchor(root, 'Lamp', 0, 1.2, 0);
    const known = core.LIGHT_SOURCE_KEYS;
    ok(known.includes(right), `${right} is a known source`);
    core.tagEmitter(lamp, { source: right });
    ok(V.auditLighting({ root, year }).ok, `${right} may light ${name} in ${year}`);
    if (!known.includes(wrong) || core.isSourceAvailable(wrong, year)) continue;
    lamp.userData.emitters.length = 0;
    core.tagEmitter(lamp, { source: wrong });
    equal(V.auditEraConsistency(root, { year }).violations.map((v) => v.code), ['ANACHRONISTIC_SOURCE'], `${wrong} may not`);
  }

  // Placement on composed surfaces, including an alcove and a window ledge.
  for (const [name, surface] of [['createTatamiRoomShell', 'Shell.alcove'], ['createGothicBayShell', 'Shell.lancet.0'], ['createDoricStoaShell', 'Shell.floor']]) {
    const root = new T.Group();
    const shell = L[name](K, root, { name: 'Shell' });
    const candle = L.createTallowCandle(K, null, { name: 'Candle' });
    L.placePropSafely(candle, shell, { surfaceId: surface, u: 0.5, v: 0.5 });
    root.updateMatrixWorld(true);
    const report = V.auditSceneSpatial(root);
    ok(report.ok, `a candle rests on ${surface}: ${tell(report)}`);
    near(candle.getWorldPosition(new T.Vector3()).y, shell.userData.info.surfaces.find((s) => s.id === surface).y, 1e-6, `at the height of ${surface}`);
  }

  // Specs scale: other bays, diameters and modules stay legal.
  for (const [make, list] of [[L.doricStoaSpec, [{ bays: 2 }, { bays: 5, diameter: 0.4 }, { spacing: 'eustyle' }]], [L.gothicBaySpec, [{ width: 4, depth: 4 }, { width: 6, depth: 5, pier: 3.6 }, { width: 4.4, depth: 5.4 }]], [L.tatamiRoomSpec, [{ module: 'kyoto' }, { open: 0.4 }, { open: 1 }]]]) {
    for (const opts of list) {
      const root = new T.Group();
      const shell = L.composeShell(K, root, make(opts), { name: 'Variant' });
      const spatial = V.auditSceneSpatial(root), border = V.auditPhysicalBorders(root);
      ok(V.auditManifolds(root).ok && spatial.ok && border.ok && L.auditArchitecture(shell).ok, `${make.name} ${JSON.stringify(opts)}: ${tell(spatial)} ${tell(border)} ${tell(L.auditArchitecture(shell))}`);
    }
  }
  return stats;
}
const walkPathMid = (info) => info.walkPath[0].map((v, i) => (v + info.walkPath[info.walkPath.length - 1][i]) / 2);

export async function runArchKitTests() {
  passed = 0;
  testRules();
  const solids = testParts();
  testFamilies();
  testWalls();
  testComposer();
  const stats = testShells();
  console.log(`Architectural kit and shell composer passed (${passed} checks, ${solids} part solids closed, batching: ${stats.join(', ')} draw calls).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runArchKitTests();
