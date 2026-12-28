/**
 * NEngine Procedural Surface Craft Library
 *
 * Pure-JS, zero-external-asset, seeded deterministic `THREE.DataTexture` and PBR
 * material builders tailored to NEngine's Night Study editorial aesthetic
 * (`maxSrgbChannel <= 243`, restrained tactile relief, signature-keyed caching).
 *
 * Historical bookbinding surfaces follow Ligatus Language of Bindings terminology:
 *   - Crushed morocco, sprinkled calf (veau moucheté), blind-tooled calf, alum-tawed pigskin
 *   - Turkish stone (caillouté, 1600+), French shell (1650+), Dutch comb (Nonpareil, 1670+)
 *   - 13 era-dated historical spine decoration grammars (1400 medieval blind to 2025 graphic)
 *   - Woven two-tone endbands and natural/gilt/sprinkled/marbled textblock page edges
 */

import * as T from '../core/three.js';
import { clamp, lerp, ease, hash2, smoothNoise2, hashSeed, hash01, sin, cos, tau, pi } from '../core/math.js';

const MAX_SRGB = 243;

const TEXTURE_CACHE = new Map();

export function clearSurfaceCraftCache() {
  for (const entry of TEXTURE_CACHE.values()) {
    if (entry?.isTexture) entry.dispose?.();
    else if (entry && typeof entry === 'object') {
      entry.map?.dispose?.();
      entry.roughnessMap?.dispose?.();
      entry.bumpMap?.dispose?.();
    }
  }
  TEXTURE_CACHE.clear();
}

export function getSurfaceCraftCacheSize() {
  return TEXTURE_CACHE.size;
}

function cached(key, build) {
  let hit = TEXTURE_CACHE.get(key);
  if (!hit) {
    hit = build();
    TEXTURE_CACHE.set(key, hit);
  }
  return hit;
}

function hexRGB(hex) {
  const clean = String(hex || '#4A3628').replace('#', '');
  const full = clean.length === 3
    ? clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2]
    : clean;
  const n = parseInt(full, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function clampSrgb(v) {
  const r = Math.round(v);
  return r < 0 ? 0 : r > MAX_SRGB ? MAX_SRGB : r;
}

function clampByte(v) {
  const r = Math.round(v);
  return r < 0 ? 0 : r > 255 ? 255 : r;
}

function mixRGB(a, b, t) {
  const u = clamp(t, 0, 1);
  return [lerp(a[0], b[0], u), lerp(a[1], b[1], u), lerp(a[2], b[2], u)];
}

function fbm2(u, v, fx, fy, octaves, seed) {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let mx = fx;
  let my = fy;
  for (let o = 0; o < octaves; o++) {
    sum += smoothNoise2(u, v, mx, my, seed + o * 37) * amp;
    norm += amp;
    mx *= 2;
    my *= 2;
    amp *= 0.5;
  }
  return norm > 0 ? sum / norm : 0.5;
}

function makeDataTex(data, w, h, { tile = [1, 1], srgb = true, clampEdge = false } = {}) {
  const tex = new T.DataTexture(data, w, h, T.RGBAFormat);
  tex.wrapS = tex.wrapT = clampEdge ? T.ClampToEdgeWrapping : T.RepeatWrapping;
  tex.repeat.set(1 / tile[0], 1 / tile[1]);
  tex.magFilter = T.LinearFilter;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = 8;
  if (srgb) tex.colorSpace = T.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function createPbrBuffers(w, h) {
  const n = w * h * 4;
  return {
    albedo: new Uint8Array(n),
    rough: new Uint8Array(n),
    bump: new Uint8Array(n),
  };
}

function writePbrTexel(bufs, idx, r, g, b, rough01, bump01) {
  bufs.albedo[idx] = clampSrgb(r);
  bufs.albedo[idx + 1] = clampSrgb(g);
  bufs.albedo[idx + 2] = clampSrgb(b);
  bufs.albedo[idx + 3] = 255;

  const rv = clampByte(rough01 * 255);
  bufs.rough[idx] = rv;
  bufs.rough[idx + 1] = rv;
  bufs.rough[idx + 2] = rv;
  bufs.rough[idx + 3] = 255;

  const bv = clampByte(bump01 * 255);
  bufs.bump[idx] = bv;
  bufs.bump[idx + 1] = bv;
  bufs.bump[idx + 2] = bv;
  bufs.bump[idx + 3] = 255;
}

// ── 1. Wood Craft ────────────────────────────────────────────────────────────

export const WOOD_SPECIES = Object.freeze({
  mahogany: Object.freeze({
    registry: 'mahogany',
    early: [88, 43, 29],
    late: [72, 34, 22],
    pore: [38, 17, 12],
    chatoyance: [108, 56, 36],
    ringFreq: 8,
    ringWeight: 0.24,
    ribbonFreq: 5,
    fiberContrast: 0.42,
    poreDensity: 0.58,
    knotCount: 0,
    roughBase: 0.37,
    roughSpread: 0.11,
    bumpScale: 0.0014,
    tile: [0.65, 1.35],
  }),
  walnut: Object.freeze({
    registry: 'walnut',
    early: [82, 61, 45],
    late: [60, 43, 31],
    pore: [31, 22, 16],
    chatoyance: [100, 76, 56],
    ringFreq: 7,
    ringWeight: 0.34,
    ribbonFreq: 4,
    fiberContrast: 0.54,
    poreDensity: 0.72,
    knotCount: 1,
    roughBase: 0.40,
    roughSpread: 0.13,
    bumpScale: 0.0018,
    tile: [0.65, 1.35],
  }),
  dark_oak: Object.freeze({
    registry: 'oak',
    early: [76, 60, 45],
    late: [54, 42, 31],
    pore: [28, 21, 15],
    chatoyance: [94, 75, 56],
    ringFreq: 9,
    ringWeight: 0.35,
    ribbonFreq: 6,
    fiberContrast: 0.58,
    poreDensity: 0.80,
    knotCount: 1,
    roughBase: 0.46,
    roughSpread: 0.14,
    bumpScale: 0.0022,
    tile: [0.65, 1.35],
  }),
  ebony: Object.freeze({
    registry: 'ebony',
    early: [40, 34, 30],
    late: [27, 23, 21],
    pore: [16, 14, 13],
    chatoyance: [54, 43, 35],
    ringFreq: 10,
    ringWeight: 0.20,
    ribbonFreq: 7,
    fiberContrast: 0.35,
    poreDensity: 0.36,
    knotCount: 0,
    roughBase: 0.29,
    roughSpread: 0.08,
    bumpScale: 0.0010,
    tile: [0.60, 1.25],
  }),
  aged_cherry: Object.freeze({
    registry: 'cherry',
    early: [114, 65, 41],
    late: [96, 53, 33],
    pore: [58, 31, 19],
    chatoyance: [132, 78, 49],
    ringFreq: 7,
    ringWeight: 0.22,
    ribbonFreq: 5,
    fiberContrast: 0.36,
    poreDensity: 0.42,
    knotCount: 0,
    roughBase: 0.39,
    roughSpread: 0.10,
    bumpScale: 0.0013,
    tile: [0.65, 1.30],
  }),
  pine: Object.freeze({
    registry: 'pine',
    early: [148, 119, 84],
    late: [128, 98, 66],
    pore: [90, 67, 44],
    chatoyance: [162, 133, 96],
    ringFreq: 9,
    ringWeight: 0.32,
    ribbonFreq: 4,
    fiberContrast: 0.44,
    poreDensity: 0.30,
    knotCount: 2,
    roughBase: 0.54,
    roughSpread: 0.11,
    bumpScale: 0.0018,
    tile: [0.70, 1.40],
  }),
});

export function createWoodCraftTexture(species = 'walnut', opts = {}) {
  const spec = WOOD_SPECIES[species] || WOOD_SPECIES.walnut;
  const seed = hashSeed(opts.seed ?? 101, 17) & 0x7fff;
  const width = opts.width ?? 256;
  const height = opts.height ?? 256;
  const grainAxis = opts.grainAxis === 'v' ? 'v' : 'u';
  const patina = clamp(opts.patina ?? 0.25, 0, 1);
  const plankCount = opts.planks ?? 0;
  const toneShift = clamp(opts.toneShift ?? 0, -0.35, 0.35);
  const edgeDarken = clamp(opts.edgeDarken ?? 0, 0, 1);
  const clampEdge = Boolean(opts.clampEdge);
  const tile = opts.tile || (grainAxis === 'v' ? [spec.tile[1], spec.tile[0]] : spec.tile);

  const key = `wood2:${species}:${seed}:${width}x${height}:${grainAxis}:${patina.toFixed(2)}:${plankCount}:${toneShift.toFixed(2)}:${edgeDarken.toFixed(2)}:${clampEdge}:${tile[0]},${tile[1]}`;
  return cached(key, () => {
    const bufs = createPbrBuffers(width, height);
    const knots = [];
    for (let k = 0; k < spec.knotCount; k++) {
      knots.push({
        u: 0.20 + 0.60 * hash01(seed, 51 + k * 7),
        v: 0.20 + 0.60 * hash01(seed, 53 + k * 7),
        ru: 0.055 + 0.035 * hash01(seed, 55 + k * 7),
        rv: 0.022 + 0.014 * hash01(seed, 57 + k * 7),
      });
    }

    const catCenterU = 0.25 + 0.5 * hash01(seed, 19);
    const catCenterV = 0.2 + 0.6 * hash01(seed, 23);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const rawU = x / width;
        const rawV = y / height;
        const u = grainAxis === 'u' ? rawU : rawV;
        const v = grainAxis === 'u' ? rawV : rawU;

        let knotDeflect = 0;
        let knotDark = 0;
        for (let k = 0; k < knots.length; k++) {
          const kn = knots[k];
          let du = u - kn.u;
          let dv = v - kn.v;
          if (du > 0.5) du -= 1;
          if (du < -0.5) du += 1;
          if (dv > 0.5) dv -= 1;
          if (dv < -0.5) dv += 1;
          const dist = Math.hypot(du / kn.ru, dv / kn.rv);
          if (dist < 2.0) {
            const influence = Math.exp(-dist * dist * 1.6);
            knotDeflect += influence * 0.11 * (dv >= 0 ? 1 : -1);
            knotDark = Math.max(knotDark, Math.exp(-dist * dist * 4.5) * 0.34);
          }
        }

        // Scale 1: Broad heartwood tonal warmth & gentle organic plank depth (non-periodic feel).
        const macroTone = (fbm2(u, v, 2, 3, 3, seed + 5) - 0.5) * 0.16;

        // Scale 2: Restrained quarter-sawn cathedral figure + mahogany ribbon chatoyance (NO bold zebra stripes!).
        const wander = (fbm2(u, v, 2, 4, 3, seed + 11) - 0.5) * 0.14;
        const archPhase = sin(tau * (u - catCenterU)) * 0.032 + (fbm2(u, v, 1, 2, 2, seed + 17) - 0.5) * 0.08;
        const ringCoord = (v - catCenterV + archPhase + wander + knotDeflect) * spec.ringFreq;
        // Modulate ring visibility organically across the board so stripes fade in & out like real timber.
        const ringMask = 0.35 + 0.65 * fbm2(u, v, 2, 5, 2, seed + 23);
        const ringWave = 0.5 + 0.5 * sin(tau * ringCoord);
        const lateBand = (ease(0.38, 0.90, ringWave) * 0.65 + ringWave * 0.35) * spec.ringWeight * ringMask;
        // Subtle quarter-sawn ribbon shimmer along the board length (classic hand-rubbed mahogany/walnut).
        const ribbon = (0.5 + 0.5 * sin(tau * (v * spec.ribbonFreq + wander * 1.2))) * 0.14;

        // Scale 3: Fine silky longitudinal fiber bundles at 2 stacked high-aspect scales.
        const fiberMed = (fbm2(u, v, 3, 44, 3, seed + 29) - 0.5) * 0.24 * spec.fiberContrast;
        const fiberFine = (smoothNoise2(u, v, 4, 118, seed + 37) - 0.5) * 0.20 * spec.fiberContrast;
        const fiberMicro = (smoothNoise2(u, v, 8, 196, seed + 41) - 0.5) * 0.12 * spec.fiberContrast;
        const fiber = fiberMed + fiberFine + fiberMicro;

        const ray = species === 'dark_oak'
          ? ease(0.76, 0.96, smoothNoise2(u, v, 20, 6, seed + 43)) * 0.11
          : 0;
        const sheen = smoothNoise2(u, v, 2, 10, seed + 61);

        // Scale 4: Crisp fine open vessel pore dashes strictly aligned along the grain.
        const poreA = smoothNoise2(u, v, 12, 124, seed + 79);
        const poreB = smoothNoise2(u, v, 24, 172, seed + 83);
        const poreMask = (
          ease(0.84 - spec.poreDensity * 0.08, 0.96, poreA) * 0.65
          + ease(0.86 - spec.poreDensity * 0.06, 0.97, poreB) * 0.35
        ) * spec.poreDensity;

        // Board-to-board plank variation & tight joinery seam (for multi-plank tables/floors).
        let plankTone = 0;
        let plankSeam = 0;
        if (plankCount > 0) {
          const lane = Math.floor(v * plankCount);
          const lv = (v * plankCount) % 1;
          plankTone = (hash2(lane, 1, seed + 97) - 0.5) * 0.12;
          if (lv < 0.011 || lv > 0.989) {
            plankSeam = 1 - Math.min(lv, 1 - lv) / 0.011;
          }
        }

        // Scale 5: Soft French-polish / hand-rubbed wax patina + optional end-grain edge darkening.
        const patinaField = fbm2(u, v, 3, 3, 2, seed + 113);
        const patinaShade = (patinaField - 0.5) * 0.10 * patina;
        const uEnd = Math.min(u, 1 - u);
        const vSide = Math.min(v, 1 - v);
        const endGrainShade = edgeDarken > 0
          ? (ease(0.11, 0.0, uEnd) * 0.24 + ease(0.06, 0.0, vSide) * 0.11) * edgeDarken
          : 0;

        let rgb = mixRGB(spec.early, spec.late, clamp(0.32 + lateBand + fiber * 0.72, 0, 1));
        rgb = mixRGB(rgb, spec.chatoyance, clamp(sheen * 0.12 + ribbon * 0.65 + ray, 0, 0.34));
        rgb = mixRGB(rgb, spec.pore, clamp(poreMask * 0.44 + knotDark * 0.38 + plankSeam * 0.58, 0, 0.72));

        const mul = 1 + toneShift + macroTone + plankTone + patinaShade - endGrainShade + (hash2(x, y, seed + 131) - 0.5) * 0.018;
        const rough01 = clamp(
          spec.roughBase
            + (0.5 - lateBand) * spec.roughSpread * 0.35
            + poreMask * 0.18
            + plankSeam * 0.22
            + endGrainShade * 0.18
            - patina * 0.06 * patinaField
            - ribbon * 0.04,
          0.20,
          0.84,
        );
        const bump01 = clamp(
          0.52
            + (lateBand - 0.15) * 0.10
            + fiber * 0.22
            - poreMask * 0.28
            - knotDark * 0.06
            - plankSeam * 0.32,
          0.12,
          0.88,
        );

        writePbrTexel(bufs, (y * width + x) * 4, rgb[0] * mul, rgb[1] * mul, rgb[2] * mul, rough01, bump01);
      }
    }

    return {
      map: makeDataTex(bufs.albedo, width, height, { tile, srgb: true, clampEdge }),
      roughnessMap: makeDataTex(bufs.rough, width, height, { tile, srgb: false, clampEdge }),
      bumpMap: makeDataTex(bufs.bump, width, height, { tile, srgb: false, clampEdge }),
      bumpScale: spec.bumpScale,
      species,
      registry: spec.registry,
    };
  });
}

