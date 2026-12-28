/**
 * Shoes and boots on a figure.
 *
 * `wearFootwear()` replaces the plain shoes of `createFigure()` with one of `FOOTWEAR_KINDS`. The shoe is one closed
 * surface, so it bends instead of turning on a hinge: at the ball of the foot with the toes, and a boot follows the shin
 * at the ankle. Both come from the pose alone, so any order of frames gives the same shoe.
 *
 *   wearFootwear(K, figure, { kind: 'derby', color: '#5A3420' });
 *   createFigure(K, stage, { footwear: { kind: 'chelsea', color: '#1E1B1A' } });
 *
 * The ankle of a figure is 96 mm above the ground at 1.77 m body height. A heel can lift the foot by `HEEL_ROOM` below
 * it, so higher heels are worn at that height; the same shoe as a prop (`createFootwear()`) keeps its full heel.
 */

import * as T from '../core/three.js';
import { clamp, lerp, pi as PI } from '../core/math.js';
import { FOOTWEAR_KINDS, LAST_LENGTH, footwearGeometry, footwearKind, footwearMaterials } from '../library/footwear.js';
import { RIG } from './figures.js';

/** All footwear kinds supported by `wearFootwear()`, including sculpted `sandals` and `bareFeet`. */
export const WORN_FOOTWEAR_KINDS = Object.freeze([...Object.keys(FOOTWEAR_KINDS), 'sandals', 'bareFeet']);

/** Length of the last on a foot and the place of its heel behind the ankle, in rig units. */
export const WORN_LAST = Object.freeze({ length: 0.243, heel: -0.052 });
/** Highest heel a figure can wear, in rig units. */
export const HEEL_ROOM = 0.040;
// A figure rolls over the tip of a flat toe, so a worn toe is lifted less than one on a shelf
const TOE_SPRING = 0.0025;

const SCALE = WORN_LAST.length / LAST_LENGTH;
const ANKLE = Object.freeze({ half: Object.freeze([0.036, 0.040]), rise: 0.024 });
// A boot that is worn over the trousers is wide enough for them, and they lie close to the leg inside it
const OVER_TROUSERS = Object.freeze({ girth: 1.32 });
// Under them it is lower and close to the leg, and the bow is tucked in
const UNDER_TROUSERS = Object.freeze({ height: 0.110, girth: 0.94 });
const DEFAULT_SHOE = /\.(ankleCap|midSole|shoeVamp|bootShaft|foreSole|toeCap)$/;

const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * t * (10 + t * (6 * t - 15));
};

/**
 * Keeps a mesh bent. Every point knows how far it goes with the toes and how far with the shin; points that do neither
 * are never touched. `ankle`: heights between which the shin takes over, or null for a part that ends below it.
 */
