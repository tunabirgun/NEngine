/**
 * Construction kit of the seating catalog: finishes, tagging, sitter places, motion and pairing.
 *
 * Every piece stands on local y = 0. The sitter faces local +Z, except on chaises and daybeds,
 * whose recliner looks along +X. A piece carries one contract `seat` frame for the whole seat
 * and one group per sitter in `userData.anchors.places`; each place stands at floor level,
 * carries its own single-sitter `seat` frame, and works wherever a chair is expected, so
 * `seatSpecOf(figure, sofa.userData.anchors.places[1])` seats somebody on the second cushion.
 *
 * Angles: `pitch` is the rise of the seat toward its front and `backPitch` the recline of the
 * back from vertical, both positive for a sitter leaning back.
 */

import * as T from '../../core/three.js';
import { clamp } from '../../core/math.js';
import { pointInClosedMeshWinding } from '../../validation/geometry.js';
import { localTriangles, tagFurniture, tagSurface } from '../../validation/spatial_tags.js';
import { uid, seat as standAt, expose } from '../common.js';
import { bodySpec } from '../bodies.js';
import { anchorsOf, tagAnchors } from '../anchors.js';
import { GRAVITY, composeBody, cylinderPart, familyBand, inertiaAboutAxis, loadedTip, seatLoadCases, swingAngle } from '../physical.js';
import { pairChairToDesk } from '../furniture.js';
import * as forms from './forms.js';

const UP = [0, 1, 0];

/** Clearance (m) for thighs folded under a low table: the spatial auditor's hard knee limit. */
export const FLOOR_LAP_CLEARANCE = 0.18;
/** Distance (m) from the middle of a working sitter to the table edge. */
export const TABLE_REACH = 0.24;
/**
 * Farthest (m) the hips may sit behind the front edge: the thigh of a 1.55 m figure less its
 * calf. On a deeper seat the place moves forward, or the shins would pass through the cushion.
 */
export const SIT_DEPTH = 0.3;
/** Width (m) a figure of 1.72 m takes with its arms at its sides. */
export const FIGURE_WIDTH = 0.56;
/** Largest departure from a variant's own size that `scale` accepts. */
export const SCALE_LIMITS = Object.freeze([0.88, 1.12]);

// Built pieces may differ from their rows by about this share.
const BUILT_SLACK = 0.015;

/** Scales a variant accepts: those limits, its own `dims.range` and its family's band together. */
export function scaleRange(row) {
  const band = familyBand(row.family, row.form ?? null);
  let [lo, hi] = SCALE_LIMITS;
  const within = (value, limits) => {
    if (value == null || !limits) return;
    if (limits[0] > 0) lo = Math.max(lo, (limits[0] / value) * (1 + BUILT_SLACK));
    hi = Math.min(hi, (limits[1] / value) * (1 - BUILT_SLACK));
  };
  for (const k of ['w', 'd', 'h']) { within(row.dims[k], band[k]); within(row.dims[k], row.dims.range?.[k]); }
  within(row.seatY, band.seatY);
  return [Math.min(1, lo), Math.max(1, hi)];
}

/** Finishes for the `wood`, `metal` and `cover` options, which also take any theme swatch, lit (`slate`) or `slate.shaded`. */
export const SEATING_FINISHES = Object.freeze({
  wood: Object.freeze(['oak', 'walnut', 'mahogany', 'ebony', 'pine', 'bamboo']),
  metal: Object.freeze(['steel', 'stainless', 'chrome', 'brass', 'bronzeDark', 'castIron', 'silver']),
  cover: Object.freeze(['leather', 'velvet', 'woolTwill', 'linen', 'bookOxblood', 'bookOlive', 'bookSlate']),
});

// Registry material of a variant whatever finish it wears: stain, lacquer or plating changes
// the look and leaves the substance alone.
const bodyOf = (finishes, material, mesh) => ({
  fallback: material,
  material: Object.fromEntries(finishes.map((n) => [n, { material }])),
  // A part rule that only thins a part still weighs the variant's own material.
  mesh: Object.fromEntries(Object.entries(mesh).map(([part, rule]) => [part, rule.material || rule.density ? rule : { material, ...rule }])),
});
export const timber = (material, mesh = {}) => bodyOf(SEATING_FINISHES.wood, material, mesh);
export const metalwork = (material, mesh = {}) => bodyOf(SEATING_FINISHES.metal, material, mesh);
/** Share of a solid bar's section that a tube of `wall` thickness keeps. */
export const tubeFill = (diameter, wall) => 1 - ((diameter - 2 * wall) / diameter) ** 2;

function finishOf(K, kind, choice) {
  if (SEATING_FINISHES[kind].includes(choice)) return K.m[choice];
  const [name, tone] = String(choice).split('.');
  return K.swatch(name, {
    shaded: tone === 'shaded',
    roughness: kind === 'cover' ? 0.88 : 0.5,
    metalness: kind === 'metal' ? 0.3 : 0.02,
  });
}

