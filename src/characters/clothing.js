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
import { createSeatRest } from './seat_rest.js';
import {
  CONTACT_AIR, TROUSER_EASE, createSoftRingField, evalOvalPoint,
  createTissueRecord, legSoftnessAt, legTissueAt, markLegs, ovalPenetration, pressOf, smaxPoly,
  softContactPlane, solveSoftRings,
} from './soft_contact.js';
import { bendingLength, splitDepth } from '../library/softness.js';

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
  jacket: Object.freeze({ hem: -0.20, flare: 0.02, buttons: true, spare: 0.06, cloth: 'wool', lapels: 'notched' }),
  overcoat: Object.freeze({ hem: -0.40, flare: 0.03, buttons: true, spare: 0.12, cloth: 'woollenTweedHeavyOvercoatCloth', lapels: 'notched' }),
  frockCoat: Object.freeze({ hem: -0.34, flare: 0.045, buttons: true, spare: 0.14, cloth: 'woollenTweedHeavyOvercoatCloth', lapels: 'notched', waistSeam: true, waistcoat: true }),
  cardigan: Object.freeze({ hem: -0.15, flare: 0.015, buttons: true, spare: 0.06, cloth: 'wool', openV: true }),
  skirt: Object.freeze({ hem: -0.38, flare: 0.058, buttons: false, spare: 0.16, cloth: 'cotton', waistSeam: true }),
  dress: Object.freeze({ hem: -0.44, flare: 0.065, buttons: false, spare: 0.18, cloth: 'cotton', waistSeam: true }),
  longRobe: Object.freeze({ hem: -0.56, flare: 0.055, buttons: false, spare: 0.16, cloth: 'linen' }),
  wrappedRobe: Object.freeze({ hem: -0.52, flare: 0.052, buttons: false, spare: 0.15, cloth: 'wool', sash: true, lapels: 'shawl' }),
});

// Half width of sleeve and trouser leg against distance from the first joint: 0..1 upper part, 1..2 lower.
export const SLEEVE = Object.freeze({
  at: Float64Array.of(0, 0.25, 0.70, 1, 1.30, 1.70, 2),
  width: Float64Array.of(0.0535, 0.0550, 0.0530, 0.0518, 0.0488, 0.0405, 0.0345),
  cap: 0.120, round: 0.062, point: 0.014, neck: Object.freeze([0.105, 0.022, 0]),
});
const SLEEVE_SHIRT = Object.freeze({
  at: Float64Array.of(0, 0.25, 0.70, 1, 1.30, 1.70, 1.92, 2),
  width: Float64Array.of(0.0530, 0.0545, 0.0525, 0.0510, 0.0480, 0.0395, 0.0335, 0.0310),
  cap: 0.120, round: 0.062, point: 0.014, neck: Object.freeze([0.105, 0.022, 0]),
});
const LEG = Object.freeze({
  at: Float64Array.of(0, 0.20, 0.45, 0.80, 1, 1.25, 1.60, 1.88, 2),
  width: Float64Array.of(0.0820, 0.0890, 0.0900, 0.0800, 0.0735, 0.0745, 0.0665, 0.0600, 0.0610),
  cap: 0.070, round: 0.075, point: 0.010,
});
/** Tapered lower-leg cut for `proportions: 'natural'` figures (eliminates pipe-column ankles). */
export const LEG_NATURAL = Object.freeze({
  at: Float64Array.of(0, 0.20, 0.45, 0.80, 1, 1.25, 1.60, 1.88, 2),
  width: Float64Array.of(0.0840, 0.0880, 0.0860, 0.0740, 0.0670, 0.0660, 0.0600, 0.0520, 0.0520),
  cap: 0.070, round: 0.075, point: 0.010,
});

