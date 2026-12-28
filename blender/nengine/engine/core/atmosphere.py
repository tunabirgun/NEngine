# SPDX-License-Identifier: MIT
# Translated from src/core/atmosphere.js. Do not edit.
"""NEngine Fog, Aerial Perspective & Physically Scaled Light Shafts (Opt-In)

Extinction follows Koschmieder: beta = 3.912 / V for visibility V at 2 percent contrast.
Thin haze scatters blue more strongly; fog is grey. A stage a few metres deep shows no
real haze, so `distanceScale` stretches the optical path. It is a stated stylisation:
1 is physical, larger values read as a deeper scene.

The camera is orthographic, so the view direction, and with it the scattering phase, is
constant over the frame and folds into one airlight colour.
"""
import math
from ..js import (Obj, RangeError, at, default, div, fields, freeze_data, get, irange, is_finite, is_integer, is_number,
    join, keys, length as js_length, merge, power, put, set_item, set_length, take, text, truthy, undefined)
from . import light_color as _light_color
from .math import clamp, DEG, hash2, lerp

KOSCHMIEDER = 3.912
FOG_VISIBILITY_LIMIT = 1000

ATMOSPHERE_PRESETS = freeze_data(Obj(clear=freeze_data(Obj(visibility=40000, scaleHeight=0, distanceScale=1,
    basis="compiled")), haze=freeze_data(Obj(visibility=8000, scaleHeight=0, distanceScale=60, basis="design")),
    mist=freeze_data(Obj(visibility=1500, scaleHeight=6, distanceScale=12, basis="design")),
    fog=freeze_data(Obj(visibility=160, scaleHeight=4, distanceScale=1.5, basis="design")),
    dense_fog=freeze_data(Obj(visibility=50, scaleHeight=5, distanceScale=1, basis="design"))))

def extinctionFromVisibility(visibility):
    """Extinction coefficient per metre at 550 nm for a meteorological visibility in metres."""
    if not is_number(visibility) or not is_finite(visibility) or visibility <= 0:
        raise RangeError(f"extinctionFromVisibility: visibility must be a positive number of metres (got {text(visibility)})")
    return div(KOSCHMIEDER, visibility)

def fogTransmittance(visibility, distance):
    """Transmittance over `distance` metres at the given visibility."""
    return math.exp(-extinctionFromVisibility(visibility) * max(0, distance))

def phaseHG(cosTheta, g=undefined):
    """Henyey-Greenstein phase function per steradian."""
    if g is undefined:
        g = 0.75
    return div(1 - g * g, 4 * math.pi * power(1 + g * g - 2 * g * cosTheta, 1.5))

