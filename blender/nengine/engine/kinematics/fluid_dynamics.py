# SPDX-License-Identifier: MIT
# Translated from src/kinematics/fluid_dynamics.js. Do not edit.
"""NEngine Kinematics — Closed-Form Fluid Slosh, Ballistic Pour Stream & Spill Puddle Dynamics

Strictly zero-dependency pure numeric ESM (zero Three.js imports), frame-pure,
zero-persistent-state, zero-GC when caller supplies `out`, and 100% deterministic
under arbitrary forward / reverse / shuffled seek evaluation.

Physics references:
- Dodge, F. T. (2000). The New "Dynamic Behavior of Liquids in Moving Containers"
  (fundamental antisymmetric Bessel mode epsilon_11 = 1.8412).
- Bernoulli + continuity tapering for free-falling laminar pour streams.
- Area-preserving sessile equilibrium film puddle spread with deterministic ballistic droplets.
"""
import math
from ..js import (Float64Array, Int32Array, JsTypeError, Obj, RangeError, at, char_code, default, div, freeze_data, get,
    has_own, i32, irange, iround, is_finite, is_number, is_object, is_view, length, merge, nil, number, power, put,
    set_length, text as js_text, truthy, u32, undefined)
from .springs import clamp
from .beverage_flow import pourFraction, pourSlope, pourSlopeBound

PI = math.pi
TAU = math.pi * 2
EPSILON_11 = 1.8412  # First root of J_1'(x) = 0 (fundamental antisymmetric slosh mode)
DEFAULT_GRAVITY = 9.81

# Physical fluid property presets.
# - viscosityDamping: fundamental slosh damping ratio zeta in [0.04, 0.25]
# - filmThickness: equilibrium sessile puddle film thickness h_film (metres)
# - contactAngleDeg: static wetting contact angle on sealed wood/stone (degrees)
# - density: liquid mass density (kg / m^3)
FLUID_PRESETS = freeze_data(Obj(water=freeze_data(Obj(viscosityDamping=0.05, filmThickness=0.003, contactAngleDeg=68,
    density=998)), whiskey=freeze_data(Obj(viscosityDamping=0.08, filmThickness=0.0024, contactAngleDeg=42,
    density=940)), wine=freeze_data(Obj(viscosityDamping=0.065, filmThickness=0.0028, contactAngleDeg=54, density=990)),
    coffee=freeze_data(Obj(viscosityDamping=0.09, filmThickness=0.003, contactAngleDeg=65, density=1005)),
    syrup=freeze_data(Obj(viscosityDamping=0.24, filmThickness=0.0055, contactAngleDeg=84, density=1370))))

# Art-directed defaults for a typical serving. Foam contributes to damping
# independently of the bulk liquid's resistance to flow. Times are in seconds.
thin = Obj(pourSeconds=1.5, pourSkew=0, pourPulse=0, spreadTau=0.3, splash=1, sipMl=19, sipSeconds=0.40)
hot = merge(thin, pourSkew=0.04, sipMl=9, sipSeconds=0.48)
spirit = merge(thin, pourSkew=-0.12, sipMl=7, sipSeconds=0.43)
fizzy = merge(thin, pourSeconds=1.8, pourSkew=0.08, pourPulse=0.20, splash=0.92, sipMl=14, sipSeconds=0.46)
malt = merge(fizzy, pourSeconds=1.95, pourPulse=0.13, spreadTau=0.36, splash=0.77, sipMl=18, sipSeconds=0.448)
creamy = merge(thin, pourSeconds=1.75, pourSkew=0.19, spreadTau=0.41, splash=0.76, sipMl=16, sipSeconds=0.47)
thick = merge(creamy, pourSeconds=2.7, pourSkew=0.48, pourPulse=0.09, spreadTau=0.78, splash=0.36, sipMl=10,
    sipSeconds=0.55)

def drink(base, flow, properties=undefined):
    return freeze_data(merge(base, flow, properties))

water, coffee, wine, whiskey = FLUID_PRESETS.water, FLUID_PRESETS.coffee, FLUID_PRESETS.wine, FLUID_PRESETS.whiskey
BEVERAGE_PRESETS = freeze_data(Obj(water=drink(water, thin), coffee=drink(coffee, hot), tea=drink(water, hot,
    Obj(viscosityDamping=0.06, density=997, pourSkew=-0.04, sipMl=11)), wine=drink(wine, thin, Obj(pourSkew=-0.08,
    sipMl=12, sipSeconds=0.45)), whiskey=drink(whiskey, spirit), liquor=drink(whiskey, spirit,
    Obj(viscosityDamping=0.075, pourSkew=-0.09, sipMl=8)), vodka=drink(whiskey, spirit, Obj(viscosityDamping=0.07,
    density=950, pourSkew=-0.15, sipMl=6)), rum=drink(whiskey, spirit, Obj(viscosityDamping=0.085, pourSkew=-0.06,
    filmThickness=0.0026)), beer=drink(water, malt, Obj(viscosityDamping=0.115, density=1010, filmThickness=0.00325)),
    lager=drink(water, malt, Obj(viscosityDamping=0.10, density=1008, filmThickness=0.0031, pourPulse=0.16, sipMl=20)),
    stout=drink(water, malt, Obj(viscosityDamping=0.15, density=1016, filmThickness=0.0037, pourPulse=0.07,
    pourSkew=0.18, spreadTau=0.45, splash=0.65, sipMl=15, sipSeconds=0.49)), espresso=drink(coffee, hot,
    Obj(viscosityDamping=0.12, filmThickness=0.0033, pourSkew=0.12, sipMl=6)), cappuccino=drink(coffee, creamy,
    Obj(viscosityDamping=0.19, density=1020, filmThickness=0.0039, pourSkew=0.26, splash=0.6, sipMl=9,
    sipSeconds=0.51)), latte=drink(coffee, creamy, Obj(viscosityDamping=0.13, density=1025, filmThickness=0.0035,
    pourSkew=0.16, sipMl=11, sipSeconds=0.5)), hotChocolate=drink(coffee, creamy, Obj(viscosityDamping=0.17,
    density=1050, filmThickness=0.0042, pourSkew=0.32, pourSeconds=2.1, spreadTau=0.55, splash=0.56, sipMl=8,
    sipSeconds=0.53)), matcha=drink(water, hot, Obj(viscosityDamping=0.107, density=1003, filmThickness=0.0032,
    pourSkew=0.09, splash=0.86, sipMl=10)), milk=drink(water, creamy, Obj(viscosityDamping=0.095, density=1030,
    filmThickness=0.0034, pourSkew=0.13)), oatMilk=drink(water, creamy, Obj(viscosityDamping=0.125, density=1020,
    filmThickness=0.0037, sipMl=15)), orangeJuice=drink(water, creamy, Obj(viscosityDamping=0.11, density=1045,
    filmThickness=0.00355, pourSkew=0.17, pourPulse=0.04, sipMl=17)), appleJuice=drink(water, thin,
    Obj(viscosityDamping=0.072, density=1040, filmThickness=0.00315, pourSkew=0.055, sipMl=18)), lemonade=drink(water,
    thin, Obj(viscosityDamping=0.067, density=1030, filmThickness=0.00305, pourSkew=0.025, sipMl=17)),
    smoothie=drink(water, thick, Obj(viscosityDamping=0.22, density=1060, filmThickness=0.0052)), milkshake=drink(water,
    thick, Obj(viscosityDamping=0.245, density=1050, filmThickness=0.006, pourSeconds=3.1, pourSkew=0.59,
    pourPulse=0.06, spreadTau=0.94, splash=0.25, sipMl=8, sipSeconds=0.58)), ayran=drink(water, creamy,
    Obj(viscosityDamping=0.145, density=1035, filmThickness=0.004, pourSeconds=2, pourSkew=0.24, spreadTau=0.5,
    sipMl=14, sipSeconds=0.5)), sparklingWater=drink(water, fizzy, Obj(viscosityDamping=0.062, pourSkew=0, sipMl=16)),
    cola=drink(water, fizzy, Obj(viscosityDamping=0.088, density=1040, filmThickness=0.0033, pourPulse=0.24)),
    gingerAle=drink(water, fizzy, Obj(viscosityDamping=0.082, density=1035, filmThickness=0.0032, sipMl=15)),
    champagne=drink(wine, fizzy, Obj(viscosityDamping=0.092, pourSeconds=2.15, pourPulse=0.27, sipMl=10)),
    whiteWine=drink(wine, thin, Obj(viscosityDamping=0.058, pourSkew=-0.11, sipMl=13, sipSeconds=0.44)),
    roseWine=drink(wine, thin, Obj(viscosityDamping=0.061, pourSkew=-0.095, sipMl=12, sipSeconds=0.44)),
    cider=drink(water, fizzy, Obj(viscosityDamping=0.098, density=1012, filmThickness=0.0031, pourPulse=0.14,
    sipMl=16))))