function createBend(mesh, ankle) {
  const position = mesh.geometry.attributes.position;
  const normal = mesh.geometry.attributes.normal;
  const [p0, n0] = [position.array.slice(), normal.array.slice()];
  const all = ankle ? new Float32Array(position.count) : null; // for audits: what belongs into the trousers
  const moving = [];
  const toe = [];
  const shin = [];
  for (let i = 0; i < position.count; i++) {
    const y = p0[3 * i + 1];
    // Leather high above the sole creases over a longer way than the sole itself
    const reach = 0.6 * clamp(y + RIG.ankleY, 0, 0.06);
    const a = smooth(-0.018 - reach, 0.004 + reach, p0[3 * i + 2] - RIG.ball);
    const b = ankle ? smooth(ankle[0], ankle[1], y) : 0;
    if (all) all[i] = b;
    if (a <= 0 && b <= 0) continue;
    moving.push(i);
    toe.push(a);
    shin.push(b);
  }
  const [points, toeShare, shinShare] = [Uint32Array.from(moving), Float32Array.from(toe), Float32Array.from(shin)];

  if (all) mesh.geometry.userData.nxShinShare = all;

  /** `up`: angle of the toes; `axis` and `lean`: turn that brings the upright of the foot onto the shin. */
  return (up, ax, az, lean) => {
    const [p, n] = [position.array, normal.array];
    for (let m = 0; m < points.length; m++) {
      const k = 3 * points[m];
      let [x, y, z, nx, ny, nz] = [p0[k], p0[k + 1], p0[k + 2], n0[k], n0[k + 1], n0[k + 2]];
      if (toeShare[m] > 0 && up !== 0) {
        const c = Math.cos(up * toeShare[m]);
        const s = Math.sin(up * toeShare[m]);
        const [h, f] = [y + RIG.ankleY, z - RIG.ball];
        y = h * c + f * s - RIG.ankleY;
        z = f * c - h * s + RIG.ball;
        [ny, nz] = [ny * c + nz * s, nz * c - ny * s];
      }
      if (shinShare[m] > 0 && lean !== 0) {
        // Turn about the level axis (ax, 0, az) through the ankle
        const c = Math.cos(lean * shinShare[m]);
        const s = Math.sin(lean * shinShare[m]);
        const q = (1 - c) * (ax * x + az * z);
        [x, y, z] = [x * c - az * y * s + ax * q, y * c + (az * x - ax * z) * s, z * c + ax * y * s + az * q];
        const r = (1 - c) * (ax * nx + az * nz);
        [nx, ny, nz] = [nx * c - az * ny * s + ax * r, ny * c + (az * nx - ax * nz) * s, nz * c + ax * ny * s + az * r];
      }
      p[k] = x; p[k + 1] = y; p[k + 2] = z;
      n[k] = nx; n[k + 1] = ny; n[k + 2] = nz;
    }
    position.needsUpdate = true;
    normal.needsUpdate = true;
    mesh.geometry.computeBoundingSphere();
    mesh.geometry.boundingBox = null;
  };
}

/** Width of a one-piece trouser leg inside a high boot, as `clothing.js` measures it: 0..1 thigh, 1..2 shin. */
function legCutFor(top) {
  const at = (height) => 2 - height / RIG.shin;
  return Object.freeze({
    at: Float64Array.of(0, 0.20, 0.45, 0.80, 1, at(top + 0.090), at(top + 0.045), at(top + 0.004), at(top - 0.050), at(0.030), 2),
    width: Float64Array.of(0.0820, 0.0890, 0.0900, 0.0800, 0.0735, 0.0715, 0.0610, 0.0440, 0.0380, 0.0230, 0.0180),
  });
}

/** Trouser leg that narrows into a high boot and ends inside it; `top` is the height of the boot above the ankle. */
function tuckTrousers(K, figure, leg, top) {
  const r = 0.074 * (0.94 + 0.06 * figure.build);
  const at = (height) => 0.5 - height / RIG.shin;
  const lathe = K.lathe(figure.body, leg.b.material, [[0, -0.5], [r * 0.86, -0.494], [r * 0.98, -0.34], [r * 0.90, at(top + 0.065)], [0.052, at(top + 0.022)], [0.043, at(top - 0.004)], [0.040, at(top - 0.050)], [0, at(top - 0.054)]], 0, 0, 0, 16);
  leg.b.geometry = lathe.geometry;
  lathe.removeFromParent();
}

/**
 * Builds a closed outward 2-manifold loft from rings of `[x, y, z]` points (first/last capped at centroid).
 * Mirrors X and flips winding when `mirrored` is true (right foot mirrors left foot).
 */