export function makeWoodMaterial(K, species = 'walnut', opts = {}) {
  const craft = createWoodCraftTexture(species, opts);
  const spec = WOOD_SPECIES[species] || WOOD_SPECIES.walnut;
  return new T.MeshStandardMaterial({
    name: opts.name || spec.registry,
    color: opts.tint || '#FFFFFF',
    map: craft.map,
    roughnessMap: craft.roughnessMap,
    bumpMap: craft.bumpMap,
    bumpScale: opts.bumpScale ?? craft.bumpScale,
    roughness: opts.roughness ?? 1.0,
    metalness: opts.metalness ?? 0.02,
  });
}

// ── 2. Stone & Plaster Craft ─────────────────────────────────────────────────

export const STONE_STYLES = Object.freeze({
  gothic_ashlar: Object.freeze({
    registry: 'limestone',
    base: [88, 82, 74],
    mortar: [44, 40, 36],
    mineralA: [98, 90, 78],
    mineralB: [74, 72, 70],
    cols: 3,
    rows: 6,
    jointU: 0.016,
    jointV: 0.028,
    roughBase: 0.78,
    bumpScale: 0.005,
    tile: [1.35, 1.35],
  }),
  weathered_slate: Object.freeze({
    registry: 'slateStone',
    base: [58, 63, 68],
    mortar: [32, 35, 38],
    mineralA: [72, 78, 84],
    mineralB: [46, 48, 52],
    cols: 2,
    rows: 4,
    jointU: 0.01,
    jointV: 0.014,
    roughBase: 0.64,
    bumpScale: 0.0045,
    tile: [1.1, 1.1],
  }),
  aged_plaster: Object.freeze({
    registry: 'plaster',
    base: [122, 114, 102],
    mortar: [98, 90, 80],
    mineralA: [134, 125, 110],
    mineralB: [104, 96, 86],
    cols: 0,
    rows: 0,
    jointU: 0,
    jointV: 0,
    roughBase: 0.88,
    bumpScale: 0.0028,
    tile: [1.6, 1.6],
  }),
  carved_limestone: Object.freeze({
    registry: 'limestone',
    base: [138, 128, 112],
    mortar: [82, 74, 64],
    mineralA: [152, 142, 124],
    mineralB: [118, 108, 94],
    cols: 2,
    rows: 4,
    jointU: 0.011,
    jointV: 0.016,
    roughBase: 0.74,
    bumpScale: 0.0036,
    tile: [1.2, 1.2],
  }),
});

const STONE_STYLE_ALIASES = Object.freeze({
  ashlar: 'gothic_ashlar',
  slate: 'weathered_slate',
  plaster: 'aged_plaster',
  limestone: 'carved_limestone',
});

export function createStoneCraftTexture(style = 'gothic_ashlar', opts = {}) {
  const canonical = STONE_STYLE_ALIASES[style] || style;
  const spec = STONE_STYLES[canonical] || STONE_STYLES.gothic_ashlar;
  const effectiveStyle = STONE_STYLES[canonical] ? canonical : 'gothic_ashlar';
  const seed = hashSeed(opts.seed ?? 211, 29) & 0x7fff;
  const width = opts.width ?? 256;
  const height = opts.height ?? 256;
  const tile = opts.tile || spec.tile;

  const key = `stone:${effectiveStyle}:${seed}:${width}x${height}:${tile[0]},${tile[1]}`;
  return cached(key, () => {
    const bufs = createPbrBuffers(width, height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const u = x / width;
        const v = y / height;
        const fine = (hash2(x, y, seed + 5) - 0.5) * 0.05;
        const mottle = fbm2(u, v, 5, 5, 3, seed + 13);
        const detail = fbm2(u, v, 18, 18, 2, seed + 23);

        let rgb = mixRGB(spec.mineralB, spec.mineralA, mottle);
        let rough01 = spec.roughBase + (detail - 0.5) * 0.14;
        let bump01 = 0.55 + (detail - 0.5) * 0.24;

        if (effectiveStyle === 'aged_plaster') {
          const sweep = smoothNoise2(u + 0.08 * sin(tau * v), v, 4, 8, seed + 37);
          rgb = mixRGB(rgb, spec.base, 0.35);
          const mul = 0.93 + sweep * 0.14 + fine;
          rgb = [rgb[0] * mul, rgb[1] * mul, rgb[2] * mul];
          bump01 = 0.5 + (sweep - 0.5) * 0.28 + (detail - 0.5) * 0.14;
        } else {
          const row = Math.floor(v * spec.rows);
          const lv = (v * spec.rows) % 1;
          const su = (u * spec.cols + (row % 2) * 0.5) % spec.cols;
          const col = Math.floor(su);
          const lu = su % 1;

          const blockHash = hash2(col, row, seed + 41);
          const blockWarm = hash2(col + 7, row + 13, seed + 47);
          rgb = mixRGB(spec.base, blockWarm > 0.5 ? spec.mineralA : spec.mineralB, 0.45);
          const blockShift = 0.88 + blockHash * 0.24;
          rgb = [rgb[0] * blockShift, rgb[1] * blockShift, rgb[2] * blockShift];

          if (effectiveStyle === 'weathered_slate') {
            const strata = smoothNoise2(u, v, 4, 34, seed + 59);
            const vein = ease(0.91, 0.98, smoothNoise2(u + v * 0.4, v, 12, 12, seed + 67));
            rgb = mixRGB(rgb, [118, 122, 126], vein * 0.35);
            bump01 += (strata - 0.5) * 0.28;
          } else if (effectiveStyle === 'carved_limestone') {
            const strata = smoothNoise2(u, v, 3, 24, seed + 71);
            rgb = [rgb[0] * (0.94 + strata * 0.12), rgb[1] * (0.94 + strata * 0.12), rgb[2] * (0.94 + strata * 0.12)];
          }

          const duEdge = Math.min(lu, 1 - lu);
          const dvEdge = Math.min(lv, 1 - lv);
          const inMortar = duEdge < spec.jointU || dvEdge < spec.jointV;
          const nearBevel = !inMortar && (duEdge < spec.jointU * 2.4 || dvEdge < spec.jointV * 2.4);

          if (inMortar) {
            rgb = mixRGB(spec.mortar, spec.base, 0.12);
            rough01 = 0.93;
            bump01 = 0.14 + (detail - 0.5) * 0.08;
          } else if (nearBevel) {
            rgb = [rgb[0] * 0.92, rgb[1] * 0.92, rgb[2] * 0.92];
            bump01 -= 0.16;
          }
          rgb = [rgb[0] * (1 + fine), rgb[1] * (1 + fine), rgb[2] * (1 + fine)];
        }

        writePbrTexel(bufs, (y * width + x) * 4, rgb[0], rgb[1], rgb[2], clamp(rough01, 0.35, 0.96), clamp(bump01, 0.05, 0.95));
      }
    }

    return {
      map: makeDataTex(bufs.albedo, width, height, { tile, srgb: true }),
      roughnessMap: makeDataTex(bufs.rough, width, height, { tile, srgb: false }),
      bumpMap: makeDataTex(bufs.bump, width, height, { tile, srgb: false }),
      bumpScale: spec.bumpScale,
      style: effectiveStyle,
      registry: spec.registry,
    };
  });
}

export function makeStoneMaterial(K, style = 'gothic_ashlar', opts = {}) {
  const craft = createStoneCraftTexture(style, opts);
  const spec = STONE_STYLES[craft.style] || STONE_STYLES.gothic_ashlar;
  return new T.MeshStandardMaterial({
    name: opts.name || spec.registry,
    color: opts.tint || '#FFFFFF',
    map: craft.map,
    roughnessMap: craft.roughnessMap,
    bumpMap: craft.bumpMap,
    bumpScale: opts.bumpScale ?? craft.bumpScale,
    roughness: opts.roughness ?? 1.0,
    metalness: opts.metalness ?? 0.0,
  });
}

// ── 3. Historical Leather, Velvet, Wool, Cloth, Vellum, Marbled Paper & Parchment ─

export const TEXTILE_TYPES = Object.freeze([
  'tooled_leather',
  'crushed_velvet',
  'wool_twill',
  'bookcloth',
  'aged_vellum',
  'marbled_paper',
  'laid_parchment',
  'paper_boards',
]);

const TEXTILE_TYPE_ALIASES = Object.freeze({
  leather: 'tooled_leather',
  velvet: 'crushed_velvet',
  wool: 'wool_twill',
  wool_broadcloth: 'wool_twill',
  broadcloth: 'wool_twill',
  tweed: 'wool_twill',
  cloth: 'bookcloth',
  linen: 'bookcloth',
  vellum: 'aged_vellum',
  parchment: 'laid_parchment',
});

export const MARBLING_STYLES = Object.freeze({
  turkish_stone: Object.freeze({ eraStart: 1600, eraEnd: null, label: 'Turkish stone (cailloute)' }),
  french_shell: Object.freeze({ eraStart: 1650, eraEnd: null, label: 'French shell (escargot)' }),
  dutch_comb: Object.freeze({ eraStart: 1670, eraEnd: null, label: 'Dutch comb (Nonpareil)' }),
});

const TEXTILE_REGISTRY = Object.freeze({
  tooled_leather: 'leather',
  crushed_velvet: 'velvet',
  wool_twill: 'wool',
  bookcloth: 'linen',
  aged_vellum: 'parchment',
  marbled_paper: 'paper',
  laid_parchment: 'paper',
  paper_boards: 'paper',
});

const MARBLED_PALETTES = Object.freeze([
  ['#7A4644', '#566773', '#BC985C', '#CCC1AA'], // 1720 Leiden madder rose, slate blue, ochre, cream
  ['#2E4254', '#7B382D', '#C09A56', '#CEC2A8'], // Prussian, Venetian red, antique gold, cream
  ['#264033', '#682D27', '#B49150', '#CBC0A6'], // Forest, oxblood, ochre, parchment
  ['#3E2B3D', '#2D4456', '#B88D4D', '#C9BFA9'], // Plum, indigo, amber, vellum
  ['#513426', '#314842', '#B5894E', '#CFC3AA'], // Umber, verdigris, gold, cream
  ['#30353E', '#743D2E', '#9E7E4C', '#C4B9A3'], // Slate, terracotta, brass, bone
]);

/**
 * Generates deterministic leather (morocco, sprinkled calf, blind calf, pigskin),
 * velvet, bookcloth (buckram, ribbed, diaper, morocco-embossed), aged vellum,
 * historical marbled paper (Turkish stone, French shell, Dutch comb), paper boards,
 * or laid parchment PBR DataTextures.
 */
