/**
 * The seat under a figure as its clothes feel it: which of `figure.seats` is below the hips, how high it is drawn
 * at a place, and how a trouser leg lies on it.
 *
 * Seats come from `seat_fit.js` with height maps of the drawn seat and back rest; one given by hand with only
 * `{ from, y, halfW, rear, front }` is a plain bench, on which trousers are left as they are.
 */

import * as T from '../core/three.js';
import { ovalOf } from '../library/softness.js';

const AIR = 0.0014; // m between the seat and the outside of a trouser leg
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/** `find()` once per pose, then everything else, for points in the space of `figure.body`. */
export function createSeatRest(figure) {
  const { body, hips } = figure;
  const toSeat = new T.Matrix4(), fromSeat = new T.Matrix4(), inv = new T.Matrix4();
  const p = new T.Vector3();
  const _oval = { inward: 1, across: 1 };
  const scale = [1, 1]; // half widths of the current leg ring: away from the other leg, toward it
  let seat = null, a = null, f = null;
  let topGrid = null, backGrid = null, nx = 0, topNZ = 0, backNB = 0, x0 = 0, topZ0 = 0, low = 0, invCell = 0, nxMax = 0, hasBack = false, seatY = 0, seatTopMax = 0, seatBox = null;
  let moved = false, dx = 0, dy = 0, dz = 0;

  /** Selects the nearest remembered seat beneath the hips, or null. */
  function find() {
    seat = null;
    moved = false;
    if (!figure.seats?.size) return null;
    let nearest = Infinity;
    for (const [node, s] of figure.seats) {
      if (node.matrixWorldNeedsUpdate) node.updateWorldMatrix(true, false);
      inv.multiplyMatrices(node.matrixWorld, s.from).invert();
      p.setFromMatrixPosition(hips.matrixWorld).applyMatrix4(inv);
      if (Math.abs(p.x) > s.halfW + 0.22 || p.z < s.rear - 0.30 || p.z > s.front + 0.60 || p.y < s.y - 0.15 || p.y > s.y + 0.55) continue;
      const mz = 0.5 * (s.rear + s.front), d2 = p.x * p.x + (p.z - mz) * (p.z - mz);
      if (d2 < nearest) { nearest = d2; seat = s; toSeat.copy(inv); }
    }
    if (!seat) return null;
    toSeat.multiply(body.matrixWorld);
    fromSeat.copy(toSeat).invert();
    a = toSeat.elements;
    f = fromSeat.elements;
    topGrid = seat.topGrid || null;
    backGrid = seat.backGrid || null;
    nx = seat.nx || 0;
    topNZ = seat.topNZ || 0;
    backNB = seat.backNB || 0;
    x0 = seat.x0 || 0;
    topZ0 = seat.topZ0 || 0;
    low = seat.low || 0;
    invCell = seat.cell ? 1 / seat.cell : 0;
    nxMax = nx - 1.001;
    hasBack = Boolean(seat.hasBack && backGrid);
    seatY = seat.y;
    seatTopMax = seat.topMax;
    seatBox = seat.box;
    return seat;
  }

  function sample(grid, w, h, u, v) {
    const i = u | 0, j = v | 0;
    if (u < 0 || i >= w - 1 || v < 0 || j >= h - 1) return -Infinity;
    const o = j * w + i, fu = u - i, fv = v - j, c0 = grid[o], c1 = grid[o + w];
    const r = (c0 + (grid[o + 1] - c0) * fu) * (1 - fv) + (c1 + (grid[o + w + 1] - c1) * fu) * fv;
    return r > -Infinity ? r : -Infinity; // cells with nothing drawn in them would give NaN
  }
  /** Height of the seat's top at `(x, z)`, on a wide seat as at the side of its map, and how far forward its back rest stands at `(x, y)`; seat space, m. */
  const topAt = (x, z) => {
    if (!topGrid) return seatY;
    let u = (x - x0) * invCell;
    if (u < 0) u = 0; else if (u > nxMax) u = nxMax;
    return sample(topGrid, nx, topNZ, u, (z - topZ0) * invCell);
  };
  /** `Math.max(topAt(x, z), topAt(x - 0.03 * Math.sign(x), z))` sharing the `z` row lookup (bit-exact). */
  function topWideAt(x, z) {
    if (!topGrid) return seatY;
    const v = (z - topZ0) * invCell;
    const j = v | 0;
    if (v < 0 || j >= topNZ - 1) return -Infinity;
    const fv = v - j, f1 = 1 - fv, row = j * nx;
    let u1 = (x - x0) * invCell;
    if (u1 < 0) u1 = 0; else if (u1 > nxMax) u1 = nxMax;
    const i1 = u1 | 0, fu1 = u1 - i1, o1 = row + i1;
    const c01 = topGrid[o1], c11 = topGrid[o1 + nx];
    const r1 = (c01 + (topGrid[o1 + 1] - c01) * fu1) * f1 + (c11 + (topGrid[o1 + nx + 1] - c11) * fu1) * fv;
    const h1 = r1 > -Infinity ? r1 : -Infinity;
    if (x === 0) return h1;
    const x2 = x > 0 ? x - 0.03 : x + 0.03;
    let u2 = (x2 - x0) * invCell;
    if (u2 < 0) u2 = 0; else if (u2 > nxMax) u2 = nxMax;
    const i2 = u2 | 0, fu2 = u2 - i2, o2 = row + i2;
    const c02 = topGrid[o2], c12 = topGrid[o2 + nx];
    const r2 = (c02 + (topGrid[o2 + 1] - c02) * fu2) * f1 + (c12 + (topGrid[o2 + nx + 1] - c12) * fu2) * fv;
    const h2 = r2 > -Infinity ? r2 : -Infinity;
    return h1 >= h2 ? h1 : h2;
  }
  const backAt = (x, y) => (hasBack && y > low ? sample(backGrid, nx, backNB, (x - x0) * invCell, (y - low) * invCell) : -Infinity);

  /** Whether the leg ring at `c`, half width `r0`, may touch the seat; sets `scale` to the oval of equal area it is pressed into. */
  function ring(c, r0) {
    scale[0] = 1; scale[1] = 1;
    const r = r0 * figure.scale;
    if (!seat || !topGrid || r < 0.02) return false;
    const y = a[1] * c.x + a[5] * c.y + a[9] * c.z + a[13], b = seatBox;
    if (y - r > seatTopMax + 0.01) return false;
    const x = a[0] * c.x + a[4] * c.y + a[8] * c.z + a[12];
    const z = a[2] * c.x + a[6] * c.y + a[10] * c.z + a[14];
    if (x + r < b[0] || x - r > b[3] || z + r < b[2] || z - r > b[5]) return false;
    const top = topAt(x, z);
    if (top === -Infinity) return false;
    const press = (top + AIR - (y - r)) * smooth(seatY - 0.16, seatY - 0.09, y - r);
    if (press > 0) {
      const wider = ovalOf(Math.min(0.22, press / (2 * r)), _oval).across - 1;
      scale[0] = 1 + wider;
      scale[1] = 1 + Math.min(wider, Math.max(0, Math.abs(x) - r - 0.004) / r);
    }
    return true;
  }

  /** Lifts a point of a leg onto the seat; the inner wall (`inner`) goes along with the outer point laid before it. */
  function lay(out, inner) {
    if (inner) {
      if (moved) { out.x += dx; out.y += dy; out.z += dz; }
      return out;
    }
    moved = false;
    const y = a[1] * out.x + a[5] * out.y + a[9] * out.z + a[13];
    if (y >= seatTopMax || y < seatBox[1]) return out;
    const up = topAt(a[0] * out.x + a[4] * out.y + a[8] * out.z + a[12], a[2] * out.x + a[6] * out.y + a[10] * out.z + a[14]) + AIR - y;
    if (!(up > 0)) return out;
    const h = up * smooth(seatY - 0.16, seatY - 0.09, y);
    dx = f[4] * h; dy = f[5] * h; dz = f[6] * h;
    moved = true;
    out.x += dx; out.y += dy; out.z += dz;
    return out;
  }

  return { find, seat: () => seat, topAt, topWideAt, backAt, ring, scale, lay, toSeat, fromSeat };
}
