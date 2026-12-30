# SPDX-License-Identifier: MIT
# Translated from src/library/weather_elements.js. Do not edit.
"""NEngine Weather Elements: Rain, Snow, Leaves, Dust & Breath

Each builder returns a group whose `api.update(t, conditions)` places every mark as a
closed form of time. Conditions share one shape: `{ wind, tones, ... }` with a field from
`createWindField` and light tones from `weather.tones`. The number drawn is a stylised
fraction of nature's; `info.drawnShare` states it.
"""
import math
from ..js import (Float32Array, Float64Array, Map, Obj, RangeError, assign, at as js_at, bump, div, every, fields,
    has_own, irange, is_finite, is_integer, join, keys, length as js_length, merge, nil, power, put, rem, text,
    undefined, whole)
from ..core import three as T
from ..core.math import clamp, hash2
from ..kinematics.wind_field import createDriftRow, createDriftTable, createWindField, createWindSample
from ..kinematics.fallout import (breathVisibility, dropConcentration, dropQuantile, dropSizeSlope, dustTransport,
    LEAF_FALL, rainFallSpeed, SNOW_TYPES, snowFallSpeed, streakLength)
from ..kinematics.water_waves import groupSpeed
from .element_marks import createMarkBatch, DEFAULT_TONES, lampLight
from .common import expose, seat, uid

TAU = math.pi * 2

def smooth(a, b=undefined, x=undefined):
    u = clamp(div(x - a, b - a))
    return u * u * (3 - 2 * u)
STILL = createWindField(Obj(speed=0))
SPLASH_SECONDS = 0.62

def area(o, fn=undefined, *_):
    a = merge(Obj(minX=-4, maxX=4, minZ=-3, maxZ=3), o or Obj())
    if not a.maxX > a.minX or not a.maxZ > a.minZ or not every([a.minX, a.maxX, a.minZ, a.maxZ], is_finite):
        raise RangeError(f"{text(fn)}: area needs finite minX < maxX and minZ < maxZ")
    return a

# Falling marks carried by the wind across a set that repeats beyond its edges. One mark stands
# for all its repeats; each repeat lands a whole width away, meets the air of its own path, and
# is seen only while it crosses the set. Near an edge both the one leaving and the one coming in
# are found, so nothing ever jumps from side to side.
def createRepeats(minX, spanX, minZ, spanZ):
    m = [0, 0]
    nx = [0, 0]
    nz = [0, 0]
    def pick(v, span=undefined, list_=undefined, *_):
        n = -math.floor(div(v, span))
        list_[0] = n
        # The repeat beyond the nearer edge may already have come in on a stronger gust.
        list_[1] = n + 1 if v + n * span < 0.5 * span else n - 1
        return 2
    def find(row=undefined, x1=undefined, z1=undefined, a=undefined, b=undefined, alone=undefined, *_):
        if alone is undefined:
            alone = False
        found.count = 0
        row.arriving(x1, z1, a, b, m)
        x0 = x1 - m[0]
        z0 = z1 - m[1]
        if alone:
            put(found.x, 0, x0 - spanX * math.floor(div(x0 - minX, spanX)))
            put(found.z, 0, z0 - spanZ * math.floor(div(z0 - minZ, spanZ)))
            found.count = 1
            return found
        cx = pick(x0 - minX, spanX, nx)
        cz = pick(z0 - minZ, spanZ, nz)
        for i in range(cx):
            for k in range(cz):
                x = x0
                z = z0
                if js_at(nx, i) or js_at(nz, k):
                    lx = x1 + nx[i] * spanX
                    lz = z1 + nz[k] * spanZ
                    row.arriving(lx, lz, a, b, m)
                    x = lx - m[0]
                    z = lz - m[1]
                if x <= minX or x >= minX + spanX or z <= minZ or z >= minZ + spanZ:
                    continue
                put(found.x, found.count, x)
                put(found.z, bump(found, "count", 1), z)
        return found
    found = Obj(count=0, x=[0, 0, 0, 0], z=[0, 0, 0, 0], 
# Places at time `a` of the mark that lands on (x1, z1) at time `b`, and of its repeats.
# `alone` skips the repeats, for marks blown so far that the set is only a window on them:
# the one mark then comes round again at the opposite edge.
find=find)
    return found

# Room for the repeats that are seen while they cross the edges.
def withRepeats(capacity):
    return math.ceil(1.2 * capacity) + 2

