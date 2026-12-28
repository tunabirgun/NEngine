# SPDX-License-Identifier: MIT
# Translated from src/core/room_lighting.js. Do not edit.
"""NEngine Restrained Chiaroscuro & Architectural Room Lighting Presets
(`src/core/room_lighting.js`)

Encodes restrained, atmospheric "just enough" chiaroscuro room lighting
recipes compatible with NEngine's fixed 13-slot `createLightingRig`:
  - Strictly display-shoulder safe (`maxSrgbChannel <= 243`, linear <= 0.892)
  - Pure `#000000` outer background option for floating dioramas
  - Deterministic motivated practical slot assignment via `assignPracticalSlots`
  - Planckian blackbody color temperatures via `kelvinToLinear`
  - Zero per-frame heap allocations inside `apply(t, mod)` and bit-exact
    Forward / Reverse / Shuffled seek parity
"""
import math
from ..js import (Float64Array, Map, Obj, RangeError, Uint8Array, at, default, fields, freeze_data, get, has_own,
    includes, irange, iround, is_finite, is_number, is_object, join, keys, length, map_with, nil, rem, slice_of, text,
    truthy, undefined)
from .math import clamp, DEG, hexToLinear, linearToSrgb8
from .lighting_rig import LIGHT_SLOTS, FX_SLOTS
from .lighting_palettes import assignPracticalSlots, kelvinToLinear

TAU = math.pi * 2
# Max linear channel whose 8-bit sRGB encoding is strictly <= 243 (0.892 -> 242).
SHOULDER_MAX_LINEAR = 0.892

def deepFreeze(obj):
    return freeze_data(obj, True)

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

def kelvinShoulder(kelvin, scale=1.0):
    raw = kelvinToLinear(kelvin)
    return clampLinearShoulder([raw[0] * scale, raw[1] * scale, raw[2] * scale], SHOULDER_MAX_LINEAR)

def hexShoulder(hex):
    return clampLinearShoulder(hexToLinear(hex), SHOULDER_MAX_LINEAR)

def dirFromAngles(azimuthDeg, elevationDeg):
    az = azimuthDeg * DEG
    el = elevationDeg * DEG
    cEl = math.cos(el)
    return [cEl * math.sin(az), math.sin(el), cEl * math.cos(az)]

def maxSrgbOfColors(colors):
    peak = 0
    for i in range(len(colors)):
        s = linearToSrgb8(colors[i])
        if s[0] > peak:
            peak = s[0]
        if s[1] > peak:
            peak = s[1]
        if s[2] > peak:
            peak = s[2]
    return peak