def createAtmosphereState(opts=undefined):
    """Builds the `atmosphere` entry of a lighting state.

      preset or visibility (m), scaleHeight (m, 0 = uniform), distanceScale
      start            metres past the focus plane where the optical path begins
      backgroundDistance   optical path applied to the backdrop; 0 leaves the sky untouched
      daylight, exposure   light the air; or pass `airlight` (linear RGB radiance) directly
      viewAzimuth, viewElevation   camera angles in degrees, for forward scattering
      tone             colour mapping shared with the lights (`lighting.tone`)
      banks            drifting fog banks from `evalFogBanks`, for rigs created with
                       `atmosphere: { banks: n }`
    """
    if opts is undefined:
        opts = Obj()
    fn = "createAtmosphereState"
    preset = ATMOSPHERE_PRESETS.haze if opts.preset is undefined else ATMOSPHERE_PRESETS[opts.preset]
    if not preset:
        raise RangeError(f"{fn}: unknown preset \"{text(opts.preset)}\" (expected {join(keys(ATMOSPHERE_PRESETS), ", ")})")
    visibility, scaleHeight, distanceScale, baseY, start, backgroundDistance, daylight, exposure, airlight, viewAzimuth, tone, viewElevation, anisotropy, banks = fields(opts,
        visibility=undefined, scaleHeight=undefined, distanceScale=undefined, baseY=0, start=-2,
        backgroundDistance=undefined, daylight=None, exposure=None, airlight=None, viewAzimuth=0, tone=undefined,
        viewElevation=0, anisotropy=0.72, banks=None)
    if visibility is undefined:
        visibility = preset.visibility
    if scaleHeight is undefined:
        scaleHeight = preset.scaleHeight
    if distanceScale is undefined:
        distanceScale = preset.distanceScale
    if backgroundDistance is undefined:
        backgroundDistance = 120 if visibility < FOG_VISIBILITY_LIMIT else 0
    if tone is undefined:
        tone = lambda c=undefined, *_: c
    beta = extinctionFromVisibility(visibility)
    if not scaleHeight >= 0 or not distanceScale > 0 or not backgroundDistance >= 0 or not is_finite(start):
        raise RangeError(f"{fn}: scaleHeight and backgroundDistance must be >= 0, distanceScale > 0, start finite")
    # Angstrom exponent: grey droplets in fog, about 1.3 for clear-air aerosol.
    alpha = 1.3 * clamp((math.log10(visibility) - 3) / 1.2)
    extinction = [beta * power(div(545, l), alpha) for l in [635, 545, 455]]

    air = [airlight[0], airlight[1], airlight[2]] if truthy(airlight) else [0, 0, 0]
    if not truthy(airlight) and daylight:
        if not exposure:
            raise RangeError(f"{fn}: exposure is required when daylight drives the airlight")
        el = viewElevation * DEG
        az = viewAzimuth * DEG
        # Direction light travels to reach the camera, against the sun's travel direction.
        toCamera = [math.cos(el) * math.sin(az), math.sin(el), math.cos(el) * math.cos(az)]
        forward = -(toCamera[0] * daylight.sunDir[0] + toCamera[1] * daylight.sunDir[1] + toCamera[2]
            * daylight.sunDir[2])
        sun = daylight.sunLux * phaseHG(forward, anisotropy)
        dome = 0.55 * daylight.skyLux / math.pi + 0.12 * daylight.totalLux / math.pi
        sunTone = tone(daylight.sunColor)
        skyTone = tone(daylight.skyColor)
        sy = _light_color.linearLuminance(sunTone)
        ky = _light_color.linearLuminance(skyTone)
        air = [exposure.scale * (div(sun * sunTone[c], sy) + div(dome * skyTone[c], ky)) for c in [0, 1, 2]]
    return merge(Obj(extinction=extinction, airlight=air, scaleHeight=scaleHeight, baseY=baseY, start=start,
        distanceScale=distanceScale, backgroundDistance=backgroundDistance), Obj(banks=banks) if banks else Obj())

def blendAtmosphere(a, b, u):
    """Crossfades two atmosphere states; a missing side fades its extinction to zero."""
    w = clamp(u)
    if not a and not b:
        return None
    from_ = a or merge(b, extinction=[0, 0, 0])
    to = b or merge(a, extinction=[0, 0, 0])
    def v3(p, q=undefined):
        return [lerp(p[0], q[0], w), lerp(p[1], q[1], w), lerp(p[2], q[2], w)]
    return merge(Obj(extinction=v3(from_.extinction, to.extinction), airlight=v3(from_.airlight, to.airlight),
        scaleHeight=lerp(from_.scaleHeight, to.scaleHeight, w), baseY=lerp(from_.baseY, to.baseY, w),
        start=lerp(from_.start, to.start, w), distanceScale=lerp(from_.distanceScale, to.distanceScale, w),
        backgroundDistance=lerp(from_.backgroundDistance, to.backgroundDistance, w)),
        Obj(banks=blendBanks(from_.banks if truthy(from_.banks) else [], to.banks if truthy(to.banks) else [],
        w)) if truthy(from_.banks) or truthy(to.banks) else Obj())

