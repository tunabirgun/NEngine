/**
 * NEngine Body Gate (`auditBodies`, `bodiesGate`)
 *
 * Ensures no part of a figure passes through another part of the same figure, another person, or
 * any solid scene object. Reads the drawn triangles in every frame (clothes, shoes, and hair
 * included) and steps linearly between frames whenever a pair moves faster than half the
 * thickness of its thinner part.
 *
 *   - Provable slack skipping: a pair measured at depth `d` against limit `L` cannot exceed `L`
 *     until the sum of max vertex displacements of both parts reaches `L - d` (measured in the
 *     hips frame for one figure, world frame for two people or props). Disjoint boxes carry slack
 *     `gap + L`. Every frame is therefore either measured or proven clear.
 *   - Two stages: `exact` (every faulty frame, 6 mm hand sampling) and `quick` (12 mm sampling
 *     with on-demand 6 mm hand refinement within 2.5 mm of the limit, faulty pairs without active
 *     `accept` windows re-checked every 10 frames). Both report the same pairs.
 *   - Explicit exceptions (`accept`): every field except `from`/`to` is required, no wildcards,
 *     every used exception is listed in `accepted`, unknown names fail with `ACCEPT_UNKNOWN`, and
 *     unused exceptions fail with `ACCEPT_NOT_NEEDED`.
 *   - True `wayOut`: for the deepest frame of each finding, verifies the shortest straight shift
 *     (<= 300 mm) that actually frees `partA`, or reports `wayOut: null` when none does.
 */

import * as T from '../core/three.js';
import { assertClothesDraped } from '../characters/clothing.js';
import { pressOf } from '../characters/soft_contact.js';
import { createSolid, depthAtXYZ, geometryIndex } from './solid_depth.js';
import { convexHull2D, distPointPolygon, polygonCentroid } from './geometry.js';
import {
  BODY_CONTACTS,
  DIGIT_NAMES,
  bodyPartsOf,
  figureWorldScale,
  isHandBase,
  isShown,
  pairRule,
  partHalfThickness,
  resolveBodyLimits,
  seatFrontThighLimit,
  thingPairLimit,
} from './body_map.js';
import { poseFigures } from './motion_envelope.js';
import { withChecked } from './proof.js';

export const BODY_VIOLATION_CODES = Object.freeze([
  'BODY_THROUGH_SELF',
  'BODY_THROUGH_OTHER',
  'BODY_THROUGH_THING',
  'LIMB_CRUSHED',
  'PART_UNKNOWN',
  'NON_FINITE_POSE',
  'ACCEPT_UNKNOWN',
  'ACCEPT_NOT_NEEDED',
  'INCOMPLETE_RUN',
]);

const PART_RANK = Object.freeze({
  thumb: 1, index: 1, middle: 1, ring: 1, little: 1,
  palm: 2,
  hand: 2,
  forearm: 3,
  upperarm: 4,
  foot: 5,
  shin: 6,
  thigh: 7,
  head: 8, neck: 8, glasses: 8, hat: 8, hair: 8, longhair: 8,
  trunk: 10,
});

const HUMAN_BASE = Object.freeze({
  thumb: 'thumb',
  index: 'index finger',
  middle: 'middle finger',
  ring: 'ring finger',
  little: 'little finger',
  palm: 'palm',
  hand: 'hand',
  forearm: 'forearm',
  upperarm: 'upper arm',
  foot: 'foot',
  shin: 'shin',
  thigh: 'thigh',
  head: 'head',
  neck: 'neck',
  hair: 'hair',
  longhair: 'long hair',
  hat: 'hat',
  glasses: 'glasses',
  trunk: 'trunk',
});

const DIGIT_SET = new Set(DIGIT_NAMES);
const WILDCARD_RE = /[*?]/;
const _v0 = new T.Vector3();
const _q0 = new T.Quaternion();
const _m0 = new T.Matrix4();
const _hitOut = { x: 0, y: 0, z: 0, t: -1 };

const round = (v, digits = 5) => Math.round(v * 10 ** digits) / 10 ** digits;

function rankOfName(name) {
  if (name.startsWith('cloth:')) return 9;
  const base = name.replace(/[RL]$/, '');
  return PART_RANK[base] ?? 8;
}

function boxesMeet(a, b) {
  return a[0] < b[3] && b[0] < a[3] && a[1] < b[4] && b[1] < a[4] && a[2] < b[5] && b[2] < a[5];
}

function boxGap(a, b) {
  const gx = a[0] > b[3] ? a[0] - b[3] : b[0] > a[3] ? b[0] - a[3] : 0;
  const gy = a[1] > b[4] ? a[1] - b[4] : b[1] > a[4] ? b[1] - a[4] : 0;
  const gz = a[2] > b[5] ? a[2] - b[5] : b[2] > a[5] ? b[2] - a[5] : 0;
  return Math.hypot(gx, gy, gz);
}

function minBoxDim(b) {
  return Math.min(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
}

function unionVisibleBoxes(solids, out) {
  let a0 = Infinity, a1 = Infinity, a2 = Infinity;
  let b0 = -Infinity, b1 = -Infinity, b2 = -Infinity;
  for (let i = 0; i < solids.length; i++) {
    const s = solids[i];
    if (s.visibleNow === false || s.hasNonFinite) continue;
    const b = s.box;
    if (b[0] < a0) a0 = b[0]; if (b[1] < a1) a1 = b[1]; if (b[2] < a2) a2 = b[2];
    if (b[3] > b0) b0 = b[3]; if (b[4] > b1) b1 = b[4]; if (b[5] > b2) b2 = b[5];
  }
  out[0] = a0; out[1] = a1; out[2] = a2;
  out[3] = b0; out[4] = b1; out[5] = b2;
}

function humanPartName(name) {
  if (name.startsWith('cloth:')) return name.slice(6);
  const side = /[RL]$/.test(name) ? (name.endsWith('L') ? 'left ' : 'right ') : '';
  const base = side ? name.slice(0, -1) : name;
  return `${side}${HUMAN_BASE[base] ?? base}`;
}

function directionWords(figure, wayOut) {
  if (!wayOut) return 'outward';
  const len = Math.hypot(wayOut[0], wayOut[1], wayOut[2]);
  if (len < 1e-9) return 'outward';
  figure.hips.getWorldQuaternion(_q0).invert();
  _v0.set(wayOut[0], wayOut[1], wayOut[2]).applyQuaternion(_q0);
  const ax = Math.abs(_v0.x), ay = Math.abs(_v0.y), az = Math.abs(_v0.z);
  if (az >= ax && az >= ay) return _v0.z >= 0 ? 'to the front' : 'to the back';
  if (ax >= ay) return _v0.x >= 0 ? 'to the left' : 'to the right';
  return _v0.y >= 0 ? 'upward' : 'downward';
}

function formatMessage(entry, fps, dir) {
  const mm = Math.round(entry.measured * 1000);
  const sec = (entry.frame / fps).toFixed(2);
  const span = entry.from === entry.until ? `frame ${entry.from}` : `frames ${entry.from} to ${entry.until}`;
  const aText = `the ${humanPartName(entry.partA)}`;
  let bText;
  if (entry.code === 'BODY_THROUGH_SELF') bText = `the own ${humanPartName(entry.partB)}`;
  else if (entry.code === 'BODY_THROUGH_OTHER') bText = `${entry.with}'s ${humanPartName(entry.partB)}`;
  else bText = entry.partB || entry.with;
  if (!entry.wayOut) {
    return `${entry.id}: ${aText} is ${mm} mm inside ${bText} at ${sec} s (${span}); turn ${aText} (no straight shift under 300 mm frees it)`;
  }
  const outLen = Math.round(Math.hypot(entry.wayOut[0], entry.wayOut[1], entry.wayOut[2]) * 1000);
  return `${entry.id}: ${aText} is ${mm} mm inside ${bText} at ${sec} s (${span}); ${outLen} mm ${dir || 'outward'} frees it`;
}

/** Normalizes `figures` (single figure, array, or map) and rejects duplicate names. */
function normalizeFigures(figures) {
  if (!figures) return [];
  let list;
  if (Array.isArray(figures)) list = figures.filter(Boolean);
  else if (figures.root && Array.isArray(figures.limbs)) list = [figures];
  else if (typeof figures === 'object') list = Object.values(figures).filter(Boolean);
  else throw new TypeError('auditBodies: figures must be a figure, an array, or a name map');

  const seen = new Set();
  for (const f of list) {
    const nm = f.name || '';
    if (!nm) throw new RangeError('auditBodies: every figure must have a non-empty name');
    if (seen.has(nm)) throw new RangeError(`auditBodies: duplicate figure name "${nm}"`);
    seen.add(nm);
  }
  return list;
}

/** Validates every `accept` entry upfront (all fields except `from`/`to` required, no wildcards). */
function parseAccepts(accept) {
  if (accept == null) return [];
  if (!Array.isArray(accept)) throw new TypeError('auditBodies: accept must be an array');
  return accept.map((raw, i) => {
    if (!raw || typeof raw !== 'object') throw new RangeError(`auditBodies: accept[${i}] must be an object`);
    const { who, part, with: withTarget, depth, from = null, to = null, why } = raw;
    for (const [k, v] of [['who', who], ['part', part], ['with', withTarget]]) {
      if (typeof v !== 'string' || !v.trim()) throw new RangeError(`auditBodies: accept[${i}].${k} is required`);
      if (WILDCARD_RE.test(v)) throw new RangeError(`auditBodies: accept[${i}].${k} ("${v}") must not contain wildcards`);
    }
    if (typeof depth !== 'number' || !Number.isFinite(depth) || depth < 0) {
      throw new RangeError(`auditBodies: accept[${i}].depth must be a non-negative finite number in metres`);
    }
    if (typeof why !== 'string' || !why.trim()) {
      throw new RangeError(`auditBodies: accept[${i}].why is required`);
    }
    if (from != null && (typeof from !== 'number' || !Number.isFinite(from))) {
      throw new RangeError(`auditBodies: accept[${i}].from must be finite`);
    }
    if (to != null && (typeof to !== 'number' || !Number.isFinite(to))) {
      throw new RangeError(`auditBodies: accept[${i}].to must be finite`);
    }
    if (from != null && to != null && from > to) {
      throw new RangeError(`auditBodies: accept[${i}].from (${from}) exceeds to (${to})`);
    }
    return {
      who, part, with: withTarget, depth, from, to, why,
      unknown: false,
      used: false,
      exceeded: false,
      measured: 0,
      required: 0,
      frame: null,
      firstFrame: null,
      lastFrame: null,
      frames: 0,
      lastCountedFrame: NaN,
    };
  });
}

/** True if every welded vertex of `inner` lies strictly inside `outer` (same rigid prop). */
function solidInsideSolid(inner, outer) {
  const ib = inner.box, ob = outer.box;
  if (ib[0] < ob[0] || ib[1] < ob[1] || ib[2] < ob[2] || ib[3] > ob[3] || ib[4] > ob[4] || ib[5] > ob[5]) return false;
  const p = inner.p;
  for (let i = 0; i < p.length; i += 3) {
    if (depthAtXYZ(outer, p[i], p[i + 1], p[i + 2]) <= 0) return false;
  }
  return true;
}

/** Builds seat front-edge descriptors (world inverse refreshed per frame) for thigh front-edge 12 mm rule. */
function buildSeatFronts(mesh, ownerGroup) {
  const fronts = [];
  const places = ownerGroup?.userData?.anchors?.places;
  if (Array.isArray(places) && places.length) {
    for (let i = 0; i < places.length; i++) {
      const pl = places[i];
      const sa = pl?.userData?.nx?.anchors?.seat;
      const node = sa?.node || pl;
      const depth = sa?.depth ?? pl?.userData?.info?.depth ?? 0.40;
      const halfWidth = (sa?.width ?? pl?.userData?.info?.width ?? 0.50) * 0.5;
      const ahead = pl?.userData?.info?.ahead ?? depth * 0.5;
      fronts.push({ node, frontZ: ahead, seatY: 0, halfWidth, depth, inv: new T.Matrix4() });
    }
    return fronts;
  }
  const sa = ownerGroup?.userData?.nx?.anchors?.seat;
  if (sa?.node) {
    const info = ownerGroup?.userData?.info;
    const depth = sa.depth ?? info?.depth ?? 0.40;
    const halfWidth = (sa.width ?? info?.width ?? 0.46) * 0.5;
    const infoFront = info?.seatFrontZ;
    const frontZ = infoFront != null ? infoFront - sa.node.position.z : depth * 0.5;
    fronts.push({ node: sa.node, frontZ, seatY: 0, halfWidth, depth, inv: new T.Matrix4() });
    return fronts;
  }
  // Fallback for plain seats tagged with `userData.seat`: local +Z of `ownerGroup` (or `mesh`).
  const node = ownerGroup || mesh;
  mesh.geometry.computeBoundingBox();
  const gb = mesh.geometry.boundingBox;
  const info = ownerGroup?.userData?.info;
  const depth = info?.depth ?? (gb ? Math.max(0.20, gb.max.z - gb.min.z) : 0.40);
  const halfWidth = (info?.width ?? (gb ? gb.max.x - gb.min.x : 0.46)) * 0.5;
  const localFront = info?.seatFrontZ ?? (mesh.position.z + (gb ? gb.max.z : depth * 0.5));
  const localTop = info?.seatY ?? (mesh.position.y + (gb ? gb.max.y : 0.40));
  fronts.push({ node, frontZ: localFront, seatY: localTop, halfWidth, depth, inv: new T.Matrix4() });
  return fronts;
}

function refreshSeatFronts(seatFronts) {
  if (!seatFronts) return;
  for (let i = 0; i < seatFronts.length; i++) {
    const sf = seatFronts[i];
    const m = sf.node.matrixWorld;
    sf.inv.copy(m).invert();
    const e = m.elements;
    const ws = (Math.hypot(e[0], e[1], e[2]) + Math.hypot(e[4], e[5], e[6]) + Math.hypot(e[8], e[9], e[10])) / 3;
    sf.worldScale = Number.isFinite(ws) && ws > 1e-6 ? ws : 1;
  }
}

function inSeatFrontEdge(seatFronts, x, y, z, scale = 1) {
  for (let i = 0; i < seatFronts.length; i++) {
    const sf = seatFronts[i];
    const s = scale / (sf.worldScale || 1);
    const e = sf.inv.elements;
    const lx = e[0] * x + e[4] * y + e[8] * z + e[12];
    const ly = e[1] * x + e[5] * y + e[9] * z + e[13];
    const lz = e[2] * x + e[6] * y + e[10] * z + e[14];
    const backBand = Math.min(0.10 * s, sf.depth * 0.25);
    const fwdBand = 0.06 * s;
    const downBand = 0.08 * s;
    const upBand = 0.04 * s;
    if (
      Math.abs(lx) <= sf.halfWidth - 0.01 * s
      && lz >= sf.frontZ - backBand && lz <= sf.frontZ + fwdBand
      && ly >= sf.seatY - downBand && ly <= sf.seatY + upBand
    ) return true;
  }
  return false;
}

/** Refreshes world centroid, outward normal, and rim radius of a garment's synthetic neck-hole cap. */
function refreshNeckCap(solid) {
  const nc = solid.neckCap;
  if (!nc) return null;
  if (!Number.isNaN(solid.stamp) && nc.stamp === solid.stamp) return nc;
  nc.stamp = solid.stamp;
  const p = solid.p, tri = solid.tri, tris = nc.tris;
  const co = 3 * nc.cv;
  const cx = p[co], cy = p[co + 1], cz = p[co + 2];
  let nx = 0, ny = 0, nz = 0, rMax2 = 0;
  for (let i = 0; i < tris.length; i++) {
    const o = 3 * tris[i];
    const ia = tri[o], ib = tri[o + 1], ic = tri[o + 2];
    const a = 3 * ia, b = 3 * ib, c = 3 * ic;
    const ux = p[b] - p[a], uy = p[b + 1] - p[a + 1], uz = p[b + 2] - p[a + 2];
    const vx = p[c] - p[a], vy = p[c + 1] - p[a + 1], vz = p[c + 2] - p[a + 2];
    nx += uy * vz - uz * vy;
    ny += uz * vx - ux * vz;
    nz += ux * vy - uy * vx;
    if (ia !== nc.cv) {
      const d2 = (p[a] - cx) ** 2 + (p[a + 1] - cy) ** 2 + (p[a + 2] - cz) ** 2;
      if (d2 > rMax2) rMax2 = d2;
    }
    if (ib !== nc.cv) {
      const d2 = (p[b] - cx) ** 2 + (p[b + 1] - cy) ** 2 + (p[b + 2] - cz) ** 2;
      if (d2 > rMax2) rMax2 = d2;
    }
    if (ic !== nc.cv) {
      const d2 = (p[c] - cx) ** 2 + (p[c + 1] - cy) ** 2 + (p[c + 2] - cz) ** 2;
      if (d2 > rMax2) rMax2 = d2;
    }
  }
  const len = Math.hypot(nx, ny, nz) || 1;
  nc.cx = cx; nc.cy = cy; nc.cz = cz;
  nc.nx = nx / len; nc.ny = ny / len; nc.nz = nz / len;
  nc.rMax = Math.sqrt(rMax2);
  return nc;
}

/** True when point `(x, y, z)` lies inside the shallow hollow neck opening under `.garment`'s synthetic cap. */
function inNeckCap(solid, x, y, z, scale) {
  const nc = refreshNeckCap(solid);
  if (!nc) return false;
  const dx = x - nc.cx, dy = y - nc.cy, dz = z - nc.cz;
  const along = dx * nc.nx + dy * nc.ny + dz * nc.nz;
  if (along > 0.005 * scale || -along > 0.012 * scale) return false;
  const rad2 = dx * dx + dy * dy + dz * dz - along * along;
  const rLim = nc.rMax * 1.06;
  return rad2 <= rLim * rLim;
}

/**
 * True if all materials on `mesh` are pure visual effects (depth-only veils, additive light shafts,
 * shadow catchers, or non-depth-writing volumetric shaders such as smoke/steam/flames).
 * Closed transparent glassware and window panes with thickness return `false` and ARE checked.
 */
function isPureEffect(mesh) {
  const mat = mesh.material;
  if (!mat) return false;
  const check = (m) => Boolean(
    m && (
      m.colorWrite === false
      || m.blending === T.AdditiveBlending
      || m.isShadowMaterial
      || (m.isShaderMaterial && m.transparent && m.depthWrite === false)
    ),
  );
  if (Array.isArray(mat)) return mat.length > 0 && mat.every(check);
  return check(mat);
}

/** True if geometry has zero local thickness (2D card/plane/shadow sheet rather than a 3D solid). */
function hasNoThickness(mesh) {
  const geo = mesh.geometry;
  if (!geo?.attributes?.position) return true;
  geo.computeBoundingBox();
  const gb = geo.boundingBox;
  if (!gb) return true;
  const dx = gb.max.x - gb.min.x;
  const dy = gb.max.y - gb.min.y;
  const dz = gb.max.z - gb.min.z;
  return Math.min(dx, dy, dz) < 1e-5;
}

/** Splits an index array into disconnected shells (union-find on welded vertex positions). */
function splitShells(mesh, idx) {
  const pos = mesh.geometry.attributes.position;
  const keyMap = new Map();
  const node = new Int32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const k = `${Math.round(pos.getX(i) * 1e6)},${Math.round(pos.getY(i) * 1e6)},${Math.round(pos.getZ(i) * 1e6)}`;
    let id = keyMap.get(k);
    if (id === undefined) { id = keyMap.size; keyMap.set(k, id); }
    node[i] = id;
  }
  const parent = Int32Array.from({ length: keyMap.size }, (_, i) => i);
  const find = (i) => { while (parent[i] !== i) i = parent[i] = parent[parent[i]]; return i; };
  for (let t = 0; t < idx.length; t += 3) {
    const ra = find(node[idx[t]]);
    parent[find(node[idx[t + 1]])] = ra;
    parent[find(node[idx[t + 2]])] = ra;
  }
  const groups = new Map();
  for (let t = 0; t < idx.length; t += 3) {
    const g = find(node[idx[t]]);
    let list = groups.get(g);
    if (!list) groups.set(g, (list = []));
    list.push(idx[t], idx[t + 1], idx[t + 2]);
  }
  return groups;
}

