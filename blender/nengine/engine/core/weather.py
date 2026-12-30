# SPDX-License-Identifier: MIT
# Translated from src/core/weather.js. Do not edit.
"""NEngine Weather Director: One Description, Consistent Conditions Everywhere

A timeline of plain weather descriptions becomes one frame-pure state: the wind field,
rain and snow rates, fog, cloud, daylight, lightning, and how wet, snowy, or dusty the
ground has become. Every element reads the same state, so rain slant, smoke lean, cloud
motion, and tree sway cannot disagree, and clouds are never clear while it pours.

Slow quantities that depend on history (wetness, puddles, snow depth, cloud travel) are
integrated once, at creation, on a fixed grid. Any frame then reads the same value in any
order.

`exportWeatherTrack` writes a plain, frame-indexed list for other tools, such as a sound
pipeline: wind and rain levels, gust arrivals, thunder times, and fire crackle. The engine
itself makes no sound.
"""
import math
from ..js import (Float64Array, Obj, RangeError, assign, at as js_at, default, div, fields as js_fields, freeze_data,
    from_end, get, has_own, irange, iround, is_finite, is_integer, is_nan, is_number, join, keys, length, merge, nil,
    pairs, power, put as js_put, rem, remove_key, sort, text, truthy, undefined, whole)
from . import three as T
from .math import clamp, hash2
from .daylight import evalSolarPosition
from .light_color import linearLuminance, peakNormalize
from ..kinematics.wind_field import beaufortForce, createWindField, createWindSample, createWindTimeline
from ..kinematics.fallout import dustTransport
from ..kinematics.fire_plume import crackleLevel, firePops

SPEED_OF_SOUND = 343
WEATHER_TRACK_SCHEMA = "nengine.weather-track/1"

def smooth(a, b=undefined, x=undefined):
    u = clamp(div(x - a, b - a))
    return u * u * (3 - 2 * u)

# Fields of a weather description, with their defaults.
#
#   wind        mean speed at 10 m, m/s          toward      heading the air moves to, degrees
#   gustiness   0 steady .. 1 natural .. 2        roughness   metres or a terrain key
#   fronts      'seeded' or `[{ at, strength, duration }]`
#   rain        rate, mm/h                        snow        0..1, 1 is about 5 cm of depth per hour
#   snowType    'aggregate' | 'dendrite' | 'graupel'
#   visibility  metres, Infinity when clear       fogBanks    0..1 drifting ground fog
#   temperature degrees C                         cloud       0 clear .. 1 overcast
#   storm       lightning flashes per minute
WEATHER_FIELDS = freeze_data(Obj(wind=2, toward=58, gustiness=1, roughness="grass", fronts="seeded", rain=0, snow=0,
    snowType="aggregate", visibility=math.inf, fogBanks=0, temperature=15, cloud=0.2, storm=0))

def preset(label, o):
    return freeze_data(merge(Obj(label=label), o))
WEATHER_PRESETS = freeze_data(Obj(clear=preset("Clear", Obj(wind=1.5, cloud=0.05)), fair=preset("Fair", Obj(wind=3,
    cloud=0.3)), breezy=preset("Breezy", Obj(wind=7, cloud=0.35)), overcast=preset("Overcast", Obj(wind=3, cloud=1)),
    drizzle=preset("Drizzle", Obj(wind=2, rain=0.6, cloud=1, visibility=5000, temperature=11)),
    steady_rain=preset("Steady rain", Obj(wind=4, rain=6, cloud=1, visibility=3500, temperature=12)),
    downpour=preset("Downpour", Obj(wind=7, gustiness=1.3, rain=45, cloud=1, visibility=1200, temperature=16)),
    thunderstorm=preset("Thunderstorm", Obj(wind=9, gustiness=1.5, rain=30, cloud=1, visibility=1800, temperature=18,
    storm=8)), light_snow=preset("Light snow", Obj(wind=1.4, snow=0.35, snowType="dendrite", cloud=1, visibility=2500,
    temperature=-2)), snowfall=preset("Snowfall", Obj(wind=2.4, snow=1, cloud=1, visibility=900, temperature=-3)),
    dawn_fog=preset("Dawn fog", Obj(wind=0.7, gustiness=0.6, visibility=260, fogBanks=1, cloud=0.15, temperature=5)),
    dust_wind=preset("Dust wind", Obj(wind=10, gustiness=1.2, cloud=0.15, visibility=6000, temperature=28,
    roughness=0.01))))

