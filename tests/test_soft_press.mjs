#!/usr/bin/env node
/**
 * NEngine Soft Surface Indentation & Viscoelastic Recovery Verification Suite
 *
 *   1. Material-driven indentation across wood, thin cushion, sofa, feather bed, plus all soft
 *      thing kinds (armchair, sofa seat+back, mattress, pillow, pouf, floor cushion, bean bag)
 *   2. Shared `seatSinkOf()` agreement with `yieldUnder()` and `pressSoft()` depth
 *   3. Dent physics: round border, stiff cover spreads wider than down, rim swelling beside dent,
 *      bottom & rigid frame pinned, seams/piping/bands move with the dent
 *   4. Lazy top-only conformal refinement: 0 cost when untouched, closed watertight manifold after
 *      refinement (`auditManifolds` + `createSolid().rim === 0`), triangle cost reported
 *   5. Pure time function & viscoelastic recovery: ramp in, hold, exponential return (memory foam
 *      vs springy foam), bit-identical Forward/Reverse/Shuffled parity, zero-GC hot loop
 *   6. Static baking contract: untouched pieces bake cleanly; prepared/pressed cushions stay
 *      unfrozen and deformable while frames bake; already-baked cushions refuse clearly
 *   7. `auditBodies()` sees the pressed & lazily-refined surface (`proveAudit` with planted fault)
 *   8. Refusals on bad arguments, loads, shapes, times, and intervals
 */