/** Reads owning prop/furniture metadata by walking up from `mesh` to `root`. */
function readThingOwner(mesh, root) {
  let ownerName = '';
  let ownerGroup = null;
  let isSeat = false;
  let isCushion = false;
  let propNode = null;
  for (let cur = mesh; cur && cur !== root; cur = cur.parent) {
    const nx = cur.userData?.nx;
    if (nx?.prop) {
      if (!propNode) propNode = cur;
      if (!ownerName) { ownerName = nx.prop.id || cur.name; ownerGroup = cur; }
    }
    if (nx?.furniture) {
      if (!ownerName) { ownerName = nx.furniture.id || cur.name; ownerGroup = cur; }
      if (nx.furniture.seatY != null) isSeat = true;
    }
    if (nx?.anchors?.seat) {
      isSeat = true;
      if ((nx.anchors.seat.sink ?? 0) > 0) isCushion = true;
    }
    if (cur.userData?.seat) {
      isSeat = true;
      if ((cur.userData.seat.sink ?? 0) > 0) isCushion = true;
    }
    if (cur.userData?.held !== undefined && !propNode) propNode = cur;
    const places = cur.userData?.anchors?.places;
    if (Array.isArray(places)) {
      for (let i = 0; i < places.length; i++) {
        const ps = places[i]?.userData?.nx?.anchors?.seat;
        if (ps) {
          isSeat = true;
          if ((ps.sink ?? 0) > 0) isCushion = true;
        }
      }
    }
  }
  const rawName = mesh.name || '';
  if (!ownerName) {
    ownerName = rawName || (mesh.parent && mesh.parent !== root ? mesh.parent.name : '') || 'prop';
    ownerGroup = mesh.parent && mesh.parent !== root ? mesh.parent : mesh;
  }
  let dynamicLocal = Boolean(mesh.userData?.nxDynamicGeometry);
  for (let cur = mesh; cur && cur !== ownerGroup; cur = cur.parent) {
    if (cur.userData?.nxDynamic) { dynamicLocal = true; break; }
  }
  return { rawName, ownerName, ownerGroup, dynamicLocal, isSeat, isCushion, propNode };
}

/** True extents of `mesh` in world metres using matrix column lengths (rotation-safe). */
function worldExtentsOf(mesh) {
  mesh.geometry.computeBoundingBox();
  const gBox = mesh.geometry.boundingBox;
  const e = mesh.matrixWorld.elements;
  const sx = (gBox.max.x - gBox.min.x) * Math.hypot(e[0], e[1], e[2]);
  const sy = (gBox.max.y - gBox.min.y) * Math.hypot(e[4], e[5], e[6]);
  const sz = (gBox.max.z - gBox.min.z) * Math.hypot(e[8], e[9], e[10]);
  return { maxExt: Math.max(sx, sy, sz), minExt: Math.min(sx, sy, sz) };
}

/**
 * Measures deepest sample of solid `a` inside solid `b`. Writes directly into `best`.
 * Tests every sample of `a` strictly against `b.box` (never `a.box`) so axis-aligned solids
 * completely nested inside `b` are never culled by their own boundary planes.
 */
function reachSolid(a, b, awayBuf, awayCount, awayMargin, seatFronts, baseLim, frontLim, figScale, best, flip, counter, fine) {
  const bx = b.box;
  if (!boxesMeet(a.box, bx)) return;
  const bx0 = bx[0], bx1 = bx[1], bx2 = bx[2];
  const bx3 = bx[3], bx4 = bx[4], bx5 = bx[5];

  let pts, n;
  if (fine) {
    const f = a.pointsFine(0.006 * (a.parentWs || 1));
    pts = f.pts;
    n = f.count;
  } else {
    pts = a.points();
    n = a.sampleCount;
  }
  const hasFront = frontLim > baseLim && seatFronts && seatFronts.length > 0;
  const checkNeckCap = Boolean(a.beard && b.cloth && b.neckCap);

  for (let i = 0; i < n; i++) {
    const o = 3 * i;
    const x = pts[o], y = pts[o + 1], z = pts[o + 2];
    if (x <= bx0 || y <= bx1 || z <= bx2 || x >= bx3 || y >= bx4 || z >= bx5) continue;
    if (checkNeckCap && inNeckCap(b, x, y, z, figScale)) continue;
    if (awayCount > 0) {
      let excluded = false;
      for (let w = 0; w < awayCount; w++) {
        const k = 4 * w;
        const dx = x - awayBuf[k], dy = y - awayBuf[k + 1], dz = z - awayBuf[k + 2];
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < awayBuf[k + 3]) {
          const r = Math.sqrt(awayBuf[k + 3]);
          const inner = r - awayMargin;
          if (inner <= 0 || d2 >= inner * inner) best.nearAway = true;
          excluded = true;
          break;
        }
      }
      if (excluded) continue;
    }
    counter.queries++;
    const over = hasFront ? (best.excess > 0 ? baseLim + best.excess : 0) : best.d;
    const d = depthAtXYZ(b, x, y, z, over, _hitOut);
    if (d <= 0) continue;

    if (hasFront) {
      const sampleLim = inSeatFrontEdge(seatFronts, x, y, z, figScale) ? frontLim : baseLim;
      const excess = d - sampleLim;
      const better = excess > best.excess || (best.excess <= 0 && excess <= 0 && d > best.d);
      if (better) {
        best.d = d;
        best.lim = sampleLim;
        best.excess = excess;
        best.ax = x; best.ay = y; best.az = z;
        const ox = _hitOut.x - x, oy = _hitOut.y - y, oz = _hitOut.z - z;
        best.ox = flip ? -ox : ox;
        best.oy = flip ? -oy : oy;
        best.oz = flip ? -oz : oz;
      }
    } else if (d > best.d) {
      best.d = d;
      best.lim = baseLim;
      best.excess = d - baseLim;
      best.ax = x; best.ay = y; best.az = z;
      const ox = _hitOut.x - x, oy = _hitOut.y - y, oz = _hitOut.z - z;
      best.ox = flip ? -ox : ox;
      best.oy = flip ? -oy : oy;
      best.oz = flip ? -oz : oz;
    }
  }
}

/** Digit vs own palm: tests only the outer 36 mm of a finger (26 mm of thumb), scaled with figure. */
function foldReach(digitSolid, palmSolid, scale, baseLim, best, flip, counter, fine) {
  const b = palmSolid.box;
  if (digitSolid.tipIdx === undefined) {
    let idx = digitSolid.src.indexOf(digitSolid.pole);
    if (idx < 0) idx = 0;
    digitSolid.tipIdx = idx;
  }
  const tipO = 3 * digitSolid.tipIdx;
  const tx = digitSolid.p[tipO], ty = digitSolid.p[tipO + 1], tz = digitSolid.p[tipO + 2];
  const radius = (digitSolid.digit === 0 ? 0.026 : 0.036) * scale;
  const r2 = radius * radius;
  let pts, n;
  if (fine) {
    const f = digitSolid.pointsFine(0.006 * (digitSolid.parentWs || 1));
    pts = f.pts;
    n = f.count;
  } else {
    pts = digitSolid.points();
    n = digitSolid.sampleCount;
  }
  for (let i = 0; i < n; i++) {
    const o = 3 * i;
    const x = pts[o], y = pts[o + 1], z = pts[o + 2];
    const dx = x - tx, dy = y - ty, dz = z - tz;
    if (dx * dx + dy * dy + dz * dz > r2) continue;
    if (x <= b[0] || y <= b[1] || z <= b[2] || x >= b[3] || y >= b[4] || z >= b[5]) continue;
    counter.queries++;
    const d = depthAtXYZ(palmSolid, x, y, z, best.d, _hitOut);
    if (d > best.d) {
      best.d = d;
      best.lim = baseLim;
      best.excess = d - baseLim;
      best.ax = x; best.ay = y; best.az = z;
      const ox = _hitOut.x - x, oy = _hitOut.y - y, oz = _hitOut.z - z;
      best.ox = flip ? -ox : ox;
      best.oy = flip ? -oy : oy;
      best.oz = flip ? -oz : oz;
    }
  }
}

/** Measures maximum overlap between parts `A` and `B` into `best` (`wayOut` frees `A`). */
function measureBetween(A, B, rule, awayBuf, awayCount, awayMargin, seatFronts, baseLim, frontLim, best, counter, fine = false) {
  best.d = 0;
  best.lim = baseLim;
  best.excess = -baseLim;
  best.nearAway = false;
  const aSolids = A.solids, bSolids = B.solids;
  const only = rule.only ?? null;
  const checkAB = !only || A.base === only;
  const checkBA = !only || B.base === only;
  const fineA = fine && Boolean(A.hand);
  const fineB = fine && Boolean(B.hand);

  const figScale = figureWorldScale(A.figure);
  for (let i = 0; i < aSolids.length; i++) {
    const sa = aSolids[i];
    if (sa.visibleNow === false || sa.hasNonFinite) continue;
    if (rule.bend && (sa.tag === 'bend' || sa.tag === 'joint')) continue;
    for (let j = 0; j < bSolids.length; j++) {
      const sb = bSolids[j];
      if (sb.visibleNow === false || sb.hasNonFinite) continue;
      if (rule.bend && (sb.tag === 'bend' || sb.tag === 'joint')) continue;
      if (!boxesMeet(sa.box, sb.box)) continue;
      if (rule.fold) {
        const aIsPalm = sa.digit === 5;
        foldReach(aIsPalm ? sb : sa, aIsPalm ? sa : sb, figScale, baseLim, best, aIsPalm, counter, fine);
        continue;
      }
      if (checkAB) reachSolid(sa, sb, awayBuf, awayCount, awayMargin, seatFronts, baseLim, frontLim, figScale, best, false, counter, fineA);
      if (checkBA) reachSolid(sb, sa, awayBuf, awayCount, awayMargin, seatFronts, baseLim, frontLim, figScale, best, true, counter, fineB);
    }
  }
}

function matchSelfWith(target, figureName, partName) {
  return target === partName || target === `self.${partName}` || target === `${figureName}.${partName}`;
}

function acceptMatchesPair(e, code, id, partA, withWho, partB, rawPartB = null) {
  if (e.unknown) return false;
  if (code === 'BODY_THROUGH_SELF') {
    if (e.who !== id) return false;
    return (e.part === partA && matchSelfWith(e.with, id, partB)) || (e.part === partB && matchSelfWith(e.with, id, partA));
  }
  if (code === 'BODY_THROUGH_OTHER') {
    return (e.who === id && e.part === partA && e.with === `${withWho}.${partB}`)
      || (e.who === withWho && e.part === partB && e.with === `${id}.${partA}`);
  }
  if (code === 'BODY_THROUGH_THING') {
    return e.who === id && e.part === partA && (e.with === partB || e.with === withWho || (rawPartB && e.with === rawPartB));
  }
  return false;
}

function acceptMatchesFrame(e, frame, prevFrame, currFrame, isSubFrame, subU = 0, prevHit = false, currHit = false) {
  const inExact = (e.from == null || frame >= e.from) && (e.to == null || frame <= e.to);
  if (inExact) return true;
  if (!isSubFrame) return false;
  // Loop join (`currFrame < prevFrame`, e.g. 9 -> 0 yielding 9.x): cover ONLY when the window
  // reaches the final frame of the loop (`e.to === prevFrame` or open-ended `e.to == null`).
  if (currFrame != null && prevFrame != null && currFrame < prevFrame) {
    const toOk = e.to == null || (Number.isInteger(e.to) && e.to === prevFrame);
    const fromOk = e.from == null || e.from <= prevFrame;
    return toOk && fromOk;
  }
  // Normal between-frame transition (`prevFrame < frame < currFrame`): an integer window only
  // covers continuous exit/entry bleed when the accepted endpoint frame itself is in contact,
  // never an independent mid-step crossing between two clean endpoints.
  if (prevFrame != null && e.to != null && Number.isInteger(e.to) && prevFrame === e.to && (e.from == null || prevFrame >= e.from)) {
    return prevHit && subU <= 0.35;
  }
  if (currFrame != null && e.from != null && Number.isInteger(e.from) && currFrame === e.from && (e.to == null || currFrame <= e.to)) {
    return currHit && subU >= 0.65;
  }
  return false;
}

/** Returns the deepest matching `accept` entry for this pair and frame (shallow never shadows deep). */
function findMatchingAccept(accepts, code, id, partA, withWho, partB, frame, prevFrame = null, currFrame = null, isSubFrame = false, subU = 0, prevHit = false, currHit = false, rawPartB = null) {
  let best = null;
  for (let i = 0; i < accepts.length; i++) {
    const e = accepts[i];
    if (!acceptMatchesPair(e, code, id, partA, withWho, partB, rawPartB)) continue;
    if (!acceptMatchesFrame(e, frame, prevFrame, currFrame, isSubFrame, subU, prevHit, currHit)) continue;
    if (!best || e.depth > best.depth) best = e;
  }
  return best;
}

function hasAnyAcceptForPair(accepts, code, id, partA, withWho, partB, rawPartB = null) {
  for (let i = 0; i < accepts.length; i++) {
    if (acceptMatchesPair(accepts[i], code, id, partA, withWho, partB, rawPartB)) return true;
  }
  return false;
}

/** Deduplicated candidate unit separation directions for true `wayOut` verification. */
function buildCandidateDirections(figure, rawWayOut, partsA, partsB) {
  const dirs = [];
  const add = (x, y, z) => {
    const l = Math.hypot(x, y, z);
    if (l < 1e-9) return;
    const ux = x / l, uy = y / l, uz = z / l;
    for (let i = 0; i < dirs.length; i++) {
      if (dirs[i][0] * ux + dirs[i][1] * uy + dirs[i][2] * uz > 0.996) return;
    }
    dirs.push([ux, uy, uz]);
  };

  // 1. Raw nearest-face vector and its opposite.
  if (rawWayOut) {
    add(rawWayOut[0], rawWayOut[1], rawWayOut[2]);
    add(-rawWayOut[0], -rawWayOut[1], -rawWayOut[2]);
  }
  // 2. Centroid-to-centroid direction and its opposite.
  const boxCenter = (parts) => {
    let a0 = Infinity, a1 = Infinity, a2 = Infinity, b0 = -Infinity, b1 = -Infinity, b2 = -Infinity;
    for (let i = 0; i < parts.length; i++) {
      const b = parts[i].box;
      if (b[0] < a0) a0 = b[0]; if (b[1] < a1) a1 = b[1]; if (b[2] < a2) a2 = b[2];
      if (b[3] > b0) b0 = b[3]; if (b[4] > b1) b1 = b[4]; if (b[5] > b2) b2 = b[5];
    }
    return [(a0 + b0) * 0.5, (a1 + b1) * 0.5, (a2 + b2) * 0.5];
  };
  const cA = boxCenter(partsA), cB = boxCenter(partsB);
  add(cA[0] - cB[0], cA[1] - cB[1], cA[2] - cB[2]);
  add(cB[0] - cA[0], cB[1] - cA[1], cB[2] - cA[2]);

  // 3. World cardinal axes.
  add(1, 0, 0); add(-1, 0, 0);
  add(0, 1, 0); add(0, -1, 0);
  add(0, 0, 1); add(0, 0, -1);

  // 4. Figure-local cardinal axes and 12 face diagonals.
  figure.hips.getWorldQuaternion(_q0);
  const localVecs = [
    [1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1],
    [1, 1, 0], [1, -1, 0], [-1, 1, 0], [-1, -1, 0],
    [1, 0, 1], [1, 0, -1], [-1, 0, 1], [-1, 0, -1],
    [0, 1, 1], [0, 1, -1], [0, -1, 1], [0, -1, -1],
  ];
  for (let i = 0; i < localVecs.length; i++) {
    _v0.set(localVecs[i][0], localVecs[i][1], localVecs[i][2]).applyQuaternion(_q0);
    add(_v0.x, _v0.y, _v0.z);
  }
  return dirs;
}

/**
 * Audits that no body part passes through another part of the same figure, another person, or a
 * solid scene object across every frame and between fast frames.
 *
 * @param {object} options
 * @param {object} options.root - Scene root (`Object3D`)
 * @param {object|object[]} options.figures - Figure, array of figures, or `{ name: figure }` map
 * @param {Function} options.evalFrame - `(frame) => void | pose | pose[]`
 * @param {number} [options.start=0] - First frame (inclusive)
 * @param {number} [options.end] - End frame (exclusive)
 * @param {number[]} [options.frames] - Explicit frame list (sorted and deduplicated internally)
 * @param {number} [options.fps=60] - Frame rate for human-readable timestamps
 * @param {boolean} [options.loop=false] - Also check the between-frame sweep from the last frame back to the first
 * @param {'exact'|'quick'} [options.stage='exact'] - `exact` measures every faulty frame with 6 mm hand sampling; `quick` refines hands at 6 mm near the limit and re-checks unaccepted faulty pairs after 10 frames
 * @param {boolean} [options.things=true] - Include solid scene props and furniture
 * @param {object[]} [options.accept=[]] - Explicit exceptions `[{ who, part, with, depth, from?, to?, why }]`
 * @param {object} [options.limits] - Single-entry overrides for `BODY_CONTACTS`
 */
