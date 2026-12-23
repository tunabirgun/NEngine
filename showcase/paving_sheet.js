/**
 * Four streets side by side, each paved, mended and drained in its own way and year. Frame 0 shows all of them, frames 1 to 4
 * one each, frames 5 and 6 a gully and a lowered kerb from close by.
 *
 *   node src/capture/capture_sharded.mjs --scene showcase/paving_sheet.js --stills-only --frames 0,1,2,3,4,5,6 --width 2400 --height 1500 --dir out
 */

import * as T from 'three';
import { composeLighting, createAtelier, createDirector, createTheme, daylightMood, evalDaylight } from '../src/core/index.js';
import { createCover, createGully, createKerb, createPaving, createSheetAtlas } from '../src/library/streetscape/index.js';

const APART = 4.4;
const old = { joint: 0.018, round: 0.026 };

/** What each street is made of. x runs across the street, z along it; the ground falls towards -z. */
export const STREETS = Object.freeze([
  { name: 'setts, 1995', year: 1995, fall: 0.02, side: 'maxX', kerb: { stones: ['granite', 'granite', 'warmGranite', 'basalt'], drops: [{ at: 3.2, width: 0.9 }] },
    main: { stone: 'basalt', lay: ['arcs', { lane: 1.18, rise: 0.2 }], age: 80, odd: [{ share: 0.035, stone: 'granite' }, { share: 0.014, stone: 'limestone', seed: 7 }] },
    repairs: [
      { cause: 'pipeTrench', at: [-0.2, 0.75], turn: Math.PI / 2 + 0.07, size: [0.46, 9], age: 9, stone: 'greyBlock', lay: 'herringbone', odd: [{ share: 0.08, stone: 'redBlock' }] },
      { cause: 'reset', at: [-0.85, -1.2], size: [1.1, 1.2], age: 35, stone: ['granite', 'warmGranite', 'granite', 'basalt'], lay: ['rows', { l: 0.11, w: 0.1, vary: 0.2, angle: 0.7 }] },
      { cause: 'manhole', at: [0.35, -0.55], size: [0.86, 0.86], age: 14, stone: 'darkBasalt', lay: ['rings', { r: 0.3, s: 0.1 }] }] },
  { name: 'granite rows on a hill, 1910', year: 1910, fall: 0.14, side: 'middleX', kerb: { width: 0.28, lengths: [0.6, 1.2], stones: ['granite', 'warmGranite'] },
    main: { stone: ['granite', 'granite', 'granite', 'warmGranite', 'basalt'], lay: ['rows', { l: 0.2, w: 0.13, vary: 0.5, rowVary: 0.28, sway: 0.03, corner: 0.03 }], age: 95, ...old },
    repairs: [
      { cause: 'pipeTrench', at: [0.6, 1.3], turn: Math.PI / 2 - 0.05, size: [0.5, 9], age: 22, stone: 'diorite', lay: ['rows', { l: 0.2, w: 0.095, vary: 0.25 }] },
      { cause: 'root', at: [-0.9, -0.6], size: [0.9, 0.8], age: 12, stone: 'brick', lay: ['rows', { l: 0.21, w: 0.1, vary: 0.05 }] }] },
  { name: 'brick pavement, 1975', year: 1975, fall: 0.025, side: 'minX', kerb: { stones: ['concrete'], lengths: [0.9, 0.92] },
    main: { stone: 'brick', lay: ['rows', { l: 0.21, w: 0.1, vary: 0.02, rowVary: 0, angle: Math.PI / 2 }], age: 45, odd: [{ share: 0.02, stone: 'greyBlock' }] },
    repairs: [
      { cause: 'brokenEdge', at: [1.1, -0.9], size: [1.3, 1.1], age: 8, stone: 'redSlab', lay: ['slabs', { angle: -0.05 }], edge: 'cut', odd: [{ share: 0.14, stone: 'greyBlock' }] },
      { cause: 'cableSlot', at: [0, 1.2], turn: Math.PI / 2, size: [0.3, 9], age: 5, stone: 'greyBlock', lay: ['rows', { l: 0.2, w: 0.1, vary: 0, rowVary: 0 }] },
      { cause: 'doorway', at: [0.2, -2.15], size: [1.0, 0.8], turn: 0, age: 20, stone: 'marble', lay: 'offcuts' }] },
  { name: 'interlocking blocks, 2010', year: 2010, fall: 0.03, side: 'minX', kerb: { stones: ['concrete', 'concrete', 'granite'], lengths: [0.7, 0.95], special: { 4: { stone: 'concrete', paint: '#B68C2C' } } },
    main: { stone: ['ochreBlock', 'ochreBlock', 'ochreBlock', 'greyBlock'], lay: ['zigzag', {}], age: 18 },
    repairs: [
      { cause: 'cableSlot', at: [0.4, 0], turn: 0.03, size: [0.34, 9], age: 4, stone: 'darkBlock', lay: ['rows', { l: 0.2, w: 0.1, vary: 0, rowVary: 0, angle: Math.PI / 2 }] },
      { cause: 'overlay', at: [-0.7, 1.2], size: [1.1, 0.9], age: 25, stone: ['basalt', 'granite'], lay: ['rows', { l: 0.1, w: 0.1, vary: 0.2, angle: 0.4 }] },
      { cause: 'pole', at: [-0.75, -1.3], size: [0.6, 0.6], age: 10, stone: 'cementTile', lay: ['slabs', { l: 0.2, w: 0.2 }], edge: 'cut' }] },
]);

