/**
 * Sheet of all footwear: every kind as a pair on the ground from the side, the front and three quarters, and worn, standing
 * and on the toes. Frame n shows row n; `FOOTWEAR_SHEET` holds the rows in order.
 *
 *   node src/capture/capture_sharded.mjs --scene showcase/footwear_sheet.js --stills-only --frames 0,1,2 --width 2400 --height 560 --dir out
 */

import * as T from 'three';
import { composeLighting, createAtelier, createDirector, createTheme, daylightMood, evalDaylight } from '../src/core/index.js';
import { createFigure } from '../src/characters/index.js';
import { FOOTWEAR_KINDS, createFootwearPair } from '../src/library/index.js';

const COLORS = { oxford: '#1E1B1A', derby: '#5A3420', loafer: '#6B2A22', monk: '#7A5430', workBoot: '#8A5A34', chelsea: '#22201F', longBoot: '#2B2322', pump: '#7C1F24', strapShoe: '#2B2322', sneaker: '#CFC8B8', slipper: '#7A3B2A' };
const SKIN = '#C99A7C';
const VIEWS = [90, 0, 35];
const CELL = 0.44;
const APART = 4;

/** Names of the rows, and what each shows. */
export const FOOTWEAR_SHEET = Object.freeze(Object.keys(FOOTWEAR_KINDS).map((name) => Object.freeze({ kind: name, color: COLORS[name], ...(['pump', 'strapShoe', 'slipper'].includes(name) ? { sock: SKIN } : {}) })));

export function createScene({ width = 2400, height = 560 } = {}) {
  const theme = createTheme('night_study', { id: 'footwear_sheet', outline: { color: '#E6E2DA', opacity: 0.24, widthPx1080: 1.85 } });
  const K = createAtelier(theme);
  const root = new T.Group();
  root.name = 'footwear_sheet';
  const span = CELL * (VIEWS.length + 3);
  const tall = (span * height) / width;
  const ground = K.mat('#8D877C', 0.95, 0);
  const trousers = K.mat('#4B5563', 0.9, 0);
  FOOTWEAR_SHEET.forEach((spec, row) => {
    const y = -row * APART;
    const place = (n) => (n + 0.5) * CELL - span / 2;
    K.box(root, ground, 0, y - 0.01, 0, span, 0.02, 1.2).name = `ground.${row}`;
    VIEWS.forEach((yaw, n) => {
      createFootwearPair(K, root, { ...spec, length: 0.28, x: place(n), y, z: 0, yaw: (yaw * Math.PI) / 180, name: `${spec.kind}.${yaw}` }).children.forEach((shoe) => {
        // Turned about the middle of the shoe, not about its heel
        const a = (yaw * Math.PI) / 180;
        shoe.parent.position.set(place(n) - 0.14 * Math.sin(a), y, -0.14 * Math.cos(a));
      });
    });
    [[90, 0], [35, 0], [90, 0.55]].forEach(([yaw, bend], n) => {
      const cell = K.anchor(root, `${spec.kind}.worn.${n}`, place(VIEWS.length + n), y, 0);
      const f = createFigure(K, cell, { name: `${spec.kind}.wearer.${n}`, height: 1.72, coat: 'shirt', trouserMat: trousers, footwear: spec });
      const pose = f.restPose({ x: 0, y: 0, z: -0.02, yaw: (yaw * Math.PI) / 180 });
      if (bend) {
        for (const foot of pose.feet) {
          delete foot.anklePos;
          Object.assign(foot, { pitch: bend, toeBend: bend });
        }
        pose.hips.dy = (pose.hips.dy || 0) + 0.047;
      }
      f.applyPose(pose);
      K.applyShadowDefaults(cell);
    });
  });
  K.applyShadowDefaults(root);
  const day = evalDaylight({ sunElevation: 42, sunAzimuth: 32, cloud: 0, clarity: 0.65 });
  const light = composeLighting(daylightMood(day, { daylightFactor: 1, groundAlbedo: 0.34, label: 'footwear' }), { hemi: { intensity: 2.0 }, key: { intensity: 4.4 }, shadowSpan: 2.4 });
  const cam = { target: [0, 0.225, 0], halfHeight: tall / 2, azimuth: 0, elevation: 14, distance: 24, near: 0.5, far: 60, ccMatte: 0 };
  const world = { name: root.name, root, lighting: () => light, update() {} };
  const total = FOOTWEAR_SHEET.length;
  const segment = { world: root.name, start: 0, end: total, shots: [{ type: 'hold', start: 0, end: total, from: cam, to: cam }] };
  const director = createDirector({ theme, width, height, fps: 60, worlds: [world], segments: [segment], lighting: { softShadows: true } });
  const shot = director.timeline[0].shots[0];
  const evaluate = director.evaluate;
  director.evaluate = (frame) => {
    const view = { ...cam, target: [0, 0.225 - Math.min(total - 1, Math.max(0, Math.round(frame))) * APART, 0] };
    shot.from = view;
    shot.to = view;
    return evaluate(frame);
  };
  return { director, modules: { K } };
}

export const gateExceptions = Object.freeze(
  FOOTWEAR_SHEET.flatMap((spec) =>
    VIEWS.flatMap((yaw) =>
      ['left', 'right'].map((side) =>
        Object.freeze({
          gate: 'spatial',
          code: 'UNSUPPORTED_LEVITATION',
          id: `${spec.kind}.${yaw}.${side}`,
          why: 'reference sheet shoe stands on an untagged shelf strip',
        }),
      ),
    ),
  ),
);
