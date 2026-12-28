/**
 * NEngine Seat Visit Demo (`seat_visit_scene.js`)
 *
 * A 16-second single-take demonstration of `planSeatVisit()`: a dressed figure with natural
 * anatomical proportions enters a sunlit room, glances toward an upholstered Chesterfield sofa,
 * turns smoothly in front of the seat, lowers onto the plush cushion (live-pressing it via
 * `pressSeat()`), crosses legs during a living seated stay, automatically uncrosses to plant both
 * feet flat under the seat edge, leans forward to rise as the cushion rebounds, and walks away.
 * Frame-pure and seek-safe across all 960 frames at 60 fps.
 */

import * as NEngine from '../src/index.js';
import { planSeatVisit } from '../src/characters/seat_visit.js';

const { core, characters, library } = NEngine;
const T = core.THREE;

export const SEAT_VISIT_DEMO = Object.freeze({
  fps: 60,
  seconds: 16,
  totalFrames: 960,
});

export function createScene({ width = 1280, height = 720, theme: themeName = 'archival_paper', fps = SEAT_VISIT_DEMO.fps } = {}) {
  const theme = core.createTheme(themeName, { id: 'seat_visit_demo' });
  const K = core.createAtelier(theme);
  const root = new T.Group();
  root.name = 'seat_visit_demo';

  // Sunlit drawing-room floor, warm plaster back wall, and low skirting board.
  const floorMat = K.mat('#D4CBB8', 0.92, 0);
  const rugMat = K.mat('#BFB39D', 0.96, 0);
  const wallMat = K.mat('#E9E2D4', 0.95, 0);
  const plinthMat = K.mat('#DCD4C4', 0.90, 0);

  K.box(root, floorMat, 0, -0.046, 0.6, 10, 0.08, 8).name = 'Room.floor';
  K.box(root, rugMat, 0, -0.0045, 0.95, 3.6, 0.003, 2.5).name = 'Room.rug';
  K.box(root, wallMat, 0, 1.55, -0.95, 10, 3.1, 0.12).name = 'Room.wall';
  K.box(root, plinthMat, 0, 0.06, -0.88, 10, 0.12, 0.025).name = 'Room.baseboard';

  // Upholstered Chesterfield sofa placed centrally in front of the plaster wall.
  const sofa = library.createSeating(K, root, 'sofa.chesterfield', {
    name: 'DrawingRoomSofa',
    x: 0,
    y: 0,
    z: 0,
    yaw: 0,
    cover: 'umber',
  });
  root.updateMatrixWorld(true);

  // Dressed natural-proportions visitor with relaxed arms and articulated hands.
  const visitor = characters.createFigure(K, root, {
    name: 'Visitor',
    height: 1.74,
    build: 1.0,
    proportions: 'natural',
    garments: 'continuous',
    coat: 'jacket',
    coatMat: K.mat('#47586A', 0.86, 0),
    trouserMat: K.mat('#3A3734', 0.90, 0),
    shirtMat: K.mat('#EAE3D6', 0.90, 0),
    skin: '#D6A486',
    hair: { model: 'sidePart', color: '#3B2B22' },
    footwear: { kind: 'derby', color: '#3E271A' },
    armPosture: 'relaxed',
    upperBody: 'articulated',
    hands: 'articulated',
  });

  // Plan the complete 16-second visit: enter from screen-left, glance toward sofa, turn smoothly,
  // lower (live-pressing the cushion), cross legs cleanly, uncross, rise (cushion rebounds!), and leave.
  const visitPlan = planSeatVisit(visitor, sofa, {
    from: [-1.04, 1.06],
    to: [0.22, 1.48],
    placeIndex: 1,
    way: 'feet_down',
    stay: 1.85,
    overlap: 0.30,
    pause: 0.14,
    turnPace: 1.0,
    standToSitSeconds: 1.75,
    sitToStandSeconds: 1.62,
    uncrossTake: 1.24,
    pace: 'medium',
    manner: { seed: 17, age: 34, energy: 0.48 },
    changes: [{ at: 0.16, to: { way: 'crossed_knee', side: 'right', hands: 'knee' }, take: 1.24 }],
    fps,
  });

  if (!visitPlan.ok) {
    throw new Error(`seat_visit_scene: planSeatVisit refused: ${visitPlan.reason}`);
  }

  K.applyShadowDefaults(root);

  const totalFrames = SEAT_VISIT_DEMO.totalFrames;
  const poseBuf = characters.createPoseBuffer();

  const evalFrame = (frame) => {
    const t = Math.min(visitPlan.duration, Math.max(0, frame / fps));
    const p = visitPlan.pose(t, poseBuf);
    visitor.applyPose(p);
    visitPlan.pressSeat(t);
    return p;
  };
  evalFrame(0);

  // Compute exact story-beat keyframe indices directly from the planned phase timestamps.
  const ph = Object.fromEntries(visitPlan.phases.map((x) => [x.name, x]));
  const stillFrames = Object.freeze({
    approachGaze: Math.round((ph.approach.start + ph.approach.duration * 0.62) * fps),
    turnBeforeSeat: Math.round((ph.turn.start + ph.turn.turnDur * 0.50) * fps),
    loweringOntoSofa: Math.round((ph.lower.start + ph.lower.standToSitDur * 0.36) * fps),
    seatedLegCrossDent: Math.round((ph.stay.start + Math.min(ph.stay.duration - 0.18, 1.72)) * fps),
    forwardLeanRise: Math.round((ph.rise.start + ph.rise.duration * 0.37) * fps),
    departureWalk: Math.min(totalFrames - 12, Math.round((ph.depart.start + ph.depart.duration * 0.68) * fps)),
  });

  // Crisp 3/4 morning daylight that reveals cushion indentation & rebound shadows clearly.
  const light = core.composeLighting(
    core.daylightMood(core.evalDaylight({ sunElevation: 38, sunAzimuth: 42, cloud: 0.10, clarity: 0.78 }), {
      daylightFactor: 1,
      groundAlbedo: 0.34,
      label: 'drawing_room',
    }),
    { hemi: { intensity: 1.45 }, key: { intensity: 3.4 }, shadowSpan: 7.5 },
  );

  const world = {
    name: root.name,
    root,
    lighting: () => light,
    update({ frame }) {
      evalFrame(frame);
    },
  };

  // Calm 3/4 angle from screen-right so approach gaze, 33-deg lowering lean, crossed legs +
  // sofa cushion bowl, 38-deg rising lean, and departure walk with rebounded cushion all read clearly.
  const fromCam = {
    target: [0.0, 0.78, 0.52],
    halfHeight: 1.24,
    azimuth: 38,
    elevation: 16,
    distance: 10.5,
    near: 0.5,
    far: 40,
    ccMatte: 0,
  };
  const toCam = {
    ...fromCam,
    azimuth: 24,
  };

  const segment = {
    world: root.name,
    start: 0,
    end: totalFrames,
    shots: [{ type: 'dolly', start: 0, end: totalFrames, from: fromCam, to: toCam, ease: 'sine' }],
  };

  const director = core.createDirector({
    theme,
    width,
    height,
    fps,
    worlds: [world],
    segments: [segment],
    lighting: { softShadows: true },
  });

  return {
    director,
    root,
    figures: { Visitor: visitor },
    visitor,
    sofa,
    visitPlan,
    stillFrames,
    evalFrame,
    totalFrames,
    fps,
    modules: { K },
  };
}

export default createScene;
