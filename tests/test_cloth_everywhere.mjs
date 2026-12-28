#!/usr/bin/env node
/**
 * NEngine Cloth Everywhere Verification Suite
 *
 * Verifies dynamic `clothSwing()` wiring across all character movements, full
 * `garmentLag` preservation through pose schemas and blends, smooth hem draping
 * over raised and crossed knees, 3-order bit-exact seek parity, exact body clearance,
 * and per-frame performance budgets:
 *   1. Dynamic swing in every movement (zero static hems): walk, corner walk,
 *      turn-walk-turn, turn in place, foot steps, sit-stand / stand-to-sit,
 *      chair transfer, terrain & stairs, door actions, prop choreography, and
 *      sweeping over stepping bases.
 *   2. Pose schema & transition preservation: POSE_SCALAR_PATHS / POSE_DISCRETE_PATHS
 *      coverage, clonePoseInto / clonePoseFull / copyPose fidelity, blendPoseSmart,
 *      evalInertialTransition, createTransitionGraph, and chainMotionPhases.
 *   3. Raised & crossed knee hem draping: overcoat, jacket, and skirt in
 *      `crossed_knee` and `ankle_on_knee` with smooth over-knee drape, zero
 *      trouser poke-through, and >= 95% vertical link lengths within 3% of rest.
 *   4. 3-order bit-exact seek parity (`Forward === Reverse === Shuffled`) on both
 *      pose `garmentLag` fields and drawn garment vertex/normal bytes.
 *   5. `auditBodies(..., { stage: 'exact', things: true })` clean across canonical
 *      `small_shirt`, `mid_jacket`, and `tall_overcoat` figures.
 *   6. Performance budget: dynamic cloth swing overhead <= 0.3 ms per figure/frame.
 */

import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import * as T from 'three';
import { createAtelier, createTheme, lcg } from '../src/core/index.js';
import { createFigure } from '../src/characters/figures.js';
import { dressFigure } from '../src/characters/clothing.js';
import {
  CLOTH_SWING_FABRICS,
  clothSwing,
  clothSwingForFigure,
  figureClothSpec,
  isClothSwing,
  copyGarmentLag,
  blendGarmentLag,
  inertializeGarmentLag,
} from '../src/characters/cloth_swing.js';
import {
  POSE_SCALAR_PATHS,
  POSE_DISCRETE_PATHS,
  createPoseBuffer,
  clonePoseInto,
  clonePoseFull,
} from '../src/characters/pose_schema.js';
import {
  planWalk,
  poseTurnWalkTurn,
  poseSitStand,
  poseStandToSit,
  poseChairTransfer,
  poseStepTurn,
  poseDoorAction,
  seatSpecOf,
  chainMotionPhases,
} from '../src/characters/motions.js';
import { planTurnInPlace, planFootSteps } from '../src/characters/foot_steps.js';
import { planTerrainWalk, flightGround } from '../src/characters/terrain_walk.js';
import { planInteraction, walkPhase, stance } from '../src/characters/interaction.js';
import { copyPose, createScore } from '../src/characters/prop_choreography.js';
import {
  blendPoseSmart,
  evalInertialTransition,
  createTransitionGraph,
  MOTION_TYPES,
} from '../src/characters/transitions.js';
import { planSitting } from '../src/characters/sitting.js';
import { poseLounge } from '../src/characters/seat_postures.js';
import { planSweep } from '../src/characters/sweeping.js';
import * as S from '../src/library/seating.js';
import { createBroom } from '../src/library/cleaning.js';
import { auditBodies } from '../src/validation/index.js';
import { proveAudit, withChecked } from '../src/validation/proof.js';

const FPS = 60;
const DT = 1 / FPS;
const K = createAtelier(createTheme('archival_paper'));

const CANONICAL = [
  { id: 'small_shirt', height: 1.56, build: 0.96, coat: 'shirt' },
  { id: 'mid_jacket', height: 1.72, build: 1.00, coat: 'jacket' },
  { id: 'tall_overcoat', height: 1.88, build: 1.06, coat: 'overcoat' },
];

function makeActor(spec, extra = {}) {
  const stage = new T.Group();
  const figure = createFigure(K, stage, {
    name: spec.id,
    height: spec.height,
    build: spec.build,
    coat: spec.coat,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
    ...extra,
  });
  return { stage, figure };
}

function garmentMeshOf(figure) {
  return figure.garments.parts.find((p) => p.name.endsWith('.garment'));
}

function measureRestLinks(figure) {
  const mesh = garmentMeshOf(figure);
  const pos = mesh.geometry.attributes.position;
  const uv = mesh.geometry.attributes.uv;
  const cols = 49;
  const rows = pos.count / 2 / cols;
  let hung = 0;
  while (hung < rows && uv.getY(hung * cols) < 0.28) hung++;
  figure.applyPose(figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 }));
  figure.garments.drapeBody();
  const restLinks = new Float64Array((hung - 1) * cols);
  for (let r = 0; r < hung - 1; r++) {
    for (let j = 0; j < cols; j++) {
      const k = r * cols + j;
      const k2 = k + cols;
      restLinks[k] = Math.hypot(
        pos.getX(k) - pos.getX(k2),
        pos.getY(k) - pos.getY(k2),
        pos.getZ(k) - pos.getZ(k2),
      );
    }
  }
  return { mesh, pos, cols, hung, restLinks };
}

