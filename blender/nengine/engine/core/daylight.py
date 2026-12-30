# SPDX-License-Identifier: MIT
# Translated from src/core/daylight.js. Do not edit.
"""NEngine Analytic Sun, Sky, Twilight & Moon Model (Frame-Pure, Zero-GC Evaluation)

Illuminance: log-interpolated horizontal illuminance by solar elevation (Schlyter,
Radiometry and photometry in astronomy), split into a direct beam and a diffuse sky with
Kasten & Young (1989) air mass and band optical depths.

Colour: spherical single scattering of Rayleigh, aerosol, and ozone layers with the
coefficients of Hillaire (2020), rescaled to three broad display bands. Ozone keeps the
twilight zenith blue. The scattering integral runs once into a small table on first use;
per-frame evaluation is table interpolation only.

Moonlight reaches 0.05 to 0.3 lx at full phase (Kyba, Mohar & Posch 2017) and is no bluer
than sunlight. The blue night look is a perceptual convention, applied only through the
explicit `nightBlue` control.

Azimuths follow the engine: 0 looks from +Z, positive toward +X. Elevations are degrees.
"""
import math
from ..js import (Float64Array, Obj, RangeError, assign, at as js_at, default, div, fields, freeze_data, from_entries,
    get, includes, is_finite, is_number, join, merge, nil, number, power, put as js_put, rem, replace, same, set_item,
    text, truthy, undefined)
from . import three as T
from .math import clamp, DEG
from .lighting_palettes import kelvinToLinear
from .light_color import linearLuminance, peakNormalize
from .photometry import createExposure, luxToEv100

TAU = math.pi * 2

# [solar elevation deg, log10 horizontal lux]
ILLUMINANCE_ANCHORS = freeze_data([-18, -3.19, -15, -2.69, -12, -2.09, -9, -0.93, -7.5, -0.21, -6, 0.53, -4.5, 1.25, -3,
    1.9, -1.5, 2.45, 0, 2.88, 1.5, 3.2, 3, 3.43, 6, 3.75, 10, 4.05, 15, 4.28, 20, 4.44, 30, 4.67, 45, 4.89, 60, 5.01,
    90, 5.11])

STARLIGHT_LUX = 0.002
FULL_MOON_LUX = 0.27
EXTRATERRESTRIAL_LUX = 133000

DAYLIGHT_PHASES = freeze_data([freeze_data(Obj(id="night", above=-90)), freeze_data(Obj(id="astronomical_twilight",
    above=-18)), freeze_data(Obj(id="nautical_twilight", above=-12)), freeze_data(Obj(id="blue_hour", above=-8)),
    freeze_data(Obj(id="civil_twilight", above=-4)), freeze_data(Obj(id="golden_hour", above=0)),
    freeze_data(Obj(id="low_sun", above=12)), freeze_data(Obj(id="day", above=25))])

def finite(v=undefined, label=undefined, fn=undefined, min_=undefined, max_=undefined):
    if min_ is undefined:
        min_ = -math.inf
    if max_ is undefined:
        max_ = math.inf
    if not is_number(v) or not is_finite(v) or v < min_ or v > max_:
        raise RangeError(f"{text(fn)}: {text(label)} must be finite within [{text(min_)}, {text(max_)}] (got {text(v)})")
    return v

def horizontalIlluminance(elevation):
    """Clear-sky horizontal illuminance in lux for a solar elevation in degrees."""
    finite(elevation, "elevation", "horizontalIlluminance", -90, 90)
    a = ILLUMINANCE_ANCHORS
    if elevation <= a[0]:
        return power(10, a[1])
    for i in range(2, len(a), 2):
        if elevation <= a[i]:
            u = div(elevation - js_at(a, i - 2), a[i] - js_at(a, i - 2))
            return power(10, js_at(a, i - 1) + (a[i + 1] - js_at(a, i - 1)) * u)
    return power(10, a[len(a) - 1])

def airMass(elevation):
    """Relative optical air mass toward an elevation in degrees (Kasten & Young 1989)."""
    h = max(-1, elevation)
    return div(1, math.sin(h * DEG) + 0.50572 * power(h + 6.07995, -1.6364))

def daylightPhase(elevation):
    id = DAYLIGHT_PHASES[0].id
    for p in DAYLIGHT_PHASES:
        if elevation >= p.above:
            id = p.id
    return id

def evalSolarPosition(opts, out=None):
    """Solar position from latitude (deg), day of year, and local solar hour (0..24).
    `northAzimuth` is the engine azimuth of geographic north; the default 180 puts north at
    -Z, east at +X, and south at the stage front.
    """
    latitude, dayOfYear, solarHour, northAzimuth = fields(opts, latitude=undefined, dayOfYear=undefined,
        solarHour=undefined, northAzimuth=180)
    fn = "evalSolarPosition"
    finite(latitude, "latitude", fn, -90, 90)
    finite(dayOfYear, "dayOfYear", fn, 1, 366)
    finite(solarHour, "solarHour", fn, 0, 24)
    finite(northAzimuth, "northAzimuth", fn, -360, 360)
    res = out or Obj(elevation=0, azimuth=0, declination=0)
    dec = 23.44 * math.sin(TAU * (284 + dayOfYear) / 365) * DEG
    lat = latitude * DEG
    ha = (solarHour - 12) * 15 * DEG
    sinEl = math.sin(lat) * math.sin(dec) + math.cos(lat) * math.cos(dec) * math.cos(ha)
    el = math.asin(clamp(sinEl, -1, 1))
    east = -math.cos(dec) * math.sin(ha)
    north = math.cos(lat) * math.sin(dec) - math.sin(lat) * math.cos(dec) * math.cos(ha)
    compass = div(math.atan2(east, north), DEG)
    res.elevation = div(el, DEG)
    res.azimuth = rem(northAzimuth - compass + 540, 360) - 180
    res.declination = div(dec, DEG)
    return res

# ── Scattering Table ────────────────────────────────────────────────────────
R_GROUND = 6360
R_TOP = 6460
# Display bands centred near 635, 545, and 455 nm, per kilometre at sea level.
BANDS = [635, 545, 455]
BETA_R = [13.558e-3 * div(550, l) ** 4 for l in BANDS]
AEROSOL = [0.11 * power(div(550, l), 1.3) / 1.2 for l in BANDS]
BETA_M_SCATTER = 3.996e-3
BETA_M_EXTINCT = 8.396e-3
BETA_OZONE = [2.2e-3, 1.5e-3, 0.15e-3]
MULTIPLE_SCATTER = 0.35
AMBIENT_SCATTER = 0.22

