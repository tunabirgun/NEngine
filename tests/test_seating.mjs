#!/usr/bin/env node
/**
 * NEngine Seating & Tables Catalog Verification Suite
 *
 *   1. Variant rows: schema, citations, eras, queries, routes and exports
 *   2. Every variant under three themes, turns and scales: size against its source, mass, tipping
 *      under load, centre of mass, anchor contract, sitter places, manifolds, spatial audit
 *   3. Finishes, scale limits and static batching
 *   4. Moving parts: folding, swivelling, rolling, rocking against first principles, reclining
 *   5. Figures of 1.55, 1.72 and 1.89 m sitting down and standing up
 *   6. Pairing with desks, counters and floor tables
 *   7. A synthetic defect for every gate
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as NEngine from '../src/index.js';
import { THREE, createAtelier } from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import * as L from '../src/library/index.js';
import * as S from '../src/library/seating.js';
import * as V from '../src/validation/index.js';

const CONDITIONS = [
  { theme: 'night_study', yaw: 0, scale: 1 },
  { theme: 'archival_paper', yaw: Math.PI / 2, scale: 1.05 },
  { theme: 'night_study', yaw: -0.57, scale: 0.94 },
];
const HEIGHTS = [1.55, 1.72, 1.89];

let passed = 0;
const ok = (value, message) => { assert.ok(value, message); passed++; };
const equal = (a, b, message) => { assert.deepEqual(a, b, message); passed++; };
const near = (a, b, tol, message) => { assert.ok(Math.abs(a - b) <= tol, `${message}: ${a} is not within ${tol} of ${b}`); passed++; };
const throws = (fn, pattern, message) => { assert.throws(fn, pattern, message); passed++; };
const found = (report, code, subcode) => report.violations.some((v) => v.code === code && (subcode === undefined || v.subcode === subcode));
const tell = (report) => report.violations.map((v) => `${v.code}/${v.subcode ?? ''} ${v.message ?? JSON.stringify(v)}`).join('\n');

const rows = Object.values(S.SEATING_VARIANTS);
const seats = rows.filter((r) => r.family !== 'table');

/** Stage with a tagged floor and one spot to build on. */
function stage(K, { yaw = 0 } = {}) {
  const root = new THREE.Group();
  const spot = new THREE.Group();
  spot.position.set(0.7, 0, -0.4);
  spot.rotation.y = yaw;
  root.add(spot);
  V.tagSurface(root, { id: 'Floor', type: 'floor', topY: 0, rect: { minX: -8, maxX: 8, minZ: -8, maxZ: 8 }, edges: {} });
  return { root, spot };
}

const lowest = (obj) => { obj.updateMatrixWorld(true); return new THREE.Box3().setFromObject(obj, true); };

// ── 1. Rows ──────────────────────────────────────────────────────────────────

async function testRows() {
  const count = (family) => rows.filter((r) => r.family === family).length;
  ok(count('chair') >= 16 && count('sofa') >= 12 && count('table') >= 6, `${count('chair')} chairs, ${count('sofa')} sofas, ${count('table')} tables`);
  for (const row of rows) {
    const { ok: good, errors } = L.validateVariant(row, { sources: S.SEATING_SOURCES });
    assert.ok(good, `${row.id}: ${errors}`);
    assert.ok(typeof S.SEATING_CATALOG[row.factory] === 'function' && L[row.factory] === S.SEATING_CATALOG[row.factory], `${row.id}: ${row.factory} is exported`);
    // Numbers taken from an object cite it; anything assumed says so.
    if (['rec', 'spec'].includes(row.dims.basis)) assert.ok(row.src.includes(row.dims.src), `${row.id} cites the source of its size`);
    if (['rec', 'spec'].includes(row.mass.basis)) assert.ok(row.src.includes(row.mass.src), `${row.id} cites the source of its mass`);
    // No museum weighed the pieces whose mass is only estimated.
    if (row.mass.basis === 'est') assert.ok(!/^(MET|VAM|MOMA)/.test(row.mass.src), `${row.id} must not credit a museum with an estimate`);
    passed++;
  }
  equal(new Set(rows.map((r) => r.factory)).size, Object.keys(S.SEATING_CATALOG).length, 'every factory has a row');
  for (const [key, citation] of Object.entries(S.SEATING_SOURCES)) {
    assert.ok(citation.length > 20 && !/https?:|\.md\b|file:/.test(citation) && L.resolveSource(key) === null, `${key}: ${citation}`);
    assert.ok(rows.some((r) => [r.dims.src, r.mass.src, ...r.src].includes(key)), `${key} is cited by a row`);
  }
  ok(rows.filter((r) => /uncertain/i.test(r.note || '')).length >= 5, 'uncertain rows stay marked');
  ok(Object.isFrozen(S.SEATING_CATALOG) && Object.isFrozen(S.SEATING_VARIANTS), 'tables are frozen');

  const ids = (filters) => S.querySeating(filters).map((r) => r.id);
  ok(ids({ era: -400 }).includes('chair.klismos') && !ids({ era: 1700 }).includes('chair.klismos'), 'query by year');
  equal(ids({ culture: 'chinese' }), ['chair.horseshoe_folding', 'sofa.luohan_bed', 'table.kang'], 'query by culture');
  ok(new Set(rows.flatMap((r) => r.culture)).size >= 20, 'the catalog spans many cultures');
  equal(L.collectVariants(S), S.SEATING_VARIANTS, 'the module follows the *_VARIANTS convention');

  ok(NEngine.resolveCatalog('library/seating/createKlismos') === S.createKlismos && NEngine.createSeating === S.createSeating, 'catalog route and root export');
  const lazy = await NEngine.loadCatalogs('library/seating');
  ok(lazy['library/seating'].SEATING_VARIANTS === S.SEATING_VARIANTS, 'lazy subpath');
  throws(() => S.createSeating(createAtelier(), null, 'chair.throne'), /unknown variant/, 'an unknown id throws');
}

