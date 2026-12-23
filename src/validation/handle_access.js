/**
 * NEngine Handle Access Auditor (Pure CPU)
 *
 * A handle is of use only if a hand fits round it and a person can reach it. For every handle in
 * an object's anchors this lays the hand that would hold it, with the room its fingers need, and
 * measures the drawn triangles of everything the handle does not move with: jambs, stops, sills,
 * the other leaf, a wall. Height is checked against the reach of a short adult.
 *
 * Codes:
 *   - HANDLE_CRAMPED        something stands where the fingers go
 *   - HANDLE_OUT_OF_REACH   higher than the person reaches, and not marked as worked with a tool
 *
 * An object whose handle is worked with a pole or key says so with `userData.info.pole`.
 */

import * as T from '../core/three.js';
import { assertClothesDraped } from '../characters/clothing.js';
import { piecesOf } from './connection_audit.js';
import { withChecked } from './proof.js';

export const HANDLE_VIOLATION_CODES = Object.freeze(['HANDLE_CRAMPED', 'HANDLE_OUT_OF_REACH']);

/** Hand sizes in metres: finger thickness, breadth over the knuckles, and the play a hand wants. */
export const HAND_ROOM = Object.freeze({ finger: 0.018, breadth: 0.085, play: 0.006, tip: 0.011, approach: 0.05 });

/** Grip height above the floor that a standing person reaches, as a share of stature. */
export const GRIP_REACH = 1.2;

const _seg = new T.Line3();
const _tri = new T.Triangle();
const _ray = new T.Ray();
const _p = new T.Vector3();
const _q = new T.Vector3();
const _s = new T.Vector3();
const _e = new T.Vector3();
const _edge = new T.Line3();
const round = (v, d = 5) => Math.round(v * 10 ** d) / 10 ** d;

/** The hand at a handle, in the handle's own frame: a segment and the radius of room round it. */
export function handRoom({ kind, y, z, arm = 0, radius = 0.01, length = 0.1 }) {
  const { finger, breadth, play, tip, approach } = HAND_ROOM;
  const out = new T.Vector3().fromArray(z);
  const along = new T.Vector3().fromArray(y);
  // Fingertips come straight in to a recess, a lip, or the edge of a cloth.
  if (kind === 'pull') return { a: out.clone().multiplyScalar(tip + 0.002), b: out.clone().multiplyScalar(approach), r: tip };
  if (kind === 'knob') return { a: new T.Vector3(), b: new T.Vector3(), r: radius + finger - play / 2 };
  const r = radius + finger + play;
  // One finger hooks a small ring; a larger one is held with the whole hand lying across it.
  const wide = kind === 'ring' ? (arm < 0.05 ? arm : breadth) : Math.min(breadth, length);
  const axis = kind === 'ring' ? along.cross(out).normalize() : along;
  const half = Math.max(0, wide / 2 + play - r);
  const off = kind === 'ring' ? radius + finger / 2 : finger / 3;
  return { a: axis.clone().multiplyScalar(-half).addScaledVector(out, off), b: axis.clone().multiplyScalar(half).addScaledVector(out, off), r };
}

const between = (p0, p1, q0, q1) => {
  _seg.set(p0, p1);
  _edge.set(q0, q1);
  return _seg.distanceSqToLine3(_edge, _s, _e);
};

// Distance between segment a-b and triangle `_tri`.
function toTriangle(a, b) {
  _q.subVectors(b, a);
  const long = _q.length();
  if (long > 1e-9) {
    _ray.set(a, _q.divideScalar(long));
    const hit = _ray.intersectTriangle(_tri.a, _tri.b, _tri.c, false, _p);
    if (hit && hit.distanceTo(a) <= long) return 0;
  }
  let d = Math.min(_tri.closestPointToPoint(a, _p).distanceToSquared(a), _tri.closestPointToPoint(b, _p).distanceToSquared(b));
  if (long > 1e-9) for (const [u, v] of [[_tri.a, _tri.b], [_tri.b, _tri.c], [_tri.c, _tri.a]]) d = Math.min(d, between(a, b, u, v));
  return Math.sqrt(d);
}

