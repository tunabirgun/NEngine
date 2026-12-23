/**
 * Shoes and boots built on a last.
 *
 * One description of the foot (outline, heel height, toe spring) carries the sole, the heel, the upper with its opening
 * and lining, and the details that make a kind: laces and eyestays, straps, elastic, toe caps, welts, foxing. Every part
 * is a closed surface in metres. A shoe stands on y = 0 with its heel at z = 0 and its toe towards +z.
 *
 *   createFootwear(K, parent, { kind: 'derby', color: '#5A3420', side: 'right', length: 0.29, x, y, z, yaw })
 *   createFootwearPair(K, parent, { kind: 'loafer', color: '#2B2322' })
 *   FOOTWEAR_KINDS   the kinds and their measures
 *
 * `wearFootwear()` in `nengine/characters` puts the same shoes on a figure.
 */

import * as T from '../core/three.js';
import { clamp, lerp, pi as PI } from '../core/math.js';
import { tagProp } from '../validation/spatial_tags.js';

const { sin, cos, hypot, max, min, sqrt } = Math;

/** Length of the last on which all measures below are taken; other sizes are scaled from it. */
export const LAST_LENGTH = 0.29;
const L = LAST_LENGTH;
/** Places round the shoe are counted in steps from the toe (0) over the outer side to the heel (36) and back. */
const ROUND = 72;
const ROWS = 15;
const SHAFT_ROWS = 14;

const ease = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const mix3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];
const apart = (a, b) => hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Smooth curve through [x, y] points. */
function curve(points) {
  const slope = (i) => {
    const a = points[max(0, i - 1)];
    const b = points[min(points.length - 1, i + 1)];
    return (b[1] - a[1]) / (b[0] - a[0]);
  };
  const slopes = points.map((_, i) => slope(i));
  return (x) => {
    let i = 1;
    while (i < points.length - 1 && x > points[i][0]) i++;
    const [b, c] = [points[i - 1], points[i]];
    const h = c[0] - b[0];
    const t = clamp((x - b[0]) / h, 0, 1);
    const [t2, t3] = [t * t, t * t * t];
    return b[1] * (2 * t3 - 3 * t2 + 1) + slopes[i - 1] * h * (t3 - 2 * t2 + t) + c[1] * (3 * t2 - 2 * t3) + slopes[i] * h * (t3 - t2);
  };
}

// Half widths of the last on the outer and the inner side, and how far its middle line swings out, as shares of the length
const OUTER = curve([[0, 0.100], [0.10, 0.106], [0.18, 0.112], [0.35, 0.102], [0.50, 0.122], [0.66, 0.166], [0.76, 0.168], [0.88, 0.156], [1, 0.138]]);
const INNER = curve([[0, 0.098], [0.10, 0.102], [0.18, 0.106], [0.35, 0.082], [0.50, 0.090], [0.66, 0.146], [0.76, 0.158], [0.88, 0.152], [1, 0.134]]);
const SWING = curve([[0, 0], [0.3, 0.004], [0.55, 0.022], [0.75, 0.022], [1, -0.012]]);

const LOW = Object.freeze({ heel: 0.026, spring: 0.010, sole: 0.006, welt: 0.004, toe: 1, width: 1, box: 0.032, throat: [0.50, 0.074], back: [0.030, 0.062], side: 0.050, open: 0.036, gloss: 0.34 });
const kind = (o) => Object.freeze({ ...LOW, ...o });

/**
 * Measures of each kind at `LAST_LENGTH`. `throat` and `back`: [place along the length, height] of the top line in front
 * and behind, `side` its height at the ankle, `box` the height of the toe; `toe` below 1 is pointed, above 1 square;
 * `shaft`: [height, half width, half depth]; `slim`: size of the heel's foot against its top.
 */