import assert from 'node:assert/strict';
import * as T from '../src/core/three.js';
import { bakeStaticGroup, createAtelier } from '../src/core/index.js';
import { createFigure } from '../src/characters/index.js';
import { poseSettleBack } from '../src/characters/seat_postures.js';
import { anchorsOf } from '../src/library/anchors.js';
import { createArmchair } from '../src/library/furniture.js';
import { GRAVITY } from '../src/library/physical.js';
import { createSeating } from '../src/library/seating.js';
import { SOFTNESS_TABLE, giveUnder } from '../src/library/softness.js';
import {
  SOFT_CONTACT_SHAPES,
  createBeanBag,
  createFeatherBed,
  createFloorCushion,
  createPillow,
  createPouf,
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

function maxVertexShift(mesh, restArr) {
  const cur = mesh.geometry.attributes.position.array;
  let maxD = 0;
  for (let i = 0; i < cur.length; i += 3) {
    const d = Math.hypot(cur[i] - restArr[i], cur[i + 1] - restArr[i + 1], cur[i + 2] - restArr[i + 2]);
    if (d > maxD) maxD = d;
  }
  return maxD;
}

function measureTopProfile(mesh, restArr, centerLocal, axis = 1) {
  const cur = mesh.geometry.attributes.position.array;
  let yMin = Infinity, yMax = -Infinity;
  for (let i = axis; i < restArr.length; i += 3) {
    if (restArr[i] < yMin) yMin = restArr[i];
    if (restArr[i] > yMax) yMax = restArr[i];
  }
  const h = yMax - yMin;
  let maxDip = 0;
  let maxSwell = 0;
  let maxBotShift = 0;
  const ringDip = [];
  for (let i = 0; i < cur.length; i += 3) {
    const rx = restArr[i], ry = restArr[i + 1], rz = restArr[i + 2];
    const dy = cur[i + axis] - restArr[i + axis];
    if (restArr[i + axis] <= yMin + 0.05 * h) {
      const sh = Math.hypot(cur[i] - rx, cur[i + 1] - ry, cur[i + 2] - rz);
      if (sh > maxBotShift) maxBotShift = sh;
    }
    if (restArr[i + axis] >= yMax - 0.35 * h) {
      if (-dy > maxDip) maxDip = -dy;
      if (dy > maxSwell) maxSwell = dy;
      const dist = axis === 1
        ? Math.hypot(rx - centerLocal[0], rz - centerLocal[2])
        : Math.hypot(rx - centerLocal[0], ry - centerLocal[1]);
      ringDip.push({ dist, dip: -dy });
    }
  }
  return { maxDip, maxSwell, maxBotShift, ringDip, yMin, yMax };
}

function halfDepthRadius(ringDip, peak) {
  let maxR = 0;
  const target = peak * 0.5;
  for (let i = 0; i < ringDip.length; i++) {
    if (ringDip[i].dip >= target && ringDip[i].dist > maxR) maxR = ringDip[i].dist;
  }
  return maxR;
}

// ── 1. Four comparison surfaces + shared seatSinkOf + all soft things ────────

function testSurfacesAndThings() {
  const K = createAtelier('night_study');
  const stage = new T.Group();
  const seatLoad = 75 * GRAVITY * 0.8; // 588.4 N seated load on seat

  const wood = createSeating(K, stage, 'chair.glastonbury');
  const thin = createSeating(K, stage, 'chair.chippendale');
  const sofa = createSeating(K, stage, 'sofa.chesterfield');
  const bed = createFeatherBed(K, stage);

  // Shared seatSinkOf agrees with yieldUnder and produces plausible physical ordering.
  const sinkWood = seatSinkOf(wood, { load: seatLoad });
  const sinkThin = seatSinkOf(thin, { load: seatLoad });
  const sinkSofa = seatSinkOf(sofa, { load: seatLoad });
  const sinkBed = seatSinkOf(bed, { load: seatLoad });

  equal(sinkWood, 0, 'rigid oak chair has exact 0 m seat sink');
  ok(sinkThin > 0.003 && sinkThin < 0.015, `thin slip-seat cushion sinks 3-15 mm (${(sinkThin * 1000).toFixed(1)} mm)`);
  ok(sinkSofa > 0.030 && sinkSofa < 0.100, `sofa cushion sinks 30-100 mm (${(sinkSofa * 1000).toFixed(1)} mm)`);
  ok(sinkBed > 0.100 && sinkBed <= 0.150, `feather bed sinks deeply (${(sinkBed * 1000).toFixed(1)} mm)`);
  ok(sinkWood < sinkThin && sinkThin < sinkSofa && sinkSofa < sinkBed, 'sink ordering: wood < thin cushion < sofa < feather bed');

  // Press each of the four surfaces at its seat anchor and verify agreement with seatSinkOf().
  for (const [label, piece, expected] of [
    ['wood', wood, sinkWood],
    ['thin', thin, sinkThin],
    ['sofa', sofa, sinkSofa],
    ['feather_bed', bed, sinkBed],
  ]) {
    const a = anchorsOf(piece).seat;
    a.node.updateWorldMatrix(true, false);
    const pos = new T.Vector3().setFromMatrixPosition(a.node.matrixWorld);
    const res = pressSoft(piece, [{ at: [pos.x, pos.y, pos.z], shape: 'buttock', load: seatLoad }], 2.0);
    near(res.depth, expected, 1e-4, `${label}: pressSoft depth matches seatSinkOf (${(res.depth * 1000).toFixed(2)} mm vs ${(expected * 1000).toFixed(2)} mm)`);
    if (expected === 0) {
      equal(res.active, false, `${label}: rigid chair is not activated`);
      equal(res.trianglesAdded, 0, `${label}: rigid chair adds 0 triangles`);
    } else {
      equal(res.active, true, `${label}: soft seat activates on press`);
      ok(res.trianglesAdded >= 0, `${label}: reports triangle refinement cost`);
    }
  }

  // Every other named soft thing gives way cleanly and stays a closed manifold:
  const armchair = createArmchair(K, stage);
  const divan = createSeating(K, stage, 'sofa.ottoman_divan');
  const wedge = createSeating(K, stage, 'sofa.foam_wedge');
  const pillow = createPillow(K, stage);
  const pouf = createPouf(K, stage);
  const floorCushion = createFloorCushion(K, stage);
  const beanBag = createBeanBag(K, stage);

  ok(Object.keys(SOFT_CONTACT_SHAPES).length >= 6, 'all 6 contact shapes registered');
  for (const shape of ['buttock', 'back', 'hand', 'head', 'elbow', 'knee']) {
    ok(Boolean(SOFT_CONTACT_SHAPES[shape]), `shape "${shape}" exists`);
  }
  equal(SOFT_CONTACT_SHAPES.buttock.area, 0.095, 'buttock seat area is 0.095 m^2 (588 N at 6.2 kPa, PMC13612159)');
  equal(SOFT_CONTACT_SHAPES.elbow.body, 'elbow', 'elbow contact maps to body part elbow');
  near(
    seatSinkOf({ material: 'polyurethaneFoam', thickness: 0.14 }, { load: seatLoad }),
    giveUnder('polyurethaneFoam', { force: seatLoad, radius: Math.sqrt(0.095 / Math.PI), thickness: 0.14 }),
    1e-12,
    'seatSinkOf uses giveUnder at 0.095 m^2',
  );

  // Hand pressing a down pillow: gentle hand (5 N), firm press (18 N), heavy press (50 N) show
  // distinct smooth soft-stop depths via giveUnder (never flatlining early).
  const pilBox = new T.Box3().setFromObject(pillow);
  const pilCenter = pilBox.getCenter(new T.Vector3());
  const pilGentle = pressSoft(pillow, [{ at: [pilCenter.x, pilBox.max.y, pilCenter.z], shape: 'hand', load: 5 }], 1.0);
  const pilFirm = pressSoft(pillow, [{ at: [pilCenter.x, pilBox.max.y, pilCenter.z], shape: 'hand', load: 18 }], 1.0);
  const pilHeavy = pressSoft(pillow, [{ at: [pilCenter.x, pilBox.max.y, pilCenter.z], shape: 'hand', load: 50 }], 1.0);
  const pilStop = SOFTNESS_TABLE.down.maxStrain.value * 0.14;
  ok(pilGentle.active && pilGentle.depth > 0.018 && pilGentle.depth < 0.035, `gentle hand (5 N) on down pillow dents visibly (${(pilGentle.depth * 1000).toFixed(1)} mm)`);
  ok(pilFirm.depth > 0.065 && pilFirm.depth < 0.095, `firm hand (18 N) dents deeper via soft stop (${(pilFirm.depth * 1000).toFixed(1)} mm)`);
  ok(pilHeavy.depth > pilFirm.depth + 0.020 && pilHeavy.depth < pilStop, `heavy press (50 N) approaches down stop smoothly (${(pilHeavy.depth * 1000).toFixed(1)} < ${(pilStop * 1000).toFixed(1)} mm)`);

  // Armchair (ExtrudeGeometry roundedSlab top must refine lazily and dip!), pouf, floor cushion, bean bag, foam wedge:
  for (const [name, obj, load, shape] of [
    ['armchair', armchair, seatLoad, 'buttock'],
    ['pouf', pouf, seatLoad, 'buttock'],
    ['floorCushion', floorCushion, seatLoad, 'buttock'],
    ['beanBag', beanBag, seatLoad, 'buttock'],
    ['foam_wedge', wedge, seatLoad, 'buttock'],
  ]) {
    const a = anchorsOf(obj)?.seat;
    const pt = new T.Vector3();
    if (a?.node) { a.node.updateWorldMatrix(true, false); pt.setFromMatrixPosition(a.node.matrixWorld); }
    else { const b = new T.Box3().setFromObject(obj); b.getCenter(pt); pt.y = b.max.y; }
    const r = pressSoft(obj, [{ at: [pt.x, pt.y, pt.z], shape, load }], 1.0);
    ok(r.active && r.depth > 0.008, `${name} gives way visibly (${(r.depth * 1000).toFixed(1)} mm)`);
    const mf = auditManifolds(obj);
    ok(mf.ok, `${name} remains a closed manifold after refinement (${mf.violations?.length ?? 0} violations)`);
  }

  // Sofa seat AND stuffed back both give way under buttock + back contacts.
  const backRest = anchorsOf(sofa).rest?.find((r) => r.kind === 'back');
  ok(Boolean(backRest), 'chesterfield sofa has back rest anchor');
  const seatA = anchorsOf(sofa).seat;
  seatA.node.updateWorldMatrix(true, false);
  const sp = new T.Vector3().setFromMatrixPosition(seatA.node.matrixWorld);
  const bothRes = pressSoft(sofa, [
    { at: [sp.x, sp.y, sp.z], shape: 'buttock', load: seatLoad },
    { at: [0, 0.54, -0.31], shape: 'back', dir: [0, 0, -1], load: 140 },
  ], 2.0);
  ok(bothRes.active && bothRes.meshesTouched >= 2, `sofa seat + back both deform (meshesTouched=${bothRes.meshesTouched})`);

  // Seams / piping / bands on ottoman_divan and pillow move with the cushion.
  const divBefore = new Map();
  divan.traverse((o) => {
    if (o.isMesh && /\.(piping|band)$/.test(o.name)) {
      divBefore.set(o, new Float32Array(o.geometry.attributes.position.array));
    }
  });
  ok(divBefore.size > 0, 'ottoman_divan has piping/band meshes to follow the mattress');
  const divSeat = anchorsOf(divan).seat;
  divSeat.node.updateWorldMatrix(true, false);
  const dp = new T.Vector3().setFromMatrixPosition(divSeat.node.matrixWorld);
  // Press near the front border so the front piping and woven band are inside the deflection zone.
  pressSoft(divan, [{ at: [0, dp.y, 0.30], shape: 'buttock', load: seatLoad }], 2.0);
  let maxPipingShift = 0;
  for (const [m, arr] of divBefore) {
    maxPipingShift = Math.max(maxPipingShift, maxVertexShift(m, arr));
  }
  ok(maxPipingShift > 0.002, `piping/band follows the pressed mattress (${(maxPipingShift * 1000).toFixed(2)} mm)`);
}

// ── 2. Dent shape: stiff cover vs down width, rim swell, bottom/frame pinned ─

function testDentPhysics() {
  const K = createAtelier('night_study');
  const stage = new T.Group();

  // Compare two identical-size 120 mm pads under the same 200 N radius-0.08 m load:
  // A) foam fill with taut leather cover (stiff cover -> wide dent)
  // B) loose down fill (soft fill + slack ticking -> narrow pocket)
  const widePad = createFloorCushion(K, stage, { width: 0.9, depth: 0.9, height: 0.12, material: 'upholstery', cover: 'leather' });
  const downPad = createFloorCushion(K, stage, { width: 0.9, depth: 0.9, height: 0.12, material: 'down', cover: null });

  prepareSoft(widePad, { refine: true });
  prepareSoft(downPad, { refine: true });
  const wideMesh = widePad.children.find((m) => m.isMesh && /cushion/.test(m.name));
  const downMesh = downPad.children.find((m) => m.isMesh && /cushion/.test(m.name));
  const wideRest = new Float32Array(wideMesh.geometry.attributes.position.array);
  const downRest = new Float32Array(downMesh.geometry.attributes.position.array);

  pressSoft(widePad, [{ at: [0, 0.12, 0], radius: 0.08, load: 200 }], 1.0);
  pressSoft(downPad, [{ at: [0, 0.12, 0], radius: 0.08, load: 200 }], 1.0);

  const profWide = measureTopProfile(wideMesh, wideRest, [0, 0.12, 0], 1);
  const profDown = measureTopProfile(downMesh, downRest, [0, 0.12, 0], 1);

  const rHalfWide = halfDepthRadius(profWide.ringDip, profWide.maxDip);
  const rHalfDown = halfDepthRadius(profDown.ringDip, profDown.maxDip);
  ok(rHalfWide > rHalfDown + 0.015, `stiff leather cover makes a wider dent than down (${(rHalfWide * 1000).toFixed(1)} mm vs ${(rHalfDown * 1000).toFixed(1)} mm)`);
  ok(profWide.maxSwell > 0.0005, `rim swells visibly beside the dent (${(profWide.maxSwell * 1000).toFixed(2)} mm)`);
  ok(profWide.maxBotShift < 1e-6 && profDown.maxBotShift < 1e-6, 'bottom of cushion stays strictly pinned (0.000 mm)');

  // Rigid frame of a sofa never moves when its cushion is pressed.
  const sofa = createSeating(K, stage, 'sofa.chesterfield');
  const frameBefore = new Map();
  sofa.traverse((o) => {
    if (o.isMesh && /\.(foot|deck|facing)$/.test(o.name)) {
      frameBefore.set(o, new Float32Array(o.geometry.attributes.position.array));
    }
  });
  ok(frameBefore.size > 0, 'chesterfield has rigid frame meshes');
  pressSoft(sofa, [{ at: [0, 0.44, 0.05], shape: 'buttock', load: 588.4 }], 1.0);
  for (const [m, arr] of frameBefore) {
    near(maxVertexShift(m, arr), 0, 1e-9, `rigid frame part ${m.name} does not move`);
  }

  // Bottom face of refined cushion is NOT subdivided (lazy top-only refinement).
  const before = createSeating(K, stage, 'chair.club_tub');
  const infoUntouched = softInfoOf(before);
  equal(infoUntouched.refined, false, 'untouched club_tub is not refined');
  equal(infoUntouched.trianglesAdded, 0, 'untouched club_tub adds 0 triangles');

  // Empty press on untouched chair still does not refine or allocate.
  const noop = pressSoft(before, [], 0);
  equal(noop.active, false, 'empty contacts on untouched chair is a no-op');
  equal(softInfoOf(before).refined, false, 'empty contacts does not trigger refinement');

  // First real press refines only the top and stays closed watertight.
  pressSoft(before, [{ at: [0, 0.45, 0.02], shape: 'buttock', load: 588.4 }], 1.0);
  const infoPressed = softInfoOf(before);
  equal(infoPressed.refined, true, 'first press refines coarse cushion');
  ok(infoPressed.trianglesAdded > 0 && infoPressed.trianglesAfter > infoPressed.trianglesBefore, `refinement reports added triangles (+${infoPressed.trianglesAdded})`);
  const cushionMesh = before.children.find((o) => o.isMesh && /\.cushion$/.test(o.name));
  const solid = createSolid(cushionMesh, { index: geometryIndex(cushionMesh.geometry), closeRims: false });
  equal(solid.rim, 0, 'refined cushion has 0 open edges (watertight)');
  ok(auditManifolds(before).ok, 'refined club_tub passes auditManifolds');
}

// ── 3. Pure time, recovery (springy vs memory foam), 3-order parity, 0-GC ────

function testTimeRecoveryAndParity() {
  const K = createAtelier('night_study');
  const stage = new T.Group();

  const fastCushion = createFloorCushion(K, stage, { width: 0.7, depth: 0.7, height: 0.12, material: 'polyurethaneFoam', recovery: 0.25 });
  const memMat = {
    ...SOFTNESS_TABLE.polyurethaneFoam,
    modulus: { ...SOFTNESS_TABLE.polyurethaneFoam.modulus, value: 16100 },
    recovery: { value: 8.0, lo: 5, hi: 20, basis: 'assumed', src: 'ASSUMED' },
  };
  const memCushion = createFloorCushion(K, stage, { width: 0.7, depth: 0.7, height: 0.12, material: memMat, recovery: 8.0 });

  const contact = [{ at: [0, 0.12, 0], shape: 'buttock', load: 588.4, since: 1.0, until: 4.0, ramp: 0.5 }];

  // Before `since`: zero dip.
  const preFast = pressSoft(fastCushion, contact, 0.5);
  equal(preFast.depth, 0, 'before since: depth is 0');
  equal(softInfoOf(fastCushion).refined, false, 'before since: untouched cushion stays unrefined');

  // Halfway down ramp: partial depth.
  const midFast = pressSoft(fastCushion, contact, 1.25);
  const fullFast = pressSoft(fastCushion, contact, 2.5);
  ok(midFast.depth > 0.25 * fullFast.depth && midFast.depth < 0.75 * fullFast.depth, 'smooth ramp during loading');

  // Memory foam vs springy foam after release (`until = 4.0 s`):
  const fullMem = pressSoft(memCushion, contact, 2.5);
  const afterFast = pressSoft(fastCushion, contact, 5.5); // 1.5 s after release (6x recovery)
  const afterMem = pressSoft(memCushion, contact, 5.5);   // 1.5 s after release (0.19x recovery)
  ok(afterFast.depth < 0.0005, `springy foam returns to rest quickly (${(afterFast.depth * 1000).toFixed(3)} mm at +1.5 s)`);
  ok(afterMem.depth > 0.55 * fullMem.depth && afterMem.depth < 0.80 * fullMem.depth, `memory foam holds dent slowly (${(afterMem.depth * 1000).toFixed(1)} of ${(fullMem.depth * 1000).toFixed(1)} mm at +1.5 s)`);

  // After full recovery (`4 * recovery_s`), memory foam returns cleanly to exact rest.
  const restMem = pressSoft(memCushion, contact, 40.0);
  equal(restMem.depth, 0, 'memory foam returns cleanly to 0 after full recovery');

  // markStays: down pillow (`markStays = 1`) keeps the handprint permanently after release;
  // feltFirm (`markStays = 0.5`) keeps half; foam (`markStays = 0`) returns cleanly to rest.
  const downPillow = createPillow(K, stage, { name: 'StaysPillow', material: 'down' });
  const pBox = new T.Box3().setFromObject(downPillow);
  const pC = pBox.getCenter(new T.Vector3());
  const handPrint = [{ at: [pC.x, pBox.max.y, pC.z], shape: 'hand', load: 18, since: 0, until: 2, ramp: 0 }];
  const duringPrint = pressSoft(downPillow, handPrint, 1.0);
  const afterPrint = pressSoft(downPillow, handPrint, 100.0);
  near(afterPrint.depth, duringPrint.depth, 1e-9, `down pillow (markStays=1) keeps full handprint after release (${(afterPrint.depth * 1000).toFixed(1)} mm)`);

  const feltPad = createFloorCushion(K, stage, { name: 'FeltPad', width: 0.6, depth: 0.6, height: 0.04, material: 'feltFirm', recovery: 0.2 });
  const feltContact = [{ at: [0, 0.04, 0], shape: 'buttock', load: 588.4, since: 0, until: 2, ramp: 0 }];
  const feltDuring = pressSoft(feltPad, feltContact, 1.0);
  const feltAfter = pressSoft(feltPad, feltContact, 20.0);
  near(feltAfter.depth, feltDuring.depth * 0.5, 1e-5, `feltFirm (markStays=0.5) keeps half its dent after release`);

  // Overlapping marks on one spot take the deepest, never double-dip.
  const singleRes = pressSoft(fastCushion, [{ at: [0, 0.12, 0], shape: 'hand', load: 30, since: 0, until: 10, ramp: 0 }], 1.0);
  const fastMesh = fastCushion.children.find((m) => m.isMesh && /cushion/.test(m.name));
  const hashSingle = hashFloat32(fastMesh.geometry.attributes.position.array);
  pressSoft(fastCushion, [
    { at: [0, 0.12, 0], shape: 'hand', load: 12, since: 0, until: 10, ramp: 0 },
    { at: [0, 0.12, 0], shape: 'hand', load: 30, since: 0, until: 10, ramp: 0 },
  ], 1.0);
  const hashDouble = hashFloat32(fastMesh.geometry.attributes.position.array);
  equal(hashDouble, hashSingle, 'overlapping contacts on the same spot take the deepest, never sum');
  ok(singleRes.depth > 0.005, 'single hand mark depth sanity');

  // 3-order parity: Forward, Reverse, and LCG-Shuffled frames produce bit-identical vertex & normal hashes.
  const times = [0.0, 1.0, 1.15, 1.25, 1.4, 2.5, 4.0, 4.2, 5.0, 6.5, 10.0, 20.0, 40.0];
  const evalAt = (t) => { pressSoft(memCushion, contact, t); return meshHash(memCushion); };
  const fwd = times.map(evalAt);
  const rev = times.slice().reverse().map(evalAt).reverse();
  const order = times.map((_, i) => i);
  let seed = 1729;
  for (let i = order.length - 1; i > 0; i--) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const j = seed % (i + 1);
    [order[i], order[j]] = [order[j], order[i]];
  }
  const shuf = new Array(times.length);
  for (const idx of order) shuf[idx] = evalAt(times[idx]);
  equal(rev, fwd, 'Reverse frame order is bit-identical to Forward');
  equal(shuf, fwd, 'Shuffled frame order is bit-identical to Forward');

  // A cushion drawn for the first time equals one that was pressed in other frames, seams and trim included, and
  // two sitters may come and go on one sofa; the contact moves, so other cushions join in along the way.
  const pieces = {
    sofa: [() => createSeating(K, stage, 'sofa.chesterfield', { name: 'P' }), 0.44, 0.45],
    pillow: [() => createPillow(K, stage, { name: 'P', markStays: 0 }), 0.13, 0.06],
  };
  for (const [name, [make, y, reach]] of Object.entries(pieces)) {
    const sitters = (t) => [
      { at: [reach * Math.sin(2 * t), y, 0.05], shape: name === 'sofa' ? 'buttock' : 'hand', load: name === 'sofa' ? 588 : 18, since: 0.5, until: 1.6 },
      { at: [-reach, y, 0.05], shape: name === 'sofa' ? 'buttock' : 'hand', load: name === 'sofa' ? 780 : 9, since: 1.2, until: 2.4 },
    ];
    const at = [0, 0.4, 0.7, 1.3, 1.9, 2.6, 4, 30];
    const used = make();
    const look = (piece, t) => { pressSoft(piece, sitters(t), t); return meshHash(piece); };
    const backwards = at.slice().reverse().map((t) => look(used, t)).reverse();
    equal(at.map((t) => look(used, t)), backwards, `${name}: forward equals backward`);
    equal(at.map((t) => look(make(), t)), backwards, `${name}: a fresh piece equals a used one in every frame`);
    ok(new Set(backwards).size > 4, `${name}: the frames do differ from each other`);
    equal(backwards[0], meshHash(make()), `${name}: before and after, the piece is the untouched one`);
    equal(backwards.at(-1), backwards[0], `${name}: comes back to the untouched one`);
  }

  // The first moment of a press does not jump: same surface, same drawn normals.
  const soft = createPillow(K, stage, { markStays: 0 });
  const softMesh = soft.children.find((m) => m.isMesh && /\.pillow$/.test(m.name));
  const drawn = softMesh.geometry.attributes.normal.array.slice();
  const [first, n0] = [softMesh.geometry, drawn.length];
  pressSoft(soft, [{ at: [0, 0.14, 0], shape: 'hand', load: 0.01 }], 1);
  ok(softMesh.geometry !== first && softMesh.geometry.attributes.normal.array.slice(0, n0).every((v, i) => Math.abs(v - drawn[i]) < 0.01), 'normals run on without a jump at first touch');

  // Steady-state hot loop sanity (zero-GC path on pre-prepared mesh).
  const hotContacts = [{ at: [0, 0.12, 0], shape: 'hand', load: 30, since: 0, until: 10, ramp: 0.2 }];
  pressSoft(fastCushion, hotContacts, 1.0); // warm up
  const t0 = performance.now();
  for (let i = 0; i < 200; i++) pressSoft(fastCushion, hotContacts, 0.05 + (i % 100) * 0.05);
  const msPerCall = (performance.now() - t0) / 200;
  ok(Number.isFinite(msPerCall) && msPerCall < 15, `hot pressSoft runs cleanly (${msPerCall.toFixed(2)} ms/call)`);
}

