/**
 * NEngine Motion Envelope Audit (Pure CPU)
 *
 * Samples figures on a frame-pure timeline at 60 Hz and checks speed, acceleration and one-frame
 * jumps against `MOTION_LIMITS`. Figures with articulated hands are also checked joint by joint;
 * drop the finger channels with `channels` to audit the body alone.
 *
 * Differencing:
 * - Rates use the central difference (x[i+1] - x[i-1]) / 2h.
 * - Accelerations apply it twice, (x[i+2] - 2x[i] + x[i-2]) / 4h^2. The source recordings were
 *   reduced the same way, so measured values and limits share one estimator. Engine samples carry
 *   no sensor noise and need no filter.
 * - The estimator spreads a one-frame step over its neighbours and hides it from the rate limits.
 *   Jumps therefore use first differences: a step counts when it exceeds twice the larger step two
 *   frames before and after, and its size is the excess over that neighbour.
 */

import { THREE } from '../core/three.js'
import { restClothes } from '../characters/clothing.js'
import { HAND_JOINT_COUNT, HAND_RATE_CHANNELS } from '../characters/hand_model.js'
import { readAuditInput } from './audit_input.js'
import { withChecked } from './proof.js'
import { MOTION_LIMITS, MOTION_TIERS, PROVISIONAL_TIERS, planHeadTurnDuration, framesForDuration } from '../kinematics/biomech.js'

const SAMPLE_HZ = 60
const H = 1 / SAMPLE_HZ
const TO_DEG = 180 / Math.PI
const MIN_SAMPLES = 7

/** Column offsets of one track row. Side `s` is 0 (right) or 1 (left). */
export const MOTION_TRACK_LAYOUT = Object.freeze({
  frame: 0,
  pelvis: 1,
  yaw: 4,
  thorax: 5,
  head: 9,
  arm: 13, // per side: shoulder 3, elbow 3, wrist 3, hand forward 3, hand lateral 3, curl 1
  armStride: 16,
  hand: 45, // per side: joint angles of an articulated hand in `HAND_JOINTS` order, zero for a mitt
  handStride: HAND_JOINT_COUNT,
  stride: 45 + 2 * HAND_JOINT_COUNT,
})
const L = MOTION_TRACK_LAYOUT

const _q = new THREE.Quaternion()
const _v = new THREE.Vector3()
const _m = new THREE.Matrix4()

function createTrack(name, fingers = false) {
  return { name, fingers, count: 0, data: new Float64Array(L.stride * 256) }
}

function reserveRow(track) {
  const need = (track.count + 1) * L.stride
  if (need > track.data.length) {
    const grown = new Float64Array(track.data.length * 2)
    grown.set(track.data)
    track.data = grown
  }
  return track.count++ * L.stride
}

const putV = (d, o, v) => { d[o] = v.x; d[o + 1] = v.y; d[o + 2] = v.z }
const putQ = (d, o, q) => { d[o] = q.x; d[o + 1] = q.y; d[o + 2] = q.z; d[o + 3] = q.w }

function recordFigure(track, figure, frame) {
  const o = reserveRow(track)
  const d = track.data
  const { root, body, hips } = figure
  d[o] = frame
  _m.multiplyMatrices(root.matrix, body.matrix)
  putV(d, o + L.pelvis, _v.copy(hips.position).applyMatrix4(_m))
  _q.copy(root.quaternion).multiply(hips.quaternion)
  d[o + L.yaw] = figure.pose.root.yaw + (figure.pose.hips.yaw || 0)
  _q.multiply(figure.lumbar.quaternion).multiply(figure.thoracic.quaternion)
  putQ(d, o + L.thorax, _q)
  _q.multiply(figure.cervical.quaternion).multiply(figure.head.quaternion)
  putQ(d, o + L.head, _q)
  for (let s = 0; s < 2; s++) {
    const a = o + L.arm + s * L.armStride
    const st = figure.state.hands[s]
    const arm = figure.arms[s]
    putV(d, a, st.shoulder)
    putV(d, a + 3, st.elbow)
    putV(d, a + 6, st.wrist)
    _q.copy(root.quaternion).multiply(arm.end.quaternion).multiply(arm.rig.root.quaternion)
    putV(d, a + 9, _v.set(0, 0, 1).applyQuaternion(_q))
    putV(d, a + 12, _v.set(1, 0, 0).applyQuaternion(_q))
    d[a + 15] = figure.pose.hands[s].shape?.curl ?? 0
    if (arm.rig.articulated) d.set(arm.rig.joints, o + L.hand + s * L.handStride)
  }
}

// ── Channel evaluation over one uninterrupted segment ───────────────────────

const clampUnit = (x) => (x < -1 ? -1 : x > 1 ? 1 : x)

function direction(d, stride, from, to, i0, n, out) {
  for (let i = 0; i < n; i++) {
    const r = (i0 + i) * stride
    const x = d[r + to] - d[r + from]
    const y = d[r + to + 1] - d[r + from + 1]
    const z = d[r + to + 2] - d[r + from + 2]
    const inv = 1 / (Math.hypot(x, y, z) || 1)
    out[i * 3] = x * inv
    out[i * 3 + 1] = y * inv
    out[i * 3 + 2] = z * inv
  }
  return out
}

/** Express stage vectors in the pelvis heading frame. */
function toHeading(vec, yaw, n) {
  for (let i = 0; i < n; i++) {
    const c = Math.cos(yaw[i])
    const s = Math.sin(yaw[i])
    const x = vec[i * 3]
    const z = vec[i * 3 + 2]
    vec[i * 3] = x * c - z * s
    vec[i * 3 + 2] = x * s + z * c
  }
  return vec
}

function unwrap(a) {
  for (let i = 1; i < a.length; i++) {
    const d = a[i] - a[i - 1]
    a[i] = a[i - 1] + Math.atan2(Math.sin(d), Math.cos(d))
  }
  return a
}

/** Magnitude of the first (order 1) or doubled (order 2) central difference. */
function derivative(x, dim, n, order, scale) {
  const out = new Float64Array(n)
  const reach = order
  for (let i = reach; i < n - reach; i++) {
    let sum = 0
    for (let k = 0; k < dim; k++) {
      const a = x[(i - reach) * dim + k]
      const b = x[(i + reach) * dim + k]
      const v = order === 1 ? (b - a) / (2 * H) : (b - 2 * x[i * dim + k] + a) / (4 * H * H)
      sum += v * v
    }
    out[i] = Math.sqrt(sum) * scale
  }
  return out
}

