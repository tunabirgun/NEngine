/**
 * How a person sits on a seat as it is drawn.
 *
 * One search over a single unknown — how far forward the pelvis sits (`z`); hip height, trunk lean,
 * feet, and hands follow in order (cascade model of Reed et al. 2002, UMTRI). Rules are checked in
 * fixed priority order and the first pose that satisfies every rule wins; nothing is weighted.
 *
 * Seat surfaces are rasterized from the drawn triangles into 1 cm height maps widened by one cell
 * and sloped by a two-pass chamfer distance transform (Rosenfeld & Pfaltz 1966), so slatted or
 * curved seats have no cliffs and draped clothes cannot jump at an edge.
 */

import * as T from '../core/three.js';
import { clamp, lerp } from '../core/math.js';
import { GRAVITY } from '../library/physical.js';
import { SEATING_VARIANTS } from '../library/seating.js';
import { complianceOf, giveUnder, softnessOf } from '../library/softness.js';
import { rayTriangle, triangleAABBIntersect } from '../validation/geometry.js';
import { RIG, HAND_PRESETS, blendHandShape } from './figures.js';
import {
  atPlace, capsuleClearanceAgainst, handQuat, makeSpineDist,
  predictArmLocal, predictLegLocal, predictTorsoAndShoulder,
} from './seat_postures.js';

/** A hand at ease on a thigh or on the other hand: fingers half bent, not a flat board. */
export const HAND_SOFT = Object.freeze({ curl: 0.30, cup: 0.15, thumbAbduct: 0.20, thumbOppose: 0.16, wristPitch: 0, wristYaw: 0, grasp: Object.freeze([0, -0.017, 0.058]) });

const CELL = 0.01, FALL = 0.04, X0 = -0.40, NX = 81, Z0 = -0.50, NZ = 141, DEG = Math.PI / 180;
const LIMIT = Object.freeze({ lean: 30 * DEG, leanDeep: 36 * DEG, behindEdge: 0.06, armInCoat: 0.012 });

// Clothed back and head-with-hair depth behind the spine (`[h, rz, rx]` in rig units, matching `clothing.js`).
const BACK_PROFILE = Object.freeze([
  [0.00, 0.130, 0.174], [0.10, 0.120, 0.168], [0.20, 0.118, 0.166], [0.30, 0.122, 0.173],
  [0.35, 0.127, 0.181], [0.40, 0.131, 0.189], [0.46, 0.136, 0.200], [0.64, 0.140, 0.110], [0.74, 0.158, 0.105],
]);

const profiles = new WeakMap();
const _v = new T.Vector3(), _m = new T.Matrix4(), _q0 = new T.Quaternion(), _q1 = new T.Quaternion();
const smooth5 = (u) => { const c = clamp(u, 0, 1); return c * c * c * (10 + c * (6 * c - 15)); };
const smooth3 = (u) => { const c = clamp(u, 0, 1); return c * c * (3 - 2 * c); };
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const shareLean = (lean) => ({ hips: -0.4 * lean, spine: -0.6 * lean });
const figureMass = (fig) => { const s = fig.dims.scale, b = fig.build || 1; return 70 * s * s * s * (0.7 + 0.3 * b * b); };
const setTrunk = (pose, dx, dy, dz, lean) => {
  const a = shareLean(lean);
  Object.assign(pose.hips, { dx, dy, dz, pitch: a.hips, yaw: 0, roll: 0 });
  pose.spine = { pitch: a.spine, yaw: 0, roll: 0 };
  pose.spineDistribution = makeSpineDist(a.spine, 0, 0);
  pose.head = { pitch: clamp(0.94 * lean, -0.35, 0.62), yaw: 0, roll: 0 };
};

/** Lowest height of the drawn coat (rig units from the hip joints), 0 without one-piece cloth. */
const hems = new WeakMap();
function hemOf(figure) {
  const cloth = figure.garments;
  if (!cloth) return 0;
  if (!hems.has(cloth)) {
    const uv = cloth.parts?.find((m) => /garment$/.test(m.name))?.geometry?.attributes?.uv;
    let low = 0;
    if (uv) for (let i = 0; i < uv.count; i++) low = Math.min(low, uv.getY(i));
    hems.set(cloth, low);
  }
  return hems.get(cloth);
}

/** Depth (m) that `material` gives under `share` of the figure's weight on `area` rig square metres. */
const giveOf = (figure, material, share, area, thickness) => {
  const s = figure.dims.scale, b = figure.build || 1;
  return giveUnder(material, { force: share * figureMass(figure) * GRAVITY, radius: s * Math.sqrt((area * b) / Math.PI), ...(thickness ? { thickness } : {}) });
};

/** How deep `ctx`'s seat surface yields (m) under `figure` at place-local forward offset `z`; thighs press less at the front edge. */
export function seatSink(figure, ctx, z = 0) {
  const prof = seatProfile(ctx), s = figure.dims.scale;
  if (!Number.isFinite(z) || !prof.soft || z < prof.rear - 0.04 || z > prof.front + 0.04) return 0;
  const edgeW = smooth3((z - (prof.front - 0.25 * s)) / (0.18 * s));
  return giveOf(figure, prof.material, lerp(0.75, 0.35, edgeW), lerp(0.12, 0.07, edgeW), prof.padThickness);
}

/** Seated soft tissue of the pelvis pressed over bone (m) by `figure`'s own weight. */
const buttockYield = (figure) => giveOf(figure, 'buttock', 0.75, 0.12);

/** Total give (m) of flesh, cloth and seat under the thigh at `z`: as the pelvis behind, more over the narrow front edge. */
export function seatYield(figure, ctx, z = 0) {
  const s = figure.dims.scale, edgeW = smooth5((z - (seatProfile(ctx).front - 0.16 * s)) / (0.11 * s));
  const cloth = figure.garments ? giveOf(figure, 'wool', 0.80, 0.12) : 0;
  return seatSink(figure, ctx, z) + lerp(buttockYield(figure), giveOf(figure, 'buttock', 0.80, 0.020), edgeW) + cloth;
}

/** Bilinear sample of a cliff-free `Float32Array` height grid; `-Infinity` outside. */
export function sampleGrid(grid, b0, nb, x, y) {
  const u = (x - X0) / CELL, v = (y - b0) / CELL, i = Math.floor(u), j = Math.floor(v);
  if (!(i >= 0 && i < NX - 1 && j >= 0 && j < nb - 1)) return -Infinity;
  const o = j * NX + i, a = grid[o], b1 = grid[o + 1], c1 = grid[o + NX], d = grid[o + NX + 1];
  if (a === -Infinity || b1 === -Infinity || c1 === -Infinity || d === -Infinity) return Math.max(a, b1, c1, d);
  return lerp(lerp(a, b1, u - i), lerp(c1, d, u - i), v - j);
}

