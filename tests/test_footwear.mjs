#!/usr/bin/env node
/**
 * NEngine Footwear Test Suite (`createFootwear`, `wearFootwear`, `auditFootwear`, `auditWornFootwear`)
 *
 *   1. All kinds in three sizes, and at half the points: closed surfaces, sole on the ground, true to size, left and right,
 *      lining inside the leather, sole below the insole
 *   2. Worn by a child, an average and a tall person who walk: sole on the ground, fit to foot and trousers
 *   3. Stairs, a slope and a seat; any order of frames gives the same shoes
 *   4. The plain shoes of a figure stay as they are, and wrong input is refused
 *   5. Planted faults: each audit must find its own
 */

import assert from 'node:assert/strict';
import * as T from 'three';
import { createAtelier, createTheme } from '../src/core/index.js';
import * as C from '../src/characters/index.js';
import { FOOTWEAR_KINDS, createFootwear, createFootwearPair, footwearGeometry } from '../src/library/index.js';
import { FOOTWEAR_VIOLATION_CODES, auditFootwear, auditTransforms, auditWornFootwear, computeSceneSignature, proveAudit, shuffled } from '../src/validation/index.js';

let checks = 0;
const ok = (value, message) => { checks++; assert.ok(value, message); };
const equal = (a, b, message) => { checks++; assert.equal(a, b, message); };
const refuses = (fn, pattern) => { checks++; assert.throws(fn, pattern); };
const say = (report) => report.violations.map((v) => `${v.code} ${v.id} ${v.frame ?? ''} ${v.message}`).join('; ');

const K = createAtelier(createTheme('night_study'));
const KINDS = Object.keys(FOOTWEAR_KINDS);
const BODIES = [{ height: 1.24, build: 0.95 }, { height: 1.72 }, { height: 1.89, build: 1.12 }];
const flat = () => 0;
const walker = (kind, options = {}) => C.createFigure(K, new T.Group(), { name: 'Walker', coat: 'shirt', footwear: { kind }, ...BODIES[1], ...options });
/** Audits every third frame of a walk along `waypoints`. */
const walked = (figure, ground = flat, waypoints = [[0, 0], [0, 1.6]]) => {
  const plan = C.planTerrainWalk(figure, { ground, waypoints });
  return { ground, frames: Math.floor(plan.endFrame / 3) + 1, evaluate: (i) => figure.applyPose(plan.pose(i * 3)) };
};
const totals = { shoes: 0, feet: 0, points: 0, surfaces: 0 };
const count = (report) => { for (const name of Object.keys(totals)) totals[name] += report.checked[name] ?? 0; };

function testProps() {
  for (const kind of KINDS) {
    const root = new T.Group();
    createFootwearPair(K, root, { kind, length: 0.18, x: -1, yaw: 0.6 });
    createFootwearPair(K, root, { kind, length: 0.24, step: 0.05 });
    createFootwearPair(K, root, { kind, length: 0.30, x: 1, yaw: 2, segments: 36 });
    const report = auditFootwear(root);
    count(report);
    ok(report.ok, `${kind}: ${say(report)}`);
    equal(report.checked.shoes, 6, `${kind}: every shoe is looked at`);
    ok(auditTransforms(root).ok, `${kind}: transforms`);
    // Left and right are mirror images
    const [left, right] = ['left', 'right'].map((side) => footwearGeometry({ kind, side }).parts);
    const [a, b] = [left, right].map((parts) => parts.leather.attributes.position.array);
    ok(a.every((v, i) => Math.abs(v - (i % 3 ? b[i] : -b[i])) < 1e-6), `${kind}: left mirrors right`);
  }
  const raised = new T.Group();
  createFootwearPair(K, raised, { kind: 'derby', y: 0.42 });
  ok(auditFootwear(raised, { ground: 0.42 }).ok, 'shoes stand on a shelf as well');
  const [fine, coarse] = [72, 36].map((segments) => footwearGeometry({ kind: 'chelsea', segments }).parts.leather.index.count);
  ok(coarse * 1.9 < fine, 'half the points round the shoe make half the triangles');
}

