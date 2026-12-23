/**
 * NEngine Overlap Auditor (Pure CPU)
 *
 * Solid things may touch but not pass through each other: a flower through its box, an awning arm
 * through a frame, a bar through a sill. Joints inside one solid object are modelled by letting
 * its members run into each other, so the audit compares what is meant to stay apart:
 *
 *   auditOverlaps(things)       named things against each other, such as a window, its shutters,
 *                               the box on its sill, and the awning over it
 *   auditMovingParts(object)    the moving members of one object against its fixed ones, in every
 *                               pose: a sash against its frame, a leaf against its lining
 *
 * Unlike the collision gates, which compare tagged boxes and capsules, this reads the drawn
 * triangles, needs no tags, and skips nothing on account of a flag: exemptions are named pairs.
 *
 * Code: PASS_THROUGH, with the depth in metres one thing reaches into the other.
 */

import * as T from '../core/three.js';
import { assertClothesDraped } from '../characters/clothing.js';
import { piecesOf } from './connection_audit.js';
import { withChecked } from './proof.js';

export const OVERLAP_VIOLATION_CODES = Object.freeze(['PASS_THROUGH']);

/** Deepest overlap in metres that still counts as contact; bedding, felt, and faceting need some. */
export const OVERLAP_TOLERANCE = 0.002;

const round = (v, d = 5) => Math.round(v * 10 ** d) / 10 ** d;
const _tri = new T.Triangle();
const _q = new T.Vector3();
const _p = new T.Vector3();
const _a = new T.Vector3();
const _b = new T.Vector3();
const _ray = new T.Ray();
const T0 = new T.Vector3();
const T1 = new T.Vector3();
const T2 = new T.Vector3();
const SLANT = new T.Vector3(0.5377, 0.7071, 0.4594).normalize();

const load = (tris, i) => { T0.fromArray(tris, i); T1.fromArray(tris, i + 3); T2.fromArray(tris, i + 6); };
const boxesMeet = (a, b) => [0, 1, 2].every((k) => a.min[k] < b.max[k] && b.min[k] < a.max[k]);

// Whether every edge of a piece is shared by two faces: only a closed solid has an inside.
function isClosed(piece) {
  if (piece.closed !== undefined) return piece.closed;
  const { tris } = piece;
  const key = (i) => `${Math.round(tris[i] * 1e5)},${Math.round(tris[i + 1] * 1e5)},${Math.round(tris[i + 2] * 1e5)}`;
  const edges = new Map();
  for (let i = 0; i < tris.length; i += 9) {
    const k = [key(i), key(i + 3), key(i + 6)];
    if (k[0] === k[1] || k[1] === k[2] || k[2] === k[0]) continue;
    for (let c = 0; c < 3; c++) { const e = k[c] < k[(c + 1) % 3] ? `${k[c]}|${k[(c + 1) % 3]}` : `${k[(c + 1) % 3]}|${k[c]}`; edges.set(e, (edges.get(e) ?? 0) + 1); }
  }
  let open = 0;
  for (const n of edges.values()) if (n % 2) open++;
  piece.closed = open === 0;
  return piece.closed;
}

function depthAt(point, piece) {
  for (let k = 0; k < 3; k++) if (point.getComponent(k) <= piece.min[k] || point.getComponent(k) >= piece.max[k]) return 0;
  _ray.set(point, SLANT);
  let crossings = 0;
  let best = Infinity;
  for (let i = 0; i < piece.tris.length; i += 9) {
    load(piece.tris, i);
    if (_ray.intersectTriangle(T0, T1, T2, false, _q)) crossings++;
    _tri.set(T0, T1, T2);
    best = Math.min(best, _tri.closestPointToPoint(point, _q).distanceToSquared(point));
  }
  return crossings % 2 ? Math.sqrt(best) : 0;
}

/*
 * How deep piece `a` reaches into the solid `b`: at its own corners, and halfway along the stretch
 * of each of its edges that runs inside, which finds a bar that goes in one side and out the other.
 */
