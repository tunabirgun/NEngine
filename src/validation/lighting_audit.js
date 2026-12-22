/**
 * NEngine Photometric Lighting Auditor (Pure CPU)
 *
 * Checks declared light sources against what a lighting state actually renders:
 *   - FLUX_INTENSITY_MISMATCH    declared flux and rendered intensity disagree
 *   - SOURCE_FLUX_RANGE          flux per element outside the source's documented range
 *   - COLOR_TEMPERATURE_RANGE    temperature the source type cannot produce
 *   - FLICKER_FREQUENCY          puffing rate that does not follow the burner size
 *   - FLICKER_DEPTH              modulation beyond the class bound, or a drifting mean
 *   - FLICKER_DECOUPLED          flame mesh and light output do not move together
 *   - ILLUMINANCE_OUT_OF_BAND    light at the subject outside the declared setting
 *   - ANACHRONISTIC_SOURCE       source used in a year it was not available
 *   - SHADOW_CACHE_UNSTABLE      brightness-only changes force shadow-map redraws
 *   - LIGHT_BUDGET_EXCEEDED      emitters left without a slot
 *   - SCHEME_TOO_SIMILAR         two hue schemes a viewer could not tell apart
 *   - SCHEME_OVER_BUDGET         a scheme colour or level beyond its stated strength
 *
 * Every audit returns `{ ok, violations, metrics }`; violations carry `suggestedFix`.
 * Illuminance is computed without occlusion, so it is an upper bound inside a furnished set.
 */

import { computeShadowStateHash } from '../core/render_pipeline.js'
import { collectEmitters, emitterLevel } from '../core/emitter_tags.js'
import { emitterCandela } from '../core/emitters.js'
import { illuminanceAt } from '../core/physical_lighting.js'
import { createFlickerState, evalFlicker, puffingFrequency } from '../core/flicker.js'
import {
  applyLightScheme, buildLightScheme, chromaBudget, linearLuminance, peakNormalize, LIGHT_SCHEMES, LIGHT_STRENGTHS, SCHEME_ROLES,
} from '../core/light_color.js'
import { linearToOklab, oklabToOklch } from '../themes/index.js'
import { isSourceAvailable, listLightSources, resolveLightSource } from '../core/light_sources.js'

export const LIGHTING_VIOLATION_CODES = Object.freeze([
  'FLUX_INTENSITY_MISMATCH',
  'SOURCE_FLUX_RANGE',
  'COLOR_TEMPERATURE_RANGE',
  'FLICKER_FREQUENCY',
  'FLICKER_DEPTH',
  'FLICKER_DECOUPLED',
  'ILLUMINANCE_OUT_OF_BAND',
  'ANACHRONISTIC_SOURCE',
  'SHADOW_CACHE_UNSTABLE',
  'LIGHT_BUDGET_EXCEEDED',
  'SCHEME_TOO_SIMILAR',
  'SCHEME_OVER_BUDGET',
])

export const LIGHTING_LIMITS = Object.freeze({
  fluxTolerance: 0.30,
  frequencyTolerance: 0.25,
  flickerMeanTolerance: 0.03,
  coupling: 0.95,
  // OKLab distance between schemes on lit, filled, rim, ambient, and lamp-lit grey. A step of
  // 0.02 is about one just-noticeable difference, so 0.06 is plain at a glance.
  schemeDistance: 0.06,
  schemeChromaTolerance: 0.0065,
  // Peak-to-peak modulation bounds by flicker class.
  depth: Object.freeze({ steady: 0.002, candle: 0.22, flame: 0.42, gas: 0.10, arc: 0.24, tube: 1, raster: 0.03 }),
})

/** Illuminance bands in lux at a lit subject for common settings. */
export const LIGHTING_SETTINGS = Object.freeze({
  starlit: Object.freeze([0.0002, 0.02]),
  moonlit: Object.freeze([0.02, 0.5]),
  oil_lamp_room: Object.freeze([0.1, 20]),
  candlelit_room: Object.freeze([0.5, 60]),
  firelit_room: Object.freeze([0.5, 80]),
  gaslit_room: Object.freeze([3, 150]),
  electric_home: Object.freeze([20, 500]),
  office: Object.freeze([250, 1500]),
  gallery_sensitive: Object.freeze([10, 50]),
  screen_lit: Object.freeze([2, 150]),
  street_night: Object.freeze([1, 60]),
  blue_hour: Object.freeze([0.2, 40]),
  golden_hour: Object.freeze([500, 45000]),
  overcast_day: Object.freeze([500, 30000]),
  daylit_room: Object.freeze([50, 5000]),
  direct_sun: Object.freeze([20000, 135000]),
})

