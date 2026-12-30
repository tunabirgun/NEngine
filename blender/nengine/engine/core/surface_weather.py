# SPDX-License-Identifier: MIT
# Translated from src/core/surface_weather.js. Do not edit.
"""NEngine Surface Weather: Wet, Snowy, Dusty & Rippled Material States (Opt-In)

`createSurfaceWeather().apply(root)` gives the standard materials under `root` one shared
set of weather uniforms. Materials are cloned first, so other scenes keep theirs, and the
change happens in the material itself: no extra draw calls and no recompiles while a
state glides.

  wet     porous surfaces darken as pores fill (dry asphalt albedo 0.12 becomes 0.08) and
          every surface turns glossier; puddles lie flat and mirror sky and lamps
  snow    covers what faces up, up to the 38 degree angle of repose, first in patches
  dust    a thin matt layer on upward surfaces
  sand    wind ripples as a normal pattern, a few centimetres long, that fades out before
          it gets finer than the screen can show
"""
import math
from ..js import (JsTypeError, Map, Obj, RangeError, Set, assign, at, default, every, fields, flat, get, is_finite, nil,
    replace, same, set_length, sort, text, truthy, undefined, with_getters)
from . import three as T
from .math import clamp, ease

PUDDLE_SLOTS = 12
WET_LAMP_SLOTS = 4
SHELTER_SLOTS = 12

PARS = f"\nvarying vec3 vWxWorld;\nuniform vec4 uWxState;\nuniform vec4 uWxPuddles[{PUDDLE_SLOTS}];\nuniform vec3 uWxLampPos[{WET_LAMP_SLOTS}], uWxLampColor[{WET_LAMP_SLOTS}];\nuniform vec3 uWxZenith, uWxHorizon, uWxSnow, uWxDust;\nuniform vec4 uWxRipple;\nuniform vec2 uWxGround;\n#ifdef WX_ROOFS\nuniform vec4 uWxBounds[WX_ROOFS];\nuniform float uWxHeight[WX_ROOFS];\nuniform float uWxFeather;\nuniform mat4 uWxShelterFrame;\n#endif\nfloat wxHash(vec2 p) {{\n  vec3 q = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));\n  q += dot(q, q.yzx + 33.33);\n  return fract((q.x + q.y) * q.z);\n}}\nfloat wxField(vec2 p) {{\n  vec2 i = floor(p), f = fract(p);\n  f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);\n  return mix(mix(wxHash(i), wxHash(i + vec2(1.0, 0.0)), f.x), mix(wxHash(i + vec2(0.0, 1.0)), wxHash(i + vec2(1.0, 1.0)), f.x), f.y);\n}}\nfloat wxGloss = 0.0;\n"