export function createTextileCraftTexture(type = 'tooled_leather', opts = {}) {
  const canonicalType = TEXTILE_TYPE_ALIASES[type] || type;
  const safeType = TEXTILE_TYPES.includes(canonicalType) ? canonicalType : 'tooled_leather';
  const seed = hashSeed(opts.seed ?? 307, 41) & 0x7fff;
  const width = opts.width ?? 256;
  const height = opts.height ?? 256;
  const leatherFinish = opts.leatherFinish || 'morocco'; // 'morocco' | 'sprinkled_calf' | 'blind_calf' | 'pigskin'
  const clothGrain = opts.clothGrain || 'buckram'; // 'buckram' | 'ribbed' | 'diaper' | 'morocco_cloth'
  const marblingStyle = MARBLING_STYLES[opts.marblingStyle] ? opts.marblingStyle : 'dutch_comb';
  const baseHex = opts.color || (
    safeType === 'tooled_leather' ? '#5B2822'
      : safeType === 'crushed_velvet' ? '#3B2026'
      : safeType === 'wool_twill' ? '#322F33'
      : safeType === 'bookcloth' ? '#364A56'
      : safeType === 'aged_vellum' ? '#C7B898'
      : safeType === 'paper_boards' ? '#6B7780'
      : safeType === 'laid_parchment' ? '#CFC2A6'
      : '#2A3E52'
  );
  const accentHex = opts.accent || '#C4A15A';
  const tile = opts.tile || (safeType === 'marbled_paper' ? [0.24, 0.32] : [0.22, 0.22]);
  const clampEdge = Boolean(opts.clampEdge);
  const wear = clamp(opts.wear ?? 0.25, 0, 1);
  const palKey = Array.isArray(opts.palette) ? opts.palette.join(',') : 'auto';

  const key = `textile:${safeType}:${leatherFinish}:${clothGrain}:${marblingStyle}:${seed}:${width}x${height}:${baseHex}:${accentHex}:${palKey}:${tile[0]},${tile[1]}:${clampEdge}:${wear.toFixed(2)}`;
  return cached(key, () => {
    const bufs = createPbrBuffers(width, height);
    const base = hexRGB(baseHex);
    const accent = hexRGB(accentHex);

    const pal = Array.isArray(opts.palette) && opts.palette.length >= 4
      ? opts.palette.map(hexRGB)
      : MARBLED_PALETTES[seed % MARBLED_PALETTES.length].map(hexRGB);

    // Precompute stone/shell cells or comb vortices for marbling.
    const cells = [];
    if (safeType === 'marbled_paper') {
      const nCells = marblingStyle === 'turkish_stone' ? 18 : marblingStyle === 'french_shell' ? 12 : 6;
      for (let i = 0; i < nCells; i++) {
        cells.push({
          u: hash01(seed, 10 + i * 5),
          v: hash01(seed, 11 + i * 5),
          r: marblingStyle === 'turkish_stone'
            ? (0.06 + 0.09 * hash01(seed, 12 + i * 5))
            : (0.12 + 0.14 * hash01(seed, 12 + i * 5)),
          str: (hash01(seed, 13 + i * 5) > 0.5 ? 1 : -1) * (1.2 + 2.0 * hash01(seed, 14 + i * 5)),
          ci: i % 4,
        });
      }
    }

    const combFreq = 8 + (seed % 5);
    const combAmp = 0.065 + 0.025 * hash01(seed, 71);
    const secondaryFreq = 14 + ((seed >> 2) % 6);

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const u = x / width;
        const v = y / height;
        let r = base[0];
        let g = base[1];
        let b = base[2];
        let rough01 = 0.65;
        let bump01 = 0.5;

        if (safeType === 'tooled_leather') {
          const hide = fbm2(u, v, 4, 4, 3, seed + 31);
          if (leatherFinish === 'sprinkled_calf') {
            // Smooth pale/chestnut calfskin speckled with dark iron-sulfate brush sprinkles (veau moucheté).
            const fineGrain = smoothNoise2(u, v, 48, 48, seed + 9);
            const sp1 = hash2(x >> 1, y >> 1, seed + 53);
            const sp2 = hash2(x, y, seed + 67);
            const cluster = smoothNoise2(u, v, 14, 14, seed + 71);
            const speckle = (sp1 > 0.87 && cluster > 0.42) ? 0.55 : (sp2 > 0.955 ? 0.42 : 0);
            const mul = 0.90 + (hide - 0.5) * 0.18 + (fineGrain - 0.5) * 0.06;
            const rgb = mixRGB([base[0] * mul, base[1] * mul, base[2] * mul], [26, 18, 13], speckle);
            r = rgb[0]; g = rgb[1]; b = rgb[2];
            rough01 = clamp(0.42 + (0.5 - hide) * 0.12 + speckle * 0.12, 0.30, 0.72);
            bump01 = clamp(0.48 + (fineGrain - 0.5) * 0.18, 0.25, 0.72);
          } else if (leatherFinish === 'pigskin') {
            // Pale alum-tawed / aged monastic pigskin with characteristic subtle triple-pore clusters.
            const p1 = smoothNoise2(u, v, 28, 28, seed + 13);
            const pore = ease(0.86, 0.98, smoothNoise2(u, v, 64, 64, seed + 29));
            const mul = 0.91 + (hide - 0.5) * 0.14 + (p1 - 0.5) * 0.08 - pore * 0.18;
            r = base[0] * mul; g = base[1] * mul; b = base[2] * mul;
            rough01 = clamp(0.64 + (0.5 - hide) * 0.14 + pore * 0.15, 0.48, 0.88);
            bump01 = clamp(0.52 + (p1 - 0.5) * 0.22 - pore * 0.28, 0.18, 0.82);
          } else if (leatherFinish === 'blind_calf') {
            // Smooth historic calfskin with warm patina and subtle rubbed sheen.
            const fine = smoothNoise2(u, v, 42, 42, seed + 7);
            const mul = 0.89 + (hide - 0.5) * 0.20 + (fine - 0.5) * 0.07;
            r = base[0] * mul; g = base[1] * mul; b = base[2] * mul;
            rough01 = clamp(0.44 + (0.5 - hide) * 0.14 - wear * 0.05, 0.30, 0.74);
            bump01 = clamp(0.48 + (fine - 0.5) * 0.18, 0.25, 0.72);
          } else {
            // Crushed morocco goatskin: tactile pebble grain + natural hide mottle.
            const p1 = smoothNoise2(u, v, 36, 36, seed + 3);
            const p2 = smoothNoise2(u + 0.015 * sin(tau * v * 6), v, 72, 72, seed + 17);
            const pebble = ease(0.28, 0.78, p1 * 0.62 + p2 * 0.38);
            const crease = ease(0.76, 0.95, smoothNoise2(u, v, 10, 14, seed + 47)) * wear * 0.32;
            const mul = 0.87 + pebble * 0.15 + (hide - 0.5) * 0.16 - crease * 0.20;
            r = base[0] * mul; g = base[1] * mul; b = base[2] * mul;
            rough01 = clamp(0.46 + (1 - pebble) * 0.17 + (0.5 - hide) * 0.10 - wear * 0.06, 0.32, 0.78);
            bump01 = clamp(0.36 + pebble * 0.42 - crease * 0.22, 0.12, 0.90);
          }
        } else if (safeType === 'crushed_velvet') {
          const nap = fbm2(u, v, 5, 7, 3, seed + 9);
          const shimmer = smoothNoise2(u + nap * 0.2, v, 14, 14, seed + 21);
          const micro = (hash2(x, y, seed + 33) - 0.5) * 0.06;
          const mul = 0.78 + nap * 0.30 + shimmer * 0.12 + micro;
          r = base[0] * mul; g = base[1] * mul; b = base[2] * mul;
          rough01 = clamp(0.88 + (0.5 - shimmer) * 0.10, 0.82, 0.98);
          bump01 = clamp(0.46 + nap * 0.2 + micro * 1.5, 0.2, 0.8);
        } else if (safeType === 'wool_twill') {
          // Matte woven broadcloth / diagonal wool twill with fibrous heathering (zero plastic sheen).
          const twill = 0.5 + 0.5 * sin(tau * ((u + v) * 44));
          const warp = 0.5 + 0.5 * sin(tau * u * 64);
          const weft = 0.5 + 0.5 * sin(tau * v * 64);
          const weave = (twill * 0.55 + warp * 0.22 + weft * 0.23 - 0.5) * 0.10;
          const heather = (fbm2(u, v, 5, 5, 3, seed + 17) - 0.5) * 0.14;
          const fuzz = (hash2(x, y, seed + 29) - 0.5) * 0.05;
          const mul = 0.94 + weave + heather + fuzz;
          r = base[0] * mul; g = base[1] * mul; b = base[2] * mul;
          rough01 = clamp(0.92 + (0.5 - twill) * 0.06 + fuzz * 0.3, 0.88, 0.99);
          bump01 = clamp(0.50 + weave * 2.4 + fuzz * 1.4, 0.22, 0.78);
        } else if (safeType === 'bookcloth') {
          const mottle = (fbm2(u, v, 4, 4, 2, seed + 41) - 0.5) * 0.12;
          let pattern = 0;
          if (clothGrain === 'ribbed') {
            // Victorian fine vertical or horizontal ribbed publisher's cloth.
            pattern = (0.5 + 0.5 * sin(tau * u * 72)) * 0.16 - 0.08;
          } else if (clothGrain === 'diaper') {
            // Victorian embossed diamond-diaper starched calico.
            const d1 = 0.5 + 0.5 * sin(tau * (u + v) * 32);
            const d2 = 0.5 + 0.5 * sin(tau * (u - v) * 32);
            pattern = (d1 * d2 - 0.35) * 0.22;
          } else if (clothGrain === 'morocco_cloth') {
            // Victorian imitation morocco-grain embossed cloth.
            const emb = smoothNoise2(u, v, 44, 44, seed + 17);
            pattern = (emb - 0.5) * 0.18;
          } else {
            // Woven linen/buckram threads with subtle slub.
            const warp = 0.5 + 0.5 * sin(tau * u * 56);
            const weft = 0.5 + 0.5 * sin(tau * v * 56);
            const checker = ((Math.floor(u * 56) + Math.floor(v * 56)) & 1) ? warp : weft;
            const slub = (smoothNoise2(u, v, 3, 44, seed + 19) - 0.5) * 0.10;
            pattern = (checker - 0.5) * 0.16 + slub;
          }
          const mul = 0.93 + pattern + mottle;
          r = base[0] * mul; g = base[1] * mul; b = base[2] * mul;
          rough01 = clamp(0.80 - pattern * 0.45, 0.68, 0.94);
          bump01 = clamp(0.50 + pattern * 2.2, 0.16, 0.86);
        } else if (safeType === 'aged_vellum') {
          const cloud = fbm2(u, v, 4, 5, 3, seed + 13);
          const follicle = smoothNoise2(u, v, 48, 48, seed + 27);
          const foxing = ease(0.75, 0.96, fbm2(u, v, 7, 7, 2, seed + 43)) * (0.22 + wear * 0.42);
          const edgeDist = Math.min(u, 1 - u, v, 1 - v);
          const edgeAge = clampEdge ? ease(0.24, 0, edgeDist) * (0.24 + wear * 0.34) : 0;
          const rgb = mixRGB(base, [152, 128, 94], clamp(foxing * 0.52 + edgeAge * 0.62, 0, 0.72));
          const mul = 0.92 + cloud * 0.14 + (follicle - 0.5) * 0.04;
          r = rgb[0] * mul; g = rgb[1] * mul; b = rgb[2] * mul;
          rough01 = clamp(0.58 + (0.5 - cloud) * 0.12 + edgeAge * 0.14, 0.44, 0.84);
          bump01 = clamp(0.48 + (cloud - 0.5) * 0.14 + (follicle - 0.5) * 0.10, 0.25, 0.75);
        } else if (safeType === 'paper_boards') {
          // Regency / Romantic laid blue-grey or drab paper-covered pasteboard.
          const laid = (0.5 + 0.5 * sin(tau * v * 58)) * 0.035;
          const fiber = (fbm2(u, v, 6, 6, 3, seed + 17) - 0.5) * 0.14;
          const fleck = hash2(x >> 1, y >> 1, seed + 39) > 0.97 ? -0.10 : 0;
          const mul = 0.95 + fiber - laid + fleck;
          r = base[0] * mul; g = base[1] * mul; b = base[2] * mul;
          rough01 = clamp(0.86 + (0.5 - fiber) * 0.06, 0.76, 0.96);
          bump01 = clamp(0.5 + (laid - 0.017) * 3.0 + fiber * 0.3, 0.25, 0.75);
        } else if (safeType === 'marbled_paper') {
          let rgb;
          let vein = 0;
          if (marblingStyle === 'turkish_stone') {
            // Authentic Ottoman/Turkish Stone (caillouté): irregular organic pigment cells with fine veins.
            const warpU = (u + (fbm2(u, v, 4, 4, 3, seed + 7) - 0.5) * 0.18 + 1) % 1;
            const warpV = (v + (fbm2(u, v, 4, 4, 3, seed + 23) - 0.5) * 0.18 + 1) % 1;
            let best1 = 9;
            let best2 = 9;
            let bestCol = 0;
            for (let i = 0; i < cells.length; i++) {
              const c = cells[i];
              let du = warpU - c.u;
              let dv = warpV - c.v;
              du -= Math.round(du);
              dv -= Math.round(dv);
              const d = Math.hypot(du, dv) / c.r;
              if (d < best1) {
                best2 = best1;
                best1 = d;
                bestCol = c.ci;
              } else if (d < best2) {
                best2 = d;
              }
            }
            const border = ease(0.24, 0.0, best2 - best1);
            const innerTone = 0.92 + 0.14 * fbm2(warpU, warpV, 6, 6, 2, seed + 51);
            const cellRgb = pal[bestCol];
            rgb = mixRGB([cellRgb[0] * innerTone, cellRgb[1] * innerTone, cellRgb[2] * innerTone], pal[3], border * 0.65);
            vein = border * 0.45;
            rgb = mixRGB(rgb, accent, vein * 0.35);
          } else if (marblingStyle === 'french_shell') {
            // Authentic French Shell (escargot): blossoming concentric spiral/shell pigment rings.
            let su = u;
            let sv = v;
            let ringMix = 0;
            let shellColor = pal[0];
            for (let i = 0; i < cells.length; i++) {
              const c = cells[i];
              let du = su - c.u;
              let dv = sv - c.v;
              du -= Math.round(du);
              dv -= Math.round(dv);
              const d = Math.hypot(du, dv);
              if (d < c.r * 1.45) {
                const ang = c.str * Math.exp(-(d * d) / (c.r * c.r * 0.8));
                const ca = cos(ang);
                const sa = sin(ang);
                su = c.u + du * ca - dv * sa;
                sv = c.v + du * sa + dv * ca;
                const concentric = 0.5 + 0.5 * sin(tau * (d / c.r) * 3.4);
                const wShell = ease(c.r * 1.35, c.r * 0.15, d);
                if (wShell > ringMix) {
                  ringMix = wShell;
                  shellColor = mixRGB(pal[c.ci], pal[(c.ci + 2) % 4], concentric);
                }
              }
            }
            const baseFlow = fbm2(((su % 1) + 1) % 1, ((sv % 1) + 1) % 1, 3, 3, 3, seed + 47);
            const bgRgb = mixRGB(pal[0], pal[1], baseFlow);
            rgb = mixRGB(bgRgb, shellColor, clamp(ringMix * 0.9, 0, 1));
            vein = ease(0.88, 0.99, Math.abs(sin(tau * baseFlow * 3))) * 0.25;
            rgb = mixRGB(rgb, accent, vein);
          } else {
            // Authentic Dutch Comb (Nonpareil): parallel metal-comb wave passes over swirled bath.
            let su = u;
            let sv = v;
            su += combAmp * sin(tau * combFreq * sv + 0.7);
            sv += combAmp * 0.62 * sin(tau * secondaryFreq * su + 1.9);
            for (let i = 0; i < cells.length; i++) {
              const vt = cells[i];
              let du = su - vt.u;
              let dv = sv - vt.v;
              du -= Math.round(du);
              dv -= Math.round(dv);
              const d = Math.hypot(du, dv);
              if (d < vt.r * 2.1) {
                const ang = vt.str * Math.exp(-(d * d) / (vt.r * vt.r));
                const ca = cos(ang);
                const sa = sin(ang);
                su = vt.u + du * ca - dv * sa;
                sv = vt.v + du * sa + dv * ca;
              }
            }
            const flow = fbm2(((su % 1) + 1) % 1, ((sv % 1) + 1) % 1, 3, 3, 3, seed + 61);
            const bandVal = (sv * 4.2 + su * 1.4 + flow * 2.1) % 1;
            const bPos = bandVal < 0 ? bandVal + 1 : bandVal;
            if (bPos < 0.34) rgb = mixRGB(pal[0], pal[1], ease(0.24, 0.34, bPos));
            else if (bPos < 0.62) rgb = mixRGB(pal[1], pal[3], ease(0.52, 0.62, bPos));
            else if (bPos < 0.76) rgb = mixRGB(pal[3], pal[2], ease(0.66, 0.76, bPos));
            else rgb = mixRGB(pal[2], pal[0], ease(0.84, 1.0, bPos));
            vein = ease(0.92, 0.99, Math.abs(sin(tau * (bPos * 2.5)))) * 0.24;
            rgb = mixRGB(rgb, accent, vein);
          }
          const tooth = (hash2(x, y, seed + 83) - 0.5) * 0.045;
          r = rgb[0] * (1 + tooth);
          g = rgb[1] * (1 + tooth);
          b = rgb[2] * (1 + tooth);
          rough01 = clamp(0.66 - vein * 0.18 + tooth * 0.4, 0.44, 0.82);
          bump01 = clamp(0.5 + tooth * 1.2, 0.36, 0.64);
        } else {
          // laid_parchment
          const laid = 0.5 + 0.5 * sin(tau * v * 64);
          const chain = ease(0.95, 1.0, 0.5 + 0.5 * cos(tau * u * 8));
          const warm = fbm2(u, v, 5, 5, 3, seed + 19);
          const mul = 0.93 + warm * 0.1 - laid * 0.028 - chain * 0.045;
          r = base[0] * mul; g = base[1] * mul; b = base[2] * mul;
          rough01 = clamp(0.84 + (0.5 - warm) * 0.08, 0.74, 0.95);
          bump01 = clamp(0.5 + (laid - 0.5) * 0.16 - chain * 0.12, 0.25, 0.75);
        }

        writePbrTexel(bufs, (y * width + x) * 4, r, g, b, rough01, bump01);
      }
    }

    return {
      map: makeDataTex(bufs.albedo, width, height, { tile, srgb: true, clampEdge }),
      roughnessMap: makeDataTex(bufs.rough, width, height, { tile, srgb: false, clampEdge }),
      bumpMap: makeDataTex(bufs.bump, width, height, { tile, srgb: false, clampEdge }),
      bumpScale: safeType === 'tooled_leather' ? 0.0022 : safeType === 'bookcloth' ? 0.0020 : 0.0014,
      type: safeType,
      registry: TEXTILE_REGISTRY[safeType],
    };
  });
}

