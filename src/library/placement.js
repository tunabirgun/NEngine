/**
 * NEngine Safe Spatial Surface Placement
 *
 * `placePropSafely()` solves the exact edge, open-corner keep-out, overhang, and
 * centre-of-mass invariants enforced by the 22-gate spatial auditor, so props placed
 * through it satisfy the audit by construction. Requests landing too close to an
 * edge or open corner are projected inward (or throw in strict mode).
 */

import { LIMITS, TARGETS } from '../validation/spatial_audit.js';
import {
  polygonArea,
  polygonCentroid,
  inwardDistance,
  distPointPolygon,
} from '../validation/geometry.js';

/**
 * Resolves either an Object3D that owns tagged surfaces or an explicit `{ obj, tag }` pair.
 */
export function resolveSurface(ref, surfaceId = null) {
  if (ref && ref.tag && ref.obj) return ref;
  const surfaces = ref?.userData?.nx?.surfaces;
  if (!surfaces || !surfaces.length) {
    throw new Error(`resolveSurface: ${ref?.name || 'object'} owns no tagged surface`);
  }
  const tag = surfaceId ? surfaces.find((s) => s.id === surfaceId) : surfaces[0];
  if (!tag) {
    throw new Error(`resolveSurface: no surface ${surfaceId} on ${ref.name}`);
  }
  return { obj: ref, tag };
}

function requirement(cls, ledge, depth, insetEdge) {
  if (cls === 'free') {
    if (ledge && depth < LIMITS.ledgeDepthMax) {
      return {
        base: Math.max(LIMITS.ledgeLipMin, LIMITS.ledgeLipFrac * depth) + 0.004,
        full: LIMITS.ledgeLipFull + 0.003,
        com: 0,
      };
    }
    return {
      base: Math.max(insetEdge ?? TARGETS.edgeFreeBase, LIMITS.edgeFreeBase),
      full: LIMITS.edgeFreeFull + 0.01,
      com: ledge ? 0 : LIMITS.comFreeEdge + 0.005,
    };
  }
  if (cls === 'user_edge') {
    return {
      base: Math.max(insetEdge ?? TARGETS.edgeUserBase, LIMITS.edgeUserBase),
      full: LIMITS.edgeUserFull + 0.005,
      com: 0,
    };
  }
  if (cls === 'open_side') {
    return {
      base: LIMITS.openSide + 0.005,
      full: LIMITS.edgeFreeFull + 0.005,
      com: 0,
    };
  }
  if (cls === 'wall_backed') {
    return {
      base: LIMITS.wallBackedProp + 0.005,
      full: 0.002,
      com: 0,
    };
  }
  return { base: 0.004, full: 0.002, com: 0 };
}

function assertFinite(value, label, fnName) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new RangeError(`${fnName}: ${label} must be a finite number (got ${value})`);
  }
}

function readPositiveScale(obj, fnName) {
  const sx = obj?.scale?.x ?? 1;
  const sy = obj?.scale?.y ?? 1;
  const sz = obj?.scale?.z ?? 1;
  if (
    typeof sx !== 'number' || !Number.isFinite(sx) || sx <= 0 ||
    typeof sy !== 'number' || !Number.isFinite(sy) || sy <= 0 ||
    typeof sz !== 'number' || !Number.isFinite(sz) || sz <= 0
  ) {
    throw new RangeError(`${fnName}: prop.scale must have finite positive components (got [${sx}, ${sy}, ${sz}])`);
  }
  return [sx, sy, sz];
}

/**
 * Parents `prop` to the surface owner and seats it on the surface at normalised `(u, v)`
 * or explicit surface-local `(x, z)` metres while enforcing inward edge margins and
 * open-corner keep-outs.
 *
 * @param {object} prop - Tagged Three.js prop group
 * @param {object} surfaceRef - Surface owner Object3D or `{ obj, tag }`
 * @param {object} [opts] - `{ u = 0.5, v = 0.5, x, z, yaw = 0, insetEdge, insetCorner, strict = false, surfaceId }`
 * @returns {object} `prop`, with `prop.userData.placement = { surfaceId, clamped, shift }`
 */