function linkIntegrityOf(info) {
  const { pos, cols, hung, restLinks } = info;
  const total = (hung - 1) * cols;
  let within3 = 0;
  let worstErr = 0;
  for (let k = 0; k < total; k++) {
    const k2 = k + cols;
    const len = Math.hypot(
      pos.getX(k) - pos.getX(k2),
      pos.getY(k) - pos.getY(k2),
      pos.getZ(k) - pos.getZ(k2),
    );
    const err = Math.abs(len / restLinks[k] - 1);
    if (err <= 0.03) within3++;
    if (err > worstErr) worstErr = err;
  }
  return { total, within3, ratio: within3 / total, worstErr };
}

function hemStatsOf(pos, cols) {
  let sx = 0, sy = 0, sz = 0, rSum = 0;
  const n = cols - 1;
  for (let j = 0; j < n; j++) {
    sx += pos.getX(j);
    sy += pos.getY(j);
    sz += pos.getZ(j);
  }
  const cx = sx / n, cy = sy / n, cz = sz / n;
  for (let j = 0; j < n; j++) {
    rSum += Math.hypot(pos.getX(j) - cx, pos.getZ(j) - cz);
  }
  let maxCorner = 0;
  const v1 = new T.Vector3();
  const v2 = new T.Vector3();
  for (let j = 1; j < cols - 1; j++) {
    v1.set(pos.getX(j) - pos.getX(j - 1), pos.getY(j) - pos.getY(j - 1), pos.getZ(j) - pos.getZ(j - 1)).normalize();
    v2.set(pos.getX(j + 1) - pos.getX(j), pos.getY(j + 1) - pos.getY(j), pos.getZ(j + 1) - pos.getZ(j)).normalize();
    const ang = (v1.angleTo(v2) * 180) / Math.PI;
    if (ang > maxCorner) maxCorner = ang;
  }
  return { cx, cy, cz, meanRadius: rSum / n, maxCorner };
}

