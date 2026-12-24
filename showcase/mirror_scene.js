/**
 * True mirrors for a parallel camera. Frame 0: a man at a table with his back to us, his face in an old table mirror that
 * `aimMirror()` turned for this camera, and a cheval glass that shows the floor before it. Frame 1: the table from close by.
 *
 *   node src/capture/capture_sharded.mjs --scene showcase/mirror_scene.js --stills-only --frames 0,1 --width 1600 --height 1200 --dir out
 */

import * as T from 'three';
import { aimMirror, composeLighting, createAtelier, createDirector, createTheme, daylightMood, evalDaylight } from '../src/core/index.js';
import { createFigure } from '../src/characters/index.js';
import { createChevalOpticalMirror } from '../src/library/index.js';

export const CAMERA = Object.freeze({ target: [0, 0.85, 0], azimuth: 30, elevation: 33, halfHeight: 1.45, distance: 24, near: 0.5, far: 60, ccMatte: 0 });
const TABLE = 0.74;
const SEAT = 0.46;
/** Middle of the face of the seated man, and of the glass on his table. */
export const FACE = Object.freeze([0, 1.23, 0.02]);
export const GLASS = Object.freeze({ at: [-0.03, 1.02, -0.52], size: [0.34, 0.44] });
const BEYOND = Object.freeze(['#6E655A', '#8FA3AE']);

/** Everything but the table mirror's glass, so that it can be built twice. */
export function buildRoom(K, root, { cheval = true } = {}) {
  const wood = K.mat('#6B4A34', 0.6, 0.02);
  const tile = [K.mat('#B9AE9A', 0.8, 0), K.mat('#8C5A48', 0.8, 0)];
  for (let i = -4; i < 4; i++) for (let j = -4; j < 4; j++) K.box(root, tile[(i + j) & 1], (i + 0.5) * 0.4, -0.02, (j + 0.5) * 0.4, 0.4, 0.04, 0.4).name = 'floor';
  K.box(root, wood, 0, TABLE - 0.018, -0.46, 1.0, 0.036, 0.5).name = 'table.top';
  for (const x of [-0.45, 0.45]) for (const z of [-0.66, -0.26]) K.box(root, wood, x, (TABLE - 0.036) / 2, z, 0.05, TABLE - 0.036, 0.05).name = 'table.leg';
  for (const [x, colour] of [[0.3, '#7FA8C9'], [0.38, '#C9A24B'], [0.33, '#8E3026']]) K.cylOn(root, K.mat(colour, 0.4, 0.05), x, TABLE, -0.5 + x * 0.4, 0.026, 0.13 + x * 0.1, 18).name = 'bottle';
  K.boxOn(root, wood, 0, 0, 0.12, 0.42, SEAT, 0.40).name = 'stool';
  const man = createFigure(K, root, { name: 'man', coat: 'shirt', garments: 'continuous', wardrobe: 'slate', hands: 'articulated', height: 1.74, hair: { model: 'sidePart', color: '#3A2C22', age: 48, face: 'moustache', seed: 4 }, shirtMat: K.mat('#6F8792', 0.88, 0) });
  const pose = man.restPose({ x: 0, y: 0, z: 0.10, yaw: Math.PI }, { posture: 'seated', seatHeight: SEAT });
  pose.head.pitch = 0.05;
  man.applyPose(pose);
  if (cheval) createChevalOpticalMirror(K, root, { name: 'cheval', x: -1.15, z: -0.75, yaw: 0.35, age: 0.15, beyond: BEYOND });
  return man;
}

/** The frame and foot of the table mirror; its glass, or the opening for it, faces +Z of the returned group. */
export function buildTableMirror(K, root, { camera = CAMERA, face = FACE } = {}) {
  const { at, size: [w, h] } = GLASS;
  const { yaw, pitch } = aimMirror({ at, target: face, camera });
  const leaf = K.dynamic(root, 'tableMirror', ...at);
  leaf.rotation.order = 'YXZ';
  leaf.rotation.set(pitch, yaw, 0);
  const gilt = K.mat('#8A6A34', 0.42, 0.55);
  for (const s of [-1, 1]) {
    K.box(leaf, gilt, 0, (s * (h + 0.028)) / 2, 0, w + 0.056, 0.028, 0.026).name = 'tableMirror.frame';
    K.box(leaf, gilt, (s * (w + 0.028)) / 2, 0, 0, 0.028, h, 0.026).name = 'tableMirror.frame';
  }
  return { leaf, w, h };
}

/** Adds the glass itself and returns it; list it in `world.mirrors`. */
export function hangGlass(K, { leaf, w, h }, { age = 0.5 } = {}) {
  K.box(leaf, K.mat('#4A3524', 0.8, 0), 0, 0, -0.012, w, h, 0.008).name = 'tableMirror.back';
  const glass = K.mesh(leaf, new T.PlaneGeometry(w, h), K.mat('#8C9AA0', 0.2, 0.6));
  glass.name = 'tableMirror.glass';
  Object.assign(glass.userData, { nxOpen: 'sheet', nxNoBake: true, nxMirror: { normal: [0, 0, 1], age, beyond: BEYOND } });
  return glass;
}

function stage(K, root) {
  const foot = K.mat('#8A6A34', 0.42, 0.55);
  const [x, y, z] = GLASS.at;
  K.boxOn(root, foot, x, TABLE, z - 0.05, 0.2, 0.014, 0.12).name = 'tableMirror.foot';
  K.rod(root, foot, [x, TABLE + 0.01, z - 0.05], [x, y - 0.1, z - 0.045], 0.009, 12).name = 'tableMirror.stem';
}

export function createScene({ width = 1600, height = 1200 } = {}) {
  const theme = createTheme('night_study', { id: 'mirror' });
  const K = createAtelier(theme);
  const day = evalDaylight({ sunElevation: 44, sunAzimuth: 70, cloud: 0, clarity: 0.65 });
  const light = composeLighting(daylightMood(day, { daylightFactor: 1, groundAlbedo: 0.34, label: 'mirror' }), { hemi: { intensity: 2.0 }, key: { intensity: 3.6 }, shadowSpan: 4 });
  const world = (name, build) => {
    const root = new T.Group();
    root.name = name;
    return { name, root, mirrors: build(root), lighting: () => light, update() {} };
  };
  const room = world('mirror_scene', (root) => {
    buildRoom(K, root);
    stage(K, root);
    const glass = hangGlass(K, buildTableMirror(K, root));
    let cheval = null;
    root.traverse((o) => { if (o.name === 'cheval.glass') cheval = o; });
    K.applyShadowDefaults(root);
    return [glass, cheval];
  });
  const segments = [{ world: 'mirror_scene', start: 0, end: 60, shots: [{ type: 'hold', start: 0, end: 60, from: CAMERA, to: CAMERA }] }];
  const director = createDirector({ theme, width, height, fps: 60, worlds: [room], segments, lighting: { softShadows: true } });
  const shot = director.timeline[0].shots[0];
  const { evaluate } = director;
  director.evaluate = (n) => {
    shot.from = shot.to = n === 1 ? { ...CAMERA, target: [0, 1.0, -0.25], halfHeight: 0.52 } : CAMERA;
    return evaluate(0);
  };
  return { director };
}

export const gateExceptions = Object.freeze([
  Object.freeze({
    gate: 'spatial',
    code: 'UNSUPPORTED_LEVITATION',
    id: 'cheval',
    why: 'cheval mirror stands on untagged floor tiles in this mirror reference scene',
  }),
]);