def describe(entry, previous=undefined, fn=undefined):
    base = previous if entry.preset is undefined else WEATHER_PRESETS[entry.preset]
    if not base:
        raise RangeError(f"{text(fn)}: unknown preset \"{text(entry.preset)}\" (expected {join(keys(WEATHER_PRESETS), ", ")})")
    s = merge(WEATHER_FIELDS, previous if entry.preset is undefined else Obj(), base)
    for k in keys(entry):
        if k == "at" or k == "glide" or k == "preset":
            continue
        if not has_own(WEATHER_FIELDS, k):
            raise RangeError(f"{text(fn)}: unknown field \"{text(k)}\" (expected {join(keys(WEATHER_FIELDS), ", ")})")
        s[k] = js_at(entry, k)
    remove_key(s, "label")
    def range_(k=undefined, lo=undefined, hi=undefined, *_):
        if not is_number(s[k]) or is_nan(s[k]) or s[k] < lo or s[k] > hi:
            raise RangeError(f"{text(fn)}: {text(k)} must be within [{text(lo)}, {text(hi)}] (got {text(s[k])})")
    range_("wind", 0, 40)
    range_("toward", -720, 720)
    range_("gustiness", 0, 2)
    range_("rain", 0, 200)
    range_("snow", 0, 1)
    range_("visibility", 10, math.inf)
    range_("fogBanks", 0, 1)
    range_("temperature", -40, 50)
    range_("cloud", 0, 1)
    range_("storm", 0, 30)
    if s.snow > 0 and s.temperature > 3:
        raise RangeError(f"{text(fn)}: snow needs a temperature of 3 degrees C or less (got {text(s.temperature)})")
    if s.rain > 0 and s.temperature < -1:
        raise RangeError(f"{text(fn)}: rain needs a temperature of -1 degrees C or more (got {text(s.temperature)})")
    # Precipitation implies a closed cloud deck; the description cannot contradict itself.
    s.cloud = max(s.cloud, smooth(0.05, 1.2, s.rain), smooth(0.02, 0.3, s.snow), 1 if s.storm > 0 else 0)
    return s

def createWeatherState():
    return Obj(t=0, windSpeed=0, windToward=0, beaufort=0, rain=0, snow=0, snowType="aggregate", visibility=math.inf,
        fogBanks=0, temperature=15, cloud=0, storm=0, wetness=0, puddles=0, snowDepth=0, dust=0, hour=12,
        sunElevation=45, sunAzimuth=0, flash=0, flashAzimuth=0)

STEP = 0.5