const BUILDERS = Object.freeze({
  box: ['K', 'box'], boxOn: ['K', 'boxOn'], rbox: ['K', 'roundedBox'], slab: ['K', 'roundedSlab'],
  cyl: ['K', 'cyl'], cylOn: ['K', 'cylOn'], rod: ['K', 'rod'], egg: ['K', 'egg'], lathe: ['K', 'lathe'],
  ring: ['K', 'ring'], plan: ['K', 'extrudePlan'],
  sweep: ['forms', 'sweep'], level: ['forms', 'level'], turned: ['forms', 'turned'],
  shell: ['forms', 'shell'], cushion: ['forms', 'cushion'], loft: ['forms', 'loft'], beads: ['forms', 'beads'], board: ['forms', 'board'],
});

// Builder calls bound to one parent group: `at.box('leg', material, ...)` names the mesh.
function bench(K, parent, name) {
  const out = { node: parent };
  for (const [key, [from, fn]] of Object.entries(BUILDERS)) {
    out[key] = (part, material, ...args) => {
      const mesh = from === 'K' ? K[fn](parent, material, ...args) : forms[fn](K, parent, material, ...args);
      mesh.name = `${name}.${part}`;
      return mesh;
    };
  }
  return out;
}

// Grows a finished piece about its floor origin without leaving a scale on any node.
function growTree(root, s) {
  const done = new Set();
  root.traverse((o) => {
    if (o !== root) o.position.multiplyScalar(s);
    if (o.isMesh && !done.has(o.geometry)) { done.add(o.geometry); o.geometry.scale(s, s, s); }
  });
}

// What one more collision box must free to be worth having: a share of the part, and m^3.
const BOX_SHARE = 0.015;
const BOX_VOLUME = 1.5e-4;
// A part that fills this share of its bounds keeps one box; one smaller than this (m^3) is only
// sliced along its length.
const BOX_FILLED = 0.72;
const BOX_SMALL = 1.2e-3;

/** Points spread over a triangle soup no further apart than `step`. */
function surfacePoints(tris, step) {
  const out = [];
  for (let i = 0; i < tris.length; i += 9) {
    const side = (a, b) => Math.hypot(tris[i + a] - tris[i + b], tris[i + a + 1] - tris[i + b + 1], tris[i + a + 2] - tris[i + b + 2]);
    const n = Math.max(1, Math.ceil(Math.max(side(0, 3), side(3, 6), side(6, 0)) / step));
    for (let u = 0; u <= n; u++) {
      for (let v = 0; v <= n - u; v++) {
        const w = n - u - v;
        for (let k = 0; k < 3; k++) out.push((tris[i + k] * u + tris[i + 3 + k] * v + tris[i + 6 + k] * w) / n);
      }
    }
  }
  return out;
}

/** Bounds of the part of a closed triangle soup inside a box; `null` where nothing is left. */
function boundsWithin(tris, lo, hi) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  const add = (p) => { for (let k = 0; k < 3; k++) { if (p[k] < min[k]) min[k] = p[k]; if (p[k] > max[k]) max[k] = p[k]; } };
  for (let i = 0; i < tris.length; i += 9) {
    let poly = [[tris[i], tris[i + 1], tris[i + 2]], [tris[i + 3], tris[i + 4], tris[i + 5]], [tris[i + 6], tris[i + 7], tris[i + 8]]];
    for (let k = 0; k < 3 && poly.length; k++) {
      for (const [limit, sign] of [[lo[k], 1], [hi[k], -1]]) {
        if (poly.every((p) => sign * (p[k] - limit) >= 0)) continue;
        const next = [];
        for (let e = 0; e < poly.length; e++) {
          const p = poly[e];
          const q = poly[(e + 1) % poly.length];
          const dp = sign * (p[k] - limit);
          const dq = sign * (q[k] - limit);
          if (dp >= 0) next.push(p);
          if (dp * dq < 0) next.push(p.map((v, c) => v + ((q[c] - v) * dp) / (dp - dq)));
        }
        poly = next;
        if (!poly.length) break;
      }
    }
    for (const p of poly) add(p);
  }
  // A corner deep inside the solid leaves no surface to find it by.
  for (let c = 0; c < 8; c++) {
    const p = [0, 1, 2].map((k) => ((c >> k) & 1 ? hi[k] - 1e-6 : lo[k] + 1e-6));
    if (pointInClosedMeshWinding(p[0], p[1], p[2], tris)) add(p);
  }
  return min.every((v, k) => v < max[k]) ? { min, max } : null;
}

/** Volume enclosed by a closed triangle soup. */
function enclosed(tris) {
  let v = 0;
  for (let i = 0; i < tris.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = [tris[i], tris[i + 1], tris[i + 2], tris[i + 3], tris[i + 4], tris[i + 5], tris[i + 6], tris[i + 7], tris[i + 8]];
    v += ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx);
  }
  return Math.abs(v) / 6;
}

const boxVolume = (b) => b.min.reduce((v, lo, k) => v * Math.max(1e-4, b.max[k] - lo), 1);

// Every cut below divides twelve, so one pass over the points serves all partitions of a plane.
const FINE = 12;

