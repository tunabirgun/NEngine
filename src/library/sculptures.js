/**
 * NEngine Classical Sculptures Catalog (1:1 Metres)
 *
 * Watertight 2-manifold neoclassical marble, plaster, and bronze busts on turned stone plinths:
 *   - `athena`: Crested Corinthian helmet pushed back on brow, calm serene classical face,
 *     draped aegis shoulders, and a dedicated flat-crowned helmet crest `perch` / `top` anchor.
 *   - `philosopher`: Bearded classical sage with carved wavy hair locks and draped himation.
 *   - `laureate`: Classical portrait bust crowned with a sculpted laurel wreath circlet.
 *
 * Local origin `(0, 0, 0)` rests flush on the underside of the plinth (`y = 0`); faces `+Z`.
 */

import * as T from '../core/three.js';
import { clamp, ease, hash2, smoothNoise2 } from '../core/math.js';
import { tagProp, tagSurface } from '../validation/spatial_tags.js';
import { expose, seat, uid } from './common.js';
import { bodySpec } from './bodies.js';
import { tagAnchors } from './anchors.js';
import { defineVariants, designRow } from './physical.js';
import { beadGeometry, revolveGeometry, sweepGeometry, turnedGeometry } from './vessels/forms.js';

const PI = Math.PI;
const TAU = PI * 2;
const { sin, cos } = Math;

const MARBLE_TEX_CACHE = new Map();

function createVeinedMarbleTexture(baseHex = '#C8C2B8', veinHex = '#8C8780', seed = 433) {
  const key = `${baseHex}|${veinHex}|${seed}`;
  if (MARBLE_TEX_CACHE.has(key)) return MARBLE_TEX_CACHE.get(key);
  const parse = (h) => {
    const n = parseInt(String(h).replace('#', ''), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  };
  const base = parse(baseHex);
  const vein = parse(veinHex);
  const N = 128;
  const data = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const u = x / N;
      const v = y / N;
      const bend = 2.4 * (smoothNoise2(u, v, 3, 3, seed) - 0.5) + 1.0 * (smoothNoise2(u, v, 9, 9, seed + 6) - 0.5);
      const main = 1 - Math.abs(sin(PI * (u + 2 * v) + bend));
      const fine = 1 - Math.abs(sin(PI * (2 * u - v) - 1.2 * bend + 0.9));
      const str = clamp(0.42 * ease(0.74, 1.0, main) * smoothNoise2(u, v, 4, 4, seed + 12) + 0.22 * ease(0.92, 1.0, fine), 0, 0.55);
      const cloud = (smoothNoise2(u, v, 6, 6, seed + 18) - 0.5) * 9 + (hash2(x, y, seed + 24) - 0.5) * 3;
      const off = (y * N + x) * 4;
      data[off] = Math.round(clamp(base[0] * (1 - str) + vein[0] * str + cloud, 0, 238));
      data[off + 1] = Math.round(clamp(base[1] * (1 - str) + vein[1] * str + cloud, 0, 238));
      data[off + 2] = Math.round(clamp(base[2] * (1 - str) + vein[2] * str + cloud, 0, 238));
      data[off + 3] = 255;
    }
  }
  const tex = new T.DataTexture(data, N, N, T.RGBAFormat);
  tex.colorSpace = T.SRGBColorSpace;
  tex.wrapS = T.RepeatWrapping;
  tex.wrapT = T.RepeatWrapping;
  tex.repeat.set(1.4, 1.4);
  tex.needsUpdate = true;
  MARBLE_TEX_CACHE.set(key, tex);
  return tex;
}

export const SCULPTURE_SOURCES = Object.freeze({
  MET_BUST: 'The Metropolitan Museum of Art, classical marble portrait bust proportions (neoclassical socle and draped shoulders)',
  VAM_BUST: 'Victoria and Albert Museum, neoclassical plaster and marble helmeted bust records (height and base ratio)',
});