/** Rasterizes highest `c` over `(x, b)`, widens by one cell, and slopes via 2-pass chamfer transform. */
function raster(tris, b, c, b0, nb, lo, hi, minNormalC = 0) {
  const raw = new Float32Array(NX * nb).fill(-Infinity);
  const put = (i, j, h) => { if (i >= 0 && i < NX && j >= 0 && j < nb && h >= lo && h <= hi && h > raw[j * NX + i]) raw[j * NX + i] = h; };
  for (let t = 0; t < tris.length; t += 9) {
    if (minNormalC > 0) {
      const ux = tris[t + 3] - tris[t], uy = tris[t + 4] - tris[t + 1], uz = tris[t + 5] - tris[t + 2];
      const vx = tris[t + 6] - tris[t], vy = tris[t + 7] - tris[t + 1], vz = tris[t + 8] - tris[t + 2];
      const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx, len = Math.hypot(nx, ny, nz);
      if (len > 1e-12 && Math.abs(c === 1 ? ny : nz) / len < minNormalC) continue;
    }
    const x1 = (tris[t] - X0) / CELL, x2 = (tris[t + 3] - X0) / CELL, x3 = (tris[t + 6] - X0) / CELL;
    const y1 = (tris[t + b] - b0) / CELL, y2 = (tris[t + 3 + b] - b0) / CELL, y3 = (tris[t + 6 + b] - b0) / CELL;
    const h1 = tris[t + c], h2 = tris[t + 3 + c], h3 = tris[t + 6 + c];
    put(Math.round(x1), Math.round(y1), h1); put(Math.round(x2), Math.round(y2), h2); put(Math.round(x3), Math.round(y3), h3);
    const det = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3);
    if (Math.abs(det) < 1e-9) continue;
    const j0 = Math.max(0, Math.ceil(Math.min(y1, y2, y3))), j1 = Math.min(nb - 1, Math.floor(Math.max(y1, y2, y3)));
    const i0 = Math.max(0, Math.ceil(Math.min(x1, x2, x3))), i1 = Math.min(NX - 1, Math.floor(Math.max(x1, x2, x3)));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const u = ((y2 - y3) * (i - x3) + (x3 - x2) * (j - y3)) / det, v = ((y3 - y1) * (i - x3) + (x1 - x3) * (j - y3)) / det;
      if (u >= -1e-9 && v >= -1e-9 && u + v <= 1 + 1e-9) put(i, j, u * h1 + v * h2 + (1 - u - v) * h3);
    }
  }
  const grid = new Float32Array(raw), diag = 1.4142 * FALL;
  const rawAt = (i, j) => (i >= 0 && i < NX && j >= 0 && j < nb ? raw[j * NX + i] : -Infinity);
  const at = (i, j) => (i >= 0 && i < NX && j >= 0 && j < nb ? grid[j * NX + i] : -Infinity);
  for (let j = 0; j < nb; j++) for (let i = 0; i < NX; i++) {
    let best = grid[j * NX + i];
    for (let q = -1; q <= 1; q++) for (let p = -1; p <= 1; p++) { const val = rawAt(i + p, j + q); if (val > best) best = val; }
    grid[j * NX + i] = best;
  }
  for (let j = 0; j < nb; j++) for (let i = 0; i < NX; i++) grid[j * NX + i] = Math.max(at(i, j), at(i - 1, j) - FALL, at(i, j - 1) - FALL, at(i - 1, j - 1) - diag, at(i + 1, j - 1) - diag);
  for (let j = nb - 1; j >= 0; j--) for (let i = NX - 1; i >= 0; i--) grid[j * NX + i] = Math.max(at(i, j), at(i + 1, j) - FALL, at(i, j + 1) - FALL, at(i + 1, j + 1) - diag, at(i - 1, j + 1) - diag);
  return { grid, raw, b0, nb, fn: (x, y) => sampleGrid(grid, b0, nb, x, y) };
}

/** Structural signature so adding a cushion or unhiding a child mesh invalidates a cached profile. */
function pieceSignature(piece) {
  let count = 0, verts = 0;
  const walk = (o) => {
    if (!o.visible && o !== piece) return;
    if (o.isMesh && !o.isInstancedMesh) { count++; verts += o.geometry?.attributes?.position?.count || 0; }
    for (let i = 0; i < o.children.length; i++) walk(o.children[i]);
  };
  walk(piece);
  return `${count}:${verts}`;
}

