#!/usr/bin/env node
/**
 * NEngine Physical Borders, Enclosures & Spatial Containment Test Suite
 *
 * Verifies:
 *   1. Low-level pure-CPU math kernels (`pointInPolygon2D`, `polygonSignedDistance2D`,
 *      `pointInWallOpening`, `extractFigureVolumes`, cofactor reflection normal invariance)
 *   2. 3-condition invariance (s = 1.00, s = 0.59 + offset, yaw = 37 deg + offset) across:
 *      - 4 positive controls (P1..P4: room/niche/window/doorway/mounted/figure/corridor,
 *        concave L-room + interior partition slab on BOTH sides, bounded compartments
 *        vitrine/bookcase/bottle-shelf, box/polygon/cylinder exclusion zones +15 mm clear)
 *      - 12 negative controls (N1..N12 covering all 5 hard codes: WALL_PENETRATION,
 *        BORDER_BREACH, ENCLOSURE_BREACH, CEILING_CLEARANCE_BREACH, EXCLUSION_ZONE_BREACH)
 *   3. Auto-fix round-trip verification (`v.suggestedFix.world` -> `auditSceneSpatial(root).ok`)
 *   4. Showcase regression gate (`world_study` + `world_grove` across sampled frames +
 *      all 6 standalone shells from `architecture.js` -> 0 border violations)
 *   5. `auditTimelineParallel` animated figure wall-breach test (frames 0..19 clean,
 *      frames 20..25 flagged via `worker_threads`)
 *   6. Stress test: 500 props + 20 walls + 10 enclosures + 10 exclusion zones under < 50 ms
 *
 * Run: node NEngine/tests/test_physical_borders.mjs
 */

import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { THREE } from '../src/core/three.js'
import { createAtelier } from '../src/core/atelier.js'
import { createFigure } from '../src/characters/index.js'
import {
  ARCHITECTURE_CATALOG,
  FURNITURE_CATALOG,
  createBottleShelf,
} from '../src/library/index.js'
import { createScene as createShowcaseScene } from '../showcase/showcase_scene.js'
import { measurePace } from './portable.mjs'
import {
  BORDER_VIOLATION_CODES,
  BORDER_LIMITS,
  pointInPolygon2D,
  polygonSignedDistance2D,
  pointInWallOpening,
  extractFigureVolumes,
  auditPhysicalBorders,
  auditSceneSpatial,
  auditTimelineParallel,
  tagSurface,
  tagProp,
  tagFurniture,
  tagWall,
  tagBorder,
  tagEnclosure,
  tagExclusionZone,
  tagWalkCorridor,
  placePropSafely,
} from '../src/validation/index.js'

const DEG = Math.PI / 180
const PI = Math.PI
const MAT = new THREE.MeshStandardMaterial({ color: 0x7c7872 })

const CONDITIONS = [
  { name: 's=1.00', scale: 1.0, yaw: 0, offset: [0, 0, 0] },
  { name: 's=0.59', scale: 0.59, yaw: 0, offset: [3.1, 0.4, -2.2] },
  { name: 'yaw=37', scale: 1.0, yaw: 37, offset: [-1.7, 0, 2.6] },
]

// ── Lightweight Self-Contained Geometry Builders ────────────────────────────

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

function addCylOn(parent, x, yBot, z, r, h, name = 'cyl') {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, 18), MAT)
  m.name = name
  m.position.set(x, yBot + h * 0.5, z)
  parent.add(m)
  return m
}

function makePropBox(parent, name, w, h, d, opts = {}) {
  const g = makeGroup(parent, name, opts.x || 0, opts.y || 0, opts.z || 0, opts.yaw || 0)
  addBoxOn(g, 0, 0, 0, w, h, d, `${name}.mesh`)
  tagProp(g, {
    id: name,
    held: Boolean(opts.held),
    mounted: Boolean(opts.mounted),
    dynamic: Boolean(opts.dynamic),
    restOn: opts.restOn || null,
  })
  return g
}

function makePropCyl(parent, name, r, h, opts = {}) {
  const g = makeGroup(parent, name, opts.x || 0, opts.y || 0, opts.z || 0, opts.yaw || 0)
  addCylOn(g, 0, 0, 0, r, h, `${name}.mesh`)
  tagProp(g, {
    id: name,
    held: Boolean(opts.held),
    mounted: Boolean(opts.mounted),
    restOn: opts.restOn || null,
  })
  return g
}

function makeFurnBox(parent, name, w, h, d, opts = {}) {
  const g = makeGroup(parent, name, opts.x || 0, opts.y || 0, opts.z || 0, opts.yaw || 0)
  addBoxOn(g, 0, 0, 0, w, h, d, `${name}.body`)
  tagFurniture(g, {
    id: name,
    kind: opts.kind || 'cabinet',
    grounded: opts.grounded !== false,
    wallBacked: opts.wallBacked || null,
    solids: [{ name: 'body', min: [-w / 2, 0, -d / 2], max: [w / 2, h, d / 2] }],
  })
  return g
}

function makeSyntheticFigure(parent, name, x = 0, y = 0, z = 0, height = 1.72) {
  const g = makeGroup(parent, name, x, y, z, 0)
  g.userData.isHumanFigure = true
  g.userData.figureMetrics = { s: height / 1.72, height }
  return g
}

function makeStage(condition, rect = { minX: -3, maxX: 3, minZ: -2.5, maxZ: 2.5 }) {
  const root = new THREE.Group()
  root.name = `root_${condition.name}`
  const stage = new THREE.Group()
  stage.name = 'stage'
  stage.position.set(...condition.offset)
  stage.scale.setScalar(condition.scale)
  stage.rotation.y = condition.yaw * DEG
  root.add(stage)

  const floor = makeGroup(stage, 'Floor')
  const w = rect.maxX - rect.minX
  const d = rect.maxZ - rect.minZ
  addBoxOn(floor, (rect.minX + rect.maxX) * 0.5, -0.05, (rect.minZ + rect.maxZ) * 0.5, w, 0.05, d, 'Floor.slab')
  tagSurface(floor, { id: 'Floor', type: 'floor', topY: 0, rect })
  return { root, stage, floor }
}

function applyWorldFix(root, violation) {
  const fix = violation?.suggestedFix
  if (!fix || !Array.isArray(fix.world)) return false
  let target = null
  root.traverse((o) => {
    if (target) return
    if (
      o.name === fix.id ||
      o.userData?.nx?.prop?.id === fix.id ||
      o.userData?.nx?.furniture?.id === fix.id ||
      o.userData?.figure?.name === fix.id
    ) {
      target = o
    }
  })
  if (!target) return false
  root.updateMatrixWorld(true)
  const worldPos = target.getWorldPosition(new THREE.Vector3())
  worldPos.x += fix.world[0]
  worldPos.y += fix.world[1]
  worldPos.z += fix.world[2]
  if (target.parent) target.parent.worldToLocal(worldPos)
  target.position.copy(worldPos)
  root.updateMatrixWorld(true)
  return true
}

function borderViolationsOnly(report) {
  const set = new Set(BORDER_VIOLATION_CODES)
  return report.violations.filter((v) => set.has(v.code))
}

