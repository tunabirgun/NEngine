/**
 * NEngine Sitting Leg Solver & Worn-Shoe Geometry
 *
 * Deterministic coordinate-descent search that places seated legs, feet and pelvis for any
 * figure height, build, garment cut, worn shoe outline, and seat (library piece or measured
 * step/kerb/wall/cushion/floor). `measureLibrarySeat()` takes library seats as they are drawn (`seatProfile()`)
 * and with the place where this person settles (`fitSeat()`).
 *
 * Reuses `RIG` (`./figures.js`), `seatSpecOf` (`./motions.js`), `anchorsOf` (`../library/anchors.js`),
 * and `distSegmentSegmentSq` (Ericson 2004, §5.1.9).
 */

import * as T from '../core/three.js';
import { clamp, lerp } from '../core/math.js';
import { anchorsOf, anchorPoint } from '../library/anchors.js';
import { distSegmentSegmentSq } from '../validation/geometry.js';
import { RIG } from './figures.js';
import { seatSpecOf } from './motions.js';
import { hipHeight, seatProfile, seatYield } from './seat_fit.js';
import { seatContextOf, settledFit } from './seat_postures.js';

const RAD = Math.PI / 180;
const { sin, cos, min, max, hypot, abs, sqrt, acos, asin, atan2 } = Math;

export const LEG_AT = Object.freeze([0, 0.20, 0.45, 0.80, 1, 1.25, 1.60, 1.88, 2]);
export const LEG_W = Object.freeze([0.0820, 0.0890, 0.0900, 0.0800, 0.0735, 0.0745, 0.0665, 0.0600, 0.0610]);
export const KNEE_ROUND = 0.075;
export const KNEE_POINT = 0.010;
export const LEG_CLEAR = Object.freeze({ thighThigh: 0.84, thighKnee: 0.92, calfKnee: 0.92, shinShin: 0.96 });
export const MIN_PELVIS_MARGIN = 0.05;

/** Real-body minimum leg-pair center-distance ratio (`d / (rA + rB)`) by anatomical zone. */
export function minLegRatioFor(qa, qb) {
  const aT = qa < 0.86, bT = qb < 0.86;
  const aK = qa >= 0.86 && qa <= 1.14, bK = qb >= 0.86 && qb <= 1.14;
  const aC = qa > 1.14 && qa <= 1.52, bC = qb > 1.14 && qb <= 1.52;
  if (aT && bT) return LEG_CLEAR.thighThigh;
  if ((aT && (bK || bC)) || (bT && (aK || aC)) || (aC && bK) || (bC && aK)) return LEG_CLEAR.thighKnee;
  if ((aT && qb > 1.52) || (bT && qa > 1.52)) return 0.94;
  return LEG_CLEAR.shinShin;
}
const MAX_LEG_REACH = (RIG.thigh + RIG.shin) * 0.994;
export const LEG_SAMPLES = 21;

const _e = new T.Euler(0, 0, 0, 'YXZ');
const _v = new T.Vector3(), _v2 = new T.Vector3(), _bX = new T.Vector3(), _bY = new T.Vector3(), _bZ = new T.Vector3();
const _q = new T.Quaternion(), _q2 = new T.Quaternion(), _qInv = new T.Quaternion();
const _m = new T.Matrix4(), _m2 = new T.Matrix4();
const _shoeCache = new WeakMap(), _solveCache = new Map();
const _legBuf = [new Float64Array(LEG_SAMPLES * 5), new Float64Array(LEG_SAMPLES * 5)];
const _shoeWorld = [new Float64Array(96 * 3), new Float64Array(96 * 3)];

export function legRadiusAt(q, fill = 1, legCut = null) {
  const at = legCut?.at || LEG_AT, w = legCut?.width || LEG_W;
  let i = 0;
  while (i < at.length - 2 && q > at[i + 1]) i++;
  const raw = (w[i] + ((w[i + 1] - w[i]) * (q - at[i])) / (at[i + 1] - at[i])) * fill;
  // Over-the-trouser tall boots narrow the inner trouser leg (`legCut`), while the outer leather
  // shaft wraps the lower shin at ~68 mm radius; use the true outer silhouette for leg clearance.
  if (legCut && q > 1.18 && raw < 0.070) return max(raw, 0.070);
  return raw;
}

const _hems = new WeakMap();
export function effectiveHemOf(figure) {
  const known = figure.garments && _hems.get(figure.garments);
  if (known != null) return known;
  let hem = figure.garments?.hem ?? (figure.panels?.tailL ? -0.40 : -0.20);
  if (figure.panels?.apronFront) hem = min(hem, -0.36);
  const parts = figure.garments?.parts;
  if (parts) {
    for (let i = 0; i < parts.length; i++) {
      if (!/\.(garment|apron)$/.test(parts[i].name)) continue;
      const uv = parts[i].geometry?.attributes?.uv;
      if (!uv) continue;
      for (let k = 0; k < uv.count; k++) { const y = uv.getY(k); if (y < hem) hem = y; }
    }
  }
  if (figure.garments) _hems.set(figure.garments, hem);
  return hem;
}

export function hasApronOf(figure) {
  return Boolean(figure.panels?.apronFront || figure.garments?.parts?.some((m) => /\.apron$/.test(m.name)));
}

/** Extracts and caches the actual worn shoe outline of foot `i` (`0` right, `1` left) in `leg.end` space. */
export function shoeOutlineOf(figure, i) {
  let pair = _shoeCache.get(figure);
  const fwKey = figure.footwear ? figure.footwear.kind : 'default';
  if (pair && pair.key === fwKey) return pair.feet[i];

  figure.root.updateWorldMatrix(true, true);
  const feet = [0, 1].map((fi) => {
    const end = figure.legs[fi].end;
    end.updateWorldMatrix(true, true);
    const inv = _m.copy(end.matrixWorld).invert();
    const list = figure.footwear?.meshes?.[fi]?.length ? figure.footwear.meshes[fi] : [];
    if (!list.length) end.traverse((o) => { if (o.isMesh && o.visible) list.push(o); });

    const verts = [];
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (let mi = 0; mi < list.length; mi++) {
      list[mi].updateWorldMatrix(true, false);
      _m2.multiplyMatrices(inv, list[mi].matrixWorld);
      const pos = list[mi].geometry?.attributes?.position;
      if (!pos) continue;
      for (let k = 0; k < pos.count; k++) {
        _v.fromBufferAttribute(pos, k).applyMatrix4(_m2);
        verts.push(_v.x, _v.y, _v.z);
        if (_v.x < minX) minX = _v.x; if (_v.x > maxX) maxX = _v.x;
        if (_v.y < minY) minY = _v.y; if (_v.y > maxY) maxY = _v.y;
        if (_v.z < minZ) minZ = _v.z; if (_v.z > maxZ) maxZ = _v.z;
      }
    }
    if (!verts.length) { minX = -0.043; maxX = 0.043; minY = -0.096; maxY = 0.035; minZ = -0.052; maxZ = 0.190; }

    const boxes = [], pts = [], SLICES = 7, zSpan = max(1e-4, maxZ - minZ), capY = min(maxY, 0.045);
    for (let sl = 0; sl < SLICES; sl++) {
      const z0 = minZ + (sl / SLICES) * zSpan, z1 = minZ + ((sl + 1) / SLICES) * zSpan;
      let sx0 = Infinity, sx1 = -Infinity, sy0 = Infinity, sy1 = -Infinity, hit = false;
      for (let k = 0; k < verts.length; k += 3) {
        const vx = verts[k], vy = verts[k + 1], vz = verts[k + 2];
        if (vy > capY + 0.005 || vz < z0 - 1e-4 || vz > z1 + 1e-4) continue;
        hit = true;
        if (vx < sx0) sx0 = vx; if (vx > sx1) sx1 = vx; if (vy < sy0) sy0 = vy; if (vy > sy1) sy1 = vy;
      }
      if (!hit) continue;
      const xm = 0.5 * (sx0 + sx1), ym = 0.5 * (sy0 + sy1);
      pts.push(sx0, sy0, z0, sx1, sy0, z0, sx0, sy1, z0, sx1, sy1, z0);
      if (sl === SLICES - 1) pts.push(sx0, sy0, z1, sx1, sy0, z1, sx0, sy1, z1, sx1, sy1, z1, xm, ym, z1);
      else if (sl === 0) pts.push(xm, sy0, z0, xm, ym, z0);
      boxes.push([sx0, sy0, z0, sx1, sy1, z1]);
    }
    if (!boxes.length) boxes.push([minX, minY, minZ, maxX, capY, maxZ]);

    if (maxY > 0.055 && !figure.footwear?.over) {
      const bands = maxY > 0.16 ? 3 : 1;
      for (let b = 0; b < bands; b++) {
        const y0 = lerp(0.042, maxY, b / bands), y1 = lerp(0.042, maxY, (b + 1) / bands);
        let bx0 = Infinity, bx1 = -Infinity, bz0 = Infinity, bz1 = -Infinity;
        for (let k = 0; k < verts.length; k += 3) {
          const vx = verts[k], vy = verts[k + 1], vz = verts[k + 2];
          if (vy < y0 - 0.005 || vy > y1 + 0.005) continue;
          if (vx < bx0) bx0 = vx; if (vx > bx1) bx1 = vx; if (vz < bz0) bz0 = vz; if (vz > bz1) bz1 = vz;
        }
        if (!Number.isFinite(bx0)) continue;
        boxes.push([bx0, y0, bz0, bx1, y1, bz1]);
        const xm = 0.5 * (bx0 + bx1), zm = 0.5 * (bz0 + bz1);
        pts.push(bx0, y1, zm, bx1, y1, zm, xm, y1, bz0, xm, y1, bz1, bx0, y1, bz0, bx1, y1, bz1);
      }
    }
    return Object.freeze({ minX, maxX, minY, maxY, minZ, maxZ, boxes, pts: Float64Array.from(pts), count: pts.length / 3 });
  });

  pair = { key: fwKey, feet };
  _shoeCache.set(figure, pair);
  return feet[i];
}

// ── Single Exchangeable Seat Adapter ─────────────────────────────────────────

function emptySeat(root) {
  return {
    isPiece: false, piece: null, drawn: null, root, top: 0, sitTop: 0, front: 0, backZ: -0.5, depth: 0, width: 4, half: 2,
    open: false, hasBack: false, backPitch: 0, backTop: null, backFaceZ: -Infinity, sink: 0, legless: true,
    rail: null, armClearR: -Infinity, armClearL: Infinity, armRests: [null, null],
    tableUnderY: Infinity, tableTopY: -Infinity, tableNearZ: Infinity, solids: [], floorOnly: true, cacheKey: '',
  };
}