SURFACE = f"\n{{\n  vec3 wxN = inverseTransformDirection(normal, viewMatrix);\n  float porous = clamp((roughnessFactor - 0.5) / 0.4, 0.0, 1.0);\n  // The same horizontal rectangles catch drops and keep the surface below dry.\n  float wxOpen = 1.0;\n#ifdef WX_ROOFS\n  float areaCovered = 0.0;\n  vec3 samplePoint = (uWxShelterFrame * vec4(vWxWorld, 1.0)).xyz;\n  for (int i = 0; i < WX_ROOFS; i++) {{\n    if (samplePoint.y >= uWxHeight[i] - 0.001) continue;\n    vec4 bounds = uWxBounds[i];\n    vec2 p = samplePoint.xz;\n    if (uWxFeather == 0.0) {{\n      if (all(greaterThanEqual(p, bounds.xy)) && all(lessThanEqual(p, bounds.zw))) wxOpen = 0.0;\n    }} else {{\n      vec2 span = max(vec2(0.0), min(bounds.zw, p + uWxFeather) - max(bounds.xy, p - uWxFeather));\n      areaCovered += span.x * span.y;\n    }}\n  }}\n  float f2 = uWxFeather * uWxFeather;\n  if (f2 > 0.0) wxOpen = 1.0 - smoothstep(2.0 * f2, 4.0 * f2, areaCovered);\n#endif\n  // Rain reaches walls less than floors.\n  float wet = wxOpen * uWxState.x * mix(0.45, 1.0, smoothstep(0.0, 0.7, wxN.y));\n#ifdef WX_SAND\n  float along = dot(vWxWorld.xz, uWxRipple.xy);\n  float across = dot(vWxWorld.xz, vec2(-uWxRipple.y, uWxRipple.x));\n  // Crests wander and fork slowly along their length.\n  float wander = 0.9 * wxField(vec2(across * 1.3, along * 0.5)) + 0.5 * wxField(vec2(across * 3.1 + 9.0, along * 0.9));\n  float phase = 6.2831853 * (along / uWxRipple.z + wander);\n  float fine = fwidth(along / uWxRipple.z);\n  float keep = (1.0 - smoothstep(0.22, 0.5, fine)) * smoothstep(0.80, 0.93, wxN.y) * uWxRipple.w * (1.0 - 0.85 * wet);\n  // Asymmetric ripple: gentle upwind face, steeper lee.\n  float tilt = (cos(phase) + 0.35 * cos(2.0 * phase + 0.6)) * keep;\n  vec3 bent = normalize(wxN - vec3(uWxRipple.x, 0.0, uWxRipple.y) * tilt * 0.36);\n  normal = normalize((viewMatrix * vec4(bent, 0.0)).xyz);\n  diffuseColor.rgb *= 1.0 - 0.07 * keep * (0.5 - 0.5 * sin(phase));\n#endif\n  float puddle = 0.0;\n  if (uWxState.y > 0.001 && wxN.y > 0.9 && abs(vWxWorld.y - uWxGround.x) < uWxGround.y) {{\n    for (int i = 0; i < {PUDDLE_SLOTS}; i++) {{\n      vec4 q = uWxPuddles[i];\n      if (q.z <= 0.0) continue;\n      vec2 d = (vWxWorld.xz - q.xy) / q.zw;\n      // Edges follow the paving: a slow wobble, never a fringe.\n      float r = length(d) + 0.16 * (wxField(vWxWorld.xz * 2.3 + q.xy) - 0.5);\n      puddle = max(puddle, 1.0 - smoothstep(0.92 * uWxState.y, uWxState.y, r));\n    }}\n  }}\n  puddle *= wxOpen;\n  diffuseColor.rgb *= 1.0 - 0.35 * porous * wet;\n  diffuseColor.rgb *= 1.0 - 0.45 * puddle;\n  roughnessFactor = mix(roughnessFactor, mix(0.24, 0.62, porous), 0.9 * wet);\n  roughnessFactor = mix(roughnessFactor, 0.07, puddle);\n  normal = normalize(mix(normal, (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz, puddle));\n  wxGloss = max(puddle, wet * mix(0.60, 0.26, porous) * smoothstep(-0.1, 0.8, wxN.y));\n  float patchy = wxField(vWxWorld.xz * 1.9 + 3.0) * 0.6 + 0.4 * wxField(vWxWorld.xz * 5.3);\n  float lie = wxOpen * smoothstep(0.70, 0.86, wxN.y) * smoothstep(0.0, 0.30, uWxState.z * 1.32 - 0.32 * patchy);\n  float film = smoothstep(0.55, 0.90, wxN.y) * smoothstep(0.0, 0.55, uWxState.w * 1.3 - 0.45 * patchy) * 0.72;\n  diffuseColor.rgb = mix(diffuseColor.rgb, uWxDust, film);\n  roughnessFactor = mix(roughnessFactor, 0.96, film);\n  diffuseColor.rgb = mix(diffuseColor.rgb, uWxSnow, lie);\n  roughnessFactor = mix(roughnessFactor, 0.90, lie);\n  metalnessFactor *= 1.0 - max(lie, film);\n  wxGloss *= 1.0 - max(lie, film);\n}}\n"

