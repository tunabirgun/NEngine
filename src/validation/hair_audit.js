/**
 * NEngine Hair Auditor (Pure CPU)
 *
 * Checks a head dressed by `dressHair()` against what is close to it, frame by frame:
 *
 *   head     every part of the hair is rooted, and loose lengths stay out of skull and neck
 *   face     no strand hangs over the face; at a distance one reads as a scratch
 *   hat      hair stays under a hat instead of coming through it
 *   collar   hair, beard and scarf do not pass through the clothes
 *   hands    no hand is inside the head or the hat, and fingers sink into the hair only as far as it gives way
 *
 * Every check reports how many points it measured, and one that measured nothing fails: a check that never looked is
 * no proof. `auditVertexColors()` finds materials that would flash single black or white pixels at narrow triangles.
 */

import * as T from '../core/three.js';
import { hasSteadyVertexColors } from '../core/steady_material.js';
import { assertClothesDraped } from '../characters/clothing.js';
import { createHeadSurface } from '../characters/head_surface.js';
import { buildTriBVH, rayTriangle, triTriIntersect } from './geometry.js';

export const HAIR_VIOLATION_CODES = Object.freeze([
  'NOTHING_TESTED', 'LOOSE_PART', 'IN_HEAD', 'IN_NECK', 'OVER_FACE', 'THROUGH_HAT', 'THROUGH_CLOTHES', 'HAND_IN_HEAD', 'HAND_IN_HAT', 'HAND_IN_HAIR', 'NO_CONTACT', 'UNGUARDED_COLORS',
]);

/** Deepest overlap in metres that still counts as contact. */
export const HAIR_LIMITS = Object.freeze({
  root: 0.003, // gap between a part and the hair or skin it grows from
  head: 0.003,
  face: 0.002,
  hat: 0.003,
  collar: 0.004,
  hand: 0.003,
  press: 0.012, // hair gives way under fingers
  contact: 0.004, // a hand that is said to touch the head may be no further away
});

/** The part of the face that stays free: degrees to each side, and metres over the middle of the head. */
export const FACE_AREA = Object.freeze({ phi: 42, top: 0.030, bottom: -0.120 });

const HEAD = Object.freeze([0.1, 0.136, 0.11]);
const NECK = Object.freeze({ radius: 0.056, z: -0.004, bottom: -0.14, top: 0.06 }); // in the cervical frame
const CLOTHES = /\.(garment|lapelCloth|apronStrap|collar\w*|torsoUpper|lapel|coatFront\w*)$/;
const HAND = /\.[RL]\.(skin|mitt|thumbMesh)$/;
const HAT = /\.(cap|crown)$/;
const REACH = 0.26;

const suffixOf = (mesh) => mesh.name.slice(mesh.name.indexOf('.hair') + 5);
const isShown = (o) => {
  for (let p = o; p; p = p.parent) if (!p.visible) return false;
  return true;
};

/** Triangles as flat numbers in the frame of `matrix`; `outer` leaves out the inner wall of one-piece clothes. */
function trianglesOf(mesh, matrix, outer = false) {
  const p = mesh.geometry.attributes.position;
  const index = mesh.geometry.index?.array;
  const n = index ? index.length : p.count;
  const half = outer && mesh.userData.nxGarment ? p.count / 2 : Infinity;
  const out = [];
  const v = new T.Vector3();
  for (let t = 0; t < n; t += 3) {
    const ids = index ? [index[t], index[t + 1], index[t + 2]] : [t, t + 1, t + 2];
    if (ids[0] >= half || ids[1] >= half || ids[2] >= half) continue;
    for (const i of ids) {
      v.fromBufferAttribute(p, i).applyMatrix4(matrix);
      out.push(v.x, v.y, v.z);
    }
  }
  return Float64Array.from(out);
}

