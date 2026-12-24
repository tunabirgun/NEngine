/**
 * Clothing in one piece.
 *
 * `dressFigure()` replaces a figure's stacked torso shells, coat panels and apron panels with continuous
 * cloth: one closed double-walled surface from hem to collar that follows pelvis, waist and ribcage
 * together and, below the hips, is stretched round both legs as real cloth is. An apron is a sheet lying
 * on that same surface, with a waist tape and neck tapes. Every vertex is computed from the posed figure
 * alone, so any frame can be evaluated in any order, and nothing is allocated per frame. Sleeves and
 * trouser legs are tubes from inside shoulder or hip to the cuff that bend without a joint.
 *
 * `createFigure()` applies it by default with a cut suited to `coat` and `apron` (`garments: 'panels'` keeps the
 * simple panel figure).
 */

import * as T from '../core/three.js';
import { clamp, lerp, pi as PI } from '../core/math.js';
import { updateVertexNormals } from '../core/vertex_normals.js';

const smooth = (a, b, x) => {
  const u = clamp((x - a) / (b - a), 0, 1);
  return u * u * (3 - 2 * u);
};

const DIRS = 40;
const DIR_X = new Float64Array(DIRS);
const DIR_Z = new Float64Array(DIRS);
for (let i = 0; i < DIRS; i++) {
  DIR_X[i] = Math.cos((i / DIRS) * 2 * PI);
  DIR_Z[i] = Math.sin((i / DIRS) * 2 * PI);
}
const COLUMNS = 48;
const ROW = 0.0185;
const WALL = 0.005;
const CREASE = 0.0004; // room left on each side where a sleeve presses against itself
const COLLAR_Y = 0.550;
const WAIST_Y = 0.105;
const LEG_STEPS = 18;
const LEG_GAP = 0.005;
const SEAT_DROP = 0.090;
// Levels along the legs, measured down from the hip joints.
const LEVELS = 55;
const LEVEL_0 = -0.06;
const LEVEL_STEP = 0.0125;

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

/** Cuts used by `createFigure()` by default (`garments: 'continuous'`); lengths in rig units from the hip joints. */
export const GARMENT_CUTS = Object.freeze({
  shirt: Object.freeze({ hem: -0.10, flare: 0, buttons: false }),
  waistcoat: Object.freeze({ hem: -0.055, flare: 0, buttons: true }),
  jacket: Object.freeze({ hem: -0.20, flare: 0.02, buttons: true }),
  overcoat: Object.freeze({ hem: -0.40, flare: 0.03, buttons: true }),
});

/**
 * The living surface under one figure's clothes. Above the hip joints it is a stack of body sections skinned
 * to pelvis, waist and ribcage. Below them the sections run along the mean line of both legs, turning from
 * the pelvis into the thighs and round the knees, and each is the outline of cloth stretched round both legs.
 * So a skirt hangs when its wearer stands, lies on the lap when they sit and stays closed on a stair.
 */