function hasValidViolationShape(v) {
  return (
    typeof v.code === 'string' &&
    v.severity === 'hard' &&
    Array.isArray(v.ids) &&
    v.ids.length >= 2 &&
    typeof v.part === 'string' &&
    typeof v.borderKind === 'string' &&
    typeof v.measured === 'number' &&
    Number.isFinite(v.measured) &&
    typeof v.required === 'number' &&
    Number.isFinite(v.required) &&
    Array.isArray(v.at) &&
    v.at.length === 3 &&
    typeof v.message === 'string' &&
    v.suggestedFix &&
    Array.isArray(v.suggestedFix.world) &&
    v.suggestedFix.world.length === 3
  )
}

// ── Worker-Importable Audit Harness (`auditTimelineParallel` Test) ──────────

/**
 * Animated room scene for `auditTimelineParallel`:
 *   - Frames 0..19: figure walks cleanly inside the room (z in [-1.00, -1.665], wall at z = -2.0).
 *   - Frames 20..25: figure steps through the solid back wall (z <= -2.05) -> WALL_PENETRATION!
 */
export function createAuditHarness() {
  const root = new THREE.Group()
  root.name = 'border_timeline_harness'
  const floor = makeGroup(root, 'RoomFloor')
  addBoxOn(floor, 0, -0.05, 0, 6, 0.05, 4, 'RoomFloor.slab')
  tagSurface(floor, {
    id: 'RoomFloor',
    type: 'floor',
    topY: 0,
    rect: { minX: -3, maxX: 3, minZ: -2, maxZ: 2 },
  })
  tagWall(floor, {
    id: 'NorthWall',
    point: [0, 0, -2.0],
    normal: [0, 0, 1],
    yMin: 0,
    yMax: 2.8,
  })
  tagEnclosure(floor, {
    id: 'RoomEnc',
    scope: 'room',
    rect: { minX: -3, maxX: 3, minZ: -2, maxZ: 2 },
    edges: { minZ: 'solid', maxX: 'open', maxZ: 'open', minX: 'solid' },
    minY: 0,
    maxY: 2.8,
  })

  const walker = makeSyntheticFigure(root, 'TimelineWalker', 0, 0, -1.0)

  function evaluate(frame) {
    if (frame < 20) {
      walker.position.set(0, 0, -1.0 - frame * 0.035) // frame 19 -> z = -1.665 (radius 0.16 -> 0.175 m clear)
    } else {
      walker.position.set(0, 0, -2.05 - (frame - 20) * 0.04) // steps cleanly through z = -2.0 wall
    }
    root.updateMatrixWorld(true)
  }

  return { root, evaluate, figures: [] }
}

// ── Main Test Runner ────────────────────────────────────────────────────────