# Height of whatever a falling mark meets at (x, z): the highest listed surface, or ground.
def landingHeight(surfaces, x, z, ground):
    y = ground
    for i in range(len(surfaces)):
        s = surfaces[i]
        if x < s.minX or x > s.maxX or z < s.minZ or z > s.maxZ:
            continue
        h = s.y if nil(s.yEnd) else s.y + div((s.yEnd - s.y) * (z - s.minZ), s.maxZ - s.minZ)
        if h > y:
            y = h
    return y

def createRainfall(K, parent, opts=undefined):
    """Rain with splashes. Drop sizes follow the Marshall-Palmer distribution for the rate, each
    falls at its own terminal speed, leans with the local wind, and smears over `exposure`.

      area       ground rectangle that shows splashes; rain also falls in a margin around it
      surfaces   `[{ minX, maxX, minZ, maxZ, y }]` tops that catch rain and shelter what is below
                 Optional yEnd gives the height at maxZ for an awning starting at y at minZ.
      puddles    `[{ x, z, rx, rz }]` ellipses where drops throw spreading rings
      capacity   drops at `maxRate` mm/h
      exposure   shutter time in seconds; the default 1/60 joins streaks end to end at 60 fps, so
                 drops read as falling instead of blinking (1/120 is a 180 degree shutter)

    `api.update(t, { rate, wind, tones })`; `rate` in mm/h.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createRainfall"
    land = area(opts.area, fn)
    top, groundY, margin, capacity, maxRate, exposure, seed, surfaces, puddles, opacity = fields(opts, top=6, groundY=0,
        margin=2.4, capacity=1800, maxRate=60, exposure=undefined, seed=1, surfaces=[], puddles=[], opacity=0.62)
    if exposure is undefined:
        exposure = 1 / 60
    for s in surfaces:
        if not nil(s.yEnd) and (not is_finite(s.yEnd) or not is_finite(s.y) or not s.maxZ > s.minZ):
            raise RangeError("createRainfall: a sloped surface needs finite heights and a positive Z span")
    if not top > groundY + 0.5:
        raise RangeError(f"{fn}: top must be at least 0.5 m above groundY")
    if not maxRate > 0 or not (exposure > 0 and exposure <= 0.1):
        raise RangeError(f"{fn}: maxRate must be positive and exposure within (0, 0.1]")
    g = seat(K.dynamic(parent, uid("Rainfall", opts.name)), Obj())
    streaks = createMarkBatch(g, Obj(kind="streak", capacity=withRepeats(capacity), name=f"{text(g.name)}.drops",
        minPixels=0.62))
    rings = createMarkBatch(g, Obj(kind="ring", capacity=math.ceil(capacity * 0.7), name=f"{text(g.name)}.rings",
        renderOrder=9))
    spray = createMarkBatch(g, Obj(kind="disc", capacity=math.ceil(capacity * 0.8), name=f"{text(g.name)}.spray",
        minPixels=0.6))

    minX = land.minX - margin
    minZ = land.minZ - margin
    spanX = land.maxX - land.minX + 2 * margin
    spanZ = land.maxZ - land.minZ + 2 * margin
    size = Float64Array(capacity)
    fall = Float64Array(capacity)
    phase = Float64Array(capacity)
    keep = Float64Array(capacity)
    sMax = dropSizeSlope(maxRate)
    for i in irange(capacity):
        size[i] = dropQuantile(div(i + 0.5, capacity), maxRate, 0.7, 5)
        fall[i] = rainFallSpeed(size[i])
        phase[i] = hash2(i, 3, seed)
        keep[i] = hash2(i, 5, seed)
    ringSpeed = groupSpeed(TAU / 0.045)
    bins = 7
    windX = Float64Array(bins)
    windZ = Float64Array(bins)
    w = createWindSample()
    c = [0, 0, 0]
    heading = [0, 0, 0]
    reach = 0.5 * math.hypot(spanX, spanZ)
    cx = minX + spanX / 2
    cz = minZ + spanZ / 2
    # Air each drop still has to cross, or has crossed since it passed the ground outside the set.
    rows = Map()
    slowest = rainFallSpeed(0.7)
    places = createRepeats(minX, spanX, minZ, spanZ)
    def inPuddle(x, z):
        for i in range(len(puddles)):
            p = puddles[i]
            dx = div(x - p.x, p.rx)
            dz = div(z - p.z, p.rz)
            if dx * dx + dz * dz < 0.86:
                return True
        return False

    def update(t=undefined, opts=undefined, *_):
        rate, wind, tones = fields(opts, rate=0, wind=STILL, tones=DEFAULT_TONES)
        if not is_finite(t) or not rate >= 0:
            raise RangeError(f"{fn}.update: t must be finite and rate >= 0")
        streaks.begin()
        rings.begin()
        spray.begin()
        if rate > 0.02:
            slope = dropSizeSlope(min(rate, maxRate))
            wind.heading(t, heading)
            for b in range(bins):
                s = (div(b, bins - 1) * 2 - 1) * reach
                wind.sample(cx + heading[0] * s, 0.45 * top, cz + heading[2] * s, t, w)
                windX[b] = w.x
                windZ[b] = w.z
            row = rows.get(wind)
            if not row:
                rows.set(wind, (row := createDriftRow(wind, Obj(x=cx, z=cz, reach=reach, count=bins, height=0.45 * top,
                    back=div(3.5, slowest), ahead=div(top - groundY, slowest) + 0.3))))
            row.load(t)
            # Drops lens a wide view of the sky, so they look a little brighter than the air behind.
            base0 = 1.15 * (tones.zenith[0] + tones.horizon[0])
            base1 = 1.15 * (tones.zenith[1] + tones.horizon[1])
            base2 = 1.15 * (tones.zenith[2] + tones.horizon[2])
            for i in irange(capacity):
                d = size[i]
                share = math.exp((sMax - slope) * d)
                on = smooth(-0.02, 0.02, share - keep[i])
                if on <= 0:
                    continue
                v = fall[i]
                period = div(top - groundY, v) + SPLASH_SECONDS
                cycle = div(t, period) + phase[i]
                n = math.floor(cycle)
                y = top - v * (cycle - n) * period
                x1 = minX + spanX * hash2(i, n, seed + 11)
                z1 = minZ + spanZ * hash2(i, n, seed + 29)
                y1 = landingHeight(surfaces, x1, z1, groundY)
                inside = y1 > groundY or x1 >= land.minX and x1 <= land.maxX and z1 >= land.minZ and z1 <= land.maxZ
                if y > y1 or not inside:
                    at = clamp(div((x1 - cx) * heading[0] + (z1 - cz) * heading[2],
                        reach) * 0.5 + 0.5) * (bins - 1.0001)
                    b = math.floor(at)
                    u_2 = at - b
                    wx = windX[b] + (windX[b + 1] - windX[b]) * u_2
                    wz = windZ[b] + (windZ[b + 1] - windZ[b]) * u_2
                    # The drop drifts with the air of every moment until it lands, so a gust speeds it up.
                    places.find(row, x1, z1, t, t + div(y - y1, v))
                    half = 0.5 * streakLength(1, exposure)
                    seen = on * smooth(top, top - 0.7, y) * smooth(groundY - 3.2, groundY - 1.2, y)
                    for q in irange(places.count):
                        x = places.x[q]
                        z = places.z[q]
                        if len(surfaces) and y > groundY and y <= landingHeight(surfaces, x, z, groundY):
                            continue
                        fade = seen * smooth(0, 0.5, min(x - minX, minX + spanX - x, z - minZ, minZ + spanZ - z))
                        put(c, 0, base0)
                        put(c, 1, base1)
                        put(c, 2, base2)
                        lampLight(tones, x, y, z, 0.16, c)
                        streaks.push(x, y + half * v, z, wx * half, -v * half, wz * half, 0.0017 * power(d, 0.7),
                            opacity * fade * (0.55 + 0.12 * d), 0, c[0], c[1], c[2])
                    continue
                # Landed: a ring, and for bigger drops a few droplets thrown up around it.
                age = div(y1 - y, v)
                wet = y1 == groundY and inPuddle(x1, z1)
                life = SPLASH_SECONDS if wet else 0.24
                if age >= life:
                    continue
                u = age / life
                radius = 0.012 + ringSpeed * age * 0.62 if wet else (0.010 + 0.007 * d) * math.sqrt(u)
                put(c, 0, base0)
                put(c, 1, base1)
                put(c, 2, base2)
                lampLight(tones, x1, y1 + 0.05, z1, 0.10, c)
                rings.push(x1, y1 + 0.004, z1, 0, 0, 0, max(0.004, radius), on * (0.36 if wet else 0.30) * power(1 - u,
                    1.4) * smooth(0, 0.12, u) * clamp(d / 1.6), 0.10 if wet else 0.24, c[0], c[1], c[2])
                if d > 1.15:
                    for k in range(2):
                        az = TAU * hash2(i * 3 + k, n, seed + 41)
                        up = (0.55 + 0.35 * d * 0.5) * (0.7 + 0.6 * hash2(i * 3 + k, n, seed + 43))
                        out = 0.16 + 0.22 * hash2(i * 3 + k, n, seed + 47)
                        yy = y1 + up * age - 4.905 * age * age
                        if yy < y1:
                            continue
                        spray.push(x1 + math.cos(az) * out * age, yy, z1 + math.sin(az) * out * age, 0, 0, 0, 0.0028,
                            on * 0.6 * (1 - u), 0.3, c[0], c[1], c[2])
        streaks.commit()
        rings.commit()
        spray.commit()
        return g

    update(0, Obj())
    volume = spanX * spanZ * (top - groundY)
    return expose(g, Obj(update=update), Obj(), Obj(kind="rain", capacity=capacity, batches=Obj(streaks=streaks,
        rings=rings, spray=spray), fallSpeed=lambda i=undefined, *_: fall[i], dropSize=lambda i=undefined, *_: size[i],
        drawnShare=div(capacity, dropConcentration(maxRate, 0.7, 5) * volume), budget=streaks.capacity + rings.capacity
        + spray.capacity))

def createSnowfall(K, parent, opts=undefined):
    """Snowfall. Flakes fall at the measured speed for their type and size, sway, and ride the
    wind along its integrated path.

    Optional surface(x, z, t) returns a height or -Infinity off the field. Flakes
    disappear at first contact. Use a collisionStep shorter than the crossing time.

    `api.update(t, { intensity, wind, tones })` with `intensity` 0..1 of the capacity.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createSnowfall"
    land = area(opts.area, fn)
    top, groundY, margin, capacity, type_, seed, surfaces, opacity = fields(opts, top=6, groundY=0, margin=1.6,
        capacity=900, type="aggregate", seed=1, surfaces=[], opacity=0.92)
    surface, collisionStep = fields(opts, surface=None, collisionStep=undefined)
    if collisionStep is undefined:
        collisionStep = 1 / 24
    law = SNOW_TYPES[type_]
    if not has_own(SNOW_TYPES, type_):
        raise RangeError(f"{fn}: unknown type \"{text(type_)}\" (expected {join(keys(SNOW_TYPES), ", ")})")
    if not every([top, groundY, seed, margin], is_finite) or not top > groundY + 0.5 or margin < 0:
        raise RangeError(f"{fn}: expected finite seed, nonnegative margin and top more than 0.5 m above groundY")
    if not is_integer(capacity) or capacity < 1:
        raise RangeError(f"{fn}: expected a positive integer capacity")
    if surface is not None and not callable(surface):
        raise RangeError(f"{fn}: expected surface(x, z, t)")
    if not is_finite(collisionStep) or collisionStep <= 0 or not is_integer(math.ceil(div(top - groundY,
            collisionStep))):
        raise RangeError(f"{fn}: expected a positive finite collisionStep")
    g = seat(K.dynamic(parent, uid("Snowfall", opts.name)), Obj())
    flakes = createMarkBatch(g, Obj(kind="disc", capacity=withRepeats(capacity), name=f"{text(g.name)}.flakes",
        minPixels=0.8))
    minX = land.minX - margin
    minZ = land.minZ - margin
    spanX = land.maxX - land.minX + 2 * margin
    spanZ = land.maxZ - land.minZ + 2 * margin
    size = Float64Array(capacity)
    fall = Float64Array(capacity)
    slowest = math.inf
    for i in irange(capacity):
        size[i] = law.size[0] + (law.size[1] - law.size[0]) * power(hash2(i, 3, seed), 1.6)
        fall[i] = snowFallSpeed(size[i], type_) * (0.88 + 0.24 * hash2(i, 7, seed))
        slowest = min(slowest, fall[i])
    rest = 1.4
    longest = div(top - groundY, slowest)
    rows = Map()
    c = [0, 0, 0]
    places = createRepeats(minX, spanX, minZ, spanZ)
    drift = [0, 0]

    # Reconstruct this repeat's flight from emission, including the current
    # endpoint. A flake caught on a ledge cannot reappear downwind on a seek.
    def inFlight(table, i, t, age, x0, z0):
        start = t - age
        w = TAU * (0.35 + 0.4 * hash2(i, 13, seed))
        phase = TAU * hash2(i, 17, seed)
        sway = law.sway * (0.25 + 0.75 * hash2(i, 19, seed))
        table.between(start, t, drift)
        x = x0 + drift[0] + sway * math.sin(w * t + phase)
        z = z0 + drift[1] + sway * math.cos(0.83 * w * t + 1.7 * phase)
        ox = math.floor(div(x - minX, spanX)) * spanX
        oz = math.floor(div(z - minZ, spanZ)) * spanZ
        steps = math.ceil(div(age, collisionStep))
        for k in range(steps + 1):
            elapsed = age if k == steps else k * collisionStep
            when = t if k == steps else start + elapsed
            table.between(start, when, drift)
            px = x0 + drift[0] + sway * math.sin(w * when + phase) - ox
            pz = z0 + drift[1] + sway * math.cos(0.83 * w * when + 1.7 * phase) - oz
            h = surface(px, pz, when)
            if not is_finite(h) and h != -math.inf:
                raise RangeError(f"{fn}: invalid surface height")
            if top - fall[i] * elapsed <= max(h, landingHeight(surfaces, px, pz, groundY)):
                return False
        places.count = 1
        put(places.x, 0, x - ox)
        put(places.z, 0, z - oz)
        return True

    def update(t=undefined, opts=undefined, *_):
        intensity, wind, tones = fields(opts, intensity=0, wind=STILL, tones=DEFAULT_TONES)
        if not is_finite(t) or not is_finite(intensity) or intensity < 0:
            raise RangeError(f"{fn}.update: t must be finite and intensity >= 0")
        flakes.begin()
        if intensity > 0.002:
            row = rows.get(wind)
            if not row:
                centre = Obj(x=minX + spanX / 2, z=minZ + spanZ / 2, height=0.4 * top)
                row = createDriftTable(wind, merge(centre, back=longest, ahead=0)) if surface else createDriftRow(wind,
                    merge(centre, reach=0.5 * math.hypot(spanX, spanZ), ahead=longest + 0.5, shift=longest))
                rows.set(wind, row)
            row.load(t)
            r = 0.62 * (tones.zenith[0] + tones.horizon[0]) + 0.35 * tones.sun[0]
            gg = 0.62 * (tones.zenith[1] + tones.horizon[1]) + 0.35 * tones.sun[1]
            b = 0.62 * (tones.zenith[2] + tones.horizon[2]) + 0.35 * tones.sun[2]
            for i in irange(capacity):
                on = smooth(-0.02, 0.02, min(1.03, intensity) - div(i + 0.5, capacity))
                if on <= 0:
                    continue
                v = fall[i]
                period = div(top - groundY, v) + rest
                cycle = div(t, period) + hash2(i, 5, seed)
                n = math.floor(cycle)
                since = (cycle - n) * period
                x1 = minX + spanX * hash2(i, n, seed + 11)
                z1 = minZ + spanZ * hash2(i, n, seed + 29)
                y1 = groundY if surface else landingHeight(surfaces, x1, z1, groundY)
                inside = y1 > groundY or x1 >= land.minX and x1 <= land.maxX and z1 >= land.minZ and z1 <= land.maxZ
                landing = div(top - y1, v)
                y = max(y1, top - v * since)
                seen = on * smooth(0, div(0.8, v), since)
                sx = 0
                sz = 0
                if surface:
                    if since >= landing or not inFlight(row, i, t, since, x1, z1):
                        continue
                elif since < landing:
                    down = t + landing - since
                    places.find(row, x1, z1, t, down, wind.mean(0.4 * top, down) * landing > 1.3 * min(spanX, spanZ))
                    free = smooth(0, 0.5, y - y1) * law.sway
                    f = 0.35 + 0.4 * hash2(i, 13, seed)
                    a = TAU * hash2(i, 17, seed)
                    sx = free * math.sin(TAU * f * t + a)
                    sz = free * math.cos(TAU * f * 0.83 * t + 1.7 * a)
                else:
                    places.count = 1
                    put(places.x, 0, x1)
                    put(places.z, 0, z1)
                    if not inside:
                        y = top - v * since
                    seen *= 1 - smooth(0, rest, since - landing)
                for q in irange(places.count):
                    fade = seen * smooth(0, 0.5, min(places.x[q] - minX, minX + spanX - places.x[q], places.z[q] - minZ,
                        minZ + spanZ - places.z[q]))
                    x = places.x[q] + sx
                    z = places.z[q] + sz
                    put(c, 0, r)
                    put(c, 1, gg)
                    put(c, 2, b)
                    lampLight(tones, x, y, z, 0.20, c)
                    flakes.push(x, y, z, 0, 0, 0, 0.0009 * size[i] + 0.0018, opacity * fade, 0.45, c[0], c[1], c[2])
        flakes.commit()
        return g

    update(0, Obj())
    return expose(g, Obj(update=update), Obj(), Obj(kind="snow", type=type_, capacity=capacity,
        batches=Obj(flakes=flakes), fallSpeed=lambda i=undefined, *_: fall[i], flakeSize=lambda i=undefined,
        *_: size[i], budget=flakes.capacity))

