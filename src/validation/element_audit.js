/**
 * NEngine Natural Element & Weather Auditor (Pure CPU)
 *
 * Compares what elements do, frame by frame, with the physics they claim:
 *   - FALL_SPEED_MISMATCH        rain or snow falling at the wrong speed for its size
 *   - WAVE_DISPERSION            wave speed that does not fit its length and depth
 *   - RIPPLE_SPEED               rings spreading at the wrong speed for the depth
 *   - GUST_ADVECTION             gusts crossing the set at another speed than the wind
 *   - WIND_COHERENCE             rain slant or smoke lean that disagrees with the wind
 *   - FLAME_HEIGHT               flame height that does not fit heat release and size
 *   - PUFFING_FREQUENCY          flame pulse that does not fit burner size
 *   - PLUME_RISE                 smoke rising too fast or too slowly
 *   - PARTICLE_BUDGET            more marks than the frame can afford, or marks lost
 *   - PARTICLE_SHIMMER           marks that pop, or a system whose total light flickers
 *   - WEATHER_LIGHTING           light that contradicts the weather
 *   - REPOSE_ANGLE               ground steeper than its material can stand
 *   - FLASH_SAFETY               more than three flashes in one second (WCAG 2.3.1)
 *
 * Every audit returns `{ ok, violations, metrics }`; violations carry `suggestedFix`.
 */

import { rainFallSpeed, REPOSE_ANGLE, snowFallSpeed } from '../kinematics/fallout.js'
import { groupSpeed, waveOmega } from '../kinematics/water_waves.js'
import { createWindSample } from '../kinematics/wind_field.js'
import { fireState, plumeHeight } from '../kinematics/fire_plume.js'
import { linearLuminance } from '../core/light_color.js'

export const ELEMENT_VIOLATION_CODES = Object.freeze([
  'FALL_SPEED_MISMATCH', 'WAVE_DISPERSION', 'RIPPLE_SPEED', 'GUST_ADVECTION', 'WIND_COHERENCE', 'FLAME_HEIGHT', 'PUFFING_FREQUENCY',
  'PLUME_RISE', 'PARTICLE_BUDGET', 'PARTICLE_SHIMMER', 'WEATHER_LIGHTING', 'REPOSE_ANGLE', 'FLASH_SAFETY',
])

export const ELEMENT_LIMITS = Object.freeze({
  fallSpeed: 0.15,
  dispersion: 0.05,
  ripple: 0.12,
  gust: 0.12,
  coherence: 0.08,
  flameHeight: 0.20,
  puffing: 0.25,
  plume: 0.15,
  marks: 9000,
  // Largest step in opacity a slow mark may make in one frame, and the largest frame-to-frame
  // change of a system's summed light in steady conditions.
  popAlpha: 0.22,
  totalChange: 0.10,
  overcastShadow: 0.35,
  reposeMargin: 1,
  flashChange: 0.10,
  flashesPerSecond: 3,
})

const round = (x, d = 4) => {
  const f = 10 ** d
  return Math.round(x * f) / f
}
const report = (violations, metrics) => ({ ok: violations.length === 0, violations, metrics })
const off = (value, want) => (want === 0 ? Math.abs(value) : Math.abs(value / want - 1))

/** `samples`: `[{ id, kind: 'rain' | aggregate..., size (mm), speed (m/s) }]`. */
export function auditFallSpeed(samples, { tolerance = ELEMENT_LIMITS.fallSpeed } = {}) {
  const violations = []
  const metrics = samples.map((s) => {
    const want = s.kind === 'rain' ? rainFallSpeed(s.size) : snowFallSpeed(s.size, s.kind)
    if (off(s.speed, want) > tolerance) {
      violations.push({
        code: 'FALL_SPEED_MISMATCH', id: s.id, size: s.size, speed: round(s.speed, 3), expected: round(want, 3),
        message: `${s.id}: ${s.size} mm ${s.kind} falls at ${round(s.speed, 2)} m/s; ${round(want, 2)} m/s fits its size`,
        suggestedFix: { action: 'setFallSpeed', id: s.id, speed: round(want, 3) },
      })
    }
    return { id: s.id, ratio: round(s.speed / want) }
  })
  return report(violations, metrics)
}