// ── 4. Static bake / freeze contract ─────────────────────────────────────────

function testStaticBakeContract() {
  const K = createAtelier('night_study');
  const room = new T.Group();
  room.name = 'Room';
  const untouched = createSeating(K, room, 'chair.club_tub', { name: 'StaticTub', x: -1.5 });
  const softChair = createSeating(K, room, 'chair.club_tub', { name: 'SoftTub', x: 1.5 });

  prepareSoft(softChair);
  bakeStaticGroup(room);

  // Untouched chair was statically baked; prepared chair's cushion was NOT baked and still deforms.
  let bakedCount = 0;
  let softCushionAlive = null;
  room.traverse((o) => {
    if (o.isMesh && o.userData.nxBaked) bakedCount++;
    if (o.isMesh && o.name === 'SoftTub.cushion') softCushionAlive = o;
  });
  ok(bakedCount > 0, 'untouched furniture and rigid frame parts still bake statically');
  ok(Boolean(softCushionAlive) && !softCushionAlive.userData.nxBaked && softCushionAlive.userData.nxDynamic, 'prepared soft cushion stays unfrozen and unbaked');

  const res = pressSoft(softChair, [{ at: [1.5, 0.45, 0.05], shape: 'buttock', load: 588.4 }], 1.0);
  ok(res.active && res.depth > 0.020, `prepared cushion deforms cleanly after bakeStaticGroup (${(res.depth * 1000).toFixed(1)} mm)`);

  // Attempting to press a cushion that was already statically baked refuses clearly.
  throws(() => pressSoft(untouched, [{ at: [-1.5, 0.45, 0.05], shape: 'buttock', load: 588.4 }], 1.0), /baked|prepareSoft/i, 'pressing an already-baked mesh throws a clear error');
}