export const FOOTWEAR_KINDS = Object.freeze({
  oxford: kind({ laces: 5, cap: 0.80, toe: 0.92 }),
  derby: kind({ laces: 4, box: 0.035, sole: 0.008, welt: 0.006, throat: [0.52, 0.078] }),
  loafer: kind({ throat: [0.62, 0.060], side: 0.044, strap: 'penny', heel: 0.020 }),
  monk: kind({ strap: 'buckle', cap: 0.80, throat: [0.50, 0.080] }),
  workBoot: kind({ shaft: [0.150, 0.047, 0.056], laces: 8, cap: 0.78, box: 0.044, sole: 0.012, welt: 0.007, heel: 0.034, width: 1.06, toe: 1.15, gloss: 0.62, lug: true }),
  chelsea: kind({ shaft: [0.125, 0.043, 0.054], elastic: true, tab: true, box: 0.034, heel: 0.030 }),
  longBoot: kind({ shaft: [0.330, 0.046, 0.058], calf: 0.012, heel: 0.055, sole: 0.005, box: 0.029, toe: 0.86, width: 0.90, tab: true, zip: true }),
  pump: kind({ heel: 0.075, slim: 0.32, sole: 0.0035, welt: 0.001, toe: 0.66, width: 0.86, box: 0.024, throat: [0.70, 0.036], side: 0.030, back: [0.024, 0.052], open: 0.033, gloss: 0.24 }),
  strapShoe: kind({ heel: 0.045, slim: 0.62, sole: 0.0045, welt: 0.0015, toe: 0.90, width: 0.88, box: 0.027, throat: [0.66, 0.040], side: 0.034, instepStrap: true, gloss: 0.28 }),
  sneaker: kind({ heel: 0, sole: 0.026, welt: 0.004, spring: 0.012, box: 0.040, laces: 6, rubber: true, toe: 1.08, width: 1.04, throat: [0.52, 0.082], back: [0.026, 0.070], side: 0.056, gloss: 0.85 }),
  slipper: kind({ heel: 0.006, sole: 0.006, welt: 0.002, box: 0.036, throat: [0.60, 0.066], back: [0.036, 0.030], side: 0.034, open: 0.038, toe: 1.05, gloss: 0.8 }),
});

export function footwearKind(name) {
  const k = FOOTWEAR_KINDS[name];
  if (!k) throw new RangeError(`footwear: unknown kind '${name}'; known are ${Object.keys(FOOTWEAR_KINDS).join(', ')}`);
  return k;
}

// ── Surfaces ────────────────────────────────────────────────────────────────

/** Rings of equal length joined to a surface; `first` and `last` close the ends with a cap. */
function loft(rings, { first = false, last = false } = {}) {
  const n = rings[0].length;
  const points = rings.flat();
  const uvs = rings.flatMap((r, j) => r.map((_, i) => [i / n, j / (rings.length - 1)]));
  const faces = [];
  for (let j = 0; j + 1 < rings.length; j++) {
    for (let i = 0; i < n; i++) {
      const [a, b] = [j * n + i, j * n + ((i + 1) % n)];
      faces.push([a, b, b + n], [a, b + n, a + n]);
    }
  }
  const cap = (j, flip) => {
    const middle = points.length;
    points.push([0, 1, 2].map((q) => rings[j].reduce((s, p) => s + p[q], 0) / n));
    uvs.push([0.5, 0.5]);
    for (let i = 0; i < n; i++) {
      const [a, b] = [j * n + i, j * n + ((i + 1) % n)];
      faces.push(flip ? [middle, b, a] : [middle, a, b]);
    }
  };
  if (first) cap(0, true);
  if (last) cap(rings.length - 1, false);
  return { points, uvs, faces };
}

/** Round cord along a smooth line through `path`, closed at both ends. */
function cord(path, radius, sides = 6) {
  const line = new T.CatmullRomCurve3(path.map((p) => new T.Vector3(...p)), false, 'centripetal');
  const steps = max(4, (path.length - 1) * 4);
  const { normals, binormals } = line.computeFrenetFrames(steps, false);
  const rings = Array.from({ length: steps + 1 }, (_, j) => {
    const p = line.getPointAt(j / steps);
    return Array.from({ length: sides }, (_unused, i) => {
      const a = (2 * PI * i) / sides;
      return ['x', 'y', 'z'].map((q) => p[q] + radius * (cos(a) * normals[j][q] + sin(a) * binormals[j][q]));
    });
  });
  return loft(rings, { first: true, last: true });
}

function ball(centre, radius) {
  const rings = [0.35, 0.8, 1.2, 1.57, 1.94, 2.34, 2.79].map((v) => Array.from({ length: 10 }, (_, i) => {
    const a = (2 * PI * i) / 10;
    return [centre[0] + radius * sin(v) * cos(a), centre[1] + radius * cos(v), centre[2] + radius * sin(v) * sin(a)];
  }));
  return loft(rings, { first: true, last: true });
}

/** Two equal sheets of points, `outside` and `inside`, closed along their edges. */
function plate(outside, inside) {
  const [rows, columns] = [outside.length, outside[0].length];
  const points = [...outside.flat(), ...inside.flat()];
  const uvs = points.map((_, i) => [(i % columns) / columns, floorDiv(i % (rows * columns), columns) / rows]);
  const faces = [];
  const half = rows * columns;
  const quad = (a, b, c, d) => faces.push([a, b, c], [a, c, d]);
  for (let j = 0; j + 1 < rows; j++) {
    for (let i = 0; i + 1 < columns; i++) {
      const a = j * columns + i;
      quad(a, a + 1, a + columns + 1, a + columns);
      quad(half + a, half + a + columns, half + a + columns + 1, half + a + 1);
    }
    const [left, right] = [j * columns, j * columns + columns - 1];
    quad(left, left + columns, half + left + columns, half + left);
    quad(right, half + right, half + right + columns, right + columns);
  }
  for (let i = 0; i + 1 < columns; i++) {
    const top = half - columns + i;
    quad(i, half + i, half + i + 1, i + 1);
    quad(top, top + 1, half + top + 1, half + top);
  }
  return { points, uvs, faces };
}
const floorDiv = (a, b) => Math.floor(a / b);

