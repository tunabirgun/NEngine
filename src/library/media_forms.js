/**
 * NEngine Media Forms: shared shapes for screens, devices and written media
 *
 *   roundedOutline, loft, ringLoft, faceplate   closed solids for casings, bezels and tube faces
 *   createSection                               prism whose cross-section is rewritten every frame
 *   createQuadLayer                             bounded quads for luminous shapes, print and ink
 *   createLeaf, leafCurl                        one sheet bent out of a gutter, never stretched
 *
 * Every dynamic form owns its buffers from construction; its setters allocate nothing and write
 * the whole buffer, so a vertex digest depends only on the current state.
 */

import * as T from '../core/three.js';
import { clamp, lerp } from '../core/math.js';
import { evalConicalPagePoint, evalConicalPageSchedule } from '../kinematics/index.js';

const PI = Math.PI;
const HALF = PI / 2;

/** Marks a mesh whose vertices follow the frame: digested, never merged, never collided with. */
export function markLive(mesh, { collide = false, open = null } = {}) {
  mesh.userData.nxDynamicGeometry = true;
  mesh.userData.nxNoBake = true;
  if (!collide) mesh.userData.nxNoCollide = true;
  if (open) mesh.userData.nxOpen = open;
  mesh.frustumCulled = false;
  return mesh;
}

/** Area-weighted vertex normals of an indexed buffer, written in place. */
export function recomputeNormals(geometry) {
  const p = geometry.attributes.position.array;
  const n = geometry.attributes.normal.array;
  const idx = geometry.index.array;
  n.fill(0);
  for (let i = 0; i < idx.length; i += 3) {
    const a = idx[i] * 3, b = idx[i + 1] * 3, c = idx[i + 2] * 3;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx;
    n[a] += x; n[a + 1] += y; n[a + 2] += z;
    n[b] += x; n[b + 1] += y; n[b + 2] += z;
    n[c] += x; n[c + 1] += y; n[c + 2] += z;
  }
  for (let i = 0; i < n.length; i += 3) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]);
    if (l > 1e-20) { n[i] /= l; n[i + 1] /= l; n[i + 2] /= l; } else { n[i] = 0; n[i + 1] = 0; n[i + 2] = 1; }
  }
  geometry.attributes.normal.needsUpdate = true;
}

function buffer(vertices, index, { colors = false } = {}) {
  const geo = new T.BufferGeometry();
  const add = (name, size) => {
    const attr = new T.BufferAttribute(new Float32Array(vertices * size), size);
    attr.setUsage(T.THREE.DynamicDrawUsage);
    geo.setAttribute(name, attr);
    return attr.array;
  };
  add('position', 3);
  add('normal', 3);
  add('uv', 2);
  if (colors) add('color', 3);
  geo.setIndex(new T.BufferAttribute(vertices > 65535 ? new Uint32Array(index) : new Uint16Array(index), 1));
  return geo;
}

// ── Static solids ────────────────────────────────────────────────────────────

/**
 * Counter-clockwise outline of a rounded rectangle as `[x, y]` pairs. Every outline with the same
 * `steps` and `sides` has the same number of points in the same order, so any two can be lofted
 * together. `sides` adds points along each straight edge, for outlines laid on a curved surface.
 */
export function roundedOutline(w, h, r = 0, steps = 6, cx = 0, cy = 0, sides = 0) {
  const c = clamp(r, 0, Math.min(w, h) / 2);
  const out = [];
  for (let q = 0; q < 4; q++) {
    const sx = q === 0 || q === 3 ? 1 : -1;
    const sy = q < 2 ? 1 : -1;
    for (let i = 0; i <= steps; i++) {
      const a = (q + i / steps) * HALF;
      out.push([cx + sx * (w / 2 - c) + c * Math.cos(a), cy + sy * (h / 2 - c) + c * Math.sin(a)]);
    }
    // On toward the start of the next corner.
    const [ax, ay] = out[out.length - 1];
    const bx = cx + (q === 0 || q === 1 ? -1 : 1) * (q % 2 ? w / 2 : w / 2 - c), by = cy + (q === 0 || q === 3 ? 1 : -1) * (q % 2 ? h / 2 - c : h / 2);
    for (let i = 1; i <= sides; i++) out.push([lerp(ax, bx, i / (sides + 1)), lerp(ay, by, i / (sides + 1))]);
  }
  return out;
}

