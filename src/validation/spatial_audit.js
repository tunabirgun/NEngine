/**
 * NEngine 22-Gate Spatial Placement & Anti-Overlap Auditor (Pure CPU)
 *
 * Enforces all 27 deterministic spatial violation codes with actionable
 * `suggestedFix` records. Accelerated via flat Int32Array `SpatialHash2D`
 * broadphase, zero-allocation scalar Ericson 15-axis `satOBBScalar` narrowphase,
 * and local-space Float32Array AABB BVH ray-triangle occlusion.
 *
 * Horizontal clearances scale with diorama scale `s = H_fig / 1.72`; vertical
 * grounding, coplanar steps, and pixel-scaled silhouette margins remain unscaled
 * physical/optical invariants.
 */

import { THREE } from '../core/three.js'
import {
  convexHull2D,
  polygonArea,
  polygonCentroid,
  pointInConvex,
  distPointPolygon,
  distPointSegment,
  convexGap,
  inwardDistance,
  OBB_STRIDE,
  packOBB,
  obbWorldAABB,
  obbFromBox,
  obbCorners,
  satOBBScalar,
  SpatialHash2D,
  triBoxOverlap,
  countTriangleIntersections,
  rayTriangle,
  buildTriBVH,
  raycastTriBVHAnyHit,
  rasterTriangles,
  maskCount,
  maskOverlap,
  dilateMask,
} from './geometry.js'
import { collectTags } from './spatial_tags.js'

export {
  tagSurface,
  tagProp,
  tagFurniture,
  tagWall,
  tagWalkCorridor,
  tagDoorSwing,
  tagFocalTarget,
  tagHead,
  refreshPropGeometry,
  collectTags,
  localTriangles,
  EDGE_CLASSES,
  SURFACE_TYPES,
} from './spatial_tags.js'

export const VIOLATION_CODES = Object.freeze([
  'EDGE_PERCHED',
  'OVERHANG_BREACH',
  'CORNER_EXCLUDED',
  'CORNER_CHAMFER_BREACH',
  'COM_UNSTABLE',
  'TABLETOP_OVERFILL',
  'PROP_INTERSECTION',
  'PROP_CROWDING_3D',
  'UNDECLARED_PROP_OVERLAP',
  'STACK_CONTACT_GAP',
  'STACK_CANTILEVER',
  'COPLANAR_ZFIGHT',
  'FLOATING_PROP',
  'SINKING_PROP',
  'UNSUPPORTED_LEVITATION',
  'RESTING_SKATE',
  'FURNITURE_OVERLAP',
  'WALL_CLIP_OR_GAP',
  'CHAIR_KNEE_CRUSH',
  'CHAIR_LEG_CLIP',
  'CORRIDOR_PINCH',
  'DOOR_SWING_BLOCKED',
  'SILHOUETTE_CLUTTER_2D',
  'SILHOUETTE_TANGENCY_2D',
  'FOCAL_OCCLUDED',
  'CC_SAFE_ZONE_BREACH',
  'FRAME_MARGIN_BREACH',
])

// Hard limits in metres at s = 1 unless noted. TARGETS are recommended placement margins.
export const LIMITS = Object.freeze({
  edgeFreeBase: 0.080,
  edgeFreeFull: 0.050,
  edgeUserBase: 0.060,
  edgeUserFull: 0.040,
  cornerL2: 0.140,
  cornerL1: 0.200,
  ledgeDepthMin: 0.20,
  ledgeDepthMax: 0.45,
  ledgeLipMin: 0.040,
  ledgeLipFrac: 0.15,
  ledgeLipFull: 0.025,
  openSide: 0.080,
  wallBackedProp: 0.015,
  wallFurnitureMin: 0.003,
  wallFurnitureMax: 0.040,
  comFreeEdge: 0.140,
  comCorner: 0.200,
  fillMax: 0.48,
  gapIndependent: 0.050,
  gapPaired: 0.015,
  gapShelfRow: 0.003,
  stackInsetNested: 0.006,
  stackInsetBook: 0.015,
  stackCantilever: 0.025,
  zfightYawDeg: 4,
  kneeClearance: 0.180,
  corridorCentre: 0.390,
  corridorStep: 0.005,
  corridorBodyHeight: 1.80,
  levitationReach: 0.25,
  // Unscaled invariants
  grounding: 0.002,
  stackContact: 0.002,
  zfightStep: 0.004,
  coplanarMin: 0.003,
  restingSkate: 0.0005,
  furnitureOverlap: 0.005,
  cabinetryOverlap: 0.002,
  intersectionSlack: 0.002,
  // Camera space (pixels at 1080p, scaled by height / 1080)
  silhouetteOverlap: 0.05,
  silhouetteGapPx: 6,
  headGapPx: 50,
  ccSafeY4k: 1814,
  frameMargin: 0.04,
})

export const TARGETS = Object.freeze({
  edgeFreeBase: 0.11,
  edgeUserBase: 0.07,
  cornerL2: 0.16,
  cornerL1: 0.22,
  gapIndependent: 0.07,
  kneeClearance: 0.22,
  fillMax: 0.35,
})

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

// Module-scoped reusable broadphase grids and scratch buffers (zero steady-state GC)
const _surfGrid = new SpatialHash2D({ cellSize: 1.0, buckets: 2048 })
const _propGrid = new SpatialHash2D({ cellSize: 0.5, buckets: 4096 })
const _furnGrid = new SpatialHash2D({ cellSize: 0.6, buckets: 2048 })
const _floorPropGrid = new SpatialHash2D({ cellSize: 0.6, buckets: 2048 })
let _candBuf = new Int32Array(256)
let _propObbBuf = new Float64Array(256 * OBB_STRIDE)
let _propAabbBuf = new Float64Array(256 * 6)
let _furnObbBuf = new Float64Array(256 * OBB_STRIDE)
let _furnAabbBuf = new Float64Array(256 * 6)

const _projMat = new THREE.Matrix4()
const _invWorldMat = new THREE.Matrix4()
const _instMat = new THREE.Matrix4()
const _instWorldMat = new THREE.Matrix4()
const _tmpSphere = new THREE.Sphere()
const _instSphere = new THREE.Sphere()
const _tmpBox = new THREE.Box3()
const _tmpV = new THREE.Vector3()
const _tmpRayOrigin = new THREE.Vector3()
const _tmpRayEnd = new THREE.Vector3()
const _tmpTri = new Float32Array(9)

function ensureFloat64(buf, minLen) {
  if (buf.length >= minLen) return buf
  let cap = buf.length
  while (cap < minLen) cap <<= 1
  return new Float64Array(cap)
}

function ensureInt32(buf, minLen) {
  if (buf.length >= minLen) return buf
  let cap = buf.length
  while (cap < minLen) cap <<= 1
  return new Int32Array(cap)
}

function insertionSortSlice(arr, n) {
  for (let i = 1; i < n; i++) {
    const key = arr[i]
    let j = i - 1
    while (j >= 0 && arr[j] > key) {
      arr[j + 1] = arr[j]
      j--
    }
    arr[j + 1] = key
  }
}

function uniformScale(e) {
  const det =
    e[0] * (e[5] * e[10] - e[6] * e[9]) -
    e[4] * (e[1] * e[10] - e[2] * e[9]) +
    e[8] * (e[1] * e[6] - e[2] * e[5])
  return Math.cbrt(Math.abs(det)) || 1
}

const applyXYZ = (e, x, y, z) => [
  e[0] * x + e[4] * y + e[8] * z + e[12],
  e[1] * x + e[5] * y + e[9] * z + e[13],
  e[2] * x + e[6] * y + e[10] * z + e[14],
]
const applyXZ = (e, x, y, z) => [
  e[0] * x + e[4] * y + e[8] * z + e[12],
  e[2] * x + e[6] * y + e[10] * z + e[14],
]
const round = (x, d = 4) => {
  const f = 10 ** d
  return Math.round(x * f) / f
}
const isAncestor = (a, o) => {
  for (let p = o; p; p = p.parent) if (p === a) return true
  return false
}

function hullInset(hull, a, b) {
  let best = Infinity
  for (let i = 0; i < hull.length; i++) {
    const d = inwardDistance(hull[i], a, b)
    if (d < best) best = d
  }
  return best
}

function inwardNormal(a, b) {
  const dx = b[0] - a[0]
  const dz = b[1] - a[1]
  const len = Math.hypot(dx, dz) || 1
  return [-dz / len, dx / len]
}

function resolveSurfaces(tags) {
  const list = tags.surfaces
  const out = new Array(list.length)
  for (let idx = 0; idx < list.length; idx++) {
    const { obj, tag } = list[idx]
    const e = obj.matrixWorld.elements
    let poly = tag.polygon.map(([x, z]) => applyXZ(e, x, tag.topY, z))
    let classes = tag.classes.slice()
    if (polygonArea(poly) < 0) {
      const n = poly.length
      poly = poly.slice().reverse()
      classes = classes.map((_, j) => tag.classes[(2 * n - 2 - j) % n])
    }
    const s = uniformScale(e)
    let cx = 0
    let cz = 0
    for (let i = 0; i < tag.polygon.length; i++) {
      cx += tag.polygon[i][0]
      cz += tag.polygon[i][1]
    }
    cx /= tag.polygon.length
    cz /= tag.polygon.length

    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let i = 0; i < poly.length; i++) {
      const x = poly[i][0], z = poly[i][1]
      if (x < minX) minX = x; if (x > maxX) maxX = x
      if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
    }

    out[idx] = {
      idx,
      id: tag.id,
      type: tag.type,
      obj,
      tag,
      poly,
      classes,
      s,
      minX,
      maxX,
      minZ,
      maxZ,
      topY: applyXYZ(e, cx, tag.topY, cz)[1],
      underApronY: tag.underApronY == null ? null : applyXYZ(e, cx, tag.underApronY, cz)[1],
      area: Math.abs(polygonArea(poly)),
      props: [],
    }
  }
  return out
}

function resolveProps(tags) {
  const list = tags.props
  const n = list.length
  _propObbBuf = ensureFloat64(_propObbBuf, n * OBB_STRIDE)
  _propAabbBuf = ensureFloat64(_propAabbBuf, n * 6)
  const out = new Array(n)

  for (let idx = 0; idx < n; idx++) {
    const { obj, tag } = list[idx]
    const e = obj.matrixWorld.elements
    const s = uniformScale(e)
    const baseHull = convexHull2D(tag.localBaseHull.map(([x, z]) => applyXZ(e, x, tag.localMinY, z)))
    const fullHull = convexHull2D(tag.localFullHull.map(([x, z]) => applyXZ(e, x, tag.localMinY, z)))
    const [lx, lz] = tag.com || polygonCentroid(tag.localBaseHull)
    const upright = Math.abs(e[5] / s - 1) < 1e-3

    let minX = tag.localMinX
    let maxX = tag.localMaxX
    let minZ = tag.localMinZ
    let maxZ = tag.localMaxZ
    if (minX === undefined) {
      minX = Infinity; maxX = -Infinity; minZ = Infinity; maxZ = -Infinity
      for (const [x, z] of tag.localFullHull) {
        if (x < minX) minX = x; if (x > maxX) maxX = x
        if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
      }
    }

    const obbOffset = idx * OBB_STRIDE
    const aabbOffset = idx * 6
    packOBB(minX, tag.localMinY, minZ, maxX, tag.localMaxY, maxZ, e, _propObbBuf, obbOffset)
    obbWorldAABB(_propObbBuf, obbOffset, _propAabbBuf, aabbOffset)

    const rec = {
      idx,
      id: tag.id,
      obj,
      tag,
      e,
      s,
      baseHull,
      fullHull,
      upright,
      com: applyXZ(e, lx, tag.localMinY, lz),
      bottomY: applyXYZ(e, lx, tag.localMinY, lz)[1],
      topY: applyXYZ(e, lx, tag.localMaxY, lz)[1],
      obbOffset,
      aabbOffset,
      minX: _propAabbBuf[aabbOffset],
      minY: _propAabbBuf[aabbOffset + 1],
      minZ: _propAabbBuf[aabbOffset + 2],
      maxX: _propAabbBuf[aabbOffset + 3],
      maxY: _propAabbBuf[aabbOffset + 4],
      maxZ: _propAabbBuf[aabbOffset + 5],
      support: null,
      stackParent: null,
      _tris: null,
    }
    if (!upright) {
      const tris = worldTris(rec)
      let lo = Infinity
      let hi = -Infinity
      for (let i = 1; i < tris.length; i += 3) {
        if (tris[i] < lo) lo = tris[i]
        if (tris[i] > hi) hi = tris[i]
      }
      rec.bottomY = lo
      rec.topY = hi
    }
    out[idx] = rec
  }
  return out
}

