#!/usr/bin/env node
/**
 * NEngine Jogging & Natural Stair Climbing Verification Suite
 *
 * Verifies W2-2.11 (`src/characters/jog.js` & upgraded `src/characters/terrain_walk.js`):
 *   1. Contract & input validation for `planJog` / `poseJog` / `JOG_DEFAULTS` / `handrail`
 *   2. Jogging matrix across `small_shirt` (1.56 m), `mid_jacket` (1.72 m), and `tall_overcoat`
 *      (1.88 m, broad), all with `garments: 'continuous'`, `hands: 'articulated'`, `armPosture: 'relaxed'`:
 *        - Straight path + gentle curve + C² start/stop
 *        - Cadence 158–178 spm, forward trunk lean 6–11°, compact ~90–105° flexed arms
 *        - Genuine dual-foot flight phase on EVERY stride: `min(footLY, footRY) > 15 mm` for 12–28%
 *        - Dynamic `clothSwingForFigure()` garment lag active
 *        - `auditBodies({ stage: 'exact', things: true })`: 0 violations (with solid floor)
 *        - `auditMotionEnvelope({ tier: 'expressive', limits: JOG_ENVELOPE_LIMITS })`: 0 violations
 *        - `auditArmPosture`: 0 violations, `auditHandFlips`: 0 violations
 *   3. Stair ascent & descent matrix (with real solid stairs + floor + cylindrical handrail mesh)
 *      across all 3 dressed reference figures (`armPosture: 'relaxed'`):
 *        - Zero tread skating (`maxSlip <= 2.5 mm`)
 *        - Forward trunk lean 12–18° ascending, upright/controlled descending (< 6°)
 *        - Real rear-leg plantarflexion push-off before swing clearance + zero riser/tread clip
 *        - Smooth handrail sliding contact (`<= 4 mm` gap, `0` penetration, relaxed wrist, auto-side)
 *        - `auditBodies({ stage: 'exact', things: true })`: 0 violations (including handrail mesh!)
 *        - `auditMotionEnvelope`, `auditArmPosture`, `auditHandFlips`: 0 violations
 *   4. 3-order bit-exact seek parity (forward, reverse, shuffled) for jogging and stairs+handrail
 */

import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { THREE, createAtelier } from '../src/core/index.js';
import { createFigure } from '../src/characters/figures.js';
import { createPoseBuffer } from '../src/characters/pose_schema.js';
import { auditArmPosture } from '../src/characters/arm_posture.js';
import {
  JOG_DEFAULTS,
  JOG_ENVELOPE_LIMITS,
  planJog,
  poseJog,
  applyJog,
  measureJogFlight,
} from '../src/characters/jog.js';
import {
  TERRAIN_LIMITS,
  flightGround,
  planTerrainWalk,
  applyTerrainWalk,
  auditTerrainWalk,
  measureHandrailContact,
} from '../src/characters/terrain_walk.js';
import { auditBodies } from '../src/validation/body_gate.js';
import { auditMotionEnvelope } from '../src/validation/motion_envelope.js';
import { auditHandFlips } from '../src/validation/motion_continuity.js';
import { computeSceneSignature, shuffled } from '../src/validation/physics_audit.js';

const K = createAtelier('archival_paper');
const FPS = 60;
const COHORT = Object.freeze([
  { label: 'small_shirt', height: 1.56, build: 0.96, coat: 'shirt' },
  { label: 'mid_jacket', height: 1.72, build: 1.00, coat: 'jacket' },
  { label: 'tall_overcoat', height: 1.88, build: 1.14, coat: 'overcoat' },
]);

let checks = 0;
const ok = (cond, msg) => {
  checks++;
  assert.ok(cond, msg);
};

function makeDressedFigure(root, spec, name) {
  return createFigure(K, root, {
    name,
    height: spec.height,
    build: spec.build,
    coat: spec.coat,
    garments: 'continuous',
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
  });
}

