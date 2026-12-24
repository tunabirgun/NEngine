/**
 * Clothing in one piece.
 *
 * `dressFigure()` replaces a figure's stacked torso shells, coat panels and apron panels with continuous
 * cloth: one closed double-walled surface from hem to collar that follows pelvis, waist and ribcage
 * together and, from the chest down, hangs over body, legs and seat as real cloth does (`hanging_cloth.js`). An
 * apron is a sheet of its own over it, with a waist tape and neck tapes. Every vertex is computed from the posed figure
 * alone, so any frame can be evaluated in any order, and nothing is allocated per frame. Sleeves and
 * trouser legs are tubes from inside shoulder or hip to the cuff that bend without a joint.
 *
 * `createFigure()` applies it by default with a cut suited to `coat` and `apron` (`garments: 'panels'` keeps the
 * simple panel figure).
 */

import * as T from '../core/three.js';
import { clamp, lerp, pi as PI } from '../core/math.js';
import { updateVertexNormals } from '../core/vertex_normals.js';
import { WALL, createBodySurface, smooth } from './hanging_cloth.js';
import {
  CONTACT_AIR, TROUSER_EASE, createSoftRingField, evalOvalPoint,
  createTissueRecord, legSoftnessAt, legTissueAt, markLegs, ovalPenetration, pressOf, smaxPoly,
  softContactPlane, solveSoftRings,
} from './soft_contact.js';
import { splitDepth } from '../library/softness.js';

export { pressOf };

const COLUMNS = 48;
const ROW = 0.0185;
const CREASE = 0.0004; // room left on each side where a sleeve presses against itself
const COLLAR_Y = 0.550;
const WAIST_Y = 0.105;

/**
 * Cuts used by `createFigure()` by default (`garments: 'continuous'`); lengths in rig units from the hip joints.
 * `spare` is the share of extra width at the hem that stands in folds, `cloth` a name in the softness table.
 */
export const GARMENT_CUTS = Object.freeze({
  shirt: Object.freeze({ hem: -0.10, flare: 0, buttons: false, spare: 0.06, cloth: 'cotton' }),
  waistcoat: Object.freeze({ hem: -0.055, flare: 0, buttons: true, spare: 0, cloth: 'wool' }),
  jacket: Object.freeze({ hem: -0.20, flare: 0.02, buttons: true, spare: 0.06, cloth: 'wool' }),
  overcoat: Object.freeze({ hem: -0.40, flare: 0.03, buttons: true, spare: 0.12, cloth: 'woollenTweedHeavyOvercoatCloth' }),
});

// Half width of sleeve and trouser leg against distance from the first joint: 0..1 upper part, 1..2 lower.
const SLEEVE = Object.freeze({
  at: Float64Array.of(0, 0.25, 0.70, 1, 1.30, 1.70, 2),
  width: Float64Array.of(0.0620, 0.0580, 0.0535, 0.0520, 0.0490, 0.0425, 0.0395),
  cap: 0.056, round: 0.062, point: 0.014,
});
const LEG = Object.freeze({
  at: Float64Array.of(0, 0.20, 0.45, 0.80, 1, 1.25, 1.60, 1.88, 2),
  width: Float64Array.of(0.0820, 0.0890, 0.0900, 0.0800, 0.0735, 0.0745, 0.0665, 0.0600, 0.0610),
  cap: 0.070, round: 0.075, point: 0.010,
});

/** Squared minimum distance between two 3D segments `P0->P1` and `Q0->Q1` (Ericson 2004). */
function segSegDistSq(p0x, p0y, p0z, p1x, p1y, p1z, q0x, q0y, q0z, q1x, q1y, q1z) {
  const ux = p1x - p0x, uy = p1y - p0y, uz = p1z - p0z;
  const vx = q1x - q0x, vy = q1y - q0y, vz = q1z - q0z;
  const wx = p0x - q0x, wy = p0y - q0y, wz = p0z - q0z;
  const a = ux * ux + uy * uy + uz * uz;
  const b = ux * vx + uy * vy + uz * vz;
  const c = vx * vx + vy * vy + vz * vz;
  const d = ux * wx + uy * wy + uz * wz;
  const e = vx * wx + vy * wy + vz * wz;
  const D = a * c - b * b;
  let sc, sN, sD = D;
  let tc, tN, tD = D;
  if (D < 1e-12) { sN = 0; sD = 1; tN = e; tD = c; }
  else {
    sN = b * e - c * d;
    tN = a * e - b * d;
    if (sN < 0) { sN = 0; tN = e; tD = c; }
    else if (sN > sD) { sN = sD; tN = e + b; tD = c; }
  }
  if (tN < 0) {
    tN = 0;
    if (-d < 0) sN = 0;
    else if (-d > a) sN = sD;
    else { sN = -d; sD = a; }
  } else if (tN > tD) {
    tN = tD;
    if (-d + b < 0) sN = 0;
    else if (-d + b > a) sN = sD;
    else { sN = -d + b; sD = a; }
  }
  sc = Math.abs(sN) < 1e-12 ? 0 : sN / sD;
  tc = Math.abs(tN) < 1e-12 ? 0 : tN / tD;
  const rx = wx + sc * ux - tc * vx;
  const ry = wy + sc * uy - tc * vy;
  const rz = wz + sc * uz - tc * vz;
  return rx * rx + ry * ry + rz * rz;
}

/**
 * A sleeve or trouser leg as a surface: a tube along the three joints of a limb that turns round the middle
 * one in a curve. Its "height" is minus the distance from the first joint, so it is laid out like the garment.
 * Inside a sharp bend both halves press against each other at the plane that halves the angle, as cloth does in the
 * crook of an arm; without that they would run through each other and show their inner side.
 * Paired trouser legs (`meet()`) also flatten softly against each other along their curved middle lines so legs
 * can cross or rest together without passing through, skipping all work at once whenever legs stay >= 2 cm apart.
 */
