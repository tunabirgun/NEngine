# SPDX-License-Identifier: MIT
# Translated from src/core/lighting_rig.js. Do not edit.
"""NEngine Fixed-Slot Physically-Motivated Chiaroscuro Lighting Rig & Volumetric FX

Constant 13-slot light pool allocated once at startup:
  1 Hemisphere + 2 Directional + 8 Point + 2 Shadow-Casting Spot
Unused slots remain bound at `intensity = 0` so zero Metal PSO / WebGL2
shader recompilations occur across room or mood transitions.

Includes texel-snapped camera-tracking 4096x4096 key shadows + dual 2048x2048
shadow-casting practical spotlights, high-contrast chiaroscuro mood presets
with inverse-square (`decay = 2.0`) practical falloff (clamped cleanly under
the 243 sRGB display shoulder), and physically-motivated depth-tested
volumetric light shafts with source-aperture glow, inverse-distance path
attenuation, soft cylindrical view-angle scattering, and configurable taper.
"""
import math
from ..js import (Obj, RangeError, at, default, div, fields, fill as js_fill, freeze_data, get, irange, iround,
    is_finite, is_integer, length, map_with, merge, nil, push, slice_of, text, truthy, undefined, with_getters)
from . import atmosphere as _atmosphere
from . import window_light as _window_light
from . import three as T
from .math import (clamp, lerp, mixOklab, hexToLinear, DEG)
from .area_lights import createAreaLightPool
from .shadow_mapping import centeredDisk, orientShadowCamera, shadowOptions, snapShadowTarget

LIGHT_SLOTS = freeze_data(Obj(hemi=1, dir=2, point=8, spot=2))
SPOT_SLOTS_MAX = 3
FX_SLOTS = freeze_data(Obj(beams=6, ribbons=6))
SHADOW_MAP_SIZE = 4096

def lin(hex):
    return hexToLinear(hex)

def direction(azimuth, elevation=undefined, *_):
    az = azimuth * DEG
    el = elevation * DEG
    return [math.cos(el) * math.sin(az), math.sin(el), math.cos(el) * math.cos(az)]

def mood(label, hemi, key, fill, practical, air=undefined):
    if air is undefined:
        air = Obj()
    return freeze_data(Obj(label=label, hemi=freeze_data(Obj(sky=lin(hemi[0]), ground=lin(hemi[1]), intensity=hemi[2])),
        key=freeze_data(Obj(color=lin(key[0]), intensity=key[1], dir=direction(key[2], key[3]))),
        fill=freeze_data(Obj(color=lin(fill[0]), intensity=fill[1], dir=direction(fill[2], fill[3]))),
        practical=freeze_data(Obj(color=lin(practical[0]), intensity=practical[1], distance=practical[2],
        decay=default(at(practical, 3), 2.0))), air=freeze_data(Obj(beam=default(air.beam, 0.08),
        ribbon=default(air.ribbon, 0.22)))))

_clinicalGlass = mood("Clinical Fresnel Glass", ["#A8B9C7", "#293038", 0.46], ["#E8F1F8", 1.74, -24, 58], ["#9BC0DC",
    0.56, 138, 24], ["#D6E5F2", 5.2, 3.9, 2.0], Obj(beam=0.088, ribbon=0.22))

_gaslitArchive = mood("Gaslit Archive", ["#A69072", "#221B14", 0.36], ["#ECC680", 1.58, -48, 44], ["#83A7C4", 0.48, 118,
    24], ["#EBC47E", 7.6, 4.3, 2.0], Obj(beam=0.102, ribbon=0.28))

_sandstoneDais = mood("Sandstone Dais", ["#D2C3A8", "#3E352B", 0.52], ["#FAE5BF", 2.15, -28, 38], ["#9DBCD6", 0.54, 148,
    30], ["#F2D29A", 5.6, 4.1, 2.0], Obj(beam=0.085, ribbon=0.22))

# Nocturnal outdoor courtyard: restrained moonlit ambient bounce so directional
# moonlight shadows, pedestal spot pool, and warm inverse-square lantern glow
# carve unmistakable chiaroscuro depth while keeping sRGB <= 243 via shoulder.
_twilightGrove = mood("Twilight Grove", ["#95AFC6", "#2A2724", 0.46], ["#D8E9F8", 2.06, 52, 46], ["#9FC4E2", 0.58, -112,
    24], ["#EEA362", 7.2, 4.0, 2.0], Obj(beam=0.098, ribbon=0.26))

# Named architectural and outdoor lighting mood presets.
# Tuple layout:
#   hemi:      [skyHex, groundHex, intensity]
#   key/fill:  [colorHex, intensity, azimuthDeg, elevationDeg]
#   practical: [colorHex, intensity, distance, decay = 2.0]
MOODS = freeze_data(Obj(nightStudyWarmHearth=mood("Night Study Warm Hearth", ["#B8A890", "#26201A", 0.40], ["#F0D6AB",
    1.68, -38, 48], ["#90B6D4", 0.48, 124, 24], ["#EBC48A", 6.8, 3.8, 2.0], Obj(beam=0.092, ribbon=0.26)),
    lectureHall=mood("Stone Lecture Hall", ["#BEB6A6", "#28231E", 0.44], ["#F4E2BE", 1.76, -62, 46], ["#94B2CC", 0.48,
    92, 28], ["#E8CE9E", 5.6, 4.1, 2.0], Obj(beam=0.096, ribbon=0.24)), clinicalGlass=_clinicalGlass,
    clinicalFresnelGlassCage=_clinicalGlass, gaslitArchive=_gaslitArchive, gaslitVictorianArchive=_gaslitArchive,
    sandstoneDais=_sandstoneDais, desertSandstoneDais=_sandstoneDais, twilightGrove=_twilightGrove,
    archivalDaylight=mood("Archival Daylight", ["#EFE8DB", "#9E9382", 0.95], ["#FFF5E4", 1.75, -35, 54], ["#A8BACE",
    0.42, 130, 26], ["#ECD6AE", 4.4, 4.2, 2.0], Obj(beam=0.065, ribbon=0.16))))

