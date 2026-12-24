/**
 * NEngine Ball Play Demo
 *
 * Three people pass a football round: stopped under the sole, rolled a little, played on with the inside of the foot,
 * once chipped so that it bounces.
 */

import { core, characters, library } from '../src/index.js';

const T = core.THREE;
export const BALL_PLAY_DEMO = Object.freeze({ fps: 60, view: Object.freeze({ azimuth: 20, elevation: 19, target: [-0.05, 0.92, 0.30], halfHeight: 1.36 }) });

export function createScene({ theme = 'night_study', width = 1280, height = 720, fps = BALL_PLAY_DEMO.fps, garments = 'continuous', heights = [1.72, 1.46, 1.62], feet = [0, 0, 1], view = BALL_PLAY_DEMO.view, passes = null, seed = 4 } = {}) {
  const own = core.createTheme(theme, { id: 'ball_play_demo', outline: { color: '#E6E2DA', opacity: 0.24, widthPx1080: 1.6 } });
  const K = core.createAtelier(own);
  const root = new T.Group();
  root.name = 'ball_play_demo';
  const cloth = (color) => K.mat(color, 0.9, 0);
  K.boxOn(root, K.mat('#C9C3B4', 0.95, 0), 0, -0.04, 0, 12, 0.04, 10).name = 'Ground';
  K.boxOn(root, K.mat('#E3D6C0', 0.93, 0), 0, 0, -2.6, 12, 3.2, 0.2).name = 'Wall';
  const dress = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', garments };
  const looks = [
    { name: 'Left', coat: 'shirt', shirtMat: cloth('#5F8794'), trouserMat: cloth('#4F4A46'), hair: 'short', hairColor: '#3A322C' },
    { name: 'Back', coat: 'shirt', shirtMat: cloth('#D0A24A'), trouserMat: cloth('#5B6472'), hair: 'bun', hairColor: '#5A3E2B' },
    { name: 'Right', coat: 'shirt', shirtMat: cloth('#B9624A'), trouserMat: cloth('#6A5F54'), hair: 'swept', hairColor: '#2E241D' },
  ];
  const R = 1.72;
  const players = looks.map((look, i) => {
    const a = -2.45 + (2 * Math.PI * i) / 3; // an even triangle, one of them half turned away
    const [x, z] = [R * Math.sin(a), R * Math.cos(a) + 0.35];
    return { figure: characters.createFigure(K, root, { ...dress, ...look, height: heights[i] }), x, z, yaw: Math.atan2(-x, 0.35 - z), foot: feet[i] };
  });
  const ball = library.createFootball(K, root, { name: 'Ball' });
  K.applyShadowDefaults(root);
  root.updateMatrixWorld(true);
  const plan = characters.planBallPlay({ ball, players, seed, passes: passes ?? [{ to: 1, hold: 1.5 }, { to: 2, hold: 2.3 }, { to: 0, kind: 'chip', hold: 1.5 }, { to: 2, hold: 2.2 }, { to: 1, hold: 1.4 }, { to: 0, hold: 1.7 }] });
  const pose = (t) => plan.apply(t);
  const mood = core.daylightMood(core.evalDaylight({ sunElevation: 50, sunAzimuth: -40, cloud: 0.1, clarity: 0.65 }), { daylightFactor: 1, groundAlbedo: 0.34, label: 'day' });
  const light = core.composeLighting(mood, { keyShadow: { intensity: 0.75, angularSize: 0.018 } });
  const cam = { ...view, distance: 10, near: 0.5, far: 24, ccMatte: 0 };
  const frames = Math.floor(plan.duration * fps);
  const world = { name: 'ball_play_demo', root, lighting: () => light, update: ({ frame, tLocal }) => pose(tLocal ?? frame / fps) };
  const director = core.createDirector({ theme: own, width, height, fps, worlds: [world], segments: [{ world: 'ball_play_demo', start: 0, end: frames, shots: [{ type: 'hold', start: 0, end: frames, from: cam, to: cam }] }], lighting: { softShadows: true } });
  return { director, root, players, ball, plan, pose, totalFrames: frames, fps };
}

export const gateExceptions = Object.freeze([
  Object.freeze({
    gate: 'appearances',
    code: 'PART_JUMPS_IN_VIEW',
    id: 'Back.Back.trouser',
    most: 0.008,
    why: 'legs press deeply for one step near frame 1155; the stiff shell hid it, hanging cloth does not',
  }),
]);

export const sceneGates = (built) => [
  Object.freeze({
    name: 'ball_play',
    needs: Object.freeze(['frames']),
    reads: 'bones',
    applies(input) {
      if (input.frames.length < 2) return 'single frame';
      const from = input.frames[0] / input.fps;
      const to = input.frames[input.frames.length - 1] / input.fps;
      const hasPass = built.plan.flights.some((fl) => fl.t0 >= from && fl.t1 <= to);
      return hasPass ? true : 'no planned ball pass in frame range';
    },
    run: (input) => characters.auditBallPlay(built.plan, {
      fps: input.fps,
      from: input.frames[0] / input.fps,
      to: input.frames[input.frames.length - 1] / input.fps,
      observe: (t) => { input.pose(() => built.pose(t)); },
    }),
  }),
];

export default createScene;
