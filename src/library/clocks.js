/**
 * NEngine Historical Timepieces Catalog (1:1 Metres)
 *
 * Tall 19th-century longcase pendulum clocks (`ebony_gothic`, `walnut_tallcase`):
 *   - Carved architectural hood with pointed-arch spires or swan-neck pediment & finials.
 *   - Recessed aged ivory/brass dial rendered deterministically via pure-CPU DataTexture
 *     with crisp Roman numerals (I–XII), minute chapter ring, and independent hour/minute hands.
 *   - Glazed waist door revealing a gleaming turned brass lenticular pendulum bob and twin
 *     hanging brass counterweights on fine chains.
 *   - Frame-pure `api.setTime(t, opts)` with zero per-frame allocations, exact integer harmonic
 *     loop support, and bit-exact 3-order seek parity.
 */

import * as T from '../core/three.js';
import { clamp, hash2, lerp, smoothNoise2 } from '../core/math.js';
import { tagFurniture, tagSurface } from '../validation/spatial_tags.js';
import { expose, seat, solidBox, solidSpan, uid } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants, designRow } from './physical.js';
import { barProfile, moulding, openingPath } from './joinery.js';
import { beadGeometry, revolveGeometry, turnedGeometry } from './vessels/forms.js';

const PI = Math.PI;
const TAU = PI * 2;
const { sin, cos } = Math;

export const CLOCK_SOURCES = Object.freeze({
  VAM_LONGCASE: 'Victoria and Albert Museum, 19th-century Gothic Revival and tallcase pendulum clocks (case dimensions and proportions)',
  MET_LONGCASE: 'The Metropolitan Museum of Art, tallcase longcase clock records (plinth, waist, and arched hood ratios)',
});

export const CLOCK_CATALOG = Object.freeze({
  ebony_gothic: Object.freeze({
    style: 'ebony_gothic',
    label: 'Gothic Revival Ebony Longcase Clock',
    width: 0.48,
    depth: 0.34,
    height: 2.18,
    eraStart: 1815,
    eraEnd: 1920,
    woodColor: '#1E1B1C',
    trimColor: '#171516',
    dialTint: '#D2C8B2',
  }),
  walnut_tallcase: Object.freeze({
    style: 'walnut_tallcase',
    label: 'Walnut Tallcase Grandfather Clock',
    width: 0.48,
    depth: 0.34,
    height: 2.18,
    eraStart: 1720,
    eraEnd: 1920,
    woodColor: '#4A3122',
    trimColor: '#362217',
    dialTint: '#D8CEB8',
  }),
});

const CLOCK_BODY_RULES = Object.freeze({
  fallback: 'walnut',
  mesh: Object.freeze({
    plinth: Object.freeze({ material: 'ebony', fill: 0.92 }),
    plinthMould: Object.freeze({ material: 'ebony', fill: 0.92 }),
    waistBack: Object.freeze({ material: 'oak', fill: 0.5 }),
    waistLeft: Object.freeze({ material: 'oak', fill: 0.5 }),
    waistRight: Object.freeze({ material: 'oak', fill: 0.5 }),
    hoodBody: Object.freeze({ material: 'oak', fill: 0.25 }),
    pendulumBob: Object.freeze({ material: 'brass', fill: 1.0 }),
    weightL: Object.freeze({ material: 'brass', fill: 1.0 }),
    weightR: Object.freeze({ material: 'brass', fill: 1.0 }),
    glass: Object.freeze({ mode: 'skip' }),
  }),
  material: Object.freeze({
    clock_ebony: Object.freeze({ material: 'ebony', fill: 0.48 }),
    clock_walnut: Object.freeze({ material: 'walnut', fill: 0.48 }),
    clock_brass: Object.freeze({ material: 'brass', fill: 0.95 }),
    clock_iron: Object.freeze({ material: 'castIron', fill: 0.85 }),
    clock_dial: Object.freeze({ material: 'brass', fill: 0.45 }),
    nightGlass: Object.freeze({ mode: 'skip' }),
  }),
});

export const CLOCK_VARIANTS = defineVariants([
  designRow({
    id: 'instrument.pendulum_clock_ebony_gothic',
    family: 'instrument',
    label: 'Gothic Revival Ebony Longcase Clock',
    eraStart: 1815,
    eraEnd: 1920,
    culture: ['european', 'american'],
    style: 'gothic_revival',
    size: [0.48, 0.34, 2.18],
    range: { w: [0.38, 0.64], d: [0.26, 0.48], h: [1.85, 2.38] },
    kg: 92.0,
    materials: ['ebony', 'brass'],
    factory: 'createPendulumClock',
    options: { style: 'ebony_gothic' },
    body: CLOCK_BODY_RULES,
    src: ['VAM_LONGCASE', 'MET_LONGCASE'],
  }),
  designRow({
    id: 'instrument.pendulum_clock_walnut_tallcase',
    family: 'instrument',
    label: 'Walnut Tallcase Grandfather Clock',
    eraStart: 1720,
    eraEnd: 1920,
    culture: ['european', 'american'],
    style: 'georgian',
    size: [0.48, 0.34, 2.18],
    range: { w: [0.38, 0.64], d: [0.26, 0.48], h: [1.85, 2.38] },
    kg: 88.0,
    materials: ['walnut', 'brass'],
    factory: 'createPendulumClock',
    options: { style: 'walnut_tallcase' },
    body: CLOCK_BODY_RULES,
    src: ['VAM_LONGCASE', 'MET_LONGCASE'],
  }),
], { sources: CLOCK_SOURCES });

