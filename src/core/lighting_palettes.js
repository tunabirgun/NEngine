/**
 * NEngine Physical Kelvin Palette, OKLCH Mood Grading & Motivated Fixtures
 *
 * Works seamlessly with NEngine's constant 13-slot `createLightingRig` without
 * allocating a single `THREE.Light` inside any fixture:
 *
 *   1. `kelvinToLinear` / `kelvinToHex` — Smooth C-infinity CIE 1931 Planckian
 *                                         blackbody conversion (1000K..25000K,
 *                                         strictly monotonic B/R, smooth across 6600K)
 *   2. `HUE_GRADE_PRESETS`              — Frozen 7 OKLCH tonal grade presets
 *   3. `gradeMoodByHue`                 — Produces deep-frozen MOODS-compatible
 *                                         presets (unit dir, decay === 2.0, sRGB <= 243)
 *   4. `EXTENDED_MOODS`                 — Frozen 10 architectural & atmospheric moods
 *   5. `assignPracticalSlots`           — Deterministic static priority-desc + id-asc
 *                                         mapper onto fixed 8-point / 2-spot pool
 *   6. `createPracticalFixtureLight`    — Bridges fixture live dimmer/kelvin/hue state
 *                                         into `{ id, priority, point, spot, beam }`
 *   7. `createPendantLamp`              — Watertight rolled-rim pendant (`brass_dome`,
 *                                         `industrial`, `atelier_bell`, `mounted: true`)
 *   8. `createWallSconce`               — Brass backplate + curved arm + frosted glass
 *   9. `createFestoonStringLights`      — True `cosh` catenary cable & bulbs (`setWind`,
 *                                         at most 1 aggregate practical anchor)
 *  10. `createFloorTorchiere`           — Grounded standing uplight (`y = 0`, `tagFurniture`)
 *  11. `LIGHTING_FIXTURES_CATALOG`      — Frozen manifest exporting all 4 fixtures
 */

import * as T from './three.js';
import { clamp, lerp, pi, tau, sin, cos, DEG } from './math.js';
import { MOODS, LIGHT_SLOTS, FX_SLOTS } from './lighting_rig.js';
import {
  linearToOklab,
  oklabToLinear,
  oklabToOklch,
  oklchToOklab,
  linearToHex,
  hexToLinear,
} from '../themes/index.js';
import { tagProp, tagFurniture } from '../validation/spatial_tags.js';
import { uid, seat, solidSpan, expose } from '../library/common.js';
import { paintGlow, tagEmitter } from './emitter_tags.js';

// Max linear channel whose 8-bit sRGB encoding is strictly <= 243 (0.892 -> 242).
const SHOULDER_MAX_LINEAR = 0.892;
const KELVIN_MIN = 1000;
const KELVIN_MAX = 25000;
const PLANCK_C2_NM_K = 1.438776877e7;

// ── Validation & Deep-Freeze Utilities ───────────────────────────────────────

function assertFiniteRange(value, min, max, label, fnName) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new RangeError(`${fnName}: ${label} must be finite within [${min}, ${max}] (got ${String(value)})`);
  }
  return value;
}

function assertIntegerRange(value, min, max, label, fnName) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(`${fnName}: ${label} must be an integer within [${min}, ${max}] (got ${String(value)})`);
  }
  return value;
}

function assertEnum(value, allowed, label, fnName) {
  if (typeof value !== 'string' || !allowed.includes(value)) {
    throw new RangeError(`${fnName}: invalid ${label} "${String(value)}" (expected one of: ${allowed.join(', ')})`);
  }
  return value;
}

function assertVec3(vec, label, fnName) {
  if (!Array.isArray(vec) || vec.length < 3) {
    throw new RangeError(`${fnName}: ${label} must be a 3-element numeric array`);
  }
  for (let i = 0; i < 3; i++) {
    if (typeof vec[i] !== 'number' || !Number.isFinite(vec[i])) {
      throw new RangeError(`${fnName}: ${label}[${i}] must be finite (got ${String(vec[i])})`);
    }
  }
  return [vec[0], vec[1], vec[2]];
}

function assertPlacementOpts(opts, fnName) {
  if (opts.x !== undefined) assertFiniteRange(opts.x, -1e4, 1e4, 'x', fnName);
  if (opts.y !== undefined) assertFiniteRange(opts.y, -1e4, 1e4, 'y', fnName);
  if (opts.z !== undefined) assertFiniteRange(opts.z, -1e4, 1e4, 'z', fnName);
  if (opts.yaw !== undefined) assertFiniteRange(opts.yaw, -1e4, 1e4, 'yaw', fnName);
}

function deepFreeze(obj) {
  if (obj && typeof obj === 'object' && !Object.isFrozen(obj)) {
    Object.freeze(obj);
    for (const v of Object.values(obj)) {
      deepFreeze(v);
    }
  }
  return obj;
}

function normalizeDir(d) {
  const len = Math.hypot(d[0], d[1], d[2]);
  if (!Number.isFinite(len) || len < 1e-8) {
    return [0, 1, 0];
  }
  return [d[0] / len, d[1] / len, d[2] / len];
}

function direction(azimuthDeg, elevationDeg) {
  const az = azimuthDeg * DEG;
  const el = elevationDeg * DEG;
  return normalizeDir([Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)]);
}

function clampLinearShoulder(rgb, maxChannel = SHOULDER_MAX_LINEAR) {
  const r = Math.max(0, rgb[0]);
  const g = Math.max(0, rgb[1]);
  const b = Math.max(0, rgb[2]);
  const peak = Math.max(r, g, b);
  if (peak > maxChannel && peak > 1e-8) {
    const s = maxChannel / peak;
    return [r * s, g * s, b * s];
  }
  return [clamp(r, 0, maxChannel), clamp(g, 0, maxChannel), clamp(b, 0, maxChannel)];
}

// ── Smooth Physical CIE 1931 Planckian Blackbody Locus ───────────────────────

// Wyman, Sloan, & Shirley (2013) analytical CIE 1931 2-deg color matching functions.
function cieX(lam) {
  const t1 = (lam - 442.0) * (lam < 442.0 ? 0.0624 : 0.0374);
  const t2 = (lam - 599.8) * (lam < 599.8 ? 0.0264 : 0.0323);
  const t3 = (lam - 501.1) * (lam < 501.1 ? 0.0490 : 0.0382);
  return 0.362 * Math.exp(-0.5 * t1 * t1) + 1.056 * Math.exp(-0.5 * t2 * t2) - 0.065 * Math.exp(-0.5 * t3 * t3);
}

function cieY(lam) {
  const t1 = (lam - 568.8) * (lam < 568.8 ? 0.0213 : 0.0247);
  const t2 = (lam - 530.9) * (lam < 530.9 ? 0.0613 : 0.0322);
  return 0.821 * Math.exp(-0.5 * t1 * t1) + 0.286 * Math.exp(-0.5 * t2 * t2);
}

function cieZ(lam) {
  const t1 = (lam - 437.0) * (lam < 437.0 ? 0.0845 : 0.0278);
  const t2 = (lam - 459.0) * (lam < 459.0 ? 0.0385 : 0.0725);
  return 1.217 * Math.exp(-0.5 * t1 * t1) + 0.681 * Math.exp(-0.5 * t2 * t2);
}

const SPECTRAL_SAMPLES = (() => {
  const arr = [];
  for (let lam = 380; lam <= 780; lam += 10) {
    const invLam5 = Math.pow(550 / lam, 5);
    arr.push({
      lam,
      invLam5,
      x: cieX(lam),
      y: cieY(lam),
      z: cieZ(lam),
    });
  }
  return arr;
})();

function rawPlanckLinear(kelvin) {
  let X = 0;
  let Y = 0;
  let Z = 0;
  const refExp = PLANCK_C2_NM_K / (550 * kelvin);
  for (let i = 0; i < SPECTRAL_SAMPLES.length; i++) {
    const s = SPECTRAL_SAMPLES[i];
    const arg = PLANCK_C2_NM_K / (s.lam * kelvin);
    // Shift exponent by refExp so all intermediate exponentials stay well-scaled at 1000K..25000K.
    const denom = Math.exp(arg - refExp) - Math.exp(-refExp);
    const rad = s.invLam5 / denom;
    X += rad * s.x;
    Y += rad * s.y;
    Z += rad * s.z;
  }
  const invY = 1 / Math.max(1e-12, Y);
  const xn = X * invY;
  const zn = Z * invY;
  // Standard IEC 61966-2-1 CIE XYZ -> linear Rec.709 / sRGB
  const r = +3.2404542 * xn - 1.5371385 - 0.4985314 * zn;
  const g = -0.9692660 * xn + 1.8760108 + 0.0415560 * zn;
  const b = +0.0556434 * xn - 0.2040259 + 1.0572252 * zn;
  return [r, g, b];
}