const _tri = new T.Triangle();
const _close = new T.Vector3();
const _normal = new T.Vector3();
const _q = new T.Vector3();
/** Signed distance from a point to the nearest of the triangles within `far`; negative behind it. */
function signedDistance(point, tris, far) {
  let best = far * far;
  let sign = 1;
  for (let i = 0; i < tris.length; i += 9) {
    let away = false;
    for (let k = 0; k < 3 && !away; k++) {
      const c = point.getComponent(k);
      away = (tris[i + k] > c + far && tris[i + 3 + k] > c + far && tris[i + 6 + k] > c + far) || (tris[i + k] < c - far && tris[i + 3 + k] < c - far && tris[i + 6 + k] < c - far);
    }
    if (away) continue;
    _tri.a.fromArray(tris, i);
    _tri.b.fromArray(tris, i + 3);
    _tri.c.fromArray(tris, i + 6);
    _tri.closestPointToPoint(point, _close);
    const d = _close.distanceToSquared(point);
    if (d >= best) continue;
    best = d;
    sign = _q.subVectors(point, _close).dot(_tri.getNormal(_normal)) < 0 ? -1 : 1;
  }
  return sign * Math.sqrt(best);
}

const _stack = new Int32Array(128);
/**
 * Way out of a closed volume, or of several that overlap, from a point along a direction: the distance to the last wall
 * within `far`, 0 when the point is outside. Walls left count against walls entered.
 */
function wayOut(bvh, o, d, far = 0.06) {
  let walls = 0;
  let last = 0;
  let top = 0;
  _stack[top++] = 0;
  while (top > 0) {
    const at = _stack[--top] * 8;
    let near = 0;
    let end = far;
    for (let k = 0; k < 3; k++) {
      const c = o.getComponent(k);
      const inv = 1 / (d.getComponent(k) || 1e-18);
      const a = (bvh.nodesF32[at + k] - 1e-6 - c) * inv;
      const b = (bvh.nodesF32[at + 3 + k] + 1e-6 - c) * inv;
      near = Math.max(near, Math.min(a, b));
      end = Math.min(end, Math.max(a, b));
    }
    if (end < near) continue;
    const first = bvh.nodesI32[at + 6];
    const second = bvh.nodesI32[at + 7];
    if (first >= 0) {
      _stack[top++] = second;
      _stack[top++] = first;
      continue;
    }
    for (let k = 0; k < second; k++) {
      const i = (~first + k) * 9;
      const t = rayTriangle(o.x, o.y, o.z, d.x, d.y, d.z, bvh.tris, i);
      if (t <= 0 || t >= far) continue;
      _tri.a.fromArray(bvh.tris, i);
      _tri.b.fromArray(bvh.tris, i + 3);
      _tri.c.fromArray(bvh.tris, i + 6);
      walls += _tri.getNormal(_normal).dot(d) > 0 ? 1 : -1;
      last = Math.max(last, t);
    }
  }
  return walls > 0 ? last : 0;
}

/** The separate parts of a mesh as lists of its corners. */
function partsOf(mesh) {
  const n = mesh.geometry.attributes.position.count;
  const index = mesh.geometry.index.array;
  const root = Int32Array.from({ length: n }, (_, i) => i);
  const find = (i) => {
    while (root[i] !== i) i = root[i] = root[root[i]];
    return i;
  };
  for (let t = 0; t < index.length; t += 3) {
    root[find(index[t])] = find(index[t + 1]);
    root[find(index[t + 1])] = find(index[t + 2]);
  }
  const parts = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i);
    if (!parts.has(r)) parts.set(r, []);
    parts.get(r).push(i);
  }
  return [...parts.values()].filter((p) => p.length > 3);
}

const depthInSkull = (v) => (1 - Math.hypot(v.x / HEAD[0], v.y / HEAD[1], v.z / HEAD[2])) * HEAD[0];

/**
 * Audits a dressed head over one or more frames.
 *
 * @param {object} figure - Dressed by `dressHair()`
 * @param {object} [options]
 * @param {number} [options.frames] - Number of frames, 1 for the present pose
 * @param {Function} [options.evaluate] - `evaluate(i)` poses the figure and everybody near it for frame `i`
 * @param {object[]} [options.others] - Other figures whose hands may come near
 * @param {number} [options.touch] - Hand, 0 right or 1 left, that must lie on the head in at least one frame
 * @param {object|null} [options.face] - Area to keep free, or null for a cut that is meant to hang over the face
 * @param {object} [options.limits] - Overrides of `HAIR_LIMITS`
 * @returns {{ ok: boolean, frames: number, checks: object, faults: object[] }} Each check holds `tested`, the number of points
 *   measured, and `worst` in metres; each fault its `code`, `check`, `part`, `depth`, first `frame` and place `at` in the head frame.
 */