/** Bounds of `points` in each of the 12 by 12 columns across axes `a` and `b`, six numbers a cell. */
function columns(points, whole, a, b) {
  const grid = new Float64Array(FINE * FINE * 6);
  for (let i = 0; i < grid.length; i++) grid[i] = i % 6 < 3 ? Infinity : -Infinity;
  const [ka, kb] = [FINE / (whole.max[a] - whole.min[a]), FINE / (whole.max[b] - whole.min[b])];
  for (let i = 0; i < points.length; i += 3) {
    const u = Math.min(FINE - 1, Math.floor((points[i + a] - whole.min[a]) * ka));
    const v = Math.min(FINE - 1, Math.floor((points[i + b] - whole.min[b]) * kb));
    const c = (u * FINE + v) * 6;
    for (let k = 0; k < 3; k++) {
      const p = points[i + k];
      if (p < grid[c + k]) grid[c + k] = p;
      if (p > grid[c + 3 + k]) grid[c + 3 + k] = p;
    }
  }
  return grid;
}

// Boxes over a column grid cut into `n` slices, each cut into `m`, with neighbours joined again
// where nothing lies between them. `turned` reads the grid with its axes exchanged.
function partition(grid, turned, n, m) {
  const out = [];
  const [su, sv] = [FINE / n, FINE / m];
  for (let u = 0; u < n; u++) {
    for (let v = 0; v < m; v++) {
      const cell = { min: [Infinity, Infinity, Infinity], max: [-Infinity, -Infinity, -Infinity], slice: u, from: v, to: v };
      for (let i = u * su; i < (u + 1) * su; i++) {
        for (let j = v * sv; j < (v + 1) * sv; j++) {
          const c = (turned ? j * FINE + i : i * FINE + j) * 6;
          for (let k = 0; k < 3; k++) {
            if (grid[c + k] < cell.min[k]) cell.min[k] = grid[c + k];
            if (grid[c + 3 + k] > cell.max[k]) cell.max[k] = grid[c + 3 + k];
          }
        }
      }
      if (cell.min[0] === Infinity) continue;
      const last = out[out.length - 1];
      if (last && last.slice === u && last.to === v - 1) {
        const joined = { min: last.min.map((x, k) => Math.min(x, cell.min[k])), max: last.max.map((x, k) => Math.max(x, cell.max[k])), slice: u, from: last.from, to: v };
        if (boxVolume(joined) < 1.06 * (boxVolume(last) + boxVolume(cell))) { out[out.length - 1] = joined; continue; }
      }
      out.push(cell);
    }
  }
  return out;
}

/**
 * Collision boxes fitted to the finished meshes. Slanted parts are sliced and hollow ones, such
 * as the wrap of a tub chair, are cut along two axes, as long as each box earns its keep.
 */
export function fitSolids(root, name) {
  root.updateWorldMatrix(true, true);
  const inverse = new T.Matrix4().copy(root.matrixWorld).invert();
  const local = new T.Matrix4();
  const p = new T.Vector3();
  const solids = [];
  root.traverse((mesh) => {
    if (!mesh.isMesh || mesh.userData.nxNoCollide) return;
    local.multiplyMatrices(inverse, mesh.matrixWorld);
    const pos = mesh.geometry.attributes.position;
    const index = mesh.geometry.index;
    const count = index ? index.count : pos.count;
    const tris = new Float64Array(count * 3);
    for (let i = 0; i < count; i++) p.fromBufferAttribute(pos, index ? index.getX(i) : i).applyMatrix4(local).toArray(tris, i * 3);
    const wide = [-1e3, -1e3, -1e3];
    const whole = boundsWithin(tris, wide, wide.map((v) => -v));
    const size = whole.max.map((v, k) => v - whole.min[k]);
    const bulk = boxVolume(whole);
    const price = BOX_SHARE * bulk + BOX_VOLUME;
    const small = bulk < BOX_SMALL;
    const long = size.indexOf(Math.max(...size));
    let best = { cost: bulk + price, cut: null, cells: [{ ...whole }] };
    const plain = bulk < 3 * BOX_VOLUME || enclosed(tris) > BOX_FILLED * bulk;
    const points = plain ? null : surfacePoints(tris, Math.max(small ? 0.02 : 0.015, size[long] / 60));
    for (const [a, b] of plain ? [] : [[0, 1], [0, 2], [1, 2]]) {
      if (small && a !== long && b !== long) continue;
      const grid = columns(points, whole, a, b);
      for (const turned of [false, true]) {
        const [outer, inner] = turned ? [b, a] : [a, b];
        if (small && outer !== long) continue;
        for (const n of [1, 2, 3, 4, 6]) {
          if (n > 1 && size[outer] / n < 0.03) continue;
          for (const m of small ? [1] : [1, 4, 6]) {
            if (n * m === 1 || (m > 1 && size[inner] / m < 0.03)) continue;
            const cells = partition(grid, turned, n, m);
            let cost = 0;
            for (const c of cells) cost += boxVolume(c) + price;
            if (cost < best.cost) best = { cost, cells, cut: { a: outer, n, b: inner, m } };
          }
        }
      }
    }
    const boxes = [];
    if (!best.cut) boxes.push(whole);
    else {
      // Measure the chosen cells exactly on the triangles, solid middles included.
      const { a, n, b, m } = best.cut;
      const used = new Set();
      const cellBox = (u, from, to) => {
        const lo = whole.min.slice();
        const hi = whole.max.slice();
        lo[a] = whole.min[a] + (size[a] * u) / n;
        hi[a] = whole.min[a] + (size[a] * (u + 1)) / n;
        lo[b] = whole.min[b] + (size[b] * from) / m;
        hi[b] = whole.min[b] + (size[b] * (to + 1)) / m;
        return boundsWithin(tris, lo, hi);
      };
      for (const c of best.cells) {
        for (let v = c.from; v <= c.to; v++) used.add(c.slice * m + v);
        const box = cellBox(c.slice, c.from, c.to);
        if (box) boxes.push(box);
      }
      for (let u = 0; u < n; u++) for (let v = 0; v < m; v++) if (!used.has(u * m + v)) { const box = cellBox(u, v, v); if (box) boxes.push(box); }
    }
    const part = mesh.name.startsWith(`${name}.`) ? mesh.name.slice(name.length + 1) : mesh.name || 'part';
    boxes.forEach((box, i) => solids.push({ name: boxes.length > 1 ? `${part}.${i}` : part, min: box.min, max: box.max }));
  });
  return solids;
}

