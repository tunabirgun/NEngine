/**
 * NEngine Procedural Organics & Living Natural Motion Catalog (1:1 Metres)
 *
 * Frame-pure, seek-safe, closed-manifold living botanical, fluid, fire, atmospheric,
 * textile, and wildlife models sculpted in an architectural-atelier aesthetic:
 *
 *   1. `createBotanicalTree`         — Multi-species sculpted tree (`oak`, `cypress`,
 *                                      `olive`, `weeping_willow`) with Sousa 3-tier
 *                                      length-preserving `evalWindGust` sway
 *   2. `createPottedBotanical`       — Grounded terracotta/stone planter (`olive`, `fern`,
 *                                      `ficus`, `bonsai`) compatible with `placePropSafely`
 *   3. `createReedCluster`           — Articulated waterside reed/grass tuft with
 *                                      phase-staggered travelling `evalWindGust` wave
 *   4. `createWaterRippleSurface`    — Watertight basin/channel water volume with
 *                                      concentric ripple rings & travelling wave crests
 *   5. `createLivingFlameAndEmbers`  — Layered sculptural flame & buoyant curl-drifting
 *                                      embers (`brazier`, `hearth`, `oil_lamp`) with
 *                                      smooth coal-bed emergence and hood extinction
 *   6. `createSunbeamDustMotes`      — Bounded volumetric sunbeam frustum with smooth
 *                                      curl-drifting dust motes (zero boundary pop)
 *   7. `createLinenCurtain`          — Double-walled closed-manifold draped linen panel
 *                                      on a brass rod with Float32 dirty-checked billow
 *   8. `createTwilightFlyers`        — Articulated flapping silhouette birds & moths on
 *                                      smooth orbital / figure-8 paths with curvature banking
 *   9. `ORGANICS_CATALOG`            — Frozen catalog manifest exporting all 8 factories
 *
 * Every solid is a closed outward two-manifold (`auditManifolds`: 0 open, 0 inverted),
 * every animated/dynamic child mesh carries `userData.nxNoBake = true`, and every
 * `setTime` / `setWind` setter is strictly stateless and bit-exact across seek orders.
 */

import * as T from '../core/three.js';
import { clamp, lerp, ease, glide, hash01, pi, tau, sin, cos } from '../core/math.js';
import { evalWindGust, evalCurlSteam } from '../kinematics/index.js';
import { evalRing, waveOmega } from '../kinematics/water_waves.js';
import { tagProp, tagFurniture } from '../validation/spatial_tags.js';
import { paintGlow, tagEmitter } from '../core/emitter_tags.js';
import { LIGHT_SOURCES } from '../core/light_sources.js';
import { uid, seat, solidBox, solidSpan, expose } from './common.js';

const MIN_SCALE = 0.01;
const DEFAULT_WIND_DIR = Object.freeze([0.85, 0, 0.52]);

// ── Shared helpers & watertight procedural geometry builders ─────────────────

