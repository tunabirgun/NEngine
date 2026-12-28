# SPDX-License-Identifier: MIT
# Translated from src/core/window_light.js. Do not edit.
"""NEngine Window Light: Mullioned Shafts & Soft Skylight (Opt-In)

A window admits two lights. The sun or moon arrives as parallel rays and draws the panes
as a shaft through the air; the sky arrives as a broad panel. `createWindowLight` turns a
window opening and a daylight state into rig channels for both.

The shaft is the sunlit volume itself: the opening extruded along the light direction and
integrated along each view ray, so mullions leave dark planes in it and its brightness
falls with distance. It is analytic and frame-pure, with no noise. Furniture does not
carve the shaft; scene depth only ends it.
"""
import math
from ..js import (Obj, RangeError, default, div, fields, get, irange, is_integer, length as js_length, merge, text,
    undefined)
from . import light_color as _light_color
from . import atmosphere as _atmosphere
from . import three as T

SHAFT_SLOTS_MAX = 2
SHAFT_STEPS = 40

SHAFT_VERTEX = "\nuniform vec3 uOrigin, uRight, uUp, uDir;\nuniform vec2 uSize;\nuniform float uLength;\nvarying vec3 vWorld;\nvoid main() {\n  vWorld = uOrigin + uRight * position.x * uSize.x + uUp * position.y * uSize.y + uDir * position.z * uLength;\n  gl_Position = projectionMatrix * viewMatrix * vec4(vWorld, 1.0);\n}"

# Back faces cover every pixel of the volume once; the slab test finds the entry point.
SHAFT_FRAGMENT = f"\nvarying vec3 vWorld;\nuniform vec3 uOrigin, uRight, uUp, uDir, uColor;\nuniform vec2 uSize, uPanes, uBar;\nuniform float uLength, uAlpha, uReach, uSoft, uInvSamples, uDepthSpan;\nuniform sampler2D depthMap;\nuniform vec2 size;\n// Light through one row of panes at u in [0, 1]; bars soften as the penumbra opens.\nfloat panes(float u, float count, float bar, float soft) {{\n  float edge = smoothstep(0.0, soft, u) * smoothstep(0.0, soft, 1.0 - u);\n  float line = 1.0;\n  for (int i = 1; i < 6; i++) {{\n    if (float(i) >= count) break;\n    float d = abs(u - float(i) / count);\n    line *= 1.0 - (bar / max(bar, soft)) * (1.0 - smoothstep(0.5 * bar, 0.5 * bar + soft, d));\n  }}\n  return edge * line;\n}}\nvoid main() {{\n  float sceneZ = texture2D(depthMap, gl_FragCoord.xy / size).x;\n  if (sceneZ >= 1.0) discard;\n  vec3 ray = -vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]);\n  // World to shaft coordinates; the three axes are oblique, so solve with cross products.\n  vec3 ax = uRight * uSize.x, ay = uUp * uSize.y, az = uDir * uLength;\n  float det = dot(ax, cross(ay, az));\n  vec3 q = vWorld - uOrigin;\n  vec3 p = vec3(dot(q, cross(ay, az)), dot(q, cross(az, ax)), dot(q, cross(ax, ay))) / det;\n  vec3 r = vec3(dot(ray, cross(ay, az)), dot(ray, cross(az, ax)), dot(ray, cross(ax, ay))) / det;\n  r += vec3(lessThan(abs(r), vec3(1e-6))) * 1e-6;\n  vec3 lo = (vec3(-0.5, -0.5, 0.0) - p) / r;\n  vec3 hi = (vec3(0.5, 0.5, 1.0) - p) / r;\n  vec3 near3 = min(lo, hi);\n  float t0 = max(max(near3.x, near3.y), near3.z);\n  float t1 = min(0.0, (sceneZ - gl_FragCoord.z) * uDepthSpan);\n  if (t1 <= t0) discard;\n  float sum = 0.0;\n  for (int i = 0; i < {SHAFT_STEPS}; i++) {{\n    float t = mix(t0, t1, (float(i) + 0.5) / {SHAFT_STEPS}.0);\n    vec3 s = p + r * t;\n    float d = clamp(s.z, 0.0, 1.0) * uLength;\n    vec2 soft = (0.012 + uSoft * d) / uSize;\n    float lit = panes(s.x + 0.5, uPanes.x, uBar.x, soft.x) * panes(s.y + 0.5, uPanes.y, uBar.y, soft.y);\n    float reach = 1.0 / (1.0 + (d * d) / (uReach * uReach));\n    sum += lit * reach * smoothstep(1.0, 0.7, s.z);\n  }}\n  gl_FragColor = vec4(uColor, sum * (t1 - t0) / {SHAFT_STEPS}.0 * uAlpha * uInvSamples);\n}}"

