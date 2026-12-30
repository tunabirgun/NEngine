# SPDX-License-Identifier: MIT
# Translated from src/core/pbr.js. Do not edit.
"""Physical finish presets and caller-owned maps for Three.js materials."""
import math
from ..js import (Float32Array, JsTypeError, Obj, RangeError, Set, div, entries, freeze_data, get, has, has_own, irange,
    is_finite, is_object, merge, nil, omit, text, truthy, undefined)
from . import three as T

def finish(color=undefined, roughness=undefined, metalness=undefined, layers=undefined, *_):
    if metalness is undefined:
        metalness = 0
    if layers is undefined:
        layers = Obj()
    return freeze_data(merge(Obj(color=color, roughness=roughness, metalness=metalness), layers))

# Starting values for the catalogue's finishes, in perceptual roughness units.
PBR_FINISHES = freeze_data(Obj(oak=finish("#94633C", 0.52, 0, Obj(clearcoat=0.2, clearcoatRoughness=0.34)),
    walnut=finish("#68442C", 0.44, 0, Obj(clearcoat=0.45, clearcoatRoughness=0.24)), floorboard=finish("#895B38", 0.55,
    0, Obj(clearcoat=0.32, clearcoatRoughness=0.31)), mahogany=finish("#6A3626", 0.4, 0, Obj(clearcoat=0.6,
    clearcoatRoughness=0.2)), ebony=finish("#221C19", 0.32, 0, Obj(clearcoat=0.55, clearcoatRoughness=0.17)),
    pine=finish("#B69264", 0.63), bamboo=finish("#C0A06C", 0.45, 0, Obj(clearcoat=0.35, clearcoatRoughness=0.27)),
    ashlar=finish("#827D72", 0.82), brick=finish("#624032", 0.85), tile=finish("#6F6A60", 0.44, 0, Obj(clearcoat=0.8,
    clearcoatRoughness=0.22)), wetSlate=finish("#3E4042", 0.48, 0, Obj(clearcoat=0.72, clearcoatRoughness=0.1)),
    marble=finish("#DEDAD2", 0.28, 0, Obj(ior=1.52)), porcelain=finish("#D9D4CA", 0.33, 0, Obj(clearcoat=0.95,
    clearcoatRoughness=0.12)), steel=finish("#BCC0C1", 0.36, 1), stainless=finish("#BFC1BF", 0.31, 1,
    Obj(anisotropy=0.68)), chrome=finish("#D3D3D2", 0.13, 1), bronzeDark=finish("#996B48", 0.42, 1),
    brass=finish("#E2C17C", 0.31, 1), gold=finish("#FFD780", 0.24, 1), copper=finish("#F1B799", 0.32, 1),
    castIron=finish("#737674", 0.64, 1), silver=finish("#FAF9F6", 0.18, 1), woolTwill=finish("#4A4641", 0.88, 0,
    Obj(sheen=0.46, sheenColor="#CFC4B5", sheenRoughness=0.82)), linen=finish("#A8A092", 0.82, 0, Obj(sheen=0.27,
    sheenColor="#F2E5CF", sheenRoughness=0.73)), velvet=finish("#3A2326", 0.91, 0, Obj(sheen=0.86, sheenColor="#D98C95",
    sheenRoughness=0.53)), leather=finish("#4E2C22", 0.53, 0, Obj(clearcoat=0.26, clearcoatRoughness=0.32)),
    travertine=finish("#C9AE88", 0.74), terracotta=finish("#A05B40", 0.76), flutedGlass=finish("#D2E2DD", 0.05, 0,
    Obj(transparent=True, transmission=0.92, thickness=0.006, ior=1.52)), herringboneOak=finish("#976A44", 0.5, 0,
    Obj(clearcoat=0.3, clearcoatRoughness=0.28)), verdigris=finish("#52786C", 0.65, 0.12), zellige=finish("#396F6D",
    0.28, 0, Obj(clearcoat=0.88, clearcoatRoughness=0.19))))

colorMaps = Set(["map", "emissiveMap", "sheenColorMap", "specularColorMap", "envMap", "lightMap"])

