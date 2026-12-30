# SPDX-License-Identifier: MIT
# Translated from src/validation/element_audit.js. Do not edit.
"""NEngine Natural Element & Weather Auditor (Pure CPU)

Compares what elements do, frame by frame, with the physics they claim:
  - FALL_SPEED_MISMATCH        rain or snow falling at the wrong speed for its size
  - WAVE_DISPERSION            wave speed that does not fit its length and depth
  - RIPPLE_SPEED               rings spreading at the wrong speed for the depth
  - GUST_ADVECTION             gusts crossing the set at another speed than the wind
  - WIND_COHERENCE             rain slant or smoke lean that disagrees with the wind
  - FLAME_HEIGHT               flame height that does not fit heat release and size
  - PUFFING_FREQUENCY          flame pulse that does not fit burner size
  - PLUME_RISE                 smoke rising too fast or too slowly
  - PARTICLE_BUDGET            more marks than the frame can afford, or marks lost
  - PARTICLE_SHIMMER           marks that pop, or a system whose total light flickers
  - WEATHER_LIGHTING           light that contradicts the weather
  - REPOSE_ANGLE               ground steeper than its material can stand
  - FLASH_SAFETY               more than three flashes in one second (WCAG 2.3.1)

Every audit returns `{ ok, violations, metrics }`; violations carry `suggestedFix`.
"""
import math
from ..js import (Float64Array, Map, Obj, RangeError, at as js_at, default, div, entries, fields, fold, freeze_data,
    get, includes, irange, iround, join, keys as js_keys, length as js_length, map_with, max_pair, min_pair, nil,
    power as js_power, set_item, text, truthy, undefined)
from ..kinematics.fallout import rainFallSpeed, REPOSE_ANGLE, snowFallSpeed
from ..kinematics.water_waves import groupSpeed, waveOmega
from ..kinematics.wind_field import createWindSample
from ..kinematics.fire_plume import fireState, plumeHeight
from ..core.light_color import linearLuminance

ELEMENT_VIOLATION_CODES = freeze_data(["FALL_SPEED_MISMATCH", "WAVE_DISPERSION", "RIPPLE_SPEED", "GUST_ADVECTION",
    "WIND_COHERENCE", "FLAME_HEIGHT", "PUFFING_FREQUENCY", "PLUME_RISE", "PARTICLE_BUDGET", "PARTICLE_SHIMMER",
    "WEATHER_LIGHTING", "REPOSE_ANGLE", "FLASH_SAFETY"])

ELEMENT_LIMITS = freeze_data(Obj(fallSpeed=0.15, dispersion=0.05, ripple=0.12, gust=0.12, coherence=0.08,
    flameHeight=0.20, puffing=0.25, plume=0.15, marks=9000, 
# Largest step in opacity a slow mark may make in one frame, and the largest frame-to-frame
# change of a system's summed light in steady conditions.
popAlpha=0.22, totalChange=0.10, overcastShadow=0.35, reposeMargin=1, flashChange=0.10, flashesPerSecond=3))

def round(x, d=undefined, *_):
    if d is undefined:
        d = 4
    f = js_power(10, d)
    return div(iround(x * f), f)

def report(violations=undefined, metrics=undefined, *_):
    return Obj(ok=js_length(violations) == 0, violations=violations, metrics=metrics)

def off(value, want):
    return abs(value) if want == 0 else abs(div(value, want) - 1)