function worldTris(rec) {
  if (rec._tris) return rec._tris
  const src = rec.tag.tris
  const e = rec.e
  const out = new Float32Array(src.length)
  for (let i = 0; i < src.length; i += 3) {
    const x = src[i], y = src[i + 1], z = src[i + 2]
    out[i] = e[0] * x + e[4] * y + e[8] * z + e[12]
    out[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
    out[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]
  }
  rec._tris = out
  return out
}

function stackTopOf(rec) {
  const top = rec.tag.stackTop
  if (!top) return { y: rec.topY, hull: rec.fullHull, kind: 'flush' }
  return {
    y: applyXYZ(rec.e, 0, top.y, 0)[1],
    hull: convexHull2D(top.hull.map(([x, z]) => applyXZ(rec.e, x, top.y, z))),
    kind: top.kind,
  }
}

function resolveFurniture(tags) {
  const list = tags.furniture
  let totalSolids = 0
  for (let i = 0; i < list.length; i++) totalSolids += list[i].tag.solids.length
  _furnObbBuf = ensureFloat64(_furnObbBuf, totalSolids * OBB_STRIDE)
  _furnAabbBuf = ensureFloat64(_furnAabbBuf, totalSolids * 6)

  const solidEntries = new Array(totalSolids)
  let sCursor = 0

  const furniture = list.map(({ obj, tag }, furnIdx) => {
    const e = obj.matrixWorld.elements
    let fy0 = Infinity
    let fy1 = -Infinity
    const allHullPts = []
    const solids = tag.solids.map((sol) => {
      const solidIdx = sCursor++
      const obbOffset = solidIdx * OBB_STRIDE
      const aabbOffset = solidIdx * 6
      packOBB(sol.min[0], sol.min[1], sol.min[2], sol.max[0], sol.max[1], sol.max[2], e, _furnObbBuf, obbOffset)
      obbWorldAABB(_furnObbBuf, obbOffset, _furnAabbBuf, aabbOffset)

      const obb = obbFromBox(sol.min, sol.max, e)
      const corners = obbCorners(obb)
      const y0 = _furnAabbBuf[aabbOffset + 1]
      const y1 = _furnAabbBuf[aabbOffset + 4]
      if (y0 < fy0) fy0 = y0
      if (y1 > fy1) fy1 = y1
      const hull = convexHull2D(corners.map((c) => [c[0], c[2]]))
      for (let k = 0; k < hull.length; k++) allHullPts.push(hull[k])
      const sRec = {
        solidIdx,
        furnIdx,
        name: sol.name,
        obb,
        obbOffset,
        aabbOffset,
        minX: _furnAabbBuf[aabbOffset],
        minY: y0,
        minZ: _furnAabbBuf[aabbOffset + 2],
        maxX: _furnAabbBuf[aabbOffset + 3],
        maxY: y1,
        maxZ: _furnAabbBuf[aabbOffset + 5],
        corners,
        hull,
        y0,
        y1,
      }
      solidEntries[solidIdx] = sRec
      return sRec
    })
    const hull = convexHull2D(allHullPts)
    return {
      idx: furnIdx,
      id: tag.id,
      obj,
      tag,
      e,
      s: uniformScale(e),
      solids,
      hull,
      y0: fy0,
      y1: fy1,
      seatY: tag.seatY == null ? null : applyXYZ(e, 0, tag.seatY, 0)[1],
    }
  })
  return { furniture, solidEntries }
}

function makeReport(started) {
  const violations = []
  return {
    violations,
    add(code, data) {
      violations.push({ code, severity: 'hard', ...data })
      return this
    },
    finish(stats = {}) {
      const counts = {}
      for (let i = 0; i < violations.length; i++) {
        const c = violations[i].code
        counts[c] = (counts[c] || 0) + 1
      }
      return {
        ok: violations.length === 0,
        violations,
        counts,
        stats: { ...stats, ms: round(now() - started, 2) },
      }
    },
  }
}

// Rules 1-5: edges, corners, ledges, wall-backed edges, and centre of mass for one prop on one surface.
function auditPropOnSurface(report, prop, surf, L) {
  const s = surf.s
  const n = surf.poly.length
  const ledge = surf.type === 'shelf' || surf.type === 'ledge'
  const ctx = { ids: [prop.id], surfaceId: surf.id }
  for (let i = 0; i < n; i++) {
    const a = surf.poly[i]
    const b = surf.poly[(i + 1) % n]
    const cls = surf.classes[i]
    const base = hullInset(prop.baseHull, a, b)
    const full = hullInset(prop.fullHull, a, b)
    const normal = inwardNormal(a, b)
    const push = (need, got) => ({
      action: 'translate',
      id: prop.id,
      world: [
        round(normal[0] * (need - got + 0.02 * s)),
        0,
        round(normal[1] * (need - got + 0.02 * s)),
      ],
    })
    let needBase = 0
    let needFull = 0
    if (cls === 'free') {
      needBase = L.edgeFreeBase * s
      needFull = L.edgeFreeFull * s
      if (ledge) {
        let depth = 0
        for (let k = 0; k < n; k++) {
          const d = inwardDistance(surf.poly[k], a, b)
          if (d > depth) depth = d
        }
        const d = depth / s
        if (d < L.ledgeDepthMax) {
          needBase = Math.max(L.ledgeLipMin, L.ledgeLipFrac * d) * s
          needFull = L.ledgeLipFull * s
        }
      }
    } else if (cls === 'user_edge') {
      needBase = L.edgeUserBase * s
      needFull = L.edgeUserFull * s
    } else if (cls === 'open_side') {
      needBase = L.openSide * s
      needFull = L.edgeFreeFull * s
    } else if (cls === 'wall_backed') {
      needBase = L.wallBackedProp * s
      needFull = 0
    }
    if (base < needBase - 1e-6) {
      report.add('EDGE_PERCHED', {
        ...ctx,
        edge: i,
        edgeClass: cls,
        measured: round(base),
        required: round(needBase),
        message: `${prop.id} base sits ${round(base * 1000, 1)} mm from the ${cls} edge of ${surf.id}; ${round(needBase * 1000, 1)} mm required`,
        suggestedFix: push(needBase, base),
      })
    } else if (full < needFull - 1e-6) {
      report.add('OVERHANG_BREACH', {
        ...ctx,
        edge: i,
        edgeClass: cls,
        measured: round(full),
        required: round(needFull),
        message: `${prop.id} overhang reaches ${round(full * 1000, 1)} mm from the ${cls} edge of ${surf.id}; ${round(needFull * 1000, 1)} mm required`,
        suggestedFix: push(needFull, full),
      })
    }
    if (cls === 'free' && !ledge) {
      const com = inwardDistance(prop.com, a, b)
      if (com < L.comFreeEdge * s - 1e-6) {
        report.add('COM_UNSTABLE', {
          ...ctx,
          edge: i,
          measured: round(com),
          required: round(L.comFreeEdge * s),
          message: `${prop.id} centre of mass is ${round(com * 1000, 1)} mm from a free edge of ${surf.id}`,
          suggestedFix: push(L.comFreeEdge * s, com),
        })
      }
    }
  }
  if (ledge) return
  for (let i = 0; i < n; i++) {
    const prev = surf.classes[(i + n - 1) % n]
    const next = surf.classes[i]
    const open = (c) => c === 'free' || c === 'user_edge'
    if (!(open(prev) && open(next) && (prev === 'free' || next === 'free'))) continue
    const corner = surf.poly[i]
    const before = surf.poly[(i + n - 1) % n]
    const after = surf.poly[(i + 1) % n]
    const l2 = distPointPolygon(corner, prop.baseHull)
    let l1 = Infinity
    for (let k = 0; k < prop.baseHull.length; k++) {
      const v = prop.baseHull[k]
      const val = Math.max(0, inwardDistance(v, before, corner)) + Math.max(0, inwardDistance(v, corner, after))
      if (val < l1) l1 = val
    }
    const na = inwardNormal(before, corner)
    const nb = inwardNormal(corner, after)
    const bisX = na[0] + nb[0]
    const bisZ = na[1] + nb[1]
    const bl = Math.hypot(bisX, bisZ) || 1
    const away = (deficit) => ({
      action: 'translate',
      id: prop.id,
      world: [round((bisX / bl) * (deficit + 0.02 * s)), 0, round((bisZ / bl) * (deficit + 0.02 * s))],
    })
    if (l2 < L.cornerL2 * s - 1e-6) {
      report.add('CORNER_EXCLUDED', {
        ...ctx,
        corner: i,
        measured: round(l2),
        required: round(L.cornerL2 * s),
        message: `${prop.id} is ${round(l2 * 1000, 1)} mm from an open corner of ${surf.id}`,
        suggestedFix: away(L.cornerL2 * s - l2),
      })
    } else if (l1 < L.cornerL1 * s - 1e-6) {
      report.add('CORNER_CHAMFER_BREACH', {
        ...ctx,
        corner: i,
        measured: round(l1),
        required: round(L.cornerL1 * s),
        message: `${prop.id} hugs an open corner of ${surf.id}: edge distances sum to ${round(l1 * 1000, 1)} mm`,
        suggestedFix: away((L.cornerL1 * s - l1) * 0.71),
      })
    }
    const comCorner = Math.hypot(prop.com[0] - corner[0], prop.com[1] - corner[1])
    if (comCorner < L.comCorner * s - 1e-6 && l2 >= L.cornerL2 * s - 1e-6) {
      report.add('COM_UNSTABLE', {
        ...ctx,
        corner: i,
        measured: round(comCorner),
        required: round(L.comCorner * s),
        message: `${prop.id} centre of mass is ${round(comCorner * 1000, 1)} mm from an open corner of ${surf.id}`,
        suggestedFix: away(L.comCorner * s - comCorner),
      })
    }
  }
}

// Rule 7: declared stack child against its parent's resting plane.
function auditStack(report, child, parent, L) {
  const s = child.s
  const top = stackTopOf(parent)
  const ctx = { ids: [child.id, parent.id] }
  const gap = child.bottomY - top.y
  if (Math.abs(gap) > L.stackContact) {
    report.add('STACK_CONTACT_GAP', {
      ...ctx,
      measured: round(gap, 5),
      required: L.stackContact,
      message: `${child.id} rests ${round(gap * 1000, 2)} mm off ${parent.id}`,
      suggestedFix: { action: 'translate', id: child.id, world: [0, round(-gap, 5), 0] },
    })
  }
  const kind = child.tag.stackKind || top.kind || 'flush'
  const n = top.hull.length
  let inset = Infinity
  let comInset = Infinity
  for (let i = 0; i < n; i++) {
    const a = top.hull[i]
    const b = top.hull[(i + 1) % n]
    const hi = hullInset(child.baseHull, a, b)
    if (hi < inset) inset = hi
    const ci = inwardDistance(child.com, a, b)
    if (ci < comInset) comInset = ci
  }
  const fix = (deficit) => {
    const c = polygonCentroid(top.hull)
    const dx = c[0] - child.com[0]
    const dz = c[1] - child.com[1]
    const len = Math.hypot(dx, dz) || 1
    return { action: 'translate', id: child.id, world: [round((dx / len) * deficit), 0, round((dz / len) * deficit)] }
  }
  if (kind === 'nested') {
    if (inset < L.stackInsetNested * s - 1e-6) {
      report.add('STACK_CANTILEVER', {
        ...ctx,
        stackKind: kind,
        measured: round(inset),
        required: round(L.stackInsetNested * s),
        message: `${child.id} sits ${round(inset * 1000, 1)} mm inside ${parent.id}; nested stacks need ${round(L.stackInsetNested * s * 1000, 1)} mm`,
        suggestedFix: fix(L.stackInsetNested * s - inset),
      })
    }
  } else {
    const needCom = kind === 'book' ? L.stackInsetBook * s : 0
    if (-inset > L.stackCantilever * s + 1e-6) {
      report.add('STACK_CANTILEVER', {
        ...ctx,
        stackKind: kind,
        measured: round(-inset),
        required: round(L.stackCantilever * s),
        message: `${child.id} cantilevers ${round(-inset * 1000, 1)} mm past ${parent.id}`,
        suggestedFix: fix(-inset - L.stackCantilever * s),
      })
    } else if (comInset < needCom - 1e-6) {
      report.add('STACK_CANTILEVER', {
        ...ctx,
        stackKind: kind,
        measured: round(comInset),
        required: round(needCom),
        message: `${child.id} centre of mass is only ${round(comInset * 1000, 1)} mm inside ${parent.id}`,
        suggestedFix: fix(needCom - comInset),
      })
    }
    // Coplanar side walls flicker under contour passes unless yawed or stepped.
    const m = child.baseHull.length
    if (m <= 8 && n <= 8) {
      const cosLimit = Math.cos((L.zfightYawDeg * Math.PI) / 180)
      for (let i = 0; i < m; i++) {
        const a = child.baseHull[i]
        const b = child.baseHull[(i + 1) % m]
        const la = Math.hypot(b[0] - a[0], b[1] - a[1])
        if (la < 0.02 * s) continue
        for (let j = 0; j < n; j++) {
          const c = top.hull[j]
          const d = top.hull[(j + 1) % n]
          const lb = Math.hypot(d[0] - c[0], d[1] - c[1])
          if (lb < 0.02 * s) continue
          const cosang = ((b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1])) / (la * lb)
          if (cosang < cosLimit) continue
          const step = Math.max(Math.abs(inwardDistance(a, c, d)), Math.abs(inwardDistance(b, c, d)))
          if (step < L.zfightStep) {
            report.add('COPLANAR_ZFIGHT', {
              ...ctx,
              measured: round(step, 5),
              required: L.zfightStep,
              message: `${child.id} and ${parent.id} share a coplanar side wall (${round(step * 1000, 2)} mm step, under ${L.zfightYawDeg} deg yaw)`,
              suggestedFix: { action: 'rotateY', id: child.id, degrees: L.zfightYawDeg + 2 },
            })
            return
          }
        }
      }
    }
  }
}

