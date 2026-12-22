/**
 * Shared plumbing of the architectural parts: stock materials, the part builder that names and
 * tags meshes, setting stamps, and option checks.
 */

import { uid, seat, expose } from '../common.js';
import { emit } from './geometry.js';
import { ARCH_KIT_VARIANTS } from './variants.js';

// ── Materials and part plumbing ──────────────────────────────────────────────

// Plain tones that lean on the theme: form and light carry the material, not a texture.
const tone = (name, color, lean, roughness, metalness = 0) => (K) => K.mat(K.blend(color, K.palette.ash, lean), roughness, metalness, { name });
const STOCK = {
  statuary: tone('statuary', '#DAD4C8', 0.16, 0.5),
  limestone: tone('limestone', '#C2B8A4', 0.2, 0.84),
  travertine: tone('travertine', '#C9AE88', 0.2, 0.74),
  sandstone: tone('sandstone', '#B38C62', 0.18, 0.9),
  concrete: tone('concrete', '#96938D', 0.12, 0.88),
  terrazzoPale: tone('terrazzoPale', '#A8A298', 0.15, 0.4),
  brickPlain: tone('brickPlain', '#8A5340', 0.12, 0.88),
  mudBrick: tone('mudBrick', '#A08563', 0.2, 0.95),
  limewash: tone('limewash', '#D9D0BF', 0.12, 0.93),
  earthPlaster: tone('earthPlaster', '#A99B80', 0.15, 0.95),
  earthenware: tone('earthenware', '#A2654A', 0.12, 0.86),
  greyTile: tone('greyTile', '#666A6C', 0.1, 0.78),
  iron: tone('iron', '#5B6461', 0.08, 0.5, 0.35),
  tatami: tone('tatami', '#ADA688', 0.14, 0.9),
  tatamiTurned: tone('tatamiTurned', '#A0997A', 0.14, 0.9),
  earth: tone('earth', '#86705A', 0.2, 0.97),
  cypress: (K) => K.m.pine && K.mapped(K.tex.pine, 0.62, 0.02, { name: 'cypress', color: '#D9D3C8' }),
  darkTimber: (K) => K.m.walnut,
};

/** Atelier material for a stock name, an `K.m` name, or a material passed straight through. */
export function archMaterial(K, name) {
  if (name && typeof name === 'object') return name;
  if (Object.prototype.hasOwnProperty.call(STOCK, name)) return STOCK[name](K);
  if (K.m[name]) return K.m[name];
  throw new RangeError(`archMaterial: unknown material "${name}"`);
}

export function begin(K, parent, prefix, opts) {
  const name = uid(prefix, opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const records = [];
  return {
    g, name, records,
    add: (material, soup, label, o = {}) => emit(K, g, archMaterial(K, material), soup, { name: `${name}.${label}`, ...o }),
    each: (material, soups, label, o = {}) => soups.forEach((s) => emit(K, g, archMaterial(K, material), s, { name: `${name}.${label}`, ...o })),
    record: (r) => { records.push(r); },
  };
}

/** Years, culture and style of a variant row, as stamped on every part. */
export function settingOf(variant) {
  const row = ARCH_KIT_VARIANTS[variant];
  if (!row) throw new RangeError(`settingOf: unknown variant "${variant}"`);
  return Object.freeze({ eraStart: row.eraStart, eraEnd: row.eraEnd, culture: row.culture, style: row.style });
}

export function finish(p, variant, info = {}, anchors = {}, api = {}) {
  if (p.records.length) p.g.userData.arch = p.records;
  return expose(p.g, api, anchors, { ...info, variant, setting: settingOf(variant) });
}

export const oneOf = (table, key, fn, what) => {
  if (!Object.prototype.hasOwnProperty.call(table, key)) throw new RangeError(`${fn}: unknown ${what} "${key}" (expected one of: ${Object.keys(table).join(', ')})`);
  return table[key];
};
export const positive = (fn, dims) => {
  for (const [k, v] of Object.entries(dims)) if (!(typeof v === 'number' && Number.isFinite(v) && v > 0)) throw new RangeError(`${fn}: ${k} must be positive metres (got ${v})`);
};
export const seen = (section, fn) => {
  if (section !== 'full' && section !== 'stage') throw new RangeError(`${fn}: section must be 'full' or 'stage'`);
  return section === 'stage';
};

// Repeats a built part without rebuilding its geometry.
export function repeat(K, source, parent, name, x, z, yaw = 0) {
  const g = K.anchor(parent, name, x, 0, z);
  g.rotation.y = yaw;
  source.children.forEach((o) => {
    if (!o.isMesh) return;
    const m = K.solid(K.mesh(g, o.geometry, o.material, o.position.x, o.position.y, o.position.z));
    m.name = o.name.replace(source.name, name);
  });
  if (source.userData.arch) g.userData.arch = source.userData.arch;
  return g;
}