export function makeTextileMaterial(K, type = 'tooled_leather', opts = {}) {
  const craft = createTextileCraftTexture(type, opts);
  const matteFabric = craft.type === 'wool_twill' || craft.type === 'crushed_velvet' || craft.type === 'bookcloth';
  return new T.MeshStandardMaterial({
    name: opts.name || craft.registry,
    color: opts.tint || '#FFFFFF',
    map: craft.map,
    roughnessMap: craft.roughnessMap,
    bumpMap: craft.bumpMap,
    bumpScale: opts.bumpScale ?? craft.bumpScale,
    roughness: opts.roughness ?? 1.0,
    metalness: opts.metalness ?? (matteFabric ? 0.0 : 0.02),
  });
}

export function makeLeatherBlotterMaterial(K, opts = {}) {
  const colorName = opts.palette || 'oxblood';
  const colorMap = {
    oxblood: '#58201E',
    forest: '#1F3A2B',
    cognac: '#6A3B22',
    midnight: '#1E2C3C',
    ebony: '#262220',
  };
  const baseHex = opts.color || colorMap[colorName] || colorMap.oxblood;
  const goldHex = opts.goldColor || '#C8A55C';
  const seed = hashSeed(opts.seed ?? 503, 53) & 0x7fff;
  const width = opts.width ?? 512;
  const height = opts.height ?? 256;

  const key = `blotter2:${baseHex}:${goldHex}:${seed}:${width}x${height}`;
  const craft = cached(key, () => {
    const bufs = createPbrBuffers(width, height);
    const base = hexRGB(baseHex);
    const gold = hexRGB(goldHex);
    const aspect = width / height;

    // Seeded subtle lived-in iron-gall ink smudges & tiny tallow/sealing-wax specks in the writing area.
    const marks = [
      { u: 0.61 + (hash01(seed, 71) - 0.5) * 0.08, v: 0.56 + (hash01(seed, 72) - 0.5) * 0.08, r: 0.011, kind: 'ink' },
      { u: 0.64 + (hash01(seed, 73) - 0.5) * 0.06, v: 0.60 + (hash01(seed, 74) - 0.5) * 0.06, r: 0.0055, kind: 'ink' },
      { u: 0.34 + (hash01(seed, 75) - 0.5) * 0.08, v: 0.44 + (hash01(seed, 76) - 0.5) * 0.08, r: 0.009, kind: 'wax' },
      { u: 0.54 + (hash01(seed, 77) - 0.5) * 0.06, v: 0.36 + (hash01(seed, 78) - 0.5) * 0.06, r: 0.0045, kind: 'ink' },
    ];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const u = x / width;
        const v = y / height;
        const dx = Math.min(u, 1 - u) * aspect;
        const dy = Math.min(v, 1 - v);
        const edgeD = Math.min(dx, dy);

        const p1 = smoothNoise2(u * aspect, v, 44, 44, seed + 5);
        const p2 = smoothNoise2(u * aspect, v, 88, 88, seed + 11);
        const pebble = ease(0.26, 0.78, p1 * 0.6 + p2 * 0.4);
        const hide = fbm2(u, v, 5, 3, 3, seed + 19);
        const centerDist = Math.hypot((u - 0.5) * 1.35, (v - 0.46) * 1.75);
        const centerWear = ease(0.72, 0.0, centerDist) * 0.28;
        // Faint forearm-rest sheen band near lower writing edge.
        const wristDist = Math.hypot((u - 0.48) * 1.1, (v - 0.28) * 3.0);
        const wristRub = ease(0.55, 0.0, wristDist) * 0.18;

        const outerBlind = Math.abs(edgeD - 0.032) < 0.0045;
        const goldOuter = Math.abs(edgeD - 0.056) < 0.0052;
        const goldInner = Math.abs(edgeD - 0.078) < 0.0032;
        const inBand = edgeD > 0.056 && edgeD < 0.078;
        const alongPerimeter = dx < dy ? v * 28 : u * aspect * 28;
        const bead = inBand && Math.abs(edgeD - 0.067) < 0.003 && ((alongPerimeter % 1) < 0.36);

        const cU = Math.min(u, 1 - u) * aspect - 0.112;
        const cV = Math.min(v, 1 - v) - 0.112;
        const manhattan = Math.abs(cU) + Math.abs(cV);
        const radial = Math.hypot(cU, cV);
        const cornerOrnament =
          (manhattan > 0.015 && manhattan < 0.024)
          || (radial < 0.0085)
          || (Math.abs(cU) < 0.003 && Math.abs(cV) < 0.028)
          || (Math.abs(cV) < 0.003 && Math.abs(cU) < 0.028);

        const isGold = goldOuter || goldInner || bead || cornerOrnament;
        const goldRub = 0.84 + 0.16 * smoothNoise2(u, v, 24, 14, seed + 37);

        let rgb;
        let rough01;
        let bump01;

        if (isGold) {
          rgb = mixRGB(base, gold, 0.86 * goldRub);
          rough01 = 0.28 + (1 - goldRub) * 0.14;
          bump01 = 0.34;
        } else {
          const edgeDark = ease(0.05, 0.0, edgeD) * 0.18;
          const blindDark = outerBlind ? 0.22 : 0;
          const mul = 0.87 + pebble * 0.14 + (hide - 0.5) * 0.15 + (centerWear + wristRub) * 0.09 - edgeDark - blindDark;
          rgb = [base[0] * mul, base[1] * mul, base[2] * mul];
          rough01 = clamp(0.50 + (1 - pebble) * 0.15 - centerWear * 0.14 - wristRub * 0.10 + edgeDark * 0.18, 0.32, 0.78);
          bump01 = clamp(0.42 + pebble * 0.40 - (outerBlind ? 0.24 : 0), 0.12, 0.90);

          // Apply faint aged iron-gall ink spots & subtle translucent wax drop sheen.
          for (let mi = 0; mi < marks.length; mi++) {
            const mk = marks[mi];
            const md = Math.hypot((u - mk.u) * aspect, v - mk.v) / mk.r;
            if (md < 1.6) {
              const wobble = 0.85 + 0.30 * smoothNoise2(u * 12, v * 12, 6, 6, seed + 91 + mi * 7);
              const w = ease(1.25 * wobble, 0.25, md);
              if (mk.kind === 'ink') {
                rgb = mixRGB(rgb, [24, 18, 17], w * 0.46);
                rough01 = lerp(rough01, 0.72, w * 0.4);
              } else {
                rgb = mixRGB(rgb, [142, 122, 92], w * 0.24);
                rough01 = lerp(rough01, 0.28, w * 0.55);
                bump01 = clamp(bump01 + w * 0.18, 0.12, 0.94);
              }
            }
          }
        }

        writePbrTexel(bufs, (y * width + x) * 4, rgb[0], rgb[1], rgb[2], rough01, bump01);
      }
    }

    return {
      map: makeDataTex(bufs.albedo, width, height, { tile: [1, 1], srgb: true, clampEdge: true }),
      roughnessMap: makeDataTex(bufs.rough, width, height, { tile: [1, 1], srgb: false, clampEdge: true }),
      bumpMap: makeDataTex(bufs.bump, width, height, { tile: [1, 1], srgb: false, clampEdge: true }),
    };
  });

  return new T.MeshStandardMaterial({
    name: opts.name || 'leather',
    color: '#FFFFFF',
    map: craft.map,
    roughnessMap: craft.roughnessMap,
    bumpMap: craft.bumpMap,
    bumpScale: opts.bumpScale ?? 0.0022,
    roughness: 1.0,
    metalness: 0.05,
  });
}

// ── 4. Aged Metals ───────────────────────────────────────────────────────────

export const METAL_PATINAS = Object.freeze({
  tarnished_brass: Object.freeze({
    registry: 'brass',
    bright: [194, 158, 92],
    tarnish: [96, 76, 44],
    roughBright: 0.24,
    roughTarnish: 0.54,
    metalness: 0.86,
    bumpScale: 0.0014,
  }),
  wrought_iron: Object.freeze({
    registry: 'wroughtIron',
    bright: [76, 74, 72],
    tarnish: [36, 33, 31],
    roughBright: 0.48,
    roughTarnish: 0.78,
    metalness: 0.72,
    bumpScale: 0.0026,
  }),
  oxidized_bronze: Object.freeze({
    registry: 'bronze',
    bright: [132, 98, 64],
    tarnish: [58, 68, 56],
    roughBright: 0.32,
    roughTarnish: 0.66,
    metalness: 0.8,
    bumpScale: 0.002,
  }),
});

export function createMetalPatinaTexture(kind = 'tarnished_brass', opts = {}) {
  const spec = METAL_PATINAS[kind] || METAL_PATINAS.tarnished_brass;
  const seed = hashSeed(opts.seed ?? 601, 61) & 0x7fff;
  const width = opts.width ?? 128;
  const height = opts.height ?? 128;
  const patinaAmount = clamp(opts.patina ?? 0.45, 0, 1);
  const tile = opts.tile || [0.25, 0.25];

  const key = `metal:${kind}:${seed}:${width}x${height}:${patinaAmount.toFixed(2)}:${tile[0]},${tile[1]}`;
  return cached(key, () => {
    const bufs = createPbrBuffers(width, height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const u = x / width;
        const v = y / height;
        const brush = (smoothNoise2(u, v, 6, 48, seed + 7) - 0.5) * 0.14;
        const blotch = fbm2(u, v, 5, 5, 3, seed + 19);
        const t = clamp(ease(0.32, 0.78, blotch) * patinaAmount + (kind === 'wrought_iron' ? 0.2 : 0), 0, 1);
        const rgb = mixRGB(spec.bright, spec.tarnish, t);
        const fine = (hash2(x, y, seed + 31) - 0.5) * 0.04 + brush;
        const rough01 = clamp(lerp(spec.roughBright, spec.roughTarnish, t) + brush * 0.25, 0.16, 0.88);
        const bump01 = clamp(0.54 - t * 0.2 + brush * 0.4, 0.15, 0.85);
        writePbrTexel(
          bufs,
          (y * width + x) * 4,
          rgb[0] * (1 + fine),
          rgb[1] * (1 + fine),
          rgb[2] * (1 + fine),
          rough01,
          bump01,
        );
      }
    }
    return {
      map: makeDataTex(bufs.albedo, width, height, { tile, srgb: true }),
      roughnessMap: makeDataTex(bufs.rough, width, height, { tile, srgb: false }),
      bumpMap: makeDataTex(bufs.bump, width, height, { tile, srgb: false }),
      bumpScale: spec.bumpScale,
      metalness: spec.metalness,
      kind,
      registry: spec.registry,
    };
  });
}

export function makeMetalPatinaMaterial(K, kind = 'tarnished_brass', opts = {}) {
  const craft = createMetalPatinaTexture(kind, opts);
  return new T.MeshStandardMaterial({
    name: opts.name || craft.registry,
    color: opts.tint || '#FFFFFF',
    map: craft.map,
    roughnessMap: craft.roughnessMap,
    bumpMap: craft.bumpMap,
    bumpScale: opts.bumpScale ?? craft.bumpScale,
    roughness: opts.roughness ?? 1.0,
    metalness: opts.metalness ?? craft.metalness,
  });
}

// ── 5. Woven Striped Endbands & Page-Block Edge Treatments ──────────────────

/**
 * Generates a two-tone diagonal-twill woven silk/linen endband (headband/tailband) texture.
 */
export function createEndbandTexture(opts = {}) {
  const colorA = opts.colorA || '#7D2822';
  const colorB = opts.colorB || '#D2B574';
  const width = 64;
  const height = 64;
  const key = `endband:${colorA}:${colorB}`;
  return cached(key, () => {
    const bufs = createPbrBuffers(width, height);
    const rgbA = hexRGB(colorA);
    const rgbB = hexRGB(colorB);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        // Diagonal silk-thread wrapped stitches around the endband core.
        const diag = ((x + y * 2) >> 2) & 1;
        const thread = 0.88 + 0.18 * (0.5 + 0.5 * sin(tau * ((x + y) / 4)));
        const rgb = diag ? rgbA : rgbB;
        writePbrTexel(bufs, (y * width + x) * 4, rgb[0] * thread, rgb[1] * thread, rgb[2] * thread, 0.58, 0.45 + (thread - 0.88) * 1.4);
      }
    }
    return {
      map: makeDataTex(bufs.albedo, width, height, { tile: [0.02, 0.02], srgb: true }),
      roughnessMap: makeDataTex(bufs.rough, width, height, { tile: [0.02, 0.02], srgb: false }),
      bumpMap: makeDataTex(bufs.bump, width, height, { tile: [0.02, 0.02], srgb: false }),
    };
  });
}

/**
 * Generates realistic stacked leaf-edge textures (`natural`, `gilt`, `sprinkled`, `marbled`).
 */
export function createPageEdgesTexture(opts = {}) {
  const treatment = opts.treatment || 'natural'; // 'natural' | 'gilt' | 'sprinkled' | 'marbled'
  const aging = clamp(opts.aging ?? 0.35, 0, 1);
  const seed = hashSeed(opts.seed ?? 901, 67) & 0x3f; // compact cache bucket
  const width = 128;
  const height = 128;
  const key = `pageEdges:${treatment}:${aging.toFixed(1)}:${seed}`;
  return cached(key, () => {
    const bufs = createPbrBuffers(width, height);
    const tone = lerp(0.86, 0.68, aging);
    const base = [226 * tone, 214 * tone, 186 * tone];
    const giltRGB = [194, 158, 86];
    const redRGB = [126, 46, 36];

    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const u = x / width;
        const v = y / height;
        // Fine leaf-stack striations.
        const leaf = (0.5 + 0.5 * sin(tau * u * 54 + (hash2(x >> 2, y >> 3, seed) - 0.5) * 1.2)) * 0.09;
        const dust = (fbm2(u, v, 4, 4, 2, seed + 11) - 0.5) * 0.08;
        let rgb = [base[0] * (1 - leaf + dust), base[1] * (1 - leaf + dust), base[2] * (1 - leaf + dust)];
        let rough01 = 0.86;
        let bump01 = 0.5 + (0.045 - leaf) * 3.0;

        if (treatment === 'gilt') {
          const wearG = 0.82 + 0.16 * smoothNoise2(u, v, 8, 8, seed + 17);
          rgb = mixRGB(rgb, giltRGB, wearG * 0.88);
          rough01 = 0.28 + (1 - wearG) * 0.25;
        } else if (treatment === 'sprinkled') {
          const sp = hash2(x >> 1, y >> 1, seed + 29);
          if (sp > 0.78) rgb = mixRGB(rgb, redRGB, (sp - 0.78) * 3.2);
          rough01 = 0.84;
        } else if (treatment === 'marbled') {
          const sw = 0.5 + 0.5 * sin(tau * (v * 5 + 0.25 * sin(tau * u * 3)));
          rgb = mixRGB(mixRGB([52, 72, 92], redRGB, sw), [192, 162, 102], ease(0.82, 0.98, sw) * 0.5);
          rough01 = 0.74;
        }
        writePbrTexel(bufs, (y * width + x) * 4, rgb[0], rgb[1], rgb[2], rough01, clamp(bump01, 0.2, 0.8));
      }
    }
    return {
      map: makeDataTex(bufs.albedo, width, height, { tile: [0.06, 0.18], srgb: true }),
      roughnessMap: makeDataTex(bufs.rough, width, height, { tile: [0.06, 0.18], srgb: false }),
      bumpMap: makeDataTex(bufs.bump, width, height, { tile: [0.06, 0.18], srgb: false }),
      metalness: treatment === 'gilt' ? 0.52 : 0.0,
    };
  });
}