function buildLoftGeo(rings, mirrored = false) {
  const n = rings[0].length;
  const pts = rings.flat();
  const uvs = rings.flatMap((r, j) => r.map((_, i) => [i / n, j / (rings.length - 1)]));
  const faces = [];
  for (let j = 0; j + 1 < rings.length; j++) {
    for (let i = 0; i < n; i++) {
      const a = j * n + i;
      const b = j * n + ((i + 1) % n);
      faces.push([a, b, b + n], [a, b + n, a + n]);
    }
  }
  const addCap = (j, flip) => {
    const mid = pts.length;
    pts.push([0, 1, 2].map((q) => rings[j].reduce((s, p) => s + p[q], 0) / n));
    uvs.push([0.5, 0.5]);
    for (let i = 0; i < n; i++) {
      const a = j * n + i;
      const b = j * n + ((i + 1) % n);
      faces.push(flip ? [mid, b, a] : [mid, a, b]);
    }
  };
  addCap(0, true);
  addCap(rings.length - 1, false);
  let vol = 0;
  for (const [a, b, c] of faces) {
    const [p, q, s] = [pts[a], pts[b], pts[c]];
    vol += p[0] * (q[1] * s[2] - q[2] * s[1]) + p[1] * (q[2] * s[0] - q[0] * s[2]) + p[2] * (q[0] * s[1] - q[1] * s[0]);
  }
  const flip = (vol < 0) !== mirrored;
  const positions = new Float32Array(pts.length * 3);
  const uvArr = new Float32Array(uvs.length * 2);
  for (let i = 0; i < pts.length; i++) {
    positions[3 * i] = mirrored ? -pts[i][0] : pts[i][0];
    positions[3 * i + 1] = pts[i][1];
    positions[3 * i + 2] = pts[i][2];
    uvArr[2 * i] = uvs[i][0];
    uvArr[2 * i + 1] = uvs[i][1];
  }
  const index = new Uint32Array(faces.length * 3);
  for (let i = 0; i < faces.length; i++) {
    const [a, b, c] = faces[i];
    index[3 * i] = a;
    index[3 * i + 1] = flip ? c : b;
    index[3 * i + 2] = flip ? b : c;
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new T.BufferAttribute(uvArr, 2));
  geo.setIndex(new T.BufferAttribute(index, 1));
  geo.computeVertexNormals();
  return geo;
}

/** Merges multiple closed indexed `BufferGeometry` shells into one geometry with `nxShells` metadata. */
function mergeClosedGeos(geos) {
  let totalV = 0;
  let totalI = 0;
  for (const g of geos) {
    totalV += g.attributes.position.count;
    totalI += g.index.count;
  }
  const pos = new Float32Array(totalV * 3);
  const nrm = new Float32Array(totalV * 3);
  const uv = new Float32Array(totalV * 2);
  const idx = new Uint32Array(totalI);
  const shells = [];
  let vOff = 0;
  let iOff = 0;
  for (const g of geos) {
    const p = g.attributes.position.array;
    const n = g.attributes.normal.array;
    const u = g.attributes.uv.array;
    const ix = g.index.array;
    pos.set(p, vOff * 3);
    nrm.set(n, vOff * 3);
    uv.set(u, vOff * 2);
    for (let k = 0; k < ix.length; k++) idx[iOff + k] = ix[k] + vOff;
    shells.push({ start: iOff, count: ix.length, solid: true, open: null });
    vOff += g.attributes.position.count;
    iOff += ix.length;
  }
  const out = new T.BufferGeometry();
  out.setAttribute('position', new T.BufferAttribute(pos, 3));
  out.setAttribute('normal', new T.BufferAttribute(nrm, 3));
  out.setAttribute('uv', new T.BufferAttribute(uv, 2));
  out.setIndex(new T.BufferAttribute(idx, 1));
  out.userData.nxShells = shells;
  return out;
}

/**
 * Watertight sculpted bare foot geometry in shoe-last coordinates (y = 0 sole datum, z = 0 heel, z = WORN_LAST.length toe;
 * canonical left foot where +X is lateral/outer and -X is medial/big-toe; mirrored for right foot).
 * Includes anatomical heel, plantar arch, dorsal instep, five distinct sculpted toes, and ankle column rising into trouser hem.
 */
