# SPDX-License-Identifier: MIT
# Translated from src/core/lighting_palettes.js. Do not edit.
"""NEngine Physical Kelvin Palette, OKLCH Mood Grading & Motivated Fixtures

Works seamlessly with NEngine's constant 13-slot `createLightingRig` without
allocating a single `THREE.Light` inside any fixture:

  1. `kelvinToLinear` / `kelvinToHex` — Smooth C-infinity CIE 1931 Planckian
                                        blackbody conversion (1000K..25000K,
                                        strictly monotonic B/R, smooth across 6600K)
  2. `HUE_GRADE_PRESETS`              — Frozen 7 OKLCH tonal grade presets
  3. `gradeMoodByHue`                 — Produces deep-frozen MOODS-compatible
                                        presets (unit dir, decay === 2.0, sRGB <= 243)
  4. `EXTENDED_MOODS`                 — Frozen 10 architectural & atmospheric moods
  5. `assignPracticalSlots`           — Deterministic static priority-desc + id-asc
                                        mapper onto fixed 8-point / 2-spot pool
  6. `createPracticalFixtureLight`    — Bridges fixture live dimmer/kelvin/hue state
                                        into `{ id, priority, point, spot, beam }`
  7. `createPendantLamp`              — Watertight rolled-rim pendant (`brass_dome`,
                                        `industrial`, `atelier_bell`, `mounted: true`)
  8. `createWallSconce`               — Brass backplate + curved arm + frosted glass
  9. `createFestoonStringLights`      — True `cosh` catenary cable & bulbs (`setWind`,
                                        at most 1 aggregate practical anchor)
 10. `createFloorTorchiere`           — Grounded standing uplight (`y = 0`, `tagFurniture`)
 11. `LIGHTING_FIXTURES_CATALOG`      — Frozen manifest exporting all 4 fixtures
"""
import math
from ..js import (Float32Array, Obj, RangeError, at, default, div, fields, fixed, freeze_data, get, has_own, includes,
    irange, is_finite, is_integer, is_number, is_object, join, keys, map_with, merge, nil, rem, slice_of, sort, take,
    text, truthy, undefined, with_accessors, with_getters)
from . import lighting_rig as _lighting_rig
from . import three as T
from .math import (clamp, lerp, pi, tau, sin, cos, DEG)
from ..themes.index import (linearToOklab, oklabToLinear, oklabToOklch, oklchToOklab, linearToHex, hexToLinear)
from ..validation.spatial_tags import tagProp, tagFurniture
from ..library.common import uid, seat, solidSpan, expose
from .emitter_tags import paintGlow, tagEmitter

# Max linear channel whose 8-bit sRGB encoding is strictly <= 243 (0.892 -> 242).
SHOULDER_MAX_LINEAR = 0.892
KELVIN_MIN = 1000
KELVIN_MAX = 25000
PLANCK_C2_NM_K = 1.438776877e7

# ── Validation & Deep-Freeze Utilities ───────────────────────────────────────
def assertFiniteRange(value, min_, max_, label, fnName=undefined):
    if not is_number(value) or not is_finite(value) or value < min_ or value > max_:
        raise RangeError(f"{text(fnName)}: {text(label)} must be finite within [{text(min_)}, {text(max_)}] (got {text(value)})")
    return value

def assertIntegerRange(value, min_, max_, label, fnName):
    if not is_number(value) or not is_integer(value) or value < min_ or value > max_:
        raise RangeError(f"{text(fnName)}: {text(label)} must be an integer within [{text(min_)}, {text(max_)}] (got {text(value)})")
    return value

def assertEnum(value, allowed, label, fnName=undefined):
    if not isinstance(value, str) or not includes(allowed, value):
        raise RangeError(f"{text(fnName)}: invalid {text(label)} \"{text(value)}\" (expected one of: {join(allowed, ", ")})")
    return value

def assertVec3(vec, label, fnName):
    if not isinstance(vec, list) or len(vec) < 3:
        raise RangeError(f"{text(fnName)}: {text(label)} must be a 3-element numeric array")
    for i in range(3):
        if not is_number(vec[i]) or not is_finite(vec[i]):
            raise RangeError(f"{text(fnName)}: {text(label)}[{i}] must be finite (got {text(vec[i])})")
    return [vec[0], vec[1], vec[2]]

def assertPlacementOpts(opts, fnName):
    if opts.x is not undefined:
        assertFiniteRange(opts.x, -1e4, 1e4, "x", fnName)
    if opts.y is not undefined:
        assertFiniteRange(opts.y, -1e4, 1e4, "y", fnName)
    if opts.z is not undefined:
        assertFiniteRange(opts.z, -1e4, 1e4, "z", fnName)
    if opts.yaw is not undefined:
        assertFiniteRange(opts.yaw, -1e4, 1e4, "yaw", fnName)

def deepFreeze(obj):
    return freeze_data(obj, True)

def normalizeDir(d):
    len_ = math.hypot(d[0], d[1], d[2])
    if not is_finite(len_) or len_ < 1e-8:
        return [0, 1, 0]
    return [div(d[0], len_), div(d[1], len_), div(d[2], len_)]

def direction(azimuthDeg, elevationDeg=undefined, *_):
    az = azimuthDeg * DEG
    el = elevationDeg * DEG
    return normalizeDir([math.cos(el) * math.sin(az), math.sin(el), math.cos(el) * math.cos(az)])

def clampLinearShoulder(rgb, maxChannel=undefined):
    if maxChannel is undefined:
        maxChannel = SHOULDER_MAX_LINEAR
    r = max(0, rgb[0])
    g = max(0, rgb[1])
    b = max(0, rgb[2])
    peak = max(r, g, b)
    if peak > maxChannel and peak > 1e-8:
        s = maxChannel / peak
        return [r * s, g * s, b * s]
    return [clamp(r, 0, maxChannel), clamp(g, 0, maxChannel), clamp(b, 0, maxChannel)]

# ── Smooth Physical CIE 1931 Planckian Blackbody Locus ───────────────────────
# Wyman, Sloan, & Shirley (2013) analytical CIE 1931 2-deg color matching functions.
def cieX(lam):
    t1 = (lam - 442.0) * (0.0624 if lam < 442.0 else 0.0374)
    t2 = (lam - 599.8) * (0.0264 if lam < 599.8 else 0.0323)
    t3 = (lam - 501.1) * (0.0490 if lam < 501.1 else 0.0382)
    return 0.362 * math.exp(-0.5 * t1 * t1) + 1.056 * math.exp(-0.5 * t2 * t2) - 0.065 * math.exp(-0.5 * t3 * t3)

def cieY(lam):
    t1 = (lam - 568.8) * (0.0213 if lam < 568.8 else 0.0247)
    t2 = (lam - 530.9) * (0.0613 if lam < 530.9 else 0.0322)
    return 0.821 * math.exp(-0.5 * t1 * t1) + 0.286 * math.exp(-0.5 * t2 * t2)

def cieZ(lam):
    t1 = (lam - 437.0) * (0.0845 if lam < 437.0 else 0.0278)
    t2 = (lam - 459.0) * (0.0385 if lam < 459.0 else 0.0725)
    return 1.217 * math.exp(-0.5 * t1 * t1) + 0.681 * math.exp(-0.5 * t2 * t2)

def fn():
    arr = []
    for lam in range(380, 780 + 1, 10):
        invLam5 = div(550, lam) ** 5
        arr.append(Obj(lam=lam, invLam5=invLam5, x=cieX(lam), y=cieY(lam), z=cieZ(lam)))
    return arr
SPECTRAL_SAMPLES = fn()

def rawPlanckLinear(kelvin):
    X = 0
    Y = 0
    Z = 0
    refExp = div(PLANCK_C2_NM_K, 550 * kelvin)
    for i in range(len(SPECTRAL_SAMPLES)):
        s = SPECTRAL_SAMPLES[i]
        arg = div(PLANCK_C2_NM_K, s.lam * kelvin)
        # Shift exponent by refExp so all intermediate exponentials stay well-scaled at 1000K..25000K.
        denom = math.exp(arg - refExp) - math.exp(-refExp)
        rad = div(s.invLam5, denom)
        X += rad * s.x
        Y += rad * s.y
        Z += rad * s.z
    invY = 1 / max(1e-12, Y)
    xn = X * invY
    zn = Z * invY
    # Standard IEC 61966-2-1 CIE XYZ -> linear Rec.709 / sRGB
    r = 3.2404542 * xn - 1.5371385 - 0.4985314 * zn
    g = -0.9692660 * xn + 1.8760108 + 0.0415560 * zn
    b = 0.0556434 * xn - 0.2040259 + 1.0572252 * zn
    return [r, g, b]