// ── 6. 13 Era-Dated Historical Spine Grammars & Crisp Serif Rasterizer ──────

export const SPINE_GRAMMARS = Object.freeze({
  medieval_blind_plain: Object.freeze({ eraStart: 1400, eraEnd: 1620, gold: false, label: 'Medieval blind-tooled unlabelled spine' }),
  limp_vellum_ink: Object.freeze({ eraStart: 1450, eraEnd: 1835, gold: false, label: 'Limp vellum hand-inked spine' }),
  scholar_blind_unlabelled: Object.freeze({ eraStart: 1580, eraEnd: 1860, gold: false, label: 'Blind-tooled scholar calf (unlabelled)' }),
  scholar_single_skiver: Object.freeze({ eraStart: 1660, eraEnd: 1875, gold: true, label: 'Blind-tooled calf with single morocco skiver' }),
  gilt_extra_rosette: Object.freeze({ eraStart: 1680, eraEnd: 1910, gold: true, label: 'Compartmented gilt spine with floral rosettes' }),
  gilt_extra_seme: Object.freeze({ eraStart: 1620, eraEnd: 1850, gold: true, label: 'French seme gilt spine with diapered fleurs-de-lis' }),
  gilt_extra_fleur: Object.freeze({ eraStart: 1690, eraEnd: 1915, gold: true, label: 'Double-skiver gilt spine with fleur-de-lis tools' }),
  gilt_extra_starburst: Object.freeze({ eraStart: 1720, eraEnd: 1915, gold: true, label: 'Compartmented gilt spine with starburst stamps' }),
  gilt_extra_urn: Object.freeze({ eraStart: 1740, eraEnd: 1895, gold: true, label: 'Neoclassical gilt spine with urn compartment stamps' }),
  gilt_extra_sprigs: Object.freeze({ eraStart: 1710, eraEnd: 1920, gold: true, label: 'Open-panel gilt spine with corner sprigs' }),
  hollow_gilt_rules: Object.freeze({ eraStart: 1780, eraEnd: 1935, gold: true, label: 'Smooth hollow-back leather with gilt horizontal rules' }),
  paper_ticket: Object.freeze({ eraStart: 1790, eraEnd: 1855, gold: false, label: 'Paper-covered boards with pasted printed paper ticket' }),
  victorian_stamped_cloth: Object.freeze({ eraStart: 1825, eraEnd: 1905, gold: true, label: 'Victorian embossed publisher cloth with gold stamping' }),
  library_buckram: Object.freeze({ eraStart: 1900, eraEnd: null, gold: true, label: 'Archival buckram library spine' }),
  modern_graphic: Object.freeze({ eraStart: 1925, eraEnd: null, gold: false, label: 'Modern graphic trade edition spine' }),
});

const GLYPHS_7X9 = Object.freeze({
  A: ['..###..', '.#...#.', '#.....#', '#.....#', '#######', '#.....#', '#.....#', '#.....#', '##...##'],
  B: ['######.', '.#....#', '.#....#', '.#####.', '.#....#', '.#....#', '.#....#', '.#....#', '######.'],
  C: ['..#####', '.#....#', '#......', '#......', '#......', '#......', '#......', '.#....#', '..#####'],
  D: ['#####..', '.#...#.', '.#....#', '.#....#', '.#....#', '.#....#', '.#....#', '.#...#.', '#####..'],
  E: ['#######', '.#....#', '.#.....', '.####..', '.#.....', '.#.....', '.#.....', '.#....#', '#######'],
  F: ['#######', '.#....#', '.#.....', '.####..', '.#.....', '.#.....', '.#.....', '.#.....', '###....'],
  G: ['..#####', '.#....#', '#......', '#......', '#..####', '#.....#', '#.....#', '.#....#', '..#####'],
  H: ['##...##', '.#...#.', '.#...#.', '.#...#.', '.#####.', '.#...#.', '.#...#.', '.#...#.', '##...##'],
  I: ['.#####.', '...#...', '...#...', '...#...', '...#...', '...#...', '...#...', '...#...', '.#####.'],
  J: ['..#####', '....#..', '....#..', '....#..', '....#..', '....#..', '#...#..', '#...#..', '.###...'],
  K: ['##...##', '.#..#..', '.#.#...', '.##....', '.#.#...', '.#..#..', '.#...#.', '.#...#.', '##...##'],
  L: ['###....', '.#.....', '.#.....', '.#.....', '.#.....', '.#.....', '.#.....', '.#....#', '#######'],
  M: ['##...##', '###.###', '.#.#.#.', '.#.#.#.', '.#...#.', '.#...#.', '.#...#.', '.#...#.', '##...##'],
  N: ['##...##', '###..#.', '.###.#.', '.#.###.', '.#..##.', '.#...#.', '.#...#.', '.#...#.', '##...##'],
  O: ['..###..', '.#...#.', '#.....#', '#.....#', '#.....#', '#.....#', '#.....#', '.#...#.', '..###..'],
  P: ['######.', '.#....#', '.#....#', '.#....#', '.#####.', '.#.....', '.#.....', '.#.....', '###....'],
  Q: ['..###..', '.#...#.', '#.....#', '#.....#', '#.....#', '#.....#', '#..#..#', '.#..#..', '..##.##'],
  R: ['######.', '.#....#', '.#....#', '.#....#', '.#####.', '.#..#..', '.#...#.', '.#...#.', '##...##'],
  S: ['.#####.', '#.....#', '#......', '.####..', '.....#.', '......#', '#.....#', '#.....#', '.#####.'],
  T: ['#######', '#..#..#', '...#...', '...#...', '...#...', '...#...', '...#...', '...#...', '..###..'],
  U: ['##...##', '.#...#.', '.#...#.', '.#...#.', '.#...#.', '.#...#.', '.#...#.', '.#...#.', '..###..'],
  V: ['##...##', '.#...#.', '.#...#.', '.#...#.', '..#.#..', '..#.#..', '..#.#..', '...#...', '...#...'],
  W: ['##...##', '.#...#.', '.#...#.', '.#...#.', '.#.#.#.', '.#.#.#.', '.#.#.#.', '..#.#..', '..#.#..'],
  X: ['##...##', '.#...#.', '..#.#..', '...#...', '...#...', '..#.#..', '.#...#.', '.#...#.', '##...##'],
  Y: ['##...##', '.#...#.', '..#.#..', '...#...', '...#...', '...#...', '...#...', '...#...', '..###..'],
  Z: ['#######', '#....#.', '....#..', '...#...', '...#...', '..#....', '.#.....', '.#....#', '#######'],
  '0': ['..###..', '.#...#.', '#....##', '#...#.#', '#..#..#', '#.#...#', '##....#', '.#...#.', '..###..'],
  '1': ['...#...', '..##...', '.#.#...', '...#...', '...#...', '...#...', '...#...', '...#...', '.#####.'],
  '2': ['.#####.', '#.....#', '......#', '.....#.', '...##..', '..#....', '.#.....', '#.....#', '#######'],
  '3': ['.#####.', '#.....#', '......#', '..####.', '......#', '......#', '......#', '#.....#', '.#####.'],
  '4': ['....##.', '...#.#.', '..#..#.', '.#...#.', '#....#.', '#######', '.....#.', '.....#.', '....###'],
  '5': ['#######', '#......', '#......', '######.', '......#', '......#', '......#', '#.....#', '.#####.'],
  '6': ['..####.', '.#.....', '#......', '######.', '#.....#', '#.....#', '#.....#', '.#...#.', '..###..'],
  '7': ['#######', '#....#.', '....#..', '...#...', '...#...', '..#....', '..#....', '..#....', '..#....'],
  '8': ['.#####.', '#.....#', '#.....#', '.#####.', '#.....#', '#.....#', '#.....#', '#.....#', '.#####.'],
  '9': ['..###..', '.#...#.', '#.....#', '#.....#', '.######', '......#', '.....#.', '.#...#.', '..###..'],
  '&': ['..###..', '.#...#.', '.#...#.', '..###..', '.#..#.#', '#....#.', '#...#..', '#..#.#.', '.##...#'],
  '.': ['.......', '.......', '.......', '.......', '.......', '.......', '.......', '..##...', '..##...'],
  ',': ['.......', '.......', '.......', '.......', '.......', '.......', '...##..', '...#...', '..#....'],
  ':': ['.......', '.......', '..##...', '..##...', '.......', '.......', '..##...', '..##...', '.......'],
  '-': ['.......', '.......', '.......', '.......', '.#####.', '.......', '.......', '.......', '.......'],
  "'": ['...##..', '...#...', '..#....', '.......', '.......', '.......', '.......', '.......', '.......'],
  '/': ['......#', '.....#.', '....#..', '...#...', '...#...', '..#....', '.#.....', '#......', '.......'],
  ' ': ['.......', '.......', '.......', '.......', '.......', '.......', '.......', '.......', '.......'],
});

function glyphFor(ch) {
  return GLYPHS_7X9[ch.toUpperCase()] || GLYPHS_7X9[' '];
}

function createCanvasPainter(w, h, bufs) {
  function blendPixel(sx, sy, rgb, alpha, rough01 = null, bump01 = null) {
    const ix = Math.round(sx);
    const iy = Math.round(sy);
    if (ix < 0 || ix >= w || iy < 0 || iy >= h) return;
    const ty = h - 1 - iy;
    const idx = (ty * w + ix) * 4;
    const a = clamp(alpha, 0, 1);
    bufs.albedo[idx] = clampSrgb(lerp(bufs.albedo[idx], rgb[0], a));
    bufs.albedo[idx + 1] = clampSrgb(lerp(bufs.albedo[idx + 1], rgb[1], a));
    bufs.albedo[idx + 2] = clampSrgb(lerp(bufs.albedo[idx + 2], rgb[2], a));
    if (rough01 !== null) {
      const rv = clampByte(lerp(bufs.rough[idx], rough01 * 255, a));
      bufs.rough[idx] = bufs.rough[idx + 1] = bufs.rough[idx + 2] = rv;
    }
    if (bump01 !== null) {
      const bv = clampByte(lerp(bufs.bump[idx], bump01 * 255, a));
      bufs.bump[idx] = bufs.bump[idx + 1] = bufs.bump[idx + 2] = bv;
    }
  }

  function fillRect(x0, y0, rw, rh, rgb, alpha = 1, rough01 = null, bump01 = null) {
    const ix0 = Math.max(0, Math.floor(x0));
    const iy0 = Math.max(0, Math.floor(y0));
    const ix1 = Math.min(w - 1, Math.ceil(x0 + rw - 1));
    const iy1 = Math.min(h - 1, Math.ceil(y0 + rh - 1));
    for (let iy = iy0; iy <= iy1; iy++) {
      for (let ix = ix0; ix <= ix1; ix++) {
        blendPixel(ix, iy, rgb, alpha, rough01, bump01);
      }
    }
  }

  function drawStrokeRect(x0, y0, rw, rh, thick, rgb, alpha = 1, rough01 = null, bump01 = null) {
    fillRect(x0, y0, rw, thick, rgb, alpha, rough01, bump01);
    fillRect(x0, y0 + rh - thick, rw, thick, rgb, alpha, rough01, bump01);
    fillRect(x0, y0, thick, rh, rgb, alpha, rough01, bump01);
    fillRect(x0 + rw - thick, y0, thick, rh, rgb, alpha, rough01, bump01);
  }

  function drawDisc(cx, cy, radius, rgb, alpha = 0.9, rough01 = 0.28, bump01 = 0.36) {
    const r = Math.max(1, Math.ceil(radius));
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (dx * dx + dy * dy <= radius * radius) blendPixel(cx + dx, cy + dy, rgb, alpha, rough01, bump01);
      }
    }
  }

  // Historical compartment stamps (diverse, authentic — never one repeated cookie-cutter diamond!).
  function drawRosette(cx, cy, radius, rgb, alpha = 0.88, rough01 = 0.28, bump01 = 0.34) {
    const r = Math.max(5, Math.round(radius));
    drawDisc(cx, cy, r * 0.24, rgb, alpha, rough01, bump01);
    for (let k = 0; k < 8; k++) {
      const a = (k * tau) / 8;
      const px = cx + cos(a) * r * 0.62;
      const py = cy + sin(a) * r * 0.62;
      drawDisc(px, py, r * 0.22, rgb, alpha * 0.92, rough01, bump01);
    }
  }

  function drawStarburst(cx, cy, radius, rgb, alpha = 0.88, rough01 = 0.28, bump01 = 0.34) {
    const r = Math.max(5, Math.round(radius));
    drawDisc(cx, cy, r * 0.22, rgb, alpha, rough01, bump01);
    for (let k = 0; k < 8; k++) {
      const a = (k * tau) / 8;
      const len = (k % 2 === 0) ? r : r * 0.68;
      for (let t = 2; t <= len; t++) {
        blendPixel(cx + cos(a) * t, cy + sin(a) * t, rgb, alpha * (1 - t / (len * 1.4)), rough01, bump01);
        blendPixel(cx + cos(a) * t + 0.5, cy + sin(a) * t, rgb, alpha * 0.7, rough01, bump01);
      }
    }
  }

  function drawUrn(cx, cy, radius, rgb, alpha = 0.88, rough01 = 0.28, bump01 = 0.34) {
    const r = Math.max(5, Math.round(radius));
    // Classical neoclassical urn: pedestal foot, swollen belly, slim neck, flared lip, flame finial.
    fillRect(cx - r * 0.45, cy + r * 0.68, r * 0.9, 2.5, rgb, alpha, rough01, bump01);
    fillRect(cx - r * 0.16, cy + r * 0.42, r * 0.32, r * 0.28, rgb, alpha, rough01, bump01);
    for (let dy = -Math.round(r * 0.35); dy <= Math.round(r * 0.42); dy++) {
      const u = (dy + r * 0.35) / (r * 0.77);
      const halfW = r * (0.22 + 0.44 * sin(pi * clamp(u, 0, 1)));
      fillRect(cx - halfW, cy + dy, halfW * 2, 1.4, rgb, alpha, rough01, bump01);
    }
    fillRect(cx - r * 0.38, cy - r * 0.52, r * 0.76, 2.5, rgb, alpha, rough01, bump01);
    drawDisc(cx, cy - r * 0.75, r * 0.18, rgb, alpha, rough01, bump01);
  }

  function drawFleurDeLis(cx, cy, radius, rgb, alpha = 0.88, rough01 = 0.28, bump01 = 0.34) {
    const r = Math.max(5, Math.round(radius));
    // Central spearhead petal + flanking arched side scrolls + horizontal collar band.
    for (let dy = -r; dy <= r * 0.75; dy++) {
      const u = (dy + r) / (r * 1.75);
      const wCenter = r * 0.24 * sin(pi * clamp(u, 0, 1));
      fillRect(cx - wCenter, cy + dy, Math.max(2, wCenter * 2), 1.4, rgb, alpha, rough01, bump01);
    }
    for (const s of [-1, 1]) {
      for (let t = 0; t <= 12; t++) {
        const u = t / 12;
        const px = cx + s * (r * 0.25 + sin(pi * u) * r * 0.52);
        const py = cy - r * 0.45 + u * r * 0.85;
        drawDisc(px, py, Math.max(1.2, r * 0.12), rgb, alpha * 0.92, rough01, bump01);
      }
    }
    fillRect(cx - r * 0.45, cy + r * 0.22, r * 0.9, 2.5, rgb, alpha, rough01, bump01);
  }

  function drawCornerSprigs(x0, y0, rw, rh, rgb, alpha = 0.85, rough01 = 0.28, bump01 = 0.35) {
    const s = Math.min(rw, rh) * 0.22;
    drawStrokeRect(x0, y0, rw, rh, 1.5, rgb, alpha * 0.75, rough01, bump01);
    const corners = [
      [x0 + 5, y0 + 5, 1, 1],
      [x0 + rw - 5, y0 + 5, -1, 1],
      [x0 + 5, y0 + rh - 5, 1, -1],
      [x0 + rw - 5, y0 + rh - 5, -1, -1],
    ];
    for (const [cx, cy, sx, sy] of corners) {
      fillRect(sx > 0 ? cx : cx - s, cy, s, 2, rgb, alpha, rough01, bump01);
      fillRect(cx, sy > 0 ? cy : cy - s, 2, s, rgb, alpha, rough01, bump01);
      drawDisc(cx + sx * s * 0.45, cy + sy * s * 0.45, 2.2, rgb, alpha, rough01, bump01);
    }
  }

  function drawText(text, cx, cy, {
    scaleX = 2,
    scaleY = 2,
    color = [212, 178, 102],
    alpha = 0.94,
    rough01 = 0.26,
    bump01 = 0.36,
    letterSpacing = 2,
    rotated = false,
    seed = 7,
    wear = 0.15,
  } = {}) {
    const str = String(text || '').trim();
    if (!str) return;
    const gw = 7;
    const gh = 9;
    const charW = gw * scaleX;
    const charH = gh * scaleY;
    const step = charW + letterSpacing * scaleX;
    const totalLen = str.length * step - letterSpacing * scaleX;

    for (let ci = 0; ci < str.length; ci++) {
      const ch = str[ci];
      if (ch === ' ') continue;
      const isLower = ch >= 'a' && ch <= 'z';
      const glyph = glyphFor(ch);
      const smallScaleY = isLower ? Math.max(1, scaleY * 0.82) : scaleY;
      const yDrop = (gh * scaleY - gh * smallScaleY);

      for (let gy = 0; gy < gh; gy++) {
        const rowStr = glyph[gy];
        for (let gx = 0; gx < gw; gx++) {
          if (rowStr[gx] !== '#') continue;
          const localX = -totalLen * 0.5 + ci * step + gx * scaleX;
          const localY = -charH * 0.5 + yDrop + gy * smallScaleY;
          const sxEnd = Math.max(1, Math.ceil(scaleX));
          const syEnd = Math.max(1, Math.ceil(smallScaleY));
          for (let py = 0; py < syEnd; py++) {
            for (let px = 0; px < sxEnd; px++) {
              const ox = localX + px;
              const oy = localY + py;
              const tx = rotated ? cx - oy : cx + ox;
              const ty = rotated ? cy + ox : cy + oy;
              const rub = 1 - wear * 0.32 * hash2(Math.round(tx), Math.round(ty), seed + ci * 13);
              blendPixel(tx, ty, color, alpha * rub, rough01, bump01);
            }
          }
        }
      }
    }
  }

  return {
    blendPixel,
    fillRect,
    drawStrokeRect,
    drawDisc,
    drawRosette,
    drawStarburst,
    drawUrn,
    drawFleurDeLis,
    drawCornerSprigs,
    drawText,
  };
}

