/**
 * NEngine Parametric Railway Track & Infrastructure Library
 *
 * Smooth G2 3D track splines (straight, spiral-eased curve, s_curve, vertical grade,
 * closed loop, and arbitrary 3D natural-cubic-spline waypoints) with exact arc-length
 * parameterization `sampleRailway(track, s)`.
 *
 * Five watertight 2-manifold railway types grounded flush at y = 0 with deterministic
 * procedural DataTextures:
 *   1. ballast_timber           (1.435 m standard gauge, UIC 60 Vignoles rails, 0.60 m sleepers)
 *   2. modern_concrete_catenary (1.435 m electrified, concrete sleepers, upright H-masts,
 *                                straight tensioned span chords, terminal tension weights & 5.20 m wire)
 *   3. street_grooved_tramway   (1.435 m flush granite-sett paving with grooved twin tram rails,
 *                                rail-edge joints, cast-iron drains & worn traction strip)
 *   4. narrow_gauge_industrial  (1.000 m narrow gauge mountain/quarry timber-sleeper track)
 *   5. stone_viaduct            (1.435 m multi-arch ashlar masonry railway viaduct with upright
 *                                piers, wedge voussoir arch rings & hollow pedestrian refuges)
 *
 * Units: 1:1 metres, Y-up, right-handed, forward +Z along track tangent.
 */

import * as T from '../core/three.js';
import { clamp, lerp, hash2, smoothNoise2, pi } from '../core/math.js';
import { tagSurface } from '../validation/spatial_tags.js';
import { defineVariants } from './physical.js';
import { uid, seat, expose } from './common.js';

const GRAVITY = 9.80665;
const MAX_CANT_RAD = (6 * Math.PI) / 180; // Real mainline cant ceiling <= 6 degrees (~150 mm)
const CONTACT_WIRE_ABOVE_RAIL = 5.2; // UIC / EN 50119 standard contact wire height above TOR (5.0-5.5 m)

export const RAILWAY_TYPES = Object.freeze([
  'ballast_timber',
  'modern_concrete_catenary',
  'street_grooved_tramway',
  'narrow_gauge_industrial',
  'stone_viaduct',
]);

export const RAILWAY_SPECS = Object.freeze({
  ballast_timber: Object.freeze({
    id: 'ballast_timber',
    label: 'Ballasted Timber-Sleeper Standard Gauge',
    gauge: 1.435,
    railHeadWidth: 0.072,
    railHeight: 0.172,
    railBaseWidth: 0.150,
    railWebWidth: 0.0165,
    sleeperPitch: 0.60,
    sleeperWidth: 2.60,
    sleeperDepth: 0.26,
    sleeperHeight: 0.16,
    ballastBottomWidth: 4.40,
    ballastTopWidth: 3.16,
    ballastHeight: 0.24,
    railTopY: 0.492,
    electrified: false,
    contactWireAboveRail: null,
    era: [1840, null],
  }),
  modern_concrete_catenary: Object.freeze({
    id: 'modern_concrete_catenary',
    label: 'Modern Concrete-Sleeper Electrified Catenary',
    gauge: 1.435,
    railHeadWidth: 0.072,
    railHeight: 0.172,
    railBaseWidth: 0.150,
    railWebWidth: 0.0165,
    sleeperPitch: 0.60,
    sleeperWidth: 2.52,
    sleeperDepth: 0.28,
    sleeperHeight: 0.20,
    ballastBottomWidth: 4.50,
    ballastTopWidth: 3.24,
    ballastHeight: 0.22,
    railTopY: 0.512,
    electrified: true,
    contactWireAboveRail: CONTACT_WIRE_ABOVE_RAIL,
    mastPitch: 24.0,
    mastOffsetX: 2.68,
    mastHeight: 7.45,
    staggerMax: 0.16,
    era: [1955, null],
  }),
  street_grooved_tramway: Object.freeze({
    id: 'street_grooved_tramway',
    label: 'Flush Granite-Sett Grooved Street Tramway',
    gauge: 1.435,
    railHeadWidth: 0.068,
    railHeight: 0.142,
    railBaseWidth: 0.140,
    railWebWidth: 0.016,
    sleeperPitch: 0.75,
    streetWidth: 4.80,
    streetHeight: 0.140,
    railTopY: 0.142,
    electrified: false,
    contactWireAboveRail: null,
    era: [1885, null],
  }),
  narrow_gauge_industrial: Object.freeze({
    id: 'narrow_gauge_industrial',
    label: 'Narrow-Gauge Industrial & Mountain Railway',
    gauge: 1.000,
    railHeadWidth: 0.056,
    railHeight: 0.125,
    railBaseWidth: 0.105,
    railWebWidth: 0.014,
    sleeperPitch: 0.55,
    sleeperWidth: 1.86,
    sleeperDepth: 0.22,
    sleeperHeight: 0.14,
    ballastBottomWidth: 3.10,
    ballastTopWidth: 2.18,
    ballastHeight: 0.20,
    railTopY: 0.380,
    electrified: false,
    contactWireAboveRail: null,
    era: [1865, null],
  }),
  stone_viaduct: Object.freeze({
    id: 'stone_viaduct',
    label: 'Multi-Arch Ashlar Stone Railway Viaduct',
    gauge: 1.435,
    railHeadWidth: 0.072,
    railHeight: 0.172,
    railBaseWidth: 0.150,
    railWebWidth: 0.0165,
    sleeperPitch: 0.60,
    sleeperWidth: 2.60,
    sleeperDepth: 0.26,
    sleeperHeight: 0.16,
    ballastBottomWidth: 4.10,
    ballastTopWidth: 3.16,
    ballastHeight: 0.24,
    defaultDeckHeight: 3.60,
    viaductWidth: 5.20,
    archSpan: 7.20,
    pierWidth: 1.80,
    parapetHeight: 1.05,
    railTopYOffset: 0.492,
    electrified: false,
    contactWireAboveRail: null,
    era: [1835, null],
  }),
});

export const RAILWAY_SOURCES = Object.freeze({
  EN13674: 'EN 13674-1 / UIC 860, Vignoles 60E1 (UIC 60) standard railway rail profile (172 mm height, 72 mm head, 150 mm foot)',
  EN50119: 'EN 50119, Railway applications - Fixed installations - Electric traction overhead contact lines (5.0-5.5 m nominal wire height)',
  UIC703: 'UIC Code 703 / Standard 1435 mm gauge and 1000 mm metre-gauge track geometry and superelevation cant conventions',
});

export const RAILWAY_VARIANTS = defineVariants(
  [
    {
      id: 'roof.railway_ballast_timber',
      family: 'roof',
      form: 'iron',
      label: 'Ballasted Timber-Sleeper Track (10 m Module)',
      eraStart: 1840,
      eraEnd: null,
      culture: ['european', 'american', 'industrial'],
      style: 'ballast_timber',
      status: 'original',
      dims: { w: 4.40, d: 10.0, h: 0.492, basis: 'spec', src: 'EN13674' },
      materials: ['granite', 'oak', 'steel'],
      mass: { value: 18500, lo: 12000, hi: 26000, basis: 'calc', src: 'EN13674' },
      src: ['EN13674', 'UIC703'],
      factory: 'createRailwayTrack',
      options: { type: 'ballast_timber', length: 10 },
    },
    {
      id: 'roof.railway_modern_concrete_catenary',
      family: 'roof',
      form: 'iron',
      label: 'Modern Concrete Electrified Catenary Track (10 m Module)',
      eraStart: 1955,
      eraEnd: null,
      culture: ['european', 'east_asian', 'modern'],
      style: 'modern_concrete_catenary',
      status: 'original',
      dims: { w: 5.80, d: 10.0, h: 7.45, basis: 'spec', src: 'EN50119' },
      materials: ['concrete', 'steel', 'copper'],
      mass: { value: 24000, lo: 16000, hi: 34000, basis: 'calc', src: 'EN50119' },
      src: ['EN13674', 'EN50119'],
      factory: 'createRailwayTrack',
      options: { type: 'modern_concrete_catenary', length: 10 },
    },
    {
      id: 'stair.railway_street_grooved_tramway',
      family: 'stair',
      form: 'platform',
      label: 'Flush Granite-Sett Street Grooved Tramway (10 m Module)',
      eraStart: 1885,
      eraEnd: null,
      culture: ['european', 'ottoman', 'urban'],
      style: 'street_grooved_tramway',
      status: 'original',
      dims: { w: 4.80, d: 10.0, h: 0.142, basis: 'spec', src: 'UIC703' },
      materials: ['granite', 'steel'],
      mass: { value: 14800, lo: 9000, hi: 22000, basis: 'calc', src: 'UIC703' },
      src: ['UIC703'],
      factory: 'createRailwayTrack',
      options: { type: 'street_grooved_tramway', length: 10 },
    },
    {
      id: 'roof.railway_narrow_gauge_industrial',
      family: 'roof',
      form: 'iron',
      label: 'Narrow-Gauge Industrial Track (10 m Module)',
      eraStart: 1865,
      eraEnd: null,
      culture: ['european', 'alpine', 'industrial'],
      style: 'narrow_gauge_industrial',
      status: 'original',
      dims: { w: 3.10, d: 10.0, h: 0.42, basis: 'spec', src: 'UIC703' },
      materials: ['granite', 'oak', 'steel'],
      mass: { value: 9200, lo: 6000, hi: 14000, basis: 'calc', src: 'UIC703' },
      src: ['UIC703'],
      factory: 'createRailwayTrack',
      options: { type: 'narrow_gauge_industrial', length: 10 },
    },
    {
      id: 'roof.railway_stone_viaduct',
      family: 'roof',
      form: 'iron',
      label: 'Ashlar Stone Masonry Railway Viaduct (10 m Module)',
      eraStart: 1835,
      eraEnd: null,
      culture: ['european', 'victorian', 'alpine'],
      style: 'stone_viaduct',
      status: 'original',
      dims: { w: 5.20, d: 10.0, h: 4.65, basis: 'spec', src: 'UIC703' },
      materials: ['limestone', 'granite', 'steel'],
      mass: { value: 165000, lo: 110000, hi: 198000, basis: 'calc', src: 'UIC703' },
      src: ['UIC703', 'EN13674'],
      factory: 'createRailwayTrack',
      options: { type: 'stone_viaduct', length: 10 },
    },
  ],
  { sources: RAILWAY_SOURCES },
);

export const RAILWAY_CATALOG = Object.freeze(
  Object.fromEntries(
    RAILWAY_TYPES.map((type) => [
      type,
      Object.freeze({
        type,
        label: RAILWAY_SPECS[type].label,
        gauge: RAILWAY_SPECS[type].gauge,
        electrified: RAILWAY_SPECS[type].electrified,
        era: RAILWAY_SPECS[type].era,
        factory: 'createRailwayTrack',
      }),
    ]),
  ),
);

// ── Deterministic Procedural DataTextures ────────────────────────────────────

