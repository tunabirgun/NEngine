#!/usr/bin/env node
/**
 * NEngine Carrying & Everyday Loads Verification Suite
 *
 * Tests `src/library/bags.js` and `src/characters/carrying.js`:
 *   1. All 5 sculpted bag/carryable items: `auditManifolds` (0 defects), `auditTransforms`,
 *      `auditPhysicalPlausibility(requireVariant: true)` (0 violations), `tagAnchors`, `massKg`
 *   2. Biomechanics: mass-proportional contralateral trunk lean (verified on solved 3D head/thorax),
 *      opposite-arm counterbalance, loaded-arm swing damping, Duhamel pendulum inertia (`evalCoupledPendulum`),
 *      backward box lean, forward backpack lean, overhead umbrella crown clearance
 *   3. Level full-cup walking stabilization (`poseCarryLevelCup`): rim tilt <= 3.0 deg across curved turning walk
 *   4. `auditBodies(exact, things: true)` with strict <= 1.0 mm handle overlap across
 *      1.56 m / 1.72 m / 1.88 m builds x shirt / jacket / overcoat x standard / relaxed + `planLiftAndCarry`
 *   5. 3-order bit-exact seek parity (forward, reverse, shuffled) & <= 0.3 ms/frame budget
 *   6. `proveAudit()` planted-fault verification (leg clip, cup tilt > 3 deg, handle overlap > 1 mm)
 *
 * Run: node tests/test_carrying.mjs
 */

import assert from 'node:assert/strict';
import { core, characters as C, library as L, validation as V } from '../src/index.js';
import * as B from '../src/library/bags.js';
import * as Carry from '../src/characters/carrying.js';

