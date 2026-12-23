/**
 * NEngine Connection Auditor (Pure CPU)
 *
 * A rope, chain, cord, wire, or cloth has to be held by something: its end meets a hook, ring,
 * knot, or plate, that fixing sits on its support, and whatever hangs meets the line. Measured on
 * the drawn triangles in any pose, so a line that lets go only while it swings is found too.
 *
 *   auditLooseParts(object)   every separate piece of an object touches the rest of it
 *   auditConnections(root)    lines declared with `tagLine`: end to fixing, fixing to support, and
 *                             hung thing to line
 *
 * Codes:
 *   - LOOSE_PART          a piece that touches nothing else of its object
 *   - LINE_END_LOOSE      a line whose end does not reach its fixing
 *   - FIXING_UNSUPPORTED  a hook, ring, or plate that touches no wall, ceiling, post, or beam
 *   - HUNG_LOOSE          a hung thing the line does not reach
 *
 * Each returns `{ ok, violations, metrics }`; violations carry the gap in metres and a
 * `suggestedFix`. Both take `poses`, a list of functions that pose the scene (a swing, a gust, a
 * drawn curtain) before each measurement; without it the present pose is measured.
 */

import * as T from '../core/three.js';
import { assertClothesDraped } from '../characters/clothing.js';
import { withChecked } from './proof.js';

export const CONNECTION_VIOLATION_CODES = Object.freeze(['LOOSE_PART', 'LINE_END_LOOSE', 'FIXING_UNSUPPORTED', 'HUNG_LOOSE']);

/** Largest gap in metres that still counts as touching; faceting alone opens about a millimetre. */
export const CONNECTION_TOLERANCE = 0.0015;

const FAR = 0.25; // gaps are measured up to here, to report how far something floats

const round = (v, d = 5) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * Declares a line on `owner`, for `auditConnections`.
 *
 *   id        name of the line
 *   line      mesh or group of the line itself
 *   ends      `[{ fixing, support? }]`: what each end is made fast to, as a mesh, a group, or a
 *             list of them. `support` is what carries the fixing; left out, any other solid of the
 *             audited scene will do, and `false` means the fixing is part of the object
 *   hung      optional mesh or group that hangs on the line
 */
export function tagLine(owner, { id, line, ends = [], hung = null }) {
  const isPart = (v) => v?.isObject3D || (Array.isArray(v) && v.length > 0 && v.every((o) => o?.isObject3D));
  if (!owner?.isObject3D || !isPart(line) || !Array.isArray(ends) || (!ends.length && !hung) || !ends.every((e) => isPart(e?.fixing))) {
    throw new RangeError('tagLine: needs an owner, a line, and at least one end with a fixing or something hung');
  }
  const record = Object.freeze({ id: id ?? line.name ?? 'line', line, ends: Object.freeze(ends.map((e) => Object.freeze({ support: null, ...e }))), hung });
  (owner.userData.nxLines ??= []).push(record);
  return record;
}

/** Every line declared under `root`, with its owner. */
export function collectLines(root) {
  const out = [];
  root.traverse((o) => { for (const line of o.userData.nxLines ?? []) out.push({ owner: o, line }); });
  return out;
}

// ── Triangles ────────────────────────────────────────────────────────────────

const shown = (o) => { for (let q = o; q; q = q.parent) if (!q.visible) return false; return true; };
const solid = (o) => o.isMesh && o.geometry?.attributes?.position && !o.userData.nxAtmospheric && !['water', 'flame', 'marks', 'sheet', 'bolt'].includes(o.userData.nxOpen) && !/\.skin$/.test(o.name);

function pieceOf(tris, mesh) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < tris.length; i++) {
    const k = i % 3;
    if (tris[i] < min[k]) min[k] = tris[i];
    if (tris[i] > max[k]) max[k] = tris[i];
  }
  return { tris, min, max, mesh };
}