export function auditBodies(options = {}) {
  const {
    root,
    figures,
    evalFrame,
    start = 0,
    end,
    frames: givenFrames = null,
    fps = 60,
    loop = false,
    stage = 'exact',
    things: includeThings = true,
    accept = [],
    limits: limitOverrides,
  } = options;
  const fpsGiven = Object.hasOwn(options, 'fps') && options.fps !== undefined;
  if (!root) throw new RangeError('auditBodies: root is required');
  assertClothesDraped(figures, 'auditBodies');
  if (stage !== 'exact' && stage !== 'quick') throw new RangeError(`auditBodies: unknown stage "${stage}" (expected "exact" or "quick")`);
  if (typeof fps !== 'number' || !Number.isFinite(fps) || !(fps > 0)) throw new RangeError('auditBodies: fps must be a positive finite number');

  const limits = resolveBodyLimits(limitOverrides);
  const accepts = parseAccepts(accept);
  const figList = normalizeFigures(figures);
  assertClothesDraped(figList, 'auditBodies');

  let frameList;
  if (givenFrames != null) {
    if (!Array.isArray(givenFrames)) throw new TypeError('auditBodies: frames must be an array');
    for (let i = 0; i < givenFrames.length; i++) {
      if (typeof givenFrames[i] !== 'number' || !Number.isFinite(givenFrames[i])) {
        throw new RangeError(`auditBodies: frames[${i}] must be a finite number (got ${givenFrames[i]})`);
      }
    }
    const sorted = [...givenFrames].sort((a, b) => a - b);
    frameList = [];
    for (let i = 0; i < sorted.length; i++) {
      if (i === 0 || sorted[i] !== sorted[i - 1]) frameList.push(sorted[i]);
    }
  } else {
    if (typeof start !== 'number' || !Number.isFinite(start) || typeof end !== 'number' || !Number.isFinite(end) || !(end > start)) {
      throw new RangeError('auditBodies: expected finite end > start (or an explicit frames array)');
    }
    frameList = [];
    for (let f = start; f < end; f++) frameList.push(f);
  }

  const framesAsked = frameList.length;
  const skipped = {
    total: 0,
    batched: 0,
    instanced: 0,
    skinned: 0,
    open: 0,
    noThickness: 0,
    effect: 0,
    noCollide: 0,
    nested: 0,
    tooManyShells: 0,
    tooManyTris: 0,
    hiddenThings: 0,
    hiddenParts: 0,
  };
  if (!figList.length || !framesAsked) {
    const emptyReport = withChecked(
      { ok: true, violations: [], warnings: [], accepted: [], worst: null, skipped, framesAsked, framesDone: 0 },
      { figures: figList.length, parts: 0, pairs: 0, frames: 0, framesAsked, samples: 0 },
      { name: 'auditBodies' },
    );
    emptyReport.checked = Object.freeze({ ...emptyReport.checked, betweenFrames: 0, gapsSkipped: 0 });
    return emptyReport;
  }
  if (typeof evalFrame !== 'function') throw new TypeError('auditBodies: evalFrame must be a function');

  const quick = stage === 'quick';
  const space = 0.012;
  const handSpace = quick ? 0.012 : 0.006;

  const poseAt = (frame) => {
    const res = evalFrame(frame);
    if (res !== undefined) poseFigures(figList, res);
    assertClothesDraped(figList, 'auditBodies');
    root.updateWorldMatrix(true, false);
    root.updateMatrixWorld(true);
  };

  poseAt(frameList[0]);
  if (!isShown(root)) {
    throw new RangeError('auditBodies: the stage is switched off; pose it through director.evaluate(frame)');
  }

  const warnings = [];
  const staticViolations = [];
  const skippedTokens = new Set();
  const skippedIdCounts = new Map();
  const recordSkip = (token, id, reason, detail = '') => {
    if (skippedTokens.has(token)) return;
    skippedTokens.add(token);
    const n = (skippedIdCounts.get(id) ?? 0) + 1;
    skippedIdCounts.set(id, n);
    const uniqueId = n === 1 ? id : `${id}#${n}`;
    skipped.total++;
    if (Object.hasOwn(skipped, reason)) skipped[reason]++;
    warnings.push({
      code: 'MESH_SKIPPED',
      id: uniqueId,
      reason,
      message: `${uniqueId}: mesh skipped (${reason}${detail ? `: ${detail}` : ''})`,
    });
  };

  const figureRoots = new Set(figList.map((f) => f.root));
  const figEntries = figList.map((figure) => ({
    figure,
    mapped: false,
    seenFrames: 0,
    visibleNow: false,
    hadPrevVisible: false,
    parts: [],
    knownMeshes: null,
    reportedUnknowns: new Set(),
    reportedHiddenParts: new Set(),
    reportedNonFinite: new Set(),
    prevHips: new T.Matrix4(),
    currHips: new T.Matrix4(),
    invPrevHips: new T.Matrix4(),
    deltaHips: new T.Matrix4(),
    hasPrev: false,
  }));

  const allParts = [];
  const pairs = [];
  const things = [];
  const seenRootMeshes = new Set();
  const reportedNonFiniteThings = new Set();
  const thingNameGroups = new Map();
  let nextThingUid = 1;

  const labelOf = (part, keepDigit) => (!keepDigit && part.hand ? `hand${part.hand}` : part.name);

  function addBodyPair(rawA, rawB) {
    let A = rawA, B = rawB;
    const same = A.figure === B.figure;
    const sameHand = same && A.hand !== '' && A.hand === B.hand;
    if (same) {
      const lA = labelOf(A, sameHand), lB = labelOf(B, sameHand);
      const rA = rankOfName(lA), rB = rankOfName(lB);
      if (rA > rB || (rA === rB && lA > lB)) { const tmp = A; A = B; B = tmp; }
    }
    const rule = pairRule(A, B, limits);
    if (!rule) return;
    const partA = labelOf(A, sameHand);
    const partB = labelOf(B, sameHand);
    const code = same ? 'BODY_THROUGH_SELF' : 'BODY_THROUGH_OTHER';
    const withWho = same ? 'self' : B.figure.name;
    const awayCount = rule.away ? rule.away.length : 0;
    pairs.push({
      kind: same ? 'self' : 'other',
      code,
      A, B,
      same,
      rule,
      baseLimit: rule.limit,
      frontLimit: 0,
      lastLimit: rule.limit,
      stepLimit: Math.min(A.halfThick, B.halfThick),
      key: `${code}|${A.figure.name}|${partA}|${withWho}|${partB}`,
      id: A.figure.name,
      withWho,
      partA,
      partB,
      rawPartB: null,
      hasAccept: hasAnyAcceptForPair(accepts, code, A.figure.name, partA, withWho, partB),
      awayCount,
      awayBuf: awayCount ? new Float64Array(awayCount * 4) : null,
      prevAwayBuf: awayCount ? new Float64Array(awayCount * 4) : null,
      interpAwayBuf: awayCount ? new Float64Array(awayCount * 4) : null,
      slack: -1,
      skipUntil: -1,
      prevHit: false,
    });
  }

  function addThingPair(A, B) {
    const lim = thingPairLimit(A, B, limits);
    if (lim == null) return;
    const frontLim = seatFrontThighLimit(A, B, limits);
    const partA = labelOf(A, false);
    pairs.push({
      kind: 'thing',
      code: 'BODY_THROUGH_THING',
      A, B,
      same: false,
      rule: {},
      baseLimit: lim,
      frontLimit: frontLim,
      lastLimit: lim,
      stepLimit: Math.min(A.halfThick, B.halfThick),
      key: `BODY_THROUGH_THING|${A.figure.name}|${partA}|${B.uid}`,
      id: A.figure.name,
      withWho: B.ownerName,
      partA,
      partB: B.name,
      rawPartB: B.rawName || null,
      hasAccept: hasAnyAcceptForPair(accepts, 'BODY_THROUGH_THING', A.figure.name, partA, B.ownerName, B.name, B.rawName || null),
      awayCount: 0,
      awayBuf: null,
      prevAwayBuf: null,
      interpAwayBuf: null,
      slack: -1,
      skipUntil: -1,
      prevHit: false,
    });
  }

  function meshBaseLabel(o, meta) {
    if (meta.rawName) return meta.rawName;
    if (o.parent && o.parent !== root && o.parent !== meta.ownerGroup && o.parent.name) {
      const pn = o.parent.name;
      if (meta.ownerName && meta.ownerName !== 'prop' && !pn.startsWith(meta.ownerName)) {
        return `${meta.ownerName}.${pn}`;
      }
      return pn;
    }
    return meta.ownerName || 'prop';
  }

  /** Collects any newly discovered scene meshes outside figure roots (supports late-added props). */
  function syncSceneThings(isInitial) {
    if (!includeThings) return;
    const newlyBuilt = [];
    const walk = (o) => {
      if (figureRoots.has(o)) return;
      if (o.isMesh && !seenRootMeshes.has(o)) {
        seenRootMeshes.add(o);
        const meta = readThingOwner(o, root);
        const baseLabel = meshBaseLabel(o, meta);
        if (o.userData?.nxAtmospheric || isPureEffect(o)) {
          recordSkip(o, baseLabel, 'effect');
        } else if (o.userData?.nxNoCollide) {
          recordSkip(o, baseLabel, 'noCollide');
        } else if (o.isBatchedMesh) {
          recordSkip(o, baseLabel, 'batched');
        } else if (o.isSkinnedMesh) {
          recordSkip(o, baseLabel, 'skinned');
        } else if (!o.geometry?.attributes?.position) {
          recordSkip(o, baseLabel, 'open', 'no position attribute');
        } else if (hasNoThickness(o)) {
          recordSkip(o, baseLabel, 'noThickness', 'zero-thickness sheet');
        } else if (o.isInstancedMesh) {
          const count = o.count ?? 0;
          if (count <= 0) {
            recordSkip(o, baseLabel, 'instanced', '0 instances');
          } else if (count > 60) {
            recordSkip(o, baseLabel, 'instanced', `${count} instances (> 60)`);
          } else {
            const idx = geometryIndex(o.geometry);
            if (idx.length < 12) {
              recordSkip(o, baseLabel, 'open', '< 4 triangles');
            } else if (idx.length > 30000) {
              recordSkip(o, baseLabel, 'tooManyTris', `${idx.length / 3} triangles`);
            } else {
              const probe = createSolid(o, { index: idx, closeRims: false, space, tag: baseLabel, instanceIndex: 0 });
              if (probe.rim > 0) {
                recordSkip(o, baseLabel, 'open', `${probe.rim} open edges on instanced mesh`);
              } else {
                const { maxExt, minExt } = worldExtentsOf(o);
                const maxSubdiv = maxExt > 2.5 && minExt >= 0.25 ? 20 : 160;
                const halfThick = Math.max(0.007, Math.min(0.050, minExt * 0.5));
                for (let k = 0; k < count; k++) {
                  const uid = nextThingUid++;
                  const solid = k === 0 ? probe : createSolid(o, { index: idx, closeRims: false, space, tag: `${baseLabel}[${k}]`, maxSubdiv, instanceIndex: k });
                  solid.prevP = new Float64Array(solid.nv * 3);
                  solid.prevBox = new Float64Array(6);
                  solid.hasPrev = false;
                  newlyBuilt.push({
                    uid,
                    mesh: o,
                    baseLabel: `${baseLabel}[${k}]`,
                    rawName: baseLabel,
                    name: `${baseLabel}[${k}]`,
                    ownerName: meta.ownerName,
                    ownerGroup: meta.ownerGroup,
                    dynamicLocal: true,
                    prop: true,
                    isSeat: meta.isSeat,
                    isCushion: meta.isCushion,
                    seatFronts: meta.isSeat ? buildSeatFronts(o, meta.ownerGroup) : null,
                    isHeld: () => Boolean(meta.propNode?.userData?.nx?.prop?.held || meta.propNode?.userData?.held),
                    halfThick,
                    solids: [solid],
                    box: new Float64Array(6),
                    prevBox: new Float64Array(6),
                    sweptBox: new Float64Array(6),
                    world: 0,
                    visibleNow: false,
                    hadPrevVisible: false,
                    seenFrames: 0,
                  });
                }
              }
            }
          }
        } else {
          const idx = geometryIndex(o.geometry);
          if (idx.length < 12) {
            recordSkip(o, baseLabel, 'open', '< 4 triangles');
          } else if (idx.length > 90000) {
            recordSkip(o, baseLabel, 'tooManyTris', `${idx.length / 3} triangles`);
          } else {
            const groups = splitShells(o, idx);
            if (groups.size > 60) {
              recordSkip(o, baseLabel, 'tooManyShells', `${groups.size} disconnected shells`);
            } else {
              const { maxExt, minExt } = worldExtentsOf(o);
              const maxSubdiv = maxExt > 2.5 && minExt >= 0.25 ? 20 : 160;
              const solids = [];
              let openShells = 0;
              for (const tris of groups.values()) {
                const solid = createSolid(o, { index: tris, closeRims: false, space, tag: baseLabel, maxSubdiv });
                if (solid.rim > 0) { openShells++; continue; }
                solid.prevP = new Float64Array(solid.nv * 3);
                solid.prevBox = new Float64Array(6);
                solid.hasPrev = false;
                solids.push(solid);
              }
              if (!solids.length) {
                recordSkip(o, baseLabel, 'open', `${openShells} open shell(s)`);
              } else {
                if (openShells > 0) {
                  recordSkip(`${o.uuid}|openShells`, `${baseLabel}#open`, 'open', `${openShells} open shell(s) omitted`);
                }
                const uid = nextThingUid++;
                const isGenericUnnamed = !meta.rawName && baseLabel === 'prop';
                const uniqueName = isGenericUnnamed ? `prop#${uid}` : baseLabel;
                const halfThick = Math.max(0.007, Math.min(0.050, minExt * 0.5));
                newlyBuilt.push({
                  uid,
                  mesh: o,
                  geometry: o.geometry,
                  baseLabel: uniqueName,
                  rawName: meta.rawName || (isGenericUnnamed ? '' : baseLabel),
                  name: uniqueName,
                  ownerName: isGenericUnnamed ? uniqueName : meta.ownerName,
                  ownerGroup: meta.ownerGroup,
                  dynamicLocal: meta.dynamicLocal,
                  prop: true,
                  isSeat: meta.isSeat,
                  isCushion: meta.isCushion,
                  seatFronts: meta.isSeat ? buildSeatFronts(o, meta.ownerGroup) : null,
                  isHeld: () => Boolean(meta.propNode?.userData?.nx?.prop?.held || meta.propNode?.userData?.held),
                  halfThick,
                  solids,
                  box: new Float64Array(6),
                  prevBox: new Float64Array(6),
                  sweptBox: new Float64Array(6),
                  world: 0,
                  visibleNow: false,
                  hadPrevVisible: false,
                  seenFrames: 0,
                });
              }
            }
          }
        }
      }
      for (let i = 0; i < o.children.length; i++) walk(o.children[i]);
    };
    walk(root);
    if (!newlyBuilt.length) return;

    // Disambiguate duplicate sibling names (e.g. multiple meshes named `Door.2.groove` -> `#1`, `#2`, ...).
    for (let i = 0; i < newlyBuilt.length; i++) {
      const th = newlyBuilt[i];
      let grp = thingNameGroups.get(th.baseLabel);
      if (!grp) thingNameGroups.set(th.baseLabel, (grp = []));
      grp.push(th);
      if (grp.length === 2) {
        grp[0].name = `${grp[0].baseLabel}#1`;
        grp[1].name = `${grp[1].baseLabel}#2`;
      } else if (grp.length > 2) {
        th.name = `${th.baseLabel}#${grp.length}`;
      }
    }

    // On startup, prune rigid nested solids strictly inside a larger solid of the same prop.
    if (isInitial) {
      const byOwner = new Map();
      for (let i = 0; i < newlyBuilt.length; i++) {
        const th = newlyBuilt[i];
        if (th.dynamicLocal || !th.ownerGroup || !isShown(th.mesh)) continue;
        let list = byOwner.get(th.ownerGroup);
        if (!list) byOwner.set(th.ownerGroup, (list = []));
        for (let j = 0; j < th.solids.length; j++) {
          const s = th.solids[j];
          s.load();
          if (s.hasNonFinite) continue;
          const b = s.box;
          const vol = (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2]);
          list.push({ thing: th, solid: s, vol, enclosed: false });
        }
      }
      for (const entries of byOwner.values()) {
        if (entries.length < 2) continue;
        entries.sort((a, b) => b.vol - a.vol);
        for (let i = 1; i < entries.length; i++) {
          const inner = entries[i];
          for (let j = 0; j < i; j++) {
            const outer = entries[j];
            if (outer.enclosed || outer.vol <= inner.vol) continue;
            if (solidInsideSolid(inner.solid, outer.solid)) {
              inner.enclosed = true;
              break;
            }
          }
        }
        for (let i = 0; i < entries.length; i++) {
          if (!entries[i].enclosed) continue;
          const arr = entries[i].thing.solids;
          const idx = arr.indexOf(entries[i].solid);
          if (idx >= 0) arr.splice(idx, 1);
        }
      }
    }

    for (let i = 0; i < newlyBuilt.length; i++) {
      const th = newlyBuilt[i];
      if (!th.solids.length) {
        recordSkip(th.mesh, th.name, 'nested', 'enclosed inside larger solid of same prop');
        continue;
      }
      things.push(th);
      for (let j = 0; j < allParts.length; j++) addThingPair(allParts[j], th);
    }
  }

  syncSceneThings(true);

  function emitNonFiniteThing(th, frame) {
    if (reportedNonFiniteThings.has(th.uid)) return;
    reportedNonFiniteThings.add(th.uid);
    staticViolations.push({
      code: 'NON_FINITE_POSE',
      id: th.ownerName,
      with: 'scene',
      partA: null,
      partB: th.name,
      frame,
      from: frame,
      until: frame,
      frames: 1,
      measured: 0,
      required: 0,
      at: null,
      wayOut: null,
      message: `${th.name}: non-finite (NaN/Infinity) transform or vertex position at frame ${frame}`,
      suggestedFix: { action: 'fixTransform', id: th.name, frame },
    });
  }

  function emitPartUnknown(fe, mesh, frame) {
    if (fe.reportedUnknowns.has(mesh)) return;
    fe.reportedUnknowns.add(mesh);
    staticViolations.push({
      code: 'PART_UNKNOWN',
      id: fe.figure.name,
      with: 'self',
      partA: mesh.name || mesh.type,
      partB: null,
      frame,
      from: frame,
      until: frame,
      frames: 1,
      measured: 0,
      required: 0,
      at: null,
      wayOut: null,
      message: `${fe.figure.name}: drawn mesh "${mesh.name || mesh.type}" is not matched by any body-part rule`,
      suggestedFix: { action: 'mapPart', id: fe.figure.name, mesh: mesh.name || mesh.type },
    });
  }

  function emitNonFinite(fe, partName, frame) {
    if (fe.reportedNonFinite.has(partName)) return;
    fe.reportedNonFinite.add(partName);
    staticViolations.push({
      code: 'NON_FINITE_POSE',
      id: fe.figure.name,
      with: 'self',
      partA: partName,
      partB: null,
      frame,
      from: frame,
      until: frame,
      frames: 1,
      measured: 0,
      required: 0,
      at: null,
      wayOut: null,
      message: `${fe.figure.name}: non-finite (NaN/Infinity) vertex position on ${partName} at frame ${frame}`,
      suggestedFix: { action: 'fixPose', id: fe.figure.name, part: partName, frame },
    });
  }

  /** Builds parts, solids, and candidate pairs for a figure on the first frame it is visible. */
  function mapFigureEntry(entry, frame) {
    const { figure } = entry;
    if (!figure.garments) {
      warnings.push({
        code: 'BUILT_OF_PIECES',
        id: figure.name,
        message: `${figure.name} uses simple panel garments whose shoulder, elbow, waist, hip and knee are separate solids; omit garments (default one-piece cloth) for close views`,
      });
    }
    const parentWs = figureWorldScale(figure) / (figure.scale || 1);
    const parts = bodyPartsOf(figure, { space: space * parentWs, handSpace: handSpace * parentWs, includeHidden: true });
    entry.knownMeshes = parts.knownMeshes;
    for (const mesh of parts.unknown) {
      if (isShown(mesh)) emitPartUnknown(entry, mesh, frame);
    }
    const priorCount = allParts.length;
    entry.parts = parts;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      p.owner = entry;
      p.parentWs = parentWs;
      p.box = new Float64Array(6);
      p.prevBox = new Float64Array(6);
      p.sweptBox = new Float64Array(6);
      p.move = 0;
      p.world = 0;
      p.visibleNow = false;
      p.hadPrevVisible = false;
      p.seenFrames = 0;
      p.halfThick = partHalfThickness(p);
      for (let j = 0; j < p.solids.length; j++) {
        const s = p.solids[j];
        s.parentWs = parentWs;
        s.prevP = new Float64Array(s.nv * 3);
        s.prevBox = new Float64Array(6);
        s.hasPrev = false;
        s.visibleNow = false;
      }
      allParts.push(p);
    }
    for (let i = 0; i < parts.length; i++) {
      for (let j = i + 1; j < parts.length; j++) addBodyPair(parts[i], parts[j]);
    }
    for (let i = 0; i < priorCount; i++) {
      for (let j = 0; j < parts.length; j++) addBodyPair(allParts[i], parts[j]);
    }
    for (let i = 0; i < parts.length; i++) {
      for (let j = 0; j < things.length; j++) addThingPair(parts[i], things[j]);
    }
    entry.mapped = true;
  }

  const counter = { queries: 0, samples: 0 };
  const best = { d: 0, lim: 0, excess: -1, ax: 0, ay: 0, az: 0, ox: 0, oy: 0, oz: 0, nearAway: false };
  const frameHits = new Map();
  const activeStretches = new Map();
  const closedStretches = [];
  const activeCrush = new Map();
  const closedCrush = [];
  let worstOverall = null;
  const maxStretchGap = quick ? 10 : 1;

  function loadAllSolids(stamp, frame, allowPrev) {
    if (stamp > 0) syncSceneThings(false);

    for (let i = 0; i < figEntries.length; i++) {
      const fe = figEntries[i];
      const vis = isShown(fe.figure.root);
      fe.hadPrevVisible = allowPrev && fe.visibleNow;
      fe.visibleNow = vis;
      if (!vis) {
        fe.hasPrev = false;
        continue;
      }
      if (!fe.mapped) {
        mapFigureEntry(fe, frame);
      } else {
        // Detect any late-appearing or newly attached unknown meshes under the figure.
        fe.figure.root.traverse((o) => {
          if (o.isMesh && isShown(o) && !fe.knownMeshes.has(o)) emitPartUnknown(fe, o, frame);
        });
      }
      fe.seenFrames++;
      const savePrev = fe.hadPrevVisible && fe.hasPrev;
      if (savePrev) {
        fe.prevHips.copy(fe.currHips);
        fe.currHips.copy(fe.figure.hips.matrixWorld);
        fe.invPrevHips.copy(fe.prevHips).invert();
        fe.deltaHips.multiplyMatrices(fe.currHips, fe.invPrevHips);
      } else {
        fe.currHips.copy(fe.figure.hips.matrixWorld);
        fe.prevHips.copy(fe.currHips);
        fe.deltaHips.identity();
        fe.hasPrev = true;
      }
    }

    for (let i = 0; i < allParts.length; i++) {
      const part = allParts[i];
      const fe = part.owner;
      if (!fe.visibleNow) {
        part.hadPrevVisible = false;
        part.visibleNow = false;
        continue;
      }
      let anyVisible = false;
      for (let j = 0; j < part.solids.length; j++) {
        const s = part.solids[j];
        const sv = isShown(s.mesh);
        s.visibleNow = sv;
        if (sv) anyVisible = true;
      }
      part.hadPrevVisible = fe.hadPrevVisible && part.visibleNow;
      part.visibleNow = anyVisible;
      if (!anyVisible) {
        if (!fe.reportedHiddenParts.has(part.name)) {
          fe.reportedHiddenParts.add(part.name);
          skipped.total++;
          skipped.hiddenParts++;
          warnings.push({
            code: 'PART_HIDDEN',
            id: fe.figure.name,
            part: part.name,
            frame,
            message: `${fe.figure.name}: body part ${part.name} is hidden at frame ${frame}`,
          });
        }
        continue;
      }
      part.seenFrames++;

      const savePrevious = part.hadPrevVisible;
      if (savePrevious) part.prevBox.set(part.box);
      const e = fe.deltaHips.elements;
      const e0 = e[0], e1 = e[1], e2 = e[2];
      const e4 = e[4], e5 = e[5], e6 = e[6];
      const e8 = e[8], e9 = e[9], e10 = e[10];
      const e12 = e[12], e13 = e[13], e14 = e[14];
      let maxHips2 = 0;
      let maxWorld2 = 0;

      for (let j = 0; j < part.solids.length; j++) {
        const s = part.solids[j];
        if (!s.visibleNow) continue;
        const hadPrev = savePrevious && s.loaded;
        s.load(stamp, hadPrev ? s.prevP : null, hadPrev ? s.prevBox : null);
        if (s.hasNonFinite) {
          emitNonFinite(fe, part.name, frame);
          continue;
        }
        if (hadPrev && !s.still) s.hasPrev = true;
        counter.samples += s.sampleCount;
        if (hadPrev && !s.still) {
          const prev = s.prevP, curr = s.p;
          for (let k = 0; k < curr.length; k += 3) {
            const px = prev[k], py = prev[k + 1], pz = prev[k + 2];
            const cx = curr[k], cy = curr[k + 1], cz = curr[k + 2];
            const hx = e0 * px + e4 * py + e8 * pz + e12 - cx;
            const hy = e1 * px + e5 * py + e9 * pz + e13 - cy;
            const hz = e2 * px + e6 * py + e10 * pz + e14 - cz;
            const h2 = hx * hx + hy * hy + hz * hz;
            if (h2 > maxHips2) maxHips2 = h2;
            const wx = px - cx, wy = py - cy, wz = pz - cz;
            const w2 = wx * wx + wy * wy + wz * wz;
            if (w2 > maxWorld2) maxWorld2 = w2;
          }
        }
      }
      unionVisibleBoxes(part.solids, part.box);
      if (savePrevious) {
        for (let k = 0; k < 3; k++) {
          part.sweptBox[k] = part.prevBox[k] < part.box[k] ? part.prevBox[k] : part.box[k];
          part.sweptBox[k + 3] = part.prevBox[k + 3] > part.box[k + 3] ? part.prevBox[k + 3] : part.box[k + 3];
        }
        part.move = Math.sqrt(maxHips2);
        part.world = Math.sqrt(maxWorld2);
      } else {
        part.prevBox.set(part.box);
        part.sweptBox.set(part.box);
        part.move = 0;
        part.world = 0;
      }
    }

    for (let i = 0; i < things.length; i++) {
      const th = things[i];
      const vis = isShown(th.mesh);
      th.hadPrevVisible = allowPrev && th.visibleNow;
      th.visibleNow = vis;
      if (!vis) continue;
      th.seenFrames++;
      if (th.geometry && th.mesh.geometry && th.geometry !== th.mesh.geometry) {
        const idx = geometryIndex(th.mesh.geometry);
        if (idx.length >= 12 && idx.length <= 90000) {
          const groups = splitShells(th.mesh, idx);
          if (groups.size <= 60) {
            const { maxExt, minExt } = worldExtentsOf(th.mesh);
            const maxSubdiv = maxExt > 2.5 && minExt >= 0.25 ? 20 : 160;
            const rebuilt = [];
            for (const tris of groups.values()) {
              const s = createSolid(th.mesh, { index: tris, closeRims: false, space, tag: th.baseLabel, maxSubdiv });
              if (s.rim > 0) continue;
              s.prevP = new Float64Array(s.nv * 3);
              s.prevBox = new Float64Array(6);
              s.hasPrev = false;
              rebuilt.push(s);
            }
            if (rebuilt.length) {
              th.solids = rebuilt;
              th.geometry = th.mesh.geometry;
              th.dynamicLocal = true;
              th.hadPrevVisible = false;
              for (let pIdx = 0; pIdx < pairs.length; pIdx++) {
                if (pairs[pIdx].B === th) {
                  pairs[pIdx].slack = -1;
                  pairs[pIdx].skipUntil = -1;
                }
              }
            }
          }
        }
      }
      if (th.seatFronts) refreshSeatFronts(th.seatFronts);
      const savePrevious = th.hadPrevVisible;
      if (savePrevious) th.prevBox.set(th.box);
      let maxWorld2 = 0;
      for (let j = 0; j < th.solids.length; j++) {
        const s = th.solids[j];
        s.visibleNow = true;
        const hadPrev = savePrevious && s.loaded;
        s.load(stamp, hadPrev ? s.prevP : null, hadPrev ? s.prevBox : null);
        if (s.hasNonFinite) {
          emitNonFiniteThing(th, frame);
          continue;
        }
        if (hadPrev && !s.still) s.hasPrev = true;
        if (hadPrev && !s.still) {
          const prev = s.prevP, curr = s.p;
          for (let k = 0; k < curr.length; k += 3) {
            const wx = prev[k] - curr[k], wy = prev[k + 1] - curr[k + 1], wz = prev[k + 2] - curr[k + 2];
            const w2 = wx * wx + wy * wy + wz * wz;
            if (w2 > maxWorld2) maxWorld2 = w2;
          }
        }
      }
      unionVisibleBoxes(th.solids, th.box);
      if (savePrevious) {
        for (let k = 0; k < 3; k++) {
          th.sweptBox[k] = th.prevBox[k] < th.box[k] ? th.prevBox[k] : th.box[k];
          th.sweptBox[k + 3] = th.prevBox[k + 3] > th.box[k + 3] ? th.prevBox[k + 3] : th.box[k + 3];
        }
        th.world = Math.sqrt(maxWorld2);
      } else {
        th.prevBox.set(th.box);
        th.sweptBox.set(th.box);
        th.world = 0;
      }
    }

    for (let i = 0; i < pairs.length; i++) {
      const q = pairs[i];
      if (!q.awayCount || !q.A.visibleNow) continue;
      const savePrev = q.A.hadPrevVisible;
      if (savePrev) q.prevAwayBuf.set(q.awayBuf);
      for (let w = 0; w < q.awayCount; w++) {
        const [node, radius] = q.rule.away[w];
        node.getWorldPosition(_v0);
        const k = 4 * w;
        q.awayBuf[k] = _v0.x;
        q.awayBuf[k + 1] = _v0.y;
        q.awayBuf[k + 2] = _v0.z;
        q.awayBuf[k + 3] = radius * radius;
      }
      if (!savePrev) q.prevAwayBuf.set(q.awayBuf);
    }
  }

  function recordCandidate(q, frameVal, d, effLimit, prevFrame, currFrame, subU, prevHit = false, currHit = false) {
    if (!worstOverall || d > worstOverall.measured) {
      worstOverall = {
        code: q.code,
        id: q.id,
        with: q.withWho,
        partA: q.partA,
        partB: q.partB,
        frame: frameVal,
        measured: round(d),
        required: round(effLimit),
      };
    }
    if (d <= effLimit) return;
    const prev = frameHits.get(q.key);
    if (!prev || d > prev.d) {
      frameHits.set(q.key, {
        q,
        d,
        baseLimit: effLimit,
        frame: frameVal,
        prevFrame,
        currFrame,
        subU,
        prevHit,
        currHit,
        ax: best.ax, ay: best.ay, az: best.az,
        ox: best.ox, oy: best.oy, oz: best.oz,
      });
    }
  }

  function flushFrameHits(frameIdx, isSubFrame) {
    for (const [key, hit] of frameHits) {
      const { q, d, baseLimit, frame, prevFrame, currFrame, subU, prevHit, currHit } = hit;
      const acc = findMatchingAccept(accepts, q.code, q.id, q.partA, q.withWho, q.partB, frame, prevFrame, currFrame, isSubFrame, subU, prevHit, currHit, q.rawPartB);
      if (acc) {
        if (d <= acc.depth) {
          acc.used = true;
          if (d > acc.measured) {
            acc.measured = d;
            acc.required = baseLimit;
            acc.frame = frame;
          }
          if (acc.firstFrame === null) acc.firstFrame = frame;
          acc.lastFrame = frame;
          if (acc.lastCountedFrame !== frameIdx) {
            acc.frames++;
            acc.lastCountedFrame = frameIdx;
          }
          // Close any open violation stretch so `quick` never merges across an accepted gap.
          const openSt = activeStretches.get(key);
          if (openSt) {
            closedStretches.push(openSt);
            activeStretches.delete(key);
          }
          continue;
        }
        acc.exceeded = true;
      }
      const req = acc ? Math.max(baseLimit, acc.depth) : baseLimit;
      let st = activeStretches.get(key);
      if (st && frameIdx - st.lastIdx > maxStretchGap) {
        closedStretches.push(st);
        st = null;
      }
      if (!st) {
        const wayOut = [hit.ox, hit.oy, hit.oz];
        st = {
          code: q.code,
          id: q.id,
          with: q.withWho,
          partA: q.partA,
          partB: q.partB,
          figureA: q.A.figure,
          figureB: q.B.prop ? null : q.B.figure,
          thingB: q.B.prop ? q.B : null,
          frame,
          from: frame,
          until: frame,
          frames: 1,
          lastIdx: frameIdx,
          lastCountedIdx: frameIdx,
          measured: d,
          required: req,
          at: [hit.ax, hit.ay, hit.az],
          wayOut,
          dir: directionWords(q.A.figure, wayOut),
          bestPrevFrame: prevFrame,
          bestCurrFrame: currFrame,
          bestSubU: subU,
        };
        activeStretches.set(key, st);
      } else {
        st.until = frame;
        st.lastIdx = frameIdx;
        if (st.lastCountedIdx !== frameIdx) {
          st.frames++;
          st.lastCountedIdx = frameIdx;
        }
        if (d > st.measured) {
          const wayOut = [hit.ox, hit.oy, hit.oz];
          st.measured = d;
          st.required = req;
          st.partB = q.partB;
          st.frame = frame;
          st.at = [hit.ax, hit.ay, hit.az];
          st.wayOut = wayOut;
          st.dir = directionWords(q.A.figure, wayOut);
          st.bestPrevFrame = prevFrame;
          st.bestCurrFrame = currFrame;
          st.bestSubU = subU;
        }
      }
    }
    frameHits.clear();
  }

  function saveCurrentPart(part) {
    if (!part.savedBox) part.savedBox = new Float64Array(6);
    part.savedBox.set(part.box);
    for (let i = 0; i < part.solids.length; i++) {
      const s = part.solids[i];
      if (s.still || !s.visibleNow || s.hasNonFinite) continue;
      if (!s.currP) {
        s.currP = new Float64Array(s.p.length);
        s.currBox = new Float64Array(6);
      }
      s.currP.set(s.p);
      s.currBox.set(s.box);
    }
  }

  function interpPart(part, u) {
    let changed = false;
    for (let i = 0; i < part.solids.length; i++) {
      const s = part.solids[i];
      if (s.still || !s.visibleNow || s.hasNonFinite) continue;
      s.loadInterpolated(s.prevP, s.currP, u);
      changed = true;
    }
    if (changed) unionVisibleBoxes(part.solids, part.box);
  }

  function restorePart(part) {
    for (let i = 0; i < part.solids.length; i++) {
      const s = part.solids[i];
      if (s.still || !s.visibleNow || s.hasNonFinite) continue;
      s.restorePositions(s.currP, s.currBox);
    }
    part.box.set(part.savedBox);
  }

  /** Checks straight-line intermediate steps between `prevFrame` and `currFrame` for fast pairs. */
  function checkBetweenFrames(frameIdx, prevFrame, currFrame, span) {
    for (let i = 0; i < pairs.length; i++) {
      const q = pairs[i];
      const A = q.A, B = q.B;
      if (!A.visibleNow || !A.hadPrevVisible) continue;
      if (!B.visibleNow || !B.hadPrevVisible) continue;
      if (quick && !q.hasAccept && frameIdx < q.skipUntil) continue;
      const move = q.same ? A.move + B.move : A.world + B.world;
      if (move <= q.stepLimit) continue;
      if (!boxesMeet(A.sweptBox, B.sweptBox)) continue;

      const lim = q.kind === 'thing' ? thingPairLimit(A, B, limits) : q.baseLimit;
      const frontLim = q.frontLimit;
      const seatFronts = B.prop ? B.seatFronts : null;
      const steps = Math.min(256, Math.ceil(move / q.stepLimit));
      saveCurrentPart(A);
      saveCurrentPart(B);
      let deepest = 0;
      let deepestLim = lim;
      let deepestExcess = -lim;
      let deepestFrame = prevFrame;
      let deepestU = 0;
      let bestAx = 0, bestAy = 0, bestAz = 0, bestOx = 0, bestOy = 0, bestOz = 0;

      for (let k = 1; k < steps; k++) {
        const u = k / steps;
        interpPart(A, u);
        interpPart(B, u);
        if (!boxesMeet(A.box, B.box)) continue;
        if (q.awayCount) {
          for (let w = 0; w < q.awayCount; w++) {
            const o = 4 * w;
            q.interpAwayBuf[o] = q.prevAwayBuf[o] + u * (q.awayBuf[o] - q.prevAwayBuf[o]);
            q.interpAwayBuf[o + 1] = q.prevAwayBuf[o + 1] + u * (q.awayBuf[o + 1] - q.prevAwayBuf[o + 1]);
            q.interpAwayBuf[o + 2] = q.prevAwayBuf[o + 2] + u * (q.awayBuf[o + 2] - q.prevAwayBuf[o + 2]);
            q.interpAwayBuf[o + 3] = q.awayBuf[o + 3];
          }
        }
        const pWs = A.parentWs || 1;
        measureBetween(A, B, q.rule, q.interpAwayBuf, q.awayCount, 2 * lim, seatFronts, lim, frontLim, best, counter, false);
        if (quick && (A.hand || B.hand) && best.excess <= 0 && (best.d > best.lim - 0.0025 * pWs || Math.min(minBoxDim(A.box), minBoxDim(B.box)) < 0.035 * pWs)) {
          measureBetween(A, B, q.rule, q.interpAwayBuf, q.awayCount, 2 * lim, seatFronts, lim, frontLim, best, counter, true);
        }
        if (best.excess > deepestExcess || (deepestExcess <= 0 && best.excess <= 0 && best.d > deepest)) {
          deepest = best.d;
          deepestLim = best.lim;
          deepestExcess = best.excess;
          deepestFrame = round(prevFrame + u * span, 2);
          deepestU = u;
          bestAx = best.ax; bestAy = best.ay; bestAz = best.az;
          bestOx = best.ox; bestOy = best.oy; bestOz = best.oz;
        }
      }

      restorePart(A);
      restorePart(B);

      if (deepest > 0) {
        let currHit = false;
        if (deepest > deepestLim && q.hasAccept && currFrame > prevFrame) {
          if (boxesMeet(A.box, B.box)) {
            const pWs = A.parentWs || 1;
            measureBetween(A, B, q.rule, q.awayBuf, q.awayCount, 2 * lim, seatFronts, lim, frontLim, best, counter, false);
            if (quick && (A.hand || B.hand) && best.excess <= 0 && (best.d > best.lim - 0.0025 * pWs || Math.min(minBoxDim(A.box), minBoxDim(B.box)) < 0.035 * pWs)) {
              measureBetween(A, B, q.rule, q.awayBuf, q.awayCount, 2 * lim, seatFronts, lim, frontLim, best, counter, true);
            }
            currHit = best.excess > 0;
          }
        }
        best.ax = bestAx; best.ay = bestAy; best.az = bestAz;
        best.ox = bestOx; best.oy = bestOy; best.oz = bestOz;
        recordCandidate(q, deepestFrame, deepest, deepestLim, prevFrame, currFrame, deepestU, q.prevHit, currHit);
      }
    }
    if (frameHits.size) flushFrameHits(frameIdx, true);
  }

  // Main timeline loop. Steps up to 0.1 s (`span / fps <= 0.1`) are swept linearly between frames;
  // larger gaps are not swept, are counted in `checked.gapsSkipped`, and emit `FRAME_GAPS_SKIPPED`.
  const maxSweepFrames = 0.1 * fps + 1e-9;
  let betweenFrames = 0;
  let gapsSkipped = 0;
  let largestGap = 0;
  let framesDone = 0;
  for (let fi = 0; fi < frameList.length; fi++) {
    const frame = frameList[fi];
    const span = fi > 0 ? frame - frameList[fi - 1] : 0;
    const sweepable = fi > 0 && span <= maxSweepFrames;
    if (fi > 0) poseAt(frame);
    loadAllSolids(fi, frame, sweepable);

    if (sweepable) {
      checkBetweenFrames(fi, frameList[fi - 1], frame, span);
      betweenFrames++;
    } else if (fi > 0) {
      gapsSkipped++;
      if (span > largestGap) largestGap = span;
      // Gap > 0.1 s: never sweep linearly across skipped frames, never carry slack or quick-skip
      // across the jump, and close any open violation stretches.
      for (const st of activeStretches.values()) closedStretches.push(st);
      activeStretches.clear();
      for (const st of activeCrush.values()) closedCrush.push(st);
      activeCrush.clear();
      for (let i = 0; i < pairs.length; i++) {
        pairs[i].slack = -1;
        pairs[i].skipUntil = -1;
        pairs[i].prevHit = false;
      }
    }

    for (let i = 0; i < pairs.length; i++) {
      const q = pairs[i];
      const A = q.A, B = q.B;
      if (!A.visibleNow || !B.visibleNow) {
        q.slack = -1;
        continue;
      }

      const lim = q.kind === 'thing' ? thingPairLimit(A, B, limits) : q.baseLimit;
      const frontLim = q.frontLimit;
      const seatFronts = B.prop ? B.seatFronts : null;
      if (lim !== q.lastLimit) {
        q.slack = -1;
        q.lastLimit = lim;
      }

      if (quick && !q.hasAccept && fi < q.skipUntil) continue;

      const move = q.same ? A.move + B.move : A.world + B.world;
      const hadPrevPair = A.hadPrevVisible && B.hadPrevVisible;
      if (hadPrevPair && q.slack > 0) {
        q.slack -= move;
        if (q.slack > 0) { q.prevHit = false; continue; }
      }

      if (!boxesMeet(A.box, B.box)) {
        q.slack = boxGap(A.box, B.box) + lim;
        q.prevHit = false;
        continue;
      }

      const pWs = A.parentWs || 1;
      measureBetween(A, B, q.rule, q.awayBuf, q.awayCount, 2 * lim, seatFronts, lim, frontLim, best, counter, false);
      // In `quick`, re-sample hand pairs at 6 mm whenever within 2.5 mm of the limit (or on tiny objects)
      // so `quick` and `exact` always report the same pairs.
      if (quick && (A.hand || B.hand) && best.excess <= 0 && (best.d > best.lim - 0.0025 * pWs || Math.min(minBoxDim(A.box), minBoxDim(B.box)) < 0.035 * pWs)) {
        measureBetween(A, B, q.rule, q.awayBuf, q.awayCount, 2 * lim, seatFronts, lim, frontLim, best, counter, true);
      }

      const d = best.d;
      const effLim = best.lim;
      const excess = best.excess;
      q.prevHit = excess > 0;
      if (d > 0) recordCandidate(q, frame, d, effLim, frame, frame, 0, q.prevHit, q.prevHit);

      if (excess > 0) {
        const acc = findMatchingAccept(accepts, q.code, q.id, q.partA, q.withWho, q.partB, frame, frame, frame, false, 0, true, true, q.rawPartB);
        if (acc && d <= acc.depth) {
          q.slack = -1;
        } else {
          q.slack = -1;
          if (quick && !q.hasAccept) q.skipUntil = fi + 10;
        }
      } else if (best.nearAway || (frontLim > lim && d > lim)) {
        q.slack = 0;
      } else {
        q.slack = lim - d;
      }
    }

    if (frameHits.size) flushFrameHits(fi, false);

    // Check unpressed leg-on-leg crush limits on every visible clothed figure (exits in one AABB test when apart).
    for (let i = 0; i < figEntries.length; i++) {
      const fe = figEntries[i];
      if (!fe.visibleNow || !fe.figure.garments) continue;
      const pr = pressOf(fe.figure);
      if (pr.ok) continue;
      for (const hit of pr.crushed) {
        const key = `${fe.figure.name}|${hit.side}|${hit.place}`;
        let st = activeCrush.get(key);
        if (st && fi - st.lastIdx > 1) { closedCrush.push(st); st = null; }
        if (!st) {
          st = { id: fe.figure.name, from: frame, until: frame, frames: 1, lastIdx: fi, frame, hit };
          activeCrush.set(key, st);
        } else {
          st.until = frame; st.lastIdx = fi; st.frames++;
          if (hit.excess > st.hit.excess || (hit.excess === st.hit.excess && hit.depth > st.hit.depth)) { st.frame = frame; st.hit = hit; }
        }
      }
    }
    framesDone++;
  }

  // Closing transition across the loop join (`last -> first`) when `loop: true`.
  // Swept only when the frame list covers the loop continuously with no skipped gaps > 0.1 s.
  if (loop && frameList.length >= 2) {
    if (gapsSkipped === 0) {
      const lastFrame = frameList[frameList.length - 1];
      const loopSpan = Math.min(maxSweepFrames, lastFrame - frameList[frameList.length - 2]);
      poseAt(frameList[0]);
      loadAllSolids(frameList.length, frameList[0], true);
      checkBetweenFrames(frameList.length, lastFrame, frameList[0], loopSpan);
      betweenFrames++;
    } else {
      gapsSkipped++;
    }
  }
  if (gapsSkipped > 0) {
    warnings.push({
      code: 'FRAME_GAPS_SKIPPED',
      id: 'auditBodies',
      gapsSkipped,
      largestGap,
      largestGapSeconds: round(largestGap / fps, 3),
      fps,
      fpsDefault: !fpsGiven,
      message: `auditBodies: skipped between-frame sweep across ${gapsSkipped} gap(s) > 0.1 s (largest ${largestGap} frames, ${(largestGap / fps).toFixed(2)} s at ${fps} fps${fpsGiven ? '' : ' default'})`,
    });
  }

  for (const fe of figEntries) {
    if (fe.seenFrames === 0) {
      throw new RangeError(
        `${fe.figure.name}: figure was hidden in all ${framesAsked} frames; the stage or figure is switched off — pose it through director.evaluate(frame)`,
      );
    }
  }

  for (const st of activeStretches.values()) closedStretches.push(st);
  for (const st of activeCrush.values()) closedCrush.push(st);

  /**
   * True `wayOut` refinement (cold path: runs once per violation stretch on its deepest frame).
   * Evaluates shifted poses with ZERO vertex copies and ZERO BVH refits by offsetting sample
   * queries directly (`pA + d` against `B`, `pB - d` against `A`), checking shifted AABBs first
   * and returning on the first violating sample. Sets `wayOut = null` if nothing <= 300 mm frees it.
   */
  function refineWayOuts(stretches) {
    if (!stretches.length) return;
    const savedSamples = counter.samples;
    const byKey = new Map();
    for (let i = 0; i < stretches.length; i++) {
      const st = stretches[i];
      const k = `${st.bestPrevFrame}|${st.bestCurrFrame}|${st.bestSubU}`;
      let list = byKey.get(k);
      if (!list) byKey.set(k, (list = []));
      list.push(st);
    }

    const partsMatching = (fig, label) => {
      const fe = figEntries.find((e) => e.figure === fig);
      if (!fe) return [];
      if (label === 'handL' || label === 'handR') {
        const side = label.slice(-1);
        return fe.parts.filter((p) => p.hand === side && p.visibleNow);
      }
      return fe.parts.filter((p) => p.name === label && p.visibleNow);
    };

    const boxClearDist = (a, b, ux, uy, uz) => {
      let bestD = Infinity;
      if (ux > 1e-6) { const d = (b[3] - a[0]) / ux; if (d < bestD) bestD = d; }
      else if (ux < -1e-6) { const d = (a[3] - b[0]) / (-ux); if (d < bestD) bestD = d; }
      if (uy > 1e-6) { const d = (b[4] - a[1]) / uy; if (d < bestD) bestD = d; }
      else if (uy < -1e-6) { const d = (a[4] - b[1]) / (-uy); if (d < bestD) bestD = d; }
      if (uz > 1e-6) { const d = (b[5] - a[2]) / uz; if (d < bestD) bestD = d; }
      else if (uz < -1e-6) { const d = (a[5] - b[2]) / (-uz); if (d < bestD) bestD = d; }
      return bestD > 0 ? bestD : 0;
    };

    const shiftedBoxesMeet = (a, b, dx, dy, dz) =>
      a[0] + dx <= b[3] && a[3] + dx >= b[0]
      && a[1] + dy <= b[4] && a[4] + dy >= b[1]
      && a[2] + dz <= b[5] && a[5] + dz >= b[2];

    const solidSamplesOf = (s, useFine) => {
      if (useFine) {
        const f = s.pointsFine(0.006 * (s.parentWs || 1));
        return { pts: f.pts, count: f.count };
      }
      return { pts: s.points(), count: s.sampleCount };
    };

    let stamp = frameList.length + 100;

    for (const group of byKey.values()) {
      const sample = group[0];
      if (sample.bestSubU > 0) {
        poseAt(sample.bestPrevFrame);
        loadAllSolids(stamp++, sample.bestPrevFrame, false);
        poseAt(sample.bestCurrFrame);
        loadAllSolids(stamp++, sample.bestCurrFrame, true);
      } else {
        poseAt(sample.bestCurrFrame);
        loadAllSolids(stamp++, sample.bestCurrFrame, false);
      }

      for (let gi = 0; gi < group.length; gi++) {
        const st = group[gi];
        const partsA = partsMatching(st.figureA, st.partA);
        const partsB = st.thingB ? [st.thingB] : partsMatching(st.figureB, st.partB);
        if (!partsA.length || !partsB.length) continue;

        if (st.bestSubU > 0) {
          for (const p of partsA) { saveCurrentPart(p); interpPart(p, st.bestSubU); }
          for (const p of partsB) { saveCurrentPart(p); interpPart(p, st.bestSubU); }
        }

        // Pre-build solid pair specs & sample caches once per stretch (zero per-step copies/refits).
        const pairSpecs = [];
        for (let ia = 0; ia < partsA.length; ia++) {
          const pA = partsA[ia];
          const fineA = Boolean(pA.hand);
          for (let ib = 0; ib < partsB.length; ib++) {
            const pB = partsB[ib];
            const fineB = Boolean(pB.hand);
            const isThing = Boolean(pB.prop);
            const rule = isThing ? {} : pairRule(pA, pB, limits);
            if (!rule) continue;
            const lim = isThing ? thingPairLimit(pA, pB, limits) : rule.limit;
            const frontLim = isThing ? seatFrontThighLimit(pA, pB, limits) : 0;
            const seatFronts = isThing ? pB.seatFronts : null;
            const figScale = figureWorldScale(pA.figure);
            const only = rule.only ?? null;
            const checkAB = !only || pA.base === only;
            const checkBA = !only || pB.base === only;
            let awayBuf = null;
            const awayCount = rule.away ? rule.away.length : 0;
            if (awayCount) {
              awayBuf = new Float64Array(awayCount * 4);
              for (let w = 0; w < awayCount; w++) {
                const [node, radius] = rule.away[w];
                node.getWorldPosition(_v0);
                awayBuf[4 * w] = _v0.x;
                awayBuf[4 * w + 1] = _v0.y;
                awayBuf[4 * w + 2] = _v0.z;
                awayBuf[4 * w + 3] = radius * radius;
              }
            }
            const solidPairs = [];
            for (let saI = 0; saI < pA.solids.length; saI++) {
              const sa = pA.solids[saI];
              if (!sa.visibleNow || sa.hasNonFinite) continue;
              if (rule.bend && (sa.tag === 'bend' || sa.tag === 'joint')) continue;
              const sampA = solidSamplesOf(sa, fineA);
              for (let sbI = 0; sbI < pB.solids.length; sbI++) {
                const sb = pB.solids[sbI];
                if (!sb.visibleNow || sb.hasNonFinite) continue;
                if (rule.bend && (sb.tag === 'bend' || sb.tag === 'joint')) continue;
                const sampB = solidSamplesOf(sb, fineB);
                solidPairs.push({ sa, sb, ptsA: sampA.pts, nA: sampA.count, ptsB: sampB.pts, nB: sampB.count });
              }
            }
            if (solidPairs.length) {
              pairSpecs.push({
                pA, pB, rule, lim, frontLim, seatFronts, figScale,
                checkAB, checkBA, awayBuf, awayCount, solidPairs,
                exceededReq: st.required > lim ? st.required : 0,
              });
            }
          }
        }

        const isFreeAt = (ux, uy, uz, dist) => {
          const dx = ux * dist, dy = uy * dist, dz = uz * dist;
          for (let k = 0; k < pairSpecs.length; k++) {
            const sp = pairSpecs[k];
            if (!shiftedBoxesMeet(sp.pA.box, sp.pB.box, dx, dy, dz)) continue;
            const { rule, lim, frontLim, seatFronts, figScale, checkAB, checkBA, awayBuf, awayCount, solidPairs, exceededReq } = sp;
            const hasFront = frontLim > lim && seatFronts && seatFronts.length > 0;
            const baseReq = exceededReq > lim ? exceededReq : lim;

            for (let si = 0; si < solidPairs.length; si++) {
              const { sa, sb, ptsA, nA, ptsB, nB } = solidPairs[si];
              if (!shiftedBoxesMeet(sa.box, sb.box, dx, dy, dz)) continue;

              if (rule.fold) {
                const aIsPalm = sa.digit === 5;
                const digitSolid = aIsPalm ? sb : sa;
                const palmSolid = aIsPalm ? sa : sb;
                const dPts = aIsPalm ? ptsB : ptsA;
                const dN = aIsPalm ? nB : nA;
                const sdx = aIsPalm ? -dx : dx, sdy = aIsPalm ? -dy : dy, sdz = aIsPalm ? -dz : dz;
                if (digitSolid.tipIdx === undefined) {
                  let idx = digitSolid.src.indexOf(digitSolid.pole);
                  if (idx < 0) idx = 0;
                  digitSolid.tipIdx = idx;
                }
                const tipO = 3 * digitSolid.tipIdx;
                const tx = digitSolid.p[tipO], ty = digitSolid.p[tipO + 1], tz = digitSolid.p[tipO + 2];
                const r2 = ((digitSolid.digit === 0 ? 0.026 : 0.036) * figScale) ** 2;
                const pb = palmSolid.box;
                for (let i = 0; i < dN; i++) {
                  const o = 3 * i;
                  const rx = dPts[o], ry = dPts[o + 1], rz = dPts[o + 2];
                  if ((rx - tx) ** 2 + (ry - ty) ** 2 + (rz - tz) ** 2 > r2) continue;
                  const qx = rx + sdx, qy = ry + sdy, qz = rz + sdz;
                  if (qx <= pb[0] || qy <= pb[1] || qz <= pb[2] || qx >= pb[3] || qy >= pb[4] || qz >= pb[5]) continue;
                  if (depthAtXYZ(palmSolid, qx, qy, qz, baseReq) > baseReq) return false;
                }
                continue;
              }

              if (checkAB) {
                const bx = sb.box;
                const bx0 = bx[0], bx1 = bx[1], bx2 = bx[2], bx3 = bx[3], bx4 = bx[4], bx5 = bx[5];
                const neckCheck = Boolean(sa.beard && sb.cloth && sb.neckCap);
                for (let i = 0; i < nA; i++) {
                  const o = 3 * i;
                  const qx = ptsA[o] + dx, qy = ptsA[o + 1] + dy, qz = ptsA[o + 2] + dz;
                  if (qx <= bx0 || qy <= bx1 || qz <= bx2 || qx >= bx3 || qy >= bx4 || qz >= bx5) continue;
                  if (neckCheck && inNeckCap(sb, qx, qy, qz, figScale)) continue;
                  if (awayCount > 0) {
                    let ex = false;
                    for (let w = 0; w < awayCount; w++) {
                      const wk = 4 * w;
                      if ((qx - awayBuf[wk]) ** 2 + (qy - awayBuf[wk + 1]) ** 2 + (qz - awayBuf[wk + 2]) ** 2 < awayBuf[wk + 3]) { ex = true; break; }
                    }
                    if (ex) continue;
                  }
                  const req = hasFront && inSeatFrontEdge(seatFronts, qx, qy, qz, figScale) ? Math.max(frontLim, exceededReq) : baseReq;
                  if (depthAtXYZ(sb, qx, qy, qz, req) > req) return false;
                }
              }

              if (checkBA) {
                const ax = sa.box;
                const ax0 = ax[0], ax1 = ax[1], ax2 = ax[2], ax3 = ax[3], ax4 = ax[4], ax5 = ax[5];
                const neckCheck = Boolean(sb.beard && sa.cloth && sa.neckCap);
                for (let i = 0; i < nB; i++) {
                  const o = 3 * i;
                  const wx = ptsB[o], wy = ptsB[o + 1], wz = ptsB[o + 2];
                  const qx = wx - dx, qy = wy - dy, qz = wz - dz;
                  if (qx <= ax0 || qy <= ax1 || qz <= ax2 || qx >= ax3 || qy >= ax4 || qz >= ax5) continue;
                  if (neckCheck && inNeckCap(sa, qx, qy, qz, figScale)) continue;
                  if (awayCount > 0) {
                    let ex = false;
                    for (let w = 0; w < awayCount; w++) {
                      const wk = 4 * w;
                      if ((wx - awayBuf[wk]) ** 2 + (wy - awayBuf[wk + 1]) ** 2 + (wz - awayBuf[wk + 2]) ** 2 < awayBuf[wk + 3]) { ex = true; break; }
                    }
                    if (ex) continue;
                  }
                  const req = hasFront && inSeatFrontEdge(seatFronts, wx, wy, wz, figScale) ? Math.max(frontLim, exceededReq) : baseReq;
                  if (depthAtXYZ(sa, qx, qy, qz, req) > req) return false;
                }
              }
            }
          }
          return true;
        };

        const dirs = buildCandidateDirections(st.figureA, st.wayOut, partsA, partsB);
        const parentWs = figureWorldScale(st.figureA) / (st.figureA.scale || 1);
        const MAX_SHIFT = 0.300 * parentWs;
        const STEP = 0.020 * parentWs;
        let bestDist = Infinity;
        let bestVec = null;

        for (let di = 0; di < dirs.length; di++) {
          const [ux, uy, uz] = dirs[di];
          let dBoxMax = 0;
          for (let k = 0; k < pairSpecs.length; k++) {
            const dSep = boxClearDist(pairSpecs[k].pA.box, pairSpecs[k].pB.box, ux, uy, uz);
            if (dSep > dBoxMax) dBoxMax = dSep;
          }
          const cap = Math.min(MAX_SHIFT, bestDist, dBoxMax + 1e-4);
          if (cap <= 1e-4) break;
          let foundHi = -1;
          let foundLo = 0;
          if (di === 0) {
            const guess = Math.min(cap, Math.max(st.measured, 0.005));
            if (isFreeAt(ux, uy, uz, guess)) { foundHi = guess; foundLo = 0; }
          }
          if (foundHi < 0) {
            if (cap <= STEP) {
              if (isFreeAt(ux, uy, uz, cap)) { foundHi = cap; foundLo = 0; }
            } else {
              for (let d = STEP; d <= cap + 1e-6; d += STEP) {
                const probe = Math.min(d, cap);
                if (isFreeAt(ux, uy, uz, probe)) { foundHi = probe; foundLo = Math.max(0, probe - STEP); break; }
                if (probe >= cap) break;
              }
            }
          }
          if (foundHi < 0) continue;
          let lo = foundLo;
          let hi = foundHi;
          for (let it = 0; it < 7; it++) {
            const mid = 0.5 * (lo + hi);
            if (isFreeAt(ux, uy, uz, mid)) hi = mid;
            else lo = mid;
          }
          if (hi < bestDist && hi <= MAX_SHIFT + 1e-9 && isFreeAt(ux, uy, uz, hi)) {
            bestDist = hi;
            bestVec = [ux * hi, uy * hi, uz * hi];
          }
        }

        if (st.bestSubU > 0) {
          for (const p of partsA) restorePart(p);
          for (const p of partsB) restorePart(p);
        }

        if (bestVec) {
          st.wayOut = bestVec;
          st.dir = directionWords(st.figureA, bestVec);
        } else {
          st.wayOut = null;
          st.dir = null;
        }
      }
    }
    counter.samples = savedSamples;
  }

  refineWayOuts(closedStretches);

  // Record any scene things that remained hidden across every frame of the run.
  let shownThingsCount = 0;
  for (let i = 0; i < things.length; i++) {
    const th = things[i];
    if (th.seenFrames > 0) shownThingsCount++;
    else recordSkip(th.mesh, th.name, 'hiddenThings', 'hidden in all frames');
  }

  // Validate `accept` names now that every shown figure has been mapped.
  const validPartsByFig = new Map();
  for (const entry of figEntries) {
    const set = new Set(entry.parts.map((p) => p.name));
    if (entry.parts.some((p) => p.hand === 'L')) set.add('handL');
    if (entry.parts.some((p) => p.hand === 'R')) set.add('handR');
    validPartsByFig.set(entry.figure.name, set);
  }
  const validThingNames = new Set();
  for (const th of things) {
    validThingNames.add(th.ownerName);
    validThingNames.add(th.name);
    if (th.rawName) validThingNames.add(th.rawName);
  }

  const isHandSubpartName = (nm) => {
    if (!/[RL]$/.test(nm)) return false;
    const base = nm.slice(0, -1);
    return base === 'palm' || DIGIT_SET.has(base);
  };
  const handSideOf = (nm) => {
    if (!/[RL]$/.test(nm)) return '';
    const base = nm.slice(0, -1);
    return base === 'palm' || DIGIT_SET.has(base) ? nm.slice(-1) : '';
  };

  for (const e of accepts) {
    const ownParts = validPartsByFig.get(e.who);
    let known = Boolean(ownParts && ownParts.has(e.part));
    if (known) {
      let selfPart = null;
      if (ownParts.has(e.with)) selfPart = e.with;
      else if (e.with.startsWith('self.') && ownParts.has(e.with.slice(5))) selfPart = e.with.slice(5);
      else if (e.with.startsWith(`${e.who}.`) && ownParts.has(e.with.slice(e.who.length + 1))) selfPart = e.with.slice(e.who.length + 1);

      let otherOk = false;
      const dot = e.with.lastIndexOf('.');
      if (dot > 0) {
        const otherName = e.with.slice(0, dot);
        const otherPart = e.with.slice(dot + 1);
        const op = validPartsByFig.get(otherName);
        if (op && op.has(otherPart) && !isHandSubpartName(otherPart)) otherOk = true;
      }
      const thingOk = validThingNames.has(e.with);
      // Individual hand subparts (`palmR`, `thumbR`, `indexR`, ...) are only valid paired with another
      // part of the SAME hand; against trunk, other limbs, other people, or things, they collapse to `handL` / `handR`.
      if (isHandSubpartName(e.part)) {
        known = Boolean(selfPart && handSideOf(selfPart) === handSideOf(e.part));
      } else if (selfPart && isHandSubpartName(selfPart)) {
        known = handSideOf(e.part) === handSideOf(selfPart);
      } else {
        known = Boolean(selfPart) || otherOk || thingOk;
      }
    }
    if (!known) {
      e.unknown = true;
      staticViolations.push({
        code: 'ACCEPT_UNKNOWN',
        id: e.who,
        with: e.with,
        partA: e.part,
        partB: e.with,
        frame: null,
        from: e.from,
        until: e.to,
        frames: 0,
        measured: 0,
        required: e.depth,
        at: null,
        wayOut: null,
        message: `${e.who}: accept names unknown figure, part, or object (${e.part} with ${e.with})`,
        suggestedFix: { action: 'fixAccept', who: e.who, part: e.part, with: e.with },
      });
    }
  }

  const violations = [...staticViolations];
  if (framesDone !== framesAsked) {
    violations.push({
      code: 'INCOMPLETE_RUN',
      id: 'auditBodies',
      with: null,
      partA: null,
      partB: null,
      frame: null,
      from: frameList[0],
      until: frameList[frameList.length - 1],
      frames: framesDone,
      measured: framesDone,
      required: framesAsked,
      at: null,
      wayOut: null,
      message: `auditBodies completed only ${framesDone} of ${framesAsked} frames asked`,
      suggestedFix: { action: 'rerunAudit', framesAsked, framesDone },
    });
  }

  for (const st of closedStretches) {
    const wayOut = st.wayOut ? [round(st.wayOut[0]), round(st.wayOut[1]), round(st.wayOut[2])] : null;
    const entry = {
      code: st.code,
      id: st.id,
      with: st.with,
      partA: st.partA,
      partB: st.partB,
      frame: st.frame,
      from: st.from,
      until: st.until,
      frames: st.frames,
      measured: round(st.measured),
      required: round(st.required),
      at: [round(st.at[0]), round(st.at[1]), round(st.at[2])],
      wayOut,
      message: '',
      suggestedFix: {
        action: wayOut ? 'clear' : 'turn',
        id: st.id,
        part: st.partA,
        with: st.with,
        by: round(st.measured),
        wayOut,
      },
    };
    entry.message = formatMessage(entry, fps, st.dir);
    violations.push(entry);
  }

  for (const st of closedCrush) {
    const h = st.hit;
    const wayOut = h.wayOut ? [round(h.wayOut[0]), round(h.wayOut[1]), round(h.wayOut[2])] : null;
    const freeMm = Math.max(1, Math.round((wayOut ? Math.hypot(wayOut[0], wayOut[1], wayOut[2]) : Math.max(0, h.depth - h.limit)) * 1000));
    const span = st.from === st.until ? `frame ${st.from}` : `frames ${st.from} to ${st.until}`;
    violations.push({
      code: 'LIMB_CRUSHED', id: st.id, with: 'self', partA: h.limb, partB: h.otherLimb, place: h.place,
      share: round(h.share, 4), limit: round(h.limit), limitShare: round(h.limitShare, 4), ordinary: round(h.ordinary), excess: round(h.excess),
      frame: st.frame, from: st.from, until: st.until, frames: st.frames, measured: round(h.depth), required: round(h.limit),
      at: [round(h.at[0]), round(h.at[1]), round(h.at[2])], wayOut,
      message: `${st.id}: the ${h.side === 'L' ? 'left' : 'right'} ${h.place} is pressed ${(h.depth * 1000).toFixed(1)} mm (${(h.share * 100).toFixed(1)}%, limit ${(h.limit * 1000).toFixed(1)} mm) at ${(st.frame / fps).toFixed(2)} s (${span}); ${freeMm} mm apart frees it`,
      suggestedFix: { action: 'separateLegs', id: st.id, part: h.limb, with: h.otherLimb, place: h.place, share: round(h.share, 4), limit: round(h.limit), wayOut },
    });
  }

  const accepted = [];
  for (const e of accepts) {
    if (e.unknown) continue;
    if (e.used) {
      accepted.push({
        who: e.who,
        part: e.part,
        with: e.with,
        depth: round(e.depth),
        measured: round(e.measured),
        required: round(e.required),
        frame: e.frame,
        from: e.firstFrame,
        until: e.lastFrame,
        frames: e.frames,
        why: e.why,
      });
    } else if (!e.exceeded) {
      violations.push({
        code: 'ACCEPT_NOT_NEEDED',
        id: e.who,
        with: e.with,
        partA: e.part,
        partB: e.with,
        frame: null,
        from: e.from,
        until: e.to,
        frames: 0,
        measured: 0,
        required: round(e.depth),
        at: null,
        wayOut: null,
        message: `${e.who}: accept for ${e.part} with ${e.with} (up to ${(e.depth * 1000).toFixed(1)} mm) was never needed`,
        suggestedFix: { action: 'removeAccept', who: e.who, part: e.part, with: e.with },
      });
    }
  }

  violations.sort((a, b) => (b.measured ?? 0) - (a.measured ?? 0) || (a.frame ?? 0) - (b.frame ?? 0) || a.id.localeCompare(b.id) || String(a.partA).localeCompare(String(b.partA)));

  const worst = violations.find((v) => v.measured > 0) ?? worstOverall;
  const shownPartsCount = allParts.filter((p) => p.seenFrames > 0).length;
  const checkedCounts = {
    figures: figList.length,
    parts: shownPartsCount,
    pairs: pairs.length,
    frames: framesDone,
    framesAsked,
    samples: counter.samples,
    ...(shownThingsCount > 0 ? { things: shownThingsCount } : {}),
    ...(skipped.total > 0 ? { skipped: skipped.total } : {}),
  };
  const report = withChecked(
    { ok: violations.length === 0, violations, warnings, accepted, worst, skipped: Object.freeze({ ...skipped }), framesAsked, framesDone },
    checkedCounts,
    { name: 'auditBodies' },
  );
  report.checked = Object.freeze({ ...report.checked, betweenFrames, gapsSkipped });
  return report;
}

