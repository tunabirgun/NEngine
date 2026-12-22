/**
 * NEngine Extended Botanical Catalog & OKLCH Hue-Level System (1:1 Metres)
 *
 * Frame-pure, seek-safe, watertight sculptural plants with neutral achromatic
 * micro-noise texturing and perceptual OKLCH hue-level control:
 *
 *   1. `getNeutralFoliageTexture`   — Deterministic 64x64 achromatic micro-noise
 *                                     DataTexture (216 +/- 18), WeakMap-cached per atelier K
 *   2. `FOLIAGE_HUE_LEVELS`         — Frozen 8 botanical OKLCH presets
 *   3. `SEASON_HUE_ALIASES`         — Frozen 6 seasonal aliases -> hue-level keys
 *   4. `resolvePlantPalette`        — Gamut-safe OKLCH palette resolver (C <= 0.13 foliage,
 *                                     <= 0.17 blooms, exact -180 === +180 wrap)
 *   5. `createClimbingVine`         — Wall-hugging / trellis woody vine (`mounted: true`)
 *   6. `createWindowPlanterBox`     — Timber/zinc/stone sill box (`y = 0`, strict-safe)
 *   7. `createHedgeRow`             — Sculpted topiary/boxwood garden hedge (`tagFurniture`)
 *   8. `createFloweringShrub`       — Lavender, hydrangea, rose, camellia (`tagProp`)
 *   9. `createMonsteraPlanter`      — Fenestrated broad leaves in ceramic/brass/stone (`y = 0`)
 *  10. `createIndoorPalm`           — Arching parlor/fan palm fronds in ceramic/brass/stone (`y = 0`)
 *  11. `BOTANICAL_EXTENDED_CATALOG` — Frozen manifest exporting all 6 plant factories
 *
 * Every solid is a closed outward 2-manifold (`auditManifolds`: 0 open, 0 inverted),
 * animated meshes carry `userData.nxNoBake = true`, `setWind` is stateless & zero-GC,
 * `setHueLevel` updates materials in place, and invalid inputs throw `RangeError`
 * before mutating `parent`.
 */

import * as T from '../core/three.js';
import { clamp, lerp, hash2, smoothNoise2, hash01, pi, tau, sin, cos } from '../core/math.js';
import { hexToOklch, oklchToOklab, oklabToLinear, linearToHex } from '../themes/index.js';
import { evalWindGust } from '../kinematics/index.js';
import { tagProp, tagFurniture } from '../validation/spatial_tags.js';
import { uid, seat, solidSpan, expose } from './common.js';

const DEFAULT_WIND_DIR = Object.freeze([0.85, 0, 0.52]);
const MAX_FOLIAGE_CHROMA = 0.13;
const MAX_BLOOM_CHROMA = 0.17;

// ── Neutral Achromatic Botanical Micro-Noise Texture ─────────────────────────

const neutralTextureCache = new WeakMap();

/**
 * Returns a deterministic 64x64 grayscale micro-noise DataTexture centered at
 * 216 +/- 18 (strictly achromatic: R === G === B), cached per atelier `K` via WeakMap.
 * Avoids the green bias of `K.tex.foliage` so autumn crimson, ochre, and moonlit
 * silver OKLCH palettes render faithfully.
 */
export function getNeutralFoliageTexture(K) {
  if (K && typeof K === 'object' && neutralTextureCache.has(K)) {
    return neutralTextureCache.get(K);
  }
  const w = 64;
  const h = 64;
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const v = y / h;
    for (let x = 0; x < w; x++) {
      const u = x / w;
      const coarse = (smoothNoise2(u, v, 8, 8, 521) - 0.5) * 22;
      const mid = (smoothNoise2(u, v, 16, 16, 541) - 0.5) * 10;
      const fine = (hash2(x, y, 547) - 0.5) * 4;
      const delta = clamp(coarse + mid + fine, -18, 18);
      const val = clamp(Math.round(216 + delta), 198, 234);
      const idx = (y * w + x) * 4;
      data[idx] = val;
      data[idx + 1] = val;
      data[idx + 2] = val;
      data[idx + 3] = 255;
    }
  }
  const tex = new T.DataTexture(data, w, h, T.RGBAFormat);
  tex.wrapS = tex.wrapT = T.RepeatWrapping;
  tex.repeat.set(2, 2);
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  tex.colorSpace = T.SRGBColorSpace;
  tex.needsUpdate = true;
  if (K && typeof K === 'object') {
    neutralTextureCache.set(K, tex);
  }
  return tex;
}

// ── OKLCH Hue-Level Presets & Gamut-Safe Palette Resolver ────────────────────

export const FOLIAGE_HUE_LEVELS = Object.freeze({
  deep_evergreen: Object.freeze({
    label: 'Deep Evergreen',
    foliageDeep: '#2C4334',
    foliageMid: '#3C5945',
    foliageLit: '#54735B',
    stem: '#4D4136',
    bloom: '#D8CEBC',
    bloomLit: '#EAE2D2',
  }),
  spring_sage: Object.freeze({
    label: 'Spring Sage',
    foliageDeep: '#567058',
    foliageMid: '#739172',
    foliageLit: '#94B190',
    stem: '#6D6251',
    bloom: '#DCAAB2',
    bloomLit: '#ECC6CC',
  }),
  summer_olive: Object.freeze({
    label: 'Summer Olive',
    foliageDeep: '#4E5D40',
    foliageMid: '#6A7A56',
    foliageLit: '#8B9A73',
    stem: '#6E6354',
    bloom: '#D9C89E',
    bloomLit: '#EADBB8',
  }),
  autumn_ochre: Object.freeze({
    label: 'Autumn Ochre',
    foliageDeep: '#7A5628',
    foliageMid: '#9F7434',
    foliageLit: '#C19448',
    stem: '#594635',
    bloom: '#CA7D3E',
    bloomLit: '#DF9B5E',
  }),
  autumn_crimson: Object.freeze({
    label: 'Autumn Crimson',
    foliageDeep: '#6B2C26',
    foliageMid: '#8F3E34',
    foliageLit: '#B25749',
    stem: '#4F3931',
    bloom: '#C86D5B',
    bloomLit: '#DF8E7D',
  }),
  moonlit_silver: Object.freeze({
    label: 'Moonlit Silver',
    foliageDeep: '#5F6C74',
    foliageMid: '#7D8B93',
    foliageLit: '#9EACB4',
    stem: '#66635E',
    bloom: '#C7D1DA',
    bloomLit: '#DCE4EC',
  }),
  dusk_slate: Object.freeze({
    label: 'Dusk Slate',
    foliageDeep: '#394658',
    foliageMid: '#4E5E74',
    foliageLit: '#6B7C92',
    stem: '#48454A',
    bloom: '#978CB8',
    bloomLit: '#B5ABD0',
  }),
  tropical_emerald: Object.freeze({
    label: 'Tropical Emerald',
    foliageDeep: '#24523A',
    foliageMid: '#316E4D',
    foliageLit: '#488D66',
    stem: '#52573D',
    bloom: '#CC6B62',
    bloomLit: '#E28C82',
  }),
});

export const SEASON_HUE_ALIASES = Object.freeze({
  spring: 'spring_sage',
  summer: 'summer_olive',
  autumn: 'autumn_ochre',
  winter: 'deep_evergreen',
  twilight: 'dusk_slate',
  night: 'moonlit_silver',
});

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

function assertPlacementOpts(opts, fnName) {
  if (opts.x !== undefined) assertFiniteRange(opts.x, -1e4, 1e4, 'x', fnName);
  if (opts.y !== undefined) assertFiniteRange(opts.y, -1e4, 1e4, 'y', fnName);
  if (opts.z !== undefined) assertFiniteRange(opts.z, -1e4, 1e4, 'z', fnName);
  if (opts.yaw !== undefined) assertFiniteRange(opts.yaw, -1e4, 1e4, 'yaw', fnName);
  if (opts.seed !== undefined) assertFiniteRange(opts.seed, -1e9, 1e9, 'seed', fnName);
}

/**
 * Canonical hue shift wrap guaranteeing exact `-180 === +180` bit parity.
 */
function canonicalHueShift(deg) {
  return deg === -180 ? 180 : deg;
}

function inLinearGamut(rgb) {
  return (
    rgb[0] >= 0 && rgb[0] <= 1 &&
    rgb[1] >= 0 && rgb[1] <= 1 &&
    rgb[2] >= 0 && rgb[2] <= 1
  );
}

function transformHexOklch(baseHex, { hueShiftDeg = 0, chromaScale = 1, lightnessShift = 0, maxChroma = MAX_FOLIAGE_CHROMA }) {
  const [baseL, baseC, baseH] = hexToOklch(baseHex);
  const L = clamp(baseL + lightnessShift, 0.08, 0.92);
  const shift = canonicalHueShift(hueShiftDeg);
  const h = (((baseH + shift) % 360) + 360) % 360;
  let C = clamp(baseC * chromaScale, 0, maxChroma);

  let rgb = oklabToLinear(oklchToOklab([L, C, h]));
  if (!inLinearGamut(rgb)) {
    let lo = 0;
    let hi = C;
    for (let i = 0; i < 20; i++) {
      const mid = 0.5 * (lo + hi);
      const test = oklabToLinear(oklchToOklab([L, mid, h]));
      if (inLinearGamut(test)) lo = mid;
      else hi = mid;
    }
    C = lo;
    rgb = oklabToLinear(oklchToOklab([L, C, h]));
  }
  const linear = [clamp(rgb[0], 0, 1), clamp(rgb[1], 0, 1), clamp(rgb[2], 0, 1)];
  return {
    hex: linearToHex(linear),
    linear,
    oklch: [L, C, h],
  };
}

/**
 * Resolves a gamut-safe botanical OKLCH palette from preset/season and optional
 * perceptual shifts. Throws `RangeError` on unknown `hueLevel`/`season` or
 * non-finite / out-of-range shift parameters.
 */
