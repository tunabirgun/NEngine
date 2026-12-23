/**
 * NEngine Interaction Audit — hands, handles, leaves and feet on one timeline (Pure CPU)
 *
 * Plays a plan of `planInteraction` frame by frame on the real figure and object and reports what
 * a viewer would call wrong:
 *
 *   CONTACT_LOST         a hand drifts off the thing it holds
 *   LEAF_BEFORE_LATCH    the leaf moves before nine tenths of the latch release angle
 *   LEAF_UNATTENDED      a hand-driven part moves while no hand touches it
 *   BODY_IN_SWEEP        a part of the body is in the leaf, or where the leaf is about to be
 *   ARM_THROUGH_LEAF     an arm bone crosses the leaf
 *   BODY_IN_FRAME        a part of the body is in a jamb, the wall beside it, a carcass or a drawer
 *   FOOT_SLIP            a planted shoe moves over the floor
 *   WRIST_BENT           a hand holds on past what a wrist can bend
 *   REACH_SHORT          the arm cannot reach its target
 *   PRESS_OVERTRAVEL     a control is pushed past the end of its travel
 *   PRESS_SHORT          it never reaches its switching point
 *   STATE_BEFORE_DEPTH   it changes state away from that point
 *   WRONG_SIDE           a passage does not end beyond the door
 *   GRIP_SNAP            a finger or thumb joint turns faster than everyday limits allow between frames
 *
 * The body is the 15-capsule figure of `collision_gates.js`; a leaf is the box of its hinge frame.
 */

import { THREE } from '../core/three.js'
import { HAND_JOINT_COUNT, HAND_RATE_LIMITS } from '../characters/hand_model.js'
import { anchorsOf } from '../library/anchors.js'
import { operationOf } from '../library/openings.js'
import { FIG_CAP_COUNT, FIG_CAP_NAMES, FIG_CAP_STRIDE, snapshotCollisionState } from './collision_gates.js'
import { OBB_STRIDE, distSegmentOBBSq, packOBB } from './geometry.js'
import { withChecked } from './proof.js'

const DEG = Math.PI / 180

export const INTERACTION_CODES = Object.freeze([
  'CONTACT_LOST', 'LEAF_BEFORE_LATCH', 'LEAF_UNATTENDED', 'BODY_IN_SWEEP', 'ARM_THROUGH_LEAF', 'BODY_IN_FRAME', 'FOOT_SLIP', 'WRIST_BENT', 'REACH_SHORT',
  'PRESS_OVERTRAVEL', 'PRESS_SHORT', 'STATE_BEFORE_DEPTH', 'PRESS_TIMING', 'REVOLVING_SPEED', 'REVOLVING_WING', 'WRONG_SIDE', 'GRIP_SNAP',
])

export const INTERACTION_LIMITS = Object.freeze({
  contact: 0.002, // m between the hand's contact point and its target
  footSlip: 0.0015, // m per frame of a planted shoe
  reach: 0.004, // m the arm may fall short
  wrist: 75 * DEG, // rad between hand and forearm; active flexion ends near 72 degrees, deviation near 38
  lookAhead: 0.12, // s of leaf travel kept free in front of it
  body: 0.004, // m of capsule overlap put down to its rounding
  sleeve: 0.012, // m for the arm that works the leaf: the capsule is wider than the wrist
  arm: 0.004, // m a bone may graze the leaf
  frame: 0.006, // m of capsule overlap with a jamb or carcass put down to its rounding
  latchShare: 0.9,
  runOn: 0.5, // s a leaf may swing between two hands
  rest: 2e-4, // rad or m a latched leaf may show
  wingClearance: 0.03, // m minimum body-centre to revolving wing clearance inside drum
  gripSnap: 1.2, // share of HAND_RATE_LIMITS.everyday between neighbouring frames (all 131 plans peak at 0.99; leaves sampling room)
})