def createShaftPool(count, shared):
    """Allocates shaft volumes that share the rig's FX depth uniforms."""
    if not is_integer(count) or count < 0 or count > SHAFT_SLOTS_MAX:
        raise RangeError(f"createShaftPool: count must be an integer in [0, {SHAFT_SLOTS_MAX}] (got {text(count)})")
    def fn(_, i):
        geometry = T.BoxGeometry(1, 1, 1)
        geometry.translate(0, 0, 0.5)
        material = T.ShaderMaterial(Obj(transparent=True, depthWrite=False, depthTest=False, side=T.BackSide,
            blending=T.AdditiveBlending, uniforms=merge(Obj(uOrigin=Obj(value=T.Vector3()),
            uRight=Obj(value=T.Vector3(1, 0, 0)), uUp=Obj(value=T.Vector3(0, 1, 0)), uDir=Obj(value=T.Vector3(0, 0, 1)),
            uColor=Obj(value=T.Color(0, 0, 0)), uSize=Obj(value=T.Vector2(1, 1)), uPanes=Obj(value=T.Vector2(1, 1)),
            uBar=Obj(value=T.Vector2(0, 0)), uLength=Obj(value=1), uAlpha=Obj(value=0), uReach=Obj(value=1),
            uSoft=Obj(value=0.01)), shared), vertexShader=SHAFT_VERTEX, fragmentShader=SHAFT_FRAGMENT))
        material.name = "windowShaft"
        mesh = T.Mesh(geometry, material)
        mesh.name = f"shaft.{text(i)}"
        mesh.frustumCulled = False
        mesh.visible = False
        return mesh
    return [fn(undefined, i) for i in irange(count)]

def applyShaft(mesh, s):
    """Loads one `state.shafts` entry into a pooled volume, or hides it."""
    u = mesh.material.uniforms
    mesh.visible = bool(s and s.alpha > 1e-6)
    u.uAlpha.value = s.alpha if mesh.visible else 0
    if not mesh.visible:
        return
    u.uOrigin.value.set(s.origin[0], s.origin[1], s.origin[2])
    u.uRight.value.set(s.right[0], s.right[1], s.right[2])
    u.uUp.value.set(s.up[0], s.up[1], s.up[2])
    u.uDir.value.set(s.dir[0], s.dir[1], s.dir[2])
    # The box must stay right-handed for its back faces to face away from the camera.
    c = u.uRight.value
    handed = (c.y * s.up[2] - c.z * s.up[1]) * s.dir[0] + (c.z * s.up[0] - c.x * s.up[2]) * s.dir[1] + (c.x * s.up[1]
        - c.y * s.up[0]) * s.dir[2]
    if handed < 0:
        c.negate()
    u.uColor.value.setRGB(s.color[0], s.color[1], s.color[2])
    u.uSize.value.set(s.width, s.height)
    u.uPanes.value.set(s.cols, s.rows)
    u.uBar.value.set(div(s.bar, s.width), div(s.bar, s.height))
    u.uLength.value = js_length(s)
    u.uReach.value = s.reach
    u.uSoft.value = s.softness

def lerp(a=undefined, b=undefined, w=undefined):
    return a + (b - a) * w

def blendShaft(a, b, w):
    """Interpolates two shaft entries; a missing side fades from the other's geometry."""
    from_ = a or merge(b, alpha=0)
    to = b or merge(a, alpha=0)
    def vec(k=undefined, *_):
        return [lerp(v, to[k][i], w) for i, v in enumerate(from_[k])]
    near = from_ if w < 0.5 else to
    out = Obj(cols=near.cols, rows=near.rows)
    for k in ["origin", "right", "up", "dir", "color"]:
        out[k] = vec(k)
    for k in ["width", "height", "bar", "length", "alpha", "reach", "softness"]:
        out[k] = lerp(from_[k], to[k], w)
    return out

def windowOpening(info, opts=undefined):
    """Opening of a room shell's left-hand window, from the shell's `userData.info`. `normal`
    points into the room.
    """
    cols, rows, bar = fields(opts, cols=2, rows=3, bar=0.022)
    w = get(info, "window")
    if not w or not info.width > 0:
        raise RangeError("windowOpening: expected shell info with a window")
    return Obj(center=[-info.width / 2, w.sill + w.h / 2, w.z], right=[0, 0, 1], up=[0, 1, 0], normal=[1, 0, 0],
        width=w.w - 0.08, height=w.h - 0.04, reveal=default(info.wallT, 0.16), cols=cols, rows=rows, bar=bar)

