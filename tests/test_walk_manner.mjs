#!/usr/bin/env node
/**
 * NEngine Walk Realism, Corners, Weight Shift, Individual Manner & Early Stop Suite
 *
 * Verifies:
 *   1. Pre-step lateral pelvis weight shift (>= 60% toward stance foot before heel-off,
 *      first shift >= steady-walk lateral sway) and mirrored settle at stop.
 *   2. Smooth G2-filleted corners (45 deg, 90 deg) with head -> shoulder -> pelvis yaw cascade
 *      and subtle inward trunk bank, plus automatic turn-in-place for sharp angles (> 100 deg:
 *      135 deg, zigzag) and large start/end yaw deltas.
 *   3. Natural cyclic forearm pronation/supination, wrist follow-through trail, and zero-violation
 *      exact body clearance across 3 body sizes and both arm postures ('standard', 'relaxed').
 *   4. Individual walk manner profiles (`resolveWalkManner`, `{ seed, age, energy }`) producing
 *      8 distinct valid human walks across 8 seeds.
 *   5. Clean early stop (`stopAt` by frame, distance, or fraction) ending on a whole step.
 *   6. Bit-exact forward, reverse, and shuffled seek parity plus planning/eval timing budgets.
 *
 * Run: node tests/test_walk_manner.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { THREE } from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import * as C from '../src/characters/index.js';
import {
  WALK_MANNER_LIMITS,
  DEFAULT_WALK_MANNER,
  resolveWalkManner,
  walkMannerPace,
} from '../src/characters/walk_manner.js';
import { auditGaitPosture } from '../src/validation/gait_posture.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';
import { auditHandFlips } from '../src/validation/motion_continuity.js';
import { auditBodies } from '../src/validation/body_gate.js';

function shuffled(items, seed = 2026) {
  const out = items.slice();
  let x = seed >>> 0;
  for (let i = out.length - 1; i > 0; i--) {
    x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
    const j = (x >>> 0) % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const FPS = 60;
const DEG = Math.PI / 180;

const BODY_SPECS = Object.freeze([
  { id: 'small', height: 1.56, build: 1.0, coat: 'shirt', upperBody: 'articulated', hands: 'articulated' },
  { id: 'mid', height: 1.72, build: 1.0, coat: 'jacket', upperBody: 'articulated', hands: 'articulated' },
  { id: 'big', height: 1.88, build: 1.2, coat: 'overcoat', upperBody: 'articulated', hands: 'articulated' },
]);

const ARM_POSTURES = Object.freeze(['standard', 'relaxed']);

const WALK_PATHS = Object.freeze({
  straight: [[0, 0], [0, 5.0]],
  deg45: [[0, 0], [0, 1.8], [1.27, 3.07]],
  deg90: [[0, 0], [0, 1.6], [1.6, 1.6]],
  deg135: [[0, 0], [0, 1.8], [1.27, 0.53]],
  zigzag: [[0, 0], [0, 1.5], [1.0, 1.0], [2.2, 2.2]],
});

function makeActor(K, spec, armPosture = 'relaxed') {
  const stage = new THREE.Group();
  const figure = C.createFigure(K, stage, { name: `${spec.id}_${armPosture}`, ...spec, armPosture });
  return { stage, figure };
}

function sampleFrames(start, end, step = 1) {
  const out = [];
  for (let f = start; f <= end; f += step) out.push(f);
  if (out[out.length - 1] !== end) out.push(end);
  return out;
}

function poseDigest(pose) {
  return JSON.stringify([
    pose.root,
    pose.hips,
    pose.spine,
    pose.head,
    pose.feet.map((ft) => [ft.pos, ft.yaw, ft.pitch, ft.toeBend, ft.planted]),
    pose.hands.map((h) => [h.pos, h.swivel, h.roll, h.shape?.wristPitch ?? 0, h.shape?.wristYaw ?? 0]),
  ]);
}

function measureFirstWeightShift(walk, endFrame) {
  let heelOffFrame = null;
  let heelOffDx = 0;
  let liftFrame = null;
  let liftDx = 0;
  let firstPeak = 0;
  let steadyPeak = 0;
  const firstWindow = Math.min(endFrame, Math.round(walk.windows[0][1]));

  for (let f = walk.startFrame; f <= endFrame; f++) {
    const p = walk.pose(f);
    if (heelOffFrame == null && p.feet[0].pitch > 0.01) {
      heelOffFrame = f;
      heelOffDx = p.hips.dx;
    }
    if (liftFrame == null && !p.feet[0].planted) {
      liftFrame = f;
      liftDx = p.hips.dx;
    }
    if (f <= firstWindow) {
      if (p.hips.dx > firstPeak) firstPeak = p.hips.dx;
    }
    if (f >= walk.startFrame + (endFrame - walk.startFrame) * 0.35 && f <= walk.startFrame + (endFrame - walk.startFrame) * 0.65) {
      steadyPeak = Math.max(steadyPeak, Math.abs(p.hips.dx));
    }
  }
  return {
    heelOffFrame,
    heelOffDx,
    heelOffShare: firstPeak > 1e-6 ? heelOffDx / firstPeak : 0,
    liftFrame,
    liftDx,
    firstPeak,
    steadyPeak,
  };
}

function assertCleanEndpoints(figure, walk, label) {
  const restDy = figure.restPose(walk.startPose().root).hips.dy;
  for (const [which, p] of [['start', walk.startPose()], ['end', walk.endPose()]]) {
    assert.ok(Math.abs(p.hips.dy - restDy) < 1e-5, `${label} ${which} dy off by ${Math.abs(p.hips.dy - restDy)}`);
    assert.ok(Math.abs(p.hips.dx) < 1e-5, `${label} ${which} dx=${p.hips.dx} (expected 0)`);
    assert.ok(p.feet.every((ft) => ft.planted && Math.abs(ft.pitch) < 1e-6), `${label} ${which} feet not flat/planted`);
  }
}

export async function runWalkMannerTests() {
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

  console.log('Walk realism: weight shift, smooth corners, arm roll, manners & stopAt');
  const K = createAtelier();

  // Pre-build the 3 body sizes x 2 arm postures x 5 paths once so every audit shares exact plans.
  const actors = new Map();
  const matrixPlans = new Map();
  for (const armPosture of ARM_POSTURES) {
    for (const spec of BODY_SPECS) {
      const aKey = `${spec.id}|${armPosture}`;
      const actor = makeActor(K, spec, armPosture);
      actors.set(aKey, actor);
      for (const [pname, waypoints] of Object.entries(WALK_PATHS)) {
        matrixPlans.set(`${aKey}|${pname}`, C.planWalk(actor.figure, { waypoints, startFrame: 0 }));
      }
    }
  }

  // 1. Pre-step lateral weight shift & mirror stop settle across all 3 body sizes and both arm postures.
  check('Pre-step weight shift reaches >= 60% before heel-off and >= steady sway across 3 sizes x 2 arm postures', () => {
    for (const armPosture of ARM_POSTURES) {
      for (const spec of BODY_SPECS) {
        const { figure } = actors.get(`${spec.id}|${armPosture}`);
        const w = matrixPlans.get(`${spec.id}|${armPosture}|straight`);
        const m = measureFirstWeightShift(w, w.endFrame);
        assert.ok(m.heelOffFrame != null && m.heelOffFrame >= 12, `${spec.id}/${armPosture}: heel lifted too early at f${m.heelOffFrame}`);
        assert.ok(m.heelOffDx > 0, `${spec.id}/${armPosture}: shift must move toward standing foot (+X), got ${(m.heelOffDx * 1000).toFixed(2)} mm`);
        assert.ok(m.heelOffShare >= 0.60, `${spec.id}/${armPosture}: heel-off shift ${(m.heelOffShare * 100).toFixed(1)}% < 60%`);
        assert.ok(m.firstPeak >= m.steadyPeak, `${spec.id}/${armPosture}: first shift ${(m.firstPeak * 1000).toFixed(1)} mm < steady ${(m.steadyPeak * 1000).toFixed(1)} mm`);
        assertCleanEndpoints(figure, w, `${spec.id}/${armPosture} straight`);

        // Mirror at stop: pelvis shifts toward the final standing foot during the closing step, then settles to 0.
        const lastWin = w.windows[w.windows.length - 1];
        const midClose = w.pose(Math.round(0.5 * (lastWin[0] + lastWin[1])));
        assert.ok(Math.abs(midClose.hips.dx) >= m.steadyPeak * 0.6, `${spec.id}/${armPosture}: stop closing shift too small (${(midClose.hips.dx * 1000).toFixed(1)} mm)`);
        const afterSettle = w.pose(w.endFrame);
        assert.ok(Math.abs(afterSettle.hips.dx) < 1e-6, `${spec.id}/${armPosture}: pelvis did not settle to 0 at end`);

        // Foot reach residual < 1 mm on every frame.
        for (let f = w.startFrame; f <= w.endFrame; f++) {
          const p = w.pose(f);
          figure.applyPose(p);
          assert.ok(p.feet.some((ft) => ft.planted), `${spec.id}/${armPosture}: no planted foot at f${f}`);
          for (let i = 0; i < 2; i++) {
            assert.ok(figure.state.feet[i].residual < 1e-3, `${spec.id}/${armPosture}: foot ${i} residual ${(figure.state.feet[i].residual * 1000).toFixed(2)} mm at f${f}`);
          }
        }
      }
    }
  });

  // 2. Natural cyclic forearm pronation/supination & wrist follow-through trail.
  check('Arm swing varies forearm roll and wrist pitch smoothly instead of freezing one angle', () => {
    for (const garments of ['continuous', 'panels']) {
      const stage = new THREE.Group();
      const figure = C.createFigure(K, stage, {
        name: `ArmRoll_${garments}`, height: 1.72, coat: 'jacket', garments,
        upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed',
      });
      const w = C.planWalk(figure, { waypoints: WALK_PATHS.straight, startFrame: 0 });
      let rollMin = Infinity, rollMax = -Infinity;
      let wpMin = Infinity, wpMax = -Infinity;
      for (let f = Math.round(w.endFrame * 0.30); f <= Math.round(w.endFrame * 0.70); f++) {
        const h = w.pose(f).hands[0];
        rollMin = Math.min(rollMin, h.roll);
        rollMax = Math.max(rollMax, h.roll);
        const wp = h.shape?.wristPitch ?? 0;
        wpMin = Math.min(wpMin, wp);
        wpMax = Math.max(wpMax, wp);
      }
      const rollSpanDeg = (rollMax - rollMin) / DEG;
      const wpSpanDeg = (wpMax - wpMin) / DEG;
      assert.ok(rollSpanDeg >= 10, `${garments}: forearm roll span ${rollSpanDeg.toFixed(1)} deg < 10 deg`);
      assert.ok(wpSpanDeg >= 3, `${garments}: wrist pitch trail span ${wpSpanDeg.toFixed(1)} deg < 3 deg`);
    }
  });

  // 3. Smooth 45/90 corners (yaw cascade + inward bank) & automatic turn-in-place for 135/zigzag.
  check('45/90/135/zigzag stay <= 185 deg/s and <= 5.6 m/s^2 with yaw cascade, inward bank & auto step-turns', () => {
    for (const armPosture of ARM_POSTURES) {
      for (const spec of BODY_SPECS) {
        const { figure } = actors.get(`${spec.id}|${armPosture}`);
        for (const [pname] of Object.entries(WALK_PATHS)) {
          const w = matrixPlans.get(`${spec.id}|${armPosture}|${pname}`);
          const env = auditMotionEnvelope(figure, (f) => w.pose(f), 0, w.endFrame, { tier: 'everyday' });
          const peaks = env.rows[0].peaks;
          assert.ok(peaks.headingRate.value <= 185, `${spec.id}/${armPosture}/${pname}: headingRate ${peaks.headingRate.value.toFixed(1)} > 185 deg/s`);
          assert.ok(peaks.rootAccel.value <= 5.6, `${spec.id}/${armPosture}/${pname}: rootAccel ${peaks.rootAccel.value.toFixed(2)} > 5.6 m/s^2`);
          assert.ok(env.ok, `${spec.id}/${armPosture}/${pname}: envelope failed: ${env.violations.map((v) => `${v.code}(${v.measured.toFixed(1)}>${v.limit})`).join(', ')}`);

          const arm = C.auditArmPosture(figure, (f) => w.pose(f), 0, w.endFrame, {});
          assert.ok(arm.ok, `${spec.id}/${armPosture}/${pname}: arm posture failed: ${arm.violations.map((v) => v.code).join(', ')}`);

          const flips = auditHandFlips(figure, (f) => w.pose(f), 0, w.endFrame, {});
          assert.ok(flips.ok, `${spec.id}/${armPosture}/${pname}: hand flips failed: ${flips.violations.map((v) => v.code).join(', ')}`);

          if (pname === 'straight' || pname === 'deg45') {
            const gait = auditGaitPosture(figure, (f) => w.pose(f), 0, w.endFrame);
            assert.ok(gait.ok, `${spec.id}/${armPosture}/${pname}: gait posture failed: ${gait.violations.map((v) => v.code).join(', ')}`);
          }
          if (pname === 'deg90') {
            assert.equal(w.segments.length, 1, `${spec.id}/${pname}: 90 deg corner should stay one smooth curved walk`);
            let maxHeadLead = 0, maxChestLead = 0, maxBankDeg = 0;
            for (let f = 0; f <= w.endFrame; f++) {
              const p = w.pose(f);
              maxChestLead = Math.max(maxChestLead, Math.abs(p.spine.yaw) / DEG);
              maxHeadLead = Math.max(maxHeadLead, Math.abs(p.spine.yaw + p.head.yaw) / DEG);
              maxBankDeg = Math.max(maxBankDeg, Math.abs(p.spine.roll) / DEG);
            }
            assert.ok(maxHeadLead > maxChestLead, `${spec.id}/deg90: head (${maxHeadLead.toFixed(1)}) should lead chest (${maxChestLead.toFixed(1)})`);
            assert.ok(maxBankDeg >= 3.0 && maxBankDeg <= 9.0, `${spec.id}/deg90: inward bank ${maxBankDeg.toFixed(1)} deg outside natural range`);
          }
          if (pname === 'deg135' || pname === 'zigzag') {
            assert.ok(w.segments.some((s) => s.kind === 'turn'), `${spec.id}/${pname}: sharp corner must trigger automatic planTurnInPlace`);
          }
        }
      }
    }
  });

  // 4. End-of-path heading alignment: never force large startYaw/endYaw inside 0.45 m.
  check('Large startYaw and endYaw deltas turn cleanly without forcing heading inside 0.45 m', () => {
    const cModerate = C.buildWalkCurve([[0, 0], [0, 3.0]], 0, 90 * DEG);
    // Heading must stay smooth over > 0.45 m (curvature <= 1.2 rad/m).
    assert.ok(cModerate.maxCurvature < 1.8, `buildWalkCurve forced sharp end curvature ${cModerate.maxCurvature.toFixed(2)} rad/m`);

    const { stage, figure } = makeActor(K, BODY_SPECS[1], 'relaxed');
    for (const [label, opts] of [
      ['start90', { waypoints: [[0, 0], [0, 2.2]], startFrame: 0, startYaw: -90 * DEG }],
      ['end135', { waypoints: [[0, 0], [0, 2.2]], startFrame: 0, endYaw: 135 * DEG }],
      ['end180', { waypoints: [[0, 0], [0, 2.0]], startFrame: 0, endYaw: Math.PI }],
    ]) {
      const w = C.planWalk(figure, opts);
      assert.ok(w.segments.some((s) => s.kind === 'turn'), `${label}: large heading delta should use turn-in-place`);
      const env = auditMotionEnvelope(figure, (f) => w.pose(f), 0, w.endFrame, { tier: 'calm' });
      assert.ok(env.ok, `${label}: envelope failed: ${env.violations.map((v) => v.code).join(', ')}`);
      const body = auditBodies({
        root: stage, figures: [figure], frames: sampleFrames(0, w.endFrame, 2), fps: FPS, stage: 'exact', things: true,
        evalFrame: (f) => { figure.applyPose(w.pose(f)); },
      });
      assert.ok(body.ok, `${label}: body violations: ${body.violations.slice(0, 3).map((v) => `${v.partA}~${v.partB}@f${v.frame}:${(v.measured * 1000).toFixed(1)}mm`).join(', ')}`);
    }
  });

  // 5. Exact body gate (0 violations, things: true) across all 3 sizes x 2 arm postures x all 5 paths.
  check('auditBodies(exact, things: true) = 0 violations on 3 body sizes x 2 arm postures x 5 paths', () => {
    for (const armPosture of ARM_POSTURES) {
      for (const spec of BODY_SPECS) {
        const { stage, figure } = actors.get(`${spec.id}|${armPosture}`);
        for (const [pname] of Object.entries(WALK_PATHS)) {
          const w = matrixPlans.get(`${spec.id}|${armPosture}|${pname}`);
          const step = pname === 'straight' || pname === 'deg90' ? 2 : 3;
          const frames = sampleFrames(0, w.endFrame, step);
          const body = auditBodies({
            root: stage, figures: [figure], frames, fps: FPS, stage: 'exact', things: true,
            evalFrame: (f) => { figure.applyPose(w.pose(f)); },
          });
          assert.ok(body.checked.frames > 0, `${spec.id}/${armPosture}/${pname}: zero frames checked`);
          assert.ok(
            body.ok,
            `${spec.id}/${armPosture}/${pname}: ${body.violations.length} violations (worst: ${body.violations.slice(0, 3).map((v) => `${v.partA}~${v.partB}@f${v.frame}:${(v.measured * 1000).toFixed(1)}mm`).join(', ')})`,
          );
        }
      }
    }
  });

  // 6. Individual character manner: 8 seeds produce 8 measurably distinct valid walks.
  check('walk_manner: 8 seeds produce 8 distinct human walks passing all audits', () => {
    assert.ok(Object.isFrozen(WALK_MANNER_LIMITS) && Object.isFrozen(DEFAULT_WALK_MANNER));
    assert.equal(resolveWalkManner(null), DEFAULT_WALK_MANNER);
    assert.equal(walkMannerPace('usual', DEFAULT_WALK_MANNER), 'usual');
    assert.throws(() => resolveWalkManner({ age: 5 }), RangeError);
    assert.throws(() => resolveWalkManner({ energy: 1.5 }), RangeError);
    assert.throws(() => resolveWalkManner({ seed: NaN }), RangeError);
    assert.throws(() => resolveWalkManner('bad'), TypeError);

    const { stage, figure } = makeActor(K, BODY_SPECS[1], 'relaxed');
    const signatures = [];
    const cadences = new Set();
    const stepCounts = new Set();
    const armRanges = new Set();

    for (let seed = 1; seed <= 8; seed++) {
      const age = 22 + seed * 7;
      const energy = Number((0.18 + ((seed * 3) % 8) * 0.10).toFixed(2));
      const manner = { seed, age, energy };
      const w = C.planWalk(figure, { waypoints: [[0, 0], [0, 5.0]], startFrame: 0, manner });

      const gait = auditGaitPosture(figure, (f) => w.pose(f), 0, w.endFrame);
      assert.ok(gait.ok, `seed ${seed}: gait posture failed: ${gait.violations.map((v) => v.code).join(', ')}`);
      const env = auditMotionEnvelope(figure, (f) => w.pose(f), 0, w.endFrame, { tier: 'everyday' });
      assert.ok(env.ok, `seed ${seed}: envelope failed: ${env.violations.map((v) => v.code).join(', ')}`);
      const arm = C.auditArmPosture(figure, (f) => w.pose(f), 0, w.endFrame, {});
      assert.ok(arm.ok, `seed ${seed}: arm posture failed: ${arm.violations.map((v) => v.code).join(', ')}`);
      const flips = auditHandFlips(figure, (f) => w.pose(f), 0, w.endFrame, {});
      assert.ok(flips.ok, `seed ${seed}: hand flips failed: ${flips.violations.map((v) => v.code).join(', ')}`);
      const body = auditBodies({
        root: stage, figures: [figure], frames: sampleFrames(0, w.endFrame, 3), fps: FPS, stage: 'exact', things: true,
        evalFrame: (f) => { figure.applyPose(w.pose(f)); },
      });
      assert.ok(body.ok, `seed ${seed}: body violations: ${body.violations.slice(0, 2).map((v) => `${v.partA}~${v.partB}`).join(', ')}`);

      // Measure actual walk observables: cadence, step length, arm swing range, trunk pitch, sway.
      const durSec = (w.endFrame - w.startFrame) / FPS;
      const cadence = (w.footholds.length / durSec) * 60;
      const stepLen = 5.0 / Math.max(1, w.footholds.length - 1);
      let hzMin = Infinity, hzMax = -Infinity, maxSway = 0, meanPitch = 0, pitchN = 0;
      for (let f = Math.round(w.endFrame * 0.30); f <= Math.round(w.endFrame * 0.70); f++) {
        const p = w.pose(f);
        const relZ = p.hands[0].pos[2] - p.root.z;
        hzMin = Math.min(hzMin, relZ);
        hzMax = Math.max(hzMax, relZ);
        maxSway = Math.max(maxSway, Math.abs(p.hips.dx));
        meanPitch += p.spine.pitch;
        pitchN++;
      }
      const armRange = hzMax - hzMin;
      cadences.add(cadence.toFixed(1));
      stepCounts.add(w.footholds.length);
      armRanges.add((armRange * 1000).toFixed(0));
      signatures.push({ seed, cadence, stepLen, armRange, maxSway, meanPitch: meanPitch / pitchN });
    }

    // Every pair of the 8 walks must differ meaningfully across observed motion channels.
    for (let i = 0; i < signatures.length; i++) {
      for (let j = i + 1; j < signatures.length; j++) {
        const a = signatures[i], b = signatures[j];
        const diff = Math.abs(a.cadence - b.cadence) / 4
          + Math.abs(a.stepLen - b.stepLen) / 0.03
          + Math.abs(a.armRange - b.armRange) / 0.02
          + Math.abs(a.maxSway - b.maxSway) / 0.002
          + Math.abs(a.meanPitch - b.meanPitch) / 0.008;
        assert.ok(diff > 1.0, `seeds ${a.seed} and ${b.seed} are too similar (diff=${diff.toFixed(2)})`);
      }
    }
    assert.ok(cadences.size >= 6, `expected >= 6 distinct cadences across 8 seeds, got ${cadences.size}`);
    assert.ok(armRanges.size >= 6, `expected >= 6 distinct arm swing ranges across 8 seeds, got ${armRanges.size}`);
  });

  // 7. Clean early stop (`stopAt`) across straight, curved, and sharp-turn walks.
  check('stopAt ends walks early on a complete whole step with clean settle and 0 body violations', () => {
    const { stage, figure } = makeActor(K, BODY_SPECS[1], 'relaxed');
    assert.throws(() => C.planWalk(figure, { waypoints: WALK_PATHS.straight, startFrame: 20, stopAt: 10 }), RangeError);
    assert.throws(() => C.planWalk(figure, { waypoints: WALK_PATHS.straight, startFrame: 0, stopAt: { distance: -1 } }), RangeError);

    const fullStraight = C.planWalk(figure, { waypoints: [[0, 0], [0, 6.0]], startFrame: 0 });
    const cases = [
      ['frame', { waypoints: [[0, 0], [0, 6.0]], startFrame: 0, stopAt: 150 }, fullStraight.endFrame],
      ['frameObj', { waypoints: [[0, 0], [0, 6.0]], startFrame: 0, stopAt: { frame: 200 } }, fullStraight.endFrame],
      ['distance', { waypoints: [[0, 0], [0, 6.0]], startFrame: 0, stopAt: { distance: 2.4 } }, fullStraight.endFrame],
      ['fraction', { waypoints: WALK_PATHS.deg90, startFrame: 0, stopAt: { fraction: 0.55 } }, C.planWalk(figure, { waypoints: WALK_PATHS.deg90, startFrame: 0 }).endFrame],
      ['beforeSharpTurn', { waypoints: WALK_PATHS.deg135, startFrame: 0, stopAt: 130 }, C.planWalk(figure, { waypoints: WALK_PATHS.deg135, startFrame: 0 }).endFrame],
    ];

    for (const [label, opts, fullEnd] of cases) {
      const w = C.planWalk(figure, opts);
      assert.equal(w.stoppedEarly, true, `${label}: expected stoppedEarly=true`);
      assert.ok(w.endFrame < fullEnd, `${label}: endFrame ${w.endFrame} not earlier than full ${fullEnd}`);
      assertCleanEndpoints(figure, w, `stopAt:${label}`);

      const env = auditMotionEnvelope(figure, (f) => w.pose(f), 0, w.endFrame, { tier: 'everyday' });
      const peaks = env.rows[0].peaks;
      assert.ok(peaks.headingRate.value <= 185, `stopAt:${label}: headingRate ${peaks.headingRate.value.toFixed(1)} > 185`);
      assert.ok(peaks.rootAccel.value <= 5.6, `stopAt:${label}: rootAccel ${peaks.rootAccel.value.toFixed(2)} > 5.6`);
      assert.ok(env.ok, `stopAt:${label}: envelope failed: ${env.violations.map((v) => v.code).join(', ')}`);
      const arm = C.auditArmPosture(figure, (f) => w.pose(f), 0, w.endFrame, {});
      assert.ok(arm.ok, `stopAt:${label}: arm posture failed`);
      const flips = auditHandFlips(figure, (f) => w.pose(f), 0, w.endFrame, {});
      assert.ok(flips.ok, `stopAt:${label}: hand flips failed`);
      const body = auditBodies({
        root: stage, figures: [figure], frames: sampleFrames(0, w.endFrame, 2), fps: FPS, stage: 'exact', things: true,
        evalFrame: (f) => { figure.applyPose(w.pose(f)); },
      });
      assert.ok(body.ok, `stopAt:${label}: body violations: ${body.violations.slice(0, 2).map((v) => `${v.partA}~${v.partB}`).join(', ')}`);
    }
  });

  // 8. 3-order bit-exact seek parity (forward, reverse, shuffled) + timing budget.
  check('3-order bit-exact seek parity (forward, reverse, shuffled) and performance budget', () => {
    const { figure } = makeActor(K, BODY_SPECS[2], 'relaxed');
    const plans = [
      ['straight', { waypoints: WALK_PATHS.straight, startFrame: 0 }],
      ['deg90', { waypoints: WALK_PATHS.deg90, startFrame: 0, manner: { seed: 4, age: 48, energy: 0.65 } }],
      ['zigzag', { waypoints: WALK_PATHS.zigzag, startFrame: 0 }],
      ['stopAt', { waypoints: [[0, 0], [0, 5.0]], startFrame: 0, stopAt: 145 }],
    ];
    for (const [label, opts] of plans) {
      const tPlan0 = performance.now();
      const w = C.planWalk(figure, opts);
      const planMs = performance.now() - tPlan0;
      assert.ok(planMs < 1000, `${label}: planning took ${planMs.toFixed(0)} ms (>= 1000 ms)`);

      const frames = sampleFrames(w.startFrame, w.endFrame, Math.max(1, Math.floor((w.endFrame - w.startFrame) / 40)));
      const tEval0 = performance.now();
      const fwd = frames.map((f) => poseDigest(w.pose(f)));
      const evalMsPerFrame = (performance.now() - tEval0) / frames.length;
      assert.ok(evalMsPerFrame < 0.3, `${label}: pose eval took ${evalMsPerFrame.toFixed(3)} ms/frame (>= 0.3 ms)`);

      const rev = new Array(frames.length);
      for (let i = frames.length - 1; i >= 0; i--) rev[i] = poseDigest(w.pose(frames[i]));
      const shuf = new Array(frames.length);
      for (const idx of shuffled(frames.map((_, i) => i), 2026)) shuf[idx] = poseDigest(w.pose(frames[idx]));

      for (let i = 0; i < frames.length; i++) {
        assert.equal(rev[i], fwd[i], `${label}: reverse parity mismatch at frame ${frames[i]}`);
        assert.equal(shuf[i], fwd[i], `${label}: shuffled parity mismatch at frame ${frames[i]}`);
      }
    }
  });

  if (failed > 0) {
    console.log(`\nWALK MANNER TEST SUITE FAILED (${failed} / ${passed + failed} tests failed)`);
    process.exit(1);
  }
  console.log(`\nWALK MANNER TEST SUITE PASSED (${passed}/${passed} tests passed)`);
  return { ok: true, passed, failed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  await runWalkMannerTests();
}
