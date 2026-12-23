/**
 * NEngine Gait Posture Audit (Pure CPU)
 *
 * Judges level walking from the solved rig: knee flexion by gait phase, pelvis height and vertical
 * excursion, trunk lean, heel rise, toe-off timing, sole height and slip. A walk can satisfy every
 * speed limit of `auditMotionEnvelope` and still look like a crouch; this gate catches that.
 *
 * Contact comes from the height of the heel, ball and toe-tip landmarks, not from pose flags. Gait
 * phases run from one contact of a foot to its next. Only strides near cruising speed are judged.
 */

import { THREE } from '../core/three.js'
import { withChecked } from './proof.js'

const DEG = Math.PI / 180

const range = (min, max, unit, basis) => Object.freeze({ min, max, unit, basis })
const PERRY = 'Perry & Burnfield (2010), Gait Analysis: Normal and Pathological Function'

/**
 * Accepted ranges. Reference knee values are 5, 20, 5, 40 and 60 deg; the ranges add about two
 * standard deviations of normal variation and the 7 deg extension limit of the rig.
 */
export const GAIT_LIMITS = Object.freeze({
  kneeContact: range(0, 20, 'deg', `${PERRY}: 5 deg at initial contact`),
  kneeLoading: range(9, 30, 'deg', `${PERRY}: peak near 20 deg in loading response`),
  kneeTerminal: range(0, 17, 'deg', `${PERRY}: 5 deg in terminal stance`),
  kneeToeOff: range(20, 50, 'deg', `${PERRY}: 40 deg at the end of pre-swing`),
  kneeSwing: range(50, 75, 'deg', `${PERRY}: 60 deg in initial swing`),
  heelOff: range(25, 56, '% cycle', `${PERRY}: terminal stance, 31 to 50%`),
  toeOff: range(54, 68, '% cycle', `${PERRY}: 62%`),
  pelvisHeight: range(0.96, 1.01, 'of standing', 'hip height over the standing hip height'),
  pelvisExcursion: range(0.6, 1.45, 'of expected', 'Orendurff et al. (2004), The effect of walking speed on center of mass displacement'),
  trunkLean: range(0, 10, 'deg forward', `${PERRY}: erect trunk`),
  slip: range(0, 2, 'mm per frame', 'planted landmarks stay fixed'),
  soleDepth: range(0, 2, 'mm', 'shoe below the ground'),
})

/** Expected vertical pelvis excursion (m) at a speed (m/s) for a figure scale (1 = 1.77 m). */
export const expectedExcursion = (speed, scale = 1) =>
  scale * (0.0274 + 0.0232 * (Math.min(1.8, Math.max(0.5, speed / Math.sqrt(scale))) - 0.7))

const _a = new THREE.Vector3()
const _b = new THREE.Vector3()
const _c = new THREE.Vector3()
const TOUCH = 0.003

/** Rig landmarks of one shoe: heel, ball and toe tip on the sole, in world space. */
function readShoe(figure, i, out) {
  const leg = figure.legs[i]
  const ankle = figure.dims.ankle / figure.dims.scale
  out[0].set(0, -ankle, -0.055).applyMatrix4(leg.end.matrixWorld)
  out[1].set(0, -ankle, 0.118).applyMatrix4(leg.end.matrixWorld)
  out[2].set(0, 0, 0.073).applyMatrix4(leg.toePivot.matrixWorld)
  return out
}

function kneeFlexion(leg) {
  leg.start.getWorldPosition(_a)
  leg.joint.getWorldPosition(_b)
  leg.end.getWorldPosition(_c)
  return _b.clone().sub(_a).angleTo(_c.sub(_b)) / DEG
}

const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length

/**
 * Audits level walking over frames `[start, end]`. `evalFrame(frame)` returns the figure pose or
 * applies it. Returns `{ ok, violations, metrics, strides }`; `metrics` holds the mean per channel
 * over all judged strides and `measured` in a violation the worst value.
 */