// ── 2. Every variant ─────────────────────────────────────────────────────────

function testCatalog() {
  const signatures = new Map();
  for (const [n, cond] of CONDITIONS.entries()) {
    const K = createAtelier(cond.theme);
    for (const row of rows) {
      const { root, spot } = stage(K, cond);
      const [least, most] = S.scaleRange(row);
      const scale = Math.min(most, Math.max(least, cond.scale));
      const piece = S.createSeating(K, spot, row.id, { name: 'Piece', scale });
      const plausible = V.auditPhysicalPlausibility(root, { requireVariant: row.family === 'table' });
      assert.ok(plausible.ok, `${row.id} at ${scale}\n${tell(plausible)}`);
      const { checked, skipped } = plausible.stats.tipping;
      assert.ok(checked === 1 && skipped === 0, `${row.id} is really tested for tipping`);
      const solid = V.auditManifolds(root);
      assert.ok(solid.ok && solid.checked > 0, `${row.id}: ${JSON.stringify([solid.open, solid.inverted]).slice(0, 200)}`);
      assert.ok(V.auditTransforms(root).ok, `${row.id} has finite transforms`);
      const spatial = V.auditSceneSpatial(root, { requireFloor: true });
      assert.ok(spatial.ok, `${row.id}\n${tell(spatial)}`);

      const { physics, furniture } = piece.userData.nx;
      const { bounds } = physics;
      assert.ok(Math.abs(bounds.min[1]) < 0.001, `${row.id} stands on the floor, not at ${bounds.min[1]}`);
      const size = { w: bounds.max[0] - bounds.min[0], d: bounds.max[2] - bounds.min[2], h: bounds.max[1] - bounds.min[1] };
      // Far tighter than the gate's 15 percent: the piece really has its source's proportions.
      for (const k of ['w', 'd', 'h']) assert.ok(Math.abs(size[k] / (row.dims[k] * scale) - 1) < 0.075, `${row.id} ${k} ${size[k]} against ${row.dims[k] * scale}`);
      if (n === 0) assert.ok(Math.abs(physics.mass / row.mass.value - 1) < 0.08, `${row.id} weighs ${physics.mass}, its row says ${row.mass.value}`);
      assert.ok(furniture.com.every((v, k) => v === physics.com[k]), `${row.id} uses its measured centre of mass`);
      for (const box of furniture.solids) assert.ok(box.min.every((v, k) => v <= box.max[k] && v >= bounds.min[k] - 1e-6 && box.max[k] <= bounds.max[k] + 1e-6), `${row.id} solid ${box.name}`);

      if (row.family !== 'table') {
        const places = S.auditSeatPlaces(piece);
        assert.ok(places.ok && places.places === piece.userData.info.sitters, `${row.id}: ${JSON.stringify(places.violations)}`);
        const { seat } = L.anchorsOf(piece);
        assert.ok(seat.sitters === places.places && Math.abs(seat.height - furniture.seatY) < 1e-9, `${row.id} seat frame`);
      } else {
        const [surface] = piece.userData.nx.surfaces;
        assert.ok(surface.underApronY < surface.topY && surface.topY === piece.userData.info.topY, `${row.id} surface`);
      }
      if (n === 0) signatures.set(row.id, V.computeSceneSignature(root));
      passed++;
    }
  }
  // The same call builds the same piece.
  const K = createAtelier(CONDITIONS[0].theme);
  for (const row of rows) {
    const { root, spot } = stage(K, CONDITIONS[0]);
    S.createSeating(K, spot, row.id, { name: 'Piece', scale: 1 });
    assert.deepEqual(V.computeSceneSignature(root), signatures.get(row.id), `${row.id} is deterministic`);
  }
  passed++;
}

// ── 3. Finishes, limits and batching ─────────────────────────────────────────