def buildPreset(opts):
    id, label, description, background, pureBlackBackground, hemiSkyHex, hemiGroundHex, hemiIntensity, keyKelvin, keyScale, keyIntensity, keyAzimuth, keyElevation, keyShadowIntensity, keyAngularSize, fillKelvin, fillScale, fillIntensity, fillAzimuth, fillElevation, practicalKelvin, practicalScale, practicalIntensity, practicalDistance, candleKelvin, candleIntensity, candleFlickerAmp, emberKelvin, emberIntensity, emberPulseAmp, lightningKelvin, lightningPeakIntensity, lightningAzimuth, lightningElevation, beam, ribbon, shadowSpan = fields(opts,
        id=undefined, label=undefined, description=undefined, background=undefined, pureBlackBackground=True,
        hemiSkyHex=undefined, hemiGroundHex=undefined, hemiIntensity=undefined, keyKelvin=undefined, keyScale=0.88,
        keyIntensity=undefined, keyAzimuth=undefined, keyElevation=undefined, keyShadowIntensity=0.84,
        keyAngularSize=0.018, fillKelvin=undefined, fillScale=0.78, fillIntensity=undefined, fillAzimuth=undefined,
        fillElevation=undefined, practicalKelvin=undefined, practicalScale=0.88, practicalIntensity=undefined,
        practicalDistance=3.6, candleKelvin=1900, candleIntensity=5.4, candleFlickerAmp=0.14, emberKelvin=1650,
        emberIntensity=3.2, emberPulseAmp=0.24, lightningKelvin=9500, lightningPeakIntensity=3.6, lightningAzimuth=None,
        lightningElevation=34, beam=0.088, ribbon=0.22, shadowSpan=6.5)
    hemiSky = hexShoulder(hemiSkyHex)
    hemiGround = hexShoulder(hemiGroundHex)
    keyColor = kelvinShoulder(keyKelvin, keyScale)
    fillColor = kelvinShoulder(fillKelvin, fillScale)
    practicalColor = kelvinShoulder(practicalKelvin, practicalScale)
    candleColor = kelvinShoulder(candleKelvin, 0.88)
    emberColor = kelvinShoulder(emberKelvin, 0.86)
    lightningColor = kelvinShoulder(lightningKelvin, 0.89)

    lAz = default(lightningAzimuth, keyAzimuth)
    maxSrgbChannel = maxSrgbOfColors([hemiSky, hemiGround, keyColor, fillColor, practicalColor, candleColor, emberColor,
        lightningColor])

    return deepFreeze(Obj(id=id, label=label, description=description, background=background,
        pureBlackBackground=pureBlackBackground, maxSrgbChannel=maxSrgbChannel, hemi=Obj(sky=hemiSky, ground=hemiGround,
        intensity=hemiIntensity), key=Obj(kelvin=keyKelvin, color=keyColor, intensity=keyIntensity, azimuth=keyAzimuth,
        elevation=keyElevation, dir=dirFromAngles(keyAzimuth, keyElevation)), fill=Obj(kelvin=fillKelvin,
        color=fillColor, intensity=fillIntensity, azimuth=fillAzimuth, elevation=fillElevation,
        dir=dirFromAngles(fillAzimuth, fillElevation)), keyShadow=Obj(intensity=keyShadowIntensity,
        angularSize=keyAngularSize), practical=Obj(kelvin=practicalKelvin, color=practicalColor,
        intensity=practicalIntensity, distance=practicalDistance, decay=2.0), candle=Obj(kelvin=candleKelvin,
        color=candleColor, intensity=candleIntensity, distance=3.0, decay=2.0, flickerAmp=candleFlickerAmp),
        ember=Obj(kelvin=emberKelvin, color=emberColor, intensity=emberIntensity, distance=2.6, decay=2.0,
        pulseAmp=emberPulseAmp), lightning=Obj(kelvin=lightningKelvin, color=lightningColor,
        peakIntensity=lightningPeakIntensity, azimuth=lAz, elevation=lightningElevation, dir=dirFromAngles(lAz,
        lightningElevation)), air=Obj(beam=beam, ribbon=ribbon), shadowSpan=shadowSpan))

