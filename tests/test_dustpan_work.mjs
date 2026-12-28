#!/usr/bin/env node
/**
 * NEngine Dustpan Work Verification Suite (`src/characters/dustpan_work.js`)
 *
 * Verifies both `'crouch'` and `'long_handle'` dustpan sweeping + bin-emptying modes:
 *   1. Contract, validation & watertight manifold integrity (`auditManifolds`) on all props.
 *   2. Full 3-person reference cohort (`small_shirt`, `mid_jacket`, `tall_overcoat`, all with
 *      `armPosture: 'relaxed'`, `upperBody: 'articulated'`, `hands: 'articulated'`) across both
 *      `'crouch'` and `'long_handle'` modes:
 *        - `auditDustpanSweep`: lip <= 1.0 mm from floor during sweeping, 0 litter left behind,
 *          100% captured & emptied into bin, zero clipping beneath pan or floor
 *        - `auditBodies(..., { stage: 'exact', things: true })`
 *        - `auditMotionEnvelope()`, `auditArmPosture()`, `auditHandFlips()`
 *   3. `proveAudit()` proving `auditDustpanSweep` catches planted lip-gap and leftover-litter faults.
 *   4. 3-order bit-exact seek parity (`auditSeekParity`) across figure, props, and litter.
 *   5. Performance check (`<= 0.3 ms/frame`).
 */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createAtelier, THREE } from '../src/core/index.js';
import { createFigure } from '../src/characters/figures.js';
import { createPoseBuffer } from '../src/characters/pose_schema.js';
import { auditArmPosture } from '../src/characters/arm_posture.js';
import {
  DUSTPAN_LIMITS,
  DUSTPAN_MODES,
  createHandDustpan,
  createHandBrush,
  createWasteBin,
  planDustpanSweep,
  poseDustpanSweep,
  applyDustpanSweep,
  auditDustpanSweep,
} from '../src/characters/dustpan_work.js';
import { createBroom, createDustpan, createLitter, fitBroom, fitDustpan } from '../src/library/cleaning.js';
import { auditBodies } from '../src/validation/body_gate.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';
import { auditHandFlips } from '../src/validation/motion_continuity.js';
import { auditManifolds, auditSeekParity, computeSceneSignature } from '../src/validation/physics_audit.js';
import { proveAudit } from '../src/validation/proof.js';

const K = createAtelier('archival_paper');
let checks = 0;
const ok = (cond, msg) => {
  checks++;
  assert.ok(cond, msg);
};

const COHORT = Object.freeze([
  { label: 'small_shirt', height: 1.56, build: 0.96, coat: 'shirt' },
  { label: 'mid_jacket', height: 1.72, build: 1.00, coat: 'jacket' },
  { label: 'tall_overcoat', height: 1.88, build: 1.14, coat: 'overcoat' },
]);

const FPS = 60;

function buildStage(spec, mode, name = 'Cleaner') {
  const root = new THREE.Group();
  root.name = `stage_${mode}_${spec.label}`;
  const floor = K.boxOn(root, K.mat('#CFC6B6', 0.92, 0), 0, -0.05, 0, 7, 0.05, 7);
  floor.name = 'Floor';

  const fig = createFigure(K, root, {
    name,
    height: spec.height,
    build: spec.build,
    coat: spec.coat,
    garments: 'continuous',
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
  });
  const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0.12 });
  fig.applyPose(base);

  const s = fig.dims.scale;
  const yaw = base.root.yaw;
  const toStage = (lx, lz) => [
    base.root.x + lx * Math.cos(yaw) + lz * Math.sin(yaw),
    base.root.z - lx * Math.sin(yaw) + lz * Math.cos(yaw),
  ];

  // Place waste bin to the left-front (~75 deg left, clear of the crouched sweeping workspace).
  const [binX, binZ] = toStage(0.68 * s, 0.18 * s);
  const bin = createWasteBin(K, root, {
    name: `Bin_${mode}_${spec.label}`,
    x: binX,
    y: 0,
    z: binZ,
    height: mode === 'long_handle' ? 0.36 : 0.40,
  });

  const dustpan = mode === 'crouch'
    ? createHandDustpan(K, root, { name: `HandPan_${spec.label}` })
    : createDustpan(K, root, { name: `LobbyPan_${spec.label}`, stick: fitDustpan(spec.height) });

  const broom = mode === 'crouch'
    ? createHandBrush(K, root, { name: `HandBrush_${spec.label}` })
    : createBroom(K, root, { name: `Broom_${spec.label}`, length: fitBroom(spec.height) });

  // Place litter strictly ahead of the dustpan front lip on y = 0 (never under the pan!).
  const workZ = (mode === 'crouch' ? 0.440 : 0.495) * s;
  const maxX = (mode === 'crouch' ? 0.015 : 0.025) * s;
  const [pA, pB] = [toStage(-0.20 * s, workZ - 0.05 * s), toStage(maxX, workZ + 0.05 * s)];
  const area = [Math.min(pA[0], pB[0]), Math.min(pA[1], pB[1]), Math.max(pA[0], pB[0]), Math.max(pA[1], pB[1])];
  const litter = createLitter(K, root, {
    name: `Litter_${mode}_${spec.label}`,
    count: 28,
    area,
    size: 0.036,
  });

  root.updateMatrixWorld(true);
  return { root, floor, fig, base, dustpan, broom, bin, litter };
}