function quatContinuity(d, i0, n, offset) {
  const out = new Float64Array(n * 4)
  let sign = 1
  for (let i = 0; i < n; i++) {
    const r = (i0 + i) * L.stride + offset
    if (i) {
      let dot = 0
      for (let k = 0; k < 4; k++) dot += out[(i - 1) * 4 + k] * d[r + k]
      sign = dot < 0 ? -1 : 1
    }
    for (let k = 0; k < 4; k++) out[i * 4 + k] = sign * d[r + k]
  }
  return out
}

/** Spatial angular velocity 2 q' q*, rad/s, zero at the segment ends. */
function angularVelocity(q, n) {
  const out = new Float64Array(n * 3)
  for (let i = 1; i < n - 1; i++) {
    const a = (i - 1) * 4
    const b = i * 4
    const c = (i + 1) * 4
    const dx = (q[c] - q[a]) / (2 * H)
    const dy = (q[c + 1] - q[a + 1]) / (2 * H)
    const dz = (q[c + 2] - q[a + 2]) / (2 * H)
    const dw = (q[c + 3] - q[a + 3]) / (2 * H)
    const x = -q[b]
    const y = -q[b + 1]
    const z = -q[b + 2]
    const w = q[b + 3]
    out[i * 3] = 2 * (dw * x + dx * w + dy * z - dz * y)
    out[i * 3 + 1] = 2 * (dw * y - dx * z + dy * w + dz * x)
    out[i * 3 + 2] = 2 * (dw * z + dx * y - dy * x + dz * w)
  }
  return out
}

function rates(w, n) {
  const rate = new Float64Array(n)
  const accel = new Float64Array(n)
  for (let i = 1; i < n - 1; i++) rate[i] = Math.hypot(w[i * 3], w[i * 3 + 1], w[i * 3 + 2]) * TO_DEG
  for (let i = 2; i < n - 2; i++) {
    accel[i] = (Math.hypot(
      w[(i + 1) * 3] - w[(i - 1) * 3],
      w[(i + 1) * 3 + 1] - w[(i - 1) * 3 + 1],
      w[(i + 1) * 3 + 2] - w[(i - 1) * 3 + 2],
    ) / (2 * H)) * TO_DEG
  }
  return { rate, accel }
}

/** One-frame steps that have no build-up; `out[i]` belongs to the step from sample i - 1 to i. */
function jumps(step, n) {
  const out = new Float64Array(n)
  for (let i = 3; i < n - 2; i++) {
    const near = Math.max(step[i - 2], step[i + 2])
    if (step[i] > 2 * near) out[i] = step[i] - near
  }
  return out
}

function angleSteps(dir, n) {
  const out = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    const a = (i - 1) * 3
    const b = i * 3
    // atan2 keeps resolution for the sub-degree steps of slow motion.
    const cx = dir[a + 1] * dir[b + 2] - dir[a + 2] * dir[b + 1]
    const cy = dir[a + 2] * dir[b] - dir[a] * dir[b + 2]
    const cz = dir[a] * dir[b + 1] - dir[a + 1] * dir[b]
    out[i] = Math.atan2(Math.hypot(cx, cy, cz), dir[a] * dir[b] + dir[a + 1] * dir[b + 1] + dir[a + 2] * dir[b + 2]) * TO_DEG
  }
  return out
}

/**
 * Split a wrist path at speed minima and return peak speed / path^0.6 at each unit's peak sample.
 * A unit needs a 0.10 m/s peak with 0.05 m/s prominence, 0.03 m of travel and 0.1 s.
 */
function speedForPath(pos, speed, n) {
  const out = new Float64Array(n)
  const peaks = []
  for (let i = 1; i < n - 1; i++) {
    if (speed[i] < 0.10 || speed[i] < speed[i - 1] || speed[i] <= speed[i + 1]) continue
    let left = speed[i]
    let right = speed[i]
    for (let j = i - 1; j >= 0 && speed[j] <= speed[i]; j--) left = Math.min(left, speed[j])
    for (let j = i + 1; j < n && speed[j] <= speed[i]; j++) right = Math.min(right, speed[j])
    if (speed[i] - Math.max(left, right) >= 0.05) peaks.push(i)
  }
  let lo = 1
  for (let p = 0; p < peaks.length; p++) {
    const at = peaks[p]
    let hi = n - 2
    if (p + 1 < peaks.length) {
      hi = at
      for (let j = at; j < peaks[p + 1]; j++) if (speed[j] < speed[hi]) hi = j
    }
    const floor = Math.max(0.05, 0.05 * speed[at])
    let a = at
    let b = at
    while (a > lo && speed[a] >= floor) a--
    while (b < hi && speed[b] >= floor) b++
    lo = hi
    // A unit that is still fast at the segment edge was cut short, so its path is unknown.
    if ((a <= 1 && speed[a] >= floor) || (b >= n - 2 && speed[b] >= floor)) continue
    let path = 0
    for (let j = a + 1; j <= b; j++) {
      path += Math.hypot(pos[j * 3] - pos[j * 3 - 3], pos[j * 3 + 1] - pos[j * 3 - 2], pos[j * 3 + 2] - pos[j * 3 - 1])
    }
    const direct = Math.hypot(pos[b * 3] - pos[a * 3], pos[b * 3 + 1] - pos[a * 3 + 1], pos[b * 3 + 2] - pos[a * 3 + 2])
    if (direct >= 0.03 && (b - a) * H >= 0.1) out[at] = speed[at] / Math.pow(path, 0.6)
  }
  return out
}

