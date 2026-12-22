/**
 * NEngine Spatial Metadata Tagging
 *
 * Builders attach declarative spatial metadata to Three.js scene objects once;
 * the 22-gate spatial auditor reads these tags back without modifying scene state.
 * Every tag lives under `object.userData.nx` so one object can act as furniture,
 * own support surfaces, and stack child props cleanly.
 */

import { THREE } from '../core/three.js'
import { convexHull2D, polygonCentroid } from './geometry.js'

export const EDGE_CLASSES = Object.freeze(['free', 'user_edge', 'wall_backed', 'open_side', 'bounded'])
export const SURFACE_TYPES = Object.freeze(['table', 'desk', 'counter', 'bench', 'pedestal', 'shelf', 'ledge', 'floor'])
const BASE_BAND = 0.006

let autoId = 0
const _invMat = new THREE.Matrix4()
const _relMat = new THREE.Matrix4()
const _instMat = new THREE.Matrix4()
const _instWorldMat = new THREE.Matrix4()
const _tmpVec = new THREE.Vector3()

function slot(obj) {
  return obj.userData.nx || (obj.userData.nx = {})
}

function nextId(obj, prefix) {
  return obj.name || `${prefix}.${++autoId}`
}

/**
 * Triangle soup of every collidable mesh under `obj`, expressed in obj-local coordinates.
 * Nested objects carrying their own prop tag (e.g. a cup nested on a saucer) are separate
 * bodies and excluded from the parent's soup.
 */
export function localTriangles(obj) {
  obj.updateWorldMatrix(true, true)
  _invMat.copy(obj.matrixWorld).invert()
  const out = []

  const visit = (o) => {
    if (o !== obj && o.userData.nx?.prop) return
    if (o.isMesh && !o.userData.nxNoCollide) {
      const pos = o.geometry.attributes.position
      const idx = o.geometry.index
      if (o.isBatchedMesh && typeof o.getMatrixAt === 'function' && typeof o.getGeometryIdAt === 'function') {
        const instInfo = Array.isArray(o._instanceInfo) ? o._instanceInfo : null
        const geoInfo = Array.isArray(o._geometryInfo) ? o._geometryInfo : null
        const slotCount = instInfo
          ? instInfo.length
          : Math.max(o.instanceCount ?? 0, o.userData.nxBatchInstances?.length ?? 0)
        for (let iid = 0; iid < slotCount; iid++) {
          if (instInfo) {
            const info = instInfo[iid]
            if (!info || !info.active || !info.visible) continue
          } else if (typeof o.getVisibleAt === 'function') {
            let vis = false
            try {
              vis = Boolean(o.getVisibleAt(iid))
            } catch {
              continue
            }
            if (!vis) continue
          }
          let gid = -1
          if (instInfo) {
            gid = instInfo[iid].geometryIndex
          } else {
            try {
              gid = o.getGeometryIdAt(iid)
            } catch {
              continue
            }
          }
          if (!Number.isInteger(gid) || gid < 0) continue
          if (geoInfo && (!geoInfo[gid] || !geoInfo[gid].active)) continue
          let range = null
          if (typeof o.getGeometryRangeAt === 'function') {
            try {
              range = o.getGeometryRangeAt(gid)
            } catch {
              continue
            }
          }
          try {
            o.getMatrixAt(iid, _instMat)
          } catch {
            continue
          }
          _instWorldMat.multiplyMatrices(o.matrixWorld, _instMat)
          _relMat.multiplyMatrices(_invMat, _instWorldMat)
          if (idx && range) {
            const start = range.indexStart ?? range.start ?? 0
            const count = range.indexCount ?? range.count ?? 0
            for (let i = start; i < start + count; i++) {
              _tmpVec.fromBufferAttribute(pos, idx.getX(i)).applyMatrix4(_relMat)
              out.push(_tmpVec.x, _tmpVec.y, _tmpVec.z)
            }
          } else if (range) {
            const start = range.vertexStart ?? 0
            const count = range.vertexCount ?? 0
            for (let i = start; i < start + count; i++) {
              _tmpVec.fromBufferAttribute(pos, i).applyMatrix4(_relMat)
              out.push(_tmpVec.x, _tmpVec.y, _tmpVec.z)
            }
          }
        }
      } else {
        _relMat.multiplyMatrices(_invMat, o.matrixWorld)
        const count = idx ? idx.count : pos.count
        for (let i = 0; i < count; i++) {
          _tmpVec.fromBufferAttribute(pos, idx ? idx.getX(i) : i).applyMatrix4(_relMat)
          out.push(_tmpVec.x, _tmpVec.y, _tmpVec.z)
        }
      }
    }
    for (let i = 0; i < o.children.length; i++) visit(o.children[i])
  }

  visit(obj)
  return new Float32Array(out)
}

