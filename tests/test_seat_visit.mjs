#!/usr/bin/env node
/**
 * NEngine Seat Visit Verification Suite (`test_seat_visit.mjs`)
 *
 * Verifies `planSeatVisit()` and `showcase/seat_visit_scene.js`:
 *   Part 1: Behavioral & API gates — approach gaze (`lookAt`), turn pause vs `overlap` (`0..1`),
 *           lowering (30–35 deg) & rising (35–40 deg) forward trunk lean, automatic `uncross()`
 *           with both feet planted flat under the seat edge before liftoff, live `pressSeat()`
 *           cushion compression & viscoelastic rebound vs untouched hard chair, structured
 *           refusals (`ok: false, reason`), 3-order bit-exact FNV-1a seek parity (pose + cushion),
 *           and per-frame evaluation cost (`<= 0.3 ms/frame`).
 *   Part 2: Matrix Group A — wooden chair, bentwood cafe chair, armchair × 3 reference people
 *           (`small_shirt`, `mid_jacket`, `tall_overcoat`, with `armPosture: 'relaxed'`) ×
 *           3 approach directions (front, left, right): every case passes `auditBodies(exact,
 *           things: true)` (`0` violations), `heading <= 185 deg/s`, `pelvis jump <= 2.0 mm` at
 *           every phase boundary, both feet planted under seat edge before rise, and 3-order
 *           bit-exact seek parity — OR cleanly refuses with a non-empty `reason`.
 *   Part 3: Matrix Group B — upholstered sofa, bench, stool, and high barstool × 3 reference
 *           people × 3 approach directions with identical strict gates and pass/refusal ledger.
 *   Part 4: `showcase/seat_visit_scene.js` — 16-second natural-proportions demo clean across all
 *           960 frames under `auditBodies(exact, things: true)`, `auditMotionEnvelope`,
 *           `auditArmPosture`, `auditHandFlips`, `auditSitting`, live cushion dent & rebound, and
 *           3-order bit-exact seek parity.
 */

import assert from 'node:assert/strict';
import { parseArgs } from 'node:util';
import * as T from '../src/core/three.js';
import { createAtelier } from '../src/core/index.js';
import { DEG, wrapAngle } from '../src/core/math.js';
import { createFigure } from '../src/characters/figures.js';
import { createPoseBuffer } from '../src/characters/pose_schema.js';
import { measureSeatContact } from '../src/characters/seat_softness.js';
import { planSeatVisit, applySeatVisit, SEAT_VISIT_PHASES } from '../src/characters/seat_visit.js';
import { normalizeSeat } from '../src/characters/sitting_legs.js';
import { createSeating } from '../src/library/seating.js';
import { auditBodies } from '../src/validation/body_gate.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';
import { auditArmPosture } from '../src/characters/arm_posture.js';
import { auditHandFlips } from '../src/validation/motion_continuity.js';
import { auditSitting } from '../src/validation/sitting_audit.js';
import { createScene as createSeatVisitShowcase, SEAT_VISIT_DEMO } from '../showcase/seat_visit_scene.js';

export const PART_PLAN = {
  "total": 4,
  "partSeconds": [25, 45, 50, 30]
};

const K = createAtelier('archival_paper');
const FPS = 60;

let passed = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); passed++; };
const equal = (a, b, msg) => { assert.deepEqual(a, b, msg); passed++; };
const throws = (fn, pattern, msg) => { assert.throws(fn, pattern, msg); passed++; };

const REFERENCE_PEOPLE = Object.freeze([
  { label: 'small_shirt', height: 1.56, build: 1.0, coat: 'shirt' },
  { label: 'mid_jacket', height: 1.72, build: 1.0, coat: 'jacket' },
  { label: 'tall_overcoat', height: 1.88, build: 1.12, coat: 'overcoat' },
]);

const APPROACH_DIRS = Object.freeze([
  { name: 'front', from: [0, 2.0], to: [0, 2.0] },
  { name: 'left', from: [1.6, 0.55], to: [-1.4, 1.55] },
  { name: 'right', from: [-1.6, 0.55], to: [1.4, 1.55] },
]);

const MATRIX_SEATS_A = Object.freeze([
  { id: 'chair.klismos', label: 'wooden_chair', placeIndex: 0 },
  { id: 'chair.bentwood_cafe', label: 'bentwood_cafe', placeIndex: 0 },
  { id: 'chair.club_tub', label: 'armchair', placeIndex: 0 },
]);