/** World-space pieces of the drawn meshes under `parts`, split where they share no vertex. */
export function piecesOf(parts, { split = true, skip = null } = {}) {
  const meshes = [];
  for (const part of Array.isArray(parts) ? parts : [parts]) {
    part.updateWorldMatrix(true, true);
    part.traverse((o) => { if (solid(o) && shown(o) && !skip?.(o)) meshes.push(o); });
  }
  const out = [];
  const p = new T.Vector3();
  const instance = new T.Matrix4();
  for (const mesh of new Set(meshes)) {
    const { position } = mesh.geometry.attributes;
    const { index, drawRange } = mesh.geometry;
    const from = Math.max(0, drawRange.start);
    const to = Math.min(index ? index.count : position.count, from + drawRange.count);
    const copies = mesh.isInstancedMesh ? mesh.count : 1;
    // Weld by position, so seams in normals or texture do not cut a piece apart.
    const ids = new Map();
    const node = new Int32Array(position.count);
    const place = new Float64Array(position.count * 3);
    for (let i = 0; i < position.count; i++) {
      p.fromBufferAttribute(position, i);
      const key = `${Math.round(p.x * 1e6)},${Math.round(p.y * 1e6)},${Math.round(p.z * 1e6)}`;
      if (!ids.has(key)) ids.set(key, ids.size);
      node[i] = ids.get(key);
      p.toArray(place, i * 3);
    }
    const up = Int32Array.from({ length: ids.size }, (_, i) => i);
    const find = (i) => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
    const corner = (i) => (index ? index.getX(i) : i);
    if (split) for (let i = from; i + 2 < to; i += 3) {
      const a = find(node[corner(i)]);
      up[find(node[corner(i + 1)])] = a;
      up[find(node[corner(i + 2)])] = a;
    }
    const groups = new Map();
    for (let i = from; i + 2 < to; i += 3) {
      const key = split ? find(node[corner(i)]) : 0;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(corner(i), corner(i + 1), corner(i + 2));
    }
    for (let c = 0; c < copies; c++) {
      let matrix = mesh.matrixWorld;
      if (mesh.isInstancedMesh) { mesh.getMatrixAt(c, instance); matrix = instance.premultiply(mesh.matrixWorld); }
      for (const corners of groups.values()) {
        const tris = new Float64Array(corners.length * 3);
        corners.forEach((v, i) => { p.fromArray(place, v * 3).applyMatrix4(matrix).toArray(tris, i * 3); });
        out.push(pieceOf(tris, mesh));
      }
    }
  }
  return out;
}

const A = [0, 1, 2].map(() => new T.Vector3());
const B = [0, 1, 2].map(() => new T.Vector3());
const _tri = new T.Triangle();
const _q = new T.Vector3();
const _u = new T.Vector3();
const _v = new T.Vector3();
const _w = new T.Vector3();
const _n = new T.Vector3();

// Squared distance between segments p0-p1 and q0-q1 (Ericson, Real-Time Collision Detection, 5.1.9).
function segments(p0, p1, q0, q1) {
  _u.subVectors(p1, p0);
  _v.subVectors(q1, q0);
  _w.subVectors(p0, q0);
  const a = _u.dot(_u);
  const e = _v.dot(_v);
  const f = _v.dot(_w);
  const c = _u.dot(_w);
  let s = 0;
  let t = 0;
  if (a > 1e-18 && e > 1e-18) {
    const b = _u.dot(_v);
    const d = a * e - b * b;
    s = d > 1e-18 ? Math.min(1, Math.max(0, (b * f - c * e) / d)) : 0;
    t = (b * s + f) / e;
    if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / a)); } else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / a)); }
  }
  return _w.addScaledVector(_u, s).addScaledVector(_v, -t).lengthSq();
}

function pierces(p0, p1, t) {
  _u.subVectors(t[1], t[0]);
  _v.subVectors(t[2], t[0]);
  _n.crossVectors(_u, _v);
  const from = _w.subVectors(p0, t[0]).dot(_n);
  const to = _w.subVectors(p1, t[0]).dot(_n);
  if (from * to > 0 || from === to) return false;
  _q.lerpVectors(p0, p1, from / (from - to));
  _tri.set(t[0], t[1], t[2]);
  return _tri.containsPoint(_q);
}

function triangleGap() {
  for (let i = 0; i < 3; i++) if (pierces(A[i], A[(i + 1) % 3], B) || pierces(B[i], B[(i + 1) % 3], A)) return 0;
  let best = Infinity;
  for (let i = 0; i < 3; i++) for (let k = 0; k < 3; k++) best = Math.min(best, segments(A[i], A[(i + 1) % 3], B[k], B[(k + 1) % 3]));
  _tri.set(B[0], B[1], B[2]);
  for (let i = 0; i < 3; i++) best = Math.min(best, _tri.closestPointToPoint(A[i], _q).distanceToSquared(A[i]));
  _tri.set(A[0], A[1], A[2]);
  for (let i = 0; i < 3; i++) best = Math.min(best, _tri.closestPointToPoint(B[i], _q).distanceToSquared(B[i]));
  return Math.sqrt(best);
}

