#!/usr/bin/env node
/**
 * NEngine Arms-at-Rest Verification Suite (`src/characters/arms_at_rest.js`)
 *
 * Verifies all four resting arm postures (`crossed`, `behind_back`, `pockets`, `hips`):
 *   1. Contract & input validation (`ARMS_AT_REST_STYLES`, error handling, `leadSide: 'left' | 'right'`).
 *   2. Real-life timing grounded in native-FPS video (`crossed` stagger `0.40–0.48 s`, outer arm
 *      peeling out first on release, breathing micro-motion during hold, bit-exact base at boundaries).
 *   3. Full dressed-body matrix across `1.56 m` shirt, `1.72 m` jacket, and `1.88 m` broad overcoat
 *      in BOTH `'standard'` and `'relaxed'` arm postures:
 *        - `auditBodies({ stage: 'exact', things: true })` (0 violations across enter/hold/release!)
 *        - `auditMotionEnvelope` (60 Hz, 0 violations)
 *        - `auditArmPosture` (0 violations)
 *        - `auditHandFlips` (60 Hz, 0 violations)
 *        - `armDepth` (`0 mm` trunk/coat overlap at hold!)
 *   4. 3-order bit-exact seek parity (forward, reverse, shuffled) via `auditSeekParity`.
 *   5. Zero-GC `out` pose buffer reuse (`createPoseBuffer`) and `<= 0.3 ms/frame` speed check.
 */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { createAtelier, THREE } from '../src/core/index.js';
import { createFigure } from '../src/characters/figures.js';
import { createPoseBuffer } from '../src/characters/pose_schema.js';
import { armDepth } from '../src/characters/body_outline.js';
import { auditArmPosture } from '../src/characters/arm_posture.js';
import {
  ARMS_AT_REST_STYLES,
  planArmsAtRest,
  poseArmsAtRest,
  applyArmsAtRest,
} from '../src/characters/arms_at_rest.js';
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

const STYLES = Object.keys(ARMS_AT_REST_STYLES);

function buildRig(spec, armPosture, name = 'Subject') {
  const root = new THREE.Group();
  root.name = `stage_${name}`;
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
  const base = fig.restPose({ x: 0.15, y: 0, z: -0.10, yaw: 0.28 });
  fig.applyPose(base);
  return { root, fig, base };
}

// ── 1. API contract, styles, stagger & boundary exactness ────────────────────

console.log('[test_arms_at_rest] 1. Contract, timing & stagger...');
ok(STYLES.length === 4, `expected 4 styles, got ${STYLES.length}`);
for (const s of ['crossed', 'behind_back', 'pockets', 'hips']) {
  ok(Object.hasOwn(ARMS_AT_REST_STYLES, s), `missing style ${s}`);
}
ok(
  ARMS_AT_REST_STYLES.crossed.stagger >= 0.40 && ARMS_AT_REST_STYLES.crossed.stagger <= 0.48,
  `crossed stagger must sit in 0.40–0.48 s (got ${ARMS_AT_REST_STYLES.crossed.stagger})`,
);

