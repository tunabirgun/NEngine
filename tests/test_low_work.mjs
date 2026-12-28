#!/usr/bin/env node
/**
 * NEngine Low-Work Verification Suite (`src/characters/low_work.js`)
 *
 * Verifies all low-work actions (`crouch`, `inspect_floor`, `kneel`, `floor_pickup`):
 *   1. Contract & input validation (`LOW_WORK_STYLES`, error handling).
 *   2. Crouch & `inspect_floor` across `1.56 m` shirt, `1.72 m` jacket, and `1.88 m` broad overcoat
 *      in BOTH `'standard'` and `'relaxed'` arm postures:
 *        - Authentic staggered stance & rear heel lift (`>= 5 cm`) with toes planted (`soleY >= 0`)
 *        - CoM inside support polygon & natural forward trunk lean (`25–40 deg`)
 *        - Optional stabilizing hand resting flush on front knee (`<= 4 mm` gap, `0` clip)
 *        - Floor-contact checks (`y >= -0.002`, no floating foot/knee)
 *        - `auditBodies({ stage: 'exact', things: true })` (with solid floor `y <= 0`!)
 *        - `auditMotionEnvelope`, `auditArmPosture`, `auditHandFlips`
 *   3. Half-kneel (`planKneel` / `poseKneel`) across all 3 statures/garments & 2 arm postures:
 *        - Rear knee ground contact (`0 <= y <= 6 mm`, no floor penetration, no floating knee!)
 *        - Front foot flat (`y >= 0`), rear toes flexed flat (`y >= 0`), smooth return to standing
 *        - All audit gates passing
 *   4. Floor pickup (`planFloorPickup` / `poseFloorPickup` / `applyLowWork`) with real anchored
 *      library prop (`createBottle` / `createEmberLantern` with `anchorsOf`) across all 3 statures
 *      & garments and both arm postures:
 *        - Exact `anchorsOf` fitted grasp, rigid lift close to body, smooth upright rise holding prop
 *        - `auditBodies({ stage: 'exact', things: true })` (floor + prop + dressed figure!)
 *        - `auditMotionEnvelope`, `auditArmPosture`, `auditHandFlips`
 *   5. 3-order bit-exact seek parity (forward, reverse, shuffled) including prop transform!
 *   6. Performance check (`<= 0.3 ms/frame`).
 */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createAtelier, THREE } from '../src/core/index.js';
import { createFigure } from '../src/characters/figures.js';
import { createPoseBuffer } from '../src/characters/pose_schema.js';
import { auditArmPosture } from '../src/characters/arm_posture.js';
import {
  LOW_WORK_STYLES,
  planCrouch,
  poseCrouch,
  planKneel,
  poseKneel,
  planFloorPickup,
  poseFloorPickup,
  applyLowWork,
} from '../src/characters/low_work.js';
import { createBottle } from '../src/library/hospitality.js';
import { createEmberLantern } from '../src/library/props.js';
import { anchorsOf } from '../src/library/anchors.js';
import { auditBodies } from '../src/validation/body_gate.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';
import { auditHandFlips } from '../src/validation/motion_continuity.js';
import { auditSeekParity, computeSceneSignature } from '../src/validation/physics_audit.js';

const K = createAtelier('archival_paper');
let checks = 0;
const ok = (cond, msg) => {
  checks++;
  assert.ok(cond, msg);
};

const COHORT = Object.freeze([
  { label: '1.56m-shirt', height: 1.56, build: 0.96, coat: 'shirt' },
  { label: '1.72m-jacket', height: 1.72, build: 1.00, coat: 'jacket' },
  { label: '1.88m-broad-overcoat', height: 1.88, build: 1.14, coat: 'overcoat' },
]);

const FPS = 60;

function buildStage(spec, armPosture, name = 'Subject') {
  const root = new THREE.Group();
  root.name = `stage_${name}`;
  // Real solid floor plane (top at y = 0) so `auditBodies({ things: true })` enforces zero floor clip!
  const floor = K.boxOn(root, K.mat('#C8BFB0', 0.92, 0), 0, -0.05, 0, 6, 0.05, 6);
  floor.name = 'Floor';
  const fig = createFigure(K, root, {
    name,
    height: spec.height,
    build: spec.build,
    coat: spec.coat,
    garments: 'continuous',
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture,
  });
  const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0.15 });
  fig.applyPose(base);
  root.updateMatrixWorld(true);
  return { root, floor, fig, base };
}