const apart = (a, b) => {
  let d = 0;
  for (let k = 0; k < 3; k++) d = Math.max(d, a.min[k] - b.max[k], b.min[k] - a.max[k]);
  return d;
};

// Triangles of a piece that come within `reach` of a box, as [offset, min..., max...].
function near(piece, box, reach) {
  const out = [];
  const { tris } = piece;
  for (let i = 0; i < tris.length; i += 9) {
    let hit = true;
    const b = [i];
    for (let k = 0; k < 3; k++) {
      const lo = Math.min(tris[i + k], tris[i + 3 + k], tris[i + 6 + k]);
      const hi = Math.max(tris[i + k], tris[i + 3 + k], tris[i + 6 + k]);
      if (lo > box.max[k] + reach || hi < box.min[k] - reach) { hit = false; break; }
      b[1 + k] = lo;
      b[4 + k] = hi;
    }
    if (hit) out.push(b);
  }
  return out;
}

// Whether a point of `a` lies inside the closed piece `b`, by crossings of a slanted ray.
function inside(a, b) {
  for (let k = 0; k < 3; k++) if (a.min[k] < b.min[k] || a.max[k] > b.max[k]) return false;
  const o = _u.fromArray(a.tris, 0).clone();
  const d = new T.Vector3(0.5377, 0.7071, 0.4594).normalize();
  const ray = new T.Ray(o, d);
  let crossings = 0;
  for (let i = 0; i < b.tris.length; i += 9) {
    for (let c = 0; c < 3; c++) B[c].fromArray(b.tris, i + c * 3);
    if (ray.intersectTriangle(B[0], B[1], B[2], false, _q)) crossings++;
  }
  return crossings % 2 === 1;
}

/** Distance in metres between two pieces: 0 when they cross or one holds the other, at most `far`. */
export function pieceGap(a, b, { enough = 0, far = FAR } = {}) {
  if (apart(a, b) > far) return far;
  let best = far;
  const list = near(a, b, best);
  const other = near(b, a, best);
  // Nearest boxes first lets the bound drop quickly.
  for (const p of list) {
    for (const q of other) {
      let d = 0;
      for (let k = 0; k < 3; k++) d = Math.max(d, p[1 + k] - q[4 + k], q[1 + k] - p[4 + k]);
      if (d >= best) continue;
      for (let c = 0; c < 3; c++) { A[c].fromArray(a.tris, p[0] + c * 3); B[c].fromArray(b.tris, q[0] + c * 3); }
      best = Math.min(best, triangleGap());
      if (best <= enough) return best;
    }
  }
  return inside(a, b) || inside(b, a) ? 0 : best;
}

/** Smallest distance in metres between two lists of pieces, and the pieces it lies between. */
function closest(as, bs, enough) {
  const pairs = [];
  for (const a of as) for (const b of bs) { const d = apart(a, b); if (d < FAR) pairs.push([d, a, b]); }
  pairs.sort((x, y) => x[0] - y[0]);
  let best = { gap: FAR, a: null, b: null };
  for (const [d, a, b] of pairs) {
    if (d >= best.gap) break;
    const gap = pieceGap(a, b, { enough, far: best.gap });
    if (gap < best.gap) best = { gap, a, b };
    if (best.gap <= enough) break;
  }
  return best;
}

const inPoses = (poses, measure) => {
  const list = poses?.length ? poses : [null];
  list.forEach((pose, i) => { pose?.(); measure(i); });
};

// ── Audits ───────────────────────────────────────────────────────────────────

/**
 * Finds pieces of an object that touch nothing else of it. The largest group of touching pieces
 * is the object; every other group floats.
 *
 *   tolerance   gap in metres that still counts as touching
 *   ignore      `(mesh) => boolean` for things meant to be apart, such as a loose lid
 *   poses       functions that pose the object before each measurement
 */