def frustumCapacityMl(rBottom, rTop, yMin, yMax):
    h = yMax - yMin
    return PI * h / 3 * (rBottom * rBottom + rBottom * rTop + rTop * rTop) * 1e6

# Exact inner wall frustum profiles for drinking & pouring vessels (1:1 metres).
# Linear inner wall generator: rInner(y) = rBottom + (rTop - rBottom) * (y - yMin) / (yMax - yMin).
VESSEL_PROFILES = freeze_data(Obj(tumbler=freeze_data(Obj(rBottom=0.031, rTop=0.039, yMin=0.012, yMax=0.084,
    capacityMl=frustumCapacityMl(0.031, 0.039, 0.012, 0.084), rimOuterRadius=0.044, baseOuterRadius=0.035, gripY=0.042,
    spoutRadius=0.006)), mug=freeze_data(Obj(rBottom=0.036, rTop=0.038, yMin=0.010, yMax=0.095,
    capacityMl=frustumCapacityMl(0.036, 0.038, 0.010, 0.095), rimOuterRadius=0.043, baseOuterRadius=0.040, gripY=0.052,
    spoutRadius=0.0065)), wine_glass=freeze_data(Obj(rBottom=0.024, rTop=0.035, yMin=0.095, yMax=0.185,
    capacityMl=frustumCapacityMl(0.024, 0.035, 0.095, 0.185), rimOuterRadius=0.037, baseOuterRadius=0.034, gripY=0.062,
    spoutRadius=0.0055)), bottle=freeze_data(Obj(rBottom=0.036, rTop=0.015, yMin=0.014, yMax=0.255,
    capacityMl=frustumCapacityMl(0.036, 0.015, 0.014, 0.255), rimOuterRadius=0.018, baseOuterRadius=0.042, gripY=0.110,
    spoutRadius=0.006)), pitcher=freeze_data(Obj(rBottom=0.056, rTop=0.044, yMin=0.012, yMax=0.212,
    capacityMl=frustumCapacityMl(0.056, 0.044, 0.012, 0.212), rimOuterRadius=0.049, baseOuterRadius=0.061, gripY=0.112,
    spoutRadius=0.0085))))

# --- Pure numeric validation & zero-GC scratch helpers ---
def assertFinite(value, label, *_):
    if not is_number(value) or not is_finite(value):
        raise RangeError(f"{js_text(label)} must be a finite number (got {js_text(value)})")

def assertPositive(value, label, *_):
    if not is_number(value) or not is_finite(value) or value <= 0:
        raise RangeError(f"{js_text(label)} must be a positive finite number (got {js_text(value)})")

def assertNonNegative(value, label, *_):
    if not is_number(value) or not is_finite(value) or value < 0:
        raise RangeError(f"{js_text(label)} must be a non-negative finite number (got {js_text(value)})")

def readVec3Validated(src, dst, label):
    x = undefined
    y = undefined
    z = undefined
    if isinstance(src, list) or is_view(src):
        x = src[0]
        y = src[1]
        z = src[2]
    elif truthy(src) and is_object(src):
        x = get(src, "x")
        y = get(src, "y")
        z = get(src, "z")
    else:
        raise RangeError(f"{js_text(label)} must be a 3D vector")
    if not is_finite(x) or not is_finite(y) or not is_finite(z):
        raise RangeError(f"{js_text(label)} components must be finite numbers")
    dst[0] = x
    dst[1] = y
    dst[2] = z