const sectionPoints = (s, steps) => (s.outline || roundedOutline(s.w, s.h, s.r ?? 0, s.steps ?? steps, s.cx ?? 0, s.cy ?? 0)).map(([x, y]) => [x, y, s.z]);

function finishSolid(K, parent, material, positions, index, crease, uvScale) {
  let geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.Float32BufferAttribute(positions, 3));
  geo.setIndex(index);
  geo = T.toCreasedNormals(geo, crease);
  geo.setAttribute('uv', new T.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 2), 2));
  K.applyBoxProjectedUVs(geo, uvScale);
  K.ensureOutward(geo);
  return K.solid(K.mesh(parent, geo, material));
}

/** Closed solid through convex `sections` `{ z, w, h, r, cx, cy }` (or `{ z, outline }`), z rising. */
export function loft(K, parent, material, sections, { steps = 6, crease = 0.6, uvScale = 1 } = {}) {
  const rings = sections.map((s) => sectionPoints(s, steps));
  const n = rings[0].length;
  const pos = [];
  const idx = [];
  for (const ring of rings) for (const p of ring) pos.push(...p);
  for (let k = 0; k + 1 < rings.length; k++) {
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = k * n + i, b = k * n + j, c = a + n, d = b + n;
      idx.push(a, b, d, a, d, c);
    }
  }
  for (const [k, flip] of [[0, true], [rings.length - 1, false]]) {
    const centre = pos.length / 3;
    const sum = rings[k].reduce((s, p) => [s[0] + p[0] / n, s[1] + p[1] / n], [0, 0]);
    pos.push(sum[0], sum[1], rings[k][0][2]);
    for (let i = 0; i < n; i++) {
      const a = k * n + i, b = k * n + ((i + 1) % n);
      idx.push(centre, flip ? b : a, flip ? a : b);
    }
  }
  return finishSolid(K, parent, material, pos, idx, crease, uvScale);
}

/** Closed ring solid through `sections` visited in a loop: outer back, outer front, inner front, inner back. */
export function ringLoft(K, parent, material, sections, { steps = 6, crease = 0.6, uvScale = 1 } = {}) {
  const rings = sections.map((s) => sectionPoints(s, steps));
  const n = rings[0].length;
  const pos = [];
  const idx = [];
  for (const ring of rings) for (const p of ring) pos.push(...p);
  for (let k = 0; k < rings.length; k++) {
    const next = ((k + 1) % rings.length) * n;
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n;
      const a = k * n + i, b = k * n + j, c = next + i, d = next + j;
      idx.push(a, b, d, a, d, c);
    }
  }
  return finishSolid(K, parent, material, pos, idx, crease, uvScale);
}

/**
 * Front surface of a display about the centre of its lit area: `depth(x, y)` is zero in the
 * middle and falls to `-sagitta` at the corner of the `w` by `h` area.
 */
export function screenSurface(curve, sagitta, w, h) {
  if (curve === 'flat' || !(sagitta > 0)) return { radius: Infinity, depth: () => 0 };
  const reach = curve === 'sphere' ? Math.hypot(w, h) / 2 : w / 2;
  const radius = (reach * reach + sagitta * sagitta) / (2 * sagitta);
  const cap = (d2) => Math.sqrt(Math.max(0, radius * radius - d2)) - radius;
  return { radius, depth: curve === 'sphere' ? (x, y) => cap(x * x + y * y) : (x) => cap(x * x) };
}