def createStudioEnvironment():
    """Linear HDR studio panorama with a divided window and a narrow rim light.
    Assign to scene.environment, separately from the visible background.
    Three prefilters the panorama for each roughness. The caller owns the map.
    """
    w = 512
    h = div(w, 2)
    pixels = Float32Array(w * h * 4)
    for row in irange(h):
        latitude = ((row + 0.5) / h - 0.5) * math.pi
        y = math.sin(latitude)
        horizontal = math.cos(latitude)
        for col in range(w):
            longitude = ((col + 0.5) / w - 0.5) * 2 * math.pi
            x = math.cos(longitude) * horizontal
            z = math.sin(longitude) * horizontal
            # Project light panels onto opposite walls at x = -1 and x = 1.
            u = z / max(1e-6, abs(x))
            v = y / max(1e-6, abs(x))
            window = x < 0 and abs(u) < 0.66 and abs(u) > 0.023 and abs(v - 0.44) < 0.63 and abs(v - 0.44) > 0.022
            rim = x > 0 and abs(u + 0.47) < 0.115 and abs(v - 0.36) < 0.85
            sky = max(0, y)
            floor = max(0, -y)
            i = 4 * (row * w + col)
            pixels[i] = 0.07 + sky * 0.32 + floor * 0.16 + (4.6 if window else 2.6 if rim else 0)
            pixels[i + 1] = 0.07 + sky * 0.38 + floor * 0.11 + (4.9 if window else 1.8 if rim else 0)
            pixels[i + 2] = 0.08 + sky * 0.5 + floor * 0.07 + (5.5 if window else 1.2 if rim else 0)
            pixels[i + 3] = 1
    map = T.DataTexture(pixels, w, h, T.RGBAFormat, T.FloatType)
    map.mapping = T.EquirectangularReflectionMapping
    map.colorSpace = T.LinearSRGBColorSpace
    map.needsUpdate = True
    return map

def createPBRMaterial(finishName, options=undefined):
    """Create an independent material. Set texture colour spaces before passing maps.
    ormMap packs occlusion, roughness and metalness in RGB. Individual maps win.
    """
    if options is undefined:
        options = Obj()
    if not isinstance(finishName, str) or not has_own(PBR_FINISHES, finishName):
        raise RangeError("Unknown PBR finish")
    if not truthy(options) or not is_object(options) or isinstance(options, list):
        raise JsTypeError("Expected physical material options")
    ormMap = options.ormMap
    params = omit(options, "ormMap")
    for key, map in entries(options):
        if key != "map" and not key.endswith("Map") or map is None:
            continue
        if not get(map, "isTexture"):
            raise JsTypeError(f"{text(key)} must be a Three.js texture")
        if colorMaps.has(key):
            if map.colorSpace != T.SRGBColorSpace and map.colorSpace != T.LinearSRGBColorSpace:
                raise JsTypeError(f"{text(key)} requires SRGBColorSpace or LinearSRGBColorSpace")
        elif map.colorSpace != T.NoColorSpace:
            raise JsTypeError(f"{text(key)} requires NoColorSpace")
    if ormMap:
        for key in ["aoMap", "roughnessMap", "metalnessMap"]:
            if not has(params, key):
                params[key] = ormMap
    # Maps carry absolute values unless the caller supplies a tint or scale.
    if params.map:
        if nil(params.color):
            params.color = 0xffffff
    if params.roughnessMap:
        if nil(params.roughness):
            params.roughness = 1
    if params.metalnessMap:
        if nil(params.metalness):
            params.metalness = 1
    if params.emissiveMap:
        if nil(params.emissive):
            params.emissive = 0xffffff
    for key in ["roughness", "metalness", "clearcoat", "clearcoatRoughness", "sheen", "sheenRoughness", "anisotropy",
            "aoMapIntensity", "specularIntensity", "transmission"]:
        if has(params, key) and (not is_finite(params[key]) or params[key] < 0 or params[key] > 1):
            raise RangeError(f"{text(key)} must be in [0, 1]")
    if has(params, "ior") and (not is_finite(params.ior) or params.ior < 1 or params.ior > 2.333):
        raise RangeError("ior must be in [1, 2.333]")
    return T.MeshPhysicalMaterial(merge(Obj(name=finishName), PBR_FINISHES[finishName], params))