export function placePropSafely(prop, surfaceRef, opts = {}) {
  const {
    u = 0.5,
    v = 0.5,
    yaw = 0,
    insetEdge = null,
    insetCorner = null,
    strict = false,
    surfaceId = null,
  } = opts;
  assertFinite(u, 'u', 'placePropSafely');
  assertFinite(v, 'v', 'placePropSafely');
  assertFinite(yaw, 'yaw', 'placePropSafely');
  if (opts.x !== undefined) assertFinite(opts.x, 'x', 'placePropSafely');
  if (opts.z !== undefined) assertFinite(opts.z, 'z', 'placePropSafely');
  if (insetEdge !== null) assertFinite(insetEdge, 'insetEdge', 'placePropSafely');
  if (insetCorner !== null) assertFinite(insetCorner, 'insetCorner', 'placePropSafely');

  const { obj, tag } = resolveSurface(surfaceRef, surfaceId);
  const ptag = prop.userData.nx?.prop;
  if (!ptag) {
    throw new Error(`placePropSafely: ${prop.name || 'object'} is not a tagged prop`);
  }
  const [sx, sy, sz] = readPositiveScale(prop, 'placePropSafely');
  assertFinite(tag.topY, 'surface.topY', 'placePropSafely');
  assertFinite(ptag.localMinY, 'prop.localMinY', 'placePropSafely');

  const c = Math.cos(yaw);
  const s = Math.sin(yaw);
  // Apply prop.scale before Y-rotation so horizontal extents & CoM reflect scaled footprint accurately.
  const rot = ([x, z]) => {
    const xs = x * sx;
    const zs = z * sz;
    return [xs * c + zs * s, -xs * s + zs * c];
  };
  const base = ptag.localBaseHull.map(rot);
  const full = ptag.localFullHull.map(rot);
  const com = rot(ptag.com || polygonCentroid(ptag.localBaseHull));

  let poly = tag.polygon;
  let classes = tag.classes;
  if (polygonArea(poly) < 0) {
    const n = poly.length;
    poly = poly.slice().reverse();
    classes = classes.map((_, j) => tag.classes[(2 * n - 2 - j) % n]);
  }
  const n = poly.length;
  const ledge = tag.type === 'shelf' || tag.type === 'ledge';

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const [x, z] of poly) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  // Explicit surface-local metres override normalised (u, v).
  const want = [opts.x ?? minX + (maxX - minX) * u, opts.z ?? minZ + (maxZ - minZ) * v];
  assertFinite(want[0], 'target x', 'placePropSafely');
  assertFinite(want[1], 'target z', 'placePropSafely');

  const edges = [];
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const dx = b[0] - a[0];
    const dz = b[1] - a[1];
    const len = Math.hypot(dx, dz) || 1;
    const normal = [-dz / len, dx / len];
    let depth = 0;
    for (const q of poly) depth = Math.max(depth, inwardDistance(q, a, b));
    const need = requirement(classes[i], ledge, depth, insetEdge);
    const reach = (hull) => Math.min(...hull.map((q) => q[0] * normal[0] + q[1] * normal[1]));
    edges.push({
      a,
      normal,
      need: Math.max(
        need.base - reach(base),
        need.full - reach(full),
        need.com - (com[0] * normal[0] + com[1] * normal[1]),
      ),
    });
  }

  const open = (cls) => cls === 'free' || cls === 'user_edge';
  const corners = [];
  if (!ledge) {
    for (let i = 0; i < n; i++) {
      const prev = classes[(i + n - 1) % n];
      const next = classes[i];
      if (!(open(prev) && open(next) && (prev === 'free' || next === 'free'))) continue;
      const na = edges[(i + n - 1) % n].normal;
      const nb = edges[i].normal;
      const len = Math.hypot(na[0] + nb[0], na[1] + nb[1]) || 1;
      corners.push({
        point: poly[i],
        before: poly[(i + n - 1) % n],
        after: poly[(i + 1) % n],
        away: [(na[0] + nb[0]) / len, (na[1] + nb[1]) / len],
      });
    }
  }

  const needL2 = Math.max(insetCorner ?? TARGETS.cornerL2, LIMITS.cornerL2);
  const needL1 = LIMITS.cornerL1 + 0.01;
  const needCom = LIMITS.comCorner + 0.005;

  const cornerDeficit = (corner, p) => {
    const hull = base.map((q) => [q[0] + p[0], q[1] + p[1]]);
    const l2 = distPointPolygon(corner.point, hull);
    let l1 = Infinity;
    for (const q of hull) {
      l1 = Math.min(
        l1,
        Math.max(0, inwardDistance(q, corner.before, corner.point)) +
          Math.max(0, inwardDistance(q, corner.point, corner.after)),
      );
    }
    const comDist = Math.hypot(com[0] + p[0] - corner.point[0], com[1] + p[1] - corner.point[1]);
    return Math.max(needL2 - l2, (needL1 - l1) * 0.71, needCom - comDist);
  };

  const edgeDeficit = (edge, p) =>
    edge.need - ((p[0] - edge.a[0]) * edge.normal[0] + (p[1] - edge.a[1]) * edge.normal[1]);

  const p = want.slice();
  for (let iter = 0; iter < 120; iter++) {
    let moved = false;
    for (const edge of edges) {
      const d = edgeDeficit(edge, p);
      if (d > 1e-9) {
        p[0] += edge.normal[0] * d;
        p[1] += edge.normal[1] * d;
        moved = true;
      }
    }
    for (const corner of corners) {
      const d = cornerDeficit(corner, p);
      if (d > 1e-9) {
        p[0] += corner.away[0] * (d + 1e-4);
        p[1] += corner.away[1] * (d + 1e-4);
        moved = true;
      }
    }
    if (!moved) break;
  }

  assertFinite(p[0], 'solved x', 'placePropSafely');
  assertFinite(p[1], 'solved z', 'placePropSafely');
  const worst = Math.max(
    ...edges.map((e) => edgeDeficit(e, p)),
    ...corners.map((cn) => cornerDeficit(cn, p)),
    0,
  );
  if (!Number.isFinite(worst)) {
    throw new RangeError(`placePropSafely: non-finite placement margin for ${ptag.id} on ${tag.id}`);
  }
  if (worst > 1e-6) {
    throw new Error(
      `placePropSafely: ${ptag.id} does not fit on ${tag.id} with the required margins (short by ${(worst * 1000).toFixed(1)} mm)`,
    );
  }

  const shift = [p[0] - want[0], p[1] - want[1]];
  const clamped = Math.hypot(shift[0], shift[1]) > 1e-6;
  if (clamped && strict) {
    throw new Error(
      `placePropSafely: ${ptag.id} at (u ${u}, v ${v}) on ${tag.id} is too near an edge or corner; move it ${(Math.hypot(shift[0], shift[1]) * 1000).toFixed(0)} mm inward`,
    );
  }

  obj.add(prop);
  prop.position.set(p[0], tag.topY - ptag.localMinY * sy, p[1]);
  prop.rotation.set(0, yaw, 0);
  ptag.restOn = tag.id;
  ptag.stackParentId = null;
  // Resting placed props must never inherit a stale held exemption.
  ptag.held = false;
  prop.userData.placement = { surfaceId: tag.id, clamped, shift };
  return prop;
}

