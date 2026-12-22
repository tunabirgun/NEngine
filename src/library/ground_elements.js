/**
 * NEngine Terrain Forms: Dunes, Snow Blankets, Scree & Rock Strata
 *
 * Ground shapes that obey the angle of repose. Fine wind ripples on sand are a material
 * response (`createSurfaceWeather`), because they are a few centimetres long; dunes, scree,
 * and bedding planes are real geometry.
 */

import * as T from '../core/three.js';
import { clamp, hash2 } from '../core/math.js';
import { REPOSE_ANGLE } from '../kinematics/fallout.js';
import { tagFurniture } from '../validation/spatial_tags.js';
import { expose, seat, solidSpan, uid } from './common.js';

const DEG = Math.PI / 180;
const smooth = (a, b, x) => {
  const u = clamp((x - a) / (b - a));
  return u * u * (3 - 2 * u);
};

// Smooth value field in [0, 1] with the period of one unit cell.
function field(x, z, seed) {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const u = fx * fx * fx * (fx * (fx * 6 - 15) + 10);
  const v = fz * fz * fz * (fz * (fz * 6 - 15) + 10);
  const a = hash2(ix, iz, seed) * (1 - u) + hash2(ix + 1, iz, seed) * u;
  const b = hash2(ix, iz + 1, seed) * (1 - u) + hash2(ix + 1, iz + 1, seed) * u;
  return a * (1 - v) + b * v;
}