function testFinishes() {
  const K = createAtelier();
  const looks = [{ wood: 'ebony', metal: 'brass', cover: 'velvet' }, { wood: 'pine', metal: 'bronzeDark', cover: 'slate' }, { wood: 'accent.shaded', metal: 'silver', cover: 'ochre.shaded' }];
  for (const [i, row] of rows.entries()) {
    const root = new THREE.Group();
    const plain = S.createSeating(K, root, row.id, { name: 'Plain' });
    const colours = (o) => { const set = new Set(); o.traverse((m) => m.isMesh && set.add(m.material)); return set; };
    // One of the looks may be the default already; the next one is not.
    const worn = [0, 1].map((k) => S.createSeating(K, root, row.id, { name: `Worn${k}`, x: 4 + 4 * k, ...looks[(i + k) % looks.length] })).find((o) => [...colours(o)].some((m) => !colours(plain).has(m)));
    assert.ok(worn, `${row.id} takes another finish`);
    // Named metals keep their own density only where the row says the part is made of them.
    assert.ok(Math.abs(worn.userData.nx.physics.mass / plain.userData.nx.physics.mass - 1) < 1e-9, `${row.id} weighs the same in any finish`);
    assert.ok(V.auditMassPlausibility(root).ok, `${row.id} keeps its mass`);
  }
  passed += rows.length;
  for (const row of rows) {
    const [least, most] = S.scaleRange(row);
    assert.ok(least <= 1 && most >= 1 && most - least > 0.03, `${row.id} scales from ${least} to ${most}`);
    for (const scale of [least - 0.01, most + 0.01]) assert.throws(() => S.createSeating(K, null, row.id, { scale }), RangeError);
  }
  passed += rows.length;
  for (const scale of [0.5, 1.3, NaN]) throws(() => S.createKlismos(K, null, { scale }), RangeError, `scale ${scale} is refused`);
  throws(() => S.createKlismos(K, null, { wood: 'cardboard' }), /swatch/i, 'an unknown finish is refused');
  throws(() => S.createSeatedCounter(K, null, { tier: 50 }), /tier/, 'an unknown tier is refused');
  throws(() => S.createStandingDesk(K, null, { topY: 1.4 }), /topY/, 'a desk out of range is refused');
  throws(() => S.createLoopBarStool(K, null, { seatHeight: 0.4 }), /seatHeight/, 'a gas lift has an end');

  for (const bake of ['bakeStaticGroup', 'createBatchedStaticGroup']) {
    const { root, spot } = stage(K);
    let x = -3;
    for (const id of ['chair.windsor_comb', 'sofa.chesterfield', 'chair.task_mesh', 'table.kang']) S.createSeating(K, spot, id, { name: id, x: (x += 1.6), fixed: true });
    const meshes = () => { let n = 0; root.traverse((o) => { if (o.isMesh) n++; }); return n; };
    const before = meshes();
    const tips = V.auditTippingStability(root).stats.angles;
    K[bake](root);
    ok(meshes() < before / 4, `${bake} merges ${before} meshes into ${meshes()}`);
    const after = V.auditPhysicalPlausibility(root);
    ok(after.ok, `${bake} keeps the gates clean\n${tell(after)}`);
    equal(after.stats.tipping.angles, tips, `${bake} keeps the tip angles`);
  }
  const { root, spot } = stage(K);
  const chair = S.createTaskChair(K, spot, { name: 'Moving' });
  K.bakeStaticGroup(root);
  const back = chair.userData.anchors.places[0].getWorldDirection(new THREE.Vector3()).clone();
  chair.userData.api.setSwivel(1);
  root.updateMatrixWorld(true);
  ok(chair.userData.anchors.places[0].getWorldDirection(new THREE.Vector3()).angleTo(back) > 0.9, 'a chair that may move survives batching with its moving parts');
}

// ── 4. Motion ────────────────────────────────────────────────────────────────