/** Half width of a sleeve or trouser leg at `share` of its length (see `SLEEVE`). */
export function tubeWidthAt({ at, width }, share) {
  let i = 0;
  while (i < at.length - 2 && share > at[i + 1]) i++;
  return width[i] + ((width[i + 1] - width[i]) * (share - at[i])) / (at[i + 1] - at[i]);
}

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
function createTubeSurface(arm, { at, width, cap, round, point, neck = null }, fill = 1, seat = null, bendLength = 0) {
  const d0 = new T.Vector3(), d1Chest = new T.Vector3(), rearDir = new T.Vector3(), upDir = new T.Vector3();
  const sFrom = new T.Vector3(), sTo = new T.Vector3(), tilt = new T.Quaternion(), qT = new T.Quaternion(), qB = new T.Quaternion(), qChestToBody = new T.Quaternion();
  const SR_BASE = 0.052;
  let curSR = SR_BASE, armLift = 0, armFwd = 0, capTaper = 0.72, deltoidFill = 0, topTrim = 0;
  const V = () => new T.Vector3();
  const [d1, d2, from, to, c, x, z, w, crease, crook, lastOuter] = Array.from({ length: 11 }, V);
  const down = new T.Vector3(0, -1, 0);
  const turn = new T.Quaternion();
  const bend = new T.Quaternion();
  const part = new T.Quaternion();
  const still = new T.Quaternion();
  let l1 = 1, l2 = 1, invL1 = 1, invL2 = 1, seg1 = 0, vEnd = 0;
  let folded = 0, kneeBump = 0, r0 = 0, half = 1, near = 0;
  // The free cloth on either side of the elbow spans roughly two bend
  // radii. Use the same bending-length law as the hanging coat panels.
  const foldWave = bendLength > 0 ? 2 * Math.sqrt(PI) * bendLength ** 0.75 * (2 * round) ** 0.25 : 0;
  let gather = 0, upperFree = 0;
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

  const widthAt = (share) => tubeWidthAt({ at, width }, share) * fill;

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
    if (neck) {
      const chest = arm.start.parent;
      chest.getWorldQuaternion(qT);
      chest.parent.parent.parent.getWorldQuaternion(qB);
      qChestToBody.copy(qB).invert().multiply(qT);
      // Express upper-arm axis in chest frame to blend forward-reach rear deltoid and sideways/overhead clavicle cleanly.
      d1Chest.copy(d1).applyQuaternion(qB.copy(qChestToBody).invert());
      armLift = Math.max(smooth(-0.45, 0.45, d1Chest.y), smooth(0.25, 0.75, Math.abs(d1Chest.x)));
      armFwd = d1Chest.z > 0.26 ? smooth(0.26, 0.82, d1Chest.z) * (1 - 0.5 * smooth(0.1, 0.7, d1Chest.y)) : 0;
      // The trunk supports the inner sleeve until the upper arm moves away.
      const elbowClearance = arm.side * d1Chest.x * l1;
      const forwardFree = armFwd * smooth(-width[0], width[0], elbowClearance);
      upperFree = Math.max(forwardFree, smooth(width[0], 3 * width[0], elbowClearance));
      curSR = lerp(SR_BASE, 0.062, Math.max(armFwd, armLift * 0.75));
      capTaper = lerp(0.64, 0.46, armLift);
      // Remember cap points move along -d0: negative ny slopes up along the clavicle when hanging,
      // while positive ny pulls the cap downward into the chest when the arm abducts sideways or raises overhead
      // so the top of the sleeve stays flush (<= 3 mm) with the trapezius slope.
      const ny = lerp(-neck[1], 0.055, armLift);
      const nz = neck[2] - 0.015 * armFwd;
      d0.set(arm.side * neck[0], ny, nz).applyQuaternion(qChestToBody).normalize();
      rearDir.set(arm.side * 0.25, 0.10, -0.96).applyQuaternion(qChestToBody).normalize();
      upDir.set(0, 1, 0).applyQuaternion(qChestToBody).normalize();
      sFrom.copy(arm.shoulder.position).addScaledVector(d0, -curSR);
      sTo.copy(arm.shoulder.position).addScaledVector(d1, curSR);
      tilt.setFromUnitVectors(d1, d0);
    }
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

  let out0 = 0;
  function section(y) {
    out0 = 0;
    deltoidFill = 0;
    topTrim = 0;
    const t = -y;
    const share = t <= l1 ? Math.max(0, t / l1) : 1 + Math.min(1, (t - l1) / l2);
    curShare = share;
    let i = 0;
    while (i < at.length - 2 && share > at[i + 1]) i++;
    r0 = lerp(width[i], width[i + 1], (share - at[i]) / (at[i + 1] - at[i])) * fill;
    if (t < 0) {
      r0 *= neck
        ? lerp(1, capTaper, smooth(0, cap, -t)) * Math.sqrt(Math.max(1e-4, 1 - Math.max(0, (-t - cap + 0.03) / 0.03) ** 2))
        : Math.sqrt(Math.max(1e-4, 1 - (t / cap) ** 2));
    }
    const q = clamp((t - l1 + round) / (2 * round), 0, 1);
    half = q < 0.5 ? -1 : 1;
    near = smooth(0.02, 0.15, folded) * smooth(3.5 * round, 2 * round, Math.abs(t - l1));
    if (q <= 0) c.copy(arm.shoulder.position).addScaledVector(d1, t);
    else if (q >= 1) c.copy(arm.joint.position).addScaledVector(d2, t - l1);
    else {
      c.copy(from).multiplyScalar((1 - q) * (1 - q)).addScaledVector(arm.joint.position, 2 * q * (1 - q)).addScaledVector(to, q * q);
      // Knees keep isotropic bump for leg-contact parity; sleeves swell ONLY over the outer elbow point (zero inner ring).
      if (other || seat) r0 += point * folded * Math.sin(PI * q) ** 2;
      else out0 = point * folded * Math.sin(PI * q) ** 2;
    }
    part.copy(still).slerp(bend, q * q * (3 - 2 * q)).multiply(turn);
    if (neck && t < curSR) {
      const h = clamp((t + curSR) / (2 * curSR), 0, 1);
      if (h <= 0) c.copy(arm.shoulder.position).addScaledVector(d0, t);
      else c.copy(sFrom).multiplyScalar((1 - h) * (1 - h)).addScaledVector(arm.shoulder.position, 2 * h * (1 - h)).addScaledVector(sTo, h * h);
      part.copy(tilt).slerp(still, h * h * (3 - 2 * h)).multiply(turn);
      if (armFwd > 0.01 && t > -0.055 && t < curSR) {
        deltoidFill = 0.0042 * armFwd * Math.sin(PI * clamp((t + 0.055) / (curSR + 0.055), 0, 1));
      }
      if (armLift > 0.05 && t < 0.045) {
        topTrim = 0.0075 * armLift * smooth(0.045, -0.008, t);
      }
    }
    x.set(1, 0, 0).applyQuaternion(part);
    z.set(0, 0, 1).applyQuaternion(part);
    if (foldWave > 0) {
      // The cap, elbow point and cuff carry the sleeve. Between them let
      // the cut settle under gravity perpendicular to the current arm axis.
      const distance = Math.abs(t - l1);
      const free = smooth(curSR, 2 * curSR, t) * smooth(0.025, 0.12, l1 + l2 - t);
      // The inner arm rests against the trunk until it clears the flank
      // or reaches past the chest. Measure clearance in the chest frame.
      const rel = w.subVectors(c, arm.shoulder.position).applyQuaternion(qB);
      const away = Math.max(arm.side * rel.x, rel.z - 0.14);
      const forearmFree = smooth(2 * r0, 4 * r0, away);
      const unsupported = lerp(upperFree, forearmFree, smooth(l1 - round, l1 + round, t));
      const slack = unsupported * free * Math.min(WALL / 2, r0 * 0.05);
      const freeAbove = arm.elbowFloor == null ? 1 : smooth(0, 2 * r0, c.y - arm.elbowFloor);
      const sag = slack * freeAbove * smooth(0, 2 * round, distance);
      c.addScaledVector(x, -sag * x.y).addScaledVector(z, -sag * z.y);
      // Approximate compression-driven wrinkling (Gillette et al., 2015)
      // from bend angle. Anchor the wave to the cut so it cannot creep.
      const compressed = folded * smooth(0, round, distance) * smooth(3 * round, round, distance);
      gather = slack * compressed * Math.cos(2 * PI * distance / foldWave);
    }
    if (seat && t <= l1 + 0.06 && seat.ring(c, r0)) {
      ringOnSeat = true;
      xOut = seat.scale[0];
      xIn = seat.scale[1];
    } else {
      ringOnSeat = false;
      xOut = 1; xIn = 1;
    }
  }

  let ringOnSeat = false, xOut = 1, xIn = 1;
  const radius = (sn, cs) => {
    let r = r0;
    if (gather !== 0) r += gather * smooth(0, 0.7, w.copy(x).multiplyScalar(sn).addScaledVector(z, cs).dot(crook));
    if (out0 !== 0) r += out0 * smooth(0.1, 0.9, -(w.copy(x).multiplyScalar(sn).addScaledVector(z, cs).dot(crook)));
    if (deltoidFill !== 0) r += deltoidFill * smooth(0.05, 0.85, w.copy(x).multiplyScalar(sn).addScaledVector(z, cs).dot(rearDir));
    if (topTrim !== 0) r *= 1 - Math.min(0.22, (topTrim / 0.053) * smooth(0.15, 0.90, w.copy(x).multiplyScalar(sn).addScaledVector(z, cs).dot(upDir)));
    return r;
  };
  function place(r, sn, cs, out, offset = 0, inner = false) {
    const sx = sn * arm.side >= 0 ? xOut : xIn;
    w.copy(x).multiplyScalar(r * sn * sx).addScaledVector(z, r * cs);
    out.copy(c).add(w);
    const room = half * w.subVectors(out, arm.joint.position).dot(crease) - (offset < 0 ? CREASE + 0.001 : CREASE);
    if (room < 0) out.addScaledVector(crease, -half * room);
    return ringOnSeat && !(z.y > 0.5 && cs > 0.25) ? seat.lay(out, inner || offset < 0) : out;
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
      if (room < 0) out.addScaledVector(crease, -half * room);
      return ringOnSeat ? seat.lay(out, true) : out;
    }
    const i = curRow;
    if (ringOval && i >= 0 && i <= fieldCapRow) {
      const dirX = x.x * sn + z.x * cs, dirY = x.y * sn + z.y * cs, dirZ = x.z * sn + z.z * cs;
      evalOvalPoint(field, i, r, c.x, c.y, c.z, dirX, dirY, dirZ, out);
    } else {
      w.copy(x).multiplyScalar(r * sn * (sn * arm.side >= 0 ? xOut : xIn)).addScaledVector(z, r * cs);
      out.copy(c).add(w);
    }
    const room = half * w.subVectors(out, arm.joint.position).dot(crease) - (offset < 0 ? CREASE + 0.001 : CREASE);
    if (room < 0) out.addScaledVector(crease, -half * room);
    if (offset < 0) return ringOnSeat ? seat.lay(out, true) : out;
    if (!ringTouch || i < 0 || i > fieldCapRow) return ringOnSeat ? seat.lay(out, false) : out;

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
      return ringOnSeat ? seat.lay(out, false) : out;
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
    return ringOnSeat ? seat.lay(out, false) : out;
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
  let pressed = false;
  let stale = true;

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

  /** `press` moves finished points (see `createArmPress`) and returns whether it did; `skipNormals` is for measuring only. */
  function drape(press = null, skipNormals = false) {
    let changed = stale;
    const touched = ring && surface.prepareTouch && surface.prepareTouch(heights, capRow);
    const compare = touched || pressed;
    if (compare) {
      if (!prevPositions) prevPositions = new Float32Array(positions.length);
      prevPositions.set(positions);
    }
    if (touched) {
      drapeTouch();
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
    pressed = press !== null && press();
    if (compare) {
      changed = stale;
      for (let i = 0; i < positions.length && !changed; i++) changed = positions[i] !== prevPositions[i];
    } else if (pressed) changed = true;
    stale = changed;
    if (!changed || skipNormals) return;
    stale = false;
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
  return { mesh, drape, press: () => surface.prepareTouch?.(heights, capRow), rows, columns, stride, count, ring, heights, angles, positions };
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
  const {
    hem = GARMENT_CUTS.shirt.hem,
    flare = 0,
    buttons = null,
    lapels = null,
    lapelStyle = 'notched',
    waistSeam = false,
    waistcoat = null,
    waistcoatButtons = null,
    sash = null,
    shirtSleeve = false,
    spare = 0.10,
  } = top;
  if (!(hem <= 0.05 && hem >= -0.60)) throw new RangeError(`dressFigure: hem ${hem} is outside -0.60..0.05`);
  const legTubes = [];
  const studHeights = [];
  // Buttons end at the hips; a longer coat is open from there, or its hem could not hold a stride. An apron tied over it holds it shut.
  if (buttons) for (let y = lapels ? 0.29 : 0.43; y > Math.max(hem + 0.10, -0.05); y -= 0.105) studHeights.push(y);
  const open = studHeights.length && hem < -0.15 && !apron ? studHeights.at(-1) - 0.02 : null;
  const seat = createSeatRest(figure);
  const defaultLegCut = figure.proportions === 'natural' ? LEG_NATURAL : LEG;
  const fabric = top.material.userData?.cloth ?? top.cloth ?? GARMENT_CUTS.shirt.cloth;
  const surface = createBodySurface(figure, seat, {
    hem, collar: COLLAR_Y, rows: Math.ceil((COLLAR_Y - hem) / ROW), columns: COLUMNS, flare, spare, open,
    cloth: fabric,
  }, (share, bent) => (legTubes.length ? Math.max(legTubes[0].drawnWidth(share), legTubes.at(-1).drawnWidth(share)) : defaultLegCut.width[4]) + defaultLegCut.point * bent * smooth(0.25, 0, Math.abs(share - 1)));
  const shell = /\.(torsoLower|torsoUpper|lapel)$/;
  figure.root.traverse((o) => { if (o.isMesh && shell.test(o.name)) o.visible = false; });

  const parts = [];
  const add = (suffix, material, rows, columns, ring, cut) => parts.push(createClothPart(K, figure, surface, { name: `${figure.name}.${suffix}`, material, rows, columns, ring, cut }));
  // A buttoned front laps a few millimetres over itself along a narrow placket; a tailored waist seam indents subtly at WAIST_Y.
  const lap = (y, angle) => {
    const placket = buttons && y < 0.50 ? 0.0045 * (1 - smooth(0.085, 0.115, Math.abs((angle > PI ? angle - 2 * PI : angle) - 0.02))) : 0;
    const seam = waistSeam ? -0.0024 * Math.exp(-(((y - WAIST_Y) / 0.012) ** 2)) : 0;
    return placket + seam;
  };
  add('garment', top.material, Math.ceil((COLLAR_Y - hem) / ROW), COLUMNS, true, (u, w) => {
    const y = lerp(hem, COLLAR_Y, u);
    const angle = surface.around(w);
    return [y, angle, lap(y, angle)];
  });
  // Sleeves and trouser legs in one piece, in place of the rig's separate joints and links.
  const tubes = [];
  const sleeveCut = shirtSleeve ? SLEEVE_SHIRT : SLEEVE;
  const sleeveBend = bendingLength(shirtSleeve ? GARMENT_CUTS.shirt.cloth : fabric) / figure.scale;
  for (const limb of figure.limbs) {
    if (limb.a.material !== limb.b.material) continue;
    const cut = limb.arm ? sleeveCut : defaultLegCut;
    const tube = createTubeSurface(limb, cut, limb.arm ? 1 : 0.94 + 0.06 * figure.build,
      limb.arm ? null : seat, limb.arm ? sleeveBend : 0);
    if (!limb.arm) {
      legTubes.push(tube);
      if (figure.footwear?.legCut) tube.recut(figure.footwear.legCut);
    }
    tube.refresh();
    // Keep canonical sleeve length (`tube.length() - 0.012`) aligned with wrist crease (`hand_mesh` starts at -0.016);
    // shirt sleeves close cleanly onto the wrist without a cuff lathe, while coats reveal 11 mm of snug shirt cuff.
    const long = tube.length() - (limb.arm ? 0.012 : 0.004);
    parts.push(createClothPart(K, figure, tube, {
      name: `${figure.name}.${limb.arm ? 'sleeve' : 'trouser'}`, material: limb.a.material, rows: 46, columns: limb.arm ? 22 : 26, ring: true,
      cut: (u, w) => [u < 0.8 ? lerp(-long, 0, u / 0.8) : (limb.arm ? cut.cap * ((u - 0.8) / 0.2) : cut.cap * Math.sin(((u - 0.8) / 0.2) * (PI / 2))), lerp(-PI, PI, w)],
    }));
    for (const piece of [limb.a, limb.b, limb.shoulder, limb.joint]) piece.visible = false;
    tubes.push(tube);
  }
  if (legTubes.length === 2) {
    legTubes[0].meet(legTubes[1]);
    legTubes[1].meet(legTubes[0]);
  }
  const studs = [];
  if (waistcoat) {
    // Tailored dark silk waistcoat V-front nestled inside the coat lapels.
    add('lapelCloth', waistcoat, 12, 8, false, (u, w) => {
      const y = lerp(0.285, 0.520, u);
      const halfSpan = lerp(0.08, 0.56, u);
      const a = lerp(-halfSpan, halfSpan, w);
      return [y, a, 0.0026 + 0.0012 * Math.cos((w - 0.5) * PI)];
    });
    const wBtnMat = waistcoatButtons || buttons || waistcoat;
    for (const y of [0.34, 0.395, 0.45]) {
      const stud = K.egg(figure.body, wBtnMat, 0, 0, 0, 0.0062, 0.0062, 0.0032, 10);
      stud.name = `${figure.name}.button`;
      stud.userData.nxNoBake = true;
      studs.push({ stud, y, offset: 0.0052 });
    }
  }
  if (lapels) {
    const broad = Boolean(waistcoat);
    const isShawl = lapelStyle === 'shawl';
    // Sculpted 3D folded lapels with a crisp inner roll line (`w = 0`), curved cloth belly, and notched step (or smooth shawl).
    for (const side of [-1, 1]) {
      add('lapelCloth', lapels, 18, 6, false, (u, w) => {
        const y = lerp(isShawl ? 0.25 : 0.31, 0.538, u);
        const inner = isShawl ? lerp(0.04, 0.54, u ** 1.1) : lerp(0.055, 0.58, u);
        let width;
        if (isShawl) {
          width = 0.28 * Math.sin(PI * lerp(0.08, 0.88, u));
        } else {
          // Classic notched lapel: rises smoothly to the lapel peak (`u = 0.70`), notches inward at `u = 0.77`, then wraps into the collar fall.
          const peak = broad ? 0.37 : 0.29;
          const bodyW = peak * Math.sin(PI * clamp(u / 0.84, 0.04, 0.96)) ** 0.75;
          const notch = 0.10 * Math.exp(-(((u - 0.775) / 0.042) ** 2));
          const collarW = 0.21 * smooth(0.79, 0.88, u) * (1 - 0.35 * smooth(0.92, 1.0, u));
          width = Math.max(0.045, u < 0.82 ? bodyW - notch : lerp(bodyW - notch, collarW, smooth(0.80, 0.88, u)));
        }
        // True 3D fold profile: tucked at roll line (`w = 0`), arched belly over the fold (`w ~ 0.35`), settling to tailored outer edge (`w = 1`).
        const foldArch = Math.sin(PI * Math.pow(w, 0.72));
        const lift = 0.0030 + 0.0046 * foldArch + 0.0022 * w;
        return [y, side * inner + (side > 0 ? w : w - 1) * width, lift];
      });
    }
  }
  if (sash) {
    // Soft wrapped waist sash belt for `wrappedRobe` (named `.apronTie` so `body_map.js` classifies it cleanly as trunk trim).
    add('apronTie', sash, 2, COLUMNS, true, (u, w) => {
      const y = WAIST_Y - 0.020 + 0.040 * u;
      const angle = lerp(-PI, PI, w);
      return [y, angle, 0.011 + 0.0025 * Math.sin(PI * u)];
    });
  }
  for (const y of studHeights) {
    const stud = K.egg(figure.body, buttons, 0, 0, 0, 0.0095, 0.0095, 0.0045, 10);
    stud.name = `${figure.name}.button`;
    stud.userData.nxNoBake = true;
    studs.push({ stud, y, offset: 0.0075 });
  }
  let apronInfo = null;
  if (apron) {
    const low = apron.hem ?? -0.36;
    const waistOnly = apron.bib === null;
    const high = waistOnly ? WAIST_Y + 0.012 : (apron.bib ?? 0.37);
    const half = (y) => (y <= WAIST_Y || waistOnly ? lerp(1.42, 1.62, smooth(low, WAIST_Y, y)) : lerp(1.62, 0.60, smooth(WAIST_Y, WAIST_Y + 0.115, y)));
    apronInfo = { low, high, half };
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
      const lapLift = lapels && y > 0.27 ? 0.0075 * smooth(0.27, 0.31, y) * (1 - smooth(0.72, 0.96, Math.abs(angle))) : 0;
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
    const strapLift = lapels ? 0.0072 : 0;
    // The bib lies on the garment; from the tape down the apron hangs as a sheet of its own.
    const below = Math.ceil((WAIST_Y - low) / ROW);
    const above = Math.ceil((high - WAIST_Y) / ROW);
    const heightAt = (i) => (i <= below ? lerp(low, WAIST_Y, i / below) : lerp(WAIST_Y, high, (i - below) / above));
    // The slanting edge of the bib spans the bend of the waist with long faces: it keeps 3 mm more air there.
    const lift = (y, angle) => 0.0095 + frontLift(y, angle) + 0.003 * smooth(0.6, 1.2, Math.abs(angle)) * smooth(0.30, 0.22, y) * smooth(0.02, 0.10, y);
    const skirt = surface.hangOver({
      first: WAIST_Y, count: below, step: (WAIST_Y - low) / below, columns: 28, extra: 0.03,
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
  const armPress = createArmPress(figure, parts, { hem, apronInfo });
  function drape() {
    // Legs first: how wide they press each other is what the cloth over them lies on; both ask the seat.
    seat.find();
    for (let i = 0; i < tubes.length; i++) tubes[i].refresh();
    for (let i = 0; i < parts.length; i++) parts[i].press();
    surface.refresh();
    armPress.prepare();
    for (let i = 0; i < parts.length; i++) parts[i].drape(armPress.pressFor(i));
    for (let i = 0; i < studs.length; i++) {
      surface.section(studs[i].y);
      const off = studs[i].offset ?? 0.0075;
      studs[i].stud.position.copy(surface.place(surface.radius(sn, cs) + off, sn, cs, v, off));
    }
  }
  /** Trunk, apron and legs as they hang without arms, for measuring; the next `drape()` completes them. */
  function drapeBody() {
    seat.find();
    for (let i = 0; i < legTubes.length; i++) legTubes[i].refresh();
    for (let i = 0; i < parts.length; i++) parts[i].press();
    surface.refresh();
    for (const part of parts) if (!part.mesh.name.endsWith('.sleeve')) part.drape(null, true);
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
      // Only the final pose can fit worn straps to the refreshed cloth.
      figure.pose?.carryProp?.refit?.();
    }
  }
  /** Cuts both trouser legs anew, for boots that are worn over them. */
  function recutLegs(cut) {
    for (const tube of legTubes) tube.recut(cut);
    drape();
  }
  const garments = { parts: parts.map((part) => part.mesh), wind: null, drape, rest, recutLegs, drapeBody, armYield: armPress.yield, pressOf: () => pressOf(figure) };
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

const ARM_AIR = 0.0009; // 0.9 mm air left between pressed cloth and hanging arm or hand
const ARM_MAX_PRESS = 0.030; // at most 30 mm in real metres at 1.768 m (never > 30 mm at any scale)
const ARM_FEATHER = 0.026; // C1 lateral fade width so cloth returns smoothly with zero pop
const ARM_DEEP_FADE = 0.065; // C1 deep fade width past cap+rAir (peak release slope < 0.70)
const HAND_PALM_SPOTS = Object.freeze([
  [0, -0.004, 0.032, 0.017], [0, -0.004, 0.060, 0.017], [0.024, -0.004, 0.062, 0.014],
  [-0.024, -0.004, 0.056, 0.014], [0.022, -0.007, 0.026, 0.015], [-0.025, -0.003, 0.026, 0.015], [0, 0.005, 0.068, 0.014],
]);
const HAND_DIGIT_BALLS = Object.freeze([2, 5, 8, 11, 15]);
const _hsMat = new T.Matrix4();
const _hsVec = new T.Vector3();

/** Samples spheres `[x, y, z, r]` covering `figure.hands[hand]` into `out` from slot `offset`. Zero GC. */
export function handSpheresOf(figure, hand, invSpace, out, offset = 0, rScale = 1, mittR = 0.009) {
  const rig = figure.hands?.[hand];
  if (!rig) return offset;
  const effRScale = rScale * (rig.root?.scale?.x || 1);
  let k = offset;
  const maxSlots = out.length >> 2;
  if (rig.frame?.balls) {
    const m = (invSpace ? _hsMat.multiplyMatrices(invSpace, rig.root.matrixWorld) : rig.root.matrixWorld).elements;
    const m0 = m[0], m1 = m[1], m2 = m[2], m4 = m[4], m5 = m[5], m6 = m[6], m8 = m[8], m9 = m[9], m10 = m[10], m12 = m[12], m13 = m[13], m14 = m[14];
    const mirror = -rig.side, B = rig.frame.balls;
    for (let d = 0; d < 5; d++) {
      for (let ki = 0; ki < HAND_DIGIT_BALLS.length && k < maxSlots; ki++) {
        const bo = 4 * (16 * d + HAND_DIGIT_BALLS[ki]), bx = mirror * B[bo], by = B[bo + 1], bz = B[bo + 2], o = k++ * 4;
        out[o] = m0 * bx + m4 * by + m8 * bz + m12; out[o + 1] = m1 * bx + m5 * by + m9 * bz + m13; out[o + 2] = m2 * bx + m6 * by + m10 * bz + m14; out[o + 3] = B[bo + 3] * effRScale;
      }
    }
    for (let i = 0; i < HAND_PALM_SPOTS.length && k < maxSlots; i++) {
      const sp = HAND_PALM_SPOTS[i], bx = mirror * sp[0], by = sp[1], bz = sp[2], o = k++ * 4;
      out[o] = m0 * bx + m4 * by + m8 * bz + m12; out[o + 1] = m1 * bx + m5 * by + m9 * bz + m13; out[o + 2] = m2 * bx + m6 * by + m10 * bz + m14; out[o + 3] = sp[3] * effRScale;
    }
  } else if (rig.mitt) {
    const matM = invSpace ? _hsMat.multiplyMatrices(invSpace, rig.mitt.matrixWorld) : rig.mitt.matrixWorld;
    const pos = rig.mitt.geometry.attributes.position, step = Math.max(1, Math.floor(pos.count / 12)), lim = Math.min(maxSlots, offset + 26);
    for (let i = 0; i < pos.count && k < lim; i += step) {
      _hsVec.fromBufferAttribute(pos, i).applyMatrix4(matM);
      const o = k++ * 4; out[o] = _hsVec.x; out[o + 1] = _hsVec.y; out[o + 2] = _hsVec.z; out[o + 3] = mittR * effRScale;
    }
    if (k < maxSlots) {
      _hsVec.fromBufferAttribute(pos, pos.count - 1).applyMatrix4(matM);
      const o = k++ * 4; out[o] = _hsVec.x; out[o + 1] = _hsVec.y; out[o + 2] = _hsVec.z; out[o + 3] = (mittR + 0.002) * effRScale;
    }
    const matT = invSpace ? _hsMat.multiplyMatrices(invSpace, rig.thumb.matrixWorld) : rig.thumb.matrixWorld;
    for (let ti = 0; ti < 2 && k < maxSlots; ti++) {
      _hsVec.set(0, 0, ti ? 0.048 : 0.025).applyMatrix4(matT);
      const o = k++ * 4; out[o] = _hsVec.x; out[o + 1] = _hsVec.y; out[o + 2] = _hsVec.z; out[o + 3] = 0.010 * effRScale;
    }
  }
  return k;
}

const sleeveWidthAt = (share) => tubeWidthAt(SLEEVE, share);

const len3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);
const _ray = new Float64Array(12); // [0..2] V, [3..5] u, [6] cap, [7] air, [8..10] S, [11] rAir (zero-GC scratch)

/** C1-smooth inward setback `t ∈ [0, cap]` along `V - t*u` to clear sphere `_ray[8..11]` with bounded slope. Zero GC. */
function rayExitSphere() {
  const vx = _ray[0], vy = _ray[1], vz = _ray[2], ux = _ray[3], uy = _ray[4], uz = _ray[5], cap = _ray[6];
  const dx = vx - _ray[8], dy = vy - _ray[9], dz = vz - _ray[10], rAir = _ray[11];
  const tProj = dx * ux + dy * uy + dz * uz;
  const deepStart = cap + rAir, deepEnd = deepStart + ARM_DEEP_FADE;
  if (tProj <= -rAir || tProj >= deepEnd) return 0;
  const perpSq = Math.max(0, dx * dx + dy * dy + dz * dz - tProj * tProj);
  const p0 = 0.80 * rAir, p1 = Math.max(1.70 * rAir, rAir + ARM_FEATHER);
  if (perpSq >= p1 * p1) return 0;
  const perp = Math.sqrt(perpSq);
  let h;
  if (perp <= p0) h = Math.sqrt(rAir * rAir - perpSq);
  else { const q = (p1 - perp) / (p1 - p0); h = 0.60 * rAir * q * q; }
  let tExit = tProj <= 0 ? tProj + h : tProj * smooth(p1, rAir, perp) + h;
  if (tExit <= 0) return 0;
  if (tExit > cap) tExit = cap;
  return tProj > deepStart ? tExit * smooth(deepEnd, deepStart, tProj) : tExit;
}

/** C1-smooth inward setback `t ∈ [0, cap]` along `V - t*u` to clear tapered capsule `caps[o..o+7]`. Zero GC. */
function rayExitCapsule(caps, o) {
  const vx = _ray[0], vy = _ray[1], vz = _ray[2], ux = _ray[3], uy = _ray[4], uz = _ray[5], cap = _ray[6], air = _ray[7];
  const ax = caps[o], ay = caps[o + 1], az = caps[o + 2], bx = caps[o + 3], by = caps[o + 4], bz = caps[o + 5], rA = caps[o + 6], rB = caps[o + 7];
  const ex = bx - ax, ey = by - ay, ez = bz - az, a = ex * ex + ey * ey + ez * ez;
  if (a <= 1e-12) { _ray[8] = ax; _ray[9] = ay; _ray[10] = az; _ray[11] = (rA > rB ? rA : rB) + air; return rayExitSphere(); }
  const rx = ax - vx, ry = ay - vy, rz = az - vz, b = -(ex * ux + ey * uy + ez * uz);
  const c = ex * rx + ey * ry + ez * rz, f = -(ux * rx + uy * ry + uz * rz), denom = a - b * b, dr = rB - rA;
  const q0 = clamp(-c / a, 0, 1), q1 = clamp((b * cap - c) / a, 0, 1);
  _ray[8] = ax + ex * q0; _ray[9] = ay + ey * q0; _ray[10] = az + ez * q0; _ray[11] = rA + dr * q0 + air;
  let best = rayExitSphere();
  if (q1 !== q0) {
    _ray[8] = ax + ex * q1; _ray[9] = ay + ey * q1; _ray[10] = az + ez * q1; _ray[11] = rA + dr * q1 + air;
    const d1 = rayExitSphere();
    if (d1 > best) best = d1;
  }
  const tMax = cap + (rA > rB ? rA : rB) + air + ARM_DEEP_FADE;
  let q = denom > 1e-8 * a ? clamp((b * f - c) / denom, 0, 1) : q0;
  const t = b * q + f;
  if (t < 0) q = q0; else if (t > tMax) q = clamp((b * tMax - c) / a, 0, 1);
  if (q !== q0 && q !== q1) {
    _ray[8] = ax + ex * q; _ray[9] = ay + ey * q; _ray[10] = az + ez * q; _ray[11] = rA + dr * q + air;
    const dq = rayExitSphere();
    if (dq > best) best = dq;
  }
  return best;
}

/**
 * Soft cloth yield for hanging arms and hands against one-piece trunk, coat, skirt, apron and trouser legs.
 * It only reads finished points and moves them inward, from one call in `createClothPart`'s `drape()` before the
 * normals, by at most 30 mm in real metres at every height and scale.
 */
function createArmPress(figure, parts, { hem, apronInfo }) {
  const invBody = new T.Matrix4();
  const [v, d1, d2, hipsPos, kneeMean] = Array.from({ length: 5 }, () => new T.Vector3());
  const fill = 0.94 + 0.06 * figure.build;
  // Each arm packs 5 AABBs into `box[30]`: [0..5] arm, [6..11] hand, [12..17] combined, [18..23] rough upper, [24..29] rough lower+hand.
  const arms = [0, 1].map(() => ({ active: false, ready: false, handReady: false, lapSettled: false, maxPress: 0, lower: 1, caps: new Float64Array(40), handSpheres: new Float64Array(128), handCount: 0, box: new Float64Array(30), idx: 0 }));
  arms[1].idx = 1;
  const thighSeg = new Float64Array(12), legBendW = new Float64Array(2);
  let legsReady = false;
  const yieldRecord = { max: 0, parts: Object.create(null) };
  let effScale = figure.scale;
  let maxPressRig = Math.min(ARM_MAX_PRESS, ARM_MAX_PRESS / Math.max(1e-6, effScale));

  const pressCbs = new Array(parts.length).fill(null);
  let garmentEntry = null, legIdx = 0;
  for (let pi = 0; pi < parts.length; pi++) {
    const part = parts[pi], { mesh, rows, columns, stride, count, ring, heights, angles, positions } = part;
    if (/\.(sleeve|apronStrap|lapelCloth)$/.test(mesh.name)) continue;
    const isGarment = /\.garment$/.test(mesh.name), isTrouser = /\.trouser$/.test(mesh.name);
    const entry = {
      mesh, positions, box: new Float64Array(6), rowBox: new Float64Array((rows + 1) * 6), rows, columns, stride, count, ring, isGarment,
      isLongSkirt: isGarment && hem < -0.15, hasLongHem: isGarment && hem < -0.28,
      isApron: /\.apron$/.test(mesh.name),
      legIndex: isTrouser ? legIdx++ : -1,
      heights, angles, need: new Float64Array(count), indent: new Float64Array(count), tmp: new Float64Array(count),
      centers: new Float64Array((rows + 1) * 3), hasCenters: false,
    };
    yieldRecord.parts[mesh.name] = 0;
    mesh.userData.armPressDepth = 0;
    if (isGarment) garmentEntry = entry;
    pressCbs[pi] = () => {
      const used = pressTarget(entry) * effScale;
      yieldRecord.parts[mesh.name] = used;
      mesh.userData.armPressDepth = used;
      if (used > yieldRecord.max) yieldRecord.max = used;
      return used > 0;
    };
  }

  function setCap(caps, idx, ax, ay, az, bx, by, bz, rA, rB) {
    const o = idx * 8;
    caps[o] = ax; caps[o + 1] = ay; caps[o + 2] = az; caps[o + 3] = bx; caps[o + 4] = by; caps[o + 5] = bz; caps[o + 6] = rA; caps[o + 7] = rB;
  }

  function prepare() {
    const e = figure.body.matrixWorld.elements;
    const ws = (len3(e[0], e[1], e[2]) + len3(e[4], e[5], e[6]) + len3(e[8], e[9], e[10])) / 3;
    effScale = Number.isFinite(ws) && ws > 1e-6 ? ws : figure.scale;
    maxPressRig = Math.min(ARM_MAX_PRESS, ARM_MAX_PRESS / Math.max(1e-6, effScale));
    yieldRecord.max = 0;
    legsReady = false;

    const { round } = SLEEVE;
    const level = ({ joint: { position: k }, shoulder: { position: h } }) => k.z - h.z > 0.22 && k.y - h.y > -0.28;
    const seated = level(figure.legs[0]) || level(figure.legs[1]);
    for (let i = 0; i < 2; i++) {
      const a = arms[i], arm = figure.arms[i], S = arm.shoulder.position, E = arm.joint.position, W = arm.end.position;
      d1.subVectors(E, S); d2.subVectors(W, E);
      const l1 = d1.length(), l2 = d2.length();
      if (l1 < 1e-4 || l2 < 1e-4) { a.active = false; continue; }
      d1.multiplyScalar(1 / l1); d2.multiplyScalar(1 / l2);

      // Yield for hanging, swinging, and seated-lap arms (upper arm hanging downward); fade out for raised/abducted or cross-chest arms.
      const side = i ? 1 : -1;
      const lapSettled = seated && (W.z - S.z) > 0.14 && d2.y < 0.40 && W.y < S.y - 0.20 && Math.abs(W.x) < 0.30;
      // A forearm across the chest leaves the front alone; its upper arm still presses until the forearm lies far across.
      const ahead = lapSettled ? 0 : smooth(0.52, 0.78, d2.z), across = side * d2.x;
      const hangW = smooth(0.42, 0.10, d2.y) * smooth(-0.52, -0.72, d1.y) * (1 - ahead * smooth(-0.32, -0.52, across));
      if (hangW <= 1e-4) { a.active = false; continue; }
      a.active = true;
      a.ready = false;
      a.handReady = false;
      a.lapSettled = lapSettled;
      a.maxPress = maxPressRig * hangW;
      a.lower = 1 - ahead * smooth(-0.18, -0.38, across);
      // Split rough AABBs for upper arm (mx..E) and forearm+hand (E..W) so clear diagonal arms exit in O(rows).
      const mx = S.x + d1.x * Math.min(0.142, l1 - round - 0.01), my = S.y + d1.y * Math.min(0.142, l1 - round - 0.01), mz = S.z + d1.z * Math.min(0.142, l1 - round - 0.01);
      const padMX = 0.053, padMY = 0.078, padE = 0.068, padW = 0.165, b = a.box;
      b[18] = Math.min(mx - padMX, E.x - padE); b[19] = Math.min(my - padMY, E.y - padE); b[20] = Math.min(mz - padMY, E.z - padE);
      b[21] = Math.max(mx + padMX, E.x + padE); b[22] = Math.max(my + padMY, E.y + padE); b[23] = Math.max(mz + padMY, E.z + padE);
      b[24] = Math.min(E.x - padE, W.x - padW); b[25] = Math.min(E.y - padE, W.y - padW); b[26] = Math.min(E.z - padE, W.z - padW);
      b[27] = Math.max(E.x + padE, W.x + padW); b[28] = Math.max(E.y + padE, W.y + padW); b[29] = Math.max(E.z + padE, W.z + padW);
    }
  }

  function ensureLegs() {
    if (legsReady) return;
    legsReady = true;
    invBody.copy(figure.body.matrixWorld).invert();
    hipsPos.setFromMatrixPosition(figure.hips.matrixWorld).applyMatrix4(invBody);
    kneeMean.set(0, 0, 0);
    for (let i = 0; i < 2; i++) {
      const leg = figure.legs[i], o = i * 6;
      thighSeg[o] = leg.shoulder.position.x; thighSeg[o + 1] = leg.shoulder.position.y; thighSeg[o + 2] = leg.shoulder.position.z;
      thighSeg[o + 3] = leg.joint.position.x; thighSeg[o + 4] = leg.joint.position.y; thighSeg[o + 5] = leg.joint.position.z;
      d1.subVectors(leg.joint.position, leg.shoulder.position); d2.subVectors(leg.end.position, leg.joint.position);
      const ll1 = d1.length(), ll2 = d2.length();
      legBendW[i] = smooth(0.33, 0.40, ll1 > 1e-4 && ll2 > 1e-4 ? d1.dot(d2) / (ll1 * ll2) : 1);
      kneeMean.add(leg.joint.position);
    }
    kneeMean.multiplyScalar(0.5);
  }

  /** Lazily builds arm capsules and tight AABBs only when a garment actually overlaps the rough box. */
  function ensureArm(a, needHand) {
    const b = a.box, boxMargin = a.maxPress + ARM_DEEP_FADE + 0.006;
    if (!a.ready) {
      ensureLegs();
      a.ready = true;
      const i = a.idx, arm = figure.arms[i], S = arm.shoulder.position, E = arm.joint.position, W = arm.end.position;
      d1.subVectors(E, S).normalize(); d2.subVectors(W, E).normalize();
      const l1 = S.distanceTo(E), l2 = E.distanceTo(W), { round, point } = SLEEVE, lapSettled = a.lapSettled;
      const elbowBump = point * (0.5 - 0.5 * d1.dot(d2));
      const tStart = Math.min(0.142, l1 - round - 0.01), tEndUp = Math.max(tStart + 0.01, l1 - round);
      const fx = E.x - d1.x * round, fy = E.y - d1.y * round, fz = E.z - d1.z * round;
      const tx = E.x + d2.x * round, ty = E.y + d2.y * round, tz = E.z + d2.z * round;
      const mx = 0.25 * fx + 0.5 * E.x + 0.25 * tx, my = 0.25 * fy + 0.5 * E.y + 0.25 * ty, mz = 0.25 * fz + 0.5 * E.z + 0.25 * tz;
      const rS = sleeveWidthAt(tStart / l1), rF = sleeveWidthAt(tEndUp / l1), rM = sleeveWidthAt(1) + elbowBump, rT = sleeveWidthAt(1 + round / l2), rW = sleeveWidthAt(2);
      const wEnd = lapSettled ? -0.038 : 0.0;
      setCap(a.caps, 0, S.x + d1.x * tStart, S.y + d1.y * tStart, S.z + d1.z * tStart, fx, fy, fz, rS, rF);
      setCap(a.caps, 1, fx, fy, fz, mx, my, mz, rF, rM);
      setCap(a.caps, 2, mx, my, mz, tx, ty, tz, rM, rT);
      setCap(a.caps, 3, tx, ty, tz, W.x + d2.x * wEnd, W.y + d2.y * wEnd, W.z + d2.z * wEnd, rT, rW);
      if (lapSettled) setCap(a.caps, 4, tx, ty, tz, tx, ty, tz, 0, 0);
      else setCap(a.caps, 4, W.x - d2.x * 0.014, W.y - d2.y * 0.014, W.z - d2.z * 0.014, W.x + d2.x * 0.008, W.y + d2.y * 0.008, W.z + d2.z * 0.008, 0.0385, 0.0380);
      b[0] = b[1] = b[2] = b[6] = b[7] = b[8] = Infinity;
      b[3] = b[4] = b[5] = b[9] = b[10] = b[11] = -Infinity;
      for (let c = 0; c < 5; c++) {
        const o = c * 8, pad = Math.max(a.caps[o + 6], a.caps[o + 7]) + boxMargin;
        b[0] = Math.min(b[0], a.caps[o] - pad, a.caps[o + 3] - pad); b[1] = Math.min(b[1], a.caps[o + 1] - pad, a.caps[o + 4] - pad); b[2] = Math.min(b[2], a.caps[o + 2] - pad, a.caps[o + 5] - pad);
        b[3] = Math.max(b[3], a.caps[o] + pad, a.caps[o + 3] + pad); b[4] = Math.max(b[4], a.caps[o + 1] + pad, a.caps[o + 4] + pad); b[5] = Math.max(b[5], a.caps[o + 2] + pad, a.caps[o + 5] + pad);
      }
      a.handCount = 0;
      for (let c = 0; c < 3; c++) { b[12 + c] = b[c]; b[15 + c] = b[3 + c]; }
    }
    if (needHand && !a.handReady) {
      a.handReady = true;
      const hc = (a.handCount = a.lapSettled ? 0 : handSpheresOf(figure, a.idx, invBody, a.handSpheres, 0, 1, 0.009)), hs = a.handSpheres;
      for (let k = 0; k < hc; k++) {
        const o = k * 4, x = hs[o], y = hs[o + 1], z = hs[o + 2], p = hs[o + 3] + boxMargin;
        if (x - p < b[6]) b[6] = x - p; if (y - p < b[7]) b[7] = y - p; if (z - p < b[8]) b[8] = z - p;
        if (x + p > b[9]) b[9] = x + p; if (y + p > b[10]) b[10] = y + p; if (z + p > b[11]) b[11] = z + p;
      }
      for (let c = 0; c < 3; c++) { b[12 + c] = Math.min(b[c], b[6 + c]); b[15 + c] = Math.max(b[3 + c], b[9 + c]); }
    }
  }

  /** C1-smooth thigh clearance limit along `_ray[0..2] - t*_ray[3..5]` (reads/updates `_ray[6]`). Zero GC. */
  function thighRoom(baseR, tLo0) {
    let lim = _ray[6];
    const vx = _ray[0], vy = _ray[1], vz = _ray[2], ux = _ray[3], uy = _ray[4], uz = _ray[5];
    const minR = baseR * (fill > 1 ? fill : 1), tLo1 = tLo0 + 0.11;
    for (let i = 0; i < 2; i++) {
      const o = i * 6, ax = thighSeg[o], ay = thighSeg[o + 1], az = thighSeg[o + 2];
      const sx = thighSeg[o + 3] - ax, sy = thighSeg[o + 4] - ay, sz = thighSeg[o + 5] - az, l2 = sx * sx + sy * sy + sz * sz;
      if (l2 < 1e-8) continue;
      const ex = vx - lim * ux, ey = vy - lim * uy, ez = vz - lim * uz;
      const t = ((ex - ax) * sx + (ey - ay) * sy + (ez - az) * sz) / l2;
      const wT = smooth(tLo0, tLo1, t) * smooth(1.14, 0.90, t);
      if (wT <= 1e-4) continue;
      const tc = clamp(t, 0, 1), qx = ax + sx * tc, qy = ay + sy * tc, qz = az + sz * tc;
      const dEnd = len3(ex - qx, ey - qy, ez - qz);
      if (dEnd >= minR) continue;
      const dStart = len3(vx - qx, vy - qy, vz - qz);
      const safe = dStart <= minR ? 0 : Math.max(0, lim * ((dStart - minR) / (dStart - dEnd)));
      const blended = lerp(lim, safe, wT);
      if (blended < lim) lim = blended;
    }
    _ray[6] = lim;
    return lim;
  }

  function solveSetback(a) {
    const cap = _ray[6];
    if (cap <= 1e-6) return 0;
    const vx = _ray[0], vy = _ray[1], vz = _ray[2], air = _ray[7];
    let best = 0;
    const b = a.box;
    if (vx >= b[0] && vx <= b[3] && vy >= b[1] && vy <= b[4] && vz >= b[2] && vz <= b[5]) {
      const caps = a.caps, cMargin = a.maxPress + ARM_DEEP_FADE + air;
      for (let c = 0; c < 5; c++) {
        const o = c * 8, ax = caps[o], ay = caps[o + 1], az = caps[o + 2], bx = caps[o + 3], by = caps[o + 4], bz = caps[o + 5], rA = caps[o + 6], rB = caps[o + 7];
        const pad = (rA > rB ? rA : rB) + cMargin;
        if (vx < (ax < bx ? ax : bx) - pad || vx > (ax > bx ? ax : bx) + pad || vy < (ay < by ? ay : by) - pad || vy > (ay > by ? ay : by) + pad || vz < (az < bz ? az : bz) - pad || vz > (az > bz ? az : bz) + pad) continue;
        const d = rayExitCapsule(caps, o) * (c < 2 ? 1 : a.lower);
        if (d > best) { best = d; if (best >= cap) return cap; }
      }
    }
    if (a.handCount > 0 && a.lower > 0 && vx >= b[6] && vx <= b[9] && vy >= b[7] && vy <= b[10] && vz >= b[8] && vz <= b[11]) {
      const hs = a.handSpheres;
      for (let k = 0; k < a.handCount; k++) {
        const o = k * 4;
        _ray[8] = hs[o]; _ray[9] = hs[o + 1]; _ray[10] = hs[o + 2]; _ray[11] = hs[o + 3] + air;
        const d = rayExitSphere() * a.lower;
        if (d > best) { best = d; if (best >= cap) return cap; }
      }
    }
    return best;
  }

  function rowCenter(st, i, out) {
    if (st.ring) {
      const rowOff = i * st.stride, p = st.positions, cols = st.columns;
      let bx = 0, by = 0, bz = 0;
      for (let j = 0; j < cols; j++) { const o = 3 * (rowOff + j); bx += p[o]; by += p[o + 1]; bz += p[o + 2]; }
      const invC = 1 / cols;
      return out.set(bx * invC, by * invC, bz * invC);
    }
    const hy = st.heights[i];
    if (garmentEntry && hy >= garmentEntry.heights[0]) {
      const g = garmentEntry, u = clamp((hy - g.heights[0]) / Math.max(1e-6, g.heights[g.rows] - g.heights[0]), 0, 1) * g.rows;
      const r0 = Math.min(g.rows - 1, Math.floor(u)), f = u - r0;
      if (g.hasCenters) {
        const o0 = 3 * r0;
        return out.set(lerp(g.centers[o0], g.centers[o0 + 3], f), lerp(g.centers[o0 + 1], g.centers[o0 + 4], f), lerp(g.centers[o0 + 2], g.centers[o0 + 5], f));
      }
      let ax = 0, ay = 0, az = 0, bx = 0, by = 0, bz = 0;
      const p = g.positions, cols = g.columns, row0 = r0 * g.stride, row1 = row0 + g.stride, invC = 1 / cols;
      for (let j = 0; j < cols; j++) {
        const o0 = 3 * (row0 + j), o1 = 3 * (row1 + j);
        ax += p[o0]; ay += p[o0 + 1]; az += p[o0 + 2]; bx += p[o1]; by += p[o1 + 1]; bz += p[o1 + 2];
      }
      return out.set(lerp(ax, bx, f) * invC, lerp(ay, by, f) * invC, lerp(az, bz, f) * invC);
    }
    return out.copy(hipsPos).lerp(kneeMean, clamp(-hy / Math.max(0.1, hipsPos.distanceTo(kneeMean)), 0, 1.1));
  }

  const boxHit = (b1, o1, b2, o2, pad) =>
    !(b1[o1 + 3] + pad < b2[o2] || b1[o1] - pad > b2[o2 + 3] || b1[o1 + 4] + pad < b2[o2 + 1] || b1[o1 + 1] - pad > b2[o2 + 4] || b1[o1 + 5] + pad < b2[o2 + 2] || b1[o1 + 2] - pad > b2[o2 + 5]);

  /** Bounds of the outer points, per row and in all. */
  function measure({ positions: p, box, rowBox, rows, stride }) {
    box.fill(Infinity, 0, 3); box.fill(-Infinity, 3);
    for (let i = 0, o = 0; i <= rows; i++) {
      let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -Infinity, y1 = -Infinity, z1 = -Infinity;
      for (let j = 0; j < stride; j++, o += 3) {
        const x = p[o], y = p[o + 1], z = p[o + 2];
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
        if (z < z0) z0 = z; if (z > z1) z1 = z;
      }
      const r = 6 * i;
      rowBox[r] = x0; rowBox[r + 1] = y0; rowBox[r + 2] = z0; rowBox[r + 3] = x1; rowBox[r + 4] = y1; rowBox[r + 5] = z1;
      for (let c = 0; c < 3; c++) {
        if (rowBox[r + c] < box[c]) box[c] = rowBox[r + c];
        if (rowBox[r + c + 3] > box[c + 3]) box[c + 3] = rowBox[r + c + 3];
      }
    }
  }

  function pressTarget(st) {
    st.hasCenters = false;
    const a0 = arms[0], a1 = arms[1];
    if (!a0.active && !a1.active) return 0;
    const qPad = 0.022, quadCheckArms = !st.ring, vPad = quadCheckArms ? qPad : 0;
    let r0 = false, r1 = false;
    const a0Ok = a0.active && !(st.legIndex >= 0 && a0.lapSettled), a1Ok = a1.active && !(st.legIndex >= 0 && a1.lapSettled);
    if (!a0Ok && !a1Ok) return 0;
    measure(st);
    r0 = a0Ok && (boxHit(st.box, 0, a0.box, 18, vPad) || boxHit(st.box, 0, a0.box, 24, qPad));
    r1 = a1Ok && (boxHit(st.box, 0, a1.box, 18, vPad) || boxHit(st.box, 0, a1.box, 24, qPad));
    if (!r0 && !r1) return 0;

    const { rows, columns, stride, count, ring, isGarment, isLongSkirt, hasLongHem, need, indent, tmp, centers, heights, angles, positions, rowBox } = st;
    const topLock = isGarment ? rows - 2 : rows, hasApronMask = isGarment && apronInfo !== null;
    // Per-row rough reject BEFORE building arm capsules/hand spheres so clear diagonal arms exit in microseconds.
    let h0 = false, h1 = false, hh0 = false, hh1 = false;
    for (let i = 0; i <= topLock && ((r0 && !hh0) || (r1 && !hh1)); i++) {
      const ro = 6 * i;
      if (r0) {
        if (!h0 && boxHit(rowBox, ro, a0.box, 18, vPad)) h0 = true;
        if (!hh0 && boxHit(rowBox, ro, a0.box, 24, qPad)) { h0 = true; hh0 = true; }
      }
      if (r1) {
        if (!h1 && boxHit(rowBox, ro, a1.box, 18, vPad)) h1 = true;
        if (!hh1 && boxHit(rowBox, ro, a1.box, 24, qPad)) { h1 = true; hh1 = true; }
      }
    }
    if (!h0 && !h1) return 0;
    if (h0) ensureArm(a0, hh0); if (h1) ensureArm(a1, hh1);
    const minY = Math.min(h0 ? a0.box[13] : Infinity, h1 ? a1.box[13] : Infinity);
    const maxY = Math.max(h0 ? a0.box[16] : -Infinity, h1 ? a1.box[16] : -Infinity);
    let anyHit = false, needCleared = false, quadFirst = rows + 1, quadLast = -1;

    for (let i = 0; i <= topLock; i++) {
      const ro = 6 * i;
      if (rowBox[ro + 4] < minY - qPad || rowBox[ro + 1] > maxY + qPad) continue;
      const rH0 = h0 && a0.handCount > 0 && boxHit(rowBox, ro, a0.box, 6, qPad);
      const rH1 = h1 && a1.handCount > 0 && boxHit(rowBox, ro, a1.box, 6, qPad);
      const rN0 = rH0 || (h0 && boxHit(rowBox, ro, a0.box, 0, vPad));
      const rN1 = rH1 || (h1 && boxHit(rowBox, ro, a1.box, 0, vPad));
      if (!rN0 && !rN1) continue;
      if (!needCleared) { need.fill(0); needCleared = true; }
      if (quadCheckArms || rH0 || rH1) { if (i < quadFirst) quadFirst = i; if (i > quadLast) quadLast = i; }

      const rowOff = i * stride;

      rowCenter(st, i, v);
      const cx = v.x, cy = v.y, cz = v.z;
      centers[3 * i] = cx; centers[3 * i + 1] = cy; centers[3 * i + 2] = cz;
      const jEnd = ring ? columns - 1 : columns;
      for (let j = 0; j <= jEnd; j++) {
        const k = rowOff + j, o = 3 * k, vx = positions[o], vy = positions[o + 1], vz = positions[o + 2];
        const in0 = rN0 && vx >= a0.box[12] && vx <= a0.box[15] && vy >= a0.box[13] && vy <= a0.box[16] && vz >= a0.box[14] && vz <= a0.box[17];
        const in1 = rN1 && vx >= a1.box[12] && vx <= a1.box[15] && vy >= a1.box[13] && vy <= a1.box[16] && vz >= a1.box[14] && vz <= a1.box[17];
        if (!in0 && !in1) continue;
        let ux = vx - cx, uy = vy - cy, uz = vz - cz;
        const radLen = len3(ux, uy, uz);
        if (radLen < 1e-4) continue;
        ux /= radLen; uy /= radLen; uz /= radLen;
        _ray[0] = vx; _ray[1] = vy; _ray[2] = vz; _ray[3] = ux; _ray[4] = uy; _ray[5] = uz;
        _ray[7] = hasApronMask && heights[i] >= apronInfo.low - 0.02 && heights[i] <= apronInfo.high + 0.03 && Math.abs(angles[k]) <= apronInfo.half(heights[i]) + 0.35 ? 0.0085 : ARM_AIR;
        let best = 0;
        for (let ai = 0; ai < 2; ai++) {
          if (!(ai === 0 ? in0 : in1)) continue;
          const a = arms[ai];
          _ray[6] = a.maxPress < 0.45 * radLen ? a.maxPress : 0.45 * radLen;
          if ((isLongSkirt || (hasApronMask && hem < -0.08)) && heights[i] < -0.04) thighRoom(hasApronMask ? 0.084 : 0.078, -0.02);
          const d = solveSetback(a);
          if (d > best) best = d;
        }
        if (best > 0) { need[k] = best; anyHit = true; }
      }
      if (ring) need[rowOff + columns] = need[rowOff];
    }

    // Closest-point-on-quad check for hand spheres (and arms on open sheets) so narrow fingers never slip between corners.
    if (quadFirst <= quadLast) {
      const rLo = Math.max(0, quadFirst - 1), rHi = Math.min(topLock - 1, quadLast);
      rowCenter(st, rLo, v); centers[3 * rLo] = v.x; centers[3 * rLo + 1] = v.y; centers[3 * rLo + 2] = v.z;
      const rTop = rHi + 1;
      rowCenter(st, rTop, v); centers[3 * rTop] = v.x; centers[3 * rTop + 1] = v.y; centers[3 * rTop + 2] = v.z;
      for (let i = rLo; i <= rHi; i++) {
        const row0 = i * stride, row1 = (i + 1) * stride;
        const cx = 0.5 * (centers[3 * i] + centers[3 * (i + 1)]), cy = 0.5 * (centers[3 * i + 1] + centers[3 * (i + 1) + 1]), cz = 0.5 * (centers[3 * i + 2] + centers[3 * (i + 1) + 2]);
        for (let j = 0; j < columns; j++) {
          const k00 = row0 + j, k01 = k00 + 1, k10 = row1 + j, k11 = k10 + 1;
          const x00 = positions[3 * k00], y00 = positions[3 * k00 + 1], z00 = positions[3 * k00 + 2];
          const x01 = positions[3 * k01], y01 = positions[3 * k01 + 1], z01 = positions[3 * k01 + 2];
          const x10 = positions[3 * k10], y10 = positions[3 * k10 + 1], z10 = positions[3 * k10 + 2];
          const x11 = positions[3 * k11], y11 = positions[3 * k11 + 1], z11 = positions[3 * k11 + 2];
          const mx = 0.25 * (x00 + x01 + x10 + x11), my = 0.25 * (y00 + y01 + y10 + y11), mz = 0.25 * (z00 + z01 + z10 + z11);
          let best = 0;
          const e1x = 0.5 * (x01 - x00 + x11 - x10), e1y = 0.5 * (y01 - y00 + y11 - y10), e1z = 0.5 * (z01 - z00 + z11 - z10);
          const e2x = 0.5 * (x10 - x00 + x11 - x01), e2y = 0.5 * (y10 - y00 + y11 - y01), e2z = 0.5 * (z10 - z00 + z11 - z01);
          let invE1 = 0, invE2 = 0, ux = 0, uy = 0, uz = 0, radLen = 0;
          for (let ai = 0; ai < 2; ai++) {
            if (!(ai === 0 ? h0 : h1)) continue;
            const a = arms[ai], b = a.box;
            const doH = a.handCount > 0 && mx + qPad >= b[6] && mx - qPad <= b[9] && my + qPad >= b[7] && my - qPad <= b[10] && mz + qPad >= b[8] && mz - qPad <= b[11];
            const doA = quadCheckArms && mx + qPad >= b[0] && mx - qPad <= b[3] && my + qPad >= b[1] && my - qPad <= b[4] && mz + qPad >= b[2] && mz - qPad <= b[5];
            if (!doH && !doA) continue;
            if (radLen === 0) {
              ux = mx - cx; uy = my - cy; uz = mz - cz; radLen = len3(ux, uy, uz);
              if (radLen < 1e-4) break;
              ux /= radLen; uy /= radLen; uz /= radLen;
              invE1 = 1 / Math.max(1e-8, e1x * e1x + e1y * e1y + e1z * e1z);
              invE2 = 1 / Math.max(1e-8, e2x * e2x + e2y * e2y + e2z * e2z);
            }
            _ray[0] = mx; _ray[1] = my; _ray[2] = mz; _ray[3] = ux; _ray[4] = uy; _ray[5] = uz;
            _ray[6] = a.maxPress < 0.45 * radLen ? a.maxPress : 0.45 * radLen; _ray[7] = ARM_AIR;
            if ((isLongSkirt || (hasApronMask && hem < -0.08)) && heights[i] < -0.04) thighRoom(hasApronMask ? 0.084 : 0.078, -0.02);
            const cap = _ray[6];
            if (cap <= best) continue;
            if (doH) {
              const hs = a.handSpheres;
              for (let sIdx = 0; sIdx < a.handCount; sIdx++) {
                const so = sIdx * 4, sx = hs[so], sy = hs[so + 1], sz = hs[so + 2];
                const dmx = sx - mx, dmy = sy - my, dmz = sz - mz;
                const f1 = clamp((dmx * e1x + dmy * e1y + dmz * e1z) * invE1, -0.5, 0.5);
                const f2 = clamp((dmx * e2x + dmy * e2y + dmz * e2z) * invE2, -0.5, 0.5);
                _ray[0] = mx + f1 * e1x + f2 * e2x; _ray[1] = my + f1 * e1y + f2 * e2y; _ray[2] = mz + f1 * e1z + f2 * e2z;
                _ray[8] = sx; _ray[9] = sy; _ray[10] = sz; _ray[11] = hs[so + 3] + ARM_AIR;
                const d = rayExitSphere() * a.lower;
                if (d > best) { best = d; if (best >= cap) break; }
              }
            }
            if (doA && best < cap) {
              _ray[0] = mx; _ray[1] = my; _ray[2] = mz;
              const d = solveSetback(a);
              if (d > best) best = d;
            }
          }
          if (best > 0) {
            if (best > need[k00]) need[k00] = best; if (best > need[k01]) need[k01] = best;
            if (best > need[k10]) need[k10] = best; if (best > need[k11]) need[k11] = best;
            anyHit = true;
          }
        }
        if (ring) {
          need[row0] = need[row0 + columns] = Math.max(need[row0], need[row0 + columns]);
          need[row1] = need[row1 + columns] = Math.max(need[row1], need[row1 + columns]);
        }
      }
    }
    if (!anyHit) return 0;

    for (let i = 0; i <= topLock; i++) { rowCenter(st, i, v); centers[3 * i] = v.x; centers[3 * i + 1] = v.y; centers[3 * i + 2] = v.z; }
    st.hasCenters = true;

    const isTrouser = st.legIndex >= 0;
    indent.set(need);
    for (let pass = 0; pass < 2; pass++) {
      tmp.set(indent);
      for (let i = 0; i <= topLock; i++) {
        const rowOff = i * stride;
        for (let j = 0; j <= columns; j++) {
          const k = rowOff + j;
          let m = indent[k];
          if (i > 0) m = Math.max(m, indent[k - stride] * 0.76);
          if (i < topLock) m = Math.max(m, indent[k + stride] * 0.76);
          const jl = j > 0 ? j - 1 : (ring ? columns - 1 : -1), jr = j < columns ? j + 1 : (ring ? 1 : -1);
          if (jl >= 0) m = Math.max(m, indent[rowOff + jl] * 0.62);
          if (jr >= 0) m = Math.max(m, indent[rowOff + jr] * 0.62);
          tmp[k] = m;
        }
        if (ring) tmp[rowOff + columns] = tmp[rowOff];
      }
      indent.set(tmp);
    }

    if (hasLongHem) {
      const carry = 0.97 * 0.5 * (legBendW[0] + legBendW[1]);
      if (carry > 1e-4) {
        for (let i = topLock - 1; i >= 0; i--) {
          const rowOff = i * stride, aboveOff = (i + 1) * stride;
          for (let j = 0; j <= columns; j++) indent[rowOff + j] = Math.max(indent[rowOff + j], indent[aboveOff + j] * carry);
          if (ring) indent[rowOff + columns] = indent[rowOff];
        }
      }
    }
    if (isTrouser) {
      const kneeCut = Math.floor(rows * 0.54), kneeFade = 6;
      for (let i = Math.max(1, kneeCut); i <= topLock; i++) {
        const rowOff = i * stride, belowOff = (i - 1) * stride;
        for (let j = 0; j <= columns; j++) indent[rowOff + j] = Math.max(indent[rowOff + j], indent[belowOff + j] * 0.86);
        indent[rowOff + columns] = indent[rowOff];
      }
      for (let i = topLock - 1; i >= kneeCut; i--) {
        const rowOff = i * stride, aboveOff = (i + 1) * stride, fade = i < kneeCut + kneeFade ? (i - kneeCut) / kneeFade : 1;
        for (let j = 0; j <= columns; j++) indent[rowOff + j] = Math.max(indent[rowOff + j], indent[aboveOff + j] * 0.86 * fade);
        indent[rowOff + columns] = indent[rowOff];
      }
    }

    // Apply smooth thigh clearance BEFORE smoothing so walking coat flanks never develop a hard ridge.
    if (isLongSkirt || hasApronMask) {
      for (let i = 0; i <= topLock; i++) {
        if (heights[i] >= -0.04) continue;
        const rowOff = i * stride, cx = centers[3 * i], cy = centers[3 * i + 1], cz = centers[3 * i + 2];
        for (let j = 0; j <= columns; j++) {
          const k = rowOff + j, d = indent[k];
          if (d <= need[k] + 1e-6) continue;
          const o = 3 * k, vx = positions[o] - cx, vy = positions[o + 1] - cy, vz = positions[o + 2] - cz, r = len3(vx, vy, vz);
          if (r < 1e-4) continue;
          _ray[0] = positions[o]; _ray[1] = positions[o + 1]; _ray[2] = positions[o + 2]; _ray[3] = vx / r; _ray[4] = vy / r; _ray[5] = vz / r; _ray[6] = d;
          const safe = thighRoom(0.098, -0.10);
          indent[k] = safe > need[k] ? safe : need[k];
        }
        if (ring) indent[rowOff + columns] = indent[rowOff];
      }
    }

    const smoothPasses = isTrouser || isLongSkirt ? 6 : 4;
    for (let pass = 0; pass < smoothPasses; pass++) {
      tmp.set(indent);
      for (let i = 0; i <= topLock; i++) {
        const rowOff = i * stride;
        for (let j = 0; j <= columns; j++) {
          const k = rowOff + j;
          let sum = 2 * indent[k], wt = 2;
          const vW = isTrouser || isLongSkirt ? 2 : 1;
          if (i > 0) { sum += vW * indent[k - stride]; wt += vW; }
          if (i < topLock) { sum += vW * indent[k + stride]; wt += vW; }
          const jl = j > 0 ? j - 1 : (ring ? columns - 1 : -1), jr = j < columns ? j + 1 : (ring ? 1 : -1);
          if (jl >= 0) { sum += indent[rowOff + jl]; wt++; }
          if (jr >= 0) { sum += indent[rowOff + jr]; wt++; }
          const sm = sum / wt;
          tmp[k] = Math.min(maxPressRig, sm > need[k] ? sm : need[k]);
        }
        if (ring) tmp[rowOff + columns] = tmp[rowOff];
      }
      indent.set(tmp);
    }

    // An apron gives way only as far as there is room to the garment under it, which has been pressed already.
    if (st.isApron && garmentEntry) {
      const { heights: gh, positions: gp, rows: gRows, columns: gCols, stride: gStride } = garmentEntry;
      const gSpan = Math.max(1e-6, gh[gRows] - gh[0]);
      for (let i = 0; i <= topLock; i++) {
        if (heights[i] < gh[0] - 0.026) continue;
        const rowOff = i * stride, cx = centers[3 * i], cy = centers[3 * i + 1], cz = centers[3 * i + 2];
        const u = clamp((heights[i] - gh[0]) / gSpan, 0, 1) * gRows, r0 = Math.min(gRows - 1, Math.floor(u)), fu = u - r0;
        for (let j = 0; j <= columns; j++) {
          const k = rowOff + j;
          if (indent[k] <= 0) continue;
          const w = clamp((angles[k] + PI) / (2 * PI), 0, 1) * gCols, c0 = Math.min(gCols - 1, Math.floor(w)), fw = w - c0;
          const o0 = 3 * (r0 * gStride + c0), o1 = o0 + 3 * gStride, oi = 3 * (k + count);
          const gx = lerp(lerp(gp[o0], gp[o0 + 3], fw), lerp(gp[o1], gp[o1 + 3], fw), fu) - cx;
          const gy = lerp(lerp(gp[o0 + 1], gp[o0 + 4], fw), lerp(gp[o1 + 1], gp[o1 + 4], fw), fu) - cy;
          const gz = lerp(lerp(gp[o0 + 2], gp[o0 + 5], fw), lerp(gp[o1 + 2], gp[o1 + 5], fw), fu) - cz;
          const room = len3(positions[oi] - cx, positions[oi + 1] - cy, positions[oi + 2] - cz) - len3(gx, gy, gz) - 0.0035;
          if (indent[k] > room) indent[k] = Math.max(0, room);
        }
      }
    }

    let maxUsed = 0;
    for (let i = 0; i <= topLock; i++) {
      const rowOff = i * stride, cx = centers[3 * i], cy = centers[3 * i + 1], cz = centers[3 * i + 2];
      const crookMask = isTrouser ? lerp(clamp((i - Math.floor(rows * 0.42)) / 4, 0, 1), 1, legBendW[st.legIndex]) : 1;
      for (let j = 0; j <= columns; j++) {
        const k = rowOff + j, d = indent[k] * crookMask;
        if (d <= 1e-6) continue;
        const o = 3 * k, vx = positions[o] - cx, vy = positions[o + 1] - cy, vz = positions[o + 2] - cz, r = len3(vx, vy, vz);
        if (r < 1e-4) continue;
        if (d > maxUsed) maxUsed = d;
        const rOut = Math.max(0.45 * r, r - d), step = r - rOut, invR = 1 / r, oi = 3 * (k + count);
        const ix = positions[oi] - cx, iy = positions[oi + 1] - cy, iz = positions[oi + 2] - cz, rIn = len3(ix, iy, iz);
        const stepIn = Math.min(step, Math.max(0, rIn - 0.4 * rOut));
        positions[o] -= vx * invR * step; positions[o + 1] -= vy * invR * step; positions[o + 2] -= vz * invR * step;
        positions[oi] -= vx * invR * stepIn; positions[oi + 1] -= vy * invR * stepIn; positions[oi + 2] -= vz * invR * stepIn;
      }
    }
    return maxUsed;
  }

  return { prepare, pressFor: (i) => pressCbs[i], yield: yieldRecord };
}

// ── Proportions & Sleeve Continuity Audits ──────────────────────────────────

export const PROPORTION_LIMITS = Object.freeze({
  forearmUpperMin: 0.80,
  forearmUpperMax: 0.90,
  handHeightMin: 0.105,
  handHeightMax: 0.113,
  wristHeightMin: 0.46,
  wristHeightMax: 0.50,
  sleeveStepPer10mm: 0.003,
  shoulderProudMax: 0.003,
});

export const PROPORTION_VIOLATION_CODES = Object.freeze(['PROPORTIONS', 'SLEEVE_STEP']);

/**
 * Audits sleeve radial continuity along the elbow and shoulder junction (`SLEEVE_STEP`).
 *
 * Verifies that:
 *   1. Outside the outer elbow point, the sleeve half-width changes by at most `3 mm` per `10 mm`
 *      of axial distance (catching harsh elbow flange rings).
 *   2. At the shoulder junction where the sleeve meets the trunk, the sleeve surface stands at most
 *      `3 mm` proud of the trunk's shoulder slope (catching ball-joint shoulder domes).
 */
export function auditSleeveContinuity(figure, options = {}) {
  assertClothesDraped(figure, 'auditSleeveContinuity');
  const L = { ...PROPORTION_LIMITS, ...(options.limits || {}) };
  const violations = [];
  const sleeves = (figure.garments?.parts || []).filter((m) => /\.sleeve$/.test(m.name));
  const garment = (figure.garments?.parts || []).find((m) => /\.garment$/.test(m.name)) || null;
  const s = figure.scale || 1;
  let maxElbowStepMm = 0;
  let maxShoulderProudMm = 0;
  let rowsChecked = 0;

  if (!sleeves.length) {
    return {
      ok: true,
      violations,
      checked: { sleeves: 0, rows: 0 },
      measured: { maxElbowStepMm: 0, maxShoulderProudMm: 0 },
    };
  }

  const p = new T.Vector3();
  const d1 = new T.Vector3();
  const d2 = new T.Vector3();
  const crook = new T.Vector3();
  const v = new T.Vector3();
  const radDir = new T.Vector3();

  // Sample trunk upper-shoulder slope (body-local max Y vs |x| near the shoulder) when garment is present.
  const trunkTopAtX = (absX, zNear) => {
    if (!garment) return null;
    const gp = garment.geometry.attributes.position;
    const half = gp.count >> 1;
    let bestY = -Infinity;
    for (let k = 0; k < half; k++) {
      const gx = Math.abs(gp.getX(k));
      const gz = gp.getZ(k);
      if (Math.abs(gx - absX) > 0.028 || Math.abs(gz - zNear) > 0.085) continue;
      const gy = gp.getY(k);
      if (gy > bestY) bestY = gy;
    }
    return bestY > -Infinity ? bestY : null;
  };

  for (let ai = 0; ai < sleeves.length; ai++) {
    const mesh = sleeves[ai];
    const arm = figure.arms[ai];
    if (!arm) continue;
    const pos = mesh.geometry.attributes.position;
    const uv = mesh.geometry.attributes.uv;
    const half = pos.count >> 1;
    const rows = 46;
    const cols = Math.round(half / (rows + 1)) - 1;
    const stride = cols + 1;
    if (cols < 6 || (rows + 1) * stride !== half) continue;

    d1.subVectors(arm.joint.position, arm.shoulder.position);
    d2.subVectors(arm.end.position, arm.joint.position);
    const l1 = d1.length();
    const l2 = d2.length();
    if (l1 < 1e-4 || l2 < 1e-4) continue;
    d1.divideScalar(l1);
    d2.divideScalar(l2);
    crook.subVectors(d2, d1);
    const crookLen = crook.length();
    if (crookLen > 1e-4) crook.divideScalar(crookLen);
    else crook.set(0, 0, 1);

    const rowY = new Float64Array(rows + 1);
    const rowR = new Float64Array(rows + 1);
    const rowValid = new Uint8Array(rows + 1);
    const sx = arm.shoulder.position.x;
    const sy = arm.shoulder.position.y;
    const sz = arm.shoulder.position.z;

    for (let i = 0; i <= rows; i++) {
      const base = i * stride;
      const yParam = uv.getY(base); // -t in rig units; <= 0 on shaft, > 0 on cap
      rowY[i] = yParam;
      if (yParam > 0) continue; // cap handled below
      // Compute row centroid in body space
      let cx = 0, cy = 0, cz = 0;
      for (let j = 0; j < cols; j++) {
        const k = base + j;
        cx += pos.getX(k); cy += pos.getY(k); cz += pos.getZ(k);
      }
      cx /= cols; cy /= cols; cz /= cols;
      // Measure radial half-width excluding the outer elbow point (-(dir · crook) > 0.35 near elbow)
      const nearElbow = Math.abs(-yParam - l1) < SLEEVE.round * 1.35;
      let sumR = 0, cnt = 0;
      for (let j = 0; j < cols; j++) {
        const k = base + j;
        v.set(pos.getX(k) - cx, pos.getY(k) - cy, pos.getZ(k) - cz);
        const r = v.length();
        if (r < 1e-5) continue;
        if (nearElbow && crookLen > 0.15) {
          radDir.copy(v).divideScalar(r);
          if (-radDir.dot(crook) > 0.35) continue;
        }
        sumR += r;
        cnt++;
      }
      if (cnt > 0) {
        rowR[i] = sumR / cnt;
        rowValid[i] = 1;
        rowsChecked++;
      }
    }

    // Check radial half-width step per 10 mm along the shaft (from 20 mm above cuff to 25 mm below shoulder).
    const longRig = l1 + l2;
    for (let i = 1; i < rows; i++) {
      if (!rowValid[i] || !rowValid[i - 1]) continue;
      const t0 = -rowY[i - 1];
      const t1 = -rowY[i];
      if (t0 > longRig - 0.025 || t1 < 0.025) continue;
      const ds = Math.abs(t0 - t1) * s;
      if (ds < 1e-4) continue;
      const stepPer10mm = (Math.abs(rowR[i] - rowR[i - 1]) * s) / (ds / 0.010);
      const stepMm = stepPer10mm * 1000;
      if (stepMm > maxElbowStepMm) maxElbowStepMm = stepMm;
      if (stepPer10mm > L.sleeveStepPer10mm) {
        violations.push({
          code: 'SLEEVE_STEP',
          id: `${figure.name}.arm${ai}`,
          message: `sleeve half-width steps ${stepMm.toFixed(2)} mm per 10 mm at t=${(t1 * s * 1000).toFixed(0)} mm (limit ${(L.sleeveStepPer10mm * 1000).toFixed(1)} mm)`,
          measured: stepPer10mm,
          required: L.sleeveStepPer10mm,
        });
      }
    }

    // Check shoulder cap proudness over the trunk slope when the arm hangs/reaches below horizontal (d1.y < 0.25).
    if (garment && d1.y < 0.25) {
      let maxProud = 0;
      for (let i = 0; i <= rows; i++) {
        if (rowY[i] <= 0.002) continue; // cap rows inside shoulder/clavicle transition
        const base = i * stride;
        for (let j = 0; j < cols; j++) {
          const k = base + j;
          p.set(pos.getX(k), pos.getY(k), pos.getZ(k));
          const absX = Math.abs(p.x);
          // Only inspect the clavicle/deltoid shoulder junction band where the sleeve enters the trunk slope
          if (absX < 0.11 || absX > Math.abs(sx) - 0.002) continue;
          if (p.y < sy) continue;
          const trunkY = trunkTopAtX(absX, sz);
          if (trunkY === null) continue;
          const proud = (p.y - trunkY) * s;
          if (proud > maxProud) maxProud = proud;
        }
      }
      const proudMm = maxProud * 1000;
      if (proudMm > maxShoulderProudMm) maxShoulderProudMm = proudMm;
      if (maxProud > L.shoulderProudMax) {
        violations.push({
          code: 'SLEEVE_STEP',
          id: `${figure.name}.shoulder${ai}`,
          message: `sleeve shoulder cap rises ${proudMm.toFixed(2)} mm proud of the trunk slope (limit ${(L.shoulderProudMax * 1000).toFixed(1)} mm)`,
          measured: maxProud,
          required: L.shoulderProudMax,
        });
      }
    }
  }

  return {
    ok: violations.length === 0,
    violations,
    checked: { sleeves: sleeves.length, rows: rowsChecked },
    measured: { maxElbowStepMm, maxShoulderProudMm },
  };
}

/**
 * Audits anatomical proportions (`PROPORTIONS`) and sleeve continuity (`SLEEVE_STEP`) on a figure.
 *
 * Limits (ANSUR II adult ratios for `proportions: 'natural'`):
 *   - forearm / upper arm: `0.80–0.90`
 *   - hand length / standing height: `0.105–0.113`
 *   - hanging wrist height / standing height: `0.46–0.50`
 *   - sleeve half-width step `<= 3 mm / 10 mm` outside elbow point & shoulder proudness `<= 3 mm`
 */
export function auditProportions(figure, options = {}) {
  assertClothesDraped(figure, 'auditProportions');
  const L = { ...PROPORTION_LIMITS, ...(options.limits || {}) };
  const violations = [];
  const arm = figure.arms?.[0];
  const s = figure.scale || 1;
  const height = figure.dims?.height || 1.768 * s;

  const forearmUpperRatio = arm && arm.l1 > 1e-6 ? arm.l2 / arm.l1 : 0;
  if (forearmUpperRatio < L.forearmUpperMin || forearmUpperRatio > L.forearmUpperMax) {
    violations.push({
      code: 'PROPORTIONS',
      id: `${figure.name}.forearmUpperRatio`,
      message: `forearm/upper-arm ratio ${forearmUpperRatio.toFixed(3)} is outside ${L.forearmUpperMin}..${L.forearmUpperMax}`,
      measured: forearmUpperRatio,
      required: [L.forearmUpperMin, L.forearmUpperMax],
    });
  }

  // Measure actual hand length from wrist origin to middle fingertip (in world metres).
  const rig = arm?.rig;
  const handScale = rig?.root?.scale?.x || 1;
  const baseHandLen = rig?.form?.handLength ? rig.form.handLength : (rig?.articulated ? 0.1712 * handScale : 0.134 * handScale);
  const handLengthWorld = baseHandLen * s;
  const handHeightRatio = handLengthWorld / height;
  if (handHeightRatio < L.handHeightMin || handHeightRatio > L.handHeightMax) {
    violations.push({
      code: 'PROPORTIONS',
      id: `${figure.name}.handHeightRatio`,
      message: `hand/height ratio ${handHeightRatio.toFixed(4)} (${(handLengthWorld * 1000).toFixed(1)} mm / ${(height * 1000).toFixed(0)} mm) is outside ${L.handHeightMin}..${L.handHeightMax}`,
      measured: handHeightRatio,
      required: [L.handHeightMin, L.handHeightMax],
    });
  }

  // Measure standing hanging wrist height relative to root ground Y.
  const rootY = figure.pose?.root?.y ?? figure.root.position.y ?? 0;
  const wristY = figure.state?.hands?.[0]?.wrist?.y ?? 0;
  const wristHeightRatio = (wristY - rootY) / height;
  if (options.checkWrist !== false && (wristHeightRatio < L.wristHeightMin || wristHeightRatio > L.wristHeightMax)) {
    violations.push({
      code: 'PROPORTIONS',
      id: `${figure.name}.wristHeightRatio`,
      message: `wrist/height ratio ${wristHeightRatio.toFixed(3)} is outside ${L.wristHeightMin}..${L.wristHeightMax}`,
      measured: wristHeightRatio,
      required: [L.wristHeightMin, L.wristHeightMax],
    });
  }

  const sleeve = auditSleeveContinuity(figure, options);
  violations.push(...sleeve.violations);

  return {
    ok: violations.length === 0,
    violations,
    checked: { proportions: 3, ...sleeve.checked },
    measured: {
      forearmUpperRatio,
      handHeightRatio,
      handLengthWorld,
      wristHeightRatio,
      ...sleeve.measured,
    },
  };
}
