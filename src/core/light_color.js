/**
 * NEngine Light Colour: Duv, White Balance, Filters & OKLCH Light Schemes
 *
 * Extends the Kelvin and OKLCH palettes with the controls a lighting crew actually uses:
 *   - chromaticity from correlated colour temperature plus Duv (green or magenta offset),
 *     on the Planckian locus or the CIE daylight locus
 *   - camera white balance with partial adaptation, so a 1,850 K flame photographed at
 *     3,200 K reads warm instead of monochrome orange
 *   - filters stored as mired shift plus transmission (shifts add; Rosco 2009, Filter Facts)
 *   - complementary, split, analogous, mixed-temperature, and monochrome light schemes at
 *     controlled OKLCH lightness and chroma
 *   - a constrained mode that keeps any colour inside the house look: warm key family,
 *     one restrained accent, near-neutral elsewhere
 *   - named schemes built from real sources and filters, at three strengths with a stated
 *     chroma and lightness budget for key, fill, rim, and ambient light
 *
 * Colours are linear Rec.709 triples with the largest channel at 1 unless noted.
 */

import { clamp } from './math.js';
import { MOODS } from './lighting_rig.js';
import { EXTENDED_MOODS, kelvinToLinear } from './lighting_palettes.js';
import {
  hexToLinear,
  hexToOklch,
  linearToOklab,
  oklabToLinear,
  oklabToOklch,
  oklchToOklab,
} from '../themes/index.js';
import { resolveTheme } from './env.js';
import { resolveLightSource } from './light_sources.js';

const RGB_TO_XYZ = [0.4124564, 0.3575761, 0.1804375, 0.2126729, 0.7151522, 0.072175, 0.0193339, 0.119192, 0.9503041];
const XYZ_TO_RGB = [3.2404542, -1.5371385, -0.4985314, -0.969266, 1.8760108, 0.041556, 0.0556434, -0.2040259, 1.0572252];
const mul3 = (m, r, g, b) => [
  m[0] * r + m[1] * g + m[2] * b,
  m[3] * r + m[4] * g + m[5] * b,
  m[6] * r + m[7] * g + m[8] * b,
];

/** Relative luminance of a linear Rec.709 triple. */
export const linearLuminance = (c) => 0.2126729 * c[0] + 0.7151522 * c[1] + 0.072175 * c[2];

function toColor(value, fn) {
  if (typeof value === 'string') return hexToLinear(value);
  if (Array.isArray(value) && value.length >= 3 && value.every(Number.isFinite)) return [value[0], value[1], value[2]];
  throw new RangeError(`${fn}: colour must be a hex string or a finite linear RGB triple`);
}

/** Scales a triple so its largest channel is 1; black stays black. */
export function peakNormalize(c) {
  const peak = Math.max(c[0], c[1], c[2], 0);
  if (peak <= 1e-9) return [0, 0, 0];
  return [Math.max(0, c[0]) / peak, Math.max(0, c[1]) / peak, Math.max(0, c[2]) / peak];
}

function assertKelvin(kelvin, fn) {
  if (typeof kelvin !== 'number' || !Number.isFinite(kelvin) || kelvin < 1000 || kelvin > 25000) {
    throw new RangeError(`${fn}: kelvin must be finite within [1000, 25000] (got ${String(kelvin)})`);
  }
}

const rgbToUv = (c) => {
  const [X, Y, Z] = mul3(RGB_TO_XYZ, c[0], c[1], c[2]);
  const d = Math.max(1e-9, X + 15 * Y + 3 * Z);
  return [(4 * X) / d, (6 * Y) / d];
};

const uvToRgb = (u, v) => {
  const d = 2 * u - 8 * v + 4;
  const x = (3 * u) / d;
  const y = (2 * v) / d;
  return mul3(XYZ_TO_RGB, x / y, 1, (1 - x - y) / y);
};

/** CIE daylight-locus chromaticity as linear RGB, valid from 4,000 K to 25,000 K. */
function daylightLinear(kelvin) {
  const t = 1000 / kelvin;
  const x =
    kelvin <= 7000
      ? 0.244063 + 0.09911 * t + 2.9678 * t * t - 4.607 * t * t * t
      : 0.23704 + 0.24748 * t + 1.9018 * t * t - 2.0064 * t * t * t;
  const y = -3 * x * x + 2.87 * x - 0.275;
  return mul3(XYZ_TO_RGB, x / y, 1, (1 - x - y) / y);
}