def readMotionSample(sample, dstPos, dstTilt):
    px = 0
    py = 0
    pz = 0
    tx = 0
    tz = 0
    if isinstance(sample, list) or is_view(sample):
        px = sample[0]
        py = sample[1]
        pz = sample[2]
    elif truthy(sample) and is_object(sample):
        if truthy(get(sample, "pos")):
            p = get(sample, "pos")
            if isinstance(p, list) or is_view(p):
                px = p[0]
                py = p[1]
                pz = p[2]
            else:
                px = get(p, "x")
                py = get(p, "y")
                pz = get(p, "z")
        else:
            px = default(get(sample, "x"), 0)
            py = default(get(sample, "y"), 0)
            pz = default(get(sample, "z"), 0)
        if get(sample, "tiltX") is not undefined:
            tx = get(sample, "tiltX")
        elif get(sample, "pitch") is not undefined:
            tx = get(sample, "pitch")
        if get(sample, "tiltZ") is not undefined:
            tz = get(sample, "tiltZ")
        elif get(sample, "roll") is not undefined:
            tz = get(sample, "roll")
    if not is_finite(px) or not is_finite(py) or not is_finite(pz):
        raise RangeError("containerMotionFn returned non-finite position")
    if not is_finite(tx) or not is_finite(tz):
        raise RangeError("containerMotionFn returned non-finite tilt")
    dstPos[0] = px
    dstPos[1] = py
    dstPos[2] = pz
    if truthy(dstTilt):
        dstTilt[0] = tx
        dstTilt[1] = tz

# Deterministic FNV-1a + Murmur3 finalizer hash matching core/math.js `hash01`.
def hashSeed(seed, salt=undefined, *_):
    if salt is undefined:
        salt = 0
    h = 2166136261 ^ u32(salt)
    text = seed if isinstance(seed, str) else js_text(iround((got if truthy(got := number(seed)) else 0) * 10007))
    for i in irange(length(text)):
        h = i32(h ^ u32(char_code(text, i)))
        h = (h & 0xFFFFFFFF) * 16777619 & 0xFFFFFFFF
    h = u32(h + 0x9e3779b9)
    h = (h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 16) * 0x85ebca6b & 0xFFFFFFFF
    h = (h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 13) * 0xc2b2ae35 & 0xFFFFFFFF
    return h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 16

def hash01(seed, salt=undefined):
    if salt is undefined:
        salt = 0
    return div(hashSeed(seed, salt), 4294967296)

def resolveFluidPreset(fluid):
    if nil(fluid):
        return BEVERAGE_PRESETS.water
    if isinstance(fluid, str):
        p = BEVERAGE_PRESETS[fluid] if has_own(BEVERAGE_PRESETS,
            fluid) else FLUID_PRESETS[fluid] if has_own(FLUID_PRESETS, fluid) else None
        if not p:
            raise RangeError(f"Unknown fluid preset \"{js_text(fluid)}\"")
        return p
    if is_object(fluid):
        return fluid
    raise RangeError("Invalid fluid preset")

def validateDischarge(skew, pulse):
    assertFinite(skew, "pourSkew")
    assertNonNegative(pulse, "pourPulse")
    if abs(skew) + pulse >= 1:
        raise RangeError("Expected |pourSkew| + pourPulse < 1")

def resolveVesselProfile(vessel):
    if nil(vessel):
        return VESSEL_PROFILES.tumbler
    if isinstance(vessel, str):
        p = at(VESSEL_PROFILES, vessel)
        if not p:
            raise RangeError(f"Unknown vessel profile \"{js_text(vessel)}\"")
        return p
    if is_object(vessel):
        assertPositive(vessel.rBottom, "vessel.rBottom")
        assertPositive(vessel.rTop, "vessel.rTop")
        assertFinite(vessel.yMin, "vessel.yMin")
        assertFinite(vessel.yMax, "vessel.yMax")
        if vessel.yMax <= vessel.yMin:
            raise RangeError("vessel.yMax must be strictly greater than vessel.yMin")
        return vessel
    raise RangeError("Invalid vessel profile")

# A foot, belly and neck need separate frusta. Integrate the same inner
# rings used to turn the vessel, without counting its walls or foot.
def sectionVolume(a, b):
    return PI * (b[1] - a[1]) * (a[0] ** 2 + a[0] * b[0] + b[0] ** 2) / 3

def vesselInnerRadiusAt(profileOrName, y):
    """Inner wall radius at local height `y`."""
    p = resolveVesselProfile(profileOrName)
    assertFinite(y, "y")
    if (undefined if nil(p.inner) else length(p.inner)) > 2:
        rings = p.inner
        i = 1
        while i < len(rings) - 1 and y > rings[i][1]:
            i += 1
        a = at(rings, i - 1)
        b = rings[i]
        return a[0] + (b[0] - a[0]) * clamp(div(y - a[1], b[1] - a[1]), 0, 1)
    u = clamp(div(y - p.yMin, p.yMax - p.yMin), 0, 1)
    return p.rBottom + (p.rTop - p.rBottom) * u

def vesselVolumeAtHeight(profileOrName, y):
    """Exact frustum fluid volume (m^3) from `yMin` up to height `y`."""
    p = resolveVesselProfile(profileOrName)
    assertFinite(y, "y")
    yc = clamp(y, p.yMin, p.yMax)
    h = yc - p.yMin
    if h <= 0:
        return 0
    if (undefined if nil(p.inner) else length(p.inner)) > 2:
        volume = 0
        for i in range(1, length(p.inner)):
            a = at(p.inner, i - 1)
            b = p.inner[i]
            if yc < b[1]:
                return volume + sectionVolume(a, [vesselInnerRadiusAt(p, yc), yc])
            volume += sectionVolume(a, b)
        return volume
    r0 = p.rBottom
    r1 = vesselInnerRadiusAt(p, yc)
    return PI * h / 3 * (r0 * r0 + r0 * r1 + r1 * r1)

def vesselHeightForFill(profileOrName, fill):
    """Exact fluid surface height `y` in `[yMin, yMax]` corresponding to fill fraction in `[0, 1]`
    (exact inversion of the conical frustum volume equation).
    """
    p = resolveVesselProfile(profileOrName)
    assertFinite(fill, "fill")
    f = clamp(fill, 0, 1)
    if f <= 0:
        return p.yMin
    if f >= 1:
        return p.yMax
    if (undefined if nil(p.inner) else length(p.inner)) > 2:
        remaining = f * vesselVolumeAtHeight(p, p.yMax)
        for i in range(1, length(p.inner)):
            a = at(p.inner, i - 1)
            b = p.inner[i]
            v = sectionVolume(a, b)
            if remaining <= v and v > 0:
                return sectionHeight(a[0], b[0], a[1], b[1], remaining / v)
            remaining -= v
        return p.yMax
    return sectionHeight(p.rBottom, p.rTop, p.yMin, p.yMax, f)