function makeDataTexture(width, height, repeatX, repeatY, painter) {
  const pixels = new Uint8Array(width * height * 4);
  for (let row = 0; row < height; row++) {
    const v = (row + 0.5) / height;
    for (let col = 0; col < width; col++) {
      const u = (col + 0.5) / width;
      const [r, g, b] = painter(u, v, col, row);
      const idx = (row * width + col) * 4;
      pixels[idx] = clamp(Math.round(r), 0, 255);
      pixels[idx + 1] = clamp(Math.round(g), 0, 255);
      pixels[idx + 2] = clamp(Math.round(b), 0, 255);
      pixels[idx + 3] = 255;
    }
  }
  const tex = new T.DataTexture(pixels, width, height);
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

function getRailwayMaterials(K) {
  const cache = K._railwayMats || (K._railwayMats = {});
  if (cache.ready) return cache;

  // 1. Crushed granite ballast
  const ballastTex = makeDataTexture(256, 256, 1, 1, (u, v) => {
    const gx = u * 28;
    const gz = v * 28;
    const ix = Math.floor(gx);
    const iz = Math.floor(gz);
    let minD = 9;
    let cellH = 0.5;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const cx = ((ix + dx) % 28 + 28) % 28;
        const cz = ((iz + dz) % 28 + 28) % 28;
        const px = ix + dx + 0.15 + 0.7 * hash2(cx, cz, 11);
        const pz = iz + dz + 0.15 + 0.7 * hash2(cx, cz, 23);
        const d = Math.hypot(gx - px, gz - pz);
        if (d < minD) {
          minD = d;
          cellH = hash2(cx, cz, 47);
        }
      }
    }
    const fine = smoothNoise2(u, v, 40, 40, 19);
    const crevice = clamp(1 - minD * 0.92, 0.35, 1.0);
    const tone = (78 + cellH * 66 + (fine - 0.5) * 26) * crevice;
    const warm = cellH > 0.72 ? 12 : cellH < 0.24 ? -8 : 2;
    return [tone + warm, tone + warm * 0.65 - 2, tone - 6 - warm * 0.3];
  });
  cache.ballast = K.mat('#FFFFFF', 0.94, 0, { map: ballastTex, name: 'railwayBallast' });

  // 2. Weathered creosote timber sleeper grain
  const sleeperWoodTex = makeDataTexture(256, 128, 1, 1, (u, v) => {
    const grain = smoothNoise2(u, v, 18, 6, 31) * 0.55 + smoothNoise2(u, v, 54, 12, 71) * 0.3;
    const split = Math.pow(Math.abs(Math.sin(v * 22 + grain * 4.5)), 10);
    const base = 54 + grain * 42 - split * 28;
    return [base * 1.18, base * 0.94, base * 0.72];
  });
  cache.timberSleeper = K.mat('#FFFFFF', 0.88, 0, { map: sleeperWoodTex, name: 'timberSleeper' });

  // 3. Prestressed concrete sleeper texture
  const concreteTex = makeDataTexture(128, 128, 1, 1, (u, v) => {
    const speckle = smoothNoise2(u, v, 36, 36, 97) * 0.6 + hash2(Math.floor(u * 128), Math.floor(v * 128), 13) * 0.4;
    const streak = smoothNoise2(u, v, 8, 4, 41);
    const base = 166 + (speckle - 0.5) * 28 + (streak - 0.5) * 14;
    return [base + 3, base + 1, base - 4];
  });
  cache.concrete = K.mat('#FFFFFF', 0.86, 0, { map: concreteTex, name: 'railwayConcrete' });

  // 4. Granite-sett cobblestone street paving (outer shoulders + worn center traction strip)
  const makeCobbleTex = (worn = false) => makeDataTexture(256, 256, 1, 1, (u, v) => {
    const rows = 16;
    const cols = 10;
    const ry = v * rows;
    const row = Math.floor(ry);
    const fy = ry - row;
    const rx = u * cols + (row % 2) * 0.5;
    const col = Math.floor(rx);
    const fx = rx - col;
    const mx = Math.min(fx, 1 - fx);
    const my = Math.min(fy, 1 - fy);
    const mortar = mx < 0.065 || my < 0.085;
    const h = hash2(((col % cols) + cols) % cols, ((row % rows) + rows) % rows, 59);
    const n = smoothNoise2(u, v, 48, 48, 83);
    if (mortar) {
      const m = (worn ? 54 : 66) + (n - 0.5) * 14;
      return [m + 4, m + 1, m - 4];
    }
    const bevel = clamp(Math.min(mx / 0.14, my / 0.16), 0.72, 1.0);
    // Worn center paving between tram rails has darker oil/brake-dust patina & polished wheel tracks
    const oilBand = worn ? (1 - 0.18 * Math.exp(-Math.pow((u - 0.5) * 3.2, 2))) : 1;
    const c = (110 + h * 42 + (n - 0.5) * 16) * bevel * oilBand;
    return [c + 6, c + 3, c - 3];
  });
  cache.graniteCobble = K.mat('#FFFFFF', 0.82, 0.02, { map: makeCobbleTex(false), name: 'tramwayCobble' });
  cache.graniteCobbleWorn = K.mat('#FFFFFF', 0.68, 0.06, { map: makeCobbleTex(true), name: 'tramwayCobbleWorn' });
  cache.railJoint = K.mat('#2F3134', 0.86, 0.04, { name: 'tramwayJoint' });
  cache.drainGrate = K.mat('#3A3E42', 0.56, 0.74, { name: 'tramwayDrain' });

  // 5. Ashlar limestone/sandstone viaduct masonry:
  // 5 blocks wide x 10 courses tall per UV tile -> at 3.0 m x 3.0 m world projection,
  // every stone block is uniformly 0.60 m wide x 0.30 m tall with horizontal courses!
  const ashlarTex = makeDataTexture(256, 256, 1, 1, (u, v) => {
    const rows = 10;
    const cols = 5;
    const ry = v * rows;
    const row = Math.floor(ry);
    const fy = ry - row;
    const rx = u * cols + (row % 2) * 0.5;
    const col = Math.floor(rx);
    const fx = rx - col;
    const mortar = fx < 0.028 || fx > 0.972 || fy < 0.045 || fy > 0.955;
    const blockH = hash2(((col % cols) + cols) % cols, ((row % rows) + rows) % rows, 103);
    const grain = smoothNoise2(u, v, 32, 32, 127);
    const weather = smoothNoise2(u, v, 6, 14, 151);
    if (mortar) {
      const m = 104 + (grain - 0.5) * 12;
      return [m + 4, m, m - 7];
    }
    const base = 152 + blockH * 28 + (grain - 0.5) * 14 - weather * 16;
    return [base + 14, base + 7, base - 8];
  });
  cache.ashlarStone = K.mat('#FFFFFF', 0.87, 0, { map: ashlarTex, name: 'viaductAshlar' });

  // 6. Oxidized rail web/foot steel + bright polished running railhead steel
  cache.railWeb = K.mat('#584032', 0.68, 0.52, { name: 'railWebSteel' });
  cache.railHead = K.mat('#C8CED6', 0.22, 0.90, { name: 'railHeadSteel' });
  cache.tiePlate = K.mat('#3A322D', 0.64, 0.62, { name: 'ironTiePlate' });
  cache.galvSteel = K.mat('#8E969E', 0.42, 0.78, { name: 'catenarySteel' });
  cache.darkIron = K.mat('#3C4147', 0.54, 0.76, { name: 'catenaryWeightIron' });
  cache.insulator = K.mat('#6E3524', 0.24, 0.08, { name: 'ceramicInsulator' });
  cache.copperWire = K.mat('#54645C', 0.36, 0.82, { name: 'catenaryWire' });
  cache.curbStone = K.mat('#9E998E', 0.86, 0, { name: 'curbGranite' });
  cache.voussoirStone = K.mat('#B4AA98', 0.86, 0, { name: 'viaductVoussoirStone' });
  cache.viaductMortar = K.mat('#7A7368', 0.96, 0, { name: 'viaductMortar' });

  cache.ready = true;
  return cache;
}

// ── 2D Simple Polygon Ear-Clipping Triangulator (Watertight End Caps) ────────

function polygonSignedArea2D(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i];
    const q = pts[(i + 1) % pts.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return 0.5 * a;
}

function pointInTri2D(p, a, b, c) {
  const cross = (u, v, w) => (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0]);
  const d1 = cross(a, b, p);
  const d2 = cross(b, c, p);
  const d3 = cross(c, a, p);
  return d1 >= -1e-10 && d2 >= -1e-10 && d3 >= -1e-10;
}

function triangulateSimplePolygon2D(pts) {
  const n = pts.length;
  if (n < 3) return [];
  const ccw = polygonSignedArea2D(pts) >= 0;
  const ring = [];
  for (let i = 0; i < n; i++) ring.push(ccw ? i : n - 1 - i);
  const tris = [];
  let guard = n * n + 8;
  while (ring.length > 3 && guard-- > 0) {
    let clipped = false;
    for (let i = 0; i < ring.length; i++) {
      const ia = ring[(i + ring.length - 1) % ring.length];
      const ib = ring[i];
      const ic = ring[(i + 1) % ring.length];
      const a = pts[ia];
      const b = pts[ib];
      const c = pts[ic];
      const cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
      if (cross <= 1e-11) continue;
      let inside = false;
      for (let j = 0; j < ring.length; j++) {
        const k = ring[j];
        if (k === ia || k === ib || k === ic) continue;
        if (pointInTri2D(pts[k], a, b, c)) {
          inside = true;
          break;
        }
      }
      if (inside) continue;
      tris.push([ia, ib, ic]);
      ring.splice(i, 1);
      clipped = true;
      break;
    }
    if (!clipped) break;
  }
  if (ring.length === 3) tris.push([ring[0], ring[1], ring[2]]);
  return tris;
}

/**
 * Builds a strictly closed, outward-wound 2-manifold BufferGeometry by sweeping a
 * simple 2D polygon `profile` ([[px, py], ...]) along an array of frames `{ pos, binormal, normal, s }`.
 * Options:
 *   - `flatBottomY`: keeps the bottom profile edge flush on horizontal ground `groundPos.y + flatBottomY`
 *   - `swapUV`: swaps U (along track `s`) and V (profile perimeter / height) so masonry courses stay horizontal!
 *   - `upright`: uses strictly horizontal lateral + world-up `(0, 1, 0)` instead of canted normal/binormal.
 */
function buildClosedSweepGeometry(K, profile, frames, {
  closedLoop = false,
  uvScaleU = 1,
  uvScaleV = 1,
  flatBottomY = null,
  swapUV = false,
  upright = false,
} = {}) {
  const pts = polygonSignedArea2D(profile) < 0 ? profile.slice().reverse() : profile.slice();
  const M = pts.length;
  const N = frames.length;
  const perim = [0];
  for (let j = 0; j < M; j++) {
    const a = pts[j];
    const b = pts[(j + 1) % M];
    perim.push(perim[j] + Math.hypot(b[0] - a[0], b[1] - a[1]));
  }

  let minProfileY = Infinity;
  for (let j = 0; j < M; j++) if (pts[j][1] < minProfileY) minProfileY = pts[j][1];

  const verts = [];
  const uvs = [];
  const idx = [];

  for (let i = 0; i < N; i++) {
    const f = frames[i];
    const bx = f.binormal.x, by = f.binormal.y, bz = f.binormal.z;
    const nx = f.normal.x, ny = f.normal.y, nz = f.normal.z;
    const px0 = f.pos.x, py0 = f.pos.y, pz0 = f.pos.z;
    const bHorizLen = Math.hypot(bx, bz) || 1;
    const bhx = bx / bHorizLen;
    const bhz = bz / bHorizLen;
    for (let j = 0; j < M; j++) {
      const lx = pts[j][0];
      const ly = pts[j][1];
      if (flatBottomY !== null && Math.abs(ly - minProfileY) < 1e-4) {
        verts.push(
          f.groundPos.x + lx * bhx,
          f.groundPos.y + flatBottomY,
          f.groundPos.z + lx * bhz,
        );
      } else if (upright) {
        verts.push(
          f.groundPos.x + lx * bhx,
          py0 + ly,
          f.groundPos.z + lx * bhz,
        );
      } else {
        verts.push(
          px0 + lx * bx + ly * nx,
          py0 + lx * by + ly * ny,
          pz0 + lx * bz + ly * nz,
        );
      }
      if (swapUV) {
        // U runs along track length s (horizontal), V runs vertically with profile height (horizontal stone courses!)
        uvs.push(f.s * uvScaleU, (ly - minProfileY) * uvScaleV);
      } else {
        uvs.push(perim[j] * uvScaleU, f.s * uvScaleV);
      }
    }
  }

  const segCount = closedLoop ? N : N - 1;
  for (let i = 0; i < segCount; i++) {
    const r0 = i * M;
    const r1 = ((i + 1) % N) * M;
    for (let j = 0; j < M; j++) {
      const jn = (j + 1) % M;
      const a = r0 + j;
      const b = r0 + jn;
      const c = r1 + jn;
      const d = r1 + j;
      idx.push(a, d, c, a, c, b);
    }
  }

  if (!closedLoop) {
    const capTris = triangulateSimplePolygon2D(pts);
    for (let t = 0; t < capTris.length; t++) {
      const [a, b, c] = capTris[t];
      idx.push(a, b, c);
    }
    const endBase = (N - 1) * M;
    for (let t = 0; t < capTris.length; t++) {
      const [a, b, c] = capTris[t];
      idx.push(endBase + a, endBase + c, endBase + b);
    }
  }

  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(verts, 3));
  geo.setAttribute('uv', new T.Float32BufferAttribute(uvs, 2));
  geo.setIndex(idx);
  K.ensureOutward(geo);
  return geo;
}