function wrapTitleLines(title, maxCharsPerLine, maxLines = 3) {
  const words = String(title || 'HISTORIA').trim().split(/\s+/).filter(Boolean);
  const lines = [];
  let current = '';
  for (const w of words) {
    if (!current) {
      current = w.slice(0, Math.max(maxCharsPerLine, 13));
    } else if (current.length + 1 + w.length <= maxCharsPerLine) {
      current += ` ${w}`;
    } else {
      lines.push(current);
      current = w.slice(0, Math.max(maxCharsPerLine, 13));
      if (lines.length >= maxLines - 1) break;
    }
  }
  if (current && lines.length < maxLines) lines.push(current);
  return lines.length ? lines : ['OPERA'];
}

/**
 * Computes exact normalized vertical positions `[0..1]` for raised bands on a spine
 * so 3D cords and 2D compartment tooling/labels align with zero collision!
 */
export function computeBandPositions(bands) {
  if (!bands || bands <= 0) return [];
  const out = [];
  // Traditional bookbinding places the bottom tail compartment slightly taller than upper panels.
  const topFrac = 0.14;
  const botFrac = 0.81;
  for (let i = 0; i < bands; i++) {
    out.push(bands === 1 ? 0.5 : lerp(topFrac, botFrac, i / (bands - 1)));
  }
  return out;
}

/**
 * Generates a high-craft procedural book spine PBR texture set (`map`, `roughnessMap`, `bumpMap`)
 * driven by one of 14 historically authentic spine decoration grammars (`SPINE_GRAMMARS`).
 */