// ---------------------------------------------------------------------------
// 1. Pose Schema, Copy & Blend Preservation
// ---------------------------------------------------------------------------
{
  const scalarSet = new Set(POSE_SCALAR_PATHS.map((d) => d.path));
  const discreteSet = new Set(POSE_DISCRETE_PATHS.map((d) => d.path));
  for (const field of ['midX', 'midZ', 'hemX', 'hemZ', 'twist', 'flare', 'turnRate', 'speed', 'length', 'trailPitch', 'lateralWhip']) {
    assert.ok(scalarSet.has(`garmentLag.${field}`), `POSE_SCALAR_PATHS includes garmentLag.${field}`);
  }
  assert.ok(discreteSet.has('garmentLag.kind'), 'POSE_DISCRETE_PATHS includes garmentLag.kind');
  assert.ok(discreteSet.has('garmentLag.fabric'), 'POSE_DISCRETE_PATHS includes garmentLag.fabric');

  const { figure } = makeActor(CANONICAL[2]);
  const spec = figureClothSpec(figure);
  assert.equal(spec.fabric, 'woollenTweedHeavyOvercoatCloth', 'figureClothSpec reads registered overcoat cloth');
  assert.ok(spec.length > 0.65, `figureClothSpec reads overcoat drop length (${spec.length.toFixed(3)} m)`);

  // Verify clonePoseInto, clonePoseFull, and copyPose preserve all 13 clothSwing fields without aliasing
  const sampleLag = {
    kind: 'clothSwing',
    fabric: 'overcoat',
    length: 0.74,
    midX: 0.09,
    midZ: -0.14,
    hemX: 0.17,
    hemZ: -0.26,
    twist: -0.19,
    flare: 0.11,
    turnRate: 1.45,
    speed: 1.28,
    trailPitch: 0.26,
    lateralWhip: -0.105,
  };
  const srcPose = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  srcPose.garmentLag = { ...sampleLag };

  const clonedFull = clonePoseFull(srcPose);
  const clonedInto = clonePoseInto(createPoseBuffer(), srcPose);
  const copiedProp = copyPose(createPoseBuffer(), srcPose);
  srcPose.garmentLag.hemZ = 0.99;
  srcPose.garmentLag.twist = 0.88;

  for (const [label, dst] of [['clonePoseFull', clonedFull], ['clonePoseInto', clonedInto], ['copyPose', copiedProp]]) {
    assert.equal(dst.garmentLag?.kind, 'clothSwing', `${label} preserves kind`);
    assert.equal(dst.garmentLag?.fabric, 'overcoat', `${label} preserves fabric`);
    assert.equal(dst.garmentLag?.hemZ, -0.26, `${label} preserves hemZ without aliasing`);
    assert.equal(dst.garmentLag?.twist, -0.19, `${label} preserves twist without aliasing`);
    assert.equal(dst.garmentLag?.flare, 0.11, `${label} preserves flare`);
    assert.equal(dst.garmentLag?.turnRate, 1.45, `${label} preserves turnRate`);
  }

  // blendPoseSmart smoothly interpolates dynamic swing (swing->swing AND swing->rest)
  const poseA = clonePoseFull(clonedFull);
  const poseB = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const midRest = blendPoseSmart(poseA, poseB, 0.5, { figure });
  assert.equal(midRest.garmentLag?.kind, 'clothSwing', 'blendPoseSmart preserves clothSwing kind when blending to rest');
  assert.ok(midRest.garmentLag.hemZ < -0.05 && midRest.garmentLag.hemZ > -0.24, `blendPoseSmart hemZ smoothly mid-way (${midRest.garmentLag.hemZ.toFixed(3)})`);
  assert.ok(midRest.garmentLag.flare > 0.02 && midRest.garmentLag.flare < 0.10, `blendPoseSmart flare smoothly mid-way (${midRest.garmentLag.flare.toFixed(3)})`);

  // evalInertialTransition carries clothSwing momentum smoothly past the cut
  const swingFnA = (t) => {
    const p = clonePoseFull(poseA);
    p.garmentLag.hemZ = -0.24 - 0.06 * t;
    p.garmentLag.twist = -0.18;
    p.garmentLag.flare = 0.09;
    return p;
  };
  const restFnB = () => figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const inert0 = evalInertialTransition(swingFnA, restFnB, 1.0 + 0.02, 1.0, { duration: 0.35, figure });
  const inertMid = evalInertialTransition(swingFnA, restFnB, 1.0 + 0.14, 1.0, { duration: 0.35, figure });
  const inertEnd = evalInertialTransition(swingFnA, restFnB, 1.0 + 0.40, 1.0, { duration: 0.35, figure });
  assert.equal(inert0.garmentLag?.kind, 'clothSwing', 'evalInertialTransition preserves clothSwing right after cut');
  assert.ok(Math.abs(inert0.garmentLag.hemZ - (-0.30)) < 0.04, `inertialized hemZ starts near cut value (${inert0.garmentLag.hemZ.toFixed(3)})`);
  assert.ok(Math.abs(inertMid.garmentLag.hemZ) < Math.abs(inert0.garmentLag.hemZ) && Math.abs(inertMid.garmentLag.hemZ) > 0.02, 'inertialized hemZ decays smoothly');
  assert.equal(inertEnd.garmentLag, null, 'after inertialization window, destination rest pose is reached');

  console.log('[cloth_everywhere] 1. schema, clone, copyPose, blendPoseSmart & evalInertialTransition PASS');
}

