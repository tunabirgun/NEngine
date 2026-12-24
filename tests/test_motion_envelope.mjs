#!/usr/bin/env node
/**
 * NEngine Motion Envelope & Real-Pace Regression Suite
 *
 * Verifies `src/kinematics/biomech.js`, `src/validation/motion_envelope.js` and
 * `src/characters/motion_timing.js`, and holds the repaired controllers at the everyday tier
 * across 3 empirical test conditions:
 *   - C1: 1.55 m, right hand, facing 0, near targets
 *   - C2: 1.72 m, left hand, facing 0.7 rad, middle targets
 *   - C3: 1.89 m, right hand, facing -1.9 rad, far targets
 *
 * Run: node NEngine/tests/test_motion_envelope.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { THREE } from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import { clamp, glide } from '../src/core/math.js';
import * as M from '../src/characters/index.js';
import * as kin from '../src/kinematics/index.js';
import {
  auditMotionEnvelope,
  createMotionEnvelopeProbe,
  fitMotionDuration,
} from '../src/validation/motion_envelope.js';
import { createHingedDoor, createExecutiveDesk, createStudyChair } from '../src/library/furniture.js';
import { createTumbler } from '../src/library/hospitality.js';
import * as library from '../src/library/index.js';

const { MOTION_LIMITS, MOTION_TIERS, MOTION_SOURCES, PROVISIONAL_TIERS } = kin;
const PI = Math.PI;
const HEIGHTS = [1.55, 1.72, 1.89];
const YAW = [0, 0.7, -1.9];
const FPS = 60;
// Joint motion does not depend on clothing; simple shirt panels skip continuous cloth draping.
const BODY = { coat: 'shirt', garments: 'panels' };

const describeFirst = (rep) =>
  rep.violations.slice(0, 3).map((v) => `${v.figure} ${v.side || ''} ${v.code} ${v.measured.toPrecision(4)} > ${v.limit} @${v.startFrame}`).join('; ');

/** Every regression case at condition `i`. `eval(u, t)` returns poses; `seconds` is the audited duration. */
function buildCases(i, h = HEIGHTS[i]) {
  const K = createAtelier();
  const s = h / M.RIG.height;
  const yaw = YAW[i];
  const hand = i % 2;
  const cases = [];
  const add = (name, figs, seconds, evalAt, opts = {}) => cases.push({ name, figs: [].concat(figs), seconds, evalAt, ...opts });
  const timed = (name, controller, params, figs, evalAt, opts = {}) =>
    add(name, figs, M.motionDuration(controller, params).min, evalAt, { typical: M.motionDuration(controller, params).seconds, ...opts });

  {
    const st = new THREE.Group();
    const f = M.createFigure(K, st, { ...BODY, name: 'Solo', height: h });
    const b = f.restPose({ x: 0, y: 0, z: 0, yaw });
    const sb = f.restPose({ x: 0, y: 0, z: 0, yaw }, { posture: 'seated', seatHeight: 0.45 });
    const p0 = b.hands[hand].pos;
    const d = [0.25, 0.4, 0.55][i];
    const target = [p0[0] + Math.sin(yaw) * d * 0.69, p0[1] + d * 0.72, p0[2] + Math.cos(yaw) * d * 0.69];
    timed('reach', 'poseReachAndGrasp', { distance: d }, f, (u) => M.poseReachAndGrasp(f, b, { hand, target, u }));
    for (const [kind, controller] of Object.entries({
      surprise: 'poseSurprise', anger: 'poseAnger', explain: 'poseRhetoric', laugh: 'poseLaugh',
      grief_sigh: 'poseGriefSigh', shrug: 'poseShrug', beckon: 'poseBeckon', dismiss: 'poseDismiss',
    })) {
      timed(`gesture ${kind}`, controller, {}, f, (u, t, T) => M.poseEmotionalGesture(f, b, kind, u, { duration: T, seed: i }));
    }
    const surfaceY = sb.hips.dy + 0.21;
    const preset = ['tumbler', 'mug', 'wine_glass'][i];
    timed('drink seated', 'poseDrinkSequence', {}, f, (u, t, T) => M.poseDrinkSequence(f, sb, { u, hand, preset, surfaceY, duration: T }));
    timed('drink standing', 'poseDrinkSequence', { standing: true }, f, (u, t, T) =>
      M.poseDrinkSequence(f, b, { u, hand, preset, surfaceY: b.hips.dy + 0.06, duration: T }));
    timed('pour', 'posePourDrink', {}, f, (u, t, T) => M.posePourDrink(f, sb, { u, hand, surfaceY, duration: T }));
    timed('ponder', 'posePonderChin', {}, f, (u, t) => M.posePonderChin(f, b, { hand, supportY: null, weight: glide(0, 1, u), t }));
    timed('step turn', 'poseStepTurn', { angle: PI }, f, (u) => M.poseStepTurn(f, { root: b.root, endYaw: yaw + PI, steps: 5, u }));
    const seat = { x: 0, y: [0.42, 0.45, 0.5][i], z: 0, yaw, floorY: 0 };
    timed('sit to stand', 'poseSitStand', { figure: f, seat }, f, (u) => M.poseSitStand(f, { seat, u }), { feet: true });
    timed('stand to sit', 'poseStandToSit', { figure: f, seat }, f, (u) => M.poseStandToSit(f, { seat, u }), { feet: true });
    timed('chair transfer', 'poseChairTransfer', {}, f, (u) => M.poseChairTransfer(f, { seat, u }));

    const walk = M.planWalk(f, { waypoints: [[0, 0], [0.8 * s, 1.4 * s], [1.9 * s, 2.2 * s], [3 * s, 2 * s]], startFrame: 0, stride: 0.46 });
    add('walk, self-paced', f, walk.endFrame / FPS, (u, t) => walk.pose(t * FPS), { feet: true });
    for (const ascending of [true, false]) {
      const steps = [2, 3, 4][i];
      const climb = M.planStairClimb(f, {
        base: [0, 0, 0], yaw, rise: [0.15, 0.17, 0.19][i], run: [0.32, 0.3, 0.29][i], steps, startFrame: 0, ascending,
      });
      add(`stairs ${ascending ? 'up' : 'down'}, self-paced`, f, climb.endFrame / FPS, (u, t) => climb.pose(t * FPS), { feet: true });
    }
    const twt = M.planTurnWalkTurn(f, {
      startPos: [0, 0, 0], startYaw: yaw, walkYaw: yaw + [PI / 2, -0.8, 2.4][i], endYaw: yaw + [PI, -1.6, 0.4][i],
      walkDist: [1.6, 2.4, 3.2][i], tStart: 0.25,
    });
    add('turn-walk-turn', f, twt.timings.t3 + 0.3, (u, t) => twt.poseAtTime(t));
    const loop = M.planPaceLoop(f, { from: [0, 0], to: [0, [2, 2.6, 3.4][i]], startFrame: 0, endFrame: 720 });
    add('pace loop', f, 12, (u, t) => loop.pose(t * FPS), { hold: 0 });

    // A seam between two controllers with different spine distributions.
    const chain = M.chainMotionPhases([
      { start: 0, end: 90, pose: (q) => M.poseStandingIdle(f, twt.poseAtTime(0), q / FPS, { seed: i }) },
      { start: 90, end: 90 + Math.ceil((twt.timings.t3 + 0.3) * FPS), pose: (q) => twt.poseAtTime((q - 90) / FPS) },
    ]);
    add('phase seam', f, 1.5 + twt.timings.t3, (u, t) => chain(t * FPS));
  }

  {
    const st = new THREE.Group();
    const desk = createExecutiveDesk(K, st, { name: 'Desk', x: 0, z: 0, yaw: PI });
    const chair = createStudyChair(K, st, { name: 'Chair', x: 0, z: -0.62 });
    const saucer = library.placePropSafely(library.PROP_CATALOG.createCoffeeCupAndSaucer(K, null, { name: 'Saucer' }), desk, { u: [0.6, 0.64, 0.68][i], v: 0.65 });
    const folio = library.placePropSafely(library.PROP_CATALOG.createManuscriptFolio(K, null, { name: 'Folio' }), desk, { u: 0.5, v: 0.68 });
    const cup = saucer.userData.anchors.cup;
    const f = M.createFigure(K, st, { ...BODY, name: 'Writer', height: h });
    st.updateMatrixWorld(true);
    const b = M.poseSitStand(f, { seat: M.seatSpecOf(f, chair), u: 0 });
    const home = { pos: M.stagePointOf(st, cup).clone(), quat: f.stageQuat(cup).clone() };
    const floor = i === 1 ? null : desk.userData.info.topY + 0.034 * s;
    timed('cup sip', 'poseCupSip', {}, f, (u) => M.poseCupSip(f, b, { hand: 1, cup, home, u, floor }), {
      grip: { hand: 1, on: cup, from: 0.23, to: 0.81 }, // held by the handle or the body
    });
    timed('book turn', 'poseBookTurn', {}, f, (u) => M.poseBookTurn(f, b, { hand: 1, book: folio, u, driveBook: true, floor }));
  }

  for (const mode of ['open', 'close']) {
    const st = new THREE.Group();
    const door = createHingedDoor(K, st, { name: 'Door', x: 0.4, z: 0.5, yaw: 0 });
    const f = M.createFigure(K, st, { ...BODY, name: 'Visitor', height: h });
    // C1 and C3 stand on the latch side; C2 stands in front of the lever.
    const b = f.restPose({ x: 0.4 + [0.45, 0.3, 0.5][i], y: 0, z: 0.5 + [0.42, 0.55, 0.5][i], yaw: [3.77, 3.4, 3.7][i] });
    timed(`door ${mode}`, 'poseDoorAction', {}, f, (u) => M.poseDoorAction(f, b, { hand: 1, door, u, mode, open: [0.35, 0.5, 0.6][i] }), {
      grip: { hand: 1, anchor: door.userData.anchors.handleFront, from: 0.26, to: 0.74 },
    });
  }

  {
    const st = new THREE.Group();
    const g = M.createFigure(K, st, { ...BODY, name: 'Giver', height: h });
    const r = M.createFigure(K, st, { ...BODY, name: 'Receiver', height: HEIGHTS[(i + 1) % 3] });
    const gb = g.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const rb = r.restPose({ x: 0, y: 0, z: 1.05, yaw: PI });
    const lantern = library.PROP_CATALOG.createEmberLantern(K, st, { name: 'Lantern', held: true });
    const grip = K.anchor(lantern, 'Lantern.testGrip', 0.028, 0.352, 0);
    const frames = M.planHandoffFrames({ start: 0 });
    const plan = M.planContactHandoff({
      giver: g, receiver: r, prop: lantern, grip, meet: [0, 1.05, 0.52], offset: [-0.05, 0, 0], frames,
      giverCarry: () => M.carryPoint(g, gb, 0), receiverCarry: () => M.carryPoint(r, rb, 0),
    });
    add('hand-off, planned frames', [g, r], frames.retreat / FPS, (u, t) => {
      plan.apply(t * FPS, gb, rb);
    });
    const carry = M.carryPoint(g, gb, 0);
    const startPos = [carry[0], carry[1] - 0.35, carry[2]];
    const landPos = [-0.2 * s, 0.75, 0.42 * s];
    const seconds = M.motionDuration('posePlaceProp', { distance: Math.hypot(...startPos.map((v, q) => v - landPos[q])) }).seconds;
    add('place prop', g, seconds + 0.8, (u, t) => M.posePlaceProp(g, gb, { hand: 0, prop: lantern, grip, startPos, landPos, t, tStart: 0, tLand: seconds }));
  }

  {
    const st = new THREE.Group();
    const A = M.createFigure(K, st, { ...BODY, name: 'A', height: h });
    const B = M.createFigure(K, st, { ...BODY, name: 'B', height: [1.74, 1.88, 1.6][i] });
    const at = (gap) => [A.restPose({ x: 0, y: 0, z: -gap / 2, yaw: 0 }), B.restPose({ x: 0, y: 0, z: gap / 2, yaw: PI })];
    const [a, b] = at(0.56);
    timed('hug', 'poseHug', {}, [A, B], (u) => { const q = M.poseHug(A, B, a, b, u); return [q.poseA, q.poseB]; });
    timed('kiss', 'poseKiss', {}, [A, B], (u) => { const q = M.poseKiss(A, B, a, b, u); return [q.poseA, q.poseB]; });
    const [a2, b2] = at(1);
    const [g1, g2] = ['Glass1', 'Glass2'].map((name) => createTumbler(K, st, { name }));
    add('glass toast', [A, B], 3.5, (u) => { const q = M.poseGlassToast(A, B, a2, b2, g1, g2, u); return [q.poseA, q.poseB]; });
    const a3 = A.restPose({ x: -0.3, y: 0, z: -0.3, yaw: 0.6 });
    const b3 = B.restPose({ x: 0, y: 0, z: 0.12, yaw: 0.4 });
    timed('comfort pat', 'poseComfortPat', {}, [A, B], (u) => { const q = M.poseComfortPat(A, B, a3, b3, u); return [q.poseG, q.poseR]; });
  }

  {
    const st = new THREE.Group();
    const f = M.createFigure(K, st, { ...BODY, name: 'Owner', height: h });
    const breed = ['tabby', 'retriever', 'shepherd'][i];
    const root = { x: -0.44, y: 0, z: 0.3, yaw: -0.35 };
    const pet = (i ? M.createDog : M.createCat)(K, st, { variant: breed, breed, ...root });
    const petBase = pet.restPose(root);
    const stand = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const sit = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.45 });
    for (const [mode, base] of [['pet_standing', stand], ['pet_seated', sit]]) {
      add(mode, f, 5, (u, t) => M.poseHumanPetInteraction(f, pet, base, petBase, { mode, seat: { y: 0.45 }, t, u: clamp(t / 1.6), hand: mode === 'pet_standing' ? 0 : undefined }).humanPose);
    }
  }
  return { K, cases };
}

