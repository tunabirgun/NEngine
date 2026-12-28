#!/usr/bin/env node
/**
 * NEngine Physical Properties, Interaction Anchors & Plausibility Gates Verification Suite
 *
 *   1. Registry provenance: every number has a basis and a source that resolves
 *   2. Centre of mass: `[x, z]` and `[x, y, z]` mean the same to all four placement auditors
 *   3. Rigid bodies: mesh integration against closed forms, composition, liquids
 *   4. Overturning, pendulum, damping, closer and hand-force helpers
 *   5. Variant schema: accepted rows, rejected rows, queries, rows against built geometry
 *   6. Anchor contract: axis conventions, motion signs, retrofitted objects, rejected frames
 *   7. Extended atelier materials and lazy catalog subpaths
 *   8. Six plausibility gates, each over three conditions with a synthetic negative control
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as NEngine from '../src/index.js';
import { THREE, createAtelier } from '../src/core/index.js';
import * as L from '../src/library/index.js';
import * as V from '../src/validation/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const DEG = Math.PI / 180;
const CONDITIONS = [
  { theme: 'night_study', yaw: 0, scale: 1 },
  { theme: 'archival_paper', yaw: Math.PI / 2, scale: 1.05 },
  { theme: 'night_study', yaw: -0.57, scale: 0.95 },
];

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const equal = (a, b, message) => { assert.deepEqual(a, b, message); passed++; };
const near = (a, b, tol, message) => {
  assert.ok(Math.abs(a - b) <= tol, `${message}: ${a} is not within ${tol} of ${b}`);
  passed++;
};
const throws = (fn, pattern, message) => { assert.throws(fn, pattern, message); passed++; };
const codes = (report) => report.violations.map((v) => `${v.code}/${v.subcode}`).sort();
const found = (report, code, subcode) => report.violations.find((v) => v.code === code && v.subcode === subcode);

function stage({ yaw = 0, scale = 1 } = {}) {
  const root = new THREE.Group();
  const spot = new THREE.Group();
  spot.position.set(1.3, 0, -0.8);
  spot.rotation.y = yaw;
  spot.scale.setScalar(scale);
  root.add(spot);
  return { root, spot };
}

const baseRow = (over) => ({
  id: 'vessel.test_jar', family: 'vessel', label: 'Test jar', eraStart: 1950, eraEnd: null, culture: ['test'],
  style: 'plain', status: 'reconstruction', dims: { w: 0.16, d: 0.16, h: 0.24, basis: 'assumed', src: 'ASSUMED' },
  materials: ['stoneware'], mass: { value: 2.2, lo: 1.2, hi: 13, basis: 'assumed', src: 'ASSUMED' }, src: ['ASSUMED'], ...over,
});

// ── 1. Registry ──────────────────────────────────────────────────────────────

function testRegistry() {
  const text = fs.readFileSync(path.join(here, '../src/library/physical.js'), 'utf8');
  ok(!/^\s*import\s/m.test(text), 'the registry imports nothing, so it loads without a renderer');

  // Every measured quantity in the tables, however deep, must be traceable.
  let quantities = 0;
  const walk = (node, where) => {
    if (!node || typeof node !== 'object') return;
    if ('basis' in node) {
      quantities++;
      assert.ok(L.BASIS.includes(node.basis), `${where}: basis ${node.basis}`);
      const keys = Array.isArray(node.src) ? node.src : [node.src];
      for (const key of keys) assert.ok(L.resolveSource(key), `${where}: source ${key} does not resolve`);
      if (typeof node.value === 'number') assert.ok(node.lo <= node.value && node.value <= node.hi, `${where}: ${node.lo} <= ${node.value} <= ${node.hi}`);
      else if ('value' in node) assert.ok(typeof node.value === 'string' && node.value.length > 0, `${where}: observation value must be a non-empty string`);
    }
    for (const [k, v] of Object.entries(node)) if (k !== 'src') walk(v, `${where}.${k}`);
  };
  walk(L.MATERIALS, 'MATERIALS');
  walk(L.FRICTION, 'FRICTION');
  walk(L.FAMILY_BANDS, 'FAMILY_BANDS');
  walk(L.SUSPENSION_DAMPING, 'SUSPENSION_DAMPING');
  walk(L.OPENING_FORCE_LIMITS, 'OPENING_FORCE_LIMITS');
  ok(quantities > 400, `only ${quantities} sourced quantities were found`);
  for (const [key, m] of Object.entries(L.MATERIALS)) {
    assert.ok(m.density.value > 0 && m.density.basis && m.roughness.basis && m.restitution.basis, `${key} lacks a sourced property`);
  }
  for (const c of L.CLOSER_SIZES) assert.ok(L.resolveSource(c.src));
  for (const [key, citation] of Object.entries(L.SOURCES)) {
    assert.ok(typeof citation === 'string' && citation.length > 8 && !/\/(Users|home|private|var)\/|file:|\.md\b/.test(citation), `${key}: ${citation}`);
  }
  ok(L.resolveSource('NOT_A_SOURCE') === null, 'an unknown source key must not resolve');
  ok(L.resolveSource('EXTRA', { EXTRA: 'Somebody (2001), Something' }) !== null, 'catalogs may bring their own citations');

  const families = ['chair', 'sofa', 'table', 'vessel', 'chandelier', 'screen', 'book', 'door', 'window', 'smoking', 'stick'];
  ok(families.every((f) => L.familyBand(f)?.w.length === 2), 'all eleven catalog families have bands');
  ok(Object.isFrozen(L.MATERIALS.oak.density) && Object.isFrozen(L.FAMILY_BANDS.chair.overall), 'tables are frozen to the leaves');
  equal(L.frictionBetween('steel', 'oak'), L.frictionBetween('oak', 'steel'), 'friction does not depend on argument order');
  near(L.paneTransmission(1.52), 0.918, 0.001, 'two-surface transmission of soda glass');
  throws(() => L.getMaterial('unobtainium'), /unobtainium/, 'an unknown material throws');
}

// ── 2. Centre of mass ────────────────────────────────────────────────────────

function testCentreOfMass() {
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    const build = (com, { bx = null, zone = false } = {}) => {
      const { root, spot } = stage(cond);
      const table = L.createSeminarTable(K, spot, { name: 'Table' });
      const topY = table.userData.nx.surfaces[0].topY;
      const place = (name, x, own) => {
        const g = K.group(table, x, topY, 0);
        g.name = name;
        K.boxOn(g, K.m.oak, 0, 0, 0, 0.2, 0.6, 0.2);
        V.tagProp(g, { id: name, com: own });
      };
      place('A', 0, com);
      if (bx !== null) place('B', bx, null);
      if (zone) V.tagExclusionZone(table, { id: 'Zone', shape: 'cylinder', center: [0.01, 0.01], radius: 0.06, yMin: 0, yMax: 2 });
      return root;
    };
    const strip = (r) => r.violations.map((v) => [v.code, v.subcode ?? null, v.measured, v.at ?? null, v.suggestedFix?.world ?? null]);
    // The 3-part height is taller than the table is deep: read as z it would leave the table.
    const cases = [[[0, 0], [0, 0.95, 0]], [[0.02, 0.05], [0.02, 0.3, 0.05]], [[-0.03, 0.04], [-0.03, 0.55, 0.04]]];
    for (const [two, three] of cases) {
      equal(strip(V.auditEdgeLimits(build(three))), strip(V.auditEdgeLimits(build(two))), 'edge limits read both forms alike');
      equal(strip(V.auditSceneSpatial(build(three))), strip(V.auditSceneSpatial(build(two))), 'spatial audit reads both forms alike');
      const borders = strip(V.auditPhysicalBorders(build(three, { zone: true })));
      ok(borders.some((v) => v[0] === 'EXCLUSION_ZONE_BREACH'), 'the zone probe reports a position taken from the centre of mass');
      equal(borders, strip(V.auditPhysicalBorders(build(two, { zone: true }))), 'physical borders read both forms alike');
      const collisions = strip(V.auditCollisions(build(three, { bx: 0.12 })));
      ok(collisions.some((v) => v[0] === 'PROP_FULL_HULL_OVERLAP'), 'the pair probe reports a separation taken from the centre of mass');
      equal(collisions, strip(V.auditCollisions(build(two, { bx: 0.12 }))), 'collision gates read both forms alike');
    }
    // Negative controls: a displaced third component must be noticed as z by every auditor.
    ok(found(V.auditEdgeLimits(build([0, 0.3, 0.4])), 'COM_UNSTABLE', 'self_tipping'), 'edge limits catch a displaced z');
    ok(found(V.auditSceneSpatial(build([0, 0.3, 0.4])), 'COM_UNSTABLE', 'self_tipping'), 'spatial audit catches a displaced z');
    assert.notDeepEqual(strip(V.auditPhysicalBorders(build([0, 0.3, 0.08], { zone: true }))), strip(V.auditPhysicalBorders(build([0, 0.3, 0], { zone: true }))));
    assert.notDeepEqual(strip(V.auditCollisions(build([0, 0.3, 0.08], { bx: 0.12 }))), strip(V.auditCollisions(build([0, 0.3, 0], { bx: 0.12 }))));
    passed += 2;

    // Furniture accepts the same forms.
    const { spot } = stage(cond);
    const g = K.group(spot);
    K.boxOn(g, K.m.oak, 0, 0, 0, 0.4, 0.5, 0.4);
    const solids = [{ name: 'b', min: [-0.2, 0, -0.2], max: [0.2, 0.5, 0.2] }];
    equal(V.tagFurniture(g, { id: 'F', solids, com: [0.01, 0.2, 0.03] }).com, [0.01, 0.2, 0.03], 'furniture keeps a three-part centre');
    for (const bad of [[1], [1, 2, 3, 4], [0, NaN], 'middle']) throws(() => V.tagProp(g, { id: 'Bad', com: bad }), /com must be/, 'a malformed centre throws');
    throws(() => V.tagProp(g, { id: 'Bad', com: 'measured' }), /needs a body/, 'a measured centre needs a body');
  }
}

// ── 3. Rigid bodies ──────────────────────────────────────────────────────────

const trianglesOf = (geometry) => {
  const g = geometry.index ? geometry.toNonIndexed() : geometry;
  return Array.from(g.attributes.position.array);
};

function testBodies() {
  const rho = L.densityOf('oak');
  for (const [w, h, d] of [[0.4, 0.02, 0.4], [0.05, 0.7, 0.05], [1.8, 0.04, 0.9]]) {
    const exact = L.boxPart({ material: 'oak', size: [w, h, d] });
    near(exact.mass, rho * w * h * d, 1e-9, 'box mass');
    const geo = new THREE.BoxGeometry(w, h, d);
    geo.translate(0.3, 1.1, -0.2);
    const mesh = L.solidMeshPart(trianglesOf(geo), 'oak');
    near(mesh.mass, exact.mass, 1e-5 * exact.mass, 'integrated box mass');
    mesh.com.forEach((v, k) => near(v, [0.3, 1.1, -0.2][k], 1e-5, 'integrated box centre'));
    mesh.inertia.slice(0, 3).forEach((v, k) => near(v, exact.inertia[k], 1e-3 * exact.inertia[k], 'integrated box inertia'));

    // Two halves weigh and turn like the whole.
    const half = (at) => L.boxPart({ material: 'oak', size: [w / 2, h, d], at: [at, 0, 0] });
    const joined = L.composeBody([half(-w / 4), half(w / 4)]);
    joined.inertia.forEach((v, k) => near(v, exact.inertia[k], 1e-9, 'parallel-axis theorem'));
    near(L.inertiaAboutAxis(exact, [w / 2, 0, 0], [0, 1, 0]), exact.inertia[1] + exact.mass * w * w / 4, 1e-9, 'inertia about an offset axis');
  }
  const rod = L.cylinderPart({ material: 'steel', radius: 0.01, length: 1, rotation: [0, 0, Math.PI / 2] });
  ok(rod.inertia[0] < rod.inertia[1] / 100, 'a rod turned onto x is light about x');
  const tube = L.solidMeshPart(trianglesOf(new THREE.CylinderGeometry(0.05, 0.05, 0.3, 96)), 'brass');
  const cylinder = L.cylinderPart({ material: 'brass', radius: 0.05, length: 0.3 });
  near(tube.mass / cylinder.mass, 1, 0.002, 'integrated cylinder mass');
  const shell = L.shellMeshPart(trianglesOf(new THREE.SphereGeometry(0.1, 48, 32)), 'sodaGlass', 0.002);
  near(shell.mass, 2500 * 4 * Math.PI * 0.01 * 0.002, 0.01 * shell.mass, 'spherical shell mass');
  const egg = L.ellipsoidPart({ material: 'oak', radii: [0.1, 0.1, 0.1] });
  near(egg.inertia[0], 0.4 * egg.mass * 0.01, 1e-9, 'solid sphere inertia');

  // Liquid: half of a cylinder stands half as high, and a full vessel holds its capacity.
  const profile = [[0.04, -0.1], [0.04, 0]];
  const full = L.liquidPart(profile, 1);
  near(full.capacity, Math.PI * 0.0016 * 0.1, 1e-9, 'capacity');
  near(full.body.mass, 998 * full.capacity, 1e-6, 'a full vessel holds its capacity');
  near(L.liquidPart(profile, 0.5).level, -0.05, 1e-9, 'half-full level');
  ok(L.liquidPart(profile, 0).body === null, 'an empty vessel holds nothing');

  // Negative controls: inside-out and open meshes, impossible sizes.
  const flipped = trianglesOf(new THREE.BoxGeometry(1, 1, 1));
  for (let i = 0; i < flipped.length; i += 9) for (let k = 0; k < 3; k++) [flipped[i + k], flipped[i + 3 + k]] = [flipped[i + 3 + k], flipped[i + k]];
  throws(() => L.solidMeshPart(flipped, 'oak'), /wound outward/, 'an inside-out mesh throws');
  throws(() => L.boxPart({ material: 'oak', size: [1, 0, 1] }), RangeError, 'a flat box throws');
  throws(() => L.composeBody([]), RangeError, 'an empty body throws');

  // Rules resolve by part, then material, then fallback; nested props keep their own mass.
  const K = createAtelier();
  const g = new THREE.Group();
  g.name = 'Crate';
  K.box(g, K.m.oak, 0, 0.5, 0, 1).name = 'Crate.shell';
  K.box(g, K.mat('#123456'), 0, 1.05, 0, 0.1).name = 'Crate.knob';
  const lid = K.group(g, 0, 1.1, 0);
  K.boxOn(lid, K.m.oak, 0, 0, 0, 1, 1, 1);
  V.tagProp(lid, { id: 'Lid' });
  const body = L.measureBody(g, { mesh: { shell: { fill: 0.1 } }, fallback: 'brass' });
  near(body.mass, 0.1 * rho + L.densityOf('brass') * 0.001, 1e-4, 'mesh rule, fallback and nesting');
  near(body.bounds.max[1], 1.1, 1e-6, 'bounds leave the nested prop out');
  equal(body.support.length, 4, 'support polygon of a crate');
  near(L.measureBody(g, { mesh: { shell: { fill: 0.1 } }, fallback: 'brass' }, { withNested: true }).mass - body.mass, rho, 1e-3, 'withNested adds the lid');
}

// ── 4. Statics and dynamics helpers ──────────────────────────────────────────

function testMechanics() {
  const square = (r) => [[-r, -r], [r, -r], [r, r], [-r, r]];
  for (const [half, height] of [[0.2, 0.45], [0.05, 0.3], [0.5, 0.2]]) {
    const body = { mass: 4, com: [0, height, 0], inertia: [1, 1, 1, 0, 0, 0] };
    near(L.tipAngle(body, square(half)).angle, Math.atan2(half, height), 1e-12, 'tip angle of a centred body');
    near(L.tipAngle(body, square(half).reverse()).angle, Math.atan2(half, height), 1e-12, 'winding does not matter');
    // The push that just tips it: m g half / h.
    const force = (4 * L.GRAVITY * half) / 0.6;
    const push = (f) => L.loadedTip(body, square(half), [{ point: [0, 0.6, 0], force: [f, 0, 0] }]);
    ok(push(force * 0.99).stable && !push(force * 1.01).stable, 'the moment balance turns over at the analytic push');
    equal(push(force * 1.01).direction.map((v) => Math.round(v) + 0), [1, 0], 'it falls the way it is pushed');
  }
  ok(L.tipAngle({ com: [0.4, 0.5, 0] }, square(0.2)).angle < 0, 'a centre outside the base has a negative angle');
  equal([L.rearSeatLoad(0.72), Math.round(L.rearSeatLoad(0.5))], [80, 143], 'rear seat load');
  equal(L.seatLoadCases({ seatY: 0.45, seatWidth: 0.4, seatFrontZ: 0.2 }).length, 3, 'a stool has no rear case');

  near(L.pendulumPeriod(1), 2.006, 0.001, 'period at one metre');
  for (const length of [0.3, 1.2, 3.5]) {
    const rod = L.cylinderPart({ material: 'steel', radius: 0.002, length, at: [0, -length / 2, 0] });
    const p = L.compoundPendulum(rod, [0, 0, 0]);
    near(p.equivalentLength, (2 * length) / 3, 1e-3 * length, 'a uniform rod swings like two thirds of its length');
    near(p.period, L.pendulumPeriod(p.equivalentLength), 1e-12, 'period follows the equivalent length');
    const motion = { amplitude: 0.1, omega: p.omega, zeta: L.SUSPENSION_DAMPING.metal.value };
    const samples = Array.from({ length: Math.ceil((8 * p.period) / 0.01) }, (_, i) => L.swingAngle(i * 0.01, motion));
    const swing = V.measureSwing(samples, 0.01);
    near(swing.period, p.period, 0.002 * p.period, 'measured period');
    near(swing.zeta, motion.zeta, 0.1 * motion.zeta, 'measured damping');
    ok(L.swingAmplitude(60, motion) > 0.02 * Math.exp(-1), 'metal fixtures still swing after a minute');
    equal(L.swingAngle(3.7, motion), L.swingAngle(3.7, motion), 'swing is a pure function of time');
  }
  ok(L.airDampingRatio({ mass: 15, length: 1, dragArea: 0.3, amplitude: 0.1 }) < 0.001, 'air alone barely damps a chandelier');
  throws(() => L.compoundPendulum({ mass: 1, com: [0, 0, 0], inertia: [1, 1, 1, 0, 0, 0] }, [0, 0, 0]), RangeError, 'a body hung at its centre has no period');

  equal([L.closerFor(0.8, 30)?.size, L.closerFor(0.9, 75)?.size, L.closerFor(1.7, 60)], [2, 4, null], 'closer selection');
  near(L.handleForce(22.2 * 0.8, 0.8), 22.2, 1e-12, 'hand force at the handle');
  const swing = { inertia: 8, angle: Math.PI / 2, moment: 16 };
  near(L.swingDuration(swing), 2 * Math.sqrt((Math.PI / 2) / 2), 1e-9, 'rest-to-rest swing time');
  ok(L.swingDuration({ ...swing, resisting: 8 }) > L.swingDuration(swing), 'a closer slows opening');
  throws(() => L.swingDuration({ ...swing, resisting: 20 }), RangeError, 'a hand weaker than the closer never opens the door');
}

// ── 5. Variants ──────────────────────────────────────────────────────────────

function testVariants() {
  equal(L.validateVariant(baseRow()), { ok: true, errors: [] }, 'a complete row is accepted');
  const rejected = [
    [{ id: 'jar' }, /family\.variant/], [{ id: 'chair.jar' }, /does not start/], [{ family: 'boat', id: 'boat.x' }, /unknown/],
    [{ form: 'canoe' }, /form/], [{ label: ' ' }, /label/], [{ eraStart: 0 }, /year 0/], [{ eraEnd: 1900 }, /precedes/],
    [{ culture: [] }, /culture/], [{ style: 'Art Deco' }, /style/], [{ status: 'fake' }, /status/],
    [{ dims: { w: 0.16, d: 0.16, h: 9, basis: 'assumed', src: 'ASSUMED' } }, /dims\.h/],
    [{ dims: { w: 0.16, d: 0.16, h: 0.24, basis: 'guess', src: 'ASSUMED' } }, /basis/],
    [{ dims: { w: 0.16, d: 0.16, h: 0.24, basis: 'assumed', src: 'ASSUMED', range: { h: [0.3, 0.4] } } }, /range/],
    [{ mass: { value: 5, lo: 6, hi: 7, basis: 'assumed', src: 'ASSUMED' } }, /lo <= value/],
    [{ mass: { value: 100, lo: 90, hi: 110, basis: 'assumed', src: 'ASSUMED' } }, /band/],
    [{ materials: ['kryptonite'] }, /kryptonite/], [{ src: ['NOPE'] }, /NOPE/], [{ src: [] }, /src/],
    [{ factory: 'makeJar' }, /factory/], [{ anchors: ['tentacle'] }, /anchors/], [{ tipMin: -1 }, /tipMin/],
    [{ body: { mesh: { wall: { mode: 'shell' } } } }, /thickness/],
  ];
  for (const [over, pattern] of rejected) {
    const { ok: good, errors } = L.validateVariant(baseRow(over));
    ok(!good && errors.some((e) => pattern.test(e)), `${JSON.stringify(over)} must be rejected by ${pattern}: ${errors}`);
  }
  throws(() => L.defineVariants([baseRow(), baseRow()]), /duplicate/, 'duplicate ids throw');
  throws(() => L.defineVariants([baseRow({ src: ['MINE'] })]), /MINE/, 'an unresolved citation throws');
  ok(Object.isFrozen(L.defineVariants([baseRow({ src: ['MINE'] })], { sources: { MINE: 'Somebody (2001), Something' } })['vessel.test_jar'].dims), 'rows are frozen');

  const all = L.collectVariants(L);
  const rows = Object.values(all);
  ok(rows.length >= 54, `${rows.length} rows describe the existing catalogs`);
  ok(rows.every((r) => !r.factory || typeof L[r.factory] === 'function'), 'every row names a real factory');
  equal(L.variantsByFamily(all, 'chair').map((r) => r.id), ['chair.club_armchair', 'chair.hover', 'chair.lecture_stool', 'chair.study'], 'query by family');
  const table = L.defineVariants([
    baseRow({ id: 'vessel.a', eraStart: -500, eraEnd: -300, culture: ['greek'], style: 'black_figure', status: 'replica' }),
    baseRow({ id: 'vessel.b', eraStart: 1700, eraEnd: 1750, culture: ['chinese'] }),
    baseRow({ id: 'vessel.c', eraStart: 1920, eraEnd: null, culture: ['chinese', 'japanese'] }),
  ]);
  const ids = (list) => list.map((r) => r.id);
  equal(ids(L.variantsByEra(table, -400)), ['vessel.a'], 'one year');
  equal(ids(L.variantsByEra(table, 1740, 2020)), ['vessel.b', 'vessel.c'], 'an open-ended span reaches today');
  equal(ids(L.variantsByCulture(table, 'chinese')), ['vessel.b', 'vessel.c'], 'culture');
  equal(ids(L.variantsByStyle(table, 'black_figure')), ['vessel.a'], 'style');
  equal(ids(L.queryVariants(table, { culture: ['greek', 'japanese'], status: 'reconstruction' })), ['vessel.c'], 'combined filters');
  equal(L.queryVariants(table, { era: 1000 }), [], 'an empty period returns nothing');
  throws(() => L.queryVariants(table, { era: [1900, 1800] }), RangeError, 'a reversed period throws');
}

// ── 6. Anchors ───────────────────────────────────────────────────────────────

const dirOf = (frame, axis) => L.anchorAxis(frame, axis, new THREE.Vector3()).toArray().map((v) => Math.round(v * 1e6) / 1e6 + 0);

function testAnchors() {
  const sig = (o) => V.computeSceneSignature(o);
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    const { root, spot } = stage(cond);
    spot.rotation.y = 0;

    // Door: +X hinge line to free edge, +Z the side it opens toward, turn -q about +Y.
    const door = L.createHingedDoor(K, spot, { name: 'Door' });
    root.updateMatrixWorld(true);
    const { hinge: [hinge], handle } = L.anchorsOf(door);
    equal([dirOf(hinge, 'x'), dirOf(hinge, 'y'), dirOf(hinge, 'z')], [[1, 0, 0], [0, 1, 0], [0, 0, 1]], 'door hinge axes');
    const pivotLine = L.anchorPoint(hinge, new THREE.Vector3());
    const at = (f) => L.anchorPoint(f, new THREE.Vector3()).sub(pivotLine);
    const before = at(handle[0]);
    const q = 0.5;
    door.userData.api.setDoorAngle(q);
    root.updateMatrixWorld(true);
    const turned = at(handle[0]);
    const expected = before.clone().applyAxisAngle(new THREE.Vector3(0, 1, 0), -q);
    ok(turned.distanceTo(expected) < 1e-6 && turned.z > before.z, 'opening by q turns the handle by -q about +Y, toward +Z');
    ok(hinge.width > 0.6 && hinge.inertia > 0 && hinge.inertia < hinge.mass * hinge.width ** 2, 'hinge carries the leaf data');
    near(hinge.inertia, hinge.mass * hinge.width ** 2 / 3, 0.15 * hinge.inertia, 'a leaf turns nearly like a uniform plate');
    equal(handle.length, 2, 'a lever on each face');
    // Pressing down turns each lever within its own range about its own +Z.
    door.userData.api.setDoorAngle(0);
    root.updateMatrixWorld(true);
    const rest = handle.map((h) => ({ y: L.anchorAxis(h, 'y', new THREE.Vector3()), z: L.anchorAxis(h, 'z', new THREE.Vector3()) }));
    door.userData.api.setHandle(0.6);
    root.updateMatrixWorld(true);
    handle.forEach((h, i) => {
      const now = L.anchorAxis(h, 'y', new THREE.Vector3());
      const turn = Math.atan2(rest[i].y.clone().cross(now).dot(rest[i].z), rest[i].y.dot(now));
      ok(now.y < -0.5 && Math.abs(Math.abs(turn) - 0.6) < 1e-6 && turn >= h.min && turn <= h.max, `${h.name} lever dips by ${turn} within [${h.min}, ${h.max}]`);
    });
    const crank = L.createHandCrankAutomaton(K, spot, { name: 'Crank' });
    const [knob] = L.anchorsOf(crank).handle;
    const hub = knob.node.position.clone().addScaledVector(new THREE.Vector3(...knob.y), -knob.arm);
    ok(Math.hypot(hub.x, hub.y) < 1e-9 && knob.min === null, 'the crank pivot lies one arm behind the hand');

    // Seats face +Z with +Y up at the stated height.
    for (const make of ['createStudyChair', 'createArmchair', 'createLectureStool', 'createHoverChair']) {
      const chair = L[make](K, spot, { name: make });
      root.updateMatrixWorld(true);
      const { seat } = L.anchorsOf(chair);
      equal([dirOf(seat, 'y'), dirOf(seat, 'z')], [[0, 1, 0], [0, 0, 1]], `${make} seat axes`);
      near(seat.height, chair.userData.nx.furniture.seatY, 1e-9, `${make} seat height`);
    }
    const required = {
      createExecutiveDesk: ['rest'], createTypewriter: ['keyPlane'], createManuscriptFolio: ['page'], createBankerLamp: ['handle'],
      createEmberLantern: ['grips', 'suspension'], createHandCrankAutomaton: ['handle'], createDrawerCabinet: ['slider', 'handle'],
      createTumbler: ['grips', 'vessel'], createBottle: ['grips'],
    };
    for (const [make, kinds] of Object.entries(required)) {
      const frames = L.anchorsOf(L[make](K, spot, { name: make }));
      ok(kinds.every((k) => frames?.[k]), `${make} exposes ${kinds}`);
    }
    const cups = L.createCoffeeCupAndSaucer(K, spot, { name: 'Cup' });
    const holder = [];
    cups.traverse((o) => { if (L.anchorsOf(o)?.vessel) holder.push(L.anchorsOf(o)); });
    ok(holder.length === 1 && holder[0].grips.length === 1, 'the cup, not its saucer, is gripped');
    ok(holder[0].vessel.capacity > 1e-4 && holder[0].vessel.capacity < 3e-4, 'a cup holds 100 to 300 ml');

    // Frames are data: tagging adds no node and leaves the digest alone.
    const plain = K.group(spot);
    K.boxOn(plain, K.m.oak, 0, 0, 0, 0.1, 0.1, 0.1);
    const count = () => { let n = 0; root.traverse(() => n++); return n; };
    const [n0, s0] = [count(), sig(root)];
    L.tagAnchors(plain, { grips: { at: [0.05, 0.05, 0], y: [0, 1, 0], z: [1, 0, 0], radius: 0.05, length: 0.1, hands: 1, role: 'support', handPose: 'handle_grip' } });
    equal([count(), sig(root)], [n0, s0], 'tagging adds no node and no digest change');
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    root.updateMatrixWorld(true);
    L.anchorPose(L.anchorsOf(plain).grips[0], pos, quat);
    ok(new THREE.Vector3(0, 0, 1).applyQuaternion(quat).distanceTo(new THREE.Vector3(1, 0, 0)) < 1e-6 && Math.abs(quat.length() - 1) < 1e-9, 'a pose is free of parent scale');
  }

  // Frames no existing object uses yet, on synthetic objects, plus their rejections.
  const K = createAtelier();
  const good = {
    screen: { x: [1, 0, 0], y: [0, 1, 0], width: 0.6, height: 0.34, curve: 'flat', sagitta: 0, luminance: 250 },
    revolve: { y: [0, 1, 0], z: [0, 0, 1], wings: 4, radius: 1, inertia: 90, maxSpeed: 1.2 },
    mouthpiece: { y: [0, 1, 0], z: [-1, 0, 0], radius: 0.004 },
    ash: { y: [0, 1, 0], z: [1, 0, 0], maxLength: 0.02 },
    ferrule: { y: [0, 1, 0], z: [0, 0, 1], radius: 0.012, mu: 0.6 },
    ember: { y: [0, 1, 0], z: [1, 0, 0], radius: 0.004, burnable: 0.05 },
    vessel: { y: [0, 1, 0], z: [0, 0, 1], radius: 0.04, depth: 0.1, profile: [[0.03, -0.1], [0.04, 0]] },
  };
  for (const [kind, frame] of Object.entries(good)) {
    const g = K.group(null);
    ok(L.tagAnchors(g, { [kind]: frame })[kind].node === g, `${kind} is accepted`);
    const [field] = Object.keys(frame).filter((f) => !['x', 'y', 'z', 'profile', 'burnable'].includes(f));
    throws(() => L.tagAnchors(g, { [kind]: { ...frame, [field]: undefined } }), new RegExp(field), `${kind} without ${field} throws`);
    throws(() => L.tagAnchors(g, { [kind]: { ...frame, flavour: 1 } }), /flavour/, `${kind} rejects a field outside the contract`);
  }
  const g = K.group(null);
  const mesh = K.box(g, K.m.oak, 0, 0, 0, 0.1);
  throws(() => L.tagAnchors(g, { tail: {} }), /unknown frame/, 'an unknown frame throws');
  throws(() => L.tagAnchors(g, { ash: { ...good.ash, node: mesh } }), /not a mesh/, 'a mesh node throws, since batching replaces it');
  throws(() => L.tagAnchors(g, { ash: { ...good.ash, node: K.group(null) } }), /outside/, 'a foreign node throws');
  throws(() => L.tagAnchors(g, { ash: { y: [0, 1, 0], maxLength: 0.02 } }), /two of the axes/, 'one axis is not a frame');
  throws(() => L.tagAnchors(g, { ash: { y: [0, 1, 0], z: [0, 1, 1], maxLength: 0.02 } }), /orthogonal/, 'skewed axes throw');
  throws(() => L.tagAnchors(g, { screen: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, -1], width: 1, height: 1, curve: 'flat', sagitta: 0, luminance: 100 } }), /right-handed/, 'a mirrored frame throws');
  throws(() => L.tagAnchors(g, { vessel: { ...good.vessel, profile: [[0.03, 0], [0.04, 0.1]] } }), /mouth/, 'a profile measured from the floor throws');

  // The measured body does not move edge-clamped placement.
  const settle = (tagged) => {
    const { spot } = stage();
    const desk = L.createExecutiveDesk(K, spot, { name: 'Desk' });
    const phone = L.createRotaryPhone(K, spot, { name: 'Phone' });
    if (!tagged) { phone.userData.nx.prop.mass = null; delete phone.userData.nx.physics; }
    L.placePropSafely(phone, desk, { u: 0.98, v: 0.97, preset: 'hard' });
    return phone.position.toArray();
  };
  equal(settle(true), settle(false), 'the measured body leaves placement alone');
}

// ── 7. Materials and lazy subpaths ───────────────────────────────────────────

async function testMaterialsAndRoutes() {
  const added = ['mahogany', 'ebony', 'pine', 'bamboo', 'silver', 'marble', 'rubber', 'plastic', 'plasticGloss', 'opticalGlass', 'crystalGlass'];
  const mean = (t) => { let s = 0; for (let i = 0; i < t.image.data.length; i += 4) s += t.image.data[i] + t.image.data[i + 1] + t.image.data[i + 2]; return s / t.image.data.length; };
  for (const theme of ['night_study', 'archival_paper']) {
    const K = createAtelier(theme);
    const twin = createAtelier(theme);
    ok(added.every((n) => Object.keys(K.m).includes(n)), 'the new names are listed');
    ok(K.tex.mahogany === undefined, 'nothing is built before first use');
    for (const name of added) {
      const m = K.m[name];
      ok(m.isMeshStandardMaterial && m.name === name && K.m[name] === m, `${name} is one stable material`);
      const entry = L.getMaterial(L.materialKeyOf(name));
      ok(m.roughness >= entry.roughness.lo && m.roughness <= entry.roughness.hi, `${name} roughness ${m.roughness} lies in its registry range`);
      if (m.map) equal(Buffer.from(m.map.image.data).equals(Buffer.from(twin.m[name].map.image.data)), true, `${name} texture is deterministic`);
      if (m.isMeshPhysicalMaterial) {
        near(m.ior, entry.ior.value, 1e-9, `${name} refractive index`);
        near(m.transmission, entry.transmission.value, 0.005, `${name} transmission`);
        const box = K.box(null, m, 0, 0, 0, 1);
        K.applyShadowDefaults(box);
        ok(!box.castShadow, `${name} casts no solid shadow`);
      }
    }
    ok(mean(K.tex.pine) > mean(K.tex.mahogany) && mean(K.tex.mahogany) > mean(K.tex.ebony), 'pine is lighter than mahogany, mahogany than ebony');
    ok(K.mat('#CBC8C1', 0.24, 0.8) !== K.m.silver, 'a plain material never aliases a named one');
    ok(K.m.unobtainium === undefined, 'an unknown name stays undefined');
  }
  const pine = (theme) => Buffer.from(createAtelier(theme).m.pine.map.image.data);
  ok(!pine('night_study').equals(pine('archival_paper')), 'timber follows the theme palette');

  // No catalog module may be missing from the lazy table.
  const helpers = ['index', 'common', 'placement'];
  const modules = fs.readdirSync(path.join(here, '../src/library')).filter((f) => f.endsWith('.js')).map((f) => f.slice(0, -3)).filter((f) => !helpers.includes(f));
  const missing = (table) => modules.filter((m) => table[`library/${m}`] !== `../library/${m}.js`);
  equal(missing(NEngine.runtime.CATALOG_SUBPATHS), [], 'every catalog module has a lazy subpath');
  equal(missing({ ...NEngine.runtime.CATALOG_SUBPATHS, 'library/outdoor': undefined }), ['outdoor'], 'the check notices an omission');
  const loaded = await NEngine.loadCatalogs(['library/outdoor', 'library/botanical_extended', 'library/music_instruments', 'library/vapor', './physical', './anchors']);
  ok(loaded['library/outdoor'].createStreetLamp && loaded['library/botanical_extended'].createHedgeRow && loaded['library/music_instruments'].createCello &&
    loaded['library/vapor'].createVaporPlume && loaded['./physical'].MATERIALS === L.MATERIALS && loaded['./anchors'].tagAnchors === L.tagAnchors, 'the added subpaths load');
  const pkg = JSON.parse(fs.readFileSync(path.join(here, '../package.json'), 'utf8'));
  ok(['./physical', './anchors'].every((k) => fs.existsSync(path.join(here, '..', pkg.exports[k]))), 'package subpaths point at real files');
  ok(NEngine.tagAnchors === L.tagAnchors && NEngine.MATERIALS === L.MATERIALS && NEngine.auditPhysicalPlausibility === V.auditPhysicalPlausibility, 'the root barrel re-exports the API');
}

// ── 8. Plausibility gates ────────────────────────────────────────────────────

const TEST_ROWS = L.defineVariants([
  baseRow({ id: 'vessel.test_jar', tipMin: 10 * DEG, dims: { w: 0.16, d: 0.16, h: 0.24, basis: 'assumed', src: 'ASSUMED', range: { w: [0.05, 0.2], d: [0.05, 0.2], h: [0.2, 0.3] } }, anchors: ['vessel'] }),
  baseRow({
    id: 'chandelier.test_lantern', family: 'chandelier', dims: { w: 0.5, d: 0.5, h: 0.6, basis: 'assumed', src: 'ASSUMED' }, materials: ['brass'],
    mass: { value: 8, lo: 3, hi: 20, basis: 'assumed', src: 'ASSUMED' },
  }),
  baseRow({
    id: 'door.test_leaf', family: 'door', dims: { w: 0.9, d: 0.04, h: 2, basis: 'assumed', src: 'ASSUMED' }, materials: ['pine'],
    mass: { value: 28, lo: 15, hi: 45, basis: 'assumed', src: 'ASSUMED' },
  }),
  baseRow({
    id: 'chair.test_stool', family: 'chair', dims: { w: 0.4, d: 0.4, h: 0.85, basis: 'assumed', src: 'ASSUMED' }, materials: ['pine'], seatY: 0.45,
    mass: { value: 5, lo: 1.5, hi: 12, basis: 'assumed', src: 'ASSUMED' },
  }),
]);

function jar(K, parent, { height = 0.24, foot = 0.06, belly = 0.08, wall = 0.006, frame = true } = {}) {
  const g = K.group(parent);
  g.name = 'Jar';
  const outer = [[0, 0], [foot, 0], [belly, height * 0.7], [belly * 0.9, height]];
  const inner = [[belly * 0.9 - wall, height], [belly - wall, height * 0.7], [foot - wall, wall], [0, wall]];
  K.lathe(g, K.m.clay, [...outer, ...inner]).name = 'Jar.wall';
  const variant = TEST_ROWS['vessel.test_jar'];
  V.tagProp(g, { id: 'Jar', com: 'measured', ...L.bodySpec(g, { ...variant, body: { material: { clay: { material: 'stoneware' } } } }), variant });
  if (frame) {
    const depth = height - wall;
    L.tagAnchors(g, { vessel: { at: [0, height, 0], y: [0, 1, 0], z: [0, 0, 1], radius: belly * 0.9 - wall, depth, profile: [[foot - wall, -depth], [belly - wall, -height * 0.3], [belly * 0.9 - wall, 0]] } });
  }
  return g;
}

function stool(K, parent, { legs = 0.19, handle = null } = {}) {
  const g = K.group(parent);
  g.name = 'Stool';
  K.boxOn(g, K.m.pine, 0, 0.42, 0, 0.4, 0.03, 0.4).name = 'Stool.seat';
  for (const x of [-1, 1]) for (const z of [-1, 1]) K.boxOn(g, K.m.pine, x * legs, 0, z * legs, 0.03, 0.42, 0.03).name = 'Stool.leg';
  K.boxOn(g, K.m.pine, 0, 0.45, -0.19, 0.4, 0.4, 0.02).name = 'Stool.back';
  const variant = TEST_ROWS['chair.test_stool'];
  V.tagFurniture(g, { id: 'Stool', kind: 'chair', seatY: 0.45, solids: [{ name: 'all', min: [-0.2, 0, -0.2], max: [0.2, 0.85, 0.2] }], com: 'measured', ...L.bodySpec(g, variant) });
  L.tagAnchors(g, {
    seat: { at: [0, 0.45, 0], y: [0, 1, 0], z: [0, 0, 1], height: 0.45, width: 0.4, depth: 0.38, sitters: 1, legless: false, pitch: 0, backPitch: 0, backHeight: 0.85, armHeight: null },
    ...(handle || {}),
  });
  return g;
}

function chandelier(K, parent, { drop = 0.8, zeta = 0.004, stated = null } = {}) {
  const mount = K.group(parent, 0, 3, 0);
  mount.name = 'Chandelier';
  const swing = K.group(mount);
  K.cylOn(swing, K.m.brass, 0, -0.62, 0, 0.004, 0.62).name = 'Chandelier.stem';
  K.ring(swing, K.m.brass, 0, -0.6, 0, 0.24, 0.012).name = 'Chandelier.hoop';
  const g = mount;
  const body = L.measureBody(g);
  const real = L.compoundPendulum(body, [0, 0, 0]);
  V.tagProp(g, { id: 'Chandelier', mounted: true, com: 'measured', mass: body.mass, body, variant: TEST_ROWS['chandelier.test_lantern'] });
  L.tagAnchors(g, {
    suspension: { node: swing, y: [0, 1, 0], z: [0, 0, 1], length: stated ?? real.length, equivalentLength: stated ?? real.equivalentLength, rigid: true, zeta, maxAngle: 0.35 },
  });
  return { g, swing, real, drop };
}

function testGates() {
  const C = V.PHYSICAL_VIOLATION_CODES;
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    const tell = `${cond.theme}, yaw ${cond.yaw}, scale ${cond.scale}`;
    const scene = (build) => { const s = stage(cond); build(s.spot); s.root.updateMatrixWorld(true); return s.root; };

    // Dimensions: a real jar passes; double its size or halve the chair and it does not.
    ok(V.auditDimensionPlausibility(scene((p) => jar(K, p))).ok, `dimensions pass (${tell})`);
    const giant = scene((p) => { jar(K, p).scale.setScalar(2); });
    const big = found(V.auditDimensionPlausibility(giant), C.dimension, 'HEIGHT');
    ok(big && big.suggestedFix.action === 'resize' && big.suggestedFix.factor < 1, `a doubled jar is caught (${tell})`);
    giant.children[0].children[0].scale.setScalar(2 * big.suggestedFix.factor);
    ok(!found(V.auditDimensionPlausibility(giant), C.dimension, 'HEIGHT'), `the suggested size passes (${tell})`);
    const low = scene((p) => { stool(K, p).scale.setScalar(0.5); });
    ok(found(V.auditDimensionPlausibility(low), C.dimension, 'SEAT_HEIGHT'), `a child-sized seat is caught (${tell})`);

    // Mass: the measured jar passes; a lead one and a mismatched tag do not.
    ok(V.auditMassPlausibility(scene((p) => jar(K, p))).ok, `mass passes (${tell})`);
    const lead = scene((p) => { const g = jar(K, p); g.userData.nx.physics.mass *= 40; g.userData.nx.prop.mass *= 40; });
    const heavy = V.auditMassPlausibility(lead);
    ok(found(heavy, C.mass, 'MASS_RANGE')?.suggestedFix.factor < 1, `an overweight jar is caught (${tell})`);
    ok(found(heavy, C.mass, 'BULK_DENSITY'), `its bulk density is caught (${tell})`);
    ok(found(V.auditMassPlausibility(scene((p) => { jar(K, p).userData.nx.prop.mass = 9; })), C.mass, 'MASS_MISMATCH'), `a stale tag mass is caught (${tell})`);

    // Tipping: standing and full jar, seat loads; then a pin-footed jar and a narrow stool.
    const steady = V.auditTippingStability(scene((p) => { jar(K, p); stool(K, p); }));
    ok(steady.ok && steady.stats.checked === 2, `tipping passes (${tell}): ${codes(steady)}`);
    const pin = V.auditTippingStability(scene((p) => jar(K, p, { foot: 0.018, height: 0.28 })));
    ok(found(pin, C.tipping, 'STATIC_ANGLE')?.suggestedFix.by > 0, `a pin-footed jar is caught (${tell})`);
    ok(pin.violations.some((v) => v.subcode === 'VESSEL_FILL' && v.fill === 1), `so is the same jar full (${tell})`);
    const narrow = V.auditTippingStability(scene((p) => stool(K, p, { legs: 0.09 })));
    ok(narrow.violations.some((v) => v.subcode === 'SEAT_LOAD' && v.loadCase === 'forward' && v.measured > v.required), `a narrow stool overturns under a sitter (${tell})`);
    const wide = V.auditTippingStability(scene((p) => { const s = stool(K, p, { legs: 0.09 }); s.userData.nx.furniture.grounded = false; }));
    ok(wide.stats.skipped === 1 && wide.ok, `a hung seat is not judged on its feet (${tell})`);

    // Centre of mass: measured centres pass; displaced, malformed and impossible bodies do not.
    ok(V.auditCenterOfMassContract(scene((p) => { jar(K, p); stool(K, p); })).ok, `centres pass (${tell})`);
    const spoil = (edit) => V.auditCenterOfMassContract(scene((p) => { const g = jar(K, p); edit(g.userData.nx); }));
    ok(found(spoil((nx) => { nx.physics.com = [0, 0.12]; }), C.com, 'SHAPE'), `a two-part body centre is caught (${tell})`);
    ok(found(spoil((nx) => { nx.physics.com = [0.3, 0.12, 0]; }), C.com, 'OUTSIDE_BOUNDS'), `a centre outside the object is caught (${tell})`);
    ok(found(spoil((nx) => { nx.prop.com = [0, 0.02, 0]; }), C.com, 'MISMATCH')?.suggestedFix.com.length === 3, `a stale declared centre is caught (${tell})`);
    ok(found(spoil((nx) => { nx.prop.com = [0.02, 0]; }), C.com, 'MISMATCH'), `also in its two-part form (${tell})`);
    ok(found(spoil((nx) => { nx.physics.inertia = [1, 1, 5, 0, 0, 0]; }), C.com, 'INERTIA'), `an impossible inertia is caught (${tell})`);

    // Pendulum: gravity's own swing passes; wrong rate, growth, overdamping and bad data do not.
    const run = (angleAt, options = {}) => {
      const s = stage(cond);
      const c = chandelier(K, s.spot, options);
      return V.auditPendulumRate(s.root, { update: angleAt ? (t) => { c.swing.rotation.x = angleAt(t, c.real); } : null });
    };
    const free = (rate = 1, zeta = 0.004) => (t, real) => L.swingAngle(t, { amplitude: 0.12, omega: real.omega * rate, zeta });
    const calm = run(free());
    ok(calm.ok && calm.stats.sampled === 1, `a free swing passes (${tell}): ${JSON.stringify(calm.violations)}`);
    const fast = found(run(free(1.5)), C.pendulum, 'PERIOD');
    ok(fast && fast.measured < fast.required, `a hurried swing is caught (${tell})`);
    ok(found(run((t, real) => 0.05 * (1 + 0.2 * t) * Math.cos(real.omega * t)), C.pendulum, 'GROWTH'), `a growing swing is caught (${tell})`);
    ok(found(run(free(1, 0.15)), C.pendulum, 'DECAY'), `a swing that dies in seconds is caught (${tell})`);
    ok(found(run(() => 0.1), C.pendulum, 'NO_SWING'), `a frozen lean is caught (${tell})`);
    ok(found(run(null, { zeta: 0.3 }), C.pendulum, 'DAMPING'), `an overdamped fixture is caught (${tell})`);
    ok(found(run(null, { stated: 2 }), C.pendulum, 'LENGTH') && found(run(null, { stated: 2 }), C.pendulum, 'EQUIVALENT_LENGTH'), `a false length is caught (${tell})`);
    const own = stage(cond);
    const hung = chandelier(K, own.spot);
    ok(V.auditPendulumRate(own.root, { motions: { Chandelier: (t) => free()(t, hung.real) } }).ok, `a supplied motion passes (${tell})`);

    // Anchors: complete objects pass; missing, broken and misplaced frames do not.
    ok(V.auditAnchorContract(scene((p) => { jar(K, p); stool(K, p); chandelier(K, p); L.createHingedDoor(K, p, { name: 'Door' }); })).ok, `anchors pass (${tell})`);
    ok(found(V.auditAnchorContract(scene((p) => jar(K, p, { frame: false }))), C.anchors, 'MISSING_FRAME')?.frame === 'vessel', `a jar without a mouth is caught (${tell})`);
    const grip = (at) => ({ grips: { at, y: [1, 0, 0], z: [0, 0, 1], radius: 0.015, length: 0.08, hands: 1, role: 'support', handPose: 'handle_grip' } });
    ok(V.auditAnchorContract(scene((p) => stool(K, p, { handle: grip([0, 0.85, -0.19]) }))).ok, `a grip on the rail passes (${tell})`);
    const off = found(V.auditAnchorContract(scene((p) => stool(K, p, { handle: grip([0, 0.95, -0.19]) }))), C.anchors, 'GRIP_OFF_SURFACE');
    ok(off && Math.abs(off.measured - 0.1 * cond.scale) < 0.002, `a grip in mid-air is caught (${tell})`);
    const floating = { rest: { kind: 'elbow', at: [0, 0.6, 0], y: [0, 1, 0], z: [0, 0, 1], width: 0.1, depth: 0.1 } };
    ok(found(V.auditAnchorContract(scene((p) => stool(K, p, { handle: floating }))), C.anchors, 'REST_OFF_SURFACE'), `a rest in mid-air is caught (${tell})`);
    const bend = (edit) => V.auditAnchorContract(scene((p) => { const g = stool(K, p); g.userData.nx.anchors = { seat: { ...L.anchorsOf(g).seat, ...edit } }; }));
    ok(found(bend({ x: [0, 0, 1] }), C.anchors, 'BAD_FRAME'), `skewed axes are caught (${tell})`);
    ok(found(bend({ height: 0.6 }), C.anchors, 'SEAT_HEIGHT'), `a false seat height is caught (${tell})`);
    ok(found(bend({ node: K.group(null) }), C.anchors, 'DETACHED_NODE'), `a frame on a foreign node is caught (${tell})`);
    const leaf = (y, eraStart = 1950) => V.auditAnchorContract(scene((p) => {
      const g = K.group(p);
      K.boxOn(g, K.m.pine, 0, 0, 0, 0.9, 2, 0.04);
      const variant = { ...TEST_ROWS['door.test_leaf'], eraStart };
      V.tagFurniture(g, { id: 'Leaf', kind: 'door', solids: [{ min: [-0.45, 0, -0.02], max: [0.45, 2, 0.02] }], ...L.bodySpec(g, variant) });
      L.tagAnchors(g, {
        hinge: { at: [-0.45, 0, 0], x: [1, 0, 0], y: [0, 1, 0], min: 0, max: 1.5, width: 0.9, mass: 28, inertia: 7.6 },
        handle: { at: [0.38, y, 0.02], y: [-1, 0, 0], z: [0, 0, 1], kind: 'knob', motion: 'turn', arm: 0, min: 0, max: 1, radius: 0.025, length: 0.05 },
      });
    }));
    ok(leaf(1).ok && !leaf(1.6).ok && found(leaf(1.6), C.anchors, 'HANDLE_HEIGHT'), `a handle out of reach is caught (${tell})`);
    ok(leaf(1.6, 1650).ok, `a period door keeps its period height (${tell})`);
  }

  // Demanding a row flags an object that has none.
  const K = createAtelier();
  const bare = stage();
  const g = K.group(bare.spot);
  K.boxOn(g, K.m.oak, 0, 0, 0, 0.2, 0.2, 0.2);
  const body = L.measureBody(g);
  V.tagProp(g, { id: 'Block', body, mass: body.mass });
  ok(V.auditDimensionPlausibility(bare.root).stats.unregistered === 1, 'an object without a row is counted');
  ok(found(V.auditDimensionPlausibility(bare.root, { requireVariant: true }), V.PHYSICAL_VIOLATION_CODES.dimension, 'NO_VARIANT'), 'and flagged on request');

  // The whole existing catalog: two free-standing pieces are honestly unstable, nothing else.
  const findings = new Set();
  let audited = 0;
  for (const theme of ['night_study', 'archival_paper']) {
    const A = createAtelier(theme);
    for (const row of Object.values(L.collectVariants(L))) {
      if (!row.factory) continue;
      for (const name of ['One', 'Second']) {
        const { root, spot } = stage({ yaw: 0.4 });
        L[row.factory](A, spot, { ...(row.options || {}), name });
        const report = V.auditPhysicalPlausibility(root);
        audited++;
        for (const v of report.violations) findings.add(`${row.id} ${v.code}/${v.subcode}`);
        // The tag-time body matches the row it was catalogued with.
        root.traverse((o) => {
          const p = o.userData.nx?.physics;
          if (p?.variant?.id === row.id && row.id !== 'book.shelf_row' && row.id !== 'book.cloth_octavo' && row.id !== 'vessel.spirit_bottle' && !(row.id in L.VEHICLE_VARIANTS)) {
            assert.ok(Math.abs(p.mass / row.mass.value - 1) < 0.08, `${row.id} weighs ${p.mass} kg, its row says ${row.mass.value}`);
          }
        });
      }
    }
  }
  ok(audited >= 200, `${audited} catalog builds audited`);
  equal([...findings].sort(), ['lamp.gas_standard TIP_UNSTABLE/STATIC_ANGLE', 'storage.bookcase TIP_UNSTABLE/STATIC_ANGLE'], 'known findings in the existing catalog');

  // Results survive static batching, where grips on merged furniture can only be counted.
  for (const bake of ['bakeStaticGroup', 'createBatchedStaticGroup']) {
    const { root, spot } = stage();
    let x = 0;
    for (const make of ['createStudyChair', 'createExecutiveDesk', 'createHingedDoor', 'createTypewriter', 'createCoffeeCupAndSaucer', 'createEmberLantern']) L[make](K, spot, { name: make, x: (x += 2) });
    const before = V.auditPhysicalPlausibility(root);
    K[bake](root);
    const after = V.auditPhysicalPlausibility(root);
    ok(before.ok && after.ok, `${bake} keeps the gates clean`);
    equal(after.stats.tipping.angles, before.stats.tipping.angles, `${bake} keeps the tip angles`);
    ok(before.stats.anchors.unmeasured === 0 && after.stats.anchors.unmeasured > 0 && after.stats.anchors.frames === before.stats.anchors.frames, `${bake} keeps every frame`);
  }
}

export async function runPhysicalTests() {
  passed = 0;
  testRegistry();
  testCentreOfMass();
  testBodies();
  testMechanics();
  testVariants();
  testAnchors();
  await testMaterialsAndRoutes();
  testGates();
  console.log(`Physical registry, anchor contract and plausibility gates passed (${passed} checks, 3-condition sweep).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runPhysicalTests();