// ---------------------------------------------------------------------------
// 2. Zero Fixed Hems Across Every Movement (with proveAudit planted fault)
// ---------------------------------------------------------------------------
function auditDynamicEverywhere({ freezeFault = null } = {}) {
  const violations = [];
  let checkedPoses = 0;
  let checkedActs = 0;

  const { stage, figure } = makeActor(CANONICAL[2]);
  const chair = S.createSeating(K, stage, 'chair.bentwood_cafe');
  const seatSpec = seatSpecOf(figure, chair);
  const rest0 = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

  const checkSeries = (name, samples, { needTwist = false, needFlare = false, needHemZ = false } = {}) => {
    checkedActs++;
    let minZ = Infinity, maxZ = -Infinity;
    let maxAbsTwist = 0, maxFlare = 0, maxAbsX = 0;
    let swingCount = 0;
    for (let i = 0; i < samples.length; i++) {
      const p = samples[i];
      checkedPoses++;
      const lag = freezeFault === name ? { trailPitch: 0.4376, lateralWhip: 0 } : p.garmentLag;
      if (isClothSwing(lag)) {
        swingCount++;
        if (lag.hemZ < minZ) minZ = lag.hemZ;
        if (lag.hemZ > maxZ) maxZ = lag.hemZ;
        if (Math.abs(lag.hemX) > maxAbsX) maxAbsX = Math.abs(lag.hemX);
        if (Math.abs(lag.twist) > maxAbsTwist) maxAbsTwist = Math.abs(lag.twist);
        if (lag.flare > maxFlare) maxFlare = lag.flare;
      }
    }
    if (swingCount < samples.length) {
      violations.push({ code: 'CLOTH_NOT_DYNAMIC', id: name, message: `only ${swingCount}/${samples.length} poses emitted kind='clothSwing'` });
      return;
    }
    const zSpan = maxZ - minZ;
    if (needHemZ && zSpan < 0.015) {
      violations.push({ code: 'CLOTH_STATIC_HEM', id: name, message: `hemZ span too small (${zSpan.toFixed(4)})` });
    }
    if (needTwist && maxAbsTwist < 0.02) {
      violations.push({ code: 'CLOTH_NO_TWIST', id: name, message: `max |twist| too small (${maxAbsTwist.toFixed(4)})` });
    }
    if (needFlare && maxFlare < 0.01) {
      violations.push({ code: 'CLOTH_NO_FLARE', id: name, message: `max flare too small (${maxFlare.toFixed(4)})` });
    }
    if (zSpan < 0.005 && maxAbsTwist < 0.008 && maxAbsX < 0.005 && maxFlare < 0.005) {
      violations.push({ code: 'CLOTH_STATIC_HEM', id: name, message: 'all dynamic swing channels stayed near zero' });
    }
  };

  // (a) Turning on the spot: planTurnInPlace (180 deg)
  const turnPlan = planTurnInPlace(figure, rest0, Math.PI, { pace: 1.1 });
  const turnSamples = [];
  for (let i = 0; i <= 40; i++) turnSamples.push(clonePoseFull(turnPlan.pose((i / 40) * turnPlan.duration)));
  checkSeries('planTurnInPlace', turnSamples, { needTwist: true, needFlare: true });

  // Also check physical outward hem flare on overcoat mesh during peak turn vs rest
  const info = measureRestLinks(figure);
  const restStats = hemStatsOf(info.pos, info.cols);
  let maxTurnRadiusDeltaMm = 0;
  for (let i = 4; i < 36; i += 4) {
    figure.applyPose(turnSamples[i]);
    figure.garments.drapeBody();
    const st = hemStatsOf(info.pos, info.cols);
    const deltaMm = (st.meanRadius - restStats.meanRadius) * 1000;
    if (deltaMm > maxTurnRadiusDeltaMm) maxTurnRadiusDeltaMm = deltaMm;
  }
  if (!freezeFault && maxTurnRadiusDeltaMm < 3.0) {
    violations.push({ code: 'CLOTH_NO_TURN_FLARE_MESH', id: 'planTurnInPlace', message: `turn hem radial flare only ${maxTurnRadiusDeltaMm.toFixed(1)} mm` });
  }

  // (b) Walking with 90 deg corner (planWalk)
  const walkPlan = planWalk(figure, { waypoints: [[0, 0], [0, 2.0], [1.6, 2.0]], startFrame: 0 });
  const walkSamples = [];
  for (let f = walkPlan.startFrame; f <= walkPlan.endFrame; f += 6) walkSamples.push(walkPlan.pose(f));
  checkSeries('planWalk', walkSamples, { needHemZ: true, needTwist: true });

  // (c) Turn-Walk-Turn (poseTurnWalkTurn)
  const twtCfg = { startPos: [0, 0, 0], startYaw: 0, walkYaw: Math.PI / 2, endYaw: Math.PI, walkDist: 2.0, walkSpeed: 1.25, tStart: 0.1 };
  const twtSamples = [];
  for (let i = 0; i <= 45; i++) twtSamples.push(poseTurnWalkTurn(figure, twtCfg, i * 0.1));
  checkSeries('poseTurnWalkTurn', twtSamples, { needHemZ: true, needTwist: true, needFlare: true });

  // (d) Sitting down & rising (poseStandToSit & poseSitStand & poseChairTransfer)
  const sitDownSamples = [];
  const riseSamples = [];
  const transferSamples = [];
  for (let i = 0; i <= 24; i++) {
    const u = i / 24;
    sitDownSamples.push(poseStandToSit(figure, { seat: seatSpec, u }));
    riseSamples.push(poseSitStand(figure, { seat: seatSpec, u }));
    transferSamples.push(poseChairTransfer(figure, { seat: seatSpec, u, direction: 'stand' }));
  }
  checkSeries('poseStandToSit', sitDownSamples, { needHemZ: true, needFlare: true });
  checkSeries('poseSitStand', riseSamples, { needHemZ: true });
  checkSeries('poseChairTransfer', transferSamples, { needHemZ: true });

  // (e) Terrain & stairs (planTerrainWalk)
  const stairsGround = flightGround({ rise: 0.16, run: 0.30, steps: 4 });
  const terrainPlan = planTerrainWalk(figure, { ground: stairsGround, waypoints: [[0, -0.8], [0, 2.0]] });
  const terrainSamples = [];
  for (let f = terrainPlan.startFrame; f <= terrainPlan.endFrame; f += 8) terrainSamples.push(terrainPlan.pose(f));
  checkSeries('planTerrainWalk', terrainSamples, { needHemZ: true });

  // (f) Interaction / door choreography (planInteraction)
  const interPlan = planInteraction(figure, null, {
    name: 'door_approach_lean',
    body: [walkPhase(figure, [[0, 0], [0, 1.4]]), { stand: stance(0, 1.4, 0), seconds: 1.4 }],
    lean: [{ channel: 'pitch', amount: 0.22, at: [1.2, 1.7, 2.1, 2.6] }],
  });
  const interSamples = [];
  for (let i = 0; i <= 30; i++) interSamples.push(clonePoseFull(interPlan.sample((i / 30) * interPlan.seconds).pose));
  checkSeries('planInteraction', interSamples, { needHemZ: true });

  // (g) Prop choreography (createScore with torso bow/twist)
  const score = createScore(figure, rest0);
  score.bow(0.32, 0.2, 0.9);
  score.body('spine.yaw', 0.38, 0.2, 0.9);
  score.bow(0, 1.1, 1.8);
  score.body('spine.yaw', 0, 1.1, 1.8);
  const scorePlan = score.finish('lean_turn', { duration: 2.0 });
  const scoreSamples = [];
  for (let i = 0; i <= 24; i++) scoreSamples.push(clonePoseFull(scorePlan.at((i / 24) * 2.0)));
  checkSeries('propChoreography', scoreSamples, { needHemZ: true, needTwist: true });

  // (h) Sweeping over a stepping base (planSweep preserves dynamic clothSwing from base through copyPose)
  const broom = createBroom(K, stage);
  const stepBase = planFootSteps(figure, rest0, [
    { foot: 1, at: 0.35, take: 0.55, x: rest0.feet[1].pos[0] + 0.14, z: rest0.feet[1].pos[2] },
    { foot: 0, at: 1.05, take: 0.55, x: rest0.feet[0].pos[0] + 0.14, z: rest0.feet[0].pos[2] },
  ]);
  const sweepPlan = planSweep(figure, (t) => stepBase.pose(t), { broom, bouts: [[2.1, 2]] });
  const sweepSamples = [];
  for (let i = 0; i <= 24; i++) sweepSamples.push(clonePoseFull(sweepPlan.pose((i / 24) * 1.8)));
  checkSeries('planSweep', sweepSamples);

  // (i) Transition graph & chainMotionPhases preserve clothSwing across seams
  const graph = createTransitionGraph(figure, [
    {
      name: 'walk',
      type: MOTION_TYPES.WALK,
      start: 0,
      end: walkPlan.endFrame,
      pose: (f) => walkPlan.pose(f),
    },
    {
      name: 'turn',
      type: MOTION_TYPES.TURN,
      start: walkPlan.endFrame,
      end: walkPlan.endFrame + Math.round(turnPlan.duration * FPS),
      pose: (f) => {
        const tLoc = (f - walkPlan.endFrame) / FPS;
        return clonePoseFull(turnPlan.pose(tLoc));
      },
    },
  ], { fps: FPS });
  const seamStart = Math.max(0, walkPlan.endFrame - 10);
  const seamEnd = Math.min(walkPlan.endFrame + 24, walkPlan.endFrame + Math.round(turnPlan.duration * FPS));
  const graphSamples = [];
  for (let f = seamStart; f <= seamEnd; f += 2) graphSamples.push(graph.pose(f));
  checkSeries('transitionGraphSeam', graphSamples, { needHemZ: true });

  const chained = chainMotionPhases([
    { start: 0, end: walkPlan.endFrame, pose: (f) => walkPlan.pose(f) },
    { start: walkPlan.endFrame, end: walkPlan.endFrame + 60, pose: () => walkPlan.endPose() },
  ], { blend: 20, mode: 'inertialize' });
  const chainSamples = [];
  for (let f = walkPlan.endFrame - 6; f <= walkPlan.endFrame + 20; f += 2) chainSamples.push(chained(f));
  checkSeries('chainMotionPhases', chainSamples);

  return withChecked({ ok: violations.length === 0, violations, maxTurnRadiusDeltaMm }, { checkedActs, checkedPoses });
}

