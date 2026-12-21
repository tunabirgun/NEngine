#!/usr/bin/env node
/**
 * NEngine Smooth Character Transitions — Comprehensive 3-Height Verification Suite
 *
 * Tests `src/characters/pose_schema.js` and `src/characters/transitions.js` across
 * 3 figure heights (1.52 m, 1.72 m, 1.92 m):
 *   1. `pose_schema` round-trip & `materializeSpineDistribution` bit-exact legacy match
 *   2. `blendPoseSmart`: +/-pi shortest-arc wrap, cephalocaudal lead, one-sided
 *      `spineDistribution` & `hand.floor` continuity, near-aligned foot pinning,
 *      and 0.28 m relocating foot `stance_transfer` stepping
 *   3. `evalInertialTransition`: zero overshoot on x0*v0 < 0, C1 velocity continuity
 *      on x0 = 0 & v0 != 0, and unit-norm quaternion inertialization
 *   4. `createTransitionGraph` Scenarios A, B (`autoBridge: true`), and C — all
 *      passing `measureTransitionSmoothness` (`ok === true`) across all 3 heights
 *   5. Negative controls: legacy `blendPose` vs `blendPoseSmart` contrast, hard cut
 *      vs `evalInertialTransition` (>= 5x lower jerk), and synthetic fault injection
 *      catching `FOOT_SKATE`, `ARM_SPEED`, and `ELBOW_BELOW_FLOOR` at exact frames
 *   6. 3-order Forward / Reverse / LCG-1729 Shuffled bit-exact 64-bit FNV-1a seek parity
 *
 * Run: node tests/test_transitions.mjs
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import * as T from '../src/core/three.js';
import { createAtelier } from '../src/core/atelier.js';
import { clamp, lerp, wrapAngle, glide, pi } from '../src/core/math.js';
import { distributeSpine } from '../src/kinematics/index.js';
import {
  RIG,
  HAND_PRESETS,
  createFigure,
  blendPose,
} from '../src/characters/figures.js';
import {
  poseIdle,
  planWalk,
  poseStepTurn,
  poseGestureExplain,
  poseLeanRail,
  rootPoint,
} from '../src/characters/motions.js';
import {
  POSE_SCALAR_PATHS,
  POSE_ANGLE_PATHS,
  LEGACY_SPINE_WEIGHTS,
  createPoseBuffer,
  clonePoseInto,
  clonePoseFull,
  materializeSpineDistribution,
} from '../src/characters/pose_schema.js';
import {
  MOTION_TYPES,
  TRANSITION_PROFILES,
  MOTION_TRANSITION_MATRIX,
  resolveTransitionProfile,
  blendPoseSmart,
  evalInertialTransition,
  createTransitionGraph,
  planTransition,
  poseTransition,
  measureTransitionSmoothness,
} from '../src/characters/transitions.js';
import {
  shuffled,
  computeSceneSignature,
} from '../src/validation/physics_audit.js';

const HEIGHTS = [1.52, 1.72, 1.92];
const FPS = 60;

function makeRig(height) {
  const scene = new T.Scene();
  const stage = new T.Group();
  stage.name = `stage_${height}`;
  scene.add(stage);
  const K = createAtelier();
  const figure = createFigure(K, stage, { name: `fig_${height}`, height });
  return { scene, stage, K, figure };
}

function buildReachPose(figure, base) {
  const s = figure.dims.scale;
  const r = base.root;
  const p = clonePoseFull(base);
  p.spine.pitch = 0.08;
  p.spine.yaw = -0.06;
  p.head.pitch = 0.04;
  p.head.yaw = -0.08;
  p.spineDistribution = distributeSpine(p.spine.pitch, p.spine.yaw, 0, { gazeStabilize: 0.4 });
  p.hands[0] = {
    ...p.hands[0],
    pos: rootPoint(r, -0.16 * figure.build * s, base.hips.dy + 0.14 * s, 0.42 * s),
    swivel: -0.58,
    roll: 0.15,
    shape: HAND_PRESETS.cup_cradle,
  };
  return p;
}

function buildDrinkPose(figure, base) {
  const s = figure.dims.scale;
  const r = base.root;
  const p = clonePoseFull(base);
  p.spine.pitch = 0.03;
  p.head.pitch = -0.09;
  p.spineDistribution = distributeSpine(p.spine.pitch, 0, 0, { gazeStabilize: 0.3 });
  const qCup = new T.Quaternion().setFromEuler(new T.Euler(-0.35, r.yaw, 0.08, 'YXZ')).toArray();
  p.hands[0] = {
    ...p.hands[0],
    pos: rootPoint(r, -0.05 * s, base.hips.dy + 0.50 * s, 0.22 * s),
    quat: qCup,
    hold: 0.85,
    swivel: -0.62,
    roll: 0.25,
    shape: HAND_PRESETS.cup_cradle,
  };
  return p;
}

export async function runTransitionTests() {
  let passed = 0;
  let failed = 0;

  const runCheck = (name, fn) => {
    try {
      fn();
      passed++;
      console.log(`  [PASS] ${name}`);
    } catch (err) {
      failed++;
      console.error(`  [FAIL] ${name}`);
      console.error(`         ${err && err.stack ? err.stack : err}`);
    }
  };

  console.log('\n=== NEngine Smooth Transitions Verification Suite (3 Heights: 1.52 m, 1.72 m, 1.92 m) ===\n');

  // ── 1. pose_schema Round-Trip & Legacy Spine Materialization ───────────────
  console.log('1. pose_schema round-trip & materializeSpineDistribution:');

  runCheck('POSE_SCALAR_PATHS & POSE_ANGLE_PATHS are frozen and cover full contract', () => {
    assert.ok(Object.isFrozen(POSE_SCALAR_PATHS));
    assert.ok(Object.isFrozen(POSE_ANGLE_PATHS));
    assert.ok(Object.isFrozen(LEGACY_SPINE_WEIGHTS));
    const scalarNames = new Set(POSE_SCALAR_PATHS.map((d) => d.path));
    const angleNames = new Set(POSE_ANGLE_PATHS.map((d) => d.path));
    for (const req of [
      'root.x', 'root.y', 'root.z',
      'hips.dx', 'hips.dy', 'hips.dz',
      'chestLift', 'shoulderBreath',
      'shoulders.0.elev', 'shoulders.1.protract',
      'garmentLag.trailPitch',
      'feet.0.pos.0', 'feet.0.toeBend', 'feet.0.anklePos.1',
      'hands.0.pos.0', 'hands.0.hold', 'hands.0.swivel', 'hands.0.floor', 'hands.0.softZone',
    ]) {
      assert.ok(scalarNames.has(req), `Missing scalar path: ${req}`);
    }
    for (const req of [
      'root.yaw', 'hips.pitch', 'hips.yaw', 'hips.roll',
      'spine.pitch', 'spine.yaw', 'spine.roll',
      'spineDistribution.lumbar.pitch', 'spineDistribution.thoracic.yaw', 'spineDistribution.cervical.roll',
      'head.pitch', 'head.yaw', 'head.roll',
      'feet.0.yaw', 'feet.0.pitch', 'hands.0.roll',
    ]) {
      assert.ok(angleNames.has(req), `Missing angle path: ${req}`);
    }
  });

  for (const height of HEIGHTS) {
    runCheck(`pose_schema full round-trip & isolation (${height} m)`, () => {
      const { figure } = makeRig(height);
      const src = figure.restPose({ x: 0.4, y: 0.0, z: -0.3, yaw: 0.7 });
      src.shoulderBreath = 0.012;
      src.shoulders = [{ elev: 0.018, protract: 0.025 }, { elev: -0.008, protract: 0.014 }];
      src.wristLocked = true;
      src.gripTargets = [{ hand: 0, obj: { name: 'pen' }, anchor: { name: 'grip' }, offset: [0.01, 0.02, 0.03] }];
      src.garmentLag = { trailPitch: 0.11, lateralWhip: -0.05 };
      src.feet[0].anklePos = [0.22, 0.095, -0.31];
      src.feet[0].rocker = 3;
      src.feet[1].anklePos = [0.45, 0.098, -0.28];
      src.feet[1].rocker = 1;
      src.hands[0].softZone = 0.04;
      src.hands[0].grip = { hand: 0, obj: { name: 'pen' }, anchor: { name: 'grip' }, localPoint: [0, 0.01, 0] };
      src.hands[0].quat = [0, 0.3826834, 0, 0.9238795];
      src.hands[0].hold = 0.9;
      src.hands[1].floor = 0.76;

      const full = clonePoseFull(src);
      assert.equal(full.shoulderBreath, 0.012);
      assert.deepEqual(full.shoulders, src.shoulders);
      assert.equal(full.wristLocked, true);
      assert.equal(full.gripTargets.length, 1);
      assert.deepEqual(full.gripTargets[0].offset, [0.01, 0.02, 0.03]);
      assert.deepEqual(full.feet[0].anklePos, [0.22, 0.095, -0.31]);
      assert.equal(full.feet[0].rocker, 3);
      assert.equal(full.feet[1].rocker, 1);
      assert.equal(full.hands[0].softZone, 0.04);
      assert.deepEqual(full.hands[0].grip.localPoint, [0, 0.01, 0]);
      assert.equal(full.hands[1].floor, 0.76);

      // Mutate clone and confirm zero aliasing with source
      full.shoulders[0].elev = 99;
      full.feet[0].anklePos[0] = 99;
      full.hands[0].quat[0] = 99;
      full.gripTargets[0].offset[0] = 99;
      assert.equal(src.shoulders[0].elev, 0.018);
      assert.equal(src.feet[0].anklePos[0], 0.22);
      assert.equal(src.hands[0].quat[0], 0);
      assert.equal(src.gripTargets[0].offset[0], 0.01);

      // Reusable pose buffer zero-GC round-trip
      const buf = createPoseBuffer();
      const firstFeetRef = buf.feet[0].pos;
      clonePoseInto(buf, src);
      assert.equal(buf.feet[0].pos, firstFeetRef, 'clonePoseInto must reuse pre-allocated foot pos buffer');
      assert.equal(buf.shoulderBreath, 0.012);
      assert.equal(buf.hands[0].softZone, 0.04);
      assert.equal(buf.feet[0].rocker, 3);
    });

    runCheck(`materializeSpineDistribution matches figures.js legacy rotations bit-identically (${height} m)`, () => {
      const { figure } = makeRig(height);
      const pNull = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0.2 });
      pNull.spine = { pitch: 0.28, yaw: 0.95, roll: -0.14 }; // triggers lumbar +/-8 deg cap & overflow!
      pNull.head = { pitch: -0.12, yaw: 0.15, roll: 0.05 };
      pNull.spineDistribution = null;

      figure.applyPose(pNull);
      const refL = figure.lumbar.rotation.toArray();
      const refT = figure.thoracic.rotation.toArray();
      const refC = figure.cervical.rotation.toArray();
      const refH = figure.head.rotation.toArray();

      const pMat = clonePoseFull(pNull);
      pMat.spineDistribution = materializeSpineDistribution(pNull);
      figure.applyPose(pMat);

      for (let k = 0; k < 3; k++) {
        assert.ok(Math.abs(figure.lumbar.rotation.toArray()[k] - refL[k]) < 1e-12, `lumbar mismatch axis ${k}`);
        assert.ok(Math.abs(figure.thoracic.rotation.toArray()[k] - refT[k]) < 1e-12, `thoracic mismatch axis ${k}`);
        assert.ok(Math.abs(figure.cervical.rotation.toArray()[k] - refC[k]) < 1e-12, `cervical mismatch axis ${k}`);
        assert.ok(Math.abs(figure.head.rotation.toArray()[k] - refH[k]) < 1e-12, `head mismatch axis ${k}`);
      }
    });
  }

  // ── 2. blendPoseSmart Verification Across 3 Heights ──────────────────────
  console.log('\n2. blendPoseSmart (+/-pi wrap, cephalocaudal lead, one-sided fields, foot locking & stepping):');

  for (const height of HEIGHTS) {
    runCheck(`blendPoseSmart +/-pi shortest-arc wrap (${height} m)`, () => {
      const { figure } = makeRig(height);
      const a = figure.restPose({ x: 0, y: 0, z: 0, yaw: pi - 0.08 });
      const b = figure.restPose({ x: 0, y: 0, z: 0, yaw: -pi + 0.08 });
      a.head.yaw = pi - 0.10;
      b.head.yaw = -pi + 0.10;
      a.hands[0].roll = pi - 0.12;
      b.hands[0].roll = -pi + 0.12;

      const mid = blendPoseSmart(a, b, 0.5, { figure, stagger: false });
      assert.ok(Math.abs(Math.abs(wrapAngle(mid.root.yaw)) - pi) < 0.05, `root.yaw wrapped wrong way: ${mid.root.yaw}`);
      assert.ok(Math.abs(Math.abs(wrapAngle(mid.head.yaw)) - pi) < 0.05, `head.yaw wrapped wrong way: ${mid.head.yaw}`);
      assert.ok(Math.abs(Math.abs(wrapAngle(mid.hands[0].roll)) - pi) < 0.05, `hands[0].roll wrapped wrong way: ${mid.hands[0].roll}`);
    });

    runCheck(`blendPoseSmart cephalocaudal lead: headProgress > spineProgress > armsProgress (${height} m)`, () => {
      const { figure } = makeRig(height);
      const s = figure.dims.scale;
      const a = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const b = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      b.head.yaw = 0.6;
      b.spine.yaw = 0.4;
      b.hands[0].pos = [a.hands[0].pos[0], a.hands[0].pos[1] + 0.30 * s, a.hands[0].pos[2] + 0.25 * s];

      for (const u of [0.25, 0.40, 0.55]) {
        const p = blendPoseSmart(a, b, u, { figure });
        const headProgress = (p.head.yaw - a.head.yaw) / (b.head.yaw - a.head.yaw);
        const spineProgress = (p.spine.yaw - a.spine.yaw) / (b.spine.yaw - a.spine.yaw);
        const armsProgress = (p.hands[0].pos[1] - a.hands[0].pos[1]) / (b.hands[0].pos[1] - a.hands[0].pos[1]);
        assert.ok(
          headProgress > spineProgress && spineProgress > armsProgress,
          `Expected head (${headProgress.toFixed(3)}) > spine (${spineProgress.toFixed(3)}) > arms (${armsProgress.toFixed(3)}) at u=${u}`,
        );
      }
    });

    runCheck(`blendPoseSmart one-sided spineDistribution & hand.floor continuity (${height} m)`, () => {
      const { figure } = makeRig(height);
      const s = figure.dims.scale;
      const a = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      a.spine = { pitch: 0.14, yaw: 0.18, roll: 0 };
      a.spineDistribution = null;
      a.hands[0].floor = null;
      a.hands[1].floor = null;

      const railY = 0.95 * s;
      const b = poseLeanRail(figure, a, { railPos: [0, railY, 0.36 * s], railY, weight: 1, t: 0 });
      b.spineDistribution = distributeSpine(b.spine.pitch, 0.24, 0.04, { gazeStabilize: 0.65 });

      const frames = 54; // 0.90 s
      const resIn = measureTransitionSmoothness(
        figure,
        (f) => {
          if (f < 5) return a;
          if (f > 5 + frames) return b;
          return blendPoseSmart(a, b, (f - 5) / frames, { figure, duration: frames / FPS });
        },
        0,
        frames + 10,
      );
      assert.ok(
        resIn.ok,
        `Fade-in failed (${height}m): ${JSON.stringify(resIn.violations)} metrics=${JSON.stringify(resIn.metrics)}`,
      );
      assert.ok(resIn.metrics.armDegPerFrame <= 4.0);
      assert.ok(resIn.metrics.elbowDipMm <= 4.0);

      // Symmetric fade-out (floor != null -> null, spineDistribution != null -> null)
      const resOut = measureTransitionSmoothness(
        figure,
        (f) => {
          if (f < 5) return b;
          if (f > 5 + frames) return a;
          return blendPoseSmart(b, a, (f - 5) / frames, { figure, duration: frames / FPS });
        },
        0,
        frames + 10,
      );
      assert.ok(
        resOut.ok,
        `Fade-out failed (${height}m): ${JSON.stringify(resOut.violations)} metrics=${JSON.stringify(resOut.metrics)}`,
      );
    });

    runCheck(`blendPoseSmart near-aligned foot pinning (<= 2 mm skate) (${height} m)`, () => {
      const { figure } = makeRig(height);
      const s = figure.dims.scale;
      const a = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const b = clonePoseFull(a);
      // Pivot yaw cleanly by 14 deg around the ball (< 0.02 * s displacement)
      const ballZ = RIG.ball * s;
      const dyaw = 0.24;
      for (let i = 0; i < 2; i++) {
        const bx = a.feet[i].pos[0] + Math.sin(a.feet[i].yaw) * ballZ;
        const bz = a.feet[i].pos[2] + Math.cos(a.feet[i].yaw) * ballZ;
        b.feet[i].yaw = a.feet[i].yaw + dyaw;
        b.feet[i].pos[0] = bx - Math.sin(b.feet[i].yaw) * ballZ;
        b.feet[i].pos[2] = bz - Math.cos(b.feet[i].yaw) * ballZ;
      }
      b.root.yaw = dyaw;

      const N = 42;
      let allPlanted = true;
      const res = measureTransitionSmoothness(
        figure,
        (f) => {
          const p = blendPoseSmart(a, b, clamp(f / N, 0, 1), { figure, duration: N / FPS });
          if (!p.feet[0].planted || !p.feet[1].planted) allPlanted = false;
          return p;
        },
        0,
        N,
      );
      assert.ok(allPlanted, 'Near-aligned feet must remain planted throughout pivot');
      assert.ok(res.metrics.footSkateMm <= 2.0, `footSkateMm=${res.metrics.footSkateMm.toFixed(3)} > 2.0`);
      assert.ok(res.metrics.soleErrMm <= 2.0, `soleErrMm=${res.metrics.soleErrMm.toFixed(3)} > 2.0`);
      assert.ok(res.ok, `Near-aligned smoothness failed: ${JSON.stringify(res.violations)}`);
    });

    runCheck(`blendPoseSmart 0.28 m relocating foot stance_transfer (${height} m)`, () => {
      const { figure } = makeRig(height);
      const s = figure.dims.scale;
      const a = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      a.hips.dx = 0.015 * s; // Weight over left (+X) -> right foot (0) is unloaded and steps first!
      const b = figure.restPose({ x: 0, y: 0, z: 0.28, yaw: 0 });

      const N = 54; // 0.90 s
      let maxLift = [0, 0];
      let firstToLift = -1;
      let doubleSupportMidFrames = 0;
      let sawFirstStepDone = false;
      let sawSecondStepStart = false;
      let airborneFrames = 0;

      const res = measureTransitionSmoothness(
        figure,
        (f) => {
          const u = clamp(f / N, 0, 1);
          const p = blendPoseSmart(a, b, u, { figure, duration: N / FPS, footStrategy: 'stance_transfer' });
          if (!p.feet[0].planted && !p.feet[1].planted) airborneFrames++;
          for (let i = 0; i < 2; i++) {
            if (p.feet[i].pos[1] > maxLift[i]) maxLift[i] = p.feet[i].pos[1];
            if (!p.feet[i].planted && firstToLift === -1) firstToLift = i;
          }
          if (firstToLift !== -1 && p.feet[firstToLift].planted && p.feet[1 - firstToLift].planted && u > 0.2 && u < 0.8) {
            sawFirstStepDone = true;
            if (!sawSecondStepStart) doubleSupportMidFrames++;
          }
          if (sawFirstStepDone && !p.feet[1 - firstToLift].planted) {
            sawSecondStepStart = true;
          }
          return p;
        },
        0,
        N,
      );

      assert.equal(airborneFrames, 0, 'Must have >= 1 foot planted on 100% of frames');
      assert.equal(firstToLift, 0, 'Unloaded foot (right=0 when hips.dx > 0) must step first');
      assert.ok(maxLift[0] >= 0.015, `Foot 0 lift ${(maxLift[0] * 1000).toFixed(1)} mm < 15 mm`);
      assert.ok(maxLift[1] >= 0.015, `Foot 1 lift ${(maxLift[1] * 1000).toFixed(1)} mm < 15 mm`);
      const dsSec = doubleSupportMidFrames / FPS;
      assert.ok(dsSec >= 0.115, `Double-support overlap ${dsSec.toFixed(3)} s < 0.12 s`);
      assert.ok(res.metrics.footSkateMm <= 2.0, `footSkateMm=${res.metrics.footSkateMm.toFixed(3)} > 2.0`);
      assert.ok(res.metrics.soleErrMm <= 2.0, `soleErrMm=${res.metrics.soleErrMm.toFixed(3)} > 2.0`);
      assert.ok(res.ok, `Relocating stance_transfer failed (${height}m): ${JSON.stringify(res.violations)}`);
    });
  }

  // ── 3. evalInertialTransition Verification ───────────────────────────────
  console.log('\n3. evalInertialTransition (zero overshoot, C1 continuity, quaternion norm):');

  runCheck('evalInertialTransition: zero overshoot on x0 * v0 < 0', () => {
    const { figure } = makeRig(1.72);
    const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const tCut = 1.0;
    // Source at tCut has spine.pitch = +0.30, moving rapidly DOWNWARD (vSrc = -3.0 rad/s) toward dst = 0.0
    // => x0 = +0.30, v0 = -3.0 => x0 * v0 < 0! Without Bollo's clamp this would overshoot below 0.0!
    const poseA = (t) => {
      const p = clonePoseFull(base);
      p.spine.pitch = 0.30 - 3.0 * (t - tCut);
      p.spineDistribution = materializeSpineDistribution(p);
      return p;
    };
    const poseB = () => {
      const p = clonePoseFull(base);
      p.spine.pitch = 0.0;
      p.spineDistribution = materializeSpineDistribution(p);
      return p;
    };

    let prevPitch = Infinity;
    for (let k = 0; k <= 60; k++) {
      const t = tCut + (k / 60) * 0.60;
      const p = evalInertialTransition(poseA, poseB, t, tCut, {
        figure,
        duration: 0.60,
        stagger: false,
        skipPelvisClamp: true,
      });
      assert.ok(p.spine.pitch >= -1e-9, `Overshoot below 0 detected at t=${t}: ${p.spine.pitch}`);
      assert.ok(p.spine.pitch <= prevPitch + 1e-9, `Non-monotonic decay at t=${t}: ${p.spine.pitch} > ${prevPitch}`);
      prevPitch = p.spine.pitch;
    }
  });

  runCheck('evalInertialTransition: C1 velocity continuity on x0 = 0, v0 != 0', () => {
    const { figure } = makeRig(1.72);
    const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const tCut = 1.0;
    const vSrc = 0.45;
    const vDst = -0.25;
    const poseA = (t) => {
      const p = clonePoseFull(base);
      p.spine.pitch = 0.15 + vSrc * (t - tCut);
      return p;
    };
    const poseB = (t) => {
      const p = clonePoseFull(base);
      p.spine.pitch = 0.15 + vDst * (t - tCut);
      return p;
    };

    const h = 1e-4;
    const pLeft = evalInertialTransition(poseA, poseB, tCut - h, tCut, {
      figure,
      dt: h,
      duration: 0.50,
      stagger: false,
      skipPelvisClamp: true,
    });
    const pCut = evalInertialTransition(poseA, poseB, tCut, tCut, {
      figure,
      dt: h,
      duration: 0.50,
      stagger: false,
      skipPelvisClamp: true,
    });
    const pRight = evalInertialTransition(poseA, poseB, tCut + h, tCut, {
      figure,
      dt: h,
      duration: 0.50,
      stagger: false,
      skipPelvisClamp: true,
    });

    const vLeft = (pCut.spine.pitch - pLeft.spine.pitch) / h;
    const vRight = (pRight.spine.pitch - pCut.spine.pitch) / h;
    assert.ok(
      Math.abs(vRight - vLeft) < 1e-2,
      `C1 velocity discontinuity at x0=0: vLeft=${vLeft.toFixed(5)}, vRight=${vRight.toFixed(5)}`,
    );
    assert.ok(Math.abs(pCut.spine.pitch - 0.15) < 1e-9, `C0 mismatch at tCut: ${pCut.spine.pitch}`);
  });

  runCheck('evalInertialTransition: quaternion unit norm across full inertialization window', () => {
    const { figure } = makeRig(1.72);
    const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const tCut = 0.5;
    const poseA = (t) => {
      const p = clonePoseFull(base);
      p.hands[0].quat = new T.Quaternion().setFromEuler(new T.Euler(0.4 + 0.3 * (t - tCut), 0.2, -0.1)).toArray();
      p.hands[0].hold = 1;
      return p;
    };
    const poseB = (t) => {
      const p = clonePoseFull(base);
      p.hands[0].quat = new T.Quaternion().setFromEuler(new T.Euler(-0.3, -0.5 + 0.2 * (t - tCut), 0.4)).toArray();
      p.hands[0].hold = 1;
      return p;
    };

    for (let k = 0; k <= 40; k++) {
      const t = tCut + (k / 40) * 0.50;
      const p = evalInertialTransition(poseA, poseB, t, tCut, { figure, duration: 0.50 });
      const q = p.hands[0].quat;
      assert.ok(Array.isArray(q) && q.length === 4, 'Quaternion missing');
      const norm = Math.hypot(q[0], q[1], q[2], q[3]);
      assert.ok(Math.abs(norm - 1.0) < 1e-12, `Non-unit quaternion norm=${norm} at t=${t}`);
    }
  });

  // ── 4. createTransitionGraph Scenarios A, B, C Across All 3 Heights ──────
  console.log('\n4. createTransitionGraph Scenarios A, B (autoBridge), C across 3 heights:');

  function buildScenarioA(figure) {
    const baseStart = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const walk = planWalk(figure, {
      waypoints: [[0, 0], [0, 2.2]],
      startFrame: 90,
      endFrame: 270,
      startYaw: 0,
      endYaw: 0,
      fps: FPS,
    });
    const walkEndRoot = { x: 0, y: 0, z: 2.2, yaw: 0 };
    const turnEndBase = figure.restPose({ x: 0, y: 0, z: 2.2, yaw: pi * 0.5 });

    return createTransitionGraph(
      figure,
      [
        {
          type: MOTION_TYPES.IDLE_STAND,
          start: 0,
          end: 90,
          pose: (f) => poseIdle(figure, baseStart, 'standing_contemplative', f / FPS),
        },
        {
          type: MOTION_TYPES.WALK,
          start: 90,
          end: 270,
          pose: (f) => walk.pose(f),
        },
        {
          type: MOTION_TYPES.TURN,
          start: 270,
          end: 360,
          pose: (f) => poseStepTurn(figure, { root: walkEndRoot, endYaw: pi * 0.5, steps: 2, u: clamp((f - 270) / 90, 0, 1) }),
        },
        {
          type: MOTION_TYPES.IDLE_STAND,
          start: 360,
          end: 450,
          pose: (f) => poseIdle(figure, turnEndBase, 'standing_contemplative', f / FPS),
        },
      ],
      { fps: FPS },
    );
  }

  function buildScenarioB(figure) {
    const s = figure.dims.scale;
    const seatA = { x: 0, y: 0.45 * s, z: 0, yaw: 0, floorY: 0 };
    const seatB = { x: 0, y: 0.45 * s, z: 2.4, yaw: 0, floorY: 0 };
    const ff = 0.30 * s;
    const sitBaseA = figure.restPose({ x: seatA.x, y: 0, z: seatA.z, yaw: 0 }, { posture: 'seated', seatHeight: seatA.y, footForward: ff });
    const sitBaseB = figure.restPose({ x: seatB.x, y: 0, z: seatB.z, yaw: 0 }, { posture: 'seated', seatHeight: seatB.y, footForward: ff });

    const walk = planWalk(figure, {
      waypoints: [[0, ff], [0, seatB.z + ff]],
      startFrame: 150,
      endFrame: 360,
      startYaw: 0,
      endYaw: 0,
      fps: FPS,
    });

    return createTransitionGraph(
      figure,
      [
        {
          type: MOTION_TYPES.IDLE_SIT,
          start: 0,
          end: 150,
          seat: seatA,
          pose: (f) => poseIdle(figure, sitBaseA, 'seated_desk', f / FPS),
        },
        {
          type: MOTION_TYPES.WALK,
          start: 150,
          end: 360,
          pose: (f) => walk.pose(f),
        },
        {
          type: MOTION_TYPES.IDLE_SIT,
          start: 360,
          end: 540,
          seat: seatB,
          pose: (f) => poseIdle(figure, sitBaseB, 'seated_desk', f / FPS),
        },
      ],
      { fps: FPS, autoBridge: true },
    );
  }

  function buildScenarioC(figure) {
    const s = figure.dims.scale;
    const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const reachPose = buildReachPose(figure, base);
    const drinkPose = buildDrinkPose(figure, base);
    const railY = 0.96 * s;

    return createTransitionGraph(
      figure,
      [
        {
          type: MOTION_TYPES.IDLE_STAND,
          start: 0,
          end: 75,
          pose: (f) => poseIdle(figure, base, 'standing_contemplative', f / FPS),
        },
        {
          type: MOTION_TYPES.REACH,
          start: 75,
          end: 165,
          pose: (f) => {
            const p = clonePoseFull(reachPose);
            p.chestLift = 0.004 * s * Math.sin(2 * pi * 0.2 * (f / FPS));
            return p;
          },
        },
        {
          type: MOTION_TYPES.DRINK,
          start: 165,
          end: 255,
          pose: (f) => {
            const p = clonePoseFull(drinkPose);
            p.head.pitch = -0.09 - 0.03 * Math.sin(pi * clamp((f - 165) / 90, 0, 1));
            return p;
          },
        },
        {
          type: MOTION_TYPES.GESTURE,
          start: 255,
          end: 423,
          pose: (f) => poseGestureExplain(figure, base, { t: (f - 255) / FPS, startTime: 0, duration: 2.8, hand: 0, emphasis: 0.55 }),
        },
        {
          type: MOTION_TYPES.LEAN,
          start: 423,
          end: 528,
          pose: (f) => poseLeanRail(figure, base, { railPos: [0, railY, 0.36 * s], railY, weight: 1, t: (f - 423) / FPS }),
        },
        {
          type: MOTION_TYPES.IDLE_STAND,
          start: 528,
          end: 618,
          pose: (f) => poseIdle(figure, base, 'standing_contemplative', f / FPS),
        },
      ],
      { fps: FPS },
    );
  }

  for (const height of HEIGHTS) {
    runCheck(`Scenario A (idle_stand -> walk -> turn -> idle_stand) smooth (${height} m)`, () => {
      const { figure } = makeRig(height);
      const graph = buildScenarioA(figure);
      const res = measureTransitionSmoothness(figure, (f) => graph.pose(f), graph.startFrame, graph.endFrame);
      assert.ok(
        res.ok,
        `Scenario A failed (${height}m): ${JSON.stringify(res.violations.slice(0, 5))} metrics=${JSON.stringify(res.metrics)}`,
      );
    });

    runCheck(`Scenario B (idle_sit -> walk -> idle_sit, autoBridge: true) smooth (${height} m)`, () => {
      const { figure } = makeRig(height);
      const graph = buildScenarioB(figure);
      // Confirm Schenkman forward trunk lean occurs during the sit-to-stand bridge before seat-off
      let maxStsPitch = 0;
      for (let f = 42; f <= 150; f++) {
        const p = graph.pose(f);
        if (p.spine.pitch > maxStsPitch) maxStsPitch = p.spine.pitch;
      }
      assert.ok(maxStsPitch > 0.35, `Expected Schenkman forward trunk lean > 0.35 rad, got ${maxStsPitch.toFixed(3)}`);

      const res = measureTransitionSmoothness(figure, (f) => graph.pose(f), graph.startFrame, graph.endFrame);
      assert.ok(
        res.ok,
        `Scenario B failed (${height}m): ${JSON.stringify(res.violations.slice(0, 5))} metrics=${JSON.stringify(res.metrics)}`,
      );
    });

    runCheck(`Scenario C (idle_stand -> reach -> drink -> gesture -> lean -> idle_stand) smooth (${height} m)`, () => {
      const { figure } = makeRig(height);
      const graph = buildScenarioC(figure);
      const res = measureTransitionSmoothness(figure, (f) => graph.pose(f), graph.startFrame, graph.endFrame);
      assert.ok(
        res.ok,
        `Scenario C failed (${height}m): ${JSON.stringify(res.violations.slice(0, 5))} metrics=${JSON.stringify(res.metrics)}`,
      );
    });
  }

  runCheck('Aliases planTransition, poseTransition, and resolveTransitionProfile behave consistently', () => {
    const { figure } = makeRig(1.72);
    const a = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const b = figure.restPose({ x: 0, y: 0, z: 0.1, yaw: 0.2 });
    const prof = resolveTransitionProfile(MOTION_TYPES.IDLE_STAND, MOTION_TYPES.WALK, { duration: 0.7 });
    assert.equal(prof.duration, 0.7);
    assert.ok(prof.apaDuration > 0);
    assert.ok(Object.isFrozen(TRANSITION_PROFILES));
    assert.ok(Object.isFrozen(MOTION_TRANSITION_MATRIX));

    const pSmart = blendPoseSmart(a, b, 0.5, { figure });
    const pAlias = poseTransition(figure, a, b, 0.5);
    assert.equal(pAlias.root.z, pSmart.root.z);

    const g = planTransition(figure, {
      fromType: MOTION_TYPES.IDLE_STAND,
      toType: MOTION_TYPES.REACH,
      from: () => a,
      to: () => buildReachPose(figure, a),
      startFrame: 0,
      cutFrame: 30,
      endFrame: 120,
    });
    const res = measureTransitionSmoothness(figure, (f) => g.pose(f), 0, 120);
    assert.ok(res.ok, `planTransition failed: ${JSON.stringify(res.violations)}`);
  });

  // ── 5. Negative Controls & Fault Injection ───────────────────────────────
  console.log('\n5. Negative controls (legacy blendPose contrast, hard-cut jerk, fault injection):');

  runCheck('Negative control: legacy blendPose fails snap/skate while blendPoseSmart passes with strictly lower jerk', () => {
    const { figure } = makeRig(1.72);
    const s = figure.dims.scale;
    const a = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    a.spine = { pitch: 0.12, yaw: 0.15, roll: 0 };
    a.spineDistribution = null;
    a.hands[0].floor = null;
    a.hands[1].floor = null;

    // Destination: 0.28 m forward, explicit spineDistribution with cervical pitch, and high hand.floor
    const bBase = figure.restPose({ x: 0, y: 0, z: 0.28, yaw: 0 });
    const b = poseLeanRail(figure, bBase, { railPos: [0, 1.05 * s, 0.64 * s], railY: 1.05 * s, weight: 1, t: 0 });
    b.spineDistribution = distributeSpine(0.32, 0.28, 0.04, { gazeStabilize: 0.75 });

    const N = 54;
    const legacyRes = measureTransitionSmoothness(
      figure,
      (f) => {
        if (f < 5) return a;
        if (f > 5 + N) return b;
        return blendPose(a, b, glide(5, 5 + N, f));
      },
      0,
      N + 10,
    );

    const smartRes = measureTransitionSmoothness(
      figure,
      (f) => {
        if (f < 5) return a;
        if (f > 5 + N) return b;
        return blendPoseSmart(a, b, (f - 5) / N, { figure, duration: N / FPS, footStrategy: 'stance_transfer' });
      },
      0,
      N + 10,
    );

    assert.ok(!legacyRes.ok, `Expected legacy blendPose to fail on one-sided floor/spineDistribution snap, metrics=${JSON.stringify(legacyRes.metrics)}`);
    assert.ok(smartRes.ok, `Expected blendPoseSmart to pass, violations=${JSON.stringify(smartRes.violations)}`);
    assert.ok(
      smartRes.metrics.peakAngularJerkDegPerFrame3 < legacyRes.metrics.peakAngularJerkDegPerFrame3,
      `Expected smart jerk (${smartRes.metrics.peakAngularJerkDegPerFrame3.toFixed(3)}) < legacy jerk (${legacyRes.metrics.peakAngularJerkDegPerFrame3.toFixed(3)})`,
    );
  });

  runCheck('Negative control: hard cut vs evalInertialTransition (>= 5x lower peak angular jerk)', () => {
    const { figure } = makeRig(1.72);
    const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const reach = buildReachPose(figure, base);
    const poseA = (t) => {
      const p = clonePoseFull(base);
      p.spine.pitch = 0.04 * Math.sin(2 * t);
      return p;
    };
    const poseB = (t) => {
      const p = clonePoseFull(reach);
      p.spine.yaw = -0.25 + 0.05 * Math.sin(2 * t);
      p.head.yaw = -0.35;
      return p;
    };

    const cutFrame = 30;
    const hardRes = measureTransitionSmoothness(
      figure,
      (f) => (f < cutFrame ? poseA(f / FPS) : poseB(f / FPS)),
      0,
      100,
    );
    const inertRes = measureTransitionSmoothness(
      figure,
      (f) => evalInertialTransition(poseA, poseB, f / FPS, cutFrame / FPS, { figure, duration: 0.75 }),
      0,
      100,
    );

    assert.ok(!hardRes.ok, 'Hard cut must fail measureTransitionSmoothness');
    assert.ok(inertRes.ok, `evalInertialTransition must pass: ${JSON.stringify(inertRes.violations)}`);
    const ratio = hardRes.metrics.peakAngularJerkDegPerFrame3 / Math.max(1e-6, inertRes.metrics.peakAngularJerkDegPerFrame3);
    assert.ok(
      ratio >= 5.0,
      `Expected >= 5x lower peak angular jerk (hard=${hardRes.metrics.peakAngularJerkDegPerFrame3.toFixed(2)}, inert=${inertRes.metrics.peakAngularJerkDegPerFrame3.toFixed(2)}, ratio=${ratio.toFixed(2)}x)`,
    );
  });

  runCheck('Negative control: synthetic fault injection catches FOOT_SKATE, ARM_SPEED, ELBOW_BELOW_FLOOR at exact frames', () => {
    const { figure } = makeRig(1.72);
    const base = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

    // 1. FOOT_SKATE at frame 18
    const skateRes = measureTransitionSmoothness(
      figure,
      (f) => {
        const p = clonePoseFull(base);
        if (f >= 18) p.feet[0].pos[2] += 0.012; // 12 mm jump while planted at frame 18!
        return p;
      },
      0,
      30,
    );
    const skateHit = skateRes.violations.find((v) => v.code === 'FOOT_SKATE');
    assert.ok(skateHit && skateHit.frame === 18, `Expected FOOT_SKATE at frame 18, got ${JSON.stringify(skateRes.violations)}`);

    // 2. ARM_SPEED at frame 22
    const armRes = measureTransitionSmoothness(
      figure,
      (f) => {
        const p = clonePoseFull(base);
        if (f >= 22) {
          p.hands[0].pos[1] += 0.35;
          p.hands[0].pos[2] += 0.35;
        }
        return p;
      },
      0,
      30,
    );
    const armHit = armRes.violations.find((v) => v.code === 'ARM_SPEED');
    assert.ok(armHit && armHit.frame === 22, `Expected ARM_SPEED at frame 22, got ${JSON.stringify(armRes.violations)}`);

    // 3. ELBOW_BELOW_FLOOR at frame 14
    // Force floor above the shoulder cap (where figures.js clamps floorY = min(bend.floor, origin.y - 0.03))
    // so the solved elbow strictly remains below pose.hands[0].floor!
    const elbowRes = measureTransitionSmoothness(
      figure,
      (f) => {
        const p = clonePoseFull(base);
        if (f === 14) {
          p.hands[0].floor = figure.dims.shoulderHeight + 0.08;
        }
        return p;
      },
      0,
      30,
    );
    const elbowHit = elbowRes.violations.find((v) => v.code === 'ELBOW_BELOW_FLOOR');
    assert.ok(elbowHit && elbowHit.frame === 14, `Expected ELBOW_BELOW_FLOOR at frame 14, got ${JSON.stringify(elbowRes.violations)}`);
  });

  // ── 6. 3-Order Bit-Exact 64-Bit FNV-1a Seek Parity ───────────────────────
  console.log('\n6. 3-order Forward / Reverse / LCG-1729 Shuffled bit-exact 64-bit FNV-1a seek parity:');

  for (const [label, buildFn] of [
    ['Scenario A', buildScenarioA],
    ['Scenario B (autoBridge)', buildScenarioB],
    ['Scenario C', buildScenarioC],
  ]) {
    runCheck(`Bit-exact 3-order seek parity: ${label}`, () => {
      const { stage, figure } = makeRig(1.72);
      const graph = buildFn(figure);
      // Sample every 7th frame plus exact seam boundaries
      const frameSet = new Set();
      for (let f = graph.startFrame; f <= graph.endFrame; f += 7) frameSet.add(f);
      for (const seam of graph.seams) {
        frameSet.add(Math.max(graph.startFrame, seam.cut - 1));
        frameSet.add(seam.cut);
        frameSet.add(Math.min(graph.endFrame, seam.cut + 1));
        frameSet.add(Math.min(graph.endFrame, seam.cut + 12));
      }
      const frames = Array.from(frameSet).sort((a, b) => a - b);

      // Order 1: Forward
      const fwd = new Map();
      for (const f of frames) {
        graph.apply(f);
        fwd.set(f, computeSceneSignature(stage));
      }

      // Order 2: Reverse (fresh cache clear to verify lazy memoization is order-independent!)
      graph.clearCache();
      for (const f of frames.slice().reverse()) {
        graph.apply(f);
        assert.equal(computeSceneSignature(stage), fwd.get(f), `${label}: reverse seek parity mismatch at frame ${f}`);
      }

      // Order 3: LCG-1729 Shuffled (fresh cache clear again!)
      graph.clearCache();
      for (const f of shuffled(frames, 1729)) {
        graph.apply(f);
        assert.equal(computeSceneSignature(stage), fwd.get(f), `${label}: LCG-1729 shuffled parity mismatch at frame ${f}`);
      }
    });
  }

  console.log(`\nTRANSITIONS TEST SUMMARY: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) {
    process.exitCode = 1;
    return { ok: false, passed, failed };
  }
  return { ok: true, passed, failed };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = await runTransitionTests();
  if (!result.ok) process.exit(1);
}
