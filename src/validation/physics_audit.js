/**
 * NEngine Physics, Biomechanics & Determinism Validation Engine (Pure CPU)
 *
 * Covers:
 *   - Closed-manifold winding & positive signed volume (`auditManifolds`)
 *   - Finite invertible transforms & finite vertices (`auditTransforms`)
 *   - Biomechanical arm speed (<= 4 deg/f), elbow floor, foot skate (<= 2 mm),
 *     IK reach residual, and grip slip (<= 1.5 mm) (`createMotionProbe`, `measureGripSlip`)
 *   - Permanent biomechanical gates: `no_crab_walk` & `no_floating_idle_hands`
 *     (`auditNoCrabWalk`, `auditNoFloatingIdleHands`, `createBiomechanicalProbe`)
 *   - 3-Order Forward / Reverse / LCG-1729 Shuffled 64-bit FNV-1a Seek Parity
 *     (`createDigest`, `shuffled`, `computeSceneSignature`, `auditSeekParity`)
 *   - Temporal edge-flicker second-difference audit (`auditTemporalFlicker`)
 *   - Conveyor / circulating prop visibility & teleportation continuity (`auditConveyorContinuity`)
 */

import { THREE } from '../core/three.js'
import { assertClothesDraped } from '../characters/clothing.js'
import { manifoldReport, signedVolumeOf } from './geometry.js'

export const PHYSICS_LIMITS = Object.freeze({
  armDegPerFrame: 4,
  footSkate: 0.002,
  gripSlip: 0.0015,
  handoffError: 0.015,
  elbowFloorSlack: 0.004,
  reachResidual: 0.001,
  // Locomotion heading alignment (`no_crab_walk`)
  crabWalkMaxAngleDeg: 25,
  crabWalkMaxDistRatio: 0.107,
  crabWalkMaxDurSec: 0.30,
  crabWalkDurDistRatio: 0.088,
  crabWalkBackwardMaxDistRatio: 0.115,
  crabWalkMinSpeedRatio: 0.08,
  // Seated / table-resting hand grounding (`no_floating_idle_hands`)
  floatingHandMaxGapRatio: 0.003,
  floatingHandMaxIdleSec: 0.60,
  floatingHandMaxGestureSec: 3.5,
  floatingHandIdleSpeedRatio: 0.035,
})

// ── Deterministic LCG-1729 & Streaming 64-Bit FNV-1a Digest ─────────────────

export function lcg(seed = 1729) {
  let state = seed >>> 0
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state / 4294967296
  }
}

export function shuffled(items, seed = 1729) {
  const out = items.slice()
  const next = lcg(seed)
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    const tmp = out[i]
    out[i] = out[j]
    out[j] = tmp
  }
  return out
}

/**
 * Streaming 64-bit FNV-1a digest over raw IEEE-754 float64 bytes
 * (offset basis 0xcbf29ce484222325, prime 0x100000001b3).
 * Folds -0 onto +0 without rounding, so equal digests mean bit-identical state.
 */
export function createDigest() {
  let hi = 0xcbf29ce4
  let lo = 0x84222325
  const f64 = new Float64Array(1)
  const bytes = new Uint8Array(f64.buffer)

  const step = (byte) => {
    lo = (lo ^ byte) >>> 0
    const t0 = (lo & 0xffff) * 0x1b3
    const t1 = (lo >>> 16) * 0x1b3 + (t0 >>> 16)
    hi = (Math.imul(hi, 0x1b3) + (t1 >>> 16) + ((lo << 8) >>> 0)) >>> 0
    lo = (((t1 & 0xffff) << 16) | (t0 & 0xffff)) >>> 0
  }

  return {
    mix(value) {
      f64[0] = value === 0 ? 0 : value
      for (let i = 0; i < 8; i++) step(bytes[i])
    },
    mixUint32(value) {
      const v = value >>> 0
      step(v & 0xff)
      step((v >>> 8) & 0xff)
      step((v >>> 16) & 0xff)
      step((v >>> 24) & 0xff)
    },
    mixBytes(text) {
      for (let i = 0; i < text.length; i++) step(text.charCodeAt(i) & 0xff)
    },
    hi() {
      return hi >>> 0
    },
    lo() {
      return lo >>> 0
    },
    pair() {
      return [hi >>> 0, lo >>> 0]
    },
    hex() {
      return hi.toString(16).padStart(8, '0') + lo.toString(16).padStart(8, '0')
    },
  }
}

export function parseDigestHex(hexStr) {
  const hi = parseInt(hexStr.slice(0, 8), 16) >>> 0
  const lo = parseInt(hexStr.slice(8, 16), 16) >>> 0
  return [hi, lo]
}

export function formatDigestPair(hi, lo) {
  return (hi >>> 0).toString(16).padStart(8, '0') + (lo >>> 0).toString(16).padStart(8, '0')
}

/**
 * Deterministic 64-bit FNV-1a scene signature over world transforms, visibility,
 * light parameters, and optional dynamic vertex buffers.
 */
export function computeSceneSignature(root, { includeDynamicVertices = true, camera = null } = {}) {
  if (includeDynamicVertices) assertClothesDraped(root, 'computeSceneSignature')
  root.updateMatrixWorld(true)
  const digest = createDigest()

  const visit = (o) => {
    digest.mix(o.visible ? 1 : 0)
    const e = o.matrixWorld.elements
    for (let i = 0; i < 16; i++) digest.mix(e[i])
    if (o.isLight) {
      digest.mix(o.intensity)
      if (o.color) {
        digest.mix(o.color.r)
        digest.mix(o.color.g)
        digest.mix(o.color.b)
      }
    }
    if (
      includeDynamicVertices &&
      o.isMesh &&
      (o.userData?.nxDynamicVertices || o.userData?.nxDynamicGeometry) &&
      o.geometry?.attributes?.position
    ) {
      const arr = o.geometry.attributes.position.array
      for (let i = 0; i < arr.length; i++) digest.mix(arr[i])
    }
    const children = o.children
    for (let i = 0; i < children.length; i++) visit(children[i])
  }

  visit(root)

  if (camera) {
    camera.updateMatrixWorld(true)
    const ce = camera.matrixWorld.elements
    const pe = camera.projectionMatrix.elements
    for (let i = 0; i < 16; i++) digest.mix(ce[i])
    for (let i = 0; i < 16; i++) digest.mix(pe[i])
  }

  return digest.hex()
}

// ── Closed-Manifold & Finite Transform Audits ───────────────────────────────

function describe(o) {
  const names = []
  for (let p = o; p && names.length < 3; p = p.parent) if (p.name) names.push(p.name)
  return names.reverse().join(' > ') || 'mesh'
}

/**
 * Every solid must be a closed two-manifold with outward winding (positive signed volume).
 * Baked meshes are checked shell-by-shell via `geometry.userData.nxShells`.
 * Declared-open sheets (`userData.nxOpen`) are skipped.
 */
export function auditManifolds(root) {
  assertClothesDraped(root, 'auditManifolds')
  const open = []
  const inverted = []
  let checked = 0
  let triangles = 0
  root.traverse((o) => {
    if (!o.isMesh || o.userData.nxOpen) return
    const pos = o.geometry.attributes.position.array
    const idx = o.geometry.index ? o.geometry.index.array : null
    const shells = o.geometry.userData.nxShells || [
      { start: 0, count: idx ? idx.length : pos.length / 3, solid: true, open: null },
    ]
    for (const shell of shells) {
      if (shell.open) continue
      checked++
      const rep = manifoldReport(pos, idx, shell.start, shell.count)
      triangles += rep.triangles
      if (!rep.closed) {
        open.push({ mesh: describe(o), boundary: rep.boundary, nonManifold: rep.nonManifold })
      } else if (signedVolumeOf(pos, idx, shell.start, shell.count) <= 0) {
        inverted.push({ mesh: describe(o) })
      }
    }
  })
  return { ok: open.length === 0 && inverted.length === 0, checked, triangles, open, inverted }
}

/**
 * Verifies finite, invertible world transforms and finite vertex coordinates under `root`.
 */
export function auditTransforms(root) {
  assertClothesDraped(root, 'auditTransforms')
  root.updateMatrixWorld(true)
  const bad = []
  let objects = 0
  let vertices = 0
  root.traverse((o) => {
    objects++
    const e = o.matrixWorld.elements
    let finite = true
    for (let i = 0; i < 16; i++) {
      if (!Number.isFinite(e[i])) {
        finite = false
        break
      }
    }
    const det =
      e[0] * (e[5] * e[10] - e[6] * e[9]) -
      e[4] * (e[1] * e[10] - e[2] * e[9]) +
      e[8] * (e[1] * e[6] - e[2] * e[5])
    if (!finite) {
      bad.push({ object: describe(o), reason: 'non-finite matrix' })
    } else if (Math.abs(det) < 1e-12) {
      bad.push({ object: describe(o), reason: 'degenerate scale' })
    }
    if (o.isMesh) {
      const arr = o.geometry.attributes.position.array
      vertices += arr.length / 3
      for (let i = 0; i < arr.length; i++) {
        if (!Number.isFinite(arr[i])) {
          bad.push({ object: describe(o), reason: 'non-finite vertex' })
          break
        }
      }
    }
  })
  return { ok: bad.length === 0, objects, vertices, invalid: bad }
}