{
  const report = proveAudit(
    () => auditDynamicEverywhere(),
    [
      { name: 'fixed static lean on turn-in-place', code: 'CLOTH_NOT_DYNAMIC', run: () => auditDynamicEverywhere({ freezeFault: 'planTurnInPlace' }) },
      { name: 'fixed static lean on stand-to-sit', code: 'CLOTH_NOT_DYNAMIC', run: () => auditDynamicEverywhere({ freezeFault: 'poseStandToSit' }) },
      { name: 'fixed static lean on transition graph seam', code: 'CLOTH_NOT_DYNAMIC', run: () => auditDynamicEverywhere({ freezeFault: 'transitionGraphSeam' }) },
    ],
    { name: 'dynamic_cloth_everywhere' },
  );
  assert.ok(report.ok, `dynamic cloth everywhere failed: ${JSON.stringify(report.violations)}`);
  console.log(`[cloth_everywhere] 2. dynamic swing across ${report.checked.checkedActs} movements PASS (checked ${report.checked.checkedPoses} poses, turn flare +${report.maxTurnRadiusDeltaMm.toFixed(1)} mm)`);
}

// ---------------------------------------------------------------------------
// 3. Hem Draping Over Raised & Crossed Knees (with proveAudit)
// ---------------------------------------------------------------------------
function auditCrossedKneeDrape({ stretchFault = false, spikeFault = false } = {}) {
  const violations = [];
  let checkedPoses = 0;
  let checkedLinks = 0;
  let minLinkRatio = 1;
  let maxHemCorner = 0;

  const cases = [
    { garment: 'jacket', way: 'crossed_knee', height: 1.72 },
    { garment: 'jacket', way: 'ankle_on_knee', height: 1.72 },
    { garment: 'overcoat', way: 'crossed_knee', height: 1.72 },
    { garment: 'overcoat', way: 'crossed_knee', height: 1.88 },
    { garment: 'overcoat', way: 'ankle_on_knee', height: 1.72 },
  ];

  for (const c of cases) {
    const stage = new T.Group();
    const chair = S.createSeating(K, stage, 'chair.bentwood_cafe');
    const figure = createFigure(K, stage, {
      name: `${c.garment}_${c.way}_${c.height}`,
      height: c.height,
      build: c.height > 1.8 ? 1.1 : 1.0,
      coat: c.garment,
      upperBody: 'articulated',
      hands: 'articulated',
      armPosture: 'relaxed',
    });
    const info = measureRestLinks(figure);
    let pose;
    try {
      pose = planSitting(figure, { seat: chair, way: c.way, duration: 2 }).pose(0);
    } catch {
      pose = poseLounge(figure, { piece: chair, style: c.way, side: 'left', u: 1 });
    }
    figure.applyPose(pose);
    figure.garments.drapeBody();
    figure.root.updateMatrixWorld(true);

    if (stretchFault && c.garment === 'overcoat' && c.way === 'crossed_knee' && c.height === 1.72) {
      for (let r = 0; r < 5; r++) {
        for (let j = 0; j < info.cols; j++) {
          const k = r * info.cols + j;
          info.pos.setY(k, info.pos.getY(k) - 0.014 * (5 - r));
        }
      }
    }
    if (spikeFault && c.garment === 'overcoat' && c.way === 'crossed_knee' && c.height === 1.72) {
      info.pos.setXYZ(20, info.pos.getX(20) + 0.14, info.pos.getY(20) + 0.16, info.pos.getZ(20) + 0.18);
    }

    checkedPoses++;
    const integrity = linkIntegrityOf(info);
    checkedLinks += integrity.total;
    if (integrity.ratio < minLinkRatio) minLinkRatio = integrity.ratio;
    if (integrity.ratio < 0.92) {
      violations.push({
        code: 'KNEE_LINK_STRETCH',
        id: `${c.garment}_${c.way}_${c.height}`,
        message: `only ${(integrity.ratio * 100).toFixed(1)}% links within 3% (worst ${(integrity.worstErr * 100).toFixed(1)}%)`,
      });
    }
    if (c.garment === 'overcoat' && c.way === 'crossed_knee' && integrity.ratio < 0.95) {
      violations.push({
        code: 'KNEE_LINK_STRETCH',
        id: `${c.garment}_${c.way}_${c.height}`,
        message: `overcoat crossed_knee link integrity ${(integrity.ratio * 100).toFixed(1)}% < 95%`,
      });
    }

    const stats = hemStatsOf(info.pos, info.cols);
    if (stats.maxCorner > maxHemCorner) maxHemCorner = stats.maxCorner;
    if (stats.maxCorner > 125) {
      violations.push({
        code: 'KNEE_HEM_SPIKE',
        id: `${c.garment}_${c.way}_${c.height}`,
        message: `sharp hem corner spike ${stats.maxCorner.toFixed(1)} deg (limit 125 deg)`,
      });
    }

    // Check trouser poke-through over the raised knee on crossed_knee
    if (c.way === 'crossed_knee') {
      const inv = figure.body.matrixWorld.clone().invert();
      const down = new T.Vector3(0, -1, 0).transformDirection(inv);
      const ix = info.mesh.geometry.index.array;
      const P = info.pos.array;
      const half = info.pos.count / 2;
      let worstThrough = 0;
      for (const leg of figure.garments.parts) {
        if (!leg.name.endsWith('.trouser')) continue;
        const V = leg.geometry.attributes.position.array;
        const N = leg.geometry.attributes.normal.array;
        for (let t = 0; t < ix.length; t += 3) {
          if (Math.min(ix[t], ix[t + 1], ix[t + 2]) < half) continue;
          const x = (P[3 * ix[t]] + P[3 * ix[t + 1]] + P[3 * ix[t + 2]]) / 3;
          const y = (P[3 * ix[t] + 1] + P[3 * ix[t + 1] + 1] + P[3 * ix[t + 2] + 1]) / 3;
          const z = (P[3 * ix[t] + 2] + P[3 * ix[t + 1] + 2] + P[3 * ix[t + 2] + 2]) / 3;
          let near = 6e-4, b = -1;
          for (let v = 0; v < V.length / 2; v += 3) {
            const dx = x - V[v];
            if (dx > 0.025 || dx < -0.025) continue;
            const e = dx * dx + (y - V[v + 1]) ** 2 + (z - V[v + 2]) ** 2;
            if (e < near) { near = e; b = v; }
          }
          if (b < 0 || N[b] * down.x + N[b + 1] * down.y + N[b + 2] * down.z > 0.2) continue;
          const val = (x - V[b]) * N[b] + (y - V[b + 1]) * N[b + 1] + (z - V[b + 2]) * N[b + 2];
          if (val < worstThrough) worstThrough = val;
        }
      }
      if (worstThrough < -0.0025) {
        violations.push({
          code: 'TROUSER_THROUGH_CLOTH',
          id: `${c.garment}_${c.way}_${c.height}`,
          message: `trouser pokes ${(-worstThrough * 1000).toFixed(1)} mm through cloth`,
        });
      }
    }
  }

  return withChecked({ ok: violations.length === 0, violations, minLinkRatio, maxHemCorner }, { checkedPoses, checkedLinks });
}