/** Closed block whose top follows `heightAt(x, z)`; sides and base are flat. */
function heightBlock(width, length, nx, nz, heightAt, base) {
  const pos = [];
  const idx = [];
  const at = (ix, iz) => {
    const x = (ix / nx - 0.5) * width;
    const z = (iz / nz - 0.5) * length;
    return [x, heightAt(x, z), z];
  };
  for (let iz = 0; iz <= nz; iz++) for (let ix = 0; ix <= nx; ix++) pos.push(...at(ix, iz));
  for (let iz = 0; iz < nz; iz++) for (let ix = 0; ix < nx; ix++) {
    const a = iz * (nx + 1) + ix;
    idx.push(a, a + nx + 1, a + 1, a + 1, a + nx + 1, a + nx + 2);
  }
  const wall = (list, flip) => {
    const start = pos.length / 3;
    for (const [ix, iz] of list) {
      const p = at(ix, iz);
      pos.push(...p, p[0], base, p[2]);
    }
    for (let i = 0; i + 1 < list.length; i++) {
      const a = start + i * 2;
      if (flip) idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3);
      else idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  };
  const xs = Array.from({ length: nx + 1 }, (_, i) => i);
  const zs = Array.from({ length: nz + 1 }, (_, i) => i);
  wall(xs.map((i) => [i, nz]), true);
  wall(xs.map((i) => [i, 0]), false);
  wall(zs.map((i) => [nx, i]), false);
  wall(zs.map((i) => [0, i]), true);
  // The base shares the wall's edge points, so the solid closes without gaps.
  const start = pos.length / 3;
  const rim = [...xs.map((i) => [i, 0]), ...zs.slice(1).map((i) => [nx, i]), ...xs.slice(0, -1).reverse().map((i) => [i, nz]), ...zs.slice(1, -1).reverse().map((i) => [0, i])];
  pos.push(0, base, 0);
  for (const [ix, iz] of rim) {
    const p = at(ix, iz);
    pos.push(p[0], base, p[2]);
  }
  for (let i = 0; i < rim.length; i++) idx.push(start, start + 1 + i, start + 1 + ((i + 1) % rim.length));
  const g = new T.BufferGeometry();
  g.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** Steepest slope in degrees of a height function over a rectangle. */
export function steepestSlope(heightAt, width, length, step = 0.04) {
  let worst = 0;
  for (let x = -width / 2 + step; x < width / 2 - step; x += step) {
    for (let z = -length / 2 + step; z < length / 2 - step; z += step) {
      const gx = (heightAt(x + step, z) - heightAt(x - step, z)) / (2 * step);
      const gz = (heightAt(x, z + step) - heightAt(x, z - step)) / (2 * step);
      worst = Math.max(worst, Math.hypot(gx, gz));
    }
  }
  return Math.atan(worst) / DEG;
}

/**
 * Sand dunes shaped by one wind: a long gentle windward slope, a crest, and a slip face at
 * the angle of repose. `crescent` bends the crest so horns point downwind.
 */
export function createDuneField(K, parent, opts = {}) {
  const fn = 'createDuneField';
  const { width = 9, length = 6.6, height = 0.85, windward = 11, slip = REPOSE_ANGLE.dry_sand, crescent = 0.05, dunes = 2, base = -0.35, color = '#C2A274', seed = 1, detail = 1 } = opts;
  if (!(height > 0) || !(windward > 2 && windward < slip) || !(slip <= 45)) throw new RangeError(`${fn}: need height > 0 and 2 < windward < slip <= 45 degrees`);
  const name = uid('DuneField', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  // Slopes are held a little under the limits so rounding at the crest never exceeds them.
  const up = Math.tan(windward * DEG);
  const down = Math.tan((slip - 1.2) * DEG);
  const span = height / up + height / down;
  const forms = Array.from({ length: dunes }, (_, i) => ({
    crest: -width / 2 + (i + 0.62) * Math.max(span * 0.93, width / dunes) - 0.2 * hash2(i, 3, seed),
    z: (hash2(i, 5, seed) - 0.5) * length * 0.35,
    tall: height * (i === 0 ? 1 : 0.62 + 0.2 * hash2(i, 7, seed)),
  }));
  const single = (f, x, z) => {
    const c = z - f.z;
    const crest = f.crest + crescent * c * c * 1.0;
    const tall = Math.max(0, f.tall * (1 - (c / (length * 0.92)) ** 2));
    const s = x - crest;
    return s < 0 ? tall + s * up * 0.94 : tall - s * down * 0.985;
  };
  const round = 0.035;
  function heightAt(x, z) {
    let h = 0.02;
    for (const f of forms) {
      // A smooth maximum joins dunes and floor without exceeding either slope.
      const b = single(f, x, z);
      const d = (h - b) / round;
      h = d > 12 ? h : d < -12 ? b : b + round * Math.log1p(Math.exp(d));
    }
    return h;
  }
  const material = K.mat(color, 0.95, 0, { unique: true });
  material.name = 'duneSand';
  const mesh = K.mesh(g, heightBlock(width, length, Math.round(120 * detail), Math.round(64 * detail), heightAt, base), material);
  mesh.name = `${name}.sand`;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.userData.nxSurfaceWeather = 'sand';
  const top = forms.reduce((m, f) => Math.max(m, f.tall), 0);
  tagFurniture(g, { id: name, kind: 'terrain', solids: [solidSpan('dune', -width / 2, width / 2, base, top, -length / 2, length / 2)], grounded: true, corridorExempt: true });
  return expose(g, { heightAt }, {}, { kind: 'dunes', width, length, height, windward, slip, crests: forms.map((f) => f.crest), sand: mesh });
}

/**
 * Snow lying on a flat top: rounded at the edges, faintly uneven, thickness set by
 * `api.setDepth(metres)`.
 *
 *   lie   'cap' thickens in place, for benches, walls, and tables; 'ground' rises out of a
 *         solid floor, so the first snow shows as patches that grow together
 */
export function createSnowBlanket(K, parent, opts = {}) {
  const { width = 2, length = 1, x = 0, y = 0, z = 0, yaw = 0, seed = 1, color = '#E6EBEF', maxDepth = 0.12, uneven = 0.22, lie = 'cap' } = opts;
  if (lie !== 'cap' && lie !== 'ground') throw new RangeError(`createSnowBlanket: lie must be 'cap' or 'ground' (got "${String(lie)}")`);
  if (!(width > 0.02) || !(length > 0.02) || !(maxDepth > 0)) throw new RangeError('createSnowBlanket: width, length, and maxDepth must be positive');
  const name = uid('SnowBlanket', opts.name);
  const g = seat(K.dynamic(parent, name), { x, y, z, yaw });
  const RISE = 0.035;
  const small = Math.min(width, length);
  const edge = Math.min(0.42 * small, 0.10);
  const heightAt = (px, pz) => {
    const d = Math.min(width / 2 - Math.abs(px), length / 2 - Math.abs(pz));
    const r = clamp(d / edge);
    // Quarter-round shoulder: snow bulges, it does not taper to a knife edge.
    const shoulder = Math.sqrt(Math.max(0, 1 - (1 - r) ** 2));
    const h = 0.12 + (0.88 - uneven + uneven * field(px * 0.9 + 7, pz * 0.9 + 3, seed)) * shoulder;
    return lie === 'cap' ? h : (h - 1) * RISE;
  };
  const cells = (s) => clamp(Math.round(s / (edge / 4)), 8, 110);
  const material = K.mat(color, 0.9, 0, { unique: true });
  material.name = 'snow';
  const mesh = K.mesh(g, heightBlock(width, length, cells(width), cells(length), heightAt, lie === 'cap' ? 0 : -(maxDepth + RISE)), material);
  mesh.name = `${name}.snow`;
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  Object.assign(mesh.userData, { nxNoBake: true, nxNoCollide: true });
  function setDepth(depth) {
    const d = clamp(depth, 0, maxDepth);
    mesh.visible = d > 0.0006;
    if (lie === 'cap') mesh.scale.y = Math.max(1e-4, d);
    else mesh.position.y = d;
    return g;
  }
  setDepth(opts.depth ?? 0.05);
  return expose(g, { setDepth }, {}, { kind: 'snow_blanket', width, length, maxDepth });
}

// Angular stone: a coarse solid with planar faces and hashed proportions.
function stoneGeometry(variant, seed) {
  const g = new T.IcosahedronGeometry(1, 0);
  const p = g.attributes.position;
  const key = (i) => Math.round(p.getX(i) * 97) * 7919 + Math.round(p.getY(i) * 97) * 104729 + Math.round(p.getZ(i) * 97);
  for (let i = 0; i < p.count; i++) {
    const k = key(i);
    const r = 0.74 + 0.42 * hash2(k, variant, seed);
    p.setXYZ(i, p.getX(i) * r * 1.18, p.getY(i) * r * 0.70, p.getZ(i) * r * 0.94);
  }
  g.computeVertexNormals();
  g.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(p.count * 2), 2));
  return g;
}