/**
 * Measures the fall speed of marks in a particle system from two close frames. Continuing
 * marks are matched by horizontal proximity between frames so landed or wrapped marks are
 * left out cleanly.
 */
export function measureFallSpeeds(system, conditions, { t = 3, dt = 1 / 240, limit = 60 } = {}) {
  const info = system.userData.info
  const key = info.kind === 'rain' ? 'streaks' : 'flakes'
  const batch = info.batches[key]
  const half = info.kind === 'rain' ? 1 : 0
  const read = (time) => {
    system.userData.api.update(time, conditions)
    const p = batch.buffers.iPos.array
    const a = batch.buffers.iAxis.array
    // A streak trails upward from the drop: its lower end is the drop itself.
    return Array.from({ length: batch.count }, (_, i) => ({
      x: p[i * 3] + half * a[i * 3],
      y: p[i * 3 + 1] + half * a[i * 3 + 1],
      z: p[i * 3 + 2] + half * a[i * 3 + 2],
    }))
  }
  const m0 = read(t)
  const m1 = read(t + dt)
  const cellSize = 0.08
  const grid = new Map()
  const cell = (v) => Math.floor(v / cellSize)
  for (let i = 0; i < m1.length; i++) {
    const k = `${cell(m1[i].x)},${cell(m1[i].z)}`
    if (!grid.has(k)) grid.set(k, [])
    grid.get(k).push(m1[i])
  }
  const out = []
  for (let i = 0; i < m0.length && out.length < limit; i++) {
    const q0 = m0[i]
    const cx = cell(q0.x)
    const cz = cell(q0.z)
    let best = null
    let bestDist = 0.05
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = grid.get(`${cx + dx},${cz + dz}`)
        if (!list) continue
        for (let j = 0; j < list.length; j++) {
          const q1 = list[j]
          const dy = q0.y - q1.y
          if (dy <= 0.05 * dt || dy >= 12 * dt) continue
          const d = Math.hypot(q1.x - q0.x, q1.z - q0.z)
          if (d < bestDist) {
            bestDist = d
            best = q1
          }
        }
      }
    }
    if (best) out.push((q0.y - best.y) / dt)
  }
  return out
}

/** `waves`: `[{ id, k (rad/m), omega (rad/s), depth (m) }]`. */
export function auditWaveDispersion(waves, { tolerance = ELEMENT_LIMITS.dispersion } = {}) {
  const violations = []
  const metrics = waves.map((w, i) => {
    const depth = w.depth ?? Infinity
    const want = waveOmega(w.k, depth)
    const id = w.id ?? `wave.${i}`
    if (off(w.omega, want) > tolerance) {
      violations.push({
        code: 'WAVE_DISPERSION', id, wavelength: round((2 * Math.PI) / w.k, 3), depth, omega: round(w.omega, 3), expected: round(want, 3),
        message: `${id}: a ${round((2 * Math.PI) / w.k, 2)} m wave on ${depth} m of water runs at ${round(w.omega / w.k, 2)} m/s; ${round(want / w.k, 2)} m/s fits`,
        suggestedFix: { action: 'setOmega', id, omega: round(want, 5) },
      })
    }
    return { id, ratio: round(w.omega / want) }
  })
  return report(violations, metrics)
}

/** `rings`: `[{ id, k, depth, speed }]`, where `speed` is how fast the ring's edge spreads. */
export function auditRippleSpeed(rings, { tolerance = ELEMENT_LIMITS.ripple } = {}) {
  const violations = []
  const metrics = rings.map((r, i) => {
    const want = groupSpeed(r.k, r.depth ?? Infinity)
    const id = r.id ?? `ring.${i}`
    if (off(r.speed, want) > tolerance) {
      violations.push({
        code: 'RIPPLE_SPEED', id, speed: round(r.speed, 3), expected: round(want, 3),
        message: `${id}: ring edge spreads at ${round(r.speed, 2)} m/s; its energy travels at ${round(want, 2)} m/s`,
        suggestedFix: { action: 'useGroupSpeed', id, speed: round(want, 4) },
      })
    }
    return { id, ratio: round(r.speed / want) }
  })
  return report(violations, metrics)
}