// ── Motion Probe (Foot Skate, Arm Speed, Elbow Floor, Reach Residual, Grip) ─

function vecDist3(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)
}

const _mpHeel = new THREE.Vector3()
const _mpBall = new THREE.Vector3()
const _mpToe = new THREE.Vector3()
const _mpTmp = new THREE.Vector3()
const _mpStageInv = new THREE.Matrix4()
const _mpAnkleY = 0.096
const _mpHeelZ = 0.055
const _mpBallZ = 0.118
const _mpToeRelZ = 0.074

function resolveFigureFoot(st, i) {
  if (!st) return null
  if (Array.isArray(st.feet) && st.feet[i]) return st.feet[i]
  return i === 0 ? (st.rightFoot || null) : (st.leftFoot || null)
}

function resolveFigureHand(st, i) {
  if (!st) return null
  if (Array.isArray(st.hands) && st.hands[i]) return st.hands[i]
  return i === 0 ? (st.rightHand || null) : (st.leftHand || null)
}

function resolveStagePointInto(figure, ref, out) {
  if (!ref) return null
  if (ref.isObject3D) {
    ref.updateWorldMatrix(true, false)
    if (typeof figure?.stagePoint === 'function') {
      figure.stagePoint(ref, out)
      return out
    }
    ref.getWorldPosition(out)
    if (figure?.root?.parent) {
      figure.root.parent.updateWorldMatrix(true, false)
      figure.root.parent.worldToLocal(out)
    }
    return out
  }
  if (typeof ref === 'object' && ('anchor' in ref || 'obj' in ref)) {
    let targetObj = null
    if (ref.anchor?.isObject3D) {
      targetObj = ref.anchor
    } else if (typeof ref.anchor === 'string' && ref.obj?.userData?.anchors?.[ref.anchor]?.isObject3D) {
      targetObj = ref.obj.userData.anchors[ref.anchor]
    } else if (ref.obj?.isObject3D) {
      targetObj = ref.obj
    }
    if (!targetObj) {
      return resolveStagePointInto(figure, ref.anchor, out)
    }
    targetObj.updateWorldMatrix(true, false)
    if (Array.isArray(ref.localPoint) && ref.localPoint.length >= 3) {
      out.set(ref.localPoint[0], ref.localPoint[1], ref.localPoint[2]).applyMatrix4(targetObj.matrixWorld)
      if (figure?.root?.parent) {
        figure.root.parent.updateWorldMatrix(true, false)
        figure.root.parent.worldToLocal(out)
      }
    } else if (typeof figure?.stagePoint === 'function') {
      figure.stagePoint(targetObj, out)
    } else {
      targetObj.getWorldPosition(out)
      if (figure?.root?.parent) {
        figure.root.parent.updateWorldMatrix(true, false)
        figure.root.parent.worldToLocal(out)
      }
    }
    if (Array.isArray(ref.offset) && ref.offset.length >= 3) {
      out.x += ref.offset[0]
      out.y += ref.offset[1]
      out.z += ref.offset[2]
    } else if (ref.offset && Number.isFinite(ref.offset.x) && Number.isFinite(ref.offset.y) && Number.isFinite(ref.offset.z)) {
      out.x += ref.offset.x
      out.y += ref.offset.y
      out.z += ref.offset.z
    }
    return out
  }
  if (Array.isArray(ref) && ref.length >= 3) {
    return out.set(ref[0], ref[1], ref[2])
  }
  if (Number.isFinite(ref.x) && Number.isFinite(ref.y) && Number.isFinite(ref.z)) {
    return out.set(ref.x, ref.y, ref.z)
  }
  return null
}

function computeLiveFootPoints(figure, i, foot, outHeel, outBall, outToe) {
  const leg = figure?.legs?.[i]
  if (leg && leg.end) {
    const parent = figure.root?.parent || null
    outHeel.set(0, -_mpAnkleY, -_mpHeelZ).applyMatrix4(leg.end.matrixWorld)
    outBall.set(0, -_mpAnkleY, _mpBallZ).applyMatrix4(leg.end.matrixWorld)
    if (leg.toePivot) {
      outToe.set(0, 0, _mpToeRelZ).applyMatrix4(leg.toePivot.matrixWorld)
    } else {
      outToe.set(0, -_mpAnkleY, _mpBallZ + _mpToeRelZ).applyMatrix4(leg.end.matrixWorld)
    }
    if (parent) {
      _mpStageInv.copy(parent.matrixWorld).invert()
      outHeel.applyMatrix4(_mpStageInv)
      outBall.applyMatrix4(_mpStageInv)
      outToe.applyMatrix4(_mpStageInv)
    }
    const soleY = Number.isFinite(foot?.soleY) ? foot.soleY : Math.min(outHeel.y, outBall.y, outToe.y)
    return { live: true, soleY }
  }
  if (foot?.contact) {
    outHeel.set(foot.contact.x, foot.contact.y, foot.contact.z)
    outBall.copy(outHeel)
    outToe.copy(outHeel)
    const soleY = Number.isFinite(foot.soleY) ? foot.soleY : foot.contact.y
    return { live: false, soleY }
  }
  return { live: false, soleY: NaN }
}

/**
 * Zero-GC per-frame motion probe. Call `sample(frame)` on consecutive frames
 * (including any halo frames before `coreStart`), then `report()`.
 * Measures planted-foot skate (<= 2 mm), live sole height, arm angular speed in the
 * figure's facing frame (<= 4 deg/f), elbow floor, IK reach residual, and grip slip
 * (<= 1.5 mm). Requires non-zero foot and hand sample coverage when figures exist.
 */