function hullsFromTriangles(tris, band = BASE_BAND) {
  let minY = Infinity
  let maxY = -Infinity
  for (let i = 1; i < tris.length; i += 3) {
    const y = tris[i]
    if (y < minY) minY = y
    if (y > maxY) maxY = y
  }
  const base = []
  const full = []
  for (let i = 0; i < tris.length; i += 3) {
    full.push([tris[i], tris[i + 2]])
    if (tris[i + 1] <= minY + band) base.push([tris[i], tris[i + 2]])
  }
  const baseHull = convexHull2D(base)
  const fullHull = convexHull2D(full)
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (let i = 0; i < fullHull.length; i++) {
    const x = fullHull[i][0], z = fullHull[i][1]
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
    if (z > maxZ) maxZ = z
  }
  return { minY, maxY, minX, maxX, minZ, maxZ, baseHull, fullHull }
}

// Accepts the legacy `[x, z]` pair, a full `[x, y, z]`, or `'measured'` to adopt the centre of
// the accompanying `body`; `null` when absent, which keeps margins on the base-hull centroid.
function readCom(spec, label) {
  const com = spec.com === 'measured' ? spec.body?.com : spec.com
  if (com == null) {
    if (spec.com === 'measured') throw new RangeError(`${label}: com 'measured' needs a body`)
    return null
  }
  if (!Array.isArray(com) || (com.length !== 2 && com.length !== 3) || !com.every(Number.isFinite)) {
    throw new RangeError(`${label}: com must be [x, z] or [x, y, z] in finite metres`)
  }
  return com.slice()
}

const readMass = (mass) => (Number.isFinite(mass) && mass > 0 ? mass : null)

/**
 * Local centre of mass `[x, y, z]` of a prop tag. A two-part `com` supplies x and z, a missing
 * one falls back to the base-hull centroid, and the missing height is the middle of the prop.
 * Every auditor and the placement solver read `com` through this function.
 */
export function localComOf(tag) {
  const com = tag.com
  if (com && com.length === 3) return com
  const c = com || polygonCentroid(tag.localBaseHull)
  return [c[0], (tag.localMinY + tag.localMaxY) * 0.5, c[1]]
}

// Records the measured body behind a tag, whatever `com` the margins use, so that stacks weigh
// real masses and plausibility audits can check the object against its variant row.
function attachPhysics(obj, spec) {
  if (!spec.body) return
  slot(obj).physics = {
    mass: spec.body.mass,
    com: spec.body.com.slice(),
    inertia: spec.body.inertia.slice(),
    volume: spec.body.volume,
    bounds: spec.body.bounds || null,
    support: spec.body.support || null,
    variant: spec.variant || null,
  }
}

/**
 * Declares a horizontal support plane owned by `obj` (owner-local coordinates).
 * spec: { id, type, topY, rect: { minX, maxX, minZ, maxZ } | polygon: [[x, z]], edges, underApronY }
 */