const _ray = new T.Ray();
const _tri = [new T.Vector3(), new T.Vector3(), new T.Vector3()];
const _hit = new T.Vector3();

/** First surface point met from `at + reach * axis` looking back along `axis`; `null` if none. */
function surfaceAlong(tris, at, axis, reach) {
  _ray.direction.fromArray(axis).negate();
  _ray.origin.fromArray(at).addScaledVector(_ray.direction, -reach);
  let best = 2 * reach;
  let found = null;
  for (let i = 0; i < tris.length; i += 9) {
    for (let k = 0; k < 3; k++) _tri[k].fromArray(tris, i + 3 * k);
    if (!_ray.intersectTriangle(_tri[0], _tri[1], _tri[2], true, _hit)) continue;
    const d = _hit.distanceTo(_ray.origin);
    if (d < best) { best = d; found = _hit.toArray(); }
  }
  return found;
}

// A point of the finished piece, given in its own frame, expressed in the frame of `node`.
function intoNode(group, node, point) {
  const m = new T.Matrix4();
  for (let o = node; o !== group; o = o.parent) { o.updateMatrix(); m.premultiply(o.matrix); }
  return new T.Vector3().fromArray(point).applyMatrix4(m.invert()).toArray();
}

const scaled = (v, s) => (typeof v === 'number' ? v * s : v);
const LENGTHS = ['width', 'depth', 'height', 'backHeight', 'armHeight', 'sink', 'radius', 'length'];
const growFrame = (frame, s) => {
  const out = { ...frame, at: (frame.at || [0, 0, 0]).map((v) => v * s) };
  for (const k of LENGTHS) if (out[k] != null) out[k] = scaled(out[k], s);
  return out;
};

/** Seat axes for a sitter turned `yaw` from +Z on a seat that rises toward its front by `pitch`. */
const seatAxes = (pitch, yaw) => ({
  y: [-Math.sin(pitch) * Math.sin(yaw), Math.cos(pitch), -Math.sin(pitch) * Math.cos(yaw)],
  z: [Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch), Math.cos(pitch) * Math.cos(yaw)],
});

/** Support for an elbow or a forearm on a level arm at `[x, y, z]`. */
export const armRest = (at, width, depth, kind = 'forearm', node) => ({ kind, at, y: UP, z: [0, 0, 1], width, depth, ...(node ? { node } : {}) });
export const armRests = ([x, y, z], width, depth, kind, node) => [-1, 1].map((side) => armRest([side * x, y, z], width, depth, kind, node));
/** Back or head support whose surface leans back from vertical by `pitch`. */
export const backRest = (at, width, height, pitch, kind = 'back', node) => ({
  kind, at, y: [0, Math.sin(pitch), Math.cos(pitch)], z: [0, -Math.cos(pitch), Math.sin(pitch)], width, depth: height, ...(node ? { node } : {}),
});
/** Bar for the feet, along X at `[x, y, z]`. */
export const footRest = (at, width, depth, node) => ({ kind: 'foot', at, y: UP, z: [0, 0, 1], width, depth, ...(node ? { node } : {}) });
/** Two-handed hold on a horizontal rail, taken from behind and above. */
export const railGrip = (at, radius, length, node) => ({
  name: 'back', at, y: [1, 0, 0], z: [0, Math.SQRT1_2, -Math.SQRT1_2], radius, length, hands: 2, role: 'steady', handPose: 'handle_grip', ...(node ? { node } : {}),
});
/** One hold on each side edge of a stool or bench, palm outward. */
export const edgeGrips = (x, y, z, radius, length, node) => [-1, 1].map((side) => ({
  name: side < 0 ? 'right' : 'left', at: [side * x, y, z], y: [0, 0, 1], z: [side, 0, 0], radius, length, hands: 1, role: 'support', handPose: 'handle_grip', ...(node ? { node } : {}),
}));

/**
 * Starts a piece. Returns bound builders plus `wood`, `metal` and `cover` materials resolved
 * from the options or the given defaults, `moving()` for articulated groups, and `finish()`.
 */