export const SCULPTURE_CATALOG = Object.freeze({
  athena: Object.freeze({
    style: 'athena',
    label: 'Helmeted Classical Bust',
    width: 0.24,
    depth: 0.21,
    height: 0.43,
    perchY: 0.422,
    perchZ: -0.008,
    eraStart: -450,
    eraEnd: null,
  }),
  philosopher: Object.freeze({
    style: 'philosopher',
    label: 'Bearded Philosopher Bust',
    width: 0.24,
    depth: 0.20,
    height: 0.38,
    perchY: 0.376,
    perchZ: 0.0,
    eraStart: -400,
    eraEnd: null,
  }),
  laureate: Object.freeze({
    style: 'laureate',
    label: 'Laureate Portrait Bust',
    width: 0.24,
    depth: 0.20,
    height: 0.38,
    perchY: 0.376,
    perchZ: 0.0,
    eraStart: -200,
    eraEnd: null,
  }),
});

const BUST_BODY_RULES = Object.freeze({
  fallback: 'marble',
  material: Object.freeze({
    sculpture_marble: Object.freeze({ material: 'marble', fill: 0.65 }),
    sculpture_plaster: Object.freeze({ material: 'plaster', fill: 0.72 }),
    sculpture_bronze: Object.freeze({ material: 'bronze', fill: 0.22 }),
    sculpture_stone: Object.freeze({ material: 'limestone', fill: 0.75 }),
    sculpture_gilt: Object.freeze({ material: 'brass', fill: 0.3 }),
  }),
});

export const SCULPTURE_VARIANTS = defineVariants([
  designRow({
    id: 'decor.classical_bust_athena',
    family: 'decor',
    label: 'Helmeted Classical Bust',
    eraStart: -450,
    eraEnd: null,
    culture: ['greek', 'roman', 'european', 'american'],
    style: 'classical_revival',
    size: [0.235, 0.182, 0.422],
    range: { w: [0.16, 0.42], d: [0.14, 0.38], h: [0.28, 0.72] },
    kg: 12.9,
    materials: ['marble'],
    factory: 'createClassicalBust',
    options: { style: 'athena' },
    body: BUST_BODY_RULES,
    src: ['MET_BUST', 'VAM_BUST'],
  }),
  designRow({
    id: 'decor.classical_bust_philosopher',
    family: 'decor',
    label: 'Bearded Philosopher Bust',
    eraStart: -400,
    eraEnd: null,
    culture: ['greek', 'roman', 'european', 'american'],
    style: 'classical_revival',
    size: [0.235, 0.173, 0.378],
    range: { w: [0.16, 0.42], d: [0.14, 0.38], h: [0.26, 0.68] },
    kg: 11.7,
    materials: ['marble'],
    factory: 'createClassicalBust',
    options: { style: 'philosopher' },
    body: BUST_BODY_RULES,
    src: ['MET_BUST'],
  }),
  designRow({
    id: 'decor.classical_bust_laureate',
    family: 'decor',
    label: 'Laureate Portrait Bust',
    eraStart: -200,
    eraEnd: null,
    culture: ['roman', 'european', 'american'],
    style: 'classical_revival',
    size: [0.235, 0.169, 0.378],
    range: { w: [0.16, 0.42], d: [0.14, 0.38], h: [0.26, 0.68] },
    kg: 11.2,
    materials: ['marble'],
    factory: 'createClassicalBust',
    options: { style: 'laureate' },
    body: BUST_BODY_RULES,
    src: ['MET_BUST'],
  }),
], { sources: SCULPTURE_SOURCES });

function bustMaterials(K, finishKey = 'marble', customColor = null) {
  if (finishKey === 'plaster') {
    return {
      main: K.mat(customColor || '#CFC9BC', 0.76, 0.0, { name: 'sculpture_plaster' }),
      plinth: K.mat('#B9B2A5', 0.8, 0.0, { name: 'sculpture_stone' }),
      accent: K.mat('#C6BFB2', 0.72, 0.0, { name: 'sculpture_plaster' }),
    };
  }
  if (finishKey === 'bronze') {
    return {
      main: K.mat(customColor || '#463C32', 0.42, 0.64, { name: 'sculpture_bronze' }),
      plinth: K.mat('#2A282B', 0.56, 0.05, { name: 'sculpture_stone' }),
      accent: K.mat('#685842', 0.36, 0.68, { name: 'sculpture_gilt' }),
    };
  }
  // Default: calm pallid neoclassical veined Carrara marble calibrated below highlight shoulder (<= 243 sRGB).
  const marbleMap = createVeinedMarbleTexture(customColor || '#C8C2B8', '#8D8780', 433);
  const plinthMap = createVeinedMarbleTexture('#B3ADA3', '#7A746C', 461);
  const accentMap = createVeinedMarbleTexture('#BEB7AB', '#847E76', 479);
  return {
    main: K.mat('#FFFFFF', 0.50, 0.02, { name: 'sculpture_marble', map: marbleMap }),
    plinth: K.mat('#FFFFFF', 0.60, 0.02, { name: 'sculpture_stone', map: plinthMap }),
    accent: K.mat('#FFFFFF', 0.46, 0.04, { name: 'sculpture_marble', map: accentMap }),
  };
}