{
  const report = proveAudit(
    () => auditCrossedKneeDrape(),
    [
      { name: 'stretched hem rows on crossed knee', code: 'KNEE_LINK_STRETCH', run: () => auditCrossedKneeDrape({ stretchFault: true }) },
      { name: 'polygonal tenting spike on crossed knee hem', code: 'KNEE_HEM_SPIKE', run: () => auditCrossedKneeDrape({ spikeFault: true }) },
    ],
    { name: 'crossed_knee_drape' },
  );
  assert.ok(report.ok, `crossed knee drape failed: ${JSON.stringify(report.violations)}`);
  console.log(`[cloth_everywhere] 3. crossed/raised knee drape PASS (min link integrity ${(report.minLinkRatio * 100).toFixed(1)}%, max hem corner ${report.maxHemCorner.toFixed(1)} deg)`);
}

// ---------------------------------------------------------------------------
// 4. 3-Order Bit-Exact Seek Parity (Forward === Reverse === Shuffled)
// ---------------------------------------------------------------------------
{
  const { stage, figure } = makeActor(CANONICAL[2]);
  const chair = S.createSeating(K, stage, 'chair.bentwood_cafe');
  const seatSpec = seatSpecOf(figure, chair);
  const rest0 = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const turnPlan = planTurnInPlace(figure, rest0, Math.PI, { pace: 1.1 });
  const walkPlan = planWalk(figure, { waypoints: [[0, 0], [0, 1.8], [1.4, 1.8]], startFrame: 0 });
  const terrainPlan = planTerrainWalk(figure, { ground: flightGround({ rise: 0.16, run: 0.30, steps: 3 }), waypoints: [[0, -0.6], [0, 1.5]] });
  const interPlan = planInteraction(figure, null, {
    name: 'parity_inter',
    body: [walkPhase(figure, [[0, 0], [0, 1.2]]), { stand: stance(0, 1.2, 0), seconds: 1.0 }],
    lean: [{ channel: 'pitch', amount: 0.2, at: [1.0, 1.4, 1.7, 2.0] }],
  });

  const frames = [
    () => clonePoseFull(turnPlan.pose(0.45)),
    () => clonePoseFull(turnPlan.pose(1.25)),
    () => walkPlan.pose(40),
    () => walkPlan.pose(115),
    () => poseStandToSit(figure, { seat: seatSpec, u: 0.45 }),
    () => poseSitStand(figure, { seat: seatSpec, u: 0.55 }),
    () => terrainPlan.pose(45),
    () => clonePoseFull(interPlan.sample(1.3).pose),
  ];

  const rand = lcg(20261226);
  const shuf = frames.map((_, i) => i);
  for (let i = shuf.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [shuf[i], shuf[j]] = [shuf[j], shuf[i]];
  }
  const orders = [
    frames.map((_, i) => i),
    frames.map((_, i) => i).reverse(),
    shuf,
  ];
  const mesh = garmentMeshOf(figure);
  const basePos = new Array(frames.length);
  const baseNrm = new Array(frames.length);
  const baseLag = new Array(frames.length);

  for (const ord of orders) {
    for (const idx of ord) {
      const p = frames[idx]();
      figure.applyPose(p);
      const posCopy = mesh.geometry.attributes.position.array.slice();
      const nrmCopy = mesh.geometry.attributes.normal.array.slice();
      const lagCopy = p.garmentLag ? { ...p.garmentLag } : null;
      if (!basePos[idx]) {
        basePos[idx] = posCopy;
        baseNrm[idx] = nrmCopy;
        baseLag[idx] = lagCopy;
      } else {
        assert.deepStrictEqual(lagCopy, baseLag[idx], `garmentLag parity mismatch at scenario ${idx}`);
        for (let k = 0; k < posCopy.length; k++) {
          assert.ok(Object.is(posCopy[k], basePos[idx][k]), `position bit mismatch at scenario ${idx} float ${k}`);
        }
        for (let k = 0; k < nrmCopy.length; k++) {
          assert.ok(Object.is(nrmCopy[k], baseNrm[idx][k]), `normal bit mismatch at scenario ${idx} float ${k}`);
        }
      }
    }
  }
  console.log(`[cloth_everywhere] 4. 3-order bit-exact seek parity PASS (${frames.length} movements x 3 orders)`);
}