/**
 * Speed at which fluctuations cross a stretch of air, from the best time lag between two
 * points on the wind's path. `probe(s, t)` returns the signal `s` metres downwind.
 */
export function measureAdvection(probe, { distance = 4, t0 = 0, seconds = 40, step = 1 / 60, maxLag = 14 } = {}) {
  const n = Math.round(seconds / step)
  const a = new Float64Array(n)
  let mean = 0
  for (let i = 0; i < n; i++) mean += a[i] = probe(0, t0 + i * step)
  mean /= n
  const lags = Math.round(maxLag / step)
  const b = new Float64Array(n + lags)
  let meanB = 0
  for (let i = 0; i < n + lags; i++) meanB += b[i] = probe(distance, t0 + i * step)
  meanB /= n + lags
  let best = -Infinity
  let at = 0
  for (let k = 1; k <= lags; k++) {
    let sum = 0
    let power = 0
    for (let i = 0; i < n; i += 2) {
      const q = b[i + k] - meanB
      sum += (a[i] - mean) * q
      power += q * q
    }
    const r = sum / Math.sqrt(power + 1e-12)
    if (r > best) {
      best = r
      at = k
    }
  }
  return { speed: distance / (at * step), lag: at * step }
}

/** Checks that gusts travel with the wind. `field` is a wind field, or give `probe` and `windSpeed`. */
export function auditGustAdvection({ field = null, probe = null, windSpeed = undefined, id = 'wind', distance = 4 }, { tolerance = ELEMENT_LIMITS.gust } = {}) {
  let signal = probe
  let want = windSpeed
  if (field) {
    const h = field.heading(0)
    const s = createWindSample()
    signal = (d, t) => field.sample(h[0] * d, 3, h[2] * d, t, s).along
    want = field.speed
  }
  if (typeof signal !== 'function' || !(want > 0)) throw new RangeError('auditGustAdvection: needs a field, or probe with windSpeed')
  const reach = Math.max(distance, want * 0.5)
  const m = measureAdvection(signal, { distance: reach, maxLag: Math.min(16, (3.2 * reach) / Math.min(want, 2.5)) })
  const violations = off(m.speed, want) > tolerance ? [{
    code: 'GUST_ADVECTION', id, speed: round(m.speed, 3), windSpeed: want,
    message: `${id}: gusts cross at ${round(m.speed, 2)} m/s in a ${round(want, 1)} m/s wind`,
    suggestedFix: { action: 'useWindField', id, speed: want },
  }] : []
  return report(violations, { speed: round(m.speed, 3), windSpeed: want })
}

/**
 * Checks that things carried by one wind lean alike: `leans` are
 * `[{ id, angle (rad from vertical), rise (m/s, positive up or down), heading (rad) }]`.
 */
export function auditWindCoherence(leans, { windSpeed, heading }, { tolerance = ELEMENT_LIMITS.coherence } = {}) {
  const violations = []
  const metrics = leans.map((l) => {
    const want = Math.atan2(windSpeed, Math.abs(l.rise))
    const turn = Math.abs(Math.atan2(Math.sin(l.heading - heading), Math.cos(l.heading - heading)))
    if (Math.abs(l.angle - want) > tolerance || (windSpeed > 0.3 && turn > 0.2)) {
      violations.push({
        code: 'WIND_COHERENCE', id: l.id, angle: round(l.angle, 3), expected: round(want, 3), turn: round(turn, 3),
        message: `${l.id} leans ${round((l.angle * 180) / Math.PI, 0)} degrees, ${round((turn * 180) / Math.PI, 0)} degrees off the wind; ${round((want * 180) / Math.PI, 0)} degrees downwind fits`,
        suggestedFix: { action: 'readWindField', id: l.id, angle: round(want, 4), heading: round(heading, 4) },
      })
    }
    return { id: l.id, angle: round(l.angle), expected: round(want) }
  })
  return report(violations, metrics)
}