def leafGeometry(K, length):
    # Folded lens with a short stalk: two curved halves meeting at a raised midrib.
    steps = 7
    pos = []
    idx = []
    for i in range(steps + 1):
        u = div(i, steps)
        half = 0.30 * length * power(math.sin(math.pi * power(u, 0.85)), 0.9)
        z = (u - 0.5) * length
        curl = 0.10 * length * (2 * u - 1) ** 2
        pos.extend([-half, curl + 0.22 * half, z, 0, curl, z, half, curl + 0.22 * half, z])
        if i < steps:
            a = i * 3
            idx.extend([a, a + 3, a + 1, a + 1, a + 3, a + 4, a + 1, a + 4, a + 2, a + 2, a + 4, a + 5])
    geometry = T.BufferGeometry()
    geometry.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geometry.setAttribute("uv", T.Float32BufferAttribute(Float32Array(whole(len(pos) / 3) * 2), 2))
    geometry.setIndex(idx)
    geometry.computeVertexNormals()
    return geometry

def createFallingLeaves(K, parent, opts=undefined):
    """Falling leaves: real folded shapes, lit and shadowed, that flutter side to side, ride the
    wind, and settle flat for a while.

      source   `{ x, y, z, radius }` crown they leave from
    `api.update(t, { amount, wind })` with `amount` 0..1.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createFallingLeaves"
    land = area(opts.area, fn)
    count, groundY, seed, length, colors, restSeconds = fields(opts, count=28, groundY=0, seed=1, length=0.075,
        colors=["#B0743A", "#C79A4B", "#8C4F2C"], restSeconds=6)
    if not is_integer(count) or count < 1 or count > 256:
        raise RangeError(f"{fn}: count must be an integer in [1, 256]")
    source = merge(Obj(x=0, y=2.6, z=0, radius=0.9), opts.source or Obj())
    g = seat(K.dynamic(parent, uid("FallingLeaves", opts.name)), Obj())
    material = K.mat("#FFFFFF", 0.82, 0, Obj(unique=True))
    material.side = T.DoubleSide
    material.name = "fallingLeaf"
    mesh = T.InstancedMesh(leafGeometry(K, length), material, count)
    mesh.name = f"{text(g.name)}.leaves"
    mesh.frustumCulled = False
    mesh.castShadow = True
    mesh.receiveShadow = True
    mesh.instanceMatrix.setUsage(T.DynamicDrawUsage)
    assign(mesh.userData, Obj(nxNoCollide=True, nxNoBake=True, nxOpen="leaf", nxShadowSet=True))
    tint = T.Color()
    for i in irange(count):
        mesh.setColorAt(i, tint.set(colors[rem(math.floor(hash2(i, 3, seed) * js_length(colors)),
            js_length(colors))]).multiplyScalar(0.86 + 0.28 * hash2(i, 5, seed)))
    g.add(mesh)
    tables = Map()
    moved = [0, 0]
    p = T.Vector3()
    q = T.Quaternion()
    e = T.Euler()
    s = T.Vector3()
    m = T.Matrix4()
    longest = div(source.y - groundY + 3, LEAF_FALL.speed[0])

    def update(t=undefined, opts=undefined, *_):
        amount, wind = fields(opts, amount=1, wind=STILL)
        if not is_finite(t):
            raise RangeError(f"{fn}.update: t must be finite")
        table = tables.get(wind)
        if not table:
            tables.set(wind, (table := createDriftTable(wind, Obj(height=0.5 * source.y,
                back=longest + restSeconds + 0.5, ahead=0.5, x=source.x, z=source.z))))
        table.load(t)
        for i in irange(count):
            v = LEAF_FALL.speed[0] + (LEAF_FALL.speed[1] - LEAF_FALL.speed[0]) * hash2(i, 7, seed)
            a = TAU * hash2(i, 11, seed)
            start = source.y * (0.86 + 0.22 * hash2(i, 13, seed))
            drop = div(start - groundY, v)
            period = drop + restSeconds + 5 * hash2(i, 17, seed)
            cycle = div(t, period) + hash2(i, 19, seed)
            n = math.floor(cycle)
            since = (cycle - n) * period
            air = min(since, drop)
            born = t - since
            r = source.radius * math.sqrt(hash2(i, n, seed + 23))
            az = TAU * hash2(i, n, seed + 31)
            table.leaving(born, born + air, moved)
            # A leaf lags the wind: it only ever reaches about two thirds of the air's drift.
            x = source.x + r * math.cos(az) + 0.66 * moved[0]
            z = source.z + r * math.sin(az) + 0.66 * moved[1]
            f = LEAF_FALL.flutter[0] + (LEAF_FALL.flutter[1] - LEAF_FALL.flutter[0]) * hash2(i, 29, seed)
            settle = smooth(0, 0.35, start - v * air - groundY)
            swing = math.sin(TAU * f * since + a) * settle
            x += 0.10 * swing * math.cos(a)
            z += 0.10 * swing * math.sin(a)
            inside = x >= land.minX and x <= land.maxX and z >= land.minZ and z <= land.maxZ
            y = max(groundY + 0.006, start - v * air - 0.03 * abs(swing)) if inside else start - v * since
            size = amount * smooth(0, 0.5, since) * (1 - smooth(period - 1.2, period - 0.1,
                since)) * (1 if inside else 1 - smooth(1, 3, groundY - y))
            e.set(settle * (0.5 + 0.7 * swing), a + 1.6 * f * air, settle * (0.9 * math.cos(TAU * f * since + a)),
                "YXZ")
            q.setFromEuler(e)
            m.compose(p.set(x, y, z), q, s.setScalar(max(1e-4, size)))
            mesh.setMatrixAt(i, m)
        mesh.instanceMatrix.needsUpdate = True
        return g

    update(0, Obj())
    return expose(g, Obj(update=update), Obj(), Obj(kind="leaves", capacity=count, budget=count, mesh=mesh))

def createDustDrift(K, parent, opts=undefined):
    """Dust or sand drifting over the ground in low streaks. Nothing moves below the wind that
    lifts dust (Beaufort 4); above it transport grows with the cube of the wind. `heightAt`
    lets the streaks follow uneven ground.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createDustDrift"
    land = area(opts.area, fn)
    capacity, groundY, seed, color, opacity, height, heightAt = fields(opts, capacity=36, groundY=0, seed=1,
        color=[0.62, 0.50, 0.36], opacity=0.30, height=0.10, heightAt=None)
    g = seat(K.dynamic(parent, uid("DustDrift", opts.name)), Obj())
    wisps = createMarkBatch(g, Obj(kind="slick", capacity=capacity, name=f"{text(g.name)}.wisps", renderOrder=8))
    w = createWindSample()
    heading = [0, 0, 0]
    cx = (land.minX + land.maxX) / 2
    cz = (land.minZ + land.maxZ) / 2

    def update(t=undefined, opts=undefined, *_):
        wind, tones, dryness = fields(opts, wind=STILL, tones=DEFAULT_TONES, dryness=1)
        wisps.begin()
        wind.heading(t, heading)
        along = abs(heading[0]) * (land.maxX - land.minX) + abs(heading[2]) * (land.maxZ - land.minZ)
        across = abs(heading[2]) * (land.maxX - land.minX) + abs(heading[0]) * (land.maxZ - land.minZ)
        carry = max(0.5, 0.55 * wind.mean(0.3, t))
        light = 0.7 * (tones.zenith[1] + tones.horizon[1]) + 0.5 * tones.sun[1]
        for i in irange(capacity):
            period = (along + 3) / carry
            cycle = div(t, period) + hash2(i, 3, seed)
            n = math.floor(cycle)
            u = cycle - n
            s = (u - 0.5) * (along + 3)
            c = (hash2(i, n, seed + 7) - 0.5) * across
            x = cx + heading[0] * s - heading[2] * c
            z = cz + heading[2] * s + heading[0] * c
            wind.sample(x, 10, z, t, w)
            lift = dustTransport(w.speed) * dryness
            if lift <= 0:
                continue
            len_ = 0.5 + 0.9 * hash2(i, 13, seed)
            inX = min(x - land.minX, land.maxX - x)
            inZ = min(z - land.minZ, land.maxZ - z)
            y = groundY
            ay = 0
            shelter = 1
            if heightAt:
                h0 = heightAt(x - heading[0] * len_, z - heading[2] * len_)
                hMid = heightAt(x, z)
                h1 = heightAt(x + heading[0] * len_, z + heading[2] * len_)
                y = max(hMid, 0.5 * (h0 + h1))
                ay = clamp(0.5 * (h1 - h0), -0.35 * len_, 0.35 * len_)
                lee = max(0, div(h0 - h1, 2 * len_))
                shelter = 1 - smooth(0.16, 0.45, lee)
            fade = shelter * smooth(0, 0.5, min(inX, inZ)) * smooth(0, 0.12, u) * (1 - smooth(0.88, 1, u))
            wisps.push(x, y + 0.025 + height * hash2(i, 17, seed) * lift, z, heading[0] * len_, ay, heading[2] * len_,
                0.07 + 0.10 * hash2(i, 19, seed), opacity * math.sqrt(lift) * fade, 0, color[0] * light,
                color[1] * light, color[2] * light)
        wisps.commit()
        return g

    update(0, Obj())
    return expose(g, Obj(update=update), Obj(), Obj(kind="dust", capacity=capacity, batches=Obj(wisps=wisps),
        budget=capacity))