function transformSolids(piece, worldToPlace, companion = false) {
  const raw = piece?.userData?.nx?.furniture?.solids || [], toPlace = _m2.copy(worldToPlace).multiply(piece.matrixWorld), out = [];
  for (let i = 0; i < raw.length; i++) {
    const s = raw[i];
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
    for (let c = 0; c < 8; c++) {
      _v.set(c & 1 ? s.max[0] : s.min[0], c & 2 ? s.max[1] : s.min[1], c & 4 ? s.max[2] : s.min[2]).applyMatrix4(toPlace);
      if (_v.x < x0) x0 = _v.x; if (_v.x > x1) x1 = _v.x;
      if (_v.y < y0) y0 = _v.y; if (_v.y > y1) y1 = _v.y;
      if (_v.z < z0) z0 = _v.z; if (_v.z > z1) z1 = _v.z;
    }
    out.push({ name: s.name, minX: x0, minY: y0, minZ: z0, maxX: x1, maxY: y1, maxZ: z1, companion });
  }
  return out;
}

/** Samples the actual drawn top curve `(x(z), y(z), slope(z))` of one armrest mesh band in place-local coordinates. */
function sampleArmrestCurve(piece, worldToPlace, r, seatTop, backZ, front) {
  const halfW = max(0.065, (r.width || 0.04) * 1.25);
  const zLo = backZ - 0.02, zHi = front + 0.16;
  const step = 0.020;
  const nBins = max(4, Math.ceil((zHi - zLo) / step) + 1);
  const maxY = new Float64Array(nBins).fill(-Infinity);
  const sumX = new Float64Array(nBins);
  const cntX = new Int32Array(nBins);
  const yMin = seatTop + 0.06, yMax = max(r.y + 0.12, seatTop + 0.42);

  piece.traverse((obj) => {
    if (!obj.isMesh || !obj.visible) return;
    const pos = obj.geometry?.attributes?.position;
    if (!pos) return;
    obj.updateWorldMatrix(true, false);
    _m2.multiplyMatrices(worldToPlace, obj.matrixWorld);
    for (let k = 0; k < pos.count; k++) {
      _v.fromBufferAttribute(pos, k).applyMatrix4(_m2);
      if (abs(_v.x - r.x) > halfW || _v.y < yMin || _v.y > yMax || _v.z < zLo || _v.z > zHi) continue;
      const bi = clamp(Math.floor((_v.z - zLo) / step), 0, nBins - 1);
      if (_v.y > maxY[bi] - 0.015) {
        if (_v.y > maxY[bi]) maxY[bi] = _v.y;
        sumX[bi] += _v.x;
        cntX[bi]++;
      }
    }
  });

  // Collect populated bins near the rest anchor height (exclude vertical front/back posts and tall backrests).
  const valid = [];
  for (let b = 0; b < nBins; b++) {
    if (!Number.isFinite(maxY[b])) continue;
    if (maxY[b] < r.y - 0.09 || maxY[b] > r.y + 0.14) continue;
    valid.push({ z: zLo + (b + 0.5) * step, y: maxY[b], x: cntX[b] ? sumX[b] / cntX[b] : r.x });
  }
  if (valid.length < 2) {
    const d = r.depth || 0.24, z0 = r.z - d * 0.45, z1 = r.z + d * 0.45;
    return {
      x: r.x, y: r.y, z: r.z, depth: d, width: r.width || 0.05, zMin: z0, zMax: z1,
      topAt: (z) => (z >= z0 - 0.025 && z <= z1 + 0.025 ? r.y : null),
      xAt: () => r.x,
      slopeAt: () => 0,
    };
  }

  // Keep only the contiguous restable span containing (or nearest to) the armrest anchor `r.z`.
  let bestStart = 0, bestEnd = 0, curStart = 0;
  for (let i = 1; i <= valid.length; i++) {
    const broken = i === valid.length
      || (valid[i].z - valid[i - 1].z) > 0.075
      || abs((valid[i].y - valid[i - 1].y) / max(0.015, valid[i].z - valid[i - 1].z)) > 1.8;
    if (broken) {
      const span = [curStart, i - 1];
      const contains = valid[span[0]].z <= r.z + 0.06 && valid[span[1]].z >= r.z - 0.06;
      const prevContains = valid[bestStart].z <= r.z + 0.06 && valid[bestEnd].z >= r.z - 0.06;
      if ((contains && !prevContains) || (contains === prevContains && (span[1] - span[0]) > (bestEnd - bestStart))) {
        bestStart = span[0]; bestEnd = span[1];
      }
      curStart = i;
    }
  }
  const pts = valid.slice(bestStart, bestEnd + 1);
  const zMin = pts[0].z, zMax = pts[pts.length - 1].z;

  const sample = (z) => {
    if (pts.length === 1) return pts[0];
    const zc = clamp(z, zMin, zMax);
    let i = 0;
    while (i < pts.length - 2 && pts[i + 1].z < zc) i++;
    const a = pts[i], b = pts[i + 1];
    const t = clamp((zc - a.z) / max(1e-5, b.z - a.z), 0, 1);
    return { x: lerp(a.x, b.x, t), y: lerp(a.y, b.y, t) };
  };
  const topAt = (z) => (z < zMin - 0.025 || z > zMax + 0.025 ? null : sample(z).y);
  const xAt = (z) => sample(z).x;
  const slopeAt = (z) => {
    const z0 = clamp(z - 0.025, zMin, zMax), z1 = clamp(z + 0.025, zMin, zMax);
    if (z1 - z0 < 0.008) return 0;
    return atan2(sample(z1).y - sample(z0).y, z1 - z0);
  };
  const midZ = clamp(r.z, zMin, zMax);
  return { x: xAt(midZ), y: topAt(midZ) ?? r.y, z: midZ, depth: max(0.08, zMax - zMin), width: r.width || 0.05, zMin, zMax, topAt, xAt, slopeAt };
}

/** Single adapter measuring a library seat `Object3D` via public anchors, solids, and `seatSpecOf()`. */
export function measureLibrarySeat(figure, piece, { placeIndex = 0, table = null } = {}) {
  piece.updateWorldMatrix(true, true);
  const stage = figure?.root?.parent || null;
  const places = Array.isArray(piece.userData?.anchors?.places) ? piece.userData.anchors.places : null;
  const place = places?.length ? places[clamp(Math.floor(placeIndex), 0, places.length - 1)] : piece;
  place.updateWorldMatrix(true, true);

  const spec = seatSpecOf(figure, place);
  const root = { x: spec.x, y: spec.floorY ?? 0, z: spec.z, yaw: spec.yaw }, seatY = spec.y - root.y;
  const pA = anchorsOf(piece) || {}, plA = anchorsOf(place) || {}, sf = plA.seat || pA.seat || {};
  const info = piece.userData?.info || {}, plInfo = place.userData?.info || {};

  const stageW = stage ? stage.matrixWorld : _m.identity();
  const worldToPlace = stageW.clone().multiply(new T.Matrix4().makeRotationY(root.yaw).setPosition(root.x, root.y, root.z)).invert();
  const solids = transformSolids(piece, worldToPlace, false);

  const width = sf.width ?? info.seatWidth ?? 0.50, depth = sf.depth ?? info.seatDepth ?? 0.45;
  const sink = sf.sink ?? 0, legless = Boolean(sf.legless);
  let front = plInfo.ahead ?? depth * 0.5, top = max(seatY, (spec.top ?? spec.y) - root.y), backZ = front - depth;
  let backFaceZ = -Infinity, backTopY = -Infinity, backTopZ = -0.25, armClearR = -Infinity, armClearL = Infinity;
  let blockedUnder = legless || top <= 0.12;

  for (let i = 0; i < solids.length; i++) {
    const s = solids[i];
    const isPan = s.minX <= 0.20 && s.maxX >= -0.20 && s.maxY >= seatY - 0.12 && s.maxY <= seatY + 0.08 && !/back|roll|wrap|quilt|slat|crest|stile|leg|foot|rail|base|arm/i.test(s.name);
    if (isPan && s.maxZ > 0.02 && !(info.seatDepth > 0.9)) front = max(front, s.maxZ);
    if (isPan && s.maxZ >= -0.04 && s.maxY > top) top = s.maxY;
    if (isPan && s.minZ < backZ && s.minZ >= -0.45) backZ = s.minZ;
    if (s.maxY > seatY + 0.055 && s.minY < seatY + 0.42 && s.maxZ > 0.02 && s.minZ < front + 0.14) {
      if (s.maxX < -0.06 && s.maxX > armClearR) armClearR = s.maxX;
      if (s.minX > 0.06 && s.minX < armClearL) armClearL = s.minX;
    }
    if (s.minX <= 0.08 && s.maxX >= -0.08 && s.maxY > top + 0.06 && s.maxZ <= 0.02 && !/cushion|deck|seat/i.test(s.name)) {
      if (s.maxZ > backFaceZ && s.minY <= top + 0.40) backFaceZ = s.maxZ;
      if (s.maxY > backTopY && s.maxZ < -0.04) { backTopY = s.maxY; backTopZ = 0.5 * (s.minZ + s.maxZ); }
    }
    if (!blockedUnder && s.minY < top - 0.12 && s.maxY > 0.05 && s.maxZ > 0.02 && s.minZ < front - 0.02) {
      if (min(s.maxX, 0.14) - max(s.minX, -0.14) > 0.16 && min(s.maxY, top - 0.08) - max(s.minY, 0.02) > 0.12) blockedUnder = true;
    }
  }
  if (spec.front > 0.08 && !(info.seatDepth > 0.9)) front = max(front, spec.front);

  const rests = (pA.rest || []).map((f) => {
    f.node.updateWorldMatrix(true, false);
    const wp = anchorPoint(f, _v.set(0, 0, 0)).clone().applyMatrix4(worldToPlace);
    return { kind: f.kind, x: wp.x, y: wp.y, z: wp.z, width: f.width, depth: f.depth };
  });
  const backRest = rests.find((r) => r.kind === 'back') || null;
  const hasBack = Boolean((Number.isFinite(backTopY) && backTopY >= top + 0.16) || (sf.backHeight != null && sf.backHeight >= top + 0.16) || (backRest && !Number.isFinite(backTopY)));
  if (!Number.isFinite(backFaceZ) && backRest) backFaceZ = backRest.z;
  const backTop = Number.isFinite(backTopY)
    ? { y: backTopY, z: backTopZ, width: info.seatWidth ?? width }
    : (sf.backHeight != null ? { y: sf.backHeight, z: (backRest?.z ?? backZ) - 0.05, width } : null);

  const armRests = [null, null];
  for (let i = 0; i < rests.length; i++) {
    const r = rests[i];
    if (!['forearm', 'elbow', 'hand'].includes(r.kind) || abs(r.x) < 0.14 || abs(r.x) > 0.56) continue;
    const idx = r.x < 0 ? 0 : 1;
    const sampled = sampleArmrestCurve(piece, worldToPlace, r, seatY, backZ, front);
    if (!armRests[idx] || abs(sampled.x) < abs(armRests[idx].x)) armRests[idx] = sampled;
  }

  let rail = null;
  const fr = rests.find((r) => r.kind === 'foot');
  if (fr) {
    let ry = fr.y;
    for (let i = 0; i < solids.length; i++) if (/footBar|rail/i.test(solids[i].name) && solids[i].maxY > ry && solids[i].maxY < top - 0.14) ry = solids[i].maxY;
    if (ry <= top - 0.14 && ry >= 0.05) rail = { y: ry, z: fr.z, width: fr.width ?? width * 0.8 };
  } else if (plInfo.rail && plInfo.rail.y <= top - 0.14 && plInfo.rail.y >= 0.05) {
    rail = { y: plInfo.rail.y, z: plInfo.rail.ahead, width: width * 0.72 };
  }

  let tableUnderY = Infinity, tableTopY = -Infinity, tableNearZ = Infinity;
  const allSolids = solids.slice();
  if (table) {
    if (table.isObject3D) {
      table.updateWorldMatrix(true, true);
      allSolids.push(...transformSolids(table, worldToPlace, true));
      const surf = table.userData?.nx?.surfaces?.[0];
      if (surf) {
        const toPlace = worldToPlace.clone().multiply(table.matrixWorld);
        tableTopY = _v.set(0, surf.topY, 0).applyMatrix4(toPlace).y;
        tableUnderY = _v.set(0, surf.underApronY ?? surf.topY - 0.05, 0).applyMatrix4(toPlace).y;
        for (const [px, pz] of surf.polygon || []) {
          const lz = _v.set(px, surf.topY, pz).applyMatrix4(toPlace).z;
          if (lz > 0.02 && lz < tableNearZ) tableNearZ = lz;
        }
        if (!Number.isFinite(tableNearZ)) tableNearZ = 0.24;
      }
    } else {
      tableTopY = (table.topY ?? table.top ?? 0.74) - root.y;
      tableUnderY = (table.underApronY ?? (tableTopY - 0.05) + root.y) - root.y;
      tableNearZ = table.nearZ ?? 0.22;
    }
  }

  // A raised seat is taken as it is drawn: surface, back rest, how deep it gives, and where this person settles.
  let drawn = null;
  if (!legless && top > 0.12) {
    const ctx = seatContextOf(figure, piece, { placeIndex, table: table?.isObject3D ? table : null });
    const profile = seatProfile(ctx), fit = settledFit(figure, ctx), z0 = profile.rear - 0.05;
    const give = Float64Array.from({ length: Math.ceil((profile.front - z0) / 0.01) + 12 }, (_, k) => seatYield(figure, ctx, z0 + 0.01 * k));
    drawn = { ctx, profile, fit, giveAt: (z) => give[clamp(Math.round((z - z0) / 0.01), 0, give.length - 1)] };
    front = profile.front; backZ = profile.rear;
  }

  const e = piece.matrixWorld.elements;
  return {
    ...emptySeat(root),
    isPiece: true, piece, drawn, top, sitTop: (spec.top ?? spec.y) - root.y, front, backZ, depth, width, half: width * 0.5,
    open: !blockedUnder, hasBack, backPitch: sf.backPitch || 0, backTop, backFaceZ, sink, legless: legless || top <= 0.12,
    rail, armClearR, armClearL, armRests, tableUnderY, tableTopY, tableNearZ, solids: allSolids,
    floorOnly: legless || top <= 0.12,
    cacheKey: `${piece.uuid}|${placeIndex}|${e[0].toFixed(3)},${e[12].toFixed(3)},${e[13].toFixed(3)},${e[14].toFixed(3)}|${table?.uuid || ''}`,
  };
}

