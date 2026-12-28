/**
 * NEngine Dustpan Sweeping Showcase Scene
 *
 * Demonstrates both authentic dustpan sweeping modes in a sunlit workshop courtyard:
 *   - Crouch mode (left figure): staggered crouch with rear heel lift, short rubber-lipped hand
 *     dustpan flush on y = 0, crisp hand-brush strokes + last-line pullback, level rise, foot-by-foot
 *     turn to a hollow waste bin, and clean pouring tilt emptying all litter inside the bin.
 *   - Long-handle mode (right figure): upright lobby dustpan grounded flush on y = 0 in the left
 *     hand, fitted straw broom in the right hand sweeping litter over the lip, level lift, turn,
 *     and clean bin emptying.
 */

import { core, characters, library } from '../src/index.js';
import {
  createHandDustpan,
  createHandBrush,
  createWasteBin,
  planDustpanSweep,
  auditDustpanSweep,
} from '../src/characters/dustpan_work.js';

const T = core.THREE;

export const DUSTPAN_DEMO = Object.freeze({
  fps: 60,
  seconds: 18,
  stillFrames: Object.freeze({
    crouchSweep: 212,
    capturedInPan: 525,
    longHandleSweep: 675,
    binEmptyPour: 878,
  }),
});

export function createScene({
  theme = 'night_study',
  width = 1920,
  height = 1080,
  fps = DUSTPAN_DEMO.fps,
  garments = 'continuous',
} = {}) {
  const own = core.createTheme(theme, {
    id: 'dustpan_demo',
    outline: { color: '#E6E2DA', opacity: 0.22, widthPx1080: 1.5 },
  });
  const K = core.createAtelier(own);
  const root = new T.Group();
  root.name = 'dustpan_demo';

  const cloth = (color) => K.mat(color, 0.90, 0);

  // Sunlit workshop courtyard floor (top flush at y = 0) & warm stone/plaster backdrop.
  K.boxOn(root, K.mat('#D8CFC0', 0.94, 0), 0, -0.05, 0, 10, 0.05, 8).name = 'Floor';
  K.boxOn(root, K.mat('#E6DCCB', 0.93, 0), 0, 0, -1.55, 10, 3.6, 0.22).name = 'BackWall';
  K.boxOn(root, K.mat('#C2B5A2', 0.92, 0), 0, 0, -1.43, 10, 0.16, 0.05).name = 'Baseboard';
  // Subtle floor seam accent strips strictly below y = 0 (never proud of floor datum).
  for (const sx of [-2.4, -0.05, 2.4]) {
    K.boxOn(root, K.mat('#C8BEAE', 0.95, 0), sx, -0.001, 0.3, 0.02, 0.001, 5.2).name = `FloorJoint_${sx}`;
  }

  // ── Figure 1: Crouch Mode (left station) ──────────────────────────────────
  const crouchBasePos = { x: -1.70, y: 0, z: 0.0, yaw: 0.20 };
  const crouchFig = characters.createFigure(K, root, {
    name: 'CrouchSweeper',
    height: 1.72,
    build: 1.00,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
    garments,
    coat: 'shirt',
    apron: true,
    shirtMat: cloth('#7D97A8'),
    trouserMat: cloth('#4D453F'),
    apronMat: cloth('#A85B3C'),
    hair: 'bun',
    hairColor: '#423328',
  });
  const crouchBase = crouchFig.restPose(crouchBasePos);
  crouchFig.applyPose(crouchBase);

  const sA = crouchFig.dims.scale;
  const yawA = crouchBase.root.yaw;
  const toStageA = (lx, lz) => [
    crouchBase.root.x + lx * Math.cos(yawA) + lz * Math.sin(yawA),
    crouchBase.root.z - lx * Math.sin(yawA) + lz * Math.cos(yawA),
  ];

  const [binAX, binAZ] = toStageA(0.68 * sA, 0.18 * sA);
  const crouchBin = createWasteBin(K, root, {
    name: 'CrouchBin',
    x: binAX,
    y: 0,
    z: binAZ,
    height: 0.40,
    bodyMat: K.mat('#525C64', 0.52, 0.35),
    rimMat: K.mat('#353B40', 0.44, 0.42),
  });
  const handPan = createHandDustpan(K, root, {
    name: 'HandDustpan',
    panMat: K.mat('#476777', 0.44, 0.30),
    lipMat: K.mat('#23262A', 0.90, 0.03),
  });
  const handBrush = createHandBrush(K, root, { name: 'HandBrush' });
  const workZA = 0.455 * sA;
  const [a0, a1] = [toStageA(-0.20 * sA, workZA - 0.055 * sA), toStageA(0.015 * sA, workZA + 0.055 * sA)];
  const crouchLitter = library.createLitter(K, root, {
    name: 'CrouchLeaves',
    count: 34,
    area: [Math.min(a0[0], a1[0]), Math.min(a0[1], a1[1]), Math.max(a0[0], a1[0]), Math.max(a0[1], a1[1])],
    size: 0.038,
    colors: ['#B27437', '#8F562A', '#CE9644', '#6E5534'],
  });

  const crouchPlan = planDustpanSweep(crouchFig, crouchBase, {
    mode: 'crouch',
    dustpan: handPan,
    broom: handBrush,
    bin: crouchBin,
    litter: crouchLitter,
    strokes: 4,
    seed: 107,
  });

  // ── Figure 2: Long-Handle Lobby Mode (right station) ──────────────────────
  const lobbyBasePos = { x: 1.75, y: 0, z: -0.05, yaw: -0.18 };
  const lobbyFig = characters.createFigure(K, root, {
    name: 'LobbySweeper',
    height: 1.76,
    build: 1.02,
    upperBody: 'articulated',
    hands: 'articulated',
    armPosture: 'relaxed',
    garments,
    coat: 'jacket',
    coatMat: cloth('#5E7065'),
    shirtMat: cloth('#DDD5C7'),
    trouserMat: cloth('#48433E'),
    hair: 'parted',
    hairColor: '#3A302A',
  });
  const lobbyBase = lobbyFig.restPose(lobbyBasePos);
  lobbyFig.applyPose(lobbyBase);

  const sB = lobbyFig.dims.scale;
  const yawB = lobbyBase.root.yaw;
  const toStageB = (lx, lz) => [
    lobbyBase.root.x + lx * Math.cos(yawB) + lz * Math.sin(yawB),
    lobbyBase.root.z - lx * Math.sin(yawB) + lz * Math.cos(yawB),
  ];

  const [binBX, binBZ] = toStageB(0.68 * sB, 0.18 * sB);
  const lobbyBin = createWasteBin(K, root, {
    name: 'LobbyBin',
    x: binBX,
    y: 0,
    z: binBZ,
    height: 0.36,
    bodyMat: K.mat('#585E5A', 0.54, 0.32),
    rimMat: K.mat('#383C3A', 0.44, 0.40),
  });
  const lobbyPan = library.createDustpan(K, root, {
    name: 'LobbyDustpan',
    stick: library.fitDustpan(1.76),
    panMat: K.mat('#687882', 0.45, 0.35),
  });
  const lobbyBroom = library.createBroom(K, root, {
    name: 'LobbyBroom',
    length: library.fitBroom(1.76),
  });
  const workZB = 0.495 * sB;
  const [b0, b1] = [toStageB(-0.20 * sB, workZB - 0.055 * sB), toStageB(0.025 * sB, workZB + 0.055 * sB)];
  const lobbyLitter = library.createLitter(K, root, {
    name: 'LobbyLeaves',
    count: 34,
    area: [Math.min(b0[0], b1[0]), Math.min(b0[1], b1[1]), Math.max(b0[0], b1[0]), Math.max(b0[1], b1[1])],
    size: 0.042,
    colors: ['#AD7034', '#86502A', '#CA9042', '#735B3A'],
  });

  const lobbyPlan = planDustpanSweep(lobbyFig, lobbyBase, {
    mode: 'long_handle',
    dustpan: lobbyPan,
    broom: lobbyBroom,
    bin: lobbyBin,
    litter: lobbyLitter,
    strokes: 4,
    seed: 211,
  });

  K.applyShadowDefaults(root);

  // Offset lobby plan so it is actively sweeping at Shot 3 (`t ~ 11.25 s`, frame 675).
  const lobbyOffset = 8.4;
  function pose(t) {
    crouchPlan.apply(Math.min(Math.max(0, t), crouchPlan.duration));
    const tl = Math.min(Math.max(0, t - lobbyOffset), lobbyPlan.duration);
    lobbyPlan.apply(tl);
  }

  const mood = core.daylightMood(
    core.evalDaylight({ sunElevation: 48, sunAzimuth: -44, cloud: 0.08, clarity: 0.72 }),
    { daylightFactor: 1, groundAlbedo: 0.36, label: 'day' },
  );
  const light = core.composeLighting(mood, { keyShadow: { intensity: 0.85, angularSize: 0.016 } });

  // Four dedicated camera framings showcasing all key moments cleanly at 1920x1080.
  const camCrouchSweep = {
    azimuth: -28,
    elevation: 20,
    target: [crouchBasePos.x + 0.08, 0.46, crouchBasePos.z + 0.34],
    halfHeight: 0.72,
    distance: 7.5,
    near: 0.4,
    far: 20,
    ccMatte: 0,
  };
  const camCapturedPan = {
    azimuth: 20,
    elevation: 20,
    target: [crouchBasePos.x + 0.14, 0.90, crouchBasePos.z + 0.24],
    halfHeight: 1.04,
    distance: 7.5,
    near: 0.4,
    far: 20,
    ccMatte: 0,
  };
  const camLongHandle = {
    azimuth: -24,
    elevation: 16,
    target: [lobbyBasePos.x + 0.02, 0.88, lobbyBasePos.z + 0.30],
    halfHeight: 1.06,
    distance: 8.5,
    near: 0.4,
    far: 20,
    ccMatte: 0,
  };
  const camBinPour = {
    azimuth: 34,
    elevation: 22,
    target: [0.5 * (crouchBasePos.x + binAX) + 0.06, 0.88, 0.5 * (crouchBasePos.z + binAZ) + 0.04],
    halfHeight: 1.02,
    distance: 7.8,
    near: 0.4,
    far: 20,
    ccMatte: 0,
  };

  const frames = DUSTPAN_DEMO.seconds * fps;
  const world = {
    name: 'dustpan_demo',
    root,
    lighting: () => light,
    update: ({ frame, tLocal }) => pose(tLocal ?? frame / fps),
  };
  const director = core.createDirector({
    theme: own,
    width,
    height,
    fps,
    worlds: [world],
    segments: [{
      world: 'dustpan_demo',
      start: 0,
      end: frames,
      shots: [
        { type: 'hold', start: 0, end: 360, from: camCrouchSweep, to: camCrouchSweep },
        { type: 'hold', start: 360, end: 540, from: camCapturedPan, to: camCapturedPan },
        { type: 'hold', start: 540, end: 810, from: camLongHandle, to: camLongHandle },
        { type: 'hold', start: 810, end: frames, from: camBinPour, to: camBinPour },
      ],
    }],
    lighting: { softShadows: true },
  });

  return {
    director,
    root,
    figures: [crouchFig, lobbyFig],
    crouchFig,
    lobbyFig,
    crouchPlan,
    lobbyPlan,
    handPan,
    handBrush,
    crouchBin,
    crouchLitter,
    lobbyPan,
    lobbyBroom,
    lobbyBin,
    lobbyLitter,
    pose,
    totalFrames: frames,
    fps,
  };
}

export const sceneGates = (built) => [
  Object.freeze({
    name: 'dustpan_crouch',
    needs: Object.freeze(['frames']),
    reads: 'bones',
    applies(input) {
      return input.frames.length >= 2 ? true : 'single frame';
    },
    run: (input) => auditDustpanSweep(built.crouchFig, built.crouchPlan, {
      fps: input.fps,
      from: 0,
      to: built.crouchPlan.duration,
      observe: (t) => { input.pose(() => built.crouchPlan.apply(t)); },
    }),
  }),
  Object.freeze({
    name: 'dustpan_long_handle',
    needs: Object.freeze(['frames']),
    reads: 'bones',
    applies(input) {
      return input.frames.length >= 2 ? true : 'single frame';
    },
    run: (input) => auditDustpanSweep(built.lobbyFig, built.lobbyPlan, {
      fps: input.fps,
      from: 0,
      to: built.lobbyPlan.duration,
      observe: (t) => { input.pose(() => built.lobbyPlan.apply(t)); },
    }),
  }),
];

export default createScene;