def createWeather(opts=undefined):
    """Builds the weather for a scene.

      timeline   `[{ at, glide, preset, ...fields }]` in seconds; or one description
      site       `{ latitude, dayOfYear, hour, hoursPerSecond, northAzimuth }` drives the sun,
                 or fixed `{ sunElevation, sunAzimuth, moonElevation, moonAzimuth, moonPhase }`
      duration   seconds covered by the slow quantities (default 120)
      pace       how much faster than nature the ground wets, dries, and gathers snow
                 (default 20, a stated stylisation; 1 is real time)
      start      `{ wetness, puddles, snowDepth }` at t = 0; by default the ground already
                 matches the first entry
      strikes    authored lightning `[{ t, distance, azimuth, strokes, seed }]`, replacing the
                 seeded ones
    """
    if opts is undefined:
        opts = Obj()
    fn = "createWeather"
    timeline, site, duration, pace, start, strikes, seed = js_fields(opts, timeline=None, site=Obj(), duration=120,
        pace=20, start=None, strikes=None, seed=1)
    if not (duration > 0 and duration <= 7200):
        raise RangeError(f"{fn}: duration must be within (0, 7200] seconds")
    if not pace > 0:
        raise RangeError(f"{fn}: pace must be positive")
    raw = timeline if isinstance(timeline, list) else [timeline if truthy(timeline) else Obj()]
    if not len(raw):
        raise RangeError(f"{fn}: timeline must not be empty")
    list_ = []
    for i, item in enumerate(sort([Obj(e=e, order=order) for order, e in enumerate(raw)], lambda a,
            b: got if truthy(got := default(a.e.at, 0) - default(b.e.at, 0)) else a.order - b.order)):
        e = item.e
        at_2 = min(0, default(e.at, 0)) if i == 0 else e.at
        if not is_finite(at_2) or not default(e.glide, 0) >= 0:
            raise RangeError(f"{fn}: each entry needs a finite at and glide >= 0")
        list_.append(Obj(at=at_2, glide=(0 if i == 0 else 6) if nil(e.glide) else e.glide, state=describe(e,
            list_[len(list_) - 1].state if len(list_) else WEATHER_FIELDS, fn)))
    fields = [Obj(at=it.at, glide=it.glide, field=createWindField(Obj(speed=it.state.wind, toward=it.state.toward,
        gustiness=it.state.gustiness, roughness=it.state.roughness, fronts=it.state.fronts, seed=seed + 31 * i))) for i,
        it in enumerate(list_)]
    wind = createWindTimeline(fields)

    NUMERIC = ["rain", "snow", "fogBanks", "temperature", "cloud", "storm"]
    span = Obj(a=None, b=None, w=1)

    def locate(t, *_):
        i = 0
        while i + 1 < len(list_) and t >= list_[i + 1].at:
            i += 1
        span.b = list_[i].state
        span.a = js_at(list_, i - 1).state if i > 0 else span.b
        span.w = smooth(0, 1, div(t - list_[i].at, list_[i].glide)) if i > 0 and list_[i].glide > 0 else 1
        return span

    def mixNumber(key, t):
        src = locate(t)
        a, b, w = src.a, src.b, src.w
        return a[key] + (b[key] - a[key]) * w

    # ── Slow quantities on a fixed grid ─────────────────────────────────────────
    count = math.ceil(duration / STEP) + 2
    wet = Float64Array(count)
    pool = Float64Array(count)
    deep = Float64Array(count)
    driftX = Float64Array(count)
    driftZ = Float64Array(count)
    first = list_[0].state
    wet[0] = smooth(0.05, 1.5, first.rain) if nil(got := get(start, "wetness")) else got
    pool[0] = smooth(0.5, 6, first.rain) if nil(got_2 := get(start, "puddles")) else got_2
    deep[0] = default(get(start, "snowDepth"), 0)
    dir = [0, 0, 0]
    # About 0.3 mm of water wets a paved surface; it dries in roughly an hour of breeze.
    def dryingRate(t, warm):
        return (0.7 + 0.18 * wind.mean(2, t)) * clamp((warm + 5) / 25, 0.15, 1.6)
    def dampen(value, dt, rain, drying):
        return clamp(value + dt * (rain / 0.3 * (1 - value) - (0 if rain > 0.05 else drying)))
    for i in range(1, count):
        t = (i - 0.5) * STEP
        rain = mixNumber("rain", t)
        warm = mixNumber("temperature", t)
        dt = STEP * pace / 3600
        drying = dryingRate(t, warm)
        wet[i] = dampen(js_at(wet, i - 1), dt, rain, drying)
        pool[i] = clamp(js_at(pool, i - 1) + dt * (rain / 3.2 * (1 - js_at(pool,
            i - 1)) if wet[i] > 0.6 else 0) - dt * (0 if rain > 0.3 else 0.35 * drying))
        melt = max(0, warm - 0.5) * 0.004
        deep[i] = max(0, js_at(deep, i - 1) + dt * (0.05 * mixNumber("snow", t) - melt - 0.01 * rain * (1 if warm > 0
            else 0)))
        wind.heading(t, dir)
        aloft = 1.6 * wind.mean(10, t)
        driftX[i] = js_at(driftX, i - 1) + STEP * aloft * dir[0]
        driftZ[i] = js_at(driftZ, i - 1) + STEP * aloft * dir[2]
    def read(table=undefined, t=undefined, *_):
        f = clamp(t / STEP, 0, count - 1.000001)
        i = math.floor(f)
        u = f - i
        # Catmull-Rom keeps slow changes smooth between grid points.
        p0 = js_at(table, max(0, i - 1))
        p1 = table[i]
        p2 = js_at(table, i + 1)
        p3 = js_at(table, min(count - 1, i + 2))
        return p1 + 0.5 * u * (p2 - p0 + u * (2 * p0 - 5 * p1 + 4 * p2 - p3 + u * (3 * (p1 - p2) + p3 - p0)))

    # ── Lightning ───────────────────────────────────────────────────────────────
    # Up to 12 flashes a minute fall in 5 s cells. Busier storms need shorter cells, and then only
    # single strokes, so that no second ever holds more than three flashes.
    busiest = max([e.state.storm for e in list_], default=-math.inf)
    CELL = 48 / busiest if busiest > 12 else 5

    def seededStrikes():
        out = []
        n = 0
        while n * CELL < duration:
            chance = mixNumber("storm", (n + 0.5) * CELL) / 60 * CELL
            if hash2(n, 3, seed) >= chance:
                n += 1
                continue
            out.append(createStrike(merge(Obj(t=(n + 0.15 + 0.5 * hash2(n, 5, seed)) * CELL,
                distance=600 + 5200 * power(hash2(n, 7, seed), 1.4), azimuth=360 * hash2(n, 11, seed) - 180),
                Obj(strokes=1) if busiest > 12 else Obj(), seed=seed * 53 + n)))
            n += 1
        return out

    bolts = [createStrike(merge(Obj(seed=seed + 101 * i), s)) for i,
        s in enumerate(strikes)] if truthy(strikes) else seededStrikes()

    solar = Obj(elevation=0, azimuth=0, declination=0)

    def at(t=undefined, out=undefined, *_):
        if out is undefined:
            out = createWeatherState()
        if not is_finite(t):
            raise RangeError(f"{fn}.at: t must be finite")
        out.t = t
        for k in NUMERIC:
            out[k] = mixNumber(k, t)
        src = locate(t)
        a, b, w = src.a, src.b, src.w
        # Visibility blends as extinction, so thin fog clears evenly.
        def beta(v):
            return 0 if v == math.inf else div(1, v)
        mixed = beta(a.visibility) + (beta(b.visibility) - beta(a.visibility)) * w
        out.visibility = 1 / mixed if mixed > 0 else math.inf
        out.snowType = (a if w < 0.5 else b).snowType
        out.windSpeed = wind.mean(10, t)
        wind.heading(t, dir)
        out.windToward = math.atan2(dir[0], dir[2]) * 180 / math.pi
        out.beaufort = beaufortForce(out.windSpeed)
        out.wetness = clamp(read(wet, t))
        out.puddles = clamp(read(pool, t))
        out.snowDepth = max(0, read(deep, t))
        out.dust = dustTransport(out.windSpeed) * (1 - out.wetness)
        out.hour = rem(rem(default(site.hour, 12) + default(site.hoursPerSecond, 0) * t, 24) + 24, 24)
        if site.sunElevation is not undefined:
            out.sunElevation = site.sunElevation
            out.sunAzimuth = default(site.sunAzimuth, 0)
        else:
            evalSolarPosition(Obj(latitude=default(site.latitude, 45), dayOfYear=default(site.dayOfYear, 100),
                solarHour=out.hour, northAzimuth=default(site.northAzimuth, 180)), solar)
            out.sunElevation = solar.elevation
            out.sunAzimuth = solar.azimuth
        out.flash = 0
        for s in bolts:
            f = evalFlash(t, s)
            if f > out.flash:
                out.flash = f
                out.flashAzimuth = s.azimuth
        return out

    scratch = createWeatherState()
    def wetnessAlong(exposure, initial=undefined, *_):
        if initial is undefined:
            initial = 0
        if not callable(exposure) or not (is_finite(initial) and initial >= 0 and initial <= 1):
            raise RangeError("wetnessAlong: expected an exposure function and initial wetness in [0, 1]")
        # A small load can cross the strip between awnings in less than one weather step.
        n = math.ceil(duration * 60)
        step = div(duration, n)
        values = Float64Array(n + 1)
        values[0] = initial
        for i in range(1, n + 1):
            t = (i - 0.5) * step
            open = exposure(t)
            if not is_finite(open) or open < 0 or open > 1:
                raise RangeError("wetnessAlong: exposure must be in [0, 1]")
            values[i] = dampen(js_at(values, i - 1), step * pace / 3600, open * mixNumber("rain", t), dryingRate(t,
                mixNumber("temperature", t)))
        def fn(t=undefined, *_):
            if not is_finite(t):
                raise RangeError("wetnessAlong: expected finite time")
            f = clamp(div(t, step), 0, n)
            i = min(n - 1, math.floor(f))
            return values[i] + (f - i) * (values[i + 1] - values[i])
        return fn
    def daylight(t, *_):
        at(t, scratch)
        return Obj(sunElevation=scratch.sunElevation, sunAzimuth=scratch.sunAzimuth, cloud=scratch.cloud,
            clarity=1 - scratch.cloud, moonElevation=default(site.moonElevation, -90),
            moonAzimuth=scratch.sunAzimuth + 180 if nil(site.moonAzimuth) else site.moonAzimuth,
            moonPhase=default(site.moonPhase, 1), nightBlue=default(site.nightBlue, 0.8))
    def cloudDrift(t, opts=undefined, out=undefined, *_):
        opts = default(opts, Obj())
        base = opts.base
        if base is undefined:
            base = 900
        if out is undefined:
            out = [0, 0]
        js_put(out, 0, div(-1.9 * read(driftX, t), base))
        js_put(out, 1, div(-1.9 * read(driftZ, t), base))
        return out
    return freeze_data(Obj(isWeather=True, wind=wind, timeline=list_, strikes=bolts, duration=duration, pace=pace,
        seed=seed, at=at, 
# Bake one moving object's rain exposure (0..1) into a seekable wetness curve.
wetnessAlong=wetnessAlong, 
# Options for `evalDaylight` at time `t`.
daylight=daylight, 
# Cloud offset for the sky backdrop: travel of the air aloft over the cloud base height,
# so low scud races and high cloud creeps.
cloudDrift=cloudDrift))