/**
 * Audits every tagged object under `root` in its current pose.
 * Returns { ok, violations, counts, stats }.
 * opts: { limits, previous (Map from snapshotResting), requireFloor }
 */
export function auditSceneSpatial(root, opts = {}) {
  const started = now()
  const L = opts.limits ? { ...LIMITS, ...opts.limits } : LIMITS
  root.updateMatrixWorld(true)
  const tags = collectTags(root)
  const surfaces = resolveSurfaces(tags)
  const props = resolveProps(tags)
  const { furniture, solidEntries } = resolveFurniture(tags)
  const report = makeReport(started)

  const propById = new Map()
  for (let i = 0; i < props.length; i++) propById.set(props[i].id, props[i])
  const surfById = new Map()
  for (let i = 0; i < surfaces.length; i++) surfById.set(surfaces[i].id, surfaces[i])

  // Broadphase grid over support surfaces (avoids O(P * S) scan)
  const refScale = props.length > 0 ? props[0].s : (surfaces.length > 0 ? surfaces[0].s : 1)
  _surfGrid.clear(Math.max(0.5, 1.0 * refScale))
  for (let i = 0; i < surfaces.length; i++) {
    const s = surfaces[i]
    _surfGrid.insert(i, s.minX, s.minZ, s.maxX, s.maxZ)
  }
  _candBuf = ensureInt32(_candBuf, Math.max(surfaces.length, props.length, solidEntries.length, 64))

  // Support resolution (rules 7 and 8).
  for (let pi = 0; pi < props.length; pi++) {
    const p = props[pi]
    if (p.tag.held || p.tag.mounted) continue
    if (p.tag.stackParentId) {
      const parent = propById.get(p.tag.stackParentId)
      if (!parent) {
        report.add('UNSUPPORTED_LEVITATION', {
          ids: [p.id],
          message: `${p.id} declares missing stack parent ${p.tag.stackParentId}`,
          suggestedFix: { action: 'declareStack', id: p.id },
        })
        continue
      }
      p.stackParent = parent
      p.support = { kind: 'stack', key: 'stack:' + parent.id }
      auditStack(report, p, parent, L)
      continue
    }

    let best = null
    if (p.tag.restOn) {
      const s = surfById.get(p.tag.restOn)
      if (s) {
        const inside = pointInConvex(p.com, s.poly, 1e-9)
        const d = p.bottomY - s.topY
        best = { surf: s, d, score: Math.abs(d) + (inside ? 0 : 0.02), inside }
      }
    } else {
      const nCand = _surfGrid.queryInto(p.minX - 1e-3, p.minZ - 1e-3, p.maxX + 1e-3, p.maxZ + 1e-3, _candBuf)
      for (let ci = 0; ci < nCand; ci++) {
        const s = surfaces[_candBuf[ci]]
        const inside = pointInConvex(p.com, s.poly, 1e-9)
        if (!inside && !(convexGap(p.baseHull, s.poly) < 0)) continue
        const d = p.bottomY - s.topY
        if (d < -0.05) continue
        const score = Math.abs(d) + (inside ? 0 : 0.02)
        if (!best || score < best.score) best = { surf: s, d, score, inside }
      }
    }

    if (!best || best.d > L.levitationReach * p.s) {
      report.add('UNSUPPORTED_LEVITATION', {
        ids: [p.id],
        measured: best ? round(best.d) : null,
        message: `${p.id} has no support plane under it`,
        suggestedFix: { action: 'placeOnSurface', id: p.id },
      })
      continue
    }
    p.support = { kind: 'surface', key: 'surface:' + best.surf.id, surf: best.surf }
    best.surf.props.push(p)
    if (best.d > L.grounding) {
      report.add('FLOATING_PROP', {
        ids: [p.id],
        surfaceId: best.surf.id,
        measured: round(best.d, 5),
        required: L.grounding,
        message: `${p.id} floats ${round(best.d * 1000, 2)} mm above ${best.surf.id}`,
        suggestedFix: { action: 'translate', id: p.id, world: [0, round(-best.d, 5), 0] },
      })
    } else if (best.d < -L.grounding) {
      report.add('SINKING_PROP', {
        ids: [p.id],
        surfaceId: best.surf.id,
        measured: round(best.d, 5),
        required: L.grounding,
        message: `${p.id} sinks ${round(-best.d * 1000, 2)} mm into ${best.surf.id}`,
        suggestedFix: { action: 'translate', id: p.id, world: [0, round(-best.d, 5), 0] },
      })
    }
    if (p.topY - p.bottomY < L.coplanarMin) {
      report.add('COPLANAR_ZFIGHT', {
        ids: [p.id],
        surfaceId: best.surf.id,
        measured: round(p.topY - p.bottomY, 5),
        required: L.coplanarMin,
        message: `${p.id} is thinner than ${L.coplanarMin * 1000} mm and would be coplanar with ${best.surf.id}`,
        suggestedFix: { action: 'thicken', id: p.id, minHeight: L.coplanarMin },
      })
    }
    auditPropOnSurface(report, p, best.surf, L)
  }

  // Rule 5: tabletop fill ratio.
  for (let i = 0; i < surfaces.length; i++) {
    const s = surfaces[i]
    if (s.type === 'floor' || !s.props.length) continue
    let covered = 0
    for (let k = 0; k < s.props.length; k++) covered += Math.abs(polygonArea(s.props[k].baseHull))
    const fill = covered / Math.max(1e-9, s.area)
    if (fill > L.fillMax + 1e-9) {
      report.add('TABLETOP_OVERFILL', {
        ids: s.props.map((p) => p.id),
        surfaceId: s.id,
        measured: round(fill, 3),
        required: L.fillMax,
        message: `${s.id} is ${round(fill * 100, 1)}% covered; the limit is ${L.fillMax * 100}%`,
        suggestedFix: { action: 'removeProps', surfaceId: s.id, targetFill: TARGETS.fillMax },
      })
    }
  }

  // Rule 6: neighbouring props via SpatialHash2D + zero-alloc satOBBScalar.
  const stackRelated = (a, b) => {
    for (let p = a; p; p = p.stackParent) if (p === b) return true
    for (let p = b; p; p = p.stackParent) if (p === a) return true
    return false
  }
  _propGrid.clear(Math.max(0.25, 0.5 * refScale))
  for (let i = 0; i < props.length; i++) {
    const p = props[i]
    if (p.tag.held) continue
    _propGrid.insert(i, p.minX, p.minZ, p.maxX, p.maxZ)
  }

  const maxPropGap = Math.max(L.gapIndependent, L.gapPaired, L.gapShelfRow)
  let narrow = 0
  let broadphasePairs = 0
  for (let i = 0; i < props.length; i++) {
    const a = props[i]
    if (a.tag.held) continue
    const pad = maxPropGap * a.s + 0.005
    const nCand = _propGrid.queryInto(a.minX - pad, a.minZ - pad, a.maxX + pad, a.maxZ + pad, _candBuf, i)
    if (nCand > 1) insertionSortSlice(_candBuf, nCand)
    for (let ci = 0; ci < nCand; ci++) {
      const j = _candBuf[ci]
      const b = props[j]
      if (b.tag.held || stackRelated(a, b)) continue
      broadphasePairs++
      const sameSupport = a.support && b.support && a.support.key === b.support.key
      const s = Math.min(a.s, b.s)
      const aabbOverlap3D =
        a.minX <= b.maxX && a.maxX >= b.minX &&
        a.minY <= b.maxY && a.maxY >= b.minY &&
        a.minZ <= b.maxZ && a.maxZ >= b.minZ

      const ctx = { ids: [a.id, b.id] }
      if (aabbOverlap3D) {
        const depth = satOBBScalar(_propObbBuf, a.obbOffset, _propObbBuf, b.obbOffset)
        if (depth > 0.0002) {
          narrow++
          if (countTriangleIntersections(worldTris(a), worldTris(b), 1) > 0) {
            report.add('PROP_INTERSECTION', {
              ...ctx,
              measured: round(depth),
              required: 0,
              message: `${a.id} and ${b.id} intersect in 3D`,
              suggestedFix: separation(a, b, depth + L.gapIndependent * s),
            })
            continue
          }
        }
      }
      if (!sameSupport) continue
      const row = a.tag.shelfRow && a.tag.shelfRow === b.tag.shelfRow
      const paired = a.tag.pairedGroup && a.tag.pairedGroup === b.tag.pairedGroup
      const need = (row ? L.gapShelfRow : paired ? L.gapPaired : L.gapIndependent) * s
      // Quick XZ AABB gap lower bound before convex polygon SAT
      const dxBox = Math.max(0, a.minX - b.maxX, b.minX - a.maxX)
      const dzBox = Math.max(0, a.minZ - b.maxZ, b.minZ - a.maxZ)
      if (dxBox * dxBox + dzBox * dzBox > (need + 1e-4) * (need + 1e-4)) continue

      const gap = convexGap(a.baseHull, b.baseHull)
      if (gap < -0.001) {
        report.add('UNDECLARED_PROP_OVERLAP', {
          ...ctx,
          measured: round(gap),
          required: 0,
          message: `${a.id} and ${b.id} overlap in plan without a declared stack`,
          suggestedFix: {
            action: 'declareStack',
            childId: a.bottomY > b.bottomY ? a.id : b.id,
            parentId: a.bottomY > b.bottomY ? b.id : a.id,
          },
        })
        continue
      }
      if (gap < need - 1e-6) {
        report.add('PROP_CROWDING_3D', {
          ...ctx,
          measured: round(gap),
          required: round(need),
          message: `${a.id} and ${b.id} stand ${round(gap * 1000, 1)} mm apart; ${round(need * 1000, 1)} mm required`,
          suggestedFix: separation(a, b, need - gap + 0.01 * s),
        })
      }
    }
  }

  // Broadphase grid over furniture solids (accelerates prop-vs-furniture, furniture-vs-furniture, corridors, doors)
  _furnGrid.clear(Math.max(0.4, 0.6 * refScale))
  for (let i = 0; i < solidEntries.length; i++) {
    const sol = solidEntries[i]
    _furnGrid.insert(i, sol.minX, sol.minZ, sol.maxX, sol.maxZ)
  }

  // Props against furniture they neither rest on nor belong to.
  const reportedFurn = new Set()
  for (let pi = 0; pi < props.length; pi++) {
    const p = props[pi]
    if (p.tag.held) continue
    const nCand = _furnGrid.queryInto(p.minX, p.minZ, p.maxX, p.maxZ, _candBuf)
    if (nCand === 0) continue
    if (nCand > 1) insertionSortSlice(_candBuf, nCand)
    reportedFurn.clear()
    for (let ci = 0; ci < nCand; ci++) {
      const sol = solidEntries[_candBuf[ci]]
      if (reportedFurn.has(sol.furnIdx)) continue
      if (p.minY > sol.maxY || p.maxY < sol.minY) continue
      const f = furniture[sol.furnIdx]
      if (isAncestor(f.obj, p.obj) || (p.support?.surf && isAncestor(f.obj, p.support.surf.obj))) continue
      if (satOBBScalar(_propObbBuf, p.obbOffset, _furnObbBuf, sol.obbOffset) <= L.intersectionSlack) continue
      if (!trisInsideBox(worldTris(p), _furnObbBuf, sol.obbOffset, L.intersectionSlack)) continue
      reportedFurn.add(sol.furnIdx)
      report.add('PROP_INTERSECTION', {
        ids: [p.id, f.id],
        solid: sol.name,
        message: `${p.id} penetrates ${f.id} (${sol.name})`,
        suggestedFix: separation(p, { com: polygonCentroid(sol.hull), id: f.id }, L.gapIndependent * p.s, true),
      })
    }
  }

  // Rule 9: furniture against furniture, floor, desk aprons, and walls.
  const walls = tags.walls.map(({ obj, tag }) => {
    const e = obj.matrixWorld.elements
    const pt = tag.point.length === 2 ? [tag.point[0], 0, tag.point[1]] : tag.point
    const nl = tag.normal.length === 2 ? [tag.normal[0], 0, tag.normal[1]] : tag.normal
    const n = [
      e[0] * nl[0] + e[4] * nl[1] + e[8] * nl[2],
      e[1] * nl[0] + e[5] * nl[1] + e[9] * nl[2],
      e[2] * nl[0] + e[6] * nl[1] + e[10] * nl[2],
    ]
    const len = Math.hypot(n[0], n[1], n[2]) || 1
    return { id: tag.id, point: applyXYZ(e, pt[0], pt[1], pt[2]), normal: [n[0] / len, n[1] / len, n[2] / len] }
  })

  // Spatial-hash accelerated furniture-vs-furniture overlap
  const pairWorst = new Map()
  for (let si = 0; si < solidEntries.length; si++) {
    const sa = solidEntries[si]
    const a = furniture[sa.furnIdx]
    const nCand = _furnGrid.queryInto(sa.minX, sa.minZ, sa.maxX, sa.maxZ, _candBuf)
    for (let ci = 0; ci < nCand; ci++) {
      const sj = _candBuf[ci]
      const sb = solidEntries[sj]
      if (sb.furnIdx <= sa.furnIdx) continue
      if (sa.minY > sb.maxY || sa.maxY < sb.minY) continue
      const b = furniture[sb.furnIdx]
      if (a.tag.allowContactWith.includes(b.id) || b.tag.allowContactWith.includes(a.id)) continue
      if (isAncestor(a.obj, b.obj) || isAncestor(b.obj, a.obj)) continue
      const depth = satOBBScalar(_furnObbBuf, sa.obbOffset, _furnObbBuf, sb.obbOffset)
      if (depth <= 0) continue
      const key = sa.furnIdx * 1048576 + sb.furnIdx
      const prev = pairWorst.get(key)
      if (!prev || depth > prev.depth) {
        pairWorst.set(key, { fa: a, fb: b, depth, pair: [sa.name, sb.name] })
      }
    }
  }
  for (const rec of pairWorst.values()) {
    const { fa: a, fb: b, depth: worst, pair } = rec
    const tol = a.tag.cabinetry || b.tag.cabinetry ? L.cabinetryOverlap : L.furnitureOverlap
    if (worst > tol) {
      const chair = a.tag.kind === 'chair' || b.tag.kind === 'chair'
      report.add(chair ? 'CHAIR_LEG_CLIP' : 'FURNITURE_OVERLAP', {
        ids: [a.id, b.id],
        solids: pair,
        measured: round(worst),
        required: tol,
        message: `${a.id} (${pair[0]}) and ${b.id} (${pair[1]}) overlap by ${round(worst * 1000, 1)} mm`,
        suggestedFix: separation(
          { com: polygonCentroid(a.hull), id: a.id },
          { com: polygonCentroid(b.hull), id: b.id },
          worst + 0.01,
        ),
      })
    }
  }

  const floors = surfaces.filter((s) => s.type === 'floor')
  for (let i = 0; i < furniture.length; i++) {
    const f = furniture[i]
    if (f.tag.grounded) {
      const c = polygonCentroid(f.hull)
      let floor = null
      for (let fi = 0; fi < floors.length; fi++) {
        const s = floors[fi]
        if (pointInConvex(c, s.poly, 1e-9) && (!floor || Math.abs(f.y0 - s.topY) < Math.abs(f.y0 - floor.topY))) {
          floor = s
        }
      }
      if (floor) {
        const d = f.y0 - floor.topY
        if (Math.abs(d) > L.grounding) {
          report.add(d > 0 ? 'FLOATING_PROP' : 'SINKING_PROP', {
            ids: [f.id],
            surfaceId: floor.id,
            measured: round(d, 5),
            required: L.grounding,
            message: `${f.id} ${d > 0 ? 'floats' : 'sinks'} ${round(Math.abs(d) * 1000, 2)} mm ${d > 0 ? 'above' : 'into'} ${floor.id}`,
            suggestedFix: { action: 'translate', id: f.id, world: [0, round(-d, 5), 0] },
          })
        }
      } else if (opts.requireFloor) {
        report.add('UNSUPPORTED_LEVITATION', {
          ids: [f.id],
          message: `${f.id} stands on no tagged floor`,
          suggestedFix: { action: 'placeOnSurface', id: f.id },
        })
      }
    }
    if (f.seatY != null && f.tag.pairedSurfaceId) {
      const desk = surfById.get(f.tag.pairedSurfaceId)
      if (desk && desk.underApronY != null) {
        const clear = desk.underApronY - f.seatY
        const need = L.kneeClearance * f.s
        if (clear < need - 1e-6) {
          report.add('CHAIR_KNEE_CRUSH', {
            ids: [f.id],
            surfaceId: desk.id,
            measured: round(clear),
            required: round(need),
            message: `${f.id} seat leaves ${round(clear * 1000, 1)} mm under the apron of ${desk.id}; ${round(need * 1000, 1)} mm required`,
            suggestedFix: { action: 'lowerSeat', id: f.id, by: round(TARGETS.kneeClearance * f.s - clear) },
          })
        }
      }
    }
    if (f.tag.wallBacked) {
      const wall = walls.find((w) => w.id === f.tag.wallBacked.wallId)
      if (wall) {
        let near = Infinity
        for (const sol of f.solids) {
          for (const c of sol.corners) {
            const dist =
              (c[0] - wall.point[0]) * wall.normal[0] +
              (c[1] - wall.point[1]) * wall.normal[1] +
              (c[2] - wall.point[2]) * wall.normal[2]
            if (dist < near) near = dist
          }
        }
        const lo = L.wallFurnitureMin * f.s
        const hi = L.wallFurnitureMax * f.s
        if (near < lo - 1e-6 || near > hi + 1e-6) {
          const target = (lo + hi) * 0.5 - near
          report.add('WALL_CLIP_OR_GAP', {
            ids: [f.id, wall.id],
            measured: round(near),
            required: [round(lo), round(hi)],
            message: `${f.id} stands ${round(near * 1000, 1)} mm from ${wall.id}; ${round(lo * 1000, 1)}-${round(hi * 1000, 1)} mm required`,
            suggestedFix: {
              action: 'translate',
              id: f.id,
              world: [round(wall.normal[0] * target), 0, round(wall.normal[2] * target)],
            },
          })
        }
      }
    }
  }

  // Broadphase grid over floor-standing props for walk corridor and door swing gates
  const floorProps = props.filter((p) => p.support?.surf?.type === 'floor')
  _floorPropGrid.clear(Math.max(0.4, 0.6 * refScale))
  for (let i = 0; i < floorProps.length; i++) {
    const p = floorProps[i]
    _floorPropGrid.insert(i, p.minX, p.minZ, p.maxX, p.maxZ)
  }

  // Walk corridors: body centre keeps 0.39 m from every obstacle, sampled every 5 mm.
  for (const { obj, tag } of tags.corridors) {
    const e = obj.matrixWorld.elements
    const s = uniformScale(e)
    const path = tag.path.map(([x, z]) => applyXZ(e, x, tag.floorY, z))
    const floorY = applyXYZ(e, 0, tag.floorY, 0)[1]
    const need = L.corridorCentre * s

    let pMinX = Infinity, pMaxX = -Infinity, pMinZ = Infinity, pMaxZ = -Infinity
    for (let k = 0; k < path.length; k++) {
      const x = path[k][0], z = path[k][1]
      if (x < pMinX) pMinX = x; if (x > pMaxX) pMaxX = x
      if (z < pMinZ) pMinZ = z; if (z > pMaxZ) pMaxZ = z
    }

    const obstacles = []
    const nFurn = _furnGrid.queryInto(pMinX - need, pMinZ - need, pMaxX + need, pMaxZ + need, _candBuf)
    if (nFurn > 1) insertionSortSlice(_candBuf, nFurn)
    for (let ci = 0; ci < nFurn; ci++) {
      const sol = solidEntries[_candBuf[ci]]
      const f = furniture[sol.furnIdx]
      if (f.tag.corridorExempt || tag.ignore.includes(f.id)) continue
      if (sol.y1 > floorY + 0.02 * s && sol.y0 < floorY + L.corridorBodyHeight * s) {
        obstacles.push({ id: f.id, part: sol.name, hull: sol.hull })
      }
    }
    const nFp = _floorPropGrid.queryInto(pMinX - need, pMinZ - need, pMaxX + need, pMaxZ + need, _candBuf)
    if (nFp > 1) insertionSortSlice(_candBuf, nFp)
    for (let ci = 0; ci < nFp; ci++) {
      const p = floorProps[_candBuf[ci]]
      if (!tag.ignore.includes(p.id)) obstacles.push({ id: p.id, part: 'base', hull: p.fullHull })
    }

    for (const ob of obstacles) {
      let worst = Infinity
      let at = null
      for (let k = 0; k < path.length - 1; k++) {
        const a = path[k]
        const b = path[k + 1]
        const len = Math.hypot(b[0] - a[0], b[1] - a[1])
        if (segmentHullDistanceBound(a, b, ob.hull) > need + len) continue
        const steps = Math.max(1, Math.ceil(len / (L.corridorStep * s)))
        for (let q = 0; q <= steps; q++) {
          const t = q / steps
          const pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
          const d = distPointPolygon(pt, ob.hull)
          if (d < worst) {
            worst = d
            at = pt
          }
        }
      }
      if (worst < need - 1e-6) {
        report.add('CORRIDOR_PINCH', {
          ids: [tag.id, ob.id],
          part: ob.part,
          measured: round(worst),
          required: round(need),
          at: at.map((v) => round(v)),
          message: `${ob.id} (${ob.part}) is ${round(worst * 1000, 1)} mm from the walk line ${tag.id}; ${round(need * 1000, 1)} mm required`,
          suggestedFix: { action: 'clearCorridor', id: ob.id, by: round(need - worst + 0.02 * s) },
        })
      }
    }
  }

  // Door swing sectors stay clear of furniture and floor-standing props.
  for (const { obj, tag } of tags.doors) {
    const e = obj.matrixWorld.elements
    const span = tag.toAngle - tag.fromAngle
    const steps = Math.max(4, Math.ceil(Math.abs(span) / 0.12))
    const pts = [applyXZ(e, tag.hinge[0], 0, tag.hinge[1])]
    for (let k = 0; k <= steps; k++) {
      const a = tag.fromAngle + (span * k) / steps
      pts.push(applyXZ(e, tag.hinge[0] + Math.cos(a) * tag.radius, 0, tag.hinge[1] + Math.sin(a) * tag.radius))
    }
    const sector = convexHull2D(pts)
    let sMinX = Infinity, sMaxX = -Infinity, sMinZ = Infinity, sMaxZ = -Infinity
    for (let k = 0; k < sector.length; k++) {
      const x = sector[k][0], z = sector[k][1]
      if (x < sMinX) sMinX = x; if (x > sMaxX) sMaxX = x
      if (z < sMinZ) sMinZ = z; if (z > sMaxZ) sMaxZ = z
    }

    const blockers = []
    const seenFurn = new Set()
    const nFurn = _furnGrid.queryInto(sMinX, sMinZ, sMaxX, sMaxZ, _candBuf)
    if (nFurn > 1) insertionSortSlice(_candBuf, nFurn)
    for (let ci = 0; ci < nFurn; ci++) {
      const sol = solidEntries[_candBuf[ci]]
      if (seenFurn.has(sol.furnIdx)) continue
      const f = furniture[sol.furnIdx]
      if (isAncestor(f.obj, obj) || isAncestor(obj, f.obj) || tag.ignore.includes(f.id)) continue
      const g = convexGap(sector, sol.hull)
      if (g < -0.001) {
        seenFurn.add(sol.furnIdx)
        blockers.push({ id: f.id, part: sol.name, depth: -g })
      }
    }
    const nFp = _floorPropGrid.queryInto(sMinX, sMinZ, sMaxX, sMaxZ, _candBuf)
    if (nFp > 1) insertionSortSlice(_candBuf, nFp)
    for (let ci = 0; ci < nFp; ci++) {
      const p = floorProps[_candBuf[ci]]
      if (tag.ignore.includes(p.id)) continue
      const g = convexGap(sector, p.fullHull)
      if (g < -0.001) blockers.push({ id: p.id, part: 'base', depth: -g })
    }
    for (const b of blockers) {
      report.add('DOOR_SWING_BLOCKED', {
        ids: [tag.id, b.id],
        part: b.part,
        measured: round(b.depth),
        required: 0,
        message: `${b.id} stands ${round(b.depth * 1000, 1)} mm inside the swing of ${tag.id}`,
        suggestedFix: { action: 'clearSwing', id: b.id, by: round(b.depth + 0.03) },
      })
    }
  }

  // Rule 8: resting props must not creep between sampled frames.
  if (opts.previous) {
    for (let i = 0; i < props.length; i++) {
      const p = props[i]
      if (p.tag.held || p.tag.dynamic) continue
      const before = opts.previous.get(p.id)
      if (!before) continue
      const drift = Math.hypot(p.e[12] - before[0], p.e[13] - before[1], p.e[14] - before[2])
      if (drift > L.restingSkate) {
        report.add('RESTING_SKATE', {
          ids: [p.id],
          measured: round(drift, 5),
          required: L.restingSkate,
          message: `${p.id} drifted ${round(drift * 1000, 2)} mm while resting`,
          suggestedFix: { action: 'pinTransform', id: p.id },
        })
      }
    }
  }

  return report.finish({
    props: props.length,
    surfaces: surfaces.length,
    furniture: furniture.length,
    broadphasePairs,
    narrowPhasePairs: narrow,
  })
}

