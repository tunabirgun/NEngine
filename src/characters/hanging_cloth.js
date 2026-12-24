/**
 * Cloth that hangs.
 *
 * Down to the chest a garment is a stack of body sections skinned to pelvis, waist and ribcage. From there it
 * is laid down column by column, row after row, once per pose: every link keeps the length it was cut to, falls
 * with gravity, and where it meets trunk, legs or seat it slides on along them (Follow-The-Leader, the
 * quasi-static form; Müller, Kim, Chentanez 2012, "Fast Simulation of Inextensible Hair and Fur"). One pass, no
 * state between poses. An apron is a second, open sheet that hangs from its tape over the garment.
 */

import * as T from '../core/three.js';
import { clamp, lerp, pi as PI } from '../core/math.js';
import { bendingLength } from '../library/softness.js';

export const smooth = (a, b, x) => {
  const u = clamp((x - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
};

export const WALL = 0.005;
const CHEST_Y = 0.30; // cloth hangs from here; above it lies on the shoulders
const SEAT_DROP = 0.090; // seat top below the hip joints when no seat is known
const BLEND = 0.015; // m over which two nearest places on the legs share a point
const NEAR = 0.05; // m over which a surface takes the cloth over
const EASE = 0.20; // clothes are cut wider than the body; that much a row may widen before it pulls
const GATHER = 0.4; // share of its length one row may gather by, where cloth is too narrow for the way it lies
const PASSES = 8;
const ARCH = 0.02; // m of air at most between a limb and cloth that is stretched over it

// Half width of the clothed body against height above the hip joints, in rig units.
const WIDTH_Y = Float64Array.of(-0.46, -0.20, -0.06, 0.02, 0.12, 0.21, 0.30, 0.40, 0.455, 0.490, 0.518, 0.538, 0.550);
const WIDTH_X = Float64Array.of(0.190, 0.181, 0.176, 0.173, 0.167, 0.166, 0.173, 0.189, 0.201, 0.197, 0.168, 0.112, 0.0675);
function halfWidth(y) {
  const n = WIDTH_Y.length;
  if (y <= WIDTH_Y[0]) return WIDTH_X[0];
  for (let i = 0; i + 1 < n; i++) {
    if (y > WIDTH_Y[i + 1]) continue;
    const u = (y - WIDTH_Y[i]) / (WIDTH_Y[i + 1] - WIDTH_Y[i]);
    return lerp(WIDTH_X[i], WIDTH_X[i + 1], 0.6 * u + 0.4 * u * u * (3 - 2 * u));
  }
  return WIDTH_X[n - 1];
}

/**
 * The living surface under one figure's clothes: `section(y)`, then `radius()` and `place()` for points at an angle
 * (0 is straight ahead, + is the left side), all in the space of `figure.body`.
 *
 * @param {object} figure
 * @param {object} seatRest - `createSeatRest(figure)`, whose `find()` has run for the pose
 * @param {object} cut - `{ hem, collar, rows, columns, flare, spare, open, cloth }`; `spare` is the share of extra width
 *   at the hem, `open` the height below which the front is not buttoned (null: closed), `cloth` a name in the softness table.
 * @param {Function} legWidth - `(share, bent) => radius` of the drawn trousers, 0..1 thigh, 1..2 shin; `bent` 0..1 is how far the knee is folded
 */
export function createBodySurface(figure, seatRest, { hem, collar, rows, columns, flare, spare, open, cloth }, legWidth) {
  const { body, hips, lumbar, thoracic, legs, build } = figure;
  const rise = thoracic.position.y;
  const V = () => new T.Vector3();
  const [p, q, w, g, a, c, n, t, e, fwd, m] = Array.from({ length: 11 }, V);
  const [toHips, fromHips, toLumbar, toThoracic, inv, toSeat, fromSeat] = Array.from({ length: 7 }, () => new T.Matrix4());
  const rowStep = (collar - hem) / rows;
  const ringRows = Math.floor((CHEST_Y - hem) / rowStep);
  const top = hem + ringRows * rowStep;
  const leg = [[V(), V(), V()], [V(), V(), V()]];
  const sheets = [];

  // ── The body at one height is one affine map of (x, z): origin, x axis, z axis ──
  const here = new Float64Array(9);
  function skinAt(y, out, o) {
    const l = smooth(0, 0.10, y);
    const h = smooth(rise - 0.09, rise + 0.09, y);
    for (let k = 0; k < 3; k++) {
      p.set(k === 1 ? 1 : 0, y, k === 2 ? 1 : 0);
      q.copy(p).applyMatrix4(toLumbar);
      w.set(p.x, p.y - rise, p.z).applyMatrix4(toThoracic);
      p.applyMatrix4(toHips).lerp(q, l).lerp(w, h);
      out[o + 3 * k] = p.x - (k ? out[o] : 0);
      out[o + 3 * k + 1] = p.y - (k ? out[o + 1] : 0);
      out[o + 3 * k + 2] = p.z - (k ? out[o + 2] : 0);
    }
  }
  const onSkin = (S, o, x, z, out) => out.set(S[o] + x * S[o + 3] + z * S[o + 6], S[o + 1] + x * S[o + 4] + z * S[o + 7], S[o + 2] + x * S[o + 5] + z * S[o + 8]);

  // Toward the neck the section turns round and stops following the build: the collar meets the neck.
  const across = (y) => (halfWidth(y) + flare * Math.max(0, -y)) * lerp(build, 1, smooth(0.500, 0.548, y));
  const depth = (y) => across(y) * lerp(lerp(0.735, 0.665, smooth(0, 0.25, y)), 0.985, smooth(0.500, 0.548, y));
  const cutRadius = (y, sn, cs) => 1 / Math.hypot(sn / across(y), cs / depth(y));

  /**
   * A sheet to be hung: `angle(i, j)` in the cut, `lift(i, j)` its height over what it covers, `under` the sheet below it.
   * All that depends on the cut alone is laid out here once.
   */
  function sheet({ first, count, step = rowStep, columns: C, angle, lift, shut, extra, material, under = null }) {
    const M = C + 1;
    const N = (count + 1) * M;
    const F = (k = 1) => new Float64Array(N * k);
    const s = {
      first, count, step, M, shut, under, at: F(3), normal: F(3), x: F(), z: F(), angle: F(), lift: F(), long: F(), wide: F(), cut: new Float64Array(count + 1),
      dx: F(), dz: F(), skin: new Float64Array((count + 2) * 9), dir: new Float64Array(3 * M), along: new Float64Array(3 * M), held: new Float64Array(M), chord: new Float64Array(M), away: new Float64Array(M), arch: new Float64Array(M),
      move: new Float64Array(3 * M), was: new Float64Array(3 * M), free: F(), loose: F().fill(1), extra,
    };
    for (let i = 0; i <= count; i++) for (let j = 0; j < M; j++) {
      const k = i * M + j;
      s.angle[k] = angle(i, j);
      s.lift[k] = lift(i, j);
      const r = cutRadius(first - i * step, Math.sin(s.angle[k]), Math.cos(s.angle[k])) + s.lift[k];
      s.x[k] = r * Math.sin(s.angle[k]);
      s.z[k] = r * Math.cos(s.angle[k]);
      if (i > 0) {
        s.dx[k - M] = (s.x[k] - s.x[k - M]) / step;
        s.dz[k - M] = (s.z[k] - s.z[k - M]) / step;
        s.long[k - M] = Math.hypot(step, s.x[k] - s.x[k - M], s.z[k] - s.z[k - M]);
      }
      if (j > 0) s.cut[i] += s.wide[k - 1] = Math.hypot(s.x[k] - s.x[k - 1], s.z[k] - s.z[k - 1]);
    }
    const c3 = bendingLength(material);
    if (c3 === null) throw new RangeError(`dressFigure: '${material}' is not a cloth in the softness table (it has no bending stiffness)`);
    s.turn = 1 - Math.exp(-(step * figure.scale) / c3);
    // Natural spacing of folds in cloth that hangs `L` long: Cerda, Mahadevan, Pasini 2004.
    const wave = (2 * Math.sqrt(PI) * c3 ** 0.75 * (count * step * figure.scale) ** 0.25) / figure.scale;
    s.folds = Math.max(2, Math.round(s.cut[count] / wave));
    sheets.push(s);
    return s;
  }

  const A0 = open === null ? -PI : 0.02;
  const flap = (y, w) => (open === null || y > open ? 0 : smooth(open + 0.03, open - 0.03, y) * smooth(1 - 3 / columns, 1, w));
  /** Angle of the garment's column at `w` (0..1 round the body). */
  const around = (w) => A0 + w * 2 * PI;
  const ring = sheet({
    first: top, count: ringRows, columns, material: cloth, extra: spare,
    shut: (y) => open === null || y > open,
    angle: (i, j) => around(j / columns) + 0.09 * flap(top - i * rowStep, j / columns), // below the last button one front laps over the other
    lift: (i, j) => 0.0065 * flap(top - i * rowStep, j / columns),
  });

  // ── What cloth lies on ──
  const near = new Float64Array(28); // four nearest places: distance, normal, direction down the leg
  const legs1 = { d: 0, x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 0 };
  function mix(k0, k1) {
    const f = smooth(-BLEND, BLEND, near[k0] - near[k1]);
    for (let k = 0; k < 7; k++) near[k0 + k] = lerp(near[k0 + k], near[k1 + k], f);
    near[k0] -= 0.5 * BLEND * f * (1 - f);
  }
  const LEG_STEPS = 24;
  const legR = new Float64Array(2 * LEG_STEPS + 2);
  /**
   * Distance to the sheet spanned between both legs, `legWidth` thick and sagging in the gap. Thigh and shin are
   * searched from either leg and the answers blended, or cloth would jump when another place becomes the nearest.
   */
  function toLegs(x, y, z) {
    // A box round thighs or shins tells at once when they are too far to matter; most of the cloth ends here.
    const d0 = toBox(0, x, y, z), d1 = toBox(1, x, y, z);
    if (d0 > NEAR && d1 > NEAR) { legs1.d = 1; return; }
    const first = d0 <= d1 ? 0 : 1;
    toLimbs(first, x, y, z);
    const o = 14 * first;
    if (Math.max(d0, d1) < near[o] + BLEND) { toLimbs(1 - first, x, y, z); mix(o, 14 - o); }
    const k = 1 / (Math.sqrt(near[o + 1] ** 2 + near[o + 2] ** 2 + near[o + 3] ** 2) + 1e-9);
    legs1.d = near[o]; legs1.x = near[o + 1] * k; legs1.y = near[o + 2] * k; legs1.z = near[o + 3] * k;
    legs1.tx = near[o + 4]; legs1.ty = near[o + 5]; legs1.tz = near[o + 6];
  }
  const boxes = new Float64Array(12);
  function toBox(s, x, y, z) {
    const o = 6 * s;
    const dx = Math.max(boxes[o] - x, x - boxes[o + 3], 0), dy = Math.max(boxes[o + 1] - y, y - boxes[o + 4], 0), dz = Math.max(boxes[o + 2] - z, z - boxes[o + 5], 0);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
  function boxLegs() {
    for (let s = 0; s < 2; s++) {
      let r = 0;
      for (let k = s * LEG_STEPS; k <= (s + 1) * LEG_STEPS; k++) r = Math.max(r, legR[k]);
      r += WALL + 0.003 + BLEND;
      for (let k = 0; k < 3; k++) {
        const v0 = leg[0][s].getComponent(k), v1 = leg[0][s + 1].getComponent(k), v2 = leg[1][s].getComponent(k), v3 = leg[1][s + 1].getComponent(k);
        boxes[6 * s + k] = Math.min(v0, v1, v2, v3) - r;
        boxes[6 * s + 3 + k] = Math.max(v0, v1, v2, v3) + r;
      }
    }
  }
  /** Thighs (0) or shins (1), searched from either leg. */
  function toLimbs(s, x, y, z) {
    const A = leg[0][s], A1 = leg[0][s + 1], B = leg[1][s], B1 = leg[1][s + 1];
    for (let side = 0; side < 2; side++) {
      const P = side ? B : A;
      const Q = side ? B1 : A1;
      let ex = Q.x - P.x, ey = Q.y - P.y, ez = Q.z - P.z, v = side, X = 0, Y = 0, Z = 0, gap = 0;
      let u = clamp(((x - P.x) * ex + (y - P.y) * ey + (z - P.z) * ez) / (ex * ex + ey * ey + ez * ez), 0, 1);
      for (let k = 0; k < 2; k++) {
        const qx = lerp(A.x, A1.x, u), qy = lerp(A.y, A1.y, u), qz = lerp(A.z, A1.z, u);
        const hx = lerp(B.x, B1.x, u) - qx, hy = lerp(B.y, B1.y, u) - qy, hz = lerp(B.z, B1.z, u) - qz;
        const h2 = hx * hx + hy * hy + hz * hz + 1e-9;
        v = clamp(((x - qx) * hx + (y - qy) * hy + (z - qz) * hz) / h2, 0, 1);
        gap = Math.sqrt(h2);
        X = lerp(A.x, B.x, v); Y = lerp(A.y, B.y, v); Z = lerp(A.z, B.z, v);
        ex = lerp(A1.x, B1.x, v) - X; ey = lerp(A1.y, B1.y, v) - Y; ez = lerp(A1.z, B1.z, v) - Z;
        u = clamp(((x - X) * ex + (y - Y) * ey + (z - Z) * ez) / (ex * ex + ey * ey + ez * ez), 0, 1);
        X += u * ex; Y += u * ey; Z += u * ez;
      }
      const dx = x - X, dy = y - Y, dz = z - Z;
      const l = Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-9;
      const f = 1 / Math.sqrt(ex * ex + ey * ey + ez * ez);
      const r = legR[Math.round((s + u) * LEG_STEPS)] + WALL + 0.003;
      // Between the legs the cloth sags; over each leg it does not, or the leg would show through.
      const over = clamp((v * gap - r) / Math.max(0.02, gap - 2 * r), 0, 1);
      const o = 7 * side + 14 * s;
      near[o] = l - r + Math.min(0.6 * r, 0.5 * Math.max(0, gap - 2 * r)) * (4 * over * (1 - over)) ** 2;
      near[o + 1] = dx / l; near[o + 2] = dy / l; near[o + 3] = dz / l;
      near[o + 4] = ex * f; near[o + 5] = ey * f; near[o + 6] = ez * f;
    }
    mix(14 * s, 14 * s + 7);
  }

  let lap = 0; // 0 standing .. 1 thighs level
  const seat = { on: false, known: null, air: 0, y: 0, halfW: 1, rear: -1, front: 0 };
  // Long faces of cloth span the edges and corners of a drawn seat: they need more air.
  function sitOn(known, y, halfW, rear, front) { seat.on = true; seat.known = known; seat.air = known?.topGrid ? 0.004 : 0.0015; seat.y = y; seat.halfW = halfW; seat.rear = rear; seat.front = front; }
  // Cloth stands out level a little past the side of a narrow seat before it falls.
  const topAt = (x, z) => (seat.known ? Math.max(seatRest.topAt(x, z), seatRest.topAt(x - 0.03 * Math.sign(x), z)) : seat.y);
  /** The seat under the hips: one that is known (`figure.seats`), or a bench at the height the figure sits at, up to behind the knees. */
  function findSeat() {
    seat.on = false;
    const known = seatRest.seat();
    if (known) { toSeat.copy(seatRest.toSeat); sitOn(known, known.y, known.halfW, known.rear, known.front + (known.topGrid ? 0.016 : 0)); } // cloth bends round the edge, clear of the frame below it
    a.addVectors(leg[0][1], leg[1][1]).sub(leg[0][0]).sub(leg[1][0]).multiplyScalar(0.5);
    lap = smooth(0.20, 0.70, 1 - a.dot(g) / a.length());
    if (!seat.on && lap > 0) {
      const size = figure.scale;
      p.copy(fwd).transformDirection(body.matrixWorld);
      toSeat.makeRotationY(Math.atan2(p.x, p.z)).setPosition(q.setFromMatrixPosition(hips.matrixWorld)).invert();
      toSeat.multiply(body.matrixWorld);
      sitOn(null, -(SEAT_DROP + 1 - lap) * size, size, -size, 0.8 * a.length() * size);
    }
    size = toSeat.getMaxScaleOnAxis();
    fromSeat.copy(toSeat).invert();
  }

  /** Pushes `c` out of trunk, legs and seat. The first time it also says how firmly it lies (0..1) and leaves in `t` where to slide on. */
  function rest(s, i, j, firstTime) {
    const y = s.first - i * s.step;
    const k = i * s.M + j;
    let on = 0;
    if (s.under && covered(s, y, s.angle[k], true)) {
      const d = e.subVectors(c, m).dot(n) - s.lift[k];
      if (d < 0) c.addScaledVector(n, -d);
      if (firstTime) on = smooth(NEAR, 0, d) * smooth(0.5, 0, n.dot(g));
      if (on > 0) t.copy(q0).addScaledVector(n, (-0.5 * Math.max(0, d)) / s.step).normalize(); // and back onto what it covers
    } else if (y > -0.08) {
      const o = 9 * i;
      const S = s.skin;
      const f = y < 0 ? 1 + 1.2 * y : 1;
      onSkin(S, o, s.x[k] * f, s.z[k] * f, m);
      n.set(s.x[k] * S[o + 3] + s.z[k] * S[o + 6], s.x[k] * S[o + 4] + s.z[k] * S[o + 7], s.x[k] * S[o + 5] + s.z[k] * S[o + 8]).normalize();
      const d = e.subVectors(c, m).dot(n);
      if (d < 0) c.addScaledVector(n, -d);
      if (firstTime) {
        on = smooth(NEAR, 0, d) * smooth(0.5, 0, n.dot(g)); // cloth under a leaning trunk is not held by it
        if (on > 0) onSkin(S, o + 9, s.x[k], s.z[k], t).sub(m).normalize();
      }
    }
    if (y > 0.16) { offBack(); return on; }
    if (lap < 1 && y > -0.16) {
      // Cloth slides along the back of someone who bends, so the pelvis is asked where the point is, not where its row was cut.
      e.copy(c).applyMatrix4(fromHips);
      const inside = Math.sqrt((e.x / (0.164 * build + 0.010)) ** 2 + ((e.y + 0.006) / 0.106) ** 2 + (e.z / 0.128) ** 2);
      if (inside < 1) c.lerp(e.multiplyScalar(1 / (inside + 1e-6)).applyMatrix4(toHips), 1 - lap);
    }
    if (firstTime || s.away[j] < 0.03) toLegs(c.x, c.y, c.z);
    else legs1.d = 1;
    if (firstTime) {
      s.away[j] = legs1.d;
      const f = smooth(NEAR, 0, legs1.d) * smooth(0.5, 0, legs1.x * g.x + legs1.y * g.y + legs1.z * g.z);
      if (on > 0) t.multiplyScalar(on); else t.set(0, 0, 0);
      if (on > 0 || f > 0) t.addScaledVector(e.set(legs1.tx, legs1.ty, legs1.tz), f).normalize();
      on = Math.max(on, f);
    }
    let d = legs1.d - s.arch[j] - (s.under ? s.lift[k] : 0);
    // Between a seated thigh and the seat the seat decides where the cloth lies.
    const below = legs1.x * g.x + legs1.y * g.y + legs1.z * g.z;
    if (d < 0 && seat.on && below > 0.2) d *= Math.max(smooth(0.8, 0.2, below), smooth(0.03, 0.08, e.copy(c).applyMatrix4(toSeat).y - seat.y));
    if (d < 0) { c.x -= d * legs1.x; c.y -= d * legs1.y; c.z -= d * legs1.z; }
    return seat.on ? onSeat(on, firstTime ? s.long[k - s.M] : 0) : on;
  }

  /** Brings `c` in front of the back rest of the seat; leaves it in `e` in the space of the seat. */
  function offBack() {
    const back = seat.on && seat.known;
    e.copy(c).applyMatrix4(toSeat);
    if (!back || !back.hasBack || e.y < back.low - 0.09 || e.z > back.backMax) return;
    // Below `low` the map ends; a back rest that comes forward toward the seat gets a little more room there.
    const ahead = seatRest.backAt(e.x, Math.max(e.y, back.low + 0.005)) + seat.air + 0.006 * smooth(back.low, back.low - 0.05, e.y) - e.z;
    if (!(ahead > 0)) return;
    e.z += ahead * smooth(0.20, 0.10, ahead) * smooth(back.low - 0.09, back.low - 0.05, e.y);
    c.copy(e).applyMatrix4(fromSeat);
  }

  /**
   * On the seat. A link that lands goes down to the top, on along it and over the front edge, each part taking its
   * share of the length; so rows land one by one without a step. Sides and front hold the cloth out.
   */
  function onSeat(on, long) {
    offBack();
    if (e.y > (seat.known?.topMax ?? seat.y) + seat.air + 0.001) return on;
    if (Math.abs(e.x) > seat.halfW || e.z < seat.rear - (seat.known?.hasBack ? 0.06 : 0)) return on;
    const top = topAt(e.x, Math.min(e.z, seat.front)) + seat.air;
    if (e.y >= top + 0.001) return on;
    q0.copy(a).applyMatrix4(toSeat);
    const from = long > 0 && q0.z < seat.front - 1e-6 ? topAt(q0.x, q0.z) + seat.air : Infinity;
    if (q0.y > from - 1e-5) {
      const reach = Math.max(0, long * size - (q0.y - from));
      const over = Math.max(0, q0.z + reach - seat.front);
      e.x = q0.x + clamp(e.x - q0.x, -0.3 * reach, 0.3 * reach);
      const along = reach - over;
      // Where the seat falls away, as at a rounded corner, less of the length goes along it.
      e.z = q0.z + along * (along / Math.hypot(along, Math.max(0, from - seat.air - topAt(e.x, q0.z + along)) + 1e-9));
      e.y = topAt(e.x, e.z) + seat.air - over;
      c.copy(e.applyMatrix4(fromSeat));
      t.copy(fwd);
      landed = true;
      return 1 - clamp(over / (long * size), 0, 1);
    }
    if (e.z >= seat.front) return on;
    const deep = Math.min(top - e.y, seat.front - e.z);
    if (deep <= 0) return on;
    if (top - e.y < seat.front - e.z) e.y += deep * smooth(0.16, 0.09, seat.y - e.y); else e.z = seat.front;
    c.copy(e.applyMatrix4(fromSeat));
    return on;
  }
  /** Air between `c` and the seat, m; negative inside. */
  function offSeat() {
    e.copy(c).applyMatrix4(toSeat);
    return Math.max(e.y - topAt(e.x, e.z), e.z - seat.front, seat.rear - e.z, Math.abs(e.x) - seat.halfW);
  }
  let landed = false;
  let size = 1;

  const q0 = V();
  /**
   * Point `m`, normal `n` and downward direction `q0` of the sheet below, nearest to `c`: found from the place in the cut
   * by one step along rows and columns, since the two sheets swing apart. False below its hem.
   */
  function covered(s, y, angle, near) {
    const u = s.under;
    let f = (u.first - y) / u.step;
    if (f > u.count - 0.5) return false;
    let h = ((((angle - u.angle[0]) / (2 * PI)) % 1) + 1) % 1 * (u.M - 1);
    for (let pass = near ? 0 : 1; pass < 2; pass++) {
      const i = Math.min(u.count - 1, Math.floor(f));
      const j = Math.min(u.M - 2, Math.floor(h));
      const k = 3 * (i * u.M + j), d = k + 3 * u.M;
      m.fromArray(u.at, k).lerp(e.fromArray(u.at, k + 3), h - j);
      q0.fromArray(u.at, d).lerp(e.fromArray(u.at, d + 3), h - j).sub(m);
      m.addScaledVector(q0, f - i);
      if (pass === 0) {
        w.subVectors(c, m);
        e.fromArray(u.at, k + 3).sub(p1.fromArray(u.at, k));
        f = clamp(f + clamp(w.dot(q0) / q0.lengthSq(), -2, 2), 0, u.count - 1e-6);
        h = clamp(h + clamp(w.dot(e) / (e.lengthSq() + 1e-9), -2, 2), 0, u.M - 1.000001);
        continue;
      }
      n.fromArray(u.normal, k).lerp(e.fromArray(u.normal, k + 3), h - j).lerp(e.fromArray(u.normal, d), f - i).normalize();
    }
    q0.normalize();
    return true;
  }
  const p1 = V();

  /** Gives the link from `a` to `c` its length: on a surface the point slides on along it, in the air the link is stretched. */
  function link(s, j, long) {
    e.subVectors(c, a);
    const l2 = e.lengthSq();
    const l = Math.sqrt(l2) + 1e-9;
    const on = s.held[j];
    if (on > 0 && l < long) {
      t.fromArray(s.along, 3 * j);
      const f = e.dot(t);
      e.multiplyScalar(lerp(long / l, 1, on)).addScaledVector(t, on * (Math.sqrt(f * f + long * long - l2) - f)).setLength(long);
    } else e.multiplyScalar(long / l);
    c.addVectors(a, e);
  }

  /** Neighbours of column `j` in a row; a closed row goes round. */
  const left = (s, j, shut) => (j > 0 ? j - 1 : shut ? s.M - 2 : 0);
  const right = (s, j, shut) => (j < s.M - 1 ? j + 1 : shut ? 1 : s.M - 1);

  function hang(s) {
    const { M, at, dir, along, held, move, was } = s;
    const lag = figure.pose?.garmentLag;
    const trail = 0.3 * Math.tan(clamp(lag?.trailPitch || 0, -0.6, 0.6));
    const twist = 0.8 * (lag?.lateralWhip || 0);
    for (let j = 0; j < M; j++) {
      if (s.under) { covered(s, s.first, s.angle[j], false); a.copy(m).addScaledVector(n, s.lift[j]).toArray(at, 3 * j); c.copy(q0); } else { onSkin(s.skin, 0, s.x[j], s.z[j], a).toArray(at, 3 * j); onSkin(s.skin, 9, s.x[M + j], s.z[M + j], c).sub(a).normalize(); }
      c.toArray(dir, 3 * j);
      c.toArray(along, 3 * j);
      held[j] = 1;
      s.arch[j] = 0;
    }
    for (let i = 0; i < s.count; i++) {
      const y = s.first - i * s.step;
      const o0 = 3 * i * M;
      const o1 = o0 + 3 * M;
      const S = s.skin;
      const o = 9 * Math.min(i, Math.max(0, Math.round(s.first / s.step)));
      p.set(S[o + 3], S[o + 4], S[o + 5]); p.addScaledVector(g, -p.dot(g));
      q.set(S[o + 6], S[o + 7], S[o + 8]); q.addScaledVector(g, -q.dot(g));
      const swirl = twist * smooth(0.1, -0.3, y);
      const shut = s.shut(y - s.step);
      for (let j = 0; j < M; j++) {
        const k = i * M + j;
        w.copy(g).addScaledVector(p, s.dx[k]).addScaledVector(q, s.dz[k]).addScaledVector(fwd, -trail);
        if (swirl) w.addScaledVector(p, swirl * s.z[k] * 6).addScaledVector(q, -swirl * s.x[k] * 6);
        w.normalize();
        if (held[j] > 0) w.lerp(e.fromArray(along, 3 * j), 0.75 * held[j]).normalize();
        e.fromArray(dir, 3 * j).lerp(w, s.turn).normalize().toArray(dir, 3 * j);
      }
      // Cloth does not fall one way here and another way a thumb beside it.
      for (let pass = 0; pass < 2; pass++) {
        move.set(dir);
        for (let j = 0; j < M; j++) {
          const l = 3 * left(s, j, shut), r = 3 * right(s, j, shut);
          for (let x = 0; x < 3; x++) dir[3 * j + x] = 0.5 * move[3 * j + x] + 0.25 * (move[l + x] + move[r + x]);
        }
      }
      for (let j = 0; j < M; j++) {
        const k = i * M + j;
        a.fromArray(at, o0 + 3 * j);
        c.fromArray(dir, 3 * j).setLength(s.long[k]).add(a);
        const on = rest(s, i + 1, j, true);
        held[j] = lerp(on, held[j], 0.5);
        if (on > 0) t.toArray(along, 3 * j);
        if (!landed) link(s, j, s.long[k]);
        landed = false;
        s.chord[j] = c.distanceTo(a);
        c.toArray(at, o1 + 3 * j);
      }
      // Sideways the cloth cannot stretch either.
      const most = 1 + Math.max(EASE, s.extra * smooth(0.10, hem, y));
      for (let x = 0; x < 3 * M; x++) was[x] = at[o1 + x];
      if (s.under) fromMiddle(s, i + 1, most);
      else drawIn(s, i + 1, s.cut[i + 1] * most);
      for (let pass = s.under ? PASSES : 0; pass < PASSES; pass++) {
        let any = false;
        for (let j = 0; j < M - 1; j++) {
          const x = o1 + 3 * j;
          const dx = at[x + 3] - at[x], dy = at[x + 4] - at[x + 1], dz = at[x + 5] - at[x + 2];
          const l = Math.sqrt(dx * dx + dy * dy + dz * dz);
          const max = s.wide[(i + 1) * M + j] * most;
          if (l <= max) continue;
          if (!any) { any = true; move.fill(0); }
          const f = 0.45 * (1 - max / l);
          const u = 3 * j;
          move[u] += dx * f; move[u + 1] += dy * f; move[u + 2] += dz * f;
          move[u + 3] -= dx * f; move[u + 4] -= dy * f; move[u + 5] -= dz * f;
        }
        if (!any) break;
        const end = 3 * (M - 1);
        if (shut && !s.under) for (let x = 0; x < 3; x++) move[x] = move[end + x] = move[x] + move[end + x];
        for (let x = 0; x < 3 * M; x++) at[o1 + x] += move[x];
      }
      for (let j = 0; j < M; j++) {
        a.fromArray(at, o0 + 3 * j);
        // Width wins over length, as cloth gathers but does not stretch; yet one row gathers only by a share.
        p0.fromArray(was, 3 * j);
        c.fromArray(at, o1 + 3 * j).sub(p0);
        const share = (s.under ? 1 : GATHER) * s.long[i * M + j];
        c.multiplyScalar(1 / Math.sqrt(1 + c.lengthSq() / (share * share))).add(p0);
        rest(s, i + 1, j, false);
        const l = e.subVectors(c, a).length();
        if (l > s.chord[j]) c.copy(a).addScaledVector(e, s.chord[j] / l);
        c.toArray(at, o1 + 3 * j);
        s.free[(i + 1) * M + j] = (1 - held[j]) * (seat.on ? smooth(0, 0.05, offSeat()) : 1);
      }
      if (shut && !s.under) for (let x = 0; x < 3; x++) at[o1 + 3 * M - 3 + x] = at[o1 + x];
      for (let j = 0; j < M; j++) {
        // Straight faces between two columns cut the corner of a round knee: the wider they stand, the more air the next row keeps.
        const k = o1 + 3 * j, l = o1 + 3 * left(s, j, shut), r = o1 + 3 * right(s, j, shut);
        const before = (at[k] - at[l]) ** 2 + (at[k + 1] - at[l + 1]) ** 2 + (at[k + 2] - at[l + 2]) ** 2;
        const after = (at[r] - at[k]) ** 2 + (at[r + 1] - at[k + 1]) ** 2 + (at[r + 2] - at[k + 2]) ** 2;
        s.arch[j] = Math.min(ARCH, Math.max(before, after) / (8 * 0.085));
      }
    }
    fold(s);
    normals(s);
  }

  /** A row that is wider than its cloth draws in as a whole; pulls between neighbours alone cancel out round a ring. */
  function drawIn(s, i, most) {
    const { M, at } = s;
    const o = 3 * i * M;
    let have = 0;
    p0.set(0, 0, 0);
    for (let k = o; k < o + 3 * (M - 1); k += 3) {
      const l = Math.sqrt((at[k + 3] - at[k]) ** 2 + (at[k + 4] - at[k + 1]) ** 2 + (at[k + 5] - at[k + 2]) ** 2);
      have += l;
      p0.x += 0.5 * l * (at[k] + at[k + 3]); p0.y += 0.5 * l * (at[k + 1] + at[k + 4]); p0.z += 0.5 * l * (at[k + 2] + at[k + 5]);
    }
    if (have <= most) return;
    p0.multiplyScalar(1 / have);
    const f = (1 - most / have) * 0.5 * (1 - lap);
    for (let j = 0; j < M; j++) { // what lies on something stays there
      const k = o + 3 * j, h = f * (1 - s.held[j]);
      at[k] += h * (p0.x - at[k]); at[k + 1] += h * (p0.y - at[k + 1]); at[k + 2] += h * (p0.z - at[k + 2]);
    }
  }
  const p0 = V();
  /** An open sheet has free edges: from its middle outward no column goes further from the last than the cloth is wide. */
  function fromMiddle(s, i, most) {
    const { M, at } = s;
    const mid = (M - 1) / 2;
    for (let q = 1; q <= mid; q++) for (let side = -1; side < 2; side += 2) {
      const j = mid + side * q;
      const k = 3 * (i * M + j), l = k - 3 * side;
      const dx = at[k] - at[l], dy = at[k + 1] - at[l + 1], dz = at[k + 2] - at[l + 2];
      const f = Math.min(1, (s.wide[i * M + Math.min(j, j - side)] * most) / (Math.sqrt(dx * dx + dy * dy + dz * dz) + 1e-9));
      at[k] = at[l] + f * dx; at[k + 1] = at[l + 1] + f * dy; at[k + 2] = at[l + 2] + f * dz;
    }
  }

  /** Width that is left over stands in folds: a wave of height `wave / pi * sqrt(excess)` has the length of the cut. */
  function fold(s) {
    const { M, at, move } = s;
    // Folds grow out of what the cloth lies on, and into it, over several rows.
    const { free } = s;
    free.fill(0, 0, M);
    for (let k = M; k < free.length; k++) free[k] = Math.min(free[k], free[k - M] + 0.12);
    for (let k = free.length - M - 1; k >= 0; k--) free[k] = Math.min(free[k], free[k + M] + 0.12);
    // From the hem up, so that the row above still lies flat and gives the direction of the cloth.
    for (let i = s.count; i > 0; i--) {
      const y = s.first - i * s.step;
      const more = s.extra * (s.under ? smooth(hem, hem - 0.10, y) : smooth(0.10, hem, y)); // an apron stands in folds only below the garment
      if (more === 0) continue;
      const o = 3 * i * M;
      let have = 0;
      for (let k = o; k < o + 3 * (M - 1); k += 3) have += Math.sqrt((at[k + 3] - at[k]) ** 2 + (at[k + 4] - at[k + 1]) ** 2 + (at[k + 5] - at[k + 2]) ** 2);
      const high = Math.min(0.03, (have / s.folds / PI) * Math.sqrt(Math.max(0, (s.cut[i] * (1 + more)) / have - 1)));
      if (high === 0) continue;
      const shut = s.shut(s.first - i * s.step);
      for (let j = 0; j < M; j++) {
        const k = o + 3 * j;
        const u = (j / (M - 1)) * 2 * PI;
        const l = o + 3 * left(s, j, shut), r = o + 3 * right(s, j, shut);
        a.set(at[r] - at[l], at[r + 1] - at[l + 1], at[r + 2] - at[l + 2]);
        c.set(at[k] - at[k - 3 * M], at[k + 1] - at[k - 3 * M + 1], at[k + 2] - at[k - 3 * M + 2]);
        // Uneven on purpose: no two folds of a real hem are alike.
        e.crossVectors(c, a).setLength(high * s.free[i * M + j] * s.loose[i * M + j] * Math.cos(s.folds * u + 0.9 * Math.sin(u + 1.3) + 0.6 * Math.sin(2 * u + 0.4))).toArray(move, 3 * j);
      }
      for (let x = 0; x < 3 * M; x++) at[o + x] += move[x];
    }
  }

  function normals(s) {
    const { M, at, normal } = s;
    for (let i = 0; i <= s.count; i++) {
      const up = i > 0 ? -3 * M : 0;
      const dn = i < s.count ? 3 * M : 0;
      const shut = s.shut(s.first - i * s.step);
      for (let j = 0; j < M; j++) {
        const o = 3 * (i * M + j), l = 3 * (i * M + left(s, j, shut)), r = 3 * (i * M + right(s, j, shut));
        const ax = at[r] - at[l], ay = at[r + 1] - at[l + 1], az = at[r + 2] - at[l + 2];
        const bx = at[o + up] - at[o + dn], by = at[o + up + 1] - at[o + dn + 1], bz = at[o + up + 2] - at[o + dn + 2];
        const nx = ay * bz - az * by, ny = az * bx - ax * bz, nz = ax * by - ay * bx;
        // Where cloth is doubled back on itself the row above says which side is out.
        const f = 1 / (Math.sqrt((ax * ax + ay * ay + az * az) * (bx * bx + by * by + bz * bz)) + 1e-12);
        const u = up ? 0.05 : 0;
        n.set(nx * f + u * normal[o + up], ny * f + u * normal[o + up + 1], nz * f + u * normal[o + up + 2]).normalize().toArray(normal, o);
      }
      if (shut) normal.copyWithin(3 * (i * M + M - 1), 3 * i * M, 3 * i * M + 3);
    }
  }

  function refresh() {
    figure.root.updateMatrixWorld(true);
    inv.copy(body.matrixWorld).invert();
    toHips.multiplyMatrices(inv, hips.matrixWorld);
    fromHips.copy(toHips).invert();
    toLumbar.multiplyMatrices(inv, lumbar.matrixWorld);
    toThoracic.multiplyMatrices(inv, thoracic.matrixWorld);
    for (let i = 0; i < 2; i++) {
      leg[i][0].setFromMatrixPosition(legs[i].start.matrixWorld).applyMatrix4(inv);
      leg[i][1].setFromMatrixPosition(legs[i].joint.matrixWorld).applyMatrix4(inv);
      leg[i][2].setFromMatrixPosition(legs[i].end.matrixWorld).applyMatrix4(inv);
    }
    let bent = 0;
    for (let i = 0; i < 2; i++) bent = Math.max(bent, 0.5 - 0.5 * p.subVectors(leg[i][1], leg[i][0]).normalize().dot(q.subVectors(leg[i][2], leg[i][1]).normalize()));
    for (let k = 0; k < legR.length; k++) legR[k] = legWidth(k / LEG_STEPS, bent);
    boxLegs();
    g.set(0, -1, 0).transformDirection(inv);
    fwd.setFromMatrixColumn(toHips, 2);
    fwd.addScaledVector(g, -fwd.dot(g)).normalize();
    findSeat();
    for (let k = 0; k < sheets.length; k++) {
      const s = sheets[k];
      for (let i = 0; i <= s.count + 1; i++) skinAt(s.first - i * s.step, s.skin, 9 * i);
      hang(s);
    }
  }

  // ── Points on it ──
  let height = 0;
  let rx = 0;
  let rz = 0;
  function section(y) {
    height = y;
    if (y <= top + 1e-9) return;
    skinAt(y, here, 0);
    rx = across(y);
    rz = depth(y);
  }
  const radius = (sn, cs) => (height > top + 1e-9 ? 1 / Math.sqrt((sn / rx) ** 2 + (cs / rz) ** 2) : 1);
  const at = { s: null, k: 0, w0: 0, w1: 0, w2: 0, w3: 0 };
  /** Point `layer` over the cloth at the prepared height; the inner wall asks right after the outer one for the same place. */
  function place(r, sn, cs, out, layer = 0, inner = false, angle = Math.atan2(sn, cs), s = ring) {
    if (height > top + 1e-9) return onSkin(here, 0, r * sn, r * cs, out);
    const { M, at: P, normal: N } = s;
    if (!inner) {
      const f = clamp((s.first - height) / s.step, 0, s.count - 1e-9);
      const i = Math.min(s.count - 1, Math.floor(f + 1e-6));
      const a0 = s.angle[i * M];
      const a1 = s === ring ? around(1) : s.angle[i * M + M - 1];
      const h = clamp(((angle < a0 - 1e-9 ? angle + 2 * PI : angle) - a0) / (a1 - a0), 0, 1) * (M - 1);
      const j = Math.min(M - 2, Math.floor(h + 1e-6));
      const fi = clamp(f - i, 0, 1), fj = clamp(h - j, 0, 1);
      at.k = 3 * (i * M + j);
      at.w0 = (1 - fi) * (1 - fj); at.w1 = (1 - fi) * fj; at.w2 = fi * (1 - fj); at.w3 = fi * fj;
    }
    const k = at.k, d = k + 3 * M;
    const { w0, w1, w2, w3 } = at;
    out.x = w0 * (P[k] + layer * N[k]) + w1 * (P[k + 3] + layer * N[k + 3]) + w2 * (P[d] + layer * N[d]) + w3 * (P[d + 3] + layer * N[d + 3]);
    out.y = w0 * (P[k + 1] + layer * N[k + 1]) + w1 * (P[k + 4] + layer * N[k + 4]) + w2 * (P[d + 1] + layer * N[d + 1]) + w3 * (P[d + 4] + layer * N[d + 4]);
    out.z = w0 * (P[k + 2] + layer * N[k + 2]) + w1 * (P[k + 5] + layer * N[k + 5]) + w2 * (P[d + 2] + layer * N[d + 2]) + w3 * (P[d + 5] + layer * N[d + 5]);
    return out;
  }

  /** An open sheet that hangs from height `first` over the garment, as a surface of its own. */
  function hangOver(spec) {
    const s = sheet({ ...spec, shut: () => false, under: ring });
    // What lies under it is held flat.
    for (let k = 0; k < ring.angle.length; k++) ring.loose[k] = smooth(1.4, 2, Math.abs(ring.angle[k] > PI ? ring.angle[k] - 2 * PI : ring.angle[k]));
    return {
      section,
      radius,
      place(r, sn, cs, out, layer, inner, angle) {
        if (height > s.first + 1e-9) return place(r, sn, cs, out, layer, inner, angle);
        return place(r, sn, cs, out, inner ? -WALL : 0, inner, angle, s);
      },
    };
  }

  return { refresh, section, radius, place, around, hangOver, open };
}