const round = (x, d = 4) => {
  const f = 10 ** d
  return Math.round(x * f) / f
}
const report = (violations, metrics) => ({ ok: violations.length === 0, violations, metrics })
const emittersOf = (input) => (Array.isArray(input) ? input : input?.emitters ? input.emitters : collectEmitters(input))

/**
 * Compares declared flux with rendered intensity.
 *
 * `records`: `[{ id, lumens, intensity, color?, solidAngle?, exposureScale? }]` where
 * `intensity` is the engine light intensity, `color` its linear RGB, and `exposureScale`
 * the exposure it was multiplied by.
 */
export function auditFluxPlausibility(records, { tolerance = LIGHTING_LIMITS.fluxTolerance } = {}) {
  const violations = []
  const metrics = []
  for (const r of records) {
    const solidAngle = r.solidAngle ?? 4 * Math.PI
    const y = r.color ? linearLuminance(r.color) : 1
    const rendered = ((r.intensity * y) / (r.exposureScale ?? 1)) * solidAngle
    const ratio = r.lumens > 0 ? rendered / r.lumens : rendered > 0 ? Infinity : 1
    metrics.push({ id: r.id, declaredLumens: r.lumens, renderedLumens: round(rendered, 3), ratio: round(ratio) })
    if (Math.abs(ratio - 1) > tolerance) {
      violations.push({
        code: 'FLUX_INTENSITY_MISMATCH',
        id: r.id,
        declaredLumens: r.lumens,
        renderedLumens: round(rendered, 3),
        ratio: round(ratio),
        message: `${r.id} declares ${r.lumens} lm but renders ${round(rendered, 1)} lm`,
        suggestedFix: {
          action: 'setIntensity',
          id: r.id,
          intensity: round((r.lumens / solidAngle / Math.max(1e-9, y)) * (r.exposureScale ?? 1), 5),
        },
      })
    }
  }
  return report(violations, metrics)
}

/** Flux records for every slot a physical pool filled at time `t`, for `auditFluxPlausibility`. */
export function poolFluxRecords(pool, t, exposure) {
  if (pool.mode !== 'physical') return []
  pool.evaluate(t)
  const out = []
  for (const rec of pool.records) {
    if (!rec.assigned) continue
    const slot = rec.spot || rec.point || rec.area
    let lumens = 0
    let candela = 0
    const flick = createFlickerState()
    for (const e of rec.members) {
      const gain = emitterLevel(e) * (pool.flicker ? evalFlicker(t, e.flicker, flick).gain : 1)
      lumens += e.lumens * gain
      candela += emitterCandela(e) * gain
    }
    const transmission = rec.colors.reduce((s, c) => s + (c ? c.transmission : 0), 0) / rec.colors.length
    const area = slot === rec.area
    // An area slot stores nits; one square metre of Lambertian face emits pi lumens per nit.
    out.push({
      id: rec.members[0].id,
      lumens: lumens * transmission,
      intensity: area ? slot.intensity * slot.width * slot.height : slot.intensity,
      color: [...slot.color],
      solidAngle: area ? Math.PI : lumens > 0 ? lumens / candela : 4 * Math.PI,
      exposureScale: exposure.scale,
    })
  }
  return out
}