export function tagSurface(obj, spec) {
  if (!SURFACE_TYPES.includes(spec.type)) throw new Error(`tagSurface: unknown type ${spec.type}`)
  let polygon
  let classes
  if (spec.rect) {
    const { minX, maxX, minZ, maxZ } = spec.rect
    polygon = [[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ]]
    const e = spec.edges || {}
    classes = [e.minZ || 'free', e.maxX || 'free', e.maxZ || 'free', e.minX || 'free']
  } else if (spec.circle) {
    const { cx = 0, cz = 0, radius, segments = 24 } = spec.circle
    if (!Number.isFinite(radius) || radius <= 0) {
      throw new RangeError(`tagSurface: circle.radius must be finite and positive (got ${radius})`)
    }
    if (!Number.isInteger(segments) || segments < 8) {
      throw new RangeError(`tagSurface: circle.segments must be an integer >= 8 (got ${segments})`)
    }
    const edgeClass = typeof spec.edges === 'string' ? spec.edges : 'free'
    polygon = Array.from({ length: segments }, (_, i) => {
      const a = (i / segments) * Math.PI * 2
      return [cx + Math.cos(a) * radius, cz + Math.sin(a) * radius]
    })
    classes = Array.isArray(spec.edges) ? spec.edges.slice() : polygon.map(() => edgeClass)
  } else {
    polygon = spec.polygon.map((p) => [p[0], p[1]])
    classes = (spec.edges || polygon.map(() => 'free')).slice()
  }
  for (const c of classes) {
    if (!EDGE_CLASSES.includes(c)) throw new Error(`tagSurface: unknown edge class ${c}`)
  }
  const tag = {
    id: spec.id || `${nextId(obj, 'surface')}.top`,
    type: spec.type,
    topY: spec.topY,
    polygon,
    classes,
    underApronY: Number.isFinite(spec.underApronY) ? spec.underApronY : null,
  }
  const nx = slot(obj)
  ;(nx.surfaces || (nx.surfaces = [])).push(tag)
  return tag
}

/**
 * Declares a movable prop whose local origin sits on its resting plane (bottomY = 0 by default).
 */
export function tagProp(obj, spec = {}) {
  const tris = localTriangles(obj)
  if (!tris.length) throw new Error(`tagProp: ${spec.id || obj.name} has no collidable geometry`)
  const hulls = hullsFromTriangles(tris)
  let stackTop = null
  if (spec.stackTop) {
    const s = spec.stackTop
    let hull = s.hull
    if (!hull && Number.isFinite(s.radius)) {
      hull = Array.from({ length: 20 }, (_, i) => [
        s.radius * Math.cos((i * Math.PI) / 10),
        s.radius * Math.sin((i * Math.PI) / 10),
      ])
    }
    if (!hull && s.rect) {
      hull = [
        [s.rect.minX, s.rect.minZ],
        [s.rect.maxX, s.rect.minZ],
        [s.rect.maxX, s.rect.maxZ],
        [s.rect.minX, s.rect.maxZ],
      ]
    }
    stackTop = { y: s.y, hull: hull || hulls.fullHull, kind: s.kind || 'flush' }
  }
  const tag = {
    id: spec.id || nextId(obj, 'prop'),
    bottomY: Number.isFinite(spec.bottomY) ? spec.bottomY : 0,
    key: Boolean(spec.key),
    instrument: Boolean(spec.instrument),
    held: Boolean(spec.held),
    mounted: Boolean(spec.mounted),
    dynamic: Boolean(spec.dynamic),
    pairedGroup: spec.pairedGroup || null,
    shelfRow: spec.shelfRow || null,
    stackParentId: spec.stackParentId || null,
    stackKind: spec.stackKind || null,
    stackTop,
    restOn: spec.restOn || null,
    com: readCom(spec, `tagProp ${spec.id || obj.name}`),
    mass: readMass(spec.mass),
    tris,
    localMinY: hulls.minY,
    localMaxY: hulls.maxY,
    localMinX: hulls.minX,
    localMaxX: hulls.maxX,
    localMinZ: hulls.minZ,
    localMaxZ: hulls.maxZ,
    localBaseHull: spec.footprint ? convexHull2D(spec.footprint) : hulls.baseHull,
    localFullHull: hulls.fullHull,
  }
  slot(obj).prop = tag
  attachPhysics(obj, spec)
  return tag
}