export function resolvePlantPalette(K, opts = {}) {
  if (opts !== null && opts !== undefined && typeof opts !== 'object') {
    throw new RangeError('resolvePlantPalette: opts must be an object');
  }
  const o = opts || {};

  let resolvedKey = 'summer_olive';
  if (o.hueLevel !== undefined && o.hueLevel !== null) {
    if (typeof o.hueLevel !== 'string' || !Object.hasOwn(FOLIAGE_HUE_LEVELS, o.hueLevel)) {
      throw new RangeError(
        `resolvePlantPalette: unknown hueLevel "${String(o.hueLevel)}". Valid: ${Object.keys(FOLIAGE_HUE_LEVELS).join(', ')}`,
      );
    }
    resolvedKey = o.hueLevel;
  } else if (o.season !== undefined && o.season !== null) {
    if (typeof o.season !== 'string' || !Object.hasOwn(SEASON_HUE_ALIASES, o.season)) {
      throw new RangeError(
        `resolvePlantPalette: unknown season "${String(o.season)}". Valid: ${Object.keys(SEASON_HUE_ALIASES).join(', ')}`,
      );
    }
    resolvedKey = SEASON_HUE_ALIASES[o.season];
  }

  let bloomKey = resolvedKey;
  if (o.bloomHueLevel !== undefined && o.bloomHueLevel !== null) {
    if (typeof o.bloomHueLevel !== 'string' || !Object.hasOwn(FOLIAGE_HUE_LEVELS, o.bloomHueLevel)) {
      throw new RangeError(
        `resolvePlantPalette: unknown bloomHueLevel "${String(o.bloomHueLevel)}"`,
      );
    }
    bloomKey = o.bloomHueLevel;
  }

  const hueShiftDeg = o.hueShiftDeg === undefined ? 0 : assertFiniteRange(o.hueShiftDeg, -180, 180, 'hueShiftDeg', 'resolvePlantPalette');
  const chromaScale = o.chromaScale === undefined ? 1 : assertFiniteRange(o.chromaScale, 0, 3, 'chromaScale', 'resolvePlantPalette');
  const lightnessShift = o.lightnessShift === undefined ? 0 : assertFiniteRange(o.lightnessShift, -0.5, 0.5, 'lightnessShift', 'resolvePlantPalette');
  const bloomHueShiftDeg = o.bloomHueShiftDeg === undefined
    ? hueShiftDeg
    : assertFiniteRange(o.bloomHueShiftDeg, -180, 180, 'bloomHueShiftDeg', 'resolvePlantPalette');

  const preset = FOLIAGE_HUE_LEVELS[resolvedKey];
  const bloomPreset = FOLIAGE_HUE_LEVELS[bloomKey];

  const deep = transformHexOklch(preset.foliageDeep, { hueShiftDeg, chromaScale, lightnessShift, maxChroma: MAX_FOLIAGE_CHROMA });
  const mid = transformHexOklch(preset.foliageMid, { hueShiftDeg, chromaScale, lightnessShift, maxChroma: MAX_FOLIAGE_CHROMA });
  const lit = transformHexOklch(preset.foliageLit, { hueShiftDeg, chromaScale, lightnessShift, maxChroma: MAX_FOLIAGE_CHROMA });
  const stem = transformHexOklch(preset.stem, {
    hueShiftDeg: hueShiftDeg * 0.25,
    chromaScale: clamp(chromaScale, 0.4, 1.4),
    lightnessShift: lightnessShift * 0.5,
    maxChroma: 0.08,
  });

  const bloomBaseHex = typeof o.bloomBaseHex === 'string' ? o.bloomBaseHex : bloomPreset.bloom;
  const bloomLitBaseHex = typeof o.bloomLitBaseHex === 'string' ? o.bloomLitBaseHex : bloomPreset.bloomLit;
  const bloom = transformHexOklch(bloomBaseHex, {
    hueShiftDeg: bloomHueShiftDeg,
    chromaScale,
    lightnessShift,
    maxChroma: MAX_BLOOM_CHROMA,
  });
  const bloomLit = transformHexOklch(bloomLitBaseHex, {
    hueShiftDeg: bloomHueShiftDeg,
    chromaScale,
    lightnessShift,
    maxChroma: MAX_BLOOM_CHROMA,
  });

  // Reference K lazily to keep cache warm when K is provided
  if (K && typeof K === 'object') getNeutralFoliageTexture(K);

  return Object.freeze({
    hueLevel: resolvedKey,
    foliageDeep: deep.hex,
    foliageMid: mid.hex,
    foliageLit: lit.hex,
    stem: stem.hex,
    bloom: bloom.hex,
    bloomLit: bloomLit.hex,
    linear: Object.freeze({
      foliageDeep: Object.freeze(deep.linear),
      foliageMid: Object.freeze(mid.linear),
      foliageLit: Object.freeze(lit.linear),
      stem: Object.freeze(stem.linear),
      bloom: Object.freeze(bloom.linear),
      bloomLit: Object.freeze(bloomLit.linear),
    }),
    oklch: Object.freeze({
      foliageDeep: Object.freeze(deep.oklch),
      foliageMid: Object.freeze(mid.oklch),
      foliageLit: Object.freeze(lit.oklch),
      stem: Object.freeze(stem.oklch),
      bloom: Object.freeze(bloom.oklch),
      bloomLit: Object.freeze(bloomLit.oklch),
    }),
  });
}

// ── Shared Material, Wind, and Watertight Geometry Helpers ───────────────────

function createBotanicalMaterials(K, palette, prefix) {
  const neutralTex = getNeutralFoliageTexture(K);
  const makeLeafMat = (hex, name, roughness = 0.86) => {
    const mat = new T.MeshStandardMaterial({
      color: hex,
      map: neutralTex,
      roughness,
      metalness: 0,
    });
    mat.name = name;
    return mat;
  };
  const makeBloomMat = (hex, name, roughness = 0.78) => {
    const mat = new T.MeshStandardMaterial({
      color: hex,
      map: neutralTex,
      roughness,
      metalness: 0,
    });
    mat.name = name;
    return mat;
  };
  const stemMat = K.m.bark.clone();
  stemMat.color.set(palette.stem);
  stemMat.roughness = 0.9;
  stemMat.metalness = 0;
  stemMat.name = `${prefix}.stem`;

  const mats = {
    folDeep: makeLeafMat(palette.foliageDeep, `${prefix}.folDeep`, 0.88),
    folMid: makeLeafMat(palette.foliageMid, `${prefix}.folMid`, 0.85),
    folLit: makeLeafMat(palette.foliageLit, `${prefix}.folLit`, 0.82),
    stem: stemMat,
    bloom: makeBloomMat(palette.bloom, `${prefix}.bloom`, 0.78),
    bloomLit: makeBloomMat(palette.bloomLit, `${prefix}.bloomLit`, 0.74),
  };

  function applyPalette(nextPal) {
    mats.folDeep.color.set(nextPal.foliageDeep);
    mats.folMid.color.set(nextPal.foliageMid);
    mats.folLit.color.set(nextPal.foliageLit);
    mats.stem.color.set(nextPal.stem);
    mats.bloom.color.set(nextPal.bloom);
    mats.bloomLit.color.set(nextPal.bloomLit);
  }

  return { mats, applyPalette };
}

function createVesselMaterial(K, vessel, name) {
  if (vessel === 'brass') {
    return K.m.brass;
  }
  if (vessel === 'stone') {
    return K.m.ashlar;
  }
  if (vessel === 'terracotta') {
    const c = K.m.clay.clone();
    c.color.set('#9A6B50');
    c.roughness = 0.84;
    c.metalness = 0;
    c.name = `${name}.terracotta`;
    return c;
  }
  // 'ceramic' — architectural matte stoneware glaze
  const cer = K.m.porcelain.clone();
  cer.color.set('#CFC9BE');
  cer.roughness = 0.42;
  cer.metalness = 0.02;
  cer.name = `${name}.ceramic`;
  return cer;
}

function createSoilMaterial(K, name) {
  const s = K.m.recess.clone();
  s.color.set('#2B221B');
  s.roughness = 0.96;
  s.metalness = 0;
  s.name = `${name}.soil`;
  return s;
}

function markAnimatedMesh(mesh) {
  mesh.userData.nxNoBake = true;
  mesh.userData.nxSolid = true;
  return mesh;
}

function normalizeWindDir(windDir, out) {
  let wx = DEFAULT_WIND_DIR[0];
  let wz = DEFAULT_WIND_DIR[2];
  if (Array.isArray(windDir) && windDir.length >= 3) {
    if (!Number.isFinite(windDir[0]) || !Number.isFinite(windDir[2])) {
      throw new RangeError('setWind: windDir components must be finite');
    }
    wx = windDir[0];
    wz = windDir[2];
  } else if (windDir && typeof windDir === 'object') {
    if (!Number.isFinite(windDir.x) || !Number.isFinite(windDir.z)) {
      throw new RangeError('setWind: windDir components must be finite');
    }
    wx = windDir.x;
    wz = windDir.z;
  }
  const len = Math.hypot(wx, wz);
  if (len > 1e-6) {
    out[0] = wx / len;
    out[1] = 0;
    out[2] = wz / len;
  } else {
    out[0] = DEFAULT_WIND_DIR[0];
    out[1] = 0;
    out[2] = DEFAULT_WIND_DIR[2];
  }
  return out;
}

function makeGustScratch() {
  return {
    gustEnvelope: 0,
    trunkDeflection: 0,
    branchDeflection: 0,
    leafFlutter: 0,
    frequencies: [0, 0, 0],
    rawDisplacement: [0, 0, 0],
    localPosition: [0, 0, 0],
    displacement: [0, 0, 0],
    preservedLength: 0,
  };
}

/**
 * Watertight closed-manifold tapered tube along a 3D Catmull-Rom curve with
 * twist-free Bishop frames and pole-capped ends.
 */