// ── 1. Contract & Watertight Manifolds ───────────────────────────────────────

console.log('[test_dustpan_work] 1. Contract & watertight manifold checks...');
ok(DUSTPAN_MODES.includes('crouch') && DUSTPAN_MODES.includes('long_handle'), 'DUSTPAN_MODES missing modes');
ok(DUSTPAN_LIMITS.lipMaxGap <= 0.001, 'lipMaxGap must be <= 1.0 mm');
ok(DUSTPAN_LIMITS.litterRemainingMax === 0, 'litterRemainingMax must be 0');

{
  const root = new THREE.Group();
  const hPan = createHandDustpan(K, root, { name: 'ManHandPan' });
  const hBrush = createHandBrush(K, root, { name: 'ManHandBrush' });
  const bin = createWasteBin(K, root, { name: 'ManBin' });
  const lPan = createDustpan(K, root, { name: 'ManLobbyPan', stick: fitDustpan(1.72) });
  const broom = createBroom(K, root, { name: 'ManBroom', length: fitBroom(1.72) });
  const lit = createLitter(K, root, { name: 'ManLitter', count: 16, area: [-0.2, 0.3, 0.2, 0.6] });

  for (const [label, obj] of [
    ['createHandDustpan', hPan],
    ['createHandBrush', hBrush],
    ['createWasteBin', bin],
    ['createDustpan', lPan],
    ['createBroom', broom],
    ['createLitter', lit],
  ]) {
    const rep = auditManifolds(obj);
    ok(rep.ok, `${label} failed auditManifolds: open=${rep.open?.length || 0} inverted=${rep.inverted?.length || 0}`);
  }

  // Validation error checks.
  const { fig, base } = buildStage(COHORT[1], 'crouch', 'ErrCheck');
  assert.throws(() => planDustpanSweep(null, base, { dustpan: hPan, broom: hBrush }), TypeError);
  assert.throws(() => planDustpanSweep(fig, base, { mode: 'invalid', dustpan: hPan, broom: hBrush }), RangeError);
  assert.throws(() => planDustpanSweep(fig, base, { mode: 'crouch', dustpan: hPan, broom }), RangeError);
  assert.throws(() => planDustpanSweep(fig, base, { mode: 'long_handle', dustpan: lPan, broom: hBrush }), RangeError);
  assert.throws(() => createHandDustpan(K, root, { width: 0.02 }), RangeError);
  assert.throws(() => createHandBrush(K, root, { bristles: 0.005 }), RangeError);
  assert.throws(() => createWasteBin(K, root, { height: 0.05 }), RangeError);
}

// ── 2. Full 3-Figure Matrix Across Both Modes ────────────────────────────────

console.log('[test_dustpan_work] 2. 3-figure reference matrix (crouch & long_handle, relaxed arms)...');
const summaryMetrics = [];