/** Collects surfaces by material and turns each collection into one geometry that knows its closed shells. */
function createCollector(scale, mirrored) {
  const roles = new Map();
  const add = (role, { points, uvs, faces }) => {
    if (!roles.has(role)) roles.set(role, { positions: [], uvs: [], index: [], shells: [] });
    const r = roles.get(role);
    const base = r.positions.length / 3;
    let volume = 0;
    for (const [a, b, c] of faces) {
      const [p, q, s] = [points[a], points[b], points[c]];
      volume += p[0] * (q[1] * s[2] - q[2] * s[1]) + p[1] * (q[2] * s[0] - q[0] * s[2]) + p[2] * (q[0] * s[1] - q[1] * s[0]);
    }
    const turn = volume < 0 !== mirrored;
    for (const p of points) r.positions.push((mirrored ? -p[0] : p[0]) * scale, p[1] * scale, p[2] * scale);
    for (const u of uvs) r.uvs.push(...u);
    r.shells.push({ start: r.index.length, count: faces.length * 3, solid: true, open: null });
    for (const [a, b, c] of faces) r.index.push(base + a, base + (turn ? c : b), base + (turn ? b : c));
  };
  const finish = () => Object.fromEntries([...roles].map(([role, r]) => {
    const g = new T.BufferGeometry();
    g.setAttribute('position', new T.Float32BufferAttribute(r.positions, 3));
    g.setAttribute('uv', new T.Float32BufferAttribute(r.uvs, 2));
    g.setIndex(r.index);
    g.computeVertexNormals();
    g.userData.nxShells = r.shells;
    return [role, g];
  }));
  return { add, finish };
}

// ── The last and the upper ──────────────────────────────────────────────────

function createLast(k) {
  /** Outline of the sole at step `i`; round ends close like an ellipse. */
  const outline = (i) => {
    const t = (((i % ROUND) + ROUND) % ROUND) / ROUND;
    const outer = t < 0.5;
    const z = 0.5 + 0.5 * cos((outer ? t * 2 : 2 - t * 2) * PI);
    const tip = z > 0.70 ? sqrt(max(0, 1 - ((z - 0.70) / 0.30) ** (1.1 + 1.2 * k.toe))) : 1;
    const tail = z < 0.16 ? sqrt(max(0, 1 - ((0.16 - z) / 0.16) ** 2.2)) : 1;
    const point = lerp(1, min(1.08, 0.50 + 0.50 * k.toe), ease(0.66, 0.97, z));
    const w = (outer ? OUTER : INNER)(z) * tip * tail * point * k.width;
    return [(SWING(z) + (outer ? w : -w)) * L, z * L];
  };
  /** Height of the foot's underside: heel seat, arch, ball on the ground, toe lifted. */
  const under = (z) => {
    const q = clamp(z / L, 0, 1);
    return k.sole + k.heel * (1 - ease(0.20, 0.64, q)) + k.spring * ease(0.74, 1.02, q) ** 1.4;
  };
  return { outline, under, centre: (z) => SWING(z / L) * L };
}

/** The upper as a function of the step round the shoe and of the height `v`, 0 at the sole and 1 at the top line. */
function createUpper(k, { outline, under, centre }) {
  const [front, frontY] = [k.throat[0] * L, k.throat[1]];
  const [rear, rearY] = [k.back[0] * L, k.back[1]];
  const top = (i) => {
    const a = (2 * PI * i) / ROUND;
    const c = cos(a);
    const z = (front + rear) / 2 + ((front - rear) / 2) * c;
    const y = under(z) + lerp(lerp(k.side, frontY, ease(-0.1, 1, c)), rearY, ease(0.1, 1, -c));
    return [centre(z) + k.open * k.width * sin(a) * (1 - 0.18 * ease(-0.1, 1, c)), y, z];
  };
  const point = (i, v) => {
    const [x, z] = outline(i);
    const a = (2 * PI * i) / ROUND;
    const [ox, oz] = [sin(a), cos(a)];
    const [ahead, behind] = [ease(0.15, 0.95, oz), ease(0.2, 1, -oz)];
    const from = [x, under(z), z];
    const to = top(i);
    const low = [x + 0.003 * ox, from[1] + lerp(0.030, k.box * 1.02, ahead), z + 0.004 * oz];
    const high = [
      lerp(to[0] + 0.004 * ox, to[0] * 0.9 + 0.1 * centre(to[2]), ahead),
      to[1] - lerp(0.36 * (to[1] - from[1]), 0.012, ahead) + behind * 0.004,
      to[2] + ahead * (L - to[2]) * 0.46 - behind * 0.004,
    ];
    const u = 1 - v;
    return [0, 1, 2].map((q) => u ** 3 * from[q] + 3 * u * u * v * low[q] + 3 * u * v * v * high[q] + v ** 3 * to[q]);
  };
  return { top, point, middle: ((front + rear) / 2) };
}