/** Drawn geometry of `ctx.piece` in `ctx.place` space: cliff-free `top`/`back`, span, material, and queries. */
export function seatProfile(ctx) {
  const sig = pieceSignature(ctx.piece), cached = profiles.get(ctx);
  if (cached && cached.sig === sig) return cached;

  const tris = [];
  ctx.piece.updateWorldMatrix(true, true);
  let xMin = Infinity, xMax = -Infinity, yMin = Infinity, yMax = -Infinity, zMin = Infinity, zMax = -Infinity;
  let padThickness = null, padNamed = false;
  let taggedMat = ctx.place?.userData?.softness || ctx.place?.userData?.seatMaterial || ctx.piece?.userData?.softness || ctx.piece?.userData?.seatMaterial || null;
  const read = (o) => {
    if (!o.visible && o !== ctx.piece) return;
    if (o.isMesh && !o.isInstancedMesh) {
      const pos = o.geometry.attributes.position, ix = o.geometry.index, n = ix ? ix.count : pos.count;
      _m.multiplyMatrices(ctx.worldToPlace, o.matrixWorld);
      let mx0 = Infinity, mx1 = -Infinity, my0 = Infinity, my1 = -Infinity, cy0 = Infinity, cy1 = -Infinity;
      for (let i = 0; i < n; i++) {
        _v.fromBufferAttribute(pos, ix ? ix.getX(i) : i).applyMatrix4(_m);
        tris.push(_v.x, _v.y, _v.z);
        if (_v.x < xMin) xMin = _v.x; if (_v.x > xMax) xMax = _v.x;
        if (_v.y < yMin) yMin = _v.y; if (_v.y > yMax) yMax = _v.y;
        if (_v.z < zMin) zMin = _v.z; if (_v.z > zMax) zMax = _v.z;
        if (_v.x < mx0) mx0 = _v.x; if (_v.x > mx1) mx1 = _v.x;
        if (_v.y < my0) my0 = _v.y; if (_v.y > my1) my1 = _v.y;
        if (Math.abs(_v.x) <= 0.08 && Math.abs(_v.z) <= 0.04) { if (_v.y < cy0) cy0 = _v.y; if (_v.y > cy1) cy1 = _v.y; }
      }
      const part = o.name.slice(o.name.lastIndexOf('.') + 1);
      if (!/leg|foot|base|column|arm|back|rail|stretcher|wheel|fork|frame|shell|spine|scroll|skirt|apron/i.test(part)
        && mx0 <= 0.08 && mx1 >= -0.08 && my1 >= ctx.seatY - 0.05 && my1 <= ctx.seatY + 0.14 && my0 < ctx.seatY - 0.005) {
        const h = Number.isFinite(cy0) && cy1 > cy0 + 0.01 ? cy1 - cy0 : my1 - my0, isPad = /cushion|pad|mattress/i.test(part);
        if (h > 0.012 && h < 0.45 && (padThickness == null || isPad)) {
          padThickness = Math.min(h, 0.145); padNamed = padNamed || isPad;
          if (!taggedMat && (o.userData?.softness || o.userData?.material)) taggedMat = o.userData.softness || o.userData.material;
        }
      }
    }
    for (let i = 0; i < o.children.length; i++) read(o.children[i]);
  };
  read(ctx.piece);

  // Resolve seat surface material from explicit tags, catalog materials, or soft pad geometry.
  const spec = SEATING_VARIANTS[ctx.piece?.userData?.info?.variant], mats = spec?.materials || [];
  let material = taggedMat;
  if (!material && spec?.form === 'upholstered' && padNamed && mats.includes('polyurethaneFoam')) material = 'upholstery';
  if (!material) for (const k of ['down', 'upholstery', 'polyurethaneFoam', 'wool']) if (mats.includes(k)) { material = k; break; }
  if (!material && (ctx.sink || 0) > 0) material = 'polyurethaneFoam';
  if (!material && padNamed && padThickness >= 0.05) material = 'upholstery';
  if (!material) for (const k of mats) { try { softnessOf(k); material = k; break; } catch {} }
  const soft = complianceOf((material ||= 'wood')) > 0;
  const padH = soft ? (padThickness ?? ((ctx.sink || 0) > 0 ? Math.max(0.04, ctx.sink * 3) : undefined)) : undefined;

  // Exclude near-vertical walls/spindles/backrests (`|ny| < 0.35`) so they never lift `top(x, z)`.
  const topR = raster(tris, 2, 1, Z0, NZ, ctx.seatY - 0.16, ctx.seatY + 0.12, 0.35), low = ctx.seatY + 0.08, backTris = [];
  for (let t = 0; t < tris.length; t += 9) if (Math.max(tris[t + 1], tris[t + 4], tris[t + 7]) > low) for (let k = 0; k < 9; k++) backTris.push(tris[t + k]);
  const backR = raster(backTris, 1, 2, low, 113, -1.2, 0.04);

  // Measure undilated `[rear, front]` and backrest height (`>= 16 cm` over seat = real backrest).
  let rear = Infinity, front = -Infinity, backTopY = -Infinity;
  const iA = Math.round((-0.11 - X0) / CELL), iB = Math.round((0.11 - X0) / CELL);
  for (let j = 0; j < NZ; j++) for (let i = iA; i <= iB; i++) {
    if (topR.raw[j * NX + i] > ctx.seatY - 0.05) { const z = Z0 + j * CELL; if (z < rear) rear = z; if (z > front) front = z; break; }
  }
  if (!Number.isFinite(front)) front = ctx.frontAhead ?? 0.2;
  if (!Number.isFinite(rear)) rear = -Math.max(0.15, (ctx.seatDepth ?? 0.4) - front);
  const bA = Math.round((-0.14 - X0) / CELL), bB = Math.round((0.14 - X0) / CELL);
  for (let j = 0; j < backR.nb; j++) for (let i = bA; i <= bB; i++) {
    if (backR.raw[j * NX + i] > -0.85) { const y = low + j * CELL; if (y > backTopY) backTopY = y; break; }
  }
  const hasBack = backTopY >= ctx.seatY + 0.16;

  const armTopAt = (x, z, refY) => {
    let best = Infinity; const oy = refY + 0.08;
    for (let t = 0; t < tris.length; t += 9) {
      if (Math.min(tris[t], tris[t + 3], tris[t + 6]) > x || Math.max(tris[t], tris[t + 3], tris[t + 6]) < x) continue;
      if (Math.min(tris[t + 2], tris[t + 5], tris[t + 8]) > z || Math.max(tris[t + 2], tris[t + 5], tris[t + 8]) < z) continue;
      const d = rayTriangle(x, oy, z, 0, -1, 0, tris, t);
      if (d > 0 && d < best && oy - d >= refY - 0.09) best = d;
    }
    return best < Infinity ? oy - best : null;
  };
  const _min = [0, 0, 0], _max = [0, 0, 0];
  const hitsCapsule = (a, b, r, ignoreBelowY = -Infinity) => {
    const rad = Math.max(0.005, r * 0.68);
    if (Math.max(a[0], b[0]) + rad < xMin || Math.min(a[0], b[0]) - rad > xMax || Math.max(a[1], b[1]) + rad < yMin || Math.min(a[1], b[1]) - rad > yMax || Math.max(a[2], b[2]) + rad < zMin || Math.min(a[2], b[2]) - rad > zMax) return false;
    for (let k = 0; k <= 5; k++) {
      const f = k / 5, px = lerp(a[0], b[0], f), py = lerp(a[1], b[1], f), pz = lerp(a[2], b[2], f);
      _min[0] = px - rad; _min[1] = Math.max(py - rad, ignoreBelowY); _min[2] = pz - rad;
      _max[0] = px + rad; _max[1] = py + rad; _max[2] = pz + rad;
      if (_max[1] <= _min[1]) continue;
      for (let t = 0; t < tris.length; t += 9) {
        if (Math.max(tris[t], tris[t + 3], tris[t + 6]) < _min[0] || Math.min(tris[t], tris[t + 3], tris[t + 6]) > _max[0]) continue;
        if (Math.max(tris[t + 1], tris[t + 4], tris[t + 7]) < _min[1] || Math.min(tris[t + 1], tris[t + 4], tris[t + 7]) > _max[1]) continue;
        if (Math.max(tris[t + 2], tris[t + 5], tris[t + 8]) < _min[2] || Math.min(tris[t + 2], tris[t + 5], tris[t + 8]) > _max[2]) continue;
        if (triangleAABBIntersect(tris, t, _min, _max)) return true;
      }
    }
    return false;
  };

  let topMax = -Infinity, backMax = -Infinity;
  for (let i = 0; i < topR.grid.length; i++) if (topR.grid[i] > topMax) topMax = topR.grid[i];
  for (let i = 0; i < backR.grid.length; i++) if (backR.grid[i] > backMax) backMax = backR.grid[i];
  const profile = {
    sig, top: topR.fn, back: backR.fn, armTopAt, hitsCapsule,
    topGrid: topR.grid, backGrid: backR.grid, topZ0: Z0, topNZ: NZ, backNB: backR.nb,
    topMax: topMax + 0.005, backMax: backMax + 0.005, x0: X0, nx: NX, cell: CELL,
    rear, front, y: ctx.seatY, low, backTopY, hasBack, material, padThickness: padH, soft, sink: ctx.sink || 0,
    halfW: Math.max(0.24, Math.min(0.45, Math.max(Math.abs(xMin), Math.abs(xMax)))),
    box: [
      Number.isFinite(xMin) ? xMin - 0.04 : -0.45, Number.isFinite(yMin) ? yMin - 0.04 : 0, Number.isFinite(zMin) ? zMin - 0.04 : -0.6,
      Number.isFinite(xMax) ? xMax + 0.04 : 0.45, Number.isFinite(yMax) ? yMax + 0.06 : 1.2, Number.isFinite(zMax) ? zMax + 0.04 : 0.6,
    ],
  };
  profiles.set(ctx, profile);
  return profile;
}

