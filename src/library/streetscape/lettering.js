/**
 * NEngine Outline Lettering
 *
 * Fourteen faces with the letters of Latin-1 and Latin Extended-A in present use, plus the Romanian
 * comma-below letters, stored as outlines. Digraphs, long s, kra and capital sharp s are left out.
 * `registerFace` adds a script or a hand. Sizes are metres; `cap` is the height of a capital. Fonts
 * and licences: see `faces/SOURCES.md`.
 */

import blackletter from './faces/blackletter.js';
import casual from './faces/casual.js';
import condensed from './faces/condensed.js';
import fatserif from './faces/fatserif.js';
import geometric from './faces/geometric.js';
import grotesque from './faces/grotesque.js';
import hand from './faces/hand.js';
import italic from './faces/italic.js';
import plate from './faces/plate.js';
import roman from './faces/roman.js';
import script from './faces/script.js';
import slab from './faces/slab.js';
import slabnarrow from './faces/slabnarrow.js';
import stencil from './faces/stencil.js';
import { stream, area } from './raster.js';

const faces = { blackletter, casual, condensed, fatserif, geometric, grotesque, hand, italic, plate, roman, script, slab, slabnarrow, stencil };
export const FACE_KEYS = Object.freeze(Object.keys(faces));

/**
 * Adds a face: `{ label, cap, x, parts, glyphs, kern }` as written by `scripts/extract_faces.py`.
 * Built-in faces cannot be replaced.
 */
export function registerFace(key, face) {
  if (Object.hasOwn(faces, key)) throw new RangeError(`registerFace: "${key}" exists already`);
  if (!(face?.cap > 0) || !Array.isArray(face.parts) || !face.glyphs) throw new RangeError(`registerFace: "${key}" needs cap, parts and glyphs`);
  faces[key] = { x: face.cap * 0.7, kern: {}, label: key, ...face };
  return key;
}
export function faceOf(key) {
  if (!Object.hasOwn(faces, key)) throw new RangeError(`lettering: unknown face "${key}" (expected ${Object.keys(faces).join(', ')})`);
  return faces[key];
}
/** Characters of `text` that a face cannot set. */
export const missingGlyphs = (key, text) => [...new Set(text)].filter((c) => !Object.hasOwn(faceOf(key).glyphs, c));

const DOTTED = new Set(['tr', 'az', 'crh', 'tt', 'kk']);
const lang = (locale) => String(locale || '').toLowerCase().split('-')[0];
/** Case by language, without relying on the host's locale data: i pairs with İ and ı with I in Turkic languages. */
export const upper = (s, locale) => (DOTTED.has(lang(locale)) ? s.replace(/i/g, 'İ').replace(/ı/g, 'I') : s).toUpperCase();
export const lower = (s, locale) => (DOTTED.has(lang(locale)) ? s.replace(/İ/g, 'i').replace(/I/g, 'ı') : s).toLowerCase();

const cache = new Map();
function partOutline(face, i) {
  const key = `${face}/${i}`;
  let c = cache.get(key);
  if (c) return c;
  c = [];
  let x = 0, y = 0;
  for (const m of faces[face].parts[i].matchAll(/([MLQC])([^MLQC]+)/g)) {
    const p = m[2].split(' ').map(Number);
    if (m[1] === 'M' || m[1] === 'L') c.push([p[0], p[1]]);
    else if (m[1] === 'Q') for (let k = 1; k <= 4; k++) { const t = k / 4, s = 1 - t; c.push([s * s * x + 2 * s * t * p[0] + t * t * p[2], s * s * y + 2 * s * t * p[1] + t * t * p[3]]); }
    else for (let k = 1; k <= 6; k++) { const t = k / 6, s = 1 - t; c.push([s ** 3 * x + 3 * s * s * t * p[0] + 3 * s * t * t * p[2] + t ** 3 * p[4], s ** 3 * y + 3 * s * s * t * p[1] + 3 * s * t * t * p[3] + t ** 3 * p[5]]); }
    x = p[p.length - 2]; y = p[p.length - 1];
  }
  cache.set(key, c);
  return c;
}
function outline(key, ch) {
  const g = faceOf(key).glyphs[ch];
  if (!g) throw new RangeError(`lettering: face "${key}" has no "${ch}" (U+${ch.codePointAt(0).toString(16).toUpperCase().padStart(4, '0')})`);
  return [g[0], g[1].map(([i, x, y]) => partOutline(key, i).map(([p, q]) => [p + x, q + y])).filter((c) => Math.abs(area(c)) > 1)];
}

/**
 * Sets one line. Returns { width, cap, glyphs: [{ ch, contours, x }], contours } with the baseline at v = 0 and u from 0.
 * wobble: 0..1 unevenness of a hand; skip: indexes of letters left out; arch: rise of an arched baseline in metres.
 */
export function setText(face, text, { cap = 0.1, tracking = 0, squeeze = 1, slant = 0, wobble = 0, arch = 0, skip = [], seed = 1 } = {}) {
  const F = faceOf(face);
  const s = cap / F.cap, r = stream(seed), chars = [...text], glyphs = [];
  let pen = 0;
  chars.forEach((ch, i) => {
    const [adv, contours] = outline(face, ch);
    const dy = wobble * r.range(-0.07, 0.07) * cap, turn = wobble * r.range(-0.07, 0.07), size = 1 + wobble * r.range(-0.08, 0.08);
    const cos = Math.cos(turn) * s * size, sin = Math.sin(turn) * s * size;
    if (contours.length && !skip.includes(i)) glyphs.push({
      ch, index: i, x: pen, contours: contours.map((k) => k.map(([x, y]) => {
        const px = (x + slant * y) * squeeze;
        return [pen + px * cos + y * sin, dy - y * cos + px * sin];
      })),
    });
    const k = F.kern[ch + (chars[i + 1] ?? '')] ?? 0;
    pen += (adv + k) * s * squeeze + tracking * cap;
  });
  const width = pen - tracking * cap;
  if (arch) for (const g of glyphs) for (const k of g.contours) for (const p of k) p[1] -= arch * (1 - ((2 * p[0]) / width - 1) ** 2);
  return { width, cap, glyphs, contours: glyphs.flatMap((g) => g.contours) };
}

/** Largest cap height up to `cap` at which the line fits `width`; condenses by at most `limit` first, as a sign painter does. */
export function fitText(face, text, width, { cap = 0.1, limit = 0.82, ...o } = {}) {
  const w = setText(face, text, { ...o, cap }).width;
  if (w <= width) return setText(face, text, { ...o, cap });
  const squeeze = Math.max(limit, width / w);
  return setText(face, text, { ...o, cap: cap * Math.min(1, width / (w * squeeze)), squeeze });
}