function testMotion() {
  const K = createAtelier();

  // Whatever the order, one state gives one pose.
  const movers = [
    [S.createEgyptianFoldingStool, 'setFold', (u) => [u]], [S.createIronCurule, 'setFold', (u) => [u]], [S.createHorseshoeFoldingChair, 'setFold', (u) => [u]],
    [S.createShellLounge, 'setSwivel', (u) => [6 * u - 3]], [S.createLoopBarStool, 'setSwivel', (u) => [4 * u]], [S.createTaskChair, 'setRoll', (u) => [2 * u, u]],
    [S.createLadderRocker, 'setRock', (u) => [0.36 * u - 0.18]], [S.createTubeChaise, 'setRecline', (u) => [0.44 * u - 0.2]],
  ];
  const order = V.shuffled(Array.from({ length: 21 }, (_, i) => i));
  for (const [make, setter, args] of movers) {
    const root = new THREE.Group();
    const piece = make(K, root, { name: 'Mover' });
    const set = piece.userData.api[setter];
    const at = (i) => { assert.equal(set(...args(i / 20)), undefined); root.updateMatrixWorld(true); return JSON.stringify(V.computeSceneSignature(root)); };
    const forward = Array.from({ length: 21 }, (_, i) => at(i));
    const backward = Array.from({ length: 21 }, (_, i) => at(20 - i)).reverse();
    const mixed = [];
    for (const i of order) mixed[i] = at(i);
    ok(new Set(forward).size > 15, `${make.name}.${setter} moves the piece`);
    equal([backward, mixed], [forward, forward], `${make.name}.${setter} is seek-safe`);
  }

  // Folding: feet stay down, the frame closes, the sling halves keep meeting in the middle.
  for (const [make, axis] of [[S.createEgyptianFoldingStool, 'z'], [S.createIronCurule, 'x'], [S.createHorseshoeFoldingChair, 'z']]) {
    for (const scale of [0.95, 1, 1.08]) {
      const root = new THREE.Group();
      const piece = make(K, root, { name: 'Fold', scale });
      const frames = ['frameA', 'frameB'].map((n) => root.getObjectByName(`Fold.${n}`));
      const slings = ['slingA', 'slingB'].map((n) => root.getObjectByName(`Fold.${n}`));
      const bars = () => { root.updateMatrixWorld(true); const [a, b] = frames.map((f) => new THREE.Box3().setFromObject(f.children.find((m) => m.name === 'Fold.floorBar'), true).getCenter(new THREE.Vector3())); return a.distanceTo(b); };
      const open = [bars(), 2 * Math.abs(slings[0].position[axis])];
      let last = Infinity;
      for (let i = 0; i <= 10; i++) {
        piece.userData.api.setFold(i / 10);
        const box = lowest(root);
        assert.ok(Math.abs(box.min.y) < 0.0006, `${make.name} foot at ${box.min.y} m when folded by ${i / 10}`);
        const rails = slings.map((s) => s.position[axis]);
        assert.ok(Math.abs(rails[0] + rails[1]) < 1e-9 && Math.abs(rails[0]) <= last + 1e-9, `${make.name} rails close evenly`);
        last = Math.abs(rails[0]);
        // Inner edges of both sling halves meet at the same height on the middle plane.
        const inner = slings.map((s) => { const b = new THREE.Box3().setFromObject(s, true); return b; });
        const gap = Math.max(inner[0].min[axis], inner[1].min[axis]) - Math.min(inner[0].max[axis], inner[1].max[axis]);
        assert.ok(gap < 0.004, `${make.name} sling opens by ${gap} m`);
      }
      ok(bars() < 0.45 * open[0] && 2 * last < 0.45 * open[1], `${make.name} folds its feet from ${open[0]} to ${bars()} m and its rails from ${open[1]} to ${2 * last} m`);
      piece.userData.api.setFold(0);
      ok(V.auditAnchorContract(root).ok, `${make.name} opens again`);
    }
  }

  // Swivel turns the sitter; rolling turns every wheel by its own path.
  for (const angle of [-2.2, 0.4, 1.9]) {
    const root = new THREE.Group();
    const chair = S.createTaskChair(K, root, { name: 'Task', yaw: 0.3 });
    chair.userData.api.setSwivel(angle);
    root.updateMatrixWorld(true);
    const spec = C.seatSpecOf({ root: { parent: root } }, chair.userData.anchors.places[0]);
    near(Math.cos(spec.yaw - 0.3 - angle), 1, 1e-9, 'the place faces where the seat was turned');
    near(spec.floorY, 0, 1e-9, 'its floor stays the floor');
    const travel = 0.17 * angle;
    chair.userData.api.setRoll(travel, 0.8);
    near(root.getObjectByName('Task.casterWheel.0').rotation.x * chair.userData.info.wheelRadius, travel, 1e-9, 'wheels roll without slip');
    near(root.getObjectByName('Task.caster.3').rotation.y, 0.8, 1e-12, 'forks trail the heading');
    ok(Math.abs(lowest(root).min.y) < 0.001, 'wheels stay on the floor');
  }

  // Rocking against first principles: energy taken from the posed chair itself.
  for (const scale of [0.9, 1, 1.1]) {
    const root = new THREE.Group();
    const chair = S.createLadderRocker(K, root, { name: 'Rocker', scale });
    const { runnerRadius: R, rockPeriod, rockPeriodSeated } = chair.userData.info;
    const body = chair.userData.nx.physics;
    const node = root.getObjectByName('Rocker.rocker');
    const com = (angle) => { chair.userData.api.setRock(angle); node.updateMatrix(); return new THREE.Vector3(...body.com).applyMatrix4(node.matrix); };
    for (const angle of [-0.18, -0.07, 0.05, 0.16]) {
      chair.userData.api.setRock(angle);
      near(lowest(root).min.y, 0, 0.0012, `runners stay on the floor at ${angle} rad`);
    }
    // Rest lies where the centre of mass is lowest; stiffness and inertia follow from there.
    const h = 1e-3;
    let rest = 0;
    for (let i = 0; i < 30; i++) rest -= (com(rest + h).y - com(rest - h).y) / (2 * h) / ((com(rest + h).y - 2 * com(rest).y + com(rest - h).y) / (h * h));
    const stiffness = (body.mass * L.GRAVITY * (com(rest + h).y - 2 * com(rest).y + com(rest - h).y)) / (h * h);
    const speed = com(rest + h).clone().sub(com(rest - h)).length() / (2 * h);
    const inertia = body.inertia[0] + body.mass * speed * speed;
    near(rockPeriod, 2 * Math.PI * Math.sqrt(inertia / stiffness), 0.01 * rockPeriod, 'rocking period');
    ok(rockPeriodSeated > rockPeriod && rockPeriodSeated < 4, `a sitter slows the chair to ${rockPeriodSeated} s`);
    chair.userData.api.setRock(0);
    ok(Math.abs(rest) < 0.12, `the empty chair rests ${rest} rad from level`);
    const swing = Array.from({ length: 600 }, (_, i) => S.rockAngle(i / 60, { amplitude: 0.1, period: rockPeriod }));
    near(V.measureSwing(swing, 1 / 60).period, rockPeriod, 0.01, 'rockAngle keeps that period');
    ok(R > 1.6 * body.com[1], 'the centre of curvature sits well above the centre of mass');
  }
  const light = S.createLadderRocker(K, new THREE.Group(), {}).userData.nx.physics;
  throws(() => S.rockingMotion(light, light.com[1] * 0.9), /cannot carry/, 'a runner tighter than the centre of mass cannot rock back');

  // The reclining frame slides along its own arc, so it never leaves the base.
  const root = new THREE.Group();
  const chaise = S.createTubeChaise(K, root, { name: 'Chaise' });
  const tilt = chaise.userData.anchors.recliner;
  const hip = () => { root.updateMatrixWorld(true); return chaise.userData.anchors.places[0].children[0].getWorldPosition(new THREE.Vector3()); };
  const radius = hip().distanceTo(tilt.position);
  for (const angle of [-0.2, 0.1, 0.24]) {
    chaise.userData.api.setRecline(angle);
    near(hip().distanceTo(tilt.position), radius, 1e-9, 'recline turns about the centre of the arc');
    ok(lowest(tilt).min.y > 0.05, 'and clears the floor');
  }
  chaise.userData.api.setRecline(9);
  near(tilt.rotation.z, chaise.userData.info.reclineRange[1], 1e-12, 'recline stops at the end of the arc');
}