NODES = [-8, -7, -6, -5, -4, -3, -2, -1, 0, 1, 2, 3.5, 5, 7, 9, 12, 16, 20, 26, 34, 45, 60, 75, 90]
FIELDS = 5  # beam, zenith, sunward horizon, opposite horizon, hemisphere mean
_table = None

_od = [0, 0, 0]
_sunOd = [0, 0, 0]

def addDensity(out, r, dt):
    h = max(0, r - R_GROUND)
    out[0] += math.exp(-h / 8) * dt
    out[1] += math.exp(-h / 1.2) * dt
    out[2] += max(0, 1 - abs(h - 25) / 15) * dt

def opticalDepth(od, c):
    return BETA_R[c] * od[0] + (BETA_M_EXTINCT + AEROSOL[c]) * od[1] + BETA_OZONE[c] * od[2]

# Column densities toward the sun; returns false inside the planet's shadow.
def sunColumn(x, y, z, sy, sz):
    b = y * sy + z * sz
    r2 = x * x + y * y + z * z
    if b < 0 and b * b - (r2 - R_GROUND * R_GROUND) > 0:
        return False
    len_ = -b + math.sqrt(b * b - (r2 - R_TOP * R_TOP))
    js_put(_sunOd, 0, set_item(_sunOd, 1, set_item(_sunOd, 2, 0)))
    for i in range(12):
        t0 = (i / 12) ** 2 * len_
        t1 = ((i + 1) / 12) ** 2 * len_
        t = 0.5 * (t0 + t1)
        addDensity(_sunOd, math.hypot(x, y + sy * t, z + sz * t), t1 - t0)
    return True

# Single scattering plus an isotropic multiple-scattering share; the sun lies in the YZ plane.
def scatter(vx=undefined, vy=undefined, vz=undefined, sy=undefined, sz=undefined, out=undefined, base=undefined):
    oy = R_GROUND + 0.2
    b = oy * vy
    len_ = -b + math.sqrt(b * b - (oy * oy - R_TOP * R_TOP))
    mu = vy * sy + vz * sz
    g = 0.8
    pR = 3 / (16 * math.pi) * (1 + mu * mu)
    pM = div(3 / (8 * math.pi) * (1 - g * g) * (1 + mu * mu), (2 + g * g) * power(1 + g * g - 2 * g * mu, 1.5))
    iso = MULTIPLE_SCATTER / (4 * math.pi)
    r0 = 0
    r1 = 0
    r2 = 0
    js_put(_od, 0, set_item(_od, 1, set_item(_od, 2, 0)))
    for i in range(32):
        t0 = (i / 32) ** 2 * len_
        t1 = ((i + 1) / 32) ** 2 * len_
        t = 0.5 * (t0 + t1)
        dt = t1 - t0
        x = vx * t
        y = oy + vy * t
        z = vz * t
        r = math.hypot(x, y, z)
        addDensity(_od, r, dt * 0.5)
        if sunColumn(x, y, z, sy, sz):
            h = max(0, r - R_GROUND)
            dR = math.exp(-h / 8)
            dM = math.exp(-h / 1.2)
            for c in range(3):
                tr = math.exp(-opticalDepth(_od, c) - opticalDepth(_sunOd, c))
                s = BETA_R[c] * dR * (pR + iso) + (BETA_M_SCATTER + 0.9 * AEROSOL[c]) * dM * (pM + iso)
                v = dt * tr * s
                if c == 0:
                    r0 += v
                elif c == 1:
                    r1 += v
                else:
                    r2 += v
        addDensity(_od, r, dt * 0.5)
    out[base] = r0
    out[base + 1] = r1
    out[base + 2] = r2

def table(*_):
    global _table
    if _table:
        return _table
    sun = kelvinToLinear(5900)
    data = Float64Array(len(NODES) * FIELDS * 3)
    tmp = [0, 0, 0]
    for n, el in enumerate(NODES):
        sy = math.sin(el * DEG)
        sz = math.cos(el * DEG)
        at = n * FIELDS * 3
        mass = airMass(max(0, el))
        for c in range(3):
            od = BETA_R[c] * 8 + (BETA_M_EXTINCT + AEROSOL[c]) * 1.2 + BETA_OZONE[c] * 15
            data[at + c] = math.exp(-od * mass)
        scatter(0, 1, 0, sy, sz, data, at + 3)
        scatter(0, math.sin(3 * DEG), math.cos(3 * DEG), sy, sz, data, at + 6)
        # The anti-solar horizon falls into shadow first; look slightly higher there.
        scatter(0, math.sin(8 * DEG), -math.cos(8 * DEG), sy, sz, data, at + 9)
        wSum = 0
        for e in [10, 30, 50, 75]:
            # Sunward, anti-solar, and side directions; the side counts twice by symmetry.
            for ax, az, weight in [[0, 1, 1], [0, -1, 1], [1, 0, 2], [0.7071, 0.7071, 2], [0.7071, -0.7071, 2]]:
                scatter(ax * math.cos(e * DEG), math.sin(e * DEG), az * math.cos(e * DEG), sy, sz, tmp, 0)
                w = weight * math.sin(e * DEG) * math.cos(e * DEG)
                wSum += w
                for c in range(3):
                    data[at + 12 + c] += tmp[c] * w
        for c in range(3):
            data[at + 12 + c] = div(data[at + 12 + c], wSum)
        for f in range(FIELDS):
            for c in range(3):
                data[at + f * 3 + c] *= sun[c]
    _table = data
    return data

# Interpolates one table field in log space into `out` (linear RGB, unnormalised).
def lookup(field, elevation, out):
    data = table()
    e = clamp(elevation, NODES[0], NODES[len(NODES) - 1])
    i = 1
    while i < len(NODES) - 1 and e > NODES[i]:
        i += 1
    u = div(e - js_at(NODES, i - 1), NODES[i] - js_at(NODES, i - 1))
    a = (i - 1) * FIELDS * 3 + field * 3
    b = i * FIELDS * 3 + field * 3
    for c in range(3):
        x = math.log(max(1e-14, data[a + c]))
        y = math.log(max(1e-14, data[b + c]))
        out[c] = math.exp(x + (y - x) * u)
    return out