export function auditLooseParts(object, { tolerance = CONNECTION_TOLERANCE, ignore = null, poses = null, id = object.name } = {}) {
  assertClothesDraped(object, 'auditLooseParts');
  const found = new Map();
  let count = 0;
  inPoses(poses, (pose) => {
    assertClothesDraped(object, 'auditLooseParts');
    const pieces = piecesOf(object, { skip: ignore });
    count = Math.max(count, pieces.length);
    const up = pieces.map((_, i) => i);
    const find = (i) => { while (up[i] !== i) { up[i] = up[up[i]]; i = up[i]; } return i; };
    for (let i = 0; i < pieces.length; i++) for (let k = i + 1; k < pieces.length; k++) {
      if (find(i) === find(k) || apart(pieces[i], pieces[k]) > tolerance) continue;
      if (pieceGap(pieces[i], pieces[k], { enough: tolerance, far: 2 * tolerance }) <= tolerance) up[find(k)] = find(i);
    }
    const groups = new Map();
    pieces.forEach((q, i) => { const r = find(i); if (!groups.has(r)) groups.set(r, []); groups.get(r).push(q); });
    const sorted = [...groups.values()].sort((a, b) => b.reduce((s, q) => s + q.tris.length, 0) - a.reduce((s, q) => s + q.tris.length, 0));
    sorted.slice(1).forEach((group) => {
      const part = [...new Set(group.map((q) => q.mesh.name || 'unnamed'))].join(' + ');
      const { gap, b } = closest(group, pieces.filter((q) => !group.includes(q)), 0);
      const last = found.get(part);
      if (!last || gap > last.gap) found.set(part, { gap, pose, to: b?.mesh.name ?? null, copies: (last?.pose === pose ? last.copies : 0) + 1 });
      else if (last.pose === pose) last.copies++;
    });
  });
  const violations = [...found].map(([part, { gap, pose, to, copies }]) => ({
    code: 'LOOSE_PART', id, part, gap: round(gap), pose, copies,
    message: `${id}: ${part}${copies > 1 ? ` (${copies} pieces)` : ''} floats ${gap >= FAR ? `more than ${FAR * 1000}` : round(gap * 1000, 1)} mm from ${to ?? 'everything'}${poses?.length ? ` in pose ${pose}` : ''}`,
    suggestedFix: { action: 'joinParts', id, part, to, by: round(gap) },
  }));
  return withChecked({ ok: violations.length === 0, violations, metrics: { pieces: count, poses: poses?.length ?? 1 } }, { pieces: count }, { name: 'auditLooseParts' });
}

/**
 * Checks every line declared with `tagLine` under `root`.
 *
 *   support     false skips fixing to support, for an object shown without its wall or ceiling
 *   tolerance, poses   as for `auditLooseParts`
 */
export function auditConnections(root, { tolerance = CONNECTION_TOLERANCE, support = true, poses = null } = {}) {
  assertClothesDraped(root, 'auditConnections');
  const lines = collectLines(root);
  const worst = new Map();
  const note = (key, entry) => { const last = worst.get(key); if (!last || entry.gap > last.gap) worst.set(key, entry); };
  inPoses(poses, (pose) => {
    assertClothesDraped(root, 'auditConnections');
    for (const { owner, line } of lines) {
      const own = piecesOf(line.line, { split: false });
      line.ends.forEach((end, i) => {
        const fixing = piecesOf(end.fixing, { split: false });
        note(`${line.id}/${i}`, { code: 'LINE_END_LOOSE', line, end: i, pose, gap: closest(own, fixing, tolerance).gap });
        if (!support || end.support === false) return;
        const members = new Set();
        owner.traverse((o) => members.add(o));
        const carriers = end.support ? piecesOf(end.support, { split: false }) : piecesOf(root, { split: false, skip: (o) => members.has(o) });
        note(`${line.id}/${i}/support`, { code: 'FIXING_UNSUPPORTED', line, end: i, pose, gap: closest(fixing, carriers, tolerance).gap });
      });
      if (line.hung) note(`${line.id}/hung`, { code: 'HUNG_LOOSE', line, end: null, pose, gap: closest(own, piecesOf(line.hung, { split: false }), tolerance).gap });
    }
  });
  const says = { LINE_END_LOOSE: 'its end misses the fixing', FIXING_UNSUPPORTED: 'the fixing misses any support', HUNG_LOOSE: 'what hangs on it is not reached' };
  const violations = [...worst.values()].filter((e) => e.gap > tolerance).map((e) => ({
    code: e.code, id: e.line.id, end: e.end, gap: round(e.gap), pose: e.pose,
    message: `${e.line.id}${e.end === null ? '' : ` end ${e.end}`}: ${says[e.code]} by ${e.gap >= FAR ? `more than ${FAR * 1000}` : round(e.gap * 1000, 1)} mm`,
    suggestedFix: { action: e.code === 'FIXING_UNSUPPORTED' ? 'moveToSupport' : 'joinLine', id: e.line.id, end: e.end, by: round(e.gap) },
  }));
  const report = { ok: violations.length === 0, violations, metrics: { lines: lines.length, checks: worst.size, poses: poses?.length ?? 1, largestGap: round(Math.max(0, ...[...worst.values()].map((e) => e.gap))) } };
  return withChecked(report, { lines: lines.length }, { name: 'auditConnections' });
}