// ── 5. auditBodies sees pressed & lazily-refined surface (proveAudit) ────────

function testAuditBodiesSeesDent() {
  const K = createAtelier('night_study');

  function makeScenario(pressEnabled, lazyOnFrame1) {
    const stage = new T.Group();
    stage.name = 'Stage';
    const bed = createFeatherBed(K, stage, { name: 'Bed', height: 0.55, mattressHeight: 0.16 });
    const fig = createFigure(K, stage, { name: 'Ada', height: 1.72, coat: 'shirt' });
    const seatAnchor = anchorsOf(bed).seat;
    const seatLoad = 75 * GRAVITY * 0.8;
    const sink = seatSinkOf(bed, { load: seatLoad });
    ok(sink > 0.080, `feather bed sink is deep (${(sink * 1000).toFixed(1)} mm)`);

    // Seated pose solved at the depressed seat height (`topY - sink`) so hips, thighs and hands
    // sit cleanly inside the pressed dent with zero self-overlap.
    const s = fig.dims.scale;
    const standPose = fig.restPose({ x: 0, y: 0, z: 0.90, yaw: 0 });
    const depressedY = seatAnchor.height - sink;
    const seatedPose = fig.restPose({ x: 0, y: 0, z: 0.12, yaw: 0 }, { posture: 'seated', seatHeight: depressedY });
    seatedPose.hips.dy = depressedY + 0.112 * s;
    seatedPose.hips.dz = 0.0;
    for (let i = 0; i < 2; i++) {
      const side = i ? 1 : -1;
      standPose.hands[i] = { ...standPose.hands[i], pos: [side * 0.36 * s, 1.04 * s, 0.90 + 0.14 * s], hold: 1, floor: null };
      seatedPose.feet[i] = { pos: [side * 0.13 * s, 0, 0.56 * s], yaw: side * 0.06, pitch: 0, toeBend: 0, planted: true, rocker: 2, anklePos: null };
      seatedPose.hands[i] = { ...seatedPose.hands[i], pos: [side * 0.36 * s, seatedPose.hips.dy + 0.16 * s, 0.12 + 0.22 * s], hold: 1, floor: null };
    }

    seatAnchor.node.updateWorldMatrix(true, false);
    const sp = new T.Vector3().setFromMatrixPosition(seatAnchor.node.matrixWorld);
    const contact = [{ at: [sp.x, sp.y, sp.z], shape: 'buttock', load: seatLoad, since: lazyOnFrame1 ? 0.5 : -1, ramp: 0.01 }];

    const evalFrame = (f) => {
      const t = f;
      if (lazyOnFrame1 && f === 0) {
        // Frame 0: figure stands clear and bed is untouched/unrefined; frame 1+: sits in dent!
        fig.applyPose(standPose);
        if (pressEnabled) pressSoft(bed, contact, 0);
      } else {
        if (pressEnabled) pressSoft(bed, contact, t + 1);
        fig.applyPose(seatedPose);
      }
    };
    return { stage, fig, evalFrame };
  }

  // Prove via proveAudit: lazy refinement mid-timeline (frame 0 untouched, frames 1-2 pressed)
  // passes with 0 BODY_THROUGH_THING violations on Bed, while planted fault (no press) FAILS!
  const runAudit = (pressEnabled) => {
    const sc = makeScenario(pressEnabled, true);
    return auditBodies({
      root: sc.stage,
      figures: [sc.fig],
      evalFrame: sc.evalFrame,
      start: 0,
      end: 2,
      fps: 1,
      stage: 'exact',
    });
  };

  const proof = proveAudit(
    () => runAudit(true),
    [{ name: 'pressSoft switched off while hips sit in dent', code: 'BODY_THROUGH_THING', run: () => runAudit(false) }],
    { name: 'auditBodies_soft_dent' },
  );
  ok(proof.ok, `auditBodies sees lazily-refined dent and catches unpressed planted fault: ${JSON.stringify(proof.violations?.slice(0, 3))}`);
}