// Recomputes cached collision data after a prop's static geometry changes.
export function refreshPropGeometry(obj) {
  const tag = obj.userData.nx?.prop
  if (!tag) return null
  tag.tris = localTriangles(obj)
  const hulls = hullsFromTriangles(tag.tris)
  Object.assign(tag, {
    localMinY: hulls.minY,
    localMaxY: hulls.maxY,
    localMinX: hulls.minX,
    localMaxX: hulls.maxX,
    localMinZ: hulls.minZ,
    localMaxZ: hulls.maxZ,
    localBaseHull: hulls.baseHull,
    localFullHull: hulls.fullHull,
  })
  return tag
}

/**
 * Declares static furniture. `solids` are owner-local boxes [{ name, min: [x,y,z], max: [x,y,z] }].
 * Desks list top and legs separately so chairs can occupy knee space cleanly.
 */
export function tagFurniture(obj, spec) {
  if (!Array.isArray(spec.solids) || !spec.solids.length) {
    throw new Error('tagFurniture: solids required')
  }
  const tag = {
    id: spec.id || nextId(obj, 'furniture'),
    kind: spec.kind || 'furniture',
    solids: spec.solids.map((s) => ({
      name: s.name || 'solid',
      min: s.min.slice(),
      max: s.max.slice(),
    })),
    cabinetry: Boolean(spec.cabinetry),
    seatY: Number.isFinite(spec.seatY) ? spec.seatY : null,
    pairedSurfaceId: spec.pairedSurfaceId || null,
    wallBacked: spec.wallBacked || null,
    corridorExempt: Boolean(spec.corridorExempt),
    grounded: spec.grounded !== false,
    allowContactWith: spec.allowContactWith ? spec.allowContactWith.slice() : [],
    com: readCom(spec, `tagFurniture ${spec.id || obj.name}`),
    mass: readMass(spec.mass),
  }
  slot(obj).furniture = tag
  attachPhysics(obj, spec)
  return tag
}

export const BORDER_EDGE_CLASSES = Object.freeze(['solid', 'open', 'portal'])

// Declares a wall plane (owner-local point and inward normal) for wall-backed & hard wall checks.
export function tagWall(obj, spec) {
  const tag = {
    id: spec.id || nextId(obj, 'wall'),
    point: spec.point.slice(),
    normal: spec.normal.slice(),
    hard: spec.hard !== false,
    mode: spec.mode || 'halfspace',
    thickness: Number.isFinite(spec.thickness) ? Math.max(0, spec.thickness) : 0,
    uMin: Number.isFinite(spec.uMin) ? spec.uMin : -Infinity,
    uMax: Number.isFinite(spec.uMax) ? spec.uMax : Infinity,
    yMin: Number.isFinite(spec.yMin) ? spec.yMin : -Infinity,
    yMax: Number.isFinite(spec.yMax) ? spec.yMax : Infinity,
    tangent: spec.tangent ? spec.tangent.slice() : null,
    openings: Array.isArray(spec.openings) ? spec.openings.map((op) => ({ ...op })) : [],
    ignore: spec.ignore ? spec.ignore.slice() : [],
  }
  const nx = slot(obj)
  ;(nx.walls || (nx.walls = [])).push(tag)
  return tag
}