# Calibrate white balance so D65 (6504K) maps cleanly to neutral [1, 1, 1] without any piecewise kink.
PLANCK_D65_REF = rawPlanckLinear(6504)

def softPositive(v, k=0.028):
    return 0.5 * (v + math.sqrt(v * v + k * k))

def kelvinToLinear(kelvin):
    """Smooth continuous Planckian blackbody color temperature conversion into
    normalized linear RGB `[r, g, b]` in `[0, 1]`. Strictly monotonic `B/R` ratio
    across `1000K..25000K` and smooth across `6600K` with zero green discontinuity.
    Throws `RangeError` for non-finite values or `< 1000` / `> 25000`.
    """
    assertFiniteRange(kelvin, KELVIN_MIN, KELVIN_MAX, "kelvin", "kelvinToLinear")
    raw = rawPlanckLinear(kelvin)
    rCal = softPositive(div(raw[0], PLANCK_D65_REF[0]))
    gCal = softPositive(div(raw[1], PLANCK_D65_REF[1]))
    bCal = softPositive(div(raw[2], PLANCK_D65_REF[2]))
    peak = max(rCal, gCal, bCal, 1e-8)
    return [clamp(rCal / peak, 0, 1), clamp(gCal / peak, 0, 1), clamp(bCal / peak, 0, 1)]

def kelvinToHex(kelvin):
    """Converts color temperature in Kelvin (`1000K..25000K`) to uppercase `#RRGGBB`."""
    return linearToHex(kelvinToLinear(kelvin))

# ── OKLCH Tonal Grading Presets & `gradeMoodByHue` ───────────────────────────
HUE_GRADE_PRESETS = deepFreeze(Obj(neutral=Obj(label="Neutral", hueShiftDeg=0, chromaScale=1.0, lightnessScale=1.0,
    warmthKelvin=None, contrast=1.0), warm_amber=Obj(label="Warm Amber", hueShiftDeg=-10, chromaScale=1.18,
    lightnessScale=0.98, warmthKelvin=3200, contrast=1.08), cool_moon=Obj(label="Cool Moon", hueShiftDeg=18,
    chromaScale=0.92, lightnessScale=0.95, warmthKelvin=8200, contrast=1.10), sepia_memory=Obj(label="Sepia Memory",
    hueShiftDeg=-16, chromaScale=0.68, lightnessScale=0.96, warmthKelvin=3600, contrast=0.94),
    teal_noir=Obj(label="Teal Noir", hueShiftDeg=28, chromaScale=1.05, lightnessScale=0.90, warmthKelvin=7400,
    contrast=1.18), rose_dusk=Obj(label="Rose Dusk", hueShiftDeg=-26, chromaScale=1.10, lightnessScale=0.96,
    warmthKelvin=4200, contrast=1.04), emerald_shadow=Obj(label="Emerald Shadow", hueShiftDeg=42, chromaScale=0.96,
    lightnessScale=0.92, warmthKelvin=5600, contrast=1.12)))

def buildMood(label, hemi, key, fill, practical, air=undefined):
    if air is undefined:
        air = Obj()
    def linSafe(hex):
        return clampLinearShoulder(hexToLinear(hex), SHOULDER_MAX_LINEAR)
    return deepFreeze(Obj(label=label, hemi=Obj(sky=linSafe(hemi[0]), ground=linSafe(hemi[1]), intensity=hemi[2]),
        key=Obj(color=linSafe(key[0]), intensity=key[1], dir=direction(key[2], key[3])),
        fill=Obj(color=linSafe(fill[0]), intensity=fill[1], dir=direction(fill[2], fill[3])),
        practical=Obj(color=linSafe(practical[0]), intensity=practical[1], distance=practical[2], decay=2.0),
        air=Obj(beam=default(air.beam, 0.085), ribbon=default(air.ribbon, 0.22))))

# 10 additional museum-grade architectural and outdoor lighting moods,
# all deep-frozen, `MOODS`-compatible, unit `dir`, `practical.decay === 2.0`,
# and display-shoulder safe (`sRGB <= 243`).
EXTENDED_MOODS = freeze_data(Obj(goldenHourAmber=buildMood("Golden Hour Amber", ["#D8AE7A", "#34261B", 0.48],
    ["#F0B96E", 2.05, -68, 17], ["#7E92B8", 0.50, 114, 26], ["#E8A65C", 6.2, 4.1], Obj(beam=0.105, ribbon=0.24)),
    blueHourDusk=buildMood("Blue Hour Dusk", ["#6884AA", "#1B212C", 0.44], ["#92B4DC", 1.48, 48, 22], ["#546D92", 0.46,
    -124, 30], ["#E69C54", 7.8, 4.2], Obj(beam=0.094, ribbon=0.26)), smokyBarTungsten=buildMood("Smoky Bar Tungsten",
    ["#8C6F4E", "#1E1610", 0.30], ["#E2A862", 1.42, -44, 42], ["#64788E", 0.36, 130, 20], ["#E8A258", 7.4, 3.8],
    Obj(beam=0.118, ribbon=0.34)), sodiumStreetNight=buildMood("Sodium Street Night", ["#526486", "#181920", 0.34],
    ["#D89242", 1.72, -32, 34], ["#5E78A4", 0.42, 146, 28], ["#E4943C", 8.0, 4.6], Obj(beam=0.104, ribbon=0.28)),
    moonlitCourtyard=buildMood("Moonlit Courtyard", ["#7C98B8", "#1F242A", 0.42], ["#BCD4EA", 1.92, 56, 48], ["#7492B4",
    0.50, -118, 24], ["#E29E5E", 6.8, 4.0], Obj(beam=0.096, ribbon=0.24)), overcastAtelier=buildMood("Overcast Atelier",
    ["#CDD4DA", "#6A6965", 0.86], ["#E4E6E8", 1.38, -22, 62], ["#B6C2CC", 0.62, 138, 34], ["#DFC292", 4.6, 4.0],
    Obj(beam=0.062, ribbon=0.16)), candlelitIntimate=buildMood("Candlelit Intimate", ["#78563A", "#18110C", 0.24],
    ["#DC8F46", 1.24, -40, 36], ["#566478", 0.30, 128, 22], ["#E69448", 7.2, 3.2], Obj(beam=0.098, ribbon=0.30)),
    dawnMist=buildMood("Dawn Mist", ["#C8B8C2", "#3B363C", 0.58], ["#EABFA0", 1.62, -74, 15], ["#98AFC8", 0.56, 108,
    28], ["#E2B47C", 5.2, 4.1], Obj(beam=0.112, ribbon=0.28)), warmNoirJazz=buildMood("Warm Noir Jazz", ["#706254",
    "#161414", 0.28], ["#E6B874", 1.88, -54, 38], ["#587A88", 0.44, 126, 22], ["#E4A65E", 7.6, 3.9], Obj(beam=0.114,
    ribbon=0.32)), emeraldConservatory=buildMood("Emerald Conservatory", ["#A4BEA8", "#253026", 0.56], ["#DDE2C6", 1.74,
    -30, 52], ["#7FA492", 0.54, 140, 26], ["#E2B672", 5.8, 4.1], Obj(beam=0.102, ribbon=0.24))))

def resolveBaseMood(moodOrName):
    if isinstance(moodOrName, str):
        if has_own(_lighting_rig.MOODS, moodOrName):
            return _lighting_rig.MOODS[moodOrName]
        if has_own(EXTENDED_MOODS, moodOrName):
            return EXTENDED_MOODS[moodOrName]
        raise RangeError(f"gradeMoodByHue: unknown mood \"{text(moodOrName)}\"")
    if not moodOrName or not is_object(moodOrName) or not moodOrName.hemi or not moodOrName.key or not moodOrName.fill or not moodOrName.practical:
        raise RangeError("gradeMoodByHue: moodOrName must be a valid mood name or MOODS-compatible object")
    return moodOrName

