#!/usr/bin/env node
/**
 * NEngine Character-to-Cushion Softness Coupling Verification Suite (`test_seat_softness.mjs`)
 *
 *   1. Plush sofa, velvet armchair, club armchair, camelback settee, and feather bed:
 *      - Progressive compression during sit-down (`poseSitAndSettle`)
 *      - Steady settled dent (pelvis, thighs, backrest, resting hands/forearms)
 *      - Material-accurate viscoelastic rebound & residual feather imprint after rising
 *      - Tight `seatSinkOf()` synchronization (`gap <= 3 mm`, `penetration <= 10 mm`)
 *      - Lying on a feather bed / mattress (`pressBed()` and `pressSeat()`)
 *      - Multi-sitter shared sofa & world-rotated seating
 *   2. Hardness contrast: oak chair, comb-back Windsor, cast-iron bench, and granite stone bench
 *      short-circuit with exact 0-bit vertex equality and zero geometry dirtiness
 *   3. Three body sizes (1.56 m shirt, 1.72 m jacket, 1.88 m broad overcoat): real-weight scaling,
 *      monotonic dent depth, tight gap/penetration, and `auditBodies` (`exact`, `things: true`)
 *   4. Three-order bit-exact FNV-1a seek parity (Forward, Reverse, LCG-Shuffled) + fresh-vs-used
 *   5. `auditManifolds` watertightness (`rim === 0`) on all deformed cushions
 *   6. `proveAudit` negative control (planted unpressed, floating-gap, and hard-seat faults)
 *   7. Hot-loop performance (`<= 0.3 ms` per figure/frame) and invalid-input refusals
 */

