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
export function fitBroom(stature) {
  if (typeof stature !== 'number' || !Number.isFinite(stature) || stature < 1.0 || stature > 2.3) {
    throw new RangeError(`fitBroom: expected stature in 1.0 to 2.3 m (got ${stature}; use figure.dims.height for a figure)`);
  }
  return 0.814 * stature;
}

/** Handle length of a dustpan for a stature, both in metres: the grip lies at 0.473 x stature (0.785 m at 1.66 m). */
export function fitDustpan(stature, height = 0.085) {
  if (!(stature > 0.5 && stature < 2.6)) throw new RangeError('fitDustpan: expected a stature in metres');
  if (!(height > 0.025 && height < 0.25)) throw new RangeError('fitDustpan: expected a pan height in metres');
  return 0.473 * stature - height + 0.06;
}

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
 * Long-handled dustpan. Origin in the middle of the lip on the ground, into the pan along +Z, handle upright at the
 * back. Floor, two sides and back are closed solids with thickness; grip `top` lies 6 cm under the end of the handle.
 * `info.floor(z)` gives the height of the inside floor above the ground at depth `z`.
 */
export function createDustpan(K, parent, opts = {}) {
  const { width = 0.25, depth = 0.22, height = 0.085, stick = 0.76 } = opts;
  if (!(width > 0.1 && width < 0.8) || !(depth > 0.08 && depth < 0.6) || !(height > 0.025 && height < 0.25)) {
    throw new RangeError('createDustpan: expected width 0.1 to 0.8 m, depth 0.08 to 0.6 m and height 0.025 to 0.25 m');
  }
  if (!(stick > 0.15 && stick < 1.8)) throw new RangeError('createDustpan: expected a handle length of 0.15 to 1.8 m');
  const g = markDynamic(seat(K.anchor(parent, uid('Dustpan', opts.name)), opts));
  const { name } = g;
  const pan = opts.panMat ?? K.mat('#9BA7AD', 0.48, 0.35);
  const wood = opts.woodMat ?? K.mat('#9A7650', 0.8, 0.02);
  // Pan shell geometry (E: own estimate sized to match commercial standing dustpans, ~25 x 22 x 8.5 cm).
  const t = 0.003; // wall thickness (E: 3 mm solid shell for clean rendering and watertightness)
  const lipTop = 0.0018; // front lip height at z = 0 (E: thin swept edge flush with ground)
  const backTop = 0.0045; // rear inside floor height at z = depth (E: slight inward slope)
  const floor = (z) => lerp(lipTop, backTop, clamp(z / depth));

  // Closed solid prism from two matching convex rings `a` and `b`.
  const prism = (part, a, b, mat) => {
    const n = a.length;
    const pos = [];
    for (const ring of [a, b]) for (const q of ring) pos.push(q[0], q[1], q[2]);
    const idx = [];
    for (let i = 1; i + 1 < n; i++) idx.push(0, i + 1, i, n, n + i, n + i + 1);
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      idx.push(i, j, n + i, j, n + j, n + i);
    }
    const geo = new T.BufferGeometry();
    geo.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    K.ensureOutward(geo);
    const flat = geo.toNonIndexed();
    flat.computeVertexNormals();
    K.applyBoxProjectedUVs(flat, 0.25);
    const m = K.solid(K.mesh(g, flat, mat));
    m.name = `${name}.${part}`;
    return m;
  };

  const hw = 0.5 * width;
  // Floor sits flat on y = 0 under the whole pan; inside rises slightly from a thin lip to the back.
  prism('floor',
    [[-hw, 0, 0], [hw, 0, 0], [hw, 0, depth], [-hw, 0, depth]],
    [[-hw, lipTop, 0], [hw, lipTop, 0], [hw, backTop, depth], [-hw, backTop, depth]],
    pan,
  );
  // Two sides on top of the floor (no coplanar outer overlap): low front flare rising to `height` at the back (E).
  const zLead = Math.min(0.012, 0.1 * depth);
  const zRise = Math.min(0.026, 0.2 * depth);
  const noseH = Math.min(0.030, 0.55 * height);
  const sideProfile = (x) => [
    [x, floor(zLead), zLead],
    [x, noseH, zRise],
    [x, height, depth],
    [x, floor(depth), depth],
  ];
  prism('side.left', sideProfile(-hw), sideProfile(-hw + t), pan);
  prism('side.right', sideProfile(hw - t), sideProfile(hw), pan);
  // Back wall closing the rear of the pan.
  prism('back',
    [[-hw, 0, depth], [hw, 0, depth], [hw, height, depth], [-hw, height, depth]],
    [[-hw, 0, depth + t], [hw, 0, depth + t], [hw, height, depth + t], [-hw, height, depth + t]],
    pan,
  );
  // Socket at the top of the back wall and upright handle (handle radius 0.0105 m per grip spec; socket dimensions E).
  const radius = 0.0105;
  const handleZ = depth - 0.012;
  const sockDrop = Math.min(0.014, 0.3 * height);
  K.cylOn(g, pan, 0, height - sockDrop, handleZ, 0.014, sockDrop + 0.036, 16).name = `${name}.socket`;
  K.cylOn(g, wood, 0, height, handleZ, radius, stick, 14).name = `${name}.handle`;

  const gripY = height + stick - 0.06;
  const grip = { name: 'top', node: gripAnchor(K, g, `${name}.top`, 0, gripY, handleZ, 'power_16'), y: UP, z: BACK, radius, length: 0.1, hands: 1, role: 'operate', handPose: 'power_16' };
  tagAnchors(g, { grips: [grip] });
  return expose(g, {}, {}, { kind: 'dustpan', width, depth, height, stick, floor });
}