/**
 * Watertight sculpted classical bust shoulders & draped torso.
 */
function buildDrapedShoulders(K) {
  const profile = [
    [0, 0.108, 0, 1],
    [0.056, 0.112, 0.046, 0],
    [0.092, 0.132, 0.064, 0],
    [0.116, 0.162, 0.074, 0],
    [0.120, 0.194, 0.076, 0],
    [0.104, 0.214, 0.068, 0],
    [0.062, 0.226, 0.054, 0],
    [0.036, 0.232, 0.036, 0],
    [0, 0.236, 0, 1],
  ];
  return revolveGeometry(K, profile, {
    segs: 32,
    warp(p, row, th) {
      const v = clamp((p[1] - 0.108) / 0.128, 0, 1);
      // Slight pectoral fullness in front (+Z) and gentle diagonal drapery ridges.
      const front = Math.max(0, cos(th));
      const foldWave = sin(th * 4.0 + v * 6.5) * 0.0032 * sin(PI * v);
      p[2] += 0.008 * front * sin(PI * v) + foldWave * cos(th);
      p[0] += foldWave * sin(th);
    },
  });
}

/**
 * Watertight sculpted neoclassical head with clean architectural Greco-Roman facial planes:
 * straight Greek nasal bridge, defined superciliary brow ridge, recessed orbital eye sockets
 * with serene marble eyelid curves, sculpted classical lips & philtrum, tapered cheekbones,
 * jawline, and chin — zero seams, single continuous Carrara marble volume.
 */