/**
 * Chromaticity to linear RGB.
 *   locus: 'planck' | 'daylight' (4,000 K and above); duv: signed CIE 1960 distance from the
 *   locus, positive toward green, negative toward magenta, within +/- 0.05.
 */
export function chromaticityToLinear({ kelvin, duv = 0, locus = 'planck' } = {}) {
  const fn = 'chromaticityToLinear';
  assertKelvin(kelvin, fn);
  if (!Number.isFinite(duv) || Math.abs(duv) > 0.05) {
    throw new RangeError(`${fn}: duv must be within [-0.05, 0.05] (got ${String(duv)})`);
  }
  if (locus !== 'planck' && locus !== 'daylight') {
    throw new RangeError(`${fn}: locus must be "planck" or "daylight" (got "${String(locus)}")`);
  }
  const at = (k) => (locus === 'daylight' && k >= 4000 ? daylightLinear(k) : kelvinToLinear(k));
  const base = at(kelvin);
  if (duv === 0) return peakNormalize(base);
  const [u, v] = rgbToUv(base);
  const lo = rgbToUv(at(Math.max(1000, kelvin * 0.98)));
  const hi = rgbToUv(at(Math.min(25000, kelvin * 1.02)));
  const du = hi[0] - lo[0];
  const dv = hi[1] - lo[1];
  const len = Math.hypot(du, dv) || 1;
  // Normal pointing toward larger v, the green side of the locus.
  let nu = -dv / len;
  let nv = du / len;
  if (nv < 0) {
    nu = -nu;
    nv = -nv;
  }
  return peakNormalize(uvToRgb(u + nu * duv, v + nv * duv));
}

// Bradford cone response for chromatic adaptation.
const BRADFORD = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
const BRADFORD_INV = [0.9869929, -0.1470543, 0.1599627, 0.4323053, 0.5183603, 0.0492912, -0.0085287, 0.0400428, 0.9684867];

/**
 * Re-expresses a light colour as seen by a camera balanced for `whiteKelvin`.
 * `degree` 0 leaves the colour alone; 1 makes a `whiteKelvin` source neutral.
 * Luminance is preserved so photometric intensity stays valid.
 */
export function whiteBalance(color, whiteKelvin, degree = 1) {
  const fn = 'whiteBalance';
  assertKelvin(whiteKelvin, fn);
  if (!(degree >= 0 && degree <= 1)) throw new RangeError(`${fn}: degree must be in [0, 1]`);
  const c = toColor(color, fn);
  if (degree === 0) return c;
  const white = kelvinToLinear(whiteKelvin);
  const wy = linearLuminance(white);
  const src = mul3(BRADFORD, ...mul3(RGB_TO_XYZ, white[0] / wy, white[1] / wy, white[2] / wy));
  const dst = mul3(BRADFORD, 0.95047, 1, 1.08883);
  const cone = mul3(BRADFORD, ...mul3(RGB_TO_XYZ, c[0], c[1], c[2]));
  for (let i = 0; i < 3; i++) cone[i] *= 1 + degree * (dst[i] / Math.max(1e-6, src[i]) - 1);
  const out = mul3(XYZ_TO_RGB, ...mul3(BRADFORD_INV, cone[0], cone[1], cone[2])).map((v) => Math.max(0, v));
  const y0 = linearLuminance(c);
  const y1 = linearLuminance(out);
  const s = y1 > 1e-9 ? y0 / y1 : 0;
  return [out[0] * s, out[1] * s, out[2] * s];
}

// ── Filters ─────────────────────────────────────────────────────────────────

const conversion = (label, mired, transmission, reference) =>
  Object.freeze({ label, kind: 'conversion', mired, transmission, reference, basis: 'compiled' });
const effect = (label, hex, transmission) =>
  Object.freeze({ label, kind: 'effect', hex, transmission, basis: 'design' });

/**
 * Conversion filters carry published mired shifts and transmissions; `reference` is the
 * source temperature the shift was specified for. Effect filters are design values.
 */
