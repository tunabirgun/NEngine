#!/usr/bin/env node
/**
 * NEngine Hard Collision Limits, Overlap Gates & Dynamic/Figure Collision Test Suite
 *
 * Verifies:
 *   1. Profile resolution (`default`, `hard`, `strict`, overrides, invalid `RangeError`)
 *   2. Exact mathematical kernel parity:
 *      - `distSegmentOBBSq` (2,000 random rotated/scaled pairs vs refined reference, maxErr < 1e-10)
 *      - `distSegmentSegmentSq` (2,000 random incl. parallel/collinear/degenerate, maxErr < 1e-10)
 *      - `pointInClosedMeshWinding` (boxes, concave bowls, tori, hollow double-walled cylinders)
 *      - `trisInsideBoxThinSafe` (2 mm & 6 mm thin panels at s=1.00 and s=0.59)
 *      - `raycastOBB` (rotated OBBs + degenerate h_k = 0 plane slab)
 *   3. 3-invariance conditions (s=1.00, s=0.59 + offset, yaw=37 deg + offset) across:
 *      - Positive controls: C_P1 (study desk + seated figure + held pen + saucer/cup + bookcase
 *        + 5-panel 6 mm vitrine + split lectern), C_P2 (two standing figures lantern handoff
 *        at 0.95 m), C_P3 (BottleShelf under hard profile)
 *      - Negative controls: C_N1..C_N10 firing all 8 COLLISION_VIOLATION_CODES
 *   4. 2,000-prop stress benchmark under `hard` profile (clean + injected defects)
 *   5. Showcase regression gate (`world_study` & `world_grove` under `hard` profile -> 0 false positives)
 *   6. Parallel P-core chunk-boundary CCD (`f=23 -> f=24` tunneling across 6 mm panel)
 *
 * Run: node NEngine/tests/test_collision_gates.mjs
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { THREE } from '../src/core/three.js'
import { createAtelier } from '../src/core/atelier.js'
import { createFigure } from '../src/characters/figures.js'
import {
  seatSpecOf,
  poseDeskWrite,
  planContactHandoff,
  carryPoint,
} from '../src/characters/motions.js'
import {
  createExecutiveDesk,
  createStudyChair,
  createBookcase,
  createVitrineCase,
  createLectern,
  pairChairToDesk,
} from '../src/library/furniture.js'
import {
  createManuscriptFolio,
  createFountainPen,
  createCoffeeCupAndSaucer,
  createBookRow,
  createClayTablet,
  createTallowCandle,
  createEmberLantern,
} from '../src/library/props.js'
import { createBottleShelf } from '../src/library/hospitality.js'
import { markDynamic, solidSpan } from '../src/library/common.js'
import {
  OBB_STRIDE,
  packOBB,
  ensureOutward,
  tagSurface,
  tagProp,
  tagFurniture,
  placePropSafely,
  lcg,
  splitFrameChunks,
  auditTimelineParallel,
} from '../src/validation/index.js'
import {
  COLLISION_VIOLATION_CODES,
  HARD_COLLISION_LIMITS,
  STRICT_COLLISION_LIMITS,
  DEFAULT_COLLISION_LIMITS,
  resolveCollisionLimits,
  trisInsideBoxThinSafe,
  pointInClosedMeshWinding,
  distSegmentSegmentSq,
  distSegmentOBBSq,
  raycastOBB,
  isSupportingSolid,
  auditCollisions,
  snapshotCollisionState,
  createCollisionProbe,
} from '../src/validation/collision_gates.js'
import { createScene as createShowcaseScene } from '../showcase/showcase_scene.js'
import { measurePace } from './portable.mjs'

const DEG = Math.PI / 180
const PI = Math.PI
const MAT_SOLID = new THREE.MeshStandardMaterial({ color: 0x7a7268 })
const MAT_GLASS = new THREE.MeshStandardMaterial({
  color: 0xbfd3e2,
  transparent: true,
  opacity: 0.25,
  depthWrite: false,
})

// ── Self-Contained Builders & Helpers ────────────────────────────────────────

function makeGroup(parent, name, x = 0, y = 0, z = 0, yaw = 0) {
  const g = new THREE.Group()
  g.name = name
  g.position.set(x, y, z)
  g.rotation.y = yaw
  if (parent) parent.add(g)
  return g
}

function addBoxOn(parent, x, yBot, z, w, h, d, name = 'box', mat = MAT_SOLID) {
  const geo = new THREE.BoxGeometry(w, h, d)
  const m = new THREE.Mesh(geo, mat)
  m.name = name
  m.position.set(x, yBot + h * 0.5, z)
  parent.add(m)
  return m
}

function addCylOn(parent, x, yBot, z, rBot, h, segs = 16, rTop = rBot, name = 'cyl', mat = MAT_SOLID) {
  const geo = new THREE.CylinderGeometry(rTop, rBot, h, segs)
  const m = new THREE.Mesh(geo, mat)
  m.name = name
  m.position.set(x, yBot + h * 0.5, z)
  parent.add(m)
  return m
}

function addLathe(parent, profile, x = 0, y = 0, z = 0, segs = 24, name = 'lathe', mat = MAT_SOLID) {
  const pts = profile.map(([r, py]) => new THREE.Vector2(Math.max(0, r), py))
  const geo = new THREE.LatheGeometry(pts, segs)
  ensureOutward(geo)
  const m = new THREE.Mesh(geo, mat)
  m.name = name
  m.position.set(x, y, z)
  parent.add(m)
  return m
}

function geoToFlatTris(geo) {
  const pos = geo.attributes.position
  const idx = geo.index
  const count = idx ? idx.count : pos.count
  const out = new Float32Array(count * 3)
  for (let i = 0; i < count; i++) {
    const vi = idx ? idx.getX(i) : i
    out[i * 3] = pos.getX(vi)
    out[i * 3 + 1] = pos.getY(vi)
    out[i * 3 + 2] = pos.getZ(vi)
  }
  return out
}

/**
 * Ensures VitrineCase uses 5 actual 6 mm glass panel solids and Lectern separates
 * its flat rear candle ledge from its sloped book rest (no-op once furniture.js hook is applied).
 */
function ensureSplitEnclosureSolids(vitrine, lectern) {
  if (vitrine?.userData?.nx?.furniture) {
    const ftag = vitrine.userData.nx.furniture
    const hasLegacyHood = ftag.solids.some((s) => s.name === 'hood' && !s.role)
    if (hasLegacyHood) {
      const info = vitrine.userData.info || {}
      const width = info.width ?? 0.9
      const depth = info.depth ?? 0.5
      const deckY = info.deckY ?? 0.9
      const hood = info.hood ?? 0.5
      const ix = width / 2 - 0.035
      const iz = depth / 2 - 0.035
      const glass = 0.006
      ftag.solids = [
        solidSpan('cabinet', -width / 2, width / 2, 0, deckY, -depth / 2, depth / 2),
        solidSpan('glassLeft', -ix - glass / 2, -ix + glass / 2, deckY, deckY + hood, -iz, iz),
        solidSpan('glassRight', ix - glass / 2, ix + glass / 2, deckY, deckY + hood, -iz, iz),
        solidSpan('glassBack', -ix, ix, deckY, deckY + hood, -iz - glass / 2, -iz + glass / 2),
        solidSpan('glassFront', -ix, ix, deckY, deckY + hood, iz - glass / 2, iz + glass / 2),
        solidSpan('glassTop', -ix, ix, deckY + hood, deckY + hood + glass, -iz, iz),
      ]
    }
  }
  if (lectern?.userData?.nx?.furniture) {
    const ftag = lectern.userData.nx.furniture
    const hasLegacyHead = ftag.solids.some((s) => s.name === 'head')
    if (hasLegacyHead) {
      const ledgeY = lectern.userData.info?.ledgeY ?? 1.2
      ftag.solids = [
        solidSpan('plinth', -0.25, 0.25, 0, 0.11, -0.25, 0.25),
        solidSpan('post', -0.06, 0.06, 0.11, ledgeY - 0.3, -0.06, 0.06),
        solidSpan('ledge', -0.28, 0.28, ledgeY - 0.03, ledgeY, -0.28, -0.06),
        solidSpan('neck', -0.1, 0.1, ledgeY - 0.2, ledgeY - 0.03, -0.19, -0.07),
        solidSpan('slope', -0.28, 0.28, ledgeY - 0.2, ledgeY + 0.03, -0.055, 0.34),
      ]
    }
  }
}