export function normalizeSeat(figure, seat, { placeIndex = 0, table = null } = {}) {
  if (seat == null) {
    const r = figure.pose?.root
      ? { x: figure.pose.root.x, y: figure.pose.root.y || 0, z: figure.pose.root.z, yaw: figure.pose.root.yaw || 0 }
      : { x: figure.root.position.x, y: figure.root.position.y, z: figure.root.position.z, yaw: figure.root.rotation.y };
    return emptySeat(r);
  }
  if (seat.isObject3D) return measureLibrarySeat(figure, seat, { placeIndex, table });
  if (seat.solids && seat.root && seat.half != null) return seat;

  const ground = seat.ground ?? seat.floorY ?? 0, top = max(0, (seat.top ?? seat.y ?? 0) - ground);
  const depth = seat.depth ?? (top > 0.05 ? 0.42 : 0.60), front = seat.front ?? (top > 0.05 ? depth * 0.5 : 0);
  const width = seat.width ?? 0.80, half = width * 0.5, backZ = front - depth;
  const open = Boolean(seat.open), hasBack = Boolean(seat.back), sink = seat.sink ?? 0;
  const root = { x: seat.x ?? 0, y: ground, z: seat.z ?? 0, yaw: seat.yaw ?? 0 }, solids = [];
  if (top > 0.005) solids.push({ name: 'seatSlab', minX: -half, maxX: half, minY: open ? max(0, top - 0.06) : 0, maxY: top, minZ: backZ, maxZ: front });
  if (hasBack) solids.push({ name: 'seatBack', minX: -half, maxX: half, minY: top, maxY: typeof seat.back === 'number' ? seat.back : top + 0.45, minZ: backZ - 0.08, maxZ: backZ });

  let tableUnderY = Infinity, tableTopY = -Infinity, tableNearZ = Infinity;
  const tbl = table || seat.table || null;
  if (tbl) { tableTopY = (tbl.topY ?? tbl.top ?? 0.74) - ground; tableUnderY = (tbl.underApronY ?? (tableTopY - 0.05) + ground) - ground; tableNearZ = tbl.nearZ ?? 0.22; }
  const rail = seat.rail?.y != null ? { y: seat.rail.y - ground, z: seat.rail.z ?? front, width: seat.rail.width ?? width } : null;
  return {
    ...emptySeat(root), top, sitTop: top, front, backZ, depth, width, half, open, hasBack,
    backPitch: seat.backPitch ?? 0.08, backFaceZ: hasBack ? backZ : -Infinity,
    backTop: hasBack ? { y: typeof seat.back === 'number' ? seat.back : top + 0.45, z: backZ - 0.03, width } : null,
    sink, legless: top <= 0.12, rail, armClearR: seat.armClearR ?? -Infinity, armClearL: seat.armClearL ?? Infinity,
    tableUnderY, tableTopY, tableNearZ, solids, floorOnly: top <= 0.12,
  };
}

export function seatHipYRig(figure, seat, dzRig = 0) {
  const s = figure.dims.scale;
  if (seat.drawn) return hipHeight(figure, seat.drawn.ctx, dzRig * s) / s;
  const allowSink = 0.0012 * min(1, s);
  return (seat.top + 0.102 * s - allowSink) / s;
}

export function seatBackZAt(seat, x, y) {
  if (seat.drawn) return y > seat.drawn.profile.low ? seat.drawn.profile.back(x, y) : -Infinity;
  let best = -Infinity;
  for (let i = 0; i < seat.solids.length; i++) {
    const s = seat.solids[i];
    if (s.companion || s.maxZ > 0.02 || s.maxY <= seat.top + 0.008) continue;
    if (s.minX > x + 0.02 || s.maxX < x - 0.02 || s.minY > y + 0.02 || s.maxY < y - 0.02) continue;
    if (/cushion|deck|seat(?!Back)/i.test(s.name) && s.maxY <= seat.top + 0.035) continue;
    if (s.maxZ > best) best = s.maxZ;
  }
  return best;
}

// Dense clothed back contour `[h, rz, rx]` in rig units (dense, to cross open hoops smoothly).
const BACK_PROFILE = Object.freeze([
  [0.00, 0.130, 0.174], [0.04, 0.126, 0.172], [0.08, 0.122, 0.170], [0.12, 0.120, 0.168],
  [0.16, 0.119, 0.167], [0.20, 0.118, 0.166], [0.24, 0.120, 0.169], [0.28, 0.121, 0.172],
  [0.32, 0.124, 0.176], [0.36, 0.128, 0.183], [0.40, 0.131, 0.189], [0.44, 0.134, 0.196], [0.46, 0.136, 0.200],
]);

/** Signed air gap (m) between clothed back (`h >= minH`) and backrest; negative = inside. */
export function backGapOf(figure, seat, hipX, hipZ, hipY, leanRad, minH = 0) {
  const s = figure.dims.scale, b = figure.build || 1, hem = effectiveHemOf(figure);
  const cloth = (hem < -0.30 ? 0.015 : hem < -0.15 ? 0.009 : 0.004) + (hasApronOf(figure) ? 0.008 : 0);
  const hp = leanRad > 0 ? -min(0.4 * leanRad, 5 * RAD) : -0.4 * leanRad, sp = -leanRad - hp, p1 = hp + 0.42 * sp, p2 = hp + sp;
  let least = Infinity;
  const fine = seat.drawn ? 2 : 1; // between the rows as well: a thin top rail would slip through 4 cm
  for (let k = 0; k <= (BACK_PROFILE.length - 1) * fine; k++) {
    const lo = BACK_PROFILE[Math.floor(k / fine)], hi = BACK_PROFILE[Math.ceil(k / fine)];
    const h = 0.5 * (lo[0] + hi[0]), r0 = 0.5 * (lo[1] + hi[1]), rx0 = 0.5 * (lo[2] + hi[2]);
    if (h < minH) continue;
    const rz = r0 * b + cloth, rx = rx0 * b + cloth * 0.5;
    const hLow = min(h, RIG.lumbarY), hHigh = max(0, h - RIG.lumbarY), p = hHigh > 0 ? p2 : p1;
    const c1 = hLow * cos(p1) + hHigh * cos(p2), s1 = hLow * sin(p1) + hHigh * sin(p2), snP = sin(p), csP = cos(p);
    const xs = h >= 0.30 ? [-0.17, -0.13, -0.07, 0, 0.07, 0.13, 0.17] : [-0.14, -0.07, 0, 0.07, 0.14];
    for (let xi = 0; xi < xs.length; xi++) {
      const u = xs[xi] / rx;
      if (u * u >= 0.96) continue;
      const r = rz * sqrt(1 - u * u), py = hipY + s * (c1 + r * snP);
      if (py <= seat.top + 0.06) continue;
      const bz = seatBackZAt(seat, hipX + xs[xi] * s, py);
      if (Number.isFinite(bz)) least = min(least, hipZ + s * (s1 - r * csP) - bz);
    }
    if (h >= (seat.drawn ? 0.24 : 0.32)) {
      for (const sx of (seat.drawn ? [-0.25, -0.215, 0.215, 0.25] : [-0.215, 0.215])) {
        const py = hipY + s * (c1 + 0.068 * snP);
        if (py <= seat.top + 0.06) continue;
        const bz = seatBackZAt(seat, hipX + sx * s, py);
        if (Number.isFinite(bz)) least = min(least, hipZ + s * (s1 - 0.068 * csP) - bz);
      }
    }
  }
  return least;
}