// ── Deterministic Pure-CPU Roman Numeral Dial DataTexture ────────────────────

const DIAL_TEX_CACHE = new Map();

// Normalized stroke glyphs in [-0.5..+0.5] x [-0.5..+0.5] for I, V, X.
const ROMAN_STROKES = Object.freeze({
  I: [
    [0, -0.48, 0, 0.48],
    [-0.22, -0.48, 0.22, -0.48],
    [-0.22, 0.48, 0.22, 0.48],
  ],
  V: [
    [-0.36, -0.48, 0, 0.48],
    [0.36, -0.48, 0, 0.48],
    [-0.44, -0.48, -0.22, -0.48],
    [0.22, -0.48, 0.44, -0.48],
  ],
  X: [
    [-0.34, -0.48, 0.34, 0.48],
    [0.34, -0.48, -0.34, 0.48],
    [-0.42, -0.48, -0.2, -0.48],
    [0.2, -0.48, 0.42, -0.48],
    [-0.42, 0.48, -0.2, 0.48],
    [0.2, 0.48, 0.42, 0.48],
  ],
});

const HOUR_NUMERALS = Object.freeze([
  'XII', 'I', 'II', 'III', 'IIII', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI',
]);

function parseHexRGB(hex) {
  const n = parseInt(String(hex).replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function createClockDialTexture(tintHex = '#D2C8B2') {
  const key = `dial:${tintHex}`;
  if (DIAL_TEX_CACHE.has(key)) return DIAL_TEX_CACHE.get(key);

  const N = 512;
  const data = new Uint8Array(N * N * 4);
  const ivory = parseHexRGB(tintHex);
  const ink = [26, 22, 20];
  const brass = [166, 132, 74];
  const darkRim = [98, 76, 44];
  const cx = N * 0.5;
  const cy = N * 0.5;
  const R = N * 0.48;

  const setPx = (x, y, rgb, alpha = 1) => {
    const ix = Math.round(x);
    const iy = Math.round(y);
    if (ix < 0 || ix >= N || iy < 0 || iy >= N) return;
    const off = (iy * N + ix) * 4;
    const inv = 1 - alpha;
    data[off] = Math.round(data[off] * inv + rgb[0] * alpha);
    data[off + 1] = Math.round(data[off + 1] * inv + rgb[1] * alpha);
    data[off + 2] = Math.round(data[off + 2] * inv + rgb[2] * alpha);
    data[off + 3] = 255;
  };

  const drawSegment = (x0, y0, x1, y1, thickness, rgb) => {
    const minX = Math.max(0, Math.floor(Math.min(x0, x1) - thickness - 2));
    const maxX = Math.min(N - 1, Math.ceil(Math.max(x0, x1) + thickness + 2));
    const minY = Math.max(0, Math.floor(Math.min(y0, y1) - thickness - 2));
    const maxY = Math.min(N - 1, Math.ceil(Math.max(y0, y1) + thickness + 2));
    const dx = x1 - x0;
    const dy = y1 - y0;
    const lenSq = dx * dx + dy * dy || 1e-6;
    for (let py = minY; py <= maxY; py++) {
      for (let px = minX; px <= maxX; px++) {
        const t = clamp(((px - x0) * dx + (py - y0) * dy) / lenSq, 0, 1);
        const dist = Math.hypot(px - (x0 + t * dx), py - (y0 + t * dy));
        if (dist <= thickness + 1) {
          const a = clamp(thickness + 0.8 - dist, 0, 1);
          setPx(px, py, rgb, a);
        }
      }
    }
  };

  // Base aged ivory gradient + subtle brass spandrel rings & guilloché rosette.
  for (let py = 0; py < N; py++) {
    for (let px = 0; px < N; px++) {
      const dx = px - cx;
      const dy = py - cy;
      const r = Math.hypot(dx, dy) / R;
      const a = Math.atan2(dy, dx);
      let c0 = ivory[0];
      let c1 = ivory[1];
      let c2 = ivory[2];

      // Warm parchment aging vignette toward outer rim.
      const edgeDark = 1 - 0.14 * clamp(r * r, 0, 1);
      c0 *= edgeDark;
      c1 *= edgeDark;
      c2 *= edgeDark;

      // Subtle inner brass guilloché engraving.
      if (r < 0.54) {
        const wave = 0.5 + 0.5 * sin(r * 75 + sin(a * 12) * 1.4);
        const mix = 0.06 * wave;
        c0 = c0 * (1 - mix) + brass[0] * mix;
        c1 = c1 * (1 - mix) + brass[1] * mix;
        c2 = c2 * (1 - mix) + brass[2] * mix;
      }

      // Concentric chapter rings (outer minute ring, inner numeral border, center ring).
      if (Math.abs(r - 0.96) < 0.018 || Math.abs(r - 0.88) < 0.009 || Math.abs(r - 0.57) < 0.01 || Math.abs(r - 0.535) < 0.005) {
        const ringColor = r > 0.93 ? darkRim : ink;
        c0 = ringColor[0];
        c1 = ringColor[1];
        c2 = ringColor[2];
      }

      const off = (py * N + px) * 4;
      data[off] = Math.round(clamp(c0, 0, 240));
      data[off + 1] = Math.round(clamp(c1, 0, 240));
      data[off + 2] = Math.round(clamp(c2, 0, 240));
      data[off + 3] = 255;
    }
  }

  // 60 minute ticks around the outer chapter ring.
  for (let i = 0; i < 60; i++) {
    const ang = (i / 60) * TAU - PI * 0.5;
    const isHour = i % 5 === 0;
    const r0 = R * (isHour ? 0.878 : 0.902);
    const r1 = R * 0.952;
    drawSegment(cx + cos(ang) * r0, cy + sin(ang) * r0, cx + cos(ang) * r1, cy + sin(ang) * r1, isHour ? 2.4 : 1.15, ink);
  }

  // 12 radially oriented Roman numerals.
  const numeralRadius = R * 0.725;
  const charH = R * 0.21;
  const charStep = charH * 0.52;
  for (let h = 0; h < 12; h++) {
    const label = HOUR_NUMERALS[h];
    // Clockwise from top (12 o'clock = -PI/2 in image Y-down coords).
    const ang = (h / 12) * TAU - PI * 0.5;
    const tanX = -sin(ang);
    const tanY = cos(ang);
    const radX = cos(ang);
    const radY = sin(ang);
    const baseCx = cx + radX * numeralRadius;
    const baseCy = cy + radY * numeralRadius;
    const totalW = (label.length - 1) * charStep;

    for (let ci = 0; ci < label.length; ci++) {
      const ch = label[ci];
      const strokes = ROMAN_STROKES[ch];
      if (!strokes) continue;
      const offsetTangential = ci * charStep - totalW * 0.5;
      const gx = baseCx + tanX * offsetTangential;
      const gy = baseCy + tanY * offsetTangential;
      for (let si = 0; si < strokes.length; si++) {
        const [sx0, sy0, sx1, sy1] = strokes[si];
        // Map glyph local (+x right, +y down toward center) to dial tangent & inward radial axes.
        const ax = gx + tanX * (sx0 * charStep * 0.92) - radX * (sy0 * charH);
        const ay = gy + tanY * (sx0 * charStep * 0.92) - radY * (sy0 * charH);
        const bx = gx + tanX * (sx1 * charStep * 0.92) - radX * (sy1 * charH);
        const by = gy + tanY * (sx1 * charStep * 0.92) - radY * (sy1 * charH);
        drawSegment(ax, ay, bx, by, 2.35, ink);
      }
    }
  }

  // Small brass winding arbor dots at 4 and 8 o'clock.
  for (const aDeg of [135, 225]) {
    const a = (aDeg * PI) / 180;
    const wx = cx + cos(a) * R * 0.28;
    const wy = cy + sin(a) * R * 0.28;
    for (let dy = -6; dy <= 6; dy++) {
      for (let dx = -6; dx <= 6; dx++) {
        const d = Math.hypot(dx, dy);
        if (d <= 5.5) setPx(wx + dx, wy + dy, d < 3 ? ink : darkRim, 1);
      }
    }
  }

  const tex = new T.DataTexture(data, N, N, T.RGBAFormat);
  tex.colorSpace = T.SRGBColorSpace;
  tex.flipY = true;
  tex.needsUpdate = true;
  DIAL_TEX_CACHE.set(key, tex);
  return tex;
}

/**
 * Creates a closed circular disc oriented in the XY plane facing +Z (flat dial face with planar UVs).
 */
function dialFaceGeometry(K, radius, thickness = 0.008, segs = 36) {
  const geo = new T.CylinderGeometry(radius, radius, thickness, segs);
  geo.rotateX(PI / 2);
  // Map planar circular UVs onto the +Z front face (and mirror on -Z back) so Roman numerals read right-side up.
  const pos = geo.attributes.position;
  const uv = geo.attributes.uv;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    uv.setXY(i, 0.5 + x / (2 * radius), 0.5 + y / (2 * radius));
  }
  uv.needsUpdate = true;
  K.ensureOutward(geo);
  return geo;
}

/**
 * Watertight sculpted clock hand (spade-and-pointer profile) pivoting at (0, 0, 0) pointing up (+Y).
 */
function buildClockHand(K, length, tailLen, width, thickness) {
  const s = new T.Shape();
  s.moveTo(-width * 0.55, -tailLen);
  s.lineTo(width * 0.55, -tailLen);
  s.lineTo(width * 0.65, 0);
  s.lineTo(width * 0.38, length * 0.68);
  s.lineTo(width * 0.92, length * 0.76);
  s.lineTo(0, length);
  s.lineTo(-width * 0.92, length * 0.76);
  s.lineTo(-width * 0.38, length * 0.68);
  s.lineTo(-width * 0.65, 0);
  s.closePath();

  const geo = new T.ExtrudeGeometry(s, { depth: thickness, bevelEnabled: false, curveSegments: 8 });
  geo.translate(0, 0, -thickness * 0.5);
  K.ensureOutward(geo);
  return geo;
}

const CLOCK_TEX_CACHE = new Map();

function createClockWoodTexture(baseHex, grainDarkHex, seed = 503, contrast = 1.0) {
  const key = `wood:${baseHex}|${grainDarkHex}|${seed}|${contrast}`;
  if (CLOCK_TEX_CACHE.has(key)) return CLOCK_TEX_CACHE.get(key);
  const base = parseHexRGB(baseHex);
  const dark = parseHexRGB(grainDarkHex);
  const N = 128;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      // Wavy cathedral hardwood grain + fine fibrous pore striations + subtle aged varnish warmth.
      const warp = (smoothNoise2(u, v, 3, 2, seed) - 0.5) * 2.2 + (smoothNoise2(u, v, 8, 4, seed + 7) - 0.5) * 0.65;
      const ring = 0.5 + 0.5 * sin((v * 14 + warp * 4.2) * TAU);
      const sharpRing = Math.pow(ring, 1.8);
      const fiber = (smoothNoise2(u, v, 6, 36, seed + 13) - 0.5) * 14 * contrast;
      const pore = (hash2(x, y >> 1, seed + 19) - 0.5) * 6 * contrast;
      const mix = clamp(sharpRing * 0.58 * contrast, 0, 0.78);
      const off = (y * N + x) * 4;
      data[off] = Math.round(clamp(lerp(base[0], dark[0], mix) + fiber + pore, 6, 232));
      data[off + 1] = Math.round(clamp(lerp(base[1], dark[1], mix) + fiber * 0.9 + pore, 5, 232));
      data[off + 2] = Math.round(clamp(lerp(base[2], dark[2], mix) + fiber * 0.8 + pore, 5, 232));
      data[off + 3] = 255;
    }
  }
  const tex = new T.DataTexture(data, N, N, T.RGBAFormat);
  tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.RepeatWrapping;
  tex.repeat.set(1.6, 2.2);
  tex.needsUpdate = true;
  CLOCK_TEX_CACHE.set(key, tex);
  return tex;
}

