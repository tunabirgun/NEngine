/**
 * NEngine Physical Plausibility Gates
 *
 * Six CPU audits over tagged objects that carry a measured body (`mass`, `body`, `variant` in
 * `tagProp` / `tagFurniture`) or contract anchors (`tagAnchors`):
 *
 *   auditDimensionPlausibility  DIMENSION_IMPLAUSIBLE  size against the variant row and its family
 *   auditMassPlausibility       MASS_IMPLAUSIBLE       mass and bulk density against the same row
 *   auditTippingStability       TIP_UNSTABLE           static angle, seat loads, vessel fill
 *   auditCenterOfMassContract   COM_CONTRACT           finite, inside the object, one convention
 *   auditPendulumRate           PENDULUM_RATE          suspension data and observed swing
 *   auditAnchorContract         ANCHOR_CONTRACT        required frames, axes, reach of the surface
 *
 * Sizes are judged at world scale. Violations carry `subcode`, `ids`, `measured`, `required`
 * and a `suggestedFix`. Objects without a variant row are counted, not guessed at; pass
 * `requireVariant: true` to demand one. Metres, kilograms and radians.
 */

import { THREE } from '../core/three.js'
import { anchorAxis, anchorPoint, eachAnchor, frameErrors } from '../library/anchors.js'
import {
  SUSPENSION_DAMPING,
  compoundPendulum,
  composeBody,
  familyBand,
  inBand,
  liquidPart,
  loadedTip,
  pendulumPeriod,
  requiredAnchors,
  seatLoadCases,
  tipAngle,
} from '../library/physical.js'
import { isMatrixUpright } from './edge_limits.js'
import { convexHull2D } from './geometry.js'
import { localComOf, localTriangles } from './spatial_tags.js'

export const PHYSICAL_VIOLATION_CODES = Object.freeze({
  dimension: 'DIMENSION_IMPLAUSIBLE',
  mass: 'MASS_IMPLAUSIBLE',
  tipping: 'TIP_UNSTABLE',
  com: 'COM_CONTRACT',
  pendulum: 'PENDULUM_RATE',
  anchors: 'ANCHOR_CONTRACT',
})

const DEG = Math.PI / 180

export const PHYSICAL_LIMITS = Object.freeze({
  dimensionTolerance: 0.15, // share of the row's size, when the row gives no range
  sizeSlack: 0.002, // m
  massAgreement: 0.02, // tag mass against measured body
  minTipAngle: 10 * DEG, // rows for slender objects lower it through `tipMin`
  comSlack: 0.001, // m outside the bounds
  comAgreement: 0.005, // m between a declared centre and the measured one
  periodTolerance: 0.03, // share of the expected period
  growthTolerance: 0.02, // peak against the previous peak on the same side
  zetaHung: 0.04, // largest damping ratio of a free-hanging fixture
  gripSlack: 0.005, // m beyond the frame's own radius
  restSlack: 0.006, // m off the support surface
  seatSlack: 0.005, // m
  handleHeight: Object.freeze([0.865, 1.22]), // ADA Standards (2010), section 404.2.7
  historicBefore: 1900, // rows that begin earlier keep their period's handle height
})

const round = (v, n = 4) => {
  const k = 10 ** n
  return Math.round(v * k) / k
}

const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now())

function makeReport() {
  const started = now()
  const violations = []
  return {
    add(code, data) {
      violations.push({ code, severity: 'hard', ...data })
    },
    finish(stats) {
      const counts = {}
      for (const v of violations) counts[v.code] = (counts[v.code] || 0) + 1
      return { ok: violations.length === 0, violations, counts, stats: { ...stats, ms: round(now() - started, 2) } }
    },
  }
}

const _scale = new THREE.Vector3()

// Every visible object that carries a measured body or contract anchors.
function collectBodies(root) {
  root.updateMatrixWorld(true)
  const out = []
  root.traverseVisible((obj) => {
    const nx = obj.userData.nx
    if (!nx || (!nx.physics && !nx.anchors)) return
    const tag = nx.prop || nx.furniture || null
    obj.getWorldScale(_scale)
    out.push({
      obj,
      id: tag?.id || obj.name || obj.uuid,
      prop: nx.prop || null,
      furniture: nx.furniture || null,
      tag,
      physics: nx.physics || null,
      variant: nx.physics?.variant || null,
      scale: [_scale.x, _scale.y, _scale.z],
    })
  })
  return out
}