def gradeLinearColor(rgb, opts):
    hueShiftDeg, chromaScale, lightnessScale, warmthTint, contrast = opts.hueShiftDeg, opts.chromaScale, opts.lightnessScale, opts.warmthTint, opts.contrast
    baseL, baseC, baseH = take(oklabToOklch(linearToOklab(rgb)), 3)
    shift = 180 if hueShiftDeg == -180 else hueShiftDeg
    h = rem(rem(baseH + shift, 360) + 360, 360)
    L = clamp((0.5 + (baseL - 0.5) * contrast) * lightnessScale, 0.04, 0.93)
    C = clamp(baseC * chromaScale, 0, 0.24)

    def inSafeGamut(v):
        return v[0] >= 0 and v[0] <= SHOULDER_MAX_LINEAR and v[1] >= 0 and v[1] <= SHOULDER_MAX_LINEAR and v[2] >= 0 and v[2] <= SHOULDER_MAX_LINEAR

    out = oklabToLinear(oklchToOklab([L, C, h]))
    if truthy(warmthTint):
        # Softly blend toward Kelvin white-balance multiplier so grading stays natural and gamut-clean
        tinted = [out[0] * lerp(1, warmthTint[0], 0.55), out[1] * lerp(1, warmthTint[1], 0.55), out[2] * lerp(1,
            warmthTint[2], 0.55)]
        out = tinted

    if not inSafeGamut(out):
        # Re-clamp in OKLCH space by reducing chroma smoothly until strictly within [0, SHOULDER_MAX_LINEAR]
        tL, tC, tH = take(oklabToOklch(linearToOklab([max(0, out[0]), max(0, out[1]), max(0, out[2])])), 3)
        lo = 0
        hi = min(tC, 0.24)
        lTarget = clamp(tL, 0.04, 0.90)
        for i in range(18):
            mid = 0.5 * (lo + hi)
            cand = oklabToLinear(oklchToOklab([lTarget, mid, tH]))
            if inSafeGamut(cand):
                lo = mid
            else:
                hi = mid
        out = oklabToLinear(oklchToOklab([lTarget, lo, tH]))
    return clampLinearShoulder(out, SHOULDER_MAX_LINEAR)

def gradeMoodByHue(moodOrName, opts=undefined):
    """Perceptually grades any built-in or extended mood in OKLCH space, returning
    a deep-frozen `MOODS`-compatible preset with unit directional vectors,
    `practical.decay === 2.0`, channels strictly in `[0, 1]`, and display-shoulder
    safety (`<= 243` sRGB) consumable directly by `composeLighting` & `glideLighting`.
    """
    if opts is undefined:
        opts = Obj()
    fnName = "gradeMoodByHue"
    base = resolveBaseMood(moodOrName)
    if opts is not None and opts is not undefined and not is_object(opts):
        raise RangeError(f"{fnName}: opts must be an object")
    o = opts or Obj()

    presetSpec = HUE_GRADE_PRESETS.neutral
    if get(o, "preset") is not undefined and get(o, "preset") is not None:
        if not isinstance(get(o, "preset"), str) or not has_own(HUE_GRADE_PRESETS, get(o, "preset")):
            raise RangeError(f"{fnName}: unknown preset \"{text(get(o, "preset"))}\". Valid: {join(keys(HUE_GRADE_PRESETS), ", ")}")
        presetSpec = HUE_GRADE_PRESETS[get(o, "preset")]

    hueShiftDeg = presetSpec.hueShiftDeg if get(o, "hueShiftDeg") is undefined else assertFiniteRange(get(o,
        "hueShiftDeg"), -180, 180, "hueShiftDeg", fnName)
    chromaScale = presetSpec.chromaScale if get(o, "chromaScale") is undefined else assertFiniteRange(get(o,
        "chromaScale"), 0, 3, "chromaScale", fnName)
    lightnessScale = presetSpec.lightnessScale if get(o, "lightnessScale") is undefined else assertFiniteRange(get(o,
        "lightnessScale"), 0.2, 2.5, "lightnessScale", fnName)
    contrast = presetSpec.contrast if get(o, "contrast") is undefined else assertFiniteRange(get(o, "contrast"), 0.2,
        2.5, "contrast", fnName)
    warmthKelvin = presetSpec.warmthKelvin if get(o, "warmthKelvin") is undefined else get(o, "warmthKelvin")

    warmthTint = None
    if warmthKelvin is not None and warmthKelvin is not undefined:
        warmthTint = kelvinToLinear(warmthKelvin)

    gOpts = Obj(hueShiftDeg=hueShiftDeg, chromaScale=chromaScale, lightnessScale=lightnessScale, warmthTint=warmthTint,
        contrast=contrast)
    intensityScale = clamp(lightnessScale, 0.35, 1.8)
    contrastKeyGain = clamp(1 + (contrast - 1) * 0.35, 0.65, 1.5)
    contrastFillGain = clamp(1 - (contrast - 1) * 0.25, 0.55, 1.45)

    labelSuffix = f" ({text(presetSpec.label)})" if get(o,
        "preset") else f" ({"+" if hueShiftDeg > 0 else ""}{text(hueShiftDeg)}deg)" if hueShiftDeg != 0 else ""

    return deepFreeze(Obj(label=f"{text(base.label)}{labelSuffix}", hemi=Obj(sky=gradeLinearColor(base.hemi.sky, gOpts),
        ground=gradeLinearColor(base.hemi.ground, gOpts), intensity=clamp(base.hemi.intensity * intensityScale
        * contrastFillGain, 0.05, 1.8)), key=Obj(color=gradeLinearColor(base.key.color, gOpts),
        intensity=clamp(base.key.intensity * intensityScale * contrastKeyGain, 0.1, 3.2),
        dir=normalizeDir(base.key.dir)), fill=Obj(color=gradeLinearColor(base.fill.color, gOpts),
        intensity=clamp(base.fill.intensity * intensityScale * contrastFillGain, 0.05, 1.6),
        dir=normalizeDir(base.fill.dir)), practical=Obj(color=gradeLinearColor(base.practical.color, gOpts),
        intensity=clamp(base.practical.intensity * intensityScale, 0.2, 12.0), distance=base.practical.distance,
        decay=2.0), air=Obj(beam=default(get(base.air, "beam"), 0.085), ribbon=default(get(base.air, "ribbon"), 0.22))))

# ── Deterministic Fixed-Slot Practical Mapper & Fixture Bridge ───────────────
_worldPosTmp = T.Vector3()
_worldTgtTmp = T.Vector3()

def worldPosOf(objOrVec, fallback):
    if not truthy(objOrVec):
        return slice_of(fallback)
    if get(objOrVec, "isObject3D"):
        objOrVec.updateWorldMatrix(True, False)
        objOrVec.getWorldPosition(_worldPosTmp)
        return [_worldPosTmp.x, _worldPosTmp.y, _worldPosTmp.z]
    if get(objOrVec, "isVector3"):
        return [objOrVec.x, objOrVec.y, objOrVec.z]
    return [objOrVec[0], objOrVec[1], objOrVec[2]]

def createPracticalFixtureLight(fixture, opts=undefined):
    """Bridges any motivated lighting fixture's live dimmer, Kelvin, and OKLCH hue
    state into a `{ id, priority, point, spot, beam }` descriptor consumable by
    `composeLighting(..., { motivated: [...] })` and `assignPracticalSlots`.
    """
    if opts is undefined:
        opts = Obj()
    fnName = "createPracticalFixtureLight"
    if not fixture or not is_object(fixture) or not get(fixture.userData, "practical"):
        raise RangeError(f"{fnName}: fixture must expose userData.practical")
    if opts is not None and opts is not undefined and not is_object(opts):
        raise RangeError(f"{fnName}: opts must be an object")
    o = opts or Obj()
    p = fixture.userData.practical

    id = text(o.id) if o.id is not undefined else text((p.id if truthy(p.id) else fixture.name) or "practical")
    priority = default(p.priority, 0) if o.priority is undefined else assertFiniteRange(o.priority, -1e6, 1e6,
        "priority", fnName)
    intensityScale = 1.0 if o.intensityScale is undefined else assertFiniteRange(o.intensityScale, 0, 10,
        "intensityScale", fnName)
    distance = p.distance if o.distance is undefined else assertFiniteRange(o.distance, 0.2, 40, "distance", fnName)

    pos = worldPosOf(p.anchor, [0, 2, 0])
    color = clampLinearShoulder(p.color, SHOULDER_MAX_LINEAR)
    effectiveIntensity = max(0, p.intensity * intensityScale)

    point = Obj(pos=pos, color=color[:], intensity=effectiveIntensity, distance=distance, decay=2.0)

    spot = None
    beam = None
    wantSpot = bool(o.includeSpot) if o.includeSpot is not undefined else bool(p.hasSpot)
    if wantSpot and truthy(p.target):
        p.target.updateWorldMatrix(True, False)
        p.target.getWorldPosition(_worldTgtTmp)
        tgt = [_worldTgtTmp.x, _worldTgtTmp.y, _worldTgtTmp.z]
        angle = default(p.angle, 0.56) if o.angle is undefined else assertFiniteRange(o.angle, 0.08, 1.4, "angle",
            fnName)
        penumbra = default(p.penumbra, 0.72) if o.penumbra is undefined else assertFiniteRange(o.penumbra, 0, 1,
            "penumbra", fnName)
        spotDist = max(distance, math.hypot(tgt[0] - pos[0], tgt[1] - pos[1], tgt[2] - pos[2]) * 1.25)

        spot = Obj(pos=slice_of(pos), target=tgt, color=color[:], intensity=effectiveIntensity * default(p.spotGain,
            1.45), distance=spotDist, angle=angle, penumbra=penumbra, decay=2.0)

        wantBeam = bool(o.includeBeam) if o.includeBeam is not undefined else bool(p.beam)
        if wantBeam:
            beam = Obj({"from": slice_of(pos), "to": tgt[:], "radius": default(get(p.beam, "radius"), 0.65),
                "topRadius": default(get(p.beam, "topRadius"), 0.14), "alpha": default(get(p.beam, "alpha"),
                0.75) * clamp(p.dimmer, 0, 1.5) if effectiveIntensity > 1e-5 else 0, "color": color[:]})

    return Obj(id=id, priority=priority, point=point, spot=spot, beam=beam)