def blendBanks(a, b, w):
    def fn(_, i):
        p = at(a, i) or merge(at(b, i), density=0)
        q = at(b, i) or merge(at(a, i), density=0)
        def v3(k, *_):
            return [lerp(p[k][c], q[k][c], w) for c in [0, 1, 2]]
        return Obj(pos=v3("pos"), size=v3("size"), density=lerp(p.density, q.density, w))
    return [fn(undefined, i) for i in irange(max(js_length(a), js_length(b)))]

FOG_BANK_SLOTS = 4

def evalFogBanks(t, opts, out=undefined):
    """Slow banks of ground fog carried by the wind: soft ellipsoids a few metres long that cross
    `area` (`{ minX, maxX, minZ, maxZ }`), fading in and out beyond its edges. `density` is the
    optical depth per metre at a bank's heart. Writes into `out` and returns it.
    """
    wind, area, count, density, height, length, baseY, seed = fields(opts, wind=undefined, area=undefined, count=3,
        density=0.5, height=0.55, length=2.6, baseY=0, seed=1)
    if out is undefined:
        out = []
    if not get(wind, "isWindField"):
        raise RangeError("evalFogBanks: wind must be a wind field")
    if not is_integer(count) or count < 1 or count > FOG_BANK_SLOTS:
        raise RangeError(f"evalFogBanks: count must be an integer in [1, {FOG_BANK_SLOTS}]")
    wind.heading(t, _heading)
    hx, _, hz = take(_heading, 3)
    cx = 0.5 * (area.minX + area.maxX)
    cz = 0.5 * (area.minZ + area.maxZ)
    along = abs(hx) * (area.maxX - area.minX) + abs(hz) * (area.maxZ - area.minZ)
    across = abs(hz) * (area.maxX - area.minX) + abs(hx) * (area.maxZ - area.minZ)
    # Banks creep even in still air: cold air drains slowly.
    speed = max(0.12, wind.mean(1, t))
    span = along + 4 * length
    for i in irange(count):
        bank = at(out, i) or set_item(out, i, Obj(pos=[0, 0, 0], size=[1, 1, 1], density=0))
        q = div(speed * t, span) + div(i + 0.35 * hash2(i, 3, seed), count)
        n = math.floor(q)
        u = q - n
        s = (u - 0.5) * span
        c = (hash2(i, n, seed + 5) - 0.5) * across * 0.8
        size = 0.75 + 0.5 * hash2(i, n, seed + 7)
        put(bank.pos, 0, cx + hx * s - hz * c)
        put(bank.pos, 1, baseY + 0.25 * height)
        put(bank.pos, 2, cz + hz * s + hx * c)
        bank.size[0] = length * size * (0.65 + 0.35 * abs(hx))
        bank.size[1] = height * (0.8 + 0.4 * hash2(i, n, seed + 11))
        bank.size[2] = length * size * (0.65 + 0.35 * abs(hz))
        edge = clamp(min(u, 1 - u) / 0.18)
        bank.density = density * edge * edge * (3 - 2 * edge)
    set_length(out, count)
    return out

_heading = [0, 0, 0]