function requireRow(report, code, e, opts) {
  if (e.variant) return true
  if (opts.requireVariant) {
    report.add(code, {
      subcode: 'NO_VARIANT',
      ids: [e.id],
      measured: null,
      required: 'variant row',
      message: `${e.id} has no variant row to check against`,
      suggestedFix: { action: 'add_variant', id: e.id },
    })
  }
  return false
}

function worldSize(e) {
  const b = e.physics?.bounds
  if (!b) return null
  return {
    w: (b.max[0] - b.min[0]) * e.scale[0],
    d: (b.max[2] - b.min[2]) * e.scale[2],
    h: (b.max[1] - b.min[1]) * e.scale[1],
  }
}

const AXIS_NAMES = { w: 'WIDTH', d: 'DEPTH', h: 'HEIGHT' }

/** Size of every measured object against its variant row's range and its family's band. */
export function auditDimensionPlausibility(root, opts = {}) {
  const L = { ...PHYSICAL_LIMITS, ...opts }
  const code = PHYSICAL_VIOLATION_CODES.dimension
  const report = makeReport()
  let checked = 0
  let unregistered = 0
  for (const e of collectBodies(root)) {
    if (!e.physics) continue
    if (!requireRow(report, code, e, opts)) { unregistered++; continue }
    const size = worldSize(e)
    if (!size) continue
    checked++
    const { dims, family, form } = e.variant
    const bands = familyBand(family, form ?? null)
    for (const k of ['w', 'd', 'h']) {
      const row = dims.range?.[k] || [dims[k] * (1 - L.dimensionTolerance), dims[k] * (1 + L.dimensionTolerance)]
      const lo = Math.max(row[0], bands[k][0])
      const hi = Math.min(row[1], bands[k][1])
      if (size[k] >= lo - L.sizeSlack && size[k] <= hi + L.sizeSlack) continue
      const target = Math.min(hi, Math.max(lo, size[k]))
      report.add(code, {
        subcode: AXIS_NAMES[k],
        ids: [e.id],
        measured: round(size[k]),
        required: [round(lo), round(hi)],
        message: `${e.id} is ${round(size[k], 3)} m in ${AXIS_NAMES[k].toLowerCase()}; ${e.variant.id} allows ${round(lo, 3)} to ${round(hi, 3)} m`,
        suggestedFix: { action: 'resize', id: e.id, axis: k, to: round(target), factor: round(target / size[k]) },
      })
    }
    const seatY = e.furniture?.seatY
    if (seatY != null) {
      const height = seatY * e.scale[1]
      const stretch = dims.range?.h ? dims.range.h.map((v) => v / dims.h) : [1 - L.dimensionTolerance, 1 + L.dimensionTolerance]
      const own = e.variant.seatY != null ? stretch.map((v) => v * e.variant.seatY) : [0, Infinity]
      const lo = Math.max(own[0], bands.seatY?.[0] ?? 0)
      const hi = Math.min(own[1], bands.seatY?.[1] ?? Infinity)
      if (height < lo - L.sizeSlack || height > hi + L.sizeSlack) {
        report.add(code, {
          subcode: 'SEAT_HEIGHT',
          ids: [e.id],
          measured: round(height),
          required: [round(lo), round(hi)],
          message: `${e.id} seats a person at ${round(height, 3)} m; ${e.variant.id} allows ${round(lo, 3)} to ${round(hi, 3)} m`,
          suggestedFix: { action: 'set_seat_height', id: e.id, to: round(Math.min(hi, Math.max(lo, height))) },
        })
      }
    }
  }
  return report.finish({ checked, unregistered })
}