def stableLexCompare(a, b):
    return -1 if a < b else 1 if a > b else 0

def assignPracticalSlots(practicals, opts=undefined):
    """Deterministic fixed-slot mapper onto NEngine's 13-slot rig (`maxPoints <= 8`,
    `maxSpots <= 2`). Orders candidates strictly by static `priority` descending,
    then stable string `id` ascending — NEVER camera distance — preventing
    sharded-capture flicker across camera pans.
    """
    maxPoints, maxSpots = fields(opts, maxPoints=undefined, maxSpots=undefined)
    if maxPoints is undefined:
        maxPoints = _lighting_rig.LIGHT_SLOTS.point
    if maxSpots is undefined:
        maxSpots = _lighting_rig.LIGHT_SLOTS.spot
    fnName = "assignPracticalSlots"
    if not isinstance(practicals, list):
        raise RangeError(f"{fnName}: practicals must be an array")
    capPoints = assertIntegerRange(maxPoints, 0, _lighting_rig.LIGHT_SLOTS.point, "maxPoints", fnName)
    capSpots = assertIntegerRange(maxSpots, 0, _lighting_rig.LIGHT_SLOTS.spot, "maxSpots", fnName)

    def fn(entry, idx):
        if not entry or not is_object(entry):
            raise RangeError(f"{fnName}: practicals[{text(idx)}] must be an object")
        desc = createPracticalFixtureLight(entry) if get(entry.userData, "practical") else entry
        id = text(f"practical.{text(idx)}" if nil(got := entry.name if nil(desc.id) else desc.id) else got)
        priority = 0 if desc.priority is undefined else assertFiniteRange(desc.priority, -1e6, 1e6,
            f"practicals[{text(idx)}].priority", fnName)

        point = default(desc.point, None)
        spot = default(desc.spot, None)
        beam = default(desc.beam, None)
        if not point and not spot and (truthy(desc.pos) or desc.anchor):
            if desc.kind == "spot" or truthy(desc.target):
                spot = desc
            else:
                point = desc
        return Obj(id=id, priority=priority, point=point, spot=spot, beam=beam)
    normalized = map_with(practicals, fn)

    # Pure static deterministic sort: priority descending, then UTF-16 lexicographic id ascending.
    sort(normalized, lambda a, b: got if truthy(got := b.priority - a.priority) else stableLexCompare(a.id, b.id))

    points = []
    spots = []
    beams = []
    assignedIds = []
    droppedIds = []

    for i in range(len(normalized)):
        item = normalized[i]
        admitted = False
        if truthy(item.point) and len(points) < capPoints:
            points.append(item.point)
            admitted = True
        if item.spot and len(spots) < capSpots:
            spots.append(item.spot)
            admitted = True
            if item.beam and len(beams) < _lighting_rig.FX_SLOTS.beams:
                beams.append(item.beam)
        elif not item.spot and item.beam and admitted and len(beams) < _lighting_rig.FX_SLOTS.beams:
            beams.append(item.beam)

        if admitted:
            assignedIds.append(item.id)
        else:
            droppedIds.append(item.id)

    return Obj(points=points, spots=spots, beams=beams, assignedIds=assignedIds, droppedIds=droppedIds)

# ── Shared Live Fixture Practical State Controller ───────────────────────────
def createFixtureController(opts):
    id, kind, priority, kelvin, dimmer, baseIntensity, distance, anchor, target, hasSpot, spotGain, angle, penumbra, beam, bulbMat, diffuserMat, bulbEmissiveGain, diffuserEmissiveGain = fields(opts,
        id=undefined, kind=undefined, priority=undefined, kelvin=undefined, dimmer=undefined, baseIntensity=undefined,
        distance=undefined, anchor=undefined, target=None, hasSpot=False, spotGain=1.45, angle=0.56, penumbra=0.72,
        beam=None, bulbMat=undefined, diffuserMat=None, bulbEmissiveGain=0.85, diffuserEmissiveGain=0.36)
    stateKelvin = kelvin
    stateDimmer = dimmer
    stateHueOpts = None

    practical = Obj(id=id, kind=kind, priority=priority, dimmer=stateDimmer, kelvin=stateKelvin,
        baseIntensity=baseIntensity, intensity=baseIntensity * stateDimmer, distance=distance, decay=2.0,
        color=clampLinearShoulder(kelvinToLinear(stateKelvin), SHOULDER_MAX_LINEAR), anchor=anchor, target=target,
        hasSpot=hasSpot, spotGain=spotGain, angle=angle, penumbra=penumbra, beam=beam)

    def recomputeColor():
        baseRgb = kelvinToLinear(stateKelvin)
        if stateHueOpts:
            baseL, baseC, baseH = take(oklabToOklch(linearToOklab(baseRgb)), 3)
            shift = 180 if stateHueOpts.hueShiftDeg == -180 else stateHueOpts.hueShiftDeg
            h = rem(rem(baseH + shift, 360) + 360, 360)
            L = clamp(baseL + stateHueOpts.lightnessShift, 0.12, 0.94)
            C = clamp(max(baseC, 0.04) * stateHueOpts.chromaScale, 0, 0.20)
            cand = oklabToLinear(oklchToOklab([L, C, h]))
            def inGamut(v):
                return v[0] >= 0 and v[0] <= SHOULDER_MAX_LINEAR and v[1] >= 0 and v[1] <= SHOULDER_MAX_LINEAR and v[2] >= 0 and v[2] <= SHOULDER_MAX_LINEAR
            if not inGamut(cand):
                lo = 0
                hi = C
                for i in range(18):
                    mid = 0.5 * (lo + hi)
                    test = oklabToLinear(oklchToOklab([L, mid, h]))
                    if inGamut(test):
                        lo = mid
                    else:
                        hi = mid
                cand = oklabToLinear(oklchToOklab([L, lo, h]))
            baseRgb = cand
        safeRgb = clampLinearShoulder(baseRgb, SHOULDER_MAX_LINEAR)
        practical.color = safeRgb
        practical.kelvin = stateKelvin
        practical.dimmer = stateDimmer
        practical.intensity = baseIntensity * stateDimmer

        hex = linearToHex(safeRgb)
        if bulbMat:
            bulbMat.color.set(hex)
            bulbMat.emissive.set(hex)
            bulbMat.emissiveIntensity = bulbEmissiveGain * stateDimmer
        if diffuserMat:
            diffuserMat.emissive.set(hex)
            diffuserMat.emissiveIntensity = diffuserEmissiveGain * stateDimmer
        return practical

    def setDimmer(u, *_):
        nonlocal stateDimmer
        assertFiniteRange(u, 0, 2, "dimmer", "setDimmer")
        stateDimmer = u
        return recomputeColor()

    def setKelvin(k=undefined, *_):
        nonlocal stateKelvin, stateHueOpts
        kelvinToLinear(k)  # validates [1000, 25000] finite -> RangeError
        stateKelvin = k
        stateHueOpts = None
        return recomputeColor()

    def setHueLevel(hueOpts=undefined, *_):
        nonlocal stateHueOpts, stateKelvin
        if hueOpts is undefined:
            hueOpts = Obj()
        if not hueOpts or not is_object(hueOpts):
            raise RangeError("setHueLevel: opts must be an object")
        presetSpec = HUE_GRADE_PRESETS.neutral
        if get(hueOpts, "preset") is not undefined and get(hueOpts, "preset") is not None:
            if not isinstance(get(hueOpts, "preset"), str) or not has_own(HUE_GRADE_PRESETS, get(hueOpts, "preset")):
                raise RangeError(f"setHueLevel: unknown preset \"{text(get(hueOpts, "preset"))}\"")
            presetSpec = HUE_GRADE_PRESETS[get(hueOpts, "preset")]
        hueShiftDeg = presetSpec.hueShiftDeg if get(hueOpts,
            "hueShiftDeg") is undefined else assertFiniteRange(get(hueOpts, "hueShiftDeg"), -180, 180, "hueShiftDeg",
            "setHueLevel")
        chromaScale = presetSpec.chromaScale if get(hueOpts,
            "chromaScale") is undefined else assertFiniteRange(get(hueOpts, "chromaScale"), 0, 3, "chromaScale",
            "setHueLevel")
        lightnessShift = 0 if get(hueOpts, "lightnessShift") is undefined else assertFiniteRange(get(hueOpts,
            "lightnessShift"), -0.5, 0.5, "lightnessShift", "setHueLevel")
        if get(hueOpts, "kelvin") is not undefined and get(hueOpts, "kelvin") is not None:
            kelvinToLinear(get(hueOpts, "kelvin"))
            stateKelvin = get(hueOpts, "kelvin")
        elif presetSpec.warmthKelvin:
            stateKelvin = presetSpec.warmthKelvin
        stateHueOpts = Obj(hueShiftDeg=hueShiftDeg, chromaScale=chromaScale, lightnessShift=lightnessShift)
        return recomputeColor()

    recomputeColor()

    # Live emitter descriptor over the same controller; flux and beam are per fixture type.
    power = True
    held = dimmer

    def declareEmitter(object_, spec, *_):
        def kelvin(*_):
            return stateKelvin
        def color(*_):
            return practical.color if stateHueOpts else None
        def on(*_):
            return power
        def set_on(v=undefined, *_):
            nonlocal held, power
            if bool(v) == power:
                return
            if not v:
                held = stateDimmer
            power = bool(v)
            setDimmer(held if power else 0)
        def level(*_):
            return stateDimmer if power else held
        def set_level(v=undefined, *_):
            nonlocal held
            if power:
                setDimmer(v)
            else:
                held = v
        def color_2(*_):
            return practical.color
        def drive(flick, level=undefined, glow=undefined, *_):
            if glow and bulbMat:
                paintGlow(bulbMat, glow, level, 0.25)
            if glow and diffuserMat:
                paintGlow(diffuserMat, glow, 0.55 * level)
        return tagEmitter(object_, with_getters(merge(Obj(id=id, source="tungsten", anchor=anchor, priority=priority,
            kelvin=undefined, color=undefined, state=with_accessors(Obj(on=undefined, level=undefined), on=on,
            set_on=set_on, level=level, set_level=set_level), look=with_getters(Obj(color=undefined,
            intensity=baseIntensity, distance=distance, decay=2.0), color=color_2), drive=drive), spec), kelvin=kelvin,
            color=color))

    return Obj(practical=practical, setDimmer=setDimmer, setKelvin=setKelvin, setHueLevel=setHueLevel,
        declareEmitter=declareEmitter)