function separation(a, b, amount, moveFirstOnly = false) {
  const dx = a.com[0] - b.com[0]
  const dz = a.com[1] - b.com[1]
  const len = Math.hypot(dx, dz) || 1
  const k = moveFirstOnly ? 1 : 0.5
  return {
    action: 'separate',
    ids: [a.id, b.id],
    world: [round((dx / len) * amount * k), 0, round((dz / len) * amount * k)],
  }
}

function segmentHullDistanceBound(a, b, hull) {
  let best = Infinity
  for (let i = 0; i < hull.length; i++) {
    const d = distPointSegment(hull[i], a, b)
    if (d < best) best = d
  }
  return best
}

// Tests triangle soup against an OBB shrunk by `slack` using exact Akenine-Möller
// triangle-vs-AABB in OBB local space (zero heap allocations).
function trisInsideBox(tris, obbBuf, off, slack) {
  const cx = obbBuf[off], cy = obbBuf[off + 1], cz = obbBuf[off + 2]
  const u0x = obbBuf[off + 3], u0y = obbBuf[off + 4], u0z = obbBuf[off + 5]
  const u1x = obbBuf[off + 6], u1y = obbBuf[off + 7], u1z = obbBuf[off + 8]
  const u2x = obbBuf[off + 9], u2y = obbBuf[off + 10], u2z = obbBuf[off + 11]
  const hx = obbBuf[off + 12] - slack
  const hy = obbBuf[off + 13] - slack
  const hz = obbBuf[off + 14] - slack
  if (hx <= 0 || hy <= 0 || hz <= 0) return false

  for (let i = 0; i < tris.length; i += 9) {
    const d0x = tris[i] - cx, d0y = tris[i + 1] - cy, d0z = tris[i + 2] - cz
    const d1x = tris[i + 3] - cx, d1y = tris[i + 4] - cy, d1z = tris[i + 5] - cz
    const d2x = tris[i + 6] - cx, d2y = tris[i + 7] - cy, d2z = tris[i + 8] - cz

    const v0x = d0x * u0x + d0y * u0y + d0z * u0z
    const v0y = d0x * u1x + d0y * u1y + d0z * u1z
    const v0z = d0x * u2x + d0y * u2y + d0z * u2z

    const v1x = d1x * u0x + d1y * u0y + d1z * u0z
    const v1y = d1x * u1x + d1y * u1y + d1z * u1z
    const v1z = d1x * u2x + d1y * u2y + d1z * u2z

    const v2x = d2x * u0x + d2y * u0y + d2z * u0z
    const v2y = d2x * u1x + d2y * u1y + d2z * u1z
    const v2z = d2x * u2x + d2y * u2y + d2z * u2z

    if (triBoxOverlap(0, 0, 0, hx, hy, hz, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z)) {
      return true
    }
  }
  return false
}