const MATRIX_SEATS_B = Object.freeze([
  { id: 'sofa.chesterfield', label: 'upholstered_sofa', placeIndex: 1 },
  { id: 'sofa.backed_bench', label: 'bench', placeIndex: 1 },
  { id: 'chair.milking_stool', label: 'stool', placeIndex: 0 },
  { id: 'chair.loop_bar_stool', label: 'barstool', placeIndex: 0 },
]);

function makeRefFigure(stage, spec, extra = {}) {
  return createFigure(K, stage, {
    name: spec.label,
    height: spec.height,
    build: spec.build,
    garments: 'continuous',
    coat: spec.coat,
    armPosture: 'relaxed',
    upperBody: 'articulated',
    hands: 'articulated',
    ...extra,
  });
}

function worldPelvis(pose) {
  const cs = Math.cos(pose.root.yaw || 0);
  const sn = Math.sin(pose.root.yaw || 0);
  return [
    pose.root.x + (pose.hips.dx || 0) * cs + (pose.hips.dz || 0) * sn,
    (pose.root.y || 0) + (pose.hips.dy || 0),
    pose.root.z - (pose.hips.dx || 0) * sn + (pose.hips.dz || 0) * cs,
  ];
}

function hashFloatArray(arr) {
  let h = 0xcbf29ce484222325n;
  const bytes = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  for (let i = 0; i < bytes.length; i++) {
    h ^= BigInt(bytes[i]);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return h.toString(16).padStart(16, '0');
}

function hashPoseBytes(pose) {
  const nums = [
    pose.root.x, pose.root.y, pose.root.z, pose.root.yaw,
    pose.hips.dx, pose.hips.dy, pose.hips.dz, pose.hips.pitch, pose.hips.yaw, pose.hips.roll,
    pose.spine.pitch, pose.spine.yaw, pose.spine.roll,
    pose.head.pitch, pose.head.yaw, pose.head.roll,
    pose.feet[0].pos[0], pose.feet[0].pos[1], pose.feet[0].pos[2], pose.feet[0].yaw, pose.feet[0].pitch,
    pose.feet[1].pos[0], pose.feet[1].pos[1], pose.feet[1].pos[2], pose.feet[1].yaw, pose.feet[1].pitch,
    pose.hands[0].pos[0], pose.hands[0].pos[1], pose.hands[0].pos[2], pose.hands[0].swivel || 0, pose.hands[0].roll || 0,
    pose.hands[1].pos[0], pose.hands[1].pos[1], pose.hands[1].pos[2], pose.hands[1].swivel || 0, pose.hands[1].roll || 0,
  ];
  return hashFloatArray(Float64Array.from(nums));
}

function hashMeshes(root) {
  const parts = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    parts.push(`${o.name}:${hashFloatArray(o.geometry.attributes.position.array)}`);
  });
  return parts.join('|');
}

/** Measures max heading rate (deg/s) and max pelvis boundary jump (mm) across every phase joint. */
function measureVisitKinematics(plan) {
  const totalFrames = Math.ceil(plan.duration * FPS);
  let maxHeadingDegS = 0;
  let maxBoundaryJumpMm = 0;
  let prevYaw = null;
  const buf = createPoseBuffer();

  for (let f = 0; f <= totalFrames; f++) {
    const p = plan.pose(f / FPS, buf);
    const yaw = (p.root.yaw || 0) + (p.hips?.yaw || 0);
    if (prevYaw != null) {
      const rate = Math.abs(wrapAngle(yaw - prevYaw)) * FPS * (180 / Math.PI);
      if (rate > maxHeadingDegS) maxHeadingDegS = rate;
    }
    prevYaw = yaw;
  }

  for (let i = 0; i < plan.phases.length; i++) {
    const ph = plan.phases[i];
    for (const bt of [ph.start, ph.end]) {
      if (bt <= 0.02 || bt >= plan.duration - 0.02) continue;
      const a = worldPelvis(plan.pose(bt - 1e-4));
      const b = worldPelvis(plan.pose(bt + 1e-4));
      const c0 = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) * 1000;
      const f = Math.round(bt * FPS);
      const p0 = worldPelvis(plan.pose((f - 1) / FPS));
      const p1 = worldPelvis(plan.pose(f / FPS));
      const p2 = worldPelvis(plan.pose((f + 1) / FPS));
      const d01 = Math.hypot(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]) * 1000;
      const d12 = Math.hypot(p2[0] - p1[0], p2[1] - p1[1], p2[2] - p1[2]) * 1000;
      maxBoundaryJumpMm = Math.max(maxBoundaryJumpMm, c0, Math.abs(d12 - d01));
    }
  }
  return { maxHeadingDegS, maxBoundaryJumpMm, totalFrames };
}