const T = core.THREE;
const K = core.createAtelier();
const DEG = Math.PI / 180;

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    const note = fn();
    passed++;
    console.log(`  [PASS] ${name}${note ? `: ${note}` : ''}`);
  } catch (err) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${(err?.message || String(err)).split('\n').slice(0, 6).join('\n         ')}`);
  }
}

function makeFigure(root, { name = 'Walker', height = 1.72, coat = 'jacket', armPosture = 'relaxed' } = {}) {
  return C.createFigure(K, root, {
    name,
    height,
    coat,
    armPosture,
    upperBody: 'articulated',
    hands: 'articulated',
    garments: 'continuous',
  });
}

function stateSnapshot(figure, prop) {
  figure.root.updateMatrixWorld(true);
  prop.updateMatrixWorld(true);
  const out = [
    figure.root.position.x, figure.root.position.y, figure.root.position.z,
    figure.hips.position.x, figure.hips.position.y, figure.hips.position.z,
    figure.hips.quaternion.x, figure.hips.quaternion.y, figure.hips.quaternion.z, figure.hips.quaternion.w,
  ];
  for (let h = 0; h < 2; h++) {
    const st = figure.state.hands[h];
    const q = figure.arms[h].end.quaternion;
    out.push(st.grasp.x, st.grasp.y, st.grasp.z, st.elbow.x, st.elbow.y, st.elbow.z, q.x, q.y, q.z, q.w);
  }
  out.push(
    prop.position.x, prop.position.y, prop.position.z,
    prop.quaternion.x, prop.quaternion.y, prop.quaternion.z, prop.quaternion.w,
  );
  return out;
}

function assertBitExact(a, b, label) {
  assert.equal(a.length, b.length, `${label}: length mismatch`);
  for (let i = 0; i < a.length; i++) {
    assert.ok(Object.is(a[i], b[i]), `${label}[${i}]: ${a[i]} !== ${b[i]}`);
  }
}

// ── 1. Bags Library Geometry, Anchors & Physical Plausibility ───────────────

console.log('\n1. Bags library (src/library/bags.js)');

test('all required catalog exports & aliases exist', () => {
  assert.ok(B.BAG_CATALOG && typeof B.BAG_CATALOG === 'object');
  assert.ok(B.BAG_SOURCES && typeof B.BAG_SOURCES === 'object');
  assert.ok(B.BAG_VARIANTS && Object.keys(B.BAG_VARIANTS).length === 5);
  assert.equal(B.createCarryBox, B.createCardboardBox);
  for (const fn of ['createShoppingBag', 'createSuitcase', 'createBackpack', 'createUmbrella', 'createCardboardBox', 'createCarryBox']) {
    assert.equal(typeof B[fn], 'function', `missing export ${fn}`);
    assert.equal(B.BAG_CATALOG[fn], B[fn], `BAG_CATALOG.${fn} mismatch`);
  }
  return `${Object.keys(B.BAG_VARIANTS).length} validated variants`;
});

test('all 5 carryables pass auditManifolds, auditTransforms & auditPhysicalPlausibility', () => {
  const root = new T.Group();
  const bag = B.createShoppingBag(K, root, { x: -1.4, style: 'kraft' });
  const suitcase = B.createSuitcase(K, root, { x: -0.7 });
  const backpack = B.createBackpack(K, root, { x: 0 });
  const umbrella = B.createUmbrella(K, root, { x: 0.7 });
  const box = B.createCardboardBox(K, root, { x: 1.4 });
  root.updateMatrixWorld(true);

  const man = V.auditManifolds(root);
  assert.ok(man.ok, `manifold defects: ${JSON.stringify({ open: man.open, inverted: man.inverted })}`);
  const tr = V.auditTransforms(root);
  assert.ok(tr.ok, `invalid transforms: ${JSON.stringify(tr.invalid)}`);
  const phys = V.auditPhysicalPlausibility(root, { requireVariant: true });
  assert.ok(phys.ok, `plausibility violations: ${JSON.stringify(phys.violations)}`);

  // Verify exact anchors & massKg on every item.
  const requiredSceneAnchors = ['grip', 'gripL', 'gripR', 'straps', 'rest', 'top'];
  for (const item of [bag, suitcase, backpack, umbrella, box]) {
    assert.ok(typeof item.userData.massKg === 'number' && item.userData.massKg > 0, `${item.name} missing massKg`);
    for (const k of requiredSceneAnchors) {
      assert.ok(k in item.userData.anchors, `${item.name} missing userData.anchors.${k}`);
    }
    const nxAnchors = L.anchorsOf(item);
    assert.ok(nxAnchors?.grips?.length >= 1, `${item.name} missing tagAnchors.grips`);
    assert.ok(nxAnchors?.rest?.length >= 1, `${item.name} missing tagAnchors.rest`);
  }

  // Verify continuous umbrella deployment states & backpack strap fitting keep 0 manifold defects.
  for (const u of [0, 0.35, 0.75, 1.0]) {
    umbrella.userData.api.setOpen(u);
    assert.equal(umbrella.userData.api.getOpen(), u);
    const um = V.auditManifolds(umbrella);
    assert.ok(um.ok, `umbrella open=${u} manifold defect: ${JSON.stringify(um)}`);
    assert.ok(V.auditTransforms(umbrella).ok, `umbrella open=${u} bad transform`);
  }
  backpack.userData.api.fitStraps({ spread: 0.125, forwardZ: 0.24, archTopY: 0.46, lowY: 0.055, lowerSpread: 0.16, sideSpread: 0.16 });
  assert.ok(V.auditManifolds(backpack).ok, 'backpack fitStraps manifold defect');

  // Verify invalid inputs throw RangeError.
  assert.throws(() => B.createShoppingBag(K, root, { width: 0.05 }), RangeError);
  assert.throws(() => B.createSuitcase(K, root, { width: 0.1 }), RangeError);
  assert.throws(() => B.createBackpack(K, root, { height: 0.1 }), RangeError);
  assert.throws(() => B.createUmbrella(K, root, { length: 0.2 }), RangeError);
  assert.throws(() => B.createCardboardBox(K, root, { depth: 0.05 }), RangeError);

  return `${man.checked} closed shells, 0 defects, 0 plausibility violations`;
});

// ── 2. Carrying Biomechanics & Invariants ───────────────────────────────────

console.log('\n2. Carrying biomechanics (src/characters/carrying.js)');

test('contralateral trunk counter-lean scales with massKg & leans away from load in 3D', () => {
  const root = new T.Group();
  const fig = makeFigure(root, { name: 'LeanCheck', height: 1.72, coat: 'jacket' });
  const lightBag = B.createShoppingBag(K, root, { massKg: 1.5 });
  const heavyCase = B.createSuitcase(K, root, { massKg: 11.0 });
  const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

  // Right hand load (hand=0, side=-1 -> -X side) MUST lean thorax/head toward LEFT (+X, negative roll)!
  const pLightR = Carry.applyCarry(fig, base, { prop: lightBag, hand: 0 });
  fig.root.updateMatrixWorld(true);
  const headLightRX = fig.head.getWorldPosition(new T.Vector3()).x;
  const rollLightR = pLightR.carryProp.state.trunkRoll;

  const pHeavyR = Carry.applyCarry(fig, base, { prop: heavyCase, hand: 0 });
  fig.root.updateMatrixWorld(true);
  const headHeavyRX = fig.head.getWorldPosition(new T.Vector3()).x;
  const rollHeavyR = pHeavyR.carryProp.state.trunkRoll;

  assert.ok(rollLightR < 0 && rollHeavyR < rollLightR, `expected negative contralateral roll scaling with mass: light=${rollLightR}, heavy=${rollHeavyR}`);
  assert.ok(headHeavyRX > headLightRX + 0.015, `expected head X to shift left (+X) with heavy right load: light=${headLightRX.toFixed(4)}, heavy=${headHeavyRX.toFixed(4)}`);

  // Left hand load (hand=1, side=+1 -> +X side) MUST lean thorax/head toward RIGHT (-X, positive roll)!
  const pHeavyL = Carry.applyCarry(fig, base, { prop: heavyCase, hand: 1 });
  fig.root.updateMatrixWorld(true);
  const headHeavyLX = fig.head.getWorldPosition(new T.Vector3()).x;
  const rollHeavyL = pHeavyL.carryProp.state.trunkRoll;
  assert.ok(rollHeavyL > 0 && Math.abs(rollHeavyL + rollHeavyR) < 1e-6, 'left/right counter-lean must be mirror symmetric');
  assert.ok(headHeavyLX < -0.015, `expected head X to shift right (-X) with heavy left load: ${headHeavyLX.toFixed(4)}`);

  // Opposite arm must abduct outward proportionally to massKg!
  const oppLightX = pLightR.hands[1].pos[0];
  const oppHeavyX = pHeavyR.hands[1].pos[0];
  assert.ok(oppHeavyX > oppLightX + 0.015, `expected opposite left arm abduction for heavy right load: light=${oppLightX.toFixed(4)}, heavy=${oppHeavyX.toFixed(4)}`);

  return `light ${(Math.abs(rollLightR) / DEG).toFixed(2)} deg -> heavy ${(Math.abs(rollHeavyR) / DEG).toFixed(2)} deg, head shift ${(headHeavyRX * 1000).toFixed(1)} mm`;
});

test('loaded-arm swing damping & Duhamel pendulum inertia without inward leg swing', () => {
  const root = new T.Group();
  const fig = makeFigure(root, { name: 'PendWalk', height: 1.72, coat: 'jacket' });
  const suitcase = B.createSuitcase(K, root, { massKg: 9.0 });
  const wp = C.planWalk(fig, { waypoints: [[0, 0], [0, 2.4]], startFrame: 0, endFrame: 90, fps: 30 });
  const plan = Carry.planCarry(fig, wp, { prop: suitcase, mode: 'one_hand_hang', hand: 0, fps: 30 });

  let unloadedRangeZ = [Infinity, -Infinity];
  let loadedRangeZ = [Infinity, -Infinity];
  let maxPendDeg = 0;
  let worstInwardRoll = 0;
  for (let f = 0; f <= 90; f++) {
    const t = f / 30;
    const bp = wp.pose(f);
    const cp = plan.sample(t);
    const uz = bp.hands[0].pos[2] - bp.root.z;
    const lz = cp.pose.hands[0].pos[2] - cp.pose.root.z;
    unloadedRangeZ[0] = Math.min(unloadedRangeZ[0], uz);
    unloadedRangeZ[1] = Math.max(unloadedRangeZ[1], uz);
    loadedRangeZ[0] = Math.min(loadedRangeZ[0], lz);
    loadedRangeZ[1] = Math.max(loadedRangeZ[1], lz);
    maxPendDeg = Math.max(maxPendDeg, Math.abs(cp.state.pendulumPitch) / DEG);
    // For right hand (side=-1), outward roll is positive (+Z rotation kicks bottom to -X); negative roll would swing inward!
    if (cp.state.pendulumRoll < worstInwardRoll) worstInwardRoll = cp.state.pendulumRoll;
  }
  const unloadedSpan = unloadedRangeZ[1] - unloadedRangeZ[0];
  const loadedSpan = loadedRangeZ[1] - loadedRangeZ[0];
  assert.ok(loadedSpan < unloadedSpan * 0.45, `expected >= 55% swing damping for 9 kg suitcase: unloaded=${unloadedSpan.toFixed(3)}m, loaded=${loadedSpan.toFixed(3)}m`);
  assert.ok(maxPendDeg >= 1.5 && maxPendDeg <= 18.0, `expected lively physical pendulum swing: ${maxPendDeg.toFixed(2)} deg`);
  assert.ok(worstInwardRoll >= -1e-6, `bag must never swing inward into thigh: worstInwardRoll=${worstInwardRoll}`);

  return `arm swing damped ${((1 - loadedSpan / unloadedSpan) * 100).toFixed(0)}%, peak pendulum ${maxPendDeg.toFixed(2)} deg`;
});

test('box leans backward, backpack leans forward, open umbrella clears head crown', () => {
  const root = new T.Group();
  const fig = makeFigure(root, { name: 'PostureCheck', height: 1.72, coat: 'jacket' });
  const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

  const box = B.createCardboardBox(K, root, { massKg: 6.0 });
  const pBox = Carry.applyCarry(fig, base, { prop: box, mode: 'two_hand_front' });
  assert.ok(pBox.carryProp.state.trunkPitch < -0.04, `expected backward lean for front box: ${pBox.carryProp.state.trunkPitch}`);

  const pack = B.createBackpack(K, root, { massKg: 5.0 });
  const pPack = Carry.applyCarry(fig, base, { prop: pack, mode: 'backpack' });
  assert.ok(pPack.carryProp.state.trunkPitch > 0.03, `expected forward lean for backpack: ${pPack.carryProp.state.trunkPitch}`);

  const umb = B.createUmbrella(K, root, { open: 1 });
  Carry.applyCarry(fig, base, { prop: umb, mode: 'overhead_umbrella', hand: 0 });
  fig.root.updateMatrixWorld(true);
  umb.updateMatrixWorld(true);
  assert.equal(umb.userData.api.getOpen(), 1);
  const headCrownY = fig.head.getWorldPosition(new T.Vector3()).y + C.RIG.headR * fig.dims.scale;
  const canopyMesh = umb.children.find((o) => o.name.endsWith('.canopy'));
  const canopyBox = new T.Box3().setFromObject(canopyMesh);
  const clearance = canopyBox.min.y - headCrownY;
  assert.ok(clearance >= Carry.CARRY_LIMITS.minUmbrellaHeadGap, `umbrella rim too close to crown: ${(clearance * 1000).toFixed(1)} mm`);

  return `box pitch ${(pBox.carryProp.state.trunkPitch / DEG).toFixed(1)} deg, pack +${(pPack.carryProp.state.trunkPitch / DEG).toFixed(1)} deg, umbrella +${(clearance * 1000).toFixed(0)} mm over crown`;
});

test('poseCarryLevelCup keeps filled cup strictly <= 3.0 deg across curved turning walk', () => {
  const root = new T.Group();
  const fig = makeFigure(root, { name: 'CoffeeWalker', height: 1.72, coat: 'jacket' });
  const cup = L.createCoffeeCupAndSaucer(K, root, { x: 4.0, y: 0.75 }).userData.anchors.cup;
  const wp = C.planWalk(fig, {
    waypoints: [[0, 0], [0.5, 1.0], [1.3, 1.9]],
    startYaw: 0,
    endYaw: 0.85,
    startFrame: 0,
    endFrame: 90,
    fps: 30,
  });

  let maxTiltDeg = 0;
  const upVec = new T.Vector3();
  const qCup = new T.Quaternion();
  for (let f = 0; f <= 90; f++) {
    const t = f / 30;
    const pose = Carry.poseCarryLevelCup(fig, wp.pose(f), { prop: cup, hand: 0, t, walkPlan: { ...wp, fps: 30 } });
    qCup.set(...pose.carryProp.quat);
    upVec.set(0, 1, 0).applyQuaternion(qCup);
    const worldTiltDeg = Math.acos(Math.max(-1, Math.min(1, upVec.y))) / DEG;
    if (worldTiltDeg > maxTiltDeg) maxTiltDeg = worldTiltDeg;
  }
  assert.ok(maxTiltDeg <= Carry.CARRY_LIMITS.maxCupTiltDeg, `cup tilt ${maxTiltDeg.toFixed(2)} deg exceeded 3.0 deg limit`);
  return `peak world-up tilt ${maxTiltDeg.toFixed(2)} deg across 90 curved-walk frames (<= 3.0 deg)`;
});

// ── 3. Exact auditBodies (things: true) + <= 1.0 mm Handle Overlap Matrix ──

console.log('\n3. Exact auditBodies(things: true) & <= 1.0 mm handle overlap matrix');

function assertCleanCarry(label, factory, mode, { height, coat, armPosture, hand = 0 }) {
  const root = new T.Group();
  const fig = makeFigure(root, { name: `Fig_${height}_${coat}_${armPosture}`, height, coat, armPosture });
  const prop = factory(K, root);
  const wp = C.planWalk(fig, { waypoints: [[0, 0], [0, 1.6]], startFrame: 0, endFrame: 30, fps: 20 });
  const plan = Carry.planCarry(fig, wp, { prop, mode, hand, fps: 20 });
  const bg = V.auditBodies({
    root,
    figures: [fig],
    evalFrame: (f) => { plan.apply(f / 20); },
    start: 0,
    end: 30,
    fps: 20,
    stage: 'exact',
    things: true,
    limits: { handHeld: Carry.CARRY_LIMITS.maxHandleOverlap },
  });
  assert.ok(bg.ok, `${label}: ${bg.violations.map((v) => `${v.code} ${v.partA} vs ${v.partB} (${(v.measured * 1000).toFixed(2)}mm > ${(v.required * 1000).toFixed(2)}mm)`).slice(0, 3).join('; ')}`);
}

test('full stature (1.56 / 1.72 / 1.88 m) x coat (shirt / jacket / overcoat) x posture (standard / relaxed) matrix', () => {
  const matrix = [
    ['suitcase 1.56 overcoat standard R', B.createSuitcase, 'one_hand_hang', { height: 1.56, coat: 'overcoat', armPosture: 'standard', hand: 0 }],
    ['suitcase 1.72 jacket relaxed R', B.createSuitcase, 'one_hand_hang', { height: 1.72, coat: 'jacket', armPosture: 'relaxed', hand: 0 }],
    ['suitcase 1.88 shirt relaxed L', B.createSuitcase, 'one_hand_hang', { height: 1.88, coat: 'shirt', armPosture: 'relaxed', hand: 1 }],
    ['shopping bag 1.56 shirt relaxed R', B.createShoppingBag, 'one_hand_hang', { height: 1.56, coat: 'shirt', armPosture: 'relaxed', hand: 0 }],
    ['shopping bag 1.72 overcoat standard L', B.createShoppingBag, 'one_hand_hang', { height: 1.72, coat: 'overcoat', armPosture: 'standard', hand: 1 }],
    ['closed umbrella 1.88 jacket standard R', B.createUmbrella, 'one_hand_hang', { height: 1.88, coat: 'jacket', armPosture: 'standard', hand: 0 }],
    ['open umbrella 1.56 jacket relaxed R', (k, r) => B.createUmbrella(k, r, { open: 1 }), 'overhead_umbrella', { height: 1.56, coat: 'jacket', armPosture: 'relaxed', hand: 0 }],
    ['open umbrella 1.88 overcoat standard L', (k, r) => B.createUmbrella(k, r, { open: 1 }), 'overhead_umbrella', { height: 1.88, coat: 'overcoat', armPosture: 'standard', hand: 1 }],
    ['box 2-hand 1.56 shirt standard', B.createCardboardBox, 'two_hand_front', { height: 1.56, coat: 'shirt', armPosture: 'standard' }],
    ['box 2-hand 1.72 overcoat relaxed', B.createCardboardBox, 'two_hand_front', { height: 1.72, coat: 'overcoat', armPosture: 'relaxed' }],
    ['box 2-hand 1.88 jacket relaxed', B.createCardboardBox, 'two_hand_front', { height: 1.88, coat: 'jacket', armPosture: 'relaxed' }],
    ['backpack 1.56 shirt standard', B.createBackpack, 'backpack', { height: 1.56, coat: 'shirt', armPosture: 'standard' }],
    ['backpack 1.72 overcoat relaxed', B.createBackpack, 'backpack', { height: 1.72, coat: 'overcoat', armPosture: 'relaxed' }],
    ['backpack 1.88 jacket standard', B.createBackpack, 'backpack', { height: 1.88, coat: 'jacket', armPosture: 'standard' }],
    ['level cup 1.56 shirt standard R', (k, r) => L.createCoffeeCupAndSaucer(k, r, { x: 3.0, y: 0.75 }).userData.anchors.cup, 'level_cup', { height: 1.56, coat: 'shirt', armPosture: 'standard', hand: 0 }],
    ['level cup 1.72 jacket relaxed R', (k, r) => L.createCoffeeCupAndSaucer(k, r, { x: 3.0, y: 0.75 }).userData.anchors.cup, 'level_cup', { height: 1.72, coat: 'jacket', armPosture: 'relaxed', hand: 0 }],
    ['level cup 1.88 overcoat relaxed L', (k, r) => L.createCoffeeCupAndSaucer(k, r, { x: 3.0, y: 0.75 }).userData.anchors.cup, 'level_cup', { height: 1.88, coat: 'overcoat', armPosture: 'relaxed', hand: 1 }],
  ];
  for (const [label, factory, mode, cfg] of matrix) {
    assertCleanCarry(label, factory, mode, cfg);
  }
  return `${matrix.length} walk combinations passed with 0 violations (<= 1.0 mm handle overlap)`;
});

test('planLiftAndCarry full 5-phase lift -> walk -> set-down -> retract passes exact auditBodies', () => {
  const root = new T.Group();
  const fig = makeFigure(root, { name: 'Lifter', height: 1.72, coat: 'jacket', armPosture: 'relaxed' });
  const suitcase = B.createSuitcase(K, root);
  const wp = C.planWalk(fig, { waypoints: [[0, 0], [0, 1.4]], startFrame: 0, endFrame: 36, fps: 20 });
  const lac = Carry.planLiftAndCarry(fig, wp, { prop: suitcase, mode: 'one_hand_hang', hand: 0, fps: 20 });

  // Verify every phase executes in order.
  const seenPhases = new Set();
  const endF = Math.ceil(lac.duration * 20);
  const bg = V.auditBodies({
    root,
    figures: [fig],
    evalFrame: (f) => {
      const t = Math.min(lac.duration, f / 20);
      lac.apply(t);
      seenPhases.add(lac.state(t).phase);
    },
    start: 0,
    end: endF,
    fps: 20,
    stage: 'exact',
    things: true,
    limits: { handHeld: Carry.CARRY_LIMITS.maxHandleOverlap },
  });
  assert.ok(bg.ok, `planLiftAndCarry violations: ${JSON.stringify(bg.violations.slice(0, 3))}`);
  for (const p of ['approach', 'lift', 'carry', 'set_down', 'stabilize', 'retract']) {
    assert.ok(seenPhases.has(p), `missing phase "${p}"`);
  }
  return `${endF + 1} frames across all 6 sub-phases, 0 violations`;
});

// ── 4. 3-Order Bit-Exact Seek Parity & <= 0.3 ms/frame Performance Budget ──

console.log('\n4. Seek parity & frame cost budget');

test('3-order bit-exact seek parity (forward, reverse, shuffled) across planCarry & planLiftAndCarry', () => {
  const root = new T.Group();
  const fig = makeFigure(root, { name: 'ParityFig', height: 1.72, coat: 'overcoat', armPosture: 'relaxed' });
  const suitcase = B.createSuitcase(K, root);
  const wp = C.planWalk(fig, { waypoints: [[0, 0], [0.4, 1.5]], startFrame: 0, endFrame: 60, fps: 30 });
  const carryPlan = Carry.planCarry(fig, wp, { prop: suitcase, mode: 'one_hand_hang', fps: 30 });
  const liftPlan = Carry.planLiftAndCarry(fig, wp, { prop: suitcase, mode: 'one_hand_hang', fps: 30 });

  const checkParity = (plan, count) => {
    const times = Array.from({ length: count }, (_, i) => (i / (count - 1)) * plan.duration);
    const fwd = times.map((t) => { plan.apply(t); return stateSnapshot(fig, suitcase); });
    const rev = new Array(count);
    for (let i = count - 1; i >= 0; i--) { plan.apply(times[i]); rev[i] = stateSnapshot(fig, suitcase); }
    // Deterministic Fisher-Yates shuffle
    const order = Array.from({ length: count }, (_, i) => i);
    for (let i = count - 1; i > 0; i--) {
      const j = Math.floor(core.hash01(core.hashSeed('carry_shuffle', i), 1) * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    const shuf = new Array(count);
    for (const idx of order) { plan.apply(times[idx]); shuf[idx] = stateSnapshot(fig, suitcase); }

    for (let i = 0; i < count; i++) {
      assertBitExact(rev[i], fwd[i], `reverse mismatch at index ${i}`);
      assertBitExact(shuf[i], fwd[i], `shuffled mismatch at index ${i}`);
    }
  };
  checkParity(carryPlan, 25);
  checkParity(liftPlan, 30);
  return '55 timestamps bit-identical across forward, reverse & shuffled orders';
});

test('per-frame evaluation cost <= 0.3 ms/frame across all 5 carry modes', () => {
  const root = new T.Group();
  const fig = makeFigure(root, { name: 'BenchFig', height: 1.72, coat: 'jacket', armPosture: 'relaxed' });
  const wp = C.planWalk(fig, { waypoints: [[0, 0], [0, 2.0]], startFrame: 0, endFrame: 60, fps: 30 });
  const cases = [
    ['one_hand_hang', B.createSuitcase(K, root)],
    ['two_hand_front', B.createCardboardBox(K, root)],
    ['backpack', B.createBackpack(K, root)],
    ['overhead_umbrella', B.createUmbrella(K, root, { open: 1 })],
    ['level_cup', L.createCoffeeCupAndSaucer(K, root, { x: 3.0, y: 0.75 }).userData.anchors.cup],
  ];
  const timings = [];
  for (const [mode, prop] of cases) {
    const plan = Carry.planCarry(fig, wp, { prop, mode, fps: 30 });
    // Warm up JIT.
    for (let i = 0; i < 30; i++) plan.sample((i % 60) / 30);
    const N = 400;
    const t0 = performance.now();
    for (let i = 0; i < N; i++) plan.sample((i % 60) / 30);
    const ms = (performance.now() - t0) / N;
    assert.ok(ms <= Carry.CARRY_LIMITS.maxFrameMs, `${mode} cost ${ms.toFixed(4)} ms/frame exceeded ${Carry.CARRY_LIMITS.maxFrameMs} ms`);
    timings.push(`${mode}=${ms.toFixed(3)}ms`);
  }
  return timings.join(', ');
});

// ── 5. proveAudit() Planted-Fault Verification ──────────────────────────────

console.log('\n5. proveAudit() planted-fault verification');

test('proveAudit catches planted leg clip, handle overlap (> 1 mm), and cup tilt (> 3 deg)', () => {
  const root = new T.Group();
  const fig = makeFigure(root, { name: 'ProofFig', height: 1.72, coat: 'jacket', armPosture: 'relaxed' });
  const suitcase = B.createSuitcase(K, root);
  const cup = L.createCoffeeCupAndSaucer(K, root, { x: 4.0, y: 0.75 }).userData.anchors.cup;
  const wp = C.planWalk(fig, { waypoints: [[0, 0], [0, 1.2]], startFrame: 0, endFrame: 12, fps: 20 });
  const bagPlan = Carry.planCarry(fig, wp, { prop: suitcase, mode: 'one_hand_hang', hand: 0, fps: 20 });
  const cupPlan = Carry.planCarry(fig, wp, { prop: cup, mode: 'level_cup', hand: 1, fps: 20 });

  let bagShiftX = 0;
  let bagShiftY = 0;
  let extraCupTiltRad = 0;

  function runCarryAudit() {
    const bodyRep = V.auditBodies({
      root,
      figures: [fig],
      evalFrame: (f) => {
        const t = f / 20;
        bagPlan.apply(t);
        if (bagShiftX !== 0 || bagShiftY !== 0) {
          suitcase.position.x += bagShiftX;
          suitcase.position.y += bagShiftY;
          suitcase.updateMatrixWorld(true);
        }
      },
      start: 0,
      end: 12,
      fps: 20,
      stage: 'exact',
      things: true,
      limits: { handHeld: Carry.CARRY_LIMITS.maxHandleOverlap },
    });

    const violations = [...bodyRep.violations];
    const qCup = new T.Quaternion();
    const qFault = new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), extraCupTiltRad);
    const upVec = new T.Vector3();
    for (let f = 0; f <= 12; f++) {
      const s = cupPlan.sample(f / 20);
      qCup.set(...s.propQuat).multiply(qFault);
      upVec.set(0, 1, 0).applyQuaternion(qCup);
      const tiltDeg = Math.acos(Math.max(-1, Math.min(1, upVec.y))) / DEG;
      if (tiltDeg > Carry.CARRY_LIMITS.maxCupTiltDeg) {
        violations.push({
          code: 'CUP_TILT_EXCEEDED',
          measured: tiltDeg,
          required: Carry.CARRY_LIMITS.maxCupTiltDeg,
          message: `cup tilted ${tiltDeg.toFixed(2)} deg (> 3.0 deg)`,
        });
        break;
      }
    }
    return V.withChecked(
      { ok: violations.length === 0, violations },
      { bodyFrames: 13, cupFrames: 13 },
      { name: 'carryingAudit' },
    );
  }

  const proven = V.proveAudit(
    runCarryAudit,
    [
      {
        name: 'suitcase_clipped_into_thigh',
        code: 'BODY_THROUGH_THING',
        plant() { bagShiftX = 0.22; return () => { bagShiftX = 0; }; },
      },
      {
        name: 'handle_overlap_exceeds_1mm',
        code: 'BODY_THROUGH_THING',
        plant() { bagShiftY = -0.012; return () => { bagShiftY = 0; }; },
      },
      {
        name: 'cup_tilt_exceeds_3deg',
        code: 'CUP_TILT_EXCEEDED',
        plant() { extraCupTiltRad = 6 * DEG; return () => { extraCupTiltRad = 0; }; },
      },
    ],
    { name: 'carryingAudit' },
  );

  assert.ok(proven.ok, `proveAudit failed: ${JSON.stringify(proven.violations)}`);
  assert.equal(proven.planted.length, 3);
  assert.ok(proven.planted.every((p) => p.found), `missed planted fault: ${JSON.stringify(proven.planted)}`);
  return `3/3 planted faults caught (${proven.planted.map((p) => p.name).join(', ')})`;
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