/** Wall of a boot above the top line; `t` runs from 0 there to 1 at the edge. */
function createShaft(k, last, upper, base) {
  const [height, a, b] = k.shaft;
  const middle = upper.middle - 0.010;
  return (i, t) => {
    const q = (2 * PI * i) / ROUND;
    const w = 1 + ((k.calf ?? 0) / a) * sin(PI * min(1, t * 0.9)) - (t < 0.39 ? 0.09 * sin(PI * min(1, t * 2.6)) : 0);
    const from = upper.top(i);
    const s = ease(0, 0.42, t);
    return [
      lerp(from[0], last.centre(middle) + a * w * sin(q), s),
      lerp(from[1] + height * t * 0.9, base + height * t, s),
      lerp(from[2], middle + b * w * cos(q) + 0.006 * t, s),
    ];
  };
}

// ── One shoe ────────────────────────────────────────────────────────────────

/**
 * Geometry of one shoe by material: `{ parts: { leather, sole, ... }, height, measures }`.
 *
 * @param {object} o
 * @param {string} o.kind - One of `FOOTWEAR_KINDS`
 * @param {'left' | 'right'} [o.side]
 * @param {number} [o.length] - Length of the last in metres
 * @param {object} [o.measures] - Changes to the measures of the kind, at `LAST_LENGTH`
 * @param {number} [o.segments] - Points round the shoe; 72 for close views, 36 for a shelf in the distance
 * @param {object} [o.foot] - `{ ankle: [x, y, z], half: [x, z], rise }` at `LAST_LENGTH`: a foot in place of the lining, drawn in to the ankle
 */