/** Checks declared flux per element and colour temperature against the source library. */
export function auditSourceRanges(input) {
  const violations = []
  const metrics = []
  for (const e of emittersOf(input)) {
    const src = resolveLightSource(e.source)
    const each = e.lumens / e.count
    const kelvin = e.kelvin ?? src.kelvin.value
    metrics.push({ id: e.id, source: e.source, lumensEach: round(each, 3), kelvin })
    if (src.lumensRange && (each < src.lumensRange[0] || each > src.lumensRange[1])) {
      violations.push({
        code: 'SOURCE_FLUX_RANGE', id: e.id, source: e.source, lumens: each, range: src.lumensRange,
        message: `${e.id}: ${round(each, 2)} lm per element is outside ${src.label} (${src.lumensRange.join(' to ')} lm)`,
        suggestedFix: { action: 'setLumens', id: e.id, lumens: Math.min(src.lumensRange[1], Math.max(src.lumensRange[0], each)) * e.count },
      })
    }
    const [lo, hi] = src.kelvinRange
    if (kelvin < lo || kelvin > hi) {
      violations.push({
        code: 'COLOR_TEMPERATURE_RANGE', id: e.id, source: e.source, kelvin, range: src.kelvinRange,
        message: `${e.id}: ${kelvin} K is outside ${src.label} (${lo} to ${hi} K)`,
        suggestedFix: { action: 'setKelvin', id: e.id, kelvin: Math.min(hi, Math.max(lo, kelvin)) },
      })
    }
  }
  return report(violations, metrics)
}

/** Dominant frequency (Hz) and peak-to-peak modulation of a sampled gain signal. */
export function analyzeFlickerSignal(samples, fps = 60) {
  const n = samples.length
  if (n < 30) throw new RangeError('analyzeFlickerSignal: need at least 30 samples')
  let mean = 0
  let lo = Infinity
  let hi = -Infinity
  for (const v of samples) {
    mean += v
    lo = Math.min(lo, v)
    hi = Math.max(hi, v)
  }
  mean /= n
  const step = 0.05
  let best = 0
  let frequency = 0
  for (let f = 0.9; f < fps / 2 - 0.5; f += step) {
    const w = (2 * Math.PI * f) / fps
    const cw = Math.cos(w)
    const sw = Math.sin(w)
    let c = 1
    let s = 0
    let re = 0
    let im = 0
    for (let i = 0; i < n; i++) {
      const v = samples[i] - mean
      re += v * c
      im += v * s
      const next = c * cw - s * sw
      s = c * sw + s * cw
      c = next
    }
    const p = re * re + im * im
    if (p > best) {
      best = p
      frequency = f
    }
  }
  return { frequency, mean, depth: hi + lo > 0 ? (hi - lo) / (hi + lo) : 0, min: lo, max: hi }
}

/**
 * Checks a flicker model (or a sampled signal) against its class.
 * `spec` is an `evalFlicker` option object; pass `signal` to audit external samples.
 */
export function auditFlicker(spec, { id = 'flicker', seconds = 20, fps = 60, signal = null } = {}) {
  const cls = spec.class ?? 'steady'
  const samples = signal ?? Array.from({ length: Math.round(seconds * fps) }, (_, i) => evalFlicker(i / fps, spec).gain)
  const m = analyzeFlickerSignal(samples, fps)
  const violations = []
  const bound = LIGHTING_LIMITS.depth[cls] ?? 0.4
  if (m.depth > bound || Math.abs(m.mean - 1) > LIGHTING_LIMITS.flickerMeanTolerance + (cls === 'tube' ? 1 : 0)) {
    violations.push({
      code: 'FLICKER_DEPTH', id, class: cls, depth: round(m.depth), bound, mean: round(m.mean),
      message: `${id}: modulation ${round(m.depth, 3)} (bound ${bound}), mean ${round(m.mean, 3)}`,
      suggestedFix: { action: 'setModulation', id, modulation: round(bound * 0.6, 3) },
    })
  }
  const drives = cls === 'flame' || cls === 'candle' || cls === 'gas'
  // Below 2 percent the slow drift dominates and no puffing rate is visible.
  if (drives && m.depth > 0.02 && (spec.draught ?? 1) > 0.05) {
    const expected = puffingFrequency(spec.diameter ?? 0.02)
    if (Math.abs(m.frequency / expected - 1) > LIGHTING_LIMITS.frequencyTolerance) {
      violations.push({
        code: 'FLICKER_FREQUENCY', id, class: cls, frequency: round(m.frequency, 2), expected: round(expected, 2),
        message: `${id}: flickers at ${round(m.frequency, 2)} Hz; a ${round(spec.diameter ?? 0.02, 3)} m burner puffs at ${round(expected, 2)} Hz`,
        suggestedFix: { action: 'setBurnerDiameter', id, frequency: round(expected, 2) },
      })
    }
  }
  return report(violations, { class: cls, ...m })
}