# ── Lightning Flash ─────────────────────────────────────────────────────────
def createStrike(opts):
    """One cloud-to-ground flash: a few return strokes down the same channel. Real strokes last
    under 0.1 ms and follow 40 to 50 ms apart, faster than frames can show, so each gets one
    full frame, a short decay, and at least 90 ms before the next. No more than three strokes
    are drawn, which keeps any one second within the three-flash limit of WCAG 2.3.1.
    """
    t, distance, azimuth, strokes, seed = js_fields(opts, t=undefined, distance=2000, azimuth=180, strokes=undefined,
        seed=1)
    fn = "createStrike"
    if not is_finite(t) or not distance > 0 or not is_finite(azimuth):
        raise RangeError(f"{fn}: t, distance, and azimuth must be finite, distance positive")
    n = 1 + math.floor(3 * hash2(seed, 3, 17)) if nil(strokes) else strokes
    if not is_integer(n) or n < 1 or n > 3:
        raise RangeError(f"{fn}: strokes must be 1, 2, or 3 (got {text(n)})")
    list_ = []
    at = 0
    for i in irange(n):
        list_.append(Obj(at=at, strength=1 if i == 0 else 0.55 + 0.35 * hash2(seed, 5 + i, 17)))
        at += 0.09 + 0.07 * hash2(seed, 11 + i, 17)
    return freeze_data(Obj(t=t, distance=distance, azimuth=azimuth, seed=seed, strokes=freeze_data(list_),
        thunderAt=t + distance / SPEED_OF_SOUND))