def auditFallSpeed(samples, opts=undefined):
    """`samples`: `[{ id, kind: 'rain' | aggregate..., size (mm), speed (m/s) }]`."""
    opts = default(opts, Obj())
    tolerance = opts.tolerance
    if tolerance is undefined:
        tolerance = ELEMENT_LIMITS.fallSpeed
    violations = []
    def fn(s):
        want = rainFallSpeed(s.size) if s.kind == "rain" else snowFallSpeed(s.size, s.kind)
        if off(s.speed, want) > tolerance:
            violations.append(Obj(code="FALL_SPEED_MISMATCH", id=s.id, size=s.size, speed=round(s.speed, 3),
                expected=round(want, 3),
                message=f"{text(s.id)}: {text(s.size)} mm {text(s.kind)} falls at {text(round(s.speed, 2))} m/s; {text(round(want, 2))} m/s fits its size",
                suggestedFix=Obj(action="setFallSpeed", id=s.id, speed=round(want, 3))))
        return Obj(id=s.id, ratio=round(div(s.speed, want)))
    metrics = [fn(v) for v in samples]
    return report(violations, metrics)

def measureFallSpeeds(system, conditions, opts=undefined):
    """Measures the fall speed of marks in a particle system from two close frames. Continuing
    marks are matched by horizontal proximity between frames so landed or wrapped marks are
    left out cleanly.
    """
    t, dt, limit = fields(opts, t=3, dt=undefined, limit=60)
    if dt is undefined:
        dt = 1 / 240
    info = system.userData.info
    key = "streaks" if info.kind == "rain" else "flakes"
    batch = info.batches[key]
    half = 1 if info.kind == "rain" else 0
    def read(time=undefined, *_):
        system.userData.api.update(time, conditions)
        p = batch.buffers.iPos.array
        a = batch.buffers.iAxis.array
        # A streak trails upward from the drop: its lower end is the drop itself.
        return [Obj(x=p[i * 3] + half * a[i * 3], y=p[i * 3 + 1] + half * a[i * 3 + 1],
            z=p[i * 3 + 2] + half * a[i * 3 + 2]) for i in irange(batch.count)]
    m0 = read(t)
    m1 = read(t + dt)
    cellSize = 0.08
    grid = Map()
    def cell(v, *_):
        return math.floor(v / cellSize)
    for i in range(len(m1)):
        k = f"{cell(m1[i].x)},{cell(m1[i].z)}"
        if not grid.has(k):
            grid.set(k, [])
        grid.get(k).append(m1[i])
    out = []
    i = 0
    while i < len(m0) and len(out) < limit:
        q0 = m0[i]
        cx = cell(q0.x)
        cz = cell(q0.z)
        best = None
        bestDist = 0.05
        for dx in range(-1, 1 + 1):
            for dz in range(-1, 1 + 1):
                list_ = grid.get(f"{cx + dx},{cz + dz}")
                if not truthy(list_):
                    continue
                for j in range(len(list_)):
                    q1 = list_[j]
                    dy = q0.y - q1.y
                    if dy <= 0.05 * dt or dy >= 12 * dt:
                        continue
                    d = math.hypot(q1.x - q0.x, q1.z - q0.z)
                    if d < bestDist:
                        bestDist = d
                        best = q1
        if best:
            out.append(div(q0.y - best.y, dt))
        i += 1
    return out

def auditWaveDispersion(waves, opts=undefined):
    """`waves`: `[{ id, k (rad/m), omega (rad/s), depth (m) }]`."""
    opts = default(opts, Obj())
    tolerance = opts.tolerance
    if tolerance is undefined:
        tolerance = ELEMENT_LIMITS.dispersion
    violations = []
    def fn(w, i):
        depth = default(w.depth, math.inf)
        want = waveOmega(w.k, depth)
        id = f"wave.{text(i)}" if nil(w.id) else w.id
        if off(w.omega, want) > tolerance:
            violations.append(Obj(code="WAVE_DISPERSION", id=id, wavelength=round(div(2 * math.pi, w.k), 3),
                depth=depth, omega=round(w.omega, 3), expected=round(want, 3),
                message=f"{text(id)}: a {text(round(div(2 * math.pi, w.k), 2))} m wave on {text(depth)} m of water runs at {text(round(div(w.omega, w.k), 2))} m/s; {text(round(div(want, w.k), 2))} m/s fits",
                suggestedFix=Obj(action="setOmega", id=id, omega=round(want, 5))))
        return Obj(id=id, ratio=round(div(w.omega, want)))
    metrics = map_with(waves, fn)
    return report(violations, metrics)

