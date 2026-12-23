/**
 * NEngine Disc Grasp
 *
 * Thumb and forefinger on the rim of a flat disc that lies on a board: draughts, coins, lids. The tips come down on
 * two opposite places of the rim, stay above the board and miss equal discs that lie close by; the other fingers
 * stay above all of them.
 */

import { DEG } from '../core/math.js';
import { HAND_FORM, clampHandJoints, copyHandJoints, createHandFrame, createHandJoints, handShapeFromJoints, solveHandFrame } from './hand_model.js';
import { GRASP_CLEARANCE, fitPinchGrasp, graspCylinder } from './hand_grasp.js';

const BALLS = 16;
const FREE = 0.0010; // m of air between a hand and what it must not touch

/** Distance of a ball to an upright cylinder with its foot at `y` 0. */
function discGap(x, y, z, r, cx, cz, radius, height) {
  const p = Math.hypot(x - cx, z - cz) - radius;
  const q = Math.abs(y - height / 2) - height / 2;
  return (p < 0 && q < 0 ? Math.max(p, q) : Math.hypot(Math.max(p, 0), Math.max(q, 0))) - r;
}

/** Damped least squares with a numerical Jacobian; moves `x` in place and returns the sum of squares. */
export function leastSquares(f, x, rounds = 80) {
  const n = x.length;
  let r = f(x);
  let sum = r.reduce((a, v) => a + v * v, 0);
  let damp = 0.1;
  for (let k = 0; k < rounds && damp < 1e7; k++) {
    const J = x.map((v, i) => { const h = 1e-5; x[i] = v + h; const a = f(x); x[i] = v; return a.map((q, m) => (q - r[m]) / h); });
    const A = J.map((a) => J.map((b) => a.reduce((s, v, m) => s + v * b[m], 0)));
    const g = J.map((a) => a.reduce((s, v, m) => s + v * r[m], 0));
    let better = false;
    while (!better && damp < 1e7) {
      const M = A.map((row, i) => [...row.map((v, j) => (i === j ? v * (1 + damp) + 1e-9 : v)), -g[i]]);
      for (let i = 0; i < n; i++) {
        let p = i;
        for (let j = i + 1; j < n; j++) if (Math.abs(M[j][i]) > Math.abs(M[p][i])) p = j;
        [M[i], M[p]] = [M[p], M[i]];
        for (let j = i + 1; j < n; j++) { const w = M[j][i] / M[i][i]; for (let c = i; c <= n; c++) M[j][c] -= w * M[i][c]; }
      }
      const d = new Array(n).fill(0);
      for (let i = n - 1; i >= 0; i--) { let v = M[i][n]; for (let c = i + 1; c < n; c++) v -= M[i][c] * d[c]; d[i] = v / M[i][i]; }
      const y = x.map((v, i) => v + d[i]);
      const a = f(y);
      const s = a.reduce((q, v) => q + v * v, 0);
      if (s < sum) {
        better = true;
        const gain = sum - s;
        for (let i = 0; i < n; i++) x[i] = y[i];
        r = a; sum = s; damp *= 0.3;
        if (gain < 1e-7 * sum) return sum;
      } else damp *= 4;
    }
  }
  return sum;
}

/**
 * `radius` and `thickness` of the disc in stage metres. `fall`: how steeply the fingers come down, in degrees.
 * `turn`: the way from the thumb to the forefinger, in degrees from the fingers towards the thumb side, seen from
 * above. `pitch`: `[across, along]` distance of equal discs around it in metres, laid at 45 degrees to that way, or
 * null. `open`: how far the forefinger stands off the rim before it closes,
 * in metres; the thumb is laid on first.
 *
 * Returns a fit for `createHold()` through its `fitter`: `{ shape, object, kind: 'disc', axis, way, toPalm, open, gaps }`: `way` runs from the thumb to the forefinger, `open` is the
 * shape before the forefinger closes with the hand in the same place, and `gaps` are the
 * gaps of thumb and forefinger to the disc, of all digits to the board and to the other discs in stage metres.
 */