/** `fires`: `[{ id, heatReleaseKw, diameter, height, frequency }]`. */
export function auditFire(fires, { heightTolerance = ELEMENT_LIMITS.flameHeight, frequencyTolerance = ELEMENT_LIMITS.puffing } = {}) {
  const violations = []
  const metrics = fires.map((f) => {
    const want = fireState(f)
    if (off(f.height, want.height) > heightTolerance) {
      violations.push({
        code: 'FLAME_HEIGHT', id: f.id, height: round(f.height, 3), expected: round(want.height, 3),
        message: `${f.id}: ${round(f.height, 2)} m of flame from ${f.heatReleaseKw} kW on ${f.diameter} m; ${round(want.height, 2)} m fits`,
        suggestedFix: { action: 'setFlameHeight', id: f.id, height: round(want.height, 3) },
      })
    }
    if (f.frequency !== undefined && off(f.frequency, want.frequency) > frequencyTolerance) {
      violations.push({
        code: 'PUFFING_FREQUENCY', id: f.id, frequency: round(f.frequency, 3), expected: round(want.frequency, 3),
        message: `${f.id}: pulses at ${round(f.frequency, 2)} Hz; ${round(want.frequency, 2)} Hz fits a ${f.diameter} m fire`,
        suggestedFix: { action: 'setBurnerDiameter', id: f.id, frequency: round(want.frequency, 3) },
      })
    }
    return { id: f.id, height: round(f.height / want.height), frequency: f.frequency === undefined ? null : round(f.frequency / want.frequency) }
  })
  return report(violations, metrics)
}

/** `samples`: `[{ id, heatReleaseKw, windSpeed, age (s), height (m) }]`. */
export function auditPlumeRise(samples, { tolerance = ELEMENT_LIMITS.plume } = {}) {
  const violations = []
  const metrics = samples.map((s) => {
    const want = plumeHeight(s.age, s.heatReleaseKw, s.windSpeed ?? 0)
    if (off(s.height, want) > tolerance) {
      violations.push({
        code: 'PLUME_RISE', id: s.id, age: s.age, height: round(s.height, 3), expected: round(want, 3),
        message: `${s.id}: smoke is ${round(s.height, 2)} m up after ${s.age} s; ${round(want, 2)} m fits ${s.heatReleaseKw} kW in ${s.windSpeed ?? 0} m/s of wind`,
        suggestedFix: { action: 'usePlumeHeight', id: s.id, height: round(want, 3) },
      })
    }
    return { id: s.id, ratio: round(s.height / want) }
  })
  return report(violations, metrics)
}

const batchesOf = (system) => Object.entries(system.userData?.info?.batches ?? {})

/** Total instance capacity of a set of particle systems, and marks they failed to place. */
export function auditParticleBudget(systems, { limit = ELEMENT_LIMITS.marks } = {}) {
  let capacity = 0
  let drawn = 0
  const violations = []
  const per = systems.map((s) => {
    const own = s.userData?.info?.budget ?? 0
    capacity += own
    let count = 0
    for (const [key, b] of batchesOf(s)) {
      count += b.count
      if (b.overflow > 0) {
        violations.push({
          code: 'PARTICLE_BUDGET', id: `${s.name}.${key}`, overflow: b.overflow, capacity: b.capacity,
          message: `${s.name}.${key} dropped ${b.overflow} marks beyond its ${b.capacity} slots`,
          suggestedFix: { action: 'raiseCapacity', id: `${s.name}.${key}`, capacity: b.capacity + b.overflow },
        })
      }
    }
    drawn += count
    return { id: s.name, capacity: own, drawn: count }
  })
  if (capacity > limit) {
    violations.push({
      code: 'PARTICLE_BUDGET', id: 'scene', capacity, limit, message: `${capacity} marks reserved; the scene budget is ${limit}`,
      suggestedFix: { action: 'lowerCapacity', by: capacity - limit },
    })
  }
  return report(violations, { capacity, drawn, limit, systems: per })
}

/**
 * Temporal safety of one particle system in steady conditions. A mark must fade, not pop:
 * marks are matched between frames by position, and any that appears or vanishes with more
 * than `popAlpha` opacity is a pop, unless it moves more than its own length per frame
 * (falling rain is meant to). The system's summed light must also stay steady.
 *
 *   sample(t)   optional; returns `[{ x, y, z, alpha, reach }]` instead of reading batches
 */