/** Verifies bit-exact 3-order seek parity (Forward, Reverse, LCG-Shuffled) on the pose and, with `figure`, on cushion and clothes. */
function assertThreeOrderSeekParity(plan, seat, sampleTimes, label, figure = null) {
  const n = sampleTimes.length;
  const fwd = new Array(n);
  const rev = new Array(n);
  const shuf = new Array(n);
  const buf = createPoseBuffer();

  const evalKey = (t) => {
    const p = figure ? applySeatVisit(figure, plan, t, { out: buf }) : plan.pose(t, buf);
    const pHash = hashPoseBytes(p);
    return figure ? `${pHash}#${hashMeshes(seat)}#${hashMeshes(figure.root)}` : pHash;
  };

  for (let i = 0; i < n; i++) fwd[i] = evalKey(sampleTimes[i]);
  for (let i = n - 1; i >= 0; i--) rev[i] = evalKey(sampleTimes[i]);

  // Deterministic LCG permutation
  const perm = Array.from({ length: n }, (_, i) => i);
  let state = 1337;
  for (let i = n - 1; i > 0; i--) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const j = state % (i + 1);
    const tmp = perm[i]; perm[i] = perm[j]; perm[j] = tmp;
  }
  for (let k = 0; k < n; k++) {
    const idx = perm[k];
    shuf[idx] = evalKey(sampleTimes[idx]);
  }

  for (let i = 0; i < n; i++) {
    equal(rev[i], fwd[i], `${label}: reverse seek parity mismatch at sample ${i} (t=${sampleTimes[i].toFixed(3)}s)`);
    equal(shuf[i], fwd[i], `${label}: shuffled seek parity mismatch at sample ${i} (t=${sampleTimes[i].toFixed(3)}s)`);
  }
}

/** Verifies both feet are planted flat on the floor and drawn near/under the seat edge before hips lift. */
function assertFeetUnderEdgeBeforeRise(figure, seat, plan, placeIndex, label) {
  const risePh = plan.phases.find((x) => x.name === 'rise');
  ok(risePh, `${label}: rise phase exists`);
  const norm = normalizeSeat(figure, seat, { placeIndex });
  const r = norm.root;
  const cs = Math.cos(r.yaw || 0);
  const sn = Math.sin(r.yaw || 0);
  const preLift = plan.pose(risePh.start);
  const atSeatOff = plan.pose(risePh.seatOffAt);

  for (const [tag, p] of [['rise.start', preLift], ['rise.seatOffAt', atSeatOff]]) {
    for (let i = 0; i < 2; i++) {
      const f = p.feet[i];
      ok(f.planted, `${label} (${tag}): foot ${i} must be planted flat before hips lift`);
      ok(f.pos[1] <= (r.y || 0) + 0.012, `${label} (${tag}): foot ${i} y=${f.pos[1].toFixed(3)} m on floor`);
      const dx = f.pos[0] - r.x;
      const dz = f.pos[2] - r.z;
      const localZ = dx * sn + dz * cs;
      const maxAllowZ = norm.front + 0.36 * figure.dims.scale;
      ok(localZ <= maxAllowZ, `${label} (${tag}): foot ${i} drawn back near/under seat edge (localZ=${localZ.toFixed(3)} <= ${maxAllowZ.toFixed(3)})`);
    }
  }
}

// ── Part 1: Behavioral Gates, Overlap, Cushion Coupling, Refusals & Parity ──