KEY_SHADOW_RADIUS = 3.0
KEY_SHADOW_INTENSITY = 0.82
SPOT_SHADOW_RADIUS = 3.2
# The filter is a fixed five-tap disk; wider kernels show its pattern instead of a penumbra.
SHADOW_RADIUS_MAX = 4
# Rigs with `softShadows` spread the kernel over the antialiasing passes and can go wider.
SOFT_RADIUS_MAX = 14
SHADOW_NORMAL_BIAS = 0.02
# Share of a soft kernel covered inside one pass, and by the offsets between passes.
SOFT_TAP_SHARE = 0.42
SOFT_RING_SHARE = 0.80
GOLDEN_ANGLE = math.pi * (3 - math.sqrt(5))
KEY_SHADOW_DEFAULT = freeze_data(Obj(intensity=KEY_SHADOW_INTENSITY, angularSize=0.0175))

OFF_POINT = freeze_data(Obj(color=[0, 0, 0], intensity=0, pos=[0, 2, 0], distance=3, decay=2.0))

OFF_SPOT = freeze_data(Obj(color=[0, 0, 0], intensity=0, pos=[0, 3, 0], target=[0, 0, 0], distance=6, angle=0.5,
    penumbra=0.6, decay=2.0))

_tmpWorldPos = T.Vector3()

def point3(v, fallback):
    if not truthy(v):
        return fallback
    if get(v, "isObject3D"):
        v.getWorldPosition(_tmpWorldPos)
        return [_tmpWorldPos.x, _tmpWorldPos.y, _tmpWorldPos.z]
    if get(v, "isVector3"):
        return [v.x, v.y, v.z]
    return [v[0], v[1], v[2]]

def colour(v):
    return lin(v) if isinstance(v, str) else v

def createMotivatedLight(opts=undefined):
    """Pure helper returning a synchronized `{ spot, point, beam }` descriptor
    anchored to one exact physical source (`from`) and target (`to`), tying
    fixture glow, directional shadow-casting spotlight, and volumetric light
    path cleanly to the same 3D emitter.
    """
    opts = default(opts, Obj())
    from_ = opts["from"]
    if from_ is undefined:
        from_ = [0, 3, 0]
    to = opts.to
    if to is undefined:
        to = [0, 0, 0]
    color = opts.color
    if color is undefined:
        color = "#E6C493"
    intensity = opts.intensity
    if intensity is undefined:
        intensity = 12
    distance = opts.distance
    if distance is undefined:
        distance = undefined
    angle = opts.angle
    if angle is undefined:
        angle = 0.46
    penumbra = opts.penumbra
    if penumbra is undefined:
        penumbra = 0.78
    beamRadius = opts.beamRadius
    if beamRadius is undefined:
        beamRadius = undefined
    beamTopRadius = opts.beamTopRadius
    if beamTopRadius is undefined:
        beamTopRadius = 0.18
    beamAlpha = opts.beamAlpha
    if beamAlpha is undefined:
        beamAlpha = 0.9
    pointIntensity = opts.pointIntensity
    if pointIntensity is undefined:
        pointIntensity = undefined
    pointDistance = opts.pointDistance
    if pointDistance is undefined:
        pointDistance = undefined
    decay = opts.decay
    if decay is undefined:
        decay = 2.0
    src = point3(from_, [0, 3, 0])
    dst = point3(to, [0, 0, 0])
    span = math.hypot(dst[0] - src[0], dst[1] - src[1], dst[2] - src[2])
    resolvedDistance = max(2.5, span * 1.45) if nil(distance) else distance
    resolvedBeamRadius = clamp(span * math.tan(clamp(angle, 0.08, 1.35)) * 0.72, 0.22,
        1.6) if nil(beamRadius) else beamRadius
    resolvedTopRadius = clamp(beamTopRadius, 0.02, max(0.02, resolvedBeamRadius * 1.5))
    resolvedPointIntensity = default(pointIntensity, intensity * 0.26)
    resolvedPointDistance = clamp(resolvedDistance * 0.65, 1.8, 5.5) if nil(pointDistance) else pointDistance
    resolvedColor = [color[0], color[1], color[2]] if isinstance(color, list) else color

    return Obj(spot=Obj(pos=[src[0], src[1], src[2]], target=[dst[0], dst[1], dst[2]], color=resolvedColor,
        intensity=intensity, distance=resolvedDistance, angle=angle, penumbra=penumbra, decay=decay),
        point=Obj(pos=[src[0], src[1], src[2]], color=resolvedColor, intensity=resolvedPointIntensity,
        distance=resolvedPointDistance, decay=decay), beam=Obj({"from": [src[0], src[1], src[2]], "to": [dst[0], dst[1],
        dst[2]], "radius": resolvedBeamRadius, "topRadius": resolvedTopRadius, "alpha": beamAlpha,
        "color": resolvedColor}))