export function createMotionProbe(figures, limits = PHYSICS_LIMITS, opts = {}) {
  const L = limits === PHYSICS_LIMITS ? limits : { ...PHYSICS_LIMITS, ...limits }
  const coreStart = opts.coreStart ?? -Infinity
  const coreEnd = opts.coreEnd ?? Infinity

  const tracks = figures.map((figure) => ({
    figure,
    lastFrame: null,
    sampledFootFrames: 0,
    sampledHandFrames: 0,
    feet: [
      { has: false, planted: false, pitch: 0, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, bx: 0, by: 0, bz: 0 },
      { has: false, planted: false, pitch: 0, x: 0, y: 0, z: 0, hx: 0, hy: 0, hz: 0, bx: 0, by: 0, bz: 0 },
    ],
    arms: [
      { has: false, ux: 0, uy: 0, uz: 0, fx: 0, fy: 0, fz: 0 },
      { has: false, ux: 0, uy: 0, uz: 0, fx: 0, fy: 0, fz: 0 },
    ],
    worst: { skate: 0, soleErr: 0, armDeg: 0, elbowDip: 0, residual: 0, gripSlip: 0 },
    at: {},
  }))

  const radToDeg = 180 / Math.PI

  function sample(frame) {
    const inCore = frame >= coreStart && frame < coreEnd
    for (let ti = 0; ti < tracks.length; ti++) {
      const tr = tracks[ti]
      const st = tr.figure.state
      const pose = tr.figure.pose || null
      const yaw = pose?.root?.yaw ?? tr.figure.root?.rotation?.y ?? 0
      const consecutive = tr.lastFrame !== null && frame - tr.lastFrame === 1
      const c = Math.cos(yaw)
      const s = Math.sin(yaw)

      const note = (key, value) => {
        if (inCore && Number.isFinite(value) && value > tr.worst[key]) {
          tr.worst[key] = value
          tr.at[key] = frame
        }
      }

      let frameFootSampled = false
      let frameHandSampled = false

      for (let i = 0; i < 2; i++) {
        const foot = resolveFigureFoot(st, i)
        const prevFoot = tr.feet[i]
        if (foot && foot.contact) {
          const liveFoot = computeLiveFootPoints(tr.figure, i, foot, _mpHeel, _mpBall, _mpToe)
          const pitch = Number.isFinite(foot.pitch) ? foot.pitch : 0
          if (
            Number.isFinite(foot.contact.x) &&
            Number.isFinite(foot.contact.y) &&
            Number.isFinite(foot.contact.z) &&
            Number.isFinite(liveFoot.soleY)
          ) {
            frameFootSampled = true
          }
          if (foot.planted && liveFoot.live && pose?.feet?.[i]?.pos && Number.isFinite(liveFoot.soleY)) {
            const expectedY = pose.feet[i].pos[1]
            if (Number.isFinite(expectedY)) note('soleErr', Math.abs(liveFoot.soleY - expectedY))
          }
          if (consecutive && prevFoot.has && prevFoot.planted && foot.planted) {
            let skate = Math.hypot(
              foot.contact.x - prevFoot.x,
              foot.contact.y - prevFoot.y,
              foot.contact.z - prevFoot.z,
            )
            if (liveFoot.live) {
              const heelSkate = Math.hypot(_mpHeel.x - prevFoot.hx, _mpHeel.y - prevFoot.hy, _mpHeel.z - prevFoot.hz)
              const ballSkate = Math.hypot(_mpBall.x - prevFoot.bx, _mpBall.y - prevFoot.by, _mpBall.z - prevFoot.bz)
              if (pitch < -1e-4 && prevFoot.pitch < -1e-4) {
                skate = Math.max(skate, heelSkate)
              } else if (pitch > 1e-4 && prevFoot.pitch > 1e-4) {
                skate = Math.max(skate, ballSkate)
              } else if (Math.abs(pitch) <= 1e-4 && Math.abs(prevFoot.pitch) <= 1e-4) {
                skate = Math.max(skate, heelSkate, ballSkate)
              }
            }
            note('skate', skate)
          }
          prevFoot.has = true
          prevFoot.planted = Boolean(foot.planted)
          prevFoot.pitch = pitch
          prevFoot.x = foot.contact.x
          prevFoot.y = foot.contact.y
          prevFoot.z = foot.contact.z
          prevFoot.hx = _mpHeel.x; prevFoot.hy = _mpHeel.y; prevFoot.hz = _mpHeel.z
          prevFoot.bx = _mpBall.x; prevFoot.by = _mpBall.y; prevFoot.bz = _mpBall.z
          note('residual', foot.residual || 0)
        }

        const hand = resolveFigureHand(st, i)
        if (hand && hand.shoulder && hand.elbow && hand.wrist) {
          const poseHand = pose?.hands?.[i] || null
          if (
            Number.isFinite(hand.elbow.x) &&
            Number.isFinite(hand.wrist.y) &&
            Number.isFinite(hand.shoulder.z)
          ) {
            frameHandSampled = true
          }
          note('residual', hand.residual || 0)

          // Upper arm direction in figure-local facing frame
          let dx = hand.elbow.x - hand.shoulder.x
          let dy = hand.elbow.y - hand.shoulder.y
          let dz = hand.elbow.z - hand.shoulder.z
          let inv = 1 / (Math.hypot(dx, dy, dz) || 1)
          const ux = (dx * c - dz * s) * inv
          const uy = dy * inv
          const uz = (dx * s + dz * c) * inv

          // Forearm direction in figure-local facing frame
          dx = hand.wrist.x - hand.elbow.x
          dy = hand.wrist.y - hand.elbow.y
          dz = hand.wrist.z - hand.elbow.z
          inv = 1 / (Math.hypot(dx, dy, dz) || 1)
          const fx = (dx * c - dz * s) * inv
          const fy = dy * inv
          const fz = (dx * s + dz * c) * inv

          const prevArm = tr.arms[i]
          if (consecutive && prevArm.has) {
            const dotU = Math.max(-1, Math.min(1, ux * prevArm.ux + uy * prevArm.uy + uz * prevArm.uz))
            const dotF = Math.max(-1, Math.min(1, fx * prevArm.fx + fy * prevArm.fy + fz * prevArm.fz))
            const deg = Math.max(Math.acos(dotU), Math.acos(dotF)) * radToDeg
            note('armDeg', deg)
          }
          prevArm.has = true
          prevArm.ux = ux; prevArm.uy = uy; prevArm.uz = uz
          prevArm.fx = fx; prevArm.fy = fy; prevArm.fz = fz

          const elbowFloor = hand.elbowFloor ?? poseHand?.floor ?? null
          if (elbowFloor != null) {
            note('elbowDip', elbowFloor - hand.elbow.y)
          }

          const poseGripTarget = Array.isArray(pose?.gripTargets)
            ? pose.gripTargets.find((g) => g && g.hand === i) || null
            : null
          const gripRef = hand.grip ?? hand.gripAnchor ?? poseHand?.grip ?? poseHand?.gripAnchor ?? poseGripTarget ?? null
          if (gripRef && hand.grasp) {
            const target = resolveStagePointInto(tr.figure, gripRef, _mpTmp)
            if (target) note('gripSlip', vecDist3(hand.grasp, target))
          }
          if ((hand.wristLocked || pose?.wristLocked) && hand.target && hand.grasp) {
            const tgt = resolveStagePointInto(tr.figure, hand.target, _mpTmp)
            if (tgt) note('residual', vecDist3(hand.grasp, tgt))
          }
        }
      }

      if (inCore) {
        if (frameFootSampled) tr.sampledFootFrames++
        if (frameHandSampled) tr.sampledHandFrames++
      }
      tr.lastFrame = frame
    }
  }

  function report() {
    const rows = tracks.map((tr) => ({
      figure: tr.figure.name || 'figure',
      ...tr.worst,
      sampledFootFrames: tr.sampledFootFrames,
      sampledHandFrames: tr.sampledHandFrames,
      at: { ...tr.at },
    }))
    const worst = (key) => Math.max(0, ...rows.map((r) => r[key]))
    const sampledFootFrames = rows.reduce((s, r) => s + r.sampledFootFrames, 0)
    const sampledHandFrames = rows.reduce((s, r) => s + r.sampledHandFrames, 0)
    const violations = []
    for (const r of rows) {
      if (r.sampledFootFrames <= 0) {
        violations.push({
          code: 'ZERO_FOOT_COVERAGE',
          figure: r.figure,
          measured: 0,
          required: 1,
          message: `${r.figure}: 0 foot frames sampled`,
        })
      }
      if (r.sampledHandFrames <= 0) {
        violations.push({
          code: 'ZERO_HAND_COVERAGE',
          figure: r.figure,
          measured: 0,
          required: 1,
          message: `${r.figure}: 0 hand frames sampled`,
        })
      }
      if (r.skate > L.footSkate) {
        violations.push({
          code: 'FOOT_SKATE',
          figure: r.figure,
          measured: r.skate,
          required: L.footSkate,
          frame: r.at.skate,
        })
      }
      if (r.soleErr > L.footSkate) {
        violations.push({
          code: 'FOOT_SOLE_LIFT',
          figure: r.figure,
          measured: r.soleErr,
          required: L.footSkate,
          frame: r.at.soleErr,
        })
      }
      if (r.armDeg > L.armDegPerFrame) {
        violations.push({
          code: 'ARM_SPEED',
          figure: r.figure,
          measured: r.armDeg,
          required: L.armDegPerFrame,
          frame: r.at.armDeg,
        })
      }
      if (r.elbowDip > L.elbowFloorSlack) {
        violations.push({
          code: 'ELBOW_BELOW_FLOOR',
          figure: r.figure,
          measured: r.elbowDip,
          required: L.elbowFloorSlack,
          frame: r.at.elbowDip,
        })
      }
      if (r.residual > L.reachResidual) {
        violations.push({
          code: 'REACH_RESIDUAL',
          figure: r.figure,
          measured: r.residual,
          required: L.reachResidual,
          frame: r.at.residual,
        })
      }
      if (r.gripSlip > L.gripSlip) {
        violations.push({
          code: 'GRIP_SLIP',
          figure: r.figure,
          measured: r.gripSlip,
          required: L.gripSlip,
          frame: r.at.gripSlip,
        })
      }
    }
    return {
      ok: violations.length === 0,
      violations,
      rows,
      footSkate: worst('skate'),
      soleErr: worst('soleErr'),
      armDegPerFrame: worst('armDeg'),
      elbowDip: worst('elbowDip'),
      residual: worst('residual'),
      gripSlip: worst('gripSlip'),
      sampledFootFrames,
      sampledHandFrames,
      figuresCount: figures.length,
    }
  }

  return { sample, report }
}

// Distance between a hand's solved grasp point and a grip anchor, in stage metres.
export function measureGripSlip(figure, hand, anchor) {
  const h = resolveFigureHand(figure.state, hand)
  const grasp = h.grasp
  const target = resolveStagePointInto(figure, anchor, _mpTmp)
  return vecDist3(grasp, target)
}

// ── Biomechanical Gates: `no_crab_walk` & `no_floating_idle_hands` ──────────

function signedAngle(rad) {
  return Math.atan2(Math.sin(rad), Math.cos(rad))
}

/**
 * Evaluates `no_crab_walk` over a time-ordered locomotion trace for one figure.
 * Each sample: `{ frame, x, z, yaw, s = 1, allowBackward = false, stageRun = 0 }`.
 */
