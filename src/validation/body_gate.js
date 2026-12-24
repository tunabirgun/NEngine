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
