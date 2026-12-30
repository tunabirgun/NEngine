/**
 * NEngine Outdoor Scenery & Streetscape Catalog (13 Grounded Auto-Tagged Pieces)
 *
 * Pure deterministic ESM procedural factories for European cobblestone and flagstone
 * paving inlays plus 11 sculptural 3D street and park architectural pieces.
 *
 * Units: 1:1 metres, Y-up, front +Z, right-handed.
 * Every freestanding solid is grounded cleanly at local y = 0, closed outward
 * 2-manifold (`auditManifolds`), indexed with UVs for both `createBatchedStaticGroup`
 * (`BatchedMesh`) and `bakeStaticGroup`, with `nxNoBake = true` strictly reserved for
 * dynamic/animated child meshes. All options are validated up front before any node is
 * attached to `parent`.
 */

import * as T from '../core/three.js';
import { clamp, lerp, ease, hash2, hexToLinear, smoothNoise2, pi, tau, sin, cos } from '../core/math.js';
import { tagProp, tagFurniture, tagSurface, tagDoorSwing } from '../validation/spatial_tags.js';
import { createEmitterState, paintGlow, tagEmitter } from '../core/emitter_tags.js';
import { FULL_SPHERE, lumensToCandela } from '../core/photometry.js';
import { waveOmega } from '../kinematics/water_waves.js';
import { uid, seat, solidBox, solidSpan, expose, gripAnchor } from './common.js';

const frac = (v) => v - Math.floor(v);

// ── Up-Front Option Validation (Zero Parent Mutation on Throw) ───────────────

function assertOptsObject(opts, fn) {
  if (opts !== undefined && (typeof opts !== 'object' || opts === null || Array.isArray(opts))) {
    throw new TypeError(`${fn}: opts must be a plain object`);
  }
  const o = opts || {};
  for (const key of ['x', 'y', 'z', 'yaw']) {
    if (o[key] !== undefined && (typeof o[key] !== 'number' || !Number.isFinite(o[key]))) {
      throw new RangeError(`${fn}: ${key} must be a finite number`);
    }
  }
  if (o.name !== undefined && typeof o.name !== 'string') {
    throw new TypeError(`${fn}: name must be a string`);
  }
  return o;
}

function assertFinite(v, label, fn) {
  if (typeof v !== 'number') throw new TypeError(`${fn}: ${label} must be a number`);
  if (!Number.isFinite(v)) throw new RangeError(`${fn}: ${label} must be finite`);
}

function assertPosFinite(v, label, fn) {
  assertFinite(v, label, fn);
  if (v <= 0) throw new RangeError(`${fn}: ${label} must be positive (got ${v})`);
}

function assertRange(v, min, max, label, fn) {
  assertFinite(v, label, fn);
  if (v < min || v > max) {
    throw new RangeError(`${fn}: ${label} must be in [${min}, ${max}] (got ${v})`);
  }
}

function assertIntRange(v, min, max, label, fn) {
  assertFinite(v, label, fn);
  if (!Number.isInteger(v) || v < min || v > max) {
    throw new RangeError(`${fn}: ${label} must be an integer in [${min}, ${max}] (got ${v})`);
  }
}

function assertEnum(v, allowed, label, fn) {
  if (!allowed.includes(v)) {
    throw new RangeError(`${fn}: ${label} must be one of ${allowed.join(', ')} (got ${String(v)})`);
  }
}

function assertBool(v, label, fn) {
  if (typeof v !== 'boolean') {
    throw new TypeError(`${fn}: ${label} must be a boolean`);
  }
}

function assertHexOptional(v, label, fn) {
  if (v === undefined) return;
  if (typeof v !== 'string' || !/^#?[0-9a-fA-F]{6}$/.test(v)) {
    throw new RangeError(`${fn}: ${label} must be a 6-digit hex color string (got ${String(v)})`);
  }
}

function assertApiFinite(v, label, fn) {
  if (typeof v !== 'number') throw new TypeError(`${fn}: ${label} must be a number`);
  if (!Number.isFinite(v)) throw new RangeError(`${fn}: ${label} must be finite`);
}

function outdoorPalette(K, overrides) {
  const m = K.m;
  return {
    iron: m.castIron,
    bronze: m.bronzeDark,
    brass: m.brass,
    copper: m.copper,
    steel: m.steel,
    stone: m.ashlar,
    sandstone: m.sandstone,
    plinth: m.plinthSlab,
    trim: m.plinthTrim,
    slate: m.wetSlate,
    wood: m.oak,
    walnut: m.walnut,
    glass: m.clearGlass,
    glow: m.gasGlow,
    paper: m.paper,
    linen: m.linen,
    oxblood: m.bookOxblood,
    navy: m.bookSlate,
    soil: m.recess,
    ...overrides,
  };
}

function markSubtreeNoBake(obj) {
  obj.traverse((child) => {
    if (child.isMesh) child.userData.nxNoBake = true;
  });
}

// ── Shared Ground Inlay Helper (Matches venue.js Exactly) ────────────────────

function buildGroundInlay(K, parent, kind, opts, width, depth, pigment, roughness = 0.85, extraInfo = {}) {
  const { pixelWidth = 512, pixelHeight = 512 } = opts;
  const group = seat(K.anchor(parent, uid(kind, opts.name)), opts);
  const pixels = new Uint8ClampedArray(pixelWidth * pixelHeight * 4);
  for (let row = 0; row < pixelHeight; row++) {
    for (let col = 0; col < pixelWidth; col++) {
      const x = ((col + 0.5) / pixelWidth - 0.5) * width;
      const z = (0.5 - (row + 0.5) / pixelHeight) * depth;
      const rgb = pigment(x, z, col, row);
      const index = (row * pixelWidth + col) * 4;
      pixels[index] = clamp(Math.round(rgb[0]), 0, 255);
      pixels[index + 1] = clamp(Math.round(rgb[1]), 0, 255);
      pixels[index + 2] = clamp(Math.round(rgb[2]), 0, 255);
      pixels[index + 3] = 255;
    }
  }
  const map = new T.DataTexture(new Uint8Array(pixels.buffer), pixelWidth, pixelHeight);
  map.colorSpace = T.SRGBColorSpace;
  map.generateMipmaps = true;
  map.minFilter = T.LinearMipmapLinearFilter;
  map.magFilter = T.LinearFilter;
  map.anisotropy = 4;
  map.needsUpdate = true;
  const material = K.mat('#FFFFFF', roughness, 0, {
    map,
    polygonOffset: true,
    polygonOffsetFactor: -1,
  });
  material.name = `${kind}Inlay`;
  const skin = K.mesh(group, new T.PlaneGeometry(width, depth), material);
  skin.rotation.x = -pi / 2;
  skin.userData.nxOpen = 'inlay';
  skin.receiveShadow = true;
  const surface = tagSurface(group, {
    id: `${group.name}.floor`,
    type: 'floor',
    topY: 0,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
  });
  return expose(
    group,
    {},
    {},
    { width, depth, pixelWidth, pixelHeight, surfaceId: surface.id, ...extraInfo },
  );
}

// ── 1. Cobblestone Paving Inlay ──────────────────────────────────────────────

const CURB_EDGES = Object.freeze(['minZ', 'maxZ', 'minX', 'maxX', 'bothZ', 'bothX', 'none']);

/**
 * Deterministic granite cobblestone paving inlay (`pattern: 'running' | 'fan'`)
 * with optional curb/gutter border strips and rainwater sheen modulation.
 */
export function createCobblestonePaving(K, parent, opts = {}) {
  const fn = 'createCobblestonePaving';
  const o = assertOptsObject(opts, fn);
  const {
    width = 6.0,
    depth = 4.0,
    pattern = 'running',
    settSize = 0.14,
    curbWidth = 0,
    gutterWidth = 0,
    curbEdge = 'minZ',
    wetness = 0.25,
    seed = 17,
    color,
    pixelWidth = 512,
    pixelHeight = 512,
  } = o;

  assertPosFinite(width, 'width', fn);
  assertPosFinite(depth, 'depth', fn);
  assertEnum(pattern, ['running', 'fan'], 'pattern', fn);
  assertRange(settSize, 0.04, 1.0, 'settSize', fn);
  assertRange(curbWidth, 0, Math.min(width, depth) * 0.45, 'curbWidth', fn);
  assertRange(gutterWidth, 0, Math.min(width, depth) * 0.45, 'gutterWidth', fn);
  if (curbWidth + gutterWidth > Math.min(width, depth) * 0.48) {
    throw new RangeError(`${fn}: curbWidth + gutterWidth exceeds 48% of paving span`);
  }
  assertEnum(curbEdge, CURB_EDGES, 'curbEdge', fn);
  assertRange(wetness, 0, 1, 'wetness', fn);
  assertFinite(seed, 'seed', fn);
  assertHexOptional(color, 'color', fn);
  assertIntRange(pixelWidth, 1, 4096, 'pixelWidth', fn);
  assertIntRange(pixelHeight, 1, 4096, 'pixelHeight', fn);

  const seedInt = Math.round(seed * 1009) | 0;
  const base = color
    ? K.hexRGB(color)
    : (() => {
        const c = K.hexRGB(K.palette.coal);
        const a = K.hexRGB(K.palette.ash);
        return [lerp(c[0], a[0], 0.34), lerp(c[1], a[1], 0.34), lerp(c[2], a[2], 0.36)];
      })();
  const mortar = [base[0] * 0.42, base[1] * 0.41, base[2] * 0.39];
  const curbTone = [
    clamp(base[0] * 1.24 + 12, 0, 255),
    clamp(base[1] * 1.22 + 11, 0, 255),
    clamp(base[2] * 1.18 + 9, 0, 255),
  ];

  const edgeDistance = (x, z) => {
    if (curbEdge === 'none') return Infinity;
    if (curbEdge === 'minZ') return z + depth / 2;
    if (curbEdge === 'maxZ') return depth / 2 - z;
    if (curbEdge === 'minX') return x + width / 2;
    if (curbEdge === 'maxX') return width / 2 - x;
    if (curbEdge === 'bothZ') return Math.min(z + depth / 2, depth / 2 - z);
    return Math.min(x + width / 2, width / 2 - x);
  };

  const fanPitch = settSize * 6.4;

  const pigment = (x, z, col, row) => {
    const uNorm = (x + width / 2) / width;
    const vNorm = (z + depth / 2) / depth;
    const puddle = ease(
      0.38,
      0.74,
      0.62 * smoothNoise2(uNorm, vNorm, 4, 4, seedInt + 41) +
        0.38 * smoothNoise2(uNorm, vNorm, 11, 11, seedInt + 79),
    );
    const wet = clamp(wetness * (0.45 + 0.75 * puddle), 0, 1);
    const fine = (hash2(col, row, seedInt + 13) - 0.5) * 9;

    const dEdge = edgeDistance(x, z);
    const along = curbEdge === 'minX' || curbEdge === 'maxX' || curbEdge === 'bothX' ? z : x;

    if (curbWidth > 0 && dEdge < curbWidth) {
      const blkIdx = Math.floor((along + width) / 0.72);
      const blkU = frac((along + width) / 0.72);
      const joint = blkU < 0.018 || blkU > 0.982 || dEdge > curbWidth - 0.014;
      const vShift = (hash2(blkIdx, 5, seedInt + 23) - 0.5) * 14;
      const shade = joint ? 0.56 : 1.0 - 0.12 * ease(curbWidth * 0.78, curbWidth, dEdge);
      const damp = 1 - wet * 0.22;
      return [
        (curbTone[0] + vShift + fine) * shade * damp,
        (curbTone[1] + vShift + fine) * shade * damp,
        (curbTone[2] + vShift + fine) * shade * damp,
      ];
    }

    if (gutterWidth > 0 && dEdge < curbWidth + gutterWidth) {
      const gd = dEdge - curbWidth;
      const gIdx = Math.floor((along + width) / (settSize * 1.5));
      const gu = frac((along + width) / (settSize * 1.5));
      const gv = gd / gutterWidth;
      const seam = gu < 0.06 || gv < 0.05 || gv > 0.95;
      const dish = 0.84 + 0.16 * Math.abs(gv - 0.5) * 2;
      const stoneVar = (hash2(gIdx, 9, seedInt + 53) - 0.5) * 16;
      const wetGutter = clamp(wet + 0.25 * (1 - Math.abs(gv - 0.5) * 2), 0, 1);
      const c = seam ? mortar : base;
      const scale = (seam ? 0.9 : dish) * (1 - wetGutter * 0.26);
      return [
        (c[0] + stoneVar + fine) * scale,
        (c[1] + stoneVar + fine) * scale,
        (c[2] + stoneVar + fine) * scale,
      ];
    }

    let idA = 0;
    let idB = 0;
    let lu = 0.5;
    let lv = 0.5;

    if (pattern === 'running') {
      const courseH = settSize * 0.78;
      const rIdx = Math.floor((z + depth / 2) / courseH);
      const stagger = (rIdx & 1) * 0.5 + (hash2(rIdx, 0, seedInt + 3) - 0.5) * 0.14;
      const cCoord = (x + width / 2) / settSize + stagger;
      const cIdx = Math.floor(cCoord);
      idA = cIdx;
      idB = rIdx;
      lu = frac(cCoord);
      lv = frac((z + depth / 2) / courseH);
    } else {
      // European interlocking fan / peacock-tail (Bogenpflaster) arc courses.
      const gx = (x + width / 2) / fanPitch;
      const gz = (z + depth / 2) / (fanPitch * 0.62);
      const baseCellX = Math.floor(gx);
      const baseCellZ = Math.floor(gz);
      let bestDist = Infinity;
      let bestDx = 0;
      let bestDz = 0;
      let bestFx = 0;
      let bestFz = 0;
      for (let oz = -1; oz <= 1; oz++) {
        for (let ox = -1; ox <= 1; ox++) {
          const cx = baseCellX + ox;
          const cz = baseCellZ + oz;
          const oxWorld = (cx + ((cz & 1) ? 0.5 : 0)) * fanPitch - width / 2;
          const ozWorld = cz * fanPitch * 0.62 - depth / 2;
          const dx = x - oxWorld;
          const dz = z - ozWorld;
          const d = Math.hypot(dx, dz);
          if (dz >= -settSize * 0.35 && d < bestDist) {
            bestDist = d;
            bestDx = dx;
            bestDz = dz;
            bestFx = cx;
            bestFz = cz;
          }
        }
      }
      const ringIdx = Math.floor(bestDist / (settSize * 0.86));
      const arcPerRing = Math.max(4, Math.round((pi * Math.max(0.5, ringIdx + 0.5) * settSize * 0.86) / (settSize * 0.82)));
      const ang = Math.atan2(bestDz, bestDx);
      const angNorm = (ang + pi) / tau;
      const segCoord = angNorm * arcPerRing * 2 + (ringIdx & 1) * 0.35;
      idA = bestFx * 37 + Math.floor(segCoord);
      idB = bestFz * 29 + ringIdx;
      lu = frac(segCoord);
      lv = frac(bestDist / (settSize * 0.86));
    }

    const seamW = 0.085;
    const edgeDist = Math.min(lu, 1 - lu, lv, 1 - lv);
    const isSeam = edgeDist < seamW;
    const crown = ease(seamW, seamW + 0.18, edgeDist);
    const toneJitter = (hash2(idA, idB, seedInt) - 0.5) * 28;
    const warmShift = (hash2(idA + 19, idB - 7, seedInt + 11) - 0.5) * 10;

    if (isSeam) {
      const mScale = 1 - wet * 0.3;
      return [
        (mortar[0] + fine * 0.6) * mScale,
        (mortar[1] + fine * 0.6) * mScale,
        (mortar[2] + fine * 0.6) * mScale,
      ];
    }

    const sheen = 0.82 + 0.24 * crown;
    const damp = 1 - wet * 0.24;
    const wetTint = wet * 10;
    return [
      (base[0] + toneJitter + warmShift + fine) * sheen * damp,
      (base[1] + toneJitter + fine) * sheen * damp + wetTint * 0.3,
      (base[2] + toneJitter - warmShift * 0.5 + fine) * sheen * damp + wetTint,
    ];
  };

  const roughness = lerp(0.88, 0.34, wetness);
  return buildGroundInlay(K, parent, 'CobblestonePaving', o, width, depth, pigment, roughness, {
    pattern,
    settSize,
    curbWidth,
    gutterWidth,
    curbEdge,
    wetness,
    seed,
  });
}