/** Pearson correlation between a flame's height and its light over time. */
export function auditFlameCoupling({ id = 'flame', heights, gains }, { limit = LIGHTING_LIMITS.coupling } = {}) {
  const n = Math.min(heights.length, gains.length)
  let mh = 0
  let mg = 0
  for (let i = 0; i < n; i++) {
    mh += heights[i]
    mg += gains[i]
  }
  mh /= n
  mg /= n
  let hh = 0
  let gg = 0
  let hg = 0
  for (let i = 0; i < n; i++) {
    const a = heights[i] - mh
    const b = gains[i] - mg
    hh += a * a
    gg += b * b
    hg += a * b
  }
  // A still flame with steady light is coupled; a moving flame with steady light is not.
  const still = hh / n < 1e-10
  const correlation = still ? (gg / n < 1e-10 ? 1 : 0) : gg / n < 1e-12 ? 0 : hg / Math.sqrt(hh * gg)
  const violations = correlation >= limit ? [] : [{
    code: 'FLICKER_DECOUPLED', id, correlation: round(correlation),
    message: `${id}: flame height and light output correlate at ${round(correlation, 3)}`,
    suggestedFix: { action: 'driveFromPool', id, use: 'createEmitterPool().update(t) and evaluate(t)' },
  }]
  return report(violations, { correlation })
}

/** Checks light at the subject against a named setting or an explicit `[min, max]` lux band. */
export function auditIlluminance(state, { subject, setting, exposure, normal = null, id = 'subject' }) {
  const band = Array.isArray(setting) ? setting : LIGHTING_SETTINGS[setting]
  if (!band) throw new RangeError(`auditIlluminance: unknown setting "${String(setting)}" (expected ${Object.keys(LIGHTING_SETTINGS).join(', ')})`)
  const lux = illuminanceAt(state, subject, { exposureScale: exposure.scale, normal })
  const ok = lux >= band[0] && lux <= band[1]
  const target = Math.min(band[1], Math.max(band[0], lux))
  return report(ok ? [] : [{
    code: 'ILLUMINANCE_OUT_OF_BAND', id, lux: round(lux, 4), band: [...band], setting,
    message: `${id}: ${round(lux, 3)} lx is outside ${Array.isArray(setting) ? 'the requested band' : setting} (${band[0]} to ${band[1]} lx)`,
    suggestedFix: { action: 'scaleFlux', id, factor: round(target / Math.max(1e-9, lux), 4) },
  }], { lux, band })
}

/**
 * Flags sources that were not in use in signed `year`. An emitter's `years` field, or an
 * id or source key listed in `allow`, marks a deliberate anachronism.
 */
export function auditEraConsistency(input, { year, allow = [] }) {
  if (!Number.isFinite(year)) throw new RangeError('auditEraConsistency: year must be finite')
  const violations = []
  const metrics = []
  for (const e of emittersOf(input)) {
    const src = resolveLightSource(e.source)
    const span = e.years ?? src.years
    const inside = e.years ? year >= span[0] && (span[1] === null || year <= span[1]) : isSourceAvailable(e.source, year)
    metrics.push({ id: e.id, source: e.source, years: span, ok: inside })
    if (inside || allow.includes(e.id) || allow.includes(e.source)) continue
    violations.push({
      code: 'ANACHRONISTIC_SOURCE', id: e.id, source: e.source, year, years: span,
      message: `${e.id}: ${src.label} (${span[0]} to ${span[1] ?? 'now'}) cannot light the year ${year}`,
      suggestedFix: {
        action: 'replaceSource', id: e.id,
        candidates: listLightSources({ year }).filter((k) => resolveLightSource(k).lumens !== null),
      },
    })
  }
  return report(violations, metrics)
}

/**
 * Applies lighting states that differ only in brightness or colour and verifies the shadow
 * maps would be reused. `states` is an array, or a function of the sample index.
 */
