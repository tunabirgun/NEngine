/**
 * Ways of making a sign, on one wall, and the letters they are made from. Frame 0 shows the wall, frame 1 the painted
 * boards, glass and enamel, 2 film, small signs and Turkish lettering, 3 one tin at four ages, 4 four shaped boards on their arms, 5 the alphabets of all
 * hands, 6 the letters with a ridge and the trade pictures.
 *
 *   node src/capture/capture_sharded.mjs --scene showcase/sign_sheet.js --stills-only --frames 0,1,2,3,4,5,6 --width 2400 --height 1500 --dir out
 */

import * as T from 'three';
import { composeLighting, createAtelier, createDirector, createTheme, daylightMood, evalDaylight } from '../src/core/index.js';
import { PICTURE_KEYS, brushStrokes, createSheetAtlas, createSign, drawPicture, fitText, paintRidged, strokeLine } from '../src/library/streetscape/index.js';

const WALL = '#CDBDA0';
const AGES = [0, 8, 20, 45];

/** Every sign on the wall: name, variant, place of its centre [x, y], years and options. */
export const SIGNS = Object.freeze([
  ['tin', 'brushed_tin', [-1.95, 2.95], 12],
  ['script', 'script_panel', [0.1, 2.95], 12],
  ['film', 'film_panel', [2.2, 2.95], 9],
  ['glass', 'ridged_glass', [-2.28, 2.25], 14],
  ['enamel', 'domed_enamel', [-1.16, 2.25], 35],
  ['prices', 'hand_prices', [-0.4, 2.2], 6],
  ['street', 'district_plate', [0.25, 2.36], 6],
  ['number', 'house_number', [0.25, 2.08], 6],
  ['tray', 'tray_sign', [0.84, 2.15], 10],
  ['window', 'window_brush', [1.8, 2.2], 6],
  ['card', 'felt_card', [2.62, 2.2], 1],
  ['flowers', 'script_panel', [1.1, 1.52], 10, { w: 1.6, h: 0.36, ground: '#F1EADB', accent: '#5E1F45', arrow: '#EBC6CB', picture: null, split: 0.56, ink: '#9A1F46', lines: [{ text: 'Çiçekçi', hand: 'script', shade: '#F6EFE2', shadeBy: [0.05, 0.05] }], side: [{ text: 'ÇELENK' }, { text: 'BALKON ÇİÇEĞİ', ink: '#9A1F46' }] }],
  ['soup', 'domed_enamel', [2.55, 1.52], 40, { ground: '#8E2320', lines: [{ text: 'ÇORBA', size: 2.2 }, { text: 'GÜN BOYU SICAK', ink: '#F3C24A' }] }],
  ...AGES.map((years, i) => [`tin after ${years} years`, 'brushed_tin', [-2.22 + (i % 2) * 1.48, 1.52 - (i >> 1) * 0.42], years, { w: 1.36, h: 0.3, picture: 'loaf', ground: '#F0E6CB', accent: '#1F5A7C', side: null, lines: [{ text: 'BAKERY', hand: 'quick', shade: '#9DB9C4' }], seed: 11 }]),
]);

/** Boards on the side wall: name, place [z, y] and options. */
export const BLADES = Object.freeze([
  ['shield', [2.95], {}],
  ['disc', [2.05], { shape: 'disc', w: 0.5, h: 0.5, lines: [], picture: 'breadRing', ground: '#24507E', accent: '#F1EBDB' }],
  ['arch', [1.25], { shape: 'arch', w: 0.52, h: 0.6, picture: 'shoe', ground: '#E9DDBC', accent: '#6E2A1E', lines: [{ text: 'SHOE REPAIRS', hand: 'narrow', ink: '#6E2A1E' }] }],
  ['tongue', [0.55], { shape: 'tongue', w: 0.74, h: 0.3, picture: null, ground: '#2F5A50', accent: '#D8C27E', ink: '#F1E7CA', lines: [{ text: 'Antiques', hand: 'script' }] }],
]);

/** Builds the wall with its signs under one atlas for each row, so that no texture grows too large. */
export function buildSigns(K, parent) {
  const root = K.anchor(parent, 'sign.wall', 0, 0, 0), stone = K.mat(WALL, 0.95, 0), solid = (w, h, d, x, y, z, m = stone) => K.solid(K.mesh(root, new T.BoxGeometry(w, h, d), m, x, y, z));
  solid(7.6, 3.6, 0.2, -0.45, 1.8, -0.1).name = 'wall';
  solid(0.2, 3.6, 1.7, -4.2, 1.8, 0.85).name = 'side wall';
  const frameWood = K.mat('#4A5A50', 0.7, 0), [wx, wy] = SIGNS.find((s) => s[0] === 'window')[2];
  for (const s of [-1, 1]) { solid(1.08, 0.05, 0.05, wx, wy + s * 0.31, 0.025, frameWood); solid(0.05, 0.57, 0.05, wx + s * 0.515, wy, 0.025, frameWood); }
  solid(0.98, 0.57, 0.012, wx, wy, 0.006, K.mat('#20282B', 0.18, 0.1)).name = 'pane';
  const place = (list, width) => { const atlas = createSheetAtlas(K, { width }); for (const [name, variant, [x, y], years, options] of list) createSign(K, root, { variant, name, years, atlas, x, y, z: name === 'window' ? 0.0125 : 0, ...options }); atlas.finish(root); };
  place(SIGNS.slice(0, 3), 2048); place(SIGNS.slice(3, 13), 2048); place(SIGNS.slice(13), 2048);
  const atlas = createSheetAtlas(K, { width: 2048 });
  for (const [name, [y], options] of BLADES) createSign(K, root, { variant: 'shaped_blade', name, years: 10, atlas, x: -4.1, y, z: 0.75, yaw: Math.PI / 2, ...options });
  atlas.finish(root);
  return root;
}