function runPart1() {
  console.log('\n── Part 1: Behavioral Gates, Overlap, Cushion Coupling, Refusals & Parity ──');

  // 1A. Upholstered sofa visit with approach gaze, leg-crossing, automatic uncross, cushion dent & rebound
  {
    const stage = new T.Group();
    const sofa = createSeating(K, stage, 'sofa.chesterfield', { name: 'Sofa' });
    stage.updateMatrixWorld(true);
    const fig = makeRefFigure(stage, REFERENCE_PEOPLE[1]);

    const plan = planSeatVisit(fig, sofa, {
      from: [1.35, 1.30],
      to: [-0.80, 1.95],
      placeIndex: 1,
      way: 'feet_down',
      stay: 4.0,
      overlap: 0,
      changes: [{ at: 0.45, to: { way: 'crossed_knee', side: 'right' } }],
    });
    ok(plan.ok, `sofa visit succeeds: ${plan.reason || 'ok'}`);
    equal(plan.phases.map((p) => p.name), [...SEAT_VISIT_PHASES], 'all 7 visit phases present in order');
    ok(plan.seatPlan.changes.some((c) => c.to?.way === 'crossed_knee'), 'living stay includes crossed_knee change');
    ok(plan.uncrossedPlan && plan.uncrossedPlan.to.way === 'feet_down', 'uncross() always resolves back to grounded feet_down');

    const ph = Object.fromEntries(plan.phases.map((x) => [x.name, x]));
    ok(ph.turn.end < ph.lower.start, `default overlap=0 finishes turn (${ph.turn.end.toFixed(2)}s) with pause before lower (${ph.lower.start.toFixed(2)}s)`);

    // Verify approach gaze turns head toward the sofa during approach.
    const appMid = plan.pose(ph.approach.start + ph.approach.duration * 0.65);
    const rawWalkMid = plan.approachPlan.pose((ph.approach.duration * 0.65) * FPS);
    const gazeDelta = Math.abs(wrapAngle((appMid.head.yaw || 0) - (rawWalkMid.head.yaw || 0)))
      + Math.abs((appMid.head.pitch || 0) - (rawWalkMid.head.pitch || 0));
    ok(gazeDelta > 0.06, `approach gaze visibly turns head toward seat (delta=${(gazeDelta / DEG).toFixed(1)} deg)`);

    // Verify trunk leans 30–35 deg during lowering and 35–40 deg BEFORE seat-off during rising.
    let peakLowerLeanDeg = 0;
    for (let k = 0; k <= 30; k++) {
      const t = ph.lower.start + (k / 30) * ph.lower.standToSitDur;
      const deg = (plan.pose(t).spine?.pitch || 0) / DEG;
      if (deg > peakLowerLeanDeg) peakLowerLeanDeg = deg;
    }
    ok(peakLowerLeanDeg >= 29.5 && peakLowerLeanDeg <= 36.0, `lowering trunk lean 30–35 deg (measured ${peakLowerLeanDeg.toFixed(1)} deg)`);

    let peakRiseLeanDeg = 0;
    for (let k = 0; k <= 25; k++) {
      const t = ph.rise.start + (k / 25) * (ph.rise.seatOffAt - ph.rise.start);
      const deg = (plan.pose(t).spine?.pitch || 0) / DEG;
      if (deg > peakRiseLeanDeg) peakRiseLeanDeg = deg;
    }
    ok(peakRiseLeanDeg >= 34.5 && peakRiseLeanDeg <= 41.0, `pre-liftoff rising trunk lean 35–40 deg (measured ${peakRiseLeanDeg.toFixed(1)} deg)`);

    // Verify kinematics + feet planted under seat edge before rise.
    const kin = measureVisitKinematics(plan);
    ok(kin.maxHeadingDegS <= 185, `sofa visit heading <= 185 deg/s (got ${kin.maxHeadingDegS.toFixed(1)})`);
    ok(kin.maxBoundaryJumpMm <= 2.0, `sofa visit pelvis boundary jump <= 2.0 mm (got ${kin.maxBoundaryJumpMm.toFixed(3)} mm)`);
    assertFeetUnderEdgeBeforeRise(fig, sofa, plan, 1, 'sofa_mid_jacket');

    // Verify live cushion dent during stay and rebound after departure!
    applySeatVisit(fig, plan, 0.2);
    stage.updateMatrixWorld(true);
    const mPre = measureSeatContact(fig, fig.pose, sofa);
    ok(mPre.dentDepth <= 0.001, `cushion untouched during approach (${(mPre.dentDepth * 1000).toFixed(2)} mm)`);

    applySeatVisit(fig, plan, ph.stay.start + 1.8);
    stage.updateMatrixWorld(true);
    const mStay = measureSeatContact(fig, fig.pose, sofa);
    ok(mStay.dentDepth >= 0.035 && mStay.dentDepth <= 0.068, `sofa cushion compresses 35–68 mm under adult (${(mStay.dentDepth * 1000).toFixed(1)} mm)`);
    ok(mStay.gap <= 0.003, `sitter-to-cushion gap <= 3 mm (${(mStay.gap * 1000).toFixed(2)} mm)`);

    applySeatVisit(fig, plan, ph.depart.end - 0.1);
    stage.updateMatrixWorld(true);
    const mAfter = measureSeatContact(fig, fig.pose, sofa);
    ok(mAfter.dentDepth <= 0.002, `sofa cushion rebounds cleanly after departure (${(mAfter.dentDepth * 1000).toFixed(2)} mm)`);

    // 3-order bit-exact seek parity on the pose, the pressed sofa cushion AND the clothes that lie on it!
    const samples = Array.from({ length: 18 }, (_, i) => (i / 17) * plan.duration);
    assertThreeOrderSeekParity(plan, sofa, samples, 'sofa_mid_jacket_pose_cushion_and_clothes', fig);

    // Hot-loop per-frame evaluation cost (<= 0.3 ms/frame).
    const buf = createPoseBuffer();
    const iters = 300;
    const tPerf0 = performance.now();
    for (let i = 0; i < iters; i++) plan.pose((i / iters) * plan.duration, buf);
    const msPerFrame = (performance.now() - tPerf0) / iters;
    ok(msPerFrame <= 0.3, `evalPose hot-loop cost <= 0.3 ms/frame (measured ${msPerFrame.toFixed(4)} ms/frame)`);

    // 1B. Brisk `overlap = 0.7` merges end of turn smoothly into lowering!
    const brisk = planSeatVisit(fig, sofa, {
      from: [1.35, 1.30],
      to: [-0.80, 1.95],
      placeIndex: 1,
      way: 'crossed_knee',
      stay: 4.0,
      overlap: 0.7,
    });
    ok(brisk.ok, `brisk overlap=0.7 visit with direct way='crossed_knee' succeeds: ${brisk.reason || 'ok'}`);
    const bPh = Object.fromEntries(brisk.phases.map((x) => [x.name, x]));
    ok(bPh.lower.start < bPh.turn.end, `overlap=0.7 starts lowering (${bPh.lower.start.toFixed(2)}s) before turn end (${bPh.turn.end.toFixed(2)}s)`);
    ok(brisk.duration < plan.duration, `overlap=0.7 is faster (${brisk.duration.toFixed(2)}s < ${plan.duration.toFixed(2)}s)`);
    const bKin = measureVisitKinematics(brisk);
    ok(bKin.maxHeadingDegS <= 185, `overlap=0.7 heading <= 185 deg/s (got ${bKin.maxHeadingDegS.toFixed(1)})`);
    ok(bKin.maxBoundaryJumpMm <= 2.0, `overlap=0.7 pelvis jump <= 2.0 mm (got ${bKin.maxBoundaryJumpMm.toFixed(3)} mm)`);
    assertFeetUnderEdgeBeforeRise(fig, sofa, brisk, 1, 'sofa_brisk_overlap');

    const bEval = (f) => { applySeatVisit(fig, brisk, f / FPS); };
    const bEnv = auditMotionEnvelope(fig, bEval, 0, bKin.totalFrames, { fps: FPS });
    const bArm = auditArmPosture(fig, bEval, 0, bKin.totalFrames, { fps: FPS, step: 3 });
    const bFlp = auditHandFlips(fig, bEval, 0, bKin.totalFrames, { fps: FPS });
    equal(bEnv.violations.length, 0, `overlap=0.7 motion envelope clean (${JSON.stringify(bEnv.violations.slice(0, 2))})`);
    equal(bArm.violations.length, 0, `overlap=0.7 arm posture clean`);
    equal(bFlp.violations.length, 0, `overlap=0.7 hand flips clean`);
    console.log(`  1A/1B Sofa + Overlap + Cushion + Parity: PASS (hdg=${kin.maxHeadingDegS.toFixed(1)} deg/s, jmp=${kin.maxBoundaryJumpMm.toFixed(3)} mm, dent=${(mStay.dentDepth * 1000).toFixed(1)} mm, eval=${msPerFrame.toFixed(4)} ms/f)`);
  }

  // 1C. Hard wooden chair untouched by pressSeat (0-bit unchanged mesh hash!)
  {
    const stage = new T.Group();
    const chair = createSeating(K, stage, 'chair.klismos', { name: 'WoodChair' });
    stage.updateMatrixWorld(true);
    const fig = makeRefFigure(stage, REFERENCE_PEOPLE[1]);
    const restHash = hashMeshes(chair);
    const plan = planSeatVisit(fig, chair, { from: [0, 2.0], to: [0, 2.0], stay: 2.0 });
    ok(plan.ok, 'hard wooden chair visit succeeds');
    const stayPh = plan.phases.find((x) => x.name === 'stay');
    const rPress = plan.pressSeat(stayPh.start + 0.5);
    equal(rPress.depth, 0, 'hard chair pressSeat depth === 0');
    equal(hashMeshes(chair), restHash, 'hard wooden chair mesh vertices 0-bit untouched');
  }

  // 1D. Structured Refusals & Parameter Validation
  {
    const stage = new T.Group();
    const chair = createSeating(K, stage, 'chair.klismos', { name: 'ChairRef' });
    const zaisu = createSeating(K, stage, 'chair.zaisu', { name: 'FloorSeat', x: 3 });
    const barstool = createSeating(K, stage, 'chair.loop_bar_stool', { name: 'BarStool', x: -3 });
    stage.updateMatrixWorld(true);
    const fig = makeRefFigure(stage, REFERENCE_PEOPLE[1]);

    const rBadFig = planSeatVisit(null, chair);
    equal(rBadFig.ok, false, 'null figure refused');
    ok(typeof rBadFig.reason === 'string' && rBadFig.reason.length > 5, 'null figure has reason');

    const rBadSeat = planSeatVisit(fig, null);
    equal(rBadSeat.ok, false, 'null seat refused');
    ok(typeof rBadSeat.reason === 'string' && rBadSeat.reason.length > 5, 'null seat has reason');

    const rFromInSeat = planSeatVisit(fig, chair, { from: [0, 0.05], to: [0, 2.0] });
    equal(rFromInSeat.ok, false, 'from inside seat refused');
    ok(rFromInSeat.reason.length > 5, `from inside seat reason: ${rFromInSeat.reason}`);

    const rToInSeat = planSeatVisit(fig, chair, { from: [0, 2.0], to: [0, 0.05] });
    equal(rToInSeat.ok, false, 'to inside seat refused');
    ok(rToInSeat.reason.length > 5, `to inside seat reason: ${rToInSeat.reason}`);

    const rObstacle = planSeatVisit(fig, chair, {
      from: [0, 2.2],
      to: [0, 2.2],
      obstacles: [{ minX: -0.5, maxX: 0.5, minZ: 0.35, maxZ: 0.85 }],
    });
    equal(rObstacle.ok, false, 'obstacle blocking stand/turn space refused');
    ok(rObstacle.reason.length > 5, `obstacle refusal reason: ${rObstacle.reason}`);

    const rFloor = planSeatVisit(fig, zaisu, { from: [3, 2.0], to: [3, 2.0] });
    equal(rFloor.ok, false, 'floor/legless seat refused');
    ok(rFloor.reason.length > 5, `floor seat refusal reason: ${rFloor.reason}`);

    const rBar = planSeatVisit(fig, barstool, { from: [-3, 2.0], to: [-3, 2.0] });
    equal(rBar.ok, false, 'high barstool refused');
    ok(rBar.reason.length > 5, `high barstool refusal reason: ${rBar.reason}`);

    throws(() => planSeatVisit(fig, chair, { overlap: -0.1 }), RangeError, 'overlap < 0 throws RangeError');
    throws(() => planSeatVisit(fig, chair, { overlap: 1.5 }), RangeError, 'overlap > 1 throws RangeError');
    throws(() => planSeatVisit(fig, chair, { stay: -1 }), RangeError, 'stay < 0 throws RangeError');
    console.log('  1C/1D Hard chair + Refusals + Validation: PASS');
  }
}