def auditRippleSpeed(rings, opts=undefined):
    """`rings`: `[{ id, k, depth, speed }]`, where `speed` is how fast the ring's edge spreads."""
    opts = default(opts, Obj())
    tolerance = opts.tolerance
    if tolerance is undefined:
        tolerance = ELEMENT_LIMITS.ripple
    violations = []
    def fn(r, i):
        want = groupSpeed(r.k, default(r.depth, math.inf))
        id = f"ring.{text(i)}" if nil(r.id) else r.id
        if off(r.speed, want) > tolerance:
            violations.append(Obj(code="RIPPLE_SPEED", id=id, speed=round(r.speed, 3), expected=round(want, 3),
                message=f"{text(id)}: ring edge spreads at {text(round(r.speed, 2))} m/s; its energy travels at {text(round(want, 2))} m/s",
                suggestedFix=Obj(action="useGroupSpeed", id=id, speed=round(want, 4))))
        return Obj(id=id, ratio=round(div(r.speed, want)))
    metrics = map_with(rings, fn)
    return report(violations, metrics)

def measureAdvection(probe, opts=undefined):
    """Speed at which fluctuations cross a stretch of air, from the best time lag between two
    points on the wind's path. `probe(s, t)` returns the signal `s` metres downwind.
    """
    distance, t0, seconds, step, maxLag = fields(opts, distance=4, t0=0, seconds=40, step=undefined, maxLag=14)
    if step is undefined:
        step = 1 / 60
    n = iround(div(seconds, step))
    a = Float64Array(n)
    mean = 0
    for i in range(n):
        mean += set_item(a, i, probe(0, t0 + i * step))
    mean = div(mean, n)
    lags = iround(div(maxLag, step))
    b = Float64Array(n + lags)
    meanB = 0
    for i in range(n + lags):
        meanB += set_item(b, i, probe(distance, t0 + i * step))
    meanB = div(meanB, n + lags)
    best = -math.inf
    at = 0
    for k in range(1, lags + 1):
        sum = 0
        power = 0
        for i in range(0, n, 2):
            q = b[i + k] - meanB
            sum += (a[i] - mean) * q
            power += q * q
        r = sum / math.sqrt(power + 1e-12)
        if r > best:
            best = r
            at = k
    return Obj(speed=div(distance, at * step), lag=at * step)

def auditGustAdvection(opts, opts_2=undefined):
    """Checks that gusts travel with the wind. `field` is a wind field, or give `probe` and `windSpeed`."""
    field, probe, windSpeed, id, distance = fields(opts, field=None, probe=None, windSpeed=undefined, id="wind",
        distance=4)
    opts_2 = default(opts_2, Obj())
    tolerance = opts_2.tolerance
    if tolerance is undefined:
        tolerance = ELEMENT_LIMITS.gust
    signal = probe
    want = windSpeed
    if field:
        h = field.heading(0)
        s = createWindSample()
        signal = lambda d=undefined, t=undefined, *_: field.sample(h[0] * d, 3, h[2] * d, t, s).along
        want = field.speed
    if not callable(signal) or not want > 0:
        raise RangeError("auditGustAdvection: needs a field, or probe with windSpeed")
    reach = max_pair(distance, want * 0.5)
    m = measureAdvection(signal, Obj(distance=reach, maxLag=min_pair(16, div(3.2 * reach, min_pair(want, 2.5)))))
    violations = [Obj(code="GUST_ADVECTION", id=id, speed=round(m.speed, 3), windSpeed=want,
        message=f"{id}: gusts cross at {text(round(m.speed, 2))} m/s in a {text(round(want, 1))} m/s wind",
        suggestedFix=Obj(action="useWindField", id=id, speed=want))] if off(m.speed, want) > tolerance else []
    return report(violations, Obj(speed=round(m.speed, 3), windSpeed=want))