/** Registers a seat on `figure.seats` so `clothing.js` drapes coats and thighs onto the nearest seat. */
export function rememberSeat(figure, ctx) {
  const seats = (figure.seats ??= new Map()), prof = seatProfile(ctx);
  const known = seats.get(ctx.place);
  if (known && known.ctx === ctx && known.sig === prof.sig) return;
  ctx.place.updateWorldMatrix(true, false);
  seats.set(ctx.place, { ...prof, ctx, from: ctx.place.matrixWorld.clone().invert().multiply(ctx.placeToWorld) });
}

/** Hip height at which the pelvis rests on the drawn seat at forward offset `z`. */
export function hipHeight(figure, ctx, z) {
  const prof = seatProfile(ctx), s = figure.dims.scale;
  let h = -Infinity;
  for (const x of [-0.09, 0, 0.09]) for (let d = -0.08; d <= 0.0801; d += 0.02) {
    const t = prof.top(x * s, clamp(z + d * s, prof.rear, prof.front));
    if (t > -Infinity) h = Math.max(h, t + 0.095 * s * Math.sqrt(1 - (d / 0.125) ** 2));
  }
  return (Number.isFinite(h) ? h : ctx.seatY + 0.095 * s) - seatSink(figure, ctx, z) - buttockYield(figure);
}

/** Signed air between clothed back (`height >= minH`) and drawn backrest; negative = inside. */
function backGap(figure, ctx, z, y, lean, minH = 0) {
  const prof = seatProfile(ctx), s = figure.dims.scale, build = figure.build || 1, a = shareLean(lean);
  let least = Infinity;
  for (const [h, r0, rx0] of BACK_PROFILE) {
    if (h < minH) continue;
    const sc = h <= 0.46 ? build : 1, rz = r0 * sc, rx = rx0 * sc;
    const hLow = Math.min(h, RIG.lumbarY), hHigh = Math.max(0, h - RIG.lumbarY);
    const p1 = a.hips + 0.42 * a.spine, p2 = a.hips + a.spine, p = hHigh > 0 ? p2 : p1;
    const c1 = hLow * Math.cos(p1) + hHigh * Math.cos(p2), s1 = hLow * Math.sin(p1) + hHigh * Math.sin(p2);
    const sinP = Math.sin(p), cosP = Math.cos(p);
    for (const x of [-0.14, -0.07, 0, 0.07, 0.14]) {
      const u = x / rx;
      if (u * u >= 0.96) continue;
      const r = rz * Math.sqrt(1 - u * u), py = y + s * (c1 + r * sinP);
      if (py <= prof.low) continue;
      const b = prof.back(x * s, py);
      if (b > -Infinity) least = Math.min(least, z + s * (s1 - r * cosP) - b);
    }
  }
  return least;
}

/** Bisects trunk lean to a real backrest; `null` if unreachable, `NaN` if inside at `-4°`. */
function leanTo(figure, ctx, z, y, most) {
  if (!seatProfile(ctx).hasBack) return null;
  let lo = -4 * DEG, hi = most;
  if (backGap(figure, ctx, z, y, lo, 0) < 0) return NaN;
  if (backGap(figure, ctx, z, y, hi, 0.10) > 0.004) return null;
  for (let i = 0; i < 12; i++) { const m = 0.5 * (lo + hi); if (backGap(figure, ctx, z, y, m, 0) > 0.0004) lo = m; else hi = m; }
  return backGap(figure, ctx, z, y, lo, 0.10) <= 0.008 ? lo : null;
}

const footPose = (ctx, x, z, side, heel) => ({
  pos: atPlace(ctx.root, x, 0, z), yaw: ctx.root.yaw + side * 0.07, pitch: heel, toeBend: heel, planted: true, rocker: 2, anklePos: null,
});
const airFoot = (ctx, fig, x, y, z, side, pitch, spread = 0.07) => ({
  pos: atPlace(ctx.root, x, Math.max(0, y - fig.dims.ankle), z), yaw: ctx.root.yaw + side * spread,
  pitch, toeBend: 0, planted: false, rocker: 0, anklePos: atPlace(ctx.root, x, y, z),
});

/** Evaluates thigh seat depth, shin solid clearance, knee height, leg stretch ratio, and how far the ankles are behind the knees. */
export function legsAt(figure, ctx, pose, low = 1, ignoreRail = false, shinScale = 0.068) {
  const prof = seatProfile(ctx), s = figure.dims.scale, fill = 0.94 + 0.06 * figure.build;
  const shinFilter = ignoreRail ? (o) => !/footBar/i.test(o.name) : null;
  let deep = -Infinity, shin = Infinity, knee = 0, stretch = 0, tuck = -Infinity;
  for (let i = 0; i < 2; i++) {
    const l = predictLegLocal(figure, pose, i), cosH = Math.max(0.5, Math.hypot(l.upperDir[0], l.upperDir[2]));
    for (let k = 1; k <= 12; k++) {
      const t = k / 12, r0 = t < 0.20 ? lerp(0.082, 0.089, t / 0.20) : t < 0.45 ? lerp(0.089, 0.090, (t - 0.20) / 0.25) : lerp(0.090, 0.0735, (t - 0.45) / 0.55);
      const z = lerp(l.hip[2], l.knee[2], t);
      const d = prof.top(lerp(l.hip[0], l.knee[0], t), z) - seatYield(figure, ctx, z) + (r0 * fill * s) / cosH - lerp(l.hip[1], l.knee[1], t);
      if (d > deep) deep = d;
    }
    const c = capsuleClearanceAgainst(...lerp3(l.knee, l.ankle, 0.12), ...lerp3(l.knee, l.ankle, low), shinScale * fill * s, ctx.allSolids, shinFilter).clearance;
    if (c < shin) shin = c;
    tuck = Math.max(tuck, l.knee[2] - l.ankle[2]);
    knee = Math.max(knee, l.knee[1] + 0.08 * s);
    stretch = Math.max(stretch, Math.hypot(l.ankle[0] - l.hip[0], l.ankle[1] - l.hip[1], l.ankle[2] - l.hip[2]) / figure.dims.legReach);
  }
  return { deep, shin, knee, stretch, tuck };
}