function evalSegment(track, i0, n, emit) {
  const d = track.data
  const S = L.stride
  const column = (offset, dim) => {
    const out = new Float64Array(n * dim)
    for (let i = 0; i < n; i++) for (let k = 0; k < dim; k++) out[i * dim + k] = d[(i0 + i) * S + offset + k]
    return out
  }
  const yaw = unwrap(column(L.yaw, 1))
  const pelvis = column(L.pelvis, 3)
  const ground = Float64Array.from(pelvis, (v, i) => (i % 3 === 1 ? 0 : v))
  const height = Float64Array.from({ length: n }, (_, i) => pelvis[i * 3 + 1])

  emit('rootSpeed', null, derivative(ground, 3, n, 1, 1))
  emit('rootAccel', null, derivative(ground, 3, n, 2, 1))
  emit('headingRate', null, derivative(yaw, 1, n, 1, TO_DEG))
  emit('pelvisVerticalSpeed', null, derivative(height, 1, n, 1, 1))
  emit('pelvisVerticalAccel', null, derivative(height, 1, n, 2, 1))
  const pelvisStep = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    pelvisStep[i] = 1000 * Math.hypot(pelvis[i * 3] - pelvis[i * 3 - 3], pelvis[i * 3 + 1] - pelvis[i * 3 - 2], pelvis[i * 3 + 2] - pelvis[i * 3 - 1])
  }
  emit('pelvisJump', null, jumps(pelvisStep, n))

  const thorax = quatContinuity(d, i0, n, L.thorax)
  const head = quatContinuity(d, i0, n, L.head)
  const wThorax = angularVelocity(thorax, n)
  const wHead = angularVelocity(head, n)
  const trunk = rates(wThorax, n)
  emit('trunkRate', null, trunk.rate)
  emit('trunkAccel', null, trunk.accel)
  for (let i = 0; i < wHead.length; i++) wHead[i] -= wThorax[i]
  const neck = rates(wHead, n)
  emit('headRate', null, neck.rate)
  emit('headAccel', null, neck.accel)
  const headStep = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    let dot = 0
    for (let k = 0; k < 4; k++) dot += head[(i - 1) * 4 + k] * head[i * 4 + k]
    headStep[i] = 2 * Math.acos(clampUnit(Math.abs(dot))) * TO_DEG
  }
  emit('headJump', null, jumps(headStep, n))

  for (let s = 0; s < 2; s++) {
    const a = L.arm + s * L.armStride
    const side = s ? 'left' : 'right'
    const upper = toHeading(direction(d, S, a, a + 3, i0, n, new Float64Array(n * 3)), yaw, n)
    const fore = toHeading(direction(d, S, a + 3, a + 6, i0, n, new Float64Array(n * 3)), yaw, n)
    const wrist = column(a + 6, 3)
    for (let i = 0; i < wrist.length; i++) wrist[i] -= pelvis[i]
    toHeading(wrist, yaw, n)

    const speed = derivative(wrist, 3, n, 1, 1)
    emit('handSpeed', side, speed)
    emit('handAccel', side, derivative(wrist, 3, n, 2, 1))
    emit('handSpeedForPath', side, speedForPath(wrist, speed, n))
    for (const dir of [upper, fore]) {
      emit('armRate', side, derivative(dir, 3, n, 1, TO_DEG))
      emit('armAccel', side, derivative(dir, 3, n, 2, TO_DEG))
      emit('armJump', side, jumps(angleSteps(dir, n), n))
    }

    const elbow = new Float64Array(n)
    const bend = new Float64Array(n)
    const twist = new Float64Array(n)
    const usable = new Uint8Array(n)
    const palmF = toHeading(column(a + 9, 3), yaw, n)
    const palmX = toHeading(column(a + 12, 3), yaw, n)
    for (let i = 0; i < n; i++) {
      const j = i * 3
      const fx = fore[j]
      const fy = fore[j + 1]
      const fz = fore[j + 2]
      elbow[i] = Math.acos(clampUnit(upper[j] * fx + upper[j + 1] * fy + upper[j + 2] * fz))
      bend[i] = Math.acos(clampUnit(palmF[j] * fx + palmF[j + 1] * fy + palmF[j + 2] * fz))
      let nx = upper[j + 1] * fz - upper[j + 2] * fy
      let ny = upper[j + 2] * fx - upper[j] * fz
      let nz = upper[j] * fy - upper[j + 1] * fx
      const len = Math.hypot(nx, ny, nz)
      // The elbow plane is undefined for a nearly straight arm.
      usable[i] = len > 0.259 ? 1 : 0
      nx /= len || 1
      ny /= len || 1
      nz /= len || 1
      const mx = fy * nz - fz * ny
      const my = fz * nx - fx * nz
      const mz = fx * ny - fy * nx
      twist[i] = Math.atan2(
        palmX[j] * mx + palmX[j + 1] * my + palmX[j + 2] * mz,
        palmX[j] * nx + palmX[j + 1] * ny + palmX[j + 2] * nz,
      )
    }
    emit('elbowRate', side, derivative(elbow, 1, n, 1, TO_DEG))
    emit('elbowAccel', side, derivative(elbow, 1, n, 2, TO_DEG))
    emit('wristRate', side, derivative(bend, 1, n, 1, TO_DEG))
    const spin = derivative(unwrap(twist), 1, n, 1, TO_DEG)
    for (let i = 1; i < n - 1; i++) if (!(usable[i - 1] && usable[i] && usable[i + 1])) spin[i] = 0
    emit('forearmTwistRate', side, spin)
    if (track.fingers) fingerRates(column(L.hand + s * L.handStride, L.handStride), n, side, emit)
    else emit('fingerCurlRate', side, derivative(column(a + 15, 1), 1, n, 1, TO_DEG))
  }
}

// Joint rates of an articulated hand: every joint against its own channel, the fastest of a
// channel in each sample, plus the summed flexion of the fastest finger.
function fingerRates(joints, n, side, emit) {
  const J = HAND_JOINT_COUNT
  const peak = {}
  const one = new Float64Array(n)
  const curl = new Float64Array(n)
  const keep = (into, values) => { for (let i = 0; i < n; i++) if (values[i] > into[i]) into[i] = values[i] }
  for (let j = 0; j < J; j++) {
    for (let i = 0; i < n; i++) one[i] = joints[i * J + j]
    keep(peak[HAND_RATE_CHANNELS[j]] ||= new Float64Array(n), derivative(one, 1, n, 1, TO_DEG))
  }
  for (let k = 4; k < 20; k += 4) {
    for (let i = 0; i < n; i++) one[i] = joints[i * J + k] + joints[i * J + k + 2] + joints[i * J + k + 3]
    keep(curl, derivative(one, 1, n, 1, TO_DEG))
  }
  for (const [channel, values] of Object.entries(peak)) emit(channel, side, values)
  emit('fingerCurlRate', side, curl)
}

/**
 * Head turns of 10 deg or more that take over `slack` times a self-paced turn. Heading is measured
 * against the pelvis, and a turn spans the samples that rotate faster than 4 deg/s.
 */