/** Points of the lining outside the leather, and places where the sole rises through the insole. */
function layers({ leather, lining, sole, rubber }) {
  const solid = (geometry) => {
    const { start, count: length } = geometry.userData.nxShells[0];
    const g = new T.BufferGeometry();
    g.setAttribute('position', geometry.attributes.position);
    g.setIndex([...geometry.index.array.slice(start, start + length)]);
    const mesh = new T.Mesh(g, new T.MeshBasicMaterial({ side: T.DoubleSide }));
    mesh.updateMatrixWorld();
    return mesh;
  };
  const [wall, floor, ground] = [leather, lining, sole ?? rubber].map(solid);
  const ray = new T.Raycaster();
  const [from, p, d] = [new T.Vector3(), new T.Vector3(), new T.Vector3()];
  const found = { points: 0, outside: 0, rays: 0, above: 0 };
  const { position } = lining.attributes;
  for (let i = 0; i < position.count; i += 5) {
    p.fromBufferAttribute(position, i);
    from.set(0, p.y, Math.min(0.25, Math.max(0.03, p.z)));
    const far = d.subVectors(p, from).length();
    if (far < 0.004) continue;
    ray.set(from, d.divideScalar(far));
    const hits = ray.intersectObject(wall);
    if (!hits.length) continue;
    found.points++;
    if (far > hits.at(-1).distance + 1e-4) found.outside++;
  }
  for (let z = 0.03; z < 0.21; z += 0.01) {
    for (const x of [-0.015, -0.005, 0.005, 0.015]) {
      ray.set(from.set(x, 0.6, z), d.set(0, -1, 0));
      const [inside, below] = [ray.intersectObject(floor).at(-1), ray.intersectObject(ground)[0]];
      if (!inside || !below) continue;
      found.rays++;
      if (below.point.y > inside.point.y) found.above++;
    }
  }
  return found;
}

function testLayers() {
  const seen = { points: 0, rays: 0 };
  for (const kind of KINDS) {
    const found = layers(footwearGeometry({ kind, side: 'left' }).parts);
    ok(found.points > 250 && found.rays > 50, `${kind}: lining and insole were looked at`);
    equal(found.outside, 0, `${kind}: the lining stays inside the leather`);
    equal(found.above, 0, `${kind}: the sole stays below the insole`);
    seen.points += found.points;
    seen.rays += found.rays;
  }
  const wide = footwearGeometry({ kind: 'monk', side: 'left' }).parts;
  wide.lining.scale(1.2, 1, 1);
  ok(layers(wide).outside > 0, 'planted: a lining that is too wide is found');
  const high = footwearGeometry({ kind: 'pump', side: 'left' }).parts;
  high.sole.translate(0, 0.012, 0);
  ok(layers(high).above > 0, 'planted: a sole that comes through the insole is found');
  return seen;
}

function testWorn() {
  for (const kind of KINDS) {
    for (const body of BODIES) {
      const figure = walker(kind, body);
      const report = auditWornFootwear(figure, walked(figure));
      count(report);
      ok(report.ok, `${kind} at ${body.height} m: ${say(report)}`);
      ok(report.checked.planted > 60, `${kind}: planted feet were looked at`);
      ok(figure.footwear.heel <= C.HEEL_ROOM + 1e-9, `${kind}: heel fits below the ankle`);
    }
  }
  // Simple panel legs and boots put on after one-piece clothes both stay fitted to the trousers
  for (const kind of KINDS) {
    const figure = walker(kind, { garments: 'panels', hands: 'articulated' });
    const report = auditWornFootwear(figure, walked(figure));
    count(report);
    ok(report.ok, `${kind} with simple panel clothes: ${say(report)}`);
  }
  const later = C.createFigure(K, new T.Group(), { name: 'Later', coat: 'shirt', garments: 'continuous', hands: 'articulated' });
  C.wearFootwear(K, later, { kind: 'longBoot' });
  const report = auditWornFootwear(later, walked(later));
  ok(report.ok, `boots put on after the clothes: ${say(report)}`);
}

function testGround() {
  const flight = C.flightGround({ rise: 0.17, run: 0.29, steps: 4 });
  const slope = (x, z) => 0.17 * Math.max(0, Math.min(2, z));
  for (const kind of ['oxford', 'workBoot', 'longBoot', 'pump']) {
    for (const [name, ground, waypoints, limit] of [['stairs', flight, [[0, -0.9], [0, 2]], 0.0035], ['slope', slope, [[0, -0.5], [0, 2.4]], 0.0080]]) {
      const figure = walker(kind);
      // Where a slope begins, a landing foot counts as planted 7 mm above it, in plain shoes as well
      const report = auditWornFootwear(figure, { ...walked(figure, ground, waypoints), limits: { worn: limit } });
      count(report);
      ok(report.ok, `${kind} on ${name}: ${say(report)}`);
    }
    const sitter = walker(kind);
    sitter.applyPose(sitter.restPose({ x: 0, y: 0, z: 0, yaw: 0.3 }, { posture: 'seated', seatHeight: 0.45 }));
    const seated = auditWornFootwear(sitter);
    ok(seated.ok, `${kind} on a seat: ${say(seated)}`);
  }
}