/** Places both feet in `mode` (`'flat' | 'heels' | 'rung' | 'hang'`) keeping thighs and shins clear. */
function placeFeet(figure, ctx, pose, mode, footForward = null) {
  const s = figure.dims.scale, d = figure.dims, overBoot = Boolean(figure.footwear?.over);
  const w = (overBoot ? 0.112 : 0.10) * s, prof = seatProfile(ctx);
  const hx = pose.hips.dx, hz = pose.hips.dz, under = ctx.table?.underApronY ?? null;
  const good = (l, most = Infinity) => l.tuck <= most && l.deep <= 0 && l.shin >= 0.002 && l.stretch < 0.985 && !(under && l.knee > under - 0.005);
  const set = (make, low = 1, ignoreRail = false, shinScale = 0.068) => {
    for (let i = 0; i < 2; i++) pose.feet[i] = make(i ? 1 : -1);
    return legsAt(figure, ctx, pose, low, ignoreRail, shinScale);
  };
  if (mode === 'rung') {
    const f = ctx.footRail;
    if (!f || f.y > ctx.seatY - 0.20 * s) return false;
    const widths = overBoot
      ? [Math.min(0.125 * s, 0.42 * f.width), Math.min(w, 0.35 * f.width), 0.075 * s]
      : [Math.min(w, 0.35 * f.width), 0.068 * s, 0.056 * s];
    const rungShin = overBoot ? 0.068 : 0.052;
    for (const contact of [RIG.ball, 0.10, 0.07, 0.04, 0.01]) for (const deg of [0, 8, 16, 24, 30]) {
      const heel = deg * DEG, along = contact * s * Math.cos(heel) - d.ankle * Math.sin(heel);
      const ay = f.y + 0.006 + d.ankle * Math.cos(heel) + contact * s * Math.sin(heel), az = f.z - along;
      for (const fx of widths) {
        const l = set((sd) => airFoot(ctx, figure, hx + sd * fx, ay, az, sd, heel, 0.04), 0.88, true, rungShin);
        if (good(l) && l.knee <= pose.hips.dy + 0.14 * s) return true;
      }
    }
    return false;
  }
  if (mode === 'hang') {
    for (const k of [0.40, 0.44, 0.48, 0.52, 0.56, 0.60]) for (const drop of [0.44, 0.40, 0.36, 0.32]) {
      const ay = pose.hips.dy - drop * s, az = Math.max(hz + k * s, prof.front + 0.085 * s);
      if (ay - d.ankle >= 0.015 && good(set((sd) => airFoot(ctx, figure, hx + sd * w, ay, az, sd, 0.30)))) return true;
    }
    return false;
  }
  // Under a long hem the calves stay ahead of the knees if they can, out of the cloth that falls behind them.
  for (const most of hemOf(figure) < -0.30 ? [-0.02 * s, Infinity] : [Infinity]) for (const heel of (mode === 'flat' ? [0] : [8, 16, 24, 30, 35].map((x) => x * DEG))) {
    const z0 = Math.max(hz + 0.28 * s, prof.front + 0.02 * s);
    if (footForward != null && heel === 0 && footForward >= z0 - 0.03 * s && good(set((sd) => footPose(ctx, hx + sd * w, footForward, sd, 0)))) return true;
    for (let k = 0; k < 15; k++) if (good(set((sd) => footPose(ctx, hx + sd * w, z0 + (0.03 * k - 0.10 * Math.sin(heel)) * s, sd, heel)), most)) return true;
  }
  return false;
}

/** Max penetration (m) of lower upper-arm and forearm into clothed trunk (`clothing.js` contour). */
function armTrunkDepth(figure, pose, arm) {
  const s = figure.dims.scale, h = pose.hips, build = figure.build || 1, { qLum, qThor } = predictTorsoAndShoulder(figure, pose, 0);
  const bx = h.dx || 0, by = h.dy || 0, bz = h.dz || 0;
  _v.set(0, (RIG.lumbarY + (pose.chestLift || 0) / s) * s, 0).applyQuaternion(qLum);
  const tx = bx + _v.x, ty = by + _v.y, tz = bz + _v.z, invLum = _q0.copy(qLum).invert(), invThor = _q1.copy(qThor).invert();
  const hem = hemOf(figure), isOver = hem < -0.30, isLong = hem < -0.15, sh = arm.shoulder, shSkip = 0.170 * s;
  let maxDepth = 0;
  const checkPt = (pt, armR) => {
    if (Math.hypot(pt[0] - sh[0], pt[1] - sh[1], pt[2] - sh[2]) < shSkip) return;
    _v.set(pt[0] - bx, pt[1] - by, pt[2] - bz).applyQuaternion(invLum);
    let yRig = _v.y / s;
    if (yRig > RIG.lumbarY) { _v.set(pt[0] - tx, pt[1] - ty, pt[2] - tz).applyQuaternion(invThor); yRig = RIG.lumbarY + _v.y / s; }
    if (yRig < -0.35 || yRig > 0.50) return;
    const baseW = yRig > 0.28 ? lerp(0.173, 0.201, clamp((yRig - 0.28) / 0.18, 0, 1))
      : yRig > 0.11 ? 0.166 + (isOver ? 0.012 : 0) : 0.175 + (isLong ? 0.010 + 0.012 * clamp(-yRig / 0.30, 0, 1) : 0);
    const rx = baseW * build * s, rz = rx * (yRig > 0.10 ? 0.67 : 0.73);
    const q = Math.hypot(_v.x / rx, _v.z / rz), g = Math.hypot(_v.x / (rx * rx), _v.z / (rz * rz)) || 1;
    const depth = armR - (q > 1e-6 ? ((q - 1) * q) / g : -rz);
    if (depth > maxDepth) maxDepth = depth;
  };
  for (const t of [0.65, 0.85, 1.0]) checkPt(lerp3(arm.shoulder, arm.elbow, t), 0.053 * s);
  for (let k = 1; k <= 4; k++) checkPt(lerp3(arm.elbow, arm.wrist, k / 4), 0.048 * s);
  return maxDepth;
}

/** Nearest tabletop edge Z at lateral coordinate `x` (handles curved kidney/round tables). */
function tableEdgeZ(ctx, x) {
  let edgeZ = ctx.table.nearZ;
  for (const o of ctx.allSolids) {
    if (o.companion && o.maxY >= ctx.table.topY - 0.06 && o.maxY <= ctx.table.topY + 0.02 && o.minX <= x + 0.05 && o.maxX >= x - 0.05 && o.minZ < edgeZ) edgeZ = o.minZ;
  }
  return edgeZ;
}