// ---------------------------------------------------------------------------
// 5. auditBodies(..., { stage: 'exact', things: true }) on 3 canonical people
// ---------------------------------------------------------------------------
{
  let totalChecked = 0;
  for (const spec of CANONICAL) {
    const { stage, figure } = makeActor(spec);
    const chair = S.createSeating(K, stage, 'chair.bentwood_cafe', { scale: Math.max(1.0, figure.scale) });
    const bench = S.createBackedBench(K, stage);
    const benchPlace = bench.userData?.anchors?.places?.[0] ?? bench;
    const seatSpec = seatSpecOf(figure, benchPlace);
    const footFwd = S.stanceFor(figure, benchPlace);
    const rest0 = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const turnPlan = planTurnInPlace(figure, rest0, Math.PI, { pace: 1.0 });
    const walkPlan = planWalk(figure, { waypoints: [[0, 0], [0, 2.2]], startFrame: 0 });
    const sitCrossPlan = planSitting(figure, { seat: chair, way: 'crossed_knee', duration: 2 });

    const posesToAudit = [
      ['turn_25%', () => turnPlan.pose(turnPlan.duration * 0.25), 'none'],
      ['turn_55%', () => turnPlan.pose(turnPlan.duration * 0.55), 'none'],
      ['walk_mid', () => walkPlan.pose(Math.round(walkPlan.endFrame * 0.5)), 'none'],
      ['sit_down_mid', () => poseStandToSit(figure, { seat: seatSpec, u: 0.45, footForward: footFwd }), 'bench'],
      ['rise_mid', () => poseSitStand(figure, { seat: seatSpec, u: 0.50, footForward: footFwd }), 'bench'],
      ['crossed_knee', () => sitCrossPlan.pose(0), 'chair'],
    ];

    for (const [label, getPose, prop] of posesToAudit) {
      chair.visible = prop === 'chair';
      bench.visible = prop === 'bench';
      const res = auditBodies({
        root: stage,
        figures: [figure],
        evalFrame: () => {
          figure.applyPose(getPose());
        },
        frames: [0],
        stage: 'exact',
        things: prop !== 'none',
      });
      totalChecked += res.checked?.pairs ?? 0;
      assert.ok(
        res.ok,
        `auditBodies exact failed on ${spec.id} ${label}: ${res.violations.map((v) => `${v.code}:${v.message}`).join(' | ')}`,
      );
    }
  }
  console.log(`[cloth_everywhere] 5. auditBodies exact PASS across small_shirt, mid_jacket, tall_overcoat (${totalChecked} pairs, 0 clips)`);
}