/**
 * Dry leaves or scraps on the ground, all in one mesh. `count` pieces over `area` (`[x0, z0, x1, z1]` in metres of the
 * parent). `ground: (x, z) => y` in stage metres lays each piece onto sloped paving. `api.place(i, x, z, turn, lift)`
 * puts one on the ground; `api.put(i, position, quaternion)` sets any 3D place and turn (for heaps and dustpans);
 * `info.start[i]` is `[x, z, turn]`.
 */
export function createLitter(K, parent, opts = {}) {
  const { count = 40, area = [-0.5, -0.5, 0.5, 0.5], size = 0.042, colors = ['#A9743C', '#8C5A33', '#C29149', '#6F5A3A'], ground = null } = opts;
  if (!(count >= 1 && count <= 2000)) throw new RangeError('createLitter: expected 1 to 2000 pieces');
  if (ground != null && typeof ground !== 'function') throw new TypeError('createLitter: expected ground to be a function (x, z) => y');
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
    m.frustumCulled = false;
    return m;
  });
  const baseNormals = meshes.map((m) => (m ? Float32Array.from(m.geometry.attributes.normal.array) : null));
  const turned = new Uint8Array(count);
  const surfaceY = (surface, wx, wz) => {
    const gx = g.position.x;
    const gy = g.position.y;
    const gz = g.position.z;
    const yaw = g.rotation.y;
    if (!gx && !gy && !gz && !yaw) return surface(wx, wz);
    const cs = Math.cos(yaw);
    const sn = Math.sin(yaw);
    return surface(gx + wx * cs + wz * sn, gz - wx * sn + wz * cs) - gy;
  };
  function place(i, x, z, turn = 0, lift = 0, surface = ground) {
    const { c, first, local } = where[i];
    const geo = meshes[c].geometry;
    const p = geo.attributes.position;
    const cs = Math.cos(turn);
    const sn = Math.sin(turn);
    if (surface) {
      for (let k = 0; k < local.length; k++) {
        const [u, v, w] = local[k];
        const wx = x + u * cs + w * sn;
        const wz = z - u * sn + w * cs;
        p.setXYZ(first + k, wx, v + lift + surfaceY(surface, wx, wz), wz);
      }
    } else {
      for (let k = 0; k < local.length; k++) {
        const [u, v, w] = local[k];
        p.setXYZ(first + k, x + u * cs + w * sn, v + lift, z - u * sn + w * cs);
      }
    }
    p.needsUpdate = true;
    // Restore resting vertex normals only if put() previously rotated this piece.
    if (turned[i]) {
      const n = geo.attributes.normal;
      const bn = baseNormals[c];
      for (let k = 0; k < local.length; k++) {
        const b = 3 * (first + k);
        n.setXYZ(first + k, bn[b], bn[b + 1], bn[b + 2]);
      }
      n.needsUpdate = true;
      turned[i] = 0;
    }
  }
  const _pv = new T.Vector3();
  const _pq = new T.Quaternion();
  function put(i, position, quaternion = null) {
    const { c, first, local } = where[i];
    const geo = meshes[c].geometry;
    const p = geo.attributes.position;
    const n = geo.attributes.normal;
    const bn = baseNormals[c];
    const px = Array.isArray(position) ? position[0] : position.x;
    const py = Array.isArray(position) ? position[1] : position.y;
    const pz = Array.isArray(position) ? position[2] : position.z;
    if (!quaternion) _pq.identity();
    else if (Array.isArray(quaternion)) _pq.set(quaternion[0], quaternion[1], quaternion[2], quaternion[3]).normalize();
    else _pq.copy(quaternion).normalize();
    for (let k = 0; k < local.length; k++) {
      const [u, v, w] = local[k];
      _pv.set(u, v, w).applyQuaternion(_pq);
      p.setXYZ(first + k, px + _pv.x, py + _pv.y, pz + _pv.z);
      const b = 3 * (first + k);
      _pv.set(bn[b], bn[b + 1], bn[b + 2]).applyQuaternion(_pq);
      n.setXYZ(first + k, _pv.x, _pv.y, _pv.z);
    }
    p.needsUpdate = true;
    n.needsUpdate = true;
    turned[i] = 1;
  }
  start.forEach(([x, z, turn], i) => place(i, x, z, turn));
  return expose(g, { place, put }, {}, { kind: 'litter', count, start: Object.freeze(start), size });
}

export const CLEANING_CATALOG = Object.freeze({ createBroom, createDustpan, createLitter });