const HALF = 1.65;
const LONG = 2.6;

/** Builds one street: paving with a gutter and a gully, kerbs along both sides. */
export function buildStreet(K, parent, spec, x = 0) {
  const g = K.anchor(parent, spec.name, x, 0, 0);
  const left = spec.side === 'minX' ? -HALF : spec.side === 'maxX' ? HALF : 0;
  // The road falls along the street and towards its gutter, 1 in 40
  const height = (px, z) => spec.fall * z + 0.025 * Math.abs(px - left);
  const inset = spec.side === 'middleX' ? 0 : -Math.sign(left) * 0.17;
  const gully = { at: [left + inset, -LONG + 0.42], size: 0.3 };
  const street = createPaving(K, g, {
    name: `${spec.name}.paving`, rect: [-HALF, HALF, -LONG, LONG], height, year: spec.year, main: spec.main, gutter: { side: spec.side, age: (spec.main.age ?? 40) }, gullies: [gully],
    repairs: [...spec.repairs, { cause: 'gully', at: gully.at, size: [0.56, 0.56], turn: 0, age: 15, stone: 'darkBasalt', lay: ['rows', { l: 0.1, w: 0.1, vary: 0.1 }] }], seed: 5 + x, open: ['minZ'],
  });
  const { heightAt } = street.userData.api;
  const atlas = createSheetAtlas(K, { width: 2048 });
  const { width = 0.15 } = spec.kerb;
  for (const s of [-1, 1]) {
    const line = s * (HALF + width / 2);
    createKerb(K, g, { name: `${spec.name}.kerb.${s}`, from: [line, -LONG], to: [line, LONG], ground: (px, z) => heightAt(s * (HALF - 0.001), z), year: spec.year, seed: 9 + s, atlas, ...spec.kerb, drops: s > 0 ? spec.kerb.drops : [] });
  }
  createGully(K, g, { name: `${spec.name}.gully`, ...gully, ground: heightAt, atlas });
  if (spec.repairs.some((r) => r.cause === 'manhole')) createCover(atlas, atlas.ground(g, 0.35, heightAt(0.35, -0.55) + 0.001, -0.55, { pitchZ: Math.atan(spec.fall), name: 'cover' }), { kind: 'waffle', size: 0.58 });
  atlas.finish(g);
  return g;
}

export function createScene({ width = 2400, height = 1500 } = {}) {
  const theme = createTheme('night_study', { id: 'paving_sheet' });
  const K = createAtelier(theme);
  const root = new T.Group();
  root.name = 'paving_sheet';
  STREETS.forEach((spec, i) => buildStreet(K, root, spec, (i - 1.5) * APART));
  const day = evalDaylight({ sunElevation: 38, sunAzimuth: 60, cloud: 0, clarity: 0.65 });
  const light = composeLighting(daylightMood(day, { daylightFactor: 1, groundAlbedo: 0.34, label: 'paving' }), { hemi: { intensity: 1.7 }, key: { intensity: 4.2 }, shadowSpan: 12 });
  const cam = { target: [0, 0, 0], halfHeight: 4.1, azimuth: 0, elevation: 50, distance: 40, near: 0.5, far: 90, ccMatte: 0 };
  const world = { name: root.name, root, lighting: () => light, update() {} };
  const segment = { world: root.name, start: 0, end: 60, shots: [{ type: 'hold', start: 0, end: 60, from: cam, to: cam }] };
  const director = createDirector({ theme, width, height, fps: 60, worlds: [world], segments: [segment], lighting: { softShadows: true } });
  const shot = director.timeline[0].shots[0];
  const { evaluate } = director;
  director.evaluate = (n) => {
    const close = { 5: [[-1.5 * APART + 1.35, 0, -1.9], 0.62], 6: [[-1.5 * APART + 1.25, 0.03, 0.75], 0.95] }[n];
    shot.from = shot.to = n === 0 ? cam : { ...cam, target: close?.[0] ?? [(n - 2.5) * APART, 0, -0.1], halfHeight: close?.[1] ?? 2.35, azimuth: 24, elevation: close ? 38 : 46 };
    return evaluate(0);
  };
  return { director };
}