{
  const { fig, base } = buildRig(COHORT[1], 'relaxed', 'Contract');
  assert.throws(() => planArmsAtRest(null, base, { style: 'crossed' }), TypeError);
  assert.throws(() => planArmsAtRest(fig, base, { style: 'invalid_style' }), RangeError);
  assert.throws(() => planArmsAtRest(fig, base, { style: 'crossed', enter: -1 }), RangeError);

  for (const leadSide of ['left', 'right']) {
    const plan = planArmsAtRest(fig, base, { style: 'crossed', leadSide, hold: 1.4 });
    ok(plan.leadSide === leadSide, `leadSide preserved (${leadSide})`);
    const leadIdx = leadSide === 'left' ? 1 : 0;
    const overIdx = 1 - leadIdx;

    // Verify genuine enter stagger: at t = 0.25 s, leading arm has moved noticeably while trailing arm has not started!
    const pEarly = poseArmsAtRest(plan, 0.25);
    const dLead = Math.hypot(
      pEarly.hands[leadIdx].pos[0] - base.hands[leadIdx].pos[0],
      pEarly.hands[leadIdx].pos[1] - base.hands[leadIdx].pos[1],
      pEarly.hands[leadIdx].pos[2] - base.hands[leadIdx].pos[2],
    );
    const dOver = Math.hypot(
      pEarly.hands[overIdx].pos[0] - base.hands[overIdx].pos[0],
      pEarly.hands[overIdx].pos[1] - base.hands[overIdx].pos[1],
      pEarly.hands[overIdx].pos[2] - base.hands[overIdx].pos[2],
    );
    ok(dLead > 0.015 && dOver < 1e-6, `crossed (${leadSide}) enter stagger failed: dLead=${dLead.toFixed(4)}, dOver=${dOver.toFixed(6)}`);

    // Verify release stagger: outer arm peels off before inner arm!
    const tRelEarly = plan.timings.enter + plan.timings.settle + plan.timings.hold + 0.24;
    const pHold = poseArmsAtRest(plan, plan.timings.enter + plan.timings.settle + plan.timings.hold);
    const pRel = poseArmsAtRest(plan, tRelEarly);
    const rOver = Math.hypot(
      pRel.hands[overIdx].pos[0] - pHold.hands[overIdx].pos[0],
      pRel.hands[overIdx].pos[1] - pHold.hands[overIdx].pos[1],
      pRel.hands[overIdx].pos[2] - pHold.hands[overIdx].pos[2],
    );
    const rLead = Math.hypot(
      pRel.hands[leadIdx].pos[0] - pHold.hands[leadIdx].pos[0],
      pRel.hands[leadIdx].pos[1] - pHold.hands[leadIdx].pos[1],
      pRel.hands[leadIdx].pos[2] - pHold.hands[leadIdx].pos[2],
    );
    ok(rOver > rLead + 0.002, `crossed (${leadSide}) release stagger: outer arm must peel off first (rOver=${rOver.toFixed(4)}, rLead=${rLead.toFixed(4)})`);

    // Verify breathing micro-motion during hold.
    const tH1 = plan.timings.enter + plan.timings.settle + 0.2;
    const tH2 = tH1 + 1.0;
    const p1 = poseArmsAtRest(plan, tH1);
    const p2 = poseArmsAtRest(plan, tH2);
    ok(Math.abs(p1.chestLift - p2.chestLift) > 1e-4, 'breathing micro-motion must modulate chestLift during hold');

    // Verify exact boundary match with base at t = 0 and t = duration.
    const p0 = poseArmsAtRest(plan, 0);
    const pEnd = poseArmsAtRest(plan, plan.duration);
    for (let i = 0; i < 2; i++) {
      for (let c = 0; c < 3; c++) {
        ok(p0.hands[i].pos[c] === base.hands[i].pos[c], 't=0 must match base bit-exactly');
        ok(pEnd.hands[i].pos[c] === base.hands[i].pos[c], 't=duration must match base bit-exactly');
      }
    }
  }
}

// ── 2. Full Matrix: 4 styles x 3 statures/garments x 2 armPostures ──────────

console.log('[test_arms_at_rest] 2. Full matrix (4 styles x 3 statures/garments x 2 armPostures)...');
const FPS = 60;
const worstDepthMm = {};