export const GELS = Object.freeze({
  cto_full: conversion('Full CTO', 167, 0.47, 5500),
  cto_three_quarter: conversion('Three-quarter CTO', 131, 0.58, 5500),
  cto_half: conversion('Half CTO', 81, 0.73, 5500),
  ctb_double: conversion('Double CTB', -260, 0.10, 2800),
  ctb_full: conversion('Full CTB', -131, 0.36, 3200),
  ctb_three_quarter: conversion('Three-quarter CTB', -100, 0.41, 3200),
  ctb_half: conversion('Half CTB', -68, 0.52, 3200),
  ctb_quarter: conversion('Quarter CTB', -30, 0.74, 3200),
  ctb_eighth: conversion('Eighth CTB', -12, 0.81, 3200),
  steel_blue: effect('Steel blue', '#9FC0E0', 0.45),
  moonlight: effect('Moonlight blue', '#8FB2E6', 0.35),
  deep_amber: effect('Deep amber', '#FFA64D', 0.50),
  rose: effect('Rose', '#FFB3BE', 0.55),
  sea_green: effect('Sea green', '#9FE0C8', 0.50),
  lavender: effect('Lavender', '#C4B4F0', 0.40),
});

export const kelvinToMired = (kelvin) => 1e6 / kelvin;
export const miredToKelvin = (mired) => 1e6 / mired;

/** Temperature of `kelvin` after a mired shift, clamped to the supported range. */
export function shiftKelvin(kelvin, mired) {
  assertKelvin(kelvin, 'shiftKelvin');
  if (!Number.isFinite(mired)) throw new RangeError('shiftKelvin: mired must be finite');
  return clamp(1e6 / Math.max(40, 1e6 / kelvin + mired), 1000, 25000);
}

const GEL_RGB = new Map();
function gelTransmittance(id) {
  let t = GEL_RGB.get(id);
  if (t) return t;
  if (typeof id !== 'string' || !Object.hasOwn(GELS, id)) {
    throw new RangeError(`applyGel: unknown filter "${String(id)}" (expected one of: ${Object.keys(GELS).join(', ')})`);
  }
  const gel = GELS[id];
  if (gel.kind === 'conversion') {
    const from = kelvinToLinear(gel.reference);
    const to = kelvinToLinear(shiftKelvin(gel.reference, gel.mired));
    t = [to[0] / from[0], to[1] / from[1], to[2] / from[2]];
    const scale = (gel.transmission * linearLuminance(from)) / linearLuminance([from[0] * t[0], from[1] * t[1], from[2] * t[2]]);
    t = [t[0] * scale, t[1] * scale, t[2] * scale];
  } else {
    const c = hexToLinear(gel.hex);
    const scale = gel.transmission / linearLuminance(c);
    t = [c[0] * scale, c[1] * scale, c[2] * scale];
  }
  t = Object.freeze(t);
  GEL_RGB.set(id, t);
  return t;
}

/**
 * Passes a light colour through one filter or a stack. Returns
 * `{ color, transmission }`: a peak-normalised colour and the luminous transmission to
 * multiply into the source's flux. `strength` 0..1 models a partial or faded filter.
 */
export function applyGel(color, gels, strength = 1) {
  const c = toColor(color, 'applyGel');
  if (!(strength >= 0 && strength <= 1)) throw new RangeError('applyGel: strength must be in [0, 1]');
  const list = Array.isArray(gels) ? gels : [gels];
  const y0 = linearLuminance(c);
  const out = [c[0], c[1], c[2]];
  for (const id of list) {
    const t = gelTransmittance(id);
    for (let i = 0; i < 3; i++) out[i] *= 1 + strength * (t[i] - 1);
  }
  return {
    color: peakNormalize(out),
    transmission: y0 > 1e-9 ? linearLuminance(out) / y0 : 0,
  };
}

/** Flux-weighted mix of several sources lighting one surface: `[{ color, weight }]`. */
export function mixLightColors(entries) {
  if (!Array.isArray(entries) || !entries.length) throw new RangeError('mixLightColors: expected a non-empty array');
  const out = [0, 0, 0];
  for (const { color, weight = 1 } of entries) {
    const c = toColor(color, 'mixLightColors');
    const y = linearLuminance(c);
    if (y <= 1e-9 || !(weight >= 0)) continue;
    for (let i = 0; i < 3; i++) out[i] += (c[i] / y) * weight;
  }
  return peakNormalize(out);
}

// ── Constrained House Look ──────────────────────────────────────────────────

/**
 * OKLCH envelope measured over the built-in moods; hues in degrees, chroma caps absolute.
 * The caps fade over `feather` degrees on the [lower, upper] hue side. The warm family fades
 * slowly toward red, so a filter sweep does not lurch, and faster toward green.
 */
