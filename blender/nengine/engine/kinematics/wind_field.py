# SPDX-License-Identifier: MIT
# Translated from src/kinematics/wind_field.js. Do not edit.
"""NEngine Scene Wind Field (Stateless, Zero-GC Sampling)

One field for everything that answers to air. A mean wind with a logarithmic height
profile carries two kinds of variation past the scene at the wind's own speed, so a gust
reaches the upwind tree before the curtain, and the curtain before the smoke:
  - turbulence: eight sinusoids whose amplitudes follow a surface-layer spectrum with a
    -5/3 tail (Simiu form as given by SINTEF, SIMA wind spectra)
  - gust fronts: single smooth pulses, either authored or placed by seed

Every value is a closed form of position, time, and seed. Resonant objects ask for
`respond`, the exact steady response of a damped oscillator to the same field, so a tree
sways at its own frequency and rings on after a gust without any stored state.

Interface shared by all fields: `sample`, `respond`, `mean`, `heading`, `arrival`,
`fronts`, and the marker `isWindField`. Azimuths follow the engine: 0 is +Z, positive
toward +X. `toward` is the direction the air moves to.
"""
import math
from ..js import (Float64Array, Obj, RangeError, at as js_at, default, div, fields, for_each, freeze_data, get, i32,
    irange, is_finite, is_integer, is_number, nil, power as js_power, put, sort, text, truthy, u32, undefined,
    with_getters)
from .springs import clamp

def hash2(x, y, seed=undefined):
    if seed is undefined:
        seed = 1729
    h = i32(x * 374761393.0 + y * 668265263.0 + seed * 1442695041.0)
    h = i32(i32(h ^ (h & 0xFFFFFFFF) >> 13) * 1274126177.0)
    return div(h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 16, 4294967295)

TAU = math.pi * 2
DEG = math.pi / 180
KARMAN = 0.41
REFERENCE_HEIGHT = 10

def force(n, id, lo, hi, cue):
    return freeze_data(Obj(force=n, id=id, speed=0.836 * js_power(n, 1.5), range=freeze_data([lo, hi]), cue=cue))

# Beaufort scale at 10 m in m/s; speed = 0.836 B^1.5. Cues are the scale's land signs.
BEAUFORT = freeze_data([force(0, "calm", 0, 0.2, "smoke rises vertically"), force(1, "light_air", 0.3, 1.5,
    "smoke drifts"), force(2, "light_breeze", 1.6, 3.3, "leaves rustle"), force(3, "gentle_breeze", 3.4, 5.4,
    "leaves and twigs in constant motion, light flags extend"), force(4, "moderate_breeze", 5.5, 7.9,
    "dust and loose paper lift, small branches move"), force(5, "fresh_breeze", 8.0, 10.7, "small trees sway"), force(6,
    "strong_breeze", 10.8, 13.8, "large branches move"), force(7, "near_gale", 13.9, 17.1, "whole trees move"), force(8,
    "gale", 17.2, 20.7, "twigs break")])

# Aerodynamic roughness length in metres.
TERRAIN_ROUGHNESS = freeze_data(Obj(open_sea=0.0002, snow=0.005, grass=0.03, crops=0.1, parkland=0.5, suburb=1.0))

def finite(v=undefined, label=undefined, fn=undefined, min_=undefined, max_=undefined):
    if min_ is undefined:
        min_ = -math.inf
    if max_ is undefined:
        max_ = math.inf
    if not is_number(v) or not is_finite(v) or v < min_ or v > max_:
        raise RangeError(f"{text(fn)}: {text(label)} must be finite within [{text(min_)}, {text(max_)}] (got {text(v)})")
    return v

def beaufortForce(speed):
    """Beaufort force of a 10 m wind speed."""
    finite(speed, "speed", "beaufortForce", 0)
    n = 0
    for b in BEAUFORT:
        if speed >= b.range[0]:
            n = b.force
    return n

def windProfile(z, roughness=undefined):
    """Mean speed at height `z` over the 10 m speed, neutral logarithmic profile."""
    if roughness is undefined:
        roughness = TERRAIN_ROUGHNESS.grass
    z0 = roughness
    return max(0, div(math.log(div(max(z, z0 * 1.02), z0)), math.log(div(REFERENCE_HEIGHT, z0))))