// ── 5. Figures ───────────────────────────────────────────────────────────────

// The collision gate lets a sitter's own chair touch any part of the legs, which hides shins
// running through a cushion. Untagged as a chair, the piece gets no such pass.
function legHits(root, piece) {
  const tag = piece.userData.nx.furniture;
  const { kind } = tag;
  tag.kind = 'furniture';
  const hits = V.auditCollisions(root).violations.filter((v) => /^(shin|foot)/.test(v.part || ''));
  tag.kind = kind;
  return hits;
}

const SITTABLE = [
  ['chair.pavilion_lounge', {}], ['chair.shell_lounge', {}], ['sofa.foam_wedge', {}], ['chair.klismos', {}], ['chair.bentwood_cafe', {}], ['chair.windsor_comb', {}],
  ['chair.task_mesh', {}], ['chair.club_tub', {}], ['chair.loop_bar_stool', (height) => ({ seatHeight: { 1.55: 0.62, 1.72: 0.68, 1.89: 0.74 }[height] })], ['chair.milking_stool', {}], ['sofa.chesterfield', {}], ['sofa.church_pew', {}], ['chair.ladder_rocker', {}], ['sofa.cassapanca', {}],
];

function testFigures() {
  const K = createAtelier();
  const frames = 96;
  for (const [id, opts] of SITTABLE) {
    for (const [i, height] of HEIGHTS.entries()) {
      const { root, spot } = stage(K, CONDITIONS[i]);
      const piece = S.createSeating(K, spot, id, { name: 'Seat', ...(typeof opts === 'function' ? opts(height) : opts) });
      root.updateMatrixWorld(true);
      const { places } = piece.userData.anchors;
      const place = places[i % places.length];
      const figure = C.createFigure(K, root, { name: 'Sitter', height, armPosture: 'relaxed', coat: 'shirt' });
      const seat = C.seatSpecOf(figure, place);
      const { seat: frame } = L.anchorsOf(place);
      const world = L.anchorPoint(frame, new THREE.Vector3());
      assert.ok(world.distanceTo(new THREE.Vector3(seat.x, seat.y, seat.z)) < 1e-9 && Math.abs(seat.floorY - (id === 'sofa.cassapanca' ? 0.11 : 0)) < 1e-9, `${id}: seatSpecOf agrees with the contract frame`);
      near(Math.cos(seat.yaw - CONDITIONS[i].yaw), 1, 1e-9, `${id} faces its own front`);

      for (const direction of ['stand', 'sit']) {
        const probe = V.createMotionProbe([figure]);
        for (let f = 0; f <= frames; f++) {
          figure.applyPose(C.poseSitStand(figure, { seat, u: f / frames, direction, footForward: S.stanceFor(figure, place) }));
          probe.sample(f);
          if (f % 12) continue;
          const legs = legHits(root, piece);
          assert.equal(legs.length, 0, `${id}, ${height} m, ${direction} at ${f}/${frames}\n${tell({ violations: legs })}`);
          const hits = V.auditCollisions(root, { figureSeats: { Sitter: 'Seat' } });
          assert.ok(hits.ok, `${id}, ${height} m, ${direction} at ${f}/${frames}\n${tell(hits)}`);
        }
        const report = probe.report();
        ok(report.ok, `${id}, ${height} m, ${direction}: ${JSON.stringify(report.violations)}`);
        // Seated, the pelvis rests in the upholstery: neither hovering nor sunk through it.
        figure.applyPose(C.poseSitStand(figure, { seat, u: direction === 'stand' ? 0 : 1, direction, footForward: S.stanceFor(figure, place) }));
        root.updateMatrixWorld(true);
        const under = figure.hips.getWorldPosition(new THREE.Vector3()).y - 0.106 * figure.scale - seat.y;
        // Up to 85 mm since flesh and cushions give as their materials do (`giveUnder()`), 60 mm of it in a thick club cushion.
        ok(under < 0.004 && under > -0.085, `${id}, ${height} m: pelvis ${under} m from the seat`);
        if (direction === 'stand') {
          // The hips end up over the feet, off the seat.
          figure.applyPose(C.poseSitStand(figure, { seat, u: 1, footForward: S.stanceFor(figure, place) }));
          root.updateMatrixWorld(true);
          ok(figure.hips.getWorldPosition(new THREE.Vector3()).y > figure.dims.hipStand - 0.03, `${id}, ${height} m stands up`);
        }
      }
    }
  }

  // Company: as many sitters at once as the piece says it holds abreast.
  for (const [id, height, count] of [['sofa.church_pew', 1.72, 4], ['sofa.iron_garden_bench', 1.72, 3], ['sofa.camelback_settee', 1.55, 2], ['sofa.chesterfield', 1.72, 2]]) {
    const { root, spot } = stage(K, CONDITIONS[2]);
    const piece = S.createSeating(K, spot, id, { name: 'Bench' });
    root.updateMatrixWorld(true);
    const { places } = piece.userData.anchors;
    equal(piece.userData.info.abreast, count, `${id} seats ${count} abreast`);
    const taken = count === places.length ? places : [places[0], places[places.length - 1]];
    const names = taken.map((place, i) => {
      const figure = C.createFigure(K, root, { name: `Sitter${i}`, height, armPosture: 'relaxed', coat: 'shirt' });
      const seat = C.seatSpecOf(figure, place);
      figure.applyPose(C.poseSitStand(figure, { seat, u: 0, footForward: S.stanceFor(figure, place) }));
      return figure.name;
    });
    const hits = V.auditCollisions(root, { figureSeats: Object.fromEntries(names.map((n) => [n, 'Bench'])), limits: { figureFigureMinGap: 0 } });
    ok(hits.ok && names.length === count, `${id} seats ${names.length}\n${tell(hits)}`);
  }
}