export const HOUSE_LIGHT_ENVELOPE = Object.freeze({
  warm: Object.freeze({ hue: 71, halfWidth: 18, feather: Object.freeze([52, 30]), chroma: 0.140 }),
  accent: Object.freeze({ halfWidth: 14, feather: Object.freeze([36, 36]), chroma: 0.078 }),
  neutralChroma: 0.045,
  accentFluxShare: 0.35,
});

const hueWindow = (h, centre, half, feather) => {
  const signed = ((h - centre + 540) % 360) - 180;
  const d = Math.abs(signed);
  if (d <= half) return 1;
  const u = clamp((d - half) / feather[signed < 0 ? 0 : 1]);
  return 1 - u * u * (3 - 2 * u);
};

/** Largest chroma the house look allows at OKLCH hue `h` for the given theme. */
export function houseChromaLimit(h, theme = undefined) {
  const env = HOUSE_LIGHT_ENVELOPE;
  const accentHue = hexToOklch(resolveTheme(theme).palette.accent)[2];
  const warm = hueWindow(h, env.warm.hue, env.warm.halfWidth, env.warm.feather);
  const cool = hueWindow(h, accentHue, env.accent.halfWidth, env.accent.feather);
  return env.neutralChroma + Math.max(warm * (env.warm.chroma - env.neutralChroma), cool * (env.accent.chroma - env.neutralChroma));
}

const BUDGET_TOLERANCE = 0.006;
const budget = (chroma, lightness) => Object.freeze({ chroma, lightness });

/**
 * Hue strengths. Each role has an OKLCH budget: `chroma` caps the light's colour and
 * `lightness` scales its level relative to the authored light (its cube scales luminance;
 * a rim is measured against the key). A colour may always use the house envelope, so a
 * stronger setting never mutes a warm key. `restrained` is the house default: its zero caps
 * leave the envelope alone and its unit lightness keeps every authored level.
 */
export const LIGHT_STRENGTHS = Object.freeze({
  restrained: Object.freeze({ key: budget(0, 1), fill: budget(0, 1), rim: budget(0, 0.55), ambient: budget(0, 1), practical: budget(0, 1) }),
  moderate: Object.freeze({
    key: budget(0.15, 1), fill: budget(0.15, 1.14), rim: budget(0.16, 0.78), ambient: budget(0.13, 1.06), practical: budget(0.155, 1),
  }),
  vivid: Object.freeze({
    key: budget(0.21, 1), fill: budget(0.21, 1.28), rim: budget(0.22, 0.95), ambient: budget(0.18, 1.14), practical: budget(0.20, 1),
  }),
});

function strengthOf(strength, fn) {
  if (typeof strength !== 'string' || !Object.hasOwn(LIGHT_STRENGTHS, strength)) {
    throw new RangeError(`${fn}: unknown strength "${String(strength)}" (expected ${Object.keys(LIGHT_STRENGTHS).join(', ')})`);
  }
  return LIGHT_STRENGTHS[strength];
}

/**
 * Largest OKLCH chroma a role may show at hue `h`. `strength` is one level for every role or
 * a map such as `{ key: 'moderate' }`, whose missing roles stay restrained.
 */
export function chromaBudget(h, { strength = 'restrained', role = 'key', theme = undefined } = {}) {
  const level = strength && typeof strength === 'object' ? (strength[role] ?? 'restrained') : strength;
  const roles = strengthOf(level, 'chromaBudget');
  if (!Object.hasOwn(roles, role)) throw new RangeError(`chromaBudget: unknown role "${String(role)}" (expected ${Object.keys(roles).join(', ')})`);
  return Math.max(houseChromaLimit(h, theme), roles[role].chroma);
}

/**
 * Compresses a light colour into the house envelope, or into the wider budget of a stronger
 * `strength` and `role`. Hue is preserved; chroma rolls off smoothly toward the limit for
 * that hue, so sweeps never jump. Returns a peak-normalised triple.
 */