/**
 * Rests `child` on `parent`'s declared stack plane and records the stack link so
 * the spatial auditor validates nested/stacked contact cleanly.
 */
export function stackProp(child, parent, { x = 0, z = 0, yaw = 0, kind = null } = {}) {
  assertFinite(x, 'x', 'stackProp');
  assertFinite(z, 'z', 'stackProp');
  assertFinite(yaw, 'yaw', 'stackProp');
  const ctag = child.userData.nx?.prop;
  const ptag = parent.userData.nx?.prop;
  if (!ctag || !ptag) {
    throw new Error('stackProp: both objects must be tagged props');
  }
  const [, csy] = readPositiveScale(child, 'stackProp');
  const topY = ptag.stackTop ? ptag.stackTop.y : ptag.localMaxY;
  assertFinite(topY, 'parent.topY', 'stackProp');
  assertFinite(ctag.localMinY, 'child.localMinY', 'stackProp');
  parent.add(child);
  child.position.set(x, topY - ctag.localMinY * csy, z);
  child.rotation.set(0, yaw, 0);
  ctag.stackParentId = ptag.id;
  ctag.stackKind = kind || ctag.stackKind || ptag.stackTop?.kind || 'flush';
  ctag.restOn = null;
  ctag.held = false;
  return child;
}