def auditWindCoherence(leans, opts, opts_2=undefined):
    """Checks that things carried by one wind lean alike: `leans` are
    `[{ id, angle (rad from vertical), rise (m/s, positive up or down), heading (rad) }]`.
    """
    windSpeed, heading = opts.windSpeed, opts.heading
    opts_2 = default(opts_2, Obj())
    tolerance = opts_2.tolerance
    if tolerance is undefined:
        tolerance = ELEMENT_LIMITS.coherence
    violations = []
    def fn(l):
        want = math.atan2(windSpeed, abs(l.rise))
        turn = abs(math.atan2(math.sin(l.heading - heading), math.cos(l.heading - heading)))
        if abs(l.angle - want) > tolerance or windSpeed > 0.3 and turn > 0.2:
            violations.append(Obj(code="WIND_COHERENCE", id=l.id, angle=round(l.angle, 3), expected=round(want, 3),
                turn=round(turn, 3),
                message=f"{text(l.id)} leans {text(round(l.angle * 180 / math.pi, 0))} degrees, {text(round(turn * 180 / math.pi, 0))} degrees off the wind; {text(round(want * 180 / math.pi, 0))} degrees downwind fits",
                suggestedFix=Obj(action="readWindField", id=l.id, angle=round(want, 4), heading=round(heading, 4))))
        return Obj(id=l.id, angle=round(l.angle), expected=round(want))
    metrics = [fn(v) for v in leans]
    return report(violations, metrics)

def auditFire(fires, opts=undefined):
    """`fires`: `[{ id, heatReleaseKw, diameter, height, frequency }]`."""
    heightTolerance, frequencyTolerance = fields(opts, heightTolerance=undefined, frequencyTolerance=undefined)
    if heightTolerance is undefined:
        heightTolerance = ELEMENT_LIMITS.flameHeight
    if frequencyTolerance is undefined:
        frequencyTolerance = ELEMENT_LIMITS.puffing
    violations = []
    def fn(f):
        want = fireState(f)
        if off(f.height, want.height) > heightTolerance:
            violations.append(Obj(code="FLAME_HEIGHT", id=f.id, height=round(f.height, 3), expected=round(want.height,
                3),
                message=f"{text(f.id)}: {text(round(f.height, 2))} m of flame from {text(f.heatReleaseKw)} kW on {text(f.diameter)} m; {text(round(want.height, 2))} m fits",
                suggestedFix=Obj(action="setFlameHeight", id=f.id, height=round(want.height, 3))))
        if f.frequency is not undefined and off(f.frequency, want.frequency) > frequencyTolerance:
            violations.append(Obj(code="PUFFING_FREQUENCY", id=f.id, frequency=round(f.frequency, 3),
                expected=round(want.frequency, 3),
                message=f"{text(f.id)}: pulses at {text(round(f.frequency, 2))} Hz; {text(round(want.frequency, 2))} Hz fits a {text(f.diameter)} m fire",
                suggestedFix=Obj(action="setBurnerDiameter", id=f.id, frequency=round(want.frequency, 3))))
        return Obj(id=f.id, height=round(div(f.height, want.height)), frequency=None if f.frequency is undefined
            else round(div(f.frequency, want.frequency)))
    metrics = [fn(v) for v in fires]
    return report(violations, metrics)

def auditPlumeRise(samples, opts=undefined):
    """`samples`: `[{ id, heatReleaseKw, windSpeed, age (s), height (m) }]`."""
    opts = default(opts, Obj())
    tolerance = opts.tolerance
    if tolerance is undefined:
        tolerance = ELEMENT_LIMITS.plume
    violations = []
    def fn(s):
        want = plumeHeight(s.age, s.heatReleaseKw, default(s.windSpeed, 0))
        if off(s.height, want) > tolerance:
            violations.append(Obj(code="PLUME_RISE", id=s.id, age=s.age, height=round(s.height, 3), expected=round(want,
                3),
                message=f"{text(s.id)}: smoke is {text(round(s.height, 2))} m up after {text(s.age)} s; {text(round(want, 2))} m fits {text(s.heatReleaseKw)} kW in {text(default(s.windSpeed, 0))} m/s of wind",
                suggestedFix=Obj(action="usePlumeHeight", id=s.id, height=round(want, 3))))
        return Obj(id=s.id, ratio=round(div(s.height, want)))
    metrics = [fn(v) for v in samples]
    return report(violations, metrics)