export function auditParticleShimmer(system, conditions, { fps = 60, frames = 90, start = 4, popAlpha = ELEMENT_LIMITS.popAlpha, totalChange = ELEMENT_LIMITS.totalChange, sample = null, keys = null } = {}) {
  const id = system?.name ?? 'system'
  const read = sample ?? ((t) => {
    system.userData.api.update(t, conditions)
    const out = []
    for (const [key, b] of batchesOf(system)) {
      if (keys && !keys.includes(key)) continue
      const p = b.buffers.iPos.array
      const a = b.buffers.iAxis.array
      const s = b.buffers.iShape.array
      const c = b.buffers.iColor.array
      for (let i = 0; i < b.count; i++) {
        const length = Math.hypot(a[i * 3], a[i * 3 + 1], a[i * 3 + 2])
        const lum = linearLuminance([c[i * 3], c[i * 3 + 1], c[i * 3 + 2]])
        // Ink on screen: opacity times brightness times drawn area.
        out.push({ x: p[i * 3], y: p[i * 3 + 1], z: p[i * 3 + 2], alpha: s[i * 4 + 1], reach: 2 * length + 2 * s[i * 4], ink: s[i * 4 + 1] * lum * s[i * 4] * (length + s[i * 4]), key })
      }
    }
    return out
  })
  let pops = 0
  let worst = 0
  let steps = 0
  let last = null
  let lastSum = 0
  let peakSum = 0
  const sums = []
  for (let f = 0; f < frames; f++) {
    const now = read(start + f / fps)
    const sum = now.reduce((q, m) => q + (m.ink ?? m.alpha), 0)
    sums.push(sum)
    peakSum = Math.max(peakSum, sum)
    if (last) {
      const lone = (from, to) => {
        // Nearest neighbour through a coarse grid keyed by 0.25 m cells.
        const grid = new Map()
        const cell = (v) => Math.floor(v / 0.25)
        to.forEach((m) => {
          const k = `${cell(m.x)},${cell(m.y)},${cell(m.z)}`
          if (!grid.has(k)) grid.set(k, [])
          grid.get(k).push(m)
        })
        for (const m of from) {
          if (m.alpha <= popAlpha) continue
          let found = false
          for (let i = -1; i <= 1 && !found; i++) for (let j = -1; j <= 1 && !found; j++) for (let k = -1; k <= 1 && !found; k++) {
            for (const q of grid.get(`${cell(m.x) + i},${cell(m.y) + j},${cell(m.z) + k}`) ?? []) {
              if (q.key === m.key && Math.hypot(q.x - m.x, q.y - m.y, q.z - m.z) < 0.24) {
                found = true
                break
              }
            }
          }
          if (!found) {
            pops++
            worst = Math.max(worst, m.alpha)
          }
        }
      }
      lone(now, last)
      lone(last, now)
      steps = Math.max(steps, Math.abs(sum - lastSum))
    }
    last = now
    lastSum = sum
  }
  const change = peakSum > 0 ? steps / peakSum : 0
  const violations = []
  if (pops > 0) {
    violations.push({
      code: 'PARTICLE_SHIMMER', id, pops, alpha: round(worst), message: `${id}: ${pops} marks appear or vanish at up to ${round(worst, 2)} opacity`,
      suggestedFix: { action: 'fadeAtEnds', id, popAlpha },
    })
  }
  if (change > totalChange) {
    violations.push({
      code: 'PARTICLE_SHIMMER', id, change: round(change), limit: totalChange, message: `${id}: summed light changes by ${round(100 * change, 0)} percent between frames`,
      suggestedFix: { action: 'staggerPhases', id },
    })
  }
  return report(violations, { frames, pops, change: round(change), marks: last ? last.length : 0 })
}

/**
 * Light must suit the weather: under a closed cloud deck the sun cannot throw hard shadows,
 * and rain or snow needs cloud. `state` is a lighting state, `weather` a weather state.
 */