function slowHeadTurns(track, i0, n, slack, emit) {
  const d = track.data
  const facing = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const r = (i0 + i) * L.stride
    _q.set(d[r + L.head], d[r + L.head + 1], d[r + L.head + 2], d[r + L.head + 3])
    _v.set(0, 0, 1).applyQuaternion(_q)
    facing[i] = Math.atan2(_v.x, _v.z) - d[r + L.yaw]
  }
  unwrap(facing)
  let from = -1
  for (let i = 1; i < n; i++) {
    const moving = i < n - 1 && Math.abs(facing[i + 1] - facing[i - 1]) / (2 * H) * TO_DEG > 4
    if (moving && from < 0) from = i
    if (moving || from < 0) continue
    const turn = Math.abs(facing[i] - facing[from])
    const seconds = (i - from) * H
    const limit = slack * planHeadTurnDuration(turn)
    if (from > 1 && i < n - 1 && turn * TO_DEG >= 10 && seconds > limit) emit(i0 + from, i0 + i, turn * TO_DEG, seconds, limit)
    from = -1
  }
}

// ── Reporting ───────────────────────────────────────────────────────────────

const SQUARE_LAW = /Accel$/

function suggestFix(channel, v, tierRow) {
  const at = `frames ${v.startFrame}-${v.endFrame}`
  if (channel.endsWith('Jump')) {
    return `Blend the state that switches at frame ${v.frame}, or list it in \`cuts\` if the shot changes there`
  }
  const ratio = v.measured / tierRow.limit
  const stretch = SQUARE_LAW.test(channel) ? Math.sqrt(ratio) : ratio
  if (channel === 'handSpeedForPath') return `Give the stroke at frame ${v.frame} about ${stretch.toFixed(2)}x its time, or lengthen its path`
  return `Slow ${at} by ${stretch.toFixed(2)}x, or ease the phase that drives them once, not twice`
}

function normaliseSpans(spans, tier) {
  if (!MOTION_TIERS.includes(tier)) throw new RangeError(`Unknown motion tier "${tier}"`)
  const list = (spans || []).map((s) => {
    if (!Number.isFinite(s.start) || !Number.isFinite(s.end) || s.end < s.start || !MOTION_TIERS.includes(s.tier)) {
      throw new RangeError('A tier span needs finite start <= end and a known tier')
    }
    return s
  })
  return (frame) => {
    for (let i = list.length - 1; i >= 0; i--) if (frame >= list[i].start && frame <= list[i].end) return list[i].tier
    return tier
  }
}

function resolveLimits(overrides) {
  if (!overrides) return MOTION_LIMITS
  const out = { ...MOTION_LIMITS }
  for (const [name, row] of Object.entries(overrides)) {
    if (!out[name]) throw new RangeError(`Unknown motion channel "${name}"`)
    out[name] = { ...out[name], ...row }
  }
  return out
}

/**
 * Audit a recorded track. `cuts` lists the first frame after each deliberate discontinuity;
 * no difference is taken across it. `spans` is `[{ start, end, tier }]`; the last match wins.
 * `headPace: 2.5` also reports head turns slower than 2.5 self-paced turns (`HEAD_TURN_SLOW`).
 */
export function auditMotionTrack(track, { tier = 'everyday', spans = null, cuts = null, channels = null, limits = null, headPace = null } = {}) {
  const tierAt = normaliseSpans(spans, tier)
  const table = resolveLimits(limits)
  const wanted = channels ? new Set(channels) : null
  if (wanted) for (const name of wanted) if (!table[name]) throw new RangeError(`Unknown motion channel "${name}"`)
  const figure = track.name || 'figure'
  const violations = []
  const peaks = {}
  const d = track.data
  const frameOf = (i) => d[i * L.stride]

  for (let i = 0; i < track.count * L.stride; i++) {
    if (!Number.isFinite(d[i])) {
      const frame = frameOf(Math.floor(i / L.stride))
      violations.push({ code: 'NON_FINITE_MOTION', channel: null, figure, side: null, tier, frame, startFrame: frame, endFrame: frame, measured: NaN, limit: 0, unit: '', provisional: false, suggestedFix: `Remove the non-finite pose value at frame ${frame}` })
      return { ok: false, figure, violations, peaks, counts: { NON_FINITE_MOTION: 1 }, samples: track.count }
    }
  }

  const breaks = new Set(cuts || [])
  let start = 0
  let audited = 0
  for (let i = 1; i <= track.count; i++) {
    const cut = i === track.count || [...breaks].some((c) => c > frameOf(i - 1) && c <= frameOf(i))
    if (!cut) continue
    const base = start
    const n = i - start
    start = i
    if (n < MIN_SAMPLES) continue
    audited += n
    if (headPace) {
      slowHeadTurns(track, base, n, headPace, (a, b, turn, seconds, limit) => violations.push({
        code: 'HEAD_TURN_SLOW', channel: null, figure, side: null, tier: tierAt(frameOf(a)), frame: frameOf(a), startFrame: frameOf(a), endFrame: frameOf(b),
        measured: seconds, limit, unit: 's', provisional: false,
        suggestedFix: `Turn ${turn.toFixed(0)} deg in about ${(limit / headPace).toFixed(2)} s, or declare a deliberate slow turn by leaving headPace unset`,
      }))
    }
    evalSegment(track, base, n, (channel, side, values) => {
      if (wanted && !wanted.has(channel)) return
      const row = table[channel]
      const stat = (peaks[channel] ||= { value: 0, frame: frameOf(base), side, unit: row.unit })
      let open = null
      for (let k = 0; k < n; k++) {
        const value = values[k]
        const frame = frameOf(base + k)
        if (value > stat.value) {
          stat.value = value
          stat.frame = frame
          stat.side = side
        }
        const activeTier = tierAt(frame)
        const limit = row[activeTier]
        if (value > limit) {
          if (open && open.tier === activeTier && k - open.last <= 2) {
            open.last = k
            open.endFrame = frame
            if (value > open.measured) {
              open.measured = value
              open.frame = frame
            }
          } else {
            open = { code: row.code, channel, figure, side, tier: activeTier, frame, startFrame: frame, endFrame: frame, measured: value, limit, unit: row.unit, provisional: PROVISIONAL_TIERS.includes(activeTier), last: k }
            violations.push(open)
          }
        }
      }
    })
  }

  if (audited < MIN_SAMPLES) {
    violations.push({ code: 'ZERO_MOTION_COVERAGE', channel: null, figure, side: null, tier, frame: null, startFrame: null, endFrame: null, measured: audited, limit: MIN_SAMPLES, unit: 'samples', provisional: false, suggestedFix: `Audit at least ${MIN_SAMPLES} consecutive samples` })
  }
  // The upper arm and forearm share a channel; keep one report per overlapping span and side.
  const merged = []
  for (const v of violations) {
    delete v.last
    const twin = merged.find((w) => w.channel === v.channel && w.side === v.side && w.tier === v.tier && v.startFrame <= w.endFrame && w.startFrame <= v.endFrame)
    if (!twin || v.channel == null) {
      merged.push(v)
      continue
    }
    if (v.measured > twin.measured) {
      twin.measured = v.measured
      twin.frame = v.frame
    }
    twin.startFrame = Math.min(twin.startFrame, v.startFrame)
    twin.endFrame = Math.max(twin.endFrame, v.endFrame)
  }
  const counts = {}
  for (const v of merged) {
    if (v.channel) v.suggestedFix = suggestFix(v.channel, v, v)
    counts[v.code] = (counts[v.code] || 0) + 1
  }
  return { ok: merged.length === 0, figure, violations: merged, peaks, counts, samples: track.count }
}