function testOrder() {
  const figure = walker('workBoot');
  const { frames, evaluate } = walked(figure);
  const print = (i) => { evaluate(i); figure.root.updateMatrixWorld(true); return figure.footwear.meshes.flat().map((m) => m.geometry.attributes.position.array.reduce((h, v, k) => (h + v * ((k % 97) + 1)) % 1e6, 0)).join(); };
  const forward = Array.from({ length: frames }, (_, i) => print(i));
  for (const i of shuffled(Array.from({ length: frames }, (_, n) => n), 7)) equal(print(i), forward[i], `frame ${i} is the same in any order`);
}

function testPlain() {
  for (const footwear of ['formal', 'casual', 'boot']) {
    const [a, b] = [0, 1].map(() => C.createFigure(K, new T.Group(), { name: 'Plain', footwear }));
    a.applyPose(a.restPose({ x: 0, y: 0, z: 0, yaw: 0 }));
    b.applyPose(b.restPose({ x: 0, y: 0, z: 0, yaw: 0 }));
    equal(a.footwear, undefined, `${footwear}: no modelled shoes unless asked for`);
    let parts = 0;
    a.root.traverse((o) => { if (/\.(ankleCap|midSole|shoeVamp|foreSole|toeCap)$/.test(o.name)) parts++; });
    equal(parts, 10, `${footwear}: the plain shoes are there`);
    equal(computeSceneSignature(a.root), computeSceneSignature(b.root), `${footwear}: same figure twice`);
  }
  const later = C.createFigure(K, new T.Group(), { name: 'Later' });
  const worn = C.wearFootwear(K, later, { kind: 'loafer', color: '#6B2A22' });
  equal(worn, later.footwear, 'shoes can be put on afterwards');
  let left = 0;
  later.root.traverse((o) => { if (/\.(ankleCap|midSole|shoeVamp|foreSole|toeCap)$/.test(o.name)) left++; });
  equal(left, 0, 'the plain shoes are gone then');
  refuses(() => C.wearFootwear(K, later, { kind: 'loafer' }), /already wears/);
  refuses(() => C.wearFootwear(K, C.createFigure(K, new T.Group(), {}), { kind: 'clog' }), /unknown kind/);
  refuses(() => createFootwear(K, new T.Group(), { side: 'middle' }), /neither left nor right/);
  refuses(() => createFootwear(K, new T.Group(), { length: 2 }), /outside/);
  refuses(() => createFootwear(K, new T.Group(), { segments: 30 }), /multiple of 4/);
  refuses(() => auditWornFootwear(C.createFigure(K, new T.Group(), {})), /wears no footwear/);
}