/** Bisects backward lean to shoulder-blade backrest contact; `null` if unreachable, `NaN` if inside. */
export function leanToBack(figure, seat, hipX, hipZ, hipY, mostRad) {
  if (!seat.hasBack || !seat.backTop || seat.backTop.y < seat.top + 0.16) return null;
  let lo = -4 * RAD, hi = mostRad;
  if (backGapOf(figure, seat, hipX, hipZ, hipY, lo, 0) < 0) return NaN;
  if (backGapOf(figure, seat, hipX, hipZ, hipY, hi, 0.12) > 0.008) return null;
  for (let i = 0; i < 14; i++) {
    const m = 0.5 * (lo + hi);
    // Far back the shoulder blades round out over the top of the back rest: a little more room there.
    if (backGapOf(figure, seat, hipX, hipZ, hipY, m, 0) > 0.002 + 0.07 * max(0, m - 28 * RAD)) lo = m; else hi = m;
  }
  return backGapOf(figure, seat, hipX, hipZ, hipY, lo, 0.12) <= 0.018 ? lo : null;
}

// ── Leg Kinematics & Curved-Leg Sampling ─────────────────────────────────────

export function hipOf(h, side) {
  _v.set(side * RIG.hipX, 0, 0).applyEuler(_e.set(h.pitch || 0, h.yaw || 0, h.roll || 0, 'YXZ'));
  return [h.dx + _v.x, h.dy + _v.y, h.dz + _v.z];
}

function finishLeg(hip, knee, ankle, pointDeg, rollDeg) {
  let sx = ankle[0] - knee[0], sy = ankle[1] - knee[1], sz = ankle[2] - knee[2];
  let tx = knee[0] - hip[0], ty = knee[1] - hip[1], tz = knee[2] - hip[2];
  const sl = hypot(sx, sy, sz) || 1, tl = hypot(tx, ty, tz) || 1;
  sx /= sl; sy /= sl; sz /= sl; tx /= tl; ty /= tl; tz /= tl;
  const d = tx * sx + ty * sy + tz * sz;
  let fx = tx - d * sx, fy = ty - d * sy, fz = tz - d * sz, fl = hypot(fx, fy, fz);
  if (fl < 0.05) { fx = 0; fy = 0; fz = 1; fl = 1; }
  fx /= fl; fy /= fl; fz /= fl;
  let lx = -sy * fz + sz * fy, ly = -sz * fx + sx * fz, lz = -sx * fy + sy * fx;
  const ll = hypot(lx, ly, lz) || 1;
  const quat = new T.Quaternion().setFromRotationMatrix(_m.makeBasis(_bX.set(lx / ll, ly / ll, lz / ll), _bY.set(-sx, -sy, -sz), _bZ.set(fx, fy, fz)));
  if (pointDeg) quat.multiply(_q.setFromEuler(_e.set(pointDeg * RAD, 0, 0, 'YXZ')));
  if (rollDeg) quat.multiply(_q.setFromEuler(_e.set(0, 0, rollDeg * RAD, 'YXZ')));
  return { hip, knee, ankle, ref: [fx, fy, fz], quat, planted: false, pitch: 0, yaw: 0, toeBend: 0, miss: 0, pos: null };
}

export function buildFreeLeg(hip, side, l) {
  const a = l.out * RAD, e = l.up * RAD, k = l.bend * RAD, t = l.turn * RAD;
  const tx = side * sin(a) * cos(e), ty = sin(e), tz = cos(a) * cos(e);
  let nx = tx * ty, ny = ty * ty - 1, nz = tz * ty;
  const nl = hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
  let mx = ny * tz - nz * ty, my = nz * tx - nx * tz, mz = nx * ty - ny * tx;
  const ml = hypot(mx, my, mz) || 1; mx /= ml; my /= ml; mz /= ml;
  if (mx * side > 0) { mx = -mx; my = -my; mz = -mz; }
  const ct = cos(t), st = sin(t), ck = cos(k), sk = sin(k);
  const knee = [hip[0] + tx * RIG.thigh, hip[1] + ty * RIG.thigh, hip[2] + tz * RIG.thigh];
  const ankle = [knee[0] + (tx * ck + (nx * ct + mx * st) * sk) * RIG.shin, knee[1] + (ty * ck + (ny * ct + my * st) * sk) * RIG.shin, knee[2] + (tz * ck + (nz * ct + mz * st) * sk) * RIG.shin];
  return finishLeg(hip, knee, ankle, l.point ?? 24, l.roll || 0);
}

export function buildFootLeg(hip, side, l) {
  const p = (l.lift || 0) * RAD, yaw0 = (l.yaw || 0) * RAD, fy = l.y || 0, o = (l.knee || 0) * RAD;
  const pivot = p > 0 ? RIG.ball : p < 0 ? -RIG.heel : 0;
  const along = pivot - pivot * cos(p) + RIG.ankleY * sin(p), up = RIG.ankleY * cos(p) + pivot * sin(p);
  const solveAt = (y) => {
    const dx = l.x + sin(y) * along - hip[0], dy = fy + up - hip[1], dz = l.z + cos(y) * along - hip[2];
    const rawL = hypot(dx, dy, dz), L = min(max(rawL, 0.12), MAX_LEG_REACH), invL = 1 / (rawL || 1);
    const nx = dx * invL, ny = dy * invL, nz = dz * invL;
    const c = (RIG.thigh * RIG.thigh - RIG.shin * RIG.shin + L * L) / (2 * L), r = sqrt(max(0, RIG.thigh * RIG.thigh - c * c));
    let ux = side * sin(o), uy = 0.15, uz = cos(o);
    const un = ux * nx + uy * ny + uz * nz; ux -= un * nx; uy -= un * ny; uz -= un * nz;
    const ul = hypot(ux, uy, uz) || 1;
    const leg = finishLeg(hip, [hip[0] + nx * c + (ux / ul) * r, hip[1] + ny * c + (uy / ul) * r, hip[2] + nz * c + (uz / ul) * r], [hip[0] + nx * L, hip[1] + ny * L, hip[2] + nz * L], 0, 0);
    leg.miss = max(0, rawL - MAX_LEG_REACH);
    return leg;
  };
  let leg = solveAt(yaw0);
  const flexYaw = atan2(leg.ref[0], leg.ref[2]);
  let dyaw = yaw0 - flexYaw;
  while (dyaw > Math.PI) dyaw -= 2 * Math.PI;
  while (dyaw < -Math.PI) dyaw += 2 * Math.PI;
  const alignedYaw = flexYaw + clamp(dyaw, -5 * RAD, 5 * RAD);
  if (abs(p) > 0.05 && abs(alignedYaw - yaw0) > 0.02) leg = solveAt(alignedYaw);
  leg.quat = new T.Quaternion().setFromEuler(_e.set(p, alignedYaw, 0, 'YXZ'));
  leg.planted = true; leg.pitch = p; leg.yaw = alignedYaw; leg.toeBend = p > 0 ? p : 0; leg.kneeDeg = l.knee || 0;
  leg.pos = [l.x, fy, l.z]; leg.supportY = fy; leg.onRail = Boolean(l.onRail);
  return leg;
}

export function legAnglesOf(leg, hipQuatInv, side) {
  _v.set(leg.knee[0] - leg.hip[0], leg.knee[1] - leg.hip[1], leg.knee[2] - leg.hip[2]).normalize();
  _v2.set(leg.ankle[0] - leg.knee[0], leg.ankle[1] - leg.knee[1], leg.ankle[2] - leg.knee[2]).normalize();
  if (hipQuatInv) { _v.applyQuaternion(hipQuatInv); _v2.applyQuaternion(hipQuatInv); }
  const tx = _v.x, ty = _v.y, tz = _v.z, sx = _v2.x, sy = _v2.y, sz = _v2.z;
  let nx = tx * ty, ny = ty * ty - 1, nz = tz * ty;
  const nl = hypot(nx, ny, nz) || 1; nx /= nl; ny /= nl; nz /= nl;
  let mx = ny * tz - nz * ty, my = nz * tx - nx * tz, mz = nx * ty - ny * tx;
  const ml = hypot(mx, my, mz) || 1; mx /= ml; my /= ml; mz /= ml;
  if (mx * side > 0) { mx = -mx; my = -my; mz = -mz; }
  return { out: atan2(side * tx, tz) / RAD, up: asin(clamp(ty, -1, 1)) / RAD, bend: acos(clamp(tx * sx + ty * sy + tz * sz, -1, 1)) / RAD, turn: atan2(sx * mx + sy * my + sz * mz, sx * nx + sy * ny + sz * nz) / RAD };
}

export function sampleCurvedLeg(joints, scale, fill, legCut, buf) {
  const h = joints.hip, k = joints.knee, a = joints.ankle;
  let d1x = k[0] - h[0], d1y = k[1] - h[1], d1z = k[2] - h[2];
  let d2x = a[0] - k[0], d2y = a[1] - k[1], d2z = a[2] - k[2];
  const l1 = hypot(d1x, d1y, d1z) || 1, l2 = hypot(d2x, d2y, d2z) || 1;
  d1x /= l1; d1y /= l1; d1z /= l1; d2x /= l2; d2y /= l2; d2z /= l2;
  const folded = 0.5 - 0.5 * (d1x * d2x + d1y * d2y + d1z * d2z), rd = KNEE_ROUND * scale;
  const fx = k[0] - d1x * rd, fy = k[1] - d1y * rd, fz = k[2] - d1z * rd;
  const tx = k[0] + d2x * rd, ty = k[1] + d2y * rd, tz = k[2] + d2z * rd, total = l1 + l2;
  for (let n = 0; n < LEG_SAMPLES; n++) {
    const t = (n / (LEG_SAMPLES - 1)) * total, share = t <= l1 ? t / l1 : 1 + (t - l1) / l2;
    let r = legRadiusAt(share, fill, legCut) * scale, px, py, pz;
    const bq = clamp((t - l1 + rd) / (2 * rd), 0, 1);
    if (bq <= 0) { px = h[0] + d1x * t; py = h[1] + d1y * t; pz = h[2] + d1z * t; }
    else if (bq >= 1) { const v = t - l1; px = k[0] + d2x * v; py = k[1] + d2y * v; pz = k[2] + d2z * v; }
    else {
      const u1 = 1 - bq;
      px = u1 * u1 * fx + 2 * bq * u1 * k[0] + bq * bq * tx;
      py = u1 * u1 * fy + 2 * bq * u1 * k[1] + bq * bq * ty;
      pz = u1 * u1 * fz + 2 * bq * u1 * k[2] + bq * bq * tz;
      r += KNEE_POINT * scale * folded * sin(Math.PI * bq) ** 2;
    }
    const o = n * 5;
    buf[o] = px; buf[o + 1] = py; buf[o + 2] = pz; buf[o + 3] = r; buf[o + 4] = share;
  }
}