/** Mass of every measured object against its row, scaled to the object's own size. */
export function auditMassPlausibility(root, opts = {}) {
  const L = { ...PHYSICAL_LIMITS, ...opts }
  const code = PHYSICAL_VIOLATION_CODES.mass
  const report = makeReport()
  let checked = 0
  let unregistered = 0
  for (const e of collectBodies(root)) {
    if (!e.physics) continue
    const declared = e.tag?.mass
    if (declared != null && Math.abs(declared - e.physics.mass) > L.massAgreement * e.physics.mass) {
      report.add(code, {
        subcode: 'MASS_MISMATCH',
        ids: [e.id],
        measured: round(declared, 5),
        required: round(e.physics.mass, 5),
        message: `${e.id} declares ${round(declared, 3)} kg but its parts weigh ${round(e.physics.mass, 3)} kg`,
        suggestedFix: { action: 'set_mass', id: e.id, mass: round(e.physics.mass, 5) },
      })
    }
    if (!requireRow(report, code, e, opts)) { unregistered++; continue }
    const size = worldSize(e)
    if (!size) continue
    checked++
    const { dims, mass, family, form } = e.variant
    const bands = familyBand(family, form ?? null)
    const measured = e.physics.mass * e.scale[0] * e.scale[1] * e.scale[2]
    // Solids gain mass with volume, thin-walled objects with area, so the range spans both laws.
    const grown = (size.w * size.d * size.h) / (dims.w * dims.d * dims.h)
    const area = grown ** (2 / 3)
    const range = [mass.lo * Math.min(grown, area), mass.hi * Math.max(grown, area)]
    const target = Math.min(range[1], Math.max(range[0], measured))
    if (target !== measured) {
      report.add(code, {
        subcode: 'MASS_RANGE',
        ids: [e.id],
        measured: round(measured, 5),
        required: [round(range[0], 5), round(range[1], 5)],
        message: `${e.id} weighs ${round(measured, 3)} kg; ${e.variant.id} at this size weighs ${round(range[0], 3)} to ${round(range[1], 3)} kg`,
        suggestedFix: { action: 'set_density', id: e.id, factor: round(target / measured) },
      })
    }
    const bulk = measured / (size.w * size.d * size.h)
    if (!inBand(bulk, bands.bulk, 0.5)) {
      const to = Math.min(bands.bulk[1], Math.max(bands.bulk[0], bulk))
      report.add(code, {
        subcode: 'BULK_DENSITY',
        ids: [e.id],
        measured: round(bulk, 2),
        required: bands.bulk.slice(),
        message: `${e.id} averages ${round(bulk, 1)} kg/m^3 over its bounding box, outside the ${family} band`,
        suggestedFix: { action: 'set_density', id: e.id, factor: round(to / bulk) },
      })
    }
  }
  return report.finish({ checked, unregistered })
}

const _inverse = new THREE.Matrix4()
const _point = new THREE.Vector3()
const _axis = new THREE.Vector3()

// Origin of a frame in the owner's local space.
function localPoint(e, frame) {
  _inverse.copy(e.obj.matrixWorld).invert()
  return anchorPoint(frame, _point).applyMatrix4(_inverse).toArray()
}

// Liquid column of a vessel frame at a given fill, in the owner's local space.
function liquidIn(e, frame, fill, density) {
  const profile = frame.profile || [[frame.radius * 0.85, -frame.depth], [frame.radius, 0]]
  const { body } = liquidPart(profile, fill, density)
  if (!body) return null
  const at = localPoint(e, frame)
  return { ...body, com: [body.com[0] + at[0], body.com[1] + at[1], body.com[2] + at[2]] }
}

// Built into the fabric of a building, so nothing about them is free to overturn.
const FIXED_FAMILIES = Object.freeze(['door', 'window'])

// A wall behind an object stops it falling backwards (local -Z), as a far support edge would.
function braced(hull) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity
  for (const [x, z] of hull) {
    if (x < minX) minX = x
    if (x > maxX) maxX = x
    if (z < minZ) minZ = z
  }
  return convexHull2D([...hull, [minX, minZ - 10], [maxX, minZ - 10]])
}

/**
 * Overturning of free-standing objects: the static tip angle, the seating load table for seats
 * and the angle of vessels at every `fills` level. Held, mounted, hung, laid-down and built-in
 * objects are skipped, since something else carries them; wall-backed furniture cannot fall
 * toward its wall.
 */