export function constrainLightColor(color, { theme = undefined, strength = 'restrained', role = 'key' } = {}) {
  const c = peakNormalize(toColor(color, 'constrainLightColor'));
  const [L, C, h] = oklabToOklch(linearToOklab(c));
  const limit = chromaBudget(h, { strength, role, theme });
  const start = 0.7 * limit;
  if (C <= start) return c;
  const span = limit - start;
  let want = start + span * (1 - Math.exp(-(C - start) / span));
  let out = null;
  // Brightening a dark, saturated colour back to peak 1 also raises its chroma. Anything that
  // would leave the budget that way is eased back to within the tolerance of `isWithinHouseLook`.
  let target = 0;
  for (let i = 0; i < 6; i++) {
    const v = oklabToLinear(oklchToOklab([L, want, h]));
    out = peakNormalize([Math.max(0, v[0]), Math.max(0, v[1]), Math.max(0, v[2])]);
    const shown = oklabToOklch(linearToOklab(out))[1];
    if (i === 0) {
      if (shown <= limit) return out;
      target = limit + BUDGET_TOLERANCE * (1 - Math.exp(-(shown - limit) / BUDGET_TOLERANCE));
    }
    if (Math.abs(shown - target) < 1e-5) break;
    want *= target / shown;
  }
  return out;
}

/** True when a colour already sits inside the house envelope (with a small tolerance). */
export function isWithinHouseLook(color, { theme = undefined, tolerance = BUDGET_TOLERANCE } = {}) {
  const [, C, h] = oklabToOklch(linearToOklab(peakNormalize(toColor(color, 'isWithinHouseLook'))));
  return C <= houseChromaLimit(h, theme) + tolerance;
}

// ── Light Schemes ───────────────────────────────────────────────────────────

const named = (label, note, { white = 4300, levels = {}, ...roles }) =>
  Object.freeze({
    label,
    note,
    offsets: null,
    white,
    levels: Object.freeze({ key: 1, fill: 1, rim: 1, ambient: 1, practical: 1, ...levels }),
    roles: Object.freeze(Object.fromEntries(Object.entries(roles).map(([k, v]) => [k, Object.freeze({ ...v, ...(v.gel ? { gel: Object.freeze([].concat(v.gel)) } : {}) })]))),
  });

/**
 * Geometric schemes rotate an OKLCH hue. Named schemes give every role a real light: a
 * `source` key from `LIGHT_SOURCES` or a `kelvin` with `duv`, optional filters, and the
 * camera balance `white` it is photographed at. `levels` shape the contrast of a scheme
 * above `restrained`; pairings, balances, and levels are design values.
 */