/**
 * Records figures for a later audit. Call `sample(frame)` once per 1/60 s after posing;
 * recording reuses typed buffers that grow by doubling.
 */
export function createMotionEnvelopeProbe(figures, opts = {}) {
  const list = Object.values(readAuditInput({ figures }, { name: 'createMotionEnvelopeProbe' }).figures)
  const tracks = list.map((f) => createTrack(f.name || 'figure', Boolean(f.arms?.[0]?.rig?.articulated)))
  return {
    tracks,
    sample(frame) {
      for (let i = 0; i < list.length; i++) recordFigure(tracks[i], list[i], frame)
    },
    report(extra = null) {
      const rows = tracks.map((t) => auditMotionTrack(t, { ...opts, ...extra }))
      const violations = rows.flatMap((r) => r.violations)
      if (!rows.length) violations.push({ code: 'ZERO_MOTION_COVERAGE', channel: null, figure: null, side: null, tier: opts.tier ?? 'everyday', frame: null, startFrame: null, endFrame: null, measured: 0, limit: 1, unit: 'figures', provisional: false, suggestedFix: 'Pass at least one figure' })
      const counts = {}
      for (const v of violations) counts[v.code] = (counts[v.code] || 0) + 1
      const checked = { figures: rows.length, samples: rows.reduce((s, r) => s + r.samples, 0) }
      return withChecked({ ok: violations.length === 0, violations, counts, rows }, checked, { name: 'auditMotionEnvelope' })
    },
  }
}

/** Applies what an `evalFrame` returned: a pose, a list of poses, or nothing when it posed the figures itself. */
export function poseFigures(figures, result) {
  const poses = Array.isArray(result) ? result : [result]
  for (let k = 0; k < figures.length; k++) {
    const pose = poses[k]?.pose ?? poses[k]
    if (pose?.root && pose?.hands) figures[k].applyPose(pose)
  }
}

/**
 * Audits a frame-pure timeline over `[start, end]`. `evalFrame(frame)` either returns a pose
 * (one figure), returns an array of poses (several figures) or applies the poses itself.
 * Timelines at other frame rates are sampled at 60 Hz with fractional frames.
 * Pass `cloth: true` (or a cloth options object) to also audit draped cloth link stretch and
 * frame-to-frame vertex jumps (`CLOTH_STRETCH`, `CLOTH_JERK`) on the same samples.
 */
export function auditMotionEnvelope(figures, evalFrame, start, end, { fps = 60, cloth = false, ...opts } = {}) {
  if (!(end > start) || !(fps > 0)) throw new RangeError('Expected end > start and a positive frame rate')
  const map = readAuditInput({ figures }, { name: 'auditMotionEnvelope' }).figures
  const list = Object.values(map)
  const probe = createMotionEnvelopeProbe(map, opts)
  const step = fps / SAMPLE_HZ
  const count = Math.floor((end - start) / step + 1e-9)
  if (cloth) {
    const clothOpts = typeof cloth === 'object' ? { ...cloth } : {}
    const clothCollected = collectClothMeshes(list, clothOpts)
    const times = []
    const clothState = clothCollected.entries.length ? createClothTracker(clothCollected, clothOpts) : null
    for (let i = 0; i <= count; i++) {
      const frame = start + i * step
      poseFigures(list, evalFrame(frame))
      probe.sample(frame)
      if (clothState) {
        for (let k = 0; k < list.length; k++) list[k].root.updateMatrixWorld(true)
        const t = (frame - start) / fps
        times.push(t)
        clothState.sample(t, i, frame)
      }
    }
    const base = probe.report()
    if (!clothState) return base
    const clothRep = clothState.report(times.length)
    const violations = [...base.violations, ...clothRep.violations]
    const counts = { ...base.counts }
    for (const v of clothRep.violations) counts[v.code] = (counts[v.code] || 0) + 1
    return {
      ...base,
      ok: base.ok && clothRep.ok,
      violations,
      counts,
      cloth: clothRep,
    }
  }
  restClothes(list, () => {
    for (let i = 0; i <= count; i++) {
      const frame = start + i * step
      poseFigures(list, evalFrame(frame))
      probe.sample(frame)
    }
  })
  return probe.report()
}

// ── Cloth integrity (edge stretch / compression & per-frame vertex jerk) ─────

export const CLOTH_INTEGRITY_CODES = Object.freeze(['CLOTH_STRETCH', 'CLOTH_JERK'])

export const CLOTH_INTEGRITY_LIMITS = Object.freeze({
  linkStrain: 0.03,
  badShare: 0.05,
  maxLinkError: 0.12,
  maxVertexJerk: 0.035,
  refDt: 1 / 60,
  minEdgeLength: 1e-5,
})

function isFigureLike(x) {
  return Boolean(x && typeof x === 'object' && (typeof x.applyPose === 'function' || Array.isArray(x.garments?.parts)))
}

function meshWorldScale(mesh) {
  mesh.updateMatrixWorld(true)
  const e = mesh.matrixWorld.elements
  const sx = Math.hypot(e[0], e[1], e[2])
  const sy = Math.hypot(e[4], e[5], e[6])
  const sz = Math.hypot(e[8], e[9], e[10])
  const ws = (sx + sy + sz) / 3
  return Number.isFinite(ws) && ws > 1e-6 ? ws : 1
}