def evalFlash(t, strike):
    """Brightness 0..1 of a strike at time `t`: full for a frame, then gone within four."""
    level = 0
    for s in strike.strokes:
        q = t - strike.t - s.at
        if q < 0 or q > 0.4:
            continue
        level = max(level, s.strength * (1 if q < 1 / 60 else math.exp(-(q - 1 / 60) / 0.028)))
    return level * min(1, div(1500, strike.distance) + 0.35)

def flashLighting(state, flash, opts=undefined):
    """Lights a composed state with a flash. The bolt takes the shadow-casting key while it is
    the brighter of the two and lifts the sky with it; without a flash the state is returned
    untouched. `peak` is the key intensity of the nearest stroke in engine units.
    """
    azimuth, elevation, peak, color = js_fields(opts, azimuth=180, elevation=32, peak=5, color=[0.80, 0.88, 1.0])
    if not flash > 0.004:
        return state
    az = azimuth * math.pi / 180
    el = elevation * math.pi / 180
    bolt = Obj(color=[*color], intensity=peak * flash, dir=[math.cos(el) * math.sin(az), math.sin(el),
        math.cos(el) * math.cos(az)])
    key = state.dirs[0]
    dirs = [bolt,
        key] if bolt.intensity * linearLuminance(bolt.color) > key.intensity * linearLuminance(key.color) else [key,
        bolt]
    lift = 0.22 * peak * flash
    base = state.hemi.intensity
    total = base + lift
    return merge(state, Obj(dirs=dirs, hemi=merge(state.hemi, sky=[div(v * base + color[c] * lift, total) for c,
        v in enumerate(state.hemi.sky)], ground=[div(v * base + 0.25 * color[c] * lift, total) for c,
        v in enumerate(state.hemi.ground)], intensity=total)), Obj(keyShadow=Obj(intensity=0.92,
        angularSize=0.01)) if js_at(dirs, 0) is bolt else Obj())