def createBreath(K, parent, opts=undefined):
    """Breath in cold air: one soft puff per exhalation that leaves the mouth, slows, and is
    taken by the wind. `api.update(t, { origin, direction, temperature, wind, tones })`.
    """
    if opts is undefined:
        opts = Obj()
    capacity, seed, period, exhale, opacity = fields(opts, capacity=12, seed=1, period=4.2, exhale=1.3, opacity=0.13)
    g = seat(K.dynamic(parent, uid("Breath", opts.name)), Obj())
    puffs = createMarkBatch(g, Obj(kind="puff", capacity=capacity, name=f"{text(g.name)}.puffs", shade=[0.8, 0.82,
        0.88]))
    tables = Map()
    moved = [0, 0]
    life = 1.9

    def update(t=undefined, opts=undefined, *_):
        origin, direction, temperature, wind, tones = fields(opts, origin=[0, 1.6, 0], direction=[0, 0, 1],
            temperature=20, wind=STILL, tones=DEFAULT_TONES)
        puffs.begin()
        seen = breathVisibility(temperature)
        if seen > 0:
            table = tables.get(wind)
            if not table:
                tables.set(wind, (table := createDriftTable(wind, Obj(height=1.6, back=life + 0.5, ahead=0.5))))
            table.load(t, origin[0], origin[2])
            per = capacity / 2
            now = math.floor(div(t, period) + hash2(1, 3, seed))
            for b in range(now, now - 1 - 1, -1):
                begin = (b - hash2(1, 3, seed)) * period
                for i in irange(per):
                    age = t - begin - div(i, per) * exhale
                    if age <= 0 or age >= life:
                        continue
                    u = age / life
                    table.leaving(t - age, t, moved)
                    push = 0.42 * (1 - math.exp(-age / 0.45))
                    radius = 0.018 + 0.13 * math.sqrt(u)
                    light = 0.8 + 0.5 * tones.sun[1]
                    puffs.push(origin[0] + direction[0] * push + 0.8 * moved[0], origin[1] - 0.05 * push + 0.10 * age,
                        origin[2] + direction[2] * push + 0.8 * moved[1], 0, 0, 0, radius, seen * opacity * smooth(0,
                        0.12, u) * power(1 - u, 1.6), 0, light * (tones.zenith[0] + tones.horizon[0]),
                        light * (tones.zenith[1] + tones.horizon[1]), light * (tones.zenith[2] + tones.horizon[2]))
        puffs.commit()
        return g

    update(0, Obj())
    return expose(g, Obj(update=update), Obj(), Obj(kind="breath", capacity=capacity, batches=Obj(puffs=puffs),
        budget=capacity))


__all__ = ["createRainfall", "createSnowfall", "createFallingLeaves", "createDustDrift", "createBreath"]