def batchesOf(system):
    return entries(default(get(get(system.userData, "info"), "batches"), Obj()))

def auditParticleBudget(systems, opts=undefined):
    """Total instance capacity of a set of particle systems, and marks they failed to place."""
    opts = default(opts, Obj())
    limit = opts.limit
    if limit is undefined:
        limit = ELEMENT_LIMITS.marks
    capacity = 0
    drawn = 0
    violations = []
    def fn(s):
        nonlocal capacity, drawn
        own = default(get(get(s.userData, "info"), "budget"), 0)
        capacity += own
        count = 0
        for key, b, *_ in batchesOf(s):
            count += b.count
            if b.overflow > 0:
                violations.append(Obj(code="PARTICLE_BUDGET", id=f"{text(s.name)}.{text(key)}", overflow=b.overflow,
                    capacity=b.capacity,
                    message=f"{text(s.name)}.{text(key)} dropped {text(b.overflow)} marks beyond its {text(b.capacity)} slots",
                    suggestedFix=Obj(action="raiseCapacity", id=f"{text(s.name)}.{text(key)}",
                    capacity=b.capacity + b.overflow)))
        drawn += count
        return Obj(id=s.name, capacity=own, drawn=count)
    per = [fn(v) for v in systems]
    if capacity > limit:
        violations.append(Obj(code="PARTICLE_BUDGET", id="scene", capacity=capacity, limit=limit,
            message=f"{text(capacity)} marks reserved; the scene budget is {text(limit)}",
            suggestedFix=Obj(action="lowerCapacity", by=capacity - limit)))
    return report(violations, Obj(capacity=capacity, drawn=drawn, limit=limit, systems=per))