function measureTrunkLeanDeg(fig, yawSign = 1) {
  fig.root.updateWorldMatrix(true, true);
  const hips = fig.hips.getWorldPosition(new THREE.Vector3());
  const cerv = fig.cervical.getWorldPosition(new THREE.Vector3());
  const dy = cerv.y - hips.y;
  const yaw = fig.pose.root.yaw || 0;
  const fwd = (cerv.x - hips.x) * Math.sin(yaw) + (cerv.z - hips.z) * Math.cos(yaw);
  return (Math.atan2(fwd * yawSign, dy) * 180) / Math.PI;
}

function measureElbowFlexDeg(fig) {
  fig.root.updateWorldMatrix(true, true);
  return fig.arms.map((arm) => {
    const s = arm.start.getWorldPosition(new THREE.Vector3());
    const e = arm.joint.getWorldPosition(new THREE.Vector3());
    const w = arm.end.getWorldPosition(new THREE.Vector3());
    return (e.clone().sub(s).angleTo(w.sub(e)) * 180) / Math.PI;
  });
}

function addRailCylinder(root, line, radius) {
  const A = new THREE.Vector3(...line[0]);
  const B = new THREE.Vector3(...line[1]);
  const dir = B.clone().sub(A);
  const len = dir.length();
  const mid = A.clone().add(B).multiplyScalar(0.5);
  const m = new THREE.Mesh(
    new THREE.CylinderGeometry(radius, radius, len, 18),
    K.mat('#7A5C3E', 0.55, 0.05),
  );
  m.position.copy(mid);
  m.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
  m.name = 'Handrail';
  root.add(m);
  return m;
}

function addStairSolids(root, flight) {
  for (let k = 0; k < flight.steps; k++) {
    const h = (k + 1) * flight.rise;
    const d = k === flight.steps - 1 ? 2.5 : flight.run;
    const box = K.boxOn(root, K.mat('#B8B0A4', 0.9, 0), 0, 0, k * flight.run + d / 2, 1.4, h, d);
    box.name = `Step_${k}`;
  }
  const floor = K.boxOn(root, K.mat('#C8BFB0', 0.9, 0), 0, -0.05, -1.0, 2.0, 0.05, 2.0);
  floor.name = 'Floor';
}

// ── 1. Contract & Error Handling ─────────────────────────────────────────────

function testContracts() {
  console.log('[test_jog_and_stairs] 1. Contract & error handling...');
  ok(JOG_DEFAULTS.speed >= 2.2 && JOG_DEFAULTS.speed <= 3.4, 'JOG_DEFAULTS.speed in [2.2, 3.4]');
  ok(JOG_DEFAULTS.cadence >= 158 && JOG_DEFAULTS.cadence <= 178, 'JOG_DEFAULTS.cadence in [158, 178]');
  ok(TERRAIN_LIMITS.drift <= 0.0025, 'TERRAIN_LIMITS.drift enforces <= 2.5 mm slip');
  ok(TERRAIN_LIMITS.railGap <= 0.004, 'TERRAIN_LIMITS.railGap enforces <= 4 mm gap');
  ok(typeof measureHandrailContact === 'function', 'measureHandrailContact exported');

  const root = new THREE.Group();
  const fig = makeDressedFigure(root, COHORT[1], 'ContractFig');
  assert.throws(() => planJog(null, [[0, 0], [0, 5]]), TypeError); checks++;
  assert.throws(() => planJog(fig, null), TypeError); checks++;
  assert.throws(() => planJog(fig, [[0, 0], [0, 0.1]]), RangeError); checks++;
  assert.throws(() => planJog(fig, [[0, 0], [0, 6]], { speed: 10 }), RangeError); checks++;
  assert.throws(() => planJog(fig, [[0, 0], [0, 6]], { cadence: 90 }), RangeError); checks++;
  assert.throws(() => poseJog(null, 0), TypeError); checks++;
  const p = planJog(fig, [[0, 0], [0, 6]]);
  assert.throws(() => poseJog(p, Number.NaN), RangeError); checks++;
  assert.throws(() => planTerrainWalk(fig, { ground: flightGround({ steps: 4 }), waypoints: [[0, -1], [0, 2]], handrail: { line: [[0, 0, 0]] } }), TypeError); checks++;
}

// ── 2. Jogging Matrix (3 Dressed Figures × Straight + Gentle Curve) ──────────