function createTubeSurface(arm, { at, width, cap, round, point }, fill = 1) {
  const V = () => new T.Vector3();
  const [d1, d2, from, to, c, x, z, w, crease, crook, lastOuter] = Array.from({ length: 11 }, V);
  const down = new T.Vector3(0, -1, 0);
  const turn = new T.Quaternion();
  const bend = new T.Quaternion();
  const part = new T.Quaternion();
  const still = new T.Quaternion();
  let l1 = 1, l2 = 1, invL1 = 1, invL2 = 1, seg1 = 0, vEnd = 0;
  let folded = 0, kneeBump = 0, r0 = 0, half = 1, near = 0;
  let maxThighR = 0, maxShinR = 0, maxKneeR = 0, maxR = 0;

  // Flat numeric copies of the curved middle line (populated only for paired trouser legs).
  let sx = 0, sy = 0, sz = 0, jx = 0, jy = 0, jz = 0, ex = 0, ey = 0, ez = 0;
  let d1x = 0, d1y = -1, d1z = 0, d2x = 0, d2y = -1, d2z = 0;
  let fx = 0, fy = 0, fz = 0, tx = 0, ty = 0, tz = 0;
  let bx1 = 0, by1 = 0, bz1 = 0, bx2 = 0, by2 = 0, bz2 = 0;
  let kmx = 0, kmy = 0, kmz = 0;
  let c1x = 0, c1y = 0, c1z = 0, invC1 = 1;
  let c2x = 0, c2y = 0, c2z = 0, invC2 = 1;
  let antX = 0, antY = 0, antZ = 1;

  const bounds = {
    sx: 0, sy: 0, sz: 0, fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, ex: 0, ey: 0, ez: 0,
    minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0,
    maxThighR: 0, maxShinR: 0, maxKneeR: 0, effMaxR: 0, sag: 0, kneeBump: 0,
  };

  let other = null;
  let touchReady = false;
  let canTouch = false;
  let bezierReady = false;
  let ovalReady = false;
  let ringTouch = false;
  let ringOval = false;
  let curRow = -1;
  let curShare = 0;
  let lastPressed = false;
  let lastSn = 0, lastCs = 0, lastOuterLen = 0;
  let field = null;
  let fieldCapRow = 0;
  let fieldT0 = 1;
  let fieldInvSpan = 1;
  const axOut = { cx: 0, cy: 0, cz: 0, tx: 0, ty: -1, tz: 0, t: 0, r: 0.08, share: 0, dist: 1, gap: 1, antX: 0, antY: 0, antZ: 1 };
  const ptOut = { cx: 0, cy: 0, cz: 0, tx: 0, ty: -1, tz: 0, r: 0.08, share: 0, antX: 0, antY: 0, antZ: 1 };
  const qOut = { pen: -1, soft: 0.1 };
  const spA = createTissueRecord();
  const spB = createTissueRecord();
  const mwOut = { a: 0, hA: 0, hB: 0, a0: 0.05 };
  const splitOut = { a: 0, b: 0, left: 0 };

  function updateRadii() {
    let mt = 0, ms = 0, mk = 0;
    for (let i = 0; i < width.length; i++) {
      const rw = width[i] * fill;
      if (at[i] <= 1.05 && rw > mt) mt = rw;
      if (at[i] >= 0.95 && rw > ms) ms = rw;
      if (at[i] >= 0.75 && at[i] <= 1.30 && rw > mk) mk = rw;
    }
    maxThighR = mt; maxShinR = ms; maxKneeR = mk;
    maxR = Math.max(mt, ms, mk + point);
    bounds.maxThighR = mt; bounds.maxShinR = ms; bounds.maxKneeR = mk;
  }
  updateRadii();

  function widthAt(share) {
    let i = 0;
    const last = at.length - 2;
    while (i < last && share > at[i + 1]) i++;
    return (width[i] + ((width[i + 1] - width[i]) * (share - at[i])) / (at[i + 1] - at[i])) * fill;
  }

  function ensureBezier() {
    if (bezierReady) return;
    bezierReady = true;
    vEnd = Math.max(round, l2 - 0.004);
    invL1 = 1 / l1; invL2 = 1 / l2;
    seg1 = Math.max(0, l1 - round);
    d1x = d1.x; d1y = d1.y; d1z = d1.z;
    d2x = d2.x; d2y = d2.y; d2z = d2.z;
    fx = from.x; fy = from.y; fz = from.z;
    tx = to.x; ty = to.y; tz = to.z;
    bx1 = 2 * (jx - fx); by1 = 2 * (jy - fy); bz1 = 2 * (jz - fz);
    bx2 = fx - 2 * jx + tx; by2 = fy - 2 * jy + ty; bz2 = fz - 2 * jz + tz;
    kmx = fx + 0.5 * bx1 + 0.25 * bx2; kmy = fy + 0.5 * by1 + 0.25 * by2; kmz = fz + 0.5 * bz1 + 0.25 * bz2;
    c1x = kmx - fx; c1y = kmy - fy; c1z = kmz - fz;
    invC1 = 1 / Math.max(1e-12, c1x * c1x + c1y * c1y + c1z * c1z);
    c2x = tx - kmx; c2y = ty - kmy; c2z = tz - kmz;
    invC2 = 1 / Math.max(1e-12, c2x * c2x + c2y * c2y + c2z * c2z);
    bounds.fx = fx; bounds.fy = fy; bounds.fz = fz;
    bounds.tx = tx; bounds.ty = ty; bounds.tz = tz;
    bounds.sag = 0.25 * round * Math.sqrt((d2x - d1x) ** 2 + (d2y - d1y) ** 2 + (d2z - d1z) ** 2);
    // Anterior shin direction: `-crook` projected perpendicular to shin axis `d2`.
    let ax = d1x - d2x, ay = d1y - d2y, az = d1z - d2z;
    if (ax * ax + ay * ay + az * az < 1e-4) { ax = 0; ay = 0; az = 1; }
    const ad = ax * d2x + ay * d2y + az * d2z;
    ax -= ad * d2x; ay -= ad * d2y; az -= ad * d2z;
    const al = Math.hypot(ax, ay, az);
    if (al > 1e-4) { antX = ax / al; antY = ay / al; antZ = az / al; }
    else { antX = 0; antY = 0; antZ = 1; }
  }

  /** Closest parameter on the quadratic knee Bézier `from -> joint -> to` via 2 sub-chords + 2 Newton steps. */
  function kneeClosestQ(px, py, pz) {
    const u1 = clamp(((px - fx) * c1x + (py - fy) * c1y + (pz - fz) * c1z) * invC1, 0, 1);
    const e1x = px - (fx + u1 * c1x), e1y = py - (fy + u1 * c1y), e1z = pz - (fz + u1 * c1z);
    const u2 = clamp(((px - kmx) * c2x + (py - kmy) * c2y + (pz - kmz) * c2z) * invC2, 0, 1);
    const e2x = px - (kmx + u2 * c2x), e2y = py - (kmy + u2 * c2y), e2z = pz - (kmz + u2 * c2z);
    let q = e1x * e1x + e1y * e1y + e1z * e1z <= e2x * e2x + e2y * e2y + e2z * e2z ? 0.5 * u1 : 0.5 + 0.5 * u2;
    for (let it = 0; it < 2; it++) {
      const qx = fx + q * (bx1 + q * bx2) - px, qy = fy + q * (by1 + q * by2) - py, qz = fz + q * (bz1 + q * bz2) - pz;
      const vx = bx1 + 2 * q * bx2, vy = by1 + 2 * q * by2, vz = bz1 + 2 * q * bz2;
      const df = vx * vx + vy * vy + vz * vz + 2 * (qx * bx2 + qy * by2 + qz * bz2);
      if (df > 1e-9) q = clamp(q - (qx * vx + qy * vy + qz * vz) / df, 0, 1);
    }
    return q;
  }

  /** Closest point, unpressed radius, tangent, and signed gap to this leg's curved middle line. */
  function closestAxis(px, py, pz, out) {
    const u = clamp((px - sx) * d1x + (py - sy) * d1y + (pz - sz) * d1z, 0, seg1);
    let bestCx = sx + u * d1x, bestCy = sy + u * d1y, bestCz = sz + u * d1z;
    let bestTx = d1x, bestTy = d1y, bestTz = d1z;
    let dx = px - bestCx, dy = py - bestCy, dz = pz - bestCz;
    let bestD = Math.sqrt(dx * dx + dy * dy + dz * dz);
    let bestR = widthAt(u * invL1);
    let bestGap = bestD - bestR;
    let bestT = u, bestSh = u * invL1;

    const vRaw = (px - jx) * d2x + (py - jy) * d2y + (pz - jz) * d2z;
    const v = clamp(vRaw, round, vEnd);
    const sCx = jx + v * d2x, sCy = jy + v * d2y, sCz = jz + v * d2z;
    dx = px - sCx; dy = py - sCy; dz = pz - sCz;
    const d2Sq = dx * dx + dy * dy + dz * dz;
    const r2 = widthAt(1 + v * invL2);
    const lim2 = bestGap + r2;
    if (lim2 <= 0 || d2Sq < lim2 * lim2) {
      const sD = Math.sqrt(d2Sq);
      let g2;
      if (vRaw > vEnd) {
        const past = vRaw - vEnd;
        const radOut = Math.max(0, Math.sqrt(Math.max(0, d2Sq - past * past)) - r2);
        g2 = Math.sqrt(radOut * radOut + past * past);
      } else g2 = sD - r2;
      if (g2 < bestGap) {
        bestGap = g2; bestD = sD; bestR = r2; bestT = l1 + v; bestSh = 1 + v * invL2;
        bestCx = sCx; bestCy = sCy; bestCz = sCz; bestTx = d2x; bestTy = d2y; bestTz = d2z;
      }
    }

    const kdx = px - jx, kdy = py - jy, kdz = pz - jz;
    const limK = round + maxKneeR + kneeBump + Math.max(0, bestGap);
    if (kdx * kdx + kdy * kdy + kdz * kdz < limK * limK) {
      const q = kneeClosestQ(px, py, pz);
      const kCx = fx + q * (bx1 + q * bx2), kCy = fy + q * (by1 + q * by2), kCz = fz + q * (bz1 + q * bz2);
      const t = l1 - round + 2 * round * q;
      const sh = t <= l1 ? t * invL1 : 1 + (t - l1) * invL2;
      let kR = widthAt(sh);
      if (kneeBump > 1e-6) {
        const sq = Math.sin(PI * q);
        kR += kneeBump * sq * sq;
      }
      dx = px - kCx; dy = py - kCy; dz = pz - kCz;
      const kD = Math.sqrt(dx * dx + dy * dy + dz * dz);
      const gk = kD - kR;
      if (gk < bestGap) {
        const vx = bx1 + 2 * q * bx2, vy = by1 + 2 * q * by2, vz = bz1 + 2 * q * bz2;
        const vl = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
        bestGap = gk; bestD = kD; bestR = kR; bestT = t; bestSh = sh;
        bestCx = kCx; bestCy = kCy; bestCz = kCz; bestTx = vx / vl; bestTy = vy / vl; bestTz = vz / vl;
      }
    }

    out.cx = bestCx; out.cy = bestCy; out.cz = bestCz;
    out.tx = bestTx; out.ty = bestTy; out.tz = bestTz;
    out.t = bestT; out.r = bestR; out.share = bestSh; out.dist = bestD; out.gap = bestGap;
    out.antX = antX; out.antY = antY; out.antZ = antZ;
    return out;
  }

  /** Exact Sampson signed penetration (> 0 inside oval) and local softness of `(px, py, pz)` on this leg. */
  function ovalQuery(px, py, pz, out) {
    closestAxis(px, py, pz, axOut);
    const { cx, cy, cz, tx: btx, ty: bty, tz: btz, t, r, share, dist } = axOut;
    let pen = -axOut.gap;
    if (field && field.anyActive) {
      const fIdx = clamp((fieldT0 - t) * fieldInvSpan, 0, fieldCapRow);
      const i0 = Math.floor(fIdx), i1 = i0 < fieldCapRow ? i0 + 1 : i0, u = fIdx - i0;
      const ci = field.cIn[i0] + (field.cIn[i1] - field.cIn[i0]) * u;
      const co = field.cOut[i0] + (field.cOut[i1] - field.cOut[i0]) * u;
      const wd = field.wide[i0] + (field.wide[i1] - field.wide[i0]) * u;
      if (Math.abs(wd - 1) >= 1e-5 || Math.abs(ci - 1) >= 1e-5) {
        let nx = field.nx[i0] + (field.nx[i1] - field.nx[i0]) * u;
        let ny = field.ny[i0] + (field.ny[i1] - field.ny[i0]) * u;
        let nz = field.nz[i0] + (field.nz[i1] - field.nz[i0]) * u;
        const dnT = nx * btx + ny * bty + nz * btz;
        nx -= dnT * btx; ny -= dnT * bty; nz -= dnT * btz;
        const nl = Math.sqrt(nx * nx + ny * ny + nz * nz) || 1;
        nx /= nl; ny /= nl; nz /= nl;
        pen = ovalPenetration(px, py, pz, cx, cy, cz, r, ci, co, wd, nx, ny, nz, bty * nz - btz * ny, btz * nx - btx * nz, btx * ny - bty * nx, btx, bty, btz);
        if (t >= l1 + vEnd - 1e-4 && -axOut.gap < pen) pen = -axOut.gap;
      }
    }
    const antDot = share > 1 && dist > 1e-6 ? ((px - cx) * antX + (py - cy) * antY + (pz - cz) * antZ) / dist : 0;
    out.pen = pen; out.soft = legSoftnessAt(share, antDot);
    return out;
  }

  /** Minimum signed clearance `||p - C(t)|| - R(t)` from `(px, py, pz)` to this leg's unpressed surface. */
  const minGap = (px, py, pz) => closestAxis(px, py, pz, axOut).gap;

  /** Fast early reject: exits in one AABB test whenever both legs stay >= 2 cm apart (standing / plain seated). */
  function checkCanTouch() {
    const ob = other.bounds;
    const pad = bounds.effMaxR + ob.effMaxR + 0.002;
    if (
      bounds.maxX + pad < ob.minX || bounds.minX - pad > ob.maxX ||
      bounds.maxY + pad < ob.minY || bounds.minY - pad > ob.maxY ||
      bounds.maxZ + pad < ob.minZ || bounds.minZ - pad > ob.maxZ
    ) return false;
    ensureBezier();
    other.ensureBezier();
    const krA = maxKneeR + bounds.sag + kneeBump;
    const krB = ob.maxKneeR + ob.sag + ob.kneeBump;
    const segA = [
      [sx, sy, sz, fx, fy, fz, maxThighR],
      [fx, fy, fz, tx, ty, tz, krA],
      [tx, ty, tz, ex, ey, ez, maxShinR],
    ];
    const segB = [
      [ob.sx, ob.sy, ob.sz, ob.fx, ob.fy, ob.fz, ob.maxThighR],
      [ob.fx, ob.fy, ob.fz, ob.tx, ob.ty, ob.tz, krB],
      [ob.tx, ob.ty, ob.tz, ob.ex, ob.ey, ob.ez, ob.maxShinR],
    ];
    for (let i = 0; i < 3; i++) {
      const a = segA[i];
      for (let j = 0; j < 3; j++) {
        const b = segB[j];
        const lim = a[6] + b[6] + 0.002;
        if (segSegDistSq(a[0], a[1], a[2], a[3], a[4], a[5], b[0], b[1], b[2], b[3], b[4], b[5]) < lim * lim) return true;
      }
    }
    return false;
  }

  function refresh() {
    d1.subVectors(arm.joint.position, arm.shoulder.position);
    d2.subVectors(arm.end.position, arm.joint.position);
    l1 = d1.length();
    l2 = d2.length();
    d1.divideScalar(l1);
    d2.divideScalar(l2);
    folded = 0.5 - 0.5 * d1.dot(d2);
    crease.addVectors(d1, d2).normalize();
    crook.subVectors(d2, d1).normalize();
    turn.setFromUnitVectors(down, d1);
    bend.setFromUnitVectors(d1, d2);
    from.copy(arm.joint.position).addScaledVector(d1, -round);
    to.copy(arm.joint.position).addScaledVector(d2, round);
    if (!other) return;

    kneeBump = point * folded;
    sx = arm.shoulder.position.x; sy = arm.shoulder.position.y; sz = arm.shoulder.position.z;
    jx = arm.joint.position.x; jy = arm.joint.position.y; jz = arm.joint.position.z;
    ex = arm.end.position.x; ey = arm.end.position.y; ez = arm.end.position.z;
    bounds.sx = sx; bounds.sy = sy; bounds.sz = sz;
    bounds.ex = ex; bounds.ey = ey; bounds.ez = ez;
    bounds.minX = sx < jx ? (sx < ex ? sx : ex) : (jx < ex ? jx : ex);
    bounds.maxX = sx > jx ? (sx > ex ? sx : ex) : (jx > ex ? jx : ex);
    bounds.minY = sy < jy ? (sy < ey ? sy : ey) : (jy < ey ? jy : ey);
    bounds.maxY = sy > jy ? (sy > ey ? sy : ey) : (jy > ey ? jy : ey);
    bounds.minZ = sz < jz ? (sz < ez ? sz : ez) : (jz < ez ? jz : ez);
    bounds.maxZ = sz > jz ? (sz > ez ? sz : ez) : (jz > ez ? jz : ez);
    bounds.kneeBump = kneeBump;
    bounds.effMaxR = Math.max(maxThighR, maxShinR, maxKneeR + kneeBump);
    bezierReady = false;
    touchReady = false;
    canTouch = false;
    ovalReady = false;
    ringTouch = false;
    ringOval = false;
    curRow = -1;
    lastPressed = false;
  }

  function section(y) {
    const t = -y;
    const share = t <= l1 ? Math.max(0, t / l1) : 1 + Math.min(1, (t - l1) / l2);
    curShare = share;
    let i = 0;
    while (i < at.length - 2 && share > at[i + 1]) i++;
    r0 = lerp(width[i], width[i + 1], (share - at[i]) / (at[i + 1] - at[i])) * fill;
    if (t < 0) r0 *= Math.sqrt(Math.max(1e-4, 1 - (t / cap) ** 2));
    const q = clamp((t - l1 + round) / (2 * round), 0, 1);
    half = q < 0.5 ? -1 : 1;
    near = smooth(0.02, 0.15, folded) * smooth(3.5 * round, 2 * round, Math.abs(t - l1));
    if (q <= 0) c.copy(arm.shoulder.position).addScaledVector(d1, t);
    else if (q >= 1) c.copy(arm.joint.position).addScaledVector(d2, t - l1);
    else {
      c.copy(from).multiplyScalar((1 - q) * (1 - q)).addScaledVector(arm.joint.position, 2 * q * (1 - q)).addScaledVector(to, q * q);
      r0 += point * folded * Math.sin(PI * q) ** 2; // cloth is pushed out over the point of elbow or knee
    }
    part.copy(still).slerp(bend, q * q * (3 - 2 * q)).multiply(turn);
    x.set(1, 0, 0).applyQuaternion(part);
    z.set(0, 0, 1).applyQuaternion(part);
  }

  const radius = () => r0;
  function place(r, sn, cs, out, offset = 0) {
    w.copy(x).multiplyScalar(r * sn).addScaledVector(z, r * cs);
    out.copy(c).add(w);
    const room = half * w.subVectors(out, arm.joint.position).dot(crease) - (offset < 0 ? CREASE + 0.001 : CREASE);
    return room < 0 ? out.addScaledVector(crease, -half * room) : out;
  }

  /** Half width as drawn, a pressed leg being wider than a resting one. */
  function drawnWidth(share) {
    const t = share <= 1 ? share * l1 : l1 + (share - 1) * l2;
    const i = clamp(Math.round((fieldT0 - t) * fieldInvSpan), 0, fieldCapRow);
    return widthAt(share) * (canTouch && ovalReady && field.anyActive ? field.wide[i] : 1);
  }

  /** Samples curved-axis centre, tangent, unpressed radius, share, and anterior direction at distance `t` from hip. */
  function sampleAxis(t, out) {
    const sh = t <= l1 ? Math.max(0, t * invL1) : 1 + Math.min(1, (t - l1) * invL2);
    let r = widthAt(sh);
    const q = clamp((t - l1 + round) / (2 * round), 0, 1);
    if (q <= 0) {
      out.cx = sx + t * d1x; out.cy = sy + t * d1y; out.cz = sz + t * d1z;
      out.tx = d1x; out.ty = d1y; out.tz = d1z;
    } else if (q >= 1) {
      const v = t - l1;
      out.cx = jx + v * d2x; out.cy = jy + v * d2y; out.cz = jz + v * d2z;
      out.tx = d2x; out.ty = d2y; out.tz = d2z;
    } else {
      out.cx = fx + q * (bx1 + q * bx2); out.cy = fy + q * (by1 + q * by2); out.cz = fz + q * (bz1 + q * bz2);
      const sq = Math.sin(PI * q);
      r += kneeBump * sq * sq;
      const vx = bx1 + 2 * q * bx2, vy = by1 + 2 * q * by2, vz = bz1 + 2 * q * bz2;
      const vl = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1;
      out.tx = vx / vl; out.ty = vy / vl; out.tz = vz / vl;
    }
    out.r = r; out.share = sh; out.antX = antX; out.antY = antY; out.antZ = antZ;
    return out;
  }

  /** Pass 1: scans unpressed contacts along this leg and computes smoothed area-preserving ovals. */
  function buildOvalField(heights, capRow) {
    if (ovalReady) return;
    ovalReady = true;
    ensureBezier();
    other.ensureBezier();
    const count = capRow + 1;
    if (!field || field.t.length < count) field = createSoftRingField(count);
    fieldCapRow = capRow;
    fieldT0 = -heights[0];
    const spanT = fieldT0 - (-heights[capRow]);
    fieldInvSpan = spanT > 1e-6 ? capRow / spanT : 0;

    for (let i = 0; i < count; i++) {
      const t = -heights[i];
      sampleAxis(t, ptOut);
      const { cx: rcx, cy: rcy, cz: rcz, tx: rtx, ty: rty, tz: rtz, r, share: sh } = ptOut;
      field.t[i] = t; field.r[i] = r;
      field.tx[i] = rtx; field.ty[i] = rty; field.tz[i] = rtz;

      other.closestAxis(rcx, rcy, rcz, axOut);
      const ov = r + axOut.r - axOut.dist;
      const need = ov + CONTACT_AIR;
      const invD = axOut.dist > 1e-6 ? 1 / axOut.dist : 0;
      const ux = (axOut.cx - rcx) * invD, uy = (axOut.cy - rcy) * invD, uz = (axOut.cz - rcz) * invD;
      const antOwn = sh > 1 ? ux * antX + uy * antY + uz * antZ : 0;
      const antOth = axOut.share > 1 ? -(ux * axOut.antX + uy * axOut.antY + uz * axOut.antZ) : 0;
      legTissueAt(sh, antOwn, spA);
      const sOwn = legSoftnessAt(sh, antOwn);
      field.soft[i] = sOwn;
      field.rawBeta[i] = spA.beta;

      if (need > 0 && !(sh < 0.20 && axOut.share < 0.20)) {
        legTissueAt(axOut.share, antOth, spB);
        markLegs(spA, spB, need, r, axOut.r, mwOut);
        splitDepth(spA, spB, { depth: need, radius: mwOut.a0, stopA: spA.stop + TROUSER_EASE, stopB: spB.stop + TROUSER_EASE, out: splitOut });
        const sOth = legSoftnessAt(axOut.share, antOth);
        const depth = splitOut.a + splitOut.left * (sOwn + sOth > 1e-18 ? sOwn / (sOwn + sOth) : 0);
        field.rawQ[i] = r > 1e-5 ? depth / (2 * r) : 0;
        field.rawOv[i] = Math.max(0, ov);
        field.rawSpan[i] = mwOut.a + mwOut.hA;
        field.rawNx[i] = ux; field.rawNy[i] = uy; field.rawNz[i] = uz;
      } else {
        field.rawQ[i] = 0; field.rawOv[i] = 0; field.rawSpan[i] = 0;
        field.rawNx[i] = 1; field.rawNy[i] = 0; field.rawNz[i] = 0;
      }
    }
    solveSoftRings(field, count);
  }

  function evalSurfaceAt(i, r, ox, oy, oz, ownSoft, kMax, lam) {
    const px = c.x + lam * ox, py = c.y + lam * oy, pz = c.z + lam * oz;
    const penA = ovalPenetration(px, py, pz, c.x, c.y, c.z, r, field.cIn[i], field.cOut[i], field.wide[i], field.nx[i], field.ny[i], field.nz[i], field.mx[i], field.my[i], field.mz[i], field.tx[i], field.ty[i], field.tz[i]);
    other.ovalQuery(px, py, pz, qOut);
    const g2 = softContactPlane(penA, qOut.pen, ownSoft, qOut.soft, CONTACT_AIR);
    return Number.isFinite(g2) ? smaxPoly(-penA, g2, kMax * (ownSoft + qOut.soft > 1e-18 ? ownSoft / (ownSoft + qOut.soft) : 0)) : -penA;
  }

  function prepareTouch(heights, capRow) {
    if (!other) return false;
    if (!touchReady) {
      canTouch = checkCanTouch();
      touchReady = true;
      other.setTouch(canTouch);
    }
    if (canTouch && heights) {
      buildOvalField(heights, capRow);
      other.buildOvalField(heights, capRow);
    }
    return canTouch;
  }

  function setTouch(val) { canTouch = val; touchReady = true; }

  function checkRingTouch(rowIdx) {
    curRow = rowIdx;
    lastPressed = false;
    if (!field || rowIdx < 0 || rowIdx > fieldCapRow) {
      ringOval = false;
      ringTouch = false;
      return false;
    }
    ringOval = field.qIn[rowIdx] > 1e-5 || Math.abs(field.wide[rowIdx] - 1) > 1e-5;
    const creasePad = near > 0 ? 0.025 * folded : 0;
    const reach = Math.max(field.wide[rowIdx], 1.15) * r0 + field.filletK[rowIdx] + 0.004 + creasePad;
    ringTouch = other.minGap(c.x, c.y, c.z) < reach;
    return ringOval || ringTouch;
  }

  function placeTouch(r, sn, cs, out, offset = 0) {
    if (offset < 0 && lastPressed && lastSn === sn && lastCs === cs) {
      const nextLen = Math.max(lastOuterLen - WALL, 0.4 * lastOuterLen);
      out.copy(c).addScaledVector(lastOuter, lastOuterLen > 1e-6 ? nextLen / lastOuterLen : 0);
      const room = half * w.subVectors(out, arm.joint.position).dot(crease) - (CREASE + 0.001);
      return room < 0 ? out.addScaledVector(crease, -half * room) : out;
    }
    const i = curRow;
    if (ringOval && i >= 0 && i <= fieldCapRow) {
      const dirX = x.x * sn + z.x * cs, dirY = x.y * sn + z.y * cs, dirZ = x.z * sn + z.z * cs;
      evalOvalPoint(field, i, r, c.x, c.y, c.z, dirX, dirY, dirZ, out);
    } else {
      w.copy(x).multiplyScalar(r * sn).addScaledVector(z, r * cs);
      out.copy(c).add(w);
    }
    const room = half * w.subVectors(out, arm.joint.position).dot(crease) - (offset < 0 ? CREASE + 0.001 : CREASE);
    if (room < 0) out.addScaledVector(crease, -half * room);
    if (offset < 0 || !ringTouch || i < 0 || i > fieldCapRow) return out;

    const ox = out.x - c.x, oy = out.y - c.y, oz = out.z - c.z;
    const ownLen = Math.sqrt(ox * ox + oy * oy + oz * oz);
    if (ownLen < 1e-6) return out;
    const antOwn = curShare > 1.0 ? (ox * antX + oy * antY + oz * antZ) / ownLen : 0;
    const ownSoft = legSoftnessAt(curShare, antOwn);
    const kMax = field.filletK[i];

    // Fast exit: outside the contact + rounded border band (no bisection for ~75% of vertices).
    const gHi = evalSurfaceAt(i, r, ox, oy, oz, ownSoft, kMax, 1);
    if (gHi <= 1e-5) {
      lastPressed = false;
      return out;
    }
    let lo = 0, hi = 1;
    let fLo = -r, fHi = gHi;
    for (let it = 0; it < 6; it++) {
      const m = 0.5 * (lo + hi);
      const fm = evalSurfaceAt(i, r, ox, oy, oz, ownSoft, kMax, m);
      if (fm > 0) { hi = m; fHi = fm; }
      else { lo = m; fLo = fm; }
    }
    // One conservative linear interpolation step gives sub-0.1 mm precision in 8 total evaluations.
    const lam = fLo < 0 && fHi > 0 ? clamp(lo + (hi - lo) * (-fLo / (fHi - fLo)) * 0.98, lo, hi) : lo;
    out.set(c.x + lam * ox, c.y + lam * oy, c.z + lam * oz);
    const roomPost = half * w.subVectors(out, arm.joint.position).dot(crease) - CREASE;
    if (roomPost < 0) out.addScaledVector(crease, -half * roomPost);
    lastPressed = true;
    lastSn = sn; lastCs = cs;
    lastOuter.set(out.x - c.x, out.y - c.y, out.z - c.z);
    lastOuterLen = lastOuter.length();
    return out;
  }

  /**
   * In the crook of a bent limb the faces pressed together inside would shade the edge of the fold: there the
   * normal of a point is the direction away from the limb. Returns its share, 0 away from the crook.
   */
  function facing(sn, cs, out) {
    if (near === 0) return 0;
    out.copy(x).multiplyScalar(sn).addScaledVector(z, cs);
    return near * smooth(-0.1, 0.3, out.dot(crook));
  }
  /** Gives the tube another width along the limb: `at` and `width` as in `LEG`. */
  const recut = (cut) => { ({ at, width } = cut); updateRadii(); };
  /** Pairs this trouser leg with the other leg so they flatten where they press. */
  const meet = (tube) => { other = tube; };
  return {
    refresh, section, radius, place, drawnWidth, facing, recut, meet, closestAxis, sampleAxis, ovalQuery, minGap, bounds, ensureBezier,
    buildOvalField, prepareTouch, setTouch, checkRingTouch, placeTouch, length: () => l1 + l2,
  };
}