function buildBareFootParts(side, { baseY = 0, ankleTop = RIG.ankleY + 0.024 } = {}) {
  const mirrored = side === 'right';
  const L = WORN_LAST.length;
  // Longitudinal foot stations [zShare, cx, halfW, botY, topY] from heel (0) to forefoot ball/toe base (0.80).
  const stations = [
    [0.005, 0.000, 0.012, baseY + 0.007, baseY + 0.028],
    [0.05, 0.000, 0.026, baseY + 0.000, baseY + 0.044],
    [0.14, 0.001, 0.030, baseY + 0.000, baseY + 0.056],
    [0.24, 0.002, 0.031, baseY + 0.001, baseY + 0.068],
    [0.38, 0.005, 0.030, baseY + 0.005, baseY + 0.064], // medial plantar arch lift
    [0.54, 0.007, 0.036, baseY + 0.002, baseY + 0.049],
    [0.70, 0.006, 0.042, baseY + 0.000, baseY + 0.034], // forefoot ball (aligned with RIG.ball)
    [0.78, 0.004, 0.041, baseY + 0.000, baseY + 0.025], // metatarsal heads / toe roots
    [0.835, 0.002, 0.033, baseY + 0.001, baseY + 0.018],
  ];
  const segs = 20;
  const footRings = stations.map(([zs, cx, hw, by, ty]) => {
    const z = zs * L;
    const cy = 0.5 * (by + ty);
    const ry = Math.max(0.003, 0.5 * (ty - by));
    return Array.from({ length: segs }, (_, i) => {
      const a = (2 * PI * i) / segs;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      // Flatten plantar contact underside cleanly onto `by` while keeping rounded dorsal dome.
      const x = cx + hw * ca;
      const y = sa < 0 ? lerp(cy + ry * sa, by, Math.pow(-sa, 0.65) * 0.72) : cy + ry * sa;
      return [x, Math.max(by, y), z];
    });
  });
  const bodyGeo = buildLoftGeo(footRings, mirrored);

  // Smooth ankle column rising from the talus into the trouser cuff (avoids `HEM_OPEN` gap).
  const ankleZ = -WORN_LAST.heel;
  const ankleStations = [
    [baseY + 0.028, 0.031, 0.040, ankleZ + 0.006],
    [baseY + 0.056, 0.030, 0.037, ankleZ + 0.002],
    [RIG.ankleY, 0.033, 0.037, ankleZ],
    [ankleTop, 0.035, 0.038, ankleZ],
  ];
  const ankleRings = ankleStations.map(([y, rx, rz, cz]) =>
    Array.from({ length: 18 }, (_, i) => {
      const a = (2 * PI * i) / 18;
      return [rx * Math.cos(a), y, cz + rz * Math.sin(a)];
    }),
  );
  const ankleGeo = buildLoftGeo(ankleRings, mirrored);

  // Five distinct sculpted toes (hallux on medial -X side to pinky on lateral +X side).
  // [cx, zRoot, zTip, rx, ry]
  const toeSpecs = [
    [-0.0215, 0.75 * L, 0.996 * L, 0.0112, 0.0098], // big toe (hallux)
    [-0.0055, 0.76 * L, 0.988 * L, 0.0080, 0.0082], // second toe
    [0.0085, 0.75 * L, 0.958 * L, 0.0074, 0.0076],  // third toe
    [0.0215, 0.73 * L, 0.916 * L, 0.0068, 0.0070],  // fourth toe
    [0.0332, 0.70 * L, 0.865 * L, 0.0062, 0.0064],  // little toe
  ];
  const toeGeos = toeSpecs.map(([cx, z0, z1, rx, ry]) => {
    const tRings = [0, 0.28, 0.62, 0.86, 0.97].map((u) => {
      const rScale = u < 0.7 ? lerp(0.95, 1.0, u / 0.7) : Math.sqrt(Math.max(0.08, 1 - ((u - 0.7) / 0.32) ** 2));
      const z = lerp(z0, z1, u);
      const padY = baseY + 0.0000 + 0.0008 * u * u;
      const cy = padY + ry * rScale;
      return Array.from({ length: 12 }, (_, i) => {
        const a = (2 * PI * i) / 12;
        return [cx + rx * rScale * Math.cos(a), Math.max(baseY, cy + ry * rScale * Math.sin(a)), z];
      });
    });
    return buildLoftGeo(tRings, mirrored);
  });

  return mergeClosedGeos([bodyGeo, ankleGeo, ...toeGeos]);
}