export function createBookSpineTexture(opts = {}) {
  const {
    title = 'DE NATURA RERUM',
    author = 'A. CLARKE',
    volume = '',
    grammar = 'gilt_extra_rosette',
    binding = 'tooled_leather',
    leatherFinish = 'morocco',
    clothGrain = 'buckram',
    marblingStyle = 'dutch_comb',
    baseColor = '#5B2520',
    labelColor = null,
    secondLabelColor = null,
    inkColor = '#D4AF62',
    inkStyle = 'gold',
    orientation = 'auto',
    spineWidth = 0.036,
    spineHeight = 0.24,
    bands = 5,
    wear = 0.28,
    seed = 701,
    width = 256,
    height = 512,
  } = opts;

  const safeGrammar = SPINE_GRAMMARS[grammar] ? grammar : 'gilt_extra_rosette';
  const isHorizontal = orientation === 'horizontal'
    || (orientation === 'auto' && spineWidth >= 0.028);
  const hSeed = hashSeed(seed, 73) & 0x7fff;

  const key = `spine2:${safeGrammar}|${title}|${author}|${volume}|${binding}|${leatherFinish}|${clothGrain}|${marblingStyle}|${baseColor}|${labelColor || 'n'}|${secondLabelColor || 'n'}|${inkColor}|${inkStyle}|${isHorizontal ? 'H' : 'V'}|${bands}|${wear.toFixed(2)}|${hSeed}|${width}x${height}`;

  return cached(key, () => {
    const bufs = createPbrBuffers(width, height);
    const baseRGB = hexRGB(baseColor);
    const blindRGB = [baseRGB[0] * 0.46, baseRGB[1] * 0.46, baseRGB[2] * 0.46];
    const inkRGB = inkStyle === 'blind' ? blindRGB : hexRGB(inkColor);
    const inkRough = inkStyle === 'gold' ? 0.24 : inkStyle === 'blind' ? 0.72 : 0.80;
    const inkBump = inkStyle === 'gold' ? 0.34 : inkStyle === 'blind' ? 0.20 : 0.46;
    const bandFracs = computeBandPositions(bands);

    // 1. Paint spine base material with authentic French-groove joint shadow, headcap rub & band relief cues.
    for (let ty = 0; ty < height; ty++) {
      const sy = height - 1 - ty;
      const v = sy / height;
      const endWear = (ease(0.065, 0.0, v) + ease(0.935, 1.0, v)) * wear;
      for (let x = 0; x < width; x++) {
        const uu = x / width;
        // Authentic dark crease in the pinched French grooves (uu near 0.05..0.11 & 0.89..0.95)
        // plus subtle warm light highlight across the convex rounded back!
        const grooveL = Math.exp(-Math.pow((uu - 0.075) / 0.032, 2));
        const grooveR = Math.exp(-Math.pow((uu - 0.925) / 0.032, 2));
        const jointCrease = (grooveL + grooveR) * 0.28;
        const jointRub = (Math.exp(-Math.pow((uu - 0.12) / 0.04, 2)) + Math.exp(-Math.pow((uu - 0.88) / 0.04, 2))) * wear * 0.18;
        const curveLight = 0.94 + 0.09 * sin(pi * uu);

        let grain = 0;
        let rough01 = 0.56;
        let bump01 = 0.5;
        let rgb = baseRGB;

        if (binding === 'tooled_leather' || binding === 'leather') {
          const m = fbm2(uu, v, 3, 6, 3, hSeed + 17);
          if (leatherFinish === 'sprinkled_calf') {
            const sp = hash2(x >> 1, ty >> 1, hSeed + 41);
            const cl = smoothNoise2(uu, v, 10, 20, hSeed + 47);
            const speck = (sp > 0.87 && cl > 0.42) ? 0.52 : 0;
            rgb = mixRGB(baseRGB, [24, 17, 12], speck);
            grain = (m - 0.5) * 0.14;
            rough01 = 0.42 + (0.5 - m) * 0.12;
            bump01 = 0.48 + (m - 0.5) * 0.14;
          } else if (leatherFinish === 'pigskin') {
            const p = smoothNoise2(uu, v, 20, 40, hSeed + 11);
            const pore = ease(0.86, 0.98, smoothNoise2(uu, v, 44, 88, hSeed + 29));
            grain = (m - 0.5) * 0.12 + (p - 0.5) * 0.07 - pore * 0.14;
            rough01 = 0.64 + (0.5 - m) * 0.12;
            bump01 = 0.50 - pore * 0.22;
          } else if (leatherFinish === 'blind_calf') {
            grain = (m - 0.5) * 0.16 + (smoothNoise2(uu, v, 28, 56, hSeed + 9) - 0.5) * 0.06;
            rough01 = 0.44 + (0.5 - m) * 0.14;
            bump01 = 0.48 + grain * 0.4;
          } else {
            const p = smoothNoise2(uu, v, 24, 48, hSeed + 5);
            grain = (p - 0.5) * 0.14 + (m - 0.5) * 0.13;
            rough01 = 0.46 + (0.5 - p) * 0.15;
            bump01 = 0.44 + p * 0.30;
          }
        } else if (binding === 'aged_vellum' || binding === 'vellum') {
          const m = fbm2(uu, v, 3, 6, 3, hSeed + 23);
          const fox = ease(0.75, 0.96, fbm2(uu, v, 6, 12, 2, hSeed + 31)) * (0.18 + wear * 0.38);
          rgb = mixRGB(baseRGB, [148, 122, 86], clamp(fox * 0.52 + endWear * 0.45, 0, 0.7));
          grain = (m - 0.5) * 0.11;
          rough01 = 0.60 + (0.5 - m) * 0.12;
          bump01 = 0.50 + (m - 0.5) * 0.14;
        } else if (binding === 'paper_boards') {
          const laid = (0.5 + 0.5 * sin(tau * v * 72)) * 0.03;
          const fib = (fbm2(uu, v, 4, 8, 2, hSeed + 29) - 0.5) * 0.10;
          grain = fib - laid;
          rough01 = 0.86;
          bump01 = 0.50 + fib * 0.4;
        } else if (binding === 'bookcloth' || binding === 'buckram') {
          const rib = clothGrain === 'ribbed'
            ? (0.5 + 0.5 * sin(tau * uu * 48)) * 0.10 - 0.05
            : clothGrain === 'diaper'
              ? (((Math.floor(uu * 28) + Math.floor(v * 56)) & 1) ? 0.05 : -0.05)
              : (((x >> 1) + (ty >> 1)) & 1 ? 0.045 : -0.045);
          grain = rib + (smoothNoise2(uu, v, 18, 4, hSeed + 37) - 0.5) * 0.06;
          rough01 = 0.80 - rib * 0.5;
          bump01 = 0.50 + rib * 2.0;
        } else {
          const fine = (smoothNoise2(uu, v, 30, 60, hSeed + 41) - 0.5) * 0.07;
          grain = fine;
          rough01 = 0.70;
          bump01 = 0.50 + fine;
        }

        // Raised-band subtle darkening at cord base + authentic suede-rubbing on cord crest!
        let bandAo = 0;
        let bandCrestRub = 0;
        for (let bi = 0; bi < bandFracs.length; bi++) {
          const d = Math.abs(v - bandFracs[bi]);
          if (d < 0.009) bandCrestRub = Math.max(bandCrestRub, (1 - d / 0.009) * wear * 0.45);
          if (d > 0.009 && d < 0.026) bandAo += Math.exp(-Math.pow((d - 0.015) / 0.006, 2)) * 0.14;
        }

        const rubTint = mixRGB(rgb, [154, 128, 94], clamp((endWear + jointRub + bandCrestRub) * 0.45, 0, 0.44));
        const mul = clamp(curveLight + grain - jointCrease - bandAo, 0.46, 1.18);
        writePbrTexel(
          bufs,
          (ty * width + x) * 4,
          rubTint[0] * mul,
          rubTint[1] * mul,
          rubTint[2] * mul,
          clamp(rough01 + endWear * 0.16, 0.22, 0.94),
          clamp(bump01 - jointCrease * 0.6, 0.08, 0.92),
        );
      }
    }

    const paint = createCanvasPainter(width, height, bufs);
    const padX = Math.round(width * 0.14);
    const innerW = width - padX * 2;

    // Helper: compartment vertical spans between bands `[yTop, yBot]` in screen px.
    const comps = [];
    if (bandFracs.length >= 2) {
      let prev = 0.035;
      for (let i = 0; i < bandFracs.length; i++) {
        comps.push([Math.round(prev * height), Math.round((bandFracs[i] - 0.018) * height)]);
        prev = bandFracs[i] + 0.018;
      }
      comps.push([Math.round(prev * height), Math.round(0.955 * height)]);
    }

    const drawTitleInBox = (bx, by, bw, bh, colorRGB, rough, bump, maxLines = 3) => {
      const lines = wrapTitleLines(title, 10, maxLines);
      const maxLen = Math.max(...lines.map((l) => l.length));
      const sx = clamp((bw - 14) / Math.max(1, maxLen * 8.4), 0.95, 2.35);
      const sy = clamp((bh - 14) / Math.max(1, lines.length * 10.8), 1.15, 2.55);
      const pitch = Math.round(10.5 * sy);
      const startY = by + bh * 0.5 - ((lines.length - 1) * pitch) * 0.5;
      for (let li = 0; li < lines.length; li++) {
        paint.drawText(lines[li], bx + bw * 0.5, startY + li * pitch, {
          scaleX: sx,
          scaleY: sy,
          color: colorRGB,
          alpha: 0.95,
          rough01: rough,
          bump01: bump,
          letterSpacing: 1.35,
          rotated: false,
          seed: hSeed + li * 19,
          wear,
        });
      }
    };

    // 2. Render grammar-specific historical spine decoration!
    if (safeGrammar === 'medieval_blind_plain') {
      // Strictly pre-1620: heavy blind fillets flanking cords, subtle blind cross-stamps, NO gold labels!
      for (const bf of bandFracs) {
        const by = Math.round(bf * height);
        paint.fillRect(padX, by - 9, innerW, 2.5, blindRGB, 0.80, 0.72, 0.24);
        paint.fillRect(padX, by + 7, innerW, 2.5, blindRGB, 0.80, 0.72, 0.24);
      }
      for (let ci = 1; ci < comps.length - 1; ci++) {
        const [y0, y1] = comps[ci];
        const cy = (y0 + y1) * 0.5;
        paint.drawStrokeRect(padX + 8, y0 + 8, innerW - 16, Math.max(10, y1 - y0 - 16), 2, blindRGB, 0.62, 0.74, 0.25);
        paint.drawDisc(width * 0.5, cy, 4, blindRGB, 0.58, 0.74, 0.26);
      }
      // Subtle handwritten archival shelfmark near tail on ~40% of incunabula.
      if (volume && (hSeed % 5) < 2) {
        paint.drawText(String(volume).toUpperCase(), width * 0.5, Math.round(height * 0.88), {
          scaleX: 1.7, scaleY: 1.9, color: [52, 40, 30], alpha: 0.58, rough01: 0.82, bump01: 0.48, seed: hSeed + 33, wear: wear + 0.2,
        });
      }
    } else if (safeGrammar === 'limp_vellum_ink') {
      // Renaissance limp vellum: quiet hand-inked dark sepia title near upper third, NO gold boxes!
      const sepia = [48, 36, 26];
      if (isHorizontal) {
        drawTitleInBox(padX + 4, Math.round(height * 0.16), innerW - 8, Math.round(height * 0.20), sepia, 0.84, 0.48, 3);
        if (author && (hSeed % 3) !== 0) {
          paint.drawText(String(author).slice(0, 11), width * 0.5, Math.round(height * 0.41), {
            scaleX: 1.25, scaleY: 1.45, color: sepia, alpha: 0.72, rough01: 0.84, bump01: 0.48, seed: hSeed + 61, wear,
          });
        }
        if (volume) {
          paint.drawText(String(volume).toUpperCase(), width * 0.5, Math.round(height * 0.82), {
            scaleX: 1.8, scaleY: 2.0, color: sepia, alpha: 0.75, rough01: 0.84, bump01: 0.48, seed: hSeed + 89, wear,
          });
        }
      } else {
        const cleanTitle = String(title).trim().slice(0, 22);
        paint.drawText(cleanTitle, width * 0.5, Math.round(height * 0.46), {
          scaleX: clamp((height * 0.58) / Math.max(1, cleanTitle.length * 8.6), 1.3, 2.3),
          scaleY: clamp((innerW * 0.46) / 9, 2.0, 4.8),
          color: sepia, alpha: 0.80, rough01: 0.84, bump01: 0.48, rotated: true, seed: hSeed + 51, wear,
        });
      }
    } else if (safeGrammar === 'scholar_blind_unlabelled') {
      // Quiet 17th–18th c. blind-tooled / sprinkled scholar calf: raised bands + blind double fillets ONLY!
      for (const bf of bandFracs) {
        const by = Math.round(bf * height);
        paint.fillRect(padX, by - 8, innerW, 2, blindRGB, 0.78, 0.68, 0.25);
        paint.fillRect(padX, by + 6, innerW, 2, blindRGB, 0.78, 0.68, 0.25);
      }
      paint.fillRect(padX, Math.round(height * 0.05), innerW, 2.5, blindRGB, 0.72, 0.68, 0.26);
      paint.fillRect(padX, Math.round(height * 0.94), innerW, 2.5, blindRGB, 0.72, 0.68, 0.26);
    } else if (safeGrammar === 'scholar_single_skiver') {
      // Blind-tooled calf with ONE weathered contrasting morocco title skiver tucked cleanly in compartment 2!
      for (const bf of bandFracs) {
        const by = Math.round(bf * height);
        paint.fillRect(padX, by - 8, innerW, 2, blindRGB, 0.76, 0.68, 0.25);
        paint.fillRect(padX, by + 6, innerW, 2, blindRGB, 0.76, 0.68, 0.25);
      }
      const [cY0, cY1] = comps[1] || [Math.round(height * 0.16), Math.round(height * 0.31)];
      const skiverRGB = hexRGB(labelColor || '#5B1F1B');
      const pY = cY0 + 3;
      const pH = Math.max(26, cY1 - cY0 - 6);
      paint.fillRect(padX + 2, pY, innerW - 4, pH, skiverRGB, 0.94, 0.48, 0.56);
      paint.drawStrokeRect(padX + 5, pY + 3, innerW - 10, pH - 6, 1.8, inkRGB, 0.85, 0.28, 0.36);
      drawTitleInBox(padX + 8, pY + 4, innerW - 16, pH - 8, inkRGB, 0.26, 0.36, 2);
      if (volume && comps[2]) {
        const [v0, v1] = comps[2];
        paint.drawText(String(volume).toUpperCase(), width * 0.5, (v0 + v1) * 0.5, {
          scaleX: 1.9, scaleY: 2.1, color: inkRGB, alpha: 0.85, rough01: 0.28, bump01: 0.36, seed: hSeed + 99, wear,
        });
      }
    } else if (
      safeGrammar === 'gilt_extra_rosette'
      || safeGrammar === 'gilt_extra_seme'
      || safeGrammar === 'gilt_extra_fleur'
      || safeGrammar === 'gilt_extra_starburst'
      || safeGrammar === 'gilt_extra_urn'
      || safeGrammar === 'gilt_extra_sprigs'
    ) {
      // 17th–19th c. compartmented gilt-extra morocco/calf with genuinely diverse historical stamps!
      paint.fillRect(padX, Math.round(height * 0.048), innerW, 3, inkRGB, 0.86, inkRough, inkBump);
      paint.fillRect(padX, Math.round(height * 0.946), innerW, 3, inkRGB, 0.86, inkRough, inkBump);
      for (const bf of bandFracs) {
        const by = Math.round(bf * height);
        paint.fillRect(padX + 2, by - 7, innerW - 4, 2, inkRGB, 0.78, inkRough, inkBump);
        paint.fillRect(padX + 2, by + 6, innerW - 4, 2, inkRGB, 0.78, inkRough, inkBump);
        if (safeGrammar === 'gilt_extra_seme' || safeGrammar === 'gilt_extra_rosette') {
          // Authentic gilt foliate/dotted pallet hatching right across the cord crest (British Library G8907).
          for (let hx = padX + 8; hx < width - padX - 8; hx += 10) {
            paint.drawDisc(hx, by, 1.8, inkRGB, 0.72, inkRough, inkBump);
          }
        }
      }

      // Title compartment (compartment 2) — wall-to-wall skiver or direct-stamped calf.
      const [t0, t1] = comps[1] || [Math.round(height * 0.16), Math.round(height * 0.31)];
      const pY = t0 + 2;
      const pH = Math.max(28, t1 - t0 - 4);
      if (labelColor && safeGrammar !== 'gilt_extra_seme') {
        paint.fillRect(padX - 4, pY, innerW + 8, pH, hexRGB(labelColor), 0.94, 0.45, 0.56);
        paint.drawStrokeRect(padX + 1, pY + 3, innerW - 2, pH - 6, 1.8, inkRGB, 0.88, inkRough, inkBump);
      } else {
        paint.drawStrokeRect(padX + 2, pY + 2, innerW - 4, pH - 4, 1.6, inkRGB, 0.76, inkRough, inkBump);
      }
      drawTitleInBox(padX + 6, pY + 4, innerW - 12, pH - 8, inkRGB, inkRough, inkBump, 2);

      // Optional second contrasting morocco skiver for author/volume (especially in gilt_extra_fleur).
      const hasSecondSkiver = Boolean(secondLabelColor) || (safeGrammar === 'gilt_extra_fleur' && (volume || author));
      const volCompIdx = comps.length >= 5 ? 3 : 2;

      for (let ci = 0; ci < comps.length; ci++) {
        if (ci === 1) continue;
        const [y0, y1] = comps[ci];
        const ch = y1 - y0;
        if (ch < 22) continue;
        const cy = (y0 + y1) * 0.5;
        const stampR = Math.min(innerW * 0.24, ch * 0.31);

        if (ci === volCompIdx && (volume || (hasSecondSkiver && author)) && safeGrammar !== 'gilt_extra_seme') {
          if (hasSecondSkiver) {
            const sk2 = hexRGB(secondLabelColor || (labelColor ? '#212F29' : '#64241E'));
            paint.fillRect(padX - 2, y0 + 3, innerW + 4, ch - 6, sk2, 0.94, 0.45, 0.57);
            paint.drawStrokeRect(padX + 3, y0 + 6, innerW - 6, ch - 12, 1.6, inkRGB, 0.86, inkRough, inkBump);
          }
          const txt = volume ? `VOL. ${String(volume).toUpperCase()}` : String(author).slice(0, 10);
          paint.drawText(txt, width * 0.5, cy, {
            scaleX: clamp((innerW - 22) / Math.max(1, txt.length * 8.4), 1.1, 2.0),
            scaleY: 1.9,
            color: inkRGB,
            alpha: 0.94,
            rough01: inkRough,
            bump01: inkBump,
            seed: hSeed + 123,
            wear,
          });
        } else if (ci === 0 || ci === comps.length - 1 || ci >= 2) {
          if (safeGrammar === 'gilt_extra_seme') {
            // Repeating diapered semé of tiny fleurs-de-lis inside double-ruled compartment!
            paint.drawStrokeRect(padX + 3, y0 + 4, innerW - 6, ch - 8, 1.6, inkRGB, 0.78, inkRough, inkBump);
            const rows = Math.max(2, Math.round(ch / 22));
            for (let r = 0; r < rows; r++) {
              const fy = y0 + 14 + (r / Math.max(1, rows - 1)) * Math.max(4, ch - 28);
              const cols = (r % 2 === 0) ? 3 : 2;
              for (let c = 0; c < cols; c++) {
                const fx = padX + 24 + ((c + (cols === 2 ? 0.5 : 0)) / 2) * (innerW - 48);
                paint.drawFleurDeLis(fx, fy, 6, inkRGB, 0.84, inkRough, inkBump);
              }
            }
          } else if (safeGrammar === 'gilt_extra_rosette') {
            paint.drawCornerSprigs(padX + 4, y0 + 4, innerW - 8, ch - 8, inkRGB, 0.65, inkRough, inkBump);
            paint.drawRosette(width * 0.5, cy, stampR, inkRGB, 0.88, inkRough, inkBump);
          } else if (safeGrammar === 'gilt_extra_urn') {
            paint.drawUrn(width * 0.5, cy, stampR, inkRGB, 0.88, inkRough, inkBump);
          } else if (safeGrammar === 'gilt_extra_starburst') {
            paint.drawStarburst(width * 0.5, cy, stampR, inkRGB, 0.88, inkRough, inkBump);
          } else if (safeGrammar === 'gilt_extra_fleur') {
            paint.drawFleurDeLis(width * 0.5, cy, stampR, inkRGB, 0.88, inkRough, inkBump);
          } else {
            paint.drawCornerSprigs(padX + 5, y0 + 5, innerW - 10, ch - 10, inkRGB, 0.84, inkRough, inkBump);
          }
        }
      }
    } else if (safeGrammar === 'hollow_gilt_rules') {
      // Smooth hollow-back leather (1780–1935): crisp horizontal gilt rule pairs, clean lettering directly on leather or slim skiver!
      const ruleFracs = [0.07, 0.14, 0.34, 0.54, 0.74, 0.90, 0.93];
      for (const rf of ruleFracs) {
        const ry = Math.round(rf * height);
        paint.fillRect(padX, ry, innerW, 2.5, inkRGB, 0.86, inkRough, inkBump);
        paint.fillRect(padX, ry + 5, innerW, 1.5, inkRGB, 0.72, inkRough, inkBump);
      }
      if (isHorizontal) {
        if (labelColor) {
          paint.fillRect(padX + 2, Math.round(height * 0.16), innerW - 4, Math.round(height * 0.165), hexRGB(labelColor), 0.94, 0.45, 0.56);
        }
        drawTitleInBox(padX + 6, Math.round(height * 0.165), innerW - 12, Math.round(height * 0.155), inkRGB, inkRough, inkBump, 2);
        if (author) {
          paint.drawText(String(author).slice(0, 11), width * 0.5, Math.round(height * 0.44), {
            scaleX: 1.25, scaleY: 1.5, color: inkRGB, alpha: 0.86, rough01: inkRough, bump01: inkBump, seed: hSeed + 71, wear,
          });
        }
        if (volume) {
          paint.drawText(String(volume).toUpperCase(), width * 0.5, Math.round(height * 0.82), {
            scaleX: 2.0, scaleY: 2.2, color: inkRGB, alpha: 0.92, rough01: inkRough, bump01: inkBump, seed: hSeed + 83, wear,
          });
        }
      } else {
        const cleanTitle = String(title).trim().slice(0, 22);
        paint.drawText(cleanTitle, width * 0.5, Math.round(height * 0.48), {
          scaleX: clamp((height * 0.56) / Math.max(1, cleanTitle.length * 8.6), 1.3, 2.3),
          scaleY: clamp((innerW * 0.48) / 9, 2.0, 5.2),
          color: inkRGB, alpha: 0.94, rough01: inkRough, bump01: inkBump, rotated: true, seed: hSeed + 59, wear,
        });
      }
    } else if (safeGrammar === 'paper_ticket') {
      // Regency / Romantic 1790–1855 paper-covered boards with pasted printed cream paper spine ticket!
      const ticketRGB = [218, 206, 178];
      const inkDark = [36, 31, 27];
      const tY = Math.round(height * 0.13);
      const tH = Math.round(height * 0.21);
      paint.fillRect(padX + 4, tY, innerW - 8, tH, ticketRGB, 0.96, 0.86, 0.62);
      paint.drawStrokeRect(padX + 9, tY + 5, innerW - 18, tH - 10, 2, inkDark, 0.82, 0.85, 0.52);
      paint.drawStrokeRect(padX + 13, tY + 9, innerW - 26, tH - 18, 1, inkDark, 0.65, 0.85, 0.52);
      drawTitleInBox(padX + 15, tY + 12, innerW - 30, tH - 24, inkDark, 0.85, 0.50, 3);
      if (volume) {
        paint.drawText(String(volume).toUpperCase(), width * 0.5, tY + tH - 16, {
          scaleX: 1.4, scaleY: 1.5, color: inkDark, alpha: 0.86, rough01: 0.85, bump01: 0.50, seed: hSeed + 91, wear,
        });
      }
    } else if (safeGrammar === 'victorian_stamped_cloth') {
      // Victorian publisher's cloth (1825–1905): ornate blind-stamped bands + crisp gold-stamped spine title!
      paint.fillRect(padX, Math.round(height * 0.055), innerW, 10, blindRGB, 0.62, 0.72, 0.30);
      paint.fillRect(padX, Math.round(height * 0.085), innerW, 2.5, inkRGB, 0.88, inkRough, inkBump);
      paint.fillRect(padX, Math.round(height * 0.90), innerW, 2.5, inkRGB, 0.88, inkRough, inkBump);
      paint.fillRect(padX, Math.round(height * 0.92), innerW, 12, blindRGB, 0.62, 0.72, 0.30);

      if (isHorizontal) {
        drawTitleInBox(padX + 4, Math.round(height * 0.14), innerW - 8, Math.round(height * 0.22), inkRGB, inkRough, inkBump, 3);
        paint.fillRect(padX + 24, Math.round(height * 0.39), innerW - 48, 2.5, inkRGB, 0.82, inkRough, inkBump);
        if (author) {
          paint.drawText(String(author).slice(0, 11), width * 0.5, Math.round(height * 0.45), {
            scaleX: 1.35, scaleY: 1.6, color: inkRGB, alpha: 0.88, rough01: inkRough, bump01: inkBump, seed: hSeed + 109, wear,
          });
        }
        // Subtle Victorian publisher colophon or blind filigree near lower third (varied!).
        if ((hSeed % 2) === 0) {
          paint.drawRosette(width * 0.5, Math.round(height * 0.66), innerW * 0.16, blindRGB, 0.65, 0.72, 0.30);
        } else {
          paint.drawCornerSprigs(padX + 10, Math.round(height * 0.56), innerW - 20, Math.round(height * 0.24), blindRGB, 0.62, 0.72, 0.30);
        }
        if (volume) {
          paint.drawText(String(volume).toUpperCase(), width * 0.5, Math.round(height * 0.84), {
            scaleX: 1.9, scaleY: 2.1, color: inkRGB, alpha: 0.92, rough01: inkRough, bump01: inkBump, seed: hSeed + 113, wear,
          });
        }
      } else {
        const cleanTitle = String(title).trim().slice(0, 24);
        paint.drawText(cleanTitle, width * 0.5, Math.round(height * 0.48), {
          scaleX: clamp((height * 0.66) / Math.max(1, cleanTitle.length * 8.6), 1.35, 2.4),
          scaleY: clamp((innerW * 0.50) / 9, 2.2, 5.2),
          color: inkRGB, alpha: 0.94, rough01: inkRough, bump01: inkBump, rotated: true, seed: hSeed + 63, wear,
        });
      }
    } else if (safeGrammar === 'library_buckram') {
      // Early 20th c.+ archival buckram library binding: crisp utilitarian stamping & tail call band.
      paint.fillRect(padX, Math.round(height * 0.06), innerW, 2.5, inkRGB, 0.76, inkRough, inkBump);
      paint.fillRect(padX, Math.round(height * 0.93), innerW, 2.5, inkRGB, 0.76, inkRough, inkBump);
      if (isHorizontal) {
        drawTitleInBox(padX + 4, Math.round(height * 0.13), innerW - 8, Math.round(height * 0.22), inkRGB, inkRough, inkBump, 3);
        if (author) {
          paint.drawText(String(author).slice(0, 11), width * 0.5, Math.round(height * 0.42), {
            scaleX: 1.3, scaleY: 1.5, color: inkRGB, alpha: 0.86, rough01: inkRough, bump01: inkBump, seed: hSeed + 127, wear,
          });
        }
        const callNum = volume ? `VOL ${String(volume).toUpperCase()}` : `${1900 + (hSeed % 45)}`;
        paint.fillRect(padX + 10, Math.round(height * 0.80), innerW - 20, 2, inkRGB, 0.72, inkRough, inkBump);
        paint.drawText(callNum, width * 0.5, Math.round(height * 0.86), {
          scaleX: 1.45, scaleY: 1.7, color: inkRGB, alpha: 0.88, rough01: inkRough, bump01: inkBump, seed: hSeed + 137, wear,
        });
      } else {
        const cleanTitle = String(title).trim().slice(0, 24);
        paint.drawText(cleanTitle, width * 0.5, Math.round(height * 0.45), {
          scaleX: clamp((height * 0.64) / Math.max(1, cleanTitle.length * 8.6), 1.35, 2.4),
          scaleY: clamp((innerW * 0.50) / 9, 2.2, 5.2),
          color: inkRGB, alpha: 0.94, rough01: inkRough, bump01: inkBump, rotated: true, seed: hSeed + 67, wear,
        });
      }
    } else {
      // modern_graphic (1925+): bold color-blocked contemporary/mid-century trade edition spine!
      const bandRGB = labelColor ? hexRGB(labelColor) : mixRGB(baseRGB, [224, 214, 194], 0.16);
      paint.fillRect(0, Math.round(height * 0.08), width, Math.round(height * 0.05), bandRGB, 0.92, 0.64, 0.52);
      paint.fillRect(0, Math.round(height * 0.86), width, Math.round(height * 0.045), bandRGB, 0.92, 0.64, 0.52);
      const cleanTitle = String(title).trim().slice(0, 24);
      if (isHorizontal && cleanTitle.length <= 12) {
        drawTitleInBox(padX, Math.round(height * 0.18), innerW, Math.round(height * 0.24), inkRGB, 0.68, 0.50, 2);
      } else {
        paint.drawText(cleanTitle, width * 0.5, Math.round(height * 0.48), {
          scaleX: clamp((height * 0.62) / Math.max(1, cleanTitle.length * 8.6), 1.35, 2.45),
          scaleY: clamp((innerW * 0.52) / 9, 2.2, 5.4),
          color: inkRGB, alpha: 0.96, rough01: 0.68, bump01: 0.50, rotated: true, seed: hSeed + 79, wear: wear * 0.4,
        });
      }
      if (author) {
        paint.drawText(String(author).slice(0, 10), width * 0.5, Math.round(height * 0.82), {
          scaleX: 1.25, scaleY: 1.45, color: inkRGB, alpha: 0.86, rough01: 0.68, bump01: 0.50, seed: hSeed + 97, wear: wear * 0.4,
        });
      }
    }

    return {
      map: makeDataTex(bufs.albedo, width, height, { tile: [1, 1], srgb: true, clampEdge: true }),
      roughnessMap: makeDataTex(bufs.rough, width, height, { tile: [1, 1], srgb: false, clampEdge: true }),
      bumpMap: makeDataTex(bufs.bump, width, height, { tile: [1, 1], srgb: false, clampEdge: true }),
      bumpScale: 0.0020,
    };
  });
}