// World positions of every resting prop, keyed by id, for RESTING_SKATE checks across frames.
export function snapshotResting(root) {
  root.updateMatrixWorld(true)
  const out = new Map()
  for (const { obj, tag } of collectTags(root).props) {
    const e = obj.matrixWorld.elements
    out.set(tag.id, [e[12], e[13], e[14]])
  }
  return out
}

function makeProjector(camera, width, height) {
  camera.updateMatrixWorld(true)
  const m = _projMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements
  return (x, y, z) => {
    const w = m[3] * x + m[7] * y + m[11] * z + m[15] || 1
    return [
      (((m[0] * x + m[4] * y + m[8] * z + m[12]) / w) * 0.5 + 0.5) * width,
      (0.5 - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / w) * 0.5) * height,
    ]
  }
}

function visibleMeshes(root) {
  const out = []
  const visit = (o) => {
    if (!o.visible) return
    if (o.isMesh && !o.userData.nxNoFrame) out.push(o)
    for (let i = 0; i < o.children.length; i++) visit(o.children[i])
  }
  visit(root)
  return out
}

function getOrBuildLocalBVH(geo) {
  const pos = geo.attributes.position
  const idx = geo.index
  const triCount = ((idx ? idx.count : pos.count) / 3) | 0
  if (triCount < 24) return null
  const ver = pos.version ?? 0
  const cached = geo.userData._neBvh
  if (cached && cached.triCount === triCount && cached.version === ver) return cached
  const built = buildTriBVH(geo)
  geo.userData._neBvh = built
  return built
}

function getOrBuildLocalBVHRange(geo, start, count) {
  const pos = geo.attributes.position
  const triCount = (count / 3) | 0
  if (triCount < 24) return null
  const ver = pos.version ?? 0
  let cache = geo.userData._neBvhRanges
  if (!cache || cache.version !== ver) {
    cache = { version: ver, map: new Map() }
    geo.userData._neBvhRanges = cache
  }
  const key = `${start}:${count}`
  let built = cache.map.get(key)
  if (!built) {
    built = buildTriBVH(geo, 4, start, count)
    cache.map.set(key, built)
  }
  return built
}

function raycastGeometryRange(geo, worldMat, start, count, orx, ory, orz, dx, dy, dz, limit, useFullCache = false) {
  const pos = geo.attributes.position
  const idx = geo.index
  const triCount = (count / 3) | 0
  if (triCount <= 0) return -1
  const bvh = useFullCache ? getOrBuildLocalBVH(geo) : getOrBuildLocalBVHRange(geo, start, count)
  if (bvh) {
    _invWorldMat.copy(worldMat).invert()
    _tmpRayOrigin.set(orx, ory, orz).applyMatrix4(_invWorldMat)
    _tmpRayEnd.set(orx + dx, ory + dy, orz + dz).applyMatrix4(_invWorldMat)
    const ldx = _tmpRayEnd.x - _tmpRayOrigin.x
    const ldy = _tmpRayEnd.y - _tmpRayOrigin.y
    const ldz = _tmpRayEnd.z - _tmpRayOrigin.z
    const t = raycastTriBVHAnyHit(bvh, _tmpRayOrigin.x, _tmpRayOrigin.y, _tmpRayOrigin.z, ldx, ldy, ldz, 1e-4, limit)
    return t > 1e-4 && t < limit ? t : -1
  }
  const end = start + count
  for (let i = start; i + 2 < end; i += 3) {
    for (let q = 0; q < 3; q++) {
      _tmpV.fromBufferAttribute(pos, idx ? idx.getX(i + q) : i + q).applyMatrix4(worldMat)
      _tmpTri[q * 3] = _tmpV.x
      _tmpTri[q * 3 + 1] = _tmpV.y
      _tmpTri[q * 3 + 2] = _tmpV.z
    }
    const t = rayTriangle(orx, ory, orz, dx, dy, dz, _tmpTri, 0)
    if (t > 1e-4 && t < limit) return t
  }
  return -1
}

function sphereIntersectsRay(sphere, orx, ory, orz, dx, dy, dz, limit) {
  const cx = sphere.center.x - orx
  const cy = sphere.center.y - ory
  const cz = sphere.center.z - orz
  const along = cx * dx + cy * dy + cz * dz
  if (along < -sphere.radius || along > limit + sphere.radius) return false
  return cx * cx + cy * cy + cz * cz - along * along <= sphere.radius * sphere.radius
}

function getBatchInstanceMeta(mesh, iid) {
  const list = mesh.userData?.nxBatchInstances
  if (Array.isArray(list)) {
    if (list[iid] && (list[iid].instanceId == null || list[iid].instanceId === iid)) return list[iid]
    for (let i = 0; i < list.length; i++) {
      if (list[i] && list[i].instanceId === iid) return list[i]
    }
  }
  const shells = mesh.geometry?.userData?.nxShells
  if (Array.isArray(shells) && shells[iid]) return shells[iid]
  return null
}

function describeSource(meta, fallbackMesh) {
  if (meta) {
    if (typeof meta.tagId === 'string' && meta.tagId) return meta.tagId
    if (typeof meta.sourceTagId === 'string' && meta.sourceTagId) return meta.sourceTagId
    if (typeof meta.ownerId === 'string' && meta.ownerId) return meta.ownerId
    if (meta.owner && typeof meta.owner === 'object') return describe(meta.owner)
    if (meta.sourceOwner && typeof meta.sourceOwner === 'object') return describe(meta.sourceOwner)
    if (typeof meta.name === 'string' && meta.name) return meta.name
  }
  return describe(fallbackMesh)
}

/**
 * Camera-space audit of the current pose (rule 10): silhouette clutter and tangency
 * between key props, head spacing, focal-target occlusion, caption safe zone, and frame margins.
 */