// Calibrate white balance so D65 (6504K) maps cleanly to neutral [1, 1, 1] without any piecewise kink.
const PLANCK_D65_REF = rawPlanckLinear(6504);

function softPositive(v, k = 0.028) {
  return 0.5 * (v + Math.sqrt(v * v + k * k));
}

/**
 * Smooth continuous Planckian blackbody color temperature conversion into
 * normalized linear RGB `[r, g, b]` in `[0, 1]`. Strictly monotonic `B/R` ratio
 * across `1000K..25000K` and smooth across `6600K` with zero green discontinuity.
 * Throws `RangeError` for non-finite values or `< 1000` / `> 25000`.
 */
export function kelvinToLinear(kelvin) {
  assertFiniteRange(kelvin, KELVIN_MIN, KELVIN_MAX, 'kelvin', 'kelvinToLinear');
  const raw = rawPlanckLinear(kelvin);
  const rCal = softPositive(raw[0] / PLANCK_D65_REF[0]);
  const gCal = softPositive(raw[1] / PLANCK_D65_REF[1]);
  const bCal = softPositive(raw[2] / PLANCK_D65_REF[2]);
  const peak = Math.max(rCal, gCal, bCal, 1e-8);
  return [
    clamp(rCal / peak, 0, 1),
    clamp(gCal / peak, 0, 1),
    clamp(bCal / peak, 0, 1),
  ];
}

/**
 * Converts color temperature in Kelvin (`1000K..25000K`) to uppercase `#RRGGBB`.
 */
export function kelvinToHex(kelvin) {
  return linearToHex(kelvinToLinear(kelvin));
}

// ── OKLCH Tonal Grading Presets & `gradeMoodByHue` ───────────────────────────

export const HUE_GRADE_PRESETS = deepFreeze({
  neutral: {
    label: 'Neutral',
    hueShiftDeg: 0,
    chromaScale: 1.0,
    lightnessScale: 1.0,
    warmthKelvin: null,
    contrast: 1.0,
  },
  warm_amber: {
    label: 'Warm Amber',
    hueShiftDeg: -10,
    chromaScale: 1.18,
    lightnessScale: 0.98,
    warmthKelvin: 3200,
    contrast: 1.08,
  },
  cool_moon: {
    label: 'Cool Moon',
    hueShiftDeg: 18,
    chromaScale: 0.92,
    lightnessScale: 0.95,
    warmthKelvin: 8200,
    contrast: 1.10,
  },
  sepia_memory: {
    label: 'Sepia Memory',
    hueShiftDeg: -16,
    chromaScale: 0.68,
    lightnessScale: 0.96,
    warmthKelvin: 3600,
    contrast: 0.94,
  },
  teal_noir: {
    label: 'Teal Noir',
    hueShiftDeg: 28,
    chromaScale: 1.05,
    lightnessScale: 0.90,
    warmthKelvin: 7400,
    contrast: 1.18,
  },
  rose_dusk: {
    label: 'Rose Dusk',
    hueShiftDeg: -26,
    chromaScale: 1.10,
    lightnessScale: 0.96,
    warmthKelvin: 4200,
    contrast: 1.04,
  },
  emerald_shadow: {
    label: 'Emerald Shadow',
    hueShiftDeg: 42,
    chromaScale: 0.96,
    lightnessScale: 0.92,
    warmthKelvin: 5600,
    contrast: 1.12,
  },
});

function buildMood(label, hemi, key, fill, practical, air = {}) {
  const linSafe = (hex) => clampLinearShoulder(hexToLinear(hex), SHOULDER_MAX_LINEAR);
  return deepFreeze({
    label,
    hemi: {
      sky: linSafe(hemi[0]),
      ground: linSafe(hemi[1]),
      intensity: hemi[2],
    },
    key: {
      color: linSafe(key[0]),
      intensity: key[1],
      dir: direction(key[2], key[3]),
    },
    fill: {
      color: linSafe(fill[0]),
      intensity: fill[1],
      dir: direction(fill[2], fill[3]),
    },
    practical: {
      color: linSafe(practical[0]),
      intensity: practical[1],
      distance: practical[2],
      decay: 2.0,
    },
    air: {
      beam: air.beam ?? 0.085,
      ribbon: air.ribbon ?? 0.22,
    },
  });
}

/**
 * 10 additional museum-grade architectural and outdoor lighting moods,
 * all deep-frozen, `MOODS`-compatible, unit `dir`, `practical.decay === 2.0`,
 * and display-shoulder safe (`sRGB <= 243`).
 */
export const EXTENDED_MOODS = Object.freeze({
  goldenHourAmber: buildMood(
    'Golden Hour Amber',
    ['#D8AE7A', '#34261B', 0.48],
    ['#F0B96E', 2.05, -68, 17],
    ['#7E92B8', 0.50, 114, 26],
    ['#E8A65C', 6.2, 4.1],
    { beam: 0.105, ribbon: 0.24 },
  ),
  blueHourDusk: buildMood(
    'Blue Hour Dusk',
    ['#6884AA', '#1B212C', 0.44],
    ['#92B4DC', 1.48, 48, 22],
    ['#546D92', 0.46, -124, 30],
    ['#E69C54', 7.8, 4.2],
    { beam: 0.094, ribbon: 0.26 },
  ),
  smokyBarTungsten: buildMood(
    'Smoky Bar Tungsten',
    ['#8C6F4E', '#1E1610', 0.30],
    ['#E2A862', 1.42, -44, 42],
    ['#64788E', 0.36, 130, 20],
    ['#E8A258', 7.4, 3.8],
    { beam: 0.118, ribbon: 0.34 },
  ),
  sodiumStreetNight: buildMood(
    'Sodium Street Night',
    ['#526486', '#181920', 0.34],
    ['#D89242', 1.72, -32, 34],
    ['#5E78A4', 0.42, 146, 28],
    ['#E4943C', 8.0, 4.6],
    { beam: 0.104, ribbon: 0.28 },
  ),
  moonlitCourtyard: buildMood(
    'Moonlit Courtyard',
    ['#7C98B8', '#1F242A', 0.42],
    ['#BCD4EA', 1.92, 56, 48],
    ['#7492B4', 0.50, -118, 24],
    ['#E29E5E', 6.8, 4.0],
    { beam: 0.096, ribbon: 0.24 },
  ),
  overcastAtelier: buildMood(
    'Overcast Atelier',
    ['#CDD4DA', '#6A6965', 0.86],
    ['#E4E6E8', 1.38, -22, 62],
    ['#B6C2CC', 0.62, 138, 34],
    ['#DFC292', 4.6, 4.0],
    { beam: 0.062, ribbon: 0.16 },
  ),
  candlelitIntimate: buildMood(
    'Candlelit Intimate',
    ['#78563A', '#18110C', 0.24],
    ['#DC8F46', 1.24, -40, 36],
    ['#566478', 0.30, 128, 22],
    ['#E69448', 7.2, 3.2],
    { beam: 0.098, ribbon: 0.30 },
  ),
  dawnMist: buildMood(
    'Dawn Mist',
    ['#C8B8C2', '#3B363C', 0.58],
    ['#EABFA0', 1.62, -74, 15],
    ['#98AFC8', 0.56, 108, 28],
    ['#E2B47C', 5.2, 4.1],
    { beam: 0.112, ribbon: 0.28 },
  ),
  warmNoirJazz: buildMood(
    'Warm Noir Jazz',
    ['#706254', '#161414', 0.28],
    ['#E6B874', 1.88, -54, 38],
    ['#587A88', 0.44, 126, 22],
    ['#E4A65E', 7.6, 3.9],
    { beam: 0.114, ribbon: 0.32 },
  ),
  emeraldConservatory: buildMood(
    'Emerald Conservatory',
    ['#A4BEA8', '#253026', 0.56],
    ['#DDE2C6', 1.74, -30, 52],
    ['#7FA492', 0.54, 140, 26],
    ['#E2B672', 5.8, 4.1],
    { beam: 0.102, ribbon: 0.24 },
  ),
});

function resolveBaseMood(moodOrName) {
  if (typeof moodOrName === 'string') {
    if (Object.hasOwn(MOODS, moodOrName)) return MOODS[moodOrName];
    if (Object.hasOwn(EXTENDED_MOODS, moodOrName)) return EXTENDED_MOODS[moodOrName];
    throw new RangeError(`gradeMoodByHue: unknown mood "${moodOrName}"`);
  }
  if (
    !moodOrName ||
    typeof moodOrName !== 'object' ||
    !moodOrName.hemi ||
    !moodOrName.key ||
    !moodOrName.fill ||
    !moodOrName.practical
  ) {
    throw new RangeError('gradeMoodByHue: moodOrName must be a valid mood name or MOODS-compatible object');
  }
  return moodOrName;
}