export function auditNoCrabWalk(
  samples,
  { figure = 'figure', fps = 60, stride = 1, limits = PHYSICS_LIMITS } = {},
) {
  const L = limits === PHYSICS_LIMITS ? limits : { ...PHYSICS_LIMITS, ...limits }
  const violations = []
  if (!samples || samples.length < 2) return { ok: true, violations }

  const dt = stride / fps
  const alphaTol = (L.crabWalkMaxAngleDeg * Math.PI) / 180
  const backTol = (155 * Math.PI) / 180
  let span = null

  const flush = () => {
    if (!span) return
    const s = span.s
    const isBack = span.kind === 'backward_slide'
    const violated = isBack
      ? (!span.allowBackward && span.dist > L.crabWalkBackwardMaxDistRatio * s)
      : (
        span.dist > L.crabWalkMaxDistRatio * s ||
        (span.durationSec > L.crabWalkMaxDurSec && span.dist > L.crabWalkDurDistRatio * s)
      )
    if (violated) {
      violations.push({
        code: 'no_crab_walk',
        figure,
        kind: span.kind,
        frame: span.startFrame,
        startFrame: span.startFrame,
        endFrame: span.endFrame,
        maxHeadingErrDeg: Number(((span.maxErrRad * 180) / Math.PI).toFixed(2)),
        misalignedDist: Number(span.dist.toFixed(4)),
        durationSec: Number(span.durationSec.toFixed(3)),
      })
    }
    span = null
  }

  for (let i = 0; i < samples.length; i++) {
    const cur = samples[i]
    const s = cur.s ?? 1
    const run = cur.stageRun ?? 0
    const prev = i > 0 && (samples[i - 1].stageRun ?? 0) === run && cur.frame - samples[i - 1].frame === stride
      ? samples[i - 1]
      : null
    const next = i + 1 < samples.length && (samples[i + 1].stageRun ?? 0) === run && samples[i + 1].frame - cur.frame === stride
      ? samples[i + 1]
      : null
    if (!prev && !next) {
      flush()
      continue
    }
    const vx = prev && next ? (next.x - prev.x) / (2 * dt) : next ? (next.x - cur.x) / dt : (cur.x - prev.x) / dt
    const vz = prev && next ? (next.z - prev.z) / (2 * dt) : next ? (next.z - cur.z) / dt : (cur.z - prev.z) / dt
    const speed = Math.hypot(vx, vz)
    if (speed < L.crabWalkMinSpeedRatio * s) {
      flush()
      continue
    }
    const phi = Math.atan2(vx, vz)
    const alpha = Math.abs(signedAngle(cur.yaw - phi))
    if (alpha <= alphaTol) {
      flush()
      continue
    }
    const kind = alpha >= backTol ? 'backward_slide' : 'lateral_crab_walk'
    if (!span || span.kind !== kind || run !== span.stageRun || cur.frame - span.endFrame !== stride) {
      flush()
      span = {
        kind,
        stageRun: run,
        s,
        allowBackward: Boolean(cur.allowBackward),
        startFrame: cur.frame,
        endFrame: cur.frame,
        maxErrRad: alpha,
        dist: speed * dt,
        durationSec: dt,
      }
    } else {
      span.endFrame = cur.frame
      span.maxErrRad = Math.max(span.maxErrRad, alpha)
      span.dist += speed * dt
      span.durationSec += dt
      span.allowBackward = span.allowBackward && Boolean(cur.allowBackward)
    }
  }
  flush()
  return { ok: violations.length === 0, violations }
}

/**
 * Evaluates `no_floating_idle_hands` over a time-ordered hand support trace for one hand.
 * Each sample: `{ frame, px, py, pz, s = 1, handGap, elbowGap = Infinity, grounded, stageRun = 0 }`.
 */
export function auditNoFloatingIdleHands(
  samples,
  { figure = 'figure', hand = 'right', fps = 60, stride = 1, limits = PHYSICS_LIMITS } = {},
) {
  const L = limits === PHYSICS_LIMITS ? limits : { ...PHYSICS_LIMITS, ...limits }
  const violations = []
  if (!samples || samples.length < 2) return { ok: true, violations }

  const dt = stride / fps
  let idleSpan = null
  let ungroundedSpan = null
  const reportedIdleWindows = []

  const flushIdle = () => {
    if (idleSpan && idleSpan.durationSec > L.floatingHandMaxIdleSec) {
      reportedIdleWindows.push([idleSpan.startFrame, idleSpan.endFrame])
      violations.push({
        code: 'no_floating_idle_hands',
        reason: 'idle_hover',
        figure,
        hand,
        frame: idleSpan.startFrame,
        startFrame: idleSpan.startFrame,
        endFrame: idleSpan.endFrame,
        minGap: Number(idleSpan.minGap.toFixed(4)),
        elbowGap: Number.isFinite(idleSpan.minElbowGap) ? Number(idleSpan.minElbowGap.toFixed(4)) : null,
        durationSec: Number(idleSpan.durationSec.toFixed(3)),
      })
    }
    idleSpan = null
  }

  const flushUngrounded = () => {
    if (ungroundedSpan && ungroundedSpan.durationSec > L.floatingHandMaxGestureSec) {
      const overlapsIdle = reportedIdleWindows.some(
        ([a, b]) => a <= ungroundedSpan.endFrame && b >= ungroundedSpan.startFrame,
      )
      if (!overlapsIdle) {
        violations.push({
          code: 'no_floating_idle_hands',
          reason: 'prolonged_ungrounded_gesture',
          figure,
          hand,
          frame: ungroundedSpan.startFrame,
          startFrame: ungroundedSpan.startFrame,
          endFrame: ungroundedSpan.endFrame,
          minGap: Number(ungroundedSpan.minGap.toFixed(4)),
          elbowGap: Number.isFinite(ungroundedSpan.minElbowGap) ? Number(ungroundedSpan.minElbowGap.toFixed(4)) : null,
          durationSec: Number(ungroundedSpan.durationSec.toFixed(3)),
        })
      }
    }
    ungroundedSpan = null
  }

  for (let i = 0; i < samples.length; i++) {
    const cur = samples[i]
    const s = cur.s ?? 1
    const run = cur.stageRun ?? 0
    const prev = i > 0 && (samples[i - 1].stageRun ?? 0) === run && cur.frame - samples[i - 1].frame === stride
      ? samples[i - 1]
      : null
    if (!prev) {
      flushIdle()
      flushUngrounded()
    }
    const vHand = prev
      ? Math.hypot(cur.px - prev.px, cur.py - prev.py, cur.pz - prev.pz) / dt
      : 0

    const gapTol = L.floatingHandMaxGapRatio * s
    const isGrounded = cur.grounded !== undefined
      ? Boolean(cur.grounded)
      : (cur.handGap >= -0.006 * s && cur.handGap <= gapTol)

    if (isGrounded) {
      flushIdle()
      flushUngrounded()
      continue
    }

    if (!ungroundedSpan) {
      ungroundedSpan = {
        s,
        startFrame: cur.frame,
        endFrame: cur.frame,
        minGap: cur.handGap,
        minElbowGap: cur.elbowGap ?? Infinity,
        durationSec: dt,
      }
    } else {
      ungroundedSpan.endFrame = cur.frame
      if (cur.handGap < ungroundedSpan.minGap) ungroundedSpan.minGap = cur.handGap
      if ((cur.elbowGap ?? Infinity) < ungroundedSpan.minElbowGap) ungroundedSpan.minElbowGap = cur.elbowGap
      ungroundedSpan.durationSec += dt
    }

    if (vHand < L.floatingHandIdleSpeedRatio * s) {
      if (!idleSpan) {
        idleSpan = {
          s,
          startFrame: cur.frame,
          endFrame: cur.frame,
          minGap: cur.handGap,
          minElbowGap: cur.elbowGap ?? Infinity,
          durationSec: dt,
        }
      } else {
        idleSpan.endFrame = cur.frame
        if (cur.handGap < idleSpan.minGap) idleSpan.minGap = cur.handGap
        if ((cur.elbowGap ?? Infinity) < idleSpan.minElbowGap) idleSpan.minElbowGap = cur.elbowGap
        idleSpan.durationSec += dt
      }
    } else {
      flushIdle()
    }
  }
  flushIdle()
  flushUngrounded()
  return { ok: violations.length === 0, violations }
}

/**
 * Scene-graph biomechanical probe tracking all visible human figures
 * (`userData.isHumanFigure || userData.nxFigure`) across frames for both
 * `no_crab_walk` and `no_floating_idle_hands`.
 */