export function normalizeWindDir(windDir, out, { strict = false } = {}) {
  let wx = DEFAULT_WIND_DIR[0];
  let wz = DEFAULT_WIND_DIR[2];
  if (Array.isArray(windDir) && windDir.length >= 3) {
    if (Number.isFinite(windDir[0]) && Number.isFinite(windDir[2])) {
      wx = windDir[0];
      wz = windDir[2];
    } else if (strict) {
      throw new RangeError('setWind: windDir components must be finite');
    }
  } else if (windDir && typeof windDir === 'object') {
    if (Number.isFinite(windDir.x) && Number.isFinite(windDir.z)) {
      wx = windDir.x;
      wz = windDir.z;
    } else if (strict) {
      throw new RangeError('setWind: windDir components must be finite');
    }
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

export function makeGustScratch() {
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

function makeSteamScratch() {
  return {
    velocity: [0, 0, 0],
    displacement: [0, 0, 0],
    position: [0, 0, 0],
    alpha: 1,
    boundaryRamp: 1,
  };
}

function markAnimatedMesh(mesh, { dynamicVertices = false, noCollide = false, noShadow = false, atmospheric = false } = {}) {
  mesh.userData.nxNoBake = true;
  mesh.userData.nxSolid = true;
  if (dynamicVertices) {
    mesh.userData.nxDynamicVertices = true;
    mesh.userData.nxDynamicGeometry = true;
    mesh.frustumCulled = false;
  }
  if (noCollide) mesh.userData.nxNoCollide = true;
  if (noShadow) {
    mesh.userData.nxNoShadow = true;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
  }
  if (atmospheric) {
    mesh.userData.nxNoOcclude = true;
    mesh.userData.nxNoFrame = true;
    mesh.userData.nxNoCollide = true;
    mesh.userData.nxNoShadow = true;
    mesh.castShadow = false;
    mesh.receiveShadow = false;
  }
  return mesh;
}

function cloneFoliage(m, hex, name, roughness = 0.92) {
  const mat = m.foliage.clone();
  mat.color.set(hex);
  mat.roughness = roughness;
  mat.metalness = 0;
  mat.name = name;
  return mat;
}

function cloneBark(m, hex, name, roughness = 0.9) {
  const mat = m.bark.clone();
  mat.color.set(hex);
  mat.roughness = roughness;
  mat.metalness = 0;
  mat.name = name;
  return mat;
}

/**
 * Watertight closed-manifold tapered tube along a 3D Catmull-Rom curve using
 * twist-free Bishop parallel-transport frames and flat pole-capped ends.
 */
export function createTaperedTubeGeo(K, points, radiusFnOrPair, radialSegs = 8, tubularSegs = 12, fallbackRadius = 0.01) {
  const pts = points.map((p) => new T.Vector3(p[0], p[1], p[2]));
  const curve = new T.CatmullRomCurve3(pts, false);
  const segsT = Math.max(2, Math.round(tubularSegs));
  const segsR = Math.max(5, Math.round(radialSegs));

  const evalRadius =
    typeof radiusFnOrPair === 'function'
      ? radiusFnOrPair
      : Array.isArray(radiusFnOrPair)
        ? (u) => lerp(radiusFnOrPair[0], radiusFnOrPair[1], u)
        : () => Number(radiusFnOrPair) || fallbackRadius;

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
  // Start cap (ring 0)
  for (let j = 0; j < segsR; j++) {
    const jn = (j + 1) % segsR;
    indices.push(startCenter, jn, j);
  }
  // End cap (last ring)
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
 * Watertight lenticular sculpted leaf, reed blade, or wing airfoil geometry.
 * Topologically a 4-sided closed spindle (base pole + 4-vertex diamond cross-sections
 * + tip pole), guaranteeing zero open/non-manifold edges and strictly positive volume.
 */
export function createSculptedBladeGeo(
  K,
  {
    length = 0.08,
    width = 0.028,
    thickness = 0.0024,
    arch = 0.012,
    cup = 0.0018,
    sweep = 0,
    segsL = 5,
    axis = 'z',
    droop = 0.45,
    profileFn = null,
  } = {},
) {
  const nSeg = Math.max(3, Math.round(segsL));
  const midRings = nSeg - 1;
  const vertCount = 2 + midRings * 4;
  const positions = new Float32Array(vertCount * 3);
  const uvs = new Float32Array(vertCount * 2);

  const evalWidth =
    profileFn ||
    ((u) => Math.pow(sin(pi * clamp(u, 0.02, 0.98)), 0.78));

  const spineAt = (u) => {
    const along = u * length;
    const bend = arch * sin(pi * u * 0.85) - arch * droop * u * u;
    const lat = sweep * u * u;
    if (axis === 'y') return [lat, along, bend];
    if (axis === 'x') return [along, bend, lat];
    return [lat, bend, along];
  };

  // Base pole (vertex 0)
  const p0 = spineAt(0);
  positions[0] = p0[0];
  positions[1] = p0[1];
  positions[2] = p0[2];
  uvs[0] = 0.5;
  uvs[1] = 0;

  // Intermediate 4-vertex diamond rings (Left, Top-Midrib, Right, Bottom-Keel)
  for (let i = 1; i <= midRings; i++) {
    const u = i / nSeg;
    const c = spineAt(u);
    const prev = spineAt(Math.max(0, u - 0.02));
    const next = spineAt(Math.min(1, u + 0.02));
    let tx = next[0] - prev[0];
    let ty = next[1] - prev[1];
    let tz = next[2] - prev[2];
    const tLen = Math.hypot(tx, ty, tz) || 1;
    tx /= tLen;
    ty /= tLen;
    tz /= tLen;

    // Cross-section basis: side (width axis) and normal (thickness axis)
    let sx, sy, sz;
    if (axis === 'x') {
      // Blade extends along +X, width along Z, thickness along Y
      sx = 0; sy = 0; sz = 1;
    } else {
      // Blade extends along +Z or +Y, width along X
      sx = 1; sy = 0; sz = 0;
    }
    // Orthogonalize side against tangent
    const ds = sx * tx + sy * ty + sz * tz;
    sx -= ds * tx;
    sy -= ds * ty;
    sz -= ds * tz;
    const sLen = Math.hypot(sx, sy, sz) || 1;
    sx /= sLen;
    sy /= sLen;
    sz /= sLen;

    // Thickness normal = tangent x side
    let nx = ty * sz - tz * sy;
    let ny = tz * sx - tx * sz;
    let nz = tx * sy - ty * sx;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    nx /= nLen;
    ny /= nLen;
    nz /= nLen;

    const hw = Math.max(0.0007, width * 0.5 * evalWidth(u));
    const ht = Math.max(0.00045, thickness * 0.5 * (0.45 + 0.55 * sin(pi * u)));
    const cupLift = cup * sin(pi * u);

    const base = 1 + (i - 1) * 4;
    // 0: Left margin (-side + slight cup along +normal)
    positions[base * 3] = c[0] - sx * hw + nx * cupLift;
    positions[base * 3 + 1] = c[1] - sy * hw + ny * cupLift;
    positions[base * 3 + 2] = c[2] - sz * hw + nz * cupLift;
    uvs[base * 2] = 0;
    uvs[base * 2 + 1] = u;

    // 1: Top midrib (+normal * ht)
    positions[(base + 1) * 3] = c[0] + nx * ht;
    positions[(base + 1) * 3 + 1] = c[1] + ny * ht;
    positions[(base + 1) * 3 + 2] = c[2] + nz * ht;
    uvs[(base + 1) * 2] = 0.5;
    uvs[(base + 1) * 2 + 1] = u;

    // 2: Right margin (+side + slight cup along +normal)
    positions[(base + 2) * 3] = c[0] + sx * hw + nx * cupLift;
    positions[(base + 2) * 3 + 1] = c[1] + sy * hw + ny * cupLift;
    positions[(base + 2) * 3 + 2] = c[2] + sz * hw + nz * cupLift;
    uvs[(base + 2) * 2] = 1;
    uvs[(base + 2) * 2 + 1] = u;

    // 3: Bottom keel (-normal * ht)
    positions[(base + 3) * 3] = c[0] - nx * ht;
    positions[(base + 3) * 3 + 1] = c[1] - ny * ht;
    positions[(base + 3) * 3 + 2] = c[2] - nz * ht;
    uvs[(base + 3) * 2] = 0.5;
    uvs[(base + 3) * 2 + 1] = u;
  }

  // Tip pole (last vertex)
  const tipIdx = vertCount - 1;
  const pEnd = spineAt(1);
  positions[tipIdx * 3] = pEnd[0];
  positions[tipIdx * 3 + 1] = pEnd[1];
  positions[tipIdx * 3 + 2] = pEnd[2];
  uvs[tipIdx * 2] = 0.5;
  uvs[tipIdx * 2 + 1] = 1;

  const indices = [];
  // Base cone (vertex 0 to ring 0 = indices 1..4)
  for (let j = 0; j < 4; j++) {
    const jn = (j + 1) % 4;
    indices.push(0, 1 + jn, 1 + j);
  }
  // Intermediate ring quads
  for (let i = 0; i < midRings - 1; i++) {
    const r0 = 1 + i * 4;
    const r1 = r0 + 4;
    for (let j = 0; j < 4; j++) {
      const jn = (j + 1) % 4;
      indices.push(r0 + j, r0 + jn, r1 + jn, r0 + j, r1 + jn, r1 + j);
    }
  }
  // Tip cone (last ring to tipIdx)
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
 * Watertight double-walled closed grid topology (front/top grid + back/bottom grid +
 * 4 stitched perimeter walls). Used for animated water volumes and draped linen curtains.
 */
function buildClosedGridGeometry(segsU, segsV) {
  const cols = segsU + 1;
  const rows = segsV + 1;
  const sideVerts = cols * rows;
  const totalVerts = sideVerts * 2;
  const positions = new Float32Array(totalVerts * 3);
  const uvs = new Float32Array(totalVerts * 2);

  for (let iv = 0; iv <= segsV; iv++) {
    const v = iv / segsV;
    for (let iu = 0; iu <= segsU; iu++) {
      const u = iu / segsU;
      const f = iv * cols + iu;
      const b = sideVerts + f;
      uvs[f * 2] = u;
      uvs[f * 2 + 1] = v;
      uvs[b * 2] = u;
      uvs[b * 2 + 1] = v;
    }
  }

  const indices = [];
  // Front/Top faces (outward along e_v x e_u) & Back/Bottom faces (opposite)
  for (let iv = 0; iv < segsV; iv++) {
    for (let iu = 0; iu < segsU; iu++) {
      const a = iv * cols + iu;
      const b = a + 1;
      const c = a + cols;
      const d = c + 1;
      indices.push(a, c, d, a, d, b);

      const A = sideVerts + a;
      const B = sideVerts + b;
      const C = sideVerts + c;
      const D = sideVerts + d;
      indices.push(A, D, C, A, B, D);
    }
  }
  // Top rim (iv = 0) & Bottom rim (iv = segsV)
  for (let iu = 0; iu < segsU; iu++) {
    const a = iu;
    const b = iu + 1;
    indices.push(a, b, sideVerts + b, a, sideVerts + b, sideVerts + a);

    const c = segsV * cols + iu;
    const d = c + 1;
    indices.push(d, c, sideVerts + c, d, sideVerts + c, sideVerts + d);
  }
  // Left rim (iu = 0) & Right rim (iu = segsU)
  for (let iv = 0; iv < segsV; iv++) {
    const a = iv * cols;
    const c = (iv + 1) * cols;
    indices.push(c, a, sideVerts + a, c, sideVerts + a, sideVerts + c);

    const b = iv * cols + segsU;
    const d = (iv + 1) * cols + segsU;
    indices.push(b, d, sideVerts + d, b, sideVerts + d, sideVerts + b);
  }

  const geo = new T.BufferGeometry();
  const posAttr = new T.Float32BufferAttribute(positions, 3);
  geo.setAttribute('position', posAttr);
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  return { geo, posAttr, cols, rows, sideVerts };
}

/**
 * Sculpted teardrop flame lathe profile (closed on axis at y = 0 and y = height).
 */
function createTeardropMesh(K, parent, material, rx, ry, rz, segs = 16) {
  const profile = [
    [0, 0],
    [rx * 0.52, ry * 0.05],
    [rx * 0.92, ry * 0.16],
    [rx * 1.0, ry * 0.30],
    [rx * 0.86, ry * 0.48],
    [rx * 0.56, ry * 0.68],
    [rx * 0.28, ry * 0.84],
    [rx * 0.09, ry * 0.95],
    [0, ry],
  ];
  const m = K.lathe(parent, material, profile, 0, 0, 0, segs);
  if (Math.abs(rz - rx) > 1e-6 && rx > 1e-6) {
    m.geometry.scale(1, 1, rz / rx);
  }
  return m;
}

// ── 1. Multi-Species Botanical Tree ──────────────────────────────────────────

const TREE_SPECIES = Object.freeze({
  oak: {
    spreadRatio: 0.42,
    trunkBaseR: 0.052,
    trunkTopR: 0.022,
    forkFrac: 0.44,
    trunkTopFrac: 0.64,
    barkHex: '#6E6256',
    foliageDeep: '#7C8C74',
    foliageMid: '#98A88E',
    foliageLit: '#B8C6AC',
    swayScale: 1.0,
  },
  cypress: {
    spreadRatio: 0.16,
    trunkBaseR: 0.032,
    trunkTopR: 0.008,
    forkFrac: 0.24,
    trunkTopFrac: 0.86,
    barkHex: '#5E5348',
    foliageDeep: '#5C6F5B',
    foliageMid: '#738770',
    foliageLit: '#8EA288',
    swayScale: 0.85,
  },
  olive: {
    spreadRatio: 0.40,
    trunkBaseR: 0.056,
    trunkTopR: 0.024,
    forkFrac: 0.38,
    trunkTopFrac: 0.58,
    barkHex: '#847B6E',
    foliageDeep: '#9EAB9B',
    foliageMid: '#B7C4B4',
    foliageLit: '#CFD9CA',
    swayScale: 0.92,
  },
  weeping_willow: {
    spreadRatio: 0.46,
    trunkBaseR: 0.050,
    trunkTopR: 0.021,
    forkFrac: 0.42,
    trunkTopFrac: 0.66,
    barkHex: '#6A5E50',
    foliageDeep: '#84967D',
    foliageMid: '#A0B196',
    foliageLit: '#BAC9AE',
    swayScale: 1.18,
  },
});

/**
 * Multi-species sculpted architectural tree (`species: 'oak' | 'cypress' | 'olive' | 'weeping_willow'`)
 * with tapered gnarled trunk, forked primary & secondary limbs, layered organic canopy lobes,
 * optional stone planter or root flare, and Sousa 3-tier length-preserving `evalWindGust` sway.
 */
export function createBotanicalTree(K, parent, opts = {}) {
  const speciesKey = TREE_SPECIES[opts.species] ? opts.species : 'oak';
  const spec = TREE_SPECIES[speciesKey];
  const height = Math.max(1.2, opts.height ?? 3.2);
  const spread = Math.max(0.28, opts.spread ?? height * spec.spreadRatio);
  const seed = opts.seed ?? 1;
  const planter = opts.planter !== false;
  const name = uid('BotanicalTree', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  const barkMat = cloneBark(m, spec.barkHex, `bark.${speciesKey}`);
  const folDeep = cloneFoliage(m, spec.foliageDeep, `foliageDeep.${speciesKey}`);
  const folMid = cloneFoliage(m, spec.foliageMid, `foliageMid.${speciesKey}`);
  const folLit = cloneFoliage(m, spec.foliageLit, `foliageLit.${speciesKey}`);

  const baseR = clamp(height * spec.trunkBaseR, 0.065, 0.22);
  const topR = clamp(height * spec.trunkTopR, 0.018, 0.085);
  const planterR = Math.max(0.32, baseR * 2.5);
  const baseY = planter ? 0.14 : 0;

  if (planter) {
    K.lathe(
      g,
      m.ashlar,
      [
        [0, 0],
        [planterR, 0],
        [planterR + 0.014, 0.04],
        [planterR - 0.008, 0.115],
        [planterR - 0.045, 0.155],
        [planterR - 0.082, 0.155],
        [planterR - 0.09, 0.125],
        [0, 0.125],
      ],
      0,
      0,
      0,
      24,
    ).name = `${name}.planter`;
    K.cylOn(g, m.recess, 0, 0.12, 0, planterR - 0.092, 0.024, 20).name = `${name}.soil`;
  } else {
    // Grounded flared root collar + 4 sculpted surface root spurs flush at y = 0.
    K.lathe(
      g,
      barkMat,
      [
        [0, 0],
        [baseR * 1.48, 0],
        [baseR * 1.32, 0.035],
        [baseR * 1.08, 0.11],
        [baseR * 0.96, 0.22],
        [0, 0.24],
      ],
      0,
      0,
      0,
      14,
    ).name = `${name}.rootFlare`;
    const rootCount = speciesKey === 'cypress' ? 3 : 4;
    for (let i = 0; i < rootCount; i++) {
      const az = (i * tau) / rootCount + hash01(seed, 3 + i) * 0.45;
      const reach = baseR * (1.85 + 0.35 * hash01(seed, 9 + i));
      const rootGeo = createTaperedTubeGeo(
        K,
        [
          [cos(az) * baseR * 0.45, 0.18, sin(az) * baseR * 0.45],
          [cos(az) * reach * 0.62, 0.06, sin(az) * reach * 0.62],
          [cos(az) * reach, 0.016, sin(az) * reach],
        ],
        [baseR * 0.34, 0.016],
        7,
        8,
      );
      K.solid(K.mesh(g, rootGeo, barkMat)).name = `${name}.root.${i}`;
    }
  }

  // Sculpted gnarled tapering trunk spine.
  const gnarl = speciesKey === 'olive' ? 0.11 : speciesKey === 'cypress' ? 0.016 : 0.055;
  const leanX = (hash01(seed, 11) - 0.5) * gnarl * height;
  const leanZ = (hash01(seed, 17) - 0.5) * gnarl * height;
  const twistX = (hash01(seed, 23) - 0.5) * gnarl * height * 0.85;
  const twistZ = (hash01(seed, 27) - 0.5) * gnarl * height * 0.85;
  const forkY = baseY + height * spec.forkFrac;
  const trunkTopY = baseY + height * spec.trunkTopFrac;

  const trunkPts = [
    [0, baseY, 0],
    [twistX * 0.45, baseY + height * 0.15, twistZ * 0.45],
    [leanX * 0.55 - twistX * 0.35, baseY + height * 0.32, leanZ * 0.55 - twistZ * 0.35],
    [leanX * 0.85, forkY, leanZ * 0.85],
    [leanX, trunkTopY, leanZ],
  ];
  const trunkGeo = createTaperedTubeGeo(
    K,
    trunkPts,
    (u) => lerp(baseR * 1.12, topR, Math.pow(u, 0.72)) * (1 + 0.06 * sin(u * pi * 3)),
    12,
    14,
  );
  K.solid(K.mesh(g, trunkGeo, barkMat)).name = `${name}.trunk`;

  const crown = K.dynamic(g, `${name}.crown`, 0, 0, 0);
  const clusters = [];
  const azBase = hash01(seed, 31) * tau;

  if (speciesKey === 'cypress') {
    // Tall columnar Mediterranean cypress with ascending inner branches and tiered spire lobes.
    const tiers = 9;
    for (let i = 0; i < tiers; i++) {
      const u = i / (tiers - 1);
      const yPos = baseY + height * lerp(0.24, 0.93, u);
      const env = Math.pow(sin(pi * clamp(u * 0.92 + 0.06, 0.04, 0.98)), 0.72) * (1 - 0.35 * u);
      const tierR = Math.max(0.08, spread * (0.42 + 0.62 * env));
      const lobes = i < tiers - 2 ? 3 : 1;

      for (let j = 0; j < lobes; j++) {
        const az = azBase + i * 2.39996 + (j * tau) / lobes;
        const offR = lobes === 1 ? 0 : tierR * 0.34;
        const cx = leanX * u + cos(az) * offR;
        const cz = leanZ * u + sin(az) * offR;

        if (i % 2 === 0 && lobes > 1) {
          const bGeo = createTaperedTubeGeo(
            K,
            [
              [leanX * u * 0.8, yPos - 0.14, leanZ * u * 0.8],
              [cx * 0.75, yPos - 0.03, cz * 0.75],
            ],
            [topR * 0.72, topR * 0.32],
            6,
            6,
          );
          K.solid(K.mesh(g, bGeo, barkMat)).name = `${name}.branch.${i}.${j}`;
        }

        const pad = K.dynamic(crown, `${name}.spire.${i}.${j}`, cx, yPos, cz);
        const mat = i < 3 ? folDeep : i < 6 ? folMid : folLit;
        const rx = tierR * (lobes === 1 ? 0.62 : 0.72);
        const ry = height * lerp(0.115, 0.085, u);
        const rz = rx * (0.9 + 0.18 * hash01(seed, 40 + i * 7 + j));
        const lobe = markAnimatedMesh(K.egg(pad, mat, 0, 0, 0, rx, ry, rz, 14));
        lobe.rotation.set(0.06 * sin(az), az, -0.06 * cos(az));
        lobe.name = `${name}.spireLobe.${i}.${j}`;
        clusters.push({
          node: pad,
          home: [cx, yPos, cz],
          seed: seed * 13 + i * 3.1 + j * 1.9,
          pendulum: false,
        });
      }
    }
  } else {
    // Broad architectural branching crowns: oak, olive, and weeping_willow.
    const branchCount = speciesKey === 'olive' ? 4 : 5;
    for (let i = 0; i < branchCount; i++) {
      const az = azBase + i * 2.399963 + (hash01(seed, 41 + i) - 0.5) * 0.32;
      const ca = cos(az);
      const sa = sin(az);
      const uTier = i / Math.max(1, branchCount - 1);
      const yStart = lerp(forkY - height * 0.04, trunkTopY - height * 0.03, uTier);
      const reach = spread * lerp(0.88, 0.56, uTier) * (0.92 + 0.18 * hash01(seed, 53 + i));
      const tipX = leanX + ca * reach;
      const tipY = baseY + height * lerp(speciesKey === 'olive' ? 0.66 : 0.68, 0.85, uTier);
      const tipZ = leanZ + sa * reach;
      const midX = lerp(leanX * 0.85, tipX, 0.52);
      const midY =
        speciesKey === 'weeping_willow'
          ? Math.max(yStart, tipY) + height * 0.07
          : lerp(yStart, tipY, 0.44);
      const midZ = lerp(leanZ * 0.85, tipZ, 0.52);

      const brR0 = baseR * lerp(0.42, 0.28, uTier);
      const brR1 = brR0 * 0.42;
      const bGeo = createTaperedTubeGeo(
        K,
        [
          [leanX * 0.85 + ca * topR * 0.4, yStart, leanZ * 0.85 + sa * topR * 0.4],
          [midX, midY, midZ],
          [tipX * 0.94, tipY - 0.03, tipZ * 0.94],
        ],
        [brR0, brR1],
        8,
        10,
      );
      K.solid(K.mesh(g, bGeo, barkMat)).name = `${name}.branch.${i}`;

      // Secondary forked bough
      const subAz = az + (i % 2 === 0 ? 0.64 : -0.64);
      const subReach = reach * 0.78;
      const subX = leanX + cos(subAz) * subReach;
      const subY = tipY + height * (speciesKey === 'weeping_willow' ? 0.02 : 0.065);
      const subZ = leanZ + sin(subAz) * subReach;
      const subGeo = createTaperedTubeGeo(
        K,
        [
          [midX, midY, midZ],
          [lerp(midX, subX, 0.55), lerp(midY, subY, 0.58), lerp(midZ, subZ, 0.55)],
          [subX * 0.95, subY - 0.025, subZ * 0.95],
        ],
        [brR0 * 0.62, brR1 * 0.58],
        7,
        8,
      );
      K.solid(K.mesh(g, subGeo, barkMat)).name = `${name}.subBranch.${i}`;

      // Primary foliage pad + satellite counter-lobe
      const pad = K.dynamic(crown, `${name}.foliagePad.${i}`, tipX, tipY, tipZ);
      const padMat = i < 2 ? folDeep : i < 4 ? folMid : folLit;
      const flatRy = speciesKey === 'olive' ? 0.16 : speciesKey === 'weeping_willow' ? 0.21 : 0.20;
      const lobeRx = spread * lerp(0.42, 0.34, uTier);
      const lobeRy = spread * flatRy;
      const lobeRz = lobeRx * 0.88;

      const mainLobe = markAnimatedMesh(K.egg(pad, padMat, 0, 0, 0, lobeRx, lobeRy, lobeRz, 14));
      mainLobe.rotation.set((hash01(seed, 61 + i) - 0.5) * 0.16, az, (hash01(seed, 71 + i) - 0.5) * 0.16);
      mainLobe.name = `${name}.leafPad.${i}`;

      const wingLobe = markAnimatedMesh(
        K.egg(
          pad,
          i < 2 ? folMid : folLit,
          ca * spread * 0.16,
          spread * 0.065,
          sa * spread * 0.16,
          lobeRx * 0.65,
          lobeRy * 0.72,
          lobeRz * 0.64,
          12,
        ),
      );
      wingLobe.name = `${name}.leafWing.${i}`;

      clusters.push({
        node: pad,
        home: [tipX, tipY, tipZ],
        seed: seed * 11 + i * 3.7,
        pendulum: false,
      });

      // Secondary sub-branch tuft
      const tuft = K.dynamic(crown, `${name}.foliageTuft.${i}`, subX, subY, subZ);
      const tuftMesh = markAnimatedMesh(
        K.egg(tuft, i % 2 ? folLit : folMid, 0, 0, 0, lobeRx * 0.72, lobeRy * 0.78, lobeRz * 0.70, 12),
      );
      tuftMesh.rotation.set(0.07 * (i - 2), subAz, -0.05);
      tuftMesh.name = `${name}.leafTuft.${i}`;
      clusters.push({
        node: tuft,
        home: [subX, subY, subZ],
        seed: seed * 17 + i * 5.1 + 1.9,
        pendulum: false,
      });

      // Weeping willow: drooping curtain tendrils hanging beneath each primary & secondary bough
      if (speciesKey === 'weeping_willow') {
        const drapes = 3;
        for (let d = 0; d < drapes; d++) {
          const dAz = az + (d - 1) * 0.42;
          const dRad = reach * lerp(0.76, 1.06, d / Math.max(1, drapes - 1));
          const anchorX = leanX + cos(dAz) * dRad;
          const anchorY = tipY - 0.04;
          const anchorZ = leanZ + sin(dAz) * dRad;
          const drapeLen = clamp(height * (0.28 + 0.12 * hash01(seed, 90 + i * 5 + d)), 0.45, Math.max(0.5, anchorY - baseY - 0.25));
          const tendrilPivot = K.dynamic(crown, `${name}.willowDrape.${i}.${d}`, anchorX, anchorY, anchorZ);
          const drapeGeo = createTaperedTubeGeo(
            K,
            [
              [0, 0, 0],
              [cos(dAz) * 0.035, -drapeLen * 0.45, sin(dAz) * 0.035],
              [cos(dAz) * 0.015, -drapeLen, sin(dAz) * 0.015],
            ],
            (u) => lerp(0.038, 0.011, u) * (0.85 + 0.25 * sin(pi * u)),
            6,
            8,
          );
          const drapeMesh = markAnimatedMesh(K.mesh(tendrilPivot, drapeGeo, d % 2 ? folMid : folLit));
          drapeMesh.name = `${name}.willowCurtain.${i}.${d}`;
          clusters.push({
            node: tendrilPivot,
            home: [anchorX, anchorY, anchorZ],
            seed: seed * 29 + i * 7.3 + d * 2.9,
            pendulum: true,
          });
        }
      }
    }

    // Upper central leader & sculpted crown apex
    const apexX = leanX + cos(azBase + 1.1) * spread * 0.09;
    const apexY = baseY + height * 0.91;
    const apexZ = leanZ + sin(azBase + 1.1) * spread * 0.09;
    const leaderGeo = createTaperedTubeGeo(
      K,
      [
        [leanX, trunkTopY - 0.06, leanZ],
        [lerp(leanX, apexX, 0.5), baseY + height * 0.76, lerp(leanZ, apexZ, 0.5)],
        [apexX, apexY - 0.05, apexZ],
      ],
      [topR * 0.85, topR * 0.36],
      7,
      8,
    );
    K.solid(K.mesh(g, leaderGeo, barkMat)).name = `${name}.leaderBranch`;

    const apex = K.dynamic(crown, `${name}.foliageApex`, apexX, apexY, apexZ);
    markAnimatedMesh(K.egg(apex, folLit, 0, 0, 0, spread * 0.40, spread * 0.20, spread * 0.36, 14)).name = `${name}.apexMain`;
    markAnimatedMesh(
      K.egg(
        apex,
        folMid,
        -cos(azBase + 1.1) * spread * 0.14,
        -spread * 0.035,
        -sin(azBase + 1.1) * spread * 0.14,
        spread * 0.28,
        spread * 0.15,
        spread * 0.26,
        12,
      ),
    ).name = `${name}.apexCounter`;
    clusters.push({
      node: apex,
      home: [apexX, apexY, apexZ],
      seed: seed * 23 + 9.1,
      pendulum: false,
    });
  }

  const maxH = baseY + height;
  const _gustOut = makeGustScratch();
  const _worldAnchor = [0, 0, 0];
  const _windDir = [DEFAULT_WIND_DIR[0], 0, DEFAULT_WIND_DIR[2]];

  function setWind(t, strength = 1, windDir = DEFAULT_WIND_DIR) {
    _worldAnchor[0] = g.position.x;
    _worldAnchor[1] = g.position.y;
    _worldAnchor[2] = g.position.z;
    const field = strength?.isWindField ? strength : null;
    const s = Math.max(0, Number.isFinite(strength) ? strength : 1) * spec.swayScale;
    const dir = field ? field.heading(t, _windDir) : normalizeWindDir(windDir, _windDir);

    for (let i = 0; i < clusters.length; i++) {
      const cl = clusters[i];
      evalWindGust(
        _worldAnchor,
        t,
        {
          localPos: cl.home,
          maxHeight: maxH,
          windDir: dir,
          trunkAmp: 0.082 * s,
          branchAmp: (cl.pendulum ? 0.052 : 0.034) * s,
          leafAmp: (cl.pendulum ? 0.026 : 0.015) * s,
          seed: cl.seed,
          field,
        },
        _gustOut,
      );
      cl.node.position.set(_gustOut.localPosition[0], _gustOut.localPosition[1], _gustOut.localPosition[2]);
      const tiltGain = cl.pendulum ? 1.45 : 0.52;
      const tilt = (_gustOut.branchDeflection + _gustOut.leafFlutter) * tiltGain;
      cl.node.rotation.set(tilt * dir[2], 0, -tilt * dir[0]);
    }
  }
  const setTime = (t, strength = 1, windDir = DEFAULT_WIND_DIR) => setWind(t, strength, windDir);
  setWind(0, 1);

  const footprintR = planter ? planterR : baseR * 1.65;
  const solid = solidSpan(
    'trunk',
    -footprintR,
    footprintR,
    0,
    baseY + height * spec.trunkTopFrac,
    -footprintR,
    footprintR,
  );
  tagFurniture(g, {
    id: name,
    kind: 'botanical_tree',
    solids: [solid],
    grounded: true,
    corridorExempt: Boolean(opts.corridorExempt),
  });

  const trunkTop = K.anchor(g, `${name}.trunkTop`, leanX, trunkTopY, leanZ);
  return expose(
    g,
    { setWind, setTime },
    { crown, trunkTop },
    { species: speciesKey, height, spread, seed, planter, clusters: clusters.length, solid },
  );
}

// ── 2. Potted Botanical Planter ──────────────────────────────────────────────

const POTTED_SPECS = Object.freeze({
  olive: { potH: 0.145, potRBase: 0.062, potRRim: 0.082, plantH: 0.34, foliageDeep: '#8E9F8B', foliageLit: '#B8C6B2' },
  fern: { potH: 0.132, potRBase: 0.066, potRRim: 0.088, plantH: 0.24, foliageDeep: '#657C5F', foliageLit: '#869F7B' },
  ficus: { potH: 0.155, potRBase: 0.068, potRRim: 0.088, plantH: 0.38, foliageDeep: '#566C52', foliageLit: '#748E6D' },
  bonsai: { potH: 0.068, potRBase: 0.088, potRRim: 0.104, plantH: 0.26, foliageDeep: '#5E725A', foliageLit: '#7E9476' },
});

/**
 * Tabletop or floor architectural terracotta/stone planter (`kind: 'olive' | 'fern' | 'ficus' | 'bonsai'`)
 * with sculpted soil mound, articulated branching stems/fronds, watertight leaf blades,
 * grounded base compatible with `placePropSafely`, and gentle air-current sway via `setTime(t, breeze)`.
 */
export function createPottedBotanical(K, parent, opts = {}) {
  const kind = POTTED_SPECS[opts.kind] ? opts.kind : 'olive';
  const spec = POTTED_SPECS[kind];
  const vessel = opts.vessel === 'stone' ? 'stone' : 'terracotta';
  const scale = clamp(opts.scale ?? 1, 0.45, 3.0);
  const seed = opts.seed ?? 1;
  const name = uid('PottedBotanical', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  const potMat =
    vessel === 'stone'
      ? m.ashlar
      : (() => {
          const c = m.clay.clone();
          c.color.set('#96684E');
          c.roughness = 0.84;
          c.name = 'terracotta';
          return c;
        })();
  const soilMat = (() => {
    const s = m.recess.clone();
    s.color.set('#2A211B');
    s.roughness = 0.96;
    s.name = 'loamSoil';
    return s;
  })();
  const barkMat = cloneBark(m, kind === 'olive' ? '#857B6F' : '#645749', `potBark.${kind}`);
  const folDeep = cloneFoliage(m, spec.foliageDeep, `potFoliageDeep.${kind}`, 0.88);
  const folLit = cloneFoliage(m, spec.foliageLit, `potFoliageLit.${kind}`, 0.86);

  const potH = spec.potH * scale;
  const rBase = spec.potRBase * scale;
  const rRim = spec.potRRim * scale;
  const wallT = 0.011 * scale;
  const soilY = potH - 0.016 * scale;

  // Watertight turned hollow architectural vessel resting flush at y = 0.
  K.turnHollow(
    g,
    potMat,
    [
      [0, 0],
      [rBase, 0],
      [rBase * 1.03, potH * 0.12],
      [lerp(rBase, rRim, 0.78), potH * 0.78],
      [rRim, potH * 0.86],
      [rRim * 1.03, potH * 0.94],
      [rRim * 1.01, potH],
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
  ).name = `${name}.pot`;

  // Sculpted organic domed soil mound seated cleanly inside the pot cavity.
  const soilR = rRim - wallT * 1.04;
  const soilPeak = soilY + 0.014 * scale;
  K.lathe(
    g,
    soilMat,
    [
      [0, potH * 0.15],
      [rBase - wallT * 1.05, potH * 0.15],
      [soilR, soilY - 0.004 * scale],
      [soilR * 0.72, soilY + 0.006 * scale],
      [soilR * 0.34, soilPeak - 0.002 * scale],
      [0, soilPeak],
    ],
    0,
    0,
    0,
    20,
  ).name = `${name}.soil`;

  const plantRoot = K.dynamic(g, `${name}.plant`, 0, soilY, 0);
  const stems = [];

  if (kind === 'fern') {
    const frondCount = 10;
    const pinnaGeo = createSculptedBladeGeo(K, {
      length: 0.036 * scale,
      width: 0.012 * scale,
      thickness: 0.0018 * scale,
      arch: 0.004 * scale,
      cup: 0.001 * scale,
      segsL: 4,
      axis: 'z',
    });

    for (let i = 0; i < frondCount; i++) {
      const inner = i < 4;
      const az = i * 2.39996 + hash01(seed, 5 + i) * 0.25;
      const fLen = (inner ? 0.145 : 0.195) * scale * (0.9 + 0.18 * hash01(seed, 21 + i));
      const tilt = inner ? 0.42 : 0.78;
      const pivot = K.dynamic(plantRoot, `${name}.frond.${i}`, cos(az) * 0.008 * scale, 0.006 * scale, sin(az) * 0.008 * scale);
      pivot.rotation.order = 'YXZ';
      pivot.rotation.y = az;
      pivot.rotation.x = tilt;

      // Arched central rachis stem
      const rachisGeo = createTaperedTubeGeo(
        K,
        [
          [0, 0, 0],
          [0, fLen * 0.52, fLen * 0.14],
          [0, fLen * 0.88, fLen * 0.40],
          [0, fLen * 0.96, fLen * 0.62],
        ],
        [0.0032 * scale, 0.0011 * scale],
        5,
        8,
      );
      markAnimatedMesh(K.mesh(pivot, rachisGeo, folDeep)).name = `${name}.rachis.${i}`;

      // Paired opposite pinnae leaf blades tapering toward frond tip
      const pairs = 5;
      for (let p = 0; p < pairs; p++) {
        const u = lerp(0.24, 0.86, p / (pairs - 1));
        const yS = fLen * (u * 0.94);
        const zS = fLen * (0.58 * u * u);
        const pScale = lerp(0.95, 0.45, p / (pairs - 1));
        for (const side of [-1, 1]) {
          const leaf = markAnimatedMesh(K.mesh(pivot, pinnaGeo, p > 2 ? folLit : folDeep, side * 0.002 * scale, yS, zS));
          leaf.scale.setScalar(pScale);
          leaf.rotation.set(0.18 + u * 0.35, side * (pi * 0.42), side * -0.15);
          leaf.name = `${name}.pinna.${i}.${p}.${side > 0 ? 'R' : 'L'}`;
        }
      }
      stems.push({ node: pivot, baseRx: tilt, baseRy: az, baseRz: 0, amp: inner ? 0.045 : 0.07, seed: seed * 11 + i * 2.7 });
    }
  } else if (kind === 'bonsai') {
    // Gnarled miniature driftwood-style S-curve trunk + surface roots + 3 sculpted foliage clouds.
    const h = spec.plantH * scale;
    const trunkPts = [
      [0, 0, 0],
      [0.022 * scale, h * 0.28, 0.012 * scale],
      [-0.024 * scale, h * 0.58, -0.010 * scale],
      [0.010 * scale, h * 0.84, 0.006 * scale],
    ];
    const trunkGeo = createTaperedTubeGeo(K, trunkPts, [0.017 * scale, 0.006 * scale], 8, 10);
    markAnimatedMesh(K.mesh(plantRoot, trunkGeo, barkMat)).name = `${name}.trunk`;

    for (let r = 0; r < 3; r++) {
      const az = (r * tau) / 3 + 0.4;
      const rGeo = createTaperedTubeGeo(
        K,
        [
          [cos(az) * 0.010 * scale, 0.014 * scale, sin(az) * 0.010 * scale],
          [cos(az) * 0.048 * scale, 0.006 * scale, sin(az) * 0.048 * scale],
        ],
        [0.0065 * scale, 0.0022 * scale],
        5,
        5,
      );
      markAnimatedMesh(K.mesh(plantRoot, rGeo, barkMat)).name = `${name}.nebari.${r}`;
    }

    const padSpecs = [
      { pos: [0.075 * scale, h * 0.48, 0.028 * scale], src: trunkPts[1], rx: 0.068 * scale, ry: 0.024 * scale, rz: 0.056 * scale, mat: folDeep },
      { pos: [-0.078 * scale, h * 0.68, -0.022 * scale], src: trunkPts[2], rx: 0.064 * scale, ry: 0.023 * scale, rz: 0.052 * scale, mat: folDeep },
      { pos: [0.012 * scale, h * 0.90, 0.008 * scale], src: trunkPts[3], rx: 0.072 * scale, ry: 0.028 * scale, rz: 0.062 * scale, mat: folLit },
    ];
    padSpecs.forEach((ps, i) => {
      const limbGeo = createTaperedTubeGeo(K, [ps.src, ps.pos], [0.0075 * scale, 0.0032 * scale], 6, 6);
      markAnimatedMesh(K.mesh(plantRoot, limbGeo, barkMat)).name = `${name}.bough.${i}`;

      const pivot = K.dynamic(plantRoot, `${name}.cloud.${i}`, ps.pos[0], ps.pos[1], ps.pos[2]);
      markAnimatedMesh(K.egg(pivot, ps.mat, 0, 0.006 * scale, 0, ps.rx, ps.ry, ps.rz, 14)).name = `${name}.pad.${i}`;
      markAnimatedMesh(
        K.egg(pivot, folLit, ps.rx * 0.25, ps.ry * 0.55, -ps.rz * 0.15, ps.rx * 0.58, ps.ry * 0.62, ps.rz * 0.56, 12),
      ).name = `${name}.padTop.${i}`;
      stems.push({ node: pivot, baseRx: 0, baseRy: 0, baseRz: 0, amp: 0.032, seed: seed * 17 + i * 4.3 });
    });
  } else {
    // 'olive' or 'ficus': articulated woody stem forking into branching shoots with watertight leaf blades.
    const isOlive = kind === 'olive';
    const h = spec.plantH * scale;
    const leafGeo = createSculptedBladeGeo(K, {
      length: (isOlive ? 0.044 : 0.066) * scale,
      width: (isOlive ? 0.013 : 0.036) * scale,
      thickness: (isOlive ? 0.0020 : 0.0026) * scale,
      arch: (isOlive ? 0.006 : 0.011) * scale,
      cup: (isOlive ? 0.0014 : 0.0028) * scale,
      segsL: 5,
      axis: 'z',
    });

    const mainTrunkGeo = createTaperedTubeGeo(
      K,
      [
        [0, 0, 0],
        [0.008 * scale, h * 0.24, -0.005 * scale],
        [-0.004 * scale, h * 0.44, 0.006 * scale],
      ],
      [0.011 * scale, 0.006 * scale],
      8,
      8,
    );
    markAnimatedMesh(K.mesh(plantRoot, mainTrunkGeo, barkMat)).name = `${name}.stem`;

    const branchCount = isOlive ? 4 : 3;
    for (let i = 0; i < branchCount; i++) {
      const az = i * (tau / branchCount) + hash01(seed, 31 + i) * 0.4;
      const startY = h * lerp(0.32, 0.44, i / Math.max(1, branchCount - 1));
      const pivot = K.dynamic(plantRoot, `${name}.shoot.${i}`, -0.002 * scale, startY, 0.002 * scale);
      pivot.rotation.order = 'YXZ';
      pivot.rotation.y = az;

      const sLen = h * (0.48 + 0.14 * hash01(seed, 43 + i));
      const reach = (isOlive ? 0.088 : 0.072) * scale;
      const shootGeo = createTaperedTubeGeo(
        K,
        [
          [0, 0, 0],
          [0, sLen * 0.52, reach * 0.55],
          [0, sLen, reach],
        ],
        [0.0052 * scale, 0.0018 * scale],
        6,
        7,
      );
      markAnimatedMesh(K.mesh(pivot, shootGeo, barkMat)).name = `${name}.twig.${i}`;

      const leafPairs = isOlive ? 4 : 3;
      for (let k = 0; k < leafPairs; k++) {
        const u = lerp(0.32, 0.98, k / (leafPairs - 1));
        const ly = sLen * u;
        const lz = reach * u;
        for (const side of [-1, 1]) {
          const lf = markAnimatedMesh(K.mesh(pivot, leafGeo, k >= leafPairs - 1 ? folLit : folDeep, 0, ly, lz));
          lf.rotation.set(-0.22 + u * 0.18, side * (isOlive ? 0.85 : 0.98) + (k % 2 ? 0.18 : -0.18), side * 0.12);
          lf.name = `${name}.leaf.${i}.${k}.${side > 0 ? 'R' : 'L'}`;
        }
      }
      // Terminal tip leaf
      const tipLeaf = markAnimatedMesh(K.mesh(pivot, leafGeo, folLit, 0, sLen, reach));
      tipLeaf.rotation.set(-0.35, 0, 0);
      tipLeaf.name = `${name}.tipLeaf.${i}`;

      if (isOlive && i % 2 === 0) {
        const berry = markAnimatedMesh(K.egg(pivot, m.ink2, 0.009 * scale, sLen * 0.65, reach * 0.65, 0.005 * scale, 0.007 * scale, 0.005 * scale, 8));
        berry.name = `${name}.drupe.${i}`;
      }
      stems.push({ node: pivot, baseRx: 0, baseRy: az, baseRz: 0, amp: isOlive ? 0.045 : 0.036, seed: seed * 19 + i * 3.1 });
    }
  }

  const _gustOut = makeGustScratch();
  const _anchorPos = [0, 0, 0];

  function setTime(t, breeze = 1) {
    const field = breeze?.isWindField ? breeze : null;
    const b = Math.max(0, Number.isFinite(breeze) ? breeze : 1);
    _anchorPos[0] = g.position.x;
    _anchorPos[1] = g.position.y;
    _anchorPos[2] = g.position.z;

    for (let i = 0; i < stems.length; i++) {
      const st = stems[i];
      evalWindGust(
        _anchorPos,
        t,
        {
          localPos: [0, spec.plantH * scale, 0],
          maxHeight: Math.max(0.25, spec.plantH * scale),
          windDir: DEFAULT_WIND_DIR,
          trunkFreq: 0.22,
          trunkAmp: 0.04 * b,
          branchAmp: 0.025 * b,
          leafAmp: 0.012 * b,
          seed: st.seed,
          field,
        },
        _gustOut,
      );
      const sway = (_gustOut.trunkDeflection + _gustOut.branchDeflection + _gustOut.leafFlutter) * 6.0 * st.amp;
      const swayCross = _gustOut.leafFlutter * 5.0 * st.amp;
      st.node.rotation.set(st.baseRx + sway, st.baseRy, st.baseRz + swayCross);
    }
  }
  setTime(0, 1);

  tagProp(g, { id: name, key: Boolean(opts.key) });
  const crown = K.anchor(g, `${name}.crown`, 0, potH + spec.plantH * scale * 0.7, 0);
  const soil = K.anchor(g, `${name}.soilAnchor`, 0, soilPeak, 0);
  return expose(
    g,
    { setTime },
    { crown, soil, plant: plantRoot },
    { kind, vessel, scale, potHeight: potH, totalHeight: potH + spec.plantH * scale, stems: stems.length },
  );
}

// ── 3. Articulated Reed & Waterside Grass Cluster ────────────────────────────

/**
 * Organic waterside/courtyard tuft of multi-segment curved reeds and sedge grasses
 * with tapered watertight blades, select cattail plumes, and phase-staggered
 * travelling `evalWindGust` wave motion via `api.setWind(t, strength)`.
 */
export function createReedCluster(K, parent, opts = {}) {
  const count = clamp(Math.round(opts.count ?? 18), 6, 36);
  const height = clamp(opts.height ?? 0.95, 0.3, 2.4);
  const radius = clamp(opts.radius ?? 0.22, 0.08, 0.75);
  const seed = opts.seed ?? 1;
  const hasBase = opts.base !== false;
  const name = uid('ReedCluster', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  const reedDeep = cloneFoliage(m, '#6A7A5B', 'reedDeep', 0.86);
  const reedMid = cloneFoliage(m, '#85916C', 'reedMid', 0.86);
  const reedDry = cloneFoliage(m, '#A69D78', 'reedDry', 0.90);
  const plumeMat = (() => {
    const p = m.bark.clone();
    p.color.set('#5A4032');
    p.roughness = 0.95;
    p.name = 'cattailPlume';
    return p;
  })();

  if (hasBase) {
    // Grounded waterside mossy soil hummock + nested river stones flush at y = 0.
    K.lathe(
      g,
      m.wetSlate,
      [
        [0, 0],
        [radius * 1.02, 0],
        [radius * 0.96, 0.018],
        [radius * 0.62, 0.036],
        [0, 0.044],
      ],
      0,
      0,
      0,
      20,
    ).name = `${name}.mound`;

    for (let p = 0; p < 4; p++) {
      const paz = p * 1.65 + hash01(seed, 3 + p) * 0.5;
      const pr = radius * (0.48 + 0.30 * hash01(seed, 9 + p));
      const rx = 0.032 + 0.018 * hash01(seed, 13 + p);
      const ry = 0.014 + 0.008 * hash01(seed, 17 + p);
      const rz = rx * 0.78;
      K.egg(g, p % 2 ? m.ashlar : m.wetSlate, cos(paz) * pr, ry, sin(paz) * pr, rx, ry, rz, 10).name = `${name}.pebble.${p}`;
    }
  }

  // Unit-length blade segment geometries reused across reeds via non-uniform scale.
  const bladeBaseGeo = createSculptedBladeGeo(K, {
    length: 1,
    width: 0.022,
    thickness: 0.0045,
    arch: 0.02,
    cup: 0.0018,
    segsL: 4,
    axis: 'y',
    profileFn: (u) => lerp(0.95, 0.78, u),
  });
  const bladeMidGeo = createSculptedBladeGeo(K, {
    length: 1,
    width: 0.018,
    thickness: 0.0036,
    arch: 0.035,
    cup: 0.0014,
    segsL: 4,
    axis: 'y',
    profileFn: (u) => lerp(0.82, 0.56, u),
  });
  const bladeTipGeo = createSculptedBladeGeo(K, {
    length: 1,
    width: 0.013,
    thickness: 0.0026,
    arch: 0.06,
    cup: 0.001,
    segsL: 4,
    axis: 'y',
    profileFn: (u) => Math.max(0.14, 1 - 0.86 * u),
  });

  const reeds = [];
  for (let i = 0; i < count; i++) {
    const uIdx = (i + 0.5) / count;
    const radial = Math.sqrt(uIdx) * radius * 0.84;
    const az = i * 2.39996 + hash01(seed, 31 + i) * 0.45;
    const rx = cos(az) * radial;
    const rz = sin(az) * radial;
    const rH = height * (0.62 + 0.48 * hash01(seed, 53 + i));
    const leanMag = 0.06 + 0.16 * (radial / Math.max(0.05, radius)) + 0.06 * hash01(seed, 71 + i);
    const leanRx = sin(az) * leanMag;
    const leanRz = -cos(az) * leanMag;
    const mat = i % 5 === 0 ? reedDry : i % 2 === 0 ? reedDeep : reedMid;
    const hasPlume = i % 4 === 1 && rH > height * 0.78;

    const l0 = rH * 0.34;
    const l1 = rH * 0.34;
    const l2 = rH * 0.32;
    const baseY = hasBase ? 0.012 : 0;

    const seg0 = K.dynamic(g, `${name}.reed.${i}.s0`, rx, baseY, rz);
    const m0 = markAnimatedMesh(K.mesh(seg0, bladeBaseGeo, mat));
    m0.scale.set(1, l0, 1);
    m0.rotation.y = az;
    m0.name = `${name}.blade.${i}.0`;

    const seg1 = K.dynamic(seg0, `${name}.reed.${i}.s1`, 0, l0 * 0.96, 0);
    const m1 = markAnimatedMesh(K.mesh(seg1, bladeMidGeo, mat));
    m1.scale.set(1, l1, 1);
    m1.rotation.y = az;
    m1.name = `${name}.blade.${i}.1`;

    const seg2 = K.dynamic(seg1, `${name}.reed.${i}.s2`, 0, l1 * 0.96, 0);
    const m2 = markAnimatedMesh(K.mesh(seg2, bladeTipGeo, i % 3 === 0 ? reedDry : mat));
    m2.scale.set(1, l2, 1);
    m2.rotation.y = az;
    m2.name = `${name}.blade.${i}.2`;

    if (hasPlume) {
      const pLen = clamp(rH * 0.12, 0.06, 0.14);
      const pRad = 0.011;
      const plume = markAnimatedMesh(
        K.lathe(
          seg2,
          plumeMat,
          [
            [0, l2 * 0.42],
            [pRad * 0.72, l2 * 0.42 + pLen * 0.12],
            [pRad, l2 * 0.42 + pLen * 0.35],
            [pRad * 0.96, l2 * 0.42 + pLen * 0.78],
            [pRad * 0.55, l2 * 0.42 + pLen * 0.94],
            [0, l2 * 0.42 + pLen],
          ],
          0,
          0,
          0,
          10,
        ),
      );
      plume.name = `${name}.plume.${i}`;
    }

    reeds.push({
      seg0,
      seg1,
      seg2,
      rx,
      rz,
      rH,
      leanRx,
      leanRz,
      seed: seed * 17 + i * 2.13,
      flex: hasPlume ? 0.85 : 1.08,
    });
  }

  const _gustOut = makeGustScratch();
  const _reedAnchor = [0, 0, 0];
  const _windDir = [DEFAULT_WIND_DIR[0], 0, DEFAULT_WIND_DIR[2]];

  function setWind(t, strength = 1, windDir = DEFAULT_WIND_DIR) {
    const field = strength?.isWindField ? strength : null;
    const s = Math.max(0, Number.isFinite(strength) ? strength : 1);
    const dir = field ? field.heading(t, _windDir) : normalizeWindDir(windDir, _windDir);

    for (let i = 0; i < reeds.length; i++) {
      const rd = reeds[i];
      _reedAnchor[0] = g.position.x + rd.rx;
      _reedAnchor[1] = g.position.y;
      _reedAnchor[2] = g.position.z + rd.rz;

      evalWindGust(
        _reedAnchor,
        t,
        {
          localPos: [0, rd.rH, 0],
          maxHeight: Math.max(0.3, height),
          windDir: dir,
          wavelength: 4.2,
          gustPeriod: 6.4,
          trunkFreq: 0.42,
          trunkAmp: 0.20 * s * rd.flex,
          branchAmp: 0.08 * s * rd.flex,
          leafAmp: 0.032 * s * rd.flex,
          seed: rd.seed,
          field,
        },
        _gustOut,
      );

      const bend = clamp((_gustOut.trunkDeflection + _gustOut.branchDeflection) / Math.max(0.3, rd.rH), -0.65, 0.65);
      const flut = clamp(_gustOut.leafFlutter / Math.max(0.3, rd.rH), -0.25, 0.25);

      // Rotate about axis perpendicular to wind direction: (+Z wind -> +X rot, +X wind -> -Z rot)
      const bx = dir[2] * bend;
      const bz = -dir[0] * bend;
      const fx = dir[2] * flut - dir[0] * flut * 0.4;
      const fz = -dir[0] * flut - dir[2] * flut * 0.4;

      rd.seg0.rotation.set(rd.leanRx + bx * 0.32, 0, rd.leanRz + bz * 0.32);
      rd.seg1.rotation.set(rd.leanRx * 0.55 + bx * 0.48 + fx * 0.35, 0, rd.leanRz * 0.55 + bz * 0.48 + fz * 0.35);
      rd.seg2.rotation.set(rd.leanRx * 0.4 + bx * 0.44 + fx * 0.85, 0, rd.leanRz * 0.4 + bz * 0.44 + fz * 0.85);
    }
  }
  const setTime = (t, strength = 1, windDir = DEFAULT_WIND_DIR) => setWind(t, strength, windDir);
  setWind(0, 1);

  tagProp(g, { id: name, key: Boolean(opts.key) });
  const tuft = K.anchor(g, `${name}.tuft`, 0, height * 0.5, 0);
  return expose(g, { setWind, setTime }, { tuft }, { count, height, radius, seed, base: hasBase });
}

// ── 4. Watertight Animated Water Ripple Surface ──────────────────────────────

/**
 * Grounded architectural basin/channel water volume with animated concentric ripple rings
 * and subtle travelling wave crests via `api.setTime(t, { dropTimes, wind })`.
 * The default waves are 2.2 to 2.5 times too slow for the basin's depth; `physical: true`
 * (here or per call) takes every speed from the gravity-capillary dispersion relation.
 * Uses a sealed double-walled shallow solid volume so `auditManifolds` passes with 0 open edges.
 */
export function createWaterRippleSurface(K, parent, opts = {}) {
  const width = clamp(opts.width ?? 1.4, 0.25, 8.0);
  const depth = clamp(opts.depth ?? 1.0, 0.25, 8.0);
  const thickness = clamp(opts.thickness ?? 0.045, 0.022, 0.35);
  const basin = opts.basin !== false;
  const segsX = clamp(Math.round(opts.segsX ?? 26), 8, 64);
  const segsZ = clamp(Math.round(opts.segsZ ?? 20), 8, 64);
  const seed = opts.seed ?? 1;
  const name = uid('WaterRippleSurface', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  const basinFloorH = basin ? 0.032 : 0;
  const rimW = basin ? 0.068 : 0;
  const rimH = basinFloorH + thickness + 0.026;
  const waterBaseY = basinFloorH;
  const waterTopY = waterBaseY + thickness;

  if (basin) {
    // Grounded dark slate basin bed + 4 solid ashlar coping walls enclosing the water volume.
    K.boxOn(g, m.wetSlate, 0, 0, 0, width + rimW * 2, basinFloorH, depth + rimW * 2).name = `${name}.basinFloor`;
    for (const sz of [-1, 1]) {
      K.boxOn(g, m.ashlar, 0, basinFloorH, sz * (depth / 2 + rimW / 2), width + rimW * 2, rimH - basinFloorH, rimW).name = `${name}.copingZ`;
    }
    for (const sx of [-1, 1]) {
      K.boxOn(g, m.ashlar, sx * (width / 2 + rimW / 2), basinFloorH, 0, rimW, rimH - basinFloorH, depth).name = `${name}.copingX`;
    }
  }

  const waterMat = K.mat(opts.color || '#2C3D47', 0.14, 0.22, {
    transparent: true,
    opacity: clamp(opts.opacity ?? 0.84, 0.35, 1.0),
    depthWrite: true,
  });
  waterMat.name = 'atelierWater';

  const { geo, posAttr, cols, rows, sideVerts } = buildClosedGridGeometry(segsX, segsZ);
  const baseX = new Float32Array(sideVerts);
  const baseZ = new Float32Array(sideVerts);
  const edgeDamp = new Float32Array(sideVerts);

  const arr = posAttr.array;
  for (let iv = 0; iv <= segsZ; iv++) {
    const v = iv / segsZ;
    const z = lerp(-depth / 2, depth / 2, v);
    const ez = ease(0, 0.12, Math.min(v, 1 - v));
    for (let iu = 0; iu <= segsX; iu++) {
      const u = iu / segsX;
      const x = lerp(-width / 2, width / 2, u);
      const ex = ease(0, 0.12, Math.min(u, 1 - u));
      const f = iv * cols + iu;
      const b = sideVerts + f;
      baseX[f] = x;
      baseZ[f] = z;
      edgeDamp[f] = ex * ez;

      arr[f * 3] = x;
      arr[f * 3 + 1] = waterTopY;
      arr[f * 3 + 2] = z;

      arr[b * 3] = x;
      arr[b * 3 + 1] = waterBaseY;
      arr[b * 3 + 2] = z;
    }
  }
  K.ensureOutward(geo);
  geo.computeVertexNormals();

  const waterMesh = markAnimatedMesh(K.mesh(g, geo, waterMat), {
    dynamicVertices: true,
    noShadow: true,
  });
  waterMesh.name = `${name}.waterVolume`;

  // Deterministic default periodic drip coordinates inside the inner 65% of the basin.
  const defaultSites = [
    { x: (hash01(seed, 3) - 0.5) * width * 0.55, z: (hash01(seed, 5) - 0.5) * depth * 0.55, period: 3.7, phase: 0.35 },
    { x: (hash01(seed, 7) - 0.5) * width * 0.55, z: (hash01(seed, 11) - 0.5) * depth * 0.55, period: 5.3, phase: 1.9 },
    { x: (hash01(seed, 13) - 0.5) * width * 0.55, z: (hash01(seed, 17) - 0.5) * depth * 0.55, period: 7.1, phase: 4.1 },
  ];

  const maxDisp = Math.min(0.014, thickness * 0.28);
  const _gustOut = makeGustScratch();
  const _anchorPos = [0, 0, 0];
  let lastKey = '';
  let lastPhysical = null;
  const _authoredOmega = [2.15, 2.85, 3.7];
  const _physicalOmega = [[7.4, 3.1], [4.8, 8.6], [11.2, 9.4]].map(([a, b]) => waveOmega(Math.hypot(a, b), thickness));

  function setTime(t, optsOrWind = {}) {
    const isObj = optsOrWind !== null && typeof optsOrWind === 'object';
    const wind = Math.max(
      0,
      isObj
        ? Number.isFinite(optsOrWind.wind)
          ? optsOrWind.wind
          : 1
        : Number.isFinite(optsOrWind)
          ? optsOrWind
          : 1,
    );
    const dropTimes = isObj && Array.isArray(optsOrWind.dropTimes) ? optsOrWind.dropTimes : null;
    const key = `${t}|${wind}|${dropTimes ? dropTimes.map((d) => (typeof d === 'object' && d ? `${d.t},${d.x},${d.z}` : d)).join(',') : 'auto'}`;
    const physical = (isObj ? optsOrWind.physical : undefined) ?? Boolean(opts.physical);
    if (key === lastKey && physical === lastPhysical) return;
    lastKey = key;
    lastPhysical = physical;
    const om = physical ? _physicalOmega : _authoredOmega;

    _anchorPos[0] = g.position.x;
    _anchorPos[1] = g.position.y;
    _anchorPos[2] = g.position.z;
    evalWindGust(_anchorPos, t, { maxHeight: 1, localPos: [0, 1, 0], seed }, _gustOut);
    const breezeEnv = wind * (0.55 + 0.45 * _gustOut.gustEnvelope);

    // Pre-collect active concentric ripple pulses (either caller-supplied dropTimes or calm auto drips)
    const activePulses = [];
    if (dropTimes) {
      for (let i = 0; i < dropTimes.length; i++) {
        const entry = dropTimes[i];
        const t0 = typeof entry === 'object' && entry !== null ? entry.t ?? 0 : Number(entry);
        if (!Number.isFinite(t0)) continue;
        const dt = t - t0;
        if (dt <= 0 || dt > 6.0) continue;
        const dx =
          typeof entry === 'object' && entry !== null && Number.isFinite(entry.x)
            ? entry.x
            : (hash01(seed + i * 19, 31) - 0.5) * width * 0.56;
        const dz =
          typeof entry === 'object' && entry !== null && Number.isFinite(entry.z)
            ? entry.z
            : (hash01(seed + i * 23, 37) - 0.5) * depth * 0.56;
        const amp =
          typeof entry === 'object' && entry !== null && Number.isFinite(entry.amp)
            ? entry.amp
            : 1.0;
        activePulses.push({ dt, dx, dz, amp });
      }
    } else {
      for (let i = 0; i < defaultSites.length; i++) {
        const s = defaultSites[i];
        const dt = (((t + s.phase) % s.period) + s.period) % s.period;
        if (dt > 0 && dt < 4.5) {
          activePulses.push({ dt, dx: s.x, dz: s.z, amp: 0.85 });
        }
      }
    }

    const waveAmp = maxDisp * 0.34 * breezeEnv;
    const rippleMaxAmp = maxDisp * 0.58;
    let dirty = false;

    for (let f = 0; f < sideVerts; f++) {
      const x = baseX[f];
      const z = baseZ[f];
      const damp = edgeDamp[f];

      // 3 non-collinear subtle travelling capillary wave crests
      let h =
        waveAmp *
        (0.52 * sin(x * 7.4 + z * 3.1 - t * om[0]) +
          0.31 * sin(x * -4.8 + z * 8.6 - t * om[1] + 1.1) +
          0.17 * sin(x * 11.2 - z * 9.4 - t * om[2] + 2.4));

      // Dispersive concentric ripple rings from each active droplet
      for (let p = 0; p < activePulses.length; p++) {
        const pu = activePulses[p];
        const r = Math.hypot(x - pu.dx, z - pu.dz);
        if (physical) {
          h += evalRing(r, pu.dt, { k: 34, depth: thickness, amplitude: rippleMaxAmp * pu.amp });
          continue;
        }
        const front = 0.42 * pu.dt;
        const ringW = 0.085 + 0.055 * pu.dt;
        const delta = r - front;
        const env =
          ease(0, 0.09, pu.dt) *
          Math.exp(-(delta * delta) / (2 * ringW * ringW)) *
          Math.exp(-0.92 * pu.dt) /
          (1 + 2.4 * r);
        h += rippleMaxAmp * pu.amp * env * sin(34.0 * delta);
      }

      const fy = Math.fround(waterTopY + clamp(h * damp, -maxDisp, maxDisp));
      const idxY = f * 3 + 1;
      if (arr[idxY] !== fy) {
        arr[idxY] = fy;
        dirty = true;
      }
    }

    if (dirty) {
      posAttr.needsUpdate = true;
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
    }
  }
  setTime(0, { wind: 1 });

  const outerW = width + rimW * 2;
  const outerD = depth + rimW * 2;
  const topBound = basin ? rimH : waterTopY + maxDisp;
  tagFurniture(g, {
    id: name,
    kind: 'water_basin',
    solids: [solidSpan('basin', -outerW / 2, outerW / 2, 0, topBound, -outerD / 2, outerD / 2)],
    grounded: true,
    corridorExempt: true,
  });

  const surface = K.anchor(g, `${name}.surface`, 0, waterTopY, 0);
  return expose(
    g,
    { setTime },
    { surface },
    { width, depth, thickness, waterTopY, basin, outerWidth: outerW, outerDepth: outerD },
  );
}

// ── 5. Living Flame & Buoyant Curl-Drifting Embers ───────────────────────────

/**
 * Sculpted hearth, bronze brazier, or oil-lamp flame assembly (`kind: 'brazier' | 'hearth' | 'oil_lamp'`)
 * with layered warm amber flame teardrops and rising buoyant curl-drifting ember sparks that
 * emerge smoothly from inside the coal bed and shrink cleanly to zero inside the upper hood
 * before recycling (zero open-air pop).
 */
export function createLivingFlameAndEmbers(K, parent, opts = {}) {
  const kind = opts.kind === 'hearth' || opts.kind === 'oil_lamp' ? opts.kind : 'brazier';
  const scale = clamp(opts.scale ?? 1, 0.45, 2.6);
  const sparkCount = clamp(Math.round(opts.sparkCount ?? (kind === 'oil_lamp' ? 6 : 14)), 2, 28);
  const seed = opts.seed ?? 1;
  const name = uid('LivingFlameAndEmbers', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  const coalMat = K.mat('#2F221C', 0.92, 0.02, { emissive: '#C25B28', emissiveIntensity: 0.42 });
  coalMat.name = 'glowingCoals';
  const coreMat = K.mat('#F2D296', 0.34, 0, { emissive: '#E8B35A', emissiveIntensity: 0.90 });
  coreMat.name = 'flameCore';
  const midMat = m.ember.clone();
  midMat.color.set('#DE8A49');
  midMat.emissive.set('#D97E3B');
  midMat.emissiveIntensity = 0.76;
  midMat.transparent = true;
  midMat.opacity = 0.86;
  midMat.depthWrite = false;
  midMat.name = 'flameMid';
  const haloMat = K.mat('#B6572A', 0.46, 0, {
    emissive: '#C4642E',
    emissiveIntensity: 0.48,
    transparent: true,
    opacity: 0.38,
    depthWrite: false,
  });
  haloMat.name = 'flameHalo';
  const sparkMat = K.mat('#EEA458', 0.35, 0, { emissive: '#E28436', emissiveIntensity: 0.88 });
  sparkMat.name = 'emberSpark';

  let bedY = 0.34 * scale;
  let bedRadius = 0.14 * scale;
  let hoodY = opts.hoodHeight ?? (kind === 'oil_lamp' ? 0.32 * scale : kind === 'hearth' ? 0.86 * scale : 0.94 * scale);
  let flameBaseScale = 1.0;

  if (kind === 'oil_lamp') {
    bedY = 0.115 * scale;
    bedRadius = 0.016 * scale;
    flameBaseScale = 0.34;

    // Grounded antique brass oil lamp with scroll handle and slender chimney hood collar.
    K.lathe(
      g,
      m.brass,
      [
        [0, 0],
        [0.056 * scale, 0],
        [0.058 * scale, 0.010 * scale],
        [0.032 * scale, 0.022 * scale],
        [0.024 * scale, 0.042 * scale],
        [0.068 * scale, 0.068 * scale],
        [0.064 * scale, 0.092 * scale],
        [0.024 * scale, 0.106 * scale],
        [0.018 * scale, 0.114 * scale],
        [0, 0.114 * scale],
      ],
      0,
      0,
      0,
      24,
    ).name = `${name}.lampBody`;
    K.cylOn(g, m.ink2, 0, 0.112 * scale, 0, 0.004 * scale, 0.010 * scale, 8).name = `${name}.wick`;
    K.pipe(
      g,
      m.brass,
      [
        [-0.058 * scale, 0.080 * scale, 0],
        [-0.095 * scale, 0.094 * scale, 0],
        [-0.092 * scale, 0.052 * scale, 0],
        [-0.046 * scale, 0.036 * scale, 0],
      ],
      0.0045 * scale,
      7,
      false,
      14,
    ).name = `${name}.handle`;

    // Open-sided brass frame supporting a warm smoke-baffle hood above the lamp flame.
    for (const sx of [-1, 1]) {
      K.rod(g, m.brass, [sx * 0.046 * scale, 0.095 * scale, 0], [sx * 0.036 * scale, hoodY, 0], 0.003 * scale, 6).name = `${name}.stay`;
    }
    K.lathe(
      g,
      m.bronzeDark,
      [
        [0, hoodY],
        [0.052 * scale, hoodY],
        [0.046 * scale, hoodY + 0.018 * scale],
        [0.018 * scale, hoodY + 0.034 * scale],
        [0, hoodY + 0.036 * scale],
      ],
      0,
      0,
      0,
      20,
    ).name = `${name}.hoodCap`;
  } else if (kind === 'hearth') {
    bedY = 0.12 * scale;
    bedRadius = 0.22 * scale;
    flameBaseScale = 1.12;

    // Grounded cast-iron hearth firebox tray, iron grate bars, crossed timber logs, and bronze hood canopy.
    K.boxOn(g, m.castIron, 0, 0, 0, 0.72 * scale, 0.04 * scale, 0.44 * scale).name = `${name}.hearthBase`;
    for (let i = -3; i <= 3; i++) {
      K.boxOn(g, m.castIron, i * 0.088 * scale, 0.04 * scale, 0, 0.022 * scale, 0.055 * scale, 0.34 * scale).name = `${name}.grateBar.${i + 3}`;
    }
    K.boxOn(g, m.castIron, 0, 0.04 * scale, -0.17 * scale, 0.66 * scale, 0.075 * scale, 0.024 * scale).name = `${name}.grateBack`;
    K.boxOn(g, m.castIron, 0, 0.04 * scale, 0.17 * scale, 0.66 * scale, 0.075 * scale, 0.024 * scale).name = `${name}.grateFront`;

    // Crossed charred timber logs
    const logA = createTaperedTubeGeo(K, [[-0.24 * scale, 0.11 * scale, -0.05 * scale], [0, 0.135 * scale, 0.01 * scale], [0.24 * scale, 0.11 * scale, 0.06 * scale]], [0.042 * scale, 0.034 * scale], 8, 8);
    const logB = createTaperedTubeGeo(K, [[-0.18 * scale, 0.15 * scale, 0.08 * scale], [0.02 * scale, 0.175 * scale, -0.01 * scale], [0.21 * scale, 0.12 * scale, -0.09 * scale]], [0.036 * scale, 0.030 * scale], 8, 8);
    K.solid(K.mesh(g, logA, m.bark)).name = `${name}.logA`;
    K.solid(K.mesh(g, logB, m.bark)).name = `${name}.logB`;

    // Twin cast-iron side cheeks carrying the architectural smoke hood so embers vanish inside the hood.
    for (const sx of [-1, 1]) {
      K.boxOn(g, m.castIron, sx * 0.34 * scale, 0.04 * scale, -0.16 * scale, 0.036 * scale, hoodY - 0.04 * scale, 0.048 * scale).name = `${name}.hoodPost`;
    }
    const smokeHood = K.lathe(
      g,
      m.bronzeDark,
      [
        [0, hoodY],
        [0.44 * scale, hoodY],
        [0.42 * scale, hoodY + 0.05 * scale],
        [0.24 * scale, hoodY + 0.20 * scale],
        [0.16 * scale, hoodY + 0.24 * scale],
        [0, hoodY + 0.24 * scale],
      ],
      0,
      0,
      0,
      4,
    );
    smokeHood.rotation.y = pi / 4;
    smokeHood.name = `${name}.smokeHood`;
  } else {
    // 'brazier': grounded tripod bronze bowl + coal mound + suspended bronze hood canopy ring.
    bedY = 0.34 * scale;
    bedRadius = 0.15 * scale;
    flameBaseScale = 0.92;

    K.lathe(
      g,
      m.bronzeDark,
      [
        [0, 0],
        [0.155 * scale, 0],
        [0.16 * scale, 0.018 * scale],
        [0.09 * scale, 0.045 * scale],
        [0.042 * scale, 0.12 * scale],
        [0.048 * scale, 0.24 * scale],
        [0, 0.245 * scale],
      ],
      0,
      0,
      0,
      20,
    ).name = `${name}.pedestal`;

    K.turnHollow(
      g,
      m.bronzeDark,
      [
        [0, 0.22 * scale],
        [0.08 * scale, 0.22 * scale],
        [0.18 * scale, 0.28 * scale],
        [0.215 * scale, 0.36 * scale],
        [0.225 * scale, 0.385 * scale],
      ],
      [
        [0.195 * scale, 0.385 * scale],
        [0.185 * scale, 0.355 * scale],
        [0.135 * scale, 0.295 * scale],
        [0, 0.285 * scale],
      ],
      0,
      0,
      0,
      24,
    ).name = `${name}.bowl`;

    for (let i = 0; i < 3; i++) {
      const a = (i * tau) / 3 + 0.5;
      K.rod(
        g,
        m.bronzeDark,
        [cos(a) * 0.205 * scale, 0.37 * scale, sin(a) * 0.205 * scale],
        [cos(a) * 0.165 * scale, hoodY, sin(a) * 0.165 * scale],
        0.006 * scale,
        6,
      ).name = `${name}.hoodRod.${i}`;
    }
    K.lathe(
      g,
      m.bronzeDark,
      [
        [0, hoodY],
        [0.22 * scale, hoodY],
        [0.20 * scale, hoodY + 0.045 * scale],
        [0.08 * scale, hoodY + 0.13 * scale],
        [0.025 * scale, hoodY + 0.16 * scale],
        [0, hoodY + 0.165 * scale],
      ],
      0,
      0,
      0,
      20,
    ).name = `${name}.hood`;
  }

  // Sculpted glowing coal bed (for brazier & hearth)
  if (kind !== 'oil_lamp') {
    K.lathe(
      g,
      coalMat,
      [
        [0, bedY - 0.03 * scale],
        [bedRadius * 1.05, bedY - 0.03 * scale],
        [bedRadius * 0.88, bedY + 0.006 * scale],
        [bedRadius * 0.44, bedY + 0.024 * scale],
        [0, bedY + 0.030 * scale],
      ],
      0,
      0,
      0,
      16,
    ).name = `${name}.coalBed`;
    for (let c = 0; c < 7; c++) {
      const ca = c * 2.39996;
      const cr = bedRadius * (0.22 + 0.56 * hash01(seed, 5 + c));
      K.egg(
        g,
        c % 2 ? coalMat : m.castIron,
        cos(ca) * cr,
        bedY + 0.012 * scale,
        sin(ca) * cr,
        0.026 * scale,
        0.016 * scale,
        0.022 * scale,
        8,
      ).name = `${name}.coal.${c}`;
    }
  }

  // Layered sculptural flame assembly (inner core + mid amber tongue + outer halo + secondary licks)
  const flameGroup = K.dynamic(g, `${name}.flameGroup`, 0, bedY + 0.008 * scale, 0);
  const fH = 0.24 * scale * flameBaseScale;
  const fR = 0.056 * scale * flameBaseScale;

  const corePivot = K.dynamic(flameGroup, `${name}.corePivot`, 0, 0, 0);
  markAnimatedMesh(createTeardropMesh(K, corePivot, coreMat, fR * 0.52, fH * 0.62, fR * 0.52, 14), { noCollide: true, noShadow: true }).name = `${name}.flameCore`;

  const midPivot = K.dynamic(flameGroup, `${name}.midPivot`, 0, 0, 0);
  markAnimatedMesh(createTeardropMesh(K, midPivot, midMat, fR * 0.84, fH * 0.92, fR * 0.80, 16), { noCollide: true, noShadow: true }).name = `${name}.flameMid`;

  const haloPivot = K.dynamic(flameGroup, `${name}.haloPivot`, 0, -0.004 * scale, 0);
  markAnimatedMesh(createTeardropMesh(K, haloPivot, haloMat, fR * 1.14, fH * 1.12, fR * 1.10, 14), { noCollide: true, noShadow: true }).name = `${name}.flameHalo`;

  const licks = [];
  const lickCount = kind === 'oil_lamp' ? 0 : 3;
  for (let i = 0; i < lickCount; i++) {
    const a = (i * tau) / lickCount + 0.45;
    const lr = bedRadius * 0.42;
    const lp = K.dynamic(flameGroup, `${name}.lick.${i}`, cos(a) * lr, 0, sin(a) * lr);
    markAnimatedMesh(
      createTeardropMesh(K, lp, i % 2 ? midMat : haloMat, fR * 0.54, fH * 0.68, fR * 0.50, 12),
      { noCollide: true, noShadow: true },
    ).name = `${name}.lickBody.${i}`;
    licks.push({ node: lp, phase: i * 2.17 + seed * 0.7, angle: a });
  }

  // Rising buoyant curl-drifting ember sparks emerging from coal bed and shrinking to 0 inside hood.
  const sparksGroup = K.dynamic(g, `${name}.sparks`, 0, 0, 0);
  const sparkGeo = new T.SphereGeometry(0.0055 * scale, 8, 6);
  K.ensureOutward(sparkGeo);
  const sparks = [];
  const riseSpan = Math.max(0.14 * scale, hoodY - bedY + 0.012 * scale);

  for (let i = 0; i < sparkCount; i++) {
    const a = i * 2.39996 + hash01(seed, 41 + i) * 0.6;
    const r = bedRadius * 0.62 * Math.sqrt(hash01(seed, 61 + i));
    const mesh = markAnimatedMesh(K.mesh(sparksGroup, sparkGeo, sparkMat), {
      noCollide: true,
      noShadow: true,
    });
    mesh.name = `${name}.spark.${i}`;
    sparks.push({
      node: mesh,
      x0: cos(a) * r,
      z0: sin(a) * r,
      period: 1.55 + 1.35 * hash01(seed, 83 + i),
      phase: hash01(seed, 97 + i),
      baseScale: (0.65 + 0.65 * hash01(seed, 113 + i)) * (kind === 'oil_lamp' ? 0.52 : 1.0),
      curlSeed: seed * 37 + i * 23,
    });
  }

  const _steamOut = makeSteamScratch();
  const _sparkOrigin = [0, 0, 0];

  function setTime(t, intensity = 1) {
    const u = clamp(Number.isFinite(intensity) ? intensity : 1, 0, 2);
    const active = u > 0.01;

    // Harmonic multi-frequency candle/hearth flicker (irrational ratios, zero looping stiffness)
    const f1 = sin(tau * 1.93 * t + seed * 0.7);
    const f2 = sin(tau * 4.37 * t + seed * 1.9 + 1.2);
    const f3 = sin(tau * 7.81 * t + seed * 3.1 + 0.5);
    const swayX = (0.055 * f1 + 0.032 * f2) * u;
    const swayZ = (0.048 * cos(tau * 1.61 * t + seed) + 0.025 * f3) * u;
    const stretchY = 1 + (0.075 * f1 + 0.045 * f2 + 0.025 * f3) * Math.min(1.2, u);
    const radiusPulse = 1 - 0.035 * f2;

    const visFlame = u > 0.02;
    const sFloor = Math.max(MIN_SCALE, u);
    corePivot.visible = visFlame;
    midPivot.visible = visFlame;
    haloPivot.visible = visFlame;

    corePivot.scale.set(Math.max(MIN_SCALE, sFloor * radiusPulse), Math.max(MIN_SCALE, sFloor * (0.94 + 0.06 * stretchY)), Math.max(MIN_SCALE, sFloor * radiusPulse));
    corePivot.rotation.set(swayX * 0.55, 0, swayZ * 0.55);

    midPivot.scale.set(Math.max(MIN_SCALE, sFloor * radiusPulse), Math.max(MIN_SCALE, sFloor * stretchY), Math.max(MIN_SCALE, sFloor * radiusPulse));
    midPivot.rotation.set(swayX, 0.25 * f1, swayZ);

    haloPivot.scale.set(Math.max(MIN_SCALE, sFloor * (1 + 0.04 * f1)), Math.max(MIN_SCALE, sFloor * (stretchY * 1.03)), Math.max(MIN_SCALE, sFloor * (1 + 0.04 * f1)));
    haloPivot.rotation.set(swayX * 1.25, -0.2 * f2, swayZ * 1.25);

    for (let i = 0; i < licks.length; i++) {
      const lk = licks[i];
      const w = sin(tau * 2.71 * t + lk.phase) + 0.5 * sin(tau * 6.13 * t + lk.phase * 1.7);
      lk.node.visible = visFlame;
      lk.node.scale.set(
        Math.max(MIN_SCALE, sFloor * (0.88 + 0.14 * w)),
        Math.max(MIN_SCALE, sFloor * (0.84 + 0.24 * w)),
        Math.max(MIN_SCALE, sFloor * (0.88 + 0.14 * w)),
      );
      lk.node.rotation.set(swayX * 0.9 + 0.08 * sin(lk.angle) * w, 0, swayZ * 0.9 - 0.08 * cos(lk.angle) * w);
    }

    // Restrained emissive glow modulation
    coalMat.emissiveIntensity = 0.12 + 0.34 * u * (0.92 + 0.08 * f1);
    coreMat.emissiveIntensity = 0.90 * Math.min(1.05, u);
    midMat.emissiveIntensity = 0.76 * Math.min(1.05, u);
    haloMat.emissiveIntensity = 0.48 * Math.min(1.05, u);

    // Buoyant curl-drifting sparks: emerge cleanly from inside coal bed, shrink smoothly to 0 inside hood.
    const hoodSpan = Math.max(0.08 * scale, hoodY - bedY);
    for (let i = 0; i < sparks.length; i++) {
      const sp = sparks[i];
      const age = (((t / sp.period + sp.phase) % 1) + 1) % 1;
      const inEnv = glide(0.0, 0.14, age);
      const outEnv = 1 - glide(0.72, 0.98, age);

      _sparkOrigin[0] = sp.x0;
      _sparkOrigin[1] = bedY - 0.004 * scale;
      _sparkOrigin[2] = sp.z0;
      evalCurlSteam(
        _sparkOrigin,
        t,
        {
          age,
          plumeHeight: riseSpan,
          buoyancySpeed: 0.24 * scale,
          amplitude: (kind === 'oil_lamp' ? 0.018 : 0.055) * scale,
          frequency: 4.2,
          octaves: 2,
          seed: sp.curlSeed,
          solidSurfaceY: bedY - 0.02 * scale,
        },
        _steamOut,
      );

      // Gently taper radial drift inward & damp vertical curl near hood mouth so sparks vanish cleanly inside hood.
      const hoodConverge = 1 - 0.38 * glide(0.62, 1.0, age);
      const dampY = 1 - glide(0.55, 0.92, age);
      const basePy = bedY - 0.004 * scale + riseSpan * age;
      const px = (sp.x0 + _steamOut.displacement[0]) * hoodConverge;
      const py = clamp(basePy + _steamOut.displacement[1] * dampY, bedY - 0.006 * scale, hoodY + 0.012 * scale);
      const pz = (sp.z0 + _steamOut.displacement[2]) * hoodConverge;

      const heightFrac = clamp((py - bedY) / hoodSpan, 0, 1.05);
      const hoodEnv = 1 - glide(0.82, 1.0, heightFrac);
      const env = active ? inEnv * outEnv * hoodEnv * Math.min(1.2, u) : 0;

      sp.node.position.set(px, py, pz);
      const sc = sp.baseScale * env;
      sp.node.scale.setScalar(Math.max(MIN_SCALE, sc));
      sp.node.visible = sc > 0.015;
    }
  }
  setTime(0, 1);

  /** Light output matching the authored flame motion of `setTime(t)`. */
  function lightGain(t) {
    return (
      1 +
      0.8 *
        (0.075 * sin(tau * 1.93 * t + seed * 0.7) +
          0.045 * sin(tau * 4.37 * t + seed * 1.9 + 1.2) +
          0.025 * sin(tau * 7.81 * t + seed * 3.1 + 0.5))
    );
  }

  /**
   * Shapes the flame from an `evalFlicker` state, so mesh and light share one clock and the
   * puffing rate follows the burner size. The emitter descriptor's `drive` hook; call after
   * `setTime`, which still moves the sparks.
   */
  function burn(f, level = 1, glow = null) {
    const u = clamp(level, 0, 2);
    const lit = u > 0.02;
    const s = Math.max(MIN_SCALE, u);
    corePivot.visible = lit;
    midPivot.visible = lit;
    haloPivot.visible = lit;
    corePivot.scale.set(s * f.width, s * (0.4 + 0.6 * f.height), s * f.width);
    corePivot.rotation.set(0.55 * f.leanX, 0, 0.55 * f.leanZ);
    midPivot.scale.set(s * f.width, s * f.height, s * f.width);
    midPivot.rotation.set(f.leanX, 0, f.leanZ);
    haloPivot.scale.set(s * (2 - f.width), s * f.height * 1.03, s * (2 - f.width));
    haloPivot.rotation.set(1.25 * f.leanX, 0, 1.25 * f.leanZ);
    for (let i = 0; i < licks.length; i++) {
      const w = 0.72 + 0.28 * sin(licks[i].phase + 2.4 * f.puff);
      licks[i].node.visible = lit;
      licks[i].node.scale.set(s * f.width * w, s * f.height * w, s * f.width * w);
      licks[i].node.rotation.set(f.leanX, 0, f.leanZ);
    }
    coalMat.emissiveIntensity = 0.12 + 0.34 * u * f.gain;
    if (glow) {
      // Hot core, orange body, thin outer mantle.
      paintGlow(coreMat, glow, f.gain * Math.min(1, u), 0.45);
      paintGlow(midMat, glow, 0.72 * f.gain * Math.min(1, u), 0.1);
      paintGlow(haloMat, glow, 0.5 * f.gain * Math.min(1, u));
      paintGlow(sparkMat, glow, Math.min(1, u));
    }
  }

  tagProp(g, { id: name, key: Boolean(opts.key), dynamic: true });
  const light = K.anchor(g, `${name}.light`, 0, bedY + fH * 0.65, 0);
  const coalBed = K.anchor(g, `${name}.coalBedAnchor`, 0, bedY, 0);
  const hood = K.anchor(g, `${name}.hoodAnchor`, 0, hoodY, 0);

  const look = {
    color: '#E29754',
    intensity: kind === 'oil_lamp' ? 1.15 : kind === 'hearth' ? 2.4 : 1.85,
    distance: kind === 'oil_lamp' ? 2.4 : 4.2,
    decay: 1.6,
  };
  const source = kind === 'oil_lamp' ? 'olive_oil_lamp' : kind;
  const spec = LIGHT_SOURCES[source];
  // Burner diameter and flux scale with the built size of the fire.
  tagEmitter(g, {
    source,
    anchor: light,
    lumens: kind === 'oil_lamp' ? spec.lumens.value : spec.lumens.value * scale * scale,
    size: [spec.size[0] * scale, spec.size[1] * scale],
    flicker: { diameter: spec.flicker.diameter * scale },
    look,
    drive: burn,
  });

  return expose(
    g,
    { setTime, lightGain },
    { light, flame: flameGroup, coalBed, hood },
    { kind, scale, sparkCount, bedY, hoodY, burnerDiameter: spec.flicker.diameter * scale, light: look },
  );
}

// ── 6. Bounded Volumetric Sunbeam & Curl-Drifting Dust Motes ─────────────────

/**
 * Bounded volumetric sunbeam shaft containing slow curl-drifting organic dust motes
 * (`evalCurlSteam`) that fade and scale smoothly to zero at both upper and lower shaft
 * boundaries (zero abrupt boundary pop) via `api.setTime(t)`.
 */
export function createSunbeamDustMotes(K, parent, opts = {}) {
  const length = clamp(opts.length ?? 3.2, 0.6, 10.0);
  const topRadius = clamp(opts.topRadius ?? 0.26, 0.05, 2.5);
  const bottomRadius = clamp(opts.bottomRadius ?? 0.56, 0.08, 3.5);
  const tiltX = opts.tiltX ?? 0.36;
  const tiltZ = opts.tiltZ ?? -0.22;
  const moteCount = clamp(Math.round(opts.moteCount ?? 32), 6, 96);
  const baseOpacity = clamp(opts.opacity ?? 0.052, 0.01, 0.25);
  const showShaft = Boolean(opts.showShaft ?? false);
  const seed = opts.seed ?? 1;
  const name = uid('SunbeamDustMotes', opts.name);
  const g = seat(K.anchor(parent, name), opts);

  const beamGroup = K.dynamic(g, `${name}.beam`, 0, 0, 0);
  beamGroup.rotation.set(tiltX, 0, tiltZ);

  const shaftMat = K.mat('#E6DEC8', 1.0, 0, {
    emissive: '#DFD4B8',
    emissiveIntensity: 0.22,
    transparent: true,
    opacity: baseOpacity,
    depthWrite: false,
  });
  shaftMat.name = 'sunbeamShaft';

  const coreMat = K.mat('#EDE5CF', 1.0, 0, {
    emissive: '#E5DAC0',
    emissiveIntensity: 0.28,
    transparent: true,
    opacity: baseOpacity * 0.62,
    depthWrite: false,
  });
  coreMat.name = 'sunbeamCore';

  const moteMat = K.mat('#EAE2CE', 0.65, 0, {
    emissive: '#DDD0B0',
    emissiveIntensity: 0.48,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
  });
  moteMat.name = 'sunbeamDustMote';

  // Watertight closed tapered frustums (THREE.CylinderGeometry caps both ends cleanly).
  const outerShaft = markAnimatedMesh(
    K.cyl(beamGroup, shaftMat, 0, 0, 0, bottomRadius, length, 24, topRadius),
    { atmospheric: true },
  );
  outerShaft.name = `${name}.outerShaft`;

  const innerShaft = markAnimatedMesh(
    K.cyl(beamGroup, coreMat, 0, 0, 0, bottomRadius * 0.58, length * 0.96, 20, topRadius * 0.58),
    { atmospheric: true },
  );
  innerShaft.name = `${name}.innerShaft`;

  const moteGeo = new T.SphereGeometry(0.0042, 8, 6);
  K.ensureOutward(moteGeo);

  const motes = [];
  for (let i = 0; i < moteCount; i++) {
    const mesh = markAnimatedMesh(K.mesh(beamGroup, moteGeo, moteMat), { atmospheric: true });
    mesh.name = `${name}.mote.${i}`;
    const az = i * 2.39996 + hash01(seed, 5 + i) * 0.8;
    const radFrac = Math.sqrt(hash01(seed, 23 + i)) * 0.74;
    motes.push({
      node: mesh,
      u0: hash01(seed, 41 + i),
      driftRate: (hash01(seed, 59 + i) > 0.35 ? -1 : 1) * (0.016 + 0.022 * hash01(seed, 71 + i)),
      az,
      radFrac,
      baseScale: 0.55 + 0.85 * hash01(seed, 89 + i),
      twinkleFreq: 0.28 + 0.42 * hash01(seed, 103 + i),
      twinklePhase: hash01(seed, 127 + i) * tau,
      curlSeed: seed * 53 + i * 31,
    });
  }

  const _steamOut = makeSteamScratch();
  const _motePos = [0, 0, 0];

  function setTime(t, opacity = 1) {
    const op = clamp(Number.isFinite(opacity) ? opacity : 1, 0, 2);
    shaftMat.opacity = baseOpacity * op;
    coreMat.opacity = baseOpacity * 0.62 * op;
    const beamActive = showShaft && op > 0.01;
    outerShaft.visible = beamActive;
    innerShaft.visible = beamActive;

    for (let i = 0; i < motes.length; i++) {
      const mt = motes[i];
      // Smooth cyclic axial coordinate u in [0, 1] (0 = bottom bound, 1 = top bound)
      const u = (((mt.u0 + mt.driftRate * t) % 1) + 1) % 1;
      const yBase = lerp(-length * 0.5, length * 0.5, u);
      const rBound = lerp(bottomRadius, topRadius, u);
      const xBase = cos(mt.az) * rBound * mt.radFrac;
      const zBase = sin(mt.az) * rBound * mt.radFrac;

      _motePos[0] = xBase;
      _motePos[1] = yBase;
      _motePos[2] = zBase;
      evalCurlSteam(
        _motePos,
        t,
        {
          buoyancySpeed: 0.035,
          frequency: 1.55,
          octaves: 2,
          amplitude: Math.min(rBound * 0.38, 0.14),
          seed: mt.curlSeed,
        },
        _steamOut,
      );

      // Softly bound radial excursion inside the frustum wall and keep Y strictly within shaft bounds
      const rawX = xBase + _steamOut.displacement[0];
      const rawZ = zBase + _steamOut.displacement[2];
      const rawR = Math.hypot(rawX, rawZ);
      const maxR = rBound * 0.94;
      const softR = maxR > 1e-5 ? maxR * Math.tanh(rawR / maxR) : 0;
      const rScale = rawR > 1e-6 ? softR / rawR : 1;
      const px = rawX * rScale;
      const pz = rawZ * rScale;
      const py = clamp(yBase + _steamOut.displacement[1] * 0.35, -length * 0.495, length * 0.495);

      const uActual = clamp((py + length * 0.5) / length, 0, 1);
      // Smooth axial fade to 0 at both upper and lower beam ends + smooth radial edge attenuation
      const axialEnv = glide(0.0, 0.16, uActual) * (1 - glide(0.84, 1.0, uActual));
      const radialEnv = 1 - glide(0.70, 0.95, softR / Math.max(1e-4, rBound));
      const twinkle = 0.72 + 0.28 * sin(tau * mt.twinkleFreq * t + mt.twinklePhase);
      const sc = beamActive ? mt.baseScale * axialEnv * radialEnv * twinkle * Math.min(1.25, op) : 0;

      mt.node.position.set(px, py, pz);
      mt.node.scale.setScalar(Math.max(MIN_SCALE, sc));
      mt.node.visible = sc > 0.015;
    }
  }
  setTime(0, 1);

  const maxR = Math.max(topRadius, bottomRadius);
  tagFurniture(g, {
    id: name,
    kind: 'sunbeam',
    solids: [solidBox('beamVolume', 0, 0, 0, maxR * 2, length, maxR * 2)],
    grounded: false,
    corridorExempt: true,
  });

  const topAnchor = K.anchor(beamGroup, `${name}.top`, 0, length * 0.5, 0);
  const bottomAnchor = K.anchor(beamGroup, `${name}.bottom`, 0, -length * 0.5, 0);
  return expose(
    g,
    { setTime },
    { beam: beamGroup, top: topAnchor, bottom: bottomAnchor },
    { length, topRadius, bottomRadius, moteCount, seed },
  );
}

// ── 7. Double-Walled Closed-Manifold Draped Linen Curtain ────────────────────

/**
 * Double-walled closed-manifold draped linen window curtain / hanging tapestry hung on
 * a turned brass rod with brass rings and continuous harmonic wind-billow vertex deformation
 * (exact Float32 dirty-check + `computeVertexNormals`) via `api.setWind(t, breeze)`.
 *
 * Local `y = 0` sits on the brass rod axis; the curtain hangs downward to `y = -height`.
 */
export function createLinenCurtain(K, parent, opts = {}) {
  const width = clamp(opts.width ?? 1.25, 0.35, 4.0);
  const height = clamp(opts.height ?? 2.15, 0.5, 4.5);
  const thickness = clamp(opts.thickness ?? 0.008, 0.004, 0.024);
  const folds = clamp(Math.round(opts.folds ?? 7), 3, 15);
  const ringCount = clamp(Math.round(opts.rings ?? folds + 2), 4, 21);
  const segsX = clamp(Math.round(opts.segsX ?? 36), 12, 72);
  const segsY = clamp(Math.round(opts.segsY ?? 24), 8, 48);
  const seed = opts.seed ?? 1;
  const name = uid('LinenCurtain', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  // Turned brass curtain rod along X, end finials, and dark-bronze wall brackets.
  const rodLen = width + 0.24;
  const rodMesh = K.cyl(g, m.brass, 0, 0, 0, 0.011, rodLen, 16);
  rodMesh.rotation.z = pi / 2;
  rodMesh.name = `${name}.rod`;

  for (const sx of [-1, 1]) {
    const finial = K.lathe(
      g,
      m.brass,
      [
        [0, 0],
        [0.012, 0],
        [0.018, 0.010],
        [0.022, 0.026],
        [0.016, 0.044],
        [0.007, 0.056],
        [0, 0.062],
      ],
      sx * (rodLen / 2),
      0,
      0,
      14,
    );
    finial.rotation.z = sx > 0 ? -pi / 2 : pi / 2;
    finial.name = `${name}.finial.${sx > 0 ? 'R' : 'L'}`;

    const bx = sx * (width / 2 + 0.06);
    K.rod(g, m.bronzeDark, [bx, 0, 0], [bx, 0, -0.075], 0.007, 8).name = `${name}.bracketArm`;
    const plate = K.cyl(g, m.bronzeDark, bx, 0, -0.08, 0.022, 0.010, 14);
    plate.rotation.x = pi / 2;
    plate.name = `${name}.bracketPlate`;
  }

  // Brass rings & eyelet clips along the rod
  const headerY = -0.028;
  for (let i = 0; i < ringCount; i++) {
    const u = ringCount === 1 ? 0.5 : i / (ringCount - 1);
    const rx = lerp(-width * 0.485, width * 0.485, u);
    const ringMesh = K.ring(g, m.brass, rx, 0, 0, 0.019, 0.0032, 16, 6);
    ringMesh.rotation.set(0, pi / 2, 0);
    ringMesh.name = `${name}.ring.${i}`;
    K.cyl(g, m.brass, rx, headerY * 0.72, 0, 0.0028, 0.016, 8).name = `${name}.clip.${i}`;
  }

  // Double-walled watertight draped linen panel
  const clothMat = m.linen.clone();
  clothMat.color.set(opts.color || '#D0C7B8');
  clothMat.roughness = 0.88;
  clothMat.metalness = 0;
  clothMat.name = 'drapedLinen';

  const { geo, posAttr, cols, rows, sideVerts } = buildClosedGridGeometry(segsX, segsY);
  const clothMesh = markAnimatedMesh(K.mesh(g, geo, clothMat), { dynamicVertices: true });
  clothMesh.name = `${name}.panel`;

  // Preallocated scratch grids for centerline evaluation (zero GC during setWind)
  const midX = new Float32Array(sideVerts);
  const midY = new Float32Array(sideVerts);
  const midZ = new Float32Array(sideVerts);
  const halfT = thickness * 0.5;
  const clothLen = Math.max(0.2, height + headerY);
  const pleatDepth = clamp(width / (folds * 4.8), 0.014, 0.042);

  const _gustOut = makeGustScratch();
  const _anchorPos = [0, 0, 0];
  const _windDir = [0, 0, 1];
  let initialized = false;

  function setWind(t, breeze = 1) {
    const field = breeze?.isWindField ? breeze : null;
    const b = Math.max(0, Number.isFinite(breeze) ? breeze : 1);
    _anchorPos[0] = g.position.x;
    _anchorPos[1] = g.position.y;
    _anchorPos[2] = g.position.z;

    evalWindGust(
      _anchorPos,
      t,
      {
        localPos: [0, height * 0.6, 0],
        maxHeight: height,
        windDir: DEFAULT_WIND_DIR,
        gustPeriod: 7.4,
        trunkFreq: 0.31,
        seed,
        field,
        naturalFreq: 0.45,
        damping: 0.45,
      },
      _gustOut,
    );
    const gust = 0.45 + 0.55 * _gustOut.gustEnvelope;
    // In a wind field the cloth hangs still in calm air and is pushed the way the wind blows.
    const amp = field ? 0.75 * Math.sqrt(_gustOut.gustEnvelope) : b * gust;
    if (field) field.heading(t, _windDir);
    const push = field ? 0.30 * _gustOut.gustEnvelope * (_windDir[0] * sin(g.rotation.y) + _windDir[2] * cos(g.rotation.y)) : 0;

    // 1. Evaluate smooth centerline cloth surface P(u, v)
    for (let iv = 0; iv <= segsY; iv++) {
      const v = iv / segsY;
      const pin = Math.pow(v, 1.55); // Strictly 0 at the top brass rings (v = 0)
      const belly = sin(pi * clamp(v * 0.88, 0, 1)) * 0.65 + v * 0.45;
      const pleatEnv = lerp(0.88, 1.18, v);

      for (let iu = 0; iu <= segsX; iu++) {
        const u = iu / segsX;
        const idx = iv * cols + iu;

        // Resting vertical pleat drapery
        const xRest = lerp(-width / 2, width / 2, u);
        const pleatPhase = folds * pi * u;
        const zPleat = pleatDepth * pleatEnv * cos(pleatPhase);
        const xPleat = -pleatDepth * 0.22 * sin(pleatPhase) * (0.4 + 0.6 * v);

        // Continuous multi-harmonic travelling wind billow (irrational ratios)
        const sailWave =
          (0.115 * belly * sin(t * 1.38 - v * 2.1 + u * 1.45 + seed * 0.7) +
            0.052 * pin * sin(t * 2.63 - v * 4.4 + u * 3.7 + seed * 1.3) +
            0.018 * pin * sin(t * 5.17 - v * 7.2 - u * 5.9 + seed * 2.1)) *
          amp;
        const billowZ = 0.068 * amp * pin * (0.65 + 0.35 * sin(t * 0.89 + seed)) + sailWave + push * pin;
        const swayX =
          (0.048 * pin * sin(t * 1.12 - v * 1.8 + seed * 0.9) +
            0.018 * pin * cos(t * 2.91 - v * 3.8 + u * 2.6)) *
          amp;

        // Subtle arc foreshortening so billowing hem rises naturally rather than stretching
        const hemLift = Math.min(clothLen * 0.08, (billowZ * billowZ + swayX * swayX) / (2.2 * clothLen));
        const scallop = -0.008 * v * (0.5 - 0.5 * cos(pleatPhase));

        midX[idx] = xRest + xPleat + swayX;
        midY[idx] = headerY - v * clothLen + hemLift + scallop;
        midZ[idx] = zPleat + billowZ;
      }
    }

    // 2. Offset front/back walls along smooth cloth normal with exact Float32 dirty-check
    const arr = posAttr.array;
    let dirty = !initialized;

    for (let iv = 0; iv <= segsY; iv++) {
      const iv0 = iv > 0 ? iv - 1 : 0;
      const iv1 = iv < segsY ? iv + 1 : segsY;
      for (let iu = 0; iu <= segsX; iu++) {
        const iu0 = iu > 0 ? iu - 1 : 0;
        const iu1 = iu < segsX ? iu + 1 : segsX;
        const f = iv * cols + iu;
        const bIdx = sideVerts + f;

        const iL = iv * cols + iu0;
        const iR = iv * cols + iu1;
        const iU = iv0 * cols + iu;
        const iD = iv1 * cols + iu;

        const ux = midX[iR] - midX[iL];
        const uy = midY[iR] - midY[iL];
        const uz = midZ[iR] - midZ[iL];
        const vx = midX[iD] - midX[iU];
        const vy = midY[iD] - midY[iU];
        const vz = midZ[iD] - midZ[iU];

        // Outward front normal = dP/dv x dP/du (points toward +Z)
        let nx = vy * uz - vz * uy;
        let ny = vz * ux - vx * uz;
        let nz = vx * uy - vy * ux;
        const nLen = Math.hypot(nx, ny, nz);
        if (nLen > 1e-8) {
          nx /= nLen;
          ny /= nLen;
          nz /= nLen;
        } else {
          nx = 0;
          ny = 0;
          nz = 1;
        }

        const cx = midX[f];
        const cy = midY[f];
        const cz = midZ[f];

        const fx = Math.fround(cx + nx * halfT);
        const fy = Math.fround(cy + ny * halfT);
        const fz = Math.fround(cz + nz * halfT);
        const bx = Math.fround(cx - nx * halfT);
        const by = Math.fround(cy - ny * halfT);
        const bz = Math.fround(cz - nz * halfT);

        const fi = f * 3;
        if (arr[fi] !== fx) { arr[fi] = fx; dirty = true; }
        if (arr[fi + 1] !== fy) { arr[fi + 1] = fy; dirty = true; }
        if (arr[fi + 2] !== fz) { arr[fi + 2] = fz; dirty = true; }

        const bi = bIdx * 3;
        if (arr[bi] !== bx) { arr[bi] = bx; dirty = true; }
        if (arr[bi + 1] !== by) { arr[bi + 1] = by; dirty = true; }
        if (arr[bi + 2] !== bz) { arr[bi + 2] = bz; dirty = true; }
      }
    }

    if (dirty) {
      if (!initialized) {
        K.ensureOutward(geo);
        initialized = true;
      }
      posAttr.needsUpdate = true;
      geo.computeVertexNormals();
      geo.computeBoundingSphere();
    }
  }
  const setTime = (t, breeze = 1) => setWind(t, breeze);
  setWind(0, 1);

  tagFurniture(g, {
    id: name,
    kind: 'curtain',
    solids: [solidSpan('curtain', -rodLen / 2, rodLen / 2, -height, 0.04, -0.09, 0.14)],
    grounded: false,
    corridorExempt: true,
  });

  const rod = K.anchor(g, `${name}.rodAnchor`, 0, 0, 0);
  const hem = K.anchor(g, `${name}.hemAnchor`, 0, -height, 0);
  return expose(
    g,
    { setWind, setTime },
    { rod, hem, panel: clothMesh },
    { width, height, folds, rings: ringCount, rodY: 0, hemY: -height },
  );
}

// ── 8. Twilight Silhouette Flyers (Birds & Moths) ────────────────────────────

/**
 * Sculptural silhouette birds or nocturnal moths (`kind: 'bird' | 'moth'`) with
 * articulated flapping wings, banking roll proportional to flight-path curvature,
 * and smooth figure-8 or orbital flight paths via `api.setTime(t)`.
 */
export function createTwilightFlyers(K, parent, opts = {}) {
  const kind = opts.kind === 'moth' ? 'moth' : 'bird';
  const isMoth = kind === 'moth';
  const count = clamp(Math.round(opts.count ?? (isMoth ? 6 : 5)), 1, 24);
  const orbitRadius = clamp(opts.orbitRadius ?? (isMoth ? 0.55 : 2.1), 0.18, 12.0);
  const height = clamp(opts.height ?? (isMoth ? 1.45 : 2.6), 0.3, 12.0);
  const pathMode = opts.path === 'figure8' || opts.path === 'orbit' ? opts.path : isMoth ? 'orbit' : 'figure8';
  const seed = opts.seed ?? 1;
  const name = uid('TwilightFlyers', opts.name);
  const { m } = K;
  const g = seat(K.anchor(parent, name), opts);

  const bodyMat = isMoth ? K.mat('#473E35', 0.84, 0.04) : K.mat('#3A3835', 0.72, 0.08);
  bodyMat.name = `${kind}Body`;
  const wingMat = isMoth ? K.mat('#9B907E', 0.86, 0.02) : K.mat('#58544E', 0.74, 0.06);
  wingMat.name = `${kind}Wing`;
  const accentMat = isMoth ? K.mat('#6E6152', 0.86, 0.02) : K.mat('#2A2826', 0.68, 0.10);
  accentMat.name = `${kind}Accent`;

  // Shared watertight sculpted geometries per flyer kind
  let innerWingGeoL, innerWingGeoR, outerWingGeoL, outerWingGeoR;
  let hindWingGeoL, hindWingGeoR, tailGeo, antGeoL, antGeoR;

  if (isMoth) {
    // Broad scalloped nocturnal moth forewings & hindwings
    innerWingGeoR = createSculptedBladeGeo(K, {
      length: 0.036,
      width: 0.024,
      thickness: 0.0018,
      arch: 0.003,
      cup: 0.001,
      sweep: -0.006,
      segsL: 4,
      axis: 'x',
      profileFn: (u) => Math.pow(sin(pi * clamp(u * 0.96 + 0.02, 0.04, 0.98)), 0.55),
    });
    innerWingGeoL = innerWingGeoR.clone();
    innerWingGeoL.scale(-1, 1, 1);
    K.ensureOutward(innerWingGeoL);
    innerWingGeoL.computeVertexNormals();

    hindWingGeoR = createSculptedBladeGeo(K, {
      length: 0.024,
      width: 0.017,
      thickness: 0.0015,
      arch: 0.0015,
      cup: 0.0006,
      sweep: -0.012,
      segsL: 4,
      axis: 'x',
      profileFn: (u) => Math.pow(sin(pi * clamp(u * 0.95 + 0.03, 0.04, 0.98)), 0.6),
    });
    hindWingGeoL = hindWingGeoR.clone();
    hindWingGeoL.scale(-1, 1, 1);
    K.ensureOutward(hindWingGeoL);
    hindWingGeoL.computeVertexNormals();

    antGeoR = createTaperedTubeGeo(K, [[0.002, 0.002, 0.011], [0.008, 0.006, 0.018], [0.013, 0.007, 0.024]], [0.0011, 0.0006], 5, 5);
    antGeoL = createTaperedTubeGeo(K, [[-0.002, 0.002, 0.011], [-0.008, 0.006, 0.018], [-0.013, 0.007, 0.024]], [0.0011, 0.0006], 5, 5);
  } else {
    // Graceful architectural swift/dove 2-segment airfoil wings + tail fan
    innerWingGeoR = createSculptedBladeGeo(K, {
      length: 0.145,
      width: 0.068,
      thickness: 0.008,
      arch: 0.010,
      cup: 0.002,
      sweep: -0.022,
      segsL: 5,
      axis: 'x',
      profileFn: (u) => lerp(0.95, 0.72, u),
    });
    innerWingGeoL = innerWingGeoR.clone();
    innerWingGeoL.scale(-1, 1, 1);
    K.ensureOutward(innerWingGeoL);
    innerWingGeoL.computeVertexNormals();

    outerWingGeoR = createSculptedBladeGeo(K, {
      length: 0.135,
      width: 0.052,
      thickness: 0.0052,
      arch: 0.006,
      cup: 0.0012,
      sweep: -0.048,
      segsL: 5,
      axis: 'x',
      profileFn: (u) => Math.max(0.16, 1 - 0.84 * Math.pow(u, 0.9)),
    });
    outerWingGeoL = outerWingGeoR.clone();
    outerWingGeoL.scale(-1, 1, 1);
    K.ensureOutward(outerWingGeoL);
    outerWingGeoL.computeVertexNormals();

    tailGeo = createSculptedBladeGeo(K, {
      length: 0.095,
      width: 0.058,
      thickness: 0.0042,
      arch: -0.004,
      cup: 0.001,
      segsL: 4,
      axis: 'z',
      profileFn: (u) => lerp(0.32, 1.0, u),
    });
  }

  const flyers = [];
  for (let i = 0; i < count; i++) {
    const fScale = 0.86 + 0.28 * hash01(seed, 5 + i);
    const root = K.dynamic(g, `${name}.flyer.${i}`, 0, height, 0);
    root.rotation.order = 'YXZ';
    root.scale.setScalar(fScale);

    let wingL, wingR, outerL = null, outerR = null;

    if (isMoth) {
      // Sculpted moth thorax & abdomen along +Z
      const body = markAnimatedMesh(
        K.lathe(
          root,
          bodyMat,
          [
            [0, -0.016],
            [0.0038, -0.010],
            [0.0052, 0.0],
            [0.0046, 0.009],
            [0.0030, 0.014],
            [0, 0.016],
          ],
          0,
          0,
          0,
          10,
        ),
        { noCollide: true },
      );
      body.rotation.x = pi / 2;
      body.name = `${name}.mothBody.${i}`;

      markAnimatedMesh(K.mesh(root, antGeoR, accentMat), { noCollide: true }).name = `${name}.antR.${i}`;
      markAnimatedMesh(K.mesh(root, antGeoL, accentMat), { noCollide: true }).name = `${name}.antL.${i}`;

      wingR = K.dynamic(root, `${name}.wingR.${i}`, 0.003, 0.002, 0.004);
      markAnimatedMesh(K.mesh(wingR, innerWingGeoR, wingMat), { noCollide: true }).name = `${name}.foreWingR.${i}`;
      markAnimatedMesh(K.mesh(wingR, hindWingGeoR, accentMat, 0, -0.0008, -0.009), { noCollide: true }).name = `${name}.hindWingR.${i}`;

      wingL = K.dynamic(root, `${name}.wingL.${i}`, -0.003, 0.002, 0.004);
      markAnimatedMesh(K.mesh(wingL, innerWingGeoL, wingMat), { noCollide: true }).name = `${name}.foreWingL.${i}`;
      markAnimatedMesh(K.mesh(wingL, hindWingGeoL, accentMat, 0, -0.0008, -0.009), { noCollide: true }).name = `${name}.hindWingL.${i}`;
    } else {
      // Streamlined bird fuselage along +Z
      const body = markAnimatedMesh(
        K.lathe(
          root,
          bodyMat,
          [
            [0, -0.095],
            [0.012, -0.068],
            [0.025, -0.015],
            [0.028, 0.032],
            [0.020, 0.072],
            [0.013, 0.095],
            [0, 0.105],
          ],
          0,
          0,
          0,
          12,
        ),
        { noCollide: true },
      );
      body.rotation.x = pi / 2;
      body.name = `${name}.birdBody.${i}`;

      const beak = markAnimatedMesh(
        K.lathe(
          root,
          accentMat,
          [
            [0, 0],
            [0.006, 0],
            [0.0024, 0.022],
            [0, 0.030],
          ],
          0,
          0.002,
          0.098,
          8,
        ),
        { noCollide: true },
      );
      beak.rotation.x = pi / 2;
      beak.name = `${name}.beak.${i}`;

      const tail = markAnimatedMesh(K.mesh(root, tailGeo, accentMat, 0, 0.002, -0.082), { noCollide: true });
      tail.rotation.y = pi;
      tail.name = `${name}.tail.${i}`;

      // 2-segment articulated wings (shoulder -> wrist)
      wingR = K.dynamic(root, `${name}.wingR.${i}`, 0.018, 0.006, 0.016);
      markAnimatedMesh(K.mesh(wingR, innerWingGeoR, wingMat), { noCollide: true }).name = `${name}.innerWingR.${i}`;
      outerR = K.dynamic(wingR, `${name}.outerWingR.${i}`, 0.142, 0.004, -0.020);
      markAnimatedMesh(K.mesh(outerR, outerWingGeoR, accentMat), { noCollide: true }).name = `${name}.outerWingRMesh.${i}`;

      wingL = K.dynamic(root, `${name}.wingL.${i}`, -0.018, 0.006, 0.016);
      markAnimatedMesh(K.mesh(wingL, innerWingGeoL, wingMat), { noCollide: true }).name = `${name}.innerWingL.${i}`;
      outerL = K.dynamic(wingL, `${name}.outerWingL.${i}`, -0.142, 0.004, -0.020);
      markAnimatedMesh(K.mesh(outerL, outerWingGeoL, accentMat), { noCollide: true }).name = `${name}.outerWingLMesh.${i}`;
    }

    flyers.push({
      root,
      wingL,
      wingR,
      outerL,
      outerR,
      rx: orbitRadius * (0.78 + 0.36 * hash01(seed, 19 + i)),
      rz: orbitRadius * (isMoth ? 0.85 : 0.72) * (0.78 + 0.36 * hash01(seed, 31 + i)),
      baseY: height + (hash01(seed, 43 + i) - 0.5) * (isMoth ? 0.38 : 0.65),
      ampY: (isMoth ? 0.14 : 0.24) * (0.7 + 0.6 * hash01(seed, 53 + i)),
      omega: (isMoth ? 1.45 : 0.48) * (0.84 + 0.32 * hash01(seed, 67 + i)) * (i % 2 === 0 ? 1 : -1),
      phase: (i * tau) / count + hash01(seed, 79 + i) * 0.6,
      rotPath: (hash01(seed, 89 + i) - 0.5) * 0.85,
      flapFreq: isMoth ? 7.8 + 2.4 * hash01(seed, 101 + i) : 2.8 + 0.75 * hash01(seed, 101 + i),
      flapPhase: hash01(seed, 113 + i) * tau,
    });
  }

  function evalPathPoint(fl, time, out) {
    const u = fl.omega * time + fl.phase;
    let lx, lz;
    if (pathMode === 'figure8') {
      // Smooth Lissajous figure-8 lemniscate
      lx = fl.rx * sin(u);
      lz = fl.rz * 0.78 * sin(2 * u);
    } else {
      // Gently modulated organic orbital loop
      const rMod = 1 + 0.12 * sin(2 * u + fl.flapPhase);
      lx = fl.rx * rMod * cos(u);
      lz = fl.rz * rMod * sin(u);
    }
    const cR = cos(fl.rotPath);
    const sR = sin(fl.rotPath);
    out[0] = lx * cR - lz * sR;
    out[1] = fl.baseY + fl.ampY * sin(u * 1.5 + fl.flapPhase) + (isMoth ? 0.035 * sin(u * 4.3 + fl.phase) : 0);
    out[2] = lx * sR + lz * cR;
  }

  const _p0 = [0, 0, 0];
  const _pPrev = [0, 0, 0];
  const _pNext = [0, 0, 0];

  function setTime(t) {
    const dt = 0.008;
    const inv2Dt = 1 / (2 * dt);
    const invDt2 = 1 / (dt * dt);

    for (let i = 0; i < flyers.length; i++) {
      const fl = flyers[i];
      evalPathPoint(fl, t, _p0);
      evalPathPoint(fl, t - dt, _pPrev);
      evalPathPoint(fl, t + dt, _pNext);

      const vx = (_pNext[0] - _pPrev[0]) * inv2Dt;
      const vy = (_pNext[1] - _pPrev[1]) * inv2Dt;
      const vz = (_pNext[2] - _pPrev[2]) * inv2Dt;

      const ax = (_pNext[0] - 2 * _p0[0] + _pPrev[0]) * invDt2;
      const az = (_pNext[2] - 2 * _p0[2] + _pPrev[2]) * invDt2;

      const vHoriz = Math.hypot(vx, vz);
      const yaw = Math.atan2(vx, vz);
      // Local +Z forward: nose up corresponds to negative rotation.x
      const pitch = clamp(-Math.atan2(vy, Math.max(1e-4, vHoriz)), -0.58, 0.58);

      // Signed horizontal curvature kappa = (vz * ax - vx * az) / vHoriz^3
      // Banking roll proportional to curvature (banks cleanly into every turn)
      const denom = Math.max(1e-4, vHoriz * vHoriz * vHoriz);
      const kappa = (vz * ax - vx * az) / denom;
      const bankGain = isMoth ? 0.55 : 1.15;
      const maxBank = isMoth ? 0.48 : 0.72;
      const roll = clamp(-Math.atan((bankGain * vHoriz * vHoriz * kappa) / 3.2), -maxBank, maxBank);

      fl.root.position.set(_p0[0], _p0[1], _p0[2]);
      fl.root.rotation.set(pitch, yaw, roll);

      if (isMoth) {
        const beat = sin(tau * fl.flapFreq * t + fl.flapPhase);
        const flap = 0.14 + 0.68 * beat;
        fl.wingR.rotation.z = flap;
        fl.wingL.rotation.z = -flap;
      } else {
        // Birds modulate wingbeat amplitude with climb rate & graceful intermittent glide cadence
        const glideCadence = 0.55 + 0.45 * sin(t * 0.72 + fl.phase * 1.7);
        const climbBoost = clamp(0.65 + vy * 0.85, 0.18, 1.15);
        const strokeAmp = clamp(0.56 * glideCadence * climbBoost, 0.08, 0.64);
        const phase = tau * fl.flapFreq * t + fl.flapPhase;
        const innerAngle = strokeAmp * sin(phase) + 0.06;
        const outerLag = strokeAmp * 0.68 * sin(phase - 0.62) - 0.08;

        fl.wingR.rotation.z = innerAngle;
        fl.wingL.rotation.z = -innerAngle;
        fl.outerR.rotation.z = outerLag;
        fl.outerL.rotation.z = -outerLag;
      }
    }
  }
  setTime(0);

  tagFurniture(g, {
    id: name,
    kind: 'twilight_flyers',
    solids: [solidBox('flightEnvelope', 0, height, 0, orbitRadius * 2.5, 1.4, orbitRadius * 2.5)],
    grounded: false,
    corridorExempt: true,
  });

  return expose(
    g,
    { setTime },
    { flyers: flyers.map((f) => f.root) },
    { kind, count, orbitRadius, height, path: pathMode, seed },
  );
}

// ── 9. Frozen Organics Catalog Manifest ──────────────────────────────────────

export const ORGANICS_CATALOG = Object.freeze({
  createBotanicalTree,
  createPottedBotanical,
  createReedCluster,
  createWaterRippleSurface,
  createLivingFlameAndEmbers,
  createSunbeamDustMotes,
  createLinenCurtain,
  createTwilightFlyers,
});