function reach(a, b, enough) {
  if (!isClosed(b)) return 0;
  let best = 0;
  const { tris } = a;
  const cuts = [];
  for (let i = 0; i < tris.length; i += 9) {
    let hit = true;
    for (let k = 0; k < 3 && hit; k++) {
      const lo = Math.min(tris[i + k], tris[i + 3 + k], tris[i + 6 + k]);
      const hi = Math.max(tris[i + k], tris[i + 3 + k], tris[i + 6 + k]);
      hit = lo < b.max[k] && hi > b.min[k];
    }
    if (!hit) continue;
    for (let c = 0; c < 3; c++) {
      _a.fromArray(tris, i + c * 3);
      _b.fromArray(tris, i + ((c + 1) % 3) * 3);
      // Each edge belongs to two faces; look at it once.
      if (_a.x > _b.x || (_a.x === _b.x && (_a.y > _b.y || (_a.y === _b.y && _a.z > _b.z)))) continue;
      cuts.length = 0;
      cuts.push(0, 1);
      const length = _a.distanceTo(_b);
      if (length < 1e-9) continue;
      _ray.origin.copy(_a);
      _ray.direction.subVectors(_b, _a).divideScalar(length);
      for (let j = 0; j < b.tris.length; j += 9) {
        load(b.tris, j);
        const p = _ray.intersectTriangle(T0, T1, T2, false, _q);
        if (p) { const s = p.distanceTo(_a) / length; if (s < 1) cuts.push(s); }
      }
      cuts.sort((x, y) => x - y);
      for (let j = 0; j + 1 < cuts.length; j++) {
        if (cuts[j + 1] - cuts[j] < 1e-6) continue;
        const from = _a.clone();
        const to = _b.clone();
        best = Math.max(best, depthAt(_p.lerpVectors(from, to, (cuts[j] + cuts[j + 1]) / 2), b));
        if (j === 0) best = Math.max(best, depthAt(from, b));
        if (best > enough) return best;
        _a.copy(from);
        _b.copy(to);
      }
    }
  }
  return best;
}

/**
 * Depth in metres to which two lists of pieces run into each other, and the meshes where it is.
 * Reads drawn mesh triangles directly; call outside `restClothes()` when comparing dressed figures.
 */
export function overlapDepth(as, bs, { enough = Infinity } = {}) {
  let best = { depth: 0, a: null, b: null };
  for (const a of as) for (const b of bs) {
    if (!boxesMeet(a, b)) continue;
    const depth = Math.max(reach(a, b, enough), reach(b, a, enough));
    if (depth > best.depth) best = { depth, a: a.mesh.name, b: b.mesh.name };
    if (best.depth > enough) return best;
  }
  return best;
}

const allowed = (allow, x, y) => (typeof allow === 'function' ? allow(x, y) : (allow ?? []).some(([p, q]) => (p === x && q === y) || (p === y && q === x)));

function gather(found, out, tolerance, checked, name) {
  const violations = [...found.values()].filter((f) => f.depth > tolerance).sort((a, b) => b.depth - a.depth).map((f) => ({
    code: 'PASS_THROUGH', a: f.x, b: f.y, partA: f.a, partB: f.b, depth: round(f.depth), pose: f.pose,
    message: `${f.a ?? f.x} runs ${round(f.depth * 1000, 1)} mm into ${f.b ?? f.y}${f.pose === null ? '' : ` in pose ${f.pose}`}`,
    suggestedFix: { action: 'separate', a: f.x, b: f.y, by: round(f.depth) },
  }));
  const report = { ok: violations.length === 0, violations, metrics: { ...out, deepest: round(Math.max(0, ...[...found.values()].map((f) => f.depth))) } };
  return withChecked(report, checked, { name });
}

/**
 * Compares named things with each other.
 *
 *   things      `{ name: Object3D | Object3D[] }`
 *   allow       pairs of names that may overlap, `[['stems', 'soil']]`, or `(a, b) => boolean`
 *   poses       functions that pose the scene before each comparison
 */