def composeLighting(moodName, extras=undefined):
    """Composes a full 13-slot lighting and FX state from a mood preset and world
    practical anchors. Call after the active world has positioned its props.
    """
    if extras is undefined:
        extras = Obj()
    base = MOODS[moodName] if isinstance(moodName, str) else moodName
    if not base:
        raise RangeError(f"composeLighting: unknown mood \"{text(moodName)}\"")

    motivated = extras.motivated or []
    rawPoints = [*(extras.points if truthy(extras.points) else []), *[v for v in [get(m,
        "point") for m in motivated] if truthy(v)]]
    rawSpots = [*(extras.spots if truthy(extras.spots) else []), *[v for v in [get(m,
        "spot") for m in motivated] if truthy(v)]]
    rawBeams = [*(extras.beams if truthy(extras.beams) else []), *[v for v in [get(m,
        "beam") for m in motivated] if truthy(v)]]

    points = [Obj(color=colour(p.color) or base.practical.color, intensity=base.practical.intensity if nil(p.intensity)
        else p.intensity, pos=point3(p.anchor or p.pos, OFF_POINT.pos), distance=base.practical.distance
        if nil(p.distance) else p.distance, decay=base.practical.decay if nil(p.decay) else p.decay) for p in rawPoints]

    spots = [merge(Obj(color=colour(s.color) or base.practical.color, intensity=default(s.intensity, 8),
        pos=point3(s.anchor or s.pos, OFF_SPOT.pos), target=point3(s.target, OFF_SPOT.target),
        distance=default(s.distance, 6), angle=default(s.angle, 0.5), penumbra=default(s.penumbra, 0.6),
        decay=default(s.decay, 2.0)), Obj() if s.shadowRadius is undefined else Obj(shadowRadius=s.shadowRadius))
        for s in rawSpots]

    spotCap = max(LIGHT_SLOTS.spot, min(SPOT_SLOTS_MAX, len(spots))) if nil(got := extras.maxSpots
        if nil(extras.shadowSpots) else extras.shadowSpots) else got
    if not is_integer(spotCap) or spotCap < 0 or spotCap > SPOT_SLOTS_MAX:
        raise RangeError(f"composeLighting: shadowSpots must be an integer in [0, {SPOT_SLOTS_MAX}]")
    if len(points) > LIGHT_SLOTS.point or len(spots) > spotCap:
        raise RangeError(f"composeLighting: at most {text(LIGHT_SLOTS.point)} point and {text(spotCap)} spot lights fit the fixed pool")
    while len(points) < LIGHT_SLOTS.point:
        push(points, OFF_POINT)
    while len(spots) < spotCap:
        push(spots, OFF_SPOT)

    def fn(b):
        radius = default(b.radius, 1)
        topRadius = default(b.topRatio, 0.18) * radius if nil(b.topRadius) else b.topRadius
        return Obj({"from": point3(b["from"], [0, 3, 0]), "to": point3(b.to, [0, 0, 0]), "radius": radius,
            "topRadius": topRadius, "alpha": default(b.alpha, 1) * base.air.beam, "color": colour(b.color)
            or base.practical.color})
    beams = [fn(v) for v in slice_of(rawBeams, 0, FX_SLOTS.beams)]

    ribbons = [Obj(origin=point3(r.anchor or r.origin, [0, 0, 0]), height=default(r.height, 0.32),
        width=default(r.width, 0.022), alpha=default(r.alpha, 1) * base.air.ribbon, seed=default(r.seed, i)) for i,
        r in enumerate(slice_of(extras.ribbons or [], 0, FX_SLOTS.ribbons))]

    # Opt-in channels appear only when asked for, so authored states keep their exact shape.
    keyShadow = base.keyShadow if nil(extras.keyShadow) else extras.keyShadow
    optional = Obj()
    if truthy(extras.areas):
        optional.areas = extras.areas
    if keyShadow:
        optional.keyShadow = keyShadow
    if extras.atmosphere:
        optional.atmosphere = extras.atmosphere
    if truthy(extras.shafts):
        optional.shafts = extras.shafts

    return merge(Obj(mood=base.label, hemi=merge(base.hemi, extras.hemi or Obj()), dirs=[merge(base.key,
        extras.key or Obj()), merge(base.fill, extras.fill or Obj())], points=points, spots=spots, beams=beams,
        ribbons=ribbons, shadowSpan=default(extras.shadowSpan, 7)), optional)