// ── 6. Pairing ───────────────────────────────────────────────────────────────

function testPairing() {
  const pairs = [
    ['chair.klismos', 'table.danish_round', { yaw: 0.6 }, 'chair'], ['chair.bentwood_cafe', 'table.accessible', { along: -0.25 }, 'chair'], ['chair.shaker_dining', 'table.art_nouveau_desk', {}, 'chair'],
    ['chair.loop_bar_stool', 'table.counter_36', { along: 0.61 }, 'chair', { seatHeight: 0.62 }], ['chair.loop_bar_stool', 'table.counter_42', { along: -0.61 }, 'chair', { seatHeight: 0.76 }],
    ['chair.zaisu', 'table.kang', {}, 'floor'], ['chair.windsor_comb', 'table.accessible', {}, 'chair'],
  ];
  for (const [i, [seatId, tableId, options, mode, own]] of pairs.entries()) {
    const cond = CONDITIONS[i % 3];
    const K = createAtelier(cond.theme);
    const { root, spot } = stage(K, cond);
    const table = S.createSeating(K, spot, tableId, { name: 'Table', x: 0.4, z: 0.2, yaw: 0.35 });
    const seat = S.createSeating(K, spot, seatId, { name: 'Seat', ...own });
    const pair = S.pairSeating(seat, table, options);
    ok(pair.mode === mode && pair.clearance >= pair.required && pair.clearance < 0.45, `${seatId} at ${tableId}: ${JSON.stringify(pair)}`);
    ok(pair.required >= (mode === 'floor' ? S.FLOOR_LAP_CLEARANCE : L.KNEE_CLEARANCE_MIN), 'the right rule applies');
    equal(seat.userData.nx.furniture.pairedSurfaceId, table.userData.info.surfaceId, 'the seat knows its surface');
    const spatial = V.auditSceneSpatial(root, { requireFloor: true });
    ok(spatial.ok, `${seatId} at ${tableId}\n${tell(spatial)}`);
    // The sitter faces the table from outside its edge.
    root.updateMatrixWorld(true);
    const at = table.worldToLocal(seat.userData.anchors.places[0].getWorldPosition(new THREE.Vector3()));
    const ahead = seat.userData.anchors.places[0].getWorldDirection(new THREE.Vector3()).transformDirection(table.matrixWorld.clone().invert());
    const out = new THREE.Vector3(Math.sin(options.yaw || 0), 0, Math.cos(options.yaw || 0));
    near(ahead.dot(out), -1, 1e-9, 'the seat looks at the table');
    let edge = -Infinity;
    for (const [x, z] of table.userData.nx.surfaces[0].polygon) edge = Math.max(edge, x * out.x + z * out.z);
    near(at.dot(out) - edge, pair.reach, 1e-6, 'the sitter keeps the working distance');
  }
  // It also serves the engine's own furniture, and leaves the piece alone on request.
  const K = createAtelier();
  const g = new THREE.Group();
  const desk = L.createExecutiveDesk(K, g, { name: 'Desk' });
  const chair = L.createStudyChair(K, g, { name: 'Chair', x: 3 });
  near(S.pairSeating(chair, desk, { move: false }).clearance, 0.23, 1e-9, 'study chair at the executive desk');
  equal(chair.position.x, 3, 'move: false leaves it in place');
  ok(S.pairSeating(S.createWindsor(K, g, {}), desk).reach >= S.TABLE_REACH, 'arms may keep a chair out from under the top');
  throws(() => S.pairSeating(S.createLoopBarStool(K, g, {}), desk), /mm required/, 'a bar stool does not fit a desk');
  throws(() => S.pairSeating(S.createBentwoodChair(K, g, {}), S.createKangTable(K, g, {})), /mm required/, 'a chair does not fit a floor table');
  const low = S.createKangTable(K, g, {});
  low.userData.nx.surfaces[0].underApronY = 0.15;
  throws(() => S.pairSeating(S.createZaisu(K, g, {}), low), /mm required/, 'folded legs need their room too');
}