// ── 2. Flagstone Path Inlay ──────────────────────────────────────────────────

/**
 * Deterministic ashlar flagstone path inlay with staggered stone slabs, recessed
 * mortar seams, organic moss growth, and centre-path foot-traffic wear.
 */
export function createFlagstonePath(K, parent, opts = {}) {
  const fn = 'createFlagstonePath';
  const o = assertOptsObject(opts, fn);
  const {
    width = 5.0,
    depth = 2.4,
    slabSize = 0.55,
    moss = 0.28,
    wear = 0.35,
    seed = 31,
    color,
    pixelWidth = 512,
    pixelHeight = 512,
  } = o;

  assertPosFinite(width, 'width', fn);
  assertPosFinite(depth, 'depth', fn);
  assertRange(slabSize, 0.15, 2.5, 'slabSize', fn);
  assertRange(moss, 0, 1, 'moss', fn);
  assertRange(wear, 0, 1, 'wear', fn);
  assertFinite(seed, 'seed', fn);
  assertHexOptional(color, 'color', fn);
  assertIntRange(pixelWidth, 1, 4096, 'pixelWidth', fn);
  assertIntRange(pixelHeight, 1, 4096, 'pixelHeight', fn);

  const seedInt = Math.round(seed * 1013) | 0;
  const base = color
    ? K.hexRGB(color)
    : (() => {
        const c = K.hexRGB(K.palette.coal);
        const a = K.hexRGB(K.palette.ash);
        const e = K.hexRGB(K.palette.ember);
        return [
          lerp(lerp(c[0], a[0], 0.44), e[0], 0.08),
          lerp(lerp(c[1], a[1], 0.43), e[1], 0.06),
          lerp(lerp(c[2], a[2], 0.40), e[2], 0.03),
        ];
      })();
  const mortarRgb = [base[0] * 0.46, base[1] * 0.45, base[2] * 0.41];
  const mossRgb = [56, 76, 48];

  const pigment = (x, z, col, row) => {
    const uNorm = (x + width / 2) / width;
    const vNorm = (z + depth / 2) / depth;

    const courseCoord = (z + depth / 2) / (slabSize * 0.84);
    const courseIdx = Math.floor(courseCoord);
    const lv = frac(courseCoord);

    const rowRatio = 0.85 + 0.55 * hash2(courseIdx, 7, seedInt + 5);
    const stagger = hash2(courseIdx, 13, seedInt + 17) * 1.4;
    const slabCoord = (x + width / 2) / (slabSize * rowRatio) + stagger;
    const slabIdx = Math.floor(slabCoord);
    const lu = frac(slabCoord);

    const seamU = 0.026;
    const seamV = 0.032;
    const dEdge = Math.min(lu / seamU, (1 - lu) / seamU, lv / seamV, (1 - lv) / seamV);
    const inSeam = dEdge < 1.0;

    const noiseBig = smoothNoise2(uNorm, vNorm, 6, 4, seedInt + 37);
    const noiseMed = smoothNoise2(uNorm, vNorm, 18, 12, seedInt + 61);
    const fine = (hash2(col, row, seedInt + 19) - 0.5) * 8;

    // Centre-line foot traffic polish softens edges & lifts luminance gently.
    const centerDist = Math.abs(z) / (depth * 0.5);
    const traffic = wear * Math.exp(-centerDist * centerDist * 3.2) * (0.75 + 0.25 * noiseBig);

    // Organic moss thrives near borders and inside damp mortar crevices.
    const mossField =
      moss *
      ease(0.28, 0.78, 0.55 * noiseMed + 0.45 * noiseBig) *
      (0.35 + 0.65 * clamp(centerDist * 1.15, 0, 1));
    const mossCreep = inSeam
      ? clamp(mossField * 1.65, 0, 0.92)
      : clamp(mossField * ease(3.2, 1.0, dEdge) * 0.75, 0, 0.7);

    let r;
    let g;
    let b;
    if (inSeam) {
      r = mortarRgb[0] + fine * 0.5;
      g = mortarRgb[1] + fine * 0.5;
      b = mortarRgb[2] + fine * 0.5;
    } else {
      const slabVar = (hash2(slabIdx, courseIdx, seedInt) - 0.5) * 24;
      const warmVar = (hash2(slabIdx + 11, courseIdx - 3, seedInt + 9) - 0.5) * 10;
      const bevel = 0.88 + 0.12 * ease(1.0, 2.8, dEdge);
      const mottle = (noiseMed - 0.5) * 14;
      const lift = traffic * 18;
      r = (base[0] + slabVar + warmVar + mottle + lift + fine) * bevel;
      g = (base[1] + slabVar + warmVar * 0.4 + mottle + lift + fine) * bevel;
      b = (base[2] + slabVar - warmVar * 0.5 + mottle + lift * 0.9 + fine) * bevel;
    }

    if (mossCreep > 0.005) {
      r = lerp(r, mossRgb[0] + fine * 0.6, mossCreep);
      g = lerp(g, mossRgb[1] + fine * 0.8, mossCreep);
      b = lerp(b, mossRgb[2] + fine * 0.5, mossCreep);
    }
    return [r, g, b];
  };

  return buildGroundInlay(K, parent, 'FlagstonePath', o, width, depth, pigment, 0.86, {
    slabSize,
    moss,
    wear,
    seed,
  });
}

// ── 3. Sculptural Cast-Iron Street Lamp ──────────────────────────────────────

function buildLampHead(K, parent, name, m, glowMat, style, x, y, z) {
  const head = K.anchor(parent, `${name}.head`, x, y, z);
  const cores = [];
  let lightLocalY = 0.22;

  if (style === 'lantern') {
    // Turned cast-iron lantern tray
    K.lathe(
      head,
      m.iron,
      [
        [0, 0],
        [0.095, 0],
        [0.105, 0.016],
        [0.088, 0.042],
        [0, 0.042],
      ],
      0,
      0,
      0,
      16,
    ).name = `${name}.tray`;

    // 4 tapered corner astragals & glazed lantern panes
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        K.rod(head, m.iron, [sx * 0.072, 0.038, sz * 0.072], [sx * 0.118, 0.39, sz * 0.118], 0.007, 6).name =
          `${name}.rib`;
      }
      const px = K.box(head, m.glass, sx * 0.092, 0.215, 0, 0.005, 0.33, 0.155);
      px.rotation.z = -sx * 0.13;
      px.name = `${name}.paneX`;
      const pz = K.box(head, m.glass, 0, 0.215, sx * 0.092, 0.155, 0.33, 0.005);
      pz.rotation.x = sx * 0.13;
      pz.name = `${name}.paneZ`;
    }

    // Incandescent gas mantle core (dynamic glow mesh, nxNoBake = true)
    const core = K.egg(head, glowMat, 0, 0.21, 0, 0.034, 0.068, 0.034, 14);
    core.name = `${name}.mantle`;
    core.userData.nxNoBake = true;
    cores.push(core);

    // Stepped cast-iron pagoda roof + spire finial
    K.lathe(
      head,
      m.iron,
      [
        [0, 0.38],
        [0.155, 0.38],
        [0.148, 0.405],
        [0.115, 0.425],
        [0.048, 0.515],
        [0.055, 0.535],
        [0.024, 0.565],
        [0.012, 0.635],
        [0, 0.655],
      ],
      0,
      0,
      0,
      16,
    ).name = `${name}.roof`;
    lightLocalY = 0.21;
  } else {
    // Classic opal globe gallery + translucent sphere + brass equator band + finial
    K.lathe(
      head,
      m.iron,
      [
        [0, 0],
        [0.078, 0],
        [0.088, 0.022],
        [0.068, 0.055],
        [0.092, 0.075],
        [0, 0.075],
      ],
      0,
      0,
      0,
      20,
    ).name = `${name}.gallery`;

    K.egg(head, m.glass, 0, 0.23, 0, 0.155, 0.165, 0.155, 18).name = `${name}.globe`;
    K.ring(head, m.brass, 0, 0.23, 0, 0.158, 0.006, 24, 8).name = `${name}.equator`;

    const core = K.egg(head, glowMat, 0, 0.23, 0, 0.052, 0.064, 0.052, 14);
    core.name = `${name}.filament`;
    core.userData.nxNoBake = true;
    cores.push(core);

    K.lathe(
      head,
      m.iron,
      [
        [0, 0.385],
        [0.072, 0.385],
        [0.064, 0.408],
        [0.028, 0.445],
        [0.014, 0.505],
        [0, 0.525],
      ],
      0,
      0,
      0,
      16,
    ).name = `${name}.finial`;
    lightLocalY = 0.23;
  }

  return { head, cores, lightLocalY };
}