def glideLighting(a=undefined, b=undefined, u=undefined, *_):
    """Perceptually crossfades two lighting states through OKLab. Inactive lights
    fade in place rather than drifting across the room.
    """
    w = clamp(u)
    if w <= 0:
        return a
    if w >= 1:
        return b
    def v3(p, q=undefined):
        return [lerp(p[0], q[0], w), lerp(p[1], q[1], w), lerp(p[2], q[2], w)]
    def place(p=undefined, q=undefined, key=undefined, *_):
        return q[key] if p.intensity <= 0 else p[key] if q.intensity <= 0 else v3(p[key], q[key])
    def tint(p, q, *_):
        return q.color if p.intensity <= 0 else p.color if q.intensity <= 0 else mixOklab(p.color, q.color, w)
    def dir(p=undefined, q=undefined, *_):
        d = v3(p.dir, q.dir)
        len_ = got if truthy(got := math.hypot(d[0], d[1], d[2])) else 1
        return [d[0] / len_, d[1] / len_, d[2] / len_]
    def pair(list_, other=undefined, off=undefined, fn=undefined):
        return [fn(at(list_, i) or merge(off, at(other, i) or Obj(), intensity=0, alpha=0), at(other, i) or merge(off,
            at(list_, i) or Obj(), intensity=0, alpha=0)) for i in irange(max(length(list_), length(other)))]

    optional = Obj()
    if truthy(a.areas) or truthy(b.areas):
        def dark(q):
            return merge(q, intensity=0)
        p = a.areas if truthy(a.areas) else []
        q = b.areas if truthy(b.areas) else []
        def fn(_, i):
            from_ = at(p, i) or dark(at(q, i))
            to = at(q, i) or dark(at(p, i))
            return Obj(color=tint(from_, to), intensity=lerp(from_.intensity, to.intensity, w), pos=place(from_, to,
                "pos"), target=place(from_, to, "target"), width=to.width if from_.intensity <= 0 else from_.width
                if to.intensity <= 0 else lerp(from_.width, to.width, w), height=to.height if from_.intensity <= 0
                else from_.height if to.intensity <= 0 else lerp(from_.height, to.height, w))
        optional.areas = [fn(undefined, i) for i in irange(max(length(p), length(q)))]
    if a.keyShadow or b.keyShadow:
        p_2 = a.keyShadow or KEY_SHADOW_DEFAULT
        q_2 = b.keyShadow or KEY_SHADOW_DEFAULT
        optional.keyShadow = Obj(intensity=lerp(p_2.intensity, q_2.intensity, w), angularSize=lerp(p_2.angularSize,
            q_2.angularSize, w))
    if truthy(a.shafts) or truthy(b.shafts):
        p_3 = a.shafts if truthy(a.shafts) else []
        q_3 = b.shafts if truthy(b.shafts) else []
        optional.shafts = [_window_light.blendShaft(at(p_3, i), at(q_3, i), w) for i in irange(max(length(p_3),
            length(q_3)))]
    if a.atmosphere or b.atmosphere:
        optional.atmosphere = _atmosphere.blendAtmosphere(a.atmosphere, b.atmosphere, w)

    def fn_2(p, i):
        q = b.points[i]
        return Obj(color=tint(p, q), intensity=lerp(p.intensity, q.intensity, w), pos=place(p, q, "pos"),
            distance=lerp(p.distance, q.distance, w), decay=lerp(p.decay, q.decay, w))
    def fn_3(_, i):
        p = at(a.spots, i) or OFF_SPOT
        q = at(b.spots, i) or OFF_SPOT
        return merge(Obj(color=tint(p, q), intensity=lerp(p.intensity, q.intensity, w), pos=place(p, q, "pos"),
            target=place(p, q, "target"), distance=lerp(p.distance, q.distance, w), angle=lerp(p.angle, q.angle, w),
            penumbra=lerp(p.penumbra, q.penumbra, w), decay=lerp(p.decay, q.decay, w)),
            Obj() if p.shadowRadius is undefined and q.shadowRadius is undefined
            else Obj(shadowRadius=lerp(default(p.shadowRadius, SPOT_SHADOW_RADIUS), default(q.shadowRadius,
            SPOT_SHADOW_RADIUS), w)))
    return merge(Obj(mood=a.mood if w < 0.5 else b.mood, hemi=Obj(sky=mixOklab(a.hemi.sky, b.hemi.sky, w),
        ground=mixOklab(a.hemi.ground, b.hemi.ground, w), intensity=lerp(a.hemi.intensity, b.hemi.intensity, w)),
        dirs=[Obj(color=mixOklab(p.color, b.dirs[i].color, w), intensity=lerp(p.intensity, b.dirs[i].intensity, w),
        dir=dir(p, b.dirs[i])) for i, p in enumerate(a.dirs)], points=map_with(a.points, fn_2), spots=[fn_3(undefined,
        i) for i in range(max(length(a.spots), length(b.spots)))], beams=pair(a.beams, b.beams, Obj({"from": [0, 3, 0],
        "to": [0, 0, 0], "radius": 1, "topRadius": 0.18, "color": [0, 0, 0]}), lambda p, q: Obj({"from": v3(p["from"],
        q["from"]), "to": v3(p.to, q.to), "radius": lerp(p.radius, q.radius, w), "topRadius": lerp(0.18 * p.radius
        if nil(p.topRadius) else p.topRadius, 0.18 * q.radius if nil(q.topRadius) else q.topRadius, w),
        "alpha": lerp(p.alpha or 0, q.alpha or 0, w), "color": q.color if (p.alpha or 0) <= 0 else p.color if (q.alpha
        or 0) <= 0 else mixOklab(p.color, q.color, w)})), ribbons=pair(a.ribbons, b.ribbons, Obj(origin=[0, 0, 0],
        height=0.3, width=0.02, seed=0), lambda p, q: Obj(origin=q.origin if (p.alpha or 0) <= 0 else p.origin,
        height=lerp(p.height, q.height, w), width=lerp(p.width, q.width, w), alpha=lerp(p.alpha or 0, q.alpha or 0, w),
        seed=q.seed if (p.alpha or 0) <= 0 else p.seed)), shadowSpan=lerp(a.shadowSpan, b.shadowSpan, w)), optional)

# Taper-aware volumetric light-path vertex shader (for beams) & standard FX vertex shader (for ribbons).
def fxVertex(smoke):
    return f"\nvarying vec2 v;\nvarying float edge;\nvarying vec3 world;\n{"" if smoke else "uniform float uTopRatio;"}\nvoid main() {{\n  {"vec3 pos = position;\n  vec3 nLocal = normal;" if smoke else "float r = mix(1.0, uTopRatio, uv.y);\n  vec3 pos = vec3(position.x * r, position.y, position.z * r);\n  vec3 nLocal = normalize(vec3(normal.x, 1.0 - uTopRatio, normal.z));"}\n  vec4 worldPos = modelMatrix * vec4(pos, 1.0);\n  world = worldPos.xyz;\n  v = uv;\n  vec4 mvPos = viewMatrix * worldPos;\n  vec3 viewDir = projectionMatrix[3][3] > 0.5 ? vec3(0.0, 0.0, 1.0) : normalize(-mvPos.xyz);\n  edge = abs(dot(normalize(normalMatrix * nLocal), viewDir));\n  gl_Position = projectionMatrix * mvPos;\n}}"

# Depth-tested atmospheric scattering shader: source-aperture glow + inverse-distance
# path attenuation + soft cylindrical view-angle falloff + subtle Rayleigh-Mie dust drift.
def fxFragment(smoke):
    return f"\nvarying vec2 v;\nvarying float edge;\nvarying vec3 world;\nuniform float time, alpha, uInvSamples, uDepthSpan;\nuniform sampler2D depthMap;\nuniform vec3 tint;\nuniform vec2 size;\nvoid main() {{\n  float z = texture2D(depthMap, gl_FragCoord.xy / size).x;\n  // Depth-tested against scene geometry only; background canvas remains clean.\n  if (gl_FragCoord.z > z || z >= 1.0) discard;\n  {"float softSide = smoothstep(0.0, 0.35, v.x) * (1.0 - smoothstep(0.65, 1.0, v.x));\n  float softRise = smoothstep(0.0, 0.14, v.y) * pow(max(0.0, 1.0 - v.y), 1.45);\n  float fade = softSide * softRise;\n  vec3 q = world * vec3(5.0, 6.0, 4.0) + vec3(6.0, -16.0, 8.0) * time;\n  float noise = sin(q.x + sin(q.z)) * cos(q.y + 0.67 * cos(q.x)) + 0.32 * sin(q.x + q.z + 1.75 * q.y);\n  gl_FragColor = vec4(tint, fade * alpha * (1.0 + 0.22 * noise) * uInvSamples);" if smoke else "float softDepth = smoothstep(0.0, 1.0, clamp(uDepthSpan * (z - gl_FragCoord.z) / 0.85, 0.0, 1.0));\n  float softEdge = pow(smoothstep(0.08, 0.96, edge), 2.35);\n  float sourceEntry = smoothstep(1.0, 0.94, v.y);\n  float invDist = pow(clamp(v.y, 0.0, 1.0), 1.35);\n  float targetFade = smoothstep(0.0, 0.16, v.y);\n  float fade = softDepth * softEdge * sourceEntry * invDist * targetFade;\n  vec3 q = world * vec3(3.4, 4.2, 3.0) + vec3(1.8, -4.5, 2.2) * time;\n  float dustA = sin(q.x + 0.7 * sin(q.z * 1.15)) * cos(q.y + 0.65 * cos(q.x * 0.9));\n  float dustB = sin(q.x * 1.9 - q.z * 1.4 + 1.65 * q.y);\n  float noise = 0.68 * dustA + 0.32 * dustB;\n  gl_FragColor = vec4(tint, fade * alpha * (1.0 + 0.14 * noise) * uInvSamples);"}\n}}"