function createAgedBrassTexture(seed = 541) {
  const key = `brass:${seed}`;
  if (CLOCK_TEX_CACHE.has(key)) return CLOCK_TEX_CACHE.get(key);
  const N = 128;
  const col = new Uint8Array(N * N * 4);
  const rgh = new Uint8Array(N * N * 4);
  const bright = [194, 154, 82];
  const tarnish = [118, 90, 44];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const mottle = smoothNoise2(u, v, 5, 5, seed) * 0.65 + smoothNoise2(u, v, 14, 14, seed + 9) * 0.35;
      const brush = (smoothNoise2(u, v, 2, 28, seed + 17) - 0.5) * 14;
      const t = clamp((mottle - 0.28) * 1.1, 0, 0.82);
      const off = (y * N + x) * 4;
      col[off] = Math.round(clamp(lerp(bright[0], tarnish[0], t) + brush, 40, 232));
      col[off + 1] = Math.round(clamp(lerp(bright[1], tarnish[1], t) + brush * 0.85, 32, 224));
      col[off + 2] = Math.round(clamp(lerp(bright[2], tarnish[2], t) + brush * 0.55, 20, 180));
      col[off + 3] = 255;
      const rv = Math.round(clamp(lerp(0.24, 0.48, t) + (hash2(x, y, seed + 23) - 0.5) * 0.04, 0.2, 0.56) * 255);
      rgh[off] = rv;
      rgh[off + 1] = rv;
      rgh[off + 2] = rv;
      rgh[off + 3] = 255;
    }
  }
  const map = new T.DataTexture(col, N, N, T.RGBAFormat);
  map.colorSpace = T.SRGBColorSpace;
  map.wrapS = T.RepeatWrapping;
  map.wrapT = T.RepeatWrapping;
  map.needsUpdate = true;
  const roughnessMap = new T.DataTexture(rgh, N, N, T.RGBAFormat);
  roughnessMap.wrapS = T.RepeatWrapping;
  roughnessMap.wrapT = T.RepeatWrapping;
  roughnessMap.needsUpdate = true;
  const out = { map, roughnessMap };
  CLOCK_TEX_CACHE.set(key, out);
  return out;
}