export function auditTippingStability(root, opts = {}) {
  const L = { ...PHYSICAL_LIMITS, ...opts }
  const fills = opts.fills || [0, 0.5, 1]
  const code = PHYSICAL_VIOLATION_CODES.tipping
  const report = makeReport()
  const angles = {}
  let checked = 0
  let skipped = 0
  for (const e of collectBodies(root)) {
    const body = e.physics
    if (!body) continue
    let hull = e.prop?.localBaseHull || body.support
    if (hull && e.furniture?.wallBacked) hull = braced(hull)
    const carried = e.prop ? e.prop.held || e.prop.mounted : e.furniture ? !e.furniture.grounded : true
    const fixed = FIXED_FAMILIES.includes(e.variant?.family)
    const hung = e.obj.userData.nx.anchors?.suspension && !e.obj.userData.nx.anchors.grips
    if (carried || fixed || hung || !hull || !isMatrixUpright(e.obj.matrixWorld.elements)) { skipped++; continue }
    checked++
    const floorY = e.prop ? e.prop.localMinY : body.bounds?.min[1] ?? 0
    const need = opts.minTipAngle ?? e.variant?.tipMin ?? L.minTipAngle

    const judge = (subcode, tip, extra) => {
      if (tip.angle >= need) return
      const widen = Math.max(0, Math.tan(need) * tip.height - tip.inset)
      report.add(code, {
        subcode,
        ids: [e.id],
        measured: round(tip.angle / DEG, 2),
        required: round(need / DEG, 2),
        direction: tip.direction.map((v) => round(v)),
        ...extra,
        message: `${e.id} tips at ${round(tip.angle / DEG, 1)} degrees${extra ? ` when ${round(extra.fill * 100, 0)}% full` : ''}; at least ${round(need / DEG, 1)} is required`,
        suggestedFix: { action: 'widen_base', id: e.id, by: round(widen), direction: tip.direction.map((v) => round(v)), lowerCom: round(Math.max(0, tip.height - tip.inset / Math.tan(need))) },
      })
    }

    const standing = tipAngle(body, hull, floorY)
    angles[e.id] = round(standing.angle / DEG, 2)
    judge('STATIC_ANGLE', standing, null)

    const anchors = e.obj.userData.nx.anchors
    if (anchors?.vessel) {
      for (const fill of fills) {
        const liquid = fill > 0 ? liquidIn(e, anchors.vessel, fill, opts.liquidDensity) : null
        if (liquid) judge('VESSEL_FILL', tipAngle(composeBody([body, liquid]), hull, floorY), { fill })
      }
    }
    if (anchors?.seat && !anchors.seat.legless) {
      const seat = anchors.seat
      const at = localPoint(e, seat)
      const cases = seatLoadCases({
        seatY: seat.height, seatWidth: seat.width, seatFrontZ: at[2] + seat.depth / 2, backY: seat.backHeight, loadZ: at[2],
      })
      for (const c of cases) {
        const tip = loadedTip(body, hull, c.loads, floorY)
        if (tip.stable) continue
        report.add(code, {
          subcode: 'SEAT_LOAD',
          ids: [e.id],
          loadCase: c.name,
          measured: round(tip.overturning, 2),
          required: round(tip.restoring, 2),
          direction: tip.direction.map((v) => round(v)),
          message: `${e.id} overturns under the ${c.name} seat load: ${round(tip.overturning, 1)} N m against ${round(tip.restoring, 1)} N m`,
          suggestedFix: { action: 'widen_base', id: e.id, by: round(-tip.margin / 600), direction: tip.direction.map((v) => round(v)) },
        })
      }
    }
  }
  return report.finish({ checked, skipped, angles })
}

const threeFinite = (v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite)

/**
 * One centre-of-mass convention: three finite local metres inside the object, a valid inertia
 * tensor, and any declared `com` (two or three parts) agreeing with the measured body.
 */