/** Closed cloth over a fixed grid of heights and angles; `cut(u, w)` returns `[height, angle, offset]`. */
function createClothPart(K, figure, surface, { name, material, rows, columns, ring, cut }) {
  const stride = columns + 1;
  const count = (rows + 1) * stride;
  const heights = new Float64Array(rows + 1);
  const sines = new Float64Array(count);
  const cosines = new Float64Array(count);
  const offsets = new Float64Array(count);
  const angles = new Float64Array(count);
  const positions = new Float32Array(count * 6);
  const uvs = new Float32Array(count * 4);
  for (let i = 0; i <= rows; i++) {
    for (let j = 0; j <= columns; j++) {
      const k = i * stride + j;
      const [y, angle, offset = 0] = cut(i / rows, j / columns);
      heights[i] = y;
      sines[k] = Math.sin(angle);
      cosines[k] = Math.cos(angle);
      offsets[k] = offset;
      angles[k] = angle;
      uvs[2 * k] = uvs[2 * (k + count)] = angle * 0.17;
      uvs[2 * k + 1] = uvs[2 * (k + count) + 1] = y;
    }
  }
  const index = [];
  const quad = (m, n, o, r) => index.push(m, n, o, m, o, r);
  for (let i = 0; i < rows; i++) {
    for (let j = 0; j < columns; j++) {
      const k = i * stride + j;
      quad(k, k + 1, k + stride + 1, k + stride);
      quad(count + k, count + k + stride, count + k + stride + 1, count + k + 1);
    }
  }
  const last = rows * stride;
  for (let j = 0; j < columns; j++) {
    quad(j, count + j, count + j + 1, j + 1);
    quad(last + j, last + j + 1, count + last + j + 1, count + last + j);
  }
  // An open front is closed along its two edges, as an open sheet is.
  const slit = surface.open ?? null;
  const apart = (i) => !ring || (slit !== null && heights[i] <= slit);
  for (let i = 0; i < rows; i++) {
    if (apart(i)) {
      const k = i * stride;
      const e = k + columns;
      quad(k, k + stride, count + k + stride, count + k);
      quad(e, count + e, count + e + stride, e + stride);
    }
  }
  const geometry = new T.BufferGeometry();
  geometry.setAttribute('position', new T.BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new T.BufferAttribute(uvs, 2));
  geometry.setIndex(index);
  const mesh = K.solid(K.mesh(figure.body, geometry, material));
  mesh.name = name;
  Object.assign(mesh.userData, { nxDynamicGeometry: true, nxDynamicVertices: true, nxNoBake: true, nxGarment: true });
  mesh.frustumCulled = false;
  const v = new T.Vector3();
  const n = new T.Vector3();
  let capRow = rows;
  for (let i = 0; i <= rows; i++) { if (heights[i] > 0) { capRow = Math.max(1, i - 1); break; } }
  let prevPositions = null;

  function copySeam(row) {
    const kEnd = row + columns;
    positions[3 * kEnd] = positions[3 * row];
    positions[3 * kEnd + 1] = positions[3 * row + 1];
    positions[3 * kEnd + 2] = positions[3 * row + 2];
    const iS = 3 * (row + count), iE = 3 * (kEnd + count);
    positions[iE] = positions[iS]; positions[iE + 1] = positions[iS + 1]; positions[iE + 2] = positions[iS + 2];
  }

  function drapeTouch() {
    for (let i = 0; i <= rows; i++) {
      const row = i * stride;
      surface.section(heights[i]);
      if (!surface.checkRingTouch(i)) {
        for (let j = 0; j <= columns; j++) {
          const k = row + j;
          const r = surface.radius(sines[k], cosines[k]) + offsets[k];
          surface.place(r, sines[k], cosines[k], v, offsets[k]).toArray(positions, 3 * k);
          surface.place(Math.max(r - WALL, 0.4 * r), sines[k], cosines[k], v, offsets[k] - WALL).toArray(positions, 3 * (k + count));
        }
        continue;
      }
      for (let j = 0; j < columns; j++) {
        const k = row + j;
        const r = surface.radius(sines[k], cosines[k]) + offsets[k];
        surface.placeTouch(r, sines[k], cosines[k], v, offsets[k]).toArray(positions, 3 * k);
        surface.placeTouch(Math.max(r - WALL, 0.4 * r), sines[k], cosines[k], v, offsets[k] - WALL).toArray(positions, 3 * (k + count));
      }
      copySeam(row);
    }
  }

  function drape() {
    let changed = !geometry.attributes.normal;
    if (ring && surface.prepareTouch && surface.prepareTouch(heights, capRow)) {
      if (!prevPositions) prevPositions = new Float32Array(positions.length);
      prevPositions.set(positions);
      drapeTouch();
      for (let i = 0; i < positions.length && !changed; i++) changed = positions[i] !== prevPositions[i];
    } else {
      for (let i = 0; i <= rows; i++) {
        surface.section(heights[i]);
        for (let j = 0; j <= columns; j++) {
          const k = i * stride + j;
          const r = surface.radius(sines[k], cosines[k]) + offsets[k];
          surface.place(r, sines[k], cosines[k], v, offsets[k], false, angles[k]);
          let o = 3 * k;
          let fx = Math.fround(v.x);
          let fy = Math.fround(v.y);
          let fz = Math.fround(v.z);
          if (positions[o] !== fx || positions[o + 1] !== fy || positions[o + 2] !== fz) {
            positions[o] = fx;
            positions[o + 1] = fy;
            positions[o + 2] = fz;
            changed = true;
          }
          surface.place(Math.max(r - WALL, 0.4 * r), sines[k], cosines[k], v, offsets[k] - WALL, true, angles[k]);
          o = 3 * (k + count);
          fx = Math.fround(v.x);
          fy = Math.fround(v.y);
          fz = Math.fround(v.z);
          if (positions[o] !== fx || positions[o + 1] !== fy || positions[o + 2] !== fz) {
            positions[o] = fx;
            positions[o + 1] = fy;
            positions[o + 2] = fz;
            changed = true;
          }
        }
      }
    }
    if (!changed) return;
    geometry.attributes.position.needsUpdate = true;
    updateVertexNormals(geometry);
    if (!ring) return;
    const N = geometry.attributes.normal;
    for (let i = 0; i <= rows && surface.facing; i++) {
      surface.section(heights[i]);
      for (let j = 0; j <= columns; j++) {
        const k = i * stride + j;
        const share = surface.facing(sines[k], cosines[k], v);
        if (share === 0) continue;
        n.fromBufferAttribute(N, k).lerp(v, share).normalize();
        N.setXYZ(k, n.x, n.y, n.z);
      }
    }
    for (let wall = 0; wall < 2; wall++) {
      for (let i = 0; i <= rows; i++) {
        if (apart(i)) continue;
        const s = wall * count + i * stride;
        const e = s + columns;
        v.set(N.getX(s) + N.getX(e), N.getY(s) + N.getY(e), N.getZ(s) + N.getZ(e)).normalize();
        N.setXYZ(s, v.x, v.y, v.z);
        N.setXYZ(e, v.x, v.y, v.z);
      }
    }
  }
  return { mesh, drape, press: () => surface.prepareTouch?.(heights, capRow) };
}