function detectOuterWallVertexLimit(geometry) {
  const pos = geometry.attributes?.position
  if (!pos || pos.count < 8 || (pos.count & 1) !== 0) return pos ? pos.count : 0
  const half = pos.count >> 1
  const uv = geometry.attributes?.uv
  if (uv && uv.count === pos.count) {
    let twin = true
    const stride = Math.max(1, Math.floor(half / 32))
    for (let i = 0; i < half; i += stride) {
      if (uv.getX(i) !== uv.getX(i + half) || uv.getY(i) !== uv.getY(i + half)) {
        twin = false
        break
      }
    }
    if (twin) return half
  }
  return pos.count
}

function collectClothMeshes(input, opts = {}) {
  const entries = []
  const figures = []
  const seenMesh = new Set()
  const seenFig = new Set()
  const includeAllParts = Boolean(opts.includeAllParts)

  const addMesh = (mesh, id, figure = null) => {
    if (!mesh?.isMesh || !mesh.geometry?.attributes?.position?.count || seenMesh.has(mesh)) return
    seenMesh.add(mesh)
    entries.push({ id: id || mesh.name || `cloth.${entries.length}`, mesh, figure })
  }

  const visit = (item, hint = '') => {
    if (!item) return
    if (Array.isArray(item)) {
      for (let i = 0; i < item.length; i++) visit(item[i], hint ? `${hint}.${i}` : '')
      return
    }
    if (item.isMesh) {
      addMesh(item, item.name || hint)
      return
    }
    if (isFigureLike(item)) {
      if (!seenFig.has(item)) {
        seenFig.add(item)
        figures.push(item)
      }
      const parts = item.garments?.parts ?? []
      const hanging = includeAllParts
        ? parts
        : parts.filter((m) => m?.isMesh && (m.name?.endsWith('.garment') || m.name?.endsWith('.apron') || m.userData?.nxCloth))
      const chosen = hanging.length ? hanging : parts.filter((m) => m?.isMesh)
      for (const m of chosen) addMesh(m, m.name || `${item.name || 'figure'}.cloth`, item)
      return
    }
    if (item.isObject3D) {
      item.traverse((o) => {
        if (o.isMesh && o.geometry?.attributes?.position?.count) addMesh(o, o.name || hint)
      })
      return
    }
    if (typeof item === 'object') {
      for (const [k, v] of Object.entries(item)) visit(v, k)
    }
  }

  visit(input)
  return { entries, figures }
}

function extractClothEdges(mesh, outerLimit, minEdgeLength) {
  const geo = mesh.geometry
  const pos = geo.attributes.position
  const idx = geo.index ? geo.index.array : null
  const n = idx ? idx.length : pos.count
  const edgeSet = new Set()
  const edges = []
  const stride = pos.count + 1
  const addEdge = (a, b) => {
    if (a >= outerLimit || b >= outerLimit || a === b) return
    const lo = a < b ? a : b
    const hi = a < b ? b : a
    const key = lo * stride + hi
    if (edgeSet.has(key)) return
    edgeSet.add(key)
    const dx = pos.getX(hi) - pos.getX(lo)
    const dy = pos.getY(hi) - pos.getY(lo)
    const dz = pos.getZ(hi) - pos.getZ(lo)
    const len = Math.hypot(dx, dy, dz)
    if (Number.isFinite(len) && len >= minEdgeLength) edges.push(lo, hi, len)
  }
  for (let t = 0; t + 2 < n; t += 3) {
    const a = idx ? idx[t] : t
    const b = idx ? idx[t + 1] : t + 1
    const c = idx ? idx[t + 2] : t + 2
    if (a >= outerLimit || b >= outerLimit || c >= outerLimit) continue
    addEdge(a, b)
    addEdge(b, c)
    addEdge(c, a)
  }
  return {
    a: Int32Array.from({ length: edges.length / 3 }, (_, i) => edges[i * 3]),
    b: Int32Array.from({ length: edges.length / 3 }, (_, i) => edges[i * 3 + 1]),
    rest: Float64Array.from({ length: edges.length / 3 }, (_, i) => edges[i * 3 + 2]),
  }
}

function readPositions(pos, count, scale, space, matrixWorld, out) {
  const e = space === 'world' ? matrixWorld.elements : null
  for (let i = 0; i < count; i++) {
    const lx = pos.getX(i)
    const ly = pos.getY(i)
    const lz = pos.getZ(i)
    const o = i * 3
    if (e) {
      out[o] = e[0] * lx + e[4] * ly + e[8] * lz + e[12]
      out[o + 1] = e[1] * lx + e[5] * ly + e[9] * lz + e[13]
      out[o + 2] = e[2] * lx + e[6] * ly + e[10] * lz + e[14]
    } else {
      out[o] = lx * scale
      out[o + 1] = ly * scale
      out[o + 2] = lz * scale
    }
  }
  return out
}