def createLightningBolt(parent, opts=undefined):
    """Lightning channel as a thin branching ribbon. Put it far behind the set and call
    `api.update(flash)`; it is only visible while a stroke is lit.
    """
    height, seed, width, branches, name = js_fields(opts, height=9, seed=1, width=0.035, branches=5,
        name="LightningBolt")
    if not height > 0 or not is_integer(branches) or branches < 0 or branches > 16:
        raise RangeError("createLightningBolt: height must be positive, branches an integer in [0, 16]")
    positions = []
    index = []

    # Midpoint displacement: each halving moves the point sideways by a share of the length.
    def channel(from_, to, depth, salt, *_):
        points = [from_, to]
        push = 0.17 * math.hypot(to[0] - from_[0], to[1] - from_[1])
        for d in irange(depth):
            next_ = [points[0]]
            i = 0
            while i + 1 < len(points):
                a = points[i]
                b = js_at(points, i + 1)
                side = (hash2(i, d, seed * 7 + salt) - 0.5) * 2 * push
                next_.extend([[(a[0] + b[0]) / 2 + side, (a[1] + b[1]) / 2 + side * 0.18], b])
                i += 1
            points = next_
            push *= 0.52
        return points

    def ribbon(points, w0, w1):
        start = whole(len(positions) / 3)
        for i, p in pairs(points):
            a = js_at(points, max(0, i - 1))
            b = js_at(points, min(len(points) - 1, i + 1))
            len_ = got if truthy(got := math.hypot(b[0] - a[0], b[1] - a[1])) else 1
            w = 0.5 * (w0 + (w1 - w0) * div(i, len(points) - 1))
            nx = -(b[1] - a[1]) / len_ * w
            ny = (b[0] - a[0]) / len_ * w
            positions.extend([p[0] + nx, p[1] + ny, 0, p[0] - nx, p[1] - ny, 0])
            if i > 0:
                k = start + i * 2
                index.extend([k - 2, k - 1, k, k, k - 1, k + 1])

    lean = (hash2(1, 1, seed) - 0.5) * 0.35 * height
    main = channel([lean, height], [0, 0], 6, 0)
    ribbon(main, width, width * 0.7)
    for i in irange(branches):
        at = js_at(main, math.floor((0.12 + 0.6 * hash2(i, 3, seed)) * (len(main) - 1)))
        side = -1 if hash2(i, 5, seed) < 0.5 else 1
        len_ = height * (0.10 + 0.20 * hash2(i, 7, seed))
        ribbon(channel(at, [at[0] + side * len_ * 0.75, at[1] - len_], 4, 11 + i), width * 0.5, width * 0.08)
    geometry = T.BufferGeometry()
    geometry.setAttribute("position", T.Float32BufferAttribute(positions, 3))
    geometry.setIndex(index)
    material = T.MeshBasicMaterial(Obj(color="#FFFFFF", side=T.DoubleSide, transparent=True, depthWrite=False))
    material.name = "lightningBolt"
    mesh = T.Mesh(geometry, material)
    mesh.name = name
    mesh.visible = False
    mesh.frustumCulled = False
    assign(mesh.userData, Obj(nxNoShadow=True, nxShadowSet=True, nxNoCollide=True, nxNoBake=True, nxAtmospheric=True,
        nxOpen="bolt"))
    if parent:
        parent.add(mesh)
    def update(flash=undefined, *_):
        mesh.visible = flash > 0.05
        material.opacity = clamp(0.25 + flash)
        material.color.setRGB(1.6 * clamp(0.5 + flash), 1.75 * clamp(0.5 + flash), 2.0 * clamp(0.5 + flash))
    mesh.userData.api = Obj(update=update)
    mesh.userData.info = Obj(height=height, branches=branches)
    return mesh