NIGHT_SKY = freeze_data([0.55, 0.72, 1.0])
OVERCAST = freeze_data([0.93, 0.97, 1.0])
MOON_TINT = freeze_data(kelvinToLinear(4900))
# Clear air without aerosol: band scattering strengths, reddened a little by the return path.
CLEAN_ZENITH = freeze_data([0.24, 0.50, 1.0])
CLEAN_HORIZON = freeze_data([0.62, 0.80, 1.0])
BLUE_NIGHT = freeze_data([0.50, 0.70, 1.0])

def setDirection(out, azimuth, elevation):
    el = elevation * DEG
    az = azimuth * DEG
    out[0] = math.cos(el) * math.sin(az)
    out[1] = math.sin(el)
    out[2] = math.cos(el) * math.cos(az)
    return out

def toPeak(c):
    p = max(c[0], c[1], c[2], 1e-12)
    c[0] /= p
    c[1] /= p
    c[2] /= p
    return c

def blendInto(out, target, w):
    for c in range(3):
        out[c] += (target[c] - out[c]) * w
    return out

def smooth(a, b=undefined, x=undefined):
    u = clamp(div(x - a, b - a))
    return u * u * (3 - 2 * u)

def createDaylightState():
    return Obj(phase="day", sunElevation=0, sunAzimuth=0, sunDir=[0, 1, 0], moonDir=[0, 1, 0], sunLux=0,
        sunHorizontalLux=0, skyLux=0, moonLux=0, moonHorizontalLux=0, totalLux=0, ev100=0, sunColor=[1, 1, 1],
        skyColor=[1, 1, 1], zenithColor=[1, 1, 1], horizonColor=[1, 1, 1], antiHorizonColor=[1, 1, 1], moonColor=[1, 1,
        1], zenithNits=0, horizonNits=0, antiHorizonNits=0, cloud=0, moonElevation=-90, moonPhase=1, moonWaxing=True)

def evalDaylight(opts, out=None):
    """Evaluates natural light into `out`.

      sunElevation, sunAzimuth       degrees
      cloud                          0 clear .. 1 overcast (sun disc fully hidden)
      moonElevation, moonAzimuth     degrees; moonPhase is the lit fraction 0..1 and
                                     moonWaxing the lit side
      nightBlue                      0 physical .. 1 full blue-night convention
      clarity                        0 average hazy air (default) .. 1 clean mountain air: the
                                     sky away from the sun turns a deeper blue, its luminance
                                     stays the same

    `sunLux` and `moonLux` are measured facing the source; `*HorizontalLux`, `skyLux`, and
    `totalLux` on the ground. `*Nits` are sky luminances in cd/m^2. Colours have peak 1.
    """
    fn = "evalDaylight"
    o = opts or Obj()
    el = finite(default(o.sunElevation, 45), "sunElevation", fn, -90, 90)
    az = finite(default(o.sunAzimuth, 0), "sunAzimuth", fn, -720, 720)
    cloud = finite(default(o.cloud, 0), "cloud", fn, 0, 1)
    moonEl = finite(default(o.moonElevation, -90), "moonElevation", fn, -90, 90)
    moonAz = finite(az + 180 if nil(o.moonAzimuth) else o.moonAzimuth, "moonAzimuth", fn, -1080, 1080)
    moonPhase = finite(default(o.moonPhase, 1), "moonPhase", fn, 0, 1)
    nightBlue = finite(default(o.nightBlue, 0), "nightBlue", fn, 0, 1)
    clarity = finite(default(o.clarity, 0), "clarity", fn, 0, 1)
    s = out or createDaylightState()

    s.sunElevation = el
    s.sunAzimuth = az
    s.cloud = cloud
    s.moonElevation = moonEl
    s.moonPhase = moonPhase
    s.moonWaxing = o.moonWaxing is not False
    s.phase = daylightPhase(el)
    setDirection(s.sunDir, az, el)
    setDirection(s.moonDir, moonAz, moonEl)

    # Direct beam from the band transmittances; the sky takes the rest of the measured total.
    clearTotal = 0 if el <= -18 else horizontalIlluminance(el)
    lookup(0, max(0, el), s.sunColor)
    disc = smooth(-0.8, 0.6, el)
    beam = EXTRATERRESTRIAL_LUX * linearLuminance(s.sunColor) * disc
    sinEl = max(0, s.sunDir[1])
    direct = min(beam * sinEl, 0.92 * clearTotal)
    toPeak(s.sunColor)
    open = power(1 - cloud, 1.5)
    s.sunHorizontalLux = direct * open
    s.sunLux = direct / sinEl * open if sinEl > 1e-3 else beam * open
    # Overcast skies pass roughly a sixth of the clear total and spread it over the dome.
    s.skyLux = (clearTotal - direct) * (1 - cloud) + 0.16 * clearTotal * cloud

    # Moon: full-phase illuminance scaled by phase and by extinction relative to the zenith.
    moonUp = smooth(-0.8, 1.5, moonEl)
    phaseGain = power(moonPhase, 2.2)
    moonAir = math.exp(-0.21 * (airMass(max(0, moonEl)) - 1))
    s.moonLux = FULL_MOON_LUX * phaseGain * moonAir * moonUp * open
    s.moonHorizontalLux = s.moonLux * max(0, s.moonDir[1])
    night = STARLIGHT_LUX * (1 - 0.7 * cloud) + 0.12 * s.moonHorizontalLux
    s.skyLux += night
    s.totalLux = s.sunHorizontalLux + s.skyLux + s.moonHorizontalLux
    s.ev100 = luxToEv100(s.totalLux)

    # Sky colours and luminances, normalised so the dome integrates to `skyLux`.
    colorEl = max(NODES[0], el)
    lookup(1, colorEl, s.zenithColor)
    lookup(2, colorEl, s.horizonColor)
    lookup(3, colorEl, s.antiHorizonColor)
    lookup(4, colorEl, s.skyColor)
    mean = max(1e-14, linearLuminance(s.skyColor))
    # Repeated scattering never leaves a part of the dome black, not even inside the
    # planet's shadow; every direction keeps a share of the hemisphere mean.
    for c in [s.zenithColor, s.horizonColor, s.antiHorizonColor]:
        for q in range(3):
            c[q] += AMBIENT_SCATTER * s.skyColor[q]
    meanNits = s.skyLux / math.pi
    flat = 1 - (1 - cloud) ** 2
    dark = clamp(div(night, s.skyLux))
    # The solar aureole is far brighter than the band around it; cap what a wide area shows.
    def level(c, cap=undefined, *_):
        relative = min(cap, linearLuminance(c) / mean)
        return meanNits * (relative + (1 - relative) * max(flat, dark))
    # A CIE overcast dome is three times brighter overhead than at the horizon.
    s.zenithNits = level(s.zenithColor, 1.6) * (1 + 0.29 * flat)
    s.horizonNits = level(s.horizonColor, 4.5) * (1 - 0.57 * flat)
    s.antiHorizonNits = level(s.antiHorizonColor, 3) * (1 - 0.57 * flat)

    for c in [s.zenithColor, s.horizonColor, s.antiHorizonColor, s.skyColor]:
        toPeak(c)
        # Three broad bands overstate green between warm and cool light; real skies pass
        # through peach and neutral instead.
        js_put(c, 1, min(c[1], 0.515 * (c[0] + c[2])))
        if clarity > 0:
            target = CLEAN_HORIZON if same(c, s.antiHorizonColor) or same(c, s.horizonColor) else CLEAN_ZENITH
            share = 0.35 * smooth(8, 35, el) if same(c, s.horizonColor) else 0.8 * smooth(2, 25, el) if same(c,
                s.antiHorizonColor) else 0.65 if same(c, s.skyColor) else 0.85
            blendInto(c, target, clarity * share)
        blendInto(c, NIGHT_SKY, dark)
        blendInto(c, OVERCAST, flat)
        toPeak(c)
    s.moonColor[0] = MOON_TINT[0]
    s.moonColor[1] = MOON_TINT[1]
    s.moonColor[2] = MOON_TINT[2]
    if nightBlue > 0:
        # The convention only applies where vision is mesopic or darker.
        mesopic = nightBlue * (1 - smooth(-0.5, 1.5, math.log10(max(1e-6, s.totalLux))))
        toPeak(blendInto(s.moonColor, BLUE_NIGHT, mesopic))
        toPeak(blendInto(s.skyColor, BLUE_NIGHT, 0.5 * mesopic))
    return s

