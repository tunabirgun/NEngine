/**
 * NEngine Theme System
 *
 * Provides built-in themes, OKLab/OKLCH perceptual color conversion and
 * blending, WCAG 2.1 luminance/contrast validation, strict swatch resolution,
 * and immutable custom theme creation via createTheme().
 */

import { nightStudyTheme, NIGHT_STUDY_THEME } from './night_study.js';
import { archivalPaperTheme, ARCHIVAL_PAPER_THEME } from './archival_paper.js';

export {
  nightStudyTheme,
  NIGHT_STUDY_THEME,
  archivalPaperTheme,
  ARCHIVAL_PAPER_THEME,
};

export const THEMES = Object.freeze({
  night_study: nightStudyTheme,
  archival_paper: archivalPaperTheme,
});

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const ACHROMATIC_CHROMA_EPS = 1e-6;
const HEX_RE = /^#?(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function clamp01(v) {
  return v <= 0 ? 0 : v >= 1 ? 1 : v;
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

function isPlainObject(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, override) {
  if (override === undefined) return structuredClone(base);
  if (Array.isArray(override)) return structuredClone(override);
  if (!isPlainObject(base) || !isPlainObject(override)) return override;
  const out = {};
  for (const key of Object.keys(base)) {
    out[key] = structuredClone(base[key]);
  }
  for (const key of Object.keys(override)) {
    const ov = override[key];
    if (ov === undefined) continue;
    out[key] = isPlainObject(out[key]) && isPlainObject(ov)
      ? deepMerge(out[key], ov)
      : structuredClone(ov);
  }
  return out;
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const value of Object.values(obj)) {
      deepFreeze(value);
    }
  }
  return obj;
}

// ---------------------------------------------------------------------------
// Hex <-> sRGB <-> Linear RGB <-> OKLab / OKLCH Color Space Math
// ---------------------------------------------------------------------------