/** Closed glass plate with a curved front, `back` metres behind the centre of that front. */
export function faceplate(K, parent, material, surface, { w, h, r, back, rings = 7, steps = 6, sides = 0 }) {
  const outline = roundedOutline(w, h, r, steps, 0, 0, sides);
  const n = outline.length;
  const pos = [0, 0, 0];
  const idx = [];
  for (let k = 1; k <= rings; k++) for (const [x, y] of outline) pos.push((x * k) / rings, (y * k) / rings, surface.depth((x * k) / rings, (y * k) / rings));
  const at = (k, i) => (k === 0 ? 0 : 1 + (k - 1) * n + (i % n));
  for (let k = 0; k < rings; k++) {
    for (let i = 0; i < n; i++) {
      if (k > 0) idx.push(at(k, i), at(k + 1, i), at(k + 1, i + 1), at(k, i), at(k + 1, i + 1), at(k, i + 1));
      else idx.push(0, at(1, i), at(1, i + 1));
    }
  }
  const rear = pos.length / 3;
  for (const [x, y] of outline) pos.push(x, y, -back);
  pos.push(0, 0, -back);
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    idx.push(at(rings, i), rear + i, rear + j, at(rings, i), rear + j, at(rings, i + 1), rear + n, rear + j, rear + i);
  }
  return finishSolid(K, parent, material, pos, idx, 0.6, 1);
}

// ── Dynamic prism ────────────────────────────────────────────────────────────

/**
 * Closed prism between two paths of `n` points in the local XY plane, `lower` and `upper`, drawn
 * from `z0` to `z1`. Fill both paths, then call `write`. `mirror` is for sections whose lower path
 * runs right to left. With `spans` the same section repeats along z, as spine bands do.
 */
export function createSection(K, parent, name, material, n, { mirror = false, spans = 1, collide = true } = {}) {
  const lower = new Float64Array(n * 2);
  const upper = new Float64Array(n * 2);
  // Separate vertices per face keep the edges crisp: lower, upper, start, end, two caps.
  const each = n * 8 + 8;
  const index = [];
  const quad = (a, b, c, d) => (mirror ? index.push(a, c, b, a, d, c) : index.push(a, b, c, a, c, d));
  for (let s = 0; s < spans; s++) {
    const o = s * each;
    for (let i = 0; i + 1 < n; i++) {
      const a = o + i * 2, b = o + n * 2 + i * 2;
      quad(a, a + 2, a + 3, a + 1);
      quad(b + 1, b + 3, b + 2, b);
      const front = o + n * 4 + i * 2, rear = o + n * 6 + i * 2;
      quad(front, front + 2, front + 3, front + 1);
      quad(rear + 1, rear + 3, rear + 2, rear);
    }
    const e = o + n * 8;
    quad(e, e + 1, e + 3, e + 2);
    quad(e + 4, e + 5, e + 6, e + 7);
  }
  const geo = buffer(each * spans, index);
  const mesh = markLive(K.solid(K.mesh(parent, geo, material)), { collide });
  mesh.name = name;
  const pos = geo.attributes.position.array;
  const uv = geo.attributes.uv.array;
  let at = 0;
  const put = (path, i, z) => {
    pos[at * 3] = path[i * 2];
    pos[at * 3 + 1] = path[i * 2 + 1];
    pos[at * 3 + 2] = z;
    uv[at * 2] = path[i * 2] + path[i * 2 + 1];
    uv[at * 2 + 1] = z;
    at++;
  };
  function write(z0, z1, span = 0) {
    at = span * each;
    for (let i = 0; i < n; i++) { put(lower, i, z0); put(lower, i, z1); }
    for (let i = 0; i < n; i++) { put(upper, i, z0); put(upper, i, z1); }
    for (let i = 0; i < n; i++) { put(lower, i, z1); put(upper, i, z1); }
    for (let i = 0; i < n; i++) { put(lower, i, z0); put(upper, i, z0); }
    put(lower, 0, z0); put(lower, 0, z1); put(upper, 0, z0); put(upper, 0, z1);
    put(lower, n - 1, z0); put(upper, n - 1, z0); put(upper, n - 1, z1); put(lower, n - 1, z1);
    if (span === spans - 1) {
      geo.attributes.position.needsUpdate = true;
      geo.attributes.uv.needsUpdate = true;
      recomputeNormals(geo);
    }
  }
  return { mesh, lower, upper, write };
}