def makeBulbMaterial(name):
    mat = T.MeshStandardMaterial(Obj(color="#EAD2A6", emissive="#EAD2A6", emissiveIntensity=0.85, roughness=0.32,
        metalness=0))
    mat.name = f"{text(name)}.bulb"
    return mat

def makeFrostedGlassMaterial(name):
    mat = T.MeshStandardMaterial(Obj(color="#DFDBD2", emissive="#EAD2A6", emissiveIntensity=0.34, roughness=0.48,
        metalness=0.02))
    mat.name = f"{text(name)}.frostedGlass"
    return mat

# ── 1. Pendant Lamp ──────────────────────────────────────────────────────────
PENDANT_STYLES = freeze_data(["brass_dome", "industrial", "atelier_bell"])

def createPendantLamp(K=undefined, parent=undefined, opts=undefined, *_):
    """Ceiling-mounted pendant lamp (`style: 'brass_dome' | 'industrial' | 'atelier_bell'`)
    with rolled single-piece anti-flicker shade rim, drop rod, canopy, and warm bulb.
    Creates ZERO `THREE.Light` instances; exposes `userData.practical`, `setDimmer`,
    `setKelvin`, and `setHueLevel`.
    """
    if opts is undefined:
        opts = Obj()
    fnName = "createPendantLamp"
    assertPlacementOpts(opts, fnName)
    style = assertEnum(default(opts.style, "brass_dome"), PENDANT_STYLES, "style", fnName)
    drop = 0.75 if opts.drop is undefined else assertFiniteRange(opts.drop, 0.15, 4.0, "drop", fnName)
    radius = 0.18 if opts.radius is undefined else assertFiniteRange(opts.radius, 0.07, 0.55, "radius", fnName)
    kelvin = 2700 if opts.kelvin is undefined else assertFiniteRange(opts.kelvin, KELVIN_MIN, KELVIN_MAX, "kelvin",
        fnName)
    dimmer = 1.0 if opts.dimmer is undefined else assertFiniteRange(opts.dimmer, 0, 2, "dimmer", fnName)
    priority = 10 if opts.priority is undefined else assertFiniteRange(opts.priority, -1e6, 1e6, "priority", fnName)

    name = uid("PendantLamp", opts.name)
    g = seat(K.anchor(parent, name), opts)

    hardwareMat = K.m.castIron if style == "industrial" else K.m.bronzeDark if style == "atelier_bell" else K.m.brass
    def fn():
        s = K.m.slate.clone()
        s.color.set("#3A434A")
        s.roughness = 0.44
        s.metalness = 0.36
        s.name = f"{text(name)}.enamelShade"
        return s
    shadeMat = fn() if style == "industrial" else hardwareMat
    bulbMat = makeBulbMaterial(name)

    # Ceiling canopy seated at y = 0 descending slightly
    K.lathe(g, hardwareMat, [[0, 0], [0.062, 0], [0.064, -0.012], [0.048, -0.028], [0.016, -0.036], [0, -0.036]], 0, 0,
        0, 24).name = f"{text(name)}.canopy"

    shadeTopY = -drop
    shadeH = radius * 1.25 if style == "atelier_bell" else radius * 0.92 if style == "industrial" else radius * 0.86
    rodBottomY = shadeTopY + 0.02
    rodLen = max(0.06, abs(rodBottomY) - 0.025)
    K.cyl(g, hardwareMat, 0, -0.025 - rodLen * 0.5, 0, 0.0065, rodLen, 12).name = f"{text(name)}.dropRod"

    # Socket vent collar above shade crown
    K.lathe(g, hardwareMat, [[0, shadeTopY + 0.055], [0.024, shadeTopY + 0.055], [0.028, shadeTopY + 0.030], [0.036,
        shadeTopY + 0.008], [0, shadeTopY + 0.008]], 0, 0, 0, 20).name = f"{text(name)}.collar"

    # Rolled single-piece closed-manifold shade wall (thickness >= 6mm + rounded bottom bead for zero flicker)
    wallT = max(0.007, radius * 0.04)
    rimY = shadeTopY - shadeH
    outerProfile = undefined
    innerProfile = undefined

    if style == "industrial":
        outerProfile = [[0, shadeTopY + 0.012], [radius * 0.24, shadeTopY + 0.010], [radius * 0.42,
            shadeTopY - shadeH * 0.26], [radius * 0.88, rimY + 0.026], [radius * 1.02, rimY + 0.008], [radius * 1.03,
            rimY], [radius * 0.99, rimY - 0.006]]
        innerProfile = [[radius * 0.95, rimY - 0.004], [radius * 0.92, rimY + 0.010], [radius * 0.82 - wallT,
            rimY + 0.028], [radius * 0.36, shadeTopY - shadeH * 0.28], [radius * 0.19, shadeTopY - 0.006], [0,
            shadeTopY - 0.006]]
    elif style == "atelier_bell":
        outerProfile = [[0, shadeTopY + 0.012], [radius * 0.26, shadeTopY + 0.008], [radius * 0.48,
            shadeTopY - shadeH * 0.22], [radius * 0.62, shadeTopY - shadeH * 0.58], [radius * 0.94, rimY + 0.024],
            [radius * 1.02, rimY + 0.006], [radius * 0.99, rimY - 0.006]]
        innerProfile = [[radius * 0.94, rimY - 0.004], [radius * 0.88, rimY + 0.022], [radius * 0.56,
            shadeTopY - shadeH * 0.58], [radius * 0.42, shadeTopY - shadeH * 0.24], [radius * 0.20, shadeTopY - 0.008],
            [0, shadeTopY - 0.008]]
    else:
        # brass_dome: hemispherical spun dome with rolled rim bead
        outerProfile = [[0, shadeTopY + 0.012], [radius * 0.38, shadeTopY + 0.004], [radius * 0.72,
            shadeTopY - shadeH * 0.22], [radius * 0.94, shadeTopY - shadeH * 0.58], [radius * 1.01, rimY + 0.014],
            [radius * 1.02, rimY + 0.002], [radius * 0.99, rimY - 0.006]]
        innerProfile = [[radius * 0.95, rimY - 0.004], [radius * 0.95, rimY + 0.012], [radius * 0.88,
            shadeTopY - shadeH * 0.58], [radius * 0.66, shadeTopY - shadeH * 0.24], [radius * 0.32, shadeTopY - 0.010],
            [0, shadeTopY - 0.010]]

    K.turnHollow(g, shadeMat, outerProfile, innerProfile, 0, 0, 0, 28).name = f"{text(name)}.shade"

    # Warm bulb nestled cleanly inside the dome
    bulbR = clamp(radius * 0.22, 0.024, 0.055)
    bulbY = shadeTopY - shadeH * 0.48
    K.egg(g, bulbMat, 0, bulbY, 0, bulbR, bulbR * 1.24, bulbR, 14).name = f"{text(name)}.bulb"

    canopy = K.anchor(g, f"{text(name)}.canopyAnchor", 0, 0, 0)
    lightAnchor = K.anchor(g, f"{text(name)}.light", 0, rimY - 0.02, 0)
    targetAnchor = K.anchor(g, f"{text(name)}.target", 0, rimY - 2.1, 0)

    ctrl = createFixtureController(Obj(id=name, kind="pendant_lamp", priority=priority, kelvin=kelvin, dimmer=dimmer,
        baseIntensity=5.4, distance=4.5, anchor=lightAnchor, target=targetAnchor, hasSpot=True, spotGain=1.55,
        angle=0.62, penumbra=0.78, beam=Obj(radius=radius * 3.4, topRadius=radius * 0.85, alpha=0.72), bulbMat=bulbMat))

    g.userData.practical = ctrl.practical
    # A dome pendant throws most of its light down in a wide cone.
    ctrl.declareEmitter(g, Obj(lumens=800, axis=[0, -1, 0], beam=Obj(angle=0.95, penumbra=0.6)))
    tagProp(g, Obj(id=name, mounted=True, key=bool(opts.key)))

    return expose(g, Obj(setDimmer=ctrl.setDimmer, setKelvin=ctrl.setKelvin, setHueLevel=ctrl.setHueLevel),
        Obj(canopy=canopy, light=lightAnchor, target=targetAnchor), Obj(style=style, drop=drop, radius=radius,
        kelvin=kelvin, dimmer=dimmer, priority=priority))