# ── Shared Light Tones ──────────────────────────────────────────────────────
def weatherTones(sky, opts=undefined, out=None):
    """Sky, sun, and lamp light in engine units for marks, water, and wet floors.

      sky        state from `evalDaylight`; exposure from `createExposure`
      tone       `(color, role) => color`, usually `lighting.tone`
      lamps      `[{ pos, color, power }]`, power in engine candela
      gain       same scrim factor as the sky backdrop
    """
    exposure, tone, lamps, gain, flash = js_fields(opts, exposure=undefined, tone=undefined, lamps=[], gain=1, flash=0)
    if tone is undefined:
        tone = lambda c, *_: c
    if not isinstance(get(sky, "sunDir"), list) or not get(exposure, "scale") > 0:
        raise RangeError("weatherTones: expected a sky from evalDaylight and an exposure from createExposure")
    res = out or Obj(zenith=[0, 0, 0], horizon=[0, 0, 0], sun=[0, 0, 0], sunDir=[0, 1, 0], lamps=[])
    def put(to=undefined, raw=undefined, nits=undefined, role=undefined):
        c = tone(peakNormalize(raw), role)
        k = nits * exposure.scale * gain / max(1e-6, linearLuminance(c))
        for i in range(3):
            to[i] = c[i] * k + flash * [0.55, 0.62, 0.75][i]
    put(res.zenith, sky.zenithColor, sky.zenithNits, "fill")
    put(res.horizon, [sky.horizonColor[i] + sky.antiHorizonColor[i] for i in [0, 1, 2]],
        0.5 * (sky.horizonNits + sky.antiHorizonNits), "fill")
    day = sky.sunLux >= sky.moonLux
    lux = sky.sunLux if day else sky.moonLux
    put(res.sun, sky.sunColor if day else sky.moonColor, lux / math.pi, "key")
    for i in range(3):
        res.sunDir[i] = (sky.sunDir if day else sky.moonDir)[i]
    res.lamps = lamps
    return res