export function auditOverlaps(things, { tolerance = OVERLAP_TOLERANCE, allow = null, poses = null } = {}) {
  const names = Object.keys(things);
  if (names.length < 2) throw new RangeError('auditOverlaps: needs at least two named things');
  assertClothesDraped(things, 'auditOverlaps');
  const found = new Map();
  const seen = {}; // solid pieces under each name: a name that matches nothing would pass unseen
  let pairs = 0;
  (poses?.length ? poses : [null]).forEach((pose, at) => {
    pose?.();
    assertClothesDraped(things, 'auditOverlaps');
    const pieces = names.map((n) => piecesOf(things[n]));
    names.forEach((n, i) => { seen[n] = Math.max(seen[n] ?? 0, pieces[i].length); });
    for (let i = 0; i < names.length; i++) for (let k = i + 1; k < names.length; k++) {
      if (allowed(allow, names[i], names[k])) continue;
      pairs++;
      const hit = overlapDepth(pieces[i], pieces[k]);
      const id = `${names[i]}|${names[k]}`;
      if (hit.depth > (found.get(id)?.depth ?? 0)) found.set(id, { ...hit, x: names[i], y: names[k], pose: pose ? at : null });
    }
  });
  return gather(found, { things: names.length, pairs }, tolerance, seen, 'auditOverlaps');
}

/*
 * Members of an object by how they move: meshes that make the same rigid motion through all poses
 * belong together, those that never move are the frame, and a mesh that changes shape is a member
 * of its own. Nothing has to be tagged for this.
 */
function membersOf(object, poses) {
  const meshes = [];
  object.traverse((o) => { if (o.isMesh) meshes.push(o); });
  const rest = [];
  const signs = meshes.map(() => '');
  const m = new T.Matrix4();
  poses.forEach((pose, at) => {
    pose();
    object.updateWorldMatrix(true, true);
    meshes.forEach((o, i) => {
      const { version } = o.geometry.attributes.position;
      if (at === 0) { rest.push({ back: o.matrixWorld.clone().invert(), version }); return; }
      m.multiplyMatrices(o.matrixWorld, rest[i].back);
      const still = m.elements.every((v, k) => Math.abs(v - (k % 5 === 0 ? 1 : 0)) < 1e-7);
      signs[i] += version !== rest[i].version ? `soft${i};` : still ? ';' : `${m.elements.map((v) => v.toFixed(5).replace('-0.00000', '0.00000')).join(',')};`;
    });
  });
  const frame = ';'.repeat(Math.max(0, poses.length - 1));
  return new Map(meshes.map((o, i) => [o, signs[i] === frame ? 'frame' : signs[i]]));
}

/**
 * Compares the moving members of one object with its fixed ones and with each other, in every
 * pose. The first pose should be the resting one.
 *
 *   allow   `(meshA, meshB) => boolean` by mesh name, for parts that run in one another, such as a
 *           pin in its knuckle; an overlap that is already there at rest and grows no deeper is a
 *           joint and is not reported, unless `strict` asks for it
 */
export function auditMovingParts(object, { poses, tolerance = OVERLAP_TOLERANCE, allow = null, strict = false } = {}) {
  if (!Array.isArray(poses) || poses.length < 2) throw new RangeError('auditMovingParts: needs the resting pose and at least one other');
  assertClothesDraped(object, 'auditMovingParts');
  const member = membersOf(object, poses);
  const found = new Map();
  const atRest = new Map();
  poses.forEach((pose, at) => {
    pose();
    assertClothesDraped(object, 'auditMovingParts');
    const groups = new Map();
    for (const p of piecesOf(object)) { const k = member.get(p.mesh); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(p); }
    const ids = [...groups.keys()].sort();
    for (let i = 0; i < ids.length; i++) for (let k = i + 1; k < ids.length; k++) {
      for (const a of groups.get(ids[i])) for (const b of groups.get(ids[k])) {
        if (!boxesMeet(a, b) || allow?.(a.mesh.name, b.mesh.name) || allow?.(b.mesh.name, a.mesh.name)) continue;
        const depth = Math.max(reach(a, b, Infinity), reach(b, a, Infinity));
        const id = `${a.mesh.name}|${b.mesh.name}`;
        if (at === 0) atRest.set(id, Math.max(depth, atRest.get(id) ?? 0));
        if (!strict && at > 0 && depth <= (atRest.get(id) ?? 0) + tolerance) continue;
        if (!strict && at === 0) continue;
        if (depth > (found.get(id)?.depth ?? 0)) found.set(id, { depth, a: a.mesh.name, b: b.mesh.name, x: a.mesh.name, y: b.mesh.name, pose: at });
      }
    }
  });
  const moving = new Set([...member.values()].filter((k) => k !== 'frame')).size;
  return gather(found, { members: moving, poses: poses.length }, tolerance, { 'moving members': moving, poses: poses.length }, 'auditMovingParts');
}