function createClothTracker(collected, opts = {}) {
  const entries = Array.isArray(collected) ? collected : collected.entries
  const lim = { ...CLOTH_INTEGRITY_LIMITS, ...opts.limits }
  if (opts.linkStrain != null) lim.linkStrain = opts.linkStrain
  if (opts.badShare != null) lim.badShare = opts.badShare
  if (opts.maxLinkError != null) lim.maxLinkError = opts.maxLinkError
  if (opts.maxVertexJerk != null) lim.maxVertexJerk = opts.maxVertexJerk
  if (opts.refDt != null) lim.refDt = opts.refDt
  const space = opts.space === 'world' ? 'world' : 'local'
  const restFromFirst = Boolean(opts.restFromFirst)
  const cuts = opts.cuts ? new Set(opts.cuts) : null

  const items = entries.map(({ id, mesh, figure }) => {
    const pos = mesh.geometry.attributes.position
    const outerLimit = opts.outerWallOnly === false ? pos.count : detectOuterWallVertexLimit(mesh.geometry)
    const restOverride = opts.restPositions instanceof Map
      ? opts.restPositions.get(mesh)
      : (entries.length === 1 && opts.restPositions ? opts.restPositions : mesh.userData?.restPositions)
    let edges = null
    if (!restFromFirst) {
      edges = extractClothEdges(mesh, outerLimit, lim.minEdgeLength)
      if (restOverride && restOverride.length >= outerLimit * 3) {
        for (let k = 0; k < edges.rest.length; k++) {
          const ia = edges.a[k] * 3
          const ib = edges.b[k] * 3
          const len = Math.hypot(
            restOverride[ib] - restOverride[ia],
            restOverride[ib + 1] - restOverride[ia + 1],
            restOverride[ib + 2] - restOverride[ia + 2],
          )
          if (Number.isFinite(len) && len >= lim.minEdgeLength) edges.rest[k] = len
        }
      }
      if (!edges.rest.length) edges = null
    }
    return {
      id,
      mesh,
      figure,
      outerLimit,
      edges,
      prev: new Float64Array(outerLimit * 3),
      curr: new Float64Array(outerLimit * 3),
      hasPrev: false,
      prevTime: NaN,
      prevFrame: NaN,
      linksChecked: 0,
      verticesChecked: 0,
      worstStretch: null,
      worstJerk: null,
      peakStrain: 0,
      peakBadShare: 0,
      peakJerk: 0,
    }
  })

  const isCut = (prevF, currF, prevT, currT) => {
    if (!cuts) return false
    for (const c of cuts) {
      if ((c > prevF && c <= currF) || (c > prevT && c <= currT)) return true
    }
    return false
  }

  return {
    sample(t, index, frame = index) {
      for (let m = 0; m < items.length; m++) {
        const it = items[m]
        const pos = it.mesh.geometry.attributes.position
        const scale = space === 'world' ? 1 : meshWorldScale(it.mesh)
        if (!it.edges) {
          it.edges = extractClothEdges(it.mesh, it.outerLimit, lim.minEdgeLength)
        }
        if (space === 'world') it.mesh.updateMatrixWorld(true)
        readPositions(pos, it.outerLimit, scale, space, it.mesh.matrixWorld, it.curr)
        it.verticesChecked += it.outerLimit

        // Check non-finite coordinates
        let nonFinite = false
        for (let k = 0; k < it.curr.length; k++) {
          if (!Number.isFinite(it.curr[k])) { nonFinite = true; break }
        }
        if (nonFinite) {
          it.worstStretch = {
            code: 'CLOTH_STRETCH',
            id: it.id,
            frame,
            time: t,
            measured: NaN,
            badShare: 1,
            maxError: NaN,
            limit: lim.maxLinkError,
            unit: 'ratio',
            message: `${it.id}: non-finite cloth vertex coordinate at t=${t.toFixed(3)} s`,
            suggestedFix: { action: 'repairClothDrape', id: it.id, frame },
          }
          it.hasPrev = false
          continue
        }

        // 1. Edge strain check (measured in local coordinates where rest lengths live)
        const { a, b, rest } = it.edges
        const nEdges = rest.length
        if (nEdges > 0) {
          let bad = 0
          let maxErr = 0
          let worstEdge = -1
          for (let e = 0; e < nEdges; e++) {
            const ia = a[e]
            const ib = b[e]
            const dx = pos.getX(ib) - pos.getX(ia)
            const dy = pos.getY(ib) - pos.getY(ia)
            const dz = pos.getZ(ib) - pos.getZ(ia)
            const curLen = Math.hypot(dx, dy, dz)
            const err = Math.abs(curLen - rest[e]) / rest[e]
            if (err > lim.linkStrain) bad++
            if (err > maxErr) { maxErr = err; worstEdge = e }
          }
          it.linksChecked += nEdges
          const badShare = bad / nEdges
          if (maxErr > it.peakStrain) it.peakStrain = maxErr
          if (badShare > it.peakBadShare) it.peakBadShare = badShare
          if (badShare > lim.badShare || maxErr > lim.maxLinkError) {
            const score = Math.max(badShare / (lim.badShare || 1e-6), maxErr / (lim.maxLinkError || 1e-6))
            if (!it.worstStretch || score > it.worstStretch._score) {
              const reason = maxErr > lim.maxLinkError
                ? `max link error ${(maxErr * 100).toFixed(1)}% > ${(lim.maxLinkError * 100).toFixed(1)}%`
                : `${(badShare * 100).toFixed(1)}% of links exceed ${(lim.linkStrain * 100).toFixed(1)}% strain (limit ${(lim.badShare * 100).toFixed(1)}%)`
              it.worstStretch = {
                _score: score,
                code: 'CLOTH_STRETCH',
                id: it.id,
                frame,
                time: Number(t.toFixed(4)),
                badShare: Number(badShare.toFixed(4)),
                maxError: Number(maxErr.toFixed(4)),
                edge: worstEdge,
                measured: Number(maxErr.toFixed(4)),
                limit: badShare > lim.badShare && maxErr <= lim.maxLinkError ? lim.badShare : lim.maxLinkError,
                unit: 'ratio',
                message: `${it.id}: cloth stretch at t=${t.toFixed(3)} s (${reason})`,
                suggestedFix: { action: 'constrainClothLinks', id: it.id, frame },
              }
            }
          }
        }

        // 2. Frame-to-frame vertex displacement check (CLOTH_JERK)
        if (it.hasPrev && !isCut(it.prevFrame, frame, it.prevTime, t)) {
          const dt = t - it.prevTime
          // Normalize sub-1/60 s steps to per-1/60 s equivalent; keep direct displacement for >= 1/60 s steps.
          const dtScale = dt > 0 && dt < lim.refDt * 0.99 ? lim.refDt / dt : 1
          let maxDisp = 0
          let worstVert = -1
          for (let v = 0; v < it.outerLimit; v++) {
            const o = v * 3
            const disp = Math.hypot(
              it.curr[o] - it.prev[o],
              it.curr[o + 1] - it.prev[o + 1],
              it.curr[o + 2] - it.prev[o + 2],
            ) * dtScale
            if (disp > maxDisp) { maxDisp = disp; worstVert = v }
          }
          if (maxDisp > it.peakJerk) it.peakJerk = maxDisp
          if (maxDisp > lim.maxVertexJerk && (!it.worstJerk || maxDisp > it.worstJerk.measured)) {
            it.worstJerk = {
              code: 'CLOTH_JERK',
              id: it.id,
              frame,
              time: Number(t.toFixed(4)),
              vertex: worstVert,
              measured: Number(maxDisp.toFixed(5)),
              limit: lim.maxVertexJerk,
              unit: 'm',
              message: `${it.id}: cloth vertex ${worstVert} jumps ${(maxDisp * 1000).toFixed(1)} mm at t=${t.toFixed(3)} s (limit ${(lim.maxVertexJerk * 1000).toFixed(1)} mm)`,
              suggestedFix: { action: 'smoothClothStep', id: it.id, frame, vertex: worstVert },
            }
          }
        }

        it.prev.set(it.curr)
        it.hasPrev = true
        it.prevTime = t
        it.prevFrame = frame
      }
    },
    report(frameCount) {
      const violations = []
      const peaks = {}
      let totalLinks = 0
      let totalVerts = 0
      for (const it of items) {
        totalLinks += it.linksChecked
        totalVerts += it.verticesChecked
        peaks[it.id] = {
          maxLinkError: Number(it.peakStrain.toFixed(4)),
          maxBadShare: Number(it.peakBadShare.toFixed(4)),
          maxVertexJerk: Number(it.peakJerk.toFixed(5)),
        }
        if (it.worstStretch) {
          const { _score, ...clean } = it.worstStretch
          violations.push(clean)
        }
        if (it.worstJerk) violations.push(it.worstJerk)
      }
      const counts = {}
      for (const v of violations) counts[v.code] = (counts[v.code] || 0) + 1
      return withChecked(
        { ok: violations.length === 0, violations, peaks, counts },
        { meshes: items.length, links: totalLinks, vertices: totalVerts, frames: frameCount },
        { name: 'auditClothIntegrity' },
      )
    },
  }
}