function gradeLinearColor(rgb, { hueShiftDeg, chromaScale, lightnessScale, warmthTint, contrast }) {
  const [baseL, baseC, baseH] = oklabToOklch(linearToOklab(rgb));
  const shift = hueShiftDeg === -180 ? 180 : hueShiftDeg;
  const h = (((baseH + shift) % 360) + 360) % 360;
  const L = clamp((0.5 + (baseL - 0.5) * contrast) * lightnessScale, 0.04, 0.93);
  let C = clamp(baseC * chromaScale, 0, 0.24);

  const inSafeGamut = (v) =>
    v[0] >= 0 && v[0] <= SHOULDER_MAX_LINEAR &&
    v[1] >= 0 && v[1] <= SHOULDER_MAX_LINEAR &&
    v[2] >= 0 && v[2] <= SHOULDER_MAX_LINEAR;

  let out = oklabToLinear(oklchToOklab([L, C, h]));
  if (warmthTint) {
    // Softly blend toward Kelvin white-balance multiplier so grading stays natural and gamut-clean
    const tinted = [
      out[0] * lerp(1, warmthTint[0], 0.55),
      out[1] * lerp(1, warmthTint[1], 0.55),
      out[2] * lerp(1, warmthTint[2], 0.55),
    ];
    out = tinted;
  }

  if (!inSafeGamut(out)) {
    // Re-clamp in OKLCH space by reducing chroma smoothly until strictly within [0, SHOULDER_MAX_LINEAR]
    const [tL, tC, tH] = oklabToOklch(linearToOklab([Math.max(0, out[0]), Math.max(0, out[1]), Math.max(0, out[2])]));
    let lo = 0;
    let hi = Math.min(tC, 0.24);
    const lTarget = clamp(tL, 0.04, 0.90);
    for (let i = 0; i < 18; i++) {
      const mid = 0.5 * (lo + hi);
      const cand = oklabToLinear(oklchToOklab([lTarget, mid, tH]));
      if (inSafeGamut(cand)) lo = mid;
      else hi = mid;
    }
    out = oklabToLinear(oklchToOklab([lTarget, lo, tH]));
  }
  return clampLinearShoulder(out, SHOULDER_MAX_LINEAR);
}

/**
 * Perceptually grades any built-in or extended mood in OKLCH space, returning
 * a deep-frozen `MOODS`-compatible preset with unit directional vectors,
 * `practical.decay === 2.0`, channels strictly in `[0, 1]`, and display-shoulder
 * safety (`<= 243` sRGB) consumable directly by `composeLighting` & `glideLighting`.
 */
export function gradeMoodByHue(moodOrName, opts = {}) {
  const fnName = 'gradeMoodByHue';
  const base = resolveBaseMood(moodOrName);
  if (opts !== null && opts !== undefined && typeof opts !== 'object') {
    throw new RangeError(`${fnName}: opts must be an object`);
  }
  const o = opts || {};

  let presetSpec = HUE_GRADE_PRESETS.neutral;
  if (o.preset !== undefined && o.preset !== null) {
    if (typeof o.preset !== 'string' || !Object.hasOwn(HUE_GRADE_PRESETS, o.preset)) {
      throw new RangeError(
        `${fnName}: unknown preset "${String(o.preset)}". Valid: ${Object.keys(HUE_GRADE_PRESETS).join(', ')}`,
      );
    }
    presetSpec = HUE_GRADE_PRESETS[o.preset];
  }

  const hueShiftDeg =
    o.hueShiftDeg === undefined
      ? presetSpec.hueShiftDeg
      : assertFiniteRange(o.hueShiftDeg, -180, 180, 'hueShiftDeg', fnName);
  const chromaScale =
    o.chromaScale === undefined
      ? presetSpec.chromaScale
      : assertFiniteRange(o.chromaScale, 0, 3, 'chromaScale', fnName);
  const lightnessScale =
    o.lightnessScale === undefined
      ? presetSpec.lightnessScale
      : assertFiniteRange(o.lightnessScale, 0.2, 2.5, 'lightnessScale', fnName);
  const contrast =
    o.contrast === undefined
      ? presetSpec.contrast
      : assertFiniteRange(o.contrast, 0.2, 2.5, 'contrast', fnName);
  const warmthKelvin = o.warmthKelvin === undefined ? presetSpec.warmthKelvin : o.warmthKelvin;

  let warmthTint = null;
  if (warmthKelvin !== null && warmthKelvin !== undefined) {
    warmthTint = kelvinToLinear(warmthKelvin);
  }

  const gOpts = { hueShiftDeg, chromaScale, lightnessScale, warmthTint, contrast };
  const intensityScale = clamp(lightnessScale, 0.35, 1.8);
  const contrastKeyGain = clamp(1 + (contrast - 1) * 0.35, 0.65, 1.5);
  const contrastFillGain = clamp(1 - (contrast - 1) * 0.25, 0.55, 1.45);

  const labelSuffix = o.preset ? ` (${presetSpec.label})` : hueShiftDeg !== 0 ? ` (${hueShiftDeg > 0 ? '+' : ''}${hueShiftDeg}deg)` : '';

  return deepFreeze({
    label: `${base.label}${labelSuffix}`,
    hemi: {
      sky: gradeLinearColor(base.hemi.sky, gOpts),
      ground: gradeLinearColor(base.hemi.ground, gOpts),
      intensity: clamp(base.hemi.intensity * intensityScale * contrastFillGain, 0.05, 1.8),
    },
    key: {
      color: gradeLinearColor(base.key.color, gOpts),
      intensity: clamp(base.key.intensity * intensityScale * contrastKeyGain, 0.1, 3.2),
      dir: normalizeDir(base.key.dir),
    },
    fill: {
      color: gradeLinearColor(base.fill.color, gOpts),
      intensity: clamp(base.fill.intensity * intensityScale * contrastFillGain, 0.05, 1.6),
      dir: normalizeDir(base.fill.dir),
    },
    practical: {
      color: gradeLinearColor(base.practical.color, gOpts),
      intensity: clamp(base.practical.intensity * intensityScale, 0.2, 12.0),
      distance: base.practical.distance,
      decay: 2.0,
    },
    air: {
      beam: base.air?.beam ?? 0.085,
      ribbon: base.air?.ribbon ?? 0.22,
    },
  });
}

// ── Deterministic Fixed-Slot Practical Mapper & Fixture Bridge ───────────────

const _worldPosTmp = new T.Vector3();
const _worldTgtTmp = new T.Vector3();

function worldPosOf(objOrVec, fallback) {
  if (!objOrVec) return fallback.slice();
  if (objOrVec.isObject3D) {
    objOrVec.updateWorldMatrix(true, false);
    objOrVec.getWorldPosition(_worldPosTmp);
    return [_worldPosTmp.x, _worldPosTmp.y, _worldPosTmp.z];
  }
  if (objOrVec.isVector3) return [objOrVec.x, objOrVec.y, objOrVec.z];
  return [objOrVec[0], objOrVec[1], objOrVec[2]];
}

/**
 * Bridges any motivated lighting fixture's live dimmer, Kelvin, and OKLCH hue
 * state into a `{ id, priority, point, spot, beam }` descriptor consumable by
 * `composeLighting(..., { motivated: [...] })` and `assignPracticalSlots`.
 */
export function createPracticalFixtureLight(fixture, opts = {}) {
  const fnName = 'createPracticalFixtureLight';
  if (!fixture || typeof fixture !== 'object' || !fixture.userData?.practical) {
    throw new RangeError(`${fnName}: fixture must expose userData.practical`);
  }
  if (opts !== null && opts !== undefined && typeof opts !== 'object') {
    throw new RangeError(`${fnName}: opts must be an object`);
  }
  const o = opts || {};
  const p = fixture.userData.practical;

  const id = o.id !== undefined ? String(o.id) : String(p.id || fixture.name || 'practical');
  const priority =
    o.priority === undefined
      ? p.priority ?? 0
      : assertFiniteRange(o.priority, -1e6, 1e6, 'priority', fnName);
  const intensityScale =
    o.intensityScale === undefined
      ? 1.0
      : assertFiniteRange(o.intensityScale, 0, 10, 'intensityScale', fnName);
  const distance =
    o.distance === undefined
      ? p.distance
      : assertFiniteRange(o.distance, 0.2, 40, 'distance', fnName);

  const pos = worldPosOf(p.anchor, [0, 2, 0]);
  const color = clampLinearShoulder(p.color, SHOULDER_MAX_LINEAR);
  const effectiveIntensity = Math.max(0, p.intensity * intensityScale);

  const point = {
    pos,
    color: color.slice(),
    intensity: effectiveIntensity,
    distance,
    decay: 2.0,
  };

  let spot = null;
  let beam = null;
  const wantSpot = o.includeSpot !== undefined ? Boolean(o.includeSpot) : Boolean(p.hasSpot);
  if (wantSpot && p.target) {
    p.target.updateWorldMatrix(true, false);
    p.target.getWorldPosition(_worldTgtTmp);
    const tgt = [_worldTgtTmp.x, _worldTgtTmp.y, _worldTgtTmp.z];
    const angle = o.angle === undefined ? p.angle ?? 0.56 : assertFiniteRange(o.angle, 0.08, 1.4, 'angle', fnName);
    const penumbra =
      o.penumbra === undefined ? p.penumbra ?? 0.72 : assertFiniteRange(o.penumbra, 0, 1, 'penumbra', fnName);
    const spotDist = Math.max(distance, Math.hypot(tgt[0] - pos[0], tgt[1] - pos[1], tgt[2] - pos[2]) * 1.25);

    spot = {
      pos: pos.slice(),
      target: tgt,
      color: color.slice(),
      intensity: effectiveIntensity * (p.spotGain ?? 1.45),
      distance: spotDist,
      angle,
      penumbra,
      decay: 2.0,
    };

    const wantBeam = o.includeBeam !== undefined ? Boolean(o.includeBeam) : Boolean(p.beam);
    if (wantBeam) {
      beam = {
        from: pos.slice(),
        to: tgt.slice(),
        radius: p.beam?.radius ?? 0.65,
        topRadius: p.beam?.topRadius ?? 0.14,
        alpha: effectiveIntensity > 1e-5 ? (p.beam?.alpha ?? 0.75) * clamp(p.dimmer, 0, 1.5) : 0,
        color: color.slice(),
      };
    }
  }

  return {
    id,
    priority,
    point,
    spot,
    beam,
  };
}