export function createBiomechanicalProbe(limits = PHYSICS_LIMITS) {
  const L = limits === PHYSICS_LIMITS ? limits : { ...PHYSICS_LIMITS, ...limits }
  const figRecords = new Map()
  const raycaster = new THREE.Raycaster()
  const rayOrigin = new THREE.Vector3()
  const downDir = new THREE.Vector3(0, -1, 0)
  const tmpV = new THREE.Vector3()
  const tmpW = new THREE.Vector3()
  const tmpP = new THREE.Vector3()
  const tmpAnchor = new THREE.Vector3()
  const tmpInv = new THREE.Matrix4()
  const hits = []

  const handDomeDrop = (uy, s) => {
    const u = Math.max(-1, Math.min(1, uy))
    const rW = 0.022 * s
    const hY = 0.028 * s
    return Math.sqrt(rW * rW * (1 - u * u) + hY * hY * u * u)
  }

  function isOpaqueSolid(mesh) {
    const u = mesh.userData || {}
    if (u.isContactAO || u.nonSolid || u.excludeFromContactAudit || u.isTypography || u.isSubtitle) return false
    const mat = mesh.material
    if (!mat) return false
    const list = Array.isArray(mat) ? mat : [mat]
    for (const m of list) {
      if (!m || m.visible === false || m.transparent) continue
      if (Number.isFinite(m.opacity) && m.opacity < 0.99) continue
      return true
    }
    return false
  }

  function supportYBelow(x, z, maxY, figObj, solids, declaredY) {
    let bestY = -Infinity
    if (Number.isFinite(declaredY) && declaredY <= maxY) bestY = Math.max(bestY, declaredY)
    rayOrigin.set(x, maxY + 0.02, z)
    raycaster.set(rayOrigin, downDir)
    raycaster.near = 0
    raycaster.far = 1.5
    for (let i = 0; i < solids.length; i++) {
      const entry = solids[i]
      if (entry.owner === figObj) continue
      if (!entry.aabb) {
        if (entry.mesh.isBatchedMesh) {
          if (!entry.mesh.boundingBox && typeof entry.mesh.computeBoundingBox === 'function') {
            entry.mesh.computeBoundingBox()
          }
          entry.aabb = entry.mesh.boundingBox
            ? entry.mesh.boundingBox.clone().applyMatrix4(entry.mesh.matrixWorld)
            : new THREE.Box3()
        } else {
          const g = entry.mesh.geometry
          if (!g.boundingBox) g.computeBoundingBox()
          entry.aabb = g.boundingBox ? g.boundingBox.clone().applyMatrix4(entry.mesh.matrixWorld) : new THREE.Box3()
        }
      }
      const bb = entry.aabb
      if (x < bb.min.x - 1e-4 || x > bb.max.x + 1e-4 || z < bb.min.z - 1e-4 || z > bb.max.z + 1e-4) continue
      if (bb.min.y > maxY) continue
      hits.length = 0
      entry.mesh.raycast(raycaster, hits)
      for (let k = 0; k < hits.length; k++) {
        const py = hits[k].point.y
        if (py <= maxY && py > bestY) bestY = py
      }
    }
    return bestY
  }

  function nearGripOrHeldProp(worldPt, s, gripAnchors, heldBoxes) {
    const tol = 0.028 * s
    const tolSq = tol * tol
    for (let i = 0; i < gripAnchors.length; i++) {
      const a = gripAnchors[i]
      const dx = worldPt.x - a.x
      const dy = worldPt.y - a.y
      const dz = worldPt.z - a.z
      if (dx * dx + dy * dy + dz * dz <= tolSq) return true
    }
    for (let i = 0; i < heldBoxes.length; i++) {
      const hb = heldBoxes[i]
      if (
        worldPt.x >= hb.min.x - tol && worldPt.x <= hb.max.x + tol &&
        worldPt.y >= hb.min.y - tol && worldPt.y <= hb.max.y + tol &&
        worldPt.z >= hb.min.z - tol && worldPt.z <= hb.max.z + tol
      ) {
        return true
      }
    }
    return false
  }

  function sample(root, frame, stageRun = 0) {
    root.updateMatrixWorld(true)
    const figures = []
    const solids = []
    const gripAnchors = []
    const heldBoxes = []
    let hasSeatedOrTable = false

    const walk = (obj, ownerFig) => {
      if (!obj.visible || obj.isCamera || obj.isLight) return
      let own = ownerFig
      if ((obj.userData?.isHumanFigure || obj.userData?.nxFigure) && !obj.isMesh) {
        figures.push(obj)
        own = obj
        const u = obj.userData
        const fig = u.figure || null
        const hasFloor = Boolean(
          u.isSeatedFigure ||
          u.atTableOrCounter ||
          u.declaredTableTopY != null ||
          u.tableTopY != null ||
          fig?.state?.hands?.[0]?.elbowFloor != null ||
          fig?.state?.hands?.[1]?.elbowFloor != null ||
          fig?.state?.leftHand?.elbowFloor != null ||
          fig?.state?.rightHand?.elbowFloor != null ||
          fig?.pose?.hands?.[0]?.floor != null ||
          fig?.pose?.hands?.[1]?.floor != null,
        )
        if (hasFloor && !u.excludeFromFloatingHandAudit) {
          hasSeatedOrTable = true
        }
      }
      if (!own) {
        const name = obj.name || ''
        if (
          obj.userData?.grip ||
          obj.userData?.nxGrip ||
          name.endsWith('.grip') ||
          name.endsWith('.handleFront') ||
          name.endsWith('.handleBack') ||
          name.endsWith('.pageCorner') ||
          name.endsWith('.homeL') ||
          name.endsWith('.homeR')
        ) {
          obj.getWorldPosition(tmpAnchor)
          gripAnchors.push({ x: tmpAnchor.x, y: tmpAnchor.y, z: tmpAnchor.z })
        }
        if (obj.userData?.nx?.prop?.held) {
          const box = new THREE.Box3().setFromObject(obj)
          if (!box.isEmpty()) heldBoxes.push(box)
        }
      }
      if (obj.isMesh && !obj.isInstancedMesh && obj.geometry?.attributes?.position && isOpaqueSolid(obj)) {
        solids.push({ mesh: obj, owner: own, aabb: null })
      }
      for (let i = 0; i < obj.children.length; i++) walk(obj.children[i], own)
    }
    walk(root, null)

    for (let fi = 0; fi < figures.length; fi++) {
      const figObj = figures[fi]
      const u = figObj.userData || {}
      const fig = u.figure || null
      const name = u.assemblyMeta?.id || fig?.name || figObj.name || `figure[${fi}]`
      const s = Number.isFinite(u.figureMetrics?.s)
        ? u.figureMetrics.s
        : (Number.isFinite(fig?.dims?.scale) ? fig.dims.scale : 1.0)
      let rec = figRecords.get(name)
      if (!rec) {
        rec = {
          name,
          s,
          loco: [],
          hands: { left: [], right: [] },
          atTable: false,
          sampledHandFrames: 0,
          sampledFootFrames: 0,
        }
        figRecords.set(name, rec)
      }

      const isSeatedLive = Boolean(
        u.isSeatedFigure ||
        fig?.pose?.sitStandState?.seatContact ||
        (fig?.pose?.hips && fig?.dims?.hipStand && fig.pose.hips.dy < fig.dims.hipStand * 0.85),
      )

      if (!isSeatedLive && !u.allowCrabWalk) {
        const m = figObj.matrixWorld.elements
        const yaw = Math.atan2(m[8], m[10])
        rec.loco.push({
          frame,
          stageRun,
          x: m[12],
          z: m[14],
          yaw,
          s,
          allowBackward: Boolean(u.allowBackwardWalk),
        })
      }

      if (fig?.state && (resolveFigureFoot(fig.state, 0) || resolveFigureFoot(fig.state, 1))) {
        rec.sampledFootFrames++
      } else if (!isSeatedLive && !u.allowCrabWalk) {
        rec.sampledFootFrames++
      }

      const declaredY = Number.isFinite(u.declaredTableTopY)
        ? u.declaredTableTopY
        : (Number.isFinite(u.tableTopY) ? u.tableTopY : null)
      const hasLiveTableFloor = Boolean(
        u.atTableOrCounter ||
        declaredY != null ||
        fig?.state?.hands?.[0]?.elbowFloor != null ||
        fig?.state?.hands?.[1]?.elbowFloor != null ||
        fig?.state?.leftHand?.elbowFloor != null ||
        fig?.state?.rightHand?.elbowFloor != null ||
        fig?.pose?.hands?.[0]?.floor != null ||
        fig?.pose?.hands?.[1]?.floor != null,
      )
      const grasps = Array.isArray(u.activeGrasps) ? u.activeGrasps : []
      const hasLiveHands = Boolean(
        fig && (resolveFigureHand(fig.state, 0) || resolveFigureHand(fig.state, 1)),
      )

      if (hasSeatedOrTable && !u.excludeFromFloatingHandAudit && hasLiveHands && hasLiveTableFloor) {
        rec.atTable = true
        const snap = {}
        const stageMat = fig.root?.parent ? fig.root.parent.matrixWorld : null
        const headObj = fig.head || u.figureJoints?.headGroup || null

        for (let hi = 0; hi < 2; hi++) {
          const side = hi === 0 ? 'right' : 'left'
          const hState = resolveFigureHand(fig.state, hi)
          if (!hState || !hState.grasp || !hState.elbow) continue
          const poseHand = fig.pose?.hands?.[hi] || null

          tmpP.set(hState.grasp.x, hState.grasp.y, hState.grasp.z)
          tmpV.set(hState.elbow.x, hState.elbow.y, hState.elbow.z)
          if (hState.wrist) tmpW.set(hState.wrist.x, hState.wrist.y, hState.wrist.z)
          else tmpW.copy(tmpP)

          if (stageMat) {
            tmpP.applyMatrix4(stageMat)
            tmpV.applyMatrix4(stageMat)
            tmpW.applyMatrix4(stageMat)
          }

          const handMinY = tmpP.y
          const elbowMinY = tmpV.y - 0.028 * s

          let graspGrounded = false
          const gEntry = grasps.find((g) => g && g.hand === side && g.weight >= 0.5 && g.reached !== false)
          if (gEntry) graspGrounded = true
          if (!graspGrounded) {
            const gripRef = hState.grip ?? hState.gripAnchor ?? poseHand?.grip ?? poseHand?.gripAnchor ?? null
            if (gripRef) {
              const tgt = resolveStagePointInto(fig, gripRef, tmpAnchor)
              if (tgt) {
                if (stageMat) tgt.applyMatrix4(stageMat)
                if (tgt.distanceTo(tmpP) <= 0.03 * s) graspGrounded = true
              }
            }
          }
          if (!graspGrounded && nearGripOrHeldProp(tmpP, s, gripAnchors, heldBoxes)) {
            graspGrounded = true
          }
          if (!graspGrounded && (hState.wristLocked || fig.pose?.wristLocked) && nearGripOrHeldProp(tmpP, s * 2.5, gripAnchors, heldBoxes)) {
            graspGrounded = true
          }

          const supPalm = supportYBelow(tmpP.x, tmpP.z, handMinY + 0.012 * s, figObj, solids, declaredY)
          const supWrist = supportYBelow(tmpW.x, tmpW.z, handMinY + 0.012 * s, figObj, solids, declaredY)
          const handSupY = Math.max(supPalm, supWrist)
          const handGap = Number.isFinite(handSupY) ? handMinY - handSupY : Infinity
          const elbowSupY = supportYBelow(tmpV.x, tmpV.z, elbowMinY + 0.012 * s, figObj, solids, declaredY)
          const elbowGap = Number.isFinite(elbowSupY) ? elbowMinY - elbowSupY : Infinity

          let chinDist = Infinity
          if (headObj) {
            tmpInv.copy(headObj.matrixWorld).invert()
            const localPalm = tmpAnchor.copy(tmpP).applyMatrix4(tmpInv)
            const hNorm = Math.hypot(localPalm.x / (0.10 * s), localPalm.y / (0.136 * s), localPalm.z / (0.11 * s))
            const distC = Math.hypot(localPalm.x, localPalm.y, localPalm.z)
            chinDist = Math.max(0, (hNorm > 1e-4 ? Math.max(0, distC * (1 - 1 / hNorm)) : 0) - 0.022 * s)
          }

          const gapTol = L.floatingHandMaxGapRatio * s
          const grounded =
            graspGrounded ||
            (handGap >= -0.006 * s && handGap <= gapTol) ||
            (elbowGap >= -0.006 * s && elbowGap <= gapTol && chinDist <= 0.014 * s)

          snap[side] = {
            frame,
            stageRun,
            px: tmpP.x,
            py: tmpP.y,
            pz: tmpP.z,
            s,
            handGap,
            elbowGap,
            grounded,
          }
        }
        if (snap.left && snap.right) {
          const dLR = Math.hypot(snap.left.px - snap.right.px, snap.left.py - snap.right.py, snap.left.pz - snap.right.pz)
          if (dLR <= 0.052 * s) {
            if (snap.left.grounded && !snap.right.grounded) snap.right.grounded = true
            else if (snap.right.grounded && !snap.left.grounded) snap.left.grounded = true
          }
        }
        if (snap.left) rec.hands.left.push(snap.left)
        if (snap.right) rec.hands.right.push(snap.right)
        if (snap.left || snap.right) rec.sampledHandFrames++
      } else if (hasSeatedOrTable && (u.isSeatedFigure || u.atTableOrCounter) && !u.excludeFromFloatingHandAudit && u.figureArms) {
        rec.atTable = true
        const snap = {}
        for (const side of ['left', 'right']) {
          const arm = u.figureArms[side]
          if (!arm || !arm.elbow) continue
          const elObj = arm.elbow
          const foreLen = arm.anchor ? Math.max(0.05 * s, Math.abs(arm.anchor.position.y)) : 0.19 * s
          elObj.getWorldPosition(tmpV)
          tmpW.set(0, -foreLen, 0).applyMatrix4(elObj.matrixWorld)
          tmpP.set(0, -(foreLen + 0.014 * s), 0).applyMatrix4(elObj.matrixWorld)
          const uy = Math.max(-1, Math.min(1, (tmpW.y - tmpV.y) / Math.max(1e-6, foreLen)))
          const handMinY = tmpW.y - handDomeDrop(uy, s)
          const elbowMinY = tmpV.y - 0.028 * s

          let graspGrounded = false
          const gEntry = grasps.find((g) => g && g.hand === side && g.weight >= 0.5 && g.reached !== false)
          if (gEntry) graspGrounded = true

          const supPalm = supportYBelow(tmpP.x, tmpP.z, handMinY + 0.01 * s, figObj, solids, declaredY)
          const supWrist = supportYBelow(tmpW.x, tmpW.z, handMinY + 0.01 * s, figObj, solids, declaredY)
          const handSupY = Math.max(supPalm, supWrist)
          const handGap = Number.isFinite(handSupY) ? handMinY - handSupY : Infinity
          const elbowSupY = supportYBelow(tmpV.x, tmpV.z, elbowMinY + 0.01 * s, figObj, solids, declaredY)
          const elbowGap = Number.isFinite(elbowSupY) ? elbowMinY - elbowSupY : Infinity

          let chinDist = Infinity
          if (u.figureJoints?.headGroup) {
            tmpInv.copy(u.figureJoints.headGroup.matrixWorld).invert()
            const localPalm = tmpP.clone().applyMatrix4(tmpInv)
            const hNorm = Math.hypot(localPalm.x / (0.071 * s), (localPalm.y - 0.125 * s) / (0.096 * s), localPalm.z / (0.076 * s))
            const distC = Math.hypot(localPalm.x, localPalm.y - 0.125 * s, localPalm.z)
            chinDist = Math.max(0, (hNorm > 1e-4 ? Math.max(0, distC * (1 - 1 / hNorm)) : 0) - 0.022 * s)
          }

          const gapTol = L.floatingHandMaxGapRatio * s
          const grounded =
            graspGrounded ||
            (handGap >= -0.006 * s && handGap <= gapTol) ||
            (elbowGap >= -0.006 * s && elbowGap <= gapTol && chinDist <= 0.014 * s)

          snap[side] = {
            frame,
            stageRun,
            px: tmpP.x,
            py: tmpP.y,
            pz: tmpP.z,
            s,
            handGap,
            elbowGap,
            grounded,
          }
        }
        if (snap.left && snap.right) {
          const dLR = Math.hypot(snap.left.px - snap.right.px, snap.left.py - snap.right.py, snap.left.pz - snap.right.pz)
          if (dLR <= 0.052 * s) {
            if (snap.left.grounded && !snap.right.grounded) snap.right.grounded = true
            else if (snap.right.grounded && !snap.left.grounded) snap.left.grounded = true
          }
        }
        if (snap.left) rec.hands.left.push(snap.left)
        if (snap.right) rec.hands.right.push(snap.right)
        if (snap.left || snap.right) rec.sampledHandFrames++
      } else if (hasSeatedOrTable && (u.isSeatedFigure || u.atTableOrCounter || hasLiveTableFloor) && !u.excludeFromFloatingHandAudit) {
        rec.atTable = true
      }
    }
  }

  function exportTraces() {
    const out = {}
    for (const [name, rec] of figRecords) {
      out[name] = {
        name: rec.name,
        s: rec.s,
        atTable: rec.atTable,
        sampledHandFrames: rec.sampledHandFrames,
        sampledFootFrames: rec.sampledFootFrames,
        loco: rec.loco,
        hands: { left: rec.hands.left, right: rec.hands.right },
      }
    }
    return out
  }

  function report({ fps = 60, stride = 1 } = {}) {
    const violations = []
    let sampledHandFrames = 0
    let sampledFootFrames = 0
    let atTableFigures = 0
    for (const rec of figRecords.values()) {
      sampledHandFrames += rec.sampledHandFrames
      sampledFootFrames += rec.sampledFootFrames
      if (rec.atTable) {
        atTableFigures++
        if (rec.sampledHandFrames <= 0) {
          violations.push({
            code: 'ZERO_HAND_COVERAGE',
            figure: rec.name,
            measured: 0,
            required: 1,
            message: `${rec.name}: seated/at-table figure produced 0 hand grounding samples`,
          })
        }
      }
      violations.push(...auditNoCrabWalk(rec.loco, { figure: rec.name, fps, stride, limits: L }).violations)
      violations.push(...auditNoFloatingIdleHands(rec.hands.left, { figure: rec.name, hand: 'left', fps, stride, limits: L }).violations)
      violations.push(...auditNoFloatingIdleHands(rec.hands.right, { figure: rec.name, hand: 'right', fps, stride, limits: L }).violations)
    }
    return {
      ok: violations.length === 0,
      violations,
      sampledHandFrames,
      sampledFootFrames,
      atTableFigures,
      figuresCount: figRecords.size,
    }
  }

  return { sample, exportTraces, report }
}

