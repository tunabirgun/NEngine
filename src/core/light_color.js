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

/**
 * Compresses a light colour into the house envelope. Hue is preserved; chroma rolls off
 * smoothly toward the limit for that hue, so sweeps never jump. Returns a peak-normalised
 * triple.
 */
export function constrainLightColor(color, { theme = undefined } = {}) {
  const c = peakNormalize(toColor(color, 'constrainLightColor'));
  const [L, C, h] = oklabToOklch(linearToOklab(c));
  const limit = houseChromaLimit(h, theme);
  const start = 0.7 * limit;
  if (C <= start) return c;
  const span = limit - start;
  const rolled = start + span * (1 - Math.exp(-(C - start) / span));
  const out = oklabToLinear(oklchToOklab([L, rolled, h]));
  return peakNormalize([Math.max(0, out[0]), Math.max(0, out[1]), Math.max(0, out[2])]);
}

/** True when a colour already sits inside the house envelope (with a small tolerance). */
export function isWithinHouseLook(color, { theme = undefined, tolerance = 0.006 } = {}) {
  const [, C, h] = oklabToOklch(linearToOklab(peakNormalize(toColor(color, 'isWithinHouseLook'))));
  return C <= houseChromaLimit(h, theme) + tolerance;
}

// ── Light Schemes ───────────────────────────────────────────────────────────

export const LIGHT_SCHEMES = Object.freeze({
  monochrome: Object.freeze({ label: 'Monochrome', offsets: Object.freeze([0, 0, 0]) }),
  analogous: Object.freeze({ label: 'Analogous', offsets: Object.freeze([0, 20, -18]) }),
  complementary: Object.freeze({ label: 'Complementary', offsets: Object.freeze([0, 180, 0]) }),
  split_complementary: Object.freeze({ label: 'Split complementary', offsets: Object.freeze([0, 150, -150]) }),
  triadic: Object.freeze({ label: 'Triadic', offsets: Object.freeze([0, 120, -120]) }),
  mixed_temperature: Object.freeze({ label: 'Mixed temperature', offsets: null }),
});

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

/**
 * Builds key, fill, and practical colours for a named scheme.
 *
 *   keyHue       OKLCH hue of the key in degrees (default: the house warm hue, 71)
 *   lightness, chroma   shared OKLCH lightness and chroma of all three lights
 *   keyKelvin, fillKelvin, practicalKelvin   used by `mixed_temperature`
 *   constrained  true keeps the result inside the house envelope (default); false allows
 *                any hue at the requested chroma
 */
export function buildLightScheme(name, opts = {}) {
  const fn = 'buildLightScheme';
  if (typeof name !== 'string' || !Object.hasOwn(LIGHT_SCHEMES, name)) {
    throw new RangeError(`${fn}: unknown scheme "${String(name)}" (expected ${Object.keys(LIGHT_SCHEMES).join(', ')})`);
  }
  const {
    keyHue = HOUSE_LIGHT_ENVELOPE.warm.hue,
    lightness = 0.86,
    chroma = 0.10,
    keyKelvin = 3000,
    fillKelvin = 9000,
    practicalKelvin = 2200,
    constrained = true,
    theme = undefined,
  } = opts;
  if (!Number.isFinite(keyHue)) throw new RangeError(`${fn}: keyHue must be finite`);
  if (!(lightness >= 0.3 && lightness <= 0.98)) throw new RangeError(`${fn}: lightness must be in [0.3, 0.98]`);
  if (!(chroma >= 0 && chroma <= 0.3)) throw new RangeError(`${fn}: chroma must be in [0, 0.3]`);
  const offsets = LIGHT_SCHEMES[name].offsets;
  let colors;
  if (offsets) {
    colors = offsets.map((d) => peakNormalize(oklchLinear(lightness, chroma, (((keyHue + d) % 360) + 360) % 360)));
  } else {
    colors = [keyKelvin, fillKelvin, practicalKelvin].map((k) => chromaticityToLinear({ kelvin: k }));
  }
  if (constrained) colors = colors.map((c) => constrainLightColor(c, { theme }));
  return Object.freeze({
    name,
    constrained: Boolean(constrained),
    key: Object.freeze(colors[0]),
    fill: Object.freeze(colors[1]),
    practical: Object.freeze(colors[2]),
  });
}

const SHOULDER_MAX_LINEAR = 0.892;

/**
 * Re-colours any mood with a scheme while keeping its luminance on every light, so contrast
 * and exposure stay as authored. Returns a frozen `MOODS`-compatible preset.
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
  const recolor = (light, target, mix = 1) => {
    const from = linearLuminance(light.color);
    let c = target;
    if (mix < 1) {
      const A = linearToOklab(peakNormalize(light.color));
      const B = linearToOklab(target);
      const m = oklabToLinear([A[0] + (B[0] - A[0]) * mix, A[1] + (B[1] - A[1]) * mix, A[2] + (B[2] - A[2]) * mix]);
      c = peakNormalize([Math.max(0, m[0]), Math.max(0, m[1]), Math.max(0, m[2])]);
    }
    const color = [c[0] * SHOULDER_MAX_LINEAR, c[1] * SHOULDER_MAX_LINEAR, c[2] * SHOULDER_MAX_LINEAR];
    return { color, intensity: (light.intensity * from) / Math.max(1e-6, linearLuminance(color)) };
  };
  const tintAmbient = (color, target, amount) => {
    const A = oklabToOklch(linearToOklab(color));
    const B = oklabToOklch(linearToOklab(target));
    return oklchLinear(A[0], B[1] * amount, B[2]).map((v) => Math.min(v, SHOULDER_MAX_LINEAR));
  };

  const freeze = (o) => {
    for (const v of Object.values(o)) if (v && typeof v === 'object') freeze(v);
    return Object.freeze(o);
  };
  return freeze({
    label: `${base.label} (${LIGHT_SCHEMES[scheme.name]?.label ?? 'Scheme'})`,
    hemi: {
      sky: tintAmbient(base.hemi.sky, scheme.fill, 0.45),
      ground: tintAmbient(base.hemi.ground, scheme.key, 0.25),
      intensity: base.hemi.intensity,
    },
    key: { ...recolor(base.key, scheme.key), dir: [...base.key.dir] },
    fill: { ...recolor(base.fill, scheme.fill), dir: [...base.fill.dir] },
    practical: { ...recolor(base.practical, scheme.practical), distance: base.practical.distance, decay: base.practical.decay },
    air: { beam: base.air?.beam ?? 0.085, ribbon: base.air?.ribbon ?? 0.22 },
  });
}