for (const mode of DUSTPAN_MODES) {
  for (const spec of COHORT) {
    const tag = `${mode}|${spec.label}`;
    const { root, fig, base, dustpan, broom, bin, litter } = buildStage(spec, mode, `${mode}_${spec.label}`);
    const plan = planDustpanSweep(fig, base, {
      mode,
      dustpan,
      broom,
      bin,
      litter,
      strokes: 4,
      seed: `${mode}_${spec.label}`,
    });

    ok(plan.warnings.length === 0, `${tag} plan warnings: ${plan.warnings.join(' | ')}`);

    const endFrame = Math.ceil(plan.duration * FPS);
    const buf = createPoseBuffer();
    const evalPose = (f) => poseDustpanSweep(plan, f / FPS, buf);
    const evalApply = (f) => applyDustpanSweep(plan, f / FPS, buf);

    // 2a. Dedicated dustpan & litter audit.
    const sweepRep = auditDustpanSweep(fig, plan, { fps: FPS });
    ok(
      sweepRep.ok,
      `${tag} auditDustpanSweep failed: ${sweepRep.violations.map((v) => `${v.code}: ${v.message}`).join(' | ')}`,
    );
    ok(sweepRep.worst.lipGapM <= 0.001, `${tag} lip gap ${(sweepRep.worst.lipGapM * 1000).toFixed(3)} mm > 1.0 mm`);
    ok(sweepRep.worst.litterRemaining === 0, `${tag} leftover litter: ${sweepRep.worst.litterRemaining}`);
    ok(sweepRep.worst.litterInBinPct === 100, `${tag} bin capture % = ${sweepRep.worst.litterInBinPct}`);

    // Verify intermediate litter phase continuity (all inPan during carry, pouring during tilt, all inBin at end).
    const stMidCarry = plan.state(plan.timings.tStandReady + 0.05);
    ok(
      stMidCarry.litterCounts.inPan === 28 && stMidCarry.litterCounts.floor === 0,
      `${tag} carry phase litter counts wrong: ${JSON.stringify(stMidCarry.litterCounts)}`,
    );
    const stEnd = plan.state(plan.duration);
    ok(
      stEnd.litterCounts.inBin === 28 && stEnd.litterCounts.floor === 0,
      `${tag} end phase litter counts wrong: ${JSON.stringify(stEnd.litterCounts)}`,
    );

    // 2b. Exact body gate (including solid Floor, Dustpan, Broom/Brush, WasteBin, Litter!).
    const bodyFrames = [];
    for (let f = 0; f <= endFrame; f += 15) bodyFrames.push(f);
    if (bodyFrames.at(-1) !== endFrame) bodyFrames.push(endFrame);
    const bodyRep = auditBodies({
      root,
      figures: fig,
      evalFrame: evalApply,
      frames: bodyFrames,
      stage: 'exact',
      things: true,
    });
    ok(
      bodyRep.ok,
      `${tag} auditBodies(exact, things:true) failed: ${bodyRep.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm@f${v.frame}`).join(', ')}`,
    );

    // 2c. Arm posture, motion envelope, hand flips.
    const armRep = auditArmPosture(fig, evalPose, 0, endFrame, { step: 3, fps: FPS });
    ok(armRep.ok, `${tag} auditArmPosture failed: ${armRep.violations.map((v) => v.message).join(' | ')}`);

    const envRep = auditMotionEnvelope(fig, evalPose, 0, endFrame);
    ok(envRep.ok, `${tag} auditMotionEnvelope failed: ${envRep.violations.map((v) => `${v.channel}=${v.measured}(lim ${v.limit})@f${v.frame}`).join(' | ')}`);

    const flipRep = auditHandFlips(fig, evalPose, 0, endFrame, { fps: FPS });
    ok(flipRep.ok, `${tag} auditHandFlips failed: ${flipRep.violations.map((v) => v.message).join(' | ')}`);

    summaryMetrics.push({
      tag,
      lipMm: (sweepRep.worst.lipGapM * 1000).toFixed(3),
      gripMm: (sweepRep.worst.gripM * 1000).toFixed(2),
      wrist: sweepRep.worst.wrist.toFixed(2),
      inBinPct: sweepRep.worst.litterInBinPct,
      remaining: sweepRep.worst.litterRemaining,
    });
    console.log(
      `  [PASS] ${tag}: lip=${(sweepRep.worst.lipGapM * 1000).toFixed(3)}mm grip=${(sweepRep.worst.gripM * 1000).toFixed(2)}mm wrist=${sweepRep.worst.wrist.toFixed(2)} bin=${sweepRep.worst.litterInBinPct}%`,
    );
  }
}

// ── 3. proveAudit() — Planted Fault Detection ────────────────────────────────

console.log('[test_dustpan_work] 3. proveAudit() planted fault checks...');
{
  const { fig, base, dustpan, broom, bin, litter } = buildStage(COHORT[1], 'crouch', 'ProveAudit');
  const plan = planDustpanSweep(fig, base, { mode: 'crouch', dustpan, broom, bin, litter, strokes: 4 });
  const proof = proveAudit(
    () => auditDustpanSweep(fig, plan, { fps: 30 }),
    [
      {
        name: 'lifted_lip_4mm',
        run: () => auditDustpanSweep(fig, plan, {
          fps: 30,
          observe: (t) => {
            plan.apply(t);
            dustpan.position.y += 0.004;
          },
        }),
      },
      {
        name: 'leftover_litter_on_floor',
        run: () => auditDustpanSweep(fig, plan, {
          fps: 30,
          observe: (t) => {
            plan.apply(t);
            litter.userData.api.place(0, 0, 0.45, 0, 0);
          },
        }),
      },
    ],
    { name: 'auditDustpanSweep' },
  );
  ok(proof.ok, `proveAudit failed: ${JSON.stringify(proof)}`);
}

// ── 4. 3-Order Bit-Exact Seek Parity ─────────────────────────────────────────

console.log('[test_dustpan_work] 4. 3-order bit-exact seek parity...');
for (const mode of DUSTPAN_MODES) {
  const { root, fig, base, dustpan, broom, bin, litter } = buildStage(COHORT[2], mode, `Seek_${mode}`);
  const plan = planDustpanSweep(fig, base, { mode, dustpan, broom, bin, litter, strokes: 4 });
  const endFrame = Math.ceil(plan.duration * FPS);
  const frames = [];
  for (let f = 0; f <= endFrame; f += 12) frames.push(f);
  if (frames.at(-1) !== endFrame) frames.push(endFrame);
  const buf = createPoseBuffer();
  const parity = auditSeekParity((f) => {
    applyDustpanSweep(plan, f / FPS, buf);
    root.updateMatrixWorld(true);
    return computeSceneSignature(root);
  }, frames, { seed: 4099 });
  ok(parity.ok, `seek parity failed for ${mode}: ${parity.mismatches?.length || 0} mismatches`);
}

// ── 5. Performance Check (<= 0.3 ms/frame) ───────────────────────────────────

console.log('[test_dustpan_work] 5. Performance benchmark...');
for (const mode of DUSTPAN_MODES) {
  const { fig, base, dustpan, broom, bin, litter } = buildStage(COHORT[2], mode, `Bench_${mode}`);
  const plan = planDustpanSweep(fig, base, { mode, dustpan, broom, bin, litter, strokes: 4 });
  const buf = createPoseBuffer();
  const N = 600;
  for (let i = 0; i < 60; i++) poseDustpanSweep(plan, (i / 60) % plan.duration, buf);
  const t0 = performance.now();
  for (let i = 0; i < N; i++) poseDustpanSweep(plan, (i / N) * plan.duration, buf);
  const msPose = (performance.now() - t0) / N;

  const t1 = performance.now();
  for (let i = 0; i < N; i++) applyDustpanSweep(plan, (i / N) * plan.duration, buf);
  const msApply = (performance.now() - t1) / N;

  console.log(`  [BENCH] ${mode}: pose=${msPose.toFixed(4)} ms/frame, apply=${msApply.toFixed(4)} ms/frame`);
  ok(msPose <= 0.3, `${mode} poseDustpanSweep too slow: ${msPose.toFixed(4)} ms/frame > 0.3 ms/frame`);
}

console.log(`[test_dustpan_work] PASS — ${checks} checks`);