def gustSpectrumShape(f):
    """Shape of n S(n) against reduced frequency f = n z / U; unit scale, -5/3 law at large f."""
    return div(17 * f, js_power(1 + 9.5 * f, 5 / 3))

COMPONENTS = 8
REDUCED_MIN = 0.02
REDUCED_MAX = 2.6
FRONT_CELL = 13

# Unit pulse 0.5 (1 - cos(2 pi u)) on u in [0, 1].
def pulse(u, *_):
    return 0 if u <= 0 or u >= 1 else 0.5 - 0.5 * math.cos(TAU * u)

# Response at time q of a unit-gain oscillator to the one-sided force 0.5 (1 - cos(w q)).
def raisedCosineResponse(q, w, wn, zeta):
    if q <= 0:
        return 0
    wd = wn * math.sqrt(1 - zeta * zeta)
    e = math.exp(-zeta * wn * q)
    c = math.cos(wd * q)
    s = math.sin(wd * q)
    step = 1 - e * (c + div(zeta * wn, wd) * s)
    r = div(w, wn)
    den = (1 - r * r) ** 2 + (2 * zeta * r) ** 2
    a = div(1 - r * r, den)
    b = div(2 * zeta * r, den)
    forced = a * math.cos(w * q) + b * math.sin(w * q) - e * (a * c + div(zeta * wn * a + w * b, wd) * s)
    return 0.5 * (step - forced)

def createWindSample():
    """Preallocated output for `field.sample`."""
    return Obj(x=0, y=0, z=0, speed=0, along=0, across=0, gust=0, front=0)

