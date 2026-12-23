/**
 * NEngine Articulated Hand Audits — Joint Range, Joint Rate, Self-Overlap & Object Penetration
 *
 * All audits read plain joint vectors or hand shapes with `joints`, so they run without a
 * scene. Gaps come from spheres inscribed in the phalanges; a small negative gap is soft
 * tissue under contact, a large one is a finger passing through something.
 */

import {
  HAND_DIGITS,
  HAND_FORM,
  HAND_JOINTS,
  HAND_JOINT_COUNT,
  HAND_JOINT_LIMITS,
  HAND_RATE_LIMITS,
  abductionFreedom,
  createHandFrame,
  createHandJoints,
  digitGap,
  palmGap,
  readHandShape,
  solveHandFrame,
} from '../characters/hand_model.js'
import { graspGap } from '../characters/hand_grasp.js'
import { withChecked } from './proof.js'

/** Overlap tolerated as compressed skin, metres at `RIG.height`. */
export const HAND_CONTACT_TOLERANCE = 0.0012

const RANGE_SLACK = 1e-9

const jointsOf = (value, out = createHandJoints()) => {
  if (value && !value.joints && value.length === HAND_JOINT_COUNT) return value
  if (!value || (!value.joints && !value.grasp)) throw new TypeError('hand audit: expected joints or a hand shape')
  return readHandShape(value, out, [0, 0, 0])
}

/** Checks every joint against its range of motion, with abduction narrowing as the MCP flexes. */
export function auditHandRange(value) {
  const q = jointsOf(value)
  const violations = []
  for (let i = 0; i < HAND_JOINT_COUNT; i++) {
    let [min, max] = HAND_JOINT_LIMITS[i]
    if (i >= 4 && i < 20 && (i - 4) % 4 === 1) {
      const free = abductionFreedom(q[i - 1])
      min *= free
      max *= free
    }
    if (!(q[i] >= min - RANGE_SLACK && q[i] <= max + RANGE_SLACK)) {
      violations.push({ joint: HAND_JOINTS[i], value: q[i], min, max })
    }
  }
  return { ok: violations.length === 0, violations }
}

/**
 * Samples `sample(t, index)` at `fps` over `duration` seconds and compares each joint speed with a
 * tier of `HAND_RATE_LIMITS`. `slack` allows for finite differencing.
 */
export function auditHandRates(sample, { duration, fps = 120, tier = 'everyday', limits = HAND_RATE_LIMITS[tier], slack = 1.02 } = {}) {
  if (!limits) throw new RangeError(`auditHandRates: unknown rate tier '${tier}'`)
  if (!(duration > 0)) throw new RangeError('auditHandRates: duration must be positive')
  const prev = createHandJoints()
  const next = createHandJoints()
  const peak = createHandJoints()
  const n = Math.max(2, Math.ceil(duration * fps))
  const dt = duration / n
  prev.set(jointsOf(sample(0, 0)))
  for (let i = 1; i <= n; i++) {
    next.set(jointsOf(sample(i * dt, i)))
    for (let j = 0; j < HAND_JOINT_COUNT; j++) peak[j] = Math.max(peak[j], Math.abs(next[j] - prev[j]) / dt)
    prev.set(next)
  }
  const violations = []
  let ratio = 0
  for (let j = 0; j < HAND_JOINT_COUNT; j++) {
    ratio = Math.max(ratio, peak[j] / limits[j])
    if (peak[j] > limits[j] * slack) violations.push({ joint: HAND_JOINTS[j], peak: peak[j], limit: limits[j] })
  }
  return withChecked({ ok: violations.length === 0, ratio, peak, violations }, { joints: HAND_JOINT_COUNT, steps: n }, { name: 'auditHandRates' })
}

/** Checks fingers and thumb against each other and against the palm, for one hand `form`. */
export function auditHandSelfOverlap(value, { tolerance = HAND_CONTACT_TOLERANCE, form = HAND_FORM } = {}) {
  const q = jointsOf(value)
  const frame = solveHandFrame(q, createHandFrame(form))
  const violations = []
  let deepest = Infinity
  const note = (a, b, gap) => {
    deepest = Math.min(deepest, gap)
    if (gap < -tolerance) violations.push({ between: [a, b], depth: -gap })
  }
  for (let a = 0; a < 5; a++) {
    for (let b = a + 1; b < 5; b++) note(HAND_DIGITS[a], HAND_DIGITS[b], digitGap(frame, a, b))
    note(HAND_DIGITS[a], 'palm', palmGap(frame, a, q))
  }
  return { ok: violations.length === 0, gap: deepest, violations }
}

/**
 * Checks every phalanx against a grasp object. `touching` lists digits that must also reach
 * it, within `reach` metres.
 */
export function auditHandObjectContact(value, object, { tolerance = HAND_CONTACT_TOLERANCE, touching = [], reach = 0.002, form = HAND_FORM } = {}) {
  const q = jointsOf(value)
  const frame = solveHandFrame(q, createHandFrame(form))
  const gaps = HAND_DIGITS.map((_, d) => graspGap(frame, d, object))
  const violations = []
  gaps.forEach((gap, d) => {
    if (gap < -tolerance) violations.push({ digit: HAND_DIGITS[d], kind: 'penetration', depth: -gap })
    if (touching.includes(d) && gap > reach) violations.push({ digit: HAND_DIGITS[d], kind: 'missing contact', gap })
  })
  return { ok: violations.length === 0, gaps, violations }
}