# ── Exported Track ──────────────────────────────────────────────────────────
def exportWeatherTrack(weather, opts=undefined):
    """Plain, JSON-safe weather track for frames [start, end).

      {
        schema, fps, start, end, every, seed,
        states: [{ frame, windSpeed, windLocal, windToward, beaufort, rain, snow, visibility,
                   temperature, cloud, wetness, flash, fires: [crackle, ...] }],   // every `every` frames
        events: [{ frame, time, type, ... }]                                       // sorted by frame
      }

    Event types and their extra fields:
      gust       duration, strength (rise over the mean), peakSpeed (m/s); time is the arrival
                 of the peak at `listener`
      lightning  distance (m), azimuth (deg), strokes
      thunder    distance (m), delay (s after the flash), rumble (s); time is when it is heard
      fire_pop   fire (index), strength 0..1
      rain_start, rain_stop   rate (mm/h) once settled
    """
    fps, start, end, every, listener, fires = js_fields(opts, fps=60, start=0, end=600, every=6, listener=[0, 1.6, 0],
        fires=[])
    fn = "exportWeatherTrack"
    if not get(weather, "isWeather"):
        raise RangeError(f"{fn}: expected a weather from createWeather")
    if not is_integer(start) or not is_integer(end) or not end > start or not fps > 0 or not is_integer(every) or every < 1:
        raise RangeError(f"{fn}: start, end, and every must be integers with end > start and fps positive")
    def r(v=undefined, d=undefined):
        if d is undefined:
            d = 3
        return div(iround(v * power(10, d)), power(10, d)) if is_finite(v) else None
    s = createWeatherState()
    w = createWindSample()
    states = []
    events = []
    def add(time=undefined, type_=undefined, extra=undefined, *_):
        frame = iround(time * fps)
        if frame >= start and frame < end:
            events.append(merge(Obj(frame=frame, time=r(time), type=type_), extra))
    raining = None
    f = start
    while f < end:
        t = div(f, fps)
        weather.at(t, s)
        now = s.rain > 0.05
        if raining is None:
            raining = now
        elif now != raining:
            raining = now
            add(t, "rain_start" if now else "rain_stop", Obj(rate=r(from_end([e for e in weather.timeline if e.at <= t],
                -1).state.rain, 2)))
        if truthy(rem(f - start, every)):
            f += 1
            continue
        weather.wind.sample(listener[0], listener[1], listener[2], t, w)
        states.append(Obj(frame=f, windSpeed=r(s.windSpeed), windLocal=r(w.speed), windToward=r(s.windToward, 1),
            beaufort=s.beaufort, rain=r(s.rain), snow=r(s.snow), visibility=r(s.visibility, 0),
            temperature=r(s.temperature, 1), cloud=r(s.cloud), wetness=r(s.wetness), flash=r(s.flash),
            fires=[r(crackleLevel(t, o)) for o in fires]))
        f += 1
    t0 = div(start, fps)
    t1 = div(end, fps)
    # Each gust crosses the set at the speed of the wind that carries it.
    spans = [Obj(at=-math.inf, field=weather.wind)] if nil(weather.wind.entries) else weather.wind.entries
    for i, item in pairs(spans):
        at, field = item.at, item.field
        from_ = -math.inf if i == 0 else at
        to = spans[i + 1].at if i + 1 < len(spans) else math.inf
        late = field.arrival(listener[0], listener[2], 0)
        lo = max(t0, from_) - late
        hi = min(t1, to) - late
        if hi > lo:
            for g in field.fronts(lo, hi):
                add(g.time + late, "gust", Obj(duration=r(g.duration), strength=r(g.strength),
                    peakSpeed=r(g.peakSpeed)))
    for b in weather.strikes:
        add(b.t, "lightning", Obj(distance=r(b.distance, 0), azimuth=r(b.azimuth, 1), strokes=length(b.strokes)))
        add(b.thunderAt, "thunder", Obj(distance=r(b.distance, 0), delay=r(b.distance / SPEED_OF_SOUND),
            rumble=r(1.5 + min(6, b.distance / 900), 1)))
    for i, o in pairs(fires):
        for p in firePops(t0, t1, o):
            add(p.time, "fire_pop", Obj(fire=i, strength=r(p.strength)))
    sort(events, lambda a, b: got if truthy(got := a.frame - b.frame) else -1 if a.type < b.type else 1
        if a.type > b.type else 0)
    return Obj(schema=WEATHER_TRACK_SCHEMA, fps=fps, start=start, end=end, every=every, seed=weather.seed,
        states=states, events=events)


__all__ = ["SPEED_OF_SOUND", "WEATHER_TRACK_SCHEMA", "WEATHER_FIELDS", "WEATHER_PRESETS", "createWeatherState",
    "createWeather", "createStrike", "evalFlash", "flashLighting", "createLightningBolt", "weatherTones",
    "exportWeatherTrack"]