function buildClassicalHead(K) {
  // Dense 33-ring profile for crisp classical facial anatomy with zero facet steps.
  const rings = 32;
  const y0 = 0.242;
  const y1 = 0.376;
  const profile = [[0, y0, 0, 1]];
  for (let i = 1; i < rings; i++) {
    const v = i / rings;
    const y = y0 + (y1 - y0) * v;
    // Classical Greco-Roman cranial oval: narrower tapered chin -> full cheekbones -> broad cranium dome.
    let rx;
    let rz;
    if (v < 0.22) {
      const u = v / 0.22;
      rx = 0.022 + 0.026 * Math.pow(u, 0.72);
      rz = 0.028 + 0.030 * Math.pow(u, 0.68);
    } else if (v < 0.72) {
      const u = (v - 0.22) / 0.50;
      rx = 0.048 + 0.011 * sin(PI * Math.pow(u, 0.85));
      rz = 0.058 + 0.011 * sin(PI * Math.pow(u, 0.82));
    } else {
      const u = (v - 0.72) / 0.28;
      const dome = Math.sqrt(Math.max(0.01, 1 - u * u));
      rx = 0.054 * dome;
      rz = 0.064 * dome;
    }
    profile.push([rx, y, rz, 0]);
  }
  profile.push([0, y1, 0, 1]);

  return revolveGeometry(K, profile, {
    segs: 48,
    warp(p, row, th) {
      const y = p[1];
      const front = Math.max(0, cos(th));
      const absSin = Math.abs(sin(th));

      // 1. Forehead plane & arched superciliary brow ridge.
      const browArch = 0.321 + 0.004 * Math.exp(-Math.pow((absSin - 0.32) / 0.20, 2));
      const browBand = Math.exp(-Math.pow((y - browArch) / 0.0085, 2)) * Math.exp(-Math.pow(absSin / 0.62, 2));

      // 2. Straight classical Greek nasal bridge descending cleanly from brow to nasal tip + subtle alar wings.
      const noseCenter = Math.exp(-Math.pow(absSin / 0.115, 2)) * front;
      let noseProfile = 0;
      if (y >= 0.286 && y <= 0.324) {
        const u = (y - 0.286) / 0.038; // 0 = base/tip, 1 = glabella/brow root
        // Straight classical bridge peaking cleanly at nasal tip (u ~ 0.16), curving sharply under septum.
        noseProfile = u < 0.16 ? sin((u / 0.16) * (PI * 0.5)) : 1.0 - 0.42 * ((u - 0.16) / 0.84);
      }
      const nostrilWing = Math.exp(-Math.pow((y - 0.291) / 0.0048, 2)) * Math.exp(-Math.pow((absSin - 0.16) / 0.065, 2)) * front;

      // 3. Recessed orbital eye sockets with serene classical marble upper/lower eyelid relief.
      const eyeSocket = Math.exp(-Math.pow((y - 0.309) / 0.0085, 2)) * Math.exp(-Math.pow((absSin - 0.31) / 0.135, 2)) * front;
      const upperLid = Math.exp(-Math.pow((y - 0.3125) / 0.0026, 2)) * Math.exp(-Math.pow((absSin - 0.31) / 0.105, 2)) * front;
      const lowerLid = Math.exp(-Math.pow((y - 0.3045) / 0.0024, 2)) * Math.exp(-Math.pow((absSin - 0.31) / 0.095, 2)) * front;

      // 4. Sculpted classical cheekbones & tapered sub-malar plane.
      const cheek = Math.exp(-Math.pow((y - 0.295) / 0.014, 2)) * Math.exp(-Math.pow((absSin - 0.55) / 0.20, 2)) * front;
      const hollow = Math.exp(-Math.pow((y - 0.273) / 0.012, 2)) * Math.exp(-Math.pow((absSin - 0.50) / 0.18, 2)) * front;

      // 5. Classical lips (Cupid's bow upper lip, parted crease, full lower lip, mentolabial cleft & chin).
      const lipSpan = Math.exp(-Math.pow(absSin / 0.24, 2)) * front;
      const upperLip = Math.exp(-Math.pow((y - 0.2745) / 0.0032, 2)) * lipSpan;
      const lipPart = Math.exp(-Math.pow((y - 0.2712) / 0.0016, 2)) * Math.exp(-Math.pow(absSin / 0.21, 2)) * front;
      const lowerLip = Math.exp(-Math.pow((y - 0.2675) / 0.0034, 2)) * Math.exp(-Math.pow(absSin / 0.20, 2)) * front;
      const chinCleft = Math.exp(-Math.pow((y - 0.2615) / 0.0032, 2)) * Math.exp(-Math.pow(absSin / 0.24, 2)) * front;
      const chin = Math.exp(-Math.pow((y - 0.252) / 0.009, 2)) * Math.exp(-Math.pow(absSin / 0.34, 2)) * front;

      // 6. Subtle cranial occiput & jaw taper for true sculptural 3/4 profile.
      const occiput = Math.exp(-Math.pow((y - 0.326) / 0.032, 2)) * Math.max(0, -cos(th));

      p[2] += 0.0062 * browBand * front;
      p[2] += 0.0142 * noseProfile * noseCenter + 0.0042 * nostrilWing;
      p[2] -= 0.0068 * eyeSocket;
      p[2] += 0.0034 * upperLid + 0.0022 * lowerLid;
      p[2] += 0.0046 * cheek - 0.0028 * hollow;
      p[2] += 0.0052 * upperLip - 0.0034 * lipPart + 0.0048 * lowerLip - 0.0028 * chinCleft + 0.0072 * chin;
      p[2] -= 0.0085 * occiput;
      // Gently sculpt tapered jawline width below cheekbones.
      if (y < 0.282 && y > 0.245) {
        const jawTaper = sin(PI * ((y - 0.245) / 0.037)) * 0.0045 * (1 - front * 0.5);
        p[0] *= 1 - jawTaper * 8.0;
      }
    },
  });
}