export function fitDiscGrasp({ radius, thickness, figure = null, fall = 55, roll = 0, turn = -40, pitch = null, open = 0.0018, firm = 2.4 }) {
  const scale = figure?.scale ?? 1;
  const R = radius / scale;
  const H = thickness / scale;
  if (!(R > 0.006 && R < 0.045) || !(H > 0.001 && H < 0.04)) throw new RangeError('fitDiscGrasp: expected a disc of 12 to 90 mm across and 1 to 40 mm thick');
  const form = figure?.arms?.[0]?.rig?.form ?? HAND_FORM;
  const frame = createHandFrame(form);
  const q = createHandJoints();
  copyHandJoints(q, fitPinchGrasp({ thickness: Math.min(0.05, 2 * R), style: 'precision', scale: 1 }).shape.joints);
  const seed = Float64Array.from(q);
  // Thumb, forefinger, bend of the other three at the knuckle and beyond, then where the disc lies: its centre, the
  // fall, the roll and the turn of the hand.
  const ids = [0, 1, 2, 3, 4, 5, 6, 7];
  solveHandFrame(q, frame);
  const mid = [0, 1, 2].map((i) => 0.5 * (frame.points[9 + i] + frame.points[21 + i]));
  const vars = [...ids.map((i) => q[i]), 0, 0, ...mid, fall * DEG, roll * DEG, turn * DEG];
  const want = [...vars];
  const others = pitch ? [-1, 0, 1].flatMap((a) => [-1, 0, 1].map((b) => [(a * pitch[0]) / scale, (b * pitch[1]) / scale])).filter(([a, b]) => a || b) : [];
  const read = { up: null, way: null, side: null, centre: null, thumb: 0, finger: 0, board: 0, near: 0, high: 0 };
  /** Residuals of a hand and a place of the disc; a millimetre and seven degrees weigh about alike. */
  let off = GRASP_CLEARANCE;
  let stay = 0;
  function residuals(v) {
    const out = [];
    ids.forEach((id, k) => { q[id] = v[k]; });
    for (let d = 2; d < 5; d++) { q[4 * d] = seed[4 * d] + v[8]; q[4 * d + 2] = seed[4 * d + 2] + v[9]; q[4 * d + 3] = seed[4 * d + 3] + 0.66 * v[9]; }
    const asked = Float64Array.from(q);
    clampHandJoints(q);
    for (let i = 0; i < 20; i++) out.push(20 * (asked[i] - q[i]));
    ids.forEach((id, k) => out.push(0.8 * (v[k] - want[k])));
    out.push(0.5 * v[8], 0.35 * v[9], 1.6 * (q[7] - 0.66 * Math.max(0, q[6])));
    solveHandFrame(q, frame);
    const [cx, cy, cz, f, ro, tu] = v.slice(10);
    out.push(firm * (f - want[13]), 1.6 * (ro - want[14]), 4 * firm * (tu - want[15]));
    // Up in the hand for a fall `f` about X, then a roll about the fingers.
    const [cf, sf, cr, sr] = [Math.cos(f), Math.sin(f), Math.cos(ro), Math.sin(ro)];
    const up = [cf * sr, cf * cr, -sf];
    const ahead = [sf * sr, sf * cr, cf]; // the fingers, level with the board
    const right = [up[1] * ahead[2] - up[2] * ahead[1], up[2] * ahead[0] - up[0] * ahead[2], up[0] * ahead[1] - up[1] * ahead[0]];
    const [ct, st] = [Math.cos(tu), Math.sin(tu)];
    const way = [0, 1, 2].map((i) => ahead[i] * ct + right[i] * st);
    const side = [0, 1, 2].map((i) => right[i] * ct - ahead[i] * st);
    const B = frame.balls;
    let [thumb, finger, board, near, high] = [Infinity, Infinity, Infinity, Infinity, Infinity];
    let [atThumb, atFinger] = [null, null];
    const MM = 1000;
    for (let d = 0; d < 5; d++) {
      let low = Infinity;
      for (let b = d ? 0 : form.from[0]; b < BALLS; b++) {
        const o = (d * BALLS + b) * 4;
        const p = [B[o] - cx, B[o + 1] - cy, B[o + 2] - cz];
        const x = p[0] * way[0] + p[1] * way[1] + p[2] * way[2];
        const y = p[0] * up[0] + p[1] * up[1] + p[2] * up[2] + H / 2;
        const z = p[0] * side[0] + p[1] * side[1] + p[2] * side[2];
        const r = B[o + 3];
        low = Math.min(low, y - r);
        if (d > 1) continue;
        const gap = discGap(x, y, z, r, 0, 0, R, H);
        if (d === 0 && gap < thumb) { thumb = gap; atThumb = [x, y, z]; }
        if (d === 1 && gap < finger) { finger = gap; atFinger = [x, y, z]; }
        let hit = Infinity;
        for (const [a, c] of others) hit = Math.min(hit, discGap(x, y, z, r, (a + c) * Math.SQRT1_2, (c - a) * Math.SQRT1_2, R, H));
        near = Math.min(near, hit);
        out.push(others.length ? 3 * MM * Math.max(0, 0.3 * FREE - hit) : 0);
      }
      if (d > 1) high = Math.min(high, low - H); else board = Math.min(board, low);
      out.push(d > 1 ? MM * Math.max(0, 2 * FREE - (low - H)) : 3 * MM * Math.max(0, FREE - low));
    }
    out.push(5 * MM * (thumb - (stay ? 1.5 * GRASP_CLEARANCE : GRASP_CLEARANCE)), 5 * MM * (finger - off));
    if (stay) for (let i = 0; i < 16; i++) out.push(i < 8 ? 10 * (v[i] - vars[i]) : stay * (v[i] - vars[i]) * (i > 9 && i < 13 ? MM : 100));
    // The two tips lie across from each other, below the upper edge of the rim.
    out.push(0.15 * MM * atThumb[2], 0.15 * MM * atFinger[2], 0.3 * MM * Math.max(0, atThumb[0] + 0.6 * R), 0.3 * MM * Math.max(0, 0.6 * R - atFinger[0]));
    out.push(MM * Math.max(0, atThumb[1] - 0.95 * H), MM * Math.max(0, atFinger[1] - 0.95 * H));
    Object.assign(read, { up, way, side, centre: [cx, cy, cz], thumb, finger, board, near, high });
    return out;
  }
  const best = leastSquares(residuals, vars);
  residuals(vars);
  const shape = handShapeFromJoints(q, read.centre);
  const gaps = Object.freeze({ thumb: read.thumb * scale, finger: read.finger * scale, board: read.board * scale, others: (others.length ? read.near : Infinity) * scale, above: read.high * scale });
  const { up, way, centre } = read;
  // The same hand with the forefinger a little off.
  off = open / scale;
  stay = 40;
  const wider = [...vars];
  leastSquares(residuals, wider, 30);
  [8, 9, 10, 11, 12, 13, 14, 15].forEach((i) => { wider[i] = vars[i]; });
  residuals(wider);
  const apart = handShapeFromJoints(q, centre);
  return {
    shape, open: apart, object: graspCylinder({ center: centre, axis: up, radius: R, half: H / 2 }), kind: 'disc', axis: up, way, toPalm: way.map((v) => -v),
    fall: vars[13] / DEG, roll: vars[14] / DEG, turn: vars[15] / DEG, cost: best, gaps,
  };
}