function makeVignolesProfile(cx, yTop, spec) {
  const h = spec.railHeight;
  const yBot = yTop - h;
  const hb = spec.railBaseWidth * 0.5;
  const hw = spec.railWebWidth * 0.5;
  const hh = spec.railHeadWidth * 0.5;
  const footH = h * 0.14;
  const headH = h * 0.26;
  return [
    [cx - hb, yBot],
    [cx + hb, yBot],
    [cx + hb, yBot + footH * 0.6],
    [cx + hw, yBot + footH],
    [cx + hw, yTop - headH],
    [cx + hh, yTop - headH * 0.72],
    [cx + hh, yTop - 0.006],
    [cx + hh * 0.86, yTop],
    [cx - hh * 0.86, yTop],
    [cx - hh, yTop - 0.006],
    [cx - hh, yTop - headH * 0.72],
    [cx - hw, yTop - headH],
    [cx - hw, yBot + footH],
    [cx - hb, yBot + footH * 0.6],
  ];
}

function makeRailCrownProfile(cx, yTop, spec) {
  const hh = spec.railHeadWidth * 0.45;
  const capH = 0.012;
  return [
    [cx - hh * 0.96, yTop - capH],
    [cx + hh * 0.96, yTop - capH],
    [cx + hh * 0.88, yTop + 0.0005],
    [cx - hh * 0.88, yTop + 0.0005],
  ];
}

/**
 * Grooved tramway rail profile (A4): headW = 0.068 m matching spec.railHeadWidth so inner
 * gauge face sits at exact |x| = halfRail - 0.034 = 0.7175 m (1.435 m exact standard gauge!).
 */
function makeGroovedRailProfile(cx, yTop, sideSign) {
  const yBot = yTop - 0.138;
  const grooveDepth = 0.042;
  const grooveW = 0.036;
  const headW = 0.068;
  const lipW = 0.022;
  const inDir = -sideSign;
  const outDir = sideSign;
  const xOut = cx + outDir * (headW * 0.5);
  const xHeadIn = cx + inDir * (headW * 0.5); // exact +/- 0.7175 m!
  const xGrooveIn = xHeadIn + inDir * grooveW;
  const xLipIn = xGrooveIn + inDir * lipW;
  return [
    [xOut, yBot],
    [xLipIn, yBot],
    [xLipIn, yTop - 0.004],
    [xGrooveIn, yTop - 0.004],
    [xGrooveIn, yTop - grooveDepth],
    [xHeadIn, yTop - grooveDepth],
    [xHeadIn, yTop],
    [xOut, yTop],
  ];
}

// ── G2 Track Spline & Exact Arc-Length Parameterization ──────────────────────

function solveNaturalCubicSpline1D(ys) {
  const n = ys.length - 1;
  if (n < 1) return [{ a: ys[0] || 0, b: 0, c: 0, d: 0 }];
  if (n === 1) return [{ a: ys[0], b: ys[1] - ys[0], c: 0, d: 0 }];
  const alpha = new Float64Array(n + 1);
  for (let i = 1; i < n; i++) {
    alpha[i] = 3 * (ys[i + 1] - 2 * ys[i] + ys[i - 1]);
  }
  const l = new Float64Array(n + 1);
  const mu = new Float64Array(n + 1);
  const z = new Float64Array(n + 1);
  l[0] = 1;
  for (let i = 1; i < n; i++) {
    l[i] = 4 - mu[i - 1];
    mu[i] = 1 / l[i];
    z[i] = (alpha[i] - z[i - 1]) / l[i];
  }
  l[n] = 1;
  const c = new Float64Array(n + 1);
  const b = new Float64Array(n);
  const d = new Float64Array(n);
  for (let j = n - 1; j >= 0; j--) {
    c[j] = z[j] - mu[j] * c[j + 1];
    b[j] = ys[j + 1] - ys[j] - (c[j + 1] + 2 * c[j]) / 3;
    d[j] = (c[j + 1] - c[j]) / 3;
  }
  const segs = [];
  for (let i = 0; i < n; i++) segs.push({ a: ys[i], b: b[i], c: c[i], d: d[i] });
  return segs;
}

const evalCubicSeg = (seg, u) => seg.a + u * (seg.b + u * (seg.c + u * seg.d));
const evalCubicDeriv = (seg, u) => seg.b + u * (2 * seg.c + 3 * u * seg.d);
const evalCubicSecond = (seg, u) => 2 * seg.c + 6 * u * seg.d;

function buildCenterlineTable({
  layout = 'straight',
  length = 60,
  radius = 75,
  angle = Math.PI / 3,
  turnSign = 1,
  spiralLength = 12,
  maxGrade = 0.028,
  waypoints = null,
  closed = false,
  step = 0.25,
}) {
  const samples = [];

  if (Array.isArray(waypoints) && waypoints.length >= 2) {
    const pts = waypoints.map((p) => (Array.isArray(p) ? p : [p.x, p.y ?? 0, p.z]));
    const xs = solveNaturalCubicSpline1D(pts.map((p) => p[0]));
    const ys = solveNaturalCubicSpline1D(pts.map((p) => p[1]));
    const zs = solveNaturalCubicSpline1D(pts.map((p) => p[2]));
    const segCount = pts.length - 1;
    const subPerSeg = 32;
    let totalS = 0;
    let prevX = pts[0][0], prevY = pts[0][1], prevZ = pts[0][2];

    for (let seg = 0; seg < segCount; seg++) {
      const kEnd = seg === segCount - 1 ? subPerSeg : subPerSeg - 1;
      for (let k = 0; k <= kEnd; k++) {
        const u = k / subPerSeg;
        const x = evalCubicSeg(xs[seg], u);
        const y = evalCubicSeg(ys[seg], u);
        const z = evalCubicSeg(zs[seg], u);
        if (samples.length > 0) totalS += Math.hypot(x - prevX, y - prevY, z - prevZ);
        prevX = x; prevY = y; prevZ = z;
        const dx = evalCubicDeriv(xs[seg], u);
        const dy = evalCubicDeriv(ys[seg], u);
        const dz = evalCubicDeriv(zs[seg], u);
        const ddx = evalCubicSecond(xs[seg], u);
        const ddz = evalCubicSecond(zs[seg], u);
        const horizSpeed = Math.hypot(dx, dz) || 1;
        const speed3 = Math.hypot(dx, dy, dz) || 1;
        const curvature = (dz * ddx - dx * ddz) / Math.pow(horizSpeed, 3);
        const heading = Math.atan2(dx, dz);
        const grade = dy / speed3;
        samples.push({ s: totalS, x, y, z, heading, curvature, grade });
      }
    }
    return { samples, totalLength: totalS, closed: Boolean(closed) };
  }

  let totalL = length;
  let kappaFn = () => 0;
  let yFn = () => 0;
  let gradeFn = () => 0;
  let isClosed = Boolean(closed);

  if (layout === 'straight') {
    totalL = Math.max(4, length);
  } else if (layout === 'grade') {
    totalL = Math.max(20, length);
    const amp = (maxGrade * totalL) / 2;
    yFn = (s) => {
      const u = clamp(s / totalL, 0, 1);
      return amp * (0.5 - 0.5 * Math.cos(Math.PI * u));
    };
    gradeFn = (s) => {
      const u = clamp(s / totalL, 0, 1);
      return ((amp * Math.PI * 0.5) / totalL) * Math.sin(Math.PI * u);
    };
  } else if (layout === 'curve') {
    const R = Math.max(28, radius);
    const kMax = (turnSign >= 0 ? 1 : -1) / R;
    const absAng = Math.abs(angle);
    const Lsp = Math.min(spiralLength, R * absAng * 0.45);
    const Larc = Math.max(0, R * absAng - Lsp);
    const Llead = Math.max(6, (length - (2 * Lsp + Larc)) * 0.5);
    totalL = 2 * Llead + 2 * Lsp + Larc;
    const s1 = Llead;
    const s2 = s1 + Lsp;
    const s3 = s2 + Larc;
    const s4 = s3 + Lsp;
    kappaFn = (s) => {
      if (s <= s1 || s >= s4) return 0;
      if (s < s2) return kMax * ((s - s1) / Lsp);
      if (s <= s3) return kMax;
      return kMax * ((s4 - s) / Lsp);
    };
  } else if (layout === 's_curve') {
    const R = Math.max(32, radius);
    const kMax = (turnSign >= 0 ? 1 : -1) / R;
    const absAng = Math.abs(angle) * 0.6;
    const Lsp = Math.min(spiralLength, R * absAng * 0.45);
    const Larc = Math.max(4, R * absAng - Lsp);
    const Llead = 8;
    const Lmid = 6;
    const halfSpan = Lsp + Larc + Lsp;
    totalL = 2 * Llead + 2 * halfSpan + Lmid;
    const a0 = Llead, a1 = a0 + Lsp, a2 = a1 + Larc, a3 = a2 + Lsp;
    const b0 = a3 + Lmid, b1 = b0 + Lsp, b2 = b1 + Larc, b3 = b2 + Lsp;
    kappaFn = (s) => {
      if (s > a0 && s < a3) {
        if (s < a1) return kMax * ((s - a0) / Lsp);
        if (s <= a2) return kMax;
        return kMax * ((a3 - s) / Lsp);
      }
      if (s > b0 && s < b3) {
        if (s < b1) return -kMax * ((s - b0) / Lsp);
        if (s <= b2) return -kMax;
        return -kMax * ((b3 - s) / Lsp);
      }
      return 0;
    };
  } else if (layout === 'loop') {
    isClosed = true;
    const R = Math.max(32, radius);
    const Lstr = Math.max(18, length * 0.25);
    const Larc = Math.PI * R;
    totalL = 2 * Lstr + 2 * Larc;
    const kMax = (turnSign >= 0 ? 1 : -1) / R;
    const sA = Lstr;
    const sB = sA + Larc;
    const sC = sB + Lstr;
    const easeLen = Math.min(6, Larc * 0.12);
    const turnK = (u, span) => {
      const boost = span / (span - easeLen);
      if (u < easeLen) return kMax * boost * (0.5 - 0.5 * Math.cos((Math.PI * u) / easeLen));
      if (u > span - easeLen) return kMax * boost * (0.5 - 0.5 * Math.cos((Math.PI * (span - u)) / easeLen));
      return kMax * boost;
    };
    kappaFn = (s) => {
      const sw = ((s % totalL) + totalL) % totalL;
      if (sw >= sA && sw < sB) return turnK(sw - sA, Larc);
      if (sw >= sC) return turnK(sw - sC, Larc);
      return 0;
    };
  }

  const N = Math.max(16, Math.ceil(totalL / step));
  const ds = totalL / N;
  let x = 0, z = 0, h = 0;
  for (let i = 0; i <= N; i++) {
    const s = i * ds;
    const y = yFn(s);
    const grade = gradeFn(s);
    const k = kappaFn(s);
    samples.push({ s, x, y, z, heading: h, curvature: k, grade });
    if (i === N) break;

    const k1h = kappaFn(s);
    const g1 = gradeFn(s);
    const c1 = Math.sqrt(Math.max(0.01, 1 - g1 * g1));
    const k1x = Math.sin(h) * c1, k1z = Math.cos(h) * c1;

    const h2 = h + 0.5 * ds * k1h;
    const k2h = kappaFn(s + 0.5 * ds);
    const g2 = gradeFn(s + 0.5 * ds);
    const c2 = Math.sqrt(Math.max(0.01, 1 - g2 * g2));
    const k2x = Math.sin(h2) * c2, k2z = Math.cos(h2) * c2;

    const h3 = h + 0.5 * ds * k2h;
    const k3h = k2h;
    const k3x = Math.sin(h3) * c2, k3z = Math.cos(h3) * c2;

    const h4 = h + ds * k3h;
    const k4h = kappaFn(s + ds);
    const g4 = gradeFn(s + ds);
    const c4 = Math.sqrt(Math.max(0.01, 1 - g4 * g4));
    const k4x = Math.sin(h4) * c4, k4z = Math.cos(h4) * c4;

    x += (ds / 6) * (k1x + 2 * k2x + 2 * k3x + k4x);
    z += (ds / 6) * (k1z + 2 * k2z + 2 * k3z + k4z);
    h += (ds / 6) * (k1h + 2 * k2h + 2 * k3h + k4h);
  }

  return { samples, totalLength: totalL, closed: isClosed };
}