function createTaperedTubeGeo(K, points, radiusFnOrPair, radialSegs = 7, tubularSegs = 10) {
  const pts = points.map((p) => new T.Vector3(p[0], p[1], p[2]));
  const curve = new T.CatmullRomCurve3(pts, false);
  const segsT = Math.max(2, Math.round(tubularSegs));
  const segsR = Math.max(5, Math.round(radialSegs));

  const evalRadius =
    typeof radiusFnOrPair === 'function'
      ? radiusFnOrPair
      : Array.isArray(radiusFnOrPair)
        ? (u) => lerp(radiusFnOrPair[0], radiusFnOrPair[1], u)
        : () => Number(radiusFnOrPair) || 0.008;

  const rings = segsT + 1;
  const vertCount = rings * segsR + 2;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  const tanPrev = new T.Vector3();
  const tanCurr = new T.Vector3();
  const norm = new T.Vector3();
  const binorm = new T.Vector3();
  const qRot = new T.Quaternion();
  const p = new T.Vector3();
  const vTmp = new T.Vector3();

  for (let i = 0; i < rings; i++) {
    const u = i / segsT;
    curve.getPointAt(u, p);
    curve.getTangentAt(u, tanCurr).normalize();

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

    const r = Math.max(0.0005, evalRadius(u));
    for (let j = 0; j < segsR; j++) {
      const a = (j / segsR) * tau;
      const ca = cos(a);
      const sa = sin(a);
      const vi = i * segsR + j;
      positions[vi * 3] = p.x + (norm.x * ca + binorm.x * sa) * r;
      positions[vi * 3 + 1] = p.y + (norm.y * ca + binorm.y * sa) * r;
      positions[vi * 3 + 2] = p.z + (norm.z * ca + binorm.z * sa) * r;
      uvs[vi * 2] = j / segsR;
      uvs[vi * 2 + 1] = u;
    }
  }

  const startCenter = rings * segsR;
  const endCenter = startCenter + 1;
  curve.getPointAt(0, p);
  positions[startCenter * 3] = p.x;
  positions[startCenter * 3 + 1] = p.y;
  positions[startCenter * 3 + 2] = p.z;
  uvs[startCenter * 2] = 0.5;
  uvs[startCenter * 2 + 1] = 0;

  curve.getPointAt(1, p);
  positions[endCenter * 3] = p.x;
  positions[endCenter * 3 + 1] = p.y;
  positions[endCenter * 3 + 2] = p.z;
  uvs[endCenter * 2] = 0.5;
  uvs[endCenter * 2 + 1] = 1;

  const indices = [];
  for (let i = 0; i < segsT; i++) {
    const r0 = i * segsR;
    const r1 = (i + 1) * segsR;
    for (let j = 0; j < segsR; j++) {
      const jn = (j + 1) % segsR;
      const a = r0 + j;
      const b = r0 + jn;
      const c = r1 + j;
      const d = r1 + jn;
      indices.push(a, b, d, a, d, c);
    }
  }
  for (let j = 0; j < segsR; j++) {
    const jn = (j + 1) % segsR;
    indices.push(startCenter, jn, j);
  }
  const lastRing = segsT * segsR;
  for (let j = 0; j < segsR; j++) {
    const jn = (j + 1) % segsR;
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
 * Watertight 4-sided lenticular leaf blade / petal / palm leaflet geometry
 * (closed spindle with base pole, diamond intermediate rings, and tip pole).
 */
function createSculptedBladeGeo(
  K,
  {
    length = 0.08,
    width = 0.032,
    thickness = 0.0024,
    arch = 0.012,
    cup = 0.002,
    sweep = 0,
    segsL = 5,
    profileFn = null,
  } = {},
) {
  const nSeg = Math.max(3, Math.round(segsL));
  const midRings = nSeg - 1;
  const vertCount = 2 + midRings * 4;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  const evalWidth = profileFn || ((u) => Math.pow(sin(pi * clamp(u, 0.02, 0.98)), 0.78));

  const spineAt = (u) => {
    const along = u * length;
    const bend = arch * sin(pi * u * 0.85) - arch * 0.42 * u * u;
    const lat = sweep * u * u;
    return [lat, bend, along];
  };

  const p0 = spineAt(0);
  positions[0] = p0[0];
  positions[1] = p0[1];
  positions[2] = p0[2];
  uvs[0] = 0.5;
  uvs[1] = 0;

  for (let i = 1; i <= midRings; i++) {
    const u = i / nSeg;
    const c = spineAt(u);
    const prev = spineAt(Math.max(0, u - 0.02));
    const next = spineAt(Math.min(1, u + 0.02));
    let tx = next[0] - prev[0];
    let ty = next[1] - prev[1];
    let tz = next[2] - prev[2];
    const tLen = Math.hypot(tx, ty, tz) || 1;
    tx /= tLen; ty /= tLen; tz /= tLen;

    let sx = 1;
    let sy = 0;
    let sz = 0;
    const ds = sx * tx + sy * ty + sz * tz;
    sx -= ds * tx; sy -= ds * ty; sz -= ds * tz;
    const sLen = Math.hypot(sx, sy, sz) || 1;
    sx /= sLen; sy /= sLen; sz /= sLen;

    let nx = ty * sz - tz * sy;
    let ny = tz * sx - tx * sz;
    let nz = tx * sy - ty * sx;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen; ny /= nLen; nz /= nLen;

    const hw = Math.max(0.0007, width * 0.5 * evalWidth(u));
    const ht = Math.max(0.00045, thickness * 0.5 * (0.45 + 0.55 * sin(pi * u)));
    const cupLift = cup * sin(pi * u);

    const base = 1 + (i - 1) * 4;
    positions[base * 3] = c[0] - sx * hw + nx * cupLift;
    positions[base * 3 + 1] = c[1] - sy * hw + ny * cupLift;
    positions[base * 3 + 2] = c[2] - sz * hw + nz * cupLift;
    uvs[base * 2] = 0; uvs[base * 2 + 1] = u;

    positions[(base + 1) * 3] = c[0] + nx * ht;
    positions[(base + 1) * 3 + 1] = c[1] + ny * ht;
    positions[(base + 1) * 3 + 2] = c[2] + nz * ht;
    uvs[(base + 1) * 2] = 0.5; uvs[(base + 1) * 2 + 1] = u;

    positions[(base + 2) * 3] = c[0] + sx * hw + nx * cupLift;
    positions[(base + 2) * 3 + 1] = c[1] + sy * hw + ny * cupLift;
    positions[(base + 2) * 3 + 2] = c[2] + sz * hw + nz * cupLift;
    uvs[(base + 2) * 2] = 1; uvs[(base + 2) * 2 + 1] = u;

    positions[(base + 3) * 3] = c[0] - nx * ht;
    positions[(base + 3) * 3 + 1] = c[1] - ny * ht;
    positions[(base + 3) * 3 + 2] = c[2] - nz * ht;
    uvs[(base + 3) * 2] = 0.5; uvs[(base + 3) * 2 + 1] = u;
  }

  const tipIdx = vertCount - 1;
  const pEnd = spineAt(1);
  positions[tipIdx * 3] = pEnd[0];
  positions[tipIdx * 3 + 1] = pEnd[1];
  positions[tipIdx * 3 + 2] = pEnd[2];
  uvs[tipIdx * 2] = 0.5;
  uvs[tipIdx * 2 + 1] = 1;

  const indices = [];
  for (let j = 0; j < 4; j++) {
    const jn = (j + 1) % 4;
    indices.push(0, 1 + jn, 1 + j);
  }
  for (let i = 0; i < midRings - 1; i++) {
    const r0 = 1 + i * 4;
    const r1 = r0 + 4;
    for (let j = 0; j < 4; j++) {
      const jn = (j + 1) % 4;
      indices.push(r0 + j, r0 + jn, r1 + jn, r0 + j, r1 + jn, r1 + j);
    }
  }
  const lastR = 1 + (midRings - 1) * 4;
  for (let j = 0; j < 4; j++) {
    const jn = (j + 1) % 4;
    indices.push(tipIdx, lastR + j, lastR + jn);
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
 * Watertight architectural fenestrated-silhouette Monstera broad leaf geometry:
 * cordate contour with deep paired margin splits extruded into a closed manifold
 * and arched smoothly along the midrib via a topology-preserving diffeomorphism.
 */
function createFenestratedLeafGeo(K, { length = 0.34, width = 0.28, thickness = 0.0055, arch = 0.042 } = {}) {
  const hw = width * 0.5;
  const L = length;
  // Right margin profile from petiole notch (z = 0) to pointed apex (z = L)
  // Deep paired splits carve the iconic Monstera deliciosa fenestrated silhouette.
  const rightPts = [
    [0, 0.0],
    [hw * 0.34, -L * 0.03],
    [hw * 0.72, L * 0.06],
    [hw * 0.92, L * 0.19],
    [hw * 0.88, L * 0.25],
    // First fenestration notch
    [hw * 0.26, L * 0.29],
    [hw * 0.26, L * 0.34],
    [hw * 0.96, L * 0.39],
    [hw * 1.0, L * 0.51],
    // Second fenestration notch
    [hw * 0.28, L * 0.56],
    [hw * 0.28, L * 0.61],
    [hw * 0.86, L * 0.66],
    [hw * 0.78, L * 0.76],
    // Third fenestration notch
    [hw * 0.30, L * 0.79],
    [hw * 0.30, L * 0.83],
    [hw * 0.54, L * 0.88],
    [hw * 0.26, L * 0.95],
    [0, L],
  ];

  const shape = new T.Shape();
  shape.moveTo(rightPts[0][0], rightPts[0][1]);
  for (let i = 1; i < rightPts.length; i++) {
    shape.lineTo(rightPts[i][0], rightPts[i][1]);
  }
  for (let i = rightPts.length - 2; i >= 1; i--) {
    shape.lineTo(-rightPts[i][0], rightPts[i][1]);
  }
  shape.closePath();

  const geo = new T.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, curveSegments: 4 });
  // Map shape (x, y_shape, z_extrude) -> blade (x, y_thick, z_along)
  geo.rotateX(pi / 2);
  // After rotateX(+pi/2): (x, y, z) -> (x, -z, y), so z_extrude maps to -y; shift up by thickness/2
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const px = pos.getX(i);
    const py = pos.getY(i) + thickness * 0.5;
    const pz = pos.getZ(i);
    const u = clamp(pz / L, 0, 1);
    const lat = clamp(Math.abs(px) / Math.max(1e-4, hw), 0, 1);
    const midribArch = arch * sin(pi * u * 0.82) - arch * 0.52 * u * u;
    const marginDroop = -arch * 0.26 * lat * lat * sin(pi * clamp(u, 0.05, 0.98));
    pos.setXYZ(i, px, py + midribArch + marginDroop, pz);
    if (uv) uv.setXY(i, px / width + 0.5, u);
  }
  pos.needsUpdate = true;
  if (uv) uv.needsUpdate = true;
  K.ensureOutward(geo);
  geo.computeVertexNormals();
  return geo;
}

function buildTurnedVessel(K, parent, mat, soilMat, { rBase, rRim, potH, wallT, name }) {
  const soilY = potH - Math.max(0.014, potH * 0.08);
  K.turnHollow(
    parent,
    mat,
    [
      [0, 0],
      [rBase, 0],
      [rBase * 1.03, potH * 0.09],
      [lerp(rBase, rRim, 0.72), potH * 0.74],
      [rRim, potH * 0.88],
      [rRim * 1.025, potH * 0.95],
      [rRim * 1.005, potH],
    ],
    [
      [rRim - wallT, potH],
      [rRim - wallT, potH * 0.88],
      [rBase - wallT * 0.9, potH * 0.14],
      [0, potH * 0.14],
    ],
    0,
    0,
    0,
    24,
  ).name = `${name}.vessel`;

  const soilR = rRim - wallT * 1.04;
  const soilPeak = soilY + Math.min(0.018, potH * 0.06);
  K.lathe(
    parent,
    soilMat,
    [
      [0, potH * 0.15],
      [rBase - wallT * 1.05, potH * 0.15],
      [soilR, soilY - 0.004],
      [soilR * 0.72, soilY + 0.006],
      [soilR * 0.34, soilPeak - 0.002],
      [0, soilPeak],
    ],
    0,
    0,
    0,
    20,
  ).name = `${name}.soil`;

  return { soilY, soilPeak };
}

function makeWindDriver(g, pivots, maxHeight, swayGain = 1.0) {
  const _gustOut = makeGustScratch();
  const _anchorPos = [0, 0, 0];
  const _windDir = [DEFAULT_WIND_DIR[0], 0, DEFAULT_WIND_DIR[2]];

  function setWind(t = 0, strength = 1, windDir = DEFAULT_WIND_DIR) {
    if (typeof t !== 'number' || !Number.isFinite(t)) {
      throw new RangeError(`setWind: t must be finite (got ${String(t)})`);
    }
    const field = strength?.isWindField ? strength : null;
    if (!field && (typeof strength !== 'number' || !Number.isFinite(strength) || strength < 0)) {
      throw new RangeError(`setWind: strength must be a non-negative finite number (got ${String(strength)})`);
    }
    const dir = field ? field.heading(t, _windDir) : normalizeWindDir(windDir, _windDir);
    _anchorPos[0] = g.position.x;
    _anchorPos[1] = g.position.y;
    _anchorPos[2] = g.position.z;
    const s = (field ? 1 : strength) * swayGain;

    for (let i = 0; i < pivots.length; i++) {
      const pv = pivots[i];
      evalWindGust(
        _anchorPos,
        t,
        {
          localPos: pv.localPos,
          maxHeight: Math.max(0.25, maxHeight),
          windDir: dir,
          trunkFreq: pv.freq ?? 0.26,
          trunkAmp: (pv.trunkAmp ?? 0.045) * s,
          branchAmp: (pv.branchAmp ?? 0.028) * s,
          leafAmp: (pv.leafAmp ?? 0.015) * s,
          seed: pv.seed,
          field,
        },
        _gustOut,
      );
      const bend = (_gustOut.trunkDeflection + _gustOut.branchDeflection + _gustOut.leafFlutter) * (pv.rotGain ?? 2.8);
      const cross = _gustOut.leafFlutter * (pv.crossGain ?? 2.2);
      if (pv.translate) {
        pv.node.position.set(
          pv.home[0] + _gustOut.displacement[0] * pv.translate,
          pv.home[1] + _gustOut.displacement[1] * pv.translate,
          pv.home[2] + _gustOut.displacement[2] * pv.translate,
        );
      }
      pv.node.rotation.set(
        pv.baseRx + bend * dir[2] + cross * dir[0],
        pv.baseRy + cross * 0.4,
        pv.baseRz - bend * dir[0] + cross * dir[2],
      );
    }
  }
  return setWind;
}

// ── 1. Climbing Vine (Wall-Hugging / Trellis) ────────────────────────────────

/**
 * Wall-hugging or trellis-mounted woody climbing vine with branching tendrils
 * and staggered watertight leaf clusters (`tagProp({ mounted: true })`).
 */
export function createClimbingVine(K, parent, opts = {}) {
  const fnName = 'createClimbingVine';
  assertPlacementOpts(opts, fnName);
  const width = opts.width === undefined ? 1.2 : assertFiniteRange(opts.width, 0.25, 6.0, 'width', fnName);
  const height = opts.height === undefined ? 2.2 : assertFiniteRange(opts.height, 0.4, 6.0, 'height', fnName);
  const depth = opts.depth === undefined ? 0.16 : assertFiniteRange(opts.depth, 0.06, 0.6, 'depth', fnName);
  const stemsCount = opts.stems === undefined ? 3 : assertIntegerRange(opts.stems, 1, 8, 'stems', fnName);
  const seed = opts.seed ?? 1;
  const hasTrellis = opts.trellis !== false;
  let currentPalette = resolvePlantPalette(K, { hueLevel: opts.hueLevel ?? (opts.season ? undefined : 'deep_evergreen'), ...opts });

  const name = uid('ClimbingVine', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const { mats, applyPalette } = createBotanicalMaterials(K, currentPalette, name);

  // Optional slim architectural trellis frame flush against wall plane z = 0
  if (hasTrellis) {
    const trellisMat = K.m.bronzeDark;
    const vCount = Math.max(2, Math.round(width / 0.38) + 1);
    const hCount = Math.max(3, Math.round(height / 0.44) + 1);
    for (let i = 0; i < vCount; i++) {
      const x = lerp(-width * 0.48, width * 0.48, i / (vCount - 1));
      K.boxOn(g, trellisMat, x, 0.02, 0.014, 0.016, height - 0.04, 0.014).name = `${name}.trellisV.${i}`;
    }
    for (let j = 0; j < hCount; j++) {
      const y = lerp(0.08, height - 0.06, j / (hCount - 1));
      K.box(g, trellisMat, 0, y, 0.024, width * 0.98, 0.012, 0.012).name = `${name}.trellisH.${j}`;
    }
  }

  const leafGeo = createSculptedBladeGeo(K, {
    length: 0.072,
    width: 0.056,
    thickness: 0.0028,
    arch: 0.008,
    cup: 0.0022,
    segsL: 5,
    profileFn: (u) => {
      // Cordate ivy-leaf silhouette: broad basal lobes tapering to pointed tip
      const base = Math.sin(pi * Math.pow(clamp(u, 0.01, 0.99), 0.65));
      return clamp(base * (1.0 + 0.16 * Math.sin(u * pi * 2)), 0.08, 1.15);
    },
  });

  const pivots = [];
  const baseZ = hasTrellis ? 0.036 : 0.018;

  for (let s = 0; s < stemsCount; s++) {
    const uStem = stemsCount === 1 ? 0.5 : s / (stemsCount - 1);
    const baseX = lerp(-width * 0.34, width * 0.34, uStem);
    const knots = 6;
    const pts = [];
    for (let k = 0; k < knots; k++) {
      const u = k / (knots - 1);
      const swayX = Math.sin(u * pi * 2.2 + seed * 1.7 + s * 2.1) * width * 0.16;
      const px = clamp(baseX + swayX, -width * 0.46, width * 0.46);
      const py = lerp(0.03, height * (0.9 + 0.08 * hash01(seed, s * 13 + 3)), u);
      const pz = baseZ + (0.012 + (depth - baseZ) * 0.45 * (0.4 + 0.6 * sin(u * pi)));
      pts.push([px, py, pz]);
    }

    const vineGeo = createTaperedTubeGeo(K, pts, [0.011, 0.0032], 6, 12);
    K.solid(K.mesh(g, vineGeo, mats.stem)).name = `${name}.stem.${s}`;

    // Lateral tendrils + staggered animated leaf clusters
    const clustersPerStem = 5;
    for (let c = 0; c < clustersPerStem; c++) {
      const uC = lerp(0.14, 0.94, c / (clustersPerStem - 1));
      const idxF = uC * (knots - 1);
      const i0 = Math.min(knots - 2, Math.floor(idxF));
      const frac = idxF - i0;
      const cx = lerp(pts[i0][0], pts[i0 + 1][0], frac);
      const cy = lerp(pts[i0][1], pts[i0 + 1][1], frac);
      const cz = lerp(pts[i0][2], pts[i0 + 1][2], frac);
      const side = (s + c) % 2 === 0 ? 1 : -1;
      const reachX = side * (0.08 + 0.08 * hash01(seed, s * 31 + c * 7));
      const reachY = 0.04 + 0.05 * hash01(seed, s * 37 + c * 11);
      const tipX = clamp(cx + reachX, -width * 0.48, width * 0.48);
      const tipY = clamp(cy + reachY, 0.06, height - 0.04);
      const tipZ = Math.min(depth, cz + 0.035 + 0.025 * hash01(seed, s * 41 + c * 13));

      const tendrilGeo = createTaperedTubeGeo(
        K,
        [
          [cx, cy, cz],
          [lerp(cx, tipX, 0.55), lerp(cy, tipY, 0.5) + 0.015, lerp(cz, tipZ, 0.6)],
          [tipX, tipY, tipZ],
        ],
        [0.0045, 0.0018],
        5,
        6,
      );
      K.solid(K.mesh(g, tendrilGeo, mats.stem)).name = `${name}.tendril.${s}.${c}`;

      const pivot = K.dynamic(g, `${name}.cluster.${s}.${c}`, tipX, tipY, tipZ);
      const leavesInCluster = 3;
      for (let lf = 0; lf < leavesInCluster; lf++) {
        const lMat = lf === 0 ? mats.folDeep : lf === 1 ? mats.folMid : mats.folLit;
        const leaf = markAnimatedMesh(K.mesh(pivot, leafGeo, lMat, (lf - 1) * 0.024, (lf % 2) * 0.018, 0.006 * lf));
        const sc = 0.78 + 0.34 * hash01(seed, s * 53 + c * 17 + lf * 3);
        leaf.scale.setScalar(sc);
        leaf.rotation.set(
          0.32 + 0.22 * (lf - 1),
          side * 0.45 + (lf - 1) * 0.55,
          (lf - 1) * 0.24,
        );
        leaf.name = `${name}.leaf.${s}.${c}.${lf}`;
      }

      pivots.push({
        node: pivot,
        home: [tipX, tipY, tipZ],
        localPos: [tipX, tipY, tipZ],
        baseRx: 0,
        baseRy: 0,
        baseRz: 0,
        trunkAmp: 0.018,
        branchAmp: 0.026,
        leafAmp: 0.018,
        rotGain: 3.4,
        crossGain: 2.6,
        translate: 0.25,
        seed: seed * 17 + s * 5.3 + c * 2.1,
      });
    }
  }

  const setWind = makeWindDriver(g, pivots, height, 1.0);
  setWind(0, 1);

  const info = {
    width,
    height,
    depth,
    trellis: hasTrellis,
    stems: stemsCount,
    clusters: pivots.length,
    hueLevel: currentPalette.hueLevel,
    palette: currentPalette,
  };

  function setHueLevel(hueOpts = {}) {
    const next = resolvePlantPalette(K, { hueLevel: currentPalette.hueLevel, ...hueOpts });
    currentPalette = next;
    applyPalette(next);
    info.hueLevel = next.hueLevel;
    info.palette = next;
    return next;
  }

  tagProp(g, { id: name, mounted: true, key: Boolean(opts.key) });
  const top = K.anchor(g, `${name}.top`, 0, height, depth * 0.5);
  const center = K.anchor(g, `${name}.center`, 0, height * 0.5, depth * 0.5);

  return expose(g, { setWind, setTime: setWind, setHueLevel }, { top, center }, info);
}

// ── 2. Window Planter Box ────────────────────────────────────────────────────

const PLANTER_MATERIALS = Object.freeze(['timber', 'zinc', 'stone']);

/**
 * Timber, weathered zinc, or stone architectural window sill planter box
 * overflowing with trailing ivy and flowering herbs. Grounded strictly at `y = 0`
 * and proportioned for `placePropSafely(..., { strict: true })`.
 */
export function createWindowPlanterBox(K, parent, opts = {}) {
  const fnName = 'createWindowPlanterBox';
  assertPlacementOpts(opts, fnName);
  const width = opts.width === undefined ? 0.68 : assertFiniteRange(opts.width, 0.28, 2.4, 'width', fnName);
  const depth = opts.depth === undefined ? 0.22 : assertFiniteRange(opts.depth, 0.12, 0.55, 'depth', fnName);
  const height = opts.height === undefined ? 0.19 : assertFiniteRange(opts.height, 0.10, 0.45, 'height', fnName);
  const materialKind = assertEnum(opts.material ?? 'timber', PLANTER_MATERIALS, 'material', fnName);
  const hasBlooms = opts.blooms !== false;
  const seed = opts.seed ?? 1;
  let currentPalette = resolvePlantPalette(K, { hueLevel: opts.hueLevel ?? (opts.season ? undefined : 'spring_sage'), ...opts });

  const name = uid('WindowPlanterBox', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const { mats, applyPalette } = createBotanicalMaterials(K, currentPalette, name);

  const boxMat =
    materialKind === 'zinc'
      ? (() => {
          const z = K.m.steel.clone();
          z.color.set('#7C848A');
          z.roughness = 0.52;
          z.metalness = 0.58;
          z.name = `${name}.zinc`;
          return z;
        })()
      : materialKind === 'stone'
        ? K.m.ashlar
        : K.m.oak;
  const trimMat = materialKind === 'zinc' ? K.m.castIron : K.m.brass;
  const soilMat = createSoilMaterial(K, name);

  const wallT = clamp(Math.min(width, depth) * 0.085, 0.012, 0.022);
  const baseH = 0.024;
  const hw = width * 0.5;
  const hd = depth * 0.5;

  // Solid base seated strictly at y = 0 + 4 closed walls + top lip rim
  K.boxOn(g, boxMat, 0, 0, 0, width, baseH, depth).name = `${name}.base`;
  K.boxOn(g, boxMat, 0, baseH, hd - wallT * 0.5, width, height - baseH, wallT).name = `${name}.frontWall`;
  K.boxOn(g, boxMat, 0, baseH, -hd + wallT * 0.5, width, height - baseH, wallT).name = `${name}.backWall`;
  K.boxOn(g, boxMat, -hw + wallT * 0.5, baseH, 0, wallT, height - baseH, depth - wallT * 2).name = `${name}.leftWall`;
  K.boxOn(g, boxMat, hw - wallT * 0.5, baseH, 0, wallT, height - baseH, depth - wallT * 2).name = `${name}.rightWall`;

  // Top moulded rim strips (flush width/depth so base hull matches full hull cleanly)
  const rimH = 0.014;
  K.boxOn(g, trimMat, 0, height - rimH, hd - wallT * 0.4, width, rimH, wallT * 1.1).name = `${name}.rimFront`;
  K.boxOn(g, trimMat, 0, height - rimH, -hd + wallT * 0.4, width, rimH, wallT * 1.1).name = `${name}.rimBack`;
  // Corner strap accents
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      K.boxOn(
        g,
        trimMat,
        sx * (hw - 0.008),
        0.02,
        sz * (hd - 0.008),
        0.018,
        height - 0.04,
        0.018,
      ).name = `${name}.corner.${sx > 0 ? 'R' : 'L'}.${sz > 0 ? 'F' : 'B'}`;
    }
  }

  // Soil bed seated inside the trough
  const soilY = height - 0.026;
  K.boxOn(g, soilMat, 0, baseH, 0, width - wallT * 2.04, soilY - baseH, depth - wallT * 2.04).name = `${name}.soil`;

  const herbLeafGeo = createSculptedBladeGeo(K, {
    length: 0.048,
    width: 0.022,
    thickness: 0.0022,
    arch: 0.006,
    cup: 0.0016,
    segsL: 4,
  });
  const ivyLeafGeo = createSculptedBladeGeo(K, {
    length: 0.042,
    width: 0.032,
    thickness: 0.0022,
    arch: 0.005,
    cup: 0.0014,
    segsL: 4,
  });

  const pivots = [];
  const herbCount = clamp(Math.round(width / 0.12), 3, 12);

  // Upright flowering herb sprigs inside the trough
  for (let i = 0; i < herbCount; i++) {
    const u = herbCount === 1 ? 0.5 : i / (herbCount - 1);
    const hx = lerp(-hw + wallT + 0.055, hw - wallT - 0.055, u);
    const hz = (hash01(seed, 11 + i) - 0.5) * Math.max(0.02, depth - wallT * 2 - 0.07);
    const stemH = 0.12 + 0.07 * hash01(seed, 23 + i);
    const pivot = K.dynamic(g, `${name}.herb.${i}`, hx, soilY, hz);

    const stemPath = [
      [0, 0, 0],
      [(hash01(seed, 31 + i) - 0.5) * 0.018, stemH * 0.52, (hash01(seed, 37 + i) - 0.5) * 0.018],
      [(hash01(seed, 41 + i) - 0.5) * 0.024, stemH, (hash01(seed, 43 + i) - 0.5) * 0.024],
    ];
    const stemGeo = createTaperedTubeGeo(K, stemPath, [0.0036, 0.0016], 5, 6);
    markAnimatedMesh(K.mesh(pivot, stemGeo, mats.stem)).name = `${name}.herbStem.${i}`;

    // Leaves spring from the stem where it really is, bends included.
    const stemCurve = new T.CatmullRomCurve3(stemPath.map((p) => new T.Vector3(...p)));
    for (let k = 0; k < 4; k++) {
      const az = k * 1.57 + i * 0.7;
      const at = stemCurve.getPoint(lerp(0.32, 0.85, k / 3));
      const lf = markAnimatedMesh(K.mesh(pivot, herbLeafGeo, k > 1 ? mats.folLit : mats.folMid, at.x, at.y, at.z));
      lf.rotation.set(-0.35, az, 0);
      lf.name = `${name}.herbLeaf.${i}.${k}`;
    }

    if (hasBlooms) {
      const topX = (hash01(seed, 41 + i) - 0.5) * 0.024;
      const topZ = (hash01(seed, 43 + i) - 0.5) * 0.024;
      for (let b = 0; b < 3; b++) {
        const ba = (b * tau) / 3 + i * 0.5;
        const bl = markAnimatedMesh(
          K.egg(
            pivot,
            b === 0 ? mats.bloomLit : mats.bloom,
            topX + cos(ba) * 0.0075,
            stemH + 0.006 + b * 0.003,
            topZ + sin(ba) * 0.0075,
            0.010,
            0.011,
            0.010,
            8,
          ),
        );
        bl.name = `${name}.herbBloom.${i}.${b}`;
      }
    }

    pivots.push({
      node: pivot,
      home: [hx, soilY, hz],
      localPos: [hx, soilY + stemH, hz],
      baseRx: 0,
      baseRy: 0,
      baseRz: 0,
      trunkAmp: 0.016,
      branchAmp: 0.022,
      leafAmp: 0.014,
      rotGain: 3.0,
      crossGain: 2.2,
      translate: 0,
      seed: seed * 13 + i * 2.9,
    });
  }

  // Trailing ivy runners draping modestly over the front rim (strictly above y >= 0.035 so localMinY === 0)
  const runnerCount = clamp(Math.round(width / 0.16), 2, 8);
  for (let r = 0; r < runnerCount; r++) {
    const u = runnerCount === 1 ? 0.5 : (r + 0.5) / runnerCount;
    const rx = lerp(-hw + 0.06, hw - 0.06, u);
    const dropLen = Math.min(height - 0.045, 0.08 + 0.05 * hash01(seed, 71 + r));
    const pivot = K.dynamic(g, `${name}.ivyRunner.${r}`, rx, height - 0.005, hd - wallT * 0.5);

    const runnerPath = [
      // Rooted in the soil, up behind the rim, over it, and down clear of the front.
      [0, -0.027, -wallT * 0.5 - 0.013],
      [0, 0.002, -wallT * 0.5 - 0.009],
      [0, 0.0105, 0.001],
      [0, 0.003, wallT * 0.65 + 0.011],
      [(hash01(seed, 83 + r) - 0.5) * 0.022, -dropLen * 0.5, wallT * 0.65 + 0.018],
      [(hash01(seed, 89 + r) - 0.5) * 0.032, -dropLen, wallT * 0.65 + 0.017],
    ];
    const runnerGeo = createTaperedTubeGeo(K, runnerPath, [0.0032, 0.0014], 5, 7);
    const runnerCurve = new T.CatmullRomCurve3(runnerPath.map((p) => new T.Vector3(...p)));
    // Point of the runner at a height on its way down the front.
    const hangingAt = (y) => { let best = runnerCurve.getPoint(1); for (let q = 0; q <= 60; q++) { const p = runnerCurve.getPoint(0.5 + q / 120); if (Math.abs(p.y - y) < Math.abs(best.y - y)) best = p; } return best; };
    markAnimatedMesh(K.mesh(pivot, runnerGeo, mats.stem)).name = `${name}.ivyStem.${r}`;

    for (let k = 0; k < 3; k++) {
      const uk = (k + 1) / 3;
      const at = hangingAt(-dropLen * uk * 0.88);
      const side = k % 2 === 0 ? 1 : -1;
      const lf = markAnimatedMesh(K.mesh(pivot, ivyLeafGeo, k === 2 ? mats.folLit : mats.folDeep, at.x + side * 0.0015, at.y, at.z));
      lf.rotation.set(0.65, side * 0.55, side * 0.15);
      lf.name = `${name}.ivyLeaf.${r}.${k}`;
    }

    pivots.push({
      node: pivot,
      home: [rx, height - 0.005, hd - wallT * 0.5],
      localPos: [rx, height, hd],
      baseRx: 0,
      baseRy: 0,
      baseRz: 0,
      trunkAmp: 0.012,
      branchAmp: 0.020,
      leafAmp: 0.014,
      rotGain: 2.6,
      crossGain: 2.0,
      translate: 0,
      seed: seed * 29 + r * 4.1,
    });
  }

  const setWind = makeWindDriver(g, pivots, height + 0.2, 0.85);
  setWind(0, 1);

  const info = {
    width,
    depth,
    height,
    material: materialKind,
    blooms: hasBlooms,
    hueLevel: currentPalette.hueLevel,
    palette: currentPalette,
  };

  function setHueLevel(hueOpts = {}) {
    const next = resolvePlantPalette(K, { hueLevel: currentPalette.hueLevel, ...hueOpts });
    currentPalette = next;
    applyPalette(next);
    info.hueLevel = next.hueLevel;
    info.palette = next;
    return next;
  }

  tagProp(g, { id: name, key: Boolean(opts.key) });
  const top = K.anchor(g, `${name}.top`, 0, height + 0.16, 0);
  return expose(g, { setWind, setTime: setWind, setHueLevel }, { top }, info);
}

// ── 3. Sculpted Topiary / Boxwood Hedge Row ──────────────────────────────────

/**
 * Sculpted topiary/boxwood garden hedge with organic lobed foliage clusters
 * and optional ashlar stone curb, tagged as a solid `tagFurniture` barrier.
 */
export function createHedgeRow(K, parent, opts = {}) {
  const fnName = 'createHedgeRow';
  assertPlacementOpts(opts, fnName);
  const length = opts.length === undefined ? 2.4 : assertFiniteRange(opts.length, 0.5, 12.0, 'length', fnName);
  const height = opts.height === undefined ? 1.05 : assertFiniteRange(opts.height, 0.35, 2.8, 'height', fnName);
  const depth = opts.depth === undefined ? 0.56 : assertFiniteRange(opts.depth, 0.24, 1.4, 'depth', fnName);
  const hasPlinth = opts.plinth !== false;
  const seed = opts.seed ?? 1;
  let currentPalette = resolvePlantPalette(K, { hueLevel: opts.hueLevel ?? (opts.season ? undefined : 'deep_evergreen'), ...opts });

  const name = uid('HedgeRow', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const { mats, applyPalette } = createBotanicalMaterials(K, currentPalette, name);
  const soilMat = createSoilMaterial(K, name);

  const plinthH = hasPlinth ? Math.min(0.14, height * 0.16) : 0;
  if (hasPlinth) {
    K.boxOn(g, K.m.ashlar, 0, 0, 0, length, plinthH, depth).name = `${name}.plinth`;
    K.boxOn(g, soilMat, 0, plinthH - 0.002, 0, length - 0.08, 0.02, depth - 0.08).name = `${name}.soil`;
  }

  const hedgeBaseY = hasPlinth ? plinthH + 0.01 : 0;
  const hedgeH = height - hedgeBaseY;
  // Core sculpted boxwood volume (static, slightly inset so organic lobes wrap it seamlessly)
  K.roundedBox(
    g,
    mats.folDeep,
    0,
    hedgeBaseY + hedgeH * 0.48,
    0,
    Math.max(0.2, length - 0.08),
    Math.max(0.15, hedgeH * 0.88),
    Math.max(0.12, depth - 0.08),
    { radius: Math.min(0.06, depth * 0.14), segments: 2 },
  ).name = `${name}.core`;

  // Woody interior base trunks when unplinthed so hedge roots visibly meet y = 0
  const postCount = Math.max(2, Math.round(length / 0.65));
  for (let i = 0; i < postCount; i++) {
    const px = lerp(-length * 0.38, length * 0.38, i / (postCount - 1));
    K.cylOn(g, mats.stem, px, hasPlinth ? plinthH : 0, 0, 0.028, hedgeH * 0.45, 8).name = `${name}.trunk.${i}`;
  }

  // Sculpted organic lobed clusters across top, front, back, and end caps
  const pivots = [];
  const cols = Math.max(3, Math.round(length / 0.34));
  const stepX = (length - 0.18) / Math.max(1, cols - 1);

  for (let c = 0; c < cols; c++) {
    const cx = cols === 1 ? 0 : -length * 0.5 + 0.09 + c * stepX;

    // Crown top lobes
    const topY = hedgeBaseY + hedgeH * (0.86 + 0.06 * hash01(seed, c * 11 + 1));
    const topZ = (hash01(seed, c * 11 + 2) - 0.5) * depth * 0.22;
    const rx = Math.min(stepX * 0.68, depth * 0.44);
    const ry = Math.min(hedgeH * 0.18, 0.16);
    const rz = depth * (0.38 + 0.08 * hash01(seed, c * 11 + 3));

    const crownPivot = K.dynamic(g, `${name}.topLobe.${c}`, cx, topY, topZ);
    markAnimatedMesh(K.egg(crownPivot, c % 2 === 0 ? mats.folLit : mats.folMid, 0, 0, 0, rx, ry, rz, 12)).name = `${name}.crownMesh.${c}`;
    pivots.push({
      node: crownPivot,
      home: [cx, topY, topZ],
      localPos: [cx, topY, topZ],
      baseRx: 0,
      baseRy: 0,
      baseRz: 0,
      trunkAmp: 0.012,
      branchAmp: 0.016,
      leafAmp: 0.010,
      rotGain: 1.4,
      crossGain: 1.1,
      translate: 0.18,
      seed: seed * 19 + c * 3.7,
    });

    // Side organic contour lobes (front & back)
    for (const side of [-1, 1]) {
      const sy = hedgeBaseY + hedgeH * (0.45 + 0.25 * hash01(seed, c * 23 + (side > 0 ? 5 : 9)));
      const sz = side * (depth * 0.36);
      const sidePivot = K.dynamic(g, `${name}.sideLobe.${c}.${side > 0 ? 'F' : 'B'}`, cx, sy, sz);
      markAnimatedMesh(
        K.egg(
          sidePivot,
          side > 0 ? mats.folMid : mats.folDeep,
          0,
          0,
          0,
          rx * 0.92,
          hedgeH * 0.26,
          depth * 0.16,
          10,
        ),
      ).name = `${name}.sideMesh.${c}.${side > 0 ? 'F' : 'B'}`;
      pivots.push({
        node: sidePivot,
        home: [cx, sy, sz],
        localPos: [cx, sy, sz],
        baseRx: 0,
        baseRy: 0,
        baseRz: 0,
        trunkAmp: 0.008,
        branchAmp: 0.012,
        leafAmp: 0.009,
        rotGain: 1.1,
        crossGain: 0.9,
        translate: 0.14,
        seed: seed * 31 + c * 4.3 + (side > 0 ? 1.1 : 2.7),
      });
    }
  }

  const setWind = makeWindDriver(g, pivots, height, 0.75);
  setWind(0, 1);

  const solid = solidSpan('hedge', -length * 0.5, length * 0.5, 0, height, -depth * 0.5, depth * 0.5);
  tagFurniture(g, {
    id: name,
    kind: 'hedge_row',
    solids: [solid],
    grounded: true,
    corridorExempt: Boolean(opts.corridorExempt),
  });

  const info = {
    length,
    height,
    depth,
    plinth: hasPlinth,
    lobes: pivots.length,
    hueLevel: currentPalette.hueLevel,
    palette: currentPalette,
    solid,
  };

  function setHueLevel(hueOpts = {}) {
    const next = resolvePlantPalette(K, { hueLevel: currentPalette.hueLevel, ...hueOpts });
    currentPalette = next;
    applyPalette(next);
    info.hueLevel = next.hueLevel;
    info.palette = next;
    return next;
  }

  const top = K.anchor(g, `${name}.top`, 0, height, 0);
  return expose(g, { setWind, setTime: setWind, setHueLevel }, { top }, info);
}

// ── 4. Flowering Shrub (Lavender / Hydrangea / Rose / Camellia) ──────────────

const SHRUB_VARIANTS = Object.freeze({
  lavender: Object.freeze({
    defaultHueLevel: 'spring_sage',
    bloomBaseHex: '#846BB2',
    bloomLitBaseHex: '#A68ED0',
  }),
  hydrangea: Object.freeze({
    defaultHueLevel: 'summer_olive',
    bloomBaseHex: '#6F8EC0',
    bloomLitBaseHex: '#95B1DC',
  }),
  rose: Object.freeze({
    defaultHueLevel: 'deep_evergreen',
    bloomBaseHex: '#B65460',
    bloomLitBaseHex: '#D17A84',
  }),
  camellia: Object.freeze({
    defaultHueLevel: 'deep_evergreen',
    bloomBaseHex: '#CA8490',
    bloomLitBaseHex: '#E0A8B2',
  }),
});
const SHRUB_VESSELS = Object.freeze(['ceramic', 'terracotta', 'stone', 'brass']);

/**
 * Flowering shrub (`variant: 'lavender' | 'hydrangea' | 'rose' | 'camellia'`)
 * with customizable foliage & bloom OKLCH hue levels, floor-standing or potted
 * (`y = 0`, `tagProp`).
 */
export function createFloweringShrub(K, parent, opts = {}) {
  const fnName = 'createFloweringShrub';
  assertPlacementOpts(opts, fnName);
  const variant = assertEnum(opts.variant ?? 'hydrangea', Object.keys(SHRUB_VARIANTS), 'variant', fnName);
  const potted = Boolean(opts.potted);
  const vessel = assertEnum(opts.vessel ?? 'terracotta', SHRUB_VESSELS, 'vessel', fnName);
  const height = opts.height === undefined ? 0.78 : assertFiniteRange(opts.height, 0.25, 2.0, 'height', fnName);
  const spread = opts.spread === undefined ? 0.58 : assertFiniteRange(opts.spread, 0.2, 1.8, 'spread', fnName);
  const seed = opts.seed ?? 1;

  const vSpec = SHRUB_VARIANTS[variant];
  const basePaletteOpts = {
    hueLevel: opts.hueLevel ?? (opts.season ? undefined : vSpec.defaultHueLevel),
    season: opts.season,
    hueShiftDeg: opts.hueShiftDeg,
    chromaScale: opts.chromaScale,
    lightnessShift: opts.lightnessShift,
    bloomHueLevel: opts.bloomHueLevel,
    bloomHueShiftDeg: opts.bloomHueShiftDeg,
    bloomBaseHex: opts.bloomHueLevel ? undefined : vSpec.bloomBaseHex,
    bloomLitBaseHex: opts.bloomHueLevel ? undefined : vSpec.bloomLitBaseHex,
  };
  let currentPalette = resolvePlantPalette(K, basePaletteOpts);

  const name = uid('FloweringShrub', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const { mats, applyPalette } = createBotanicalMaterials(K, currentPalette, name);
  const soilMat = createSoilMaterial(K, name);

  let baseY = 0;
  if (potted) {
    const potH = clamp(height * 0.34, 0.14, 0.42);
    const rRim = clamp(spread * 0.34, 0.08, 0.28);
    const rBase = rRim * 0.76;
    const potMat = createVesselMaterial(K, vessel, name);
    const built = buildTurnedVessel(K, g, potMat, soilMat, {
      rBase,
      rRim,
      potH,
      wallT: clamp(rRim * 0.12, 0.011, 0.022),
      name,
    });
    baseY = built.soilY;
  } else {
    // Grounded organic loam root mound strictly seated at y = 0
    const moundR = clamp(spread * 0.34, 0.09, 0.36);
    const moundH = clamp(height * 0.08, 0.025, 0.075);
    K.lathe(
      g,
      soilMat,
      [
        [0, 0],
        [moundR, 0],
        [moundR * 0.92, moundH * 0.42],
        [moundR * 0.52, moundH * 0.85],
        [0, moundH],
      ],
      0,
      0,
      0,
      18,
    ).name = `${name}.rootMound`;
    baseY = moundH * 0.65;
  }

  const shrubH = Math.max(0.18, height - baseY);
  const halfSpread = spread * 0.5;
  const pivots = [];

  if (variant === 'lavender') {
    // Mounded basal foliage cushions + slender radiating flower spikes with tiered floret whorls
    const cushionCount = 6;
    const basalCenterY = baseY + shrubH * 0.24;
    const basalRy = shrubH * 0.19;
    for (let i = 0; i < cushionCount; i++) {
      const az = (i * tau) / cushionCount + hash01(seed, 5 + i) * 0.4;
      const dist = halfSpread * 0.34;
      const lobe = K.dynamic(g, `${name}.basal.${i}`, cos(az) * dist, basalCenterY, sin(az) * dist);
      markAnimatedMesh(
        K.egg(lobe, i % 2 === 0 ? mats.folDeep : mats.folMid, 0, 0, 0, halfSpread * 0.40, basalRy, halfSpread * 0.36, 10),
      ).name = `${name}.basalMesh.${i}`;
      pivots.push({
        node: lobe,
        home: [cos(az) * dist, basalCenterY, sin(az) * dist],
        localPos: [cos(az) * dist, basalCenterY + basalRy * 0.5, sin(az) * dist],
        baseRx: 0, baseRy: 0, baseRz: 0,
        trunkAmp: 0.012, branchAmp: 0.014, leafAmp: 0.008,
        rotGain: 1.5, crossGain: 1.1, translate: 0,
        seed: seed * 11 + i * 2.3,
      });
    }

    const spikes = 13;
    for (let i = 0; i < spikes; i++) {
      const ring = i < 5 ? 0.35 : 0.78;
      const az = i * 2.399963 + hash01(seed, 21 + i) * 0.25;
      const sx = cos(az) * halfSpread * 0.22 * ring;
      const sz = sin(az) * halfSpread * 0.22 * ring;
      const sLen = shrubH * lerp(0.98, 0.76, ring) * (0.9 + 0.18 * hash01(seed, 37 + i));
      const tilt = lerp(0.14, 0.46, ring);

      const pivot = K.dynamic(g, `${name}.spike.${i}`, sx, baseY + shrubH * 0.12, sz);
      pivot.rotation.order = 'YXZ';
      const stemGeo = createTaperedTubeGeo(
        K,
        [
          [0, 0, 0],
          [0, sLen * 0.55, sLen * 0.08],
          [0, sLen, sLen * 0.14],
        ],
        [0.0038, 0.0018],
        5,
        6,
      );
      markAnimatedMesh(K.mesh(pivot, stemGeo, mats.folLit)).name = `${name}.spikeStem.${i}`;

      // Tiered lavender floret whorls along upper 32% of spike
      for (let w = 0; w < 4; w++) {
        const uw = lerp(0.70, 0.99, w / 3);
        const rFloret = lerp(0.014, 0.007, w / 3) * clamp(height / 0.78, 0.6, 1.5);
        markAnimatedMesh(
          K.egg(
            pivot,
            w >= 2 ? mats.bloomLit : mats.bloom,
            0,
            sLen * uw,
            sLen * 0.14 * uw,
            rFloret,
            rFloret * 1.45,
            rFloret,
            8,
          ),
        ).name = `${name}.floret.${i}.${w}`;
      }

      pivots.push({
        node: pivot,
        home: [sx, baseY + shrubH * 0.12, sz],
        localPos: [sx, baseY + sLen, sz],
        baseRx: tilt,
        baseRy: az,
        baseRz: 0,
        trunkAmp: 0.032,
        branchAmp: 0.038,
        leafAmp: 0.022,
        rotGain: 3.4,
        crossGain: 2.6,
        translate: 0,
        seed: seed * 17 + i * 3.1,
      });
    }
  } else {
    // Hydrangea, Rose, Camellia: branching woody shrub canopy + variant-sculpted blooms
    const leafGeo = createSculptedBladeGeo(K, {
      length: (variant === 'hydrangea' ? 0.085 : variant === 'camellia' ? 0.068 : 0.056) * clamp(spread / 0.58, 0.65, 1.4),
      width: (variant === 'hydrangea' ? 0.062 : variant === 'camellia' ? 0.038 : 0.034) * clamp(spread / 0.58, 0.65, 1.4),
      thickness: 0.0028,
      arch: 0.010,
      cup: 0.0024,
      segsL: 5,
    });

    const branchCount = variant === 'hydrangea' ? 7 : variant === 'rose' ? 6 : 8;
    // Inner foliage core cushion
    K.egg(g, mats.folDeep, 0, baseY + shrubH * 0.36, 0, halfSpread * 0.55, shrubH * 0.32, halfSpread * 0.55, 12).name = `${name}.coreCanopy`;

    for (let i = 0; i < branchCount; i++) {
      const inner = i < 2;
      const az = i * 2.399963 + hash01(seed, 19 + i) * 0.3;
      const reach = halfSpread * (inner ? 0.32 : 0.72) * (0.88 + 0.2 * hash01(seed, 29 + i));
      const topY = shrubH * (inner ? 0.92 : 0.68 + 0.18 * hash01(seed, 41 + i));

      const pivot = K.dynamic(g, `${name}.branch.${i}`, 0, baseY + 0.02, 0);
      pivot.rotation.order = 'YXZ';

      const bGeo = createTaperedTubeGeo(
        K,
        [
          [0, 0, 0],
          [0, topY * 0.48, reach * 0.46],
          [0, topY, reach],
        ],
        [0.0085, 0.0036],
        6,
        7,
      );
      markAnimatedMesh(K.mesh(pivot, bGeo, mats.stem)).name = `${name}.cane.${i}`;

      // Foliage cluster along upper branch
      for (let l = 0; l < 4; l++) {
        const ul = lerp(0.42, 0.88, l / 3);
        const side = l % 2 === 0 ? 1 : -1;
        const lf = markAnimatedMesh(
          K.mesh(pivot, leafGeo, l > 1 ? mats.folLit : mats.folMid, side * 0.012, topY * ul, reach * ul),
        );
        lf.rotation.set(-0.2 + ul * 0.3, side * 0.9 + (l % 2 ? 0.2 : -0.2), side * 0.15);
        lf.name = `${name}.leaf.${i}.${l}`;
      }

      // Variant-specific watertight bloom head at branch tip
      const bloomScale = clamp(spread / 0.58, 0.65, 1.45);
      if (variant === 'hydrangea') {
        // Lush globular corymb head of clustered florets
        const headR = 0.056 * bloomScale;
        markAnimatedMesh(K.egg(pivot, mats.bloom, 0, topY + headR * 0.45, reach, headR, headR * 0.86, headR, 12)).name = `${name}.corymb.${i}`;
        for (let f = 0; f < 5; f++) {
          const fa = (f * tau) / 5 + i;
          markAnimatedMesh(
            K.egg(
              pivot,
              f % 2 === 0 ? mats.bloomLit : mats.bloom,
              cos(fa) * headR * 0.56,
              topY + headR * (0.62 + 0.25 * (f % 2)),
              reach + sin(fa) * headR * 0.56,
              headR * 0.48,
              headR * 0.44,
              headR * 0.48,
              8,
            ),
          ).name = `${name}.floret.${i}.${f}`;
        }
      } else if (variant === 'rose') {
        // Sculpted spiral-cupped rosette (inner bud + 5 cupped outer petals)
        const rR = 0.026 * bloomScale;
        markAnimatedMesh(K.egg(pivot, mats.bloom, 0, topY + rR * 0.8, reach, rR * 0.72, rR * 0.95, rR * 0.72, 10)).name = `${name}.roseBud.${i}`;
        for (let p = 0; p < 5; p++) {
          const pa = (p * tau) / 5 + i * 0.6;
          const pet = markAnimatedMesh(
            K.egg(
              pivot,
              p % 2 === 0 ? mats.bloomLit : mats.bloom,
              cos(pa) * rR * 0.68,
              topY + rR * 0.88,
              reach + sin(pa) * rR * 0.68,
              rR * 0.58,
              rR * 0.72,
              rR * 0.34,
              8,
            ),
          );
          pet.rotation.set(0.32 * sin(pa), pa, -0.32 * cos(pa));
          pet.name = `${name}.rosePetal.${i}.${p}`;
        }
      } else {
        // Camellia: formal symmetrical double rosette with golden stamen center
        const cR = 0.032 * bloomScale;
        for (let p = 0; p < 6; p++) {
          const pa = (p * tau) / 6 + i * 0.4;
          const pet = markAnimatedMesh(
            K.egg(
              pivot,
              p % 2 === 0 ? mats.bloomLit : mats.bloom,
              cos(pa) * cR * 0.62,
              topY + cR * 0.42,
              reach + sin(pa) * cR * 0.62,
              cR * 0.58,
              cR * 0.30,
              cR * 0.42,
              8,
            ),
          );
          pet.rotation.y = pa;
          pet.name = `${name}.camelliaPetal.${i}.${p}`;
        }
        markAnimatedMesh(K.egg(pivot, K.m.gold, 0, topY + cR * 0.52, reach, cR * 0.22, cR * 0.18, cR * 0.22, 8)).name = `${name}.stamen.${i}`;
      }

      pivots.push({
        node: pivot,
        home: [0, baseY + 0.02, 0],
        localPos: [cos(az) * reach, baseY + topY, sin(az) * reach],
        baseRx: 0,
        baseRy: az,
        baseRz: 0,
        trunkAmp: 0.022,
        branchAmp: 0.028,
        leafAmp: 0.016,
        rotGain: 2.5,
        crossGain: 2.0,
        translate: 0,
        seed: seed * 23 + i * 3.7,
      });
    }
  }

  const setWind = makeWindDriver(g, pivots, height, 0.9);
  setWind(0, 1);

  const info = {
    variant,
    potted,
    vessel: potted ? vessel : null,
    height,
    spread,
    hueLevel: currentPalette.hueLevel,
    palette: currentPalette,
  };

  function setHueLevel(hueOpts = {}) {
    const next = resolvePlantPalette(K, {
      hueLevel: currentPalette.hueLevel,
      bloomBaseHex: hueOpts.bloomHueLevel ? undefined : vSpec.bloomBaseHex,
      bloomLitBaseHex: hueOpts.bloomHueLevel ? undefined : vSpec.bloomLitBaseHex,
      ...hueOpts,
    });
    currentPalette = next;
    applyPalette(next);
    info.hueLevel = next.hueLevel;
    info.palette = next;
    return next;
  }

  tagProp(g, { id: name, key: Boolean(opts.key) });
  const crown = K.anchor(g, `${name}.crown`, 0, height * 0.82, 0);
  return expose(g, { setWind, setTime: setWind, setHueLevel }, { crown }, info);
}

// ── 5. Monstera Planter ──────────────────────────────────────────────────────

const PLANTER_VESSELS = Object.freeze(['ceramic', 'brass', 'stone']);

/**
 * Architectural Monstera deliciosa with watertight fenestrated-silhouette broad
 * leaves in a ceramic, brass, or stone vessel (`y = 0`, `tagProp`).
 */
export function createMonsteraPlanter(K, parent, opts = {}) {
  const fnName = 'createMonsteraPlanter';
  assertPlacementOpts(opts, fnName);
  const vessel = assertEnum(opts.vessel ?? 'ceramic', PLANTER_VESSELS, 'vessel', fnName);
  const height = opts.height === undefined ? 1.05 : assertFiniteRange(opts.height, 0.45, 2.2, 'height', fnName);
  const leafCount = opts.leafCount === undefined ? 7 : assertIntegerRange(opts.leafCount, 3, 14, 'leafCount', fnName);
  const scale = opts.scale === undefined ? 1.0 : assertFiniteRange(opts.scale, 0.5, 2.0, 'scale', fnName);
  const seed = opts.seed ?? 1;
  let currentPalette = resolvePlantPalette(K, { hueLevel: opts.hueLevel ?? (opts.season ? undefined : 'tropical_emerald'), ...opts });

  const name = uid('MonsteraPlanter', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const { mats, applyPalette } = createBotanicalMaterials(K, currentPalette, name);
  const vesselMat = createVesselMaterial(K, vessel, name);
  const soilMat = createSoilMaterial(K, name);

  const potH = clamp(height * 0.34, 0.18, 0.52) * scale;
  const rRim = clamp(height * 0.16, 0.095, 0.28) * scale;
  const rBase = rRim * 0.80;
  const { soilY } = buildTurnedVessel(K, g, vesselMat, soilMat, {
    rBase,
    rRim,
    potH,
    wallT: clamp(rRim * 0.11, 0.012, 0.024),
    name,
  });

  // Short central coir/bark support cane seated in soil
  const caneH = (height - potH) * 0.42 * scale;
  K.cylOn(g, mats.stem, 0, soilY - 0.01, 0, 0.018 * scale, caneH, 10).name = `${name}.mossCane`;

  const leafBaseGeo = createFenestratedLeafGeo(K, {
    length: 0.32 * scale * clamp(height / 1.05, 0.65, 1.5),
    width: 0.27 * scale * clamp(height / 1.05, 0.65, 1.5),
    thickness: 0.0052 * scale,
    arch: 0.044 * scale,
  });

  const pivots = [];
  const plantSpan = Math.max(0.28, (height - potH) * scale);

  for (let i = 0; i < leafCount; i++) {
    const u = i / Math.max(1, leafCount - 1);
    const az = i * 2.399963 + hash01(seed, 11 + i) * 0.28;
    const petioleH = plantSpan * lerp(0.46, 0.94, u) * (0.9 + 0.16 * hash01(seed, 23 + i));
    const petioleReach = rRim * lerp(1.55, 0.82, u) * (0.92 + 0.18 * hash01(seed, 31 + i));

    const pivot = K.dynamic(g, `${name}.petiolePivot.${i}`, 0, soilY + caneH * u * 0.32, 0);
    pivot.rotation.order = 'YXZ';

    const petioleGeo = createTaperedTubeGeo(
      K,
      [
        [0, 0, 0],
        [0, petioleH * 0.56, petioleReach * 0.36],
        [0, petioleH, petioleReach],
      ],
      [0.0095 * scale, 0.0046 * scale],
      7,
      9,
    );
    markAnimatedMesh(K.mesh(pivot, petioleGeo, mats.folDeep)).name = `${name}.petiole.${i}`;

    const leafMat = i < 2 ? mats.folDeep : i < leafCount - 2 ? mats.folMid : mats.folLit;
    const leafMesh = markAnimatedMesh(K.mesh(pivot, leafBaseGeo, leafMat, 0, petioleH, petioleReach));
    const lfScale = lerp(0.76, 1.08, 1 - Math.abs(u - 0.55));
    leafMesh.scale.setScalar(lfScale);
    leafMesh.rotation.set(lerp(0.42, 0.16, u), 0, (hash01(seed, 47 + i) - 0.5) * 0.18);
    leafMesh.name = `${name}.leaf.${i}`;

    pivots.push({
      node: pivot,
      home: [0, soilY + caneH * u * 0.32, 0],
      localPos: [cos(az) * petioleReach, soilY + petioleH, sin(az) * petioleReach],
      baseRx: 0,
      baseRy: az,
      baseRz: 0,
      trunkAmp: 0.024,
      branchAmp: 0.026,
      leafAmp: 0.014,
      rotGain: 2.0,
      crossGain: 1.5,
      translate: 0,
      seed: seed * 19 + i * 3.3,
    });
  }

  const setWind = makeWindDriver(g, pivots, height * scale, 0.8);
  setWind(0, 1);

  const info = {
    vessel,
    height: height * scale,
    leafCount,
    scale,
    potHeight: potH,
    hueLevel: currentPalette.hueLevel,
    palette: currentPalette,
  };

  function setHueLevel(hueOpts = {}) {
    const next = resolvePlantPalette(K, { hueLevel: currentPalette.hueLevel, ...hueOpts });
    currentPalette = next;
    applyPalette(next);
    info.hueLevel = next.hueLevel;
    info.palette = next;
    return next;
  }

  tagProp(g, { id: name, key: Boolean(opts.key) });
  const crown = K.anchor(g, `${name}.crown`, 0, potH + plantSpan * 0.85, 0);
  return expose(g, { setWind, setTime: setWind, setHueLevel }, { crown }, info);
}

// ── 6. Indoor Palm (Parlor / Fan Fronds) ─────────────────────────────────────

const PALM_VARIANTS = Object.freeze(['parlor', 'fan']);

/**
 * Architectural indoor palm (`variant: 'parlor' | 'fan'`) with arching
 * watertight fronds in a ceramic, brass, or stone vessel (`y = 0`, `tagProp`).
 */
export function createIndoorPalm(K, parent, opts = {}) {
  const fnName = 'createIndoorPalm';
  assertPlacementOpts(opts, fnName);
  const vessel = assertEnum(opts.vessel ?? 'stone', PLANTER_VESSELS, 'vessel', fnName);
  const variant = assertEnum(opts.variant ?? 'parlor', PALM_VARIANTS, 'variant', fnName);
  const height = opts.height === undefined ? 1.35 : assertFiniteRange(opts.height, 0.55, 2.8, 'height', fnName);
  const frondCount = opts.frondCount === undefined ? 9 : assertIntegerRange(opts.frondCount, 4, 16, 'frondCount', fnName);
  const scale = opts.scale === undefined ? 1.0 : assertFiniteRange(opts.scale, 0.5, 2.0, 'scale', fnName);
  const seed = opts.seed ?? 1;
  let currentPalette = resolvePlantPalette(K, { hueLevel: opts.hueLevel ?? (opts.season ? undefined : 'tropical_emerald'), ...opts });

  const name = uid('IndoorPalm', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const { mats, applyPalette } = createBotanicalMaterials(K, currentPalette, name);
  const vesselMat = createVesselMaterial(K, vessel, name);
  const soilMat = createSoilMaterial(K, name);

  const potH = clamp(height * 0.28, 0.20, 0.54) * scale;
  const rRim = clamp(height * 0.14, 0.11, 0.29) * scale;
  const rBase = rRim * 0.78;
  const { soilY } = buildTurnedVessel(K, g, vesselMat, soilMat, {
    rBase,
    rRim,
    potH,
    wallT: clamp(rRim * 0.11, 0.012, 0.024),
    name,
  });

  // Ringed palm cluster canes rising from the soil collar
  const caneCount = 3;
  const caneTopY = soilY + clamp((height - potH) * 0.18, 0.08, 0.26) * scale;
  for (let c = 0; c < caneCount; c++) {
    const ca = (c * tau) / caneCount + 0.5;
    const cx = cos(ca) * rRim * 0.22;
    const cz = sin(ca) * rRim * 0.22;
    const cGeo = createTaperedTubeGeo(
      K,
      [
        [cx * 0.6, soilY - 0.01, cz * 0.6],
        [cx, lerp(soilY, caneTopY, 0.55), cz],
        [cx * 1.15, caneTopY + (c - 1) * 0.03 * scale, cz * 1.15],
      ],
      [0.018 * scale, 0.012 * scale],
      7,
      6,
    );
    K.solid(K.mesh(g, cGeo, mats.stem)).name = `${name}.cane.${c}`;
  }

  const frondLen = Math.max(0.35, (height - potH) * 0.92 * scale);
  const leafletGeo = createSculptedBladeGeo(K, {
    length: (variant === 'parlor' ? 0.18 : 0.24) * scale * clamp(height / 1.35, 0.65, 1.5),
    width: (variant === 'parlor' ? 0.022 : 0.030) * scale * clamp(height / 1.35, 0.65, 1.5),
    thickness: 0.0022 * scale,
    arch: 0.028 * scale,
    cup: 0.0018 * scale,
    segsL: 5,
  });

  const pivots = [];
  for (let i = 0; i < frondCount; i++) {
    const u = i / Math.max(1, frondCount - 1);
    const inner = i < Math.ceil(frondCount * 0.35);
    const az = i * 2.399963 + hash01(seed, 17 + i) * 0.22;
    const fLen = frondLen * (inner ? 0.86 : 1.0) * (0.88 + 0.22 * hash01(seed, 29 + i));
    const archReach = fLen * (inner ? 0.42 : 0.68);
    const archPeak = fLen * (inner ? 0.92 : 0.78);
    const tipY = fLen * (inner ? 0.88 : 0.56);

    const pivot = K.dynamic(
      g,
      `${name}.frondPivot.${i}`,
      cos(az) * rRim * 0.14,
      lerp(soilY + 0.04 * scale, caneTopY, u),
      sin(az) * rRim * 0.14,
    );
    pivot.rotation.order = 'YXZ';

    const rachisPts = [
      [0, 0, 0],
      [0, archPeak * 0.66, archReach * 0.34],
      [0, archPeak, archReach * 0.72],
      [0, tipY, archReach],
    ];
    const rachisGeo = createTaperedTubeGeo(K, rachisPts, [0.0068 * scale, 0.0020 * scale], 6, 10);
    markAnimatedMesh(K.mesh(pivot, rachisGeo, mats.folDeep)).name = `${name}.rachis.${i}`;

    const frondMat = inner ? mats.folLit : i % 2 === 0 ? mats.folMid : mats.folDeep;

    if (variant === 'parlor') {
      // Paired opposite drooping lanceolate leaflets along the arching rachis
      const curve = new T.CatmullRomCurve3(rachisPts.map((p) => new T.Vector3(p[0], p[1], p[2])));
      const pairs = 7;
      const pt = new T.Vector3();
      const tan = new T.Vector3();
      for (let p = 0; p < pairs; p++) {
        const up = lerp(0.28, 0.94, p / (pairs - 1));
        curve.getPointAt(up, pt);
        curve.getTangentAt(up, tan).normalize();
        const pitch = Math.atan2(-tan.y, Math.max(0.05, tan.z));
        const pScale = lerp(0.75, 1.05, Math.sin(pi * up)) * lerp(1.0, 0.52, up);
        for (const side of [-1, 1]) {
          const lf = markAnimatedMesh(K.mesh(pivot, leafletGeo, p >= pairs - 2 ? mats.folLit : frondMat, pt.x, pt.y, pt.z));
          lf.scale.setScalar(pScale);
          lf.rotation.set(pitch + 0.18, side * (pi * 0.36 + up * 0.14), side * -0.18);
          lf.name = `${name}.leaflet.${i}.${p}.${side > 0 ? 'R' : 'L'}`;
        }
      }
      // Terminal leaflet
      curve.getPointAt(1, pt);
      const term = markAnimatedMesh(K.mesh(pivot, leafletGeo, mats.folLit, pt.x, pt.y, pt.z));
      term.scale.setScalar(0.55);
      term.rotation.set(0.45, 0, 0);
      term.name = `${name}.terminal.${i}`;
    } else {
      // Fan palm: radiating pleated palmate blade array at the petiole apex
      const endPt = rachisPts[3];
      const rays = 9;
      for (let r = 0; r < rays; r++) {
        const ur = r / (rays - 1) - 0.5;
        const spreadAngle = ur * 1.95;
        const rScale = 1.0 - 0.32 * Math.abs(ur * 2);
        const blade = markAnimatedMesh(
          K.mesh(pivot, leafletGeo, Math.abs(ur) < 0.25 ? mats.folLit : frondMat, endPt[0], endPt[1], endPt[2]),
        );
        blade.scale.set(rScale * 1.15, rScale, rScale * 1.12);
        blade.rotation.set(0.32 + Math.abs(ur) * 0.25, spreadAngle, -ur * 0.22);
        blade.name = `${name}.fanRay.${i}.${r}`;
      }
    }

    pivots.push({
      node: pivot,
      home: [pivot.position.x, pivot.position.y, pivot.position.z],
      localPos: [cos(az) * archReach, soilY + archPeak, sin(az) * archReach],
      baseRx: 0,
      baseRy: az,
      baseRz: 0,
      trunkAmp: 0.028,
      branchAmp: 0.036,
      leafAmp: 0.020,
      rotGain: 2.3,
      crossGain: 1.8,
      translate: 0,
      seed: seed * 29 + i * 4.1,
    });
  }

  const setWind = makeWindDriver(g, pivots, height * scale, 1.0);
  setWind(0, 1);

  const info = {
    vessel,
    variant,
    height: height * scale,
    frondCount,
    scale,
    potHeight: potH,
    hueLevel: currentPalette.hueLevel,
    palette: currentPalette,
  };

  function setHueLevel(hueOpts = {}) {
    const next = resolvePlantPalette(K, { hueLevel: currentPalette.hueLevel, ...hueOpts });
    currentPalette = next;
    applyPalette(next);
    info.hueLevel = next.hueLevel;
    info.palette = next;
    return next;
  }

  tagProp(g, { id: name, key: Boolean(opts.key) });
  const crown = K.anchor(g, `${name}.crown`, 0, potH + frondLen * 0.82, 0);
  return expose(g, { setWind, setTime: setWind, setHueLevel }, { crown }, info);
}

// ── Frozen Extended Botanical Catalog Manifest ───────────────────────────────

export const BOTANICAL_EXTENDED_CATALOG = Object.freeze({
  createClimbingVine,
  createWindowPlanterBox,
  createHedgeRow,
  createFloweringShrub,
  createMonsteraPlanter,
  createIndoorPalm,
});