import assert from 'node:assert/strict';
import * as T from '../src/core/three.js';
import { createAtelier } from '../src/core/index.js';
import { createFigure } from '../src/characters/figures.js';
import { planSitting } from '../src/characters/sitting.js';
import { poseSitAndSettle, seatContextOf } from '../src/characters/seat_postures.js';
import {
  armrestSurfaceAt,
  figureMassOf,
  groundSeatedHands,
  isSoftSeat,
  measureSeatContact,
  pressBed,
  pressSeat,
  seatContactsOf,
} from '../src/characters/seat_softness.js';
import { createArmchair } from '../src/library/furniture.js';
import { createSeating } from '../src/library/seating.js';
import { SOFTNESS_TABLE } from '../src/library/softness.js';
import {
  createFeatherBed,
  createFloorCushion,
  prepareSoft,
  pressSoft,
  seatSinkOf,
  softInfoOf,
} from '../src/library/soft_press.js';
import { auditBodies } from '../src/validation/body_gate.js';
import { auditManifolds } from '../src/validation/index.js';
import { proveAudit } from '../src/validation/proof.js';
import { createSolid, geometryIndex } from '../src/validation/solid_depth.js';

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const equal = (a, b, msg) => { assert.deepEqual(a, b, msg); passed++; };
const near = (a, b, tol, msg) => {
  assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} is not within ${tol} of ${b}`);
  passed++;
};
const throws = (fn, pattern, msg) => { assert.throws(fn, pattern, msg); passed++; };

function hashFloat32(arr) {
  let h = 0xcbf29ce484222325n;
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  for (let i = 0; i < bytes.length; i++) {
    h ^= BigInt(bytes[i]);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

function meshHash(root) {
  const parts = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    parts.push(`${o.name}:${hashFloat32(o.geometry.attributes.position.array)}:${hashFloat32(o.geometry.attributes.normal.array)}`);
  });
  return parts.join('|');
}

function makeStoneBench(K, parent) {
  const g = new T.Group();
  g.name = 'StoneBench';
  const mat = K.mat('#8A8780', 0.9, 0);
  mat.name = 'granite';
  K.boxOn(g, mat, 0, 0, 0, 1.3, 0.44, 0.44).name = 'StoneBench.seat';
  g.userData.softness = 'granite';
  parent.add(g);
  return g;
}

const THREE_PEOPLE = Object.freeze([
  { label: 'small_1.56', height: 1.56, build: 1.0, coat: 'shirt' },
  { label: 'mid_1.72', height: 1.72, build: 1.0, coat: 'jacket' },
  { label: 'tall_1.88_broad', height: 1.88, build: 1.12, coat: 'overcoat' },
]);

// ── 1. Plush Sofa, Velvet Armchair, Club Armchair & Progressive Sit-Down ─────

function testPlushSofaAndProgressiveLifecycle() {
  const K = createAtelier('night_study');
  const stage = new T.Group();
  stage.name = 'SofaLifecycleStage';
  const sofa = createSeating(K, stage, 'sofa.chesterfield', { name: 'Sofa' });
  const fig = createFigure(K, stage, {
    name: 'Sitter',
    height: 1.72,
    garments: 'continuous',
    coat: 'shirt',
    armPosture: 'relaxed',
    upperBody: 'articulated',
    hands: 'articulated',
  });
  const ctx = seatContextOf(fig, sofa);

  ok(isSoftSeat(sofa), 'plush chesterfield sofa is detected as soft');
  // Pre-build poses before pressing so dynamic `poseSitAndSettle` evaluates against the rest profile.
  const settledPose = poseSitAndSettle(fig, { piece: sofa, u: 1.0, direction: 'sit', context: ctx });
  const evalLifecyclePose = (t) => {
    if (t <= 2.0) return poseSitAndSettle(fig, { piece: sofa, u: t / 2.0, direction: 'sit', context: ctx });
    if (t <= 5.0) return settledPose;
    if (t <= 7.0) return poseSitAndSettle(fig, { piece: sofa, u: (t - 5.0) / 2.0, direction: 'stand', context: ctx });
    return poseSitAndSettle(fig, { piece: sofa, u: 1.0, direction: 'stand', context: ctx });
  };
  const restHash = meshHash(sofa);
  const plan = { figure: fig, pose: evalLifecyclePose, since: 0.42, until: 6.02, ramp: 0 };

  // Standing before touchdown (t = 0.20 s): exact 0 mm dent, untouched geometry!
  const rStand = pressSeat(plan, sofa, 0.20);
  equal(rStand.depth, 0, 'standing before touchdown leaves 0 mm dent');
  equal(rStand.active, false, 'standing before touchdown leaves sofa inactive');
  equal(meshHash(sofa), restHash, 'untouched sofa before touchdown matches exact rest hash');

  // Pre-refine now so `poseSitAndSettle` keeps a constant mesh signature while sitting down.
  prepareSoft(sofa, { refine: true });
  const refinedRestHash = meshHash(sofa);

  // Progressive sit-down compression as hips descend into cushion (t = 0.52 -> 0.58 -> 3.5 s).
  const rMid1 = pressSeat(plan, sofa, 0.52);
  const rMid2 = pressSeat(plan, sofa, 0.58);
  const rSettled = pressSeat(plan, sofa, 3.5);
  fig.applyPose(settledPose);
  stage.updateMatrixWorld(true);
  const mSettled = measureSeatContact(fig, settledPose, sofa);

  ok(rMid1.depth > 0.002 && rMid1.depth < rSettled.depth, `progressive sit-down mid-1 (${(rMid1.depth * 1000).toFixed(1)} mm)`);
  ok(rMid2.depth > rMid1.depth && rMid2.depth <= rSettled.depth, `progressive sit-down grows monotonically (${(rMid2.depth * 1000).toFixed(1)} mm)`);
  ok(rSettled.active && mSettled.dentDepth > 0.035 && mSettled.dentDepth < 0.070, `settled chesterfield dent is visible (${(mSettled.dentDepth * 1000).toFixed(1)} mm)`);
  ok(mSettled.gap <= 0.003, `settled sofa gap <= 3 mm (got ${(mSettled.gap * 1000).toFixed(2)} mm)`);
  ok(mSettled.penetration <= 0.010, `settled sofa penetration <= 10 mm (got ${(mSettled.penetration * 1000).toFixed(2)} mm)`);

  // Viscoelastic rebound after rising (until = 6.02 s, upholstery recovery = 0.25 s):
  const rReb0 = pressSeat(plan, sofa, 6.02, { seatedPose: settledPose });
  const rReb1 = pressSeat(plan, sofa, 6.12, { seatedPose: settledPose });
  const rReb2 = pressSeat(plan, sofa, 6.27, { seatedPose: settledPose });
  const rRebEnd = pressSeat(plan, sofa, 9.0, { seatedPose: settledPose });
  ok(rReb0.depth > 0.035, `dent still deep right at liftoff (${(rReb0.depth * 1000).toFixed(1)} mm)`);
  ok(rReb1.depth > 0.010 && rReb1.depth < rReb0.depth, `cushion rebounds progressively at +0.10 s (${(rReb1.depth * 1000).toFixed(1)} mm)`);
  ok(rReb2.depth > 0.002 && rReb2.depth < rReb1.depth, `cushion reaches ~10% at +1 recovery (${(rReb2.depth * 1000).toFixed(1)} mm)`);
  equal(rRebEnd.depth, 0, 'springy upholstery returns cleanly to 0 mm after rebound');
  equal(meshHash(sofa), refinedRestHash, 'sofa after full rebound is bit-identical to rest');

  // Velvet-covered armchair: cover material priority recognizes 'velvet', deforms cleanly with gap <= 3 mm.
  const velvetTub = createSeating(K, stage, 'chair.club_tub', { name: 'VelvetTub', cover: 'velvet', x: 2.5 });
  const vInfo = softInfoOf(velvetTub);
  equal(vInfo.surfaces[0]?.cover, 'velvet', 'velvet-covered club_tub resolves cover="velvet"');
  const figV = createFigure(K, stage, { name: 'VelvetSitter', height: 1.72, garments: 'continuous', coat: 'jacket', armPosture: 'relaxed' });
  const vPlan = planSitting(figV, { seat: velvetTub, way: 'feet_down' });
  const vPose = vPlan.pose(0);
  const vRes = pressSeat(vPlan, velvetTub, 2.0, { figure: figV, since: 0, until: 5.0 });
  figV.applyPose(vPose);
  stage.updateMatrixWorld(true);
  const vM = measureSeatContact(figV, vPose, velvetTub);
  ok(vRes.active && vM.dentDepth > 0.035, `velvet armchair dents visibly (${(vM.dentDepth * 1000).toFixed(1)} mm)`);
  ok(vM.gap <= 0.003, `velvet armchair gap <= 3 mm (got ${(vM.gap * 1000).toFixed(2)} mm)`);
  ok(vM.penetration <= 0.010, `velvet armchair penetration <= 10 mm (got ${(vM.penetration * 1000).toFixed(2)} mm)`);
  ok(auditManifolds(velvetTub).ok, 'deformed velvet armchair remains a closed manifold');

  // Club armchair with backrest + resting hand/forearm contact on adjacent cushion:
  const armchair = createArmchair(K, stage, { name: 'ClubChair', x: -2.5 });
  const figA = createFigure(K, stage, { name: 'ArmSitter', height: 1.72, garments: 'continuous', coat: 'shirt', armPosture: 'relaxed' });
  const aPlan = planSitting(figA, { seat: armchair, way: 'feet_down' });
  const aPose = aPlan.pose(0);
  const aContacts = seatContactsOf(figA, aPose, armchair);
  ok(aContacts.some((c) => c.shape === 'buttock'), 'armchair contacts include buttock');
  ok(aContacts.some((c) => c.shape === 'back'), 'armchair contacts include backrest yield');
  const aRes = pressSeat(aPlan, armchair, 2.0, { figure: figA, since: 0, until: 5.0 });
  ok(aRes.meshesTouched >= 2, `armchair deforms both seat cushion and backrest (meshesTouched=${aRes.meshesTouched})`);
  ok(auditManifolds(armchair).ok, 'deformed club armchair passes auditManifolds');

  // Resting hand on plush sofa cushion beside sitter generates explicit real-weight hand contact.
  const handPose = structuredClone(settledPose);
  handPose.hands[1] = { ...handPose.hands[1], pos: [0.35, 0.455, 0.08] };
  const withHand = seatContactsOf(fig, handPose, sofa);
  ok(withHand.some((c) => c.shape === 'hand' && c.load > 10 && c.load < 60), 'resting hand on sofa cushion emits real-weight hand contact');

  // Seated sofa hands rest cleanly on thighs (gap <= 4 mm, never floating!).
  ok(mSettled.handSupportOk && mSettled.maxHandGap <= 0.004, `settled sofa hands supported without floating (maxHandGap=${(mSettled.maxHandGap * 1000).toFixed(2)} mm)`);
}

// ── 2. Feather Bed (Sitting + Lying) & Material-Specific Rebound Comparison ──

function testFeatherBedAndMaterialRebound() {
  const K = createAtelier('night_study');
  const stage = new T.Group();

  // Feather bed: sitting on edge AND lying flat along mattress (both `pressBed` and `pressSeat`).
  const bed = createFeatherBed(K, stage, { name: 'DownBed' });
  const fig = createFigure(K, stage, { name: 'Sleeper', height: 1.72, garments: 'continuous', coat: 'shirt', armPosture: 'relaxed' });
  const mass = figureMassOf(fig);
  const sink = seatSinkOf(bed, { mass, scale: fig.dims.scale });
  ok(sink > 0.110 && sink <= 0.150, `feather bed seatSinkOf is deep (${(sink * 1000).toFixed(1)} mm)`);

  // Seated on bed edge at depressed height matching seatSinkOf:
  const edgePose = fig.restPose({ x: 0, y: 0, z: 0.12, yaw: 0 }, { posture: 'seated', seatHeight: 0.556 - sink });
  const rEdge = pressBed(edgePose, bed, 3.0, { figure: fig, since: 0, until: 5.0, ramp: 0.35 });
  fig.applyPose(edgePose);
  stage.updateMatrixWorld(true);
  const mEdge = measureSeatContact(fig, edgePose, bed);
  ok(rEdge.active && mEdge.dentDepth > 0.110, `feather bed edge dent is deep (${(mEdge.dentDepth * 1000).toFixed(1)} mm)`);
  ok(mEdge.gap <= 0.003, `feather bed seated gap <= 3 mm (got ${(mEdge.gap * 1000).toFixed(2)} mm)`);
  ok(mEdge.penetration <= 0.010, `feather bed seated penetration <= 10 mm (got ${(mEdge.penetration * 1000).toFixed(2)} mm)`);

  // After rising from feather bed (down has markStays = 1 by default): residual feather imprint remains!
  const rEdgeAfter = pressBed(edgePose, bed, 20.0, { figure: fig, since: 0, until: 5.0, ramp: 0.35 });
  near(rEdgeAfter.depth, rEdge.depth, 1e-4, 'feather bed retains full down imprint after rising (markStays=1)');

  // Partial-loft feather bed (markStays = 0.35): rebounds slowly at recovery = 1.5 s and holds 35% imprint.
  const bedPartial = createFeatherBed(K, stage, { name: 'LoftBed', x: 3.0, markStays: 0.35 });
  const edgePartial = fig.restPose({ x: 3.0, y: 0, z: 0.12, yaw: 0 }, { posture: 'seated', seatHeight: 0.556 - sink });
  const rP0 = pressBed(edgePartial, bedPartial, 5.0, { figure: fig, since: 0, until: 5.0, ramp: 0.35 });
  const rP1 = pressBed(edgePartial, bedPartial, 5.75, { figure: fig, since: 0, until: 5.0, ramp: 0.35 });
  const rPEnd = pressBed(edgePartial, bedPartial, 25.0, { figure: fig, since: 0, until: 5.0, ramp: 0.35 });
  ok(rP1.depth < rP0.depth && rP1.depth > rPEnd.depth, 'partial-loft feather bed rebounds gradually at recovery=1.5s');
  near(rPEnd.depth, rP0.depth * 0.35, 1e-3, 'partial-loft feather bed retains 35% residual feather imprint');

  // Lying flat on feather bed (same call works via pressSeat AND pressBed!).
  const bedLie = createFeatherBed(K, stage, { name: 'LieBed', x: -3.0 });
  const liePose = fig.restPose({ x: -3.0, y: 0, z: 0.02, yaw: Math.PI / 2 });
  liePose.hips.dx = 0; liePose.hips.dy = 0.55; liePose.hips.dz = 0;
  liePose.hips.pitch = -Math.PI / 2;
  liePose.spine = { pitch: 0, yaw: 0, roll: 0 };
  liePose.feet[0] = { pos: [-2.40, 0.50, 0.12], anklePos: [-2.40, 0.55, 0.12], yaw: Math.PI / 2, pitch: 0, toeBend: 0, planted: false, rocker: 0 };
  liePose.feet[1] = { pos: [-2.40, 0.50, -0.08], anklePos: [-2.40, 0.55, -0.08], yaw: Math.PI / 2, pitch: 0, toeBend: 0, planted: false, rocker: 0 };
  liePose.hands[0] = { ...liePose.hands[0], pos: [-3.08, 0.54, 0.24], hold: 1, floor: null };
  liePose.hands[1] = { ...liePose.hands[1], pos: [-3.08, 0.54, -0.20], hold: 1, floor: null };

  const lieContacts = seatContactsOf(fig, liePose, bedLie);
  ok(lieContacts.length >= 6, `lying posture emits full-body contacts (got ${lieContacts.length}: pelvis, thorax, head, legs, hands)`);
  ok(lieContacts.some((c) => c.shape === 'head'), 'lying posture emits head contact');
  ok(lieContacts.some((c) => c.shape === 'buttock'), 'lying posture emits pelvis contact');
  const rLieBed = pressBed(liePose, bedLie, 4.0, { figure: fig, since: 0, until: 10 });
  const hashBed = meshHash(bedLie);
  const rLieSeat = pressSeat(liePose, bedLie, 4.0, { figure: fig, since: 0, until: 10 });
  equal(meshHash(bedLie), hashBed, 'pressSeat() and pressBed() produce bit-identical lying deformation');
  ok(rLieBed.active && rLieBed.depth > 0.060 && rLieSeat.depth === rLieBed.depth, `lying on mattress compresses visibly (${(rLieBed.depth * 1000).toFixed(1)} mm)`);
  ok(auditManifolds(bedLie).ok, 'deformed lying feather bed passes auditManifolds');

  // Rebound rate contrast: polyurethane foam (0.30 s) vs memory foam (8.0 s) under same sitter!
  const foamPad = createFloorCushion(K, stage, { name: 'FastFoam', x: 0, z: 3.0, width: 0.8, depth: 0.8, height: 0.14, material: 'polyurethaneFoam', recovery: 0.30 });
  const memMat = {
    ...SOFTNESS_TABLE.polyurethaneFoam,
    modulus: { ...SOFTNESS_TABLE.polyurethaneFoam.modulus, value: 14000 },
    recovery: { value: 8.0, lo: 5, hi: 20, basis: 'assumed', src: 'ASSUMED' },
  };
  const memPad = createFloorCushion(K, stage, { name: 'MemoryFoam', x: 2.0, z: 3.0, width: 0.8, depth: 0.8, height: 0.14, material: memMat, recovery: 8.0 });
  const pFast = fig.restPose({ x: 0, y: 0, z: 3.0, yaw: 0 }, { posture: 'seated', seatHeight: 0.09 });
  const pMem = fig.restPose({ x: 2.0, y: 0, z: 3.0, yaw: 0 }, { posture: 'seated', seatHeight: 0.09 });
  const fastFull = pressSeat(pFast, foamPad, 2.0, { figure: fig, since: 0, until: 3.0, ramp: 0.2, syncDepth: 'load' });
  const memFull = pressSeat(pMem, memPad, 2.0, { figure: fig, since: 0, until: 3.0, ramp: 0.2, syncDepth: 'load' });
  const fastAfter = pressSeat(pFast, foamPad, 4.5, { figure: fig, since: 0, until: 3.0, ramp: 0.2, syncDepth: 'load' });
  const memAfter = pressSeat(pMem, memPad, 4.5, { figure: fig, since: 0, until: 3.0, ramp: 0.2, syncDepth: 'load' });
  ok(fastFull.depth > 0.020 && memFull.depth > 0.020, 'both foam pads indent visibly under sitter');
  ok(fastAfter.depth < 0.0005, `springy foam rebounds completely in +1.5 s (${(fastAfter.depth * 1000).toFixed(3)} mm)`);
  ok(memAfter.depth > 0.55 * memFull.depth, `memory foam holds >55% dent at +1.5 s (${(memAfter.depth * 1000).toFixed(1)} of ${(memFull.depth * 1000).toFixed(1)} mm)`);
}

// ── 3. Hardness Contrast: Wood, Stone, Metal (Exact 0-Bit Change) ────────────

function testHardnessContrast() {
  const K = createAtelier('night_study');
  const stage = new T.Group();
  const hardSeats = [
    ['oak_glastonbury', createSeating(K, stage, 'chair.glastonbury', { name: 'OakChair' })],
    ['windsor_wood', createSeating(K, stage, 'chair.windsor_comb', { name: 'WindsorChair', x: 1.5 })],
    ['iron_bench', createSeating(K, stage, 'sofa.iron_garden_bench', { name: 'IronBench', x: 3.5 })],
    ['stone_bench', makeStoneBench(K, stage)],
  ];
  const fig = createFigure(K, stage, { name: 'HeavySitter', height: 1.88, build: 1.15, garments: 'continuous', coat: 'overcoat', armPosture: 'relaxed' });
  const outBuf = { active: true, soft: true, depth: 99, sink: 99, contactsCount: 99, meshesTouched: 99, trianglesAdded: 99 };

  for (const [label, seat] of hardSeats) {
    equal(isSoftSeat(seat), false, `${label}: isSoftSeat() is false`);
    const beforeHash = meshHash(seat);
    const beforeBytes = [];
    const beforeVersions = [];
    seat.traverse((o) => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      beforeBytes.push(new Uint8Array(o.geometry.attributes.position.array.buffer.slice(0)));
      beforeVersions.push(o.geometry.attributes.position.version);
    });

    const pose = fig.restPose({ x: seat.position.x, y: 0, z: seat.position.z, yaw: 0 }, { posture: 'seated', seatHeight: 0.44 });
    const contacts = seatContactsOf(fig, pose, seat);
    equal(contacts.length, 0, `${label}: seatContactsOf() returns [] immediately`);

    const res = pressSeat(pose, seat, 2.0, { figure: fig, since: 0, until: 10, out: outBuf });
    equal(res, outBuf, `${label}: reuses caller out buffer (zero allocation)`);
    equal(res.active, false, `${label}: active is false`);
    equal(res.soft, false, `${label}: soft is false`);
    equal(res.depth, 0, `${label}: exact 0.000 mm depth`);
    equal(res.sink, 0, `${label}: exact 0.000 mm sink`);
    equal(res.meshesTouched, 0, `${label}: 0 meshes touched`);
    equal(res.trianglesAdded, 0, `${label}: 0 triangles added`);
    equal(meshHash(seat), beforeHash, `${label}: exact 0-bit FNV-1a vertex/normal hash match`);

    let idx = 0;
    seat.traverse((o) => {
      if (!o.isMesh || !o.geometry?.attributes?.position) return;
      const after = new Uint8Array(o.geometry.attributes.position.array.buffer, o.geometry.attributes.position.array.byteOffset, o.geometry.attributes.position.array.byteLength);
      equal(Buffer.compare(after, beforeBytes[idx]), 0, `${label}: exact byte-for-byte vertex buffer unchanged`);
      equal(o.geometry.attributes.position.version, beforeVersions[idx], `${label}: geometry attribute version unchanged (zero dirtiness)`);
      idx++;
    });
  }

  // Curved armrest curve sampling & hand grounding on Glastonbury oak chair (`gap <= 4 mm`, `0` wood clip!).
  const armStage = new T.Group();
  const oakChair = createSeating(K, armStage, 'chair.glastonbury', { name: 'CurvedOak' });
  const dip = armrestSurfaceAt(oakChair, 'left', 0.06);
  const crest = armrestSurfaceAt(oakChair, 'left', 0.20);
  const riser = armrestSurfaceAt(oakChair, 'left', -0.22);
  ok(Boolean(dip && crest && riser), 'armrestSurfaceAt samples curved oak armrest along entire Z span');
  ok(dip.y < crest.y - 0.015 && crest.y < riser.y - 0.10, `Glastonbury armrest follows real dip->crest->riser curve (dip=${(dip.y * 1000).toFixed(1)}, crest=${(crest.y * 1000).toFixed(1)}, riser=${(riser.y * 1000).toFixed(1)} mm)`);

  const sitterOak = createFigure(K, armStage, {
    name: 'OakArmSitter',
    height: 1.72,
    garments: 'continuous',
    coat: 'shirt',
    armPosture: 'relaxed',
    upperBody: 'articulated',
    hands: 'articulated',
  });
  const oakPlan = planSitting(sitterOak, { seat: oakChair, way: 'feet_down' });
  const oakRaw = oakPlan.pose(0);
  const oakGrounded = groundSeatedHands(sitterOak, oakRaw, oakChair, { target: 'armrest' });
  sitterOak.applyPose(oakGrounded);
  armStage.updateMatrixWorld(true);
  const oakM = measureSeatContact(sitterOak, oakGrounded, oakChair);
  ok(oakM.handSupportOk, `Glastonbury grounded hands pass support check (maxHandGap=${(oakM.maxHandGap * 1000).toFixed(2)} mm, pen=${(oakM.maxHandPenetration * 1000).toFixed(2)} mm)`);
  ok(oakM.maxHandGap <= 0.004, `Glastonbury armrest hand gap <= 4 mm (got ${(oakM.maxHandGap * 1000).toFixed(2)} mm)`);
  ok(oakM.maxHandPenetration <= 0.002, `Glastonbury armrest hand penetration <= 2 mm (got ${(oakM.maxHandPenetration * 1000).toFixed(2)} mm)`);
  ok(oakM.hands.every((h) => h.on === 'armrest'), 'both Glastonbury hands rest on the curved oak armrests');
  const oakBodyAudit = auditBodies({
    root: armStage,
    figures: [sitterOak],
    evalFrame: () => sitterOak.applyPose(oakGrounded),
    frames: [0],
    stage: 'exact',
    things: true,
  });
  ok(oakBodyAudit.ok, `Glastonbury grounded armrests pass auditBodies(exact, things:true) with 0 wood clip: ${JSON.stringify(oakBodyAudit.violations)}`);
}

// ── 4. Three Body Sizes, Multi-Sitter, Rotated Seat & auditBodies ────────────

function testThreeBodySizesAndBodyAudit() {
  const K = createAtelier('night_study');
  const dentsBySeat = { chesterfield: [], velvet_tub: [], settee: [] };

  for (const person of THREE_PEOPLE) {
    for (const [seatKey, make] of [
      ['chesterfield', (st) => createSeating(K, st, 'sofa.chesterfield')],
      ['velvet_tub', (st) => createSeating(K, st, 'chair.club_tub', { cover: 'velvet' })],
      ['settee', (st) => createSeating(K, st, 'sofa.camelback_settee', { cover: 'velvet' })],
    ]) {
      const stage = new T.Group();
      const seat = make(stage);
      const fig = createFigure(K, stage, {
        name: `Fig_${person.label}_${seatKey}`,
        height: person.height,
        build: person.build,
        garments: 'continuous',
        coat: person.coat,
        armPosture: 'relaxed',
        upperBody: 'articulated',
        hands: 'articulated',
      });
      const plan = planSitting(fig, { seat, way: 'feet_down' });
      const pose = plan.pose(0);
      const res = pressSeat(plan, seat, 2.0, { figure: fig, since: 0, until: 10 });
      fig.applyPose(pose);
      stage.updateMatrixWorld(true);
      const m = measureSeatContact(fig, pose, seat);

      ok(res.active && m.dentDepth > 0.020, `${person.label} on ${seatKey}: visible dent (${(m.dentDepth * 1000).toFixed(1)} mm)`);
      ok(m.gap <= 0.003, `${person.label} on ${seatKey}: gap <= 3 mm (got ${(m.gap * 1000).toFixed(2)} mm)`);
      ok(m.penetration <= 0.010, `${person.label} on ${seatKey}: penetration <= 10 mm (got ${(m.penetration * 1000).toFixed(2)} mm)`);
      ok(auditManifolds(seat).ok, `${person.label} on ${seatKey}: watertight manifold after press`);
      dentsBySeat[seatKey].push(m.dentDepth);

      // Run exact auditBodies with things: true on chesterfield for all 3 people!
      if (seatKey === 'chesterfield') {
        const rep = auditBodies({
          root: stage,
          figures: [fig],
          evalFrame: () => {
            pressSeat(plan, seat, 2.0, { figure: fig, since: 0, until: 10 });
            fig.applyPose(pose);
          },
          frames: [0],
          stage: 'exact',
          things: true,
        });
        ok(rep.ok && rep.checked.samples > 0 && rep.checked.things > 0, `${person.label} on pressed chesterfield passes auditBodies(exact, things:true): ${JSON.stringify(rep.violations)}`);
      }
    }
  }

  // Heavier body sizes indent deeper monotonically (1.56 m < 1.72 m < 1.88 m broad):
  for (const [seatKey, dents] of Object.entries(dentsBySeat)) {
    ok(dents[0] < dents[1] && dents[1] < dents[2], `${seatKey}: monotonic mass scaling (${dents.map((d) => (d * 1000).toFixed(1) + 'mm').join(' < ')})`);
  }

  // Multi-sitter shared sofa + world-rotated sofa (yaw = Math.PI / 2):
  const rotStage = new T.Group();
  const rotSofa = createSeating(K, rotStage, 'sofa.chesterfield', { name: 'RotSofa', yaw: Math.PI / 2, x: 1.0, z: -0.5 });
  const fig1 = createFigure(K, rotStage, { name: 'GuestA', height: 1.62, garments: 'continuous', coat: 'shirt', armPosture: 'relaxed' });
  const fig2 = createFigure(K, rotStage, { name: 'GuestB', height: 1.84, garments: 'continuous', coat: 'jacket', armPosture: 'relaxed' });
  const plan1 = planSitting(fig1, { seat: rotSofa, placeIndex: 0, way: 'feet_down' });
  const plan2 = planSitting(fig2, { seat: rotSofa, placeIndex: 2, way: 'feet_down' });
  const multiRes = pressSeat([
    { figure: fig1, plan: plan1, since: 0, until: 10 },
    { figure: fig2, plan: plan2, since: 0, until: 10 },
  ], rotSofa, 2.0);
  ok(multiRes.active && multiRes.meshesTouched >= 2, `rotated multi-sitter sofa deforms both cushions (meshesTouched=${multiRes.meshesTouched})`);
  const m1 = measureSeatContact(fig1, plan1.pose(0), rotSofa);
  const m2 = measureSeatContact(fig2, plan2.pose(0), rotSofa);
  ok(m1.dentDepth > 0.030 && m2.dentDepth > m1.dentDepth, `rotated sofa preserves weight scaling (${(m1.dentDepth * 1000).toFixed(1)} < ${(m2.dentDepth * 1000).toFixed(1)} mm)`);
  ok(m1.gap <= 0.003 && m1.penetration <= 0.010 && m2.gap <= 0.003 && m2.penetration <= 0.010, 'rotated multi-sitter gap <= 3 mm & pen <= 10 mm');
}

// ── 5. Three-Order Bit-Exact FNV-1a Seek Parity & Watertightness ─────────────

function testThreeOrderSeekParityAndManifolds() {
  const K = createAtelier('night_study');
  const times = [0.0, 0.3, 0.5, 0.65, 1.0, 2.5, 4.0, 4.1, 4.25, 4.6, 5.5, 8.0];

  // Build deterministic Fisher-Yates LCG shuffle order.
  const order = times.map((_, i) => i);
  let seed = 0x5eed18;
  for (let i = order.length - 1; i > 0; i--) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }

  for (const [label, makePiece] of [
    ['chesterfield', (st) => createSeating(K, st, 'sofa.chesterfield', { name: 'ParityPiece' })],
    ['feather_bed', (st) => createFeatherBed(K, st, { name: 'ParityPiece', markStays: 0.35 })],
  ]) {
    const stage = new T.Group();
    const piece = makePiece(stage);
    const fig = createFigure(K, stage, { name: 'SeekFig', height: 1.72, garments: 'continuous', coat: 'shirt', armPosture: 'relaxed' });
    const sink = seatSinkOf(piece, { mass: figureMassOf(fig), scale: fig.dims.scale });
    const pose = label === 'chesterfield'
      ? planSitting(fig, { seat: piece, way: 'feet_down' }).pose(0)
      : fig.restPose({ x: 0, y: 0, z: 0.12, yaw: 0 }, { posture: 'seated', seatHeight: 0.556 - sink });

    const evalAt = (t) => {
      pressSeat(pose, piece, t, { figure: fig, since: 0.4, until: 4.0, ramp: 0.4 });
      return meshHash(piece);
    };

    const fwd = times.map(evalAt);
    const rev = times.slice().reverse().map(evalAt).reverse();
    const shuf = new Array(times.length);
    for (const idx of order) shuf[idx] = evalAt(times[idx]);

    equal(rev, fwd, `${label}: Reverse seek order is bit-identical to Forward (FNV-1a)`);
    equal(shuf, fwd, `${label}: Shuffled seek order is bit-identical to Forward (FNV-1a)`);
    ok(new Set(fwd).size >= 6, `${label}: timeline produces distinct frames (${new Set(fwd).size} unique hashes)`);

    // Fresh piece evaluated directly at mid-rebound frame equals heavily-used piece!
    const freshStage = new T.Group();
    const freshPiece = makePiece(freshStage);
    pressSeat(pose, freshPiece, 4.25, { figure: fig, since: 0.4, until: 4.0, ramp: 0.4 });
    equal(meshHash(freshPiece), fwd[times.indexOf(4.25)], `${label}: fresh piece at t=4.25s equals used piece bit-for-bit`);

    // Watertightness check (rim === 0) on every deformed soft cushion mesh.
    pressSeat(pose, piece, 2.5, { figure: fig, since: 0.4, until: 4.0, ramp: 0.4 });
    ok(auditManifolds(piece).ok, `${label}: auditManifolds passes on deformed piece`);
    piece.traverse((o) => {
      if (!o.isMesh || !/\.(cushion|mattress)$/.test(o.name)) return;
      const solid = createSolid(o, { index: geometryIndex(o.geometry), closeRims: false });
      equal(solid.rim, 0, `${label}/${o.name}: deformed cushion is closed watertight (rim === 0)`);
    });
  }
}

// ── 6. proveAudit Negative Control ───────────────────────────────────────────

function testProveAuditNegativeControl() {
  const K = createAtelier('night_study');

  function auditSeatFitSoftness({ enablePress = true, floatLift = 0, perturbHard = 0, floatHands = 0 } = {}) {
    const stage = new T.Group();
    const sofa = createSeating(K, stage, 'sofa.chesterfield', { name: 'AuditSofa' });
    const wood = createSeating(K, stage, 'chair.glastonbury', { name: 'AuditWood', x: 2.5 });
    const figS = createFigure(K, stage, { name: 'SofaPerson', height: 1.72, garments: 'continuous', coat: 'shirt', armPosture: 'relaxed', upperBody: 'articulated', hands: 'articulated' });
    const figW = createFigure(K, stage, { name: 'WoodPerson', height: 1.72, garments: 'continuous', coat: 'shirt', armPosture: 'relaxed', upperBody: 'articulated', hands: 'articulated' });
    const planS = planSitting(figS, { seat: sofa, way: 'feet_down' });
    const planW = planSitting(figW, { seat: wood, way: 'feet_down' });
    const poseS = groundSeatedHands(figS, planS.pose(0), sofa);
    const poseW = groundSeatedHands(figW, planW.pose(0), wood);

    const woodBefore = meshHash(wood);
    if (enablePress) pressSeat(poseS, sofa, 2.0, { figure: figS, since: 0, until: 10 });
    pressSeat(poseW, wood, 2.0, { figure: figW, since: 0, until: 10 });

    if (floatLift !== 0) poseS.hips.dy += floatLift;
    if (floatHands !== 0) {
      poseW.hands[0].pos[1] += floatHands;
      poseW.hands[1].pos[1] += floatHands;
    }
    if (perturbHard !== 0) {
      let done = false;
      wood.traverse((m) => {
        if (!done && m.isMesh && m.geometry?.attributes?.position) {
          m.geometry.attributes.position.array[1] += perturbHard;
          done = true;
        }
      });
    }

    figS.applyPose(poseS);
    figW.applyPose(poseW);
    stage.updateMatrixWorld(true);

    const mSofa = measureSeatContact(figS, poseS, sofa);
    const mWood = measureSeatContact(figW, poseW, wood);
    const woodAfter = meshHash(wood);
    const violations = [];
    if (mSofa.gap > 0.003) violations.push({ code: 'SEAT_GAP', measured: mSofa.gap, required: 0.003 });
    if (mSofa.penetration > 0.010) violations.push({ code: 'SEAT_PENETRATION', measured: mSofa.penetration, required: 0.010 });
    if (!mSofa.handSupportOk || mSofa.maxHandGap > 0.004) {
      violations.push({ code: 'FLOATING_SEATED_HAND', measured: mSofa.maxHandGap, required: 0.004 });
    }
    if (!mWood.handSupportOk || mWood.maxHandGap > 0.004) {
      violations.push({ code: 'FLOATING_SEATED_HAND', measured: mWood.maxHandGap, required: 0.004 });
    }
    if (woodAfter !== woodBefore) violations.push({ code: 'HARD_SEAT_DEFORMED', measured: perturbHard, required: 0 });
    return { ok: violations.length === 0, checked: 5, violations };
  }

  const proof = proveAudit(
    () => auditSeatFitSoftness(),
    [
      { name: 'pressSeat omitted on soft sofa (penetration > 10 mm)', code: 'SEAT_PENETRATION', run: () => auditSeatFitSoftness({ enablePress: false }) },
      { name: 'sitter floats 12 mm above dented cushion (gap > 3 mm)', code: 'SEAT_GAP', run: () => auditSeatFitSoftness({ floatLift: 0.012 }) },
      { name: 'hard oak chair vertex shifted by 0.5 mm', code: 'HARD_SEAT_DEFORMED', run: () => auditSeatFitSoftness({ perturbHard: 0.0005 }) },
      { name: 'seated hands float 35 mm above oak armrests', code: 'FLOATING_SEATED_HAND', run: () => auditSeatFitSoftness({ floatHands: 0.035 }) },
    ],
    { name: 'seat_softness_contract' },
  );
  ok(proof.ok, `proveAudit passes healthy twin and catches all 4 planted faults: ${JSON.stringify(proof.violations)}`);
}

// ── 7. Hot-Loop Performance (<= 0.3 ms/frame) & Refusals ─────────────────────

function testPerformanceAndRefusals() {
  const K = createAtelier('night_study');
  const stage = new T.Group();
  const sofa = createSeating(K, stage, 'sofa.chesterfield');
  const velvetTub = createSeating(K, stage, 'chair.club_tub', { cover: 'velvet', x: 2.5 });
  const wood = createSeating(K, stage, 'chair.glastonbury', { x: -2.0 });

  const figS = createFigure(K, stage, { name: 'PerfSofa', height: 1.72, garments: 'continuous', coat: 'shirt', armPosture: 'relaxed' });
  const figV = createFigure(K, stage, { name: 'PerfVelvet', height: 1.72, garments: 'continuous', coat: 'shirt', armPosture: 'relaxed' });
  const figW = createFigure(K, stage, { name: 'PerfWood', height: 1.72, garments: 'continuous', coat: 'shirt', armPosture: 'relaxed' });
  const planS = planSitting(figS, { seat: sofa, way: 'feet_down' });
  const planV = planSitting(figV, { seat: velvetTub, way: 'feet_down' });
  const planW = planSitting(figW, { seat: wood, way: 'feet_down' });

  const outBuf = { active: false, soft: false, depth: 0, sink: 0, contactsCount: 0, meshesTouched: 0, trianglesAdded: 0 };
  const optsS = { figure: figS, since: 0.4, until: 5.0, ramp: 0.35, out: outBuf };
  const optsV = { figure: figV, since: 0.4, until: 5.0, ramp: 0.35, out: outBuf };
  const optsW = { figure: figW, since: 0.4, until: 5.0, ramp: 0.35, out: outBuf };

  // Warmup (lazy refinement + JIT compilation)
  for (let i = 0; i < 40; i++) {
    const t = i * 0.15;
    pressSeat(planS, sofa, t, optsS);
    pressSeat(planV, velvetTub, t, optsV);
    pressSeat(planW, wood, t, optsW);
  }

  // Full 10 s timeline at 60 fps (600 frames: approach, ramp, steady sit, rebound, rest)
  const frames = 600;
  let t0 = performance.now();
  for (let f = 0; f < frames; f++) pressSeat(planS, sofa, f / 60, optsS);
  const msSofa = (performance.now() - t0) / frames;

  t0 = performance.now();
  for (let f = 0; f < frames; f++) pressSeat(planV, velvetTub, f / 60, optsV);
  const msVelvet = (performance.now() - t0) / frames;

  t0 = performance.now();
  for (let f = 0; f < frames; f++) pressSeat(planW, wood, f / 60, optsW);
  const msWood = (performance.now() - t0) / frames;

  ok(msSofa <= 0.30, `plush sofa timeline average <= 0.30 ms/frame (got ${msSofa.toFixed(4)} ms)`);
  ok(msVelvet <= 0.30, `velvet armchair timeline average <= 0.30 ms/frame (got ${msVelvet.toFixed(4)} ms)`);
  ok(msWood <= 0.02, `hard wooden chair short-circuit <= 0.02 ms/frame (got ${msWood.toFixed(4)} ms)`);

  // Refusals
  throws(() => pressSeat(planS, null, 0), TypeError, 'pressSeat refuses null seat');
  throws(() => pressSeat(planS, {}, 0), TypeError, 'pressSeat refuses non-Object3D seat');
  throws(() => pressSeat(planS, sofa, NaN, { figure: figS }), RangeError, 'pressSeat refuses NaN time');
  throws(() => figureMassOf(figS, -10), RangeError, 'figureMassOf refuses negative mass');
  throws(() => figureMassOf(figS, 0), RangeError, 'figureMassOf refuses zero mass');
  throws(() => measureSeatContact(figS, planS.pose(0), null), TypeError, 'measureSeatContact refuses null seat');
}

testPlushSofaAndProgressiveLifecycle();
testFeatherBedAndMaterialRebound();
testHardnessContrast();
testThreeBodySizesAndBodyAudit();
testThreeOrderSeekParityAndManifolds();
testProveAuditNegativeControl();
testPerformanceAndRefusals();

console.log(`PASS test_seat_softness.mjs (${passed} checks)`);