export function footwearGeometry({ kind: name, side = 'right', length = L, measures = null, segments = ROUND, foot = null }) {
  if (side !== 'left' && side !== 'right') throw new RangeError(`footwear: side '${side}' is neither left nor right`);
  if (!(length > 0.08 && length < 0.40)) throw new RangeError(`footwear: length ${length} m is outside 0.08..0.40`);
  if (!(segments >= 24 && segments % 4 === 0)) throw new RangeError('footwear: segments must be a multiple of 4 from 24 on');
  const k = measures ? { ...footwearKind(name), ...measures } : footwearKind(name);
  const last = createLast(k);
  const { outline, under, centre } = last;
  const upper = createUpper(k, last);
  // Somebody who looks towards +z has the right foot at -x
  const { add, finish } = createCollector(length / L, side === 'right');
  const round = Array.from({ length: segments }, (_, j) => (j * ROUND) / segments);
  const ring = (at) => round.map(at);

  /** The ring drawn together onto the middle line of the shoe: both sides meet there, and the surface keeps its curve. */
  const spine = (line) => line.map((p, n) => {
    const mate = line[(segments - n) % segments];
    const z = (p[2] + mate[2]) / 2;
    return [centre(z), (p[1] + mate[1]) / 2, z];
  });

  // Outside of the upper, and the shaft above it
  const rings = Array.from({ length: ROWS + 1 }, (_, j) => ring((i) => upper.point(i, j / ROWS)));
  let rim = ring(upper.top);
  let wall = null;
  if (k.shaft) {
    wall = createShaft(k, last, upper, rim.reduce((s, p) => s + p[1], 0) / segments);
    for (let j = 1; j <= SHAFT_ROWS; j++) rings.push(ring((i) => wall(i, j / SHAFT_ROWS)));
    rim = rings.at(-1);
  }
  const inward = (p, d, dy = 0) => {
    const [dx, dz] = [p[0] - centre(upper.middle), p[2] - upper.middle];
    const r = hypot(dx, dz) || 1;
    return [p[0] - (dx / r) * d, p[1] + dy, p[2] - (dz / r) * d];
  };
  // A thin shell that is open below, where the sole closes it
  add('leather', loft([...rings, rim.map((p) => inward(p, 0.0010, 0.0011)), rim.map((p) => inward(p, 0.0026, 0.0004)), ...rings.slice(1, -1).reverse().map((r) => r.map((p) => inward(p, 0.0009))), rings[0]]));

  if (foot) addFoot();
  else addLining();

  function addLining() {
    // The waist of a shoe is narrower than its opening, so a point below the opening is held inside the wall beside it
    const sides = [1, -1].map((sign) => Array.from({ length: 21 }, (_, v) => Array.from({ length: 37 }, (_unused, i) => upper.point(sign * i, v / 20))));
    const within = (p, d) => {
      const [x, y, z] = p;
      let [before, limit] = [null, null];
      for (const line of sides[x >= centre(z) ? 0 : 1]) {
        let n = 1;
        while (n < 36 && line[n][2] > z) n++;
        const [a, b] = [line[n - 1], line[n]];
        const here = mix3(a, b, clamp((z - a[2]) / (b[2] - a[2] || 1), 0, 1));
        if (here[1] >= y) {
          limit = before ? lerp(before[0], here[0], clamp((y - before[1]) / (here[1] - before[1] || 1), 0, 1)) : here[0];
          break;
        }
        before = here;
      }
      if (limit === null) return p;
      const half = max(0, Math.abs(limit - centre(z)) - d);
      return [centre(z) + clamp(x - centre(z), -half, half), y, z];
    };
    // Where the wall meets the insole; further down there is no lining
    const seam = round.map((i) => {
      let [low, high] = [0, 1];
      for (let n = 0; n < 20; n++) {
        const v = (low + high) / 2;
        const p = upper.point(i, v);
        if (p[1] < under(p[2]) + 0.007) low = v;
        else high = v;
      }
      return upper.point(i, high);
    });
    // The inner wall runs a little inside the outer one behind the instep, and straight down below it
    const deep = (d, lift) => {
      const list = [];
      for (let j = rings.length - 2; j >= 2; j--) {
        list.push(rim.map((p, n) => {
          const i = round[n];
          const outer = rings[j][n][1] > seam[n][1] ? rings[j][n] : seam[n];
          const w = wall && j > ROWS ? 1 : 1 - ease(0.15, 0.75, cos((2 * PI * i) / ROUND));
          const low = upper.top(i);
          const q = inward(outer, d);
          const y = max(under(low[2]) + 0.007, min(low[1], outer[1]));
          const at = [
            lerp(centre(low[2]) + (low[0] - centre(low[2])) * (0.97 - d * 25), q[0], w),
            lerp(y + lift, max(under(q[2]) + 0.007, q[1]) + lift, w),
            lerp(low[2] - d * 1.6, q[2], w),
          ];
          return wall && j > ROWS ? at : within(at, d * 0.6);
        }));
      }
      // Both sides meet on the middle line, which ends a little before the heel
      const lowest = list.at(-1);
      const rear = min(...lowest.map((p) => p[2]));
      for (const s of [0.6, 0.25, 0]) {
        list.push(lowest.map((p, n) => {
          const mean = (p[2] + lowest[(segments - n) % segments][2]) / 2;
          const z = lerp(mean + 0.016 * (1 - ease(rear, rear + 0.04, mean)), p[2], s);
          return [centre(z) + (p[0] - centre(p[2])) * s, s ? min(p[1], under(z) + 0.0075 + lift) : under(z) + 0.0075 + lift, z];
        }));
      }
      return list;
    };
    add('lining', loft([...deep(0.0038, 0.0004).reverse(), rim.map((p) => inward(p, 0.0038, -0.0024)), rim.map((p) => inward(p, 0.0046, -0.0024)), ...deep(0.0047, 0.0012)]));
  }

  /** Skin of the foot between the top line (`t` = 0) and the ankle (`t` = 1). */
  function instep(i, t) {
    const a = (2 * PI * i) / ROUND;
    const { ankle, half } = foot;
    const q = mix3(inward(upper.top(i), 0.0030), [ankle[0] + half[0] * sin(a), ankle[1], ankle[2] + half[1] * cos(a)], t);
    q[1] += 0.006 * sin(PI * t) * ease(0, 1, cos(a)); // a little rounded in front
    return q;
  }

  function addFoot() {
    // From inside the shoe over the instep to the ankle, and a little up the leg
    const { rise } = foot;
    const line = ring((i) => instep(i, 0));
    const joint = ring((i) => instep(i, 1));
    const between = [0, 0.2, 0.4, 0.6, 0.8, 1].map((t) => round.map((i) => instep(i, t)));
    const inside = line.map((p) => [centre(p[2]) + (p[0] - centre(p[2])) * 0.94, max(under(p[2]) + 0.004, p[1] - 0.012), p[2]]);
    add('sock', loft([inside, ...between, joint.map((p) => [p[0], p[1] + rise, p[2]])], { first: true, last: true }));
  }

  // Sole: the outline a little wider than the upper, following heel, arch and toe
  const brim = (d, dy) => ring((i) => {
    const [x, z] = outline(i);
    const [ax, az] = outline(i - 1);
    const [bx, bz] = outline(i + 1);
    let [nx, nz] = [bz - az, ax - bx];
    const r = (hypot(nx, nz) || 1) * (nx * x + nz * (z - L / 2) > 0 ? 1 : -1);
    [nx, nz] = [nx / r, nz / r];
    return [x + nx * d, max(0, under(z) + dy), z + nz * d];
  });
  const edge = k.welt;
  const slab = (role, lines) => add(role, loft([spine(lines[0]), ...lines, spine(lines.at(-1))]));
  slab(k.rubber ? 'rubber' : 'sole', [brim(edge - 0.001, -k.sole), brim(edge, -k.sole * 0.75), brim(edge, -k.sole * 0.2), brim(edge - 0.0008, 0.0012), brim(-0.004, 0.0014)]);
  if (k.welt > 0.0035) slab(k.rubber ? 'rubber' : 'edge', [brim(edge - 0.0016, 0.0008), brim(edge - 0.0010, 0.0022), brim(edge * 0.35, 0.0026), brim(edge * 0.35, 0.0008)]);

  if (k.heel > 0.004) {
    // Round behind, straight across in front
    const slim = k.slim ?? 1;
    const back = round.map(outline).filter(([, z]) => z <= 0.235 * L);
    const [from, to] = [back.at(-1), back[0]];
    const plan = [...back, ...[1, 2, 3, 4, 5].map((q) => [lerp(from[0], to[0], q / 6), lerp(from[1], to[1], q / 6)])];
    const level = (s, y) => plan.map(([x, z]) => [x * s, y(z), lerp(0.016 * L, z, s)]);
    const seat = (z) => under(z) - k.sole + 0.0006;
    add(slim < 1 ? 'leather' : 'edge', loft([
      level(slim * 0.98, () => 0), level(slim, () => 0.004), level(slim < 1 ? lerp(slim, 1, 0.12) : 1, (z) => max(0.004, seat(z) * 0.45)),
      level(slim < 1 ? lerp(slim, 1, 0.45) : 1, (z) => max(0.0042, seat(z) * 0.80)), level(1, (z) => max(0.0044, seat(z)))], { first: true, last: true }));
  }

  // ── Seams, laces and straps on the upper ──
  /** Point `d` above the upper. */
  const on = (i, v, d = 0.0008) => {
    const p = upper.point(i, v);
    const q = upper.point(i + 0.5, v);
    const r = upper.point(i, v > 0.97 ? v - 0.02 : v + 0.02);
    const [a, b] = [q.map((c, j) => c - p[j]), r.map((c, j) => c - p[j])];
    const n = [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
    const z = min(p[2], 0.8 * L);
    const outwards = n[0] * (p[0] - centre(z)) + n[1] * (p[1] - under(z) - 0.012) + n[2] * (p[2] - z) > 0 ? 1 : -1;
    const l = hypot(...n) || 1;
    return p.map((c, j) => c + ((outwards * n[j]) / l) * d);
  };
  /** Line over the upper at a share of the length, from one sole edge to the other. */
  const across = (share, d = 0.0006, steps = 12) => {
    const goal = share * L;
    const bisect = (above, low, high) => {
      let [a, b] = [low, high];
      for (let n = 0; n < 22; n++) {
        const m = (a + b) / 2;
        if (above(m)) a = m;
        else b = m;
      }
      return a;
    };
    const alongSide = (sign) => {
      const reaches = (v) => upper.point(0, v)[2] >= goal;
      const end = reaches(1) ? 1 : bisect(reaches, 0, 1);
      const list = [];
      for (let j = 0; j <= steps; j++) {
        const v = lerp(0.03, end, sin(((j / steps) * PI) / 2));
        if (reaches(v)) list.push(on(sign * bisect((i) => upper.point(sign * i, v)[2] > goal, 0, ROUND / 2), v, d));
      }
      return list;
    };
    const [a, b] = [alongSide(1), alongSide(-1).reverse()];
    return apart(a.at(-1), b[0]) < 0.002 ? [...a, ...b.slice(1)] : [...a, ...b];
  };
  /** Strip of leather over the instep. */
  const band = (share, width, lift) => {
    const lines = [across(share, -0.0006), across(share, lift), across(share + width / L, lift), across(share + width / L, -0.0006)];
    const n = min(...lines.map((l) => l.length));
    add('leather', loft(Array.from({ length: n }, (_, i) => lines.map((l) => l[i])), { first: true, last: true }));
  };

  if (k.cap) add('seam', cord(across(k.cap), 0.0011));
  if (k.rubber) {
    add('rubber', cord(across(0.86), 0.0016));
    for (const q of [1, -1]) add('trim', cord(Array.from({ length: 7 }, (_, j) => on(q * (20 + j), 0.25 + 0.09 * j)), 0.0028));
  }
  if (k.laces) {
    const eyelet = (j, q) => {
      const s = j / (k.laces - 1);
      if (!wall) return on(q * (3 + s * 1.5), lerp(0.60, 0.95, s), 0.0014);
      const v = lerp(10, ROWS + SHAFT_ROWS - 2, s);
      const p = v <= ROWS ? upper.point(q * 5, v / ROWS) : wall(q * 5, (v - ROWS) / SHAFT_ROWS);
      return [p[0] + 0.0006 * q, p[1], p[2] + 0.0018];
    };
    const over = (a, b, up, out) => [a, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 + up, (a[2] + b[2]) / 2 + out], b];
    for (let j = 0; j < k.laces; j++) {
      add('lace', cord(over(eyelet(j, 1), eyelet(j, -1), 0.0030, 0.0024), 0.0016));
      if (j + 1 < k.laces) add('lace', cord(over(eyelet(j, 1), eyelet(j + 1, -1), 0.0026, 0.0022), 0.0014));
    }
    for (const q of [1, -1]) {
      add('seam', cord(Array.from({ length: k.laces }, (_, j) => {
        const p = eyelet(j, q);
        return [p[0] + 0.0055 * q, p[1] - 0.0024, p[2] - (wall ? 0.0020 : 0)];
      }), 0.0010));
    }
    // Bow: two loops and two ends that fall to the sides; under trousers it is tucked in
    const [, knot] = over(eyelet(k.laces - 1, 1), eyelet(k.laces - 1, -1), 0.005, 0.003);
    const from = (x, y, z) => [knot[0] + x, knot[1] + y, knot[2] + z];
    for (const q of k.bow === false ? [] : [1, -1]) {
      add('lace', cord([knot, from(0.014 * q, 0.006, 0.004), from(0.026 * q, -0.006, 0.007), from(0.014 * q, -0.003, 0.009), from(0.001 * q, 0, 0.001)], 0.0014));
      add('lace', cord([knot, from(0.012 * q, 0.001, 0.010), from(0.024 * q, -0.015, 0.014)], 0.0014));
    }
  }
  if (k.strap === 'penny') {
    band(0.625, 0.020, 0.0024);
    add('seam', cord(Array.from({ length: 25 }, (_, j) => on((j / 12 - 1) * 10, lerp(0.52, 0.68, (j / 12 - 1) ** 2), 0.0004)), 0.0013));
  }
  if (k.strap === 'buckle') {
    band(0.515, 0.021, 0.0032);
    // A square buckle that lies flat on the strap, on the outer side
    const [a, b] = [across(0.515, 0.0044), across(0.515 + 0.021 / L, 0.0044)];
    const [i, j] = [floorDiv(a.length, 5), floorDiv(a.length * 8, 25)];
    const beyond = (p, q) => p.map((c, n) => c + (c - q[n]) * 0.12);
    const corners = [beyond(a[i], b[i]), beyond(a[j], b[j]), beyond(b[j], a[j]), beyond(b[i], a[i])];
    corners.forEach((p, n) => add('metal', cord([p, mix3(p, corners[(n + 1) % 4], 0.5), corners[(n + 1) % 4]], 0.0018)));
  }
  if (k.instepStrap) {
    const [a, b] = [upper.top(13), upper.top(-13)];
    const high = [(a[0] + b[0]) / 2, a[1] + 0.022, a[2] + 0.004];
    const arch = (p) => [lerp(p[0], high[0], 0.5), lerp(p[1], high[1], 0.78), p[2]];
    /** Point on a worn foot straight above the buttons, a little proud of the skin. */
    const onFoot = (i) => {
      let [from, to] = [0, 1];
      for (let n = 0; n < 20; n++) {
        const t = (from + to) / 2;
        if (instep(i, t)[2] > a[2]) from = t;
        else to = t;
      }
      const p = instep(i, from);
      return [p[0] * 1.03, p[1] + 0.0025, p[2] + 0.0015];
    };
    add('leather', cord(foot ? [a, onFoot(10), onFoot(6), onFoot(0), onFoot(-6), onFoot(-10), b] : [a, arch(a), high, arch(b), b], 0.0032));
    add('metal', ball([a[0] + 0.001, a[1] + 0.003, a[2]], 0.004));
  }
  if (k.elastic) {
    // Gusset on both sides, a little proud of the shaft and wider at the top
    for (const q of [1, -1]) {
      const sheet = (d) => Array.from({ length: 16 }, (_, j) => [-4, -2, 0, 2, 4].map((o) => {
        const s = j / 15;
        const v = lerp(12, ROWS + SHAFT_ROWS - 2, s);
        const i = q * 18 + o * (0.45 + 0.55 * s);
        const p = v <= ROWS ? upper.point(i, v / ROWS) : wall(i, (v - ROWS) / SHAFT_ROWS);
        return [p[0] + q * d, p[1], p[2]];
      }));
      add('elastic', plate(sheet(0.0026), sheet(-0.0010)));
    }
  }
  if (k.tab) {
    const p = wall(ROUND / 2, 1);
    add('seam', cord([[p[0], p[1] - 0.022, p[2] - 0.0012], [p[0], p[1] + 0.010, p[2] - 0.006], [p[0], p[1] + 0.004, p[2] + 0.004]], 0.0030));
  }
  if (k.zip) add('metal', cord(Array.from({ length: 14 }, (_, j) => { const p = wall(-20, 0.02 + (j / 13) * 0.90); return [p[0] - 0.0006, p[1], p[2]]; }), 0.0014));

  return { parts: finish(), height: (max(...rim.map((p) => p[1])) * length) / L, measures: k };
}