/**
 * Precomputes catenary mast stations & exact straight-chord wire anchor points ONCE (A2 + A3)
 * so the 3D builder and `sampleRailway` agree to 0.000 mm along every straight & curved span!
 */
function precomputeCatenarySpans(trackData, spec) {
  const totalL = trackData.totalLength;
  let maxAbsK = 0;
  for (let i = 0; i < trackData.samples.length; i++) {
    const ak = Math.abs(trackData.samples[i].curvature);
    if (ak > maxAbsK) maxAbsK = ak;
  }
  const minR = maxAbsK > 1e-5 ? 1 / maxAbsK : Infinity;
  // A2: mast spacing <= min(24, sqrt(8 * R * 0.32)) so straight chord stays within +/-0.16 m of track center!
  const maxSpan = Number.isFinite(minR) ? Math.min(spec.mastPitch, Math.sqrt(8 * minR * 0.32)) : spec.mastPitch;
  const sStart = Math.min(0.6, totalL * 0.04);
  const sEnd = Math.max(sStart + 2.0, totalL - sStart);
  const usable = sEnd - sStart;
  const spanCount = Math.max(1, Math.ceil(usable / Math.max(6.0, maxSpan)));

  const mastStations = [];
  const mastStaggers = [];
  const mastWireLocal = []; // exact track-local [x, y, z] of contact wire at each mast
  const wireH = spec.contactWireAboveRail;
  const f = {
    s: 0,
    pos: new T.Vector3(),
    groundPos: new T.Vector3(),
    tangent: new T.Vector3(),
    normal: new T.Vector3(),
    binormal: new T.Vector3(),
  };

  for (let i = 0; i <= spanCount; i++) {
    const s = lerp(sStart, sEnd, i / spanCount);
    mastStations.push(s);
    sampleRailwayLocal(trackData, s, f);
    // On curves put the wire 0.16 m outside the curve at every mast; on straight alternate +/-0.16 m
    let stag;
    if (Math.abs(f.curvature) > 1e-4) {
      // Positive curvature turns toward +X -> outside of curve is -X
      stag = -Math.sign(f.curvature) * spec.staggerMax;
    } else {
      stag = (i % 2 === 0 ? 1 : -1) * spec.staggerMax;
    }
    mastStaggers.push(stag);
    // Exact contact wire point above railhead centerline at this mast
    mastWireLocal.push([
      f.pos.x + f.binormal.x * stag + f.normal.x * wireH,
      f.pos.y + f.binormal.y * stag + f.normal.y * wireH,
      f.pos.z + f.binormal.z * stag + f.normal.z * wireH,
    ]);
  }

  trackData.mastStations = mastStations;
  trackData.mastStaggers = mastStaggers;
  trackData.mastWireLocal = mastWireLocal;
}

/**
 * Evaluates the exact straight tensioned contact-wire chord at arc-length `s` using the
 * shared precomputed `mastStations` & `mastWireLocal` (0.000 mm discrepancy with rendered wire!).
 */
function sampleContactWireLocal(data, s, outVec) {
  const stations = data.mastStations;
  const pts = data.mastWireLocal;
  if (!stations || stations.length < 2) return null;

  let spanIdx = 0;
  if (s <= stations[0]) {
    spanIdx = 0;
  } else if (s >= stations[stations.length - 1]) {
    spanIdx = stations.length - 2;
  } else {
    let lo = 0;
    let hi = stations.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (stations[mid] <= s) lo = mid;
      else hi = mid;
    }
    spanIdx = lo;
  }
  const s0 = stations[spanIdx];
  const s1 = stations[spanIdx + 1];
  const u = clamp((s - s0) / Math.max(1e-9, s1 - s0), 0, 1);
  const p0 = pts[spanIdx];
  const p1 = pts[spanIdx + 1];
  outVec.set(
    lerp(p0[0], p1[0], u),
    lerp(p0[1], p1[1], u),
    lerp(p0[2], p1[2], u),
  );
  return outVec;
}

const _wireLocalTmp = new T.Vector3();

/**
 * Exact arc-length sampler along a railway track.
 * Returns `{ s, pos, groundPos, tangent, normal, binormal, curvature, grade, cantRad, wireY, wirePos, wireStagger, railTopY }`.
 */
export function sampleRailway(track, sInput, out = null) {
  const data = track?.userData?.track || track;
  if (!data || !Array.isArray(data.samples) || data.samples.length < 2) {
    throw new TypeError('sampleRailway: expected a track created by createRailwayTrack');
  }
  const {
    samples, totalLength, closed, railTopY, designSpeed,
    electrified, contactWireAboveRail, originX, originY, originZ, cosYaw, sinYaw,
  } = data;
  const s = closed ? ((sInput % totalLength) + totalLength) % totalLength : clamp(sInput, 0, totalLength);

  let lo = 0;
  let hi = samples.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (samples[mid].s <= s) lo = mid;
    else hi = mid;
  }
  const a = samples[lo];
  const b = samples[hi];
  const span = b.s - a.s;
  const u = span > 1e-12 ? (s - a.s) / span : 0;

  const lx = lerp(a.x, b.x, u);
  const ly = lerp(a.y, b.y, u);
  const lz = lerp(a.z, b.z, u);
  const heading = a.heading + (b.heading - a.heading) * u;
  const curvature = lerp(a.curvature, b.curvature, u);
  const grade = lerp(a.grade, b.grade, u);

  const cantRad = data.enableCant === false
    ? 0
    : clamp(Math.atan((designSpeed * designSpeed * curvature) / GRAVITY), -MAX_CANT_RAD, MAX_CANT_RAD);

  const cosG = Math.sqrt(Math.max(1e-6, 1 - grade * grade));
  const sinH = Math.sin(heading);
  const cosH = Math.cos(heading);
  const tx = sinH * cosG;
  const ty = grade;
  const tz = cosH * cosG;

  const rx0 = cosH;
  const ry0 = 0;
  const rz0 = -sinH;
  const ux0 = ty * rz0 - tz * ry0;
  const uy0 = tz * rx0 - tx * rz0;
  const uz0 = tx * ry0 - ty * rx0;
  const uLen = Math.hypot(ux0, uy0, uz0) || 1;
  const nx0 = ux0 / uLen, ny0 = uy0 / uLen, nz0 = uz0 / uLen;

  const cC = Math.cos(cantRad);
  const sC = Math.sin(cantRad);
  const bxL = cC * rx0 - sC * nx0;
  const byL = cC * ry0 - sC * ny0;
  const bzL = cC * rz0 - sC * nz0;
  const nxL = sC * rx0 + cC * nx0;
  const nyL = sC * ry0 + cC * ny0;
  const nzL = sC * rz0 + cC * nz0;

  const rLx = lx;
  const rLy = ly + railTopY;
  const rLz = lz;

  const toWorldX = (vx, vz) => vx * cosYaw + vz * sinYaw;
  const toWorldZ = (vx, vz) => -vx * sinYaw + vz * cosYaw;

  const wx = originX + toWorldX(rLx, rLz);
  const wy = originY + rLy;
  const wz = originZ + toWorldZ(rLx, rLz);

  const gx = originX + toWorldX(lx, lz);
  const gy = originY + ly;
  const gz = originZ + toWorldZ(lx, lz);

  const wtx = toWorldX(tx, tz), wty = ty, wtz = toWorldZ(tx, tz);
  const wnx = toWorldX(nxL, nzL), wny = nyL, wnz = toWorldZ(nxL, nzL);
  const wbx = toWorldX(bxL, bzL), wby = byL, wbz = toWorldZ(bxL, bzL);

  let wireY = null;
  let wireStagger = 0;
  let wireWorldX = 0, wireWorldY = 0, wireWorldZ = 0;
  let hasWirePos = false;

  if (electrified && contactWireAboveRail !== null) {
    if (sampleContactWireLocal(data, s, _wireLocalTmp)) {
      wireWorldX = originX + toWorldX(_wireLocalTmp.x, _wireLocalTmp.z);
      wireWorldY = originY + _wireLocalTmp.y;
      wireWorldZ = originZ + toWorldZ(_wireLocalTmp.x, _wireLocalTmp.z);
      wireY = wireWorldY;
      // Lateral offset of actual straight contact wire chord from track centerline
      const dx = wireWorldX - wx;
      const dy = wireWorldY - wy;
      const dz = wireWorldZ - wz;
      wireStagger = dx * wbx + dy * wby + dz * wbz;
      hasWirePos = true;
    } else {
      wireY = wy + wny * contactWireAboveRail;
    }
  }

  const res = out || {
    s: 0,
    pos: new T.Vector3(),
    groundPos: new T.Vector3(),
    tangent: new T.Vector3(),
    normal: new T.Vector3(),
    binormal: new T.Vector3(),
    wirePos: new T.Vector3(),
    curvature: 0,
    grade: 0,
    cantRad: 0,
    wireY: null,
    wireStagger: 0,
    railTopY,
  };
  res.s = s;
  res.pos.set(wx, wy, wz);
  res.groundPos.set(gx, gy, gz);
  res.tangent.set(wtx, wty, wtz).normalize();
  res.normal.set(wnx, wny, wnz).normalize();
  res.binormal.set(wbx, wby, wbz).normalize();
  if (!res.wirePos) res.wirePos = new T.Vector3();
  if (hasWirePos) res.wirePos.set(wireWorldX, wireWorldY, wireWorldZ);
  else res.wirePos.set(wx, wireY ?? wy, wz);
  res.curvature = curvature;
  res.grade = grade;
  res.cantRad = cantRad;
  res.wireY = wireY;
  res.wireStagger = wireStagger;
  res.railTopY = railTopY;
  return res;
}