export function auditHair(figure, { frames = 1, evaluate = null, others = [], touch = null, face = FACE_AREA, limits = {} } = {}) {
  assertClothesDraped([figure, ...others], 'auditHair');
  const hair = figure.hair;
  if (!hair) throw new Error(`auditHair: ${figure.name} has no hair from dressHair()`);
  if (!(Number.isInteger(frames) && frames >= 1)) throw new RangeError('auditHair: frames must be a whole number above 0');
  const L = { ...HAIR_LIMITS, ...limits };
  const checks = {};
  for (const name of ['head', 'face', 'hat', 'collar', 'hands']) checks[name] = { tested: 0, worst: 0, faults: 0 };
  const found = new Map();
  const note = (check, code, part, depth, limit, frame, at) => {
    checks[check].worst = Math.max(checks[check].worst, depth);
    if (depth <= limit) return;
    const key = `${code}|${part}`;
    const f = found.get(key);
    if (!f) checks[check].faults++;
    if (!f || depth > f.depth) found.set(key, { check, code, part, depth, limit, frame, at: at ? at.toArray() : null });
  };

  const parts = hair.meshes.map((mesh) => {
    const suffix = suffixOf(mesh);
    return {
      mesh, suffix, loose: suffix === '.length', cloth: suffix === '.scarf', wound: suffix === '.wrap' || suffix === '.end',
      bvh: null, matrix: new T.Matrix4(), back: new T.Matrix4(),
    };
  });
  const s = figure.scale;
  const inv = new T.Matrix4();
  const m = new T.Matrix4();
  const v = new T.Vector3();
  const w = new T.Vector3();
  const d = new T.Vector3();
  const place = () => {
    assertClothesDraped([figure, ...others], 'auditHair');
    figure.root.updateMatrixWorld(true);
    for (const o of others) o.root.updateMatrixWorld(true);
    inv.copy(figure.head.matrixWorld).invert();
    for (const p of parts) {
      p.matrix.multiplyMatrices(inv, p.mesh.matrixWorld);
      p.back.copy(p.matrix).invert();
    }
  };
  evaluate?.(0);
  place();

  // Rooted parts: from the skin outwards, each part must touch skin or a part that is rooted already
  const waiting = [];
  let rooted = [];
  for (const p of parts) {
    if (p.wound) continue;
    const index = p.mesh.geometry.index.array;
    for (const ids of partsOf(p.mesh)) {
      const set = new Set(ids);
      const tris = [];
      for (let t = 0; t < index.length; t += 3) {
        if (set.has(index[t])) for (let k = 0; k < 3; k++) tris.push(...v.fromBufferAttribute(p.mesh.geometry.attributes.position, index[t + k]).applyMatrix4(p.matrix).toArray());
      }
      const points = ids.map((i) => new T.Vector3().fromBufferAttribute(p.mesh.geometry.attributes.position, i).applyMatrix4(p.matrix));
      const part = { name: p.suffix || '.scalp', points, tris: Float64Array.from(tris) };
      checks.head.tested += points.length;
      if (points.some((q) => depthInSkull(q) > -L.root)) rooted.push(part);
      else waiting.push(part);
    }
  }
  for (let grown = rooted; grown.length && waiting.length;) {
    const next = [];
    for (let i = waiting.length - 1; i >= 0; i--) {
      // Signed distance: a point behind a wall is inside the part it grows from
      if (!grown.some((g) => waiting[i].points.some((q) => signedDistance(q, g.tris, 0.02) < L.root))) continue;
      next.push(...waiting.splice(i, 1));
    }
    grown = next;
    rooted = rooted.concat(next);
  }
  for (const part of waiting) {
    let gap = 0.02;
    for (const g of rooted) for (const q of part.points) gap = Math.min(gap, signedDistance(q, g.tris, 0.02));
    note('head', 'LOOSE_PART', part.name, gap * s, 0, 0, part.points[0]);
  }

  // The hat and the head ride together: once is enough
  const hats = [];
  figure.hat?.traverse((o) => { if (o.isMesh && HAT.test(o.name) && isShown(o)) hats.push(o); });
  for (const hat of hats) {
    hat.geometry.computeBoundingBox();
    const box = hat.geometry.boundingBox;
    const middle = box.getCenter(new T.Vector3());
    const half = box.getSize(new T.Vector3()).multiplyScalar(0.5);
    const walls = trianglesOf(hat, new T.Matrix4());
    m.copy(hat.matrixWorld).invert();
    for (const p of parts) {
      if (p.wound || p.loose) continue;
      const to = new T.Matrix4().multiplyMatrices(m, p.mesh.matrixWorld);
      const points = p.mesh.geometry.attributes.position;
      for (let i = 0; i < points.count; i++) {
        v.fromBufferAttribute(points, i).applyMatrix4(to);
        if (Math.hypot((v.x - middle.x) / half.x, (v.z - middle.z) / half.z) > 1.02) continue;
        checks.hat.tested++;
        if (v.y < middle.y) continue; // below the widest line of the hat hair may leave it
        const out = signedDistance(v, walls, 0.06);
        if (out > 0) note('hat', 'THROUGH_HAT', p.suffix || '.scalp', out * s, L.hat, 0, w.fromBufferAttribute(points, i).applyMatrix4(p.matrix));
      }
    }
  }

  const caps = hats.map((mesh) => ({ mesh, bvh: buildTriBVH(mesh.geometry), back: new T.Matrix4() }));
  const clothes = [];
  figure.root.traverse((o) => { if (o.isMesh && CLOTHES.test(o.name)) clothes.push(o); });
  const hands = [];
  for (const owner of [figure, ...others]) owner.root.traverse((o) => { if (o.isMesh && HAND.test(o.name)) hands.push({ mesh: o, name: `${owner === figure ? 'own' : owner.name}${o.name.match(/\.[RL]\./)[0].slice(0, 2)}` }); });
  const surface = touch === null ? null : createHeadSurface(figure);
  let nearest = Infinity;

  /** How deep a point of the head frame lies in a volume, straight out from the skull. */
  const sunk = (point, bvh, back) => {
    d.set(point.x / HEAD[0] ** 2, point.y / HEAD[1] ** 2, point.z / HEAD[2] ** 2).normalize().transformDirection(back);
    return wayOut(bvh, w.copy(point).applyMatrix4(back), d);
  };

  for (let frame = 0; frame < frames; frame++) {
    if (frame > 0) evaluate?.(frame);
    place();
    const toNeck = new T.Matrix4().copy(figure.cervical.matrixWorld).invert().multiply(figure.head.matrixWorld);
    const cloth = clothes.filter(isShown).map((o) => {
      const to = m.multiplyMatrices(inv, o.matrixWorld);
      return { name: o.name.split('.').pop(), outer: trianglesOf(o, to, true), all: trianglesOf(o, to) };
    });

    for (const p of parts) if (!p.wound && (frame === 0 || p.mesh.userData.nxDynamicGeometry)) p.bvh = buildTriBVH(p.mesh.geometry);
    for (const p of parts) {
      if (p.wound) continue; // a shawl round the neck lies on the clothes
      const points = p.mesh.geometry.attributes.position;
      const low = [];
      for (let i = 0; i < points.count; i++) {
        v.fromBufferAttribute(points, i).applyMatrix4(p.matrix);
        if (p.loose) {
          checks.head.tested++;
          // Above the ears the lengths start under the top hair, on the skin itself
          if (v.y < -0.03) note('head', 'IN_HEAD', p.suffix, depthInSkull(v) * s, L.head, frame, v);
          w.copy(v).applyMatrix4(toNeck);
          if (w.y > NECK.bottom && w.y < NECK.top) note('head', 'IN_NECK', p.suffix, (NECK.radius - Math.hypot(w.x, w.z - NECK.z)) * s, L.head, frame, v);
        }
        if (face && !p.cloth && p.suffix !== '.beard' && (frame === 0 || p.loose)) {
          checks.face.tested++;
          const phi = Math.abs(Math.atan2(v.x, v.z) * 180 / Math.PI);
          if (phi < face.phi && v.y < face.top && v.y > face.bottom && depthInSkull(v) < 0) note('face', 'OVER_FACE', p.suffix || '.scalp', Math.min(face.top - v.y, ((face.phi - phi) * Math.PI) / 180 * 0.1) * s, L.face, frame, v);
        }
        if (v.y < 0) low.push(v.clone());
      }
      checks.collar.tested += cloth.length ? low.length : 0;
      for (const c of cloth) {
        const depth = crossingDepth(p, low, c, sunk);
        if (depth.worst > 0) note('collar', 'THROUGH_CLOTHES', `${p.suffix || '.scalp'} ${c.name}`, depth.worst * s, L.collar, frame, depth.at);
      }
    }

    for (const cap of caps) cap.back.copy(cap.mesh.matrixWorld).invert().multiply(figure.head.matrixWorld);
    for (const hand of hands) {
      const points = hand.mesh.geometry.attributes.position;
      m.multiplyMatrices(inv, hand.mesh.matrixWorld);
      checks.hands.tested += points.count;
      for (let i = 0; i < points.count; i++) {
        v.fromBufferAttribute(points, i).applyMatrix4(m);
        if (v.lengthSq() > REACH * REACH) continue;
        const deep = depthInSkull(v);
        note('hands', 'HAND_IN_HEAD', hand.name, deep * s, L.hand, frame, v);
        if (deep > 0) continue;
        for (const cap of caps) note('hands', 'HAND_IN_HAT', hand.name, sunk(v, cap.bvh, cap.back) * s, L.hand, frame, v);
        for (const p of parts) if (p.bvh) note('hands', 'HAND_IN_HAIR', `${hand.name} ${p.suffix || '.scalp'}`, sunk(v, p.bvh, p.back) * s, L.press, frame, v);
      }
    }
    if (surface) nearest = Math.min(nearest, surface.clearance(touch));
  }

  if (surface) {
    checks.hands.nearest = nearest;
    if (nearest > L.contact) {
      checks.hands.faults++;
      found.set('NO_CONTACT', { check: 'hands', code: 'NO_CONTACT', part: touch ? 'own.L' : 'own.R', depth: nearest, limit: L.contact, frame: 0, at: null });
    }
  }
  if (!hats.length) checks.hat.absent = true;
  // A scarf lies round the face on purpose; without a strand of hair there is nothing to keep out of it
  if (!face || !parts.some((p) => !p.cloth && !p.wound && p.suffix !== '.beard')) checks.face.absent = true;
  for (const [name, c] of Object.entries(checks)) {
    if (c.tested || c.absent || hair.model === 'none') continue;
    c.faults++;
    found.set(`NOTHING|${name}`, { check: name, code: 'NOTHING_TESTED', part: null, depth: 0, limit: 0, frame: 0, at: null });
  }
  const faults = [...found.values()].sort((a, b) => b.depth - a.depth);
  return { ok: faults.length === 0, frames, checks, faults };
}