function pointToCurve(px, py, pz, buf, minQ = 0) {
  let bestD = Infinity, bestR = 0.07, bestQ = 0;
  for (let n = 0; n < LEG_SAMPLES - 1; n++) {
    const o0 = n * 5, o1 = (n + 1) * 5;
    if (buf[o1 + 4] < minQ) continue;
    const ax = buf[o0], ay = buf[o0 + 1], az = buf[o0 + 2], ux = buf[o1] - ax, uy = buf[o1 + 1] - ay, uz = buf[o1 + 2] - az;
    const lenSq = ux * ux + uy * uy + uz * uz;
    const t = lenSq > 1e-12 ? clamp(((px - ax) * ux + (py - ay) * uy + (pz - az) * uz) / lenSq, 0, 1) : 0;
    const q = buf[o0 + 4] + (buf[o1 + 4] - buf[o0 + 4]) * t;
    if (q < minQ) continue;
    const d = hypot(px - (ax + ux * t), py - (ay + uy * t), pz - (az + uz * t)), r = buf[o0 + 3] + (buf[o1 + 3] - buf[o0 + 3]) * t;
    if (d - r < bestD - bestR) { bestD = d; bestR = r; bestQ = q; }
  }
  return { d: bestD, r: bestR, q: bestQ };
}

export function measureLegBuffers(buf0, buf1, minQ = 0.36) {
  let minGap = Infinity, minRatio = Infinity, maxCrush = 0, worstLimit = 1, worstAt = null, touchAt = null;
  for (let i = 0; i < 2; i++) {
    const A = i ? buf1 : buf0, B = i ? buf0 : buf1;
    for (let n = 0; n < LEG_SAMPLES; n++) {
      const o = n * 5, q = A[o + 4];
      if (q <= minQ) continue;
      const hit = pointToCurve(A[o], A[o + 1], A[o + 2], B, minQ), sumR = A[o + 3] + hit.r;
      const ratio = hit.d / sumR, req = minLegRatioFor(q, hit.q);
      if (hit.d - sumR < minGap) minGap = hit.d - sumR;
      if (ratio < minRatio) { minRatio = ratio; touchAt = i ? [hit.q, q] : [q, hit.q]; }
      if (req - ratio > maxCrush) { maxCrush = req - ratio; worstLimit = req; worstAt = i ? [hit.q, q] : [q, hit.q]; }
    }
  }
  return { minGap, minRatio, maxCrush, worstLimit, worstAt, touchAt };
}

function pointToBoxSigned(px, py, pz, x0, y0, z0, x1, y1, z1) {
  const dx = px < x0 ? x0 - px : px > x1 ? px - x1 : 0;
  const dy = py < y0 ? y0 - py : py > y1 ? py - y1 : 0;
  const dz = pz < z0 ? z0 - pz : pz > z1 ? pz - z1 : 0;
  return (dx || dy || dz) ? hypot(dx, dy, dz) : -min(px - x0, x1 - px, py - y0, y1 - py, pz - z0, z1 - pz);
}

export function rateCandidate(figure, legs, hips, seat, way, sideSign, wayName = '') {
  const s = figure.dims.scale, invS = 1 / s, fill = 0.94 + 0.06 * figure.build, legCut = figure.footwear?.legCut || null;
  const shoes = [shoeOutlineOf(figure, 0), shoeOutlineOf(figure, 1)], hem = effectiveHemOf(figure);
  let cost = 0;
  const why = {};
  const pay = (name, x, w = 1) => { if (x > 0) { cost += w * (x * 100) ** 2; if (!(why[name] >= x)) why[name] = x; } };

  sampleCurvedLeg(legs[0], 1, fill, legCut, _legBuf[0]);
  sampleCurvedLeg(legs[1], 1, fill, legCut, _legBuf[1]);
  const { minGap, minRatio: least, maxCrush, touchAt } = measureLegBuffers(_legBuf[0], _legBuf[1], 0.36);
  if (maxCrush > 0) pay('press', maxCrush * 0.16 * fill, 6);

  for (let i = 0; i < 2; i++) {
    const sh = shoes[i], leg = legs[i], ank = leg.ankle, dst = _shoeWorld[i], src = sh.pts;
    const tb = leg.toeBend || 0, cTb = tb > 1e-5 ? cos(-tb) : 1, sTb = tb > 1e-5 ? sin(-tb) : 0;
    for (let k = 0; k < sh.count; k++) {
      const o = k * 3;
      let sx = src[o], sy = src[o + 1], sz = src[o + 2];
      if (tb > 1e-5 && sz > RIG.ball) { const dy = sy + RIG.ankleY, dz = sz - RIG.ball; sy = dy * cTb - dz * sTb - RIG.ankleY; sz = dy * sTb + dz * cTb + RIG.ball; }
      _v.set(sx, sy, sz).applyQuaternion(leg.quat);
      dst[o] = ank[0] + _v.x; dst[o + 1] = ank[1] + _v.y; dst[o + 2] = ank[2] + _v.z;
    }
  }

  const seatTopRig = seat.top * invS, seatSitTopRig = seat.sitTop * invS, seatFrontRig = seat.front * invS, seatHalfRig = seat.half * invS, seatBackRig = seat.backZ * invS;
  const tableUnderRig = seat.tableUnderY * invS, tableNearRig = seat.tableNearZ * invS;
  const allowFront = seat.sink > 0 ? 0.001 : 0.009, allowMid = 0.0005, shoePad = way.shoeLegPad ?? 0.0075;
  const solids = seat.solids, hipQInv = _q2.setFromEuler(_e.set(hips.pitch || 0, hips.yaw || 0, hips.roll || 0, 'YXZ')).invert();
  const longCoat = hem < -0.30 && !hasApronOf(figure);

  for (let i = 0; i < 2; i++) {
    const leg = legs[i], otherBuf = _legBuf[1 - i], sh = shoes[i], oSh = shoes[1 - i], oLeg = legs[1 - i], sw = _shoeWorld[i];
    if (leg.miss > 0) pay('reach', leg.miss, 4);
    _qInv.copy(oLeg.quat).invert();
    for (let k = 0; k < sh.count; k++) {
      const o = k * 3, px = sw[o], py = sw[o + 1], pz = sw[o + 2];
      const hitL = pointToCurve(px, py, pz, otherBuf, 0.05);
      pay('shoeLeg', hitL.r + shoePad - hitL.d, 4.5);
      _v.set(px - oLeg.ankle[0], py - oLeg.ankle[1], pz - oLeg.ankle[2]).applyQuaternion(_qInv);
      for (let bi = 0; bi < oSh.boxes.length; bi++) {
        const b = oSh.boxes[bi], sd = pointToBoxSigned(_v.x, _v.y, _v.z, b[0], b[1], b[2], b[3], b[4], b[5]);
        if (sd < 0.005) pay('shoes', 0.005 - sd, 4.5);
      }
      if (!leg.planted) pay('shoeFloor', 0.004 - py, 3);
      for (let si = 0; si < solids.length; si++) {
        const sol = solids[si];
        if ((leg.onRail && /footBar|rail/i.test(sol.name) && py >= sol.maxY * invS - 0.012) || (leg.planted && sol.maxY * invS < 0.015)) continue;
        const sd = pointToBoxSigned(px, py, pz, sol.minX * invS, sol.minY * invS, sol.minZ * invS, sol.maxX * invS, sol.maxY * invS, sol.maxZ * invS);
        if (sd < 0.009) pay('shoeSeat', 0.009 - sd, 3.5);
      }
    }

    if (seat.drawn) {
      // The thigh lies on the drawn seat, as deep in it as flesh and seat give.
      const level = max(0.5, hypot(leg.knee[0] - leg.hip[0], leg.knee[2] - leg.hip[2]) / RIG.thigh);
      for (let k = 1; k <= 12; k++) {
        const t = k / 12, x = lerp(leg.hip[0], leg.knee[0], t) * s, z = lerp(leg.hip[2], leg.knee[2], t) * s;
        pay('seat', (seat.drawn.profile.top(x, z) - seat.drawn.giveAt(z)) * invS + (legRadiusAt(t, fill, legCut) + 0.0005) / level - lerp(leg.hip[1], leg.knee[1], t), 14);
      }
    }
    if (longCoat && seat.drawn && (!way.crossed || wayName === 'crossed_knee') && leg.planted && !leg.onRail && wayName !== 'foot_on_rung') pay('shoeSeat', leg.knee[2] + 0.02 - leg.ankle[2], 1); // calves out of the hem
    const buf = _legBuf[i];
    for (let n = 0; n < LEG_SAMPLES; n++) {
      const o = n * 5, px = buf[o], py = buf[o + 1], pz = buf[o + 2], r = buf[o + 3], q = buf[o + 4];
      pay('floor', r - 0.003 - py, 3);
      if (tableUnderRig < 1e6 && pz > tableNearRig - 0.06) pay('table', py + r + 0.005 - tableUnderRig, 4);
      if (q < 0.16) continue;
      const give = seat.drawn && q <= 1.25 ? seat.drawn.giveAt(pz * s) * invS : 0;
      if (!(seat.drawn && q <= 1.02) && abs(px) <= seatHalfRig + r && pz <= seatFrontRig + r && pz >= seatBackRig - 0.06 && seat.top > 0.01) {
        if (q <= 1.02) {
          const nearFront = pz >= seatFrontRig - 0.10 * invS;
          const allow = nearFront ? allowFront : allowMid;
          const surfY = nearFront ? seatTopRig : seatSitTopRig;
          if (pz <= seatFrontRig) { if (py - r < surfY - allow) pay('seat', surfY - allow - (py - r), 2.5); }
          else { const dE = hypot(pz - seatFrontRig, abs(seatTopRig - py)); if (py < seatTopRig + r && dE < r - allow) pay('seat', (r - allow) - dE, 2.5); }
        } else if (pz < seatFrontRig + r && py > seatTopRig - 0.09 * invS && py < seatTopRig + r) {
          pay('shinSeat', min(seatFrontRig + r - pz, seatTopRig + r - py) - (seat.drawn?.profile.soft ? give : 0), 3);
        }
      }
      for (let si = 0; si < solids.length; si++) {
        const sol = solids[si];
        if ((q <= 1.02 && sol.maxY <= seat.top + 0.05 && (seat.drawn || !/arm|wrap|roll|back|post|spindle|rail|footBar|crest/i.test(sol.name))) || (leg.onRail && q > 1.75 && /footBar|rail/i.test(sol.name))) continue;
        const sd = pointToBoxSigned(px, py, pz, sol.minX * invS, sol.minY * invS, sol.minZ * invS, sol.maxX * invS, sol.maxY * invS, sol.maxZ * invS);
        const need = (q <= 1.02 ? r + 0.004 : r + 0.005) - (q > 1.02 && seat.drawn?.profile.soft && sol.maxY <= seat.top + 0.05 ? give : 0);
        if (sd < need) pay(sol.maxY > seat.top + 0.05 && (sol.maxX < -0.05 || sol.minX > 0.05) ? 'armrest' : (q > 1.02 ? 'shinSeat' : 'seat'), need - sd, 3.5);
      }
    }
    const ang = legAnglesOf(leg, hipQInv, i ? 1 : -1);
    if (ang.out > 56) pay('angle', (ang.out - 56) * 0.01, 4);
    if (ang.out < -26) pay('angle', (-26 - ang.out) * 0.01, 4);
    if (abs(ang.turn) > 86) pay('angle', (abs(ang.turn) - 86) * 0.01, 4);
  }

  if (!seat.floorOnly && !way.floor) {
    const marginM = seat.front - hips.dz * s;
    if (marginM < MIN_PELVIS_MARGIN + 0.004) pay('offSeat', (MIN_PELVIS_MARGIN + 0.004 - marginM) * invS, 6);
  }
  if (way.rest > 0 && minGap > -0.001) pay('floats', minGap + 0.002, 5);
  if (way.touch && touchAt && sideSign) {
    const [a, b] = sideSign > 0 ? [touchAt[1], touchAt[0]] : touchAt;
    const off = (x, [lo, hi]) => max(0, lo - x, x - hi);
    pay('place', 0.30 * off(a, way.touch[0]) + 0.30 * off(b, way.touch[1]), 2.5);
  }
  return { cost, why, least, minGap, maxCrush, touchAt };
}