/**
 * Watertight contoured sandal footbed + sculpted curved leather vamp/instep/ankle straps
 * paired with `buildBareFootParts()` resting cleanly on top of the sole.
 */
function buildSandalParts(side) {
  const mirrored = side === 'right';
  const L = WORN_LAST.length;
  const soleThick = 0.010;
  // Flat contoured leather sole outline [zShare, cx, halfW, botY, topY]
  const soleStations = [
    [0.00, 0.000, 0.016, 0.001, soleThick + 0.002],
    [0.05, 0.000, 0.030, 0.000, soleThick + 0.002],
    [0.16, 0.001, 0.034, 0.000, soleThick + 0.002],
    [0.36, 0.004, 0.032, 0.000, soleThick],
    [0.58, 0.006, 0.041, 0.000, soleThick],
    [0.76, 0.005, 0.045, 0.000, soleThick],
    [0.90, 0.002, 0.041, 0.001, soleThick + 0.001],
    [0.98, -0.003, 0.028, 0.0025, soleThick + 0.002],
    [1.00, -0.005, 0.012, 0.0035, soleThick + 0.002],
  ];
  const soleRings = soleStations.map(([zs, cx, hw, by, ty]) => {
    const z = zs * L;
    const cy = 0.5 * (by + ty);
    const ry = 0.5 * (ty - by);
    return Array.from({ length: 20 }, (_, i) => {
      const a = (2 * PI * i) / 20;
      const ca = Math.cos(a);
      const sa = Math.sin(a);
      const x = cx + hw * ca;
      const y = sa < 0 ? by + 0.15 * ry * (1 + sa) : ty - 0.15 * ry * (1 - sa);
      return [x, clamp(y, by, ty), z];
    });
  });
  const soleGeo = buildLoftGeo(soleRings, mirrored);

  // Helper: arched watertight leather strap spanning cleanly over the dorsal foot from medial to lateral sole edge.
  const archStrap = (zMid, xL, xR, archH, zTilt, bandW, thick) => {
    const steps = 16;
    const rings = Array.from({ length: steps + 1 }, (_, s) => {
      const u = s / steps;
      const x = lerp(xL, xR, u);
      const arch = Math.sin(PI * u);
      const y = soleThick + 0.003 + archH * Math.pow(arch, 0.56);
      const z = zMid + zTilt * (u - 0.5);
      // Local strap normal points up & slightly outward along the arch
      const nx = (u - 0.5) * 0.55;
      const ny = 1;
      const nLen = Math.hypot(nx, ny);
      const ux = nx / nLen;
      const uy = ny / nLen;
      return Array.from({ length: 10 }, (_, j) => {
        const a = (2 * PI * j) / 10;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        return [x + ux * thick * sa, y + uy * thick * sa, z + bandW * 0.5 * ca];
      });
    });
    return buildLoftGeo(rings, mirrored);
  };

  // Forefoot vamp strap, diagonal instep strap, and heel/ankle sling strap (clearing dorsal arch cleanly).
  const vampStrap = archStrap(0.68 * L, -0.041, 0.051, 0.038, -0.010, 0.024, 0.0038);
  const instepStrap = archStrap(0.47 * L, -0.036, 0.044, 0.062, 0.022, 0.020, 0.0036);
  // Ankle collar strap wrapping cleanly around the lower ankle
  const ankleZ = -WORN_LAST.heel;
  const collarY = soleThick + 0.068;
  const collarSteps = 18;
  const collarRings = Array.from({ length: collarSteps + 1 }, (_, s) => {
    const th = -PI * 0.85 + (s / collarSteps) * (PI * 1.70);
    const rx = 0.036;
    const rz = 0.042;
    const cx = rx * Math.sin(th);
    const cz = ankleZ + rz * Math.cos(th);
    const ux = Math.sin(th);
    const uz = Math.cos(th);
    return Array.from({ length: 8 }, (_, j) => {
      const a = (2 * PI * j) / 8;
      return [cx + ux * 0.0030 * Math.cos(a), collarY + 0.0075 * Math.sin(a), cz + uz * 0.0030 * Math.cos(a)];
    });
  });
  const ankleStrap = buildLoftGeo(collarRings, mirrored);
  const strapGeo = mergeClosedGeos([vampStrap, instepStrap, ankleStrap]);

  const skinGeo = buildBareFootParts(side, { baseY: soleThick - 0.001, ankleTop: RIG.ankleY + 0.024 });
  return { sole: soleGeo, leather: strapGeo, skin: skinGeo };
}

