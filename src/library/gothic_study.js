/**
 * NEngine Gothic Study Architecture & Furnishings Catalog (1:1 Metres)
 *
 * Six reusable 19th-century Gothic Revival architectural assemblies and study props:
 *   - `createGothicCasementWindow`: Pointed-arch lancet/tracery leaded-glass window with
 *     deep carved stone embrasure, wind-coupled velvet draperies (`setWind(t, airAt)`), and
 *     optional swaying bare exterior autumn branches.
 *   - `createGothicBookcase`: Carved dark walnut Gothic Revival bookcase with pointed-arch
 *     crown mouldings, 5–6 shelves packed with deterministically seeded leather-bound folios
 *     (material-batched for low draw calls), and named shelf surface anchors.
 *   - `createGothicFireplace`: Carved dark stone/slate Tudor-pointed-arch hearth mantel with
 *     wrought-iron andirons, charred split logs, ember/flame bed hooks, and mantel surface anchors.
 *   - `createWaxSealKit`: Brass signet stamp (grip-tagged), scarlet sealing-wax stick, melted
 *     wax seal boss, and folded sealed parchment letter.
 *   - `createDrippingChamberstick`: Tarnished brass saucer candlestick with ring handle (grip-tagged),
 *     tapered beeswax candle with sculpted frozen wax drips, charred wick, and live `flame` anchor
 *     compatible with `createFlameBody` / physical `beeswax_candle` emitters.
 *   - `createLooseFloorboard`: Slightly proud/ajar aged dark oak floorboard plank (`setLift(u)`)
 *     over a recessed dark cavity with a controllable under-floor crimson-amber glow (`setPulse(v)`).
 */

import * as T from '../core/three.js';
import { clamp, ease, hash01, hash2, lerp, smoothNoise2 } from '../core/math.js';
import { tagEmitter } from '../core/emitter_tags.js';
import { airVelocity } from '../kinematics/wind_field.js';
import { tagFurniture, tagProp, tagSurface } from '../validation/spatial_tags.js';
import { expose, gripAnchor, markDynamic, seat, solidBox, solidSpan, uid } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants, designRow } from './physical.js';
import { bar, barProfile, circlePath, clipLine, fuse, moulding, openingPath, openingTop, plate } from './joinery.js';
import { recommendedTimes, restOf } from './openings.js';
import { createDrape } from './drapery.js';
import { createFlameBody } from './fire_elements.js';
import { beadGeometry, finish, sweepGeometry, turnedGeometry } from './vessels/forms.js';

const PI = Math.PI;
const TAU = PI * 2;
const { sin, cos } = Math;

// ── Deterministic Procedural Surface Textures (Zero External Assets) ─────────

const GOTHIC_TEX_CACHE = new Map();

function parseHexRGB(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function makeDataTex(data, N, { srgb = true, repeat = [1, 1] } = {}) {
  const tex = new T.DataTexture(data, N, N, T.RGBAFormat);
  if (srgb) tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.RepeatWrapping;
  tex.repeat.set(repeat[0], repeat[1]);
  tex.needsUpdate = true;
  return tex;
}

function createWoodGrainTexture(baseHex, darkHex, seed = 601, repeat = [1.4, 2.0], contrast = 1.0) {
  const key = `wood:${baseHex}|${darkHex}|${seed}|${repeat.join(',')}|${contrast}`;
  if (GOTHIC_TEX_CACHE.has(key)) return GOTHIC_TEX_CACHE.get(key);
  const base = parseHexRGB(baseHex);
  const dark = parseHexRGB(darkHex);
  const N = 128;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const warp = (smoothNoise2(u, v, 3, 2, seed) - 0.5) * 2.4 + (smoothNoise2(u, v, 9, 4, seed + 7) - 0.5) * 0.7;
      const ring = 0.5 + 0.5 * sin((v * 13 + warp * 4.4) * TAU);
      const grain = Math.pow(ring, 1.75);
      const fiber = (smoothNoise2(u, v, 5, 34, seed + 13) - 0.5) * 16 * contrast;
      const wear = (smoothNoise2(u, v, 4, 4, seed + 23) - 0.5) * 10 * contrast;
      const pore = (hash2(x, y >> 1, seed + 31) - 0.5) * 6 * contrast;
      const mix = clamp(grain * 0.62 * contrast, 0, 0.84);
      const off = (y * N + x) * 4;
      data[off] = Math.round(clamp(lerp(base[0], dark[0], mix) + fiber + wear + pore, 6, 232));
      data[off + 1] = Math.round(clamp(lerp(base[1], dark[1], mix) + fiber * 0.88 + wear * 0.9 + pore, 5, 232));
      data[off + 2] = Math.round(clamp(lerp(base[2], dark[2], mix) + fiber * 0.76 + wear * 0.8 + pore, 5, 232));
      data[off + 3] = 255;
    }
  }
  const tex = makeDataTex(data, N, { srgb: true, repeat });
  GOTHIC_TEX_CACHE.set(key, tex);
  return tex;
}

function createAshlarStoneTexture(baseHex, mortarHex, seed = 641, repeat = [1.8, 1.8]) {
  const key = `stone:${baseHex}|${mortarHex}|${seed}|${repeat.join(',')}`;
  if (GOTHIC_TEX_CACHE.has(key)) return GOTHIC_TEX_CACHE.get(key);
  const base = parseHexRGB(baseHex);
  const mortar = parseHexRGB(mortarHex);
  const N = 128;
  const col = new Uint8Array(N * N * 4);
  const rgh = new Uint8Array(N * N * 4);
  const courses = 6;
  const blocks = 3;
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const row = Math.floor(v * courses);
      const rv = (v * courses) % 1;
      const shift = (row % 2) * 0.5;
      const bu = ((u * blocks + shift) % 1 + 1) % 1;
      const blockId = Math.floor(u * blocks + shift);
      const blockTone = (hash2(blockId, row, seed) - 0.5) * 14;
      const mortarMask = rv < 0.055 || bu < 0.032 ? 1 : 0;
      const micro = (smoothNoise2(u, v, 14, 14, seed + 5) - 0.5) * 14 + (smoothNoise2(u, v, 5, 5, seed + 11) - 0.5) * 11;
      const speckle = (hash2(x, y, seed + 17) - 0.5) * 7;
      const off = (y * N + x) * 4;
      if (mortarMask) {
        col[off] = Math.round(clamp(mortar[0] + speckle * 0.5, 4, 220));
        col[off + 1] = Math.round(clamp(mortar[1] + speckle * 0.5, 4, 220));
        col[off + 2] = Math.round(clamp(mortar[2] + speckle * 0.5, 4, 220));
        const r = Math.round(0.95 * 255);
        rgh[off] = r; rgh[off + 1] = r; rgh[off + 2] = r;
      } else {
        col[off] = Math.round(clamp(base[0] + blockTone + micro + speckle, 8, 225));
        col[off + 1] = Math.round(clamp(base[1] + blockTone + micro + speckle, 8, 225));
        col[off + 2] = Math.round(clamp(base[2] + blockTone + micro * 1.05 + speckle, 8, 225));
        const r = Math.round(clamp(0.76 + (smoothNoise2(u, v, 9, 9, seed + 23) - 0.5) * 0.22, 0.58, 0.96) * 255);
        rgh[off] = r; rgh[off + 1] = r; rgh[off + 2] = r;
      }
      col[off + 3] = 255;
      rgh[off + 3] = 255;
    }
  }
  const out = {
    map: makeDataTex(col, N, { srgb: true, repeat }),
    roughnessMap: makeDataTex(rgh, N, { srgb: false, repeat }),
  };
  GOTHIC_TEX_CACHE.set(key, out);
  return out;
}

function createVelvetNapTexture(baseHex, shadowHex, seed = 677) {
  const key = `velvet:${baseHex}|${shadowHex}|${seed}`;
  if (GOTHIC_TEX_CACHE.has(key)) return GOTHIC_TEX_CACHE.get(key);
  const base = parseHexRGB(baseHex);
  const dark = parseHexRGB(shadowHex);
  const N = 128;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      // Tactile crushed velvet pile nap + fine twill micro-weave.
      const nap = smoothNoise2(u, v, 6, 12, seed) * 0.65 + smoothNoise2(u, v, 18, 24, seed + 7) * 0.35;
      const weave = ((x + y) & 1) ? 3.5 : -3.5;
      const fine = (hash2(x, y, seed + 13) - 0.5) * 6;
      const mix = clamp((nap - 0.22) * 1.15, 0, 0.85);
      const off = (y * N + x) * 4;
      data[off] = Math.round(clamp(lerp(dark[0], base[0], mix) + weave + fine, 6, 220));
      data[off + 1] = Math.round(clamp(lerp(dark[1], base[1], mix) + weave * 0.6 + fine * 0.6, 4, 200));
      data[off + 2] = Math.round(clamp(lerp(dark[2], base[2], mix) + weave * 0.6 + fine * 0.6, 4, 200));
      data[off + 3] = 255;
    }
  }
  const tex = makeDataTex(data, N, { srgb: true, repeat: [2.2, 3.0] });
  GOTHIC_TEX_CACHE.set(key, tex);
  return tex;
}

function createTarnishedBrassTexture(seed = 701) {
  const key = `brass:${seed}`;
  if (GOTHIC_TEX_CACHE.has(key)) return GOTHIC_TEX_CACHE.get(key);
  const N = 128;
  const col = new Uint8Array(N * N * 4);
  const rgh = new Uint8Array(N * N * 4);
  const bright = [190, 150, 78];
  const tarnish = [104, 78, 38];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const mottle = smoothNoise2(u, v, 5, 5, seed) * 0.62 + smoothNoise2(u, v, 15, 15, seed + 7) * 0.38;
      const latheLine = (smoothNoise2(u, v, 2, 30, seed + 13) - 0.5) * 14;
      const t = clamp((mottle - 0.26) * 1.18, 0, 0.86);
      const off = (y * N + x) * 4;
      col[off] = Math.round(clamp(lerp(bright[0], tarnish[0], t) + latheLine, 36, 232));
      col[off + 1] = Math.round(clamp(lerp(bright[1], tarnish[1], t) + latheLine * 0.85, 28, 220));
      col[off + 2] = Math.round(clamp(lerp(bright[2], tarnish[2], t) + latheLine * 0.55, 16, 175));
      col[off + 3] = 255;
      const rv = Math.round(clamp(lerp(0.24, 0.52, t) + (hash2(x, y, seed + 19) - 0.5) * 0.04, 0.2, 0.6) * 255);
      rgh[off] = rv; rgh[off + 1] = rv; rgh[off + 2] = rv; rgh[off + 3] = 255;
    }
  }
  const out = {
    map: makeDataTex(col, N, { srgb: true, repeat: [1.5, 1.5] }),
    roughnessMap: makeDataTex(rgh, N, { srgb: false, repeat: [1.5, 1.5] }),
  };
  GOTHIC_TEX_CACHE.set(key, out);
  return out;
}

function createLeatherBindingTexture(baseHex, seed = 733) {
  const key = `leather:${baseHex}|${seed}`;
  if (GOTHIC_TEX_CACHE.has(key)) return GOTHIC_TEX_CACHE.get(key);
  const base = parseHexRGB(baseHex);
  const N = 64;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const pebble = (smoothNoise2(u, v, 20, 20, seed) - 0.5) * 20;
      const patina = (smoothNoise2(u, v, 4, 6, seed + 11) - 0.5) * 14;
      const fine = (hash2(x, y, seed + 19) - 0.5) * 6;
      const off = (y * N + x) * 4;
      data[off] = Math.round(clamp(base[0] + pebble + patina + fine, 10, 224));
      data[off + 1] = Math.round(clamp(base[1] + pebble * 0.85 + patina * 0.85 + fine, 8, 220));
      data[off + 2] = Math.round(clamp(base[2] + pebble * 0.78 + patina * 0.78 + fine, 8, 216));
      data[off + 3] = 255;
    }
  }
  const tex = makeDataTex(data, N, { srgb: true, repeat: [2.4, 2.4] });
  GOTHIC_TEX_CACHE.set(key, tex);
  return tex;
}

function createLaidParchmentTexture(seed = 761) {
  const key = `parchment:${seed}`;
  if (GOTHIC_TEX_CACHE.has(key)) return GOTHIC_TEX_CACHE.get(key);
  const base = [210, 198, 174];
  const N = 128;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      // Laid paper horizontal wire lines + spaced vertical chain lines + deckle aging + fold crease.
      const wire = sin(v * 64 * PI) * 2.6;
      const chain = Math.abs(((u * 6) % 1) - 0.5) < 0.025 ? -5.5 : 0;
      const stain = (smoothNoise2(u, v, 4, 4, seed) - 0.5) * 16 + (smoothNoise2(u, v, 12, 12, seed + 7) - 0.5) * 8;
      const edgeDist = Math.min(u, 1 - u, v, 1 - v);
      const deckle = (1 - ease(0, 0.12, edgeDist)) * -14;
      const crease = Math.exp(-Math.pow((v - 0.5) / 0.018, 2)) * -7;
      const fiber = (hash2(x, y, seed + 17) - 0.5) * 5;
      const delta = wire + chain + stain + deckle + crease + fiber;
      const off = (y * N + x) * 4;
      data[off] = Math.round(clamp(base[0] + delta, 120, 234));
      data[off + 1] = Math.round(clamp(base[1] + delta * 0.96, 110, 226));
      data[off + 2] = Math.round(clamp(base[2] + delta * 0.88, 96, 210));
      data[off + 3] = 255;
    }
  }
  const tex = makeDataTex(data, N, { srgb: true, repeat: [1, 1] });
  GOTHIC_TEX_CACHE.set(key, tex);
  return tex;
}

function createEmberSlitTexture() {
  const key = 'ember_slit';
  if (GOTHIC_TEX_CACHE.has(key)) return GOTHIC_TEX_CACHE.get(key);
  const N = 128;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / (N - 1);
      const v = y / (N - 1);
      // Narrow glowing ember centerline across V, tapering softly toward ends along U.
      const across = Math.exp(-Math.pow((v - 0.5) / 0.19, 2));
      const along = Math.pow(sin(PI * clamp(u, 0, 1)), 0.55);
      const crackle = 0.78 + 0.22 * smoothNoise2(u, v, 8, 4, 797);
      const heat = clamp(across * along * crackle, 0, 1);
      const off = (y * N + x) * 4;
      data[off] = Math.round(clamp(lerp(18, 215, Math.pow(heat, 0.72)), 0, 224));
      data[off + 1] = Math.round(clamp(lerp(6, 78, Math.pow(heat, 1.45)), 0, 160));
      data[off + 2] = Math.round(clamp(lerp(5, 22, Math.pow(heat, 2.2)), 0, 80));
      data[off + 3] = 255;
    }
  }
  const tex = makeDataTex(data, N, { srgb: true, repeat: [1, 1] });
  GOTHIC_TEX_CACHE.set(key, tex);
  return tex;
}

function createHonedSlateTexture(baseHex, veinHex, seed = 667, repeat = [1.0, 1.0]) {
  const key = `honed_slate:${baseHex}|${veinHex}|${seed}|${repeat.join(',')}`;
  if (GOTHIC_TEX_CACHE.has(key)) return GOTHIC_TEX_CACHE.get(key);
  const base = parseHexRGB(baseHex);
  const vein = parseHexRGB(veinHex);
  const N = 128;
  const col = new Uint8Array(N * N * 4);
  const rgh = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      // Monolithic honed stone / slate slab: subtle mineral clouding & hairline strata, zero brick mortar!
      const cloud = smoothNoise2(u, v, 4, 4, seed) * 0.58 + smoothNoise2(u, v, 11, 9, seed + 7) * 0.42;
      const warp = (smoothNoise2(u, v, 3, 3, seed + 13) - 0.5) * 1.4;
      const strata = Math.pow(Math.abs(sin((u * 2.5 + v * 6.0 + warp) * PI)), 6.0);
      const fine = (hash2(x, y, seed + 19) - 0.5) * 6;
      const mix = clamp((cloud - 0.25) * 0.85, 0, 0.72);
      const off = (y * N + x) * 4;
      col[off] = Math.round(clamp(lerp(base[0], vein[0], mix) + strata * 10 + fine, 10, 210));
      col[off + 1] = Math.round(clamp(lerp(base[1], vein[1], mix) + strata * 10 + fine, 10, 210));
      col[off + 2] = Math.round(clamp(lerp(base[2], vein[2], mix) + strata * 11 + fine, 12, 215));
      col[off + 3] = 255;
      const rv = Math.round(clamp(0.56 + (cloud - 0.5) * 0.20 - strata * 0.08, 0.38, 0.78) * 255);
      rgh[off] = rv; rgh[off + 1] = rv; rgh[off + 2] = rv; rgh[off + 3] = 255;
    }
  }
  const out = {
    map: makeDataTex(col, N, { srgb: true, repeat }),
    roughnessMap: makeDataTex(rgh, N, { srgb: false, repeat }),
  };
  GOTHIC_TEX_CACHE.set(key, out);
  return out;
}

function createHearthEmberTexture(seed = 809) {
  const key = `hearth_ember:${seed}`;
  if (GOTHIC_TEX_CACHE.has(key)) return GOTHIC_TEX_CACHE.get(key);
  const N = 128;
  const col = new Uint8Array(N * N * 4);
  const em = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const radial = 1 - clamp(Math.hypot((u - 0.5) * 1.9, (v - 0.5) * 1.9), 0, 1);
      // Charred coal fissures: ridged low-frequency cracks glowing deep molten amber-crimson underneath.
      const n1 = smoothNoise2(u, v, 6, 6, seed);
      const n2 = smoothNoise2(u, v, 14, 14, seed + 11);
      const ridge = 1 - Math.abs(n1 * 2 - 1);
      const fissure = Math.pow(clamp(ridge * 0.75 + (1 - Math.abs(n2 * 2 - 1)) * 0.35, 0, 1), 3.2);
      const heat = clamp(fissure * (0.35 + 0.85 * radial), 0, 1);
      const ash = (hash2(x, y, seed + 23) - 0.5) * 10;
      const off = (y * N + x) * 4;
      // Base albedo: charred coal black-grey crust with warm dark-red glowing crevices.
      col[off] = Math.round(clamp(lerp(20, 165, heat) + ash, 10, 210));
      col[off + 1] = Math.round(clamp(lerp(17, 56, Math.pow(heat, 1.35)) + ash * 0.7, 8, 150));
      col[off + 2] = Math.round(clamp(lerp(16, 16, Math.pow(heat, 1.8)) + ash * 0.5, 8, 90));
      col[off + 3] = 255;
      // Emissive map: dark coal crust emits 0; deep molten fissures glow incandescent orange-crimson.
      em[off] = Math.round(clamp(Math.pow(heat, 0.78) * 235, 0, 235));
      em[off + 1] = Math.round(clamp(Math.pow(heat, 1.55) * 112, 0, 180));
      em[off + 2] = Math.round(clamp(Math.pow(heat, 2.6) * 28, 0, 90));
      em[off + 3] = 255;
    }
  }
  const out = {
    map: makeDataTex(col, N, { srgb: true, repeat: [1, 1] }),
    emissiveMap: makeDataTex(em, N, { srgb: true, repeat: [1, 1] }),
  };
  GOTHIC_TEX_CACHE.set(key, out);
  return out;
}

function createRainGlassTexture(seed = 823) {
  const key = `rain_glass:${seed}`;
  if (GOTHIC_TEX_CACHE.has(key)) return GOTHIC_TEX_CACHE.get(key);
  const N = 128;
  const rgh = new Uint8Array(N * N * 4);
  // Precompute subtle deterministic wet rivulets & beaded droplets so glass catches wet highlights.
  const drops = [];
  for (let i = 0; i < 42; i++) {
    drops.push({
      u: hash01(`rgu_${seed}`, i),
      v: hash01(`rgv_${seed}`, i),
      r: lerp(0.008, 0.022, hash01(`rgr_${seed}`, i)),
      tail: lerp(0.05, 0.16, hash01(`rgt_${seed}`, i)),
    });
  }
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      // Aged crown-glass slight waviness + damp mistiness, sharpened along wet raindrop rivulets.
      let wet = 0;
      for (let i = 0; i < drops.length; i++) {
        const d = drops[i];
        const du = Math.min(Math.abs(u - d.u), 1 - Math.abs(u - d.u));
        const dv = v - d.v;
        const bead = Math.hypot(du, dv * 0.72);
        if (bead < d.r) wet = Math.max(wet, 1 - bead / d.r);
        if (dv > 0 && dv < d.tail && du < d.r * 0.32) {
          wet = Math.max(wet, (1 - dv / d.tail) * (1 - du / (d.r * 0.32)) * 0.72);
        }
      }
      const mist = smoothNoise2(u, v, 8, 8, seed) * 0.14;
      const rough = clamp(0.32 + mist - wet * 0.28, 0.04, 0.52);
      const rv = Math.round(rough * 255);
      const off = (y * N + x) * 4;
      rgh[off] = rv; rgh[off + 1] = rv; rgh[off + 2] = rv; rgh[off + 3] = 255;
    }
  }
  const tex = makeDataTex(rgh, N, { srgb: false, repeat: [1.6, 2.4] });
  GOTHIC_TEX_CACHE.set(key, tex);
  return tex;
}

const STORM_SKY_VERTEX = `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}`;