def createLightingRig(opts=undefined):
    """Creates the fixed-slot 13-light rig and depth-tested FX layer.
    Add `rig.group` to the main scene once; `rig.fx.scene` is rendered additively
    by the render pipeline against the resolved depth texture.

    Opt-in, fixed for the life of the rig: `areaLights` adds up to four unshadowed
    rectangular lights driven by `state.areas`, and `atmosphere: true` lets the pipeline
    apply `state.atmosphere`; `atmosphere: { banks: 1..4 }` also reserves fog banks. `shafts` adds up to two window shafts driven by `state.shafts`.
    `softShadows: true` gives each antialiasing pass its own shadow-kernel offset, which
    averages out the filter's per-pixel pattern and allows wide penumbrae from large, close
    sources. `shadowMapSize` sets the square key resolution. Optional `shadowMapping` fields:
      spotMapSize (2048), keyBias / spotBias in normalized depth, keyNormalBias /
      spotNormalBias in metres (overrides automatic soft bias), softness (1, zero
      for sharp edges), contactGap (1.2 m reference gap for angular key shadows).
      stable (false) aligns the light-space grid and centres multi-pass filtering.
    """
    shadows, shadowMapSize, shadowMapping, areaLights, atmosphere, shafts, softShadows, shadowSpots = fields(opts,
        shadows=True, shadowMapSize=SHADOW_MAP_SIZE, shadowMapping=undefined, areaLights=0, atmosphere=False, shafts=0,
        softShadows=False, shadowSpots=undefined)
    if shadowSpots is undefined:
        shadowSpots = LIGHT_SLOTS.spot
    mapping = shadowOptions(shadowMapSize, shadowMapping)
    if not is_integer(shadowSpots) or shadowSpots < 0 or shadowSpots > SPOT_SLOTS_MAX:
        raise RangeError(f"createLightingRig: shadowSpots must be an integer in [0, {SPOT_SLOTS_MAX}]")
    group = T.Group()
    group.name = "LightingRig"

    hemi = T.HemisphereLight(0xffffff, 0x444444, 0.3)
    dirs = [T.DirectionalLight(0xffffff, 0.3), T.DirectionalLight(0xffffff, 0.2)]
    points = [T.PointLight(0xffffff, 0, 3, 2.0) for _ in irange(LIGHT_SLOTS.point)]
    spots = [T.SpotLight(0xffffff, 0, 6, 0.5, 0.6, 2.0) for _ in irange(shadowSpots)]

    hemi.name = "hemi"
    for i, l in enumerate(dirs):
        l.name = f"dir.{text(i)}"
        group.add(l, l.target)
    for i, l in enumerate(points):
        l.name = f"point.{text(i)}"
    for i, l in enumerate(spots):
        l.name = f"spot.{text(i)}"
        group.add(l.target)
    group.add(hemi, *points, *spots)
    areas = createAreaLightPool(areaLights)
    if len(areas):
        group.add(*areas)

    # Constant shadow flags for zero mid-render PSO recompiles: key dir + BOTH practical spots.
    key = dirs[0]
    key.castShadow = shadows
    key.shadow.mapSize.set(shadowMapSize, shadowMapSize)
    key.shadow.bias = mapping.keyBias
    key.shadow.normalBias = default(mapping.keyNormalBias, 0.022)
    key.shadow.radius = KEY_SHADOW_RADIUS
    key.shadow.intensity = KEY_SHADOW_INTENSITY
    key.shadow.camera.near = 0.1
    key.shadow.camera.far = 48

    for sp in spots:
        sp.castShadow = shadows
        sp.shadow.mapSize.set(mapping.spotMapSize, mapping.spotMapSize)
        sp.shadow.bias = mapping.spotBias
        sp.shadow.normalBias = default(mapping.spotNormalBias, SHADOW_NORMAL_BIAS)
        sp.shadow.radius = SPOT_SHADOW_RADIUS
        sp.shadow.intensity = 0.85
        sp.shadow.camera.near = 0.15

    fxScene = T.Scene()
    uniformsShared = Obj(depthMap=Obj(value=None), size=Obj(value=T.Vector2(1, 1)), uInvSamples=Obj(value=1),
        uDepthSpan=Obj(value=59.9))

    def fxMaterial(smoke):
        return T.ShaderMaterial(Obj(depthWrite=False, depthTest=False, transparent=True,
            side=T.DoubleSide if smoke else T.FrontSide, blending=T.AdditiveBlending,
            uniforms=merge(Obj(alpha=Obj(value=0), time=Obj(value=0), tint=Obj(value=T.Color(0, 0, 0))),
            Obj() if smoke else Obj(uTopRatio=Obj(value=0.18)), uniformsShared), vertexShader=fxVertex(smoke),
            fragmentShader=fxFragment(smoke)))

    def fn(_, i):
        mesh = T.Mesh(T.CylinderGeometry(1, 1, 1, 48, 16, True), fxMaterial(False))
        mesh.name = f"beam.{text(i)}"
        mesh.frustumCulled = False
        fxScene.add(mesh)
        return mesh
    beams = [fn(undefined, i) for i in irange(FX_SLOTS.beams)]

    RIBBON_SEGS = 24
    def fn_2(_, i):
        mesh = T.Mesh(T.PlaneGeometry(1, 1, 1, RIBBON_SEGS), fxMaterial(True))
        mesh.name = f"ribbon.{text(i)}"
        mesh.frustumCulled = False
        fxScene.add(mesh)
        return mesh
    ribbons = [fn_2(undefined, i) for i in irange(FX_SLOTS.ribbons)]

    shaftPool = _window_light.createShaftPool(shafts, uniformsShared)
    if len(shaftPool):
        fxScene.add(*shaftPool)

    up = T.Vector3(0, 1, 0)
    a = T.Vector3()
    b = T.Vector3()
    d = T.Vector3()
    x = T.Vector3()
    y = T.Vector3()
    current = None

    def apply(state, opts=undefined, *_):
        nonlocal current
        focus, tLocal = fields(opts, focus=[0, 1, 0], tLocal=0)
        current = state
        hemi.color.setRGB(*state.hemi.sky)
        hemi.groundColor.setRGB(*state.hemi.ground)
        hemi.intensity = state.hemi.intensity

        # Texel-snapped camera-tracking shadow frustum eliminates edge shimmer during pans.
        span = state.shadowSpan
        if not is_finite(span) or span <= 0:
            raise RangeError("shadowSpan must be finite and positive")
        texel = div(2 * span, key.shadow.mapSize.x)

        for i, light in enumerate(dirs):
            s = state.dirs[i]
            light.color.setRGB(*s.color)
            light.intensity = s.intensity
            d.set(*s.dir).normalize()
            a.set(*focus)
            if i == 0:
                cam = light.shadow.camera
                if mapping.stable:
                    orientShadowCamera(cam, d)
                    snapShadowTarget(a, cam, d, texel, x)
                else:
                    x.crossVectors(b.set(1, 0, 0) if abs(d.y) > 0.99 else up, d).normalize()
                    y.crossVectors(d, x)
                    fx = a.dot(x)
                    fy = a.dot(y)
                    a.addScaledVector(x, iround(div(fx, texel)) * texel - fx).addScaledVector(y, iround(div(fy,
                        texel)) * texel - fy)
                cam.left = -span
                cam.right = span
                cam.top = span
                cam.bottom = -span
                # Keep large objects inside the directional shadow volume on long shots.
                cam.far = max(48, 2.5 * span + 4)
                cam.updateProjectionMatrix()
            light.target.position.copy(a)
            light.position.copy(a).addScaledVector(d, max(22, 1.25 * span) if i == 0 else 22)

        # Approximate half the penumbra at a representative receiver gap, in texels.
        ks = state.keyShadow
        keyRadius = div(0.5 * mapping.contactGap * (KEY_SHADOW_DEFAULT.angularSize if nil(ks.angularSize)
            else ks.angularSize), texel) if ks else KEY_SHADOW_RADIUS
        key.shadow.intensity = default(get(ks, "intensity"), KEY_SHADOW_INTENSITY)
        setFilter(0, keyRadius, texel, mapping.keyNormalBias)

        for i in range(len(areas)):
            light = areas[i]
            s = at(state.areas, i) if truthy(state.areas) else None
            if not s or not s.intensity > 0:
                light.intensity = 0
                continue
            light.color.setRGB(s.color[0], s.color[1], s.color[2])
            light.intensity = s.intensity
            light.width = s.width
            light.height = s.height
            light.position.set(s.pos[0], s.pos[1], s.pos[2])
            light.lookAt(s.target[0], s.target[1], s.target[2])

        for i, light in enumerate(points):
            s = state.points[i]
            light.color.setRGB(*s.color)
            light.intensity = s.intensity
            light.distance = s.distance
            light.decay = s.decay
            light.position.set(*s.pos)

        for i, light in enumerate(spots):
            s = at(state.spots, i) or OFF_SPOT
            light.color.setRGB(*s.color)
            light.intensity = s.intensity
            light.distance = s.distance
            light.decay = s.decay
            light.angle = s.angle
            light.penumbra = s.penumbra
            light.position.set(*s.pos)
            light.target.position.set(*s.target)
            if mapping.stable:
                orientShadowCamera(light.shadow.camera, d.subVectors(light.position, light.target.position).normalize())
            spotTexel = div(2 * light.position.distanceTo(light.target.position) * math.tan(light.angle),
                light.shadow.mapSize.x) if softShadows else 0
            setFilter(i + 1, default(s.shadowRadius, SPOT_SHADOW_RADIUS), spotTexel, mapping.spotNormalBias)

        for i in range(len(shaftPool)):
            _window_light.applyShaft(shaftPool[i], at(state.shafts, i) if truthy(state.shafts) else None)

        for i, mesh in enumerate(beams):
            s = at(state.beams, i)
            u = mesh.material.uniforms
            mesh.visible = bool(s and s.alpha > 1e-5)
            u.alpha.value = s.alpha if s else 0
            u.time.value = 0.06 * tLocal
            if not mesh.visible:
                continue
            a.set(*s["from"])
            b.set(*s.to)
            d.subVectors(a, b)
            len_ = d.length()
            if len_ < 1e-5:
                mesh.visible = False
                u.alpha.value = 0
                continue
            radius = max(1e-4, s.radius)
            topRadius = default(s.topRadius, 0.18 * radius)
            u.uTopRatio.value = clamp(topRadius / radius, 0.02, 2.0)
            u.tint.value.setRGB(*s.color)
            mesh.position.lerpVectors(b, a, 0.5)
            mesh.scale.set(radius, len_, radius)
            mesh.quaternion.setFromUnitVectors(up, d.normalize())

        for i, mesh in enumerate(ribbons):
            s = at(state.ribbons, i)
            u = mesh.material.uniforms
            pos = mesh.geometry.attributes.position
            mesh.visible = bool(s and s.alpha > 1e-5)
            u.alpha.value = s.alpha if s else 0
            u.time.value = 0.05 * tLocal
            if not mesh.visible:
                continue
            u.tint.value.setRGB(0.9, 0.886, 0.855)
            for k in range(RIBBON_SEGS + 1):
                rise = 1 - div(k, RIBBON_SEGS)
                drift = rise * (0.028 * math.sin(6.5 * rise - 0.92 * tLocal + s.seed * 1.7) + 0.016 * math.cos(11 * rise
                    - 1.47 * tLocal + s.seed * 2.9))
                half = s.width * (0.28 + 1.05 * rise)
                for side in range(1 + 1):
                    dx = drift + (2 * side - 1) * half
                    pos.setXYZ(2 * k + side, s.origin[0] + dx, s.origin[1] + s.height * rise, s.origin[2] - dx * 0.5)
            pos.needsUpdate = True

        group.updateMatrixWorld(True)
        fxScene.updateMatrixWorld(True)
        return state

    shadowLights = [key, *spots]
    softRadius = [0] * len(shadowLights)

    def setFilter(i, wanted, texel, normalBias):
        shadow = shadowLights[i].shadow
        min_ = mapping.contactGap > 0 if i == 0 else softShadows
        width = max(1 if min_ else 0, wanted) * mapping.softness
        if not softShadows:
            shadow.radius = min(width, SHADOW_RADIUS_MAX)
            return
        # Wide kernels need a proportional normal offset on grazing surfaces.
        wide = min(width, SOFT_RADIUS_MAX)
        shadow.radius = SOFT_TAP_SHARE * wide
        shadow.normalBias = clamp(0.7 * wide * texel, SHADOW_NORMAL_BIAS, 0.05) if nil(normalBias) else normalBias
        softRadius[i] = div(SOFT_RING_SHARE * wide, shadow.mapSize.x)

    softBase = [T.Matrix4() for _ in range(len(shadowLights))]
    hasSoftBase = [False] * len(shadowLights)
    syncedByHook = [False] * len(shadowLights)
    jitterPass = 0
    jitterCount = 1
    jitterApplied = False
    disk = undefined

    def applyShadowJitter(i, matrix, pass_, count):
        nonlocal disk
        if pass_ <= 0 or pass_ >= count or at(softRadius, i) == 0:
            return
        du = dv = undefined
        if mapping.stable:
            if (undefined if nil(disk) else len(disk)) != 2 * count:
                disk = centeredDisk(count, GOLDEN_ANGLE)
            du = softRadius[i] * disk[2 * pass_]
            dv = softRadius[i] * disk[2 * pass_ + 1]
        else:
            r = softRadius[i] * math.sqrt(div(pass_, count - 1))
            du = r * math.cos(pass_ * GOLDEN_ANGLE)
            dv = r * math.sin(pass_ * GOLDEN_ANGLE)
        e = matrix.elements
        for c in range(0, 16, 4):
            e[c] += du * e[c + 3]
            e[c + 1] += dv * e[c + 3]

    # Keep soft-shadow lookup jitter active even when a pass redraws the shadow map
    # (e.g. moving frames under shutter motion blur or `shadowCaching: false`):
    # Three.js calls `shadow.updateMatrices()` before rendering the depth map (which
    # uses `shadow.camera`, not `shadow.matrix`) and before `setupLights()` binds
    # `shadow.matrix` for the main scene lookup.
    if softShadows:
        for i_2 in range(len(shadowLights)):
            shadow = shadowLights[i_2].shadow
            if not shadow or not callable(get(shadow, "updateMatrices")):
                continue
            origUpdate = get(shadow, "updateMatrices")
            def updateMatrices(light=undefined, cam=undefined, *_, origUpdate=origUpdate, i_2=i_2, shadow=shadow):
                nonlocal jitterApplied
                origUpdate(light, cam)
                softBase[i_2].copy(get(shadow, "matrix"))
                hasSoftBase[i_2] = True
                syncedByHook[i_2] = True
                if shadowLights[i_2].intensity > 0 and jitterPass > 0 and jitterPass < jitterCount:
                    applyShadowJitter(i_2, get(shadow, "matrix"), jitterPass, jitterCount)
                    jitterApplied = True
            shadow.updateMatrices = updateMatrices

    def jitterShadows(pass_=undefined, count=undefined, opts=undefined, *_):
        """Shifts every shadow lookup for antialiasing pass `pass` of `count`; pass 0 is centred
        because it may redraw the maps. Pass `{ rebase: true }` (or `{ ifUnrebased: true }`
        after a shadow redraw on renderers that do not invoke `shadow.updateMatrices`) to
        refresh `softBase`. Call with `pass === count` to restore the base matrices.
        """
        nonlocal jitterPass, jitterCount, jitterApplied
        rebase, ifUnrebased = fields(opts, rebase=False, ifUnrebased=False)
        if not softShadows:
            return
        if ifUnrebased:
            for i in range(len(shadowLights)):
                src = shadowLights[i]
                shadow, intensity = src.shadow, src.intensity
                if shadow and intensity > 0 and not at(syncedByHook, i):
                    softBase[i].copy(shadow.matrix)
                    hasSoftBase[i] = True
                syncedByHook[i] = False
            return
        jitterPass = pass_ if pass_ > 0 and pass_ < count else 0
        jitterCount = count
        if pass_ == 0 and not rebase:
            if jitterApplied:
                for i in range(len(shadowLights)):
                    src_2 = shadowLights[i]
                    shadow, intensity = src_2.shadow, src_2.intensity
                    if not shadow or not intensity > 0 or not at(hasSoftBase, i):
                        continue
                    shadow.matrix.copy(softBase[i])
                jitterApplied = False
            js_fill(syncedByHook, False)
            return
        for i in range(len(shadowLights)):
            src_3 = shadowLights[i]
            shadow, intensity = src_3.shadow, src_3.intensity
            if not shadow or not intensity > 0:
                continue
            if rebase or not at(hasSoftBase, i) or pass_ == 1 and not at(syncedByHook, i):
                softBase[i].copy(shadow.matrix)
                hasSoftBase[i] = True
            shadow.matrix.copy(softBase[i])
            if jitterPass > 0:
                applyShadowJitter(i, shadow.matrix, jitterPass, jitterCount)
            syncedByHook[i] = False
        jitterApplied = jitterPass > 0

    def bindDepth(depthTexture=undefined, width=undefined, height=undefined, samples=undefined, depthSpan=undefined,
            *_):
        uniformsShared.depthMap.value = depthTexture
        uniformsShared.size.value.set(width, height)
        uniformsShared.uInvSamples.value = div(1, samples)
        uniformsShared.uDepthSpan.value = depthSpan

    def updateDepthSpan(depthSpan=undefined, *_):
        uniformsShared.uDepthSpan.value = depthSpan

    def mixProjection(digest, shadow):
        cam = shadow.camera
        digest.mix(shadow.mapSize.x)
        digest.mix(shadow.mapSize.y)
        digest.mix(cam.up.x)
        digest.mix(cam.up.y)
        digest.mix(cam.up.z)
        digest.mix(cam.zoom)
        digest.mix(cam.near)

    def mixShadowInto(digest, *_):
        cam = key.shadow.camera
        # A depth map depends on pose and frustum, never on brightness or colour. Hashing only
        # whether a light is lit lets flames flicker without redrawing shadow maps.
        digest.mix(1 if key.castShadow else 0)
        digest.mix(1 if key.intensity > 0 else 0)
        digest.mix(key.position.x)
        digest.mix(key.position.y)
        digest.mix(key.position.z)
        digest.mix(key.target.position.x)
        digest.mix(key.target.position.y)
        digest.mix(key.target.position.z)
        digest.mix(cam.left)
        digest.mix(cam.right)
        digest.mix(cam.top)
        digest.mix(cam.bottom)
        mixProjection(digest, key.shadow)
        digest.mix(cam.far)

        for sp in spots:
            digest.mix(1 if sp.castShadow else 0)
            digest.mix(1 if sp.intensity > 0 else 0)
            if sp.intensity > 0:
                digest.mix(sp.position.x)
                digest.mix(sp.position.y)
                digest.mix(sp.position.z)
                digest.mix(sp.target.position.x)
                digest.mix(sp.target.position.y)
                digest.mix(sp.target.position.z)
                digest.mix(sp.angle)
                digest.mix(sp.distance)
                mixProjection(digest, sp.shadow)
                digest.mix(sp.shadow.focus)
                digest.mix(default(sp.shadow.aspect, 1))
                if not sp.distance:
                    digest.mix(sp.shadow.camera.far)

    def mixInto(digest, *_):
        digest.mix(hemi.intensity)
        for c in [hemi.color, hemi.groundColor]:
            digest.mix(c.r)
            digest.mix(c.g)
            digest.mix(c.b)
        for light in [*dirs, *points, *spots]:
            digest.mix(light.intensity)
            digest.mix(light.color.r)
            digest.mix(light.color.g)
            digest.mix(light.color.b)
            digest.mix(light.position.x)
            digest.mix(light.position.y)
            digest.mix(light.position.z)
            if truthy(light.target):
                digest.mix(light.target.position.x)
                digest.mix(light.target.position.y)
                digest.mix(light.target.position.z)
            if get(light, "isSpotLight"):
                digest.mix(light.angle)
                digest.mix(light.penumbra)
            if light.distance is not undefined:
                digest.mix(light.distance)
        for light in areas:
            digest.mix(light.intensity)
            if not light.intensity > 0:
                continue
            digest.mix(light.color.r)
            digest.mix(light.color.g)
            digest.mix(light.color.b)
            digest.mix(light.width)
            digest.mix(light.height)
            digest.mixArray(light.matrixWorld.elements)
        if get(current, "keyShadow"):
            digest.mix(key.shadow.intensity)
            digest.mix(key.shadow.radius)
        if shadowMapping or shadowMapSize != SHADOW_MAP_SIZE:
            for item in shadowLights:
                shadow = item.shadow
                digest.mix(shadow.mapSize.x)
                digest.mix(shadow.bias)
                digest.mix(shadow.normalBias)
                digest.mix(shadow.radius)
            digest.mix(1 if mapping.stable else 0)
            digest.mix(1 if softShadows else 0)
        for mesh in shaftPool:
            u = mesh.material.uniforms
            digest.mix(u.uAlpha.value)
            if not mesh.visible:
                continue
            for v in [u.uOrigin.value, u.uDir.value]:
                digest.mixArray([v.x, v.y, v.z])
            digest.mix(u.uReach.value)
        if get(current, "atmosphere"):
            air = current.atmosphere
            digest.mixArray(air.extinction)
            digest.mixArray(air.airlight)
            digest.mix(air.scaleHeight)
            digest.mix(air.distanceScale)
            if truthy(air.banks):
                for b in air.banks:
                    digest.mixArray(b.pos)
                    digest.mix(b.density)
        for mesh in [*beams, *ribbons]:
            digest.mix(1 if mesh.visible else 0)
            digest.mix(mesh.material.uniforms.alpha.value)
            digest.mix(mesh.material.uniforms.time.value)
            if not mesh.visible:
                continue
            tint = mesh.material.uniforms.tint.value
            digest.mix(tint.r)
            digest.mix(tint.g)
            digest.mix(tint.b)
            if mesh.material.uniforms.uTopRatio:
                digest.mix(mesh.material.uniforms.uTopRatio.value)
            for v in mesh.matrixWorld.elements:
                digest.mix(v)
            arr = mesh.geometry.attributes.position.array
            if mesh.name.startswith("ribbon"):
                for k in range(0, len(arr), 3):
                    digest.mix(arr[k])

    def state(*_):
        return current
    return with_getters(Obj(group=group, hemi=hemi, dirs=dirs, points=points, spots=spots, areas=areas,
        hasAtmosphere=atmosphere, fogBanks=max(0, min(_atmosphere.FOG_BANK_SLOTS, iround(default(get(atmosphere,
        "banks"), 0)))), softShadows=softShadows, jitterShadows=jitterShadows, key=key, fx=Obj(scene=fxScene,
        beams=beams, ribbons=ribbons, shafts=shaftPool), apply=apply, bindDepth=bindDepth,
        updateDepthSpan=updateDepthSpan, mixShadowInto=mixShadowInto, mixInto=mixInto, glide=glideLighting,
        state=undefined, counts=lambda *_: merge(Obj(hemi=1, dir=len(dirs), point=len(points), spot=len(spots)),
        Obj(area=len(areas)) if len(areas) else Obj(), lightsInScene=1 + len(dirs) + len(points) + len(spots)
        + len(areas))), state=state)