/**
 * Cast-iron fluted street lamp (`variant: 'single' | 'double'`, `style: 'lantern' | 'globe'`).
 * Creates zero `THREE.Light` instances; exposes `anchors: { light, target }`,
 * `info.light` (compatible with `createMotivatedLight`), `userData.practical` (compatible
 * with `createPracticalFixtureLight`), and `api.setGlow(u)`.
 *
 * `lumens` declares the physical flux. The authored look lights at a fixed 10 or 14 cd
 * whatever the flux; `photometric: true` derives the intensity from `lumens` with
 * inverse-square falloff and no cutoff, for scenes that also set an exposure.
 */
export function createStreetLamp(K, parent, opts = {}) {
  const fn = 'createStreetLamp';
  const o = assertOptsObject(opts, fn);
  const {
    variant = 'single',
    style = 'lantern',
    height = 3.4,
    glow = 1.0,
    kelvin = 2700,
    lumens = 1800,
    priority = 1,
    source = 'gas_mantle',
    photometric = false,
  } = o;

  assertEnum(variant, ['single', 'double'], 'variant', fn);
  assertEnum(style, ['lantern', 'globe'], 'style', fn);
  assertRange(height, 1.8, 6.5, 'height', fn);
  assertRange(glow, 0, 2, 'glow', fn);
  assertRange(kelvin, 1500, 10000, 'kelvin', fn);
  assertPosFinite(lumens, 'lumens', fn);
  assertIntRange(priority, 0, 100, 'priority', fn);

  const name = uid('StreetLamp', o.name);
  const m = outdoorPalette(K, o.materials);
  const g = seat(K.anchor(parent, name), o);

  const headH = style === 'lantern' ? 0.655 : 0.525;
  const postTop = height - headH;
  const plinthTop = 0.78;

  // Stepped cast-iron plinth & fluted pedestal base (grounded at y = 0)
  K.lathe(
    g,
    m.iron,
    [
      [0, 0],
      [0.21, 0],
      [0.21, 0.05],
      [0.175, 0.085],
      [0.165, 0.14],
      [0.125, 0.22],
      [0.112, 0.62],
      [0.132, 0.68],
      [0.095, 0.74],
      [0.072, plinthTop],
      [0, plinthTop],
    ],
    0,
    0,
    0,
    16,
  ).name = `${name}.plinth`;

  // Tapered cast-iron main shaft + 8 vertical decorative fluting ribs
  const shaftLen = Math.max(0.4, postTop - plinthTop);
  K.cylOn(g, m.iron, 0, plinthTop, 0, 0.064, shaftLen, 16, 0.044).name = `${name}.shaft`;
  for (let i = 0; i < 8; i++) {
    const a = (i * tau) / 8;
    const rBot = 0.062;
    const rTop = 0.043;
    K.rod(
      g,
      m.iron,
      [cos(a) * rBot, plinthTop + 0.04, sin(a) * rBot],
      [cos(a) * rTop, postTop - 0.12, sin(a) * rTop],
      0.0085,
      6,
    ).name = `${name}.flute`;
  }

  // Moulded neck capital & lamplighter ladder rest bar
  K.lathe(
    g,
    m.iron,
    [
      [0, postTop - 0.14],
      [0.056, postTop - 0.14],
      [0.088, postTop - 0.08],
      [0.072, postTop - 0.02],
      [0.092, postTop],
      [0, postTop],
    ],
    0,
    0,
    0,
    16,
  ).name = `${name}.capital`;
  K.rod(g, m.iron, [-0.22, postTop - 0.18, 0], [0.22, postTop - 0.18, 0], 0.011, 8).name = `${name}.ladderBar`;
  for (const sx of [-1, 1]) {
    K.egg(g, m.brass, sx * 0.22, postTop - 0.18, 0, 0.018).name = `${name}.barTip`;
  }

  const glowMat = m.glow.clone();
  glowMat.name = `${name}.glowMat`;

  const cores = [];
  const headAnchors = {};
  let lightY = postTop + 0.21;
  let headSpanX = 0.22;

  if (variant === 'single') {
    for (const sx of [-1, 1]) {
      K.pipe(
        g,
        m.iron,
        [
          [sx * 0.048, postTop - 0.14, 0],
          [sx * 0.14, postTop - 0.08, 0],
          [sx * 0.12, postTop + 0.01, 0],
          [sx * 0.082, postTop + 0.02, 0],
        ],
        0.01,
        8,
      ).name = `${name}.scrollBracket`;
    }
    const built = buildLampHead(K, g, name, m, glowMat, style, 0, postTop, 0);
    cores.push(...built.cores);
    lightY = postTop + built.lightLocalY;
    headSpanX = 0.22;
  } else {
    const armX = 0.44;
    const armY = postTop - 0.04;
    // Central post finial between twin scroll arms
    K.lathe(
      g,
      m.iron,
      [
        [0, postTop],
        [0.055, postTop],
        [0.036, postTop + 0.08],
        [0.018, postTop + 0.19],
        [0, postTop + 0.22],
      ],
      0,
      0,
      0,
      14,
    ).name = `${name}.centerFinial`;

    for (const sx of [-1, 1]) {
      // Main scrolled bracket arm + lower decorative volute brace
      K.pipe(
        g,
        m.iron,
        [
          [sx * 0.042, postTop - 0.16, 0],
          [sx * 0.18, postTop - 0.02, 0],
          [sx * 0.34, postTop + 0.04, 0],
          [sx * armX, armY + 0.01, 0],
        ],
        0.014,
        8,
      ).name = `${name}.arm`;
      K.pipe(
        g,
        m.iron,
        [
          [sx * 0.048, postTop - 0.34, 0],
          [sx * 0.19, postTop - 0.25, 0],
          [sx * 0.31, postTop - 0.11, 0],
          [sx * (armX - 0.04), armY - 0.01, 0],
        ],
        0.009,
        8,
      ).name = `${name}.scrollBrace`;

      const built = buildLampHead(K, g, `${name}.${sx < 0 ? 'left' : 'right'}`, m, glowMat, style, sx * armX, armY, 0);
      cores.push(...built.cores);
      lightY = armY + built.lightLocalY;
      const anchorKey = sx < 0 ? 'lightLeft' : 'lightRight';
      headAnchors[anchorKey] = K.anchor(g, `${name}.${anchorKey}`, sx * armX, lightY, 0);
    }
    headSpanX = armX + 0.18;
  }

  const light = K.anchor(g, `${name}.light`, 0, lightY, 0);
  const target = K.anchor(g, `${name}.target`, 0, 0, 0.35);

  function setGlow(u) {
    assertApiFinite(u, 'u', `${fn}.setGlow`);
    const level = clamp(u, 0, 2);
    glowMat.emissiveIntensity = 0.78 * level;
    const scale = 0.72 + 0.28 * level;
    for (let i = 0; i < cores.length; i++) {
      cores[i].scale.setScalar(scale);
    }
    state.set(level);
    if (g.userData.practical) {
      g.userData.practical.dimmer = level;
      g.userData.practical.intensity = g.userData.practical.baseIntensity * level;
    }
  }
  const state = createEmitterState(setGlow);
  setGlow(glow);

  tagFurniture(g, {
    id: name,
    kind: 'streetLamp',
    solids: [
      solidSpan('plinth', -0.21, 0.21, 0, plinthTop, -0.21, 0.21),
      solidSpan('post', -0.075, 0.075, plinthTop, postTop - 0.18, -0.075, 0.075),
      solidSpan('luminaire', -headSpanX, headSpanX, postTop - 0.18, height, -0.20, 0.20),
    ],
  });

  const lightSpec = {
    color: '#E8C58E',
    intensity: photometric ? lumensToCandela(lumens, FULL_SPHERE) : variant === 'double' ? 14 : 10,
    distance: photometric ? 0 : Math.max(4.5, height * 2.2),
    angle: 0.68,
    penumbra: 0.74,
    decay: 2.0,
  };
  const level = clamp(glow, 0, 2);
  g.userData.practical = {
    id: name,
    kind: 'street_lamp',
    priority,
    dimmer: level,
    kelvin,
    lumens,
    pos: [0, lightY, 0],
    baseIntensity: lightSpec.intensity,
    intensity: lightSpec.intensity * level,
    distance: photometric ? Math.max(4.5, height * 6) : lightSpec.distance,
    decay: 2.0,
    color: hexToLinear(lightSpec.color),
    anchor: light,
    target,
    hasSpot: false,
    angle: lightSpec.angle,
    penumbra: lightSpec.penumbra,
    beam: null,
  };
  tagEmitter(g, {
    id: name,
    source,
    anchor: light,
    lumens,
    count: variant === 'double' ? 2 : 1,
    kelvin,
    priority,
    state,
    look: { color: lightSpec.color, intensity: lightSpec.intensity, distance: lightSpec.distance, decay: 2.0 },
    drive: (f, amount, tone) => tone && paintGlow(glowMat, tone, f.gain * amount, 0.25),
  });

  return expose(
    g,
    { setGlow },
    { light, target, ...headAnchors },
    { variant, style, height, lightY, kelvin, lumens, priority, photometric, light: lightSpec },
  );
}

// ── 4. Park Bench ────────────────────────────────────────────────────────────

/**
 * Classic cast-iron and contoured timber-slat park bench (`seats = 2 | 3`, `seatY = 0.44`).
 */
export function createParkBench(K, parent, opts = {}) {
  const fn = 'createParkBench';
  const o = assertOptsObject(opts, fn);
  const { seats = 3, seatY = 0.44, depth = 0.62 } = o;

  if (seats !== 2 && seats !== 3) {
    throw new RangeError(`${fn}: seats must be 2 or 3 (got ${String(seats)})`);
  }
  const width = o.width ?? (seats === 2 ? 1.32 : 1.84);
  assertRange(width, 0.85, 3.2, 'width', fn);
  assertRange(seatY, 0.36, 0.54, 'seatY', fn);
  assertRange(depth, 0.48, 0.85, 'depth', fn);

  const name = uid('ParkBench', o.name);
  const m = outdoorPalette(K, o.materials);
  const g = seat(K.anchor(parent, name), o);

  const legXs = seats === 3 ? [-(width / 2 - 0.12), 0, width / 2 - 0.12] : [-(width / 2 - 0.12), width / 2 - 0.12];
  const halfD = depth / 2;
  const frontZ = halfD - 0.06;
  const backZ = -halfD + 0.06;
  const backTopY = seatY + 0.42;

  // Cast-iron scrolled leg frames & armrests
  for (let i = 0; i < legXs.length; i++) {
    const lx = legXs[i];
    const isOuter = i === 0 || i === legXs.length - 1;
    // Grounded cast-iron foot pads at y = 0
    K.boxOn(g, m.iron, lx, 0, frontZ, 0.044, 0.022, 0.068).name = `${name}.footFront`;
    K.boxOn(g, m.iron, lx, 0, backZ, 0.044, 0.022, 0.068).name = `${name}.footBack`;

    // Front leg & curved seat support rail
    K.pipe(
      g,
      m.iron,
      [
        [lx, 0.016, frontZ],
        [lx, seatY * 0.48, frontZ - 0.02],
        [lx, seatY - 0.032, frontZ - 0.03],
        [lx, seatY - 0.036, 0.02],
        [lx, seatY - 0.045, backZ + 0.09],
      ],
      0.018,
      8,
    ).name = `${name}.frontLeg`;

    // Rear leg sweeping continuously into ergonomic angled backrest stanchion
    K.pipe(
      g,
      m.iron,
      [
        [lx, 0.016, backZ],
        [lx, seatY * 0.52, backZ + 0.04],
        [lx, seatY - 0.035, backZ + 0.09],
        [lx, seatY + 0.16, backZ + 0.04],
        [lx, backTopY, backZ - 0.04],
      ],
      0.018,
      8,
    ).name = `${name}.backStanchion`;

    // Decorative side leg scroll brace
    K.pipe(
      g,
      m.iron,
      [
        [lx, 0.18, frontZ - 0.02],
        [lx, 0.25, 0.01],
        [lx, 0.19, backZ + 0.05],
      ],
      0.011,
      8,
    ).name = `${name}.legScroll`;

    if (isOuter) {
      const armY = seatY + 0.21;
      K.pipe(
        g,
        m.iron,
        [
          [lx, seatY - 0.02, frontZ - 0.04],
          [lx, armY - 0.02, frontZ - 0.05],
          [lx, armY, frontZ - 0.09],
          [lx, armY + 0.01, backZ + 0.04],
        ],
        0.016,
        8,
      ).name = `${name}.armrest`;
      K.egg(g, m.iron, lx, armY - 0.015, frontZ - 0.03, 0.02, 0.02, 0.022, 10).name = `${name}.armScroll`;
    }
  }

  // Horizontal lower tie-bar connecting frames
  K.rod(g, m.iron, [legXs[0], 0.20, -0.02], [legXs[legXs.length - 1], 0.20, -0.02], 0.011, 8).name = `${name}.tieBar`;

  // Contoured timber seat slats (crown at exact seatY)
  const seatSlatProfiles = [
    { z: frontZ - 0.015, y: seatY - 0.024, tilt: 0.36 },
    { z: frontZ - 0.095, y: seatY - 0.011, tilt: 0.08 },
    { z: frontZ - 0.185, y: seatY - 0.012, tilt: -0.03 },
    { z: frontZ - 0.275, y: seatY - 0.018, tilt: -0.07 },
    { z: frontZ - 0.365, y: seatY - 0.026, tilt: -0.09 },
  ];
  for (let s = 0; s < seatSlatProfiles.length; s++) {
    const sp = seatSlatProfiles[s];
    const slat = K.roundedBox(g, m.wood, 0, sp.y, sp.z, width, 0.022, 0.072, { radius: 0.005 });
    slat.rotation.x = sp.tilt;
    slat.name = `${name}.seatSlat.${s}`;
    for (let j = 0; j < legXs.length; j++) {
      K.cyl(g, m.brass, legXs[j], sp.y + 0.012, sp.z, 0.005, 0.005, 8).name = `${name}.bolt`;
    }
  }

  // Contoured backrest slats
  const backSlats = 4;
  for (let s = 0; s < backSlats; s++) {
    const f = s / (backSlats - 1);
    const by = lerp(seatY + 0.10, backTopY - 0.02, f);
    const bz = lerp(backZ + 0.065, backZ - 0.025, f);
    const slat = K.roundedBox(g, m.wood, 0, by, bz, width, 0.072, 0.022, { radius: 0.005 });
    slat.rotation.x = -0.22;
    slat.name = `${name}.backSlat.${s}`;
  }

  // Seat anchors (array of length `seats` + primary `seatAnchor`)
  const seatAnchors = [];
  const seatSpan = width - 0.44;
  for (let i = 0; i < seats; i++) {
    const sx = seats === 1 ? 0 : lerp(-seatSpan / 2, seatSpan / 2, i / (seats - 1));
    seatAnchors.push(K.anchor(g, `${name}.seatAnchor.${i}`, sx, seatY, 0.04));
  }
  const seatAnchor = K.anchor(g, `${name}.seatAnchor`, 0, seatY, 0.04);

  const solids = [
    solidSpan('legs', -width / 2, width / 2, 0, seatY, backZ - 0.04, frontZ + 0.04),
    solidSpan('back', -width / 2, width / 2, seatY, backTopY + 0.04, backZ - 0.07, backZ + 0.09),
    solidSpan('armLeft', -width / 2, -width / 2 + 0.16, seatY, seatY + 0.24, backZ + 0.02, frontZ),
    solidSpan('armRight', width / 2 - 0.16, width / 2, seatY, seatY + 0.24, backZ + 0.02, frontZ),
  ];

  tagFurniture(g, { id: name, kind: 'chair', seatY, solids });
  return expose(
    g,
    {},
    { seatAnchor, seatAnchors },
    { seats, width, depth, seatY, height: backTopY + 0.04 },
  );
}