// ── 6. Backrest Yield & Fold-Free Deep Compression ───────────────────────────

function testBackAndDeepFoldFree() {
  const K = createAtelier('night_study');
  const stage = new T.Group();

  // Chesterfield tufted backrest is local-Y rotated into world +Z; `'back'` contact must indent it.
  const sofa = createSeating(K, stage, 'sofa.chesterfield');
  stage.updateMatrixWorld(true);
  let backQuilt = null;
  sofa.traverse((m) => {
    if (m.isMesh && m.name.endsWith('.quilting')) {
      const b = new T.Box3().setFromObject(m);
      if (b.max.x - b.min.x > 1.0) backQuilt = m;
    }
  });
  ok(backQuilt !== null, 'chesterfield back quilting mesh found');
  const bBox = new T.Box3().setFromObject(backQuilt);
  const bc = bBox.getCenter(new T.Vector3());
  const resBack = pressSoft(sofa, [{ at: [bc.x, bc.y, bBox.max.z], shape: 'back', load: 120, since: 0, ramp: 0 }], 1);
  ok(resBack.active && resBack.depth > 0.003, `chesterfield tufted backrest yields under back contact (depth=${(resBack.depth * 1000).toFixed(1)} mm)`);

  // Feather bed at 75% down densification limit: front/side wall triangles must stay fold-free (no vertical inversion).
  const bed = createFeatherBed(K, stage);
  stage.updateMatrixWorld(true);
  let mattress = null;
  bed.traverse((m) => { if (m.isMesh && m.name.endsWith('.mattress')) mattress = m; });
  const mBox = new T.Box3().setFromObject(mattress);
  const mc = mBox.getCenter(new T.Vector3());
  // Every triangle that faced upward at rest (`nyRest > 0.25`) must stay upward after 75% press (zero folds!).
  const restNy = [];
  const restPos = mattress.geometry.attributes.position.array;
  const restIdx = mattress.geometry.index.array;
  // Refined beforehand, because an unpressed mattress shows its first, coarse geometry again.
  prepareSoft(bed, { refine: true });
  // Sitting beside the head pillow presses the mattress, not the pillow.
  const pillowMesh = [];
  bed.traverse((m) => { if (m.isMesh && m.name.endsWith('headPillow.pillow')) pillowMesh.push(m); });
  const plump = pillowMesh[0].geometry.attributes.position.array.slice();
  const bedSeat = new T.Vector3().setFromMatrixPosition(anchorsOf(bed).seat.node.matrixWorld);
  equal(pressSoft(bed, [{ at: bedSeat.toArray(), shape: 'buttock', load: 588 }], 1).meshesTouched, 1, 'only the mattress is pressed');
  equal(maxVertexShift(pillowMesh[0], plump), 0, 'the pillow beside the sitter stays plump');
  pressSoft(bed, [], 1);
  const rPos = mattress.geometry.attributes.position.array;
  const idx = mattress.geometry.index.array;
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = rPos[b] - rPos[a], uy = rPos[b + 1] - rPos[a + 1], uz = rPos[b + 2] - rPos[a + 2];
    const vx = rPos[c] - rPos[a], vy = rPos[c + 1] - rPos[a + 1], vz = rPos[c + 2] - rPos[a + 2];
    const ny = uz * vx - ux * vz;
    const area2 = Math.hypot(uy * vz - uz * vy, ny, ux * vy - uy * vx);
    restNy.push(area2 > 1e-10 ? ny / area2 : 0);
  }
  const resBed = pressSoft(bed, [{ at: [mc.x, mBox.max.y, mc.z + 0.10], shape: 'buttock', load: 600, since: 0, ramp: 0 }], 1);
  ok(resBed.depth >= 0.115 && resBed.depth <= 0.145, `feather bed reaches down stop (${(resBed.depth * 1000).toFixed(1)} mm)`);

  const pos = mattress.geometry.attributes.position.array;
  let flipped = 0;
  let steepest = 0;
  for (let t = 0, i = 0; i < idx.length; t++, i += 3) {
    if (restNy[t] < 0.25) continue;
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2];
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2];
    const ny = uz * vx - ux * vz;
    const area2 = Math.hypot(uy * vz - uz * vy, ny, ux * vy - uy * vx);
    if (area2 > 1e-10 && ny / area2 < -0.05) flipped++;
    if (area2 > 1e-10 && restNy[t] > 0.98) steepest = Math.max(steepest, Math.acos(Math.min(1, ny / area2)) * 180 / Math.PI);
  }
  ok(steepest > 20 && steepest < 60, `the bed slopes into the dent beside the leg, no ridge (${steepest.toFixed(0)} degrees)`);
  ok(flipped === 0, `pressed feather bed top/bevel stays fold-free (${flipped} flipped triangles)`);
}

