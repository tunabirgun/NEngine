#!/usr/bin/env node
/**
 * NEngine Spatial Placement, Geometry, Physics & Parallel Validation Test Suite
 *
 * Verifies:
 *   1. 3-condition (s = 1.00, s = 0.59, yaw = 37 deg) x 9 core spatial scenarios
 *      (3 positive controls + 6 negative controls)
 *   2. 3-condition x 21 extended negative controls proving all 27 violation codes fire
 *   3. `placePropSafely` edge/corner clamping and strict-mode enforcement
 *   4. Zero-allocation `satOBBScalar` exact numerical parity vs reference 15-axis SAT
 *      + throughput/allocation benchmark
 *   5. `SpatialHash2D` exact broadphase parity vs O(N^2) + synthetic 2,000-prop stress
 *      test within its pace
 *   6. Watertight manifold (`signedVolume`, `ensureOutward`, `auditManifolds`,
 *      `auditTransforms`), Akenine-Möller `triBoxOverlap`, and local BVH raycast parity
 *   7. Physics & biomechanical gates (`FOOT_SKATE`, `ARM_SPEED`, `ELBOW_BELOW_FLOOR`,
 *      `GRIP_SLIP`, `no_crab_walk`, `no_floating_idle_hands`, 3-order FNV-1a seek parity)
 *   8. Apple Silicon P-core parallel `worker_threads` runner (`auditSeekParityParallel`
 *      with SharedArrayBuffer + `auditTimelineParallel` with 2-frame halos)
 *
 * Run: node NEngine/tests/test_spatial_audit.mjs
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { THREE } from '../src/core/three.js'
import { createAtelier, bakeStaticGroup, createBatchedStaticGroup } from '../src/core/atelier.js'
import { proveAudit, withChecked } from '../src/validation/proof.js'
import { probeHardware } from '../src/runtime/silicon.js'
import { measurePace } from './portable.mjs'
import {
  OBB_STRIDE,
  packOBB,
  obbFromBox,
  satOBBScalar,
  satOBB,
  SpatialHash2D,
  triBoxOverlap,
  triangleAABBIntersect,
  createTriangleBoxProbe,
  rayTriangle,
  buildTriBVH,
  raycastTriBVHAnyHit,
  signedVolume,
  flipWinding,
  ensureOutward,
  VIOLATION_CODES,
  LIMITS,
  auditSceneSpatial,
  auditFrameSpatial,
  snapshotResting,
  tagSurface,
  tagProp,
  tagFurniture,
  tagWall,
  tagWalkCorridor,
  tagDoorSwing,
  tagFocalTarget,
  tagHead,
  placePropSafely,
  stackProp,
  PHYSICS_LIMITS,
  lcg,
  computeSceneSignature,
  auditManifolds,
  auditTransforms,
  createMotionProbe,
  measureGripSlip,
  auditNoCrabWalk,
  auditNoFloatingIdleHands,
  createBiomechanicalProbe,
  auditSeekParity,
  getAuditWorkerCount,
  splitFrameChunks,
  auditSeekParityParallel,
  auditTimelineParallel,
} from '../src/validation/index.js'

const DEG = Math.PI / 180
const PI = Math.PI
const TAU = Math.PI * 2
const CC_SAFE_RATIO = 1814 / 2160
const MAT_OPAQUE = new THREE.MeshStandardMaterial({ color: 0x808080 })
const MAT_GLASS = new THREE.MeshStandardMaterial({ color: 0xbfd3e2, transparent: true, opacity: 0.25, depthWrite: false })

// ── Lightweight Self-Contained Geometry & Scene Builders (Zero External Deps) ─

function makeGroup(parent, name, x = 0, y = 0, z = 0, yaw = 0) {
  const g = new THREE.Group()
  g.name = name
  g.position.set(x, y, z)
  g.rotation.y = yaw
  if (parent) parent.add(g)
  return g
}

function addBoxOn(parent, x, yBot, z, w, h, d, name = 'box', mat = MAT_OPAQUE) {
  const geo = new THREE.BoxGeometry(w, h, d)
  const m = new THREE.Mesh(geo, mat)
  m.name = name
  m.position.set(x, yBot + h * 0.5, z)
  parent.add(m)
  return m
}

function addCylOn(parent, x, yBot, z, rBot, h, segs = 16, rTop = rBot, name = 'cyl', mat = MAT_OPAQUE) {
  const geo = new THREE.CylinderGeometry(rTop, rBot, h, segs)
  const m = new THREE.Mesh(geo, mat)
  m.name = name
  m.position.set(x, yBot + h * 0.5, z)
  parent.add(m)
  return m
}

function addLathe(parent, profile, x = 0, y = 0, z = 0, segs = 20, name = 'lathe', mat = MAT_OPAQUE) {
  const pts = profile.map(([r, py]) => new THREE.Vector2(Math.max(0, r), py))
  const geo = new THREE.LatheGeometry(pts, segs)
  ensureOutward(geo)
  const m = new THREE.Mesh(geo, mat)
  m.name = name
  m.position.set(x, y, z)
  parent.add(m)
  return m
}

function addEgg(parent, x, y, z, rx, ry, rz, detail = 12, name = 'egg', mat = MAT_OPAQUE) {
  const geo = new THREE.SphereGeometry(1, detail, Math.max(6, Math.round(detail * 0.7)))
  geo.scale(rx, ry, rz)
  const m = new THREE.Mesh(geo, mat)
  m.name = name
  m.position.set(x, y, z)
  parent.add(m)
  return m
}

function solidBox(name, cx, cy, cz, w, h, d) {
  return { name, min: [cx - w / 2, cy - h / 2, cz - d / 2], max: [cx + w / 2, cy + h / 2, cz + d / 2] }
}

function solidSpan(name, x0, x1, y0, y1, z0, z1) {
  return {
    name,
    min: [Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1)],
    max: [Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1)],
  }
}

// ── Self-Contained Orthographic Stage Camera Helpers ────────────────────────

function cameraBasis(azimuth, elevation) {
  const az = azimuth * DEG
  const el = elevation * DEG
  const back = new THREE.Vector3(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az))
  const right = new THREE.Vector3(Math.cos(az), 0, -Math.sin(az))
  const up = new THREE.Vector3().crossVectors(back, right).normalize()
  return { back, right, up }
}

function createStageCamera() {
  return new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 60)
}

function applyCamSpec(camera, spec, aspect = 16 / 9) {
  const { back } = cameraBasis(spec.azimuth, spec.elevation)
  const distance = spec.distance ?? 24
  const halfW = spec.halfHeight * aspect
  const shift = spec.shiftX || 0
  camera.position.set(spec.target[0], spec.target[1], spec.target[2]).addScaledVector(back, distance)
  camera.up.set(0, 1, 0)
  camera.lookAt(spec.target[0], spec.target[1], spec.target[2])
  camera.left = -halfW + shift
  camera.right = halfW + shift
  camera.top = spec.halfHeight
  camera.bottom = -spec.halfHeight
  camera.near = 0.1
  camera.far = 60
  camera.zoom = 1
  camera.updateProjectionMatrix()
  camera.updateMatrixWorld(true)
  return camera
}

function fitCameraToBounds(points, opts = {}) {
  const {
    azimuth = 45,
    elevation = 22,
    aspect = 16 / 9,
    top = 0.07,
    bottom = CC_SAFE_RATIO - 0.022,
    side = 0.06,
    distance = 24,
    minHalfHeight = 0.2,
  } = opts
  const { back, right, up } = cameraBasis(azimuth, elevation)
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity, d0 = Infinity, d1 = -Infinity
  for (const p of points) {
    const x = p[0] * right.x + p[1] * right.y + p[2] * right.z
    const y = p[0] * up.x + p[1] * up.y + p[2] * up.z
    const d = p[0] * back.x + p[1] * back.y + p[2] * back.z
    if (x < x0) x0 = x; if (x > x1) x1 = x
    if (y < y0) y0 = y; if (y > y1) y1 = y
    if (d < d0) d0 = d; if (d > d1) d1 = d
  }
  const halfHeight = Math.max(
    minHalfHeight,
    (y1 - y0) / (2 * (bottom - top)),
    (x1 - x0) / (2 * (1 - 2 * side)) / aspect,
  )
  const band = (top + bottom) * 0.5
  const cx = (x0 + x1) * 0.5
  const cy = (y0 + y1) * 0.5 + halfHeight * (2 * band - 1)
  const cd = (d0 + d1) * 0.5
  const target = [
    cx * right.x + cy * up.x + cd * back.x,
    cx * right.y + cy * up.y + cd * back.y,
    cx * right.z + cy * up.z + cd * back.z,
  ]
  return { target, azimuth, elevation, halfHeight, distance, shiftX: 0 }
}

// ── Self-Contained Furniture & Prop Factories (Exact 1:1 m Dimensions) ──────

function buildExecutiveDesk(parent, { name = 'Desk', x = 0, y = 0, z = 0, yaw = 0, width = 1.6, depth = 0.8, topY = 0.76, backEdge = 'free' } = {}) {
  const g = makeGroup(parent, name, x, y, z, yaw)
  const slab = 0.04, apron = 0.04, underApronY = topY - slab - apron
  const pedW = 0.4, pedD = depth - 0.1, pedX = width / 2 - 0.03 - pedW / 2, kneeW = width - 2 * (0.03 + pedW)
  addBoxOn(g, 0, topY - slab, 0, width, slab, depth, `${name}.top`)
  addBoxOn(g, 0, underApronY, depth / 2 - 0.06, kneeW, apron, 0.02, `${name}.apronFront`)
  addBoxOn(g, 0, 0.17, -depth / 2 + 0.085, kneeW, 0.5, 0.018, `${name}.modesty`)
  const solids = [
    solidSpan('top', -width / 2, width / 2, underApronY, topY, -depth / 2, depth / 2),
    solidBox('modesty', 0, 0.42, -depth / 2 + 0.085, kneeW, 0.5, 0.018),
  ]
  for (const sx of [-1, 1]) {
    const px = sx * pedX
    addBoxOn(g, px, 0, 0, pedW, underApronY, pedD, `${name}.pedestal`)
    solids.push(solidSpan(sx < 0 ? 'pedestalLeft' : 'pedestalRight', px - pedW / 2, px + pedW / 2, 0, underApronY, -pedD / 2, pedD / 2 + 0.03))
  }
  const surf = tagSurface(g, {
    id: `${name}.top`,
    type: 'desk',
    topY,
    underApronY,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { maxZ: 'user_edge', minZ: backEdge, minX: 'free', maxX: 'free' },
  })
  tagFurniture(g, { id: name, kind: 'desk', solids })
  g.userData.info = { width, depth, topY, underApronY, surfaceId: surf.id }
  return g
}

function buildSeminarTable(parent, { name = 'Table', x = 0, y = 0, z = 0, yaw = 0, width = 2.4, depth = 1.0, topY = 0.74 } = {}) {
  const g = makeGroup(parent, name, x, y, z, yaw)
  const slab = 0.036, apron = 0.03, underApronY = topY - slab - apron
  const lx = width / 2 - 0.14, lz = depth / 2 - 0.12
  addBoxOn(g, 0, topY - slab, 0, width, slab, depth, `${name}.top`)
  const solids = [solidSpan('top', -width / 2, width / 2, underApronY, topY, -depth / 2, depth / 2)]
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      addCylOn(g, sx * lx, 0, sz * lz, 0.04, underApronY + apron, 12, 0.04, `${name}.leg`)
      solids.push(solidBox('leg', sx * lx, (underApronY + apron) / 2, sz * lz, 0.088, underApronY + apron, 0.088))
    }
  }
  const surf = tagSurface(g, {
    id: `${name}.top`,
    type: 'table',
    topY,
    underApronY,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { maxZ: 'user_edge', minZ: 'user_edge', minX: 'free', maxX: 'free' },
  })
  tagFurniture(g, { id: name, kind: 'table', solids })
  g.userData.info = { width, depth, topY, underApronY, surfaceId: surf.id }
  return g
}

function buildStudyChair(parent, { name = 'Chair', x = 0, y = 0, z = 0, yaw = 0, seatY = 0.45 } = {}) {
  const g = makeGroup(parent, name, x, y, z, yaw)
  const boardY = seatY - 0.05
  addBoxOn(g, 0, boardY, 0, 0.42, 0.05, 0.4, `${name}.seat`)
  const solids = [solidSpan('seat', -0.21, 0.21, boardY, seatY, -0.2, 0.2)]
  for (const sx of [-1, 1]) {
    addCylOn(g, sx * 0.17, 0, 0.16, 0.017, boardY, 10, 0.017, `${name}.legFront`)
    addCylOn(g, sx * 0.17, 0, -0.17, 0.017, 0.9, 10, 0.017, `${name}.legBack`)
    solids.push(
      solidBox('legFront', sx * 0.17, boardY / 2, 0.16, 0.04, boardY, 0.04),
      solidBox('legBack', sx * 0.17, boardY / 2, -0.17, 0.04, boardY, 0.04),
    )
  }
  addBoxOn(g, 0, seatY, -0.17, 0.36, 0.45, 0.025, `${name}.back`)
  solids.push(solidSpan('back', -0.19, 0.19, seatY, 0.9, -0.19, -0.15))
  tagFurniture(g, { id: name, kind: 'chair', seatY, solids })
  g.userData.info = { seatY }
  return g
}

function pairChairToDesk(chair, desk) {
  const tag = desk.userData.nx.surfaces[0]
  const clear = tag.underApronY - chair.userData.info.seatY
  if (clear < 0.22 - 1e-9) throw new Error('pairChairToDesk: insufficient knee clearance')
  chair.userData.nx.furniture.pairedSurfaceId = tag.id
  return clear
}

function buildBookcase(parent, { name = 'Case', x = 0, y = 0, z = 0, yaw = 0, width = 1.0, height = 2.0, depth = 0.3, shelves = 5, wallBacked = null } = {}) {
  const g = makeGroup(parent, name, x, y, z, yaw)
  const side = 0.03, board = 0.025, plinth = 0.08, backZ = -depth / 2 + 0.012
  for (const sx of [-1, 1]) addBoxOn(g, sx * (width / 2 - side / 2), 0, 0, side, height, depth, `${name}.side`)
  addBoxOn(g, 0, 0, -depth / 2 + 0.006, width - 2 * side, height, 0.012, `${name}.back`)
  addBoxOn(g, 0, height - board, 0, width, board, depth, `${name}.topBoard`)
  const solids = [
    solidSpan('sideLeft', -width / 2, -width / 2 + side, 0, height, -depth / 2, depth / 2),
    solidSpan('sideRight', width / 2 - side, width / 2, 0, height, -depth / 2, depth / 2),
    solidSpan('back', -width / 2, width / 2, 0, height, -depth / 2, backZ),
  ]
  const pitch = (height - board - plinth - board) / shelves
  for (let i = 0; i < shelves; i++) {
    const top = plinth + board + i * pitch
    addBoxOn(g, 0, top - board, 0, width - 2 * side, board, depth, `${name}.shelf.${i}`)
    solids.push(solidSpan(`shelf.${i}`, -width / 2 + side, width / 2 - side, top - board, top, -depth / 2, depth / 2))
    tagSurface(g, {
      id: `${name}.shelf.${i}`,
      type: 'shelf',
      topY: top,
      rect: { minX: -width / 2 + side, maxX: width / 2 - side, minZ: backZ, maxZ: depth / 2 },
      edges: { maxZ: 'free', minZ: 'wall_backed', minX: 'bounded', maxX: 'bounded' },
    })
  }
  tagFurniture(g, { id: name, kind: 'bookcase', cabinetry: true, solids, wallBacked })
  return g
}

function buildVitrineCase(parent, { name = 'Vitrine', x = 0, y = 0, z = 0, width = 0.9, depth = 0.5, deckY = 0.9, hood = 0.5 } = {}) {
  const g = makeGroup(parent, name, x, y, z)
  addBoxOn(g, 0, 0, 0, width, deckY, depth, `${name}.cabinet`)
  const ix = width / 2 - 0.035, iz = depth / 2 - 0.035
  addBoxOn(g, 0, deckY, 0, 2 * ix, hood, 2 * iz, `${name}.hood`, MAT_GLASS)
  const surf = tagSurface(g, {
    id: `${name}.deck`,
    type: 'pedestal',
    topY: deckY,
    rect: { minX: -ix + 0.01, maxX: ix - 0.01, minZ: -iz + 0.01, maxZ: iz - 0.01 },
    edges: { maxZ: 'bounded', minZ: 'bounded', minX: 'bounded', maxX: 'bounded' },
  })
  tagFurniture(g, {
    id: name,
    kind: 'vitrine',
    cabinetry: true,
    solids: [
      solidSpan('cabinet', -width / 2, width / 2, 0, deckY, -depth / 2, depth / 2),
      solidSpan('hood', -ix - 0.006, ix + 0.006, deckY, deckY + hood + 0.006, -iz - 0.006, iz + 0.006),
    ],
  })
  g.userData.info = { surfaceId: surf.id }
  return g
}

function buildDrawerCabinet(parent, { name = 'Cabinet', x = 0, y = 0, z = 0, width = 0.9, depth = 0.48, topY = 0.85 } = {}) {
  const g = makeGroup(parent, name, x, y, z)
  addBoxOn(g, 0, 0, 0, width, topY, depth, `${name}.carcass`)
  tagSurface(g, {
    id: `${name}.top`,
    type: 'counter',
    topY,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
  })
  tagFurniture(g, {
    id: name,
    kind: 'cabinet',
    cabinetry: true,
    solids: [solidSpan('carcass', -width / 2, width / 2, 0, topY, -depth / 2, depth / 2 + 0.03)],
  })
  return g
}

function buildHingedDoor(parent, { name = 'Door', x = 0, y = 0, z = 0, yaw = 0, leafWidth = 0.86, leafHeight = 2.04, maxAngleDeg = 96 } = {}) {
  const g = makeGroup(parent, name, x, y, z, yaw)
  const jamb = 0.07, frameD = 0.12, max = maxAngleDeg * DEG
  for (const sx of [-1, 1]) addBoxOn(g, sx * (leafWidth / 2 + jamb / 2), 0, 0, jamb, leafHeight + 0.01, frameD, `${name}.jamb`)
  addBoxOn(g, 0, leafHeight + 0.01, 0, leafWidth + 2 * jamb, 0.08, frameD, `${name}.header`)
  addBoxOn(g, 0, 0.006, 0, leafWidth - 0.008, leafHeight - 0.006, 0.04, `${name}.leaf`)
  tagDoorSwing(g, { id: `${name}.swing`, hinge: [-leafWidth / 2, 0], radius: leafWidth, fromAngle: 0, toAngle: max })
  tagFurniture(g, {
    id: name,
    kind: 'door',
    corridorExempt: true,
    solids: [
      solidSpan('jambLeft', -leafWidth / 2 - jamb, -leafWidth / 2, 0, leafHeight, -frameD / 2, frameD / 2),
      solidSpan('jambRight', leafWidth / 2, leafWidth / 2 + jamb, 0, leafHeight, -frameD / 2, frameD / 2),
    ],
  })
  return g
}

function buildBankerLamp({ name = 'Lamp' } = {}) {
  const g = makeGroup(null, name)
  addLathe(g, [[0, 0], [0.085, 0], [0.088, 0.008], [0.03, 0.03], [0, 0.04]], 0, 0, 0, 20, `${name}.base`)
  addCylOn(g, 0, 0.035, -0.03, 0.008, 0.27, 10, 0.008, `${name}.stem`)
  addEgg(g, 0, 0.31, 0.005, 0.14, 0.05, 0.068, 14, `${name}.shade`)
  tagProp(g, { id: name, key: true })
  return g
}

function buildManuscriptFolio({ name = 'Folio' } = {}) {
  const g = makeGroup(null, name)
  addBoxOn(g, 0, 0, 0, 0.46, 0.014, 0.32, `${name}.body`)
  tagProp(g, { id: name, key: true })
  return g
}

function buildFountainPen({ name = 'Pen' } = {}) {
  const g = makeGroup(null, name)
  const bar = addCylOn(g, 0, 0, 0, 0.006, 0.138, 10, 0.006, `${name}.barrel`)
  bar.position.set(0, 0.006, 0)
  bar.rotation.z = -PI / 2
  tagProp(g, { id: name })
  return g
}

function buildCoffeeCupAndSaucer({ name = 'Saucer' } = {}) {
  const g = makeGroup(null, name)
  const well = 0.006
  addLathe(g, [[0, 0], [0.04, 0], [0.075, 0.012], [0.076, 0.016], [0.04, well], [0, well]], 0, 0, 0, 20, `${name}.saucer`)
  const cupName = `${name}.cup`
  const cup = makeGroup(g, cupName, 0, well, 0)
  addCylOn(cup, 0, 0, 0, 0.023, 0.064, 16, 0.04, `${cupName}.body`)
  tagProp(cup, { id: cupName, key: true, stackParentId: name, stackKind: 'nested' })
  tagProp(g, { id: name, stackTop: { y: well, radius: 0.035, kind: 'nested' } })
  g.userData.anchors = { cup }
  return g
}

function buildBookStack({ name = 'Books', count = 3 } = {}) {
  const g = makeGroup(null, name)
  const sizes = [[0.24, 0.036, 0.17], [0.21, 0.03, 0.15], [0.18, 0.026, 0.125]]
  const yaws = [0, 0.122, -0.105]
  const shifts = [[0, 0], [0.008, -0.006], [-0.006, 0.008]]
  const rect = (w, d) => ({ minX: -w / 2, maxX: w / 2, minZ: -d / 2, maxZ: d / 2 })
  let y = sizes[0][1]
  let below = name
  for (let i = 1; i < Math.min(count, sizes.length); i++) {
    const [w, t, d] = sizes[i]
    const id = `${name}.book.${i}`
    const b = makeGroup(g, id, shifts[i][0], y, shifts[i][1], yaws[i])
    addBoxOn(b, 0, 0, 0, w, t, d, `${id}.body`)
    tagProp(b, { id, stackParentId: below, stackKind: 'book', stackTop: { y: t, rect: rect(w, d), kind: 'book' } })
    below = id
    y += t
  }
  addBoxOn(g, 0, 0, 0, sizes[0][0], sizes[0][1], sizes[0][2], `${name}.body`)
  tagProp(g, { id: name, stackTop: { y: sizes[0][1], rect: rect(sizes[0][0], sizes[0][2]), kind: 'book' } })
  return g
}

function buildBookRow({ name = 'Row', count = 6, shelfRow = null } = {}) {
  const g = makeGroup(null, name)
  const width = count * 0.032
  addBoxOn(g, 0, 0, 0, width, 0.23, 0.175, `${name}.volumes`)
  tagProp(g, { id: name, shelfRow })
  g.userData.info = { width }
  return g
}

function buildClayTablet({ name = 'Tablet' } = {}) {
  const g = makeGroup(null, name)
  addBoxOn(g, 0, 0, 0, 0.13, 0.022, 0.095, `${name}.slab`)
  tagProp(g, { id: name })
  return g
}

function buildPocketWatch({ name = 'Watch' } = {}) {
  const g = makeGroup(null, name)
  addCylOn(g, 0, 0, 0, 0.026, 0.013, 18, 0.026, `${name}.case`)
  tagProp(g, { id: name })
  return g
}

function buildTallowCandle({ name = 'Candle' } = {}) {
  const g = makeGroup(null, name)
  addCylOn(g, 0, 0, 0, 0.062, 0.016, 18, 0.062, `${name}.stick`)
  addCylOn(g, 0, 0.016, 0, 0.0125, 0.14, 12, 0.0125, `${name}.wax`)
  tagProp(g, { id: name })
  return g
}

function buildTypewriter({ name = 'Typewriter' } = {}) {
  const g = makeGroup(null, name)
  addBoxOn(g, 0, 0, 0, 0.32, 0.13, 0.3, `${name}.body`)
  addBoxOn(g, 0, 0.13, -0.09, 0.31, 0.18, 0.05, `${name}.carriage`)
  tagProp(g, { id: name, key: true, instrument: true })
  return g
}

function buildGimbal({ name = 'Gimbal' } = {}) {
  const g = makeGroup(null, name)
  addCylOn(g, 0, 0, 0, 0.09, 0.03, 18, 0.06, `${name}.base`)
  const core = makeGroup(g, `${name}.core`, 0, 0.19, 0)
  addEgg(core, 0, 0, 0, 0.035, 0.035, 0.035, 12, `${name}.sphere`)
  tagProp(g, { id: name, key: true, instrument: true })
  g.userData.anchors = { core }
  return g
}

function buildScales({ name = 'Scales' } = {}) {
  const g = makeGroup(null, name)
  addBoxOn(g, 0, 0, 0, 0.3, 0.03, 0.14, `${name}.base`)
  addCylOn(g, 0, 0.03, 0, 0.015, 0.37, 12, 0.01, `${name}.column`)
  addBoxOn(g, 0, 0.39, 0, 0.44, 0.012, 0.012, `${name}.beam`)
  tagProp(g, { id: name, key: true, instrument: true })
  return g
}

function buildInstrumentBox(name, w, h, d, key = true) {
  const g = makeGroup(null, name)
  addBoxOn(g, 0, 0, 0, w, h, d, `${name}.body`)
  tagProp(g, { id: name, key, instrument: true })
  return g
}

// ── Worker-Importable Audit Harness (Used by Real `worker_threads` Tests!) ──

export function createAuditHarness(opts = {}) {
  const root = new THREE.Group()
  const box = [-1.5, 0, -1.0, 1.5, 1.3, 1.2]
  const floor = makeGroup(root, 'Floor')
  addBoxOn(floor, (box[0] + box[3]) / 2, -0.05, (box[2] + box[5]) / 2, box[3] - box[0], 0.05, box[5] - box[2], 'Floor.slab')
  tagSurface(floor, { id: 'Floor', type: 'floor', topY: 0, rect: { minX: box[0], maxX: box[3], minZ: box[2], maxZ: box[5] } })

  const desk = buildExecutiveDesk(root, { name: 'Desk' })
  const lamp = placePropSafely(buildBankerLamp({ name: 'Lamp' }), desk, { u: 0.25, v: 0.4 })
  const lampBaseX = lamp.position.x
  const lampBaseY = lamp.position.y
  const lampBaseZ = lamp.position.z

  // Synthetic articulated figure state for motion + biomechanical audits
  const figObj = makeGroup(root, 'Walker', 0, 0, 0, 0)
  figObj.userData.isHumanFigure = true
  figObj.userData.figureMetrics = { s: 1.0 }
  const figure = {
    name: 'Walker',
    pose: { root: { yaw: 0 } },
    state: {
      feet: [
        { planted: true, contact: new THREE.Vector3(-0.1, 0, 0), residual: 0 },
        { planted: true, contact: new THREE.Vector3(0.1, 0, 0), residual: 0 },
      ],
      hands: [
        {
          shoulder: new THREE.Vector3(-0.2, 1.4, 0),
          elbow: new THREE.Vector3(-0.2, 1.1, 0),
          wrist: new THREE.Vector3(-0.2, 0.85, 0.1),
          grasp: new THREE.Vector3(-0.2, 0.85, 0.1),
          elbowFloor: 0.76,
          residual: 0,
        },
        {
          shoulder: new THREE.Vector3(0.2, 1.4, 0),
          elbow: new THREE.Vector3(0.2, 1.1, 0),
          wrist: new THREE.Vector3(0.2, 0.85, 0.1),
          grasp: new THREE.Vector3(0.2, 0.85, 0.1),
          elbowFloor: 0.76,
          residual: 0,
        },
      ],
    },
  }

  // Optional stateful drift bug for negative seek-parity control
  let statefulCounter = 0

  function evaluate(frame) {
    const t = frame / 60
    // Pure forward walk along +Z (facing +Z, yaw = 0) unless crabWalk defect requested
    if (opts.injectCrabWalk) {
      // Moves laterally along +X while facing +Z (90 deg heading error)
      figObj.position.set(t * 0.6, 0, 0)
      figObj.rotation.y = 0
    } else {
      figObj.position.set(0, 0, t * 0.5)
      figObj.rotation.y = 0
    }

    // Optional boundary-frame resting skate defect (e.g. injected right at chunk boundary!)
    const skateFrame = opts.injectRestingSkateAtFrame ?? -1
    lamp.position.set(
      skateFrame >= 0 && frame >= skateFrame ? lampBaseX + 0.004 : lampBaseX,
      lampBaseY,
      lampBaseZ,
    )

    // Optional boundary-frame foot skate defect
    const footSkateAt = opts.injectFootSkateAtFrame ?? -1
    const footX = footSkateAt >= 0 && frame >= footSkateAt ? -0.1 + 0.005 : -0.1
    figure.state.feet[0].contact.set(footX, 0, 0)
    figure.state.feet[1].contact.set(0.1, 0, 0)

    // Smooth gentle arm motion (< 1 deg/frame)
    const swing = 0.25 * Math.sin(t * 1.2)
    figure.state.hands[0].elbow.set(-0.2, 1.1, swing * 0.15)
    figure.state.hands[0].wrist.set(-0.2, 0.85, 0.1 + swing * 0.3)

    if (opts.injectStatefulDrift) {
      statefulCounter++
      figObj.position.y = statefulCounter * 1e-4
    } else {
      figObj.position.y = 0
    }
    root.updateMatrixWorld(true)
  }

  function signature(frame) {
    evaluate(frame)
    return computeSceneSignature(root)
  }

  const camera = createStageCamera()
  const corners = []
  for (let i = 0; i < 8; i++) corners.push([i & 1 ? box[3] : box[0], i & 2 ? box[4] : box[1] - 0.05, i & 4 ? box[5] : box[2]])
  applyCamSpec(camera, fitCameraToBounds(corners, { azimuth: 45, elevation: 30 }))

  return { root, camera, figures: [figure], evaluate, signature }
}

// ── Reference 15-Axis SAT (For Exact Parity & Benchmark Comparison) ─────────

const dot3Ref = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
const cross3Ref = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
]

function satOBBReference(a, b) {
  const d = [b.c[0] - a.c[0], b.c[1] - a.c[1], b.c[2] - a.c[2]]
  const axes = [...a.u, ...b.u]
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) axes.push(cross3Ref(a.u[i], b.u[j]))
  let depth = Infinity
  for (const ax of axes) {
    const len = Math.hypot(ax[0], ax[1], ax[2])
    if (len < 1e-9) continue
    const n = [ax[0] / len, ax[1] / len, ax[2] / len]
    const ra =
      a.h[0] * Math.abs(dot3Ref(a.u[0], n)) +
      a.h[1] * Math.abs(dot3Ref(a.u[1], n)) +
      a.h[2] * Math.abs(dot3Ref(a.u[2], n))
    const rb =
      b.h[0] * Math.abs(dot3Ref(b.u[0], n)) +
      b.h[1] * Math.abs(dot3Ref(b.u[1], n)) +
      b.h[2] * Math.abs(dot3Ref(b.u[2], n))
    const overlap = ra + rb - Math.abs(dot3Ref(d, n))
    if (overlap < depth) depth = overlap
    if (overlap < 0) return overlap
  }
  return depth
}

// ── Main Test Runner ────────────────────────────────────────────────────────

async function runAllTests() {
  const CONDITIONS = [
    { name: 's=1.00', scale: 1, yaw: 0, offset: [0, 0, 0] },
    { name: 's=0.59', scale: 0.59, yaw: 0, offset: [3.1, 0.4, -2.2] },
    { name: 'yaw=37', scale: 1, yaw: 37, offset: [-1.7, 0, 2.6] },
  ]

  function makeStage(condition, box = [-3.5, 0, -3, 3.5, 2, 3]) {
    const root = new THREE.Group()
    const stage = new THREE.Group()
    root.add(stage)
    stage.position.set(...condition.offset)
    stage.scale.setScalar(condition.scale)
    stage.rotation.y = condition.yaw * DEG
    const floor = makeGroup(stage, 'Floor')
    const [x0, , z0, x1, , z1] = box
    addBoxOn(floor, (x0 + x1) / 2, -0.05, (z0 + z1) / 2, x1 - x0, 0.05, z1 - z0, 'Floor.slab')
    tagSurface(floor, { id: 'Floor', type: 'floor', topY: 0, rect: { minX: x0, maxX: x1, minZ: z0, maxZ: z1 } })
    return { root, stage, floor }
  }

  function stageCamera(stage, condition, box, fit = {}, azimuth = 45, elevation = 30) {
    const corners = []
    for (let i = 0; i < 8; i++) {
      corners.push([i & 1 ? box[3] : box[0], i & 2 ? box[4] : box[1] - 0.05, i & 4 ? box[5] : box[2]])
    }
    const local = fitCameraToBounds(corners, { azimuth, elevation, ...fit })
    stage.updateMatrixWorld(true)
    const target = new THREE.Vector3(...local.target).applyMatrix4(stage.matrixWorld)
    const camera = createStageCamera()
    applyCamSpec(camera, {
      ...local,
      target: target.toArray(),
      azimuth: azimuth + condition.yaw,
      halfHeight: local.halfHeight * condition.scale,
    })
    return camera
  }

  function study(stage, parts = {}) {
    const desk = buildExecutiveDesk(stage, { name: 'Desk' })
    const chair = buildStudyChair(stage, { name: 'Chair', z: 0.62, yaw: PI, seatY: parts.seatY ?? 0.45 })
    if (parts.seatY) chair.userData.nx.furniture.pairedSurfaceId = 'Desk.top'
    else pairChairToDesk(chair, desk)
    const out = { desk, chair }
    const put = (key, make, opts, placement) => {
      if (parts[key] !== false) out[key] = placePropSafely(make(opts), desk, placement)
    }
    put('lamp', buildBankerLamp, { name: 'Lamp' }, { u: 0.18, v: 0.3 })
    put('folio', buildManuscriptFolio, { name: 'Folio' }, { u: 0.47, v: 0.68 })
    put('cup', buildCoffeeCupAndSaucer, { name: 'Saucer' }, { u: 0.86, v: 0.7 })
    put('books', buildBookStack, { name: 'Books' }, { u: 0.82, v: 0.24, yaw: 0.3 })
    return out
  }

  const STUDY_BOX = [-1.15, 0, -0.75, 1.15, 1.2, 1.05]

  const SCENARIOS = [
    { name: 'P1 study desk baseline', expect: null, box: STUDY_BOX, build: ({ stage }) => { study(stage) } },
    {
      name: 'P2 declared stacks and paired writing set',
      expect: null,
      box: STUDY_BOX,
      build: ({ stage }) => {
        const { desk, folio } = study(stage, { lamp: false })
        const pen = placePropSafely(buildFountainPen({ name: 'Pen' }), desk, {
          x: folio.position.x + 0.23 + 0.022 + 0.0062,
          z: folio.position.z,
          yaw: PI / 2,
        })
        pen.userData.nx.prop.pairedGroup = folio.userData.nx.prop.pairedGroup = 'writing'
        placePropSafely(buildClayTablet({ name: 'Tablet' }), desk, { u: 0.14, v: 0.66, yaw: 0.2 })
        placePropSafely(buildPocketWatch({ name: 'Watch' }), desk, { u: 0.3, v: 0.24 })
        placePropSafely(buildTallowCandle({ name: 'Candle' }), desk, { u: 0.52, v: 0.2 })
      },
    },
    {
      name: 'P3 seminar room: wall-backed case, corridor, door',
      expect: null,
      box: [-2.7, 0, -2.1, 2.5, 2.1, 2.2],
      build: ({ stage, floor }) => {
        tagWall(floor, { id: 'BackWall', point: [0, 0, -2], normal: [0, 0, 1] })
        const bookcase = buildBookcase(stage, { name: 'Case', x: -1.2, z: -1.84, wallBacked: { wallId: 'BackWall' } })
        const rowA = placePropSafely(buildBookRow({ name: 'RowA', count: 6, shelfRow: 'case.2' }), bookcase, {
          surfaceId: 'Case.shelf.2',
          u: 0.3,
          v: 0.4,
        })
        const rowB = buildBookRow({ name: 'RowB', count: 5, shelfRow: 'case.2' })
        placePropSafely(rowB, bookcase, {
          surfaceId: 'Case.shelf.2',
          x: rowA.position.x + rowA.userData.info.width / 2 + rowB.userData.info.width / 2 + 0.005,
          z: rowA.position.z,
        })
        const table = buildSeminarTable(stage, { name: 'Table', z: 0.1 })
        pairChairToDesk(buildStudyChair(stage, { name: 'ChairNear', x: -0.5, z: 0.1 + 0.5 + 0.24, yaw: PI }), table)
        pairChairToDesk(buildStudyChair(stage, { name: 'ChairFar', x: 0.5, z: 0.1 - 0.5 - 0.24 }), table)
        const gimbal = placePropSafely(buildGimbal({ name: 'Gimbal' }), table, { u: 0.3, v: 0.5 })
        placePropSafely(buildScales({ name: 'Scales' }), table, { u: 0.72, v: 0.5 })
        tagFocalTarget(gimbal.userData.anchors.core, { id: 'GimbalCore', radius: 0.03 })
        buildHingedDoor(stage, { name: 'Door', x: -2.9, z: 1.4, yaw: PI / 2 })
        tagWalkCorridor(floor, { id: 'Aisle', path: [[-2.9, 1.4], [-2.2, 1.75], [0, 1.9], [2.6, 1.9]] })
      },
    },
    {
      name: 'N1 lamp perched on the free back edge',
      expect: ['EDGE_PERCHED'],
      allow: ['COM_UNSTABLE', 'OVERHANG_BREACH'],
      box: STUDY_BOX,
      build: ({ stage }) => {
        const { lamp } = study(stage)
        lamp.position.z = -0.4 + 0.03 + 0.088
      },
    },
    {
      name: 'N2 tablet hugging an open corner',
      expect: ['CORNER_EXCLUDED', 'CORNER_CHAMFER_BREACH'],
      allow: ['COM_UNSTABLE'],
      box: STUDY_BOX,
      build: ({ stage }) => {
        const { desk } = study(stage, { books: false })
        const tablet = placePropSafely(buildClayTablet({ name: 'Tablet' }), desk, { u: 0.5, v: 0.3 })
        tablet.position.set(0.8 - 0.09 - 0.065, tablet.position.y, -0.4 + 0.09 + 0.0475)
      },
    },
    {
      name: 'N3 saucer pushed into the book stack',
      expect: ['PROP_INTERSECTION', 'UNDECLARED_PROP_OVERLAP'],
      allow: ['PROP_CROWDING_3D'],
      box: STUDY_BOX,
      build: ({ stage }) => {
        const { cup, books } = study(stage)
        cup.position.set(books.position.x - 0.11, cup.position.y, books.position.z + 0.05)
      },
    },
    {
      name: 'N4 lamp floating 5 mm',
      expect: ['FLOATING_PROP'],
      box: STUDY_BOX,
      build: ({ stage }) => {
        const { lamp } = study(stage)
        lamp.position.y += 0.005
      },
    },
    {
      name: 'N5 raised seat crushes the knees',
      expect: ['CHAIR_KNEE_CRUSH'],
      box: STUDY_BOX,
      build: ({ stage }) => {
        study(stage, { seatY: 0.56 })
      },
    },
    {
      name: 'N6 typewriter masks the lamp in frame',
      expect: ['SILHOUETTE_CLUTTER_2D'],
      box: STUDY_BOX,
      build: ({ stage }) => {
        const { desk } = study(stage, { folio: false, cup: false, books: false, lamp: false })
        placePropSafely(buildBankerLamp({ name: 'Lamp' }), desk, { x: -0.25, z: -0.16 })
        placePropSafely(buildTypewriter({ name: 'Typewriter' }), desk, { x: 0.03, z: 0.12 })
      },
    },
  ]

  const bare = { lamp: false, folio: false, cup: false, books: false }
  const bareBut = (key) => ({ ...bare, [key]: true })
  const WIDE_BOX = [-2.7, 0, -2.1, 2.5, 2.1, 2.2]
  const DOOR_BOX = [-1.6, 0, -0.9, 1.6, 2.2, 1.9]

  const EXTENDED = [
    {
      expect: 'OVERHANG_BREACH',
      name: 'lamp shade over the free side edge',
      build: ({ stage }) => {
        const { lamp } = study(stage, bareBut('lamp'))
        lamp.position.set(-0.8 + 0.085 + 0.088, lamp.position.y, 0)
      },
    },
    {
      expect: 'CORNER_CHAMFER_BREACH',
      name: 'book cutting the corner chamfer',
      build: ({ stage }) => {
        const { desk } = study(stage, bare)
        const book = placePropSafely(buildBookStack({ name: 'Book', count: 1 }), desk, { u: 0.5, v: 0.5 })
        book.position.set(0.8 - 0.082 - 0.12, book.position.y, -0.4 + 0.116 + 0.085)
      },
    },
    {
      expect: 'COM_UNSTABLE',
      name: 'top-heavy candle near the back edge',
      build: ({ stage }) => {
        const { desk } = study(stage, bare)
        const candle = placePropSafely(buildTallowCandle({ name: 'Candle' }), desk, { u: 0.5, v: 0.5 })
        candle.userData.nx.prop.com = [0, -0.05]
        candle.position.set(0, candle.position.y, -0.4 + 0.085 + 0.062)
      },
    },
    {
      expect: 'TABLETOP_OVERFILL',
      allow: ['SILHOUETTE_TANGENCY_2D', 'SILHOUETTE_CLUTTER_2D'],
      name: 'three instruments crowd a vitrine deck',
      build: ({ stage }) => {
        const vitrine = buildVitrineCase(stage, { name: 'Vitrine' })
        placePropSafely(buildInstrumentBox('Geneva', 0.36, 0.06, 0.24), vitrine, { x: -0.205, z: 0 })
        placePropSafely(buildInstrumentBox('Polygraph', 0.36, 0.18, 0.20), vitrine, { x: 0.21, z: -0.08 })
        placePropSafely(buildInstrumentBox('Fork', 0.18, 0.22, 0.07, false), vitrine, { x: 0.21, z: 0.13 })
      },
    },
    {
      expect: 'PROP_CROWDING_3D',
      name: 'watch 20 mm from the tablet',
      build: ({ stage }) => {
        const { desk } = study(stage, bare)
        placePropSafely(buildClayTablet({ name: 'Tablet' }), desk, { x: 0, z: 0 })
        placePropSafely(buildPocketWatch({ name: 'Watch' }), desk, { x: 0.065 + 0.02 + 0.026, z: 0.03 })
      },
    },
    {
      expect: 'UNDECLARED_PROP_OVERLAP',
      allow: ['FLOATING_PROP'],
      name: 'watch laid on the folio without a stack',
      build: ({ stage }) => {
        const { desk, folio } = study(stage, bareBut('folio'))
        const watch = placePropSafely(buildPocketWatch({ name: 'Watch' }), desk, { u: 0.2, v: 0.3 })
        watch.position.set(folio.position.x - 0.1, folio.position.y + 0.014, folio.position.z + 0.02)
      },
    },
    {
      expect: 'STACK_CONTACT_GAP',
      name: 'cup hovering 4 mm over its saucer',
      build: ({ stage }) => {
        const { cup } = study(stage, bareBut('cup'))
        cup.userData.anchors.cup.position.y += 0.004
      },
    },
    {
      expect: 'STACK_CANTILEVER',
      name: 'book pushed off the stack',
      build: ({ stage }) => {
        const { books } = study(stage, bareBut('books'))
        books.getObjectByName('Books.book.1').position.x += 0.1
      },
    },
    {
      expect: 'COPLANAR_ZFIGHT',
      name: 'stacked book flush with the one below',
      build: ({ stage }) => {
        const { books } = study(stage, bareBut('books'))
        const upper = books.getObjectByName('Books.book.1')
        upper.rotation.y = 0
        upper.position.x = -0.015
        upper.position.z = 0
      },
    },
    {
      expect: 'SINKING_PROP',
      name: 'lamp sunk 5 mm into the desk',
      build: ({ stage }) => {
        const { lamp } = study(stage, bareBut('lamp'))
        lamp.position.y -= 0.005
      },
    },
    {
      expect: 'UNSUPPORTED_LEVITATION',
      name: 'lamp hanging 0.4 m in the air',
      build: ({ stage }) => {
        const { lamp } = study(stage, bareBut('lamp'))
        lamp.position.y += 0.4
      },
    },
    {
      expect: 'RESTING_SKATE',
      name: 'lamp creeping 2 mm between frames',
      build: ({ stage, root }) => {
        const { lamp } = study(stage, bareBut('lamp'))
        const previous = snapshotResting(root)
        lamp.position.x += 0.002
        return { scene: { previous } }
      },
    },
    {
      expect: 'FURNITURE_OVERLAP',
      name: 'cabinet pushed 30 mm into the desk',
      box: [-1.15, 0, -0.75, 1.75, 1.2, 1.05],
      build: ({ stage }) => {
        study(stage, bare)
        buildDrawerCabinet(stage, { name: 'Cabinet', x: 0.8 + 0.45 - 0.03, z: 0 })
      },
    },
    {
      expect: 'WALL_CLIP_OR_GAP',
      name: 'bookcase standing 100 mm off its wall',
      box: WIDE_BOX,
      build: ({ stage, floor }) => {
        tagWall(floor, { id: 'BackWall', point: [0, 0, -2], normal: [0, 0, 1] })
        buildBookcase(stage, { name: 'Case', x: -1.2, z: -2 + 0.15 + 0.1, wallBacked: { wallId: 'BackWall' } })
      },
    },
    {
      expect: 'CHAIR_LEG_CLIP',
      name: 'chair legs driven into a desk pedestal',
      build: ({ stage }) => {
        const { chair } = study(stage, bare)
        chair.position.set(0.5, 0, 0.45)
      },
    },
    {
      expect: 'CORRIDOR_PINCH',
      name: 'walk line squeezed past the desk',
      build: ({ stage, floor }) => {
        study(stage, bare)
        tagWalkCorridor(floor, { id: 'Tight', path: [[-1.1, 0.75], [1.1, 0.75]] })
      },
    },
    {
      expect: 'DOOR_SWING_BLOCKED',
      name: 'cabinet inside the door swing',
      box: DOOR_BOX,
      build: ({ stage }) => {
        buildHingedDoor(stage, { name: 'Door', x: -0.4, z: 0.75 })
        buildDrawerCabinet(stage, { name: 'Cabinet', x: -0.3, z: 1.2 })
      },
    },
    {
      expect: 'SILHOUETTE_TANGENCY_2D',
      name: 'two heads 25 px apart in frame',
      build: ({ stage }) => {
        tagHead(makeGroup(stage, 'HeadA', 0, 1.0, 0), { id: 'HeadA' })
        tagHead(makeGroup(stage, 'HeadB', 0.22, 1.0, -0.22), { id: 'HeadB' })
      },
    },
    {
      expect: 'FOCAL_OCCLUDED',
      name: 'focal point hidden behind the typewriter',
      build: ({ stage }) => {
        const { desk } = study(stage, bare)
        placePropSafely(buildTypewriter({ name: 'Typewriter' }), desk, { x: 0.1, z: 0.1 })
        tagFocalTarget(makeGroup(desk, 'Hidden', -0.12, 0.76 + 0.03, -0.12), { id: 'Hidden', radius: 0.02 })
      },
    },
    {
      expect: 'CC_SAFE_ZONE_BREACH',
      name: 'framing that runs into the caption band',
      fit: { bottom: 0.97 },
      build: ({ stage }) => {
        study(stage)
      },
    },
    {
      expect: 'FRAME_MARGIN_BREACH',
      name: 'focal target outside the safe frame',
      build: ({ stage }) => {
        study(stage, bare)
        tagFocalTarget(makeGroup(stage, 'Far', 3.4, 0.5, -2.4), { id: 'Far' })
      },
    },
  ]

  let failures = 0
  let runs = 0
  let slowest = 0
  const check = (ok, label, detail = '') => {
    if (!ok) {
      failures++
      console.log('  FAIL ' + label + (detail ? ' :: ' + detail : ''))
    }
    return ok
  }

  function runScenario(condition, scenario) {
    const box = scenario.box || STUDY_BOX
    const ctx = makeStage(condition, box)
    const extra = scenario.build(ctx) || {}
    const camera = stageCamera(ctx.stage, condition, box, scenario.fit)
    const scene = auditSceneSpatial(ctx.root, extra.scene)
    const frame = auditFrameSpatial(ctx.root, camera, { width: 1920, height: 1080 })
    const ms = scene.stats.ms + frame.stats.ms
    const all = [...scene.violations, ...frame.violations]
    const seen = [...new Set(all.map((v) => v.code))]
    const expect = scenario.expect ? [].concat(scenario.expect) : null
    slowest = Math.max(slowest, ms)
    runs++
    let ok = expect
      ? expect.some((code) => seen.includes(code)) &&
        seen.every((code) => expect.includes(code) || (scenario.allow || []).includes(code))
      : seen.length === 0
    ok = ok && all.every((v) => v.suggestedFix && v.message) && ms < 1500
    console.log(`${ok ? 'pass' : 'FAIL'}  [${condition.name}] ${scenario.name.padEnd(54)} ${seen.join(', ') || 'clean'}  (${ms.toFixed(1)} ms)`)
    if (!ok) {
      failures++
      for (const v of all.slice(0, 8)) console.log('        ' + v.code + ' :: ' + v.message)
    }
    return seen
  }

  // ── Section 1 & 2: 3-Condition x 9 Core + 21 Extended (All 27 Codes) ──────
  console.log(`=== 1. Spatial Audit: ${CONDITIONS.length} conditions x ${SCENARIOS.length} core scenarios, ${VIOLATION_CODES.length} codes ===`)
  const fired = new Set()
  for (const condition of CONDITIONS) {
    for (const scenario of SCENARIOS) {
      for (const code of runScenario(condition, scenario)) fired.add(code)
    }
  }
  const coreRuns = runs
  console.log(`\n=== 2. Extended Negative Controls: ${EXTENDED.length} codes x ${CONDITIONS.length} conditions ===`)
  for (const condition of CONDITIONS) {
    for (const scenario of EXTENDED) {
      for (const code of runScenario(condition, { ...scenario, name: `${scenario.expect}: ${scenario.name}` })) fired.add(code)
    }
  }

  // ── Section 3: placePropSafely Verification ───────────────────────────────
  console.log('\n=== 3. placePropSafely & Coverage Checks ===')
  {
    const { stage } = makeStage(CONDITIONS[0])
    const desk = buildExecutiveDesk(stage, { name: 'Desk' })
    const lamp = placePropSafely(buildBankerLamp({ name: 'CornerLamp' }), desk, { u: 0.0, v: 0.0 })
    check(lamp.userData.placement.clamped, 'placePropSafely clamps a corner request')
    const base = 0.088
    const x = lamp.position.x
    const z = lamp.position.z
    check(x - base + 0.8 >= LIMITS.edgeFreeBase && z - base + 0.4 >= LIMITS.edgeFreeBase, 'clamped lamp keeps free-edge inset', `x=${x.toFixed(3)} z=${z.toFixed(3)}`)
    check(Math.hypot(x + 0.8, z + 0.4) - base >= LIMITS.cornerL2, 'clamped lamp keeps corner keep-out')
    let threw = false
    try {
      placePropSafely(buildBankerLamp({ name: 'StrictLamp' }), desk, { u: 0.02, v: 0.03, strict: true })
    } catch {
      threw = true
    }
    check(threw, 'placePropSafely strict mode throws near a corner')
    let fits = true
    try {
      placePropSafely(buildBankerLamp({ name: 'CentreLamp' }), desk, { u: 0.5, v: 0.5, strict: true })
    } catch {
      fits = false
    }
    check(fits, 'placePropSafely strict mode accepts a centred request')
  }
  check(new Set(VIOLATION_CODES).size === 27, 'all 27 violation codes are distinct', String(VIOLATION_CODES.length))
  const silent = VIOLATION_CODES.filter((code) => !fired.has(code))
  check(silent.length === 0, 'all 27 violation codes fired in negative controls', silent.length ? `never fired: ${silent.join(' ')}` : `${fired.size}/27`)
  check(slowest < 1500, 'slowest single scenario audit under 1.5 s', `${slowest.toFixed(1)} ms`)

  const skipNested = new Set((process.env.NENGINE_SKIP_NESTED || '').split(',').map((s) => s.trim()).filter(Boolean))
  const skippedNested = []
  const runNested = async (file, exportName, ...args) => {
    if (skipNested.has('*') || skipNested.has(file)) {
      skippedNested.push(file)
      console.log(`skipped here, runs on its own: ${file}`)
      return
    }
    const mod = await import(`./${file}`)
    await mod[exportName](...args)
  }

  await runNested('test_edge_limits.mjs', 'runEdgeLimitTests', { standalone: false })

  // ── Section 4: Zero-Alloc `satOBBScalar` Parity & Benchmark ───────────────
  console.log('\n=== 4. Zero-Alloc satOBBScalar Exact Parity & Benchmark ===')
  {
    const rng = lcg(2026)
    const PAIRS = 2000
    const flatA = new Float64Array(PAIRS * OBB_STRIDE)
    const flatB = new Float64Array(PAIRS * OBB_STRIDE)
    const obbsA = new Array(PAIRS)
    const obbsB = new Array(PAIRS)
    const m = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const eul = new THREE.Euler()
    const pos = new THREE.Vector3()
    const scl = new THREE.Vector3()

    for (let i = 0; i < PAIRS; i++) {
      // Mix overlapping, grazing, separated, parallel-axis, scaled, and mirrored OBBs
      const parallel = i % 10 === 0
      const mirrored = i % 17 === 0 ? -1 : 1
      const sA = i % 3 === 0 ? 0.59 : 1.0
      const sB = i % 4 === 0 ? 1.35 : 1.0

      eul.set(parallel ? 0 : (rng() - 0.5) * TAU, parallel ? 0 : (rng() - 0.5) * TAU, parallel ? 0 : (rng() - 0.5) * TAU)
      q.setFromEuler(eul)
      pos.set((rng() - 0.5) * 1.2, (rng() - 0.5) * 1.2, (rng() - 0.5) * 1.2)
      scl.set(sA * mirrored, sA, sA)
      m.compose(pos, q, scl)
      const minA = [-0.2 - rng() * 0.4, -0.2 - rng() * 0.4, -0.2 - rng() * 0.4]
      const maxA = [0.2 + rng() * 0.4, 0.2 + rng() * 0.4, 0.2 + rng() * 0.4]
      packOBB(minA[0], minA[1], minA[2], maxA[0], maxA[1], maxA[2], m.elements, flatA, i * OBB_STRIDE)
      obbsA[i] = obbFromBox(minA, maxA, m.elements)

      eul.set(parallel ? 0 : (rng() - 0.5) * TAU, parallel ? 0 : (rng() - 0.5) * TAU, parallel ? 0 : (rng() - 0.5) * TAU)
      q.setFromEuler(eul)
      pos.set((rng() - 0.5) * 1.2, (rng() - 0.5) * 1.2, (rng() - 0.5) * 1.2)
      scl.set(sB, sB, sB)
      m.compose(pos, q, scl)
      const minB = [-0.2 - rng() * 0.4, -0.2 - rng() * 0.4, -0.2 - rng() * 0.4]
      const maxB = [0.2 + rng() * 0.4, 0.2 + rng() * 0.4, 0.2 + rng() * 0.4]
      packOBB(minB[0], minB[1], minB[2], maxB[0], maxB[1], maxB[2], m.elements, flatB, i * OBB_STRIDE)
      obbsB[i] = obbFromBox(minB, maxB, m.elements)
    }

    let maxErr = 0
    let signMismatches = 0
    const crossAxesHit = new Set()
    for (let i = 0; i < PAIRS; i++) {
      const ref = satOBBReference(obbsA[i], obbsB[i])
      const fast = satOBBScalar(flatA, i * OBB_STRIDE, flatB, i * OBB_STRIDE)
      const wrap = satOBB(obbsA[i], obbsB[i])
      const err = Math.max(Math.abs(ref - fast), Math.abs(ref - wrap))
      if (err > maxErr) maxErr = err
      if ((ref >= 0) !== (fast >= 0)) signMismatches++
    }
    // Explicitly verify all 9 cross-product axes (6..14) match reference SAT
    const rngCross = lcg(777)
    for (let i = 0; i < 3000; i++) {
      eul.set((rngCross() - 0.5) * TAU, (rngCross() - 0.5) * TAU, (rngCross() - 0.5) * TAU)
      q.setFromEuler(eul); pos.set(0, 0, 0); scl.set(1, 1, 1); m.compose(pos, q, scl)
      const oA = obbFromBox([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5], m.elements)
      eul.set((rngCross() - 0.5) * TAU, (rngCross() - 0.5) * TAU, (rngCross() - 0.5) * TAU)
      q.setFromEuler(eul); pos.set((rngCross() - 0.5) * 1.4, (rngCross() - 0.5) * 1.4, (rngCross() - 0.5) * 1.4); m.compose(pos, q, scl)
      const oB = obbFromBox([-0.5, -0.5, -0.5], [0.5, 0.5, 0.5], m.elements)
      const d = [oB.c[0] - oA.c[0], oB.c[1] - oA.c[1], oB.c[2] - oA.c[2]]
      const axes = [...oA.u, ...oB.u]
      for (let ai = 0; ai < 3; ai++) for (let bj = 0; bj < 3; bj++) axes.push(cross3Ref(oA.u[ai], oB.u[bj]))
      let bestDepth = Infinity, winAxis = -1
      for (let idx = 0; idx < axes.length; idx++) {
        const ax = axes[idx], len = Math.hypot(ax[0], ax[1], ax[2])
        if (len < 1e-9) continue
        const n = [ax[0] / len, ax[1] / len, ax[2] / len]
        const ra = oA.h[0] * Math.abs(dot3Ref(oA.u[0], n)) + oA.h[1] * Math.abs(dot3Ref(oA.u[1], n)) + oA.h[2] * Math.abs(dot3Ref(oA.u[2], n))
        const rb = oB.h[0] * Math.abs(dot3Ref(oB.u[0], n)) + oB.h[1] * Math.abs(dot3Ref(oB.u[1], n)) + oB.h[2] * Math.abs(dot3Ref(oB.u[2], n))
        const ov = ra + rb - Math.abs(dot3Ref(d, n))
        if (ov < bestDepth) { bestDepth = ov; winAxis = idx }
        if (ov < 0) { bestDepth = ov; winAxis = idx; break }
      }
      if (winAxis >= 6) {
        crossAxesHit.add(winAxis)
        const fast = satOBBScalar(oA.flat, 0, oB.flat, 0)
        const err = Math.abs(bestDepth - fast)
        if (err > maxErr) maxErr = err
      }
    }
    check(
      maxErr < 1e-12 && signMismatches === 0 && crossAxesHit.size === 9,
      'satOBBScalar matches reference 15-axis SAT across 2,000 OBB pairs + all 9 cross-product axes (6..14)',
      `maxErr=${maxErr.toExponential(2)} signMismatches=${signMismatches} crossAxes=${crossAxesHit.size}/9`,
    )

    // Warm up TurboFan, then benchmark 200,000 OBB tests each
    const ITERS = 100
    for (let w = 0; w < 5; w++) {
      for (let i = 0; i < PAIRS; i++) {
        satOBBReference(obbsA[i], obbsB[i])
        satOBBScalar(flatA, i * OBB_STRIDE, flatB, i * OBB_STRIDE)
      }
    }
    let sinkRef = 0
    const ref = measurePace(() => {
      sinkRef = 0
      for (let it = 0; it < ITERS; it++) {
        for (let i = 0; i < PAIRS; i++) sinkRef += satOBBReference(obbsA[i], obbsB[i])
      }
    })

    let sinkFast = 0
    let heapDelta = 0
    const fast = measurePace(() => {
      sinkFast = 0
      const heapBefore = process.memoryUsage().heapUsed
      for (let it = 0; it < ITERS; it++) {
        for (let i = 0; i < PAIRS; i++) sinkFast += satOBBScalar(flatA, i * OBB_STRIDE, flatB, i * OBB_STRIDE)
      }
      heapDelta = process.memoryUsage().heapUsed - heapBefore
    })
    const speedup = ref.pace / fast.pace

    console.log(
      `pass  satOBBScalar (${PAIRS * ITERS} tests): ${fast.ms.toFixed(2)} ms vs ref ${ref.ms.toFixed(2)} ms (${speedup.toFixed(2)}x faster, maxErr=${maxErr.toExponential(2)}, heapDelta=${heapDelta} B)`,
    )
    check(Math.abs(sinkRef - sinkFast) < 1e-6, 'benchmark cumulative SAT sum matches reference')
    check(speedup >= 2.0, 'satOBBScalar delivers >= 2x speedup over allocating reference SAT', `${speedup.toFixed(2)}x`)
  }

  // ── Section 5: SpatialHash2D Exact Parity + 2,000-Prop Stress Test ───────────
  console.log('\n=== 5. SpatialHash2D Broadphase Parity & 2,000-Prop Stress Test ===')
  {
    const rng = lcg(4242)
    const N = 400
    const boxes = new Float64Array(N * 4)
    const grid = new SpatialHash2D({ cellSize: 0.5, buckets: 2048 })
    for (let i = 0; i < N; i++) {
      const cx = (rng() - 0.5) * 16
      const cz = (rng() - 0.5) * 16
      const hw = 0.05 + rng() * 0.25
      const hd = 0.05 + rng() * 0.25
      boxes[i * 4] = cx - hw
      boxes[i * 4 + 1] = cz - hd
      boxes[i * 4 + 2] = cx + hw
      boxes[i * 4 + 3] = cz + hd
      grid.insert(i, cx - hw, cz - hd, cx + hw, cz + hd)
    }
    let missed = 0
    let bruteOverlaps = 0
    const found = new Set()
    for (let i = 0; i < N; i++) {
      found.clear()
      const ax0 = boxes[i * 4], az0 = boxes[i * 4 + 1], ax1 = boxes[i * 4 + 2], az1 = boxes[i * 4 + 3]
      grid.query(ax0, az0, ax1, az1, (j) => { if (j > i) found.add(j) })
      for (let j = i + 1; j < N; j++) {
        if (ax0 <= boxes[j * 4 + 2] && ax1 >= boxes[j * 4] && az0 <= boxes[j * 4 + 3] && az1 >= boxes[j * 4 + 1]) {
          bruteOverlaps++
          if (!found.has(j)) missed++
        }
      }
    }
    check(missed === 0 && bruteOverlaps > 0, 'SpatialHash2D finds 100% of overlapping pairs vs brute-force O(N^2)', `overlaps=${bruteOverlaps} missed=${missed}`)

    // 2,000-prop synthetic architectural stress test (40 long benches x 50 props each + 2 injected collisions)
    const stressRoot = new THREE.Group()
    const BENCH_COUNT = 40
    const PROPS_PER_BENCH = 50
    const totalProps = BENCH_COUNT * PROPS_PER_BENCH
    const propGeo = new THREE.BoxGeometry(0.08, 0.12, 0.08)

    let injectedCrowdA = null
    let injectedFloat = null
    for (let b = 0; b < BENCH_COUNT; b++) {
      const bx = (b % 8) * 12.0
      const bz = Math.floor(b / 8) * 2.5
      const bench = makeGroup(stressRoot, `Bench_${b}`, bx, 0, bz)
      const W = 10.6
      const D = 0.8
      const topY = 0.76
      addBoxOn(bench, 0, topY - 0.04, 0, W, 0.04, D, `Bench_${b}.top`)
      tagSurface(bench, {
        id: `Bench_${b}.top`,
        type: 'table',
        topY,
        rect: { minX: -W / 2, maxX: W / 2, minZ: -D / 2, maxZ: D / 2 },
        edges: { minZ: 'free', maxZ: 'free', minX: 'free', maxX: 'free' },
      })
      for (let k = 0; k < PROPS_PER_BENCH; k++) {
        const px = -W / 2 + 0.30 + k * 0.204 // 0.204 m pitch - 0.08 m width = 0.124 m clear gap (> 0.05 m)
        const p = makeGroup(bench, `P_${b}_${k}`, px, topY, 0)
        const mesh = new THREE.Mesh(propGeo, MAT_OPAQUE)
        mesh.position.y = 0.06
        p.add(mesh)
        tagProp(p, { id: `P_${b}_${k}`, restOn: `Bench_${b}.top` })
        if (b === 12 && k === 25) injectedCrowdA = p
        if (b === 27 && k === 10) injectedFloat = p
      }
    }

    // 1. Clean 2,000-prop run
    let cleanStress
    const clean = measurePace(() => { cleanStress = auditSceneSpatial(stressRoot) }, { runs: 3 })
    console.log(
      `pass  2,000-prop clean stress test: ${clean.pace.toFixed(1)} units of at most 200 (${clean.ms.toFixed(1)} ms, unit ${clean.unit.toFixed(2)} ms; props=${cleanStress.stats.props}, broadphasePairs=${cleanStress.stats.broadphasePairs}, violations=${cleanStress.violations.length})`,
    )
    check(cleanStress.ok, '2,000-prop clean stress scene passes with 0 violations', JSON.stringify(cleanStress.counts))
    check(clean.pace <= 200, '2,000-prop spatial audit keeps its pace', `${clean.pace.toFixed(1)} units`)

    // 2. Inject 1 intersection + 1 floating prop into 2,000-prop scene and verify exact detection
    injectedCrowdA.position.x += 0.16 // collides with P_12_26
    injectedFloat.position.y += 0.01 // floats 10 mm
    let defectStress
    const defect = measurePace(() => { defectStress = auditSceneSpatial(stressRoot) }, { runs: 3 })
    console.log(
      `pass  2,000-prop defect stress test: ${defect.pace.toFixed(1)} units of at most 200 (counts=${JSON.stringify(defectStress.counts)})`,
    )
    check(
      defectStress.counts.PROP_INTERSECTION === 1 && defectStress.counts.FLOATING_PROP === 1 && defectStress.violations.length === 2,
      '2,000-prop stress test isolates exact injected PROP_INTERSECTION + FLOATING_PROP',
      JSON.stringify(defectStress.counts),
    )
    check(defect.pace <= 200, '2,000-prop defect stress audit keeps its pace', `${defect.pace.toFixed(1)} units`)
  }

  // ── Section 6: Watertight Manifolds, Akenine-Möller Tri-AABB & BVH ────────
  console.log('\n=== 6. Manifolds, Akenine-Möller Tri-AABB & Flat BVH Raycast ===')
  {
    const root = new THREE.Group()
    const goodGeo = new THREE.BoxGeometry(0.4, 0.4, 0.4)
    check(signedVolume(goodGeo) > 0.06, 'signedVolume positive for outward BoxGeometry')
    flipWinding(goodGeo)
    check(signedVolume(goodGeo) < -0.06, 'flipWinding inverts signedVolume')
    ensureOutward(goodGeo)
    check(signedVolume(goodGeo) > 0.06, 'ensureOutward restores positive signedVolume')
    root.add(new THREE.Mesh(goodGeo, MAT_OPAQUE))
    check(auditManifolds(root).ok && auditTransforms(root).ok, 'auditManifolds + auditTransforms pass closed outward solid')

    // Negative open-plane mesh caught by auditManifolds
    const openMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), MAT_OPAQUE)
    openMesh.name = 'OpenSheet'
    root.add(openMesh)
    const openRep = auditManifolds(root)
    check(!openRep.ok && openRep.open.length === 1, 'auditManifolds catches open non-manifold sheet')
    openMesh.userData.nxOpen = 'sheet'
    check(auditManifolds(root).ok, 'auditManifolds skips declared userData.nxOpen sheet')

    // Akenine-Möller triBoxOverlap (piercing triangle with all vertices outside AABB + separated triangle)
    const pierceHit = triBoxOverlap(0, 0, 0, 0.1, 0.1, 0.1, -1, 0, 0, 1, 0.05, 0.05, 1, -0.05, -0.05)
    const missHit = triBoxOverlap(0, 0, 0, 0.1, 0.1, 0.1, 0.5, 0.5, 0.5, 1.0, 0.5, 0.5, 0.5, 1.0, 0.5)
    const arrHit = triangleAABBIntersect(new Float32Array([-1, 0, 0, 1, 0.05, 0.05, 1, -0.05, -0.05]), 0, [-0.1, -0.1, -0.1], [0.1, 0.1, 0.1])
    check(pierceHit && arrHit && !missHit, 'Akenine-Möller triBoxOverlap catches edge/face piercing and rejects misses')

    // An oriented surface can pierce a slab even when all vertices lie outside.
    const slab = new THREE.Box3(new THREE.Vector3(-.1, -.04, -.1), new THREE.Vector3(.1, .04, .1))
    for (const [scale, angle, indexed] of [[1, 0, true], [.6, .7, false], [1.2, -1.2, true]]) {
      const plane = new THREE.PlaneGeometry(1, 1)
      const mesh = indexed ? plane : plane.toNonIndexed()
      const probe = createTriangleBoxProbe(mesh)
      const transform = new THREE.Matrix4().makeRotationY(angle).scale(new THREE.Vector3(scale, scale, scale))
      check(probe(transform, slab.min, slab.max), 'transformed triangle crosses the box')
      transform.setPosition(0, .04 + .5 * scale, 0)
      check(!probe(transform, slab.min, slab.max, .001), 'allow surface contact with an inset')
      transform.setPosition(0, 0, 0)
      mesh.translate(0, 2, 0)
      check(!probe(transform, slab.min, slab.max), 'read current vertex positions on every query')
    }

    // Local-space flat BVH raycast exact parity vs brute-force Möller-Trumbore on sphere (384 tris)
    const sphereGeo = new THREE.SphereGeometry(0.5, 16, 12)
    const bvh = buildTriBVH(sphereGeo)
    const rng = lcg(999)
    let bvhMismatch = 0
    for (let r = 0; r < 200; r++) {
      const ox = (rng() - 0.5) * 1.4
      const oy = (rng() - 0.5) * 1.4
      const oz = 2.0
      const dx = (rng() - 0.5) * 0.2
      const dy = (rng() - 0.5) * 0.2
      const dz = -1.0
      const bvhT = raycastTriBVHAnyHit(bvh, ox, oy, oz, dx, dy, dz, 1e-4, 10)
      let bruteHit = false
      for (let i = 0; i < bvh.tris.length; i += 9) {
        const t = rayTriangle(ox, oy, oz, dx, dy, dz, bvh.tris, i)
        if (t > 1e-4 && t < 10) { bruteHit = true; break }
      }
      if ((bvhT > 0) !== bruteHit) bvhMismatch++
    }
    check(bvhMismatch === 0, 'Flat Float32Array BVH raycast matches Möller-Trumbore 100% across 200 rays')
    console.log('pass  Manifolds, Akenine-Möller triBoxOverlap & flat BVH raycast parity verified')
  }

  await runNested('test_physical_borders.mjs', 'runPhysicalBorderTests')

  // ── Section 7: Physics & Biomechanical Audits (Single-Threaded) ───────────
  console.log('\n=== 7. Physics, Biomechanics (no_crab_walk / no_floating_idle_hands) & Seek Parity ===')
  {
    // Motion probe: positive clean motion + negative violations (FOOT_SKATE, ARM_SPEED, ELBOW_BELOW_FLOOR, GRIP_SLIP)
    const harness = createAuditHarness()
    const cleanProbe = createMotionProbe(harness.figures)
    for (let f = 0; f < 20; f++) {
      harness.evaluate(f)
      cleanProbe.sample(f)
    }
    const cleanRep = cleanProbe.report()
    check(cleanRep.ok, 'createMotionProbe passes clean figure kinematics', JSON.stringify(cleanRep.violations))

    // Inject foot skate (5 mm > 2 mm), fast arm whip (> 4 deg/f), elbow below floor, grip slip (3 mm > 1.5 mm)
    const fig = harness.figures[0]
    const badProbe = createMotionProbe([fig])
    harness.evaluate(0)
    fig.state.hands[0].gripAnchor = new THREE.Vector3(-0.2, 0.85, 0.1)
    badProbe.sample(0)
    fig.state.feet[0].contact.x += 0.005 // 5 mm skate
    fig.state.hands[0].wrist.z += 0.15 // sharp arm whip (> 4 deg/f)
    fig.state.hands[0].elbow.y = 0.74 // 20 mm below 0.76 elbow floor
    fig.state.hands[0].grasp.x += 0.003 // 3 mm grip slip
    badProbe.sample(1)
    const badRep = badProbe.report()
    const badCodes = new Set(badRep.violations.map((v) => v.code))
    check(
      badCodes.has('FOOT_SKATE') &&
        badCodes.has('ARM_SPEED') &&
        badCodes.has('ELBOW_BELOW_FLOOR') &&
        badCodes.has('GRIP_SLIP'),
      'createMotionProbe catches FOOT_SKATE, ARM_SPEED, ELBOW_BELOW_FLOOR & GRIP_SLIP',
      [...badCodes].join(', '),
    )
    check(measureGripSlip(fig, 0, fig.state.hands[0].gripAnchor) > PHYSICS_LIMITS.gripSlip, 'measureGripSlip reports exact slip distance')

    // `no_crab_walk`: positive forward walk, positive <= 0.095*s sidestep, negative lateral crab, negative backward slide
    const forwardTrace = Array.from({ length: 60 }, (_, f) => ({ frame: f, x: 0, z: (f / 60) * 0.8, yaw: 0, s: 1 }))
    const tinySidestep = Array.from({ length: 12 }, (_, f) => ({ frame: f, x: (f / 11) * 0.08, z: 0, yaw: 0, s: 1 }))
    const lateralCrab = Array.from({ length: 60 }, (_, f) => ({ frame: f, x: (f / 60) * 0.5, z: 0, yaw: 0, s: 1 }))
    const backwardSlide = Array.from({ length: 60 }, (_, f) => ({ frame: f, x: 0, z: -(f / 60) * 0.5, yaw: 0, s: 1 }))
    check(auditNoCrabWalk(forwardTrace).ok, 'no_crab_walk passes forward walk')
    check(auditNoCrabWalk(tinySidestep).ok, 'no_crab_walk allows tiny <= 0.095*s sidestep')
    const crabRep = auditNoCrabWalk(lateralCrab)
    check(!crabRep.ok && crabRep.violations[0].kind === 'lateral_crab_walk', 'no_crab_walk catches lateral crab-walk')
    const backRep = auditNoCrabWalk(backwardSlide)
    check(!backRep.ok && backRep.violations[0].kind === 'backward_slide', 'no_crab_walk catches backward slide')

    // `no_floating_idle_hands`: positive grounded table rest, negative idle hover (>0.6s), negative prolonged gesture (>3.5s)
    const groundedHands = Array.from({ length: 90 }, (_, f) => ({ frame: f, px: 0, py: 0.78, pz: 0, handGap: 0.001, grounded: true }))
    const hoveringHands = Array.from({ length: 90 }, (_, f) => ({ frame: f, px: 0, py: 0.82, pz: 0, handGap: 0.036, grounded: false }))
    const wavingHands = Array.from({ length: 240 }, (_, f) => ({ frame: f, px: 0.1 * Math.sin(f * 0.25), py: 0.95, pz: 0, handGap: 0.18, grounded: false }))
    check(auditNoFloatingIdleHands(groundedHands).ok, 'no_floating_idle_hands passes grounded rest')
    const hoverRep = auditNoFloatingIdleHands(hoveringHands)
    check(!hoverRep.ok && hoverRep.violations[0].reason === 'idle_hover', 'no_floating_idle_hands catches idle hover')
    const gestureRep = auditNoFloatingIdleHands(wavingHands)
    check(!gestureRep.ok && gestureRep.violations[0].reason === 'prolonged_ungrounded_gesture', 'no_floating_idle_hands catches prolonged ungrounded gesture')

    // Scene-graph `createBiomechanicalProbe` raycast test on a seated Three.js figure at a desk
    {
      const bioRoot = new THREE.Group()
      buildExecutiveDesk(bioRoot, { name: 'BioDesk' })
      const sitter = makeGroup(bioRoot, 'Sitter', 0, 0, 0.55, PI)
      sitter.userData.isHumanFigure = true
      sitter.userData.isSeatedFigure = true
      sitter.userData.figureMetrics = { s: 1.0 }
      const elbowL = makeGroup(sitter, 'ElbowL', -0.22, 0.80, 0.35)
      elbowL.rotation.x = PI / 2 // forearm pointing horizontally over desk topY = 0.76
      const anchorL = makeGroup(elbowL, 'AnchorL', 0, -0.20, 0)
      const elbowR = makeGroup(sitter, 'ElbowR', 0.22, 0.782, 0.35) // wrist at y=0.782 -> handMinY = 0.760 (grounded!)
      elbowR.rotation.x = PI / 2
      const anchorR = makeGroup(elbowR, 'AnchorR', 0, -0.20, 0)
      sitter.userData.figureArms = {
        left: { elbow: elbowL, anchor: anchorL },
        right: { elbow: elbowR, anchor: anchorR },
      }
      const bioProbe = createBiomechanicalProbe()
      for (let f = 0; f < 50; f++) bioProbe.sample(bioRoot, f)
      const bioRep = bioProbe.report({ fps: 60, stride: 1 })
      // Right hand rests at y=0.760 (clean); left hand hovers +18 mm above desk for 0.83s (flagged!)
      check(
        !bioRep.ok &&
          bioRep.violations.length === 1 &&
          bioRep.violations[0].code === 'no_floating_idle_hands' &&
          bioRep.violations[0].hand === 'left',
        'createBiomechanicalProbe raycasts desk top: passes grounded right hand, flags hovering left hand',
        JSON.stringify(bioRep.violations),
      )
    }

    // 3-order seek parity (single-threaded positive + negative stateful drift)
    const frames = Array.from({ length: 48 }, (_, i) => i)
    const pureParity = auditSeekParity(harness, frames)
    check(pureParity.ok && pureParity.distinct === frames.length, 'auditSeekParity passes frame-pure scene across Forward/Reverse/LCG-1729 Shuffled')
    const dirtyHarness = createAuditHarness({ injectStatefulDrift: true })
    const dirtyParity = auditSeekParity(dirtyHarness, frames)
    check(!dirtyParity.ok && dirtyParity.mismatches.length > 0, 'auditSeekParity catches stateful seek drift')
    console.log('pass  Physics, no_crab_walk, no_floating_idle_hands & 3-order seek parity verified')
  }

  // ── Section 8: Apple Silicon P-Core Parallel Runner (`worker_threads`) ────
  console.log('\n=== 8. Parallel P-Core worker_threads Audit & SharedArrayBuffer Seek Parity ===')
  {
    const hw = probeHardware()
    const detectedWorkers = getAuditWorkerCount(null, hw)
    check(detectedWorkers >= 1 && detectedWorkers <= 12, 'getAuditWorkerCount resolves valid P-core count from silicon.js', `workers=${detectedWorkers} (${hw.cpu.brand})`)

    // Verify 2-frame halo chunk splitting math
    const chunks = splitFrameChunks(0, 120, 4, 2, 1)
    check(
      chunks.length === 4 &&
        chunks[0].coreStart === 0 && chunks[0].coreEnd === 30 && chunks[0].haloStart === 0 && chunks[0].haloEnd === 32 &&
        chunks[1].coreStart === 30 && chunks[1].coreEnd === 60 && chunks[1].haloStart === 28 && chunks[1].haloEnd === 62 &&
        chunks[3].coreStart === 90 && chunks[3].coreEnd === 120 && chunks[3].haloStart === 88 && chunks[3].haloEnd === 120,
      'splitFrameChunks builds exact 2-frame overlap halos across chunk boundaries',
    )

    // Parallel 3-order seek parity via SharedArrayBuffer matches single-threaded digest bit-for-bit
    const seekFrames = Array.from({ length: 60 }, (_, i) => i)
    const singleSeek = auditSeekParity(createAuditHarness(), seekFrames)
    const parallelSeek = await auditSeekParityParallel(import.meta.url, seekFrames, { seed: 1729 })
    check(
      parallelSeek.ok &&
        parallelSeek.digest === singleSeek.digest &&
        parallelSeek.distinct === singleSeek.distinct &&
        parallelSeek.workersUsed >= 1,
      'auditSeekParityParallel (3 worker_threads + SharedArrayBuffer) matches single-threaded FNV-1a digest bit-for-bit',
      `digest=${parallelSeek.digest} workers=${parallelSeek.workersUsed} (${parallelSeek.ms} ms)`,
    )
    const dirtyParallelSeek = await auditSeekParityParallel(import.meta.url, seekFrames.slice(0, 20), {
      moduleOptions: { injectStatefulDrift: true },
    })
    check(!dirtyParallelSeek.ok && dirtyParallelSeek.mismatches.length > 0, 'auditSeekParityParallel catches stateful seek drift across workers')

    // Parallel timeline audit across P-cores: clean run (spatial + frame + physics) + boundary-frame defect run!
    const parallelClean = await auditTimelineParallel(import.meta.url, {
      startFrame: 0,
      endFrame: 96,
      workers: Math.min(4, detectedWorkers),
      haloFrames: 2,
      auditFrame: true,
    })
    check(
      parallelClean.ok && parallelClean.framesEvaluated === 96 && parallelClean.manifoldReport.ok && parallelClean.transformReport.ok,
      'auditTimelineParallel passes 96-frame clean timeline across P-core worker_threads',
      `workers=${parallelClean.workersUsed} chunks=${parallelClean.chunks} (${parallelClean.ms} ms)`,
    )

    // Inject RESTING_SKATE + FOOT_SKATE directly on chunk boundary frame 24 (coreStart of chunk 1!) + cross-chunk crab walk
    const parallelBoundary = await auditTimelineParallel(import.meta.url, {
      startFrame: 0,
      endFrame: 96,
      workers: Math.min(4, detectedWorkers),
      haloFrames: 2,
      moduleOptions: {
        injectRestingSkateAtFrame: 24,
        injectFootSkateAtFrame: 24,
        injectCrabWalk: true,
      },
    })
    check(
      !parallelBoundary.ok &&
        parallelBoundary.counts.RESTING_SKATE === 1 &&
        parallelBoundary.spatialViolations.find((v) => v.code === 'RESTING_SKATE')?.frame === 24 &&
        parallelBoundary.counts.FOOT_SKATE === 1 &&
        parallelBoundary.physicsViolations.find((v) => v.code === 'FOOT_SKATE')?.frame === 24 &&
        parallelBoundary.counts.no_crab_walk >= 1,
      '2-frame halos catch exact chunk-boundary RESTING_SKATE (f=24), FOOT_SKATE (f=24), and cross-chunk no_crab_walk',
      JSON.stringify(parallelBoundary.counts),
    )

    console.log(
      `pass  Parallel runner verified on ${hw.cpu.brand} (auditWorkers=${detectedWorkers}, seekParity=${parallelSeek.ms} ms, timeline96f=${parallelClean.ms} ms)`,
    )
  }

  await runNested('test_collision_gates.mjs', 'runCollisionGateTests')

  // ── Section 9: P0/P1 Validation, Batching & Coverage Regression Gates ─────
  console.log('\n=== 9. P0/P1 Validation, Batching, Step-Guard & Coverage Regression Gates ===')
  {
    // 9.1 Strict positive-integer step validation & mandatory unit step when physics/biomechanics enabled
    let badChunkStepsRejected = true
    for (const badStep of [0, -1, 1.5, NaN, Infinity]) {
      let threw = false
      try {
        splitFrameChunks(0, 60, 4, 2, badStep)
      } catch (err) {
        threw = err instanceof RangeError
      }
      if (!threw) badChunkStepsRejected = false
    }
    check(badChunkStepsRejected, 'splitFrameChunks rejects non-positive and non-integer steps with RangeError')

    let badParallelStepsRejected = true
    for (const opts of [
      { startFrame: 0, endFrame: 20, step: 0 },
      { startFrame: 0, endFrame: 20, step: -2 },
      { startFrame: 0, endFrame: 20, step: 1.5 },
      { startFrame: 0, endFrame: 20, step: 2, auditPhysics: true, auditBiomechanics: false },
      { startFrame: 0, endFrame: 20, step: 3, auditPhysics: false, auditBiomechanics: true },
    ]) {
      let threw = false
      try {
        await auditTimelineParallel(import.meta.url, opts)
      } catch (err) {
        threw = err instanceof RangeError
      }
      if (!threw) badParallelStepsRejected = false
    }
    check(
      badParallelStepsRejected,
      'auditTimelineParallel rejects invalid steps and enforces step = 1 whenever physics or biomechanics is enabled',
    )

    const stridedSpatial = await auditTimelineParallel(import.meta.url, {
      startFrame: 0,
      endFrame: 20,
      step: 2,
      workers: 2,
      auditSpatial: true,
      auditPhysics: false,
      auditBiomechanics: false,
    })
    check(
      stridedSpatial.ok && stridedSpatial.step === 2 && stridedSpatial.framesEvaluated === 10,
      'auditTimelineParallel permits integer step > 1 only when physics and biomechanics are disabled',
      `step=${stridedSpatial.step} frames=${stridedSpatial.framesEvaluated}`,
    )

    // 9.1b Round 2 P0 Fix #4: strict finite non-zero frame range & haloFrames >= 2 validation
    let badRangesAndHalosRejected = true
    for (const [s, e, w, h] of [
      [NaN, 20, 2, 2],
      [0, NaN, 2, 2],
      [0, Infinity, 2, 2],
      [10, 10, 2, 2],
      [20, 10, 2, 2],
      [0, 20, 2, -1],
      [0, 20, 2, NaN],
      [0, 20, 2, 1.5],
    ]) {
      let threw = false
      try {
        splitFrameChunks(s, e, w, h, 1)
      } catch (err) {
        threw = err instanceof RangeError
      }
      if (!threw) badRangesAndHalosRejected = false
    }
    for (const badOpts of [
      { startFrame: 0, endFrame: 0 },
      { startFrame: 20, endFrame: 10 },
      { startFrame: NaN, endFrame: 20 },
      { startFrame: 0, endFrame: NaN },
      { startFrame: 0, endFrame: Infinity },
      { startFrame: 0, endFrame: 20, haloFrames: 0, auditPhysics: true },
      { startFrame: 0, endFrame: 20, haloFrames: 1, auditPhysics: true },
      { startFrame: 0, endFrame: 20, haloFrames: NaN, auditPhysics: true },
      { startFrame: 0, endFrame: 20, haloFrames: 0, auditPhysics: false, auditBiomechanics: true, auditSpatial: false },
      { startFrame: 0, endFrame: 20, haloFrames: 1, auditPhysics: false, auditBiomechanics: false, auditSpatial: true },
      { startFrame: 0, endFrame: 20, haloFrames: -1, auditPhysics: false, auditBiomechanics: false, auditSpatial: false },
    ]) {
      let threw = false
      try {
        await auditTimelineParallel(import.meta.url, badOpts)
      } catch (err) {
        threw = err instanceof RangeError
      }
      if (!threw) badRangesAndHalosRejected = false
    }
    check(
      badRangesAndHalosRejected,
      'splitFrameChunks and auditTimelineParallel reject NaN/non-finite/empty ranges and haloFrames < 2 with RangeError',
    )

    const zeroHaloStatic = await auditTimelineParallel(import.meta.url, {
      startFrame: 0,
      endFrame: 8,
      workers: 2,
      haloFrames: 0,
      auditSpatial: false,
      auditPhysics: false,
      auditBiomechanics: false,
      auditManifolds: true,
      auditTransforms: true,
    })
    check(
      zeroHaloStatic.ok && zeroHaloStatic.framesEvaluated === 8 && zeroHaloStatic.haloFrames === 0,
      'auditTimelineParallel permits haloFrames = 0 only when physics, biomechanics, and spatial resting-skate checks are disabled',
    )

    // 9.2 computeSceneSignature hashes `nxDynamicGeometry` vertex buffers in addition to `nxDynamicVertices`
    {
      const dynRoot = new THREE.Group()
      const dynGeo = new THREE.BoxGeometry(0.2, 0.2, 0.2)
      const dynMesh = new THREE.Mesh(dynGeo, MAT_OPAQUE)
      dynMesh.userData.nxDynamicGeometry = true
      dynRoot.add(dynMesh)
      const sigA = computeSceneSignature(dynRoot)
      dynGeo.attributes.position.array[0] += 0.0005
      const sigB = computeSceneSignature(dynRoot)
      check(
        sigA !== sigB,
        'computeSceneSignature covers userData.nxDynamicGeometry vertex mutations in FNV-1a parity',
        `${sigA} != ${sigB}`,
      )
    }

    // 9.3 Coverage enforcement (no silent zero-coverage passes!) + live `grip` & `soleY` detection
    {
      const harness = createAuditHarness()
      const unsampled = createMotionProbe(harness.figures).report()
      const unsampledCodes = new Set(unsampled.violations.map((v) => v.code))
      check(
        !unsampled.ok &&
          unsampled.sampledFootFrames === 0 &&
          unsampled.sampledHandFrames === 0 &&
          unsampledCodes.has('ZERO_FOOT_COVERAGE') &&
          unsampledCodes.has('ZERO_HAND_COVERAGE'),
        'createMotionProbe rejects silent zero-coverage passes when figures exist',
        [...unsampledCodes].join(', '),
      )

      // Live `grip` property (without legacy `gripAnchor`) + `sampledHandFrames > 0` / `sampledFootFrames > 0`
      const fig = harness.figures[0]
      delete fig.state.hands[0].gripAnchor
      fig.state.hands[0].grip = new THREE.Vector3(-0.2, 0.85, 0.1)
      const liveProbe = createMotionProbe([fig])
      harness.evaluate(0)
      fig.state.hands[0].grasp.set(-0.2, 0.85, 0.1)
      liveProbe.sample(0)
      fig.state.hands[0].grasp.set(-0.2 + 0.004, 0.85, 0.1) // 4 mm > 1.5 mm gripSlip
      liveProbe.sample(1)
      const liveRep = liveProbe.report()
      check(
        !liveRep.ok &&
          liveRep.sampledHandFrames === 2 &&
          liveRep.sampledFootFrames === 2 &&
          liveRep.violations.some((v) => v.code === 'GRIP_SLIP'),
        'createMotionProbe tracks live hand grip slip and reports positive sampledHandFrames & sampledFootFrames',
        `handFrames=${liveRep.sampledHandFrames} footFrames=${liveRep.sampledFootFrames}`,
      )

      // Seated figure with missing hand rig fails biomechanics with ZERO_HAND_COVERAGE
      const noRigRoot = new THREE.Group()
      buildExecutiveDesk(noRigRoot, { name: 'CovDesk' })
      const emptySitter = makeGroup(noRigRoot, 'EmptySitter', 0, 0, 0.55, PI)
      emptySitter.userData.isHumanFigure = true
      emptySitter.userData.isSeatedFigure = true
      const covBio = createBiomechanicalProbe()
      covBio.sample(noRigRoot, 0)
      const covRep = covBio.report()
      check(
        !covRep.ok && covRep.violations.some((v) => v.code === 'ZERO_HAND_COVERAGE'),
        'createBiomechanicalProbe flags ZERO_HAND_COVERAGE on seated figures lacking hand traces',
      )
    }

    // 9.4 Owner-aware `bakeStaticGroup` (zero false self-occlusion) + mixed baked occluder + translated `BatchedMesh` blocker
    {
      const K = createAtelier('night_study')
      const bakeRoot = new THREE.Group()
      const lamp = makeGroup(bakeRoot, 'TestLamp', 0, 0, 0)
      const lampMat = K.m.lampGlass.clone()
      lampMat.name = 'lampGlass'
      const shade = addBoxOn(lamp, 0, 0.24, 0, 0.24, 0.12, 0.16, 'TestLamp.shade', lampMat)
      shade.userData.nxSolid = true
      const lightAnchor = makeGroup(lamp, 'TestLamp.light', 0, 0.28, 0)
      tagProp(lamp, { id: 'TestLamp', key: true })
      tagFocalTarget(lightAnchor, { id: 'LampGlow', radius: 0.03 })

      const cam = createStageCamera()
      applyCamSpec(cam, { target: [0, 0.28, 0], azimuth: 0, elevation: 15, halfHeight: 1.0, distance: 10 }, 16 / 9)
      bakeStaticGroup(bakeRoot)
      const bakedRes = auditFrameSpatial(bakeRoot, cam, { width: 1920, height: 1080 })
      check(
        !bakedRes.counts.FOCAL_OCCLUDED,
        'bakeStaticGroup owner-aware metadata prevents false LampGlow self-occlusion behind baked.lampGlass',
        JSON.stringify(bakedRes.counts),
      )

      // Mixed baked bucket: another prop sharing the exact same material in front of LampGlow MUST still occlude!
      const mixedRoot = new THREE.Group()
      const sharedMat = K.m.brass.clone()
      sharedMat.name = 'sharedBrass'
      const ownProp = makeGroup(mixedRoot, 'OwnLamp', 0, 0, 0)
      addBoxOn(ownProp, 0, 0.22, 0, 0.22, 0.14, 0.14, 'OwnLamp.housing', sharedMat)
      const ownLight = makeGroup(ownProp, 'OwnLamp.light', 0, 0.28, 0)
      tagProp(ownProp, { id: 'OwnLamp', key: true })
      tagFocalTarget(ownLight, { id: 'OwnGlow', radius: 0.025 })
      const blockerProp = makeGroup(mixedRoot, 'BrassScreen', 0, 0, 0.65)
      addBoxOn(blockerProp, 0, 0.0, 0, 0.5, 0.7, 0.06, 'BrassScreen.wall', sharedMat)
      tagProp(blockerProp, { id: 'BrassScreen', key: false })
      bakeStaticGroup(mixedRoot)
      const mixedRes = auditFrameSpatial(mixedRoot, cam, { width: 1920, height: 1080 })
      check(
        mixedRes.counts.FOCAL_OCCLUDED === 1,
        'mixed-owner baked bucket ignores own housing while still catching external blocker',
        JSON.stringify(mixedRes.violations.map((v) => `${v.code}:${v.occluder}`)),
      )

      // Translated `BatchedMesh` blocker caught in BOTH focal occlusion and CC safe-zone checks!
      const batchRoot = new THREE.Group()
      const bMat = K.m.walnut.clone()
      bMat.name = 'batchWalnut'
      const bLamp = makeGroup(batchRoot, 'BatchedLamp', 0, 0, 0)
      addBoxOn(bLamp, 0, 0.22, 0, 0.2, 0.14, 0.14, 'BatchedLamp.hood', bMat)
      const bLight = makeGroup(bLamp, 'BatchedLamp.light', 0, 0.28, 0)
      tagProp(bLamp, { id: 'BatchedLamp', key: true })
      tagFocalTarget(bLight, { id: 'BatchedGlow', radius: 0.025 })
      // Place blocker off-origin at (0, 0.1, 1.2) so BatchedMesh stores local box at origin + translation in matrixAt!
      const bWall = makeGroup(batchRoot, 'BatchedBlocker', 0, 0.1, 1.2)
      addBoxOn(bWall, 0, 0, 0, 0.6, 0.6, 0.08, 'BatchedBlocker.panel', bMat)
      tagProp(bWall, { id: 'BatchedBlocker', key: false })
      const batchInfo = createBatchedStaticGroup(batchRoot)
      const batchRes = auditFrameSpatial(batchRoot, cam, { width: 1920, height: 1080 })
      check(
        batchInfo.mode === 'batched' &&
          batchRes.counts.FOCAL_OCCLUDED === 1 &&
          batchRes.violations.find((v) => v.code === 'FOCAL_OCCLUDED')?.occluder === 'BatchedBlocker',
        'BatchedMesh expands getMatrixAt per instance: ignores own hood and catches translated BatchedBlocker',
        `mode=${batchInfo.mode} occluder=${batchRes.violations.find((v) => v.code === 'FOCAL_OCCLUDED')?.occluder}`,
      )

      // Hide BatchedBlocker instance -> BatchedGlow becomes unobstructed (verifying own hood is exempt in BatchedMesh!)
      let bMesh = null
      batchRoot.traverse((o) => { if (o.isBatchedMesh) bMesh = o })
      const blockerInst = bMesh?.userData?.nxBatchInstances?.find((r) => r.ownerId === 'BatchedBlocker')
      if (bMesh && blockerInst != null) bMesh.setVisibleAt(blockerInst.instanceId, false)
      const unblockedBatchRes = auditFrameSpatial(batchRoot, cam, { width: 1920, height: 1080 })
      check(
        !unblockedBatchRes.counts.FOCAL_OCCLUDED,
        'BatchedMesh own hood exemption passes cleanly once external blocker is hidden',
        JSON.stringify(unblockedBatchRes.counts),
      )

      // Translated BatchedMesh pushed into the caption band (y >= 1814 at 4K) triggers CC_SAFE_ZONE_BREACH
      const ccBatchRoot = new THREE.Group()
      const ccLow = makeGroup(ccBatchRoot, 'LowBatchedBlock', 0, -0.85, 0)
      addBoxOn(ccLow, 0, 0, 0, 0.3, 0.15, 0.3, 'LowBatchedBlock.mesh', bMat)
      createBatchedStaticGroup(ccBatchRoot)
      const ccCam = createStageCamera()
      applyCamSpec(ccCam, { target: [0, 0, 0], azimuth: 0, elevation: 0, halfHeight: 1.0, distance: 10 }, 16 / 9)
      const ccBatchRes = auditFrameSpatial(ccBatchRoot, ccCam, { width: 1920, height: 1080 })
      check(
        ccBatchRes.counts.CC_SAFE_ZONE_BREACH === 1,
        'BatchedMesh expands getMatrixAt for CC safe-zone checks (catches translated lower-band breach)',
        JSON.stringify(ccBatchRes.counts),
      )

      // Round 2 P1 Fix #5: Deleted BatchedMesh IDs never throw AND higher live IDs stay audited
      const delBatchRoot = new THREE.Group()
      const delLamp = makeGroup(delBatchRoot, 'DelLamp', 0, 0, 0)
      addBoxOn(delLamp, 0, 0.22, 0, 0.14, 0.1, 0.14, 'DelLamp.base', bMat)
      const delLight = makeGroup(delLamp, 'DelLamp.light', 0, 0.28, 0)
      tagProp(delLamp, { id: 'DelLamp', key: true })
      tagFocalTarget(delLight, { id: 'DelGlow', radius: 0.025 })
      const bmDel = new THREE.BatchedMesh(4, 256, 512, bMat)
      const gBox = bmDel.addGeometry(new THREE.BoxGeometry(0.6, 0.6, 0.08))
      const i0 = bmDel.addInstance(gBox)
      const i1 = bmDel.addInstance(gBox)
      const i2 = bmDel.addInstance(gBox)
      bmDel.setMatrixAt(i0, new THREE.Matrix4().makeTranslation(3.0, 0.4, 0)) // off-axis
      bmDel.setMatrixAt(i1, new THREE.Matrix4().makeTranslation(0, 0.4, 1.0)) // will be deleted!
      bmDel.setMatrixAt(i2, new THREE.Matrix4().makeTranslation(0, 0.4, 1.2)) // live occluder at id >= instanceCount!
      bmDel.deleteInstance(i1)
      delBatchRoot.add(bmDel)

      let delThrew = false
      let delOccRes = null
      let delCcRes = null
      try {
        delOccRes = auditFrameSpatial(delBatchRoot, cam, { width: 1920, height: 1080 })
        // Move live i2 into lower caption band and verify CC check also skips deleted i1 without throwing
        bmDel.setMatrixAt(i2, new THREE.Matrix4().makeTranslation(0, -0.85, 0))
        delCcRes = auditFrameSpatial(delBatchRoot, ccCam, { width: 1920, height: 1080 })
        // Also verify tagProp / localTriangles handles a BatchedMesh with a deleted instance ID safely
        const delPropWrap = makeGroup(null, 'DelBatchProp', 0, 0, 0)
        const bmProp = new THREE.BatchedMesh(4, 256, 512, bMat)
        const gp = bmProp.addGeometry(new THREE.BoxGeometry(0.2, 0.2, 0.2))
        const p0 = bmProp.addInstance(gp)
        const p1 = bmProp.addInstance(gp)
        bmProp.setMatrixAt(p0, new THREE.Matrix4().makeTranslation(0, 0.1, 0))
        bmProp.setMatrixAt(p1, new THREE.Matrix4().makeTranslation(0.3, 0.1, 0))
        bmProp.deleteInstance(p0)
        delPropWrap.add(bmProp)
        tagProp(delPropWrap, { id: 'DelBatchProp' })
      } catch {
        delThrew = true
      }
      check(
        !delThrew &&
          delOccRes?.counts?.FOCAL_OCCLUDED === 1 &&
          delCcRes?.counts?.CC_SAFE_ZONE_BREACH === 1,
        'BatchedMesh deleted instance ID guard never throws and still audits higher live instance IDs',
        `threw=${delThrew}, occ=${delOccRes?.counts?.FOCAL_OCCLUDED ?? 0}, cc=${delCcRes?.counts?.CC_SAFE_ZONE_BREACH ?? 0}`,
      )
    }

    // 9.5 `placePropSafely` & `stackProp`: scaled finite bounds & clearing stale `held` exemptions
    {
      const { root, stage } = makeStage(CONDITIONS[0])
      const desk = buildExecutiveDesk(stage, { name: 'ScaleDesk' })
      const scaledLamp = buildBankerLamp({ name: 'ScaledHeldLamp' })
      scaledLamp.userData.nx.prop.held = true
      scaledLamp.scale.set(1.35, 1.2, 1.35)
      placePropSafely(scaledLamp, desk, { u: 0.01, v: 0.01 })
      const scRes = auditSceneSpatial(root)
      check(
        scaledLamp.userData.nx.prop.held === false && scRes.ok,
        'placePropSafely clears stale held exemption and seats scaled prop within margins',
        JSON.stringify(scRes.counts),
      )

      const saucer = placePropSafely(buildCoffeeCupAndSaucer({ name: 'StackSaucer' }), desk, { u: 0.72, v: 0.55 })
      const heldWatch = buildPocketWatch({ name: 'HeldStackedWatch' })
      heldWatch.userData.nx.prop.held = true
      stackProp(heldWatch, saucer, { x: 0, z: 0 })
      check(heldWatch.userData.nx.prop.held === false, 'stackProp clears stale held exemption')

      let badScaleOrNaN = true
      for (const fn of [
        () => placePropSafely(buildPocketWatch({ name: 'NaNU' }), desk, { u: NaN }),
        () => placePropSafely(buildPocketWatch({ name: 'InfYaw' }), desk, { yaw: Infinity }),
        () => {
          const z = buildPocketWatch({ name: 'ZeroScale' })
          z.scale.set(0, 1, 1)
          placePropSafely(z, desk)
        },
        () => {
          const neg = buildPocketWatch({ name: 'NegScale' })
          neg.scale.set(-1, 1, 1)
          placePropSafely(neg, desk)
        },
      ]) {
        let threw = false
        try {
          fn()
        } catch (err) {
          threw = err instanceof RangeError
        }
        if (!threw) badScaleOrNaN = false
      }
      check(badScaleOrNaN, 'placePropSafely rejects non-finite coordinates and non-positive prop scales with RangeError')
    }

    // 9.6 Focal occlusion: moving-vertex bounds refresh (position.version) & 50% opacity rule
    {
      const ortho = createStageCamera()
      applyCamSpec(ortho, { azimuth: 0, elevation: 0, target: [0, 1.0, 0], halfHeight: 2, distance: 10 }, 16 / 9)
      const persp = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 40)
      persp.position.set(0, 1.0, 8)
      persp.lookAt(0, 1.0, 0)
      for (const [camName, cam] of [['parallel', ortho], ['perspective', persp]]) {
        const clothRoot = new THREE.Group()
        const target = addBoxOn(clothRoot, 0, 0.9, 0, 0.2, 0.2, 0.2, 'focalProp')
        tagFocalTarget(target, { id: 'focalProp', radius: 0.08 })
        const geo = new THREE.BoxGeometry(1.0, 1.0, 0.1)
        geo.translate(-5, 1.0, 1.0)
        geo.computeBoundingSphere() // cached at x = -5 while position.version === 0
        const clothMat = new THREE.MeshStandardMaterial({ color: 0x445566 })
        const cloth = new THREE.Mesh(geo, clothMat)
        cloth.name = 'deformingCloth'
        clothRoot.add(cloth)
        const runAudit = () => {
          const r = auditFrameSpatial(clothRoot, cam, { width: 1280, height: 720, ccMatte: true })
          return withChecked(r, { focals: r.stats.focals, meshes: r.stats.meshes }, { name: 'auditFrameSpatial' })
        }
        const shiftVerts = (dx) => {
          const pos = geo.attributes.position
          for (let i = 0; i < pos.count; i++) pos.setX(i, pos.getX(i) + dx)
          pos.needsUpdate = true
        }
        // First run caches version 0 at x = -5; then deform in-place to x = 0 without computeBoundingSphere
        const proof = proveAudit(runAudit, [
          {
            name: `moving cloth deforms in front of focal target (${camName})`,
            code: 'FOCAL_OCCLUDED',
            plant: () => { shiftVerts(5); return () => shiftVerts(-5) },
          },
          {
            name: `semi-opaque >= 0.5 blocker in front of focal target (${camName})`,
            code: 'FOCAL_OCCLUDED',
            plant: () => {
              shiftVerts(5)
              clothMat.transparent = true
              clothMat.opacity = 0.7
              return () => { clothMat.transparent = false; clothMat.opacity = 1; shiftVerts(-5) }
            },
          },
        ], { name: 'auditFrameSpatial' })
        check(proof.ok, `auditFrameSpatial (${camName}) catches moving cloth and >=50% opaque blocker via proveAudit`, JSON.stringify(proof.violations))

        // Clean controls: exact 0.5 blocks; 0.49, 0.3 and invisible material must not occlude
        shiftVerts(5)
        clothMat.transparent = true
        clothMat.opacity = 0.5
        const halfRes = runAudit()
        clothMat.opacity = 0.49
        const underRes = runAudit()
        clothMat.opacity = 0.3
        const glassRes = runAudit()
        clothMat.transparent = false
        clothMat.opacity = 1
        clothMat.visible = false
        const invisRes = runAudit()
        clothMat.visible = true
        shiftVerts(-5)
        check(
          !halfRes.ok && underRes.ok && glassRes.ok && invisRes.ok,
          `auditFrameSpatial (${camName}) enforces exact 0.5 opacity boundary and ignores invisible materials`,
          JSON.stringify([...underRes.violations, ...glassRes.violations, ...invisRes.violations]),
        )
      }
    }
    console.log('pass  All P0/P1 validation, batching, step-guard & coverage regression gates verified')
  }

  if (skippedNested.length > 0) {
    console.log(`\n${skippedNested.length} nested suite(s) skipped here (run on their own)`)
  }
  console.log(`\n${coreRuns} core + ${runs - coreRuns} extended spatial scenario runs, slowest audit ${slowest.toFixed(1)} ms`)
  if (failures) {
    console.log(`SPATIAL & VALIDATION TEST SUITE FAILED (${failures} failures)`)
    process.exit(1)
  }
  console.log(`SPATIAL & VALIDATION TEST SUITE PASSED: ${coreRuns}/${coreRuns} core, ${runs - coreRuns}/${runs - coreRuns} extended, 27/27 codes, SAT parity, 2,000-prop stress, physics & parallel workers 100%`)
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  await runAllTests()
}