/**
 * Creates a tall 1840s Grandfather Pendulum Clock (`ebony_gothic` or `walnut_tallcase`).
 *
 * Stands flush on local `y = 0`, faces `+Z`.
 * Exposes frame-pure `api.setTime(t, opts)` with zero allocations and exact seamless-loop harmonics.
 */
export function createPendulumClock(K, parent, opts = {}) {
  const styleKey = opts.style || 'ebony_gothic';
  const spec = CLOCK_CATALOG[styleKey];
  if (!spec) {
    throw new RangeError(`createPendulumClock: unknown style "${styleKey}" (expected ${Object.keys(CLOCK_CATALOG).join(', ')})`);
  }

  const width = opts.width ?? spec.width;
  const depth = opts.depth ?? spec.depth;
  const height = opts.height ?? spec.height;
  const name = uid(`PendulumClock_${styleKey}`, opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const woodName = styleKey === 'ebony_gothic' ? 'clock_ebony' : 'clock_walnut';
  const woodMap = styleKey === 'ebony_gothic'
    ? createClockWoodTexture(opts.color || '#2C2422', '#120E0E', 503, 0.95)
    : createClockWoodTexture(opts.color || '#5B3B27', '#2B190F', 521, 1.12);
  const trimMap = styleKey === 'ebony_gothic'
    ? createClockWoodTexture('#211B1B', '#0E0C0D', 509, 0.85)
    : createClockWoodTexture('#432A1B', '#1F120B', 529, 1.05);
  const brassTex = createAgedBrassTexture(541);

  const woodMat = K.mat('#FFFFFF', styleKey === 'ebony_gothic' ? 0.42 : 0.44, 0.04, { name: woodName, map: woodMap });
  const trimMat = K.mat('#FFFFFF', 0.46, 0.04, { name: woodName, map: trimMap });
  const interiorMat = K.mat('#121011', 0.86, 0.0, { name: woodName });
  const brassMat = K.mat('#FFFFFF', 1.0, 0.78, { name: 'clock_brass', map: brassTex.map, roughnessMap: brassTex.roughnessMap });
  const ironMat = K.mat('#1C1B1D', 0.44, 0.58, { name: 'clock_iron' });
  const dialTex = createClockDialTexture(spec.dialTint);
  const dialMat = new T.MeshStandardMaterial({
    name: 'clock_dial',
    map: dialTex,
    roughness: 0.52,
    metalness: 0.06,
  });

  // Vertical proportion breakdown scaled cleanly to `height`.
  const plinthH = height * 0.215; // ~0.47 m
  const waistTop = height * 0.70; // ~1.525 m
  const waistH = waistTop - plinthH;
  const hoodBase = waistTop;
  const hoodBodyH = height * 0.195; // ~0.425 m
  const hoodTop = hoodBase + hoodBodyH; // ~1.95 m
  const crownH = height - hoodTop; // ~0.23 m for Gothic pediment + spires

  const waistW = width * 0.86;
  const waistD = depth * 0.84;
  const wallT = 0.026;

  // ── 1. Stepped Heavy Plinth Base (y = 0 .. plinthH) ─────────────────────────
  K.roundedBox(g, trimMat, 0, 0.032, 0, width, 0.064, depth, { radius: 0.004, segments: 2 }).name = `${name}.plinthFoot`;
  K.roundedBox(g, woodMat, 0, 0.064 + (plinthH - 0.104) / 2, 0, width * 0.92, plinthH - 0.104, depth * 0.92, { radius: 0.004, segments: 2 }).name = `${name}.plinth`;
  K.roundedBox(g, trimMat, 0, plinthH - 0.02, 0, width * 0.96, 0.04, depth * 0.96, { radius: 0.004, segments: 2 }).name = `${name}.plinthMould`;

  // Decorative recessed front panel on plinth.
  const panelW = width * 0.66;
  const panelH = plinthH * 0.54;
  K.roundedBox(g, trimMat, 0, plinthH * 0.48, depth * 0.46 + 0.006, panelW, panelH, 0.014, { radius: 0.003, segments: 2 }).name = `${name}.plinthPanel`;
  if (styleKey === 'ebony_gothic') {
    // Gothic pointed-arch relief moulding on plinth front (rise bounded safely inside panel height).
    const archPts = openingPath(panelW * 0.72, panelH * 0.76, 'pointed', {
      y0: plinthH * 0.25,
      rise: panelH * 0.34,
      segs: 16,
    });
    moulding(K, g, woodMat, archPts, barProfile(-0.008, 0.008, depth * 0.46 + 0.008, depth * 0.46 + 0.02), { closed: false }).name = `${name}.plinthArch`;
  }

  // ── 2. Hollow Glazed Waist Case (plinthH .. waistTop) ───────────────────────
  K.boxOn(g, interiorMat, 0, plinthH, -waistD / 2 + wallT / 2, waistW, waistH, wallT).name = `${name}.waistBack`;
  for (const sx of [-1, 1]) {
    K.boxOn(g, woodMat, sx * (waistW / 2 - wallT / 2), plinthH, 0, wallT, waistH, waistD).name = `${name}.waist${sx < 0 ? 'Left' : 'Right'}`;
    // Fluted/turned corner pilasters framing the waist front.
    K.cylOn(g, trimMat, sx * (waistW / 2 - 0.006), plinthH, waistD / 2 - 0.006, 0.016, waistH, 12).name = `${name}.pilaster${sx < 0 ? 'L' : 'R'}`;
  }

  // Moulded waist door frame with pointed-arch or arched glazed opening wide enough to clear full pendulum arc.
  const doorZ = waistD / 2 - 0.01;
  const openW = waistW - 0.084;
  const openH = waistH - 0.12;
  const openY0 = plinthH + 0.06;
  const doorKind = styleKey === 'ebony_gothic' ? 'pointed' : 'round';
  const doorOutline = openingPath(openW, openH, doorKind, { y0: openY0, segs: 20 });
  moulding(K, g, trimMat, doorOutline, barProfile(-0.002, 0.036, doorZ - 0.012, doorZ + 0.014), { closed: true }).name = `${name}.doorFrame`;
  // Top & bottom door rails filling flush to waist edges.
  K.boxOn(g, woodMat, 0, plinthH, doorZ, waistW - 0.04, 0.062, 0.022).name = `${name}.doorBottomRail`;
  K.boxOn(g, woodMat, 0, waistTop - 0.062, doorZ, waistW - 0.04, 0.062, 0.022).name = `${name}.doorTopRail`;

  // Transparent glass waist pane so pendulum and brass weights shine cleanly through.
  const glassMesh = K.boxOn(g, K.m.nightGlass, 0, openY0 + 0.006, doorZ - 0.002, openW - 0.008, openH - 0.024, 0.004);
  glassMesh.name = `${name}.glass`;
  glassMesh.userData.nxNoOcclude = true;

  // Turned brass waist door knob + keyhole escutcheon on right stile.
  const knobX = openW * 0.5 + 0.024;
  const knobY = plinthH + waistH * 0.52;
  const knobZ = doorZ + 0.022;
  K.solid(K.mesh(g, beadGeometry(0.009, 0.009, 0.009, 10), brassMat, knobX, knobY, knobZ)).name = `${name}.doorKnob`;
  K.cyl(g, brassMat, knobX, knobY, doorZ + 0.014, 0.004, 0.012, 8).rotation.x = PI / 2;

  // ── 3. Swinging Brass Pendulum & Twin Brass Counterweights ─────────────────
  // Sized so the full brass lenticular bob cleanly clears the glazed waist opening & side walls at ±9.5°!
  const pivotY = waistTop - 0.04;
  const pendulumPivot = K.dynamic(g, `${name}.pendulumPivot`, 0, pivotY, -0.024);
  const rodLen = waistH * 0.60; // ~0.634 m rod -> peak ±9.5° outer bob edge 0.156 m < openW/2 (0.164 m)
  const bobRadius = 0.052;

  // Slender steel/brass pendulum rod descending from pivot.
  const rodMesh = K.cyl(pendulumPivot, ironMat, 0, -rodLen * 0.5, 0, 0.0032, rodLen, 8);
  rodMesh.name = `${name}.pendulumRod`;
  rodMesh.userData.nxNoBake = true;

  // Gleaming turned lenticular brass pendulum bob (lens profile rotated to face +Z).
  const bobGeo = revolveGeometry(K, [
    [0, -0.018, 0, 1],
    [bobRadius * 0.55, -0.015, bobRadius * 0.55, 0],
    [bobRadius * 0.94, -0.006, bobRadius * 0.94, 0],
    [bobRadius, 0, bobRadius, 1],
    [bobRadius * 0.94, 0.006, bobRadius * 0.94, 0],
    [bobRadius * 0.55, 0.015, bobRadius * 0.55, 0],
    [0, 0.018, 0, 1],
  ], { segs: 28 });
  bobGeo.rotateX(PI / 2);
  K.ensureOutward(bobGeo);
  const bobMesh = K.solid(K.mesh(pendulumPivot, bobGeo, brassMat, 0, -rodLen, 0));
  bobMesh.name = `${name}.pendulumBob`;
  bobMesh.userData.nxNoBake = true;

  // Rating nut finial below the brass bob.
  const nutMesh = K.cyl(pendulumPivot, brassMat, 0, -rodLen - bobRadius - 0.014, 0, 0.006, 0.028, 10, 0.003);
  nutMesh.name = `${name}.pendulumNut`;
  nutMesh.userData.nxNoBake = true;

  // Twin brass counterweights suspended on fine blackened chains flanking the pendulum.
  const weightAnchors = [];
  const weightSpecs = [
    { side: -1, x: -0.104, baseY: plinthH + waistH * 0.58, label: 'weightL' },
    { side: 1, x: 0.104, baseY: plinthH + waistH * 0.46, label: 'weightR' },
  ];
  for (const ws of weightSpecs) {
    const chainTop = waistTop - 0.02;
    const chainLen = Math.max(0.1, chainTop - (ws.baseY + 0.095));
    K.cyl(g, ironMat, ws.x, chainTop - chainLen / 2, 0.026, 0.0018, chainLen, 6).name = `${name}.chain_${ws.label}`;
    const wGroup = K.dynamic(g, `${name}.${ws.label}`, ws.x, ws.baseY, 0.026);
    const wGeo = turnedGeometry(K, [
      [0, -0.085],
      [0.021, -0.085, null, 1],
      [0.022, -0.075],
      [0.022, 0.075],
      [0.021, 0.085, null, 1],
      [0.008, 0.092],
      [0, 0.095],
    ], 18);
    const wMesh = K.solid(K.mesh(wGroup, wGeo, brassMat));
    wMesh.name = `${name}.${ws.label}`;
    wMesh.userData.nxNoBake = true;
    weightAnchors.push({ group: wGroup, baseY: ws.baseY, side: ws.side });
  }

  // ── 4. Hood, Recessed Roman-Numeral Dial & Independent Hands ────────────────
  const hoodW = width * 0.94;
  const hoodD = depth * 0.94;
  // Transition moulding cornice between waist and hood.
  K.roundedBox(g, trimMat, 0, hoodBase + 0.018, 0, hoodW * 1.03, 0.036, hoodD * 1.03, { radius: 0.004, segments: 2 }).name = `${name}.hoodLedge`;

  // Hood carcass box (solid back + sides + top, recessed front bezel for dial).
  K.boxOn(g, woodMat, 0, hoodBase + 0.036, -0.018, hoodW * 0.92, hoodBodyH - 0.036, hoodD * 0.84).name = `${name}.hoodBody`;
  for (const sx of [-1, 1]) {
    // Turned flanking hood colonnettes with brass capitals and bases.
    const cx = sx * (hoodW * 0.45);
    const cz = hoodD * 0.42;
    K.cylOn(g, trimMat, cx, hoodBase + 0.036, cz, 0.018, hoodBodyH - 0.056, 14).name = `${name}.hoodCol${sx < 0 ? 'L' : 'R'}`;
    K.cylOn(g, brassMat, cx, hoodBase + 0.036, cz, 0.022, 0.018, 14).name = `${name}.hoodColBase${sx < 0 ? 'L' : 'R'}`;
    K.cylOn(g, brassMat, cx, hoodTop - 0.038, cz, 0.023, 0.020, 14).name = `${name}.hoodColCap${sx < 0 ? 'L' : 'R'}`;
  }

  // Upper hood cornice slab.
  K.roundedBox(g, trimMat, 0, hoodTop, 0, hoodW * 1.06, 0.034, hoodD * 1.06, { radius: 0.004, segments: 2 }).name = `${name}.hoodCornice`;

  // Recessed Roman-numeral dial + raised brass bezel ring + spandrel bosses.
  const dialR = Math.min(hoodW * 0.31, hoodBodyH * 0.34);
  const dialY = hoodBase + 0.036 + (hoodBodyH - 0.036) * 0.50;
  const dialZ = hoodD * 0.42 - 0.012;
  const dialCenter = K.anchor(g, `${name}.dialCenter`, 0, dialY, dialZ);

  // Dark recessed square dial surround frame + four corner brass spandrel ornaments.
  K.box(g, trimMat, 0, dialY, dialZ - 0.008, dialR * 2.28, dialR * 2.28, 0.014).name = `${name}.dialPlate`;
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) {
      K.solid(K.mesh(g, beadGeometry(0.016, 0.016, 0.008, 10), brassMat, sx * dialR * 0.92, dialY + sy * dialR * 0.92, dialZ + 0.001)).name = `${name}.spandrel`;
    }
  }

  const dialFace = K.solid(K.mesh(g, dialFaceGeometry(K, dialR, 0.008, 36), dialMat, 0, dialY, dialZ + 0.002));
  dialFace.name = `${name}.dialFace`;

  // Turned brass bezel ring encircling the dial.
  const bezelRing = K.ring(g, brassMat, 0, dialY, dialZ + 0.007, dialR + 0.004, 0.008, 32, 10);
  bezelRing.rotation.x = 0; // face +Z
  bezelRing.name = `${name}.dialBezel`;

  // Independent Hour & Minute Hands (proud of dial face, zero z-fighting).
  const hourHandPivot = K.dynamic(g, `${name}.hourHand`, 0, dialY, dialZ + 0.013);
  const hourMesh = K.solid(K.mesh(hourHandPivot, buildClockHand(K, dialR * 0.54, dialR * 0.14, 0.012, 0.003), ironMat));
  hourMesh.name = `${name}.hourHandMesh`;
  hourMesh.userData.nxNoBake = true;

  const minuteHandPivot = K.dynamic(g, `${name}.minuteHand`, 0, dialY, dialZ + 0.018);
  const minuteMesh = K.solid(K.mesh(minuteHandPivot, buildClockHand(K, dialR * 0.80, dialR * 0.18, 0.009, 0.003), ironMat));
  minuteMesh.name = `${name}.minuteHandMesh`;
  minuteMesh.userData.nxNoBake = true;

  // Central brass hand collet nut.
  K.cyl(g, brassMat, 0, dialY, dialZ + 0.020, 0.008, 0.007, 12).rotation.x = PI / 2;

  // ── 5. Carved Spire / Arch Crown Pediment (hoodTop .. height) ───────────────
  const finialGeo = turnedGeometry(K, [
    [0, 0],
    [0.022, 0, null, 1],
    [0.020, 0.016],
    [0.012, 0.032],
    [0.018, 0.052],
    [0.009, 0.088],
    [0.004, 0.135],
    [0, 0.155],
  ], 14);

  if (styleKey === 'ebony_gothic') {
    // Pointed Gothic gable pediment + 3 carved pinnacle spires!
    const gableW = hoodW * 0.94;
    const gableH = crownH * 0.68;
    const gableShape = new T.Shape();
    gableShape.moveTo(-gableW / 2, 0);
    gableShape.quadraticCurveTo(-gableW * 0.28, gableH * 0.62, 0, gableH);
    gableShape.quadraticCurveTo(gableW * 0.28, gableH * 0.62, gableW / 2, 0);
    gableShape.closePath();
    const gableGeo = new T.ExtrudeGeometry(gableShape, { depth: hoodD * 0.78, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 1, curveSegments: 14 });
    gableGeo.translate(0, 0, -hoodD * 0.39);
    K.applyBoxProjectedUVs(gableGeo, 0.5);
    K.ensureOutward(gableGeo);
    K.solid(K.mesh(g, gableGeo, woodMat, 0, hoodTop + 0.016, 0)).name = `${name}.gothicGable`;

    // Recessed trefoil-style brass boss in the Gothic gable tympanum.
    K.solid(K.mesh(g, beadGeometry(0.024, 0.024, 0.01, 14), brassMat, 0, hoodTop + gableH * 0.44, hoodD * 0.40)).name = `${name}.gableBoss`;

    // Central tall spire finial + flanking corner Gothic pinnacles.
    const centerSpire = K.solid(K.mesh(g, finialGeo, trimMat, 0, hoodTop + gableH - 0.015, 0));
    centerSpire.scale.set(0.95, (crownH - gableH + 0.02) / 0.155, 0.95);
    centerSpire.name = `${name}.centerSpire`;
    for (const sx of [-1, 1]) {
      const spire = K.solid(K.mesh(g, finialGeo, trimMat, sx * (hoodW * 0.46), hoodTop + 0.015, hoodD * 0.36));
      spire.scale.set(0.85, 0.88, 0.85);
      spire.name = `${name}.cornerSpire${sx < 0 ? 'L' : 'R'}`;
    }
  } else {
    // Walnut Tallcase: Swan-neck scrolled pediment arches + 3 turned brass urn finials.
    const archH = crownH * 0.52;
    for (const sx of [-1, 1]) {
      const scrollShape = new T.Shape();
      scrollShape.moveTo(sx * hoodW * 0.48, 0);
      scrollShape.quadraticCurveTo(sx * hoodW * 0.38, archH * 1.15, sx * hoodW * 0.10, archH * 0.92);
      scrollShape.lineTo(sx * hoodW * 0.12, archH * 0.56);
      scrollShape.quadraticCurveTo(sx * hoodW * 0.32, archH * 0.72, sx * hoodW * 0.40, 0);
      scrollShape.closePath();
      const sGeo = new T.ExtrudeGeometry(scrollShape, { depth: hoodD * 0.76, bevelEnabled: false, curveSegments: 12 });
      sGeo.translate(0, 0, -hoodD * 0.38);
      K.ensureOutward(sGeo);
      K.solid(K.mesh(g, sGeo, woodMat, 0, hoodTop + 0.016, 0)).name = `${name}.swanNeck${sx < 0 ? 'L' : 'R'}`;
    }
    K.boxOn(g, woodMat, 0, hoodTop + 0.016, 0, 0.075, archH * 0.82, hoodD * 0.64).name = `${name}.finialPlinth`;
    const urn = K.solid(K.mesh(g, finialGeo, brassMat, 0, hoodTop + 0.016 + archH * 0.80, 0));
    urn.scale.set(1.05, (crownH - archH * 0.80) / 0.155, 1.05);
    urn.name = `${name}.centerFinial`;
    for (const sx of [-1, 1]) {
      const sideUrn = K.solid(K.mesh(g, finialGeo, brassMat, sx * hoodW * 0.45, hoodTop + 0.016, hoodD * 0.32));
      sideUrn.scale.set(0.75, 0.72, 0.75);
      sideUrn.name = `${name}.sideFinial${sx < 0 ? 'L' : 'R'}`;
    }
  }

  // ── 6. Frame-Pure Zero-Allocation Time & Pendulum Controller ───────────────
  function setTime(t, timeOpts = null) {
    const startHour = timeOpts?.startHour ?? 11;
    const startMinute = timeOpts?.startMinute ?? 58;
    const amplitude = clamp(timeOpts?.amplitude ?? 0.165, 0, 0.24);
    const loopPeriod = timeOpts?.loopPeriod ?? null;
    const oscillations = timeOpts?.oscillations ?? null;

    let effPeriod = timeOpts?.period ?? 2.0;
    if (loopPeriod && loopPeriod > 0 && oscillations && oscillations > 0) {
      effPeriod = loopPeriod / oscillations;
    } else if (loopPeriod && loopPeriod > 0) {
      const cycles = Math.max(1, Math.round(loopPeriod / effPeriod));
      effPeriod = loopPeriod / cycles;
    }

    // Harmonic pendulum swing around Z axis (exact 0 at integer multiples of effPeriod).
    pendulumPivot.rotation.z = amplitude * sin((TAU * t) / effPeriod);

    // Hands advance cleanly clockwise (-Z rotation when facing +Z).
    const totalMinutes = startMinute + t / 60;
    const totalHours = startHour + totalMinutes / 60;
    minuteHandPivot.rotation.z = -(totalMinutes / 60) * TAU;
    hourHandPivot.rotation.z = -(totalHours / 12) * TAU;

    // Subtle slow counterweight descent when not in strict loop mode.
    const drift = loopPeriod && loopPeriod > 0 ? 0 : clamp(t * 0.000018, -0.08, 0.14);
    for (let i = 0; i < weightAnchors.length; i++) {
      const w = weightAnchors[i];
      w.group.position.y = w.baseY - drift * (w.side < 0 ? 1.0 : 0.82);
    }
  }

  // Initialize cleanly at t = 0.
  setTime(0);

  // ── 7. Spatial Solids, Physical Body & Anchor Contracts ────────────────────
  const solids = [
    solidSpan('plinth', -width / 2, width / 2, 0, plinthH, -depth / 2, depth / 2),
    solidSpan('waist', -waistW / 2, waistW / 2, plinthH, waistTop, -waistD / 2, waistD / 2),
    solidSpan('hood', -hoodW / 2, hoodW / 2, hoodBase, height, -hoodD / 2, hoodD / 2),
  ];

  const variantId = `instrument.pendulum_clock_${styleKey}`;
  const variant = CLOCK_VARIANTS[variantId];
  tagFurniture(g, {
    id: name,
    kind: 'clock',
    solids,
    wallBacked: opts.wallBacked,
    ...bodySpec(g, variant),
  });

  tagSurface(g, {
    id: `${name}.hoodLedge`,
    type: 'ledge',
    topY: hoodTop + 0.017,
    rect: { minX: -hoodW * 0.45, maxX: hoodW * 0.45, minZ: -hoodD * 0.42, maxZ: hoodD * 0.42 },
    edges: { minZ: 'wall_backed', maxZ: 'free', minX: 'free', maxX: 'free' },
  });

  tagAnchors(g, {
    handle: {
      name: 'waistDoorKnob',
      at: [knobX, knobY, knobZ],
      y: [0, 1, 0],
      z: [0, 0, 1],
      kind: 'knob',
      motion: 'pull',
      arm: 0,
      min: 0,
      max: 0.02,
      radius: 0.009,
      length: 0.016,
      handPose: 'writing_pinch',
    },
  });

  const hoodTopAnchor = K.anchor(g, `${name}.hoodTop`, 0, height, 0);

  return expose(
    g,
    { setTime },
    {
      pendulumPivot,
      dialCenter,
      hoodTop: hoodTopAnchor,
      hourHand: hourHandPivot,
      minuteHand: minuteHandPivot,
    },
    {
      style: styleKey,
      label: spec.label,
      width,
      depth,
      height,
      waistOpenWidth: openW,
      pendulumRodLen: rodLen,
      pendulumBobRadius: bobRadius,
      variantId,
    },
  );
}