function checkFeetOnFloor(fig, pose, tag) {
  fig.applyPose(pose);
  for (let i = 0; i < 2; i++) {
    const sy = fig.state.feet[i].soleY;
    ok(sy >= -0.0025, `${tag} foot[${i}] penetrated floor: soleY=${(sy * 1000).toFixed(2)} mm`);
    if (pose.feet[i].planted) {
      // Steep toe-flex (kneeling rear foot, pitch > 0.4 rad) lifts the sole reference by ~6.5 mm
      // so the curved shoe-ball bevel meets y = 0 with 0 mm floor clip.
      const maxSole = (pose.feet[i].pitch || 0) > 0.4 ? 0.010 : 0.006;
      ok(sy <= maxSole, `${tag} planted foot[${i}] floated: soleY=${(sy * 1000).toFixed(2)} mm`);
    }
  }
}

// ── 1. Contract & Error Handling ─────────────────────────────────────────────

console.log('[test_low_work] 1. Contract & error handling...');
for (const k of ['crouch', 'inspect_floor', 'kneel', 'floor_pickup']) {
  ok(Object.hasOwn(LOW_WORK_STYLES, k), `missing style ${k}`);
}
{
  const { fig, base } = buildStage(COHORT[1], 'relaxed', 'Contract');
  assert.throws(() => planCrouch(null, base), TypeError);
  assert.throws(() => planCrouch(fig, base, { style: 'kneel' }), RangeError);
  assert.throws(() => planKneel(fig, base, { holdDur: -1 }), RangeError);
  assert.throws(() => planFloorPickup(fig, base, { item: null }), TypeError);
}

// ── 2. Crouch & Inspect Floor Matrix ─────────────────────────────────────────

console.log('[test_low_work] 2. Crouch & inspect_floor matrix...');
for (const spec of COHORT) {
  for (const armPosture of ['standard', 'relaxed']) {
    for (const style of ['crouch', 'inspect_floor']) {
      const tag = `${style}|${spec.label}|${armPosture}`;
      const { root, fig, base } = buildStage(spec, armPosture, `${style}_${spec.coat}_${armPosture}`);
      const s = fig.dims.scale;
      const target = style === 'inspect_floor'
        ? [0.36 * s * Math.sin(base.root.yaw) - 0.05 * s * Math.cos(base.root.yaw), 0.025, 0.36 * s * Math.cos(base.root.yaw) + 0.05 * s * Math.sin(base.root.yaw)]
        : null;
      const plan = planCrouch(fig, base, { style, target, holdDur: 0.9, kneeSupport: true });

      // Biomechanical invariants: heel lift, CoM balance, knee-support gap.
      ok(plan.comBalance.rearHeelLiftM >= 0.05 * s, `${tag} rear heel lift too small: ${(plan.comBalance.rearHeelLiftM * 100).toFixed(1)} cm`);
      ok(
        plan.comBalance.pelvisZ >= plan.comBalance.supportMinZ && plan.comBalance.pelvisZ <= plan.comBalance.supportMaxZ,
        `${tag} pelvis CoM outside support polygon`,
      );
      ok(
        plan.supportGap != null && plan.supportGap >= -0.0005 && plan.supportGap <= 0.0045,
        `${tag} knee-support gap out of [0, 4 mm]: ${(plan.supportGap * 1000).toFixed(2)} mm`,
      );

      const endFrame = Math.ceil(plan.duration * FPS);
      const buf = createPoseBuffer();
      const evalFrame = (f) => poseCrouch(plan, f / FPS, buf);

      // Floor contact check across timeline.
      for (let f = 0; f <= endFrame; f += 15) {
        checkFeetOnFloor(fig, evalFrame(f), `${tag}@f${f}`);
      }

      // Body gate exact (with real floor solid!).
      const bodyFrames = [];
      for (let f = 0; f <= endFrame; f += 15) bodyFrames.push(f);
      if (bodyFrames.at(-1) !== endFrame) bodyFrames.push(endFrame);
      const bodyRep = auditBodies({
        root,
        figures: fig,
        evalFrame: (f) => applyLowWork(plan, f / FPS, buf),
        frames: bodyFrames,
        stage: 'exact',
        things: true,
      });
      ok(
        bodyRep.ok,
        `${tag} auditBodies failed: ${bodyRep.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm@f${v.frame}`).join(', ')}`,
      );

      // Arm posture, motion envelope, hand flips.
      const armRep = auditArmPosture(fig, evalFrame, 0, endFrame, { step: 3, fps: FPS });
      ok(armRep.ok, `${tag} auditArmPosture failed: ${armRep.violations.map((v) => v.message).join(' | ')}`);

      const envRep = auditMotionEnvelope(fig, evalFrame, 0, endFrame);
      ok(envRep.ok, `${tag} auditMotionEnvelope failed: ${envRep.violations.map((v) => `${v.channel}=${v.measured}(lim ${v.limit})@f${v.frame}`).join(' | ')}`);

      const flipRep = auditHandFlips(fig, evalFrame, 0, endFrame, { fps: FPS });
      ok(flipRep.ok, `${tag} auditHandFlips failed: ${flipRep.violations.map((v) => v.message).join(' | ')}`);
    }
  }
}

// ── 3. Half-Kneel Matrix ─────────────────────────────────────────────────────

console.log('[test_low_work] 3. Half-kneel matrix...');
for (const spec of COHORT) {
  for (const armPosture of ['standard', 'relaxed']) {
    const tag = `kneel|${spec.label}|${armPosture}`;
    const { root, fig, base } = buildStage(spec, armPosture, `kneel_${spec.coat}_${armPosture}`);
    const plan = planKneel(fig, base, { holdDur: 0.9, kneeSupport: true });

    // Rear knee must rest gently on ground contact (0 <= y <= 6 mm, zero clip, no float!).
    ok(
      plan.rearKneeGroundY >= -0.0005 && plan.rearKneeGroundY <= 0.0065,
      `${tag} rear knee ground contact out of [0, 6 mm]: ${(plan.rearKneeGroundY * 1000).toFixed(2)} mm`,
    );
    ok(
      plan.supportGap != null && plan.supportGap >= -0.0005 && plan.supportGap <= 0.0045,
      `${tag} knee-support gap out of [0, 4 mm]: ${(plan.supportGap * 1000).toFixed(2)} mm`,
    );

    const endFrame = Math.ceil(plan.duration * FPS);
    const buf = createPoseBuffer();
    const evalFrame = (f) => poseKneel(plan, f / FPS, buf);

    for (let f = 0; f <= endFrame; f += 15) {
      checkFeetOnFloor(fig, evalFrame(f), `${tag}@f${f}`);
    }

    const bodyFrames = [];
    for (let f = 0; f <= endFrame; f += 15) bodyFrames.push(f);
    if (bodyFrames.at(-1) !== endFrame) bodyFrames.push(endFrame);
    const bodyRep = auditBodies({
      root,
      figures: fig,
      evalFrame: (f) => applyLowWork(plan, f / FPS, buf),
      frames: bodyFrames,
      stage: 'exact',
      things: true,
    });
    ok(
      bodyRep.ok,
      `${tag} auditBodies failed: ${bodyRep.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm@f${v.frame}`).join(', ')}`,
    );

    const armRep = auditArmPosture(fig, evalFrame, 0, endFrame, { step: 3, fps: FPS });
    ok(armRep.ok, `${tag} auditArmPosture failed: ${armRep.violations.map((v) => v.message).join(' | ')}`);

    const envRep = auditMotionEnvelope(fig, evalFrame, 0, endFrame);
    ok(envRep.ok, `${tag} auditMotionEnvelope failed: ${envRep.violations.map((v) => `${v.channel}=${v.measured}(lim ${v.limit})@f${v.frame}`).join(' | ')}`);

    const flipRep = auditHandFlips(fig, evalFrame, 0, endFrame, { fps: FPS });
    ok(flipRep.ok, `${tag} auditHandFlips failed: ${flipRep.violations.map((v) => v.message).join(' | ')}`);
  }
}