/**
 * Dresses a figure in continuous cloth and keeps it draped after every `figure.applyPose()`.
 *
 * @param {object} K - Atelier instance
 * @param {object} figure - Result of `createFigure()`
 * @param {object} spec
 * @param {object} spec.top - `{ material, hem = -0.10, flare = 0, spare = 0.10, cloth = 'cotton', buttons = null, lapels = null }`. `hem` is
 *   the length in rig units from the hip joints (negative is lower), `flare` the extra width per unit of length, `spare` the
 *   share of extra width at the hem that stands in folds, `cloth` a name in the softness table (`material.userData.cloth`
 *   comes first), `buttons` a material for a buttoned front edge, `lapels` a material for turned-back lapels.
 * @param {object} [spec.apron] - `{ material, hem = -0.36, bib = 0.37 }`; `bib: null` gives a waist apron.
 * @returns {{ parts: object[], drape: Function, rest: Function, recutLegs: Function }} Also stored as `figure.garments`. `rest(work)` lets a
 *   planner try many poses without draping the cloth for each of them.
 */
export function dressFigure(K, figure, { top, apron = null }) {
  if (!top?.material) {
    throw new TypeError("dressFigure: top.material is required (pass { top: { material } })");
  }
  if (apron && !apron.material) {
    throw new TypeError("dressFigure: apron.material is required when apron is given (pass { apron: { material } })");
  }
  if (figure.garments) {
    throw new Error(
      `dressFigure: ${figure.name} is already dressed (createFigure() uses one-piece cloth by default; pass garments: 'panels' to createFigure() before calling dressFigure())`,
    );
  }
  const { hem = GARMENT_CUTS.shirt.hem, flare = 0, buttons = null, lapels = null, spare = 0.10 } = top;
  if (!(hem <= 0.05 && hem >= -0.60)) throw new RangeError(`dressFigure: hem ${hem} is outside -0.60..0.05`);
  const legTubes = [];
  const studHeights = [];
  // Buttons end at the hips; a longer coat is open from there, or its hem could not hold a stride. An apron tied over it holds it shut.
  if (buttons) for (let y = lapels ? 0.29 : 0.43; y > Math.max(hem + 0.10, -0.05); y -= 0.105) studHeights.push(y);
  const open = studHeights.length && hem < -0.15 && !apron ? studHeights.at(-1) - 0.02 : null;
  const surface = createBodySurface(figure, {
    hem, collar: COLLAR_Y, rows: Math.ceil((COLLAR_Y - hem) / ROW), columns: COLUMNS, flare, spare, open,
    cloth: top.material.userData?.cloth ?? top.cloth ?? GARMENT_CUTS.shirt.cloth,
  }, (share, bent) => (legTubes.length ? Math.max(legTubes[0].drawnWidth(share), legTubes.at(-1).drawnWidth(share)) : LEG.width[4]) + LEG.point * bent * smooth(0.25, 0, Math.abs(share - 1)));
  const shell = /\.(torsoLower|torsoUpper|lapel)$/;
  figure.root.traverse((o) => { if (o.isMesh && shell.test(o.name)) o.visible = false; });

  const parts = [];
  const add = (suffix, material, rows, columns, ring, cut) => parts.push(createClothPart(K, figure, surface, { name: `${figure.name}.${suffix}`, material, rows, columns, ring, cut }));
  // A buttoned front laps a few millimetres over itself along a narrow placket.
  const lap = (y, angle) => (buttons && y < 0.50 ? 0.0045 * (1 - smooth(0.085, 0.115, Math.abs((angle > PI ? angle - 2 * PI : angle) - 0.02))) : 0);
  add('garment', top.material, Math.ceil((COLLAR_Y - hem) / ROW), COLUMNS, true, (u, w) => {
    const y = lerp(hem, COLLAR_Y, u);
    const angle = surface.around(w);
    return [y, angle, lap(y, angle)];
  });
  // Sleeves and trouser legs in one piece, in place of the rig's separate joints and links.
  const tubes = [];
  for (const limb of figure.limbs) {
    if (limb.a.material !== limb.b.material) continue;
    const cut = limb.arm ? SLEEVE : LEG;
    const tube = createTubeSurface(limb, cut, limb.arm ? 1 : 0.94 + 0.06 * figure.build);
    if (!limb.arm) {
      legTubes.push(tube);
      if (figure.footwear?.legCut) tube.recut(figure.footwear.legCut);
    }
    tube.refresh();
    const long = tube.length() - (limb.arm ? 0.012 : 0.004);
    parts.push(createClothPart(K, figure, tube, {
      name: `${figure.name}.${limb.arm ? 'sleeve' : 'trouser'}`, material: limb.a.material, rows: 46, columns: limb.arm ? 22 : 26, ring: true,
      cut: (u, w) => [u < 0.8 ? lerp(-long, 0, u / 0.8) : cut.cap * Math.sin(((u - 0.8) / 0.2) * (PI / 2)), lerp(-PI, PI, w)],
    }));
    for (const piece of [limb.a, limb.b, limb.shoulder, limb.joint]) piece.visible = false;
    tubes.push(tube);
  }
  if (legTubes.length === 2) {
    legTubes[0].meet(legTubes[1]);
    legTubes[1].meet(legTubes[0]);
  }
  if (lapels) {
    for (const side of [-1, 1]) {
      add('lapelCloth', lapels, 10, 3, false, (u, w) => {
        const inner = lerp(0.05, 0.62, u);
        const width = 0.30 * Math.sin(PI * lerp(0.10, 0.86, u));
        return [lerp(0.31, 0.536, u), side * inner + (side > 0 ? w : w - 1) * width, 0.0085];
      });
    }
  }
  const studs = [];
  for (const y of studHeights) {
    const stud = K.egg(figure.body, buttons, 0, 0, 0, 0.0095, 0.0095, 0.0045, 10);
    stud.name = `${figure.name}.button`;
    stud.userData.nxNoBake = true;
    studs.push({ stud, y });
  }
  if (apron) {
    const low = apron.hem ?? -0.36;
    const waistOnly = apron.bib === null;
    const high = waistOnly ? WAIST_Y + 0.012 : (apron.bib ?? 0.37);
    const half = (y) => (y <= WAIST_Y || waistOnly ? lerp(1.42, 1.62, smooth(low, WAIST_Y, y)) : lerp(1.62, 0.60, smooth(WAIST_Y, WAIST_Y + 0.115, y)));
    // Lift apron and tie over underlying placket, lapels, and covered buttons — tapered with height
    // like `lapLift` so waist aprons have no forward shelf and skirts hang flush where there are no buttons.
    const coveredStuds = studs.filter((s) => s.y >= low - 0.015 && s.y <= high + 0.015);
    const btnMin = coveredStuds.length ? coveredStuds[coveredStuds.length - 1].y : 0;
    const btnMax = coveredStuds.length ? coveredStuds[0].y : 0;
    const btnLoPad = btnMin > -0.10 && btnMin < 0.02 ? 0.11 : 0.025;
    const tieStuds = studs.filter((s) => Math.abs(s.y - WAIST_Y) < 0.022);
    const frontLift = (y, angle) => {
      const placket = buttons
        ? 0.0022 * smooth(hem - 0.02, hem + 0.01, y) * (1 - smooth(0.48, 0.52, y)) * (1 - smooth(0.09, 0.20, Math.abs(angle - 0.02)))
        : 0;
      const btn = coveredStuds.length
        ? 0.0135 * smooth(btnMin - btnLoPad - 0.04, btnMin - btnLoPad, y) * (1 - smooth(btnMax + 0.015, btnMax + 0.036, y)) * (1 - smooth(0.16, 0.42, Math.abs(angle - 0.02)))
        : 0;
      const lapLift = lapels && y > 0.27 ? 0.0060 * smooth(0.27, 0.32, y) * (1 - smooth(0.55, 0.85, Math.abs(angle))) : 0;
      return Math.max(placket, btn, lapLift);
    };
    const tieLift = (y, angle) => {
      if (!tieStuds.length) return 0;
      const aFade = 1 - smooth(0.14, 0.32, Math.abs(angle - 0.02));
      if (aFade <= 0) return 0;
      let lift = 0;
      for (let i = 0; i < tieStuds.length; i++) {
        const dy = Math.abs(y - tieStuds[i].y);
        if (dy < 0.032) lift = Math.max(lift, 0.0110 * (1 - smooth(0.012, 0.032, dy)));
      }
      return lift * aFade;
    };
    const strapLift = lapels ? 0.0055 : 0;
    // The bib lies on the garment; from the tape down the apron hangs as a sheet of its own.
    const below = Math.ceil((WAIST_Y - low) / ROW);
    const above = Math.ceil((high - WAIST_Y) / ROW);
    const heightAt = (i) => (i <= below ? lerp(low, WAIST_Y, i / below) : lerp(WAIST_Y, high, (i - below) / above));
    // The slanting edge of the bib spans the bend of the waist with long faces: it keeps 3 mm more air there.
    const lift = (y, angle) => 0.0095 + frontLift(y, angle) + 0.003 * smooth(0.6, 1.2, Math.abs(angle)) * smooth(0.30, 0.22, y);
    const skirt = surface.hangOver({
      first: WAIST_Y, count: below, step: (WAIST_Y - low) / below, columns: 28, extra: 0.06,
      material: apron.material.userData?.cloth ?? 'cottonTwill',
      angle: (i, j) => ((j / 14) - 1) * half(heightAt(below - i)),
      lift: (i, j) => { const y = heightAt(below - i); return lift(y, ((j / 14) - 1) * half(y)); },
    });
    parts.push(createClothPart(K, figure, skirt, {
      name: `${figure.name}.apron`, material: apron.material, rows: below + above, columns: 28, ring: false,
      cut: (u, w) => {
        const y = heightAt(Math.round(u * (below + above)));
        const angle = lerp(-1, 1, w) * half(y);
        return [y, angle, lift(y, angle)];
      },
    }));
    add('apronTie', apron.material, 1, COLUMNS, true, (u, w) => {
      const y = WAIST_Y - 0.012 + 0.024 * u;
      const angle = lerp(-PI, PI, w);
      return [y, angle, 0.0125 + tieLift(y, angle)];
    });
    if (!waistOnly) {
      for (const side of [-1, 1]) {
        add('apronStrap', apron.material, 24, 1, false, (u, w) => [lerp(high - 0.012, 0.548, u), side * lerp(0.56, 1.05, u) + (0.09 * w - 0.045) * lerp(1, 1.5, u), 0.013 + strapLift]);
      }
    }
  }

  const v = new T.Vector3();
  const sn = Math.sin(0.02);
  const cs = Math.cos(0.02);
  function drape() {
    // Legs first: how wide they press each other is what the cloth over them lies on.
    for (let i = 0; i < tubes.length; i++) tubes[i].refresh();
    for (let i = 0; i < parts.length; i++) parts[i].press();
    surface.refresh();
    for (let i = 0; i < parts.length; i++) parts[i].drape();
    for (let i = 0; i < studs.length; i++) {
      surface.section(studs[i].y);
      studs[i].stud.position.copy(surface.place(surface.radius(sn, cs) + 0.0075, sn, cs, v, 0.0075));
    }
  }
  let resting = false;
  const applyPose = figure.applyPose;
  figure.applyPose = function applyPoseAndDrape(pose) {
    const result = applyPose(pose);
    if (!resting) drape();
    return result;
  };
  /** Runs synchronous `work`, which tries many poses, without draping the cloth for each; it is draped once at the end. */
  function rest(work) {
    if (typeof work !== 'function') throw new TypeError('garments.rest: work must be a function');
    if (work.constructor?.name === 'AsyncFunction') {
      throw new TypeError('garments.rest: work must be synchronous (async callbacks resume after cloth is un-rested)');
    }
    if (resting) {
      const out = work();
      if (out && typeof out.then === 'function') {
        throw new TypeError('garments.rest: work must be synchronous and cannot return a Promise');
      }
      return out;
    }
    resting = true;
    try {
      const out = work();
      if (out && typeof out.then === 'function') {
        throw new TypeError('garments.rest: work must be synchronous and cannot return a Promise');
      }
      return out;
    } finally {
      resting = false;
      drape();
    }
  }
  /** Cuts both trouser legs anew, for boots that are worn over them. */
  function recutLegs(cut) {
    for (const tube of legTubes) tube.recut(cut);
    drape();
  }
  const garments = { parts: parts.map((part) => part.mesh), drape, rest, recutLegs, pressOf: () => pressOf(figure) };
  Object.defineProperty(garments, '_legTubes', { value: legTubes, enumerable: false, configurable: false });
  Object.defineProperty(garments, 'resting', {
    get: () => resting,
    enumerable: true,
    configurable: false,
  });
  for (const part of parts) {
    part.mesh.userData.nxGarments = garments;
    part.mesh.userData.nxFigureName = figure.name;
  }
  for (const { stud } of studs) {
    stud.userData.nxGarments = garments;
    stud.userData.nxFigureName = figure.name;
  }
  figure.garments = garments;
  drape();
  return figure.garments;
}

