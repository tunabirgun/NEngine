/**
 * Activity scene builders for the exact-mode body-gate regression suite.
 *
 * Covers every human `pose*` and `plan*` activity exported from `src/characters/`
 * across three standard dressed test figures (1.56 m shirt, 1.72 m jacket,
 * 1.88 m broad overcoat) under both default figure options and demo figure
 * options (`upperBody: 'articulated'`, `hands: 'articulated'`, `armPosture: 'relaxed'`),
 * plus all ten shipped activity showcase demos.
 */

import { createAtelier, THREE } from '../../src/core/index.js';
import * as C from '../../src/characters/index.js';
import * as L from '../../src/library/index.js';
import * as S from '../../src/library/seating.js';
import { tagAnchors, anchorsOf } from '../../src/library/anchors.js';

import { createScene as createTalkingDemo } from '../../showcase/talking_scene.js';
import { createScene as createDailyLifeDemo } from '../../showcase/daily_life_scene.js';
import { createScene as createTurningDemo } from '../../showcase/turning_scene.js';
import { createScene as createEntrancesDemo } from '../../showcase/entrances_scene.js';
import { createScene as createSweepingDemo } from '../../showcase/sweeping_scene.js';
import { createScene as createHandoverDemo } from '../../showcase/handover_scene.js';
import { createScene as createHaircutDemo } from '../../showcase/haircut_scene.js';
import { createScene as createBackgammonDemo } from '../../showcase/backgammon_scene.js';
import { createScene as createBallPlayDemo } from '../../showcase/ball_play_scene.js';
import { createScene as createSittingDemo } from '../../showcase/sitting_scene.js';

const PI = Math.PI;
export const FPS = 60;

export const STANDARD_FIGURES = Object.freeze([
  Object.freeze({ key: 'small', height: 1.56, build: 1.0, coat: 'shirt' }),
  Object.freeze({ key: 'mid', height: 1.72, build: 1.0, coat: 'jacket' }),
  Object.freeze({ key: 'big', height: 1.88, build: 1.2, coat: 'overcoat' }),
]);

export const STANDARD_PAIRS = Object.freeze([
  Object.freeze({ key: 'small+mid', a: STANDARD_FIGURES[0], b: STANDARD_FIGURES[1] }),
  Object.freeze({ key: 'mid+big', a: STANDARD_FIGURES[1], b: STANDARD_FIGURES[2] }),
]);

export const FIGURE_PROFILES = Object.freeze({
  default: Object.freeze({}),
  demo: Object.freeze({
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
  }),
});

/**
 * Non-activity `pose*` / `plan*` helpers exported from `src/characters/index.js`.
 * Every entry explains why it is not a standalone human body-gate activity.
 */
export const NON_ACTIVITY_EXPORTS = Object.freeze({
  planFerryPassage: 'Boarding across moving supports, verified by tests/test_ferry_passage.mjs.',
  planFerrySeat: 'Moving bench support and deck contact, verified by tests/test_ferry_seating.mjs.',
  planFerryLines: 'Two-handed line recovery with a moving fairlead, verified by tests/test_ferry_lines.mjs.',
  planFerryCast: 'Moving loop and post contact across the throw, verified by tests/test_ferry_cast.mjs.',
  planFerryHitch: 'Layered turns and moving finger contacts, verified by tests/test_ferry_hitch.mjs.',
  planFerryDispatch: 'Handheld radio and boarding direction, verified by tests/test_ferry_dispatch.mjs.',
  planHandoffFrames: 'Frame-index timing helper in motion_timing.js; returns frame numbers, no pose.',
  planContactHandoff: 'Low-level contact-window timing helper in motions.js; exercised with poseCarry/posePlaceProp.',
  planSupportTransfer: 'Moves only the supported prop. Covered by tests/test_support_transfers.mjs.',
  planTrolleyPush: 'Vehicle controller covered with the figure, handles and moving wheels in tests/test_trolley_push.mjs.',
  planHandTransition: 'Hand-joint-only interpolation helper in hand_motion.js; produces no full-body pose.',
  poseKey: 'Keyframe record constructor in prop_choreography.js; internal builder used by smoking, tea, and stick plans.',
  planInteraction: 'Generic multi-phase interaction planner engine in interaction.js; exercised by all door, window, and press plans.',
  planStrokes: 'Broom stroke schedule generator in sweeping.js; exercised by planSweep.',
  planCutStrokes: 'Scissor stroke schedule generator in haircut.js; exercised by planHaircut.',
  planPass: 'Single ball-flight trajectory helper in ball_play.js; exercised by planBallPlay.',
  posePetIdle: 'Quadruped pet pose in pets.js; no human figure.',
  planPetWalk: 'Quadruped pet gait planner in pets.js; no human figure.',
  posePetSit: 'Quadruped pet pose in pets.js; no human figure.',
  posePetCurlSleep: 'Quadruped pet pose in pets.js; no human figure.',
  posePetStretch: 'Quadruped pet pose in pets.js; no human figure.',
  posePetEat: 'Quadruped pet pose in pets.js; no human figure.',
  posePetReaction: 'Quadruped pet pose in pets.js; no human figure.',
  planBodyClearanceKey: 'Mid-key body-clearance trajectory helper in transitions.js; exercised by planTransition/poseTransition.',
  planUncrossLegs: 'Automatic uncross-legs sub-planner in transitions.js; exercised by planTransition/poseTransition and uncross().',
  planVehicleBoard: 'Vehicle-boarding choreography planner in vehicle_use.js; verified across all 10 vehicles in tests/test_vehicle_use.mjs.',
  planVehicleExit: 'Vehicle-exit choreography planner in vehicle_use.js; verified across all 10 vehicles in tests/test_vehicle_use.mjs.',
  planVehicleOperate: 'Vehicle-operation choreography planner in vehicle_use.js; verified across all 10 vehicles in tests/test_vehicle_use.mjs.',
  planVehicleScenario: 'Full vehicle board/drive/exit scenario planner in vehicle_use.js; verified across all 10 vehicles in tests/test_vehicle_use.mjs.',
});

export function sampleFrames(endFrame, count = 14) {
  const last = Math.max(0, Math.round(endFrame));
  if (last === 0) return [0];
  const step = Math.max(1, Math.floor(last / Math.max(1, count)));
  const frames = [];
  for (let f = 0; f <= last; f += step) frames.push(f);
  if (frames[frames.length - 1] !== last) frames.push(last);
  return frames;
}

export function stepFrames(totalFrames, step) {
  const last = Math.max(0, Math.round(totalFrames) - 1);
  const frames = [];
  for (let f = 0; f <= last; f += step) frames.push(f);
  if (frames[frames.length - 1] !== last) frames.push(last);
  return frames;
}

function makeWorld() {
  const K = createAtelier('night_study');
  const root = new THREE.Group();
  return { K, root };
}

function makeActor(K, root, spec, profileOpts = {}, opts = {}) {
  return C.createFigure(K, root, {
    name: opts.name ?? 'Actor',
    height: spec.height,
    build: spec.build,
    coat: spec.coat,
    ...profileOpts,
    ...opts,
  });
}

function makeDeskSetup(spec, profileOpts = {}, actorOpts = {}) {
  const { K, root } = makeWorld();
  const desk = L.createExecutiveDesk(K, root, { name: 'Desk', yaw: PI });
  const chair = L.createStudyChair(K, root, { name: 'Chair', z: -0.62 });
  L.pairChairToDesk(chair, desk);
  const fig = makeActor(K, root, spec, profileOpts, actorOpts);
  root.updateMatrixWorld(true);
  const seat = C.seatSpecOf(fig, chair);
  const base = C.poseSitStand(fig, { seat, u: 0 });
  return { K, root, desk, chair, fig, seat, base, deskTopY: desk.userData.info.topY };
}

function makeSmokingSetup(spec, profileOpts, need = []) {
  const s = makeDeskSetup(spec, profileOpts);
  const { K, root, desk } = s;
  const want = new Set(need);
  const cigar = want.has('cigar') ? L.createCigar(K, root, { name: 'Cigar', variant: 'cigar_robusto' }) : null;
  const pipe = want.has('pipe') ? L.createPipe(K, root, { name: 'Pipe', variant: 'pipe_billiard' }) : null;
  const tray = want.has('tray') ? L.createSmokersAshtray(K, root, { name: 'Ashtray', variant: 'ashtray_glass' }) : null;
  if (tray) L.placePropSafely(tray, desk, { u: 0.42, v: 0.78 });
  const box = want.has('box') ? L.createMatchbox(K, root, { name: 'Matchbox' }) : null;
  if (box) L.placePropSafely(box, desk, { u: 0.62, v: 0.80 });
  const match = want.has('match') ? L.createMatch(K, root, { name: 'Match' }) : null;
  const lighter = want.has('lighter') ? L.createFlintLighter(K, root, { name: 'Lighter', variant: 'lighter_pocket' }) : null;
  if (lighter) L.placePropSafely(lighter, desk, { u: 0.54, v: 0.80 });
  const cutter = want.has('cutter') ? L.createCigarCutter(K, root, { name: 'Cutter' }) : null;
  if (cutter) L.placePropSafely(cutter, desk, { u: 0.48, v: 0.78 });
  const tamper = want.has('tamper') ? L.createPipeTamper(K, root, { name: 'Tamper' }) : null;
  if (tamper) L.placePropSafely(tamper, desk, { u: 0.34, v: 0.80 });
  const pouch = want.has('pouch') ? L.createTobaccoPouch(K, root, { name: 'Pouch' }) : null;
  if (pouch) L.placePropSafely(pouch, desk, { u: 0.25, v: 0.78 });
  root.updateMatrixWorld(true);
  return { ...s, cigar, pipe, tray, box, match, lighter, cutter, tamper, pouch };
}

function makeTeaSetup(spec, profileOpts) {
  const s = makeDeskSetup(spec, profileOpts);
  const { K, root, desk, fig, base } = s;
  const set = C.createTeaSet(K, root, { name: 'TeaSet', at: [-0.12, desk.userData.info.topY, 0], yaw: PI, hand: 0 });
  const ready = C.teaReadyPose(fig, base, { set, depth: 0.4 });
  const drinker = C.createTeaDrinker(fig, ready, { set, hand: 0, saucer: 'table', depth: 0.4 });
  root.updateMatrixWorld(true);
  return { ...s, set, ready, drinker };
}

function makePropPlanRun(root, fig, plan, poseFn, opts = {}, count = 10) {
  const end = Math.max(12, Math.round(plan.duration * FPS));
  poseFn(fig, opts.base, { ...opts.poseOpts, t: 0 });
  return {
    root,
    plan,
    figures: [fig],
    frames: sampleFrames(end, count),
    evalFrame: (f) => { plan.apply(f / FPS); },
  };
}

function makeInteractionRun(spec, profileOpts, makeObj, makePlan, count = 10) {
  const { K, root } = makeWorld();
  const fig = makeActor(K, root, spec, profileOpts);
  const obj = makeObj(K, root);
  root.updateMatrixWorld(true);
  const plan = makePlan(fig, obj);
  const end = Math.max(12, plan.frames(FPS));
  return {
    root,
    figures: [fig],
    frames: sampleFrames(end, count),
    evalFrame: (f) => { C.applyInteraction(fig, plan, f, FPS); },
  };
}

function makeHandoverBook(K, parent) {
  const book = L.createBookStack(K, parent, { name: 'HandoverBook', count: 1 });
  const fore = anchorsOf(book).grips[0];
  tagAnchors(book, {
    grips: [
      {
        node: fore.node,
        at: fore.origin,
        y: fore.y,
        z: fore.z,
        radius: fore.radius,
        length: fore.length,
        hands: 1,
        role: 'support',
        handPose: 'book_hold',
        name: 'foreEdge',
      },
      {
        node: book,
        at: [-fore.origin[0], fore.origin[1], fore.origin[2]],
        y: [0, 0, -1],
        z: [-1, 0, 0],
        radius: fore.radius,
        length: fore.length,
        hands: 1,
        role: 'support',
        handPose: 'book_hold',
        name: 'spineEdge',
      },
    ],
  });
  return book;
}