// ── Parts 2 & 3: Seat × Reference Person × Approach Direction Matrix ─────────

function runMatrixGroup(seatList, partLabel) {
  console.log(`\n── ${partLabel}: ${seatList.length} seats × 3 people × 3 directions ──`);
  let passCount = 0;
  let refuseCount = 0;
  let worstHeading = 0;
  let worstJump = 0;

  for (const sSpec of seatList) {
    for (const pSpec of REFERENCE_PEOPLE) {
      const stage = new T.Group();
      const seat = createSeating(K, stage, sSpec.id, { name: sSpec.label });
      stage.updateMatrixWorld(true);
      const fig = makeRefFigure(stage, pSpec);

      for (const dSpec of APPROACH_DIRS) {
        const tag = `${sSpec.label}/${pSpec.label}/${dSpec.name}`;
        const plan = planSeatVisit(fig, seat, {
          from: dSpec.from,
          to: dSpec.to,
          stay: 2.0,
          placeIndex: sSpec.placeIndex,
        });

        if (!plan.ok) {
          ok(typeof plan.reason === 'string' && plan.reason.trim().length > 8, `${tag}: refusal must provide non-empty reason`);
          refuseCount++;
          console.log(`  REFUSE  ${tag.padEnd(36)} :: ${plan.reason.slice(0, 76)}`);
          continue;
        }

        const kin = measureVisitKinematics(plan);
        if (kin.maxHeadingDegS > worstHeading) worstHeading = kin.maxHeadingDegS;
        if (kin.maxBoundaryJumpMm > worstJump) worstJump = kin.maxBoundaryJumpMm;

        ok(kin.maxHeadingDegS <= 185, `${tag}: heading ${kin.maxHeadingDegS.toFixed(1)} deg/s <= 185`);
        ok(kin.maxBoundaryJumpMm <= 2.0, `${tag}: pelvis boundary jump ${kin.maxBoundaryJumpMm.toFixed(3)} mm <= 2.0`);
        assertFeetUnderEdgeBeforeRise(fig, seat, plan, sSpec.placeIndex, tag);

        const evalFrame = (f) => {
          const t = f / FPS;
          applySeatVisit(fig, plan, t);
        };

        const env = auditMotionEnvelope(fig, evalFrame, 0, kin.totalFrames, { fps: FPS });
        equal(env.violations.length, 0, `${tag}: motion envelope violations: ${JSON.stringify(env.violations.slice(0, 3))}`);

        const arm = auditArmPosture(fig, evalFrame, 0, kin.totalFrames, { fps: FPS, step: 3 });
        equal(arm.violations.length, 0, `${tag}: arm posture violations: ${JSON.stringify(arm.violations.slice(0, 3))}`);

        const flp = auditHandFlips(fig, evalFrame, 0, kin.totalFrames, { fps: FPS });
        equal(flp.violations.length, 0, `${tag}: hand flip violations: ${JSON.stringify(flp.violations.slice(0, 3))}`);

        const stayPh = plan.phases.find((x) => x.name === 'stay');
        const sitAud = auditSitting(fig, plan.seatPlan, { seat, start: 0, end: Math.max(2, Math.floor(stayPh.duration * FPS)), fps: FPS });
        equal(sitAud.violations.length, 0, `${tag}: sitting audit violations: ${JSON.stringify(sitAud.violations.slice(0, 3))}`);

        // Exact body gate (`stage: 'exact', things: true`) across EVERY single frame so
        // swept-capsule checks never suffer multi-frame chord artifacts.
        const bod = auditBodies({
          root: stage,
          figures: [fig],
          evalFrame,
          start: 0,
          end: kin.totalFrames,
          stage: 'exact',
          things: true,
          fps: FPS,
        });
        ok(bod.checked.frames > 0, `${tag}: exact auditBodies checked non-zero frames`);
        equal(bod.violations.length, 0, `${tag}: exact auditBodies violations: ${JSON.stringify(bod.violations.slice(0, 4).map((v) => `${v.code}@f${v.frame}:${v.partA}/${v.partB}:${((v.measured ?? 0) * 1000).toFixed(1)}mm`))}`);

        // 3-order bit-exact seek parity (Forward, Reverse, LCG-Shuffled)
        const parityTimes = Array.from({ length: 12 }, (_, k) => (k / 11) * plan.duration);
        assertThreeOrderSeekParity(plan, seat, parityTimes, tag);

        passCount++;
        console.log(`  PASS    ${tag.padEnd(36)} hdg=${kin.maxHeadingDegS.toFixed(1).padStart(5)} deg/s  jmp=${kin.maxBoundaryJumpMm.toFixed(3)} mm  bod=0 (${bod.checked.frames}f exact)`);
      }
    }
  }
  console.log(`  ${partLabel} summary: pass=${passCount}, refused=${refuseCount}, maxHdg=${worstHeading.toFixed(1)} deg/s, maxJump=${worstJump.toFixed(3)} mm`);
}