# ── 2. Wall Sconce ───────────────────────────────────────────────────────────
def createWallSconce(K=undefined, parent=undefined, opts=undefined, *_):
    """Wall-mounted brass sconce with turned wall backplate, curved gooseneck arm,
    frosted glass shade, and warm bulb (`mounted: true`, ZERO `THREE.Light`).
    """
    if opts is undefined:
        opts = Obj()
    fnName = "createWallSconce"
    assertPlacementOpts(opts, fnName)
    scale = 1.0 if opts.scale is undefined else assertFiniteRange(opts.scale, 0.5, 2.0, "scale", fnName)
    kelvin = 2600 if opts.kelvin is undefined else assertFiniteRange(opts.kelvin, KELVIN_MIN, KELVIN_MAX, "kelvin",
        fnName)
    dimmer = 1.0 if opts.dimmer is undefined else assertFiniteRange(opts.dimmer, 0, 2, "dimmer", fnName)
    priority = 8 if opts.priority is undefined else assertFiniteRange(opts.priority, -1e6, 1e6, "priority", fnName)

    name = uid("WallSconce", opts.name)
    g = seat(K.anchor(parent, name), opts)

    brassMat = K.m.brass
    glassMat = makeFrostedGlassMaterial(name)
    bulbMat = makeBulbMaterial(name)

    # Turned circular brass wall backplate lying against wall plane z = 0, projecting +Z
    plate = K.lathe(g, brassMat, [[0, 0], [0.056 * scale, 0], [0.058 * scale, 0.008 * scale], [0.048 * scale,
        0.018 * scale], [0.022 * scale, 0.024 * scale], [0, 0.024 * scale]], 0, 0, 0, 24)
    plate.rotation.x = pi / 2
    plate.name = f"{text(name)}.backplate"

    # Curved brass gooseneck arm projecting from backplate out to socket cup
    armPts = [[0, 0, 0.016 * scale], [0, -0.026 * scale, 0.088 * scale], [0, 0.008 * scale, 0.155 * scale], [0,
        0.058 * scale, 0.168 * scale]]
    K.pipe(g, brassMat, armPts, 0.0085 * scale, 10, False, 18).name = f"{text(name)}.arm"

    # Brass socket cup at arm tip
    cupY = 0.056 * scale
    cupZ = 0.168 * scale
    K.lathe(g, brassMat, [[0, cupY - 0.006 * scale], [0.016 * scale, cupY - 0.004 * scale], [0.028 * scale,
        cupY + 0.012 * scale], [0.032 * scale, cupY + 0.032 * scale], [0, cupY + 0.032 * scale]], 0, 0, cupZ,
        20).name = f"{text(name)}.socket"

    # Thick-walled frosted glass tulip diffuser (closed manifold rolled lip)
    shadeBaseY = cupY + 0.028 * scale
    shadeTopY = shadeBaseY + 0.135 * scale
    K.turnHollow(g, glassMat, [[0, shadeBaseY], [0.030 * scale, shadeBaseY], [0.044 * scale,
        shadeBaseY + 0.032 * scale], [0.052 * scale, shadeBaseY + 0.095 * scale], [0.056 * scale,
        shadeTopY - 0.006 * scale], [0.053 * scale, shadeTopY]], [[0.048 * scale, shadeTopY], [0.044 * scale,
        shadeBaseY + 0.095 * scale], [0.036 * scale, shadeBaseY + 0.034 * scale], [0.023 * scale,
        shadeBaseY + 0.008 * scale], [0, shadeBaseY + 0.008 * scale]], 0, 0, cupZ, 24).name = f"{text(name)}.shade"

    # Glowing bulb nested inside frosted glass
    bulbY = shadeBaseY + 0.062 * scale
    K.egg(g, bulbMat, 0, bulbY, cupZ, 0.020 * scale, 0.030 * scale, 0.020 * scale, 12).name = f"{text(name)}.bulb"

    mountAnchor = K.anchor(g, f"{text(name)}.mount", 0, 0, 0)
    lightAnchor = K.anchor(g, f"{text(name)}.light", 0, bulbY + 0.04 * scale, cupZ + 0.02 * scale)

    ctrl = createFixtureController(Obj(id=name, kind="wall_sconce", priority=priority, kelvin=kelvin, dimmer=dimmer,
        baseIntensity=3.8, distance=3.6, anchor=lightAnchor, hasSpot=False, bulbMat=bulbMat, diffuserMat=glassMat))

    g.userData.practical = ctrl.practical
    ctrl.declareEmitter(g, Obj(lumens=400))
    tagProp(g, Obj(id=name, mounted=True, key=bool(opts.key)))

    return expose(g, Obj(setDimmer=ctrl.setDimmer, setKelvin=ctrl.setKelvin, setHueLevel=ctrl.setHueLevel),
        Obj(mount=mountAnchor, light=lightAnchor), Obj(scale=scale, kelvin=kelvin, dimmer=dimmer, priority=priority))

# ── 3. Festoon String Lights (True Cosh Catenary) ────────────────────────────
def solveCatenaryParameter(horizontalSpan, sag):
    """Solves `(cosh(x) - 1) / x = target` for `x > 0` to machine precision (`< 1e-13`),
    yielding exact catenary parameter `a = L / (2 * x)` for horizontal span `L` and
    vertical midpoint sag `sag`.
    """
    target = div(2 * sag, horizontalSpan)
    lo = 1e-9
    hi = 1.0
    def f(x=undefined, *_):
        return div(math.cosh(x) - 1, x)
    while f(hi) < target and hi < 40:
        hi *= 2
    for i in range(64):
        mid = 0.5 * (lo + hi)
        if f(mid) < target:
            lo = mid
        else:
            hi = mid
    x = 0.5 * (lo + hi)
    return div(horizontalSpan, 2 * x)