/** Common gate form for composition with other audits in later rounds. */
export const bodiesGate = Object.freeze({
  name: 'bodies',
  needs: Object.freeze(['root', 'figures', 'evalFrame', 'end']),
  applies(input) {
    if (!input?.root || !input.figures) return false;
    if (Array.isArray(input.figures)) return input.figures.some(Boolean);
    if (input.figures.root && Array.isArray(input.figures.limbs)) return true;
    return typeof input.figures === 'object' && Object.values(input.figures).some(Boolean);
  },
  run(input) {
    return auditBodies(input);
  },
});

export { BODY_CONTACTS, bodyPartsOf } from './body_map.js';
export { createSolid } from './solid_depth.js';

// ── Resting Hand Float Audit (`REST_HAND_FLOAT`) ─────────────────────────────

export const REST_HAND_LIMITS = Object.freeze({
  default: 0.008,
  rest: 0.008,
  lap: 0.008,
  armrest: 0.008,
  table: 0.008,
  bed: 0.008,
  wall: 0.008,
  hug_back: 0.006,
  hug: 0.006,
  shoulder_pat: 0.004,
  pat: 0.004,
  chin: 0.004,
  jaw: 0.004,
  stationarySpeed: 0.04,
});

const _bvhStack = new Int32Array(256);