# ── Mood Bridge ─────────────────────────────────────────────────────────────
def mulLux(color, lux, scale):
    # Peak-1 colour with intensity carrying the photometric luminance.
    y = max(1e-6, linearLuminance(color))
    return lux * scale / y

def daylightMood(state, opts=undefined):
    """Turns a daylight state into a `composeLighting`-compatible mood plus the key-shadow
    settings that match it. The brighter of sun, twilight glow, and moon takes the
    shadow-casting key slot; the other fills. Shadow strength falls to zero where the two are
    equal, so a time-lapse can swap them without a visible step.

      exposure        from `createExposure`; default anchors to a surface facing the key,
                      direct light plus the ambient it also receives
      daylightFactor  share of outdoor light reaching an interior as ambient (1 outdoors,
                      about 0.02 in a windowed room)
      groundAlbedo    reflectance of the surroundings feeding the lower hemisphere
      practical       `{ color, intensity, distance }` default for un-described points
    """
    if opts is undefined:
        opts = Obj()
    fn = "daylightMood"
    if not state or not isinstance(state.sunDir, list):
        raise RangeError(f"{fn}: expected a state from evalDaylight")
    daylightFactor, groundAlbedo, label, practical = fields(opts, daylightFactor=1, groundAlbedo=0.2, label=undefined,
        practical=None)
    if label is undefined:
        label = f"Daylight {text(state.phase)}"
    finite(daylightFactor, "daylightFactor", fn, 0, 1)
    finite(groundAlbedo, "groundAlbedo", fn, 0, 1)

    # Below the horizon the bright western sky still models form; treat it as a soft, low key.
    glow = smooth(3, -2, state.sunElevation) * (1 - state.cloud)
    glowLux = 0.55 * state.skyLux * glow
    sunSide = state.sunLux + glowLux
    sunEl = max(state.sunElevation, 3 + 19 * glow)
    sunDir = setDirection([0, 0, 0], state.sunAzimuth, sunEl)
    sunColor = [0, 0, 0]
    wGlow = glowLux / sunSide if sunSide > 0 else 0
    warmth = 0.12 + 0.38 * smooth(-7, 0, state.sunElevation)
    for c in range(3):
        js_put(sunColor, c, state.sunColor[c] * (1 - wGlow) + (warmth * state.horizonColor[c] + (1 - warmth)
            * state.zenithColor[c]) * wGlow)
    # Overcast: a broad overhead key keeps some modelling without a sun.
    domeLux = 0.5 * state.skyLux * state.cloud
    domeShare = domeLux / max(1e-9, sunSide + domeLux)
    blendInto(sunColor, state.skyColor, domeShare)
    keyA = Obj(color=toPeak(sunColor), lux=sunSide + domeLux, dir=setDirection(sunDir, state.sunAzimuth,
        sunEl + (68 - min(68, sunEl)) * domeShare) if domeShare > 0 else sunDir, soft=max(wGlow, domeShare))
    keyB = Obj(color=[*state.moonColor], lux=state.moonLux, dir=[*state.moonDir], soft=0)
    swap = keyB.lux > keyA.lux
    key = keyB if swap else keyA
    other = keyA if swap else keyB
    dominance = key.lux / max(1e-9, key.lux + other.lux)

    skyAmbient = max(0, state.skyLux - glowLux * 0.6 - domeLux * 0.6) * daylightFactor
    exposure = opts.exposure or createExposure(Obj(keyLux=max(key.lux + 0.6 * skyAmbient, 1e-3)))
    k = exposure.scale
    bounce = state.totalLux * groundAlbedo * daylightFactor
    # Upward faces see mostly the zenith half of the dome, which stays cool at low sun.
    domeColor = peakNormalize([0.4 * v + 0.6 * state.zenithColor[c] for c, v in enumerate(state.skyColor)])
    skyPart = mulLux(domeColor, skyAmbient * 0.8, k)
    # The hemisphere light shares one intensity, so the ground colour carries the ratio.
    groundRatio = clamp(bounce / (skyAmbient * 0.8), 0, 1.6) if skyAmbient > 0 else 0
    direct = clamp(state.sunHorizontalLux / max(1e-9, state.totalLux))
    groundTone = peakNormalize([v + (state.sunColor[c] - v) * direct for c, v in enumerate(state.skyColor)])
    fillFromSky = 0.2 * skyAmbient
    useOther = other.lux * other.dir[1] > fillFromSky
    fillDir = other.dir if useOther else setDirection([0, 0, 0], state.sunAzimuth + 155, 32)

    return Obj(label=label, hemi=Obj(sky=domeColor, ground=[v * groundRatio * 0.6 for v in groundTone],
        intensity=skyPart), key=Obj(color=key.color, intensity=mulLux(key.color, key.lux, k), dir=key.dir),
        fill=Obj(color=other.color, intensity=mulLux(other.color, other.lux, k), dir=fillDir) if useOther
        else Obj(color=[*domeColor], intensity=mulLux(domeColor, fillFromSky, k), dir=fillDir),
        practical=merge(Obj(decay=2, distance=0), practical) if practical else Obj(color=[1, 0.72, 0.42], intensity=0,
        distance=0, decay=2), air=Obj(beam=0.085, ribbon=0.22), keyShadow=Obj(intensity=clamp(0.94 * smooth(0.5, 0.85,
        dominance) * (1 - 0.72 * key.soft), 0, 1), 
# Solar and lunar discs are about 0.53 degrees; soft keys use the widest stable filter.
angularSize=0.0093 + 0.16 * key.soft), exposure=exposure)