export const LIGHT_SCHEMES = Object.freeze({
  monochrome: Object.freeze({ label: 'Monochrome', offsets: Object.freeze([0, 0, 0]) }),
  analogous: Object.freeze({ label: 'Analogous', offsets: Object.freeze([0, 20, -18]) }),
  complementary: Object.freeze({ label: 'Complementary', offsets: Object.freeze([0, 180, 0]) }),
  split_complementary: Object.freeze({ label: 'Split complementary', offsets: Object.freeze([0, 150, -150]) }),
  triadic: Object.freeze({ label: 'Triadic', offsets: Object.freeze([0, 120, -120]) }),
  mixed_temperature: Object.freeze({ label: 'Mixed temperature', offsets: null }),
  warm_key_cool_shadow: named('Warm key, cool shadow', 'Tungsten key against skylight through a steel-blue filter.', {
    white: 4200,
    key: { source: 'tungsten' }, fill: { kelvin: 9000, duv: 0.016, gel: 'steel_blue' }, rim: { kelvin: 7500, duv: 0.012, gel: 'steel_blue' },
    ambient: { kelvin: 9000, duv: 0.016, gel: 'steel_blue' }, practical: { source: 'tungsten' },
    levels: { key: 0.96, fill: 1.16, ambient: 1.24 },
  }),
  moon_and_candle: named('Moon and candle', 'Moonlight filter on the key, one candle in the frame.', {
    key: { source: 'moon', gel: ['moonlight', 'moonlight'] }, fill: { source: 'moon', gel: ['moonlight', 'moonlight'] }, rim: { source: 'beeswax_candle' },
    ambient: { source: 'moon', gel: ['moonlight', 'moonlight'] }, practical: { source: 'beeswax_candle' },
    levels: { key: 0.86, fill: 0.9, ambient: 0.86, practical: 1.12 },
  }),
  sodium_and_ink: named('Sodium street and ink', 'Low-pressure sodium key, mercury lamp on the edges, ink-blue night.', {
    white: 4000,
    key: { source: 'sodium_low', duv: 0.010 }, fill: { source: 'moon', gel: ['lavender', 'lavender'] }, rim: { source: 'mercury' },
    ambient: { source: 'moon', gel: ['lavender', 'lavender'] }, practical: { source: 'sodium_low' },
    levels: { key: 1.14, fill: 0.86, ambient: 0.58 },
  }),
  rose_dawn: named('Rose dawn', 'First sun through a rose filter, lavender sky in the shadows.', {
    white: 5000,
    key: { kelvin: 5600, gel: ['rose', 'rose'] }, fill: { kelvin: 7000, gel: 'lavender' }, rim: { kelvin: 3000, gel: 'rose' },
    ambient: { kelvin: 6500, gel: ['lavender', 'rose'] }, practical: { source: 'tungsten' },
    levels: { key: 1.06, fill: 1.05, ambient: 1.16 },
  }),
  verdigris_and_brass: named('Verdigris and brass', 'Gas mantles with their green cast, sea-green filter in the shadows.', {
    key: { source: 'gas_mantle', kelvin: 2600, duv: 0.022 }, fill: { kelvin: 5600, duv: 0.010, gel: ['sea_green', 'sea_green'] }, rim: { kelvin: 5600, duv: 0.010, gel: 'sea_green' },
    ambient: { kelvin: 5600, duv: 0.010, gel: ['sea_green', 'sea_green'] }, practical: { source: 'gas_mantle', kelvin: 2600, duv: 0.022 },
    levels: { key: 0.95, fill: 0.96, ambient: 0.92 },
  }),
  crimson_dusk: named('Crimson dusk', 'Last red light, plum shadows.', {
    key: { kelvin: 1500, duv: -0.02, gel: ['rose', 'rose'] }, fill: { kelvin: 6500, gel: ['lavender', 'rose', 'rose'] }, rim: { kelvin: 1500, duv: -0.01, gel: 'rose' },
    ambient: { kelvin: 6500, gel: ['lavender', 'rose', 'rose'] }, practical: { source: 'kerosene_lamp' },
    levels: { key: 0.82, fill: 0.8, ambient: 0.72 },
  }),
  cold_fluorescent_and_tungsten: named('Cold fluorescent and tungsten', 'Cool tubes pushed with a sea-green filter, tungsten in the frame.', {
    white: 4000,
    key: { source: 'fluorescent', kelvin: 6000, duv: 0.008, gel: 'sea_green' }, fill: { source: 'fluorescent', kelvin: 6000, duv: 0.008, gel: 'sea_green' }, rim: { source: 'tungsten' },
    ambient: { source: 'fluorescent', kelvin: 6000, duv: 0.008, gel: 'sea_green' }, practical: { source: 'tungsten' },
    levels: { key: 1.02, ambient: 1.05, practical: 1.1 },
  }),
  firelight_and_deep_blue: named('Firelight and deep blue', 'Low embers for a key, evening sky filtered to deep blue.', {
    white: 5600,
    key: { source: 'hearth', kelvin: 1600 }, fill: { source: 'tungsten', gel: ['ctb_double', 'ctb_double'] }, rim: { source: 'hearth', kelvin: 1600 },
    ambient: { source: 'tungsten', gel: ['ctb_double', 'ctb_double'] }, practical: { source: 'hearth', kelvin: 1600 },
    levels: { key: 0.90, fill: 1.02, ambient: 0.94, practical: 1.1 },
  }),
});

export const SCHEME_ROLES = Object.freeze(['key', 'fill', 'rim', 'ambient', 'practical']);
const GEOMETRIC_CHROMA = Object.freeze({ restrained: 0.10, moderate: 0.15, vivid: 0.21 });
const GEOMETRIC_LIGHTNESS = Object.freeze({ restrained: 0.86, moderate: 0.78, vivid: 0.70 });

// Fits an OKLCH colour into the display gamut by reducing chroma only.
function oklchLinear(L, C, h) {
  let lo = 0;
  let hi = C;
  let out = oklabToLinear(oklchToOklab([L, C, h]));
  const ok = (v) => v[0] >= -1e-4 && v[1] >= -1e-4 && v[2] >= -1e-4 && v[0] <= 1.0001 && v[1] <= 1.0001 && v[2] <= 1.0001;
  if (!ok(out)) {
    for (let i = 0; i < 20; i++) {
      const mid = 0.5 * (lo + hi);
      out = oklabToLinear(oklchToOklab([L, mid, h]));
      if (ok(out)) lo = mid;
      else hi = mid;
    }
    out = oklabToLinear(oklchToOklab([L, lo, h]));
  }
  return [clamp(out[0]), clamp(out[1]), clamp(out[2])];
}

const SCHEME_ADAPTATION = 0.8;