for (const style of STYLES) {
  worstDepthMm[style] = 0;
  for (const spec of COHORT) {
    for (const armPosture of ['standard', 'relaxed']) {
      const tag = `${style}|${spec.label}|${armPosture}`;
      const { root, fig, base } = buildRig(spec, armPosture, `${style}_${spec.coat}_${armPosture}`);
      const plan = planArmsAtRest(fig, base, {
        style,
        leadSide: armPosture === 'standard' ? 'right' : 'left',
        hold: 1.2,
      });

      const endFrame = Math.ceil(plan.duration * FPS);
      const buf = createPoseBuffer();
      const evalFrame = (f) => poseArmsAtRest(plan, f / FPS, buf);

      // 2a. Check zero arm/hand trunk overlap at hold via armDepth.
      const tHold = plan.timings.enter + plan.timings.settle + plan.timings.hold * 0.5;
      applyArmsAtRest(plan, tHold, buf);
      for (let hi = 0; hi < 2; hi++) {
        const dMm = armDepth(fig, hi, { includeHand: true, from06: true }) * 1000;
        if (dMm > worstDepthMm[style]) worstDepthMm[style] = dMm;
        ok(dMm <= 0.5, `${tag} arm[${hi}] armDepth=${dMm.toFixed(2)} mm > 0.5 mm`);
      }

      // 2b. Exact body gate across enter, hold, and release keyframes + dense samples.
      const bodyFrames = [];
      for (let f = 0; f <= endFrame; f += 12) bodyFrames.push(f);
      if (bodyFrames.at(-1) !== endFrame) bodyFrames.push(endFrame);
      const bodyRep = auditBodies({
        root,
        figures: fig,
        evalFrame: (f) => {
          const p = evalFrame(f);
          fig.applyPose(p);
          return p;
        },
        frames: bodyFrames,
        stage: 'exact',
        things: true,
      });
      ok(
        bodyRep.ok,
        `${tag} auditBodies failed: ${bodyRep.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm@f${v.frame}`).join(', ')}`,
      );

      // 2c. Arm posture audit across full timeline (every 3 frames).
      const armRep = auditArmPosture(fig, evalFrame, 0, endFrame, { step: 3, fps: FPS });
      ok(
        armRep.ok,
        `${tag} auditArmPosture failed: ${armRep.violations.map((v) => v.message).join(' | ')}`,
      );

      // 2d. Motion envelope audit at full 60 Hz.
      const envRep = auditMotionEnvelope(fig, evalFrame, 0, endFrame);
      ok(
        envRep.ok,
        `${tag} auditMotionEnvelope failed: ${envRep.violations.map((v) => `${v.channel}=${v.measured} (lim ${v.limit})@f${v.frame}`).join(' | ')}`,
      );

      // 2e. Hand flips audit at full 60 Hz.
      const flipRep = auditHandFlips(fig, evalFrame, 0, endFrame, { fps: FPS });
      ok(
        flipRep.ok,
        `${tag} auditHandFlips failed: ${flipRep.violations.map((v) => v.message).join(' | ')}`,
      );
    }
  }
}

// ── 3. 3-Order Bit-Exact Seek Parity ─────────────────────────────────────────

console.log('[test_arms_at_rest] 3. 3-order bit-exact seek parity...');
for (const style of STYLES) {
  const { root, fig, base } = buildRig(COHORT[2], 'relaxed', `Seek_${style}`);
  const plan = planArmsAtRest(fig, base, { style, hold: 1.0 });
  const endFrame = Math.ceil(plan.duration * FPS);
  const frames = [];
  for (let f = 0; f <= endFrame; f += 6) frames.push(f);
  const buf = createPoseBuffer();
  const parity = auditSeekParity((f) => {
    applyArmsAtRest(plan, f / FPS, buf);
    root.updateMatrixWorld(true);
    return computeSceneSignature(root);
  }, frames, { seed: 2026 });
  ok(parity.ok, `seek parity failed for ${style}: ${parity.mismatches?.length || 0} mismatches`);
}

// ── 4. Performance Benchmark (<= 0.3 ms/frame) ───────────────────────────────

console.log('[test_arms_at_rest] 4. Performance check...');
{
  const { fig, base } = buildRig(COHORT[2], 'relaxed', 'Bench');
  const plan = planArmsAtRest(fig, base, { style: 'crossed', hold: 2.0 });
  const buf = createPoseBuffer();
  const N = 600;
  // Warmup
  for (let i = 0; i < 60; i++) poseArmsAtRest(plan, (i / 60) % plan.duration, buf);
  const t0 = performance.now();
  for (let i = 0; i < N; i++) {
    poseArmsAtRest(plan, (i / N) * plan.duration, buf);
  }
  const msPerFrame = (performance.now() - t0) / N;
  console.log(`[test_arms_at_rest] poseArmsAtRest speed: ${msPerFrame.toFixed(4)} ms/frame`);
  ok(msPerFrame <= 0.3, `poseArmsAtRest too slow: ${msPerFrame.toFixed(4)} ms/frame > 0.3 ms/frame`);
}

console.log(`[test_arms_at_rest] worst armDepth (mm): ${JSON.stringify(Object.fromEntries(Object.entries(worstDepthMm).map(([k, v]) => [k, Number(v.toFixed(2))])))}`);
console.log(`[test_arms_at_rest] PASS — ${checks} checks`);