def createWindField(opts=undefined):
    """Builds a steady-weather wind field.

      speed        mean wind at 10 m in m/s, or `beaufort` 0..8
      toward       heading in degrees the air moves to (default 58, the library's old default)
      roughness    metres or a `TERRAIN_ROUGHNESS` key (default 'grass')
      gustiness    0 steady .. 1 natural .. 2 squally; scales turbulence and seeded fronts
      fronts       'seeded' (default) or a list `[{ at, strength, duration }]`: arrival time of
                   the peak at the origin in seconds, peak rise as a share of the mean speed,
                   and length in seconds
      seed
    """
    if opts is undefined:
        opts = Obj()
    fn = "createWindField"
    o = opts or Obj()
    speed = finite(get(o, "speed"), "speed", fn, 0, 40) if get(o,
        "speed") is not undefined else 0.836 * js_power(finite(default(get(o, "beaufort"), 2), "beaufort", fn, 0, 8),
        1.5)
    toward = finite(default(get(o, "toward"), 58), "toward", fn, -720, 720)
    z0 = TERRAIN_ROUGHNESS[get(o, "roughness")] if isinstance(get(o, "roughness"),
        str) else TERRAIN_ROUGHNESS.grass if nil(get(o, "roughness")) else get(o, "roughness")
    finite(z0, "roughness", fn, 1e-5, 2)
    gustiness = finite(default(get(o, "gustiness"), 1), "gustiness", fn, 0, 2)
    seed = i32(finite(default(get(o, "seed"), 1), "seed", fn))
    authored = [Obj(at=finite(f.at, "front.at", fn), strength=finite(default(f.strength, 0.6), "front.strength", fn, 0,
        3), duration=finite(default(f.duration, 4), "front.duration", fn, 0.4, 60)) for f in get(o,
        "fronts")] if isinstance(get(o, "fronts"), list) else None
    if get(o, "fronts") is not undefined and not truthy(authored) and get(o, "fronts") != "seeded":
        raise RangeError(f"{fn}: fronts must be 'seeded' or a list")

    wx = math.sin(toward * DEG)
    wz = math.cos(toward * DEG)
    # Surface-layer turbulence: sigma = 2.5 u*, so its intensity at 10 m is 1 / ln(10 / z0).
    sigma = div(gustiness * speed, math.log(div(REFERENCE_HEIGHT, z0)))
    carrier = max(speed, 0.05)

    omega = Float64Array(COMPONENTS)
    amp = Float64Array(COMPONENTS)
    phase = Float64Array(COMPONENTS)
    phaseV = Float64Array(COMPONENTS)
    slant = Float64Array(COMPONENTS)
    power = 0
    for i in range(COMPONENTS):
        u = (i + 0.2 + 0.6 * hash2(i, 3, seed)) / COMPONENTS
        f = REDUCED_MIN * js_power(REDUCED_MAX / REDUCED_MIN, u)
        omega[i] = TAU * f * speed / REFERENCE_HEIGHT
        amp[i] = math.sqrt(gustSpectrumShape(f))
        power += 0.5 * amp[i] * amp[i]
        phase[i] = TAU * hash2(i, 7, seed)
        phaseV[i] = TAU * hash2(i, 11, seed)
        slant[i] = 0.7 * (hash2(i, 13, seed) - 0.5)
    for i in range(COMPONENTS):
        amp[i] *= div(sigma, math.sqrt(power))

    front = Obj(at=0, strength=0, duration=1)

    # Fills `front` with the pulse of a seeded cell.
    def seeded(cell):
        front.at = (cell + 0.25 + 0.5 * hash2(cell, 17, seed)) * FRONT_CELL
        front.strength = gustiness * (0.35 + 0.4 * hash2(cell, 19, seed))
        front.duration = 3.2 + 2.4 * hash2(cell, 23, seed)
        return front

    # Sums `kernel(q, front)` over the fronts that matter at retarded time `q`.
    def overFronts(q, reach, wn, zeta):
        sum = 0
        if speed <= 0:
            return 0
        n0 = 0 if truthy(authored) else math.floor((q - reach) / FRONT_CELL) - 1
        n1 = len(authored) - 1 if truthy(authored) else math.floor(q / FRONT_CELL) + 1
        for n in range(n0, n1 + 1):
            f = js_at(authored, n) if truthy(authored) else seeded(n)
            s = q - (f.at - 0.5 * f.duration)
            if s <= 0 or s > f.duration + reach:
                continue
            if wn == 0:
                sum += f.strength * pulse(div(s, f.duration))
            else:
                w = div(TAU, f.duration)
                sum += f.strength * (raisedCosineResponse(s, w, wn, zeta) - raisedCosineResponse(s - f.duration, w, wn,
                    zeta))
        return sum

    def heading(_t, out=undefined, *_):
        if out is undefined:
            out = [0, 0, 0]
        put(out, 0, wx)
        put(out, 1, 0)
        put(out, 2, wz)
        return out
    def sample(x, y=undefined, z=undefined, t=undefined, out=undefined, *_):
        if out is undefined:
            out = createWindSample()
        s = x * wx + z * wz
        c = -x * wz + z * wx
        q = t - s / carrier
        u = 0
        v = 0
        for i in range(COMPONENTS):
            a = omega[i] * q + omega[i] / carrier * slant[i] * c
            u += amp[i] * math.sin(a + phase[i])
            v += amp[i] * math.sin(1.13 * a + phaseV[i])
        p = windProfile(y, z0)
        near = math.sqrt(p)
        surge = overFronts(q, 0, 0, 0)
        along = max(0, speed * p * (1 + surge) + u * near)
        across = 0.6 * v * near
        out.along = along
        out.across = across
        out.x = along * wx - across * wz
        out.y = 0
        out.z = along * wz + across * wx
        out.speed = math.hypot(along, across)
        out.gust = div(along, speed * p) - 1 if speed * p > 1e-6 else 0
        out.front = surge
        return out
    def respond(x, y, z, t, f0, zeta=undefined, *_):
        if zeta is undefined:
            zeta = 0.08
        if speed <= 0:
            return 0
        wn = TAU * max(0.02, f0)
        d = clamp(zeta, 0.005, 0.95)
        s = x * wx + z * wz
        c = -x * wz + z * wx
        q = t - s / carrier
        sum = 0
        for i in range(COMPONENTS):
            r = omega[i] / wn
            re = 1 - r * r
            im = 2 * d * r
            gain = div(1, math.sqrt(re * re + im * im))
            lag = math.atan2(im, re)
            sum += amp[i] * gain * math.sin(omega[i] * q + omega[i] / carrier * slant[i] * c + phase[i] - lag)
        p = windProfile(y, z0)
        memory = min(40, div(5, d * wn))
        return sum * math.sqrt(p) + speed * p * overFronts(q, memory, wn, d)
    def arrival(x, z, t=undefined, *_):
        if t is undefined:
            t = 0
        return t + (x * wx + z * wz) / carrier
    def fronts(t0, t1, *_):
        out = []
        if speed <= 0:
            return out
        def push(f=undefined, *_):
            if f.at >= t0 and f.at < t1 and f.strength > 0:
                out.append(Obj(time=f.at, onset=f.at - 0.5 * f.duration, duration=f.duration, strength=f.strength,
                    peakSpeed=speed * (1 + f.strength)))
        if truthy(authored):
            for_each(authored, push)
        else:
            for n in range(math.floor(t0 / FRONT_CELL) - 1, math.floor(t1 / FRONT_CELL) + 1 + 1):
                push(seeded(n))
        return sort(out, lambda a, b: a.time - b.time)
    field = Obj(isWindField=True, speed=speed, toward=toward, roughness=z0, gustiness=gustiness, seed=seed, 
# Speed at which gusts and turbulence cross the scene.
frontSpeed=carrier, mean=lambda y, *_: speed * windProfile(y, z0), heading=heading, 
# Wind velocity at a point; `gust` is the fluctuation over the mean, `front` 0..1+.
sample=sample, 
# Velocity fluctuation along the wind in m/s as felt by an object that can only follow
# it as a damped oscillator of natural frequency `f0` (Hz) and damping ratio `zeta`.
respond=respond, 
# Time at which air that crosses the origin at `t` reaches a point.
arrival=arrival, 
# Gust fronts whose peak passes the origin in [t0, t1).
fronts=fronts)
    return freeze_data(field)