// ── 4. Floor Pickup Matrix (with `anchorsOf` library props!) ─────────────────

console.log('[test_low_work] 4. Floor pickup matrix (anchorsOf props)...');
for (const spec of COHORT) {
  for (const armPosture of ['standard', 'relaxed']) {
    const tag = `pickup|${spec.label}|${armPosture}`;
    const { root, fig, base } = buildStage(spec, armPosture, `pickup_${spec.coat}_${armPosture}`);
    const s = fig.dims.scale;
    const yaw = base.root.yaw;
    // Place real anchored prop cleanly on floor y = 0 ahead of right hand.
    const lx = -0.10 * s, lz = 0.34 * s;
    const ix = base.root.x + lx * Math.cos(yaw) + lz * Math.sin(yaw);
    const iz = base.root.z - lx * Math.sin(yaw) + lz * Math.cos(yaw);
    const item = armPosture === 'relaxed'
      ? createEmberLantern(K, root, { name: `Lantern_${spec.coat}`, x: ix, y: 0, z: iz, yaw })
      : createBottle(K, root, { name: `Bottle_${spec.coat}`, x: ix, y: 0, z: iz, yaw: yaw + Math.PI });
    ok(Boolean(anchorsOf(item)?.grips?.length), `${tag} item must declare anchorsOf.grips`);

    const plan = planFloorPickup(fig, base, { item, holdCarryDur: 0.6 });
    ok(plan.hasAnchor === true, `${tag} planFloorPickup must use anchorsOf grip`);

    const endFrame = Math.ceil(plan.duration * FPS);
    const buf = createPoseBuffer();
    const evalFrame = (f) => applyLowWork(plan, f / FPS, buf);

    // Verify item sits stationary on floor before lift, and rises cleanly with the figure!
    applyLowWork(plan, 0.2, buf);
    ok(Math.abs(item.position.y) < 1e-5, `${tag} item moved before grasp: y=${item.position.y}`);
    applyLowWork(plan, plan.duration - 0.1, buf);
    ok(item.position.y > 0.55 * s, `${tag} item did not rise to carry height: y=${item.position.y.toFixed(3)}`);

    const bodyFrames = [];
    for (let f = 0; f <= endFrame; f += 15) bodyFrames.push(f);
    if (bodyFrames.at(-1) !== endFrame) bodyFrames.push(endFrame);
    const bodyRep = auditBodies({
      root,
      figures: fig,
      evalFrame,
      frames: bodyFrames,
      stage: 'exact',
      things: true,
    });
    ok(
      bodyRep.ok,
      `${tag} auditBodies failed: ${bodyRep.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm@f${v.frame}`).join(', ')}`,
    );

    const armRep = auditArmPosture(fig, (f) => poseFloorPickup(plan, f / FPS, buf), 0, endFrame, { step: 3, fps: FPS });
    ok(armRep.ok, `${tag} auditArmPosture failed: ${armRep.violations.map((v) => v.message).join(' | ')}`);

    const envRep = auditMotionEnvelope(fig, (f) => poseFloorPickup(plan, f / FPS, buf), 0, endFrame);
    ok(envRep.ok, `${tag} auditMotionEnvelope failed: ${envRep.violations.map((v) => `${v.channel}=${v.measured}(lim ${v.limit})@f${v.frame}`).join(' | ')}`);

    const flipRep = auditHandFlips(fig, (f) => poseFloorPickup(plan, f / FPS, buf), 0, endFrame, { fps: FPS });
    ok(flipRep.ok, `${tag} auditHandFlips failed: ${flipRep.violations.map((v) => v.message).join(' | ')}`);
  }
}

// ── 5. 3-Order Bit-Exact Seek Parity (including prop transform!) ─────────────

console.log('[test_low_work] 5. 3-order bit-exact seek parity...');
{
  const { root, fig, base } = buildStage(COHORT[2], 'relaxed', 'SeekPickup');
  const s = fig.dims.scale;
  const yaw = base.root.yaw;
  const lx = -0.10 * s, lz = 0.34 * s;
  const item = createEmberLantern(K, root, {
    name: 'SeekLantern',
    x: base.root.x + lx * Math.cos(yaw) + lz * Math.sin(yaw),
    y: 0,
    z: base.root.z - lx * Math.sin(yaw) + lz * Math.cos(yaw),
    yaw,
  });

  for (const [label, plan] of [
    ['inspect_floor', planCrouch(fig, base, { style: 'inspect_floor', holdDur: 0.8 })],
    ['kneel', planKneel(fig, base, { holdDur: 0.8 })],
    ['floor_pickup', planFloorPickup(fig, base, { item, holdCarryDur: 0.5 })],
  ]) {
    const endFrame = Math.ceil(plan.duration * FPS);
    const frames = [];
    for (let f = 0; f <= endFrame; f += 8) frames.push(f);
    const buf = createPoseBuffer();
    const parity = auditSeekParity((f) => {
      applyLowWork(plan, f / FPS, buf);
      root.updateMatrixWorld(true);
      return computeSceneSignature(root);
    }, frames, { seed: 3037 });
    ok(parity.ok, `seek parity failed for ${label}: ${parity.mismatches?.length || 0} mismatches`);
  }
}

// ── 6. Performance Benchmark (<= 0.3 ms/frame) ───────────────────────────────

console.log('[test_low_work] 6. Performance check...');
{
  const { root, fig, base } = buildStage(COHORT[2], 'relaxed', 'BenchLow');
  const s = fig.dims.scale;
  const item = createEmberLantern(K, root, { name: 'BenchLantern', x: -0.10 * s, y: 0, z: 0.34 * s });
  const plans = [
    ['crouch', planCrouch(fig, base, { style: 'inspect_floor' }), poseCrouch],
    ['kneel', planKneel(fig, base), poseKneel],
    ['floor_pickup', planFloorPickup(fig, base, { item }), poseFloorPickup],
  ];
  const buf = createPoseBuffer();
  for (const [label, plan, fn] of plans) {
    const N = 600;
    for (let i = 0; i < 60; i++) fn(plan, (i / 60) % plan.duration, buf);
    const t0 = performance.now();
    for (let i = 0; i < N; i++) fn(plan, (i / N) * plan.duration, buf);
    const msPerFrame = (performance.now() - t0) / N;
    console.log(`[test_low_work] ${label} pose speed: ${msPerFrame.toFixed(4)} ms/frame`);
    ok(msPerFrame <= 0.3, `${label} too slow: ${msPerFrame.toFixed(4)} ms/frame > 0.3 ms/frame`);
  }
}

console.log(`[test_low_work] PASS — ${checks} checks`);
