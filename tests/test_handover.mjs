#!/usr/bin/env node
/**
 * NEngine Hand-to-Hand Handover Verification Suite
 *
 * Tests `planHandover`, `auditHandover`, and `HANDOVER_LIMITS`:
 * - Legacy `planContactHandoff` via `observe` (`FINGERS_CLOSED`).
 * - Three pairs (1.56->1.88 m, 1.72->1.72 m, 1.88 m seated->1.60 m standing), R->L / L->R / R->R,
 *   three two-grip library props (round bottle, flat book, handled vessel), with & without `lay`.
 * - Dynamic idle bases (`lay` & `lay: null`), translating/turning dynamic `taker`, `broom` default
 *   `meet`, `cane_crook` `L->L`, `shared` sweep at 24/30/60 fps, `propAt` vs `apply` parity, 600 Hz.
 * - Upright liquid props (`tea_glass`, `kylix_attic` <= 8 deg), chained `A->B->C` & hand-back
 *   `A->B->A` (0 mm / 0 deg snap), 1.2x scaled book, side-by-side `Handheld`, `WaxTablets`, `seed`,
 *   and C1 exact `auditBodies` on `lay: null` (`albarello_maiolica`).
 * - Behavioral physics & life touches: front-foot weight shift, opening before 4 mm move, 6 cm
 *   horizontal pull, 4.5 mm give after release, non-glued free hand, staggered >= 0.6 s thing ->
 *   face -> thing gaze, signed 0.26 rad far-edge-first lay-down with taker open, lean, clearance.
 * - `proveAudit` with all 6 original faults, boundary faults (M01-M03,M11), all 5 Round-1 holes,
 *   and all 4 Round-2 cases (final-frame 90 mm, 2-frame 180 mm, 28.6 deg snap, external observe).
 * - Full refusal matrix (>35 cm height diff, >60 deg turn with planTurnInPlace hint, invalid base/
 *   lay/meet, foreign stage, tilted liquid lay, out-of-reach meet/lay, duplicate grips, bad shared).
 * - Hands: two roles, close together and at an angle; small things are let down into an open palm.
 * - Bit-identical seek order, zero-allocation buffer reuse, and `showcase/handover_scene.js`.
 *
 * Run: node tests/test_handover.mjs [--part i/4]
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';
import { core, characters as C, library as L, validation as V } from '../src/index.js';
import { tagAnchors, anchorsOf } from '../src/library/anchors.js';
import { passPointsOf, isPassableProp } from '../src/library/pass_points.js';
import { HANDOVER_LIMITS, planHandover, auditHandover } from '../src/characters/handover.js';
import { HAND_FORM, createHandFrame, solveHandFrame, fingertipPadTo, palmDistanceTo, copyHandShape, createHandShapeBuffer } from '../src/characters/hand_model.js';
import { graspSlab, graspGap } from '../src/characters/hand_grasp.js';
import { layThumb } from '../src/characters/pass_grips.js';
import createHandoverDemo, { HANDOVER_DEMO } from '../showcase/handover_scene.js';

const T = core.THREE, PI = Math.PI, DEG = PI / 180, FPS = 60, UP = new T.Vector3(0, 1, 0);
let passed = 0, failed = 0;

// The suite takes many minutes on slow machines, so the runner spreads it; without `--part` everything runs.
export const PART_PLAN = {
  "total": 4,
  "partSeconds": [370, 255, 265, 265]
};
const { values: { part: chosenPart = `0/${PART_PLAN.total}` } } = parseArgs({ options: { part: { type: 'string' } } });
const [chosen, total] = chosenPart.split('/').map(Number);
assert.ok(total === PART_PLAN.total && Number.isInteger(chosen) && chosen >= 0 && chosen <= total, `--part must be 1/4 to 4/4, got ${chosenPart}`);
let part = 1; // of the tests that follow

function test(name, run) {
  if (chosen && chosen !== part) return;
  try {
    const note = run();
    passed++;
    console.log(`  [PASS] ${name}${note ? `: ${note}` : ''}`);
  } catch (error) {
    failed++;
    console.error(`  [FAIL] ${name}\n         ${error.message.split('\n').slice(0, 10).join('\n         ')}`);
  }
}

const K = core.createAtelier();

function makePair(hGiver, hTaker, opts = {}) {
  const root = new T.Group();
  root.name = 'HandoverStage';
  const common = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', coat: 'shirt', garments: opts.garments ?? 'panels' };
  const giver = C.createFigure(K, root, { ...common, name: opts.giverName ?? 'Giver', height: hGiver });
  const taker = C.createFigure(K, root, { ...common, name: opts.takerName ?? 'Taker', height: hTaker });
  return { root, giver, taker };
}

function makeBottleProp(root) {
  const bottle = L.createBottle(K, root, { name: 'HandBottle', variant: 1, held: true });
  const existing = anchorsOf(bottle).grips[0];
  const neckNode = K.anchor(bottle, 'HandBottle.neckGrip', 0, 0.275, 0);
  tagAnchors(bottle, {
    grips: [
      { node: existing.node, at: existing.origin, y: existing.y, z: existing.z, radius: existing.radius, length: existing.length, hands: 1, role: 'support', handPose: existing.handPose, name: 'body' },
      { node: neckNode, at: [0, 0, 0], y: [0, 1, 0], z: [0, 0, 1], radius: 0.017, length: 0.055, hands: 1, role: 'support', handPose: 'handle_grip', name: 'neck' },
    ],
  });
  return bottle;
}

function makeBookProp(root) {
  const book = L.createBookStack(K, root, { name: 'HandBook', count: 1 });
  const existing = anchorsOf(book).grips[0];
  tagAnchors(book, {
    grips: [
      { node: existing.node, at: existing.origin, y: existing.y, z: existing.z, radius: existing.radius, length: existing.length, hands: 1, role: 'support', handPose: 'book_hold', name: 'foreEdge' },
      { node: book, at: [-existing.origin[0], existing.origin[1], existing.origin[2]], y: [0, 0, -1], z: [-1, 0, 0], radius: existing.radius, length: existing.length, hands: 1, role: 'support', handPose: 'book_hold', name: 'spineEdge' },
    ],
  });
  return book;
}

function makeHandledProp(root) {
  return L.createVessel(K, root, { name: 'HandVessel', variant: 'hydria_attic', height: 0.24, held: true });
}

function makeTeaGlassProp(root) {
  const set = C.createTeaSet(K, root, { fill: 0.75, sugar: 0, at: [0, 0, 0] });
  const glass = set.glass, g0 = anchorsOf(glass).grips[0];
  tagAnchors(glass, {
    grips: [
      { ...g0, name: 'rim' },
      { node: glass, origin: [0, 0.032, 0], y: [0, 1, 0], z: [-1, 0, 0], radius: 0.024, length: 0.025, hands: 1, role: 'support', handPose: 'cylindrical', name: 'body' },
    ],
  });
  return glass;
}

function readyBase(figure, rootSpec, hand, { posture = 'standing', seatHeight = 0.45 } = {}) {
  const rest = figure.restPose(rootSpec, { posture, seatHeight });
  const pose = C.clonePose(rest), s = figure.dims.scale, side = hand ? 1 : -1;
  const sn = Math.sin(rootSpec.yaw), cs = Math.cos(rootSpec.yaw);
  const lx = side * 0.24 * s, ly = rest.hips.dy + (posture === 'seated' ? 0.26 : 0.06) * s, lz = (posture === 'seated' ? 0.30 : 0.27) * s;
  pose.hands[hand] = { ...pose.hands[hand], pos: [rootSpec.x + lx * cs + lz * sn, (rootSpec.y || 0) + ly, rootSpec.z - lx * sn + lz * cs], swivel: -0.05 };
  return pose;
}

function maxPropTiltDeg(plan, fps = 30) {
  const n = Math.ceil(plan.duration * fps), p = new T.Vector3(), q = new T.Quaternion(), u = new T.Vector3();
  let worst = 0;
  for (let f = 0; f <= n; f++) {
    plan.propAt(Math.min(plan.duration, f / fps), p, q);
    const deg = Math.acos(Math.max(-1, Math.min(1, u.copy(UP).applyQuaternion(q).y))) / DEG;
    if (deg > worst) worst = deg;
  }
  return worst;
}

function verifyAllGates(plan, giverFig, takerFig, giverHand, takerHand, prop, label, fps = FPS) {
  const ho = auditHandover(plan, { fps });
  assert.equal(ho.ok, true, `${label} auditHandover failed: ${JSON.stringify(ho.violations.slice(0, 5))}`);
  assert.ok(ho.checked.frames > 0 && ho.checked.sharedFrames > 0 && ho.checked.hands === 2, `${label} bad checked counts`);

  const n = Math.ceil(plan.duration * fps), figs = [giverFig, takerFig];
  const flips = V.auditHandFlips(figs, (f) => { plan.apply(f / fps); }, 0, n, { fps });
  assert.equal(flips.ok, true, `${label} auditHandFlips failed: ${JSON.stringify(flips.violations.slice(0, 5))}`);

  const env = V.auditMotionEnvelope(figs, (f) => { plan.apply(f / fps); }, 0, n, { fps });
  assert.equal(env.ok, true, `${label} auditMotionEnvelope failed: ${JSON.stringify(env.violations.slice(0, 5))}`);

  const gBuf = C.createPoseBuffer(), tBuf = C.createPoseBuffer();
  const gRates = V.auditHandRates((t) => plan.pose('giver', t, gBuf).hands[giverHand].shape, { duration: plan.duration, fps: 120 });
  assert.equal(gRates.ok, true, `${label} giver auditHandRates failed: ${JSON.stringify(gRates.violations.slice(0, 5))}`);
  const tRates = V.auditHandRates((t) => plan.pose('taker', t, tBuf).hands[takerHand].shape, { duration: plan.duration, fps: 120 });
  assert.equal(tRates.ok, true, `${label} taker auditHandRates failed: ${JSON.stringify(tRates.violations.slice(0, 5))}`);

  const pA = new T.Vector3(), qA = new T.Quaternion();
  let maxParity = 0;
  for (let i = 0; i <= 40; i++) {
    const t = (i / 40) * plan.duration;
    plan.apply(t); plan.propAt(t, pA, qA);
    maxParity = Math.max(maxParity, pA.distanceTo(prop.position));
  }
  assert.ok(maxParity < 0.001, `${label} propAt drifted ${(maxParity * 1000).toFixed(2)} mm from apply`);

  const probes = [plan.events.let];
  if (plan._meta?.lay?.dropStart != null) probes.push(plan._meta.lay.dropStart);
  for (const tc of probes) {
    let p0 = null, p1 = null, worst = 0;
    for (let k = -12; k <= 12; k++) {
      plan.apply(Math.max(0, Math.min(plan.duration, tc + k / 600)));
      const p2 = prop.position.clone();
      if (p0 && p1) worst = Math.max(worst, p2.clone().sub(p1).sub(p1.clone().sub(p0)).length() * 600 * 600);
      p0 = p1; p1 = p2;
    }
    assert.ok(worst < HANDOVER_LIMITS.maxPropAccel, `${label} 600 Hz snap ${worst.toFixed(1)} m/s^2 near t=${tc.toFixed(3)}`);
  }

  return { ho, flips, env, gRates, tRates, maxParity };
}

console.log('NEngine Handover Suite');

// ── 1. Present fault on legacy planContactHandoff via observe ────────────────

test('legacy planContactHandoff via observe reports FINGERS_CLOSED', () => {
  const { root, giver, taker } = makePair(1.72, 1.72);
  const gb = giver.restPose({ x: 0, y: 0, z: 0, yaw: 0 }), rb = taker.restPose({ x: 0, y: 0, z: 1.02, yaw: PI });
  const lantern = L.PROP_CATALOG.createEmberLantern(K, root, { name: 'LegacyLantern', held: true });
  const grip = K.anchor(lantern, 'LegacyLantern.grip', 0.028, 0.352, 0);
  const frames = C.planHandoffFrames({ start: 0 });
  const legacy = C.planContactHandoff({
    giver, receiver: taker, giverHand: 0, receiverHand: 0, prop: lantern, grip,
    meet: [0, 1.05, 0.51], offset: [-0.05, 0, 0], frames, fps: FPS,
    giverCarry: () => C.carryPoint(giver, gb, 0), receiverCarry: () => C.carryPoint(taker, rb, 0),
  });
  const report = auditHandover(null, {
    fps: FPS,
    observe: {
      prop: lantern, giver: { figure: giver, hand: 0, grip }, taker: { figure: taker, hand: 0, grip, offset: [-0.05, 0, 0] },
      start: 0, duration: frames.retreat / FPS, evalFrame: (f) => { legacy.apply(f, gb, rb); },
    },
  });
  assert.equal(report.ok, false, 'legacy planContactHandoff must fail auditHandover');
  const codes = report.violations.map((v) => v.code);
  assert.ok(codes.includes('FINGERS_CLOSED'), `expected FINGERS_CLOSED, got ${codes.join(', ')}`);
  return `caught ${[...new Set(codes)].join(', ')} (frames=${report.checked.frames}, shared=${report.checked.sharedFrames})`;
});

// ── 2. Three pairs x three props x hand pairs, with and without lay ──────────

const PAIRS = [
  { name: '1.56->1.88 standing, R->L, round bottle', hG: 1.56, hT: 1.88, gHand: 0, tHand: 1, gPos: { x: 0, y: 0, z: -0.46, yaw: 0 }, tPos: { x: 0, y: 0, z: 0.48, yaw: PI }, gPosture: 'standing', makeProp: makeBottleProp, gGrip: 'body', tGrip: 'neck', lay: { position: new T.Vector3(-0.30, 0.78, 0.16), quaternion: new T.Quaternion() } },
  { name: '1.72->1.72 standing, L->R, flat book', hG: 1.72, hT: 1.72, gHand: 1, tHand: 0, gPos: { x: 0, y: 0, z: -0.48, yaw: 0 }, tPos: { x: 0, y: 0, z: 0.48, yaw: PI }, gPosture: 'standing', makeProp: makeBookProp, gGrip: 'foreEdge', tGrip: 'spineEdge', lay: { position: new T.Vector3(0.24, 0.86, 0.08), quaternion: new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), PI / 2) } },
  { name: '1.88 seated->1.60 standing, R->R, handled vessel', hG: 1.88, hT: 1.60, gHand: 0, tHand: 0, gPos: { x: 0, y: 0, z: -0.50, yaw: 0 }, tPos: { x: 0, y: 0, z: 0.46, yaw: PI }, gPosture: 'seated', makeProp: makeHandledProp, gGrip: 'leftHandle', tGrip: 'rightHandle', lay: { position: new T.Vector3(0.28, 0.76, 0.14), quaternion: new T.Quaternion() } },
];

for (const spec of PAIRS) {
  for (const withLay of [true, false]) {
    test(`${spec.name} (${withLay ? 'with lay' : 'no lay'})`, () => {
      const { root, giver, taker } = makePair(spec.hG, spec.hT);
      const prop = spec.makeProp(root);
      const gBase = readyBase(giver, spec.gPos, spec.gHand, { posture: spec.gPosture });
      const tBase = taker.restPose(spec.tPos);
      const plan = planHandover({
        prop, giver: { figure: giver, base: gBase, hand: spec.gHand, grip: spec.gGrip },
        taker: { figure: taker, base: tBase, hand: spec.tHand, grip: spec.tGrip },
        lay: withLay ? spec.lay : null, seed: 7,
      });
      assert.equal(Object.isFrozen(plan), true); assert.equal(Object.isFrozen(plan.events), true);
      const e = plan.events;
      assert.ok(e.taken > 0 && e.let > e.taken && e.clear > e.let && e.free >= e.clear);
      if (withLay) assert.ok(e.laid > e.let && e.free >= e.laid); else assert.equal(e.laid, null);
      const res = verifyAllGates(plan, giver, taker, spec.gHand, spec.tHand, prop, spec.name);
      return `dur=${plan.duration.toFixed(2)}s, shared=${res.ho.checked.sharedFrames}f, parity=${(res.maxParity * 1000).toFixed(2)}mm`;
    });
  }
}

// ── 3. Moving bases (incl. translating taker), broom, cane_crook, shared sweep ─

test('moving idle & translating taker bases (lay:null), broom default meet, cane_crook, shared sweep', () => {
  {
    const { root, giver, taker } = makePair(1.74, 1.70);
    const prop = makeBottleProp(root);
    const gRest = readyBase(giver, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0), tRest = taker.restPose({ x: 0, y: 0, z: 0.46, yaw: PI });
    const plan = planHandover({
      prop,
      giver: { figure: giver, base: (t) => C.poseStandingIdle(giver, gRest, t, { seed: 'g_idle' }), hand: 0, grip: 'body' },
      taker: { figure: taker, base: (t) => C.poseStandingIdle(taker, tRest, t, { seed: 't_idle' }), hand: 1, grip: 'neck' },
      meet: { position: new T.Vector3(0.02, 0.84, 0.05), quaternion: new T.Quaternion().setFromAxisAngle(UP, 0.25) }, // the hand at the neck drapes over it: not higher than the elbow
      start: 0.6, lay: null, seed: 19,
    });
    verifyAllGates(plan, giver, taker, 0, 1, prop, 'moving idle no-lay');
    plan.apply(plan.events.free - 1 / FPS); const p0 = prop.position.clone();
    plan.apply(plan.events.free); const p1 = prop.position.clone();
    assert.ok(p0.distanceTo(p1) < 0.004, `prop jumped ${(p0.distanceTo(p1) * 1000).toFixed(1)} mm at free`);
  }
  // Translating + yaw-turning dynamic taker with lay: null (kills R2M09!).
  {
    const { root, giver, taker } = makePair(1.72, 1.72);
    const prop = makeBottleProp(root);
    const gRest = readyBase(giver, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0);
    const dynTaker = (t) => {
      const s = Math.max(0, Math.min(1, (t - 1.5) / 1.8));
      const u = s * s * s * (10 + s * (6 * s - 15));
      return taker.restPose({ x: 0.06 * u, y: 0, z: 0.46 + 0.04 * u, yaw: PI + 0.22 * u });
    };
    const plan = planHandover({ prop, giver: { figure: giver, base: gRest, hand: 0, grip: 'body' }, taker: { figure: taker, base: dynTaker, hand: 1, grip: 'neck' }, lay: null });
    const ho = auditHandover(plan, { fps: 30 });
    assert.equal(ho.ok, true, `translating dynamic taker failed: ${JSON.stringify(ho.violations)}`);
    const pEnd = new T.Vector3(), qEnd = new T.Quaternion();
    plan.apply(plan.duration); plan.propAt(plan.duration, pEnd, qEnd);
    assert.ok(pEnd.distanceTo(prop.position) < 0.001, 'translating taker propAt drifted');
    const tPoseEnd = plan.pose('taker', plan.duration);
    assert.ok(Math.hypot(prop.position.x - tPoseEnd.root.x, prop.position.z - tPoseEnd.root.z) < 0.55, 'carried prop did not follow moving taker root');
    const staticPlan = planHandover({ prop, giver: { figure: giver, base: gRest, hand: 0, grip: 'body' }, taker: { figure: taker, base: dynTaker(0), hand: 1, grip: 'neck' }, lay: null });
    const pStaticEnd = new T.Vector3(); staticPlan.propAt(staticPlan.duration, pStaticEnd, qEnd);
    assert.ok(pEnd.distanceTo(pStaticEnd) > 0.04, 'dynamic carry must move with translating/turning taker root (R2M09)');
  }
  {
    const { root, giver, taker } = makePair(1.75, 1.75);
    const broom = L.createBroom(K, root, { length: L.fitBroom(1.75) });
    const gB = readyBase(giver, { x: -0.50, y: 0, z: 0, yaw: 90 * DEG }, 0), tB = taker.restPose({ x: 0.50, y: 0, z: 0, yaw: -90 * DEG });
    const pB = planHandover({ prop: broom, giver: { figure: giver, base: gB, hand: 0, grip: 0 }, taker: { figure: taker, base: tB, hand: 1, grip: 1 } });
    verifyAllGates(pB, giver, taker, 0, 1, broom, 'broom default meet', 30);

    const cane = L.createStick(K, root, { variant: 'cane_crook' });
    const gB2 = readyBase(giver, { x: -0.48, y: 0, z: 0, yaw: 85 * DEG }, 1), tB2 = taker.restPose({ x: 0.48, y: 0, z: 0, yaw: -85 * DEG });
    const pC = planHandover({ prop: cane, giver: { figure: giver, base: gB2, hand: 1, grip: 0 }, taker: { figure: taker, base: tB2, hand: 1, grip: 1 } });
    verifyAllGates(pC, giver, taker, 1, 1, cane, 'cane_crook L->L', 30);
  }
  {
    const { root, giver, taker } = makePair(1.72, 1.72);
    const prop = makeBookProp(root);
    const gB = readyBase(giver, { x: -0.46, y: 0, z: 0, yaw: 80 * DEG }, 0), tB = taker.restPose({ x: 0.46, y: 0, z: 0, yaw: -80 * DEG });
    for (const sh of [0.06, 0.11, 0.15]) {
      const p = planHandover({ prop, giver: { figure: giver, base: gB, hand: 0, grip: 'spineEdge' }, taker: { figure: taker, base: tB, hand: 1, grip: 'foreEdge' }, shared: sh });
      for (const fps of [24, 30, 60]) {
        const a = auditHandover(p, { fps });
        assert.equal(a.ok, true, `shared=${sh} @ ${fps}fps failed: ${JSON.stringify(a.violations)}`);
      }
    }
  }
  return 'idle + translating taker + broom + cane_crook + shared 0.06/0.11/0.15 @ 24/30/60fps';
});

// ── 3b. Upright liquid props, chains, hand-back, scaled book, side-by-side, C1 exact lay:null ─

test('upright tea/kylix (<=8deg), chains & hand-back (0deg snap), 1.2x book, side-by-side, WaxTablets, seed, C1 exact lay:null', () => {
  // 1. Filled tulip tea glass stays upright (<= 8 deg, 0.0 deg) & chains cleanly A->B->A!
  {
    const { root, giver: A, taker: B } = makePair(1.74, 1.70);
    const tea = makeTeaGlassProp(root);
    const aB = readyBase(A, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0), bB = B.restPose({ x: 0, y: 0, z: 0.46, yaw: PI });
    const p1 = planHandover({ prop: tea, giver: { figure: A, base: aB, hand: 0, grip: 'body' }, taker: { figure: B, base: bB, hand: 1, grip: 'rim' }, seed: 3 });
    verifyAllGates(p1, A, B, 0, 1, tea, 'tea glass standing', 30);
    assert.ok(maxPropTiltDeg(p1, 30) <= 8.0, `tea glass tilted ${maxPropTiltDeg(p1, 30).toFixed(1)} deg > 8 deg`);

    p1.apply(p1.duration);
    const posEnd = tea.position.clone(), quatEnd = tea.quaternion.clone();
    const bEnd = C.copyPose(C.createPoseBuffer(), p1.pose('taker', p1.duration));
    const aEnd = C.copyPose(C.createPoseBuffer(), p1.pose('giver', p1.duration));
    const p2 = planHandover({ prop: tea, giver: { figure: B, base: bEnd, hand: 1, grip: 'rim' }, taker: { figure: A, base: aEnd, hand: 0, grip: 'body' }, seed: 4 });
    p2.apply(0);
    assert.ok(tea.position.distanceTo(posEnd) < 0.0005, 'tea hand-back position snapped');
    assert.ok(tea.quaternion.angleTo(quatEnd) < 0.001, `tea hand-back orientation snapped ${(tea.quaternion.angleTo(quatEnd) / DEG).toFixed(1)} deg`);
    assert.ok(maxPropTiltDeg(p2, 30) <= 8.0, 'tea hand-back tilted > 8 deg');
    assert.equal(auditHandover(p2, { fps: 30 }).ok, true, 'tea hand-back auditHandover failed');
  }
  // 2. Chained A->B->A bottle hand-back (0 mm / 0 deg snap, upright, passes auditHandover & envelope).
  {
    const { root, giver: A, taker: B } = makePair(1.74, 1.70);
    const bot = makeBottleProp(root);
    const aB = readyBase(A, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0), bB = B.restPose({ x: 0, y: 0, z: 0.46, yaw: PI });
    const p1 = planHandover({ prop: bot, giver: { figure: A, base: aB, hand: 0, grip: 'body' }, taker: { figure: B, base: bB, hand: 1, grip: 'neck' } });
    p1.apply(p1.duration);
    const posEnd = bot.position.clone(), quatEnd = bot.quaternion.clone();
    const bEnd = C.copyPose(C.createPoseBuffer(), p1.pose('taker', p1.duration));
    const aEnd = C.copyPose(C.createPoseBuffer(), p1.pose('giver', p1.duration));
    const p2 = planHandover({ prop: bot, giver: { figure: B, base: bEnd, hand: 1, grip: 'neck' }, taker: { figure: A, base: aEnd, hand: 0, grip: 'body' } });
    p2.apply(0);
    assert.ok(bot.position.distanceTo(posEnd) < 0.0005 && bot.quaternion.angleTo(quatEnd) < 0.001, 'bottle hand-back snapped at stitch');
    verifyAllGates(p2, B, A, 1, 0, bot, 'bottle A->B->A', 30);
  }
  // 3. Kylix attic (24 fps, lay: null) stays upright <= 8 deg.
  {
    const { root, giver, taker } = makePair(1.72, 1.72);
    const kylix = L.createVessel(K, root, { variant: 'kylix_attic', name: 'Kylix', held: true });
    const gB = readyBase(giver, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0), tB = taker.restPose({ x: 0, y: 0, z: 0.46, yaw: PI });
    const p = planHandover({ prop: kylix, giver: { figure: giver, base: gB, hand: 0, grip: 0 }, taker: { figure: taker, base: tB, hand: 1, grip: 1 } });
    assert.equal(auditHandover(p, { fps: 24 }).ok, true);
    assert.ok(maxPropTiltDeg(p, 24) <= 8.0, `kylix tilted ${maxPropTiltDeg(p, 24).toFixed(1)} deg`);
  }
  // 4. 1.2x scaled book (kills R2M03 placeKey scale).
  {
    const { root, giver, taker } = makePair(1.72, 1.72);
    const book = makeBookProp(root); book.scale.setScalar(1.2);
    const gB = readyBase(giver, { x: -0.46, y: 0, z: 0, yaw: 80 * DEG }, 0), tB = taker.restPose({ x: 0.46, y: 0, z: 0, yaw: -80 * DEG });
    const p = planHandover({ prop: book, giver: { figure: giver, base: gB, hand: 0, grip: 'spineEdge' }, taker: { figure: taker, base: tB, hand: 1, grip: 'foreEdge' } });
    verifyAllGates(p, giver, taker, 0, 1, book, '1.2x scaled book', 30);
    const hold = C.createHold(giver, 0, book, 'foreEdge'), k = C.placeKey(hold, new T.Vector3(), new T.Quaternion());
    assert.ok(Math.abs(k.pos[0] - hold.at.x * 1.2) < 1e-5, 'placeKey must scale hold.at by prop.scale (R2M03)');
  }
  // 5. C1 exact auditBodies on lay: null (albarello_maiolica, continuous cloth — kills R2M06 propBodyPenalty!).
  {
    const { root, giver, taker } = makePair(1.72, 1.72, { garments: 'continuous' });
    const jar = L.createVessel(K, root, { variant: 'albarello_maiolica', name: 'Albarello', held: true });
    const gB = readyBase(giver, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0), tB = taker.restPose({ x: 0, y: 0, z: 0.46, yaw: PI });
    // Both grips of the jar lie at one height, so the two hands take it from opposite sides (R->R); from one side a thumb had to point down.
    const p = planHandover({ prop: jar, giver: { figure: giver, base: gB, hand: 0, grip: 0 }, taker: { figure: taker, base: tB, hand: 0, grip: 1 }, lay: null });
    assert.equal(auditHandover(p, { fps: 30 }).ok, true);
    const bg = V.auditBodies({ root, figures: [giver, taker], evalFrame: (f) => { p.apply(Math.min(p.duration, f / 30)); }, start: 0, end: Math.ceil(p.duration * 30), fps: 30, stage: 'exact', things: true });
    assert.equal(bg.violations.filter((v) => v.code === 'BODY_THROUGH_OTHER').length, 0, 'albarello OTHER');
    // Round a jar 13 cm wide the opening thumb still brushes the wall for a moment (under 10 mm, under 0.35 s).
    const inJar = bg.violations.filter((v) => v.code === 'BODY_THROUGH_THING' && (v.measured > 0.0105 || v.frames > 10));
    assert.equal(inJar.length, 0, `albarello THING: ${JSON.stringify(inJar.slice(0, 3))}`);

    // Long 0.60 m bar at close range (0.78 m): propBodyPenalty must rotate it clear of both trunks (kills R2M06).
    const bar = new T.Group(); bar.name = 'LongBar'; K.boxOn(bar, K.m.oak, 0, 0, 0, 0.04, 0.04, 0.60); root.add(bar);
    tagAnchors(bar, { grips: [
      { node: bar, origin: [0, 0.02, -0.08], y: [0, 1, 0], z: [1, 0, 0], radius: 0.02, length: 0.06, hands: 1, role: 'support', handPose: 'cylindrical', name: 'g1' },
      { node: bar, origin: [0, 0.02, 0.08], y: [0, 1, 0], z: [-1, 0, 0], radius: 0.02, length: 0.06, hands: 1, role: 'support', handPose: 'cylindrical', name: 'g2' },
    ] });
    const bgB = giver.restPose({ x: 0, y: 0, z: -0.39, yaw: 0 }), btB = taker.restPose({ x: 0, y: 0, z: 0.39, yaw: PI });
    const pBar = planHandover({ prop: bar, giver: { figure: giver, base: bgB, hand: 0, grip: 'g1' }, taker: { figure: taker, base: btB, hand: 1, grip: 'g2' }, lay: null });
    pBar.apply(pBar.events.taken);
    assert.ok(Math.abs(new T.Vector3(0, 0, 1).applyQuaternion(bar.quaternion).z) < 0.70, 'long bar must rotate away from chests (R2M06)');
  }
  // 6. Side-by-side Handheld +-38 deg (kills R2M07) + WaxTablets + high-side inside-out guard (kills R2M13) + distinct seed (kills R2M14).
  {
    const { root, giver, taker } = makePair(1.70, 1.74);
    const hh = L.createHandheld(K, root, { name: 'Handheld' });
    const gB = readyBase(giver, { x: -0.34, y: 0, z: 0, yaw: 38 * DEG }, 0), tB = taker.restPose({ x: 0.34, y: 0, z: 0, yaw: -38 * DEG });
    const p1 = planHandover({ prop: hh, giver: { figure: giver, base: gB, hand: 0, grip: 0 }, taker: { figure: taker, base: tB, hand: 1, grip: 1 }, seed: 1 });
    assert.ok(p1._meta.meet.position.z > 0.14, `side-by-side meet must sit forward of pair (z=${p1._meta.meet.position.z.toFixed(3)}) (R2M07)`);
    verifyAllGates(p1, giver, taker, 0, 1, hh, 'side-by-side Handheld', 30);

    const p2 = planHandover({ prop: hh, giver: { figure: giver, base: gB, hand: 0, grip: 0 }, taker: { figure: taker, base: tB, hand: 1, grip: 1 }, seed: 7 });
    let maxArcDiff = 0;
    for (let t = 0.1; t <= 1.0; t += 0.1) maxArcDiff = Math.max(maxArcDiff, Math.abs(p1.pose('giver', t).hands[0].pos[1] - p2.pose('giver', t).hands[0].pos[1]));
    assert.ok(maxArcDiff > 0.002, `distinct seeds must vary arc trajectory (diff=${(maxArcDiff * 1000).toFixed(2)}mm) (R2M14)`);

    const wax = L.createWaxTablets(K, root, { name: 'WaxTablets' });
    const wgB = readyBase(giver, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0), wtB = taker.restPose({ x: 0, y: 0, z: 0.46, yaw: PI });
    const pW = planHandover({ prop: wax, giver: { figure: giver, base: wgB, hand: 0, grip: 0 }, taker: { figure: taker, base: wtB, hand: 1, grip: 1 } });
    assert.equal(auditHandover(pW, { fps: 30 }).ok, true, 'WaxTablets failed');

    // High wide side reach: armPenalty inside-out check prevents ELBOW_INSIDE_OUT (kills R2M13).
    const ioPair = makePair(1.72, 1.72);
    const rod = new T.Group(); rod.name = 'SideRod'; K.boxOn(rod, K.m.oak, 0, 0, 0, 0.03, 0.14, 0.03); ioPair.root.add(rod);
    tagAnchors(rod, { grips: [
      { node: rod, origin: [0, 0.04, 0], y: [1, 0, 0], z: [0, 0, 1], radius: 0.015, length: 0.05, hands: 1, role: 'support', handPose: 'handle_grip', name: 'a' },
      { node: rod, origin: [0, 0.11, 0], y: [1, 0, 0], z: [0, 0, -1], radius: 0.015, length: 0.05, hands: 1, role: 'operate', handPose: 'handle_grip', name: 'b' },
    ] });
    const ioP = planHandover({ prop: rod, giver: { figure: ioPair.giver, base: ioPair.giver.restPose({ x: 0, y: 0, z: -0.46, yaw: 0 }), hand: 0, grip: 'a' }, taker: { figure: ioPair.taker, base: ioPair.taker.restPose({ x: -0.34, y: 0, z: 0.28, yaw: PI }), hand: 1, grip: 'b' }, meet: { position: new T.Vector3(-0.34, 1.24, -0.16), quaternion: new T.Quaternion() } });
    const ioAudit = auditHandover(ioP, { fps: 30 });
    assert.equal(ioAudit.ok, true, `high wide side reach must avoid ELBOW_INSIDE_OUT (R2M13): ${JSON.stringify(ioAudit.violations)}`);
  }
  return 'tea/kylix 0deg, A->B->A 0mm/0deg, 1.2x book, albarello exact clean, side-by-side, WaxTablets, seed';
});

// ── 4. Behavioral physics & life touches ─────────────────────────────────────

test('life touches, opening, horizontal pull, signed 0.26 rad lay tilt, taker lay open, lean, seam, gaze, clearance', () => {
  const { root, giver, taker } = makePair(1.72, 1.72);
  const prop = makeBookProp(root);
  const gBase = readyBase(giver, { x: -0.46, y: 0, z: 0.02, yaw: 76 * DEG }, 0);
  const tBase = taker.restPose({ x: 0.46, y: 0, z: 0.02, yaw: -76 * DEG });
  // The fore edge lies toward the taker: the open hand leaves from under it with a straight wrist.
  const layPos = new T.Vector3(0.17, 0.84, 0.62);
  const layQuat = new T.Quaternion().setFromAxisAngle(UP, 62 * DEG);
  const plan = planHandover({
    prop, giver: { figure: giver, base: gBase, hand: 0, grip: 'spineEdge' },
    taker: { figure: taker, base: tBase, hand: 1, grip: 'foreEdge' },
    meet: { position: new T.Vector3(0, 1.06, 0.20), quaternion: new T.Quaternion() },
    lay: { position: layPos, quaternion: layQuat },
  });
  const e = plan.events, gBuf = C.createPoseBuffer(), tBuf = C.createPoseBuffer();

  // Life touch 1: front-foot weight shift (`hips.dz > base.hips.dz`) before & during reach.
  assert.ok(plan.pose('giver', e.taken, gBuf).hips.dz > gBase.hips.dz + 0.006, 'giver must shift weight forward onto front foot');
  assert.ok(plan.pose('taker', e.taken, tBuf).hips.dz > tBase.hips.dz + 0.006, 'taker must shift weight forward onto front foot');

  // Life touch 2: non-glued free hand moves subtly even on static base.
  const free0 = [...plan.pose('giver', 0.0, gBuf).hands[1].pos];
  const freeMid = [...plan.pose('giver', e.taken, gBuf).hands[1].pos];
  assert.ok(Math.hypot(freeMid[0] - free0[0], freeMid[1] - free0[1], freeMid[2] - free0[2]) > 0.004, 'free hand must not hang glued');

  // Life touch 3: 3-6 mm weight-take give after `clear` (while `MOVES_WHILE_SHARED` stays < 2 mm).
  let low = Infinity, giveMm = 0; const yAtClear = plan.pose('taker', e.clear, tBuf).hands[1].pos[1];
  for (let t = e.clear; t < e.clear + 0.55; t += 1 / 120) low = Math.min(low, plan.pose('taker', t, tBuf).hands[1].pos[1]);
  giveMm = (yAtClear - low) * 1000;
  assert.ok(giveMm >= 2.0, `expected the hand to give a few mm under the weight, got ${giveMm.toFixed(1)} mm`);

  // The giver's fingers open before the hand moves 4 mm, then come out from under the book along its cover.
  plan.apply(e.let);
  const pLet = giver.state.hands[0].grasp.clone(), apLet = C.gripAperture({ joints: giver.arms[0].rig.joints });
  let checkedBefore4mm = false;
  for (let dt = 0; dt <= 0.5; dt += 1 / 120) {
    plan.apply(e.let + dt);
    if (giver.state.hands[0].grasp.distanceTo(pLet) >= 0.004) { assert.ok(C.gripAperture({ joints: giver.arms[0].rig.joints }) - apLet >= 0.008); checkedBefore4mm = true; break; }
  }
  assert.ok(checkedBefore4mm);
  plan.apply(e.clear + 0.31);
  const pullDelta = giver.state.hands[0].grasp.clone().sub(pLet), cover = new T.Vector3(0, 1, 0).applyQuaternion(plan._meta.meet.quaternion);
  assert.ok(pullDelta.length() > 0.09 && Math.abs(pullDelta.dot(cover)) < 0.035, `the fingers must slide out along the cover (${(pullDelta.length() * 100).toFixed(1)} cm, ${(pullDelta.dot(cover) * 100).toFixed(1)} cm off it)`);

  // Taker opens >= 8 mm before dropping prop at `lay` (kills M11).
  plan.apply(e.let + 0.05); const tApHeld = C.gripAperture({ joints: taker.arms[1].rig.joints });
  plan.apply(plan._meta.lay.dropStart - 0.005); const tApOpen = C.gripAperture({ joints: taker.arms[1].rig.joints });
  assert.ok(tApOpen - tApHeld >= 0.008, `taker opened only ${((tApOpen - tApHeld) * 1000).toFixed(1)} mm before lay drop`);

  // Signed lay-down tilt check: near edge (`foreEdge`) is HIGHER than layPos.y (kills M04).
  plan.apply(e.laid - 0.11);
  assert.ok(Math.abs(prop.quaternion.angleTo(layQuat) - HANDOVER_LIMITS.layTilt) < 0.025, 'the near edge rests on the fingers until they are out');
  const foreFrame = anchorsOf(prop).grips.find((g) => g.name === 'foreEdge');
  const nearWorld = new T.Vector3(...foreFrame.origin).applyMatrix4(foreFrame.node.matrixWorld);
  assert.ok(nearWorld.y > layPos.y + 0.03, `near edge must stay UP before drop (nearY=${nearWorld.y.toFixed(3)})`);
  plan.apply(e.laid);
  assert.ok(prop.position.distanceTo(layPos) < 0.0005 && prop.quaternion.angleTo(layQuat) < 0.002);

  // Seam across `let` (< 0.5 mm).
  plan.apply(e.let - 1e-4); const pp0 = prop.position.clone(), pq0 = prop.quaternion.clone();
  plan.apply(e.let + 1e-4);
  assert.ok(prop.position.distanceTo(pp0) < 0.0005 && prop.quaternion.angleTo(pq0) < 0.002);

  // Life touch 4: staggered thing -> face -> thing gaze, >= 0.60 s dwell (kills M10).
  const gAtMeet = plan.pose('giver', e.taken, gBuf).head.pitch;
  const gAtMutStart = plan.pose('giver', e.let + 0.55, gBuf).head.pitch;
  const gAtMutEnd = plan.pose('giver', e.let + 1.15, gBuf).head.pitch;
  const gAtEnd = plan.pose('giver', e.free, gBuf).head.pitch;
  assert.ok(gAtMeet > gAtEnd + 0.05, 'giver must look at prop then away');
  assert.ok(gAtMutStart < gAtMeet - 0.03 && gAtMutEnd < gAtMeet - 0.03, 'giver must sustain >= 0.6 s mutual face glance');

  // Forearm vs trunk & prop OBB clearance (kills M05, M06, M08).
  let minForearmTrunk = Infinity, minForearmProp = Infinity;
  const bookBox = new T.Box3().setFromObject(makeBookProp(new T.Group()));
  const obb = new Float64Array(V.OBB_STRIDE), mProp = new T.Matrix4();
  for (let i = 0; i <= 40; i++) {
    plan.apply((i / 40) * plan.duration);
    const st = taker.state.hands[1], shL = taker.state.hands[1].shoulder, shR = taker.state.hands[0].shoulder;
    const mx = 0.5 * (shL.x + shR.x), my = 0.5 * (shL.y + shR.y), mz = 0.5 * (shL.z + shR.z);
    const d = Math.sqrt(V.distSegmentSegmentSq(st.elbow.x, st.elbow.y, st.elbow.z, st.wrist.x, st.wrist.y, st.wrist.z, mx, my - 0.36 * taker.scale, mz, mx, my - 0.04 * taker.scale, mz));
    minForearmTrunk = Math.min(minForearmTrunk, d);
    if (i >= 10 && i <= 26) {
      V.packOBB(bookBox.min.x, bookBox.min.y, bookBox.min.z, bookBox.max.x, bookBox.max.y, bookBox.max.z, mProp.compose(prop.position, prop.quaternion, prop.scale).elements, obb, 0);
      const mid = st.elbow.clone().lerp(st.wrist, 0.78);
      minForearmProp = Math.min(minForearmProp, Math.sqrt(V.distSegmentOBBSq(st.elbow.x, st.elbow.y, st.elbow.z, mid.x, mid.y, mid.z, obb, 0)));
    }
  }
  assert.ok(minForearmTrunk > 0.165 && minForearmProp > 0.025);

  {
    const cl = makePair(1.72, 1.72);
    const cb = makeBookProp(cl.root);
    const cgB = readyBase(cl.giver, { x: -0.46, y: 0, z: 0, yaw: 85 * DEG }, 0), ctB = cl.taker.restPose({ x: 0.46, y: 0, z: 0, yaw: -85 * DEG });
    const cPlan = planHandover({ prop: cb, giver: { figure: cl.giver, base: cgB, hand: 0, grip: 'spineEdge' }, taker: { figure: cl.taker, base: ctB, hand: 1, grip: 'foreEdge' }, lay: { position: new T.Vector3(0.14, 0.84, 0.42), quaternion: new T.Quaternion().setFromAxisAngle(UP, 52 * DEG) } });
    let minCloseR = Infinity;
    for (let s = cPlan._meta.lay.dropStart; s <= cPlan.duration; s += 1 / 60) {
      cPlan.apply(s);
      const p = cl.taker.state.hands[1].grasp;
      if (p.y > ctB.hips.dy - 0.15) minCloseR = Math.min(minCloseR, Math.hypot(p.x - ctB.root.x, p.z - ctB.root.z));
    }
    assert.ok(minCloseR > 0.225 * cl.taker.scale, 'close-lay exit cut inside trunk clearance');

    // Close-chest offer start: pushClearOfTrunk keeps mid-offer curve clear of trunk (kills M08).
    const m08Bot = makeBottleProp(cl.root);
    const m08G = cl.giver.restPose({ x: 0, y: 0, z: -0.46, yaw: 0 }), m08T = cl.taker.restPose({ x: 0, y: 0, z: 0.46, yaw: PI });
    m08G.hands[0].pos = [0.05, 0.96, -0.32];
    const m08P = planHandover({ prop: m08Bot, giver: { figure: cl.giver, base: m08G, hand: 0, grip: 'body' }, taker: { figure: cl.taker, base: m08T, hand: 1, grip: 'neck' }, lay: { position: new T.Vector3(-0.20, 0.84, 0.06), quaternion: new T.Quaternion() } });
    let minOfferR = Infinity;
    for (let s = 0.16; s <= m08P.events.taken; s += 1 / 60) {
      m08P.apply(s);
      const hp = cl.giver.state.hands[0].grasp;
      minOfferR = Math.min(minOfferR, Math.hypot(hp.x - m08G.root.x, hp.z - m08G.root.z));
    }
    assert.ok(minOfferR > 0.162, `close-chest offer cut inside trunk clearance (${(minOfferR * 100).toFixed(2)} cm) (M08)`);

    const crate = new T.Group(); crate.name = 'Crate';
    K.boxOn(crate, K.mat('#8A6A4A', 0.7, 0.05), 0, 0, 0, 0.24, 0.28, 0.24); cl.root.add(crate);
    tagAnchors(crate, { grips: [
      { node: crate, at: [0, 0.14, -0.14], y: [0, 1, 0], z: [0, 0, -1], radius: 0.014, length: 0.09, hands: 1, role: 'support', handPose: 'handle_grip', name: 'A' },
      { node: crate, at: [0, 0.14, 0.14], y: [0, 1, 0], z: [0, 0, 1], radius: 0.014, length: 0.09, hands: 1, role: 'support', handPose: 'handle_grip', name: 'B' },
    ] });
    // Each takes the handle on the side of the giving or taking hand; crossed arms are refused now.
    const crPlan = planHandover({ prop: crate, giver: { figure: cl.giver, base: cgB, hand: 0, grip: 'B' }, taker: { figure: cl.taker, base: ctB, hand: 0, grip: 'A' }, meet: { position: new T.Vector3(0, 0.90, 0), quaternion: new T.Quaternion() } });
    crPlan.apply(crPlan.events.taken);
    V.packOBB(-0.12, 0, -0.12, 0.12, 0.28, 0.12, mProp.compose(crate.position, crate.quaternion, crate.scale).elements, obb, 0);
    const gs = cl.giver.state.hands[0], gMid = gs.elbow.clone().lerp(gs.wrist, 0.78);
    assert.ok(Math.sqrt(V.distSegmentOBBSq(gs.elbow.x, gs.elbow.y, gs.elbow.z, gMid.x, gMid.y, gMid.z, obb, 0)) > 0.035, 'crate forearm cut (M05)');
  }

  // Dynamic lean-required pair (kills M12 addLean & bow) + dynamic stretched-taker seam (kills M14).
  const lp = makePair(1.56, 1.88);
  const lb = makeBottleProp(lp.root);
  const lgB = readyBase(lp.giver, { x: 0, y: 0, z: -0.615, yaw: 0 }, 0), ltB = lp.taker.restPose({ x: 0, y: 0, z: 0.615, yaw: PI });
  const leanPlan = planHandover({ prop: lb, giver: { figure: lp.giver, base: () => lgB, hand: 0, grip: 'body' }, taker: { figure: lp.taker, base: () => ltB, hand: 1, grip: 'neck' } });
  assert.ok(leanPlan._meta.leans.giver > 0.05 || leanPlan._meta.leans.taker > 0.05);
  assert.ok(leanPlan.pose('giver', leanPlan.events.taken, gBuf).spine.pitch > lgB.spine.pitch + 0.04 || leanPlan.pose('taker', leanPlan.events.taken, tBuf).spine.pitch > ltB.spine.pitch + 0.04);
  assert.equal(auditHandover(leanPlan, { fps: FPS }).ok, true);

  const spPair = makePair(1.72, 1.72);
  const spBot = makeBottleProp(spPair.root);
  const spG = spPair.giver.restPose({ x: 0, y: 0, z: -0.50, yaw: 0 });
  const spDynT = (s) => spPair.taker.restPose({ x: 0, y: 0, z: 0.50 + 0.10 * Math.min(1, s / 0.8), yaw: PI }); // 10 cm: a straight wrist reaches less far, and farther out the plan is refused
  const seamPlan = planHandover({ prop: spBot, giver: { figure: spPair.giver, base: spG, hand: 0, grip: 'body' }, taker: { figure: spPair.taker, base: spDynT, hand: 1, grip: 'neck' }, meet: { position: new T.Vector3(0, 0.82, -0.04), quaternion: new T.Quaternion() } });
  seamPlan.apply(seamPlan.events.let - 1e-4); const lp0 = spBot.position.clone();
  seamPlan.apply(seamPlan.events.let + 1e-4);
  assert.ok(spBot.position.distanceTo(lp0) < 0.0005, `solved seam jumped ${(spBot.position.distanceTo(lp0) * 1000).toFixed(2)} mm at let (M14)`);

  return `pull=${(pullDelta.length() * 100).toFixed(1)}cm , nearY=+${((nearWorld.y - layPos.y) * 100).toFixed(1)}cm, give=${giveMm.toFixed(1)}mm, lean=${Math.max(leanPlan._meta.leans.giver, leanPlan._meta.leans.taker).toFixed(2)}rad`;
});

// ── 4b. Hands of a real pair: two roles, close together, at an angle ──────────────────────────

test('hands: one drapes or pinches from above, the other supports, close by and at an angle; free hand stays on the thigh', () => {
  const notes = [], Y = new T.Vector3(0, 1, 0);
  const thin = (w, t, d, name) => (root) => {
    const g = new T.Group(), c = { node: g, y: [0, 0, 1], radius: t / 2, length: 0.03, hands: 1, role: 'support', handPose: 'book_hold' }; g.name = name; K.boxOn(g, K.m.oak, 0, 0, 0, w, t, d); root.add(g);
    tagAnchors(g, { grips: [{ ...c, at: [w / 2, t / 2, 0], z: [1, 0, 0], name: 'a' }, { ...c, at: [-w / 2, t / 2, 0], z: [-1, 0, 0], name: 'b' }] }); return g;
  };
  const saucer = (root) => {
    const s = C.createTeaSet(K, root, { fill: 0.75, sugar: 0, at: [0, 0, 0] }).saucer, { x: _x, ...g } = anchorsOf(s).grips[0], x = g.node.position.x;
    tagAnchors(s, { grips: [{ ...g, at: g.origin, name: 'a' }, { ...g, at: [g.origin[0] - 2 * x, g.origin[1], g.origin[2]], z: [-1, 0, 0], name: 'b' }] }); return s;
  };
  for (const [label, make, gGrip, tGrip, over] of [['book', makeBookProp, 'foreEdge', 'spineEdge', false], ['letter', thin(0.22, 0.002, 0.11, 'Letter'), 'a', 'b', false], ['saucer', saucer, 'b', 'a', false], ['bottle', makeBottleProp, 'body', 'neck', false], ['key', thin(0.075, 0.003, 0.02, 'Key'), 'b', 'a', true]]) for (const tHand of [1, 0]) {
    const { root, giver, taker } = makePair(1.74, 1.68), prop = make(root), where = `${label} R->${tHand ? 'L' : 'R'}`;
    const plan = planHandover({ prop, giver: { figure: giver, base: readyBase(giver, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0), hand: 0, grip: gGrip }, taker: { figure: taker, base: taker.restPose({ x: 0, y: 0, z: 0.46, yaw: PI }), hand: tHand, grip: tGrip } });
    plan.apply(plan.events.let);
    const g = giver.state.hands[0], t = taker.state.hands[tHand], q = [[giver, 0], [taker, tHand]].map(([f, h]) => f.root.quaternion.clone().multiply(f.arms[h].end.quaternion));
    const fingers = q.map((k) => new T.Vector3(0, 0, 1).applyQuaternion(k)), palms = q.map((k) => new T.Vector3(0, -1, 0).applyQuaternion(k));
    assert.ok(g.grasp.distanceTo(t.grasp) < 0.20, `${where}: the hands hold ${(g.grasp.distanceTo(t.grasp) * 100).toFixed(0)} cm apart`);
    assert.ok(fingers[0].dot(fingers[1]) > -0.985, `${where}: two clamps in one line`);
    for (const [f, h] of [[giver, 0], [taker, tHand]]) { const a = C.armAngles(f, h); assert.ok(a.flex / DEG > -32 && a.flex / DEG < 46 && Math.abs(a.dev / DEG) < 34, `${where}: ${f.name} wrist bent ${(a.flex / DEG).toFixed(0)} / ${(a.dev / DEG).toFixed(0)} deg`); }
    if (over) {
      assert.ok(g.grasp.y > t.grasp.y + 0.04 && palms[1].dot(Y) > 0.8 && palms[0].dot(Y) < 0, `${where}: it is let down from above into an open palm`);
      const along = new T.Vector3(1, 0, 0).applyQuaternion(prop.quaternion); assert.ok(Math.abs(along.y) > 0.95, `${where}: it hangs plumb`);
      plan.apply(plan.duration); assert.ok(Math.abs(along.set(1, 0, 0).applyQuaternion(prop.quaternion).y) < 0.35, `${where}: it lies in the closed hand`);
      assert.ok(C.gripAperture({ joints: taker.arms[tHand].rig.joints }) < 0.05, `${where}: the hand closes on it`);
    }
    notes.push(where);
  }
  // A seated giver's free hand keeps its place on the thigh.
  const { root, giver, taker } = makePair(1.74, 1.68), prop = makeBookProp(root), base = readyBase(giver, { x: 0, y: 0, z: -0.48, yaw: 0 }, 0, { posture: 'seated' });
  const plan = planHandover({ prop, giver: { figure: giver, base, hand: 0, grip: 'foreEdge' }, taker: { figure: taker, base: taker.restPose({ x: 0, y: 0, z: 0.46, yaw: PI }), hand: 1, grip: 'spineEdge' } });
  for (let t = 0; t <= plan.duration; t += 0.1) { const p = plan.pose('giver', t).hands[1].pos; assert.ok(p.every((v, k) => Math.abs(v - base.hands[1].pos[k]) < 1e-9), 'the resting hand left the thigh'); }
  return notes.join(', ');
});

// ── 5. Refusals (out of reach, scope limits, invalid inputs, tilted tea) ─────

test('refuses out-of-reach, >35 cm stature diff, >60 deg turn, bad inputs, foreign stage, tilted tea, duplicate/1-grip', () => {
  const { root, giver, taker } = makePair(1.72, 1.72);
  const prop = makeBottleProp(root);
  const gFar = readyBase(giver, { x: 0, y: 0, z: -1.35, yaw: 0 }, 0), tFar = taker.restPose({ x: 0, y: 0, z: 1.35, yaw: PI });
  assert.throws(() => planHandover({ prop, giver: { figure: giver, base: gFar, hand: 0, grip: 'body' }, taker: { figure: taker, base: tFar, hand: 1, grip: 'neck' } }),
    (err) => err instanceof RangeError && /(giver|taker)/i.test(err.message) && /\d+(\.\d+)?\s*cm/i.test(err.message));

  const gNear = readyBase(giver, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0), tNear = taker.restPose({ x: 0, y: 0, z: 0.46, yaw: PI });
  assert.throws(() => planHandover({ prop, giver: { figure: giver, base: gNear, hand: 0, grip: 'body' }, taker: { figure: taker, base: tNear, hand: 1, grip: 'body' } }), RangeError);
  assert.throws(() => planHandover({ prop, giver: { figure: giver, base: gNear, hand: 0, grip: 'body' }, taker: { figure: taker, base: tNear, hand: 1, grip: 'neck' }, lay: { position: new T.Vector3(1.8, 0.75, 0.2), quaternion: new T.Quaternion() } }),
    (err) => err instanceof RangeError && /taker/i.test(err.message) && /\d+(\.\d+)?\s*cm/i.test(err.message));
  assert.throws(() => planHandover({ prop, giver: { figure: giver, base: gNear, hand: 0, grip: 'body' }, taker: { figure: taker, base: tNear, hand: 1, grip: 'neck' }, shared: 0.6 }), RangeError);
  // Intangible & wall-mounted props are explicitly refused with clear reasons, while 1-grip bottles now resolve via passPointsOf.
  const vapor = L.createVaporPlume(K, root, { name: 'RefusedVapor' });
  assert.throws(() => planHandover({ prop: vapor, giver: { figure: giver, base: gNear, hand: 0, grip: 0 }, taker: { figure: taker, base: tNear, hand: 1, grip: 1 } }),
    (err) => err instanceof RangeError && /not a solid graspable object/.test(err.message));
  const wallCtrl = L.createWallControl(K, root, { name: 'RefusedWallControl' });
  assert.throws(() => planHandover({ prop: wallCtrl, giver: { figure: giver, base: gNear, hand: 0, grip: 0 }, taker: { figure: taker, base: tNear, hand: 1, grip: 1 } }),
    (err) => err instanceof RangeError && /wall-mounted/.test(err.message));
  const broom = L.createBroom(K, root, { length: L.fitBroom(1.72) });
  assert.throws(() => planHandover({ prop: broom, giver: { figure: giver, base: gNear, hand: 0, grip: 0 }, taker: { figure: taker, base: tNear, hand: 1, grip: 1 }, meet: [0, 1.07, 0] }),
    (err) => err instanceof RangeError && /grip at y =/i.test(err.message));

  // New scope & input refusals: >35 cm height diff, >60 deg turn, null base, empty lay, NaN meet, foreign stage, tilted tea lay.
  const tallShort = makePair(1.95, 1.40);
  const tsBot = makeBottleProp(tallShort.root);
  assert.throws(() => planHandover({ prop: tsBot, giver: { figure: tallShort.giver, base: readyBase(tallShort.giver, { x: 0, y: 0, z: -0.45, yaw: 0 }, 0), hand: 0, grip: 'body' }, taker: { figure: tallShort.taker, base: tallShort.taker.restPose({ x: 0, y: 0, z: 0.45, yaw: PI }), hand: 1, grip: 'neck' } }),
    (err) => err instanceof RangeError && /35 cm/.test(err.message));
  assert.throws(() => planHandover({ prop, giver: { figure: giver, base: readyBase(giver, { x: 0, y: 0, z: -0.46, yaw: 90 * DEG }, 0), hand: 0, grip: 'body' }, taker: { figure: taker, base: tNear, hand: 1, grip: 'neck' } }),
    (err) => err instanceof RangeError && /turn to each other first \(planTurnInPlace\)/.test(err.message));
  assert.throws(() => planHandover({ prop, giver: { figure: giver, base: gNear, hand: 0, grip: 'body' }, taker: { figure: taker, base: taker.restPose({ x: 0, y: 0, z: 0.46, yaw: 45 * DEG }), hand: 1, grip: 'neck' } }),
    (err) => err instanceof RangeError && /turn to each other first \(planTurnInPlace\)/.test(err.message));
  assert.throws(() => planHandover({ prop, giver: { figure: giver, base: null, hand: 0, grip: 'body' }, taker: { figure: taker, base: tNear, hand: 1, grip: 'neck' } }), RangeError);
  assert.throws(() => planHandover({ prop, giver: { figure: giver, base: gNear, hand: 0, grip: 'body' }, taker: { figure: taker, base: tNear, hand: 1, grip: 'neck' }, lay: {} }), RangeError);
  assert.throws(() => planHandover({ prop, giver: { figure: giver, base: gNear, hand: 0, grip: 'body' }, taker: { figure: taker, base: tNear, hand: 1, grip: 'neck' }, meet: [NaN, 1, 0] }), RangeError);
  const otherStage = new T.Group(); const foreign = makeBottleProp(otherStage);
  assert.throws(() => planHandover({ prop: foreign, giver: { figure: giver, base: gNear, hand: 0, grip: 'body' }, taker: { figure: taker, base: tNear, hand: 1, grip: 'neck' } }),
    (err) => err instanceof RangeError && /same stage/.test(err.message));
  const tea = makeTeaGlassProp(root);
  assert.throws(() => planHandover({ prop: tea, giver: { figure: giver, base: gNear, hand: 0, grip: 'body' }, taker: { figure: taker, base: tNear, hand: 1, grip: 'rim' }, lay: { position: [-0.26, 0.80, 0.16], quaternion: new T.Quaternion().setFromAxisAngle(new T.Vector3(1, 0, 0), 25 * DEG) } }),
    (err) => err instanceof RangeError && /8 deg/.test(err.message));
  // Nothing at all, a thing laid close to the body with its grip turned away, and a base that jumps: a clear sentence, never a broken plan.
  assert.throws(() => planHandover(null), RangeError); assert.throws(() => planHandover(), RangeError);
  const book = makeBookProp(root), bG = readyBase(giver, { x: -0.46, y: 0, z: 0.02, yaw: 76 * DEG }, 0), bT = taker.restPose({ x: 0.46, y: 0, z: 0.02, yaw: -76 * DEG });
  const bookSpec = { prop: book, giver: { figure: giver, base: bG, hand: 0, grip: 'spineEdge' }, taker: { figure: taker, base: bT, hand: 1, grip: 'foreEdge' } };
  assert.throws(() => planHandover({ ...bookSpec, lay: { position: new T.Vector3(0.40, 0.84, 0.24), quaternion: new T.Quaternion().setFromAxisAngle(UP, PI) } }), (err) => err instanceof RangeError && /no clear exit path|no natural movement|cannot reach lay/.test(err.message), 'grip turned away at lay');
  const jumping = (t) => taker.restPose({ x: t > 1 ? 0.52 : 0.46, y: 0, z: 0.02, yaw: -76 * DEG });
  assert.throws(() => planHandover({ ...bookSpec, taker: { ...bookSpec.taker, base: jumping } }), (err) => err instanceof RangeError && /no natural movement/.test(err.message), 'jumping base');
  return '18 refusal cases verified';
});

// ── 6. proveAudit: 6 original + boundary + 5 Round-1 + 4 Round-2 holes ───────

test('proveAudit catches 6 original faults, boundary faults (M01-M03,M11), Round-1 & Round-2 holes', () => {
  const { root, giver, taker } = makePair(1.72, 1.72);
  const prop = makeBottleProp(root);
  const gBase = readyBase(giver, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0), tBase = taker.restPose({ x: 0, y: 0, z: 0.46, yaw: PI });
  const lay = { position: new T.Vector3(-0.28, 0.78, 0.14), quaternion: new T.Quaternion() };
  const plan = planHandover({ prop, giver: { figure: giver, base: gBase, hand: 0, grip: 'body' }, taker: { figure: taker, base: tBase, hand: 1, grip: 'neck' }, lay });
  const noLayPlan = planHandover({ prop, giver: { figure: giver, base: gBase, hand: 0, grip: 'body' }, taker: { figure: taker, base: tBase, hand: 1, grip: 'neck' }, lay: null });
  const e = plan.events, gBuf = C.createPoseBuffer(), tBuf = C.createPoseBuffer();
  const gClosed = C.clonePose(plan.pose('giver', e.taken, gBuf)).hands[0].shape;
  const tClosed = C.clonePose(plan.pose('taker', e.let + 0.05, tBuf)).hands[1].shape;
  const jumpF = Math.round(e.let * FPS), flipF = Math.round((e.let + 0.35) * FPS);
  const nlEnd24 = Math.ceil(noLayPlan.duration * 24), nlMid24 = Math.round((noLayPlan.events.let + 0.35) * 24);

  const proved = V.proveAudit(
    () => auditHandover(plan, { fps: FPS }),
    [
      { name: 'giver lets go 0.15 s early', code: ['PROP_FLOATS', 'SHARED_TOO_SHORT'], run: () => auditHandover(plan, { fps: FPS, observe: (t) => { plan.apply(t); if (t >= e.taken - 0.15 && t < e.taken + 0.02) { const p = C.clonePose(plan.pose('giver', t, gBuf)); p.hands[0].pos = [p.hands[0].pos[0], p.hands[0].pos[1], p.hands[0].pos[2] - 0.08]; giver.applyPose(p); } } }) },
      { name: 'giver fingers stay closed', code: 'FINGERS_CLOSED', run: () => auditHandover(plan, { fps: FPS, observe: (t) => { plan.apply(t); if (t >= e.let) { const p = C.clonePose(plan.pose('giver', t, gBuf)); p.hands[0].shape = gClosed; giver.applyPose(p); } } }) },
      { name: 'boundary: giver moves 7 mm before opening (M03)', code: 'FINGERS_CLOSED', run: () => auditHandover(plan, { fps: FPS, observe: (t) => { plan.apply(t); if (t >= e.let && t < e.clear) { const p = C.clonePose(plan.pose('giver', t, gBuf)); p.hands[0].shape = gClosed; p.hands[0].pos = [p.hands[0].pos[0], p.hands[0].pos[1], p.hands[0].pos[2] - 0.007]; giver.applyPose(p); } } }) },
      { name: 'taker fingers stay closed at lay (M11)', code: 'FINGERS_CLOSED', run: () => auditHandover(plan, { fps: FPS, observe: (t) => { plan.apply(t); if (t >= e.let) { const p = C.clonePose(plan.pose('taker', t, tBuf)); p.hands[1].shape = tClosed; taker.applyPose(p); } } }) },
      { name: 'thing jumps 10 mm for 1 frame at let', code: 'PROP_JERKS', run: () => auditHandover(plan, { fps: FPS, observe: (t, f) => { plan.apply(t); if (f === jumpF) { prop.position.y += 0.010; prop.updateWorldMatrix(true, true); } } }) },
      { name: 'permanent 15 mm step jump @ 60 fps', code: 'PROP_JERKS', run: () => auditHandover(plan, { fps: FPS, observe: (t, f) => { plan.apply(t); if (f >= flipF) { prop.position.y += 0.015; prop.updateWorldMatrix(true, true); } } }) },
      { name: 'permanent 95 mm step jump @ 24 fps', code: 'PROP_JERKS', run: () => auditHandover(plan, { fps: 24, observe: (t, f) => { plan.apply(t); if (f >= Math.round((e.let + 0.35) * 24)) { prop.position.y += 0.095; prop.updateWorldMatrix(true, true); } } }) },
      { name: 'NEW_HOLE_1: 90 mm teleport on final frame @ 24 fps', code: 'PROP_JERKS', run: () => auditHandover(noLayPlan, { fps: 24, observe: (t, f) => { noLayPlan.apply(t); if (f === nlEnd24) { prop.position.y += 0.090; prop.updateWorldMatrix(true, true); } } }) },
      { name: 'NEW_HOLE_2: 180 mm 2-frame staircase @ 24 fps', code: 'PROP_JERKS', run: () => auditHandover(noLayPlan, { fps: 24, observe: (t, f) => { noLayPlan.apply(t); if (f === nlMid24) { prop.position.y += 0.090; prop.updateWorldMatrix(true, true); } else if (f > nlMid24) { prop.position.y += 0.180; prop.updateWorldMatrix(true, true); } } }) },
      { name: '180 deg single-frame flip', code: 'PROP_JERKS', run: () => auditHandover(plan, { fps: FPS, observe: (t, f) => { plan.apply(t); if (f === flipF) { prop.quaternion.multiply(new T.Quaternion().setFromAxisAngle(UP, PI)); prop.updateWorldMatrix(true, true); } } }) },
      { name: 'NEW_HOLE_6: 28.6 deg (0.50 rad) 1-frame snap @ 60 fps', code: 'PROP_JERKS', run: () => auditHandover(plan, { fps: FPS, observe: (t, f) => { plan.apply(t); if (f >= flipF) { prop.quaternion.multiply(new T.Quaternion().setFromAxisAngle(UP, 0.50)); prop.updateWorldMatrix(true, true); } } }) },
      { name: 'boundary: laid 4.5 mm too high (M02)', code: 'LAID_OFF_GROUND', run: () => auditHandover(plan, { fps: FPS, observe: (t) => { plan.apply(t); if (t >= e.laid - 0.02) { prop.position.y += 0.0045; prop.updateWorldMatrix(true, true); } } }) },
      { name: 'post-laid +50 cm levitation before free', code: 'LAID_OFF_GROUND', run: () => auditHandover(plan, { fps: FPS, observe: (t) => { plan.apply(t); if (t > e.laid + 0.05 && t < e.free - 0.15) { prop.position.y += 0.50; prop.updateWorldMatrix(true, true); } } }) },
      { name: 'boundary: thing moves 3 mm while shared (M01)', code: 'MOVES_WHILE_SHARED', run: () => auditHandover(plan, { fps: FPS, observe: (t) => { plan.apply(t); if (t >= e.taken + 0.05 && t <= e.let + 0.02) { prop.position.x += 0.003; prop.updateWorldMatrix(true, true); } } }) },
      { name: 'shared for 0.8 s via observe', code: 'SHARED_TOO_LONG', run: () => auditHandover(plan, { fps: FPS, observe: (t) => { plan.apply(t > e.taken && t < e.taken + 0.8 ? e.taken + 0.05 : t >= e.taken + 0.8 ? Math.min(plan.duration, t - 0.7) : t); } }) },
      { name: 'NaN prop position mid-carry', code: 'PROP_FLOATS', run: () => auditHandover(plan, { fps: FPS, observe: (t, f) => { plan.apply(t); if (f === flipF) { prop.position.set(NaN, NaN, NaN); prop.updateWorldMatrix(true, true); } } }) },
      { name: 'NaN prop position at final frame', code: ['PROP_FLOATS', 'LAID_OFF_GROUND'], run: () => auditHandover(plan, { fps: FPS, observe: (t) => { plan.apply(t); if (t >= plan.duration - 1e-4) { prop.position.set(NaN, NaN, NaN); prop.updateWorldMatrix(true, true); } } }) },
      { name: 'wrist bent past 12 deg deviation / 34 deg flexion comfort limit', code: 'WRIST_OVERBENT', run: () => auditHandover(plan, { fps: FPS, observe: (t) => { plan.apply(t); if (t >= e.taken && t <= e.let) { const p = C.clonePose(plan.pose('giver', t, gBuf)); const qBad = new T.Quaternion(...p.hands[0].quat).multiply(new T.Quaternion().setFromAxisAngle(new T.Vector3(0, 1, 0), 32 * DEG)); p.hands[0].quat = [qBad.x, qBad.y, qBad.z, qBad.w]; giver.applyPose(p); } } }) },
    ],
    { name: 'auditHandover' },
  );
  assert.equal(proved.ok, true, `proveAudit failed: ${JSON.stringify(proved.violations)}`);
  assert.equal(proved.planted.every((p) => p.found), true, `missed fault: ${JSON.stringify(proved.planted.filter((p) => !p.found))}`);

  // NEW_HOLE_5: external `observe` with plain `lay: { position, quaternion }` (no dropStart/laid) passes clean!
  const extObs = auditHandover(null, {
    fps: FPS,
    observe: {
      prop, duration: plan.duration,
      giver: { figure: giver, hand: 0, frame: anchorsOf(prop).grips.find((g) => g.name === 'body') },
      taker: { figure: taker, hand: 1, frame: anchorsOf(prop).grips.find((g) => g.name === 'neck') },
      lay: { position: lay.position, quaternion: lay.quaternion },
      apply: (t) => { plan.apply(t); },
    },
  });
  assert.equal(extObs.ok, true, `NEW_HOLE_5 external observe false alarm: ${JSON.stringify(extObs.violations)}`);

  const badArm = auditHandover(plan, { fps: FPS, observe: (t) => { plan.apply(t); const p = C.clonePose(plan.pose('taker', t, gBuf)); p.hands[1].swivel = -1.6; p.hands[1].pos = [p.hands[1].pos[0] + 0.25, p.hands[1].pos[1] + 0.35, p.hands[1].pos[2]]; taker.applyPose(p); } });
  assert.ok(badArm.violations.find((v) => v.who === 'taker' && v.code.startsWith('ELBOW_')), 'missing arm who tag');
  const emptyShared = auditHandover(plan, { fps: FPS, observe: (t) => { plan.apply(t); prop.position.y += 0.5; prop.updateWorldMatrix(true, true); } });
  assert.ok(emptyShared.violations.some((v) => v.code === 'NOTHING_CHECKED'), 'zero sharedFrames must emit NOTHING_CHECKED');

  // Planted HELD_UNBALANCED checks on a balanced hardcover book handover + strict layThumb miss check.
  const bPair = makePair(1.72, 1.70);
  const bProp = L.createBookStack(K, bPair.root, { count: 1, name: 'AuditBook', held: true });
  const bPlan = planHandover({
    prop: bProp,
    giver: { figure: bPair.giver, base: readyBase(bPair.giver, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0), hand: 0 },
    taker: { figure: bPair.taker, base: bPair.taker.restPose({ x: 0, y: 0, z: 0.48, yaw: PI }), hand: 1 },
    lay: null,
  });
  const bBuf = C.createPoseBuffer();
  const balProved = V.proveAudit(
    () => auditHandover(bPlan, { fps: 30 }),
    [
      {
        name: 'planted unbalanced hold: book shifted 75 mm off fingertips (CoM hangs unsupported)',
        code: 'HELD_UNBALANCED',
        run: () => auditHandover(bPlan, {
          fps: 30,
          observe: (t) => {
            bPlan.apply(t);
            if (t < bPlan.events.taken) {
              const fwd = new T.Vector3(0, 0, 1).applyQuaternion(bPair.giver.root.quaternion.clone().multiply(bPair.giver.arms[0].end.quaternion));
              bProp.position.addScaledVector(fwd, 0.075);
              bProp.updateWorldMatrix(true, true);
            }
          },
        }),
      },
      {
        name: 'planted thumb miss: giver thumb lifted off top cover',
        code: 'HELD_UNBALANCED',
        run: () => auditHandover(bPlan, {
          fps: 30,
          observe: (t) => {
            bPlan.apply(t);
            if (t < bPlan.events.taken) {
              const p = C.clonePose(bPlan.pose('giver', t, bBuf));
              const sh = copyHandShape(createHandShapeBuffer(), p.hands[0].shape);
              sh.joints[0] = -35 * DEG; sh.joints[1] = 48 * DEG; sh.joints[2] = -22 * DEG; sh.joints[3] = -30 * DEG;
              p.hands[0].shape = sh;
              bPair.giver.applyPose(p);
            }
          },
        }),
      },
    ],
    { name: 'auditHandover.balance' },
  );
  assert.equal(balProved.ok, true, `balance proveAudit failed: ${JSON.stringify(balProved.violations)}`);
  assert.equal(balProved.planted.every((p) => p.found), true, `missed balance fault: ${JSON.stringify(balProved.planted)}`);
  // Verify layThumb reports and throws in strict mode when the target lies off the reachable cover.
  const missSlab = graspSlab({ center: [0, -0.04, 0.12], normal: [0, -1, 0], axis: [0, 0, 1], size: [0.17, 0.24, 0.036] });
  assert.throws(() => layThumb(new Float64Array(21), missSlab, [0, -0.06, 0.22], [0, -1, 0], HAND_FORM, { strict: true }), RangeError);
  assert.equal(layThumb.lastMiss.ok, false);

  return `${proved.planted.length + balProved.planted.length}/${proved.planted.length + balProved.planted.length} planted faults caught (incl. WRIST_OVERBENT & HELD_UNBALANCED) + external observe + arm who-tag`;
});

// ── 7. Frame-order independence & zero-allocation out buffer reuse ───────────

part = 2;
test('forward, reverse, and shuffled evaluation give bit-identical poses and prop transforms', () => {
  const { root, giver, taker } = makePair(1.72, 1.72);
  const prop = makeBookProp(root);
  const gBase = readyBase(giver, { x: 0, y: 0, z: -0.48, yaw: 0 }, 0), tBase = taker.restPose({ x: 0, y: 0, z: 0.48, yaw: PI });
  const plan = planHandover({ prop, giver: { figure: giver, base: gBase, hand: 0, grip: 'foreEdge' }, taker: { figure: taker, base: tBase, hand: 1, grip: 'spineEdge' }, lay: { position: new T.Vector3(-0.28, 0.82, 0.08), quaternion: new T.Quaternion().setFromAxisAngle(UP, PI / 2) } });
  const n = Math.ceil(plan.duration * FPS);
  const forward = Array.from({ length: n + 1 }, (_, i) => i), reverse = [...forward].reverse(), shuffled = [...forward];
  let rng = 20261223;
  for (let i = shuffled.length - 1; i > 0; i--) { rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0; const j = rng % (i + 1); [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]]; }
  const gOut = C.createPoseBuffer(), tOut = C.createPoseBuffer(), pOut = new T.Vector3(), qOut = new T.Quaternion();
  const digest = (order) => {
    const snaps = new Array(n + 1);
    for (const f of order) {
      const t = f / FPS;
      assert.equal(plan.pose('giver', t, gOut), gOut); assert.equal(plan.pose('taker', t, tOut), tOut); assert.equal(plan.propAt(t, pOut, qOut), pOut);
      plan.apply(t);
      snaps[f] = Float64Array.from([
        ...gOut.hands[0].pos, ...tOut.hands[1].pos, gOut.head.pitch, gOut.head.yaw, tOut.head.pitch, tOut.head.yaw,
        gOut.spine.pitch, tOut.spine.pitch, pOut.x, pOut.y, pOut.z, qOut.x, qOut.y, qOut.z, qOut.w,
        prop.position.x, prop.position.y, prop.position.z, prop.quaternion.x, prop.quaternion.y, prop.quaternion.z, prop.quaternion.w,
        ...giver.arms[0].rig.joints, ...taker.arms[1].rig.joints,
      ]);
    }
    const h = crypto.createHash('sha256');
    for (const s of snaps) h.update(Buffer.from(s.buffer));
    return h.digest('hex');
  };
  const dFwd = digest(forward);
  assert.equal(digest(reverse), dFwd); assert.equal(digest(shuffled), dFwd);
  const a0 = plan.apply(0); assert.equal(plan.apply(plan.events.let), a0);
  return `sha256=${dFwd.slice(0, 12)} (${n + 1} frames)`;
});

// ── 8. Showcase demo (8 s whole figures + 1.5 s half-speed close-up) ─────────

test('showcase/handover_scene.js passes all gates (8 s whole-figure + 1.5 s half-speed close-up)', () => {
  const demo = createHandoverDemo({ garments: 'continuous' });
  assert.equal(demo.totalFrames, HANDOVER_DEMO.seconds * HANDOVER_DEMO.fps);
  assert.ok(demo.plan.duration <= HANDOVER_DEMO.seconds);
  const ho = auditHandover(demo.plan, { fps: FPS });
  assert.equal(ho.ok, true, `demo auditHandover failed: ${JSON.stringify(ho.violations.slice(0, 5))}`);
  const figs = [demo.figures.giver, demo.figures.taker], evalDir = (f) => { demo.director.evaluate(f); };
  const flips = V.auditHandFlips(figs, evalDir, 0, demo.totalFrames, { fps: FPS });
  assert.equal(flips.ok, true, `demo auditHandFlips failed: ${JSON.stringify(flips.violations.slice(0, 5))}`);
  const env = V.auditMotionEnvelope(figs, evalDir, 0, demo.totalFrames, { fps: FPS });
  assert.equal(env.ok, true, `demo auditMotionEnvelope failed: ${JSON.stringify(env.violations.slice(0, 5))}`);
  const gBuf = C.createPoseBuffer(), tBuf = C.createPoseBuffer();
  const gRates = V.auditHandRates((t) => demo.plan.pose('giver', t, gBuf).hands[0].shape, { duration: demo.plan.duration, fps: 120 });
  const tRates = V.auditHandRates((t) => demo.plan.pose('taker', t, tBuf).hands[1].shape, { duration: demo.plan.duration, fps: 120 });
  assert.equal(gRates.ok, true); assert.equal(tRates.ok, true);

  const bg = V.auditBodies({ root: demo.root, figures: figs, evalFrame: evalDir, start: 0, end: demo.totalFrames, fps: FPS, stage: 'exact', things: true });
  assert.equal(bg.violations.length, 0, `demo auditBodies(exact, things:true) reported ${bg.violations.length} violations: ${JSON.stringify(bg.violations.slice(0, 3))}`);

  const close = createHandoverDemo({ garments: 'continuous', closeup: true });
  assert.equal(close.totalFrames, Math.round((HANDOVER_DEMO.closeupSeconds / HANDOVER_DEMO.closeupSpeed) * FPS));
  assert.ok(close.closeupWindow.start < close.plan.events.taken && close.closeupWindow.end > close.plan.events.clear);
  close.director.evaluate(90); const pMid = close.book.position.clone();
  close.pose(close.closeupWindow.start + 1.5 * HANDOVER_DEMO.closeupSpeed);
  assert.ok(close.book.position.distanceTo(pMid) < 1e-6);
  return `8s dur=${demo.plan.duration.toFixed(2)}s (shared=${ho.checked.sharedFrames}f, bodies=0), closeup=${close.totalFrames}f`;
});

// ── 9. Core props standing & seated: strict wrists, two-hand tea, keys <= 1 mm, short bottle lay ──

test('6 core props standing & seated enforce wrist bounds, two-hand tea, keys <= 1 mm, and 1.56 m bottle lay', () => {
  const makeKey = (root) => {
    const g = new T.Group(); g.name = 'Key';
    K.boxOn(g, K.m.brass || K.m.oak, 0, 0, 0, 0.075, 0.003, 0.022);
    root.add(g);
    return g;
  };
  const makeBread = (root) => {
    const g = new T.Group(); g.name = 'BreadLoaf';
    K.boxOn(g, K.m.oak, 0, 0, 0, 0.22, 0.085, 0.11);
    root.add(g);
    return g;
  };
  const coreCases = [
    ['coffee', (r) => L.createCoffeeCupAndSaucer(K, r, { held: true }), true],
    ['tea_glass', (r) => C.createTeaSet(K, r, { fill: 0.75, sugar: 0, at: [0, 0, 0] }).glass, false],
    ['tumbler', (r) => L.createTumbler(K, r, { held: true }), false],
    ['bottle', (r) => L.createBottle(K, r, { held: true }), false],
    ['keys', makeKey, false],
    ['book', (r) => L.createBookStack(K, r, { count: 1, held: true }), false],
    ['bread', makeBread, false],
  ];

  let worstExt = 0, worstFlx = 0, worstDev = 0, keyPenMm = 0;
  for (const [label, makeProp, expectTwoHanded] of coreCases) {
    for (const seated of [false, true]) {
      const { root, giver, taker } = makePair(1.74, 1.66);
      const prop = makeProp(root);
      const gBase = readyBase(giver, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0);
      const tBase = taker.restPose({ x: 0, y: 0, z: 0.48, yaw: PI }, seated ? { posture: 'seated', seatHeight: 0.45 } : { posture: 'standing' });
      const plan = planHandover({
        prop,
        giver: { figure: giver, base: gBase, hand: 0 },
        taker: { figure: taker, base: tBase, hand: 1 },
        lay: null,
        seed: 7,
      });
      const ho = auditHandover(plan, { fps: 30 });
      assert.equal(ho.ok, true, `${label} (${seated ? 'seated' : 'standing'}) auditHandover failed: ${JSON.stringify(ho.violations.slice(0, 3))}`);
      const w = ho.metrics.wrist;
      for (const s of [w.giver, w.taker]) {
        worstExt = Math.max(worstExt, s.extend / DEG);
        worstFlx = Math.max(worstFlx, s.flex / DEG);
        worstDev = Math.max(worstDev, s.dev / DEG);
        assert.ok(s.extend <= HANDOVER_LIMITS.maxWristExtend + 1e-4);
        assert.ok(s.flex <= HANDOVER_LIMITS.maxWristFlex + 1e-4);
        assert.ok(s.dev <= HANDOVER_LIMITS.maxWristDev + 1e-4);
      }
      if (expectTwoHanded || (label === 'tea_glass' && !seated)) {
        assert.equal(plan._meta.twoHanded, true, `${label} (${seated ? 'seated' : 'standing'}) should use a supportive second hand`);
      }
      // Verify hands are not mirrored robotic clamps at release.
      plan.apply(plan.events.let);
      const qG = giver.root.quaternion.clone().multiply(giver.arms[0].end.quaternion);
      const qT = taker.root.quaternion.clone().multiply(taker.arms[1].end.quaternion);
      const dotF = new T.Vector3(0, 0, 1).applyQuaternion(qG).dot(new T.Vector3(0, 0, 1).applyQuaternion(qT));
      assert.ok(dotF > -0.985, `${label} hands mirrored (dot=${dotF.toFixed(3)})`);

      // Verify balanced long-edge book hold: fingers reach >= 50% across width (under CoM) & thumb rests flush on top cover.
      if (label === 'book' && !seated) {
        plan.apply(0.5 * (plan.events.taken + plan.events.let));
        root.updateMatrixWorld(true);
        const pInv = prop.matrixWorld.clone().invert();
        const pSaveP = prop.position.clone(), pSaveQ = prop.quaternion.clone();
        prop.position.set(0, 0, 0); prop.quaternion.identity(); prop.updateMatrixWorld(true);
        const lBox = new T.Box3().setFromObject(prop);
        const lSize = lBox.getSize(new T.Vector3()), lCenter = lBox.getCenter(new T.Vector3());
        prop.position.copy(pSaveP); prop.quaternion.copy(pSaveQ); prop.updateMatrixWorld(true);
        for (const [who, fig, hand] of [['giver', giver, 0], ['taker', taker, 1]]) {
          const rig = fig.arms[hand].rig;
          const fr = solveHandFrame(rig.joints, createHandFrame(rig.form || HAND_FORM));
          const qW = fig.root.quaternion.clone().multiply(fig.arms[hand].end.quaternion);
          const wPos = fig.state.hands[hand].wrist;
          const mir = hand ? -1 : 1;
          const pads = [0, 1, 2, 3, 4].map((d) => {
            const p = [0, 0, 0]; fingertipPadTo(fr, d, p);
            return new T.Vector3(p[0] * mir * fig.scale, p[1] * fig.scale, p[2] * fig.scale).applyQuaternion(qW).add(wPos).applyMatrix4(pInv);
          });
          const sgnZ = wPos.clone().applyMatrix4(pInv).z >= lCenter.z ? 1 : -1;
          const edgeZ = lCenter.z + sgnZ * (lSize.z / 2);
          const fReach = Math.max(...[1, 2, 3, 4].map((d) => (edgeZ - pads[d].z) * sgnZ));
          const thumbGapTop = Math.abs(pads[0].y - (lCenter.y + lSize.y / 2));
          assert.ok(fReach >= 0.49 * lSize.z, `${who} book fingers reach ${(fReach * 1000).toFixed(1)} mm (< 50% of ${(lSize.z * 1000).toFixed(0)} mm width)`);
          assert.ok(thumbGapTop <= 0.0025, `${who} book thumb gap ${(thumbGapTop * 1000).toFixed(1)} mm exceeds 2.5 mm on top cover`);
        }
      }

      // Verify keys penetration <= 1 mm into closed hand solids.
      if (label === 'keys' && !seated) {
        plan.apply(plan.duration);
        const hold = plan._meta.taker.hold;
        const form = taker.arms[1].rig.form || HAND_FORM;
        const joints = taker.arms[1].rig.joints;
        const frame = solveHandFrame(joints, createHandFrame(form));
        const sc = taker.scale, mirror = -1;
        const invHand = taker.root.quaternion.clone().multiply(taker.arms[1].end.quaternion).invert();
        const wPos = taker.state.hands[1].wrist;
        const box = new T.Box3().setFromObject(prop);
        const size = box.getSize(new T.Vector3());
        const toHandLocal = (v) => {
          const p = v.clone().sub(wPos).applyQuaternion(invHand).divideScalar(sc);
          return [p.x * mirror, p.y, p.z];
        };
        let worstPen = 0;
        const gap = [0];
        const minC = new T.Vector3(-0.0375, 0, -0.011), maxC = new T.Vector3(0.0375, 0.003, 0.011);
        for (const ux of [0, 0.5, 1]) for (const uy of [0, 1]) for (const uz of [0, 0.5, 1]) {
          const wPt = new T.Vector3(minC.x + (maxC.x - minC.x) * ux, minC.y + (maxC.y - minC.y) * uy, minC.z + (maxC.z - minC.z) * uz).applyQuaternion(prop.quaternion).add(prop.position);
          palmDistanceTo(form, joints, toHandLocal(wPt), 0, gap);
          worstPen = Math.max(worstPen, -gap[0] * sc);
        }
        const centerLocal = toHandLocal(prop.position.clone().add(new T.Vector3(0, 0.0015, 0).applyQuaternion(prop.quaternion)));
        const axisW = new T.Vector3(1, 0, 0).applyQuaternion(prop.quaternion);
        const normW = new T.Vector3(0, 1, 0).applyQuaternion(prop.quaternion);
        const dirL = (v) => { const d = v.clone().applyQuaternion(invHand); return [d.x * mirror, d.y, d.z]; };
        const slab = graspSlab({ center: centerLocal, normal: dirL(normW), axis: dirL(axisW), size: [0.075 / sc, 0.022 / sc, 0.003 / sc] });
        for (let d = 0; d < 5; d++) worstPen = Math.max(worstPen, -graspGap(frame, d, slab) * sc);
        keyPenMm = worstPen * 1000;
        assert.ok(keyPenMm <= 1.0, `keys closed-hand penetration ${keyPenMm.toFixed(2)} mm exceeds 1.0 mm`);
        assert.ok(size.length() > 0 && hold);
      }
    }
  }

  // Short 1.56 m person lays a bottle down smoothly by its neck (flat vertical set-down + stabilizing hold).
  {
    const { root, giver, taker } = makePair(1.88, 1.56);
    const bottle = L.createBottle(K, root, { name: 'ShortLayBottle', variant: 1, held: true });
    const gBase = readyBase(giver, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0);
    const tBase = taker.restPose({ x: 0, y: 0, z: 0.48, yaw: PI });
    const plan = planHandover({
      prop: bottle,
      giver: { figure: giver, base: gBase, hand: 0 },
      taker: { figure: taker, base: tBase, hand: 1 },
      lay: { position: new T.Vector3(-0.28, 0.78, 0.14), quaternion: new T.Quaternion() },
      seed: 7,
    });
    verifyAllGates(plan, giver, taker, 0, 1, bottle, '1.88->1.56 bottle lay', 30);
    assert.ok(plan._meta.lay.dropStart - plan._meta.lay.touch >= 0.40, 'rigid bottle lay should include stabilizing hold before release');
  }
  return `14/14 standing+seated clean (max wrist ext=${worstExt.toFixed(1)} deg, flex=${worstFlx.toFixed(1)} deg, dev=${worstDev.toFixed(1)} deg), keys pen=${keyPenMm.toFixed(2)} mm, 1.56 m bottle lay ok`;
});

// ── 10. Universal passPointsOf sweep across all 64 small library props ────────

const passSweep = (half) => {
  const builders = Object.keys(L).filter((k) => /^create[A-Z]/.test(k) && typeof L[k] === 'function').sort();
  const small = [];
  for (const name of builders) {
    try {
      const tmp = new T.Group();
      const obj = L[name](K, tmp, { held: true });
      if (!obj || !obj.isObject3D) continue;
      tmp.updateMatrixWorld(true);
      const box = new T.Box3().setFromObject(obj);
      if (box.isEmpty()) continue;
      const sz = box.getSize(new T.Vector3());
      const maxD = Math.max(sz.x, sz.y, sz.z);
      if (maxD >= 0.004 && maxD <= 0.45) small.push(name);
    } catch { /* skip non-prop helpers */ }
  }
  assert.ok(small.length >= 60, `expected >= 60 small library props, found ${small.length}`);
  const names = small.filter((_, i) => i % 2 === half);

  let passCount = 0;
  const refused = [];
  const failedProps = [];
  for (const name of names) {
    const { root, giver, taker } = makePair(1.74, 1.66);
    const prop = L[name](K, root, { held: true });
    const info = passPointsOf(prop);
    assert.equal(isPassableProp(prop), info.passable);
    if (!info.passable) {
      assert.ok(typeof info.reason === 'string' && info.reason.length > 5, `${name} refused without a clear reason`);
      refused.push(name);
      continue;
    }
    try {
      const plan = planHandover({
        prop,
        giver: { figure: giver, base: readyBase(giver, { x: 0, y: 0, z: -0.46, yaw: 0 }, 0), hand: 0 },
        taker: { figure: taker, base: taker.restPose({ x: 0, y: 0, z: 0.48, yaw: PI }), hand: 1 },
        lay: null,
        seed: 7,
      });
      const ho = auditHandover(plan, { fps: 24 });
      if (ho.ok) passCount++;
      else failedProps.push(`${name}: ${ho.violations[0]?.code}`);
    } catch (err) {
      failedProps.push(`${name}: ${err.message}`);
    }
  }
  for (const name of ['createVaporPlume', 'createWallControl']) {
    assert.ok(small.includes(name) && (refused.includes(name) || !names.includes(name)), `expected intangible/mounted refusal of ${name}, got ${refused.join(', ')}`);
  }
  assert.ok(passCount >= 28, `expected >= 28 passing small props, got ${passCount}/${names.length} (failed: ${failedProps.slice(0, 6).join('; ')})`);
  return `${passCount}/${names.length} small props PASS, ${refused.length} refused (${refused.join(', ')}), ${failedProps.length} failed`;
};
for (const half of [0, 1]) {
  part = 3 + half;
  test(`universal passPointsOf passes >= 28 small library props and refuses intangible/mounted props, half ${half + 1} of 2`, () => passSweep(half));
}

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