function testJogMatrix() {
  console.log('[test_jog_and_stairs] 2. Jogging matrix (straight + curve across 3 dressed figures)...');
  const paths = [
    ['straight', [[0, 0], [0, 8.5]]],
    ['curve', [[0, 0], [0, 4.5], [3.2, 8.5]]],
  ];
  const summary = [];

  for (const spec of COHORT) {
    for (const [pname, waypoints] of paths) {
      const tag = `jog|${spec.label}|${pname}`;
      const root = new THREE.Group();
      const floor = K.boxOn(root, K.mat('#C8BFB0', 0.9, 0), 1.5, -0.05, 4.5, 10, 0.05, 14);
      floor.name = 'Floor';
      const fig = makeDressedFigure(root, spec, `Jog_${spec.label}_${pname}`);
      const plan = planJog(fig, waypoints);
      const buf = createPoseBuffer();

      // Speed, cadence, flight phase on EVERY stride.
      ok(plan.speed >= 2.2 && plan.speed <= 3.4, `${tag}: speed ${plan.speed.toFixed(2)} in [2.2, 3.4]`);
      ok(plan.cadence >= 158 && plan.cadence <= 178, `${tag}: cadence ${plan.cadence.toFixed(1)} in [158, 178]`);

      const flt = measureJogFlight(fig, plan, { fps: 120, threshold: 0.015 });
      ok(flt.strideCount >= 4, `${tag}: expected >= 4 strides (got ${flt.strideCount})`);
      ok(
        flt.everyStrideHasFlight,
        `${tag}: every stride must have min(footLY, footRY) > 15 mm for 12–28% (min=${(flt.minFlightRatio * 100).toFixed(1)}%, max=${(flt.maxFlightRatio * 100).toFixed(1)}%, peak=${(flt.maxBothSoleY * 1000).toFixed(1)} mm)`,
      );

      // Start & stop quiet standing checks + cruise biomechanics (lean, compact elbows, cloth lag, floor contact).
      const pStart = applyJog(fig, plan, 0, buf);
      ok(pStart.feet[0].planted && pStart.feet[1].planted, `${tag}: both feet planted at start`);
      ok(Math.abs(fig.state.feet[0].soleY) < 0.004 && Math.abs(fig.state.feet[1].soleY) < 0.004, `${tag}: start feet on floor`);

      const pEnd = applyJog(fig, plan, plan.duration, buf);
      ok(pEnd.feet[0].planted && pEnd.feet[1].planted, `${tag}: both feet planted at stop`);
      ok(Math.abs(fig.state.feet[0].soleY) < 0.004 && Math.abs(fig.state.feet[1].soleY) < 0.004, `${tag}: end feet on floor`);

      let maxClothLag = 0;
      let minSoleY = Infinity;
      const cruiseLeans = [];
      const cruiseElbows = [];
      for (let f = 0; f <= plan.endFrame; f += 2) {
        const t = f / FPS;
        const p = applyJog(fig, plan, t, buf);
        minSoleY = Math.min(minSoleY, fig.state.feet[0].soleY, fig.state.feet[1].soleY);
        if (p.garmentLag) {
          maxClothLag = Math.max(maxClothLag, Math.abs(p.garmentLag.hemZ || 0), Math.abs(p.garmentLag.trailPitch || 0));
        }
        if (t >= 0.35 * plan.duration && t <= 0.65 * plan.duration) {
          cruiseLeans.push(measureTrunkLeanDeg(fig, 1));
          cruiseElbows.push(...measureElbowFlexDeg(fig));
        }
      }
      const meanLean = cruiseLeans.reduce((a, b) => a + b, 0) / cruiseLeans.length;
      const minElbow = Math.min(...cruiseElbows);
      const maxElbow = Math.max(...cruiseElbows);
      ok(minSoleY >= -0.0025, `${tag}: foot penetrated floor (${(minSoleY * 1000).toFixed(2)} mm)`);
      ok(meanLean >= 5.5 && meanLean <= 11.5, `${tag}: forward trunk lean ${meanLean.toFixed(1)}° in [5.5, 11.5]°`);
      ok(minElbow >= 85 && maxElbow <= 110, `${tag}: compact flexed arms ${minElbow.toFixed(0)}–${maxElbow.toFixed(0)}° in [85, 110]°`);
      ok(maxClothLag > 0.01, `${tag}: clothSwingForFigure garmentLag active (${maxClothLag.toFixed(3)})`);

      // Full audit suite: auditBodies(exact, things: true), auditMotionEnvelope, auditArmPosture, auditHandFlips.
      const frames = [];
      for (let f = 0; f <= plan.endFrame; f += 12) frames.push(f);
      if (frames.at(-1) !== plan.endFrame) frames.push(plan.endFrame);
      const evalF = (f) => poseJog(plan, f / FPS, buf);

      const bodyRep = auditBodies({
        root,
        figures: fig,
        evalFrame: (f) => applyJog(fig, plan, f / FPS, buf),
        frames,
        stage: 'exact',
        things: true,
      });
      ok(
        bodyRep.ok,
        `${tag}: auditBodies(exact, things:true) failed: ${bodyRep.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm@f${v.frame}`).join(', ')}`,
      );

      const envRep = auditMotionEnvelope(fig, evalF, 0, plan.endFrame, {
        fps: FPS,
        tier: 'expressive',
        limits: JOG_ENVELOPE_LIMITS,
      });
      ok(
        envRep.ok,
        `${tag}: auditMotionEnvelope failed: ${envRep.violations.map((v) => `${v.code}=${v.measured.toFixed(2)}/${v.limit}@f${v.frame}`).join(', ')}`,
      );

      const armRep = auditArmPosture(fig, evalF, 0, plan.endFrame, { step: 3, fps: FPS });
      ok(armRep.ok, `${tag}: auditArmPosture failed: ${armRep.violations.map((v) => v.message).join(' | ')}`);

      const flipRep = auditHandFlips(fig, evalF, 0, plan.endFrame, { fps: FPS });
      ok(flipRep.ok, `${tag}: auditHandFlips failed: ${flipRep.violations.map((v) => v.message).join(' | ')}`);

      summary.push(`${spec.label}/${pname}: cad=${Math.round(plan.cadence)}spm flt=${(flt.minFlightRatio * 100).toFixed(1)}-${(flt.maxFlightRatio * 100).toFixed(1)}% peak=${Math.round(flt.maxBothSoleY * 1000)}mm lean=${meanLean.toFixed(1)}deg`);
    }
  }
  console.log('  Jog summary:\n    ' + summary.join('\n    '));
}

// ── 3. Stair Ascent & Descent + Handrail Matrix ──────────────────────────────

function testStairsMatrix() {
  console.log('[test_jog_and_stairs] 3. Stair ascent & descent + handrail matrix (3 dressed figures)...');
  const flight = { rise: 0.17, run: 0.29, steps: 5 };
  const ground = flightGround(flight);
  const railLine = [[-0.42, 0.92, -0.15], [-0.42, 0.92 + flight.steps * flight.rise, flight.steps * flight.run - 0.15]];
  const railRadius = 0.022;
  const summary = [];

  for (const spec of COHORT) {
    for (const down of [false, true]) {
      for (const useRail of [true, false]) {
        const tag = `stairs|${spec.label}|${down ? 'down' : 'up'}|${useRail ? 'rail' : 'free'}`;
        const root = new THREE.Group();
        addStairSolids(root, flight);
        if (useRail) addRailCylinder(root, railLine, railRadius);
        const fig = makeDressedFigure(root, spec, `Stairs_${spec.label}_${down ? 'dn' : 'up'}_${useRail ? 'r' : 'f'}`);
        const waypoints = down ? [[0, 2.3], [0, -1.0]] : [[0, -1.0], [0, 2.3]];
        const plan = planTerrainWalk(fig, {
          ground,
          waypoints,
          handrail: useRail ? { line: railLine, radius: railRadius } : null,
        });

        if (useRail) {
          ok(plan.handrail && plan.handrail.hand === (down ? 1 : 0), `${tag}: auto-selected near-side hand (${plan.handrail?.hand})`);
        }

        // Measure stair biomechanics: trunk lean, rear-leg plantarflexion push-off, cloth lag.
        const stSteps = plan.gait.steps.filter((st) => st.tread);
        const t0 = stSteps[0].strike;
        const t1 = stSteps[stSteps.length - 1].strike;
        const leans = [];
        let maxPlantarDeg = 0;
        let maxClothLag = 0;
        for (let f = 0; f <= plan.endFrame; f += 2) {
          const t = f / FPS;
          const pose = plan.pose(f);
          fig.applyPose(pose);
          if (pose.garmentLag) {
            maxClothLag = Math.max(maxClothLag, Math.abs(pose.garmentLag.hemZ || 0), Math.abs(pose.garmentLag.trailPitch || 0));
          }
          if (t >= t0 && t <= t1) {
            leans.push(measureTrunkLeanDeg(fig, 1));
            for (let i = 0; i < 2; i++) {
              if (pose.feet[i].planted) maxPlantarDeg = Math.max(maxPlantarDeg, ((pose.feet[i].pitch || 0) * 180) / Math.PI);
            }
          }
        }
        const minLean = Math.min(...leans);
        const maxLean = Math.max(...leans);
        const meanLean = leans.reduce((a, b) => a + b, 0) / leans.length;
        if (!down) {
          ok(minLean >= 11.5 && maxLean <= 18.5 && meanLean >= 12.0 && meanLean <= 18.0, `${tag}: ascent forward trunk lean ${minLean.toFixed(1)}–${maxLean.toFixed(1)}° (mean ${meanLean.toFixed(1)}°) in 12–18°`);
          ok(maxPlantarDeg >= 24, `${tag}: rear-leg plantarflexion push-off ${maxPlantarDeg.toFixed(1)}° >= 24°`);
        } else {
          ok(meanLean >= 1.5 && meanLean <= 6.5, `${tag}: descent upright/controlled trunk lean ${meanLean.toFixed(1)}° in [1.5, 6.5]°`);
        }
        ok(maxClothLag > 0.002, `${tag}: clothSwingForFigure garmentLag active (${maxClothLag.toFixed(4)})`);

        // Terrain walk audit (foot slip <= 2.5 mm, zero riser clip, handrail gap <= 4 mm & 0 pen & relaxed wrist).
        const tw = auditTerrainWalk(fig, plan);
        ok(tw.ok, `${tag}: auditTerrainWalk failed: ${tw.violations.map((v) => `${v.code}:${v.measured?.toFixed(4)}`).join(', ')}`);
        ok(tw.maxSlip <= 0.0025, `${tag}: stance foot slip ${(tw.maxSlip * 1000).toFixed(2)} mm <= 2.5 mm`);
        ok(tw.nosing >= 0.012, `${tag}: nosing clearance ${(tw.nosing * 1000).toFixed(1)} mm >= 12 mm`);
        if (useRail) {
          ok(tw.handrail && tw.handrail.samples >= 60, `${tag}: sustained handrail contact (${tw.handrail?.samples} samples)`);
          ok(tw.handrail.maxGap <= 0.004, `${tag}: handrail gap ${(tw.handrail.maxGap * 1000).toFixed(2)} mm <= 4 mm`);
          ok(tw.handrail.maxPenetration <= 0.0005, `${tag}: handrail penetration ${(tw.handrail.maxPenetration * 1000).toFixed(2)} mm == 0`);
        }

        // Exact body gate WITH solid stairs, floor, AND handrail mesh!
        const frames = [];
        for (let f = 0; f <= plan.endFrame; f += 12) frames.push(f);
        if (frames.at(-1) !== plan.endFrame) frames.push(plan.endFrame);
        const bodyRep = auditBodies({
          root,
          figures: fig,
          evalFrame: (f) => applyTerrainWalk(fig, plan, f),
          frames,
          stage: 'exact',
          things: true,
        });
        ok(
          bodyRep.ok,
          `${tag}: auditBodies(exact, things:true) failed: ${bodyRep.violations.map((v) => `${v.partA}/${v.partB || v.with}=${Math.round(v.measured * 1000)}mm@f${v.frame}`).join(', ')}`,
        );

        const evalF = (f) => plan.pose(f);
        const envRep = auditMotionEnvelope(fig, evalF, 0, plan.endFrame, { fps: FPS, tier: 'everyday' });
        ok(
          envRep.ok,
          `${tag}: auditMotionEnvelope failed: ${envRep.violations.map((v) => `${v.code}=${v.measured.toFixed(2)}/${v.limit}@f${v.frame}`).join(', ')}`,
        );

        const armRep = auditArmPosture(fig, evalF, 0, plan.endFrame, { step: 3, fps: FPS });
        ok(armRep.ok, `${tag}: auditArmPosture failed: ${armRep.violations.map((v) => v.message).join(' | ')}`);

        const flipRep = auditHandFlips(fig, evalF, 0, plan.endFrame, { fps: FPS });
        ok(flipRep.ok, `${tag}: auditHandFlips failed: ${flipRep.violations.map((v) => v.message).join(' | ')}`);

        if (useRail) {
          summary.push(
            `${spec.label}/${down ? 'down' : 'up'}: slip=${(tw.maxSlip * 1000).toFixed(2)}mm nosing=${Math.round(tw.nosing * 1000)}mm lean=${meanLean.toFixed(1)}deg railGap=${(tw.handrail.maxGap * 1000).toFixed(2)}mm pen=${(tw.handrail.maxPenetration * 1000).toFixed(2)}mm wrist=${tw.handrail.maxWristDeg.toFixed(1)}deg`,
          );
        }
      }
    }
  }
  console.log('  Stairs+handrail summary:\n    ' + summary.join('\n    '));
}

// ── 4. 3-Order Bit-Exact Seek Parity ─────────────────────────────────────────

function testSeekParity() {
  console.log('[test_jog_and_stairs] 4. 3-order bit-exact seek parity (forward, reverse, shuffled)...');
  // Jog seek parity (dressed tall_overcoat with continuous dynamic cloth!).
  {
    const root = new THREE.Group();
    const fig = makeDressedFigure(root, COHORT[2], 'JogSeek');
    const plan = planJog(fig, [[0, 0], [0, 4.5], [2.5, 8.0]]);
    const buf = createPoseBuffer();
    const frames = Array.from({ length: 15 }, (_, k) => Math.round((k * plan.endFrame) / 14));
    const idx = frames.map((_, k) => k);
    const evalOrder = (order) => {
      const sigs = new Array(frames.length);
      for (const k of order) {
        applyJog(fig, plan, frames[k] / FPS, buf);
        sigs[k] = computeSceneSignature(fig.root);
      }
      return sigs;
    };
    const fwd = evalOrder(idx);
    assert.deepEqual(evalOrder(idx.slice().reverse()), fwd, 'jog reverse seek parity'); checks++;
    assert.deepEqual(evalOrder(shuffled(idx, 2026)), fwd, 'jog shuffled seek parity'); checks++;
  }

  // Stairs + handrail seek parity (dressed mid_jacket with continuous dynamic cloth!).
  {
    const root = new THREE.Group();
    const flight = { rise: 0.17, run: 0.29, steps: 5 };
    const railLine = [[-0.42, 0.92, -0.15], [-0.42, 0.92 + 5 * 0.17, 5 * 0.29 - 0.15]];
    const fig = makeDressedFigure(root, COHORT[1], 'StairSeek');
    const plan = planTerrainWalk(fig, {
      ground: flightGround(flight),
      waypoints: [[0, -1.0], [0, 2.3]],
      handrail: { line: railLine, radius: 0.022 },
    });
    const frames = Array.from({ length: 15 }, (_, k) => Math.round((k * plan.endFrame) / 14));
    const idx = frames.map((_, k) => k);
    const evalOrder = (order) => {
      const sigs = new Array(frames.length);
      for (const k of order) {
        applyTerrainWalk(fig, plan, frames[k]);
        sigs[k] = computeSceneSignature(fig.root);
      }
      return sigs;
    };
    const fwd = evalOrder(idx);
    assert.deepEqual(evalOrder(idx.slice().reverse()), fwd, 'stairs+handrail reverse seek parity'); checks++;
    assert.deepEqual(evalOrder(shuffled(idx, 1729)), fwd, 'stairs+handrail shuffled seek parity'); checks++;
  }
}

export async function runJogAndStairsTests() {
  checks = 0;
  testContracts();
  testJogMatrix();
  testStairsMatrix();
  testSeekParity();
  console.log(`Jog and stairs suite passed (${checks} checks).`);
  return checks;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) await runJogAndStairsTests();