function stableLexCompare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Deterministic fixed-slot mapper onto NEngine's 13-slot rig (`maxPoints <= 8`,
 * `maxSpots <= 2`). Orders candidates strictly by static `priority` descending,
 * then stable string `id` ascending — NEVER camera distance — preventing
 * sharded-capture flicker across camera pans.
 */
export function assignPracticalSlots(practicals, { maxPoints = LIGHT_SLOTS.point, maxSpots = LIGHT_SLOTS.spot } = {}) {
  const fnName = 'assignPracticalSlots';
  if (!Array.isArray(practicals)) {
    throw new RangeError(`${fnName}: practicals must be an array`);
  }
  const capPoints = assertIntegerRange(maxPoints, 0, LIGHT_SLOTS.point, 'maxPoints', fnName);
  const capSpots = assertIntegerRange(maxSpots, 0, LIGHT_SLOTS.spot, 'maxSpots', fnName);

  const normalized = practicals.map((entry, idx) => {
    if (!entry || typeof entry !== 'object') {
      throw new RangeError(`${fnName}: practicals[${idx}] must be an object`);
    }
    const desc = entry.userData?.practical ? createPracticalFixtureLight(entry) : entry;
    const id = String(desc.id ?? entry.name ?? `practical.${idx}`);
    const priority = desc.priority === undefined ? 0 : assertFiniteRange(desc.priority, -1e6, 1e6, `practicals[${idx}].priority`, fnName);

    let point = desc.point ?? null;
    let spot = desc.spot ?? null;
    const beam = desc.beam ?? null;
    if (!point && !spot && (desc.pos || desc.anchor)) {
      if (desc.kind === 'spot' || desc.target) {
        spot = desc;
      } else {
        point = desc;
      }
    }
    return { id, priority, point, spot, beam };
  });

  // Pure static deterministic sort: priority descending, then UTF-16 lexicographic id ascending.
  normalized.sort((a, b) => (b.priority - a.priority) || stableLexCompare(a.id, b.id));

  const points = [];
  const spots = [];
  const beams = [];
  const assignedIds = [];
  const droppedIds = [];

  for (let i = 0; i < normalized.length; i++) {
    const item = normalized[i];
    let admitted = false;
    if (item.point && points.length < capPoints) {
      points.push(item.point);
      admitted = true;
    }
    if (item.spot && spots.length < capSpots) {
      spots.push(item.spot);
      admitted = true;
      if (item.beam && beams.length < FX_SLOTS.beams) {
        beams.push(item.beam);
      }
    } else if (!item.spot && item.beam && admitted && beams.length < FX_SLOTS.beams) {
      beams.push(item.beam);
    }

    if (admitted) {
      assignedIds.push(item.id);
    } else {
      droppedIds.push(item.id);
    }
  }

  return {
    points,
    spots,
    beams,
    assignedIds,
    droppedIds,
  };
}

// ── Shared Live Fixture Practical State Controller ───────────────────────────

function createFixtureController({
  id,
  kind,
  priority,
  kelvin,
  dimmer,
  baseIntensity,
  distance,
  anchor,
  target = null,
  hasSpot = false,
  spotGain = 1.45,
  angle = 0.56,
  penumbra = 0.72,
  beam = null,
  bulbMat,
  diffuserMat = null,
  bulbEmissiveGain = 0.85,
  diffuserEmissiveGain = 0.36,
}) {
  let stateKelvin = kelvin;
  let stateDimmer = dimmer;
  let stateHueOpts = null;

  const practical = {
    id,
    kind,
    priority,
    dimmer: stateDimmer,
    kelvin: stateKelvin,
    baseIntensity,
    intensity: baseIntensity * stateDimmer,
    distance,
    decay: 2.0,
    color: clampLinearShoulder(kelvinToLinear(stateKelvin), SHOULDER_MAX_LINEAR),
    anchor,
    target,
    hasSpot,
    spotGain,
    angle,
    penumbra,
    beam,
  };

  function recomputeColor() {
    let baseRgb = kelvinToLinear(stateKelvin);
    if (stateHueOpts) {
      const [baseL, baseC, baseH] = oklabToOklch(linearToOklab(baseRgb));
      const shift = stateHueOpts.hueShiftDeg === -180 ? 180 : stateHueOpts.hueShiftDeg;
      const h = (((baseH + shift) % 360) + 360) % 360;
      const L = clamp(baseL + stateHueOpts.lightnessShift, 0.12, 0.94);
      let C = clamp(Math.max(baseC, 0.04) * stateHueOpts.chromaScale, 0, 0.20);
      let cand = oklabToLinear(oklchToOklab([L, C, h]));
      const inGamut = (v) =>
        v[0] >= 0 && v[0] <= SHOULDER_MAX_LINEAR &&
        v[1] >= 0 && v[1] <= SHOULDER_MAX_LINEAR &&
        v[2] >= 0 && v[2] <= SHOULDER_MAX_LINEAR;
      if (!inGamut(cand)) {
        let lo = 0;
        let hi = C;
        for (let i = 0; i < 18; i++) {
          const mid = 0.5 * (lo + hi);
          const test = oklabToLinear(oklchToOklab([L, mid, h]));
          if (inGamut(test)) lo = mid;
          else hi = mid;
        }
        cand = oklabToLinear(oklchToOklab([L, lo, h]));
      }
      baseRgb = cand;
    }
    const safeRgb = clampLinearShoulder(baseRgb, SHOULDER_MAX_LINEAR);
    practical.color = safeRgb;
    practical.kelvin = stateKelvin;
    practical.dimmer = stateDimmer;
    practical.intensity = baseIntensity * stateDimmer;

    const hex = linearToHex(safeRgb);
    if (bulbMat) {
      bulbMat.color.set(hex);
      bulbMat.emissive.set(hex);
      bulbMat.emissiveIntensity = bulbEmissiveGain * stateDimmer;
    }
    if (diffuserMat) {
      diffuserMat.emissive.set(hex);
      diffuserMat.emissiveIntensity = diffuserEmissiveGain * stateDimmer;
    }
    return practical;
  }

  function setDimmer(u) {
    assertFiniteRange(u, 0, 2, 'dimmer', 'setDimmer');
    stateDimmer = u;
    return recomputeColor();
  }

  function setKelvin(k) {
    kelvinToLinear(k); // validates [1000, 25000] finite -> RangeError
    stateKelvin = k;
    stateHueOpts = null;
    return recomputeColor();
  }

  function setHueLevel(hueOpts = {}) {
    if (!hueOpts || typeof hueOpts !== 'object') {
      throw new RangeError('setHueLevel: opts must be an object');
    }
    let presetSpec = HUE_GRADE_PRESETS.neutral;
    if (hueOpts.preset !== undefined && hueOpts.preset !== null) {
      if (typeof hueOpts.preset !== 'string' || !Object.hasOwn(HUE_GRADE_PRESETS, hueOpts.preset)) {
        throw new RangeError(`setHueLevel: unknown preset "${String(hueOpts.preset)}"`);
      }
      presetSpec = HUE_GRADE_PRESETS[hueOpts.preset];
    }
    const hueShiftDeg =
      hueOpts.hueShiftDeg === undefined
        ? presetSpec.hueShiftDeg
        : assertFiniteRange(hueOpts.hueShiftDeg, -180, 180, 'hueShiftDeg', 'setHueLevel');
    const chromaScale =
      hueOpts.chromaScale === undefined
        ? presetSpec.chromaScale
        : assertFiniteRange(hueOpts.chromaScale, 0, 3, 'chromaScale', 'setHueLevel');
    const lightnessShift =
      hueOpts.lightnessShift === undefined
        ? 0
        : assertFiniteRange(hueOpts.lightnessShift, -0.5, 0.5, 'lightnessShift', 'setHueLevel');
    if (hueOpts.kelvin !== undefined && hueOpts.kelvin !== null) {
      kelvinToLinear(hueOpts.kelvin);
      stateKelvin = hueOpts.kelvin;
    } else if (presetSpec.warmthKelvin) {
      stateKelvin = presetSpec.warmthKelvin;
    }
    stateHueOpts = { hueShiftDeg, chromaScale, lightnessShift };
    return recomputeColor();
  }

  recomputeColor();

  // Live emitter descriptor over the same controller; flux and beam are per fixture type.
  let power = true;
  let held = dimmer;
  function declareEmitter(object, spec) {
    return tagEmitter(object, {
      id,
      source: 'tungsten',
      anchor,
      priority,
      get kelvin() {
        return stateKelvin;
      },
      get color() {
        return stateHueOpts ? practical.color : null;
      },
      state: {
        get on() {
          return power;
        },
        set on(v) {
          if (Boolean(v) === power) return;
          if (!v) held = stateDimmer;
          power = Boolean(v);
          setDimmer(power ? held : 0);
        },
        get level() {
          return power ? stateDimmer : held;
        },
        set level(v) {
          if (power) setDimmer(v);
          else held = v;
        },
      },
      look: {
        get color() {
          return practical.color;
        },
        intensity: baseIntensity,
        distance,
        decay: 2.0,
      },
      drive(flick, level, glow) {
        if (glow && bulbMat) paintGlow(bulbMat, glow, level, 0.25);
        if (glow && diffuserMat) paintGlow(diffuserMat, glow, 0.55 * level);
      },
      ...spec,
    });
  }
  return { practical, setDimmer, setKelvin, setHueLevel, declareEmitter };
}