/**
 * Adds a true pushed-back Corinthian helmet (with sculpted visor eye-openings, pointed nasal
 * guard, sweeping cheek-flanges, and gracefully curved horsehair crest plume) for `style: 'athena'`.
 * Returns exact `{ perchY, perchZ }` of the flat crest summit plateau so a bird's talons sit at 0.00 mm.
 */
function addCorinthianHelmet(K, g, mainMat, accentMat, name) {
  // Bake the pushed-back tilt (-0.56 rad) directly into the helmet geometry so its world AABB
  // is tight and never inflates above the horizontal crest perch summit plateau!
  const helmTilt = -0.56;
  const helmY = 0.330;
  const helmZ = -0.016;

  // Sculpted Corinthian helmet dome with recessed frontal visor eye-openings & central nasal guard!
  const bowlGeo = revolveGeometry(K, [
    [0, -0.036, 0, 1],
    [0.059, -0.028, 0.068, 0],
    [0.066, 0.002, 0.076, 0],
    [0.064, 0.028, 0.074, 0],
    [0.056, 0.048, 0.064, 0],
    [0.038, 0.062, 0.044, 0],
    [0, 0.068, 0, 1],
  ], {
    segs: 36,
    warp(p, row, th) {
      const y = p[1];
      const front = Math.max(0, cos(th));
      const absSin = Math.abs(sin(th));
      // Subtle Corinthian carinated ridge encircling the helmet mid-crown.
      const ridge = Math.exp(-Math.pow((y - 0.018) / 0.006, 2)) * 0.0038;
      // Recessed iconic almond eye-slit visor sockets high on the pushed-back helmet front!
      const visorEye = Math.exp(-Math.pow((y - 0.004) / 0.0095, 2)) * Math.exp(-Math.pow((absSin - 0.34) / 0.145, 2)) * front;
      // Raised nasal guard ridge between the two Corinthian helmet eye-openings.
      const nasalGuard = Math.exp(-Math.pow((y + 0.002) / 0.015, 2)) * Math.exp(-Math.pow(absSin / 0.11, 2)) * front;
      // Flared cheek-guard rims sweeping down the lower helmet front edges.
      const cheekRim = Math.exp(-Math.pow((y + 0.016) / 0.012, 2)) * Math.exp(-Math.pow((absSin - 0.56) / 0.22, 2)) * front;

      p[0] += sin(th) * ridge;
      p[2] += cos(th) * ridge;
      p[2] -= 0.0085 * visorEye;
      p[2] += 0.0068 * nasalGuard + 0.0055 * cheekRim;
    },
  });
  bowlGeo.rotateX(helmTilt);
  bowlGeo.translate(0, helmY, helmZ);
  K.ensureOutward(bowlGeo);
  K.solid(K.mesh(g, bowlGeo, mainMat)).name = `${name}.helmetBowl`;

  // Sculpted arched brow trim framing the Corinthian eye cutouts & nasal guard.
  for (const sx of [-1, 1]) {
    const browRim = sweepGeometry(K, [
      [0, -0.014, 0.074],
      [sx * 0.010, 0.012, 0.078],
      [sx * 0.032, 0.018, 0.072],
      [sx * 0.054, 0.006, 0.056],
      [sx * 0.062, -0.018, 0.026],
    ], { width: 0.0075, thick: 0.006, side: [0, 1, 0], radial: 8, tubular: 16 });
    browRim.rotateX(helmTilt);
    browRim.translate(0, helmY, helmZ);
    K.ensureOutward(browRim);
    K.solid(K.mesh(g, browRim, accentMat)).name = `${name}.helmetVisorRim${sx > 0 ? 'L' : 'R'}`;
  }

  // Sculpted crest holder pedestal & gracefully sweeping Corinthian horsehair plume!
  // Note: `rotateY(+PI / 2)` maps Shape X -> -Z, so negative X is FRONT (+Z, atop the pushed-back
  // helmet brow) and positive X is REAR (-Z, cascading gracefully down the back of the helmet!).
  // Keeps a broad flat summit plateau (`width 54 mm`, `length 78 mm`) at y = 0.422 m for 0.00 mm perch contact!
  const crestShape = new T.Shape();
  crestShape.moveTo(-0.046, 0.356);
  crestShape.bezierCurveTo(-0.068, 0.382, -0.064, 0.414, -0.040, 0.419);
  crestShape.lineTo(0.038, 0.419); // solid horizontal perch summit plateau!
  crestShape.bezierCurveTo(0.078, 0.414, 0.098, 0.372, 0.086, 0.304); // graceful sweeping rear plume tail!
  crestShape.quadraticCurveTo(0.072, 0.282, 0.056, 0.300);
  crestShape.bezierCurveTo(0.062, 0.342, 0.044, 0.368, -0.012, 0.356);
  crestShape.closePath();

  const crestDepth = 0.048;
  const crestBevel = 0.003;
  const crestGeo = new T.ExtrudeGeometry(crestShape, {
    depth: crestDepth,
    bevelEnabled: true,
    bevelThickness: crestBevel,
    bevelSize: crestBevel,
    bevelSegments: 2,
    curveSegments: 20,
  });
  crestGeo.translate(0, 0, -crestDepth / 2);
  crestGeo.rotateY(PI / 2);
  K.applyBoxProjectedUVs(crestGeo, 0.35);
  K.ensureOutward(crestGeo);
  const crestMesh = K.solid(K.mesh(g, crestGeo, accentMat));
  crestMesh.name = `${name}.helmetCrest`;

  // Measure exact summit Y directly from the crest geometry for 0.00 mm perch accuracy!
  crestGeo.computeBoundingBox();
  const perchY = crestGeo.boundingBox.max.y;
  const perchZ = 0.002;

  // Softly sculpted wavy classical hair framing the temples & nape seamlessly beneath the helmet rim.
  for (const sx of [-1, 1]) {
    const wave1 = sweepGeometry(K, [
      [sx * 0.044, 0.330, 0.026],
      [sx * 0.058, 0.312, 0.010],
      [sx * 0.060, 0.284, -0.008],
      [sx * 0.048, 0.256, -0.024],
    ], { width: (u) => 0.019 + 0.006 * sin(PI * u), thick: (u) => 0.015 + 0.004 * sin(PI * u), side: [0, 0, 1], radial: 10, tubular: 14 });
    K.solid(K.mesh(g, wave1, mainMat)).name = `${name}.curl${sx > 0 ? 'L' : 'R'}`;
  }

  return { perchY, perchZ };
}