/**
 * Generates a deterministic procedural front/back book cover texture (`256 x 384`)
 * supporting leather, Cambridge panel calf, medieval blind-tooled oak/pigskin,
 * Turkish/French/Dutch marbled boards, limp vellum, Regency paper boards,
 * Victorian embossed cloth, archival buckram, and modern graphic covers.
 */
export function createBookCoverTexture(opts = {}) {
  const {
    title = '',
    author = '',
    binding = 'tooled_leather',
    coverStyle = 'auto', // 'auto' | 'medieval_blind' | 'cambridge_panel' | 'gilt_frame' | 'victorian_cloth' | 'paper_boards' | 'modern_graphic' | 'dust_jacket' | 'plain'
    leatherFinish = 'morocco',
    clothGrain = 'buckram',
    marblingStyle = 'dutch_comb',
    baseColor = '#5B2520',
    accentColor = '#C8A55C',
    palette = null,
    showTitle = false,
    showBorder = true,
    wear = 0.25,
    seed = 809,
    width = 256,
    height = 384,
  } = opts;

  const hSeed = hashSeed(seed, 89) & 0x7fff;
  const palKey = Array.isArray(palette) ? palette.join(',') : 'auto';
  const key = `cover2:${title}|${author}|${binding}|${coverStyle}|${leatherFinish}|${clothGrain}|${marblingStyle}|${baseColor}|${accentColor}|${palKey}|${showTitle ? 1 : 0}|${showBorder ? 1 : 0}|${wear.toFixed(2)}|${hSeed}|${width}x${height}`;

  return cached(key, () => {
    const texType = binding === 'marbled_paper' ? 'marbled_paper'
      : binding === 'aged_vellum' || binding === 'vellum' ? 'aged_vellum'
      : binding === 'paper_boards' ? 'paper_boards'
      : binding === 'bookcloth' || binding === 'buckram' || binding === 'modern_cloth' ? 'bookcloth'
      : 'tooled_leather';

    const baseCraft = createTextileCraftTexture(texType, {
      seed: hSeed,
      width,
      height,
      leatherFinish,
      clothGrain,
      marblingStyle,
      color: baseColor,
      accent: accentColor,
      palette,
      tile: [1, 1],
      clampEdge: true,
      wear,
    });

    const bufs = {
      albedo: new Uint8Array(baseCraft.map.image.data),
      rough: new Uint8Array(baseCraft.roughnessMap.image.data),
      bump: new Uint8Array(baseCraft.bumpMap.image.data),
    };

    // Subtle edge rub patina + optional Cambridge panel contrast darkening.
    for (let ty = 0; ty < height; ty++) {
      const v = ty / height;
      for (let x = 0; x < width; x++) {
        const u = x / width;
        const edge = Math.min(u, 1 - u, v, 1 - v);
        const edgeRub = ease(0.075, 0.0, edge) * wear;
        const idx = (ty * width + x) * 4;
        if (coverStyle === 'cambridge_panel') {
          const inOuterFrame = u < 0.18 || u > 0.82 || v < 0.14 || v > 0.86;
          const inCenterPanel = u > 0.27 && u < 0.73 && v > 0.22 && v < 0.78;
          if (!inOuterFrame && !inCenterPanel) {
            // Darker acid-sprinkled band framing the lighter central Cambridge panel.
            bufs.albedo[idx] = clampSrgb(bufs.albedo[idx] * 0.72);
            bufs.albedo[idx + 1] = clampSrgb(bufs.albedo[idx + 1] * 0.70);
            bufs.albedo[idx + 2] = clampSrgb(bufs.albedo[idx + 2] * 0.68);
          }
        }
        if (edgeRub > 0.001) {
          bufs.albedo[idx] = clampSrgb(bufs.albedo[idx] * (1 - edgeRub * 0.20) + 12 * edgeRub);
          bufs.albedo[idx + 1] = clampSrgb(bufs.albedo[idx + 1] * (1 - edgeRub * 0.22) + 10 * edgeRub);
          bufs.albedo[idx + 2] = clampSrgb(bufs.albedo[idx + 2] * (1 - edgeRub * 0.24) + 8 * edgeRub);
        }
      }
    }

    const paint = createCanvasPainter(width, height, bufs);
    const accentRGB = hexRGB(accentColor);
    const baseRGB = hexRGB(baseColor);
    const blindRGB = [baseRGB[0] * 0.50, baseRGB[1] * 0.50, baseRGB[2] * 0.50];

    if (coverStyle === 'medieval_blind') {
      // Strictly blind-tooled monastic frame + diagonal lattice lines (ZERO gold!).
      paint.drawStrokeRect(18, 22, width - 36, height - 44, 4, blindRGB, 0.82, 0.74, 0.24);
      paint.drawStrokeRect(34, 38, width - 68, height - 76, 3, blindRGB, 0.78, 0.74, 0.24);
      paint.drawRosette(width * 0.5, height * 0.5, 18, blindRGB, 0.72, 0.74, 0.26);
    } else if (coverStyle === 'cambridge_panel') {
      paint.drawStrokeRect(Math.round(width * 0.18), Math.round(height * 0.14), Math.round(width * 0.64), Math.round(height * 0.72), 2.5, blindRGB, 0.82, 0.68, 0.26);
      paint.drawStrokeRect(Math.round(width * 0.27), Math.round(height * 0.22), Math.round(width * 0.46), Math.round(height * 0.56), 2.5, blindRGB, 0.82, 0.68, 0.26);
    } else if (coverStyle === 'victorian_cloth') {
      paint.drawCornerSprigs(16, 18, width - 32, height - 36, blindRGB, 0.82, 0.72, 0.28);
      paint.drawStrokeRect(26, 28, width - 52, height - 56, 2, blindRGB, 0.72, 0.72, 0.30);
    } else if (coverStyle === 'dust_jacket') {
      const bandRGB = hexRGB(accentColor);
      paint.fillRect(0, Math.round(height * 0.14), width, Math.round(height * 0.36), bandRGB, 0.88, 0.62, 0.52);
      paint.fillRect(24, Math.round(height * 0.56), width - 48, 3, bandRGB, 0.90, 0.64, 0.52);
    } else if (showBorder && texType !== 'marbled_paper' && texType !== 'paper_boards' && coverStyle !== 'plain') {
      const isGilt = coverStyle === 'gilt_frame' || (coverStyle === 'auto' && binding === 'tooled_leather');
      const ruleRGB = binding === 'aged_vellum' ? [68, 54, 40] : isGilt ? accentRGB : blindRGB;
      const ruleRough = isGilt ? 0.28 : 0.72;
      paint.drawStrokeRect(16, 18, width - 32, height - 36, 2.5, ruleRGB, 0.78, ruleRough, 0.34);
      paint.drawStrokeRect(24, 26, width - 48, height - 52, 1.5, ruleRGB, 0.60, ruleRough, 0.38);
      if (isGilt) {
        paint.drawCornerSprigs(24, 26, width - 48, height - 52, accentRGB, 0.76, 0.28, 0.34);
      }
    }

    if (showTitle && title) {
      const lines = wrapTitleLines(title, 12, 3);
      const isModern = binding === 'modern_cloth' || coverStyle === 'modern_graphic' || coverStyle === 'dust_jacket';
      const inkRGB = coverStyle === 'dust_jacket'
        ? [28, 24, 21]
        : binding === 'aged_vellum' ? [48, 36, 26] : accentRGB;
      const inkRough = isModern ? 0.68 : 0.28;
      if (isModern && coverStyle !== 'dust_jacket') {
        paint.fillRect(28, Math.round(height * 0.21), width - 56, 3, inkRGB, 0.9, inkRough, 0.45);
        paint.fillRect(28, Math.round(height * 0.46), width - 56, 3, inkRGB, 0.9, inkRough, 0.45);
      }
      const lineH = 26;
      const startY = Math.round(height * 0.32) - ((lines.length - 1) * lineH) * 0.5;
      for (let i = 0; i < lines.length; i++) {
        paint.drawText(lines[i], width * 0.5, startY + i * lineH, {
          scaleX: 2.0,
          scaleY: 2.2,
          color: inkRGB,
          alpha: 0.94,
          rough01: inkRough,
          bump01: 0.36,
          letterSpacing: 1.5,
          seed: hSeed + i * 29,
          wear: wear * 0.5,
        });
      }
      if (author) {
        paint.drawText(String(author).slice(0, 16), width * 0.5, Math.round(height * 0.76), {
          scaleX: 1.35,
          scaleY: 1.5,
          color: coverStyle === 'dust_jacket' ? accentRGB : inkRGB,
          alpha: 0.84,
          rough01: inkRough,
          bump01: 0.40,
          letterSpacing: 1.5,
          seed: hSeed + 173,
          wear: wear * 0.5,
        });
      }
    }

    return {
      map: makeDataTex(bufs.albedo, width, height, { tile: [1, 1], srgb: true, clampEdge: true }),
      roughnessMap: makeDataTex(bufs.rough, width, height, { tile: [1, 1], srgb: false, clampEdge: true }),
      bumpMap: makeDataTex(bufs.bump, width, height, { tile: [1, 1], srgb: false, clampEdge: true }),
      bumpScale: baseCraft.bumpScale,
      registry: baseCraft.registry,
    };
  });
}