/** Palm position and wrist angles on `'table'`, `'arm'`, or thigh (`'thigh'` / `'thigh_in'` / `0..1`). */
function spotOn(figure, pose, ctx, i, kind, t) {
  const s = figure.dims.scale, side = i ? 1 : -1;
  if (kind === 'table') {
    const tb = ctx.table, { shoulder } = predictTorsoAndShoulder(figure, pose, i);
    const tx = pose.hips.dx + side * clamp(Math.abs(shoulder[0] - pose.hips.dx) * 0.88, 0.14 * s, 0.22 * s), edgeZ = tableEdgeZ(ctx, tx);
    return { p: [tx, tb.topY + 0.027 * s, edgeZ + lerp(0.05, 0.30, t) * s], pitch: 0, yaw: -side * 0.10, edgeZ };
  }
  if (kind === 'arm') {
    const rest = ctx.armRests[i], { shoulder } = predictTorsoAndShoulder(figure, pose, i);
    const inset = Math.min(Math.max(0, (rest.width - 0.06) * 0.30), Math.max(0, side * (rest.x - shoulder[0]) - 0.06 * s));
    const ax = rest.x - side * inset, az = rest.z + rest.depth * (0.90 * t - 0.45), ay = seatProfile(ctx).armTopAt(ax, az, rest.y);
    return ay == null ? null : { p: [ax, ay + 0.015 * s, az], pitch: 0, yaw: -side * 0.06, armY: ay };
  }
  const l = predictLegLocal(figure, pose, i), u = l.upperDir, n = Math.hypot(u[0] * u[1], 1 - u[1] * u[1], u[2] * u[1]) || 1;
  const lift = (lerp(0.090, 0.076, t) * (0.94 + 0.06 * figure.build) + (hemOf(figure) < -0.30 ? 0.034 : 0.020)) * s, pt = lerp3(l.hip, l.knee, t);
  const inFrac = typeof kind === 'number' ? kind : kind === 'thigh_in' ? 1 : 0;
  pt[0] += (-u[0] * u[1] * lift) / n + side * (1 - inFrac) * 0.016 * s;
  pt[1] += ((1 - u[1] * u[1]) * lift) / n;
  pt[2] += (-u[2] * u[1] * lift) / n;
  return { p: pt, pitch: -Math.asin(clamp(u[1], -1, 1)), yaw: Math.atan2(u[0], u[2]) - side * (ctx.armRests[i] ? 0.08 : 0.16) }; // turned in, if there is room for the elbow
}

/** Writes resolved hand placement `{ kind, t, swivel, inward }` onto `pose.hands[i]`. */
export function putHand(figure, pose, ctx, i, { kind, t, swivel, inward = 0 }) {
  const mode = kind === 'thigh' ? (typeof inward === 'number' ? inward : inward ? 1 : 0) : kind;
  const c = spotOn(figure, pose, ctx, i, mode, t) ?? spotOn(figure, pose, ctx, i, 0, 0.65);
  Object.assign(pose.hands[i], {
    pos: atPlace(pose.root, ...c.p), quat: handQuat(pose.root.yaw, c.pitch, c.yaw, 0),
    hold: 1, swivel, roll: 0, floor: null, shape: kind === 'thigh' ? HAND_SOFT : HAND_PRESETS.rest_flat,
  });
}

/** Places hand `i` by strict rules (no scores): table -> armrest (elbow outside trunk) -> thigh. */
export function layHand(figure, pose, ctx, i, { allowArmRest = true, allowTable = true, preferNear = false } = {}) {
  const s = figure.dims.scale, side = i ? 1 : -1, fill = 0.94 + 0.06 * figure.build;
  const relaxed = Math.abs((figure.standingSwivel ?? 0) + 0.08) < 0.05, { shoulder, qThor } = predictTorsoAndShoulder(figure, pose, i);
  const invThor = qThor.clone().invert();
  const rest = allowArmRest ? ctx.armRests[i] : null;
  const hasTable = Boolean(allowTable && ctx.table && ctx.table.topY <= shoulder[1] - 0.04 * s && ctx.table.topY >= pose.hips.dy - 0.06 * s);
  const kinds = hasTable ? ['table', 'thigh', 'thigh_in'] : rest ? ['arm', 'thigh', 'thigh_in'] : ['thigh', 'thigh_in'];
  const neutralSw = relaxed ? 0 : -0.42;
  const swivelsA = relaxed ? [0, 0.16, -0.10, 0.32, -0.24] : [-0.42, -0.28, -0.58];
  const swivelsB = relaxed ? [0.48, 0.68, 0.84, -0.38] : [-0.72, -0.14, 0.10];
  const prof = seatProfile(ctx), compSolids = ctx.allSolids.filter((o) => o.companion);

  const tryKind = (kind, minClear, maxCoat, useMesh = false, swivels = swivelsA) => {
    const ts = kind === 'table' ? [0.45, 0.30, 0.60, 0.15, 0.75, 0.90, 1.0, 0.0]
      : kind === 'arm' ? [0.95, 0.82, 0.68, 0.52, 0.36]
        : preferNear ? [0.56, 0.64, 0.72, 0.80, 0.88, 0.94, 0.98, 0.48, 0.40, 0.32]
          : [0.72, 0.80, 0.88, 0.94, 0.98, 0.64, 0.56, 0.48, 0.40, 0.32];
    for (const t of ts) {
      const c = spotOn(figure, pose, ctx, i, kind, t);
      if (!c || Math.hypot(c.p[0] - shoulder[0], c.p[1] - shoulder[1], c.p[2] - shoulder[2]) > (kind === 'table' || kind === 'arm' ? 0.97 : 1.03) * figure.dims.armReach) continue;
      const armY = c.armY ?? rest?.y ?? 0;
      const armTopFilter = (o) => !(kind === 'table' && o.companion && o.maxY <= ctx.table.topY + 0.005 && o.maxY >= ctx.table.topY - 0.05)
        && !(kind === 'arm' && Math.abs(o.maxY - armY) < 0.06 && o.minX <= c.p[0] + 0.08 && o.maxX >= c.p[0] - 0.08 && o.maxY <= armY + 0.04);
      for (const swivel of swivels) {
        const a = predictArmLocal(figure, pose, i, c.p, { swivel, pitch: c.pitch, localYaw: c.yaw });
        if (a.elbow[1] > shoulder[1] - 0.10 * s || a.elbow[2] < shoulder[2] - 0.16 * s) continue;
        if (kind === 'arm') {
          if (a.elbow[1] < armY + 0.032 * s || a.wrist[2] < a.elbow[2] + 0.06 * s) continue;
          _v.set(a.elbow[0] - shoulder[0], a.elbow[1] - shoulder[1], a.elbow[2] - shoulder[2]).applyQuaternion(invThor);
          const vLen = _v.length() || 1;
          if (_v.z < -0.22 * s || (side * _v.x) / vLen > Math.sin(44 * DEG) || Math.atan2(-_v.z, -_v.y) > 48 * DEG) continue;
        }
        if (kind === 'table') {
          const edgeZ = c.edgeZ ?? ctx.table.nearZ, f = clamp((edgeZ - a.elbow[2]) / Math.max(1e-4, a.wrist[2] - a.elbow[2]), 0, 1);
          if (lerp(a.elbow[1], a.wrist[1], f) < ctx.table.topY + 0.036 * s || (a.elbow[2] > edgeZ - 0.02 * s && a.elbow[1] < ctx.table.topY + 0.024 * s)) continue;
        }
        if (armTrunkDepth(figure, pose, a) > maxCoat) continue;
        const uStart = lerp3(a.shoulder, a.elbow, useMesh ? 0.25 : 0.12), uEnd = kind === 'arm' ? lerp3(a.shoulder, a.elbow, 0.80) : a.elbow;
        const solids = useMesh ? compSolids : ctx.allSolids, filt = useMesh || kind === 'arm' ? armTopFilter : null;
        if (useMesh) {
          const ignY = kind === 'arm' ? armY + 0.01 : -Infinity;
          if (prof.hitsCapsule(uStart, uEnd, 0.048 * fill * s, ignY) || prof.hitsCapsule(a.elbow, a.wrist, 0.038 * fill * s, ignY)) continue;
        }
        if (solids.length && Math.min(
          capsuleClearanceAgainst(...uStart, ...uEnd, 0.056 * fill * s, solids, filt).clearance,
          capsuleClearanceAgainst(...a.elbow, ...a.wrist, 0.044 * fill * s, solids, filt).clearance,
        ) < minClear) continue;
        return { kind: kind === 'thigh_in' ? 'thigh' : kind, t, swivel, inward: kind === 'thigh_in' };
      }
    }
    return null;
  };

  const cleanTiers = [
    [0.002 * s, 0.018 * s, false, [neutralSw]], [0.002 * s, LIMIT.armInCoat * s, false, swivelsA], [0.002 * s, 0.019 * s, false, swivelsA],
    [0.002 * s, LIMIT.armInCoat * s, false, swivelsB], [0.002 * s, 0.019 * s, false, swivelsB],
    [0.002 * s, 0.018 * s, true, [neutralSw]], [0.002 * s, LIMIT.armInCoat * s, true, swivelsA],
    [0.002 * s, 0.022 * s, true, [neutralSw]], [0.002 * s, 0.019 * s, true, swivelsA], [0.002 * s, 0.020 * s, true, swivelsB],
  ];
  let picked = null;
  for (const kind of kinds) { for (const t of cleanTiers) { picked = tryKind(kind, ...t); if (picked) break; } if (picked) break; }
  if (!picked) for (const t of [[-0.004 * s, 0.020 * s, false, swivelsA], [-0.014 * s, 0.021 * s, false, swivelsA]]) {
    for (const kind of ['thigh', 'thigh_in']) { picked = tryKind(kind, ...t); if (picked) break; } if (picked) break;
  }
  picked ??= { kind: 'thigh', t: 0.94, swivel: neutralSw, inward: false };
  putHand(figure, pose, ctx, i, picked);
  return picked;
}