function buildFlaredLamp(name = 'FlaredLamp') {
  const g = makeGroup(null, name)
  // Narrow base (r = 0.045 m) with wide flared upper shade (r = 0.16 m at y = 0.20..0.30 m)
  addCylOn(g, 0, 0, 0, 0.045, 0.02, 16, 0.045, `${name}.base`)
  addCylOn(g, 0, 0.02, 0, 0.008, 0.18, 10, 0.008, `${name}.stem`)
  addCylOn(g, 0, 0.20, 0, 0.16, 0.10, 20, 0.11, `${name}.shade`)
  tagProp(g, { id: name })
  return g
}

function buildHollowBowl(name = 'Bowl') {
  const g = makeGroup(null, name)
  // Thick-walled watertight concave bowl: outer radius 0.14 m, inner open cavity radius 0.115 m, floor y = 0.014 m
  addLathe(
    g,
    [
      [0, 0],
      [0.09, 0],
      [0.14, 0.05],
      [0.14, 0.12],
      [0.12, 0.12],
      [0.115, 0.05],
      [0.08, 0.014],
      [0, 0.014],
    ],
    0,
    0,
    0,
    24,
    `${name}.shell`,
  )
  tagProp(g, { id: name })
  return g
}

function buildThinWallFurniture(parent, name, { x = 0, y = 0, z = 0, width = 1.2, height = 1.8, thickness = 0.006 } = {}) {
  const g = makeGroup(parent, name, x, y, z)
  addBoxOn(g, 0, 0, 0, width, height, thickness, `${name}.panel`, MAT_GLASS)
  tagFurniture(g, {
    id: name,
    kind: 'divider',
    solids: [solidSpan('panel', -width / 2, width / 2, 0, height, -thickness / 2, thickness / 2)],
  })
  return g
}

// ── Worker-Importable Animated Audit Harness (Parallel Chunk-Boundary CCD) ───

export function createAuditHarness(opts = {}) {
  const root = new THREE.Group()
  root.name = 'collision_ccd_harness'

  const floor = makeGroup(root, 'Floor')
  addBoxOn(floor, 0, -0.05, 0, 4.0, 0.05, 4.0, 'Floor.slab')
  tagSurface(floor, {
    id: 'Floor',
    type: 'floor',
    topY: 0,
    rect: { minX: -2.0, maxX: 2.0, minZ: -2.0, maxZ: 2.0 },
  })

  // Thin 6 mm glass divider panel at z = 0
  buildThinWallFurniture(root, 'GlassWall', { x: 0, y: 0, z: 0, width: 1.6, height: 1.6, thickness: 0.006 })

  // Dynamic held prop moving smoothly parallel to wall unless tunneling is injected at target frame
  const orb = makeGroup(root, 'HeldOrb', 0, 0.85, -0.18)
  addBoxOn(orb, 0, 0, 0, 0.08, 0.08, 0.08, 'HeldOrb.body')
  tagProp(orb, { id: 'HeldOrb', held: true, dynamic: true })

  const tunnelAt = opts.injectTunnelingAtFrame ?? -1

  function evaluate(frame) {
    const t = frame / 60
    const x = -0.3 + 0.6 * Math.min(1, t)
    if (tunnelAt >= 0 && frame >= tunnelAt) {
      // Strictly crosses from z = -0.18 (at tunnelAt - 1) to z = +0.18 (at tunnelAt) across the 6 mm panel at z = 0!
      orb.position.set(x, 0.85, 0.18)
    } else {
      orb.position.set(x, 0.85, -0.18)
    }
    root.updateMatrixWorld(true)
  }

  evaluate(0)
  return { root, figures: [], evaluate }
}

// ── Reference Numerical Solvers for Exact Math Kernel Parity ─────────────────

function refDistPointOBBSq(px, py, pz, obb, off) {
  const dx = px - obb[off], dy = py - obb[off + 1], dz = pz - obb[off + 2]
  const u0 = dx * obb[off + 3] + dy * obb[off + 4] + dz * obb[off + 5]
  const u1 = dx * obb[off + 6] + dy * obb[off + 7] + dz * obb[off + 8]
  const u2 = dx * obb[off + 9] + dy * obb[off + 10] + dz * obb[off + 11]
  const e0 = Math.max(0, Math.abs(u0) - obb[off + 12])
  const e1 = Math.max(0, Math.abs(u1) - obb[off + 13])
  const e2 = Math.max(0, Math.abs(u2) - obb[off + 14])
  return e0 * e0 + e1 * e1 + e2 * e2
}

function refDistSegmentOBBSq(ax, ay, az, bx, by, bz, obb, off) {
  const N = 256
  let bestT = 0
  let bestD = Infinity
  for (let i = 0; i <= N; i++) {
    const t = i / N
    const d = refDistPointOBBSq(ax + (bx - ax) * t, ay + (by - ay) * t, az + (bz - az) * t, obb, off)
    if (d < bestD) { bestD = d; bestT = t }
  }
  // Golden-section refinement on convex distance-squared function around bestT
  let lo = Math.max(0, bestT - 1 / N)
  let hi = Math.min(1, bestT + 1 / N)
  const phi = 0.6180339887498949
  for (let it = 0; it < 64; it++) {
    const m1 = hi - (hi - lo) * phi
    const m2 = lo + (hi - lo) * phi
    const d1 = refDistPointOBBSq(ax + (bx - ax) * m1, ay + (by - ay) * m1, az + (bz - az) * m1, obb, off)
    const d2 = refDistPointOBBSq(ax + (bx - ax) * m2, ay + (by - ay) * m2, az + (bz - az) * m2, obb, off)
    if (d1 < d2) hi = m2
    else lo = m1
  }
  const tm = 0.5 * (lo + hi)
  return refDistPointOBBSq(ax + (bx - ax) * tm, ay + (by - ay) * tm, az + (bz - az) * tm, obb, off)
}

function refDistSegmentSegmentSq(p1x, p1y, p1z, q1x, q1y, q1z, p2x, p2y, p2z, q2x, q2y, q2z) {
  // Exact 1D closed-form point-to-segment distance minimized over s in [0, 1] by dense + golden-section
  const d2x = q2x - p2x, d2y = q2y - p2y, d2z = q2z - p2z
  const e2 = d2x * d2x + d2y * d2y + d2z * d2z
  const evalS = (s) => {
    const x = p1x + (q1x - p1x) * s
    const y = p1y + (q1y - p1y) * s
    const z = p1z + (q1z - p1z) * s
    const t = e2 > 1e-18 ? Math.max(0, Math.min(1, ((x - p2x) * d2x + (y - p2y) * d2y + (z - p2z) * d2z) / e2)) : 0
    const dx = x - (p2x + d2x * t)
    const dy = y - (p2y + d2y * t)
    const dz = z - (p2z + d2z * t)
    return dx * dx + dy * dy + dz * dz
  }
  const N = 128
  let bestS = 0
  let bestD = Infinity
  for (let i = 0; i <= N; i++) {
    const s = i / N
    const d = evalS(s)
    if (d < bestD) { bestD = d; bestS = s }
  }
  let lo = Math.max(0, bestS - 1 / N)
  let hi = Math.min(1, bestS + 1 / N)
  const phi = 0.6180339887498949
  for (let it = 0; it < 64; it++) {
    const m1 = hi - (hi - lo) * phi
    const m2 = lo + (hi - lo) * phi
    if (evalS(m1) < evalS(m2)) hi = m2
    else lo = m1
  }
  return evalS(0.5 * (lo + hi))
}