def auditParticleShimmer(system, conditions, opts=undefined):
    """Temporal safety of one particle system in steady conditions. A mark must fade, not pop:
    marks are matched between frames by position, and any that appears or vanishes with more
    than `popAlpha` opacity is a pop, unless it moves more than its own length per frame
    (falling rain is meant to). The system's summed light must also stay steady.

      sample(t)   optional; returns `[{ x, y, z, alpha, reach }]` instead of reading batches
    """
    fps, frames, start, popAlpha, totalChange, sample, keys = fields(opts, fps=60, frames=90, start=4,
        popAlpha=undefined, totalChange=undefined, sample=None, keys=None)
    if popAlpha is undefined:
        popAlpha = ELEMENT_LIMITS.popAlpha
    if totalChange is undefined:
        totalChange = ELEMENT_LIMITS.totalChange
    id = default(get(system, "name"), "system")
    def fn(t=undefined, *_):
        system.userData.api.update(t, conditions)
        out = []
        for key, b, *_ in batchesOf(system):
            if truthy(keys) and not includes(keys, key):
                continue
            p = b.buffers.iPos.array
            a = b.buffers.iAxis.array
            s = b.buffers.iShape.array
            c = b.buffers.iColor.array
            for i in irange(b.count):
                length = math.hypot(a[i * 3], a[i * 3 + 1], a[i * 3 + 2])
                lum = linearLuminance([c[i * 3], c[i * 3 + 1], c[i * 3 + 2]])
                # Ink on screen: opacity times brightness times drawn area.
                out.append(Obj(x=p[i * 3], y=p[i * 3 + 1], z=p[i * 3 + 2], alpha=s[i * 4 + 1],
                    reach=2 * length + 2 * s[i * 4], ink=s[i * 4 + 1] * lum * s[i * 4] * (length + s[i * 4]), key=key))
        return out
    read = fn if nil(sample) else sample
    pops = 0
    worst = 0
    steps = 0
    last = None
    lastSum = 0
    peakSum = 0
    sums = []
    for f in irange(frames):
        now = read(start + div(f, fps))
        sum = fold(now, lambda q, m: q + (m.alpha if nil(m.ink) else m.ink), 0)
        sums.append(sum)
        peakSum = max_pair(peakSum, sum)
        if last:
            def lone(from_, to):
                nonlocal pops, worst
                # Nearest neighbour through a coarse grid keyed by 0.25 m cells.
                grid = Map()
                def cell(v, *_):
                    return math.floor(v / 0.25)
                for m in to:
                    k = f"{cell(m.x)},{cell(m.y)},{cell(m.z)}"
                    if not grid.has(k):
                        grid.set(k, [])
                    grid.get(k).append(m)
                for m in from_:
                    if m.alpha <= popAlpha:
                        continue
                    found = False
                    i = -1
                    while i <= 1 and not found:
                        j = -1
                        while j <= 1 and not found:
                            k = -1
                            while k <= 1 and not found:
                                for q in default(grid.get(f"{cell(m.x) + i},{cell(m.y) + j},{cell(m.z) + k}"), []):
                                    if q.key == m.key and math.hypot(q.x - m.x, q.y - m.y, q.z - m.z) < 0.24:
                                        found = True
                                        break
                                k += 1
                            j += 1
                        i += 1
                    if not found:
                        pops += 1
                        worst = max_pair(worst, m.alpha)
            lone(now, last)
            lone(last, now)
            steps = max_pair(steps, abs(sum - lastSum))
        last = now
        lastSum = sum
    change = steps / peakSum if peakSum > 0 else 0
    violations = []
    if pops > 0:
        violations.append(Obj(code="PARTICLE_SHIMMER", id=id, pops=pops, alpha=round(worst),
            message=f"{text(id)}: {pops} marks appear or vanish at up to {text(round(worst, 2))} opacity",
            suggestedFix=Obj(action="fadeAtEnds", id=id, popAlpha=popAlpha)))
    if change > totalChange:
        violations.append(Obj(code="PARTICLE_SHIMMER", id=id, change=round(change), limit=totalChange,
            message=f"{text(id)}: summed light changes by {text(round(100 * change, 0))} percent between frames",
            suggestedFix=Obj(action="staggerPhases", id=id)))
    return report(violations, Obj(frames=frames, pops=pops, change=round(change), marks=js_length(last) if last else 0))

def auditWeatherLighting(opts, opts_2=undefined):
    """Light must suit the weather: under a closed cloud deck the sun cannot throw hard shadows,
    and rain or snow needs cloud. `state` is a lighting state, `weather` a weather state.
    """
    state, weather, id = fields(opts, state=undefined, weather=undefined, id="scene")
    opts_2 = default(opts_2, Obj())
    limit = opts_2.limit
    if limit is undefined:
        limit = ELEMENT_LIMITS.overcastShadow
    violations = []
    falling = weather.rain > 0.2 or weather.snow > 0.05
    hard = state.keyShadow.intensity if state.keyShadow else 0.82
    sharp = state.keyShadow.angularSize if state.keyShadow else 0.0175
    keyShare = state.dirs[0].intensity * linearLuminance(state.dirs[0].color)
    ambient = state.hemi.intensity * linearLuminance(state.hemi.sky)
    closed = weather.cloud > 0.85 or falling
    if closed and not weather.flash > 0.02 and keyShare > 0.05 * (keyShare + ambient) and hard > limit and sharp < 0.08:
        violations.append(Obj(code="WEATHER_LIGHTING", id=id, shadow=round(hard), limit=limit,
            message=f"{id}: sun shadows of strength {text(round(hard, 2))} under a closed cloud deck",
            suggestedFix=Obj(action="useDaylightMood", id=id, cloud=max_pair(0.9, weather.cloud))))
    if falling and weather.cloud < 0.6:
        violations.append(Obj(code="WEATHER_LIGHTING", id=id, cloud=weather.cloud,
            message=f"{id}: precipitation from a sky only {text(round(100 * weather.cloud, 0))} percent covered",
            suggestedFix=Obj(action="setCloud", id=id, cloud=1)))
    return report(violations, Obj(shadow=round(hard), angularSize=round(sharp), closed=closed))