function addPhilosopherHairAndBeard(K, g, mainMat, accentMat, name) {
  // Full sculpted wavy classical hair mass receding cleanly above the brow and framing temples & nape.
  const hairCap = revolveGeometry(K, [
    [0, 0.296, 0, 1],
    [0.061, 0.304, 0.060, 0],
    [0.065, 0.338, 0.068, 0],
    [0.051, 0.368, 0.056, 0],
    [0, 0.378, 0, 1],
  ], {
    segs: 28,
    warp(p, row, th) {
      // Recede hair mass cleanly above the sculpted forehead & brow while keeping full locks at temples & nape.
      const faceMask = Math.max(0, cos(th));
      if (p[1] < 0.348) p[2] -= 0.028 * Math.pow(faceMask, 0.72);
      const wave = 0.0032 * sin(th * 11.0 + p[1] * 48.0);
      p[0] += sin(th) * wave;
      p[2] += cos(th) * wave;
    },
  });
  K.solid(K.mesh(g, hairCap, accentMat, 0, 0, -0.010)).name = `${name}.hairCap`;

  // Dignified sculpted classical beard integrated smoothly along jaw, chin, and upper chest (leaving lips clear).
  const beardGeo = revolveGeometry(K, [
    [0, 0.214, 0, 1],
    [0.030, 0.224, 0.042, 0],
    [0.045, 0.244, 0.054, 0],
    [0.051, 0.264, 0.054, 0],
    [0.046, 0.278, 0.046, 0],
    [0, 0.282, 0, 1],
  ], {
    segs: 28,
    warp(p, row, th) {
      // Sculpt beard predominantly on front jaw/chin (+Z) with organic fluted curl ribs.
      const back = Math.max(0, -cos(th));
      p[2] -= 0.034 * back;
      p[2] += 0.0035 * sin(th * 14) * Math.max(0, cos(th));
    },
  });
  K.solid(K.mesh(g, beardGeo, accentMat, 0, 0, 0.009)).name = `${name}.beard`;

  return { perchY: 0.378, perchZ: -0.010 };
}