/**
 * Checks every handle of `object` (`nx.anchors.handle`) in each pose.
 *
 *   around     further objects a hand could knock against, such as the wall it is set in
 *   stature    height of the person in metres (default 1.55)
 *   floorY     height of the floor they stand on, in the scene (default the foot of the object)
 *   poses      functions that pose the object before each measurement; a handle needs its room in
 *              all of them
 *   ignore     `(mesh) => boolean` for what gives way to a hand, such as cloth
 */
export function auditHandleAccess(object, { around = [], stature = 1.55, floorY = null, poses = null, ignore = null } = {}) {
  assertClothesDraped([object, ...around], 'auditHandleAccess');
  const handles = object.userData?.nx?.anchors?.handle;
  if (!Array.isArray(handles) || !handles.length) throw new RangeError('auditHandleAccess: the object has no handles');
  const found = new Map();
  const tool = object.userData.info?.pole === true;
  (poses?.length ? poses : [null]).forEach((pose, at) => {
    pose?.();
    assertClothesDraped([object, ...around], 'auditHandleAccess');
    object.updateWorldMatrix(true, true);
    const scale = object.getWorldScale(_s).x;
    const floor = floorY ?? object.getWorldPosition(_p).y;
    handles.forEach((h, i) => {
      const id = h.name ?? `handle.${i}`;
      // The handle rides on a leaf; the leaf is not in its own way.
      let rider = h.node;
      while (rider.parent && rider.parent !== object) rider = rider.parent;
      const own = new Set();
      if (rider !== object) rider.traverse((o) => own.add(o));
      const place = (v) => h.node.localToWorld(v.add(_e.fromArray(h.origin)));
      const room = handRoom(h);
      const [a, b] = [place(room.a), place(room.b)];
      const r = room.r * scale;
      const lo = [0, 1, 2].map((k) => Math.min(a.getComponent(k), b.getComponent(k)) - r);
      const hi = [0, 1, 2].map((k) => Math.max(a.getComponent(k), b.getComponent(k)) + r);
      let best = r;
      let by = null;
      for (const piece of piecesOf([object, ...around], { split: false, skip: (o) => own.has(o) || ignore?.(o) })) {
        if ([0, 1, 2].some((k) => piece.min[k] > hi[k] || piece.max[k] < lo[k])) continue;
        const { tris } = piece;
        for (let t = 0; t < tris.length; t += 9) {
          let near = true;
          for (let k = 0; k < 3 && near; k++) near = Math.min(tris[t + k], tris[t + 3 + k], tris[t + 6 + k]) <= hi[k] && Math.max(tris[t + k], tris[t + 3 + k], tris[t + 6 + k]) >= lo[k];
          if (!near) continue;
          _tri.a.fromArray(tris, t);
          _tri.b.fromArray(tris, t + 3);
          _tri.c.fromArray(tris, t + 6);
          const d = toTriangle(a, b);
          if (d < best) { best = d; by = piece.mesh.name || 'an unnamed solid'; }
        }
      }
      const short = (r - best) / scale;
      if (by && short > (found.get(`${id}/room`)?.measure ?? 5e-4)) {
        found.set(`${id}/room`, { code: 'HANDLE_CRAMPED', id, by, pose: at, measure: short, message: `${id}: ${by} leaves the hand ${round(short * 1000, 1)} mm too little room` });
      }
      const height = place(new T.Vector3()).y - floor;
      if (!tool && height > stature * GRIP_REACH && height > (found.get(`${id}/reach`)?.measure ?? 0)) {
        found.set(`${id}/reach`, { code: 'HANDLE_OUT_OF_REACH', id, by: null, pose: at, measure: height, message: `${id}: ${round(height, 2)} m up, and a person of ${stature} m reaches ${round(stature * GRIP_REACH, 2)} m` });
      }
    });
  });
  const violations = [...found.values()].map(({ measure, ...v }) => ({ ...v, measured: round(measure), suggestedFix: { action: v.code === 'HANDLE_CRAMPED' ? 'moveHandle' : 'lowerHandle', id: v.id, by: round(v.code === 'HANDLE_CRAMPED' ? measure : measure - stature * GRIP_REACH) } }));
  return withChecked({ ok: violations.length === 0, violations, metrics: { handles: handles.length, poses: poses?.length ?? 1, tool } }, { handles: handles.length }, { name: 'auditHandleAccess' });
}