// Declares an explicit physical border (plane, slab, or 2D segment).
export function tagBorder(obj, spec) {
  const kind = spec.kind || 'plane'
  const tag = {
    id: spec.id || nextId(obj, 'border'),
    kind,
    point: spec.point ? spec.point.slice() : null,
    normal: spec.normal ? spec.normal.slice() : null,
    tangent: spec.tangent ? spec.tangent.slice() : null,
    a: spec.a ? spec.a.slice() : null,
    b: spec.b ? spec.b.slice() : null,
    side: spec.side || null,
    thickness: Number.isFinite(spec.thickness) ? Math.max(0, spec.thickness) : 0,
    uMin: Number.isFinite(spec.uMin) ? spec.uMin : -Infinity,
    uMax: Number.isFinite(spec.uMax) ? spec.uMax : Infinity,
    yMin: Number.isFinite(spec.yMin) ? spec.yMin : -Infinity,
    yMax: Number.isFinite(spec.yMax) ? spec.yMax : Infinity,
    openings: Array.isArray(spec.openings) ? spec.openings.map((op) => ({ ...op })) : [],
    appliesTo: Array.isArray(spec.appliesTo) ? spec.appliesTo.slice() : null,
    ignore: spec.ignore ? spec.ignore.slice() : [],
  }
  const nx = slot(obj)
  ;(nx.borders || (nx.borders = [])).push(tag)
  return tag
}

// Declares a room or compartment enclosure polygon (possibly concave) with optional pockets & ceiling.
export function tagEnclosure(obj, spec) {
  let polygon
  let edges
  if (spec.rect) {
    const { minX, maxX, minZ, maxZ } = spec.rect
    polygon = [[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ]]
    const e = spec.edges || {}
    edges = [e.minZ || 'solid', e.maxX || 'solid', e.maxZ || 'solid', e.minX || 'solid']
  } else {
    polygon = spec.polygon.map((p) => [p[0], p[1]])
    edges = (spec.edges || polygon.map(() => 'solid')).slice()
  }
  const tag = {
    id: spec.id || nextId(obj, 'enclosure'),
    scope: spec.scope || 'room',
    polygon,
    edges,
    minY: Number.isFinite(spec.minY) ? spec.minY : null,
    maxY: Number.isFinite(spec.maxY) ? spec.maxY : null,
    arch: spec.arch ? { ...spec.arch } : null,
    pockets: Array.isArray(spec.pockets) ? spec.pockets.map((p) => ({ ...p })) : [],
    surfaceIds: Array.isArray(spec.surfaceIds) ? spec.surfaceIds.slice() : null,
    ignore: spec.ignore ? spec.ignore.slice() : [],
  }
  const nx = slot(obj)
  ;(nx.enclosures || (nx.enclosures = [])).push(tag)
  return tag
}

// Declares a keep-out exclusion zone (box, extruded polygon, or vertical cylinder).
export function tagExclusionZone(obj, spec) {
  const shape = spec.shape || (spec.min && spec.max ? 'box' : Number.isFinite(spec.radius) ? 'cylinder' : 'polygon')
  const tag = {
    id: spec.id || nextId(obj, 'exclusion'),
    shape,
    min: spec.min ? spec.min.slice() : null,
    max: spec.max ? spec.max.slice() : null,
    rect: spec.rect ? { ...spec.rect } : null,
    polygon: spec.polygon ? spec.polygon.map((p) => [p[0], p[1]]) : null,
    center: spec.center ? spec.center.slice() : null,
    radius: Number.isFinite(spec.radius) ? spec.radius : 0,
    yMin: Number.isFinite(spec.yMin) ? spec.yMin : -Infinity,
    yMax: Number.isFinite(spec.yMax) ? spec.yMax : Infinity,
    appliesTo: Array.isArray(spec.appliesTo) ? spec.appliesTo.slice() : null,
    ignore: spec.ignore ? spec.ignore.slice() : [],
  }
  const nx = slot(obj)
  ;(nx.exclusionZones || (nx.exclusionZones = [])).push(tag)
  return tag
}