function pointBoxDistSq(b, o, x, y, z) {
  const dx = x < b[o] ? b[o] - x : x > b[o + 3] ? x - b[o + 3] : 0;
  const dy = y < b[o + 1] ? b[o + 1] - y : y > b[o + 4] ? y - b[o + 4] : 0;
  const dz = z < b[o + 2] ? b[o + 2] - z : z > b[o + 5] ? z - b[o + 5] : 0;
  return dx * dx + dy * dy + dz * dz;
}

/** Exact squared distance from point `(x, y, z)` to triangle `(a, b, c)` in flat vertex buffer `p`. */
function pointTriDistSq(p, a, b, c, x, y, z) {
  const ax = p[a], ay = p[a + 1], az = p[a + 2];
  const bx = p[b], by = p[b + 1], bz = p[b + 2];
  const cx = p[c], cy = p[c + 1], cz = p[c + 2];
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = x - ax, apy = y - ay, apz = z - az;
  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return apx * apx + apy * apy + apz * apz;
  const bpx = x - bx, bpy = y - by, bpz = z - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return bpx * bpx + bpy * bpy + bpz * bpz;
  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3 || 1);
    const rx = ax + v * abx - x, ry = ay + v * aby - y, rz = az + v * abz - z;
    return rx * rx + ry * ry + rz * rz;
  }
  const cpx = x - cx, cpy = y - cy, cpz = z - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return cpx * cpx + cpy * cpy + cpz * cpz;
  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6 || 1);
    const rx = ax + w * acx - x, ry = ay + w * acy - y, rz = az + w * acz - z;
    return rx * rx + ry * ry + rz * rz;
  }
  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6) || 1);
    const rx = bx + w * (cx - bx) - x, ry = by + w * (cy - by) - y, rz = bz + w * (cz - bz) - z;
    return rx * rx + ry * ry + rz * rz;
  }
  const denom = 1 / (va + vb + vc || 1);
  const v = vb * denom, w = vc * denom;
  const rx = ax + abx * v + acx * w - x;
  const ry = ay + aby * v + acy * w - y;
  const rz = az + abz * v + acz * w - z;
  return rx * rx + ry * ry + rz * rz;
}

