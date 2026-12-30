/**
 * NEngine Street Vehicles & Watercraft Catalog (5 Grounded Auto-Tagged Pieces)
 *
 * Pure deterministic ESM procedural factories for five true-to-size architectural
 * and streetscape vehicles with procedural DataTexture surface detail (enamel paint,
 * weathered slatted wood, vulcanized tire tread, woven upholstery/leather), watertight
 * outward 2-manifold geometry (`auditManifolds`), physical mass/COM/inertia tagging
 * (`auditPhysicalPlausibility`), human-compatible `tagAnchors`, and pure mechanical
 * setters with 3-order bit-exact seek parity.
 *
 * Units: 1:1 metres, Y-up, front +Z, right-handed (+X is left when facing +Z).
 * Every vehicle rests flush on local y = 0.000 m (within < 1 mm).
 */

import * as T from '../core/three.js';
import { clamp, lerp, hash2, smoothNoise2, pi, tau, sin, cos } from '../core/math.js';
import { tagFurniture, tagSurface } from '../validation/spatial_tags.js';
import { uid, seat, solidBox, solidSpan, expose, gripAnchor } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants, designRow } from './physical.js';
import { sweep, shell, cushion, loft, board, curve } from './seating/forms.js';

const DEG = pi / 180;

// ── Up-Front Option Validation (Zero Parent Mutation on Throw) ───────────────

function assertOpts(opts, fn) {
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

function assertHexOptional(v, label, fn) {
  if (v === undefined) return;
  if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) {
    throw new RangeError(`${fn}: ${label} must be a #RRGGBB hex string (got ${String(v)})`);
  }
}

function hexRGB(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function markSubtreeNoBake(obj) {
  obj.traverse((child) => {
    if (child.isMesh) child.userData.nxNoBake = true;
  });
}

// ── Deterministic Procedural DataTexture Generators ──────────────────────────

function makeDataTexture(width, height, fillPixel, repeatX = 1, repeatY = 1) {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const v = (y + 0.5) / height;
    for (let x = 0; x < width; x++) {
      const u = (x + 0.5) / width;
      const [r, g, b] = fillPixel(u, v, x, y);
      const i = (y * width + x) * 4;
      data[i] = clamp(Math.round(r), 0, 255);
      data[i + 1] = clamp(Math.round(g), 0, 255);
      data[i + 2] = clamp(Math.round(b), 0, 255);
      data[i + 3] = 255;
    }
  }
  const tex = new T.DataTexture(data, width, height);
  tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.generateMipmaps = true;
  tex.minFilter = T.LinearMipmapLinearFilter;
  tex.magFilter = T.LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

/** Subtle coachwork painted enamel metal texture with fine hand-rubbed lacquer depth. */
function makeEnamelMaterial(K, hex, name, { roughness = 0.34, metalness = 0.24, seed = 11 } = {}) {
  const base = hexRGB(hex);
  const tex = makeDataTexture(128, 128, (u, v, x, y) => {
    const broad = (smoothNoise2(u, v, 6, 6, seed) - 0.5) * 12;
    const brushed = (smoothNoise2(u, v, 32, 6, seed + 3) - 0.5) * 6;
    const flake = (hash2(x, y, seed + 7) - 0.5) * 5;
    const d = broad + brushed + flake;
    return [base[0] + d, base[1] + d * 0.98, base[2] + d * 0.96];
  }, 2, 2);
  const mat = K.mat('#FFFFFF', roughness, metalness, { map: tex, name });
  mat.name = name;
  return mat;
}

/** Deterministic weathered slatted wood plank texture with annual rings and plank seams. */
function makeWoodPlankMaterial(K, hex, name, { roughness = 0.68, planks = 6, seed = 23 } = {}) {
  const base = hexRGB(hex);
  const tex = makeDataTexture(256, 256, (u, v, x, y) => {
    const plankIdx = Math.floor(v * planks);
    const localV = (v * planks) - plankIdx;
    const seam = Math.min(localV, 1 - localV);
    const seamDark = seam < 0.032 ? lerp(-38, 0, seam / 0.032) : 0;
    const boardTint = (hash2(plankIdx, 7, seed) - 0.5) * 20;
    const warp = smoothNoise2(u, v, 4, 12, seed + plankIdx * 5) * 2.2;
    const ring = sin((localV * 8 + warp) * pi) * 10;
    const pore = (smoothNoise2(u, v, 48, 12, seed + 13) - 0.5) * 11;
    const micro = (hash2(x, y, seed + 19) - 0.5) * 4;
    const d = seamDark + boardTint + ring + pore + micro;
    return [base[0] + d * 1.05, base[1] + d * 0.95, base[2] + d * 0.82];
  }, 2, 2);
  const mat = K.mat('#FFFFFF', roughness, 0.02, { map: tex, name });
  mat.name = name;
  return mat;
}

/** Deterministic vulcanized rubber tire tread texture with circumferential grooves & blocks. */
function makeTireTreadMaterial(K, name, { hex = '#2A2928', seed = 41 } = {}) {
  const base = hexRGB(hex);
  const tex = makeDataTexture(128, 128, (u, v, x, y) => {
    const rib = Math.abs(sin(v * tau * 4));
    const chevron = sin((u * 18 + Math.abs(v - 0.5) * 6) * tau);
    const groove = rib < 0.22 ? -15 : chevron > 0.35 ? 8 : -5;
    const grit = (hash2(x, y, seed) - 0.5) * 7;
    const d = groove + grit;
    return [base[0] + d, base[1] + d, base[2] + d * 0.96];
  }, 6, 2);
  const mat = K.mat('#FFFFFF', 0.88, 0.02, { map: tex, name });
  mat.name = name;
  return mat;
}

/** Deterministic woven upholstery / grained leather texture. */
function makeUpholsteryMaterial(K, hex, name, { roughness = 0.78, weave = true, seed = 59 } = {}) {
  const base = hexRGB(hex);
  const tex = makeDataTexture(128, 128, (u, v, x, y) => {
    let pattern = 0;
    if (weave) {
      const wx = sin(u * tau * 32);
      const wy = sin(v * tau * 32);
      pattern = ((x + y) & 1 ? wx : wy) * 7.0;
    } else {
      pattern = (smoothNoise2(u, v, 36, 36, seed + 5) - 0.5) * 16;
    }
    const mottling = (smoothNoise2(u, v, 8, 8, seed) - 0.5) * 12;
    const micro = (hash2(x, y, seed + 11) - 0.5) * 4;
    const d = pattern + mottling + micro;
    return [base[0] + d, base[1] + d * 0.97, base[2] + d * 0.92];
  }, 3, 3);
  const mat = K.mat('#FFFFFF', roughness, 0.03, { map: tex, name });
  mat.name = name;
  return mat;
}

/**
 * Deterministic vintage tram destination plaque DataTexture (`512 x 128`): crisp cream
 * block-grotesque lettering on deep backlit obsidian destination glass with antique brass
 * hairline border. Uses `vTop = 1 - v` so `flipY = false` renders right-side-up cleanly.
 */
const SIGN_GLYPHS = Object.freeze({
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11110', '10001', '10001', '10001', '10001', '10001', '11110'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  H: ['10001', '10001', '10001', '11111', '10001', '10001', '10001'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  J: ['00111', '00010', '00010', '00010', '10010', '10010', '01100'],
  K: ['10001', '10010', '10100', '11000', '10100', '10010', '10001'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  Q: ['01110', '10001', '10001', '10001', '10101', '10010', '01101'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  Y: ['10001', '10001', '01010', '00100', '00100', '00100', '00100'],
  Z: ['11111', '00001', '00010', '00100', '01000', '10000', '11111'],
  '0': ['01110', '10011', '10101', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '11110', '10001', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  '·': ['00000', '00000', '00100', '01110', '00100', '00000', '00000'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
});

function makeDestinationSignMaterial(K, label, name) {
  const text = String(label || 'T1 · OLD TOWN').toUpperCase();
  const glyphs = [...text].map((ch) => SIGN_GLYPHS[ch] || SIGN_GLYPHS[' ']);
  const cellW = 6; // 5 glyph cols + 1 kerning col
  const totalCols = Math.max(1, glyphs.length * cellW - 1);
  const w = 512;
  const h = 128;

  const sampleGlyph = (gx, gy) => {
    if (gx < 0 || gx >= totalCols || gy < 0 || gy >= 7) return 0;
    const ci = Math.floor(gx / cellW);
    const lx = gx - ci * cellW;
    if (lx >= 5 || ci >= glyphs.length) return 0;
    return glyphs[ci][Math.floor(gy)][Math.floor(lx)] === '1' ? 1 : 0;
  };

  const tex = makeDataTexture(w, h, (u, v, x, y) => {
    const vt = 1 - v; // top-down normalized Y so flipY=false reads right-side-up
    // Deep obsidian backlit glass base with gentle warm lamp vignette.
    const dx = (u - 0.5) * 2;
    const dy = (vt - 0.5) * 2;
    const glow = Math.max(0, 1 - (dx * dx * 0.45 + dy * dy * 0.65));
    const grain = (hash2(x, y, 79) - 0.5) * 4;
    let r = 24 + glow * 16 + grain;
    let g = 25 + glow * 14 + grain;
    let b = 27 + glow * 10 + grain;

    // Fine antique brass inner hairline frame.
    const bx = Math.min(u, 1 - u);
    const by = Math.min(vt, 1 - vt);
    const onBorder = (bx >= 0.022 && bx <= 0.032 && by >= 0.08 && by <= 0.92)
      || (by >= 0.08 && by <= 0.125 && bx >= 0.022 && bx <= 0.978);
    if (onBorder) {
      r = 198 + grain;
      g = 160 + grain;
      b = 84 + grain;
    }

    // 2x2 supersampled crisp cream vintage lettering centered inside the plaque.
    const padX = 0.085;
    const padY = 0.23;
    let ink = 0;
    for (const ox of [-0.25, 0.25]) {
      for (const oy of [-0.25, 0.25]) {
        const su = (x + 0.5 + ox) / w;
        const sv = 1 - (y + 0.5 + oy) / h;
        const gx = ((su - padX) / (1 - 2 * padX)) * totalCols;
        const gy = ((sv - padY) / (1 - 2 * padY)) * 7;
        ink += sampleGlyph(gx, gy) * 0.25;
      }
    }
    if (ink > 0) {
      const cr = 242 + grain * 0.5;
      const cg = 229 + grain * 0.5;
      const cb = 198 + grain * 0.5;
      r = lerp(r, cr, ink);
      g = lerp(g, cg, ink);
      b = lerp(b, cb, ink);
    }
    return [r, g, b];
  }, 1, 1);
  tex.wrapS = T.ClampToEdgeWrapping;
  tex.wrapT = T.ClampToEdgeWrapping;
  const mat = K.mat('#FFFFFF', 0.28, 0.04, {
    map: tex,
    emissive: '#382E1E',
    emissiveIntensity: 0.22,
    name,
  });
  mat.name = name;
  return mat;
}

// ── Shared Watertight Mechanical Sub-Builders ────────────────────────────────

/** Watertight turned wheel tire aligned around local X axis (rolls with rotation.x). */
function addXAlignedLathe(K, parent, material, profile, name, segs = 28) {
  const m = K.lathe(parent, material, profile, 0, 0, 0, segs);
  m.rotation.z = -pi / 2;
  m.name = name;
  return m;
}

/** Watertight torus aligned in YZ plane (axle along local X, rolls with rotation.x). */
function addXAlignedTorus(K, parent, material, majorR, tubeR, name, radialSegs = 12, tubularSegs = 32) {
  const geo = new T.TorusGeometry(majorR, tubeR, radialSegs, tubularSegs);
  geo.rotateY(pi / 2);
  K.ensureOutward(geo);
  const m = K.solid(K.mesh(parent, geo, material));
  m.name = name;
  return m;
}

/** Watertight curved fender strip hugging a wheel in the YZ plane about (0, cy, cz). */
function addWheelFender(K, parent, material, { cy, cz, radius, halfWidth, thickness = 0.005, a0, a1, segs = 22, name }) {
  const m = shell(K, parent, material, (u, v) => {
    const a = lerp(a0, a1, u);
    const s = lerp(-1, 1, v);
    const crown = (1 - s * s) * 0.012;
    const r = radius + crown;
    return [s * halfWidth, cy + r * sin(a), cz + r * cos(a)];
  }, { nu: segs, nv: 6, thickness });
  m.name = name;
  return m;
}

/**
 * Watertight extruded YZ side-wall panel at `xCenter` (thickness `wallT`), spanning
 * `z in [zMin, zMax]` and `y in [yBot, yTop]`, with true semicircular/elliptical wheel-arch
 * cutouts `arches: [{ cz, cy, rx, ry }]` and optional top-open `doorway: { z0, z1, ySill }`.
 */
function addArchSideWall(K, parent, mat, { xCenter, wallT, zMin, zMax, yBot, yTop, arches = [], doorway = null, segs = 18, name }) {
  const sh = new T.Shape();
  const sorted = [...arches].sort((a, b) => a.cz - b.cz);
  let startedOnLeftArch = false;
  let exitedRight = false;

  // Check if first arch enters from the left (zMin) edge!
  const firstArch = sorted[0];
  if (firstArch && firstArch.cz - firstArch.rx < zMin && firstArch.cz + firstArch.rx > zMin) {
    const cosStart = clamp((zMin - firstArch.cz) / firstArch.rx, -0.98, 0.98);
    const aStart = Math.acos(cosStart);
    const yStart = firstArch.cy + firstArch.ry * sin(aStart);
    sh.moveTo(zMin, yStart);
    startedOnLeftArch = true;
  } else {
    sh.moveTo(zMin, yBot);
  }

  for (const a of sorted) {
    const zL = a.cz - a.rx;
    const zR = a.cz + a.rx;
    if (zL >= zMin && zR <= zMax) {
      // Full arch strictly inside [zMin, zMax]
      const sin0 = clamp((yBot - a.cy) / a.ry, -0.96, 0.96);
      const aStart = pi - Math.asin(sin0);
      const aEnd = Math.asin(sin0);
      sh.lineTo(a.cz + a.rx * cos(aStart), yBot);
      for (let i = 1; i <= segs; i++) {
        const th = lerp(aStart, aEnd, i / segs);
        sh.lineTo(a.cz + a.rx * cos(th), a.cy + a.ry * sin(th));
      }
    } else if (zL >= zMin && zR > zMax && zL < zMax) {
      // Partial arch exiting the front (+Z) edge at zMax (e.g. cab-over van door front wheel arch!)
      const sin0 = clamp((yBot - a.cy) / a.ry, -0.96, 0.96);
      const aStart = pi - Math.asin(sin0);
      const cosEnd = clamp((zMax - a.cz) / a.rx, -0.98, 0.98);
      const aEnd = Math.acos(cosEnd);
      sh.lineTo(a.cz + a.rx * cos(aStart), yBot);
      for (let i = 1; i <= segs; i++) {
        const th = lerp(aStart, aEnd, i / segs);
        sh.lineTo(a.cz + a.rx * cos(th), a.cy + a.ry * sin(th));
      }
      exitedRight = true;
    } else if (zL < zMin && zR > zMin && zR <= zMax) {
      // Partial arch entering from the rear (-Z) edge at zMin (e.g. flush van front corner panel!)
      const cosStart = clamp((zMin - a.cz) / a.rx, -0.98, 0.98);
      const aStart = Math.acos(cosStart);
      const sin0 = clamp((yBot - a.cy) / a.ry, -0.96, 0.96);
      const aEnd = Math.asin(sin0);
      if (!startedOnLeftArch) sh.lineTo(zMin, a.cy + a.ry * sin(aStart));
      for (let i = 1; i <= segs; i++) {
        const th = lerp(aStart, aEnd, i / segs);
        sh.lineTo(a.cz + a.rx * cos(th), a.cy + a.ry * sin(th));
      }
      sh.lineTo(a.cz + a.rx * cos(aEnd), yBot);
    }
  }
  if (!exitedRight) sh.lineTo(zMax, yBot);
  sh.lineTo(zMax, yTop);
  if (doorway) {
    sh.lineTo(doorway.z1, yTop);
    sh.lineTo(doorway.z1, doorway.ySill);
    sh.lineTo(doorway.z0, doorway.ySill);
    sh.lineTo(doorway.z0, yTop);
  }
  sh.lineTo(zMin, yTop);
  sh.closePath();

  const geo = new T.ExtrudeGeometry(sh, { depth: wallT, bevelEnabled: false, curveSegments: 1 });
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const zCoord = pos.getX(i);
    const yCoord = pos.getY(i);
    const dCoord = pos.getZ(i);
    pos.setXYZ(i, xCenter - wallT * 0.5 + dCoord, yCoord, zCoord);
  }
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  K.ensureOutward(geo);
  const m = K.solid(K.mesh(parent, geo, mat));
  m.name = name;
  return m;
}

/**
 * Watertight 3D-sculpted contoured side-body panel for classic saloon fenders:
 * continuously curved in Z (plan-view taper wrapping smoothly into front bonnet/headlamps &
 * rear quarters), in Y (tumblehome barrel-side cross-section & rounded shoulder crown), with
 * true semicircular wheel-arch cutouts and optional driver doorway notch.
 */
function addContouredSideWall(K, parent, mat, {
  side, halfWAtZ, yTopAtZ, wallT = 0.068, zMin, zMax, yBot, arches = [], doorway = null, segs = 20, name,
}) {
  const sh = new T.Shape();
  const sorted = [...arches].sort((a, b) => a.cz - b.cz);
  const pushSpan = (z0, z1, yFn, steps = 8) => {
    for (let i = 1; i <= steps; i++) {
      const z = lerp(z0, z1, i / steps);
      sh.lineTo(z, yFn(z));
    }
  };

  sh.moveTo(zMin, yBot);
  let curZ = zMin;
  for (const a of sorted) {
    const sin0 = clamp((yBot - a.cy) / a.ry, -0.96, 0.96);
    const aStart = pi - Math.asin(sin0);
    const aEnd = Math.asin(sin0);
    const zArchL = a.cz + a.rx * cos(aStart);
    const zArchR = a.cz + a.rx * cos(aEnd);
    if (zArchL > curZ + 1e-4) pushSpan(curZ, zArchL, () => yBot, 6);
    for (let i = 1; i <= segs; i++) {
      const th = lerp(aStart, aEnd, i / segs);
      sh.lineTo(a.cz + a.rx * cos(th), a.cy + a.ry * sin(th));
    }
    curZ = zArchR;
  }
  if (zMax > curZ + 1e-4) pushSpan(curZ, zMax, () => yBot, 6);

  // Curved upper fender shoulder wrapping cleanly down into front nose & rear tail!
  const yTopMax = yTopAtZ(zMax);
  sh.lineTo(zMax, yTopMax);
  if (doorway) {
    pushSpan(zMax, doorway.z1, yTopAtZ, 12);
    sh.lineTo(doorway.z1, doorway.ySill);
    sh.lineTo(doorway.z0, doorway.ySill);
    sh.lineTo(doorway.z0, yTopAtZ(doorway.z0));
    pushSpan(doorway.z0, zMin, yTopAtZ, 12);
  } else {
    pushSpan(zMax, zMin, yTopAtZ, 24);
  }
  sh.closePath();

  const geo = new T.ExtrudeGeometry(sh, { depth: wallT, bevelEnabled: false, curveSegments: 1 });
  const pos = geo.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const z = pos.getX(i);
    const y = pos.getY(i);
    const d = pos.getZ(i); // 0 .. wallT
    const uOut = d / wallT; // 0 = inner face, 1 = outer face (when side > 0)
    const yTopHere = yTopAtZ(z);
    const yFrac = clamp((y - yBot) / Math.max(0.05, yTopHere - yBot), 0, 1);
    // Classic mid-century barrel-side curvature: tucked rocker sill, fullest beltline, rolled upper fender crown!
    const barrel = -0.022 * Math.pow(Math.max(0, 0.35 - yFrac) / 0.35, 1.8)
      - 0.036 * Math.pow(Math.max(0, yFrac - 0.62) / 0.38, 1.9);
    const outerX = halfWAtZ(z) + barrel;
    const thicknessHere = lerp(wallT * 0.62, wallT, Math.sin(clamp((z - zMin) / (zMax - zMin), 0, 1) * pi) ** 0.35);
    const xAbs = side > 0
      ? lerp(outerX - thicknessHere, outerX, uOut)
      : lerp(outerX, outerX - thicknessHere, uOut);
    pos.setXYZ(i, side * xAbs, y, z);
  }
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
  K.ensureOutward(geo);
  const m = K.solid(K.mesh(parent, geo, mat));
  m.name = name;
  return m;
}

/** Right-handed anchor helper for a grip or handle. */
function makeGripFrame(node, at, { x, y, z, radius, length, hands = 1, role = 'operate', handPose = 'handle_grip', name }) {
  return { node, at, ...(x ? { x } : {}), ...(y ? { y } : {}), ...(z ? { z } : {}), radius, length, hands, role, handPose, name };
}

// +Y runs toward the thumb. Project the palm direction onto the shaft's normal plane.
function barGrip(node, name, at, axis, palm, radius, length, role = 'operate') {
  const y = new T.Vector3(...axis).normalize();
  const z = new T.Vector3(...palm);
  z.addScaledVector(y, -y.dot(z)).normalize();
  return makeGripFrame(node, at, { y: y.toArray(), z: z.toArray(), radius, length, role, name });
}

function handlebarGrip(node, tag, inner, outer, palm, radius) {
  const along = new T.Vector3(...inner).sub(new T.Vector3(...outer));
  const center = inner.map((v, i) => (v + outer[i]) / 2);
  return barGrip(node, 'handle' + tag, center, along.toArray(), palm, radius, along.length());
}

// Each hand follows its own tangent as the steering wheel or helm turns.
function rimGrips(left, right, radius) {
  return [left, right].map((anchor, i) => {
    const { x, y } = anchor.position;
    const sign = i ? -1 : 1;
    return barGrip(anchor, i ? 'steeringRimR' : 'steeringRimL', [0, 0, 0],
      [-sign * y, sign * x, 0], [x, y, -0.035], radius, 0.10);
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// 1. BICYCLE (era: 1885 .. present)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Classic diamond-frame European city bicycle with true 16-spoke wheels, treaded pneumatic
 * tires, curved fenders, chainring/cranks/level pedals, North-Road handlebars with rubber
 * grips & brass bell, sprung leather saddle, twin-leg Dutch center kickstand seated flush
 * at y = 0.000 m, articulated steering fork (`setSteer(rad)`), and wheel roll (`setRoll(rad)`).
 */
export function createBicycle(K, parent, opts = {}) {
  const o = assertOpts(opts, 'createBicycle');
  assertHexOptional(o.color, 'color', 'createBicycle');
  const frameHex = o.color || '#1E4335';
  const name = uid('Bicycle', o.name);
  const g = seat(K.anchor(parent, name), o);

  const enamel = makeEnamelMaterial(K, frameHex, 'vehicle.bicycle.enamel', { roughness: 0.30, metalness: 0.28, seed: 13 });
  const tireMat = makeTireTreadMaterial(K, 'vehicle.bicycle.tire', { hex: '#282726', seed: 17 });
  const leather = makeUpholsteryMaterial(K, '#5A3420', 'vehicle.bicycle.leather', { roughness: 0.58, weave: false, seed: 21 });
  const chrome = K.m.chrome;
  const steel = K.m.steel;
  const brass = K.m.brass;
  const rubber = K.m.rubber;
  const ruby = K.mat('#9B2226', 0.28, 0.08, { name: 'vehicle.bicycle.ruby' });
  const lampLens = K.m.gasGlow;

  // Core geometry constants (1:1 m, front +Z, rear -Z, lowest tire vertex = 0.000 m).
  const wheelR = 0.340;
  const tireTubeR = 0.022;
  const tireMajorR = wheelR - tireTubeR; // 0.318 -> outer radius = 0.340 m exact!
  const rimR = 0.308;
  const rearZ = -0.540;
  const frontZ = 0.540;
  const bbY = 0.290;
  const bbZ = -0.080;
  const seatClusterY = 0.770;
  const seatClusterZ = -0.220;
  const headBotY = 0.680;
  const headBotZ = 0.388;
  const headTopY = 0.835;
  const headTopZ = 0.338;
  const headAngle = Math.atan2(headBotZ - headTopZ, headTopY - headBotY); // ~17.9 deg rake

  // Build one true 16-spoke bicycle wheel centered at local (0, 0, 0) in YZ plane.
  function buildSpokedWheel(wheelParent, tag) {
    addXAlignedTorus(K, wheelParent, tireMat, tireMajorR, tireTubeR, `${name}.${tag}Tire`, 14, 36);
    addXAlignedTorus(K, wheelParent, chrome, rimR, 0.0085, `${name}.${tag}Rim`, 10, 32);
    // Turned hub shell + axle nuts.
    addXAlignedLathe(K, wheelParent, chrome, [
      [0, -0.052], [0.008, -0.052], [0.008, -0.036], [0.024, -0.032], [0.024, -0.026],
      [0.013, -0.022], [0.013, 0.022], [0.024, 0.026], [0.024, 0.032], [0.008, 0.036],
      [0.008, 0.052], [0, 0.052],
    ], `${name}.${tag}Hub`, 16);
    // 16 true spokes alternating left/right hub flanges to rim center.
    const spokeCount = 16;
    for (let i = 0; i < spokeCount; i++) {
      const a = (i / spokeCount) * tau;
      const flangeX = (i % 2 === 0 ? 1 : -1) * 0.028;
      const cross = (i % 4 < 2 ? 1 : -1) * 0.24;
      const hubY = 0.021 * sin(a);
      const hubZ = 0.021 * cos(a);
      const rimY = (rimR - 0.005) * sin(a + cross);
      const rimZ = (rimR - 0.005) * cos(a + cross);
      K.rod(wheelParent, steel, [flangeX, hubY, hubZ], [0, rimY, rimZ], 0.0018, 6).name = `${name}.${tag}Spoke`;
    }
  }

  // ── Diamond Frame (Sprung above axles for D10 fork-dive while wheels stay on y=0)
  const sprung = K.dynamic(g, `${name}.sprung`, 0, wheelR, rearZ);
  const body = K.anchor(sprung, `${name}.body`, 0, -wheelR, -rearZ);
  K.rod(body, enamel, [0, bbY, bbZ], [0, seatClusterY, seatClusterZ], 0.0155, 12).name = `${name}.seatTube`;
  K.rod(body, enamel, [0, seatClusterY - 0.012, seatClusterZ + 0.004], [0, headTopY - 0.022, headTopZ + 0.007], 0.0145, 12).name = `${name}.topTube`;
  K.rod(body, enamel, [0, bbY, bbZ], [0, headBotY + 0.018, headBotZ - 0.006], 0.0165, 12).name = `${name}.downTube`;
  K.rod(body, enamel, [0, headBotY, headBotZ], [0, headTopY, headTopZ], 0.0185, 14).name = `${name}.headTube`;
  // Brass headbadge + chrome headset collars.
  K.cyl(body, brass, 0, (headBotY + headTopY) * 0.5, (headBotZ + headTopZ) * 0.5 + 0.016, 0.011, 0.044, 10).name = `${name}.headBadge`;
  // Bottom bracket shell.
  const bbShell = K.cyl(body, enamel, 0, bbY, bbZ, 0.022, 0.074, 14);
  bbShell.rotation.z = pi / 2;
  bbShell.name = `${name}.bbShell`;

  // Chainstays & seatstays straddling the rear wheel cleanly.
  for (const sx of [-1, 1]) {
    const drop = [sx * 0.056, wheelR, rearZ];
    K.rod(body, enamel, [sx * 0.022, bbY, bbZ], drop, 0.0095, 10).name = `${name}.chainStay`;
    K.rod(body, enamel, [sx * 0.014, seatClusterY - 0.015, seatClusterZ], drop, 0.0082, 10).name = `${name}.seatStay`;
    // Dropout plate.
    K.box(body, chrome, sx * 0.056, wheelR, rearZ, 0.006, 0.036, 0.042).name = `${name}.dropout`;
  }
  // Rear brake bridge firmly spanning BOTH seatStays + fender mount bracket (C1: 0 mm gap!).
  const brBridge = K.cyl(body, enamel, 0, 0.640, -0.278, 0.008, 0.068, 8);
  brBridge.rotation.z = pi / 2;
  brBridge.name = `${name}.brakeBridge`;
  K.rod(body, chrome, [0, 0.640, -0.278], [0, 0.618, -0.320], 0.005, 8).name = `${name}.brakeBridgeTab`;

  // Rear curved fender + wire stays + ruby reflector + classic steel luggage rack.
  addWheelFender(K, body, enamel, {
    cy: wheelR, cz: rearZ, radius: 0.356, halfWidth: 0.028, thickness: 0.004,
    a0: 0.16 * pi, a1: 1.10 * pi, segs: 24, name: `${name}.rearFender`,
  });
  for (const sx of [-1, 1]) {
    K.rod(body, chrome, [sx * 0.056, wheelR, rearZ], [sx * 0.026, wheelR + 0.04, rearZ - 0.354], 0.0025, 6).name = `${name}.rearFenderStay`;
    K.rod(body, chrome, [sx * 0.056, wheelR, rearZ], [sx * 0.026, wheelR + 0.25, rearZ - 0.255], 0.0025, 6).name = `${name}.rearFenderStayUpper`;
    // Rear pannier rack struts & rails.
    K.rod(body, chrome, [sx * 0.056, wheelR, rearZ], [sx * 0.058, 0.728, -0.71], 0.0045, 8).name = `${name}.rackStrut`;
    K.rod(body, chrome, [sx * 0.020, 0.715, -0.25], [sx * 0.058, 0.728, -0.36], 0.0045, 8).name = `${name}.rackFrontArm`;
    K.rod(body, chrome, [sx * 0.058, 0.728, -0.36], [sx * 0.058, 0.728, -0.74], 0.005, 8).name = `${name}.rackRail`;
  }
  for (const rz of [-0.38, -0.50, -0.62, -0.74]) {
    K.rod(body, chrome, [-0.058, 0.728, rz], [0.058, 0.728, rz], 0.0042, 8).name = `${name}.rackBar`;
  }
  // Ruby tail reflector bracketed solidly onto rear rackBar (C1: 0 mm gap!).
  K.box(body, chrome, 0, 0.724, -0.742, 0.024, 0.018, 0.012).name = `${name}.tailReflectorBracket`;
  K.box(body, ruby, 0, 0.722, -0.748, 0.044, 0.024, 0.014).name = `${name}.tailReflector`;

  // ── Seatpost & Contoured Sprung Leather Saddle ───────────────────────────
  const seatTopY = 0.920;
  const saddleZ = -0.250;
  K.rod(body, chrome, [0, seatClusterY, seatClusterZ], [0, 0.872, saddleZ], 0.0125, 12).name = `${name}.seatPost`;
  // Sculpted tapered leather saddle shell (wider rear, narrow nose toward +Z).
  const saddle = cushion(K, body, leather, [0, 0.878, saddleZ + 0.005], [0.148, 0.034, 0.236], {
    radius: 0.014, crown: 0.005, detail: 1,
    bend: ([x, y, z]) => {
      const u = clamp((z - (saddleZ - 0.113)) / 0.236, 0, 1); // 0 = rear, 1 = nose
      const narrow = lerp(1.0, 0.22, Math.pow(u, 1.2));
      const dip = -0.008 * sin(u * pi);
      return [x * narrow, y + dip, z];
    },
  });
  saddle.name = `${name}.saddle`;
  // Twin rear chrome coil springs & saddle rails underneath (seated cleanly on lower rail with 0 mm hanging below!).
  for (const sx of [-1, 1]) {
    const railRear = [sx * 0.024, 0.854, saddleZ - 0.072];
    const railFront = [sx * 0.011, 0.866, saddleZ + 0.034];
    K.rod(body, chrome, railRear, railFront, 0.0038, 8).name = `${name}.saddleRail`;
    // Lower spring seat clamp welded onto rear saddle rail + central damper core & 3 turned chrome coils seated flush!
    K.cyl(body, chrome, sx * 0.024, 0.856, saddleZ - 0.068, 0.0115, 0.006, 10).name = `${name}.saddleSpringSeat`;
    K.cyl(body, chrome, sx * 0.024, 0.867, saddleZ - 0.068, 0.0055, 0.024, 8).name = `${name}.saddleSpringCore`;
    for (let ci = 0; ci < 3; ci++) {
      const sp = K.ring(body, chrome, sx * 0.024, 0.860 + ci * 0.0062, saddleZ - 0.068, 0.0095, 0.0024, 12, 6);
      sp.rotation.x = pi / 2;
      sp.name = `${name}.saddleSpring`;
    }
  }

  // ── Twin-Leg Dutch Center Kickstand (Articulated via setKickstand(0..1), Default 1 = Flush at y = 0.000 m!)
  const standMountZ = -0.250;
  const standFootZ = -0.285;
  const standHalfX = 0.122;
  K.box(body, steel, 0, bbY - 0.012, standMountZ, 0.082, 0.020, 0.038).name = `${name}.kickstandPlate`;
  const standPivot = K.dynamic(body, `${name}.kickstandPivot`, 0, bbY - 0.022, standMountZ);
  for (const sx of [-1, 1]) {
    K.rod(standPivot, steel, [sx * 0.022, 0, 0], [sx * standHalfX, -(bbY - 0.022) + 0.012, standFootZ - standMountZ], 0.0075, 10).name = `${name}.kickstandLeg`;
    K.boxOn(standPivot, rubber, sx * standHalfX, -(bbY - 0.022), standFootZ - standMountZ, 0.028, 0.016, 0.036).name = `${name}.kickstandFoot`;
  }
  K.rod(standPivot, steel, [-0.070, -(bbY - 0.022) + 0.155, -0.018], [0.070, -(bbY - 0.022) + 0.155, -0.018], 0.0045, 8).name = `${name}.kickstandBrace`;
  markSubtreeNoBake(standPivot);

  // ── Rear Wheel (Dynamic, Rolls with setRoll, stays on g at y = wheelR!) ──
  const rearWheel = K.dynamic(g, `${name}.rearWheel`, 0, wheelR, rearZ);
  buildSpokedWheel(rearWheel, 'rear');
  // Rear freewheel cog on right side (-X).
  addXAlignedLathe(K, rearWheel, steel, [
    [0.016, -0.044], [0.036, -0.044], [0.036, -0.036], [0.016, -0.036], [0.016, -0.044],
  ], `${name}.rearCog`, 18);
  markSubtreeNoBake(rearWheel);

  // ── Drivetrain: Pierced 5-Arm Spider Toothed Chainring, Chain, Cranks & Level Platform Pedals
  const crankGroup = K.dynamic(body, `${name}.crankset`, 0, bbY, bbZ);
  const crankL = 0.165;
  // Hollow toothed outer chainring + central crank boss + 5 radial spider arms (genuine open cutouts!).
  const ringX = -0.0445;
  addXAlignedLathe(K, crankGroup, chrome, [
    [0.068, ringX - 0.0035], [0.084, ringX - 0.0035], [0.084, ringX + 0.0035],
    [0.068, ringX + 0.0035], [0.068, ringX - 0.0035],
  ], `${name}.chainringRim`, 32);
  addXAlignedLathe(K, crankGroup, chrome, [
    [0.0, ringX - 0.005], [0.024, ringX - 0.005], [0.024, ringX + 0.005], [0.0, ringX + 0.005],
  ], `${name}.chainringBoss`, 16);
  // 5 radial spider arms bridging boss to outer sprocket ring with open triangular cutouts between them!
  for (let i = 0; i < 5; i++) {
    const a = (i / 5) * tau;
    K.rod(crankGroup, chrome,
      [ringX, 0.018 * sin(a), 0.018 * cos(a)],
      [ringX, 0.072 * sin(a), 0.072 * cos(a)],
      0.0055, 8,
    ).name = `${name}.chainringSpider`;
  }
  // 28 crisp gear teeth around the outer chainring perimeter!
  const toothCount = 28;
  for (let i = 0; i < toothCount; i++) {
    const a = (i / toothCount) * tau;
    const tooth = K.box(crankGroup, steel, ringX, 0.086 * sin(a), 0.086 * cos(a), 0.004, 0.009, 0.006);
    tooth.rotation.x = -a;
    tooth.name = `${name}.chainringTooth`;
  }
  // Twin crank arms (+X left crank down-forward, -X right crank up-rearward at roll=0).
  K.rod(crankGroup, chrome, [0.042, 0, 0], [0.068, -crankL, 0], 0.0085, 8).name = `${name}.crankArmL`;
  K.rod(crankGroup, chrome, [-0.048, 0, 0], [-0.068, crankL, 0], 0.0085, 8).name = `${name}.crankArmR`;

  // Pedals counter-rotate inside crankGroup so platforms stay horizontal at any roll angle!
  const pedalPivotL = K.dynamic(crankGroup, `${name}.pedalPivotL`, 0.068, -crankL, 0);
  const pedalPivotR = K.dynamic(crankGroup, `${name}.pedalPivotR`, -0.068, crankL, 0);
  for (const [piv, sx, tag] of [[pedalPivotL, 1, 'L'], [pedalPivotR, -1, 'R']]) {
    const sp = K.cyl(piv, steel, sx * 0.042, 0, 0, 0.0055, 0.084, 8);
    sp.rotation.z = pi / 2;
    sp.name = `${name}.pedalSpindle${tag}`;
    K.roundedBox(piv, rubber, sx * 0.056, 0, 0, 0.082, 0.022, 0.068, { radius: 0.004, segments: 2 }).name = `${name}.pedalBody${tag}`;
    K.box(piv, chrome, sx * 0.056, 0, 0, 0.086, 0.008, 0.072).name = `${name}.pedalCage${tag}`;
  }
  markSubtreeNoBake(crankGroup);

  // Upper & lower roller-chain runs from chainring (-X = -0.044) to rear cog.
  K.rod(body, steel, [-0.044, bbY + 0.082, bbZ], [-0.040, wheelR + 0.032, rearZ], 0.0045, 6).name = `${name}.chainUpper`;
  K.rod(body, steel, [-0.044, bbY - 0.082, bbZ], [-0.040, wheelR - 0.032, rearZ], 0.0045, 6).name = `${name}.chainLower`;

  // ── Articulated Steering Assembly (Pivoted Exactly on Head-Tube Axis!) ───
  const steerRoot = K.anchor(body, `${name}.steerAxis`, 0, headTopY, headTopZ);
  steerRoot.rotation.x = headAngle; // local +Y aligns straight up along the head-tube axis!
  const forkGroup = K.dynamic(steerRoot, `${name}.forkGroup`, 0, 0, 0);

  // Convert a world-local (x, y, z) point into forkGroup's tilted coordinates at steer = 0.
  const toFork = (x, y, z) => {
    const dy = y - headTopY;
    const dz = z - headTopZ;
    const c = cos(-headAngle);
    const s = sin(-headAngle);
    return [x, dy * c - dz * s, dy * s + dz * c];
  };

  // Crown, twin curved fork blades, front dropouts.
  const fCrown = toFork(0, headBotY - 0.008, headBotZ + 0.004);
  K.roundedBox(forkGroup, enamel, fCrown[0], fCrown[1], fCrown[2], 0.088, 0.024, 0.032, { radius: 0.005, segments: 2 }).name = `${name}.forkCrown`;
  for (const sx of [-1, 1]) {
    const p0 = toFork(sx * 0.036, headBotY - 0.010, headBotZ + 0.004);
    const p1 = toFork(sx * 0.044, 0.495, 0.460);
    const p2 = toFork(sx * 0.050, wheelR, frontZ);
    sweep(K, forkGroup, enamel, curve([p0, p1, p2], 12), { w: 0.015, t: 0.022, corner: 0.85, segments: 10 }).name = `${name}.forkBlade`;
  }

  // Front wheel mounted inside forkGroup so it steers with fork AND rolls via setRoll!
  const fAxle = toFork(0, wheelR, frontZ);
  const frontWheelFrame = K.anchor(forkGroup, `${name}.frontWheelFrame`, fAxle[0], fAxle[1], fAxle[2]);
  frontWheelFrame.rotation.x = -headAngle; // un-tilt back to upright YZ plane
  const frontWheel = K.dynamic(frontWheelFrame, `${name}.frontWheel`, 0, 0, 0);
  buildSpokedWheel(frontWheel, 'front');

  // Front curved fender & stays mounted on frontWheelFrame (steers with fork, does NOT roll!).
  addWheelFender(K, frontWheelFrame, enamel, {
    cy: 0, cz: 0, radius: 0.356, halfWidth: 0.028, thickness: 0.004,
    a0: 0.14 * pi, a1: 1.04 * pi, segs: 22, name: `${name}.frontFender`,
  });
  for (const sx of [-1, 1]) {
    K.rod(frontWheelFrame, chrome, [sx * 0.050, 0, 0], [sx * 0.026, -0.02, -0.354], 0.0025, 6).name = `${name}.frontFenderStay`;
  }

  // Vintage bullet headlamp on fork crown.
  const lampPos = toFork(0, headBotY + 0.045, headBotZ + 0.068);
  const lampGroup = K.anchor(forkGroup, `${name}.headlamp`, lampPos[0], lampPos[1], lampPos[2]);
  lampGroup.rotation.x = -headAngle;
  const lampBody = K.lathe(lampGroup, chrome, [
    [0, -0.042], [0.022, -0.032], [0.032, 0.0], [0.034, 0.030], [0, 0.030],
  ], 0, 0, 0, 16);
  lampBody.rotation.x = pi / 2;
  lampBody.name = `${name}.lampBody`;
  const lampGlass = K.cyl(lampGroup, lampLens, 0, 0, 0.032, 0.029, 0.008, 16);
  lampGlass.rotation.x = pi / 2;
  lampGlass.name = `${name}.lampLens`;
  K.rod(forkGroup, chrome, toFork(0, headBotY + 0.006, headBotZ + 0.010), lampPos, 0.005, 8).name = `${name}.lampBracket`;

  // Quill stem & sweeping North-Road upright city handlebars + rubber grips + brake levers + brass bell.
  const stemTop = toFork(0, 0.995, 0.312);
  const stemClamp = toFork(0, 0.995, 0.355);
  K.rod(forkGroup, chrome, toFork(0, headTopY - 0.01, headTopZ), stemTop, 0.011, 10).name = `${name}.stemQuill`;
  K.rod(forkGroup, chrome, stemTop, stemClamp, 0.011, 10).name = `${name}.stemNeck`;

  // Swept-back handlebars: ergonomic city width 0.60 m, grips at (±0.285, 0.995, 0.215).
  const barPts = [
    toFork(-0.292, 0.992, 0.165),
    toFork(-0.278, 0.996, 0.258),
    toFork(-0.215, 0.998, 0.348),
    toFork(-0.085, 0.995, 0.362),
    stemClamp,
    toFork(0.085, 0.995, 0.362),
    toFork(0.215, 0.998, 0.348),
    toFork(0.278, 0.996, 0.258),
    toFork(0.292, 0.992, 0.165),
  ];
  sweep(K, forkGroup, chrome, curve(barPts, 32), { r: 0.0115, segments: 12 }).name = `${name}.handlebar`;

  // Ribbed dark rubber grips + chrome brake levers on both ends.
  const gripLPos = toFork(0.286, 0.994, 0.210);
  const gripRPos = toFork(-0.286, 0.994, 0.210);
  const grips = [];
  for (const [sx, tag] of [[1, 'L'], [-1, 'R']]) {
    const gStart = toFork(sx * 0.282, 0.996, 0.264);
    const gEnd = toFork(sx * 0.293, 0.992, 0.158);
    K.rod(forkGroup, rubber, gStart, gEnd, 0.0155, 12).name = `${name}.grip${tag}`;
    grips.push(handlebarGrip(forkGroup, tag, gStart, gEnd, [sx, 0, 0], 0.0155));
    // Chrome handlebar brake-lever clamp bracket + pivoted brake lever just forward of grip (0 mm gap!).
    const clampPos = toFork(sx * 0.268, 0.996, 0.292);
    const pivotPos = toFork(sx * 0.262, 0.980, 0.292);
    K.cyl(forkGroup, chrome, clampPos[0], clampPos[1], clampPos[2], 0.0155, 0.016, 10).name = `${name}.brakeClamp${tag}`;
    K.rod(forkGroup, chrome, clampPos, pivotPos, 0.007, 8).name = `${name}.brakeBracket${tag}`;
    K.rod(forkGroup, chrome, pivotPos, toFork(sx * 0.275, 0.962, 0.212), 0.0045, 8).name = `${name}.brakeLever${tag}`;
  }
  // Small polished brass bell on right-inner handlebar curve.
  const bellPos = toFork(-0.145, 1.018, 0.354);
  K.egg(forkGroup, brass, bellPos[0], bellPos[1], bellPos[2], 0.022, 0.016, 0.022, 12).name = `${name}.bell`;
  markSubtreeNoBake(forkGroup);

  // ── Named Anchors & Contract Interaction Frames ──────────────────────────
  const seatAnchor = K.anchor(body, `${name}.seat`, 0, seatTopY, saddleZ);
  const handleLAnchor = gripAnchor(K, forkGroup, `${name}.handleL`, gripLPos[0], gripLPos[1], gripLPos[2], 'handle_grip');
  const handleRAnchor = gripAnchor(K, forkGroup, `${name}.handleR`, gripRPos[0], gripRPos[1], gripRPos[2], 'handle_grip');
  const pedalLAnchor = K.anchor(pedalPivotL, `${name}.pedalL`, 0.056, 0.011, 0);
  const pedalRAnchor = K.anchor(pedalPivotR, `${name}.pedalR`, -0.056, 0.011, 0);
  markSubtreeNoBake(sprung);

  // Pure mechanical setters (stateless, bit-exact under any call order).
  let lastSteer = 0;
  let lastPitch = 0;
  let lastRoll = 0;
  const updateFrontWheelFrame = () => {
    const wb = frontZ - rearZ;
    const a = headAngle + lastPitch;
    // Exact vertical drop from fork dive (wb*sin(p)) AND steered-fork lateral lean drop (fAxle[2]*sin(steer)*sin(roll))!
    const diveLift = wb * Math.sin(lastPitch);
    const steerLeanLift = -fAxle[2] * Math.sin(lastSteer) * Math.sin(lastRoll) / Math.max(0.5, Math.cos(lastRoll));
    const liftY = diveLift + steerLeanLift;
    frontWheelFrame.position.set(
      fAxle[0],
      fAxle[1] + liftY * Math.cos(a),
      fAxle[2] - liftY * Math.sin(a),
    );
    frontWheelFrame.rotation.x = -headAngle - lastPitch;
  };
  const setSteer = (rad) => {
    assertFinite(rad, 'rad', 'bicycle.setSteer');
    lastSteer = clamp(rad, -0.78, 0.78);
    forkGroup.rotation.y = lastSteer;
    updateFrontWheelFrame();
  };
  const setRoll = (rad, crankRad) => {
    assertFinite(rad, 'rad', 'bicycle.setRoll');
    frontWheel.rotation.x = rad;
    rearWheel.rotation.x = rad;
    const crankAngle = crankRad !== undefined ? crankRad : rad * 0.45;
    crankGroup.rotation.x = crankAngle;
    pedalPivotL.rotation.x = -crankAngle;
    pedalPivotR.rotation.x = -crankAngle;
  };
  const setKickstand = (u) => {
    assertFinite(u, 'u', 'bicycle.setKickstand');
    const t = clamp(u, 0, 1);
    // 1 = deployed flush at y=0, 0 = folded cleanly rearward under chainstays (+X rotation swings -Y legs to -Z)!
    standPivot.rotation.x = (1 - t) * 1.48;
  };
  const setSuspension = (pitch = 0, roll = 0, _heave = 0) => {
    assertFinite(pitch, 'pitch', 'bicycle.setSuspension');
    lastPitch = clamp(pitch, -0.10, 0.10);
    lastRoll = clamp(roll, -0.52, 0.52);
    sprung.rotation.x = lastPitch;
    updateFrontWheelFrame();
    g.position.y = tireTubeR * (1 - Math.cos(lastRoll));
  };
  setKickstand(o.kickstand ?? 1);
  if (o.steer !== undefined) setSteer(o.steer);
  if (o.roll !== undefined) setRoll(o.roll);

  // Physical tagging & contract anchors.
  const solids = [
    solidSpan('frame', -0.10, 0.10, 0, 0.94, -0.88, 0.88),
    solidBox('handlebars', 0, 0.995, 0.28, 0.62, 0.06, 0.24),
  ];
  tagFurniture(g, {
    id: name, kind: 'bicycle', solids, grounded: true,
    ...bodySpec(g, VEHICLE_VARIANTS['streetlamp.bicycle']),
  });
  tagAnchors(g, {
    seat: {
      node: body, at: [0, seatTopY, saddleZ], y: [0, 1, 0], z: [0, 0, 1],
      height: seatTopY, width: 0.168, depth: 0.258, sitters: 1, legless: false,
      pitch: 0.0, backPitch: 0.0, backHeight: null, armHeight: null,
    },
    grips,
    rest: [
      { node: pedalPivotL, at: [0.056, 0.011, 0], y: [0, 1, 0], z: [0, 0, 1], kind: 'foot', width: 0.082, depth: 0.068, name: 'pedalL' },
      { node: pedalPivotR, at: [-0.056, 0.011, 0], y: [0, 1, 0], z: [0, 0, 1], kind: 'foot', width: 0.082, depth: 0.068, name: 'pedalR' },
    ],
  });

  return expose(
    g,
    { setSteer, setRoll, setKickstand, setSuspension },
    {
      seat: seatAnchor, handleL: handleLAnchor, handleR: handleRAnchor,
      pedalL: pedalLAnchor, pedalR: pedalRAnchor,
      wheelFront: frontWheel, wheelRear: rearWheel, sprung,
    },
    { era: [1885, null], wheelbase: frontZ - rearZ, wheelRadius: wheelR, seatY: seatTopY },
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// 2. HANDCART (era: 1600 .. present)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Classic wooden & wrought-iron street vendor / porter handcart: slatted oak cargo bed
 * (`tagSurface` id `<name>.bed`), slatted side & front stake rails with iron corner straps,
 * two 12-spoke iron-rimmed wooden wheels, tapered wooden push/pull shafts with turned grips,
 * and braced rear drop-legs grounded flush at y = 0.000 m.
 */
export function createHandcart(K, parent, opts = {}) {
  const o = assertOpts(opts, 'createHandcart');
  assertHexOptional(o.woodColor, 'woodColor', 'createHandcart');
  const name = uid('Handcart', o.name);
  const g = seat(K.anchor(parent, name), o);

  const wood = makeWoodPlankMaterial(K, o.woodColor || '#8A633F', 'vehicle.handcart.wood', { roughness: 0.72, planks: 6, seed: 31 });
  const darkWood = makeWoodPlankMaterial(K, '#62442A', 'vehicle.handcart.darkWood', { roughness: 0.74, planks: 4, seed: 37 });
  const iron = K.m.castIron;
  const steel = K.m.steel;

  // Dimensions (front +Z cargo nose, rear -Z push/pull shafts, grounded flush at y = 0.000 m).
  const wheelR = 0.330;
  const tireThick = 0.012;
  const felloeThick = 0.030;
  const wheelX = 0.435;
  const axleZ = 0.160;
  const bedW = 0.740;
  const bedZ0 = -0.460;
  const bedZ1 = 0.740;
  const bedLen = bedZ1 - bedZ0; // 1.20 m
  const bedMidZ = (bedZ0 + bedZ1) * 0.5;
  const bedTopY = 0.520;
  const railTopY = 0.830;

  // ── Undercarriage Axle (Static on g) & Tilting Cart Body Pivoted About Axle (D11: 0 mm wheel sink!)
  const axle = K.cyl(g, iron, 0, wheelR, axleZ, 0.019, wheelX * 2 + 0.10, 14);
  axle.rotation.z = pi / 2;
  axle.name = `${name}.axle`;
  const sprung = K.dynamic(g, `${name}.sprung`, 0, wheelR, axleZ);
  const body = K.anchor(sprung, `${name}.body`, 0, -wheelR, -axleZ);
  for (const sx of [-1, 1]) {
    K.box(body, darkWood, sx * 0.315, 0.405, axleZ, 0.068, 0.125, 0.130).name = `${name}.axleBlock`;
    // Iron U-strap binding axle to bolster.
    K.box(body, iron, sx * 0.315, wheelR, axleZ, 0.082, 0.044, 0.054).name = `${name}.axleClamp`;
  }

  // ── Slatted Oak Cargo Bed & Frame Rails ──────────────────────────────────
  const frameYBot = 0.450;
  const frameH = 0.048;
  // Two longitudinal side sills extending smoothly back into push/pull shafts!
  for (const sx of [-1, 1]) {
    K.roundedBox(body, darkWood, sx * (bedW / 2 - 0.026), frameYBot + frameH / 2, bedMidZ, 0.052, frameH, bedLen, { radius: 0.005, segments: 2 }).name = `${name}.sill`;
  }
  // 4 crossbearers supporting the deck planks.
  for (const cz of [bedZ0 + 0.04, -0.10, 0.30, bedZ1 - 0.04]) {
    K.box(body, darkWood, 0, frameYBot + frameH / 2, cz, bedW - 0.08, frameH - 0.006, 0.048).name = `${name}.crossBearer`;
  }
  // 7 individual slatted oak floorboards (top flush at bedTopY = 0.520 m!).
  const slatCount = 7;
  const slatGap = 0.006;
  const slatW = (bedW - slatGap * (slatCount + 1)) / slatCount;
  const slatH = bedTopY - (frameYBot + frameH); // 0.022 m
  for (let i = 0; i < slatCount; i++) {
    const sx = -bedW / 2 + slatGap + slatW / 2 + i * (slatW + slatGap);
    K.roundedBox(body, wood, sx, bedTopY - slatH / 2, bedMidZ, slatW, slatH, bedLen - 0.012, { radius: 0.003, segments: 2 }).name = `${name}.bedSlat`;
  }

  // ── Slatted Side Rails, Front Headboard & Wrought-Iron Corner Straps ─────
  const postZs = [bedZ0 + 0.032, -0.06, 0.34, bedZ1 - 0.032];
  for (const sx of [-1, 1]) {
    const px = sx * (bedW / 2 - 0.020);
    for (const pz of postZs) {
      K.roundedBox(body, darkWood, px, (bedTopY + railTopY) * 0.5, pz, 0.036, railTopY - bedTopY, 0.038, { radius: 0.004, segments: 2 }).name = `${name}.sidePost`;
    }
    // Two horizontal side slats + top cap rail.
    for (const [ry, rh] of [[0.605, 0.068], [0.710, 0.068], [railTopY - 0.016, 0.032]]) {
      K.roundedBox(body, wood, px, ry, bedMidZ, 0.022, rh, bedLen - 0.01, { radius: 0.003, segments: 2 }).name = `${name}.sideRail`;
    }
    // Wrought-iron corner strap brackets at front & rear corners.
    for (const cz of [bedZ0 + 0.018, bedZ1 - 0.018]) {
      K.box(body, iron, sx * (bedW / 2 - 0.006), 0.780, cz, 0.010, 0.052, 0.056).name = `${name}.cornerStrap`;
      K.box(body, iron, sx * (bedW / 2 - 0.006), 0.480, cz, 0.010, 0.052, 0.056).name = `${name}.cornerStrapLow`;
    }
  }
  // Front slatted headboard (+Z) & low rear retaining lip (-Z).
  for (const [ry, rh] of [[0.605, 0.068], [0.710, 0.068], [railTopY - 0.016, 0.032]]) {
    K.roundedBox(body, wood, 0, ry, bedZ1 - 0.018, bedW - 0.02, rh, 0.024, { radius: 0.003, segments: 2 }).name = `${name}.frontBoard`;
  }
  K.roundedBox(body, wood, 0, bedTopY + 0.035, bedZ0 + 0.018, bedW - 0.04, 0.070, 0.022, { radius: 0.003, segments: 2 }).name = `${name}.rearLip`;

  // ── Rear Braced Wooden Drop-Legs (Seated Flush at y = 0.000 m!) ──────────
  const legX = 0.325;
  const legZ = bedZ0 + 0.065;
  for (const sx of [-1, 1]) {
    K.boxOn(body, darkWood, sx * legX, 0.014, legZ, 0.044, frameYBot - 0.010, 0.044).name = `${name}.dropLeg`;
    K.boxOn(body, iron, sx * legX, 0.0, legZ, 0.048, 0.018, 0.048).name = `${name}.dropLegShoe`;
    // Diagonal timber knee-brace forward toward axle.
    K.rod(body, darkWood, [sx * legX, 0.16, legZ + 0.01], [sx * legX, frameYBot + 0.01, legZ + 0.25], 0.016, 8).name = `${name}.legBrace`;
  }
  K.box(body, darkWood, 0, 0.165, legZ, legX * 2 - 0.02, 0.036, 0.034).name = `${name}.legCrossBar`;

  // ── Tapered Push/Pull Wooden Shafts with Turned Ergonomic Grips ──────────
  // Shafts sweep smoothly rearward & upward from sills (z=-0.46, y=0.47) to grip height y=0.82 at z=-1.04!
  const handleY = 0.820;
  const handleZ = -0.980;
  const handleHalfX = 0.295;
  for (const sx of [-1, 1]) {
    const shaftPts = curve([
      [sx * (bedW / 2 - 0.026), frameYBot + frameH / 2, bedZ0 + 0.04],
      [sx * 0.340, 0.560, -0.640],
      [sx * 0.312, 0.745, -0.840],
      [sx * handleHalfX, handleY, -0.930],
      [sx * handleHalfX, handleY, -1.070],
    ], 18);
    sweep(K, body, darkWood, shaftPts, {
      w: [0.044, 0.038, 0.034, 0.032, 0.030],
      t: [0.046, 0.040, 0.034, 0.032, 0.030],
      corner: 0.75, segments: 12, cap: 0.010,
    }).name = `${name}.shaft${sx > 0 ? 'L' : 'R'}`;
    // Iron ferrule collar ahead of grip.
    const ferrule = K.cyl(body, iron, sx * handleHalfX, handleY, -0.918, 0.019, 0.024, 12);
    ferrule.rotation.x = pi / 2;
    ferrule.name = `${name}.shaftFerrule`;
  }
  // Cross-brace tying the two shafts firmly together behind the cart.
  K.rod(body, darkWood, [-0.326, 0.655, -0.745], [0.326, 0.655, -0.745], 0.015, 10).name = `${name}.shaftCrossBar`;
  markSubtreeNoBake(sprung);

  // ── Two 12-Spoke Iron-Rimmed Wooden Artillery Wheels (Flush at y = 0.000 m!)
  function buildCartWheel(sx, tag) {
    const wg = K.dynamic(g, `${name}.wheel${tag}`, sx * wheelX, wheelR, axleZ);
    const rimW = 0.042;
    // Outer wrought-iron tire band (exact outer radius = wheelR = 0.330 m -> minY = 0.000 m!).
    addXAlignedLathe(K, wg, iron, [
      [wheelR - tireThick, -rimW / 2], [wheelR, -rimW / 2], [wheelR, rimW / 2],
      [wheelR - tireThick, rimW / 2], [wheelR - tireThick, -rimW / 2],
    ], `${name}.wheelTire${tag}`, 36);
    // Wooden felloe ring inside iron tire.
    addXAlignedLathe(K, wg, wood, [
      [wheelR - tireThick - felloeThick, -rimW * 0.46], [wheelR - tireThick + 0.001, -rimW * 0.46],
      [wheelR - tireThick + 0.001, rimW * 0.46], [wheelR - tireThick - felloeThick, rimW * 0.46],
      [wheelR - tireThick - felloeThick, -rimW * 0.46],
    ], `${name}.wheelFelloe${tag}`, 36);
    // Turned wooden nave/hub with iron bands & linchpin cap.
    addXAlignedLathe(K, wg, darkWood, [
      [0, -0.068], [0.036, -0.068], [0.056, -0.038], [0.064, 0],
      [0.056, 0.038], [0.036, 0.068], [0, 0.068],
    ], `${name}.wheelHub${tag}`, 20);
    for (const hx of [-0.054, 0.054]) {
      addXAlignedLathe(K, wg, iron, [
        [0.034, hx - 0.010], [0.046, hx - 0.010], [0.046, hx + 0.010],
        [0.034, hx + 0.010], [0.034, hx - 0.010],
      ], `${name}.hubBand${tag}`, 16);
    }
    K.cyl(wg, steel, sx * 0.072, 0, 0, 0.016, 0.020, 10).rotation.z = pi / 2;
    // 12 turned wooden spokes radiating from hub to felloe.
    const spokeCount = 12;
    for (let i = 0; i < spokeCount; i++) {
      const a = (i / spokeCount) * tau;
      const r0 = 0.055;
      const r1 = wheelR - tireThick - felloeThick + 0.006;
      K.rod(wg, wood, [0, r0 * sin(a), r0 * cos(a)], [0, r1 * sin(a), r1 * cos(a)], 0.0115, 8).name = `${name}.wheelSpoke${tag}`;
    }
    markSubtreeNoBake(wg);
    return wg;
  }

  const wheelL = buildCartWheel(1, 'L');
  const wheelRNode = buildCartWheel(-1, 'R');

  // ── Pure API, Surface Tag & Anchors ──────────────────────────────────────
  const setRoll = (rad) => {
    assertFinite(rad, 'rad', 'handcart.setRoll');
    wheelL.rotation.x = rad;
    wheelRNode.rotation.x = rad;
  };
  const setSuspension = (pitch = 0, _roll = 0, _heave = 0) => {
    assertFinite(pitch, 'pitch', 'handcart.setSuspension');
    // D11: Rotate cart body cleanly about the wheel axle (0, 0.330, 0.160) so wheels have 0.00 mm sink!
    sprung.rotation.x = clamp(pitch, -0.35, 0.35);
  };
  if (o.roll !== undefined) setRoll(o.roll);

  const bedSurface = tagSurface(g, {
    id: `${name}.bed`,
    type: 'bench',
    topY: bedTopY,
    rect: { minX: -bedW / 2 + 0.04, maxX: bedW / 2 - 0.04, minZ: bedZ0 + 0.04, maxZ: bedZ1 - 0.04 },
    edges: { minX: 'bounded', maxX: 'bounded', minZ: 'free', maxZ: 'bounded' },
  });

  const handleLAnchor = gripAnchor(K, body, `${name}.handleL`, handleHalfX, handleY, handleZ, 'handle_grip');
  const handleRAnchor = gripAnchor(K, body, `${name}.handleR`, -handleHalfX, handleY, handleZ, 'handle_grip');
  const cargoAnchor = K.anchor(body, `${name}.cargo`, 0, bedTopY, bedMidZ);

  const solids = [
    solidSpan('cargoBed', -bedW / 2, bedW / 2, frameYBot, railTopY, bedZ0, bedZ1),
    solidSpan('wheelL', wheelX - 0.06, wheelX + 0.06, 0, wheelR * 2, axleZ - wheelR, axleZ + wheelR),
    solidSpan('wheelR', -wheelX - 0.06, -wheelX + 0.06, 0, wheelR * 2, axleZ - wheelR, axleZ + wheelR),
    solidBox('dropLegL', legX, frameYBot / 2, legZ, 0.06, frameYBot, 0.06),
    solidBox('dropLegR', -legX, frameYBot / 2, legZ, 0.06, frameYBot, 0.06),
  ];
  tagFurniture(g, {
    id: name, kind: 'handcart', solids, grounded: true,
    ...bodySpec(g, VEHICLE_VARIANTS['streetlamp.handcart']),
  });
  tagAnchors(g, {
    grips: [
      barGrip(body, 'handleL', [handleHalfX, handleY, -1], [0, 0, 1], [1, 0.25, 0], 0.016, 0.14),
      barGrip(body, 'handleR', [-handleHalfX, handleY, -1], [0, 0, 1], [-1, 0.25, 0], 0.016, 0.14),
    ],
    rest: [
      { node: body, at: [0, bedTopY, bedMidZ], y: [0, 1, 0], z: [0, 0, -1], kind: 'hand', width: bedW - 0.08, depth: bedLen - 0.08, name: 'bed' },
    ],
  });

  return expose(
    g,
    { setRoll, setSuspension },
    { handleL: handleLAnchor, handleR: handleRAnchor, cargo: cargoAnchor, wheelL, wheelR: wheelRNode, sprung },
    { era: [1600, null], bedTopY, wheelRadius: wheelR, axleY: wheelR, axleZ, surfaceId: bedSurface.id },
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// 3. TRAM CAR (era: 1890 .. present)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Vintage European timber-and-steel heritage streetcar / tram
 * section: crimson & cream enamel waist panels with gold coachlines, recessed glazed saloon
 * windows with visible varnished wooden interior benches & hanging leather hand-straps,
 * cambered main roof with glazed clerestory monitor, articulated diamond steel pantograph /
 * bow collector (`setPantograph(0..1)`), polished brass headlamp, open vestibule entrance
 * step & brass grab rails, and steel bogie with 4 flanged wheels flush at y = 0.000 m (`setRoll(rad)`).
 */
export function createTramCar(K, parent, opts = {}) {
  const o = assertOpts(opts, 'createTramCar');
  assertHexOptional(o.color, 'color', 'createTramCar');
  assertHexOptional(o.accentColor, 'accentColor', 'createTramCar');
  const name = uid('TramCar', o.name);
  const g = seat(K.anchor(parent, name), o);

  const crimson = makeEnamelMaterial(K, o.color || '#8D2420', 'vehicle.tram.crimson', { roughness: 0.34, metalness: 0.22, seed: 47 });
  const cream = makeEnamelMaterial(K, o.accentColor || '#DDD1B8', 'vehicle.tram.cream', { roughness: 0.38, metalness: 0.12, seed: 53 });
  const roofMat = makeEnamelMaterial(K, '#383B3E', 'vehicle.tram.roof', { roughness: 0.62, metalness: 0.18, seed: 61 });
  const teak = makeWoodPlankMaterial(K, '#7B4C2B', 'vehicle.tram.teak', { roughness: 0.52, planks: 8, seed: 67 });
  const floorWood = makeWoodPlankMaterial(K, '#5A3B24', 'vehicle.tram.floor', { roughness: 0.68, planks: 10, seed: 71 });
  const leather = makeUpholsteryMaterial(K, '#4B2E1E', 'vehicle.tram.leather', { roughness: 0.64, weave: false, seed: 73 });
  const destSignMat = makeDestinationSignMaterial(K, o.destination || 'T1 · OLD TOWN', 'vehicle.tram.destSign');
  const iron = K.m.castIron;
  const steel = K.m.steel;
  const brass = K.m.brass;
  const porcelain = K.m.porcelain;
  const glass = K.m.clearGlass;
  const lampGlow = K.m.gasGlow;

  // Core dimensions (1:1 m, front +Z, standard 1.435 m track gauge, tread flush at y = 0.000 m, D12 & A4!).
  const bodyW = 2.120;
  const halfW = bodyW / 2; // 1.060 m
  const saloonHalfL = 2.040; // saloon z in [-2.04, +2.04]
  const vestHalfL = 2.980;   // vestibule ends at z = +/-2.98 m (total length ~6.22 m with bumpers)
  const wheelR = 0.340;      // real tread radius resting at y = 0.000 m (axle y = wheelR = 0.340!)
  const flangeR = 0.356;     // 16 mm streetcar flange in rail groove (|x| in [0.690, 0.714])
  const gaugeHalf = 0.7175;  // 1.435 m standard rail gauge face
  const bogieZ = 1.560;
  const floorY = 0.680;
  const sillY = 1.480;
  const lintelY = 2.420;
  const eaveY = 2.740;
  const clerestoryBotY = 2.860;
  const clerestoryTopY = 3.160;
  const stepY = 0.360;

  // ── Unsprung Steel Bogie Frame & 4 Flanged Steel Wheels (Tread Flush at y = 0.000 m!)
  // Sprung car body pivots around (0, wheelR, 0) so wheels never lift or sink (D10!).
  const sprung = K.dynamic(g, `${name}.sprung`, 0, wheelR, 0);
  const body = K.anchor(sprung, `${name}.body`, 0, -wheelR, 0);

  for (const sx of [-1, 1]) {
    K.box(body, iron, sx * 0.82, 0.56, 0, 0.09, 0.14, 4.18).name = `${name}.chassisBeam`;
    // Sculpted cast-steel Brill-style bogie truck sideframes: top chord, equalizer bar, pedestal jaws, axlebox lids & spring packs!
    K.box(g, iron, sx * 0.85, 0.455, 0, 0.068, 0.065, 3.68).name = `${name}.bogieTopBar`;
    K.box(g, iron, sx * 0.85, 0.275, 0, 0.056, 0.050, 2.74).name = `${name}.bogieLowerBar`;
    for (const tz of [-0.95, 0, 0.95]) {
      K.box(g, iron, sx * 0.85, 0.365, tz, 0.056, 0.19, 0.08).name = `${name}.bogieWeb`;
    }
    for (const sz of [-bogieZ, bogieZ]) {
      // Pedestal jaws straddling each cast axlebox with bolted brass/iron journal lid!
      for (const dz of [-0.145, 0.145]) {
        K.box(g, iron, sx * 0.85, wheelR + 0.02, sz + dz, 0.072, 0.25, 0.055).name = `${name}.pedestalJaw`;
      }
      K.roundedBox(g, iron, sx * 0.875, wheelR, sz, 0.115, 0.175, 0.21, { radius: 0.012, segments: 2 }).name = `${name}.axleBox`;
      K.roundedBox(g, brass, sx * 0.935, wheelR, sz, 0.026, 0.12, 0.14, { radius: 0.005, segments: 2 }).name = `${name}.axleBoxLid`;
      // Laminated elliptical leaf spring pack + central buckle band bridging unsprung bogie to sprung chassis!
      for (let li = 0; li < 4; li++) {
        const sLen = 0.68 - li * 0.11;
        K.roundedBox(body, steel, sx * 0.85, 0.485 + li * 0.019, sz, 0.072, 0.018, sLen, { radius: 0.003, segments: 2 }).name = `${name}.leafSpringPlate`;
      }
      K.box(body, iron, sx * 0.85, 0.515, sz, 0.088, 0.092, 0.09).name = `${name}.leafSpringBuckle`;
      // Curved cast-iron track brake shoe pressing inboard of each wheel tread + vertical hanger rod!
      const brakeZ = sz > 0 ? sz - (wheelR + 0.024) : sz + (wheelR + 0.024);
      K.roundedBox(g, iron, sx * (gaugeHalf + 0.034), wheelR - 0.02, brakeZ, 0.058, 0.20, 0.044, { radius: 0.006, segments: 2 }).name = `${name}.brakeShoe`;
      K.rod(g, iron, [sx * (gaugeHalf + 0.034), wheelR + 0.06, brakeZ], [sx * 0.82, 0.46, brakeZ], 0.014, 8).name = `${name}.brakeHanger`;
    }
    // Stacked helical coil spring clusters mid-bogie seated solidly onto spring-plank seats welded to bogieLowerBar (0 mm air gap!).
    for (const cz of [-0.56, 0.56]) {
      K.roundedBox(g, iron, sx * 0.85, 0.308, cz, 0.112, 0.036, 0.124, { radius: 0.005, segments: 2 }).name = `${name}.coilSpringSeatLow`;
      K.roundedBox(body, iron, sx * 0.85, 0.494, cz, 0.112, 0.032, 0.124, { radius: 0.005, segments: 2 }).name = `${name}.coilSpringSeatTop`;
      K.cyl(body, iron, sx * 0.85, 0.410, cz, 0.036, 0.228, 10).name = `${name}.coilSpringCore`;
      for (let ci = 0; ci < 6; ci++) {
        const cy = 0.332 + ci * 0.0295;
        const coil = K.ring(body, steel, sx * 0.85, cy, cz, 0.044, 0.011, 16, 8);
        coil.rotation.x = pi / 2;
        coil.name = `${name}.coilSpringTurn`;
      }
    }
  }
  // Cross brake beams tying left & right brake shoes across the truck!
  for (const sz of [-bogieZ, bogieZ]) {
    const brakeZ = sz > 0 ? sz - (wheelR + 0.024) : sz + (wheelR + 0.024);
    K.box(g, iron, 0, wheelR - 0.02, brakeZ, (gaugeHalf + 0.04) * 2, 0.042, 0.042).name = `${name}.brakeBeam`;
  }
  for (const cz of [-2.40, -bogieZ, 0, bogieZ, 2.40]) {
    const cw = Math.abs(cz) > 2.0 ? 1.36 : 1.66;
    K.box(body, iron, 0, 0.56, cz, cw, 0.11, 0.10).name = `${name}.chassisCross`;
  }

  // Two spoked flanged cast-steel wheelsets (dynamic, rolled via setRoll; tread at y=0, flange |x| in [0.690, 0.714]!).
  const wheelSets = [];
  for (const [idx, sz] of [[-bogieZ, 'Rear'], [bogieZ, 'Front']].map(([z, t], i) => [i, z, t])) {
    const ws = K.dynamic(g, `${name}.wheelSet${idx}`, 0, wheelR, sz);
    const axle = K.cyl(ws, steel, 0, 0, 0, 0.048, 1.82, 14);
    axle.rotation.z = pi / 2;
    axle.name = `${name}.bogieAxle`;
    for (const sx of [-1, 1]) {
      // Hollow flanged outer steel tire/rim ring (r in [0.262, 0.340], flange 0.356) — daylight shines between spokes!
      const rimProf = sx > 0
        ? [
            [0.262, -0.0275], [flangeR, -0.0275], [flangeR, -0.0035], [wheelR, 0.000],
            [wheelR, 0.068], [0.262, 0.068], [0.262, -0.0275],
          ]
        : [
            [0.262, -0.068], [wheelR, -0.068], [wheelR, 0.000], [flangeR, 0.0035],
            [flangeR, 0.0275], [0.262, 0.0275], [0.262, -0.068],
          ];
      const wMesh = addXAlignedLathe(K, ws, steel, rimProf, `${name}.bogieWheel`, 32);
      wMesh.position.x = sx * gaugeHalf;
      // Central cast hub boss around the axle!
      const hubProf = sx > 0
        ? [[0.046, -0.018], [0.102, -0.018], [0.102, 0.072], [0.046, 0.072], [0.046, -0.018]]
        : [[0.046, -0.072], [0.102, -0.072], [0.102, 0.018], [0.046, 0.018], [0.046, -0.072]];
      const hubMesh = addXAlignedLathe(K, ws, iron, hubProf, `${name}.bogieHub`, 20);
      hubMesh.position.x = sx * gaugeHalf;
      // 8 sculpted radial cast-steel spokes bridging hub to outer flanged rim!
      const spokeX = sx * (gaugeHalf + 0.028);
      for (let si = 0; si < 8; si++) {
        const a = (si / 8) * tau;
        K.rod(ws, iron,
          [spokeX, 0.092 * sin(a), 0.092 * cos(a)],
          [spokeX, 0.272 * sin(a), 0.272 * cos(a)],
          0.019, 8,
        ).name = `${name}.bogieSpoke`;
      }
    }
    markSubtreeNoBake(ws);
    wheelSets.push(ws);
  }

  // Front & rear steel bumpers, cowcatcher grilles (C1: solidly bracketed up into deckFloor/chassisBeam!), couplers.
  for (const sz of [-1, 1]) {
    K.roundedBox(body, iron, 0, 0.62, sz * (vestHalfL + 0.08), 1.98, 0.14, 0.12, { radius: 0.015, segments: 2 }).name = `${name}.bumper`;
    K.box(body, iron, 0, 0.56, sz * (vestHalfL + 0.16), 0.16, 0.08, 0.12).name = `${name}.coupler`;
    const cz = sz * (vestHalfL - 0.12);
    K.box(body, iron, 0, 0.24, cz, 1.54, 0.035, 0.04).name = `${name}.cowcatcherBar`;
    for (const hx of [-0.66, 0.66]) {
      K.rod(body, iron, [hx, 0.24, cz], [hx, 0.66, sz * (vestHalfL - 0.28)], 0.016, 8).name = `${name}.cowcatcherHanger`;
    }
    for (let i = -5; i <= 5; i++) {
      K.rod(body, iron, [i * 0.13, 0.24, cz], [i * 0.13, 0.66, sz * (vestHalfL - 0.28)], 0.012, 6).name = `${name}.cowcatcherTine`;
    }
  }

  // ── Saloon Floor Deck & Notched Vestibule Platforms (Real Side Step-Wells!)
  K.box(body, floorWood, 0, floorY - 0.04, 0, bodyW - 0.04, 0.08, saloonHalfL * 2 + 0.12).name = `${name}.deckFloor`;
  for (const sz of [-1, 1]) {
    const vestLen = vestHalfL - saloonHalfL - 0.04;
    const vestMidZ = sz * (saloonHalfL + vestLen * 0.5);
    K.box(body, floorWood, 0, floorY - 0.04, vestMidZ, bodyW - 0.64, 0.08, vestLen).name = `${name}.vestFloor`;
  }

  // ── Saloon Side Walls with True Recessed Glazed Window Bays ──────────────
  const winW = 0.78;
  const winH = lintelY - sillY; // 0.94 m
  const winCenters = [-1.44, -0.48, 0.48, 1.44];
  const wallT = 0.085;
  for (const sx of [-1, 1]) {
    const wx = sx * (halfW - wallT / 2);
    K.roundedBox(body, crimson, wx, (floorY + sillY) * 0.5, 0, wallT, sillY - floorY, saloonHalfL * 2, { radius: 0.008, segments: 2 }).name = `${name}.lowerWall`;
    K.box(body, brass, sx * (halfW + 0.004), sillY - 0.02, 0, 0.012, 0.032, saloonHalfL * 2 + 0.02).name = `${name}.beltTrim`;
    K.box(body, cream, sx * (halfW + 0.003), floorY + 0.16, 0, 0.010, 0.055, saloonHalfL * 2).name = `${name}.lowerStripe`;
    K.roundedBox(body, cream, wx, (lintelY + eaveY) * 0.5, 0, wallT, eaveY - lintelY, saloonHalfL * 2, { radius: 0.006, segments: 2 }).name = `${name}.upperFascia`;
    K.box(body, crimson, sx * (halfW + 0.004), eaveY - 0.04, 0, 0.014, 0.05, vestHalfL * 2).name = `${name}.eaveTrim`;

    const pillarZs = [-saloonHalfL + 0.06, -0.96, 0, 0.96, saloonHalfL - 0.06];
    for (const pz of pillarZs) {
      K.box(body, cream, wx, (sillY + lintelY) * 0.5, pz, wallT, winH, 0.16).name = `${name}.windowPillar`;
      K.box(body, teak, sx * (halfW - wallT - 0.008), (sillY + lintelY) * 0.5, pz, 0.024, winH, 0.12).name = `${name}.interiorPillar`;
    }

    for (const wz of winCenters) {
      K.box(body, teak, sx * (halfW - 0.055), sillY + 0.015, wz, 0.052, 0.032, winW + 0.02).name = `${name}.winSill`;
      K.box(body, teak, sx * (halfW - 0.048), lintelY - 0.22, wz, 0.036, 0.026, winW).name = `${name}.winTransom`;
      const pane = K.box(body, glass, sx * (halfW - 0.048), (sillY + lintelY) * 0.5, wz, 0.008, winH - 0.02, winW + 0.02);
      pane.name = `${name}.winGlass`;
      pane.userData.nxNoOcclude = true;
      pane.userData.nxNoShadow = true;
    }
  }

  // ── Saloon Bulkheads with Open Central Doorways into Front & Rear Vestibules
  for (const sz of [-1, 1]) {
    const bz = sz * saloonHalfL;
    for (const sx of [-1, 1]) {
      K.box(body, teak, sx * 0.72, (floorY + eaveY) * 0.5, bz, 0.64, eaveY - floorY, 0.07).name = `${name}.bulkheadSide`;
      const bp = K.box(body, glass, sx * 0.72, 1.92, bz, 0.36, 0.72, 0.012);
      bp.name = `${name}.bulkheadGlass`;
      bp.userData.nxNoOcclude = true;
      bp.userData.nxNoShadow = true;
    }
    K.box(body, teak, 0, eaveY - 0.18, bz, 0.84, 0.36, 0.07).name = `${name}.bulkheadHeader`;
  }

  // ── Front & Rear Vestibules: Curved Dash, 3-Pane Windscreen, Steps & Brass Grab Rails
  for (const sz of [-1, 1]) {
    const dash = shell(K, body, crimson, (u, v) => {
      const a = lerp(-0.48 * pi, 0.48 * pi, u);
      const y = lerp(floorY - 0.04, sillY - 0.02, v);
      const x = sin(a) * (halfW - 0.06);
      const z = sz * (vestHalfL - 0.24 + cos(a) * 0.24);
      return [x, y, z];
    }, { nu: 20, nv: 6, thickness: 0.055 });
    dash.name = `${name}.vestDash`;

    const dashRimPts = [];
    for (let i = 0; i <= 14; i++) {
      const a = lerp(-0.46 * pi, 0.46 * pi, i / 14);
      dashRimPts.push([sin(a) * (halfW - 0.04), sillY - 0.01, sz * (vestHalfL - 0.24 + cos(a) * 0.24)]);
    }
    sweep(K, body, brass, dashRimPts, { r: 0.016, segments: 10 }).name = `${name}.dashRail`;

    for (const sx of [-1, 1]) {
      K.box(body, cream, sx * 0.94, (sillY + eaveY) * 0.5, sz * (vestHalfL - 0.24), 0.09, eaveY - sillY, 0.09).name = `${name}.vestCornerPost`;
      K.box(body, teak, sx * 0.36, (sillY + lintelY) * 0.5, sz * (vestHalfL - 0.03), 0.055, lintelY - sillY, 0.055).name = `${name}.windscreenMullion`;
    }
    K.box(body, cream, 0, (lintelY + eaveY) * 0.5, sz * (vestHalfL - 0.04), 1.90, eaveY - lintelY, 0.08).name = `${name}.endHeader`;
    // C5: Curved cream arch infill sealing the crescent slit between flat endHeader and cambered mainRoof!
    const archPts = [];
    for (let i = 0; i <= 16; i++) {
      const ax = lerp(-0.96, 0.96, i / 16);
      const ay = eaveY + 0.142 * (1 - (ax / (halfW + 0.05)) ** 2);
      archPts.push([ax, ay]);
    }
    archPts.push([0.96, eaveY - 0.02], [-0.96, eaveY - 0.02]);
    board(K, body, cream, archPts, sz * (vestHalfL - 0.04), 0.08, [], 0.002).name = `${name}.endHeaderArch`;

    const wsGlass = K.box(body, glass, 0, (sillY + lintelY) * 0.5, sz * (vestHalfL - 0.04), 1.62, lintelY - sillY - 0.02, 0.010);
    wsGlass.name = `${name}.windscreenGlass`;
    wsGlass.userData.nxNoOcclude = true;
    wsGlass.userData.nxNoShadow = true;

    // Vintage brass-bezeled destination signboard mounted squarely on the cream brow fascia
    // strictly BELOW the curved overhanging roof eave & side eave trim (y in [2.465, 2.665] vs eaveTrim >= 2.675, mainRoof >= 2.714!).
    const signY = 2.565;
    const signW = 0.94;
    const signH = 0.200;
    const signD = 0.046;
    const signZ = sz * (vestHalfL + signD * 0.5);
    K.roundedBox(body, iron, 0, signY, signZ, signW, signH, signD, { radius: 0.008, segments: 2 }).name = `${name}.routeBox`;
    const bezelZ = sz * (vestHalfL + signD + 0.004);
    for (const sy of [-1, 1]) {
      K.box(body, brass, 0, signY + sy * (signH * 0.5 - 0.008), bezelZ, signW + 0.006, 0.016, 0.012).name = `${name}.routeBezelH`;
    }
    for (const sx of [-1, 1]) {
      K.box(body, brass, sx * (signW * 0.5 - 0.008), signY, bezelZ, 0.016, signH - 0.028, 0.012).name = `${name}.routeBezelV`;
    }
    const plaqueGeo = new T.BoxGeometry(signW - 0.040, signH - 0.036, 0.008);
    K.ensureOutward(plaqueGeo);
    const plaque = K.solid(K.mesh(body, plaqueGeo, destSignMat, 0, signY, sz * (vestHalfL + signD + 0.004)));
    if (sz < 0) plaque.rotation.y = pi;
    plaque.name = `${name}.routeFace`;

    // Classic polished brass headlamp centered on front & rear dash!
    const hl = K.lathe(body, brass, [
      [0, 0], [0.105, 0], [0.118, 0.045], [0.118, 0.110], [0.098, 0.118], [0, 0.118],
    ], 0, 1.16, sz * (vestHalfL + 0.02), 20);
    hl.rotation.x = sz > 0 ? pi / 2 : -pi / 2;
    hl.name = `${name}.headlamp`;
    const hlLens = K.cyl(body, lampGlow, 0, 1.16, sz * (vestHalfL + 0.135), 0.096, 0.014, 20);
    hlLens.rotation.x = pi / 2;
    hlLens.name = `${name}.headlampLens`;

    // Driver brass controller column & right-hand brass dash grab/brake rail tucked against curved dash (D2: both hands hold real controls!).
    K.cylOn(body, iron, 0.26 * sz, floorY, sz * (vestHalfL - 0.28), 0.085, 0.82, 14).name = `${name}.controller`;
    K.cyl(body, brass, 0.26 * sz, floorY + 0.84, sz * (vestHalfL - 0.28), 0.092, 0.04, 14).name = `${name}.controllerCap`;
    K.rod(body, brass, [0.26 * sz, floorY + 0.87, sz * (vestHalfL - 0.28)], [0.26 * sz - 0.15 * sz, floorY + 0.87, sz * (vestHalfL - 0.28)], 0.012, 8).name = `${name}.controllerLever`;
    // Symmetrical brass dash grab/handbrake rail on right side (-0.28 * sz) mounted solidly to curved dash sill!
    K.rod(body, brass, [-0.42 * sz, floorY + 0.78, sz * (vestHalfL - 0.18)], [-0.14 * sz, floorY + 0.78, sz * (vestHalfL - 0.18)], 0.014, 10).name = `${name}.dashRail`;
    for (const rx of [-0.40, -0.16]) {
      K.rod(body, brass, [rx * sz, floorY + 0.78, sz * (vestHalfL - 0.18)], [rx * sz, sillY - 0.04, sz * (vestHalfL - 0.04)], 0.011, 8).name = `${name}.dashRailPost`;
    }
    // Boarding steps & vertical brass entrance grab rails on both sides of vestibule!
    for (const sx of [-1, 1]) {
      const stepZ = sz * 2.42;
      K.roundedBox(body, iron, sx * (halfW - 0.14), stepY - 0.02, stepZ, 0.30, 0.04, 0.70, { radius: 0.006, segments: 2 }).name = `${name}.boardStep`;
      K.box(body, teak, sx * (halfW - 0.14), stepY + 0.004, stepZ, 0.24, 0.012, 0.64).name = `${name}.stepTread`;
      // Step-well back riser plate solidly joining boardStep to vestFloor (0 mm gap, clear open step-well!)
      K.box(body, iron, sx * (halfW - 0.29), (stepY + floorY) * 0.5 - 0.02, stepZ, 0.036, floorY - stepY + 0.04, 0.70).name = `${name}.stepRiser`;
      for (const dz of [-0.33, 0.33]) {
        K.box(body, iron, sx * (halfW - 0.22), (stepY + floorY) * 0.5 - 0.01, stepZ + dz, 0.16, floorY - stepY + 0.02, 0.028).name = `${name}.stepHanger`;
      }
      // Vertical polished brass entrance grab rail stanchions + mounting brackets (C1: 0 mm gap!).
      K.rod(body, brass, [sx * (halfW - 0.02), floorY - 0.02, sz * 2.09], [sx * (halfW - 0.02), eaveY - 0.16, sz * 2.09], 0.016, 10).name = `${name}.grabRail`;
      K.rod(body, brass, [sx * (halfW - 0.02), stepY - 0.01, sz * 2.74], [sx * (halfW - 0.02), eaveY - 0.16, sz * 2.74], 0.016, 10).name = `${name}.grabRailOuter`;
      for (const gy of [floorY + 0.16, sillY - 0.04, eaveY - 0.20]) {
        K.rod(body, brass, [sx * (halfW - 0.02), gy, sz * 2.74], [sx * (halfW - 0.14), gy, sz * 2.74], 0.011, 8).name = `${name}.grabBracketOuter`;
      }
    }
  }

  // ── Visible Interior: Varnished Slatted Longitudinal Benches & Hanging Hand-Straps
  const benchSeatY = floorY + 0.450; // 1.130 m above ground (0.45 m above tram floor!)
  const benchLen = 3.72;
  const benchDepth = 0.42;
  const seatAnchors = [];
  for (const sx of [-1, 1]) {
    const bx = sx * (halfW - wallT - benchDepth / 2 - 0.02);
    for (let s = 0; s < 4; s++) {
      const ox = bx + (s - 1.5) * 0.095;
      K.roundedBox(body, teak, ox, benchSeatY - 0.016, 0, 0.078, 0.032, benchLen, { radius: 0.005, segments: 2 }).name = `${name}.benchSlat`;
    }
    K.roundedBox(body, teak, sx * (halfW - wallT - 0.035), benchSeatY + 0.24, 0, 0.032, 0.36, benchLen, { radius: 0.005, segments: 2 }).name = `${name}.benchBack`;
    for (const lz of [-1.55, -0.52, 0.52, 1.55]) {
      K.boxOn(body, iron, bx, floorY, lz, benchDepth - 0.06, benchSeatY - floorY - 0.028, 0.048).name = `${name}.benchLeg`;
    }
    // Overhead brass passenger grab pole embedded cleanly into BOTH bulkheads + roof hangers (C1: 0 mm gap!)
    const poleX = sx * 0.56;
    const poleY = 2.48;
    K.rod(body, brass, [poleX, poleY, -saloonHalfL - 0.01], [poleX, poleY, saloonHalfL + 0.01], 0.014, 10).name = `${name}.ceilingPole`;
    for (const hz of [-1.0, 0, 1.0]) {
      K.rod(body, brass, [poleX, poleY, hz], [poleX, eaveY + 0.11, hz], 0.010, 8).name = `${name}.ceilingPoleHanger`;
    }
    for (let k = 0; k < 5; k++) {
      const sz = lerp(-1.44, 1.44, k / 4);
      K.box(body, leather, poleX, poleY - 0.125, sz, 0.018, 0.27, 0.026).name = `${name}.strapStem`;
      const loop = K.ring(body, leather, poleX, poleY - 0.295, sz, 0.052, 0.010, 16, 8);
      loop.rotation.set(0, 0, pi / 2);
      loop.name = `${name}.strapLoop`;
    }
    for (const [si, sz] of [[-1.16, 0], [0, 1], [1.16, 2]]) {
      const a = K.anchor(body, `${name}.seat.${sx > 0 ? 'L' : 'R'}${si}`, bx, benchSeatY, sz);
      a.rotation.y = sx > 0 ? -pi / 2 : pi / 2;
      seatAnchors.push(a);
    }
  }
  // 3 warm brass dome ceiling lamps down the saloon center, hung by brass stems from clerestoryRoof (C1: 0 mm gap!).
  for (const lz of [-1.20, 0, 1.20]) {
    K.cyl(body, brass, 0, clerestoryTopY + 0.01, lz, 0.016, 0.18, 10).name = `${name}.ceilingLampStem`;
    K.cyl(body, brass, 0, clerestoryTopY - 0.08, lz, 0.095, 0.04, 16).name = `${name}.ceilingLampBase`;
    K.egg(body, lampGlow, 0, clerestoryTopY - 0.13, lz, 0.075, 0.055, 0.075, 12).name = `${name}.ceilingLampGlobe`;
  }

  // ── Cambered Main Roof + Raised Glazed Clerestory Roof Monitor ───────────
  const mainRoof = shell(K, body, roofMat, (u, v) => {
    const x = lerp(-halfW - 0.05, halfW + 0.05, u);
    const z = lerp(-vestHalfL - 0.06, vestHalfL + 0.06, v);
    const arch = 0.14 * (1 - (x / (halfW + 0.05)) ** 2);
    return [x, eaveY + arch, z];
  }, { nu: 20, nv: 12, thickness: 0.052 });
  mainRoof.name = `${name}.mainRoof`;

  const clHalfW = 0.56;
  const clHalfL = 2.08;
  for (const sx of [-1, 1]) {
    K.box(body, cream, sx * (clHalfW - 0.025), (clerestoryBotY + clerestoryTopY) * 0.5, 0, 0.048, clerestoryTopY - clerestoryBotY + 0.04, clHalfL * 2).name = `${name}.clerestoryWall`;
    for (const wz of [-1.44, -0.48, 0.48, 1.44]) {
      K.box(body, teak, sx * (clHalfW + 0.002), (clerestoryBotY + clerestoryTopY) * 0.5, wz, 0.014, 0.19, 0.68).name = `${name}.clerestoryFrame`;
      K.box(body, roofMat, sx * (clHalfW + 0.006), (clerestoryBotY + clerestoryTopY) * 0.5, wz, 0.010, 0.14, 0.60).name = `${name}.clerestoryTransom`;
    }
  }
  for (const sz of [-1, 1]) {
    K.box(body, cream, 0, (clerestoryBotY + clerestoryTopY) * 0.5, sz * (clHalfL - 0.025), clHalfW * 2, clerestoryTopY - clerestoryBotY + 0.04, 0.048).name = `${name}.clerestoryEnd`;
  }
  const clRoof = shell(K, body, roofMat, (u, v) => {
    const x = lerp(-clHalfW - 0.06, clHalfW + 0.06, u);
    const z = lerp(-clHalfL - 0.08, clHalfL + 0.08, v);
    const arch = 0.085 * (1 - (x / (clHalfW + 0.06)) ** 2);
    return [x, clerestoryTopY + arch, z];
  }, { nu: 16, nv: 10, thickness: 0.044 });
  clRoof.name = `${name}.clerestoryRoof`;

  // ── Diamond Steel Pantograph / Bow Collector on Ceramic Roof Insulators ──
  const pantoBaseY = clerestoryTopY + 0.095;
  for (const sx of [-0.34, 0.34]) {
    for (const sz of [-0.46, 0.46]) {
      K.cylOn(body, porcelain, sx, pantoBaseY - 0.03, sz, 0.036, 0.088, 12).name = `${name}.insulator`;
    }
  }
  K.boxOn(body, iron, 0, pantoBaseY + 0.055, 0, 0.78, 0.032, 1.02).name = `${name}.pantoBase`;

  const pantoBaseOriginY = pantoBaseY + 0.085;
  const pantoPivotZ = 0.10;
  const armLen = 0.42;
  const pantoLowerF = K.dynamic(body, `${name}.pantoLowerF`, 0, pantoBaseOriginY, pantoPivotZ);
  const pantoLowerR = K.dynamic(body, `${name}.pantoLowerR`, 0, pantoBaseOriginY, -pantoPivotZ);
  const pantoUpper = K.dynamic(body, `${name}.pantoUpper`, 0, pantoBaseOriginY + armLen, 0);
  const pantoUpperF = K.dynamic(pantoUpper, `${name}.pantoUpperF`, 0, 0, pantoPivotZ);
  const pantoUpperR = K.dynamic(pantoUpper, `${name}.pantoUpperR`, 0, 0, -pantoPivotZ);
  for (const sx of [-0.28, 0.28]) {
    K.rod(pantoLowerF, iron, [sx, 0, 0], [sx, armLen, 0], 0.011, 8).name = `${name}.pantoArmLF`;
    K.rod(pantoLowerR, iron, [sx, 0, 0], [sx, armLen, 0], 0.011, 8).name = `${name}.pantoArmLR`;
    K.rod(pantoUpperF, iron, [sx, 0, 0], [sx, -armLen, 0], 0.010, 8).name = `${name}.pantoArmUF`;
    K.rod(pantoUpperR, iron, [sx, 0, 0], [sx, -armLen, 0], 0.010, 8).name = `${name}.pantoArmUR`;
  }
  K.rod(pantoLowerF, iron, [-0.28, armLen, 0], [0.28, armLen, 0], 0.011, 8).name = `${name}.pantoKneeF`;
  K.rod(pantoLowerR, iron, [-0.28, armLen, 0], [0.28, armLen, 0], 0.011, 8).name = `${name}.pantoKneeR`;
  // Top contact bow shoe & side horns firmly cleat-mounted onto pantoHeadBars (C1: 0 mm gap!).
  K.box(pantoUpper, brass, 0, 0.020, 0, 1.04, 0.024, 0.064).name = `${name}.collectorShoe`;
  for (const sx of [-0.28, 0.28]) {
    K.box(pantoUpper, iron, sx, 0.008, 0, 0.026, 0.026, 0.052).name = `${name}.shoeCleat`;
  }
  K.rod(pantoUpper, iron, [-0.28, 0, -pantoPivotZ], [-0.28, 0, pantoPivotZ], 0.010, 8).name = `${name}.pantoHeadBarL`;
  K.rod(pantoUpper, iron, [0.28, 0, -pantoPivotZ], [0.28, 0, pantoPivotZ], 0.010, 8).name = `${name}.pantoHeadBarR`;
  for (const sx of [-1, 1]) {
    K.rod(pantoUpper, iron, [sx * 0.52, 0.020, 0], [sx * 0.65, -0.045, 0], 0.011, 8).name = `${name}.collectorHorn`;
  }
  markSubtreeNoBake(sprung);

  // ── Pure Mechanical Setters ──────────────────────────────────────────────
  const setRoll = (rad) => {
    assertFinite(rad, 'rad', 'tramCar.setRoll');
    for (const ws of wheelSets) ws.rotation.x = rad;
  };
  const setPantograph = (u) => {
    assertFinite(u, 'u', 'tramCar.setPantograph');
    const t = clamp(u, 0, 1);
    const tilt = lerp(1.18, 0.64, t); // 0 = folded low, 1 = raised
    pantoLowerF.rotation.x = tilt;
    pantoLowerR.rotation.x = -tilt;
    pantoUpperF.rotation.x = -tilt;
    pantoUpperR.rotation.x = tilt;
    pantoUpper.position.y = pantoBaseOriginY + 2 * armLen * cos(tilt);
  };
  const setSuspension = (pitch = 0, roll = 0, heave = 0) => {
    assertFinite(pitch, 'pitch', 'tramCar.setSuspension');
    sprung.rotation.order = 'YXZ';
    sprung.rotation.set(clamp(pitch, -0.08, 0.08), 0, clamp(roll, -0.08, 0.08));
    sprung.position.y = wheelR + clamp(heave, -0.04, 0.04);
  };
  setPantograph(o.pantograph ?? 0.72);
  if (o.roll !== undefined) setRoll(o.roll);

  // ── Anchors & Physical Tagging ───────────────────────────────────────────
  const doorAnchor = K.anchor(body, `${name}.door`, halfW - 0.04, floorY, 2.42);
  const stepAnchor = K.anchor(body, `${name}.step`, halfW - 0.08, stepY + 0.010, 2.42);
  const grabRailAnchor = gripAnchor(K, body, `${name}.grabRail`, halfW - 0.02, 1.38, 2.09, 'handle_grip');
  const controllerAnchor = gripAnchor(K, body, `${name}.controllerLever`, 0.14, floorY + 0.87, vestHalfL - 0.28, 'handle_grip');
  const dashRailAnchor = gripAnchor(K, body, `${name}.dashRail`, -0.28, floorY + 0.78, vestHalfL - 0.18, 'handle_grip');

  const solids = [
    solidSpan('lowerBody', -halfW, halfW, 0, eaveY, -vestHalfL, vestHalfL),
    solidSpan('clerestory', -clHalfW, clHalfW, eaveY, clerestoryTopY + 0.12, -clHalfL, clHalfL),
  ];
  tagFurniture(g, {
    id: name, kind: 'tram_car', solids, grounded: true,
    ...bodySpec(g, VEHICLE_VARIANTS['roof.tram_car']),
  });
  tagAnchors(g, {
    seat: {
      node: body, at: [halfW - wallT - benchDepth / 2 - 0.02, benchSeatY, 0],
      y: [0, 1, 0], z: [-1, 0, 0],
      height: benchSeatY + (flangeR - wheelR), width: benchLen, depth: benchDepth, sitters: 3, legless: false,
      pitch: 0.0, backPitch: 0.06, backHeight: 0.36, armHeight: null,
    },
    grips: [
      barGrip(grabRailAnchor, 'grabRail', [0, 0, 0], [0, 1, 0], [0.4, 0, -1], 0.016, 0.90, 'support'),
      barGrip(dashRailAnchor, 'dashRail', [0, 0, 0], [1, 0, 0], [0, 1, 0.65], 0.014, 0.28),
      barGrip(controllerAnchor, 'controllerLever', [0.025, 0, 0], [-1, 0, 0], [0, 1, 0.65], 0.012, 0.11),
    ],
    rest: [
      { node: body, at: [halfW - 0.08, stepY + 0.010, 2.42], y: [0, 1, 0], z: [1, 0, 0], kind: 'foot', width: 0.66, depth: 0.22, name: 'step' },
    ],
  });

  return expose(
    g,
    { setRoll, setPantograph, setSuspension },
    { door: doorAnchor, step: stepAnchor, grabRail: grabRailAnchor, controllerLever: controllerAnchor, dashRail: dashRailAnchor, seats: seatAnchors, wheels: wheelSets, sprung },
    { era: [1890, null], length: vestHalfL * 2 + 0.32, width: bodyW, wheelRadius: wheelR, flangeRadius: flangeR, gauge: gaugeHalf * 2, floorY, stepY, seatY: benchSeatY },
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// 4. ROWBOAT (era: timeless [null, null])
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Classic clinker-planked (lapstrake) wooden skiff / rowboat: 5 overlapping stepped
 * lapstrake planks per side, curved bent-oak interior hull ribs, gunwales & inwales,
 * oak bow stempost, raked stern transom, bow/stern breasthooks, slatted floorboards,
 * three wooden thwarts/benches, bronze U-oarlocks, and pair of removable sculpted
 * wooden oars (`setOarStroke(rad)`, `setOarsVisible(bool)`). Flush on y = 0.000 m.
 */
export function createRowboat(K, parent, opts = {}) {
  const o = assertOpts(opts, 'createRowboat');
  assertHexOptional(o.hullColor, 'hullColor', 'createRowboat');
  const name = uid('Rowboat', o.name);
  const g = seat(K.anchor(parent, name), o);

  const hullCedar = makeWoodPlankMaterial(K, o.hullColor || '#9A6B42', 'vehicle.rowboat.cedar', { roughness: 0.56, planks: 4, seed: 83 });
  const oakTrim = makeWoodPlankMaterial(K, '#6E4728', 'vehicle.rowboat.oak', { roughness: 0.62, planks: 4, seed: 89 });
  const oarAsh = makeWoodPlankMaterial(K, '#B89566', 'vehicle.rowboat.ash', { roughness: 0.54, planks: 2, seed: 97 });
  const leather = makeUpholsteryMaterial(K, '#5A3520', 'vehicle.rowboat.leather', { roughness: 0.65, weave: false, seed: 101 });
  const bronze = K.m.brass;

  // Hull parametric surface: u in [0, 1] stern (-1.72) -> bow (+1.72), v in [0, 1] keel -> gunwale.
  const halfLen = 1.720;
  const maxHalfBeam = 0.665;
  const keelTopY = 0.032;

  function hullPoint(u, v, side = 1, lapStep = 0) {
    // u = 0 stern transom (half-width ~0.41 m), u = 0.50 amidships (0.665 m), u = 1.00 pointed bow (0.015 m).
    const z = lerp(-halfLen, halfLen, u);
    const bowTaper = u > 0.5 ? Math.pow(Math.max(0, 1 - ((u - 0.5) / 0.5)), 0.78) : 1.0;
    const sternTaper = u < 0.5 ? lerp(0.62, 1.0, Math.pow(u / 0.5, 0.72)) : 1.0;
    const beamScale = Math.min(bowTaper, sternTaper);
    const sheerY = 0.485 + 0.145 * Math.pow(Math.max(0, (u - 0.48) / 0.52), 2.1) + 0.068 * Math.pow(Math.max(0, (0.48 - u) / 0.48), 1.9);
    const bilgeRise = 0.018 * Math.pow(Math.abs(u - 0.48) / 0.52, 2.4);
    const baseY = keelTopY + bilgeRise;
    // Cross-section shape from garboard (v=0) to sheer (v=1): smooth wineglass/dory flare.
    const halfBeam = Math.max(0.018, maxHalfBeam * beamScale);
    const wProfile = Math.pow(v, 0.62) * halfBeam + 0.028 * Math.sin(v * pi) * beamScale;
    const yProfile = lerp(baseY, sheerY, Math.pow(v, 1.38));
    // Slight lapstrake outward step at plank seam.
    return [side * (wProfile + lapStep), yProfile, z];
  }

  // ── 5 Overlapping Stepped Clinker (Lapstrake) Planks Per Side ────────────
  const strakes = 5;
  for (const side of [-1, 1]) {
    for (let s = 0; s < strakes; s++) {
      const v0 = s / strakes;
      const v1 = (s + 1) / strakes;
      // Each strake overlaps slightly outside the one below it (real clinker lap!).
      const strakeMesh = shell(K, g, hullCedar, (u, t) => {
        const v = lerp(v0, Math.min(1, v1 + 0.016), t);
        const lapOut = (1 - t) * 0.0085 + s * 0.002;
        return hullPoint(u, v, side, lapOut);
      }, { nu: 26, nv: 4, thickness: 0.013 });
      strakeMesh.name = `${name}.strake${side > 0 ? 'L' : 'R'}${s}`;
    }
  }

  // ── Full-Length Sculpted Oak Keel & Curved Hull-Conforming Bilge Keels (NO flat boards sticking out!)
  K.roundedBox(g, oakTrim, 0, 0.022, 0.02, 0.072, 0.044, 3.40, { radius: 0.005, segments: 2 }).name = `${name}.keel`;
  for (const sx of [-1, 1]) {
    // Smoothly curved clinker-hugging oak bilge keel whose upper seam embeds into the garboard strake
    // and whose lower edge sweeps gracefully to tangent y = 0.000 m amidships (stable on land, zero straight plank!).
    const bilgeKeel = shell(K, g, oakTrim, (u, v) => {
      const uh = lerp(0.18, 0.82, u);
      const hp = hullPoint(uh, 0.14, sx, 0.000);
      const env = Math.sin(u * pi); // smoothly tapers to 0 protrusion at bow & stern ends!
      const drop = Math.pow(env, 1.35) * (hp[1] + 0.004);
      const yBot = Math.max(0.0025, hp[1] + 0.004 - drop);
      const y = lerp(hp[1] + 0.008, yBot, v);
      const x = hp[0] - sx * 0.008 * (1 - v);
      return [x, y, hp[2]];
    }, { nu: 20, nv: 4, thickness: 0.024 });
    bilgeKeel.name = `${name}.bilgeKeel`;
  }

  // Curved oak bow stempost (+Z) joining solidly into keel forefoot (minY >= 0.005 m) so every strake end terminates flush inside stem rabbet!
  const stemPts = curve([
    [0, 0.044, 1.620],
    [0, 0.068, 1.725],
    [0, 0.185, 1.748],
    [0, 0.400, 1.758],
    [0, 0.652, 1.770],
  ], 16);
  sweep(K, g, oakTrim, stemPts, { w: 0.074, t: 0.076, corner: 0.35, segments: 10 }).name = `${name}.stemPost`;

  // Raked stern transom board (-Z), closed & sculpted to match exact hull stern profile.
  const transomOutline = [];
  for (let i = 0; i <= 10; i++) {
    const p = hullPoint(0, i / 10, 1, 0.008);
    transomOutline.push([p[0], p[1]]);
  }
  for (let i = 10; i >= 0; i--) {
    const p = hullPoint(0, i / 10, -1, 0.008);
    transomOutline.push([p[0], p[1]]);
  }
  board(K, g, oakTrim, transomOutline, -halfLen + 0.018, 0.032, [], 0.003).name = `${name}.transom`;

  // ── 7 Bent-Oak Interior Curved Hull Ribs (Frames) ────────────────────────
  for (let r = 0; r < 7; r++) {
    const u = lerp(0.14, 0.84, r / 6);
    const ribPts = [];
    for (let i = 8; i >= 0; i--) {
      const p = hullPoint(u, i / 8, -1, -0.012);
      ribPts.push([p[0], Math.max(keelTopY + 0.014, p[1]), p[2]]);
    }
    for (let i = 1; i <= 8; i++) {
      const p = hullPoint(u, i / 8, 1, -0.012);
      ribPts.push([p[0], Math.max(keelTopY + 0.014, p[1]), p[2]]);
    }
    sweep(K, g, oakTrim, ribPts, { w: 0.024, t: 0.018, corner: 0.3, segments: 8 }).name = `${name}.hullRib`;
  }

  // ── Curved Gunwales & Inwales Following Sheer Line ───────────────────────
  for (const side of [-1, 1]) {
    const gunPts = [];
    for (let i = 0; i <= 22; i++) {
      const p = hullPoint(i / 22, 1.0, side, 0.010);
      gunPts.push([p[0], p[1] + 0.004, p[2]]);
    }
    sweep(K, g, oakTrim, gunPts, { w: 0.036, t: 0.030, corner: 0.4, segments: 10 }).name = `${name}.gunwale`;
  }

  // ── Bow & Stern Breasthooks + Quarter Knees (C1: firmly embedded into gunwales & stemPost!)
  const bL = hullPoint(0.84, 0.98, 1, 0.010);
  const bR = hullPoint(0.84, 0.98, -1, 0.010);
  const bTip = hullPoint(0.99, 0.98, 1, 0.010);
  K.extrudePlan(g, oakTrim, [[bL[0], bL[2]], [bR[0], bR[2]], [0, bTip[2]]], 0.558, 0.602).name = `${name}.bowBreasthook`;
  for (const sx of [-1, 1]) {
    K.extrudePlan(g, oakTrim, [
      [sx * 0.42, -halfLen + 0.02], [sx * 0.48, -halfLen + 0.26], [sx * 0.20, -halfLen + 0.02],
    ], 0.515, 0.552).name = `${name}.sternKnee`;
  }

  // ── Slatted Bilge Floorboards (Duckboards) + Foot Stretcher ──────────────
  const innerHalfBeamAt = (z, yTarget) => {
    const u = clamp((z + halfLen) / (2 * halfLen), 0.02, 0.98);
    let bestX = 0.20;
    for (let i = 1; i <= 48; i++) {
      const p = hullPoint(u, i / 48, 1, -0.006);
      if (p[1] >= yTarget) { bestX = p[0]; break; }
    }
    return Math.max(0.14, bestX);
  };
  const floorTopY = 0.088;
  for (let i = -2; i <= 2; i++) {
    const fx = i * 0.078;
    // Trim every 16 mm duckboard slat strictly inside the inner clinker hull beam at slat bottom (0 mm exterior poke-through!).
    const outerEdgeX = Math.abs(fx) + 0.034 + 0.014;
    let zMin = -1.06;
    let zMax = 0.98;
    while (zMin < 0 && innerHalfBeamAt(zMin, floorTopY - 0.018) < outerEdgeX) zMin += 0.02;
    while (zMax > 0 && innerHalfBeamAt(zMax, floorTopY - 0.018) < outerEdgeX) zMax -= 0.02;
    const len = Math.max(0.40, zMax - zMin);
    const zMid = (zMin + zMax) * 0.5;
    K.roundedBox(g, oakTrim, fx, floorTopY - 0.008, zMid, 0.068, 0.016, len, { radius: 0.003, segments: 2 }).name = `${name}.floorboard`;
  }
  // Trimmed strictly inside inner clinker hull beam at lower edge of rotated foot stretcher (0 mm exterior poke-through!).
  const stretcherHalfW = innerHalfBeamAt(-0.66, 0.085) - 0.016;
  const stretcher = K.roundedBox(g, oakTrim, 0, 0.130, -0.64, stretcherHalfW * 2, 0.085, 0.026, { radius: 0.004, segments: 2 });
  stretcher.rotation.x = 0.32;
  stretcher.name = `${name}.footStretcher`;

  // ── Longitudinal Oak Thwart Riser Stringers & Three Fitted Thwarts (C1: 0 mm gap, 0 mm hull poke-through!)
  const thwartY = 0.365;
  for (const side of [-1, 1]) {
    const riserPts = [];
    for (let i = 0; i <= 18; i++) {
      const u = lerp(0.08, 0.88, i / 18);
      const z = lerp(-halfLen, halfLen, u);
      const x = innerHalfBeamAt(z, thwartY - 0.048) - 0.016;
      riserPts.push([side * x, thwartY - 0.034, z]);
    }
    sweep(K, g, oakTrim, riserPts, { w: 0.026, t: 0.028, corner: 0.3, segments: 8 }).name = `${name}.thwartRiser`;
  }
  const thwartSpecs = [
    { tag: 'bowThwart', z: 0.98, d: 0.23, y: 0.360 },
    { tag: 'centerThwart', z: 0.00, d: 0.27, y: thwartY },
    { tag: 'sternThwart', z: -1.30, d: 0.32, y: 0.355 },
  ];
  for (const th of thwartSpecs) {
    const hw = Math.min(
      innerHalfBeamAt(th.z - th.d * 0.48, th.y - 0.028),
      innerHalfBeamAt(th.z + th.d * 0.48, th.y - 0.028),
    ) - 0.008;
    const w = hw * 2;
    K.roundedBox(g, oakTrim, 0, th.y - 0.014, th.z, w, 0.028, th.d, { radius: 0.005, segments: 2 }).name = `${name}.${th.tag}`;
    // Seat bracket knees trimmed strictly inside lower flared hull curve (0 mm exterior poke-through!).
    const kneeBotHalfW = Math.min(
      innerHalfBeamAt(th.z - th.d * 0.30, th.y - 0.086),
      innerHalfBeamAt(th.z + th.d * 0.30, th.y - 0.086),
    );
    const kneeX = Math.min(hw - 0.024, kneeBotHalfW - 0.024);
    for (const sx of [-1, 1]) {
      K.box(g, oakTrim, sx * kneeX, th.y - 0.048, th.z, 0.032, 0.070, th.d * 0.56).name = `${name}.thwartKnee`;
    }
  }

  // ── Bronze Oarlocks & Pair of Removable Sculpted Wooden Oars ─────────────
  // Rower sits at z = 0 facing stern (-Z); oarlocks sit naturally above gunwale (y = 0.585 m)
  // so drive blades immerse below y = 0 while rower's hands pull comfortably at chest height!
  const oarlockZ = -0.240;
  const oarlockX = 0.635;
  const oarlockY = 0.605;
  const oarPivots = [];
  const oarHandleAnchors = {};

  for (const [side, tag] of [[1, 'L'], [-1, 'R']]) {
    // Bronze gunwale socket plate + U-shaped rowlock horns solidly embedded into oak gunwale.
    K.cylOn(g, bronze, side * oarlockX, 0.478, oarlockZ, 0.020, 0.122, 12).name = `${name}.oarlockSocket${tag}`;
    const hornPts = curve([
      [side * oarlockX, oarlockY + 0.036, oarlockZ - 0.028],
      [side * oarlockX, oarlockY - 0.006, oarlockZ - 0.020],
      [side * oarlockX, oarlockY - 0.012, oarlockZ],
      [side * oarlockX, oarlockY - 0.006, oarlockZ + 0.020],
      [side * oarlockX, oarlockY + 0.036, oarlockZ + 0.028],
    ], 14);
    sweep(K, g, bronze, hornPts, { r: 0.0075, segments: 8, cap: 0.004 }).name = `${name}.oarlockHorn${tag}`;

    // Removable & stroke-articulated sculpted wooden oar pivoted cleanly inside the oarlock!
    const oarPivot = K.dynamic(g, `${name}.oarPivot${tag}`, side * oarlockX, oarlockY + 0.012, oarlockZ);
    // Inboard loom goes toward center (-side * 0.48 m), outboard shaft + blade goes outward (+side * 1.48 m).
    // Sculpted turned ash loom & grip handle.
    const loom = K.lathe(oarPivot, oarAsh, [
      [0, -0.48], [0.014, -0.47], [0.016, -0.37], [0.022, -0.31], [0.024, 0.08], [0.018, 0.92], [0, 0.92],
    ], 0, 0, 0, 14);
    loom.rotation.z = side > 0 ? -pi / 2 : pi / 2;
    loom.name = `${name}.oarShaft${tag}`;
    // Leather chafing collar + button right at the oarlock!
    const collar = K.cyl(oarPivot, leather, 0, 0, 0, 0.0265, 0.14, 14);
    collar.rotation.z = pi / 2;
    collar.name = `${name}.oarCollar${tag}`;
    const button = K.cyl(oarPivot, leather, -side * 0.045, 0, 0, 0.034, 0.018, 14);
    button.rotation.z = pi / 2;
    button.name = `${name}.oarButton${tag}`;
    // Sculpted flat-cambered wooden oar blade at outboard end.
    const blade = cushion(K, oarPivot, oarAsh, [side * 1.18, -0.009, 0], [0.56, 0.018, 0.118], {
      radius: 0.008, crown: 0.003, detail: 1,
      bend: ([x, y, z]) => {
        const u = clamp((Math.abs(x) - 0.90) / 0.56, 0, 1);
        const widthScale = lerp(0.32, 1.0, Math.pow(u, 0.65));
        return [x, y, z * widthScale];
      },
    });
    blade.name = `${name}.oarBlade${tag}`;

    // Named grip anchor right on the turned inboard wooden handle!
    oarHandleAnchors[tag] = gripAnchor(K, oarPivot, `${name}.oar${tag}`, -side * 0.42, 0, 0, 'handle_grip');
    markSubtreeNoBake(oarPivot);
    oarPivots.push({ side, pivot: oarPivot });
  }

  // Pure mechanical setters: stroke angle + blade lift (D4!) + shipped-oar boarding stow + removable oars toggle.
  const setOarStroke = (rad, lift = 0, shipped = 0) => {
    assertFinite(rad, 'rad', 'rowboat.setOarStroke');
    const a = clamp(rad, -0.50, 0.50);
    const lf = clamp(lift, 0, 1);
    const sh = clamp(shipped, 0, 1);
    for (const { side, pivot } of oarPivots) {
      // D4 & D7: neutral -0.32 + 0.80*a keeps handles cleanly IN FRONT of the rower (never in belly!).
      // Lift = 0 dips blades 75 mm BELOW waterline y = 0 (real drive immersion at 0.46 rad!);
      // Lift = 1 lifts blades cleanly above water (0.16 rad recovery!).
      // Shipped = 1 slides & rotates oar blades FORWARD along bow gunwales (z > 0) so aft cockpit entry is 100% clear!
      const rowY = side * (-0.32 + a * 0.80);
      const shipY = side * (-1.50);
      // Natural shallow oar dip: drive (lf=0) at 0.47 rad dips blade tip ~-50 mm below y=0 while keeping hands at chest height;
      // recovery (lf=1) at 0.14 rad lifts blade tip cleanly ~+0.36 m above water!
      const rowZ = -side * (0.47 - 0.33 * lf);
      const shipZ = 0.0;
      pivot.position.set(side * oarlockX, oarlockY + 0.012, lerp(oarlockZ, 0.46, sh));
      pivot.rotation.order = 'YXZ';
      pivot.rotation.y = lerp(rowY, shipY, sh);
      pivot.rotation.z = lerp(rowZ, shipZ, sh);
    }
  };
  const setOarsVisible = (visible) => {
    const v = Boolean(visible);
    for (const { pivot } of oarPivots) pivot.visible = v;
  };
  setOarStroke(o.oarStroke ?? 0, o.oarLift ?? 1, o.oarsShipped ?? 0);
  if (o.oarsVisible !== undefined) setOarsVisible(o.oarsVisible);

  // ── Anchors & Physical Tagging ───────────────────────────────────────────
  const seatAnchor = K.anchor(g, `${name}.seat`, 0, thwartY, 0);
  seatAnchor.rotation.y = pi; // rower sits facing stern (-Z)!
  const bowAnchor = K.anchor(g, `${name}.bow`, 0, 0.648, 1.775);
  const sternAnchor = K.anchor(g, `${name}.stern`, 0, 0.555, -halfLen);

  const solids = [
    solidSpan('hull', -maxHalfBeam, maxHalfBeam, 0, 0.62, -halfLen, halfLen),
  ];
  tagFurniture(g, {
    id: name, kind: 'rowboat', solids, grounded: true,
    ...bodySpec(g, VEHICLE_VARIANTS['streetlamp.rowboat']),
  });
  tagAnchors(g, {
    seat: {
      node: g, at: [0, thwartY, 0], y: [0, 1, 0], z: [0, 0, -1],
      height: thwartY, width: 0.44, depth: 0.27, sitters: 1, legless: false,
      pitch: 0.0, backPitch: 0.0, backHeight: null, armHeight: null,
    },
    grips: [
      barGrip(oarHandleAnchors.L, 'oarL', [0, 0, 0], [-1, 0, 0], [0, 1, 0], 0.015, 0.10),
      barGrip(oarHandleAnchors.R, 'oarR', [0, 0, 0], [1, 0, 0], [0, 1, 0], 0.015, 0.10),
    ],
  });

  return expose(
    g,
    { setOarStroke, setOarsVisible },
    { seat: seatAnchor, oarL: oarHandleAnchors.L, oarR: oarHandleAnchors.R, bow: bowAnchor, stern: sternAnchor },
    { era: [null, null], length: halfLen * 2 + 0.06, beam: maxHalfBeam * 2, seatY: thwartY },
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// 5. PARKED CAR (era: 1950 .. present)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Clean sculptural classic mid-century European sedan (late-1950s / early-1960s saloon):
 * smoothly sculpted rounded lower body & pontoon fenders, crowned bonnet & boot, chrome
 * bumpers with overriders, vertical-slat chrome grille, twin chrome-bezeled headlamps &
 * ruby taillamps, glazed wraparound greenhouse with visible upholstered seats & 3-spoke
 * steering wheel, hinged driver door (`setDoorOpen(0..1)`) with chrome exterior handle,
 * and 4 treaded rubber tires with chrome hubcaps flush at y = 0.000 m (`setRoll(rad)`).
 */
export function createParkedCar(K, parent, opts = {}) {
  const o = assertOpts(opts, 'createParkedCar');
  assertHexOptional(o.color, 'color', 'createParkedCar');
  assertHexOptional(o.upholsteryColor, 'upholsteryColor', 'createParkedCar');
  const name = uid('ParkedCar', o.name);
  const g = seat(K.anchor(parent, name), o);

  const paint = makeEnamelMaterial(K, o.color || '#3B5661', 'vehicle.car.paint', { roughness: 0.24, metalness: 0.34, seed: 109 });
  const roofPaint = makeEnamelMaterial(K, o.roofColor || '#D9D2C3', 'vehicle.car.roof', { roughness: 0.28, metalness: 0.22, seed: 113 });
  const tireMat = makeTireTreadMaterial(K, 'vehicle.car.tire', { hex: '#252423', seed: 127 });
  const upholstery = makeUpholsteryMaterial(K, o.upholsteryColor || '#7E4E34', 'vehicle.car.upholstery', { roughness: 0.72, weave: true, seed: 131 });
  const carpet = makeUpholsteryMaterial(K, '#3B3632', 'vehicle.car.carpet', { roughness: 0.90, weave: true, seed: 137 });
  const chrome = K.mat('#E0E3E6', 0.14, 0.90, { name: 'vehicle.car.chrome' });
  const steel = K.m.steel;
  const iron = K.m.castIron;
  const rubber = K.m.rubber;
  const glass = K.m.clearGlass;
  const lampLens = K.m.gasGlow;
  const ruby = K.mat('#A82020', 0.22, 0.10, { name: 'vehicle.car.ruby' });
  const amber = K.mat('#D48422', 0.26, 0.08, { name: 'vehicle.car.amber' });
  const dialFace = K.mat('#E6DFD0', 0.42, 0.04, { name: 'vehicle.car.dial' });

  // Core dimensions (1:1 m, front +Z, rear -Z, LHD driver on +X, tires flush at y = 0.000 m!).
  // C2: Raised roofBotY 1.365->1.470, roofTopY 1.430->1.535, seatTopY 0.460->0.420 for real 1.72 m driver headroom!
  const wheelR = 0.310;
  const tireW = 0.172;
  const axleFrontZ = 1.260;
  const axleRearZ = -1.260;
  const trackHalfX = 0.635;
  const bodyHalfW = 0.790; // total width ~1.62 m with mirrors/trim
  const waistY = 0.870;
  const floorY = 0.295;
  const roofTopY = 1.535;
  const doorFrontZ = 0.610;
  const doorRearZ = -0.320;
  const doorLen = doorFrontZ - doorRearZ; // 0.93 m

  // D10: Sprung chassis body pivots around (0, wheelR, 0) while axles & 4 tires stay planted on y = 0.000 m!
  const sprung = K.dynamic(g, `${name}.sprung`, 0, wheelR, 0);
  const body = K.anchor(sprung, `${name}.body`, 0, -wheelR, 0);

  // ── 4 Treaded Rubber Tires + Painted Rims + Domed Chrome Hubcaps ─────────
  const wheels = [];
  const frontSteerPivots = [];
  for (const [sx, sz, tag, isFront] of [
    [1, axleFrontZ, 'FL', true], [-1, axleFrontZ, 'FR', true],
    [1, axleRearZ, 'RL', false], [-1, axleRearZ, 'RR', false],
  ]) {
    const steerHub = isFront ? K.dynamic(g, `${name}.steerHub${tag}`, sx * trackHalfX, wheelR, sz) : null;
    const wg = isFront
      ? K.dynamic(steerHub, `${name}.wheel${tag}`, 0, 0, 0)
      : K.dynamic(g, `${name}.wheel${tag}`, sx * trackHalfX, wheelR, sz);
    const hw = tireW / 2;
    addXAlignedLathe(K, wg, tireMat, [
      [0.195, -hw * 0.88], [0.275, -hw], [wheelR - 0.012, -hw * 0.94], [wheelR, -hw * 0.66],
      [wheelR, hw * 0.66], [wheelR - 0.012, hw * 0.94], [0.275, hw], [0.195, hw * 0.88],
      [0.195, -hw * 0.88],
    ], `${name}.tire${tag}`, 32);
    // Painted steel wheel disc (symmetric inner/outer span so hubcap embeds cleanly on BOTH sides, C1!).
    addXAlignedLathe(K, wg, roofPaint, [
      [0, -hw * 0.64], [0.200, -hw * 0.64], [0.200, hw * 0.64], [0.145, hw * 0.68], [0, hw * 0.68],
    ], `${name}.rim${tag}`, 24);
    // Domed gleaming chrome hubcap on outboard face overlapping rim cleanly (C1: 0 mm gap!).
    const capProf = sx > 0
      ? [[0, hw * 0.50], [0.132, hw * 0.50], [0.124, hw * 0.86], [0.068, hw * 1.04], [0, hw * 1.08]]
      : [[0, -hw * 1.08], [0.068, -hw * 1.04], [0.124, -hw * 0.86], [0.132, -hw * 0.50], [0, -hw * 0.50]];
    addXAlignedLathe(K, wg, chrome, capProf, `${name}.hubcap${tag}`, 22);
    markSubtreeNoBake(steerHub || wg);
    wheels.push(wg);
    if (steerHub) frontSteerPivots.push({ sx, hub: steerHub });
  }
  // Underbody unsprung axles + vertical coil-over suspension struts connecting axles to narrowed sprung chassisPan!
  for (const az of [axleFrontZ, axleRearZ]) {
    const ax = K.cyl(g, iron, 0, wheelR, az, 0.034, trackHalfX * 2, 12);
    ax.rotation.z = pi / 2;
    ax.name = `${name}.axle`;
    for (const sx of [-1, 1]) {
      K.cyl(body, iron, sx * 0.36, wheelR + 0.12, az, 0.026, 0.30, 10).name = `${name}.shockStrut`;
    }
  }
  // C1: Chassis pan narrowed to 0.70 m (x in [-0.35, +0.35]) so steered front tires at FULL 0.58 rad lock clear cleanly!
  K.box(body, iron, 0, 0.255, 0, 0.70, 0.06, 3.36).name = `${name}.chassisPan`;

  // ── Sculpted Rounded Body Shell (Bonnet with Center Crease, Boot, Cut Wheel Arches, Contoured Wrapped Flanks!)
  // yBot rises cleanly to 0.720 m over the front wheelhouse (z in [0.86, 1.66]) so full-lock steered front tires NEVER hit bonnet!
  const bonnetStations = [
    { z: 0.62, hw: 0.785, yBot: 0.715, yTop: 0.885, crown: 0.042, ridge: 0.014 },
    { z: 0.96, hw: 0.788, yBot: 0.720, yTop: 0.875, crown: 0.046, ridge: 0.015 },
    { z: 1.26, hw: 0.786, yBot: 0.725, yTop: 0.860, crown: 0.044, ridge: 0.015 },
    { z: 1.56, hw: 0.772, yBot: 0.715, yTop: 0.835, crown: 0.040, ridge: 0.014 },
    { z: 1.80, hw: 0.735, yBot: 0.360, yTop: 0.790, crown: 0.032, ridge: 0.011 },
    { z: 2.04, hw: 0.620, yBot: 0.340, yTop: 0.695, crown: 0.018, ridge: 0.006 },
  ];
  function loftSection(stations, mat, meshName) {
    const m = loft(K, body, mat, (u, v) => {
      const idx = u * (stations.length - 1);
      const i0 = Math.min(stations.length - 2, Math.floor(idx));
      const f = idx - i0;
      const a = stations[i0];
      const b = stations[i0 + 1];
      const z = lerp(a.z, b.z, f);
      const hw = lerp(a.hw, b.hw, f);
      const yBot = lerp(a.yBot, b.yBot, f);
      const yTop = lerp(a.yTop, b.yTop, f);
      const crown = lerp(a.crown, b.crown, f);
      const ridge = lerp(a.ridge || 0, b.ridge || 0, f);
      const th = v * tau;
      const sx = cos(th);
      const sy = sin(th);
      const rx = Math.sign(sx) * Math.pow(Math.abs(sx), 0.72) * hw;
      const ryNorm = Math.sign(sy) * Math.pow(Math.abs(sy), 0.72);
      const midY = (yBot + yTop) * 0.5;
      const halfH = (yTop - yBot) * 0.5;
      // C8: Subtle classic mid-century central bonnet crease!
      const centerCrease = ryNorm > 0 && ridge > 0 ? ridge * Math.exp(-((rx / 0.14) ** 2)) * ryNorm : 0;
      const y = midY + ryNorm * halfH + (ryNorm > 0 ? crown * (1 - sx * sx) * ryNorm : 0) + centerCrease;
      return [rx, y, z];
    }, { nu: 20, nv: 32 });
    m.name = meshName;
    return m;
  }

  loftSection(bonnetStations, paint, `${name}.frontBody`);
  // Dark recessed bonnet shut-lines flush on bonnet + real ventilated windscreen cowl grille at z = 0.64..0.72!
  for (const sx of [-1, 1]) {
    K.rod(body, iron, [sx * 0.54, 0.880, 0.68], [sx * 0.49, 0.778, 1.80], 0.0040, 6).name = `${name}.bonnetShutLine`;
  }
  K.roundedBox(body, iron, 0, 0.892, 0.68, 1.12, 0.022, 0.09, { radius: 0.006, segments: 2 }).name = `${name}.cowlPanel`;
  for (let i = -4; i <= 4; i++) {
    K.box(body, chrome, i * 0.10, 0.903, 0.68, 0.055, 0.008, 0.055).name = `${name}.cowlVent`;
  }

  // Sculpted rear trunk/boot deck & rounded rear fenders (yBot rises cleanly to 0.715 m over rear wheelhouse!).
  const rearStations = [
    { z: -2.06, hw: 0.625, yBot: 0.360, yTop: 0.735, crown: 0.022 },
    { z: -1.80, hw: 0.738, yBot: 0.380, yTop: 0.815, crown: 0.032 },
    { z: -1.56, hw: 0.776, yBot: 0.710, yTop: 0.855, crown: 0.036 },
    { z: -1.26, hw: 0.788, yBot: 0.715, yTop: 0.870, crown: 0.036 },
    { z: -0.92, hw: 0.786, yBot: 0.705, yTop: 0.880, crown: 0.030 },
  ];
  loftSection(rearStations, paint, `${name}.rearBody`);

  // Cabin floor pan cleanly between front & rear wheelhouses (z in [-0.84, +0.84], ZERO tire contact!) + contoured wrapped side flanks!
  K.box(body, carpet, 0, floorY, 0.0, 1.44, 0.045, 1.68).name = `${name}.cabinFloor`;
  K.roundedBox(body, carpet, 0, floorY + 0.08, -0.04, 0.22, 0.14, 1.54, { radius: 0.04, segments: 2 }).name = `${name}.tunnel`;
  const carArches = [
    { cz: axleRearZ, cy: wheelR, rx: 0.382, ry: 0.382 },
    { cz: axleFrontZ, cy: wheelR, rx: 0.394, ry: 0.392 },
  ];
  // Smooth plan-view & shoulder contour wrapping the side fender cleanly into the rounded bonnet/headlamps & rear tail!
  const carHalfWAtZ = (z) => {
    if (z > 1.38) {
      const u = clamp((z - 1.38) / (1.96 - 1.38), 0, 1);
      return lerp(bodyHalfW, 0.625, Math.pow(u, 1.65));
    }
    if (z < -1.26) {
      const u = clamp((-1.26 - z) / (1.96 - 1.26), 0, 1);
      return lerp(bodyHalfW, 0.635, Math.pow(u, 1.65));
    }
    return bodyHalfW;
  };
  const carYTopAtZ = (z) => {
    if (z > 0.72) {
      const u = clamp((z - 0.72) / (1.96 - 0.72), 0, 1);
      return lerp(waistY, 0.705, Math.pow(u, 1.55));
    }
    if (z < -0.92) {
      const u = clamp((-0.92 - z) / (1.96 - 0.92), 0, 1);
      return lerp(waistY, 0.735, Math.pow(u, 1.55));
    }
    return waistY;
  };
  let sideBodyRMesh = null;
  for (const sx of [-1, 1]) {
    // Contoured 3D sculpted side fender + tumblehome body-side wrapping smoothly into bonnet & tail (ZERO square flat wall!).
    const sideMesh = addContouredSideWall(K, body, paint, {
      side: sx,
      halfWAtZ: carHalfWAtZ,
      yTopAtZ: carYTopAtZ,
      wallT: 0.068,
      zMin: -1.94,
      zMax: 1.94,
      yBot: 0.255,
      arches: carArches,
      doorway: sx > 0 ? { z0: doorRearZ, z1: doorFrontZ, ySill: 0.358 } : null,
      segs: 22,
      name: `${name}.sideBody${sx > 0 ? 'L' : 'R'}`,
    });
    if (sx < 0) sideBodyRMesh = sideMesh;
    // Full dark recessed wheelhouse inner liners clearing steered tires up to FULL 0.58 rad lock & 0.035 rad roll!
    for (const [az, innerX, archR] of [[axleFrontZ, 0.345, 0.392], [axleRearZ, 0.49, 0.382]]) {
      const liner = shell(K, body, iron, (u, v) => {
        const a = lerp(0.02 * pi, 0.98 * pi, u);
        const zHere = az + archR * cos(a);
        const x = sx * lerp(carHalfWAtZ(zHere) - 0.032, innerX, v);
        return [x, wheelR + archR * sin(a), zHere];
      }, { nu: 18, nv: 3, thickness: 0.014 });
      liner.name = `${name}.wheelArchLiner`;
      // Inner vertical wheelhouse bulkhead wall sealing wheel well cleanly clear of full-lock tire!
      K.box(body, iron, sx * innerX, wheelR + 0.16, az, 0.016, 0.38, archR * 1.92).name = `${name}.wheelWellInner`;
      const archPts = [];
      for (let i = 0; i <= 18; i++) {
        const a = lerp(0.02 * pi, 0.98 * pi, i / 18);
        const zHere = az + (archR + 0.004) * cos(a);
        archPts.push([sx * (carHalfWAtZ(zHere) - 0.012), wheelR + (archR + 0.004) * sin(a), zHere]);
      }
      sweep(K, body, chrome, archPts, { w: 0.030, t: 0.018, corner: 0.5, segments: 8 }).name = `${name}.wheelArchTrim`;
    }
    K.rod(body, chrome, [sx * (bodyHalfW - 0.018), 0.720, 0.64], [sx * (carHalfWAtZ(1.78) - 0.022), 0.680, 1.78], 0.009, 8).name = `${name}.sideSpearFront`;
    K.rod(body, chrome, [sx * (bodyHalfW - 0.018), 0.720, -0.34], [sx * (carHalfWAtZ(-1.78) - 0.022), 0.700, -1.78], 0.009, 8).name = `${name}.sideSpearRear`;
  }

  // Project passenger (-X) door shut-lines & chrome spear directly onto exact rendered sideBodyR triangles (0 mm buried, 0 loose parts!).
  sideBodyRMesh.updateMatrixWorld(true);
  const flankRay = new T.Raycaster();
  const rayOrig = new T.Vector3();
  const rayDir = new T.Vector3(1, 0, 0);
  const sampleRightFlankX = (y, z) => {
    rayOrig.set(-2.0, y, z);
    flankRay.set(rayOrig, rayDir);
    const hits = flankRay.intersectObject(sideBodyRMesh, false);
    return hits.length > 0 ? hits[0].point.x : -(bodyHalfW - 0.022);
  };
  // Passenger (-X) contoured flush door shut-line perimeter (vertical front/rear + sill), chrome spear, tapered window frame & glass!
  const spearPtsR = [];
  for (let i = 0; i <= 14; i++) {
    const sz = lerp(doorFrontZ - 0.02, doorRearZ + 0.02, i / 14);
    spearPtsR.push([sampleRightFlankX(0.720, sz) - 0.001, 0.720, sz]);
  }
  sweep(K, body, chrome, spearPtsR, { r: 0.010, segments: 8 }).name = `${name}.passengerDoorSpear`;
  for (const sz of [doorFrontZ, doorRearZ]) {
    const seamPts = [];
    for (let i = 0; i <= 28; i++) {
      const sy = lerp(0.362, waistY - 0.006, i / 28);
      // Offset -2.0 mm outward (-X) so outer face sits +2..4 mm proud along 100% of curved flank with 0 gaps & 0 loose parts!
      seamPts.push([sampleRightFlankX(sy, sz) - 0.0020, sy, sz]);
    }
    sweep(K, body, iron, seamPts, { w: 0.008, t: 0.008, corner: 0.4, segments: 6 }).name = `${name}.passengerDoorShutLine`;
  }
  const sillSeamPts = [];
  for (let i = 0; i <= 18; i++) {
    const sz = lerp(doorRearZ, doorFrontZ, i / 18);
    sillSeamPts.push([sampleRightFlankX(0.362, sz) - 0.0020, 0.362, sz]);
  }
  sweep(K, body, iron, sillSeamPts, { w: 0.008, t: 0.008, corner: 0.4, segments: 6 }).name = `${name}.passengerDoorShutSill`;
  const handleY = 0.835;
  const handleZ = doorRearZ + 0.155; // -0.165 m
  K.roundedBox(body, chrome, -(bodyHalfW + 0.012), handleY, handleZ, 0.026, 0.022, 0.135, { radius: 0.006, segments: 2 }).name = `${name}.doorHandleMeshR`;
  for (const dz of [-0.048, 0.048]) {
    K.box(body, chrome, -(bodyHalfW - 0.028), handleY, handleZ + dz, 0.092, 0.020, 0.022).name = `${name}.doorHandlePostR`;
  }
  const roofBotY = 1.535; // C2: generous 1.535 m saloon headroom so 1.72 m driver sits cleanly atop seat cushion!
  const roofHalfW = 0.620;
  // C3: Exact mirrored tapered passenger door frame & trapezoidal glass matching driverDoor!
  K.rod(body, chrome, [-(bodyHalfW - 0.048), waistY, doorFrontZ - 0.03], [-(roofHalfW + 0.014), roofBotY - 0.01, doorFrontZ - 0.24], 0.012, 8).name = `${name}.passDoorFrameFront`;
  K.rod(body, chrome, [-(roofHalfW + 0.014), roofBotY - 0.01, doorFrontZ - 0.24], [-(roofHalfW + 0.014), roofBotY, doorRearZ + 0.02], 0.012, 8).name = `${name}.passDoorFrameTop`;
  K.rod(body, chrome, [-(bodyHalfW - 0.048), waistY, doorRearZ + 0.02], [-(roofHalfW + 0.014), roofBotY, doorRearZ + 0.02], 0.012, 8).name = `${name}.passDoorFrameRear`;
  const passDoorGlass = shell(K, body, glass, (u, v) => {
    const zBot = lerp(doorFrontZ - 0.045, doorRearZ + 0.03, u);
    const zTop = lerp(doorFrontZ - 0.245, doorRearZ + 0.03, u);
    return [-lerp(bodyHalfW - 0.052, roofHalfW + 0.016, v), lerp(waistY + 0.01, roofBotY - 0.012, v), lerp(zBot, zTop, v)];
  }, { nu: 4, nv: 4, thickness: 0.008 });
  passDoorGlass.name = `${name}.passengerDoorGlass`;
  passDoorGlass.userData.nxNoOcclude = true;
  passDoorGlass.userData.nxNoShadow = true;

  // ── Hinged Driver Door (+X side, Dynamic, Articulated via setDoorOpen(0..1))
  const driverDoor = K.dynamic(body, `${name}.driverDoor`, bodyHalfW - 0.036, 0.36, doorFrontZ);
  K.roundedBox(driverDoor, paint, -0.006, (waistY - 0.36) * 0.5, -doorLen * 0.5, 0.088, waistY - 0.36, doorLen, { radius: 0.020, segments: 2 }).name = `${name}.driverDoorPanel`;
  K.roundedBox(driverDoor, upholstery, -0.048, (waistY - 0.36) * 0.5, -doorLen * 0.5, 0.024, waistY - 0.44, doorLen - 0.08, { radius: 0.006, segments: 2 }).name = `${name}.driverDoorCard`;
  K.roundedBox(driverDoor, upholstery, -0.072, 0.25, -doorLen * 0.52, 0.048, 0.040, 0.30, { radius: 0.010, segments: 2 }).name = `${name}.driverArmrest`;
  K.rod(driverDoor, chrome, [0.038, 0.745 - 0.36, -0.02], [0.038, 0.745 - 0.36, -doorLen + 0.02], 0.010, 8).name = `${name}.driverDoorSpear`;
  // Upper chrome door window frame & trapezoidal glass matching raised roofBotY = 1.470!
  K.rod(driverDoor, chrome, [-0.012, waistY - 0.36, -0.03], [-0.120, roofBotY - 0.01 - 0.36, -0.24], 0.012, 8).name = `${name}.doorFrameFront`;
  K.rod(driverDoor, chrome, [-0.120, roofBotY - 0.01 - 0.36, -0.24], [-0.120, roofBotY - 0.36, -doorLen + 0.02], 0.012, 8).name = `${name}.doorFrameTop`;
  K.rod(driverDoor, chrome, [-0.012, waistY - 0.36, -doorLen + 0.02], [-0.120, roofBotY - 0.36, -doorLen + 0.02], 0.012, 8).name = `${name}.doorFrameRear`;
  const drvGlass = shell(K, driverDoor, glass, (u, v) => {
    const zBot = lerp(-0.045, -doorLen + 0.03, u);
    const zTop = lerp(-0.245, -doorLen + 0.03, u);
    return [lerp(-0.015, -0.118, v), lerp(waistY - 0.36 + 0.01, roofBotY - 0.012 - 0.36, v), lerp(zBot, zTop, v)];
  }, { nu: 4, nv: 4, thickness: 0.008 });
  drvGlass.name = `${name}.driverDoorGlass`;
  drvGlass.userData.nxNoOcclude = true;
  drvGlass.userData.nxNoShadow = true;
  const drvHandleLocal = [0.060, handleY - 0.36, -(doorFrontZ - handleZ)];
  K.roundedBox(driverDoor, chrome, drvHandleLocal[0], drvHandleLocal[1], drvHandleLocal[2], 0.026, 0.022, 0.135, { radius: 0.006, segments: 2 }).name = `${name}.doorHandleMeshL`;
  for (const dz of [-0.048, 0.048]) {
    K.box(driverDoor, chrome, drvHandleLocal[0] - 0.018, drvHandleLocal[1], drvHandleLocal[2] + dz, 0.032, 0.020, 0.022).name = `${name}.doorHandlePostL`;
  }
  // Visible sculpted interior chrome/upholstered door-pull bar cleanly inboard of doorCard & clear of dashboard/shin/forearm!
  const drvPullInLocal = [-0.094, 0.40, -doorLen * 0.30];
  K.roundedBox(driverDoor, chrome, drvPullInLocal[0], drvPullInLocal[1], drvPullInLocal[2], 0.020, 0.022, 0.115, { radius: 0.006, segments: 2 }).name = `${name}.driverDoorPullInL`;
  for (const dz of [-0.046, 0.046]) {
    K.box(driverDoor, chrome, drvPullInLocal[0] + 0.028, drvPullInLocal[1], drvPullInLocal[2] + dz, 0.052, 0.020, 0.020).name = `${name}.driverDoorPullPostL`;
  }
  const doorPullInLAnchor = gripAnchor(K, driverDoor, `${name}.doorPullInL`, drvPullInLocal[0], drvPullInLocal[1], drvPullInLocal[2], 'handle_grip');

  // ── Glazed Greenhouse Pillars, Crowned Roof & Windscreen / Backlight ─────
  for (const sx of [-1, 1]) {
    K.rod(body, paint, [sx * 0.725, waistY - 0.01, 0.62], [sx * roofHalfW, roofBotY, 0.36], 0.024, 10).name = `${name}.pillarA`;
    K.rod(body, paint, [sx * 0.730, waistY - 0.01, doorRearZ - 0.02], [sx * roofHalfW, roofBotY, doorRearZ - 0.02], 0.024, 10).name = `${name}.pillarB`;
    sweep(K, body, paint, curve([
      [sx * 0.730, waistY - 0.01, -1.04],
      [sx * 0.690, (waistY + roofBotY) * 0.5, -0.96],
      [sx * roofHalfW, roofBotY, -0.84],
    ], 10), { w: 0.055, t: 0.135, corner: 0.4, segments: 10 }).name = `${name}.pillarC`;
    const qg = shell(K, body, glass, (u, v) => {
      const zBot = lerp(doorRearZ - 0.02, -1.02, u);
      const zTop = lerp(doorRearZ - 0.02, -0.84, u);
      return [sx * lerp(0.725, roofHalfW + 0.004, v), lerp(waistY, roofBotY - 0.01, v), lerp(zBot, zTop, v)];
    }, { nu: 4, nv: 4, thickness: 0.008 });
    qg.name = `${name}.quarterGlass`;
    qg.userData.nxNoOcclude = true;
    qg.userData.nxNoShadow = true;
    // Vintage round chrome side wing mirrors firmly rooted into frontBody fender crown (C1: 0 mm gap!).
    K.cyl(body, chrome, sx * 0.70, 0.805, 0.72, 0.018, 0.05, 10).name = `${name}.mirrorBase`;
    K.rod(body, chrome, [sx * 0.70, 0.805, 0.72], [sx * 0.805, 0.905, 0.70], 0.008, 8).name = `${name}.mirrorStalk`;
    const mir = K.cyl(body, chrome, sx * 0.812, 0.918, 0.70, 0.044, 0.022, 16);
    mir.rotation.x = pi / 2;
    mir.name = `${name}.wingMirror`;
  }

  // Smoothly crowned two-tone mid-century sedan roof (bottom at roofBotY = 1.470 -> +25 mm clear headroom above seated 1.72 m driver!).
  const roof = cushion(K, body, roofPaint, [0, roofBotY, -0.24], [roofHalfW * 2 + 0.04, 0.068, 1.28], {
    radius: 0.032, crown: 0.024, detail: 1,
  });
  roof.name = `${name}.roofPanel`;

  const windscreen = shell(K, body, glass, (u, v) => {
    const hw = lerp(0.710, roofHalfW - 0.015, v);
    const x = lerp(-hw, hw, u);
    const y = lerp(waistY + 0.005, roofBotY - 0.005, v);
    const z = lerp(0.615, 0.365, v) + 0.018 * (1 - (x / hw) ** 2);
    return [x, y, z];
  }, { nu: 10, nv: 4, thickness: 0.008 });
  windscreen.name = `${name}.windscreen`;
  windscreen.userData.nxNoOcclude = true;
  windscreen.userData.nxNoShadow = true;
  for (const wx of [-0.26, 0.22]) {
    K.rod(body, chrome, [wx, 0.896, 0.645], [wx + 0.24, 0.960, 0.585], 0.0045, 6).name = `${name}.wiper`;
  }

  const backlight = shell(K, body, glass, (u, v) => {
    const hw = lerp(0.705, roofHalfW - 0.02, v);
    const x = lerp(-hw, hw, u);
    const y = lerp(waistY + 0.005, roofBotY - 0.005, v);
    const z = lerp(-1.025, -0.845, v) - 0.016 * (1 - (x / hw) ** 2);
    return [x, y, z];
  }, { nu: 10, nv: 4, thickness: 0.008 });
  backlight.name = `${name}.rearWindow`;
  backlight.userData.nxNoOcclude = true;
  backlight.userData.nxNoShadow = true;

  // ── Visible Rich Interior: Dashboard (trimmed cleanly inside curved cowl/side walls, 0 mm exterior poke-through!), Dials & Steering Wheel
  K.roundedBox(body, paint, 0, 0.805, 0.525, 1.20, 0.140, 0.21, { radius: 0.024, segments: 2 }).name = `${name}.dashboard`;
  for (const dx of [0.28, 0.44]) {
    const bezel = K.cyl(body, chrome, dx, 0.835, 0.418, 0.046, 0.018, 16);
    bezel.rotation.x = pi / 2;
    bezel.name = `${name}.dialBezel`;
    const face = K.cyl(body, dialFace, dx, 0.835, 0.414, 0.039, 0.012, 16);
    face.rotation.x = pi / 2;
    face.name = `${name}.dialFace`;
  }
  // C2: Steering wheel raised & moved forward to [0.36, 0.96, 0.34] so seated driver shins & thighs clear completely!
  const wheelCenter = [0.36, 1.020, 0.400];
  K.rod(body, iron, [0.36, 0.805, 0.56], wheelCenter, 0.018, 10).name = `${name}.steeringColumn`;
  const swGroup = K.anchor(body, `${name}.steeringWheelGroup`, wheelCenter[0], wheelCenter[1], wheelCenter[2]);
  swGroup.rotation.x = 0.28;
  const swRim = K.ring(swGroup, rubber, 0, 0, 0, 0.178, 0.012, 28, 10);
  swRim.rotation.x = 0;
  swRim.name = `${name}.steeringRim`;
  const swHub = K.cyl(swGroup, chrome, 0, 0, 0, 0.036, 0.034, 14);
  swHub.rotation.x = pi / 2;
  swHub.name = `${name}.steeringHub`;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * tau - pi / 2;
    K.rod(swGroup, chrome, [0, 0, 0], [0.172 * cos(a), 0.172 * sin(a), 0], 0.006, 8).name = `${name}.steeringSpoke`;
  }
  const steeringRimLAnchor = gripAnchor(K, swGroup, `${name}.steeringRimL`, 0.178, 0, 0, 'handle_grip');
  const steeringRimRAnchor = gripAnchor(K, swGroup, `${name}.steeringRimR`, -0.178, 0, 0, 'handle_grip');
  K.rod(body, chrome, [0, floorY + 0.12, 0.28], [0.02, 0.66, 0.19], 0.007, 8).name = `${name}.gearStick`;
  K.egg(body, rubber, 0.02, 0.675, 0.185, 0.020, 0.020, 0.020, 10).name = `${name}.gearKnob`;

  // C2 & C1: Lowered seats (seatTopY = 0.420 m) with backrest solidly joined to cushion via steel recliner brackets!
  const seatTopY = 0.420;
  const frontSeatZ = -0.06;
  for (const [sx, tag] of [[0.36, 'Driver'], [-0.36, 'Passenger']]) {
    cushion(K, body, upholstery, [sx, seatTopY - 0.10, frontSeatZ], [0.50, 0.10, 0.46], {
      radius: 0.034, crown: 0.008, tuft: { nx: 3, nz: 1, depth: 0.007 }, detail: 1,
    }).name = `${name}.seatCushion${tag}`;
    const back = cushion(K, body, upholstery, [sx, seatTopY - 0.04, frontSeatZ - 0.19], [0.48, 0.54, 0.10], {
      radius: 0.032, crown: 0.010, tuft: { nx: 3, nz: 1, depth: 0.007 }, detail: 1,
    });
    back.rotation.x = -0.18;
    back.name = `${name}.seatBack${tag}`;
    for (const bs of [-0.20, 0.20]) {
      K.box(body, iron, sx + bs, seatTopY - 0.04, frontSeatZ - 0.21, 0.022, 0.11, 0.08).name = `${name}.seatRecliner${tag}`;
    }
    K.boxOn(body, iron, sx, floorY, frontSeatZ, 0.38, 0.06, 0.36).name = `${name}.seatBase${tag}`;
  }
  // C1: Rear bench inset cleanly to 0.96 m width (x in [-0.48, +0.48]) so rear tires NEVER clip rearBenchBack!
  cushion(K, body, upholstery, [0, 0.35, -0.68], [0.96, 0.12, 0.44], {
    radius: 0.038, crown: 0.012, tuft: { nx: 4, nz: 1, depth: 0.008 }, detail: 1,
  }).name = `${name}.rearBenchCushion`;
  const rBack = cushion(K, body, upholstery, [0, 0.43, -0.87], [0.96, 0.52, 0.10], {
    radius: 0.034, crown: 0.010, tuft: { nx: 4, nz: 1, depth: 0.008 }, detail: 1,
  });
  rBack.rotation.x = -0.20;
  rBack.name = `${name}.rearBenchBack`;
  K.boxOn(body, iron, 0, floorY, -0.68, 0.88, 0.06, 0.36).name = `${name}.rearBenchBase`;

  // ── Chrome Bumpers, Radiator Grille, Headlamps, Taillamps & Bracketed Exhaust (C1!)
  for (const [sz, tag] of [[1, 'Front'], [-1, 'Rear']]) {
    const bPts = curve([
      [-0.77, 0.39, sz * 1.84],
      [-0.72, 0.39, sz * 2.08],
      [0, 0.39, sz * 2.13],
      [0.72, 0.39, sz * 2.08],
      [0.77, 0.39, sz * 1.84],
    ], 22);
    sweep(K, body, chrome, bPts, { w: 0.052, t: 0.095, corner: 0.55, segments: 10, cap: 0.016 }).name = `${name}.bumper${tag}`;
    for (const ox of [-0.42, 0.42]) {
      K.roundedBox(body, chrome, ox, 0.415, sz * 2.135, 0.044, 0.165, 0.068, { radius: 0.014, segments: 2 }).name = `${name}.overrider${tag}`;
      K.box(body, iron, ox, 0.39, sz * 1.98, 0.036, 0.040, 0.28).name = `${name}.bumperStay${tag}`;
    }
  }

  K.roundedBox(body, iron, 0, 0.565, 2.015, 0.72, 0.22, 0.06, { radius: 0.025, segments: 2 }).name = `${name}.grilleRecess`;
  K.roundedBox(body, chrome, 0, 0.565, 2.035, 0.76, 0.024, 0.045, { radius: 0.008, segments: 2 }).name = `${name}.grilleCenterBar`;
  for (let i = -5; i <= 5; i++) {
    K.box(body, chrome, i * 0.062, 0.565, 2.040, 0.014, 0.21, 0.024).name = `${name}.grilleSlat`;
  }

  for (const sx of [-1, 1]) {
    const hl = K.lathe(body, chrome, [
      [0, -0.04], [0.096, -0.04], [0.102, 0.02], [0.090, 0.055], [0, 0.055],
    ], sx * 0.555, 0.655, 1.985, 20);
    hl.rotation.x = pi / 2;
    hl.name = `${name}.headlamp`;
    const lens = K.cyl(body, lampLens, sx * 0.555, 0.655, 2.042, 0.082, 0.014, 20);
    lens.rotation.x = pi / 2;
    lens.name = `${name}.headlampLens`;
    const ind = K.cyl(body, amber, sx * 0.585, 0.505, 2.025, 0.026, 0.018, 12);
    ind.rotation.x = pi / 2;
    ind.name = `${name}.turnIndicator`;
    K.roundedBox(body, chrome, sx * 0.615, 0.655, -2.025, 0.072, 0.165, 0.055, { radius: 0.018, segments: 2 }).name = `${name}.taillampHousing`;
    K.roundedBox(body, ruby, sx * 0.615, 0.655, -2.055, 0.052, 0.135, 0.024, { radius: 0.010, segments: 2 }).name = `${name}.taillampLens`;
  }
  // C1: Full exhaust pipe + silencer box + chassis hanger solidly attached under narrowed chassisPan (x = -0.32, 0 mm gap!).
  const exh = K.cyl(body, chrome, -0.32, 0.235, -1.86, 0.024, 0.66, 12);
  exh.rotation.x = pi / 2;
  exh.name = `${name}.exhaustPipe`;
  const muffler = K.cyl(body, iron, -0.32, 0.235, -1.52, 0.052, 0.34, 12);
  muffler.rotation.x = pi / 2;
  muffler.name = `${name}.exhaustMuffler`;
  K.box(body, iron, -0.32, 0.250, -1.52, 0.04, 0.06, 0.08).name = `${name}.exhaustHanger`;
  markSubtreeNoBake(sprung);

  // ── Pure Mechanical Setters (Door Open 0..1, Wheel Roll, Ackermann Steer, Sprung Suspension D10!)
  const maxDoorAngle = 60 * DEG;
  const setDoorOpen = (u) => {
    assertFinite(u, 'u', 'parkedCar.setDoorOpen');
    const t = clamp(u, 0, 1);
    driverDoor.rotation.y = -t * maxDoorAngle;
  };
  const setRoll = (rad) => {
    assertFinite(rad, 'rad', 'parkedCar.setRoll');
    for (const w of wheels) w.rotation.x = rad;
  };
  const setSteer = (rad) => {
    assertFinite(rad, 'rad', 'parkedCar.setSteer');
    const a = clamp(rad, -0.58, 0.58);
    const L = axleFrontZ - axleRearZ;
    const W = trackHalfX * 2;
    const tanA = Math.tan(a);
    for (const { sx, hub } of frontSteerPivots) {
      if (Math.abs(tanA) < 1e-6) {
        hub.rotation.y = 0;
      } else {
        const denom = L - sx * 0.5 * W * tanA;
        hub.rotation.y = Math.atan((L * tanA) / Math.max(0.35, denom));
      }
    }
    swGroup.rotation.z = -a * 2.2;
  };
  const setSuspension = (pitch = 0, roll = 0, heave = 0) => {
    assertFinite(pitch, 'pitch', 'parkedCar.setSuspension');
    sprung.rotation.order = 'YXZ';
    sprung.rotation.set(clamp(pitch, -0.10, 0.10), 0, clamp(roll, -0.12, 0.12));
    sprung.position.y = wheelR + clamp(heave, -0.05, 0.05);
  };
  setDoorOpen(o.doorOpen ?? 0);
  if (o.roll !== undefined) setRoll(o.roll);
  if (o.steer !== undefined) setSteer(o.steer);

  // ── Named Anchors & Contract Interaction Frames ──────────────────────────
  const driverSeatAnchor = K.anchor(body, `${name}.driverSeat`, 0.36, seatTopY, frontSeatZ);
  const passengerSeatAnchor = K.anchor(body, `${name}.passengerSeat`, -0.36, seatTopY, frontSeatZ);
  const doorHandleLAnchor = gripAnchor(K, driverDoor, `${name}.doorHandleL`, drvHandleLocal[0], drvHandleLocal[1], drvHandleLocal[2], 'handle_grip');
  const doorHandleRAnchor = gripAnchor(K, body, `${name}.doorHandleR`, -(bodyHalfW + 0.024), handleY, handleZ, 'handle_grip');
  const steeringWheelAnchor = gripAnchor(K, swGroup, `${name}.steeringWheel`, 0, 0.178, 0, 'handle_grip');
  const roofAnchor = K.anchor(body, `${name}.roof`, 0, roofTopY, -0.24);

  const solids = [
    solidSpan('lowerBody', -bodyHalfW, bodyHalfW, 0, waistY, -2.14, 2.14),
    solidSpan('greenhouse', -roofHalfW, roofHalfW, waistY, roofTopY, -1.04, 0.62),
  ];
  tagFurniture(g, {
    id: name, kind: 'parked_car', solids, grounded: true,
    ...bodySpec(g, VEHICLE_VARIANTS['streetlamp.parked_car']),
  });
  tagAnchors(g, {
    seat: {
      node: body, at: [0.36, seatTopY, frontSeatZ], y: [0, 1, 0], z: [0, 0, 1],
      height: seatTopY, width: 0.50, depth: 0.46, sitters: 1, legless: false,
      pitch: 0.06, backPitch: 0.18, backHeight: 0.52, armHeight: null,
    },
    hinge: [
      {
        node: body, at: [bodyHalfW - 0.036, 0.36, doorFrontZ],
        x: [0, 0, -1], y: [0, 1, 0], z: [1, 0, 0],
        min: 0, max: maxDoorAngle, width: doorLen, mass: 26, inertia: 7.4, name: 'driverDoor',
      },
    ],
    handle: [
      {
        node: driverDoor, at: drvHandleLocal,
        y: [0, 0, -1], z: [1, 0, 0],
        kind: 'pull', motion: 'pull', arm: 0.775, min: 0, max: maxDoorAngle,
        radius: 0.015, length: 0.135, handPose: 'handle_grip', name: 'doorHandleL',
      },
      {
        node: body, at: [-(bodyHalfW + 0.024), handleY, handleZ],
        y: [0, 0, -1], z: [-1, 0, 0],
        kind: 'pull', motion: 'pull', arm: 0.775, min: 0, max: maxDoorAngle,
        radius: 0.015, length: 0.135, handPose: 'handle_grip', name: 'doorHandleR',
      },
    ],
    grips: [
      makeGripFrame(swGroup, [0, 0.178, 0], { y: [1, 0, 0], z: [0, 0, -1], radius: 0.014, length: 0.12, hands: 2, handPose: 'handle_grip', name: 'steeringWheel' }),
      ...rimGrips(steeringRimLAnchor, steeringRimRAnchor, 0.012),
      barGrip(driverDoor, 'doorHandleL', drvHandleLocal, [0, 0, -1], [0, 1, 0], 0.013, 0.135),
      barGrip(driverDoor, 'doorPullInL', drvPullInLocal, [0, 0, 1], [0, 1, 0], 0.011, 0.115),
    ],
  });

  return expose(
    g,
    { setDoorOpen, setRoll, setSteer, setSuspension },
    {
      driverSeat: driverSeatAnchor, passengerSeat: passengerSeatAnchor,
      doorHandleL: doorHandleLAnchor, doorHandleR: doorHandleRAnchor, doorPullInL: doorPullInLAnchor,
      steeringWheel: steeringWheelAnchor, steeringRimL: steeringRimLAnchor, steeringRimR: steeringRimRAnchor,
      roof: roofAnchor, wheels, sprung,
    },
    { era: [1950, null], length: 4.28, width: 1.66, height: roofTopY, wheelbase: axleFrontZ - axleRearZ, wheelRadius: wheelR, seatY: seatTopY },
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// 6. HORSE CARRIAGE (era: 1830 .. 1915 — Victorian Enclosed Brougham)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * 1840s–Victorian enclosed single-horse brougham carriage with deep lacquered coach
 * cabin, gold-leaf coachline moldings, recessed glazed doors & front window, velvet-tufted
 * interior seat, elevated front coachman's box with brass lanterns, sculpted wrought-iron
 * C-springs, staggered spoked wooden artillery wheels (`R_rear=0.54 m`, `R_front=0.41 m`)
 * flush at `y = 0.000 m`, folding side step, front harness shafts, hinged coach doors
 * (`setDoorOpen(0..1)`), steerable front forecarriage (`setSteer(rad)`), and wheel roll (`setRoll(rad)`).
 */
export function createHorseCarriage(K, parent, opts = {}) {
  const o = assertOpts(opts, 'createHorseCarriage');
  assertHexOptional(o.color, 'color', 'createHorseCarriage');
  const name = uid('HorseCarriage', o.name);
  const g = seat(K.anchor(parent, name), o);

  const lacquer = makeEnamelMaterial(K, o.color || '#282129', 'vehicle.carriage.lacquer', { roughness: 0.24, metalness: 0.26, seed: 149 });
  const trimWood = makeWoodPlankMaterial(K, '#5D3C22', 'vehicle.carriage.wood', { roughness: 0.58, planks: 4, seed: 151 });
  const wheelWood = makeWoodPlankMaterial(K, '#7B502B', 'vehicle.carriage.wheelWood', { roughness: 0.56, planks: 4, seed: 157 });
  const velvet = makeUpholsteryMaterial(K, '#6E2528', 'vehicle.carriage.velvet', { roughness: 0.86, weave: true, seed: 163 });
  const leather = makeUpholsteryMaterial(K, '#3B281E', 'vehicle.carriage.leather', { roughness: 0.62, weave: false, seed: 167 });
  const iron = K.m.castIron;
  const brass = K.m.brass;
  const glass = K.m.clearGlass;
  const lampGlow = K.m.gasGlow;

  // Dimensions: rear wheels R=0.54 m at z=-0.94, front steerable wheels R=0.38 m at z=+1.14 (clears cabin at full lock!).
  const rearR = 0.540;
  const frontR = 0.380;
  const rearZ = -0.940;
  const frontZ = 1.140;
  const trackHalfX = 0.745;
  const cabinHalfW = 0.620;
  const floorY = 0.640;
  const waistY = 1.240;
  const roofY = 2.160;
  const stepY = 0.340;
  const doorFrontZ = 0.260;
  const doorRearZ = -0.440;
  const doorLen = doorFrontZ - doorRearZ; // 0.70 m

  // Shared spoked artillery carriage wheel builder (exact outer radius R -> minY = 0.000 m!).
  function buildCarriageWheel(parentNode, R, spokes, tag) {
    const rimW = 0.044;
    const tireT = 0.014;
    const felloeT = 0.032;
    addXAlignedLathe(K, parentNode, iron, [
      [R - tireT, -rimW / 2], [R, -rimW / 2], [R, rimW / 2],
      [R - tireT, rimW / 2], [R - tireT, -rimW / 2],
    ], `${name}.tire${tag}`, 36);
    addXAlignedLathe(K, parentNode, wheelWood, [
      [R - tireT - felloeT, -rimW * 0.44], [R - tireT + 0.001, -rimW * 0.44],
      [R - tireT + 0.001, rimW * 0.44], [R - tireT - felloeT, rimW * 0.44],
      [R - tireT - felloeT, -rimW * 0.44],
    ], `${name}.felloe${tag}`, 36);
    addXAlignedLathe(K, parentNode, lacquer, [
      [0, -0.075], [0.038, -0.075], [0.062, -0.040], [0.072, 0],
      [0.062, 0.040], [0.038, 0.075], [0, 0.075],
    ], `${name}.hub${tag}`, 18);
    addXAlignedLathe(K, parentNode, brass, [
      [0.036, -0.066], [0.046, -0.066], [0.046, -0.050], [0.036, -0.050], [0.036, -0.066],
    ], `${name}.hubRing${tag}`, 16);
    addXAlignedLathe(K, parentNode, brass, [
      [0.036, 0.050], [0.046, 0.050], [0.046, 0.066], [0.036, 0.066], [0.036, 0.050],
    ], `${name}.hubRingOut${tag}`, 16);
    for (let i = 0; i < spokes; i++) {
      const a = (i / spokes) * tau;
      const r0 = 0.060;
      const r1 = R - tireT - felloeT + 0.005;
      K.rod(parentNode, wheelWood, [0, r0 * sin(a), r0 * cos(a)], [0, r1 * sin(a), r1 * cos(a)], 0.011, 8).name = `${name}.spoke${tag}`;
    }
  }

  // ── Undercarriage Perch, Rear Axle & C-Springs (D10: sprung coach cabin pivots at y=rearR!)
  const sprung = K.dynamic(g, `${name}.sprung`, 0, rearR, 0);
  const body = K.anchor(sprung, `${name}.body`, 0, -rearR, 0);

  const rearAxle = K.cyl(g, iron, 0, rearR, rearZ, 0.024, trackHalfX * 2 + 0.08, 12);
  rearAxle.rotation.z = pi / 2;
  rearAxle.name = `${name}.rearAxle`;
  K.rod(g, iron, [0, rearR + 0.02, rearZ], [0, frontR + 0.14, frontZ], 0.026, 10).name = `${name}.perchBeam`;
  // Rear & front iron cross-bolsters tying perchBeam & axles cleanly to the C-springs (C1: 0 mm gap!).
  K.box(g, iron, 0, frontR + 0.14, frontZ, 1.16, 0.045, 0.06).name = `${name}.frontSpringBolster`;
  K.box(g, iron, 0, rearR + 0.02, rearZ, 1.16, 0.045, 0.06).name = `${name}.rearSpringBolster`;

  // Sculpted wrought-iron C-springs fore & aft solidly tied into bolsters & sprung coach body!
  for (const sx of [-1, 1]) {
    const cx = sx * 0.56;
    const rearC = curve([
      [cx, rearR + 0.02, rearZ],
      [cx, 0.72, rearZ - 0.24],
      [cx, 1.08, rearZ - 0.30],
      [cx, 1.24, rearZ - 0.12],
      [cx, 1.16, rearZ + 0.06],
    ], 16);
    sweep(K, g, iron, rearC, { w: 0.032, t: 0.022, corner: 0.3, segments: 8 }).name = `${name}.rearCSpring`;
    K.rod(body, leather, [cx, 1.16, rearZ + 0.04], [cx, floorY + 0.12, -0.78], 0.016, 8).name = `${name}.rearStrap`;
    const frontC = curve([
      [cx, frontR + 0.14, frontZ],
      [cx, 0.74, frontZ + 0.16],
      [cx, 1.02, frontZ + 0.12],
      [cx, 1.06, frontZ - 0.04],
    ], 14);
    sweep(K, g, iron, frontC, { w: 0.028, t: 0.020, corner: 0.3, segments: 8 }).name = `${name}.frontCSpring`;
    // C1: Leather/iron front suspension hanger connecting frontCSpring tip into driverBox side!
    K.rod(body, leather, [cx, 1.06, frontZ - 0.04], [sx * 0.44, 0.98, 0.84], 0.016, 8).name = `${name}.frontStrap`;
  }

  // Rear wheels (dynamic, unsprung on g).
  const rearWheels = [];
  for (const [sx, tag] of [[1, 'RL'], [-1, 'RR']]) {
    const wg = K.dynamic(g, `${name}.wheel${tag}`, sx * trackHalfX, rearR, rearZ);
    buildCarriageWheel(wg, rearR, 14, tag);
    markSubtreeNoBake(wg);
    rearWheels.push(wg);
  }

  // Steerable front forecarriage (turns together with front axle, front wheels, fifthWheel & harness shafts!).
  const forecarriage = K.dynamic(g, `${name}.forecarriage`, 0, 0, frontZ);
  const frontAxle = K.cyl(forecarriage, iron, 0, frontR, 0, 0.022, trackHalfX * 2 + 0.06, 12);
  frontAxle.rotation.z = pi / 2;
  frontAxle.name = `${name}.frontAxle`;
  // C1: Solid kingpin bolster column connecting frontAxle -> fifthWheel -> perchBeam (0 mm gap!).
  K.cyl(forecarriage, iron, 0, frontR + 0.08, 0, 0.042, 0.18, 12).name = `${name}.kingpinBolster`;
  K.cyl(forecarriage, iron, 0, frontR + 0.10, 0, 0.24, 0.032, 20).name = `${name}.fifthWheel`;
  const frontWheels = [];
  for (const [sx, tag] of [[1, 'FL'], [-1, 'FR']]) {
    const wg = K.dynamic(forecarriage, `${name}.wheel${tag}`, sx * trackHalfX, frontR, 0);
    buildCarriageWheel(wg, frontR, 12, tag);
    markSubtreeNoBake(wg);
    frontWheels.push(wg);
  }
  // Wooden front horse harness shafts + iron futchell brackets solidly mounted on frontAxle (C1: 0 mm gap!).
  const withHorse = o.withHorse !== undefined ? Boolean(o.withHorse) : true;
  for (const sx of [-1, 1]) {
    K.rod(forecarriage, iron, [sx * 0.44, frontR, 0], [sx * 0.44, frontR + 0.065, 0.04], 0.016, 8).name = `${name}.shaftFutchell`;
    const shaftPts = curve([
      [sx * 0.44, frontR + 0.06, 0.04],
      [sx * 0.41, 0.68, 0.46],
      [sx * 0.37, 0.96, 1.00],
      [sx * 0.35, 1.12, 1.68],
    ], 16);
    sweep(K, forecarriage, trimWood, shaftPts, { w: 0.036, t: 0.038, corner: 0.6, segments: 10, cap: 0.010 }).name = `${name}.harnessShaft`;
  }
  K.rod(forecarriage, iron, [-0.42, 0.58, 0.28], [0.42, 0.58, 0.28], 0.014, 8).name = `${name}.whiffletree`;

  // ── Sculpted Watertight Anatomical Victorian Draught Horse with Articulated 4-Segment Legs
  const horseCoat = makeUpholsteryMaterial(K, o.horseColor || '#5B3721', 'vehicle.carriage.horseCoat', { roughness: 0.66, weave: false, seed: 179 });
  const horseMane = makeUpholsteryMaterial(K, '#1C1613', 'vehicle.carriage.horseMane', { roughness: 0.86, weave: false, seed: 181 });
  const horseHoofMat = makeUpholsteryMaterial(K, '#26211E', 'vehicle.carriage.horseHoof', { roughness: 0.46, weave: false, seed: 183 });
  const horseLegs = [];
  let horseRootGrp = null;
  if (withHorse) {
    const hGrp = K.dynamic(forecarriage, `${name}.horse`, 0, 0, 1.56);
    horseRootGrp = hGrp;

    // 1. Continuous lofted anatomical draught-horse torso (broad brisket/chest, prominent withers, saddle hollow,
    //    deep barrel ribcage, tucked flank, rising muscular croup & rounded hindquarters).
    const torsoStations = [
      { z: -0.66, hw: 0.145, yBot: 1.24, yTop: 1.45, ridge: 0.008 }, // buttocks / dock
      { z: -0.54, hw: 0.260, yBot: 1.07, yTop: 1.53, ridge: 0.012 }, // muscular hindquarters
      { z: -0.40, hw: 0.278, yBot: 1.04, yTop: 1.54, ridge: 0.012 }, // croup peak
      { z: -0.24, hw: 0.242, yBot: 1.06, yTop: 1.48, ridge: 0.010 }, // tucked flank / loin
      { z: -0.04, hw: 0.285, yBot: 0.96, yTop: 1.46, ridge: 0.008 }, // deep ribcage barrel & saddle hollow
      { z: 0.18, hw: 0.292, yBot: 0.95, yTop: 1.51, ridge: 0.016 },  // heart-girth rising to withers
      { z: 0.34, hw: 0.275, yBot: 0.98, yTop: 1.56, ridge: 0.022 },  // prominent muscular withers & shoulders
      { z: 0.49, hw: 0.245, yBot: 1.04, yTop: 1.44, ridge: 0.014 },  // broad chest / breast
      { z: 0.60, hw: 0.140, yBot: 1.12, yTop: 1.32, ridge: 0.006 },  // brisket point
    ];
    const sampleTorsoCross = (zTarget) => {
      const zc = clamp(zTarget, torsoStations[0].z, torsoStations[torsoStations.length - 1].z);
      let i0 = 0;
      for (let i = 0; i < torsoStations.length - 1; i++) {
        if (zc >= torsoStations[i].z && zc <= torsoStations[i + 1].z) { i0 = i; break; }
      }
      const a = torsoStations[i0];
      const b = torsoStations[i0 + 1];
      const f = clamp((zc - a.z) / Math.max(1e-6, b.z - a.z), 0, 1);
      return {
        z: zc,
        hw: lerp(a.hw, b.hw, f),
        yBot: lerp(a.yBot, b.yBot, f),
        yTop: lerp(a.yTop, b.yTop, f),
        ridge: lerp(a.ridge, b.ridge, f),
      };
    };
    const torsoSurfacePt = (zTarget, th, outOffset = 0) => {
      const st = sampleTorsoCross(zTarget);
      const cx = cos(th);
      const sy = sin(th);
      const midY = (st.yBot + st.yTop) * 0.5;
      const halfH = (st.yTop - st.yBot) * 0.5;
      const rx = cx * st.hw * (sy > 0 ? lerp(1.0, 0.88, sy * sy) : lerp(1.0, 0.92, sy * sy));
      const crest = sy > 0 ? st.ridge * Math.pow(sy, 3) : 0;
      const y = midY + sy * halfH + crest;
      if (Math.abs(outOffset) < 1e-6) return [rx, y, st.z];
      const dy = y - midY;
      const len = Math.hypot(rx, dy) || 1;
      return [rx + (rx / len) * outOffset, y + (dy / len) * outOffset, st.z];
    };
    loft(K, hGrp, horseCoat, (u, v) => {
      const idx = u * (torsoStations.length - 1);
      const i0 = Math.min(torsoStations.length - 2, Math.floor(idx));
      const f = idx - i0;
      const a = torsoStations[i0];
      const b = torsoStations[i0 + 1];
      const z = lerp(a.z, b.z, f);
      const hw = lerp(a.hw, b.hw, f);
      const yBot = lerp(a.yBot, b.yBot, f);
      const yTop = lerp(a.yTop, b.yTop, f);
      const ridge = lerp(a.ridge, b.ridge, f);
      const th = v * tau;
      const cx = cos(th);
      const sy = sin(th);
      const midY = (yBot + yTop) * 0.5;
      const halfH = (yTop - yBot) * 0.5;
      // Anatomical cross-section: gently flattened dorsal spine, fuller lower barrel, slight muscle contour!
      const rx = cx * hw * (sy > 0 ? lerp(1.0, 0.88, sy * sy) : lerp(1.0, 0.92, sy * sy));
      const crest = sy > 0 ? ridge * Math.pow(sy, 3) : 0;
      const y = midY + sy * halfH + crest;
      return [rx, y, z];
    }, { nu: 26, nv: 28 }).name = `${name}.horseTorso`;

    // 2. Sculpted muscular arched neck (deep crest on top, windpipe hollow below, tapering smoothly to poll).
    const neckStations = [
      { cx: 0, y: 1.28, z: 0.38, rx: 0.175, ry: 0.245, tilt: 0.35 },
      { cx: 0, y: 1.44, z: 0.50, rx: 0.145, ry: 0.205, tilt: 0.55 },
      { cx: 0, y: 1.62, z: 0.61, rx: 0.118, ry: 0.165, tilt: 0.72 },
      { cx: 0, y: 1.77, z: 0.71, rx: 0.095, ry: 0.125, tilt: 0.90 },
      { cx: 0, y: 1.86, z: 0.79, rx: 0.078, ry: 0.095, tilt: 1.05 },
    ];
    loft(K, hGrp, horseCoat, (u, v) => {
      const idx = u * (neckStations.length - 1);
      const i0 = Math.min(neckStations.length - 2, Math.floor(idx));
      const f = idx - i0;
      const a = neckStations[i0];
      const b = neckStations[i0 + 1];
      const cy = lerp(a.y, b.y, f);
      const cz = lerp(a.z, b.z, f);
      const rx = lerp(a.rx, b.rx, f);
      const ry = lerp(a.ry, b.ry, f);
      const tilt = lerp(a.tilt, b.tilt, f);
      const th = v * tau;
      const sx = cos(th);
      const sy = sin(th);
      // Taper top crest slightly narrower than windpipe base for true equine neck musculature!
      const x = sx * rx * (sy > 0 ? lerp(1.0, 0.72, sy) : 1.0);
      const localUp = sy * ry;
      return [x, cy + localUp * cos(tilt), cz - localUp * sin(tilt)];
    }, { nu: 18, nv: 22 }).name = `${name}.horseNeck`;

    // 3. Sculpted equine head (poll, forehead, rounded cheek/jowl, tapered nasal bridge, soft flared muzzle & nostrils!).
    const headGrp = K.anchor(hGrp, `${name}.horseHead`, 0, 1.85, 0.80);
    headGrp.rotation.x = 0.84; // graceful carriage-horse head carriage
    const headStations = [
      { z: -0.05, hw: 0.068, yBot: -0.065, yTop: 0.078 }, // poll/occiput
      { z: 0.06, hw: 0.098, yBot: -0.105, yTop: 0.095 },  // broad forehead & rounded jowl/cheek
      { z: 0.16, hw: 0.086, yBot: -0.092, yTop: 0.080 },  // eye & tapering cheek
      { z: 0.28, hw: 0.060, yBot: -0.056, yTop: 0.058 },  // narrow nasal bridge
      { z: 0.39, hw: 0.064, yBot: -0.058, yTop: 0.056 },  // flared soft muzzle & nostril ridge
      { z: 0.45, hw: 0.044, yBot: -0.040, yTop: 0.036 },  // lips / chin
    ];
    const headSurfacePt = (zTarget, th, outOffset = 0) => {
      const zc = clamp(zTarget, headStations[0].z, headStations[headStations.length - 1].z);
      let i0 = 0;
      for (let i = 0; i < headStations.length - 1; i++) {
        if (zc >= headStations[i].z && zc <= headStations[i + 1].z) { i0 = i; break; }
      }
      const a = headStations[i0];
      const b = headStations[i0 + 1];
      const f = clamp((zc - a.z) / Math.max(1e-6, b.z - a.z), 0, 1);
      const hw = lerp(a.hw, b.hw, f);
      const yBot = lerp(a.yBot, b.yBot, f);
      const yTop = lerp(a.yTop, b.yTop, f);
      const sx = cos(th);
      const sy = sin(th);
      const midY = (yBot + yTop) * 0.5;
      const halfH = (yTop - yBot) * 0.5;
      const x = sx * hw * (sy > 0 ? lerp(1.0, 0.85, sy) : 1.0);
      const y = midY + sy * halfH;
      if (Math.abs(outOffset) < 1e-6) return [x, y, zc];
      const dy = y - midY;
      const len = Math.hypot(x, dy) || 1;
      return [x + (x / len) * outOffset, y + (dy / len) * outOffset, zc];
    };
    loft(K, headGrp, horseCoat, (u, v) => {
      const idx = u * (headStations.length - 1);
      const i0 = Math.min(headStations.length - 2, Math.floor(idx));
      const f = idx - i0;
      const a = headStations[i0];
      const b = headStations[i0 + 1];
      const z = lerp(a.z, b.z, f);
      const hw = lerp(a.hw, b.hw, f);
      const yBot = lerp(a.yBot, b.yBot, f);
      const yTop = lerp(a.yTop, b.yTop, f);
      const th = v * tau;
      const sx = cos(th);
      const sy = sin(th);
      const midY = (yBot + yTop) * 0.5;
      const halfH = (yTop - yBot) * 0.5;
      return [sx * hw * (sy > 0 ? lerp(1.0, 0.85, sy) : 1.0), midY + sy * halfH, z];
    }, { nu: 18, nv: 20 }).name = `${name}.horseHeadMesh`;

    // Sculpted wider cupped leaf-shaped equine ears, glossy dark eyes, nostrils & surface-hugging Victorian bridle!
    for (const sx of [-1, 1]) {
      // Closed 2-manifold cupped leaf ear: wide rounded pinna tapering to alert tip with forward-facing concave concha!
      const earShell = shell(K, headGrp, horseCoat, (u, v) => {
        const s = lerp(-1, 1, v); // -1 medial rim .. +1 lateral rim
        const env = Math.pow(Math.sin(clamp(u * 0.90 + 0.06, 0.04, 0.98) * pi), 0.72);
        const halfW = 0.036 * env * lerp(1.05, 0.42, u) + 0.005 * (1 - u);
        const cupDepth = 0.022 * Math.sin(u * pi) * (1 - s * s);
        const cx = sx * (0.048 + 0.018 * Math.sin(u * pi) - 0.008 * u * u);
        const cy = lerp(0.038, 0.205, u);
        const cz = 0.012 - 0.016 * Math.sin(u * pi) + 0.010 * u;
        const yawEar = sx * 0.36;
        const dx = s * halfW * cos(yawEar) - sx * cupDepth * sin(Math.abs(yawEar));
        const dz = -sx * s * halfW * sin(Math.abs(yawEar)) - cupDepth * cos(yawEar);
        return [cx + dx, cy, cz + dz];
      }, { nu: 12, nv: 10, thickness: 0.008 });
      earShell.name = `${name}.horseEar`;
      K.egg(headGrp, horseMane, sx * 0.088, 0.030, 0.145, 0.014, 0.017, 0.022, 10).name = `${name}.horseEye`;
      K.egg(headGrp, horseMane, sx * 0.048, 0.012, 0.395, 0.014, 0.016, 0.018, 8).name = `${name}.horseNostril`;
      // Leather carriage blinker & brass rosette + curved surface-hugging cheekpiece strap + brass bit ring!
      K.roundedBox(headGrp, leather, sx * 0.102, 0.026, 0.155, 0.012, 0.095, 0.085, { radius: 0.004, segments: 2 }).name = `${name}.bridleBlinker`;
      const rosPt = headSurfacePt(0.048, sx > 0 ? 0.16 * pi : 0.84 * pi, 0.004);
      const rosette = K.cyl(headGrp, brass, rosPt[0], rosPt[1], rosPt[2], 0.016, 0.010, 10);
      rosette.rotation.z = pi / 2;
      rosette.name = `${name}.bridleRosette`;
      const cheekPts = [];
      for (let i = 0; i <= 10; i++) {
        const f = i / 10;
        const cz = lerp(0.030, 0.365, f);
        const thSide = sx > 0 ? lerp(0.22 * pi, -0.06 * pi, f) : lerp(0.78 * pi, 1.06 * pi, f);
        cheekPts.push(headSurfacePt(cz, thSide, 0.005));
      }
      sweep(K, headGrp, leather, cheekPts, { w: 0.014, t: 0.010, corner: 0.4, segments: 6 }).name = `${name}.bridleCheek`;
      const bitRing = K.ring(headGrp, brass, sx * 0.072, -0.020, 0.370, 0.024, 0.005, 12, 6);
      bitRing.rotation.y = pi / 2;
      bitRing.name = `${name}.bitRing`;
    }
    // Curved browband ending cleanly AT the brass rosettes/cheek straps (0 protruding ends!) & full cavesson noseband!
    const browPts = [];
    for (let i = 0; i <= 14; i++) {
      const th = lerp(0.16 * pi, 0.84 * pi, i / 14);
      browPts.push(headSurfacePt(0.048, th, 0.005));
    }
    sweep(K, headGrp, leather, browPts, { w: 0.016, t: 0.011, corner: 0.4, segments: 6 }).name = `${name}.bridleBrowband`;
    const noseUpperPts = [];
    for (let i = 0; i <= 16; i++) {
      const th = lerp(-0.14 * pi, 1.14 * pi, i / 16);
      noseUpperPts.push(headSurfacePt(0.305, th, 0.005));
    }
    sweep(K, headGrp, leather, noseUpperPts, { w: 0.018, t: 0.011, corner: 0.4, segments: 6 }).name = `${name}.bridleNoseband`;
    const noseLowerPts = [];
    for (let i = 0; i <= 12; i++) {
      const th = lerp(0.92 * pi, 2.08 * pi, i / 12);
      noseLowerPts.push(headSurfacePt(0.305, th, 0.005));
    }
    sweep(K, headGrp, leather, noseLowerPts, { w: 0.015, t: 0.010, corner: 0.4, segments: 6 }).name = `${name}.bridleNosebandChin`;
    // Flowing layered mane crest hugging arched neck + forelock tuft!
    const manePts = curve([
      [0, 1.54, 0.30], [0, 1.66, 0.44], [0, 1.79, 0.56], [0, 1.90, 0.69], [0, 1.94, 0.78],
    ], 14);
    sweep(K, hGrp, horseMane, manePts, {
      w: [0.052, 0.064, 0.068, 0.060, 0.042], t: [0.065, 0.095, 0.105, 0.095, 0.065],
      corner: 0.65, segments: 10, cap: 0.016,
    }).name = `${name}.horseMane`;
    // Flowing sculpted S-curved horse tail arching from croup dock!
    const tailPts = curve([
      [0, 1.44, -0.60], [0, 1.38, -0.74], [0, 1.16, -0.82], [0, 0.86, -0.84], [0, 0.60, -0.88],
    ], 16);
    sweep(K, hGrp, horseMane, tailPts, {
      w: [0.068, 0.088, 0.102, 0.092, 0.044], t: [0.072, 0.092, 0.108, 0.096, 0.048],
      corner: 0.85, segments: 10, cap: 0.018,
    }).name = `${name}.horseTail`;

    // 4. Four Articulated 4-Segment Equine Legs (Forelegs: shoulder->knee->fetlock->hoof; Hindlegs: hip->hock->fetlock->hoof!)
    //    Each segment overlaps its parent/child joint sphere cleanly so auditLooseParts = 0 at rest & mid-trot!
    const buildHoof = (hoofPiv, tag) => {
      // Sculpted flared angled wedge draught-horse hoof (coronet at y=0, flat sole at exact y=-0.095 m, angled dorsal wall!)
      const hoofStations = [
        { y: 0.004, rx: 0.046, rz: 0.048, cz: 0.000 },
        { y: -0.042, rx: 0.052, rz: 0.058, cz: 0.010 },
        { y: -0.085, rx: 0.059, rz: 0.068, cz: 0.020 },
        { y: -0.095, rx: 0.058, rz: 0.067, cz: 0.020 },
      ];
      loft(K, hoofPiv, horseHoofMat, (u, v) => {
        const idx = u * (hoofStations.length - 1);
        const i0 = Math.min(hoofStations.length - 2, Math.floor(idx));
        const f = idx - i0;
        const a = hoofStations[i0];
        const b = hoofStations[i0 + 1];
        const th = v * tau;
        return [cos(th) * lerp(a.rx, b.rx, f), lerp(a.y, b.y, f), lerp(a.cz, b.cz, f) + sin(th) * lerp(a.rz, b.rz, f)];
      }, { nu: 8, nv: 16 }).name = `${name}.horseHoof${tag}`;
      // Dark iron horseshoe rim embedded flush along bottom of hoof (minY = -0.095 m exact!).
      const shoe = K.ring(hoofPiv, iron, 0, -0.089, 0.020, 0.054, 0.006, 14, 6);
      shoe.rotation.x = pi / 2;
      shoe.name = `${name}.horseShoe${tag}`;
    };

    const legSpecs = [
      { sx: 1, z: 0.45, rootY: 1.252, L1: 0.555, L2: 0.485, isHind: false, pair: 0, tag: 'FL' },
      { sx: -1, z: 0.45, rootY: 1.252, L1: 0.555, L2: 0.485, isHind: false, pair: 1, tag: 'FR' },
      { sx: 1, z: -0.48, rootY: 1.285, L1: 0.615, L2: 0.495, isHind: true, pair: 1, tag: 'RL' },
      { sx: -1, z: -0.48, rootY: 1.285, L1: 0.615, L2: 0.495, isHind: true, pair: 0, tag: 'RR' },
    ];
    for (const sp of legSpecs) {
      const upperPiv = K.dynamic(hGrp, `${name}.horseUpperPiv${sp.tag}`, sp.sx * (sp.isHind ? 0.162 : 0.156), sp.rootY, sp.z);
      upperPiv.rotation.order = 'ZYX';
      // Muscular shoulder/forearm (foreleg) or thigh/stifle/gaskin (hindleg)!
      if (!sp.isHind) {
        K.egg(upperPiv, horseCoat, 0, -0.09, 0.005, 0.096, 0.165, 0.118, 14).name = `${name}.horseShoulder${sp.tag}`;
        K.cyl(upperPiv, horseCoat, 0, -sp.L1 * 0.53, 0, 0.046, sp.L1 + 0.04, 12, 0.088).name = `${name}.horseForearm${sp.tag}`;
      } else {
        K.egg(upperPiv, horseCoat, 0, -0.11, 0.015, 0.110, 0.195, 0.140, 14).name = `${name}.horseThigh${sp.tag}`;
        K.cyl(upperPiv, horseCoat, 0, -sp.L1 * 0.53, 0, 0.048, sp.L1 + 0.04, 12, 0.102).name = `${name}.horseGaskin${sp.tag}`;
      }
      // Mid joint pivot: knee/carpus (foreleg) or prominent angular hock/tarsus (hindleg)!
      const midPiv = K.dynamic(upperPiv, `${name}.horseMidPiv${sp.tag}`, 0, -sp.L1, 0);
      if (!sp.isHind) {
        K.egg(midPiv, horseCoat, 0, 0, 0.006, 0.044, 0.054, 0.050, 10).name = `${name}.horseKnee${sp.tag}`;
      } else {
        // Distinctive prominent rear point-of-hock!
        K.egg(midPiv, horseCoat, 0, 0.01, -0.018, 0.046, 0.064, 0.060, 10).name = `${name}.horseHock${sp.tag}`;
      }
      // Slender tapered cannon bone down to fetlock!
      K.cyl(midPiv, horseCoat, 0, -sp.L2 * 0.5, 0, 0.029, sp.L2 + 0.05, 12, 0.038).name = `${name}.horseCannon${sp.tag}`;
      // Fetlock & angled sloping pastern + draught-horse feathering tuft!
      const fetlockPiv = K.dynamic(midPiv, `${name}.horseFetlockPiv${sp.tag}`, 0, -sp.L2, 0);
      K.egg(fetlockPiv, horseCoat, 0, 0, -0.004, 0.037, 0.040, 0.042, 10).name = `${name}.horseFetlock${sp.tag}`;
      K.egg(fetlockPiv, horseMane, 0, -0.032, -0.024, 0.030, 0.046, 0.026, 8).name = `${name}.horseFeather${sp.tag}`;
      K.rod(fetlockPiv, horseCoat, [0, 0, 0], [0, -0.125, 0.035], 0.031, 10).name = `${name}.horsePastern${sp.tag}`;
      // Flared angled wedge hoof pivot (counter-rotated so sole sits flat on y = 0.000 m & rolls over toe at push-off!)
      const hoofPiv = K.dynamic(fetlockPiv, `${name}.horseHoofPiv${sp.tag}`, 0, -0.125, 0.035);
      hoofPiv.rotation.order = 'XYZ';
      buildHoof(hoofPiv, sp.tag);
      markSubtreeNoBake(upperPiv);
      horseLegs.push({
        upperPiv, midPiv, fetlockPiv, hoofPiv,
        sx: sp.sx, rootY: sp.rootY, rootZ: sp.z, L1: sp.L1, L2: sp.L2,
        isHind: sp.isHind, pair: sp.pair,
        restDz: sp.isHind ? -0.10 : 0.00,
      });
    }

    // 5. Leather Draught Harness: Padded Collar + Brass Hames, Exact-Contour Saddle Pad & Complete Belly Girth,
    //    Dorsal Crupper, Hindquarters Breeching, Curved Hip Straps, Tugs, Traces & Reins (0% buried in coat!).
    const collarRing = K.ring(hGrp, leather, 0, 1.34, 0.45, 0.252, 0.050, 20, 10);
    collarRing.rotation.x = 0.48;
    collarRing.name = `${name}.horseCollar`;
    const hamesRing = K.ring(hGrp, brass, 0, 1.35, 0.46, 0.264, 0.011, 20, 8);
    hamesRing.rotation.x = 0.48;
    hamesRing.name = `${name}.horseHames`;
    // Upper padded harness saddle sitting cleanly proud (+5 mm) atop exact outer lofted ribcage contour at z = 0.04!
    const saddlePadPts = [];
    for (let i = 0; i <= 20; i++) {
      const th = lerp(-0.10 * pi, 1.10 * pi, i / 20);
      saddlePadPts.push(torsoSurfacePt(0.04, th, 0.006));
    }
    sweep(K, hGrp, leather, saddlePadPts, { w: 0.072, t: 0.020, corner: 0.45, segments: 8 }).name = `${name}.horseSaddlePad`;
    // Complete closed belly girth cinching cleanly all the way underneath the horse's barrel (overlapping pad sides!).
    const girthPts = [];
    for (let i = 0; i <= 20; i++) {
      const th = lerp(0.94 * pi, 2.06 * pi, i / 20);
      girthPts.push(torsoSurfacePt(0.04, th, 0.006));
    }
    sweep(K, hGrp, leather, girthPts, { w: 0.044, t: 0.016, corner: 0.4, segments: 8 }).name = `${name}.horseBellyGirth`;
    // Dorsal crupper back strap hugging the exact spine from saddle pad (z=0.04) over loin & croup to tail dock (-0.64)!
    const crupperPts = [];
    for (let i = 0; i <= 16; i++) {
      const cz = lerp(0.04, -0.635, i / 16);
      crupperPts.push(torsoSurfacePt(cz, pi / 2, 0.006));
    }
    sweep(K, hGrp, leather, crupperPts, { w: 0.030, t: 0.016, corner: 0.4, segments: 6 }).name = `${name}.horseCrupper`;
    // Smooth C2 breeching rump strap wrapping cleanly around buttocks & clear of moving thighs, curving onto wooden carriage shafts!
    const breechCtrl = [
      [-0.358, 1.070, -0.16], // anchored solidly onto right carriage shaft!
      [-0.295, 1.210, -0.28],
      [-0.318, 1.265, -0.46],
      [-0.328, 1.290, -0.60],
      [0.000, 1.310, -0.720], // smooth crest wrapping behind buttocks below tail dock, clear of hind thighs!
      [0.328, 1.290, -0.60],
      [0.318, 1.265, -0.46],
      [0.295, 1.210, -0.28],
      [0.358, 1.070, -0.16],  // anchored solidly onto left carriage shaft!
    ];
    sweep(K, hGrp, leather, curve(breechCtrl, 26), { w: 0.022, t: 0.038, corner: 0.4, segments: 8 }).name = `${name}.horseBreeching`;
    for (const sx of [-1, 1]) {
      // Leather breeching-staple loop cinching breeching holdback cleanly onto wooden shaft!
      const bLoop = K.ring(hGrp, leather, sx * 0.358, 1.070, -0.16, 0.024, 0.008, 12, 6);
      bLoop.name = `${name}.breechingShaftLoop`;
      // Curved hip straps draping smoothly over the croup coat from crupper straight down to the breeching strap (<= 2 mm gap!).
      const hipStrapPts = [];
      for (let i = 0; i <= 10; i++) {
        const f = i / 10;
        const th = sx > 0 ? lerp(pi * 0.5, 0.02, f) : lerp(pi * 0.5, pi - 0.02, f);
        hipStrapPts.push(torsoSurfacePt(-0.44, th, 0.008));
      }
      hipStrapPts.push([sx * 0.320, 1.262, -0.44]);
      sweep(K, hGrp, leather, hipStrapPts, { w: 0.024, t: 0.014, corner: 0.4, segments: 6 }).name = `${name}.horseHipStrap`;
      const tugAnchor = torsoSurfacePt(0.04, sx > 0 ? 0.0 : pi, 0.006);
      K.rod(hGrp, leather, tugAnchor, [sx * 0.35, 1.11, 0.04], 0.018, 8).name = `${name}.harnessTug`;
      K.rod(hGrp, leather, [sx * 0.27, 1.26, 0.42], [sx * 0.36, 0.58, -1.28], 0.012, 8).name = `${name}.harnessTrace`;
      const reinPts = curve([
        [sx * 0.072, 1.59, 1.06],
        [sx * 0.16, 1.54, 0.46],
        [sx * 0.18, 1.58, -0.50],
        [sx * 0.16, 1.78, -1.50],
      ], 16);
      sweep(K, hGrp, leather, reinPts, { w: 0.012, t: 0.008, corner: 0.4, segments: 6 }).name = `${name}.horseRein${sx > 0 ? 'L' : 'R'}`;
    }
  }
  markSubtreeNoBake(forecarriage);

  // ── Enclosed Lacquered Brougham Coach Cabin (Inside Sprung Body!) ────────
  K.roundedBox(body, trimWood, 0, floorY, -0.24, cabinHalfW * 2, 0.06, 1.36, { radius: 0.012, segments: 2 }).name = `${name}.cabinFloor`;
  K.roundedBox(body, lacquer, 0, (floorY + roofY) * 0.5, -0.90, cabinHalfW * 2, roofY - floorY, 0.08, { radius: 0.020, segments: 2 }).name = `${name}.rearWall`;
  K.roundedBox(body, lacquer, 0, (floorY + waistY) * 0.5, 0.44, cabinHalfW * 2, waistY - floorY, 0.07, { radius: 0.015, segments: 2 }).name = `${name}.frontLowerWall`;
  for (const sx of [-1, 1]) {
    K.box(body, lacquer, sx * (cabinHalfW - 0.06), (waistY + roofY) * 0.5, 0.44, 0.12, roofY - waistY, 0.07).name = `${name}.frontPillar`;
    K.roundedBox(body, lacquer, sx * (cabinHalfW - 0.035), (floorY + roofY) * 0.5, -0.67, 0.07, roofY - floorY, 0.48, { radius: 0.012, segments: 2 }).name = `${name}.rearQuarterPanel`;
    K.roundedBox(body, lacquer, sx * (cabinHalfW - 0.035), (floorY + roofY) * 0.5, 0.35, 0.07, roofY - floorY, 0.20, { radius: 0.012, segments: 2 }).name = `${name}.frontJamb`;
    K.box(body, brass, sx * (cabinHalfW + 0.004), waistY, -0.67, 0.010, 0.022, 0.48).name = `${name}.coachlineRear`;
    K.box(body, brass, sx * (cabinHalfW + 0.004), waistY, 0.35, 0.010, 0.022, 0.20).name = `${name}.coachlineFront`;
    K.rod(body, brass, [sx * (cabinHalfW + 0.028), 1.12, doorRearZ - 0.04], [sx * (cabinHalfW + 0.028), 1.48, doorRearZ - 0.04], 0.011, 8).name = `${name}.grabRail`;
    for (const gy of [1.12, 1.48]) {
      K.rod(body, brass, [sx * cabinHalfW, gy, doorRearZ - 0.04], [sx * (cabinHalfW + 0.028), gy, doorRearZ - 0.04], 0.009, 6).name = `${name}.grabBracket`;
    }
    K.roundedBox(body, iron, sx * (cabinHalfW + 0.16), stepY, -0.09, 0.24, 0.028, 0.36, { radius: 0.005, segments: 2 }).name = `${name}.boardStep`;
    for (const dz of [-0.15, 0.15]) {
      K.rod(body, iron, [sx * (cabinHalfW - 0.04), floorY - 0.02, -0.09 + dz], [sx * (cabinHalfW + 0.14), stepY, -0.09 + dz], 0.011, 8).name = `${name}.stepHanger`;
    }
  }
  K.box(body, lacquer, 0, roofY - 0.08, 0.44, cabinHalfW * 2, 0.16, 0.07).name = `${name}.frontHeader`;
  const frontGlass = K.box(body, glass, 0, (waistY + roofY - 0.14) * 0.5, 0.44, cabinHalfW * 2 - 0.22, roofY - waistY - 0.12, 0.010);
  frontGlass.name = `${name}.frontGlass`;
  frontGlass.userData.nxNoOcclude = true;
  frontGlass.userData.nxNoShadow = true;

  const coachRoof = cushion(K, body, lacquer, [0, roofY - 0.02, -0.23], [cabinHalfW * 2 + 0.08, 0.078, 1.44], {
    radius: 0.032, crown: 0.042, detail: 1,
  });
  coachRoof.name = `${name}.coachRoof`;

  const passSeatY = floorY + 0.420; // 1.060 m above ground (0.42 m above cabin floor)
  cushion(K, body, velvet, [0, passSeatY - 0.11, -0.60], [cabinHalfW * 2 - 0.16, 0.12, 0.46], {
    radius: 0.034, crown: 0.012, tuft: { nx: 4, nz: 1, depth: 0.008 }, detail: 1,
  }).name = `${name}.passengerBench`;
  cushion(K, body, velvet, [0, passSeatY + 0.00, -0.82], [cabinHalfW * 2 - 0.16, 0.54, 0.11], {
    radius: 0.032, crown: 0.010, tuft: { nx: 4, nz: 2, depth: 0.008 }, detail: 1,
  }).name = `${name}.passengerBack`;
  K.boxOn(body, trimWood, 0, floorY, -0.62, cabinHalfW * 2 - 0.18, passSeatY - floorY - 0.10, 0.44).name = `${name}.seatPedestal`;

  // ── Hinged Coach Doors (+X & -X, Articulated via setDoorOpen(0..1)) ──────
  const coachDoors = [];
  let doorHandleLNode = null;
  let doorHandleRNode = null;
  let doorPullInLNode = null;
  const handleYLocal = waistY - 0.06 - floorY;
  for (const [sx, tag] of [[1, 'L'], [-1, 'R']]) {
    const hingeNode = K.dynamic(body, `${name}.door${tag}`, sx * (cabinHalfW - 0.035), floorY, doorFrontZ);
    K.roundedBox(hingeNode, lacquer, 0, (waistY - floorY) * 0.5, -doorLen * 0.5, 0.068, waistY - floorY, doorLen, { radius: 0.010, segments: 2 }).name = `${name}.doorPanel${tag}`;
    K.box(hingeNode, brass, sx * 0.038, waistY - floorY, -doorLen * 0.5, 0.010, 0.022, doorLen - 0.02).name = `${name}.doorCoachline${tag}`;
    K.box(hingeNode, velvet, -sx * 0.034, (waistY - floorY) * 0.5, -doorLen * 0.5, 0.016, waistY - floorY - 0.08, doorLen - 0.08).name = `${name}.doorCard${tag}`;
    K.box(hingeNode, lacquer, 0, (waistY + roofY) * 0.5 - floorY, -0.04, 0.056, roofY - waistY - 0.04, 0.07).name = `${name}.doorStileF${tag}`;
    K.box(hingeNode, lacquer, 0, (waistY + roofY) * 0.5 - floorY, -doorLen + 0.04, 0.056, roofY - waistY - 0.04, 0.07).name = `${name}.doorStileR${tag}`;
    K.box(hingeNode, lacquer, 0, roofY - floorY - 0.05, -doorLen * 0.5, 0.056, 0.08, doorLen).name = `${name}.doorTopRail${tag}`;
    const dGlass = K.box(hingeNode, glass, 0, (waistY + roofY - 0.06) * 0.5 - floorY, -doorLen * 0.5, 0.008, roofY - waistY - 0.12, doorLen - 0.12);
    dGlass.name = `${name}.doorGlass${tag}`;
    dGlass.userData.nxNoOcclude = true;
    dGlass.userData.nxNoShadow = true;
    const hLocal = [sx * 0.056, handleYLocal, -doorLen + 0.12];
    K.rod(hingeNode, brass, [sx * 0.030, hLocal[1], hLocal[2]], hLocal, 0.009, 8).name = `${name}.handleStem${tag}`;
    K.rod(hingeNode, brass, hLocal, [hLocal[0], hLocal[1] - 0.095, hLocal[2]], 0.011, 8).name = `${name}.handleGrip${tag}`;
    const anchor = gripAnchor(K, hingeNode, `${name}.doorHandle${tag}`, hLocal[0], hLocal[1] - 0.045, hLocal[2], 'handle_grip');
    if (sx > 0) {
      doorHandleLNode = anchor;
      // Visible brass interior coach door pull bar inboard of doorCardL!
      const pullInLoc = [-0.068, handleYLocal - 0.04, -doorLen * 0.34];
      K.roundedBox(hingeNode, brass, pullInLoc[0], pullInLoc[1], pullInLoc[2], 0.018, 0.020, 0.135, { radius: 0.005, segments: 2 }).name = `${name}.doorPullMeshL`;
      for (const dz of [-0.052, 0.052]) {
        K.box(hingeNode, brass, pullInLoc[0] + 0.018, pullInLoc[1], pullInLoc[2] + dz, 0.036, 0.018, 0.018).name = `${name}.doorPullPostL`;
      }
      doorPullInLNode = gripAnchor(K, hingeNode, `${name}.doorPullInL`, pullInLoc[0], pullInLoc[1], pullInLoc[2], 'handle_grip');
    } else {
      doorHandleRNode = anchor;
    }
    coachDoors.push({ sx, node: hingeNode, handleLocal: [hLocal[0], hLocal[1] - 0.045, hLocal[2]] });
  }

  // ── Elevated Coachman's Front Box Seat & Twin Brass Coach Lanterns (C1: solidly joined to cabin!)
  const driverSeatY = 1.560;
  K.roundedBox(body, lacquer, 0, 1.16, 0.69, 0.96, 0.58, 0.54, { radius: 0.020, segments: 2 }).name = `${name}.driverBox`;
  cushion(K, body, leather, [0, driverSeatY - 0.13, 0.74], [0.92, 0.13, 0.42], { radius: 0.028, crown: 0.012, detail: 1 }).name = `${name}.driverCushion`;
  K.roundedBox(body, leather, 0, 1.36, 1.37, 0.94, 0.46, 0.045, { radius: 0.010, segments: 2 }).name = `${name}.splashboard`;
  K.roundedBox(body, trimWood, 0, 1.14, 1.15, 0.92, 0.045, 0.48, { radius: 0.006, segments: 2 }).name = `${name}.footboard`;
  for (const sx of [-1, 1]) {
    const lx = sx * 0.62;
    const ly = 1.58;
    const lz = 0.74;
    K.rod(body, brass, [sx * 0.46, 1.42, lz], [lx, ly - 0.10, lz], 0.011, 8).name = `${name}.lanternArm`;
    K.cyl(body, brass, lx, ly - 0.12, lz, 0.032, 0.08, 10, 0.052).name = `${name}.lanternTail`;
    K.box(body, brass, lx, ly, lz, 0.11, 0.16, 0.11).name = `${name}.lanternFrame`;
    K.box(body, lampGlow, lx, ly, lz + 0.056, 0.082, 0.12, 0.012).name = `${name}.lanternLens`;
    K.lathe(body, brass, [[0, 0.08], [0.068, 0.08], [0.052, 0.125], [0.024, 0.165], [0, 0.185]], lx, ly, lz, 12).name = `${name}.lanternCap`;
  }
  markSubtreeNoBake(sprung);

  // ── Pure Mechanical Setters ──────────────────────────────────────────────
  const maxDoorAngle = 98 * DEG;
  const setDoorOpen = (u) => {
    assertFinite(u, 'u', 'horseCarriage.setDoorOpen');
    const t = clamp(u, 0, 1);
    for (const { sx, node } of coachDoors) {
      node.rotation.y = -sx * t * maxDoorAngle;
    }
  };
  const setSteer = (rad) => {
    assertFinite(rad, 'rad', 'horseCarriage.setSteer');
    forecarriage.rotation.y = clamp(rad, -0.52, 0.52);
  };
  // Articulated 2-beat collected working diagonal trot IK (FL+RR paired, FR+RL paired):
  //   - Realistic collected working trot stride 1.84 m (~1.52 Hz at 2.8 m/s, 42.5% stance -> 0.782 m stance span)
  //     with 1.08 m front-to-hind hoof spacing -> 0.0 mm ipsilateral leg overlap across 100% of stride!
  //   - Inverted-pendulum body vault: straight anatomical front knees (<= 16 deg standing, <= 20 deg mid-stance!).
  //   - Smooth stateless stopSettle (0..1) steps each diagonal pair cleanly into square standing (0 1-frame drops/jumps!).
  //   - Exact curved-path lateral arc compensation (curvature + dSteerDs) keeps planted hooves locked on bends!
  const setHorseGait = (travelDistM = 0, speed = 0, gaitOpts = null) => {
    assertFinite(travelDistM, 'travelDistM', 'horseCarriage.setHorseGait');
    if (!horseRootGrp || horseLegs.length === 0) return;
    const strideLen = 1.84; // collected working trot (~1.52 Hz at 2.8 m/s)
    const stanceFrac = 0.425; // 42.5% stance -> 0.782 m stance span, brief authentic suspension, 0% front-vs-hind overlap!
    const stanceSpan = strideLen * stanceFrac; // 0.782 m
    const stanceHalf = stanceSpan * 0.5; // 0.391 m
    const s = Math.max(0, travelDistM);
    const stopSettle = clamp(gaitOpts?.stopSettle ?? 0, 0, 1);
    const curvature = Number.isFinite(gaitOpts?.curvature) ? gaitOpts.curvature : 0;
    const yawNow = Number.isFinite(gaitOpts?.yaw) ? gaitOpts.yaw : 0;
    const yawAt = typeof gaitOpts?.yawAt === 'function' ? gaitOpts.yawAt : null;
    const steer = Number.isFinite(gaitOpts?.steer) ? gaitOpts.steer : 0;
    const steerAt = typeof gaitOpts?.steerAt === 'function' ? gaitOpts.steerAt : null;
    const dSteerDs = Number.isFinite(gaitOpts?.dSteerDs) ? gaitOpts.dSteerDs : 0;
    const minJerkLocal = (x) => { const c = clamp(x, 0, 1); return c * c * c * (10 + c * (-15 + 6 * c)); };
    const cosEaseLocal = (x) => { const c = clamp(x, 0, 1); return 0.5 - 0.5 * cos(pi * c); };
    const settleEnv = 1 - cosEaseLocal(stopSettle);

    // Inverted-pendulum trot vault: straight supporting front knees at mid-stance (-4 mm drop),
    // dipping smoothly to -44 mm at touchdown/push-off extremes so limbs reach comfortably without overextension!
    const startEnv = minJerkLocal(clamp(s / 0.28, 0, 1));
    let bodyY = 0;
    if (s > 1e-5) {
      if (s <= stanceHalf) {
        bodyY = -0.046 * minJerkLocal(s / stanceHalf);
      } else {
        const uCycle = (((s - stanceHalf) / strideLen) % 1 + 1) % 1;
        const loadWave = sin(tau * (uCycle - stanceFrac * 0.5)) ** 2; // 0 at mid-stance, 1 at extremes!
        bodyY = -(0.004 + 0.044 * loadWave) * startEnv;
      }
      bodyY *= settleEnv;
    }
    // True spring-mass equine trot trunk oscillation: lowest at mid-stance (-38 mm) under peak limb load,
    // highest around push-off / suspension (-14 mm), while limb roots compensate cleanly so knee angles stay straight!
    let trunkY = 0;
    if (s > 1e-5) {
      const uT = (s - stanceHalf) / strideLen;
      const wave = -0.026 - 0.012 * cos(2 * tau * (uT - stanceFrac * 0.5));
      trunkY = wave * minJerkLocal(clamp(s / stanceHalf, 0, 1)) * settleEnv;
    }
    horseRootGrp.position.y = trunkY;

    for (const leg of horseLegs) {
      let zOff = 0;
      let yLift = 0;
      let thH = 0;
      let thP = 0;

      if (s > 1e-5) {
        if (s <= stanceHalf) {
          // Clean planted starting half-step: Pair 0 stays pinned at world s=0 (dz/ds = -1.0!),
          // Pair 1 lifts steeply off y=0 FIRST while pinned at world s=0, swings forward, and lands at +stanceHalf!
          const uStart = s / stanceHalf;
          if (leg.pair === 0) {
            zOff = -s;
            yLift = 0;
            const rollU = clamp((uStart - 0.32) / 0.68, 0, 1);
            const rollS = rollU * rollU * (3 - 2 * rollU);
            thH = 0.60 * rollS;
            thP = 0.50 * rollS;
          } else {
            const uz = clamp((uStart - 0.08) / 0.84, 0, 1);
            const sMJ = minJerkLocal(uz);
            zOff = lerp(-s, stanceHalf, sMJ);
            yLift = 0.110 * Math.pow(sin(pi * uStart), 0.55);
            thP = lerp(0.16, -0.16, uStart) * sin(pi * uStart);
            thH = 0.10 * sin(pi * uStart);
          }
        } else {
          // Full collected working trot: Pair 1 starts stance at s = stanceHalf (p = 0), Pair 0 starts 0.5 cycles later!
          const phaseOffset = leg.pair === 1 ? 0 : 0.5;
          const p = (((s - stanceHalf) / strideLen + phaseOffset) % 1 + 1) % 1;
          if (p <= stanceFrac) {
            zOff = stanceHalf - p * strideLen;
            yLift = 0;
            const uSt = p / stanceFrac;
            if (uSt < 0.25) {
              const wTd = 1 - uSt / 0.25;
              thP = -0.18 * wTd * wTd;
              thH = 0;
            } else if (uSt > 0.52) {
              const uPo = (uSt - 0.52) / 0.48;
              const sPo = uPo * uPo * (3 - 2 * uPo);
              thH = 0.62 * sPo;
              thP = 0.52 * sPo;
            }
          } else {
            const uSw = (p - stanceFrac) / (1 - stanceFrac);
            const uz = clamp((uSw - 0.06) / 0.88, 0, 1);
            const sMJ = minJerkLocal(uz);
            zOff = lerp(-stanceHalf, stanceHalf, sMJ);
            yLift = 0.118 * Math.pow(sin(pi * uSw), 0.55);
            const wOut = Math.pow(1 - uSw, 2.2);
            const wIn = Math.pow(uSw, 2.2);
            thH = Math.max(0, 0.62 * wOut + 0.12 * sin(pi * uSw) * (1 - wIn));
            thP = 0.52 * wOut - 0.18 * wIn + 0.16 * sin(pi * uSw) * (1 - wIn);
          }
        }
      }

      // Smooth stop-settle (0..1 over ~1.30 s, ~0.65 s per pair): lower any raised hoof smoothly & step each diagonal pair to square standing!
      if (stopSettle > 1e-5) {
        const zRaw = zOff;
        const yRaw = yLift;
        if (leg.pair === 0) {
          const w0 = cosEaseLocal(clamp(stopSettle / 0.50, 0, 1));
          zOff = lerp(zRaw, 0, w0);
          const stepArc = Math.abs(zRaw) > 0.03 ? 0.042 * (sin(pi * w0) ** 2) : 0;
          yLift = lerp(yRaw, 0, w0) + stepArc;
          thH = lerp(thH, 0, w0);
          thP = lerp(thP, 0, w0);
        } else {
          // If pair 1 was airborne at halt, set it down gently during [0..0.35], then step square during [0.50..1.00]!
          const wLand = cosEaseLocal(clamp(stopSettle / 0.35, 0, 1));
          const w1 = cosEaseLocal(clamp((stopSettle - 0.50) / 0.50, 0, 1));
          zOff = lerp(zRaw, 0, w1);
          const yLanded = lerp(yRaw, 0, wLand);
          const stepArc = Math.abs(zRaw) > 0.03 ? 0.042 * (sin(pi * w1) ** 2) : 0;
          yLift = lerp(yLanded, 0, w1) + stepArc;
          thH = lerp(thH, 0, Math.max(wLand * (yRaw > 0.005 ? 1 : 0), w1));
          thP = lerp(thP, 0, Math.max(wLand * (yRaw > 0.005 ? 1 : 0), w1));
        }
        if (stopSettle >= 0.999) { zOff = 0; yLift = 0; thH = 0; thP = 0; }
      }

      // Subtle physiological scapula/pelvis fore-aft glide + vertical spring decoupling so limbs keep exact straight-knee path!
      const rootZShift = clamp(zOff * 0.16, -0.068, 0.068);
      leg.upperPiv.position.z = leg.rootZ + rootZShift;
      leg.upperPiv.position.y = leg.rootY + bodyY - trunkY;

      // Exact reverse-hoof & reverse-pastern kinematics so planted toe/sole stays pinned at y = 0.000 m & dz/ds = -1.0000!
      // Outer/inner turn radius factor cancels lateral track speed difference on bends!
      const zOffTrack = zOff * (1 - leg.sx * 0.16 * curvature * settleEnv);
      const zToeTarget = leg.restDz + 0.122 + zOffTrack;
      const toeYRot = -0.095 * cos(thH) - 0.087 * sin(thH);
      const toeZRot = -0.095 * sin(thH) + 0.087 * cos(thH);
      const hoofYTarget = yLift - toeYRot;
      const hoofZTarget = zToeTarget - toeZRot;

      const pasYRot = -0.125 * cos(thP) - 0.035 * sin(thP);
      const pasZRot = -0.125 * sin(thP) + 0.035 * cos(thP);
      const fetlockYTarget = hoofYTarget - pasYRot;
      const fetlockZTarget = hoofZTarget - pasZRot;

      // Exact curved-path lateral arc compensation cancelling exact integrated carriage yaw (-zCarr * dYaw),
      // exact integrated forecarriage steer (-zKingpin * dSteer) & forecarriage steer axis projection (-sin(steer) * zOff)!
      const zKingpin = 1.56 + leg.rootZ + leg.restDz + 0.122;
      const zCarr = frontZ + zKingpin;
      const sRef = Math.max(0, s + zOff);
      const yawDeltaTerm = yawAt
        ? -zCarr * (yawNow - yawAt(sRef))
        : zCarr * curvature * zOff;
      const steerDeltaTerm = steerAt
        ? -zKingpin * (steer - steerAt(sRef))
        : zKingpin * dSteerDs * zOff;
      const xOff = (yawDeltaTerm + steerDeltaTerm - sin(steer) * zOff) * settleEnv;
      const effLen = Math.max(0.55, leg.rootY + bodyY - hoofYTarget);
      const rz = Math.asin(clamp(xOff / effLen, -0.18, 0.18));
      const cosRz = cos(rz);

      // Exact 2-link analytical planar IK from shoulder/hip pivot to fetlock target (compensated for slight lateral tilt cosRz)!
      const dz = fetlockZTarget - rootZShift;
      const dy = (fetlockYTarget - (leg.rootY + bodyY)) / Math.max(0.95, cosRz);
      const maxReach = leg.L1 + leg.L2 - 0.003;
      const d = clamp(Math.hypot(dz, dy), 0.22, maxReach);
      const phi = Math.atan2(-dz, -dy);
      const cosAlpha = clamp((leg.L1 * leg.L1 + d * d - leg.L2 * leg.L2) / (2 * leg.L1 * d), -1, 1);
      const alpha = Math.acos(cosAlpha);
      const cosBeta = clamp((leg.L1 * leg.L1 + leg.L2 * leg.L2 - d * d) / (2 * leg.L1 * leg.L2), -1, 1);
      const bend = pi - Math.acos(cosBeta);

      // Foreleg knee bends FORWARD (+Z); hindleg hock bends BACKWARD (-Z)!
      const a1 = leg.isHind ? (phi + alpha) : (phi - alpha);
      const a2 = leg.isHind ? -bend : bend;

      leg.upperPiv.rotation.set(a1, 0, rz);
      leg.midPiv.rotation.x = a2;
      leg.fetlockPiv.rotation.x = thP - (a1 + a2);
      leg.hoofPiv.rotation.set(thH - thP, 0, -rz);
    }
  };
  setHorseGait(0, 0);
  const setRoll = (rad) => {
    assertFinite(rad, 'rad', 'horseCarriage.setRoll');
    for (const w of rearWheels) w.rotation.x = rad;
    const frontRad = rad * (rearR / frontR);
    for (const w of frontWheels) w.rotation.x = frontRad;
  };
  const setSuspension = (pitch = 0, roll = 0, heave = 0) => {
    assertFinite(pitch, 'pitch', 'horseCarriage.setSuspension');
    sprung.rotation.order = 'YXZ';
    sprung.rotation.set(clamp(pitch, -0.10, 0.10), 0, clamp(roll, -0.12, 0.12));
    sprung.position.y = rearR + clamp(heave, -0.05, 0.05);
  };
  setDoorOpen(o.doorOpen ?? 0);
  if (o.steer !== undefined) setSteer(o.steer);
  if (o.roll !== undefined) setRoll(o.roll);

  // ── Anchors & Physical Tagging ───────────────────────────────────────────
  const passengerSeatAnchor = K.anchor(body, `${name}.passengerSeat`, 0, passSeatY, -0.58);
  const driverSeatAnchor = K.anchor(body, `${name}.driverSeat`, 0, driverSeatY, 0.74);
  const stepAnchor = K.anchor(body, `${name}.step`, cabinHalfW + 0.11, stepY + 0.014, -0.09);
  const grabRailAnchor = gripAnchor(K, body, `${name}.grabRail`, cabinHalfW + 0.028, 1.30, doorRearZ - 0.04, 'handle_grip');
  const reinLAnchor = gripAnchor(K, body, `${name}.reinL`, 0.16, 1.78, 1.20, 'handle_grip');
  const reinRAnchor = gripAnchor(K, body, `${name}.reinR`, -0.16, 1.78, 1.20, 'handle_grip');

  const solids = [
    solidSpan('cabin', -cabinHalfW, cabinHalfW, floorY, roofY, -0.94, 0.48),
    solidSpan('driverBox', -0.48, 0.48, 0.88, driverSeatY, 0.48, 1.16),
  ];
  tagFurniture(g, {
    id: name, kind: 'horse_carriage', solids, grounded: true,
    ...bodySpec(g, VEHICLE_VARIANTS['streetlamp.horse_carriage']),
  });
  tagAnchors(g, {
    seat: {
      node: body, at: [0, passSeatY, -0.58], y: [0, 1, 0], z: [0, 0, 1],
      height: passSeatY, width: 1.02, depth: 0.46, sitters: 2, legless: false,
      pitch: 0.04, backPitch: 0.08, backHeight: 0.54, armHeight: null,
    },
    hinge: [
      {
        node: body, at: [cabinHalfW - 0.035, floorY, doorFrontZ],
        x: [0, 0, -1], y: [0, 1, 0], z: [1, 0, 0],
        min: 0, max: maxDoorAngle, width: doorLen, mass: 22, inertia: 4.5, name: 'doorL',
      },
    ],
    handle: [
      {
        node: coachDoors[0].node, at: coachDoors[0].handleLocal,
        y: [0, -1, 0], z: [1, 0, 0],
        kind: 'lever', motion: 'pull', arm: 0.58, min: 0, max: maxDoorAngle,
        radius: 0.013, length: 0.10, handPose: 'handle_grip', name: 'doorHandleL',
      },
    ],
    grips: [
      barGrip(grabRailAnchor, 'grabRail', [0, 0, 0], [0, 1, 0], [0.4, 0, -1], 0.011, 0.34, 'support'),
      barGrip(doorHandleLNode, 'doorHandleL', [0, 0, 0], [0, 1, 0], [0.6, 0, 1], 0.011, 0.095),
      barGrip(doorPullInLNode, 'doorPullInL', [0, 0, 0], [0, 0, 1], [0, 1, 0], 0.010, 0.135),
      // Follow the ends of the leather straps with the forecarriage as it turns.
      ...(horseRootGrp ? [-1, 1].map(s => makeGripFrame(horseRootGrp, [0.16 * s, 1.78, -1.50], {
        y: [-s, 0, 0], z: [0, -0.20, 1], radius: 0.004, length: 0.012,
        handPose: 'key_pinch', name: s < 0 ? 'reinR' : 'reinL',
      })) : []),
    ],
    rest: [
      { node: body, at: [cabinHalfW + 0.11, stepY + 0.014, -0.09], y: [0, 1, 0], z: [1, 0, 0], kind: 'foot', width: 0.34, depth: 0.24, name: 'step' },
    ],
  });

  return expose(
    g,
    { setDoorOpen, setSteer, setRoll, setSuspension, setHorseGait },
    {
      passengerSeat: passengerSeatAnchor, driverSeat: driverSeatAnchor,
      doorHandleL: doorHandleLNode, doorHandleR: doorHandleRNode, doorPullInL: doorPullInLNode,
      step: stepAnchor, grabRail: grabRailAnchor, reinL: reinLAnchor, reinR: reinRAnchor,
      wheels: [...rearWheels, ...frontWheels], sprung,
    },
    { era: [1830, 1915], wheelbase: frontZ - rearZ, wheelRadius: rearR, frontWheelRadius: frontR, seatY: passSeatY, driverSeatY, stepY, withHorse },
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// 7. MOTOR SCOOTER (era: 1946 .. present — Classic European Step-Through)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Classic post-war European monocoque step-through motor scooter with curved flared
 * leg-shield, ribbed step-through floorboard, sculpted teardrop rear engine cowls,
 * padded leather dual saddle, chrome luggage rack, cowled headlamp steering fork
 * (`setSteer(rad)`), fat 10-inch tires (`setRoll(rad)`), and retractable twin-leg
 * center kickstand (`setKickstand(0..1)`, default `1` seated flush at `y = 0.000 m`).
 */
export function createMotorScooter(K, parent, opts = {}) {
  const o = assertOpts(opts, 'createMotorScooter');
  assertHexOptional(o.color, 'color', 'createMotorScooter');
  const name = uid('MotorScooter', o.name);
  const g = seat(K.anchor(parent, name), o);

  const paint = makeEnamelMaterial(K, o.color || '#6B8D83', 'vehicle.scooter.paint', { roughness: 0.26, metalness: 0.30, seed: 173 });
  const tireMat = makeTireTreadMaterial(K, 'vehicle.scooter.tire', { hex: '#262524', seed: 179 });
  const leather = makeUpholsteryMaterial(K, '#4C2E1E', 'vehicle.scooter.leather', { roughness: 0.62, weave: false, seed: 181 });
  const chrome = K.mat('#DFE2E6', 0.16, 0.88, { name: 'vehicle.scooter.chrome' });
  const rubber = K.m.rubber;
  const steel = K.m.steel;
  const lampLens = K.m.gasGlow;
  const ruby = K.mat('#A82020', 0.24, 0.10, { name: 'vehicle.scooter.ruby' });

  // Core geometry constants (1:1 m, front +Z, lowest tire & stand = 0.000 m!).
  const wheelR = 0.220;
  const tireW = 0.095;
  const rearZ = -0.580;
  const frontZ = 0.600;
  const floorTopY = 0.255;
  const seatTopY = 0.785;
  const headY = 0.960;
  const headZ = 0.455;
  const headAngle = 0.28;

  function buildScooterWheel(parentNode, tag) {
    // True rounded motorcycle/scooter torus-crown tire profile (minor crown radius rCrown = 0.0475 m) so corner lean rolls cleanly without sinking!
    const rCrown = tireW * 0.5;
    const rMaj = wheelR - rCrown;
    const prof = [];
    for (let i = 0; i <= 14; i++) {
      const th = lerp(-pi * 0.85, pi * 0.85, i / 14);
      prof.push([rMaj + rCrown * cos(th), rCrown * sin(th)]);
    }
    prof.push(prof[0]);
    addXAlignedLathe(K, parentNode, tireMat, prof, `${name}.tire${tag}`, 32);
    // Deeply recessed stepped ventilated steel wheel rim + brake-drum hub + 5 spokes + 5 chrome lug bolts!
    addXAlignedLathe(K, parentNode, chrome, [
      [0.095, -rCrown * 0.56], [0.134, -rCrown * 0.56], [0.134, rCrown * 0.56],
      [0.095, rCrown * 0.56], [0.095, rCrown * 0.28], [0.120, rCrown * 0.28],
      [0.120, -rCrown * 0.28], [0.095, -rCrown * 0.28], [0.095, -rCrown * 0.56],
    ], `${name}.rimOuter${tag}`, 24);
    addXAlignedLathe(K, parentNode, steel, [
      [0, -rCrown * 0.54], [0.056, -rCrown * 0.54], [0.062, -rCrown * 0.28],
      [0.062, rCrown * 0.28], [0.056, rCrown * 0.54], [0, rCrown * 0.54],
    ], `${name}.brakeHub${tag}`, 20);
    // 5 radial ventilated rim spokes + 5 raised chrome lug bolts on both faces!
    for (let si = 0; si < 5; si++) {
      const a = (si / 5) * tau;
      K.rod(parentNode, chrome,
        [0, 0.050 * sin(a), 0.050 * cos(a)],
        [0, 0.104 * sin(a), 0.104 * cos(a)],
        0.013, 8,
      ).name = `${name}.rimSpoke${tag}`;
      for (const sx of [-1, 1]) {
        const lug = K.cyl(parentNode, chrome, sx * rCrown * 0.50, 0.036 * sin(a), 0.036 * cos(a), 0.006, 0.012, 8);
        lug.rotation.z = pi / 2;
        lug.name = `${name}.rimLug${tag}`;
      }
    }
  }

  // ── Monocoque Step-Through Chassis (Sprung above axles for D10 fork dive!)
  const sprung = K.dynamic(g, `${name}.sprung`, 0, wheelR, rearZ);
  const body = K.anchor(sprung, `${name}.body`, 0, -wheelR, -rearZ);

  // Flat ribbed step-through floorboard (`y = 0.210..0.252`) + central spine tunnel + rear frame riser (C1: 0 mm gap!).
  K.roundedSlab(body, paint, 0, 0.210, 0.08, 0.42, 0.042, 0.62, 0.06).name = `${name}.floorboard`;
  K.roundedBox(body, paint, 0, 0.285, 0.04, 0.14, 0.09, 0.66, { radius: 0.025, segments: 2 }).name = `${name}.centerTunnel`;
  // Sloped rear monocoque leg-riser tying floorboard + centerTunnel solidly into rearChassis!
  K.roundedBox(body, paint, 0, 0.345, -0.19, 0.26, 0.24, 0.20, { radius: 0.035, segments: 2 }).name = `${name}.rearRiser`;
  // Engine swingarm connecting rearChassis down to rearWheel hub!
  K.rod(body, steel, [-0.075, 0.36, -0.36], [-0.055, wheelR, rearZ], 0.020, 8).name = `${name}.swingarm`;
  // Floor rubber strips embedded cleanly into floorboard top (y top = 0.255, flush footrest surface!).
  for (const sx of [-0.155, -0.105, 0.105, 0.155]) {
    K.box(body, rubber, sx, 0.252, 0.08, 0.018, 0.006, 0.48).name = `${name}.floorStrip`;
  }

  // True sculpted curved swept Vespa-style convex flared leg-shield apron + continuous chrome beaded rim!
  const shieldPt = (u, v) => {
    const s = lerp(-1, 1, u);
    // Flared lower apron curving smoothly out at knees and tapering gracefully into the headset waist!
    const hw = lerp(0.220, 0.285, Math.sin(v * pi * 0.78)) * lerp(1.0, 0.84, Math.pow(v, 2.2));
    const x = s * hw;
    const y = lerp(0.215, 0.880, v);
    // Strong 3D convex Vespa bow + graceful forward sweep at the bottom mudguard skirt + raised central nose spine!
    const convexBow = (1 - s * s) * lerp(0.115, 0.088, v);
    const noseRidge = Math.exp(-((s / 0.24) ** 2)) * 0.032 * Math.sin(v * pi * 0.88);
    const zSweep = lerp(0.325, 0.435, Math.pow(v, 0.85)) + 0.040 * Math.sin(v * pi);
    return [x, y, zSweep + convexBow + noseRidge];
  };
  const legShield = shell(K, body, paint, shieldPt, { nu: 20, nv: 16, thickness: 0.024 });
  legShield.name = `${name}.legShield`;
  // Continuous gleaming chrome beaded edge molding tracing left -> top -> right perimeter of the leg shield!
  const beadPts = [];
  for (let i = 0; i <= 10; i++) beadPts.push(shieldPt(0, i / 10));
  for (let i = 1; i <= 10; i++) beadPts.push(shieldPt(i / 10, 1));
  for (let i = 1; i <= 10; i++) beadPts.push(shieldPt(1, 1 - i / 10));
  sweep(K, body, chrome, beadPts, { r: 0.0085, segments: 8, cap: 0.004 }).name = `${name}.legShieldBead`;
  // Sculpted tapered horncast fairing & chrome horn grille!
  K.roundedBox(body, chrome, 0, 0.56, 0.542, 0.074, 0.125, 0.024, { radius: 0.008, segments: 2 }).name = `${name}.hornGrille`;
  for (let hi = -2; hi <= 2; hi++) {
    K.box(body, steel, 0, 0.56 + hi * 0.020, 0.556, 0.052, 0.007, 0.006).name = `${name}.hornSlot`;
  }

  // Rear monocoque frame & twin sculpted teardrop side engine cowls!
  K.roundedBox(body, paint, 0, 0.535, -0.44, 0.25, 0.36, 0.66, { radius: 0.055, segments: 2 }).name = `${name}.rearChassis`;
  for (const sx of [-1, 1]) {
    const cowl = K.egg(body, paint, sx * 0.165, 0.435, -0.46, 0.115, 0.165, 0.345, 16);
    cowl.name = `${name}.sideCowl`;
    K.rod(body, chrome, [sx * 0.265, 0.465, -0.22], [sx * 0.245, 0.425, -0.72], 0.008, 8).name = `${name}.cowlTrim`;
  }
  // Chrome rear luggage rack & ruby taillight solidly overlapping rearChassis (C1: 0 mm gap!).
  K.roundedBox(body, chrome, 0, 0.68, -0.82, 0.24, 0.018, 0.24, { radius: 0.006, segments: 2 }).name = `${name}.rearRack`;
  K.roundedBox(body, chrome, 0, 0.52, -0.775, 0.068, 0.115, 0.068, { radius: 0.012, segments: 2 }).name = `${name}.tailHousing`;
  K.roundedBox(body, ruby, 0, 0.52, -0.808, 0.048, 0.088, 0.018, { radius: 0.008, segments: 2 }).name = `${name}.tailLens`;

  // Contoured padded leather dual saddle (`seatTopY = 0.785 m`).
  cushion(K, body, leather, [0, seatTopY - 0.11, -0.36], [0.275, 0.105, 0.56], {
    radius: 0.042, crown: 0.014, detail: 1,
  }).name = `${name}.saddle`;

  // ── Rear Wheel (unsprung on g) & Retractable Twin-Leg Center Kickstand (Default 1 = Flush at y = 0.000 m!)
  const rearWheel = K.dynamic(g, `${name}.rearWheel`, 0, wheelR, rearZ);
  buildScooterWheel(rearWheel, 'Rear');
  markSubtreeNoBake(rearWheel);

  // C1: Kickstand mounting bracket firmly overlaps floorboard underside & standPivot!
  K.box(body, steel, 0, 0.214, -0.20, 0.165, 0.022, 0.06).name = `${name}.standBracket`;
  const standPivot = K.dynamic(body, `${name}.kickstandPivot`, 0, 0.210, -0.20);
  for (const sx of [-1, 1]) {
    K.rod(standPivot, chrome, [sx * 0.075, 0.004, 0], [sx * 0.215, -0.195, -0.04], 0.009, 8).name = `${name}.standLeg`;
    K.boxOn(standPivot, rubber, sx * 0.215, -0.210, -0.04, 0.032, 0.018, 0.040).name = `${name}.standFoot`;
  }
  K.rod(standPivot, chrome, [-0.15, -0.10, -0.02], [0.15, -0.10, -0.02], 0.007, 8).name = `${name}.standBrace`;

  // ── Articulated Steering Column, Cowled Headlamp & Front Wheel ───────────
  const steerRoot = K.anchor(body, `${name}.steerAxis`, 0, headY, headZ);
  steerRoot.rotation.x = headAngle;
  const forkGroup = K.dynamic(steerRoot, `${name}.forkGroup`, 0, 0, 0);

  const toFork = (x, y, z) => {
    const dy = y - headY;
    const dz = z - headZ;
    const c = cos(-headAngle);
    const s = sin(-headAngle);
    return [x, dy * c - dz * s, dy * s + dz * c];
  };

  K.rod(forkGroup, steel, toFork(0, headY, headZ), toFork(0, wheelR, frontZ), 0.018, 12).name = `${name}.steerColumn`;
  const fAxle = toFork(0, wheelR, frontZ);
  const frontWheelFrame = K.anchor(forkGroup, `${name}.frontWheelFrame`, fAxle[0], fAxle[1], fAxle[2]);
  frontWheelFrame.rotation.x = -headAngle;
  const frontWheel = K.dynamic(frontWheelFrame, `${name}.frontWheel`, 0, 0, 0);
  buildScooterWheel(frontWheel, 'Front');
  addWheelFender(K, frontWheelFrame, paint, {
    cy: 0, cz: 0, radius: 0.245, halfWidth: 0.088, thickness: 0.010,
    a0: 0.08 * pi, a1: 0.96 * pi, segs: 20, name: `${name}.frontFender`,
  });
  // C1: Fender stay arm tying frontFender cleanly into front axle / steerColumn!
  K.rod(frontWheelFrame, steel, [0, 0, 0], [0, 0.242, 0], 0.014, 8).name = `${name}.frontFenderStay`;

  const cowlPos = toFork(0, 0.99, 0.455);
  const cowlGrp = K.anchor(forkGroup, `${name}.headset`, cowlPos[0], cowlPos[1], cowlPos[2]);
  cowlGrp.rotation.x = -headAngle;
  K.roundedBox(cowlGrp, paint, 0, 0, 0, 0.34, 0.125, 0.16, { radius: 0.045, segments: 2 }).name = `${name}.headsetCowl`;
  const hlBezel = K.cyl(cowlGrp, chrome, 0, 0.005, 0.075, 0.068, 0.032, 20);
  hlBezel.rotation.x = pi / 2;
  hlBezel.name = `${name}.headlampBezel`;
  const hlGlass = K.cyl(cowlGrp, lampLens, 0, 0.005, 0.094, 0.056, 0.012, 20);
  hlGlass.rotation.x = pi / 2;
  hlGlass.name = `${name}.headlampLens`;
  const gripLPos = [0.275, 0.010, -0.025];
  const gripRPos = [-0.275, 0.010, -0.025];
  const grips = [];
  for (const [sx, tag] of [[1, 'L'], [-1, 'R']]) {
    K.rod(cowlGrp, chrome, [sx * 0.14, 0.010, 0.0], [sx * 0.22, 0.010, -0.015], 0.013, 10).name = `${name}.barArm${tag}`;
    const inner = [sx * 0.21, 0.010, -0.014], outer = [sx * 0.34, 0.010, -0.038];
    K.rod(cowlGrp, rubber, inner, outer, 0.017, 12).name = `${name}.grip${tag}`;
    grips.push(handlebarGrip(cowlGrp, tag, inner, outer, [0, 1, 0], 0.017));
    // C1: Chrome brake lever pivot perch connecting brakeLever solidly onto barArm (0 mm gap!).
    K.rod(cowlGrp, chrome, [sx * 0.20, 0.008, -0.012], [sx * 0.20, -0.006, 0.028], 0.008, 8).name = `${name}.brakePerch${tag}`;
    K.rod(cowlGrp, chrome, [sx * 0.20, -0.006, 0.028], [sx * 0.31, -0.006, 0.008], 0.005, 8).name = `${name}.brakeLever${tag}`;
  }
  markSubtreeNoBake(sprung);

  // ── Pure Mechanical Setters ──────────────────────────────────────────────
  let lastSteer = 0;
  let lastPitch = 0;
  let lastRoll = 0;
  const updateFrontWheelFrame = () => {
    const wb = frontZ - rearZ;
    const a = headAngle + lastPitch;
    const diveLift = wb * Math.sin(lastPitch);
    const steerLeanLift = -fAxle[2] * Math.sin(lastSteer) * Math.sin(lastRoll) / Math.max(0.5, Math.cos(lastRoll));
    const liftY = diveLift + steerLeanLift;
    frontWheelFrame.position.set(
      fAxle[0],
      fAxle[1] + liftY * Math.cos(a),
      fAxle[2] - liftY * Math.sin(a),
    );
    frontWheelFrame.rotation.x = -headAngle - lastPitch;
  };
  const setSteer = (rad) => {
    assertFinite(rad, 'rad', 'motorScooter.setSteer');
    lastSteer = clamp(rad, -0.72, 0.72);
    forkGroup.rotation.y = lastSteer;
    updateFrontWheelFrame();
  };
  const setRoll = (rad) => {
    assertFinite(rad, 'rad', 'motorScooter.setRoll');
    frontWheel.rotation.x = rad;
    rearWheel.rotation.x = rad;
  };
  const setKickstand = (u) => {
    assertFinite(u, 'u', 'motorScooter.setKickstand');
    const t = clamp(u, 0, 1);
    standPivot.rotation.x = -(1 - t) * 1.48;
  };
  const setSuspension = (pitch = 0, roll = 0, _heave = 0) => {
    assertFinite(pitch, 'pitch', 'motorScooter.setSuspension');
    lastPitch = clamp(pitch, -0.10, 0.10);
    lastRoll = clamp(roll, -0.52, 0.52);
    sprung.rotation.x = lastPitch;
    updateFrontWheelFrame();
    g.position.y = (tireW * 0.5) * (1 - Math.cos(lastRoll));
  };
  setKickstand(o.kickstand ?? 1);
  if (o.steer !== undefined) setSteer(o.steer);
  if (o.roll !== undefined) setRoll(o.roll);

  // ── Anchors & Physical Tagging ───────────────────────────────────────────
  const seatAnchor = K.anchor(body, `${name}.seat`, 0, seatTopY, -0.26);
  const handleLAnchor = gripAnchor(K, cowlGrp, `${name}.handleL`, gripLPos[0], gripLPos[1], gripLPos[2], 'handle_grip');
  const handleRAnchor = gripAnchor(K, cowlGrp, `${name}.handleR`, gripRPos[0], gripRPos[1], gripRPos[2], 'handle_grip');
  const footrestL = K.anchor(body, `${name}.footrestL`, 0.145, floorTopY, 0.10);
  const footrestR = K.anchor(body, `${name}.footrestR`, -0.145, floorTopY, 0.10);

  const solids = [
    solidSpan('body', -0.27, 0.27, 0, 0.88, -0.84, 0.82),
    solidBox('headset', 0, 0.99, 0.44, 0.68, 0.16, 0.22),
  ];
  tagFurniture(g, {
    id: name, kind: 'motor_scooter', solids, grounded: true,
    ...bodySpec(g, VEHICLE_VARIANTS['streetlamp.motor_scooter']),
  });
  tagAnchors(g, {
    seat: {
      node: body, at: [0, seatTopY, -0.26], y: [0, 1, 0], z: [0, 0, 1],
      height: seatTopY, width: 0.26, depth: 0.54, sitters: 1, legless: false,
      pitch: 0.0, backPitch: 0.0, backHeight: null, armHeight: null,
    },
    grips,
    rest: [
      { node: body, at: [0.145, floorTopY, 0.10], y: [0, 1, 0], z: [0, 0, 1], kind: 'foot', width: 0.13, depth: 0.34, name: 'footrestL' },
      { node: body, at: [-0.145, floorTopY, 0.10], y: [0, 1, 0], z: [0, 0, 1], kind: 'foot', width: 0.13, depth: 0.34, name: 'footrestR' },
    ],
  });

  return expose(
    g,
    { setSteer, setRoll, setKickstand, setSuspension },
    {
      seat: seatAnchor, handleL: handleLAnchor, handleR: handleRAnchor,
      footrestL, footrestR, wheelFront: frontWheel, wheelRear: rearWheel, sprung,
    },
    { era: [1946, null], wheelbase: frontZ - rearZ, wheelRadius: wheelR, seatY: seatTopY, floorTopY },
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// 8. DELIVERY VAN (era: 1950 .. present — Classic Mid-Century Panel Van)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Classic mid-century European forward-control delivery van with two-tone enamel livery,
 * rounded cab brow, glazed cab with visible seats & steering wheel, hinged driver cab door
 * (`setDoorOpen(0..1)`), twin hinged rear cargo doors (`setCargoOpen(0..1)`), slatted oak
 * cargo bay surface (`tagSurface` `<name>.cargoBay`), and 4 treaded tires (`setRoll(rad)`,
 * `setSteer(rad)`) grounded flush at `y = 0.000 m`.
 */
export function createDeliveryVan(K, parent, opts = {}) {
  const o = assertOpts(opts, 'createDeliveryVan');
  assertHexOptional(o.color, 'color', 'createDeliveryVan');
  const name = uid('DeliveryVan', o.name);
  const g = seat(K.anchor(parent, name), o);

  const lowerPaint = makeEnamelMaterial(K, o.color || '#C48F47', 'vehicle.van.lower', { roughness: 0.30, metalness: 0.24, seed: 191 });
  const upperPaint = makeEnamelMaterial(K, o.upperColor || '#E2DAC7', 'vehicle.van.upper', { roughness: 0.34, metalness: 0.16, seed: 193 });
  const cargoWood = makeWoodPlankMaterial(K, '#8A6743', 'vehicle.van.wood', { roughness: 0.72, planks: 8, seed: 197 });
  const tireMat = makeTireTreadMaterial(K, 'vehicle.van.tire', { hex: '#262524', seed: 199 });
  const upholstery = makeUpholsteryMaterial(K, '#5A3A28', 'vehicle.van.upholstery', { roughness: 0.74, weave: true, seed: 211 });
  const chrome = K.mat('#DFE2E6', 0.16, 0.88, { name: 'vehicle.van.chrome' });
  const iron = K.m.castIron;
  const rubber = K.m.rubber;
  const glass = K.m.clearGlass;
  const lampLens = K.m.gasGlow;
  const ruby = K.mat('#A82020', 0.24, 0.10, { name: 'vehicle.van.ruby' });

  // Dimensions: W = 1.84 m, L = 4.46 m, H = 2.04 m, wheelR = 0.340 m, wheelbase = 2.88 m, flush at y = 0.000 m!
  const wheelR = 0.340;
  const tireW = 0.195;
  const axleFrontZ = 1.620;
  const axleRearZ = -1.260;
  const trackHalfX = 0.745;
  const halfW = 0.910;
  const frontZ = 2.180;
  const rearZ = -2.200;
  const cargoFloorY = 0.540;
  const waistY = 1.200;
  const roofBotY = 2.040;
  const roofTopY = 2.150;
  const stepY = 0.375;
  const doorFrontZ = 1.900;
  const doorRearZ = 0.920;
  const doorLen = doorFrontZ - doorRearZ; // 0.98 m

  // D10: Sprung van body pivots around (0, wheelR, 0) while axles & 4 tires stay planted on y = 0.000 m!
  const sprung = K.dynamic(g, `${name}.sprung`, 0, wheelR, 0);
  const body = K.anchor(sprung, `${name}.body`, 0, -wheelR, 0);

  // ── 4 Heavy Treaded Van Tires (Flush at y = 0.000 m!) ────────────────────
  const wheels = [];
  const frontSteerPivots = [];
  for (const [sx, sz, tag, isFront] of [
    [1, axleFrontZ, 'FL', true], [-1, axleFrontZ, 'FR', true],
    [1, axleRearZ, 'RL', false], [-1, axleRearZ, 'RR', false],
  ]) {
    const steerHub = isFront ? K.dynamic(g, `${name}.steerHub${tag}`, sx * trackHalfX, wheelR, sz) : null;
    const wg = isFront
      ? K.dynamic(steerHub, `${name}.wheel${tag}`, 0, 0, 0)
      : K.dynamic(g, `${name}.wheel${tag}`, sx * trackHalfX, wheelR, sz);
    const hw = tireW / 2;
    addXAlignedLathe(K, wg, tireMat, [
      [0.210, -hw * 0.88], [0.300, -hw], [wheelR - 0.014, -hw * 0.92], [wheelR, -hw * 0.65],
      [wheelR, hw * 0.65], [wheelR - 0.014, hw * 0.92], [0.300, hw], [0.210, hw * 0.88],
      [0.210, -hw * 0.88],
    ], `${name}.tire${tag}`, 32);
    addXAlignedLathe(K, wg, upperPaint, [
      [0, -hw * 0.62], [0.215, -hw * 0.62], [0.215, hw * 0.62], [0, hw * 0.62],
    ], `${name}.rim${tag}`, 22);
    const capProf = sx > 0
      ? [[0, hw * 0.50], [0.135, hw * 0.50], [0.125, hw * 0.86], [0.065, hw * 1.04], [0, hw * 1.08]]
      : [[0, -hw * 1.08], [0.065, -hw * 1.04], [0.125, -hw * 0.86], [0.135, -hw * 0.50], [0, -hw * 0.50]];
    addXAlignedLathe(K, wg, chrome, capProf, `${name}.hubcap${tag}`, 20);
    markSubtreeNoBake(steerHub || wg);
    wheels.push(wg);
    if (steerHub) frontSteerPivots.push({ sx, hub: steerHub });
  }
  // Unsprung front & rear axles + coil struts bridging axles to narrowed sprung chassisPan (C1: >= 45 mm steering clearance!).
  for (const az of [axleFrontZ, axleRearZ]) {
    const ax = K.cyl(g, iron, 0, wheelR, az, 0.036, trackHalfX * 2, 12);
    ax.rotation.z = pi / 2;
    ax.name = `${name}.axle`;
    for (const sx of [-1, 1]) {
      K.cyl(body, iron, sx * 0.40, wheelR + 0.12, az, 0.028, 0.28, 10).name = `${name}.shockStrut`;
    }
  }
  K.box(body, iron, 0, 0.36, 0, 0.80, 0.08, 3.84).name = `${name}.chassisPan`;

  // ── Forward-Control Cab & Slatted Oak Cargo Bay Body (Cut Cleanly Around All 4 Wheel Wells!)
  K.roundedBox(body, cargoWood, 0, cargoFloorY - 0.03, -0.62, 1.04, 0.06, 3.04, { radius: 0.008, segments: 2 }).name = `${name}.cargoFloor`;
  for (const sx of [-1, 1]) {
    K.box(body, cargoWood, sx * 0.68, cargoFloorY - 0.03, (-0.82 + 0.90) * 0.5, 0.36, 0.06, 1.72).name = `${name}.cargoFloorFore`;
    K.box(body, cargoWood, sx * 0.68, cargoFloorY - 0.03, (-2.14 + (-1.70)) * 0.5, 0.36, 0.06, 0.44).name = `${name}.cargoFloorAft`;
    K.box(body, iron, sx * 0.69, 0.785, axleRearZ, 0.38, 0.04, 0.88).name = `${name}.rearWheelhouseCap`;
    K.box(body, iron, sx * 0.50, 0.58, axleRearZ, 0.025, 0.44, 0.88).name = `${name}.rearWheelhouseWall`;
    K.box(body, iron, sx * 0.685, 0.768, axleFrontZ + 0.12, 0.41, 0.036, 0.44).name = `${name}.frontWheelhouseCap`;
    // Curved semicircular inner wheelhouse bulkhead sealing the ENTIRE front wheel arch cleanly (0 mm daylight gap, 0 cab shin overlap!).
    {
      const fwSh = new T.Shape();
      const fwRx = 0.412;
      const fwRy = 0.416;
      fwSh.moveTo(axleFrontZ - fwRx, 0.34);
      for (let i = 0; i <= 18; i++) {
        const a = lerp(pi, 0, i / 18);
        fwSh.lineTo(axleFrontZ + fwRx * cos(a), wheelR + fwRy * sin(a));
      }
      fwSh.lineTo(axleFrontZ + fwRx, 0.34);
      fwSh.closePath();
      const fwGeo = new T.ExtrudeGeometry(fwSh, { depth: 0.020, bevelEnabled: false, curveSegments: 1 });
      const fwPos = fwGeo.attributes.position;
      for (let i = 0; i < fwPos.count; i++) {
        const zc = fwPos.getX(i);
        const yc = fwPos.getY(i);
        const dc = fwPos.getZ(i);
        fwPos.setXYZ(i, sx * 0.452 - 0.010 + dc, yc, zc);
      }
      fwGeo.computeVertexNormals();
      fwGeo.computeBoundingBox();
      fwGeo.computeBoundingSphere();
      K.ensureOutward(fwGeo);
      const fwMesh = K.solid(K.mesh(body, fwGeo, iron));
      fwMesh.name = `${name}.frontWheelhouseWall`;
    }
  }
  K.box(body, iron, 0, 0.48, 1.46, 0.88, 0.05, 1.16).name = `${name}.cabFloor`;
  K.box(body, iron, 0, 0.48, 1.04, halfW * 2 - 0.14, 0.05, 0.34).name = `${name}.cabFloorRear`;
  K.box(body, upperPaint, 0, (cargoFloorY + waistY) * 0.5, 0.88, halfW * 2 - 0.16, waistY - cargoFloorY, 0.05).name = `${name}.cargoDivider`;

  const cargoLen = doorRearZ - rearZ; // 3.12 m
  const cargoMidZ = (doorRearZ + rearZ) * 0.5;
  const vanArchRx = 0.405;
  const vanArchRy = 0.414;
  for (const sx of [-1, 1]) {
    // ONE continuous lower cargo side wall with TRUE SEMICIRCULAR rear wheel arch cutout matching the round arch trim!
    addArchSideWall(K, body, lowerPaint, {
      xCenter: sx * (halfW - 0.04),
      wallT: 0.08,
      zMin: rearZ,
      zMax: doorRearZ,
      yBot: 0.46,
      yTop: waistY,
      arches: [{ cz: axleRearZ, cy: wheelR, rx: vanArchRx, ry: vanArchRy }],
      segs: 20,
      name: `${name}.cargoSideLower`,
    });
    // Flush front A-pillar / front-corner fender panel extending out to exact ±halfW (0 mm step-in, ZERO 58 mm hole!)
    addArchSideWall(K, body, lowerPaint, {
      xCenter: sx * (halfW - 0.04),
      wallT: 0.08,
      zMin: doorFrontZ,
      zMax: frontZ - 0.02,
      yBot: 0.46,
      yTop: waistY,
      arches: [{ cz: axleFrontZ, cy: wheelR, rx: vanArchRx, ry: vanArchRy }],
      segs: 18,
      name: `${name}.frontCornerPanel${sx > 0 ? 'L' : 'R'}`,
    });
    K.roundedBox(body, upperPaint, sx * (halfW - 0.04), (waistY + roofBotY) * 0.5, cargoMidZ, 0.08, roofBotY - waistY, cargoLen, { radius: 0.015, segments: 2 }).name = `${name}.cargoSideUpper`;
    K.box(body, chrome, sx * (halfW + 0.004), waistY, cargoMidZ, 0.014, 0.036, cargoLen).name = `${name}.beltTrim`;
    K.box(body, chrome, sx * (halfW + 0.004), waistY, (doorFrontZ + frontZ) * 0.5, 0.014, 0.036, frontZ - doorFrontZ).name = `${name}.frontCornerBelt`;
    for (const [az, innerX] of [[axleFrontZ, 0.455], [axleRearZ, 0.50]]) {
      const liner = shell(K, body, iron, (u, v) => {
        const a = lerp(0.04 * pi, 0.96 * pi, u);
        const x = sx * lerp(halfW - 0.025, innerX, v);
        return [x, wheelR + (vanArchRy + 0.002) * sin(a), az + (vanArchRx + 0.002) * cos(a)];
      }, { nu: 18, nv: 3, thickness: 0.016 });
      liner.name = `${name}.wheelArchLiner`;
      const archPts = [];
      for (let i = 0; i <= 18; i++) {
        const a = lerp(0.04 * pi, 0.96 * pi, i / 18);
        archPts.push([sx * (halfW - 0.010), wheelR + (vanArchRy + 0.006) * sin(a), az + (vanArchRx + 0.006) * cos(a)]);
      }
      sweep(K, body, chrome, archPts, { w: 0.036, t: 0.020, corner: 0.5, segments: 8 }).name = `${name}.wheelArchTrim`;
    }
    K.rod(body, upperPaint, [sx * (halfW - 0.05), waistY, frontZ - 0.08], [sx * (halfW - 0.12), roofBotY, frontZ - 0.24], 0.032, 10).name = `${name}.pillarA`;
    K.box(body, upperPaint, sx * (halfW - 0.045), (waistY + roofBotY) * 0.5, doorRearZ, 0.09, roofBotY - waistY, 0.10).name = `${name}.pillarB`;
    K.rod(body, chrome, [sx * (halfW - 0.065), waistY + 0.18, frontZ - 0.12], [sx * (halfW + 0.14), waistY + 0.24, frontZ - 0.10], 0.009, 8).name = `${name}.mirrorArm`;
    K.roundedBox(body, chrome, sx * (halfW + 0.15), waistY + 0.24, frontZ - 0.10, 0.028, 0.18, 0.11, { radius: 0.006, segments: 2 }).name = `${name}.wingMirror`;
    K.roundedBox(body, iron, sx * (halfW - 0.02), stepY, 1.04, 0.22, 0.035, 0.26, { radius: 0.006, segments: 2 }).name = `${name}.cabStep`;
    K.box(body, iron, sx * (halfW - 0.12), (stepY + 0.48) * 0.5, 1.04, 0.04, 0.12, 0.24).name = `${name}.cabStepHanger`;
  }

  // Front rounded cab nose (`+Z`) cleanly forward of steered front tires & flush with front corner panels!
  K.roundedBox(body, lowerPaint, 0, (0.46 + waistY) * 0.5, frontZ - 0.06, halfW * 2 - 0.01, waistY - 0.46, 0.16, { radius: 0.034, segments: 2 }).name = `${name}.frontApron`;
  K.box(body, lowerPaint, 0, (0.78 + waistY) * 0.5, frontZ - 0.18, halfW * 2 - 0.08, waistY - 0.78, 0.16).name = `${name}.frontArchHeader`;
  K.box(body, chrome, 0, waistY, frontZ + 0.02, halfW * 2 - 0.06, 0.036, 0.02).name = `${name}.frontBeltTrim`;
  K.roundedBox(body, upperPaint, 0, roofBotY - 0.05, frontZ - 0.22, halfW * 2 - 0.16, 0.14, 0.18, { radius: 0.03, segments: 2 }).name = `${name}.frontBrow`;
  const vanWS = shell(K, body, glass, (u, v) => {
    const hw = lerp(halfW - 0.08, halfW - 0.14, v);
    return [lerp(-hw, hw, u), lerp(waistY + 0.02, roofBotY - 0.09, v), lerp(frontZ - 0.05, frontZ - 0.20, v) + 0.025 * (1 - (2 * u - 1) ** 2)];
  }, { nu: 10, nv: 4, thickness: 0.010 });
  vanWS.name = `${name}.windscreen`;
  vanWS.userData.nxNoOcclude = true;
  vanWS.userData.nxNoShadow = true;

  K.roundedBox(body, iron, 0, 0.78, frontZ + 0.02, 0.76, 0.24, 0.04, { radius: 0.015, segments: 2 }).name = `${name}.grilleRecess`;
  for (let i = -3; i <= 3; i++) {
    K.box(body, chrome, 0, 0.78 + i * 0.032, frontZ + 0.042, 0.70, 0.014, 0.018).name = `${name}.grilleBar`;
  }
  for (const sx of [-1, 1]) {
    const hl = K.cyl(body, chrome, sx * 0.62, 0.84, frontZ + 0.02, 0.105, 0.05, 20);
    hl.rotation.x = pi / 2;
    hl.name = `${name}.headlamp`;
    const lens = K.cyl(body, lampLens, sx * 0.62, 0.84, frontZ + 0.048, 0.088, 0.014, 20);
    lens.rotation.x = pi / 2;
    lens.name = `${name}.headlampLens`;
    // C1: Taillamps mounted on fixed outer rear corner panels so they NEVER float when cargo doors open!
    K.roundedBox(body, ruby, sx * (halfW - 0.04), 0.76, rearZ - 0.012, 0.08, 0.22, 0.045, { radius: 0.012, segments: 2 }).name = `${name}.taillamp`;
  }
  for (const [sz, tag] of [[1, 'Front'], [-1, 'Rear']]) {
    const bz = sz > 0 ? frontZ + 0.08 : rearZ - 0.08;
    K.roundedBox(body, chrome, 0, 0.45, bz, halfW * 2 + 0.04, 0.12, 0.09, { radius: 0.022, segments: 2 }).name = `${name}.bumper${tag}`;
    for (const bx of [-0.52, 0.52]) {
      K.box(body, iron, bx, 0.48, sz > 0 ? frontZ - 0.04 : rearZ + 0.06, 0.050, 0.13, 0.32).name = `${name}.bumperBracket${tag}`;
    }
  }

  cushion(K, body, upperPaint, [0, roofBotY - 0.02, -0.06], [halfW * 2 - 0.08, 0.11, 4.24], {
    radius: 0.048, crown: 0.042, detail: 1,
  }).name = `${name}.vanRoof`;

  // Passenger (-X) fixed cab door with TRUE semicircular front wheel-arch cutout (0 mm tire overlap straight or steered!).
  const handleY = 1.060;
  const handleZ = doorRearZ + 0.16;
  addArchSideWall(K, body, lowerPaint, {
    xCenter: -(halfW - 0.04),
    wallT: 0.08,
    zMin: doorRearZ,
    zMax: doorFrontZ,
    yBot: 0.48,
    yTop: waistY,
    arches: [{ cz: axleFrontZ, cy: wheelR, rx: vanArchRx, ry: vanArchRy }],
    segs: 18,
    name: `${name}.passDoorPanel`,
  });
  K.roundedBox(body, chrome, -(halfW + 0.024), handleY, handleZ, 0.026, 0.024, 0.135, { radius: 0.006, segments: 2 }).name = `${name}.doorHandleMeshR`;
  for (const dz of [-0.048, 0.048]) {
    K.box(body, chrome, -(halfW + 0.004), handleY, handleZ + dz, 0.036, 0.020, 0.022).name = `${name}.doorHandlePostR`;
  }
  const pGlass = shell(K, body, glass, (u, v) => {
    const zBot = lerp(doorFrontZ - 0.04, doorRearZ + 0.03, u);
    const zTop = lerp(doorFrontZ - 0.18, doorRearZ + 0.03, u);
    return [-lerp(halfW - 0.048, halfW - 0.105, v), lerp(waistY + 0.005, roofBotY - 0.005, v), lerp(zBot, zTop, v)];
  }, { nu: 4, nv: 4, thickness: 0.008 });
  pGlass.name = `${name}.passDoorGlass`;
  pGlass.userData.nxNoOcclude = true;
  pGlass.userData.nxNoShadow = true;

  // ── Hinged Driver Cab Door (+X, Articulated via setDoorOpen(0..1)) with Concealed Recessed Hinges & Interior Pull!
  for (const hy of [0.84, 1.12]) {
    // Concealed inside the flush frontCornerPanel knuckle (never poking out into an exterior gap!)
    K.cyl(body, iron, halfW - 0.060, hy, doorFrontZ, 0.015, 0.048, 10).name = `${name}.doorHingeBarrel`;
    K.box(body, iron, halfW - 0.068, hy, doorFrontZ + 0.035, 0.032, 0.038, 0.07).name = `${name}.doorHingeLeaf`;
  }
  const driverDoor = K.dynamic(body, `${name}.driverDoor`, halfW - 0.036, 0.48, doorFrontZ);
  addArchSideWall(K, driverDoor, lowerPaint, {
    xCenter: -0.004,
    wallT: 0.08,
    zMin: -doorLen,
    zMax: 0,
    yBot: 0,
    yTop: waistY - 0.48,
    arches: [{ cz: axleFrontZ - doorFrontZ, cy: wheelR - 0.48, rx: vanArchRx, ry: vanArchRy }],
    segs: 18,
    name: `${name}.driverDoorPanel`,
  });
  K.box(driverDoor, chrome, 0.040, waistY - 0.48, -doorLen * 0.5, 0.012, 0.034, doorLen - 0.02).name = `${name}.driverDoorBelt`;
  K.rod(driverDoor, upperPaint, [0, waistY - 0.48, -0.04], [-0.07, roofBotY - 0.48, -0.18], 0.018, 8).name = `${name}.doorFrameF`;
  K.rod(driverDoor, upperPaint, [-0.07, roofBotY - 0.48, -0.18], [-0.07, roofBotY - 0.48, -doorLen + 0.02], 0.018, 8).name = `${name}.doorFrameT`;
  K.rod(driverDoor, upperPaint, [0, waistY - 0.48, -doorLen + 0.02], [-0.07, roofBotY - 0.48, -doorLen + 0.02], 0.018, 8).name = `${name}.doorFrameR`;
  const drvGlass = shell(K, driverDoor, glass, (u, v) => {
    const zBot = lerp(-0.05, -doorLen + 0.03, u);
    const zTop = lerp(-0.19, -doorLen + 0.03, u);
    return [lerp(-0.01, -0.068, v), lerp(waistY - 0.47, roofBotY - 0.49, v), lerp(zBot, zTop, v)];
  }, { nu: 4, nv: 4, thickness: 0.008 });
  drvGlass.name = `${name}.driverDoorGlass`;
  drvGlass.userData.nxNoOcclude = true;
  drvGlass.userData.nxNoShadow = true;
  const drvHandleLocal = [0.060, handleY - 0.48, -(doorFrontZ - handleZ)];
  K.roundedBox(driverDoor, chrome, drvHandleLocal[0], drvHandleLocal[1], drvHandleLocal[2], 0.026, 0.024, 0.135, { radius: 0.006, segments: 2 }).name = `${name}.doorHandleMeshL`;
  for (const dz of [-0.048, 0.048]) {
    K.box(driverDoor, chrome, drvHandleLocal[0] - 0.020, drvHandleLocal[1], drvHandleLocal[2] + dz, 0.036, 0.020, 0.022).name = `${name}.doorHandlePostL`;
  }
  // Visible sculpted interior door-pull handle + mounting bosses inboard of driverDoorPanel (ergonomic seated reach at full open!)
  const drvPullInLocal = [-0.080, handleY - 0.48 + 0.05, -doorLen * 0.35];
  K.roundedBox(driverDoor, chrome, drvPullInLocal[0], drvPullInLocal[1], drvPullInLocal[2], 0.022, 0.024, 0.155, { radius: 0.006, segments: 2 }).name = `${name}.driverDoorPullInL`;
  for (const dz of [-0.062, 0.062]) {
    K.box(driverDoor, chrome, drvPullInLocal[0] + 0.024, drvPullInLocal[1], drvPullInLocal[2] + dz, 0.044, 0.022, 0.022).name = `${name}.driverDoorPullPostL`;
  }
  const doorPullInLAnchor = gripAnchor(K, driverDoor, `${name}.doorPullInL`, drvPullInLocal[0], drvPullInLocal[1], drvPullInLocal[2], 'handle_grip');

  // ── Twin Hinged Rear Cargo Doors (-Z, Articulated via setCargoOpen(0..1)) ─
  const cargoDoorW = halfW - 0.08;
  const rearDoors = [];
  for (const [sx, tag] of [[1, 'L'], [-1, 'R']]) {
    const rd = K.dynamic(body, `${name}.cargoDoor${tag}`, sx * (halfW - 0.06), cargoFloorY, rearZ);
    K.roundedBox(rd, lowerPaint, -sx * cargoDoorW * 0.5, (waistY - cargoFloorY) * 0.5, 0, cargoDoorW - 0.01, waistY - cargoFloorY, 0.06, { radius: 0.010, segments: 2 }).name = `${name}.cargoDoorLow${tag}`;
    K.roundedBox(rd, upperPaint, -sx * cargoDoorW * 0.5, (waistY + roofBotY - 0.04) * 0.5 - cargoFloorY, 0, cargoDoorW - 0.01, roofBotY - 0.04 - waistY, 0.06, { radius: 0.010, segments: 2 }).name = `${name}.cargoDoorUp${tag}`;
    K.box(rd, chrome, -sx * (cargoDoorW - 0.08), waistY - cargoFloorY - 0.06, -0.044, 0.024, 0.12, 0.028).name = `${name}.cargoHandle${tag}`;
    rearDoors.push({ sx, node: rd });
  }

  // ── Visible Cab Interior: Dashboard, Angled Steering Wheel & Two Bracketed Seats (C1, inboard of front wheelhouses!)
  const seatTopY = 0.840;
  K.roundedBox(body, lowerPaint, 0, 1.12, 1.98, 1.62, 0.22, 0.28, { radius: 0.03, segments: 2 }).name = `${name}.dashboard`;
  const swCenter = [0.32, 1.36, 1.72];
  K.rod(body, iron, [0.32, 1.02, 1.96], swCenter, 0.020, 10).name = `${name}.steerColumn`;
  const swGroup = K.anchor(body, `${name}.steeringWheelGroup`, swCenter[0], swCenter[1], swCenter[2]);
  swGroup.rotation.x = 0.44;
  const swRim = K.ring(swGroup, rubber, 0, 0, 0, 0.195, 0.014, 28, 10);
  swRim.rotation.x = 0;
  swRim.name = `${name}.steerRim`;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * tau - pi / 2;
    K.rod(swGroup, chrome, [0, 0, 0], [0.190 * cos(a), 0.190 * sin(a), 0], 0.007, 8).name = `${name}.steerSpoke`;
  }
  const steeringRimLAnchor = gripAnchor(K, swGroup, `${name}.steeringRimL`, 0.195, 0, 0, 'handle_grip');
  const steeringRimRAnchor = gripAnchor(K, swGroup, `${name}.steeringRimR`, -0.195, 0, 0, 'handle_grip');
  for (const [sx, tag] of [[0.32, 'Driver'], [-0.32, 'Passenger']]) {
    cushion(K, body, upholstery, [sx, seatTopY - 0.11, 1.12], [0.46, 0.11, 0.44], { radius: 0.032, crown: 0.010, detail: 1 }).name = `${name}.seatCushion${tag}`;
    cushion(K, body, upholstery, [sx, seatTopY - 0.03, 0.94], [0.44, 0.54, 0.10], { radius: 0.030, crown: 0.008, detail: 1 }).name = `${name}.seatBack${tag}`;
    for (const bs of [-0.16, 0.16]) {
      K.box(body, iron, sx + bs, seatTopY - 0.04, 0.96, 0.024, 0.12, 0.10).name = `${name}.seatBracket${tag}`;
    }
    K.boxOn(body, iron, sx, 0.49, 1.12, 0.34, seatTopY - 0.58, 0.36).name = `${name}.seatPed${tag}`;
  }
  markSubtreeNoBake(sprung);

  // ── Pure Mechanical Setters ──────────────────────────────────────────────
  const maxDoorAngle = 50 * DEG;
  const maxCargoAngle = 115 * DEG;
  const setDoorOpen = (u) => {
    assertFinite(u, 'u', 'deliveryVan.setDoorOpen');
    driverDoor.rotation.y = -clamp(u, 0, 1) * maxDoorAngle;
  };
  const setCargoOpen = (u) => {
    assertFinite(u, 'u', 'deliveryVan.setCargoOpen');
    const t = clamp(u, 0, 1);
    for (const { sx, node } of rearDoors) {
      node.rotation.y = sx * t * maxCargoAngle;
    }
  };
  const setRoll = (rad) => {
    assertFinite(rad, 'rad', 'deliveryVan.setRoll');
    for (const w of wheels) w.rotation.x = rad;
  };
  const setSteer = (rad) => {
    assertFinite(rad, 'rad', 'deliveryVan.setSteer');
    const a = clamp(rad, -0.55, 0.55);
    const L = axleFrontZ - axleRearZ;
    const W = trackHalfX * 2;
    const tanA = Math.tan(a);
    for (const { sx, hub } of frontSteerPivots) {
      hub.rotation.y = Math.abs(tanA) < 1e-6 ? 0 : Math.atan((L * tanA) / Math.max(0.4, L - sx * 0.5 * W * tanA));
    }
    swGroup.rotation.z = -a * 2.4;
  };
  const setSuspension = (pitch = 0, roll = 0, heave = 0) => {
    assertFinite(pitch, 'pitch', 'deliveryVan.setSuspension');
    sprung.rotation.order = 'YXZ';
    sprung.rotation.set(clamp(pitch, -0.10, 0.10), 0, clamp(roll, -0.12, 0.12));
    sprung.position.y = wheelR + clamp(heave, -0.05, 0.05);
  };
  setDoorOpen(o.doorOpen ?? 0);
  setCargoOpen(o.cargoOpen ?? 0);
  if (o.roll !== undefined) setRoll(o.roll);
  if (o.steer !== undefined) setSteer(o.steer);

  // ── Surface Tag, Anchors & Physical Tagging ──────────────────────────────
  const cargoSurface = tagSurface(g, {
    id: `${name}.cargoBay`,
    type: 'floor',
    topY: cargoFloorY,
    rect: { minX: -halfW + 0.10, maxX: halfW - 0.10, minZ: rearZ + 0.08, maxZ: 0.84 },
    edges: { minX: 'bounded', maxX: 'bounded', minZ: 'free', maxZ: 'bounded' },
  });
  const driverSeatAnchor = K.anchor(body, `${name}.driverSeat`, 0.46, seatTopY, 1.32);
  const passengerSeatAnchor = K.anchor(body, `${name}.passengerSeat`, -0.46, seatTopY, 1.32);
  const doorHandleLAnchor = gripAnchor(K, driverDoor, `${name}.doorHandleL`, drvHandleLocal[0], drvHandleLocal[1], drvHandleLocal[2], 'handle_grip');
  const doorHandleRAnchor = gripAnchor(K, body, `${name}.doorHandleR`, -(halfW + 0.024), handleY, handleZ, 'handle_grip');
  const steeringWheelAnchor = gripAnchor(K, swGroup, `${name}.steeringWheel`, 0, 0.195, 0, 'handle_grip');
  const stepAnchor = K.anchor(body, `${name}.step`, halfW - 0.02, stepY + 0.018, 1.12);
  const cargoAnchor = K.anchor(body, `${name}.cargo`, 0, cargoFloorY, -0.66);

  const solids = [
    solidSpan('body', -halfW, halfW, 0.32, roofTopY, rearZ, frontZ),
  ];
  tagFurniture(g, {
    id: name, kind: 'delivery_van', solids, grounded: true,
    ...bodySpec(g, VEHICLE_VARIANTS['roof.delivery_van']),
  });
  tagAnchors(g, {
    seat: {
      node: body, at: [0.46, seatTopY, 1.32], y: [0, 1, 0], z: [0, 0, 1],
      height: seatTopY, width: 0.50, depth: 0.46, sitters: 1, legless: false,
      pitch: 0.04, backPitch: 0.10, backHeight: 0.52, armHeight: null,
    },
    hinge: [
      {
        node: body, at: [halfW - 0.036, 0.48, doorFrontZ],
        x: [0, 0, -1], y: [0, 1, 0], z: [1, 0, 0],
        min: 0, max: maxDoorAngle, width: doorLen, mass: 28, inertia: 8.8, name: 'driverDoor',
      },
    ],
    handle: [
      {
        node: driverDoor, at: drvHandleLocal,
        y: [0, 0, -1], z: [1, 0, 0],
        kind: 'pull', motion: 'pull', arm: 0.82, min: 0, max: maxDoorAngle,
        radius: 0.015, length: 0.135, handPose: 'handle_grip', name: 'doorHandleL',
      },
    ],
    grips: [
      makeGripFrame(swGroup, [0, 0.195, 0], { y: [1, 0, 0], z: [0, 0, -1], radius: 0.015, length: 0.12, hands: 2, handPose: 'handle_grip', name: 'steeringWheel' }),
      ...rimGrips(steeringRimLAnchor, steeringRimRAnchor, 0.014),
      barGrip(driverDoor, 'doorHandleL', drvHandleLocal, [0, 0, -1], [0, 1, 0], 0.013, 0.135),
      barGrip(driverDoor, 'doorPullInL', drvPullInLocal, [0, 0, 1], [0, 1, 0], 0.012, 0.155),
    ],
    rest: [
      { node: body, at: [halfW - 0.02, stepY + 0.018, 1.12], y: [0, 1, 0], z: [1, 0, 0], kind: 'foot', width: 0.36, depth: 0.22, name: 'step' },
    ],
  });

  return expose(
    g,
    { setDoorOpen, setCargoOpen, setRoll, setSteer, setSuspension },
    {
      driverSeat: driverSeatAnchor, passengerSeat: passengerSeatAnchor,
      doorHandleL: doorHandleLAnchor, doorHandleR: doorHandleRAnchor, doorPullInL: doorPullInLAnchor,
      steeringWheel: steeringWheelAnchor, steeringRimL: steeringRimLAnchor, steeringRimR: steeringRimRAnchor,
      step: stepAnchor, cargo: cargoAnchor, wheels, sprung,
    },
    { era: [1950, null], wheelbase: axleFrontZ - axleRearZ, wheelRadius: wheelR, cargoFloorY, seatY: seatTopY, stepY, surfaceId: cargoSurface.id },
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// 9. CITY BUS (era: 1955 .. present — Classic Urban Transit Bus)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Classic mid-century urban transit bus with Prussian blue & cream livery, 5 large glazed
 * passenger window bays per side, visible interior seat rows & chrome grab stanchions,
 * illuminated destination headsign (`LINE 4 · CENTRAL`) recessed cleanly inside the front
 * brow fascia strictly below the rounded roof crown (zero overlap!), folding passenger
 * entry doors (`setDoorsOpen(0..1)`), recessed 2-riser boarding steps, driver cockpit,
 * and 4 heavy transit tires (`setRoll(rad)`, `setSteer(rad)`) flush at `y = 0.000 m`.
 */
export function createCityBus(K, parent, opts = {}) {
  const o = assertOpts(opts, 'createCityBus');
  assertHexOptional(o.color, 'color', 'createCityBus');
  const name = uid('CityBus', o.name);
  const g = seat(K.anchor(parent, name), o);

  const lowerPaint = makeEnamelMaterial(K, o.color || '#2A4E6C', 'vehicle.bus.lower', { roughness: 0.30, metalness: 0.26, seed: 223 });
  const upperPaint = makeEnamelMaterial(K, o.upperColor || '#E2D9C5', 'vehicle.bus.upper', { roughness: 0.34, metalness: 0.14, seed: 227 });
  const roofPaint = makeEnamelMaterial(K, '#C9C2B2', 'vehicle.bus.roof', { roughness: 0.42, metalness: 0.16, seed: 229 });
  const floorMat = makeUpholsteryMaterial(K, '#474644', 'vehicle.bus.floor', { roughness: 0.86, weave: true, seed: 233 });
  const seatCloth = makeUpholsteryMaterial(K, '#7B342E', 'vehicle.bus.seat', { roughness: 0.80, weave: true, seed: 239 });
  const tireMat = makeTireTreadMaterial(K, 'vehicle.bus.tire', { hex: '#252423', seed: 241 });
  const headsignMat = makeDestinationSignMaterial(K, o.destination || 'LINE 4 · CENTRAL', 'vehicle.bus.headsign');
  const chrome = K.mat('#DFE2E6', 0.16, 0.88, { name: 'vehicle.bus.chrome' });
  const iron = K.m.castIron;
  const rubber = K.m.rubber;
  const glass = K.m.clearGlass;
  const lampLens = K.m.gasGlow;
  const ruby = K.mat('#A82020', 0.24, 0.10, { name: 'vehicle.bus.ruby' });
  const amber = K.mat('#D48422', 0.26, 0.08, { name: 'vehicle.bus.amber' });

  // Dimensions: W = 2.42 m, L = 7.56 m, H = 2.94 m, wheelR = 0.450 m flush at y = 0.000 m!
  const wheelR = 0.450;
  const tireW = 0.250;
  const halfW = 1.200;
  const frontZ = 3.740;
  const rearZ = -3.740;
  const axleFrontZ = 2.020;
  const axleRearZ = -1.960;
  const trackHalfX = 0.940;
  const floorY = 0.780;
  const stepY = 0.340;
  const waistY = 1.460;
  const lintelY = 2.400;
  const roofBotY = 2.760;
  const roofTopY = 2.940;
  const doorFrontZ = 3.520;
  const doorRearZ = 2.660;
  const doorW = doorFrontZ - doorRearZ; // 0.86 m doorway opening on +X side!

  // D10: Sprung bus body pivots around (0, wheelR, 0) while axles & 4 tires stay planted on y = 0.000 m!
  const sprung = K.dynamic(g, `${name}.sprung`, 0, wheelR, 0);
  const body = K.anchor(sprung, `${name}.body`, 0, -wheelR, 0);

  // ── 4 Heavy Transit Tires (Flush at y = 0.000 m!) ────────────────────────
  const wheels = [];
  const frontSteerPivots = [];
  for (const [sx, sz, tag, isFront] of [
    [1, axleFrontZ, 'FL', true], [-1, axleFrontZ, 'FR', true],
    [1, axleRearZ, 'RL', false], [-1, axleRearZ, 'RR', false],
  ]) {
    const steerHub = isFront ? K.dynamic(g, `${name}.steerHub${tag}`, sx * trackHalfX, wheelR, sz) : null;
    const wg = isFront
      ? K.dynamic(steerHub, `${name}.wheel${tag}`, 0, 0, 0)
      : K.dynamic(g, `${name}.wheel${tag}`, sx * trackHalfX, wheelR, sz);
    const hw = tireW / 2;
    addXAlignedLathe(K, wg, tireMat, [
      [0.265, -hw * 0.88], [0.395, -hw], [wheelR - 0.018, -hw * 0.92], [wheelR, -hw * 0.66],
      [wheelR, hw * 0.66], [wheelR - 0.018, hw * 0.92], [0.395, hw], [0.265, hw * 0.88],
      [0.265, -hw * 0.88],
    ], `${name}.tire${tag}`, 32);
    addXAlignedLathe(K, wg, upperPaint, [
      [0, -hw * 0.64], [0.270, -hw * 0.64], [0.270, hw * 0.64], [0, hw * 0.64],
    ], `${name}.rim${tag}`, 22);
    addXAlignedLathe(K, wg, chrome, [
      [0, sx > 0 ? hw * 0.50 : -hw * 0.96], [0.13, sx > 0 ? hw * 0.50 : -hw * 0.96],
      [0.13, sx > 0 ? hw * 0.96 : -hw * 0.50], [0, sx > 0 ? hw * 0.96 : -hw * 0.50],
    ], `${name}.hub${tag}`, 16);
    markSubtreeNoBake(steerHub || wg);
    wheels.push(wg);
    if (steerHub) frontSteerPivots.push({ sx, hub: steerHub });
  }
  for (const az of [axleFrontZ, axleRearZ]) {
    const ax = K.cyl(g, iron, 0, wheelR, az, 0.048, trackHalfX * 2, 12);
    ax.rotation.z = pi / 2;
    ax.name = `${name}.axle`;
    for (const sx of [-1, 1]) {
      K.cyl(body, iron, sx * 0.48, wheelR + 0.14, az, 0.052, 0.34, 12).name = `${name}.airSpring`;
    }
  }
  // C1: Bus chassis frame narrowed to 1.06 m (x in [-0.53, +0.53]) so steered front tires (inner X = 0.62 m) have >= 90 mm clearance!
  K.box(body, iron, 0, 0.48, 0, 1.06, 0.12, 6.80).name = `${name}.chassisFrame`;
  K.box(body, floorMat, 0, floorY - 0.04, -0.50, 1.12, 0.08, 6.32).name = `${name}.cabinFloor`;
  K.box(body, floorMat, -0.26, floorY - 0.04, 3.12, halfW + 0.48, 0.08, 0.98).name = `${name}.cabinFloorFront`;
  for (const sx of [-1, 1]) {
    K.box(body, floorMat, sx * 0.85, floorY - 0.04, (-3.66 + (-2.52)) * 0.5, 0.58, 0.08, 1.14).name = `${name}.cabinFloorRearWing`;
    K.box(body, floorMat, sx * 0.85, floorY - 0.04, (-1.40 + 1.46) * 0.5, 0.58, 0.08, 2.86).name = `${name}.cabinFloorMidWing`;
    for (const [az, innerX, archR] of [[axleFrontZ, 0.55, 0.568], [axleRearZ, 0.72, 0.545]]) {
      K.box(body, floorMat, sx * (innerX + (halfW - 0.04 - innerX) * 0.5), 1.045, az, halfW - 0.04 - innerX, 0.05, archR * 2.02).name = `${name}.wheelhouseCap`;
      // Full-depth inner wheelhouse wall extending down to chassis frame (y = 0.44..1.05 m, 0 mm see-through gap!).
      K.box(body, iron, sx * innerX, 0.745, az, 0.03, 0.61, archR * 2.04).name = `${name}.wheelhouseInnerWall`;
      // Fore & aft lower wheel-well splash bulkheads sealing arch ends cleanly down to body skirt!
      for (const dz of [-1, 1]) {
        K.box(body, iron, sx * (innerX + (halfW - 0.04 - innerX) * 0.5), 0.54, az + dz * (archR + 0.01), halfW - 0.04 - innerX, 0.22, 0.024).name = `${name}.wheelhouseSplashEnd`;
      }
    }
  }

  // ── Bus Side Walls, Cut Semicircular Wheel Arches (C1!), 5 Glazed Passenger Bays & Rear Wall
  const winCenters = [-2.82, -1.56, -0.30, 0.96, 2.22];
  const wallT = 0.090;
  const busArches = [
    { cz: axleRearZ, cy: wheelR, rx: 0.545, ry: 0.545 },
    { cz: axleFrontZ, cy: wheelR, rx: 0.568, ry: 0.568 },
  ];
  for (const sx of [-1, 1]) {
    const wx = sx * (halfW - wallT / 2);
    if (sx < 0) {
      addArchSideWall(K, body, lowerPaint, {
        xCenter: wx, wallT, zMin: rearZ, zMax: frontZ, yBot: 0.46, yTop: waistY,
        arches: busArches, segs: 20, name: `${name}.sideLowerR`,
      });
    } else {
      addArchSideWall(K, body, lowerPaint, {
        xCenter: wx, wallT, zMin: rearZ, zMax: doorRearZ, yBot: 0.46, yTop: waistY,
        arches: busArches, segs: 20, name: `${name}.sideLowerL`,
      });
      K.roundedBox(body, lowerPaint, wx, (0.46 + waistY) * 0.5, (frontZ + doorFrontZ) * 0.5, wallT, waistY - 0.46, frontZ - doorFrontZ, { radius: 0.012, segments: 2 }).name = `${name}.sideFrontPostL`;
    }
    for (const [az, innerX, archR] of [[axleFrontZ, 0.55, 0.568], [axleRearZ, 0.72, 0.545]]) {
      const liner = shell(K, body, iron, (u, v) => {
        const a = lerp(0.02 * pi, 0.98 * pi, u);
        const x = sx * lerp(halfW - 0.02, innerX, v);
        return [x, wheelR + archR * sin(a), az + archR * cos(a)];
      }, { nu: 16, nv: 3, thickness: 0.020 });
      liner.name = `${name}.wheelArchLiner`;
      const archPts = [];
      for (let i = 0; i <= 16; i++) {
        const a = lerp(0.02 * pi, 0.98 * pi, i / 16);
        archPts.push([sx * (halfW - 0.008), wheelR + (archR + 0.006) * sin(a), az + (archR + 0.006) * cos(a)]);
      }
      sweep(K, body, chrome, archPts, { w: 0.042, t: 0.024, corner: 0.5, segments: 8 }).name = `${name}.wheelArchTrim`;
    }
    K.roundedBox(body, upperPaint, wx, (lintelY + roofBotY) * 0.5, 0, wallT, roofBotY - lintelY, frontZ - rearZ, { radius: 0.010, segments: 2 }).name = `${name}.sideUpper`;
    const trimLen = sx < 0 ? frontZ - rearZ : doorRearZ - rearZ;
    const trimZ = sx < 0 ? 0 : (doorRearZ + rearZ) * 0.5;
    K.box(body, chrome, sx * (halfW + 0.006), waistY - 0.02, trimZ, 0.016, 0.042, trimLen).name = `${name}.beltRail`;
    const rubSpans = sx < 0
      ? [[rearZ + 0.04, -2.52], [-1.40, 1.46], [2.58, frontZ - 0.04]]
      : [[rearZ + 0.04, -2.52], [-1.40, 1.46]];
    for (const [z0, z1] of rubSpans) {
      K.box(body, chrome, sx * (halfW + 0.006), 0.72, (z0 + z1) * 0.5, 0.016, 0.036, z1 - z0).name = `${name}.rubRail`;
    }

    K.box(body, upperPaint, wx, (waistY + lintelY) * 0.5, -3.55, wallT, lintelY - waistY, 0.34).name = `${name}.winPillarRearCorner`;
    const pillarZs = [-2.19, -0.93, 0.33, 1.59, 2.66, 3.60];
    for (const pz of pillarZs) {
      if (sx > 0 && pz > 2.68 && pz < 3.50) continue;
      K.box(body, upperPaint, wx, (waistY + lintelY) * 0.5, pz, wallT, lintelY - waistY, 0.16).name = `${name}.winPillar`;
    }
    for (const [wi, wz] of winCenters.entries()) {
      const isDoorAdj = sx > 0 && wi === winCenters.length - 1;
      const paneW = isDoorAdj ? 0.94 : 1.14;
      const paneZ = isDoorAdj ? 2.12 : wz;
      const pane = K.box(body, glass, sx * (halfW - 0.05), (waistY + lintelY) * 0.5, paneZ, 0.010, lintelY - waistY + 0.02, paneW);
      pane.name = `${name}.sideGlass`;
      pane.userData.nxNoOcclude = true;
      pane.userData.nxNoShadow = true;
    }
    if (sx < 0) {
      const drvSideGlass = K.box(body, glass, -(halfW - 0.05), (waistY + lintelY) * 0.5, 3.12, 0.010, lintelY - waistY + 0.02, 0.88);
      drvSideGlass.name = `${name}.driverSideGlass`;
      drvSideGlass.userData.nxNoOcclude = true;
      drvSideGlass.userData.nxNoShadow = true;
    }
  }

  // Rear wall with fully seated rear window (C1: 0 mm gap into rearLower/rearUpper/pillars!)
  K.roundedBox(body, lowerPaint, 0, (0.46 + waistY) * 0.5, rearZ + 0.045, halfW * 2, waistY - 0.46, 0.09, { radius: 0.018, segments: 2 }).name = `${name}.rearLower`;
  K.roundedBox(body, upperPaint, 0, (lintelY + roofBotY) * 0.5, rearZ + 0.045, halfW * 2, roofBotY - lintelY, 0.09, { radius: 0.014, segments: 2 }).name = `${name}.rearUpper`;
  const rearGlass = K.box(body, glass, 0, (waistY + lintelY) * 0.5, rearZ + 0.045, halfW * 2 - 0.14, lintelY - waistY + 0.04, 0.012);
  rearGlass.name = `${name}.rearGlass`;
  rearGlass.userData.nxNoOcclude = true;
  rearGlass.userData.nxNoShadow = true;

  // Front fascia, wide panoramic windscreen & ILLUMINATED HEADSIGN FLUSH INSIDE BROW BELOW ROOF!
  K.roundedBox(body, lowerPaint, 0, (0.46 + waistY) * 0.5, frontZ - 0.05, halfW * 2, waistY - 0.46, 0.12, { radius: 0.025, segments: 2 }).name = `${name}.frontLower`;
  K.roundedBox(body, upperPaint, 0, (lintelY + roofBotY) * 0.5, frontZ - 0.05, halfW * 2 - 0.04, roofBotY - lintelY, 0.12, { radius: 0.018, segments: 2 }).name = `${name}.frontBrow`;
  const busWS = K.box(body, glass, 0, (waistY + lintelY) * 0.5, frontZ - 0.04, halfW * 2 - 0.14, lintelY - waistY + 0.04, 0.012);
  busWS.name = `${name}.windscreen`;
  busWS.userData.nxNoOcclude = true;
  busWS.userData.nxNoShadow = true;
  K.box(body, chrome, 0, (waistY + lintelY) * 0.5, frontZ - 0.03, 0.032, lintelY - waistY + 0.04, 0.032).name = `${name}.wsDivider`;

  const headY = 2.575;
  const headW = 1.24;
  const headH = 0.210;
  K.roundedBox(body, iron, 0, headY, frontZ + 0.018, headW, headH, 0.044, { radius: 0.008, segments: 2 }).name = `${name}.headsignBox`;
  const hsGeo = new T.BoxGeometry(headW - 0.04, headH - 0.036, 0.008);
  K.ensureOutward(hsGeo);
  const hsPlaque = K.solid(K.mesh(body, hsGeo, headsignMat, 0, headY, frontZ + 0.042));
  hsPlaque.name = `${name}.headsignFace`;

  cushion(K, body, roofPaint, [0, roofBotY - 0.010, 0], [halfW * 2 - 0.04, 0.155, frontZ - rearZ - 0.04], {
    radius: 0.065, crown: 0.045, detail: 1,
  }).name = `${name}.busRoof`;

  // Chrome front/rear bumpers firmly bracketed into body (C1: 0 mm gap!)
  K.roundedBox(body, chrome, 0, 0.50, frontZ + 0.07, halfW * 2 + 0.04, 0.14, 0.10, { radius: 0.024, segments: 2 }).name = `${name}.bumperFront`;
  K.roundedBox(body, chrome, 0, 0.50, rearZ - 0.07, halfW * 2 + 0.04, 0.14, 0.10, { radius: 0.024, segments: 2 }).name = `${name}.bumperRear`;
  for (const bx of [-0.66, 0.66]) {
    K.box(body, iron, bx, 0.50, frontZ - 0.04, 0.06, 0.07, 0.28).name = `${name}.bumperBracketFront`;
    K.box(body, iron, bx, 0.50, rearZ + 0.04, 0.06, 0.07, 0.28).name = `${name}.bumperBracketRear`;
  }
  K.roundedBox(body, iron, 0, 0.88, frontZ + 0.015, 0.96, 0.28, 0.04, { radius: 0.015, segments: 2 }).name = `${name}.frontGrille`;
  for (let i = -3; i <= 3; i++) {
    K.box(body, chrome, 0, 0.88 + i * 0.036, frontZ + 0.038, 0.88, 0.014, 0.016).name = `${name}.grilleBar`;
  }
  for (const sx of [-1, 1]) {
    const hl = K.cyl(body, chrome, sx * 0.84, 0.92, frontZ + 0.015, 0.115, 0.05, 20);
    hl.rotation.x = pi / 2;
    hl.name = `${name}.headlamp`;
    const lens = K.cyl(body, lampLens, sx * 0.84, 0.92, frontZ + 0.042, 0.096, 0.014, 20);
    lens.rotation.x = pi / 2;
    lens.name = `${name}.headlampLens`;
    K.roundedBox(body, ruby, sx * 0.94, 0.94, rearZ - 0.01, 0.11, 0.24, 0.04, { radius: 0.012, segments: 2 }).name = `${name}.rearTail`;
    K.roundedBox(body, amber, sx * 0.94, 0.76, rearZ - 0.01, 0.11, 0.09, 0.04, { radius: 0.010, segments: 2 }).name = `${name}.rearTurn`;
  }

  // ── Folding Bi-Fold Entry Doors (+X) & 2-Riser Recessed Boarding Steps ───
  K.roundedBox(body, iron, halfW - 0.18, stepY - 0.02, (doorFrontZ + doorRearZ) * 0.5, 0.34, 0.04, doorW - 0.04, { radius: 0.006, segments: 2 }).name = `${name}.entryStep1`;
  K.roundedBox(body, iron, halfW - 0.38, 0.56 - 0.02, (doorFrontZ + doorRearZ) * 0.5, 0.32, 0.04, doorW - 0.04, { radius: 0.006, segments: 2 }).name = `${name}.entryStep2`;
  // Step riser kick-plates & fore/aft step-well bulkhead closures sealing the front end under the bumper (0 mm open hole!).
  K.box(body, iron, halfW - 0.32, (stepY + 0.56) * 0.5 - 0.02, (doorFrontZ + doorRearZ) * 0.5, 0.04, 0.24, doorW - 0.04).name = `${name}.entryRiser1`;
  K.box(body, iron, halfW - 0.50, (0.56 + floorY) * 0.5 - 0.02, (doorFrontZ + doorRearZ) * 0.5, 0.04, 0.24, doorW - 0.04).name = `${name}.entryRiser2`;
  K.box(body, iron, halfW - 0.27, (stepY - 0.02 + floorY) * 0.5, doorFrontZ - 0.015, 0.52, floorY - stepY + 0.06, 0.032).name = `${name}.stepWellFrontBulkhead`;
  K.box(body, iron, halfW - 0.27, (stepY - 0.02 + floorY) * 0.5, doorRearZ + 0.015, 0.52, floorY - stepY + 0.06, 0.032).name = `${name}.stepWellRearBulkhead`;
  K.rod(body, chrome, [halfW - 0.10, stepY - 0.02, doorRearZ + 0.05], [halfW - 0.10, lintelY + 0.04, doorRearZ + 0.05], 0.018, 10).name = `${name}.entryGrabPole`;

  const leafW = doorW * 0.5 - 0.01;
  const leafH = lintelY - stepY;
  const busDoorFront = K.dynamic(body, `${name}.doorLeafFront`, halfW - 0.04, stepY, doorFrontZ);
  const busDoorRear = K.dynamic(body, `${name}.doorLeafRear`, halfW - 0.04, stepY, doorRearZ);
  for (const [leaf, sz, tag] of [[busDoorFront, -1, 'F'], [busDoorRear, 1, 'R']]) {
    const zMid = sz * leafW * 0.5;
    K.roundedBox(leaf, lowerPaint, 0, (waistY - stepY) * 0.5, zMid, 0.052, waistY - stepY, leafW, { radius: 0.008, segments: 2 }).name = `${name}.doorLeafLow${tag}`;
    K.box(leaf, upperPaint, 0, leafH - 0.06, zMid, 0.048, 0.12, leafW).name = `${name}.doorLeafTop${tag}`;
    K.box(leaf, upperPaint, 0, (waistY + lintelY) * 0.5 - stepY, sz * 0.03, 0.048, lintelY - waistY, 0.06).name = `${name}.doorLeafStileA${tag}`;
    K.box(leaf, upperPaint, 0, (waistY + lintelY) * 0.5 - stepY, sz * (leafW - 0.03), 0.048, lintelY - waistY, 0.06).name = `${name}.doorLeafStileB${tag}`;
    const dg = K.box(leaf, glass, 0, (waistY + lintelY - 0.06) * 0.5 - stepY, zMid, 0.008, lintelY - waistY - 0.08, leafW - 0.08);
    dg.name = `${name}.doorLeafGlass${tag}`;
    dg.userData.nxNoOcclude = true;
    dg.userData.nxNoShadow = true;
  }

  // ── Visible Full Interior: Driver Cockpit (C1: solidly joined, ergonomic clearance!), 8 Twin Seats & Overhead Grab Poles
  const seatTopY = floorY + 0.440; // 1.220 m above ground
  K.roundedBox(body, iron, -0.58, 1.32, 3.54, 0.96, 0.24, 0.40, { radius: 0.025, segments: 2 }).name = `${name}.driverDash`;
  K.boxOn(body, iron, -0.58, floorY - 0.02, 3.48, 0.72, 1.24 - floorY, 0.26).name = `${name}.driverDashPed`;
  const swCenter = [-0.62, 1.68, 3.34];
  K.rod(body, iron, [-0.62, 1.12, 3.52], swCenter, 0.024, 10).name = `${name}.steerColumn`;
  const swGroup = K.anchor(body, `${name}.steeringWheelGroup`, swCenter[0], swCenter[1], swCenter[2]);
  swGroup.rotation.x = 0.42;
  const swRim = K.ring(swGroup, rubber, 0, 0, 0, 0.235, 0.016, 28, 10);
  swRim.rotation.x = 0;
  swRim.name = `${name}.steerRim`;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * tau - pi / 2;
    K.rod(swGroup, chrome, [0, 0, 0], [0.228 * cos(a), 0.228 * sin(a), 0], 0.008, 8).name = `${name}.steerSpoke`;
  }
  const steeringRimLAnchor = gripAnchor(K, swGroup, `${name}.steeringRimL`, 0.235 * cos(0.25), 0.235 * sin(0.25), 0, 'handle_grip');
  const steeringRimRAnchor = gripAnchor(K, swGroup, `${name}.steeringRimR`, -0.235 * cos(0.25), 0.235 * sin(0.25), 0, 'handle_grip');
  // C1: Driver seat pedestal + backrest solidly overlapping driverSeatCushion (z=2.72 gives clean chest/thigh clearance from steerRim!).
  K.boxOn(body, iron, -0.62, floorY - 0.02, 2.72, 0.36, seatTopY - floorY - 0.06, 0.34).name = `${name}.driverSeatPed`;
  cushion(K, body, seatCloth, [-0.62, seatTopY - 0.10, 2.72], [0.48, 0.10, 0.44], { radius: 0.028, crown: 0.010, detail: 1 }).name = `${name}.driverSeatCushion`;
  cushion(K, body, seatCloth, [-0.62, seatTopY - 0.02, 2.54], [0.46, 0.52, 0.10], { radius: 0.026, crown: 0.008, detail: 1 }).name = `${name}.driverSeatBack`;

  // 4 rows x 2 sides of twin passenger seats + stanchions + roof-bracketed overhead grab poles (C1: 0 mm gap!)
  const seatAnchors = [];
  const rowZs = [-2.68, -1.42, -0.16, 1.10];
  for (const sx of [-1, 1]) {
    const bx = sx * 0.68;
    K.rod(body, chrome, [sx * 0.44, 2.44, -3.20], [sx * 0.44, 2.44, 2.40], 0.015, 10).name = `${name}.overheadPole`;
    for (const hz of [-2.60, 0, 2.20]) {
      K.rod(body, chrome, [sx * 0.44, 2.44, hz], [sx * 0.44, roofBotY + 0.04, hz], 0.012, 8).name = `${name}.overheadPoleBracket`;
    }
    for (const [ri, rz] of rowZs.entries()) {
      cushion(K, body, seatCloth, [bx, seatTopY - 0.10, rz], [0.80, 0.10, 0.44], { radius: 0.028, crown: 0.010, detail: 1 }).name = `${name}.passSeatCushion`;
      cushion(K, body, seatCloth, [bx, seatTopY - 0.02, rz - 0.18], [0.80, 0.50, 0.10], { radius: 0.026, crown: 0.008, detail: 1 }).name = `${name}.passSeatBack`;
      K.boxOn(body, iron, bx, floorY - 0.02, rz, 0.64, seatTopY - floorY - 0.06, 0.08).name = `${name}.passSeatLeg`;
      K.rod(body, chrome, [sx * 0.30, seatTopY + 0.44, rz - 0.18], [sx * 0.44, 2.44, rz - 0.18], 0.013, 8).name = `${name}.stanchion`;
      seatAnchors.push(K.anchor(body, `${name}.seat.${sx > 0 ? 'L' : 'R'}${ri}`, bx, seatTopY, rz));
    }
  }
  markSubtreeNoBake(sprung);

  // ── Pure Mechanical Setters ──────────────────────────────────────────────
  const setDoorsOpen = (u) => {
    assertFinite(u, 'u', 'cityBus.setDoorsOpen');
    const t = clamp(u, 0, 1);
    const a = t * 84 * DEG;
    busDoorFront.rotation.y = -a;
    busDoorRear.rotation.y = a;
  };
  const setRoll = (rad) => {
    assertFinite(rad, 'rad', 'cityBus.setRoll');
    for (const w of wheels) w.rotation.x = rad;
  };
  const setSteer = (rad) => {
    assertFinite(rad, 'rad', 'cityBus.setSteer');
    const a = clamp(rad, -0.52, 0.52);
    const L = axleFrontZ - axleRearZ;
    const W = trackHalfX * 2;
    const tanA = Math.tan(a);
    for (const { sx, hub } of frontSteerPivots) {
      hub.rotation.y = Math.abs(tanA) < 1e-6 ? 0 : Math.atan((L * tanA) / Math.max(0.5, L - sx * 0.5 * W * tanA));
    }
    swGroup.rotation.z = -a * 2.8;
  };
  const setSuspension = (pitch = 0, roll = 0, heave = 0) => {
    assertFinite(pitch, 'pitch', 'cityBus.setSuspension');
    sprung.rotation.order = 'YXZ';
    sprung.rotation.set(clamp(pitch, -0.08, 0.08), 0, clamp(roll, -0.10, 0.10));
    sprung.position.y = wheelR + clamp(heave, -0.05, 0.05);
  };
  setDoorsOpen(o.doorsOpen ?? 0);
  if (o.roll !== undefined) setRoll(o.roll);
  if (o.steer !== undefined) setSteer(o.steer);

  // ── Anchors & Physical Tagging ───────────────────────────────────────────
  const doorAnchor = K.anchor(body, `${name}.door`, halfW - 0.04, floorY, (doorFrontZ + doorRearZ) * 0.5);
  const stepAnchor = K.anchor(body, `${name}.step`, halfW - 0.18, stepY + 0.002, (doorFrontZ + doorRearZ) * 0.5);
  const grabRailAnchor = gripAnchor(K, body, `${name}.grabRail`, halfW - 0.10, 1.32, doorRearZ + 0.05, 'handle_grip');
  const driverSeatAnchor = K.anchor(body, `${name}.driverSeat`, -0.62, seatTopY, 2.72);
  const steeringWheelAnchor = gripAnchor(K, swGroup, `${name}.steeringWheel`, 0, 0.235, 0, 'handle_grip');

  const solids = [
    solidSpan('body', -halfW, halfW, 0.34, roofTopY, rearZ, frontZ),
  ];
  tagFurniture(g, {
    id: name, kind: 'city_bus', solids, grounded: true,
    ...bodySpec(g, VEHICLE_VARIANTS['roof.city_bus']),
  });
  tagAnchors(g, {
    seat: {
      node: body, at: [-0.62, seatTopY, 2.72], y: [0, 1, 0], z: [0, 0, 1],
      height: seatTopY, width: 0.48, depth: 0.44, sitters: 1, legless: false,
      pitch: 0.02, backPitch: 0.08, backHeight: 0.50, armHeight: null,
    },
    grips: [
      barGrip(grabRailAnchor, 'grabRail', [0, 0, 0], [0, 1, 0], [0.4, 0, -1], 0.018, 0.85, 'support'),
      makeGripFrame(swGroup, [0, 0.235, 0], { y: [1, 0, 0], z: [0, 0, -1], radius: 0.017, length: 0.14, hands: 2, handPose: 'handle_grip', name: 'steeringWheel' }),
      ...rimGrips(steeringRimLAnchor, steeringRimRAnchor, 0.016),
    ],
    rest: [
      { node: body, at: [halfW - 0.18, stepY + 0.002, (doorFrontZ + doorRearZ) * 0.5], y: [0, 1, 0], z: [1, 0, 0], kind: 'foot', width: 0.82, depth: 0.34, name: 'step' },
    ],
  });

  return expose(
    g,
    { setDoorsOpen, setRoll, setSteer, setSuspension },
    {
      door: doorAnchor, step: stepAnchor, grabRail: grabRailAnchor,
      driverSeat: driverSeatAnchor, steeringWheel: steeringWheelAnchor,
      steeringRimL: steeringRimLAnchor, steeringRimR: steeringRimRAnchor,
      seats: seatAnchors, wheels, sprung,
    },
    { era: [1955, null], wheelbase: axleFrontZ - axleRearZ, wheelRadius: wheelR, floorY, stepY, seatY: seatTopY },
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// 10. HARBOR LAUNCH (era: 1895 .. present — Wooden Commuter Motorboat / Ferry)
// ═════════════════════════════════════════════════════════════════════════════

/**
 * Classic varnished-teak & ivory wooden harbor commuter launch / motor ferry boat with
 * displacement hull & navy waterline stripe, forward glazed mahogany wheelhouse cabin
 * with brass helm wheel & navigation lamps, aft open teak passenger cockpit with side
 * bench seating, brass perimeter railing with explicit `+X` side boarding gap & step,
 * and stern 3-blade bronze propeller (`setPropellerSpin(rad)`) + rudder (`setRudder(rad)`).
 * Grounded flush on oak keel & bilge runners at `y = 0.000 m`.
 */
export function createHarborLaunch(K, parent, opts = {}) {
  const o = assertOpts(opts, 'createHarborLaunch');
  assertHexOptional(o.hullColor, 'hullColor', 'createHarborLaunch');
  const name = uid('HarborLaunch', o.name);
  const g = seat(K.anchor(parent, name), o);

  const hullWhite = makeEnamelMaterial(K, o.hullColor || '#E4DDD0', 'vehicle.launch.hull', { roughness: 0.34, metalness: 0.10, seed: 251 });
  const bootNavy = makeEnamelMaterial(K, '#213B52', 'vehicle.launch.navy', { roughness: 0.38, metalness: 0.14, seed: 257 });
  const mahogany = makeWoodPlankMaterial(K, '#6E3F24', 'vehicle.launch.mahogany', { roughness: 0.46, planks: 6, seed: 263 });
  const teakDeck = makeWoodPlankMaterial(K, '#946B43', 'vehicle.launch.teak', { roughness: 0.62, planks: 10, seed: 269 });
  const roofCream = makeEnamelMaterial(K, '#DDD5C4', 'vehicle.launch.roof', { roughness: 0.44, metalness: 0.08, seed: 271 });
  const brass = K.m.brass;
  const glass = K.m.clearGlass;
  const lampGlow = K.m.gasGlow;
  const ruby = K.mat('#A82020', 0.24, 0.10, { name: 'vehicle.launch.port' });
  const emerald = K.mat('#207A48', 0.24, 0.10, { name: 'vehicle.launch.stbd' });

  // Dimensions: LOA = 4.86 m (z in [-2.40, +2.46]), Beam = 1.68 m, grounded flush at y = 0.000 m!
  const halfLen = 2.400;
  const maxHalfBeam = 0.835;
  const deckY = 0.260;

  function launchHullPoint(u, v, side = 1, off = 0) {
    const z = lerp(-halfLen, halfLen, u);
    const bowTaper = u > 0.66 ? Math.pow(Math.max(0, 1 - (u - 0.66) / 0.34), 0.64) : 1.0;
    const sternTaper = u < 0.24 ? lerp(0.84, 1.0, Math.pow(u / 0.24, 0.7)) : 1.0;
    const beam = Math.max(0.025, maxHalfBeam * Math.min(bowTaper, sternTaper));
    const sheerY = 0.720 + 0.185 * Math.pow(Math.max(0, (u - 0.50) / 0.50), 1.9) + 0.03 * Math.pow(Math.max(0, (0.50 - u) / 0.50), 2);
    const baseY = 0.045 + 0.06 * Math.pow(Math.max(0, (u - 0.70) / 0.30), 2);
    // Broad flat-floored displacement commuter launch bilge so interior deck & seats fit cleanly inside!
    const wProfile = Math.pow(v, 0.34) * beam + 0.024 * Math.sin(v * pi) * Math.min(bowTaper, sternTaper);
    const yProfile = lerp(baseY, sheerY, Math.pow(v, 1.18));
    return [side * (wProfile + off), yProfile, z];
  }

  function launchHullHalfWidthAtY(u, targetY, off = -0.04) {
    const sheerY = 0.720 + 0.185 * Math.pow(Math.max(0, (u - 0.50) / 0.50), 1.9) + 0.03 * Math.pow(Math.max(0, (0.50 - u) / 0.50), 2);
    const baseY = 0.045 + 0.06 * Math.pow(Math.max(0, (u - 0.70) / 0.30), 2);
    const t = clamp((targetY - baseY) / Math.max(0.05, sheerY - baseY), 0.04, 1.0);
    const v = Math.pow(t, 1 / 1.18);
    return Math.max(0.04, launchHullPoint(u, v, 1, off)[0]);
  }

  // ── Displacement Hull Sides (Navy Boot-Top + Crisp Crimson Waterline C6 + Ivory Topsides)
  for (const side of [-1, 1]) {
    const lowerHull = shell(K, g, bootNavy, (u, t) => launchHullPoint(u, lerp(0, 0.34, t), side, 0), { nu: 26, nv: 6, thickness: 0.024 });
    lowerHull.name = `${name}.hullLower${side > 0 ? 'L' : 'R'}`;
    const upperHull = shell(K, g, hullWhite, (u, t) => launchHullPoint(u, lerp(0.32, 1.0, t), side, 0.002), { nu: 26, nv: 8, thickness: 0.024 });
    upperHull.name = `${name}.hullUpper${side > 0 ? 'L' : 'R'}`;
    // C5 & C6: Conformal crimson boot-top waterline band matching hull nu=26 with uniform proud offset (zero chord graze from stem to stern!).
    const wlBand = shell(K, g, ruby, (u, t) => launchHullPoint(u, lerp(0.305, 0.365, t), side, 0.017), { nu: 26, nv: 3, thickness: 0.012 });
    wlBand.name = `${name}.waterlineStripe`;
    const railPts = [];
    for (let i = 0; i <= 22; i++) railPts.push(launchHullPoint(i / 22, 1.0, side, 0.016));
    sweep(K, g, mahogany, railPts, { w: 0.045, t: 0.042, corner: 0.4, segments: 10 }).name = `${name}.sheerRail`;
  }

  // Oak keel & hull-hugging curved bilge skids with flush midship beaching webs (C1: 0 mm gap, stable on y = 0.000 m!)
  K.roundedBox(g, mahogany, 0, 0.032, -0.08, 0.095, 0.064, 4.30, { radius: 0.008, segments: 2 }).name = `${name}.keel`;
  for (const sx of [-1, 1]) {
    const skidPts = [];
    for (let i = 0; i <= 14; i++) {
      const u = lerp(0.22, 0.72, i / 14);
      const hp = launchHullPoint(u, 0.14, sx, 0.002);
      skidPts.push([hp[0], Math.max(0.022, hp[1] - 0.006), hp[2]]);
    }
    sweep(K, g, mahogany, skidPts, { w: 0.040, t: 0.032, corner: 0.3, segments: 8 }).name = `${name}.bilgeSkid`;
    const hpMid = launchHullPoint(0.46, 0.14, sx, 0.002);
    K.boxOn(g, mahogany, hpMid[0], 0.0, -0.18, 0.044, hpMid[1] + 0.016, 1.80).name = `${name}.bilgeSkidWeb`;
  }
  const stemPts = curve([[0, 0.055, 2.04], [0, 0.24, 2.34], [0, 0.56, 2.43], [0, 0.915, 2.46]], 14);
  sweep(K, g, mahogany, stemPts, { w: 0.065, t: 0.075, corner: 0.35, segments: 10 }).name = `${name}.stemPost`;
  const transomPts = [];
  for (let i = 0; i <= 10; i++) { const p = launchHullPoint(0, i / 10, 1, 0.01); transomPts.push([p[0], p[1]]); }
  for (let i = 10; i >= 0; i--) { const p = launchHullPoint(0, i / 10, -1, 0.01); transomPts.push([p[0], p[1]]); }
  board(K, g, mahogany, transomPts, -halfLen + 0.025, 0.045, [], 0.004).name = `${name}.transom`;

  // C1 & C6: Contoured teak cockpit deck sized to the inner hull beam at the SLAB BOTTOM (deckY - 0.026) so 0 mm pokes out!
  const cockpitDeckPts = [];
  for (let i = 0; i <= 20; i++) {
    const u = lerp(0.008, 0.80, i / 20);
    cockpitDeckPts.push([launchHullHalfWidthAtY(u, deckY - 0.026, -0.005), lerp(-halfLen, halfLen, u)]);
  }
  for (let i = 20; i >= 0; i--) {
    const u = lerp(0.008, 0.80, i / 20);
    cockpitDeckPts.push([-launchHullHalfWidthAtY(u, deckY - 0.026, -0.005), lerp(-halfLen, halfLen, u)]);
  }
  K.extrudePlan(g, teakDeck, cockpitDeckPts, deckY - 0.026, deckY).name = `${name}.cockpitDeck`;
  const foreDeckPts = [];
  for (let i = 0; i <= 10; i++) {
    const u = lerp(0.74, 0.985, i / 10);
    foreDeckPts.push([launchHullHalfWidthAtY(u, 0.74, -0.008), lerp(-halfLen, halfLen, u)]);
  }
  for (let i = 10; i >= 0; i--) {
    const u = lerp(0.74, 0.985, i / 10);
    foreDeckPts.push([-launchHullHalfWidthAtY(u, 0.74, -0.008), lerp(-halfLen, halfLen, u)]);
  }
  K.extrudePlan(g, teakDeck, foreDeckPts, 0.74, 0.785).name = `${name}.foreDeck`;
  K.cylOn(g, brass, 0, 0.785, 2.02, 0.028, 0.095, 12).name = `${name}.bowBollard`;
  K.cyl(g, brass, 0, 0.855, 2.02, 0.014, 0.14, 10).rotation.z = pi / 2;

  // ── Forward Glazed Mahogany Wheelhouse Cabin (Full 0.64 m width aft of z=0.76 for helmsman, tapered cleanly forward inside bow sheer!)
  const cabHalfW = 0.64;
  const cabFrontHalfW = 0.50;
  const cabBotY = 0.745;
  const cabSillY = 1.18;
  const cabTopY = 1.92; // C2: raised +200 mm so 1.72 m helmsman fits with full headroom!
  const cabHalfWAtZ = (z) => lerp(cabHalfW, cabFrontHalfW, clamp((z - 0.76) / (1.36 - 0.76), 0, 1));
  for (const sx of [-1, 1]) {
    // C6: Varnished teak side-deck walkways sealing the opening between tapered cabinSideLow & hull sheer (0 mm poke-through!).
    const walkPts = [];
    for (let i = 0; i <= 10; i++) {
      const u = lerp(0.49, 0.77, i / 10);
      const z = lerp(-halfLen, halfLen, u);
      walkPts.push([sx * launchHullHalfWidthAtY(u, cabBotY - 0.035, -0.008), z]);
    }
    for (let i = 10; i >= 0; i--) {
      const u = lerp(0.49, 0.77, i / 10);
      const z = lerp(-halfLen, halfLen, u);
      walkPts.push([sx * (cabHalfWAtZ(z) - 0.06), z]);
    }
    K.extrudePlan(g, teakDeck, walkPts, cabBotY - 0.035, cabBotY + 0.018).name = `${name}.sideWalkway`;
    // Tapered cabin lower side coaming, header & glass following bow hull lines cleanly inside the sheer rail!
    const lowWall = shell(K, g, mahogany, (u, v) => {
      const z = lerp(-0.02, 1.37, u);
      const x = sx * (cabHalfWAtZ(z) - 0.03);
      return [x, lerp(cabBotY, cabSillY, v), z];
    }, { nu: 12, nv: 2, thickness: 0.058 });
    lowWall.name = `${name}.cabinSideLow`;
    for (const cz of [0.00, 0.74, 1.35]) {
      K.box(g, mahogany, sx * (cabHalfWAtZ(cz) - 0.03), (cabSillY + cabTopY) * 0.5, cz, 0.06, cabTopY - cabSillY, 0.08).name = `${name}.cabinPost`;
    }
    const topWall = shell(K, g, mahogany, (u, v) => {
      const z = lerp(-0.02, 1.37, u);
      const x = sx * (cabHalfWAtZ(z) - 0.03);
      return [x, lerp(cabTopY - 0.08, cabTopY, v), z];
    }, { nu: 12, nv: 2, thickness: 0.058 });
    topWall.name = `${name}.cabinHeader`;
    const cGlass = shell(K, g, glass, (u, v) => {
      const z = lerp(0.03, 1.32, u);
      const x = sx * (cabHalfWAtZ(z) - 0.03);
      return [x, lerp(cabSillY, cabTopY - 0.07, v), z];
    }, { nu: 10, nv: 2, thickness: 0.008 });
    cGlass.name = `${name}.cabinSideGlass`;
    cGlass.userData.nxNoOcclude = true;
    cGlass.userData.nxNoShadow = true;
    const navX = cabHalfWAtZ(1.24) + 0.030;
    K.box(g, brass, sx * navX, cabTopY - 0.02, 1.24, 0.065, 0.09, 0.09).name = `${name}.navHousing`;
    K.box(g, sx > 0 ? ruby : emerald, sx * (navX + 0.010), cabTopY - 0.02, 1.288, 0.04, 0.06, 0.015).name = `${name}.navLens`;
  }
  K.box(g, mahogany, 0, (cabBotY + cabSillY) * 0.5, 1.36, cabFrontHalfW * 2, cabSillY - cabBotY, 0.06).name = `${name}.cabinFrontLow`;
  K.box(g, mahogany, 0, cabTopY - 0.04, 1.36, cabFrontHalfW * 2, 0.08, 0.06).name = `${name}.cabinFrontHead`;
  K.box(g, mahogany, 0, (cabSillY + cabTopY) * 0.5, 1.36, 0.06, cabTopY - cabSillY, 0.06).name = `${name}.cabinFrontCenterPost`;
  const frontCabGlass = K.box(g, glass, 0, (cabSillY + cabTopY - 0.04) * 0.5, 1.36, cabFrontHalfW * 2 - 0.12, cabTopY - cabSillY - 0.04, 0.008);
  frontCabGlass.name = `${name}.cabinFrontGlass`;
  frontCabGlass.userData.nxNoOcclude = true;
  frontCabGlass.userData.nxNoShadow = true;
  cushion(K, g, roofCream, [0, cabTopY - 0.01, 0.68], [cabHalfW * 2 + 0.10, 0.075, 1.54], {
    radius: 0.026, crown: 0.040, detail: 1,
    bend: ([x, y, z]) => {
      const f = clamp((z - 0.76) / (1.45 - 0.76), 0, 1);
      const scaleX = lerp(1.0, (cabFrontHalfW + 0.06) / (cabHalfW + 0.05), f);
      return [x * scaleX, y, z];
    },
  }).name = `${name}.cabinRoof`;
  K.cylOn(g, brass, 0, cabTopY + 0.07, 1.04, 0.014, 0.16, 10).name = `${name}.mastPost`;
  K.egg(g, lampGlow, 0, cabTopY + 0.245, 1.04, 0.032, 0.038, 0.032, 10).name = `${name}.mastLight`;

  // C2 & C1: Helm wheel raised & console forward so shins/thighs clear spokes & foredeck cleanly!
  K.roundedBox(g, mahogany, 0.22, 0.62, 1.24, 0.46, 0.76, 0.24, { radius: 0.015, segments: 2 }).name = `${name}.helmConsole`;
  const helmCenter = [0.22, 1.10, 1.06];
  K.rod(g, brass, [0.22, 0.96, 1.24], helmCenter, 0.018, 10).name = `${name}.helmShaft`;
  const helmGroup = K.anchor(g, `${name}.helmGroup`, helmCenter[0], helmCenter[1], helmCenter[2]);
  helmGroup.rotation.x = 0.24;
  const helmRim = K.ring(helmGroup, mahogany, 0, 0, 0, 0.185, 0.015, 24, 10);
  helmRim.rotation.x = 0;
  helmRim.name = `${name}.helmRim`;
  for (let i = 0; i < 6; i++) {
    const a = (i / 6) * tau;
    K.rod(helmGroup, brass, [0, 0, 0], [0.220 * cos(a), 0.220 * sin(a), 0], 0.008, 8).name = `${name}.helmSpoke`;
  }
  const steeringRimLAnchor = gripAnchor(K, helmGroup, `${name}.steeringRimL`, 0.185 * cos(0.25), 0.185 * sin(0.25), 0, 'handle_grip');
  const steeringRimRAnchor = gripAnchor(K, helmGroup, `${name}.steeringRimR`, -0.185 * cos(0.25), 0.185 * sin(0.25), 0, 'handle_grip');
  const helmsSeatY = deckY + 0.44; // 0.700 m
  K.roundedBox(g, teakDeck, 0.22, helmsSeatY - 0.015, 0.46, 0.42, 0.032, 0.34, { radius: 0.008, segments: 2 }).name = `${name}.helmBench`;
  K.cylOn(g, brass, 0.22, deckY - 0.01, 0.46, 0.028, helmsSeatY - deckY, 12).name = `${name}.helmPedestal`;

  // ── Aft Open Passenger Cockpit: Teak Side Benches, Supported Boarding Step & Brass Railing
  const benchY = deckY + 0.38; // 0.640 m above ground
  const seatAnchors = [];
  for (const sx of [-1, 1]) {
    const benchZ0 = -2.14;
    const benchZ1 = sx > 0 ? -0.78 : -0.14;
    const benchL = benchZ1 - benchZ0;
    const benchMid = (benchZ0 + benchZ1) * 0.5;
    K.roundedBox(g, teakDeck, sx * 0.50, benchY - 0.015, benchMid, 0.30, 0.032, benchL, { radius: 0.006, segments: 2 }).name = `${name}.cockpitBench`;
    K.boxOn(g, mahogany, sx * 0.42, deckY - 0.01, benchZ0 + 0.16, 0.18, benchY - deckY, 0.04).name = `${name}.benchLegA`;
    K.boxOn(g, mahogany, sx * 0.42, deckY - 0.01, benchZ1 - 0.16, 0.18, benchY - deckY, 0.04).name = `${name}.benchLegB`;
    seatAnchors.push(K.anchor(g, `${name}.seat.${sx > 0 ? 'L' : 'R'}0`, sx * 0.50, benchY, benchMid));
  }
  K.roundedBox(g, teakDeck, 0, benchY - 0.015, -2.14, 1.12, 0.032, 0.32, { radius: 0.006, segments: 2 }).name = `${name}.sternBench`;
  seatAnchors.push(K.anchor(g, `${name}.seat.Stern`, 0, benchY, -2.14));

  // C1: Boarding step firmly legged onto cockpitDeck (0 mm gap!) & sheer-following brass stanchions embedded into sheerRail!
  const stepY = 0.50;
  K.roundedBox(g, teakDeck, 0.60, stepY - 0.015, -0.44, 0.22, 0.030, 0.52, { radius: 0.005, segments: 2 }).name = `${name}.boardStep`;
  for (const sz of [-0.62, -0.26]) {
    K.boxOn(g, mahogany, 0.56, deckY - 0.01, sz, 0.14, stepY - deckY, 0.036).name = `${name}.boardStepLeg`;
  }
  for (const sx of [-1, 1]) {
    const postZs = sx > 0 ? [-2.22, -1.48, -0.80] : [-2.22, -1.48, -0.76, -0.06];
    const topPts = [];
    for (const pz of postZs) {
      const u = clamp((pz + halfLen) / (2 * halfLen), 0, 1);
      const gp = launchHullPoint(u, 1.0, sx, -0.015);
      K.cylOn(g, brass, gp[0], gp[1] - 0.030, gp[2], 0.012, 0.275, 8).name = `${name}.railPost`;
      topPts.push([gp[0], gp[1] + 0.240, gp[2]]);
    }
    sweep(K, g, brass, topPts, { r: 0.012, segments: 8 }).name = `${name}.railTop`;
  }
  // C1: Vertical brass boarding grab pole with top & bottom brackets into cabinSideLow/cabinPost (0 mm gap!).
  K.rod(g, brass, [0.66, 0.72, -0.02], [0.66, 1.66, -0.02], 0.014, 10).name = `${name}.boardGrabRail`;
  for (const gy of [0.80, 1.58]) {
    K.rod(g, brass, [0.60, gy, 0.00], [0.66, gy, -0.02], 0.010, 8).name = `${name}.boardGrabBracket`;
  }

  // ── Stern 3-Blade Bronze Propeller (with Drive Shaft!) & Hinged Rudder (with Rudder Stock!)
  K.rod(g, brass, [0, 0.24, -1.55], [0, 0.145, -2.22], 0.016, 10).name = `${name}.propShaft`;
  const propPivot = K.dynamic(g, `${name}.propeller`, 0, 0.145, -2.22);
  const propHub = K.cyl(propPivot, brass, 0, 0, 0, 0.026, 0.09, 12);
  propHub.rotation.x = pi / 2;
  propHub.name = `${name}.propHub`;
  for (let i = 0; i < 3; i++) {
    const a = (i / 3) * tau;
    const bGrp = K.anchor(propPivot, `${name}.bladeGrp${i}`, 0, 0, 0);
    bGrp.rotation.z = a;
    const blade = K.egg(bGrp, brass, 0, 0.068, 0, 0.032, 0.056, 0.008, 10);
    blade.rotation.y = 0.42;
    blade.name = `${name}.propBlade`;
  }
  markSubtreeNoBake(propPivot);

  const rudderPivot = K.dynamic(g, `${name}.rudder`, 0, 0.24, -2.38);
  K.roundedBox(rudderPivot, mahogany, 0, 0, -0.11, 0.032, 0.34, 0.22, { radius: 0.006, segments: 2 }).name = `${name}.rudderBlade`;
  K.cyl(rudderPivot, brass, 0, 0.14, 0, 0.014, 0.44, 10).name = `${name}.rudderStock`;
  markSubtreeNoBake(rudderPivot);

  // ── Pure Mechanical Setters ──────────────────────────────────────────────
  const setPropellerSpin = (rad) => {
    assertFinite(rad, 'rad', 'harborLaunch.setPropellerSpin');
    propPivot.rotation.z = rad;
  };
  const setRudder = (rad) => {
    assertFinite(rad, 'rad', 'harborLaunch.setRudder');
    const a = clamp(rad, -0.60, 0.60);
    rudderPivot.rotation.y = a;
    helmGroup.rotation.z = -a * 2.2;
  };
  if (o.propellerSpin !== undefined) setPropellerSpin(o.propellerSpin);
  if (o.rudder !== undefined) setRudder(o.rudder);

  // ── Anchors & Physical Tagging ───────────────────────────────────────────
  const driverSeatAnchor = K.anchor(g, `${name}.driverSeat`, 0.22, helmsSeatY, 0.46);
  const steeringWheelAnchor = gripAnchor(K, helmGroup, `${name}.steeringWheel`, 0, 0.185, 0, 'handle_grip');
  const stepAnchor = K.anchor(g, `${name}.step`, 0.60, stepY, -0.44);
  const grabRailAnchor = gripAnchor(K, g, `${name}.grabRail`, 0.66, 1.18, -0.02, 'handle_grip');
  const bowAnchor = K.anchor(g, `${name}.bow`, 0, 0.915, 2.46);
  const sternAnchor = K.anchor(g, `${name}.stern`, 0, 0.75, -halfLen);

  const solids = [
    solidSpan('hull', -maxHalfBeam, maxHalfBeam, 0, 0.88, -halfLen, halfLen),
    solidSpan('wheelhouse', -cabHalfW, cabHalfW, 0.72, cabTopY + 0.08, -0.04, 1.40),
  ];
  tagFurniture(g, {
    id: name, kind: 'harbor_launch', solids, grounded: true,
    ...bodySpec(g, VEHICLE_VARIANTS['streetlamp.harbor_launch']),
  });
  tagAnchors(g, {
    seat: {
      node: g, at: [0.22, helmsSeatY, 0.46], y: [0, 1, 0], z: [0, 0, 1],
      height: helmsSeatY, width: 0.42, depth: 0.34, sitters: 1, legless: false,
      pitch: 0.0, backPitch: 0.0, backHeight: null, armHeight: null,
    },
    grips: [
      makeGripFrame(helmGroup, [0, 0.185, 0], { y: [1, 0, 0], z: [0, 0, -1], radius: 0.016, length: 0.14, hands: 2, handPose: 'handle_grip', name: 'steeringWheel' }),
      barGrip(grabRailAnchor, 'grabRail', [0, 0.185, 0], [0, 1, 0], [0.4, 0, 1], 0.014, 0.56, 'support'),
      ...rimGrips(steeringRimLAnchor, steeringRimRAnchor, 0.015),
    ],
    rest: [
      { node: g, at: [0.60, stepY, -0.44], y: [0, 1, 0], z: [1, 0, 0], kind: 'foot', width: 0.52, depth: 0.22, name: 'step' },
    ],
  });

  return expose(
    g,
    { setPropellerSpin, setRudder },
    {
      driverSeat: driverSeatAnchor, steeringWheel: steeringWheelAnchor,
      steeringRimL: steeringRimLAnchor, steeringRimR: steeringRimRAnchor,
      seats: seatAnchors, step: stepAnchor, grabRail: grabRailAnchor,
      bow: bowAnchor, stern: sternAnchor,
    },
    { era: [1895, null], length: halfLen * 2 + 0.06, beam: maxHalfBeam * 2, deckY, stepY, seatY: helmsSeatY },
  );
}

// ═════════════════════════════════════════════════════════════════════════════
// CATALOG & PHYSICAL VARIANTS REGISTRY (10 VEHICLES)
// ═════════════════════════════════════════════════════════════════════════════

export const VEHICLE_CATALOG = Object.freeze({
  createBicycle,
  createHandcart,
  createTramCar,
  createRowboat,
  createParkedCar,
  createHorseCarriage,
  createMotorScooter,
  createDeliveryVan,
  createCityBus,
  createHarborLaunch,
});

/**
 * Physical variant rows for the 5 street & water vehicles. Uses existing wide-envelope
 * `FAMILY_BANDS` (`streetlamp`, `roof`) so `auditPhysicalPlausibility({ requireVariant: true })`
 * validates dimensions, SI masses, bulk densities, centers of mass, tipping stability, and
 * contract anchors without modifying `physical.js`.
 */
export const VEHICLE_VARIANTS = defineVariants([
  designRow({
    id: 'streetlamp.bicycle', family: 'streetlamp', label: 'Classic diamond-frame city bicycle',
    factory: 'createBicycle', eraStart: 1885, eraEnd: null, culture: ['european'], style: 'city_roadster',
    size: [0.62, 1.76, 1.04], range: { w: [0.50, 0.78], d: [1.55, 1.98], h: [0.90, 1.22] },
    kg: 16.0, anchors: ['seat', 'grips', 'rest'],
    materials: ['steel', 'rubber', 'leather', 'brass'],
    body: {
      material: {
        'vehicle.bicycle.enamel': { material: 'steel', fill: 0.22 },
        'vehicle.bicycle.tire': { material: 'rubber', fill: 0.30 },
        'vehicle.bicycle.leather': { material: 'leather', fill: 0.45 },
        'vehicle.bicycle.ruby': { material: 'acrylic' },
        chrome: { material: 'steel', fill: 0.26 },
        steel: { material: 'steel', fill: 0.35 },
        brass: { material: 'brass', fill: 0.35 },
        rubber: { material: 'rubber', fill: 0.55 },
        gasGlow: { material: 'sodaGlass', fill: 0.35 },
      },
      fallback: 'steel',
    },
  }),
  designRow({
    id: 'streetlamp.handcart', family: 'streetlamp', label: 'Slatted oak and iron street handcart',
    factory: 'createHandcart', eraStart: 1600, eraEnd: null, culture: ['european'], style: 'porter_cart',
    size: [0.97, 1.86, 0.85], range: { w: [0.75, 1.25], d: [1.50, 2.30], h: [0.68, 1.12] },
    kg: 52.0, anchors: ['grips', 'rest'],
    materials: ['oak', 'castIron', 'steel'],
    body: {
      material: {
        'vehicle.handcart.wood': { material: 'oak' },
        'vehicle.handcart.darkWood': { material: 'oak' },
        castIron: { material: 'castIron', fill: 0.45 },
        steel: { material: 'steel', fill: 0.55 },
      },
      fallback: 'oak',
    },
  }),
  designRow({
    id: 'roof.tram_car', family: 'roof', label: 'Vintage timber-and-steel clerestory tram car',
    factory: 'createTramCar', eraStart: 1890, eraEnd: null, culture: ['european', 'ottoman'], style: 'heritage_streetcar',
    size: [2.22, 6.28, 3.74], range: { w: [1.90, 2.60], d: [5.20, 7.60], h: [3.20, 4.40] },
    kg: 7200, anchors: ['seat', 'grips', 'rest'],
    materials: ['steel', 'castIron', 'oak', 'brass', 'sodaGlass', 'leather'],
    body: {
      material: {
        'vehicle.tram.crimson': { material: 'steel', fill: 0.24 },
        'vehicle.tram.cream': { material: 'steel', fill: 0.18 },
        'vehicle.tram.roof': { material: 'steel', fill: 0.16 },
        'vehicle.tram.teak': { material: 'oak', fill: 0.80 },
        'vehicle.tram.floor': { material: 'oak', fill: 0.85 },
        'vehicle.tram.leather': { material: 'leather' },
        'vehicle.tram.destSign': { material: 'sodaGlass' },
        castIron: { material: 'castIron', fill: 0.44 },
        steel: { material: 'steel', fill: 0.48 },
        brass: { material: 'brass', fill: 0.35 },
        porcelain: { material: 'porcelain' },
        clearGlass: { material: 'sodaGlass' },
        gasGlow: { material: 'sodaGlass', fill: 0.25 },
      },
      fallback: 'steel',
    },
  }),
  designRow({
    id: 'streetlamp.rowboat', family: 'streetlamp', label: 'Clinker-planked wooden skiff rowboat',
    factory: 'createRowboat', eraStart: -3000, eraEnd: null, culture: ['nordic', 'mediterranean'], style: 'clinker_skiff',
    size: [3.90, 3.62, 0.66], range: { w: [1.15, 4.30], d: [2.80, 4.40], h: [0.48, 0.88] },
    kg: 71.0, anchors: ['seat', 'grips'],
    materials: ['oak', 'pine', 'brass', 'leather'],
    body: {
      material: {
        'vehicle.rowboat.cedar': { material: 'pine', fill: 0.72 },
        'vehicle.rowboat.oak': { material: 'oak', fill: 0.78 },
        'vehicle.rowboat.ash': { material: 'oak', fill: 0.78 },
        'vehicle.rowboat.leather': { material: 'leather' },
        brass: { material: 'brass', fill: 0.65 },
      },
      fallback: 'oak',
    },
  }),
  designRow({
    id: 'streetlamp.parked_car', family: 'streetlamp', label: 'Mid-century European touring sedan',
    factory: 'createParkedCar', eraStart: 1950, eraEnd: null, culture: ['european'], style: 'mid_century_sedan',
    size: [1.66, 4.30, 1.44], range: { w: [1.45, 1.95], d: [3.80, 4.95], h: [1.28, 1.66] },
    kg: 1120, anchors: ['seat', 'hinge', 'handle', 'grips'],
    materials: ['steel', 'castIron', 'rubber', 'sodaGlass', 'wool'],
    body: {
      material: {
        'vehicle.car.paint': { material: 'steel', fill: 0.028 },
        'vehicle.car.roof': { material: 'steel', fill: 0.055 },
        'vehicle.car.tire': { material: 'rubber', fill: 0.48 },
        'vehicle.car.upholstery': { material: 'wool', fill: 0.65 },
        'vehicle.car.carpet': { material: 'wool', fill: 0.75 },
        'vehicle.car.ruby': { material: 'acrylic' },
        'vehicle.car.amber': { material: 'acrylic' },
        'vehicle.car.dial': { material: 'acrylic' },
        'vehicle.car.chrome': { material: 'steel', fill: 0.22 },
        chrome: { material: 'steel', fill: 0.22 },
        steel: { material: 'steel', fill: 0.30 },
        castIron: { material: 'castIron', fill: 0.28 },
        rubber: { material: 'rubber', fill: 0.55 },
        clearGlass: { material: 'sodaGlass' },
        gasGlow: { material: 'sodaGlass', fill: 0.35 },
      },
      fallback: 'steel',
    },
  }),
  designRow({
    id: 'streetlamp.horse_carriage', family: 'streetlamp', label: 'Victorian enclosed single-horse brougham carriage',
    factory: 'createHorseCarriage', eraStart: 1830, eraEnd: 1915, culture: ['european', 'british'], style: 'brougham',
    size: [1.65, 4.95, 2.26], range: { w: [1.40, 2.00], d: [2.80, 5.60], h: [1.80, 2.50] },
    kg: 1080, anchors: ['seat', 'hinge', 'handle', 'grips', 'rest'],
    materials: ['oak', 'castIron', 'brass', 'velvet', 'leather', 'sodaGlass'],
    body: {
      material: {
        'vehicle.carriage.lacquer': { material: 'oak', fill: 0.58 },
        'vehicle.carriage.wood': { material: 'oak', fill: 0.72 },
        'vehicle.carriage.wheelWood': { material: 'oak', fill: 0.80 },
        'vehicle.carriage.velvet': { material: 'velvet' },
        'vehicle.carriage.leather': { material: 'leather' },
        'vehicle.carriage.horseCoat': { material: 'leather', fill: 0.82 },
        'vehicle.carriage.horseMane': { material: 'wool', fill: 0.80 },
        castIron: { material: 'castIron', fill: 0.42 },
        brass: { material: 'brass', fill: 0.35 },
        clearGlass: { material: 'sodaGlass' },
        gasGlow: { material: 'sodaGlass', fill: 0.25 },
      },
      fallback: 'oak',
    },
  }),
  designRow({
    id: 'streetlamp.motor_scooter', family: 'streetlamp', label: 'Classic European step-through motor scooter',
    factory: 'createMotorScooter', eraStart: 1946, eraEnd: null, culture: ['european', 'italian'], style: 'step_through',
    size: [0.69, 1.80, 1.06], range: { w: [0.55, 0.90], d: [1.45, 2.05], h: [0.95, 1.35] },
    kg: 105, anchors: ['seat', 'grips', 'rest'],
    materials: ['steel', 'rubber', 'leather'],
    body: {
      material: {
        'vehicle.scooter.paint': { material: 'steel', fill: 0.062 },
        'vehicle.scooter.tire': { material: 'rubber', fill: 0.50 },
        'vehicle.scooter.leather': { material: 'leather', fill: 0.50 },
        'vehicle.scooter.chrome': { material: 'steel', fill: 0.25 },
        'vehicle.scooter.ruby': { material: 'acrylic' },
        steel: { material: 'steel', fill: 0.35 },
        rubber: { material: 'rubber', fill: 0.60 },
        gasGlow: { material: 'sodaGlass', fill: 0.30 },
      },
      fallback: 'steel',
    },
  }),
  designRow({
    id: 'roof.delivery_van', family: 'roof', label: 'Mid-century European commercial delivery van',
    factory: 'createDeliveryVan', eraStart: 1950, eraEnd: null, culture: ['european'], style: 'panel_van',
    size: [2.15, 4.63, 2.07], range: { w: [1.80, 2.45], d: [3.80, 5.40], h: [1.80, 2.50] },
    kg: 1680, anchors: ['seat', 'hinge', 'handle', 'grips', 'rest'],
    materials: ['steel', 'castIron', 'oak', 'rubber', 'sodaGlass', 'wool'],
    body: {
      material: {
        'vehicle.van.lower': { material: 'steel', fill: 0.042 },
        'vehicle.van.upper': { material: 'steel', fill: 0.036 },
        'vehicle.van.wood': { material: 'oak', fill: 0.78 },
        'vehicle.van.tire': { material: 'rubber', fill: 0.52 },
        'vehicle.van.upholstery': { material: 'wool', fill: 0.65 },
        'vehicle.van.chrome': { material: 'steel', fill: 0.20 },
        'vehicle.van.ruby': { material: 'acrylic' },
        castIron: { material: 'castIron', fill: 0.14 },
        rubber: { material: 'rubber', fill: 0.55 },
        clearGlass: { material: 'sodaGlass' },
        gasGlow: { material: 'sodaGlass', fill: 0.30 },
      },
      fallback: 'steel',
    },
  }),
  designRow({
    id: 'roof.city_bus', family: 'roof', label: 'Classic mid-century urban transit bus',
    factory: 'createCityBus', eraStart: 1955, eraEnd: null, culture: ['european'], style: 'transit_bus',
    size: [2.44, 7.72, 2.95], range: { w: [2.15, 2.75], d: [6.40, 9.20], h: [2.60, 3.40] },
    kg: 8600, anchors: ['seat', 'grips', 'rest'],
    materials: ['steel', 'castIron', 'rubber', 'sodaGlass', 'wool'],
    body: {
      material: {
        'vehicle.bus.lower': { material: 'steel', fill: 0.14 },
        'vehicle.bus.upper': { material: 'steel', fill: 0.10 },
        'vehicle.bus.roof': { material: 'steel', fill: 0.08 },
        'vehicle.bus.floor': { material: 'oak', fill: 0.80 },
        'vehicle.bus.seat': { material: 'wool', fill: 0.65 },
        'vehicle.bus.tire': { material: 'rubber', fill: 0.58 },
        'vehicle.bus.headsign': { material: 'sodaGlass' },
        'vehicle.bus.chrome': { material: 'steel', fill: 0.24 },
        'vehicle.bus.ruby': { material: 'acrylic' },
        'vehicle.bus.amber': { material: 'acrylic' },
        castIron: { material: 'castIron', fill: 0.20 },
        rubber: { material: 'rubber', fill: 0.60 },
        clearGlass: { material: 'sodaGlass' },
        gasGlow: { material: 'sodaGlass', fill: 0.30 },
      },
      fallback: 'steel',
    },
  }),
  designRow({
    id: 'streetlamp.harbor_launch', family: 'streetlamp', label: 'Wooden harbor commuter motorboat launch',
    factory: 'createHarborLaunch', eraStart: 1895, eraEnd: null, culture: ['european', 'mediterranean'], style: 'commuter_launch',
    size: [1.75, 5.10, 2.01], range: { w: [1.40, 2.20], d: [4.10, 6.20], h: [1.65, 2.40] },
    kg: 820, anchors: ['seat', 'grips', 'rest'],
    materials: ['oak', 'pine', 'brass', 'sodaGlass'],
    body: {
      material: {
        'vehicle.launch.hull': { material: 'oak', fill: 0.92 },
        'vehicle.launch.navy': { material: 'oak', fill: 0.95 },
        'vehicle.launch.mahogany': { material: 'oak', fill: 0.95 },
        'vehicle.launch.teak': { material: 'oak', fill: 0.92 },
        'vehicle.launch.roof': { material: 'pine', fill: 0.85 },
        'vehicle.launch.port': { material: 'acrylic' },
        'vehicle.launch.stbd': { material: 'acrylic' },
        brass: { material: 'brass', fill: 0.55 },
        clearGlass: { material: 'sodaGlass' },
        gasGlow: { material: 'sodaGlass', fill: 0.30 },
      },
      fallback: 'oak',
    },
  }),
]);

const SHORT_KEYS = Object.freeze({
  bicycle: 'streetlamp.bicycle',
  handcart: 'streetlamp.handcart',
  tram_car: 'roof.tram_car',
  rowboat: 'streetlamp.rowboat',
  parked_car: 'streetlamp.parked_car',
  horse_carriage: 'streetlamp.horse_carriage',
  motor_scooter: 'streetlamp.motor_scooter',
  delivery_van: 'roof.delivery_van',
  city_bus: 'roof.city_bus',
  harbor_launch: 'streetlamp.harbor_launch',
});

/** Convenience factory dispatching by variant id or short vehicle key. */
export function createVehicle(K, parent, id, opts = {}) {
  const key = SHORT_KEYS[id] || id;
  if (!Object.prototype.hasOwnProperty.call(VEHICLE_VARIANTS, key)) {
    throw new RangeError(`createVehicle: unknown vehicle "${id}"`);
  }
  const row = VEHICLE_VARIANTS[key];
  return VEHICLE_CATALOG[row.factory](K, parent, { ...row.options, ...opts });
}