def sectionHeight(r0, r1, bottom, top, f):
    H = top - bottom
    if abs(r1 - r0) < 1e-7:
        return bottom + f * H
    # Exact cubic frustum volume inversion: (r(y)^3 - r0^3) / (r1^3 - r0^3) = f
    r0_3 = r0 * r0 * r0
    r1_3 = r1 * r1 * r1
    rTarget = math.cbrt(r0_3 + f * (r1_3 - r0_3))
    return bottom + H * clamp(div(rTarget - r0, r1 - r0), 0, 1)

# Ephemeral zero-GC scratch buffers (written before read within each call; zero retained state).
_sloshPos0 = Float64Array(3)
_sloshPos1 = Float64Array(3)
_sloshPos2 = Float64Array(3)
_sloshTiltNow = Float64Array(2)
_sloshCbScratch0 = Obj(x=0, y=0, z=0, pos=[0, 0, 0], tiltX=0, tiltZ=0)
_sloshCbScratch1 = Obj(x=0, y=0, z=0, pos=[0, 0, 0], tiltX=0, tiltZ=0)
_sloshCbScratch2 = Obj(x=0, y=0, z=0, pos=[0, 0, 0], tiltX=0, tiltZ=0)
_pourSpoutPos = Float64Array(3)
_pourSpoutVel = Float64Array(3)
_puddleLobeFreq = Int32Array([2, 3, 5, 7])
_puddleLobeAmp = Float64Array(4)
_puddleLobePhase = Float64Array(4)

def evalFluidSlosh(containerMotionFn, t, opts=None, out=None):
    """Closed-form Duhamel convolution solver for fundamental antisymmetric container slosh.

    Natural frequency:
      omega1 = sqrt(1.8412 * (g / R) * tanh(1.8412 * h / R))

    Adaptive high-resolution causal midpoint quadrature (`taps >= 140`, `ceil(window * omega1 * 4)`)
    eliminates temporal aliasing even for fast 3.5+ Hz rocks tumblers, with zero persistent state.

    @param {function(number, object=): (Array<number>|object)} containerMotionFn
    @param {number} t - Evaluation time in seconds
    @param {object} [opts]
    @param {string|object} [opts.vessel='tumbler'] - Vessel profile key or descriptor
    @param {string|object} [opts.fluid='water'] - Fluid preset key or descriptor
    @param {number} [opts.fill=0.65] - Fill fraction in [0, 1]
    @param {number} [opts.radius] - Optional override for effective inner radius R (m)
    @param {number} [opts.height] - Optional override for inner vessel height H (m)
    @param {number} [opts.fluidDepth] - Optional override for fluid depth h (m)
    @param {number} [opts.damping] - Damping ratio zeta in [0.04, 0.25]
    @param {number} [opts.gravity=9.81] - Gravitational acceleration g (m/s^2)
    @param {number} [opts.dtAccel=1/120] - Central finite-difference step for acceleration (s)
    @param {number} [opts.windowDecay=4.6] - Exponential memory window cutoff (~1% residual)
    @param {number} [opts.taps] - Explicit quadrature tap count (default adaptive >= 140)
    @param {number} [opts.phiMax] - Soft-clip saturation ceiling (rad)
    @param {number} [opts.vesselTiltX=0] - Optional static/dynamic container pitch tilt (rad)
    @param {number} [opts.vesselTiltZ=0] - Optional static/dynamic container roll tilt (rad)
    @param {object} [out] - Optional reusable output object for zero-GC evaluation
    """
    if not callable(containerMotionFn):
        raise JsTypeError("containerMotionFn must be a function")
    assertFinite(t, "t")

    o = opts or Obj()
    profile = resolveVesselProfile(o.profile if nil(o.vessel) else o.vessel)
    fluid = resolveFluidPreset(o.fluid)

    fill = o.fill if o.fill is not undefined else 0.65
    assertFinite(fill, "fill")
    if fill < 0 or fill > 1:
        raise RangeError(f"fill must be in [0, 1] (got {js_text(fill)})")

    H = o.height if o.height is not undefined else profile.yMax - profile.yMin
    assertPositive(H, "height")

    h = undefined
    if o.fluidDepth is not undefined:
        assertNonNegative(o.fluidDepth, "fluidDepth")
        h = min(H, o.fluidDepth)
    else:
        h = vesselHeightForFill(profile, fill) - profile.yMin
        if o.height is not undefined:
            h = fill * H

    R = o.radius if o.radius is not undefined else vesselInnerRadiusAt(profile, profile.yMin + max(0.5 * h, 0.001))
    assertPositive(R, "radius")

    g = o.gravity if o.gravity is not undefined else DEFAULT_GRAVITY
    assertPositive(g, "gravity")

    rawDamping = o.damping if o.damping is not undefined else default(fluid.viscosityDamping, 0.06)
    assertPositive(rawDamping, "damping")
    zeta = clamp(rawDamping, 0.04, 0.25)

    dtAccel = o.dtAccel if o.dtAccel is not undefined else 1 / 120
    assertPositive(dtAccel, "dtAccel")

    windowDecay = o.windowDecay if o.windowDecay is not undefined else 4.6
    assertPositive(windowDecay, "windowDecay")

    spillAngle = math.atan2(max(0, H - h), R)
    phiMax = o.phiMax if o.phiMax is not undefined else min(1.25, max(spillAngle + 0.28, math.atan2(H, R)))
    assertPositive(phiMax, "phiMax")

    res = out or Obj(tilt=[0, 0], tiltX=0, tiltZ=0, rawTiltX=0, rawTiltZ=0, tiltMag=0, omega1=0, freqHz=0, damping=0,
        waveAmp=0, crestHeight=0, spillAngle=0, phiMax=0, spillRate=0, spilling=False, taps=0)
    if not truthy(res.tilt):
        res.tilt = [0, 0]

    # Empty vessel: zero slosh, zero spill.
    if h <= 1e-9 or fill <= 0:
        res.tilt[0] = 0
        res.tilt[1] = 0
        res.tiltX = 0
        res.tiltZ = 0
        res.rawTiltX = 0
        res.rawTiltZ = 0
        res.tiltMag = 0
        res.omega1 = 0
        res.freqHz = 0
        res.damping = zeta
        res.waveAmp = 0
        res.crestHeight = 0
        res.spillAngle = spillAngle
        res.phiMax = phiMax
        res.spillRate = 0
        res.spilling = False
        res.taps = 0
        return res

    # Exact Dodge/Abramson fundamental antisymmetric cylindrical slosh angular frequency.
    omega1 = math.sqrt(EPSILON_11 * div(g, R) * math.tanh(EPSILON_11 * div(h, R)))
    omegaD = omega1 * math.sqrt(max(1e-8, 1 - zeta * zeta))
    decayRate = zeta * omega1
    windowSec = windowDecay / max(1e-4, decayRate)

    # Adaptive tap count >= 140 and >= ceil(windowSec * omega1 * 4) so 3.5+ Hz slosh has zero aliasing.
    taps = undefined
    if o.taps is not undefined:
        if not is_finite(o.taps) or o.taps < 1:
            raise RangeError(f"taps must be a positive finite integer (got {js_text(o.taps)})")
        taps = iround(o.taps)
    else:
        taps = max(140, min(560, math.ceil(windowSec * omega1 * 4)))

    dTau = div(windowSec, taps)
    invDt2 = div(1, dtAccel * dtAccel)
    gain = div(omega1 * omega1, g * omegaD)

    # Sample container's own tilt at current time t (if supplied by containerMotionFn or opts).
    _sloshTiltNow[0] = 0
    _sloshTiltNow[1] = 0
    readMotionSample(containerMotionFn(t, _sloshCbScratch1), _sloshPos1, _sloshTiltNow)
    vTiltX = (o.vesselTiltX if o.vesselTiltX is not undefined else 0) + _sloshTiltNow[0]
    vTiltZ = (o.vesselTiltZ if o.vesselTiltZ is not undefined else 0) + _sloshTiltNow[1]
    assertFinite(vTiltX, "vesselTiltX")
    assertFinite(vTiltZ, "vesselTiltZ")

    # Causal midpoint Duhamel convolution over horizontal container acceleration.
    # Stack-local scalars preserve full re-entrancy even if containerMotionFn invokes nested evaluators.
    convAx = 0
    convAz = 0
    for k in range(taps):
        tau = (k + 0.5) * dTau
        tk = t - tau
        kernel = math.exp(-decayRate * tau) * math.sin(omegaD * tau) * dTau

        readMotionSample(containerMotionFn(tk - dtAccel, _sloshCbScratch0), _sloshPos0, None)
        x0 = _sloshPos0[0]
        z0 = _sloshPos0[2]

        readMotionSample(containerMotionFn(tk, _sloshCbScratch1), _sloshPos1, None)
        x1 = _sloshPos1[0]
        z1 = _sloshPos1[2]

        readMotionSample(containerMotionFn(tk + dtAccel, _sloshCbScratch2), _sloshPos2, None)
        x2 = _sloshPos2[0]
        z2 = _sloshPos2[2]

        ax = (x2 - 2 * x1 + x0) * invDt2
        az = (z2 - 2 * z1 + z0) * invDt2

        convAx += kernel * ax
        convAz += kernel * az

    # Inertial slosh tilt: +X accel pushes fluid toward -X (negative tiltZ); +Z accel pushes toward -Z (positive tiltX).
    rawTiltZ = -gain * convAx + vTiltZ
    rawTiltX = gain * convAz + vTiltX
    rawMag = math.hypot(rawTiltX, rawTiltZ)

    # Soft-clipped physical tilt: tilt = phiMax * tanh(rawTilt / phiMax) along slosh direction.
    tiltX = 0
    tiltZ = 0
    tiltMag = 0
    if rawMag > 1e-12:
        tiltMag = phiMax * math.tanh(div(rawMag, phiMax))
        scale = tiltMag / rawMag
        tiltX = rawTiltX * scale
        tiltZ = rawTiltZ * scale

    waveAmp = R * math.tan(tiltMag)
    crestHeight = h + waveAmp

    # Instantaneous rim overflow rate (m^3/s) via broad-crested weir law when exceeding spillAngle.
    spillRate = 0
    if rawMag > spillAngle:
        effAngle = min(1.45, rawMag)
        hOver = max(0, R * (math.tan(effAngle) - math.tan(spillAngle)))
        excessAng = effAngle - spillAngle
        weirWidth = 2 * R * math.sqrt(clamp(2 * excessAng, 0.05, 1))
        mobility = div(thin.pourSeconds, thin.pourSeconds if nil(fluid.pourSeconds) else fluid.pourSeconds)
        spillRate = 0.62 * mobility * weirWidth * math.sqrt(2 * g) * power(hOver, 1.5)

    res.tilt[0] = tiltX
    res.tilt[1] = tiltZ
    res.tiltX = tiltX
    res.tiltZ = tiltZ
    res.rawTiltX = rawTiltX
    res.rawTiltZ = rawTiltZ
    res.tiltMag = tiltMag
    res.omega1 = omega1
    res.freqHz = omega1 / TAU
    res.damping = zeta
    res.waveAmp = waveAmp
    res.crestHeight = crestHeight
    res.spillAngle = spillAngle
    res.phiMax = phiMax
    res.spillRate = spillRate
    res.spilling = spillRate > 0
    res.taps = taps
    return res