function addLaureateWreath(K, g, mainMat, accentMat, name) {
  // Classical cropped wavy hair crown.
  const hairCap = revolveGeometry(K, [
    [0, 0.304, 0, 1],
    [0.062, 0.314, 0.066, 0],
    [0.064, 0.346, 0.070, 0],
    [0.046, 0.370, 0.052, 0],
    [0, 0.378, 0, 1],
  ], {
    segs: 24,
    warp(p, row, th) {
      const faceMask = Math.max(0, cos(th));
      if (p[1] < 0.348) p[2] -= 0.014 * faceMask;
    },
  });
  K.solid(K.mesh(g, hairCap, mainMat, 0, 0, -0.004)).name = `${name}.hair`;

  // Sculpted laurel wreath circlet with paired laurel leaf clusters around temples and brow.
  const bandPts = [];
  for (let i = 0; i <= 16; i++) {
    const a = -PI * 0.85 + (PI * 1.7 * i) / 16;
    bandPts.push([0.064 * sin(a), 0.336 + 0.006 * cos(a), 0.069 * cos(a) - 0.003]);
  }
  const bandGeo = sweepGeometry(K, bandPts, { width: 0.008, thick: 0.007, side: [0, 1, 0], radial: 8, tubular: 24 });
  K.solid(K.mesh(g, bandGeo, accentMat)).name = `${name}.wreathBand`;

  const leafGeo = beadGeometry(0.005, 0.013, 0.0035, 8);
  for (let i = 1; i < 15; i += 2) {
    const pt = bandPts[i];
    const yaw = Math.atan2(pt[0], pt[2]);
    for (const pitchSign of [-1, 1]) {
      const leaf = K.solid(K.mesh(g, leafGeo, accentMat, pt[0] * 1.03, pt[1] + pitchSign * 0.004, pt[2] * 1.03));
      leaf.rotation.set(pitchSign * 0.45, yaw, pitchSign * 0.32);
      leaf.name = `${name}.leaf${i}_${pitchSign > 0 ? 'u' : 'd'}`;
    }
  }

  return { perchY: 0.378, perchZ: -0.004 };
}

/**
 * Creates a watertight neoclassical marble/plaster/bronze bust on a turned classical plinth.
 *
 * Exposes `anchors.perch` and `anchors.top` at the exact crown/helmet crest height (`0.00 mm`
 * contact for a perched bird) plus a registered `pedestal` support surface via `tagSurface`.
 */