// The light a named scheme's role stands for, as the camera sees it, before any budget.
function groundedColor(spec, white) {
  const src = spec.source ? resolveLightSource(spec.source) : null;
  let c = src?.chroma && spec.kelvin === undefined
    ? [src.chroma[0], src.chroma[1], src.chroma[2]]
    : chromaticityToLinear({ kelvin: spec.kelvin ?? src.kelvin.value, duv: spec.duv ?? src?.duv ?? 0 });
  if (spec.gel) c = applyGel(c, spec.gel).color;
  return peakNormalize(whiteBalance(c, white, SCHEME_ADAPTATION));
}

/**
 * Builds key, fill, rim, ambient, and practical colours for a scheme.
 *
 *   strength     'restrained' (default, the house look), 'moderate', or 'vivid'; see
 *                `LIGHT_STRENGTHS`. Geometric schemes also raise their default chroma
 *   keyHue       OKLCH hue of the key in degrees (default: the house warm hue, 71)
 *   lightness, chroma   shared OKLCH lightness and chroma of all three lights
 *   keyKelvin, fillKelvin, practicalKelvin   used by `mixed_temperature`
 *   constrained  true keeps the result inside the budget of `strength` (default); false
 *                allows any hue at the requested chroma
 */
export function buildLightScheme(name, opts = {}) {
  const fn = 'buildLightScheme';
  if (typeof name !== 'string' || !Object.hasOwn(LIGHT_SCHEMES, name)) {
    throw new RangeError(`${fn}: unknown scheme "${String(name)}" (expected ${Object.keys(LIGHT_SCHEMES).join(', ')})`);
  }
  const {
    keyHue = HOUSE_LIGHT_ENVELOPE.warm.hue,
    strength = 'restrained',
    lightness = GEOMETRIC_LIGHTNESS[strength],
    chroma = GEOMETRIC_CHROMA[strength],
    keyKelvin = 3000,
    fillKelvin = 9000,
    practicalKelvin = 2200,
    constrained = true,
    theme = undefined,
  } = opts;
  strengthOf(strength, fn);
  if (!Number.isFinite(keyHue)) throw new RangeError(`${fn}: keyHue must be finite`);
  if (!(lightness >= 0.3 && lightness <= 0.98)) throw new RangeError(`${fn}: lightness must be in [0.3, 0.98]`);
  if (!(chroma >= 0 && chroma <= 0.3)) throw new RangeError(`${fn}: chroma must be in [0, 0.3]`);
  const def = LIGHT_SCHEMES[name];
  const colors = {};
  if (def.roles) {
    for (const role of SCHEME_ROLES) colors[role] = groundedColor(def.roles[role], def.white);
  } else {
    const [key, fill, practical] = def.offsets
      ? def.offsets.map((d) => peakNormalize(oklchLinear(lightness, chroma, (((keyHue + d) % 360) + 360) % 360)))
      : [keyKelvin, fillKelvin, practicalKelvin].map((k) => chromaticityToLinear({ kelvin: k }));
    Object.assign(colors, { key, fill, rim: fill, ambient: fill, practical });
  }
  const out = { name, strength, constrained: Boolean(constrained) };
  for (const role of SCHEME_ROLES) {
    out[role] = Object.freeze(constrained ? constrainLightColor(colors[role], { theme, strength, role }) : [...colors[role]]);
  }
  return Object.freeze(out);
}

const SHOULDER_MAX_LINEAR = 0.892;

/**
 * Re-colours any mood with a scheme. At `restrained` every light keeps its luminance, so
 * contrast and exposure stay as authored; stronger settings add the level budget of
 * `LIGHT_STRENGTHS` and the scheme's own contrast. Returns a frozen `MOODS`-compatible preset
 * with an extra `rim` light, which only `schemeRim` turns into a slot.
 */