def evalPourStream(spoutPos, spoutVel, targetY, t, opts=None, out=None):
    """Exact volume-conserving ballistic pour stream evaluator.

    Guarantees exact volume conservation |V_src + V_inFlight + V_dst - V0| < 1e-9 across all t:
      V_released(t) = V0 * pourFraction((t - tStart) / (tEnd - tStart))
      V_arrived(t)  = V_released(t - t_flight)
      V_inFlight(t) = V_released(t) - V_arrived(t)
      V_src(t)      = V0 - V_released(t)

    With a fluid, each section carries the discharge at its launch time,
    r² = Q(t - age) / (pi * speed). An explicit spout radius limits the
    visual width. Omitting fluid keeps the legacy fixed inlet radius.
    flowRate and arrivingRate are in m³/s, all masses in kg.

    @param {Array<number>|object} spoutPos - World/stage spout position [x, y, z]
    @param {Array<number>|object} spoutVel - World/stage initial stream exit velocity [vx, vy, vz]
    @param {number} targetY - Receiving liquid surface elevation (m)
    @param {number} t - Evaluation time in seconds
    @param {object} [opts]
    @param {number} [opts.tStart=0] - Pour onset time (s)
    @param {number} [opts.tEnd] - Shutoff time (s), defaults to the beverage duration after onset
    @param {string|object} [opts.fluid] - Beverage key or fluid descriptor
    @param {number} [opts.volume=0.00015] - Total poured volume V0 (m^3; 150 ml default)
    @param {number} [opts.spoutRadius] - Spout radius (m), legacy default 0.006
    @param {number} [opts.samples=16] - Number of centerline sample points (>= 2)
    @param {number} [opts.gravity=9.81] - Gravitational acceleration (m/s^2)
    @param {number} [opts.minFallSpeed=0.15] - Lower bound on exit speed v0 for continuity ratio
    @param {object} [out] - Optional reusable output object for zero-GC evaluation
    """
    readVec3Validated(spoutPos, _pourSpoutPos, "spoutPos")
    readVec3Validated(spoutVel, _pourSpoutVel, "spoutVel")
    assertFinite(targetY, "targetY")
    assertFinite(t, "t")

    o = opts or Obj()
    fluid = resolveFluidPreset(o.fluid)
    skew = default(fluid.pourSkew, 0)
    pulse = default(fluid.pourPulse, 0)
    density = water.density if nil(fluid.density) else fluid.density
    splash = default(fluid.splash, 1)
    validateDischarge(skew, pulse)
    assertPositive(density, "density")
    assertNonNegative(splash, "splash")
    tStart = o.tStart if o.tStart is not undefined else 0
    tEnd = o.tEnd if o.tEnd is not undefined else 1.5 if nil(o.fluid) else tStart + default(fluid.pourSeconds, 1.5)
    assertFinite(tStart, "tStart")
    assertFinite(tEnd, "tEnd")
    if tEnd <= tStart:
        raise RangeError(f"tEnd ({js_text(tEnd)}) must be strictly greater than tStart ({js_text(tStart)})")

    V0 = undefined
    if o.volume is not undefined:
        V0 = o.volume
    elif o.volumeMl is not undefined:
        assertNonNegative(o.volumeMl, "volumeMl")
        V0 = o.volumeMl * 1e-6
    else:
        V0 = 1.5e-4  # 150 ml
    assertNonNegative(V0, "volume")

    spoutRadius = o.spoutRadius if o.spoutRadius is not undefined else 0.006
    assertPositive(spoutRadius, "spoutRadius")

    g = o.gravity if o.gravity is not undefined else DEFAULT_GRAVITY
    assertPositive(g, "gravity")

    samples = iround(o.samples) if o.samples is not undefined else 16
    if not is_finite(samples) or samples < 2:
        raise RangeError(f"samples must be an integer >= 2 (got {js_text(o.samples)})")

    minFallSpeed = o.minFallSpeed if o.minFallSpeed is not undefined else 0.15
    assertPositive(minFallSpeed, "minFallSpeed")

    x0 = _pourSpoutPos[0]
    y0 = _pourSpoutPos[1]
    z0 = _pourSpoutPos[2]
    vx0 = _pourSpoutVel[0]
    vy0 = _pourSpoutVel[1]
    vz0 = _pourSpoutVel[2]

    # Exact ballistic fall time from y0 to targetY under vertical velocity vy0 and gravity g.
    dropY = y0 - targetY
    tFlight = 0
    if dropY > 0:
        disc = vy0 * vy0 + 2 * g * dropY
        tFlight = div(2 * dropY, math.sqrt(disc) - vy0) if vy0 < 0 else div(vy0 + math.sqrt(disc), g)
        if tFlight < 0:
            tFlight = 0
    elif vy0 > 0:
        # Upward launch that still peaks above targetY and falls back down to targetY
        disc = vy0 * vy0 + 2 * g * dropY
        if disc >= 0:
            tFlight = div(vy0 + math.sqrt(disc), g)

    duration = tEnd - tStart
    uNow = div(t - tStart, duration)
    uArr = div(t - tFlight - tStart, duration)
    vReleased = V0 * pourFraction(uNow, skew, pulse)
    vDst = V0 * pourFraction(uArr, skew, pulse)
    vInFlight = vReleased - vDst
    vSrc = V0 - vReleased

    meanRate = div(V0, duration)
    flowRate = meanRate * pourSlope(uNow, skew, pulse)
    arrivingRate = meanRate * pourSlope(uArr, skew, pulse)
    maxFlowRate = meanRate * pourSlopeBound(skew, pulse)
    splashIntensity = clamp(splash * arrivingRate / maxFlowRate, 0, 1) if maxFlowRate > 0 else 0

    # Active flight age interval [tauMin, tauMax] along the ballistic parabola.
    tauMin = max(0, t - tEnd)
    tauMax = min(tFlight, max(0, t - tStart))
    active = V0 > 0 and t > tStart and t < tEnd + tFlight and tauMax > tauMin + 1e-9

    # Prepare / reuse output structure with zero steady-state allocations.
    res = out or Obj(active=False, tFlight=0, volumeTotal=0, volumeSource=0, volumeReleased=0, volumeInFlight=0,
        volumeArrived=0, flowRate=0, splashIntensity=0, impactPoint=[0, 0, 0], points=[], radii=Float64Array(samples),
        samples=samples)
    if not truthy(res.impactPoint):
        res.impactPoint = [0, 0, 0]
    if not truthy(res.points):
        res.points = []
    if length(res.points) != samples:
        oldLen = length(res.points)
        set_length(res.points, samples)
        for i in range(oldLen, samples):
            put(res.points, i, [0, 0, 0])
    if not res.radii or length(res.radii) != samples:
        res.radii = Float64Array(samples)

    v0Speed = max(minFallSpeed, math.hypot(vx0, vy0, vz0))
    v0Sq = v0Speed * v0Speed
    areaScale = min(1, PI * spoutRadius * spoutRadius * v0Speed
        / maxFlowRate) if not nil(o.spoutRadius) and maxFlowRate > 0 else 1
    sMin = tauMin if active else 0
    sMax = tauMax if active else tFlight
    span = sMax - sMin
    invN = div(1, samples - 1)

    for i in range(samples):
        s = i * invN
        tau = sMin + s * span
        px = x0 + vx0 * tau
        py = y0 + vy0 * tau - 0.5 * g * tau * tau
        pz = z0 + vz0 * tau

        pt = res.points[i]
        pt[0] = px
        pt[1] = py
        pt[2] = pz

        if nil(o.fluid):
            speedDown = math.sqrt(v0Sq + 2 * g * max(0, y0 - py))
            res.radii[i] = spoutRadius * math.sqrt(div(v0Speed, speedDown))
        else:
            speed = max(minFallSpeed, math.hypot(vx0, vy0 - g * tau, vz0))
            rate = meanRate * pourSlope(div(t - tau - tStart, duration), skew, pulse) if active else 0
            res.radii[i] = math.sqrt(div(areaScale * rate, PI * speed))

    res.impactPoint[0] = x0 + vx0 * tFlight
    res.impactPoint[1] = targetY
    res.impactPoint[2] = z0 + vz0 * tFlight

    res.active = active
    res.tFlight = tFlight
    res.volumeTotal = V0
    res.volumeSource = vSrc
    res.volumeReleased = vReleased
    res.volumeInFlight = vInFlight
    res.volumeArrived = vDst
    res.massTotal = V0 * density
    res.massSource = vSrc * density
    res.massInFlight = vInFlight * density
    res.massArrived = vDst * density
    res.flowRate = flowRate
    res.arrivingRate = arrivingRate
    res.splashIntensity = splashIntensity
    res.samples = samples
    return res

