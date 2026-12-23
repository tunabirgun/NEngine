/**
 * Sheet of all hair: every cut and scarf, the face hair, and examples of age, density and colour, each seen from the
 * front, the side and the back. Frame n shows row n with four heads; `HAIR_SHEET` holds their names in order.
 *
 *   node src/capture/capture_sharded.mjs --scene showcase/hair_sheet.js --stills-only --frames 0,1,2 --width 3840 --height 400 --dir out
 */

import * as T from 'three';
import { composeLighting, createAtelier, createDirector, createTheme, daylightMood, evalDaylight } from '../src/core/index.js';
import { FACE_HAIR, HAIR_EXAMPLES, createFigure, dressHair } from '../src/characters/index.js';

const VIEWS = [0, 90, 180];
const PER_ROW = 4;
const CELL = 0.40;
const GROUP = 0.10;
const APART = 3; // rows stand far apart, so no figure reaches into the next one

export const HAIR_SHEET = Object.freeze({
  ...HAIR_EXAMPLES,
  'fade, skin sides': { ...HAIR_EXAMPLES.fade, skinSides: true },
  'bob, fringe': { model: 'bob', fringe: true, color: '#2E2320', length: 0.86, seed: 18 },
  ...Object.fromEntries(Object.keys(FACE_HAIR).map((face) => [face, { model: 'crop', color: '#3B2C22', seed: 31, face }])),
  'long, brushed back': { model: 'brushedBack', length: 1.9, receding: true, color: '#8B857C', grey: 0.5, face: 'goatee', seed: 9 },
  'curly, full': { model: 'curly', volume: 1.5, short: false, line: 'woman', color: '#2B1E18', seed: 33 },
  ...Object.fromEntries([30, 50, 65, 80].map((age) => [`age ${age}`, { model: 'sidePart', color: '#4A382B', age, face: 'moustache', seed: 34 }])),
  ...Object.fromEntries([1.3, 1, 0.75, 0.5].map((density) => [`density ${density}`, { model: 'pinned', color: '#4B382C', density, seed: 35 }])),
  'fair': { model: 'shoulder', color: '#B58E5E', tips: '#D3B583', seed: 36 },
  'red': { model: 'plait', color: '#8A4322', seed: 37 },
  'dyed, grey roots': { model: 'bob', color: '#5A3324', roots: '#AFA9A0', seed: 38 },
  'striped scarf': { model: 'scarfNape', color: '#2A1F1A', scarf: { ground: '#D9CFBC', print: '#5C6F86', border: '#5C6F86', motif: 'stripe', strength: 1 }, seed: 39 },
});

export function createScene({ width = 3840, height = 400 } = {}) {
  const theme = createTheme('night_study', { id: 'hair_sheet', outline: { color: '#E6E2DA', opacity: 0.24, widthPx1080: 1.85 } });
  const K = createAtelier(theme);
  const root = new T.Group();
  root.name = 'hair_sheet';
  const cloth = K.mat('#7E8C92', 0.88, 0.01);
  const legs = K.mat('#47423E', 0.88, 0.01);
  const span = PER_ROW * (VIEWS.length * CELL + GROUP) - GROUP;
  Object.entries(HAIR_SHEET).forEach(([name, spec], n) => VIEWS.forEach((view, k) => {
    const cell = K.anchor(root, `${name}.${view}`, (n % PER_ROW) * (VIEWS.length * CELL + GROUP) + (k + 0.5) * CELL - span / 2, -Math.floor(n / PER_ROW) * APART - 1.62, 0);
    const f = createFigure(K, cell, { name: `${name}.${view}`, height: 1.768, hair: 'bald', coat: 'shirt', garments: 'continuous', shirtMat: cloth, trouserMat: legs, ...spec.figure });
    if (f.hat) {
      // Pulled down over the brow and tilted, as a flat cap is worn
      f.hat.position.set(0, 0.100, -0.010);
      f.hat.rotation.x = -0.16;
      f.hat.scale.set(0.95, 1, 0.92);
    }
    dressHair(K, f, spec);
    f.applyPose(f.restPose({ x: 0, y: 0, z: 0, yaw: (-view * Math.PI) / 180 }));
    K.applyShadowDefaults(cell);
  }));
  const day = evalDaylight({ sunElevation: 42, sunAzimuth: 32, cloud: 0, clarity: 0.65 });
  const light = composeLighting(daylightMood(day, { daylightFactor: 1, groundAlbedo: 0.34, label: 'hair' }), { hemi: { intensity: 2.0 }, key: { intensity: 4.4 }, shadowSpan: 4 });
  const cam = { target: [0, 0, 0], halfHeight: (span * height) / width / 2, azimuth: 0, elevation: 6, distance: 24, near: 0.5, far: 60, ccMatte: 0 };
  const world = { name: root.name, root, lighting: () => light, update() {} };
  const segment = { world: root.name, start: 0, end: 60, shots: [{ type: 'hold', start: 0, end: 60, from: cam, to: cam }] };
  const director = createDirector({ theme, width, height, fps: 60, worlds: [world], segments: [segment], lighting: { softShadows: true } });
  const shot = director.timeline[0].shots[0];
  const { evaluate } = director;
  director.evaluate = (row) => {
    shot.from = shot.to = { ...cam, target: [0, -row * APART - 0.02, 0] };
    return evaluate(0);
  };
  return { director };
}