# Five restrained chiaroscuro & architectural room lighting presets.
# Every color channel stays strictly within the sRGB <= 243 display shoulder.
ROOM_LIGHTING_PRESETS = freeze_data(Obj(gothic_twilight=buildPreset(Obj(id="gothic_twilight", label="Gothic Twilight",
    description="Deep blue-hour window moonlight balanced against restrained warm desk candle pools.",
    background="#000000", pureBlackBackground=True, hemiSkyHex="#6F89A8", hemiGroundHex="#181410", hemiIntensity=0.28,
    keyKelvin=7800, keyScale=0.85, keyIntensity=1.38, keyAzimuth=-48, keyElevation=32, keyShadowIntensity=0.88,
    keyAngularSize=0.016, fillKelvin=4800, fillScale=0.72, fillIntensity=0.26, fillAzimuth=132, fillElevation=20,
    practicalKelvin=2100, practicalIntensity=6.2, practicalDistance=3.4, candleKelvin=1900, candleIntensity=5.4,
    emberKelvin=1600, emberIntensity=3.2, lightningKelvin=9800, lightningPeakIntensity=3.8, beam=0.095, ribbon=0.26,
    shadowSpan=6.2)), candlelight_study=buildPreset(Obj(id="candlelight_study", label="Candlelight Study",
    description="Intimate chiaroscuro study driven by low warm practicals and quiet deep shadow.", background="#000000",
    pureBlackBackground=True, hemiSkyHex="#7A5E44", hemiGroundHex="#140F0B", hemiIntensity=0.20, keyKelvin=2350,
    keyScale=0.86, keyIntensity=1.08, keyAzimuth=-36, keyElevation=38, keyShadowIntensity=0.86, keyAngularSize=0.022,
    fillKelvin=6200, fillScale=0.68, fillIntensity=0.20, fillAzimuth=140, fillElevation=18, practicalKelvin=1950,
    practicalIntensity=6.8, practicalDistance=3.2, candleKelvin=1850, candleIntensity=6.0, candleFlickerAmp=0.16,
    emberKelvin=1550, emberIntensity=3.6, lightningKelvin=9200, lightningPeakIntensity=3.0, beam=0.092, ribbon=0.28,
    shadowSpan=5.8)), storm_night=buildPreset(Obj(id="storm_night", label="Storm Night",
    description="Low nocturnal slate ambience ready for sheet-lightning window surges and warm hearth refuge.",
    background="#000000", pureBlackBackground=True, hemiSkyHex="#556B85", hemiGroundHex="#121216", hemiIntensity=0.22,
    keyKelvin=8600, keyScale=0.84, keyIntensity=1.12, keyAzimuth=-58, keyElevation=26, keyShadowIntensity=0.90,
    keyAngularSize=0.014, fillKelvin=5400, fillScale=0.66, fillIntensity=0.22, fillAzimuth=120, fillElevation=22,
    practicalKelvin=2050, practicalIntensity=6.6, practicalDistance=3.4, candleKelvin=1900, candleIntensity=5.6,
    candleFlickerAmp=0.18, emberKelvin=1600, emberIntensity=3.8, emberPulseAmp=0.28, lightningKelvin=10500,
    lightningPeakIntensity=4.4, lightningAzimuth=-54, lightningElevation=30, beam=0.104, ribbon=0.28, shadowSpan=6.4)),
    golden_afternoon=buildPreset(Obj(id="golden_afternoon", label="Golden Afternoon",
    description="Low raking late-day sun carving crisp mullions and warm floor bounce across stone and timber.",
    background="#14110E", pureBlackBackground=False, hemiSkyHex="#C7A983", hemiGroundHex="#2F241B", hemiIntensity=0.44,
    keyKelvin=3500, keyScale=0.88, keyIntensity=1.92, keyAzimuth=-64, keyElevation=21, keyShadowIntensity=0.82,
    keyAngularSize=0.017, fillKelvin=7200, fillScale=0.78, fillIntensity=0.44, fillAzimuth=116, fillElevation=28,
    practicalKelvin=2400, practicalIntensity=4.8, practicalDistance=3.8, candleKelvin=1950, candleIntensity=3.6,
    candleFlickerAmp=0.10, emberKelvin=1700, emberIntensity=2.4, lightningKelvin=8800, lightningPeakIntensity=2.6,
    beam=0.098, ribbon=0.22, shadowSpan=7.2)), archival_daylight=buildPreset(Obj(id="archival_daylight",
    label="Archival Daylight",
    description="Clean north-window museum clarity with gentle shadow modeling and zero specular clipping.",
    background="#1C1813", pureBlackBackground=False, hemiSkyHex="#D6D0C4", hemiGroundHex="#6F685E", hemiIntensity=0.78,
    keyKelvin=5600, keyScale=0.88, keyIntensity=1.62, keyAzimuth=-34, keyElevation=52, keyShadowIntensity=0.74,
    keyAngularSize=0.020, fillKelvin=6800, fillScale=0.82, fillIntensity=0.48, fillAzimuth=136, fillElevation=30,
    practicalKelvin=2700, practicalIntensity=3.8, practicalDistance=4.0, candleKelvin=2000, candleIntensity=2.8,
    candleFlickerAmp=0.08, emberKelvin=1750, emberIntensity=1.8, lightningKelvin=9000, lightningPeakIntensity=2.2,
    beam=0.062, ribbon=0.15, shadowSpan=7.5))))