/**
 * Puts shoes, sandals, or bare feet on a figure and keeps them bent after every `figure.applyPose()`.
 *
 * @param {object} K - Atelier instance
 * @param {object} figure - Result of `createFigure()`
 * @param {object} spec
 * @param {string} spec.kind - One of `WORN_FOOTWEAR_KINDS` (`FOOTWEAR_KINDS` + `'sandals'`, `'bareFeet'`)
 * @param {string} [spec.color] - Leather or cloth of the shoe (or skin override for `bareFeet`)
 * @param {string} [spec.trim] - Laces and stripes
 * @param {string} [spec.sock] - Colour of what shows between shoe and trousers; without it, that of the trousers
 * @param {number} [spec.segments] - Points round the shoe, see `footwearGeometry()`
 * @param {object} [spec.materials] - Replaces the result of `footwearMaterials()`
 * @returns {object} Also stored as `figure.footwear`: `{ kind, heel, height, over, legCut, meshes }`, lengths in rig units; `over` is true for
 *   boots worn over the trousers, `legCut` the width of a trouser leg in them, `meshes` those of the right and the left foot
 */
export function wearFootwear(K, figure, { kind, color, trim = null, sock = null, segments = 72, materials = null } = {}) {
  if (figure.footwear) throw new Error(`wearFootwear: ${figure.name} already wears ${figure.footwear.kind}`);
  const isBare = kind === 'bareFeet';
  const isSandal = kind === 'sandals';
  const k = isBare || isSandal ? null : footwearKind(kind);
  const heel = k ? Math.min(k.heel, HEEL_ROOM / SCALE) : 0;
  const over = k ? (k.shaft?.[0] ?? 0) > 0.20 : false;
  const measures = k ? { heel, spring: Math.min(k.spring, TOE_SPRING) } : null;
  if (k && over) measures.shaft = [k.shaft[0], k.shaft[1] * OVER_TROUSERS.girth, k.shaft[2] * OVER_TROUSERS.girth];
  else if (k && k.shaft) Object.assign(measures, { bow: false, tab: false, shaft: [Math.min(k.shaft[0], UNDER_TROUSERS.height), k.shaft[1] * UNDER_TROUSERS.girth, k.shaft[2] * UNDER_TROUSERS.girth] });
  const foot = k && !k.shaft ? { ankle: [0, RIG.ankleY / SCALE, -WORN_LAST.heel / SCALE], half: ANKLE.half.map((h) => h / SCALE), rise: ANKLE.rise / SCALE } : null;
  const skinMat = figure.head?.children?.find((o) => /\.skull$/.test(o.name))?.material ?? K.mat('#D8B094', 0.76, 0.01);
  const m = materials ?? (
    isBare
      ? { skin: color ? K.mat(color, 0.76, 0.01, { name: 'bareFeet.skin' }) : skinMat }
      : isSandal
        ? {
            sole: K.mat('#4A3222', 0.84, 0.02, { name: 'sandals.sole' }),
            leather: K.mat(color || '#6E462C', 0.62, 0.03, { name: 'sandals.strap' }),
            skin: skinMat,
          }
        : footwearMaterials(K, { kind, ...(color ? { color } : {}), trim })
  );
  const cloth = sock ? K.mat(sock, 0.95, 0, { name: 'sock' }) : figure.legs[0].b.material;

  let height = 0;
  const feet = figure.legs.map((leg) => {
    const old = [];
    leg.end.traverse((o) => { if (o.isMesh && DEFAULT_SHOE.test(o.name)) old.push(o); });
    for (const o of old) o.removeFromParent();
    const side = leg.side > 0 ? 'left' : 'right';
    const made = isBare
      ? { height: RIG.ankleY + 0.024, parts: { skin: buildBareFootParts(side) } }
      : isSandal
        ? { height: RIG.ankleY + 0.024, parts: buildSandalParts(side) }
        : footwearGeometry({ kind, side, length: WORN_LAST.length, measures, segments, foot });
    height = made.height;
    if (over) tuckTrousers(K, figure, leg, made.height - RIG.ankleY);
    const bends = [];
    const meshes = [];
    for (const [role, geometry] of Object.entries(made.parts)) {
      if (role === 'lining' && !over) continue; // out of sight inside the trousers
      geometry.translate(0, -RIG.ankleY, WORN_LAST.heel);
      const mesh = K.solid(K.mesh(leg.end, geometry, role === 'sock' ? cloth : m[role]));
      mesh.name = `${figure.name}.${side === 'left' ? 'L' : 'R'}.shoe.${role}`;
      Object.assign(mesh.userData, { nxDynamicGeometry: true, nxDynamicVertices: true, nxNoBake: true, nxFootwear: side });
      const ankleRange = k?.shaft ? [-0.028, 0.032] : (role === 'sock' || role === 'skin') ? [-0.012, 0.012] : null;
      bends.push(createBend(mesh, ankleRange));
      meshes.push(mesh);
    }
    return { leg, bends, meshes, up: NaN, ax: 0, az: 0, lean: NaN };
  });

  const shin = new T.Vector3();
  const back = new T.Quaternion();
  function bend() {
    for (let i = 0; i < feet.length; i++) {
      const f = feet[i];
      const up = -f.leg.toePivot.rotation.x;
      shin.subVectors(f.leg.mid, f.leg.end.position).applyQuaternion(back.copy(f.leg.end.quaternion).invert()).normalize();
      const level = Math.hypot(shin.x, shin.z);
      const lean = level > 1e-6 ? Math.atan2(level, shin.y) : 0;
      const [ax, az] = lean ? [shin.z / level, -shin.x / level] : [1, 0];
      if (up === f.up && lean === f.lean && ax === f.ax && az === f.az) continue;
      Object.assign(f, { up, ax, az, lean });
      for (let j = 0; j < f.bends.length; j++) f.bends[j](up, ax, az, lean);
    }
  }
  const applyPose = figure.applyPose;
  figure.applyPose = function applyPoseAndBendShoes(pose) {
    const result = applyPose(pose);
    bend();
    return result;
  };
  bend();
  const legCut = over ? legCutFor(height - RIG.ankleY) : null;
  if (legCut) figure.garments?.recutLegs(legCut);
  figure.footwear = Object.freeze({ kind, heel: heel * SCALE, height, over, legCut, meshes: Object.freeze(feet.map((f) => Object.freeze(f.meshes))) });
  return figure.footwear;
}