// ── Sitting Way Leg Recipes & Coordinate-Descent Search ──────────────────────

export const LEG_WAYS = Object.freeze({
  crossed_knee: { crossed: true, rest: 0.95, leanBack: true, touch: [[0.50, 1.38], [0.42, 1.15]], spine: -5,
    start: { roll: [4.5, 1.2], x: [-0.06, 0.05], z: [0.36, 0.07], out: [-22, 6], up: [18, 6], bend: [84, 12], turn: [8, 10], hipYaw: [5, 3] },
    make: (v, s) => ({ hips: { roll: s * clamp(v.roll, 4, 6), yaw: -s * v.hipYaw }, up: ['free', { out: v.out, up: v.up, bend: v.bend, turn: v.turn, point: 24 }], low: ['foot', { x: s * v.x, z: v.z, knee: 5, yaw: -s * 6 }] }) },
  ankle_on_knee: { crossed: true, rest: 0.97, leanBack: true, touch: [[1.36, 1.88], [0.54, 1.06]], spine: -5,
    start: { x: [-0.11, 0.04], z: [0.42, 0.06], out: [36, 8], up: [14, 7], bend: [96, 9], turn: [80, 7], pt: [22, 4] },
    make: (v, s) => ({ hips: { roll: s * 2, yaw: s * 3 }, up: ['free', { out: v.out, up: v.up, bend: v.bend, turn: v.turn, point: clamp(v.pt, 18, 25) }], low: ['foot', { x: s * v.x, z: v.z, knee: 6, yaw: -s * 8 }] }) },
  ankles_out: { crossed: true, rest: 0.985, leanBack: true, fwd: 0.11, touch: [[1.48, 1.94], [1.54, 1.96]], spine: -11,
    start: { x: [-0.02, 0.05], z: [0.64, 0.10], out: [-2, 8], up: [-10, 10], bend: [18, 14], turn: [22, 14], lift: [-14, 7], pt: [23, 6], roll: [5, 3] },
    make: (v, s) => ({ hips: { roll: 0, yaw: 0 }, up: ['free', { out: v.out, up: v.up, bend: v.bend, turn: v.turn, point: v.pt, roll: s * clamp(v.roll, -8, 8) }], low: ['foot', { x: s * v.x, z: v.z, lift: v.lift, knee: 12, yaw: -s * 8 }] }) },
  ankles_under: { crossed: true, open: true, rest: 0.985, leanBack: true, touch: [[1.44, 1.84], [1.44, 1.84]], spine: -4,
    start: { x: [0.068, 0.035], z: [0.22, 0.05], z2: [0.09, 0.05], lift: [32, 8], knee: [14, 6] },
    make: (v, s) => ({ hips: { roll: 0, yaw: 0 }, up: ['foot', { x: -s * v.x, z: v.z, lift: v.lift, knee: v.knee, yaw: -s * 18 }], low: ['foot', { x: s * v.x, z: v.z2, lift: v.lift, knee: v.knee, yaw: s * 18 }] }) },
  knees_turned: { crossed: false, rest: 0.99, leanBack: true, spine: -4,
    start: { x: [0.19, 0.035], gap: [0.150, 0.020], z: [0.37, 0.05], knee: [14, 5], hipYaw: [7, 3] },
    make: (v, s) => ({ hips: { roll: 0, yaw: -s * v.hipYaw }, up: ['foot', { x: -s * (v.x - v.gap * 0.5), z: v.z, knee: -v.knee - 2, yaw: -s * 14 }], low: ['foot', { x: -s * (v.x + v.gap * 0.5), z: v.z - 0.025, knee: v.knee, yaw: -s * 14 }] }) },
  forearms: { crossed: false, rest: 0, fwd: 0.04, spine: 24,
    start: { x: [0.17, 0.03], z: [0.42, 0.06], knee: [12, 4] },
    make: (v, s) => ({ hips: { roll: 0, yaw: 0, pitch: 0 }, up: ['foot', { x: s * v.x, z: v.z, knee: v.knee, yaw: s * 12 }], low: ['foot', { x: -s * v.x, z: v.z + 0.025, knee: v.knee, yaw: -s * 12 }] }) },
  one_forward: { crossed: false, rest: 0, leanBack: true, spine: -4,
    start: { x1: [0.115, 0.025], z1: [0.55, 0.07], x2: [0.105, 0.025], z2: [0.35, 0.05], lift1: [-10, 6], knee: [7, 4] },
    make: (v, s) => ({ hips: { roll: 0, yaw: s * 2.5 }, up: ['foot', { x: s * v.x1, z: v.z1, lift: v.lift1, knee: v.knee, yaw: s * 8 }], low: ['foot', { x: -s * v.x2, z: v.z2, knee: v.knee, yaw: -s * 6 }] }) },
  feet_down: { crossed: false, rest: 0, leanBack: true, spine: -4,
    start: { x: [0.115, 0.025], z: [0.42, 0.06], knee: [7, 4] },
    make: (v, s) => ({ hips: { roll: 0, yaw: 0 }, up: ['foot', { x: s * v.x, z: v.z + 0.02, knee: v.knee, yaw: s * 7 }], low: ['foot', { x: -s * v.x, z: v.z - 0.01, knee: v.knee, yaw: -s * 6 }] }) },
  on_a_step: { crossed: false, rest: 0, spine: 8,
    start: { x: [0.17, 0.035], z: [0.40, 0.06], knee: [12, 4] },
    make: (v, s) => ({ hips: { roll: 0, yaw: 0, pitch: 0 }, up: ['foot', { x: s * v.x, z: v.z, knee: v.knee, yaw: s * 12 }], low: ['foot', { x: -s * v.x, z: v.z + 0.025, knee: v.knee, yaw: -s * 12 }] }) },
  feet_hang: { crossed: false, rest: 0, leanBack: true, spine: -3,
    start: { bend: [80, 6], up: [-1, 3], out: [6, 3] },
    make: (v) => ({ hips: { roll: 0, yaw: 0 }, up: ['free', { out: v.out, up: v.up, bend: v.bend - 9, turn: 0, point: 22 }], low: ['free', { out: v.out, up: v.up, bend: v.bend + 6, turn: 0, point: 25 }] }) },
  foot_on_rung: { crossed: false, rest: 0, fwd: 0, spine: 3,
    start: { x: [0.115, 0.03], z: [0.38, 0.06], x2: [0.085, 0.025], rz: [0, 0.04], knee: [8, 5] },
    make: (v, s, S) => ({ hips: { roll: s * 2, yaw: s * 3 }, up: ['foot', { x: s * v.x2, y: S.railY, z: S.railZ + v.rz, knee: v.knee, yaw: s * 8, onRail: true }], low: S.bothOnRail ? ['foot', { x: -s * v.x2, y: S.railY, z: S.railZ + v.rz + 0.015, knee: v.knee, yaw: -s * 10, onRail: true }] : ['foot', { x: -s * v.x, y: 0, z: v.z, knee: v.knee, yaw: -s * 10 }] }) },
  cross_legged: { floor: true, crossed: true, rest: 0.985, shoeLegPad: 0.0124, spine: 12,
    start: { out: [44, 8], up: [20, 7], bend: [106, 12], turn: [68, 9], out2: [48, 8], up2: [14, 7], bend2: [118, 12], turn2: [70, 9], hipY: [0.104, 0.002], pt1: [28, 14], pt2: [26, 14], r1: [5, 3], r2: [-5, 3] },
    make: (v, s) => ({ hips: { roll: 0, yaw: 0, y: clamp(v.hipY, 0.100, 0.1055) }, up: ['free', { out: v.out, up: v.up, bend: v.bend, turn: v.turn, point: v.pt1, roll: s * clamp(v.r1, -8, 8) }], low: ['free', { out: v.out2, up: v.up2, bend: v.bend2, turn: v.turn2, point: v.pt2, roll: s * clamp(v.r2, -8, 8) }] }) },
  knee_up: { floor: true, crossed: false, rest: 0, spine: 10,
    start: { out: [52, 4], up: [6, 5], bend: [132, 7], turn: [78, 6], x: [0.17, 0.03], z: [0.56, 0.05], hipY: [0.104, 0.002] },
    make: (v, s) => ({ hips: { roll: -s * 2, yaw: s * 4, pitch: 4, y: clamp(v.hipY, 0.100, 0.1055) }, up: ['foot', { x: s * v.x, z: v.z, knee: 10, yaw: s * 10 }], low: ['free', { out: v.out, up: v.up, bend: clamp(v.bend, 100, 134), turn: v.turn, point: 28 }] }) },
  side_saddle: { floor: true, crossed: true, rest: 0.985, shoeLegPad: 0.0118, spine: 6,
    start: { out: [50, 8], up: [8, 6], bend: [120, 12], turn: [78, 9], out2: [-18, 9], up2: [6, 6], bend2: [124, 12], turn2: [-68, 10], hipY: [0.104, 0.002], pt1: [34, 14], pt2: [34, 14] },
    make: (v, s) => ({ hips: { roll: s * 4, yaw: s * 8, y: clamp(v.hipY, 0.100, 0.1055) }, up: ['free', { out: v.out, up: v.up, bend: v.bend, turn: v.turn, point: v.pt1 }], low: ['free', { out: v.out2, up: v.up2, bend: v.bend2, turn: v.turn2, point: v.pt2 }] }) },
  kneeling: { floor: true, crossed: false, rest: 0, spine: -10,
    start: { out: [16, 4], up: [-32, 5], bend: [148, 6], turn: [-6, 4], hipY: [0.300, 0.012], pt: [48, 8], fwd: [0.06, 0.08] },
    make: (v) => ({ hips: { roll: 0, yaw: 0, pitch: 12, y: clamp(v.hipY, 0.275, 0.325) }, up: ['free', { out: v.out, up: v.up, bend: clamp(v.bend, 136, 154), turn: v.turn, point: v.pt }], low: ['free', { out: v.out, up: v.up, bend: clamp(v.bend, 136, 154), turn: v.turn, point: v.pt }] }) },
  slouched: { crossed: false, rest: 0, leanBack: true, fwd: 0.085, spine: -16,
    start: { x: [0.135, 0.03], z: [0.56, 0.07], knee: [12, 5] },
    make: (v, s) => ({ hips: { roll: 0, yaw: 0, pitch: -4 }, up: ['foot', { x: s * v.x, z: v.z + 0.03, knee: v.knee, yaw: s * 12 }], low: ['foot', { x: -s * v.x, z: v.z, knee: v.knee, yaw: -s * 10 }] }) },
  arm_back: { crossed: false, rest: 0, leanBack: true, spine: -5,
    start: { x: [0.12, 0.025], z: [0.43, 0.06], knee: [8, 4] },
    make: (v, s) => ({ hips: { roll: -s * 2, yaw: -s * 6 }, up: ['foot', { x: s * v.x, z: v.z + 0.02, knee: v.knee, yaw: s * 8 }], low: ['foot', { x: -s * v.x, z: v.z - 0.01, knee: v.knee, yaw: -s * 7 }] }) },
});