// ── Track Frame Placement Helpers (Canted vs Strictly Upright A1) ────────────

function orientOnFrame(obj, frame, localOffsetX = 0, localOffsetY = 0, localOffsetZ = 0) {
  const m = new T.Matrix4();
  m.makeBasis(frame.binormal, frame.normal, frame.tangent);
  obj.quaternion.setFromRotationMatrix(m);
  obj.position.set(
    frame.pos.x + frame.binormal.x * localOffsetX + frame.normal.x * localOffsetY + frame.tangent.x * localOffsetZ,
    frame.pos.y + frame.binormal.y * localOffsetX + frame.normal.y * localOffsetY + frame.tangent.y * localOffsetZ,
    frame.pos.z + frame.binormal.z * localOffsetX + frame.normal.z * localOffsetY + frame.tangent.z * localOffsetZ,
  );
  return obj;
}

/**
 * A1: Strictly upright world-vertical orientation using world-up (0, 1, 0) and horizontal tangent!
 * Offsets `(localX, worldYOffsetFromGround, localZ)` are applied in the upright frame rooted at `frame.groundPos`,
 * ensuring masts, concrete footings, viaduct piers, plinths, arches, and refuges sit 100% plumb & grounded on canted curves!
 */
function orientUpright(obj, frame, localOffsetX = 0, worldYOffset = 0, localOffsetZ = 0) {
  const tLen = Math.hypot(frame.tangent.x, frame.tangent.z);
  const tH = tLen > 1e-6
    ? new T.Vector3(frame.tangent.x / tLen, 0, frame.tangent.z / tLen)
    : new T.Vector3(0, 0, 1);
  const up = new T.Vector3(0, 1, 0);
  // Right-handed: bH x up = tH => bH = up x tH? Check: (0,1,0) x (0,0,1) = (1,0,0) -> (1,0,0) x (0,1,0) = (0,0,1)! YES!
  const bH = new T.Vector3().crossVectors(up, tH).normalize();
  const m = new T.Matrix4().makeBasis(bH, up, tH);
  obj.quaternion.setFromRotationMatrix(m);
  obj.position.set(
    frame.groundPos.x + bH.x * localOffsetX + tH.x * localOffsetZ,
    frame.groundPos.y + worldYOffset,
    frame.groundPos.z + bH.z * localOffsetX + tH.z * localOffsetZ,
  );
  return obj;
}

function uprightPt(frame, localX, worldYOffset, localZ = 0) {
  const tLen = Math.hypot(frame.tangent.x, frame.tangent.z);
  const tx = tLen > 1e-6 ? frame.tangent.x / tLen : 0;
  const tz = tLen > 1e-6 ? frame.tangent.z / tLen : 1;
  // bH = (0,1,0) x (tx,0,tz) = (tz, 0, -tx)
  const bx = tz;
  const bz = -tx;
  return [
    frame.groundPos.x + bx * localX + tx * localZ,
    frame.groundPos.y + worldYOffset,
    frame.groundPos.z + bz * localX + tz * localZ,
  ];
}

function sampleRailwayLocal(data, sInput, out) {
  const saved = {
    originX: data.originX,
    originY: data.originY,
    originZ: data.originZ,
    cosYaw: data.cosYaw,
    sinYaw: data.sinYaw,
  };
  data.originX = 0;
  data.originY = 0;
  data.originZ = 0;
  data.cosYaw = 1;
  data.sinYaw = 0;
  const res = sampleRailway(data, sInput, out);
  data.originX = saved.originX;
  data.originY = saved.originY;
  data.originZ = saved.originZ;
  data.cosYaw = saved.cosYaw;
  data.sinYaw = saved.sinYaw;
  return res;
}

// ── Track Builders ───────────────────────────────────────────────────────────

function buildBallastAndRails(K, group, frames, spec, mats, { closedLoop, deckBaseY = 0, sleeperMat, isConcrete = false }) {
  const halfRail = (spec.gauge + spec.railHeadWidth) * 0.5;
  const railBaseLocalY = -spec.railHeight;
  const ballastTopLocalY = -(spec.railTopY - (deckBaseY + spec.ballastHeight));
  const ballastBotLocalY = -(spec.railTopY - deckBaseY);

  const bBot = spec.ballastBottomWidth * 0.5;
  const bTop = spec.ballastTopWidth * 0.5;
  const ballastProfile = [
    [-bBot, ballastBotLocalY],
    [bBot, ballastBotLocalY],
    [bTop, ballastTopLocalY],
    [-bTop, ballastTopLocalY],
  ];
  const ballastGeo = buildClosedSweepGeometry(K, ballastProfile, frames, {
    closedLoop,
    uvScaleU: 0.45,
    uvScaleV: 0.45,
    flatBottomY: deckBaseY,
  });
  const ballastMesh = K.solid(K.mesh(group, ballastGeo, mats.ballast));
  ballastMesh.name = `${group.name}.ballast`;

  for (const side of [-1, 1]) {
    const cx = side * halfRail;
    const railProfile = makeVignolesProfile(cx, 0, spec);
    const railGeo = buildClosedSweepGeometry(K, railProfile, frames, { closedLoop, uvScaleU: 1.0, uvScaleV: 0.5 });
    K.solid(K.mesh(group, railGeo, mats.railWeb)).name = `${group.name}.rail_${side > 0 ? 'L' : 'R'}`;

    const crownProfile = makeRailCrownProfile(cx, 0, spec);
    const crownGeo = buildClosedSweepGeometry(K, crownProfile, frames, { closedLoop, uvScaleU: 1.0, uvScaleV: 0.5 });
    K.solid(K.mesh(group, crownGeo, mats.railHead)).name = `${group.name}.railCrown_${side > 0 ? 'L' : 'R'}`;
  }

  const totalL = frames[frames.length - 1].s;
  const count = Math.max(2, Math.floor(totalL / spec.sleeperPitch));
  const sleeperY = railBaseLocalY - 0.02 - spec.sleeperHeight * 0.5;
  const plateY = railBaseLocalY - 0.01;
  const plateW = spec.railBaseWidth + 0.09;
  const plateD = spec.sleeperDepth * 0.82;

  const sleeperGeo = new T.BoxGeometry(spec.sleeperWidth, spec.sleeperHeight, spec.sleeperDepth);
  K.applyBoxProjectedUVs(sleeperGeo, [1.2, 0.5, 0.5]);
  K.ensureOutward(sleeperGeo);

  const plateGeo = new T.BoxGeometry(plateW, 0.022, plateD);
  K.ensureOutward(plateGeo);

  const clipGeo = isConcrete ? new T.BoxGeometry(0.045, 0.042, 0.065) : new T.BoxGeometry(0.032, 0.036, 0.032);
  K.ensureOutward(clipGeo);

  const sleeperGroup = K.group(group);
  sleeperGroup.name = `${group.name}.sleepers`;
  const trackData = group.userData.track;
  const localFrame = {
    s: 0,
    pos: new T.Vector3(),
    groundPos: new T.Vector3(),
    tangent: new T.Vector3(),
    normal: new T.Vector3(),
    binormal: new T.Vector3(),
  };

  for (let i = 0; i <= count; i++) {
    const s = Math.min(totalL - 0.15, 0.15 + i * spec.sleeperPitch);
    if (closedLoop && i === count) break;
    sampleRailwayLocal(trackData, s, localFrame);

    const sl = K.solid(K.mesh(sleeperGroup, sleeperGeo, sleeperMat));
    orientOnFrame(sl, localFrame, 0, sleeperY, 0);

    for (const side of [-1, 1]) {
      const cx = side * halfRail;
      const pl = K.solid(K.mesh(sleeperGroup, plateGeo, mats.tiePlate));
      orientOnFrame(pl, localFrame, cx, plateY, 0);

      for (const clampSide of [-1, 1]) {
        const cl = K.solid(K.mesh(sleeperGroup, clipGeo, mats.tiePlate));
        orientOnFrame(cl, localFrame, cx + clampSide * (spec.railBaseWidth * 0.5 + 0.014), plateY + 0.018, 0);
      }
    }
  }
}

/**
 * Overhead catenary system (A1 upright masts, A2 straight tensioned span chords,
 * A3 shared mastStations, A6 terminal end masts with tension weights & back-stays).
 */