def auditRepose(slopes, opts=undefined):
    """`slopes`: `[{ id, material (key of REPOSE_ANGLE), degrees }]`."""
    opts = default(opts, Obj())
    margin = opts.margin
    if margin is undefined:
        margin = ELEMENT_LIMITS.reposeMargin
    violations = []
    def fn(s):
        limit = js_at(REPOSE_ANGLE, s.material)
        if limit is undefined:
            raise RangeError(f"auditRepose: unknown material \"{text(s.material)}\" (expected {join(js_keys(REPOSE_ANGLE), ", ")})")
        if s.degrees > limit + margin:
            violations.append(Obj(code="REPOSE_ANGLE", id=s.id, degrees=round(s.degrees, 2), limit=limit,
                message=f"{text(s.id)}: {text(s.material)} stands at {text(round(s.degrees, 0))} degrees; it slides above {text(limit)}",
                suggestedFix=Obj(action="lowerSlope", id=s.id, degrees=limit)))
        return Obj(id=s.id, degrees=round(s.degrees, 2), limit=limit)
    metrics = [fn(v) for v in slopes]
    return report(violations, metrics)

def auditFlashSafety(signal, opts=undefined):
    """Counts flashes in a per-frame brightness signal, 0..1 of display white: a rise and fall
    (or the reverse) of 10 percent or more whose darker side is below 0.8.
    """
    fps, id, limit, change = fields(opts, fps=60, id="signal", limit=undefined, change=undefined)
    if limit is undefined:
        limit = ELEMENT_LIMITS.flashesPerSecond
    if change is undefined:
        change = ELEMENT_LIMITS.flashChange
    turns = []
    anchor = signal[0]
    direction = 0
    for i in range(1, len(signal)):
        d = signal[i] - anchor
        if direction >= 0 and d < 0 and direction == 0:
            if -d >= change:
                direction = -1
                turns.append(i)
                anchor = signal[i]
        elif direction == 0 and d >= change:
            direction = 1
            turns.append(i)
            anchor = signal[i]
        elif direction == 1:
            if d > 0:
                anchor = signal[i]
            elif -d >= change and signal[i] < 0.8:
                direction = -1
                turns.append(i)
                anchor = signal[i]
        elif direction == -1:
            if d < 0:
                anchor = signal[i]
            elif d >= change and anchor < 0.8:
                direction = 1
                turns.append(i)
                anchor = signal[i]
    # Two opposing changes make one flash.
    most = 0
    for i in range(len(turns)):
        n = 0
        while i + n < len(turns) and turns[i + n] - turns[i] < fps:
            n += 1
        most = max_pair(most, math.floor(n / 2))
    violations = [Obj(code="FLASH_SAFETY", id=id, flashes=most, limit=limit,
        message=f"{id}: {text(most)} flashes within one second; {text(limit)} is the limit",
        suggestedFix=Obj(action="fewerStrokes", id=id, strokes=limit))] if most > limit else []
    return report(violations, Obj(flashes=most, turns=len(turns)))


__all__ = ["ELEMENT_VIOLATION_CODES", "ELEMENT_LIMITS", "auditFallSpeed", "measureFallSpeeds", "auditWaveDispersion",
    "auditRippleSpeed", "measureAdvection", "auditGustAdvection", "auditWindCoherence", "auditFire", "auditPlumeRise",
    "auditParticleBudget", "auditParticleShimmer", "auditWeatherLighting", "auditRepose", "auditFlashSafety"]