export function startPiece(K, parent, prefix, row, opts, defaults = {}) {
  const name = uid(prefix, opts.name);
  const s = opts.scale ?? 1;
  const [least, most] = scaleRange(row);
  if (!(s >= least - 1e-9 && s <= most + 1e-9)) {
    throw new RangeError(`${prefix}: scale must lie within ${least.toFixed(3)} and ${most.toFixed(3)} (got ${s})`);
  }
  const group = standAt(K.anchor(parent, name), opts);
  const finish = (kind) => finishOf(K, kind, opts[kind] ?? defaults[kind] ?? SEATING_FINISHES[kind][0]);
  const piece = {
    ...bench(K, group, name),
    K, name, group, s, row, m: K.m,
    get wood() { return finish('wood'); },
    get metal() { return finish('metal'); },
    get cover() { return finish('cover'); },
    /** Builders bound to another group of the same piece. */
    on: (node) => bench(K, node, name),
    /** Moving group; `fixed: true` builds it as a plain group that static batching can merge. */
    moving: (part, x = 0, y = 0, z = 0, into = group) => (opts.fixed ? K.anchor : K.dynamic)(into, `${name}.${part}`, x, y, z),
    fixedGroup: (part, x = 0, y = 0, z = 0, into = group) => K.anchor(into, `${name}.${part}`, x, y, z),
    finish: (spec) => finishPiece(piece, opts, spec),
  };
  return piece;
}

/**
 * Scales, measures and tags a seat. `seat` describes it whole: `y` (about where the surface under
 * the sitter lies; the exact height is read off the mesh), `z` and `x` of the sitter, `width`, `depth`, `frontZ`, `pitch`, `backPitch`, `backHeight`,
 * `armHeight`, `yaw`, `legless`, `sink`, `footing` (height of a step the feet rest on), and the
 * `node` that carries it. `rail` is the `[y, z]` of the outer edge of a foot rail. `sitters` lists the X
 * position of every place, or `[x, z, yaw]`; `info.abreast` tells how many grown figures fit at once. `recline` adds one more place, `anchors.recline`, for
 * somebody lying lengthwise on a piece that otherwise seats people side by side. Rests likewise settle onto the surface they name.
 * All positions are given in the piece's own frame, also for parts that hang on a moving node.
 */
function finishPiece(piece, opts, {
  kind = 'chair', seat, sitters = [0], recline = null, rest = null, grips = null, api = {}, anchors = {}, info = {}, support = null, solids = null,
}) {
  const { K, group, name, s, row } = piece;
  if (s !== 1) growTree(group, s);
  const carrier = seat.node || group;
  const places = [];
  const single = sitters.length === 1;
  const tris = localTriangles(group);
  const settle = (at, axis, what, reach = 0.09) => {
    const hit = surfaceAlong(tris, at, axis, reach * s);
    if (!hit) throw new RangeError(`${name}: ${what} meets no surface within ${reach} m of [${at.map((v) => v.toFixed(3)).join(', ')}]`);
    return hit;
  };
  const front = seat.frontZ ?? (seat.z ?? 0) + seat.depth / 2;
  const sitZ = seat.yaw ? seat.z ?? 0 : Math.max(seat.z ?? 0, front - SIT_DEPTH);
  const footing = (seat.footing ?? 0) * s;
  const spots = sitters.map((entry) => (Array.isArray(entry) ? entry : [entry, sitZ, seat.yaw ?? 0]));
  const heights = spots.map(([x, z], i) => settle([x * s, seat.y * s, z * s], UP, `place ${i}`)[1]);
  const seatY = heights.reduce((a, b) => a + b, 0) / heights.length;
  const frame = (height, extra) => ({
    height, width: seat.width * s, depth: seat.depth * s, sitters: 1, legless: Boolean(seat.legless),
    pitch: seat.pitch ?? 0, backPitch: seat.backPitch ?? 0,
    backHeight: seat.backHeight != null ? seat.backHeight * s : null, armHeight: seat.armHeight != null ? seat.armHeight * s : null,
    ...(seat.sink ? { sink: seat.sink * s } : {}), ...extra,
  });
  const placeWidth = single ? seat.width : seat.placeWidth ?? seat.width / sitters.length;
  spots.forEach(([x, z, yaw], i) => {
    const place = K.anchor(carrier, `${name}.place.${i}`, ...intoNode(group, carrier, [x * s, footing, z * s]));
    // What the legs of this sitter have to clear: the front edge and any foot rail below it.
    place.userData.info = { ahead: (yaw ? seat.depth / 2 : front - z) * s, rail: seat.rail ? { y: seat.rail[0] * s, ahead: (seat.rail[1] - z) * s } : null };
    place.rotation.y = yaw;
    const sit = K.anchor(place, `${place.name}.seatAnchor`, 0, heights[i] - footing, 0);
    tagAnchors(place, { seat: { node: sit, ...seatAxes(seat.pitch ?? 0, 0), ...frame(heights[i] - footing, { width: placeWidth * s }) } });
    places.push(place);
  });
  if (recline) {
    const { x, z, yaw, ...own } = recline;
    const y = settle([x * s, seat.y * s, z * s], UP, 'recline')[1];
    const place = K.anchor(carrier, `${name}.recline`, ...intoNode(group, carrier, [x * s, 0, z * s]));
    place.rotation.y = yaw;
    const sit = K.anchor(place, `${place.name}.seatAnchor`, 0, y, 0);
    tagAnchors(place, { seat: { node: sit, ...seatAxes(own.pitch ?? 0, 0), ...frame(y, { ...own, width: own.width * s, depth: own.depth * s, ...(own.backHeight ? { backHeight: own.backHeight * s } : {}) }) } });
    anchors = { ...anchors, recline: place };
  }
  const middle = K.anchor(carrier, `${name}.seatAnchor`, ...intoNode(group, carrier, [(seat.x ?? 0) * s, seatY, sitZ * s]));

  const measured = bodySpec(group, row);
  const body = support ? { ...measured.body, support: support.map((p) => p.map((v) => v * s)) } : measured.body;
  tagFurniture(group, {
    id: name, kind, seatY, com: 'measured', wallBacked: opts.wallBacked, allowContactWith: opts.allowContactWith,
    solids: solids ? solids.map((b) => ({ name: b.name, min: b.min.map((v) => v * s), max: b.max.map((v) => v * s) })) : fitSolids(group, name),
    ...measured, body,
  });
  // The load table finds the front edge half a depth ahead of the frame, so a seat used from its
  // edge states only the depth that lies evenly about its sitters.
  const ahead = seat.yaw ? seat.depth : Math.min(seat.depth, 2 * (front - sitZ));
  const contract = { seat: { node: middle, ...seatAxes(seat.pitch ?? 0, seat.yaw ?? 0), ...frame(seatY, { sitters: sitters.length, depth: ahead * s }) } };
  const hung = (f, at = f.at) => ({ ...f, at: f.node ? intoNode(group, f.node, at) : at });
  if (rest) contract.rest = rest.map((f) => growFrame(f, s)).map((f, i) => hung(f, settle(f.at, f.y, `rest ${i}`)));
  if (grips) contract.grips = grips.map((f) => hung(growFrame(f, s)));
  tagAnchors(group, contract);
  return expose(group, api, { seat: middle, places, ...anchors }, {
    variant: row.id, seatY, sitters: sitters.length, seatWidth: seat.width * s, seatDepth: seat.depth * s,
    seatFrontZ: front * s, sitZ: sitZ * s,
    abreast: single ? 1 : Math.max(1, Math.min(sitters.length, Math.floor((seat.width + 0.02) / FIGURE_WIDTH))),
    armY: seat.armHeight != null ? seat.armHeight * s : null, scale: s,
    width: (body.bounds.max[0] - body.bounds.min[0]), depth: (body.bounds.max[2] - body.bounds.min[2]), height: body.bounds.max[1] - body.bounds.min[1],
    ...info,
  });
}