/** Audits a case played over `seconds`; `rate` replays the same frames faster. */
function auditCase(c, { seconds = c.seconds, tier = 'everyday', rate = 1, ...opts } = {}) {
  const n = Math.max(8, Math.round((seconds * FPS) / rate));
  const hold = c.hold ?? 4;
  return auditMotionEnvelope(c.figs, (f) => {
    const u = clamp(f / n);
    return c.evalAt(u, u * seconds, seconds);
  }, -hold, n + hold, { tier, ...opts });
}

export async function runMotionEnvelopeTests() {
  let passed = 0;
  let failed = 0;
  const check = (name, fn) => {
    try {
      fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (error) {
      failed++;
      console.log(`  [FAIL] ${name}\n         ${error.message}`);
    }
  };
  console.log('Motion envelope: limits, planners, gate controls and real-pace regressions');

  const conditions = HEIGHTS.map((_, i) => buildCases(i));
  const named = (i, name) => conditions[i].cases.find((c) => c.name === name);

  check('Limit table is frozen, ordered by tier, and carries unit, basis and source', () => {
    assert.ok(Object.isFrozen(MOTION_LIMITS) && Object.isFrozen(MOTION_TIERS));
    assert.deepEqual([...PROVISIONAL_TIERS], ['expressive']);
    for (const [name, row] of Object.entries(MOTION_LIMITS)) {
      assert.ok(Object.isFrozen(row), name);
      assert.ok(row.calm > 0 && row.calm <= row.everyday && row.everyday <= row.expressive, `${name} tiers are ordered`);
      assert.ok(row.unit && row.basis && row.code, `${name} has unit, basis and code`);
      assert.ok([].concat(row.source).every((key) => MOTION_SOURCES[key]), `${name} cites a known source`);
      assert.equal(kin.motionLimit(name, 'everyday'), row.everyday);
    }
    assert.throws(() => kin.motionLimit('handSpeed', 'cinematic'), RangeError);
    assert.throws(() => kin.motionLimit('tailRate', 'calm'), RangeError);
  });

  check('Planners keep a minimum-jerk profile inside the requested tier', () => {
    for (const [name, accel, delta] of [['handSpeed', 'handAccel', 0.45], ['headRate', 'headAccel', 40], ['armRate', 'armAccel', 70]]) {
      for (const tier of MOTION_TIERS) {
        const T = kin.planMinJerkDuration(delta, MOTION_LIMITS[name][tier], MOTION_LIMITS[accel][tier]);
        const peaks = kin.minJerkPeaks(delta, T);
        assert.ok(peaks.speed <= MOTION_LIMITS[name][tier] * 1.0001, `${name} ${tier}`);
        assert.ok(peaks.accel <= MOTION_LIMITS[accel][tier] * 1.0001, `${accel} ${tier}`);
        assert.ok(Math.max(peaks.speed / MOTION_LIMITS[name][tier], peaks.accel / MOTION_LIMITS[accel][tier]) > 0.999, 'the plan is not slower than needed');
      }
    }
    assert.ok(kin.planReachDuration(0.5, { targetWidth: 0.002 }) > kin.planReachDuration(0.5), 'a small target takes longer');
    assert.ok(kin.planHeadTurnDuration(1) > kin.planHeadTurnDuration(0.3));
    for (const h of HEIGHTS) {
      const gait = kin.planGait({ height: h, pace: 'usual' });
      assert.ok(gait.speed > 1.1 && gait.speed < 1.5, `usual walking speed ${gait.speed}`);
    }
  });

  check('Gate passes a paced reach and flags the same reach at 2x and 3x', () => {
    for (let i = 0; i < 3; i++) {
      const c = named(i, 'reach');
      const slow = auditCase(c, { seconds: c.typical });
      assert.ok(slow.ok, `C${i + 1} paced: ${describeFirst(slow)}`);
      for (const rate of [2, 3]) {
        const fast = auditCase(c, { seconds: c.typical, rate });
        assert.ok(!fast.ok, `C${i + 1} ${rate}x must be flagged`);
        assert.ok(fast.violations.every((v) => v.suggestedFix && v.limit > 0 && v.tier === 'everyday' && !v.provisional));
      }
    }
  });

  check('Gate flags a 3.5 deg one-frame arm snap and accepts it only as a declared cut', () => {
    for (let i = 0; i < 3; i++) {
      const c = named(i, 'reach');
      const [f] = c.figs;
      const pivot = new THREE.Vector3();
      const hand = new THREE.Vector3();
      const axis = new THREE.Vector3(Math.cos(YAW[i]), 0, -Math.sin(YAW[i]));
      const snapAt = 20;
      const run = (deg, opts) => auditMotionEnvelope(f, (k) => {
        const pose = M.clonePose(c.evalAt(1, 0));
        if (k < snapAt || !deg) return pose;
        f.applyPose(pose);
        f.arms[i % 2].shoulder.getWorldPosition(pivot);
        const h = pose.hands[i % 2];
        hand.fromArray(h.pos).sub(pivot).applyAxisAngle(axis, (deg * PI) / 180).add(pivot);
        h.pos = hand.toArray();
        return pose;
      }, 0, 40, opts);
      assert.ok(run(0).ok, 'the held pose is still');
      const hit = run(3.5);
      const jump = hit.violations.find((v) => v.code === 'ARM_JUMP');
      assert.ok(jump, `C${i + 1}: ${describeFirst(hit)}`);
      assert.equal(jump.startFrame, snapAt);
      assert.ok(run(3.5, { cuts: [snapAt] }).ok, 'a declared cut splits the audit');
      assert.ok(!run(3.5, { cuts: [snapAt + 5] }).ok, 'a cut elsewhere does not excuse the snap');
    }
  });

  check('Gate applies tier spans, marks provisional tiers, and samples at 60 Hz for any frame rate', () => {
    const c = named(1, 'reach');
    const n = Math.round(c.typical * FPS);
    const at = (rate) => (f) => c.evalAt(clamp((f * rate) / n), 0);
    const strict = auditMotionEnvelope(c.figs, at(1), 0, n, { tier: 'calm' });
    const fast = auditMotionEnvelope(c.figs, at(2), 0, n, { tier: 'calm' });
    assert.ok(strict.ok, describeFirst(strict));
    assert.ok(fast.violations.length > 0);
    const spanned = auditMotionEnvelope(c.figs, at(2), 0, n, { tier: 'calm', spans: [{ start: 0, end: n, tier: 'expressive' }] });
    assert.ok(spanned.violations.length < fast.violations.length, 'a span can relax the tier');
    const wild = auditMotionEnvelope(c.figs, at(5), 0, n, { tier: 'expressive' });
    assert.ok(wild.violations.length > 0 && wild.violations.every((v) => v.provisional), 'expressive findings are provisional');
    const halfRate = auditMotionEnvelope(c.figs, (f) => at(1)(f * 2), 0, n / 2, { fps: 30, tier: 'calm' });
    assert.ok(Math.abs(halfRate.rows[0].peaks.handSpeed.value - strict.rows[0].peaks.handSpeed.value) < 1e-6);
  });

  check('Gate rejects non-finite motion, empty coverage and unknown tiers', () => {
    const [f] = named(0, 'reach').figs;
    const base = named(0, 'reach').evalAt(0, 0);
    const probe = createMotionEnvelopeProbe(f);
    for (let k = 0; k < 12; k++) {
      f.applyPose(base);
      probe.sample(k);
    }
    probe.tracks[0].data[5 * 45 + 2] = NaN;
    assert.equal(probe.report().violations[0].code, 'NON_FINITE_MOTION');
    assert.equal(createMotionEnvelopeProbe(f).report().violations[0].code, 'ZERO_MOTION_COVERAGE');
    assert.equal(createMotionEnvelopeProbe([]).report().violations[0].code, 'ZERO_MOTION_COVERAGE');
    assert.throws(() => auditMotionEnvelope(f, () => base, 0, 20, { tier: 'cinematic' }), RangeError);
    assert.throws(() => auditMotionEnvelope(f, () => base, 20, 0), RangeError);
  });

  for (const { name } of conditions[0].cases) {
    check(`${name}: everyday tier at 1.55 / 1.72 / 1.89 m`, () => {
      for (let i = 0; i < 3; i++) {
        const c = named(i, name);
        const rep = auditCase(c);
        assert.ok(rep.ok, `C${i + 1} over ${c.seconds.toFixed(2)} s: ${describeFirst(rep)}`);
      }
    });
  }

  check('Idle head turns run at a natural pace for four personalities', () => {
    const profiles = [
      ['standing_contemplative', 'standing', 1.55, 'a'], ['standing_waiting', 'standing', 1.72, 'b'],
      ['standing_lecturer', 'standing', 1.89, 'c'], ['seated_reader', 'seated', 1.72, 'd'],
    ];
    for (const [preset, posture, height, seed] of profiles) {
      const K = createAtelier();
      const f = M.createFigure(K, new THREE.Group(), { ...BODY, name: 'Idle', height });
      const base = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture });
      const rep = auditMotionEnvelope(f, (k) => M.poseIdle(f, base, preset, k / FPS, { seed }), 0, 60 * FPS, { headPace: 2.5 });
      assert.ok(rep.ok, `${preset}: ${describeFirst(rep)}`);
    }
  });

  check('Seated petting keeps a steady trunk at 1.86 / 1.89 / 1.84 m', () => {
    for (const [i, height] of [1.86, 1.89, 1.84].entries()) {
      const c = buildCases(i, height).cases.find((q) => q.name === 'pet_seated');
      const rep = auditCase(c);
      assert.ok(rep.ok, `${height} m: ${describeFirst(rep)}`);
    }
  });

  check('Recommended durations stay in the calm tier for the fitted controllers', () => {
    for (const name of ['reach', 'cup sip', 'book turn', 'door open', 'door close', 'hug', 'kiss', 'comfort pat', 'drink seated', 'drink standing', 'pour', 'step turn']) {
      for (let i = 0; i < 3; i++) {
        const c = named(i, name);
        const rep = auditCase(c, { seconds: c.typical, tier: 'calm' });
        assert.ok(rep.ok, `${name} C${i + 1} over ${c.typical.toFixed(2)} s: ${describeFirst(rep)}`);
      }
    }
  });

  check('Repaired motions replayed far too fast are flagged', () => {
    for (const [name, rate] of [
      ['door open', 2.5], ['cup sip', 2.5], ['turn-walk-turn', 2.5], ['sit to stand', 2.5], ['place prop', 2.5], ['stairs up, self-paced', 5],
    ]) {
      for (let i = 0; i < 3; i++) {
        const c = named(i, name);
        assert.ok(!auditCase(c, { rate }).ok, `${name} C${i + 1}`);
      }
    }
  });

  check('Repairs keep the hand on the lever and the cup, and the soles planted', () => {
    const grip = new THREE.Vector3();
    for (let i = 0; i < 3; i++) {
      for (const c of conditions[i].cases) {
        const [f] = c.figs;
        const n = Math.round(c.seconds * FPS);
        if (c.grip) {
          for (let k = Math.ceil(c.grip.from * n); k <= c.grip.to * n; k++) {
            const pose = c.evalAt(k / n, k / FPS, c.seconds);
            f.applyPose(pose);
            const held = pose.hands[c.grip.hand].grip;
            const anchor = c.grip.anchor || held.anchor;
            if (c.grip.on) assert.ok(anchor === c.grip.on || anchor.parent === c.grip.on, `${c.name}: the hand holds something else`);
            anchor.updateWorldMatrix(true, false);
            anchor.localToWorld(grip.fromArray((!c.grip.anchor && held.localPoint) || [0, 0, 0]));
            const slip = f.state.hands[c.grip.hand].grasp.distanceTo(f.root.parent.worldToLocal(grip));
            assert.ok(slip < 1.5e-3, `${c.name} C${i + 1} slips ${(slip * 1e3).toFixed(2)} mm at ${k}`);
          }
        }
        if (c.feet) {
          let last = null;
          for (let k = 0; k <= n; k++) {
            const pose = c.evalAt(k / n, k / FPS, c.seconds);
            f.applyPose(pose);
            const now = pose.feet.map((foot, q) => ({ planted: foot.planted && (foot.rocker ?? 2) === 2, p: foot.pos, residual: f.state.feet[q].residual }));
            now.forEach((foot, q) => {
              assert.ok(!foot.planted || foot.residual < 1e-3, `${c.name} C${i + 1} foot ${q} misses by ${(foot.residual * 1e3).toFixed(2)} mm at ${k}`);
              if (last?.[q].planted && foot.planted) {
                const slide = Math.hypot(foot.p[0] - last[q].p[0], foot.p[2] - last[q].p[2]);
                assert.ok(slide < 1e-3, `${c.name} C${i + 1} foot ${q} slides ${(slide * 1e3).toFixed(2)} mm at ${k}`);
              }
            });
            last = now;
          }
        }
      }
    }
  });

  check('Repaired controllers are seek-pure in reverse and shuffled order', () => {
    const snapshot = (c, k, n) => {
      const out = c.evalAt(k / n, k / FPS, c.seconds);
      if (!out) return c.figs.map((f) => JSON.stringify(f.state.hands.map((q) => q.grasp.toArray())));
      return [].concat(out).map((p) => p.pose ?? p).map((p) => JSON.stringify([p.root, p.hips, p.spine, p.head, p.spineDistribution, p.hands.map((q) => [q.pos, q.quat, q.elbowCarry]), p.feet]));
    };
    for (let i = 0; i < 3; i++) {
      for (const c of conditions[i].cases) {
        const n = Math.round(c.seconds * FPS);
        const frames = Array.from({ length: 9 }, (_, q) => Math.round((q * n) / 8));
        const forward = new Map(frames.map((k) => [k, snapshot(c, k, n)]));
        for (const order of [[...frames].reverse(), frames.map((_, q) => frames[(q * 4 + 3) % 9])]) {
          for (const k of order) assert.deepEqual(snapshot(c, k, n), forward.get(k), `${c.name} C${i + 1} frame ${k}`);
        }
      }
    }
  });

  check('elbowCarry defaults to the standard bend and survives blends, buffers and seams', () => {
    for (let i = 0; i < 3; i++) {
      const c = named(i, 'reach');
      const [f] = c.figs;
      const hand = i % 2;
      const pose = c.evalAt(1, 0);
      const elbow = (carry) => {
        const p = M.clonePose(pose);
        if (carry !== undefined) p.hands[hand].elbowCarry = carry;
        f.applyPose(p);
        return f.state.hands[hand].elbow.toArray();
      };
      assert.deepEqual(elbow(0), elbow(undefined));
      const turned = new THREE.Vector3().fromArray(elbow(1));
      assert.ok(turned.distanceTo(new THREE.Vector3().fromArray(elbow(0))) > 1e-3, 'carry moves the elbow');
      const carried = M.clonePose(pose);
      carried.hands[hand].elbowCarry = 1;
      assert.equal(M.blendPose(pose, carried, 0.5).hands[hand].elbowCarry, 0.5);
      assert.equal(M.blendPoseInto(M.createPoseBuffer(), pose, carried, 0.5).hands[hand].elbowCarry, 0.5);
      assert.equal(M.clonePoseFull(carried).hands[hand].elbowCarry, 1);
    }
  });

  check('Durations come from the controller name, the function or a plan', () => {
    assert.equal(M.MOTION_CATALOG.timing, M.MOTION_TIMING);
    assert.ok(!Object.keys(M.MOTION_CATALOG).includes('timing'));
    for (const [name, row] of Object.entries(M.MOTION_TIMING)) {
      assert.equal(typeof M.MOTION_CATALOG[name] === 'function' || typeof M[name] === 'function', true, `${name} exists`);
      const got = M.motionDuration(name);
      assert.ok(got.seconds > 0 && got.frames >= got.seconds * FPS - 1e-9 && row.basis && row.phase, name);
      assert.ok(got.min == null || got.min <= got.seconds, `${name}: ${got.min} <= ${got.seconds}`);
      assert.equal(M.motionDuration(name, {}, { fps: 30 }).seconds, got.seconds);
    }
    assert.deepEqual(M.motionDuration(M.poseDoorAction), M.motionDuration('poseDoorAction'));
    assert.throws(() => M.motionDuration('poseCartwheel'), RangeError);
    assert.throws(() => M.motionDuration('constructor'), RangeError);
    for (let i = 0; i < 3; i++) {
      const [f] = named(i, 'reach').figs;
      const waypoints = [[0, 0], [0, 3]];
      const paced = M.planWalk(f, { waypoints, startFrame: 10 });
      const fixed = M.planWalk(f, { waypoints, startFrame: 10, endFrame: paced.endFrame });
      assert.deepEqual(paced.pose(80), fixed.pose(80), 'omitting endFrame only chooses it');
      assert.ok(M.planWalk(f, { waypoints, startFrame: 10, pace: 'slow' }).endFrame > paced.endFrame);
      const c = named(i, 'reach');
      const fit = fitMotionDuration(c.figs, (u) => c.evalAt(u, 0), { tier: 'everyday', guess: 0.8 });
      assert.ok(fit.seconds <= c.seconds && fit.jumps.length === 0, `C${i + 1} fits ${fit.seconds.toFixed(3)} s`);
    }
    assert.equal(M.motionPhase(30, 30, 1), 0);
    assert.equal(M.motionPhase(90, 30, 1), 1);
  });

  check('auditMotionEnvelope accepts { name: figure } maps identically to lists and rests continuous cloth', () => {
    const K = createAtelier();
    const st = new THREE.Group();
    const ada = M.createFigure(K, st, { name: 'Ada', height: 1.70, hands: 'articulated', coat: 'shirt', garments: 'continuous' });
    const ben = M.createFigure(K, st, { name: 'Ben', height: 1.78, hands: 'articulated', coat: 'jacket', garments: 'continuous' });
    const baseA = ada.restPose({ x: -0.4, y: 0, z: 0, yaw: 0 });
    const baseB = ben.restPose({ x: 0.4, y: 0, z: 0, yaw: 0 });
    const targetA = [baseA.hands[0].pos[0], baseA.hands[0].pos[1] + 0.24, baseA.hands[0].pos[2] + 0.22];
    const targetB = [baseB.hands[1].pos[0], baseB.hands[1].pos[1] + 0.22, baseB.hands[1].pos[2] + 0.20];
    const evalBoth = (fast) => (f) => {
      const n = fast ? 15 : 60;
      const u = clamp(f / n);
      ada.applyPose(M.poseReachAndGrasp(ada, baseA, { hand: 0, target: targetA, u }));
      ben.applyPose(M.poseReachAndGrasp(ben, baseB, { hand: 1, target: targetB, u }));
    };
    for (const fast of [false, true]) {
      const byList = auditMotionEnvelope([ada, ben], evalBoth(fast), 0, 60);
      const byMap = auditMotionEnvelope({ Ada: ada, Ben: ben }, evalBoth(fast), 0, 60);
      assert.equal(JSON.stringify(byMap), JSON.stringify(byList), `map equals list (fast=${fast})`);
      assert.equal(byMap.ok, !fast, `expected ok=${!fast}`);
    }
    const probeMap = createMotionEnvelopeProbe({ Ada: ada, Ben: ben });
    for (let f = 0; f < 10; f++) { evalBoth(false)(f); probeMap.sample(f); }
    assert.equal(probeMap.report().checked.figures, 2);

    // Cloth rests during auditMotionEnvelope: byte-identical JSON, drapes once on the moving sleeve,
    // and leaves cloth matching posing last frame anew (unchanged parts keep version frozen for shadows).
    const figs = [ada, ben];
    const snap = (fig) => fig.garments.parts.map((part) => Float32Array.from(part.geometry.attributes.position.array));
    const partVersions = () => figs.map((fig) => fig.garments.parts.map((part) => part.geometry.attributes.position.version));
    const vBefore = partVersions();
    const rested = auditMotionEnvelope({ Ada: ada, Ben: ben }, evalBoth(false), 0, 60);
    const vAfter = partVersions();
    assert.deepEqual(
      vAfter.map((vers, i) => Math.max(...vers.map((v, p) => v - vBefore[i][p]))),
      [1, 1],
      'each figure drapes once during auditMotionEnvelope',
    );
    const clothAfter = figs.map(snap);
    evalBoth(false)(60);
    assert.deepEqual(clothAfter, figs.map(snap), 'cloth after auditMotionEnvelope matches posing last frame anew');
    const orig = figs.map((fig) => fig.garments.rest);
    figs.forEach((fig) => { fig.garments.rest = (w) => w(); });
    let draped;
    try { draped = auditMotionEnvelope({ Ada: ada, Ben: ben }, evalBoth(false), 0, 60); } finally { figs.forEach((fig, i) => { fig.garments.rest = orig[i]; }); }
    assert.equal(JSON.stringify(rested), JSON.stringify(draped), 'auditMotionEnvelope report byte-identical with and without resting');
  });

  if (failed > 0) {
    console.log(`\nMOTION ENVELOPE TEST SUITE FAILED (${failed} / ${passed + failed} tests failed)`);
    process.exit(1);
  }
  console.log(`\nMOTION ENVELOPE TEST SUITE PASSED (${passed}/${passed} tests passed)`);
  return { ok: true, passed, failed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runMotionEnvelopeTests();
}