def createWindTimeline(entries):
    """Joins fields along a timeline: `[{ at, glide, field }]`, each taking over from the one
    before during `glide` seconds from `at`. Velocities blend, so no phase ever jumps.
    """
    fn = "createWindTimeline"
    if not isinstance(entries, list) or not len(entries) or any(not get(get(e, "field"),
            "isWindField") for e in entries):
        raise RangeError(f"{fn}: expected a non-empty list of {{ at, glide, field }}")
    list_ = sort([Obj(at=finite(default(e.at, 0), "at", fn), glide=finite(default(e.glide, 0), "glide", fn, 0),
        field=e.field, order=i) for i, e in enumerate(entries)], lambda a, b: got if truthy(got := a.at - b.at)
        else a.order - b.order)
    if len(list_) == 1:
        return list_[0].field

    span = Obj(a=list_[0].field, b=list_[0].field, w=0)

    def locate(t, *_):
        i = 0
        while i + 1 < len(list_) and t >= list_[i + 1].at:
            i += 1
        e = list_[i]
        span.b = e.field
        span.a = js_at(list_, i - 1).field if i > 0 else e.field
        u = clamp((t - e.at) / e.glide, 0, 1) if e.glide > 0 and i > 0 else 1
        span.w = u * u * u * (u * (u * 6 - 15) + 10)
        return span

    other = createWindSample()
    dir = [0, 0, 0]
    def mix(a, b=undefined, w=undefined, *_):
        return a + (b - a) * w
    def speed(*_):
        return list_[len(list_) - 1].field.speed
    def toward(*_):
        return list_[len(list_) - 1].field.toward
    def roughness(*_):
        return list_[len(list_) - 1].field.roughness
    def frontSpeed(*_):
        return list_[len(list_) - 1].field.frontSpeed
    def mean(y, t=undefined, *_):
        if t is undefined:
            t = 0
        src = locate(t)
        a, b, w = src.a, src.b, src.w
        return mix(a.mean(y, t), b.mean(y, t), w)
    def heading(t=undefined, out=undefined, *_):
        if t is undefined:
            t = 0
        if out is undefined:
            out = [0, 0, 0]
        src = locate(t)
        a, b, w = src.a, src.b, src.w
        a.heading(t, dir)
        ax = dir[0] * a.speed * (1 - w)
        az = dir[2] * a.speed * (1 - w)
        b.heading(t, dir)
        x = ax + dir[0] * b.speed * w
        z = az + dir[2] * b.speed * w
        len_ = math.hypot(x, z)
        put(out, 0, x / len_ if len_ > 1e-6 else dir[0])
        put(out, 1, 0)
        put(out, 2, z / len_ if len_ > 1e-6 else dir[2])
        return out
    def sample(x, y=undefined, z=undefined, t=undefined, out=undefined, *_):
        if out is undefined:
            out = createWindSample()
        src = locate(t)
        a, b, w = src.a, src.b, src.w
        if w >= 1 or a == b:
            return b.sample(x, y, z, t, out)
        a.sample(x, y, z, t, other)
        b.sample(x, y, z, t, out)
        for k in ["x", "y", "z", "along", "across", "gust", "front"]:
            out[k] = mix(other[k], out[k], w)
        out.speed = math.hypot(out.x, out.z)
        return out
    def respond(x, y, z, t, f0, zeta, *_):
        src = locate(t)
        a, b, w = src.a, src.b, src.w
        if w >= 1 or a == b:
            return b.respond(x, y, z, t, f0, zeta)
        return mix(a.respond(x, y, z, t, f0, zeta), b.respond(x, y, z, t, f0, zeta), w)
    def arrival(x, z, t=undefined, *_):
        if t is undefined:
            t = 0
        src = locate(t)
        a, b, w = src.a, src.b, src.w
        return (a if w < 0.5 else b).arrival(x, z, t)
    def fronts(t0, t1, *_):
        out = []
        for i in range(len(list_)):
            from_ = -math.inf if i == 0 else list_[i].at
            to = list_[i + 1].at if i + 1 < len(list_) else math.inf
            lo = max(t0, from_)
            hi = min(t1, to)
            if hi > lo:
                out.extend(list_[i].field.fronts(lo, hi))
        return out
    return freeze_data(with_getters(Obj(isWindField=True, entries=list_, speed=undefined, toward=undefined,
        roughness=undefined, frontSpeed=undefined, mean=mean, heading=heading, sample=sample, respond=respond,
        arrival=arrival, fronts=fronts), speed=speed, toward=toward, roughness=roughness, frontSpeed=frontSpeed))