/** Measures and tags a table. `top` gives `y`, `under` and a `rect` or `circle`. */
export function finishTable(piece, opts, { kind = 'table', type = 'table', top, edges, rest, api = {}, info = {}, solids = null }) {
  const { group, name, s, row } = piece;
  if (s !== 1) growTree(group, s);
  const span = (o) => (o ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v * s])) : undefined);
  const surface = tagSurface(group, {
    id: `${name}.top`, type, topY: top.y * s, underApronY: top.under * s,
    ...(top.circle ? { circle: { ...span(top.circle), segments: 32 }, edges: edges || 'user_edge' } : { rect: span(top.rect), edges }),
  });
  const measured = bodySpec(group, row);
  tagFurniture(group, {
    id: name, kind, com: 'measured', wallBacked: opts.wallBacked, allowContactWith: opts.allowContactWith,
    solids: solids || fitSolids(group, name), ...measured,
  });
  tagAnchors(group, { rest: rest.map((f) => growFrame(f, s)) });
  const { min, max } = measured.body.bounds;
  return expose(group, api, {}, {
    variant: row.id, width: max[0] - min[0], depth: max[2] - min[2], height: max[1] - min[1], topY: top.y * s, underApronY: top.under * s,
    surfaceId: surface.id, scale: s, ...info,
  });
}

/** Forearm support along a table edge that faces `yaw` from +Z, `edge` metres from the middle. */
export const tableRest = (width, y, edge, yaw = 0, along = 0) => {
  const [sn, cs] = [Math.sin(yaw), Math.cos(yaw)];
  const inset = edge - 0.12;
  return { kind: 'forearm', at: [sn * inset + cs * along, y, cs * inset - sn * along], y: UP, z: [sn, 0, cs], width, depth: 0.24 };
};

// ── Motion ───────────────────────────────────────────────────────────────────

/**
 * Two frames crossed on a pivot, with a slung seat in two halves between their top rails.
 * `axis` is the pivot line (`'x'` or `'z'`); coordinates are `[t, y]` in the plane across it.
 * `foot` lists the rounded edges `[t, y, radius]` of the bar that stands at +t, `rail` is the top rail at -t,
 * and `closed` the folded half-angle from vertical. Feet never leave the floor.
 */