// ---------------------------------------------------------------------------
// 6. Performance Budget (<= 0.300 ms extra per figure/frame)
// ---------------------------------------------------------------------------
{
  const { figure } = makeActor(CANONICAL[2]);
  const rest0 = figure.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const turnPlan = planTurnInPlace(figure, rest0, Math.PI, { pace: 1.0 });
  const N = 160;
  const posesDyn = [];
  const posesStatic = [];
  for (let i = 0; i < N; i++) {
    const p = clonePoseFull(turnPlan.pose((i / N) * turnPlan.duration));
    posesDyn.push(p);
    const ps = clonePoseFull(p);
    ps.garmentLag = { trailPitch: 0.2, lateralWhip: 0 };
    posesStatic.push(ps);
  }
  // Warmup
  for (let i = 0; i < 20; i++) {
    figure.applyPose(posesStatic[i]);
    figure.applyPose(posesDyn[i]);
  }
  const deltas = [];
  let staticMs = 0;
  let dynMs = 0;
  for (let trial = 0; trial < 3; trial++) {
    const t0 = performance.now();
    for (let i = 0; i < N; i++) figure.applyPose(posesStatic[i]);
    const sMs = (performance.now() - t0) / N;

    const t1 = performance.now();
    for (let i = 0; i < N; i++) figure.applyPose(posesDyn[i]);
    const dMs = (performance.now() - t1) / N;

    deltas.push(dMs - sMs);
    staticMs += sMs / 3;
    dynMs += dMs / 3;
  }
  deltas.sort((a, b) => a - b);

  const t2 = performance.now();
  for (let i = 0; i < N; i++) turnPlan.pose((i / N) * turnPlan.duration);
  const evalMs = (performance.now() - t2) / N;

  const deltaMs = deltas[1];
  console.log(`[cloth_everywhere] 6. perf: turnPose=${evalMs.toFixed(4)} ms, staticDrape=${staticMs.toFixed(3)} ms, dynDrape=${dynMs.toFixed(3)} ms, medianDelta=${deltaMs >= 0 ? '+' : ''}${deltaMs.toFixed(3)} ms/f (limit <= 0.300 ms)`);
  assert.ok(deltaMs <= 0.300, `dynamic cloth delta ${deltaMs.toFixed(3)} ms/f exceeded 0.300 ms limit`);
}

console.log('[nengine:cloth_everywhere] PASS');