export function auditFrameSpatial(root, camera, opts = {}) {
  const started = now()
  const L = opts.limits ? { ...LIMITS, ...opts.limits } : LIMITS
  const width = opts.width || 1920
  const height = opts.height || 1080
  const k = height / 1080
  root.updateMatrixWorld(true)
  const project = makeProjector(camera, width, height)
  const tags = collectTags(root)
  const props = resolveProps(tags)
  const report = makeReport(started)

  const propById = new Map()
  for (let i = 0; i < props.length; i++) propById.set(props[i].id, props[i])
  for (let i = 0; i < props.length; i++) {
    const p = props[i]
    p.stackParent = p.tag.stackParentId ? propById.get(p.tag.stackParentId) || null : null
  }
  const stackRelated = (a, b) => {
    for (let p = a; p; p = p.stackParent) if (p === b) return true
    for (let p = b; p; p = p.stackParent) if (p === a) return true
    return false
  }
  const inShot = (id) => !opts.subjects || opts.subjects.includes(id)
  const declared = new Set((opts.interactions || []).flatMap(([a, b]) => [`${a}|${b}`, `${b}|${a}`]))
  const interacting = (a, b) => declared.has(`${a}|${b}`)

  // Key-prop silhouettes.
  const shapes = props
    .filter((p) => p.tag.key && inShot(p.id))
    .map((p) => {
      const tris = worldTris(p)
      const flat = new Float32Array((tris.length / 3) * 2)
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity
      for (let i = 0, j = 0; i < tris.length; i += 3, j += 2) {
        const [x, y] = project(tris[i], tris[i + 1], tris[i + 2])
        flat[j] = x
        flat[j + 1] = y
        if (x < x0) x0 = x; if (x > x1) x1 = x
        if (y < y0) y0 = y; if (y > y1) y1 = y
      }
      const cell = Math.max(x1 - x0, y1 - y0, 1e-6) / 64
      const area = maskCount(rasterTriangles(flat, x0, y0, cell)) * cell * cell
      return { p, flat, x0, y0, x1, y1, area }
    })

  const gapPx = L.silhouetteGapPx * k
  const keyShapes = shapes.filter((sh) => sh.p.tag.key)
  for (let i = 0; i < keyShapes.length; i++) {
    for (let j = i + 1; j < keyShapes.length; j++) {
      const a = keyShapes[i]
      const b = keyShapes[j]
      if (stackRelated(a.p, b.p) || interacting(a.p.id, b.p.id)) continue
      const wx0 = Math.max(a.x0, b.x0) - gapPx
      const wy0 = Math.max(a.y0, b.y0) - gapPx
      const wx1 = Math.min(a.x1, b.x1) + gapPx
      const wy1 = Math.min(a.y1, b.y1) + gapPx
      if (wx0 >= wx1 || wy0 >= wy1) continue
      const cell = Math.max(wx1 - wx0, wy1 - wy0) / 64
      const ma = rasterTriangles(a.flat, wx0, wy0, cell)
      const mb = rasterTriangles(b.flat, wx0, wy0, cell)
      const frac = (maskOverlap(ma, mb) * cell * cell) / Math.max(1e-9, Math.min(a.area, b.area))
      const ctx = { ids: [a.p.id, b.p.id] }
      if (frac >= L.silhouetteOverlap) {
        report.add('SILHOUETTE_CLUTTER_2D', {
          ...ctx,
          measured: round(frac, 3),
          required: L.silhouetteOverlap,
          message: `${a.p.id} and ${b.p.id} overlap ${round(frac * 100, 1)}% in frame`,
          suggestedFix: {
            action: 'separateInFrame',
            ids: ctx.ids,
            pixels: Math.ceil(Math.sqrt(frac * Math.min(a.area, b.area)) + gapPx),
          },
        })
      } else if (maskOverlap(dilateMask(ma, Math.max(1, Math.ceil(gapPx / cell))), mb) > 0) {
        report.add('SILHOUETTE_TANGENCY_2D', {
          ...ctx,
          measured: round(frac, 3),
          required: round(gapPx, 1),
          message: `${a.p.id} and ${b.p.id} silhouettes come within ${round(gapPx, 1)} px`,
          suggestedFix: { action: 'separateInFrame', ids: ctx.ids, pixels: Math.ceil(2 * gapPx) },
        })
      }
    }
  }

  // Heads against heads and against instruments.
  const camE = camera.matrixWorld.elements
  const up = [camE[4], camE[5], camE[6]]
  const fwd = [-camE[8], -camE[9], -camE[10]]
  const heads = tags.heads
    .filter(({ tag }) => inShot(tag.id))
    .map(({ obj, tag }) => {
      const e = obj.matrixWorld.elements
      const r = tag.radius * uniformScale(e)
      const c = project(e[12], e[13], e[14])
      const edge = project(e[12] + up[0] * r, e[13] + up[1] * r, e[14] + up[2] * r)
      return { id: tag.id, obj, c, r: Math.hypot(edge[0] - c[0], edge[1] - c[1]) }
    })
  const headGap = L.headGapPx * k
  for (let i = 0; i < heads.length; i++) {
    for (let j = i + 1; j < heads.length; j++) {
      const a = heads[i]
      const b = heads[j]
      const gap = Math.hypot(a.c[0] - b.c[0], a.c[1] - b.c[1]) - a.r - b.r
      if (gap < headGap && !interacting(a.id, b.id)) {
        report.add('SILHOUETTE_TANGENCY_2D', {
          ids: [a.id, b.id],
          pair: 'head_to_head',
          measured: round(gap, 1),
          required: round(headGap, 1),
          message: `heads ${a.id} and ${b.id} are ${round(gap, 1)} px apart in frame`,
          suggestedFix: { action: 'separateInFrame', ids: [a.id, b.id], pixels: Math.ceil(headGap - gap) },
        })
      }
    }
    for (const sh of shapes) {
      if (!sh.p.tag.instrument || sh.p.tag.held || interacting(heads[i].id, sh.p.id)) continue
      const a = heads[i]
      if (
        a.c[0] < sh.x0 - headGap - a.r ||
        a.c[0] > sh.x1 + headGap + a.r ||
        a.c[1] < sh.y0 - headGap - a.r ||
        a.c[1] > sh.y1 + headGap + a.r
      ) continue
      const pts = []
      for (let q = 0; q < sh.flat.length; q += 2) pts.push([sh.flat[q], sh.flat[q + 1]])
      const gap = distPointPolygon(a.c, convexHull2D(pts)) - a.r
      if (gap < headGap) {
        report.add('SILHOUETTE_TANGENCY_2D', {
          ids: [a.id, sh.p.id],
          pair: 'head_to_instrument',
          measured: round(gap, 1),
          required: round(headGap, 1),
          message: `head ${a.id} is ${round(gap, 1)} px from instrument ${sh.p.id}`,
          suggestedFix: { action: 'separateInFrame', ids: [a.id, sh.p.id], pixels: Math.ceil(headGap - gap) },
        })
      }
    }
  }

  // Focal targets: unobstructed (local-space BVH ray-triangle) and inside frame margins.
  const meshes = visibleMeshes(root)
  const ortho = Boolean(camera.isOrthographicCamera)
  const camPos = [camE[12], camE[13], camE[14]]
  const marginPx = L.frameMargin * height
  const ccY = (L.ccSafeY4k / 2160) * height

  for (const { obj, tag } of tags.focals) {
    const e = obj.matrixWorld.elements
    const centre = applyXYZ(e, tag.offset[0], tag.offset[1], tag.offset[2])
    const r = tag.radius * uniformScale(e)
    const px = project(centre[0], centre[1], centre[2])
    const edge = project(centre[0] + up[0] * r, centre[1] + up[1] * r, centre[2] + up[2] * r)
    const rPx = Math.hypot(edge[0] - px[0], edge[1] - px[1])
    const subject = opts.subjects ? opts.subjects.includes(tag.id) && tag.mustFrame : tag.mustFrame
    if (subject) {
      const over = Math.max(
        marginPx - (px[0] - rPx),
        (px[0] + rPx) - (width - marginPx),
        marginPx - (px[1] - rPx),
        (px[1] + rPx) - ccY,
      )
      if (over > 0) {
        report.add('FRAME_MARGIN_BREACH', {
          ids: [tag.id],
          measured: round(over, 1),
          required: 0,
          at: px.map((q) => round(q, 1)),
          message: `focal target ${tag.id} sits ${round(over, 1)} px outside the safe frame`,
          suggestedFix: { action: 'reframe', id: tag.id, pixels: Math.ceil(over + 8 * k) },
        })
        continue
      }
    }

    const right = [camE[0], camE[1], camE[2]]
    const offsets = [[0, 0], [0.7, 0], [-0.7, 0], [0, 0.7], [0, -0.7]]
    const focalOwner = ownerOf(obj)
    const focalIds = collectFocalOwnerIds(obj, focalOwner, tag)
    let blocked = null
    for (const [ox, oy] of offsets) {
      const tx = centre[0] + (right[0] * ox + up[0] * oy) * r
      const ty = centre[1] + (right[1] * ox + up[1] * oy) * r
      const tz = centre[2] + (right[2] * ox + up[2] * oy) * r
      let orx, ory, orz, dx, dy, dz, reach
      if (ortho) {
        dx = fwd[0]; dy = fwd[1]; dz = fwd[2]
        reach = (tx - camPos[0]) * dx + (ty - camPos[1]) * dy + (tz - camPos[2]) * dz
        orx = tx - dx * reach
        ory = ty - dy * reach
        orz = tz - dz * reach
      } else {
        const vx = tx - camPos[0], vy = ty - camPos[1], vz = tz - camPos[2]
        reach = Math.hypot(vx, vy, vz)
        dx = vx / reach; dy = vy / reach; dz = vz / reach
        orx = camPos[0]; ory = camPos[1]; orz = camPos[2]
      }
      const limit = reach - Math.max(0.01, r)

      for (let mi = 0; mi < meshes.length; mi++) {
        const mesh = meshes[mi]
        if (mesh.material?.transparent || mesh.userData.nxNoOcclude) continue

        // BatchedMesh: expand every active, visible instance with its exact instance matrix
        // (`getMatrixAt`) and owner-aware exemption metadata (`nxBatchInstances`), skipping deleted IDs.
        if (mesh.isBatchedMesh && typeof mesh.getMatrixAt === 'function' && typeof mesh.getGeometryIdAt === 'function') {
          const geo = mesh.geometry
          const idx = geo.index
          const instInfo = Array.isArray(mesh._instanceInfo) ? mesh._instanceInfo : null
          const geoInfo = Array.isArray(mesh._geometryInfo) ? mesh._geometryInfo : null
          const slotCount = instInfo
            ? instInfo.length
            : Math.max(mesh.instanceCount ?? 0, mesh.userData.nxBatchInstances?.length ?? 0)
          for (let iid = 0; iid < slotCount; iid++) {
            if (instInfo) {
              const info = instInfo[iid]
              if (!info || !info.active || !info.visible) continue
            } else if (typeof mesh.getVisibleAt === 'function') {
              let vis = false
              try {
                vis = Boolean(mesh.getVisibleAt(iid))
              } catch {
                continue
              }
              if (!vis) continue
            }
            const instMeta = getBatchInstanceMeta(mesh, iid)
            if (instMeta && sourceMetaExempt(instMeta, obj, focalOwner, focalIds)) continue
            if (!instMeta && focalExempt(mesh, obj, tag)) continue
            let gid = -1
            if (instInfo) {
              gid = instInfo[iid].geometryIndex
            } else {
              try {
                gid = mesh.getGeometryIdAt(iid)
              } catch {
                continue
              }
            }
            if (!Number.isInteger(gid) || gid < 0) continue
            if (geoInfo && (!geoInfo[gid] || !geoInfo[gid].active)) continue
            try {
              mesh.getMatrixAt(iid, _instMat)
            } catch {
              continue
            }
            _instWorldMat.multiplyMatrices(mesh.matrixWorld, _instMat)
            if (typeof mesh.getBoundingSphereAt === 'function') {
              let sp = null
              try {
                sp = mesh.getBoundingSphereAt(gid, _instSphere)
              } catch {
                sp = null
              }
              if (sp) {
                sp.applyMatrix4(_instWorldMat)
                if (!sphereIntersectsRay(sp, orx, ory, orz, dx, dy, dz, limit)) continue
              }
            }
            let range = null
            if (typeof mesh.getGeometryRangeAt === 'function') {
              try {
                range = mesh.getGeometryRangeAt(gid)
              } catch {
                continue
              }
            }
            let start = 0
            let count = 0
            if (idx) {
              start = range ? (range.indexStart ?? range.start ?? 0) : (instMeta?.start ?? 0)
              count = range ? (range.indexCount ?? range.count ?? 0) : (instMeta?.count ?? 0)
            } else {
              start = range ? (range.vertexStart ?? 0) : (instMeta?.vertexStart ?? instMeta?.start ?? 0)
              count = range ? (range.vertexCount ?? 0) : (instMeta?.vertexCount ?? instMeta?.count ?? 0)
            }
            if (count < 3) continue
            const t = raycastGeometryRange(geo, _instWorldMat, start, count, orx, ory, orz, dx, dy, dz, limit, false)
            if (t > 1e-4 && t < limit) {
              blocked = { mesh: describeSource(instMeta, mesh), depth: round(reach - t, 3) }
              break
            }
          }
          if (blocked) break
          continue
        }

        if (focalExempt(mesh, obj, tag)) continue
        const geo = mesh.geometry
        if (!geo.boundingSphere) geo.computeBoundingSphere()
        _tmpSphere.copy(geo.boundingSphere).applyMatrix4(mesh.matrixWorld)
        if (!sphereIntersectsRay(_tmpSphere, orx, ory, orz, dx, dy, dz, limit)) continue

        // Merged baked mesh with mixed exempt & non-exempt shells: skip only exempt source shells.
        const shells = geo.userData?.nxShells
        if (Array.isArray(shells) && shells.length > 0 && hasAnyExemptShell(shells, obj, focalOwner, focalIds)) {
          for (let si = 0; si < shells.length; si++) {
            const shell = shells[si]
            if (sourceMetaExempt(shell, obj, focalOwner, focalIds)) continue
            const t = raycastGeometryRange(
              geo,
              mesh.matrixWorld,
              shell.start ?? 0,
              shell.count ?? 0,
              orx,
              ory,
              orz,
              dx,
              dy,
              dz,
              limit,
              false,
            )
            if (t > 1e-4 && t < limit) {
              blocked = { mesh: describeSource(shell, mesh), depth: round(reach - t, 3) }
              break
            }
          }
          if (blocked) break
          continue
        }

        const fullCount = geo.index ? geo.index.count : geo.attributes.position.count
        const t = raycastGeometryRange(geo, mesh.matrixWorld, 0, fullCount, orx, ory, orz, dx, dy, dz, limit, true)
        if (t > 1e-4 && t < limit) {
          blocked = { mesh: describe(mesh), depth: round(reach - t, 3) }
          break
        }
      }
      if (blocked) break
    }
    if (blocked) {
      report.add('FOCAL_OCCLUDED', {
        ids: [tag.id],
        occluder: blocked.mesh,
        measured: blocked.depth,
        required: 0,
        message: `focal target ${tag.id} is hidden by ${blocked.mesh}`,
        suggestedFix: { action: 'clearSightLine', id: tag.id, occluder: blocked.mesh },
      })
    }
  }

  // Caption band: nothing may project at or below y = ccSafeY4k px (4K).
  const ccLimit = (L.ccSafeY4k / 2160) * height
  let worst = null
  const checkCCBoundsAndVerts = (geo, worldMat, vertStart, vertCount, label, box) => {
    let maxY = -Infinity, minX = Infinity, maxX = -Infinity, minY = Infinity
    for (let i = 0; i < 8; i++) {
      _tmpV
        .set(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z)
        .applyMatrix4(worldMat)
      const [x, y] = project(_tmpV.x, _tmpV.y, _tmpV.z)
      if (y > maxY) maxY = y; if (y < minY) minY = y
      if (x < minX) minX = x; if (x > maxX) maxX = x
    }
    if (maxY < ccLimit || maxX < 0 || minX > width || minY > height) return
    const pos = geo.attributes.position
    let exact = -Infinity
    const end = Math.min(pos.count, vertStart + vertCount)
    for (let i = vertStart; i < end; i++) {
      _tmpV.fromBufferAttribute(pos, i).applyMatrix4(worldMat)
      const [x, y] = project(_tmpV.x, _tmpV.y, _tmpV.z)
      if (x >= 0 && x <= width && y > exact) exact = y
    }
    if (exact >= ccLimit && (!worst || exact > worst.y)) worst = { y: exact, mesh: label }
  }

  for (const mesh of opts.ccMatte ? [] : meshes) {
    const geo = mesh.geometry
    if (mesh.isBatchedMesh && typeof mesh.getMatrixAt === 'function' && typeof mesh.getGeometryIdAt === 'function') {
      const instInfo = Array.isArray(mesh._instanceInfo) ? mesh._instanceInfo : null
      const geoInfo = Array.isArray(mesh._geometryInfo) ? mesh._geometryInfo : null
      const slotCount = instInfo
        ? instInfo.length
        : Math.max(mesh.instanceCount ?? 0, mesh.userData.nxBatchInstances?.length ?? 0)
      for (let iid = 0; iid < slotCount; iid++) {
        if (instInfo) {
          const info = instInfo[iid]
          if (!info || !info.active || !info.visible) continue
        } else if (typeof mesh.getVisibleAt === 'function') {
          let vis = false
          try {
            vis = Boolean(mesh.getVisibleAt(iid))
          } catch {
            continue
          }
          if (!vis) continue
        }
        const instMeta = getBatchInstanceMeta(mesh, iid)
        if (instMeta && (instMeta.noFrame || instMeta.nxNoFrame)) continue
        let gid = -1
        if (instInfo) {
          gid = instInfo[iid].geometryIndex
        } else {
          try {
            gid = mesh.getGeometryIdAt(iid)
          } catch {
            continue
          }
        }
        if (!Number.isInteger(gid) || gid < 0) continue
        if (geoInfo && (!geoInfo[gid] || !geoInfo[gid].active)) continue
        let range = null
        if (typeof mesh.getGeometryRangeAt === 'function') {
          try {
            range = mesh.getGeometryRangeAt(gid)
          } catch {
            continue
          }
        }
        const vStart = range ? (range.vertexStart ?? 0) : 0
        const vCount = range ? (range.vertexCount ?? 0) : 0
        if (vCount <= 0) continue
        try {
          mesh.getMatrixAt(iid, _instMat)
        } catch {
          continue
        }
        _instWorldMat.multiplyMatrices(mesh.matrixWorld, _instMat)
        let box = null
        if (typeof mesh.getBoundingBoxAt === 'function') {
          try {
            box = mesh.getBoundingBoxAt(gid, _tmpBox)
          } catch {
            box = null
          }
        }
        if (!box) continue
        checkCCBoundsAndVerts(geo, _instWorldMat, vStart, vCount, describeSource(instMeta, mesh), box)
      }
      continue
    }
    if (!geo.boundingBox) geo.computeBoundingBox()
    _tmpBox.copy(geo.boundingBox)
    checkCCBoundsAndVerts(geo, mesh.matrixWorld, 0, geo.attributes.position.count, describe(mesh), _tmpBox)
  }
  if (worst) {
    const y4k = (worst.y / height) * 2160
    report.add('CC_SAFE_ZONE_BREACH', {
      ids: [worst.mesh],
      measured: round(y4k, 1),
      required: L.ccSafeY4k,
      message: `${worst.mesh} reaches y = ${round(y4k, 1)} px at 4K; the caption band starts at ${L.ccSafeY4k}`,
      suggestedFix: { action: 'raiseFraming', pixels4k: Math.ceil(y4k - L.ccSafeY4k + 12) },
    })
  }

  return report.finish({
    keyProps: keyShapes.length,
    heads: heads.length,
    focals: tags.focals.length,
    meshes: meshes.length,
  })
}