/**
 * Runs synchronous `work()` while the continuous cloth of all given figures rests (`garments.rest`, nested),
 * returns its result, and drapes each figure once at the end (also if `work()` throws). Accepts a single figure,
 * an array/iterable/`Set`, a `Map`, or a `{ name: figure }` map; figures without continuous cloth are left alone.
 *
 * `work` must be synchronous (async callbacks and Promises are refused). Do NOT run checks that read drawn
 * clothes inside `restClothes()` — including `auditBodies`, `auditOverlaps`, `auditMovingParts`, `auditHair`,
 * `auditWornFootwear`, `auditAppearances`, `findHidden`, `auditFrameSpatial`, `auditWorld`, `auditManifolds`,
 * `auditTransforms`, `auditMirrors`, `auditSignsSeen`, `auditLooseParts`, `auditConnections`, `auditHandleAccess`,
 * `auditClearance`, `auditVertexColors`, `computeSceneSignature`, `auditSeekParity`, and `fingerprintScene`.
 */
export function restClothes(figures, work) {
  if (typeof work !== 'function') throw new TypeError('restClothes: work must be a function');
  if (work.constructor?.name === 'AsyncFunction') {
    throw new TypeError('restClothes: work must be synchronous (async callbacks resume after cloth is un-rested)');
  }
  const raw = !figures
    ? []
    : typeof figures.applyPose === 'function'
      ? [figures]
      : figures instanceof Map
        ? [...figures.values()]
        : Array.isArray(figures)
          ? figures
          : typeof figures[Symbol.iterator] === 'function'
            ? [...figures]
            : typeof figures === 'object'
              ? Object.values(figures)
              : [];
  const list = raw.filter((f) => typeof f?.garments?.rest === 'function');
  const run = (i) => {
    if (i < list.length) return list[i].garments.rest(() => run(i + 1));
    const out = work();
    if (out && typeof out.then === 'function') {
      throw new TypeError('restClothes: work must be synchronous and cannot return a Promise');
    }
    return out;
  };
  return run(0);
}