function buildOverheadCatenary(K, group, trackData, spec, mats) {
  const catGroup = K.group(group);
  catGroup.name = `${group.name}.catenary`;

  const mastStations = trackData.mastStations;
  const mastWireLocal = trackData.mastWireLocal;
  const messengerOffset = 1.18; // vertical height of messenger above contact wire at mast
  const messengerSag = 0.58; // vertical parabolic sag at mid-span (in vertical plane only!)

  const f = {
    s: 0,
    pos: new T.Vector3(),
    groundPos: new T.Vector3(),
    tangent: new T.Vector3(),
    normal: new T.Vector3(),
    binormal: new T.Vector3(),
  };

  const mastMessengerPts = [];

  for (let i = 0; i < mastStations.length; i++) {
    const s = mastStations[i];
    sampleRailwayLocal(trackData, s, f);
    const mastSide = -1; // -X side for clean sightlines
    const mx = mastSide * spec.mastOffsetX;
    const pContact = mastWireLocal[i];
    const pMessenger = [pContact[0], pContact[1] + messengerOffset, pContact[2]];
    mastMessengerPts.push(pMessenger);

    const mastTopWorldY = pMessenger[1] - f.groundPos.y + 0.72;
    const mastH = mastTopWorldY;

    // A1: Strictly upright concrete footing flush at y = 0 (0 mm lift/sink on canted curves!)
    const plinth = K.box(catGroup, mats.concrete, 0, 0, 0, 0.58, 0.44, 0.58);
    orientUpright(plinth, f, mx, 0.22, 0);

    // Strictly upright steel H-column (web + twin flanges) seated solidly inside plinth
    const web = K.box(catGroup, mats.galvSteel, 0, 0, 0, 0.036, mastH - 0.10, 0.22);
    orientUpright(web, f, mx, 0.10 + (mastH - 0.10) * 0.5, 0);
    for (const fl of [-0.105, 0.105]) {
      const flange = K.box(catGroup, mats.galvSteel, 0, 0, 0, 0.21, mastH - 0.10, 0.026);
      orientUpright(flange, f, mx, 0.10 + (mastH - 0.10) * 0.5, fl);
    }

    // Cantilever geometry anchored from upright mast to exact real contact & messenger wire positions
    const pMastTop = uprightPt(f, mx, mastTopWorldY - 0.14, 0);
    const pMastMid = uprightPt(f, mx, pContact[1] - f.groundPos.y + 0.26, 0);
    const pRegElbow = [
      lerp(pMastMid[0], pContact[0], 0.80),
      pContact[1] + 0.34,
      lerp(pMastMid[2], pContact[2], 0.80),
    ];

    K.rod(catGroup, mats.galvSteel, pMastTop, pMessenger, 0.028, 8);
    K.rod(catGroup, mats.galvSteel, pMastMid, pRegElbow, 0.030, 8);
    K.rod(catGroup, mats.galvSteel, pRegElbow, pContact, 0.016, 8);
    K.rod(catGroup, mats.galvSteel, pMessenger, pRegElbow, 0.018, 8);

    // Ribbed ceramic insulators near mast brackets
    for (const [pa, pb] of [[pMastTop, pMessenger], [pMastMid, pRegElbow]]) {
      const insA = [lerp(pa[0], pb[0], 0.08), lerp(pa[1], pb[1], 0.08), lerp(pa[2], pb[2], 0.08)];
      const insB = [lerp(pa[0], pb[0], 0.20), lerp(pa[1], pb[1], 0.20), lerp(pa[2], pb[2], 0.20)];
      K.rod(catGroup, mats.insulator, insA, insB, 0.058, 10);
    }

    // A6: Terminal end masts with tension weights, pulleys, ceramic strain insulators & back-stay anchors!
    const isStartEnd = i === 0;
    const isFinishEnd = i === mastStations.length - 1;
    if (!trackData.closed && (isStartEnd || isFinishEnd)) {
      const outDirZ = isStartEnd ? -1 : 1; // points away from electrified span
      const anchorZ = outDirZ * 2.10;
      const pAnchorBase = uprightPt(f, mx, 0.32, anchorZ);
      const anchorBlock = K.box(catGroup, mats.concrete, 0, 0, 0, 0.56, 0.42, 0.64);
      orientUpright(anchorBlock, f, mx, 0.21, anchorZ);

      // Back-stay diagonal guy rod from mast top down to ground concrete anchor block
      K.rod(catGroup, mats.galvSteel, pMastTop, pAnchorBase, 0.022, 8);
      // Strain insulator in back-stay guy
      const gInsA = [lerp(pMastTop[0], pAnchorBase[0], 0.14), lerp(pMastTop[1], pAnchorBase[1], 0.14), lerp(pMastTop[2], pAnchorBase[2], 0.14)];
      const gInsB = [lerp(pMastTop[0], pAnchorBase[0], 0.24), lerp(pMastTop[1], pAnchorBase[1], 0.24), lerp(pMastTop[2], pAnchorBase[2], 0.24)];
      K.rod(catGroup, mats.insulator, gInsA, gInsB, 0.056, 10);

      // Termination cables with strain insulators pulling contact & messenger wires to the tension pulley on mast
      const pPulleyTop = uprightPt(f, mx + mastSide * 0.22, pMessenger[1] - f.groundPos.y - 0.15, outDirZ * 0.18);
      const pPulleyMid = uprightPt(f, mx + mastSide * 0.22, pContact[1] - f.groundPos.y, outDirZ * 0.18);
      const pWeightTop = uprightPt(f, mx + mastSide * 0.36, 2.35, outDirZ * 0.18);

      // Termination insulator + tie-off from messenger & contact wire to mast pulleys
      for (const [pw, pp] of [[pMessenger, pPulleyTop], [pContact, pPulleyMid]]) {
        K.rod(catGroup, mats.copperWire, pw, pp, 0.013, 6);
        const iA = [lerp(pw[0], pp[0], 0.62), lerp(pw[1], pp[1], 0.62), lerp(pw[2], pp[2], 0.62)];
        const iB = [lerp(pw[0], pp[0], 0.78), lerp(pw[1], pp[1], 0.78), lerp(pw[2], pp[2], 0.78)];
        K.rod(catGroup, mats.insulator, iA, iB, 0.048, 8);
      }

      // Guide pulley bracket, balance cable & stacked cast-iron tension counterweight discs
      const pulleyBracket = K.box(catGroup, mats.galvSteel, 0, 0, 0, 0.42, 0.10, 0.18);
      orientUpright(pulleyBracket, f, mx + mastSide * 0.20, pContact[1] - f.groundPos.y, outDirZ * 0.18);
      const pulleyWheel = K.cyl(catGroup, mats.darkIron, 0, 0, 0, 0.16, 0.06, 16);
      orientUpright(pulleyWheel, f, mx + mastSide * 0.36, pContact[1] - f.groundPos.y - 0.06, outDirZ * 0.18);
      pulleyWheel.rotation.x += pi / 2;

      K.rod(catGroup, mats.galvSteel, [pPulleyMid[0] + (pWeightTop[0] - pPulleyMid[0]), pPulleyMid[1], pPulleyMid[2]], pWeightTop, 0.012, 6);
      // Stacked cast-iron counterweight discs + vertical guide rod anchored into footing
      const guideRod = K.cyl(catGroup, mats.galvSteel, 0, 0, 0, 0.016, 2.55, 8);
      orientUpright(guideRod, f, mx + mastSide * 0.36, 1.35, outDirZ * 0.18);
      const weightBase = K.box(catGroup, mats.concrete, 0, 0, 0, 0.44, 0.22, 0.44);
      orientUpright(weightBase, f, mx + mastSide * 0.36, 0.11, outDirZ * 0.18);
      for (let d = 0; d < 6; d++) {
        const disc = K.cyl(catGroup, mats.darkIron, 0, 0, 0, 0.18, 0.11, 16);
        orientUpright(disc, f, mx + mastSide * 0.36, 1.50 + d * 0.135, outDirZ * 0.18);
      }
    }
  }

  // A2: Straight tensioned contact-wire chords per span + messenger sagging strictly in the vertical plane!
  for (let i = 0; i < mastStations.length - 1; i++) {
    const pC0 = mastWireLocal[i];
    const pC1 = mastWireLocal[i + 1];
    const pM0 = mastMessengerPts[i];
    const pM1 = mastMessengerPts[i + 1];
    const spanLen = Math.hypot(pC1[0] - pC0[0], pC1[1] - pC0[1], pC1[2] - pC0[2]);

    // Contact wire: single straight tensioned chord between masts!
    K.rod(catGroup, mats.copperWire, pC0, pC1, 0.014, 6);

    // Messenger wire: parabolic catenary sag strictly in the vertical plane above the straight chord
    const segs = Math.max(8, Math.ceil(spanLen / 1.8));
    const messengerPts = [];
    for (let k = 0; k <= segs; k++) {
      const u = k / segs;
      const sag = messengerSag * 4 * u * (1 - u);
      messengerPts.push([
        lerp(pM0[0], pM1[0], u),
        lerp(pM0[1], pM1[1], u) - sag,
        lerp(pM0[2], pM1[2], u),
      ]);
    }
    K.pipe(catGroup, mats.galvSteel, messengerPts, 0.012, 6, false, segs);

    // Strictly vertical dropper wires connecting parabolic messenger down to straight contact wire
    const dropperCount = Math.max(2, Math.floor(spanLen / 4.2));
    for (let d = 1; d < dropperCount; d++) {
      const u = d / dropperCount;
      const sag = messengerSag * 4 * u * (1 - u);
      const cx = lerp(pC0[0], pC1[0], u);
      const cy = lerp(pC0[1], pC1[1], u);
      const cz = lerp(pC0[2], pC1[2], u);
      const my = lerp(pM0[1], pM1[1], u) - sag;
      K.rod(catGroup, mats.copperWire, [cx, my, cz], [cx, cy, cz], 0.007, 6);
    }
  }
}

/**
 * Flush granite-sett street grooved tramway (A4 exact 0.7175 m gauge face + A7 rail-edge joints,
 * cast-iron storm drains & worn paving between rails).
 */
function buildStreetGroovedTramway(K, group, frames, trackData, spec, mats, { closedLoop }) {
  const halfRail = (spec.gauge + spec.railHeadWidth) * 0.5; // (1.435 + 0.068) / 2 = 0.7515 m
  const hw = spec.streetWidth * 0.5;
  const deckTopY = -(spec.railTopY - spec.streetHeight); // -0.002 m below railhead top
  const deckBotY = -spec.railTopY; // flush y = 0

  // Grooved rail spans from xOut = halfRail + 0.034 to xLipIn = halfRail - 0.034 - 0.036 - 0.022 = halfRail - 0.092
  const jointW = 0.024;
  const centerInner = halfRail - 0.092 - jointW;
  const outerInner = halfRail + 0.034 + jointW;
  const subDeckTopY = deckTopY - 0.136;

  // Continuous concrete sub-base beneath grooves (flush y = 0)
  const subBaseGeo = buildClosedSweepGeometry(
    K,
    [
      [-hw, deckBotY],
      [hw, deckBotY],
      [hw, subDeckTopY + 0.02],
      [-hw, subDeckTopY + 0.02],
    ],
    frames,
    { closedLoop, uvScaleU: 0.4, uvScaleV: 0.4 },
  );
  K.solid(K.mesh(group, subBaseGeo, mats.concrete)).name = `${group.name}.subbase`;

  // Center worn traction paving band between rails (A7) + crisp outer cobble shoulders
  const bands = [
    ['centerPaving', -centerInner, centerInner, mats.graniteCobbleWorn],
    ['leftPaving', outerInner, hw - 0.18, mats.graniteCobble],
    ['rightPaving', -(hw - 0.18), -outerInner, mats.graniteCobble],
  ];
  for (const [label, x0, x1, mat] of bands) {
    const geo = buildClosedSweepGeometry(
      K,
      [
        [x0, deckBotY],
        [x1, deckBotY],
        [x1, deckTopY],
        [x0, deckTopY],
      ],
      frames,
      { closedLoop, uvScaleU: 0.55, uvScaleV: 0.55 },
    );
    K.solid(K.mesh(group, geo, mat)).name = `${group.name}.${label}`;
  }

  // A7: Dark elastomeric/bitumen rail-edge expansion joints flanking both sides of each grooved rail
  for (const side of [-1, 1]) {
    const cx = side * halfRail;
    const xOut = cx + side * 0.034;
    const xIn = cx - side * 0.092;
    const jointSpans = [
      [Math.min(xOut, xOut + side * jointW), Math.max(xOut, xOut + side * jointW)],
      [Math.min(xIn, xIn - side * jointW), Math.max(xIn, xIn - side * jointW)],
    ];
    for (let ji = 0; ji < jointSpans.length; ji++) {
      const [ja, jb] = jointSpans[ji];
      const jGeo = buildClosedSweepGeometry(
        K,
        [
          [ja, deckBotY],
          [jb, deckBotY],
          [jb, deckTopY - 0.0005],
          [ja, deckTopY - 0.0005],
        ],
        frames,
        { closedLoop, uvScaleU: 1, uvScaleV: 0.5 },
      );
      K.solid(K.mesh(group, jGeo, mats.railJoint)).name = `${group.name}.railJoint_${side > 0 ? 'L' : 'R'}_${ji}`;
    }
  }

  // Granite curb edges along street flanks
  for (const side of [-1, 1]) {
    const xA = side > 0 ? hw - 0.18 : -hw;
    const xB = side > 0 ? hw : -(hw - 0.18);
    const curbGeo = buildClosedSweepGeometry(
      K,
      [
        [xA, deckBotY],
        [xB, deckBotY],
        [xB, deckTopY + 0.016],
        [xA, deckTopY + 0.016],
      ],
      frames,
      { closedLoop, uvScaleU: 0.5, uvScaleV: 0.5 },
    );
    K.solid(K.mesh(group, curbGeo, mats.curbStone)).name = `${group.name}.curb_${side > 0 ? 'L' : 'R'}`;
  }

  // Recessed grooved twin steel tram rails with exact gauge face at +/- 0.7175 m
  for (const side of [-1, 1]) {
    const cx = side * halfRail;
    const gProf = makeGroovedRailProfile(cx, 0, side);
    const gGeo = buildClosedSweepGeometry(K, gProf, frames, { closedLoop, uvScaleU: 1.0, uvScaleV: 0.5 });
    K.solid(K.mesh(group, gGeo, mats.railHead)).name = `${group.name}.groovedRail_${side > 0 ? 'L' : 'R'}`;
  }

  // A7: Periodic cast-iron slotted storm drains along centerline and curb gutters (every ~8 m)
  const totalL = trackData.totalLength;
  const drainCount = Math.max(1, Math.floor(totalL / 8.0));
  const f = {
    s: 0,
    pos: new T.Vector3(),
    groundPos: new T.Vector3(),
    tangent: new T.Vector3(),
    normal: new T.Vector3(),
    binormal: new T.Vector3(),
  };
  for (let i = 0; i < drainCount; i++) {
    const s = ((i + 0.5) / drainCount) * totalL;
    sampleRailwayLocal(trackData, s, f);
    // Center track drain box + slotted bars slightly proud (1 mm) above cobble surface, zero z-fighting
    const dFrame = K.box(group, mats.drainGrate, 0, 0, 0, 0.34, 0.012, 0.44);
    orientOnFrame(dFrame, f, 0, deckTopY + 0.003, 0);
    for (let k = -2; k <= 2; k++) {
      const slot = K.box(group, mats.railJoint, 0, 0, 0, 0.26, 0.008, 0.028);
      orientOnFrame(slot, f, 0, deckTopY + 0.007, k * 0.072);
    }
    // Curb gutter storm drains on both flanks
    for (const side of [-1, 1]) {
      const gDrain = K.box(group, mats.drainGrate, 0, 0, 0, 0.26, 0.012, 0.38);
      orientOnFrame(gDrain, f, side * (hw - 0.34), deckTopY + 0.003, 0);
    }
  }
}