// ── Quads ────────────────────────────────────────────────────────────────────

/**
 * Up to `capacity` coloured quads in one draw call. Between `begin` and `end`, each `push` adds the
 * quad held in `corners` (counter-clockwise) and `tone`; the unused tail is zeroed and quads past
 * the capacity are dropped. The scratch keeps numbers out of argument lists, so nothing is boxed.
 */
export function createQuadLayer(K, parent, name, material, capacity) {
  const index = new Array(capacity * 6);
  for (let i = 0; i < capacity; i++) {
    const v = i * 4, k = i * 6;
    index[k] = v; index[k + 1] = v + 1; index[k + 2] = v + 2;
    index[k + 3] = v; index[k + 4] = v + 2; index[k + 5] = v + 3;
  }
  const geo = buffer(capacity * 4, index, { colors: true });
  geo.attributes.normal.array.forEach((_, i, a) => { a[i] = i % 3 === 2 ? 1 : 0; });
  const mesh = markLive(K.mesh(parent, geo, material), { open: 'overlay' });
  mesh.name = name;
  mesh.userData.nxNoShadow = true;
  const pos = geo.attributes.position.array;
  const col = geo.attributes.color.array;
  const corners = new Float64Array(12);
  const tone = new Float64Array(3);
  let used = 0;
  let before = capacity;
  return {
    mesh,
    capacity,
    /** Scratch the caller fills before `push`: four corners and one colour. */
    corners,
    tone,
    get quads() { return used; },
    begin() { used = 0; },
    push() {
      if (used >= capacity) return;
      const o = used * 12;
      for (let i = 0; i < 12; i++) pos[o + i] = corners[i];
      for (let i = 0; i < 12; i += 3) { col[o + i] = tone[0]; col[o + i + 1] = tone[1]; col[o + i + 2] = tone[2]; }
      used++;
    },
    end() {
      if (before > used) { pos.fill(0, used * 12, before * 12); col.fill(0, used * 12, before * 12); }
      before = used;
      geo.setDrawRange(0, used * 6);
      geo.attributes.position.needsUpdate = true;
      geo.attributes.color.needsUpdate = true;
      mesh.visible = used > 0;
    },
  };
}

/** Loads a colour into a quad layer's scratch. */
export function setTone(layer, color) {
  layer.tone[0] = color.r; layer.tone[1] = color.g; layer.tone[2] = color.b;
}

/** Loads a bar lying in the XZ plane at height `y`, `h` deep about `z`, facing +Y. */
export function setBar(layer, x0, x1, y, z, h) {
  const v = layer.corners;
  v[0] = x0; v[1] = y; v[2] = z + h / 2;
  v[3] = x1; v[4] = y; v[5] = z + h / 2;
  v[6] = x1; v[7] = y; v[8] = z - h / 2;
  v[9] = x0; v[10] = y; v[11] = z - h / 2;
}

// ── One turning leaf ─────────────────────────────────────────────────────────

/** Length over which a sheet held at one edge bends under its own weight, (D / sigma g)^(1/3). */
export const bendingLength = (stiffness, grammage) => Math.cbrt(stiffness / (grammage * 9.80665));

/**
 * Smallest cone half-angle a leaf reaches in its turn. Soft paper curls more than board: the
 * angle grows with bending length over leaf width and meets the page-turn model's own default of
 * 0.62 rad at the 212 mm, 80 g/m^2 leaf that model was tuned on.
 */