// ── 5. Carved Stone Fountain with Deterministic Ripple Wave ──────────────────

function buildFountainWaterGeometry(K, shape, waterR, yBot, yTop) {
  const sides = shape === 'octagonal' ? 8 : 24;
  const sub = shape === 'octagonal' ? 2 : 1;
  const ns = sides * sub;
  const nr = 7;

  const outerX = new Float32Array(ns);
  const outerZ = new Float32Array(ns);
  for (let j = 0; j < ns; j++) {
    const s = Math.floor(j / sub);
    const f = (j % sub) / sub;
    const a0 = (s / sides) * tau;
    const a1 = ((s + 1) / sides) * tau;
    outerX[j] = lerp(waterR * sin(a0), waterR * sin(a1), f);
    outerZ[j] = lerp(waterR * cos(a0), waterR * cos(a1), f);
  }

  const topCount = 1 + nr * ns;
  const vertCount = topCount * 2;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);
  const baseR = new Float32Array(topCount);
  const baseAng = new Float32Array(topCount);
  const baseRho = new Float32Array(topCount);

  // Top center (0) & bottom center (topCount)
  positions[0] = 0;
  positions[1] = yTop;
  positions[2] = 0;
  uvs[0] = 0.5;
  uvs[1] = 0.5;
  baseR[0] = 0;
  baseAng[0] = 0;
  baseRho[0] = 0;

  positions[topCount * 3] = 0;
  positions[topCount * 3 + 1] = yBot;
  positions[topCount * 3 + 2] = 0;
  uvs[topCount * 2] = 0.5;
  uvs[topCount * 2 + 1] = 0.5;

  for (let ir = 1; ir <= nr; ir++) {
    const rho = ir / nr;
    for (let j = 0; j < ns; j++) {
      const idx = 1 + (ir - 1) * ns + j;
      const x = outerX[j] * rho;
      const z = outerZ[j] * rho;
      const bIdx = topCount + idx;

      positions[idx * 3] = x;
      positions[idx * 3 + 1] = yTop;
      positions[idx * 3 + 2] = z;
      uvs[idx * 2] = 0.5 + x / (2 * waterR);
      uvs[idx * 2 + 1] = 0.5 + z / (2 * waterR);
      baseR[idx] = Math.hypot(x, z);
      baseAng[idx] = Math.atan2(z, x);
      baseRho[idx] = rho;

      positions[bIdx * 3] = x;
      positions[bIdx * 3 + 1] = yBot;
      positions[bIdx * 3 + 2] = z;
      uvs[bIdx * 2] = uvs[idx * 2];
      uvs[bIdx * 2 + 1] = uvs[idx * 2 + 1];
    }
  }

  const indices = [];
  const topRing = (ir, j) => 1 + (ir - 1) * ns + (j % ns);
  const botRing = (ir, j) => topCount + 1 + (ir - 1) * ns + (j % ns);

  // Center fans (top & bottom)
  for (let j = 0; j < ns; j++) {
    const j1 = (j + 1) % ns;
    indices.push(0, topRing(1, j), topRing(1, j1));
    indices.push(topCount, botRing(1, j1), botRing(1, j));
  }
  // Concentric annulus rings (top & bottom)
  for (let ir = 1; ir < nr; ir++) {
    for (let j = 0; j < ns; j++) {
      const j1 = (j + 1) % ns;
      const t00 = topRing(ir, j);
      const t01 = topRing(ir, j1);
      const t10 = topRing(ir + 1, j);
      const t11 = topRing(ir + 1, j1);
      indices.push(t00, t10, t11, t00, t11, t01);

      const b00 = botRing(ir, j);
      const b01 = botRing(ir, j1);
      const b10 = botRing(ir + 1, j);
      const b11 = botRing(ir + 1, j1);
      indices.push(b00, b11, b10, b00, b01, b11);
    }
  }
  // Outer perimeter wall closing the volume cleanly
  for (let j = 0; j < ns; j++) {
    const j1 = (j + 1) % ns;
    const t0 = topRing(nr, j);
    const t1 = topRing(nr, j1);
    const b0 = botRing(nr, j);
    const b1 = botRing(nr, j1);
    indices.push(t0, b0, b1, t0, b1, t1);
  }

  const geo = new T.BufferGeometry();
  const posAttr = new T.Float32BufferAttribute(positions, 3);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  K.ensureOutward(geo);
  geo.computeVertexNormals();
  return { geo, posAttr, topCount, baseR, baseAng, baseRho };
}

/**
 * Carved stone plaza fountain (`shape: 'octagonal' | 'round'`) with stepped basin,
 * central tiered spout pedestal, and watertight dynamic ripple water volume driven
 * statelessly by `api.setTime(t)`. The default waves run 2.6 to 4.2 times too slowly for the
 * basin; `physical: true` corrects them, and `createFountainWater` adds the running water.
 */
export function createStoneFountain(K, parent, opts = {}) {
  const fn = 'createStoneFountain';
  const o = assertOptsObject(opts, fn);
  const {
    shape = 'octagonal',
    radius = 1.25,
    basinHeight = 0.56,
    tierHeight = 1.48,
    seed = 7,
    waterColor = '#2E4C58',
    physical = false,
  } = o;

  assertEnum(shape, ['octagonal', 'round'], 'shape', fn);
  assertRange(radius, 0.65, 3.5, 'radius', fn);
  assertRange(basinHeight, 0.35, 1.1, 'basinHeight', fn);
  assertRange(tierHeight, basinHeight + 0.35, 3.2, 'tierHeight', fn);
  assertFinite(seed, 'seed', fn);
  assertHexOptional(waterColor, 'waterColor', fn);

  const name = uid('StoneFountain', o.name);
  const m = outdoorPalette(K, o.materials);
  const g = seat(K.anchor(parent, name), o);

  const segs = shape === 'octagonal' ? 8 : 32;
  const plinthR = radius + 0.14;
  const wallT = Math.min(0.18, radius * 0.17);
  const innerR = radius - wallT;
  const floorY = 0.14;
  const waterBaseY = floorY + 0.02;
  const waterTopY = basinHeight - 0.075;

  // Stepped carved plinth & hollow basin coping wall (grounded at y = 0)
  K.turnHollow(
    g,
    m.stone,
    [
      [0, 0],
      [plinthR, 0],
      [plinthR, 0.085],
      [radius + 0.04, 0.11],
      [radius, 0.16],
      [radius - 0.02, basinHeight - 0.09],
      [radius + 0.055, basinHeight - 0.045],
      [radius + 0.055, basinHeight],
    ],
    [
      [innerR, basinHeight],
      [innerR, floorY],
      [0, floorY],
    ],
    0,
    0,
    0,
    segs,
  ).name = `${name}.basin`;

  // Carved central pedestal column & tiered catch-bowl
  const pedR = Math.min(0.24, innerR * 0.30);
  const bowlY = lerp(basinHeight, tierHeight, 0.54);
  const bowlR = Math.min(0.46, innerR * 0.46);
  K.lathe(
    g,
    m.sandstone,
    [
      [0, floorY - 0.01],
      [pedR * 1.25, floorY - 0.01],
      [pedR * 1.12, floorY + 0.08],
      [pedR * 0.72, basinHeight + 0.08],
      [pedR * 0.62, bowlY - 0.10],
      [pedR * 0.92, bowlY - 0.04],
      [bowlR, bowlY + 0.05],
      [bowlR * 1.03, bowlY + 0.095],
      [bowlR * 0.90, bowlY + 0.095],
      [bowlR * 0.76, bowlY + 0.035],
      [pedR * 0.48, bowlY + 0.04],
      [pedR * 0.34, tierHeight - 0.18],
      [pedR * 0.46, tierHeight - 0.12],
      [pedR * 0.22, tierHeight - 0.04],
      [0, tierHeight],
    ],
    0,
    0,
    0,
    segs,
  ).name = `${name}.pedestal`;

  // Bronze spout collar & 4 radial fountain nozzles
  const spoutY = tierHeight - 0.13;
  K.ring(g, m.bronze, 0, spoutY, 0, pedR * 0.44, 0.016, 20, 8).name = `${name}.spoutRing`;
  for (let i = 0; i < 4; i++) {
    const a = (i * pi) / 2;
    K.rod(
      g,
      m.brass,
      [cos(a) * pedR * 0.36, spoutY, sin(a) * pedR * 0.36],
      [cos(a) * (pedR * 0.36 + 0.08), spoutY - 0.025, sin(a) * (pedR * 0.36 + 0.08)],
      0.012,
      8,
    ).name = `${name}.nozzle`;
  }

  // Watertight closed water volume (`nxNoBake = true`, `nxDynamicVertices = true`)
  const waterR = innerR - 0.008;
  const waterMat = K.mat(waterColor, 0.14, 0.24, {
    transparent: true,
    opacity: 0.84,
    depthWrite: true,
  });
  waterMat.name = `${name}.waterMat`;

  const { geo: waterGeo, posAttr, topCount, baseR, baseAng, baseRho } = buildFountainWaterGeometry(
    K,
    shape,
    waterR,
    waterBaseY,
    waterTopY,
  );
  const waterMesh = K.mesh(g, waterGeo, waterMat);
  waterMesh.name = `${name}.water`;
  waterMesh.userData.nxSolid = true;
  waterMesh.userData.nxNoBake = true;
  waterMesh.userData.nxDynamicVertices = true;
  waterMesh.userData.nxNoShadow = true;

  const maxAmp = Math.min(0.013, (waterTopY - waterBaseY) * 0.24);
  const phaseOff = (seed % 97) * 0.17;
  const omega = physical ? [16.5, 27, 9.5].map((k) => waveOmega(k, waterTopY - waterBaseY)) : [4.2, 6.4, 2.3];
  let lastT = NaN;

  function setTime(t) {
    assertApiFinite(t, 't', `${fn}.setTime`);
    if (t === lastT) return;
    lastT = t;
    const arr = posAttr.array;
    for (let i = 0; i < topCount; i++) {
      const rho = baseRho[i];
      const damp = (1 - rho * rho) * (1 - rho * 0.25);
      const r = baseR[i];
      const ang = baseAng[i];
      const concentric = sin(r * 16.5 - t * omega[0] + phaseOff) * 0.62;
      const harmonic = sin(r * 27.0 - t * omega[1] + ang * 2 + phaseOff * 1.3) * 0.24;
      const cross = sin(r * 9.5 * cos(ang) + t * omega[2] + phaseOff) * 0.14;
      const dy = clamp((concentric + harmonic + cross) * maxAmp * damp, -maxAmp, maxAmp);
      arr[i * 3 + 1] = waterTopY + dy;
    }
    posAttr.needsUpdate = true;
    waterGeo.computeVertexNormals();
  }
  setTime(0);

  const spout = K.anchor(g, `${name}.spout`, 0, spoutY, 0);
  const waterAnchor = K.anchor(g, `${name}.waterSurface`, 0, waterTopY, 0);

  tagFurniture(g, {
    id: name,
    kind: 'fountain',
    solids: [
      solidSpan('basin', -plinthR, plinthR, 0, basinHeight, -plinthR, plinthR),
      solidSpan('pedestal', -bowlR, bowlR, basinHeight, tierHeight, -bowlR, bowlR),
    ],
  });

  return expose(
    g,
    { setTime },
    { spout, water: waterAnchor },
    { shape, radius, basinHeight, tierHeight, waterY: waterTopY, waterRadius: waterR, waterDepth: waterTopY - waterBaseY, spoutY, bowlY: bowlY + 0.095, bowlRadius: bowlR, nozzleRadius: pedR * 0.36 + 0.08, physical },
  );
}