def evalSpillPuddle(spillVolumeFnOrParams, t, opts=None, out=None):
    """Frame-pure spilled puddle & deterministic ballistic splash droplet evaluator.

    - Cumulative spilled volume V(t) is monotonically non-decreasing and exact-volume-conserved
      with vessel drain (`vesselRemaining + volume === totalVolume`).
    - Equilibrium radius R_eq = sqrt(V / (pi * h_film)), asymptotic spread
      R(t) = R_eq * (1 - exp(-dt / spreadTau)) with default spreadTau = 0.3 s.
    - Multi-lobed radial outline normalized to exact polar area `pi * R(t)^2`, yielding
      `|area * h_film - V| / V < 1e-3` at equilibrium and `|area * currentThickness - V| / V < 1e-12` everywhere.
    - Deterministic seeded (`hash01`) ballistic splash droplets with strict `pos[1] >= surfaceY`.

    @param {function(number): number|object|number} spillVolumeFnOrParams
    @param {number} t - Evaluation time in seconds
    @param {object} [opts]
    @param {string|object} [opts.fluid='water'] - Fluid preset key or descriptor
    @param {number} [opts.filmThickness] - Equilibrium film thickness h_film (m; ~0.003 m for water)
    @param {number} [opts.spreadTau=0.3] - Exponential spread relaxation time constant (s)
    @param {number} [opts.tStart=0] - Spill onset time (s)
    @param {number} [opts.surfaceY=0] - Tabletop / floor elevation (m)
    @param {Array<number>} [opts.center=[0, surfaceY, 0]] - Spill impact center
    @param {number|string} [opts.seed=1729] - Deterministic seed for lobe harmonics & droplets
    @param {number} [opts.lobeSamples=72] - Number of radial outline vertices (>= 8)
    @param {number} [opts.dropletCount=12] - Number of deterministic ballistic droplets (>= 0)
    @param {number} [opts.gravity=9.81] - Gravitational acceleration (m/s^2)
    @param {object} [out] - Optional reusable output object for zero-GC evaluation
    """
    assertFinite(t, "t")

    o = opts or Obj()
    fluid = resolveFluidPreset(get(o, "fluid"))
    hFilm = get(o, "filmThickness") if get(o, "filmThickness") is not undefined else default(fluid.filmThickness, 0.003)
    assertPositive(hFilm, "filmThickness")

    spreadTau = get(o, "spreadTau") if get(o, "spreadTau") is not undefined else default(fluid.spreadTau, 0.3)
    assertPositive(spreadTau, "spreadTau")
    splash = default(fluid.splash, 1)
    assertNonNegative(splash, "splash")

    surfaceY = get(o, "surfaceY") if get(o, "surfaceY") is not undefined else 0
    assertFinite(surfaceY, "surfaceY")

    g = get(o, "gravity") if get(o, "gravity") is not undefined else DEFAULT_GRAVITY
    assertPositive(g, "gravity")

    lobeSamples = iround(get(o, "lobeSamples")) if get(o, "lobeSamples") is not undefined else 72
    if not is_finite(lobeSamples) or lobeSamples < 8:
        raise RangeError(f"lobeSamples must be an integer >= 8 (got {js_text(get(o, "lobeSamples"))})")

    dropletCount = iround(get(o, "dropletCount")) if get(o, "dropletCount") is not undefined else 12
    if not is_finite(dropletCount) or dropletCount < 0:
        raise RangeError(f"dropletCount must be an integer >= 0 (got {js_text(get(o, "dropletCount"))})")

    cx = 0
    cz = 0
    if truthy(get(o, "center")):
        if isinstance(get(o, "center"), list) or is_view(get(o, "center")):
            if length(get(o, "center")) == 2:
                cx = get(o, "center")[0]
                cz = get(o, "center")[1]
            else:
                cx = get(o, "center")[0]
                cz = get(o, "center")[2]
        elif is_object(get(o, "center")):
            cx = default(get(get(o, "center"), "x"), 0)
            cz = default(get(get(o, "center"), "z"), 0)
        assertFinite(cx, "center.x")
        assertFinite(cz, "center.z")

    tStart = get(o, "tStart") if get(o, "tStart") is not undefined else 0
    spillDuration = 0.6
    volume = 0
    totalVolume = None

    if callable(spillVolumeFnOrParams):
        volume = spillVolumeFnOrParams(t)
        assertNonNegative(volume, "spillVolumeFn(t)")
        if get(o, "totalVolume") is not undefined:
            assertNonNegative(get(o, "totalVolume"), "totalVolume")
            totalVolume = get(o, "totalVolume")
    elif is_number(spillVolumeFnOrParams):
        assertNonNegative(spillVolumeFnOrParams, "spillVolume")
        volume = spillVolumeFnOrParams if t >= tStart else 0
        totalVolume = spillVolumeFnOrParams
    elif spillVolumeFnOrParams and is_object(spillVolumeFnOrParams):
        p = spillVolumeFnOrParams
        tStart = p.tStart if p.tStart is not undefined else tStart
        tEnd = p.tEnd if p.tEnd is not undefined else tStart + 0.6
        assertFinite(tStart, "tStart")
        assertFinite(tEnd, "tEnd")
        if tEnd <= tStart:
            raise RangeError(f"tEnd ({js_text(tEnd)}) must be strictly greater than tStart ({js_text(tStart)})")
        spillDuration = tEnd - tStart
        if p.totalVolume is not undefined:
            totalVolume = p.totalVolume
        elif p.volume is not undefined:
            totalVolume = p.volume
        elif p.volumeMl is not undefined:
            assertNonNegative(p.volumeMl, "volumeMl")
            totalVolume = p.volumeMl * 1e-6
        else:
            totalVolume = 1.0e-4
        assertNonNegative(totalVolume, "totalVolume")
        skew = default(fluid.pourSkew, 0)
        pulse = default(fluid.pourPulse, 0)
        validateDischarge(skew, pulse)
        volume = totalVolume * pourFraction(div(t - tStart, spillDuration), skew, pulse)
    else:
        raise RangeError("spillVolumeFnOrParams must be a function, number, or parameter object")
    assertFinite(tStart, "tStart")

    vesselRemaining = max(0, totalVolume - volume) if totalVolume is not None else 0
    dt = max(0, t - tStart)
    eqRadius = math.sqrt(div(volume, PI * hFilm)) if volume > 0 else 0
    spreadFactor = 1 - math.exp(div(-dt, spreadTau)) if dt > 0 else 0
    radius = eqRadius * spreadFactor

    seed = get(o, "seed") if get(o, "seed") is not undefined else 1729

    # Deterministic multi-lobed harmonic modulation normalized for exact polar area preservation.
    # Harmonics m in {2, 3, 5, 7} with modest amplitudes keep f(theta) strictly positive in [0.76, 1.24].
    _puddleLobeAmp[0] = 0.06 + 0.06 * hash01(seed, 101)
    _puddleLobeAmp[1] = 0.04 + 0.05 * hash01(seed, 102)
    _puddleLobeAmp[2] = 0.02 + 0.03 * hash01(seed, 103)
    _puddleLobeAmp[3] = 0.01 + 0.02 * hash01(seed, 104)
    _puddleLobePhase[0] = hash01(seed, 201) * TAU
    _puddleLobePhase[1] = hash01(seed, 202) * TAU
    _puddleLobePhase[2] = hash01(seed, 203) * TAU
    _puddleLobePhase[3] = hash01(seed, 204) * TAU

    # Exact discrete polar RMS normalization:
    # 0.5 * sum_j (alpha * f_j)^2 * dTheta === pi  ==>  alpha = sqrt(2 * pi / (sum_j f_j^2 * dTheta))
    dTheta = div(TAU, lobeSamples)
    res = out or Obj(volume=0, totalVolume=0, vesselRemaining=0, filmThickness=hFilm, currentThickness=hFilm,
        eqRadius=0, radius=0, area=0, eqArea=0, surfaceY=surfaceY, center=[cx, surfaceY, cz],
        radii=Float64Array(lobeSamples), outline=[], lobeSamples=lobeSamples, droplets=[], active=False)
    if not truthy(res.center):
        res.center = [cx, surfaceY, cz]
    res.center[0] = cx
    res.center[1] = surfaceY
    res.center[2] = cz

    if not res.radii or length(res.radii) != lobeSamples:
        res.radii = Float64Array(lobeSamples)
    if not truthy(res.outline):
        res.outline = []
    if length(res.outline) != lobeSamples:
        oldLen = length(res.outline)
        set_length(res.outline, lobeSamples)
        for i in range(oldLen, lobeSamples):
            put(res.outline, i, [0, 0])
    if not truthy(res.droplets):
        res.droplets = []
    if length(res.droplets) != dropletCount:
        oldLen = length(res.droplets)
        set_length(res.droplets, dropletCount)
        for i in range(oldLen, dropletCount):
            put(res.droplets, i, Obj(pos=[cx, surfaceY, cz], radius=0.003, active=False))

    fSqSum = 0
    for j in range(lobeSamples):
        th = j * dTheta
        f = 1.0
        for k in range(4):
            f += _puddleLobeAmp[k] * math.cos(_puddleLobeFreq[k] * th + _puddleLobePhase[k])
        res.radii[j] = f
        fSqSum += f * f

    alpha = math.sqrt(div(TAU, fSqSum * dTheta))
    polarArea = 0
    for j in range(lobeSamples):
        th = j * dTheta
        rj = radius * alpha * res.radii[j]
        res.radii[j] = rj
        pt = res.outline[j]
        pt[0] = cx + rj * math.cos(th)
        pt[1] = cz + rj * math.sin(th)
        polarArea += 0.5 * rj * rj * dTheta

    eqArea = PI * eqRadius * eqRadius
    currentThickness = volume / polarArea if polarArea > 1e-12 else hFilm

    # Deterministic seeded ballistic splash droplets (all strictly pos[1] >= surfaceY).
    launchWindow = min(0.45, max(0.12, spillDuration * 0.65))
    for i in range(dropletCount):
        saltBase = 500 + i * 7
        tLaunch = tStart + hash01(seed, saltBase + 1) * launchWindow
        az = hash01(seed, saltBase + 2) * TAU
        speedH = splash * (0.16 + hash01(seed, saltBase + 3) * 0.38)
        speedY = splash * (0.32 + hash01(seed, saltBase + 4) * 0.62)
        dropR = 0.002 + hash01(seed, saltBase + 5) * 0.0028
        r0 = 0.01 + hash01(seed, saltBase + 6) * 0.024
        tLand = div(2 * speedY, g)

        d = res.droplets[i]
        dtDrop = t - tLaunch
        cAz = math.cos(az)
        sAz = math.sin(az)

        if volume > 1e-12 and dtDrop > 0 and dtDrop < tLand:
            rHoriz = r0 + speedH * dtDrop
            yArc = speedY * dtDrop - 0.5 * g * dtDrop * dtDrop
            put(d.pos, 0, cx + rHoriz * cAz)
            put(d.pos, 1, surfaceY + (yArc if yArc > 0 else 0))
            put(d.pos, 2, cz + rHoriz * sAz)
            d.radius = dropR
            d.active = True
        elif volume > 1e-12 and dtDrop >= tLand:
            rHoriz = r0 + speedH * tLand
            put(d.pos, 0, cx + rHoriz * cAz)
            put(d.pos, 1, surfaceY)
            put(d.pos, 2, cz + rHoriz * sAz)
            d.radius = dropR
            d.active = False
        else:
            put(d.pos, 0, cx + r0 * cAz)
            put(d.pos, 1, surfaceY)
            put(d.pos, 2, cz + r0 * sAz)
            d.radius = dropR
            d.active = False

    res.volume = volume
    res.totalVolume = totalVolume if totalVolume is not None else volume
    res.vesselRemaining = vesselRemaining
    res.filmThickness = hFilm
    res.currentThickness = currentThickness
    res.eqRadius = eqRadius
    res.radius = radius
    res.area = polarArea
    res.eqArea = eqArea
    res.surfaceY = surfaceY
    res.lobeSamples = lobeSamples
    res.active = volume > 1e-12 and radius > 1e-5
    return res