export function auditShadowCacheStability({ scene, rig, states, count = states.length, name = 'world', hash = computeShadowStateHash }) {
  const seen = new Map()
  for (let i = 0; i < count; i++) {
    rig.apply(typeof states === 'function' ? states(i) : states[i])
    scene.updateMatrixWorld(true)
    const h = hash(scene, rig, name)
    if (!seen.has(h)) seen.set(h, i)
  }
  const redraws = seen.size - 1
  return report(redraws === 0 ? [] : [{
    code: 'SHADOW_CACHE_UNSTABLE', id: name, redraws, samples: count, firstChange: [...seen.values()][1],
    message: `${name}: ${redraws} shadow redraws over ${count} brightness-only samples`,
    suggestedFix: { action: 'removeFromShadowHash', fields: ['intensity', 'color'] },
  }], { samples: count, distinct: seen.size })
}

/** Reports emitters the fixed pool could not place. */
export function auditLightBudget(pool) {
  const c = pool.counts()
  return report(pool.dropped.length === 0 ? [] : [{
    code: 'LIGHT_BUDGET_EXCEEDED', id: pool.dropped[0], dropped: [...pool.dropped],
    message: `${pool.dropped.length} of ${pool.emitters.length} emitters have no light slot`,
    suggestedFix: { action: 'groupEmitters', ids: [...pool.dropped], hint: 'share a group, raise count, or lower priority elsewhere' },
  }], c)
}

/**
 * What a scheme does to a mid-grey object: OKLab colour of the key-lit side, the shadow
 * side, a rim edge, the ambient-only underside, and a surface near a practical lamp.
 * `exposure` scales every light alike; `signatureExposure` gives the one that brings an
 * authored mood's key-lit grey to a fixed level, as a camera would.
 */
export function schemeSignature(graded, { albedo = 0.5, lampLevel = 0.8, exposure = 1 } = {}) {
  const hemi = (up) => [0, 1, 2].map((c) => graded.hemi.intensity * (graded.hemi.sky[c] * (0.5 + 0.5 * up) + graded.hemi.ground[c] * (0.5 - 0.5 * up)))
  const lit = (up, ...lights) => {
    const e = hemi(up)
    for (const l of lights) for (let c = 0; c < 3; c++) e[c] += l.color[c] * l.intensity
    return linearToOklab(e.map((v) => (albedo * exposure * v) / Math.PI))
  }
  // Lamps are compared at one fixed illuminance: their distance varies from scene to scene.
  const lamp = { color: peakNormalize(graded.practical.color), intensity: lampLevel / exposure / Math.max(1e-6, linearLuminance(peakNormalize(graded.practical.color))) }
  return {
    key: lit(0.5, graded.key),
    fill: lit(0.3, graded.fill),
    rim: lit(0.5, graded.rim),
    ambient: lit(0),
    practical: lit(0, lamp),
  }
}

/** Common exposure for comparing schemes on one mood: its key-lit side lands at 0.27. */
export function signatureExposure(authored, { albedo = 0.5 } = {}) {
  const y = (c) => linearLuminance(c)
  const lit = authored.key.intensity * y(authored.key.color) + authored.hemi.intensity * (0.75 * y(authored.hemi.sky) + 0.25 * y(authored.hemi.ground))
  return (0.27 * Math.PI) / Math.max(1e-6, albedo * lit)
}

/** Root-mean-square OKLab distance between two scheme signatures. */
export function schemeDistance(a, b) {
  let sum = 0
  for (const role of SCHEME_ROLES) for (let i = 0; i < 3; i++) sum += (a[role][i] - b[role][i]) ** 2
  return Math.sqrt(sum / SCHEME_ROLES.length)
}

/**
 * Checks hue schemes at one strength: every pair must differ by `minDistance`, and every
 * colour and level must stay inside the budget that strength states. `schemes` lists names
 * or ready results of `buildLightScheme`; `budget` audits them against another strength.
 */