def createDriftTable(field, opts=undefined):
    """Distance the air travels between two times, for anything carried by it. Air speed at a
    fixed height is integrated on an absolute time grid with a three-point Gauss rule, and
    looked up with a cubic that matches both distance and velocity. The grid never moves with
    the frame, so a particle's path is the same whichever frame asks.

      table.load(t, x, z)   prepares [t - back, t + ahead] for air passing the point (x, z)
      table.between(a, b, out)   writes the [x, z] displacement of the air passing that point
                                 from time a to time b
      table.leaving(a, b, out)   the same for something that left the point at `a`
      table.arriving(a, b, out)  the same for something that gets there at `b`

    Gusts move at the wind's own speed, so whatever drifts keeps nearly in step with the gust
    around it and meets the change of wind stretched out in time. The last two allow for that.
    """
    height, back, ahead, step, x0, z0 = fields(opts, height=2.5, back=0, ahead=8, step=0.25, x=0, z=0)
    fn = "createDriftTable"
    if not get(field, "isWindField"):
        raise RangeError(f"{fn}: expected a wind field")
    finite(step, "step", fn, 0.02, 2)
    count = math.ceil(div(back + ahead, step)) + 4
    px = Float64Array(count)
    pz = Float64Array(count)
    vx = Float64Array(count)
    vz = Float64Array(count)
    w = createWindSample()
    G = math.sqrt(0.6) * 0.5
    first = 0
    loaded = math.nan
    atX = math.nan
    atZ = math.nan
    free = 0  # speed at which gusts travel
    usual = 1  # share of it by which they outrun what drifts in the mean wind

    def load(t=undefined, x=undefined, z=undefined, *_):
        nonlocal free, usual, loaded, atX, atZ, first
        if x is undefined:
            x = x0
        if z is undefined:
            z = z0
        free = field.mean(REFERENCE_HEIGHT, t)
        usual = max(0.05, 1 - field.mean(height, t) / free) if free > 1e-6 else 1
        base = math.floor(div(t - back, step)) - 1
        if base == loaded and x == atX and z == atZ:
            return table
        loaded = base
        atX = x
        atZ = z
        first = base
        sx = 0
        sz = 0
        for i in range(count):
            t0 = (base + i) * step
            field.sample(x, height, z, t0, w)
            px[i] = sx
            pz[i] = sz
            vx[i] = w.x
            vz[i] = w.z
            ix = 0
            iz = 0
            for k in range(-1, 1 + 1):
                field.sample(x, height, z, t0 + step * (0.5 + k * G), w)
                g = 8 / 18 if k == 0 else 5 / 18
                ix += g * w.x
                iz += g * w.z
            sx += ix * step
            sz += iz * step
        return table

    def hermite(p, v, t, *_):
        f = clamp(div(t, step) - first, 0, count - 1.000001)
        i = math.floor(f)
        u = f - i
        u2 = u * u
        u3 = u2 * u
        return (2 * u3 - 3 * u2 + 1) * p[i] + (u3 - 2 * u2 + u) * step * v[i] + (3 * u2 - 2 * u3) * p[i + 1] + (u3
            - u2) * step * v[i + 1]

    # Drift over `span` seconds (either way) of what is at the table's place at time `at`. The
    # second pass uses the speed found by the first, which a gust raises above the mean.
    def ride(at, span, out):
        lag = usual
        for pass_ in range(2):
            table.between(at, at + span * lag, out)
            out[0] = div(out[0], lag)
            out[1] = div(out[1], lag)
            if pass_ or not free > 1e-6 or abs(span) < 1e-6:
                break
            lag = clamp(1 - div(div(math.hypot(out[0], out[1]), abs(span)), free), 0.12, 1)
        return out

    def between(a, b, out, *_):
        out[0] = hermite(px, vx, b) - hermite(px, vx, a)
        out[1] = hermite(pz, vz, b) - hermite(pz, vz, a)
        return out
    def arriving(a, b, out, *_):
        ride(b, a - b, out)
        out[0] = -out[0]
        out[1] = -out[1]
        return out
    table = Obj(load=load, between=between, leaving=lambda a, b, out, *_: ride(a, b - a, out), arriving=arriving)
    return table