function testFaults() {
  const root = new T.Group();
  const pair = createFootwearPair(K, root, { kind: 'monk' });
  const [right] = pair.children;
  const moved = (object, key, axis, value) => () => {
    const was = object[key][axis];
    object[key][axis] = value(was);
    return () => { object[key][axis] = was; };
  };
  const hole = (mesh) => () => {
    const { array } = mesh.geometry.index;
    const was = array[2];
    array[2] = array[1];
    return () => { array[2] = was; };
  };
  const standing = proveAudit(() => auditFootwear(root), [
    { name: 'raised by 4 mm', code: 'SOLE_OFF_GROUND', plant: moved(right, 'position', 'y', () => 0.004) },
    { name: 'ball of the foot in the air', code: 'SOLE_OFF_GROUND', plant: moved(right, 'rotation', 'x', () => -0.03) },
    { name: 'sunk by 3 mm', code: 'SOLE_IN_GROUND', plant: moved(right, 'position', 'y', () => -0.003) },
    { name: 'stretched', code: 'WRONG_LENGTH', plant: moved(right, 'scale', 'z', () => 1.12) },
    { name: 'pushed together', code: 'SHOES_OVERLAP', plant: moved(right, 'position', 'x', (x) => x + 0.06) },
    { name: 'hole in the leather', code: 'OPEN_SURFACE', plant: hole(right.children[0]) },
    { name: 'left shoe on the right', code: 'WRONG_SIDE', run: () => { const other = new T.Group(); const shoe = createFootwear(K, other, { side: 'left' }); shoe.userData.footwear = { ...shoe.userData.footwear, side: 'right' }; return auditFootwear(other); } },
  ], { name: 'auditFootwear' });
  ok(standing.ok, `standing: ${say(standing)}`);

  const boots = walker('chelsea');
  const walk = walked(boots);
  const part = (figure, role) => figure.footwear.meshes[0].find((m) => m.name.endsWith(role));
  const stiff = walker('oxford');
  const rest = stiff.footwear.meshes.flat().map((m) => [m, m.geometry.attributes.position.array.slice()]);
  const stiffWalk = walked(stiff);
  const low = walker('loafer');
  const lowWalk = walked(low);
  const worn = proveAudit(() => auditWornFootwear(boots, walk), [
    { name: 'floating', code: 'SOLE_OFF_GROUND', plant: () => { boots.root.position.y += 0.01; const { evaluate } = walk; walk.evaluate = (i) => { evaluate(i); boots.root.position.y += 0.01; }; return () => { walk.evaluate = evaluate; }; } },
    { name: 'toes that do not bend', code: 'SOLE_IN_GROUND', run: () => auditWornFootwear(stiff, { ...stiffWalk, evaluate: (i) => { stiffWalk.evaluate(i); for (const [m, points] of rest) m.geometry.attributes.position.array.set(points); } }) },
    { name: 'shoe too small', code: 'WRONG_LENGTH', plant: () => { const all = boots.footwear.meshes[0]; for (const m of all) m.scale.z = 0.85; return () => { for (const m of all) m.scale.z = 1; }; } },
    { name: 'shaft too wide', code: 'THROUGH_TROUSERS', plant: moved(part(boots, 'leather'), 'scale', 'x', () => 1.9) },
    { name: 'sock too short', code: 'HEM_OPEN', run: () => { part(low, 'sock').position.y = -0.05; return auditWornFootwear(low, lowWalk); } },
    { name: 'hole in the sole', code: 'OPEN_SURFACE', plant: hole(part(boots, 'sole')) },
  ], { name: 'auditWornFootwear' });
  ok(worn.ok, `worn: ${say(worn)}`);
  const long = walker('longBoot');
  const tight = proveAudit(() => auditWornFootwear(long, walked(long)), [
    { name: 'trousers wider than the boot', code: 'THROUGH_TROUSERS', plant: () => { const all = long.footwear.meshes[0]; for (const m of all) m.scale.x = 0.6; return () => { for (const m of all) m.scale.x = 1; }; } },
    { name: 'one-piece trousers not tucked in', code: 'THROUGH_TROUSERS', run: () => {
      const wide = walker('longBoot', { garments: 'continuous' });
      wide.garments.recutLegs({ at: [0, 1, 2], width: [0.082, 0.074, 0.061] });
      return auditWornFootwear(wide, walked(wide));
    } },
  ], { name: 'auditWornFootwear' });
  ok(tight.ok, `long boot: ${say(tight)}`);
  const found = new Set([...standing.planted, ...worn.planted, ...tight.planted].filter((f) => f.found).flatMap((f) => f.codes));
  for (const code of FOOTWEAR_VIOLATION_CODES) ok(found.has(code), `${code} was found on a planted fault`);
  ok(!auditFootwear(new T.Group()).ok, 'an empty scene proves nothing');
  ok(!auditWornFootwear(boots, { ...walk, frames: 0 }).ok, 'no frames prove nothing');
  return standing.planted.length + worn.planted.length + tight.planted.length;
}

testProps();
const inside = testLayers();
testWorn();
testGround();
testOrder();
testPlain();
const planted = testFaults() + 2;
console.log(`Footwear suite: ${checks} checks passed on ${KINDS.length} kinds (${totals.shoes} standing shoes, ${totals.feet} feet in motion, ${totals.surfaces} surfaces, ${(totals.points / 1e6).toFixed(1)} million points, ${inside.points} places on the lining, ${inside.rays} on the insole); ${planted} of ${planted} planted faults found`);