const _snap = { props: new Map(), figures: new Map(), _propPool: [], _figPool: [] }
const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _m = new THREE.Matrix4()
const _q = new THREE.Quaternion()
const _box = new Float64Array(OBB_STRIDE)

/** Leaves of an object as boxes in the space of the node that carries them. */
export function leafBoxes(object) {
  const op = operationOf(object)
  const anchors = anchorsOf(object)
  const out = []
  for (const part of op?.parts || []) {
    if (part.frame !== 'hinge') continue
    const hinge = anchors.hinge[part.index]
    const { node, at } = part.edge
    const t = object.userData.info.thickness ?? 0.03
    const toward = Math.sign(hinge.z[2]) || 1
    const [z0, z1] = toward > 0 ? [-t, 0] : [0, t]
    if (Math.abs(hinge.y[1]) < 0.5) {
      // Hung along its foot or its head: it runs up or down from the hinge line, centred on it.
      const { width, height } = part.joint
      const up = hinge.x[1] > 0
      out.push({ part, node, lo: [-height / 2, up ? 0 : -width, z0], hi: [height / 2, up ? width : 0, z1] })
      continue
    }
    out.push({ part, node, lo: [Math.min(0, at[0]), 0, z0], hi: [Math.max(0, at[0]), 2 * at[1], z1] })
  }
  return out
}

const WALL_RUN = 0.8 // m of wall assumed beside a door

/**
 * What stands still around an opening, as boxes in the space of the node that carries them: jambs
 * with the wall they stand in, a carcass, and slabs that slide. `limbs` is false where a hand is
 * expected to go in. A drum has curved walls that boxes cannot stand for, so it has none here.
 */
export function frameBoxes(object) {
  const op = operationOf(object)
  if (!op || op.type === 'revolving' || op.type === 'control' || op.type === 'curtain') return []
  const out = []
  const door = ['hinged', 'double', 'sliding'].includes(op.type)
  for (const solid of object.userData.nx?.furniture?.solids || []) {
    const lo = solid.min.slice()
    const hi = solid.max.slice()
    const jamb = /^jamb/.test(solid.name)
    if (jamb && door && lo[1] < 0.05) { if (lo[0] < 0) lo[0] -= WALL_RUN; else hi[0] += WALL_RUN }
    if (jamb || solid.name === 'carcass') out.push({ name: solid.name, node: object, lo, hi, limbs: jamb })
  }
  for (const part of op.parts) {
    if (part.frame !== 'slider' || part.joint.kind !== 'slide') continue
    const slide = anchorsOf(object).slider[part.index]
    // The box is given with the part at rest, which is where its frame says it is.
    out.push({ name: part.id, node: object, lo: part.joint.box.min.slice(), hi: part.joint.box.max.slice(), limbs: false, part, along: part.joint.along, slide })
  }
  return out
}

function gapTo(caps, ci, box) {
  const o = ci * FIG_CAP_STRIDE
  const d = distSegmentOBBSq(caps[o], caps[o + 1], caps[o + 2], caps[o + 3], caps[o + 4], caps[o + 5], box, 0)
  return Math.sqrt(Math.max(0, d))
}

const NO_SHIFT = Object.freeze([0, 0, 0])

/**
 * Audits a plan. `apply(frame)` poses object and figure, `contactPoint(plan, index, t, out)` gives
 * the target of a contact; both come from the interaction layer, so a hand-written controller can
 * be audited too by passing `{ seconds, contacts: [], state: { touch: [-1, -1] }, channels: [] }`
 * and its own `apply`. `beyond` is `{ point, direction }`: the figure must end on that side.
 */