export function createCrossFold(piece, { axis, pivotY, foot, rail, sag, closed = 0.1 }) {
  const { s } = piece;
  const frames = [1, -1].map((side) => piece.moving(side > 0 ? 'frameA' : 'frameB', 0, pivotY, 0));
  const halves = [1, -1].map((side) => piece.moving(side > 0 ? 'slingA' : 'slingB', axis === 'z' ? -side * rail[0] : 0, rail[1], axis === 'x' ? -side * rail[0] : 0));
  const open = Math.atan2(rail[0], rail[1] - pivotY);
  const chord = Math.hypot(rail[0], sag);
  const rest = Math.atan2(sag, rail[0]);
  // Turning about +Z runs the other way in the (x, y) plane than about +X in (z, y).
  const sense = axis === 'x' ? 1 : -1;
  const state = { fold: 0 };
  function setFold(u) {
    const k = clamp(u, 0, 1);
    state.fold = k;
    const phi = (open - closed) * k;
    const c = Math.cos(phi);
    const sn = Math.sin(phi);
    let lowest = Infinity;
    for (let i = 0; i < foot.length; i++) lowest = Math.min(lowest, (foot[i][1] - pivotY) * c - foot[i][0] * sn - foot[i][2]);
    const y = -lowest * s;
    const ty = rail[1] - pivotY;
    // The rail sits at -t on the frame that turns by +phi.
    const rt = Math.max(1e-4, rail[0] * c - ty * sn);
    const ry = rail[0] * sn + ty * c;
    const drop = Math.sqrt(Math.max(0, chord * chord - Math.min(chord, rt) ** 2));
    const slope = Math.atan2(drop, rt) - rest;
    for (let i = 0; i < 2; i++) {
      const side = i ? -1 : 1;
      frames[i].rotation[axis] = side * sense * phi;
      frames[i].position.y = y;
      halves[i].position[axis === 'x' ? 'z' : 'x'] = -side * rt * s;
      halves[i].position.y = y + ry * s;
      halves[i].rotation[axis] = side * sense * slope;
    }
  }
  return { frames, halves, setFold, state };
}

/** Turns `node` about its vertical axis; positive angles follow +Y. */
export const swivelOf = (node) => (angle) => { node.rotation.y = angle; };

/**
 * Casters under a five-armed base. `setRoll(distance, heading)` trails every fork behind the
 * travel direction and turns the wheels without slip; the caller moves the chair itself.
 */
export function createCasters(piece, spots, { radius, trail }) {
  const forks = spots.map(([x, y, z], i) => {
    const fork = piece.moving(`caster.${i}`, x, y, z);
    const wheel = piece.moving(`casterWheel.${i}`, 0, radius - y, -trail, fork);
    return { fork, wheel };
  });
  function setRoll(distance, heading = 0) {
    const turn = distance / (radius * piece.s);
    for (let i = 0; i < forks.length; i++) {
      forks[i].fork.rotation.y = heading;
      forks[i].wheel.rotation.x = turn;
    }
  }
  return { forks, setRoll };
}

/**
 * Free rocking of a body on circular runners. The runner touches the floor under its centre of
 * curvature, so the restoring moment is `m g (R - h)` and the inertia that about the contact.
 */
export function rockingMotion(body, radius, axisZ = 0) {
  const h = body.com[1];
  const inertia = inertiaAboutAxis(body, [0, 0, axisZ], [1, 0, 0]);
  const stiffness = body.mass * GRAVITY * (radius - h);
  if (!(stiffness > 0)) throw new RangeError(`rockingMotion: a runner of radius ${radius} m cannot carry a centre of mass at ${h} m`);
  const omega = Math.sqrt(stiffness / inertia);
  return { period: (2 * Math.PI) / omega, omega, balance: Math.atan2(body.com[2] - axisZ, radius - h) };
}

/** The same body with a sitter of `mass`: a trunk upright at `[0, seatY, z]`, legs left out. */
export const withSitter = (body, { mass = 70, seatY, z = 0 }) => composeBody([
  body, cylinderPart({ material: 1000, radius: Math.sqrt((0.75 * mass) / (1000 * Math.PI * 0.75)), length: 0.75, at: [0, seatY + 0.33, z] }),
]);

/** Rocking angle at `t` seconds after letting go at `amplitude`; pure and seek-safe. */
export const rockAngle = (t, { amplitude, period, zeta = 0.03, phase = 0 }) => swingAngle(t, { amplitude, omega: (2 * Math.PI) / period, zeta, phase });

/** Pose setter of a rocker on runners of `radius` centred over `axisZ`: rolls without slipping. */
export function createRocker(node, radius, axisZ = 0) {
  return (angle) => {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    node.rotation.x = angle;
    node.position.y = radius - radius * c + axisZ * s;
    node.position.z = axisZ + radius * angle - radius * s - axisZ * c;
  };
}

/**
 * `footForward` for the sitting controllers: how far ahead of the hips a figure's feet belong so
 * that its calves clear the front of the seat and any foot rail, within what its legs can reach.
 */
export function stanceFor(figure, place) {
  const { scale, legReach, seatDrop, ankle } = figure.dims;
  const hip = anchorsOf(place).seat.height + seatDrop;
  const drop = hip - ankle;
  const { ahead = 0, rail = null } = place.userData.info || {};
  const calf = 0.085 * scale;
  let wanted = Math.max(0.36 * scale, ahead + calf);
  // A leg stretched over a rail passes it on the line from hip to ankle.
  if (rail) wanted = Math.max(wanted, ((rail.ahead + calf) * drop) / (hip - rail.y));
  return Math.min(wanted, 0.98 * Math.sqrt(Math.max(0, legReach * legReach - drop * drop)));
}

// ── Pairing ──────────────────────────────────────────────────────────────────

/**
 * Pairs any seat of the engine with a table and, unless `move` is false, sets it in place.
 * Chairs and stools go through `pairChairToDesk` and its 220 mm of knee room; a legless seat at
 * a low table needs `FLOOR_LAP_CLEARANCE` for folded thighs. `along` slides the seat along the
 * edge, `yaw` picks the side of the table (0 is its +Z edge). Arms that would strike the top
 * keep the seat outside the edge. Returns `{ clearance, required, reach, mode }`.
 */