// ── Materials and props ─────────────────────────────────────────────────────

const stock = new WeakMap();

/** Leather, sole, laces and the rest for one colour; shared between shoes of the same colour. */
export function footwearMaterials(K, { kind: name = 'oxford', color = '#3A2318', trim = null } = {}) {
  const k = footwearKind(name);
  if (!stock.has(K)) stock.set(K, new Map());
  const known = stock.get(K);
  const key = `${name}/${color}/${trim}`;
  if (!known.has(key)) {
    const dark = `#${new T.Color(color).multiplyScalar(0.55).getHexString()}`;
    const mat = (hex, roughness, metalness = 0) => K.mat(hex, roughness, metalness, { name: 'footwear' });
    known.set(key, Object.freeze({
      leather: mat(color, k.gloss, 0.02), lining: mat('#6F5B43', 0.95), sole: mat('#7C5A3C', 0.8), edge: mat(k.lug ? '#241E1A' : '#2E211A', 0.7),
      rubber: mat('#D8D3C6', 0.85), seam: mat(dark, 0.7), lace: mat(trim ?? (k.rubber ? '#E6E1D5' : dark), 0.9), trim: mat(trim ?? '#7A2F2A', 0.7),
      elastic: mat('#211D1B', 0.95), metal: mat('#B09A62', 0.35, 0.6), sock: mat('#3A3734', 0.95),
    }));
  }
  return known.get(key);
}