// ── Shipped Activity Demos (10) ──────────────────────────────────────────────

export const SHIPPED_DEMOS = Object.freeze([
  {
    id: 'demo_talking',
    group: 'talk',
    part: 1,
    build: () => {
      const sc = createTalkingDemo({ width: 540, height: 720 });
      sc.director.evaluate(0);
      return {
        root: sc.root,
        figures: sc.figures,
        frames: stepFrames(sc.totalFrames, 6),
        evalFrame: (f) => sc.director.evaluate(f),
      };
    },
  },
  {
    id: 'demo_daily_life',
    group: 'talk',
    part: 1,
    build: () => {
      const sc = createDailyLifeDemo({ width: 540, height: 720 });
      sc.director.evaluate(0);
      return {
        root: sc.root,
        figures: sc.figures,
        frames: stepFrames(sc.totalFrames, 15),
        evalFrame: (f) => sc.director.evaluate(f),
      };
    },
  },
  {
    id: 'demo_turning',
    group: 'talk',
    part: 1,
    build: () => {
      const sc = createTurningDemo({ width: 540, height: 720 });
      sc.director.evaluate(0);
      return {
        root: sc.root,
        figures: sc.figures,
        frames: stepFrames(sc.totalFrames, 12),
        evalFrame: (f) => sc.director.evaluate(f),
      };
    },
  },
  {
    id: 'demo_entrances',
    group: 'pair',
    part: 1,
    build: () => {
      const sc = createEntrancesDemo({ width: 540, height: 720 });
      sc.director.evaluate(0);
      const figs = [
        ...new Set([
          ...(Array.isArray(sc.people) ? sc.people : Object.values(sc.people)),
          sc.watcher,
          ...(sc.walks || []).map((w) => w.person),
        ]),
      ].map((p) => p?.figure ?? p).filter((p) => p?.applyPose);
      return {
        root: sc.root,
        figures: figs,
        frames: stepFrames(sc.totalFrames, 15),
        evalFrame: (f) => sc.director.evaluate(f),
      };
    },
  },
  {
    id: 'demo_sweeping',
    group: 'walk',
    part: 1,
    build: () => {
      const sc = createSweepingDemo({ width: 540, height: 720 });
      sc.director.evaluate(0);
      return {
        root: sc.root,
        figures: [sc.figure],
        frames: stepFrames(sc.totalFrames, 12),
        evalFrame: (f) => sc.director.evaluate(f),
      };
    },
  },
  {
    id: 'demo_handover',
    group: 'pair',
    part: 2,
    build: () => {
      const sc = createHandoverDemo({ width: 540, height: 720 });
      sc.director.evaluate(0);
      return {
        root: sc.root,
        figures: sc.figures,
        frames: stepFrames(sc.totalFrames, 8),
        evalFrame: (f) => sc.director.evaluate(f),
      };
    },
  },
  {
    id: 'demo_haircut',
    group: 'pair',
    part: 2,
    build: () => {
      const sc = createHaircutDemo({ width: 540, height: 720 });
      sc.director.evaluate(0);
      return {
        root: sc.root,
        figures: [sc.barber, sc.client],
        frames: stepFrames(sc.totalFrames, 12),
        evalFrame: (f) => sc.director.evaluate(f),
      };
    },
  },
  {
    id: 'demo_backgammon',
    group: 'pair',
    part: 2,
    build: () => {
      const sc = createBackgammonDemo({ width: 540, height: 720 });
      sc.director.evaluate(0);
      return {
        root: sc.root,
        figures: sc.players.map((p) => p.figure),
        frames: stepFrames(sc.totalFrames, 24),
        evalFrame: (f) => sc.director.evaluate(f),
      };
    },
  },
  {
    id: 'demo_ball_play',
    group: 'pair',
    part: 2,
    build: () => {
      const sc = createBallPlayDemo({ width: 540, height: 720 });
      sc.director.evaluate(0);
      return {
        root: sc.root,
        figures: sc.players.map((p) => p.figure),
        frames: stepFrames(sc.totalFrames, 16),
        evalFrame: (f) => sc.director.evaluate(f),
      };
    },
  },
  {
    id: 'demo_sitting',
    group: 'seat',
    part: 2,
    build: () => {
      const sc = createSittingDemo({ width: 540, height: 720 });
      sc.director.evaluate(0);
      return {
        root: sc.root,
        figures: sc.figures,
        frames: stepFrames(480, 16),
        evalFrame: (f) => sc.director.evaluate(f),
      };
    },
  },
]);

// ── Activity Table (covers ALL 163 human pose* / plan* exports) ──────────────

