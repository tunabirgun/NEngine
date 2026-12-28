/**
 * NEngine Ways of Sitting Demo (`sitting_scene.js`)
 *
 * A waiting room: six people on six chairs, no two neighbours alike. `seatRoom()` picks the ways
 * for the occasion and plans staggered, unhurried seated posture shifts that close cleanly on the
 * loop, while `poseSeatedIdle()` layers quiet breathing and gaze micro-motion. Frame-pure and loop-closed.
 */

import * as NEngine from '../src/index.js';

const { core, characters, library } = NEngine;
const T = core.THREE;

export const SITTING_DEMO = Object.freeze({ fps: 60, seconds: 10, totalFrames: 600 });

const CAST = Object.freeze([
  { name: 'Ada', seatId: 'chair.klismos', height: 1.64, coat: 'jacket', coatHex: '#5E6B5A', trouserHex: '#434C56', hair: 'bun', hairColor: '#4A3326', skin: '#D9A98A', x: -2.15, z: 0.02, yaw: 0.10 },
  { name: 'Ben', seatId: 'chair.bentwood_cafe', height: 1.84, coat: 'shirt', coatHex: '#C7BFA9', trouserHex: '#3B4859', hair: 'short', hairColor: '#2E2622', skin: '#8A5A42', x: -1.30, z: 0.0, yaw: 0.04 },
  { name: 'Cleo', seatId: 'chair.bentwood_cafe', height: 1.72, coat: 'overcoat', coatHex: '#8E7358', trouserHex: '#3A3A3E', hair: 'bob', hairColor: '#7A4A2C', skin: '#E2B79A', x: -0.45, z: 0.0, yaw: 0.02 },
  { name: 'Dina', seatId: 'chair.klismos', height: 1.58, coat: 'jacket', coatHex: '#7D4F4A', trouserHex: '#4D5563', hair: 'ponytail', hairColor: '#1F1A18', skin: '#B98463', x: 0.42, z: 0.0, yaw: -0.02 },
  { name: 'Eli', seatId: 'chair.bentwood_cafe', height: 1.78, coat: 'shirt', coatHex: '#7F98A0', trouserHex: '#4B443D', hair: 'swept', hairColor: '#9A948C', skin: '#D3A083', x: 1.28, z: 0.0, yaw: -0.05 },
  { name: 'Faye', seatId: 'chair.klismos', height: 1.70, coat: 'jacket', coatHex: '#495A72', trouserHex: '#3C3F46', hair: 'medium', hairColor: '#5A3A28', skin: '#C08F70', x: 2.15, z: 0.02, yaw: -0.12 },
]);

export function createScene({ width = 1280, height = 720, theme: themeName = 'archival_paper' } = {}) {
  const theme = core.createTheme(themeName, { id: 'waiting_room' });
  const K = core.createAtelier(theme);
  const root = new T.Group();
  root.name = 'waiting_room';

  const groundMat = K.mat('#CFC7B8', 0.94, 0);
  const plinthMat = K.mat('#DFD8CA', 0.92, 0);
  const wallMat = K.mat('#E6DFD2', 0.95, 0);
  K.box(root, groundMat, 0, -0.045, 0, 12, 0.08, 8);
  K.box(root, wallMat, 0, 1.35, -0.72, 12, 2.7, 0.12);
  K.box(root, plinthMat, 0, 0.05, -0.65, 12, 0.10, 0.02);

  const figures = {};
  const seats = {};
  const people = {};

  for (let i = 0; i < CAST.length; i++) {
    const c = CAST[i];
    const seat = library.createSeating(K, root, c.seatId, { x: c.x, z: c.z, yaw: c.yaw });
    root.updateMatrixWorld(true);
    const fig = characters.createFigure(K, root, {
      name: c.name,
      height: c.height,
      garments: 'continuous',
      coat: c.coat,
      coatMat: K.mat(c.coatHex, 0.88, 0),
      trouserMat: K.mat(c.trouserHex, 0.90, 0),
      shirtMat: K.mat(c.coat === 'shirt' ? c.coatHex : '#E9E3D6', 0.9, 0),
      hair: c.hair,
      hairColor: c.hairColor,
      skin: c.skin,
      armPosture: 'relaxed',
      upperBody: 'articulated',
      hands: 'articulated',
    });
    figures[c.name] = fig;
    seats[c.name] = seat;
    people[c.name] = { figure: fig, seat };
  }
  const plans = characters.seatRoom(people, {
    occasion: 'waiting',
    seed: 5,
    duration: SITTING_DEMO.seconds,
    loop: true,
    weightShifts: true,
  });

  K.applyShadowDefaults(root);

  const evalPoses = (frame) => {
    const t = frame / SITTING_DEMO.fps;
    const out = {};
    for (let i = 0; i < CAST.length; i++) {
      const c = CAST[i];
      const fig = figures[c.name];
      const p = plans[c.name].pose(t);
      fig.applyPose(p);
      out[c.name] = p;
    }
    return out;
  };
  evalPoses(0);

  const light = core.composeLighting(
    core.daylightMood(core.evalDaylight({ sunElevation: 44, sunAzimuth: 32, cloud: 0.14, clarity: 0.72 }), {
      daylightFactor: 1,
      groundAlbedo: 0.36,
      label: 'terrace',
    }),
    { hemi: { intensity: 1.65 }, key: { intensity: 3.3 }, shadowSpan: 10 },
  );

  const world = { name: root.name, root, lighting: () => light, update() {} };
  const fromCam = { target: [0.0, 0.66, 0.1], halfHeight: 1.52, azimuth: 12, elevation: 22, distance: 18, near: 0.5, far: 60, ccMatte: 0 };
  const toCam = { ...fromCam, azimuth: -4 };
  const segment = {
    world: root.name,
    start: 0,
    end: SITTING_DEMO.totalFrames,
    shots: [{ type: 'dolly', start: 0, end: SITTING_DEMO.totalFrames, from: fromCam, to: toCam, ease: 'sine' }],
  };

  const director = core.createDirector({
    theme,
    width,
    height,
    fps: SITTING_DEMO.fps,
    worlds: [world],
    segments: [segment],
    lighting: { softShadows: true },
  });
  const baseEval = director.evaluate;
  director.evaluate = (frame) => {
    evalPoses(frame);
    return baseEval(frame);
  };

  return { director, root, figures, plans, seats, evalPoses, modules: { K } };
}