def createCableTubeGeo(K, pts, radius=0.0045, radialSegs=7):
    """Builds a closed-manifold smooth tube along an arbitrary array of 3D points
    (exact sampled catenary polyline with pole caps, avoiding spline overshoot).
    """
    rings = len(pts)
    vertCount = rings * radialSegs + 2
    positions = Float32Array(vertCount * 3)
    uvs = Float32Array(vertCount * 2)

    tanPrev = T.Vector3()
    tanCurr = T.Vector3()
    norm = T.Vector3()
    binorm = T.Vector3()
    qRot = T.Quaternion()
    vTmp = T.Vector3()

    for i in range(rings):
        pPrev = at(pts, max(0, i - 1))
        pNext = at(pts, min(rings - 1, i + 1))
        tanCurr.set(pNext[0] - pPrev[0], pNext[1] - pPrev[1], pNext[2] - pPrev[2]).normalize()

        if i == 0:
            if abs(tanCurr.y) < 0.9:
                vTmp.set(0, 1, 0)
            else:
                vTmp.set(1, 0, 0)
            norm.copy(vTmp).addScaledVector(tanCurr, -vTmp.dot(tanCurr)).normalize()
            binorm.crossVectors(tanCurr, norm).normalize()
        else:
            dot = clamp(tanPrev.dot(tanCurr), -1, 1)
            if dot < -0.999:
                if abs(tanCurr.y) < 0.9:
                    vTmp.set(0, 1, 0)
                else:
                    vTmp.set(1, 0, 0)
                norm.copy(vTmp).addScaledVector(tanCurr, -vTmp.dot(tanCurr)).normalize()
            else:
                qRot.setFromUnitVectors(tanPrev, tanCurr)
                norm.applyQuaternion(qRot)
                norm.addScaledVector(tanCurr, -norm.dot(tanCurr)).normalize()
            binorm.crossVectors(tanCurr, norm).normalize()
        tanPrev.copy(tanCurr)

        p = pts[i]
        u = div(i, max(1, rings - 1))
        for j in irange(radialSegs):
            a = div(j, radialSegs) * tau
            ca = cos(a)
            sa = sin(a)
            vi = i * radialSegs + j
            positions[vi * 3] = p[0] + (norm.x * ca + binorm.x * sa) * radius
            positions[vi * 3 + 1] = p[1] + (norm.y * ca + binorm.y * sa) * radius
            positions[vi * 3 + 2] = p[2] + (norm.z * ca + binorm.z * sa) * radius
            uvs[vi * 2] = div(j, radialSegs)
            uvs[vi * 2 + 1] = u

    startCenter = rings * radialSegs
    endCenter = startCenter + 1
    positions[startCenter * 3] = pts[0][0]
    positions[startCenter * 3 + 1] = pts[0][1]
    positions[startCenter * 3 + 2] = pts[0][2]
    uvs[startCenter * 2] = 0.5
    uvs[startCenter * 2 + 1] = 0

    pEnd = at(pts, rings - 1)
    positions[endCenter * 3] = pEnd[0]
    positions[endCenter * 3 + 1] = pEnd[1]
    positions[endCenter * 3 + 2] = pEnd[2]
    uvs[endCenter * 2] = 0.5
    uvs[endCenter * 2 + 1] = 1

    indices = []
    for i in range(rings - 1):
        r0 = i * radialSegs
        r1 = (i + 1) * radialSegs
        for j in irange(radialSegs):
            jn = rem(j + 1, radialSegs)
            indices.extend([r0 + j, r0 + jn, r1 + jn, r0 + j, r1 + jn, r1 + j])
    for j in irange(radialSegs):
        jn = rem(j + 1, radialSegs)
        indices.extend([startCenter, jn, j])
    lastRing = (rings - 1) * radialSegs
    for j in irange(radialSegs):
        jn = rem(j + 1, radialSegs)
        indices.extend([endCenter, lastRing + j, lastRing + jn])

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(positions, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)
    K.ensureOutward(geo)
    geo.computeVertexNormals()
    return geo

def createFestoonStringLights(K=undefined, parent=undefined, opts=undefined, *_):
    """True `cosh` catenary festoon string lights from `from` to `to` with exact
    vertical midpoint `sag`, `count >= 2` watertight hanging bulbs, stateless
    `setWind(t)` catenary sway, and at most ONE aggregate practical point anchor
    (`mounted: true`, ZERO `THREE.Light`).
    """
    if opts is undefined:
        opts = Obj()
    fnName = "createFestoonStringLights"
    assertPlacementOpts(opts, fnName)
    from_ = assertVec3(default(opts["from"], [-1.5, 2.4, 0]), "from", fnName)
    to = assertVec3(default(opts.to, [1.5, 2.4, 0]), "to", fnName)
    sag = 0.35 if opts.sag is undefined else assertFiniteRange(opts.sag, 0.01, 3.0, "sag", fnName)
    count = 7 if opts.count is undefined else assertIntegerRange(opts.count, 2, 40, "count", fnName)
    kelvin = 2300 if opts.kelvin is undefined else assertFiniteRange(opts.kelvin, KELVIN_MIN, KELVIN_MAX, "kelvin",
        fnName)
    dimmer = 1.0 if opts.dimmer is undefined else assertFiniteRange(opts.dimmer, 0, 2, "dimmer", fnName)
    priority = 6 if opts.priority is undefined else assertFiniteRange(opts.priority, -1e6, 1e6, "priority", fnName)
    seed = 1 if opts.seed is undefined else assertFiniteRange(opts.seed, -1e9, 1e9, "seed", fnName)

    dx = to[0] - from_[0]
    dy = to[1] - from_[1]
    dz = to[2] - from_[2]
    horizSpan = math.hypot(dx, dz)
    if horizSpan < 0.1:
        raise RangeError(f"{fnName}: horizontal span between from and to must be >= 0.1 m (got {fixed(horizSpan, 4)})")

    catenaryA = solveCatenaryParameter(horizSpan, sag)
    halfSpan = horizSpan * 0.5
    coshEnd = math.cosh(div(halfSpan, catenaryA))

    def evalCatenaryPoint(u, *_):
        s = (u - 0.5) * horizSpan
        dropY = catenaryA * (coshEnd - math.cosh(div(s, catenaryA)))
        return [lerp(from_[0], to[0], u), lerp(from_[1], to[1], u) - dropY, lerp(from_[2], to[2], u)]

    name = uid("FestoonStringLights", opts.name)
    g = seat(K.anchor(parent, name), opts)
    cableMat = K.m.castIron
    socketMat = K.m.bronzeDark
    bulbMat = makeBulbMaterial(name)

    # Static wall/post anchor rosettes at exact endpoints `from` and `to`
    K.egg(g, socketMat, from_[0], from_[1], from_[2], 0.016, 0.016, 0.016, 10).name = f"{text(name)}.anchorFrom"
    K.egg(g, socketMat, to[0], to[1], to[2], 0.016, 0.016, 0.016, 10).name = f"{text(name)}.anchorTo"

    # Dynamic pendulum pivot centered at `from`, rotating around the chord axis `from -> to`
    # so endpoints stay pinned at 0.000 mm drift while the hanging catenary sways smoothly.
    swayPivot = K.dynamic(g, f"{text(name)}.swayPivot", from_[0], from_[1], from_[2])

    samples = max(24, count * 4)
    localCablePts = []
    for i in irange(0, samples, last=True):
        p = evalCatenaryPoint(i / samples)
        localCablePts.append([p[0] - from_[0], p[1] - from_[1], p[2] - from_[2]])
    cableGeo = createCableTubeGeo(K, localCablePts, 0.0042, 7)
    cableMesh = K.solid(K.mesh(swayPivot, cableGeo, cableMat))
    cableMesh.userData.nxNoBake = True
    cableMesh.name = f"{text(name)}.cable"

    bulbAnchors = []
    bulbPivots = []
    for i in irange(count):
        u = lerp(0.25, 0.75, i) if count == 2 else lerp(0.08, 0.92, div(i, count - 1))
        p = evalCatenaryPoint(u)
        lx = p[0] - from_[0]
        ly = p[1] - from_[1]
        lz = p[2] - from_[2]

        bPivot = K.dynamic(swayPivot, f"{text(name)}.bulbPivot.{i}", lx, ly, lz)
        # Drop wire + brass socket cap + closed-manifold Edison globe bulb
        cord = K.cylOn(bPivot, cableMat, 0, -0.048, 0, 0.0024, 0.048, 6)
        cord.userData.nxNoBake = True
        cord.name = f"{text(name)}.dropCord.{i}"

        cap = K.cylOn(bPivot, socketMat, 0, -0.068, 0, 0.011, 0.022, 10, 0.009)
        cap.userData.nxNoBake = True
        cap.name = f"{text(name)}.socket.{i}"

        bulb = K.egg(bPivot, bulbMat, 0, -0.095, 0, 0.021, 0.029, 0.021, 12)
        bulb.userData.nxNoBake = True
        bulb.name = f"{text(name)}.bulb.{i}"

        bulbPivots.append(Obj(node=bPivot, phase=seed * 3.1 + i * 1.17))
        bulbAnchors.append(K.anchor(bPivot, f"{text(name)}.bulbAnchor.{i}", 0, -0.095, 0))

    fromAnchor = K.anchor(g, f"{text(name)}.from", from_[0], from_[1], from_[2])
    toAnchor = K.anchor(g, f"{text(name)}.to", to[0], to[1], to[2])
    midPt = evalCatenaryPoint(0.5)
    midAnchor = K.anchor(swayPivot, f"{text(name)}.midpoint", midPt[0] - from_[0], midPt[1] - from_[1],
        midPt[2] - from_[2])
    # Single aggregate practical point anchor at the catenary nadir
    lightAnchor = K.anchor(swayPivot, f"{text(name)}.light", midPt[0] - from_[0], midPt[1] - from_[1] - 0.095,
        midPt[2] - from_[2])

    chordAxis = T.Vector3(dx, dy, dz).normalize()
    swayQuat = T.Quaternion()
    lateralAxis = T.Vector3(div(-dz, horizSpan), 0, div(dx, horizSpan)).normalize()

    def setWind(t=undefined, strength=undefined, *_):
        if t is undefined:
            t = 0
        if strength is undefined:
            strength = 1
        if not is_number(t) or not is_finite(t):
            raise RangeError(f"setWind: t must be finite (got {text(t)})")
        if not is_number(strength) or not is_finite(strength) or strength < 0:
            raise RangeError(f"setWind: strength must be a non-negative finite number (got {text(strength)})")
        # Zero sway at t = 0 so rest catenary midpoint is exact; golden dual-harmonic sway for t != 0.
        amp = 0.075 * clamp(strength, 0, 3)
        theta = amp * (0.65 * sin(1.32 * t) + 0.35 * sin(2.14 * t))
        swayQuat.setFromAxisAngle(chordAxis, theta)
        swayPivot.quaternion.copy(swayQuat)

        flutterAmp = 0.045 * clamp(strength, 0, 3) * clamp(abs(t) / 0.25, 0, 1)
        for i in range(len(bulbPivots)):
            bp = bulbPivots[i]
            flutter = flutterAmp * sin(2.45 * t + bp.phase)
            bp.node.rotation.set(flutter * lateralAxis.z, 0, -flutter * lateralAxis.x)

    setWind(0, 1)

    ctrl = createFixtureController(Obj(id=name, kind="festoon_string_lights", priority=priority, kelvin=kelvin,
        dimmer=dimmer, baseIntensity=clamp(2.6 + count * 0.28, 3.0, 6.2), distance=clamp(horizSpan * 1.35 + 2.0, 3.5,
        9.0), anchor=lightAnchor, hasSpot=False, bulbMat=bulbMat, bulbEmissiveGain=0.9))

    g.userData.practical = ctrl.practical
    ctrl.declareEmitter(g, Obj(lumens=90 * count, count=count))
    tagProp(g, Obj(id=name, mounted=True, key=bool(opts.key)))

    return expose(g, Obj(setDimmer=ctrl.setDimmer, setKelvin=ctrl.setKelvin, setHueLevel=ctrl.setHueLevel,
        setWind=setWind, setTime=setWind, evalCatenaryPoint=evalCatenaryPoint), Obj({"from": fromAnchor, "to": toAnchor,
        "midpoint": midAnchor, "light": lightAnchor, "bulbs": bulbAnchors}), Obj({"from": from_, "to": to, "sag": sag,
        "count": count, "catenaryA": catenaryA, "midpoint": midPt, "kelvin": kelvin, "dimmer": dimmer,
        "priority": priority, "practicalCount": 1}))