const STORM_SKY_FRAGMENT = `
varying vec2 vUv;
uniform float uTime;
uniform float uWindX;
uniform float uLightning;
uniform float uRain;
uniform float uLoopPeriod;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float vnoiseP(vec2 p, vec2 per) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  vec2 i00 = mod(mod(i, per) + per, per);
  vec2 i10 = mod(i00 + vec2(1.0, 0.0), per);
  vec2 i01 = mod(i00 + vec2(0.0, 1.0), per);
  vec2 i11 = mod(i00 + vec2(1.0, 1.0), per);
  float a = hash21(i00);
  float b = hash21(i10);
  float c = hash21(i01);
  float d = hash21(i11);
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float a = 0.5;
  for (int i = 0; i < 4; i++) {
    v += a * vnoise(p);
    p = p * 2.06 + vec2(13.1, 7.7);
    a *= 0.5;
  }
  return v;
}

float fbmP(vec2 p, vec2 per) {
  float v = 0.0;
  float a = 0.5;
  vec2 q = p;
  vec2 pr = per;
  for (int i = 0; i < 4; i++) {
    v += a * vnoiseP(q, pr);
    q = q * 2.0 + vec2(13.0, 7.0);
    pr *= 2.0;
    a *= 0.5;
  }
  return v;
}

void main() {
  vec2 uv = clamp(vUv, 0.0, 1.0);
  // Genuinely dark brooding midnight storm sky (darker than warm candlelit study except on lightning flash!).
  vec3 zenith = vec3(0.005, 0.008, 0.018);
  vec3 horizon = vec3(0.024, 0.036, 0.064);
  vec3 sky = mix(horizon, zenith, smoothstep(0.06, 0.90, uv.y));

  // Drifting multi-layer heavy thunderheads coupled to time & wind (strictly periodic when uLoopPeriod > 0).
  float c1;
  float c2;
  float streak;
  if (uLoopPeriod > 0.0) {
    float ph = fract(uTime / uLoopPeriod);
    float p1 = 4.0;
    float k1 = max(1.0, floor((0.042 * uLoopPeriod) / p1 + 0.5));
    float d1 = ph * p1 * k1;
    c1 = fbmP(vec2(uv.x * 3.0 - d1, uv.y * 2.6 + 0.35), vec2(p1, 16.0));
    float p2 = 6.0;
    float k2 = max(1.0, floor((0.042 * 1.65 * uLoopPeriod) / p2 + 0.5));
    float d2 = ph * p2 * k2;
    c2 = fbmP(vec2(uv.x * 6.2 - d2 + 2.7, uv.y * 5.0 - 0.65), vec2(p2, 24.0));
    float pr = 16.0;
    float kr = max(1.0, floor((8.5 * uLoopPeriod) / pr + 0.5));
    streak = vnoiseP(vec2(uv.x * 52.0 + uv.y * 12.0, uv.y * 14.0 + ph * pr * kr), vec2(64.0, pr));
  } else {
    float drift = uTime * (0.042 + 0.024 * uWindX);
    c1 = fbm(vec2(uv.x * 3.0 - drift, uv.y * 2.6 + 0.35));
    c2 = fbm(vec2(uv.x * 6.2 - drift * 1.65 + 2.7, uv.y * 5.0 - 0.65));
    streak = vnoise(vec2(uv.x * 52.0 + uv.y * 12.0, uv.y * 14.0 + uTime * 8.5));
  }
  float cloud = smoothstep(0.24, 0.72, c1 * 0.64 + c2 * 0.36);

  // Subtle veiled moonlit silver-blue rift peeking faintly behind the upper storm clouds.
  vec2 moonPos = vec2(0.58, 0.74);
  float moonDist = length((uv - moonPos) * vec2(0.85, 1.35));
  float moonGlow = exp(-moonDist * moonDist * 13.0) * (1.0 - 0.68 * cloud);
  sky += vec3(0.11, 0.15, 0.24) * moonGlow;

  // Heavy bruised indigo cloud undersides vs cool silver-blue backlit rims.
  vec3 cloudDark = vec3(0.004, 0.006, 0.013);
  vec3 cloudSilver = vec3(0.068, 0.098, 0.160);
  sky = mix(sky, mix(cloudDark, cloudSilver, smoothstep(0.45, 0.84, c2) * (0.35 + 0.65 * uv.y)), cloud * 0.92);

  // Electric silver-blue lightning flash illuminates cloud rifts & undersides dramatically!
  float rift = smoothstep(0.16, 0.76, 1.0 - cloud * 0.58) * (0.32 + 0.68 * smoothstep(0.10, 0.92, uv.y));
  float sheet = 0.40 + 0.60 * smoothstep(0.30, 0.76, c2);
  sky += vec3(0.50, 0.64, 0.88) * uLightning * rift * sheet;

  // Fine distant rain-sheet mist shimmer inside the storm air.
  sky += vec3(0.035, 0.055, 0.088) * uRain * smoothstep(0.76, 0.96, streak) * (0.35 + 1.35 * uLightning);

  gl_FragColor = vec4(clamp(sky, 0.0, 0.84), 1.0);
}`;

export const GOTHIC_STUDY_SOURCES = Object.freeze({
  PUGIN_GOTHIC: '19th-century Gothic Revival architectural pattern books (lancet window, bookcase, and hearth proportions)',
  VAM_STUDY: 'Victoria and Albert Museum, 19th-century Gothic Revival furniture, fireplaces, and brass writing/lighting implements',
  MET_STUDY: 'The Metropolitan Museum of Art, 18th–19th century chambersticks, seals, and carved oak joinery records',
});

export const GOTHIC_STUDY_CATALOG = Object.freeze({
  gothic_casement_window: Object.freeze({
    id: 'gothic_casement_window',
    label: 'Gothic Revival Pointed-Arch Casement Window',
    factory: 'createGothicCasementWindow',
    width: 1.18,
    height: 2.15,
    depth: 0.24,
    eraStart: 1760,
    eraEnd: 1920,
  }),
  gothic_bookcase: Object.freeze({
    id: 'gothic_bookcase',
    label: 'Carved Gothic Revival Walnut Bookcase',
    factory: 'createGothicBookcase',
    width: 1.24,
    depth: 0.40,
    height: 2.68,
    eraStart: 1780,
    eraEnd: 1920,
  }),
  gothic_fireplace: Object.freeze({
    id: 'gothic_fireplace',
    label: 'Carved Stone Gothic Arched Fireplace',
    factory: 'createGothicFireplace',
    width: 1.32,
    depth: 0.56,
    height: 1.56,
    eraStart: 1760,
    eraEnd: 1920,
  }),
  wax_seal_kit: Object.freeze({
    id: 'wax_seal_kit',
    label: 'Brass Signet & Sealing Wax Letter Kit',
    factory: 'createWaxSealKit',
    width: 0.24,
    depth: 0.16,
    height: 0.092,
    eraStart: 1600,
    eraEnd: 1940,
  }),
  dripping_chamberstick: Object.freeze({
    id: 'dripping_chamberstick',
    label: 'Tarnished Brass Dripping Chamberstick',
    factory: 'createDrippingChamberstick',
    width: 0.19,
    depth: 0.15,
    height: 0.21,
    eraStart: 1680,
    eraEnd: 1920,
  }),
  loose_floorboard: Object.freeze({
    id: 'loose_floorboard',
    label: 'Hinged Loose Oak Floorboard Insert',
    factory: 'createLooseFloorboard',
    width: 0.88,
    depth: 0.48,
    height: 0.036,
    eraStart: 1600,
    eraEnd: null,
  }),
  parlor_oil_lamp: Object.freeze({
    id: 'parlor_oil_lamp',
    label: '1840s Brass & Marble Parlor Solar Oil Lamp',
    factory: 'createParlorOilLamp',
    width: 0.17,
    depth: 0.17,
    height: 0.58,
    eraStart: 1784,
    eraEnd: 1890,
  }),
  gothic_candelabrum: Object.freeze({
    id: 'gothic_candelabrum',
    label: 'Three-Branch Gothic Brass Candelabrum',
    factory: 'createGothicCandelabrum',
    width: 0.26,
    depth: 0.15,
    height: 0.50,
    eraStart: 1760,
    eraEnd: 1920,
  }),
  gothic_wall_sconce: Object.freeze({
    id: 'gothic_wall_sconce',
    label: 'Hammered Brass Gothic Trefoil Wall Sconce',
    factory: 'createGothicWallSconce',
    width: 0.12,
    depth: 0.16,
    height: 0.30,
    eraStart: 1760,
    eraEnd: 1920,
  }),
});

export const GOTHIC_STUDY_VARIANTS = defineVariants([
  designRow({
    id: 'storage.gothic_bookcase',
    family: 'storage',
    label: 'Carved Gothic Revival Walnut Bookcase',
    eraStart: 1780,
    eraEnd: 1920,
    culture: ['european', 'american'],
    style: 'gothic_revival',
    size: [1.32, 0.46, 2.74],
    range: { w: [0.9, 1.8], d: [0.32, 0.56], h: [2.0, 2.8] },
    kg: 266,
    materials: ['walnut', 'leather'],
    factory: 'createGothicBookcase',
    body: {
      fallback: 'walnut',
      mesh: {
        plinthFoot: { material: 'walnut', fill: 0.95 },
        cupboardBody: { material: 'walnut', fill: 0.42 },
      },
      material: {
        gothic_walnut: { material: 'walnut', fill: 0.28 },
        gothic_walnut_dark: { material: 'walnut', fill: 0.28 },
        folio_oxblood: { material: 'paper', fill: 0.36 },
        folio_umber: { material: 'paper', fill: 0.36 },
        folio_indigo: { material: 'paper', fill: 0.36 },
        folio_vellum: { material: 'paper', fill: 0.36 },
        folio_pages: { material: 'paper', fill: 0.28 },
        folio_gilt: { material: 'brass', fill: 0.2 },
      },
    },
    src: ['PUGIN_GOTHIC', 'VAM_STUDY'],
  }),
  designRow({
    id: 'wall.gothic_fireplace',
    family: 'wall',
    label: 'Carved Stone Gothic Arched Fireplace',
    eraStart: 1760,
    eraEnd: 1920,
    culture: ['european', 'american'],
    style: 'gothic_revival',
    size: [1.48, 0.66, 1.56],
    range: { w: [1.0, 2.2], d: [0.42, 0.85], h: [1.25, 2.2] },
    kg: 960,
    materials: ['slateStone', 'wroughtIron'],
    factory: 'createGothicFireplace',
    body: {
      fallback: 'slateStone',
      material: {
        hearth_stone: { material: 'slateStone', fill: 0.42 },
        hearth_slate: { material: 'slateStone', fill: 0.52 },
        hearth_soot: { material: 'brick', fill: 0.42 },
        hearth_iron: { material: 'wroughtIron', fill: 0.85 },
        hearth_char: { material: 'oak', fill: 0.55 },
        hearth_ember: { mode: 'skip' },
      },
    },
    src: ['PUGIN_GOTHIC', 'VAM_STUDY'],
  }),
  designRow({
    id: 'device.wax_seal_kit',
    family: 'device',
    label: 'Brass Signet & Sealing Wax Letter Kit',
    eraStart: 1600,
    eraEnd: 1940,
    culture: ['european', 'american'],
    style: 'victorian',
    size: [0.24, 0.16, 0.092],
    range: { w: [0.16, 0.36], d: [0.10, 0.26], h: [0.06, 0.14] },
    kg: 0.32,
    materials: ['brass', 'ebony', 'beeswax', 'parchment'],
    factory: 'createWaxSealKit',
    body: {
      fallback: 'ebony',
      material: {
        seal_ebony: { material: 'brass', fill: 1.0 },
        seal_brass: { material: 'brass', fill: 1.0 },
        seal_wax: { material: 'beeswax', fill: 1.0 },
        seal_parchment: { material: 'parchment', fill: 1.0 },
      },
    },
    src: ['VAM_STUDY', 'MET_STUDY'],
  }),
  designRow({
    id: 'lamp.dripping_chamberstick',
    family: 'lamp',
    form: 'table',
    label: 'Tarnished Brass Dripping Chamberstick',
    eraStart: 1680,
    eraEnd: 1920,
    culture: ['european', 'american'],
    style: 'georgian',
    size: [0.19, 0.15, 0.19],
    range: { w: [0.12, 0.28], d: [0.10, 0.24], h: [0.12, 0.32] },
    kg: 0.62,
    materials: ['brass', 'beeswax'],
    factory: 'createDrippingChamberstick',
    body: {
      fallback: 'brass',
      material: {
        chamber_brass: { material: 'brass', fill: 0.38 },
        chamber_wax: { material: 'beeswax', fill: 1.0 },
        chamber_wick: { material: 'cotton', fill: 1.0 },
        flameBody: { mode: 'skip' },
      },
    },
    src: ['VAM_STUDY', 'MET_STUDY'],
  }),
  designRow({
    id: 'decor.loose_floorboard',
    family: 'decor',
    label: 'Hinged Loose Oak Floorboard Insert',
    eraStart: 1600,
    eraEnd: null,
    culture: ['european', 'american'],
    style: 'vernacular',
    size: [0.88, 0.48, 0.036],
    range: { w: [0.55, 1.4], d: [0.30, 0.8], h: [0.02, 0.08] },
    kg: 7.4,
    materials: ['oak'],
    factory: 'createLooseFloorboard',
    body: {
      fallback: 'oak',
      material: {
        floor_oak: { material: 'oak', fill: 0.95 },
        floor_oak_dark: { material: 'oak', fill: 0.95 },
        floor_cavity: { material: 'oak', fill: 0.65 },
        floor_iron: { material: 'wroughtIron', fill: 1.0 },
        floor_glow: { mode: 'skip' },
      },
    },
    src: ['MET_STUDY'],
  }),
  designRow({
    id: 'lamp.parlor_oil_lamp',
    family: 'lamp',
    form: 'table',
    label: '1840s Brass & Marble Parlor Solar Oil Lamp',
    eraStart: 1784,
    eraEnd: 1890,
    culture: ['european', 'american'],
    style: 'victorian',
    size: [0.17, 0.17, 0.58],
    range: { w: [0.12, 0.24], d: [0.12, 0.24], h: [0.46, 0.72] },
    kg: 3.05,
    materials: ['marble', 'brass', 'sodaGlass'],
    factory: 'createParlorOilLamp',
    body: {
      fallback: 'brass',
      material: {
        oil_lamp_marble: { material: 'marble', fill: 1.0 },
        oil_lamp_brass: { material: 'brass', fill: 0.14 },
        oil_lamp_globe: { material: 'sodaGlass', fill: 0.12 },
        oil_lamp_chimney: { material: 'sodaGlass', fill: 0.10 },
        flameBody: { mode: 'skip' },
      },
    },
    src: ['VAM_STUDY', 'MET_STUDY'],
  }),
  designRow({
    id: 'lamp.gothic_candelabrum_mantel',
    family: 'lamp',
    form: 'table',
    label: 'Three-Branch Gothic Mantel Candelabrum',
    eraStart: 1760,
    eraEnd: 1920,
    culture: ['european', 'american'],
    style: 'gothic_revival',
    size: [0.26, 0.15, 0.50],
    range: { w: [0.18, 0.38], d: [0.10, 0.24], h: [0.36, 0.68] },
    kg: 2.35,
    materials: ['brass', 'beeswax'],
    factory: 'createGothicCandelabrum',
    options: { variant: 'mantel' },
    body: {
      fallback: 'brass',
      material: {
        candelabrum_brass: { material: 'brass', fill: 0.25 },
        candelabrum_iron: { material: 'wroughtIron', fill: 0.60 },
        chamber_wax: { material: 'beeswax', fill: 1.0 },
        chamber_wick: { material: 'cotton', fill: 1.0 },
        flameBody: { mode: 'skip' },
      },
    },
    src: ['PUGIN_GOTHIC', 'VAM_STUDY'],
  }),
  designRow({
    id: 'lamp.gothic_candelabrum_floor',
    family: 'lamp',
    form: 'floor',
    label: 'Three-Branch Gothic Floor Candelabrum',
    eraStart: 1760,
    eraEnd: 1920,
    culture: ['european', 'american'],
    style: 'gothic_revival',
    size: [0.36, 0.30, 1.60],
    range: { w: [0.24, 0.54], d: [0.20, 0.46], h: [1.30, 1.95] },
    kg: 12.58,
    materials: ['wroughtIron', 'brass', 'beeswax'],
    factory: 'createGothicCandelabrum',
    options: { variant: 'floor' },
    body: {
      fallback: 'wroughtIron',
      mesh: {
        basePlinth: { material: 'castIron', fill: 0.42 },
        tripodLeg0: { material: 'wroughtIron', fill: 0.85 },
        tripodLeg1: { material: 'wroughtIron', fill: 0.85 },
        tripodLeg2: { material: 'wroughtIron', fill: 0.85 },
      },
      material: {
        candelabrum_brass: { material: 'brass', fill: 0.25 },
        candelabrum_iron: { material: 'wroughtIron', fill: 0.28 },
        chamber_wax: { material: 'beeswax', fill: 1.0 },
        chamber_wick: { material: 'cotton', fill: 1.0 },
        flameBody: { mode: 'skip' },
      },
    },
    src: ['PUGIN_GOTHIC', 'VAM_STUDY'],
  }),
  designRow({
    id: 'lamp.gothic_wall_sconce',
    family: 'lamp',
    form: 'wall',
    label: 'Hammered Brass Gothic Trefoil Wall Sconce',
    eraStart: 1760,
    eraEnd: 1920,
    culture: ['european', 'american'],
    style: 'gothic_revival',
    size: [0.12, 0.16, 0.30],
    range: { w: [0.09, 0.20], d: [0.11, 0.24], h: [0.22, 0.42] },
    kg: 1.29,
    mountY: 2.1,
    materials: ['brass', 'wroughtIron', 'beeswax'],
    factory: 'createGothicWallSconce',
    body: {
      fallback: 'brass',
      material: {
        sconce_brass: { material: 'brass', fill: 0.38 },
        sconce_iron: { material: 'wroughtIron', fill: 0.72 },
        chamber_wax: { material: 'beeswax', fill: 1.0 },
        chamber_wick: { material: 'cotton', fill: 1.0 },
        flameBody: { mode: 'skip' },
      },
    },
    src: ['PUGIN_GOTHIC', 'VAM_STUDY'],
  }),
], { sources: GOTHIC_STUDY_SOURCES });

// ── 1. Gothic Revival Pointed-Arch Casement Window ───────────────────────────

function markVistaNoShadow(obj) {
  obj.castShadow = false;
  obj.receiveShadow = false;
  obj.userData.nxNoShadow = true;
  obj.userData.nxShadowSet = true;
  obj.userData.nxNoCollide = true;
  return obj;
}

/**
 * Watertight 2-manifold sheared exterior vista tunnel following oblique camera sightlines
 * (`shiftX = shearX * depth`, `shiftY = shearY * depth`) so angled views never clip into black.
 */