/**
 * Multi-arch ashlar masonry railway viaduct (A1 upright piers/arches/refuges on canted curves,
 * A5 uniform 0.6 x 0.3 m horizontal masonry courses, 17 wedge voussoir arch stones with 8 mm
 * mortar joints, and hollow open-fronted pedestrian refuges!).
 */
function buildStoneViaduct(K, group, frames, trackData, spec, mats, { closedLoop, deckHeight }) {
  const vw = spec.viaductWidth;
  const hvw = vw * 0.5;
  const deckLocalY = -spec.railTopYOffset;
  const deckThickness = 0.55;
  const corniceH = 0.24;
  const parapetH = spec.parapetHeight;
  const parapetT = 0.38;

  // Uniform 0.60 m x 0.30 m stone block UV scale: ashlarTex is 5 cols x 10 rows -> 1/3.0 m per unit!
  const STONE_UV = 1 / 3.0;

  // 1. Continuous masonry viaduct deck slab & cornice stringcourse (horizontal courses via swapUV + upright!)
  const deckGeo = buildClosedSweepGeometry(
    K,
    [
      [-hvw, deckLocalY - deckThickness],
      [hvw, deckLocalY - deckThickness],
      [hvw + 0.12, deckLocalY - corniceH],
      [hvw + 0.12, deckLocalY],
      [-hvw - 0.12, deckLocalY],
      [-hvw - 0.12, deckLocalY - corniceH],
    ],
    frames,
    { closedLoop, uvScaleU: STONE_UV, uvScaleV: STONE_UV, swapUV: true, upright: true },
  );
  K.solid(K.mesh(group, deckGeo, mats.ashlarStone)).name = `${group.name}.viaductDeck`;

  // 2. Compute multi-arch bay layout & interior pier stations for hollow refuges
  const totalL = trackData.totalLength;
  const bayLen = spec.archSpan + spec.pierWidth;
  const archCount = Math.max(1, Math.round(totalL / bayLen));
  const actualBay = totalL / archCount;
  const pierLen = Math.min(spec.pierWidth, actualBay * 0.24);
  const clearSpan = actualBay - pierLen;
  const archRise = Math.min(clearSpan * 0.38, Math.max(0.8, deckHeight - deckThickness - 0.7));
  const springY = deckHeight - deckThickness - archRise;

  // Parapet segments split around hollow open-fronted refuge doorway openings above interior piers (A5)!
  const refugeOpeningHalfZ = 0.58;
  const parapetIntervals = [];
  let cursor = 0;
  for (let i = 1; i < archCount; i++) {
    const sPier = i * actualBay;
    if (sPier - refugeOpeningHalfZ > cursor + 0.2) {
      parapetIntervals.push([cursor, sPier - refugeOpeningHalfZ]);
    }
    cursor = sPier + refugeOpeningHalfZ;
  }
  if (totalL > cursor + 0.2) parapetIntervals.push([cursor, totalL]);

  const fTmp = {
    s: 0,
    pos: new T.Vector3(),
    groundPos: new T.Vector3(),
    tangent: new T.Vector3(),
    normal: new T.Vector3(),
    binormal: new T.Vector3(),
  };

  for (let segIdx = 0; segIdx < parapetIntervals.length; segIdx++) {
    const [s0, s1] = parapetIntervals[segIdx];
    const segFrames = [];
    const nSub = Math.max(2, Math.ceil((s1 - s0) / 0.8));
    for (let k = 0; k <= nSub; k++) {
      segFrames.push(sampleRailwayLocal(trackData, lerp(s0, s1, k / nSub)));
    }
    for (const side of [-1, 1]) {
      const xOut = side * (hvw + 0.04);
      const xIn = side * (hvw - parapetT);
      const x0 = Math.min(xOut, xIn);
      const x1 = Math.max(xOut, xIn);
      // A5: swapUV: true -> stone courses run horizontally along track length, uniform 0.6 x 0.3 m scale!
      const pGeo = buildClosedSweepGeometry(
        K,
        [
          [x0, deckLocalY],
          [x1, deckLocalY],
          [x1, deckLocalY + parapetH],
          [x0, deckLocalY + parapetH],
        ],
        segFrames,
        { closedLoop: false, uvScaleU: STONE_UV, uvScaleV: STONE_UV, swapUV: true, upright: true },
      );
      K.solid(K.mesh(group, pGeo, mats.ashlarStone)).name = `${group.name}.parapet_${side > 0 ? 'L' : 'R'}_${segIdx}`;

      const capGeo = buildClosedSweepGeometry(
        K,
        [
          [x0 - 0.04, deckLocalY + parapetH],
          [x1 + 0.04, deckLocalY + parapetH],
          [x1 + 0.04, deckLocalY + parapetH + 0.12],
          [x0 - 0.04, deckLocalY + parapetH + 0.12],
        ],
        segFrames,
        { closedLoop: false, uvScaleU: STONE_UV, uvScaleV: STONE_UV, swapUV: true, upright: true },
      );
      K.solid(K.mesh(group, capGeo, mats.curbStone)).name = `${group.name}.parapetCap_${side > 0 ? 'L' : 'R'}_${segIdx}`;
    }
  }

  const archGroup = K.group(group);
  archGroup.name = `${group.name}.arches`;

  // Watertight extruded masonry arch spandrel with uniform 3.0 m x 3.0 m horizontal stone projection
  const buildSpandrelGeo = (spanZ, riseY, topExtraY, widthX) => {
    const halfZ = spanZ * 0.5;
    const topY = riseY + topExtraY;
    const segs = 18;
    const shape = new T.Shape();
    shape.moveTo(-halfZ, 0);
    shape.lineTo(-halfZ, topY);
    shape.lineTo(halfZ, topY);
    shape.lineTo(halfZ, 0);
    for (let k = 0; k <= segs; k++) {
      const a = (k / segs) * Math.PI;
      shape.lineTo(Math.cos(a) * halfZ, Math.sin(a) * riseY);
    }
    shape.closePath();
    const geo = new T.ExtrudeGeometry(shape, { depth: widthX, bevelEnabled: false });
    geo.translate(0, 0, -widthX * 0.5);
    geo.rotateY(Math.PI / 2);
    K.applyBoxProjectedUVs(geo, [3.0, 3.0, 3.0]);
    K.ensureOutward(geo);
    return geo;
  };

  // A5: Discrete wedge voussoir arch stones (17 plain carved limestone stones with 12 mm recessed mortar joints + proud keystone!)
  // Backed by a continuous recessed solid mortar arch ring so ZERO daylight slits penetrate the arch ring!
  const VOUSSOIR_COUNT = 17;
  const buildVoussoirWedgeGeos = (spanZ, riseY, ringThick, widthX) => {
    const halfZ = spanZ * 0.5;
    const wedges = [];
    const jointGapRad = 0.012 / Math.max(0.5, 0.5 * (halfZ + riseY));
    for (let v = 0; v < VOUSSOIR_COUNT; v++) {
      const isKeystone = v === (VOUSSOIR_COUNT >> 1);
      const a0 = (v / VOUSSOIR_COUNT) * Math.PI + jointGapRad * 0.5;
      const a1 = ((v + 1) / VOUSSOIR_COUNT) * Math.PI - jointGapRad * 0.5;
      const rBoost = isKeystone ? 0.11 : (v % 2 === 0 ? 0.02 : 0.0);
      const wBoost = isKeystone ? 0.12 : (v % 2 === 0 ? 0.025 : 0.0);
      const shape = new T.Shape();
      shape.moveTo(Math.cos(a0) * halfZ, Math.sin(a0) * riseY);
      shape.lineTo(Math.cos(a0) * (halfZ + ringThick + rBoost), Math.sin(a0) * (riseY + ringThick + rBoost));
      shape.lineTo(Math.cos(a1) * (halfZ + ringThick + rBoost), Math.sin(a1) * (riseY + ringThick + rBoost));
      shape.lineTo(Math.cos(a1) * halfZ, Math.sin(a1) * riseY);
      shape.closePath();
      const geo = new T.ExtrudeGeometry(shape, { depth: widthX + wBoost, bevelEnabled: false });
      geo.translate(0, 0, -(widthX + wBoost) * 0.5);
      geo.rotateY(Math.PI / 2);
      K.applyBoxProjectedUVs(geo, [2.2, 2.2, 2.2]);
      K.ensureOutward(geo);
      wedges.push({ geo, isKeystone });
    }
    return wedges;
  };

  // Continuous solid mortar backing ring filling the 12 mm radial joints cleanly behind the voussoir faces
  const buildMortarRingGeo = (spanZ, riseY, ringThick, widthX) => {
    const halfZ = spanZ * 0.5;
    const segs = 34;
    const shape = new T.Shape();
    for (let k = 0; k <= segs; k++) {
      const a = (k / segs) * Math.PI;
      const px = Math.cos(a) * (halfZ + ringThick);
      const py = Math.sin(a) * (riseY + ringThick);
      if (k === 0) shape.moveTo(px, py);
      else shape.lineTo(px, py);
    }
    for (let k = segs; k >= 0; k--) {
      const a = (k / segs) * Math.PI;
      shape.lineTo(Math.cos(a) * halfZ, Math.sin(a) * riseY);
    }
    shape.closePath();
    const geo = new T.ExtrudeGeometry(shape, { depth: widthX, bevelEnabled: false });
    geo.translate(0, 0, -widthX * 0.5);
    geo.rotateY(Math.PI / 2);
    K.applyBoxProjectedUVs(geo, [2.2, 2.2, 2.2]);
    K.ensureOutward(geo);
    return geo;
  };

  // Spandrel arch cutout sits 0.16 m behind the voussoir ring intrados so ZERO flat-chord interference shows inside the barrel!
  const spandrelGeo = buildSpandrelGeo(clearSpan + 0.34, archRise + 0.16, Math.max(0.18, deckThickness * 0.35 - 0.14), vw - 0.06);
  const mortarRingGeo = buildMortarRingGeo(clearSpan + 0.044, archRise + 0.004, 0.332, vw + 0.08);
  const voussoirGeos = buildVoussoirWedgeGeos(clearSpan + 0.04, archRise, 0.34, vw + 0.14);

  // Build strictly upright piers, plinths, imposts & hollow open-fronted pedestrian refuges (A1 + A5)!
  for (let i = 0; i <= archCount; i++) {
    const sPier = clamp(i * actualBay, 0.01, totalL - 0.01);
    sampleRailwayLocal(trackData, sPier, fTmp);
    const pierH = Math.max(0.5, deckHeight - deckThickness);
    const pierW = vw + 0.22;
    const pLen = i === 0 || i === archCount ? pierLen * 0.65 : pierLen;

    const pierGeo = new T.BoxGeometry(pierW, pierH, pLen);
    K.applyBoxProjectedUVs(pierGeo, [3.0, 3.0, 3.0]);
    K.ensureOutward(pierGeo);
    const pierShaft = K.solid(K.mesh(archGroup, pierGeo, mats.ashlarStone));
    orientUpright(pierShaft, fTmp, 0, pierH * 0.5, 0);

    const plinthH = Math.min(0.65, pierH * 0.35);
    const plinth = K.box(archGroup, mats.curbStone, 0, 0, 0, pierW + 0.36, plinthH, pLen + 0.32);
    orientUpright(plinth, fTmp, 0, plinthH * 0.5, 0);

    const impost = K.box(archGroup, mats.curbStone, 0, 0, 0, pierW + 0.18, 0.18, pLen + 0.16);
    orientUpright(impost, fTmp, 0, springY, 0);

    // A5: True hollow open-fronted pedestrian refuge bay (cantilevered floor + back wall + 2 side return walls + cap!)
    if (i > 0 && i < archCount) {
      const bayDepth = 0.72;
      const bayWallT = 0.24;
      const bayInnerZ = refugeOpeningHalfZ * 2; // 1.16 m clear opening width
      const bayOuterZ = bayInnerZ + 2 * bayWallT;
      for (const side of [-1, 1]) {
        const innerFaceX = side * (hvw - parapetT);
        const outerFaceX = side * (hvw + bayDepth);
        const floorMidX = 0.5 * (innerFaceX + outerFaceX);
        const floorW = Math.abs(outerFaceX - innerFaceX);

        // Cantilever corbel support + refuge floor flush with deckHeight
        const floorGeo = new T.BoxGeometry(floorW, 0.36, bayOuterZ);
        K.applyBoxProjectedUVs(floorGeo, [3.0, 3.0, 3.0]);
        K.ensureOutward(floorGeo);
        orientUpright(K.solid(K.mesh(archGroup, floorGeo, mats.curbStone)), fTmp, floorMidX, deckHeight - 0.18, 0);

        // Outer back wall of hollow refuge bay
        const backGeo = new T.BoxGeometry(bayWallT, parapetH, bayOuterZ);
        K.applyBoxProjectedUVs(backGeo, [3.0, 3.0, 3.0]);
        K.ensureOutward(backGeo);
        orientUpright(
          K.solid(K.mesh(archGroup, backGeo, mats.ashlarStone)),
          fTmp,
          outerFaceX - side * bayWallT * 0.5,
          deckHeight + parapetH * 0.5,
          0,
        );
        // Back wall coping cap
        orientUpright(
          K.box(archGroup, mats.curbStone, 0, 0, 0, bayWallT + 0.08, 0.12, bayOuterZ + 0.08),
          fTmp,
          outerFaceX - side * bayWallT * 0.5,
          deckHeight + parapetH + 0.06,
          0,
        );

        // Two side return walls flanking the open-fronted doorway
        const sideWallW = floorW - bayWallT;
        const sideWallMidX = innerFaceX + side * sideWallW * 0.5;
        const sideGeo = new T.BoxGeometry(sideWallW, parapetH, bayWallT);
        K.applyBoxProjectedUVs(sideGeo, [3.0, 3.0, 3.0]);
        K.ensureOutward(sideGeo);
        for (const zSign of [-1, 1]) {
          const wz = zSign * (refugeOpeningHalfZ + bayWallT * 0.5);
          orientUpright(K.solid(K.mesh(archGroup, sideGeo, mats.ashlarStone)), fTmp, sideWallMidX, deckHeight + parapetH * 0.5, wz);
          orientUpright(
            K.box(archGroup, mats.curbStone, 0, 0, 0, sideWallW + 0.06, 0.12, bayWallT + 0.08),
            fTmp,
            sideWallMidX,
            deckHeight + parapetH + 0.06,
            wz,
          );
        }
      }
    }
  }

  // Build strictly upright arch spandrels, recessed solid mortar backing ring & uniform dressed-stone voussoir rings
  for (let i = 0; i < archCount; i++) {
    const sMid = (i + 0.5) * actualBay;
    sampleRailwayLocal(trackData, sMid, fTmp);
    const spandrel = K.solid(K.mesh(archGroup, spandrelGeo, mats.ashlarStone));
    orientUpright(spandrel, fTmp, 0, springY, 0);
    const mortarRing = K.solid(K.mesh(archGroup, mortarRingGeo, mats.viaductMortar));
    mortarRing.name = `${group.name}.archMortar_${i}`;
    orientUpright(mortarRing, fTmp, 0, springY, 0);
    for (let v = 0; v < voussoirGeos.length; v++) {
      const vwInfo = voussoirGeos[v];
      const wedge = K.solid(K.mesh(archGroup, vwInfo.geo, mats.voussoirStone));
      wedge.name = `${group.name}.voussoir_${i}_${v}`;
      orientUpright(wedge, fTmp, 0, springY, 0);
    }
  }

  // 3. Ballasted timber track deck on top of the viaduct deck (canted rails/sleepers, flat ballast base on deck!)
  buildBallastAndRails(K, group, frames, { ...spec, railTopY: deckHeight + spec.railTopYOffset }, mats, {
    closedLoop,
    deckBaseY: deckHeight,
    sleeperMat: mats.timberSleeper,
  });
}