function describe(mesh) {
  for (let o = mesh; o; o = o.parent) {
    const nx = o.userData.nx
    if (nx?.prop) return nx.prop.id
    if (nx?.furniture) return nx.furniture.id
    if (o.name) return o.name
  }
  return 'mesh'
}

function ownerOf(o) {
  for (let p = o; p; p = p.parent) {
    if (p.userData.nx?.prop || p.userData.nx?.furniture || p.userData.nxFigure) return p
  }
  return null
}

function collectFocalOwnerIds(focalObj, focalOwner, tag) {
  const ids = new Set()
  if (focalOwner) {
    if (focalOwner.name) ids.add(focalOwner.name)
    if (focalOwner.userData?.nx?.prop?.id) ids.add(focalOwner.userData.nx.prop.id)
    if (focalOwner.userData?.nx?.furniture?.id) ids.add(focalOwner.userData.nx.furniture.id)
  }
  if (focalObj) {
    if (focalObj.name) ids.add(focalObj.name)
    if (focalObj.userData?.nx?.prop?.id) ids.add(focalObj.userData.nx.prop.id)
    if (focalObj.userData?.nx?.furniture?.id) ids.add(focalObj.userData.nx.furniture.id)
  }
  for (const ig of tag.ignore || []) {
    if (typeof ig === 'string' && ig) ids.add(ig)
  }
  return ids
}

function ownerMatchesFocal(candidate, focalObj, focalOwner, focalIds) {
  if (!candidate) return false
  if (typeof candidate === 'string') {
    if (focalIds.has(candidate)) return true
    for (const id of focalIds) {
      if (candidate.startsWith(`${id}.`)) return true
    }
    return false
  }
  if (typeof candidate === 'object') {
    if (candidate === focalObj || isAncestor(focalObj, candidate)) return true
    if (focalOwner && (candidate === focalOwner || isAncestor(focalOwner, candidate))) return true
    if (candidate.name && focalIds.has(candidate.name)) return true
    if (candidate.userData?.nx?.prop?.id && focalIds.has(candidate.userData.nx.prop.id)) return true
    if (candidate.userData?.nx?.furniture?.id && focalIds.has(candidate.userData.nx.furniture.id)) return true
  }
  return false
}

function sourceMetaExempt(meta, focalObj, focalOwner, focalIds) {
  if (!meta) return false
  if (meta.noOcclude || meta.nxNoOcclude || meta.noFrame || meta.nxNoFrame || meta.transparent) return true
  if (ownerMatchesFocal(meta.owner, focalObj, focalOwner, focalIds)) return true
  if (ownerMatchesFocal(meta.sourceOwner, focalObj, focalOwner, focalIds)) return true
  if (ownerMatchesFocal(meta.ownerObj, focalObj, focalOwner, focalIds)) return true
  if (ownerMatchesFocal(meta.ownerId, focalObj, focalOwner, focalIds)) return true
  if (ownerMatchesFocal(meta.tagId, focalObj, focalOwner, focalIds)) return true
  if (ownerMatchesFocal(meta.sourceTagId, focalObj, focalOwner, focalIds)) return true
  if (ownerMatchesFocal(meta.name, focalObj, focalOwner, focalIds)) return true
  const listFields = [meta.owners, meta.sourceOwners, meta.tagIds, meta.sourceTagIds, meta.ancestorNames]
  for (let fi = 0; fi < listFields.length; fi++) {
    const items = listFields[fi]
    if (!items) continue
    for (const item of items) {
      if (ownerMatchesFocal(item, focalObj, focalOwner, focalIds)) return true
    }
  }
  return false
}

function allEntriesMatchFocal(entries, focalObj, focalOwner, focalIds) {
  if (!entries) return false
  const arr = Array.isArray(entries) ? entries : (entries instanceof Set ? [...entries] : null)
  if (!arr || arr.length === 0) return false
  for (let i = 0; i < arr.length; i++) {
    if (!ownerMatchesFocal(arr[i], focalObj, focalOwner, focalIds)) return false
  }
  return true
}

function hasAnyExemptShell(shells, focalObj, focalOwner, focalIds) {
  for (let i = 0; i < shells.length; i++) {
    if (sourceMetaExempt(shells[i], focalObj, focalOwner, focalIds)) return true
  }
  return false
}