/**
 * Scree: a fan of angular stones lying at the angle of repose of gravel, coarse at the foot
 * and fine near the top, because big stones roll furthest.
 */
export function createScree(K, parent, opts = {}) {
  const { width = 4, height = 1.5, angle = REPOSE_ANGLE.gravel, count = 260, seed = 1, colors = ['#7D7468', '#6A6359', '#8D8375'] } = opts;
  if (!(angle > 5 && angle <= REPOSE_ANGLE.crushed_stone)) throw new RangeError('createScree: angle must be within (5, 45] degrees');
  if (!Number.isInteger(count) || count < 8 || count > 1200) throw new RangeError('createScree: count must be an integer in [8, 1200]');
  const name = uid('Scree', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const slope = Math.tan(angle * DEG);
  const run = height / slope;
  // The fan spreads as it descends: a half cone against a back wall at z = 0.
  const heightAt = (x, z) => Math.max(0, height * (1 - Math.hypot(x / (width / 2 / run), z) / run));
  const bodyMat = K.mat(colors[0], 0.95, 0, { unique: true });
  const rows = 18;
  const around = 36;
  const pos = [0, height - 0.03, 0];
  const idx = [];
  for (let i = 1; i <= rows; i++) for (let j = 0; j <= around; j++) {
    const a = (j / around) * Math.PI;
    const r = (i / rows) * run;
    pos.push(Math.cos(a) * r * (width / 2 / run), Math.max(0, height * (1 - r / run) - 0.03), Math.sin(a) * r);
  }
  const w = around + 1;
  for (let j = 0; j < around; j++) idx.push(0, 1 + j + 1, 1 + j);
  for (let i = 0; i < rows - 1; i++) for (let j = 0; j < around; j++) {
    const a = 1 + i * w + j;
    idx.push(a, a + 1, a + w, a + 1, a + w + 1, a + w);
  }
  const fan = new T.BufferGeometry();
  fan.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
  fan.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array((pos.length / 3) * 2), 2));
  fan.setIndex(idx);
  fan.computeVertexNormals();
  const bodyMesh = K.mesh(g, fan, bodyMat);
  bodyMesh.name = `${name}.fan`;
  bodyMesh.receiveShadow = true;
  bodyMesh.userData.nxOpen = 'terrain';

  const variants = 3;
  const m = new T.Matrix4();
  const q = new T.Quaternion();
  const e = new T.Euler();
  const p = new T.Vector3();
  const s = new T.Vector3();
  const tint = new T.Color();
  const per = Math.ceil(count / variants);
  for (let v = 0; v < variants; v++) {
    const material = K.mat('#FFFFFF', 0.92, 0, { unique: true });
    material.flatShading = true;
    material.name = 'screeStone';
    const mesh = new T.InstancedMesh(stoneGeometry(v, seed), material, per);
    for (let i = 0; i < per; i++) {
      const u = Math.sqrt((i + 0.5) / per);
      const a = Math.PI * hash2(i, 11 + v, seed);
      const r = u * run;
      const x = Math.cos(a) * r * (width / 2 / run);
      const z = Math.sin(a) * r;
      const size = (0.025 + 0.085 * u ** 2.2) * (0.7 + 0.6 * hash2(i, 13 + v, seed));
      e.set((hash2(i, 17 + v, seed) - 0.5) * 0.9 + Math.sin(a) * angle * DEG, 6.28 * hash2(i, 19 + v, seed), (hash2(i, 23 + v, seed) - 0.5) * 0.9, 'YXZ');
      m.compose(p.set(x, heightAt(x, z) + 0.18 * size, z), q.setFromEuler(e), s.setScalar(size));
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, tint.set(colors[(i + v) % colors.length]));
    }
    mesh.name = `${name}.stones.${v}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.userData.nxNoBake = true;
    mesh.userData.nxNoCollide = true;
    g.add(mesh);
  }
  tagFurniture(g, { id: name, kind: 'terrain', solids: [solidSpan('scree', -width / 2, width / 2, 0, height, 0, run)], grounded: true, corridorExempt: true });
  return expose(g, { heightAt }, {}, { kind: 'scree', width, height, angle, run, count: per * variants });
}

/**
 * Bedded rock face: hard beds stand proud, soft beds weather back, all dipping together.
 */
export function createRockStrata(K, parent, opts = {}) {
  const { width = 4, height = 2.4, depth = 1.2, beds = 19, dip = 5, seed = 1, colors = ['#8E7F6B', '#6F6456', '#A29077'] } = opts;
  if (!Number.isInteger(beds) || beds < 2 || beds > 40) throw new RangeError('createRockStrata: beds must be an integer in [2, 40]');
  if (!(Math.abs(dip) <= 20)) throw new RangeError('createRockStrata: dip must be within 20 degrees');
  const name = uid('RockStrata', opts.name);
  const g = seat(K.anchor(parent, name), opts);
  const weights = Array.from({ length: beds }, (_, i) => 0.30 + 2.1 * hash2(i, 3, seed) ** 3);
  const total = weights.reduce((a, b) => a + b, 0);
  const steps = 72;
  // Relief shared by every bed: buttresses and hollows, plus a few upright joints.
  const joints = Array.from({ length: 6 }, (_, i) => (i + 0.2 + 0.6 * hash2(i, 41, seed)) / 6);
  const relief = (u) => {
    let cut = 0;
    for (const j of joints) cut = Math.max(cut, 1 - Math.abs(u - j) / 0.012);
    return 0.42 * field(u * 3.1 + 2, 1.7, seed) + 0.16 * field(u * 7.7, 4.1, seed) + 0.09 * Math.max(0, cut);
  };
  let y = 0;
  const thickness = [];
  for (let i = 0; i < beds; i++) {
    const t = (weights[i] / total) * height;
    thickness.push(t);
    const hard = hash2(i, 9, seed) > 0.42;
    const front = (u) => depth / 2 - (hard ? 0.0 : 0.07) - relief(u) - 0.09 * field(u * 5.4 + i * 3.7, i * 1.3, seed) - 0.03 * field(u * 17.1, i * 2.1 + 5, seed) - 0.22 * (i / beds);
    const lift = (x) => y + x * Math.tan(dip * DEG) + 0.5 * width * Math.abs(Math.tan(dip * DEG));
    const bevel = Math.min(0.35 * t, 0.03);
    const pos = [];
    const idx = [];
    // Cross-section of a bed: back, bottom, bevelled front, top.
    const section = (x) => {
      const f = front(x / width + 0.5);
      const b = lift(x);
      const bottom = i === 0 ? 0 : b;
      return [[-depth / 2, bottom], [f - bevel, bottom], [f, bottom + bevel], [f, b + t - bevel], [f - bevel, b + t], [-depth / 2, b + t]];
    };
    for (let s = 0; s <= steps; s++) {
      const x = (s / steps - 0.5) * width;
      for (const [zz, yy] of section(x)) pos.push(x, yy, zz);
    }
    const n = 6;
    for (let s = 0; s < steps; s++) for (let q = 0; q < n; q++) {
      const a = s * n + q;
      const b = s * n + ((q + 1) % n);
      idx.push(a, a + n, b, b, a + n, b + n);
    }
    for (let q = 1; q < n - 1; q++) idx.push(0, q, q + 1, steps * n, steps * n + q + 1, steps * n + q);
    const bed = new T.BufferGeometry();
    bed.setAttribute('position', new T.Float32BufferAttribute(pos, 3));
    bed.setIndex(idx);
    const flat = bed.toNonIndexed();
    flat.computeVertexNormals();
    flat.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(flat.attributes.position.count * 2), 2));
    K.ensureOutward(flat);
    flat.computeVertexNormals();
    const mesh = K.mesh(g, flat, K.mat(colors[hard ? (hash2(i, 15, seed) > 0.5 ? 0 : 2) : 1], 0.94, 0));
    mesh.name = `${name}.bed.${i}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    y += t;
  }
  const rise = width * Math.abs(Math.tan(dip * DEG));
  tagFurniture(g, { id: name, kind: 'terrain', solids: [solidSpan('rock', -width / 2, width / 2, 0, height + rise, -depth / 2, depth / 2)], grounded: true, corridorExempt: true });
  return expose(g, {}, {}, { kind: 'strata', width, height, depth, beds, dip, thickness });
}