export function auditCenterOfMassContract(root, opts = {}) {
  const L = { ...PHYSICAL_LIMITS, ...opts }
  const code = PHYSICAL_VIOLATION_CODES.com
  const report = makeReport()
  let checked = 0
  for (const e of collectBodies(root)) {
    const body = e.physics
    if (!body) continue
    checked++
    const fail = (subcode, measured, required, message, suggestedFix) =>
      report.add(code, { subcode, ids: [e.id], measured, required, message: `${e.id} ${message}`, suggestedFix: { id: e.id, ...suggestedFix } })

    if (!threeFinite(body.com)) {
      fail('SHAPE', body.com ?? null, '[x, y, z] finite metres', 'has no three-part centre of mass', { action: 'measure_body' })
      continue
    }
    if (body.bounds) {
      const { min, max } = body.bounds
      const nearest = body.com.map((v, k) => Math.min(max[k], Math.max(min[k], v)))
      const out = Math.hypot(...nearest.map((v, k) => v - body.com[k]))
      if (out > L.comSlack) {
        fail('OUTSIDE_BOUNDS', body.com.map((v) => round(v)), { min: min.map((v) => round(v)), max: max.map((v) => round(v)) },
          `has its centre of mass ${round(out, 3)} m outside its own bounds`, { action: 'set_com', com: nearest.map((v) => round(v)) })
      }
    }
    const I = body.inertia
    const sum = I[0] + I[1] + I[2]
    const slack = 1e-9 * Math.abs(sum) + 1e-15
    const valid = Array.isArray(I) && I.length === 6 && I.every(Number.isFinite) && I[0] > 0 && I[1] > 0 && I[2] > 0 &&
      I[0] + I[1] >= I[2] - slack && I[1] + I[2] >= I[0] - slack && I[2] + I[0] >= I[1] - slack
    if (!valid) fail('INERTIA', I, 'positive moments that satisfy the triangle inequality', 'has an impossible inertia tensor', { action: 'measure_body' })

    const declared = e.tag?.com
    if (declared != null) {
      if (!Array.isArray(declared) || (declared.length !== 2 && declared.length !== 3) || !declared.every(Number.isFinite)) {
        fail('SHAPE', declared, '[x, z] or [x, y, z]', 'declares a malformed centre of mass', { action: 'set_com', com: body.com.map((v) => round(v)) })
      } else {
        const c = e.prop ? localComOf(e.prop) : declared.length === 3 ? declared : [declared[0], body.com[1], declared[1]]
        const off = declared.length === 3
          ? Math.hypot(c[0] - body.com[0], c[1] - body.com[1], c[2] - body.com[2])
          : Math.hypot(c[0] - body.com[0], c[2] - body.com[2])
        if (off > L.comAgreement) {
          fail('MISMATCH', declared.map((v) => round(v)), body.com.map((v) => round(v)),
            `declares a centre of mass ${round(off, 3)} m from the measured one`, { action: 'set_com', com: body.com.map((v) => round(v)) })
        }
      }
    }
  }
  return report.finish({ checked })
}

/**
 * Period, peaks and damping of a sampled swing (radians at even steps of `dt` seconds). The
 * period comes from interpolated zero crossings of the signal about `centre`; `null` when fewer
 * than two full half-swings are present.
 */
export function measureSwing(samples, dt, centre = 0) {
  const crossings = []
  const peaks = []
  let peak = 0
  for (let i = 0; i < samples.length; i++) {
    const a = samples[i] - centre
    if (i > 0) {
      const b = samples[i - 1] - centre
      if (a === 0 ? b !== 0 : a * b < 0) {
        crossings.push((i - 1 + b / (b - a)) * dt)
        peaks.push(peak)
        peak = 0
      }
    }
    if (Math.abs(a) > Math.abs(peak)) peak = a
  }
  const amplitude = Math.max(0, ...peaks.map(Math.abs), Math.abs(peak))
  if (crossings.length < 3) return { period: null, amplitude, peaks, zeta: null }
  const period = (2 * (crossings[crossings.length - 1] - crossings[0])) / (crossings.length - 1)
  // The first stretch may start mid-swing, so whole peaks begin after the first crossing.
  const whole = peaks.slice(1).map(Math.abs)
  let zeta = null
  if (whole.length >= 2 && whole[whole.length - 1] > 0) {
    const delta = Math.log(whole[0] / whole[whole.length - 1]) / (whole.length - 1)
    zeta = delta / Math.hypot(Math.PI, delta)
  }
  return { period, amplitude, peaks: whole, zeta }
}