// ── 6. Wrought-Iron Fence Section (with Optional Swinging Gate) ──────────────

function addPicketWithFinial(K, parent, m, name, x, yBot, yTop, z = 0) {
  const shaftH = Math.max(0.1, yTop - yBot - 0.11);
  K.cylOn(parent, m.iron, x, yBot, z, 0.009, shaftH, 8).name = `${name}.picket`;
  K.lathe(
    parent,
    m.iron,
    [
      [0, yBot + shaftH],
      [0.014, yBot + shaftH],
      [0.011, yBot + shaftH + 0.018],
      [0.022, yBot + shaftH + 0.048],
      [0.013, yBot + shaftH + 0.082],
      [0, yTop],
    ],
    x,
    0,
    z,
    8,
  ).name = `${name}.spear`;
}

function addFencePost(K, parent, m, name, x, height) {
  K.boxOn(parent, m.iron, x, 0, 0, 0.072, 0.08, 0.072).name = `${name}.postBase`;
  K.boxOn(parent, m.iron, x, 0.08, 0, 0.056, height - 0.18, 0.056).name = `${name}.postShaft`;
  K.boxOn(parent, m.iron, x, height - 0.10, 0, 0.076, 0.024, 0.076).name = `${name}.postCollar`;
  K.lathe(
    parent,
    m.iron,
    [
      [0, height - 0.076],
      [0.032, height - 0.076],
      [0.036, height - 0.048],
      [0.018, height - 0.02],
      [0, height + 0.03],
    ],
    x,
    0,
    0,
    12,
  ).name = `${name}.postFinial`;
}

/**
 * Wrought-iron perimeter fence section with dressed stone plinth curb, spear finials,
 * decorative scroll rails, and optional hinged swinging gate leaf (`gate: true`)
 * exposing `api.setOpen(u)` and `tagDoorSwing`.
 */
export function createIronFenceSection(K, parent, opts = {}) {
  const fn = 'createIronFenceSection';
  const o = assertOptsObject(opts, fn);
  const {
    length = 2.4,
    height = 1.45,
    picketSpacing = 0.14,
    gate = false,
    gateWidth = 1.0,
    maxAngleDeg = 95,
    open = 0,
    plinthHeight = 0.24,
  } = o;

  assertRange(length, 0.8, 6.0, 'length', fn);
  assertRange(height, 0.7, 2.8, 'height', fn);
  assertRange(picketSpacing, 0.08, 0.35, 'picketSpacing', fn);
  assertBool(gate, 'gate', fn);
  assertRange(plinthHeight, 0.08, Math.min(0.5, height * 0.35), 'plinthHeight', fn);
  if (gate) {
    assertRange(gateWidth, 0.55, length - 0.24, 'gateWidth', fn);
    assertRange(maxAngleDeg, 15, 135, 'maxAngleDeg', fn);
    assertRange(open, 0, 1, 'open', fn);
  }

  const name = uid('IronFenceSection', o.name);
  const m = outdoorPalette(K, o.materials);
  const g = seat(K.anchor(parent, name), o);

  const plinthD = 0.18;
  const topRailY = height - 0.16;
  const subRailY = topRailY - 0.12;
  const botRailY = plinthHeight + 0.08;

  const populateBay = (x0, x1) => {
    const span = x1 - x0;
    if (span < 0.10) return;
    const cx = (x0 + x1) * 0.5;
    // Ashlar plinth curb + beveled coping
    K.boxOn(g, m.stone, cx, 0, 0, span, plinthHeight - 0.035, plinthD).name = `${name}.plinth`;
    K.roundedBox(g, m.stone, cx, plinthHeight - 0.0175, 0, span + 0.01, 0.035, plinthD + 0.025, { radius: 0.006 }).name =
      `${name}.coping`;
    // Horizontal wrought-iron rails
    K.box(g, m.iron, cx, botRailY, 0, span, 0.024, 0.028).name = `${name}.railBot`;
    K.box(g, m.iron, cx, subRailY, 0, span, 0.022, 0.026).name = `${name}.railMid`;
    K.box(g, m.iron, cx, topRailY, 0, span, 0.024, 0.028).name = `${name}.railTop`;

    const count = Math.max(1, Math.floor((span - 0.06) / picketSpacing));
    for (let i = 0; i < count; i++) {
      const px = lerp(x0 + 0.06, x1 - 0.06, count === 1 ? 0.5 : i / (count - 1));
      addPicketWithFinial(K, g, m, name, px, plinthHeight, height);
      if (i < count - 1) {
        const nextPx = lerp(x0 + 0.06, x1 - 0.06, (i + 1) / (count - 1));
        const ringX = (px + nextPx) * 0.5;
        const rScroll = Math.min(0.044, (nextPx - px) * 0.38);
        const scroll = K.ring(g, m.iron, ringX, (subRailY + topRailY) * 0.5, 0, rScroll, 0.006, 14, 6);
        scroll.rotation.set(0, 0, 0);
        scroll.name = `${name}.scroll`;
      }
    }
  };

  const solids = [];
  const api = {};
  const anchors = {};

  if (!gate) {
    addFencePost(K, g, m, name, -length / 2 + 0.036, height);
    addFencePost(K, g, m, name, length / 2 - 0.036, height);
    populateBay(-length / 2 + 0.064, length / 2 - 0.064);
    solids.push(solidSpan('fence', -length / 2, length / 2, 0, height + 0.03, -plinthD / 2 - 0.015, plinthD / 2 + 0.015));
  } else {
    const halfGate = gateWidth / 2;
    const leftPostX = -halfGate - 0.036;
    const rightPostX = halfGate + 0.036;
    const endLeftX = -length / 2 + 0.036;
    const endRightX = length / 2 - 0.036;

    addFencePost(K, g, m, `${name}.gatePierL`, leftPostX, height + 0.04);
    addFencePost(K, g, m, `${name}.gatePierR`, rightPostX, height + 0.04);

    if (leftPostX - endLeftX > 0.14) {
      addFencePost(K, g, m, `${name}.endPostL`, endLeftX, height);
      populateBay(endLeftX + 0.028, leftPostX - 0.028);
    }
    if (endRightX - rightPostX > 0.14) {
      addFencePost(K, g, m, `${name}.endPostR`, endRightX, height);
      populateBay(rightPostX + 0.028, endRightX - 0.028);
    }

    // Hinged swinging gate leaf (hinge at x = -gateWidth / 2, swings toward +Z)
    const maxRad = (maxAngleDeg * pi) / 180;
    const pivot = K.dynamic(g, `${name}.gatePivot`, -halfGate, 0, 0);
    const leafW = gateWidth - 0.016;
    const leafBot = 0.045;
    const leafTop = height - 0.02;

    // Gate stiles & rails
    K.boxOn(pivot, m.iron, 0.02, leafBot, 0, 0.032, leafTop - leafBot - 0.08, 0.032).name = `${name}.stileHinge`;
    K.boxOn(pivot, m.iron, leafW - 0.02, leafBot, 0, 0.032, leafTop - leafBot - 0.08, 0.032).name = `${name}.stileLatch`;
    K.box(pivot, m.iron, leafW / 2, leafBot + 0.04, 0, leafW, 0.026, 0.028).name = `${name}.gateBotRail`;
    K.box(pivot, m.iron, leafW / 2, subRailY, 0, leafW, 0.022, 0.026).name = `${name}.gateMidRail`;
    K.box(pivot, m.iron, leafW / 2, topRailY, 0, leafW, 0.026, 0.028).name = `${name}.gateTopRail`;
    K.rod(pivot, m.iron, [0.024, leafBot + 0.05, 0], [leafW - 0.024, subRailY - 0.02, 0], 0.01, 8).name =
      `${name}.gateBrace`;

    const gCount = Math.max(2, Math.floor((leafW - 0.10) / picketSpacing));
    for (let i = 0; i < gCount; i++) {
      const px = lerp(0.08, leafW - 0.08, gCount === 1 ? 0.5 : i / (gCount - 1));
      addPicketWithFinial(K, pivot, m, `${name}.gate`, px, leafBot + 0.04, leafTop);
    }

    // Brass latch plate & grip handle on both faces
    K.box(pivot, m.brass, leafW - 0.055, 0.94, 0, 0.055, 0.14, 0.042).name = `${name}.latchPlate`;
    for (const sz of [-1, 1]) {
      K.rod(pivot, m.brass, [leafW - 0.055, 0.96, sz * 0.02], [leafW - 0.055, 0.96, sz * 0.06], 0.008, 8).name =
        `${name}.handlePost`;
      K.rod(pivot, m.brass, [leafW - 0.055, 0.96, sz * 0.06], [leafW - 0.14, 0.96, sz * 0.06], 0.007, 8).name =
        `${name}.handleLever`;
    }
    anchors.gate = pivot;
    anchors.handleFront = gripAnchor(K, pivot, `${name}.handleFront`, leafW - 0.10, 0.96, 0.06);

    // Mark ONLY the animated gate leaf meshes `nxNoBake = true`
    markSubtreeNoBake(pivot);

    api.setOpen = function setOpen(u) {
      assertApiFinite(u, 'u', `${fn}.setOpen`);
      pivot.rotation.y = -maxRad * clamp(u, 0, 1);
    };
    api.setOpen(open);

    tagDoorSwing(g, {
      id: `${name}.swing`,
      hinge: [-halfGate, 0],
      radius: gateWidth,
      fromAngle: 0,
      toAngle: maxRad,
    });

    solids.push(
      solidSpan('leftWing', -length / 2, -halfGate, 0, height + 0.07, -plinthD / 2 - 0.015, plinthD / 2 + 0.015),
      solidSpan('rightWing', halfGate, length / 2, 0, height + 0.07, -plinthD / 2 - 0.015, plinthD / 2 + 0.015),
    );
  }

  tagFurniture(g, {
    id: name,
    kind: 'fence',
    corridorExempt: Boolean(gate),
    solids,
  });

  return expose(g, api, anchors, {
    length,
    height,
    plinthHeight,
    gate,
    gateWidth: gate ? gateWidth : 0,
    maxAngle: gate ? (maxAngleDeg * pi) / 180 : 0,
  });
}

// ── 7. Sidewalk Bistro Set (Round Cafe Table + 0..4 Paired Chairs) ──────────