/** Solves how `figure` sits on `ctx` (`'settled'` leans when reachable, `'upright'` sits ready to rise). */
export function fitSeat(figure, ctx, {
  goal = 'settled', armRest = goal === 'upright' ? 'none' : 'both', slouch = 0, extraRecline = 0, footForward = null,
} = {}) {
  rememberSeat(figure, ctx);
  const s = figure.dims.scale, prof = seatProfile(ctx);
  const rawFar = Math.max(prof.rear + LIMIT.behindEdge * s, prof.front - LIMIT.behindEdge * s);
  const far = ctx.table ? Math.max(prof.rear + LIMIT.behindEdge * s, Math.min(rawFar, ctx.table.nearZ - 0.23 * s)) : rawFar;
  const minZ = Math.min(far, prof.rear + LIMIT.behindEdge * s), gap = (RIG.hipX + 0.09) * s + 0.008;
  const loX = ctx.clearRightX > -Infinity ? ctx.clearRightX + gap : -Infinity, hiX = ctx.clearLeftX < Infinity ? ctx.clearLeftX - gap : Infinity;
  const dx = clamp(loX <= hiX ? clamp(0, loX, hiX) : 0.5 * (loX + hiX), -0.06 * s, 0.06 * s);
  const pose = figure.restPose(ctx.root, { posture: 'seated', seatHeight: ctx.seatY });
  const finish = (fit) => {
    fit.on = [0, 1].map((i) => layHand(figure, fit.pose, ctx, i, {
      allowArmRest: armRest === 'both' || (armRest === 'right' && i === 0) || (armRest === 'left' && i === 1),
      allowTable: goal === 'settled', preferNear: goal === 'upright' || (i === 1 && !ctx.armRests[1]), // not both hands at the same place
    }));
    const [right, left] = fit.on;
    if (right.kind === 'thigh' && left.kind === 'thigh' && right.t === left.t && !ctx.armRests[1]) putHand(figure, fit.pose, ctx, 1, Object.assign(left, { t: left.t + (left.t > 0.8 ? -0.12 : 0.12), inward: 0.5 }));
    return fit;
  };
  const sweep = (from, to, feet, lean) => {
    const start = Math.max(minZ, from), end = Math.min(far, to);
    if (end < start - 1e-6) return null;
    const n = Math.max(1, Math.ceil((end - start) / (0.015 * s)));
    for (let k = 0; k <= n; k++) {
      const z = lerp(start, end, k / n);
      if (prof.top(dx, z) < ctx.seatY - 0.05 || prof.top(dx, z - 0.05 * s) < ctx.seatY - 0.05) continue;
      const y = hipHeight(figure, ctx, z);
      const a = typeof lean === 'number' ? (backGap(figure, ctx, z, y, lean, 0) >= 0 ? lean : NaN) : leanTo(figure, ctx, z, y, lean.most);
      if (a === null || Number.isNaN(a)) continue;
      setTrunk(pose, dx, y, z, a);
      if (placeFeet(figure, ctx, pose, feet, footForward)) return { pose, feet, back: typeof lean !== 'number', z, lean: a };
    }
    return null;
  };

  const on = { most: Math.min(40 * DEG, LIMIT.lean + extraRecline) };
  const deep = { most: Math.min(42 * DEG, Math.max(LIMIT.leanDeep, (ctx.backPitch || 0) + 12 * DEG) + extraRecline) };
  const freeLean = goal === 'settled' ? -5 * DEG : 0;
  const startBack = slouch > 0 ? Math.min(far, minZ + 0.08 * s * slouch) : minZ;
  if (goal === 'settled' && prof.hasBack) {
    for (const [feet, lean] of [['flat', on], ['heels', on], ['flat', deep], ['heels', deep]]) { const f = sweep(startBack, far, feet, lean); if (f) return finish(f); }
  }
  const high = Boolean(goal === 'settled' && ctx.footRail && !ctx.table && ctx.seatY > (RIG.ankleY + RIG.shin - 0.07 + 0.21) * s);
  const modes = high ? ['rung', 'flat', 'heels', 'hang'] : goal === 'upright' ? ['flat', 'heels', 'hang', 'rung'] : ['flat', 'heels', 'rung', 'hang'];
  if (goal === 'upright' && prof.soft && prof.top(dx, far) > ctx.seatY + 0.025) {
    const f = sweep(Math.max(minZ, -0.04 * s), Math.min(far, 0.08 * s), 'flat', freeLean);
    if (f) return finish(f);
  }
  for (const feet of modes) { const f = sweep(Math.max(minZ, 0), far, feet, freeLean); if (f) return finish(f); }
  const fallbackZ = clamp(0, minZ, far);
  setTrunk(pose, dx, hipHeight(figure, ctx, fallbackZ), fallbackZ, 0);
  placeFeet(figure, ctx, pose, 'hang');
  return finish({ pose, feet: 'hang', back: false, z: fallbackZ, lean: 0 });
}