/**
 * Suspended objects. Without motion it checks that each `suspension` frame agrees with the
 * measured body. With `motions` (`{ [id]: (t) => angle }`) or `update(t)`, a pure function that
 * poses the scene at time `t`, it samples the swing and checks its period against gravity, that
 * it never grows, and that it decays no faster than the frame's damping allows.
 */
export function auditPendulumRate(root, opts = {}) {
  const L = { ...PHYSICAL_LIMITS, ...opts }
  const code = PHYSICAL_VIOLATION_CODES.pendulum
  const report = makeReport()
  const { motions = null, update = null, dt = 1 / 60 } = opts
  if (update) update(0)
  const hung = collectBodies(root).filter((e) => e.obj.userData.nx.anchors?.suspension)
  const periods = {}
  const swings = new Map()

  for (const e of hung) {
    const s = e.obj.userData.nx.anchors.suspension
    const fail = (subcode, measured, required, message, suggestedFix) =>
      report.add(code, { subcode, ids: [e.id], measured, required, message: `${e.id} ${message}`, suggestedFix: { id: e.id, ...suggestedFix } })
    let expected = s.equivalentLength ?? s.length
    if (e.physics) {
      // The measured body is exact when the object hangs rigid from the pivot.
      const pivot = localPoint(e, s)
      const real = compoundPendulum(e.physics, pivot, [1, 0, 0])
      if (Math.abs(s.length - real.length) > Math.max(L.sizeSlack, L.periodTolerance * real.length) && s.rigid) {
        fail('LENGTH', round(s.length), round(real.length), `hangs its centre of mass ${round(real.length, 3)} m below the pivot, not ${round(s.length, 3)} m`,
          { action: 'set_suspension', length: round(real.length), equivalentLength: round(real.equivalentLength) })
      }
      if (s.rigid) {
        // Period follows the square root of length, so the length may differ twice as much.
        if (Math.abs(expected / real.equivalentLength - 1) > 2 * L.periodTolerance) {
          fail('EQUIVALENT_LENGTH', round(expected), round(real.equivalentLength), 'declares a pendulum length its body does not have',
            { action: 'set_suspension', length: round(real.length), equivalentLength: round(real.equivalentLength) })
        }
        expected = real.equivalentLength
      }
    }
    const carried = Boolean(e.obj.userData.nx.anchors.grips)
    const zetaMax = carried ? SUSPENSION_DAMPING.hand.hi : L.zetaHung
    if (s.zeta > zetaMax) {
      fail('DAMPING', round(s.zeta), [0, zetaMax], `loses its swing far too fast for a ${carried ? 'carried' : 'hung'} object`, { action: 'set_damping', zeta: carried ? SUSPENSION_DAMPING.hand.value : SUSPENSION_DAMPING.metal.value })
    }
    periods[e.id] = round(pendulumPeriod(expected), 4)
    swings.set(e, { expected, zetaMax, samples: null, fail })
  }

  if (motions || update) {
    const longest = Math.max(0, ...Object.values(periods))
    const steps = Math.max(2, Math.ceil((opts.duration ?? 6 * longest) / dt))
    const leans = new Map(hung.map((e) => [e, []]))
    for (let i = 0; i <= steps; i++) {
      if (update) { update(i * dt); root.updateMatrixWorld(true) }
      for (const e of hung) {
        const own = motions?.[e.id]
        if (own) leans.get(e).push([own(i * dt), 0])
        else if (update) {
          anchorAxis(e.obj.userData.nx.anchors.suspension, 'y', _axis)
          const flat = Math.hypot(_axis.x, _axis.z)
          const k = flat > 1e-12 ? Math.atan2(flat, _axis.y) / flat : 0
          leans.get(e).push([_axis.x * k, _axis.z * k])
        }
      }
    }
    for (const e of hung) {
      const lean = leans.get(e)
      if (!lean.length) continue
      const { expected, zetaMax, fail } = swings.get(e)
      // Project onto the direction of the widest lean, the plane of the swing.
      let far = [0, 0]
      for (const p of lean) if (Math.hypot(...p) > Math.hypot(...far)) far = p
      const n = Math.hypot(...far)
      if (n < 1e-5) continue
      const swing = measureSwing(lean.map((p) => (p[0] * far[0] + p[1] * far[1]) / n), dt)
      if (swing.period === null) {
        fail('NO_SWING', null, round(pendulumPeriod(expected)), 'leans but never swings back through rest', { action: 'set_period', period: round(pendulumPeriod(expected)) })
        continue
      }
      // Finite amplitude lengthens the period: 1 + a^2 / 16 with a the mean peak.
      const mean = swing.peaks.reduce((a, b) => a + b, 0) / Math.max(1, swing.peaks.length)
      const wanted = pendulumPeriod(expected) * (1 + (mean * mean) / 16)
      if (Math.abs(swing.period / wanted - 1) > L.periodTolerance) {
        fail('PERIOD', round(swing.period), round(wanted), `swings every ${round(swing.period, 2)} s; gravity gives ${round(wanted, 2)} s`, { action: 'set_period', period: round(wanted) })
      }
      for (let i = 1; i < swing.peaks.length; i++) {
        if (swing.peaks[i] > swing.peaks[i - 1] * (1 + L.growthTolerance)) {
          fail('GROWTH', round(swing.peaks[i]), round(swing.peaks[i - 1]), 'swings wider on its own', { action: 'set_damping', zeta: SUSPENSION_DAMPING.metal.value })
          break
        }
      }
      if (swing.zeta !== null && swing.zeta > zetaMax * 1.1) {
        fail('DECAY', round(swing.zeta), [0, zetaMax], 'comes to rest far too soon', { action: 'set_damping', zeta: SUSPENSION_DAMPING.metal.value })
      }
    }
  }
  return report.finish({ checked: hung.length, sampled: motions || update ? hung.length : 0, periods })
}