function buildBistroChair(K, parent, m, name, seatY, pairedSurfaceId, x, z, yaw) {
  const c = K.anchor(parent, name, x, 0, z);
  c.rotation.y = yaw;
  const seatR = 0.185;
  const boardY = seatY - 0.024;
  const backTopY = seatY + 0.41;

  // Bentwood/iron contoured circular seat
  K.lathe(
    c,
    m.wood,
    [
      [0, boardY],
      [seatR - 0.008, boardY],
      [seatR, boardY + 0.012],
      [seatR - 0.006, seatY],
      [0, seatY],
    ],
    0,
    0,
    0,
    20,
  ).name = `${name}.seat`;

  // 4 slender splayed cast-iron legs with grounded foot pads at y = 0
  const legAngles = [pi * 0.25, pi * 0.75, pi * 1.25, pi * 1.75];
  for (let i = 0; i < 4; i++) {
    const a = legAngles[i];
    const bx = cos(a) * 0.175;
    const bz = sin(a) * 0.175;
    const tx = cos(a) * 0.145;
    const tz = sin(a) * 0.145;
    K.cylOn(c, m.iron, bx, 0, bz, 0.012, 0.012, 8).name = `${name}.foot`;
    K.rod(c, m.iron, [bx, 0.008, bz], [tx, boardY + 0.004, tz], 0.01, 8).name = `${name}.leg`;
  }
  K.ring(c, m.iron, 0, 0.17, 0, 0.155, 0.007, 20, 6).name = `${name}.stretcher`;

  // Curved bentwood / wrought-iron Parisian café hoop backrest at -Z (sitter faces +Z)
  K.pipe(
    c,
    m.iron,
    [
      [-0.14, boardY, -0.11],
      [-0.16, seatY + 0.18, -0.155],
      [-0.11, backTopY, -0.185],
      [0, backTopY + 0.02, -0.19],
      [0.11, backTopY, -0.185],
      [0.16, seatY + 0.18, -0.155],
      [0.14, boardY, -0.11],
    ],
    0.011,
    8,
  ).name = `${name}.backHoop`;
  K.pipe(
    c,
    m.iron,
    [
      [-0.08, seatY + 0.02, -0.145],
      [-0.06, seatY + 0.21, -0.172],
      [0, backTopY - 0.07, -0.182],
      [0.06, seatY + 0.21, -0.172],
      [0.08, seatY + 0.02, -0.145],
    ],
    0.008,
    8,
  ).name = `${name}.backInnerHoop`;

  const seatAnchor = K.anchor(c, `${name}.seatAnchor`, 0, seatY, 0.01);
  const solids = [
    solidSpan('legsAndSeat', -0.19, 0.19, 0, seatY, -0.19, 0.19),
    solidSpan('back', -0.175, 0.175, seatY, backTopY + 0.032, -0.205, -0.11),
  ];
  tagFurniture(c, { id: name, kind: 'chair', seatY, pairedSurfaceId, solids });
  return expose(c, {}, { seatAnchor }, { seatY, width: 0.38, depth: 0.39 });
}

/**
 * Parisian sidewalk bistro set: round marble/oak cafe table (`topY = 0.74`,
 * `underApronY = 0.686`) on weighted cast-iron tripod pedestal with `chairs = 0..4`
 * paired bentwood/iron bistro chairs (`seatY = 0.45`, `underApronY - seatY = 0.236 m >= 0.22 m`).
 */
export function createSidewalkBistroSet(K, parent, opts = {}) {
  const fn = 'createSidewalkBistroSet';
  const o = assertOptsObject(opts, fn);
  const { chairs = 2, radius = 0.44, topY = 0.74, seatY = 0.45 } = o;

  assertIntRange(chairs, 0, 4, 'chairs', fn);
  assertRange(radius, 0.32, 0.85, 'radius', fn);
  assertRange(topY, 0.68, 0.84, 'topY', fn);
  assertRange(seatY, 0.38, 0.50, 'seatY', fn);

  const slabH = 0.028;
  const apronH = 0.026;
  const underApronY = Number((topY - slabH - apronH).toFixed(4)); // 0.686 for default topY = 0.74
  if (underApronY - seatY < 0.22 - 1e-9) {
    throw new RangeError(
      `${fn}: underApronY (${underApronY}) - seatY (${seatY}) must be >= 0.22 m`,
    );
  }

  const name = uid('SidewalkBistroSet', o.name);
  const m = outdoorPalette(K, o.materials);
  const g = seat(K.anchor(parent, name), o);

  // Weighted cast-iron 3-claw tripod pedestal grounded cleanly at y = 0
  K.lathe(
    g,
    m.iron,
    [
      [0, 0.025],
      [0.09, 0.025],
      [0.10, 0.07],
      [0.068, 0.14],
      [0.044, 0.20],
      [0.036, underApronY - 0.04],
      [0.072, underApronY],
      [0, underApronY],
    ],
    0,
    0,
    0,
    20,
  ).name = `${name}.column`;

  for (let i = 0; i < 3; i++) {
    const a = (i * tau) / 3 + pi / 6;
    const cx = cos(a);
    const cz = sin(a);
    K.pipe(
      g,
      m.iron,
      [
        [cx * 0.05, 0.16, cz * 0.05],
        [cx * 0.14, 0.095, cz * 0.14],
        [cx * 0.22, 0.035, cz * 0.22],
        [cx * 0.245, 0.015, cz * 0.245],
      ],
      0.016,
      8,
    ).name = `${name}.clawLeg`;
    K.cylOn(g, m.iron, cx * 0.245, 0, cz * 0.245, 0.022, 0.018, 10).name = `${name}.clawPad`;
  }

  // Under-apron spider & round tabletop with brass edge gallery
  K.cylOn(g, m.iron, 0, underApronY, 0, radius * 0.42, apronH, 16, radius * 0.56).name = `${name}.apron`;
  K.lathe(
    g,
    m.paper,
    [
      [0, topY - slabH],
      [radius - 0.006, topY - slabH],
      [radius - 0.006, topY],
      [0, topY],
    ],
    0,
    0,
    0,
    28,
  ).name = `${name}.top`;
  K.turnHollow(
    g,
    m.brass,
    [
      [radius - 0.006, topY - slabH - 0.002],
      [radius + 0.004, topY - slabH - 0.002],
      [radius + 0.006, topY - slabH * 0.5],
      [radius + 0.004, topY + 0.001],
    ],
    [
      [radius - 0.006, topY + 0.001],
      [radius - 0.006, topY - slabH - 0.002],
    ],
    0,
    0,
    0,
    28,
  ).name = `${name}.brassRim`;

  // Tag round tabletop as 16-sided convex polygon of user edges for placePropSafely & pairChairToDesk
  const polySides = 16;
  const polygon = [];
  const edges = [];
  for (let i = 0; i < polySides; i++) {
    const a = (i * tau) / polySides;
    polygon.push([radius * cos(a), radius * sin(a)]);
    edges.push('user_edge');
  }

  const surface = tagSurface(g, {
    id: `${name}.top`,
    type: 'table',
    topY,
    underApronY,
    polygon,
    edges,
  });

  tagFurniture(g, {
    id: name,
    kind: 'table',
    solids: [
      solidSpan('base', -0.265, 0.265, 0, 0.18, -0.265, 0.265),
      solidSpan('column', -0.072, 0.072, 0.18, underApronY, -0.072, 0.072),
      solidSpan('top', -radius - 0.006, radius + 0.006, underApronY, topY + 0.001, -radius - 0.006, radius + 0.006),
    ],
  });

  // Paired bentwood/iron café chairs arranged cleanly around the table
  const chairList = [];
  const chairDist = radius + 0.19;
  for (let i = 0; i < chairs; i++) {
    const a = (i * tau) / Math.max(1, chairs);
    const cx = cos(a) * chairDist;
    const cz = sin(a) * chairDist;
    const yaw = Math.atan2(-cos(a), -sin(a));
    chairList.push(buildBistroChair(K, g, m, `${name}.chair.${i}`, seatY, surface.id, cx, cz, yaw));
  }

  return expose(
    g,
    {},
    { chairs: chairList, tableTop: K.anchor(g, `${name}.tableTop`, 0, topY, 0) },
    { radius, topY, underApronY, seatY, chairs, surfaceId: surface.id },
  );
}

// ── 8. Street Bollard ────────────────────────────────────────────────────────

/**
 * Chamfered cast-iron or dressed-stone street bollard with decorative neck ring & cap.
 */
export function createStreetBollard(K, parent, opts = {}) {
  const fn = 'createStreetBollard';
  const o = assertOptsObject(opts, fn);
  const { style = 'iron', height = 0.92, radius = 0.11, chainRings = false } = o;

  assertEnum(style, ['iron', 'stone'], 'style', fn);
  assertRange(height, 0.55, 1.45, 'height', fn);
  assertRange(radius, 0.06, 0.25, 'radius', fn);
  assertBool(chainRings, 'chainRings', fn);

  const name = uid('StreetBollard', o.name);
  const m = outdoorPalette(K, o.materials);
  const g = seat(K.anchor(parent, name), o);

  const segs = style === 'stone' ? 8 : 16;
  const mat = style === 'stone' ? m.stone : m.iron;
  const baseR = radius * 1.24;
  const neckY = height - radius * 1.45;

  K.lathe(
    g,
    mat,
    [
      [0, 0],
      [baseR, 0],
      [baseR, 0.065],
      [radius * 1.12, 0.11],
      [radius * 1.04, 0.18],
      [radius * 0.94, neckY - 0.04],
      [radius * 0.80, neckY],
      [radius * 0.96, neckY + 0.035],
      [radius * 0.86, neckY + 0.07],
      [radius * 0.64, height - 0.035],
      [radius * 0.28, height - 0.008],
      [0, height],
    ],
    0,
    0,
    0,
    segs,
  ).name = `${name}.body`;

  // Decorative brass/bronze neck collar ring
  K.ring(g, style === 'stone' ? m.bronze : m.brass, 0, neckY + 0.015, 0, radius * 0.92, 0.012, 20, 8).name =
    `${name}.neckRing`;

  if (chainRings) {
    for (const sx of [-1, 1]) {
      const eye = K.ring(g, m.iron, sx * (radius * 0.98), neckY - 0.06, 0, 0.032, 0.007, 14, 6);
      eye.rotation.set(0, pi / 2, 0);
      eye.name = `${name}.chainRing`;
    }
  }

  const cap = K.anchor(g, `${name}.cap`, 0, height, 0);
  const spanX = chainRings ? baseR + 0.04 : baseR;

  tagFurniture(g, {
    id: name,
    kind: 'bollard',
    solids: [solidSpan('bollard', -spanX, spanX, 0, height, -baseR, baseR)],
  });

  return expose(g, {}, { cap }, { style, height, radius, chainRings });
}

// ── 9. Carved Ashlar Stone Planter Box ───────────────────────────────────────

/**
 * Carved ashlar street planter with recessed soil bed (`tagSurface` at `soilY`
 * with bounded walls so `placePropSafely(pottedPlant, planter, { strict: true })`
 * seats botanicals cleanly without wall penetration).
 */