/** Exact Euclidean gap from `(x, y, z)` to the exterior surface of `solid` (0 if touching or inside). */
function pointToSolidGap(solid, x, y, z, cap = Infinity) {
  if (!solid || solid.hasNonFinite || solid.nt <= 0) return Infinity;
  const b = solid.box;
  const boxD2 = pointBoxDistSq(b, 0, x, y, z);
  if (boxD2 >= cap * cap) return Infinity;
  if (boxD2 === 0 && depthAtXYZ(solid, x, y, z) > 0) return 0;

  if (solid.fit < 0 || !solid.bb) solid.refit();
  let bestD2 = cap * cap;
  const { bb, na, nb, nr, order, tri, p, cap: triCap } = solid;
  let sp = 0;
  _bvhStack[sp++] = 0;
  while (sp > 0) {
    const node = _bvhStack[--sp];
    if (pointBoxDistSq(bb, node * 6, x, y, z) >= bestD2) continue;
    const right = nr[node];
    if (right < 0) {
      const a = na[node], end = nb[node];
      for (let i = a; i < end; i++) {
        const t = order[i];
        if (triCap && triCap[t]) continue;
        const o = 3 * t;
        const d2 = pointTriDistSq(p, 3 * tri[o], 3 * tri[o + 1], 3 * tri[o + 2], x, y, z);
        if (d2 < bestD2) bestD2 = d2;
      }
    } else {
      const left = node + 1;
      const dL = pointBoxDistSq(bb, left * 6, x, y, z);
      const dR = pointBoxDistSq(bb, right * 6, x, y, z);
      if (dL < dR) {
        if (dR < bestD2) _bvhStack[sp++] = right;
        if (dL < bestD2) _bvhStack[sp++] = left;
      } else {
        if (dL < bestD2) _bvhStack[sp++] = left;
        if (dR < bestD2) _bvhStack[sp++] = right;
      }
    }
  }
  return bestD2 < Infinity ? Math.sqrt(bestD2) : Infinity;
}

function isFigureObject(x) {
  return Boolean(x && typeof x === 'object' && x.root && Array.isArray(x.arms) && x.arms.length >= 2);
}

function normalizeHandIndex(hand) {
  if (hand === 0 || hand === 'right' || hand === 'R' || hand === 'handR') return 0;
  if (hand === 1 || hand === 'left' || hand === 'L' || hand === 'handL') return 1;
  return null;
}

function vec3Array(v) {
  if (Array.isArray(v) && v.length >= 3 && typeof v[0] === 'number' && typeof v[1] === 'number' && typeof v[2] === 'number') {
    return [v[0], v[1], v[2]];
  }
  if (v && typeof v === 'object' && Number.isFinite(v.x) && Number.isFinite(v.y) && Number.isFinite(v.z)) {
    return [v.x, v.y, v.z];
  }
  return null;
}