const _triangle = new THREE.Triangle()
const _closest = new THREE.Vector3()

// Distance from a local point to the object's surface, in world metres.
function surfaceDistance(e, tris, point) {
  let best = Infinity
  _point.fromArray(point)
  for (let i = 0; i + 8 < tris.length; i += 9) {
    _triangle.a.fromArray(tris, i)
    _triangle.b.fromArray(tris, i + 3)
    _triangle.c.fromArray(tris, i + 6)
    _triangle.closestPointToPoint(_point, _closest)
    const d = _closest.distanceToSquared(_point)
    if (d < best) best = d
  }
  return Math.sqrt(best) * Math.max(...e.scale)
}

// Furniture whose meshes static batching merged with those of other objects.
function mergedOwners(root) {
  const owners = new Set()
  root.traverse((o) => {
    if (o.userData.nxSourceOwners && !o.userData.nxSingleOwner) for (const owner of o.userData.nxSourceOwners) owners.add(owner)
  })
  return owners
}

/**
 * Contract anchors: the frames an object owes for its family, valid axes and fields, nodes that
 * still belong to the object, grips and rests on the real surface, seat height, and door
 * handles within reach. Run it before static batching: furniture that shares merged buffers has
 * no surface of its own left, and its grips and rests are only counted in `stats.unmeasured`.
 */