export function auditLightSchemes({
  schemes = Object.keys(LIGHT_SCHEMES).filter((k) => LIGHT_SCHEMES[k].roles), strength = 'moderate', mood = 'lectureHall',
  budget = strength, minDistance = LIGHTING_LIMITS.schemeDistance, chromaTolerance = LIGHTING_LIMITS.schemeChromaTolerance, theme = undefined,
} = {}) {
  if (!Object.hasOwn(LIGHT_STRENGTHS, budget)) throw new RangeError(`auditLightSchemes: unknown budget "${String(budget)}"`)
  const violations = []
  const neutral = applyLightScheme(mood, 'monochrome', { theme })
  const exposure = signatureExposure(neutral)
  const rows = schemes.map((s) => {
    const scheme = typeof s === 'string' ? buildLightScheme(s, { strength, theme }) : s
    const graded = applyLightScheme(mood, scheme)
    return { name: scheme.name, scheme, graded, signature: schemeSignature(graded, { exposure }) }
  })
  const flux = (l) => l.intensity * linearLuminance(l.color)
  const metrics = { strength, pairs: rows.length * (rows.length - 1) / 2, closest: null, chroma: {} }
  for (const { name, scheme, graded } of rows) {
    const worst = metrics.chroma[name] = {}
    for (const role of SCHEME_ROLES) {
      const [, chroma, hue] = oklabToOklch(linearToOklab(peakNormalize(scheme[role])))
      const limit = chromaBudget(hue, { strength: budget, role, theme })
      worst[role] = round(chroma)
      if (chroma > limit + chromaTolerance) {
        violations.push({
          code: 'SCHEME_OVER_BUDGET', id: name, role, chroma: round(chroma), limit: round(limit), strength: budget,
          message: `${name} ${role} light has chroma ${round(chroma, 3)}; ${budget} allows ${round(limit, 3)} at that hue`,
          suggestedFix: { action: 'constrainLightColor', id: name, role, strength: budget },
        })
      }
    }
    for (const role of ['key', 'fill']) {
      const lift = Math.cbrt(flux(graded[role]) / flux(neutral[role]))
      const limit = LIGHT_STRENGTHS[budget][role].lightness * (budget === 'restrained' ? 1 : LIGHT_SCHEMES[name]?.levels?.[role] ?? 1)
      if (lift > limit + 1e-6) {
        violations.push({
          code: 'SCHEME_OVER_BUDGET', id: name, role, lightness: round(lift), limit: round(limit), strength: budget,
          message: `${name} ${role} light is lifted to ${round(lift, 3)}; ${budget} allows ${round(limit, 3)}`,
          suggestedFix: { action: 'setStrength', id: name, strength: budget },
        })
      }
    }
  }
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const distance = schemeDistance(rows[i].signature, rows[j].signature)
      if (!metrics.closest || distance < metrics.closest.distance) metrics.closest = { a: rows[i].name, b: rows[j].name, distance: round(distance) }
      if (distance < minDistance) {
        violations.push({
          code: 'SCHEME_TOO_SIMILAR', id: rows[i].name, other: rows[j].name, distance: round(distance), minDistance,
          message: `${rows[i].name} and ${rows[j].name} differ by ${round(distance, 3)}; at least ${minDistance} is needed`,
          suggestedFix: { action: 'changeSource', ids: [rows[i].name, rows[j].name], roles: ['fill', 'ambient'] },
        })
      }
    }
  }
  return report(violations, metrics)
}

/**
 * Runs every applicable gate over one lit scene.
 *
 *   root or pool   emitters to check; a physical `pool` also enables the flux gate
 *   year, allow    era gate, skipped without `year`
 *   state, subject, setting, exposure   illuminance gate, skipped without `setting`
 */
export function auditLighting({ root = null, pool = null, year = undefined, allow = [], state = null, subject = null, setting = null, exposure = null, t = 0 } = {}) {
  const emitters = pool ? pool.emitters : collectEmitters(root)
  const violations = []
  const metrics = { emitters: emitters.length }
  const take = (name, r) => {
    metrics[name] = r.metrics
    violations.push(...r.violations)
  }
  take('ranges', auditSourceRanges(emitters))
  metrics.flicker = []
  for (const e of emitters) {
    const r = auditFlicker(e.flicker, { id: e.id })
    metrics.flicker.push({ id: e.id, frequency: r.metrics.frequency, depth: r.metrics.depth })
    violations.push(...r.violations)
  }
  if (Number.isFinite(year)) take('era', auditEraConsistency(emitters, { year, allow }))
  if (pool) take('budget', auditLightBudget(pool))
  if (pool?.mode === 'physical' && exposure) take('flux', auditFluxPlausibility(poolFluxRecords(pool, t, exposure)))
  if (state && setting && exposure) take('illuminance', auditIlluminance(state, { subject: subject ?? [0, 1.2, 0], setting, exposure }))
  return { ok: violations.length === 0, violations, metrics }
}