function buildCandidate(figure, way, s, seat, x, opts) {
  const scale = figure.dims.scale, invS = 1 / scale;
  const ctxS = { railY: seat.rail ? seat.rail.y * invS : 0, railZ: seat.rail ? (seat.rail.z - 0.01 * scale) * invS : 0.20, bothOnRail: Boolean(opts.bothOnRail) };
  const spec = opts.makeOverride ? opts.makeOverride(x, s, ctxS) : way.make(x, s, ctxS);
  const maxDz = (!seat.floorOnly && !way.floor) ? (seat.front - MIN_PELVIS_MARGIN - 0.005) * invS : 0.4;
  const dz = clamp((opts.baseDzRig ?? 0) + (x.fwd || 0), opts.minDzRig ?? (seat.backZ * invS + 0.11), maxDz);
  const rollRad = (spec.hips.roll || 0) * RAD;
  const rollLift = (!seat.floorOnly && !way.floor) ? min(0.0055, abs(sin(rollRad)) * RIG.hipX * 0.68) : 0;
  const dy = (spec.hips.y != null ? seat.top * invS + spec.hips.y : seatHipYRig(figure, seat, dz)) + clamp(rollLift + (x.liftY || 0), 0, 0.0056);
  const hips = { dx: opts.baseDxRig ?? 0, dy, dz, pitch: (spec.hips.pitch || 0) * RAD, yaw: (spec.hips.yaw || 0) * RAD, roll: rollRad };
  const legs = [null, null];
  for (const [k, desc] of [[s, spec.up], [-s, spec.low]]) {
    const hip = hipOf(hips, k);
    legs[k > 0 ? 1 : 0] = desc[0] === 'free'
      ? buildFreeLeg(hip, k, desc[1])
      : buildFootLeg(hip, k, { ...desc[1], lift: (desc[1].lift || 0) + (desc[1].onRail ? 0 : (x.heel || 0)), z: desc[1].onRail ? desc[1].z : desc[1].z + hips.dz, y: desc[1].y ?? 0 });
  }
  return { hips, legs };
}

function isSolutionClean(rated, scale, way, drawn = null) {
  const lim = { seat: drawn ? 0.0022 : 0.0035, shinSeat: 0.0035, shoeSeat: 0.0025, armrest: 0.0025, table: 0.0025, press: 0.0012, shoeLeg: 0.002, shoes: 0.002, floor: 0.003, shoeFloor: 0.003, reach: 0.005, offSeat: 0.001 };
  for (const [k, val] of Object.entries(rated.why)) {
    if ((k === 'angle' && val > 0.005) || (k === 'place' && val > 0.04) || (lim[k] != null && val * scale > lim[k])) return false;
  }
  return !(way.rest > 0 && rated.minGap > 0.0045);
}

/**
 * Evaluates mid-transition leg, shoe, seat, table, and joint-angle clearance in rig units
 * without enforcing static leg-on-leg resting contact. Used during plan-time clearance search
 * for posture changes (e.g., crossing or uncrossing legs over a raised clearance key).
 */
export function evaluateTransitionClearance(figure, legs, hips, seat, { reqShinRatio = 0.99, shoePad = 0.012 } = {}) {
  const s = figure.dims.scale, invS = 1 / s, fill = 0.94 + 0.06 * figure.build, legCut = figure.footwear?.legCut || null;
  const shoes = [shoeOutlineOf(figure, 0), shoeOutlineOf(figure, 1)];
  let cost = 0;
  const why = {};
  const pay = (name, x, w = 1) => { if (x > 0) { cost += w * (x * 100) ** 2; if (!(why[name] >= x)) why[name] = x; } };

  sampleCurvedLeg(legs[0], 1, fill, legCut, _legBuf[0]);
  sampleCurvedLeg(legs[1], 1, fill, legCut, _legBuf[1]);
  const { minGap, maxCrush } = measureLegBuffers(_legBuf[0], _legBuf[1], 0.36);
  if (maxCrush > 0) pay('press', maxCrush * 0.18 * fill, 12);

  // Strict knee/shin clearance during swing so active leg clears stance leg cleanly.
  let minShinRatio = Infinity;
  for (let i = 0; i < 2; i++) {
    const A = i ? _legBuf[1] : _legBuf[0], B = i ? _legBuf[0] : _legBuf[1];
    for (let n = 0; n < LEG_SAMPLES; n++) {
      const o = n * 5, q = A[o + 4];
      if (q < 0.85) continue;
      const hit = pointToCurve(A[o], A[o + 1], A[o + 2], B, 0.85);
      const sumR = A[o + 3] + hit.r;
      const ratio = hit.d / sumR;
      if (ratio < minShinRatio) minShinRatio = ratio;
      if (ratio < reqShinRatio) pay('shinShin', (reqShinRatio - ratio) * sumR, 14);
    }
  }

  for (let i = 0; i < 2; i++) {
    const sh = shoes[i], leg = legs[i], ank = leg.ankle, dst = _shoeWorld[i], src = sh.pts;
    const tb = leg.toeBend || 0, cTb = tb > 1e-5 ? cos(-tb) : 1, sTb = tb > 1e-5 ? sin(-tb) : 0;
    for (let k = 0; k < sh.count; k++) {
      const o = k * 3;
      let sx = src[o], sy = src[o + 1], sz = src[o + 2];
      if (tb > 1e-5 && sz > RIG.ball) { const dy = sy + RIG.ankleY, dz = sz - RIG.ball; sy = dy * cTb - dz * sTb - RIG.ankleY; sz = dy * sTb + dz * cTb + RIG.ball; }
      _v.set(sx, sy, sz).applyQuaternion(leg.quat);
      dst[o] = ank[0] + _v.x; dst[o + 1] = ank[1] + _v.y; dst[o + 2] = ank[2] + _v.z;
    }
  }

  const solids = seat.solids, tableUnderRig = seat.tableUnderY * invS, tableNearRig = seat.tableNearZ * invS;
  const hipQInv = _q2.setFromEuler(_e.set(hips.pitch || 0, hips.yaw || 0, hips.roll || 0, 'YXZ')).invert();

  for (let i = 0; i < 2; i++) {
    const leg = legs[i], otherBuf = _legBuf[1 - i], sh = shoes[i], oSh = shoes[1 - i], oLeg = legs[1 - i], sw = _shoeWorld[i];
    if (leg.miss > 0) pay('reach', leg.miss, 6);
    _qInv.copy(oLeg.quat).invert();
    for (let k = 0; k < sh.count; k++) {
      const o = k * 3, px = sw[o], py = sw[o + 1], pz = sw[o + 2];
      const hitL = pointToCurve(px, py, pz, otherBuf, 0.05);
      pay('shoeLeg', hitL.r + shoePad - hitL.d, 10);
      _v.set(px - oLeg.ankle[0], py - oLeg.ankle[1], pz - oLeg.ankle[2]).applyQuaternion(_qInv);
      for (let bi = 0; bi < oSh.boxes.length; bi++) {
        const b = oSh.boxes[bi], sd = pointToBoxSigned(_v.x, _v.y, _v.z, b[0], b[1], b[2], b[3], b[4], b[5]);
        if (sd < 0.008) pay('shoes', 0.008 - sd, 8);
      }
      if (!leg.planted) pay('shoeFloor', 0.004 - py, 4);
      for (let si = 0; si < solids.length; si++) {
        const sol = solids[si];
        if ((leg.onRail && /footBar|rail/i.test(sol.name) && py >= sol.maxY * invS - 0.012) || (leg.planted && sol.maxY * invS < 0.015)) continue;
        const sd = pointToBoxSigned(px, py, pz, sol.minX * invS, sol.minY * invS, sol.minZ * invS, sol.maxX * invS, sol.maxY * invS, sol.maxZ * invS);
        if (sd < 0.008) pay('shoeSeat', 0.008 - sd, 5);
      }
    }
    const buf = _legBuf[i];
    for (let n = 0; n < LEG_SAMPLES; n++) {
      const o = n * 5, px = buf[o], py = buf[o + 1], pz = buf[o + 2], r = buf[o + 3], q = buf[o + 4];
      pay('floor', r - 0.003 - py, 4);
      if (tableUnderRig < 1e6 && pz > tableNearRig - 0.06) pay('table', py + r + 0.006 - tableUnderRig, 6);
      if (q < 0.16) continue;
      for (let si = 0; si < solids.length; si++) {
        const sol = solids[si];
        if (q <= 1.02 && sol.maxY <= seat.top + 0.05 && (seat.drawn || !/arm|wrap|roll|back|post|spindle|rail|footBar|crest/i.test(sol.name))) continue;
        const sd = pointToBoxSigned(px, py, pz, sol.minX * invS, sol.minY * invS, sol.minZ * invS, sol.maxX * invS, sol.maxY * invS, sol.maxZ * invS);
        const need = q <= 1.02 ? r + 0.003 : r + 0.005;
        if (sd < need) pay(sol.maxY > seat.top + 0.05 && (sol.maxX < -0.05 || sol.minX > 0.05) ? 'armrest' : 'shinSeat', need - sd, 5);
      }
    }
    const ang = legAnglesOf(leg, hipQInv, i ? 1 : -1);
    if (ang.out > 56) pay('angle', (ang.out - 56) * 0.01, 5);
    if (ang.out < -26) pay('angle', (-26 - ang.out) * 0.01, 5);
    if (abs(ang.turn) > 86) pay('angle', (abs(ang.turn) - 86) * 0.01, 5);
  }
  return { cost, why, minGap, minShinRatio };
}