export function auditAnchorContract(root, opts = {}) {
  const L = { ...PHYSICAL_LIMITS, ...opts }
  const code = PHYSICAL_VIOLATION_CODES.anchors
  const report = makeReport()
  const merged = mergedOwners(root)
  let checked = 0
  let frames = 0
  let unmeasured = 0
  for (const e of collectBodies(root)) {
    checked++
    const anchors = e.obj.userData.nx.anchors || {}
    const fail = (subcode, frame, measured, required, message, suggestedFix) =>
      report.add(code, { subcode, ids: [e.id], frame, measured, required, message: `${e.id} ${message}`, suggestedFix: { id: e.id, frame, ...suggestedFix } })

    if (e.variant) {
      for (const want of requiredAnchors(e.variant)) {
        const options = want.split('|')
        if (!options.some((k) => (Array.isArray(anchors[k]) ? anchors[k].length > 0 : anchors[k]))) {
          fail('MISSING_FRAME', want, null, want, `offers no ${options.join(' or ')} frame`, { action: 'add_frame' })
        }
      }
    }

    let hasDynamicChild = false
    e.obj.traverse((c) => {
      if (c !== e.obj && (c.userData?.nxDynamic || c.userData?.nxDynamicGeometry)) hasDynamicChild = true
    })
    let tris = null
    const reach = (point) => surfaceDistance(e, tris || (tris = (!hasDynamicChild && e.prop?.tris) || localTriangles(e.obj)), point)
    eachAnchor(e.obj, (kind, frame, index) => {
      frames++
      const name = `${kind}[${index}]`
      const errors = frameErrors(kind, frame)
      if (errors.length) {
        fail('BAD_FRAME', name, errors, 'valid frame', `has a malformed ${name}: ${errors.join('; ')}`, { action: 'fix_frame' })
        return
      }
      let up = frame.node
      while (up && up !== e.obj) up = up.parent
      if (!up) {
        fail('DETACHED_NODE', name, frame.node.name || frame.node.uuid, e.id, `holds ${name} on a node outside itself`, { action: 'fix_frame' })
        return
      }
      const at = localPoint(e, frame)
      const surfaceLimit = kind === 'grips' || kind === 'handle' ? frame.radius * Math.max(...e.scale) + L.gripSlack : kind === 'rest' ? L.restSlack : null
      if (surfaceLimit !== null && !e.prop && merged.has(e.obj)) {
        unmeasured++
      } else if (surfaceLimit !== null) {
        const gap = reach(at)
        if (gap > surfaceLimit) {
          fail(kind === 'rest' ? 'REST_OFF_SURFACE' : 'GRIP_OFF_SURFACE', name, round(gap), round(surfaceLimit),
            `puts ${name} ${round(gap * 1000, 1)} mm from its surface`, { action: 'move_frame', by: round(gap - surfaceLimit) })
        }
      }
      if (kind === 'seat') {
        const height = (at[1] - (e.physics?.bounds?.min[1] ?? 0)) * e.scale[1]
        const said = e.furniture?.seatY ?? e.variant?.seatY ?? frame.height
        if (Math.abs(height - frame.height * e.scale[1]) > L.seatSlack || Math.abs(said - frame.height) > L.seatSlack) {
          fail('SEAT_HEIGHT', name, round(frame.height), round(height / e.scale[1]), `states a seat height of ${round(frame.height, 3)} m that does not match its seat`, { action: 'fix_frame', height: round(height / e.scale[1]) })
        }
      }
      if (kind === 'handle' && e.variant?.family === 'door' && e.variant.eraStart >= L.historicBefore) {
        const height = (at[1] - (e.physics?.bounds?.min[1] ?? 0)) * e.scale[1]
        if (!inBand(height, L.handleHeight, L.sizeSlack)) {
          const target = Math.min(L.handleHeight[1], Math.max(L.handleHeight[0], height))
          fail('HANDLE_HEIGHT', name, round(height), L.handleHeight.slice(), `sets ${name} at ${round(height, 3)} m, out of reach`, { action: 'move_frame', to: round(target) })
        }
      }
    })
  }
  return report.finish({ checked, frames, unmeasured })
}

/** Runs all six gates and returns one report; `gates` holds each gate's own result. */
export function auditPhysicalPlausibility(root, opts = {}) {
  const gates = {
    dimension: auditDimensionPlausibility(root, opts),
    mass: auditMassPlausibility(root, opts),
    tipping: auditTippingStability(root, opts),
    com: auditCenterOfMassContract(root, opts),
    pendulum: auditPendulumRate(root, opts),
    anchors: auditAnchorContract(root, opts),
  }
  const violations = Object.values(gates).flatMap((g) => g.violations)
  const counts = Object.assign({}, ...Object.values(gates).map((g) => g.counts))
  const stats = Object.fromEntries(Object.entries(gates).map(([k, g]) => [k, g.stats]))
  return { ok: violations.length === 0, violations, counts, stats, gates }
}