function focalExempt(mesh, focalObj, tag) {
  if (isAncestor(focalObj, mesh)) return true
  const owner = ownerOf(focalObj)
  if (owner && ownerOf(mesh) === owner) return true
  for (let o = mesh; o; o = o.parent) {
    if (
      tag.ignore.includes(o.name) ||
      tag.ignore.includes(o.userData.nx?.prop?.id) ||
      tag.ignore.includes(o.userData.nx?.furniture?.id)
    ) {
      return true
    }
  }
  const focalIds = collectFocalOwnerIds(focalObj, owner, tag)
  const u = mesh.userData || {}
  if (allEntriesMatchFocal(u.nxSourceOwners, focalObj, owner, focalIds)) return true
  if (allEntriesMatchFocal(u.nxSourceTagIds, focalObj, owner, focalIds)) return true
  const shells = mesh.geometry?.userData?.nxShells
  if (Array.isArray(shells) && shells.length > 0) {
    let allExempt = true
    for (let i = 0; i < shells.length; i++) {
      if (!sourceMetaExempt(shells[i], focalObj, owner, focalIds)) {
        allExempt = false
        break
      }
    }
    if (allExempt) return true
  }
  return false
}

// Convenience: scene audit plus one frame audit per camera. Returns merged report.
export function auditWorld(root, cameras = [], opts = {}) {
  const scene = auditSceneSpatial(root, opts)
  const frames = cameras.map((camera) => auditFrameSpatial(root, camera, opts))
  const violations = [...scene.violations, ...frames.flatMap((f) => f.violations)]
  const counts = {}
  for (let i = 0; i < violations.length; i++) {
    const c = violations[i].code
    counts[c] = (counts[c] || 0) + 1
  }
  return {
    ok: violations.length === 0,
    violations,
    counts,
    scene,
    frames,
    stats: { ms: round(scene.stats.ms + frames.reduce((s, f) => s + f.stats.ms, 0), 2) },
  }
}

// ── Safe Surface Placement Helpers (Match Auditor Rules by Construction) ────

export function resolveSurface(ref, surfaceId = null) {
  if (ref && ref.tag && ref.obj) return ref
  const surfaces = ref?.userData?.nx?.surfaces
  if (!surfaces || !surfaces.length) {
    throw new Error(`resolveSurface: ${ref?.name || 'object'} owns no tagged surface`)
  }
  const tag = surfaceId ? surfaces.find((s) => s.id === surfaceId) : surfaces[0]
  if (!tag) throw new Error(`resolveSurface: no surface ${surfaceId} on ${ref.name}`)
  return { obj: ref, tag }
}

function placementRequirement(cls, ledge, depth, insetEdge) {
  if (cls === 'free') {
    if (ledge && depth < LIMITS.ledgeDepthMax) {
      return {
        base: Math.max(LIMITS.ledgeLipMin, LIMITS.ledgeLipFrac * depth) + 0.004,
        full: LIMITS.ledgeLipFull + 0.003,
        com: 0,
      }
    }
    return {
      base: Math.max(insetEdge ?? TARGETS.edgeFreeBase, LIMITS.edgeFreeBase),
      full: LIMITS.edgeFreeFull + 0.01,
      com: ledge ? 0 : LIMITS.comFreeEdge + 0.005,
    }
  }
  if (cls === 'user_edge') {
    return {
      base: Math.max(insetEdge ?? TARGETS.edgeUserBase, LIMITS.edgeUserBase),
      full: LIMITS.edgeUserFull + 0.005,
      com: 0,
    }
  }
  if (cls === 'open_side') return { base: LIMITS.openSide + 0.005, full: LIMITS.edgeFreeFull + 0.005, com: 0 }
  if (cls === 'wall_backed') return { base: LIMITS.wallBackedProp + 0.005, full: 0.002, com: 0 }
  return { base: 0.004, full: 0.002, com: 0 }
}

/**
 * Parents `prop` to the surface owner and rests it at normalized (u, v) or explicit (x, z).
 * Clamps requests landing too near an edge or open corner, or throws when `strict: true`.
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
  } = opts
  const { obj, tag } = resolveSurface(surfaceRef, surfaceId)
  const ptag = prop.userData.nx?.prop
  if (!ptag) throw new Error(`placePropSafely: ${prop.name || 'object'} is not a tagged prop`)
  if (!Number.isFinite(u) || !Number.isFinite(v) || !Number.isFinite(yaw)) {
    throw new RangeError('placePropSafely: u, v, and yaw must be finite numbers')
  }
  if ((opts.x !== undefined && !Number.isFinite(opts.x)) || (opts.z !== undefined && !Number.isFinite(opts.z))) {
    throw new RangeError('placePropSafely: explicit x and z coordinates must be finite numbers')
  }
  if ((insetEdge != null && !Number.isFinite(insetEdge)) || (insetCorner != null && !Number.isFinite(insetCorner))) {
    throw new RangeError('placePropSafely: insetEdge and insetCorner must be finite numbers')
  }
  const sx = prop.scale?.x ?? 1
  const sy = prop.scale?.y ?? 1
  const sz = prop.scale?.z ?? 1
  if (
    typeof sx !== 'number' || !Number.isFinite(sx) || sx <= 0 ||
    typeof sy !== 'number' || !Number.isFinite(sy) || sy <= 0 ||
    typeof sz !== 'number' || !Number.isFinite(sz) || sz <= 0
  ) {
    throw new RangeError(`placePropSafely: prop.scale must have finite positive components (got [${sx}, ${sy}, ${sz}])`)
  }
  if (!Number.isFinite(tag.topY) || !Number.isFinite(ptag.localMinY)) {
    throw new RangeError('placePropSafely: surface topY and prop localMinY must be finite')
  }
  const c = Math.cos(yaw)
  const s = Math.sin(yaw)
  const rot = ([x, z]) => [x * sx * c + z * sz * s, -x * sx * s + z * sz * c]
  const base = ptag.localBaseHull.map(rot)
  const full = ptag.localFullHull.map(rot)
  const com = rot(ptag.com || polygonCentroid(ptag.localBaseHull))
  let poly = tag.polygon
  let classes = tag.classes
  if (polygonArea(poly) < 0) {
    const n = poly.length
    poly = poly.slice().reverse()
    classes = classes.map((_, j) => tag.classes[(2 * n - 2 - j) % n])
  }
  const n = poly.length
  const ledge = tag.type === 'shelf' || tag.type === 'ledge'
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (const [x, z] of poly) {
    if (x < minX) minX = x; if (x > maxX) maxX = x
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z
  }
  const want = [opts.x ?? minX + (maxX - minX) * u, opts.z ?? minZ + (maxZ - minZ) * v]

  const edges = []
  for (let i = 0; i < n; i++) {
    const a = poly[i]
    const b = poly[(i + 1) % n]
    const dx = b[0] - a[0]
    const dz = b[1] - a[1]
    const len = Math.hypot(dx, dz) || 1
    const normal = [-dz / len, dx / len]
    let depth = 0
    for (const q of poly) depth = Math.max(depth, inwardDistance(q, a, b))
    const need = placementRequirement(classes[i], ledge, depth, insetEdge)
    const reach = (hull) => Math.min(...hull.map((q) => q[0] * normal[0] + q[1] * normal[1]))
    edges.push({
      a,
      normal,
      need: Math.max(
        need.base - reach(base),
        need.full - reach(full),
        need.com - (com[0] * normal[0] + com[1] * normal[1]),
      ),
    })
  }
  const open = (cls) => cls === 'free' || cls === 'user_edge'
  const corners = []
  if (!ledge) {
    for (let i = 0; i < n; i++) {
      const prev = classes[(i + n - 1) % n]
      const next = classes[i]
      if (!(open(prev) && open(next) && (prev === 'free' || next === 'free'))) continue
      const na = edges[(i + n - 1) % n].normal
      const nb = edges[i].normal
      const len = Math.hypot(na[0] + nb[0], na[1] + nb[1]) || 1
      corners.push({
        point: poly[i],
        before: poly[(i + n - 1) % n],
        after: poly[(i + 1) % n],
        away: [(na[0] + nb[0]) / len, (na[1] + nb[1]) / len],
      })
    }
  }
  const needL2 = Math.max(insetCorner ?? TARGETS.cornerL2, LIMITS.cornerL2)
  const needL1 = LIMITS.cornerL1 + 0.01
  const needCom = LIMITS.comCorner + 0.005
  const cornerDeficit = (corner, p) => {
    const hull = base.map((q) => [q[0] + p[0], q[1] + p[1]])
    const l2 = distPointPolygon(corner.point, hull)
    let l1 = Infinity
    for (const q of hull) {
      l1 = Math.min(
        l1,
        Math.max(0, inwardDistance(q, corner.before, corner.point)) +
          Math.max(0, inwardDistance(q, corner.point, corner.after)),
      )
    }
    const comDist = Math.hypot(com[0] + p[0] - corner.point[0], com[1] + p[1] - corner.point[1])
    return Math.max(needL2 - l2, (needL1 - l1) * 0.71, needCom - comDist)
  }
  const edgeDeficit = (edge, p) =>
    edge.need - ((p[0] - edge.a[0]) * edge.normal[0] + (p[1] - edge.a[1]) * edge.normal[1])

  const p = want.slice()
  for (let iter = 0; iter < 120; iter++) {
    let moved = false
    for (const edge of edges) {
      const d = edgeDeficit(edge, p)
      if (d > 1e-9) {
        p[0] += edge.normal[0] * d
        p[1] += edge.normal[1] * d
        moved = true
      }
    }
    for (const corner of corners) {
      const d = cornerDeficit(corner, p)
      if (d > 1e-9) {
        p[0] += corner.away[0] * (d + 1e-4)
        p[1] += corner.away[1] * (d + 1e-4)
        moved = true
      }
    }
    if (!moved) break
  }
  if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
    throw new RangeError(`placePropSafely: solved coordinates are non-finite for ${ptag.id} on ${tag.id}`)
  }
  const worst = Math.max(...edges.map((e) => edgeDeficit(e, p)), ...corners.map((cn) => cornerDeficit(cn, p)), 0)
  if (!Number.isFinite(worst)) {
    throw new RangeError(`placePropSafely: non-finite placement margin for ${ptag.id} on ${tag.id}`)
  }
  if (worst > 1e-6) {
    throw new Error(
      `placePropSafely: ${ptag.id} does not fit on ${tag.id} with the required margins (short by ${(worst * 1000).toFixed(1)} mm)`,
    )
  }
  const shift = [p[0] - want[0], p[1] - want[1]]
  const clamped = Math.hypot(shift[0], shift[1]) > 1e-6
  if (clamped && strict) {
    throw new Error(
      `placePropSafely: ${ptag.id} at (u ${u}, v ${v}) on ${tag.id} is too near an edge or corner; move it ${(Math.hypot(shift[0], shift[1]) * 1000).toFixed(0)} mm inward`,
    )
  }
  obj.add(prop)
  prop.position.set(p[0], tag.topY - ptag.localMinY * sy, p[1])
  prop.rotation.set(0, yaw, 0)
  ptag.held = false
  ptag.restOn = tag.id
  ptag.stackParentId = null
  prop.userData.placement = { surfaceId: tag.id, clamped, shift }
  return prop
}

export function stackProp(child, parent, { x = 0, z = 0, yaw = 0, kind = null } = {}) {
  const ctag = child.userData.nx?.prop
  const ptag = parent.userData.nx?.prop
  if (!ctag || !ptag) throw new Error('stackProp: both objects must be tagged props')
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(yaw)) {
    throw new RangeError('stackProp: x, z, and yaw must be finite numbers')
  }
  const csy = child.scale?.y ?? 1
  if (typeof csy !== 'number' || !Number.isFinite(csy) || csy <= 0) {
    throw new RangeError(`stackProp: child.scale.y must be finite and positive (got ${csy})`)
  }
  const topY = ptag.stackTop ? ptag.stackTop.y : ptag.localMaxY
  if (!Number.isFinite(topY) || !Number.isFinite(ctag.localMinY)) {
    throw new RangeError('stackProp: parent topY and child localMinY must be finite')
  }
  parent.add(child)
  child.position.set(x, topY - ctag.localMinY * csy, z)
  child.rotation.set(0, yaw, 0)
  ctag.held = false
  ctag.stackParentId = ptag.id
  ctag.stackKind = kind || ctag.stackKind || ptag.stackTop?.kind || 'flush'
  ctag.restOn = null
  return child
}