export function pairSeating(piece, table, { surfaceId = null, along = 0, yaw = 0, reach = TABLE_REACH, move = true } = {}) {
  const info = piece.userData.info || {};
  const legless = Boolean(piece.userData.nx?.anchors?.seat?.legless);
  const surfaces = table.userData.nx?.surfaces || [];
  const tag = surfaces.find((q) => q.id === (surfaceId || table.userData.info?.surfaceId)) || surfaces[0];
  let clearance;
  if (legless) {
    if (!tag || tag.underApronY == null) throw new Error('pairSeating: table has no apron datum');
    clearance = tag.underApronY - info.seatY;
    if (clearance < FLOOR_LAP_CLEARANCE - 1e-9) {
      throw new Error(`pairSeating: ${piece.name} under ${table.name} leaves ${(clearance * 1000).toFixed(0)} mm; ${FLOOR_LAP_CLEARANCE * 1000} mm required`);
    }
    piece.userData.nx.furniture.pairedSurfaceId = tag.id;
  } else {
    clearance = pairChairToDesk(piece, table, surfaceId);
  }
  // Distance from the table origin to its edge in the chosen direction.
  const [sn, cs] = [Math.sin(yaw), Math.cos(yaw)];
  let edge = -Infinity;
  for (const [x, z] of tag.polygon) edge = Math.max(edge, x * sn + z * cs);
  const sitZ = info.sitZ ?? 0;
  let stand = reach;
  if (info.armY != null && info.armY > tag.underApronY - 0.01) {
    let front = -Infinity;
    for (const box of piece.userData.nx.furniture.solids) if (box.max[1] > tag.underApronY - 0.01) front = Math.max(front, box.max[2]);
    stand = Math.max(reach, front - sitZ + 0.02);
  }
  if (move) {
    // The sitter looks back at the table, so the piece turns half a circle from the edge normal.
    const far = edge + stand + sitZ;
    const x = sn * far + cs * along;
    const z = cs * far - sn * along;
    const [ts, tc] = [Math.sin(table.rotation.y), Math.cos(table.rotation.y)];
    piece.position.set(table.position.x + x * tc + z * ts, legless ? piece.position.y : table.position.y, table.position.z - x * ts + z * tc);
    piece.rotation.y = table.rotation.y + yaw + Math.PI;
  }
  return { clearance, required: legless ? FLOOR_LAP_CLEARANCE : 0.22, reach: stand, mode: legless ? 'floor' : 'chair' };
}

// ── Checks ───────────────────────────────────────────────────────────────────

/** Narrowest share of a bench (m) that seats one adult. */
export const PLACE_WIDTH_MIN = 0.44;

/**
 * What the plausibility gates cannot see from one frame per object: that every sitter place lies
 * on the built seat (`PLACE_OFF_SEAT`), looks the way its group does (`PLACE_AXES`), leaves its
 * neighbour room (`PLACE_CROWDED`), and that the piece stands under the seating load table with
 * the load at its real front edge (`EDGE_LOAD`). Run it at the pose the piece was built in.
 */
export function auditSeatPlaces(piece) {
  const violations = [];
  const fail = (code, place, measured, required) => violations.push({ code, id: piece.name, place, measured, required });
  const { places = [] } = piece.userData.anchors || {};
  const { info } = piece.userData;
  const body = piece.userData.nx.physics;
  const tris = localTriangles(piece);
  const seats = places.map((place) => {
    const frame = anchorsOf(place).seat;
    const m = new T.Matrix4();
    for (let o = frame.node; o !== piece; o = o.parent) { o.updateMatrix(); m.premultiply(o.matrix); }
    return { frame, at: new T.Vector3().setFromMatrixPosition(m).toArray() };
  });
  seats.forEach(({ frame, at }, i) => {
    const hit = surfaceAlong(tris, at, UP, 0.12);
    const gap = hit ? Math.abs(hit[1] - at[1]) : Infinity;
    if (gap > 0.003) fail('PLACE_OFF_SEAT', i, gap, 0.003);
    if (!(frame.y[1] > 0.5 && frame.z[2] > 0.5 && Math.abs(frame.z[0]) < 1e-6)) fail('PLACE_AXES', i, [frame.y, frame.z], '+Y up, +Z ahead');
    if (i > 0) {
      const apart = Math.hypot(at[0] - seats[i - 1].at[0], at[2] - seats[i - 1].at[2]);
      if (apart < PLACE_WIDTH_MIN * info.scale - 1e-6) fail('PLACE_CROWDED', i, apart, PLACE_WIDTH_MIN * info.scale);
    }
  });
  const whole = anchorsOf(piece).seat;
  if (body.support && !whole.legless && Math.abs(whole.z[0]) < 0.5) {
    const cases = seatLoadCases({ seatY: whole.height, seatWidth: info.seatWidth, seatFrontZ: info.seatFrontZ, backY: whole.backHeight, loadZ: info.sitZ });
    for (const c of cases) {
      const tip = loadedTip(body, body.support, c.loads);
      if (!tip.stable) fail('EDGE_LOAD', c.name, tip.overturning, tip.restoring);
    }
  }
  return { ok: violations.length === 0, violations, places: places.length };
}