/**
 * One shoe that stands on y = 0 of its parent.
 *
 * @param {object} K - Atelier instance
 * @param {object} parent
 * @param {object} [o] - `{ kind, color, trim, side, length, segments, measures, materials, x, y, z, yaw, name }`; `trim` colours laces and
 *   stripes, `materials` replaces the result of `footwearMaterials()`
 * @returns {object} Group with `userData.footwear`: `{ kind, side, length, height }`
 */
export function createFootwear(K, parent, { kind: name = 'oxford', color = '#3A2318', trim = null, side = 'right', length = L, segments = ROUND, measures = null, materials = null, x = 0, y = 0, z = 0, yaw = 0, name: label = `Footwear.${name}` } = {}) {
  const { parts, height } = footwearGeometry({ kind: name, side, length, measures, segments });
  const m = materials ?? footwearMaterials(K, { kind: name, color, trim });
  const g = K.anchor(parent, label, x, y, z);
  g.rotation.y = yaw;
  for (const [role, geometry] of Object.entries(parts)) K.solid(K.mesh(g, geometry, m[role])).name = `${label}.${role}`;
  g.userData.footwear = Object.freeze({ kind: name, side, length, height });
  tagProp(g, { id: label });
  return g;
}

/** Two shoes side by side: `gap` between their middle lines, one `step` ahead of the other, toes turned out by `turn`. */
export function createFootwearPair(K, parent, { x = 0, y = 0, z = 0, yaw = 0, gap = null, step = 0, turn = 0.05, name: label = 'FootwearPair', ...shoe } = {}) {
  const g = K.anchor(parent, label, x, y, z);
  g.rotation.y = yaw;
  const s = (shoe.length ?? L) / L;
  const half = ((gap ?? (footwearKind(shoe.kind ?? 'oxford').calf ? 0.142 : 0.116)) * s) / 2;
  createFootwear(K, g, { ...shoe, side: 'right', x: -half, z: step, yaw: -turn, name: `${label}.right` });
  createFootwear(K, g, { ...shoe, side: 'left', x: half, yaw: turn, name: `${label}.left` });
  return g;
}

export const FOOTWEAR_CATALOG = Object.freeze({ createFootwear, createFootwearPair });