// ── 3-Order Forward / Reverse / LCG-1729 Shuffled 64-Bit FNV-1a Seek Parity ─

/**
 * Evaluates `director.signature(f)` (or plain function `director(f)`) over `frames`
 * in Forward, Reverse, and LCG-1729 Shuffled order; all three must agree frame-by-frame.
 */
export function auditSeekParity(director, frames, { seed = 1729 } = {}) {
  if (director && typeof director === 'object') assertClothesDraped(director, 'auditSeekParity')
  const sigOf = typeof director === 'function' ? director : (f) => director.signature(f)
  const forward = new Map()
  const mismatches = []
  for (let i = 0; i < frames.length; i++) {
    const f = frames[i]
    forward.set(f, sigOf(f))
  }
  const passes = {
    reverse: frames.slice().reverse(),
    shuffled: shuffled(frames, seed),
  }
  for (const [order, list] of Object.entries(passes)) {
    for (let i = 0; i < list.length; i++) {
      const f = list[i]
      const sig = sigOf(f)
      const expected = forward.get(f)
      if (sig !== expected) mismatches.push({ order, frame: f, expected, got: sig })
    }
  }
  const digest = createDigest()
  for (let i = 0; i < frames.length; i++) digest.mixBytes(String(forward.get(frames[i])))
  return {
    ok: mismatches.length === 0,
    frames: frames.length,
    orders: ['forward', 'reverse', 'shuffled'],
    mismatches,
    digest: digest.hex(),
    distinct: new Set(forward.values()).size,
  }
}