const _box = [0, 0, 0, 0, 0, 0];
/**
 * How far a hair mesh and a piece of cloth run into each other, once they cross at all: the smaller of the depth of the
 * hair behind the outer face of the cloth and the depth of the cloth inside the hair.
 */
function crossingDepth(part, low, cloth, sunk) {
  const none = { worst: 0, at: null };
  if (!low.length) return none;
  for (let k = 0; k < 3; k++) {
    _box[k] = Math.min(...low.map((q) => q.getComponent(k)));
    _box[k + 3] = Math.max(...low.map((q) => q.getComponent(k)));
  }
  const near = (tris) => {
    const out = [];
    for (let i = 0; i < tris.length; i += 9) {
      let away = false;
      for (let k = 0; k < 3 && !away; k++) away = Math.min(tris[i + k], tris[i + 3 + k], tris[i + 6 + k]) > _box[k + 3] || Math.max(tris[i + k], tris[i + 3 + k], tris[i + 6 + k]) < _box[k];
      if (!away) for (let k = 0; k < 9; k++) out.push(tris[i + k]);
    }
    return Float64Array.from(out);
  };
  const walls = near(cloth.all);
  if (!walls.length) return none;
  const hair = near(trianglesOf(part.mesh, part.matrix));
  let crosses = false;
  for (let i = 0; i < hair.length && !crosses; i += 9) {
    for (let j = 0; j < walls.length && !crosses; j += 9) {
      let away = false;
      for (let k = 0; k < 3 && !away; k++) {
        away = Math.min(hair[i + k], hair[i + 3 + k], hair[i + 6 + k]) > Math.max(walls[j + k], walls[j + 3 + k], walls[j + 6 + k])
          || Math.max(hair[i + k], hair[i + 3 + k], hair[i + 6 + k]) < Math.min(walls[j + k], walls[j + 3 + k], walls[j + 6 + k]);
      }
      if (!away) crosses = triTriIntersect(hair, i, walls, j);
    }
  }
  if (!crosses) return none;
  const outer = near(cloth.outer);
  let worst = 0.0005; // they cross, if only by an edge
  let at = low[0];
  for (const q of low) {
    const depth = -signedDistance(q, outer, 0.05);
    if (depth > worst && depth < 0.0499) [worst, at] = [depth, q.clone()];
  }
  let into = 0;
  let spot = null;
  for (let i = 0; i < walls.length; i += 3) {
    _q.fromArray(walls, i);
    const depth = sunk(_q.clone(), part.bvh, part.back);
    if (depth > into) [into, spot] = [depth, new T.Vector3().fromArray(walls, i)];
  }
  return into > 0 && into < worst ? { worst: into, at: spot } : { worst, at };
}