function buildShearedVistaTunnel(K, parent, mat, archPts, zFront, zBack, shearX, shearY, wallT, expand, name) {
  // Deduplicate closing vertex if present.
  const pts = archPts.length > 2 && Math.hypot(archPts[0][0] - archPts[archPts.length - 1][0], archPts[0][1] - archPts[archPts.length - 1][1]) < 1e-5
    ? archPts.slice(0, -1)
    : archPts.slice();
  const M = pts.length;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < M; i++) { cx += pts[i][0]; cy += pts[i][1]; }
  cx /= M;
  cy /= M;

  const depth = Math.max(0.05, zFront - zBack);
  const dx = shearX * depth;
  const dy = shearY * depth;
  const rings = [[], [], [], []]; // 0: innerFront, 1: innerBack, 2: outerBack, 3: outerFront
  for (let i = 0; i < M; i++) {
    const px = pts[i][0];
    const py = pts[i][1];
    const vx = px - cx;
    const vy = py - cy;
    const vl = Math.hypot(vx, vy) || 1;
    const nx = vx / vl;
    const ny = vy / vl;
    rings[0].push([px, py, zFront]);
    rings[1].push([px + dx + nx * expand, py + dy + ny * expand, zBack]);
    rings[2].push([px + dx + nx * (expand + wallT), py + dy + ny * (expand + wallT), zBack]);
    rings[3].push([px + nx * wallT, py + ny * wallT, zFront]);
  }
  const positions = [];
  const uvs = [];
  const indices = [];
  for (let r = 0; r < 4; r++) {
    for (let i = 0; i < M; i++) {
      const p = rings[r][i];
      positions.push(p[0], p[1], p[2]);
      uvs.push(i / M, r / 4);
    }
  }
  for (let r = 0; r < 4; r++) {
    const rNext = (r + 1) % 4;
    for (let i = 0; i < M; i++) {
      const iNext = (i + 1) % M;
      const a = r * M + i;
      const b = r * M + iNext;
      const c = rNext * M + iNext;
      const d = rNext * M + i;
      indices.push(a, b, c, a, c, d);
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  K.ensureOutward(geo);
  const mesh = K.solid(K.mesh(parent, geo, mat));
  mesh.name = name;
  return markVistaNoShadow(mesh);
}

function updateBranchSway(swayPivots, periodicT, lp, gustX, gustZ) {
  const wZ = lp > 0 ? (TAU * Math.max(1, Math.round((1.15 * lp) / TAU))) / lp : 1.15;
  const wX = lp > 0 ? (TAU * Math.max(1, Math.round((0.92 * lp) / TAU))) / lp : 0.92;
  const amp = 0.018 + 0.028 * Math.hypot(gustX, gustZ);
  for (let i = 0; i < swayPivots.length; i++) {
    const sp = swayPivots[i];
    sp.piv.rotation.z = amp * sin(periodicT * wZ + sp.phase) + gustX * 0.014;
    sp.piv.rotation.x = amp * 0.55 * cos(periodicT * wX + sp.phase) + gustZ * 0.012;
  }
}

function updateRainStreaks(rainInstanced, rainSpecs, periodicT, lp, v, currentWindX, currentLightning, lightW, sillH, isShearedSpire, shearX, shearY) {
  rainInstanced.visible = v > 0.01;
  if (!rainInstanced.visible) return;
  const slant = clamp(-0.16 - currentWindX * 0.04, -0.38, 0.38);
  const cs = cos(slant);
  const sn = sin(slant);
  const arr = rainInstanced.instanceMatrix.array;
  const lenMul = 0.72 + 0.48 * v;
  const xLim = lightW * 0.44;
  const sxMul = isShearedSpire ? shearX : 0;
  const syMul = isShearedSpire ? shearY : 0;
  rainInstanced.material.opacity = (0.08 + 0.14 * v) * (1 + 1.45 * currentLightning);
  rainInstanced.material.emissiveIntensity = 0.12 + 0.86 * currentLightning;
  for (let i = 0; i < rainSpecs.length; i++) {
    const rs = rainSpecs[i];
    const span = Math.max(0.16, rs.topLim - sillH - 0.08);
    // Constant downward fall rate (independent of varying `intensity` so rain NEVER reverses upward!),
    // snapped to exact integer vertical cycles when `loopPeriod > 0` for a 0.0 mm loop seam!
    const rate = lp > 0 ? Math.max(1, Math.round(rs.speed * lp)) / lp : rs.speed;
    const fall = ((rs.phase + periodicT * rate) % 1 + 1) % 1;
    const y = rs.topLim - fall * span;
    const x = rs.x + (rs.topLim - y) * slant * 0.35;
    const px = clamp(x, -xLim, xLim) + sxMul * rs.depth;
    const py = y + syMul * rs.depth;
    const sw = rs.widthScale;
    const sh = rs.lenScale * lenMul;
    const o = i * 16;
    arr[o] = cs * sw; arr[o + 1] = sn * sw; arr[o + 2] = 0; arr[o + 3] = 0;
    arr[o + 4] = -sn * sh; arr[o + 5] = cs * sh; arr[o + 6] = 0; arr[o + 7] = 0;
    arr[o + 8] = 0; arr[o + 9] = 0; arr[o + 10] = sw; arr[o + 11] = 0;
    arr[o + 12] = px; arr[o + 13] = py; arr[o + 14] = rs.z; arr[o + 15] = 1;
  }
  rainInstanced.instanceMatrix.needsUpdate = true;
}

/**
 * Builds gnarled leafless exterior autumn branches clipped strictly behind the window opening.
 */
function buildExteriorBranches(K, parent, W, H, zPlane, name, { offsetX = 0, offsetY = 0, noShadow = true } = {}) {
  const barkMap = createWoodGrainTexture('#2D241F', '#140F0D', 611, [1.5, 3.0], 1.15);
  const barkMat = K.mat('#FFFFFF', 0.90, 0.0, { name: 'gothic_branch', map: barkMap });
  const branchGroup = K.dynamic(parent, `${name}.branches`, offsetX, offsetY, zPlane);

  const limbSpecs = [
    {
      pivot: [-W * 0.40, H * 0.30, -0.02],
      pts: [[0, 0, 0], [0.19, 0.14, 0.02], [0.39, 0.25, -0.01], [0.58, 0.36, 0.01]],
      r0: 0.022,
      r1: 0.0045,
      twigs: [
        [[0.19, 0.14, 0.02], [0.29, 0.31, 0.01], [0.37, 0.45, 0.0]],
        [[0.39, 0.25, -0.01], [0.52, 0.16, 0.01], [0.62, 0.12, -0.01]],
      ],
    },
    {
      pivot: [W * 0.39, H * 0.46, -0.05],
      pts: [[0, 0, 0], [-0.18, 0.11, 0.01], [-0.37, 0.18, -0.01], [-0.52, 0.10, 0.01]],
      r0: 0.019,
      r1: 0.0042,
      twigs: [
        [[-0.18, 0.11, 0.01], [-0.27, 0.26, 0.0], [-0.32, 0.38, 0.01]],
      ],
    },
  ];

  const swayPivots = [];
  for (let i = 0; i < limbSpecs.length; i++) {
    const spec = limbSpecs[i];
    const piv = K.dynamic(branchGroup, `${name}.limb${i}`, spec.pivot[0], spec.pivot[1], spec.pivot[2]);
    const mainGeo = sweepGeometry(K, spec.pts, {
      width: (u) => lerp(spec.r0 * 2, spec.r1 * 2, u),
      thick: (u) => lerp(spec.r0 * 1.9, spec.r1 * 1.9, u),
      side: [0, 1, 0],
      radial: 8,
      tubular: 16,
    });
    const m = K.solid(K.mesh(piv, mainGeo, barkMat));
    m.name = `${name}.limbMesh${i}`;
    m.userData.nxNoBake = true;
    m.userData.nxNoCollide = true;
    if (noShadow) markVistaNoShadow(m);

    for (let j = 0; j < spec.twigs.length; j++) {
      const tGeo = sweepGeometry(K, spec.twigs[j], {
        width: (u) => lerp(0.011, 0.0036, u),
        thick: (u) => lerp(0.010, 0.0036, u),
        side: [0, 0, 1],
        radial: 6,
        tubular: 10,
      });
      const tm = K.solid(K.mesh(piv, tGeo, barkMat));
      tm.name = `${name}.twig${i}_${j}`;
      tm.userData.nxNoBake = true;
      tm.userData.nxNoCollide = true;
      if (noShadow) markVistaNoShadow(tm);
    }
    swayPivots.push({ piv, phase: i * 1.9 + 0.4 });
  }
  return { branchGroup, swayPivots };
}

/**
 * Creates a tall pointed-arch Gothic Revival casement window with deep weathered stone embrasure,
 * wrought-iron casement latch & hinges, stone mullion & quatrefoil tracery, diamond-leaded glazing,
 * wind-coupled heavy velvet draperies (`setWind(t, airAt)`), and a true 3D recessed stormy-night
 * exterior vista with drifting storm clouds, silhouetted treeline & swaying autumn branches,
 * animated 3D falling rain streaks (`setRain(t, intensity)`), and lightning flash (`setLightning(v)`).
 *
 * Foot of the sill lies at `y = 0`; room lies on `+Z`, exterior storm vista on `-Z`.
 */
export function createGothicCasementWindow(K, parent, opts = {}) {
  const W = opts.width ?? 1.18;
  const H = opts.height ?? 2.15;
  const wallDepth = opts.wallDepth ?? 0.28;
  const includeDrapes = opts.drapes !== false;
  const includeBranches = opts.branches !== false;
  const includeSpandrels = opts.spandrels !== false;
  const isShearedSpire = opts.vista === 'gothic_spire' || opts.vista === 'ruined_abbey';
  const includeVista = opts.vista !== false;
  const mullionW = opts.mullionWidth ?? (W >= 1.0 ? 0.070 : 0.048);
  const backdropColor = opts.backdropColor ?? null;
  const drapeGather = clamp(opts.drapeOpen ?? 0.42, 0.22, 0.95);
  const name = uid('GothicWindow', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const stoneTex = createAshlarStoneTexture(opts.stoneColor || '#38363B', '#1B1A1D', 641, [1.8, 2.2]);
  const darkStoneTex = createAshlarStoneTexture('#2B292E', '#151417', 653, [1.6, 1.8]);
  const velvetMap = createVelvetNapTexture(opts.drapeColor || '#5E1E26', '#2B0C10', 677);
  const brassTex = createTarnishedBrassTexture(701);

  const stoneMat = K.mat('#FFFFFF', 1.0, 0.02, { name: 'gothic_stone', map: stoneTex.map, roughnessMap: stoneTex.roughnessMap });
  const darkStoneMat = K.mat('#FFFFFF', 1.0, 0.02, { name: 'gothic_stone_dark', map: darkStoneTex.map, roughnessMap: darkStoneTex.roughnessMap });
  const spandrelMat = opts.spandrelColor
    ? K.mat(opts.spandrelColor, 0.88, 0.02, { name: 'gothic_spandrel' })
    : darkStoneMat;
  const ironMat = K.mat('#1E1D1F', 0.48, 0.62, { name: 'gothic_iron' });
  const velvetMat = K.mat('#FFFFFF', 0.93, 0.0, { name: 'gothic_velvet', map: velvetMap });
  const brassMat = K.mat('#FFFFFF', 1.0, 0.74, { name: 'gothic_brass', map: brassTex.map, roughnessMap: brassTex.roughnessMap });

  const dHalf = wallDepth * 0.5;
  const frameT = 0.078;
  const sillH = 0.044;
  const lightW = W - frameT * 2;
  const lightH = H - sillH - frameT;

  // 1. Deep splayed stone embrasure & pointed-arch surround.
  const outerArch = openingPath(W, H, 'pointed', { y0: 0, segs: 28 });
  const embrasureProf = [
    [0, -dHalf],
    [0.09, -dHalf],
    [0.09, dHalf + 0.018],
    [0.016, dHalf + 0.018],
    [0, dHalf - 0.012],
    [-frameT, dHalf - 0.056],
    [-frameT, -dHalf + 0.028],
    [0, -dHalf],
  ];
  moulding(K, g, stoneMat, outerArch, embrasureProf, { closed: false, block: true }).name = `${name}.embrasure`;

  // Carved masonry spandrel cheeks filling the upper corners strictly OUTSIDE the curved pointed arch
  // so rectangular wall openings never leak exterior sky around the arch shoulders.
  const springY = H - (W * Math.sqrt(3)) / 2;
  if (includeSpandrels) {
    const spOuterX = W * 0.5 + 0.088;
    const spTopY = H + 0.075;
    const arcSegs = 14;
    const leftPts = [];
    const rightPts = [];
    for (let i = 0; i <= arcSegs; i++) {
      const lx = lerp(-W * 0.5, 0, i / arcSegs);
      leftPts.push([lx, openingTop(W, H, 'pointed', lx, { y0: 0 })]);
      const rx = lerp(W * 0.5, 0, i / arcSegs);
      rightPts.push([rx, openingTop(W, H, 'pointed', rx, { y0: 0 })]);
    }
    leftPts.push([0, spTopY], [-spOuterX, spTopY], [-spOuterX, springY]);
    rightPts.push([0, spTopY], [spOuterX, spTopY], [spOuterX, springY]);
    plate(K, g, spandrelMat, leftPts, -dHalf, dHalf - 0.006).name = `${name}.spandrelL`;
    plate(K, g, spandrelMat, rightPts, -dHalf, dHalf - 0.006).name = `${name}.spandrelR`;
  }

  // Moulded stone sill stool projecting slightly into the room (+Z).
  const sillW = W + 0.22;
  const sillD = wallDepth + 0.10;
  K.roundedBox(g, darkStoneMat, 0, sillH * 0.5, 0.032, sillW, sillH, sillD, { radius: 0.005, segments: 2 }).name = `${name}.sillStool`;

  // 2. Central carved stone mullion + unified continuous Gothic lancet & quatrefoil tracery slab + iron hardware.
  const lightSpringY = sillH + lightH - (lightW * Math.sqrt(3)) / 2;
  const mullionTop = Math.min(H - 0.56, Math.max(lightSpringY + 0.04, H * 0.56));
  K.boxOn(g, stoneMat, 0, sillH, 0.012, mullionW, mullionTop - sillH + 0.02, 0.072).name = `${name}.mullion`;
  // Transom horizontal stone bar mid-height for crisp Gothic grid.
  const transomY = sillH + (mullionTop - sillH) * 0.48;
  K.box(g, stoneMat, 0, transomY, 0.012, lightW + 0.01, 0.040, 0.062).name = `${name}.transom`;

  // Forged wrought-iron casement latch on central mullion & flanking strap hinges on stone jambs.
  const latchY = sillH + (transomY - sillH) * 0.52;
  K.box(g, ironMat, mullionW * 0.5, latchY, 0.052, 0.014, 0.068, 0.012).name = `${name}.latchPlate`;
  K.cyl(g, ironMat, mullionW * 0.5 + 0.012, latchY - 0.014, 0.066, 0.0045, 0.052, 8).rotation.z = 0.25;
  for (const sx of [-1, 1]) {
    for (const hy of [sillH + 0.24, transomY - 0.14]) {
      K.box(g, ironMat, sx * (lightW * 0.5 - 0.018), hy, 0.036, 0.048, 0.016, 0.008).name = `${name}.hingeStrap`;
      K.cyl(g, ironMat, sx * (lightW * 0.5 - 0.004), hy, 0.042, 0.005, 0.034, 8).name = `${name}.hingePin`;
    }
  }

  // Unified continuous Gothic stone tracery tympanum slab (single watertight pierced plate!):
  // Traces both pointed lancet sub-arches cleanly underneath and punches one continuous 4-lobed cusped
  // quatrefoil aperture in the upper pointed apex (zero separate blobs or disconnected rings!).
  const subHalfW = (lightW - mullionW) * 0.25;
  const subRise = Math.min(0.28, (sillH + lightH - mullionTop) * 0.38);
  const subApexY = mullionTop + subRise;
  const subPtsLocal = (cx) => {
    const pts = [];
    const segs = 12;
    const xL = cx - subHalfW;
    const xR = cx + subHalfW;
    // Left half of pointed sub-arch going up from (xL, mullionTop) to (cx, subApexY).
    for (let i = 0; i <= segs; i++) {
      const f = i / segs;
      const px = lerp(xL, cx, f);
      const py = mullionTop + subRise * Math.pow(Math.sin(f * PI * 0.5), 0.78);
      pts.push([px, py]);
    }
    // Right half descending from (cx, subApexY) to (xR, mullionTop).
    for (let i = 1; i <= segs; i++) {
      const f = i / segs;
      const px = lerp(cx, xR, f);
      const py = mullionTop + subRise * Math.pow(Math.cos(f * PI * 0.5), 0.78);
      pts.push([px, py]);
    }
    return pts;
  };
  const cxL = -(subHalfW + mullionW * 0.5);
  const cxR = subHalfW + mullionW * 0.5;
  const traceryOuter = [];
  // Start at left outer jamb at mullionTop, trace left lancet sub-arch across to mullion, then right sub-arch.
  traceryOuter.push([-lightW * 0.5 - 0.014, mullionTop]);
  for (const pt of subPtsLocal(cxL)) traceryOuter.push(pt);
  for (const pt of subPtsLocal(cxR)) traceryOuter.push(pt);
  traceryOuter.push([lightW * 0.5 + 0.014, mullionTop]);
  // Sweep UP the right outer pointed arch and DOWN the left outer pointed arch back to start.
  const crownSegs = 20;
  for (let i = 0; i <= crownSegs; i++) {
    const rx = lerp(lightW * 0.5 + 0.014, 0, i / crownSegs);
    const ry = openingTop(lightW + 0.028, lightH + 0.024, 'pointed', rx, { y0: sillH - 0.002 });
    if (ry > mullionTop + 0.004) traceryOuter.push([rx, ry]);
  }
  for (let i = 1; i <= crownSegs; i++) {
    const lx = lerp(0, -lightW * 0.5 - 0.014, i / crownSegs);
    const ly = openingTop(lightW + 0.028, lightH + 0.024, 'pointed', lx, { y0: sillH - 0.002 });
    if (ly > mullionTop + 0.004) traceryOuter.push([lx, ly]);
  }

  // Sculpted 4-lobed Gothic cusped quatrefoil aperture punched cleanly through the unified tympanum slab.
  const qR = Math.min(lightW * 0.165, (sillH + lightH - subApexY) * 0.34);
  const qY = subApexY + qR * 1.06;
  const traceryHoles = [];
  if (qR > 0.055 && qY + qR < sillH + lightH - 0.06) {
    const qSegs = 48;
    const qHole = [];
    for (let i = 0; i < qSegs; i++) {
      const a = (i / qSegs) * TAU;
      const lobe = Math.abs(cos(2 * a));
      const r = qR * (0.62 + 0.38 * Math.pow(lobe, 0.52));
      qHole.push([cos(a) * r, qY + sin(a) * r]);
    }
    traceryHoles.push(qHole);
  }
  const tracerySlab = plate(K, g, stoneMat, traceryOuter, -0.026, 0.028, { holes: traceryHoles });
  tracerySlab.name = `${name}.tracerySlab`;

  // 3. Translucent Wet-Glazed Pane (strictly clipped to pointed-arch light) & Diamond Leaded Quarries.
  const glassOutline = openingPath(lightW + 0.012, lightH + 0.012, 'pointed', { y0: sillH - 0.002, segs: 24 });
  const rainGlassRough = createRainGlassTexture(823);
  const glassMat = K.m.fresnelGlass.clone();
  glassMat.name = 'gothic_rain_glass';
  glassMat.color.set('#141C2B');
  glassMat.roughnessMap = rainGlassRough;
  glassMat.envMapIntensity = 0.22;
  const glassPane = plate(K, g, glassMat, glassOutline, -0.003, 0.003);
  glassPane.name = `${name}.glass`;
  glassPane.userData.nxNoOcclude = true;
  glassPane.castShadow = false;
  glassPane.userData.nxNoShadow = true;
  glassPane.userData.nxShadowSet = true;

  // 3b. True 3D Recessed Exterior Stormy Vista Box (masked strictly behind pointed-arch aperture!).
  const vistaDepth = opts.vistaDepth ?? (isShearedSpire ? 1.5 : 0.44);
  const vistaBackZ = -dHalf - vistaDepth;
  const shearX = isShearedSpire ? (opts.vistaShearX ?? -0.78) : 0;
  const shearY = isShearedSpire ? (opts.vistaShearY ?? -0.62) : 0;
  let stormSkyMat = null;
  let rainInstanced = null;
  let rainSpecs = null;
  let treelineMat = null;
  let manorWingMat = null;

  if (includeVista) {
    // Closed dark exterior tunnel hood around the recessed vista (sheared along camera sightline when gothic_spire/ruined_abbey).
    const tunnelMat = K.mat('#06080D', 0.96, 0.0, { name: 'gothic_vista_tunnel' });
    const tunnelArch = openingPath(lightW + 0.024, lightH + 0.024, 'pointed', { y0: sillH - 0.006, segs: 24 });
    if (isShearedSpire) {
      buildShearedVistaTunnel(K, g, tunnelMat, tunnelArch, -dHalf + 0.02, vistaBackZ - 0.04, shearX, shearY, 0.044, 0.08, `${name}.vistaTunnel`);
    } else {
      const tunnel = moulding(K, g, tunnelMat, tunnelArch, barProfile(0, 0.044, vistaBackZ - 0.016, -dHalf + 0.02), { closed: true });
      tunnel.name = `${name}.vistaTunnel`;
      markVistaNoShadow(tunnel);
    }

    // Layer 3 (Deepest): Dark brooding storm sky & drifting thunderclouds on a watertight pointed-arch plate!
    stormSkyMat = new T.ShaderMaterial({
      name: 'gothic_storm_sky',
      uniforms: {
        uTime: { value: 0 },
        uWindX: { value: 0 },
        uLightning: { value: 0 },
        uRain: { value: 0.65 },
        uLoopPeriod: { value: 0 },
      },
      vertexShader: STORM_SKY_VERTEX,
      fragmentShader: STORM_SKY_FRAGMENT,
    });
    const skyScaleW = isShearedSpire ? lightW * 1.18 : lightW + 0.012;
    const skyScaleH = isShearedSpire ? lightH * 1.14 : lightH + 0.012;
    const skyOutline = isShearedSpire
      ? openingPath(skyScaleW, skyScaleH, 'pointed', { y0: sillH - lightH * 0.05, segs: 24 })
      : glassOutline;
    const skyPlate = plate(K, g, stormSkyMat, skyOutline, vistaBackZ - 0.012, vistaBackZ);
    if (isShearedSpire) {
      skyPlate.position.set(shearX * vistaDepth, shearY * vistaDepth, 0);
    }
    // Normalize planar UVs across [0..1] x [0..1] inside the pointed arch for clean cloud/moon projection.
    const spPos = skyPlate.geometry.attributes.position;
    const spUv = skyPlate.geometry.attributes.uv;
    for (let i = 0; i < spPos.count; i++) {
      spUv.setXY(i, (spPos.getX(i) + skyScaleW * 0.5) / skyScaleW, (spPos.getY(i) - sillH) / skyScaleH);
    }
    spUv.needsUpdate = true;
    skyPlate.name = `${name}.stormSky`;
    markVistaNoShadow(skyPlate);
    skyPlate.userData.nxNoBake = true;

    // Layer 2 / 3b silhouettes: sheared Gothic battlemented manor wing (0.8 m) + distant Gothic spire (1.38 m)
    // when `vista: 'gothic_spire' | 'ruined_abbey'`, or standard treeline silhouette otherwise.
    treelineMat = K.mat('#0B0F18', 0.96, 0.0, {
      name: 'gothic_treeline',
      emissive: '#1D2940',
      emissiveIntensity: 0.02,
      unique: true,
    });

    if (isShearedSpire) {
      // Mid-ground layer (depth 0.8 m): Distant Gothic battlemented manor wing silhouette.
      const wingDepth = 0.80;
      const wingZ = -dHalf - wingDepth;
      manorWingMat = K.mat('#0E121C', 0.94, 0.0, {
        name: 'gothic_vista_manor_wing',
        emissive: '#22314C',
        emissiveIntensity: 0.015,
        unique: true,
      });
      const wingW = lightW * 1.12;
      const wingBaseY = sillH - 0.04;
      const wingProfile = [
        [-0.52, 0.0], [-0.52, 0.34], [-0.46, 0.34], [-0.46, 0.39], [-0.41, 0.39], [-0.41, 0.34],
        [-0.36, 0.34], [-0.36, 0.39], [-0.31, 0.39], [-0.31, 0.34], [-0.26, 0.34],
        // Stepped Gothic gable wing
        [-0.22, 0.34], [-0.14, 0.52], [-0.06, 0.34],
        [0.02, 0.30], [0.08, 0.30], [0.08, 0.35], [0.14, 0.35], [0.14, 0.30],
        [0.20, 0.30], [0.20, 0.35], [0.26, 0.35], [0.26, 0.30], [0.34, 0.24], [0.52, 0.22], [0.52, 0.0],
      ];
      const wingPts = wingProfile.map(([fx, fy]) => [fx * wingW, wingBaseY + fy * lightH]);
      const wingMesh = plate(K, g, manorWingMat, wingPts, wingZ - 0.02, wingZ);
      wingMesh.position.set(shearX * wingDepth, shearY * wingDepth, 0);
      wingMesh.name = `${name}.vistaManorWing`;
      markVistaNoShadow(wingMesh);

      // Far layer (depth 1.38 m): Tall distant Gothic spire & dark storm-swept ridge silhouette.
      const spireDepth = Math.max(1.1, vistaDepth - 0.12);
      const spireZ = -dHalf - spireDepth;
      const spireW = lightW * 1.16;
      const spireProfile = [
        [-0.54, 0.0], [-0.54, 0.24], [-0.44, 0.34], [-0.36, 0.26], [-0.28, 0.38], [-0.20, 0.28],
        [-0.10, 0.32], [0.00, 0.30], [0.06, 0.34], [0.09, 0.44], [0.115, 0.44],
        // Slender Gothic cathedral spire reaching toward the veiled storm moon
        [0.14, 0.78], [0.165, 0.44], [0.19, 0.44], [0.22, 0.34],
        [0.30, 0.38], [0.38, 0.28], [0.46, 0.35], [0.54, 0.26], [0.54, 0.0],
      ];
      const spirePts = spireProfile.map(([fx, fy]) => [fx * spireW, wingBaseY + fy * lightH]);
      const spireMesh = plate(K, g, treelineMat, spirePts, spireZ - 0.02, spireZ);
      spireMesh.position.set(shearX * spireDepth, shearY * spireDepth, 0);
      spireMesh.name = `${name}.vistaSpire`;
      markVistaNoShadow(spireMesh);
    } else {
      const ridgePts = [[-lightW * 0.5, sillH - 0.002]];
      const ridgeProfile = [
        [-0.50, 0.24], [-0.43, 0.30], [-0.39, 0.23], [-0.33, 0.34], [-0.28, 0.22],
        // Distant Gothic manor gable + narrow turret spire peeking above the misty pine ridge
        [-0.22, 0.26], [-0.22, 0.36], [-0.15, 0.48], [-0.08, 0.36], [-0.04, 0.36],
        [-0.02, 0.56], [0.00, 0.36], [0.06, 0.24],
        // Jagged storm-swept pine trees along right ridge
        [0.14, 0.32], [0.19, 0.22], [0.26, 0.36], [0.32, 0.24], [0.38, 0.33],
        [0.44, 0.25], [0.50, 0.29],
      ];
      for (let i = 0; i < ridgeProfile.length; i++) {
        const rx = ridgeProfile[i][0] * lightW;
        const maxArchY = openingTop(lightW, lightH, 'pointed', rx, { y0: sillH }) - 0.14;
        const ry = Math.min(maxArchY, sillH + lightH * ridgeProfile[i][1]);
        ridgePts.push([rx, ry]);
      }
      ridgePts.push([lightW * 0.5, sillH - 0.002]);
      const ridgeMesh = plate(K, g, treelineMat, ridgePts, vistaBackZ + 0.09, vistaBackZ + 0.11);
      ridgeMesh.name = `${name}.distantTreeline`;
      markVistaNoShadow(ridgeMesh);
    }

    // Fine wind-driven slanted 3D falling rain filaments strictly behind the glass & lead cames!
    const RAIN_COUNT = 38;
    const rainGeo = new T.BoxGeometry(0.0018, 0.14, 0.0018);
    K.ensureOutward(rainGeo);
    const rainMat = K.mat('#B8D0EC', 0.18, 0.0, {
      name: 'gothic_rain_streak',
      emissive: '#8AA9D6',
      emissiveIntensity: 0.22,
      transparent: true,
      opacity: 0.30,
      depthWrite: false,
      unique: true,
    });
    rainInstanced = new T.InstancedMesh(rainGeo, rainMat, RAIN_COUNT);
    rainInstanced.name = `${name}.rainStreaks`;
    markVistaNoShadow(rainInstanced);
    rainInstanced.userData.nxNoBake = true;
    rainInstanced.userData.nxDynamic = true;
    g.add(rainInstanced);

    rainSpecs = Array.from({ length: RAIN_COUNT }, (_, i) => {
      const x = lerp(-lightW * 0.44, lightW * 0.44, hash01('rainX', i));
      const topLim = openingTop(lightW, lightH, 'pointed', x, { y0: sillH }) - 0.12;
      const depthMax = isShearedSpire ? 0.55 : Math.max(0.10, vistaDepth - 0.16);
      const depth = lerp(0.06, depthMax, hash01('rainZ', i));
      return {
        x,
        depth,
        topLim: Math.max(sillH + 0.22, topLim),
        z: -dHalf - depth,
        phase: hash01('rainP', i),
        speed: lerp(2.0, 3.8, hash01('rainS', i)),
        lenScale: lerp(0.55, 1.48, hash01('rainL', i)),
        widthScale: lerp(0.65, 1.25, hash01('rainW', i)),
      };
    });
  } else if (backdropColor) {
    // Lightweight flat twilight backdrop strictly clipped to the pointed arch when `vista: false`.
    const skyMat = K.mat(backdropColor, 0.92, 0.0, {
      name: 'gothic_sky_backdrop',
      emissive: backdropColor,
      emissiveIntensity: opts.backdropEmissive ?? 0.65,
    });
    const skyBacking = plate(K, g, skyMat, glassOutline, -dHalf + 0.008, -dHalf + 0.014);
    skyBacking.name = `${name}.skyBackdrop`;
    markVistaNoShadow(skyBacking);
  }

  // Diamond leaded cames clipped inside each lancet half below the sub-arch crown.
  const cames = [];
  const halfRect = (sx) => [
    sx < 0 ? -lightW * 0.5 + 0.006 : mullionW * 0.5,
    sx < 0 ? -mullionW * 0.5 : lightW * 0.5 - 0.006,
    sillH + 0.004,
    subApexY - 0.01,
  ];
  const subArchCeilingAt = (x, cx) => {
    const u = clamp(Math.abs(x - cx) / subHalfW, 0, 1);
    return mullionTop + subRise * Math.pow(Math.cos(u * PI * 0.5), 0.78) - 0.006;
  };
  for (const sx of [-1, 1]) {
    const rect = halfRect(sx);
    const cxBay = sx < 0 ? cxL : cxR;
    const [x0, x1, y0, y1] = rect;
    const px = (x1 - x0) / 4;
    const py = px * 1.45;
    const span = Math.ceil((x1 - x0) / px + (y1 - y0) / py) + 1;
    for (let i = -span; i <= span; i++) {
      for (const dirSign of [1, -1]) {
        const seg = clipLine([x0 + (i + 0.5) * px, y0], [px * dirSign, py], rect);
        if (!seg) continue;
        // Trim segment cleanly against the pointed lancet sub-arch soffit so cames never poke over stone.
        let p0 = seg[0];
        let p1 = seg[1];
        if (p0[1] > p1[1]) [p0, p1] = [p1, p0];
        const ceil0 = subArchCeilingAt(p0[0], cxBay);
        if (p0[1] >= ceil0) continue;
        let ceil1 = subArchCeilingAt(p1[0], cxBay);
        if (p1[1] > ceil1) {
          // Binary search intersection along segment with pointed sub-arch ceiling.
          let lo = 0;
          let hi = 1;
          for (let it = 0; it < 10; it++) {
            const mid = (lo + hi) * 0.5;
            const mx = lerp(p0[0], p1[0], mid);
            const my = lerp(p0[1], p1[1], mid);
            if (my <= subArchCeilingAt(mx, cxBay)) lo = mid; else hi = mid;
          }
          p1 = [lerp(p0[0], p1[0], lo), lerp(p0[1], p1[1], lo)];
        }
        if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 0.014) {
          cames.push(bar(K, g, ironMat, p0, p1, 0.0055, 0.0085, 0));
        }
      }
    }
  }
  // Slender cruciform diamond lead cames inside the upper quatrefoil aperture.
  if (qR > 0.055 && qY + qR < sillH + lightH - 0.06) {
    const qSpan = qR * 0.94;
    cames.push(bar(K, g, ironMat, [-qSpan, qY], [qSpan, qY], 0.0048, 0.008, 0));
    cames.push(bar(K, g, ironMat, [0, qY - qSpan], [0, qY + qSpan], 0.0048, 0.008, 0));
  }
  if (cames.length) fuse(K, g, cames, `${name}.leadCames`);

  // 4. Heavy Floor-Length Velvet Draperies & Wrought-Iron Rod Cleanly ABOVE Pointed-Arch Apex.
  let leftDrape = null;
  let rightDrape = null;
  const rodY = H + 0.165;
  const rodZ = dHalf + 0.058;
  const rodSpan = W + 0.56;
  const rodAnchor = K.anchor(g, `${name}.curtainRod`, 0, rodY, rodZ);

  if (includeDrapes) {
    const rodMesh = K.cyl(g, ironMat, 0, rodY, rodZ, 0.012, rodSpan, 14);
    rodMesh.rotation.z = PI / 2;
    rodMesh.name = `${name}.rod`;
    for (const sx of [-1, 1]) {
      // Wall brackets & Gothic spear-point rod finials.
      K.box(g, ironMat, sx * (W * 0.5 + 0.16), rodY, rodZ - 0.032, 0.022, 0.036, 0.064).name = `${name}.rodBracket${sx < 0 ? 'L' : 'R'}`;
      const finial = K.cyl(g, ironMat, sx * (rodSpan * 0.5 + 0.032), rodY, rodZ, 0.022, 0.072, 10, 0.002);
      finial.rotation.z = -sx * (PI / 2);
      finial.name = `${name}.rodFinial${sx < 0 ? 'L' : 'R'}`;
    }

    const panelMaxW = W * 0.62;
    const gatheredW = panelMaxW * drapeGather;
    // Floor-length heavy crimson drapes hanging all the way down to y = 0.01 m above the room floor!
    const sillAboveFloor = opts.sillHeight ?? Math.max(0, opts.y ?? 0);
    const dropLen = opts.drapeDrop ?? (rodY - 0.018 + sillAboveFloor - 0.01);
    const leftAnchor = K.anchor(g, `${name}.drapeL`, -W * 0.5 - 0.18, rodY - 0.018, rodZ);
    const rightAnchor = K.anchor(g, `${name}.drapeR`, W * 0.5 + 0.18, rodY - 0.018, rodZ);

    leftDrape = createDrape(K, leftAnchor, velvetMat, {
      w: panelMaxW,
      drop: dropLen,
      s: 1,
      folds: 6,
      fullness: 2.0,
      areal: 0.42,
      thickness: 0.004,
      back: 0.04,
      seed: (opts.seed ?? 7) + 1,
    });
    rightDrape = createDrape(K, rightAnchor, velvetMat, {
      w: panelMaxW,
      drop: dropLen,
      s: -1,
      folds: 6,
      fullness: 2.0,
      areal: 0.42,
      thickness: 0.004,
      back: 0.04,
      seed: (opts.seed ?? 7) + 2,
    });
    leftDrape.shape(gatheredW);
    rightDrape.shape(gatheredW);
    leftDrape.mesh.name = `${name}.velvetDrapeL`;
    rightDrape.mesh.name = `${name}.velvetDrapeR`;
    leftDrape.mesh.userData.nxDynamicVertices = true;
    rightDrape.mesh.userData.nxDynamicVertices = true;

    // Brass curtain rings along each heading.
    for (const [drape, anchorNode, tag] of [[leftDrape, leftAnchor, 'L'], [rightDrape, rightAnchor, 'R']]) {
      for (let i = 0; i <= drape.folds; i++) {
        const rx = drape.ring(i);
        const rMesh = K.ring(anchorNode, brassMat, rx, 0.018, 0, 0.018, 0.0035, 12, 6);
        rMesh.rotation.y = PI / 2;
        rMesh.rotation.x = 0;
        rMesh.name = `${name}.ring${tag}${i}`;
      }
    }
  }

  // 5. Optional Exterior Swaying Bare Autumn Branches (recessed cleanly inside the 3D storm vista).
  const branchDepth = isShearedSpire ? 0.30 : (includeVista ? 0.17 : (backdropColor ? -0.052 : 0.16));
  const branchZ = -dHalf - branchDepth;
  const exterior = includeBranches
    ? buildExteriorBranches(K, g, lightW * 0.92, lightH * 0.92, branchZ, name, {
        offsetX: isShearedSpire ? shearX * branchDepth : 0,
        offsetY: isShearedSpire ? shearY * branchDepth : 0,
        noShadow: true,
      })
    : null;

  const loopPeriod = opts.loopPeriod > 0 ? opts.loopPeriod : 0;

  // 6. Frame-Pure Zero-Allocation Storm Controllers (`setWind`, `setRain`, `setLightning`, `setTime`).
  const windSampleScratch = [0, 0, 0];
  let cachedWindSrc = null;
  let cachedAirFn = null;
  let cachedDrapeAirSrc = null;
  let cachedDrapeAirWrap = null;
  let currentWindX = 0.6;
  let currentLightning = 0;

  function setWind(t, airAt = null, windOpts = null) {
    const safeT = Number.isFinite(t) ? t : 0;
    const lpOpt = windOpts && windOpts.loopPeriod > 0 ? windOpts.loopPeriod : 0;
    const lp = lpOpt > 0 ? lpOpt : loopPeriod;
    const wrapT = lp > 0 ? (((safeT % lp) + lp) % lp) : safeT;
    const periodicT = lp > 0 && wrapT >= lp ? 0 : wrapT;
    const drapeScale = lp > 0 ? Math.max(1, Math.round(1.1 * lp)) / (1.1 * lp) : 1;
    const drapeT = periodicT * drapeScale;
    let drapeAir = airAt;
    if (lp > 0 && airAt && drapeScale !== 1) {
      if (airAt !== cachedDrapeAirSrc) {
        const baseFn = airVelocity(airAt);
        cachedDrapeAirSrc = airAt;
        cachedDrapeAirWrap = baseFn
          ? (x, y, z, dt, out) => baseFn(x, y, z, dt / drapeScale, out)
          : null;
      }
      drapeAir = cachedDrapeAirWrap;
    }
    if (leftDrape) leftDrape.air(drapeT, drapeAir);
    if (rightDrape) rightDrape.air(drapeT, drapeAir);
    if (airAt !== cachedWindSrc) {
      cachedAirFn = airVelocity(airAt);
      cachedWindSrc = airAt;
    }
    let gustX = 0;
    let gustZ = 0;
    if (cachedAirFn) {
      cachedAirFn(g.position.x, g.position.y + H * 0.5, g.position.z - dHalf - 0.24, periodicT, windSampleScratch);
      gustX = clamp(windSampleScratch[0], -6, 6);
      gustZ = clamp(windSampleScratch[2], -6, 6);
    }
    currentWindX = gustX;
    if (stormSkyMat) {
      stormSkyMat.uniforms.uLoopPeriod.value = lp;
      stormSkyMat.uniforms.uTime.value = periodicT;
      stormSkyMat.uniforms.uWindX.value = gustX;
    }
    if (exterior) {
      updateBranchSway(exterior.swayPivots, periodicT, lp, gustX, gustZ);
    }
  }

  function setRain(t, intensity = 0.7, rainOpts = null) {
    const safeT = Number.isFinite(t) ? t : 0;
    const lpOpt = rainOpts && rainOpts.loopPeriod > 0 ? rainOpts.loopPeriod : 0;
    const lp = lpOpt > 0 ? lpOpt : loopPeriod;
    const wrapT = lp > 0 ? (((safeT % lp) + lp) % lp) : safeT;
    const periodicT = lp > 0 && wrapT >= lp ? 0 : wrapT;
    const v = clamp(Number.isFinite(intensity) ? intensity : 0, 0, 1);
    if (stormSkyMat) {
      stormSkyMat.uniforms.uLoopPeriod.value = lp;
      stormSkyMat.uniforms.uTime.value = periodicT;
      stormSkyMat.uniforms.uRain.value = v;
    }
    // Subtle wet raindrop glaze shift on the antique leaded panes (low opacity keeps dark night exterior genuinely dark!).
    glassMat.opacity = 0.055 + 0.035 * v;
    glassMat.roughness = 0.62 - 0.20 * v;

    if (rainInstanced && rainSpecs) {
      updateRainStreaks(rainInstanced, rainSpecs, periodicT, lp, v, currentWindX, currentLightning, lightW, sillH, isShearedSpire, shearX, shearY);
    }
  }

  function setLightning(intensity = 0) {
    const v = clamp(Number.isFinite(intensity) ? intensity : 0, 0, 1);
    currentLightning = v;
    if (stormSkyMat) stormSkyMat.uniforms.uLightning.value = v;
    if (treelineMat) treelineMat.emissiveIntensity = 0.02 + 0.18 * v;
    if (manorWingMat) manorWingMat.emissiveIntensity = 0.015 + 0.14 * v;
    if (rainInstanced) {
      rainInstanced.material.emissiveIntensity = 0.20 + 0.78 * v;
    }
  }

  function setTime(t, state = null) {
    setWind(t, state?.wind ?? null, state);
    setLightning(state?.lightning ?? 0);
    setRain(t, state?.rain ?? 0.65, state);
  }

  // Initialize deterministic rain & lightning state at t = 0.
  setLightning(opts.lightning ?? 0);
  setRain(0, opts.rain ?? 0.65);

  // 7. Surface & Anchor Contracts (stone sill ledge ready for props or perched birds).
  const sillTopY = sillH;
  const sillZ = 0.032;
  tagSurface(g, {
    id: `${name}.sill`,
    type: 'ledge',
    topY: sillTopY,
    rect: { minX: -W * 0.48, maxX: W * 0.48, minZ: -dHalf * 0.2, maxZ: dHalf + 0.07 },
    edges: { minZ: 'bounded', maxZ: 'free', minX: 'bounded', maxX: 'bounded' },
  });

  tagAnchors(g, {
    rest: {
      name: 'sillLedge',
      at: [0, sillTopY, sillZ],
      y: [0, 1, 0],
      z: [0, 0, 1],
      kind: 'hand',
      width: W * 0.84,
      depth: 0.09,
    },
  });

  const sillAnchor = K.anchor(g, `${name}.sillCenter`, 0, sillTopY, sillZ);
  const centerAnchor = K.anchor(g, `${name}.center`, 0, H * 0.5, 0);

  return expose(
    g,
    { setWind, setRain, setLightning, setTime },
    {
      sill: sillAnchor,
      center: centerAnchor,
      curtainRod: rodAnchor,
    },
    {
      width: W,
      height: H,
      wallDepth,
      mullionWidth: mullionW,
      sillTopY,
      hasDrapes: includeDrapes,
      hasBranches: includeBranches,
      hasVista: includeVista,
      vistaStyle: isShearedSpire ? 'gothic_spire' : (includeVista ? 'standard' : 'none'),
    },
  );
}

// ── 2. Carved Gothic Revival Bookcase with Batched Leather Folios ────────────

/**
 * Creates a tall carved dark walnut Gothic Revival bookcase with pointed-arch crown mouldings,
 * lower panelled cupboard base, 5–6 shelves packed with varied leather-bound antique folios &
 * gilt spine bands (batched per material), and named shelf surface anchors.
 */
export function createGothicBookcase(K, parent, opts = {}) {
  const W = opts.width ?? 1.24;
  const D = opts.depth ?? 0.40;
  const H = opts.height ?? 2.68;
  const shelfCount = clamp(Math.round(opts.shelves ?? 5), 4, 6);
  const seed = opts.seed ?? 42;
  const includeBooks = opts.includeBooks !== false;
  const name = uid('GothicBookcase', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const walnutMap = createWoodGrainTexture(opts.color || '#3D2A1E', '#1B110B', 613, [1.5, 2.2], 1.12);
  const darkWalnutMap = createWoodGrainTexture('#291B13', '#120B08', 619, [1.4, 2.0], 1.05);
  const brassTex = createTarnishedBrassTexture(709);

  const walnutMat = K.mat('#FFFFFF', 0.48, 0.03, { name: 'gothic_walnut', map: walnutMap });
  const darkWalnutMat = K.mat('#FFFFFF', 0.54, 0.03, { name: 'gothic_walnut_dark', map: darkWalnutMap });
  const brassMat = K.mat('#FFFFFF', 1.0, 0.76, { name: 'folio_gilt', map: brassTex.map, roughnessMap: brassTex.roughnessMap });

  const baseH = 0.52;
  const crownZoneH = 0.24;
  const sideT = 0.036;
  const backT = 0.020;
  const shelfT = 0.026;
  const innerW = W - sideT * 2;
  const innerD = D - backT - 0.022;
  const topShelfCeiling = H - crownZoneH;

  // 1. Lower Cupboard Plinth Base (0 .. baseH) with Recessed Linenfold Doors & Brass Ring Pulls.
  K.roundedBox(g, darkWalnutMat, 0, 0.038, 0, W + 0.024, 0.076, D + 0.02, { radius: 0.004, segments: 2 }).name = `${name}.plinthFoot`;
  K.boxOn(g, walnutMat, 0, 0.076, 0, W, baseH - 0.11, D).name = `${name}.cupboardBody`;
  K.roundedBox(g, darkWalnutMat, 0, baseH - 0.018, 0.008, W + 0.032, 0.036, D + 0.028, { radius: 0.004, segments: 2 }).name = `${name}.waistLedge`;

  const doorW = (W - 0.10) * 0.5;
  const doorH = baseH - 0.14;
  const handleAnchors = [];
  for (const sx of [-1, 1]) {
    const dx = sx * (doorW * 0.5 + 0.012);
    K.roundedBox(g, darkWalnutMat, dx, 0.095 + doorH * 0.5, D * 0.5 + 0.006, doorW - 0.014, doorH, 0.016, { radius: 0.003, segments: 2 }).name = `${name}.cupboardDoor${sx < 0 ? 'L' : 'R'}`;
    // Pointed-arch recessed relief on each cupboard door (rise bounded cleanly inside door panel).
    const dArch = openingPath(doorW * 0.62, doorH * 0.72, 'pointed', {
      y0: 0.14,
      rise: doorH * 0.32,
      segs: 12,
    }).map(([px, py]) => [px + dx, py]);
    moulding(K, g, walnutMat, dArch, barProfile(-0.006, 0.006, D * 0.5 + 0.012, D * 0.5 + 0.022), { closed: false }).name = `${name}.doorArch${sx < 0 ? 'L' : 'R'}`;

    const pullX = sx * 0.056;
    const pullY = 0.095 + doorH * 0.56;
    const pullZ = D * 0.5 + 0.022;
    const rPull = K.ring(g, brassMat, pullX, pullY, pullZ, 0.016, 0.0035, 14, 6);
    rPull.rotation.x = 0;
    rPull.name = `${name}.doorPull${sx < 0 ? 'L' : 'R'}`;
    handleAnchors.push({
      name: sx < 0 ? 'leftCupboardPull' : 'rightCupboardPull',
      at: [pullX, pullY, pullZ],
      y: [0, 1, 0],
      z: [0, 0, 1],
      kind: 'ring',
      motion: 'pull',
      arm: 0,
      min: 0,
      max: 0.02,
      radius: 0.016,
      length: 0.032,
      handPose: 'writing_pinch',
    });
  }

  // 2. Upper Carcass: Back Panel, Stepped Gothic Buttress Side Pilasters & Cornice Crown.
  const upperH = topShelfCeiling - baseH;
  K.boxOn(g, darkWalnutMat, 0, baseH, -D * 0.5 + backT * 0.5, W - 0.02, upperH + crownZoneH * 0.65, backT).name = `${name}.backPanel`;
  for (const sx of [-1, 1]) {
    const px = sx * (W * 0.5 - sideT * 0.5);
    K.boxOn(g, walnutMat, px, baseH, 0, sideT, upperH + crownZoneH * 0.65, D).name = `${name}.side${sx < 0 ? 'L' : 'R'}`;
    // Moulded front buttress strip with stepped Gothic cap.
    K.roundedBox(g, darkWalnutMat, sx * (W * 0.5 - 0.016), baseH + upperH * 0.5, D * 0.5 + 0.008, 0.044, upperH + 0.04, 0.024, { radius: 0.003, segments: 2 }).name = `${name}.pilaster${sx < 0 ? 'L' : 'R'}`;
  }

  // Carved Gothic pointed-arch valence frieze below the cornice.
  const archCount = 3;
  const bayW = innerW / archCount;
  for (let i = 0; i < archCount; i++) {
    const bx = -innerW * 0.5 + (i + 0.5) * bayW;
    const pts = openingPath(bayW * 0.92, 0.14, 'pointed', { y0: topShelfCeiling - 0.05, segs: 14 }).map(([px, py]) => [px + bx, py]);
    moulding(K, g, darkWalnutMat, pts, barProfile(-0.014, 0.014, D * 0.5 - 0.024, D * 0.5 + 0.014), { closed: false }).name = `${name}.crownArch${i}`;
  }

  // Stepped Gothic Cornice & Corner Pinnacles.
  K.boxOn(g, walnutMat, 0, topShelfCeiling + 0.06, 0, W + 0.02, 0.09, D + 0.02).name = `${name}.frieze`;
  K.roundedBox(g, darkWalnutMat, 0, H - 0.045, 0.012, W + 0.08, 0.052, D + 0.064, { radius: 0.005, segments: 2 }).name = `${name}.cornice`;
  const pinnacleGeo = turnedGeometry(K, [
    [0, 0],
    [0.024, 0, null, 1],
    [0.020, 0.024],
    [0.012, 0.062],
    [0.005, 0.092],
    [0, 0.105],
  ], 10);
  for (const sx of [-1, 1]) {
    K.solid(K.mesh(g, pinnacleGeo, darkWalnutMat, sx * (W * 0.5 + 0.014), H - 0.022, D * 0.5 + 0.014)).name = `${name}.pinnacle${sx < 0 ? 'L' : 'R'}`;
  }

  // 3. Graduated Shelves & Deterministically Seeded Batched Antique Folios.
  const shelfAnchors = [];
  const shelfSurfaceIds = [];
  const shelfUsableSpan = topShelfCeiling - 0.04 - baseH;
  const bookMats = [
    K.mat('#FFFFFF', 0.78, 0.02, { name: 'folio_oxblood', map: createLeatherBindingTexture('#582622', 733) }),
    K.mat('#FFFFFF', 0.80, 0.02, { name: 'folio_umber', map: createLeatherBindingTexture('#412E22', 739) }),
    K.mat('#FFFFFF', 0.80, 0.02, { name: 'folio_indigo', map: createLeatherBindingTexture('#28303E', 743) }),
    K.mat('#FFFFFF', 0.76, 0.0, { name: 'folio_vellum', map: createLeatherBindingTexture('#A09278', 751) }),
  ];
  const pagesMat = K.mat('#C6BA9F', 0.86, 0.0, { name: 'folio_pages' });
  const coverBuckets = bookMats.map(() => []);
  const pageMeshes = [];
  const giltMeshes = [];

  for (let sIdx = 0; sIdx < shelfCount; sIdx++) {
    const f0 = sIdx / shelfCount;
    const f1 = (sIdx + 1) / shelfCount;
    // Slight weighting so lower shelves are slightly taller for large folios.
    const yBottom = baseH + shelfUsableSpan * Math.pow(f0, 0.92);
    const yNext = baseH + shelfUsableSpan * Math.pow(f1, 0.92);
    const topY = sIdx === 0 ? baseH : yBottom + shelfT;
    const clearH = yNext - topY - 0.016;

    if (sIdx > 0) {
      K.boxOn(g, walnutMat, 0, yBottom, 0.006, innerW + 0.004, shelfT, innerD).name = `${name}.shelf${sIdx}`;
    }

    const surf = tagSurface(g, {
      id: `${name}.shelf_${sIdx}`,
      type: 'shelf',
      topY,
      rect: { minX: -innerW * 0.5, maxX: innerW * 0.5, minZ: -D * 0.5 + backT + 0.004, maxZ: D * 0.5 - 0.016 },
      edges: { minZ: 'bounded', maxZ: 'free', minX: 'bounded', maxX: 'bounded' },
    });
    shelfSurfaceIds.push(surf.id);
    shelfAnchors.push(K.anchor(g, `${name}.shelfAnchor_${sIdx}`, 0, topY, 0.02));

    if (!includeBooks) continue;

    // Pack varied antique leather folios across each shelf with occasional subtle tilt & gaps.
    let cursorX = -innerW * 0.5 + 0.014;
    const maxX = innerW * 0.5 - 0.014;
    let bookIdx = 0;
    while (cursorX < maxX - 0.036) {
      const hKey = `${seed}.s${sIdx}.b${bookIdx}`;
      // Occasional small breathing gap or leaning end-book.
      if (bookIdx > 4 && hash01(hKey, 11) > 0.88 && cursorX < maxX - 0.14) {
        cursorX += 0.045 + 0.035 * hash01(hKey, 12);
      }
      const thick = lerp(0.022, 0.052, hash01(hKey, 1));
      if (cursorX + thick > maxX) break;
      const bH = clamp(clearH * lerp(0.64, 0.92, hash01(hKey, 2)), 0.15, clearH - 0.012);
      const bD = clamp(innerD * lerp(0.66, 0.86, hash01(hKey, 3)), 0.16, innerD - 0.02);
      const matIdx = Math.floor(hash01(hKey, 4) * bookMats.length) % bookMats.length;
      const zFront = D * 0.5 - 0.024 - 0.028 * hash01(hKey, 5);
      const zCenter = zFront - bD * 0.5;
      const cx = cursorX + thick * 0.5;

      // Subtle tilt on final book before a gap.
      const willGap = hash01(`${seed}.s${sIdx}.b${bookIdx + 1}`, 11) > 0.88;
      const tilt = willGap && cursorX + thick + 0.04 < maxX ? -0.11 : 0;

      const body = K.box(g, bookMats[matIdx], cx, topY + bH * 0.5, zCenter, thick - 0.002, bH, bD);
      if (tilt !== 0) {
        body.rotation.z = tilt;
        body.position.x += Math.abs(sin(tilt)) * bH * 0.5;
        body.position.y -= (1 - cos(tilt)) * bH * 0.45;
      }
      coverBuckets[matIdx].push(body);

      // Pale recessed page block inset on top edge.
      const pg = K.box(g, pagesMat, body.position.x, body.position.y + 0.001, zCenter - 0.005, Math.max(0.008, thick - 0.009), bH - 0.008, bD - 0.014);
      pg.rotation.z = tilt;
      pageMeshes.push(pg);

      // Raised gilt spine bands (2-3 per leather volume) catching warm study light!
      const bands = hash01(hKey, 6) > 0.45 ? 3 : 2;
      for (let bi = 0; bi < bands; bi++) {
        const bf = bands === 3 ? [0.22, 0.52, 0.80][bi] : [0.28, 0.74][bi];
        const by = topY + bH * bf;
        const bx = cx + (tilt !== 0 ? (bf * bH * -sin(tilt)) : 0);
        const gilt = K.box(g, brassMat, bx, by, zFront + 0.0018, Math.max(0.012, thick - 0.004), 0.0045, 0.003);
        gilt.rotation.z = tilt;
        giltMeshes.push(gilt);
      }

      cursorX += thick + (tilt !== 0 ? 0.024 : 0.002);
      bookIdx++;
    }
  }

  // Fuse all folio meshes per material so 80+ books cost only ~6 draw calls while keeping every book a closed shell!
  for (let i = 0; i < coverBuckets.length; i++) {
    if (coverBuckets[i].length) fuse(K, g, coverBuckets[i], `${name}.folios_${i}`);
  }
  if (pageMeshes.length) fuse(K, g, pageMeshes, `${name}.folioPages`);
  if (giltMeshes.length) fuse(K, g, giltMeshes, `${name}.folioGilt`);

  const corniceSurf = tagSurface(g, {
    id: `${name}.corniceTop`,
    type: 'ledge',
    topY: H - 0.019,
    rect: { minX: -W * 0.48, maxX: W * 0.48, minZ: -D * 0.46, maxZ: D * 0.46 },
    edges: { minZ: 'wall_backed', maxZ: 'free', minX: 'free', maxX: 'free' },
  });

  const solids = [
    solidSpan('cupboard', -W / 2, W / 2, 0, baseH, -D / 2, D / 2),
    solidSpan('back', -W / 2, W / 2, baseH, H, -D / 2, -D / 2 + backT),
    solidSpan('sideL', -W / 2, -W / 2 + sideT, baseH, H, -D / 2, D / 2),
    solidSpan('sideR', W / 2 - sideT, W / 2, baseH, H, -D / 2, D / 2),
    solidSpan('cornice', -W / 2 - 0.04, W / 2 + 0.04, topShelfCeiling, H, -D / 2 - 0.02, D / 2 + 0.04),
  ];

  tagFurniture(g, {
    id: name,
    kind: 'bookcase',
    solids,
    wallBacked: opts.wallBacked,
    ...bodySpec(g, GOTHIC_STUDY_VARIANTS['storage.gothic_bookcase']),
  });

  tagAnchors(g, { handle: handleAnchors });
  const corniceTopAnchor = K.anchor(g, `${name}.corniceTop`, 0, H - 0.019, 0);

  return expose(
    g,
    {},
    {
      shelves: shelfAnchors,
      corniceTop: corniceTopAnchor,
    },
    {
      width: W,
      depth: D,
      height: H,
      shelfCount,
      shelfSurfaceIds,
      corniceSurfaceId: corniceSurf.id,
      variantId: 'storage.gothic_bookcase',
    },
  );
}

// ── 3. Carved Stone Gothic Fireplace Hearth ──────────────────────────────────

/**
 * Creates a carved dark stone/slate Gothic arched hearth mantel with wrought-iron andirons,
 * charred split logs, glowing ember bed hooks for `createEmbers()` / `createFlameBody()`,
 * and tagged mantel surface anchors.
 */
export function createGothicFireplace(K, parent, opts = {}) {
  const W = opts.width ?? 1.32;
  const D = opts.depth ?? 0.56;
  const H = opts.height ?? 1.56;
  const name = uid('GothicFireplace', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const stoneTex = createAshlarStoneTexture(opts.stoneColor || '#333136', '#19181B', 659, [1.8, 1.8]);
  // Monolithic honed dark stone/slate slab (zero brick mortar courses!) for mantel, hearthstone & carved arch trim.
  const honedSlateTex = createHonedSlateTexture('#2B2A2F', '#1D1C21', 667, [1.0, 1.0]);
  const charMap = createWoodGrainTexture('#251C17', '#0E0A09', 631, [1.2, 2.4], 1.2);
  const emberTex = createHearthEmberTexture(809);

  const stoneMat = K.mat('#FFFFFF', 1.0, 0.03, { name: 'hearth_stone', map: stoneTex.map, roughnessMap: stoneTex.roughnessMap });
  const slateMat = K.mat('#FFFFFF', 1.0, 0.04, { name: 'hearth_slate', map: honedSlateTex.map, roughnessMap: honedSlateTex.roughnessMap });
  const sootMat = K.mat('#171516', 0.94, 0.0, { name: 'hearth_soot' });
  const ironMat = K.mat('#1D1B1C', 0.52, 0.66, { name: 'hearth_iron' });
  const charMat = K.mat('#FFFFFF', 0.92, 0.0, { name: 'hearth_char', map: charMap });
  const emberMat = K.mat('#FFFFFF', 0.84, 0.0, {
    name: 'hearth_ember',
    map: emberTex.map,
    emissive: '#FF5B1F',
    emissiveMap: emberTex.emissiveMap,
    emissiveIntensity: (opts.glow ?? 0.65) * 1.15,
    unique: true,
  });

  const hearthH = 0.045;
  const openW = W * 0.58;
  const openH = H * 0.56;
  const jambW = (W - openW) * 0.5;
  const mantelH = 0.072;
  const mantelTopY = H;
  const bodyD = D * 0.74;
  const bodyBackZ = -D * 0.5;
  const bodyFrontZ = bodyBackZ + bodyD;

  // 1. Beveled Dark Slate Hearthstone Slab flush at y = 0..hearthH.
  K.roundedBox(g, slateMat, 0, hearthH * 0.5, 0.03, W + 0.14, hearthH, D + 0.10, { radius: 0.005, segments: 2 }).name = `${name}.hearthSlab`;

  // 2. Heavy Carved Stone Jamb Piers, Tudor-Pointed Arch Lintel & Deep Firebox.
  const fireboxH = H - hearthH - mantelH;
  const backWallT = 0.09;
  K.boxOn(g, sootMat, 0, hearthH, bodyBackZ + backWallT * 0.5, W - 0.06, fireboxH, backWallT).name = `${name}.fireback`;
  // Decorative cast-iron relief fireback plate inside hearth.
  K.roundedBox(g, ironMat, 0, hearthH + openH * 0.44, bodyBackZ + backWallT + 0.012, openW * 0.76, openH * 0.76, 0.022, { radius: 0.004, segments: 2 }).name = `${name}.ironFireback`;

  for (const sx of [-1, 1]) {
    const jx = sx * (openW * 0.5 + jambW * 0.5);
    K.roundedBox(g, stoneMat, jx, hearthH + fireboxH * 0.5, bodyBackZ + bodyD * 0.5, jambW, fireboxH, bodyD, { radius: 0.006, segments: 2 }).name = `${name}.jamb${sx < 0 ? 'L' : 'R'}`;
    // Chamfered Gothic pier plinth & corbel capital.
    K.roundedBox(g, slateMat, jx, hearthH + 0.09, bodyFrontZ - 0.02, jambW + 0.022, 0.18, 0.14, { radius: 0.004, segments: 2 }).name = `${name}.jambBase${sx < 0 ? 'L' : 'R'}`;
    K.roundedBox(g, stoneMat, jx, mantelTopY - mantelH - 0.08, bodyFrontZ + 0.02, jambW * 0.65, 0.16, 0.14, { radius: 0.005, segments: 2 }).name = `${name}.corbel${sx < 0 ? 'L' : 'R'}`;
  }

  // Tudor-pointed arch lintel frieze across the top of the hearth opening.
  const archRiseH = 0.16;
  const archStartY = hearthH + openH - archRiseH;
  const archPath = openingPath(openW, openH, 'pointed', { y0: hearthH, rise: archRiseH, segs: 20 });
  moulding(K, g, slateMat, archPath, barProfile(-0.004, 0.056, bodyFrontZ - 0.08, bodyFrontZ + 0.028), { closed: false, block: true }).name = `${name}.archMoulding`;

  // Upper breast masonry wall above the Tudor arch up to the mantel shelf.
  const breastBottom = hearthH + openH - 0.01;
  const breastH = Math.max(0.12, mantelTopY - mantelH - breastBottom);
  K.boxOn(g, stoneMat, 0, breastBottom, bodyBackZ + bodyD * 0.5, openW + 0.04, breastH, bodyD).name = `${name}.lintelBreast`;
  // Three recessed Gothic quatrefoil/shield panels across the over-mantel frieze.
  for (const fx of [-0.30, 0, 0.30]) {
    K.roundedBox(g, slateMat, fx, breastBottom + breastH * 0.5, bodyFrontZ + 0.006, 0.18, Math.min(0.16, breastH * 0.66), 0.016, { radius: 0.004, segments: 2 }).name = `${name}.friezePanel`;
  }

  // Carved Heavy Mantel Shelf (topY = H).
  K.roundedBox(g, slateMat, 0, mantelTopY - mantelH * 0.5, bodyBackZ + bodyD * 0.5 + 0.035, W + 0.16, mantelH, bodyD + 0.12, { radius: 0.006, segments: 2 }).name = `${name}.mantelShelf`;

  // 3. Wrought-Iron Heraldic Andirons (Fire-Dogs) & Charred Split Logs.
  const andironZ = bodyFrontZ - 0.06;
  for (const sx of [-1, 1]) {
    const ax = sx * (openW * 0.30);
    // Splayed arched iron feet + upright standard + Gothic ring finial.
    const footGeo = sweepGeometry(K, [
      [ax - 0.055, hearthH + 0.008, andironZ + 0.035],
      [ax, hearthH + 0.062, andironZ],
      [ax + 0.055, hearthH + 0.008, andironZ + 0.035],
    ], { width: 0.018, thick: 0.014, side: [0, 0, 1], radial: 8, tubular: 12 });
    K.solid(K.mesh(g, footGeo, ironMat)).name = `${name}.andironFoot${sx < 0 ? 'L' : 'R'}`;
    K.cylOn(g, ironMat, ax, hearthH + 0.05, andironZ, 0.014, 0.27, 10, 0.010).name = `${name}.andironPost${sx < 0 ? 'L' : 'R'}`;
    const finial = K.ring(g, ironMat, ax, hearthH + 0.34, andironZ, 0.028, 0.0065, 14, 6);
    finial.rotation.x = 0;
    finial.name = `${name}.andironFinial${sx < 0 ? 'L' : 'R'}`;
    // Horizontal billet bar extending into the firebox to hold logs.
    K.box(g, ironMat, ax, hearthH + 0.085, andironZ - 0.14, 0.022, 0.022, 0.28).name = `${name}.andironBar${sx < 0 ? 'L' : 'R'}`;
  }

  // Charred split oak logs resting across the iron grate bars.
  const fireZ = bodyBackZ + backWallT + 0.15;
  const logSpecs = [
    { x: 0, y: hearthH + 0.125, z: fireZ - 0.02, r: 0.044, l: 0.46, ry: 0.12, rz: PI / 2 + 0.03 },
    { x: -0.02, y: hearthH + 0.128, z: fireZ + 0.055, r: 0.038, l: 0.42, ry: -0.18, rz: PI / 2 - 0.04 },
    { x: 0.03, y: hearthH + 0.188, z: fireZ + 0.01, r: 0.034, l: 0.38, ry: 0.34, rz: PI / 2 + 0.14 },
  ];
  for (let i = 0; i < logSpecs.length; i++) {
    const ls = logSpecs[i];
    const log = K.cyl(g, charMat, ls.x, ls.y, ls.z, ls.r, ls.l, 12, ls.r * 0.92);
    log.rotation.set(0, ls.ry, ls.rz);
    log.name = `${name}.log${i}`;
  }

  // Sculpted volcanic charred-coal bed with glowing incandescent molten fissures (frame-pure `api.setGlow`).
  const emberMound = K.solid(K.mesh(g, beadGeometry(0.21, 0.038, 0.125, 18), emberMat, 0, hearthH + 0.014, fireZ));
  emberMound.name = `${name}.emberMound`;
  emberMound.userData.nxNoBake = true;
  // Irregular charred coal chunks & dark cinder blocks nestled around the glowing crevices for realistic depth!
  for (let i = 0; i < 11; i++) {
    const a = (i / 11) * TAU + 0.25;
    const rad = i < 2 ? 0.025 + i * 0.02 : 0.068 + 0.065 * hash01('coalR', i);
    const ex = cos(a) * rad * 1.42;
    const ez = fireZ + sin(a) * rad * 0.68;
    const sx = 0.018 + 0.018 * hash01('coalW', i);
    const sy = 0.012 + 0.014 * hash01('coalH', i);
    const sz = 0.016 + 0.016 * hash01('coalD', i);
    const isGlowing = i % 3 === 1;
    const coal = K.solid(K.mesh(g, beadGeometry(sx, sy, sz, 7), isGlowing ? emberMat : charMat, ex, hearthH + 0.028 + sy * 0.35, ez));
    coal.rotation.set((hash01('crx', i) - 0.5) * 0.45, a, (hash01('crz', i) - 0.5) * 0.45);
    coal.name = `${name}.coal${i}`;
    coal.userData.nxNoBake = true;
  }

  const fireCenterAnchor = K.anchor(g, `${name}.fireCenter`, 0, hearthH + 0.18, fireZ);
  const emberBedAnchor = K.anchor(g, `${name}.emberBed`, 0, hearthH + 0.04, fireZ);
  const mantelTopAnchor = K.anchor(g, `${name}.mantelTop`, 0, mantelTopY, bodyBackZ + bodyD * 0.5 + 0.035);

  if (opts.emit !== false) {
    tagEmitter(g, {
      id: `${name}.hearthLight`,
      source: 'hearth',
      anchor: fireCenterAnchor,
      lumens: opts.lumens ?? 120,
      priority: opts.priority ?? 85,
      state: { on: (opts.glow ?? 0.65) > 0.01, level: opts.glow ?? 0.65 },
    });
  }

  function setGlow(intensity) {
    const v = clamp(intensity, 0, 1.5);
    emberMat.emissiveIntensity = v * 1.15;
    if (g.userData.emitters?.[0]) {
      g.userData.emitters[0].state.on = v > 0.01;
      g.userData.emitters[0].state.level = clamp(v, 0, 2);
    }
  }

  // 4. Surfaces, Furniture Solids & Anchors.
  const mantelSurf = tagSurface(g, {
    id: `${name}.mantelTop`,
    type: 'ledge',
    topY: mantelTopY,
    rect: { minX: -W * 0.54, maxX: W * 0.54, minZ: bodyBackZ, maxZ: bodyFrontZ + 0.09 },
    edges: { minZ: 'wall_backed', maxZ: 'free', minX: 'free', maxX: 'free' },
  });
  const hearthSurf = tagSurface(g, {
    id: `${name}.hearthSlab`,
    type: 'floor',
    topY: hearthH,
    rect: { minX: -W * 0.52, maxX: W * 0.52, minZ: bodyBackZ, maxZ: D * 0.5 + 0.05 },
    edges: { minZ: 'wall_backed', maxZ: 'free', minX: 'free', maxX: 'free' },
  });

  const solids = [
    solidSpan('hearthSlab', -W / 2 - 0.07, W / 2 + 0.07, 0, hearthH, -D / 2 - 0.02, D / 2 + 0.08),
    solidSpan('jambL', -W / 2, -openW / 2, hearthH, mantelTopY - mantelH, bodyBackZ, bodyFrontZ),
    solidSpan('jambR', openW / 2, W / 2, hearthH, mantelTopY - mantelH, bodyBackZ, bodyFrontZ),
    solidSpan('breast', -W / 2, W / 2, breastBottom, mantelTopY, bodyBackZ, bodyFrontZ + 0.09),
  ];

  tagFurniture(g, {
    id: name,
    kind: 'fireplace',
    solids,
    wallBacked: opts.wallBacked,
    ...bodySpec(g, GOTHIC_STUDY_VARIANTS['wall.gothic_fireplace']),
  });

  tagAnchors(g, {
    rest: {
      name: 'mantelTop',
      at: [0, mantelTopY, bodyBackZ + bodyD * 0.5 + 0.035],
      y: [0, 1, 0],
      z: [0, 0, 1],
      kind: 'hand',
      width: W * 0.9,
      depth: bodyD * 0.75,
    },
    ember: {
      at: [0, hearthH + 0.14, fireZ],
      y: [0, 1, 0],
      z: [0, 0, 1],
      radius: 0.15,
    },
  });

  return expose(
    g,
    { setGlow },
    {
      fireCenter: fireCenterAnchor,
      emberBed: emberBedAnchor,
      mantelTop: mantelTopAnchor,
    },
    {
      width: W,
      depth: D,
      height: H,
      mantelTopY,
      hearthH,
      mantelSurfaceId: mantelSurf.id,
      hearthSurfaceId: hearthSurf.id,
      variantId: 'wall.gothic_fireplace',
    },
  );
}

// ── 4. Brass Signet & Scarlet Wax Seal Kit ───────────────────────────────────

/**
 * Creates a desktop wax-seal stationery kit:
 *   - Turned ebony-handled brass signet stamp (tagged with `grips` anchor!).
 *   - Rectangular scarlet sealing-wax stick with melted beveled tip.
 *   - Folded aged parchment letter sealed with a raised scarlet wax seal disc.
 *
 * Rests flush on local `y = 0`.
 */
export function createWaxSealKit(K, parent, opts = {}) {
  const name = uid('WaxSealKit', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const ebonyMap = createWoodGrainTexture('#261F1F', '#100D0E', 607, [1.2, 1.8], 0.9);
  const brassTex = createTarnishedBrassTexture(719);
  const paperMap = createLaidParchmentTexture(761);

  const ebonyMat = K.mat('#FFFFFF', 0.34, 0.04, { name: 'seal_ebony', map: ebonyMap });
  const brassMat = K.mat('#FFFFFF', 1.0, 0.78, { name: 'seal_brass', map: brassTex.map, roughnessMap: brassTex.roughnessMap });
  const waxMat = K.mat(opts.waxColor || '#8F2020', 0.34, 0.02, { name: 'seal_wax' });
  const paperMat = K.mat('#FFFFFF', 0.84, 0.0, { name: 'seal_parchment', map: paperMap });

  // 1. Folded Sealed Parchment Letter (centered slightly left-front, y = 0..0.005 m).
  const letterX = -0.028;
  const letterZ = 0.012;
  const letterW = 0.142;
  const letterD = 0.096;
  const letterGroup = K.anchor(g, `${name}.letter`, letterX, 0, letterZ);
  letterGroup.rotation.y = 0.08;

  K.roundedBox(letterGroup, paperMat, 0, 0.0022, 0, letterW, 0.0044, letterD, { radius: 0.001, segments: 1 }).name = `${name}.letterBody`;
  // Folded triangular top envelope flap meeting at the center wax seal.
  const flapShape = new T.Shape();
  flapShape.moveTo(-letterW * 0.48, letterD * 0.48);
  flapShape.lineTo(letterW * 0.48, letterD * 0.48);
  flapShape.lineTo(0, -letterD * 0.04);
  flapShape.closePath();
  const flapGeo = new T.ExtrudeGeometry(flapShape, { depth: 0.0016, bevelEnabled: false });
  flapGeo.rotateX(PI / 2);
  K.ensureOutward(flapGeo);
  K.solid(K.mesh(letterGroup, flapGeo, paperMat, 0, 0.0058, 0)).name = `${name}.letterFlap`;

  // Melted raised scarlet wax seal disc with lipped organic rim & recessed crest boss.
  const sealGeo = turnedGeometry(K, [
    [0, 0.0042],
    [0.0145, 0.0042, null, 1],
    [0.0155, 0.0068],
    [0.0128, 0.0086],
    [0.0095, 0.0072],
    [0.0072, 0.0080],
    [0, 0.0078],
  ], 24);
  K.solid(K.mesh(letterGroup, sealGeo, waxMat, 0, 0, 0.002)).name = `${name}.waxSealDisc`;

  // 2. Turned Ebony & Brass Signet Stamp (standing upright at right-rear, well-spaced from wax stick).
  const stampX = 0.088;
  const stampZ = -0.016;
  const stampGroup = K.anchor(g, `${name}.stamp`, stampX, 0, stampZ);

  // Flared engraved brass signet die & collar (0 .. 0.026 m).
  const dieGeo = turnedGeometry(K, [
    [0, 0],
    [0.0145, 0, null, 1],
    [0.0145, 0.004, null, 1],
    [0.0115, 0.010],
    [0.0072, 0.019],
    [0.0086, 0.024],
    [0, 0.026],
  ], 24);
  K.solid(K.mesh(stampGroup, dieGeo, brassMat)).name = `${name}.stampDie`;

  // Turned ebony baluster handle (0.024 .. 0.090 m).
  const handleGeo = turnedGeometry(K, [
    [0, 0.024],
    [0.0072, 0.024, null, 1],
    [0.0064, 0.036],
    [0.0112, 0.056],
    [0.0132, 0.072],
    [0.0105, 0.084],
    [0.0052, 0.089],
    [0, 0.090],
  ], 24);
  K.solid(K.mesh(stampGroup, handleGeo, ebonyMat)).name = `${name}.stampHandle`;

  // 3. Scarlet Sealing-Wax Stick (resting neatly behind letter with >= 30 mm clear gap from signet stamp!).
  const stickX = -0.020;
  const stickZ = -0.068;
  const stickGroup = K.anchor(g, `${name}.waxStick`, stickX, 0, stickZ);
  stickGroup.rotation.y = -0.10;
  K.roundedBox(stickGroup, waxMat, 0, 0.0052, 0, 0.098, 0.0104, 0.013, { radius: 0.0018, segments: 2 }).name = `${name}.stickBar`;
  // Softly melted rounded wax drip nose at +X tip of stick.
  K.solid(K.mesh(stickGroup, beadGeometry(0.0085, 0.0052, 0.0065, 10), waxMat, 0.049, 0.0052, 0)).name = `${name}.stickTip`;

  // 4. Prop Tag & Grip Anchor Contract.
  const stampGripNode = gripAnchor(K, g, `${name}.stampGrip`, stampX, 0.058, stampZ, 'writing_pinch');
  const sealCenter = K.anchor(letterGroup, `${name}.sealCenter`, 0, 0.008, 0.002);

  tagProp(g, {
    id: name,
    com: 'measured',
    ...bodySpec(g, GOTHIC_STUDY_VARIANTS['device.wax_seal_kit']),
  });

  tagAnchors(g, {
    grips: {
      name: 'stampHandle',
      at: [stampX, 0.058, stampZ],
      y: [0, 1, 0],
      z: [0, 0, 1],
      radius: 0.012,
      length: 0.052,
      hands: 1,
      role: 'operate',
      handPose: 'writing_pinch',
    },
  });

  return expose(
    g,
    {},
    {
      stampGrip: stampGripNode,
      sealCenter,
      letter: letterGroup,
      stamp: stampGroup,
    },
    {
      width: 0.24,
      depth: 0.16,
      height: 0.09,
      variantId: 'device.wax_seal_kit',
    },
  );
}

// ── Shared Beeswax Taper & Periodic Flame Helpers ────────────────────────────

const MAX_FLAME_LEAN_RAD = (8 * PI) / 180;

/**
 * Vertical subsurface-translucency gradient map for beeswax candles:
 * softly glowing shaft rising to warm translucent honey-amber in the top ~30 mm near the flame.
 */
function createSubsurfaceWaxEmissiveMap() {
  const key = 'subsurface_wax_emissive';
  if (GOTHIC_TEX_CACHE.has(key)) return GOTHIC_TEX_CACHE.get(key);
  const W = 8;
  const H = 64;
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) {
    const v = y / (H - 1);
    // Warm base glow ~0.36 ramping brightly across the upper 30 mm (top ~18-22% of taper).
    const topGlow = ease(0.68, 0.98, v);
    const val = clamp(0.36 + 0.64 * Math.pow(topGlow, 1.35), 0, 1);
    const r = Math.round(val * 255);
    const g = Math.round(val * (0.76 + 0.22 * topGlow) * 255);
    const b = Math.round(val * (0.42 + 0.28 * topGlow) * 255);
    for (let x = 0; x < W; x++) {
      const off = (y * W + x) * 4;
      data[off] = r;
      data[off + 1] = g;
      data[off + 2] = b;
      data[off + 3] = 255;
    }
  }
  const tex = new T.DataTexture(data, W, H, T.RGBAFormat);
  tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.ClampToEdgeWrapping;
  tex.needsUpdate = true;
  GOTHIC_TEX_CACHE.set(key, tex);
  return tex;
}

/**
 * Snaps `createFlameBody` pulse harmonic to an integer multiple of 100 cycles over `loopPeriod`
 * so all three internal shader rates (`1.0`, `0.61`, `0.53`) close seamlessly across `loopPeriod -> 0`.
 */
function setPeriodicFlameTime(flameBody, basePulse, t, loopPeriod = 0) {
  const safeT = Number.isFinite(t) ? t : 0;
  const u = flameBody.mesh.material.uniforms;
  if (loopPeriod > 0) {
    const cycles100 = Math.max(1, Math.round((basePulse * loopPeriod) / 100));
    u.uPulse.value = (cycles100 * 100) / loopPeriod;
    let time = ((safeT % loopPeriod) + loopPeriod) % loopPeriod;
    if (time >= loopPeriod) time = 0;
    flameBody.setTime(time);
  } else {
    u.uPulse.value = basePulse;
    flameBody.setTime(safeT);
  }
}

/**
 * Reusable tapered beeswax candle with normalized vertical UVs (for subsurface top-30mm translucency),
 * sculpted watertight frozen wax drips, curved charred wick, and live `createFlameBody`.
 */
function buildBeeswaxTaper(K, parent, {
  x = 0,
  y = 0,
  z = 0,
  height = 0.17,
  radius = 0.0105,
  waxMat,
  wickMat,
  seed = 3,
  name = 'Taper',
  lit = true,
  dripCount = 5,
  flameScale = 0.32,
}) {
  const seatY = y;
  const topY = seatY + height;
  const rBase = radius;
  const rTop = radius * 0.92;
  const candleGeo = turnedGeometry(K, [
    [0, seatY],
    [rBase, seatY, null, 1],
    [rBase * 0.98, seatY + height * 0.48],
    [rTop * 1.03, topY - 0.008],
    [rTop, topY],
    [rTop * 0.72, topY - 0.0035],
    [0.003, topY - 0.0055],
    [0, topY - 0.0055],
  ], 24);
  // Normalize UV.y strictly onto [0..1] along candle height so subsurface emissiveMap brightens top 30 mm.
  const cPos = candleGeo.attributes.position;
  const cUv = candleGeo.attributes.uv;
  for (let i = 0; i < cPos.count; i++) {
    cUv.setY(i, clamp((cPos.getY(i) - seatY) / Math.max(1e-4, height), 0, 1));
  }
  cUv.needsUpdate = true;
  K.solid(K.mesh(parent, candleGeo, waxMat, x, 0, z)).name = `${name}.candle`;

  for (let i = 0; i < dripCount; i++) {
    const angle = (i / dripCount) * TAU + hash01(`drA_${seed}`, i) * 0.65;
    const len = height * lerp(0.24, 0.72, hash01(`drL_${seed}`, i));
    const dr = lerp(0.0018, 0.0025, hash01(`drR_${seed}`, i));
    const ca = cos(angle);
    const sa = sin(angle);
    const rWall = rTop + 0.0007;
    const yEnd = Math.max(seatY + 0.014, topY - len);
    const dripPts = [
      [x + ca * (rTop * 0.88), topY - 0.001, z + sa * (rTop * 0.88)],
      [x + ca * (rWall + 0.0013), topY - 0.006, z + sa * (rWall + 0.0013)],
      [x + ca * (rWall + 0.0011), lerp(topY, yEnd, 0.55), z + sa * (rWall + 0.0011)],
      [x + ca * (rWall + 0.0017), yEnd, z + sa * (rWall + 0.0017)],
    ];
    const dGeo = sweepGeometry(K, dripPts, {
      width: (u) => dr * 2 * (0.75 + 0.55 * u * u),
      thick: (u) => dr * 1.5 * (0.75 + 0.55 * u * u),
      side: [-sa, 0, ca],
      radial: 8,
      tubular: 10,
    });
    const dPos = dGeo.attributes.position;
    const dUv = dGeo.attributes.uv;
    for (let vi = 0; vi < dPos.count; vi++) {
      dUv.setY(vi, clamp((dPos.getY(vi) - seatY) / Math.max(1e-4, height), 0, 1));
    }
    dUv.needsUpdate = true;
    K.solid(K.mesh(parent, dGeo, waxMat)).name = `${name}.waxDrip${i}`;
    const bGeo = beadGeometry(dr * 1.3, dr * 1.65, dr * 1.3, 8);
    const bUv = bGeo.attributes.uv;
    const beadV = clamp((yEnd - seatY) / Math.max(1e-4, height), 0, 1);
    for (let vi = 0; vi < bUv.count; vi++) bUv.setY(vi, beadV);
    bUv.needsUpdate = true;
    K.solid(K.mesh(parent, bGeo, waxMat, x + ca * (rWall + 0.0015), yEnd, z + sa * (rWall + 0.0015))).name = `${name}.waxBead${i}`;
  }

  const wickBaseY = topY - 0.0055;
  const wickTipY = topY + 0.011;
  const wickGeo = sweepGeometry(K, [
    [x, wickBaseY, z],
    [x + 0.0005, wickBaseY + 0.008, z + 0.0004],
    [x + 0.0016, wickTipY, z + 0.0007],
  ], { width: 0.0016, thick: 0.0016, side: [0, 0, 1], radial: 6, tubular: 8 });
  K.solid(K.mesh(parent, wickGeo, wickMat)).name = `${name}.wick`;

  const flameAnchor = K.anchor(parent, `${name}.flame`, x + 0.001, wickTipY + 0.003, z + 0.0005);
  const flameBody = createFlameBody(K, flameAnchor, {
    diameter: 0.024,
    heatReleaseKw: 0.08,
    tongues: 2,
    seed,
    name: `${name}.flameBody`,
  });
  flameBody.mesh.scale.setScalar(flameScale);
  flameBody.mesh.visible = lit;
  const basePulse = flameBody.mesh.material.uniforms.uPulse.value;
  return { flameAnchor, flameBody, basePulse, topY, flameY: wickTipY + 0.003 };
}

// ── 5. Tarnished Brass Dripping Chamberstick ─────────────────────────────────

/**
 * Creates a tarnished brass saucer chamberstick with finger-ring handle (`grips` anchor),
 * miniature conical snuffer, tapered beeswax candle with sculpted watertight frozen wax drips,
 * charred wick, and live `flame` anchor compatible with `createFlameBody` / physical `beeswax_candle`.
 */
export function createDrippingChamberstick(K, parent, opts = {}) {
  const candleH = clamp(opts.candleHeight ?? 0.145, 0.06, 0.24);
  const lit = opts.lit !== false;
  const name = uid('DrippingChamberstick', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const brassTex = createTarnishedBrassTexture(727);
  const waxEmissiveMap = createSubsurfaceWaxEmissiveMap();
  const brassMat = opts.brassColor
    ? K.mat(opts.brassColor, 1.0, 0.74, { name: 'chamber_brass', map: brassTex.map, roughnessMap: brassTex.roughnessMap })
    : K.mat('#FFFFFF', 1.0, 0.74, { name: 'chamber_brass', map: brassTex.map, roughnessMap: brassTex.roughnessMap });
  // Warm honey-ivory beeswax with subsurface translucency glow brighter in the top 30 mm when lit.
  const waxMat = K.mat(opts.waxColor || '#E4D4AF', 0.48, 0.0, {
    name: 'chamber_wax',
    emissive: '#C98434',
    emissiveMap: waxEmissiveMap,
    emissiveIntensity: lit ? 0.44 : 0.0,
    unique: true,
  });
  const wickMat = K.mat('#1E1A18', 0.92, 0.0, { name: 'chamber_wick' });

  // 1. Wide Dished Circular Brass Saucer & Turned Candle Socket (y = 0 .. 0.050 m).
  const saucerGeo = turnedGeometry(K, [
    [0, 0],
    [0.058, 0, null, 1],
    [0.064, 0.005],
    [0.070, 0.014],
    [0.073, 0.019],
    [0.069, 0.021],
    [0.064, 0.015],
    [0.052, 0.008],
    [0.022, 0.008],
    [0.018, 0.012],
    [0.0155, 0.022],
    [0.0175, 0.036],
    [0.021, 0.046],
    [0.021, 0.050],
    [0.013, 0.050],
    [0.0114, 0.044],
    [0.0114, 0.034],
    [0, 0.034],
  ], 36);
  K.solid(K.mesh(g, saucerGeo, brassMat)).name = `${name}.saucer`;

  // 2. Finger-Ring Handle on +X with Thumb-Rest Finial.
  const loopPts = [
    [0.066, 0.014, 0],
    [0.081, 0.010, 0],
    [0.094, 0.018, 0],
    [0.097, 0.031, 0],
    [0.090, 0.043, 0],
    [0.079, 0.046, 0],
    [0.070, 0.036, 0],
    [0.068, 0.020, 0],
  ];
  K.solid(K.mesh(g, sweepGeometry(K, loopPts, { width: 0.010, thick: 0.0055, side: [0, 0, 1], radial: 10, tubular: 28 }), brassMat)).name = `${name}.ringHandle`;
  const thumbRest = K.solid(K.mesh(g, beadGeometry(0.007, 0.0032, 0.008, 10), brassMat, 0.084, 0.047, 0));
  thumbRest.rotation.z = -0.2;
  thumbRest.name = `${name}.thumbRest`;

  // Miniature conical brass snuffer resting squarely ON the dished saucer interior (zero floating lug!).
  const snufferGeo = turnedGeometry(K, [
    [0, 0],
    [0.0118, 0, null, 1],
    [0.0126, 0.003],
    [0.0088, 0.020],
    [0.0040, 0.036],
    [0.0032, 0.042],
    [0, 0.044],
  ], 18);
  K.solid(K.mesh(g, snufferGeo, brassMat, -0.038, 0.008, 0.012)).name = `${name}.snuffer`;

  // 3. Tapered Beeswax Pillar with Melted Crater Rim & Sculpted Frozen Wax Drips.
  const seatY = 0.034;
  const topY = seatY + candleH;
  const rBase = 0.0108;
  const rTop = 0.0098;
  const candleGeo = turnedGeometry(K, [
    [0, seatY],
    [rBase, seatY, null, 1],
    [rBase * 0.98, seatY + candleH * 0.45],
    [rTop * 1.03, topY - 0.008],
    [rTop, topY],
    [rTop * 0.72, topY - 0.0035],
    [0.003, topY - 0.0055],
    [0, topY - 0.0055],
  ], 24);
  const csPos = candleGeo.attributes.position;
  const csUv = candleGeo.attributes.uv;
  for (let i = 0; i < csPos.count; i++) {
    csUv.setY(i, clamp((csPos.getY(i) - seatY) / Math.max(1e-4, candleH), 0, 1));
  }
  csUv.needsUpdate = true;
  K.solid(K.mesh(g, candleGeo, waxMat)).name = `${name}.candle`;

  // 6 sculpted frozen wax drip rivulets cascading down the pillar onto the socket rim & saucer!
  const dripSpecs = [
    { angle: 0.35, len: candleH * 0.62, r: 0.0024 },
    { angle: 1.48, len: candleH * 0.42, r: 0.0021 },
    { angle: 2.35, len: candleH * 0.78, r: 0.0026 },
    { angle: 3.45, len: candleH * 0.34, r: 0.0019 },
    { angle: 4.55, len: candleH * 0.56, r: 0.0023 },
    { angle: 5.55, len: candleH * 0.85, r: 0.0025 },
  ];
  for (let i = 0; i < dripSpecs.length; i++) {
    const ds = dripSpecs[i];
    const ca = cos(ds.angle);
    const sa = sin(ds.angle);
    const rWall = rTop + 0.0008;
    const yEnd = Math.max(0.048, topY - ds.len);
    const dripPts = [
      [ca * (rTop * 0.88), topY - 0.001, sa * (rTop * 0.88)],
      [ca * (rWall + 0.0014), topY - 0.006, sa * (rWall + 0.0014)],
      [ca * (rWall + 0.0012), lerp(topY, yEnd, 0.55), sa * (rWall + 0.0012)],
      [ca * (rWall + 0.0018), yEnd, sa * (rWall + 0.0018)],
    ];
    const dGeo = sweepGeometry(K, dripPts, {
      width: (u) => ds.r * 2 * (0.75 + 0.55 * u * u),
      thick: (u) => ds.r * 1.5 * (0.75 + 0.55 * u * u),
      side: [-sa, 0, ca],
      radial: 8,
      tubular: 12,
    });
    K.solid(K.mesh(g, dGeo, waxMat)).name = `${name}.waxDrip${i}`;
    // Frozen teardrop bead at bottom of each rivulet.
    K.solid(K.mesh(g, beadGeometry(ds.r * 1.35, ds.r * 1.75, ds.r * 1.35, 8), waxMat, ca * (rWall + 0.0016), yEnd, sa * (rWall + 0.0016))).name = `${name}.waxBead${i}`;
  }

  // Wax pool splash clinging to brass saucer floor beside socket (clear of snuffer on -X).
  K.solid(K.mesh(g, beadGeometry(0.014, 0.0032, 0.011, 10), waxMat, 0.026, 0.010, -0.018)).name = `${name}.saucerPool`;

  // 4. Curved Charred Cotton Wick & Live Flame Anchor.
  const wickBaseY = topY - 0.0055;
  const wickTipY = topY + 0.011;
  const wickGeo = sweepGeometry(K, [
    [0, wickBaseY, 0],
    [0.0005, wickBaseY + 0.008, 0.0004],
    [0.0018, wickTipY, 0.0008],
  ], { width: 0.0016, thick: 0.0016, side: [0, 0, 1], radial: 6, tubular: 8 });
  K.solid(K.mesh(g, wickGeo, wickMat)).name = `${name}.wick`;

  const flameAnchor = K.anchor(g, `${name}.flame`, 0.001, wickTipY + 0.003, 0.0005);

  // Optional live FlameBody & physical `beeswax_candle` emitter (compatible with createEmitterPool!).
  const flameBody = createFlameBody(K, flameAnchor, {
    diameter: 0.024,
    heatReleaseKw: 0.08,
    tongues: 2,
    seed: opts.seed ?? 3,
    name: `${name}.flameBody`,
  });
  flameBody.mesh.scale.setScalar(0.32);
  flameBody.mesh.visible = lit;
  const baseFlamePulse = flameBody.mesh.material.uniforms.uPulse.value;

  const emitter = opts.emit !== false
    ? tagEmitter(g, {
        id: `${name}.candleLight`,
        source: 'beeswax_candle',
        anchor: flameAnchor,
        priority: opts.priority ?? 80,
        state: { on: lit, level: lit ? 1 : 0 },
        drive(f, level, glow) {
          flameBody.drive(f, level, glow);
          waxMat.emissiveIntensity = flameBody.mesh.visible ? 0.32 + 0.16 * clamp(level ?? 1, 0, 1.5) : 0.0;
        },
      })
    : null;

  function setLit(on) {
    const active = Boolean(on);
    flameBody.mesh.visible = active;
    waxMat.emissiveIntensity = active ? 0.44 : 0.0;
    if (emitter) {
      emitter.state.on = active;
      emitter.state.level = active ? 1 : 0;
    }
  }

  function setTime(t, timeOpts = null) {
    setPeriodicFlameTime(flameBody, baseFlamePulse, t, timeOpts?.loopPeriod ?? 0);
  }

  function setFlameLean(rx = 0, rz = 0) {
    flameAnchor.rotation.set(
      clamp(Number.isFinite(rx) ? rx : 0, -MAX_FLAME_LEAN_RAD, MAX_FLAME_LEAN_RAD),
      0,
      clamp(Number.isFinite(rz) ? rz : 0, -MAX_FLAME_LEAN_RAD, MAX_FLAME_LEAN_RAD),
    );
  }

  // 5. Prop Tag, Grip & Ember Anchor Contracts.
  const gripNode = gripAnchor(K, g, `${name}.grip`, 0.095, 0.028, 0, 'writing_pinch');

  tagProp(g, {
    id: name,
    com: 'measured',
    ...bodySpec(g, GOTHIC_STUDY_VARIANTS['lamp.dripping_chamberstick']),
  });

  tagAnchors(g, {
    grips: {
      name: 'ringHandle',
      at: [0.095, 0.028, 0],
      y: [0, 1, 0],
      z: [1, 0, 0],
      radius: 0.007,
      length: 0.032,
      hands: 1,
      role: 'support',
      handPose: 'writing_pinch',
    },
    ember: {
      at: [0.001, wickTipY + 0.003, 0.0005],
      y: [0, 1, 0],
      z: [0, 0, 1],
      radius: 0.004,
    },
  });

  return expose(
    g,
    { setLit, setTime, setFlameLean },
    {
      flame: flameAnchor,
      grip: gripNode,
    },
    {
      candleHeight: candleH,
      flameY: wickTipY + 0.003,
      variantId: 'lamp.dripping_chamberstick',
    },
  );
}

// ── 6. Hinged / Pried Loose Oak Floorboard with Under-Floor Pulse Glow ───────

/**
 * Creates a 3-plank aged dark oak floorboard assembly whose center plank is slightly proud/ajar
 * and lifts cleanly via `api.setLift(u)`, revealing a recessed dark under-floor cavity with an
 * atmospheric crimson-amber glow strip driven via `api.setPulse(intensity)`.
 *
 * By default sits cleanly on `y = 0` (`flush: false`); pass `flush: true` to offset top face
 * flush with `y = 0` when inlaid into a room floor.
 */
export function createLooseFloorboard(K, parent, opts = {}) {
  const length = opts.length ?? 0.88;
  const width = opts.width ?? 0.48;
  const thickness = opts.thickness ?? 0.028;
  const flush = Boolean(opts.flush);
  const name = uid('LooseFloorboard', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const oakMap = createWoodGrainTexture(opts.color || '#3D2B20', '#1A110C', 601, [2.0, 1.2], 1.18);
  const darkOakMap = createWoodGrainTexture('#312219', '#140D09', 605, [2.0, 1.2], 1.15);
  const emberSlitMap = createEmberSlitTexture();

  const oakMat = K.mat('#FFFFFF', 0.70, 0.02, { name: 'floor_oak', map: oakMap });
  const darkOakMat = K.mat('#FFFFFF', 0.74, 0.02, { name: 'floor_oak_dark', map: darkOakMap });
  const cavityMat = K.mat('#0E0A09', 0.96, 0.0, { name: 'floor_cavity' });
  const ironMat = K.mat('#1F1D1E', 0.56, 0.62, { name: 'floor_iron' });
  const glowMat = K.mat('#3A0E0A', 0.65, 0.0, {
    name: 'floor_glow',
    map: emberSlitMap,
    emissive: '#CC281A',
    emissiveMap: emberSlitMap,
    emissiveIntensity: 0,
    unique: true,
  });

  const yOffset = flush ? -thickness : 0;
  const boardW = (width - 0.012) / 3;
  const subH = 0.008;
  const plankH = thickness - subH;

  // 1. Dark recessed under-floor sub-base tray & joist cheeks (keeps bottom flush at yOffset).
  K.boxOn(g, cavityMat, 0, yOffset, 0, length, subH, width).name = `${name}.cavityBase`;

  // Dark recessed sub-floor joist cheeks framing a narrow eerie crimson ember slit deep in the cavity.
  for (const sz of [-1, 1]) {
    K.boxOn(g, cavityMat, 0, yOffset + subH, sz * (boardW * 0.34), length - 0.04, 0.006, boardW * 0.32).name = `${name}.joistCheek${sz < 0 ? 'L' : 'R'}`;
  }

  // Left & right fixed flanking dark oak floorboards with wrought-iron cut nails.
  for (const sz of [-1, 1]) {
    const pz = sz * (boardW + 0.004);
    K.roundedBox(g, darkOakMat, 0, yOffset + subH + plankH * 0.5, pz, length, plankH, boardW, { radius: 0.002, segments: 1 }).name = `${name}.flankBoard${sz < 0 ? 'L' : 'R'}`;
    for (const sx of [-1, 1]) {
      for (const nz of [-0.036, 0.036]) {
        K.cyl(g, ironMat, sx * (length * 0.5 - 0.032), yOffset + thickness + 0.0005, pz + nz, 0.0038, 0.002, 8).name = `${name}.nail`;
      }
    }
  }

  // Narrow eerie crimson-amber ember slits tucked right inside the pried oak seam crack so even a subtle
  // 10-18 mm proud pry reveals a razor-sharp breathing crimson line from isometric view!
  const seamY = yOffset + thickness - 0.006;
  const glowMesh = K.boxOn(g, glowMat, 0.06, seamY, boardW * 0.50, length * 0.78, 0.0055, 0.009);
  glowMesh.name = `${name}.underGlowFront`;
  glowMesh.userData.nxNoBake = true;
  glowMesh.userData.nxNoCollide = true;

  const glowEnd = K.boxOn(g, glowMat, length * 0.485, seamY, 0, 0.012, 0.0055, boardW * 0.94);
  glowEnd.name = `${name}.underGlowEnd`;
  glowEnd.userData.nxNoBake = true;
  glowEnd.userData.nxNoCollide = true;

  // 2. Articulated Hinged / Pried Center Oak Plank pivoting from -X end.
  const hingeX = -length * 0.5;
  const hingeY = yOffset + subH;
  const centerPlankPivot = K.dynamic(g, `${name}.centerPlankPivot`, hingeX, hingeY, 0);
  const plankMesh = K.roundedBox(centerPlankPivot, oakMat, length * 0.5, plankH * 0.5, 0, length - 0.004, plankH, boardW - 0.004, { radius: 0.002, segments: 1 });
  plankMesh.name = `${name}.centerPlank`;
  plankMesh.userData.nxNoBake = true;

  // Slightly proud pry-marks / lifted wrought-iron nail heads at free (+X) end of center plank.
  for (const nz of [-0.034, 0.034]) {
    const nail = K.cyl(centerPlankPivot, ironMat, length - 0.032, plankH + 0.0025, nz, 0.004, 0.006, 8);
    nail.name = `${name}.looseNail`;
    nail.userData.nxNoBake = true;
  }

  // 3. Frame-Pure Zero-Allocation Lift & Heartbeat Pulse Controllers.
  const maxLiftAngle = 0.16; // ~9.2 deg (~0.14 m max pry; subtle 0.06..0.14 lift reads as an eerie ajar seam!)

  function setLift(u) {
    const v = clamp(u, 0, 1);
    centerPlankPivot.rotation.z = v * maxLiftAngle;
  }

  function setPulse(intensity) {
    const v = clamp(intensity, 0, 1);
    // Strictly restrained luminance so peak sRGB stays well below Night Study ceiling (<= 210).
    glowMat.emissiveIntensity = v * 0.92;
  }

  /**
   * Frame-pure physiological double-peak ("lub-dub") heartbeat envelope in [0, 1].
   * When `loopPeriod > 0`, beat frequency snaps to exact integer beats per loop.
   */
  function evalPulse(t, pulseOpts = null) {
    const bpm = pulseOpts?.bpm ?? 54;
    const loopPeriod = pulseOpts?.loopPeriod ?? 0;
    const time = loopPeriod > 0 ? ((t % loopPeriod) + loopPeriod) % loopPeriod : t;
    let beatsPerSec = bpm / 60;
    if (loopPeriod > 0) {
      const totalBeats = Math.max(1, Math.round(loopPeriod * beatsPerSec));
      beatsPerSec = totalBeats / loopPeriod;
    }
    const phase = ((time * beatsPerSec) % 1 + 1) % 1;
    const s1 = Math.exp(-Math.pow((phase - 0.12) / 0.055, 2));
    const s2 = 0.72 * Math.exp(-Math.pow((phase - 0.32) / 0.068, 2));
    const level = clamp(s1 + s2, 0, 1);
    setPulse(level);
    return level;
  }

  // Measure resting physical body in closed datum before applying initial pry-lift angle.
  setLift(0);
  setPulse(0);

  // 4. Physical Prop & Anchor Contracts.
  if (!flush) {
    tagProp(g, {
      id: name,
      com: 'measured',
      ...bodySpec(g, GOTHIC_STUDY_VARIANTS['decor.loose_floorboard']),
    });
  }

  // Initial state: subtly proud/ajar (`lift = 0.06` -> ~12 mm proud lip) and dormant glow (`0`).
  setLift(opts.lift ?? 0.06);
  setPulse(opts.pulse ?? 0);

  tagAnchors(g, {
    hinge: {
      name: 'plankHinge',
      at: [hingeX, hingeY + plankH, 0],
      x: [1, 0, 0],
      y: [0, 0, -1],
      z: [0, 1, 0],
      min: 0,
      max: maxLiftAngle,
      width: length,
      mass: 2.1,
      inertia: 0.54,
    },
    grips: {
      name: 'plankFreeEdge',
      node: centerPlankPivot,
      at: [length - 0.015, plankH * 0.5, 0],
      y: [0, 0, 1],
      z: [0, 1, 0],
      radius: 0.014,
      length: boardW * 0.85,
      hands: 1,
      role: 'operate',
      handPose: 'writing_pinch',
    },
  });

  const glowAnchor = K.anchor(g, `${name}.glowCenter`, 0.04, yOffset + subH + 0.008, 0);

  return expose(
    g,
    { setLift, setPulse, evalPulse },
    {
      plankPivot: centerPlankPivot,
      glowCenter: glowAnchor,
    },
    {
      length,
      width,
      thickness,
      flush,
      maxLiftAngle,
      variantId: 'decor.loose_floorboard',
    },
  );
}

// ── 7. 1840s Brass & Marble Parlor Solar Oil Lamp (`argand_lamp`) ───────────

/**
 * Creates an 1840s parlor solar / Argand oil lamp (`totalH = 0.58 m`) with a stepped dark marble
 * plinth, fluted tarnished brass column, oil font, pierced brass gallery ring, etched milk-glass
 * globe, clear glass chimney, knurled brass wick wheel (tagged with `grips` + `turn` control
 * compatible with `planThermostatDial`), and a physical `argand_lamp` emitter.
 *
 * Globe and chimney cast no shadow so the enclosed flame shines freely across the room.
 */
export function createParlorOilLamp(K, parent, opts = {}) {
  const initLevel = clamp(opts.level ?? (opts.lit === false ? 0 : 1), 0, 1);
  const name = uid('ParlorOilLamp', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const marbleTex = createHonedSlateTexture('#242328', '#3E3C42', 671, [1.0, 1.0]);
  const brassTex = createTarnishedBrassTexture(731);

  const marbleMat = K.mat('#FFFFFF', 0.34, 0.04, {
    name: 'oil_lamp_marble',
    map: marbleTex.map,
    roughnessMap: marbleTex.roughnessMap,
  });
  const brassMat = K.mat('#FFFFFF', 1.0, 0.78, {
    name: 'oil_lamp_brass',
    map: brassTex.map,
    roughnessMap: brassTex.roughnessMap,
  });
  const globeMat = K.mat('#ECE2D0', 0.46, 0.0, {
    name: 'oil_lamp_globe',
    emissive: '#E9B56A',
    emissiveIntensity: initLevel > 0.001 ? 0.16 + 0.68 * initLevel : 0,
    transparent: true,
    opacity: 0.80,
    unique: true,
  });
  const chimneyMat = K.m.fresnelGlass.clone();
  chimneyMat.name = 'oil_lamp_chimney';
  chimneyMat.color.set('#E2E8EE');
  chimneyMat.opacity = 0.24;
  chimneyMat.roughness = 0.08;

  // 1. Stepped Dark Marble Base (0.13 x 0.13 x 0.035 m, 4 mm bevel).
  K.roundedBox(g, marbleMat, 0, 0.011, 0, 0.13, 0.022, 0.13, { radius: 0.004, segments: 2 }).name = `${name}.marblePlinth`;
  K.roundedBox(g, marbleMat, 0, 0.0285, 0, 0.106, 0.013, 0.106, { radius: 0.003, segments: 2 }).name = `${name}.marbleStep`;

  // 2. Turned Brass Foot & Fluted Brass Column (y = 0.035 .. 0.205 m).
  const columnGeo = turnedGeometry(K, [
    [0, 0.035],
    [0.044, 0.035, null, 1],
    [0.044, 0.042, null, 1],
    [0.034, 0.052],
    [0.024, 0.064],
    [0.0185, 0.072],
    [0.0175, 0.188],
    [0.024, 0.196],
    [0.035, 0.205],
    [0, 0.205],
  ], 28);
  K.solid(K.mesh(g, columnGeo, brassMat)).name = `${name}.column`;

  const flutes = [];
  const fluteCount = 12;
  for (let i = 0; i < fluteCount; i++) {
    const a = (i / fluteCount) * TAU;
    flutes.push(K.cyl(g, brassMat, cos(a) * 0.0185, 0.130, sin(a) * 0.0185, 0.0032, 0.122, 8));
  }
  fuse(K, g, flutes, `${name}.flutes`);

  // 3. Turned Brass Oil Font (y = 0.205 .. 0.268 m, r = 0.035 .. 0.075 m).
  const fontGeo = turnedGeometry(K, [
    [0, 0.203],
    [0.035, 0.205, null, 1],
    [0.056, 0.216],
    [0.073, 0.232],
    [0.075, 0.244],
    [0.068, 0.256],
    [0.050, 0.266],
    [0.046, 0.268, null, 1],
    [0, 0.268],
  ], 36);
  K.solid(K.mesh(g, fontGeo, brassMat)).name = `${name}.font`;

  // 4. Pierced Brass Gallery Ring (y = 0.265 .. 0.310 m) & Central Argand Burner Tube.
  const galleryLowerGeo = turnedGeometry(K, [
    [0, 0.265],
    [0.046, 0.265, null, 1],
    [0.055, 0.275],
    [0.057, 0.285, null, 1],
    [0.051, 0.285],
    [0.044, 0.276],
    [0, 0.276],
  ], 32);
  K.solid(K.mesh(g, galleryLowerGeo, brassMat)).name = `${name}.galleryBase`;

  const galleryStruts = [];
  const strutCount = 12;
  for (let i = 0; i < strutCount; i++) {
    const a = (i / strutCount) * TAU;
    galleryStruts.push(K.cyl(g, brassMat, cos(a) * 0.054, 0.294, sin(a) * 0.054, 0.0024, 0.024, 6));
  }
  fuse(K, g, galleryStruts, `${name}.galleryStruts`);

  const galleryCrown = K.ring(g, brassMat, 0, 0.306, 0, 0.055, 0.0042, 32, 8);
  galleryCrown.name = `${name}.galleryCrown`;

  const burnerGeo = turnedGeometry(K, [
    [0, 0.272],
    [0.022, 0.272, null, 1],
    [0.019, 0.305],
    [0.012, 0.336, null, 1],
    [0, 0.336],
  ], 20);
  K.solid(K.mesh(g, burnerGeo, brassMat)).name = `${name}.burner`;

  // 5. Etched Milk-Glass Globe (r = 0.085, scaleY = 0.86, centerY = 0.375 m, castShadow = false).
  const globeCenterY = 0.375;
  const globeR = 0.085;
  const globeScaleY = 0.86;
  const globePts = [];
  const globeSegs = 20;
  const wallT = 0.004;
  // Open-necked closed hollow shell profile (outer arc bottom->top, inner arc top->bottom).
  const tStart = -0.96;
  const tEnd = 1.02;
  for (let i = 0; i <= globeSegs; i++) {
    const a = lerp(tStart, tEnd, i / globeSegs);
    globePts.push([Math.max(0.026, cos(a) * globeR), globeCenterY + sin(a) * globeR * globeScaleY]);
  }
  for (let i = globeSegs; i >= 0; i--) {
    const a = lerp(tStart, tEnd, i / globeSegs);
    globePts.push([Math.max(0.022, cos(a) * (globeR - wallT)), globeCenterY + sin(a) * (globeR - wallT) * globeScaleY]);
  }
  const globeGeo = turnedGeometry(K, globePts, 36);
  const globeMesh = K.solid(K.mesh(g, globeGeo, globeMat));
  globeMesh.name = `${name}.globe`;
  globeMesh.castShadow = false;
  globeMesh.userData.nxNoShadow = true;
  globeMesh.userData.nxShadowSet = true;
  globeMesh.userData.nxNoBake = true;

  // 6. Clear Glass Chimney (r = 0.022 m, y = 0.44 .. 0.58 m, castShadow = false).
  const chimPts = [
    [0.025, 0.440, null, 1],
    [0.026, 0.458],
    [0.022, 0.482],
    [0.022, 0.578],
    [0.0235, 0.580, null, 1],
    [0.0205, 0.580, null, 1],
    [0.0195, 0.578],
    [0.0195, 0.482],
    [0.023, 0.458],
    [0.022, 0.440, null, 1],
  ];
  const chimneyMesh = K.solid(K.mesh(g, turnedGeometry(K, chimPts, 28), chimneyMat));
  chimneyMesh.name = `${name}.chimney`;
  chimneyMesh.castShadow = false;
  chimneyMesh.userData.nxNoShadow = true;
  chimneyMesh.userData.nxShadowSet = true;

  // 7. Burner Stub Shaft & Rotating Knurled Brass Wick Wheel (r = 0.014, y = 0.285, x = 0.066 m).
  const wheelY = 0.285;
  const wheelX = 0.066;
  const stub = K.cyl(g, brassMat, 0.051, wheelY, 0, 0.0036, 0.032, 10);
  stub.rotation.z = PI / 2;
  stub.name = `${name}.wickShaft`;

  const wheelPivot = K.dynamic(g, `${name}.wickWheelPivot`, wheelX, wheelY, 0);
  const wheelDisc = K.cyl(wheelPivot, brassMat, 0, 0, 0, 0.014, 0.0052, 24);
  wheelDisc.rotation.z = PI / 2;
  wheelDisc.name = `${name}.wickWheelDisc`;
  const knurls = [];
  for (let i = 0; i < 18; i++) {
    const a = (i / 18) * TAU;
    const kn = K.cyl(wheelPivot, brassMat, 0, cos(a) * 0.0138, sin(a) * 0.0138, 0.0011, 0.0056, 6);
    kn.rotation.z = PI / 2;
    knurls.push(kn);
  }
  const knurlMesh = fuse(K, wheelPivot, knurls, `${name}.wickWheelKnurls`);
  knurlMesh.userData.nxNoBake = true;
  wheelDisc.userData.nxNoBake = true;

  // 8. Live Argand Flame Inside Milk-Glass Globe & Physical `argand_lamp` Emitter.
  const flameAnchor = K.anchor(g, `${name}.flame`, 0, 0.340, 0);
  const flameBody = createFlameBody(K, flameAnchor, {
    diameter: 0.032,
    heatReleaseKw: 0.24,
    tongues: 3,
    seed: opts.seed ?? 11,
    name: `${name}.flameBody`,
  });
  flameBody.mesh.scale.setScalar(0.30);
  flameBody.mesh.visible = initLevel > 0.001;
  const baseFlamePulse = flameBody.mesh.material.uniforms.uPulse.value;

  let currentLevel = initLevel;
  let currentWheelAngle = 0;
  const wheelTravel = PI;

  function applyVisualLevel(lv, gain = 1) {
    const active = lv > 0.001;
    flameBody.mesh.visible = active;
    globeMat.emissiveIntensity = active ? clamp((0.16 + 0.68 * lv) * gain, 0, 1.15) : 0;
    if (active) {
      flameBody.mesh.material.uniforms.uStretch.value = Math.max(0.05, 0.45 + 0.85 * lv);
      flameBody.mesh.material.uniforms.uWidth.value = 0.72 + 0.34 * lv;
    }
  }

  const emitter = opts.emit !== false
    ? tagEmitter(g, {
        id: `${name}.lampLight`,
        source: 'argand_lamp',
        anchor: flameAnchor,
        lumens: opts.lumens ?? 100,
        priority: opts.priority ?? 90,
        group: opts.group ?? null,
        shadow: opts.shadow ?? null,
        state: { on: initLevel > 0.001, level: initLevel },
        drive(f, lv, glow) {
          const v = clamp(lv ?? currentLevel, 0, 1.5);
          flameBody.drive(f, v, glow);
          const active = v > 0.001;
          flameBody.mesh.visible = active;
          globeMat.emissiveIntensity = active ? clamp((0.16 + 0.68 * v) * f.gain, 0, 1.15) : 0;
        },
      })
    : null;

  function setLevel(level) {
    currentLevel = clamp(Number.isFinite(level) ? level : 0, 0, 1);
    applyVisualLevel(currentLevel, 1);
    if (emitter) {
      emitter.state.on = currentLevel > 0.001;
      emitter.state.level = currentLevel;
    }
  }

  function setLit(on) {
    setLevel(on ? 1 : 0);
  }

  function setTime(t, timeOpts = null) {
    setPeriodicFlameTime(flameBody, baseFlamePulse, t, timeOpts?.loopPeriod ?? 0);
  }

  function setWheelAngle(rad) {
    currentWheelAngle = Number.isFinite(rad) ? rad : 0;
    wheelPivot.rotation.x = currentWheelAngle;
  }

  applyVisualLevel(initLevel, 1);

  // 9. Prop Tag, Grip Anchor & Rotary Control Contract (compatible with `planThermostatDial`).
  const wheelGripNode = gripAnchor(K, wheelPivot, `${name}.wheelGrip`, 0, 0.012, 0, 'writing_pinch');

  tagProp(g, {
    id: name,
    com: 'measured',
    ...bodySpec(g, GOTHIC_STUDY_VARIANTS['lamp.parlor_oil_lamp']),
  });

  const { handle: handleFrames } = tagAnchors(g, {
    grips: {
      name: 'wickWheel',
      node: wheelPivot,
      at: [0, 0.012, 0],
      y: [0, 1, 0],
      z: [1, 0, 0],
      radius: 0.014,
      length: 0.012,
      hands: 1,
      role: 'operate',
      handPose: 'writing_pinch',
    },
    handle: {
      name: 'wickWheel',
      node: wheelPivot,
      at: [0, 0.012, 0],
      x: [0, 0, -1],
      y: [0, 1, 0],
      z: [1, 0, 0],
      kind: 'knob',
      motion: 'turn',
      arm: 0.012,
      min: -wheelTravel,
      max: wheelTravel,
      radius: 0.014,
      length: 0.012,
      returnTorque: null,
      handPose: 'writing_pinch',
    },
    ember: {
      at: [0, 0.340, 0],
      y: [0, 1, 0],
      z: [0, 0, 1],
      radius: 0.016,
    },
  });

  const wheelRest = restOf(g, handleFrames[0]);
  for (const key of Object.keys(wheelRest)) Object.freeze(wheelRest[key]);
  const operation = Object.freeze({
    type: 'control',
    parts: Object.freeze([
      Object.freeze({
        id: 'wickWheel',
        frame: 'handle',
        index: 0,
        set: 'setHandle',
        slot: null,
        handing: null,
        latch: null,
        handles: Object.freeze([
          Object.freeze({
            index: 0,
            side: 'both',
            lead: 'left',
            trail: 'right',
            sign: 1,
            stand: Object.freeze([0.38, 0, 0]),
            toward: Object.freeze([-1, 0, 0]),
            ...wheelRest,
          }),
        ]),
        joint: Object.freeze({
          kind: 'turn',
          at: wheelRest.pivot,
          axis: Object.freeze([1, 0, 0]),
        }),
        push: null,
        edge: null,
        travel: wheelTravel,
        actuation: 0.25,
        snap: false,
        stays: true,
        force: Object.freeze([0.4, 1.8]),
        states: Object.freeze([
          Object.freeze({ name: 'low', from: -wheelTravel, to: 0.25 }),
          Object.freeze({ name: 'bright', from: 0.25, to: wheelTravel }),
        ]),
        times: recommendedTimes('knobTurn'),
      }),
    ]),
    sweep: Object.freeze([]),
    gaze: Object.freeze([Object.freeze([0, 0.35, 0])]),
  });

  return expose(
    g,
    {
      setLevel,
      setLit,
      setTime,
      setWheelAngle,
      setHandle: setWheelAngle,
      stateOf: (rad) => (rad >= 0.25 ? 'bright' : 'low'),
    },
    {
      flame: flameAnchor,
      wheel: wheelPivot,
      grip: wheelGripNode,
    },
    {
      width: 0.17,
      depth: 0.17,
      height: 0.58,
      flameY: 0.340,
      wheelPos: [wheelX, wheelY, 0],
      operation,
      variantId: 'lamp.parlor_oil_lamp',
    },
  );
}

// ── 8. Three-Branch Gothic Candelabrum (`mantel` | `floor`) ──────────────────

/**
 * Creates a three-branch Gothic Revival candelabrum in `mantel` (stem 0.26 m, turned brass base)
 * or `floor` (stem 1.34 m, forged knops, tripod wrought-iron/brass base) variant.
 *
 * Swept ogee side arms visibly join the stem with drip pans & sockets; three staggered beeswax
 * tapers with sculpted drips & subsurface top-30mm glow carry separate seeded flames sharing one
 * pooled `beeswax_candle` emitter group (`shadow: false` by default).
 */
export function createGothicCandelabrum(K, parent, opts = {}) {
  const variant = opts.variant === 'floor' ? 'floor' : 'mantel';
  const isFloor = variant === 'floor';
  const lit = opts.lit !== false;
  const seed = opts.seed ?? (isFloor ? 29 : 19);
  const name = uid(isFloor ? 'GothicFloorCandelabrum' : 'GothicMantelCandelabrum', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const brassTex = createTarnishedBrassTexture(isFloor ? 743 : 739);
  const waxEmissiveMap = createSubsurfaceWaxEmissiveMap();
  const brassMat = K.mat('#FFFFFF', 1.0, 0.74, {
    name: 'candelabrum_brass',
    map: brassTex.map,
    roughnessMap: brassTex.roughnessMap,
  });
  const ironMat = K.mat('#242224', 0.54, 0.68, { name: 'candelabrum_iron' });
  const waxMat = K.mat(opts.waxColor || '#E4D4AF', 0.48, 0.0, {
    name: 'chamber_wax',
    emissive: '#C98434',
    emissiveMap: waxEmissiveMap,
    emissiveIntensity: lit ? 0.44 : 0.0,
    unique: true,
  });
  const wickMat = K.mat('#1E1A18', 0.92, 0.0, { name: 'chamber_wick' });

  const stemH = isFloor ? 1.34 : 0.26;
  const armReach = isFloor ? 0.15 : 0.10;
  const centerRaise = 0.06;
  const bodyMat = isFloor ? ironMat : brassMat;

  // 1. Base & Turned Stem with Knops.
  if (isFloor) {
    // Tripod-footed forged base (r = 0.150 at floor to 0.120 collar, stem 1.34 m with two forged knops).
    const hubGeo = turnedGeometry(K, [
      [0, 0.026],
      [0.056, 0.026, null, 1],
      [0.062, 0.048],
      [0.048, 0.092],
      [0.032, 0.140],
      [0.022, 0.200],
      [0.017, 0.490],
      [0.038, 0.525],
      [0.042, 0.545],
      [0.036, 0.568],
      [0.016, 0.596],
      [0.015, 0.910],
      [0.034, 0.945],
      [0.038, 0.965],
      [0.032, 0.988],
      [0.015, 1.015],
      [0.015, stemH - 0.06],
      [0.026, stemH - 0.025],
      [0.022, stemH + centerRaise - 0.028],
      [0, stemH + centerRaise - 0.028],
    ], 24);
    K.solid(K.mesh(g, hubGeo, ironMat)).name = `${name}.stem`;

    // Weighted forged cast-iron lower base collar (r = 0.120 m) + tripod scrolled feet (r = 0.150 m) for > 12 deg tip stability.
    const basePlinthGeo = turnedGeometry(K, [
      [0, 0.010],
      [0.120, 0.010, null, 1],
      [0.118, 0.032],
      [0.092, 0.056],
      [0.058, 0.072],
      [0, 0.072],
    ], 24);
    K.solid(K.mesh(g, basePlinthGeo, ironMat)).name = `${name}.basePlinth`;

    // Three forged scrolled tripod legs planting flat paw pads at y = 0 (r = 0.150 m).
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * TAU + PI / 6;
      const ca = cos(a);
      const sa = sin(a);
      const legPts = [
        [ca * 0.028, 0.145, sa * 0.028],
        [ca * 0.074, 0.112, sa * 0.074],
        [ca * 0.126, 0.064, sa * 0.126],
        [ca * 0.150, 0.014, sa * 0.150],
      ];
      const legGeo = sweepGeometry(K, legPts, {
        width: (u) => lerp(0.022, 0.016, u),
        thick: (u) => lerp(0.018, 0.014, u),
        side: [-sa, 0, ca],
        radial: 8,
        tubular: 14,
      });
      K.solid(K.mesh(g, legGeo, ironMat)).name = `${name}.tripodLeg${i}`;
      // Paw foot pad resting strictly flush on y = 0.
      K.cylOn(g, brassMat, ca * 0.148, 0, sa * 0.148, 0.018, 0.016, 12, 0.013).name = `${name}.tripodPad${i}`;
    }
    // Decorative tarnished brass collar rings framing the two forged knops.
    for (const ky of [0.545, 0.965]) {
      K.ring(g, brassMat, 0, ky, 0, 0.039, 0.0045, 24, 8).name = `${name}.knopRing_${Math.round(ky * 100)}`;
    }
  } else {
    // Turned tarnished brass mantel base (r = 0.075 bottom -> 0.060 step) & 0.26 m baluster stem.
    const stemGeo = turnedGeometry(K, [
      [0, 0],
      [0.075, 0, null, 1],
      [0.075, 0.010, null, 1],
      [0.064, 0.020],
      [0.060, 0.028, null, 1],
      [0.044, 0.042],
      [0.020, 0.068],
      [0.014, 0.112],
      [0.028, 0.138],
      [0.026, 0.156],
      [0.014, 0.178],
      [0.015, stemH - 0.030],
      [0.024, stemH - 0.012],
      [0.016, stemH + centerRaise - 0.028],
      [0, stemH + centerRaise - 0.028],
    ], 32);
    K.solid(K.mesh(g, stemGeo, brassMat)).name = `${name}.stem`;
  }

  // Helper for turned brass drip pan + candle socket cup at `(cx, cy, 0)`.
  function buildBobecheAndSocket(cx, cy, tag) {
    const cupGeo = turnedGeometry(K, [
      [0, cy - 0.008],
      [0.012, cy - 0.008, null, 1],
      [0.030, cy + 0.004],
      [0.034, cy + 0.010, null, 1],
      [0.029, cy + 0.011],
      [0.017, cy + 0.005],
      [0.0145, cy + 0.026],
      [0.017, cy + 0.032, null, 1],
      [0.012, cy + 0.032],
      [0.011, cy + 0.018],
      [0, cy + 0.018],
    ], 24);
    K.solid(K.mesh(g, cupGeo, brassMat, cx, 0, 0)).name = `${name}.cup_${tag}`;
    return cy + 0.018;
  }

  // 2. Swept Ogee Side Arms Visibly Rooted Inside the Stem.
  const armJoinY = stemH - (isFloor ? 0.12 : 0.08);
  const sideCupY = stemH - 0.012;
  const centerCupY = stemH + centerRaise - 0.028;

  for (const sx of [-1, 1]) {
    const armPts = [
      [0, armJoinY, 0],
      [sx * armReach * 0.34, armJoinY - 0.018, 0],
      [sx * armReach * 0.72, armJoinY + 0.010, 0],
      [sx * armReach * 0.98, sideCupY - 0.028, 0],
      [sx * armReach, sideCupY - 0.004, 0],
    ];
    const armGeo = sweepGeometry(K, armPts, {
      width: (u) => lerp(0.012, 0.0085, u),
      thick: (u) => lerp(0.011, 0.0080, u),
      side: [0, 0, 1],
      radial: 10,
      tubular: 20,
    });
    K.solid(K.mesh(g, armGeo, bodyMat)).name = `${name}.arm_${sx < 0 ? 'L' : 'R'}`;
  }

  // 3. Three Staggered Subsurface-Glowing Beeswax Tapers & Separate Seeded Flames.
  const leftSeatY = buildBobecheAndSocket(-armReach, sideCupY, 'L');
  const rightSeatY = buildBobecheAndSocket(armReach, sideCupY, 'R');
  const centerSeatY = buildBobecheAndSocket(0, centerCupY, 'C');

  const taperSpecs = [
    { x: -armReach, y: leftSeatY, h: 0.166, seed: seed + 1, tag: 'L' },
    { x: 0, y: centerSeatY, h: 0.190, seed: seed + 2, tag: 'C' },
    { x: armReach, y: rightSeatY, h: 0.174, seed: seed + 3, tag: 'R' },
  ];

  const tapers = taperSpecs.map((ts) =>
    buildBeeswaxTaper(K, g, {
      x: ts.x,
      y: ts.y,
      z: 0,
      height: ts.h,
      radius: 0.0105,
      waxMat,
      wickMat,
      seed: ts.seed,
      name: `${name}.taper${ts.tag}`,
      lit,
      dripCount: 4,
    }),
  );

  // 4. One Shared Emitter Group (`3 x beeswax_candle`, `shadow: false` by default).
  const groupId = opts.group ?? `${name}.candles`;
  const priority = opts.priority ?? (isFloor ? 58 : 60);
  const shadow = opts.shadow ?? false;
  const emitters = opts.emit !== false
    ? tapers.map((tp, idx) =>
        tagEmitter(g, {
          id: `${name}.candleLight${idx}`,
          source: 'beeswax_candle',
          anchor: tp.flameAnchor,
          group: groupId,
          priority,
          shadow,
          flicker: { seed: seed + idx * 7 + 3 },
          state: { on: lit, level: lit ? 1 : 0 },
          drive(f, level, glow) {
            tp.flameBody.drive(f, level, glow);
            if (idx === 1) {
              waxMat.emissiveIntensity = tp.flameBody.mesh.visible ? 0.32 + 0.16 * clamp(level ?? 1, 0, 1.5) : 0.0;
            }
          },
        }),
      )
    : [];

  function setLit(on) {
    const active = Boolean(on);
    waxMat.emissiveIntensity = active ? 0.44 : 0.0;
    for (let i = 0; i < tapers.length; i++) tapers[i].flameBody.mesh.visible = active;
    for (let i = 0; i < emitters.length; i++) {
      emitters[i].state.on = active;
      emitters[i].state.level = active ? 1 : 0;
    }
  }

  function setTime(t, timeOpts = null) {
    const lp = timeOpts?.loopPeriod ?? 0;
    for (let i = 0; i < tapers.length; i++) {
      setPeriodicFlameTime(tapers[i].flameBody, tapers[i].basePulse, t, lp);
    }
  }

  // 5. Physical Body & Anchor Contracts.
  const variantId = isFloor ? 'lamp.gothic_candelabrum_floor' : 'lamp.gothic_candelabrum_mantel';
  if (isFloor) {
    tagFurniture(g, {
      id: name,
      kind: 'lamp_stand',
      grounded: true,
      solids: [
        solidSpan('base', -0.15, 0.15, 0, 0.15, -0.15, 0.15),
        solidSpan('stem', -0.045, 0.045, 0.15, stemH, -0.045, 0.045),
        solidSpan('arms', -armReach - 0.035, armReach + 0.035, stemH - 0.12, tapers[1].topY, -0.04, 0.04),
      ],
      ...bodySpec(g, GOTHIC_STUDY_VARIANTS[variantId]),
    });
  } else {
    tagProp(g, {
      id: name,
      com: 'measured',
      ...bodySpec(g, GOTHIC_STUDY_VARIANTS[variantId]),
    });
  }

  tagAnchors(g, {
    ember: {
      at: [0, tapers[1].flameY, 0],
      y: [0, 1, 0],
      z: [0, 0, 1],
      radius: 0.006,
    },
  });

  return expose(
    g,
    { setLit, setTime },
    {
      flames: tapers.map((tp) => tp.flameAnchor),
      flame: tapers[1].flameAnchor,
    },
    {
      variant,
      stemHeight: stemH,
      armReach,
      height: tapers[1].topY,
      flameY: tapers[1].flameY,
      variantId,
    },
  );
}

// ── 9. Hammered Brass Gothic Trefoil Wall Sconce ─────────────────────────────

/**
 * Creates a Gothic Revival hammered tarnished brass trefoil wall sconce (`0.12 x 0.30 x 0.012 m`)
 * with two visible wrought-iron wall rivets, a forged scrolled bracket reaching `0.12 m` forward,
 * turned drip pan & socket, and one `0.15 m` subsurface-glowing beeswax taper + live flame.
 *
 * The hammered brass backplate carries ZERO emissive glow and is illuminated solely by its candle
 * and room lighting. Back sits at `z = 0`, projecting into `+Z`, centred vertically at `y = 0`.
 */
export function createGothicWallSconce(K, parent, opts = {}) {
  const lit = opts.lit !== false;
  const seed = opts.seed ?? 37;
  const name = uid('GothicWallSconce', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const brassTex = createTarnishedBrassTexture(751);
  const waxEmissiveMap = createSubsurfaceWaxEmissiveMap();
  // Plain metallic hammered brass material: ZERO emissive glow!
  const brassMat = K.mat('#FFFFFF', 1.0, 0.76, {
    name: 'sconce_brass',
    map: brassTex.map,
    roughnessMap: brassTex.roughnessMap,
    emissive: '#000000',
    emissiveIntensity: 0,
  });
  const ironMat = K.mat('#232123', 0.56, 0.68, { name: 'sconce_iron' });
  const waxMat = K.mat(opts.waxColor || '#E4D4AF', 0.48, 0.0, {
    name: 'chamber_wax',
    emissive: '#C98434',
    emissiveMap: waxEmissiveMap,
    emissiveIntensity: lit ? 0.44 : 0.0,
    unique: true,
  });
  const wickMat = K.mat('#1E1A18', 0.92, 0.0, { name: 'chamber_wick' });

  // 1. Hammered Brass Gothic Trefoil Backplate (0.12 x 0.30 x 0.012 m, z = 0 .. 0.012).
  const plateW = 0.12;
  const plateH = 0.30;
  const plateT = 0.012;
  const hw = plateW * 0.5;
  const hh = plateH * 0.5;
  // Sculpted Gothic trefoil shield silhouette (upper trefoil crown, waisted sides, pointed finial foot).
  const trefoilPts = [
    [0, -hh],
    [hw * 0.48, -hh * 0.80],
    [hw * 0.84, -hh * 0.44],
    [hw * 0.78, -hh * 0.08],
    [hw, hh * 0.24],
    [hw * 0.94, hh * 0.48],
    [hw * 0.62, hh * 0.62],
    [hw * 0.56, hh * 0.78],
    [hw * 0.28, hh * 0.94],
    [0, hh],
    [-hw * 0.28, hh * 0.94],
    [-hw * 0.56, hh * 0.78],
    [-hw * 0.62, hh * 0.62],
    [-hw * 0.94, hh * 0.48],
    [-hw, hh * 0.24],
    [-hw * 0.78, -hh * 0.08],
    [-hw * 0.84, -hh * 0.44],
    [-hw * 0.48, -hh * 0.80],
  ];
  const backplate = plate(K, g, brassMat, trefoilPts, 0, plateT, { bevel: 0.002 });
  backplate.name = `${name}.backplate`;

  // Raised central mounting boss & two visible domed wrought-iron wall rivets.
  K.roundedBox(g, brassMat, 0, -0.02, plateT + 0.003, 0.030, 0.068, 0.008, { radius: 0.002, segments: 2 }).name = `${name}.bracketBoss`;
  for (const [ry, tag] of [[0.102, 'Top'], [-0.104, 'Bot']]) {
    K.solid(K.mesh(g, beadGeometry(0.0065, 0.0065, 0.0055, 10), ironMat, 0, ry, plateT + 0.0015)).name = `${name}.rivet${tag}`;
  }

  // 2. Forged Scrolled Bracket Reaching 0.12 m Forward (+Z) + Drip Pan & Candle Socket.
  const reachZ = 0.12;
  const panY = -0.038;
  const mainArmPts = [
    [0, -0.044, plateT - 0.002],
    [0, -0.072, 0.042],
    [0, -0.078, 0.086],
    [0, panY - 0.016, reachZ - 0.006],
    [0, panY, reachZ],
  ];
  K.solid(K.mesh(g, sweepGeometry(K, mainArmPts, {
    width: (u) => lerp(0.014, 0.0095, u),
    thick: (u) => lerp(0.011, 0.0085, u),
    side: [1, 0, 0],
    radial: 8,
    tubular: 18,
  }), ironMat)).name = `${name}.bracketArm`;

  // Forged upper scroll strut bracing the arm cleanly back to the plate.
  const scrollPts = [
    [0, 0.004, plateT - 0.002],
    [0, -0.016, 0.042],
    [0, -0.056, 0.062],
    [0, -0.074, 0.080],
  ];
  K.solid(K.mesh(g, sweepGeometry(K, scrollPts, {
    width: 0.008,
    thick: 0.0065,
    side: [1, 0, 0],
    radial: 6,
    tubular: 12,
  }), ironMat)).name = `${name}.bracketScroll`;

  const cupGeo = turnedGeometry(K, [
    [0, panY - 0.006],
    [0.012, panY - 0.006, null, 1],
    [0.031, panY + 0.005],
    [0.035, panY + 0.011, null, 1],
    [0.029, panY + 0.012],
    [0.017, panY + 0.006],
    [0.0145, panY + 0.026],
    [0.017, panY + 0.032, null, 1],
    [0.012, panY + 0.032],
    [0.011, panY + 0.018],
    [0, panY + 0.018],
  ], 24);
  K.solid(K.mesh(g, cupGeo, brassMat, 0, 0, reachZ)).name = `${name}.dripPan`;

  // 3. One 0.15 m Subsurface-Glowing Beeswax Taper & Live Flame.
  const taper = buildBeeswaxTaper(K, g, {
    x: 0,
    y: panY + 0.018,
    z: reachZ,
    height: 0.15,
    radius: 0.0105,
    waxMat,
    wickMat,
    seed,
    name: `${name}.taper`,
    lit,
    dripCount: 5,
  });

  // 4. Physical `beeswax_candle` Emitter (`shadow: false` by default).
  const emitter = opts.emit !== false
    ? tagEmitter(g, {
        id: `${name}.sconceLight`,
        source: 'beeswax_candle',
        anchor: taper.flameAnchor,
        group: opts.group ?? null,
        priority: opts.priority ?? 50,
        shadow: opts.shadow ?? false,
        flicker: { seed: seed + 5 },
        state: { on: lit, level: lit ? 1 : 0 },
        drive(f, level, glow) {
          taper.flameBody.drive(f, level, glow);
          waxMat.emissiveIntensity = taper.flameBody.mesh.visible ? 0.32 + 0.16 * clamp(level ?? 1, 0, 1.5) : 0.0;
        },
      })
    : null;

  function setLit(on) {
    const active = Boolean(on);
    taper.flameBody.mesh.visible = active;
    waxMat.emissiveIntensity = active ? 0.44 : 0.0;
    if (emitter) {
      emitter.state.on = active;
      emitter.state.level = active ? 1 : 0;
    }
  }

  function setTime(t, timeOpts = null) {
    setPeriodicFlameTime(taper.flameBody, taper.basePulse, t, timeOpts?.loopPeriod ?? 0);
  }

  // 5. Wall-Mounted Prop & Ember Contracts.
  tagProp(g, {
    id: name,
    mounted: true,
    bottomY: -hh,
    com: 'measured',
    ...bodySpec(g, GOTHIC_STUDY_VARIANTS['lamp.gothic_wall_sconce']),
  });

  tagAnchors(g, {
    ember: {
      at: [0, taper.flameY, reachZ],
      y: [0, 1, 0],
      z: [0, 0, 1],
      radius: 0.004,
    },
  });

  return expose(
    g,
    { setLit, setTime },
    {
      flame: taper.flameAnchor,
    },
    {
      width: plateW,
      height: plateH,
      depth: reachZ + 0.035,
      reach: reachZ,
      flameY: taper.flameY,
      variantId: 'lamp.gothic_wall_sconce',
    },
  );
}