// ── Temporal Flicker Audit (Per-Pixel Second Difference) ────────────────────

function resolveAuditRegion(region, width, height) {
  if (region == null) {
    return { x0: 0, y0: 0, x1: width, y1: height }
  }
  let x0, y0, x1, y1
  if (Array.isArray(region) && region.length >= 4) {
    ;[x0, y0, x1, y1] = region
  } else if (typeof region === 'object') {
    if (region.x0 != null || region.x1 != null || region.y0 != null || region.y1 != null) {
      x0 = region.x0 ?? 0
      y0 = region.y0 ?? 0
      x1 = region.x1 ?? width
      y1 = region.y1 ?? height
    } else if (region.left != null || region.right != null || region.top != null || region.bottom != null) {
      x0 = region.left ?? 0
      y0 = region.top ?? 0
      x1 = region.right ?? width
      y1 = region.bottom ?? height
    } else {
      x0 = region.x ?? 0
      y0 = region.y ?? 0
      const w = region.width ?? region.w ?? (width - x0)
      const h = region.height ?? region.h ?? (height - y0)
      x1 = x0 + w
      y1 = y0 + h
    }
  } else {
    throw new TypeError('auditTemporalFlicker: region must be null, [x0,y0,x1,y1], or a box object')
  }
  const cx0 = Math.max(0, Math.min(width, Math.floor(x0)))
  const cy0 = Math.max(0, Math.min(height, Math.floor(y0)))
  const cx1 = Math.max(0, Math.min(width, Math.ceil(x1)))
  const cy1 = Math.max(0, Math.min(height, Math.ceil(y1)))
  if (!(cx1 > cx0 && cy1 > cy0)) {
    throw new RangeError(
      `auditTemporalFlicker: empty region [${cx0}, ${cx1}) x [${cy0}, ${cy1}) for ${width}x${height} frame`,
    )
  }
  return { x0: cx0, y0: cy0, x1: cx1, y1: cy1 }
}

/**
 * Computes per-pixel temporal second-difference `|f[t+1] - 2*f[t] + f[t-1]|`
 * across `>= 3` consecutive decoded RGB/RGBA frames (`{ data, width, height, channels }`).
 * Detects subpixel depth-outline strobe and frame-to-frame edge oscillation.
 */
export function auditTemporalFlicker(
  rgbFrames,
  { region = null, maxSecondDiff = 28, maxFlickerRatio = 0.004 } = {},
) {
  if (!Array.isArray(rgbFrames) || rgbFrames.length < 3) {
    throw new RangeError(
      `auditTemporalFlicker requires an array of >= 3 frames (got ${Array.isArray(rgbFrames) ? rgbFrames.length : typeof rgbFrames})`,
    )
  }
  const first = rgbFrames[0]
  if (!first || !first.data || !Number.isInteger(first.width) || !Number.isInteger(first.height) || first.width <= 0 || first.height <= 0) {
    throw new TypeError('auditTemporalFlicker: each frame must provide { data, width, height, channels }')
  }
  const width = first.width
  const height = first.height
  const inferredChannels = Math.round(first.data.length / (width * height))
  const channels = first.channels ?? inferredChannels
  if (!Number.isInteger(channels) || channels < 1 || channels > 4) {
    throw new RangeError(`auditTemporalFlicker: unsupported channel count ${channels}`)
  }
  const requiredLen = width * height * channels
  const buffers = new Array(rgbFrames.length)
  for (let t = 0; t < rgbFrames.length; t++) {
    const fr = rgbFrames[t]
    const ch = fr?.channels ?? channels
    if (!fr || !fr.data || fr.width !== width || fr.height !== height || ch !== channels) {
      throw new RangeError(`auditTemporalFlicker: frame ${t} dimensions/channels do not match frame 0`)
    }
    if (fr.data.length < requiredLen) {
      throw new RangeError(`auditTemporalFlicker: frame ${t} data length ${fr.data.length} < ${requiredLen}`)
    }
    buffers[t] = fr.data
  }

  const box = resolveAuditRegion(region, width, height)
  const regionW = box.x1 - box.x0
  const regionH = box.y1 - box.y0
  const pixelCount = regionW * regionH
  const rgbCount = Math.min(3, channels)
  const frameCount = buffers.length

  // Exact O(1)-memory histogram for standard 8-bit integer RGB second differences (0..510),
  // with exact Float32Array fallback if fractional pixel values are supplied.
  const hist = new Uint32Array(512)
  let nonIntValues = null
  let maxD2 = 0
  let flickerPixels15 = 0
  let flickerPixels30 = 0
  let hotX = box.x0
  let hotY = box.y0
  let hotFrameIndex = 1

  for (let y = box.y0; y < box.y1; y++) {
    const rowBase = y * width
    for (let x = box.x0; x < box.x1; x++) {
      const idx = (rowBase + x) * channels
      let pixMax = 0
      let pixFrame = 1
      for (let t = 1; t < frameCount - 1; t++) {
        const prev = buffers[t - 1]
        const cur = buffers[t]
        const next = buffers[t + 1]
        let tripletMax = 0
        for (let c = 0; c < rgbCount; c++) {
          const d2 = Math.abs(next[idx + c] - 2 * cur[idx + c] + prev[idx + c])
          if (d2 > tripletMax) tripletMax = d2
        }
        if (tripletMax > pixMax) {
          pixMax = tripletMax
          pixFrame = t
        }
      }

      if (pixMax > 15) flickerPixels15++
      if (pixMax > 30) flickerPixels30++
      if (pixMax > maxD2) {
        maxD2 = pixMax
        hotX = x
        hotY = y
        hotFrameIndex = pixFrame
      }

      const bin = Math.round(pixMax)
      if (!nonIntValues && bin >= 0 && bin <= 511 && Math.abs(pixMax - bin) < 1e-9) {
        hist[bin]++
      } else {
        if (!nonIntValues) {
          nonIntValues = []
          for (let b = 0; b < 512; b++) {
            for (let k = 0; k < hist[b]; k++) nonIntValues.push(b)
          }
        }
        nonIntValues.push(pixMax)
      }
    }
  }

  let p999D2 = 0
  if (nonIntValues) {
    nonIntValues.sort((a, b) => a - b)
    const pos = 0.999 * (nonIntValues.length - 1)
    const lo = Math.floor(pos)
    const hi = Math.ceil(pos)
    p999D2 = nonIntValues[lo] + (nonIntValues[hi] - nonIntValues[lo]) * (pos - lo)
  } else {
    const pos = 0.999 * (pixelCount - 1)
    const loIdx = Math.floor(pos)
    const hiIdx = Math.ceil(pos)
    let cum = 0
    let vLo = 0
    let vHi = 0
    let gotLo = false
    for (let b = 0; b < 512; b++) {
      cum += hist[b]
      if (!gotLo && cum > loIdx) {
        vLo = b
        gotLo = true
      }
      if (cum > hiIdx) {
        vHi = b
        break
      }
    }
    p999D2 = vLo + (vHi - vLo) * (pos - loIdx)
  }

  const hotIdx = (hotY * width + hotX) * channels
  const rgbSeries = new Array(frameCount)
  for (let t = 0; t < frameCount; t++) {
    const buf = buffers[t]
    const triple = new Array(rgbCount)
    for (let c = 0; c < rgbCount; c++) triple[c] = buf[hotIdx + c]
    rgbSeries[t] = triple
  }

  const flickerRatio = pixelCount > 0 ? flickerPixels15 / pixelCount : 0
  const ok = maxD2 <= maxSecondDiff && flickerRatio <= maxFlickerRatio

  return {
    ok,
    maxD2,
    p999D2: Number(p999D2.toFixed(4)),
    flickerPixels15,
    flickerPixels30,
    flickerRatio: Number(flickerRatio.toFixed(6)),
    hottestPixel: {
      x: hotX,
      y: hotY,
      d2: maxD2,
      frameIndex: hotFrameIndex,
      rgb: rgbSeries,
    },
    pixelCount,
    frames: frameCount,
    region: box,
  }
}