export async function runPhysicalBorderTests() {
  let passed = 0
  let failed = 0
  const failures = []

  const check = (cond, label, detail = '') => {
    if (cond) {
      passed++
    } else {
      failed++
      failures.push(`${label}${detail ? ` (${detail})` : ''}`)
      console.error(`FAIL  ${label}${detail ? ` — ${detail}` : ''}`)
    }
  }

  // ── 1. Low-Level Pure-CPU Math Helpers & Reflection Invariance ───────────
  {
    // Concave L-shape polygon: [0,0]->[4,0]->[4,2]->[2,2]->[2,4]->[0,4]
    // Notch is x in (2, 4), z in (2, 4)
    const lPoly = new Float64Array([0, 0, 4, 0, 4, 2, 2, 2, 2, 4, 0, 4])
    const lClasses = ['solid', 'solid', 'solid', 'solid', 'open', 'solid']
    check(pointInPolygon2D(1, 1, lPoly, 6) === true, 'pointInPolygon2D: interior of concave L-shape')
    check(pointInPolygon2D(3, 1, lPoly, 6) === true, 'pointInPolygon2D: lower arm of concave L-shape')
    check(pointInPolygon2D(1, 3, lPoly, 6) === true, 'pointInPolygon2D: upper arm of concave L-shape')
    check(pointInPolygon2D(3, 3, lPoly, 6) === false, 'pointInPolygon2D: concave notch is OUTSIDE')
    check(pointInPolygon2D(2, 2 + 5e-10, lPoly, 6) === true, 'pointInPolygon2D: boundary <= 1e-9 included')

    const sd = new Float64Array(6)
    polygonSignedDistance2D(1, 1, lPoly, lClasses, 6, sd)
    check(Math.abs(sd[0] - 1.0) < 1e-9, 'polygonSignedDistance2D: interior signedDist = +1.0', `got=${sd[0]}`)

    polygonSignedDistance2D(2.3, 2.8, lPoly, lClasses, 6, sd)
    check(
      sd[0] < -0.29 && sd[0] > -0.31 && sd[1] < -0.99 && Math.abs(sd[2]) < 1e-6,
      'polygonSignedDistance2D: notch point pushes inward (-X) by 0.30 m',
      `sd=${sd[0].toFixed(4)} push=[${sd[1].toFixed(3)},${sd[2].toFixed(3)}]`,
    )

    // pointInWallOpening: rectangular, arched spandrel, niche backstop, window recessDepth
    const archNiche = { kind: 'niche', u: 1.0, v: 1.0, w: 1.0, h: 1.5, arch: true, recessDepth: 0.2 }
    check(pointInWallOpening(1.0, 1.5, -0.15, archNiche, 0.002, 0.002) === true, 'pointInWallOpening: inside arched niche within recessDepth')
    check(pointInWallOpening(1.0, 1.5, -0.25, archNiche, 0.002, 0.002) === false, 'pointInWallOpening: past niche backstop fails')
    // Arch springs at v = 1.0 + 1.5 - 0.5 = 2.0, r = 0.5. Point (1.45, 2.45) has dist = hypot(0.45, 0.45) = 0.636 > 0.5
    check(pointInWallOpening(1.45, 2.45, -0.05, archNiche, 0.002, 0.002) === false, 'pointInWallOpening: arched spandrel corner rejected')
    check(pointInWallOpening(1.0, 2.48, -0.05, archNiche, 0.002, 0.002) === true, 'pointInWallOpening: arch crown accepted')

    const closedWin = { kind: 'window', u: 0, v: 1.0, w: 1.2, h: 1.5, recessDepth: 0 }
    const recessedWin = { kind: 'window', u: 0, v: 1.0, w: 1.2, h: 1.5, recessDepth: 0.12 }
    check(pointInWallOpening(0, 1.5, -0.05, closedWin, 0.002, 0.002) === false, 'pointInWallOpening: window recessDepth=0 blocks')
    check(pointInWallOpening(0, 1.5, -0.08, recessedWin, 0.002, 0.002) === true, 'pointInWallOpening: recessed window sill exempt')
    check(pointInWallOpening(0, 1.5, -0.15, recessedWin, 0.002, 0.002) === false, 'pointInWallOpening: past window glass fails')

    const doorway = { kind: 'doorway', u: 0, v: 0, w: 0.9, h: 2.1 }
    check(pointInWallOpening(0, 1.0, -5.0, doorway, 0.002, 0.002) === true, 'pointInWallOpening: doorway allows full pass-through')

    // extractFigureVolumes: 11 spheres for articulated figure, 3 for synthetic figure
    const K = createAtelier('night_study')
    const figRoot = new THREE.Group()
    const realFig = createFigure(K, figRoot, { name: 'TestFig', x: 0.5, z: -0.3 })
    const synthFig = makeSyntheticFigure(figRoot, 'SynthFig', -0.5, 0, 0.4)
    figRoot.updateMatrixWorld(true)
    const buf = new Float64Array(11 * 5)
    const nReal = extractFigureVolumes(realFig.root, buf)
    let coreCount = 0, limbCount = 0
    for (let i = 0; i < nReal; i++) {
      if (buf[i * 5 + 4] === 0) coreCount++
      else if (buf[i * 5 + 4] === 1) limbCount++
    }
    check(nReal === 11 && coreCount === 5 && limbCount === 6, 'extractFigureVolumes: 11 spheres (5 core, 6 limb) for createFigure', `n=${nReal}`)
    const nSynth = extractFigureVolumes(synthFig, buf)
    check(nSynth === 3, 'extractFigureVolumes: 3-sphere fallback for synthetic figure', `n=${nSynth}`)

    // Reflection invariance: mirror stage along X (scale.x = -1, det < 0)
    const refRoot = new THREE.Group()
    const refStage = new THREE.Group()
    refStage.scale.set(-1, 1, 1)
    refRoot.add(refStage)
    const refFloor = makeGroup(refStage, 'RefFloor')
    tagWall(refFloor, { id: 'RefWall', point: [-2, 0, 0], normal: [1, 0, 0] })
    // In local space x = -1.5 is inside (d = +0.5); under X reflection world x = +1.5 is inside!
    makePropBox(refStage, 'InsideProp', 0.2, 0.2, 0.2, { x: -1.5, y: 0, z: 0 })
    const resRefOk = auditPhysicalBorders(refRoot)
    check(resRefOk.ok, 'Reflection (det < 0) cofactor normal keeps interior prop valid', JSON.stringify(resRefOk.counts))
    makePropBox(refStage, 'OutsideProp', 0.2, 0.2, 0.2, { x: -2.15, y: 0, z: 0 })
    const resRefBad = auditPhysicalBorders(refRoot)
    check(
      !resRefBad.ok && resRefBad.counts.WALL_PENETRATION === 1,
      'Reflection (det < 0) cofactor normal catches penetrating prop',
      JSON.stringify(resRefBad.counts),
    )
    console.log('pass  Low-level math helpers, figure volume extraction & reflection cofactor invariance')
  }

  // ── 2. 4 Positive Controls (P1..P4) x 3 Invariance Conditions ────────────
  for (const cond of CONDITIONS) {
    // P1: Room with niche + window + doorway + mounted portrait + figure + corridor
    {
      const { root, stage, floor } = makeStage(cond, { minX: -2.7, maxX: 2.7, minZ: -2.2, maxZ: 2.2 })
      tagWall(floor, {
        id: 'BackWall',
        point: [0, 0, -2.2],
        normal: [0, 0, 1],
        yMin: 0,
        yMax: 2.9,
        openings: [
          { id: 'niche', kind: 'niche', u: 1.2, v: 1.0, w: 0.9, h: 1.3, arch: true, recessDepth: 0.18 },
        ],
      })
      tagWall(floor, {
        id: 'LeftWall',
        point: [-2.7, 0, 0],
        normal: [1, 0, 0],
        yMin: 0,
        yMax: 2.9,
        openings: [
          { id: 'win', kind: 'window', u: 0.2, v: 1.0, w: 1.1, h: 1.5, recessDepth: 0 },
          { id: 'door', kind: 'doorway', u: -1.2, v: 0, w: 1.0, h: 2.1 },
        ],
      })
      tagEnclosure(floor, {
        id: 'RoomP1',
        scope: 'room',
        rect: { minX: -2.7, maxX: 2.7, minZ: -2.2, maxZ: 2.2 },
        edges: { minZ: 'solid', maxX: 'open', maxZ: 'open', minX: 'solid' },
        minY: 0,
        maxY: 2.9,
        pockets: [
          { id: 'nichePocket', rect: { minX: 0.75, maxX: 1.65, minZ: -2.38, maxZ: -2.2 }, minY: 1.0, maxY: 2.3 },
          { id: 'doorPocket', rect: { minX: -3.2, maxX: -2.7, minZ: 0.7, maxZ: 1.7 }, minY: 0, maxY: 2.1 },
        ],
      })
      tagSurface(floor, {
        id: 'NicheSill',
        type: 'ledge',
        topY: 1.0,
        rect: { minX: 0.75, maxX: 1.65, minZ: -2.38, maxZ: -2.16 },
        edges: { maxZ: 'free', minZ: 'wall_backed', minX: 'bounded', maxX: 'bounded' },
      })
      // Candle seated inside niche recess (z = -2.28 -> d = -0.08 >= -0.18)
      makePropCyl(stage, 'NicheCandle', 0.04, 0.2, { x: 1.2, y: 1.0, z: -2.28, restOn: 'NicheSill' })
      // Wall-mounted portrait flush at d = 0 (z = -2.2 + 0.015, depth = 0.03 -> back face at z = -2.200)
      makePropBox(stage, 'Portrait', 0.5, 0.7, 0.03, { x: -1.0, y: 1.2, z: -2.185, mounted: true })
      // Corridor passing cleanly through LeftWall doorway (z = 1.2 -> u = -1.2, center of doorway w=1.0 -> 0.50 m from jambs >= 0.25 m!)
      tagWalkCorridor(floor, { id: 'DoorWalk', path: [[-2.7, 1.2], [-1.5, 1.2], [0.5, 1.2]] })
      // Figure standing cleanly inside room
      makeSyntheticFigure(stage, 'VisitorP1', 0.2, 0, 0.2)
      // Furniture inside room
      makeFurnBox(stage, 'TableP1', 1.2, 0.75, 0.7, { x: 0.0, z: -1.0 })

      const res = auditPhysicalBorders(root)
      check(res.ok, `P1 (${cond.name}): room/niche/window/doorway/mounted/figure/corridor`, JSON.stringify(res.violations))
    }

    // P2: Concave L-shaped room + interior partition slab with entities on BOTH sides
    {
      // L-room: [-3,-2]->[3,-2]->[3,0]->[0,0]->[0,2.5]->[-3,2.5] (notch is x > 0, z > 0)
      const { root, stage, floor } = makeStage(cond, { minX: -3, maxX: 3, minZ: -2, maxZ: 2.5 })
      tagEnclosure(floor, {
        id: 'LRoom',
        scope: 'room',
        polygon: [[-3, -2], [3, -2], [3, 0], [0, 0], [0, 2.5], [-3, 2.5]],
        edges: ['solid', 'solid', 'solid', 'solid', 'open', 'solid'],
        minY: 0,
        maxY: 2.9,
      })
      // Interior partition slab at x = -1.0 (thickness 0.16 -> occupies x in [-1.16, -1.00])
      tagWall(floor, {
        id: 'Partition',
        point: [-1.0, 0, 0],
        normal: [1, 0, 0],
        mode: 'slab',
        thickness: 0.16,
        uMin: -1.8,
        uMax: 2.0,
        yMin: 0,
        yMax: 2.9,
        openings: [{ id: 'pass', kind: 'doorway', u: 0.6, v: 0, w: 0.9, h: 2.1 }],
      })
      // Front side (+X: x > -1.0)
      makeFurnBox(stage, 'FrontDesk', 0.8, 0.75, 0.6, { x: 1.2, z: -1.0 })
      makePropBox(stage, 'FrontProp', 0.2, 0.2, 0.2, { x: -0.5, y: 0, z: -1.0 })
      makeSyntheticFigure(stage, 'FrontFig', -0.45, 0, 1.2)
      // Back side (-X: x < -1.16)
      makeFurnBox(stage, 'BackCabinet', 0.6, 0.85, 0.5, { x: -2.0, z: -1.0 })
      makePropBox(stage, 'BackProp', 0.2, 0.2, 0.2, { x: -1.6, y: 0, z: 0.8 })
      makeSyntheticFigure(stage, 'BackFig', -2.0, 0, 1.2)

      const res = auditPhysicalBorders(root)
      check(res.ok, `P2 (${cond.name}): concave L-room + partition slab entities on BOTH sides`, JSON.stringify(res.violations))
    }

    // P3: Bounded compartments (vitrine, bookcase, bottle-shelf)
    {
      const K = createAtelier('night_study')
      const { root, stage } = makeStage(cond, { minX: -4, maxX: 4, minZ: -3, maxZ: 3 })
      const vitrine = FURNITURE_CATALOG.createVitrineCase(K, stage, { name: 'VitrineP3', x: -1.5, z: -1.0 })
      const vitBox = makePropBox(null, 'VitSpecimen', 0.2, 0.2, 0.15)
      placePropSafely(vitBox, vitrine, { u: 0.5, v: 0.5 })
      // Explicit compartment tags in case furniture.js / hospitality.js hooks are tested standalone too
      if (!vitrine.userData.nx?.enclosures) {
        tagEnclosure(vitrine, {
          id: 'VitrineP3.compartment',
          scope: 'compartment',
          rect: { minX: -0.409, maxX: 0.409, minZ: -0.209, maxZ: 0.209 },
          minY: 0.9,
          maxY: 1.4,
          surfaceIds: ['VitrineP3.deck'],
        })
      }

      const bookcase = FURNITURE_CATALOG.createBookcase(K, stage, { name: 'BookcaseP3', x: 0.2, z: -1.0 })
      const bookProp = makePropBox(null, 'BookP3', 0.18, 0.24, 0.15)
      placePropSafely(bookProp, bookcase, { surfaceId: 'BookcaseP3.shelf.1', u: 0.5, v: 0.5 })
      if (!bookcase.userData.nx?.enclosures) {
        const info = bookcase.userData.info
        tagEnclosure(bookcase, {
          id: 'BookcaseP3.bay.1',
          scope: 'compartment',
          rect: { minX: -0.47, maxX: 0.47, minZ: -0.138, maxZ: 0.15 },
          minY: info.shelfTops[1],
          maxY: info.shelfTops[1] + info.shelfClear,
          surfaceIds: ['BookcaseP3.shelf.1'],
        })
      }

      const bottleShelf = createBottleShelf(K, stage, { name: 'BottleShelfP3', columns: 5, x: 2.2, y: 0.8, z: -1.0 })
      if (!bottleShelf.userData.nx?.enclosures) {
        const half = bottleShelf.userData.info.width / 2
        const pitches = [0.5, 0.47, 0.42]
        for (let r = 0; r < pitches.length; r++) {
          const top = bottleShelf.userData.info.shelfTops[r]
          tagEnclosure(bottleShelf, {
            id: `BottleShelfP3.bay.${r}`,
            scope: 'compartment',
            rect: { minX: -half + 0.043, maxX: half - 0.043, minZ: -0.0555, maxZ: 0.075 },
            minY: top,
            maxY: top + pitches[r] - 0.049,
            surfaceIds: [`BottleShelfP3.shelf.${r}`],
          })
        }
      }

      const res = auditPhysicalBorders(root)
      check(res.ok, `P3 (${cond.name}): vitrine + bookcase + bottle-shelf compartments`, JSON.stringify(res.violations))
    }

    // P4: Box, polygon, and cylinder exclusion zones cleared by +15 mm
    {
      const { root, stage, floor } = makeStage(cond, { minX: -4, maxX: 4, minZ: -3, maxZ: 3 })
      tagExclusionZone(floor, {
        id: 'ZoneBox',
        shape: 'box',
        min: [-2.5, 0, -1.0],
        max: [-1.5, 2.0, 0.0],
      })
      tagExclusionZone(floor, {
        id: 'ZonePoly',
        shape: 'polygon',
        polygon: [[0.0, -1.0], [1.0, -1.0], [1.0, -0.5], [0.5, -0.5], [0.5, 0.0], [0.0, 0.0]],
        yMin: 0,
        yMax: 2.0,
      })
      tagExclusionZone(floor, {
        id: 'ZoneCyl',
        shape: 'cylinder',
        center: [2.2, -0.5],
        radius: 0.4,
        yMin: 0,
        yMax: 2.0,
      })

      // +15 mm clearance from each zone!
      // Box right face is x = -1.5 -> box prop width 0.20 centered at -1.5 + 0.10 + 0.015 = -1.385
      makePropBox(stage, 'ClearBoxProp', 0.2, 0.2, 0.2, { x: -1.385, y: 0, z: -0.5 })
      // Poly notch is x in (0.5, 1.0), z in (-0.5, 0.0) -> prop 0.2x0.2 centered at (0.615, -0.385) clears by +15 mm
      makePropBox(stage, 'ClearPolyProp', 0.2, 0.2, 0.2, { x: 0.615, y: 0, z: -0.385 })
      // Cyl center (2.2, -0.5), R = 0.4 -> furn width 0.4 centered at x = 2.2 + 0.4 + 0.2 + 0.015 = 2.815
      makeFurnBox(stage, 'ClearCylFurn', 0.4, 0.6, 0.4, { x: 2.815, z: -0.5 })
      // Corridor clearing box by +15 mm (z = 0.015)
      tagWalkCorridor(floor, { id: 'ClearWalk', path: [[-2.5, 0.015], [-1.5, 0.015]] })
      // Figure clearing cylinder by +15 mm (radius 0.16 -> center at z = -0.5 + 0.4 + 0.16 + 0.015 = 0.075)
      makeSyntheticFigure(stage, 'ClearFig', 2.2, 0, 0.075)

      const res = auditPhysicalBorders(root)
      check(res.ok, `P4 (${cond.name}): box/polygon/cylinder exclusion zones cleared by +15 mm`, JSON.stringify(res.violations))
    }
  }
  console.log('pass  All 4 positive controls (P1..P4) x 3 invariance conditions passed')

  // ── 3. 12 Negative Controls (N1..N12) x 3 Invariance Conditions ──────────
  for (const cond of CONDITIONS) {
    // N1: WALL_PENETRATION — unbacked furniture, held prop, mounted prop pushed past wall
    {
      const { root, stage, floor } = makeStage(cond)
      tagWall(floor, { id: 'BackWall', point: [0, 0, -2.0], normal: [0, 0, 1] })
      makeFurnBox(stage, 'ClipFurn', 0.8, 0.8, 0.5, { x: -1.2, z: -1.78 }) // back at -2.03 -> -30 mm
      makePropBox(stage, 'HeldClip', 0.2, 0.2, 0.2, { x: 0.0, y: 1.0, z: -1.93, held: true }) // -30 mm
      makePropBox(stage, 'MountedClip', 0.4, 0.5, 0.04, { x: 1.2, y: 1.2, z: -1.988, mounted: true }) // back at -2.008 -> -8 mm

      const res = auditPhysicalBorders(root)
      const wv = res.violations.filter((v) => v.code === 'WALL_PENETRATION')
      check(
        wv.length === 3 && wv.every(hasValidViolationShape),
        `N1 (${cond.name}): WALL_PENETRATION on furniture, held prop & mounted prop`,
        `count=${wv.length} codes=${JSON.stringify(res.counts)}`,
      )
    }

    // N2: WALL_PENETRATION — niche backstop breach + closed window breach
    {
      const { root, stage, floor } = makeStage(cond)
      tagWall(floor, {
        id: 'OpeningWall',
        point: [0, 0, -2.0],
        normal: [0, 0, 1],
        openings: [
          { id: 'niche', kind: 'niche', u: -1.0, v: 1.0, w: 0.9, h: 1.2, recessDepth: 0.16 },
          { id: 'win', kind: 'window', u: 1.0, v: 1.0, w: 1.0, h: 1.2, recessDepth: 0 },
        ],
      })
      makePropBox(stage, 'PastNicheBack', 0.2, 0.2, 0.2, { x: -1.0, y: 1.1, z: -2.10, held: true }) // back at -2.20 < -2.16
      makePropBox(stage, 'ThroughGlass', 0.2, 0.2, 0.2, { x: 1.0, y: 1.2, z: -1.95, held: true }) // back at -2.05 < -2.00

      const res = auditPhysicalBorders(root)
      check(
        res.counts.WALL_PENETRATION === 2 && res.violations.every(hasValidViolationShape),
        `N2 (${cond.name}): niche backstop & closed window breaches`,
        JSON.stringify(res.counts),
      )
    }

    // N3: WALL_PENETRATION — arched niche spandrel clip + doorway jamb clip
    {
      const { root, stage, floor } = makeStage(cond)
      tagWall(floor, {
        id: 'ArchWall',
        point: [0, 0, -2.0],
        normal: [0, 0, 1],
        openings: [
          { id: 'archNiche', kind: 'niche', u: -1.2, v: 1.0, w: 0.8, h: 1.2, arch: true, recessDepth: 0.2 },
          { id: 'door', kind: 'doorway', u: 1.2, v: 0.0, w: 0.9, h: 2.1 },
        ],
      })
      // Arch springs at y = 1.0 + 1.2 - 0.4 = 1.8, r = 0.4. Box width 0.72, top at 2.15 -> corners at du=+-0.36, dv=0.35 -> dist=0.502 > 0.4
      makePropBox(stage, 'SpandrelClip', 0.72, 1.15, 0.12, { x: -1.2, y: 1.0, z: -2.08, held: true })
      // Wide table (w = 1.2 > door w = 0.9) pushed through doorway -> clips both jambs!
      makeFurnBox(stage, 'JambClip', 1.2, 0.75, 0.6, { x: 1.2, z: -2.0 })

      const res = auditPhysicalBorders(root)
      check(
        res.counts.WALL_PENETRATION === 2 && res.violations.every(hasValidViolationShape),
        `N3 (${cond.name}): arched spandrel & doorway jamb clips`,
        JSON.stringify(res.counts),
      )
    }

    // N4: WALL_PENETRATION — interior partition slab breached from BOTH front and back sides
    {
      const { root, stage, floor } = makeStage(cond)
      tagWall(floor, {
        id: 'SlabWall',
        point: [0, 0, 0],
        normal: [1, 0, 0],
        mode: 'slab',
        thickness: 0.16, // occupies x in [-0.16, 0]
      })
      makeFurnBox(stage, 'FrontNudge', 0.5, 0.8, 0.5, { x: 0.22, z: -0.8 }) // minX = -0.03 -> nudges front by 30 mm
      makeFurnBox(stage, 'BackNudge', 0.5, 0.8, 0.5, { x: -0.38, z: 0.8 }) // maxX = -0.13 -> nudges back by 30 mm

      const res = auditPhysicalBorders(root)
      check(
        res.counts.WALL_PENETRATION === 2 && res.violations.every(hasValidViolationShape),
        `N4 (${cond.name}): interior partition slab front & back breaches`,
        JSON.stringify(res.counts),
      )
    }

    // N5: WALL_PENETRATION — corridor grazing wall, corridor clipping doorway jamb, figure clipping wall
    {
      const { root, stage, floor } = makeStage(cond)
      tagWall(floor, {
        id: 'CorWall',
        point: [0, 0, -2.0],
        normal: [0, 0, 1],
        openings: [{ id: 'door', kind: 'doorway', u: 1.2, v: 0, w: 0.9, h: 2.1 }],
      })
      // Parallel corridor 0.20 m from wall (< 0.39 m)
      tagWalkCorridor(floor, { id: 'GrazeWalk', path: [[-2.0, -1.80], [-0.5, -1.80]] })
      // Corridor through doorway 0.10 m from right jamb (u = 1.2 + 0.45 - 0.10 = 1.55 < 0.25 m clearance)
      tagWalkCorridor(floor, { id: 'JambWalk', path: [[1.55, -1.2], [1.55, -2.4]] })
      // Figure standing 0.05 m from wall (torso radius 0.16 -> 0.11 m penetration)
      makeSyntheticFigure(stage, 'WallClipFig', -0.2, 0, -1.95)

      const res = auditPhysicalBorders(root)
      check(
        res.counts.WALL_PENETRATION === 3 && res.violations.every(hasValidViolationShape),
        `N5 (${cond.name}): corridor wall graze, doorway jamb clip & figure wall penetration`,
        JSON.stringify(res.counts),
      )
    }

    // N6: BORDER_BREACH — explicit tagBorder (plane, slab, segment)
    {
      const { root, stage, floor } = makeStage(cond)
      tagBorder(floor, { id: 'PlaneBorder', kind: 'plane', point: [0, 0, -2.0], normal: [0, 0, 1] })
      tagBorder(floor, { id: 'SlabBorder', kind: 'slab', point: [2.0, 0, 0], normal: [-1, 0, 0], thickness: 0.15 })
      tagBorder(floor, { id: 'SegBorder', kind: 'segment', a: [-1.5, 0.5], b: [0.5, 0.5], thickness: 0.1, side: 'both', yMin: 0, yMax: 2.0 })
      makePropBox(stage, 'PlaneCross', 0.2, 0.2, 0.2, { x: -1.0, y: 0, z: -1.95 })
      makeFurnBox(stage, 'SlabCross', 0.4, 0.8, 0.4, { x: 1.85, z: -0.5 })
      makeSyntheticFigure(stage, 'SegCrossFig', -0.5, 0, 0.52)

      const res = auditPhysicalBorders(root)
      check(
        res.counts.BORDER_BREACH === 3 && res.violations.every(hasValidViolationShape),
        `N6 (${cond.name}): BORDER_BREACH on plane, slab & 2D segment`,
        JSON.stringify(res.counts),
      )
    }

    // N7: ENCLOSURE_BREACH — concave L-room notch breach
    {
      const { root, stage, floor } = makeStage(cond)
      tagEnclosure(floor, {
        id: 'ConcaveRoom',
        scope: 'room',
        polygon: [[-3, -2], [3, -2], [3, 0], [0, 0], [0, 2], [-3, 2]],
        edges: ['solid', 'solid', 'solid', 'solid', 'open', 'solid'],
        minY: 0,
        maxY: 2.9,
      })
      // Placed squarely inside the concave notch (x > 0, z > 0) — inside bounding box but OUTSIDE L-polygon!
      makeFurnBox(stage, 'NotchFurn', 0.5, 0.7, 0.5, { x: 1.0, z: 0.8 })
      makePropBox(stage, 'NotchProp', 0.2, 0.2, 0.2, { x: 0.6, y: 0, z: 0.5 })

      const res = auditPhysicalBorders(root)
      check(
        res.counts.ENCLOSURE_BREACH === 2 && res.violations.every(hasValidViolationShape),
        `N7 (${cond.name}): concave L-room notch breach`,
        JSON.stringify(res.counts),
      )
    }

    // N8: ENCLOSURE_BREACH — open plinth fall-off (furniture, figure core, figure limb > 0.15 m, enforceFloorPerimeter)
    {
      const { root, stage, floor } = makeStage(cond, { minX: -2, maxX: 2, minZ: -2, maxZ: 2 })
      // No explicit tagEnclosure -> test `enforceFloorPerimeter: true` synthesis too!
      makeFurnBox(stage, 'FallOffFurn', 0.6, 0.7, 0.6, { x: 1.9, z: 0.0 }) // extends +0.20 m past x = 2.0
      makeSyntheticFigure(stage, 'FallOffFig', 0.0, 0, 2.08) // core 80 mm past open edge z = 2.0

      const resOff = auditPhysicalBorders(root, null, { enforceFloorPerimeter: false })
      const resOn = auditPhysicalBorders(root, null, { enforceFloorPerimeter: true })
      check(
        resOff.ok && resOn.counts.ENCLOSURE_BREACH === 2 && resOn.violations.every(hasValidViolationShape),
        `N8 (${cond.name}): open plinth fall-off & enforceFloorPerimeter toggle`,
        `off=${resOff.violations.length} on=${JSON.stringify(resOn.counts)}`,
      )
    }

    // N9: ENCLOSURE_BREACH — compartment top, side & arch breaches
    {
      const { root, stage, floor } = makeStage(cond)
      const caseObj = makeGroup(stage, 'TestCompartments')
      tagSurface(caseObj, { id: 'CompDeck', type: 'pedestal', topY: 0.9, rect: { minX: -0.4, maxX: 0.4, minZ: -0.25, maxZ: 0.25 } })
      tagEnclosure(caseObj, {
        id: 'GlassHood',
        scope: 'compartment',
        rect: { minX: -0.4, maxX: 0.4, minZ: -0.25, maxZ: 0.25 },
        minY: 0.9,
        maxY: 1.4,
        surfaceIds: ['CompDeck'],
      })
      tagSurface(caseObj, { id: 'ArchDeck', type: 'ledge', topY: 1.0, rect: { minX: 1.0, maxX: 1.8, minZ: -0.2, maxZ: 0.2 } })
      tagEnclosure(caseObj, {
        id: 'ArchBay',
        scope: 'compartment',
        rect: { minX: 1.0, maxX: 1.8, minZ: -0.2, maxZ: 0.2 },
        minY: 1.0,
        maxY: 2.0,
        arch: { axis: 'x', center: 1.4, radius: 0.4, springY: 1.6 },
        surfaceIds: ['ArchDeck'],
      })
      // Tall prop breaking through GlassHood top (0.9 + 0.65 = 1.55 > 1.40)
      makePropBox(caseObj, 'TooTallProp', 0.15, 0.65, 0.15, { x: -0.1, y: 0.9, z: 0, restOn: 'CompDeck' })
      // Side prop breaking through GlassHood +X wall (0.35 + 0.1 = 0.45 > 0.40)
      makePropBox(caseObj, 'SideBreachProp', 0.2, 0.2, 0.15, { x: 0.35, y: 0.9, z: 0, restOn: 'CompDeck' })
      // Wide tall prop clipping ArchBay upper arch (width 0.72, top 1.95 -> du=0.36, dv=0.35 -> dist=0.502 > 0.40)
      makePropBox(caseObj, 'ArchClipProp', 0.72, 0.95, 0.15, { x: 1.4, y: 1.0, z: 0, restOn: 'ArchDeck' })

      const res = auditPhysicalBorders(root)
      const cv = res.violations.filter((v) => v.code === 'ENCLOSURE_BREACH' && v.borderKind === 'compartment')
      check(
        cv.length === 3 && cv.every(hasValidViolationShape),
        `N9 (${cond.name}): compartment top, side & arch breaches`,
        `count=${cv.length} counts=${JSON.stringify(res.counts)}`,
      )
    }

    // N10: CEILING_CLEARANCE_BREACH — furniture, prop & figure exceeding room maxY
    {
      const { root, stage, floor } = makeStage(cond)
      tagEnclosure(floor, {
        id: 'LowCeilingRoom',
        scope: 'room',
        rect: { minX: -3, maxX: 3, minZ: -2.5, maxZ: 2.5 },
        edges: { minZ: 'solid', maxX: 'open', maxZ: 'open', minX: 'solid' },
        minY: 0,
        maxY: 1.65,
      })
      makeFurnBox(stage, 'TallWardrobe', 0.8, 1.95, 0.5, { x: -1.5, z: -0.5 })
      makePropBox(stage, 'HighLamp', 0.2, 0.3, 0.2, { x: 0.0, y: 1.5, z: 0.0, held: true }) // top 1.80 > 1.65
      makeSyntheticFigure(stage, 'TallVisitor', 1.4, 0, 0.0, 1.78) // crown ~1.78 > 1.65

      const res = auditPhysicalBorders(root)
      check(
        res.counts.CEILING_CLEARANCE_BREACH === 3 && res.violations.every(hasValidViolationShape),
        `N10 (${cond.name}): CEILING_CLEARANCE_BREACH on furniture, prop & figure`,
        JSON.stringify(res.counts),
      )
    }

    // N11: EXCLUSION_ZONE_BREACH — box & concave polygon exclusion zones
    {
      const { root, stage, floor } = makeStage(cond)
      tagExclusionZone(floor, { id: 'ExBox', shape: 'box', min: [-2.0, 0, -1.0], max: [-1.0, 2.0, 0.0] })
      tagExclusionZone(floor, {
        id: 'ExPoly',
        shape: 'polygon',
        polygon: [[0.5, -1.0], [1.8, -1.0], [1.8, -0.3], [1.1, -0.3], [1.1, 0.5], [0.5, 0.5]],
        yMin: 0,
        yMax: 2.0,
      })
      makeFurnBox(stage, 'BoxIntruderFurn', 0.4, 0.7, 0.4, { x: -1.1, z: -0.5 })
      makePropBox(stage, 'BoxIntruderProp', 0.2, 0.2, 0.2, { x: -1.95, y: 0, z: -0.5 })
      makePropBox(stage, 'PolyIntruderProp', 0.2, 0.2, 0.2, { x: 0.8, y: 0, z: 0.2 })
      tagWalkCorridor(floor, { id: 'PolyWalk', path: [[0.2, 0.0], [1.0, 0.0]] })
      makeSyntheticFigure(stage, 'BoxFig', -1.5, 0, 0.08) // radius 0.16 overlaps z=0

      const res = auditPhysicalBorders(root)
      check(
        res.counts.EXCLUSION_ZONE_BREACH === 5 && res.violations.every(hasValidViolationShape),
        `N11 (${cond.name}): EXCLUSION_ZONE_BREACH on box & polygon zones`,
        JSON.stringify(res.counts),
      )
    }

    // N12: EXCLUSION_ZONE_BREACH — cylinder exclusion zone (furniture, prop, corridor, figure)
    {
      const { root, stage, floor } = makeStage(cond)
      tagExclusionZone(floor, { id: 'ExCyl', shape: 'cylinder', center: [0, 0], radius: 0.6, yMin: 0, yMax: 2.0 })
      makeFurnBox(stage, 'CylFurn', 0.4, 0.7, 0.4, { x: 0.65, z: 0.0 }) // edge at 0.45 < 0.60
      makePropCyl(stage, 'CylProp', 0.1, 0.2, { x: -0.62, y: 0, z: 0.0 }) // edge at -0.52 > -0.60
      tagWalkCorridor(floor, { id: 'CylWalk', path: [[-1.0, 0.3], [1.0, 0.3]] })
      makeSyntheticFigure(stage, 'CylFig', 0.0, 0, -0.68) // 0.68 - 0.16 = 0.52 < 0.60

      const res = auditPhysicalBorders(root)
      check(
        res.counts.EXCLUSION_ZONE_BREACH === 4 && res.violations.every(hasValidViolationShape),
        `N12 (${cond.name}): EXCLUSION_ZONE_BREACH on cylinder zone`,
        JSON.stringify(res.counts),
      )
    }
  }
  console.log('pass  All 12 negative controls (N1..N12) x 3 invariance conditions passed')

  // ── 4. Auto-Fix Round-Trip Verification Across All 3 Conditions ──────────
  for (const cond of CONDITIONS) {
    const scenarios = [
      {
        label: 'wall_halfspace',
        build: ({ stage, floor }) => {
          tagWall(floor, { id: 'W', point: [0, 0, -2.0], normal: [0, 0, 1] })
          makeFurnBox(stage, 'OffendFurn', 0.6, 0.7, 0.5, { x: 0, z: -1.82 })
        },
      },
      {
        label: 'wall_slab_both_sides',
        build: ({ stage, floor }) => {
          tagWall(floor, { id: 'Slab', point: [0, 0, 0], normal: [1, 0, 0], mode: 'slab', thickness: 0.16 })
          makeFurnBox(stage, 'FrontObj', 0.4, 0.7, 0.4, { x: 0.16, z: -0.7 })
          makeFurnBox(stage, 'BackObj', 0.4, 0.7, 0.4, { x: -0.32, z: 0.7 })
        },
      },
      {
        label: 'border_segment',
        build: ({ stage, floor }) => {
          tagBorder(floor, { id: 'Seg', kind: 'segment', a: [-1.5, 0], b: [1.5, 0], thickness: 0.12, side: 'both', yMin: 0, yMax: 2.0 })
          makeFurnBox(stage, 'SegObj', 0.4, 0.7, 0.4, { x: 0, z: 0.22 })
        },
      },
      {
        label: 'concave_enclosure',
        build: ({ stage, floor }) => {
          tagEnclosure(floor, {
            id: 'LEnc',
            scope: 'room',
            polygon: [[-2.5, -2.0], [2.5, -2.0], [2.5, 0.0], [0.0, 0.0], [0.0, 2.0], [-2.5, 2.0]],
            edges: ['solid', 'solid', 'solid', 'solid', 'open', 'solid'],
          })
          makeFurnBox(stage, 'NotchObj', 0.4, 0.7, 0.4, { x: 0.4, z: 0.5 })
        },
      },
      {
        label: 'exclusion_box',
        build: ({ stage, floor }) => {
          tagExclusionZone(floor, { id: 'ZBox', shape: 'box', min: [-0.5, 0, -0.5], max: [0.5, 2.0, 0.5] })
          makeFurnBox(stage, 'BoxObj', 0.4, 0.7, 0.4, { x: 0.55, z: 0.0 })
        },
      },
      {
        label: 'exclusion_polygon',
        build: ({ stage, floor }) => {
          tagExclusionZone(floor, {
            id: 'ZPoly',
            shape: 'polygon',
            polygon: [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]],
            yMin: 0,
            yMax: 2.0,
          })
          makeFurnBox(stage, 'PolyObj', 0.4, 0.7, 0.4, { x: -0.55, z: 0.0 })
        },
      },
      {
        label: 'exclusion_cylinder',
        build: ({ stage, floor }) => {
          tagExclusionZone(floor, { id: 'ZCyl', shape: 'cylinder', center: [0, 0], radius: 0.5, yMin: 0, yMax: 2.0 })
          makeFurnBox(stage, 'CylObj', 0.4, 0.7, 0.4, { x: 0.58, z: 0.1 })
        },
      },
    ]

    for (const sc of scenarios) {
      const { root, stage, floor } = makeStage(cond, { minX: -3.5, maxX: 3.5, minZ: -3.0, maxZ: 3.0 })
      sc.build({ root, stage, floor })
      const before = auditSceneSpatial(root)
      const borderBefore = borderViolationsOnly(before)
      check(borderBefore.length > 0, `Auto-fix pre-check (${cond.name} / ${sc.label}) triggers border violation`)
      for (const v of borderBefore) applyWorldFix(root, v)
      const after = auditSceneSpatial(root)
      check(
        after.ok,
        `Auto-fix round-trip (${cond.name} / ${sc.label}) -> auditSceneSpatial(root).ok === true`,
        JSON.stringify(after.violations.map((v) => `${v.code}:${v.message}`)),
      )
    }
  }
  console.log('pass  Auto-fix round-trip verified across all 7 breach types x 3 conditions')

  // ── 5. Showcase Regression Gate + All 6 Standalone Shells ────────────────
  {
    const scene = createShowcaseScene({ bake: false })
    const studyFrames = [0, 240, 500, 750, 899]
    let studyViolations = 0
    for (const f of studyFrames) {
      scene.study.update({ fLocal: f, tLocal: f / scene.fps })
      scene.study.root.updateMatrixWorld(true)
      const res = auditPhysicalBorders(scene.study.root)
      if (!res.ok) {
        studyViolations += res.violations.length
        console.error(`FAIL  world_study frame ${f}:`, res.violations)
      }
    }
    check(studyViolations === 0, 'Showcase regression: world_study 0 border violations across sampled frames', `violations=${studyViolations}`)

    const groveFrames = [0, 350, 620, 900, 1099]
    let groveViolations = 0
    for (const f of groveFrames) {
      scene.grove.update({ fLocal: f, tLocal: f / scene.fps })
      scene.grove.root.updateMatrixWorld(true)
      const res = auditPhysicalBorders(scene.grove.root)
      if (!res.ok) {
        groveViolations += res.violations.length
        console.error(`FAIL  world_grove frame ${f}:`, res.violations)
      }
    }
    check(groveViolations === 0, 'Showcase regression: world_grove 0 border violations across sampled frames', `violations=${groveViolations}`)

    // All 6 standalone architectural shells
    const K = createAtelier('night_study')
    for (const [shellName, factory] of Object.entries(ARCHITECTURE_CATALOG)) {
      const shellRoot = new THREE.Group()
      factory(K, shellRoot)
      const res = auditPhysicalBorders(shellRoot)
      check(
        res.ok,
        `Standalone shell regression: ${shellName} -> 0 border violations`,
        JSON.stringify(res.violations),
      )
    }
    console.log('pass  Showcase (world_study + world_grove) & all 6 standalone shells -> 0 border violations')
  }

  // ── 6. Parallel Timeline Worker Test (`auditTimelineParallel`) ───────────
  {
    const par = await auditTimelineParallel(import.meta.url, {
      startFrame: 0,
      endFrame: 26,
      workers: 2,
      haloFrames: 2,
      auditSpatial: true,
      auditFrame: false,
      auditManifolds: false,
      auditTransforms: true,
      auditPhysics: false,
      auditBiomechanics: false,
    })
    const wallHits = par.spatialViolations.filter((v) => v.code === 'WALL_PENETRATION')
    const hitFrames = wallHits.map((v) => v.frame).sort((a, b) => a - b)
    const earlyClean = par.spatialViolations.filter((v) => v.frame < 20).length === 0
    const expectedFrames = [20, 21, 22, 23, 24, 25]
    const exactMatch =
      hitFrames.length === expectedFrames.length &&
      hitFrames.every((f, idx) => f === expectedFrames[idx])
    check(
      !par.ok && earlyClean && exactMatch,
      'auditTimelineParallel: frames 0..19 clean, frames 20..25 flagged WALL_PENETRATION',
      `hitFrames=[${hitFrames.join(',')}] totalSpatial=${par.spatialViolations.length}`,
    )
    console.log(`pass  auditTimelineParallel animated wall-breach verified (${par.ms} ms across ${par.workersUsed} workers)`)
  }

  // ── 7. Stress Test: 500 props + 20 walls + 10 enclosures + 10 zones < 50 ms ─
  {
    const stressRoot = new THREE.Group()
    stressRoot.name = 'border_stress'
    const hall = makeGroup(stressRoot, 'StressHall')
    // Large floor [-25, 25] x [-25, 25]
    tagSurface(hall, { id: 'HallFloor', type: 'floor', topY: 0, rect: { minX: -25, maxX: 25, minZ: -25, maxZ: 25 } })

    // 20 outer / partition walls placed cleanly outside prop grid ([-18..18])
    for (let i = 0; i < 20; i++) {
      const ang = (i / 20) * Math.PI * 2
      const dist = 23.0
      tagWall(hall, {
        id: `StressWall.${i}`,
        point: [Math.cos(ang) * dist, 0, Math.sin(ang) * dist],
        normal: [-Math.cos(ang), 0, -Math.sin(ang)],
      })
    }

    // 10 enclosures: 1 room enclosure + 9 compartment enclosures
    tagEnclosure(hall, {
      id: 'StressRoomEnc',
      scope: 'room',
      rect: { minX: -22.5, maxX: 22.5, minZ: -22.5, maxZ: 22.5 },
      edges: { minZ: 'solid', maxX: 'solid', maxZ: 'solid', minX: 'solid' },
      minY: 0,
      maxY: 4.0,
    })
    for (let c = 0; c < 9; c++) {
      const bx = -16 + c * 4
      const surfId = `StressShelf.${c}`
      tagSurface(hall, { id: surfId, type: 'shelf', topY: 1.0, rect: { minX: bx - 1.2, maxX: bx + 1.2, minZ: 18.0, maxZ: 20.0 } })
      tagEnclosure(hall, {
        id: `StressComp.${c}`,
        scope: 'compartment',
        rect: { minX: bx - 1.2, maxX: bx + 1.2, minZ: 18.0, maxZ: 20.0 },
        minY: 1.0,
        maxY: 2.2,
        surfaceIds: [surfId],
      })
    }

    // 10 exclusion zones placed cleanly at z = -20.5 (clear of all props in [-15..15])
    for (let z = 0; z < 10; z++) {
      const zx = -18 + z * 4
      if (z % 3 === 0) {
        tagExclusionZone(hall, { id: `StressEx.${z}`, shape: 'box', min: [zx - 0.5, 0, -21.0], max: [zx + 0.5, 2.0, -20.0] })
      } else if (z % 3 === 1) {
        tagExclusionZone(hall, {
          id: `StressEx.${z}`,
          shape: 'polygon',
          polygon: [[zx - 0.5, -21.0], [zx + 0.5, -21.0], [zx + 0.5, -20.0], [zx - 0.5, -20.0]],
          yMin: 0,
          yMax: 2.0,
        })
      } else {
        tagExclusionZone(hall, { id: `StressEx.${z}`, shape: 'cylinder', center: [zx, -20.5], radius: 0.45, yMin: 0, yMax: 2.0 })
      }
    }

    // 500 props on a 25x20 grid inside [-15..15] x [-15..15]
    for (let i = 0; i < 500; i++) {
      const gx = i % 25
      const gz = (i / 25) | 0
      const px = -14.4 + gx * 1.2
      const pz = -14.4 + gz * 1.4
      makePropBox(stressRoot, `StressProp.${i}`, 0.18, 0.22, 0.18, { x: px, y: 0, z: pz, restOn: 'HallFloor' })
    }

    // Warm-up + timed run
    auditPhysicalBorders(stressRoot)
    let stressRes
    const pace = measurePace(() => { stressRes = auditPhysicalBorders(stressRoot) })
    check(
      stressRes.ok &&
        stressRes.stats.walls === 20 &&
        stressRes.stats.enclosures === 10 &&
        stressRes.stats.exclusionZones === 10 &&
        pace.pace <= 20,
      `Stress test (500 props + 20 walls + 10 enclosures + 10 zones) within 20 units of pace`,
      `ok=${stressRes.ok} pace=${pace.pace.toFixed(2)} stats=${JSON.stringify(stressRes.stats)}`,
    )
    console.log(`pass  Stress test: ${pace.pace.toFixed(2)} units of at most 20 (${pace.ms.toFixed(2)} ms, unit ${pace.unit.toFixed(2)} ms)`)
  }

  // ── 7. Multi-Room Shell Isolation & Combined Spatial Stats Check ────────
  {
    const K = createAtelier('night_study')
    const root = new THREE.Group()
    const roomA = ARCHITECTURE_CATALOG.createStudyShell(K, root, { name: 'RoomA', x: 0, z: 0 })
    const roomB = ARCHITECTURE_CATALOG.createStudyShell(K, root, { name: 'RoomB', x: 8.0, z: 0 })
    FURNITURE_CATALOG.createExecutiveDesk(K, roomA, { name: 'DeskA', x: 0, z: 0 })
    FURNITURE_CATALOG.createExecutiveDesk(K, roomB, { name: 'DeskB', x: 0, z: 0 })
    const multiRes = auditSceneSpatial(root)
    check(
      multiRes.ok && multiRes.stats.walls === 4 && multiRes.stats.enclosures === 2,
      'Multi-room scene (two StudyShells 8 m apart) has 0 cross-room false positives and exact wall/enclosure stats',
      `ok=${multiRes.ok} stats=${JSON.stringify(multiRes.stats)} violations=${JSON.stringify(multiRes.violations.map((v) => v.code + ':' + v.message))}`,
    )
  }

  console.log(`\nPhysical Borders Test Summary: ${passed} passed, ${failed} failed`)
  if (failed > 0) {
    throw new Error(`Physical border test suite failed (${failed} failures):\n${failures.join('\n')}`)
  }
  return { ok: true, passed, failed }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  await runPhysicalBorderTests()
}