export function normalizeHex(hex) {
  if (typeof hex !== 'string' || !HEX_RE.test(hex.trim())) {
    throw new RangeError(`Invalid hex color: ${String(hex)}`);
  }
  let clean = hex.trim().replace(/^#/, '');
  if (clean.length === 3) {
    clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
  }
  return `#${clean.toUpperCase()}`;
}

export function parseHexColor(hex) {
  const norm = normalizeHex(hex);
  const n = parseInt(norm.slice(1), 16);
  return [
    ((n >> 16) & 255) / 255,
    ((n >> 8) & 255) / 255,
    (n & 255) / 255,
  ];
}

export function rgb01ToHex([r, g, b]) {
  const toByte = (c) => Math.round(clamp01(c) * 255).toString(16).padStart(2, '0');
  return `#${toByte(r)}${toByte(g)}${toByte(b)}`.toUpperCase();
}

export function srgbToLinearChannel(c) {
  const cl = clamp01(c);
  return cl <= 0.04045 ? cl / 12.92 : Math.pow((cl + 0.055) / 1.055, 2.4);
}

export function linearToSrgbChannel(c) {
  const cl = clamp01(c);
  return cl <= 0.0031308 ? 12.92 * cl : 1.055 * Math.pow(cl, 1.0 / 2.4) - 0.055;
}

export function hexToLinear(hex) {
  const [r, g, b] = parseHexColor(hex);
  return [
    srgbToLinearChannel(r),
    srgbToLinearChannel(g),
    srgbToLinearChannel(b),
  ];
}

export function linearToHex([r, g, b]) {
  return rgb01ToHex([
    linearToSrgbChannel(r),
    linearToSrgbChannel(g),
    linearToSrgbChannel(b),
  ]);
}

export function linearToOklab([r, g, b]) {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;
  const l_ = Math.cbrt(Math.max(0, l));
  const m_ = Math.cbrt(Math.max(0, m));
  const s_ = Math.cbrt(Math.max(0, s));
  return [
    0.2104542553 * l_ + 0.7936177850 * m_ - 0.0040720468 * s_,
    1.9779984951 * l_ - 2.4285922050 * m_ + 0.4505937099 * s_,
    0.0259040371 * l_ + 0.7827717662 * m_ - 0.8086757660 * s_,
  ];
}

export function oklabToLinear([L, a, b]) {
  const l_ = L + 0.3963377774 * a + 0.2158037573 * b;
  const m_ = L - 0.1055613458 * a - 0.0638541728 * b;
  const s_ = L - 0.0894841775 * a - 1.2914855480 * b;
  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;
  return [
    +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  ];
}

/**
 * Converts OKLab [L, a, b] to cylindrical OKLCH [L, C, hDeg] with hDeg in [0, 360).
 */
export function oklabToOklch([L, a, b]) {
  const C = Math.hypot(a, b);
  let h = C < ACHROMATIC_CHROMA_EPS ? 0 : Math.atan2(b, a) * RAD_TO_DEG;
  if (h < 0) h += 360;
  return [L, C, h];
}

/**
 * Converts cylindrical OKLCH [L, C, hDeg] to OKLab [L, a, b].
 */
export function oklchToOklab([L, C, hDeg]) {
  const rad = hDeg * DEG_TO_RAD;
  return [L, C * Math.cos(rad), C * Math.sin(rad)];
}

export function hexToOklab(hex) {
  return linearToOklab(hexToLinear(hex));
}

export function oklabToHex(lab) {
  return linearToHex(oklabToLinear(lab));
}

export function hexToOklch(hex) {
  return oklabToOklch(hexToOklab(hex));
}

export function oklchToHex(lch) {
  return linearToHex(oklabToLinear(oklchToOklab(lch)));
}

export function blendOklabLinear(hexA, hexB, t) {
  const u = clamp01(Number(t));
  const [La, aa, ba] = hexToOklab(hexA);
  const [Lb, ab, bb] = hexToOklab(hexB);
  return oklabToLinear([lerp(La, Lb, u), lerp(aa, ab, u), lerp(ba, bb, u)]);
}

export function blendOklab(hexA, hexB, t) {
  return linearToHex(blendOklabLinear(hexA, hexB, t));
}

function interpolateHueDeg(h1, h2, u, hueMethod) {
  let a = ((h1 % 360) + 360) % 360;
  let b = ((h2 % 360) + 360) % 360;
  let delta = b - a;
  if (hueMethod === 'shorter') {
    if (delta > 180) delta -= 360;
    else if (delta < -180) delta += 360;
  } else if (hueMethod === 'longer') {
    if (delta > 0 && delta < 180) delta -= 360;
    else if (delta <= 0 && delta > -180) delta += 360;
  } else if (hueMethod === 'increasing') {
    if (delta < 0) delta += 360;
  } else if (hueMethod === 'decreasing') {
    if (delta > 0) delta -= 360;
  } else {
    throw new RangeError(`Unsupported OKLCH hueMethod "${hueMethod}"`);
  }
  return (((a + delta * u) % 360) + 360) % 360;
}

export function blendOklchLinear(hexA, hexB, t, { hueMethod = 'shorter' } = {}) {
  const u = clamp01(Number(t));
  const [La, Ca, ha] = hexToOklch(hexA);
  const [Lb, Cb, hb] = hexToOklch(hexB);
  const L = lerp(La, Lb, u);
  const C = lerp(Ca, Cb, u);
  let h;
  if (Ca < ACHROMATIC_CHROMA_EPS && Cb < ACHROMATIC_CHROMA_EPS) {
    h = 0;
  } else if (Ca < ACHROMATIC_CHROMA_EPS) {
    h = hb;
  } else if (Cb < ACHROMATIC_CHROMA_EPS) {
    h = ha;
  } else {
    h = interpolateHueDeg(ha, hb, u, hueMethod);
  }
  return oklabToLinear(oklchToOklab([L, C, h]));
}

export function blendOklch(hexA, hexB, t, options = {}) {
  return linearToHex(blendOklchLinear(hexA, hexB, t, options));
}

// ---------------------------------------------------------------------------
// WCAG 2.1 Relative Luminance & Contrast Ratio Validation
// ---------------------------------------------------------------------------

export function relativeLuminance(hex) {
  const [r, g, b] = hexToLinear(hex);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

export function validateThemeContrast(theme, options = {}) {
  const {
    minInkContrast = 4.5,
    minOutlineContrast = 4.5,
    minAccentContrast = 3.0,
    minMutedTextContrast = 4.5,
    minLitContrast = 3.0,
  } = options;

  const p = theme?.palette;
  if (!isPlainObject(p)) {
    throw new TypeError('Theme must provide a palette object');
  }

  const ground = normalizeHex(p.ground);
  const ink = normalizeHex(p.ink);
  const lit = normalizeHex(p.lit);
  const accent = normalizeHex(p.accent);
  const mutedText = normalizeHex(p.mutedText ?? theme?.typography?.unspokenColor ?? p.lit);
  const outline = normalizeHex(theme?.outline?.color ?? p.ink);

  const ratios = {
    inkOnGround: Number(contrastRatio(ink, ground).toFixed(2)),
    outlineOnGround: Number(contrastRatio(outline, ground).toFixed(2)),
    accentOnGround: Number(contrastRatio(accent, ground).toFixed(2)),
    mutedTextOnGround: Number(contrastRatio(mutedText, ground).toFixed(2)),
    litOnGround: Number(contrastRatio(lit, ground).toFixed(2)),
  };

  const violations = [];
  if (ratios.inkOnGround < minInkContrast) {
    violations.push(
      `palette.ink (${ink}) vs palette.ground (${ground}) contrast ${ratios.inkOnGround}:1 < ${minInkContrast}:1`,
    );
  }
  if (ratios.outlineOnGround < minOutlineContrast) {
    violations.push(
      `outline.color (${outline}) vs palette.ground (${ground}) contrast ${ratios.outlineOnGround}:1 < ${minOutlineContrast}:1`,
    );
  }
  if (ratios.accentOnGround < minAccentContrast) {
    violations.push(
      `palette.accent (${accent}) vs palette.ground (${ground}) contrast ${ratios.accentOnGround}:1 < ${minAccentContrast}:1`,
    );
  }
  if (ratios.mutedTextOnGround < minMutedTextContrast) {
    violations.push(
      `palette.mutedText (${mutedText}) vs palette.ground (${ground}) contrast ${ratios.mutedTextOnGround}:1 < ${minMutedTextContrast}:1`,
    );
  }
  if (ratios.litOnGround < minLitContrast) {
    violations.push(
      `palette.lit (${lit}) vs palette.ground (${ground}) contrast ${ratios.litOnGround}:1 < ${minLitContrast}:1`,
    );
  }

  return {
    valid: violations.length === 0,
    ratios,
    violations,
  };
}

// ---------------------------------------------------------------------------
// Theme Registry, Strict Swatch Lookup & Custom Theme Factory
// ---------------------------------------------------------------------------

export function getTheme(id) {
  if (typeof id !== 'string' || !Object.hasOwn(THEMES, id)) {
    throw new RangeError(
      `Unknown theme "${String(id)}". Available themes: ${Object.keys(THEMES).join(', ')}`,
    );
  }
  return THEMES[id];
}

export function resolveSwatch(theme, swatchName) {
  const swatches = theme?.swatches;
  if (!isPlainObject(swatches) || !Object.hasOwn(swatches, swatchName)) {
    const validKeys = isPlainObject(swatches) ? Object.keys(swatches).join(', ') : '(none)';
    throw new RangeError(
      `Unknown swatch "${String(swatchName)}" for theme "${theme?.id ?? 'custom'}". Valid swatches: ${validKeys}`,
    );
  }
  return swatches[swatchName];
}

function validateThemeParameters(theme) {
  const grain = theme?.surface?.grainAmplitude;
  if (typeof grain !== 'number' || !Number.isFinite(grain) || grain < 0 || grain > 0.05) {
    throw new RangeError(`surface.grainAmplitude must be within [0, 0.05], got ${String(grain)}`);
  }

  const start = theme?.post?.highlightShoulderStart;
  const asym = theme?.post?.highlightAsymptote;
  if (
    typeof start !== 'number' ||
    typeof asym !== 'number' ||
    !Number.isFinite(start) ||
    !Number.isFinite(asym) ||
    !(start > 0 && start < asym && asym <= 1.0)
  ) {
    throw new RangeError(
      `post highlight shoulder requires 0 < start (${start}) < asymptote (${asym}) <= 1.0`,
    );
  }

  for (const [key, hex] of Object.entries(theme.palette)) {
    theme.palette[key] = normalizeHex(hex);
  }
  if (theme.outline?.color) {
    theme.outline.color = normalizeHex(theme.outline.color);
  }
  if (isPlainObject(theme.swatches)) {
    for (const [name, pair] of Object.entries(theme.swatches)) {
      if (!isPlainObject(pair) || !pair.lit || !pair.shaded) {
        throw new TypeError(`Swatch "${name}" must define { lit, shaded } hex colors`);
      }
      theme.swatches[name] = {
        lit: normalizeHex(pair.lit),
        shaded: normalizeHex(pair.shaded),
      };
    }
  }
}

export function createTheme(baseOrId = nightStudyTheme, overrides = {}, options = {}) {
  const base = typeof baseOrId === 'string' ? getTheme(baseOrId) : baseOrId;
  if (!isPlainObject(base) || !isPlainObject(base.palette)) {
    throw new TypeError('createTheme requires a valid base theme object or registered theme id');
  }

  const merged = deepMerge(base, overrides);
  validateThemeParameters(merged);

  const contrast = validateThemeContrast(merged, options);
  if (options.strict !== false && !contrast.valid) {
    throw new RangeError(
      `Theme "${merged.id ?? 'custom'}" failed WCAG 2.1 contrast validation:\n  - ${contrast.violations.join('\n  - ')}`,
    );
  }

  merged.contrast = contrast.ratios;
  return deepFreeze(merged);
}