def createDriftRow(field, opts=undefined):
    """Drift of the air across a whole set: a row of drift tables along the wind, so a gust carries
    the rain or snow it has reached and leaves the rest alone until it arrives. `shift` is the
    longest time in seconds a gust may need between a table and the thing that reads it.

      row.load(t)   prepares the row for the field's heading at `t`
      row.arriving(x, z, a, b, out)   drift `[x, z]` from time a to b of what reaches (x, z) at b
    """
    x, z, reach, count, height, back, ahead, step, shift = fields(opts, x=0, z=0, reach=5, count=5, height=2.5, back=0,
        ahead=8, step=0.25, shift=2.5)
    if not is_integer(count) or count < 2 or count > 16 or not reach > 0:
        raise RangeError("createDriftRow: needs 2 to 16 tables and a positive reach")
    tables = [createDriftTable(field, Obj(height=height, back=back + shift, ahead=ahead + shift,
        step=step)) for _ in irange(count)]
    gap = div(2 * reach, count - 1)
    h = [0, 0, 0]
    pace = 0  # seconds a gust needs per metre
    other = [0, 0]
    def load(t=undefined, *_):
        nonlocal pace
        field.heading(t, h)
        pace = 1 / max(0.05, field.mean(REFERENCE_HEIGHT, t))
        for i in irange(count):
            s = (div(i, count - 1) * 2 - 1) * reach
            tables[i].load(t, x + h[0] * s, z + h[2] * s)
        return row
    def arriving(px, pz, a, b=undefined, out=undefined, *_):
        at = (div((px - x) * h[0] + (pz - z) * h[2], reach) + 1) * 0.5 * (count - 1)
        i = clamp(math.floor(at), 0, count - 2)
        u = clamp(at - i, 0, 1)
        # Each neighbour is read at the moment the same air passes it, also from beyond the row.
        early = clamp((at - i) * gap * pace, -shift, shift)
        late = clamp((i + 1 - at) * gap * pace, -shift, shift)
        tables[i].arriving(a - early, b - early, out)
        tables[i + 1].arriving(a + late, b + late, other)
        out[0] += (other[0] - out[0]) * u
        out[1] += (other[1] - out[1]) * u
        return out
    row = Obj(load=load, arriving=arriving)
    return row