export function leafCurl(stiffness, grammage, width) {
  const reference = bendingLength(3.8e-4, 0.08) / 0.212;
  const ratio = bendingLength(stiffness, grammage) / width;
  return clamp(Math.atan((Math.tan(0.62) * ratio) / reference), 0.25, HALF - 0.05);
}

const DEFAULT_CURL = 0.62;

/**
 * A single sheet bound along local Z, in the plane of the spine: +X toward the right-hand page,
 * +Y out of the book. It leaves the gutter at `rise` (radians from +X), bends through a circular
 * arc of the shoulder, then follows the conical page-turn model. Both parts are developable, so
 * the sheet keeps its size at every progress.
 *
 * `pose(progress, shape)` with `shape = { x, y, rise, right, left, arcRight, arcLeft }`: gutter
 * position, resting directions of the two pages and the arc length spent in each shoulder.
 */
export function createLeaf(K, parent, name, material, { width, height, curl = DEFAULT_CURL, segArc = 6, segU = 14, segV = 12 }) {
  const cols = segArc + segU + 1;
  const rows = segV + 1;
  const index = [];
  for (let v = 0; v < segV; v++) {
    for (let u = 0; u + 1 < cols; u++) {
      const a = v * cols + u;
      index.push(a, a + 1, a + cols + 1, a, a + cols + 1, a + cols);
    }
  }
  const geo = buffer(cols * rows, index);
  const uv = geo.attributes.uv.array;
  const mesh = markLive(K.mesh(parent, geo, material), { open: 'sheet' });
  mesh.name = name;
  const pos = geo.attributes.position.array;
  const cone = { width, height };
  const point = [0, 0, 0];
  const schedule = { theta: HALF, rho: 0, apexY: -height };
  const s = { theta: HALF, turn: 0, apexY: -height, arc: 0, x: 0, y: 0, rise: HALF, jx: 0, jy: 0 };

  /** Fixes the leaf's shape for raw cone parameters; `theta` is given for the reference leaf. */
  function shapeFor(theta, rho, apexY, shape) {
    // Rescale the cone angle from the reference leaf to this one.
    const depth = clamp((HALF - theta) / (HALF - DEFAULT_CURL), 0, 1);
    const own = HALF - (HALF - curl) * depth;
    const w = clamp(rho / PI, 0, 1);
    s.theta = own;
    s.apexY = apexY;
    s.x = shape.x;
    s.y = shape.y;
    s.rise = shape.rise;
    s.arc = lerp(shape.arcRight, shape.arcLeft, w);
    cone.width = width - s.arc;
    // The curl reaches ahead of the spine line, so stop the sweep where its edge meets the page.
    let ahead = 0;
    for (let i = 1; i <= 4; i++) {
      for (let j = 0; j <= 4; j++) {
        evalConicalPagePoint(i / 4, j / 4, own, 0, apexY, cone, point);
        ahead = Math.max(ahead, Math.atan2(point[2], point[0]));
      }
    }
    s.turn = Math.min(shape.right + w * (shape.left - shape.right), shape.left - ahead);
    s.turn = Math.max(s.turn, shape.right);
    arcPoint(s.arc, point);
    s.jx = point[0];
    s.jy = point[1];
  }

  // Point at distance `l` along the shoulder arc.
  function arcPoint(l, out) {
    const bend = s.turn - s.rise;
    if (s.arc < 1e-9 || Math.abs(bend) < 1e-9) {
      out[0] = s.x + l * Math.cos(s.rise);
      out[1] = s.y + l * Math.sin(s.rise);
    } else {
      const a = s.rise + (bend * l) / s.arc;
      const r = s.arc / bend;
      out[0] = s.x + r * (Math.sin(a) - Math.sin(s.rise));
      out[1] = s.y - r * (Math.cos(a) - Math.cos(s.rise));
    }
    return out;
  }

  /** Point of the sheet at `l` metres from the gutter and `v` in [0, 1] from foot to head. */
  function pointAt(l, v, out) {
    if (l <= s.arc) {
      arcPoint(l, out);
      out[2] = height / 2 - v * height;
      return out;
    }
    evalConicalPagePoint((l - s.arc) / cone.width, v, s.theta, s.turn, s.apexY, cone, point);
    out[0] = s.jx + point[0];
    out[1] = s.jy + point[2];
    out[2] = height / 2 - point[1];
    return out;
  }

  const tmp = [0, 0, 0];
  function write() {
    for (let j = 0; j < rows; j++) {
      const v = j / segV;
      for (let i = 0; i < cols; i++) {
        const l = i <= segArc ? (s.arc * i) / segArc : s.arc + ((width - s.arc) * (i - segArc)) / segU;
        pointAt(l, v, tmp);
        const k = j * cols + i;
        pos[k * 3] = tmp[0]; pos[k * 3 + 1] = tmp[1]; pos[k * 3 + 2] = tmp[2];
        uv[k * 2] = l; uv[k * 2 + 1] = v * height;
      }
    }
    geo.attributes.position.needsUpdate = true;
    geo.attributes.uv.needsUpdate = true;
    recomputeNormals(geo);
  }

  // What the buffer shows now; a repeated pose costs nothing.
  const drawn = { theta: NaN, turn: NaN, apexY: NaN, arc: NaN, x: NaN, y: NaN, rise: NaN };
  function changed() {
    if (drawn.theta === s.theta && drawn.turn === s.turn && drawn.apexY === s.apexY && drawn.arc === s.arc && drawn.x === s.x && drawn.y === s.y && drawn.rise === s.rise) return false;
    drawn.theta = s.theta; drawn.turn = s.turn; drawn.apexY = s.apexY; drawn.arc = s.arc; drawn.x = s.x; drawn.y = s.y; drawn.rise = s.rise;
    return true;
  }
  function poseCone(theta, rho, apexY, shape, draw = true) {
    shapeFor(theta, rho, apexY, shape);
    if (draw && changed()) write();
  }
  function pose(progress, shape, draw = true) {
    evalConicalPageSchedule(progress, height, null, schedule);
    poseCone(schedule.theta, schedule.rho, schedule.apexY, shape, draw);
  }
  const nor = geo.attributes.normal.array;
  /**
   * Point of the drawn sheet at `at = [l, v]`, raised `at[2]` metres off it, written back into
   * `at`. Read from the mesh itself, so ink can neither float over a facet nor sink into it.
   */
  function sample(at) {
    const l = at[0];
    const i0 = l <= s.arc ? (s.arc > 1e-9 ? (l / s.arc) * segArc : 0) : segArc + ((l - s.arc) / (width - s.arc)) * segU;
    const i = Math.min(cols - 2, Math.floor(i0)), j0 = at[1] * segV, j = Math.min(segV - 1, Math.floor(j0));
    const a = i0 - i, b = j0 - j, lift = at[2];
    const k = (j * cols + i) * 3, r = k + 3, d = k + cols * 3, e = d + 3;
    // Same split of each cell into triangles as the index buffer.
    const upper = b > a;
    const wk = upper ? 1 - b : 1 - a, wr = upper ? 0 : a - b, wd = upper ? b - a : 0, we = upper ? a : b;
    for (let c = 0; c < 3; c++) {
      at[c] = pos[k + c] * wk + pos[r + c] * wr + pos[d + c] * wd + pos[e + c] * we + lift * (nor[k + c] * wk + nor[r + c] * wr + nor[d + c] * wd + nor[e + c] * we);
    }
  }
  return { mesh, pose, poseCone, pointAt, sample, state: s, columns: cols, rows, width, height };
}