export function createClassicalBust(K, parent, opts = {}) {
  const styleKey = opts.style || 'athena';
  const spec = SCULPTURE_CATALOG[styleKey];
  if (!spec) {
    throw new RangeError(`createClassicalBust: unknown style "${styleKey}" (expected ${Object.keys(SCULPTURE_CATALOG).join(', ')})`);
  }

  const name = uid(`ClassicalBust_${styleKey}`, opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const scaleMul = opts.scale ?? 1.0;
  if (scaleMul !== 1.0) g.scale.setScalar(scaleMul);

  const mats = bustMaterials(K, opts.finish || 'marble', opts.color || null);

  // 1. Stepped square stone plinth base (y = 0 .. 0.022 m) + turned classical socle (0.022 .. 0.114 m).
  const baseSlab = K.roundedBox(g, mats.plinth, 0, 0.011, 0, 0.168, 0.022, 0.168, { radius: 0.003, segments: 2, uvScale: 0.4 });
  baseSlab.name = `${name}.plinthBase`;

  const socleGeo = turnedGeometry(K, [
    [0, 0.020],
    [0.072, 0.020, null, 1],
    [0.072, 0.030, null, 1],
    [0.060, 0.038],
    [0.036, 0.058],
    [0.032, 0.072],
    [0.044, 0.082],
    [0.038, 0.090],
    [0.058, 0.106],
    [0.062, 0.114, null, 1],
    [0, 0.114],
  ], 32);
  K.solid(K.mesh(g, socleGeo, mats.main)).name = `${name}.socle`;

  // 2. Draped classical shoulders & chest.
  K.solid(K.mesh(g, buildDrapedShoulders(K), mats.main)).name = `${name}.shoulders`;

  // Sculpted diagonal mantle drape sash across the chest + central clasp medallion.
  const sashGeo = sweepGeometry(K, [
    [-0.108, 0.194, 0.024],
    [-0.046, 0.172, 0.072],
    [0.026, 0.148, 0.070],
    [0.088, 0.132, 0.042],
  ], { width: 0.036, thick: 0.014, side: [0, 1, 0], radial: 10, tubular: 16 });
  K.solid(K.mesh(g, sashGeo, mats.accent)).name = `${name}.drapeSash`;

  const clasp = K.solid(K.mesh(g, beadGeometry(0.016, 0.016, 0.009, 12), mats.accent, 0, 0.172, 0.076));
  clasp.name = `${name}.clasp`;

  // 3. Columnar classical neck & serene head.
  const neckGeo = turnedGeometry(K, [
    [0, 0.218],
    [0.042, 0.218, null, 1],
    [0.035, 0.240],
    [0.034, 0.264],
    [0, 0.268],
  ], 24);
  K.solid(K.mesh(g, neckGeo, mats.main)).name = `${name}.neck`;

  K.solid(K.mesh(g, buildClassicalHead(K), mats.main)).name = `${name}.head`;

  // 4. Style-specific crown (Athena Corinthian helmet crest, Philosopher beard, or Laureate wreath).
  let summit;
  if (styleKey === 'athena') {
    summit = addCorinthianHelmet(K, g, mats.main, mats.accent, name);
  } else if (styleKey === 'philosopher') {
    summit = addPhilosopherHairAndBeard(K, g, mats.main, mats.accent, name);
  } else {
    summit = addLaureateWreath(K, g, mats.main, mats.accent, name);
  }

  const { perchY, perchZ } = summit;

  // 5. Optional carved stone wall corbel bracket below plinth when wall-mounted.
  if (opts.includeCorbel) {
    K.roundedBox(g, mats.plinth, 0, -0.022, -0.01, 0.22, 0.044, 0.22, { radius: 0.004, segments: 2 }).name = `${name}.corbelShelf`;
    const scrollGeo = sweepGeometry(K, [
      [0, -0.044, 0.072],
      [0, -0.105, 0.042],
      [0, -0.175, -0.038],
      [0, -0.22, -0.095],
    ], { width: (u) => 0.14 - 0.06 * u, thick: (u) => 0.056 - 0.024 * u, side: [1, 0, 0], radial: 10, tubular: 14 });
    K.solid(K.mesh(g, scrollGeo, mats.plinth)).name = `${name}.corbelBracket`;
  }

  // 6. Surface, prop physics, and perch anchor registration.
  const variantId = `decor.classical_bust_${styleKey}`;
  const variant = SCULPTURE_VARIANTS[variantId];
  const perchAnchor = K.anchor(g, `${name}.perch`, 0, perchY, perchZ);
  const topAnchor = K.anchor(g, `${name}.top`, 0, perchY, perchZ);

  tagSurface(g, {
    id: `${name}.perch`,
    type: 'pedestal',
    topY: perchY,
    circle: { cx: 0, cz: perchZ, radius: 0.048, segments: 16 },
    edges: 'free',
  });

  if (!opts.includeCorbel) {
    tagProp(g, {
      id: name,
      com: 'measured',
      ...bodySpec(g, variant),
    });
  }

  tagAnchors(g, {
    rest: {
      name: 'perch',
      at: [0, perchY, perchZ],
      y: [0, 1, 0],
      z: [0, 0, 1],
      kind: 'foot',
      width: 0.06,
      depth: 0.08,
    },
  });

  return expose(
    g,
    {},
    { perch: perchAnchor, top: topAnchor },
    {
      style: styleKey,
      label: spec.label,
      width: spec.width * scaleMul,
      depth: spec.depth * scaleMul,
      height: perchY * scaleMul,
      perchY: perchY * scaleMul,
      perchZ: perchZ * scaleMul,
      variantId,
    },
  );
}