export function createStonePlanterBox(K, parent, opts = {}) {
  const fn = 'createStonePlanterBox';
  const o = assertOptsObject(opts, fn);
  const { width = 0.96, depth = 0.68, height = 0.56, wallThickness = 0.08 } = o;

  assertRange(width, 0.45, 3.0, 'width', fn);
  assertRange(depth, 0.45, 2.0, 'depth', fn);
  assertRange(height, 0.30, 1.2, 'height', fn);
  assertRange(wallThickness, 0.04, Math.min(width, depth) * 0.30, 'wallThickness', fn);

  const name = uid('StonePlanterBox', o.name);
  const m = outdoorPalette(K, o.materials);
  const g = seat(K.anchor(parent, name), o);

  const plinthH = 0.07;
  const copingH = 0.05;
  const soilY = Number((height - 0.075).toFixed(4));
  const innerW = width - wallThickness * 2;
  const innerD = depth - wallThickness * 2;
  const plinthOver = 0.025;
  const copingOver = 0.022;

  // Grounded stepped plinth base (y = 0..plinthH)
  K.boxOn(g, m.plinth, 0, 0, 0, width + plinthOver * 2, plinthH, depth + plinthOver * 2).name = `${name}.plinth`;

  // 4 carved ashlar enclosure walls (plinthH .. height - copingH)
  const wallH = height - plinthH - copingH;
  for (const sz of [-1, 1]) {
    K.boxOn(g, m.stone, 0, plinthH, sz * (innerD / 2 + wallThickness / 2), width, wallH, wallThickness).name =
      `${name}.wallZ`;
    // Relief frame panel bar on outer face
    K.box(g, m.sandstone, 0, plinthH + wallH * 0.5, sz * (depth / 2 + 0.008), width - 0.14, wallH - 0.10, 0.016).name =
      `${name}.panelZ`;
  }
  for (const sx of [-1, 1]) {
    K.boxOn(g, m.stone, sx * (innerW / 2 + wallThickness / 2), plinthH, 0, wallThickness, wallH, innerD).name =
      `${name}.wallX`;
    K.box(g, m.sandstone, sx * (width / 2 + 0.008), plinthH + wallH * 0.5, 0, 0.016, wallH - 0.10, depth - 0.14).name =
      `${name}.panelX`;
  }

  // Moulded overhanging stone coping rim (4 perimeter bars, inner cavity open)
  const rimW = wallThickness + copingOver;
  for (const sz of [-1, 1]) {
    K.roundedBox(
      g,
      m.stone,
      0,
      height - copingH / 2,
      sz * (innerD / 2 + rimW / 2),
      width + copingOver * 2,
      copingH,
      rimW,
      { radius: 0.006 },
    ).name = `${name}.copingZ`;
  }
  for (const sx of [-1, 1]) {
    K.roundedBox(
      g,
      m.stone,
      sx * (innerW / 2 + rimW / 2),
      height - copingH / 2,
      0,
      rimW,
      copingH,
      innerD,
      { radius: 0.006 },
    ).name = `${name}.copingX`;
  }

  // Dark loam soil bed inside the planter cavity reaching exact `soilY`
  const soilMat = m.soil.clone();
  soilMat.color.set('#2A211B');
  soilMat.roughness = 0.96;
  soilMat.name = 'planterLoamSoil';
  K.boxOn(g, soilMat, 0, plinthH, 0, innerW - 0.002, soilY - plinthH, innerD - 0.002).name = `${name}.soil`;

  const surface = tagSurface(g, {
    id: `${name}.soil`,
    type: 'pedestal',
    topY: soilY,
    rect: { minX: -innerW / 2, maxX: innerW / 2, minZ: -innerD / 2, maxZ: innerD / 2 },
    edges: { minZ: 'bounded', maxZ: 'bounded', minX: 'bounded', maxX: 'bounded' },
  });

  // 5 non-overlapping solids leaving the cavity above `soilY` open for planted props
  tagFurniture(g, {
    id: name,
    kind: 'planter',
    solids: [
      solidSpan('base', -width / 2 - plinthOver, width / 2 + plinthOver, 0, soilY, -depth / 2 - plinthOver, depth / 2 + plinthOver),
      solidSpan('rimFront', -width / 2 - copingOver, width / 2 + copingOver, soilY, height, innerD / 2, depth / 2 + copingOver),
      solidSpan('rimBack', -width / 2 - copingOver, width / 2 + copingOver, soilY, height, -depth / 2 - copingOver, -innerD / 2),
      solidSpan('rimLeft', -width / 2 - copingOver, -innerW / 2, soilY, height, -innerD / 2, innerD / 2),
      solidSpan('rimRight', innerW / 2, width / 2 + copingOver, soilY, height, -innerD / 2, innerD / 2),
    ],
  });

  return expose(
    g,
    {},
    { soilCenter: K.anchor(g, `${name}.soilCenter`, 0, soilY, 0) },
    { width, depth, height, soilY, innerWidth: innerW, innerDepth: innerD, surfaceId: surface.id },
  );
}

// ── 10. Wall-Mounted Shop Awning ─────────────────────────────────────────────

/**
 * Wall-mounted (`mounted: true`, rear plane `z = 0`, projecting `+Z`) sloped striped
 * canvas shop awning with scalloped valance, front roller bar, and brass wall brackets.
 */
export function createShopAwning(K, parent, opts = {}) {
  const fn = 'createShopAwning';
  const o = assertOptsObject(opts, fn);
  const {
    width = 2.6,
    projection = 1.05,
    drop = 0.58,
    valanceHeight = 0.22,
    stripes = 10,
    colors = {},
  } = o;

  assertRange(width, 0.8, 6.0, 'width', fn);
  assertRange(projection, 0.4, 2.2, 'projection', fn);
  assertRange(drop, 0.2, 1.4, 'drop', fn);
  assertRange(valanceHeight, 0.08, 0.45, 'valanceHeight', fn);
  assertIntRange(stripes, 2, 32, 'stripes', fn);
  if (typeof colors !== 'object' || colors === null || Array.isArray(colors)) {
    throw new TypeError(`${fn}: colors must be an object`);
  }
  assertHexOptional(colors.primary, 'colors.primary', fn);
  assertHexOptional(colors.secondary, 'colors.secondary', fn);

  const name = uid('ShopAwning', o.name);
  const m = outdoorPalette(K, o.materials);
  const g = seat(K.anchor(parent, name), o);

  const stripeMatA = colors.primary ? K.mat(colors.primary, 0.86, 0) : m.oxblood;
  const stripeMatB = colors.secondary ? K.mat(colors.secondary, 0.86, 0) : m.linen;

  // Wall-flush rear header ledger (z in [0, 0.048], y in [-0.064, 0])
  K.box(g, m.walnut, 0, -0.032, 0.024, width + 0.04, 0.064, 0.048).name = `${name}.ledger`;

  // Sloped striped canvas canopy panels (strictly z >= 0.02)
  const startZ = 0.035;
  const startY = -0.024;
  const endZ = projection;
  const endY = -drop;
  const runZ = endZ - startZ;
  const runY = startY - endY;
  const slopeLen = Math.hypot(runZ, runY);
  const slopeAng = Math.atan2(runY, runZ);
  const midZ = (startZ + endZ) * 0.5;
  const midY = (startY + endY) * 0.5;
  const stripeW = width / stripes;

  for (let i = 0; i < stripes; i++) {
    const sx = -width / 2 + (i + 0.5) * stripeW;
    const mat = i % 2 === 0 ? stripeMatA : stripeMatB;

    const panel = K.box(g, mat, sx, midY, midZ, stripeW - 0.001, 0.018, slopeLen);
    panel.rotation.x = slopeAng;
    panel.name = `${name}.canopyStripe.${i}`;

    // Scalloped hanging valance tab along front edge (z = projection - 0.014 .. projection)
    const hw = (stripeW - 0.001) * 0.5;
    const archR = Math.min(hw, valanceHeight * 0.42);
    const straightH = valanceHeight - archR;
    const scallop = new T.Shape();
    scallop.moveTo(-hw, 0);
    scallop.lineTo(hw, 0);
    scallop.lineTo(hw, -straightH);
    scallop.absarc(0, -straightH, archR, 0, -pi, true);
    scallop.lineTo(-hw, -straightH);
    scallop.closePath();
    K.carve(g, mat, scallop, 0.014, 0, sx, endY, endZ - 0.014).name = `${name}.valance.${i}`;
  }

  // Front brass roller tube & end caps
  const roller = K.cyl(g, m.brass, 0, endY - 0.006, endZ - 0.018, 0.018, width + 0.04, 14);
  roller.rotation.z = pi / 2;
  roller.name = `${name}.roller`;
  for (const sx of [-1, 1]) {
    K.egg(g, m.brass, sx * (width / 2 + 0.025), endY - 0.006, endZ - 0.018, 0.024).name = `${name}.rollerCap`;
  }

  // Brass wall brackets (flush against z = 0)
  const bracketXs =
    width >= 3.2 ? [-(width / 2 - 0.08), 0, width / 2 - 0.08] : [-(width / 2 - 0.08), width / 2 - 0.08];
  const strutBotY = endY - valanceHeight * 0.85;
  for (let i = 0; i < bracketXs.length; i++) {
    const bx = bracketXs[i];
    // Flush brass mounting backplate at z = [0, 0.018]
    K.box(g, m.brass, bx, (endY + strutBotY) * 0.5, 0.009, 0.052, valanceHeight + 0.08, 0.018).name =
      `${name}.backplate`;
    // Horizontal extension arm & diagonal tension brace
    K.rod(g, m.brass, [bx, endY - 0.006, 0.018], [bx, endY - 0.006, endZ - 0.018], 0.012, 8).name = `${name}.arm`;
    K.rod(g, m.brass, [bx, strutBotY, 0.018], [bx, endY - 0.01, endZ - 0.08], 0.01, 8).name = `${name}.brace`;
    K.pipe(
      g,
      m.brass,
      [
        [bx, endY - 0.01, 0.14],
        [bx, endY - 0.09, 0.24],
        [bx, strutBotY + 0.04, 0.12],
      ],
      0.007,
      6,
    ).name = `${name}.scroll`;
  }

  const totalHeight = drop + valanceHeight;
  tagProp(g, { id: name, mounted: true, bottomY: -totalHeight });

  return expose(
    g,
    {},
    { frontEdge: K.anchor(g, `${name}.frontEdge`, 0, endY, endZ) },
    { width, projection, drop, valanceHeight, totalHeight, stripes,
      rainSurface: { minX: -width / 2, maxX: width / 2, minZ: startZ, maxZ: endZ,
        y: startY + 0.009 / Math.cos(slopeAng), yEnd: endY + 0.009 / Math.cos(slopeAng) } },
  );
}

// ── 11. Vintage Freestanding Pillar Mailbox ──────────────────────────────────

/**
 * Freestanding cast-iron pillar postbox with hinged brass letter flap (`api.setFlap(u)`,
 * `nxNoBake = true`) and collection schedule frame.
 */
export function createVintageMailbox(K, parent, opts = {}) {
  const fn = 'createVintageMailbox';
  const o = assertOptsObject(opts, fn);
  const { height = 1.38, radius = 0.20, flap = 0, color } = o;

  assertRange(height, 0.95, 1.85, 'height', fn);
  assertRange(radius, 0.13, 0.34, 'radius', fn);
  assertRange(flap, 0, 1, 'flap', fn);
  assertHexOptional(color, 'color', fn);

  const name = uid('VintageMailbox', o.name);
  const m = outdoorPalette(K, o.materials);
  const g = seat(K.anchor(parent, name), o);

  const bodyMat = color ? K.mat(color, 0.44, 0.35) : m.oxblood;
  const baseR = radius * 1.24;
  const plinthH = 0.18;
  const capBaseY = height - 0.24;
  const slotY = capBaseY - 0.14;

  // Grounded cast-iron stepped plinth (y = 0..plinthH)
  K.lathe(
    g,
    m.iron,
    [
      [0, 0],
      [baseR, 0],
      [baseR, 0.06],
      [radius * 1.14, 0.10],
      [radius * 1.06, plinthH],
      [0, plinthH],
    ],
    0,
    0,
    0,
    24,
  ).name = `${name}.plinth`;

  // Main cylindrical cast-iron pillar body
  K.cylOn(g, bodyMat, 0, plinthH, 0, radius, capBaseY - plinthH, 24).name = `${name}.pillar`;

  // Decorative waist collar rings
  K.ring(g, bodyMat, 0, plinthH + 0.02, 0, radius + 0.012, 0.014, 24, 8).name = `${name}.baseRing`;
  K.ring(g, bodyMat, 0, capBaseY - 0.02, 0, radius + 0.016, 0.016, 24, 8).name = `${name}.neckRing`;

  // Front collection schedule frame (+Z)
  const plateY = lerp(plinthH, slotY, 0.54);
  K.roundedBox(g, m.brass, 0, plateY, radius + 0.006, radius * 0.92, 0.18, 0.022, { radius: 0.005 }).name =
    `${name}.plateFrame`;
  K.box(g, m.paper, 0, plateY, radius + 0.019, radius * 0.76, 0.135, 0.006).name = `${name}.schedule`;

  // Letter-slot aperture surround hood
  const slotW = Math.min(0.24, radius * 1.16);
  K.roundedBox(g, bodyMat, 0, slotY, radius + 0.008, slotW + 0.044, 0.088, 0.036, { radius: 0.008 }).name =
    `${name}.slotFrame`;
  K.box(g, m.iron, 0, slotY, radius + 0.024, slotW, 0.042, 0.012).name = `${name}.slotRecess`;

  // Hinged mail flap (`nxNoBake = true`) pivoted along top lip of the slot
  const flapPivot = K.dynamic(g, `${name}.flapPivot`, 0, slotY + 0.024, radius + 0.028);
  K.roundedBox(flapPivot, m.brass, 0, -0.024, 0.007, slotW + 0.012, 0.052, 0.012, { radius: 0.004 }).name =
    `${name}.flapPlate`;
  K.box(flapPivot, m.brass, 0, -0.046, 0.016, slotW * 0.65, 0.010, 0.012).name = `${name}.flapLip`;
  markSubtreeNoBake(flapPivot);

  // Overhanging fluted weather cap & dome finial crown
  K.lathe(
    g,
    bodyMat,
    [
      [0, capBaseY],
      [radius * 1.24, capBaseY],
      [radius * 1.26, capBaseY + 0.035],
      [radius * 1.12, capBaseY + 0.065],
      [radius * 0.96, capBaseY + 0.14],
      [radius * 0.56, capBaseY + 0.195],
      [radius * 0.24, height - 0.025],
      [0, height],
    ],
    0,
    0,
    0,
    24,
  ).name = `${name}.cap`;

  function setFlap(u) {
    assertApiFinite(u, 'u', `${fn}.setFlap`);
    flapPivot.rotation.x = -1.08 * clamp(u, 0, 1);
  }
  setFlap(flap);

  tagFurniture(g, {
    id: name,
    kind: 'mailbox',
    solids: [solidSpan('pillar', -baseR, baseR, 0, height, -baseR, baseR + 0.045)],
  });

  return expose(
    g,
    { setFlap },
    { flap: flapPivot, slot: K.anchor(g, `${name}.slot`, 0, slotY, radius + 0.03) },
    { height, radius, slotY },
  );
}