export function auditWeatherLighting({ state, weather, id = 'scene' }, { limit = ELEMENT_LIMITS.overcastShadow } = {}) {
  const violations = []
  const falling = weather.rain > 0.2 || weather.snow > 0.05
  const hard = state.keyShadow ? state.keyShadow.intensity : 0.82
  const sharp = state.keyShadow ? state.keyShadow.angularSize : 0.0175
  const keyShare = state.dirs[0].intensity * linearLuminance(state.dirs[0].color)
  const ambient = state.hemi.intensity * linearLuminance(state.hemi.sky)
  const closed = weather.cloud > 0.85 || falling
  if (closed && !(weather.flash > 0.02) && keyShare > 0.05 * (keyShare + ambient) && hard > limit && sharp < 0.08) {
    violations.push({
      code: 'WEATHER_LIGHTING', id, shadow: round(hard), limit, message: `${id}: sun shadows of strength ${round(hard, 2)} under a closed cloud deck`,
      suggestedFix: { action: 'useDaylightMood', id, cloud: Math.max(0.9, weather.cloud) },
    })
  }
  if (falling && weather.cloud < 0.6) {
    violations.push({
      code: 'WEATHER_LIGHTING', id, cloud: weather.cloud, message: `${id}: precipitation from a sky only ${round(100 * weather.cloud, 0)} percent covered`,
      suggestedFix: { action: 'setCloud', id, cloud: 1 },
    })
  }
  return report(violations, { shadow: round(hard), angularSize: round(sharp), closed })
}

/** `slopes`: `[{ id, material (key of REPOSE_ANGLE), degrees }]`. */
export function auditRepose(slopes, { margin = ELEMENT_LIMITS.reposeMargin } = {}) {
  const violations = []
  const metrics = slopes.map((s) => {
    const limit = REPOSE_ANGLE[s.material]
    if (limit === undefined) throw new RangeError(`auditRepose: unknown material "${String(s.material)}" (expected ${Object.keys(REPOSE_ANGLE).join(', ')})`)
    if (s.degrees > limit + margin) {
      violations.push({
        code: 'REPOSE_ANGLE', id: s.id, degrees: round(s.degrees, 2), limit, message: `${s.id}: ${s.material} stands at ${round(s.degrees, 0)} degrees; it slides above ${limit}`,
        suggestedFix: { action: 'lowerSlope', id: s.id, degrees: limit },
      })
    }
    return { id: s.id, degrees: round(s.degrees, 2), limit }
  })
  return report(violations, metrics)
}

/**
 * Counts flashes in a per-frame brightness signal, 0..1 of display white: a rise and fall
 * (or the reverse) of 10 percent or more whose darker side is below 0.8.
 */
export function auditFlashSafety(signal, { fps = 60, id = 'signal', limit = ELEMENT_LIMITS.flashesPerSecond, change = ELEMENT_LIMITS.flashChange } = {}) {
  const turns = []
  let anchor = signal[0]
  let direction = 0
  for (let i = 1; i < signal.length; i++) {
    const d = signal[i] - anchor
    if (direction >= 0 && d < 0 && direction === 0) {
      if (-d >= change) {
        direction = -1
        turns.push(i)
        anchor = signal[i]
      }
    } else if (direction === 0 && d >= change) {
      direction = 1
      turns.push(i)
      anchor = signal[i]
    } else if (direction === 1) {
      if (d > 0) anchor = signal[i]
      else if (-d >= change && signal[i] < 0.8) {
        direction = -1
        turns.push(i)
        anchor = signal[i]
      }
    } else if (direction === -1) {
      if (d < 0) anchor = signal[i]
      else if (d >= change && anchor < 0.8) {
        direction = 1
        turns.push(i)
        anchor = signal[i]
      }
    }
  }
  // Two opposing changes make one flash.
  let most = 0
  for (let i = 0; i < turns.length; i++) {
    let n = 0
    while (i + n < turns.length && turns[i + n] - turns[i] < fps) n++
    most = Math.max(most, Math.floor(n / 2))
  }
  const violations = most > limit ? [{
    code: 'FLASH_SAFETY', id, flashes: most, limit, message: `${id}: ${most} flashes within one second; ${limit} is the limit`,
    suggestedFix: { action: 'fewerStrokes', id, strokes: limit },
  }] : []
  return report(violations, { flashes: most, turns: turns.length })
}