// ── Part 4: 16-Second Showcase Scene (`showcase/seat_visit_scene.js`) ────────

function runPart4() {
  console.log('\n── Part 4: 16-Second Showcase Scene (960 frames exact) ──');
  const sc = createSeatVisitShowcase({ width: 1280, height: 720 });
  const { director, root, visitor, sofa, visitPlan, stillFrames, totalFrames, fps } = sc;

  equal(totalFrames, SEAT_VISIT_DEMO.totalFrames, 'showcase has 960 frames (16 s @ 60 fps)');
  equal(visitor.proportions, 'natural', 'showcase visitor uses natural proportions');
  ok(visitPlan.ok, 'showcase visitPlan ok');
  ok(visitPlan.seatPlan.changes.some((c) => c.to?.way === 'crossed_knee'), 'showcase crosses legs during stay');

  const kin = measureVisitKinematics(visitPlan);
  ok(kin.maxHeadingDegS <= 185, `showcase heading <= 185 deg/s (got ${kin.maxHeadingDegS.toFixed(1)})`);
  ok(kin.maxBoundaryJumpMm <= 2.0, `showcase boundary pelvis jump <= 2.0 mm (got ${kin.maxBoundaryJumpMm.toFixed(3)} mm)`);
  assertFeetUnderEdgeBeforeRise(visitor, sofa, visitPlan, 1, 'showcase_visitor');

  const evalFrame = (f) => { director.evaluate(f); };

  const env = auditMotionEnvelope(visitor, evalFrame, 0, totalFrames, { fps });
  equal(env.violations.length, 0, `showcase motion envelope clean (${JSON.stringify(env.violations.slice(0, 3))})`);

  const arm = auditArmPosture(visitor, evalFrame, 0, totalFrames, { fps, step: 2 });
  equal(arm.violations.length, 0, `showcase arm posture clean (${JSON.stringify(arm.violations.slice(0, 3))})`);

  const flp = auditHandFlips(visitor, evalFrame, 0, totalFrames, { fps });
  equal(flp.violations.length, 0, `showcase hand flips clean (${JSON.stringify(flp.violations.slice(0, 3))})`);

  const stayPh = visitPlan.phases.find((x) => x.name === 'stay');
  const sitAud = auditSitting(visitor, visitPlan.seatPlan, { seat: sofa, start: 0, end: Math.floor(stayPh.duration * fps), fps });
  equal(sitAud.violations.length, 0, `showcase sitting audit clean (${JSON.stringify(sitAud.violations.slice(0, 3))})`);

  const bod = auditBodies({ root, figures: [visitor], evalFrame, start: 0, end: totalFrames, stage: 'exact', things: true, fps });
  ok(bod.checked.frames === totalFrames, `showcase exact auditBodies checked all ${totalFrames} frames`);
  equal(bod.violations.length, 0, `showcase exact auditBodies clean across all 960 frames (${JSON.stringify(bod.violations.slice(0, 4).map((v) => `${v.code}@f${v.frame}:${v.partA}/${v.partB}:${((v.measured ?? 0) * 1000).toFixed(1)}mm`))})`);

  // Verify live cushion dent & rebound
  evalFrame(stillFrames.seatedLegCrossDent);
  root.updateMatrixWorld(true);
  const mDent = measureSeatContact(visitor, visitor.pose, sofa);
  ok(mDent.dentDepth >= 0.035 && mDent.dentDepth <= 0.068, `showcase seated cushion dent 35–68 mm (got ${(mDent.dentDepth * 1000).toFixed(1)} mm)`);
  ok(mDent.gap <= 0.003, `showcase sitter-to-cushion gap <= 3 mm (got ${(mDent.gap * 1000).toFixed(2)} mm)`);

  evalFrame(stillFrames.departureWalk);
  root.updateMatrixWorld(true);
  const mReb = measureSeatContact(visitor, visitor.pose, sofa);
  ok(mReb.dentDepth <= 0.002, `showcase cushion rebounds cleanly on departure (got ${(mReb.dentDepth * 1000).toFixed(2)} mm)`);

  // 3-order bit-exact seek parity on showcase visit + cushion + clothes
  const showcaseSamples = Object.values(stillFrames).map((f) => Math.min(visitPlan.duration, f / fps));
  assertThreeOrderSeekParity(visitPlan, sofa, showcaseSamples, 'showcase_960f', visitor);

  console.log(`  Showcase 960f exact PASS: dur=${visitPlan.duration.toFixed(2)}s, hdg=${kin.maxHeadingDegS.toFixed(1)} deg/s, jmp=${kin.maxBoundaryJumpMm.toFixed(3)} mm, dent=${(mDent.dentDepth * 1000).toFixed(1)} mm -> ${(mReb.dentDepth * 1000).toFixed(2)} mm`);
}