function makeBulbMaterial(name) {
  const mat = new T.MeshStandardMaterial({
    color: '#EAD2A6',
    emissive: '#EAD2A6',
    emissiveIntensity: 0.85,
    roughness: 0.32,
    metalness: 0,
  });
  mat.name = `${name}.bulb`;
  return mat;
}

function makeFrostedGlassMaterial(name) {
  const mat = new T.MeshStandardMaterial({
    color: '#DFDBD2',
    emissive: '#EAD2A6',
    emissiveIntensity: 0.34,
    roughness: 0.48,
    metalness: 0.02,
  });
  mat.name = `${name}.frostedGlass`;
  return mat;
}

// ── 1. Pendant Lamp ──────────────────────────────────────────────────────────

const PENDANT_STYLES = Object.freeze(['brass_dome', 'industrial', 'atelier_bell']);

/**
 * Ceiling-mounted pendant lamp (`style: 'brass_dome' | 'industrial' | 'atelier_bell'`)
 * with rolled single-piece anti-flicker shade rim, drop rod, canopy, and warm bulb.
 * Creates ZERO `THREE.Light` instances; exposes `userData.practical`, `setDimmer`,
 * `setKelvin`, and `setHueLevel`.
 */
export function createPendantLamp(K, parent, opts = {}) {
  const fnName = 'createPendantLamp';
  assertPlacementOpts(opts, fnName);
  const style = assertEnum(opts.style ?? 'brass_dome', PENDANT_STYLES, 'style', fnName);
  const drop = opts.drop === undefined ? 0.75 : assertFiniteRange(opts.drop, 0.15, 4.0, 'drop', fnName);
  const radius = opts.radius === undefined ? 0.18 : assertFiniteRange(opts.radius, 0.07, 0.55, 'radius', fnName);
  const kelvin = opts.kelvin === undefined ? 2700 : assertFiniteRange(opts.kelvin, KELVIN_MIN, KELVIN_MAX, 'kelvin', fnName);
  const dimmer = opts.dimmer === undefined ? 1.0 : assertFiniteRange(opts.dimmer, 0, 2, 'dimmer', fnName);
  const priority = opts.priority === undefined ? 10 : assertFiniteRange(opts.priority, -1e6, 1e6, 'priority', fnName);

  const name = uid('PendantLamp', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const hardwareMat = style === 'industrial' ? K.m.castIron : style === 'atelier_bell' ? K.m.bronzeDark : K.m.brass;
  const shadeMat =
    style === 'industrial'
      ? (() => {
          const s = K.m.slate.clone();
          s.color.set('#3A434A');
          s.roughness = 0.44;
          s.metalness = 0.36;
          s.name = `${name}.enamelShade`;
          return s;
        })()
      : hardwareMat;
  const bulbMat = makeBulbMaterial(name);

  // Ceiling canopy seated at y = 0 descending slightly
  K.lathe(
    g,
    hardwareMat,
    [
      [0, 0],
      [0.062, 0],
      [0.064, -0.012],
      [0.048, -0.028],
      [0.016, -0.036],
      [0, -0.036],
    ],
    0,
    0,
    0,
    24,
  ).name = `${name}.canopy`;

  const shadeTopY = -drop;
  const shadeH = style === 'atelier_bell' ? radius * 1.25 : style === 'industrial' ? radius * 0.92 : radius * 0.86;
  const rodBottomY = shadeTopY + 0.02;
  const rodLen = Math.max(0.06, Math.abs(rodBottomY) - 0.025);
  K.cyl(g, hardwareMat, 0, -0.025 - rodLen * 0.5, 0, 0.0065, rodLen, 12).name = `${name}.dropRod`;

  // Socket vent collar above shade crown
  K.lathe(
    g,
    hardwareMat,
    [
      [0, shadeTopY + 0.055],
      [0.024, shadeTopY + 0.055],
      [0.028, shadeTopY + 0.030],
      [0.036, shadeTopY + 0.008],
      [0, shadeTopY + 0.008],
    ],
    0,
    0,
    0,
    20,
  ).name = `${name}.collar`;

  // Rolled single-piece closed-manifold shade wall (thickness >= 6mm + rounded bottom bead for zero flicker)
  const wallT = Math.max(0.007, radius * 0.04);
  const rimY = shadeTopY - shadeH;
  let outerProfile;
  let innerProfile;

  if (style === 'industrial') {
    outerProfile = [
      [0, shadeTopY + 0.012],
      [radius * 0.24, shadeTopY + 0.010],
      [radius * 0.42, shadeTopY - shadeH * 0.26],
      [radius * 0.88, rimY + 0.026],
      [radius * 1.02, rimY + 0.008],
      [radius * 1.03, rimY],
      [radius * 0.99, rimY - 0.006],
    ];
    innerProfile = [
      [radius * 0.95, rimY - 0.004],
      [radius * 0.92, rimY + 0.010],
      [radius * 0.82 - wallT, rimY + 0.028],
      [radius * 0.36, shadeTopY - shadeH * 0.28],
      [radius * 0.19, shadeTopY - 0.006],
      [0, shadeTopY - 0.006],
    ];
  } else if (style === 'atelier_bell') {
    outerProfile = [
      [0, shadeTopY + 0.012],
      [radius * 0.26, shadeTopY + 0.008],
      [radius * 0.48, shadeTopY - shadeH * 0.22],
      [radius * 0.62, shadeTopY - shadeH * 0.58],
      [radius * 0.94, rimY + 0.024],
      [radius * 1.02, rimY + 0.006],
      [radius * 0.99, rimY - 0.006],
    ];
    innerProfile = [
      [radius * 0.94, rimY - 0.004],
      [radius * 0.88, rimY + 0.022],
      [radius * 0.56, shadeTopY - shadeH * 0.58],
      [radius * 0.42, shadeTopY - shadeH * 0.24],
      [radius * 0.20, shadeTopY - 0.008],
      [0, shadeTopY - 0.008],
    ];
  } else {
    // brass_dome: hemispherical spun dome with rolled rim bead
    outerProfile = [
      [0, shadeTopY + 0.012],
      [radius * 0.38, shadeTopY + 0.004],
      [radius * 0.72, shadeTopY - shadeH * 0.22],
      [radius * 0.94, shadeTopY - shadeH * 0.58],
      [radius * 1.01, rimY + 0.014],
      [radius * 1.02, rimY + 0.002],
      [radius * 0.99, rimY - 0.006],
    ];
    innerProfile = [
      [radius * 0.95, rimY - 0.004],
      [radius * 0.95, rimY + 0.012],
      [radius * 0.88, shadeTopY - shadeH * 0.58],
      [radius * 0.66, shadeTopY - shadeH * 0.24],
      [radius * 0.32, shadeTopY - 0.010],
      [0, shadeTopY - 0.010],
    ];
  }

  K.turnHollow(g, shadeMat, outerProfile, innerProfile, 0, 0, 0, 28).name = `${name}.shade`;

  // Warm bulb nestled cleanly inside the dome
  const bulbR = clamp(radius * 0.22, 0.024, 0.055);
  const bulbY = shadeTopY - shadeH * 0.48;
  K.egg(g, bulbMat, 0, bulbY, 0, bulbR, bulbR * 1.24, bulbR, 14).name = `${name}.bulb`;

  const canopy = K.anchor(g, `${name}.canopyAnchor`, 0, 0, 0);
  const lightAnchor = K.anchor(g, `${name}.light`, 0, rimY - 0.02, 0);
  const targetAnchor = K.anchor(g, `${name}.target`, 0, rimY - 2.1, 0);

  const ctrl = createFixtureController({
    id: name,
    kind: 'pendant_lamp',
    priority,
    kelvin,
    dimmer,
    baseIntensity: 5.4,
    distance: 4.5,
    anchor: lightAnchor,
    target: targetAnchor,
    hasSpot: true,
    spotGain: 1.55,
    angle: 0.62,
    penumbra: 0.78,
    beam: { radius: radius * 3.4, topRadius: radius * 0.85, alpha: 0.72 },
    bulbMat,
  });

  g.userData.practical = ctrl.practical;
  // A dome pendant throws most of its light down in a wide cone.
  ctrl.declareEmitter(g, { lumens: 800, axis: [0, -1, 0], beam: { angle: 0.95, penumbra: 0.6 } });
  tagProp(g, { id: name, mounted: true, key: Boolean(opts.key) });

  return expose(
    g,
    {
      setDimmer: ctrl.setDimmer,
      setKelvin: ctrl.setKelvin,
      setHueLevel: ctrl.setHueLevel,
    },
    { canopy, light: lightAnchor, target: targetAnchor },
    { style, drop, radius, kelvin, dimmer, priority },
  );
}

// ── 2. Wall Sconce ───────────────────────────────────────────────────────────

/**
 * Wall-mounted brass sconce with turned wall backplate, curved gooseneck arm,
 * frosted glass shade, and warm bulb (`mounted: true`, ZERO `THREE.Light`).
 */
export function createWallSconce(K, parent, opts = {}) {
  const fnName = 'createWallSconce';
  assertPlacementOpts(opts, fnName);
  const scale = opts.scale === undefined ? 1.0 : assertFiniteRange(opts.scale, 0.5, 2.0, 'scale', fnName);
  const kelvin = opts.kelvin === undefined ? 2600 : assertFiniteRange(opts.kelvin, KELVIN_MIN, KELVIN_MAX, 'kelvin', fnName);
  const dimmer = opts.dimmer === undefined ? 1.0 : assertFiniteRange(opts.dimmer, 0, 2, 'dimmer', fnName);
  const priority = opts.priority === undefined ? 8 : assertFiniteRange(opts.priority, -1e6, 1e6, 'priority', fnName);

  const name = uid('WallSconce', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const brassMat = K.m.brass;
  const glassMat = makeFrostedGlassMaterial(name);
  const bulbMat = makeBulbMaterial(name);

  // Turned circular brass wall backplate lying against wall plane z = 0, projecting +Z
  const plate = K.lathe(
    g,
    brassMat,
    [
      [0, 0],
      [0.056 * scale, 0],
      [0.058 * scale, 0.008 * scale],
      [0.048 * scale, 0.018 * scale],
      [0.022 * scale, 0.024 * scale],
      [0, 0.024 * scale],
    ],
    0,
    0,
    0,
    24,
  );
  plate.rotation.x = pi / 2;
  plate.name = `${name}.backplate`;

  // Curved brass gooseneck arm projecting from backplate out to socket cup
  const armPts = [
    [0, 0, 0.016 * scale],
    [0, -0.026 * scale, 0.088 * scale],
    [0, 0.008 * scale, 0.155 * scale],
    [0, 0.058 * scale, 0.168 * scale],
  ];
  K.pipe(g, brassMat, armPts, 0.0085 * scale, 10, false, 18).name = `${name}.arm`;

  // Brass socket cup at arm tip
  const cupY = 0.056 * scale;
  const cupZ = 0.168 * scale;
  K.lathe(
    g,
    brassMat,
    [
      [0, cupY - 0.006 * scale],
      [0.016 * scale, cupY - 0.004 * scale],
      [0.028 * scale, cupY + 0.012 * scale],
      [0.032 * scale, cupY + 0.032 * scale],
      [0, cupY + 0.032 * scale],
    ],
    0,
    0,
    cupZ,
    20,
  ).name = `${name}.socket`;

  // Thick-walled frosted glass tulip diffuser (closed manifold rolled lip)
  const shadeBaseY = cupY + 0.028 * scale;
  const shadeTopY = shadeBaseY + 0.135 * scale;
  K.turnHollow(
    g,
    glassMat,
    [
      [0, shadeBaseY],
      [0.030 * scale, shadeBaseY],
      [0.044 * scale, shadeBaseY + 0.032 * scale],
      [0.052 * scale, shadeBaseY + 0.095 * scale],
      [0.056 * scale, shadeTopY - 0.006 * scale],
      [0.053 * scale, shadeTopY],
    ],
    [
      [0.048 * scale, shadeTopY],
      [0.044 * scale, shadeBaseY + 0.095 * scale],
      [0.036 * scale, shadeBaseY + 0.034 * scale],
      [0.023 * scale, shadeBaseY + 0.008 * scale],
      [0, shadeBaseY + 0.008 * scale],
    ],
    0,
    0,
    cupZ,
    24,
  ).name = `${name}.shade`;

  // Glowing bulb nested inside frosted glass
  const bulbY = shadeBaseY + 0.062 * scale;
  K.egg(g, bulbMat, 0, bulbY, cupZ, 0.020 * scale, 0.030 * scale, 0.020 * scale, 12).name = `${name}.bulb`;

  const mountAnchor = K.anchor(g, `${name}.mount`, 0, 0, 0);
  const lightAnchor = K.anchor(g, `${name}.light`, 0, bulbY + 0.04 * scale, cupZ + 0.02 * scale);

  const ctrl = createFixtureController({
    id: name,
    kind: 'wall_sconce',
    priority,
    kelvin,
    dimmer,
    baseIntensity: 3.8,
    distance: 3.6,
    anchor: lightAnchor,
    hasSpot: false,
    bulbMat,
    diffuserMat: glassMat,
  });

  g.userData.practical = ctrl.practical;
  ctrl.declareEmitter(g, { lumens: 400 });
  tagProp(g, { id: name, mounted: true, key: Boolean(opts.key) });

  return expose(
    g,
    {
      setDimmer: ctrl.setDimmer,
      setKelvin: ctrl.setKelvin,
      setHueLevel: ctrl.setHueLevel,
    },
    { mount: mountAnchor, light: lightAnchor },
    { scale, kelvin, dimmer, priority },
  );
}

// ── 3. Festoon String Lights (True Cosh Catenary) ────────────────────────────

/**
 * Solves `(cosh(x) - 1) / x = target` for `x > 0` to machine precision (`< 1e-13`),
 * yielding exact catenary parameter `a = L / (2 * x)` for horizontal span `L` and
 * vertical midpoint sag `sag`.
 */
function solveCatenaryParameter(horizontalSpan, sag) {
  const target = (2 * sag) / horizontalSpan;
  let lo = 1e-9;
  let hi = 1.0;
  const f = (x) => (Math.cosh(x) - 1) / x;
  while (f(hi) < target && hi < 40) hi *= 2;
  for (let i = 0; i < 64; i++) {
    const mid = 0.5 * (lo + hi);
    if (f(mid) < target) lo = mid;
    else hi = mid;
  }
  const x = 0.5 * (lo + hi);
  return horizontalSpan / (2 * x);
}

/**
 * Builds a closed-manifold smooth tube along an arbitrary array of 3D points
 * (exact sampled catenary polyline with pole caps, avoiding spline overshoot).
 */
function createCableTubeGeo(K, pts, radius = 0.0045, radialSegs = 7) {
  const rings = pts.length;
  const vertCount = rings * radialSegs + 2;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  const tanPrev = new T.Vector3();
  const tanCurr = new T.Vector3();
  const norm = new T.Vector3();
  const binorm = new T.Vector3();
  const qRot = new T.Quaternion();
  const vTmp = new T.Vector3();

  for (let i = 0; i < rings; i++) {
    const pPrev = pts[Math.max(0, i - 1)];
    const pNext = pts[Math.min(rings - 1, i + 1)];
    tanCurr.set(pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2]).normalize();

    if (i === 0) {
      if (Math.abs(tanCurr.y) < 0.9) vTmp.set(0, 1, 0);
      else vTmp.set(1, 0, 0);
      norm.copy(vTmp).addScaledVector(tanCurr, -vTmp.dot(tanCurr)).normalize();
      binorm.crossVectors(tanCurr, norm).normalize();
    } else {
      const dot = clamp(tanPrev.dot(tanCurr), -1, 1);
      if (dot < -0.999) {
        if (Math.abs(tanCurr.y) < 0.9) vTmp.set(0, 1, 0);
        else vTmp.set(1, 0, 0);
        norm.copy(vTmp).addScaledVector(tanCurr, -vTmp.dot(tanCurr)).normalize();
      } else {
        qRot.setFromUnitVectors(tanPrev, tanCurr);
        norm.applyQuaternion(qRot);
        norm.addScaledVector(tanCurr, -norm.dot(tanCurr)).normalize();
      }
      binorm.crossVectors(tanCurr, norm).normalize();
    }
    tanPrev.copy(tanCurr);

    const p = pts[i];
    const u = i / Math.max(1, rings - 1);
    for (let j = 0; j < radialSegs; j++) {
      const a = (j / radialSegs) * tau;
      const ca = cos(a);
      const sa = sin(a);
      const vi = i * radialSegs + j;
      positions[vi * 3] = p[0] + (norm.x * ca + binorm.x * sa) * radius;
      positions[vi * 3 + 1] = p[1] + (norm.y * ca + binorm.y * sa) * radius;
      positions[vi * 3 + 2] = p[2] + (norm.z * ca + binorm.z * sa) * radius;
      uvs[vi * 2] = j / radialSegs;
      uvs[vi * 2 + 1] = u;
    }
  }

  const startCenter = rings * radialSegs;
  const endCenter = startCenter + 1;
  positions[startCenter * 3] = pts[0][0];
  positions[startCenter * 3 + 1] = pts[0][1];
  positions[startCenter * 3 + 2] = pts[0][2];
  uvs[startCenter * 2] = 0.5;
  uvs[startCenter * 2 + 1] = 0;

  const pEnd = pts[rings - 1];
  positions[endCenter * 3] = pEnd[0];
  positions[endCenter * 3 + 1] = pEnd[1];
  positions[endCenter * 3 + 2] = pEnd[2];
  uvs[endCenter * 2] = 0.5;
  uvs[endCenter * 2 + 1] = 1;

  const indices = [];
  for (let i = 0; i < rings - 1; i++) {
    const r0 = i * radialSegs;
    const r1 = (i + 1) * radialSegs;
    for (let j = 0; j < radialSegs; j++) {
      const jn = (j + 1) % radialSegs;
      indices.push(r0 + j, r0 + jn, r1 + jn, r0 + j, r1 + jn, r1 + j);
    }
  }
  for (let j = 0; j < radialSegs; j++) {
    const jn = (j + 1) % radialSegs;
    indices.push(startCenter, jn, j);
  }
  const lastRing = (rings - 1) * radialSegs;
  for (let j = 0; j < radialSegs; j++) {
    const jn = (j + 1) % radialSegs;
    indices.push(endCenter, lastRing + j, lastRing + jn);
  }

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  K.ensureOutward(geo);
  geo.computeVertexNormals();
  return geo;
}

/**
 * True `cosh` catenary festoon string lights from `from` to `to` with exact
 * vertical midpoint `sag`, `count >= 2` watertight hanging bulbs, stateless
 * `setWind(t)` catenary sway, and at most ONE aggregate practical point anchor
 * (`mounted: true`, ZERO `THREE.Light`).
 */
export function createFestoonStringLights(K, parent, opts = {}) {
  const fnName = 'createFestoonStringLights';
  assertPlacementOpts(opts, fnName);
  const from = assertVec3(opts.from ?? [-1.5, 2.4, 0], 'from', fnName);
  const to = assertVec3(opts.to ?? [1.5, 2.4, 0], 'to', fnName);
  const sag = opts.sag === undefined ? 0.35 : assertFiniteRange(opts.sag, 0.01, 3.0, 'sag', fnName);
  const count = opts.count === undefined ? 7 : assertIntegerRange(opts.count, 2, 40, 'count', fnName);
  const kelvin = opts.kelvin === undefined ? 2300 : assertFiniteRange(opts.kelvin, KELVIN_MIN, KELVIN_MAX, 'kelvin', fnName);
  const dimmer = opts.dimmer === undefined ? 1.0 : assertFiniteRange(opts.dimmer, 0, 2, 'dimmer', fnName);
  const priority = opts.priority === undefined ? 6 : assertFiniteRange(opts.priority, -1e6, 1e6, 'priority', fnName);
  const seed = opts.seed === undefined ? 1 : assertFiniteRange(opts.seed, -1e9, 1e9, 'seed', fnName);

  const dx = to[0] - from[0];
  const dy = to[1] - from[1];
  const dz = to[2] - from[2];
  const horizSpan = Math.hypot(dx, dz);
  if (horizSpan < 0.1) {
    throw new RangeError(`${fnName}: horizontal span between from and to must be >= 0.1 m (got ${horizSpan.toFixed(4)})`);
  }

  const catenaryA = solveCatenaryParameter(horizSpan, sag);
  const halfSpan = horizSpan * 0.5;
  const coshEnd = Math.cosh(halfSpan / catenaryA);

  function evalCatenaryPoint(u) {
    const s = (u - 0.5) * horizSpan;
    const dropY = catenaryA * (coshEnd - Math.cosh(s / catenaryA));
    return [
      lerp(from[0], to[0], u),
      lerp(from[1], to[1], u) - dropY,
      lerp(from[2], to[2], u),
    ];
  }

  const name = uid('FestoonStringLights', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const cableMat = K.m.castIron;
  const socketMat = K.m.bronzeDark;
  const bulbMat = makeBulbMaterial(name);

  // Static wall/post anchor rosettes at exact endpoints `from` and `to`
  K.egg(g, socketMat, from[0], from[1], from[2], 0.016, 0.016, 0.016, 10).name = `${name}.anchorFrom`;
  K.egg(g, socketMat, to[0], to[1], to[2], 0.016, 0.016, 0.016, 10).name = `${name}.anchorTo`;

  // Dynamic pendulum pivot centered at `from`, rotating around the chord axis `from -> to`
  // so endpoints stay pinned at 0.000 mm drift while the hanging catenary sways smoothly.
  const swayPivot = K.dynamic(g, `${name}.swayPivot`, from[0], from[1], from[2]);

  const samples = Math.max(24, count * 4);
  const localCablePts = [];
  for (let i = 0; i <= samples; i++) {
    const p = evalCatenaryPoint(i / samples);
    localCablePts.push([p[0] - from[0], p[1] - from[1], p[2] - from[2]]);
  }
  const cableGeo = createCableTubeGeo(K, localCablePts, 0.0042, 7);
  const cableMesh = K.solid(K.mesh(swayPivot, cableGeo, cableMat));
  cableMesh.userData.nxNoBake = true;
  cableMesh.name = `${name}.cable`;

  const bulbAnchors = [];
  const bulbPivots = [];
  for (let i = 0; i < count; i++) {
    const u = count === 2 ? lerp(0.25, 0.75, i) : lerp(0.08, 0.92, i / (count - 1));
    const p = evalCatenaryPoint(u);
    const lx = p[0] - from[0];
    const ly = p[1] - from[1];
    const lz = p[2] - from[2];

    const bPivot = K.dynamic(swayPivot, `${name}.bulbPivot.${i}`, lx, ly, lz);
    // Drop wire + brass socket cap + closed-manifold Edison globe bulb
    const cord = K.cylOn(bPivot, cableMat, 0, -0.048, 0, 0.0024, 0.048, 6);
    cord.userData.nxNoBake = true;
    cord.name = `${name}.dropCord.${i}`;

    const cap = K.cylOn(bPivot, socketMat, 0, -0.068, 0, 0.011, 0.022, 10, 0.009);
    cap.userData.nxNoBake = true;
    cap.name = `${name}.socket.${i}`;

    const bulb = K.egg(bPivot, bulbMat, 0, -0.095, 0, 0.021, 0.029, 0.021, 12);
    bulb.userData.nxNoBake = true;
    bulb.name = `${name}.bulb.${i}`;

    bulbPivots.push({ node: bPivot, phase: seed * 3.1 + i * 1.17 });
    bulbAnchors.push(K.anchor(bPivot, `${name}.bulbAnchor.${i}`, 0, -0.095, 0));
  }

  const fromAnchor = K.anchor(g, `${name}.from`, from[0], from[1], from[2]);
  const toAnchor = K.anchor(g, `${name}.to`, to[0], to[1], to[2]);
  const midPt = evalCatenaryPoint(0.5);
  const midAnchor = K.anchor(swayPivot, `${name}.midpoint`, midPt[0] - from[0], midPt[1] - from[1], midPt[2] - from[2]);
  // Single aggregate practical point anchor at the catenary nadir
  const lightAnchor = K.anchor(swayPivot, `${name}.light`, midPt[0] - from[0], midPt[1] - from[1] - 0.095, midPt[2] - from[2]);

  const chordAxis = new T.Vector3(dx, dy, dz).normalize();
  const swayQuat = new T.Quaternion();
  const lateralAxis = new T.Vector3(-dz / horizSpan, 0, dx / horizSpan).normalize();

  function setWind(t = 0, strength = 1) {
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new RangeError(`setWind: t must be finite (got ${String(t)})`);
    }
    if (typeof strength !== 'number' || !Number.isFinite(strength) || strength < 0) {
      throw new RangeError(`setWind: strength must be a non-negative finite number (got ${String(strength)})`);
    }
    // Zero sway at t = 0 so rest catenary midpoint is exact; golden dual-harmonic sway for t != 0.
    const amp = 0.075 * clamp(strength, 0, 3);
    const theta = amp * (0.65 * sin(1.32 * t) + 0.35 * sin(2.14 * t));
    swayQuat.setFromAxisAngle(chordAxis, theta);
    swayPivot.quaternion.copy(swayQuat);

    const flutterAmp = 0.045 * clamp(strength, 0, 3) * clamp(Math.abs(t) / 0.25, 0, 1);
    for (let i = 0; i < bulbPivots.length; i++) {
      const bp = bulbPivots[i];
      const flutter = flutterAmp * sin(2.45 * t + bp.phase);
      bp.node.rotation.set(flutter * lateralAxis.z, 0, -flutter * lateralAxis.x);
    }
  }
  setWind(0, 1);

  const ctrl = createFixtureController({
    id: name,
    kind: 'festoon_string_lights',
    priority,
    kelvin,
    dimmer,
    baseIntensity: clamp(2.6 + count * 0.28, 3.0, 6.2),
    distance: clamp(horizSpan * 1.35 + 2.0, 3.5, 9.0),
    anchor: lightAnchor,
    hasSpot: false,
    bulbMat,
    bulbEmissiveGain: 0.9,
  });

  g.userData.practical = ctrl.practical;
  ctrl.declareEmitter(g, { lumens: 90 * count, count });
  tagProp(g, { id: name, mounted: true, key: Boolean(opts.key) });

  return expose(
    g,
    {
      setDimmer: ctrl.setDimmer,
      setKelvin: ctrl.setKelvin,
      setHueLevel: ctrl.setHueLevel,
      setWind,
      setTime: setWind,
      evalCatenaryPoint,
    },
    { from: fromAnchor, to: toAnchor, midpoint: midAnchor, light: lightAnchor, bulbs: bulbAnchors },
    { from, to, sag, count, catenaryA, midpoint: midPt, kelvin, dimmer, priority, practicalCount: 1 },
  );
}

// ── 4. Floor Torchiere (Grounded Standing Uplight) ───────────────────────────

const TORCHIERE_FINISHES = Object.freeze(['brass', 'bronze', 'castIron']);

/**
 * Grounded weighted standing uplight torchiere lamp (`y = 0`, `tagFurniture`,
 * `userData.practical`, ZERO `THREE.Light` instances).
 */
export function createFloorTorchiere(K, parent, opts = {}) {
  const fnName = 'createFloorTorchiere';
  assertPlacementOpts(opts, fnName);
  const height = opts.height === undefined ? 1.82 : assertFiniteRange(opts.height, 1.1, 2.4, 'height', fnName);
  const finish = assertEnum(opts.finish ?? 'brass', TORCHIERE_FINISHES, 'finish', fnName);
  const kelvin = opts.kelvin === undefined ? 2700 : assertFiniteRange(opts.kelvin, KELVIN_MIN, KELVIN_MAX, 'kelvin', fnName);
  const dimmer = opts.dimmer === undefined ? 1.0 : assertFiniteRange(opts.dimmer, 0, 2, 'dimmer', fnName);
  const priority = opts.priority === undefined ? 9 : assertFiniteRange(opts.priority, -1e6, 1e6, 'priority', fnName);

  const name = uid('FloorTorchiere', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const metalMat = finish === 'bronze' ? K.m.bronzeDark : finish === 'castIron' ? K.m.castIron : K.m.brass;
  const bowlMat = makeFrostedGlassMaterial(name);
  const bulbMat = makeBulbMaterial(name);

  // Weighted stepped circular architectural base seated strictly at y = 0
  K.lathe(
    g,
    metalMat,
    [
      [0, 0],
      [0.155, 0],
      [0.158, 0.016],
      [0.140, 0.032],
      [0.105, 0.044],
      [0.048, 0.056],
      [0.022, 0.072],
      [0, 0.072],
    ],
    0,
    0,
    0,
    28,
  ).name = `${name}.base`;

  const bowlBaseY = height - 0.175;
  const poleLen = bowlBaseY - 0.068;
  K.cylOn(g, metalMat, 0, 0.068, 0, 0.014, poleLen, 16, 0.0115).name = `${name}.column`;

  // Mid-height turned brass grip ring & rotary dimmer switch detail
  const switchY = Math.min(1.18, bowlBaseY - 0.25);
  K.lathe(
    g,
    metalMat,
    [
      [0, switchY - 0.028],
      [0.020, switchY - 0.022],
      [0.022, switchY],
      [0.020, switchY + 0.022],
      [0, switchY + 0.028],
    ],
    0,
    0,
    0,
    18,
  ).name = `${name}.collar`;
  const knob = K.cyl(g, K.m.gold, 0, switchY, 0.026, 0.006, 0.014, 10);
  knob.rotation.x = pi / 2;
  knob.name = `${name}.dimmerKnob`;

  // Metal calyx cradle supporting the alabaster uplight bowl
  K.lathe(
    g,
    metalMat,
    [
      [0, bowlBaseY - 0.025],
      [0.024, bowlBaseY - 0.018],
      [0.058, bowlBaseY + 0.008],
      [0.072, bowlBaseY + 0.028],
      [0, bowlBaseY + 0.028],
    ],
    0,
    0,
    0,
    24,
  ).name = `${name}.calyx`;

  // Thick-walled upturned alabaster/frosted-glass torchiere bowl (closed manifold rolled lip)
  K.turnHollow(
    g,
    bowlMat,
    [
      [0, bowlBaseY + 0.018],
      [0.064, bowlBaseY + 0.024],
      [0.128, bowlBaseY + 0.072],
      [0.168, height - 0.036],
      [0.184, height - 0.008],
      [0.182, height],
    ],
    [
      [0.172, height],
      [0.156, height - 0.034],
      [0.114, bowlBaseY + 0.076],
      [0.054, bowlBaseY + 0.034],
      [0, bowlBaseY + 0.032],
    ],
    0,
    0,
    0,
    28,
  ).name = `${name}.bowl`;

  // Warm uplight bulb nested inside the bowl
  const bulbY = bowlBaseY + 0.075;
  K.egg(g, bulbMat, 0, bulbY, 0, 0.028, 0.038, 0.028, 12).name = `${name}.bulb`;

  const baseAnchor = K.anchor(g, `${name}.baseAnchor`, 0, 0, 0);
  const lightAnchor = K.anchor(g, `${name}.light`, 0, height + 0.04, 0);
  const targetAnchor = K.anchor(g, `${name}.target`, 0, height + 1.6, 0);

  const ctrl = createFixtureController({
    id: name,
    kind: 'floor_torchiere',
    priority,
    kelvin,
    dimmer,
    baseIntensity: 5.8,
    distance: 4.8,
    anchor: lightAnchor,
    target: targetAnchor,
    hasSpot: true,
    spotGain: 1.35,
    angle: 0.78,
    penumbra: 0.85,
    beam: { radius: 0.85, topRadius: 0.22, alpha: 0.55 },
    bulbMat,
    diffuserMat: bowlMat,
    diffuserEmissiveGain: 0.42,
  });

  g.userData.practical = ctrl.practical;
  ctrl.declareEmitter(g, { lumens: 1100 });
  const solid = solidSpan('torchiere', -0.185, 0.185, 0, height, -0.185, 0.185);
  tagFurniture(g, {
    id: name,
    kind: 'floor_torchiere',
    solids: [solid],
    grounded: true,
    corridorExempt: Boolean(opts.corridorExempt),
  });

  return expose(
    g,
    {
      setDimmer: ctrl.setDimmer,
      setKelvin: ctrl.setKelvin,
      setHueLevel: ctrl.setHueLevel,
    },
    { base: baseAnchor, light: lightAnchor, target: targetAnchor },
    { height, finish, kelvin, dimmer, priority, solid },
  );
}

// ── Frozen Motivated Lighting Fixtures Catalog ───────────────────────────────

export const LIGHTING_FIXTURES_CATALOG = Object.freeze({
  createPendantLamp,
  createWallSconce,
  createFestoonStringLights,
  createFloorTorchiere,
});