// ── Public Factory ───────────────────────────────────────────────────────────

export function createRailwayTrack(K, parent, opts = {}) {
  if (opts !== undefined && (typeof opts !== 'object' || opts === null || Array.isArray(opts))) {
    throw new TypeError('createRailwayTrack: opts must be a plain object');
  }
  const {
    type = 'ballast_timber',
    layout = 'straight',
    length = 60,
    radius = 75,
    angle = Math.PI / 3,
    turnSign = 1,
    spiralLength = 12,
    maxGrade = 0.028,
    waypoints = null,
    closed = false,
    designSpeed = 16,
    enableCant = true,
    deckHeight,
    x = 0,
    y = 0,
    z = 0,
    yaw = 0,
    name,
  } = opts;

  if (!RAILWAY_TYPES.includes(type)) {
    throw new RangeError(`createRailwayTrack: type must be one of ${RAILWAY_TYPES.join(', ')} (got ${String(type)})`);
  }
  if (!Number.isFinite(length) || length <= 0) {
    throw new RangeError(`createRailwayTrack: length must be positive (got ${length})`);
  }

  const baseSpec = RAILWAY_SPECS[type];
  const resolvedDeckHeight = type === 'stone_viaduct'
    ? (Number.isFinite(deckHeight) ? Math.max(1.8, deckHeight) : baseSpec.defaultDeckHeight)
    : 0;
  const railTopY = type === 'stone_viaduct'
    ? resolvedDeckHeight + baseSpec.railTopYOffset
    : baseSpec.railTopY;
  const halfRailCenter = (baseSpec.gauge + baseSpec.railHeadWidth) * 0.5;

  const group = seat(K.anchor(parent, uid(`Railway_${type}`, name)), { x, y, z, yaw });

  const table = buildCenterlineTable({
    layout,
    length,
    radius,
    angle,
    turnSign,
    spiralLength,
    maxGrade,
    waypoints,
    closed,
    step: 0.25,
  });

  const cosYaw = Math.cos(yaw);
  const sinYaw = Math.sin(yaw);

  const trackData = {
    type,
    layout,
    gauge: baseSpec.gauge,
    railHeadWidth: baseSpec.railHeadWidth,
    halfRailCenter,
    railTopY,
    deckHeight: resolvedDeckHeight,
    designSpeed,
    enableCant: type === 'street_grooved_tramway' ? false : Boolean(enableCant),
    electrified: baseSpec.electrified,
    contactWireAboveRail: baseSpec.contactWireAboveRail,
    mastPitch: baseSpec.mastPitch || 24,
    staggerMax: baseSpec.staggerMax || 0,
    mastStations: null,
    mastStaggers: null,
    mastWireLocal: null,
    samples: table.samples,
    totalLength: table.totalLength,
    closed: table.closed,
    originX: x,
    originY: y,
    originZ: z,
    yaw,
    cosYaw,
    sinYaw,
  };
  group.userData.track = trackData;

  // A2 + A3: Precompute catenary mast stations & straight-chord wire anchor points BEFORE building geometry
  if (type === 'modern_concrete_catenary') {
    precomputeCatenarySpans(trackData, baseSpec);
  }

  const frameStep = table.totalLength > 80 ? 1.0 : 0.6;
  const frameCount = Math.max(8, Math.ceil(table.totalLength / frameStep));
  const frames = [];
  for (let i = 0; i <= frameCount; i++) {
    if (table.closed && i === frameCount) break;
    const s = (i / frameCount) * table.totalLength;
    frames.push(sampleRailwayLocal(trackData, s));
  }

  const mats = getRailwayMaterials(K);
  if (type === 'ballast_timber') {
    buildBallastAndRails(K, group, frames, baseSpec, mats, {
      closedLoop: table.closed,
      sleeperMat: mats.timberSleeper,
    });
  } else if (type === 'modern_concrete_catenary') {
    buildBallastAndRails(K, group, frames, baseSpec, mats, {
      closedLoop: table.closed,
      sleeperMat: mats.concrete,
      isConcrete: true,
    });
    buildOverheadCatenary(K, group, trackData, baseSpec, mats);
  } else if (type === 'street_grooved_tramway') {
    buildStreetGroovedTramway(K, group, frames, trackData, baseSpec, mats, {
      closedLoop: table.closed,
    });
  } else if (type === 'narrow_gauge_industrial') {
    buildBallastAndRails(K, group, frames, baseSpec, mats, {
      closedLoop: table.closed,
      sleeperMat: mats.timberSleeper,
    });
  } else if (type === 'stone_viaduct') {
    buildStoneViaduct(K, group, frames, trackData, baseSpec, mats, {
      closedLoop: table.closed,
      deckHeight: resolvedDeckHeight,
    });
  }

  const startS = sampleRailwayLocal(trackData, 0);
  const midS = sampleRailwayLocal(trackData, table.totalLength * 0.5);
  const endS = sampleRailwayLocal(trackData, table.totalLength);
  const anchors = {
    start: K.anchor(group, `${group.name}.start`, startS.pos.x, startS.pos.y, startS.pos.z),
    mid: K.anchor(group, `${group.name}.mid`, midS.pos.x, midS.pos.y, midS.pos.z),
    end: K.anchor(group, `${group.name}.end`, endS.pos.x, endS.pos.y, endS.pos.z),
  };

  if (layout === 'straight') {
    const hw = (baseSpec.streetWidth || baseSpec.viaductWidth || baseSpec.ballastBottomWidth) * 0.5;
    tagSurface(group, {
      id: `${group.name}.deck`,
      type: 'floor',
      topY: railTopY,
      rect: { minX: -hw, maxX: hw, minZ: 0, maxZ: table.totalLength },
    });
  }

  K.applyShadowDefaults(group);

  return expose(
    group,
    {
      sample: (s, out) => sampleRailway(trackData, s, out),
    },
    anchors,
    {
      type,
      layout,
      gauge: baseSpec.gauge,
      railTopY,
      deckHeight: resolvedDeckHeight,
      totalLength: table.totalLength,
      electrified: baseSpec.electrified,
      contactWireAboveRail: baseSpec.contactWireAboveRail,
      mastStations: trackData.mastStations ? trackData.mastStations.slice() : null,
      closed: table.closed,
    },
  );
}