/** Collects drawn hand skin surface points in world space (palm + digits only, strictly excluding forearm). */
function sampleHandPoints(figure, handIndex) {
  const arm = figure.arms?.[handIndex];
  const rigRoot = arm?.rig?.root;
  const pts = [];
  if (rigRoot) {
    const meshes = [];
    rigRoot.traverse((o) => {
      if (o.isMesh && o.geometry?.attributes?.position?.count && isShown(o)) meshes.push(o);
    });
    for (let mi = 0; mi < meshes.length; mi++) {
      const m = meshes[mi];
      m.updateMatrixWorld(true);
      const pos = m.geometry.attributes.position;
      const e = m.matrixWorld.elements;
      for (let i = 0; i < pos.count; i++) {
        const lx = pos.getX(i), ly = pos.getY(i), lz = pos.getZ(i);
        pts.push([
          e[0] * lx + e[4] * ly + e[8] * lz + e[12],
          e[1] * lx + e[5] * ly + e[9] * lz + e[13],
          e[2] * lx + e[6] * ly + e[10] * lz + e[14],
        ]);
      }
    }
  }
  if (!pts.length) {
    const w = figure.state?.hands?.[handIndex]?.wrist;
    if (w) pts.push([w.x, w.y, w.z]);
    else if (arm?.end) {
      arm.end.getWorldPosition(_v0);
      pts.push([_v0.x, _v0.y, _v0.z]);
    }
  }
  return pts;
}

function handWristWorld(figure, handIndex) {
  const w = figure.state?.hands?.[handIndex]?.wrist;
  if (w && Number.isFinite(w.x)) return [w.x, w.y, w.z];
  const arm = figure.arms?.[handIndex];
  if (arm?.end) {
    arm.end.getWorldPosition(_v0);
    return [_v0.x, _v0.y, _v0.z];
  }
  return null;
}

/** Collects meshes from a figure suitable as a contact surface for a given resting kind. */
function collectFigureSurfaceMeshes(fig, kind) {
  const meshes = [];
  const addTree = (obj, skipSet = null) => {
    if (!obj) return;
    obj.traverse((o) => {
      if (skipSet && skipSet.has(o)) return;
      if (o.isMesh && o.geometry?.attributes?.position?.count && isShown(o) && !isPureEffect(o)) {
        if (!meshes.includes(o)) meshes.push(o);
      }
    });
  };
  if (kind === 'chin' || kind === 'jaw') {
    addTree(fig.head);
    return meshes;
  }
  if (kind === 'lap') {
    for (const p of fig.garments?.parts ?? []) {
      if (p?.isMesh && (p.name?.endsWith('.trouser') || p.name?.endsWith('.garment') || p.name?.endsWith('.apron')) && isShown(p)) {
        meshes.push(p);
      }
    }
    if (!meshes.length && Array.isArray(fig.legs)) {
      for (const leg of fig.legs) if (leg?.a) addTree(leg.a);
    }
    return meshes;
  }
  // Exclude hands when targeting a partner's back or shoulder so partner hands cannot mask a gap.
  const excludeHands = new Set();
  if (kind === 'hug_back' || kind === 'hug' || kind === 'shoulder_pat' || kind === 'pat') {
    for (const arm of fig.arms ?? []) {
      if (arm?.rig?.root) arm.rig.root.traverse((o) => excludeHands.add(o));
    }
  }
  addTree(fig.root, excludeHands);
  return meshes;
}

function buildSurfaceEvaluator(rawSurface, kind, nameHint, solidCache) {
  if (!rawSurface) return null;
  const label = nameHint || rawSurface.name || kind || 'surface';

  // 1. NEngine Figure as target (e.g. partner in hug/pat, or own head/lap)
  if (isFigureObject(rawSurface)) {
    const meshes = collectFigureSurfaceMeshes(rawSurface, kind);
    const solids = meshes.map((m) => {
      let s = solidCache.get(m);
      if (!s) { s = createSolid(m); solidCache.set(m, s); }
      return s;
    });
    return {
      name: rawSurface.name || label,
      prepare(stamp) {
        rawSurface.root.updateMatrixWorld(true);
        for (let i = 0; i < solids.length; i++) solids[i].load(stamp);
      },
      distanceToPoint(x, y, z, cap) {
        let best = cap;
        for (let i = 0; i < solids.length; i++) {
          const d = pointToSolidGap(solids[i], x, y, z, best);
          if (d < best) { best = d; if (best === 0) return 0; }
        }
        return best;
      },
    };
  }

  // 2. THREE.Object3D (Mesh or Group)
  if (rawSurface.isObject3D) {
    const meshes = [];
    rawSurface.traverse((o) => {
      if (o.isMesh && o.geometry?.attributes?.position?.count && isShown(o) && !isPureEffect(o)) {
        meshes.push(o);
      }
    });
    const solids = meshes.map((m) => {
      let s = solidCache.get(m);
      if (!s) { s = createSolid(m); solidCache.set(m, s); }
      return s;
    });
    return {
      name: rawSurface.name || label,
      prepare(stamp) {
        rawSurface.updateMatrixWorld(true);
        for (let i = 0; i < solids.length; i++) solids[i].load(stamp);
      },
      distanceToPoint(x, y, z, cap) {
        let best = cap;
        for (let i = 0; i < solids.length; i++) {
          const d = pointToSolidGap(solids[i], x, y, z, best);
          if (d < best) { best = d; if (best === 0) return 0; }
        }
        return best;
      },
    };
  }

  // 3. Box3 or { min, max }
  if (rawSurface.min && rawSurface.max) {
    const mn = vec3Array(rawSurface.min);
    const mx = vec3Array(rawSurface.max);
    if (mn && mx) {
      const box = Float64Array.of(mn[0], mn[1], mn[2], mx[0], mx[1], mx[2]);
      return {
        name: label,
        prepare() {},
        distanceToPoint(x, y, z) {
          return Math.sqrt(pointBoxDistSq(box, 0, x, y, z));
        },
      };
    }
  }

  // 4. Point / sphere target { point: [x, y, z], radius? }
  const pt = vec3Array(rawSurface.point ?? (Array.isArray(rawSurface) && rawSurface.length === 3 ? rawSurface : null));
  if (pt) {
    const rad = Number.isFinite(rawSurface.radius) ? rawSurface.radius : 0;
    return {
      name: label,
      prepare() {},
      distanceToPoint(x, y, z) {
        return Math.max(0, Math.hypot(x - pt[0], y - pt[1], z - pt[2]) - rad);
      },
    };
  }

  // 5. Horizontal plane { y, minX?, maxX?, minZ?, maxZ?, twoSided? }
  if (Number.isFinite(rawSurface.y)) {
    const sy = rawSurface.y;
    const minX = rawSurface.minX ?? -Infinity, maxX = rawSurface.maxX ?? Infinity;
    const minZ = rawSurface.minZ ?? -Infinity, maxZ = rawSurface.maxZ ?? Infinity;
    const twoSided = Boolean(rawSurface.twoSided);
    return {
      name: label,
      prepare() {},
      distanceToPoint(x, y, z) {
        const dx = x < minX ? minX - x : x > maxX ? x - maxX : 0;
        const dz = z < minZ ? minZ - z : z > maxZ ? z - maxZ : 0;
        const dy = twoSided ? Math.abs(y - sy) : Math.max(0, y - sy);
        return Math.hypot(dx, dy, dz);
      },
    };
  }

  return null;
}

function unwrapSurfaceEntry(entry) {
  if (!entry || typeof entry !== 'object') return { raw: null, meta: {} };
  if (entry.isObject3D || isFigureObject(entry) || entry.isBox3 || Array.isArray(entry)) {
    return { raw: entry, meta: {} };
  }
  const raw = entry.surface ?? entry.target ?? entry.object ?? entry.mesh ?? entry.box ?? (entry.min && entry.max ? entry : entry.point ? entry : Number.isFinite(entry.y) ? entry : null);
  return { raw, meta: entry };
}

/**
 * Audits resting or touching hands (`REST_HAND_FLOAT`) against target surfaces, props, faces, or partners.
 *
 * Detects hands expected to rest on or touch a surface (lap, armrest, table, bed, chin, hug back,
 * shoulder pat) that float in empty air while stationary:
 *   - default resting (lap / armrest / table / bed / wall): > 8 mm
 *   - hug back (`hug_back` / `hug`): > 6 mm
 *   - shoulder pat (`shoulder_pat` / `pat`) or chin (`chin` / `jaw`): > 4 mm
 *
 * Samples the drawn hand mesh (palm + digits) only — never the forearm — so a resting forearm
 * cannot mask a hovering hand.
 *
 * @param {object|object[]} figureOrFigures - Figure, array of figures, or `{ name: figure }` map
 * @param {object|object[]|null} [propsOrSurfaces] - Surface(s), prop(s), partner figure(s), or target descriptor(s)
 * @param {object} [opts] - Optional `{ targets, hands, kind, maxGap, limits, stationary, evalFrame, start, end, frames, fps }`
 */
export function auditRestingHands(figureOrFigures, propsOrSurfaces = null, opts = {}) {
  const fn = 'auditRestingHands';
  const lim = { ...REST_HAND_LIMITS, ...opts.limits };
  const figList = normalizeFigures(figureOrFigures);
  const figByName = new Map(figList.map((f) => [f.name, f]));
  const solidCache = new WeakMap();

  const resolveFigure = (ref) => {
    if (!ref) return figList.length === 1 ? figList[0] : null;
    if (isFigureObject(ref)) return ref;
    if (typeof ref === 'string') return figByName.get(ref) ?? null;
    return null;
  };

  // Build list of check specs: { figure, hand, kind, limit, stationaryOverride, evaluators: [] }
  const checks = [];
  const rawTargets = Array.isArray(opts.targets) ? opts.targets : [];

  const pushSpec = (fig, hand, kind, limit, stationaryOverride, evals) => {
    const valid = evals.filter(Boolean);
    if (!fig || hand == null || !valid.length) return;
    checks.push({ figure: fig, hand, kind, limit, stationaryOverride, evaluators: valid });
  };

  for (let i = 0; i < rawTargets.length; i++) {
    const t = rawTargets[i];
    const fig = resolveFigure(t.figure);
    if (!fig) continue;
    const { raw } = unwrapSurfaceEntry(t);
    const kind = t.kind ?? opts.kind ?? 'rest';
    const limit = t.maxGap ?? opts.maxGap ?? lim[kind] ?? lim.default;
    const hands = t.hand != null ? [normalizeHandIndex(t.hand)] : (Array.isArray(opts.hands) ? opts.hands.map(normalizeHandIndex) : [0, 1]);
    let surfaceObj = raw;
    if (!surfaceObj && (kind === 'chin' || kind === 'jaw' || kind === 'lap')) surfaceObj = fig;
    const ev = buildSurfaceEvaluator(surfaceObj, kind, t.name || kind, solidCache);
    for (const h of hands) pushSpec(fig, h, kind, limit, t.stationary, [ev]);
  }

  // Also parse propsOrSurfaces (may contain targeted descriptors or general shared surfaces)
  const sharedSurfaces = [];
  const surfaceItems = propsOrSurfaces == null
    ? []
    : Array.isArray(propsOrSurfaces)
      ? propsOrSurfaces
      : (propsOrSurfaces.isObject3D || isFigureObject(propsOrSurfaces) || propsOrSurfaces.isBox3 || propsOrSurfaces.surface || propsOrSurfaces.target || propsOrSurfaces.box || propsOrSurfaces.point || Number.isFinite(propsOrSurfaces.y))
        ? [propsOrSurfaces]
        : Object.entries(propsOrSurfaces).map(([name, val]) => (val && typeof val === 'object' && !val.isObject3D && !isFigureObject(val) && !val.isBox3 ? { name, ...val } : { name, surface: val }));

  for (let i = 0; i < surfaceItems.length; i++) {
    const item = surfaceItems[i];
    const { raw, meta } = unwrapSurfaceEntry(item);
    if (!raw) continue;
    if (meta.figure != null || meta.hand != null) {
      const fig = resolveFigure(meta.figure);
      if (!fig) continue;
      const kind = meta.kind ?? opts.kind ?? 'rest';
      const limit = meta.maxGap ?? opts.maxGap ?? lim[kind] ?? lim.default;
      const hands = meta.hand != null ? [normalizeHandIndex(meta.hand)] : [0, 1];
      const ev = buildSurfaceEvaluator(raw, kind, meta.name || kind, solidCache);
      for (const h of hands) pushSpec(fig, h, kind, limit, meta.stationary, [ev]);
    } else {
      const kind = meta.kind ?? opts.kind ?? 'rest';
      const ev = buildSurfaceEvaluator(raw, kind, meta.name || raw.name || `surface.${i}`, solidCache);
      if (ev) sharedSurfaces.push({ ev, raw, kind, maxGap: meta.maxGap ?? null });
    }
  }

  // If no explicit per-hand checks were declared (or shared surfaces were given), bind figures' hands
  if (sharedSurfaces.length || (!checks.length && opts.kind)) {
    const wantedHands = Array.isArray(opts.hands)
      ? opts.hands.map(normalizeHandIndex).filter((h) => h != null)
      : [0, 1];
    for (const fig of figList) {
      for (const h of wantedHands) {
        const poseHand = fig.pose?.hands?.[h];
        const kind = opts.kind ?? poseHand?.restKind ?? poseHand?.contact?.kind ?? sharedSurfaces[0]?.kind ?? 'rest';
        const limit = opts.maxGap ?? sharedSurfaces[0]?.maxGap ?? lim[kind] ?? lim.default;
        let evals = sharedSurfaces
          .filter((s) => s.raw !== fig)
          .map((s) => s.ev);
        if (!evals.length && (kind === 'chin' || kind === 'jaw' || kind === 'lap')) {
          evals = [buildSurfaceEvaluator(fig, kind, `${fig.name}.${kind}`, solidCache)];
        }
        pushSpec(fig, h, kind, limit, opts.stationary, evals);
      }
    }
  }

  const fps = opts.fps ?? 60;
  const evalFrame = typeof opts.evalFrame === 'function' ? opts.evalFrame : null;
  let frameList;
  if (Array.isArray(opts.frames)) frameList = opts.frames.slice();
  else if (evalFrame && Number.isFinite(opts.end) && opts.end > (opts.start ?? 0)) {
    const st = opts.start ?? 0;
    frameList = Array.from({ length: opts.end - st }, (_, i) => st + i);
  } else {
    frameList = [0];
  }

  if (!checks.length || !frameList.length) {
    return withChecked(
      { ok: true, violations: [], measured: [] },
      { hands: 0, targets: checks.length, frames: frameList.length },
      { name: fn },
    );
  }

  const multiFrame = frameList.length > 1 && evalFrame != null;
  const prevWrist = new Map();
  const worstByCheck = new Map();
  const measured = [];
  let stamp = 0;
  let handsChecked = 0;

  for (let fi = 0; fi < frameList.length; fi++) {
    const frame = frameList[fi];
    if (evalFrame) {
      const res = evalFrame(frame);
      if (res !== undefined) poseFigures(figList, res);
    }
    stamp++;
    for (let k = 0; k < figList.length; k++) figList[k].root.updateMatrixWorld(true);
    const prepared = new Set();
    for (let ci = 0; ci < checks.length; ci++) {
      const ch = checks[ci];
      for (let ei = 0; ei < ch.evaluators.length; ei++) {
        const ev = ch.evaluators[ei];
        if (!prepared.has(ev)) { prepared.add(ev); ev.prepare(stamp); }
      }
    }

    for (let ci = 0; ci < checks.length; ci++) {
      const ch = checks[ci];
      const key = `${ch.figure.name}:${ch.hand}:${ci}`;
      const wrist = handWristWorld(ch.figure, ch.hand);
      let stationary = ch.stationaryOverride !== undefined
        ? Boolean(ch.stationaryOverride)
        : !(ch.figure.pose?.hands?.[ch.hand]?.moving);

      if (multiFrame && ch.stationaryOverride === undefined && wrist) {
        const prev = prevWrist.get(key);
        if (prev) {
          const dt = Math.max(1e-6, Math.abs(frame - prev.frame) / fps);
          const speed = Math.hypot(wrist[0] - prev.pos[0], wrist[1] - prev.pos[1], wrist[2] - prev.pos[2]) / dt;
          if (speed > lim.stationarySpeed) stationary = false;
        }
        prevWrist.set(key, { frame, pos: wrist });
      }
      if (!stationary) continue;

      const pts = sampleHandPoints(ch.figure, ch.hand);
      if (!pts.length) continue;
      handsChecked++;

      let bestGap = Infinity;
      let bestTarget = ch.evaluators[0].name;
      for (let ei = 0; ei < ch.evaluators.length; ei++) {
        const ev = ch.evaluators[ei];
        let evBest = bestGap;
        for (let pi = 0; pi < pts.length; pi++) {
          const p = pts[pi];
          const d = ev.distanceToPoint(p[0], p[1], p[2], evBest);
          if (d < evBest) {
            evBest = d;
            if (evBest === 0) break;
          }
        }
        if (evBest < bestGap) {
          bestGap = evBest;
          bestTarget = ev.name;
          if (bestGap === 0) break;
        }
      }

      if (fi === 0 || !multiFrame) {
        measured.push({
          id: ch.figure.name,
          side: ch.hand ? 'left' : 'right',
          hand: ch.hand,
          kind: ch.kind,
          target: bestTarget,
          frame,
          gap: round(bestGap, 5),
          limit: round(ch.limit, 5),
        });
      }

      if (bestGap > ch.limit) {
        const prevW = worstByCheck.get(key);
        if (!prevW || bestGap > prevW.measured) {
          const side = ch.hand ? 'left' : 'right';
          worstByCheck.set(key, {
            code: 'REST_HAND_FLOAT',
            id: ch.figure.name,
            side,
            hand: ch.hand,
            kind: ch.kind,
            target: bestTarget,
            frame,
            measured: round(bestGap, 5),
            required: round(ch.limit, 5),
            unit: 'm',
            message: `${ch.figure.name} ${side} hand floats ${(bestGap * 1000).toFixed(1)} mm from ${bestTarget} (${ch.kind}, limit ${(ch.limit * 1000).toFixed(1)} mm)`,
            suggestedFix: { action: 'seatRestingHand', id: ch.figure.name, side, kind: ch.kind, target: bestTarget, gap: round(bestGap, 5) },
          });
        }
      }
    }
  }

  const violations = [...worstByCheck.values()];
  return withChecked(
    { ok: violations.length === 0, violations, measured },
    { hands: handsChecked, targets: checks.length, frames: frameList.length },
    { name: fn },
  );
}

// ── Held Prop Balance Audit (`HELD_UNBALANCED`) ──────────────────────────────

export const HELD_BALANCE_LIMITS = Object.freeze({
  supportMargin: 0.015,
  minPinchSpanRatio: 0.35,
  thumbContactGap: 0.004,
  minDigits: 1,
  contactProximity: 0.015,
});