# ── Screen-Space Sky Backdrop ───────────────────────────────────────────────
BACKDROP_VERTEX = "\nvarying vec2 vNdc;\nvoid main() {\n  vNdc = position.xy;\n  gl_Position = vec4(position.xy, 1.0, 1.0);\n}"

BACKDROP_FRAGMENT = "\nprecision highp float;\nvarying vec2 vNdc;\nuniform vec3 uZenith, uHorizon, uAntiHorizon, uGround, uSunDir, uSunGlow;\nuniform vec3 uRight, uUp, uForward;\nuniform vec2 uTanHalf;\nuniform float uHorizonY, uGlowPower, uDither;\n// Sunset orange and zenith blue mix through neutral in OKLab, not through green.\nvec3 toLab(vec3 c) {\n  vec3 l = pow(max(vec3(\n    dot(c, vec3(0.4122214708, 0.5363325363, 0.0514459929)),\n    dot(c, vec3(0.2119034982, 0.6806995451, 0.1073969566)),\n    dot(c, vec3(0.0883024619, 0.2817188376, 0.6299787005))), vec3(0.0)), vec3(1.0 / 3.0));\n  return vec3(\n    dot(l, vec3(0.2104542553, 0.7936177850, -0.0040720468)),\n    dot(l, vec3(1.9779984951, -2.4285922050, 0.4505937099)),\n    dot(l, vec3(0.0259040371, 0.7827717662, -0.8086757660)));\n}\nvec3 fromLab(vec3 c) {\n  vec3 l = vec3(\n    c.x + 0.3963377774 * c.y + 0.2158037573 * c.z,\n    c.x - 0.1055613458 * c.y - 0.0638541728 * c.z,\n    c.x - 0.0894841775 * c.y - 1.2914855480 * c.z);\n  l = l * l * l;\n  return vec3(\n    dot(l, vec3(4.0767416621, -3.3077115913, 0.2309699292)),\n    dot(l, vec3(-1.2684380046, 2.6097574011, -0.3413193965)),\n    dot(l, vec3(-0.0041960863, -0.7034186147, 1.7076147010)));\n}\nvoid main() {\n  // The stage camera is orthographic, so rays come from a virtual lens, not the projection.\n  vec3 flat3 = normalize(vec3(uForward.x, 0.0, uForward.z) + vec3(0.0, 1e-5, 0.0));\n  float tanEl = (vNdc.y - uHorizonY) * uTanHalf.y;\n  vec3 dir = normalize(flat3 + uRight * vNdc.x * uTanHalf.x + vec3(0.0, tanEl, 0.0));\n  float up = max(0.0, dir.y);\n  float side = 0.5 + 0.5 * dot(normalize(vec3(dir.x, 0.0, dir.z)), normalize(vec3(uSunDir.x, 0.0, uSunDir.z) + vec3(0.0, 0.0, 1e-5)));\n  vec3 rim = mix(toLab(uAntiHorizon), toLab(uHorizon), side * side);\n  vec3 sky = max(fromLab(mix(rim, toLab(uZenith), 1.0 - exp(-3.4 * up))), vec3(0.0));\n  float mu = max(0.0, dot(dir, uSunDir));\n  sky += uSunGlow * pow(mu, uGlowPower);\n  // Below the virtual horizon the haze sinks into the ground tone.\n  float below = smoothstep(0.0, 0.30, -tanEl);\n  vec3 c = mix(sky, uGround, below);\n  float n = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5;\n  c *= 1.0 + n * uDither;\n  gl_FragColor = vec4(max(c, vec3(0.0)), 1.0);\n}"