// ── 12. Cast-Iron Street Signpost ────────────────────────────────────────────

/**
 * Cast-iron directional street signpost with stacked arrow blade arms (`blades = 1..4`)
 * and turned finial crown.
 */
export function createStreetSignpost(K, parent, opts = {}) {
  const fn = 'createStreetSignpost';
  const o = assertOptsObject(opts, fn);
  const { height = 2.85, blades = 2, bladeLength = 0.62, bladeHeight = 0.14, bladeAngles } = o;

  assertRange(height, 1.8, 4.5, 'height', fn);
  assertIntRange(blades, 1, 4, 'blades', fn);
  assertRange(bladeLength, 0.30, 1.10, 'bladeLength', fn);
  assertRange(bladeHeight, 0.08, 0.24, 'bladeHeight', fn);

  const defaultAngles = [0, pi * 0.5, pi, -pi * 0.5];
  let angles;
  if (bladeAngles !== undefined) {
    if (!Array.isArray(bladeAngles) || bladeAngles.length < blades) {
      throw new RangeError(`${fn}: bladeAngles must be an array of at least ${blades} finite angles`);
    }
    angles = [];
    for (let i = 0; i < blades; i++) {
      assertFinite(bladeAngles[i], `bladeAngles[${i}]`, fn);
      angles.push(bladeAngles[i]);
    }
  } else {
    angles = defaultAngles.slice(0, blades);
  }

  const name = uid('StreetSignpost', o.name);
  const m = outdoorPalette(K, o.materials);
  const g = seat(K.anchor(parent, name), o);

  const plinthTop = 0.58;
  const finialBaseY = height - 0.18;

  // Grounded turned cast-iron pedestal base (y = 0..plinthTop)
  K.lathe(
    g,
    m.iron,
    [
      [0, 0],
      [0.16, 0],
      [0.16, 0.045],
      [0.13, 0.08],
      [0.105, 0.16],
      [0.088, 0.44],
      [0.102, 0.49],
      [0.062, plinthTop],
      [0, plinthTop],
    ],
    0,
    0,
    0,
    12,
  ).name = `${name}.plinth`;

  // Tapered cast-iron post & decorative collar rings
  K.cylOn(g, m.iron, 0, plinthTop, 0, 0.048, finialBaseY - plinthTop, 16, 0.036).name = `${name}.post`;
  K.ring(g, m.iron, 0, lerp(plinthTop, finialBaseY, 0.45), 0, 0.048, 0.011, 16, 6).name = `${name}.midRing`;

  // Stacked directional arrow blade arms
  const bladeAnchors = [];
  const stepY = bladeHeight + 0.038;
  const firstBladeY = finialBaseY - 0.06 - bladeHeight * 0.5;
  const lowestBladeY = firstBladeY - (blades - 1) * stepY - bladeHeight * 0.5;

  for (let i = 0; i < blades; i++) {
    const by = firstBladeY - i * stepY;
    const arm = K.anchor(g, `${name}.blade.${i}`, 0, by, 0);
    arm.rotation.y = angles[i];

    K.cyl(arm, m.iron, 0, 0, 0, 0.046, bladeHeight * 0.72, 14).name = `${name}.collar.${i}`;

    // Closed pointed pentagonal directional arrow blade extending along +X
    const tipStart = bladeLength - bladeHeight * 0.55;
    const hh = bladeHeight * 0.5;
    const bladeShape = new T.Shape();
    bladeShape.moveTo(0.038, -hh);
    bladeShape.lineTo(tipStart, -hh);
    bladeShape.lineTo(bladeLength, 0);
    bladeShape.lineTo(tipStart, hh);
    bladeShape.lineTo(0.038, hh);
    bladeShape.closePath();
    K.carve(arm, m.iron, bladeShape, 0.022, 0, 0, 0, -0.011).name = `${name}.bladeBody.${i}`;

    // Recessed parchment enamel sign face on both sides
    const faceW = Math.max(0.12, tipStart - 0.08);
    for (const sz of [-1, 1]) {
      K.box(arm, m.paper, 0.055 + faceW * 0.5, 0, sz * 0.0125, faceW, bladeHeight - 0.032, 0.004).name =
        `${name}.bladeFace.${i}`;
    }

    // Small decorative scroll bracket under blade root
    K.pipe(
      arm,
      m.iron,
      [
        [0.038, -hh - 0.035, 0],
        [0.11, -hh - 0.022, 0],
        [0.16, -hh, 0],
      ],
      0.007,
      6,
    ).name = `${name}.bladeBrace.${i}`;

    bladeAnchors.push(arm);
  }

  // Turned cast-iron acorn finial crown
  K.lathe(
    g,
    m.iron,
    [
      [0, finialBaseY],
      [0.052, finialBaseY],
      [0.046, finialBaseY + 0.03],
      [0.032, finialBaseY + 0.055],
      [0.044, finialBaseY + 0.10],
      [0.028, finialBaseY + 0.145],
      [0.012, height - 0.015],
      [0, height],
    ],
    0,
    0,
    0,
    14,
  ).name = `${name}.finial`;

  tagFurniture(g, {
    id: name,
    kind: 'signpost',
    solids: [
      solidSpan('plinth', -0.16, 0.16, 0, plinthTop, -0.16, 0.16),
      solidSpan('post', -0.052, 0.052, plinthTop, lowestBladeY, -0.052, 0.052),
      solidSpan('blades', -bladeLength, bladeLength, lowestBladeY - 0.04, height, -bladeLength, bladeLength),
    ],
  });

  return expose(
    g,
    {},
    { finial: K.anchor(g, `${name}.finialAnchor`, 0, height, 0), blades: bladeAnchors },
    { height, blades, bladeLength, bladeHeight },
  );
}

// ── 13. Chamfered Granite Curb Section & Gutter Apron ────────────────────────

/**
 * Segmented chamfered granite curbstone and street gutter apron (`tagFurniture` + `tagSurface`).
 * Curbstone lies toward `-Z` and gutter apron projects toward `+Z` (street side).
 */
export function createCurbSection(K, parent, opts = {}) {
  const fn = 'createCurbSection';
  const o = assertOptsObject(opts, fn);
  const {
    length = 2.4,
    curbWidth = 0.24,
    curbHeight = 0.16,
    gutterWidth = 0.34,
    gutterThickness = 0.04,
    chamfer = 0.025,
    blocks = 3,
  } = o;

  assertRange(length, 0.4, 8.0, 'length', fn);
  assertRange(curbWidth, 0.10, 0.60, 'curbWidth', fn);
  assertRange(curbHeight, 0.06, 0.35, 'curbHeight', fn);
  assertRange(gutterWidth, 0.10, 0.80, 'gutterWidth', fn);
  assertRange(gutterThickness, 0.018, curbHeight - 0.015, 'gutterThickness', fn);
  assertRange(chamfer, 0.005, Math.min(curbWidth, curbHeight) * 0.42, 'chamfer', fn);
  assertIntRange(blocks, 1, 20, 'blocks', fn);

  const name = uid('CurbSection', o.name);
  const m = outdoorPalette(K, o.materials);
  const g = seat(K.anchor(parent, name), o);

  const totalD = curbWidth + gutterWidth;
  const zBack = -totalD / 2;
  const zCurbFront = zBack + curbWidth;
  const zGutterFront = totalD / 2;

  // Build chamfered granite curbstone blocks along X (with crisp mortar reveals)
  const blockLen = length / blocks;
  const jointGap = blocks > 1 ? Math.min(0.008, blockLen * 0.025) : 0;

  const curbProfile = new T.Shape();
  // Shape XY maps to local (Z, Y) after rotating +pi/2 around Y (or extruding along +X via rotateY)
  // Using (-z, y) so after rotateY(pi/2): (x, y, z)_world = (z_ext, y_shape, -x_shape) -> z = x_orig!
  curbProfile.moveTo(-zBack, 0);
  curbProfile.lineTo(-zCurbFront, 0);
  curbProfile.lineTo(-zCurbFront, curbHeight - chamfer);
  curbProfile.lineTo(-(zCurbFront - chamfer), curbHeight);
  curbProfile.lineTo(-zBack, curbHeight);
  curbProfile.closePath();

  for (let i = 0; i < blocks; i++) {
    const x0 = -length / 2 + i * blockLen + (i === 0 ? 0 : jointGap * 0.5);
    const segLen = blockLen - (i === 0 || i === blocks - 1 ? jointGap * 0.5 : jointGap);
    const geo = new T.ExtrudeGeometry(curbProfile, { depth: segLen, bevelEnabled: false });
    geo.rotateY(pi / 2);
    K.applyBoxProjectedUVs(geo, 1.0);
    K.ensureOutward(geo);
    const blk = K.solid(K.mesh(g, geo, m.stone, x0, 0, 0));
    blk.name = `${name}.curbBlock.${i}`;
  }

  // Mortar backing joints between blocks so there is no light leak
  if (blocks > 1) {
    for (let i = 1; i < blocks; i++) {
      const jx = -length / 2 + i * blockLen;
      K.boxOn(
        g,
        m.plinth,
        jx,
        0,
        (zBack + zCurbFront - chamfer * 0.5) * 0.5,
        jointGap + 0.002,
        curbHeight - 0.008,
        curbWidth - 0.012,
      ).name = `${name}.joint.${i}`;
    }
  }

  // Gently dished street gutter apron running along +Z edge
  const gutterProfile = new T.Shape();
  const midGutterZ = zCurbFront + gutterWidth * 0.35;
  const dishY = Math.max(0.012, gutterThickness - 0.008);
  gutterProfile.moveTo(-zCurbFront, 0);
  gutterProfile.lineTo(-zGutterFront, 0);
  gutterProfile.lineTo(-zGutterFront, gutterThickness);
  gutterProfile.lineTo(-midGutterZ, dishY);
  gutterProfile.lineTo(-zCurbFront, gutterThickness * 0.92);
  gutterProfile.closePath();

  const gutterGeo = new T.ExtrudeGeometry(gutterProfile, { depth: length, bevelEnabled: false });
  gutterGeo.rotateY(pi / 2);
  K.applyBoxProjectedUVs(gutterGeo, 1.0);
  K.ensureOutward(gutterGeo);
  const gutterMesh = K.solid(K.mesh(g, gutterGeo, m.slate, -length / 2, 0, 0));
  gutterMesh.name = `${name}.gutter`;

  const surface = tagSurface(g, {
    id: `${name}.top`,
    type: 'ledge',
    topY: curbHeight,
    rect: { minX: -length / 2, maxX: length / 2, minZ: zBack, maxZ: zCurbFront - chamfer },
    edges: { minZ: 'bounded', maxZ: 'free', minX: 'open_side', maxX: 'open_side' },
  });

  tagFurniture(g, {
    id: name,
    kind: 'curb',
    solids: [
      solidSpan('curbstone', -length / 2, length / 2, 0, curbHeight, zBack, zCurbFront),
      solidSpan('gutter', -length / 2, length / 2, 0, gutterThickness, zCurbFront, zGutterFront),
    ],
  });

  return expose(
    g,
    {},
    {},
    {
      length,
      curbWidth,
      curbHeight,
      gutterWidth,
      gutterThickness,
      chamfer,
      blocks,
      totalDepth: totalD,
      surfaceId: surface.id,
    },
  );
}

// ── Frozen Outdoor Scenery Catalog ───────────────────────────────────────────

export const OUTDOOR_CATALOG = Object.freeze({
  createCobblestonePaving,
  createFlagstonePath,
  createStreetLamp,
  createParkBench,
  createStoneFountain,
  createIronFenceSection,
  createSidewalkBistroSet,
  createStreetBollard,
  createStonePlanterBox,
  createShopAwning,
  createVintageMailbox,
  createStreetSignpost,
  createCurbSection,
});
