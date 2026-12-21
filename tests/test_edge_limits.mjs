#!/usr/bin/env node
/**
 * NEngine Object Edge Limits & Safe Surface Placement Test Suite
 *
 * Verifies all 7 edge-limit domains across 3 coordinate-invariance conditions
 * (`s = 1.00`, `s = 0.59` + offset, `yaw = 37 deg` + offset) with positive and
 * negative controls:
 *   1. Bounded & wall-backed clearances + non-suppression (EDGE_PERCHED + OVERHANG_BREACH + COM_UNSTABLE)
 *   2. Ledge/shelf CoM stability & scaled open ledge corners
 *   3. Multi-tier stack ancestor overhang/CoM inheritance, bounded vitrine clip,
 *      composite stack CoM base tipping, and cyclic stackParentId guard
 *   4. Tilted (!upright) tall prop overhang & 3D CoM shift, self-tipping equilibrium,
 *      and non-uniform scale upright detection
 *   5. Round/circular (24-gon & tagSurface circle spec) and octagonal tables (0 false corners)
 *      + filleted rectangular desk macro-fillet corner recovery
 *   6. Furniture vs floor/dais edge limits (free edge, overhang, >50% pushed off dais)
 *   7. standard/strict/hard presets, height-aware minTipAngleDeg, sibling-aware
 *      placePropSafely({ avoidSiblings: true }), stackProp({ checkAncestor, clamp/strict }),
 *      and zero-duplication reference equality across edge_limits.js / spatial_audit.js / placement.js
 *
 * Run: node NEngine/tests/test_edge_limits.mjs
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { THREE } from '../src/core/three.js'
import { convexGap } from '../src/validation/geometry.js'
import { tagSurface, tagProp, tagFurniture } from '../src/validation/spatial_tags.js'
import * as edgeMod from '../src/validation/edge_limits.js'
import * as spatialMod from '../src/validation/spatial_audit.js'
import * as placementMod from '../src/library/placement.js'

const {
  EDGE_LIMIT_DEFAULTS,
  EDGE_TARGETS,
  EDGE_PRESETS,
  EDGE_SUBCODES,
  resolveEdgeLimits,
  extractSurfaceCorners,
  isMatrixUpright,
  auditEdgeLimits,
  resolveSurface,
  placePropSafely,
  stackProp,
} = edgeMod

const DEG = Math.PI / 180
const MAT = new THREE.MeshStandardMaterial({ color: 0x808080 })

const CONDITIONS = [
  { name: 's=1.00', scale: 1.0, yaw: 0, offset: [0, 0, 0] },
  { name: 's=0.59', scale: 0.59, yaw: 0, offset: [3.1, 0.4, -2.2] },
  { name: 'yaw=37', scale: 1.0, yaw: 37, offset: [-1.7, 0, 2.6] },
]

// ── Lightweight Self-Contained Builders ─────────────────────────────────────

function makeGroup(parent, name, x = 0, y = 0, z = 0, yaw = 0) {
  const g = new THREE.Group()
  g.name = name
  g.position.set(x, y, z)
  g.rotation.y = yaw
  if (parent) parent.add(g)
  return g
}

function addBoxOn(parent, x, yBot, z, w, h, d, name = 'box') {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), MAT)
  m.name = name
  m.position.set(x, yBot + h * 0.5, z)
  parent.add(m)
  return m
}

function addCylOn(parent, x, yBot, z, rBot, h, segs = 16, rTop = rBot, name = 'cyl') {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, h, segs), MAT)
  m.name = name
  m.position.set(x, yBot + h * 0.5, z)
  parent.add(m)
  return m
}

function makeStage(cond) {
  const root = new THREE.Group()
  const stage = new THREE.Group()
  stage.position.set(cond.offset[0], cond.offset[1], cond.offset[2])
  stage.scale.setScalar(cond.scale)
  stage.rotation.y = cond.yaw * DEG
  root.add(stage)
  return { root, stage }
}

function makeDesk(stage, { name = 'Desk', width = 1.6, depth = 0.8, topY = 0.76, edges = null } = {}) {
  const g = makeGroup(stage, name)
  addBoxOn(g, 0, topY - 0.04, 0, width, 0.04, depth, `${name}.top`)
  tagSurface(g, {
    id: `${name}.top`,
    type: 'desk',
    topY,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: edges || { minZ: 'free', maxZ: 'user_edge', minX: 'free', maxX: 'free' },
  })
  return g
}

function makeVitrine(stage, { name = 'Vitrine', width = 0.8, depth = 0.5, topY = 0.9 } = {}) {
  const g = makeGroup(stage, name)
  addBoxOn(g, 0, 0, 0, width, topY, depth, `${name}.base`)
  tagSurface(g, {
    id: `${name}.deck`,
    type: 'pedestal',
    topY,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { minZ: 'bounded', maxZ: 'bounded', minX: 'bounded', maxX: 'bounded' },
  })
  return g
}

function makeLedge(stage, { name = 'Ledge', width = 0.9, depth = 0.24, topY = 1.1 } = {}) {
  const g = makeGroup(stage, name)
  addBoxOn(g, 0, topY - 0.03, 0, width, 0.03, depth, `${name}.board`)
  tagSurface(g, {
    id: `${name}.top`,
    type: 'ledge',
    topY,
    rect: { minX: -width / 2, maxX: width / 2, minZ: -depth / 2, maxZ: depth / 2 },
    edges: { minZ: 'wall_backed', maxZ: 'free', minX: 'open_side', maxX: 'open_side' },
  })
  return g
}

function makeBoxProp(name, w, h, d, spec = {}) {
  const g = makeGroup(null, name)
  addBoxOn(g, 0, 0, 0, w, h, d, `${name}.body`)
  tagProp(g, { id: name, ...spec })
  return g
}

function makeOverhangProp(name, { baseW = 0.08, baseH = 0.04, topW = 0.24, topH = 0.06, stemH = 0.16 } = {}, spec = {}) {
  const g = makeGroup(null, name)
  addBoxOn(g, 0, 0, 0, baseW, baseH, baseW, `${name}.base`)
  addBoxOn(g, 0, baseH, 0, 0.02, stemH, 0.02, `${name}.stem`)
  addBoxOn(g, 0, baseH + stemH, 0, topW, topH, topW, `${name}.top`)
  tagProp(g, { id: name, ...spec })
  return g
}

function makeRegularPolygon(radius, segments) {
  return Array.from({ length: segments }, (_, i) => {
    const a = (i / segments) * Math.PI * 2
    return [Math.cos(a) * radius, Math.sin(a) * radius]
  })
}

function makeFilletedRectPolygon(width, depth, filletR, chordsPerCorner = 4) {
  const hx = width * 0.5
  const hz = depth * 0.5
  const r = filletR
  // CCW corners in XZ (+X right, +Z down -> positive area: bottom-right -> top-right -> top-left -> bottom-left?
  // Note: [[minX,minZ],[maxX,minZ],[maxX,maxZ],[minX,maxZ]] has positive polygonArea in geometry.js)
  const centers = [
    [hx - r, -hz + r, -Math.PI * 0.5, 0],            // (+X, -Z) corner
    [hx - r, hz - r, 0, Math.PI * 0.5],              // (+X, +Z) corner
    [-hx + r, hz - r, Math.PI * 0.5, Math.PI],       // (-X, +Z) corner
    [-hx + r, -hz + r, Math.PI, Math.PI * 1.5],      // (-X, -Z) corner
  ]
  const pts = []
  for (const [cx, cz, a0, a1] of centers) {
    for (let k = 0; k <= chordsPerCorner; k++) {
      const a = a0 + ((a1 - a0) * k) / chordsPerCorner
      pts.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r])
    }
  }
  return pts
}

function hasViolation(rep, code, subcode = null) {
  return rep.violations.some((v) => v.code === code && (subcode === null || v.subcode === subcode))
}

// ── Main Exported Test Suite ────────────────────────────────────────────────

export async function runEdgeLimitTests({ standalone = false } = {}) {
  let failures = 0
  let checks = 0
  const check = (ok, label, detail = '') => {
    checks++
    if (!ok) {
      failures++
      console.log(`  FAIL ${label}${detail ? ` :: ${detail}` : ''}`)
    }
    return ok
  }

  // Helper to run either auditEdgeLimits (always) and optionally spatial_audit when not standalone
  const auditBoth = (root, opts = {}) => {
    const edgeRep = auditEdgeLimits(root, opts)
    if (standalone) return edgeRep
    const fullRep = spatialMod.auditSceneSpatial(root, opts)
    return { edgeRep, fullRep }
  }

  // ── 1. Bounded & Wall-Backed Clearances + Non-Suppression ─────────────────
  console.log('=== 1. Bounded & Wall-Backed Clearances + Non-Suppression ===')
  for (const cond of CONDITIONS) {
    // Positive: prop inside bounded vitrine and near wall_backed desk edge
    {
      const { root, stage } = makeStage(cond)
      const vit = makeVitrine(stage, { name: 'Vit' })
      placePropSafely(makeBoxProp('Inside', 0.16, 0.12, 0.14), vit, { u: 0.5, v: 0.5 })
      const desk = makeDesk(stage, {
        name: 'WallDesk',
        edges: { minZ: 'wall_backed', maxZ: 'user_edge', minX: 'free', maxX: 'free' },
      })
      desk.position.x = 2.0
      placePropSafely(makeBoxProp('NearWall', 0.12, 0.10, 0.10), desk, { x: 0, z: -0.4 + 0.022 + 0.05 })
      const rep = auditEdgeLimits(root)
      check(rep.ok, `[${cond.name}] positive bounded + wall_backed passes cleanly`, JSON.stringify(rep.violations))
    }

    // Negative: bounded base + bounded overhang fire SIMULTANEOUSLY (non-suppression)
    {
      const { root, stage } = makeStage(cond)
      const vit = makeVitrine(stage, { name: 'Vit' })
      const p = placePropSafely(makeOverhangProp('Clipper', { baseW: 0.10, topW: 0.16 }), vit, { u: 0.5, v: 0.5 })
      // Push to +X bounded wall (maxX = +0.40): base right edge at 0.399 (1 mm < 4 mm), top right edge at 0.429 (-29 mm < 2 mm)
      p.position.x = 0.40 - 0.05 - 0.001
      const rep = auditEdgeLimits(root)
      check(
        hasViolation(rep, 'EDGE_PERCHED', EDGE_SUBCODES.bounded_base) &&
          hasViolation(rep, 'OVERHANG_BREACH', EDGE_SUBCODES.bounded_overhang),
        `[${cond.name}] bounded breach fires BOTH bounded_base and bounded_overhang without suppression`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }

    // Negative: wall_backed overhang while base clears wallBackedProp (15 mm)
    {
      const { root, stage } = makeStage(cond)
      const desk = makeDesk(stage, {
        name: 'WallDesk',
        edges: { minZ: 'wall_backed', maxZ: 'user_edge', minX: 'free', maxX: 'free' },
      })
      const p = placePropSafely(makeOverhangProp('WallShade', { baseW: 0.08, topW: 0.24 }), desk, { u: 0.5, v: 0.5 })
      // Base edge at -0.40 + 0.020 (20 mm >= 15 mm), shade edge at -0.40 - 0.060 (-60 mm < 2 mm)
      p.position.set(0, p.position.y, -0.40 + 0.020 + 0.04)
      const rep = auditEdgeLimits(root)
      check(
        !hasViolation(rep, 'EDGE_PERCHED') &&
          hasViolation(rep, 'OVERHANG_BREACH', EDGE_SUBCODES.wall_overhang),
        `[${cond.name}] wall_backed shade clip fires wall_overhang without false EDGE_PERCHED`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }

    // Negative: free-edge breach fires ALL THREE (EDGE_PERCHED + OVERHANG_BREACH + COM_UNSTABLE) simultaneously
    {
      const { root, stage } = makeStage(cond)
      const desk = makeDesk(stage, { name: 'Desk' })
      const p = placePropSafely(makeOverhangProp('Perched', { baseW: 0.08, topW: 0.16 }), desk, { u: 0.5, v: 0.5 })
      p.position.set(0, p.position.y, -0.40 + 0.03 + 0.04) // base 30 mm < 80, top -10 mm < 50, com 70 mm < 140
      const rep = auditEdgeLimits(root)
      check(
        hasViolation(rep, 'EDGE_PERCHED', EDGE_SUBCODES.edge_base) &&
          hasViolation(rep, 'OVERHANG_BREACH', EDGE_SUBCODES.edge_overhang) &&
          hasViolation(rep, 'COM_UNSTABLE', EDGE_SUBCODES.edge_com),
        `[${cond.name}] free-edge breach fires EDGE_PERCHED + OVERHANG_BREACH + COM_UNSTABLE simultaneously`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }

    // Negative: open-corner breach fires CORNER_EXCLUDED AND corner_com without suppression
    {
      const { root, stage } = makeStage(cond)
      const desk = makeDesk(stage, { name: 'Desk' })
      const p = placePropSafely(makeBoxProp('CornerBlock', 0.08, 0.08, 0.08), desk, { u: 0.5, v: 0.5 })
      // Place center at (0.8 - 0.125, -0.4 + 0.125): base 85 mm from both edges (>= 80), l2 = 0.120 < 0.140, comDist = 0.177 < 0.200
      p.position.set(0.8 - 0.125, p.position.y, -0.4 + 0.125)
      const rep = auditEdgeLimits(root)
      check(
        hasViolation(rep, 'CORNER_EXCLUDED', EDGE_SUBCODES.corner_l2) &&
          hasViolation(rep, 'COM_UNSTABLE', EDGE_SUBCODES.corner_com),
        `[${cond.name}] open corner fires CORNER_EXCLUDED and corner_com simultaneously`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }
  }

  // ── 2. Ledge/Shelf CoM Stability & Scaled Ledge Corners ───────────────────
  console.log('=== 2. Ledge/Shelf CoM Stability & Scaled Ledge Corners ===')
  for (const cond of CONDITIONS) {
    // Positive: centered prop on 0.24 m ledge passes cleanly
    {
      const { root, stage } = makeStage(cond)
      const ledge = makeLedge(stage, { name: 'Ledge', width: 0.9, depth: 0.24 })
      placePropSafely(makeBoxProp('LedgeItem', 0.08, 0.14, 0.08), ledge, { u: 0.5, v: 0.5 })
      const rep = auditEdgeLimits(root)
      check(rep.ok, `[${cond.name}] positive centered ledge prop passes`, JSON.stringify(rep.violations))
    }

    // Negative: ledge CoM instability (base passes 40 mm lip, CoM < 0.28 * 0.24 = 67.2 mm)
    {
      const { root, stage } = makeStage(cond)
      const ledge = makeLedge(stage, { name: 'Ledge', width: 0.9, depth: 0.24 })
      const p = placePropSafely(makeBoxProp('FrontHeavy', 0.08, 0.14, 0.06, { com: [0, 0.02] }), ledge, { u: 0.5, v: 0.5 })
      // maxZ = +0.12. Place center at z = 0.12 - 0.045 - 0.03 = 0.045 -> base inset = 45 mm >= 40 mm, com at 0.065 -> inset = 55 mm < 67.2 mm
      p.position.set(0, p.position.y, 0.12 - 0.045 - 0.03)
      const rep = auditEdgeLimits(root)
      check(
        !hasViolation(rep, 'EDGE_PERCHED') &&
          hasViolation(rep, 'COM_UNSTABLE', EDGE_SUBCODES.ledge_com),
        `[${cond.name}] ledge front-heavy prop triggers ledge_com without EDGE_PERCHED`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }

    // Negative: scaled ledge open corner (rL = min(0.140, max(0.060, 0.35 * 0.24)) = 0.084 m)
    {
      const { root, stage } = makeStage(cond)
      const ledge = makeLedge(stage, { name: 'Ledge', width: 0.9, depth: 0.24 })
      const p = placePropSafely(makeBoxProp('LedgeCorner', 0.06, 0.10, 0.06), ledge, { u: 0.5, v: 0.5 })
      // Corner (+0.45, +0.12): place base 65 mm from maxX and 42 mm from maxZ -> l2 = sqrt(0.065^2+0.042^2) = 0.0774 < 0.084
      p.position.set(0.45 - 0.065 - 0.03, p.position.y, 0.12 - 0.042 - 0.03)
      const rep = auditEdgeLimits(root)
      check(
        hasViolation(rep, 'CORNER_EXCLUDED', EDGE_SUBCODES.ledge_corner_l2),
        `[${cond.name}] ledge open corner triggers ledge_corner_l2`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }

    // Negative: scaled ledge corner chamfer (l2 >= 0.084 m, l1 < 0.200 * (0.084/0.140) = 0.120 m)
    {
      const { root, stage } = makeStage(cond)
      const ledge = makeLedge(stage, { name: 'Ledge', width: 0.9, depth: 0.24 })
      const p = placePropSafely(makeBoxProp('LedgeChamfer', 0.06, 0.10, 0.06), ledge, { u: 0.5, v: 0.5 })
      // Base 0.075 from maxX and 0.042 from maxZ -> l2 = sqrt(0.075^2+0.042^2) = 0.08596 >= 0.084, l1 = 0.117 < 0.120
      p.position.set(0.45 - 0.075 - 0.03, p.position.y, 0.12 - 0.042 - 0.03)
      const rep = auditEdgeLimits(root)
      check(
        hasViolation(rep, 'CORNER_CHAMFER_BREACH', EDGE_SUBCODES.ledge_corner_l1),
        `[${cond.name}] ledge corner chamfer triggers ledge_corner_l1`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }
  }

  // ── 3. Multi-Tier Stack Ancestor Inheritance, Vitrine Clip, Base Tipping & Cycles ─
  console.log('=== 3. Multi-Tier Stack Ancestor Inheritance, Composite Tipping & Cycles ===')
  for (const cond of CONDITIONS) {
    // Positive: clean 3-tier stack on desk
    {
      const { root, stage } = makeStage(cond)
      const desk = makeDesk(stage, { name: 'Desk' })
      const t0 = makeBoxProp('T0', 0.26, 0.04, 0.20, { stackTop: { y: 0.04, rect: { minX: -0.13, maxX: 0.13, minZ: -0.10, maxZ: 0.10 }, kind: 'book' } })
      placePropSafely(t0, desk, { u: 0.5, v: 0.5 })
      const t1 = makeBoxProp('T1', 0.22, 0.035, 0.17, { stackTop: { y: 0.035, rect: { minX: -0.11, maxX: 0.11, minZ: -0.085, maxZ: 0.085 }, kind: 'book' } })
      stackProp(t1, t0, { x: 0.005, z: -0.004, yaw: 0.12 })
      const t2 = makeBoxProp('T2', 0.18, 0.03, 0.14)
      stackProp(t2, t1, { x: -0.004, z: 0.005, yaw: -0.11 })
      const rep = auditEdgeLimits(root)
      check(rep.ok, `[${cond.name}] positive 3-tier centered stack passes`, JSON.stringify(rep.violations))
    }

    // Negative: 3-tier stack near free edge where tier 2 overhangs ancestor desk edge & CoM
    {
      const { root, stage } = makeStage(cond)
      const desk = makeDesk(stage, { name: 'Desk' })
      const t0 = makeBoxProp('T0', 0.18, 0.04, 0.14, { stackTop: { y: 0.04, rect: { minX: -0.09, maxX: 0.09, minZ: -0.07, maxZ: 0.07 }, kind: 'flush' } })
      placePropSafely(t0, desk, { x: 0, z: 0 })
      t0.position.set(0, t0.position.y, -0.40 + 0.085 + 0.07) // base 85 mm >= 80, com 155 mm >= 140 (root clean!)
      const t1 = makeBoxProp('T1', 0.18, 0.04, 0.14, { stackTop: { y: 0.04, rect: { minX: -0.09, maxX: 0.09, minZ: -0.07, maxZ: 0.07 }, kind: 'flush' } })
      stackProp(t1, t0, { x: 0, z: -0.02 })
      const t2 = makeBoxProp('T2', 0.18, 0.04, 0.18) // center at -0.285 (com 115 mm < 140), edge at -0.375 (25 mm < 50)!
      stackProp(t2, t1, { x: 0, z: -0.02 })
      const rep = auditEdgeLimits(root)
      check(
        hasViolation(rep, 'OVERHANG_BREACH', EDGE_SUBCODES.stack_ancestor_overhang) &&
          hasViolation(rep, 'COM_UNSTABLE', EDGE_SUBCODES.stack_ancestor_com),
        `[${cond.name}] 3-tier stack catches ancestor overhang & CoM breach`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }

    // Negative: bounded vitrine stack clip (upper stacked prop extends past vitrine glass wall)
    {
      const { root, stage } = makeStage(cond)
      const vit = makeVitrine(stage, { name: 'Vit', width: 0.5, depth: 0.4 })
      const plinth = makeBoxProp('Plinth', 0.16, 0.05, 0.16, { stackTop: { y: 0.05, rect: { minX: -0.08, maxX: 0.08, minZ: -0.08, maxZ: 0.08 }, kind: 'flush' } })
      placePropSafely(plinth, vit, { x: 0.25 - 0.02 - 0.08, z: 0 }) // root clean (20 mm inside +X bounded wall)
      const tray = makeBoxProp('WideTray', 0.24, 0.03, 0.16) // extends +40 mm past plinth -> clips +X vitrine glass by 20 mm!
      stackProp(tray, plinth, { x: 0, z: 0 })
      const rep = auditEdgeLimits(root)
      check(
        hasViolation(rep, 'OVERHANG_BREACH', EDGE_SUBCODES.stack_ancestor_overhang),
        `[${cond.name}] stacked prop clipping bounded vitrine wall triggers stack_ancestor_overhang`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }

    // Negative: composite stack CoM base tipping
    {
      const { root, stage } = makeStage(cond)
      const desk = makeDesk(stage, { name: 'Desk' })
      const base = makeBoxProp('SmallBase', 0.08, 0.03, 0.08, { stackTop: { y: 0.03, rect: { minX: -0.04, maxX: 0.04, minZ: -0.04, maxZ: 0.04 }, kind: 'flush' } })
      placePropSafely(base, desk, { u: 0.5, v: 0.5 })
      // Heavy wide upper block offset by +0.06 m pulls combined CoM outside SmallBase's [-0.04, +0.04] footprint!
      const heavyTop = makeBoxProp('HeavyTop', 0.22, 0.18, 0.22)
      stackProp(heavyTop, base, { x: 0.06, z: 0 })
      const rep = auditEdgeLimits(root)
      check(
        hasViolation(rep, 'COM_UNSTABLE', EDGE_SUBCODES.stack_composite_base_tip),
        `[${cond.name}] off-center heavy stack triggers stack_composite_base_tip`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }

    // Negative: cyclic stackParentId (A -> B -> A) caught safely without infinite loop
    {
      const { root, stage } = makeStage(cond)
      const desk = makeDesk(stage, { name: 'Desk' })
      const a = makeBoxProp('CycleA', 0.12, 0.04, 0.12)
      const b = makeBoxProp('CycleB', 0.12, 0.04, 0.12)
      desk.add(a)
      desk.add(b)
      a.position.set(0, 0.76, 0)
      b.position.set(0, 0.80, 0)
      a.userData.nx.prop.stackParentId = 'CycleB'
      b.userData.nx.prop.stackParentId = 'CycleA'
      const rep = auditEdgeLimits(root)
      check(
        hasViolation(rep, 'UNSUPPORTED_LEVITATION', EDGE_SUBCODES.stack_cycle),
        `[${cond.name}] cyclic stackParentId triggers stack_cycle without hanging`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }
  }

  // ── 4. Tilted (!upright) Props, Self-Tipping & Non-Uniform Scale Upright ──
  console.log('=== 4. Tilted (!upright) Props, Self-Tipping & Non-Uniform Scale ===')
  for (const cond of CONDITIONS) {
    // Positive: non-uniform scale upright prop is detected upright and passes cleanly
    {
      const { root, stage } = makeStage(cond)
      const desk = makeDesk(stage, { name: 'Desk' })
      const p = makeBoxProp('NonUniform', 0.10, 0.20, 0.10)
      p.scale.set(1.35, 1.2, 1.35)
      placePropSafely(p, desk, { u: 0.5, v: 0.5 })
      root.updateMatrixWorld(true)
      const rep = auditEdgeLimits(root)
      check(
        isMatrixUpright(p.matrixWorld.elements) && rep.ok,
        `[${cond.name}] non-uniformly scaled upright prop detected upright & passes`,
        JSON.stringify(rep.violations),
      )
    }

    // Negative: tilted tall pillar overhangs edge & self-tips (projected 3D CoM exits contact lip)
    {
      const { root, stage } = makeStage(cond)
      const desk = makeDesk(stage, { name: 'Desk' })
      const pillar = makeBoxProp('TallPillar', 0.08, 0.50, 0.08)
      placePropSafely(pillar, desk, { x: 0, z: -0.40 + 0.18 })
      // Tilt 30 deg toward -Z free edge: top extends 0.50 * sin(30) = 0.25 m toward -Z, CoM shifts 0.125 m!
      pillar.rotation.x = -30 * DEG
      root.updateMatrixWorld(true)
      const rep = auditEdgeLimits(root)
      check(
        !isMatrixUpright(pillar.matrixWorld.elements) &&
          hasViolation(rep, 'OVERHANG_BREACH', EDGE_SUBCODES.edge_overhang) &&
          hasViolation(rep, 'COM_UNSTABLE', EDGE_SUBCODES.self_tipping),
        `[${cond.name}] tilted tall pillar triggers overhang & self_tipping`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }

    // Negative: upright prop with explicit eccentric CoM outside its own base footprint -> self_tipping
    {
      const { root, stage } = makeStage(cond)
      const desk = makeDesk(stage, { name: 'Desk' })
      const eccentric = makeBoxProp('Eccentric', 0.08, 0.14, 0.08, { com: [0.06, 0] })
      placePropSafely(eccentric, desk, { u: 0.5, v: 0.5 })
      const rep = auditEdgeLimits(root)
      check(
        hasViolation(rep, 'COM_UNSTABLE', EDGE_SUBCODES.self_tipping),
        `[${cond.name}] upright eccentric CoM outside base triggers self_tipping`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }
  }

  // ── 5. Round/Octagonal Tables & Filleted Desk Macro-Fillet Recovery ───────
  console.log('=== 5. Round/Octagonal Tables & Macro-Fillet Corner Recovery ===')
  for (const cond of CONDITIONS) {
    // Positive: 24-gon circular table produces 0 corners & 0 false corner violations
    {
      const { root, stage } = makeStage(cond)
      const tbl = makeGroup(stage, 'RoundTable')
      addCylOn(tbl, 0, 0.72, 0, 0.60, 0.04, 24, 0.60, 'RoundTable.top')
      const poly24 = makeRegularPolygon(0.60, 24)
      tagSurface(tbl, { id: 'RoundTable.top', type: 'table', topY: 0.76, polygon: poly24 })
      const corners = extractSurfaceCorners(poly24, poly24.map(() => 'free'), 1, EDGE_LIMIT_DEFAULTS, false)
      // Place prop near rim (radius = 0.60, prop r = 0.04 at x = 0.42 -> base inset ~140 mm, com inset ~180 mm)
      const p = placePropSafely(makeBoxProp('Cup', 0.08, 0.08, 0.08), tbl, { x: 0.40, z: 0 })
      const rep = auditEdgeLimits(root)
      check(
        corners.length === 0 && !p.userData.placement.clamped && rep.ok,
        `[${cond.name}] 24-gon circular table has 0 sharp corners & zero false corner pushes`,
        `corners=${corners.length} clamped=${p.userData.placement.clamped} v=${JSON.stringify(rep.violations)}`,
      )
    }

    // Positive: 8-gon octagonal table produces 0 sharp corners under standard preset (45 deg < 50 deg)
    {
      const { root, stage } = makeStage(cond)
      const tbl = makeGroup(stage, 'OctTable')
      addCylOn(tbl, 0, 0.72, 0, 0.60, 0.04, 8, 0.60, 'OctTable.top')
      const poly8 = makeRegularPolygon(0.60, 8)
      tagSurface(tbl, { id: 'OctTable.top', type: 'table', topY: 0.76, polygon: poly8 })
      const corners = extractSurfaceCorners(poly8, poly8.map(() => 'free'), 1, EDGE_LIMIT_DEFAULTS, false)
      placePropSafely(makeBoxProp('OctProp', 0.08, 0.08, 0.08), tbl, { x: 0.36, z: 0.14 })
      const rep = auditEdgeLimits(root)
      check(
        corners.length === 0 && rep.ok,
        `[${cond.name}] 8-gon octagonal table has 0 sharp corners under standard preset`,
        `corners=${corners.length} v=${JSON.stringify(rep.violations)}`,
      )
    }

    // Positive: tagSurface({ circle: ... }) shorthand (strict in default mode, skipped only with --standalone)
    if (!standalone) {
      const { root, stage } = makeStage(cond)
      const tbl = makeGroup(stage, 'CircleSpecTable')
      addCylOn(tbl, 0, 0.72, 0, 0.60, 0.04, 24, 0.60, 'CircleSpecTable.top')
      tagSurface(tbl, { id: 'CircleSpecTable.top', type: 'table', topY: 0.76, circle: { radius: 0.60, segments: 24 } })
      placePropSafely(makeBoxProp('SpecCup', 0.08, 0.08, 0.08), tbl, { x: 0.38, z: 0.10 })
      const { edgeRep, fullRep } = auditBoth(root)
      check(
        edgeRep.ok && fullRep.ok,
        `[${cond.name}] tagSurface({ circle }) builds valid circular table with 0 false corners`,
        JSON.stringify(fullRep.violations),
      )
    }

    // Positive + Negative: filleted rectangular desk recovers 4 virtual sharp corners!
    {
      const { root, stage } = makeStage(cond)
      const desk = makeGroup(stage, 'FilletDesk')
      addBoxOn(desk, 0, 0.72, 0, 1.6, 0.04, 0.8, 'FilletDesk.top')
      const fPoly = makeFilletedRectPolygon(1.6, 0.8, 0.04, 4)
      const fClasses = fPoly.map(() => 'free')
      tagSurface(desk, { id: 'FilletDesk.top', type: 'desk', topY: 0.76, polygon: fPoly, edges: fClasses })
      const recovered = extractSurfaceCorners(fPoly, fClasses, 1, EDGE_LIMIT_DEFAULTS, false)
      check(
        recovered.length === 4 && recovered.every((c) => c.virtual),
        `[${cond.name}] macro-fillet recovery finds all 4 virtual sharp corners`,
        `count=${recovered.length}`,
      )

      // Positive: placePropSafely clamps corner request out of recovered virtual corner
      const safeProp = placePropSafely(makeBoxProp('SafeFillet', 0.08, 0.08, 0.08), desk, { u: 0.02, v: 0.02 })
      const okRep = auditEdgeLimits(root)
      check(
        safeProp.userData.placement.clamped && okRep.ok,
        `[${cond.name}] placePropSafely respects recovered macro-fillet corners`,
        JSON.stringify(okRep.violations),
      )

      // Negative: push prop directly into filleted corner (+0.8, -0.4) -> virtual CORNER_EXCLUDED fires!
      safeProp.position.set(0.8 - 0.125, safeProp.position.y, -0.4 + 0.125)
      const badRep = auditEdgeLimits(root)
      check(
        badRep.violations.some((v) => v.code === 'CORNER_EXCLUDED' && v.virtualCorner === true),
        `[${cond.name}] prop pushed into filleted desk corner fires virtual CORNER_EXCLUDED`,
        JSON.stringify(badRep.violations.map((v) => `${v.code}:${v.subcode}:v=${v.virtualCorner}`)),
      )
    }
  }

  // ── 6. Furniture vs Floor/Dais Edge Limits ────────────────────────────────
  console.log('=== 6. Furniture vs Floor/Dais Edge Limits ===')
  for (const cond of CONDITIONS) {
    const makeDais = (stage) => {
      const dais = makeGroup(stage, 'Dais')
      addBoxOn(dais, 0, 0, 0, 2.0, 0.16, 1.4, 'Dais.slab')
      tagSurface(dais, {
        id: 'Dais.top',
        type: 'floor',
        topY: 0.16,
        rect: { minX: -1.0, maxX: 1.0, minZ: -0.7, maxZ: 0.7 },
        edges: { minZ: 'wall_backed', maxZ: 'free', minX: 'free', maxX: 'free' },
      })
      return dais
    }

    const addCabinetOnDais = (stage, name, x, z, baseW = 0.6, topW = baseW) => {
      const cab = makeGroup(stage, name, x, 0.16, z)
      addBoxOn(cab, 0, 0, 0, baseW, 0.70, 0.40, `${name}.base`)
      addBoxOn(cab, 0, 0.70, 0, topW, 0.05, 0.40, `${name}.top`)
      tagFurniture(cab, {
        id: name,
        kind: 'cabinet',
        solids: [
          { name: 'base', min: [-baseW / 2, 0, -0.20], max: [baseW / 2, 0.70, 0.20] },
          { name: 'top', min: [-topW / 2, 0.70, -0.20], max: [topW / 2, 0.75, 0.20] },
        ],
      })
      return cab
    }

    // Positive: furniture comfortably inside dais
    {
      const { root, stage } = makeStage(cond)
      makeDais(stage)
      addCabinetOnDais(stage, 'SafeCab', 0, 0)
      const rep = auditEdgeLimits(root)
      check(rep.ok, `[${cond.name}] positive furniture on dais passes`, JSON.stringify(rep.violations))
    }

    // Negative: furniture perched at 5 mm from free dais edge (< 15 mm) + overhanging top
    {
      const { root, stage } = makeStage(cond)
      makeDais(stage)
      // maxX = 1.0: baseW = 0.60 at x = 0.695 -> base inset = 5 mm < 15 mm; topW = 0.66 -> overhang -25 mm < 5 mm
      addCabinetOnDais(stage, 'EdgeCab', 0.695, 0, 0.60, 0.66)
      const rep = auditEdgeLimits(root)
      check(
        hasViolation(rep, 'EDGE_PERCHED', EDGE_SUBCODES.furniture_floor_edge) &&
          hasViolation(rep, 'OVERHANG_BREACH', EDGE_SUBCODES.furniture_floor_overhang),
        `[${cond.name}] furniture perched on dais edge triggers furniture_floor_edge & furniture_floor_overhang`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }

    // Negative: furniture pushed >50% off raised dais (centroid outside dais, footprint overlaps dais!)
    {
      const { root, stage } = makeStage(cond)
      makeDais(stage)
      // maxX = 1.0: cab width 0.60 at x = 1.10 -> centroid at +1.10 (OUTSIDE dais!), left edge at 0.80 (overlaps dais!)
      addCabinetOnDais(stage, 'OffDaisCab', 1.10, 0, 0.60, 0.60)
      const rep = auditEdgeLimits(root)
      check(
        hasViolation(rep, 'EDGE_PERCHED', EDGE_SUBCODES.furniture_floor_edge) &&
          hasViolation(rep, 'OVERHANG_BREACH', EDGE_SUBCODES.furniture_floor_overhang) &&
          hasViolation(rep, 'COM_UNSTABLE', EDGE_SUBCODES.furniture_floor_com),
        `[${cond.name}] furniture pushed >50% off raised dais is caught by overlap pass`,
        JSON.stringify(rep.violations.map((v) => `${v.code}:${v.subcode}`)),
      )
    }
  }

  // ── 7. Presets, Height-Aware Tipping, Sibling-Aware Placement, stackProp & Parity ─
  console.log('=== 7. Presets, minTipAngleDeg, Sibling Placement, stackProp & Zero-Dup Parity ===')
  {
    // Unknown preset throws RangeError
    let threwUnknown = false
    try {
      resolveEdgeLimits({ preset: 'nonexistent_preset' })
    } catch (err) {
      threwUnknown = err instanceof RangeError
    }
    check(threwUnknown, 'resolveEdgeLimits throws RangeError on unknown preset')
    check(
      Object.keys(EDGE_PRESETS).join(',') === 'standard,strict,hard' &&
        EDGE_TARGETS.edgeFreeBase === 0.11,
      'EDGE_PRESETS exposes standard/strict/hard and EDGE_TARGETS matches spatial_audit',
    )

    for (const cond of CONDITIONS) {
      // Preset escalation: prop at 90 mm from free edge passes standard (80 mm), fails strict (100 mm) & hard (120 mm)
      {
        const { root, stage } = makeStage(cond)
        const desk = makeDesk(stage, { name: 'Desk' })
        const p = placePropSafely(makeBoxProp('Escalator', 0.12, 0.10, 0.12), desk, { u: 0.5, v: 0.5 })
        // Base inset from -Z = 90 mm, CoM inset = 150 mm (passes standard 80/140, fails strict 100/165 & hard 120/190)
        p.position.set(0, p.position.y, -0.40 + 0.090 + 0.06)
        const rStd = auditEdgeLimits(root, { preset: 'standard' })
        const rStr = auditEdgeLimits(root, { preset: 'strict' })
        const rHrd = auditEdgeLimits(root, { preset: 'hard' })
        check(
          rStd.ok && !rStr.ok && !rHrd.ok,
          `[${cond.name}] preset escalation: 90 mm passes standard, fails strict & hard`,
          `std=${rStd.ok} strict=${rStr.ok} hard=${rHrd.ok}`,
        )
      }

      // Height-aware minTipAngleDeg: tall vase (h=1.40, hCom=0.70 -> hard 18 deg needs 0.227 m > 0.190 m!)
      {
        const { root, stage } = makeStage(cond)
        const desk = makeDesk(stage, { name: 'Desk', width: 1.8, depth: 1.0 })
        const tall = makeBoxProp('TallVase', 0.10, 1.40, 0.10)
        placePropSafely(tall, desk, { x: 0, z: -0.50 + 0.205 }) // base 155 mm >= 120, com 205 mm >= 190, but < 0.70*tan(18)=227 mm!
        const rStd = auditEdgeLimits(root, { preset: 'standard' })
        const rHrdFail = auditEdgeLimits(root, { preset: 'hard' })
        check(
          rStd.ok && hasViolation(rHrdFail, 'COM_UNSTABLE', EDGE_SUBCODES.edge_com),
          `[${cond.name}] height-aware minTipAngleDeg flags tall prop under hard preset (205 mm < 227 mm)`,
          JSON.stringify(rHrdFail.violations.map((v) => `${v.code}:${v.subcode}:${v.measured}/${v.required}`)),
        )

        // Now place via placePropSafely(..., { preset: 'hard' }) -> automatically respects minTipAngleDeg!
        placePropSafely(tall, desk, { x: 0, z: -0.50 + 0.05, preset: 'hard' })
        const rHrdPass = auditEdgeLimits(root, { preset: 'hard' })
        check(
          rHrdPass.ok,
          `[${cond.name}] placePropSafely({ preset: 'hard' }) satisfies height-aware minTipAngleDeg by construction`,
          JSON.stringify(rHrdPass.violations),
        )
      }

      // Sibling-aware placePropSafely(..., { avoidSiblings: true })
      {
        const { root, stage } = makeStage(cond)
        const desk = makeDesk(stage, { name: 'Desk' })
        const a = placePropSafely(makeBoxProp('SibA', 0.12, 0.10, 0.12), desk, { u: 0.5, v: 0.5, avoidSiblings: true })
        const b = placePropSafely(makeBoxProp('SibB', 0.12, 0.10, 0.12), desk, { u: 0.5, v: 0.5, avoidSiblings: true })
        const c = placePropSafely(makeBoxProp('SibC', 0.12, 0.10, 0.12), desk, { u: 0.5, v: 0.5, avoidSiblings: true })
        const rep = auditEdgeLimits(root)
        const hullOf = (o) => {
          const t = o.userData.nx.prop
          return t.localBaseHull.map(([x, z]) => [x + o.position.x, z + o.position.z])
        }
        const gAB = convexGap(hullOf(a), hullOf(b))
        const gAC = convexGap(hullOf(a), hullOf(c))
        const gBC = convexGap(hullOf(b), hullOf(c))
        const minGap = Math.min(gAB, gAC, gBC)
        check(
          rep.ok && minGap >= EDGE_LIMIT_DEFAULTS.gapIndependent - 1e-4,
          `[${cond.name}] placePropSafely({ avoidSiblings: true }) separates 3 coincident drops cleanly`,
          `minGap=${(minGap * 1000).toFixed(1)}mm edgeOk=${rep.ok}`,
        )
      }

      // stackProp({ checkAncestor: true, strict: true }) throws & stackProp({ checkAncestor: true, clamp: true }) clamps cleanly
      {
        const { root, stage } = makeStage(cond)
        const desk = makeDesk(stage, { name: 'Desk' })
        const base = makeBoxProp('BaseBook', 0.24, 0.04, 0.18, {
          stackTop: { y: 0.04, rect: { minX: -0.12, maxX: 0.12, minZ: -0.09, maxZ: 0.09 }, kind: 'book' },
        })
        placePropSafely(base, desk, { x: 0, z: -0.40 + 0.11 + 0.09 }) // base inset 110 mm, CoM 200 mm

        // Strict rejects wide cantilevered upper tray pushed toward -Z edge without leaving it attached
        let strictThrew = false
        const badTop = makeBoxProp('BadTop', 0.24, 0.03, 0.28)
        try {
          stackProp(badTop, base, { x: 0, z: -0.05, checkAncestor: true, strict: true })
        } catch {
          strictThrew = true
        }
        check(
          strictThrew && badTop.parent === null,
          `[${cond.name}] stackProp({ checkAncestor: true, strict: true }) rejects ancestor breach atomically`,
        )

        // Clamp pulls upper book cleanly inside BOTH parent stackTop and ancestor desk limits
        const clampedTop = makeBoxProp('ClampedTop', 0.20, 0.03, 0.16)
        stackProp(clampedTop, base, { x: 0, z: -0.08, yaw: 0.15, checkAncestor: true, clamp: true })
        const rep = auditEdgeLimits(root)
        check(
          clampedTop.userData.placement.clamped && rep.ok,
          `[${cond.name}] stackProp({ checkAncestor: true, clamp: true }) clamps within parent & ancestor limits`,
          JSON.stringify(rep.violations),
        )
      }
    }

    // Zero-duplication reference equality across placement.js, spatial_audit.js, and edge_limits.js
    if (!standalone) {
      check(
        placementMod.resolveSurface === resolveSurface &&
          placementMod.placePropSafely === placePropSafely &&
          placementMod.stackProp === stackProp,
        'placement.js re-exports exact edge_limits.js functions (zero duplication)',
      )
      check(
        spatialMod.resolveSurface === resolveSurface &&
          spatialMod.placePropSafely === placePropSafely &&
          spatialMod.stackProp === stackProp,
        'spatial_audit.js re-exports exact edge_limits.js functions (zero duplication)',
      )
    }
  }

  console.log(`\nEdge limits test checks: ${checks - failures}/${checks} passed${standalone ? ' (standalone pre-hook mode)' : ''}`)
  if (failures > 0) {
    console.log(`EDGE LIMITS TEST SUITE FAILED (${failures} failures)`)
    process.exit(1)
  }
  console.log('EDGE LIMITS TEST SUITE PASSED 100%')
  return { ok: true, checks, failures }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const standalone = process.argv.includes('--standalone')
  await runEdgeLimitTests({ standalone })
}