# ── 4. Floor Torchiere (Grounded Standing Uplight) ───────────────────────────
TORCHIERE_FINISHES = freeze_data(["brass", "bronze", "castIron"])

def createFloorTorchiere(K=undefined, parent=undefined, opts=undefined, *_):
    """Grounded weighted standing uplight torchiere lamp (`y = 0`, `tagFurniture`,
    `userData.practical`, ZERO `THREE.Light` instances).
    """
    if opts is undefined:
        opts = Obj()
    fnName = "createFloorTorchiere"
    assertPlacementOpts(opts, fnName)
    height = 1.82 if opts.height is undefined else assertFiniteRange(opts.height, 1.1, 2.4, "height", fnName)
    finish = assertEnum(default(opts.finish, "brass"), TORCHIERE_FINISHES, "finish", fnName)
    kelvin = 2700 if opts.kelvin is undefined else assertFiniteRange(opts.kelvin, KELVIN_MIN, KELVIN_MAX, "kelvin",
        fnName)
    dimmer = 1.0 if opts.dimmer is undefined else assertFiniteRange(opts.dimmer, 0, 2, "dimmer", fnName)
    priority = 9 if opts.priority is undefined else assertFiniteRange(opts.priority, -1e6, 1e6, "priority", fnName)

    name = uid("FloorTorchiere", opts.name)
    g = seat(K.anchor(parent, name), opts)

    metalMat = K.m.bronzeDark if finish == "bronze" else K.m.castIron if finish == "castIron" else K.m.brass
    bowlMat = makeFrostedGlassMaterial(name)
    bulbMat = makeBulbMaterial(name)

    # Weighted stepped circular architectural base seated strictly at y = 0
    K.lathe(g, metalMat, [[0, 0], [0.155, 0], [0.158, 0.016], [0.140, 0.032], [0.105, 0.044], [0.048, 0.056], [0.022,
        0.072], [0, 0.072]], 0, 0, 0, 28).name = f"{text(name)}.base"

    bowlBaseY = height - 0.175
    poleLen = bowlBaseY - 0.068
    K.cylOn(g, metalMat, 0, 0.068, 0, 0.014, poleLen, 16, 0.0115).name = f"{text(name)}.column"

    # Mid-height turned brass grip ring & rotary dimmer switch detail
    switchY = min(1.18, bowlBaseY - 0.25)
    K.lathe(g, metalMat, [[0, switchY - 0.028], [0.020, switchY - 0.022], [0.022, switchY], [0.020, switchY + 0.022],
        [0, switchY + 0.028]], 0, 0, 0, 18).name = f"{text(name)}.collar"
    knob = K.cyl(g, K.m.gold, 0, switchY, 0.026, 0.006, 0.014, 10)
    knob.rotation.x = pi / 2
    knob.name = f"{text(name)}.dimmerKnob"

    # Metal calyx cradle supporting the alabaster uplight bowl
    K.lathe(g, metalMat, [[0, bowlBaseY - 0.025], [0.024, bowlBaseY - 0.018], [0.058, bowlBaseY + 0.008], [0.072,
        bowlBaseY + 0.028], [0, bowlBaseY + 0.028]], 0, 0, 0, 24).name = f"{text(name)}.calyx"

    # Thick-walled upturned alabaster/frosted-glass torchiere bowl (closed manifold rolled lip)
    K.turnHollow(g, bowlMat, [[0, bowlBaseY + 0.018], [0.064, bowlBaseY + 0.024], [0.128, bowlBaseY + 0.072], [0.168,
        height - 0.036], [0.184, height - 0.008], [0.182, height]], [[0.172, height], [0.156, height - 0.034], [0.114,
        bowlBaseY + 0.076], [0.054, bowlBaseY + 0.034], [0, bowlBaseY + 0.032]], 0, 0, 0,
        28).name = f"{text(name)}.bowl"

    # Warm uplight bulb nested inside the bowl
    bulbY = bowlBaseY + 0.075
    K.egg(g, bulbMat, 0, bulbY, 0, 0.028, 0.038, 0.028, 12).name = f"{text(name)}.bulb"

    baseAnchor = K.anchor(g, f"{text(name)}.baseAnchor", 0, 0, 0)
    lightAnchor = K.anchor(g, f"{text(name)}.light", 0, height + 0.04, 0)
    targetAnchor = K.anchor(g, f"{text(name)}.target", 0, height + 1.6, 0)

    ctrl = createFixtureController(Obj(id=name, kind="floor_torchiere", priority=priority, kelvin=kelvin, dimmer=dimmer,
        baseIntensity=5.8, distance=4.8, anchor=lightAnchor, target=targetAnchor, hasSpot=True, spotGain=1.35,
        angle=0.78, penumbra=0.85, beam=Obj(radius=0.85, topRadius=0.22, alpha=0.55), bulbMat=bulbMat,
        diffuserMat=bowlMat, diffuserEmissiveGain=0.42))

    g.userData.practical = ctrl.practical
    ctrl.declareEmitter(g, Obj(lumens=1100))
    solid = solidSpan("torchiere", -0.185, 0.185, 0, height, -0.185, 0.185)
    tagFurniture(g, Obj(id=name, kind="floor_torchiere", solids=[solid], grounded=True,
        corridorExempt=bool(opts.corridorExempt)))

    return expose(g, Obj(setDimmer=ctrl.setDimmer, setKelvin=ctrl.setKelvin, setHueLevel=ctrl.setHueLevel),
        Obj(base=baseAnchor, light=lightAnchor, target=targetAnchor), Obj(height=height, finish=finish, kelvin=kelvin,
        dimmer=dimmer, priority=priority, solid=solid))

# ── Frozen Motivated Lighting Fixtures Catalog ───────────────────────────────
LIGHTING_FIXTURES_CATALOG = freeze_data(Obj(createPendantLamp=createPendantLamp, createWallSconce=createWallSconce,
    createFestoonStringLights=createFestoonStringLights, createFloorTorchiere=createFloorTorchiere))