export function solveSittingLegs(figure, wayName, side, seat, opts = {}) {
  const way = LEG_WAYS[wayName];
  if (!way) throw new RangeError(`solveSittingLegs: unknown way "${wayName}"`);
  const s = side === 'left' ? 1 : -1, scale = figure.dims.scale, invS = 1 / scale, hem = effectiveHemOf(figure);
  const cacheKey = `${wayName}|${s}|${opts.form || ''}|${opts.bothOnRail ? 1 : 0}|${opts.baseDzRig ?? ''}|${figure.dims.height.toFixed(4)}|${figure.build.toFixed(3)}|${hem.toFixed(2)}|${figure.footwear?.kind || 'def'}|${seat.top.toFixed(4)}|${seat.front.toFixed(4)}|${seat.width.toFixed(3)}|${seat.open ? 1 : 0}|${seat.hasBack ? 1 : 0}|${seat.rail ? seat.rail.y.toFixed(3) + ',' + seat.rail.z.toFixed(3) : ''}|${seat.tableUnderY < 1e6 ? seat.tableUnderY.toFixed(3) : ''}|${seat.cacheKey}`;
  const cached = _solveCache.get(cacheKey);
  if (cached) return cached;

  let baseDzRig = opts.baseDzRig ?? 0, minDzRig = seat.backZ * invS + (seat.hasBack ? 0.08 : 0.11);
  if (!seat.floorOnly && !way.floor) {
    const maxSafeDz = (seat.front - MIN_PELVIS_MARGIN - 0.008) * invS, estHipY = seatHipYRig(figure, seat) * scale;
    const clothB = (hem < -0.30 ? 0.015 : hem < -0.15 ? 0.009 : 0.004) + (hasApronOf(figure) ? 0.008 : 0);
    let rearClearZ = -Infinity;
    for (const hF of [-0.04, 0.02, 0.08]) for (const xF of [-0.09, 0, 0.09]) { const bz = seatBackZAt(seat, xF * scale, estHipY + hF * scale); if (bz > rearClearZ) rearClearZ = bz; }
    if (Number.isFinite(rearClearZ)) minDzRig = min(maxSafeDz, max(minDzRig, (rearClearZ + (0.130 * figure.build + clothB + 0.004) * scale) * invS));
    if (opts.baseDzRig == null) {
      // Pelvis goes back as far as the knee pit allows (3–5 cm before front edge), or against backrest.
      if (seat.drawn) baseDzRig = clamp(seat.drawn.fit.z * invS, minDzRig, maxSafeDz);
      else {
      const kneePitDz = (seat.front - (RIG.thigh - 0.095) * scale) * invS;
      baseDzRig = seat.hasBack ? (wayName === 'slouched' ? minDzRig : clamp(max(minDzRig, kneePitDz), minDzRig, maxSafeDz)) : clamp(0, minDzRig, maxSafeDz);
      }
    }
  }
  const keep = (built, rated, x) => {
    const res = { ok: isSolutionClean(rated, scale, way, seat.drawn), wayName, sideSign: s, hips: built.hips, legs: built.legs, v: x, cost: rated.cost, why: rated.why, least: rated.least, minGap: rated.minGap, maxCrush: rated.maxCrush, touchAt: rated.touchAt };
    if (_solveCache.size >= 256) _solveCache.delete(_solveCache.keys().next().value);
    _solveCache.set(cacheKey, res);
    return res;
  };
  const runOpts = { ...opts, baseDzRig, minDzRig };
  const maxFwdRig = seat.drawn ? (way.fwd ?? 0) + 0.06 : (!seat.floorOnly && !way.floor) ? max(0.16 * invS, (seat.front - MIN_PELVIS_MARGIN - 0.008) * invS - baseDzRig) : 0.16 * invS;
  const longCoat = hem < -0.30 && !hasApronOf(figure);
  const overBoot = Boolean(figure.footwear?.over);
  const start = (way.floor || wayName === 'feet_hang')
    ? { ...way.start, ...(way.floor && seat.solids.length > 0 && !way.start.fwd ? { fwd: [0.05, 0.05] } : {}) }
    : { ...way.start, heel: [0, seat.drawn ? 14 : 9], fwd: seat.drawn?.fit.back && way.leanBack ? [min(way.fwd ?? 0, 0.085), 0.025] : [way.fwd ?? 0, 0.06], liftY: [0, 0.002] };
  if (wayName === 'ankle_on_knee' && longCoat && !opts.startOverride) {
    const deepLounge = seat.hasBack && !seat.open && (seat.drawn?.fit.lean ?? 0) > 28 * RAD;
    if (deepLounge) {
      Object.assign(start, { x: [-0.07, 0.04], z: [0.46, 0.06], out: [28, 8], up: [14, 7], bend: [82, 9], turn: [74, 7], pt: [24, 4] });
    } else {
      Object.assign(start, { x: [-0.06, 0.04], z: [0.50, 0.06], out: [30, 8], up: [8, 7], bend: [84, 9], turn: [72, 7], pt: [24, 4], fwd: [0.05, 0.04] });
    }
  }
  if (wayName === 'ankle_on_knee' && overBoot && !opts.startOverride) {
    start.up = [start.up[0] + 3, start.up[1]];
    start.out = [start.out[0] + 2, start.out[1]];
  }
  if (wayName === 'ankles_under' && overBoot && !opts.startOverride) {
    Object.assign(start, { x: [0.088, 0.035], z: [0.24, 0.05], z2: [0.07, 0.05] });
  }
  if (opts.startOverride) Object.assign(start, opts.startOverride);

  const keys = Object.keys(start), v = {};
  for (let i = 0; i < keys.length; i++) v[keys[i]] = start[keys[i]][0];

  if (wayName === 'feet_down' && seat.drawn && !longCoat && /^(flat|heels)$/.test(seat.drawn.fit.feet) && seat.drawn.fit.z * invS >= minDzRig - 1e-3) {
    // Nothing to search: this is how the person settles.
    const { pose } = seat.drawn.fit, h = pose.hips, r = pose.root;
    const hips = { dx: h.dx * invS, dy: h.dy * invS, dz: h.dz * invS, pitch: 0, yaw: 0, roll: 0 };
    const legs = pose.feet.map((f, i) => {
      const dx = (f.pos[0] - r.x) * invS, dz = (f.pos[2] - r.z) * invS, c = cos(r.yaw), n = sin(r.yaw), k = i ? 1 : -1;
      return buildFootLeg(hipOf(hips, k), k, { x: dx * c - dz * n, z: dx * n + dz * c, lift: f.pitch / RAD, yaw: (f.yaw - r.yaw) / RAD, knee: 4 });
    });
    const rated = rateCandidate(figure, legs, hips, seat, way, s, wayName);
    if (isSolutionClean(rated, scale, way, seat.drawn)) return keep({ hips, legs }, rated, v);
  }

  const evalX = (x) => {
    const built = buildCandidate(figure, way, s, seat, x, runOpts);
    let c = rateCandidate(figure, built.legs, built.hips, seat, way, s, wayName).cost;
    for (let i = 0; i < keys.length; i++) { const k = keys[i]; c += 0.35 * ((x[k] - start[k][0]) / start[k][1]) ** 2; }
    if (x.heel !== undefined) c += (x.heel < 0 ? 60 * (x.heel / 9) ** 2 : 0) + (x.heel > 35 ? 80 * ((x.heel - 35) / 5) ** 2 : 0);
    if (x.fwd !== undefined) c += (x.fwd < -0.04 ? 40 * ((x.fwd + 0.04) / 0.03) ** 2 : 0) + (x.fwd > maxFwdRig ? 60 * ((x.fwd - maxFwdRig) / 0.03) ** 2 : 0);
    if (x.liftY !== undefined) c += (x.liftY < 0 ? 80 * (x.liftY / 0.002) ** 2 : 0) + (x.liftY > 0.0045 ? 80 * ((x.liftY - 0.0045) / 0.002) ** 2 : 0);
    return c;
  };

  const descend = (v0) => {
    let best = evalX(v0);
    for (let step = 1.0; step > 0.025; step *= 0.58) {
      for (let round = 0; round < 10; round++) {
        let moved = false;
        for (let ki = 0; ki < keys.length; ki++) {
          const k = keys[ki], delta = step * start[k][1], old = v0[k];
          v0[k] = old + delta; let c = evalX(v0);
          if (c < best - 1e-9) { best = c; moved = true; continue; }
          v0[k] = old - delta; c = evalX(v0);
          if (c < best - 1e-9) { best = c; moved = true; continue; }
          v0[k] = old;
        }
        if (!moved) break;
      }
    }
    const b = buildCandidate(figure, way, s, seat, v0, runOpts);
    return { b, r: rateCandidate(figure, b.legs, b.hips, seat, way, s, wayName), v: v0 };
  };
  let bestRun = descend(v);
  if (!isSolutionClean(bestRun.r, scale, way, seat.drawn) && way.crossed && !opts.makeOverride) {
    const vAlt = { ...start };
    for (let i = 0; i < keys.length; i++) vAlt[keys[i]] = start[keys[i]][0];
    if (vAlt.up != null) vAlt.up += 5;
    if (vAlt.out != null) vAlt.out -= 3;
    if (vAlt.fwd != null) vAlt.fwd += 0.04;
    const alt = descend(vAlt);
    if (isSolutionClean(alt.r, scale, way, seat.drawn) || alt.r.cost < bestRun.r.cost) bestRun = alt;
  }
  if (seat.drawn && !way.floor && !isSolutionClean(bestRun.r, scale, way, seat.drawn)) {
    // Short legs: heels up and the feet nearer lift the knees off the front edge.
    const vHeel = Object.fromEntries(keys.map((k) => [k, start[k][0] - (/^z\d?$/.test(k) ? 0.07 : 0)]));
    if (vHeel.heel != null) vHeel.heel = 24;
    const alt = descend(vHeel);
    if (isSolutionClean(alt.r, scale, way, seat.drawn) || alt.r.cost < bestRun.r.cost) bestRun = alt;
  }
  return keep(bestRun.b, bestRun.r, bestRun.v);
}
