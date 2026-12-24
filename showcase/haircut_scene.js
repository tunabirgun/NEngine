/**
 * NEngine Haircut Demo
 *
 * Somebody has the back of the head cut, scissors over comb: up along the head, off, and on beside it.
 */

import { core, characters, library } from '../src/index.js';

const T = core.THREE;
export const HAIRCUT_DEMO = Object.freeze({ fps: 60, view: Object.freeze({ azimuth: 146, elevation: 17, target: [-0.13, 1.16, -0.12], halfHeight: 0.60 }) });

export function createScene({ theme = 'night_study', width = 1280, height = 720, fps = HAIRCUT_DEMO.fps, garments = 'continuous', heights = [1.76, 1.70], hair = 'short', seat = 0.56, phi = 168, count = 6, seed = 2, view = HAIRCUT_DEMO.view } = {}) {
  const own = core.createTheme(theme, { id: 'haircut_demo', outline: { color: '#E6E2DA', opacity: 0.24, widthPx1080: 1.6 } });
  const K = core.createAtelier(own);
  const root = new T.Group();
  root.name = 'haircut_demo';
  const cloth = (color) => K.mat(color, 0.9, 0);
  K.boxOn(root, K.mat('#C9C3B4', 0.95, 0), 0, -0.04, 0, 9, 0.04, 9).name = 'Ground';
  K.boxOn(root, K.mat('#E3D6C0', 0.93, 0), 0, 0, 1.9, 9, 3.2, 0.2).name = 'Wall';
  const dress = { upperBody: 'articulated', hands: 'articulated', armPosture: 'relaxed', garments };
  const barber = characters.createFigure(K, root, { ...dress, name: 'Barber', height: heights[0], coat: 'waistcoat', coatMat: cloth('#7B4A3C'), shirtMat: cloth('#E9E2D3'), trouserMat: cloth('#4F4A46'), hair: 'swept', hairColor: '#8F8A84' });
  const client = characters.createFigure(K, root, { ...dress, name: 'Client', height: heights[1], coat: 'shirt', shirtMat: cloth('#6F8FA0'), trouserMat: cloth('#5B6472'), hair, hairColor: '#3A2A20' });
  const stool = library.createLectureStool(K, root, { name: 'Stool', seatY: seat });
  root.updateMatrixWorld(true);
  const sitting = characters.poseSitStand(client, { seat: characters.seatSpecOf(client, stool), u: 0 });
  const scissors = library.createHairScissors(K, root, { name: 'Scissors' });
  const comb = library.createComb(K, root, { name: 'Comb' });
  K.applyShadowDefaults(root);
  const plan = characters.planHaircut({ barber: { figure: barber }, client: { figure: client, base: sitting }, scissors, comb, phi, count, seed });
  const pose = (t) => plan.apply(t, { client: characters.poseSeatedIdle(client, sitting, t, { loopPeriod: 12, seed: 'Client' }) });
  const mood = core.daylightMood(core.evalDaylight({ sunElevation: 48, sunAzimuth: 165, cloud: 0.1, clarity: 0.65 }), { daylightFactor: 1, groundAlbedo: 0.34, label: 'day' });
  const light = core.composeLighting(mood, { keyShadow: { intensity: 0.75, angularSize: 0.018 } });
  const cam = { ...view, distance: 9, near: 0.5, far: 20, ccMatte: 0 };
  const frames = Math.floor(plan.duration * fps);
  const world = { name: 'haircut_demo', root, lighting: () => light, update: ({ frame, tLocal }) => pose(tLocal ?? frame / fps) };
  const director = core.createDirector({ theme: own, width, height, fps, worlds: [world], segments: [{ world: 'haircut_demo', start: 0, end: frames, shots: [{ type: 'hold', start: 0, end: frames, from: cam, to: cam }] }], lighting: { softShadows: true } });
  return { director, root, barber, client, sitting, scissors, comb, plan, pose, totalFrames: frames, fps };
}

export const gateExceptions = Object.freeze([
  Object.freeze({
    gate: 'arms',
    code: 'ELBOW_ABDUCTION',
    id: 'Barber.right',
    most: 65,
    why: 'raised barber cutting arm reaches ~64 deg abduction while holding scissors over comb',
  }),
]);

export const sceneGates = (built) => [
  Object.freeze({
    name: 'haircut',
    needs: Object.freeze(['frames']),
    reads: 'bones',
    applies(input) {
      if (input.frames.length < 2) return 'single frame';
      const from = input.frames[0] / input.fps;
      const to = input.frames[input.frames.length - 1] / input.fps;
      const hasSnip = built.plan.strokes.some((s) => s.snips.some((sn) => sn >= from && sn <= to));
      return hasSnip ? true : 'no planned scissor snip in frame range';
    },
    run: (input) => characters.auditHaircut(built.plan, {
      fps: input.fps,
      from: input.frames[0] / input.fps,
      to: input.frames[input.frames.length - 1] / input.fps,
      observe: (t) => { input.pose(() => built.pose(t)); },
    }),
  }),
];

export default createScene;