# Opt-in layers, spliced into the backdrop shader once at creation. Every pattern is a fixed
# function of view direction, so nothing swims, twinkles, or depends on frame order.
LAYER_UNIFORMS = "\nuniform vec3 uHaloColor, uDiscColor, uMoonDir, uMoonColor, uMoonLit, uCloudLit, uCloudShade;\nuniform vec4 uMoonShape;\nuniform vec3 uCloudShape;\nuniform vec2 uCloudDrift;\nuniform float uStars, uGradient, uPixel;\nfloat cellHash(vec2 p) {\n  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));\n  q += dot(q, q.yzx + 33.33);\n  return fract((q.x + q.y) * q.z);\n}\nfloat softField(vec2 p) {\n  vec2 i = floor(p), f = fract(p);\n  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);\n  return mix(mix(cellHash(i), cellHash(i + vec2(1.0, 0.0)), f.x), mix(cellHash(i + vec2(0.0, 1.0)), cellHash(i + vec2(1.0, 1.0)), f.x), f.y);\n}\n// Position on the virtual lens, in tangent units; discs drawn here stay round everywhere.\nvec2 onLens(vec3 d, vec3 ahead) {\n  return vec2(dot(d, uRight), d.y) / max(1e-4, dot(d, ahead));\n}\n// Stars sit on an equal-area direction grid, at most one per cell, few of them bright.\nfloat starField(vec3 d, vec2 lens, vec3 ahead) {\n  float rows = 46.0;\n  float sum = 0.0;\n  float row0 = floor((d.y * 0.5 + 0.5) * rows);\n  float turn = atan(d.x, d.z) / 6.2831853 + 0.5;\n  for (int j = -1; j <= 1; j++) {\n    float row = row0 + float(j);\n    float y0 = (row + 0.5) / rows * 2.0 - 1.0;\n    float cols = max(4.0, floor(2.0 * rows * sqrt(max(0.01, 1.0 - y0 * y0))));\n    for (int i = -1; i <= 1; i++) {\n      float col = mod(floor(turn * cols) + float(i), cols);\n      float pick = cellHash(vec2(col, row) + 7.0);\n      if (pick > 0.42) continue;\n      float y = (row + 0.15 + 0.7 * cellHash(vec2(col, row) + 31.0)) / rows * 2.0 - 1.0;\n      float az = ((col + 0.15 + 0.7 * cellHash(vec2(col, row) + 57.0)) / cols - 0.5) * 6.2831853;\n      vec3 s = vec3(sqrt(max(0.0, 1.0 - y * y)) * sin(az), y, sqrt(max(0.0, 1.0 - y * y)) * cos(az));\n      // Counts grow about threefold per magnitude; keep the sky sparse and the range wide.\n      float power = 0.16 + 0.84 * pow(1.0 - pick / 0.42, 3.2);\n      float seen = smoothstep(0.0, 0.22, power - (1.0 - uStars) * 0.95) * uStars;\n      float r = length(lens - onLens(s, ahead)) / (uPixel * (0.72 + 0.75 * power));\n      sum += seen * power * exp(-r * r);\n    }\n  }\n  return sum;\n}"

LAYER_BODY = "\n  // Extra depth of tone from a pale horizon to a deep zenith.\n  sky *= mix(1.0, mix(1.16, 0.66, smoothstep(0.0, 0.62, up)), uGradient);\n  // Broad warm light around a low sun, wider along the horizon than above it.\n  vec3 toSun = vec3(uSunDir.x, 0.0, uSunDir.z) + vec3(0.0, 0.0, 1e-5);\n  float across = 1.0 - max(0.0, dot(normalize(vec3(dir.x, 0.0, dir.z)), normalize(toSun)));\n  float above = max(0.0, dir.y - max(0.0, uSunDir.y));\n  float below0 = max(0.0, uSunDir.y - dir.y);\n  sky += uHaloColor * exp(-across * 9.0 - above * 5.5 - below0 * 3.0);\n  vec2 lens = vec2(vNdc.x * uTanHalf.x, tanEl);\n  float separation = dot(uSunDir, flat3) > 0.05 ? length(lens - onLens(uSunDir, flat3)) : 1.0;\n  sky = mix(sky, max(sky, uDiscColor), 1.0 - smoothstep(0.00463 - 0.5 * uPixel, 0.00463 + 0.5 * uPixel, separation));\n  float veil = 0.0;\n  vec3 deck = vec3(0.0);\n  if (uCloudShape.x > 0.0) {\n    // One flat layer seen from below, stretched along the horizon by perspective.\n    vec2 p = dir.xz / (max(0.0, dir.y) + 0.30) * uCloudShape.y + uCloudDrift;\n    float n = 0.56 * softField(p) + 0.28 * softField(p * 2.1 + 17.0) + 0.16 * softField(p * 4.3 + 41.0);\n    float body = 0.86 * smoothstep(1.0 - uCloudShape.x - 0.16, 1.0 - uCloudShape.x + 0.24, n);\n    // Light comes from the sun's side: compare the field a step toward it.\n    vec2 q = p + 0.35 * normalize(vec2(uSunDir.x, uSunDir.z) + vec2(1e-5, 0.0));\n    float n2 = 0.56 * softField(q) + 0.28 * softField(q * 2.1 + 17.0) + 0.16 * softField(q * 4.3 + 41.0);\n    float lit = clamp(0.55 + 2.2 * (n - n2), 0.0, 1.0);\n    deck = mix(uCloudShade, uCloudLit, lit);\n    veil = body * smoothstep(-0.01, 0.10, dir.y);\n  }\n  if (uStars > 0.0) sky += vec3(0.92, 0.96, 1.0) * starField(dir, lens, flat3) * smoothstep(0.02, 0.22, dir.y) * (1.0 - veil);\n  if (uMoonShape.x > 0.0) {\n    // The disc always spans the same angle; phase only moves the terminator across it.\n    vec2 m = dot(uMoonDir, flat3) > 0.05 ? (lens - onLens(uMoonDir, flat3)) / uMoonShape.x : vec2(1e3);\n    float r = length(m);\n    float aa = uPixel / uMoonShape.x;\n    float inside = (1.0 - smoothstep(1.0 - 0.5 * aa, 1.0 + 0.5 * aa, r));\n    float limb = sqrt(max(0.0, 1.0 - m.y * m.y));\n    float day = smoothstep(-0.10 - aa, 0.10 + aa, m.x * uMoonShape.z + limb * uMoonShape.y);\n    float face = 0.90 + 0.10 * softField(m * 2.6 + 9.0);\n    sky += uMoonColor * uMoonShape.w * exp(-r * 0.32) * (1.0 - inside) * (1.0 - 0.6 * veil);\n    sky = mix(sky, uMoonLit * mix(0.045, face, day), inside * (1.0 - 0.85 * veil));\n  }\n  sky = mix(sky, deck, veil);"

SKY_LAYERS = freeze_data(["gradient", "glow", "moon", "stars", "clouds"])
MOON_ANGULAR_DIAMETER = 0.518
CLOUD_SCALE = 1.9