// ── CLI Runner ───────────────────────────────────────────────────────────────

const { values: args } = parseArgs({
  options: { part: { type: 'string' } },
  strict: false,
});

const partTokens = args.part ? String(args.part).split('/') : null;
const selectedPart = partTokens ? Number(partTokens[0]) : null;
const selectedTotal = partTokens && partTokens.length > 1 ? Number(partTokens[1]) : PART_PLAN.total;
if (selectedPart != null && (!Number.isInteger(selectedPart) || selectedPart < 1 || selectedPart > PART_PLAN.total || selectedTotal !== PART_PLAN.total)) {
  throw new RangeError(`--part must be an integer in 1..${PART_PLAN.total} or i/${PART_PLAN.total}`);
}

const t0 = performance.now();
if (!selectedPart || selectedPart === 1) runPart1();
if (!selectedPart || selectedPart === 2) runMatrixGroup(MATRIX_SEATS_A, 'Part 2 (Matrix Group A)');
if (!selectedPart || selectedPart === 3) runMatrixGroup(MATRIX_SEATS_B, 'Part 3 (Matrix Group B)');
if (!selectedPart || selectedPart === 4) runPart4();

console.log(`\nALL SEAT VISIT CHECKS PASSED (${passed} assertions in ${((performance.now() - t0) / 1000).toFixed(1)} s)`);