MIRROR = f"\nif (wxGloss > 0.002) {{\n  vec3 wxV = isOrthographic ? vec3(0.0, 0.0, 1.0) : normalize(vViewPosition);\n  float f0 = 0.02 + 0.98 * pow(1.0 - clamp(dot(normal, wxV), 0.0, 1.0), 5.0);\n  vec3 wxR = inverseTransformDirection(reflect(-wxV, normal), viewMatrix);\n  vec3 seen = mix(uWxHorizon, uWxZenith, 1.0 - exp(-2.6 * max(0.0, wxR.y)));\n  outgoingLight += seen * f0 * wxGloss;\n  // Lamps mirror as columns: a rough wet floor smears light up and down far more than across.\n  for (int i = 0; i < {WET_LAMP_SLOTS}; i++) {{\n    vec3 L = uWxLampPos[i] - vWxWorld;\n    float s = dot(L, wxR);\n    if (s <= 0.0) continue;\n    vec3 miss = L - wxR * s;\n    float w = 0.05 + 0.34 * roughnessFactor * s;\n    float tall = w * (1.0 + 7.0 * roughnessFactor);\n    float d = dot(miss.xz, miss.xz) / (w * w) + (miss.y * miss.y) / (tall * tall);\n    outgoingLight += uWxLampColor[i] * f0 * wxGloss * exp(-d) * 0.034 / (0.004 + w * tall * 0.35);\n  }}\n}}\n#include <opaque_fragment>"

# Split the union into disjoint strips at build time. Adjacent roofs then share
# one dry footprint, and overlapping roofs only contribute the highest surface.
def roofUnion(rects):
    def edges(lo, hi):
        return sort([*Set(flat([[r[lo], r[hi]] for r in rects]))], lambda a, b: a - b)
    xs = edges("minX", "maxX")
    zs = edges("minZ", "maxZ")
    out = []
    for i in range(1, len(xs)):
        minX = at(xs, i - 1)
        maxX = xs[i]
        last = undefined
        for j in range(1, len(zs)):
            minZ = at(zs, j - 1)
            maxZ = zs[j]
            y = -math.inf
            for r in rects:
                if r.minX <= minX and r.maxX >= maxX and r.minZ <= minZ and r.maxZ >= maxZ:
                    y = max(y, r.y)
            if y == -math.inf:
                continue
            if get(last, "y") == y and last.maxZ == minZ:
                last.maxZ = maxZ
            else:
                last = Obj(minX=minX, maxX=maxX, minZ=minZ, maxZ=maxZ, y=y)
                out.append(last)
    merged = []
    for part in out:
        left = next((r for r in merged if same(r.y, part.y) and r.maxX == part.minX and r.minZ == part.minZ
            and r.maxZ == part.maxZ), undefined)
        if left:
            left.maxX = part.maxX
        else:
            merged.append(part)
    return merged