function extractPropGeometry(propBoxOrMesh, opts = {}) {
  if (!propBoxOrMesh) return null;
  const solidCache = new WeakMap();
  let corners = null;
  let com = vec3Array(opts.com);
  let name = opts.name || propBoxOrMesh.name || 'prop';
  let evaluator = null;

  if (propBoxOrMesh.isObject3D) {
    propBoxOrMesh.updateMatrixWorld(true);
    evaluator = buildSurfaceEvaluator(propBoxOrMesh, 'prop', name, solidCache);
    if (evaluator) evaluator.prepare(1);
    const box = new T.Box3().setFromObject(propBoxOrMesh);
    if (box.isEmpty()) return null;
    // Collect oriented corners when a single mesh has a local bounding box, else world AABB corners.
    const meshes = [];
    propBoxOrMesh.traverse((o) => { if (o.isMesh && o.geometry?.attributes?.position?.count && isShown(o)) meshes.push(o); });
    if (meshes.length === 1) {
      const m = meshes[0];
      m.geometry.computeBoundingBox();
      const lb = m.geometry.boundingBox;
      const e = m.matrixWorld.elements;
      corners = [];
      for (let c = 0; c < 8; c++) {
        const lx = c & 1 ? lb.max.x : lb.min.x;
        const ly = c & 2 ? lb.max.y : lb.min.y;
        const lz = c & 4 ? lb.max.z : lb.min.z;
        corners.push([
          e[0] * lx + e[4] * ly + e[8] * lz + e[12],
          e[1] * lx + e[5] * ly + e[9] * lz + e[13],
          e[2] * lx + e[6] * ly + e[10] * lz + e[14],
        ]);
      }
      if (!com) {
        const lCom = propBoxOrMesh.userData?.nx?.prop?.com ?? propBoxOrMesh.userData?.com;
        const lc = vec3Array(lCom);
        if (lc) {
          const me = propBoxOrMesh.matrixWorld.elements;
          com = [
            me[0] * lc[0] + me[4] * lc[1] + me[8] * lc[2] + me[12],
            me[1] * lc[0] + me[5] * lc[1] + me[9] * lc[2] + me[13],
            me[2] * lc[0] + me[6] * lc[1] + me[10] * lc[2] + me[14],
          ];
        } else {
          com = [0, 0, 0];
          for (let i = 0; i < 8; i++) { com[0] += corners[i][0] / 8; com[1] += corners[i][1] / 8; com[2] += corners[i][2] / 8; }
        }
      }
    } else {
      corners = [];
      for (let c = 0; c < 8; c++) {
        corners.push([c & 1 ? box.max.x : box.min.x, c & 2 ? box.max.y : box.min.y, c & 4 ? box.max.z : box.min.z]);
      }
      if (!com) com = [(box.min.x + box.max.x) * 0.5, (box.min.y + box.max.y) * 0.5, (box.min.z + box.max.z) * 0.5];
    }
    return { name, corners, com, distanceToPoint: (x, y, z) => (evaluator ? evaluator.distanceToPoint(x, y, z, Infinity) : 0) };
  }

  if (propBoxOrMesh.min && propBoxOrMesh.max) {
    const mn = vec3Array(propBoxOrMesh.min);
    const mx = vec3Array(propBoxOrMesh.max);
    if (!mn || !mx) return null;
    corners = [];
    for (let c = 0; c < 8; c++) corners.push([c & 1 ? mx[0] : mn[0], c & 2 ? mx[1] : mn[1], c & 4 ? mx[2] : mn[2]]);
    if (!com) com = [(mn[0] + mx[0]) * 0.5, (mn[1] + mx[1]) * 0.5, (mn[2] + mx[2]) * 0.5];
    const box = Float64Array.of(mn[0], mn[1], mn[2], mx[0], mx[1], mx[2]);
    return { name, corners, com, distanceToPoint: (x, y, z) => Math.sqrt(pointBoxDistSq(box, 0, x, y, z)) };
  }

  if (propBoxOrMesh.center && (propBoxOrMesh.size || propBoxOrMesh.halfExtents)) {
    const ctr = vec3Array(propBoxOrMesh.center);
    const sz = vec3Array(propBoxOrMesh.size);
    const he = vec3Array(propBoxOrMesh.halfExtents) ?? (sz ? [sz[0] * 0.5, sz[1] * 0.5, sz[2] * 0.5] : null);
    if (!ctr || !he) return null;
    const ax = propBoxOrMesh.axes ?? [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
    corners = [];
    for (let c = 0; c < 8; c++) {
      const sx = c & 1 ? he[0] : -he[0];
      const sy = c & 2 ? he[1] : -he[1];
      const sz2 = c & 4 ? he[2] : -he[2];
      corners.push([
        ctr[0] + sx * ax[0][0] + sy * ax[1][0] + sz2 * ax[2][0],
        ctr[1] + sx * ax[0][1] + sy * ax[1][1] + sz2 * ax[2][1],
        ctr[2] + sx * ax[0][2] + sy * ax[1][2] + sz2 * ax[2][2],
      ]);
    }
    if (!com) com = ctr.slice();
    return {
      name,
      corners,
      com,
      distanceToPoint(x, y, z) {
        const dx = x - ctr[0], dy = y - ctr[1], dz = z - ctr[2];
        const px = dx * ax[0][0] + dy * ax[0][1] + dz * ax[0][2];
        const py = dx * ax[1][0] + dy * ax[1][1] + dz * ax[1][2];
        const pz = dx * ax[2][0] + dy * ax[2][1] + dz * ax[2][2];
        const qx = Math.max(0, Math.abs(px) - he[0]);
        const qy = Math.max(0, Math.abs(py) - he[1]);
        const qz = Math.max(0, Math.abs(pz) - he[2]);
        return Math.hypot(qx, qy, qz);
      },
    };
  }

  return null;
}

function normalizePointList(raw) {
  if (!raw) return [];
  const single = vec3Array(raw);
  if (single) return [single];
  if (Array.isArray(raw)) {
    const out = [];
    for (let i = 0; i < raw.length; i++) {
      const p = vec3Array(raw[i]);
      if (p) out.push(p);
    }
    return out;
  }
  return [];
}

function buildHorizontalBasis(upRaw) {
  const u = vec3Array(upRaw) ?? [0, 1, 0];
  const ul = Math.hypot(u[0], u[1], u[2]) || 1;
  const ux = u[0] / ul, uy = u[1] / ul, uz = u[2] / ul;
  const rx = Math.abs(ux) < 0.9 ? 1 : 0;
  const ry = Math.abs(ux) < 0.9 ? 0 : 1;
  const rz = 0;
  let e1x = ry * uz - rz * uy, e1y = rz * ux - rx * uz, e1z = rx * uy - ry * ux;
  const l1 = Math.hypot(e1x, e1y, e1z) || 1;
  e1x /= l1; e1y /= l1; e1z /= l1;
  const e2x = uy * e1z - uz * e1y, e2y = uz * e1x - ux * e1z, e2z = ux * e1y - uy * e1x;
  return {
    up: [ux, uy, uz],
    e1: [e1x, e1y, e1z],
    e2: [e2x, e2y, e2z],
    proj2D: (p) => [p[0] * e1x + p[1] * e1y + p[2] * e1z, p[0] * e2x + p[1] * e2y + p[2] * e2z],
    dotUp: (p) => p[0] * ux + p[1] * uy + p[2] * uz,
  };
}

function extractGripContacts(handPointsOrGrip, prop, basis, lim, opts = {}) {
  const support = [];
  const opposing = [];
  let secondHandPoints = [];
  let digitsTouching = null;
  let thumbMissed = false;
  let id = opts.id || 'hand';
  let sampledInputs = 0;

  if (Array.isArray(handPointsOrGrip)) {
    const pts = normalizePointList(handPointsOrGrip);
    support.push(...pts);
    sampledInputs = pts.length;
  } else if (isFigureObject(handPointsOrGrip) || isFigureObject(handPointsOrGrip?.figure)) {
    const fig = isFigureObject(handPointsOrGrip) ? handPointsOrGrip : handPointsOrGrip.figure;
    id = handPointsOrGrip.id || fig.name || id;
    fig.root.updateMatrixWorld(true);
    const hands = [];
    if (Array.isArray(handPointsOrGrip?.hands)) {
      for (const h of handPointsOrGrip.hands) { const idx = normalizeHandIndex(h); if (idx != null) hands.push(idx); }
    } else if (Array.isArray(opts.hands)) {
      for (const h of opts.hands) { const idx = normalizeHandIndex(h); if (idx != null) hands.push(idx); }
    } else {
      const idx = normalizeHandIndex(handPointsOrGrip?.hand ?? opts.hand ?? 0);
      if (idx != null) hands.push(idx);
    }
    const comUp = basis.dotUp(prop.com);
    for (let hi = 0; hi < hands.length; hi++) {
      const hPts = sampleHandPoints(fig, hands[hi], 240);
      sampledInputs += hPts.length;
      const touching = hPts.filter((p) => prop.distanceToPoint(p[0], p[1], p[2]) <= lim.contactProximity);
      if (hi === 0) {
        for (const p of touching) {
          if (basis.dotUp(p) >= comUp + 0.004) opposing.push(p);
          else support.push(p);
        }
        // If all touching points sit above or level with CoM (e.g. pinching from top/sides), treat them as support too.
        if (!support.length && opposing.length) support.push(...opposing);
      } else {
        secondHandPoints.push(...touching);
      }
    }
    if (handPointsOrGrip?.thumbMissed) thumbMissed = true;
    if (Number.isFinite(handPointsOrGrip?.digitsTouching)) digitsTouching = handPointsOrGrip.digitsTouching;
  } else if (handPointsOrGrip && typeof handPointsOrGrip === 'object') {
    id = handPointsOrGrip.id || id;
    support.push(
      ...normalizePointList(handPointsOrGrip.supportPoints),
      ...normalizePointList(handPointsOrGrip.points),
      ...normalizePointList(handPointsOrGrip.palm),
      ...normalizePointList(handPointsOrGrip.fingers),
    );
    opposing.push(
      ...normalizePointList(handPointsOrGrip.thumb),
      ...normalizePointList(handPointsOrGrip.opposingPoints),
    );
    if (handPointsOrGrip.secondHand) {
      const sh = handPointsOrGrip.secondHand;
      secondHandPoints = Array.isArray(sh)
        ? normalizePointList(sh)
        : [
          ...normalizePointList(sh.supportPoints),
          ...normalizePointList(sh.points),
          ...normalizePointList(sh.palm),
          ...normalizePointList(sh.fingers),
          ...normalizePointList(sh.thumb),
        ];
    }
    if (handPointsOrGrip.thumbMissed) thumbMissed = true;
    if (Number.isFinite(handPointsOrGrip.digitsTouching)) digitsTouching = handPointsOrGrip.digitsTouching;
    sampledInputs = support.length + opposing.length + secondHandPoints.length;
  }

  return { id, support, opposing, secondHandPoints, digitsTouching, thumbMissed, sampledInputs };
}

/**
 * Audits whether a held prop is mechanically balanced by the holding hand(s) (`HELD_UNBALANCED`).
 *
 * Passes when the prop's center of mass projects onto the horizontal support polygon of the
 * holding hand(s) (within `supportMargin`, default 15 mm), OR when an engaged opposing thumb or
 * second-hand pinch provides counter-torque spanning at least `minPinchSpanRatio` (default 35%)
 * of the prop's balance span along the cantilever axis.
 *
 * @param {Array|object} handPointsOrGrip - Support points, grip descriptor `{ supportPoints/fingers/palm, thumb, secondHand, digitsTouching, thumbMissed }`, or NEngine figure
 * @param {object} propBoxOrMesh - Held `THREE.Object3D`/`Mesh`, `THREE.Box3`, `{ min, max }`, or `{ center, size/halfExtents, axes? }`
 * @param {object} [opts] - Optional `{ com, up, supportMargin, minPinchSpanRatio, thumbContactGap, minDigits, contactProximity, limits, id, name }`
 */
export function auditHeldBalance(handPointsOrGrip, propBoxOrMesh, opts = {}) {
  const fn = 'auditHeldBalance';
  const lim = { ...HELD_BALANCE_LIMITS, ...opts.limits };
  if (opts.supportMargin != null) lim.supportMargin = opts.supportMargin;
  if (opts.minPinchSpanRatio != null) lim.minPinchSpanRatio = opts.minPinchSpanRatio;
  if (opts.thumbContactGap != null) lim.thumbContactGap = opts.thumbContactGap;
  if (opts.minDigits != null) lim.minDigits = opts.minDigits;
  if (opts.contactProximity != null) lim.contactProximity = opts.contactProximity;

  const prop = extractPropGeometry(propBoxOrMesh, opts);
  if (!prop) {
    return withChecked(
      { ok: true, violations: [], metrics: null },
      { props: 0, contacts: 0 },
      { name: fn },
    );
  }

  const basis = buildHorizontalBasis(opts.up);
  const grip = extractGripContacts(handPointsOrGrip, prop, basis, lim, opts);
  const combinedSupport = [...grip.support, ...grip.secondHandPoints];
  const com2D = basis.proj2D(prop.com);

  // Filter engaged opposing points (within thumbContactGap of prop surface).
  const engagedOpposing = grip.opposing.filter((p) => prop.distanceToPoint(p[0], p[1], p[2]) <= lim.thumbContactGap);
  const support2D = combinedSupport.map(basis.proj2D);
  const supportHull = support2D.length >= 3 ? convexHull2D(support2D) : support2D;
  const comOutside = supportHull.length ? distPointPolygon(com2D, supportHull) : Infinity;

  // Cantilever direction from support centroid toward projected CoM (or longest horizontal prop axis).
  let dirX = 1, dirY = 0;
  if (support2D.length) {
    const sc = supportHull.length >= 3
      ? polygonCentroid(supportHull)
      : support2D.reduce((acc, p) => [acc[0] + p[0] / support2D.length, acc[1] + p[1] / support2D.length], [0, 0]);
    const dx = com2D[0] - sc[0];
    const dy = com2D[1] - sc[1];
    const dl = Math.hypot(dx, dy);
    if (dl > 1e-6) {
      dirX = dx / dl;
      dirY = dy / dl;
    } else {
      // CoM directly over centroid: pick longest horizontal axis of prop corners.
      let maxD2 = 0;
      const c2 = prop.corners.map(basis.proj2D);
      for (let i = 0; i < c2.length; i++) {
        for (let j = i + 1; j < c2.length; j++) {
          const d2 = (c2[j][0] - c2[i][0]) ** 2 + (c2[j][1] - c2[i][1]) ** 2;
          if (d2 > maxD2) {
            maxD2 = d2;
            const l = Math.sqrt(d2) || 1;
            dirX = (c2[j][0] - c2[i][0]) / l;
            dirY = (c2[j][1] - c2[i][1]) / l;
          }
        }
      }
    }
  }

  let minProp = Infinity, maxProp = -Infinity;
  for (let i = 0; i < prop.corners.length; i++) {
    const p2 = basis.proj2D(prop.corners[i]);
    const proj = p2[0] * dirX + p2[1] * dirY;
    if (proj < minProp) minProp = proj;
    if (proj > maxProp) maxProp = proj;
  }
  const propSpan = Math.max(0, maxProp - minProp);

  const allEngaged = [...combinedSupport, ...engagedOpposing];
  let minGrip = Infinity, maxGrip = -Infinity;
  for (let i = 0; i < allEngaged.length; i++) {
    const p2 = basis.proj2D(allEngaged[i]);
    const proj = p2[0] * dirX + p2[1] * dirY;
    if (proj < minGrip) minGrip = proj;
    if (proj > maxGrip) maxGrip = proj;
  }
  const gripSpan = allEngaged.length >= 2 ? Math.max(0, maxGrip - minGrip) : 0;
  const spanRatio = propSpan > 1e-6 ? gripSpan / propSpan : 1;

  // Check whether opposing contacts truly counter-torque the support contacts.
  let opposesSupport = false;
  if (grip.secondHandPoints.length > 0 && grip.support.length > 0) {
    opposesSupport = true;
  } else if (engagedOpposing.length > 0 && combinedSupport.length > 0) {
    let meanSupUp = 0;
    for (let i = 0; i < combinedSupport.length; i++) meanSupUp += basis.dotUp(combinedSupport[i]) / combinedSupport.length;
    for (let i = 0; i < engagedOpposing.length; i++) {
      if (Math.abs(basis.dotUp(engagedOpposing[i]) - meanSupUp) >= 0.005) {
        opposesSupport = true;
        break;
      }
    }
  }
  const hasOpposingPinch = !grip.thumbMissed && opposesSupport && (engagedOpposing.length > 0 || grip.secondHandPoints.length > 0);
  const digitsFailed = grip.digitsTouching != null && grip.digitsTouching < lim.minDigits;

  const balanced = combinedSupport.length > 0
    && !grip.thumbMissed
    && !digitsFailed
    && (comOutside <= lim.supportMargin || (hasOpposingPinch && spanRatio >= lim.minPinchSpanRatio));

  const violations = [];
  if (!balanced) {
    const reasons = [];
    if (!combinedSupport.length) reasons.push('no support points touching prop');
    if (grip.thumbMissed) reasons.push('opposing thumb missed target');
    if (digitsFailed) reasons.push(`only ${grip.digitsTouching} digit(s) touching (minimum ${lim.minDigits})`);
    if (comOutside > lim.supportMargin) {
      reasons.push(`CoM overhangs support polygon by ${(comOutside * 1000).toFixed(1)} mm (limit ${(lim.supportMargin * 1000).toFixed(1)} mm)`);
    }
    if (!hasOpposingPinch) reasons.push('no engaged opposing thumb/second-hand counter-torque');
    else if (spanRatio < lim.minPinchSpanRatio) {
      reasons.push(`grip spans only ${(spanRatio * 100).toFixed(1)}% of prop balance span (need >= ${(lim.minPinchSpanRatio * 100).toFixed(0)}%)`);
    }
    violations.push({
      code: 'HELD_UNBALANCED',
      id: grip.id,
      prop: prop.name,
      comOutside: Number.isFinite(comOutside) ? round(comOutside, 5) : null,
      spanRatio: round(spanRatio, 4),
      propSpan: round(propSpan, 5),
      gripSpan: round(gripSpan, 5),
      hasOpposingPinch,
      measured: Number.isFinite(comOutside) ? round(comOutside, 5) : Infinity,
      required: round(lim.supportMargin, 5),
      unit: 'm',
      message: `${grip.id} holding ${prop.name} is unbalanced: ${reasons.join('; ')}`,
      suggestedFix: {
        action: 'rebalanceHold',
        id: grip.id,
        prop: prop.name,
        moveSupportTowardCom: Number.isFinite(comOutside) ? round(comOutside, 5) : null,
      },
    });
  }

  const metrics = {
    comOutside: Number.isFinite(comOutside) ? round(comOutside, 5) : Infinity,
    spanRatio: round(spanRatio, 4),
    propSpan: round(propSpan, 5),
    gripSpan: round(gripSpan, 5),
    hasOpposingPinch,
    supportCount: combinedSupport.length,
    opposingCount: grip.opposing.length,
    engagedOpposingCount: engagedOpposing.length,
  };

  return withChecked(
    { ok: violations.length === 0, violations, metrics },
    { props: 1, contacts: grip.sampledInputs },
    { name: fn },
  );
}