def physicalBeam(opts):
    """Light-path beam whose strength follows the air it crosses, for the existing beam slots.

    In-scattered luminance across a shaft of `radius` is E * beta * p(theta) * path. The
    result is expressed as the `alpha` of a `composeLighting` beam, so it still passes
    through the mood's `air.beam` factor (`airBeam`, 0.085 for daylight moods).
    """
    from_ = opts["from"]
    to = opts.to
    radius = opts.radius
    lux = opts.lux
    exposure = opts.exposure
    visibility = opts.visibility
    if visibility is undefined:
        visibility = 400
    color = opts.color
    if color is undefined:
        color = [1, 1, 1]
    topRadius = opts.topRadius
    if topRadius is undefined:
        topRadius = undefined
    scatterAngle = opts.scatterAngle
    if scatterAngle is undefined:
        scatterAngle = 1.2
    airBeam = opts.airBeam
    if airBeam is undefined:
        airBeam = 0.085
    maxAlpha = opts.maxAlpha
    if maxAlpha is undefined:
        maxAlpha = 3
    fn = "physicalBeam"
    if not isinstance(from_, list) or not isinstance(to, list):
        raise RangeError(f"{fn}: from and to must be positions")
    if not radius > 0 or not lux >= 0 or not get(exposure, "scale") > 0 or not airBeam > 0:
        raise RangeError(f"{fn}: radius, exposure, and airBeam must be positive and lux non-negative")
    beta = extinctionFromVisibility(visibility)
    luminance = lux * exposure.scale * beta * phaseHG(math.cos(scatterAngle)) * 2 * radius
    return Obj({"from": from_, "to": to, "radius": radius, "topRadius": default(topRadius, radius),
        "color": _light_color.peakNormalize(color), "alpha": min(maxAlpha, div(luminance, airBeam))})

# GLSL for the finish pass; compiled only when the rig opts in (`NX_ATMOSPHERE`).
ATMOSPHERE_UNIFORMS_GLSL = "\nuniform vec3 uFogBeta, uFogAir, uFogRow;\nuniform vec4 uFogShape;\nuniform float uFogScale, uFogSky;\nvec3 applyAtmosphere(vec3 c, float viewDepth, float ndcY, float background) {\n  float path = max(0.0, viewDepth - uFogShape.x) * uFogScale;\n  if (uFogShape.z > 0.0) {\n    // Exponential height falloff integrated along the constant view direction.\n    float y = uFogRow.x + uFogRow.y * ndcY + uFogRow.z * viewDepth - uFogShape.y;\n    float q = -uFogRow.z / uFogShape.z;\n    float len = max(0.0, viewDepth - uFogShape.x);\n    float seg = abs(q) * len < 1e-3 ? len : (1.0 - exp(-q * len)) / q;\n    path = exp(-max(y, 0.0) / uFogShape.z) * max(0.0, seg) * uFogScale;\n  }\n  path = mix(path, uFogSky, background);\n  vec3 t = exp(-uFogBeta * path);\n  return c * t + uFogAir * (1.0 - t);\n}"

def fogBankGlsl(count):
    """GLSL for fog banks, compiled only for rigs with bank slots. Each bank is a Gaussian
    ellipsoid; its optical depth along the view ray up to the visible surface has a closed
    form, so banks wrap correctly around everything standing in them.
    """
    return f"\nuniform vec3 uRayOrigin, uRayX, uRayY, uRayDir;\nuniform vec4 uBankPos[{text(count)}];\nuniform vec3 uBankSize[{text(count)}];\nfloat bankErf(float x) {{\n  float a = 0.147, x2 = x * x;\n  return sign(x) * sqrt(1.0 - exp(-x2 * (1.2732395 + a * x2) / (1.0 + a * x2)));\n}}\nvec3 applyBanks(vec3 c, float depth, vec2 ndc) {{\n  vec3 o = uRayOrigin + uRayX * ndc.x + uRayY * ndc.y;\n  float tau = 0.0;\n  for (int i = 0; i < {text(count)}; i++) {{\n    if (uBankPos[i].w <= 0.0) continue;\n    vec3 a = (o - uBankPos[i].xyz) / uBankSize[i];\n    vec3 d = uRayDir / uBankSize[i];\n    float A = dot(d, d), B = dot(a, d), C = dot(a, a);\n    float root = sqrt(A);\n    tau += uBankPos[i].w * exp(B * B / A - C) * (0.8862269 / root) * (bankErf(root * depth + B / root) - bankErf(B / root));\n  }}\n  float t = exp(-max(0.0, tau));\n  return c * t + uFogAir * (1.0 - t);\n}}"