export const ACTIVITIES = Object.freeze([
  // ── Walk & Locomotion ──────────────────────────────────────────────────────
  {
    id: 'standing_idle',
    group: 'walk',
    parts: { demo: 4, default: 5 },
    mode: 'solo',
    exports: ['poseStandingIdle'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(360, 12),
        evalFrame: (f) => fig.applyPose(C.poseStandingIdle(fig, base, f / FPS, { seed: 3 })),
      };
    },
  },
  {
    id: 'seated_idle',
    group: 'seat',
    parts: { demo: 4, default: 5 },
    mode: 'solo',
    exports: ['poseSeatedIdle'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const chair = S.createSeating(K, root, 'chair.bentwood_cafe', { name: 'Chair' });
      const fig = makeActor(K, root, spec, profile);
      const base = C.poseSettleBack(fig, { piece: chair, u: 1 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(360, 12),
        evalFrame: (f) => fig.applyPose(C.poseSeatedIdle(fig, base, f / FPS, { seed: 5 })),
      };
    },
  },
  {
    id: 'pose_idle',
    group: 'walk',
    parts: { demo: 4, default: 5 },
    mode: 'solo',
    exports: ['poseIdle'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(240, 10),
        evalFrame: (f) => fig.applyPose(C.poseIdle(fig, base, 'standing_calm', f / FPS, { seed: 2 })),
      };
    },
  },
  {
    id: 'walk_straight',
    group: 'walk',
    parts: { demo: 3, default: 5 },
    mode: 'solo',
    exports: ['planWalk'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const plan = C.planWalk(fig, { waypoints: [[0, 0], [0, 4]], startFrame: 0 });
      return {
        root,
        figures: [fig],
        frames: stepFrames(plan.endFrame + 1, 3),
        evalFrame: (f) => fig.applyPose(plan.pose(f)),
      };
    },
  },
  {
    id: 'walk_corner90',
    group: 'walk',
    parts: { demo: 3, default: 5 },
    mode: 'solo',
    exports: [],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const plan = C.planWalk(fig, { waypoints: [[0, 0], [0, 1.6], [1.6, 1.6]], startFrame: 0 });
      return {
        root,
        figures: [fig],
        frames: stepFrames(plan.endFrame + 1, 3),
        evalFrame: (f) => fig.applyPose(plan.pose(f)),
      };
    },
  },
  {
    id: 'walk_zigzag',
    group: 'walk',
    parts: { demo: 3, default: 5 },
    mode: 'solo',
    exports: [],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const plan = C.planWalk(fig, { waypoints: [[0, 0], [0, 1.5], [1.0, 1.0], [2.2, 2.2]], startFrame: 0 });
      return {
        root,
        figures: [fig],
        frames: stepFrames(plan.endFrame + 1, 3),
        evalFrame: (f) => fig.applyPose(plan.pose(f)),
      };
    },
  },
  {
    id: 'turn_walk_turn',
    group: 'walk',
    parts: { demo: 4, default: 5 },
    mode: 'solo',
    exports: ['planTurnWalkTurn', 'poseTurnWalkTurn'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const cfg = { startPos: [0, 0, 0], startYaw: 0, walkYaw: PI / 2, endYaw: PI, walkDist: 2.0, tStart: 0.2 };
      const plan = C.planTurnWalkTurn(fig, cfg, { fps: FPS });
      const end = Math.ceil((plan.timings.t3 + 0.2) * FPS);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 12),
        evalFrame: (f) => fig.applyPose(f === 0 ? C.poseTurnWalkTurn(fig, cfg, 0) : plan.poseAtTime(f / FPS)),
      };
    },
  },
  {
    id: 'stair_climb',
    group: 'walk',
    parts: { demo: 4, default: 5 },
    mode: 'solo',
    exports: ['planStairClimb'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const plan = C.planStairClimb(fig, { base: [0, 0, 0], yaw: 0, rise: 0.17, run: 0.29, steps: 5, startFrame: 0, ascending: true, fps: FPS });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(plan.endFrame, 12),
        evalFrame: (f) => fig.applyPose(plan.pose(f)),
      };
    },
  },
  {
    id: 'step_turn',
    group: 'walk',
    parts: { demo: 4, default: 5 },
    mode: 'solo',
    exports: ['poseStepTurn'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(150, 12),
        evalFrame: (f) => fig.applyPose(C.poseStepTurn(fig, { root: base.root, endYaw: PI, steps: 5, u: f / 150 })),
      };
    },
  },
  {
    id: 'pace_loop',
    group: 'walk',
    parts: { demo: 4, default: 5 },
    mode: 'solo',
    exports: ['planPaceLoop'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const plan = C.planPaceLoop(fig, { from: [0, 0], to: [0, 2.4], startFrame: 0, endFrame: 480, fps: FPS });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(480, 14),
        evalFrame: (f) => fig.applyPose(plan.pose(f)),
      };
    },
  },
  {
    id: 'terrain_walk',
    group: 'walk',
    parts: { demo: 4, default: 5 },
    mode: 'solo',
    exports: ['planTerrainWalk'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const ground = C.flightGround({ rise: 0.17, run: 0.29, steps: 4, yaw: 0 });
      const plan = C.planTerrainWalk(fig, { ground, waypoints: [[0, -1.0], [0, 2.2]] });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(plan.endFrame, 12),
        evalFrame: (f) => fig.applyPose(plan.pose(f)),
      };
    },
  },
  {
    id: 'foot_steps',
    group: 'walk',
    parts: { demo: 4, default: 5 },
    mode: 'solo',
    exports: ['planFootSteps'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const plan = C.planFootSteps(fig, base, [
        { foot: 1, at: 0.3, take: 0.6, x: base.feet[1].pos[0] + 0.15, z: 0 },
        { foot: 0, at: 1.2, take: 0.6, x: base.feet[0].pos[0] + 0.15, z: 0 },
      ]);
      const end = Math.ceil(plan.duration * FPS);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 10),
        evalFrame: (f) => fig.applyPose(plan.pose(f / FPS)),
      };
    },
  },
  {
    id: 'turn_in_place',
    group: 'walk',
    parts: { demo: 4, default: 5 },
    mode: 'solo',
    exports: ['planTurnInPlace'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const plan = C.planTurnInPlace(fig, base, PI);
      const end = Math.ceil((plan.duration ?? 3) * FPS);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 12),
        evalFrame: (f) => fig.applyPose(plan.pose(f / FPS)),
      };
    },
  },

  // ── Core Body Motions & Transitions ────────────────────────────────────────
  {
    id: 'sit_stand',
    group: 'seat',
    parts: { demo: 6, default: 8 },
    mode: 'solo',
    exports: ['poseSitStand'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const chair = L.createStudyChair(K, root, { name: 'Seat' });
      const fig = makeActor(K, root, spec, profile);
      root.updateMatrixWorld(true);
      const seat = C.seatSpecOf(fig, chair);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(115, 18),
        evalFrame: (f) => fig.applyPose(C.poseSitStand(fig, { seat, u: f / 115 })),
      };
    },
  },
  {
    id: 'stand_to_sit',
    group: 'seat',
    parts: { demo: 6, default: 8 },
    mode: 'solo',
    exports: ['poseStandToSit'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const chair = L.createStudyChair(K, root, { name: 'Seat' });
      const fig = makeActor(K, root, spec, profile);
      root.updateMatrixWorld(true);
      const seat = C.seatSpecOf(fig, chair);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(118, 18),
        evalFrame: (f) => fig.applyPose(C.poseStandToSit(fig, { seat, u: f / 118 })),
      };
    },
  },
  {
    id: 'chair_transfer',
    group: 'seat',
    parts: { demo: 6, default: 8 },
    mode: 'solo',
    exports: ['poseChairTransfer'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const chair = L.createStudyChair(K, root, { name: 'Seat' });
      const fig = makeActor(K, root, spec, profile);
      root.updateMatrixWorld(true);
      const seat = C.seatSpecOf(fig, chair);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 12),
        evalFrame: (f) => fig.applyPose(C.poseChairTransfer(fig, { seat, u: f / 120 })),
      };
    },
  },
  {
    id: 'desk_write',
    group: 'desk',
    parts: { demo: 6, default: 8 },
    mode: 'solo',
    exports: ['poseDeskWrite'],
    build: (spec, profile) => {
      const { K, root, desk, fig, seat, deskTopY } = makeDeskSetup(spec, profile);
      const folio = L.placePropSafely(L.PROP_CATALOG.createManuscriptFolio(K, null, { name: 'Folio' }), desk, { u: 0.5, v: 0.68 });
      const pen = L.createQuillPen ? L.createQuillPen(K, root, { name: 'Pen' }) : L.createWritingInstrument(K, root, { name: 'Pen', variant: 'quill' });
      root.updateMatrixWorld(true);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.poseDeskWrite(fig, { seat, folio, pen, deskTopY, inkU: 0.2 + (f / 120) * 1.2, hand: 0, t: f / FPS })),
      };
    },
  },
  {
    id: 'type_hover',
    group: 'desk',
    parts: { demo: 6, default: 8 },
    mode: 'solo',
    exports: ['poseTypeHover'],
    build: (spec, profile) => {
      const { K, root, desk, fig, seat, deskTopY } = makeDeskSetup(spec, profile);
      const typewriter = L.placePropSafely(L.PROP_CATALOG.createTypewriter(K, null, { name: 'Typewriter' }), desk, { u: 0.5, v: 0.62 });
      root.updateMatrixWorld(true);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.poseTypeHover(fig, { seat, typewriter, deskTopY, t: f / FPS })),
      };
    },
  },
  {
    id: 'reach_and_grasp',
    group: 'desk',
    parts: { demo: 6, default: 8 },
    mode: 'solo',
    exports: ['poseReachAndGrasp'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const s = fig.dims.scale;
      const target = [-0.14 * s, base.hips.dy + 0.12 * s, 0.38 * s];
      return {
        root,
        figures: [fig],
        frames: sampleFrames(90, 10),
        evalFrame: (f) => fig.applyPose(C.poseReachAndGrasp(fig, base, { hand: 0, target, u: f / 90 })),
      };
    },
  },
  {
    id: 'grip_interaction',
    group: 'desk',
    parts: { demo: 6 },
    profiles: ['demo'],
    mode: 'solo',
    exports: ['planGripInteraction'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const s = fig.dims.scale;
      const rail = K.anchor(root, 'Handrail', -0.21 * s, 1.1 * s, 0.33 * s);
      K.cyl(rail, K.m.brass, 0, 0, 0, 0.018, 0.6, 32);
      const anchor = tagAnchors(rail, { grips: {
        y: [0, 1, 0], z: [-1, 0, 0], radius: 0.018, length: 0.19, hands: 1,
        role: 'steady', handPose: 'handle_grip', gripShape: 'cylinder',
      } }).grips[0];
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const plan = C.planGripInteraction(fig, t => C.poseIdle(fig, base, 'standing_waiting', t), { anchor });
      const { contactAt, releaseAt, withdrawAt, duration } = plan;
      const frames = sampleFrames(Math.ceil(duration * FPS));
      for (const t of [contactAt, releaseAt, withdrawAt]) frames.push(Math.round(t * FPS));
      return {
        root, figures: [fig], frames: [...new Set(frames)].sort((a, b) => a - b),
        evalFrame: f => plan.apply(f / FPS),
      };
    },
  },
  {
    id: 'carry',
    group: 'desk',
    parts: { demo: 6, default: 8 },
    mode: 'solo',
    exports: ['poseCarry'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const lantern = L.PROP_CATALOG.createEmberLantern(K, root, { name: 'Lantern', held: true });
      const grip = K.anchor(lantern, 'Lantern.grip', 0.028, 0.352, 0);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(60, 8),
        evalFrame: (f) => fig.applyPose(C.poseCarry(fig, base, { hand: 0, prop: lantern, grip, t: f / FPS })),
      };
    },
  },
  {
    id: 'place_prop',
    group: 'desk',
    parts: { demo: 6, default: 8 },
    mode: 'solo',
    exports: ['posePlaceProp'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const s = fig.dims.scale;
      const lantern = L.PROP_CATALOG.createEmberLantern(K, root, { name: 'Lantern', held: true });
      const grip = K.anchor(lantern, 'Lantern.grip', 0.028, 0.352, 0);
      const carry = C.carryPoint(fig, base, 0);
      const startPos = [carry[0], carry[1] - 0.32, carry[2]];
      const landPos = [-0.20 * s, 0.75, 0.42 * s];
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.posePlaceProp(fig, base, { hand: 0, prop: lantern, grip, startPos, landPos, t: f / FPS, tStart: 0, tLand: 1.4 })),
      };
    },
  },
  {
    id: 'cup_sip',
    group: 'drink',
    parts: { demo: 6, default: 8 },
    mode: 'solo',
    exports: ['poseCupSip'],
    build: (spec, profile) => {
      const { K, root, desk, fig, base, deskTopY } = makeDeskSetup(spec, profile);
      const saucer = L.placePropSafely(L.PROP_CATALOG.createCoffeeCupAndSaucer(K, null, { name: 'Saucer' }), desk, { u: 0.64, v: 0.65 });
      const cup = saucer.userData.anchors.cup;
      root.updateMatrixWorld(true);
      const home = { pos: C.stagePointOf(root, cup).clone(), quat: fig.stageQuat(cup).clone() };
      const floor = deskTopY + 0.034 * fig.dims.scale;
      return {
        root,
        figures: [fig],
        frames: sampleFrames(180, 12),
        evalFrame: (f) => fig.applyPose(C.poseCupSip(fig, base, { hand: 1, cup, home, u: f / 180, floor })),
      };
    },
  },
  {
    id: 'book_turn',
    group: 'desk',
    parts: { demo: 6, default: 8 },
    mode: 'solo',
    exports: ['poseBookTurn'],
    build: (spec, profile) => {
      const { K, root, desk, fig, base, deskTopY } = makeDeskSetup(spec, profile);
      const folio = L.placePropSafely(L.PROP_CATALOG.createManuscriptFolio(K, null, { name: 'Folio' }), desk, { u: 0.5, v: 0.68 });
      root.updateMatrixWorld(true);
      const floor = deskTopY + 0.034 * fig.dims.scale;
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.poseBookTurn(fig, base, { hand: 1, book: folio, u: f / 120, driveBook: true, floor })),
      };
    },
  },
  {
    id: 'lever_pull',
    group: 'desk',
    parts: { demo: 7, default: 8 },
    mode: 'solo',
    exports: ['poseLeverPull'],
    build: (spec, profile) => {
      const { K, root, desk, fig, base, deskTopY } = makeDeskSetup(spec, profile);
      const auto = L.placePropSafely(L.createHandCrankAutomaton(K, null, { name: 'Automaton' }), desk, { u: 0.35, v: 0.64 });
      root.updateMatrixWorld(true);
      const floor = deskTopY + 0.034 * fig.dims.scale;
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.poseLeverPull(fig, base, {
          hand: 0,
          grip: auto.userData.anchors.grip,
          drive: auto.userData.api.setCrank,
          u: f / 120,
          engage: 1,
          floor,
        })),
      };
    },
  },
  {
    id: 'door_action',
    group: 'door',
    parts: { demo: 7, default: 8 },
    mode: 'solo',
    exports: ['poseDoorAction'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const door = L.createHingedDoor(K, root, { name: 'Door', x: 0.4, z: 0.5, yaw: 0 });
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0.72, y: 0, z: 1.02, yaw: 3.45 });
      root.updateMatrixWorld(true);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.poseDoorAction(fig, base, { hand: 1, door, u: f / 120, mode: 'open', open: 0.5 })),
      };
    },
  },
  {
    id: 'silent_dialogue',
    group: 'talk',
    parts: { demo: 7, default: 8 },
    mode: 'pair',
    exports: ['poseSilentDialogue'],
    build: (pair, profile) => {
      const { K, root } = makeWorld();
      const a = makeActor(K, root, pair.a, profile, { name: 'Ada' });
      const b = makeActor(K, root, pair.b, profile, { name: 'Ben' });
      const ba = a.restPose({ x: -0.65, y: 0, z: 0, yaw: PI * 0.4 });
      const bb = b.restPose({ x: 0.65, y: 0, z: 0, yaw: -PI * 0.4 });
      return {
        root,
        figures: [a, b],
        frames: sampleFrames(240, 12),
        evalFrame: (f) => {
          const [pa, pb] = C.poseSilentDialogue([a, b], [ba, bb], { t: f / FPS, seed: 'dlg' });
          a.applyPose(pa);
          b.applyPose(pb);
        },
      };
    },
  },
  {
    id: 'turn_head_gaze',
    group: 'gesture',
    parts: { demo: 7, default: 8 },
    mode: 'solo',
    exports: ['poseTurnHeadGaze'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(60, 8),
        evalFrame: (f) => fig.applyPose(C.poseTurnHeadGaze(fig, base, { target: [1.2, 1.5, 1.0], weight: f / 60 })),
      };
    },
  },
  {
    id: 'inspect_object',
    group: 'gesture',
    parts: { demo: 7, default: 8 },
    mode: 'solo',
    exports: ['poseInspectObject'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const s = fig.dims.scale;
      return {
        root,
        figures: [fig],
        frames: sampleFrames(180, 14),
        evalFrame: (f) => fig.applyPose(C.poseInspectObject(fig, base, { target: [0, 1.25 * s, 0.35 * s], t: f / FPS, duration: 3.0 })),
      };
    },
  },
  {
    id: 'ponder_chin',
    group: 'gesture',
    parts: { demo: 7, default: 8 },
    mode: 'solo',
    exports: ['posePonderChin'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(240, 20),
        evalFrame: (f) => fig.applyPose(C.posePonderChin(fig, base, { t: f / FPS, weight: 1 })),
      };
    },
  },
  {
    id: 'gesture_explain',
    group: 'gesture',
    parts: { demo: 7, default: 8 },
    mode: 'solo',
    exports: ['poseGestureExplain'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(240, 16),
        evalFrame: (f) => fig.applyPose(C.poseGestureExplain(fig, base, { t: f / FPS, duration: 3.2 })),
      };
    },
  },
  {
    id: 'lean_rail',
    group: 'gesture',
    parts: { demo: 7, default: 8 },
    mode: 'solo',
    exports: ['poseLeanRail'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const railY = 0.96;
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.poseLeanRail(fig, base, { railPos: [0, railY, 0.34], railY, weight: 1, t: f / FPS })),
      };
    },
  },
  {
    id: 'open_close_book',
    group: 'desk',
    parts: { demo: 7, default: 8 },
    mode: 'solo',
    exports: ['poseOpenCloseBook'],
    build: (spec, profile) => {
      const { K, root, desk, fig, base, deskTopY } = makeDeskSetup(spec, profile);
      const volume = L.placePropSafely(L.createCodex(K, null, { variant: 'royal_hardback', name: 'Volume', open: PI, reading: 60 }), desk, { u: 0.5, v: 0.72 });
      root.updateMatrixWorld(true);
      const floor = deskTopY + 0.03 * fig.dims.scale;
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.poseOpenCloseBook(fig, base, { book: volume, hand: 0, u: f / 120, mode: 'close', floor })),
      };
    },
  },
  {
    id: 'transition_plan',
    group: 'transition',
    parts: { demo: 7, default: 8 },
    mode: 'solo',
    exports: ['planTransition'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const plan = C.planTransition(fig, [
        { type: 'idle_stand', start: 0, end: 60, pose: (f) => C.poseStandingIdle(fig, base, Math.max(0, f) / FPS) },
        { type: 'gesture', start: 60, end: 150, pose: (f) => C.poseGestureExplain(fig, base, { t: Math.max(0, f - 60) / FPS, duration: 1.5 }) },
      ], { fps: FPS });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(150, 12),
        evalFrame: (f) => fig.applyPose(plan.pose(f)),
      };
    },
  },
  {
    id: 'transition_pose',
    group: 'transition',
    parts: { demo: 7, default: 8 },
    mode: 'solo',
    exports: ['poseTransition'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const poseA = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const poseB = C.poseGestureExplain(fig, poseA, { t: 1.6, duration: 3.2 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(60, 10),
        evalFrame: (f) => fig.applyPose(C.poseTransition(fig, poseA, poseB, f / 60)),
      };
    },
  },

  // ── Seat Postures, Sitting & Drinking ──────────────────────────────────────
  {
    id: 'settle_back',
    group: 'seat',
    parts: { demo: 9, default: 11 },
    mode: 'solo',
    exports: ['poseSettleBack'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const sofa = S.createSeating(K, root, 'sofa.chesterfield', { name: 'Sofa' });
      const fig = makeActor(K, root, spec, profile);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(90, 10),
        evalFrame: (f) => fig.applyPose(C.poseSettleBack(fig, { piece: sofa, placeIndex: 1, u: f / 90 })),
      };
    },
  },
  {
    id: 'sit_and_settle',
    group: 'seat',
    parts: { demo: 9, default: 11 },
    mode: 'solo',
    exports: ['poseSitAndSettle'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const sofa = S.createSeating(K, root, 'sofa.chesterfield', { name: 'Sofa' });
      const fig = makeActor(K, root, spec, profile);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 12),
        evalFrame: (f) => fig.applyPose(C.poseSitAndSettle(fig, { piece: sofa, placeIndex: 1, u: f / 120, direction: 'sit' })),
      };
    },
  },
  {
    id: 'lounge',
    group: 'seat',
    parts: { demo: 9, default: 11 },
    mode: 'solo',
    exports: ['poseLounge'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const sofa = S.createSeating(K, root, 'sofa.chesterfield', { name: 'Sofa' });
      const fig = makeActor(K, root, spec, profile);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(90, 10),
        evalFrame: (f) => fig.applyPose(C.poseLounge(fig, { piece: sofa, placeIndex: 0, style: 'arm_rest', side: 'right', u: f / 90 })),
      };
    },
  },
  {
    id: 'chaise_recline',
    group: 'seat',
    parts: { demo: 9, default: 11 },
    mode: 'solo',
    exports: ['poseChaiseRecline'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const chaise = S.createSeating(K, root, 'sofa.chaise_longue', { name: 'Chaise' });
      const fig = makeActor(K, root, spec, profile);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.poseChaiseRecline(fig, { piece: chaise, phase: 'mount', u: f / 120 })),
      };
    },
  },
  {
    id: 'floor_seat',
    group: 'seat',
    parts: { demo: 10, default: 11 },
    mode: 'solo',
    exports: ['poseFloorSeat'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const zaisu = S.createSeating(K, root, 'chair.zaisu', { name: 'Zaisu' });
      const fig = makeActor(K, root, spec, profile);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.poseFloorSeat(fig, { piece: zaisu, style: 'cross_legged', u: f / 120 })),
      };
    },
  },
  {
    id: 'bar_stool',
    group: 'seat',
    parts: { demo: 10, default: 11 },
    mode: 'solo',
    exports: ['poseBarStool'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const stool = S.createSeating(K, root, 'chair.loop_bar_stool', { name: 'BarStool' });
      const counter = S.createSeating(K, root, 'table.counter_42', { name: 'Counter' });
      S.pairSeating(stool, counter);
      const fig = makeActor(K, root, spec, profile);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.poseBarStool(fig, { piece: stool, counter, phase: 'mount', u: f / 120, handsOnCounter: true })),
      };
    },
  },
  {
    id: 'rocking',
    group: 'seat',
    parts: { demo: 10, default: 11 },
    mode: 'solo',
    exports: ['poseRocking'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const rocker = S.createSeating(K, root, 'chair.ladder_rocker', { name: 'Rocker' });
      const fig = makeActor(K, root, spec, profile);
      const period = rocker.userData.info.rockPeriodSeated;
      const end = Math.round(period * FPS);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 10),
        evalFrame: (f) => { C.applyRocking(fig, { piece: rocker, t: f / FPS }); },
      };
    },
  },
  {
    id: 'bench_share',
    group: 'seat',
    parts: { demo: 10, default: 11 },
    mode: 'pair',
    exports: ['poseBenchShare'],
    build: (pair, profile) => {
      const { K, root } = makeWorld();
      const bench = S.createSeating(K, root, 'sofa.backed_bench', { name: 'Bench' });
      const a = makeActor(K, root, pair.a, profile, { name: 'Ada' });
      const b = makeActor(K, root, pair.b, profile, { name: 'Ben' });
      const lastPlace = bench.userData.anchors.places.length - 1;
      return {
        root,
        figures: [a, b],
        frames: sampleFrames(60, 8),
        evalFrame: (f) => {
          const poses = C.poseBenchShare([a, b], { piece: bench, places: [0, lastPlace], u: f / 60 });
          a.applyPose(poses[0]);
          b.applyPose(poses[1]);
        },
      };
    },
  },
  {
    id: 'bench_shift',
    group: 'seat',
    parts: { demo: 10, default: 11 },
    mode: 'solo',
    exports: ['poseBenchShift'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const bench = S.createSeating(K, root, 'sofa.backed_bench', { name: 'Bench' });
      const fig = makeActor(K, root, spec, profile);
      const lastPlace = bench.userData.anchors.places.length - 1;
      return {
        root,
        figures: [fig],
        frames: sampleFrames(90, 10),
        evalFrame: (f) => fig.applyPose(C.poseBenchShift(fig, { piece: bench, fromPlace: 0, toPlace: lastPlace, u: f / 90 })),
      };
    },
  },
  {
    id: 'posture_idle',
    group: 'seat',
    parts: { demo: 9, default: 11 },
    mode: 'solo',
    exports: ['posePostureIdle'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const sofa = S.createSeating(K, root, 'sofa.chesterfield', { name: 'Sofa' });
      const fig = makeActor(K, root, spec, profile);
      const base = C.poseSettleBack(fig, { piece: sofa, placeIndex: 1, u: 1 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(240, 10),
        evalFrame: (f) => fig.applyPose(C.posePostureIdle(fig, base, f / FPS, { seed: 3, recross: false })),
      };
    },
  },
  {
    id: 'plan_sitting',
    group: 'seat',
    parts: { demo: 9, default: 11 },
    mode: 'solo',
    exports: ['planSitting'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const chair = S.createSeating(K, root, 'chair.bentwood_cafe', { name: 'Chair' });
      const fig = makeActor(K, root, spec, profile);
      const plan = C.planSitting(fig, { seat: chair, way: 'feet_down' });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 8),
        evalFrame: (f) => fig.applyPose(plan.pose(f / FPS)),
      };
    },
  },
  {
    id: 'drink_sequence',
    group: 'drink',
    parts: { demo: 10, default: 10 },
    mode: 'solo',
    exports: ['poseDrinkSequence'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated' });
      const surfaceY = base.hips.dy + 0.21 * fig.dims.scale;
      return {
        root,
        figures: [fig],
        frames: sampleFrames(180, 12),
        evalFrame: (f) => fig.applyPose(C.poseDrinkSequence(fig, base, { u: f / 180, hand: 0, preset: 'tumbler', fluid: 'whiskey', surfaceY }).pose),
      };
    },
  },
  {
    id: 'pour_drink',
    group: 'drink',
    parts: { demo: 10, default: 10 },
    mode: 'solo',
    exports: ['posePourDrink', 'posePourSequence'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated' });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(180, 12),
        evalFrame: (f) => fig.applyPose(C.posePourDrink(fig, base, { u: f / 180, hand: 0, sourcePreset: 'bottle', targetPreset: 'wine_glass', stabilizeMode: 'steady_base', fluid: 'wine' }).pose),
      };
    },
  },
  {
    id: 'spill_reaction',
    group: 'drink',
    parts: { demo: 10, default: 10 },
    mode: 'solo',
    exports: ['poseSpillReaction'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated' });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.poseSpillReaction(fig, base, { u: f / 120, mode: 'bump_tip', preset: 'tumbler', fluid: 'wine' }).pose),
      };
    },
  },

  // ── Gestures & Two-Person Contact ──────────────────────────────────────────
  {
    id: 'emotional_gesture',
    group: 'gesture',
    parts: { demo: 12, default: 12 },
    mode: 'solo',
    exports: ['poseEmotionalGesture'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(180, 15),
        evalFrame: (f) => fig.applyPose(C.poseEmotionalGesture(fig, base, 'explain', f / 180)),
      };
    },
  },
  ...['surprise', 'anger', 'rhetoric', 'laugh', 'grief_sigh', 'shrug', 'beckon', 'dismiss'].map((kind) => {
    const fnName = {
      surprise: 'poseSurprise',
      anger: 'poseAnger',
      rhetoric: 'poseRhetoric',
      laugh: 'poseLaugh',
      grief_sigh: 'poseGriefSigh',
      shrug: 'poseShrug',
      beckon: 'poseBeckon',
      dismiss: 'poseDismiss',
    }[kind];
    return {
      id: `gesture_${kind}`,
      group: 'gesture',
      parts: { demo: 12, default: 12 },
      mode: 'solo',
      exports: [fnName],
      build: (spec, profile) => {
        const { K, root } = makeWorld();
        const fig = makeActor(K, root, spec, profile);
        const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
        return {
          root,
          figures: [fig],
          frames: sampleFrames(180, 15),
          evalFrame: (f) => fig.applyPose(C[fnName](fig, base, f / 180)),
        };
      },
    };
  }),
  {
    id: 'rest_head_on_instrument',
    group: 'instrument',
    parts: { demo: 12, default: 12 },
    mode: 'solo',
    exports: ['poseRestHeadOnInstrument'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const guitar = L.createParlorGuitar(K, root, { name: 'Guitar', x: 0, z: 0.32 });
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.46 });
      root.updateMatrixWorld(true);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(120, 10),
        evalFrame: (f) => fig.applyPose(C.poseRestHeadOnInstrument(fig, base, guitar, f / 120, { mode: 'headstock' })),
      };
    },
  },
  {
    id: 'hug',
    group: 'pair',
    parts: { demo: 12, default: 12 },
    mode: 'pair',
    exports: ['poseHug'],
    build: (pair, profile) => {
      const { K, root } = makeWorld();
      const a = makeActor(K, root, pair.a, profile, { name: 'Ada' });
      const b = makeActor(K, root, pair.b, profile, { name: 'Ben' });
      const ba = a.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const bb = b.restPose({ x: 0, y: 0, z: 0.85, yaw: PI });
      return {
        root,
        figures: [a, b],
        frames: sampleFrames(300, 15),
        evalFrame: (f) => {
          const r = C.poseHug(a, b, ba, bb, f / 300);
          a.applyPose(r.poseA);
          b.applyPose(r.poseB);
        },
      };
    },
  },
  {
    id: 'kiss',
    group: 'pair',
    parts: { demo: 12, default: 12 },
    mode: 'pair',
    exports: ['poseKiss'],
    build: (pair, profile) => {
      const { K, root } = makeWorld();
      const a = makeActor(K, root, pair.a, profile, { name: 'Ada' });
      const b = makeActor(K, root, pair.b, profile, { name: 'Ben' });
      const ba = a.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const bb = b.restPose({ x: 0, y: 0, z: 0.85, yaw: PI });
      return {
        root,
        figures: [a, b],
        frames: sampleFrames(300, 15),
        evalFrame: (f) => {
          const r = C.poseKiss(a, b, ba, bb, f / 300);
          a.applyPose(r.poseA);
          b.applyPose(r.poseB);
        },
      };
    },
  },
  {
    id: 'glass_toast',
    group: 'pair',
    parts: { demo: 12, default: 12 },
    mode: 'pair',
    exports: ['poseGlassToast'],
    build: (pair, profile) => {
      const { K, root } = makeWorld();
      const a = makeActor(K, root, pair.a, profile, { name: 'Ada' });
      const b = makeActor(K, root, pair.b, profile, { name: 'Ben' });
      const ba = a.restPose({ x: 0, y: 0, z: -0.5, yaw: 0 });
      const bb = b.restPose({ x: 0, y: 0, z: 0.5, yaw: PI });
      const gA = L.createTumbler(K, root, { name: 'GlassA' });
      const gB = L.createTumbler(K, root, { name: 'GlassB' });
      return {
        root,
        figures: [a, b],
        frames: sampleFrames(180, 12),
        evalFrame: (f) => {
          const r = C.poseGlassToast(a, b, ba, bb, gA, gB, f / 180);
          a.applyPose(r.poseA);
          b.applyPose(r.poseB);
        },
      };
    },
  },
  {
    id: 'comfort_pat',
    group: 'pair',
    parts: { demo: 12, default: 12 },
    mode: 'pair',
    exports: ['poseComfortPat'],
    build: (pair, profile) => {
      const { K, root } = makeWorld();
      const a = makeActor(K, root, pair.a, profile, { name: 'Ada' });
      const b = makeActor(K, root, pair.b, profile, { name: 'Ben' });
      const ba = a.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const bb = b.restPose({ x: 0, y: 0, z: 0.85, yaw: PI });
      return {
        root,
        figures: [a, b],
        frames: sampleFrames(300, 15),
        evalFrame: (f) => {
          const r = C.poseComfortPat(a, b, ba, bb, f / 300);
          a.applyPose(r.poseG);
          b.applyPose(r.poseR);
        },
      };
    },
  },

  // ── Musicians & Human-Pet ──────────────────────────────────────────────────
  {
    id: 'piano_play',
    group: 'instrument',
    parts: { demo: 13, default: 14 },
    mode: 'solo',
    exports: ['posePianoPlay'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const piano = L.createUprightPiano(K, root, { name: 'Piano' });
      const bench = L.createPianoBench(K, root, { name: 'Bench', z: 0.6, yaw: PI });
      L.pairChairToDesk(bench, piano);
      const fig = makeActor(K, root, spec, profile);
      root.updateMatrixWorld(true);
      const sp = C.seatSpecOf(fig, bench);
      const base = fig.restPose({ x: sp.x, y: sp.floorY, z: sp.z, yaw: sp.yaw }, { posture: 'seated', seatHeight: 0.48 });
      const score = C.createMusicScoreTrack([0, 0.5, 1.0, 1.5].map((t, i) => ({ t, pitch: 52 + i * 3, velocity: 0.85, duration: 0.45, part: 'piano', hand: i % 2 ? 'left' : 'right' })));
      return {
        root,
        figures: [fig],
        frames: sampleFrames(110, 16),
        evalFrame: (f) => {
          if (f === 0) C.posePianoPlay(fig, piano, base, score, 0);
          C.applyPianoPlay(fig, piano, base, score, f / FPS);
        },
      };
    },
  },
  {
    id: 'guitar_play',
    group: 'instrument',
    parts: { demo: 13, default: 14 },
    mode: 'solo',
    exports: ['poseGuitarPlay'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const guitar = L.createParlorGuitar(K, root, { name: 'Guitar', held: true });
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 }, { posture: 'seated', seatHeight: 0.46 });
      const score = C.createMusicScoreTrack([0, 0.5, 1.0, 1.5].map((t, i) => ({ t, pitch: 52 + i * 3, velocity: 0.85, duration: 0.45, part: 'guitar', hand: 'right' })));
      return {
        root,
        figures: [fig],
        frames: sampleFrames(110, 16),
        evalFrame: (f) => {
          if (f === 0) C.poseGuitarPlay(fig, guitar, base, score, 0);
          C.applyGuitarPlay(fig, guitar, base, score, f / FPS);
        },
      };
    },
  },
  {
    id: 'upright_bass_play',
    group: 'instrument',
    parts: { demo: 13, default: 14 },
    mode: 'solo',
    exports: ['poseUprightBassPlay'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const bass = L.createUprightBass(K, root, { name: 'Bass', held: true });
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const score = C.createMusicScoreTrack([0, 0.5, 1.0, 1.5].map((t, i) => ({ t, pitch: 40 + i * 3, velocity: 0.85, duration: 0.45, part: 'bass', hand: 'right' })));
      return {
        root,
        figures: [fig],
        frames: sampleFrames(110, 16),
        evalFrame: (f) => {
          if (f === 0) C.poseUprightBassPlay(fig, bass, base, score, 0);
          C.applyUprightBassPlay(fig, bass, base, score, f / FPS);
        },
      };
    },
  },
  {
    id: 'drum_play',
    group: 'instrument',
    parts: { demo: 13, default: 14 },
    mode: 'solo',
    exports: ['poseDrumPlay'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const kit = L.createJazzDrumKit(K, root, { name: 'DrumKit' });
      const throne = L.createDrumThrone(K, root, { name: 'Throne', z: 0.58, yaw: PI });
      const sticks = {
        right: L.createDrumstick(K, root, { name: 'StickR', held: true }),
        left: L.createDrumstick(K, root, { name: 'StickL', held: true }),
      };
      const fig = makeActor(K, root, spec, profile);
      root.updateMatrixWorld(true);
      const sp = C.seatSpecOf(fig, throne);
      const base = fig.restPose({ x: sp.x, y: sp.floorY, z: sp.z, yaw: sp.yaw }, { posture: 'seated', seatHeight: 0.50 });
      const score = C.createMusicScoreTrack([
        { t: 0.0, pitch: 36, velocity: 0.9, duration: 0.1, part: 'kick', hand: 'foot' },
        { t: 0.0, pitch: 51, velocity: 0.85, duration: 0.1, part: 'ride', hand: 'right' },
        { t: 0.5, pitch: 38, velocity: 0.9, duration: 0.1, part: 'snare', hand: 'left' },
        { t: 1.0, pitch: 42, velocity: 0.85, duration: 0.1, part: 'hihat', hand: 'left' },
      ]);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(100, 12),
        evalFrame: (f) => {
          if (f === 0) C.poseDrumPlay(fig, kit, sticks, base, score, 0);
          C.applyDrumPlay(fig, kit, sticks, base, score, f / FPS);
        },
      };
    },
  },
  {
    id: 'horn_play',
    group: 'instrument',
    parts: { demo: 13, default: 14 },
    mode: 'solo',
    exports: ['poseHornPlay'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const horn = L.createBrassHorn(K, root, { name: 'Trumpet', kind: 'trumpet', held: true });
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const score = C.createMusicScoreTrack([
        { t: 0.0, pitch: 62, velocity: 0.85, duration: 0.6, part: 'horn', hand: 'right' },
        { t: 0.7, pitch: 65, velocity: 0.88, duration: 0.6, part: 'horn', hand: 'right' },
      ]);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(100, 12),
        evalFrame: (f) => {
          if (f === 0) C.poseHornPlay(fig, horn, base, score, 0);
          C.applyHornPlay(fig, horn, base, score, f / FPS);
        },
      };
    },
  },
  {
    id: 'bowed_play',
    group: 'instrument',
    parts: { demo: 13, default: 14 },
    mode: 'solo',
    exports: ['poseBowedPlay'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const violin = L.createBowedString(K, root, { name: 'Violin', kind: 'violin', held: true });
      const bow = L.createBow(K, root, { name: 'Bow', kind: 'violin', held: true });
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const score = C.createMusicScoreTrack([
        { t: 0.0, pitch: 62, velocity: 0.85, duration: 0.5, part: 'violin', hand: 'right' },
        { t: 0.6, pitch: 69, velocity: 0.85, duration: 0.5, part: 'violin', hand: 'right' },
      ]);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(100, 12),
        evalFrame: (f) => {
          if (f === 0) C.poseBowedPlay(fig, violin, bow, base, score, 0);
          C.applyBowedPlay(fig, violin, bow, base, score, f / FPS);
        },
      };
    },
  },
  {
    id: 'human_pet_interaction',
    group: 'pair',
    parts: { demo: 13, default: 14 },
    mode: 'solo',
    exports: ['poseHumanPetInteraction'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const dog = C.createDog(K, root, { name: 'Dog', variant: 'shepherd', x: -0.72, z: 0, yaw: 0 });
      const hBase = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const pBase = dog.restPose({ x: -0.72, y: 0, z: 0, yaw: 0 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(180, 12),
        evalFrame: (f) => {
          const r = C.poseHumanPetInteraction(fig, dog, hBase, pBase, {
            mode: 'walk_alongside',
            waypoints: [[0, 0], [0, 2.4]],
            startFrame: 0,
            endFrame: 180,
            frame: f,
            fps: FPS,
            side: -1,
            lateralOffset: 0.72,
          });
          fig.applyPose(r.humanPose);
          dog.applyPose(r.petPose);
        },
      };
    },
  },

  // ── Desk Activities ────────────────────────────────────────────────────────
  {
    id: 'handwriting',
    group: 'desk',
    parts: { demo: 15, default: 15 },
    mode: 'solo',
    exports: ['planHandwriting', 'poseHandwrite'],
    build: (spec, profile) => {
      const { K, root, desk, fig, base, deskTopY } = makeDeskSetup(spec, profile);
      const book = L.createCodex(K, root, { name: 'Notebook', variant: 'bound_notebook_1900', open: PI });
      L.placePropSafely(book, desk, { x: 0, z: 0.14 });
      const quill = L.createWritingInstrument(K, root, { name: 'Quill', variant: 'quill' });
      const inkwell = L.createInkwell(K, root, { name: 'Inkwell' });
      L.placePropSafely(inkwell, desk, { x: -0.22, z: 0.22 });
      root.updateMatrixWorld(true);
      const plan = C.planHandwriting({ K, media: book, pen: quill, inkwell, maxLines: 1, wordsPerDip: 3 });
      const end = Math.min(240, Math.round(plan.duration * FPS));
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 10),
        evalFrame: (f) => fig.applyPose(C.poseHandwrite(fig, base, { plan, t: f / FPS, deskTopY })),
      };
    },
  },
  {
    id: 'typing',
    group: 'desk',
    parts: { demo: 15, default: 15 },
    mode: 'solo',
    exports: ['planTyping', 'poseTyping'],
    build: (spec, profile) => {
      const { K, root, desk, fig, base, deskTopY } = makeDeskSetup(spec, profile);
      const kb = L.createKeyboard(K, root, { name: 'Keyboard', variant: 'office_keyboard_1987' });
      L.placePropSafely(kb, desk, { x: 0, z: 0.14 });
      root.updateMatrixWorld(true);
      const plan = C.planTyping({ keyboard: kb, text: 'hello desk typing check' });
      const end = Math.min(180, Math.round(plan.duration * FPS));
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 10),
        evalFrame: (f) => fig.applyPose(C.poseTyping(fig, base, { plan, t: f / FPS, deskTopY })),
      };
    },
  },
  {
    id: 'phone_use',
    group: 'desk',
    parts: { demo: 15, default: 15 },
    mode: 'solo',
    exports: ['planPhoneUse', 'posePhone'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const phone = L.createHandheld(K, root, { name: 'Phone', variant: 'slab_phone_2024' });
      const plan = C.planPhoneUse({ phone, mode: 'call', standing: true, callHold: 1.2 });
      const end = Math.round(plan.duration * FPS);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 10),
        evalFrame: (f) => fig.applyPose(C.posePhone(fig, base, { plan, t: f / FPS })),
      };
    },
  },
  {
    id: 'tablet_use',
    group: 'desk',
    parts: { demo: 15, default: 15 },
    mode: 'solo',
    exports: ['planTabletUse', 'poseTablet'],
    build: (spec, profile) => {
      const { K, root, desk, fig, base, deskTopY } = makeDeskSetup(spec, profile);
      const tablet = L.createHandheld(K, root, { name: 'Tablet', variant: 'tablet_2025' });
      L.placePropSafely(tablet, desk, { x: 0, z: 0.16 });
      root.updateMatrixWorld(true);
      const plan = C.planTabletUse({ tablet, held: false });
      const end = Math.min(180, Math.round(plan.duration * FPS));
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 10),
        evalFrame: (f) => fig.applyPose(C.poseTablet(fig, base, { plan, t: f / FPS, deskTopY })),
      };
    },
  },
  {
    id: 'reading',
    group: 'desk',
    parts: { demo: 15, default: 15 },
    mode: 'solo',
    exports: ['planReading', 'poseRead'],
    build: (spec, profile) => {
      const { K, root, desk, fig, base, deskTopY } = makeDeskSetup(spec, profile);
      const book = L.createCodex(K, root, { name: 'Book', variant: 'royal_hardback', open: PI });
      L.placePropSafely(book, desk, { x: 0, z: 0.14 });
      root.updateMatrixWorld(true);
      const plan = C.planReading({ media: book, held: false, turns: 1, readInterval: 1.2 });
      const end = Math.min(240, Math.round(plan.duration * FPS));
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 10),
        evalFrame: (f) => fig.applyPose(C.poseRead(fig, base, { plan, t: f / FPS, deskTopY })),
      };
    },
  },
  {
    id: 'mouse_use',
    group: 'desk',
    parts: { demo: 15, default: 15 },
    mode: 'solo',
    exports: ['planMouseUse', 'poseMouse'],
    build: (spec, profile) => {
      const { K, root, desk, fig, base, deskTopY } = makeDeskSetup(spec, profile);
      const mouse = L.createMouse(K, root, { name: 'Mouse', variant: 'contour_mouse_2012' });
      L.placePropSafely(mouse, desk, { x: -0.22, z: 0.16 });
      root.updateMatrixWorld(true);
      const plan = C.planMouseUse({ mouse, hand: 0 });
      const end = Math.min(180, Math.round(plan.duration * FPS));
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 10),
        evalFrame: (f) => fig.applyPose(C.poseMouse(fig, base, { plan, t: f / FPS, deskTopY })),
      };
    },
  },
  {
    id: 'trackpad',
    group: 'desk',
    parts: { demo: 15, default: 15 },
    mode: 'solo',
    exports: ['planTrackpad', 'poseTrackpad'],
    build: (spec, profile) => {
      const { K, root, desk, fig, base, deskTopY } = makeDeskSetup(spec, profile);
      const pad = L.createTrackpad(K, root, { name: 'Trackpad' });
      L.placePropSafely(pad, desk, { x: 0, z: 0.16 });
      root.updateMatrixWorld(true);
      const plan = C.planTrackpad({ trackpad: pad, hand: 0 });
      const end = Math.min(180, Math.round(plan.duration * FPS));
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 10),
        evalFrame: (f) => fig.applyPose(C.poseTrackpad(fig, base, { plan, t: f / FPS, deskTopY })),
      };
    },
  },
  {
    id: 'press_control',
    group: 'desk',
    parts: { demo: 15, default: 15 },
    mode: 'solo',
    exports: ['planPressControl', 'posePressControl'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const ctrl = L.createWallControl(K, root, { name: 'LiftCall', variant: 'lift_call', x: -0.14, y: Math.min(1.20, spec.height * 0.68), z: 0.44, yaw: PI });
      root.updateMatrixWorld(true);
      const plan = C.planPressControl({ target: ctrl, hand: 0, standing: true });
      const end = Math.min(180, Math.round(plan.duration * FPS));
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 10),
        evalFrame: (f) => fig.applyPose(C.posePressControl(fig, base, { plan, t: f / FPS })),
      };
    },
  },

  // ── Tea & High-Level Multi-Act Planners ────────────────────────────────────
  {
    id: 'tea_sip',
    group: 'drink',
    parts: { demo: 16, default: 17 },
    mode: 'solo',
    exports: ['planTeaSip', 'poseTeaSip'],
    build: (spec, profile) => {
      const { root, fig, ready, drinker } = makeTeaSetup(spec, profile);
      const plan = C.planTeaSip(fig, ready, { drinker });
      return makePropPlanRun(root, fig, plan, C.poseTeaSip, { base: ready, poseOpts: { drinker } }, 10);
    },
  },
  {
    id: 'tea_rest',
    group: 'drink',
    parts: { demo: 16, default: 17 },
    mode: 'solo',
    exports: ['planTeaRest', 'poseTeaRest'],
    build: (spec, profile) => {
      const { root, fig, ready, drinker } = makeTeaSetup(spec, profile);
      const plan = C.planTeaRest(fig, ready, { drinker, duration: 3 });
      return makePropPlanRun(root, fig, plan, C.poseTeaRest, { base: ready, poseOpts: { drinker, duration: 3 } }, 8);
    },
  },
  {
    id: 'tea_stir',
    group: 'drink',
    parts: { demo: 28, default: 17 },
    mode: 'solo',
    exports: ['planTeaStir', 'poseTeaStir'],
    build: (spec, profile) => {
      const { root, fig, ready, drinker } = makeTeaSetup(spec, profile);
      const plan = C.planTeaStir(fig, ready, { drinker });
      return makePropPlanRun(root, fig, plan, C.poseTeaStir, { base: ready, poseOpts: { drinker } }, 8);
    },
  },
  {
    id: 'tea_session',
    group: 'drink',
    parts: { demo: 28, default: 17 },
    mode: 'solo',
    exports: ['planTeaSession'],
    build: (spec, profile) => {
      const { root, fig, ready, drinker } = makeTeaSetup(spec, profile);
      const plan = C.planTeaSession(fig, ready, { drinker, sips: 1 });
      const end = Math.min(360, Math.round(plan.duration * FPS));
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 8),
        evalFrame: (f) => { plan.apply(f / FPS); },
      };
    },
  },
  {
    id: 'plan_life',
    group: 'talk',
    parts: { demo: 18, default: 18 },
    mode: 'solo',
    exports: ['planLife'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const words = C.timeSyllables({}, {});
      const life = C.planLife({
        loop: 12,
        words,
        lines: [],
        people: {
          Actor: { seed: 3, rest: [0.3, 1.5], does: ['look_about', 'shift_weight', 'smooth_front', 'touch_chin', 'breathe_out'] },
        },
      });
      const face = [base.root.x, base.root.y + base.hips.dy + 0.66 * fig.scale, base.root.z + 0.08];
      const talk = C.createTalk({
        words,
        loop: 12,
        placeOf: () => face,
        people: { Actor: { seed: 3 } },
        score: { lines: [], actions: life.actions },
      });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(360, 14),
        evalFrame: (f) => {
          const t = f / FPS;
          const idle = C.poseStandingIdle(fig, base, t, { loopPeriod: 12, seed: 'Actor' });
          fig.applyPose(talk.layer(idle, fig, 'Actor', t));
        },
      };
    },
  },
  {
    id: 'plan_sweep',
    group: 'walk',
    parts: { demo: 18, default: 18 },
    mode: 'solo',
    exports: ['planSweep'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const broom = L.createBroom(K, root, { name: 'Broom', length: L.fitBroom(spec.height) });
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const plan = C.planSweep(fig, base, { broom, bouts: [[0.5, 3]], seed: 7, duration: 7 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(Math.round(plan.duration * FPS), 12),
        evalFrame: (f) => { plan.apply(f / FPS); },
      };
    },
  },
  {
    id: 'plan_handover',
    group: 'pair',
    parts: { demo: 18, default: 18 },
    mode: 'pair',
    exports: ['planHandover'],
    build: (pair, profile) => {
      const { K, root } = makeWorld();
      const giver = makeActor(K, root, pair.a, profile, { name: 'Giver' });
      const taker = makeActor(K, root, pair.b, profile, { name: 'Taker' });
      const gRest = giver.restPose({ x: -0.45, y: 0, z: 0, yaw: PI * 0.5 });
      const tRest = taker.restPose({ x: 0.45, y: 0, z: 0, yaw: -PI * 0.5 });
      const book = makeHandoverBook(K, root);
      root.updateMatrixWorld(true);
      const plan = C.planHandover({
        prop: book,
        giver: { figure: giver, base: gRest, hand: 0, grip: 'spineEdge' },
        taker: { figure: taker, base: tRest, hand: 0, grip: 'foreEdge' },
      });
      return {
        root,
        figures: [giver, taker],
        frames: sampleFrames(Math.round(plan.duration * FPS), 12),
        evalFrame: (f) => { plan.apply(f / FPS); },
      };
    },
  },
  {
    id: 'plan_haircut',
    group: 'pair',
    parts: { demo: 18 },
    mode: 'pair',
    profiles: ['demo'],
    exports: ['planHaircut'],
    build: (pair, profile) => {
      const { K, root } = makeWorld();
      const barber = makeActor(K, root, pair.b, profile, { name: 'Barber' });
      const client = makeActor(K, root, pair.a, profile, { name: 'Client' });
      const stool = L.createLectureStool(K, root, { name: 'Stool', seatY: 0.56 });
      root.updateMatrixWorld(true);
      const sitting = C.poseSitStand(client, { seat: C.seatSpecOf(client, stool), u: 0 });
      const scissors = L.createHairScissors(K, root, { name: 'Scissors' });
      const comb = L.createComb(K, root, { name: 'Comb' });
      const plan = C.planHaircut({ barber: { figure: barber }, client: { figure: client, base: sitting }, scissors, comb, phi: 168, count: 3, seed: 2 });
      return {
        root,
        figures: [barber, client],
        frames: sampleFrames(Math.round(plan.duration * FPS), 10),
        evalFrame: (f) => { plan.apply(f / FPS); },
      };
    },
  },
  {
    id: 'plan_backgammon',
    group: 'pair',
    parts: { demo: 18 },
    mode: 'pair',
    profiles: ['demo'],
    exports: ['planBackgammon'],
    build: (pair, profile) => {
      const { K, root } = makeWorld();
      const tableTop = 0.70;
      L.createSeminarTable(K, root, { name: 'Table', width: 0.95, depth: 0.70, topY: tableTop });
      const set = L.createBackgammonSet(K, root, { name: 'Game', y: tableTop });
      const players = [pair.a, pair.b].map((sp, i) => {
        const figure = makeActor(K, root, sp, profile, { name: i ? 'Far' : 'Near' });
        const stool = L.createLectureStool(K, root, { name: `Stool${i}`, seatY: 0.47, x: 0, z: i ? -0.57 : 0.57, yaw: i ? 0 : PI });
        root.updateMatrixWorld(true);
        return { figure, base: C.poseSitStand(figure, { seat: C.seatSpecOf(figure, stool), u: 0 }), hand: i };
      });
      const plan = C.planBackgammon({ set, players, game: C.playBackgammon({ seed: 3, turns: 1 }), seed: 3 });
      const end = Math.min(360, Math.round(plan.duration * FPS));
      return {
        root,
        figures: players.map((p) => p.figure),
        frames: sampleFrames(end, 10),
        evalFrame: (f) => { plan.apply(f / FPS); },
      };
    },
  },
  {
    id: 'plan_ball_play',
    group: 'pair',
    parts: { demo: 18, default: 18 },
    mode: 'trio',
    exports: ['planBallPlay'],
    build: (_unused, profile) => {
      const { K, root } = makeWorld();
      const R = 1.72;
      const players = STANDARD_FIGURES.map((sp, i) => {
        const a = -2.45 + (2 * PI * i) / 3;
        const [x, z] = [R * Math.sin(a), R * Math.cos(a) + 0.35];
        return { figure: makeActor(K, root, sp, profile, { name: `Player_${sp.key}` }), x, z, yaw: Math.atan2(-x, 0.35 - z), foot: i % 2 };
      });
      const ball = L.createFootball(K, root, { name: 'Ball' });
      root.updateMatrixWorld(true);
      const plan = C.planBallPlay({ ball, players, seed: 4, passes: [{ to: 1, hold: 1.5 }, { to: 2, hold: 1.5 }, { to: 0, kind: 'chip', hold: 1.5 }] });
      return {
        root,
        figures: players.map((p) => p.figure),
        frames: sampleFrames(Math.round(plan.duration * FPS), 12),
        evalFrame: (f) => { plan.apply(f / FPS); },
      };
    },
  },

  // ── Smoking ────────────────────────────────────────────────────────────────
  ...[
    ['take_article', 'planTakeArticle', 'poseTakeArticle', ['cigar', 'tray'], (s) => ({ article: s.cigar, from: s.tray, hand: 0 })],
    ['cut_cigar', 'planCutCigar', 'poseCutCigar', ['cigar', 'cutter'], (s) => ({ article: s.cigar, cutter: s.cutter, hand: 0 })],
    ['light_match', 'planLightMatch', 'poseLightMatch', ['cigar', 'match', 'box', 'tray'], (s) => ({ article: s.cigar, match: s.match, box: s.box, tray: s.tray, hand: 0 })],
    ['light_lighter', 'planLightLighter', 'poseLightLighter', ['cigar', 'lighter'], (s) => ({ article: s.cigar, lighter: s.lighter, hand: 0 })],
    ['puff', 'planPuff', 'posePuff', ['cigar'], (s) => ({ article: s.cigar, hand: 0 })],
    ['smoke_rest', 'planSmokeRest', 'poseSmokeRest', ['cigar'], (s) => ({ article: s.cigar, hand: 0, duration: 3 })],
    ['ash_tap', 'planAshTap', 'poseAshTap', ['cigar', 'tray'], (s) => ({ article: s.cigar, tray: s.tray, hand: 0 })],
    ['rest_article', 'planRestArticle', 'poseRestArticle', ['cigar', 'tray'], (s) => ({ article: s.cigar, tray: s.tray, hand: 0 })],
    ['stub_out', 'planStubOut', 'poseStubOut', ['cigar', 'tray'], (s) => ({ article: s.cigar, tray: s.tray, hand: 0 })],
    ['pipe_fill', 'planPipeFill', 'posePipeFill', ['pipe', 'pouch', 'tamper'], (s) => ({ article: s.pipe, pouch: s.pouch, tamper: s.tamper, hand: 0 })],
    ['pipe_in_mouth', 'planPipeInMouth', 'posePipeInMouth', ['pipe'], (s) => ({ article: s.pipe, hand: 0 })],
    ['pipe_gesture', 'planPipeGesture', 'posePipeGesture', ['pipe'], (s) => ({ article: s.pipe, hand: 0 })],
    ['pipe_knock', 'planPipeKnock', 'posePipeKnock', ['pipe', 'tray'], (s) => ({ article: s.pipe, tray: s.tray, hand: 0 })],
  ].map(([id, planName, poseName, need, makeOpts], idx) => ({
    id: `smoke_${id}`,
    group: 'smoke',
    parts: { demo: idx < 7 ? 19 : 17, default: 20 },
    mode: 'solo',
    exports: [planName, poseName],
    build: (spec, profile) => {
      const s = makeSmokingSetup(spec, profile, need);
      const opts = makeOpts(s);
      const plan = C[planName](s.fig, s.base, opts);
      return makePropPlanRun(s.root, s.fig, plan, C[poseName], { base: s.base, poseOpts: opts }, 8);
    },
  })),
  {
    id: 'smoke_session',
    group: 'smoke',
    parts: { demo: 17, default: 20 },
    mode: 'solo',
    exports: ['planSmokingSession'],
    build: (spec, profile) => {
      const s = makeSmokingSetup(spec, profile, ['cigar', 'tray']);
      const plan = C.planSmokingSession(s.fig, s.base, { article: s.cigar, tray: s.tray, hand: 0, duration: 24, seed: 7 });
      const end = Math.min(360, Math.round(plan.duration * FPS));
      return {
        root: s.root,
        figures: [s.fig],
        frames: sampleFrames(end, 8),
        evalFrame: (f) => { plan.apply(f / FPS); },
      };
    },
  },

  // ── Stick Handling ─────────────────────────────────────────────────────────
  ...[
    ['cane_stand', 'planCaneStand', 'poseCaneStand', 'cane', (s) => ({ stick: s.cane, hand: 0 })],
    ['staff_lean', 'planStaffLean', 'poseStaffLean', 'staff', (s) => ({ stick: s.staff, hand: 0, hands: 1 })],
    ['stick_fetch', 'planStickFetch', 'poseStickFetch', 'cane+stand', (s) => ({ stick: s.cane, from: C.restingPlace(s.fig, s.cane, { stand: s.stand }), hand: 0 })],
    ['hook_cane', 'planHookCane', 'poseHookCane', 'cane', (s) => ({ stick: s.cane, hand: 0, over: 'forearm' })],
    ['tuck_stick', 'planTuckStick', 'poseTuckStick', 'cane', (s) => ({ stick: s.cane, hand: 0, stay: 1.5 })],
    ['stick_tap', 'planStickTap', 'poseStickTap', 'cane', (s) => ({ stick: s.cane, hand: 0 })],
    ['stick_point', 'planStickPoint', 'poseStickPoint', 'cane', (s) => ({ stick: s.cane, hand: 0, target: [0.3, 1.3, 1.2] })],
    ['shift_grip', 'planShiftGrip', 'poseShiftGrip', 'staff', (s) => ({ stick: s.staff, hand: 0, from: 'mid', to: 'high' })],
  ].map(([id, planName, poseName, need, makeOpts]) => ({
    id,
    group: 'stick',
    parts: { demo: 21, default: 22 },
    mode: 'solo',
    exports: [planName, poseName],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: -0.6, yaw: 0 });
      const cane = need.includes('cane') ? L.createStick(K, root, { name: 'Cane', variant: 'cane_crook', length: L.fitStickLength(fig, 'support') }) : null;
      const staff = need.includes('staff') ? L.createStick(K, root, { name: 'Staff', variant: 'staff_pilgrim', length: L.fitStickLength(fig, 'staff') }) : null;
      const stand = need.includes('stand') ? L.createCaneStand(K, root, { name: 'Stand', x: -0.42, z: -0.32 }) : null;
      root.updateMatrixWorld(true);
      const opts = makeOpts({ fig, cane, staff, stand });
      const plan = C[planName](fig, base, opts);
      return makePropPlanRun(root, fig, plan, C[poseName], { base, poseOpts: opts }, 8);
    },
  })),
  {
    id: 'cane_sit_stand',
    group: 'stick',
    parts: { demo: 21, default: 22 },
    mode: 'solo',
    exports: ['planCaneSitStand', 'poseCaneSitStand'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const chair = L.createStudyChair(K, root, { name: 'Chair', x: 0, z: 0, yaw: 0 });
      const cane = L.createStick(K, root, { name: 'Cane', variant: 'cane_crook', length: L.fitStickLength(fig, 'support') });
      root.updateMatrixWorld(true);
      const seat = C.seatSpecOf(fig, chair);
      const seated = C.poseSitStand(fig, { seat, u: 0 });
      const opts = { seat, stick: cane, hand: 0 };
      const plan = C.planCaneSitStand(fig, seated, opts);
      return makePropPlanRun(root, fig, plan, C.poseCaneSitStand, { base: seated, poseOpts: opts }, 10);
    },
  },
  {
    id: 'stick_walk',
    group: 'stick',
    parts: { demo: 21, default: 22 },
    mode: 'solo',
    exports: ['planStickWalk', 'poseStickWalk'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const stick = L.createStick(K, root, { name: 'Cane', variant: 'cane_crook', length: L.fitStickLength(fig, 'support') });
      const walk = C.planWalk(fig, { waypoints: [[0, 0], [0, 2.8]], startFrame: 0, endFrame: 210 });
      const plan = C.planStickWalk(fig, { walk, stick, hand: 0, style: 'support' });
      C.poseStickWalk(plan, 0);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(210, 10),
        evalFrame: (f) => { plan.apply(f); },
      };
    },
  },

  // ── Doors, Windows, Shutters & Wall Controls ───────────────────────────────
  {
    id: 'door_passage',
    group: 'door',
    parts: { demo: 23, default: 24 },
    mode: 'solo',
    exports: ['planDoorPassage'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createDoor(K, r, { name: 'Door', variant: 'flush_lever', hinge: 'left' }), (f, o) => C.planDoorPassage(f, o, { side: 'pull', after: 'leave' }), 8),
  },
  {
    id: 'door_close',
    group: 'door',
    parts: { demo: 23, default: 24 },
    mode: 'solo',
    exports: ['planDoorClose'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createDoor(K, r, { name: 'Door', variant: 'flush_lever' }), (f, o) => C.planDoorClose(f, o, { side: 'pull' }), 8),
  },
  {
    id: 'door_peek',
    group: 'door',
    parts: { demo: 23, default: 24 },
    mode: 'solo',
    exports: ['planDoorPeek'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createDoor(K, r, { name: 'Door', variant: 'flush_lever' }), (f, o) => C.planDoorPeek(f, o, { side: 'pull' }), 8),
  },
  {
    id: 'door_hold',
    group: 'door',
    parts: { demo: 23, default: 24 },
    mode: 'solo',
    exports: ['planDoorHold'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createDoor(K, r, { name: 'Door', variant: 'flush_lever' }), (f, o) => C.planDoorHold(f, o, { side: 'pull' }), 8),
  },
  {
    id: 'door_knock',
    group: 'door',
    parts: { demo: 23, default: 24 },
    mode: 'solo',
    exports: ['planDoorKnock'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createDoor(K, r, { name: 'Door', variant: 'flush_lever' }), (f, o) => C.planDoorKnock(f, o, { side: 'pull' }), 8),
  },
  {
    id: 'double_doors',
    group: 'door',
    parts: { demo: 29, default: 30 },
    mode: 'solo',
    exports: ['planDoubleDoors'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createDoor(K, r, { name: 'DoubleDoor', variant: 'bronze_pair' }), (f, o) => C.planDoubleDoors(f, o, { side: 'push' }), 8),
  },
  {
    id: 'sliding_passage',
    group: 'door',
    parts: { demo: 29, default: 30 },
    mode: 'solo',
    exports: ['planSlidingPassage'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createDoor(K, r, { name: 'SlidingDoor', variant: 'shoji_pair' }), (f, o) => C.planSlidingPassage(f, o, {}), 8),
  },
  {
    id: 'revolving_passage',
    group: 'door',
    parts: { demo: 29, default: 30 },
    mode: 'solo',
    exports: ['planRevolvingPassage'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createDoor(K, r, { name: 'RevolvingDoor', variant: 'revolving' }), (f, o) => C.planRevolvingPassage(f, o, {}), 8),
  },
  {
    id: 'cupboard_fetch',
    group: 'door',
    parts: { demo: 29, default: 30 },
    mode: 'solo',
    exports: ['planCupboardFetch'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createCabinetUnit(K, r, { name: 'Cabinet' }), (f, o) => C.planCupboardFetch(f, o, { part: 0 }), 8),
  },
  {
    id: 'sash_window',
    group: 'door',
    parts: { demo: 25, default: 25 },
    mode: 'solo',
    exports: ['planSashWindow'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createWindow(K, r, { name: 'SashWin', variant: 'georgian_sash', y: 0.85 }), (f, o) => C.planSashWindow(f, o, { action: 'open' }), 8),
  },
  {
    id: 'casement_window',
    group: 'door',
    parts: { demo: 25, default: 25 },
    mode: 'solo',
    exports: ['planCasementWindow'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createWindow(K, r, { name: 'CasementWin', variant: 'mullioned_casement', y: 0.9 }), (f, o) => C.planCasementWindow(f, o, { action: 'open' }), 8),
  },
  {
    id: 'shutters',
    group: 'door',
    parts: { demo: 26, default: 27 },
    mode: 'solo',
    exports: ['planShutters'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createWindow(K, r, { name: 'Shutters', variant: 'shutters', y: 0.9 }), (f, o) => C.planShutters(f, o, { action: 'open' }), 4),
  },
  {
    id: 'shoji_window',
    group: 'door',
    parts: { demo: 25, default: 25 },
    mode: 'solo',
    exports: ['planShojiWindow'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createWindow(K, r, { name: 'ShojiWin', variant: 'shoji_screen', y: 0.45 }), (f, o) => C.planShojiWindow(f, o, { action: 'open' }), 8),
  },
  {
    id: 'hatch_vent',
    group: 'door',
    parts: { demo: 25, default: 25 },
    mode: 'solo',
    exports: ['planHatchVent'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createWindow(K, r, { name: 'HatchWin', variant: 'clerestory', y: 1.0 }), (f, o) => C.planHatchVent(f, o, {}), 8),
  },
  {
    id: 'curtain_draw',
    group: 'door',
    parts: { demo: 25, default: 25 },
    mode: 'solo',
    exports: ['planCurtainDraw'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createWindow(K, r, { name: 'Curtain', variant: 'curtain' }), (f, o) => C.planCurtainDraw(f, o, { action: 'open' }), 8),
  },
  {
    id: 'switch_flick',
    group: 'door',
    parts: { demo: 27, default: 27 },
    mode: 'solo',
    exports: ['planSwitchFlick'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createWallControl(K, r, { name: 'Switch', variant: 'toggle_switch', y: 1.15 }), (f, o) => C.planSwitchFlick(f, o, { direction: 1 }), 8),
  },
  {
    id: 'button_press',
    group: 'door',
    parts: { demo: 27, default: 27 },
    mode: 'solo',
    exports: ['planButtonPress'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createWallControl(K, r, { name: 'Button', variant: 'lift_call', y: 1.05 }), (f, o) => C.planButtonPress(f, o, { part: 0 }), 8),
  },
  {
    id: 'doorbell',
    group: 'door',
    parts: { demo: 27, default: 27 },
    mode: 'solo',
    exports: ['planDoorbell'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createWallControl(K, r, { name: 'Doorbell', variant: 'doorbell', y: 1.2 }), (f, o) => C.planDoorbell(f, o, {}), 8),
  },
  {
    id: 'thermostat_dial',
    group: 'door',
    parts: { demo: 27, default: 27 },
    mode: 'solo',
    exports: ['planThermostatDial'],
    build: (spec, profile) => makeInteractionRun(spec, profile, (K, r) => L.createWallControl(K, r, { name: 'Thermostat', variant: 'thermostat', y: 1.35 }), (f, o) => C.planThermostatDial(f, o, { temperature: 22 }), 8),
  },

  // ── Everyday Activities (Arms at Rest, Low Work, Dustpan, Carrying, Handshake, Keys, Seat Visit) ──
  {
    id: 'arms_at_rest',
    group: 'gesture',
    parts: { demo: 28, default: 28 },
    mode: 'solo',
    exports: ['planArmsAtRest', 'poseArmsAtRest'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const plan = C.planArmsAtRest(fig, base, { style: 'crossed', hold: 0.8 });
      const end = Math.ceil(plan.duration * FPS);
      C.poseArmsAtRest(plan, 0);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 8),
        evalFrame: (f) => { C.applyArmsAtRest(plan, f / FPS); },
      };
    },
  },
  {
    id: 'low_work_crouch',
    group: 'walk',
    parts: { demo: 28, default: 28 },
    mode: 'solo',
    exports: ['planCrouch', 'poseCrouch'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const plan = C.planCrouch(fig, base, { holdDur: 0.6 });
      const end = Math.ceil(plan.duration * FPS);
      C.poseCrouch(plan, 0);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 8),
        evalFrame: (f) => { C.applyLowWork(plan, f / FPS); },
      };
    },
  },
  {
    id: 'low_work_kneel',
    group: 'walk',
    parts: { demo: 28, default: 28 },
    mode: 'solo',
    exports: ['planKneel', 'poseKneel'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const plan = C.planKneel(fig, base, { holdDur: 0.6 });
      const end = Math.ceil(plan.duration * FPS);
      C.poseKneel(plan, 0);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 8),
        evalFrame: (f) => { C.applyLowWork(plan, f / FPS); },
      };
    },
  },
  {
    id: 'low_work_floor_pickup',
    group: 'walk',
    parts: { demo: 28 },
    profiles: ['demo'],
    mode: 'solo',
    exports: ['planFloorPickup', 'poseFloorPickup'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const item = L.createBottle(K, root, { name: 'Bottle', x: -0.14 * fig.dims.scale, y: 0, z: 0.36 * fig.dims.scale, yaw: PI });
      root.updateMatrixWorld(true);
      const plan = C.planFloorPickup(fig, base, { item, holdCarryDur: 0.4 });
      const end = Math.ceil(plan.duration * FPS);
      C.poseFloorPickup(plan, 0);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 8),
        evalFrame: (f) => { C.applyLowWork(plan, f / FPS); },
      };
    },
  },
  {
    id: 'dustpan_sweep',
    group: 'walk',
    parts: { demo: 28 },
    profiles: ['demo'],
    mode: 'solo',
    exports: ['planDustpanSweep', 'poseDustpanSweep'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const s = fig.dims.scale;
      const bin = C.createWasteBin(K, root, { name: 'Bin', x: 0.68 * s, y: 0, z: 0.18 * s, height: 0.36 });
      const dustpan = L.createDustpan(K, root, { name: 'Pan', stick: L.fitDustpan(spec.height) });
      const broom = L.createBroom(K, root, { name: 'Broom', length: L.fitBroom(spec.height) });
      const litter = L.createLitter(K, root, { name: 'Litter', count: 16, area: [-0.20 * s, 0.44 * s, 0.025 * s, 0.54 * s], size: 0.036 });
      root.updateMatrixWorld(true);
      const plan = C.planDustpanSweep(fig, base, { mode: 'long_handle', dustpan, broom, bin, litter, strokes: 3 });
      const end = Math.ceil(plan.duration * FPS);
      const buf = C.createPoseBuffer();
      C.poseDustpanSweep(plan, 0, buf);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 8),
        evalFrame: (f) => { C.applyDustpanSweep(plan, f / FPS, buf); },
      };
    },
  },
  {
    id: 'carry_bag',
    group: 'walk',
    parts: { demo: 26 },
    profiles: ['demo'],
    mode: 'solo',
    exports: ['planCarry', 'poseBagCarry'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const bag = L.createSuitcase(K, root, { name: 'Suitcase' });
      const wp = C.planWalk(fig, { waypoints: [[0, 0], [0, 1.4]], startFrame: 0, endFrame: 90, fps: FPS });
      const plan = C.planCarry(fig, wp, { prop: bag, mode: 'one_hand_hang', hand: 0, fps: FPS });
      C.poseBagCarry(fig, wp.pose(0), { prop: bag, mode: 'one_hand_hang', hand: 0 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(90, 8),
        evalFrame: (f) => { plan.apply(f / FPS); },
      };
    },
  },
  {
    id: 'lift_and_carry',
    group: 'walk',
    parts: { demo: 26 },
    profiles: ['demo'],
    mode: 'solo',
    exports: ['planLiftAndCarry'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const bag = L.createSuitcase(K, root, { name: 'Suitcase' });
      const wp = C.planWalk(fig, { waypoints: [[0, 0], [0, 1.2]], startFrame: 0, endFrame: 72, fps: FPS });
      const plan = C.planLiftAndCarry(fig, wp, { prop: bag, mode: 'one_hand_hang', hand: 0, fps: FPS });
      const end = Math.ceil(plan.duration * FPS);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 8),
        evalFrame: (f) => { plan.apply(f / FPS); },
      };
    },
  },
  {
    id: 'carry_level_cup',
    group: 'walk',
    parts: { demo: 26, default: 26 },
    mode: 'solo',
    exports: ['poseCarryLevelCup'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const cup = L.createCoffeeCupAndSaucer(K, root, { x: 3.0, y: 0.75 }).userData.anchors.cup;
      const wp = C.planWalk(fig, { waypoints: [[0, 0], [0, 1.4]], startFrame: 0, endFrame: 90, fps: FPS });
      const plan = C.planCarry(fig, wp, { prop: cup, mode: 'level_cup', hand: 0, fps: FPS });
      C.poseCarryLevelCup(fig, wp.pose(0), { prop: cup, hand: 0, t: 0, walkPlan: { ...wp, fps: FPS } });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(90, 8),
        evalFrame: (f) => { plan.apply(f / FPS); },
      };
    },
  },
  {
    id: 'handshake',
    group: 'pair',
    parts: { demo: 26 },
    profiles: ['demo'],
    mode: 'pair',
    exports: ['planHandshake', 'poseHandshake'],
    build: (pair, profile) => {
      const { K, root } = makeWorld();
      const rA = { x: 0, y: 0, z: -0.45, yaw: 0 };
      const rB = { x: 0, y: 0, z: 0.45, yaw: PI };
      const figA = makeActor(K, root, pair.a, profile, { name: 'PersonA', ...rA });
      const figB = makeActor(K, root, pair.b, profile, { name: 'PersonB', ...rB });
      const baseA = figA.restPose(rA);
      const baseB = figB.restPose(rB);
      const plan = C.planHandshake(figA, figB, baseA, baseB, { shakes: 2, duration: 2.5 });
      const end = Math.round(plan.duration * FPS);
      C.poseHandshake(figA, figB, baseA, baseB, 0);
      return {
        root,
        figures: [figA, figB],
        frames: sampleFrames(end, 8),
        evalFrame: (f) => { plan.apply(f / FPS); },
      };
    },
  },
  {
    id: 'key_turn',
    group: 'desk',
    parts: { demo: 27 },
    profiles: ['demo'],
    mode: 'solo',
    exports: ['planKeyTurn', 'poseKeyTurn'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const base = fig.restPose({ x: 0, y: 0, z: 0, yaw: 0 });
      const key = C.createKeyProp(K, root);
      const plan = C.planKeyTurn(fig, base, { key, hand: 0 });
      const end = Math.round(plan.duration * FPS);
      C.poseKeyTurn(fig, base, { plan, t: 0 });
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 8),
        evalFrame: (f) => { C.applyKeyTurn(fig, base, { plan, t: f / FPS }); },
      };
    },
  },
  {
    id: 'seat_visit',
    group: 'seat',
    parts: { demo: 27 },
    profiles: ['demo'],
    mode: 'solo',
    exports: ['planSeatVisit'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const chair = L.createStudyChair(K, root, { name: 'Chair' });
      const fig = makeActor(K, root, spec, profile);
      root.updateMatrixWorld(true);
      const plan = C.planSeatVisit(fig, chair, { from: [0, 2.0], to: [0, 2.0], stay: 1.0, way: 'feet_down' });
      const end = Math.ceil(plan.duration * FPS);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 8),
        evalFrame: (f) => { C.applySeatVisit(fig, plan, f / FPS); },
      };
    },
  },
  {
    id: 'jog',
    group: 'walk',
    parts: { demo: 27 },
    profiles: ['demo'],
    mode: 'solo',
    exports: ['planJog', 'poseJog'],
    build: (spec, profile) => {
      const { K, root } = makeWorld();
      const fig = makeActor(K, root, spec, profile);
      const plan = C.planJog(fig, [[0, 0], [0, 4.0]], { speed: 2.7 });
      const end = Math.ceil(plan.duration * FPS);
      return {
        root,
        figures: [fig],
        frames: sampleFrames(end, 8),
        evalFrame: (f) => { C.applyJog(fig, plan, f / FPS); },
      };
    },
  },
]);
