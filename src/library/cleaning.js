/**
 * NEngine Cleaning Tools & Litter
 *
 * An upright broom of straw or fibre whose bristles bend against the ground, and litter that a broom can move.
 * `characters.planSweep()` leads both.
 */

import * as T from '../core/three.js';
import { clamp, hash01, hashSeed, lerp } from '../core/math.js';
import { expose, gripAnchor, markDynamic, seat, uid } from './common.js';
import { tagAnchors } from './anchors.js';

const UP = [0, 1, 0];
const BACK = [-1, 0, 0];

/** Length of a broom for a stature, both in metres: the upper hand lies below the breastbone. */
export const fitBroom = (stature) => 0.814 * stature;

/**
 * Upright broom. Origin in the middle of the bristle tips, handle along +Y, wide side along X, sweeping along Z.
 *
 * `length` of the whole broom (default 1.40 m, right for a person of 1.72 m; see `fitBroom()`), `width` of the tips, `bristles` their length, `fan`: 'straw' spreads
 * towards the tips, 'flat' is a straight head. Grips `upper` and `lower` lie at `grips` metres from the tips.
 * A broom in use is worn aslant: `slant` is the slope of the tips along X, so that they lie flat when the handle
 * leans that way. `api.settle(ground, bend)` lets the bristles give to the ground, a plane `[nx, ny, nz, d]` in the
 * frame of the broom with `d` the height of its origin, and pushes the tips `bend` metres along local Z.
 */
export function createBroom(K, parent, opts = {}) {
  const { length = 1.40, bristles = 0.34, fan = 'straw', radius = 0.0135, slant = 0.29 } = opts;
  const width = opts.width ?? (fan === 'straw' ? 0.30 : 0.34);
  const [upperY, lowerY] = opts.grips ?? [0.915 * length, 0.685 * length];
  if (!(length > 0.8 && length < 2) || !(bristles > 0.05 && bristles < 0.5 * length)) throw new RangeError('createBroom: expected a length of 0.8 to 2 m and shorter bristles');
  if (fan !== 'straw' && fan !== 'flat') throw new RangeError(`createBroom: unknown fan "${fan}"`);
  if (!(upperY > lowerY + 0.12) || !(lowerY > bristles + 0.1) || !(upperY < length)) throw new RangeError('createBroom: grips must lie apart on the handle');
  const g = markDynamic(seat(K.anchor(parent, uid('Broom', opts.name)), opts));
  const { name } = g;
  const wood = opts.woodMat ?? K.mat('#9A7650', 0.8, 0.02);
  const straw = opts.strawMat ?? K.mat(fan === 'straw' ? '#C9A763' : '#7C5A3C', 0.95, 0);
  const cord = opts.cordMat ?? K.mat('#8A4334', 0.85, 0);
  K.cylOn(g, wood, 0, bristles - 0.05, 0, radius, length - bristles + 0.05, 14).name = `${name}.handle`;

  // Bundles of straw in rows: closed five-sided prisms, all in one mesh, each a little different in length.
  const top = fan === 'straw' ? 0.034 : 0.9 * width;
  const deep = fan === 'straw' ? 0.03 : 0.034;
  const rows = 3;
  const cols = 15;
  const SIDES = 5;
  const RINGS = 5;
  const pos = [];
  const share = [];
  const foot = [];
  const index = [];
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const key = hashSeed(name, 100 * r + c);
    const u = (c + 0.5 + 0.3 * (hash01(key, 1) - 0.5)) / cols - 0.5;
    const v = (r + 0.5) / rows - 0.5;
    const cut = slant * u * width + (r === 1 ? 0 : 0.010 * hash01(key, 2));
    const first = pos.length / 3;
    for (let k = 0; k < RINGS; k++) {
      const y = lerp(cut, bristles, k / (RINGS - 1));
      const w = k / (RINGS - 1);
      const x = u * lerp(width, top, fan === 'straw' ? w ** 0.8 : w);
      const z = v * lerp(0.07, deep, w);
      const thick = lerp(0.0075, 0.0055, w);
      for (let s = 0; s < SIDES; s++) {
        const a = (2 * Math.PI * (s + 0.5 * k)) / SIDES;
        pos.push(x + thick * Math.cos(a), y, z + thick * Math.sin(a));
        share.push(w);
        foot.push(cut);
      }
    }
    for (let k = 0; k + 1 < RINGS; k++) for (let s = 0; s < SIDES; s++) {
      const [a, b] = [first + k * SIDES + s, first + k * SIDES + ((s + 1) % SIDES)];
      index.push(a, a + SIDES, b, b, a + SIDES, b + SIDES);
    }
    const last = first + (RINGS - 1) * SIDES;
    for (let s = 1; s + 1 < SIDES; s++) {
      index.push(first, first + s, first + s + 1);
      index.push(last, last + s + 1, last + s);
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  geo.setIndex(index);
  geo.computeVertexNormals();
  const head = K.mesh(g, geo, straw);
  head.name = `${name}.bristles`;
  const [bandR, bandY] = fan === 'straw' ? [0.032, bristles - 0.045] : [0, 0];
  if (fan === 'straw') {
    for (const [k, y] of [bandY, bandY - 0.05].entries()) {
      const band = K.cyl(g, cord, 0, y, 0, bandR + 0.012 * k, 0.014, 18);
      band.scale.z = 0.82 - 0.12 * k;
      band.name = `${name}.cord.${k}`;
    }
  } else K.box(g, wood, 0, bristles, 0, width * 0.96, 0.036, 0.05).name = `${name}.stock`;

  const rest = Float32Array.from(pos);
  /** Bristles stand on the ground: what would go under it is pressed together, and the tips trail by `bend`. */
  function settle([nx, ny, nz, d] = [0, 1, 0, 0], bend = 0) {
    const b = clamp(bend, -0.6 * bristles, 0.6 * bristles);
    const p = geo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const w = share[i];
      const low = (1 - w) * (1 - w);
      const x = rest[3 * i];
      const z = rest[3 * i + 2] + b * low;
      const ground = -(d + nx * x + nz * (rest[3 * i + 2] + b)) / ny;
      p.setY(i, lerp(Math.min(Math.max(foot[i], ground), 0.8 * bristles), bristles, w));
      p.setZ(i, z);
    }
    p.needsUpdate = true;
  }

  const frames = [['upper', upperY], ['lower', lowerY]].map(([label, y]) => ({ name: label, node: gripAnchor(K, g, `${name}.${label}`, 0, y, 0, 'power_16'), y: UP, z: BACK, radius, length: 0.1, hands: 1, role: 'operate', handPose: 'power_16' }));
  tagAnchors(g, { grips: frames });
  return expose(g, { settle }, {}, { kind: 'broom', length, width, bristles, slant, shaftRadius: radius, grips: { upper: upperY, lower: lowerY }, tips: { sides: SIDES, rings: RINGS, bundles: rows * cols } });
}