export function auditGaitPosture(figure, evalFrame, start, end, { fps = 60, limits = GAIT_LIMITS } = {}) {
  if (!(end > start) || !(fps > 0)) throw new RangeError('Expected end > start and a positive frame rate')
  const step = fps / 120
  const rows = []
  const violations = []
  const report = (code, channel, measured, frame, foot, suggestedFix) => {
    const row = limits[channel]
    violations.push({ code, channel, figure: figure.name || 'figure', foot, frame, measured, min: row?.min ?? null, max: row?.max ?? null, unit: row?.unit ?? '', suggestedFix })
  }
  const marks = [0, 1].map(() => [0, 1, 2].map(() => new THREE.Vector3()))
  const count = Math.floor((end - start) / step + 1e-9)
  for (let k = 0; k <= count; k++) {
    const frame = start + k * step
    const result = evalFrame(frame)
    const pose = result?.pose ?? result
    if (pose?.root && pose?.hands) figure.applyPose(pose)
    figure.root.updateWorldMatrix(true, true)
    const live = figure.pose?.root || pose.root
    const ground = figure.root.getWorldPosition(_a).y
    const hips = figure.hips.getWorldPosition(new THREE.Vector3())
    const shoulders = _b.set(0, 0, 0)
    for (const arm of figure.arms) shoulders.add(arm.start.getWorldPosition(_c).clone().multiplyScalar(0.5))
    const yaw = live.yaw || 0
    const lean = Math.atan2((shoulders.x - hips.x) * Math.sin(yaw) + (shoulders.z - hips.z) * Math.cos(yaw), shoulders.y - hips.y) / DEG
    const feet = [0, 1].map((i) => {
      const points = readShoe(figure, i, marks[i]).map((p) => [p.x, p.y - ground, p.z])
      return { points, on: points.map((p) => p[1] < TOUCH), knee: kneeFlexion(figure.legs[i]) }
    })
    rows.push({ frame, x: hips.x, y: hips.y - ground, z: hips.z, lean, feet })
  }

  const speeds = rows.map((r, k) => {
    const p = rows[Math.max(0, k - 6)]
    const q = rows[Math.min(rows.length - 1, k + 6)]
    return (Math.hypot(q.x - p.x, q.z - p.z) * fps) / Math.max(1e-9, q.frame - p.frame)
  })
  const cruise = Math.max(...speeds)
  const depth = { value: 0, frame: null, foot: null }
  const slip = { value: 0, frame: null, foot: null }
  rows.forEach((r, k) => r.feet.forEach((foot, i) => {
    for (let m = 0; m < 3; m++) {
      const low = -foot.points[m][1] * 1e3
      if (low > depth.value) Object.assign(depth, { value: low, frame: r.frame, foot: i })
      // A landmark counts as planted once it has stayed down for 1/30 s on either side of the frame.
      const held = [-4, -3, -2, -1, 0, 1, 2].every((j) => rows[k + j]?.feet[i].on[m])
      if (!held) continue
      const last = rows[k - 2].feet[i]
      const slid = Math.hypot(foot.points[m][0] - last.points[m][0], foot.points[m][2] - last.points[m][2]) * 1e3
      if (slid > slip.value) Object.assign(slip, { value: slid, frame: r.frame, foot: i })
    }
  }))

  const strides = []
  for (let i = 0; i < 2; i++) {
    const touches = []
    for (let k = 1; k < rows.length; k++) {
      if (rows[k].feet[i].on.some(Boolean) && !rows[k - 1].feet[i].on.some(Boolean)) touches.push(k)
    }
    for (let q = 0; q + 1 < touches.length; q++) {
      const a = touches[q]
      const b = touches[q + 1]
      const n = b - a
      if (n < 24 || Math.min(...speeds.slice(a, b)) < 0.8 * cruise) continue
      const part = (u, v) => rows.slice(a + Math.round(u * n), a + Math.round(v * n) + 1)
      const knees = (u, v) => part(u, v).map((r) => r.feet[i].knee)
      let off = a
      while (off < b && rows[off + 1].feet[i].on.some(Boolean)) off++
      let heel = null
      for (let k = a + Math.round(0.15 * n); k <= off; k++) {
        if (rows[k].feet[i].points[0][1] > 0.01) {
          heel = k
          break
        }
      }
      const speed = mean(speeds.slice(a, b))
      const heights = rows.slice(a, b).map((r) => r.y)
      const leans = rows.slice(a, b).map((r) => r.lean)
      strides.push({
        foot: i,
        frame: rows[a].frame,
        speed,
        values: {
          kneeContact: rows[a].feet[i].knee,
          kneeLoading: Math.max(...knees(0.03, 0.22)),
          kneeTerminal: Math.min(...knees(0.25, 0.5)),
          kneeToeOff: rows[off].feet[i].knee,
          kneeSwing: Math.max(...knees(0.62, 0.95)),
          heelOff: heel == null ? null : (100 * (heel - a)) / n,
          toeOff: (100 * (off - a)) / n,
          pelvisHeight: mean(heights) / figure.dims.hipStand,
          pelvisExcursion: (Math.max(...heights) - Math.min(...heights)) / expectedExcursion(speed, figure.dims.scale),
          trunkLean: Math.min(...leans) < limits.trunkLean.min ? Math.min(...leans) : Math.max(...leans),
        },
      })
    }
  }

  const FIX = {
    kneeContact: 'Place the foothold where the nearly straight leg lands',
    kneeLoading: 'Keep the pelvis on its own path; the knee yields about 20 deg after contact',
    kneeTerminal: 'Raise the trailing heel instead of lowering the pelvis',
    kneeToeOff: 'Time the heel rise so the knee unlocks before lift-off',
    kneeSwing: 'Flex the swing knee to about 60 deg',
    heelOff: 'Roll the trailing foot over the ball in terminal stance',
    toeOff: 'Keep stance near 62% of the cycle',
    pelvisHeight: 'Carry the pelvis at standing height',
    pelvisExcursion: 'Let the pelvis rise over mid-stance and fall in double support',
    trunkLean: 'Keep the trunk upright with a slight forward lean',
  }
  const metrics = {}
  if (!strides.length) {
    violations.push({ code: 'ZERO_GAIT_COVERAGE', channel: null, figure: figure.name || 'figure', foot: null, frame: null, measured: 0, min: 1, max: null, unit: 'strides', suggestedFix: 'Audit at least one full stride at cruising speed' })
  }
  for (const channel of Object.keys(FIX)) {
    const row = limits[channel]
    let worst = null
    const values = []
    for (const stride of strides) {
      const value = stride.values[channel]
      if (value == null) {
        worst = { excess: Infinity, value: null, stride }
        continue
      }
      values.push(value)
      const excess = Math.max(row.min - value, value - row.max)
      if (excess > 0 && (!worst || excess > worst.excess)) worst = { excess, value, stride }
    }
    metrics[channel] = values.length ? mean(values) : null
    if (worst) {
      const code = worst.value == null ? 'NO_HEEL_RISE' : `GAIT_${channel.replace(/[A-Z]/g, (c) => `_${c}`).toUpperCase()}`
      report(code, channel, worst.value, worst.stride.frame, worst.stride.foot, FIX[channel])
    }
  }
  metrics.speed = strides.length ? mean(strides.map((s) => s.speed)) : null
  metrics.slip = slip.value
  metrics.soleDepth = depth.value
  if (slip.value > limits.slip.max) report('GAIT_SLIP', 'slip', slip.value, slip.frame, slip.foot, 'Pin the landmark that touches the ground')
  if (depth.value > limits.soleDepth.max) report('GAIT_SOLE_DEPTH', 'soleDepth', depth.value, depth.frame, depth.foot, 'Raise the shoe or its pivot above the ground')
  return withChecked({ ok: violations.length === 0, violations, metrics, strides }, { strides: strides.length }, { name: 'auditGaitPosture' })
}