def createSurfaceWeather(opts=undefined):
    """Creates shared weather uniforms.

      puddles   `[{ x, z, rx, rz }]`, at most 12
      shelters  world-space rain surfaces `[{ minX, maxX, minZ, maxZ, y }]`
      shelterFrame  optional root for shelters expressed in local coordinates
      feather   width in metres of the damp strip inside each edge (0 for sharp edges)
      groundY, groundBand   height of the floor that can hold puddles, and its tolerance
      snowColor, dustColor
      ripples   `{ toward, wavelength, strength }` for surfaces marked as sand
    """
    if opts is undefined:
        opts = Obj()
    fn = "createSurfaceWeather"
    puddles, groundY, groundBand, snowColor, dustColor, ripples = fields(opts, puddles=[], groundY=0, groundBand=0.05,
        snowColor="#E3E9EE", dustColor="#A8906C", ripples=None)
    shelters, feather, shelterFrame = fields(opts, shelters=[], feather=0.06, shelterFrame=None)
    if shelterFrame and not get(shelterFrame, "isObject3D"):
        raise JsTypeError("Expected a shelter frame Object3D")
    if not isinstance(shelters, list) or len(shelters) > SHELTER_SLOTS:
        raise RangeError(f"{fn}: at most {SHELTER_SLOTS} shelters")
    if not is_finite(feather) or feather < 0:
        raise RangeError(f"{fn}: feather must be finite and nonnegative")
    def fn_2(r):
        src = default(r, Obj())
        minX, maxX, minZ, maxZ, y, yEnd = fields(src, minX=undefined, maxX=undefined, minZ=undefined, maxZ=undefined,
            y=undefined, yEnd=undefined)
        if yEnd is undefined:
            yEnd = y
        if not every([minX, maxX, minZ, maxZ, y, yEnd], is_finite) or minX >= maxX or minZ >= maxZ:
            raise RangeError(f"{fn}: expected a finite shelter height and positive X and Z spans")
        # For a sloping awning keep the canvas exposed and mask up to its lowest edge.
        return Obj(minX=minX, maxX=maxX, minZ=minZ, maxZ=maxZ, y=min(y, yEnd))
    roofs = roofUnion([fn_2(v) for v in shelters])
    if not isinstance(puddles, list) or len(puddles) > PUDDLE_SLOTS:
        raise RangeError(f"{fn}: at most {PUDDLE_SLOTS} puddles")
    heading = default(get(ripples, "toward"), 58) * math.pi / 180
    uniforms = Obj(uWxState=Obj(value=T.Vector4(0, 0, 0, 0)), uWxPuddles=Obj(value=[T.Vector4(at(puddles, i).x,
        at(puddles, i).z, at(puddles, i).rx, at(puddles, i).rz) if at(puddles, i) else T.Vector4(0, 0, 0,
        1) for i in range(PUDDLE_SLOTS)]), uWxLampPos=Obj(value=[T.Vector3(0, -1e3, 0) for _ in range(WET_LAMP_SLOTS)]),
        uWxLampColor=Obj(value=[T.Vector3(0, 0, 0) for _ in range(WET_LAMP_SLOTS)]), uWxZenith=Obj(value=T.Vector3(0.2,
        0.24, 0.3)), uWxHorizon=Obj(value=T.Vector3(0.26, 0.29, 0.33)), uWxSnow=Obj(value=T.Color(snowColor)),
        uWxDust=Obj(value=T.Color(dustColor)), uWxRipple=Obj(value=T.Vector4(math.sin(heading), math.cos(heading),
        default(get(ripples, "wavelength"), 0.10), default(get(ripples, "strength"), 1))),
        uWxGround=Obj(value=T.Vector2(groundY, groundBand)))
    point = T.Vector3()

    def syncFrame():
        if not shelterFrame or not len(roofs):
            return
        shelterFrame.updateWorldMatrix(True, False)
        uniforms.uWxShelterFrame.value.copy(shelterFrame.matrixWorld).invert()

    if len(roofs):
        uniforms.uWxShelterFrame = Obj(value=T.Matrix4())
        syncFrame()
        uniforms.uWxBounds = Obj(value=[T.Vector4(r.minX, r.minZ, r.maxX, r.maxZ) for r in roofs])
        uniforms.uWxHeight = Obj(value=[r.y for r in roofs])
        uniforms.uWxFeather = Obj(value=feather)
    roofDefine = f"#define WX_ROOFS {len(roofs)}\n" if len(roofs) else ""
    clones = Map()
    touched = []

    def convert(material, sand, *_):
        if not get(material, "isMeshStandardMaterial") or material.transparent:
            return material
        key = f"{text(material.uuid)}:{text(sand)}"
        copy = clones.get(key)
        if copy:
            return copy
        copy = material.clone()
        copy.name = f"{text(material.name if truthy(material.name) else "surface")}.weather"
        inherited = material.onBeforeCompile
        inheritedKey = material.customProgramCacheKey()
        def onBeforeCompile(shader=undefined, renderer=undefined, *_):
            undefined if nil(inherited) else inherited(shader, renderer)
            assign(shader.uniforms, uniforms)
            shader.vertexShader = replace(replace(shader.vertexShader, "#include <common>",
                "#include <common>\nvarying vec3 vWxWorld;"), "#include <project_vertex>",
                "#include <project_vertex>\nvWxWorld = transpose(mat3(viewMatrix)) * (mvPosition.xyz - viewMatrix[3].xyz);")
            shader.fragmentShader = replace(replace(replace(shader.fragmentShader, "#include <common>",
                f"#include <common>\n{roofDefine}{"#define WX_SAND\n" if sand else ""}{PARS}"),
                "#include <normal_fragment_maps>", f"#include <normal_fragment_maps>\n{SURFACE}"),
                "#include <opaque_fragment>", MIRROR)
        copy.onBeforeCompile = onBeforeCompile
        copy.customProgramCacheKey = lambda *_: f"{text(inheritedKey)}|weather2|{text(sand)}|{len(roofs)}"
        clones.set(key, copy)
        return copy

    def exposureAt(x, y, z, *_):
        if not is_finite(x) or not is_finite(y) or not is_finite(z):
            raise RangeError("exposureAt: expected finite coordinates")
        if shelterFrame and len(roofs):
            point.set(x, y, z).applyMatrix4(uniforms.uWxShelterFrame.value)
            x = point.x
            y = point.y
            z = point.z
        area = 0
        for i in range(len(roofs)):
            r = roofs[i]
            if y >= r.y - 0.001:
                continue
            if not feather:
                if x >= r.minX and x <= r.maxX and z >= r.minZ and z <= r.maxZ:
                    return 0
                continue
            dx = max(0, min(x + feather, r.maxX) - max(x - feather, r.minX))
            dz = max(0, min(z + feather, r.maxZ) - max(z - feather, r.minZ))
            area += dx * dz
        return 1 - ease(2 * feather ** 2, 4 * feather ** 2, area) if feather else 1
    def apply(root, *_):
        n = 0
        def fn(o, *_):
            nonlocal n
            if not get(o, "isMesh") or not truthy(o.material) or o.userData.nxAtmospheric or o.userData.nxNoWeather:
                return
            sand = o.userData.nxSurfaceWeather == "sand"
            next_ = [convert(m, sand) for m in o.material] if isinstance(o.material, list) else convert(o.material,
                sand)
            if same(next_, o.material):
                return
            touched.append([o, o.material])
            o.material = next_
            n += 1
        root.traverse(fn)
        return n
    def restore(*_):
        for o, m, *_ in touched:
            o.material = m
        set_length(touched, 0)
    def set_(opts=undefined, *_):
        wetness, fill, snow, dust, tones = fields(opts, wetness=0, puddles=0, snow=0, dust=0, tones=None)
        syncFrame()
        uniforms.uWxState.value.set(clamp(wetness), clamp(fill), clamp(snow), clamp(dust))
        if tones:
            uniforms.uWxZenith.value.set(*tones.zenith)
            uniforms.uWxHorizon.value.set(*tones.horizon)
            for i in range(WET_LAMP_SLOTS):
                l = at(tones.lamps, i)
                if l:
                    uniforms.uWxLampPos.value[i].set(l.pos[0], l.pos[1], l.pos[2])
                    uniforms.uWxLampColor.value[i].set(l.color[0] * l.power, l.color[1] * l.power, l.color[2] * l.power)
                else:
                    uniforms.uWxLampPos.value[i].set(0, -1e3, 0)
                    uniforms.uWxLampColor.value[i].set(0, 0, 0)
        return api
    def count(*_):
        return clones.size
    api = with_getters(Obj(uniforms=uniforms, puddles=puddles, 
# Fraction of direct precipitation at a world point, matching the material.
exposureAt=exposureAt, 
# Converts every opaque standard material under `root`; returns the number of meshes.
apply=apply, 
# Puts the original materials back.
restore=restore, 
# `{ wetness, puddles, snow, dust }`, each 0..1, and light `tones`.
set=set_, count=undefined), count=count)
    return api

def wetAlbedoFactor(roughness, wetness=1):
    """Wet albedo of a porous surface over its dry albedo; 0.68 for worn asphalt."""
    return 1 - 0.35 * clamp((roughness - 0.5) / 0.4) * clamp(wetness)

__all__ = ["PUDDLE_SLOTS", "WET_LAMP_SLOTS", "SHELTER_SLOTS", "createSurfaceWeather", "wetAlbedoFactor"]