/**
 * Dry leaves or scraps on the ground, all in one mesh. `count` pieces over `area` (`[x0, z0, x1, z1]` in metres of the
 * parent). `api.place(i, x, z, turn, lift)` puts one of them; `info.start[i]` is `[x, z, turn]`.
 */
export function createLitter(K, parent, opts = {}) {
  const { count = 40, area = [-0.5, -0.5, 0.5, 0.5], size = 0.042, colors = ['#A9743C', '#8C5A33', '#C29149', '#6F5A3A'] } = opts;
  if (!(count >= 1 && count <= 2000)) throw new RangeError('createLitter: expected 1 to 2000 pieces');
  const g = markDynamic(seat(K.anchor(parent, uid('Litter', opts.name)), opts));
  const { name } = g;
  // A leaf is a thin curled lens: closed, so that it casts a shadow like everything else.
  const SEG = 8;
  const shape = [];
  for (let k = 0; k < SEG; k++) {
    const a = (2 * Math.PI * k) / SEG;
    shape.push([Math.cos(a), 0.52 * Math.sin(a) * (1 - 0.25 * Math.cos(a))]);
  }
  const start = [];
  const parts = colors.map(() => ({ pos: [], index: [], color: null }));
  const where = [];
  for (let i = 0; i < count; i++) {
    const r = (k) => hash01(hashSeed(name, i), k);
    start.push(Object.freeze([lerp(area[0], area[2], r(1)), lerp(area[1], area[3], r(2)), 2 * Math.PI * r(3)]));
    const c = Math.floor(r(4) * colors.length) % colors.length;
    const part = parts[c];
    const first = part.pos.length / 3;
    const s = 0.5 * size * lerp(0.7, 1.25, r(5));
    const curl = lerp(0.10, 0.34, r(6)) * s;
    const local = [];
    for (const lift of [0.0016, 0]) {
      for (const [x, z] of shape) local.push([x * s, lift + 0.0004 + curl * x * x, z * s]);
      local.push([0, lift + 0.0004, 0]);
    }
    for (const p of local) part.pos.push(...p);
    const mid = first + SEG;
    const low = first + SEG + 1;
    for (let k = 0; k < SEG; k++) {
      const n = (k + 1) % SEG;
      part.index.push(mid, first + n, first + k, low + SEG, low + k, low + n, first + k, first + n, low + k, first + n, low + n, low + k);
    }
    where.push({ c, first, local });
  }
  const meshes = parts.map((part, c) => {
    if (!part.pos.length) return null;
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(part.pos, 3));
    geo.setIndex(part.index);
    geo.computeVertexNormals();
    const m = K.mesh(g, geo, K.mat(colors[c], 0.95, 0));
    m.name = `${name}.${c}`;
    return m;
  });
  function place(i, x, z, turn = 0, lift = 0) {
    const { c, first, local } = where[i];
    const p = meshes[c].geometry.attributes.position;
    const cs = Math.cos(turn);
    const sn = Math.sin(turn);
    for (let k = 0; k < local.length; k++) {
      const [u, v, w] = local[k];
      p.setXYZ(first + k, x + u * cs + w * sn, v + lift, z - u * sn + w * cs);
    }
    p.needsUpdate = true;
  }
  start.forEach(([x, z, turn], i) => place(i, x, z, turn));
  return expose(g, { place }, {}, { kind: 'litter', count, start: Object.freeze(start), size });
}

export const CLEANING_CATALOG = Object.freeze({ createBroom, createLitter });