LAYERED_FRAGMENT = replace(replace(replace(BACKDROP_FRAGMENT, "void main() {", f"{LAYER_UNIFORMS}\nvoid main() {{"),
    "1.0 - exp(-3.4 * up)", "1.0 - exp(-(3.4 + 4.2 * uGradient) * up)"), "  // Below the virtual horizon",
    f"{LAYER_BODY}\n  // Below the virtual horizon")

def createSkyBackdrop(K, parent, opts=undefined):
    """Full-screen sky behind the stage. An orthographic camera sees every pixel along the same
    direction, so a sky dome would render as one flat colour; this backdrop assigns each
    pixel a direction from a virtual lens instead. It writes no depth, draws first, casts
    nothing, and adds no light.

    `api.setDaylight(state, { exposure, gain, tone, ground })` loads a daylight state; `gain`
    scales backdrop luminance only, like a scrim, and `tone` maps each sky colour (pass
    `lighting.tone` so the sky shares the camera balance and house envelope). `horizon` is the horizon height in
    normalised screen units (-1 bottom .. 1 top); `fov` is the virtual vertical lens angle.

    `layers` opts into any of `SKY_LAYERS` (or `true` for all): a deeper horizon-to-zenith
    `gradient`, a sun `glow` near the horizon with the sun's disc, a `moon` disc of constant
    angular size, `stars` that fade in through twilight, and one soft layer of `clouds`. They
    compile once; without them the shader is the plain gradient.

    With layers, `setDaylight` also takes `clouds` (cover 0..1, default from the state),
    `drift` (cloud offset as a number or `[x, z]`, a pure function of time if animated; see
    `weather.cloudDrift`), and `starGain`.
    `hold` maps the brightest part of the sky to that display level and compresses the rest
    below it, so a window pane keeps its tones in a room exposed for the interior.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createSkyBackdrop"
    horizon = finite(default(opts.horizon, -0.12), "horizon", fn, -3, 3)
    fov = finite(default(opts.fov, 48), "fov", fn, 5, 140)
    chosen = SKY_LAYERS if opts.layers is True else opts.layers if truthy(opts.layers) else []
    if not isinstance(chosen, list) or any(not includes(SKY_LAYERS, l) for l in chosen):
        raise RangeError(f"{fn}: layers must be true or a list of {join(SKY_LAYERS, ", ")}")
    has = from_entries([[l, includes(chosen, l)] for l in SKY_LAYERS])
    layered = len(chosen) > 0
    material = T.ShaderMaterial(Obj(uniforms=merge(Obj(uZenith=Obj(value=T.Color(0, 0, 0)),
        uHorizon=Obj(value=T.Color(0, 0, 0)), uAntiHorizon=Obj(value=T.Color(0, 0, 0)),
        uGround=Obj(value=T.Color(K.theme.palette.ground if nil(K.palette.canvas) else K.palette.canvas)),
        uSunDir=Obj(value=T.Vector3(0, 1, 0)), uSunGlow=Obj(value=T.Color(0, 0, 0)), uRight=Obj(value=T.Vector3(1, 0,
        0)), uUp=Obj(value=T.Vector3(0, 1, 0)), uForward=Obj(value=T.Vector3(0, 0, -1)), uTanHalf=Obj(value=T.Vector2(1,
        1)), uHorizonY=Obj(value=horizon), uGlowPower=Obj(value=24), uDither=Obj(value=0.012)),
        Obj(uHaloColor=Obj(value=T.Color(0, 0, 0)), uDiscColor=Obj(value=T.Color(0, 0, 0)),
        uMoonDir=Obj(value=T.Vector3(0, 1, 0)), uMoonColor=Obj(value=T.Color(0, 0, 0)), uMoonLit=Obj(value=T.Color(0, 0,
        0)), 
# Angular radius, terminator cosine, lit side, halo share.
uMoonShape=Obj(value=T.Vector4(0, 1, 1, 0)), 
# Cover, scale.
uCloudShape=Obj(value=T.Vector3(0, CLOUD_SCALE, 0)), uCloudDrift=Obj(value=T.Vector2(0,
    0)), uCloudLit=Obj(value=T.Color(0, 0, 0)), uCloudShade=Obj(value=T.Color(0, 0,
    0)), uStars=Obj(value=0), uGradient=Obj(value=1 if has.gradient else 0), uPixel=Obj(value=0.001)) if layered
    else Obj()), vertexShader=BACKDROP_VERTEX, fragmentShader=LAYERED_FRAGMENT if layered else BACKDROP_FRAGMENT,
    depthTest=False, depthWrite=False))
    material.name = "skyBackdrop"
    geometry = T.BufferGeometry()
    geometry.setAttribute("position", T.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3))
    geometry.setAttribute("uv", T.Float32BufferAttribute([0, 0, 2, 0, 0, 2], 2))
    mesh = T.Mesh(geometry, material)
    mesh.name = default(opts.name, "SkyBackdrop")
    mesh.frustumCulled = False
    mesh.renderOrder = -10000
    mesh.castShadow = False
    mesh.receiveShadow = False
    assign(mesh.userData, Obj(nxNoShadow=True, nxShadowSet=True, nxNoCollide=True, nxNoBake=True, nxAtmospheric=True,
        nxOpen="screen"))
    u = material.uniforms
    tan = math.tan(fov * DEG / 2)
    groundTone = u.uGround.value.clone()

    def onBeforeRender(_renderer=undefined, _scene=undefined, camera=undefined, *_):
        camera.matrixWorld.extractBasis(u.uRight.value, u.uUp.value, u.uForward.value)
        u.uForward.value.negate()
        aspect = abs((camera.right - camera.left) / max(1e-6, camera.top - camera.bottom)) if get(camera,
            "isOrthographicCamera") else camera.aspect
        u.uTanHalf.value.set(tan * aspect, tan)
        # One screen pixel at a 1080-line frame, so stars and disc edges keep their drawn size.
        if layered:
            u.uPixel.value = 2 * tan / 1080
    mesh.onBeforeRender = onBeforeRender

    def identity(c=undefined, *_):
        return c

    def setDaylight(state, opts=undefined, *_):
        exposure, gain, tone, ground, hold, clouds, drift, starGain = fields(opts, exposure=undefined, gain=1,
            tone=identity, ground=None, hold=None, clouds=None, drift=0, starGain=1)
        if not state or not isinstance(state.sunDir, list):
            raise RangeError(f"{fn}.setDaylight: expected a state from evalDaylight")
        k = (exposure.scale if exposure else createExposure(Obj(keyLux=max(1e-3, state.totalLux))).scale) * gain
        glow = (1 - state.cloud) * smooth(-9, 1, state.sunElevation)
        top = max(state.zenithNits, state.horizonNits * (1 + 0.4 * glow), state.antiHorizonNits, 1e-9) * k
        if hold is not None:
            finite(hold, "hold", f"{fn}.setDaylight", 0.05, 1)
        # Tones keep their order; ratios shrink to the power that a held highlight leaves room for.
        def expose(nits, *_):
            return nits * k if hold is None else hold * power(div(nits * k, top),
                0.7) if top > number(hold) else nits * k
        def put(uniform=undefined, raw=undefined, nits=undefined, role=undefined, *_):
            if role is undefined:
                role = "fill"
            color = tone(raw, role)
            y = expose(nits) / max(1e-6, linearLuminance(color))
            uniform.value.setRGB(color[0] * y, color[1] * y, color[2] * y)
        put(u.uZenith, state.zenithColor, state.zenithNits)
        put(u.uHorizon, state.horizonColor, state.horizonNits)
        put(u.uAntiHorizon, state.antiHorizonColor, state.antiHorizonNits)
        u.uSunDir.value.set(state.sunDir[0], state.sunDir[1], state.sunDir[2])
        put(u.uSunGlow, state.sunColor if state.sunElevation > 0 else state.horizonColor,
            state.horizonNits * 0.55 * glow, "key")
        if layered:
            setLayers(state, put, Obj(clouds=clouds, drift=drift, starGain=starGain, glow=glow))
        if truthy(ground):
            u.uGround.value.setRGB(ground[0], ground[1], ground[2])
        else:
            # The void below the horizon keeps the theme ground, lifted slightly by the sky.
            lift = 0.10 * expose(state.zenithNits)
            u.uGround.value.setRGB(groundTone.r + lift * state.skyColor[0], groundTone.g + lift * state.skyColor[1],
                groundTone.b + lift * state.skyColor[2])
        return mesh

    def setLayers(state, put, opts):
        clouds, drift, starGain, glow = opts.clouds, opts.drift, opts.starGain, opts.glow
        el = state.sunElevation
        low = smooth(-7, 2, el) * (1 - smooth(14, 34, el)) * (1 - state.cloud)
        put(u.uHaloColor, state.sunColor if el > 0 else state.horizonColor, state.horizonNits * 0.8 * low if has.glow
            else 0, "key")
        put(u.uDiscColor, state.sunColor, state.horizonNits * 6 * (1 - state.cloud) ** 2 if has.glow and el > -0.3
            else 0, "key")

        # Stars of the first magnitude show near -6 degrees, the faint ones after nautical dusk.
        dark = smooth(-5, -14, el) * (1 - state.cloud) * (1 - 0.35 * clamp(state.moonLux / FULL_MOON_LUX))
        u.uStars.value = clamp(dark * starGain) if has.stars else 0

        up = smooth(-0.6, 0.4, state.moonElevation) if has.moon else 0
        day = smooth(-6, 4, el)
        u.uMoonDir.value.set(state.moonDir[0], state.moonDir[1], state.moonDir[2])
        illuminated = state.moonPhase
        u.uMoonShape.value.set(0.5 * MOON_ANGULAR_DIAMETER * DEG if up > 0 else 0, 2 * illuminated - 1,
            1 if state.moonWaxing else -1, 0.05 * illuminated * (1 - day) * (1 - 0.8 * state.cloud))
        # The disc is a sunlit surface: near white at night, fading into the sky by day.
        face = tone0(state.moonColor)
        shown = up * (1 - state.cloud) ** 2 * (0.84 - 0.5 * day)
        u.uMoonLit.value.setRGB(0.55 * shown + 0.45 * shown * face[0], 0.55 * shown + 0.45 * shown * face[1],
            0.55 * shown + 0.45 * shown * face[2])
        u.uMoonColor.value.setRGB(face[0] * up, face[1] * up, face[2] * up)

        cover = finite(0.30 + 0.5 * state.cloud if nil(clouds) else clouds, "clouds", f"{fn}.setDaylight", 0,
            1) if has.clouds else 0
        u.uCloudShape.value.set(cover, CLOUD_SCALE, 0)
        if isinstance(drift, list):
            u.uCloudDrift.value.set(finite(drift[0], "drift", f"{fn}.setDaylight"), finite(drift[1], "drift",
                f"{fn}.setDaylight"))
        else:
            u.uCloudDrift.value.set(finite(drift, "drift", f"{fn}.setDaylight"), 0.31 * drift)
        if cover > 0:
            flat = state.cloud
            sunlit = 1 + 0.9 * glow * (1 - flat)
            # By day clouds outshine the blue; once the sun is down they turn into dark shapes that
            # only keep some of the horizon's afterglow on their sunward side.
            day2 = smooth(-3, 5, el)
            base = state.zenithNits * (1 - 0.35 * (1 - flat)) + 0.35 * (1 - flat) * 0.5 * (state.horizonNits
                + state.antiHorizonNits)
            warm = state.sunColor if el > 0 else state.horizonColor
            litTone = mixTones(warm, state.skyColor, clamp(0.40 + 0.35 * (1 - day2) + 0.6 * flat))
            put(u.uCloudLit, litTone, base * (0.80 + (sunlit - 0.80) * day2 + 0.12 * flat), "ambient")
            put(u.uCloudShade, state.skyColor, base * (0.52 + 0.32 * day2 - 0.10 * flat), "ambient")

    mixed = [0, 0, 0]
    def mixTones(a, b, w):
        for c in range(3):
            js_put(mixed, c, a[c] + (b[c] - a[c]) * w)
        return mixed
    def tone0(c):
        return c

    def setHorizon(y=undefined, *_):
        u.uHorizonY.value = finite(y, "horizon", f"{fn}.setHorizon", -3, 3)

    if parent:
        parent.add(mesh)
    mesh.userData.api = Obj(setDaylight=setDaylight, setHorizon=setHorizon)
    mesh.userData.info = Obj(fov=fov, horizon=horizon, layers=[*chosen])
    return mesh