def resolveRoomLightingPreset(presetOrName):
    if isinstance(presetOrName, str):
        if has_own(ROOM_LIGHTING_PRESETS, presetOrName):
            return ROOM_LIGHTING_PRESETS[presetOrName]
        raise RangeError(f"createRoomLighting: unknown preset \"{text(presetOrName)}\" (expected one of: {join(keys(ROOM_LIGHTING_PRESETS), ", ")})")
    if presetOrName and is_object(presetOrName) and presetOrName.hemi and presetOrName.key and presetOrName.fill:
        return presetOrName
    raise RangeError("createRoomLighting: presetName must be a valid preset key or preset object")

def makeMutableColor(src):
    return [src[0], src[1], src[2]]

def makeMutableVec3(src):
    return [src[0], src[1], src[2]]

def harmonicWave(t, hz, phaseRad, loopPeriod):
    """Evaluates a zero-allocation deterministic harmonic wave that stays strictly
    loop-closed when `loopPeriod > 0` (snapping frequency to an integer cycle count).
    """
    if loopPeriod > 0:
        k = max(1, iround(hz * loopPeriod))
        m = rem(t, loopPeriod)
        tw = m + loopPeriod if m < 0 else m
        u = tw / loopPeriod
        return math.sin(TAU * k * u + phaseRad)
    return math.sin(TAU * hz * t + phaseRad)