const CAPITALS = 'ABCÇDEFGĞHIİJKLMNOÖPQRSŞTUÜVWXYZ', SMALL = 'abcçdefgğhıijklmnoöpqrsştuüvwxyz';
const W = 3.4, H = 2.2;
/** Paints the alphabets of all hands on one sheet, or the ridged letters and the pictures on another. */
const SHEETS = {
  hands(s) {
    s.each(() => [238, 231, 212]);
    let v = 0.2;
    for (const hand of ['quick', 'square', 'narrow', 'wide', 'leaning', 'homemade']) { brushStrokes(s, strokeLine(CAPITALS, { hand, cap: 0.125, width: W - 0.16 }), 0.08, v, hand === 'wide' ? '#1F5E37' : '#24476E', { seed: v * 100 }); v += 0.212; }
    v += 0.05;
    for (const [text, cap] of [[SMALL, 0.16], ['ABCÇDEFGĞHIİJKLMNO', 0.145], ['ÖPQRSŞTUÜVWXYZ 0123456789', 0.145]]) { brushStrokes(s, strokeLine(text, { hand: 'script', cap, width: W - 0.16 }), 0.1, v, '#A2261D', { seed: v * 100 }); v += 0.265; }
  },
  ridged(s) {
    s.each(() => [17, 20, 26]);
    let v = 0.24;
    for (const [face, text] of [['slabnarrow', CAPITALS.slice(0, 17)], ['slabnarrow', CAPITALS.slice(17)], ['geometric', 'ÇĞİÖŞÜ 0123456789'], ['fatserif', 'Quality & Zeal'], ['blackletter', 'Frische Brötchen']]) { paintRidged(s, fitText(face, text, W - 0.2, { cap: 0.17, tracking: 0.05 }), 0.1, v); v += 0.29; }
    PICTURE_KEYS.forEach((key, i) => { const x = 0.24 + i * 0.417; s.fill([[[x - 0.19, 1.72], [x + 0.19, 1.72], [x + 0.19, 2.12], [x - 0.19, 2.12]]], '#EFE8D6'); drawPicture(s, key, x, 1.92, 0.32); });
  },
};

export function createScene({ width = 1200, height = 750 } = {}) {
  const theme = createTheme('night_study', { id: 'sign_sheet' }), K = createAtelier(theme), root = new T.Group();
  root.name = 'sign-sheet';
  buildSigns(K, root);
  Object.entries(SHEETS).forEach(([name, paint], i) => { const atlas = createSheetAtlas(K, { width: 2048 }), g = K.anchor(root, `sheet.${name}`, 0, 1.6, -20 * (i + 1)); atlas.box(g, '#8C8577', 0, 0, 0.01, W, H, 0.02, { faces: { pz: atlas.face(W, H, paint, { ppm: 595 }) } }); atlas.finish(g); });
  const day = evalDaylight({ sunElevation: 46, sunAzimuth: 32, cloud: 0, clarity: 0.65 });
  const light = composeLighting(daylightMood(day, { daylightFactor: 1, groundAlbedo: 0.34, label: 'signs' }), { hemi: { intensity: 1.7 }, key: { intensity: 3.6 }, shadowSpan: 9 });
  const cam = { target: [-0.45, 1.9, 0], halfHeight: 2.55, azimuth: 14, elevation: 10, distance: 14, near: 0.5, far: 17, ccMatte: 0 };
  const world = { name: root.name, root, lighting: () => light, update() {} };
  const segment = { world: root.name, start: 0, end: 60, shots: [{ type: 'hold', start: 0, end: 60, from: cam, to: cam }] };
  const director = createDirector({ theme, width, height, fps: 60, worlds: [world], segments: [segment], lighting: { softShadows: true } });
  const shot = director.timeline[0].shots[0], { evaluate } = director;
  const views = [cam, { target: [-0.95, 2.72, 0], halfHeight: 1.32 }, { target: [1.65, 2.15, 0], halfHeight: 1.15 }, { target: [-1.48, 1.31, 0], halfHeight: 0.98, azimuth: 6 }, { target: [-3.3, 1.88, 0.75], halfHeight: 1.6, azimuth: 24 }, { target: [0, 1.6, -20], halfHeight: 1.13, azimuth: 0, elevation: 0 }, { target: [0, 1.6, -40], halfHeight: 1.13, azimuth: 0, elevation: 0 }];
  director.evaluate = (n) => { shot.from = shot.to = { ...cam, ...(views[n] ?? {}) }; return evaluate(0); };
  return { director };
}