// Declares a walking path: owner-local XZ polyline swept by a body radius.
export function tagWalkCorridor(obj, spec) {
  const tag = {
    id: spec.id || nextId(obj, 'corridor'),
    path: spec.path.map((p) => [p[0], p[1]]),
    floorY: spec.floorY || 0,
    ignore: spec.ignore ? spec.ignore.slice() : [],
  }
  const nx = slot(obj)
  ;(nx.corridors || (nx.corridors = [])).push(tag)
  return tag
}

// Declares a door leaf sweep: owner-local hinge [x, z], leaf radius, and XZ angle span.
export function tagDoorSwing(obj, spec) {
  const tag = {
    id: spec.id || nextId(obj, 'door'),
    hinge: spec.hinge.slice(),
    radius: spec.radius,
    fromAngle: spec.fromAngle,
    toAngle: spec.toAngle,
    ignore: spec.ignore ? spec.ignore.slice() : [],
  }
  const nx = slot(obj)
  ;(nx.doors || (nx.doors = [])).push(tag)
  return tag
}

// Declares a focal point the camera must see unobstructed and keep inside frame margins.
export function tagFocalTarget(obj, spec = {}) {
  const tag = {
    id: spec.id || nextId(obj, 'focal'),
    offset: spec.offset ? spec.offset.slice() : [0, 0, 0],
    radius: Number.isFinite(spec.radius) ? spec.radius : 0.05,
    mustFrame: spec.mustFrame !== false,
    ignore: spec.ignore || [],
  }
  slot(obj).focal = tag
  return tag
}

// Declares a figure head sphere for head-to-head and head-to-instrument silhouette gaps.
export function tagHead(obj, spec = {}) {
  const tag = {
    id: spec.id || nextId(obj, 'head'),
    radius: Number.isFinite(spec.radius) ? spec.radius : 0.12,
  }
  slot(obj).head = tag
  return tag
}

// Gathers every tag under `root`, skipping invisible subtrees.
export function collectTags(root) {
  const out = {
    surfaces: [],
    props: [],
    furniture: [],
    walls: [],
    borders: [],
    enclosures: [],
    exclusionZones: [],
    corridors: [],
    doors: [],
    focals: [],
    heads: [],
    figures: [],
  }
  const visit = (o) => {
    if (!o.visible) return
    const nx = o.userData.nx
    if (nx) {
      if (nx.surfaces) for (let i = 0; i < nx.surfaces.length; i++) out.surfaces.push({ obj: o, tag: nx.surfaces[i] })
      if (nx.prop) out.props.push({ obj: o, tag: nx.prop })
      if (nx.furniture) out.furniture.push({ obj: o, tag: nx.furniture })
      if (nx.walls) for (let i = 0; i < nx.walls.length; i++) out.walls.push({ obj: o, tag: nx.walls[i] })
      if (nx.borders) for (let i = 0; i < nx.borders.length; i++) out.borders.push({ obj: o, tag: nx.borders[i] })
      if (nx.enclosures) for (let i = 0; i < nx.enclosures.length; i++) out.enclosures.push({ obj: o, tag: nx.enclosures[i] })
      if (nx.exclusionZones) for (let i = 0; i < nx.exclusionZones.length; i++) out.exclusionZones.push({ obj: o, tag: nx.exclusionZones[i] })
      if (nx.corridors) for (let i = 0; i < nx.corridors.length; i++) out.corridors.push({ obj: o, tag: nx.corridors[i] })
      if (nx.doors) for (let i = 0; i < nx.doors.length; i++) out.doors.push({ obj: o, tag: nx.doors[i] })
      if (nx.focal) out.focals.push({ obj: o, tag: nx.focal })
      if (nx.head) out.heads.push({ obj: o, tag: nx.head })
    }
    if (o.userData.figure || o.userData.nxFigure || o.userData.isHumanFigure) out.figures.push(o)
    for (let i = 0; i < o.children.length; i++) visit(o.children[i])
  }
  visit(root)
  return out
}