/**
 * Refuses any figure or garment mesh whose continuous cloth is currently resting (`figure.garments.resting === true`).
 * Accepts a figure, an `Object3D` (root, figure root, or individual garment mesh), a director (`{ evaluate, scene }`),
 * an array/iterable/`Set`, a `Map`, or a plain `{ name: figure | Object3D | Object3D[] }` map.
 * Call from every check that reads drawn clothes so frozen garments are never audited silently.
 */
export function assertClothesDraped(target, checkName = 'cloth check') {
  if (!target) return;
  const restingNames = [];
  const seenFigures = new Set();
  const seenObjects = new Set();
  const noteResting = (label) => {
    const who = label || 'unnamed figure';
    if (!restingNames.includes(who)) restingNames.push(who);
  };
  const checkFigure = (fig) => {
    if (!fig || typeof fig !== 'object' || seenFigures.has(fig)) return;
    seenFigures.add(fig);
    if (fig.garments?.resting === true) noteResting(fig.name);
  };
  const visit = (item) => {
    if (!item || typeof item !== 'object') return;
    if (seenObjects.has(item)) return;
    seenObjects.add(item);
    if (typeof item.applyPose === 'function' || item.garments) {
      checkFigure(item);
      return;
    }
    if (typeof item.traverse === 'function') {
      item.traverse((o) => {
        if (o.userData?.figure) checkFigure(o.userData.figure);
        else if (o.userData?.nxGarments?.resting === true) noteResting(o.userData.nxFigureName || o.name);
      });
      return;
    }
    if (item instanceof Map) {
      for (const v of item.values()) visit(v);
      return;
    }
    if (Array.isArray(item) || typeof item[Symbol.iterator] === 'function') {
      for (const v of item) visit(v);
      return;
    }
    if (typeof item.evaluate === 'function' && item.scene) {
      visit(item.scene);
      if (Array.isArray(item.worlds)) {
        for (const w of item.worlds) if (w?.root) visit(w.root);
      }
      return;
    }
    for (const v of Object.values(item)) visit(v);
  };
  visit(target);
  if (restingNames.length > 0) {
    throw new Error(
      `${checkName}: clothes of ${restingNames.join(', ')} are resting (frozen inside restClothes() / garments.rest()). ` +
      'Run checks that read drawn clothes outside restClothes() so garments drape for each pose.',
    );
  }
}