// ── 7. Negative controls ─────────────────────────────────────────────────────

function testControls() {
  const codes = V.PHYSICAL_VIOLATION_CODES;
  for (const cond of CONDITIONS) {
    const K = createAtelier(cond.theme);
    const build = (id, spoil, opts = {}) => {
      const { root, spot } = stage(K, cond);
      const piece = S.createSeating(K, spot, id, { name: 'Bad', scale: id === 'chair.loop_bar_stool' ? 1 : cond.scale, ...opts });
      spoil?.(piece, spot);
      root.updateMatrixWorld(true);
      return { root, piece };
    };
    const good = build('chair.klismos');
    ok(V.auditPhysicalPlausibility(good.root).ok && S.auditSeatPlaces(good.piece).ok, 'the untouched chair passes');

    const giant = build('chair.klismos', (_, spot) => spot.scale.setScalar(1.6));
    const size = V.auditDimensionPlausibility(giant.root);
    ok(found(size, codes.dimension, 'SEAT_HEIGHT') && found(size, codes.dimension, 'WIDTH'), 'a chair with its seat at 0.72 m is refused');

    const heavy = build('chair.bentwood_cafe', (p) => { p.userData.nx.furniture.mass *= 9; p.userData.nx.physics = { ...p.userData.nx.physics, mass: p.userData.nx.physics.mass * 9 }; });
    ok(found(V.auditMassPlausibility(heavy.root), codes.mass, 'MASS_RANGE'), 'a cafe chair of 24 kg is refused');

    // A stool balanced on its column: narrow foot, weight held high.
    const spindly = build('chair.loop_bar_stool', (p) => {
      const b = p.userData.nx.physics;
      p.userData.nx.physics = { ...b, com: [0, 0.7, 0], support: [[-0.05, -0.05], [0.05, -0.05], [0.05, 0.05], [-0.05, 0.05]] };
      p.userData.nx.furniture.com = null;
    });
    const tips = V.auditTippingStability(spindly.root);
    ok(found(tips, codes.tipping, 'STATIC_ANGLE') && found(tips, codes.tipping, 'SEAT_LOAD'), 'a top-heavy stool tips over');

    const shifted = build('sofa.chesterfield', (p) => { p.userData.nx.furniture.com = [0, 0.3, 0.3]; });
    ok(found(V.auditCenterOfMassContract(shifted.root), codes.com, 'MISMATCH'), 'a false centre of mass is refused');

    const twisted = build('chair.klismos', (p) => {
      const { seat } = L.anchorsOf(p);
      p.userData.nx.anchors = { ...L.anchorsOf(p), seat: { ...seat, y: [0, 0, 1], z: [0, 0.6, 1] } };
    });
    ok(found(V.auditAnchorContract(twisted.root), codes.anchors, 'BAD_FRAME'), 'a seat frame with a wrong axis is refused');
    throws(() => L.tagAnchors(twisted.piece, { seat: { y: [0, 1, 0], z: [0, 1, 0], height: 0.4 } }), RangeError, 'and cannot be tagged at all');
    const mute = build('chair.klismos', (p) => { p.userData.nx.anchors = { grips: L.anchorsOf(p).grips }; });
    ok(found(V.auditAnchorContract(mute.root), codes.anchors, 'MISSING_FRAME'), 'a chair must offer a seat');

    // Controls of the catalog's own check.
    const place = (p, change) => { const pl = p.userData.anchors.places[1]; pl.userData.nx.anchors = { seat: { ...L.anchorsOf(pl).seat, ...change } }; };
    const flagged = (id, spoil, code) => { const { piece } = build(id, spoil); return S.auditSeatPlaces(piece).violations.some((v) => v.code === code); };
    ok(flagged('sofa.church_pew', (p) => { p.userData.anchors.places[1].children[0].position.y += 0.05; }, 'PLACE_OFF_SEAT'), 'a place floating over the bench is refused');
    ok(flagged('sofa.church_pew', (p) => { p.userData.anchors.places[1].position.x = p.userData.anchors.places[0].position.x + 0.2; }, 'PLACE_CROWDED'), 'two sitters in one place are refused');
    ok(flagged('sofa.church_pew', (p) => place(p, { z: [1, 0, 0], x: [0, 0, -1] }), 'PLACE_AXES'), 'a sideways sitter is refused');
    ok(flagged('sofa.church_pew', (p) => { p.userData.info.seatFrontZ = 0.9; }, 'EDGE_LOAD'), 'a seat far ahead of its feet is refused');

    const open = build('chair.club_tub', (p) => { const m = p.children.find((o) => o.isMesh); m.geometry = m.geometry.clone(); m.geometry.setIndex([...m.geometry.index.array].slice(3)); });
    ok(!V.auditManifolds(open.root).ok, 'a hole in the leather is found');
    const lifted = build('chair.club_tub', (p) => { p.position.y = 0.05; });
    ok(found(V.auditSceneSpatial(lifted.root), 'FLOATING_PROP'), 'a hovering chair is found');
    const crowd = build('chair.klismos', (p, spot) => { S.createSeating(K, spot, 'sofa.chesterfield', { name: 'Sofa', x: 0.5 }); });
    ok(found(V.auditSceneSpatial(crowd.root), 'CHAIR_LEG_CLIP'), 'overlapping furniture is found');
  }

  // Figures: a seat spec off the seat, and one no leg can reach from.
  const K = createAtelier();
  for (const [i, height] of HEIGHTS.entries()) {
    const { root, spot } = stage(K, CONDITIONS[i]);
    const tub = S.createTubChair(K, spot, { name: 'Tub' });
    root.updateMatrixWorld(true);
    const figure = C.createFigure(K, root, { name: 'Sitter', height, coat: 'shirt', armPosture: 'relaxed' });
    const seat = C.seatSpecOf(figure, tub.userData.anchors.places[0]);
    const back = new THREE.Vector3(Math.sin(seat.yaw), 0, Math.cos(seat.yaw)).multiplyScalar(-0.25);
    figure.applyPose(C.poseSitStand(figure, { seat: { ...seat, x: seat.x + back.x, z: seat.z + back.z }, u: 0 }));
    ok(found(V.auditCollisions(root, { figureSeats: { Sitter: 'Tub' } }), 'FIGURE_SOLID_COLLISION'), 'a sitter pushed through the back is found');
    // Backed right into a deep cushion, the shins run through it; the gate alone would not say so.
    figure.applyPose(C.poseSitStand(figure, { seat, u: 0, footForward: S.stanceFor(figure, tub.userData.anchors.places[0]) }));
    equal(legHits(root, tub).length, 0, 'the offered place keeps the legs clear');
    figure.applyPose(C.poseSitStand(figure, { seat: { ...seat, x: seat.x + 0.8 * back.x, z: seat.z + 0.8 * back.z }, u: 0 }));
    ok(legHits(root, tub).some((v) => v.part.startsWith('shin')), 'shins in the cushion are found');
    const probe = V.createMotionProbe([figure]);
    figure.applyPose(C.poseSitStand(figure, { seat: { ...seat, y: 1.1 }, u: 0 }));
    probe.sample(0);
    ok(!probe.report().ok, 'feet that cannot reach the floor are found');
  }
}

export async function runSeatingTests() {
  passed = 0;
  await testRows();
  testCatalog();
  testFinishes();
  testMotion();
  testFigures();
  testPairing();
  testControls();
  console.log(`Seating and tables catalog passed (${passed} checks, ${seats.length} seats and ${rows.length - seats.length} tables, 3-condition sweep).`);
  return passed;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runSeatingTests();