def airVelocity(wind):
    """Any wind input as `(x, y, z, t, out) => out` with `out` as `[x, y, z]` in m/s: takes a wind
    field, a function of that form, or null. Objects that bend in moving air read it.
    """
    if not wind:
        return None
    if callable(wind):
        return wind
    if not get(wind, "isWindField"):
        raise RangeError("airVelocity: expected a wind field or a function")
    s = createWindSample()
    def fn(x, y, z, t, out, *_):
        wind.sample(x, y, z, t, s)
        out[0] = s.x
        out[1] = s.y
        out[2] = s.z
        return out
    return fn

def flameDraught(field, x, y, z, t, opts=undefined, out=None):
    """Draught on a small flame for `evalFlicker`: how disturbed it burns, how far it leans, and
    how close it is to going out. The lean compares the wind with the flame's own rise,
    1.9 Q^(1/5) m/s for Q in kW (McCaffrey scaling, unverified here). Without a `field`, `x` and
    `z` are the air velocity itself in m/s.
    """
    heatReleaseKw, shelter, blowout = fields(opts, heatReleaseKw=0.08, shelter=0, blowout=3.2)
    res = out or Obj(draught=0, leanX=0, leanZ=0, gutter=0, speed=0)
    if field:
        field.sample(x, y, z, t, _draught)
    else:
        _draught.x = x
        _draught.z = z
    open = 1 - clamp(shelter, 0, 1)
    vx = _draught.x * open
    vz = _draught.z * open
    speed = math.hypot(vx, vz)
    rise = 1.9 * js_power(max(1e-3, heatReleaseKw), 0.2)
    rawTilt = math.atan(div(speed, rise))
    tilt = rawTilt if rawTilt <= 1 else 1 + 0.25 * math.tanh((rawTilt - 1) / 0.25)
    res.speed = speed
    res.draught = min(2, 1.6 * div(speed, rise))
    # Mesh rotations: +x tips the flame toward +z, -z tips it toward +x.
    res.leanX = tilt * vz / speed if speed > 1e-9 else 0
    res.leanZ = -tilt * vx / speed if speed > 1e-9 else 0
    g = clamp(div(speed - 0.45 * blowout, 0.55 * blowout), 0, 1)
    res.gutter = g * g * (3 - 2 * g)
    return res

_draught = createWindSample()

def applyDraught(emitter, field, t, opts=undefined):
    """Feeds a tagged emitter's flicker from the wind at its anchor. Call before `pool.update`."""
    if opts is undefined:
        opts = undefined
    if not get(get(emitter, "anchor"), "isObject3D") or not truthy(emitter.flicker):
        raise RangeError("applyDraught: expected a tagged emitter")
    e = emitter.anchor.matrixWorld.elements
    d = flameDraught(field, e[12], e[13], e[14], t, opts, _applied)
    emitter.flicker.draught = d.draught
    emitter.flicker.windLeanX = d.leanX
    emitter.flicker.windLeanZ = d.leanZ
    emitter.flicker.gutter = d.gutter
    return d

_applied = Obj(draught=0, leanX=0, leanZ=0, gutter=0, speed=0)

__all__ = ["BEAUFORT", "TERRAIN_ROUGHNESS", "beaufortForce", "windProfile", "gustSpectrumShape", "createWindSample",
    "createWindField", "createWindTimeline", "createDriftTable", "createDriftRow", "airVelocity", "flameDraught",
    "applyDraught"]