// ── Conveyor / Circulating Prop Continuity Audit ────────────────────────────

function extractPoint3(sample) {
  const src = sample?.pos ?? sample?.position ?? sample
  if (Array.isArray(src) && src.length >= 3) {
    return { x: Number(src[0]), y: Number(src[1]), z: Number(src[2]) }
  }
  if (src && typeof src === 'object' && ('x' in src || 'y' in src || 'z' in src)) {
    return {
      x: Number(src.x),
      y: Number(src.y ?? 0),
      z: Number(src.z ?? 0),
    }
  }
  return null
}

function pointStrictlyInVoidZone(p, zone) {
  if (!zone) return false
  if (typeof zone === 'function') return Boolean(zone(p))
  if (zone.center != null && Number.isFinite(zone.radius)) {
    const c = extractPoint3(zone.center)
    if (!c) return false
    const dx = p.x - c.x
    const dy = p.y - c.y
    const dz = p.z - c.z
    return dx * dx + dy * dy + dz * dz < zone.radius * zone.radius
  }

  let minX = -Infinity
  let maxX = Infinity
  let minY = -Infinity
  let maxY = Infinity
  let minZ = -Infinity
  let maxZ = Infinity

  if (zone.min != null || zone.max != null) {
    const mn = zone.min != null ? extractPoint3(zone.min) : null
    const mx = zone.max != null ? extractPoint3(zone.max) : null
    if (mn) { minX = mn.x; minY = mn.y; minZ = mn.z }
    if (mx) { maxX = mx.x; maxY = mx.y; maxZ = mx.z }
  } else if (zone.center != null && (zone.halfSize != null || zone.size != null)) {
    const c = extractPoint3(zone.center)
    const hs = zone.halfSize != null
      ? extractPoint3(zone.halfSize)
      : (() => {
          const s = extractPoint3(zone.size)
          return s ? { x: s.x * 0.5, y: s.y * 0.5, z: s.z * 0.5 } : null
        })()
    if (!c || !hs) return false
    minX = c.x - Math.abs(hs.x); maxX = c.x + Math.abs(hs.x)
    minY = c.y - Math.abs(hs.y); maxY = c.y + Math.abs(hs.y)
    minZ = c.z - Math.abs(hs.z); maxZ = c.z + Math.abs(hs.z)
  } else {
    if (Array.isArray(zone.x)) { minX = zone.x[0]; maxX = zone.x[1] }
    if (Array.isArray(zone.y)) { minY = zone.y[0]; maxY = zone.y[1] }
    if (Array.isArray(zone.z)) { minZ = zone.z[0]; maxZ = zone.z[1] }
    if (Number.isFinite(zone.minX)) minX = zone.minX
    if (Number.isFinite(zone.maxX)) maxX = zone.maxX
    if (Number.isFinite(zone.minY)) minY = zone.minY
    if (Number.isFinite(zone.maxY)) maxY = zone.maxY
    if (Number.isFinite(zone.minZ)) minZ = zone.minZ
    if (Number.isFinite(zone.maxZ)) maxZ = zone.maxZ
  }

  return (
    p.x > minX && p.x < maxX &&
    p.y > minY && p.y < maxY &&
    p.z > minZ && p.z < maxZ
  )
}

function pointInAnyVoidZone(p, voidZones) {
  for (let i = 0; i < voidZones.length; i++) {
    if (pointStrictlyInVoidZone(p, voidZones[i])) return true
  }
  return false
}

function normalizeConveyorTracks(entries) {
  const tracks = new Map()
  const pushSample = (id, sample, fallbackIndex) => {
    let list = tracks.get(id)
    if (!list) {
      list = []
      tracks.set(id, list)
    }
    list.push({ sample, order: fallbackIndex })
  }

  if (Array.isArray(entries)) {
    for (let i = 0; i < entries.length; i++) {
      const item = entries[i]
      if (!item || typeof item !== 'object') continue
      const nested = item.samples ?? item.frames ?? item.trace ?? null
      if (Array.isArray(nested)) {
        const id = String(item.id ?? item.name ?? item.prop ?? `prop_${i}`)
        for (let j = 0; j < nested.length; j++) pushSample(id, nested[j], j)
      } else {
        const id = String(item.id ?? item.name ?? item.prop ?? 'prop_0')
        pushSample(id, item, i)
      }
    }
  } else if (entries && typeof entries === 'object') {
    for (const [id, list] of Object.entries(entries)) {
      if (!Array.isArray(list)) continue
      for (let j = 0; j < list.length; j++) pushSample(id, list[j], j)
    }
  }

  const normalized = []
  for (const [id, items] of tracks) {
    const hasExplicitFrames = items.every((it) => Number.isFinite(it.sample?.frame))
    if (hasExplicitFrames) {
      items.sort((a, b) => a.sample.frame - b.sample.frame)
    }
    normalized.push({
      id,
      hasExplicitFrames,
      samples: items.map((it, idx) => ({
        frame: hasExplicitFrames ? it.sample.frame : idx,
        stageRun: it.sample?.stageRun ?? 0,
        visible: it.sample?.visible !== false,
        pos: extractPoint3(it.sample),
      })),
    })
  }
  return normalized
}

/**
 * Verifies that moving/circulating conveyor props never teleport or visibility-pop
 * in visible space. A step `|pos[f] - pos[f-1]| > maxJumpMeters` is legal ONLY when
 * BOTH endpoints lie strictly inside declared hooded `voidZones` (whether rendered
 * inside an opaque hood or with `visible === false` inside a void).
 */
export function auditConveyorContinuity(
  entries,
  { maxJumpMeters = 0.04, voidZones = [], stride = 1 } = {},
) {
  const zones = Array.isArray(voidZones) ? voidZones : []
  const tracks = normalizeConveyorTracks(entries)
  const violations = []
  let checkedSteps = 0
  let maxVisibleJump = 0

  for (let ti = 0; ti < tracks.length; ti++) {
    const track = tracks[ti]
    const samples = track.samples
    for (let i = 0; i < samples.length; i++) {
      const cur = samples[i]
      if (!cur.pos || !Number.isFinite(cur.pos.x) || !Number.isFinite(cur.pos.y) || !Number.isFinite(cur.pos.z)) {
        violations.push({
          code: 'CONVEYOR_NON_FINITE',
          prop: track.id,
          fromFrame: cur.frame,
          toFrame: cur.frame,
          message: `${track.id}: non-finite position at frame ${cur.frame}`,
        })
        continue
      }
      if (i === 0) continue
      const prev = samples[i - 1]
      if (!prev.pos || !Number.isFinite(prev.pos.x) || !Number.isFinite(prev.pos.y) || !Number.isFinite(prev.pos.z)) {
        continue
      }
      if (prev.stageRun !== cur.stageRun) continue
      if (track.hasExplicitFrames && cur.frame - prev.frame !== stride) continue

      checkedSteps++
      const jump = Math.hypot(
        cur.pos.x - prev.pos.x,
        cur.pos.y - prev.pos.y,
        cur.pos.z - prev.pos.z,
      )
      const prevInVoid = pointInAnyVoidZone(prev.pos, zones)
      const curInVoid = pointInAnyVoidZone(cur.pos, zones)
      const bothInVoid = prevInVoid && curInVoid

      if ((prev.visible || cur.visible) && !bothInVoid && jump > maxVisibleJump) {
        maxVisibleJump = jump
      }

      if (jump > maxJumpMeters && !bothInVoid) {
        violations.push({
          code: 'CONVEYOR_TELEPORT',
          prop: track.id,
          fromFrame: prev.frame,
          toFrame: cur.frame,
          jumpMeters: Number(jump.toFixed(6)),
          maxJumpMeters,
          fromPos: [prev.pos.x, prev.pos.y, prev.pos.z],
          toPos: [cur.pos.x, cur.pos.y, cur.pos.z],
          fromInVoid: prevInVoid,
          toInVoid: curInVoid,
          fromVisible: prev.visible,
          toVisible: cur.visible,
        })
      } else if (prev.visible !== cur.visible && !prevInVoid && !curInVoid) {
        violations.push({
          code: 'CONVEYOR_VISIBILITY_POP',
          prop: track.id,
          fromFrame: prev.frame,
          toFrame: cur.frame,
          jumpMeters: Number(jump.toFixed(6)),
          maxJumpMeters,
          fromPos: [prev.pos.x, prev.pos.y, prev.pos.z],
          toPos: [cur.pos.x, cur.pos.y, cur.pos.z],
          fromInVoid: prevInVoid,
          toInVoid: curInVoid,
          fromVisible: prev.visible,
          toVisible: cur.visible,
        })
      }
    }
  }

  return {
    ok: violations.length === 0,
    checkedProps: tracks.length,
    checkedSteps,
    maxVisibleJump: Number(maxVisibleJump.toFixed(6)),
    maxJumpMeters,
    voidZonesCount: zones.length,
    violations,
  }
}
