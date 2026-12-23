/**
 * NEngine Backgammon Demo
 *
 * Two people play three turns of a legal game: dice picked up one after the other, shaken and thrown, checkers moved
 * between thumb and forefinger. One of them is left-handed, so both hands stay in sight.
 */

import { core, characters, library } from '../src/index.js';

const T = core.THREE;
export const BACKGAMMON_DEMO = Object.freeze({ fps: 60, view: Object.freeze({ azimuth: -62, elevation: 34, target: [0, 0.83, 0.02], halfHeight: 0.62 }) });

export function createScene({ theme = 'night_study', width = 1280, height = 720, fps = BACKGAMMON_DEMO.fps, garments = 'continuous', seed = 3, turns = 3, heights = [1.74, 1.64], hands = [0, 1], view = BACKGAMMON_DEMO.view } = {}) {
  const own = core.createTheme(theme, { id: 'backgammon_demo', outline: { color: '#E6E2DA', opacity: 0.24, widthPx1080: 1.6 } });
  const K = core.createAtelier(own);
  const root = new T.Group();
  root.name = 'backgammon_demo';
  const cloth = (color) => K.mat(color, 0.9, 0);
  K.boxOn(root, K.mat('#D8CFC0', 0.95, 0), 0, -0.04, 0, 9, 0.04, 9).name = 'Ground';
  K.boxOn(root, K.mat('#E3D6C0', 0.93, 0), 1.9, 0, 0, 0.2, 3.2, 9).name = 'Wall';
  const tableTop = 0.70;
  library.createSeminarTable(K, root, { name: 'Table', width: 0.95, depth: 0.70, topY: tableTop });
  const set = library.createBackgammonSet(K, root, { name: 'Game', y: tableTop });
  const dress = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', garments };
  const looks = [
    { name: 'Near', height: heights[0], coat: 'waistcoat', coatMat: cloth('#6C7B5E'), shirtMat: cloth('#E9E2D3'), trouserMat: cloth('#4F4A46'), hair: 'short', hairColor: '#8F8A84' },
    { name: 'Far', height: heights[1], coat: 'shirt', shirtMat: cloth('#C9785A'), trouserMat: cloth('#4F5F6E'), hair: 'bun', hairColor: '#4A3A2E' },
  ];
  const players = looks.map((look, i) => {
    const figure = characters.createFigure(K, root, { ...dress, ...look });
    const stool = library.createLectureStool(K, root, { name: `Stool${i}`, seatY: 0.47, x: 0, z: i ? -0.57 : 0.57, yaw: i ? 0 : Math.PI });
    root.updateMatrixWorld(true);
    return { figure, base: characters.poseSitStand(figure, { seat: characters.seatSpecOf(figure, stool), u: 0 }), hand: hands[i] };
  });
  K.applyShadowDefaults(root);
  const plan = characters.planBackgammon({ set, players, game: characters.playBackgammon({ seed, turns }), seed });
  const pose = (t) => plan.apply(t, players.map(({ figure, base }) => characters.poseSeatedIdle(figure, base, t, { loopPeriod: 12, seed: figure.name })));
  const mood = core.daylightMood(core.evalDaylight({ sunElevation: 50, sunAzimuth: -30, cloud: 0.1, clarity: 0.65 }), { daylightFactor: 1, groundAlbedo: 0.34, label: 'day' });
  const light = core.composeLighting(mood, { keyShadow: { intensity: 0.75, angularSize: 0.018 } });
  const cam = { ...view, distance: 9, near: 0.5, far: 20, ccMatte: 0 };
  const frames = Math.floor(plan.duration * fps);
  const world = { name: 'backgammon_demo', root, lighting: () => light, update: ({ frame, tLocal }) => pose(tLocal ?? frame / fps) };
  const director = core.createDirector({ theme: own, width, height, fps, worlds: [world], segments: [{ world: 'backgammon_demo', start: 0, end: frames, shots: [{ type: 'hold', start: 0, end: frames, from: cam, to: cam }] }], lighting: { softShadows: true } });
  return { director, root, players, set, plan, pose, totalFrames: frames, fps };
}

export default createScene;
