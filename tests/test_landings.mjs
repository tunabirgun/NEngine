#!/usr/bin/env node
/**
 * NEngine Footfall Landings & Step Cue Suite
 *
 * Tests `readLandings()` and `cuesFromLandings()` across level walks, stairs and terrain,
 * sweeping, calm turns in place, bar stools, seated shifts, ball play, three statures and frame
 * rates, planted faults through `proveAudit()`, all step surfaces and level-class bounds, and
 * byte-identical preservation of `cuesFromWalk()`.
 *
 * Run: node tests/test_landings.mjs
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { createAtelier } from '../src/core/atelier.js';
import { THREE } from '../src/core/three.js';
import {
  createFigure,
  clonePose,
  createPoseBuffer,
  planWalk,
  planTerrainWalk,
  planStairClimb,
  planTurnWalkTurn,
  poseStepTurn,
  poseStandingIdle,
  poseSettleBack,
  poseBarStool,
  chainMotionPhases,
  motionDuration,
  createTalk,
  SMALL_ACTIONS,
} from '../src/characters/index.js';
import { planTurnInPlace, planFootSteps } from '../src/characters/foot_steps.js';
import { createSeating, pairSeating } from '../src/library/seating.js';
import { hash01 } from '../src/core/math.js';
import { cuesFromWalk, cuesFromLandings, filesNeeded } from '../src/audio/bridge.js';
import { auditMix } from '../src/audio/audit.js';
import { getSound } from '../src/audio/sound_catalog.js';
import { levelClass } from '../src/audio/levels.js';
import { proveAudit, withChecked } from '../src/validation/proof.js';
import { readLandings } from '../src/validation/landings.js';
import { createScene as createSweepingScene } from '../showcase/sweeping_scene.js';
import { createScene as createTurningScene } from '../showcase/turning_scene.js';
import { createScene as createBallPlayScene } from '../showcase/ball_play_scene.js';

const DEG = Math.PI / 180;
const near = (a, b, tol, label) => assert.ok(Math.abs(a - b) <= tol, `${label}: ${a} against ${b} (tol ${tol})`);
const codes = (r) => r.violations.map((v) => v.code);

const KNOWN_SURFACES = ['stone', 'cobble', 'marble', 'terrazzo', 'wood', 'gravel', 'snow', 'tatami', 'wet_stone', 'asphalt'];
// SHA-256 of JSON.stringify over the six baseline `cuesFromWalk()` cases recorded before any edit to bridge.js.
const WALK_BASELINE_SHA256 = 'ae6ef1b60422d4a810b053f04176b5fe83f269c11135144e551981b24f9306b1';

let checks = 0;
const check = (cond, msg) => { assert.ok(cond, msg); checks++; };
const checkEq = (a, b, msg) => { assert.equal(a, b, msg); checks++; };
const checkNear = (a, b, tol, msg) => { near(a, b, tol, msg); checks++; };

function makeFigure(name = 'Walker', opts = {}) {
  const K = createAtelier();
  return createFigure(K, new THREE.Group(), { name, ...opts });
}

function testLevelWalk() {
  // Level walk: contacts at frames 29, 60, 92, 123, 155 within 1 frame of plan.windows.
  const baseFig = makeFigure('W');
  const basePlan = planWalk(baseFig, { waypoints: [[0, 0], [0, 2.4]], startFrame: 0, fps: 60 });
  let applyCalls = 0;
  const origApply = baseFig.applyPose;
  baseFig.applyPose = (pose) => { applyCalls++; return origApply(pose); };
  const rApply = readLandings(baseFig, (f) => baseFig.applyPose(basePlan.pose(f)), { end: basePlan.endFrame + 10, fps: 60 });
  checkEq(applyCalls, basePlan.endFrame + 11, 'evalFrame calling applyPose poses each frame exactly once');
  applyCalls = 0;
  const rReturn = readLandings(baseFig, (f) => basePlan.pose(f), { end: basePlan.endFrame + 10, fps: 60 });
  checkEq(applyCalls, basePlan.endFrame + 11, 'evalFrame returning pose poses each frame exactly once');
  baseFig.applyPose = origApply;

  checkEq(rApply.ok, true, 'level walk report passes');
  checkEq(rApply.checked.figures, 1, 'level walk checked.figures');
  checkEq(rApply.checked.frames, basePlan.endFrame + 11, 'level walk checked.frames');
  checkEq(rApply.checked.landings, basePlan.windows.length, 'level walk checked.landings');
  assert.deepEqual(rApply.landings, rReturn.landings, 'evalFrame returning pose matches applying pose');
  checks++;
  assert.deepEqual(rApply.landings.map((l) => l.frame), [29, 60, 92, 123, 155], 'level walk first contact frames');
  checks++;
  rApply.landings.forEach((l, i) => {
    const [, strike] = basePlan.windows[i];
    checkNear(l.frame, strike, 1, `walk landing ${i} within 1 frame of plan`);
    checkNear(l.t, l.frame / 60, 1e-12, `walk landing ${i} t = frame / fps`);
    checkEq(l.who, 'W', `walk landing ${i} who`);
    checkEq(l.foot, basePlan.footholds[i].foot, `walk landing ${i} foot`);
    check(!l.partial, `walk landing ${i} is not partial`);
  });

  // Three distinct conditions: three statures and three frame rates.
  for (const [height, fps] of [[1.56, 60], [1.72, 30], [1.88, 24]]) {
    const fig = makeFigure(`Walk_${height}`, { height });
    const plan = planWalk(fig, { waypoints: [[0, 0], [0, 3.0]], startFrame: 0, fps });
    const rep = readLandings(fig, (f) => fig.applyPose(plan.pose(f)), { end: plan.endFrame + Math.ceil(fps / 6), fps });
    checkEq(rep.ok, true, `walk ${height} m @ ${fps} fps ok`);
    checkEq(rep.landings.length, plan.windows.length, `walk ${height} m @ ${fps} fps count`);
    rep.landings.forEach((l, i) => {
      checkNear(l.frame, plan.windows[i][1], 1, `walk ${height} m @ ${fps} fps step ${i} within 1 frame`);
    });
    const cues = cuesFromLandings(rep, { surface: 'stone', seed: 3 });
    checkEq(cues.length, rep.landings.length, `walk ${height} m @ ${fps} fps cue count`);
    checkEq(new Set(cues.map((c) => c.id)).size, cues.length, `walk ${height} m @ ${fps} fps unique IDs`);
  }

  // Non-zero startFrame and exact step-variation/field parity with cuesFromWalk on full strides.
  const shiftedFig = makeFigure('Shifted');
  const shiftedPlan = planWalk(shiftedFig, { waypoints: [[0, 0], [0, 2.4]], startFrame: 60, fps: 60 });
  const shiftedRep = readLandings(shiftedFig, (f) => shiftedFig.applyPose(shiftedPlan.pose(f)), { start: 60, end: shiftedPlan.endFrame + 10, fps: 60 });
  checkEq(shiftedRep.landings.length, shiftedPlan.windows.length, 'non-zero startFrame landing count');
  shiftedRep.landings.forEach((l, i) => {
    checkNear(l.frame, shiftedPlan.windows[i][1], 1, `non-zero startFrame step ${i} within 1 frame`);
    checkNear(l.t, l.frame / 60, 1e-12, `non-zero startFrame step ${i} t = frame / fps`);
  });
  const walkRef = cuesFromWalk(basePlan, { fps: 60, surface: 'stone', seed: 7, effortDb: -1 });
  const fullStrideSynthetic = basePlan.windows.map(([, strike], i) => ({
    who: 'W', foot: basePlan.footholds[i].foot, t: strike / 60, position: basePlan.footholds[i].pos, way: 0.70, lift: 0.05,
  }));
  const landRef = cuesFromLandings(fullStrideSynthetic, { surface: 'stone', seed: 7, effortDb: -1 });
  for (let i = 0; i < walkRef.length - 1; i++) {
    checkEq(landRef[i].sound, walkRef[i].sound, `walk parity step ${i} sound`);
    checkEq(landRef[i].file, walkRef[i].file, `walk parity step ${i} file`);
    checkEq(landRef[i].slice, walkRef[i].slice, `walk parity step ${i} slice`);
    checkEq(landRef[i].variant, walkRef[i].variant, `walk parity step ${i} variant`);
    checkNear(landRef[i].offsetDb, walkRef[i].offsetDb, 1e-12, `walk parity step ${i} offsetDb variation`);
  }
}

function testStairs() {
  const ground = (x, z) => (z < 0.8 ? 0 : z < 1.1 ? 0.17 : z < 1.4 ? 0.34 : 0.51);
  const fig = makeFigure('Climber');
  const plan = planTerrainWalk(fig, { waypoints: [[0, 0], [0, 2.6]], ground, startFrame: 0, fps: 60 });
  // Confirm cuesFromWalk refuses planTerrainWalk.
  assert.throws(() => cuesFromWalk(plan), /planWalk/, 'cuesFromWalk refuses planTerrainWalk');
  checks++;

  const rep = readLandings(fig, (f) => fig.applyPose(plan.pose(f)), { end: plan.endFrame + 10, fps: 60 });
  checkEq(rep.ok, true, 'stairs report ok');
  checkEq(rep.landings.length, 7, 'stairs gives 7 landings');
  checkEq(rep.checked.landings, 7, 'stairs checked.landings = 7');
  rep.landings.forEach((l, i) => {
    const plannedFrame = plan.gait.steps[i].strike * 60;
    checkNear(l.frame, plannedFrame, 1, `stairs step ${i} within 1 frame of gait.steps[${i}].strike`);
    checkEq(l.foot, plan.gait.steps[i].foot, `stairs step ${i} foot`);
    check(l.position[1] >= -0.005 && l.position[1] <= 0.52, `stairs step ${i} height plausible`);
  });

  // Ground surface switching per step on stairs.
  const cues = cuesFromLandings(rep, {
    surface: 'snow',
    surfaceAt: (pos) => (pos[1] < 0.1 ? 'stone' : 'wood'),
  });
  checkEq(cues.length, 7, 'stairs cues count');
  checkEq(cues[0].sound, 'steps_stone_leather_cobble', 'ground floor step uses stone');
  checkEq(cues[1].sound, 'steps_wood_leather_boards', 'stair tread step uses wood');

  // Three distinct terrain conditions: tall ascending, short descending, and negative-Y ground.
  const downGround = (x, z) => (z < 0.8 ? 0.51 : z < 1.1 ? 0.34 : z < 1.4 ? 0.17 : 0);
  const lowGround = () => -0.5;
  for (const [label, height, gFn] of [
    ['tall up', 1.86, ground],
    ['short down', 1.58, downGround],
    ['negative y', 1.72, lowGround],
  ]) {
    const f = makeFigure(label, { height });
    const p = planTerrainWalk(f, { waypoints: [[0, 0], [0, 2.4]], ground: gFn, startFrame: 0, fps: 60 });
    const r = readLandings(f, (fr) => f.applyPose(p.pose(fr)), { end: p.endFrame + 10, fps: 60 });
    checkEq(r.landings.length, p.gait.steps.length, `${label}: landing count matches plan`);
    r.landings.forEach((l, i) => {
      checkNear(l.frame, p.gait.steps[i].strike * 60, 1, `${label}: step ${i} within 1 frame`);
      check(l.lift >= 0 && l.lift < 0.45, `${label}: step ${i} lift realistic (${l.lift})`);
      check(Number.isFinite(l.speed) && l.speed >= 0, `${label}: step ${i} records finite non-negative speed`);
    });
  }

  // Calm stairs (planStairClimb UP & DN and planTerrainWalk together) and 12 cm shuffle:
  // downward sole speed replaces lift/0.2 so calm stairs stay <= level walk and short steps sit in -4..-1 dB.
  const pureDb = (repIn) => {
    const c = cuesFromLandings(repIn, { surface: 'stone', seed: 1 });
    const z = cuesFromLandings(repIn.landings.map((l) => ({ ...l, way: 0.5, speed: 0 })), { surface: 'stone', seed: 1 });
    return c.map((x, i) => x.offsetDb - z[i].offsetDb);
  };
  for (const ascending of [true, false]) {
    const f = makeFigure(`Climb_${ascending ? 'up' : 'dn'}`);
    const sc = planStairClimb(f, { base: [0, 0, 0], yaw: 0, steps: 4, rise: 0.17, run: 0.28, ascending, startFrame: 0, fps: 60 });
    const r = readLandings(f, (fr) => f.applyPose(sc.pose(fr)), { end: sc.endFrame + 10, fps: 60 });
    const dbs = pureDb(r);
    checkEq(r.landings.length, 5, `planStairClimb ${ascending ? 'up' : 'down'} gives 5 landings`);
    check(r.landings.every((l) => l.speed <= 0.25), `planStairClimb ${ascending ? 'up' : 'down'} speed stays calm`);
    check(dbs[0] >= -4 && dbs[0] <= -1 && dbs[4] >= -4 && dbs[4] <= -1, `planStairClimb ${ascending ? 'up' : 'down'} short stair steps sit in -4..-1 dB`);
    check(dbs.every((d) => d <= 1e-9), `planStairClimb ${ascending ? 'up' : 'down'} never exceeds level walk (0 dB)`);
  }
  {
    const f = makeFigure('CalmTogether');
    const pt = planTerrainWalk(f, { waypoints: [[0, 0], [0, 2.6]], ground, startFrame: 0, fps: 60, pace: 0.7, together: true });
    const rt = readLandings(f, (fr) => f.applyPose(pt.pose(fr)), { end: pt.endFrame + 10, fps: 60 });
    const dbs = pureDb(rt);
    const treadDbs = dbs.slice(2, 7);
    check(treadDbs.every((d) => d >= -4 && d <= -1), `together calm stair treads sit in -4..-1 dB (${treadDbs.map((v) => v.toFixed(2)).join(', ')})`);
    check(dbs.every((d) => d <= 1e-9), 'together calm stairs never exceed level walk (0 dB)');
  }
  {
    const f = makeFigure('Shuffle12');
    const rest = f.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const sh = planTerrainWalk(f, {
      feet: [{ x: rest.feet[0].pos[0], z: 0, yaw: 0 }, { x: rest.feet[1].pos[0], z: 0, yaw: 0 }],
      places: [{ foot: 0, x: rest.feet[0].pos[0], z: 0.12, yaw: 0 }, { foot: 1, x: rest.feet[1].pos[0], z: 0.12, yaw: 0 }],
      ground: () => 0, startFrame: 0, fps: 60,
    });
    const r = readLandings(f, (fr) => f.applyPose(sh.pose(fr)), { end: sh.endFrame + 10, fps: 60 });
    const dbs = pureDb(r);
    checkEq(r.landings.length, 2, '12 cm terrain shuffle gives 2 landings');
    check(dbs.every((d) => d <= -5.2), `12 cm shuffle stays <= -5.2 dB (${dbs.map((v) => v.toFixed(2)).join(', ')})`);
  }
}

function testSweepingDemo() {
  const s = createSweepingScene();
  // Fast spy on garments.rest and cloth vertex version (11 frames) before full 17 s run.
  let restCalls = 0;
  const origRest = s.figure.garments.rest;
  s.figure.garments.rest = (work) => { restCalls++; return origRest(work); };
  const clothAttr = s.figure.garments.parts[0].geometry.attributes.position;
  const verShort = clothAttr.version;
  readLandings(s.figure, (f) => s.pose(f / s.fps), { end: 10, fps: s.fps });
  checkEq(restCalls, 1, 'readLandings rests continuous cloth via garments.rest');
  checkEq(clothAttr.version - verShort, 1, 'continuous cloth drapes exactly once at the end (not per frame)');

  restCalls = 0;
  const verBefore = clothAttr.version;
  const rep = readLandings(s.figure, (f) => s.pose(f / s.fps), { end: s.totalFrames, fps: s.fps });
  s.figure.garments.rest = origRest;

  checkEq(restCalls, 1, 'full sweeping demo rests continuous cloth via garments.rest');
  checkEq(clothAttr.version - verBefore, 1, 'full sweeping demo drapes cloth once at the end');
  checkEq(rep.ok, true, 'sweeping demo report ok');
  checkEq(rep.checked.figures, 1, 'sweeping checked.figures');
  checkEq(rep.checked.frames, s.totalFrames + 1, 'sweeping checked.frames');
  checkEq(rep.landings.length, 2, 'sweeping demo has exactly 2 landings');
  for (const l of rep.landings) {
    checkEq(l.who, 'Sweeper', 'sweeping landing who');
    checkNear(l.way, 0.20, 1e-3, 'sweeping landing way is 0.20 m');
    check(l.lift < l.way, 'sweeping landing lift is below 0.20 m');
  }
  // Compare sweeping cues against full-strength cues at the same indices: 4.2 dB softer.
  const cues = cuesFromLandings(rep, { surface: 'stone', seed: 1 });
  const full = cuesFromLandings(rep, { surface: 'stone', seed: 1, softest: 0 });
  checkEq(cues.length, 2, 'sweeping demo gives 2 cues');
  cues.forEach((c, i) => {
    checkNear(full[i].offsetDb - c.offsetDb, 4.2, 1e-9, `sweeping step ${i} is 4.2 dB softer`);
    checkEq(c.id, `step.Sweeper.${i}`, `sweeping cue ${i} id`);
  });

  // Cloth resting parity: final garment vertices after readLandings match posing the final frame directly.
  const snapAfterRead = s.figure.garments.parts.map((m) => Float32Array.from(m.geometry.attributes.position.array));
  s.pose(s.totalFrames / s.fps);
  s.figure.garments.parts.forEach((m, k) => {
    const arr = m.geometry.attributes.position.array;
    let maxDiff = 0;
    for (let j = 0; j < arr.length; j++) maxDiff = Math.max(maxDiff, Math.abs(arr[j] - snapAfterRead[k][j]));
    checkEq(maxDiff, 0, `sweeping cloth part ${k} matches direct drape after readLandings`);
  });

  // Cloth still restores cleanly if evalFrame throws mid-run.
  const verPreThrow = clothAttr.version;
  assert.throws(
    () => readLandings(s.figure, (f) => { if (f === 5) throw new Error('boom'); s.pose(f / s.fps); }, { end: 10, fps: s.fps }),
    /boom/,
  );
  checks++;
  checkEq(clothAttr.version - verPreThrow, 1, 'cloth drapes once in finally after evalFrame error');
}

function testSlowTurnAndChildTurns() {
  // Four calm turn conditions via planTurnInPlace, including 24 deg on a 1.20 m child and 1.72 m adult.
  for (const [deg, height] of [[24, 1.20], [24, 1.72], [90, 1.72], [180, 1.88]]) {
    const fig = makeFigure(`Turn_${deg}_${height}`, { height });
    const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const plan = planTurnInPlace(fig, base, deg * DEG, { start: 0.5 });
    const end = Math.ceil(plan.duration * 60) + 5;
    const rep = readLandings(fig, (f) => fig.applyPose(plan.pose(f / 60)), { end, fps: 60 });
    checkEq(rep.ok, true, `turn ${deg} deg (${height} m) ok`);
    checkEq(rep.landings.length, plan.landings.length, `turn ${deg} deg (${height} m) landing count matches plan`);
    rep.landings.forEach((l, i) => {
      checkNear(l.frame, plan.landings[i].t * 60, 1, `turn ${deg} deg (${height} m) step ${i} within 1 frame`);
      checkEq(l.foot, plan.landings[i].foot, `turn ${deg} deg (${height} m) step ${i} foot`);
      checkNear(l.way, plan.landings[i].way, 0.004, `turn ${deg} deg (${height} m) step ${i} ball way matches plan`);
    });

    // Reused pose buffer returned from evalFrame (without calling applyPose) still poses every frame.
    if (deg === 90) {
      const buf = createPoseBuffer();
      let bufCalls = 0;
      const orig = fig.applyPose;
      fig.applyPose = (p) => { bufCalls++; return orig(p); };
      const bufRep = readLandings(fig, (f) => plan.pose(f / 60, buf), { end, fps: 60 });
      fig.applyPose = orig;
      checkEq(bufCalls, end + 1, 'reused pose buffer poses every frame once');
      assert.deepEqual(bufRep.landings, rep.landings, 'reused pose buffer gives identical landings');
      checks++;
    }

    // cuesFromLandings accepts plan.landings directly (missing lift and who) AND the plan object.
    const fromList = cuesFromLandings(plan.landings, { surface: 'stone', seed: 2 });
    const fromPlan = cuesFromLandings(plan, { surface: 'stone', seed: 2 });
    assert.deepEqual(fromList, fromPlan, `turn ${deg} deg: plan.landings and plan object give identical cues`);
    checks++;
    checkEq(fromList.length, plan.landings.length, `turn ${deg} deg cues from plan.landings`);
    fromList.forEach((c, i) => {
      checkEq(c.id, `step.figure.${i}`, `turn ${deg} deg missing who falls back to figure`);
      checkNear(c.start, plan.landings[i].t, 1e-12, `turn ${deg} deg cue start matches plan.landings[${i}].t`);
    });
    const fromRead = cuesFromLandings(rep, { surface: 'stone', seed: 2 });
    checkEq(fromRead[0].id, `step.Turn_${deg}_${height}.0`, `turn ${deg} deg cues from readLandings keep who`);
  }

  // poseStepTurn 24 deg on 1.72 m adult counts both steps via shoe ball path.
  const stFig = makeFigure('StepTurn24', { height: 1.72 });
  const stBase = stFig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const stRep = readLandings(stFig, (f) => stFig.applyPose(poseStepTurn(stFig, { root: stBase.root, endYaw: 24 * DEG, steps: 2, u: Math.min(1, f / 36) })), { end: 40, fps: 60 });
  checkEq(stRep.landings.length, 2, 'poseStepTurn 24 deg gives 2 landings via shoe ball path');

  // 1.20 m child planTurnWalkTurn at 24 fps counts all 12 turn steps plus all 6 straight walk steps.
  const kid = makeFigure('Kid', { height: 1.20 });
  const twt = planTurnWalkTurn(kid, { startPos: [0, 0, 0], startYaw: 0, walkYaw: Math.PI / 2, endYaw: Math.PI, walkDist: 2.2, tStart: 0.2 }, { fps: 24 });
  const twtRep = readLandings(kid, (f) => kid.applyPose(twt.pose(f)), { end: Math.ceil((twt.timings.t3 + 0.3) * 24), fps: 24 });
  checkEq(twtRep.landings.length, 18, '1.20 m child planTurnWalkTurn counts all 18 landings (12 turn + 6 walk)');

  // planFootSteps small side steps and the two-figure turning demo scene (all 24 steps including 24 deg turns).
  const fig = makeFigure('Stepper');
  const rest = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const stepPlan = planFootSteps(fig, rest, [
    { foot: 1, at: 0.4, take: 0.6, x: rest.feet[1].pos[0] + 0.15, z: rest.feet[1].pos[2] },
    { foot: 0, at: 1.2, take: 0.6, x: rest.feet[0].pos[0] + 0.15, z: rest.feet[0].pos[2] },
  ]);
  const stepRead = readLandings(fig, (f) => fig.applyPose(stepPlan.pose(f / 60)), { end: Math.ceil(stepPlan.duration * 60) + 5, fps: 60 });
  checkEq(stepRead.landings.length, 2, 'planFootSteps gives 2 landings');
  stepRead.landings.forEach((l, i) => {
    checkNear(l.frame, stepPlan.landings[i].t * 60, 1, `planFootSteps step ${i} within 1 frame`);
    checkNear(l.way, 0.15, 1e-3, `planFootSteps step ${i} way = 0.15 m`);
  });

  const ts = createTurningScene();
  let freeCalls = 0;
  let trayCalls = 0;
  const origFree = ts.figures.free.applyPose;
  const origTray = ts.figures.tray.applyPose;
  ts.figures.free.applyPose = (p) => { freeCalls++; return origFree(p); };
  ts.figures.tray.applyPose = (p) => { trayCalls++; return origTray(p); };
  const demoRead = readLandings([ts.figures.free, ts.figures.tray], (f) => ts.pose(f / ts.fps), { end: ts.totalFrames, fps: ts.fps });
  ts.figures.free.applyPose = origFree;
  ts.figures.tray.applyPose = origTray;
  checkEq(freeCalls, ts.totalFrames + 1, 'turning demo poses free figure once per frame');
  checkEq(trayCalls, ts.totalFrames + 1, 'turning demo poses tray figure once per frame');
  checkEq(demoRead.ok, true, 'turning demo report ok');
  checkEq(demoRead.checked.figures, 2, 'turning demo checked 2 figures');
  checkEq(demoRead.landings.filter((l) => l.who === 'TurnFree').length, 12, 'turning demo catches all 12 TurnFree landings including 24 deg');
  checkEq(demoRead.landings.filter((l) => l.who === 'TurnTray').length, 12, 'turning demo catches all 12 TurnTray landings including 24 deg');
  const demoCues = cuesFromLandings(demoRead, { surface: 'stone' });
  checkEq(new Set(demoCues.map((c) => c.id)).size, demoCues.length, 'turning demo cue IDs unique');
}

function testDrawnShoeAndRealMovers() {
  // 1. Stale rocker: 2 on planted: false movers (stretch_legs and chainMotionPhases inertialize).
  {
    const K = createAtelier();
    const st = new THREE.Group();
    const fig = createFigure(K, st, { name: 'A' });
    const sofa = createSeating(K, st, 'sofa.chesterfield', { x: 0, z: 0, yaw: 0 });
    const base = poseSettleBack(fig, { piece: sofa, u: 1 });
    const parts = SMALL_ACTIONS.stretch_legs.make({ t: 1, side: 0, r: (k) => hash01(1, k) });
    const talk = createTalk({ words: { lines: [] }, score: { actions: [{ who: 'A', from: 1, until: 1 + SMALL_ACTIONS.stretch_legs.takes, ...parts }] } });
    const rep = readLandings(fig, (f) => fig.applyPose(talk.layer(clonePose(base), fig, 'A', f / 60)), { end: 520, fps: 60 });
    checkEq(rep.landings.length, 4, 'SMALL_ACTIONS.stretch_legs recovers all 4 landings despite stale rocker: 2');
  }
  {
    const fig = makeFigure('Chain');
    const pA = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
    const pLift = fig.restPose({ x: 0, y: 0, z: 0.15, yaw: 0 });
    const pB = fig.restPose({ x: 0, y: 0, z: 0.30, yaw: 0 });
    pA.feet.forEach((f) => { f.rocker = 2; });
    pLift.feet.forEach((f) => { f.pos[1] = 0.05; f.planted = false; f.rocker = 2; });
    pB.feet.forEach((f) => { f.rocker = 2; });
    const ch = chainMotionPhases([
      { start: 0, end: 20, pose: () => clonePose(pA) },
      { start: 20, end: 35, pose: () => clonePose(pLift) },
      { start: 35, end: 80, pose: () => clonePose(pB) },
    ], { blend: 12, mode: 'inertialize' });
    const rep = readLandings(fig, (f) => fig.applyPose(ch(f)), { end: 80, fps: 60 });
    checkEq(rep.landings.length, 2, 'chainMotionPhases(inertialize) recovers landings with stale rocker: 2');
  }

  // 2. poseBarStool swivel gives 0 phantom landings (lift === 0, foot never left its rung),
  //    and 1.20 m child mount/dismount drops the hanging floor landing while keeping real rung/floor landings.
  for (const height of [1.20, 1.72]) {
    const K = createAtelier();
    const st = new THREE.Group();
    const fig = createFigure(K, st, { name: `Bar_${height}`, height, hands: 'articulated' });
    const stool = createSeating(K, st, 'chair.loop_bar_stool', { x: 0, z: 0, yaw: 0 });
    const ctr = createSeating(K, st, 'table.counter_42');
    pairSeating(stool, ctr);

    const sDur = motionDuration('poseBarStool', { phase: 'swivel', angle: Math.PI / 3 }).seconds;
    const swRep = readLandings(fig, (f) => fig.applyPose(poseBarStool(fig, {
      piece: stool, counter: ctr, phase: 'swivel', u: Math.min(1, f / (sDur * 60)), swivelFrom: 0, swivelTo: Math.PI / 3,
    })), { end: Math.ceil(sDur * 60) + 4, fps: 60 });
    checkEq(swRep.landings.length, 0, `poseBarStool swivel (${height} m) emits 0 phantom footsteps`);

    const mDur = motionDuration('poseBarStool', { phase: 'mount' }).seconds;
    const mRep = readLandings(fig, (f) => fig.applyPose(poseBarStool(fig, {
      piece: stool, counter: ctr, phase: 'mount', u: Math.min(1, f / (mDur * 60)),
    })), { end: Math.ceil(mDur * 60) + 4, fps: 60 });
    const dDur = motionDuration('poseBarStool', { phase: 'dismount' }).seconds;
    const dRep = readLandings(fig, (f) => fig.applyPose(poseBarStool(fig, {
      piece: stool, counter: ctr, phase: 'dismount', u: Math.min(1, f / (dDur * 60)),
    })), { end: Math.ceil(dDur * 60) + 4, fps: 60 });

    if (height < 1.3) {
      checkEq(mRep.landings.length, 2, '1.20 m child bar mount skips hanging floor landing and keeps 2 rung landings');
      check(mRep.landings.every((l) => l.position[1] > 0.30), '1.20 m child bar mount landings are on the rung');
      checkEq(dRep.landings.length, 2, '1.20 m child bar dismount skips hanging floor landing and keeps 2 real floor landings');
      check(dRep.landings.every((l) => l.frame >= 150 && Math.abs(l.position[1]) < 0.01), '1.20 m child bar dismount landings are real floor touchdowns');
    } else {
      checkEq(mRep.landings.length, 3, '1.72 m adult bar mount keeps all 3 real landings');
      checkEq(dRep.landings.length, 3, '1.72 m adult bar dismount keeps all 3 real landings');
    }
  }

  // 3. Airborne frame 0 without loop marks first landing `partial: true` (ball_play_scene); loop: true clears it.
  const bp = createBallPlayScene();
  const bpFigs = Object.fromEntries(Object.entries(bp.players).map(([k, v]) => [v.figure.name || k, v.figure]));
  const bpOpen = readLandings(bpFigs, (f) => bp.pose(f / bp.fps), { end: bp.totalFrames, fps: bp.fps, loop: false });
  const bpLoop = readLandings(bpFigs, (f) => bp.pose(f / bp.fps), { end: bp.totalFrames, fps: bp.fps, loop: true });
  checkEq(bpOpen.landings.length, 6, 'ball play without loop gives 6 landings');
  checkEq(bpOpen.landings.filter((l) => l.partial === true).length, 1, 'ball play without loop marks airborne frame-0 first landing partial: true');
  checkEq(bpOpen.landings[0].partial, true, 'ball play first landing is the partial one');
  checkEq(bpLoop.landings.length, 6, 'ball play with loop gives 6 landings');
  checkEq(bpLoop.landings.filter((l) => l.partial).length, 0, 'ball play with loop has no partial landing');
}

function testStandingAndChecked() {
  const fig = makeFigure('IdlePerson');
  const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const standing = readLandings(fig, (f) => fig.applyPose(poseStandingIdle(fig, base, f / 60, { seed: 4 })), { end: 120, fps: 60 });
  checkEq(standing.ok, true, 'standing person ok with zero landings');
  assert.deepEqual(standing.violations, [], 'standing person has no violations');
  checks++;
  assert.deepEqual(standing.landings, [], 'standing person has no landings');
  checks++;
  assert.deepEqual(standing.checked, { figures: 1, frames: 121, landings: 0 }, 'standing checked counts');
  checks++;
  assert.deepEqual(cuesFromLandings(standing), [], 'empty landings yields empty cues');
  checks++;

  // Empty figures list or map fails with NOTHING_CHECKED via withChecked.
  const emptyList = readLandings([], () => {}, { end: 10 });
  checkEq(emptyList.ok, false, 'empty figure list fails');
  assert.ok(codes(emptyList).includes('NOTHING_CHECKED'), 'empty figure list gives NOTHING_CHECKED');
  checks++;
  const emptyMap = readLandings({}, () => {}, { end: 10 });
  checkEq(emptyMap.ok, false, 'empty figure map fails');
  assert.ok(codes(emptyMap).includes('NOTHING_CHECKED'), 'empty figure map gives NOTHING_CHECKED');
  checks++;

  // Prove readLandings through proveAudit for NOTHING_CHECKED.
  const proved = proveAudit(
    () => readLandings(fig, (f) => fig.applyPose(base), { end: 10 }),
    [{ name: 'no figures passed', code: 'NOTHING_CHECKED', run: () => readLandings([], () => {}, { end: 10 }) }],
    { name: 'readLandings' },
  );
  checkEq(proved.ok, true, 'proveAudit confirms readLandings catches missing figures');
}

function testPlantedFaults() {
  const fig = makeFigure('Planted');
  const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });

  // Helper for a smooth one-way horizontal shift with small vertical lift.
  const makeShiftEval = (dist, liftHeight = 0.01) => (f) => {
    const p = clonePose(base);
    if (f >= 10 && f < 20) {
      const u = (f - 9) / 11;
      p.feet[0].planted = false;
      p.feet[0].rocker = 0;
      p.feet[0].pos[2] += dist * u;
      p.feet[0].pos[1] += liftHeight * Math.sin(Math.PI * u);
    } else if (f >= 20) {
      p.feet[0].pos[2] += dist;
    }
    fig.applyPose(p);
  };

  // 1. A 2 cm twitch and a 3.5 cm shift give nothing, while a 4.5 cm step counts (pinning least = 0.04).
  const twitch = readLandings(fig, makeShiftEval(0.02, 0.01), { end: 30, fps: 60 });
  checkEq(twitch.landings.length, 0, '2 cm twitch gives no landing at default least = 0.04');
  const twitchZero = readLandings(fig, makeShiftEval(0.02, 0.01), { end: 30, fps: 60, least: 0 });
  checkEq(twitchZero.landings.length, 1, 'same 2 cm twitch is seen when least = 0');
  const shift35 = readLandings(fig, makeShiftEval(0.035, 0.01), { end: 30, fps: 60 });
  checkEq(shift35.landings.length, 0, '3.5 cm shift gives no landing (pins least > 0.035)');
  const step45 = readLandings(fig, makeShiftEval(0.045, 0.01), { end: 30, fps: 60 });
  checkEq(step45.landings.length, 1, '4.5 cm step counts (pins least <= 0.045)');

  // Boundary pins for AIR_GAP_MAX = 0.03 (4.5 cm hangs in air -> 0; 2.0 cm reaches -> 1) and
  // monotonic step-up clearance (lift === 0 while highSole > fromSoleY -> 1).
  const makeAirGapTest = (gapY) => readLandings(fig, (f) => {
    const p = clonePose(base);
    p.root.y = gapY;
    if (f >= 10 && f < 18) {
      p.feet[0].planted = false;
      p.feet[0].rocker = 0;
      p.feet[0].pos[1] += 0.10 * Math.sin(Math.PI * ((f - 9) / 9));
    }
    fig.applyPose(p);
  }, { end: 25, fps: 60 });
  checkEq(makeAirGapTest(0.045).landings.length, 0, '4.5 cm hanging sole above ground is rejected (pins AIR_GAP_MAX < 0.045)');
  checkEq(makeAirGapTest(0.020).landings.length, 1, '2.0 cm sole gap still counts as landing (pins AIR_GAP_MAX >= 0.020)');

  const monoStepUp = readLandings(fig, (f) => {
    const p = clonePose(base);
    const u = f < 10 ? 0 : f < 20 ? (f - 9) / 10 : 1;
    p.root.y = 0.10 * u;
    p.root.z = 0.05 * u;
    p.feet[0].planted = f < 10 || f >= 20;
    p.feet[0].rocker = p.feet[0].planted ? 2 : 0;
    p.feet[0].pos[1] = 0.10 * u;
    p.feet[0].pos[2] = base.feet[0].pos[2] + 0.10 * u;
    p.feet[1].pos[1] = 0.10 * u;
    fig.applyPose(p);
  }, { end: 26, fps: 60 });
  checkEq(monoStepUp.landings.length, 1, 'monotonic step-up with zero overshoot (lift === 0) still counts');
  checkNear(monoStepUp.landings[0].lift, 0, 1e-6, 'monotonic step-up has zero overshoot lift');

  // Downward impact speed: gentle 20 cm lower lands soft, while fast stamps and parabolic jumps stand out (up to +2 dB).
  const gentle20 = readLandings(fig, (f) => {
    const p = clonePose(base);
    if (f >= 5 && f < 75) {
      p.feet[0].planted = false;
      p.feet[0].rocker = 0;
      p.feet[0].pos[1] += f < 15 ? 0.20 * ((f - 4) / 11) : 0.20 * (1 - (f - 15) / 60);
    }
    fig.applyPose(p);
  }, { end: 85, fps: 60 });
  checkEq(gentle20.landings.length, 1, 'gentle 20 cm lower gives 1 landing');
  checkNear(gentle20.landings[0].speed, 0.20, 0.02, 'gentle 20 cm lower speed is ~0.20 m/s');
  const gentle20Cue = cuesFromLandings(gentle20, { seed: 0 })[0];
  checkNear(gentle20Cue.offsetDb, -6.07, 0.08, 'gentle 20 cm lower lands soft (~ -6.07 dB), not loud like a stamp');

  const makeFastStamp = (liftHeight) => readLandings(fig, (f) => {
    const p = clonePose(base);
    if (f >= 10 && f < 20) {
      p.feet[0].planted = false;
      p.feet[0].rocker = 0;
      p.feet[0].pos[1] += f <= 17 ? liftHeight * ((f - 9) / 8) : liftHeight * ((20 - f) / 3);
    }
    fig.applyPose(p);
  }, { end: 30, fps: 60 });
  const stamp12 = makeFastStamp(0.12);
  checkEq(stamp12.landings.length, 1, 'fast 12 cm stamp gives 1 landing');
  checkNear(stamp12.landings[0].way, 0, 1e-6, 'fast 12 cm stamp way is 0');
  checkNear(stamp12.landings[0].lift, 0.12, 1e-6, 'fast 12 cm stamp lift is 0.12 m');
  checkNear(stamp12.landings[0].speed, 2.40, 0.05, 'fast 12 cm stamp speed is ~2.40 m/s');
  const stamp12Cue = cuesFromLandings(stamp12, { seed: 0 })[0];
  check(stamp12Cue.offsetDb > 0 && stamp12Cue.offsetDb <= 2, `fast 12 cm stamp stands out above walk (${stamp12Cue.offsetDb.toFixed(2)} dB)`);

  const stamp20 = makeFastStamp(0.20);
  checkNear(stamp20.landings[0].speed, 4.00, 0.05, 'fast 20 cm stamp speed is ~4.00 m/s');
  const stamp20Cue = cuesFromLandings(stamp20, { seed: 0 })[0];
  checkNear(stamp20Cue.offsetDb, 2, 1e-6, 'fast 20 cm stamp caps at +2.00 dB');

  // Jump via root.y only (parabolic 30 cm gravity jump): drawn shoe lifts and lands above walk strength.
  const rootJump = readLandings(fig, (f) => {
    const p = clonePose(base);
    const dur = 2 * Math.sqrt((2 * 0.30) / 9.81);
    const t = (f - 10) / 60;
    if (t > 0 && t < dur) {
      p.root.y = 0.5 * 9.81 * t * (dur - t);
      p.feet[0].planted = false; p.feet[0].rocker = 0;
      p.feet[1].planted = false; p.feet[1].rocker = 0;
    }
    fig.applyPose(p);
  }, { end: 50, fps: 60 });
  checkEq(rootJump.landings.length, 2, 'root.y jump gives 2 landings from drawn shoes');
  check(rootJump.landings[0].speed > 1.7, `30 cm parabolic jump speed > 1.7 m/s (${rootJump.landings[0].speed.toFixed(2)})`);
  const jumpCues = cuesFromLandings(rootJump, { seed: 0 });
  check(jumpCues[0].offsetDb > 0 && jumpCues[0].offsetDb <= 2, `30 cm parabolic jump stands out above walk (${jumpCues[0].offsetDb.toFixed(2)} dB)`);

  // 2. planted false for one frame while rocker is 1 or 4 gives nothing; rocker 0 or stale rocker 2 DOES count.
  const makeRockerGlitch = (rocker) => (f) => {
    const p = clonePose(base);
    if (f === 15) {
      p.feet[0].planted = false;
      p.feet[0].rocker = rocker;
      p.feet[0].pos[1] += 0.06; // exceeds least = 0.04 so only rocker rule decides
    }
    fig.applyPose(p);
  };
  checkEq(readLandings(fig, makeRockerGlitch(1), { end: 30, fps: 60 }).landings.length, 0, 'planted=false with rocker=1 gives nothing');
  checkEq(readLandings(fig, makeRockerGlitch(4), { end: 30, fps: 60 }).landings.length, 0, 'planted=false with rocker=4 gives nothing');
  checkEq(readLandings(fig, makeRockerGlitch(0), { end: 30, fps: 60 }).landings.length, 1, 'planted=false with rocker=0 gives 1 landing');
  checkEq(readLandings(fig, makeRockerGlitch(2), { end: 30, fps: 60 }).landings.length, 1, 'planted=false with stale rocker=2 gives 1 landing');

  // 3. A loop with a foot in the air at the join gives one landing, not two.
  const loopFrames = 60;
  const loopEval = (f) => {
    const k = ((f % loopFrames) + loopFrames) % loopFrames;
    const p = clonePose(base);
    const inAir = k >= 50 || k < 10;
    if (inAir) {
      const stepIdx = k >= 50 ? k - 49 : k + 11;
      const u = stepIdx / 21;
      p.root.z = 0.15 * u;
      p.root.y = -0.02 * u;
      p.feet[0].planted = false;
      p.feet[0].rocker = 0;
      p.feet[0].pos[2] = base.feet[0].pos[2] + 0.30 * u;
      p.feet[0].pos[1] = k >= 50 ? 0.05 * Math.sin(Math.PI * u) : 0.08 * Math.sin(Math.PI * u);
    } else {
      // Grounded at +0.30 after landing (10..29) and back at 0 before the next takeoff (30..49).
      p.root.z = k < 30 ? 0.15 : 0;
      p.root.y = k < 30 ? -0.02 : 0;
      p.feet[0].planted = true;
      p.feet[0].rocker = 2;
      p.feet[0].pos[2] = base.feet[0].pos[2] + (k < 30 ? 0.30 : 0);
    }
    fig.applyPose(p);
  };
  const looped = readLandings(fig, loopEval, { start: 0, end: loopFrames, fps: 60, loop: true });
  checkEq(looped.ok, true, 'loop readLandings ok');
  checkEq(looped.checked.frames, loopFrames, 'loop checks exactly end - start frames');
  checkEq(looped.landings.length, 1, 'loop with foot in air across join gives one landing, not two');
  checkEq(looped.landings[0].frame, 10, 'loop wrapped landing is at frame 10');
  checkNear(looped.landings[0].t, 10 / 60, 1e-12, 'loop wrapped landing t = 10 / 60');
  checkNear(looped.landings[0].way, 0.30, 1e-6, 'loop wrapped landing measures full way from before join');
  check(looped.landings[0].lift > 0.055 && looped.landings[0].lift <= 0.08, `loop wrapped landing tracks peak lift across join (${looped.landings[0].lift})`);
  check(!looped.landings[0].partial, 'loop wrapped landing is complete, not partial');

  // Loop landing right on frame 0 (airborne 50..59, grounded 0..49).
  const joinZeroEval = (f) => {
    const k = ((f % loopFrames) + loopFrames) % loopFrames;
    const p = clonePose(base);
    if (k >= 50) {
      p.feet[0].planted = false;
      p.feet[0].rocker = 0;
      p.feet[0].pos[1] += 0.09 * Math.sin(Math.PI * ((k - 49) / 11));
    }
    fig.applyPose(p);
  };
  const joinZeroLoop = readLandings(fig, joinZeroEval, { start: 0, end: loopFrames, fps: 60, loop: true });
  checkEq(joinZeroLoop.landings.length, 1, 'loop landing right at frame 0 gives 1 landing');
  checkEq(joinZeroLoop.landings[0].frame, 0, 'loop landing right at frame 0 has frame = 0');
  check(joinZeroLoop.landings[0].speed > 1.0, `loop landing at frame 0 wraps speed across join (${joinZeroLoop.landings[0].speed})`);
  const joinZeroNoLoop = readLandings(fig, joinZeroEval, { start: 0, end: loopFrames - 1, fps: 60, loop: false });
  checkEq(joinZeroNoLoop.landings.length, 0, 'same range without loop gives 0 landings');

  // Always airborne in a loop gives 0 landings.
  const flying = readLandings(fig, () => {
    const p = clonePose(base);
    p.feet.forEach((ft) => { ft.planted = false; ft.rocker = 0; ft.pos[1] += 0.2; });
    fig.applyPose(p);
  }, { start: 0, end: 20, fps: 60, loop: true });
  checkEq(flying.landings.length, 0, 'continuously airborne feet in loop give 0 landings');

  // Foot starting already airborne on negative-Y ground (loop: false): true lift, way from frame 0, marked partial: true.
  const lowAir = readLandings(fig, (f) => {
    const p = clonePose(base);
    const inAir = f < 5;
    p.root.y = -0.51;
    p.root.z = inAir ? 0.06 * (f / 5) : 0.06;
    p.feet[0].planted = !inAir;
    p.feet[0].rocker = inAir ? 0 : 2;
    p.feet[0].pos[1] = -0.5 + (inAir ? 0.08 * Math.sin(Math.PI * ((f + 1) / 6)) : 0);
    p.feet[0].pos[2] = base.feet[0].pos[2] + (inAir ? 0.12 * (f / 5) : 0.12);
    p.feet[1].pos[1] = -0.5;
    fig.applyPose(p);
  }, { start: 0, end: 10, fps: 60 });
  checkEq(lowAir.landings.length, 1, 'airborne start on negative-Y ground gives 1 landing');
  checkEq(lowAir.landings[0].partial, true, 'airborne start without loop is marked partial: true');
  checkNear(lowAir.landings[0].way, 0.12, 0.005, 'airborne start measures way from frame 0');
  checkNear(lowAir.landings[0].lift, 0.08, 0.005, 'airborne start on negative-Y ground tracks true lift (~0.08 m, not 0.50 m)');

  // 4. All steps at full strength must fail the comparison of a 15 cm with a 60 cm step (at least 4 dB).
  const checkShortVsLong = (opts = {}) => {
    const shortCue = cuesFromLandings([{ who: 'A', foot: 0, t: 1, position: [0, 0, 0], way: 0.15, lift: 0.02 }], opts)[0];
    const longCue = cuesFromLandings([{ who: 'A', foot: 0, t: 1, position: [0, 0, 0], way: 0.60, lift: 0.05 }], opts)[0];
    const diffDb = longCue.offsetDb - shortCue.offsetDb;
    const violations = diffDb >= 4 ? [] : [{ code: 'SHORT_STEP_TOO_LOUD', diffDb, required: 4 }];
    return withChecked({ ok: violations.length === 0, violations, diffDb }, { pairs: 1 }, { name: 'stepStrengthComparison' });
  };
  const strengthProof = proveAudit(
    () => checkShortVsLong({ surface: 'stone', seed: 1 }),
    [{ name: 'all steps at full strength', code: 'SHORT_STEP_TOO_LOUD', run: () => checkShortVsLong({ surface: 'stone', seed: 1, softest: 0 }) }],
    { name: 'stepStrengthComparison' },
  );
  checkEq(strengthProof.ok, true, 'proveAudit confirms full-strength fault fails 15 cm vs 60 cm comparison (>= 4 dB)');
  checkNear(strengthProof.diffDb, 4.9, 1e-9, '60 cm vs 15 cm difference is 4.9 dB');

  // Exact strength curve checkpoints: with `speed`, max(way / full, speed / 1.5) + up to +2 dB above 1.5 m/s;
  // without `speed` (planner landings), max(way, lift) / full with no extra boost.
  const cueAt = (way, lift = 0, speed = undefined, opts = {}) => {
    const rec = { who: 'A', foot: 0, t: 1, position: [0, 0, 0], way, lift };
    if (speed !== undefined) rec.speed = speed;
    return cuesFromLandings([rec], { surface: 'stone', seed: 1, ...opts })[0];
  };
  const ref0 = cueAt(0.50, 0, 0).offsetDb;
  checkNear(cueAt(0.80, 0, 0.3).offsetDb - ref0, 0, 1e-9, '0.80 m stride matches 0.50 m (0 dB)');
  checkNear(cueAt(0.20, 0.03, 0.05).offsetDb - ref0, -4.2, 1e-9, '0.20 m low step is -4.2 dB');
  checkNear(cueAt(0.10, 0.02, 0.02).offsetDb - ref0, -5.6, 1e-9, '0.10 m low step is -5.6 dB');
  checkNear(cueAt(0, 0.20, 0.20).offsetDb - ref0, -7 * (1 - 0.2 / 1.5), 1e-9, 'slow 0.20 m/s lower ignores lift/0.2 (-6.07 dB)');
  checkNear(cueAt(0, 0.12, 0.75).offsetDb - ref0, -3.5, 1e-9, '0.75 m/s impact reaches half share (-3.5 dB)');
  checkNear(cueAt(0, 0.12, 1.50).offsetDb - ref0, 0, 1e-9, '1.50 m/s impact reaches full strength (0 dB)');
  checkNear(cueAt(0, 0.12, 2.00).offsetDb - ref0, 1, 1e-9, '2.00 m/s stamp gains +1 dB');
  checkNear(cueAt(0, 0.20, 3.00).offsetDb - ref0, 2, 1e-9, '3.00 m/s stamp caps at +2 dB');
  checkNear(cueAt(0, 0.20, 5.00).offsetDb - ref0, 2, 1e-9, '5.00 m/s stamp stays capped at +2 dB');
  checkNear(cueAt(0, 0.20, undefined).offsetDb - ref0, -4.2, 1e-9, 'planner landing without speed scales lift by full (0.20/0.5 = -4.2 dB)');
  checkNear(cueAt(0.50, 0, 0, { effortDb: -2 }).offsetDb - ref0, -2, 1e-9, 'effortDb shifts offsetDb');
  // Boost still stays inside level class ceiling (+8 dB on step_shoe, +7 dB on step_heel).
  checkNear(cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0, lift: 0.2, speed: 3.0 }], { surface: 'marble', seed: 0, effortDb: 6 })[0].offsetDb, 7, 1e-9, 'stamp boost clamps inside step_heel +7 dB ceiling');
}

function testTwoPeopleFormsAndSurfaces() {
  const K = createAtelier();
  const stage = new THREE.Group();
  const ada = createFigure(K, stage, { name: 'Ada', height: 1.64 });
  const bora = createFigure(K, stage, { name: 'Bora', height: 1.82 });
  const walkA = planWalk(ada, { waypoints: [[-1, 0], [-1, 2.0]], startFrame: 0, fps: 60 });
  const walkB = planWalk(bora, { waypoints: [[1, 0], [1, 2.0]], startFrame: 12, fps: 60 });
  const end = Math.max(walkA.endFrame, walkB.endFrame) + 10;

  const evalBoth = (f) => {
    ada.applyPose(walkA.pose(f));
    bora.applyPose(walkB.pose(f));
  };
  const fromArray = readLandings([ada, bora], evalBoth, { end, fps: 60 });
  const fromMap = readLandings({ Ada: ada, Bora: bora }, evalBoth, { end, fps: 60 });
  // Array-returning and map-returning evalFrame (without calling applyPose directly).
  const fromArrayRet = readLandings([ada, bora], (f) => [walkA.pose(f), walkB.pose(f)], { end, fps: 60 });
  const fromMapRet = readLandings({ Ada: ada, Bora: bora }, (f) => ({ Ada: walkA.pose(f), Bora: walkB.pose(f) }), { end, fps: 60 });
  assert.deepEqual(fromArray.landings, fromMap.landings, 'array and map forms give identical landings');
  assert.deepEqual(fromArray.landings, fromArrayRet.landings, 'array-returning evalFrame gives identical landings');
  assert.deepEqual(fromArray.landings, fromMapRet.landings, 'map-returning evalFrame gives identical landings');
  checks += 3;

  // Map with key literally named 'pose' works without being misread as a single-pose wrapper.
  const poseKeyMap = readLandings({ pose: ada, other: bora }, (f) => ({ pose: walkA.pose(f), other: walkB.pose(f) }), { end, fps: 60 });
  checkEq(poseKeyMap.landings.length, fromArray.landings.length, 'map with key "pose" reads both figures');
  check(poseKeyMap.landings.some((l) => l.who === 'pose') && poseKeyMap.landings.some((l) => l.who === 'other'), 'map preserves key "pose"');

  // Minimal { root, feet } pose without hands works on both real and stub figures.
  const bareBase = ada.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
  const bareStep = (f) => {
    const f0 = { pos: [...bareBase.feet[0].pos], yaw: 0, planted: true, rocker: 2 };
    const f1 = { pos: [...bareBase.feet[1].pos], yaw: 0, planted: true, rocker: 2 };
    if (f >= 5 && f < 15) {
      const u = (f - 4) / 11;
      f0.planted = false;
      f0.rocker = 0;
      f0.pos[2] += 0.15 * u;
      f0.pos[1] += 0.04 * Math.sin(Math.PI * u);
    } else if (f >= 15) {
      f0.pos[2] += 0.15;
    }
    return { root: { x: 0, y: 0, z: 0, yaw: 0 }, feet: [f0, f1] };
  };
  const bareReal = readLandings(ada, bareStep, { end: 20, fps: 60 });
  checkEq(bareReal.landings.length, 1, 'real figure accepts returned { root, feet } pose without hands');
  const mockFig = { name: 'Stub', pose: null, applyPose(p) { this.pose = p; } };
  const bareMock = readLandings(mockFig, bareStep, { end: 20, fps: 60 });
  checkEq(bareMock.landings.length, 1, 'stub figure accepts returned { root, feet } pose without hands');

  // Same figure passed twice counts once; two different figures with the same name are refused clearly.
  const dupRef = readLandings([ada, ada], (f) => ada.applyPose(walkA.pose(f)), { end: walkA.endFrame + 10, fps: 60 });
  checkEq(dupRef.checked.figures, 1, '[ada, ada] counts same figure once');
  checkEq(dupRef.landings.length, walkA.windows.length, '[ada, ada] does not double landings');
  const dupMap = readLandings({ First: ada, Second: ada }, (f) => ada.applyPose(walkA.pose(f)), { end: walkA.endFrame + 10, fps: 60 });
  checkEq(dupMap.checked.figures, 1, '{ First: ada, Second: ada } counts same figure once');
  const g1 = createFigure(K, stage, { name: 'Guest' });
  const g2 = createFigure(K, stage, { name: 'Guest' });
  assert.throws(() => readLandings([g1, g2], () => {}, { end: 10 }), (err) => err instanceof RangeError && /Guest/.test(err.message));
  checks++;

  checkEq(fromArray.checked.figures, 2, 'two people checked.figures = 2');
  const adaSteps = fromArray.landings.filter((l) => l.who === 'Ada');
  const boraSteps = fromArray.landings.filter((l) => l.who === 'Bora');
  checkEq(adaSteps.length, walkA.windows.length, 'Ada landing count matches her walk');
  checkEq(boraSteps.length, walkB.windows.length, 'Bora landing count matches his walk');
  check(adaSteps.every((l) => l.position[0] < 0), 'Ada landings stay on her side');
  check(boraSteps.every((l) => l.position[0] > 0), 'Bora landings stay on his side');
  for (let i = 1; i < fromArray.landings.length; i++) {
    check(fromArray.landings[i].t >= fromArray.landings[i - 1].t, 'two-person landings are sorted by time');
  }

  // surfaceAt per step wins over surface, mutating pos inside surfaceAt cannot corrupt output, and IDs are step.<who>.<n>.
  const origPos0 = [...fromArray.landings[0].position];
  const cues = cuesFromLandings(fromArray, {
    surface: 'snow',
    surfaceAt: (pos) => {
      const side = pos[0] < 0 ? 'stone' : 'wood';
      pos[0] = 999; // mutate callback argument to prove defensive copy
      return side;
    },
    seed: 1,
  });
  assert.deepEqual([...fromArray.landings[0].position], origPos0, 'mutating pos inside surfaceAt does not mutate input');
  check(cues.every((c) => c.position[0] !== 999), 'mutating pos inside surfaceAt does not corrupt cue position');
  checks++;
  checkEq(cues.length, fromArray.landings.length, 'two-person cue count');
  checkEq(new Set(cues.map((c) => c.id)).size, cues.length, 'two-person cue IDs unique');
  const adaCues = cues.filter((c) => c.id.startsWith('step.Ada.'));
  const boraCues = cues.filter((c) => c.id.startsWith('step.Bora.'));
  checkEq(adaCues.length, adaSteps.length, 'Ada cue IDs match her landings');
  checkEq(boraCues.length, boraSteps.length, 'Bora cue IDs match his landings');
  check(adaCues.every((c) => c.sound === 'steps_stone_leather_cobble'), 'Ada gets stone from surfaceAt');
  check(boraCues.every((c) => c.sound === 'steps_wood_leather_boards'), 'Bora gets wood from surfaceAt');

  // prefix option prevents ID clashes when combining two cuesFromLandings calls into one mix.
  const clipA = cuesFromLandings([{ t: 1.0, foot: 0, position: [0, 0, 0], way: 0.5 }], { prefix: 'walkA' });
  const clipB = cuesFromLandings([{ t: 2.0, foot: 1, position: [0, 0, 1], way: 0.5 }], { prefix: 'turnB' });
  assert.deepEqual([...clipA, ...clipB].map((c) => c.id), ['walkA.figure.0', 'turnB.figure.0'], 'prefix keeps two calls distinct');
  checks++;

  // Simultaneous landing on the exact same frame keeps both people distinct.
  const sameTime = cuesFromLandings([
    { who: 'Ada', foot: 0, t: 1.0, position: [-1, 0, 0], way: 0.5, lift: 0.05 },
    { who: 'Bora', foot: 1, t: 1.0, position: [1, 0, 0], way: 0.2, lift: 0.03 },
  ]);
  assert.deepEqual(sameTime.map((c) => c.id), ['step.Ada.0', 'step.Bora.0'], 'simultaneous landings keep distinct IDs');
  checks++;

  // Unknown surface throws and lists all known surfaces (both surface and surfaceAt).
  for (const fn of [
    () => cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0.5 }], { surface: 'lava' }),
    () => cuesFromLandings([], { surface: 'lava' }),
    () => cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0.5 }], { surfaceAt: () => 'lava' }),
  ]) {
    assert.throws(fn, (err) => {
      assert.ok(err instanceof RangeError, 'throws RangeError');
      assert.match(err.message, /lava/);
      for (const s of KNOWN_SURFACES) assert.ok(err.message.includes(s), `lists known surface ${s}`);
      return true;
    });
    checks++;
  }

  // Check all 10 surfaces: level class floors, -7 dB not cut off, slice vs single takes.
  for (const surface of KNOWN_SURFACES) {
    const zeroStep = cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0, lift: 0 }], { surface, seed: 0 })[0];
    const cls = levelClass(zeroStep.level);
    check(cls.low - cls.ref <= -7, `${surface} (${zeroStep.level}) allows -7 dB`);
    checkNear(zeroStep.offsetDb, -7, 1e-9, `${surface}: -7 dB is not cut off without negative jitter`);
    checkEq(zeroStep.slice, !(getSound(zeroStep.sound).takes > 1), `${surface}: slice matches takes`);

    const minJitterSeed = -Math.PI / 2;
    const tinyStep = cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0.04, lift: 0 }], { surface, seed: minJitterSeed })[0];
    if (zeroStep.level === 'step_heel') {
      checkNear(tinyStep.offsetDb, -7, 1e-9, 'marble (step_heel) clamps -7.94 dB at its -7 dB floor');
    } else {
      checkNear(tinyStep.offsetDb, -6.44 - 1.5, 1e-9, `${surface} (${zeroStep.level}) keeps -7.94 dB uncut inside -8 dB floor`);
    }
  }

  // Single-take surface (terrazzo, takes: 3) rotates recordings without back-to-back repeats.
  const many = Array.from({ length: 9 }, (_, i) => ({ who: 'Ada', foot: i % 2, t: 0.5 * (i + 1), position: [0, 0, i * 0.5], way: 0.5, lift: 0.05 }));
  const tCues = cuesFromLandings(many, { surface: 'terrazzo', seed: 5 });
  check(tCues.every((c, i) => !c.slice && (i === 0 || c.file !== tCues[i - 1].file)), 'terrazzo rotates recordings without back-to-back repeat');
  checkEq(new Set(tCues.map((c) => c.file)).size, 3, 'terrazzo uses all 3 takes');
  checkEq(filesNeeded(tCues).length, 3, 'filesNeeded reads cuesFromLandings output');
  checkEq(auditMix(tCues.map((c) => ({ ...c, distance: 2 })), { duration: 10 }).ok, true, 'auditMix accepts cuesFromLandings output');

  // Unsorted input is sorted without mutating the caller's list, and alternating surfaces count variant per sound.
  const unsorted = [
    { who: 'Bora', foot: 1, t: 1.5, position: [1, 0, 0], way: 0.5 },
    { who: 'Ada', foot: 0, t: 0.5, position: [-1, 0, 0], way: 0.5 },
    { who: 'Ada', foot: 1, t: 1.0, position: [-1, 0, 0.5], way: 0.5 },
    { who: 'Ada', foot: 0, t: 2.0, position: [-1, 0, 1.0], way: 0.5 },
  ];
  const origOrder = unsorted.map((u) => u.t);
  const altCues = cuesFromLandings(unsorted, { surfaceAt: (pos) => (pos[0] < 0 ? 'terrazzo' : 'stone'), seed: 2 });
  assert.deepEqual(unsorted.map((u) => u.t), origOrder, 'cuesFromLandings does not mutate caller array');
  assert.deepEqual(altCues.map((c) => c.start), [0.5, 1.0, 1.5, 2.0], 'cuesFromLandings sorts cues in time');
  const altTerrazzo = altCues.filter((c) => c.sound === 'steps_modern_terrazzo');
  const altStone = altCues.filter((c) => c.sound === 'steps_stone_leather_cobble');
  assert.deepEqual(altTerrazzo.map((c) => c.variant), [0, 1, 2], 'per-sound variant counter on terrazzo');
  assert.deepEqual(altStone.map((c) => c.variant), [0], 'per-sound variant counter on stone');
  checks += 4;
  check(altTerrazzo.every((c, i) => i === 0 || c.file !== altTerrazzo[i - 1].file), 'alternating surfaceAt keeps per-sound take rotation');
}

function testCuesFromWalkByteIdentical() {
  const K = createAtelier();
  const cases = [];
  for (const [height, surface, seed, effortDb, fps] of [
    [1.55, 'stone', 1, 0, 60],
    [1.72, 'wood', 7, -2, 60],
    [1.89, 'snow', 3, 1.5, 30],
    [1.72, 'terrazzo', 11, 0, 60],
    [1.72, 'marble', 5, -4, 60],
    [1.72, 'tatami', 2, 0, 24],
  ]) {
    const f = createFigure(K, new THREE.Group(), { name: 'Walker', height });
    const plan = planWalk(f, { waypoints: [[0, 0], [0, 4]], startFrame: 0, fps });
    cases.push({ height, surface, seed, effortDb, fps, cues: cuesFromWalk(plan, { fps, surface, seed, effortDb }) });
  }
  const sha = crypto.createHash('sha256').update(JSON.stringify(cases)).digest('hex');
  checkEq(sha, WALK_BASELINE_SHA256, 'cuesFromWalk JSON is byte-identical to baseline');
}

function testInputValidation() {
  const fig = makeFigure('Check');
  assert.throws(() => readLandings(null, () => {}, { end: 10 }), TypeError, 'null figures rejected');
  assert.throws(() => readLandings(fig, 'not-a-fn', { end: 10 }), TypeError, 'non-function evalFrame rejected');
  assert.throws(() => readLandings(fig, () => {}, {}), RangeError, 'missing end rejected');
  assert.throws(() => readLandings(fig, () => {}, { start: 10, end: 10 }), RangeError, 'end <= start rejected');
  assert.throws(() => readLandings(fig, () => {}, { end: 10, fps: 0 }), RangeError, 'non-positive fps rejected');
  assert.throws(() => readLandings(fig, () => {}, { end: 10, least: -0.01 }), RangeError, 'negative least rejected');
  assert.throws(() => cuesFromLandings(null), RangeError, 'null landings rejected');
  assert.throws(() => cuesFromLandings({}), RangeError, 'object without landings list rejected');
  assert.throws(() => cuesFromLandings([], { surfaceAt: 'stone' }), TypeError, 'non-function surfaceAt rejected');
  assert.throws(() => cuesFromLandings([], { full: 0 }), RangeError, 'non-positive full rejected');
  assert.throws(() => cuesFromLandings([], { softest: 2 }), RangeError, 'positive softest rejected');
  assert.throws(() => cuesFromLandings([], { prefix: '' }), RangeError, 'empty prefix rejected');
  assert.throws(() => cuesFromLandings([], { prefix: '   ' }), RangeError, 'blank prefix rejected');
  assert.throws(() => cuesFromLandings([], { prefix: '\t\n' }), RangeError, 'whitespace prefix rejected');
  assert.throws(() => cuesFromLandings([], { prefix: 7 }), RangeError, 'non-string prefix rejected');
  assert.throws(() => cuesFromLandings([{ t: NaN, foot: 0, position: [0, 0, 0], way: 0.5 }]), RangeError, 'NaN t rejected');
  assert.throws(() => cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: -0.1 }]), RangeError, 'negative way rejected');
  assert.throws(() => cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0.5, speed: -0.1 }]), RangeError, 'negative speed rejected');
  assert.throws(() => cuesFromLandings([{ t: 1, foot: 0, position: [0, 0, 0], way: 0.5, speed: NaN }]), RangeError, 'NaN speed rejected');
  checks += 19;
}

export function runLandingsTests() {
  checks = 0;
  let passed = 0;
  let failed = 0;
  const suites = [
    ['level walk (3 statures, 3 frame rates, single pose per frame)', testLevelWalk],
    ['stairs with planTerrainWalk (7 landings + 3 conditions)', testStairs],
    ['sweeping demo (2 landings, 0.20 m, 4.2 dB softer, cloth rest spy & parity)', testSweepingDemo],
    ['calm turns and small steps (24/90/180 deg, child turns, turning demo)', testSlowTurnAndChildTurns],
    ['drawn shoe contact, stale rocker movers, bar stool, ball play partial', testDrawnShoeAndRealMovers],
    ['standing figures and withChecked/proveAudit', testStandingAndChecked],
    ['planted faults (thresholds, stamps, jumps, rocker, loop join, strength)', testPlantedFaults],
    ['two people, input forms, prefix, surfaceAt, and all 10 surfaces', testTwoPeopleFormsAndSurfaces],
    ['cuesFromWalk byte-identical JSON digest', testCuesFromWalkByteIdentical],
    ['input validation', testInputValidation],
  ];
  for (const [name, fn] of suites) {
    try {
      fn();
      passed++;
      console.log(`pass  landings: ${name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL  landings: ${name}\n${err.stack}`);
    }
  }
  console.log(`\nLANDINGS TEST SUITE ${failed ? 'FAILED' : 'PASSED'} (${passed}/${passed + failed} suites, ${checks} checks)`);
  if (failed) process.exit(1);
  return { ok: true, passed, failed, checks };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) runLandingsTests();