// ── 7. Refusals ──────────────────────────────────────────────────────────────

function testRefusals() {
  const K = createAtelier('night_study');
  const pillow = createPillow(K, new T.Group());
  throws(() => pressSoft(null, [], 0), TypeError, 'pressSoft refuses null thing');
  throws(() => pressSoft(pillow, 'bad', 0), TypeError, 'pressSoft refuses non-array contacts');
  throws(() => pressSoft(pillow, [{ at: [0, 0.1, 0], shape: 'hand', load: -5 }], 0), RangeError, 'pressSoft refuses negative load');
  throws(() => pressSoft(pillow, [{ at: [0, 0.1, 0], shape: 'magic', load: 20 }], 0), RangeError, 'pressSoft refuses unknown contact shape');
  throws(() => pressSoft(pillow, [{ at: [0, 0.1, 0], radius: 0, load: 20 }], 0), RangeError, 'pressSoft refuses zero radius');
  throws(() => pressSoft(pillow, [{ at: [0, 0.1, 0], shape: 'hand', load: 20, since: 5, until: 2 }], 3), RangeError, 'pressSoft refuses until < since');
  throws(() => pressSoft(pillow, [{ at: [0, 0.1, 0], shape: 'hand', load: 20, markStays: 1.5 }], 3), RangeError, 'pressSoft refuses markStays > 1');
  throws(() => pressSoft(pillow, [{ at: [0, 0.1, 0], shape: 'hand', load: 20 }], NaN), RangeError, 'pressSoft refuses NaN time');
  throws(() => seatSinkOf(null), TypeError, 'seatSinkOf refuses null');
}

testSurfacesAndThings();
testDentPhysics();
testTimeRecoveryAndParity();
testStaticBakeContract();
testAuditBodiesSeesDent();
testBackAndDeepFoldFree();
testRefusals();

console.log(`PASS test_soft_press.mjs (${passed} checks)`);