export function applyLightScheme(moodOrName, schemeOrName, opts = {}) {
  const fn = 'applyLightScheme';
  const base =
    typeof moodOrName === 'string' ? (MOODS[moodOrName] ?? EXTENDED_MOODS[moodOrName]) : moodOrName;
  if (!base?.key || !base?.fill || !base?.practical || !base?.hemi) {
    throw new RangeError(`${fn}: unknown mood "${String(moodOrName)}"`);
  }
  const scheme = typeof schemeOrName === 'string' ? buildLightScheme(schemeOrName, opts) : schemeOrName;
  if (!scheme?.key || !scheme?.fill || !scheme?.practical) throw new RangeError(`${fn}: invalid scheme`);

  // Preserve luminous output: the colour changes, intensity absorbs the difference.
  const strength = scheme.strength ?? 'restrained';
  const budgets = strengthOf(strength, fn);
  const shaped = strength === 'restrained' ? null : LIGHT_SCHEMES[scheme.name]?.levels;
  // Budgets are lightness ratios; OKLab lightness is the cube root of luminance.
  const level = (role) => (budgets[role].lightness * (shaped?.[role] ?? 1)) ** 3;
  const recolor = (light, target, gain) => {
    const color = [target[0] * SHOULDER_MAX_LINEAR, target[1] * SHOULDER_MAX_LINEAR, target[2] * SHOULDER_MAX_LINEAR];
    return { color, intensity: (light.intensity * linearLuminance(light.color) * gain) / Math.max(1e-6, linearLuminance(color)) };
  };
  const tintAmbient = (color, target, amount) => {
    const A = oklabToOklch(linearToOklab(color));
    const B = oklabToOklch(linearToOklab(target));
    return oklchLinear(A[0], B[1] * amount, B[2]).map((v) => Math.min(v, SHOULDER_MAX_LINEAR));
  };

  let hemi;
  if (strength === 'restrained') {
    hemi = {
      sky: tintAmbient(base.hemi.sky, scheme.fill, 0.45),
      ground: tintAmbient(base.hemi.ground, scheme.key, 0.25),
      intensity: base.hemi.intensity,
    };
  } else {
    // Coloured shadows: the ambient takes its full budget, the ground half of the key's hue.
    const sky = recolor({ color: base.hemi.sky, intensity: base.hemi.intensity }, scheme.ambient, level('ambient'));
    const mixed = mixLightColors([{ color: scheme.ambient, weight: 1 }, { color: scheme.key, weight: 1 }]);
    const share = linearLuminance(base.hemi.ground) / Math.max(1e-6, linearLuminance(base.hemi.sky));
    const y = (linearLuminance(sky.color) * share) / Math.max(1e-6, linearLuminance(mixed));
    hemi = { sky: sky.color, ground: mixed.map((v) => v * y), intensity: sky.intensity };
  }
  const rimColor = scheme.rim ?? scheme.fill;
  const freeze = (o) => {
    for (const v of Object.values(o)) if (v && typeof v === 'object') freeze(v);
    return Object.freeze(o);
  };
  return freeze({
    label: `${base.label} (${LIGHT_SCHEMES[scheme.name]?.label ?? 'Scheme'})`,
    hemi,
    key: { ...recolor(base.key, scheme.key, level('key')), dir: [...base.key.dir] },
    fill: { ...recolor(base.fill, scheme.fill, level('fill')), dir: [...base.fill.dir] },
    practical: { ...recolor(base.practical, scheme.practical, level('practical')), distance: base.practical.distance, decay: base.practical.decay },
    air: { beam: base.air?.beam ?? 0.085, ribbon: base.air?.ribbon ?? 0.22 },
    rim: recolor(base.key, rimColor, level('rim')),
    scheme: { name: scheme.name ?? null, strength },
  });
}

/**
 * Spot slot for a graded mood's rim light, aimed at `subject` from behind.
 * `azimuth` is where the light stands (0 = stage front); illuminance at the subject follows
 * the rim budget whatever the distance.
 */
export function schemeRim(graded, { subject = [0, 1.2, 0], azimuth = 160, elevation = 38, distance = 3, angle = 0.42, penumbra = 0.8 } = {}) {
  const fn = 'schemeRim';
  if (!graded?.rim) throw new RangeError(`${fn}: expected a preset from applyLightScheme`);
  if (!Array.isArray(subject) || subject.length !== 3 || !subject.every(Number.isFinite)) throw new RangeError(`${fn}: subject must be a position`);
  if (!(distance > 0) || !Number.isFinite(azimuth) || !Number.isFinite(elevation)) throw new RangeError(`${fn}: azimuth, elevation, and a positive distance are required`);
  const az = (azimuth * Math.PI) / 180;
  const el = (elevation * Math.PI) / 180;
  return {
    color: [...graded.rim.color],
    intensity: graded.rim.intensity * distance * distance,
    pos: [
      subject[0] + distance * Math.cos(el) * Math.sin(az),
      subject[1] + distance * Math.sin(el),
      subject[2] + distance * Math.cos(el) * Math.cos(az),
    ],
    target: [...subject],
    distance: 0,
    angle,
    penumbra,
    decay: 2,
  };
}