def createWindowLight(opening, opts=undefined):
    """Light a window brings into a room, as `{ areas, spots, shafts }` for `composeLighting`
    (rig created with `areaLights` and `shafts`).

      opening     from `windowOpening`, or `{ center, right, up, normal, width, height, ... }`
      sky         a state from `evalDaylight`
      exposure    from `createExposure`
      tone        `(color, role) => color`, for example `lighting.tone`
      target      subject the soft form shadow is aimed at
      skyShare    share of the window's skylight carried by the area light at the glass; the rest
                  comes from a shadow-casting spot outside, so furniture still casts a soft
                  shadow and the sill does not burn out beside the panel
      transmission   light passing the glass, curtains, or a neutral filter on the panes
      visibility  metres of visual range in the room air; lower makes the shaft denser
      reach       distance in metres at which the shaft has lost half its brightness
      shaftGain   multiplies the shaft only; 0 removes it
      mullionGain   widens the glazing bars inside the shaft. Seen across a deep window, bars at
                  true width (1) blur away; the default is a design value that keeps them legible
    """
    sky, exposure, tone, target, skyShare, transmission, visibility, reach, shaftGain, mullionGain, softness, length = fields(opts,
        sky=undefined, exposure=undefined, tone=undefined, target=[0, 1, 0], skyShare=0.4, transmission=0.8,
        visibility=60, reach=2.2, shaftGain=1, mullionGain=4, softness=0.02, length=None)
    if tone is undefined:
        tone = lambda c=undefined, *_: c
    fn = "createWindowLight"
    if not isinstance(get(opening, "center"), list) or not opening.width > 0 or not opening.height > 0:
        raise RangeError(f"{fn}: opening needs center, width, and height")
    if not isinstance(get(sky, "sunDir"), list):
        raise RangeError(f"{fn}: sky must come from evalDaylight")
    if not get(exposure, "scale") > 0:
        raise RangeError(f"{fn}: exposure must come from createExposure")
    for v, k_2 in [[skyShare, "skyShare"], [transmission, "transmission"]]:
        if not (v >= 0 and v <= 1):
            raise RangeError(f"{fn}: {text(k_2)} must be in [0, 1]")
    if not reach > 0 or not shaftGain >= 0 or not softness >= 0 or not mullionGain >= 0:
        raise RangeError(f"{fn}: reach must be positive; shaftGain, mullionGain, and softness non-negative")
    center, right, up, normal, width, height, reveal, cols, rows, bar = fields(opening, center=undefined,
        right=undefined, up=undefined, normal=undefined, width=undefined, height=undefined, reveal=0.16, cols=2, rows=3,
        bar=0.022)
    k = exposure.scale
    area = width * height
    def at(n=undefined, u=undefined, *_):
        if u is undefined:
            u = 0
        return [v + normal[i] * n + up[i] * u for i, v in enumerate(center)]

    out = Obj(areas=[], spots=[], shafts=[])
    # A vertical window sees half the dome: its panel carries the mean sky luminance.
    nits = sky.skyLux / math.pi * transmission
    skyColor = tone(_light_color.peakNormalize(sky.skyColor), "fill")
    ySky = max(1e-6, _light_color.linearLuminance(skyColor))
    if nits * k > 1e-6:
        # Set back to the glass, the panel lights the reveal at a glancing angle, not head-on.
        pos = at(-0.5 * reveal)
        out.areas.append(Obj(color=skyColor, intensity=nits * skyShare * k / ySky, pos=pos,
            target=[v + normal[i] - 0.18 * up[i] for i, v in enumerate(pos)], width=width, height=height))
        if skyShare < 1:
            from_ = at(-1.6, 0.55)
            out.spots.append(Obj(color=skyColor, intensity=nits * (1 - skyShare) * area * k / ySky, pos=from_,
                target=[*target], distance=0, angle=math.atan(0.62 * math.hypot(width, height) / 1.6), penumbra=1,
                decay=2, shadowRadius=12))

    sun = sky.sunLux >= sky.moonLux
    lux = (sky.sunLux if sun else sky.moonLux) * transmission
    toward = sky.sunDir if sun else sky.moonDir
    facing = -(toward[0] * normal[0] + toward[1] * normal[1] + toward[2] * normal[2])
    if shaftGain > 0 and facing > 0.05 and lux * k > 1e-6:
        color = tone(_light_color.peakNormalize(sky.sunColor if sun else sky.moonColor), "key")
        beta = _atmosphere.extinctionFromVisibility(visibility)
        out.shafts.append(Obj(origin=at(0.01), right=[*right], up=[*up], dir=[-v for v in toward], width=width,
            height=height, cols=cols, rows=rows, bar=bar * mullionGain, length=default(length, 3.2 * reach),
            reach=reach, softness=softness, color=color, 
# In-scattered luminance per metre of lit air, seen from the side.
alpha=shaftGain * lux * k * beta * _atmosphere.phaseHG(math.cos(1.25)) / max(1e-6,
    _light_color.linearLuminance(color))))
    return out