function createBodySurface(figure, flare) {
  const { body, hips, lumbar, thoracic, legs, build } = figure;
  const rise = thoracic.position.y;
  const fill = 0.94 + 0.06 * build;
  const toHips = new T.Matrix4();
  const toLumbar = new T.Matrix4();
  const toThoracic = new T.Matrix4();
  const inv = new T.Matrix4();
  const V = () => new T.Vector3();
  const [p, q, w, down, thigh, shin, knee, tangent, side, front] = Array.from({ length: 10 }, V);
  const starts = [V(), V()];
  const joints = [V(), V()];
  const ends = [V(), V()];
  const balls = new Float64Array(2 * LEG_STEPS * 6); // x, y, z, radius, distance from the hip, own section
  const outline = new Float64Array(LEVELS * DIRS);
  const line = new Float64Array(LEVELS * 9); // centre, side axis, front axis
  const hull = new Float64Array(DIRS);
  let rx = 0;
  let rz = 0;
  let legged = false;
  let wl = 0;
  let wt = 0;
  let height = 0;
  let level = 0;
  let part = 0;
  let reach = 1;
  let lap = 0;
  let together = 0;
  let cx = 0;
  let cy = 0;
  let cz = 0;

  function readLegs() {
    let k = 0;
    for (let i = 0; i < 2; i++) {
      starts[i].setFromMatrixPosition(legs[i].start.matrixWorld).applyMatrix4(inv);
      joints[i].setFromMatrixPosition(legs[i].joint.matrixWorld).applyMatrix4(inv);
      ends[i].setFromMatrixPosition(legs[i].end.matrixWorld).applyMatrix4(inv);
      const l1 = starts[i].distanceTo(joints[i]);
      const l2 = joints[i].distanceTo(ends[i]);
      for (let s = 0; s < LEG_STEPS; s++) {
        const d = (s / (LEG_STEPS - 1)) * 0.72;
        const u = Math.min(1, d / l1);
        const v = clamp((d - l1) / l2, 0, 1);
        p.copy(starts[i]).lerp(joints[i], u);
        if (v > 0) p.copy(joints[i]).lerp(ends[i], v);
        balls[k++] = p.x;
        balls[k++] = p.y;
        balls[k++] = p.z;
        balls[k++] = (v > 0 ? lerp(0.086, 0.066, v) : lerp(0.096, 0.086, u)) * fill;
        balls[k++] = d;
        balls[k++] = 0;
      }
    }
  }

  /** Centre line: straight down out of the pelvis, into the thighs, then round the knees. */
  function centre(t, out) {
    if (t <= 0) return out.copy(down).multiplyScalar(t);
    const bend = smooth(0, 0.24, t);
    const past = t - reach;
    out.copy(thigh).multiplyScalar(Math.min(t, reach));
    const round = 0.12;
    if (past > -round) out.copy(thigh).multiplyScalar(t).addScaledVector(q.copy(shin).sub(thigh), past > round ? past : (past + round) ** 2 / (4 * round));
    return out.lerp(q.copy(down).multiplyScalar(t), 1 - bend);
  }

  function layOutline() {
    const lag = figure.pose?.garmentLag;
    const trail = Math.tan(clamp(lag?.trailPitch || 0, -0.6, 0.6));
    const whip = Math.tan(clamp(lag?.lateralWhip || 0, -0.5, 0.5));
    down.set(0, -1, 0);
    knee.copy(joints[0]).add(joints[1]).multiplyScalar(0.5);
    reach = Math.max(1e-3, knee.length());
    thigh.copy(knee).multiplyScalar(1 / reach);
    shin.copy(ends[0]).add(ends[1]).multiplyScalar(0.5).sub(knee).normalize();
    // With one knee up and one down there is no common knee to turn round: the skirt falls from the thighs.
    p.subVectors(joints[0], starts[0]).normalize();
    together = smooth(0.55, 0.92, p.dot(q.subVectors(joints[1], starts[1]).normalize()));
    w.copy(thigh).add(down).normalize();
    shin.lerp(w, 1 - together).normalize();
    lap = smooth(0.20, 0.70, 1 + thigh.y);
    for (let n = 0; n < LEVELS; n++) {
      const t = LEVEL_0 + n * LEVEL_STEP;
      centre(t + 0.004, tangent).sub(centre(t - 0.004, w)).normalize();
      centre(t, w);
      side.set(1, 0, 0).addScaledVector(tangent, -tangent.x).normalize();
      front.crossVectors(tangent, side);
      const o = n * 9;
      w.toArray(line, o);
      side.toArray(line, o + 3);
      front.toArray(line, o + 6);
    }
    // Each piece of leg belongs to the section whose centre is nearest to it (refined continuously when seated).
    for (let k = 0; k < balls.length; k += 6) {
      let nearest = Infinity;
      let bestN = 0;
      const bx = balls[k], by = balls[k + 1], bz = balls[k + 2];
      for (let n = 0; n < LEVELS; n++) {
        const o = n * 9;
        const d2 = (line[o] - bx) ** 2 + (line[o + 1] - by) ** 2 + (line[o + 2] - bz) ** 2;
        if (d2 < nearest) { nearest = d2; bestN = n; }
      }
      let bestT = LEVEL_0 + bestN * LEVEL_STEP;
      if (lap > 0) {
        let bestD2 = nearest;
        for (const adj of [-1, 1]) {
          const m = bestN + adj;
          if (m < 0 || m >= LEVELS) continue;
          const o0 = bestN * 9, o1 = m * 9;
          const ex = line[o1] - line[o0], ey = line[o1 + 1] - line[o0 + 1], ez = line[o1 + 2] - line[o0 + 2];
          const e2 = ex * ex + ey * ey + ez * ez;
          if (e2 < 1e-12) continue;
          const frac = clamp(((bx - line[o0]) * ex + (by - line[o0 + 1]) * ey + (bz - line[o0 + 2]) * ez) / e2, 0, 1);
          const px = line[o0] + frac * ex - bx, py = line[o0 + 1] + frac * ey - by, pz = line[o0 + 2] + frac * ez - bz;
          const sd2 = px * px + py * py + pz * pz;
          if (sd2 < bestD2) { bestD2 = sd2; bestT = LEVEL_0 + (bestN + adj * frac) * LEVEL_STEP; }
        }
      }
      balls[k + 5] = bestT;
    }
    for (let n = 0; n < LEVELS; n++) {
      const t = LEVEL_0 + n * LEVEL_STEP;
      w.fromArray(line, n * 9);
      side.fromArray(line, n * 9 + 3);
      front.fromArray(line, n * 9 + 6);
      tangent.crossVectors(side, front);
      const bx = (halfWidth(-t) + flare * Math.max(0, t)) * build;
      const over = lap * smooth(0, 0.16, t);
      const bz = lerp(bx * 0.735, 0.094 * fill, over);
      const near = smooth(-0.06, 0.03, t);
      for (let i = 0; i < DIRS; i++) outline[n * DIRS + i] = Math.hypot(bx * DIR_X[i], bz * DIR_Z[i]);
      for (let k = 0; k < balls.length; k += 6) {
        // Only the stretch of leg this section belongs to: fade smoothly near cutoffs during crossing sweeps.
        const r = balls[k + 3];
        const dtSec = Math.abs(balls[k + 5] - t);
        const dtHip = balls[k + 4] - t;
        let ballW = near;
        if (lap > 0) {
          if (dtSec >= r + 0.035 || dtHip >= 0.265) continue;
          if (dtSec > r + 0.020) ballW *= smooth(r + 0.035, r + 0.020, dtSec);
          if (dtHip > 0.250) ballW *= smooth(0.265, 0.250, dtHip);
          if (ballW <= 0) continue;
        } else if (dtSec > r + 0.03 || dtHip > 0.26) continue;
        p.set(balls[k], balls[k + 1], balls[k + 2]).sub(w);
        const h = p.dot(tangent);
        if (h >= r || h <= -r) continue;
        const R = Math.sqrt(r * r - h * h);
        const x = p.dot(side);
        const z = p.dot(front);
        for (let i = 0; i < DIRS; i++) {
          // Under a seated thigh the cloth is pressed flat between leg and seat.
          const gap = LEG_GAP * (1 - over * smooth(0.1, 0.7, -DIR_Z[i]) * 1.2);
          const s = x * DIR_X[i] + z * DIR_Z[i] + R + gap;
          const m = n * DIRS + i;
          if (s > outline[m]) outline[m] = lerp(outline[m], s, ballW);
        }
      }
      if (t > 0 && (trail || whip)) {
        // Follow-through opens the cloth on the trailing side only, so it never closes onto a leg.
        for (let i = 0; i < DIRS; i++) outline[n * DIRS + i] += Math.max(0, (whip * DIR_X[i] - trail * DIR_Z[i]) * t);
      }
    }
    // Cloth cannot turn a sharp corner: it leaves whatever holds it out at a limited slope.
    for (let i = 0; i < DIRS; i++) {
      for (let n = 1; n < LEVELS; n++) outline[n * DIRS + i] = Math.max(outline[n * DIRS + i], outline[(n - 1) * DIRS + i] - 0.55 * LEVEL_STEP);
      for (let n = LEVELS - 2; n >= 0; n--) outline[n * DIRS + i] = Math.max(outline[n * DIRS + i], outline[(n + 1) * DIRS + i] - 1.1 * LEVEL_STEP);
      // ... and rounds what is left.
      for (let pass = 0; pass < 3; pass++) {
        let before = outline[i];
        for (let n = 1; n < LEVELS - 1; n++) {
          const here = outline[n * DIRS + i];
          outline[n * DIRS + i] = 0.25 * before + 0.5 * here + 0.25 * outline[(n + 1) * DIRS + i];
          before = here;
        }
      }
    }
  }

  function refresh() {
    figure.root.updateMatrixWorld(true);
    inv.copy(body.matrixWorld).invert();
    toHips.multiplyMatrices(inv, hips.matrixWorld);
    toLumbar.multiplyMatrices(inv, lumbar.matrixWorld);
    toThoracic.multiplyMatrices(inv, thoracic.matrixWorld);
    inv.copy(hips.matrixWorld).invert();
    readLegs();
    layOutline();
  }

  /** Prepares the cross-section at height `y` (rig units from the hip joints, negative along the legs). */
  function section(y) {
    height = y;
    wl = smooth(0, 0.10, y);
    wt = smooth(rise - 0.09, rise + 0.09, y);
    legged = y < -LEVEL_0;
    if (!legged) {
      // Toward the neck the section turns round and stops following the build: the collar meets the neck.
      const neck = smooth(0.500, 0.548, y);
      rx = halfWidth(y) * lerp(build, 1, neck);
      rz = rx * lerp(lerp(0.735, 0.665, smooth(0, 0.25, y)), 0.985, neck);
      return;
    }
    const x = clamp((-y - LEVEL_0) / LEVEL_STEP, 0, LEVELS - 1.001);
    level = Math.floor(x);
    part = x - level;
    for (let i = 0; i < DIRS; i++) hull[i] = lerp(outline[level * DIRS + i], outline[(level + 1) * DIRS + i], part);
  }

  /** Distance from the centre line to the surface toward `angle` (0 is straight ahead, + is the left side). */
  function radius(sn, cs) {
    if (!legged) return 1 / Math.hypot(sn / rx, cs / rz);
    let best = Infinity;
    for (let i = 0; i < DIRS; i++) {
      const k = DIR_X[i] * sn + DIR_Z[i] * cs;
      if (k > 0.05) best = Math.min(best, hull[i] / k);
    }
    return best;
  }

  const mix = (k) => lerp(line[k], line[k + 9], part);

  /**
   * Moves `p` off a thigh it has sunk into, straight away from its axis; `layer` is its height over the skin.
   * Calves are left to the outline: pushed off one by one, the points of a hem would tear into a flap.
   */
  function clearLegs(layer, cs) {
    for (let i = 0; i < 2; i++) {
      const a = starts[i];
      const b = joints[i];
      const ax = b.x - a.x;
      const ay = b.y - a.y;
      const az = b.z - a.z;
      const u = ((p.x - a.x) * ax + (p.y - a.y) * ay + (p.z - a.z) * az) / (ax * ax + ay * ay + az * az);
      if (u < -0.1 || u > 1.05) continue;
      const c = clamp(u, 0, 1);
      const dx = p.x - a.x - ax * c;
      const dy = p.y - a.y - ay * c;
      const dz = p.z - a.z - az * c;
      const d = Math.hypot(dx, dy, dz);
      const need = lerp(0.094, 0.086, c) * fill + layer;
      if (d < 1e-5) continue;
      // In front, cloth over a raised thigh goes across the top of it.
      const l = Math.hypot(ax, ay, az);
      const forward = smooth(0.35, 0.70, az / l) * smooth(0, 0.30, cs);
      const band = 0.032 * lap * together;
      if (forward === 0 && d >= need) continue;
      if (d >= need + band) continue;
      const fade = smooth(0.14, 0.03, height) * smooth(1.05, 0.72, u);
      const adx = Math.abs(dx);
      const rCut = need + (band > 0 ? 0.014 : 0);
      if (forward > 0 && adx < rCut) {
        const ny = 1 - (ay * ay) / (l * l);
        const nz = (-ay * az) / (l * l);
        const nl = Math.hypot(ny, nz);
        const h = (dy * ny + dz * nz) / nl;
        const x0 = 0.88 * need;
        const topH = band > 0 && adx > x0
          ? Math.sqrt(need * need - x0 * x0) * smooth(rCut, x0, adx)
          : Math.sqrt(Math.max(0, need * need - adx * adx));
        const hClamp = Math.max(h, -topH);
        const wIn = band > 0 ? smooth(need + band, need, d) : 1;
        const rise = (topH - hClamp) * forward * fade * wIn;
        if (rise > 0) {
          p.y += (rise * ny) / nl;
          p.z += (rise * nz) / nl;
          if (forward === 1) continue;
        }
      }
      if (d >= need) continue;
      // Only outward: cloth on the far side of the other leg stays where it is.
      if (dx * (p.x - cx) + dy * (p.y - cy) + dz * (p.z - cz) <= 0) continue;
      const k = (need / d - 1) * fade * (1 - forward);
      p.x += dx * k;
      p.y += dy * k;
      p.z += dz * k;
    }
  }

  /** Point at distance `r` toward an angle on the prepared section, in the space of `figure.body`. */
  function place(r, sn, cs, out, layer = 0, inner = false) {
    if (legged) {
      const a = level * 9;
      const f = r * sn;
      const g = r * cs;
      cx = mix(a);
      cy = mix(a + 1);
      cz = mix(a + 2);
      p.set(cx + f * mix(a + 3) + g * mix(a + 6), cy + f * mix(a + 4) + g * mix(a + 7), cz + f * mix(a + 5) + g * mix(a + 8));
    } else {
      cx = 0;
      cy = height;
      cz = 0;
      p.set(r * sn, height, r * cs);
    }
    if (height < 0.14) clearLegs(layer + 0.003, cs);
    // Seated, the cloth is pressed between body and seat and cannot hang below it.
    // Disjoint outer/inner seat floors (>0.5 mm apart across all rows & heights) plus a monotonic
    // row slope (>6x the manifold weld quantum) prevent both same-wall and outer/inner welds.
    if (lap > 0 && height < 0.05) {
      const floor = -SEAT_DROP - (1 - lap) + (height + 0.60) * 0.0025 + (inner ? 0.0024 : 0);
      if (p.y < floor) p.y = floor;
    }
    if (wl === 0) return out.copy(p.applyMatrix4(toHips));
    q.copy(p).applyMatrix4(toLumbar);
    w.set(p.x, p.y - rise, p.z).applyMatrix4(toThoracic);
    return out.copy(p.applyMatrix4(toHips)).lerp(q, wl).lerp(w, wt);
  }

  return { refresh, section, radius, place };
}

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

  const bounds = {
    sx: 0, sy: 0, sz: 0, fx: 0, fy: 0, fz: 0, tx: 0, ty: 0, tz: 0, ex: 0, ey: 0, ez: 0,
    minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0,
    maxThighR: 0, maxShinR: 0, maxKneeR: 0, effMaxR: 0, sag: 0, kneeBump: 0,
  };

  let other = null;
  let touchReady = false;
  let canTouch = false;
  let bezierReady = false;
  let ringTouch = false;
  let lastPressed = false;
  let lastSn = 0, lastCs = 0, lastOuterLen = 0, lastPressFrac = 0;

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

  /** Branch-free normalized distance from `(px, py, pz)` to this leg's curved middle line (1 on surface). */
  function nearness(px, py, pz) {
    const u = clamp((px - sx) * d1x + (py - sy) * d1y + (pz - sz) * d1z, 0, seg1);
    let dx = px - (sx + u * d1x), dy = py - (sy + u * d1y), dz = pz - (sz + u * d1z);
    let best = Math.sqrt(dx * dx + dy * dy + dz * dz) / widthAt(u * invL1);
    const vRaw = (px - jx) * d2x + (py - jy) * d2y + (pz - jz) * d2z;
    const v = clamp(vRaw, round, vEnd);
    dx = px - (jx + v * d2x); dy = py - (jy + v * d2y); dz = pz - (jz + v * d2z);
    const d2Sq = dx * dx + dy * dy + dz * dz;
    const r2 = widthAt(1 + v * invL2);
    const lim2 = best * r2;
    if (d2Sq < lim2 * lim2) {
      const s2 = vRaw > vEnd
        ? Math.sqrt(Math.max(0, d2Sq - (vRaw - vEnd) ** 2) / (r2 * r2) + ((vRaw - vEnd) / 0.008) ** 2)
        : Math.sqrt(d2Sq) / r2;
      if (s2 < best) best = s2;
    }
    const kdx = px - jx, kdy = py - jy, kdz = pz - jz;
    const limK = round + best * (maxKneeR + kneeBump);
    if (kdx * kdx + kdy * kdy + kdz * kdz < limK * limK) {
      const q = kneeClosestQ(px, py, pz);
      dx = px - (fx + q * (bx1 + q * bx2)); dy = py - (fy + q * (by1 + q * by2)); dz = pz - (fz + q * (bz1 + q * bz2));
      const t = l1 - round + 2 * round * q;
      const sq = Math.sin(PI * q);
      const r = widthAt(t <= l1 ? t * invL1 : 1 + (t - l1) * invL2) + kneeBump * sq * sq;
      const dKSq = dx * dx + dy * dy + dz * dz;
      if (dKSq < (best * r) * (best * r)) best = Math.sqrt(dKSq) / r;
    }
    return best;
  }

  /** Minimum signed clearance `||p - C(t)|| - R(t)` from `(px, py, pz)` to this leg's surface (ring reject). */
  function minGap(px, py, pz) {
    const u = clamp((px - sx) * d1x + (py - sy) * d1y + (pz - sz) * d1z, 0, seg1);
    let dx = px - (sx + u * d1x), dy = py - (sy + u * d1y), dz = pz - (sz + u * d1z);
    let best = Math.sqrt(dx * dx + dy * dy + dz * dz) - widthAt(u * invL1);
    const vRaw = (px - jx) * d2x + (py - jy) * d2y + (pz - jz) * d2z;
    const v = clamp(vRaw, round, vEnd);
    dx = px - (jx + v * d2x); dy = py - (jy + v * d2y); dz = pz - (jz + v * d2z);
    const d2Sq = dx * dx + dy * dy + dz * dz;
    const r2 = widthAt(1 + v * invL2);
    const lim2 = best + r2;
    if (lim2 <= 0 || d2Sq < lim2 * lim2) {
      let g2;
      if (vRaw > vEnd) {
        const past = vRaw - vEnd;
        const radOut = Math.max(0, Math.sqrt(Math.max(0, d2Sq - past * past)) - r2);
        g2 = Math.sqrt(radOut * radOut + past * past);
      } else g2 = Math.sqrt(d2Sq) - r2;
      if (g2 < best) best = g2;
    }
    const kdx = px - jx, kdy = py - jy, kdz = pz - jz;
    const limK = round + maxKneeR + kneeBump + Math.max(0, best);
    if (kdx * kdx + kdy * kdy + kdz * kdz < limK * limK) {
      const q = kneeClosestQ(px, py, pz);
      dx = px - (fx + q * (bx1 + q * bx2)); dy = py - (fy + q * (by1 + q * by2)); dz = pz - (fz + q * (bz1 + q * bz2));
      const t = l1 - round + 2 * round * q;
      const sq = Math.sin(PI * q);
      const gk = Math.sqrt(dx * dx + dy * dy + dz * dz) - (widthAt(t <= l1 ? t * invL1 : 1 + (t - l1) * invL2) + kneeBump * sq * sq);
      if (gk < best) best = gk;
    }
    return best;
  }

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
    ringTouch = false;
    lastPressed = false;
  }

  function section(y) {
    const t = -y;
    const share = t <= l1 ? Math.max(0, t / l1) : 1 + Math.min(1, (t - l1) / l2);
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

  function checkRingTouch() {
    lastPressed = false;
    const creasePad = near > 0 ? 0.025 * folded : 0;
    ringTouch = other.minGap(c.x, c.y, c.z) < r0 + 0.0005 + creasePad;
    return ringTouch;
  }

  function placeTouch(r, sn, cs, out, offset = 0) {
    if (offset < 0 && lastPressed && lastSn === sn && lastCs === cs) {
      const nextLen = Math.max(lastOuterLen - WALL, 0.4 * lastOuterLen);
      out.copy(c).addScaledVector(lastOuter, lastOuterLen > 1e-6 ? nextLen / lastOuterLen : 0);
      const room = half * w.subVectors(out, arm.joint.position).dot(crease) - (CREASE + 0.001);
      return room < 0 ? out.addScaledVector(crease, -half * room) : out;
    }
    w.copy(x).multiplyScalar(r * sn).addScaledVector(z, r * cs);
    out.copy(c).add(w);
    const room = half * w.subVectors(out, arm.joint.position).dot(crease) - (offset < 0 ? CREASE + 0.001 : CREASE);
    if (room < 0) out.addScaledVector(crease, -half * room);
    if (offset < 0) return out;
    const wx = out.x - c.x, wy = out.y - c.y, wz = out.z - c.z;
    const ownLen = Math.sqrt(wx * wx + wy * wy + wz * wz);
    // 0.0004 = 2 * 0.2 mm: equal normalized shares leave 0.2 mm air on each leg (0.4 mm total).
    if (other.nearness(out.x, out.y, out.z) * r0 >= ownLen + 0.0004) {
      lastPressed = false; lastPressFrac = 0; return out;
    }
    let lo = 0, hi = 1;
    for (let i = 0; i < 12; i++) {
      const k = 0.5 * (lo + hi);
      if (other.nearness(c.x + k * wx, c.y + k * wy, c.z + k * wz) * r0 < k * ownLen + 0.0004) hi = k;
      else lo = k;
    }
    out.set(c.x + lo * wx, c.y + lo * wy, c.z + lo * wz);
    lastPressed = true; lastPressFrac = 1 - lo; lastSn = sn; lastCs = cs;
    lastOuter.set(lo * wx, lo * wy, lo * wz); lastOuterLen = lo * ownLen;
    return out;
  }

  function setTouch(val) { canTouch = val; touchReady = true; }
  function prepareTouch() {
    if (!other) return false;
    if (!touchReady) {
      canTouch = checkCanTouch();
      touchReady = true;
      other.setTouch(canTouch);
    }
    return canTouch;
  }
  const lastPress = () => lastPressFrac;

  /** Places an outer+inner vertex at softened inward scale `lo = 1 - p` on the currently prepared `section()`. */
  function placeSoft(r, sn, cs, lo, outOuter, outInner) {
    w.copy(x).multiplyScalar(r * sn).addScaledVector(z, r * cs);
    outOuter.copy(c).add(w);
    const roomRaw = half * w.subVectors(outOuter, arm.joint.position).dot(crease) - CREASE;
    if (roomRaw < 0) outOuter.addScaledVector(crease, -half * roomRaw);
    const wx = outOuter.x - c.x, wy = outOuter.y - c.y, wz = outOuter.z - c.z;
    const ownLen = Math.sqrt(wx * wx + wy * wy + wz * wz);
    let kUse = lo;
    if (other.nearness(c.x + kUse * wx, c.y + kUse * wy, c.z + kUse * wz) * r0 < kUse * ownLen + 0.0004) {
      let a = lo, b = 1;
      for (let it = 0; it < 8; it++) {
        const m = 0.5 * (a + b);
        if (other.nearness(c.x + m * wx, c.y + m * wy, c.z + m * wz) * r0 < m * ownLen + 0.0004) a = m;
        else b = m;
      }
      if (b >= 1 - 1e-4) return false;
      kUse = b;
    }
    const outerLen = kUse * ownLen;
    outOuter.set(c.x + kUse * wx, c.y + kUse * wy, c.z + kUse * wz);
    const roomO = half * w.subVectors(outOuter, arm.joint.position).dot(crease) - CREASE;
    if (roomO < 0) outOuter.addScaledVector(crease, -half * roomO);
    const nextLen = Math.max(outerLen - WALL, 0.4 * outerLen);
    const ratio = ownLen > 1e-6 ? nextLen / ownLen : 0;
    outInner.set(c.x + ratio * wx, c.y + ratio * wy, c.z + ratio * wz);
    const roomI = half * w.subVectors(outInner, arm.joint.position).dot(crease) - (CREASE + 0.001);
    if (roomI < 0) outInner.addScaledVector(crease, -half * roomI);
    return true;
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
    refresh, section, radius, place, facing, recut, meet, nearness, minGap, bounds, ensureBezier,
    prepareTouch, setTouch, checkRingTouch, placeTouch, lastPress, placeSoft, length: () => l1 + l2,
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
  if (!ring) {
    for (let i = 0; i < rows; i++) {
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
  const vIn = new T.Vector3();
  const n = new T.Vector3();
  let softBuf = null;

  function copySeam(row) {
    const kEnd = row + columns;
    positions[3 * kEnd] = positions[3 * row];
    positions[3 * kEnd + 1] = positions[3 * row + 1];
    positions[3 * kEnd + 2] = positions[3 * row + 2];
    const iS = 3 * (row + count), iE = 3 * (kEnd + count);
    positions[iE] = positions[iS]; positions[iE + 1] = positions[iS + 1]; positions[iE + 2] = positions[iS + 2];
  }

  function drapeTouch() {
    if (!softBuf) {
      let capRow = rows;
      for (let i = 0; i <= rows; i++) { if (heights[i] > 0) { capRow = i - 1; break; } }
      softBuf = { capRow: Math.max(1, capRow), pHard: new Float32Array(count), pA: new Float32Array(count), pB: new Float32Array(count), prev: new Float32Array(positions.length) };
    }
    const { capRow, pHard, pA, pB } = softBuf;
    let anyPressed = false;
    for (let i = 0; i <= rows; i++) {
      const row = i * stride;
      surface.section(heights[i]);
      if (!surface.checkRingTouch()) {
        pHard.fill(0, row, row + stride);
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
        const pf = surface.lastPress();
        pHard[k] = pf;
        if (pf > 0) anyPressed = true;
        surface.placeTouch(Math.max(r - WALL, 0.4 * r), sines[k], cosines[k], v, offsets[k] - WALL).toArray(positions, 3 * (k + count));
      }
      pHard[row + columns] = pHard[row];
      copySeam(row);
    }
    if (!anyPressed) return;
    pA.set(pHard);
    let src = pA, dst = pB;
    const DECAY = 0.94, FLOOR = 0.056;
    for (let pass = 0; pass < 8; pass++) {
      for (let i = 0; i <= capRow; i++) {
        const row = i * stride, rowUp = (i < capRow ? i + 1 : i) * stride, rowDn = (i > 0 ? i - 1 : 0) * stride;
        for (let j = 0; j < columns; j++) {
          const k = row + j, ph = pHard[k];
          const jL = j === 0 ? columns - 1 : j - 1, jR = j === columns - 1 ? 0 : j + 1;
          const avg = (2 * (src[rowUp + j] + src[rowDn + j] + src[row + jL] + src[row + jR]) + src[rowUp + jL] + src[rowUp + jR] + src[rowDn + jL] + src[rowDn + jR]) * (1 / 12);
          const cand = DECAY * avg - FLOOR;
          dst[k] = cand > ph ? cand : ph;
        }
        dst[row + columns] = dst[row];
      }
      const tmp = src; src = dst; dst = tmp;
    }
    for (let i = 0; i <= capRow; i++) {
      const row = i * stride;
      let ringDirty = false;
      for (let j = 0; j < columns; j++) { if (src[row + j] > pHard[row + j] + 1e-4) { ringDirty = true; break; } }
      if (!ringDirty) continue;
      surface.section(heights[i]);
      for (let j = 0; j < columns; j++) {
        const k = row + j, p = src[k];
        if (p <= pHard[k] + 1e-4) continue;
        const r = surface.radius(sines[k], cosines[k]) + offsets[k];
        if (surface.placeSoft(r, sines[k], cosines[k], Math.max(0.25, 1 - p), v, vIn)) {
          v.toArray(positions, 3 * k);
          vIn.toArray(positions, 3 * (k + count));
        }
      }
      if (src[row] > pHard[row] + 1e-4) copySeam(row);
    }
  }

  function drape() {
    let changed = !geometry.attributes.normal;
    if (ring && surface.prepareTouch && surface.prepareTouch()) {
      const prev = softBuf?.prev;
      if (prev) prev.set(positions);
      drapeTouch();
      if (!prev) changed = true;
      for (let i = 0; i < positions.length && !changed; i++) changed = positions[i] !== prev[i];
    } else {
      for (let i = 0; i <= rows; i++) {
        surface.section(heights[i]);
        for (let j = 0; j <= columns; j++) {
          const k = i * stride + j;
          const r = surface.radius(sines[k], cosines[k]) + offsets[k];
          surface.place(r, sines[k], cosines[k], v, offsets[k], false);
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
          surface.place(Math.max(r - WALL, 0.4 * r), sines[k], cosines[k], v, offsets[k] - WALL, true);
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
        const s = wall * count + i * stride;
        const e = s + columns;
        v.set(N.getX(s) + N.getX(e), N.getY(s) + N.getY(e), N.getZ(s) + N.getZ(e)).normalize();
        N.setXYZ(s, v.x, v.y, v.z);
        N.setXYZ(e, v.x, v.y, v.z);
      }
    }
  }
  return { mesh, drape };
}

/**
 * Dresses a figure in continuous cloth and keeps it draped after every `figure.applyPose()`.
 *
 * @param {object} K - Atelier instance
 * @param {object} figure - Result of `createFigure()`
 * @param {object} spec
 * @param {object} spec.top - `{ material, hem = -0.10, flare = 0, buttons = null, lapels = null }`. `hem` is the length in rig
 *   units from the hip joints (negative is lower), `flare` the extra width per unit of length, `buttons` a
 *   material for a buttoned front edge, `lapels` a material for turned-back lapels.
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
  const { hem = GARMENT_CUTS.shirt.hem, flare = 0, buttons = null, lapels = null } = top;
  if (!(hem <= 0.05 && hem >= -0.60)) throw new RangeError(`dressFigure: hem ${hem} is outside -0.60..0.05`);
  const surface = createBodySurface(figure, flare);
  const shell = /\.(torsoLower|torsoUpper|lapel)$/;
  figure.root.traverse((o) => { if (o.isMesh && shell.test(o.name)) o.visible = false; });

  const parts = [];
  const add = (suffix, material, rows, columns, ring, cut) => parts.push(createClothPart(K, figure, surface, { name: `${figure.name}.${suffix}`, material, rows, columns, ring, cut }));
  // A buttoned front laps a few millimetres over itself along a narrow placket.
  const lap = (y, angle) => (buttons && y < 0.50 ? 0.0045 * (1 - smooth(0.085, 0.115, Math.abs(angle - 0.02))) : 0);
  add('garment', top.material, Math.ceil((COLLAR_Y - hem) / ROW), COLUMNS, true, (u, w) => {
    const angle = lerp(-PI, PI, w);
    const y = lerp(hem, COLLAR_Y, u);
    return [y, angle, lap(y, angle)];
  });
  // Sleeves and trouser legs in one piece, in place of the rig's separate joints and links.
  const tubes = [];
  const legTubes = [];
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
  if (buttons) {
    for (let y = lapels ? 0.29 : 0.43; y > hem + 0.10; y -= 0.105) {
      const stud = K.egg(figure.body, buttons, 0, 0, 0, 0.0095, 0.0095, 0.0045, 10);
      stud.name = `${figure.name}.button`;
      stud.userData.nxNoBake = true;
      studs.push({ stud, y });
    }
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
    add('apron', apron.material, Math.ceil((high - low) / ROW), 28, false, (u, w) => {
      const y = lerp(low, high, u);
      const angle = lerp(-1, 1, w) * half(y);
      return [y, angle, 0.0095 + frontLift(y, angle)];
    });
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
    surface.refresh();
    for (let i = 0; i < tubes.length; i++) tubes[i].refresh();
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
  const garments = { parts: parts.map((part) => part.mesh), drape, rest, recutLegs };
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