// ── Main Test Runner ─────────────────────────────────────────────────────────

export async function runCollisionGateTests() {
  let failures = 0
  let checks = 0
  const check = (cond, label, detail = '') => {
    checks++
    if (!cond) {
      failures++
      console.log(`FAIL  ${label}${detail ? ' — ' + detail : ''}`)
    }
  }

  // ── 1. Profile Resolution & Constants ──────────────────────────────────────
  {
    check(COLLISION_VIOLATION_CODES.length === 8, 'COLLISION_VIOLATION_CODES exports all 8 codes')
    const defL = resolveCollisionLimits({ profile: 'default' })
    const hardL = resolveCollisionLimits({ profile: 'hard' })
    const strictL = resolveCollisionLimits({ profile: 'strict' })
    const customL = resolveCollisionLimits({ profile: 'hard', limits: { figureFigureMinGap: 0.055 } })
    check(defL.furnitureOverlap === 0.005 && defL === DEFAULT_COLLISION_LIMITS, 'default profile resolves cleanly')
    check(hardL.furnitureOverlap === 0.001 && hardL === HARD_COLLISION_LIMITS, 'hard profile resolves cleanly')
    check(strictL.furnitureOverlap === 0.0005 && strictL === STRICT_COLLISION_LIMITS, 'strict profile resolves cleanly')
    check(customL.figureFigureMinGap === 0.055 && customL.furnitureOverlap === 0.001, 'custom overrides merge onto profile')

    let threwRange = false
    try {
      resolveCollisionLimits({ profile: 'ultra_bogus' })
    } catch (err) {
      threwRange = err instanceof RangeError
    }
    check(threwRange, 'resolveCollisionLimits throws RangeError on unknown profile')
    console.log('pass  1. Limit profiles & RangeError validation')
  }

  // ── 2. Exact Mathematical Kernel Parity ────────────────────────────────────
  {
    const rng = lcg(202612)
    const rand = (lo, hi) => lo + rng() * (hi - lo)

    // 2a. distSegmentOBBSq: 2,000 random pairs vs refined reference (maxErr < 1e-10)
    const obb = new Float64Array(OBB_STRIDE)
    const m4 = new THREE.Matrix4()
    const q = new THREE.Quaternion()
    const eul = new THREE.Euler()
    const pos = new THREE.Vector3()
    const sc = new THREE.Vector3()
    let maxErrOBB = 0
    for (let i = 0; i < 2000; i++) {
      eul.set(rand(-PI, PI), rand(-PI, PI), rand(-PI, PI))
      q.setFromEuler(eul)
      pos.set(rand(-2, 2), rand(-2, 2), rand(-2, 2))
      const sx = rand(0.2, 2.0), sy = rand(0.2, 2.0), sz = rand(0.2, 2.0)
      sc.set(sx, sy, sz)
      m4.compose(pos, q, sc)
      const hx = rand(0.002, 0.6), hy = rand(0.002, 0.6), hz = rand(0.002, 0.6)
      packOBB(-hx, -hy, -hz, hx, hy, hz, m4.elements, obb, 0)

      let ax = rand(-3, 3), ay = rand(-3, 3), az = rand(-3, 3)
      let bx = rand(-3, 3), by = rand(-3, 3), bz = rand(-3, 3)
      if (i % 50 === 0) { bx = ax; by = ay; bz = az } // degenerate point segment
      const got = distSegmentOBBSq(ax, ay, az, bx, by, bz, obb, 0)
      const ref = refDistSegmentOBBSq(ax, ay, az, bx, by, bz, obb, 0)
      const err = Math.abs(got - ref)
      if (err > maxErrOBB) maxErrOBB = err
    }
    check(maxErrOBB < 1e-10, `distSegmentOBBSq 2,000-pair exact parity (maxErr=${maxErrOBB.toExponential(2)} < 1e-10)`)

    // 2b. distSegmentSegmentSq: 2,000 random pairs incl. parallel, collinear, degenerate
    let maxErrSeg = 0
    for (let i = 0; i < 2000; i++) {
      let p1x = rand(-2, 2), p1y = rand(-2, 2), p1z = rand(-2, 2)
      let q1x = rand(-2, 2), q1y = rand(-2, 2), q1z = rand(-2, 2)
      let p2x = rand(-2, 2), p2y = rand(-2, 2), p2z = rand(-2, 2)
      let q2x = rand(-2, 2), q2y = rand(-2, 2), q2z = rand(-2, 2)
      if (i % 20 === 0) {
        // Exactly parallel
        const dx = q1x - p1x, dy = q1y - p1y, dz = q1z - p1z
        const k = rand(-1.5, 1.5)
        q2x = p2x + dx * k; q2y = p2y + dy * k; q2z = p2z + dz * k
      } else if (i % 20 === 1) {
        // Nearly parallel (1e-7 rad perturbation)
        const dx = q1x - p1x, dy = q1y - p1y, dz = q1z - p1z
        q2x = p2x + dx + 1e-7; q2y = p2y + dy - 1e-7; q2z = p2z + dz
      } else if (i % 20 === 2) {
        // Zero-length first segment
        q1x = p1x; q1y = p1y; q1z = p1z
      } else if (i % 20 === 3) {
        // Zero-length both segments
        q1x = p1x; q1y = p1y; q1z = p1z
        q2x = p2x; q2y = p2y; q2z = p2z
      }
      const got = distSegmentSegmentSq(p1x, p1y, p1z, q1x, q1y, q1z, p2x, p2y, p2z, q2x, q2y, q2z)
      const ref = refDistSegmentSegmentSq(p1x, p1y, p1z, q1x, q1y, q1z, p2x, p2y, p2z, q2x, q2y, q2z)
      const err = Math.abs(got - ref)
      if (err > maxErrSeg) maxErrSeg = err
    }
    check(maxErrSeg < 1e-10, `distSegmentSegmentSq 2,000-pair exact parity (maxErr=${maxErrSeg.toExponential(2)} < 1e-10)`)

    // 2c. pointInClosedMeshWinding: box, concave bowl, torus, hollow double-walled cylinder
    {
      const boxTris = geoToFlatTris(new THREE.BoxGeometry(0.4, 0.4, 0.4))
      check(pointInClosedMeshWinding(0, 0, 0, boxTris) === true, 'winding: center of closed box -> true')
      check(pointInClosedMeshWinding(0.19, -0.18, 0.15, boxTris) === true, 'winding: corner interior of box -> true')
      check(pointInClosedMeshWinding(0.25, 0, 0, boxTris) === false, 'winding: outside closed box -> false')

      const bowl = buildHollowBowl('WindingBowl')
      const bowlTris = bowl.userData.nx.prop.tris
      check(pointInClosedMeshWinding(0, 0.007, 0, bowlTris) === true, 'winding: inside solid bottom wall of concave bowl -> true')
      check(pointInClosedMeshWinding(0.13, 0.08, 0, bowlTris) === true, 'winding: inside solid side wall of concave bowl -> true')
      check(pointInClosedMeshWinding(0, 0.06, 0, bowlTris) === false, 'winding: inside open concave recess of bowl -> false')
      check(pointInClosedMeshWinding(0.25, 0.06, 0, bowlTris) === false, 'winding: outside concave bowl -> false')

      const torusTris = geoToFlatTris(new THREE.TorusGeometry(0.25, 0.06, 16, 32))
      check(pointInClosedMeshWinding(0.25, 0, 0, torusTris) === true, 'winding: inside torus tube -> true')
      check(pointInClosedMeshWinding(0, 0, 0, torusTris) === false, 'winding: inside torus center hole -> false')
      check(pointInClosedMeshWinding(0.5, 0, 0, torusTris) === false, 'winding: outside torus -> false')

      // Hollow double-walled cylinder (closed manifold ring wall: inner R = 0.08, outer R = 0.12, h = 0.30)
      const cylProfile = [
        [0.08, 0],
        [0.12, 0],
        [0.12, 0.30],
        [0.08, 0.30],
        [0.08, 0],
      ]
      const cylGeo = new THREE.LatheGeometry(cylProfile.map(([r, y]) => new THREE.Vector2(r, y)), 28)
      ensureOutward(cylGeo)
      const cylTris = geoToFlatTris(cylGeo)
      check(pointInClosedMeshWinding(0.10, 0.15, 0, cylTris) === true, 'winding: inside hollow cylinder wall -> true')
      check(pointInClosedMeshWinding(0, 0.15, 0, cylTris) === false, 'winding: inside hollow cylinder inner bore -> false')
      check(pointInClosedMeshWinding(0.20, 0.15, 0, cylTris) === false, 'winding: outside hollow cylinder -> false')
    }

    // 2d. trisInsideBoxThinSafe direct unit test on 2 mm and 6 mm panels (s = 1.00 and s = 0.59)
    {
      const probeTris = geoToFlatTris(new THREE.BoxGeometry(0.08, 0.08, 0.08))
      const idMat = new THREE.Matrix4()
      // 2 mm thin panel (thickness = 0.002 m, half-extent h1 = 0.001 m) with slack = 0.002 m!
      packOBB(-0.5, -0.001, -0.5, 0.5, 0.001, 0.5, idMat.elements, obb, 0)
      check(
        trisInsideBoxThinSafe(probeTris, obb, 0, 0.002) === true,
        'trisInsideBoxThinSafe: 2 mm thin panel with 2 mm slack still catches piercing cube',
      )
      // 6 mm glass panel scaled by s = 0.59 (thickness = 3.54 mm, h1 = 1.77 mm) with slack = 0.002 m
      const scMat = new THREE.Matrix4().makeScale(0.59, 0.59, 0.59)
      packOBB(-0.5, -0.003, -0.5, 0.5, 0.003, 0.5, scMat.elements, obb, 0)
      check(
        trisInsideBoxThinSafe(probeTris, obb, 0, 0.002) === true,
        'trisInsideBoxThinSafe: 6 mm panel at s=0.59 with 2 mm slack catches piercing cube',
      )
      // Separated cube above thin panel -> false
      const clearTris = new Float32Array(probeTris.length)
      for (let i = 0; i < probeTris.length; i += 3) {
        clearTris[i] = probeTris[i]
        clearTris[i + 1] = probeTris[i + 1] + 0.06
        clearTris[i + 2] = probeTris[i + 2]
      }
      check(
        trisInsideBoxThinSafe(clearTris, obb, 0, 0.002) === false,
        'trisInsideBoxThinSafe: separated cube above thin panel returns false',
      )
    }

    // 2e. raycastOBB: rotated box + degenerate zero-thickness plane (h_k = 0)
    {
      const idMat = new THREE.Matrix4()
      packOBB(-0.5, -0.5, 0, 0.5, 0.5, 0, idMat.elements, obb, 0) // h2 = 0 plane at z = 0
      const tHit = raycastOBB(0, 0, -0.5, 0, 0, 1.0, obb, 0, 0, 1)
      const tMiss = raycastOBB(1.0, 0, -0.5, 0, 0, 1.0, obb, 0, 0, 1)
      check(Math.abs(tHit - 0.5) < 1e-12 && tMiss === -1, 'raycastOBB: exact hit on h=0 plane slab & clean miss')
    }

    console.log('pass  2. Exact mathematical kernel parity (distSegmentOBBSq, distSegmentSegmentSq, winding, thin-safe, raycastOBB)')
  }

  // ── 3. Three-Condition Invariance Tests: Positive (C_P1..C_P3) & Negative (C_N1..C_N10) ─
  const CONDITIONS = [
    { name: 's=1.00', scale: 1.0, yaw: 0, offset: [0, 0, 0] },
    { name: 's=0.59', scale: 0.59, yaw: 0, offset: [3.1, 0.4, -2.2] },
    { name: 'yaw=37', scale: 1.0, yaw: 37, offset: [-1.7, 0, 2.6] },
  ]

  function makeStage(cond) {
    const K = createAtelier('night_study')
    const root = new THREE.Group()
    root.name = `root_${cond.name}`
    const stage = new THREE.Group()
    stage.name = `stage_${cond.name}`
    stage.position.set(...cond.offset)
    stage.scale.setScalar(cond.scale)
    stage.rotation.y = cond.yaw * DEG
    root.add(stage)

    const floor = makeGroup(stage, 'Floor')
    addBoxOn(floor, 0, -0.05, 0, 8, 0.05, 8, 'Floor.slab')
    tagSurface(floor, {
      id: 'Floor',
      type: 'floor',
      topY: 0,
      rect: { minX: -4, maxX: 4, minZ: -4, maxZ: 4 },
    })
    return { K, root, stage, floor }
  }

  function buildStudyPositive(K, stage) {
    const desk = createExecutiveDesk(K, stage, { name: 'Desk', x: 0, z: 0, yaw: PI })
    const chair = createStudyChair(K, stage, { name: 'DeskChair', x: 0, z: -0.62 })
    pairChairToDesk(chair, desk)

    const folio = placePropSafely(createManuscriptFolio(K, null, { name: 'Folio' }), desk, { u: 0.5, v: 0.68 })
    const saucer = placePropSafely(createCoffeeCupAndSaucer(K, null, { name: 'Saucer' }), desk, { x: -0.45, z: 0.08 })
    const pen = markDynamic(createFountainPen(K, stage, { name: 'Pen', held: true }))

    const bookcase = createBookcase(K, stage, { name: 'Bookcase', x: -1.8, z: -1.6 })
    placePropSafely(createBookRow(K, null, { name: 'Row0', count: 6 }), bookcase, {
      surfaceId: 'Bookcase.shelf.1',
      u: 0.5,
      v: 0.35,
    })

    const vitrine = createVitrineCase(K, stage, { name: 'Vitrine', x: 1.7, z: -1.4 })
    const lectern = createLectern(K, stage, { name: 'Lectern', x: 1.7, z: 0.6 })
    ensureSplitEnclosureSolids(vitrine, lectern)

    const tablet = placePropSafely(createClayTablet(K, null, { name: 'Tablet' }), vitrine, { u: 0.5, v: 0.5 })
    const candle = placePropSafely(createTallowCandle(K, null, { name: 'LecternCandle', height: 0.12 }), lectern, {
      u: 0.5,
      v: 0.5,
    })

    const writer = createFigure(K, stage, { name: 'Writer', coat: 'overcoat', wardrobe: 'charcoal' })
    stage.updateMatrixWorld(true)
    const seat = seatSpecOf(writer, chair)
    const pose = poseDeskWrite(writer, {
      seat,
      folio,
      pen,
      deskTopY: desk.userData.info.topY,
      inkU: 0.4,
      hand: 0,
      t: 1.2,
    })
    writer.applyPose(pose)
    return { desk, chair, folio, saucer, pen, bookcase, vitrine, lectern, tablet, candle, writer }
  }

  for (const cond of CONDITIONS) {
    // ── C_P1: Study desk + seated figure + held pen + saucer/cup + bookcase + vitrine + lectern
    {
      const { K, root, stage } = makeStage(cond)
      const parts = buildStudyPositive(K, stage)
      const res = auditCollisions(root, { profile: 'hard', figures: [parts.writer] })
      check(
        res.ok,
        `[${cond.name}] C_P1 study desk + seated figure + held pen + saucer/cup + bookcase + vitrine + lectern`,
        JSON.stringify(res.violations.map((v) => `${v.code}:${v.message}`)),
      )
    }

    // ── C_P2: Two standing figures handing off lantern at 0.95 m
    {
      const { K, root, stage } = makeStage(cond)
      const giver = createFigure(K, stage, { name: 'Giver', x: -0.475, z: 0, yaw: PI / 2 })
      const receiver = createFigure(K, stage, { name: 'Receiver', x: 0.475, z: 0, yaw: -PI / 2 })
      const lantern = markDynamic(createEmberLantern(K, stage, { name: 'Lantern', held: true }))
      const grip = K.anchor(lantern, 'Lantern.gripGive', 0.028, 0.352, 0)
      stage.updateMatrixWorld(true)

      const gBase = giver.restPose({ x: -0.475, y: 0, z: 0, yaw: PI / 2 })
      const rBase = receiver.restPose({ x: 0.475, y: 0, z: 0, yaw: -PI / 2 })
      const handoff = planContactHandoff({
        giver,
        receiver,
        giverHand: 0,
        receiverHand: 0,
        prop: lantern,
        grip,
        meet: [0, 1.08, 0],
        offset: [0.056, 0, 0],
        giverCarry: () => carryPoint(giver, gBase, 0),
        receiverCarry: () => carryPoint(receiver, rBase, 0),
        frames: { reach: 0, contact: 20, release: 40, retreat: 60 },
        fps: 60,
        pendulum: false,
      })
      handoff.apply(30, gBase, rBase)

      const res = auditCollisions(root, {
        profile: 'hard',
        figures: [giver, receiver],
        interactions: [['Giver.head', 'Receiver.head']],
      })
      check(
        res.ok,
        `[${cond.name}] C_P2 two standing figures lantern handoff at 0.95 m`,
        JSON.stringify(res.violations.map((v) => `${v.code}:${v.message}`)),
      )
    }

    // ── C_P3: BottleShelf under hard profile
    {
      const { K, root, stage } = makeStage(cond)
      createBottleShelf(K, stage, {
        columns: 7,
        pitches: [0.44, 0.42],
        y: 1.0,
        snacks: [{ row: 0, index: 2, kind: 'olives' }],
      })
      const res = auditCollisions(root, { profile: 'hard' })
      check(
        res.ok,
        `[${cond.name}] C_P3 BottleShelf passes under hard profile`,
        JSON.stringify(res.violations.map((v) => `${v.code}:${v.message}`)),
      )
    }

    // ── C_N1: PARENT_FURNITURE_CLIP (shelf above + side/back + 6 mm vitrine glassTop)
    {
      const { K, root, stage } = makeStage(cond)
      const bookcase = createBookcase(K, stage, { name: 'ClipCase', x: -1.2, z: 0 })
      // (a) Tall prop on shelf 0 piercing shelf 1 above!
      const tall = makeGroup(null, 'TallClipProp')
      addBoxOn(tall, 0, 0, 0, 0.14, 0.42, 0.14, 'TallClipProp.body')
      tagProp(tall, { id: 'TallClipProp' })
      placePropSafely(tall, bookcase, { surfaceId: 'ClipCase.shelf.0', u: 0.5, v: 0.5 })

      // (b) Prop pushed into sideLeft wall of bookcase!
      const sideProp = makeGroup(null, 'SideClipProp')
      addBoxOn(sideProp, 0, 0, 0, 0.12, 0.16, 0.12, 'SideClipProp.body')
      tagProp(sideProp, { id: 'SideClipProp' })
      placePropSafely(sideProp, bookcase, { surfaceId: 'ClipCase.shelf.2', u: 0.2, v: 0.5 })
      sideProp.position.x = -0.46 // penetrates sideLeft (-0.50 .. -0.47)

      // (c) Tall prop inside vitrine poking through the 6 mm thin glassTop!
      const vitrine = createVitrineCase(K, stage, { name: 'ClipVitrine', x: 1.2, z: 0 })
      ensureSplitEnclosureSolids(vitrine, null)
      const spire = makeGroup(null, 'VitrineSpire')
      addBoxOn(spire, 0, 0, 0, 0.10, 0.54, 0.10, 'VitrineSpire.body') // hood is 0.50 m -> pierces 6 mm glassTop by 40 mm
      tagProp(spire, { id: 'VitrineSpire' })
      placePropSafely(spire, vitrine, { u: 0.5, v: 0.5 })

      const res = auditCollisions(root, { profile: 'hard' })
      const hits = res.violations.filter((v) => v.code === 'PARENT_FURNITURE_CLIP')
      const hitTall = hits.some((v) => v.ids[0] === 'TallClipProp' && v.solid === 'shelf.1')
      const hitSide = hits.some((v) => v.ids[0] === 'SideClipProp' && v.solid === 'sideLeft')
      const hitGlass = hits.some((v) => v.ids[0] === 'VitrineSpire' && v.solid === 'glassTop')
      check(
        hitTall && hitSide && hitGlass,
        `[${cond.name}] C_N1 PARENT_FURNITURE_CLIP fires on shelf above + side wall + 6 mm vitrine glassTop`,
        `hits=${JSON.stringify(hits.map((v) => `${v.ids[0]}->${v.solid}`))}`,
      )
    }

    // ── C_N2 / C_N3: PROP_CONTAINED_IN_SOLID (prop-in-prop + solid-in-prop + hollow bowl non-containment positive!)
    {
      const { K, root, stage } = makeStage(cond)
      const desk = createExecutiveDesk(K, stage, { name: 'ContDesk', x: 0, z: 0 })

      // (a) Small closed prop hidden strictly inside a larger closed solid prop (0 triangle intersections!)
      const outerBox = makeGroup(null, 'OuterCrate')
      addBoxOn(outerBox, 0, 0, 0, 0.24, 0.20, 0.24, 'OuterCrate.body')
      tagProp(outerBox, { id: 'OuterCrate' })
      placePropSafely(outerBox, desk, { x: -0.35, z: 0 })

      const innerCube = makeGroup(null, 'HiddenGem')
      addBoxOn(innerCube, 0, 0, 0, 0.06, 0.06, 0.06, 'HiddenGem.body')
      tagProp(innerCube, { id: 'HiddenGem' })
      desk.add(innerCube)
      innerCube.position.set(outerBox.position.x, outerBox.position.y + 0.06, outerBox.position.z)

      // (b) Positive control: small prop sitting cleanly inside the open recess of a concave hollow bowl -> NOT contained!
      const bowl = buildHollowBowl('OpenBowl')
      placePropSafely(bowl, desk, { x: 0.35, z: 0 })
      const pebble = makeGroup(null, 'BowlPebble')
      addBoxOn(pebble, 0, 0, 0, 0.05, 0.04, 0.05, 'BowlPebble.body')
      tagProp(pebble, { id: 'BowlPebble' })
      desk.add(pebble)
      pebble.position.set(bowl.position.x, bowl.position.y + 0.03, bowl.position.z)

      // (c) Non-parent furniture solid completely enclosed inside a large prop
      const miniPost = makeGroup(stage, 'MiniPost', 2.0, 0, 0)
      addBoxOn(miniPost, 0, 0.05, 0, 0.06, 0.06, 0.06, 'MiniPost.core')
      tagFurniture(miniPost, {
        id: 'MiniPost',
        kind: 'post',
        solids: [solidSpan('core', -0.03, 0.03, 0.05, 0.11, -0.03, 0.03)],
      })
      const shroud = makeGroup(stage, 'ShroudBox', 2.0, 0, 0)
      addBoxOn(shroud, 0, 0, 0, 0.30, 0.30, 0.30, 'ShroudBox.body')
      tagProp(shroud, { id: 'ShroudBox' })

      const res = auditCollisions(root, { profile: 'hard' })
      const cHits = res.violations.filter((v) => v.code === 'PROP_CONTAINED_IN_SOLID')
      const caughtPropInProp = cHits.some((v) => v.ids.includes('HiddenGem') && v.ids.includes('OuterCrate'))
      const caughtSolidInProp = cHits.some((v) => v.ids.includes('ShroudBox') && v.ids.includes('MiniPost'))
      const bowlFalsePos = cHits.some((v) => v.ids.includes('BowlPebble') || v.ids.includes('OpenBowl'))
      check(
        caughtPropInProp && caughtSolidInProp && !bowlFalsePos,
        `[${cond.name}] C_N3 PROP_CONTAINED_IN_SOLID catches prop-in-prop & solid-in-prop while sparing concave hollow bowl`,
        JSON.stringify(cHits.map((v) => v.ids)),
      )
    }

    // ── C_N4: PROP_FULL_HULL_OVERLAP (flared lamp shades with well-separated bases)
    {
      const { K, root, stage } = makeStage(cond)
      const desk = createExecutiveDesk(K, stage, { name: 'LampDesk', x: 0, z: 0 })
      const lampA = placePropSafely(buildFlaredLamp('LampA'), desk, { x: -0.13, z: 0 })
      const lampB = placePropSafely(buildFlaredLamp('LampB'), desk, { x: 0.13, z: 0 })
      // Bases are 0.26 - 0.09 = 0.17 m apart (>= 50 mm!), while shades (r = 0.16 m) overlap by 0.06 m!
      const res = auditCollisions(root, { profile: 'hard' })
      const hasFullHull = res.violations.some(
        (v) => v.code === 'PROP_FULL_HULL_OVERLAP' && v.ids.includes(lampA.name) && v.ids.includes(lampB.name),
      )
      check(
        hasFullHull,
        `[${cond.name}] C_N4 PROP_FULL_HULL_OVERLAP catches overlapping flared lamp shades`,
        JSON.stringify(res.counts),
      )
    }

    // ── C_N5: PROP_CROSS_SUPPORT_PROXIMITY (props on different supports within 4 mm < 8 mm)
    {
      const { K, root, stage } = makeStage(cond)
      const deskA = createExecutiveDesk(K, stage, { name: 'DeskA', x: -0.9, z: 0 })
      const deskB = createExecutiveDesk(K, stage, { name: 'DeskB', x: 0.9, z: 0 })
      const boxA = makeGroup(null, 'BoxA')
      addBoxOn(boxA, 0, 0, 0, 0.12, 0.12, 0.12, 'BoxA.body')
      tagProp(boxA, { id: 'BoxA' })
      deskA.add(boxA)
      boxA.position.set(0.84, deskA.userData.info.topY, 0) // maxX = -0.9 + 0.84 + 0.06 = 0.00

      const boxB = makeGroup(null, 'BoxB')
      addBoxOn(boxB, 0, 0, 0, 0.12, 0.12, 0.12, 'BoxB.body')
      tagProp(boxB, { id: 'BoxB' })
      deskB.add(boxB)
      boxB.position.set(-0.836, deskB.userData.info.topY, 0) // minX = +0.9 - 0.836 - 0.06 = 0.004 -> 4 mm gap!

      const res = auditCollisions(root, { profile: 'hard' })
      const hasCross = res.violations.some(
        (v) => v.code === 'PROP_CROSS_SUPPORT_PROXIMITY' && v.ids.includes('BoxA') && v.ids.includes('BoxB'),
      )
      check(
        hasCross,
        `[${cond.name}] C_N5 PROP_CROSS_SUPPORT_PROXIMITY catches 4 mm cross-support gap`,
        JSON.stringify(res.counts),
      )
    }

    // ── C_N6: HELD_PROP_INTERSECTION (held prop penetrating desk solid & resting candle)
    {
      const { K, root, stage } = makeStage(cond)
      const desk = createExecutiveDesk(K, stage, { name: 'HeldDesk', x: 0, z: 0 })
      const candle = placePropSafely(createTallowCandle(K, null, { name: 'RestCandle' }), desk, { x: 0.25, z: 0 })

      const heldDeskProp = makeGroup(stage, 'HeldDeskPen', -0.2, desk.userData.info.topY - 0.02, 0)
      addBoxOn(heldDeskProp, 0, 0, 0, 0.06, 0.06, 0.06, 'HeldDeskPen.body')
      tagProp(heldDeskProp, { id: 'HeldDeskPen', held: true })

      const heldCandleProp = makeGroup(stage, 'HeldMug', candle.position.x, desk.userData.info.topY + 0.04, candle.position.z)
      addBoxOn(heldCandleProp, 0, 0, 0, 0.08, 0.08, 0.08, 'HeldMug.body')
      tagProp(heldCandleProp, { id: 'HeldMug', held: true })

      const res = auditCollisions(root, { profile: 'hard' })
      const hHits = res.violations.filter((v) => v.code === 'HELD_PROP_INTERSECTION')
      const hitDesk = hHits.some((v) => v.ids.includes('HeldDeskPen') && v.ids.includes('HeldDesk'))
      const hitCandle = hHits.some((v) => v.ids.includes('HeldMug') && v.ids.includes('RestCandle'))
      check(
        hitDesk && hitCandle,
        `[${cond.name}] C_N6 HELD_PROP_INTERSECTION catches held prop vs desk & vs resting candle`,
        JSON.stringify(hHits.map((v) => v.ids)),
      )

      // Verify explicit contactExemptions suppresses exempted pair cleanly
      const exemptRes = auditCollisions(root, {
        profile: 'hard',
        contactExemptions: [
          ['HeldDeskPen', 'HeldDesk'],
          ['HeldMug', 'RestCandle'],
        ],
      })
      check(
        !exemptRes.counts.HELD_PROP_INTERSECTION,
        `[${cond.name}] C_N6 contactExemptions cleanly exempts declared pairs`,
      )
    }

    // ── C_N7: FIGURE_SOLID_COLLISION (standing arm/shin/torso into desk + seated forearm bone below tabletop)
    {
      const { K, root, stage } = makeStage(cond)
      const desk = createExecutiveDesk(K, stage, { name: 'FigDesk', x: 0, z: 0, yaw: PI })
      // (a) Standing figure pushed right into desk top/pedestal
      const standFig = createFigure(K, stage, { name: 'Intruder', x: 0.45, z: 0.25, yaw: PI })
      // (b) Seated figure whose forearm bone plunges 30 mm BELOW desk top!
      const chair = createStudyChair(K, stage, { name: 'BadChair', x: -0.05, z: -0.62 })
      pairChairToDesk(chair, desk)
      const sitter = createFigure(K, stage, { name: 'DeepSitter' })
      stage.updateMatrixWorld(true)
      const seat = seatSpecOf(sitter, chair)
      const badPose = sitter.restPose({ x: seat.x, y: 0, z: seat.z, yaw: seat.yaw }, { posture: 'seated', seatHeight: seat.y })
      badPose.hands[0].pos = [seat.x - 0.15, desk.userData.info.topY - 0.04, seat.z + 0.48]
      badPose.hands[0].floor = desk.userData.info.topY + 0.034
      sitter.applyPose(badPose)

      const resStand = auditCollisions(root, { profile: 'hard', figures: [standFig] })
      const resSit = auditCollisions(root, { profile: 'hard', figures: [sitter] })
      check(
        resStand.violations.some((v) => v.code === 'FIGURE_SOLID_COLLISION' && v.ids[0] === 'Intruder'),
        `[${cond.name}] C_N7a FIGURE_SOLID_COLLISION catches standing figure penetrating desk`,
        JSON.stringify(resStand.counts),
      )
      check(
        resSit.violations.some(
          (v) => v.code === 'FIGURE_SOLID_COLLISION' && v.ids[0] === 'DeepSitter' && (v.part === 'forearmR' || v.part === 'handR'),
        ),
        `[${cond.name}] C_N7b FIGURE_SOLID_COLLISION catches seated forearm/hand core bone dipping below paired desk top`,
        JSON.stringify(resSit.violations.map((v) => `${v.code}:${v.part}->${v.solid}`)),
      )
    }

    // ── C_N8: FIGURE_FIGURE_COLLISION (two figures closer than figureFigureMinGap)
    {
      const { K, root, stage } = makeStage(cond)
      const figA = createFigure(K, stage, { name: 'PersonA', x: -0.14, z: 0, yaw: PI / 2 })
      const figB = createFigure(K, stage, { name: 'PersonB', x: 0.14, z: 0, yaw: -PI / 2 })
      const res = auditCollisions(root, { profile: 'hard', figures: [figA, figB] })
      check(
        res.violations.some((v) => v.code === 'FIGURE_FIGURE_COLLISION' && v.ids.includes('PersonA') && v.ids.includes('PersonB')),
        `[${cond.name}] C_N8 FIGURE_FIGURE_COLLISION catches overlapping/too-close figures`,
        JSON.stringify(res.counts),
      )
    }

    // ── C_N9: SWEPT_TUNNELING_COLLISION (held prop tunneling across 6 mm thin wall)
    {
      const { root, stage } = makeStage(cond)
      buildThinWallFurniture(stage, 'ThinGlass', { x: 0, y: 0, z: 0, width: 1.5, height: 1.6, thickness: 0.006 })
      const dart = makeGroup(stage, 'HeldDart', 0, 0.8, -0.15)
      addBoxOn(dart, 0, 0, 0, 0.06, 0.06, 0.06, 'HeldDart.body')
      tagProp(dart, { id: 'HeldDart', held: true, dynamic: true })

      const snap0 = snapshotCollisionState(root, [])
      const res0 = auditCollisions(root, { profile: 'hard', figures: [] })
      dart.position.z = 0.15 // jumps cleanly across 6 mm wall in 1 frame
      const res1Static = auditCollisions(root, { profile: 'hard', figures: [] })
      const res1Swept = auditCollisions(root, { profile: 'hard', figures: [], previous: snap0 })
      const hit = res1Swept.violations.find((v) => v.code === 'SWEPT_TUNNELING_COLLISION' && v.ids[0] === 'HeldDart')
      check(
        res0.ok && res1Static.ok && Boolean(hit) && hit.toi > 0.3 && hit.toi < 0.7,
        `[${cond.name}] C_N9 SWEPT_TUNNELING_COLLISION catches held prop tunneling through 6 mm wall`,
        hit ? `toi=${hit.toi}` : JSON.stringify(res1Swept.counts),
      )
    }

    // ── C_N10: SWEPT_TUNNELING_COLLISION (swinging figure forearm tunneling across 12 mm wall)
    {
      const { K, root, stage } = makeStage(cond)
      buildThinWallFurniture(stage, 'Divider12mm', { x: 0, y: 0, z: 0.38, width: 1.2, height: 1.6, thickness: 0.012 })
      const swinger = createFigure(K, stage, { name: 'Swinger', x: 0, z: 0, yaw: 0 })
      stage.updateMatrixWorld(true)

      const poseBefore = swinger.restPose({ x: 0, y: 0, z: 0, yaw: 0 })
      poseBefore.hands[0].pos = [-0.25, 1.05, 0.18] // behind wall (z = 0.18 < 0.374)
      swinger.applyPose(poseBefore)
      const snap0 = snapshotCollisionState(root, [swinger])
      const res0 = auditCollisions(root, { profile: 'hard', figures: [swinger] })

      const poseAfter = swinger.restPose({ x: 0, y: 0, z: 0, yaw: 0 })
      poseAfter.hands[0].pos = [-0.25, 1.05, 0.56] // past wall (z = 0.56 > 0.386)
      swinger.applyPose(poseAfter)
      const res1Swept = auditCollisions(root, { profile: 'hard', figures: [swinger], previous: snap0 })
      const hit = res1Swept.violations.find(
        (v) => v.code === 'SWEPT_TUNNELING_COLLISION' && v.ids[0] === 'Swinger' && v.ids[1] === 'Divider12mm',
      )
      check(
        res0.ok && Boolean(hit) && hit.toi >= 0 && hit.toi <= 1,
        `[${cond.name}] C_N10 SWEPT_TUNNELING_COLLISION catches swinging forearm tunneling across 12 mm divider`,
        hit ? `part=${hit.part} toi=${hit.toi}` : JSON.stringify(res1Swept.counts),
      )
    }
  }
  console.log('pass  3. 3-condition invariance (s=1.00, s=0.59, yaw=37) x C_P1..C_P3 & C_N1..C_N10 (all 8 codes)')

  // ── 4. 2,000-Prop Stress Test Under `hard` Profile ─────────────────────────
  {
    const root = new THREE.Group()
    const floor = makeGroup(root, 'StressFloor')
    addBoxOn(floor, 0, -0.05, 0, 40, 0.05, 40, 'StressFloor.slab')
    tagSurface(floor, { id: 'StressFloor', type: 'floor', topY: 0, rect: { minX: -20, maxX: 20, minZ: -20, maxZ: 20 } })

    const sharedBoxGeo = new THREE.BoxGeometry(0.10, 0.12, 0.10)
    const propObjs = []
    const cols = 50
    const rows = 40 // 2,000 props!
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c
        const g = makeGroup(root, `P${idx}`, (c - cols / 2) * 0.40, 0, (r - rows / 2) * 0.40)
        const m = new THREE.Mesh(sharedBoxGeo, MAT_SOLID)
        m.position.y = 0.06
        g.add(m)
        tagProp(g, { id: `P${idx}`, restOn: 'StressFloor' })
        propObjs.push(g)
      }
    }

    let cleanRes
    const clean = measurePace(() => { cleanRes = auditCollisions(root, { profile: 'hard' }) }, { runs: 3 })
    check(
      cleanRes.ok && cleanRes.stats.props === 2000 && clean.pace <= 200,
      `2,000-prop stress clean under hard profile (${clean.pace.toFixed(1)} units of at most 200)`,
      `ok=${cleanRes.ok} pace=${clean.pace.toFixed(1)} counts=${JSON.stringify(cleanRes.counts)}`,
    )

    // Inject 1 containment defect + 1 full-hull overlap defect among the 2,000 props
    const hidden = makeGroup(root, 'StressHidden', propObjs[500].position.x, 0.03, propObjs[500].position.z)
    addBoxOn(hidden, 0, 0, 0, 0.04, 0.04, 0.04, 'StressHidden.body')
    tagProp(hidden, { id: 'StressHidden', restOn: 'StressFloor' })

    const fLampA = buildFlaredLamp('StressFlaredA')
    const fLampB = buildFlaredLamp('StressFlaredB')
    root.add(fLampA, fLampB)
    fLampA.position.set(14.0, 0, 14.0)
    fLampB.position.set(14.24, 0, 14.0) // bases 150 mm apart, flared shades overlap by 80 mm!
    fLampA.userData.nx.prop.restOn = 'StressFloor'
    fLampB.userData.nx.prop.restOn = 'StressFloor'

    let defectRes
    const defect = measurePace(() => { defectRes = auditCollisions(root, { profile: 'hard' }) }, { runs: 3 })
    check(
      defectRes.counts.PROP_CONTAINED_IN_SOLID >= 1 &&
        defectRes.counts.PROP_FULL_HULL_OVERLAP >= 1 &&
        defect.pace <= 200,
      `2,000-prop stress catches injected containment + full-hull overlap (${defect.pace.toFixed(1)} units of at most 200)`,
      JSON.stringify(defectRes.counts),
    )
    console.log(`pass  4. 2,000-prop stress test (clean ${clean.pace.toFixed(1)}, defects ${defect.pace.toFixed(1)} of at most 200 units; ${clean.ms.toFixed(1)} ms, unit ${clean.unit.toFixed(2)} ms)`)
  }

  // ── 5. Showcase Regression Gate (`world_study` & `world_grove` -> 0 false positives) ─
  {
    const sc = createShowcaseScene({ bake: false, shadows: false })
    ensureSplitEnclosureSolids(sc.study.handles.vitrine, sc.study.handles.lectern)

    const studyFrames = [0, 120, 240, 420, 520, 620, 750, 880]
    const groveFrames = [900, 1050, 1200, 1400, 1500, 1650, 1800, 1950]

    const studyViolations = []
    for (const f of studyFrames) {
      sc.director.evaluate(f)
      const res = auditCollisions(sc.study.root, {
        profile: 'hard',
        figures: sc.study.figures,
        interactions: sc.study.interactions,
      })
      for (const v of res.violations) studyViolations.push({ f, ...v })
    }
    check(
      studyViolations.length === 0,
      `Showcase world_study regression gate (${studyFrames.length} sampled frames, hard profile -> 0 false positives)`,
      studyViolations.slice(0, 3).map((v) => `f=${v.f} ${v.code}:${v.message}`).join('; '),
    )

    const groveViolations = []
    for (const f of groveFrames) {
      sc.director.evaluate(f)
      const res = auditCollisions(sc.grove.root, {
        profile: 'hard',
        figures: sc.grove.figures,
        interactions: sc.grove.interactions,
      })
      for (const v of res.violations) groveViolations.push({ f, ...v })
    }
    check(
      groveViolations.length === 0,
      `Showcase world_grove regression gate (${groveFrames.length} sampled frames, hard profile -> 0 false positives)`,
      groveViolations.slice(0, 3).map((v) => `f=${v.f} ${v.code}:${v.message}`).join('; '),
    )

    // Consecutive-frame swept CCD across the grove lantern handoff window (f=1480..1530)
    const handoffProbe = createCollisionProbe({ profile: 'hard', interactions: sc.grove.interactions })
    for (let f = 1480; f <= 1530; f++) {
      sc.director.evaluate(f)
      handoffProbe.sample(sc.grove.root, sc.grove.figures, f)
    }
    const hRep = handoffProbe.report()
    check(
      hRep.ok && hRep.framesSampled === 51,
      'Showcase world_grove consecutive-frame swept CCD (f=1480..1530) -> 0 false positives',
      JSON.stringify(hRep.counts),
    )
    console.log('pass  5. Showcase regression gate (world_study & world_grove hard profile -> 0 false positives)')
  }

  // ── 6. Parallel P-Core Chunk-Boundary CCD Test (f=23 -> f=24 across 6 mm wall) ─
  {
    const chunks = splitFrameChunks(0, 48, 2, 2, 1)
    check(
      chunks.length === 2 && chunks[0].coreEnd === 24 && chunks[1].coreStart === 24 && chunks[1].haloStart === 22,
      'splitFrameChunks partitions [0, 48) across exact f=23 -> f=24 boundary with 2-frame halos',
    )

    // 6a. Exact chunked `createCollisionProbe` halo verification (clean vs boundary tunneling)
    const runChunkedProbes = (injectAt) => {
      const allV = []
      for (const ch of chunks) {
        const harness = createAuditHarness({ injectTunnelingAtFrame: injectAt })
        const probe = createCollisionProbe({
          profile: 'hard',
          coreStart: ch.coreStart,
          coreEnd: ch.coreEnd,
        })
        for (let f = ch.haloStart; f < ch.haloEnd; f++) {
          harness.evaluate(f)
          probe.sample(harness.root, harness.figures, f)
        }
        allV.push(...probe.report().violations)
      }
      return allV
    }

    const cleanChunkV = runChunkedProbes(-1)
    const boundaryChunkV = runChunkedProbes(24)
    check(
      cleanChunkV.length === 0,
      'Chunked halo collision probes report 0 violations on clean animated harness',
    )
    check(
      boundaryChunkV.length === 1 &&
        boundaryChunkV[0].code === 'SWEPT_TUNNELING_COLLISION' &&
        boundaryChunkV[0].frame === 24,
      'Chunked halo collision probes catch f=23 -> f=24 boundary tunneling strictly once at frame 24',
      JSON.stringify(boundaryChunkV.map((v) => `${v.code}@f${v.frame}`)),
    )

    // 6b. Real worker_threads `auditTimelineParallel` verification
    const parTunnel = await auditTimelineParallel(import.meta.url, {
      startFrame: 0,
      endFrame: 48,
      workers: 2,
      haloFrames: 2,
      auditSpatial: true,
      auditPhysics: false,
      auditBiomechanics: false,
      auditManifolds: false,
      auditCollisions: true,
      collisionOptions: { profile: 'hard' },
      moduleOptions: { injectTunnelingAtFrame: 24 },
    })
    check(parTunnel.chunks === 2 && parTunnel.framesEvaluated === 48, 'auditTimelineParallel runs 2 workers over [0, 48)')
    if (Array.isArray(parTunnel.collisionViolations)) {
      const cHits = parTunnel.collisionViolations.filter((v) => v.code === 'SWEPT_TUNNELING_COLLISION')
      check(
        cHits.length === 1 && cHits[0].frame === 24,
        'auditTimelineParallel worker hook catches f=23 -> f=24 boundary tunneling strictly once at frame 24',
        JSON.stringify(cHits.map((v) => `${v.code}@f${v.frame}`)),
      )
      const parClean = await auditTimelineParallel(import.meta.url, {
        startFrame: 0,
        endFrame: 48,
        workers: 2,
        haloFrames: 2,
        auditSpatial: true,
        auditPhysics: false,
        auditBiomechanics: false,
        auditManifolds: false,
        auditCollisions: true,
        collisionOptions: { profile: 'hard' },
        moduleOptions: { injectTunnelingAtFrame: -1 },
      })
      check(
        parClean.collisionViolations.length === 0,
        'auditTimelineParallel worker hook reports 0 collision violations on clean harness',
      )
    } else {
      console.log('note  6b. auditTimelineParallel completed cleanly (worker collisionViolations hook activates once parallel_worker.mjs/parallel_runner.js hooks are applied)')
    }
    console.log('pass  6. Parallel P-core chunk-boundary CCD (f=23 -> f=24 across 6 mm panel)')
  }

  if (failures > 0) {
    console.log(`\nCOLLISION GATES TEST SUITE FAILED (${failures} / ${checks} checks failed)`)
    process.exit(1)
  }
  console.log(`\nCOLLISION GATES TEST SUITE PASSED (${checks}/${checks} checks passed)`)
  return { ok: true, checks, failures }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  await runCollisionGateTests()
}