const LABELS = Object.freeze({ head: 'hair and head', face: 'free face', hat: 'hair and hat', collar: 'hair and clothes', hands: 'hands and head' });
/** The report as lines of text, each with the number of points measured. */
export function formatHairAudit(report) {
  const mm = (x) => `${(x * 1000).toFixed(1)} mm`;
  const lines = Object.entries(report.checks).map(([name, c]) => `${LABELS[name].padEnd(17)}${c.absent ? 'not there' : `${String(c.tested).padStart(9)} points, deepest ${mm(c.worst)}, ${c.faults} faults`}${c.nearest === undefined ? '' : `, nearest ${mm(c.nearest)}`}`);
  for (const f of report.faults) lines.push(`  ${f.code} ${f.part ?? f.check} ${mm(f.depth)} at frame ${f.frame}${f.at ? `, ${f.at.map((x) => Math.round(x * 1000)).join(' ')}` : ''}`);
  return lines.join('\n');
}

/**
 * Finds lit materials with colour in their vertices that lack `steadyVertexColors()` although their mesh has narrow
 * triangles, whose height is under `narrow` of their longest edge. `tested` counts the triangles looked at.
 */
export function auditVertexColors(root, { narrow = 0.12 } = {}) {
  assertClothesDraped(root, 'auditVertexColors');
  let tested = 0;
  let meshes = 0;
  const faults = [];
  const [a, b, c] = [new T.Vector3(), new T.Vector3(), new T.Vector3()];
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const material of [o.material].flat()) {
      if (!material.vertexColors || !material.lights && !material.isMeshStandardMaterial) continue;
      meshes++;
      const tris = trianglesOf(o, o.matrixWorld);
      let count = 0;
      for (let i = 0; i < tris.length; i += 9) {
        tested++;
        a.fromArray(tris, i);
        b.fromArray(tris, i + 3);
        c.fromArray(tris, i + 6);
        const long = Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a));
        if (long > 0 && new T.Vector3().subVectors(b, a).cross(new T.Vector3().subVectors(c, a)).length() / (long * long) < narrow) count++;
      }
      if (count && !hasSteadyVertexColors(material)) faults.push({ code: 'UNGUARDED_COLORS', mesh: o.name, material: material.name, narrow: count });
    }
  });
  return { ok: faults.length === 0, meshes, tested, faults };
}