/** Blends solver parameters between two fits on one seat so pelvis and hands keep contact cleanly. */
export function betweenFits(figure, ctx, a, b, u) {
  const q = smooth5(u), s = figure.dims.scale, z = lerp(a.z, b.z, q);
  const pose = figure.restPose(ctx.root, { posture: 'seated', seatHeight: ctx.seatY });
  const scootLift = Math.abs(b.z - a.z) > 0.02 * s ? 0.014 * s * Math.sin(Math.PI * q) : 0;
  setTrunk(pose, lerp(a.pose.hips.dx, b.pose.hips.dx, q), hipHeight(figure, ctx, z) + scootLift, z, lerp(a.lean, b.lean, q));
  for (let i = 0; i < 2; i++) {
    const w = smooth5(u * 1.5 - i * 0.5), fa = a.pose.feet[i], fb = b.pose.feet[i];
    const A = predictLegLocal(figure, a.pose, i).ankle, B = predictLegLocal(figure, b.pose, i).ankle, far = Math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2]);
    if (far < 0.002 || w <= 0 || w >= 1) {
      const src = w >= 1 ? fb : fa;
      pose.feet[i] = { ...src, pos: src.pos.slice(), anklePos: src.anklePos ? src.anklePos.slice() : null };
    } else {
      const p = lerp3(A, B, w); p[1] += Math.min(0.03 * s, 0.5 * far) * Math.sin(Math.PI * w);
      pose.feet[i] = { ...fa, pos: atPlace(ctx.root, p[0], Math.max(0, p[1] - figure.dims.ankle), p[2]), anklePos: atPlace(ctx.root, ...p), pitch: lerp(fa.pitch || 0, fb.pitch || 0, w), toeBend: 0, planted: false, rocker: 0 };
    }
    const ha = a.on[i], hb = b.on[i], hMix = lerp(a.pose.hands[i].hold ?? 1, b.pose.hands[i].hold ?? 1, q);
    if (ha.kind === hb.kind) {
      putHand(figure, pose, ctx, i, { kind: ha.kind, t: lerp(ha.t, hb.t, q), swivel: lerp(ha.swivel, hb.swivel, q), inward: lerp(ha.inward ? 1 : 0, hb.inward ? 1 : 0, q) });
      pose.hands[i].hold = hMix;
    } else {
      const other = { ...pose, hands: pose.hands.map((x) => ({ ...x })) };
      putHand(figure, pose, ctx, i, ha); putHand(figure, other, ctx, i, hb);
      pose.hands[i].pos = lerp3(pose.hands[i].pos, other.hands[i].pos, q);
      pose.hands[i].pos[1] += 0.10 * s * Math.sin(Math.PI * q);
      pose.hands[i].swivel = lerp(ha.swivel, hb.swivel, q);
      pose.hands[i].hold = hMix;
      _q0.set(...pose.hands[i].quat).normalize(); _q1.set(...other.hands[i].quat).normalize();
      if (_q0.dot(_q1) < 0) _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w);
      _q0.slerp(_q1, q); pose.hands[i].quat = [_q0.x, _q0.y, _q0.z, _q0.w];
    }
  }
  return pose;
}

/** Lays `poseSitStand()` onto an upright fit so hips never drop below the drawn seat. */
export function overFit(figure, ctx, fit, pose, seated, hands) {
  const s = figure.dims.scale, w = seated, prof = seatProfile(ctx);
  pose.hips.dx = fit.pose.hips.dx * w;
  pose.hips.dz += fit.z * w;
  const lifted = pose.hips.dy + (fit.pose.hips.dy - ctx.seatY - figure.dims.seatDrop) * w;
  const minY = pose.hips.dz < prof.front + 0.10 * s ? hipHeight(figure, ctx, clamp(pose.hips.dz, prof.rear + 0.03 * s, prof.front - 0.03 * s)) : 0;
  pose.hips.dy = Math.max(lifted, minY);
  const k = smooth5(hands), relaxed = Math.abs((figure.standingSwivel ?? 0) + 0.08) < 0.05;
  const tuckW = (ctx.armRests[0] || ctx.armRests[1]) ? Math.max(w > 0 && w < 1 ? Math.sin(Math.PI * w) : 0, clamp((pose.spine?.pitch || 0) / 0.35, 0, 1)) : 0;
  const armTuck = tuckW > 0 ? (relaxed ? -0.18 : 0.18) * tuckW : 0;
  for (let i = 0; i < 2; i++) {
    const f = fit.pose.feet[i], free = { ...pose.hands[i], pos: pose.hands[i].pos.slice(), quat: null };
    pose.feet[i] = { ...f, pos: f.pos.slice(), anklePos: f.anklePos ? f.anklePos.slice() : null, pitch: (f.pitch || 0) * w, toeBend: (f.toeBend || 0) * w };
    putHand(figure, pose, ctx, i, fit.on[i]);
    const on = pose.hands[i];
    if (k < 1) {
      pose.hands[i] = { ...on, pos: lerp3(free.pos, on.pos, k), swivel: lerp(free.swivel, on.swivel, k) + armTuck, roll: lerp(free.roll || 0, 0, k), hold: k, shape: blendHandShape(free.shape, on.shape, k) };
    } else if (armTuck) on.swivel = (on.swivel || 0) + armTuck;
  }
  return pose;
}