/**
 * Audits cloth mesh edge strain (`CLOTH_STRETCH`) and frame-to-frame vertex jumps (`CLOTH_JERK`).
 *
 * - `CLOTH_STRETCH`: > 5% of mesh links stretch or compress beyond 3% of rest length, or any single
 *   link exceeds 12% error.
 * - `CLOTH_JERK`: any cloth vertex jumps > 35 mm in one frame step (1/60 s).
 *
 * @param {object|object[]} meshOrFigure - Cloth `THREE.Mesh`, array/group of meshes, or dressed figure(s)
 * @param {Function} sampleFn - `(t, index) => void | pose | pose[]` updating the mesh or figure for time `t`
 * @param {number[]|object} times - Array of timestamps in seconds, or `{ start, end, fps }`
 * @param {object} [opts] - Optional limit overrides (`linkStrain`, `badShare`, `maxLinkError`, `maxVertexJerk`, `restPositions`, `restFromFirst`, `cuts`, `space`)
 */
export function auditClothIntegrity(meshOrFigure, sampleFn, times, opts = {}) {
  const fn = 'auditClothIntegrity'
  if (typeof sampleFn !== 'function') throw new TypeError(`${fn}: sampleFn must be a function`)
  let timeList
  if (Array.isArray(times)) {
    timeList = times
  } else if (times && typeof times === 'object' && Number.isFinite(times.start) && Number.isFinite(times.end)) {
    const fps = times.fps ?? 60
    if (!(fps > 0) || !(times.end >= times.start)) throw new RangeError(`${fn}: invalid time range`)
    const n = Math.max(1, Math.round((times.end - times.start) * fps))
    timeList = Array.from({ length: n + 1 }, (_, i) => times.start + i / fps)
  } else {
    throw new TypeError(`${fn}: times must be an array of timestamps or { start, end, fps }`)
  }

  const collected = collectClothMeshes(meshOrFigure, opts)
  if (!collected.entries.length || !timeList.length) {
    return withChecked(
      { ok: true, violations: [], peaks: {}, counts: {} },
      { meshes: collected.entries.length, links: 0, vertices: 0, frames: timeList.length },
      { name: fn },
    )
  }

  const tracker = createClothTracker(collected, opts)
  const { figures } = collected
  for (let i = 0; i < timeList.length; i++) {
    const t = timeList[i]
    const res = sampleFn(t, i)
    if (res !== undefined && figures.length) poseFigures(figures, res)
    for (let k = 0; k < figures.length; k++) figures[k].root.updateMatrixWorld(true)
    tracker.sample(t, i, i)
  }
  return tracker.report(timeList.length)
}

/**
 * Shortest duration at which a phase-driven motion satisfies a tier. `evalPhase(u, seconds)` poses
 * the figures for u in [0, 1] (return values as in `auditMotionEnvelope`). Speeds fall with 1/T and
 * accelerations with 1/T^2, so the first pass is close and the rest correct for sampling.
 * Jumps do not depend on duration; they are returned in `jumps` and need a repair instead.
 */
export function fitMotionDuration(figures, evalPhase, { tier = 'calm', fps = 60, guess = 2, minimum = 0.2, limits = null } = {}) {
  if (!(guess > 0) || !(minimum > 0)) throw new RangeError('Expected positive durations')
  const table = resolveLimits(limits)
  const names = Object.keys(table).filter((name) => !name.endsWith('Jump'))
  let seconds = Math.max(guess, minimum)
  let peaks = null
  let limitedBy = null
  for (let pass = 0; pass < 4; pass++) {
    const frames = Math.max(8, Math.round(seconds * SAMPLE_HZ))
    const eased = (f) => evalPhase(Math.min(1, Math.max(0, f / frames)), frames / SAMPLE_HZ)
    const rows = auditMotionEnvelope(figures, eased, -4, frames + 4, { tier, limits }).rows
    peaks = {}
    let worst = 0
    for (const row of rows) {
      for (const name of names) {
        const value = row.peaks[name]?.value ?? 0
        peaks[name] = Math.max(peaks[name] ?? 0, value)
        const ratio = value / table[name][tier]
        const stretch = SQUARE_LAW.test(name) ? Math.sqrt(ratio) : ratio
        if (stretch > worst) {
          worst = stretch
          limitedBy = name
        }
      }
    }
    const next = Math.max(minimum, (frames / SAMPLE_HZ) * worst)
    const settled = Math.abs(next - seconds) <= 0.01 * seconds
    seconds = next
    if (settled) break
  }
  const check = auditMotionEnvelope(figures, (f) => evalPhase(Math.min(1, Math.max(0, f / Math.max(8, Math.ceil(seconds * SAMPLE_HZ)))), seconds), -4, Math.ceil(seconds * SAMPLE_HZ) + 4, { tier, limits })
  return {
    seconds,
    frames: framesForDuration(seconds, fps),
    limitedBy: seconds > minimum ? limitedBy : 'minimum',
    peaks,
    jumps: check.violations.filter((v) => v.channel?.endsWith('Jump')),
  }
}