def createRoomLighting(rig=undefined, presetName="gothic_twilight", opts=undefined, *_):
    """Creates a zero-allocation chiaroscuro room lighting controller wired to
    NEngine's 13-slot `createLightingRig` and deterministic `assignPracticalSlots`.

    `rig` may be a `createLightingRig()` instance or `null` (when used inside a
    `director` world's `lighting(ctx)` callback).
    """
    if opts is undefined:
        opts = Obj()
    preset = resolveRoomLightingPreset(presetName)
    o = opts or Obj()
    exposure = default(o.exposure, 1.0)
    if not is_number(exposure) or not is_finite(exposure) or exposure < 0:
        raise RangeError(f"createRoomLighting: exposure must be finite and >= 0 (got {text(exposure)})")
    loopPeriod = default(o.loopPeriod, 0)
    if not is_number(loopPeriod) or not is_finite(loopPeriod) or loopPeriod < 0:
        raise RangeError(f"createRoomLighting: loopPeriod must be finite and >= 0 (got {text(loopPeriod)})")

    defaultFocus = [o.focus[0], o.focus[1], o.focus[2]] if isinstance(o.focus, list) and length(o.focus) >= 3 else [0,
        1, 0]
    shadowSpan = preset.shadowSpan if nil(o.shadowSpan) else o.shadowSpan
    background = "#000000" if o.pureBlackBackground is True else (preset.background if nil(o.background)
        else o.background) if o.pureBlackBackground is False else preset.background if nil(o.background) else o.background

    # Assign motivated practicals ONCE deterministically onto the fixed 8-point / 2-spot pool.
    rawPracticals = o.practicals if isinstance(o.practicals, list) else []
    def fn(entry, idx):
        if entry and get(entry.userData, "practical"):
            return entry
        kind = get(entry, "kind") or "practical"
        role = preset.candle if kind == "candle" else preset.ember if kind == "ember" else preset.practical
        color = kelvinShoulder(entry.kelvin, 0.88) if get(entry,
            "kelvin") is not undefined else clampLinearShoulder(entry.color) if isinstance(get(entry, "color"),
            list) else hexShoulder(entry.color) if isinstance(get(entry, "color"), str) else role.color
        basePoint = get(entry, "point") or (Obj(pos=entry.pos, color=color, intensity=role.intensity
            if nil(entry.intensity) else entry.intensity, distance=role.distance if nil(entry.distance)
            else entry.distance, decay=2.0) if get(entry, "pos") and not get(entry, "target") else None)
        baseSpot = get(entry, "spot") or (Obj(pos=entry.pos, target=entry.target, color=color,
            intensity=role.intensity * 1.4 if nil(entry.intensity) else entry.intensity, distance=max(4,
            role.distance * 1.4) if nil(entry.distance) else entry.distance, angle=default(entry.angle, 0.52),
            penumbra=default(entry.penumbra, 0.72), decay=2.0) if get(entry, "pos") and get(entry, "target") else None)
        return Obj(id=text(f"room_practical.{text(idx)}" if nil(got := get(entry, "id")) else got),
            priority=(10 if kind == "candle" else 5 if kind == "ember" else 0) if nil(got_2 := get(entry,
            "priority")) else got_2, kind=kind, point=basePoint, spot=baseSpot, beam=default(get(entry, "beam"), None))
    normalizedPracticals = map_with(rawPracticals, fn)

    assigned = assignPracticalSlots(normalizedPracticals)

    # Track which point/spot slots respond to candleFlicker vs emberPulse without allocating per frame.
    kindById = Map()
    for i in range(len(normalizedPracticals)):
        p = normalizedPracticals[i]
        id = get(get(p.userData, "practical"), "id") or p.id or p.name
        kindById.set(text(id), (p.kind if truthy(p.kind) else get(p.userData, "roomKind")) or "practical")

    # Pre-allocate full fixed-slot lighting state once so `apply()` performs ZERO allocations.
    points = [undefined] * int(LIGHT_SLOTS.point)
    pointBaseIntensity = Float64Array(LIGHT_SLOTS.point)
    pointKindCode = Uint8Array(LIGHT_SLOTS.point)  # 0 = off/static, 1 = candle, 2 = ember, 3 = general
    for i in irange(LIGHT_SLOTS.point):
        src = at(assigned.points, i)
        if src:
            col = clampLinearShoulder(hexToLinear(get(src, "color")) if isinstance(get(src, "color"), str) else get(src,
                "color"))
            points[i] = Obj(color=makeMutableColor(col), intensity=get(src, "intensity") * exposure,
                pos=makeMutableVec3(get(src, "pos")), distance=get(src, "distance"), decay=2.0)
            pointBaseIntensity[i] = get(src, "intensity") * exposure
            id = assigned.assignedIds[i]
            kind = kindById.get(id)
            pointKindCode[i] = 1 if kind == "candle" else 2 if kind == "ember" else 3
        else:
            points[i] = Obj(color=[0, 0, 0], intensity=0, pos=[0, 2, 0], distance=3, decay=2.0)
            pointBaseIntensity[i] = 0
            pointKindCode[i] = 0

    spots = [undefined] * int(LIGHT_SLOTS.spot)
    spotBaseIntensity = Float64Array(LIGHT_SLOTS.spot)
    for i in irange(LIGHT_SLOTS.spot):
        src = at(assigned.spots, i)
        if src:
            col = clampLinearShoulder(hexToLinear(get(src, "color")) if isinstance(get(src, "color"), str) else get(src,
                "color"))
            spots[i] = Obj(color=makeMutableColor(col), intensity=get(src, "intensity") * exposure,
                pos=makeMutableVec3(get(src, "pos")), target=makeMutableVec3(get(src, "target")), distance=get(src,
                "distance"), angle=get(src, "angle"), penumbra=get(src, "penumbra"), decay=2.0)
            spotBaseIntensity[i] = get(src, "intensity") * exposure
        else:
            spots[i] = Obj(color=[0, 0, 0], intensity=0, pos=[0, 3, 0], target=[0, 0, 0], distance=6, angle=0.5,
                penumbra=0.6, decay=2.0)
            spotBaseIntensity[i] = 0

    beams = [Obj({"from": makeMutableVec3(get(b, "from")), "to": makeMutableVec3(get(b, "to")), "radius": default(get(b,
        "radius"), 0.65), "topRadius": default(get(b, "topRadius"), 0.14), "alpha": default(get(b, "alpha"),
        1) * preset.air.beam, "color": makeMutableColor(clampLinearShoulder(hexToLinear(get(b,
        "color")) if isinstance(get(b, "color"), str) else get(b, "color")))}) for b in slice_of(assigned.beams, 0,
        FX_SLOTS.beams)]

    ribbons = []

    state = Obj(mood=preset.label, hemi=Obj(sky=makeMutableColor(preset.hemi.sky),
        ground=makeMutableColor(preset.hemi.ground), intensity=preset.hemi.intensity * exposure),
        dirs=[Obj(color=makeMutableColor(preset.key.color), intensity=preset.key.intensity * exposure,
        dir=makeMutableVec3(preset.key.dir)), Obj(color=makeMutableColor(preset.fill.color),
        intensity=preset.fill.intensity * exposure, dir=makeMutableVec3(preset.fill.dir))], points=points, spots=spots,
        beams=beams, ribbons=ribbons, keyShadow=Obj(intensity=preset.keyShadow.intensity,
        angularSize=preset.keyShadow.angularSize), shadowSpan=shadowSpan)

    # Pre-allocated rig apply options object for zero per-frame allocations.
    applyOpts = Obj(focus=defaultFocus, tLocal=0)
    hasExplicitCandle = includes(pointKindCode, 1)
    hasExplicitEmber = includes(pointKindCode, 2)

    def apply(t=undefined, mod=undefined, *_):
        """Frame-pure, zero-allocation lighting evaluation.

        Modulators:
          - `lightning`     (0..1): storm-flash surge blending key/hemi toward crisp storm blue
          - `candleFlicker` (0..1): integer-harmonic warm flicker on candle practicals
          - `emberPulse`    (0..1): slow breathing hearth ember oscillation
          - `moonDrift`     (number): gentle azimuth/elevation drift (in degrees, or -1..1 scaled)
        """
        if t is undefined:
            t = 0
        if mod is undefined:
            mod = None
        timeSec = t if is_finite(t) else 0
        lightning = clamp(mod.lightning, 0, 1) if mod and is_finite(mod.lightning) else 0
        candleFlicker = clamp(mod.candleFlicker, 0, 2) if mod and is_finite(mod.candleFlicker) else 0
        emberPulse = clamp(mod.emberPulse, 0, 2) if mod and is_finite(mod.emberPulse) else 0
        moonDrift = mod.moonDrift if mod and is_finite(mod.moonDrift) else 0

        # 1. Key direction with optional deterministic moon drift.
        keyDir = state.dirs[0].dir
        if moonDrift != 0:
            azDrift = moonDrift * 8.0 * harmonicWave(timeSec, 0.04, 0.0, loopPeriod)
            elDrift = moonDrift * 2.5 * harmonicWave(timeSec, 0.04, 1.5707963267948966, loopPeriod)
            az = (preset.key.azimuth + azDrift) * DEG
            el = clamp(preset.key.elevation + elDrift, 5, 85) * DEG
            cEl = math.cos(el)
            keyDir[0] = cEl * math.sin(az)
            keyDir[1] = math.sin(el)
            keyDir[2] = cEl * math.cos(az)
        else:
            keyDir[0] = preset.key.dir[0]
            keyDir[1] = preset.key.dir[1]
            keyDir[2] = preset.key.dir[2]

        # 2. Key & hemisphere colors/intensities with lightning flash blend (strictly <= SHOULDER_MAX_LINEAR).
        keyCol = state.dirs[0].color
        hemiSky = state.hemi.sky
        hemiGnd = state.hemi.ground
        if lightning > 0:
            lCol = preset.lightning.color
            lDir = preset.lightning.dir
            blend = lightning * 0.85
            omt = 1 - blend
            keyCol[0] = clamp(preset.key.color[0] * omt + lCol[0] * blend, 0, SHOULDER_MAX_LINEAR)
            keyCol[1] = clamp(preset.key.color[1] * omt + lCol[1] * blend, 0, SHOULDER_MAX_LINEAR)
            keyCol[2] = clamp(preset.key.color[2] * omt + lCol[2] * blend, 0, SHOULDER_MAX_LINEAR)

            hBlend = lightning * 0.55
            hOmt = 1 - hBlend
            hemiSky[0] = clamp(preset.hemi.sky[0] * hOmt + lCol[0] * hBlend, 0, SHOULDER_MAX_LINEAR)
            hemiSky[1] = clamp(preset.hemi.sky[1] * hOmt + lCol[1] * hBlend, 0, SHOULDER_MAX_LINEAR)
            hemiSky[2] = clamp(preset.hemi.sky[2] * hOmt + lCol[2] * hBlend, 0, SHOULDER_MAX_LINEAR)

            # Blend key direction slightly toward lightning window direction and re-normalize in place.
            dx = keyDir[0] * omt + lDir[0] * blend
            dy = keyDir[1] * omt + lDir[1] * blend
            dz = keyDir[2] * omt + lDir[2] * blend
            invLen = 1 / (got if truthy(got := math.hypot(dx, dy, dz)) else 1)
            keyDir[0] = dx * invLen
            keyDir[1] = dy * invLen
            keyDir[2] = dz * invLen

            state.dirs[0].intensity = (preset.key.intensity + preset.lightning.peakIntensity * lightning) * exposure
            state.hemi.intensity = (preset.hemi.intensity + 0.42 * lightning) * exposure
        else:
            keyCol[0] = preset.key.color[0]
            keyCol[1] = preset.key.color[1]
            keyCol[2] = preset.key.color[2]
            hemiSky[0] = preset.hemi.sky[0]
            hemiSky[1] = preset.hemi.sky[1]
            hemiSky[2] = preset.hemi.sky[2]
            state.dirs[0].intensity = preset.key.intensity * exposure
            state.hemi.intensity = preset.hemi.intensity * exposure

        hemiGnd[0] = preset.hemi.ground[0]
        hemiGnd[1] = preset.hemi.ground[1]
        hemiGnd[2] = preset.hemi.ground[2]
        state.dirs[1].intensity = preset.fill.intensity * exposure

        # 3. Practical point lights: integer-harmonic candle flicker & ember breathing.
        for i in irange(LIGHT_SLOTS.point):
            baseI = pointBaseIntensity[i]
            if baseI <= 0:
                points[i].intensity = 0
                continue
            code = pointKindCode[i]
            gain = 1.0
            if candleFlicker > 0 and (code == 1 or not hasExplicitCandle and code == 3):
                w1 = harmonicWave(timeSec, 2.5, i * 1.31, loopPeriod)
                w2 = harmonicWave(timeSec, 5.0, i * 2.17 + 0.7, loopPeriod)
                w3 = harmonicWave(timeSec, 0.5, i * 0.89 + 1.1, loopPeriod)
                gain += candleFlicker * preset.candle.flickerAmp * (0.55 * w1 + 0.25 * w2 + 0.20 * w3)
            if emberPulse > 0 and (code == 2 or not hasExplicitEmber and code == 3 and i == 0):
                e1 = harmonicWave(timeSec, 0.35, i * 1.73, loopPeriod)
                e2 = harmonicWave(timeSec, 0.70, i * 0.61 + 0.9, loopPeriod)
                gain += emberPulse * preset.ember.pulseAmp * (0.72 * e1 + 0.28 * e2)
            points[i].intensity = max(0, baseI * gain)

        # 4. Spot lights retain stable base intensity (or subtle candle flicker if modulated).
        for i in irange(LIGHT_SLOTS.spot):
            baseI = spotBaseIntensity[i]
            if baseI <= 0:
                spots[i].intensity = 0
                continue
            if candleFlicker > 0:
                w = harmonicWave(timeSec, 2.5, i * 1.9 + 0.4, loopPeriod)
                spots[i].intensity = max(0, baseI * (1 + candleFlicker * preset.candle.flickerAmp * 0.5 * w))
            else:
                spots[i].intensity = baseI

        if rig and (not mod or mod.applyToRig is not False):
            applyOpts.focus = mod.focus if mod and mod.focus else defaultFocus
            if loopPeriod > 0:
                m = rem(timeSec, loopPeriod)
                tw = m + loopPeriod if m < 0 else m
                applyOpts.tLocal = 0 if tw == 0 or tw == loopPeriod else tw
            else:
                applyOpts.tLocal = timeSec
            rig.apply(state, applyOpts)
        return state

    return freeze_data(Obj(preset=preset, background=background, state=state, assignedPracticals=assigned, apply=apply,
        lighting=lambda ctx, *_: apply(default(get(ctx, "tLocal"), 0), ctx)))

default_export = createRoomLighting