export function auditInteraction(figure, object, plan, { apply, contactPoint = null, fps = 60, from = 0, to = null, limits = null, root = null, beyond = null, swept = true, checkPressTiming = null, codes = null }) {
  const L = { ...INTERACTION_LIMITS, ...limits }
  const end = to ?? Math.ceil(plan.seconds * fps - 1e-6)
  const violations = []
  const seen = new Map()
  const worst = { contact: 0, footSlip: 0, reach: 0, wrist: 0, clearance: Infinity, frame: Infinity, sleeve: Infinity, peakLeafRate: 0, peakTipSpeed: 0, gripSnap: 0, gripSnapHands: 0 }
  const note = (code, frame, measured, limit, message) => {
    if (codes && !codes.includes(code)) return
    const key = `${code}/${message}`
    const old = seen.get(key)
    if (old) {
      old.endFrame = frame
      old.frames++
      if (Math.abs(measured) > Math.abs(old.measured)) { old.measured = measured; old.frame = frame }
      return
    }
    const v = { code, frame, startFrame: frame, endFrame: frame, frames: 1, measured, limit, message }
    seen.set(key, v)
    violations.push(v)
  }

  const scene = root || figure.root.parent || figure.root
  const leaves = object ? leafBoxes(object) : []
  const hung = leaves
  const op = object ? operationOf(object) : null
  const revAnchor = object ? anchorsOf(object).revolve : null
  const fixed = object && swept ? frameBoxes(object).map((b) => ({ ...b, channel: b.part ? plan.channels.findIndex((c) => c.part === b.part.id) : -1 })) : []
  const release = op?.parts.map((p) => p.latch?.release ?? 0) || []
  const parts = new Map((op?.parts || []).map((p) => [p.id, p]))
  const ch = plan.channels.map((c) => ({ c, last: null, deepest: -Infinity, first: null }))
  const lastFoot = [null, null]
  const everydayRates = HAND_RATE_LIMITS.everyday
  const prevJoints = [new Float64Array(HAND_JOINT_COUNT), new Float64Array(HAND_JOINT_COUNT)]
  const hasPrevJoints = [false, false]
  const checkGrip = !codes || codes.includes('GRIP_SNAP')
  const checkContact = Boolean(contactPoint) && (!codes || codes.includes('CONTACT_LOST'))
  const checkTouch = checkContact || !codes || codes.includes('WRIST_BENT') || codes.includes('REACH_SHORT')
  const hasArticulated = figure.arms.some((a) => Boolean(a?.rig?.articulated))
  const comparedFinger = [false, false]
  const touchedHand = [false, false]
  const caps = new Float64Array(FIG_CAP_COUNT * FIG_CAP_STRIDE)
  const _invObj = _m

  for (let frame = from; frame <= end; frame++) {
    const t = frame / fps
    apply(frame)
    scene.updateMatrixWorld(true)
    const touch = plan.state.touch
    const values = plan.state.values || []

    // Hands.
    for (let i = 0; i < 2; i++) {
      const hand = figure.state.hands[i]
      const arm = figure.arms[i]
      const rig = arm?.rig
      const joints = rig?.articulated ? rig.joints : null
      if (checkGrip && joints && joints.length >= HAND_JOINT_COUNT) {
        if (hasPrevJoints[i]) {
          comparedFinger[i] = true
          let peakShare = 0
          for (let j = 0; j < HAND_JOINT_COUNT; j++) {
            const share = (Math.abs(joints[j] - prevJoints[i][j]) * fps) / everydayRates[j]
            if (share > peakShare) peakShare = share
          }
          worst.gripSnap = Math.max(worst.gripSnap, peakShare)
          if (peakShare > L.gripSnap) note('GRIP_SNAP', frame, peakShare, L.gripSnap, `the ${i ? 'left' : 'right'} hand grip snaps`)
        }
        for (let j = 0; j < HAND_JOINT_COUNT; j++) prevJoints[i][j] = joints[j]
        hasPrevJoints[i] = true
      } else {
        hasPrevJoints[i] = false
      }
      if (touch[i] < 0) continue
      if (checkTouch) touchedHand[i] = true
      if (contactPoint) {
        const gap = contactPoint(plan, touch[i], t, _a).distanceTo(hand.grasp)
        worst.contact = Math.max(worst.contact, gap)
        if (gap > L.contact) note('CONTACT_LOST', frame, gap, L.contact, `the ${i ? 'left' : 'right'} hand leaves its hold`)
      }
      const bend = _a.set(0, 0, 1).applyQuaternion(arm.end.getWorldQuaternion(_q)).angleTo(_b.subVectors(hand.wrist, hand.elbow))
      worst.wrist = Math.max(worst.wrist, bend)
      if (bend > L.wrist) note('WRIST_BENT', frame, bend, L.wrist, `the ${i ? 'left' : 'right'} wrist is bent too far`)
      worst.reach = Math.max(worst.reach, hand.residual)
      if (hand.residual > L.reach) note('REACH_SHORT', frame, hand.residual, L.reach, `the ${i ? 'left' : 'right'} arm is too short`)
    }

    // Object against its latch and its drivers.
    ch.forEach((s, i) => {
      const value = values[i].value
      const part = parts.get(s.c.part)
      if (!part) { s.last = value; return }
      const moved = s.last === null ? 0 : value - s.last
      if (s.first === null) s.first = value
      const drive = s.c.list.reduce((a, d) => (t >= d.at - 1e-9 ? d : a), s.c.list[0])
      const free = release[op.parts.indexOf(part)] || 0
      if (part.frame === 'hinge') {
        worst.peakLeafRate = Math.max(worst.peakLeafRate, Math.abs(moved) * fps)
      }
      if (part.frame === 'revolve' && revAnchor) {
        const tipSpeed = Math.abs(moved) * fps * revAnchor.radius
        worst.peakTipSpeed = Math.max(worst.peakTipSpeed, tipSpeed)
        const maxTip = revAnchor.maxSpeed ?? 0.68
        if (tipSpeed > maxTip + 0.04) note('REVOLVING_SPEED', frame, tipSpeed, maxTip, `revolving wing tip exceeds ${maxTip.toFixed(2)} m/s`)
        // Check body root stays clear of all wings while inside the drum.
        object.updateWorldMatrix(true, false)
        figure.root.updateWorldMatrix(true, false)
        _invObj.copy(object.matrixWorld).invert()
        _a.setFromMatrixPosition(figure.root.matrixWorld).applyMatrix4(_invObj)
        const rad = Math.hypot(_a.x, _a.z)
        if (rad > 0.12 && rad < revAnchor.radius - 0.05) {
          const wings = revAnchor.wings || 4
          let minWing = Infinity
          for (let w = 0; w < wings; w++) {
            const theta = value + (w * 2 * Math.PI) / wings + Math.PI / 4
            const ux = Math.cos(theta)
            const uz = -Math.sin(theta)
            const along = _a.x * ux + _a.z * uz
            if (along <= 0) continue
            const perp = Math.abs(_a.x * uz - _a.z * ux)
            minWing = Math.min(minWing, perp)
          }
          if (minWing < L.wingClearance) note('REVOLVING_WING', frame, minWing, L.wingClearance, 'body crosses a revolving wing')
        }
      }
      if (part.frame === 'hinge' && free && drive.op.plan.opening && value > L.rest && (s.last ?? 0) <= part.latch.angle * 0.2 && Math.abs(plan.state.handle) < L.latchShare * free) {
        note('LEAF_BEFORE_LATCH', frame, Math.abs(plan.state.handle), L.latchShare * free, `${s.c.part} moves on its latch`)
      }
      const swing = drive.op.plan.swing || drive.op.plan
      const releasedAt = swing.releasedAt != null ? drive.at + (drive.op.plan.start ?? 0) + swing.releasedAt : Infinity
      const byHand = drive.op.kind !== 'press' && drive.op.kind !== 'custom' && (swing.driver === 'hand' || swing.driver === 'walker') && t <= releasedAt + 1e-6
      // Between two hands a leaf may run on by its momentum: never faster, and not for long.
      if (byHand && Math.abs(moved) > L.rest && touch[0] < 0 && touch[1] < 0) {
        s.loose = (s.loose || 0) + 1 / fps
        if (Math.abs(moved) > Math.abs(s.moved) * 1.02 || s.loose > L.runOn) note('LEAF_UNATTENDED', frame, moved * fps, 0, `${s.c.part} moves with no hand on it`)
      } else s.loose = 0
      s.moved = moved
      if (drive.op.kind === 'press') {
        const depth = drive.op.back ? part.travel - value : Math.abs(value)
        s.deepest = Math.max(s.deepest, depth)
        if (depth > part.travel + 5e-4) note('PRESS_OVERTRAVEL', frame, depth, part.travel, `${s.c.part} is driven past its stop`)
        const state = object.userData.api.stateOf
        if (state && !drive.op.back && part.id !== 'off') {
          const on = state(value) === part.states[1].name
          if (on !== (Math.abs(value) >= part.actuation - 1e-9) && !part.stays) note('STATE_BEFORE_DEPTH', frame, value, part.actuation, `${s.c.part} switches away from its actuation point`)
        }
        if (byHand === false && Math.abs(moved) > 1e-9 && t < drive.at + drive.op.plan.press && touch[0] < 0 && touch[1] < 0) note('LEAF_UNATTENDED', frame, moved, 0, `${s.c.part} moves with no finger on it`)
      }
      s.last = value
    })

    // Feet.
    for (let i = 0; i < 2; i++) {
      const foot = figure.state.feet[i]
      const { pitch } = foot
      const end2 = figure.legs[i].end
      end2.updateWorldMatrix(true, false)
      const kind = foot.planted ? Math.sign(Math.round(pitch * 1e6)) : null
      const spot = _b.set(0, -0.096, kind > 0 ? 0.118 : kind < 0 ? -0.055 : 0).applyMatrix4(end2.matrixWorld)
      const prev = lastFoot[i]
      if (prev && prev.kind !== null && prev.kind === kind) {
        const slip = Math.hypot(spot.x - prev.x, spot.z - prev.z)
        worst.footSlip = Math.max(worst.footSlip, slip)
        if (slip > L.footSlip) note('FOOT_SLIP', frame, slip, L.footSlip, `the ${i ? 'left' : 'right'} shoe slides`)
      }
      lastFoot[i] = { kind, x: spot.x, z: spot.z }
    }

    if (!swept || (!hung.length && !fixed.length)) continue
    snapshotCollisionState(figure.root, [figure], _snap)
    caps.set(_snap.figures.values().next().value.caps)
    for (const b of fixed) {
      const shift = b.channel >= 0 ? values[b.channel].value : 0
      const [ax, ay, az] = b.along || NO_SHIFT
      packOBB(b.lo[0] + ax * shift, b.lo[1] + ay * shift, b.lo[2] + az * shift, b.hi[0] + ax * shift, b.hi[1] + ay * shift, b.hi[2] + az * shift, b.node.matrixWorld.elements, _box, 0)
      for (let c = 0; c < FIG_CAP_COUNT; c++) {
        const r = caps[c * FIG_CAP_STRIDE + 6]
        if (r <= 0 || (!b.limbs && c >= 3 && c <= 8)) continue
        // The arm at a handle beside a jamb gets the allowance it has against the leaf itself; a fist
        // that stands in for fingers on a ring gets the rounding on top.
        const side = c >= 5 && c <= 8 ? (c - 3) % 2 : -1
        const works = side >= 0 && (touch[side] >= 0 || nearWork(plan, side, t))
        const clear = gapTo(caps, c, _box) - r + (works ? (c > 6 ? L.sleeve : L.sleeve - L.frame) : 0)
        worst.frame = Math.min(worst.frame, clear)
        if (clear < -L.frame) note('BODY_IN_FRAME', frame, clear, -L.frame, `${FIG_CAP_NAMES[c]} is in ${b.name}`)
      }
    }
    if (!hung.length) continue
    // The leaf where it is, and where it will be a moment later.
    for (const phase of [0, 1]) {
      if (phase) {
        if (!plan.drive) break
        plan.drive(Math.min(plan.seconds, t + L.lookAhead))
        scene.updateMatrixWorld(true)
      }
      for (const leaf of hung) {
        packOBB(leaf.lo[0], leaf.lo[1], leaf.lo[2], leaf.hi[0], leaf.hi[1], leaf.hi[2], leaf.node.matrixWorld.elements, _box, 0)
        for (let c = 0; c < FIG_CAP_COUNT; c++) {
          const r = caps[c * FIG_CAP_STRIDE + 6]
          if (r <= 0) continue
          const side = c >= 3 && c <= 8 ? (c - 3) % 2 : -1
          const working = side >= 0 && touch[side] >= 0
          const core = gapTo(caps, c, _box)
          const clear = core - r
          if (side >= 0) {
            const bone = c < 7
            if (!phase && bone && core < L.arm) note('ARM_THROUGH_LEAF', frame, core, L.arm, `${FIG_CAP_NAMES[c]} crosses ${leaf.part.id}`)
            // A hand on the leaf touches it; its sleeve may not.
            if (working || nearWork(plan, side, t)) {
              if (!phase && bone) { worst.sleeve = Math.min(worst.sleeve, clear); if (clear < -L.sleeve) note('BODY_IN_SWEEP', frame, clear, -L.sleeve, `${FIG_CAP_NAMES[c]} is in ${leaf.part.id}`) }
              continue
            }
          }
          worst.clearance = Math.min(worst.clearance, clear)
          if (clear < -L.body) note('BODY_IN_SWEEP', frame, clear, -L.body, `${FIG_CAP_NAMES[c]} is in ${phase ? 'the way of ' : ''}${leaf.part.id}`)
        }
      }
      if (phase) { plan.drive(t); scene.updateMatrixWorld(true) }
    }
  }

  ch.forEach((s) => {
    const part = parts.get(s.c.part)
    if (!part) return
    if (s.c.list.some((d) => d.op.kind === 'press') && s.deepest < part.actuation) note('PRESS_SHORT', end, s.deepest, part.actuation, `${s.c.part} never switches`)
  })
  const wantPressTiming = checkPressTiming ?? Boolean(plan.events?.inPassing)
  if (wantPressTiming && plan.events && typeof plan.events.reachStart === 'number' && typeof plan.events.lastStepEnd === 'number') {
    if (plan.events.reachStart >= plan.events.lastStepEnd - 1e-4) {
      note('PRESS_TIMING', Math.round(plan.events.reachStart * fps), plan.events.reachStart, plan.events.lastStepEnd, 'switch reach starts only after the last step finishes')
    }
  }
  if (beyond) {
    figure.root.updateWorldMatrix(true, false)
    _a.setFromMatrixPosition(figure.root.matrixWorld).sub(_b.fromArray(beyond.point))
    const past = _a.dot(_b.fromArray(beyond.direction))
    if (past < 0.25) note('WRONG_SIDE', end, past, 0.25, 'the figure is not beyond the door')
  }
  const frames = Math.max(0, end - from + 1)
  const fingerHands = (comparedFinger[0] ? 1 : 0) + (comparedFinger[1] ? 1 : 0)
  const hands = (comparedFinger[0] || touchedHand[0] ? 1 : 0) + (comparedFinger[1] || touchedHand[1] ? 1 : 0)
  worst.gripSnapHands = fingerHands
  const needFingerCount = Boolean(codes?.includes('GRIP_SNAP') || (checkGrip && hasArticulated))
  const checked = needFingerCount ? { frames, hands, fingerHands } : { frames, hands }
  return withChecked({ ok: violations.length === 0, violations, stats: worst, frames }, checked, { name: 'auditInteraction' })
}

// Half a second around a contact the hand is still on its way to or from the handle.
function nearWork(plan, side, t) {
  for (const c of plan.contacts) if (c.side === side && t > c.from - 0.3 && t < c.to + 0.3) return true
  return false
}
