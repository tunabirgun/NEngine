# SPDX-License-Identifier: MIT
# Translated from src/library/botanical_extended.js. Do not edit.
"""NEngine Extended Botanical Catalog & OKLCH Hue-Level System (1:1 Metres)

Frame-pure, seek-safe, watertight sculptural plants with neutral achromatic
micro-noise texturing and perceptual OKLCH hue-level control:

  1. `getNeutralFoliageTexture`   — Deterministic 64x64 achromatic micro-noise
                                    DataTexture (216 +/- 18), WeakMap-cached per atelier K
  2. `FOLIAGE_HUE_LEVELS`         — Frozen 8 botanical OKLCH presets
  3. `SEASON_HUE_ALIASES`         — Frozen 6 seasonal aliases -> hue-level keys
  4. `resolvePlantPalette`        — Gamut-safe OKLCH palette resolver (C <= 0.13 foliage,
                                    <= 0.17 blooms, exact -180 === +180 wrap)
  5. `createClimbingVine`         — Wall-hugging / trellis woody vine (`mounted: true`)
  6. `createWindowPlanterBox`     — Timber/zinc/stone sill box (`y = 0`, strict-safe)
  7. `createHedgeRow`             — Sculpted topiary/boxwood garden hedge (`tagFurniture`)
  8. `createFloweringShrub`       — Lavender, hydrangea, rose, camellia (`tagProp`)
  9. `createMonsteraPlanter`      — Fenestrated broad leaves in ceramic/brass/stone (`y = 0`)
 10. `createIndoorPalm`           — Arching parlor/fan palm fronds in ceramic/brass/stone (`y = 0`)
 11. `BOTANICAL_EXTENDED_CATALOG` — Frozen manifest exporting all 6 plant factories

Every solid is a closed outward 2-manifold (`auditManifolds`: 0 open, 0 inverted),
animated meshes carry `userData.nxNoBake = true`, `setWind` is stateless & zero-GC,
`setHueLevel` updates materials in place, and invalid inputs throw `RangeError`
before mutating `parent`.
"""
import math
from ..js import (Map, Obj, RangeError, Uint8Array, default, div, fields, freeze_data, get, has_own, includes, irange,
    iround, is_finite, is_integer, is_number, is_object, join, keys, length as js_length, merge, nil, power, put, rem,
    take, text, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, hash2, smoothNoise2, hash01, pi, tau, sin, cos)
from ..themes.index import hexToOklch, oklchToOklab, oklabToLinear, linearToHex
from ..kinematics.index import evalWindGust
from ..validation.spatial_tags import tagProp, tagFurniture
from .common import uid, seat, solidSpan, expose
from .organics import (normalizeWindDir, makeGustScratch, createTaperedTubeGeo as buildTaperedTubeGeo,
    createSculptedBladeGeo as buildSculptedBladeGeo)

DEFAULT_WIND_DIR = freeze_data([0.85, 0, 0.52])
MAX_FOLIAGE_CHROMA = 0.13
MAX_BLOOM_CHROMA = 0.17

# ── Neutral Achromatic Botanical Micro-Noise Texture ─────────────────────────
neutralTextureCache = Map()

def getNeutralFoliageTexture(K):
    """Returns a deterministic 64x64 grayscale micro-noise DataTexture centered at
    216 +/- 18 (strictly achromatic: R === G === B), cached per atelier `K` via WeakMap.
    Avoids the green bias of `K.tex.foliage` so autumn crimson, ochre, and moonlit
    silver OKLCH palettes render faithfully.
    """
    if K and is_object(K) and neutralTextureCache.has(K):
        return neutralTextureCache.get(K)
    w = 64
    h = 64
    data = Uint8Array(w * h * 4)
    for y in range(h):
        v = div(y, h)
        for x in range(w):
            u = div(x, w)
            coarse = (smoothNoise2(u, v, 8, 8, 521) - 0.5) * 22
            mid = (smoothNoise2(u, v, 16, 16, 541) - 0.5) * 10
            fine = (hash2(x, y, 547) - 0.5) * 4
            delta = clamp(coarse + mid + fine, -18, 18)
            val = clamp(iround(216 + delta), 198, 234)
            idx = (y * w + x) * 4
            data[idx] = val
            data[idx + 1] = val
            data[idx + 2] = val
            data[idx + 3] = 255
    tex = T.DataTexture(data, w, h, T.RGBAFormat)
    tex.wrapS = tex.wrapT = T.RepeatWrapping
    tex.repeat.set(2, 2)
    tex.magFilter = T.LinearFilter
    tex.minFilter = T.LinearMipmapLinearFilter
    tex.generateMipmaps = True
    tex.anisotropy = 8
    tex.colorSpace = T.SRGBColorSpace
    tex.needsUpdate = True
    if K and is_object(K):
        neutralTextureCache.set(K, tex)
    return tex

# ── OKLCH Hue-Level Presets & Gamut-Safe Palette Resolver ────────────────────
FOLIAGE_HUE_LEVELS = freeze_data(Obj(deep_evergreen=freeze_data(Obj(label="Deep Evergreen", foliageDeep="#2C4334",
    foliageMid="#3C5945", foliageLit="#54735B", stem="#4D4136", bloom="#D8CEBC", bloomLit="#EAE2D2")),
    spring_sage=freeze_data(Obj(label="Spring Sage", foliageDeep="#567058", foliageMid="#739172", foliageLit="#94B190",
    stem="#6D6251", bloom="#DCAAB2", bloomLit="#ECC6CC")), summer_olive=freeze_data(Obj(label="Summer Olive",
    foliageDeep="#4E5D40", foliageMid="#6A7A56", foliageLit="#8B9A73", stem="#6E6354", bloom="#D9C89E",
    bloomLit="#EADBB8")), autumn_ochre=freeze_data(Obj(label="Autumn Ochre", foliageDeep="#7A5628",
    foliageMid="#9F7434", foliageLit="#C19448", stem="#594635", bloom="#CA7D3E", bloomLit="#DF9B5E")),
    autumn_crimson=freeze_data(Obj(label="Autumn Crimson", foliageDeep="#6B2C26", foliageMid="#8F3E34",
    foliageLit="#B25749", stem="#4F3931", bloom="#C86D5B", bloomLit="#DF8E7D")),
    moonlit_silver=freeze_data(Obj(label="Moonlit Silver", foliageDeep="#5F6C74", foliageMid="#7D8B93",
    foliageLit="#9EACB4", stem="#66635E", bloom="#C7D1DA", bloomLit="#DCE4EC")),
    dusk_slate=freeze_data(Obj(label="Dusk Slate", foliageDeep="#394658", foliageMid="#4E5E74", foliageLit="#6B7C92",
    stem="#48454A", bloom="#978CB8", bloomLit="#B5ABD0")), tropical_emerald=freeze_data(Obj(label="Tropical Emerald",
    foliageDeep="#24523A", foliageMid="#316E4D", foliageLit="#488D66", stem="#52573D", bloom="#CC6B62",
    bloomLit="#E28C82"))))

SEASON_HUE_ALIASES = freeze_data(Obj(spring="spring_sage", summer="summer_olive", autumn="autumn_ochre",
    winter="deep_evergreen", twilight="dusk_slate", night="moonlit_silver"))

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

def assertPlacementOpts(opts, fnName):
    if opts.x is not undefined:
        assertFiniteRange(opts.x, -1e4, 1e4, "x", fnName)
    if opts.y is not undefined:
        assertFiniteRange(opts.y, -1e4, 1e4, "y", fnName)
    if opts.z is not undefined:
        assertFiniteRange(opts.z, -1e4, 1e4, "z", fnName)
    if opts.yaw is not undefined:
        assertFiniteRange(opts.yaw, -1e4, 1e4, "yaw", fnName)
    if opts.seed is not undefined:
        assertFiniteRange(opts.seed, -1e9, 1e9, "seed", fnName)

def canonicalHueShift(deg):
    """Canonical hue shift wrap guaranteeing exact `-180 === +180` bit parity."""
    return 180 if deg == -180 else deg

def inLinearGamut(rgb):
    return rgb[0] >= 0 and rgb[0] <= 1 and rgb[1] >= 0 and rgb[1] <= 1 and rgb[2] >= 0 and rgb[2] <= 1

def transformHexOklch(baseHex, opts):
    hueShiftDeg, chromaScale, lightnessShift, maxChroma = fields(opts, hueShiftDeg=0, chromaScale=1, lightnessShift=0,
        maxChroma=MAX_FOLIAGE_CHROMA)
    baseL, baseC, baseH = take(hexToOklch(baseHex), 3)
    L = clamp(baseL + lightnessShift, 0.08, 0.92)
    shift = canonicalHueShift(hueShiftDeg)
    h = rem(rem(baseH + shift, 360) + 360, 360)
    C = clamp(baseC * chromaScale, 0, maxChroma)

    rgb = oklabToLinear(oklchToOklab([L, C, h]))
    if not inLinearGamut(rgb):
        lo = 0
        hi = C
        for i in range(20):
            mid = 0.5 * (lo + hi)
            test = oklabToLinear(oklchToOklab([L, mid, h]))
            if inLinearGamut(test):
                lo = mid
            else:
                hi = mid
        C = lo
        rgb = oklabToLinear(oklchToOklab([L, C, h]))
    linear = [clamp(rgb[0], 0, 1), clamp(rgb[1], 0, 1), clamp(rgb[2], 0, 1)]
    return Obj(hex=linearToHex(linear), linear=linear, oklch=[L, C, h])

def resolvePlantPalette(K, opts=undefined):
    """Resolves a gamut-safe botanical OKLCH palette from preset/season and optional
    perceptual shifts. Throws `RangeError` on unknown `hueLevel`/`season` or
    non-finite / out-of-range shift parameters.
    """
    if opts is undefined:
        opts = Obj()
    if opts is not None and opts is not undefined and not is_object(opts):
        raise RangeError("resolvePlantPalette: opts must be an object")
    o = opts or Obj()

    resolvedKey = "summer_olive"
    if get(o, "hueLevel") is not undefined and get(o, "hueLevel") is not None:
        if not isinstance(get(o, "hueLevel"), str) or not has_own(FOLIAGE_HUE_LEVELS, get(o, "hueLevel")):
            raise RangeError(f"resolvePlantPalette: unknown hueLevel \"{text(get(o, "hueLevel"))}\". Valid: {join(keys(FOLIAGE_HUE_LEVELS), ", ")}")
        resolvedKey = get(o, "hueLevel")
    elif get(o, "season") is not undefined and get(o, "season") is not None:
        if not isinstance(get(o, "season"), str) or not has_own(SEASON_HUE_ALIASES, get(o, "season")):
            raise RangeError(f"resolvePlantPalette: unknown season \"{text(get(o, "season"))}\". Valid: {join(keys(SEASON_HUE_ALIASES), ", ")}")
        resolvedKey = SEASON_HUE_ALIASES[get(o, "season")]

    bloomKey = resolvedKey
    if get(o, "bloomHueLevel") is not undefined and get(o, "bloomHueLevel") is not None:
        if not isinstance(get(o, "bloomHueLevel"), str) or not has_own(FOLIAGE_HUE_LEVELS, get(o, "bloomHueLevel")):
            raise RangeError(f"resolvePlantPalette: unknown bloomHueLevel \"{text(get(o, "bloomHueLevel"))}\"")
        bloomKey = get(o, "bloomHueLevel")

    hueShiftDeg = 0 if get(o, "hueShiftDeg") is undefined else assertFiniteRange(get(o, "hueShiftDeg"), -180, 180,
        "hueShiftDeg", "resolvePlantPalette")
    chromaScale = 1 if get(o, "chromaScale") is undefined else assertFiniteRange(get(o, "chromaScale"), 0, 3,
        "chromaScale", "resolvePlantPalette")
    lightnessShift = 0 if get(o, "lightnessShift") is undefined else assertFiniteRange(get(o, "lightnessShift"), -0.5,
        0.5, "lightnessShift", "resolvePlantPalette")
    bloomHueShiftDeg = hueShiftDeg if get(o, "bloomHueShiftDeg") is undefined else assertFiniteRange(get(o,
        "bloomHueShiftDeg"), -180, 180, "bloomHueShiftDeg", "resolvePlantPalette")

    preset = FOLIAGE_HUE_LEVELS[resolvedKey]
    bloomPreset = FOLIAGE_HUE_LEVELS[bloomKey]

    deep = transformHexOklch(preset.foliageDeep, Obj(hueShiftDeg=hueShiftDeg, chromaScale=chromaScale,
        lightnessShift=lightnessShift, maxChroma=MAX_FOLIAGE_CHROMA))
    mid = transformHexOklch(preset.foliageMid, Obj(hueShiftDeg=hueShiftDeg, chromaScale=chromaScale,
        lightnessShift=lightnessShift, maxChroma=MAX_FOLIAGE_CHROMA))
    lit = transformHexOklch(preset.foliageLit, Obj(hueShiftDeg=hueShiftDeg, chromaScale=chromaScale,
        lightnessShift=lightnessShift, maxChroma=MAX_FOLIAGE_CHROMA))
    stem = transformHexOklch(preset.stem, Obj(hueShiftDeg=hueShiftDeg * 0.25, chromaScale=clamp(chromaScale, 0.4, 1.4),
        lightnessShift=lightnessShift * 0.5, maxChroma=0.08))

    bloomBaseHex = get(o, "bloomBaseHex") if isinstance(get(o, "bloomBaseHex"), str) else bloomPreset.bloom
    bloomLitBaseHex = get(o, "bloomLitBaseHex") if isinstance(get(o, "bloomLitBaseHex"), str) else bloomPreset.bloomLit
    bloom = transformHexOklch(bloomBaseHex, Obj(hueShiftDeg=bloomHueShiftDeg, chromaScale=chromaScale,
        lightnessShift=lightnessShift, maxChroma=MAX_BLOOM_CHROMA))
    bloomLit = transformHexOklch(bloomLitBaseHex, Obj(hueShiftDeg=bloomHueShiftDeg, chromaScale=chromaScale,
        lightnessShift=lightnessShift, maxChroma=MAX_BLOOM_CHROMA))

    # Reference K lazily to keep cache warm when K is provided
    if K and is_object(K):
        getNeutralFoliageTexture(K)

    return freeze_data(Obj(hueLevel=resolvedKey, foliageDeep=deep.hex, foliageMid=mid.hex, foliageLit=lit.hex,
        stem=stem.hex, bloom=bloom.hex, bloomLit=bloomLit.hex,
        linear=freeze_data(Obj(foliageDeep=freeze_data(deep.linear), foliageMid=freeze_data(mid.linear),
        foliageLit=freeze_data(lit.linear), stem=freeze_data(stem.linear), bloom=freeze_data(bloom.linear),
        bloomLit=freeze_data(bloomLit.linear))), oklch=freeze_data(Obj(foliageDeep=freeze_data(deep.oklch),
        foliageMid=freeze_data(mid.oklch), foliageLit=freeze_data(lit.oklch), stem=freeze_data(stem.oklch),
        bloom=freeze_data(bloom.oklch), bloomLit=freeze_data(bloomLit.oklch)))))

# ── Shared Material, Wind, and Watertight Geometry Helpers ───────────────────
def createBotanicalMaterials(K, palette, prefix):
    neutralTex = getNeutralFoliageTexture(K)
    def makeLeafMat(hex, name, roughness=0.86):
        mat = T.MeshStandardMaterial(Obj(color=hex, map=neutralTex, roughness=roughness, metalness=0))
        mat.name = name
        return mat
    def makeBloomMat(hex, name, roughness=0.78):
        mat = T.MeshStandardMaterial(Obj(color=hex, map=neutralTex, roughness=roughness, metalness=0))
        mat.name = name
        return mat
    stemMat = K.m.bark.clone()
    stemMat.color.set(palette.stem)
    stemMat.roughness = 0.9
    stemMat.metalness = 0
    stemMat.name = f"{text(prefix)}.stem"

    mats = Obj(folDeep=makeLeafMat(palette.foliageDeep, f"{text(prefix)}.folDeep", 0.88),
        folMid=makeLeafMat(palette.foliageMid, f"{text(prefix)}.folMid", 0.85), folLit=makeLeafMat(palette.foliageLit,
        f"{text(prefix)}.folLit", 0.82), stem=stemMat, bloom=makeBloomMat(palette.bloom, f"{text(prefix)}.bloom", 0.78),
        bloomLit=makeBloomMat(palette.bloomLit, f"{text(prefix)}.bloomLit", 0.74))

    def applyPalette(nextPal, *_):
        mats.folDeep.color.set(nextPal.foliageDeep)
        mats.folMid.color.set(nextPal.foliageMid)
        mats.folLit.color.set(nextPal.foliageLit)
        mats.stem.color.set(nextPal.stem)
        mats.bloom.color.set(nextPal.bloom)
        mats.bloomLit.color.set(nextPal.bloomLit)

    return Obj(mats=mats, applyPalette=applyPalette)

def createVesselMaterial(K, vessel, name):
    if vessel == "brass":
        return K.m.brass
    if vessel == "stone":
        return K.m.ashlar
    if vessel == "terracotta":
        c = K.m.clay.clone()
        c.color.set("#9A6B50")
        c.roughness = 0.84
        c.metalness = 0
        c.name = f"{text(name)}.terracotta"
        return c
    # 'ceramic' — architectural matte stoneware glaze
    cer = K.m.porcelain.clone()
    cer.color.set("#CFC9BE")
    cer.roughness = 0.42
    cer.metalness = 0.02
    cer.name = f"{text(name)}.ceramic"
    return cer

def createSoilMaterial(K, name):
    s = K.m.recess.clone()
    s.color.set("#2B221B")
    s.roughness = 0.96
    s.metalness = 0
    s.name = f"{text(name)}.soil"
    return s

def markAnimatedMesh(mesh, *_):
    mesh.userData.nxNoBake = True
    mesh.userData.nxSolid = True
    return mesh

# Preserve botanical_extended's tube and leaf defaults on top of the shared builders in organics.js.
def createTaperedTubeGeo(K, points, radiusFnOrPair, radialSegs=7, tubularSegs=10, *_):
    return buildTaperedTubeGeo(K, points, radiusFnOrPair, radialSegs, tubularSegs, 0.008)

def createSculptedBladeGeo(K, opts=undefined):
    if opts is undefined:
        opts = Obj()
    return buildSculptedBladeGeo(K, merge(Obj(width=0.032, cup=0.002, droop=0.42), opts))

def createFenestratedLeafGeo(K, opts=undefined):
    """Watertight architectural fenestrated-silhouette Monstera broad leaf geometry:
    cordate contour with deep paired margin splits extruded into a closed manifold
    and arched smoothly along the midrib via a topology-preserving diffeomorphism.
    """
    length, width, thickness, arch = fields(opts, length=0.34, width=0.28, thickness=0.0055, arch=0.042)
    hw = width * 0.5
    L = length
    # Right margin profile from petiole notch (z = 0) to pointed apex (z = L)
    # Deep paired splits carve the iconic Monstera deliciosa fenestrated silhouette.
    rightPts = [[0, 0.0], [hw * 0.34, -L * 0.03], [hw * 0.72, L * 0.06], [hw * 0.92, L * 0.19], [hw * 0.88, L * 0.25], 
# First fenestration notch
[hw * 0.26, L * 0.29], [hw * 0.26, L * 0.34], [hw * 0.96, L * 0.39], [hw * 1.0, L * 0.51], 
# Second fenestration notch
[hw * 0.28, L * 0.56], [hw * 0.28, L * 0.61], [hw * 0.86, L * 0.66], [hw * 0.78, L * 0.76], 
# Third fenestration notch
[hw * 0.30, L * 0.79], [hw * 0.30, L * 0.83], [hw * 0.54, L * 0.88], [hw * 0.26, L * 0.95], [0, L]]

    shape = T.Shape()
    shape.moveTo(rightPts[0][0], rightPts[0][1])
    for i in range(1, len(rightPts)):
        shape.lineTo(rightPts[i][0], rightPts[i][1])
    for i in range(len(rightPts) - 2, 1 - 1, -1):
        shape.lineTo(-rightPts[i][0], rightPts[i][1])
    shape.closePath()

    geo = T.ExtrudeGeometry(shape, Obj(depth=thickness, bevelEnabled=False, curveSegments=4))
    # Map shape (x, y_shape, z_extrude) -> blade (x, y_thick, z_along)
    geo.rotateX(pi / 2)
    # After rotateX(+pi/2): (x, y, z) -> (x, -z, y), so z_extrude maps to -y; shift up by thickness/2
    pos = geo.attributes.position
    uv = geo.attributes.uv
    for i in irange(pos.count):
        px = pos.getX(i)
        py = pos.getY(i) + thickness * 0.5
        pz = pos.getZ(i)
        u = clamp(div(pz, L), 0, 1)
        lat = clamp(abs(px) / max(1e-4, hw), 0, 1)
        midribArch = arch * sin(pi * u * 0.82) - arch * 0.52 * u * u
        marginDroop = -arch * 0.26 * lat * lat * sin(pi * clamp(u, 0.05, 0.98))
        pos.setXYZ(i, px, py + midribArch + marginDroop, pz)
        if uv:
            uv.setXY(i, div(px, width) + 0.5, u)
    pos.needsUpdate = True
    if uv:
        uv.needsUpdate = True
    K.ensureOutward(geo)
    geo.computeVertexNormals()
    return geo

def buildTurnedVessel(K, parent, mat, soilMat, opts):
    rBase, rRim, potH, wallT, name = opts.rBase, opts.rRim, opts.potH, opts.wallT, opts.name
    soilY = potH - max(0.014, potH * 0.08)
    K.turnHollow(parent, mat, [[0, 0], [rBase, 0], [rBase * 1.03, potH * 0.09], [lerp(rBase, rRim, 0.72), potH * 0.74],
        [rRim, potH * 0.88], [rRim * 1.025, potH * 0.95], [rRim * 1.005, potH]], [[rRim - wallT, potH], [rRim - wallT,
        potH * 0.88], [rBase - wallT * 0.9, potH * 0.14], [0, potH * 0.14]], 0, 0, 0, 24).name = f"{text(name)}.vessel"

    soilR = rRim - wallT * 1.04
    soilPeak = soilY + min(0.018, potH * 0.06)
    K.lathe(parent, soilMat, [[0, potH * 0.15], [rBase - wallT * 1.05, potH * 0.15], [soilR, soilY - 0.004],
        [soilR * 0.72, soilY + 0.006], [soilR * 0.34, soilPeak - 0.002], [0, soilPeak]], 0, 0, 0,
        20).name = f"{text(name)}.soil"

    return Obj(soilY=soilY, soilPeak=soilPeak)

def makeWindDriver(g, pivots, maxHeight, swayGain=1.0):
    _gustOut = makeGustScratch()
    _anchorPos = [0, 0, 0]
    _windDir = [DEFAULT_WIND_DIR[0], 0, DEFAULT_WIND_DIR[2]]

    def setWind(t=undefined, strength=undefined, windDir=undefined, *_):
        if t is undefined:
            t = 0
        if strength is undefined:
            strength = 1
        if windDir is undefined:
            windDir = DEFAULT_WIND_DIR
        if not is_number(t) or not is_finite(t):
            raise RangeError(f"setWind: t must be finite (got {text(t)})")
        field = strength if get(strength, "isWindField") else None
        if not field and (not is_number(strength) or not is_finite(strength) or strength < 0):
            raise RangeError(f"setWind: strength must be a non-negative finite number (got {text(strength)})")
        dir = field.heading(t, _windDir) if field else normalizeWindDir(windDir, _windDir, Obj(strict=True))
        put(_anchorPos, 0, g.position.x)
        put(_anchorPos, 1, g.position.y)
        put(_anchorPos, 2, g.position.z)
        s = (1 if field else strength) * swayGain

        for i in range(len(pivots)):
            pv = pivots[i]
            evalWindGust(_anchorPos, t, Obj(localPos=pv.localPos, maxHeight=max(0.25, maxHeight), windDir=dir,
                trunkFreq=default(pv.freq, 0.26), trunkAmp=default(pv.trunkAmp, 0.045) * s,
                branchAmp=default(pv.branchAmp, 0.028) * s, leafAmp=default(pv.leafAmp, 0.015) * s, seed=pv.seed,
                field=field), _gustOut)
            bend = (_gustOut.trunkDeflection + _gustOut.branchDeflection + _gustOut.leafFlutter) * default(pv.rotGain,
                2.8)
            cross = _gustOut.leafFlutter * default(pv.crossGain, 2.2)
            if pv.translate:
                pv.node.position.set(pv.home[0] + _gustOut.displacement[0] * pv.translate,
                    pv.home[1] + _gustOut.displacement[1] * pv.translate, pv.home[2] + _gustOut.displacement[2]
                    * pv.translate)
            pv.node.rotation.set(pv.baseRx + bend * dir[2] + cross * dir[0], pv.baseRy + cross * 0.4,
                pv.baseRz - bend * dir[0] + cross * dir[2])

    return setWind

# ── 1. Climbing Vine (Wall-Hugging / Trellis) ────────────────────────────────
def createClimbingVine(K, parent, opts=undefined, *_):
    """Wall-hugging or trellis-mounted woody climbing vine with branching tendrils
    and staggered watertight leaf clusters (`tagProp({ mounted: true })`).
    """
    if opts is undefined:
        opts = Obj()
    fnName = "createClimbingVine"
    assertPlacementOpts(opts, fnName)
    width = 1.2 if opts.width is undefined else assertFiniteRange(opts.width, 0.25, 6.0, "width", fnName)
    height = 2.2 if opts.height is undefined else assertFiniteRange(opts.height, 0.4, 6.0, "height", fnName)
    depth = 0.16 if opts.depth is undefined else assertFiniteRange(opts.depth, 0.06, 0.6, "depth", fnName)
    stemsCount = 3 if opts.stems is undefined else assertIntegerRange(opts.stems, 1, 8, "stems", fnName)
    seed = default(opts.seed, 1)
    hasTrellis = opts.trellis is not False
    currentPalette = resolvePlantPalette(K, merge(Obj(hueLevel=(undefined if opts.season else "deep_evergreen")
        if nil(opts.hueLevel) else opts.hueLevel), opts))

    name = uid("ClimbingVine", opts.name)
    g = seat(K.anchor(parent, name), opts)
    src = createBotanicalMaterials(K, currentPalette, name)
    mats, applyPalette = src.mats, src.applyPalette

    # Optional slim architectural trellis frame flush against wall plane z = 0
    if hasTrellis:
        trellisMat = K.m.bronzeDark
        vCount = max(2, iround(width / 0.38) + 1)
        hCount = max(3, iround(height / 0.44) + 1)
        for i in range(vCount):
            x = lerp(-width * 0.48, width * 0.48, div(i, vCount - 1))
            K.boxOn(g, trellisMat, x, 0.02, 0.014, 0.016, height - 0.04, 0.014).name = f"{text(name)}.trellisV.{i}"
        for j in range(hCount):
            y = lerp(0.08, height - 0.06, div(j, hCount - 1))
            K.box(g, trellisMat, 0, y, 0.024, width * 0.98, 0.012, 0.012).name = f"{text(name)}.trellisH.{j}"

    def profileFn(u=undefined, *_):
        # Cordate ivy-leaf silhouette: broad basal lobes tapering to pointed tip
        base = math.sin(pi * power(clamp(u, 0.01, 0.99), 0.65))
        return clamp(base * (1.0 + 0.16 * math.sin(u * pi * 2)), 0.08, 1.15)
    leafGeo = createSculptedBladeGeo(K, Obj(length=0.072, width=0.056, thickness=0.0028, arch=0.008, cup=0.0022,
        segsL=5, profileFn=profileFn))

    pivots = []
    baseZ = 0.036 if hasTrellis else 0.018

    for s in irange(stemsCount):
        uStem = 0.5 if stemsCount == 1 else div(s, stemsCount - 1)
        baseX = lerp(-width * 0.34, width * 0.34, uStem)
        knots = 6
        pts = []
        for k in range(knots):
            u = div(k, knots - 1)
            swayX = math.sin(u * pi * 2.2 + seed * 1.7 + s * 2.1) * width * 0.16
            px = clamp(baseX + swayX, -width * 0.46, width * 0.46)
            py = lerp(0.03, height * (0.9 + 0.08 * hash01(seed, s * 13 + 3)), u)
            pz = baseZ + (0.012 + (depth - baseZ) * 0.45 * (0.4 + 0.6 * sin(u * pi)))
            pts.append([px, py, pz])

        vineGeo = createTaperedTubeGeo(K, pts, [0.011, 0.0032], 6, 12)
        K.solid(K.mesh(g, vineGeo, mats.stem)).name = f"{text(name)}.stem.{s}"

        # Lateral tendrils + staggered animated leaf clusters
        clustersPerStem = 5
        for c in range(clustersPerStem):
            uC = lerp(0.14, 0.94, div(c, clustersPerStem - 1))
            idxF = uC * (knots - 1)
            i0 = min(knots - 2, math.floor(idxF))
            frac = idxF - i0
            cx = lerp(pts[i0][0], pts[i0 + 1][0], frac)
            cy = lerp(pts[i0][1], pts[i0 + 1][1], frac)
            cz = lerp(pts[i0][2], pts[i0 + 1][2], frac)
            side = 1 if (s + c) % 2 == 0 else -1
            reachX = side * (0.08 + 0.08 * hash01(seed, s * 31 + c * 7))
            reachY = 0.04 + 0.05 * hash01(seed, s * 37 + c * 11)
            tipX = clamp(cx + reachX, -width * 0.48, width * 0.48)
            tipY = clamp(cy + reachY, 0.06, height - 0.04)
            tipZ = min(depth, cz + 0.035 + 0.025 * hash01(seed, s * 41 + c * 13))

            tendrilGeo = createTaperedTubeGeo(K, [[cx, cy, cz], [lerp(cx, tipX, 0.55), lerp(cy, tipY, 0.5) + 0.015,
                lerp(cz, tipZ, 0.6)], [tipX, tipY, tipZ]], [0.0045, 0.0018], 5, 6)
            K.solid(K.mesh(g, tendrilGeo, mats.stem)).name = f"{text(name)}.tendril.{s}.{c}"

            pivot = K.dynamic(g, f"{text(name)}.cluster.{s}.{c}", tipX, tipY, tipZ)
            leavesInCluster = 3
            for lf in range(leavesInCluster):
                lMat = mats.folDeep if lf == 0 else mats.folMid if lf == 1 else mats.folLit
                leaf = markAnimatedMesh(K.mesh(pivot, leafGeo, lMat, (lf - 1) * 0.024, lf % 2 * 0.018, 0.006 * lf))
                sc = 0.78 + 0.34 * hash01(seed, s * 53 + c * 17 + lf * 3)
                leaf.scale.setScalar(sc)
                leaf.rotation.set(0.32 + 0.22 * (lf - 1), side * 0.45 + (lf - 1) * 0.55, (lf - 1) * 0.24)
                leaf.name = f"{text(name)}.leaf.{s}.{c}.{lf}"

            pivots.append(Obj(node=pivot, home=[tipX, tipY, tipZ], localPos=[tipX, tipY, tipZ], baseRx=0, baseRy=0,
                baseRz=0, trunkAmp=0.018, branchAmp=0.026, leafAmp=0.018, rotGain=3.4, crossGain=2.6, translate=0.25,
                seed=seed * 17 + s * 5.3 + c * 2.1))

    setWind = makeWindDriver(g, pivots, height, 1.0)
    setWind(0, 1)

    info = Obj(width=width, height=height, depth=depth, trellis=hasTrellis, stems=stemsCount, clusters=len(pivots),
        hueLevel=currentPalette.hueLevel, palette=currentPalette)

    def setHueLevel(hueOpts=undefined, *_):
        nonlocal currentPalette
        if hueOpts is undefined:
            hueOpts = Obj()
        next_ = resolvePlantPalette(K, merge(Obj(hueLevel=currentPalette.hueLevel), hueOpts))
        currentPalette = next_
        applyPalette(next_)
        info.hueLevel = next_.hueLevel
        info.palette = next_
        return next_

    tagProp(g, Obj(id=name, mounted=True, key=bool(opts.key)))
    top = K.anchor(g, f"{text(name)}.top", 0, height, depth * 0.5)
    center = K.anchor(g, f"{text(name)}.center", 0, height * 0.5, depth * 0.5)

    return expose(g, Obj(setWind=setWind, setTime=setWind, setHueLevel=setHueLevel), Obj(top=top, center=center), info)

# ── 2. Window Planter Box ────────────────────────────────────────────────────
PLANTER_MATERIALS = freeze_data(["timber", "zinc", "stone"])

def createWindowPlanterBox(K=undefined, parent=undefined, opts=undefined, *_):
    """Timber, weathered zinc, or stone architectural window sill planter box
    overflowing with trailing ivy and flowering herbs. Grounded strictly at `y = 0`
    and proportioned for `placePropSafely(..., { strict: true })`.
    """
    if opts is undefined:
        opts = Obj()
    fnName = "createWindowPlanterBox"
    assertPlacementOpts(opts, fnName)
    width = 0.68 if opts.width is undefined else assertFiniteRange(opts.width, 0.28, 2.4, "width", fnName)
    depth = 0.22 if opts.depth is undefined else assertFiniteRange(opts.depth, 0.12, 0.55, "depth", fnName)
    height = 0.19 if opts.height is undefined else assertFiniteRange(opts.height, 0.10, 0.45, "height", fnName)
    materialKind = assertEnum(default(opts.material, "timber"), PLANTER_MATERIALS, "material", fnName)
    hasBlooms = opts.blooms is not False
    seed = default(opts.seed, 1)
    currentPalette = resolvePlantPalette(K, merge(Obj(hueLevel=(undefined if opts.season else "spring_sage")
        if nil(opts.hueLevel) else opts.hueLevel), opts))

    name = uid("WindowPlanterBox", opts.name)
    g = seat(K.anchor(parent, name), opts)
    src = createBotanicalMaterials(K, currentPalette, name)
    mats, applyPalette = src.mats, src.applyPalette

    def fn():
        z = K.m.steel.clone()
        z.color.set("#7C848A")
        z.roughness = 0.52
        z.metalness = 0.58
        z.name = f"{text(name)}.zinc"
        return z
    boxMat = fn() if materialKind == "zinc" else K.m.ashlar if materialKind == "stone" else K.m.oak
    trimMat = K.m.castIron if materialKind == "zinc" else K.m.brass
    soilMat = createSoilMaterial(K, name)

    wallT = clamp(min(width, depth) * 0.085, 0.012, 0.022)
    baseH = 0.024
    hw = width * 0.5
    hd = depth * 0.5

    # Solid base seated strictly at y = 0 + 4 closed walls + top lip rim
    K.boxOn(g, boxMat, 0, 0, 0, width, baseH, depth).name = f"{text(name)}.base"
    K.boxOn(g, boxMat, 0, baseH, hd - wallT * 0.5, width, height - baseH, wallT).name = f"{text(name)}.frontWall"
    K.boxOn(g, boxMat, 0, baseH, -hd + wallT * 0.5, width, height - baseH, wallT).name = f"{text(name)}.backWall"
    K.boxOn(g, boxMat, -hw + wallT * 0.5, baseH, 0, wallT, height - baseH, depth - wallT
        * 2).name = f"{text(name)}.leftWall"
    K.boxOn(g, boxMat, hw - wallT * 0.5, baseH, 0, wallT, height - baseH, depth - wallT
        * 2).name = f"{text(name)}.rightWall"

    # Top moulded rim strips (flush width/depth so base hull matches full hull cleanly)
    rimH = 0.014
    K.boxOn(g, trimMat, 0, height - rimH, hd - wallT * 0.4, width, rimH, wallT * 1.1).name = f"{text(name)}.rimFront"
    K.boxOn(g, trimMat, 0, height - rimH, -hd + wallT * 0.4, width, rimH, wallT * 1.1).name = f"{text(name)}.rimBack"
    # Corner strap accents
    for sx in [-1, 1]:
        for sz in [-1, 1]:
            K.boxOn(g, trimMat, sx * (hw - 0.008), 0.02, sz * (hd - 0.008), 0.018, height - 0.04,
                0.018).name = f"{text(name)}.corner.{"R" if sx > 0 else "L"}.{"F" if sz > 0 else "B"}"

    # Soil bed seated inside the trough
    soilY = height - 0.026
    K.boxOn(g, soilMat, 0, baseH, 0, width - wallT * 2.04, soilY - baseH, depth - wallT
        * 2.04).name = f"{text(name)}.soil"

    herbLeafGeo = createSculptedBladeGeo(K, Obj(length=0.048, width=0.022, thickness=0.0022, arch=0.006, cup=0.0016,
        segsL=4))
    ivyLeafGeo = createSculptedBladeGeo(K, Obj(length=0.042, width=0.032, thickness=0.0022, arch=0.005, cup=0.0014,
        segsL=4))

    pivots = []
    herbCount = clamp(iround(width / 0.12), 3, 12)

    # Upright flowering herb sprigs inside the trough
    for i in irange(herbCount):
        u = 0.5 if herbCount == 1 else div(i, herbCount - 1)
        hx = lerp(-hw + wallT + 0.055, hw - wallT - 0.055, u)
        hz = (hash01(seed, 11 + i) - 0.5) * max(0.02, depth - wallT * 2 - 0.07)
        stemH = 0.12 + 0.07 * hash01(seed, 23 + i)
        pivot = K.dynamic(g, f"{text(name)}.herb.{i}", hx, soilY, hz)

        stemPath = [[0, 0, 0], [(hash01(seed, 31 + i) - 0.5) * 0.018, stemH * 0.52, (hash01(seed,
            37 + i) - 0.5) * 0.018], [(hash01(seed, 41 + i) - 0.5) * 0.024, stemH, (hash01(seed,
            43 + i) - 0.5) * 0.024]]
        stemGeo = createTaperedTubeGeo(K, stemPath, [0.0036, 0.0016], 5, 6)
        markAnimatedMesh(K.mesh(pivot, stemGeo, mats.stem)).name = f"{text(name)}.herbStem.{i}"

        # Leaves spring from the stem where it really is, bends included.
        stemCurve = T.CatmullRomCurve3([T.Vector3(*p) for p in stemPath])
        for k in range(4):
            az = k * 1.57 + i * 0.7
            at = stemCurve.getPoint(lerp(0.32, 0.85, div(k, 3)))
            lf = markAnimatedMesh(K.mesh(pivot, herbLeafGeo, mats.folLit if k > 1 else mats.folMid, at.x, at.y, at.z))
            lf.rotation.set(-0.35, az, 0)
            lf.name = f"{text(name)}.herbLeaf.{i}.{k}"

        if hasBlooms:
            topX = (hash01(seed, 41 + i) - 0.5) * 0.024
            topZ = (hash01(seed, 43 + i) - 0.5) * 0.024
            for b in range(3):
                ba = b * tau / 3 + i * 0.5
                bl = markAnimatedMesh(K.egg(pivot, mats.bloomLit if b == 0 else mats.bloom, topX + cos(ba) * 0.0075,
                    stemH + 0.006 + b * 0.003, topZ + sin(ba) * 0.0075, 0.010, 0.011, 0.010, 8))
                bl.name = f"{text(name)}.herbBloom.{i}.{b}"

        pivots.append(Obj(node=pivot, home=[hx, soilY, hz], localPos=[hx, soilY + stemH, hz], baseRx=0, baseRy=0,
            baseRz=0, trunkAmp=0.016, branchAmp=0.022, leafAmp=0.014, rotGain=3.0, crossGain=2.2, translate=0,
            seed=seed * 13 + i * 2.9))

    # Trailing ivy runners draping modestly over the front rim (strictly above y >= 0.035 so localMinY === 0)
    runnerCount = clamp(iround(width / 0.16), 2, 8)
    for r in irange(runnerCount):
        u = 0.5 if runnerCount == 1 else div(r + 0.5, runnerCount)
        rx = lerp(-hw + 0.06, hw - 0.06, u)
        dropLen = min(height - 0.045, 0.08 + 0.05 * hash01(seed, 71 + r))
        pivot = K.dynamic(g, f"{text(name)}.ivyRunner.{r}", rx, height - 0.005, hd - wallT * 0.5)

        runnerPath = [
# Rooted in the soil, up behind the rim, over it, and down clear of the front.
[0, -0.027, -wallT * 0.5 - 0.013], [0, 0.002, -wallT * 0.5 - 0.009], [0, 0.0105, 0.001], [0, 0.003,
    wallT * 0.65 + 0.011], [(hash01(seed, 83 + r) - 0.5) * 0.022, -dropLen * 0.5, wallT * 0.65 + 0.018], [(hash01(seed,
    89 + r) - 0.5) * 0.032, -dropLen, wallT * 0.65 + 0.017]]
        runnerGeo = createTaperedTubeGeo(K, runnerPath, [0.0032, 0.0014], 5, 7)
        runnerCurve = T.CatmullRomCurve3([T.Vector3(*p) for p in runnerPath])
        # Point of the runner at a height on its way down the front.
        def hangingAt(y):
            best = runnerCurve.getPoint(1)
            for q in range(60 + 1):
                p = runnerCurve.getPoint(0.5 + div(q, 120))
                if abs(p.y - y) < abs(best.y - y):
                    best = p
            return best
        markAnimatedMesh(K.mesh(pivot, runnerGeo, mats.stem)).name = f"{text(name)}.ivyStem.{r}"

        for k in range(3):
            uk = div(k + 1, 3)
            at = hangingAt(-dropLen * uk * 0.88)
            side = 1 if k % 2 == 0 else -1
            lf = markAnimatedMesh(K.mesh(pivot, ivyLeafGeo, mats.folLit if k == 2 else mats.folDeep,
                at.x + side * 0.0015, at.y, at.z))
            lf.rotation.set(0.65, side * 0.55, side * 0.15)
            lf.name = f"{text(name)}.ivyLeaf.{r}.{k}"

        pivots.append(Obj(node=pivot, home=[rx, height - 0.005, hd - wallT * 0.5], localPos=[rx, height, hd], baseRx=0,
            baseRy=0, baseRz=0, trunkAmp=0.012, branchAmp=0.020, leafAmp=0.014, rotGain=2.6, crossGain=2.0, translate=0,
            seed=seed * 29 + r * 4.1))

    setWind = makeWindDriver(g, pivots, height + 0.2, 0.85)
    setWind(0, 1)

    info = Obj(width=width, depth=depth, height=height, material=materialKind, blooms=hasBlooms,
        hueLevel=currentPalette.hueLevel, palette=currentPalette)

    def setHueLevel(hueOpts=undefined, *_):
        nonlocal currentPalette
        if hueOpts is undefined:
            hueOpts = Obj()
        next_ = resolvePlantPalette(K, merge(Obj(hueLevel=currentPalette.hueLevel), hueOpts))
        currentPalette = next_
        applyPalette(next_)
        info.hueLevel = next_.hueLevel
        info.palette = next_
        return next_

    tagProp(g, Obj(id=name, key=bool(opts.key)))
    top = K.anchor(g, f"{text(name)}.top", 0, height + 0.16, 0)
    return expose(g, Obj(setWind=setWind, setTime=setWind, setHueLevel=setHueLevel), Obj(top=top), info)

# ── 3. Sculpted Topiary / Boxwood Hedge Row ──────────────────────────────────
def createHedgeRow(K, parent, opts=undefined, *_):
    """Sculpted topiary/boxwood garden hedge with organic lobed foliage clusters
    and optional ashlar stone curb, tagged as a solid `tagFurniture` barrier.
    """
    if opts is undefined:
        opts = Obj()
    fnName = "createHedgeRow"
    assertPlacementOpts(opts, fnName)
    length = 2.4 if js_length(opts) is undefined else assertFiniteRange(js_length(opts), 0.5, 12.0, "length", fnName)
    height = 1.05 if get(opts, "height") is undefined else assertFiniteRange(get(opts, "height"), 0.35, 2.8, "height",
        fnName)
    depth = 0.56 if get(opts, "depth") is undefined else assertFiniteRange(get(opts, "depth"), 0.24, 1.4, "depth",
        fnName)
    hasPlinth = get(opts, "plinth") is not False
    seed = default(get(opts, "seed"), 1)
    currentPalette = resolvePlantPalette(K, merge(Obj(hueLevel=(undefined if get(opts,
        "season") else "deep_evergreen") if nil(get(opts, "hueLevel")) else get(opts, "hueLevel")), opts))

    name = uid("HedgeRow", get(opts, "name"))
    g = seat(K.anchor(parent, name), opts)
    src = createBotanicalMaterials(K, currentPalette, name)
    mats, applyPalette = src.mats, src.applyPalette
    soilMat = createSoilMaterial(K, name)

    plinthH = min(0.14, height * 0.16) if hasPlinth else 0
    if hasPlinth:
        K.boxOn(g, K.m.ashlar, 0, 0, 0, length, plinthH, depth).name = f"{text(name)}.plinth"
        K.boxOn(g, soilMat, 0, plinthH - 0.002, 0, length - 0.08, 0.02, depth - 0.08).name = f"{text(name)}.soil"

    hedgeBaseY = plinthH + 0.01 if hasPlinth else 0
    hedgeH = height - hedgeBaseY
    # Core sculpted boxwood volume (static, slightly inset so organic lobes wrap it seamlessly)
    K.roundedBox(g, mats.folDeep, 0, hedgeBaseY + hedgeH * 0.48, 0, max(0.2, length - 0.08), max(0.15, hedgeH * 0.88),
        max(0.12, depth - 0.08), Obj(radius=min(0.06, depth * 0.14), segments=2)).name = f"{text(name)}.core"

    # Woody interior base trunks when unplinthed so hedge roots visibly meet y = 0
    postCount = max(2, iround(length / 0.65))
    for i in range(postCount):
        px = lerp(-length * 0.38, length * 0.38, div(i, postCount - 1))
        K.cylOn(g, mats.stem, px, plinthH if hasPlinth else 0, 0, 0.028, hedgeH * 0.45,
            8).name = f"{text(name)}.trunk.{i}"

    # Sculpted organic lobed clusters across top, front, back, and end caps
    pivots = []
    cols = max(3, iround(length / 0.34))
    stepX = (length - 0.18) / max(1, cols - 1)

    for c in range(cols):
        cx = 0 if cols == 1 else -length * 0.5 + 0.09 + c * stepX

        # Crown top lobes
        topY = hedgeBaseY + hedgeH * (0.86 + 0.06 * hash01(seed, c * 11 + 1))
        topZ = (hash01(seed, c * 11 + 2) - 0.5) * depth * 0.22
        rx = min(stepX * 0.68, depth * 0.44)
        ry = min(hedgeH * 0.18, 0.16)
        rz = depth * (0.38 + 0.08 * hash01(seed, c * 11 + 3))

        crownPivot = K.dynamic(g, f"{text(name)}.topLobe.{c}", cx, topY, topZ)
        markAnimatedMesh(K.egg(crownPivot, mats.folLit if c % 2 == 0 else mats.folMid, 0, 0, 0, rx, ry, rz,
            12)).name = f"{text(name)}.crownMesh.{c}"
        pivots.append(Obj(node=crownPivot, home=[cx, topY, topZ], localPos=[cx, topY, topZ], baseRx=0, baseRy=0,
            baseRz=0, trunkAmp=0.012, branchAmp=0.016, leafAmp=0.010, rotGain=1.4, crossGain=1.1, translate=0.18,
            seed=seed * 19 + c * 3.7))

        # Side organic contour lobes (front & back)
        for side in [-1, 1]:
            sy = hedgeBaseY + hedgeH * (0.45 + 0.25 * hash01(seed, c * 23 + (5 if side > 0 else 9)))
            sz = side * (depth * 0.36)
            sidePivot = K.dynamic(g, f"{text(name)}.sideLobe.{c}.{"F" if side > 0 else "B"}", cx, sy, sz)
            markAnimatedMesh(K.egg(sidePivot, mats.folMid if side > 0 else mats.folDeep, 0, 0, 0, rx * 0.92,
                hedgeH * 0.26, depth * 0.16, 10)).name = f"{text(name)}.sideMesh.{c}.{"F" if side > 0 else "B"}"
            pivots.append(Obj(node=sidePivot, home=[cx, sy, sz], localPos=[cx, sy, sz], baseRx=0, baseRy=0, baseRz=0,
                trunkAmp=0.008, branchAmp=0.012, leafAmp=0.009, rotGain=1.1, crossGain=0.9, translate=0.14,
                seed=seed * 31 + c * 4.3 + (1.1 if side > 0 else 2.7)))

    setWind = makeWindDriver(g, pivots, height, 0.75)
    setWind(0, 1)

    solid = solidSpan("hedge", -length * 0.5, length * 0.5, 0, height, -depth * 0.5, depth * 0.5)
    tagFurniture(g, Obj(id=name, kind="hedge_row", solids=[solid], grounded=True, corridorExempt=bool(get(opts,
        "corridorExempt"))))

    info = Obj(length=length, height=height, depth=depth, plinth=hasPlinth, lobes=len(pivots),
        hueLevel=currentPalette.hueLevel, palette=currentPalette, solid=solid)

    def setHueLevel(hueOpts=undefined, *_):
        nonlocal currentPalette
        if hueOpts is undefined:
            hueOpts = Obj()
        next_ = resolvePlantPalette(K, merge(Obj(hueLevel=currentPalette.hueLevel), hueOpts))
        currentPalette = next_
        applyPalette(next_)
        info.hueLevel = next_.hueLevel
        info.palette = next_
        return next_

    top = K.anchor(g, f"{text(name)}.top", 0, height, 0)
    return expose(g, Obj(setWind=setWind, setTime=setWind, setHueLevel=setHueLevel), Obj(top=top), info)

# ── 4. Flowering Shrub (Lavender / Hydrangea / Rose / Camellia) ──────────────
SHRUB_VARIANTS = freeze_data(Obj(lavender=freeze_data(Obj(defaultHueLevel="spring_sage", bloomBaseHex="#846BB2",
    bloomLitBaseHex="#A68ED0")), hydrangea=freeze_data(Obj(defaultHueLevel="summer_olive", bloomBaseHex="#6F8EC0",
    bloomLitBaseHex="#95B1DC")), rose=freeze_data(Obj(defaultHueLevel="deep_evergreen", bloomBaseHex="#B65460",
    bloomLitBaseHex="#D17A84")), camellia=freeze_data(Obj(defaultHueLevel="deep_evergreen", bloomBaseHex="#CA8490",
    bloomLitBaseHex="#E0A8B2"))))
SHRUB_VESSELS = freeze_data(["ceramic", "terracotta", "stone", "brass"])

def createFloweringShrub(K, parent, opts=undefined, *_):
    """Flowering shrub (`variant: 'lavender' | 'hydrangea' | 'rose' | 'camellia'`)
    with customizable foliage & bloom OKLCH hue levels, floor-standing or potted
    (`y = 0`, `tagProp`).
    """
    if opts is undefined:
        opts = Obj()
    fnName = "createFloweringShrub"
    assertPlacementOpts(opts, fnName)
    variant = assertEnum(default(opts.variant, "hydrangea"), keys(SHRUB_VARIANTS), "variant", fnName)
    potted = bool(opts.potted)
    vessel = assertEnum(default(opts.vessel, "terracotta"), SHRUB_VESSELS, "vessel", fnName)
    height = 0.78 if opts.height is undefined else assertFiniteRange(opts.height, 0.25, 2.0, "height", fnName)
    spread = 0.58 if opts.spread is undefined else assertFiniteRange(opts.spread, 0.2, 1.8, "spread", fnName)
    seed = default(opts.seed, 1)

    vSpec = SHRUB_VARIANTS[variant]
    basePaletteOpts = Obj(hueLevel=(undefined if opts.season else vSpec.defaultHueLevel) if nil(opts.hueLevel)
        else opts.hueLevel, season=opts.season, hueShiftDeg=opts.hueShiftDeg, chromaScale=opts.chromaScale,
        lightnessShift=opts.lightnessShift, bloomHueLevel=opts.bloomHueLevel, bloomHueShiftDeg=opts.bloomHueShiftDeg,
        bloomBaseHex=undefined if opts.bloomHueLevel else vSpec.bloomBaseHex, bloomLitBaseHex=undefined
        if opts.bloomHueLevel else vSpec.bloomLitBaseHex)
    currentPalette = resolvePlantPalette(K, basePaletteOpts)

    name = uid("FloweringShrub", opts.name)
    g = seat(K.anchor(parent, name), opts)
    src = createBotanicalMaterials(K, currentPalette, name)
    mats, applyPalette = src.mats, src.applyPalette
    soilMat = createSoilMaterial(K, name)

    baseY = 0
    if potted:
        potH = clamp(height * 0.34, 0.14, 0.42)
        rRim = clamp(spread * 0.34, 0.08, 0.28)
        rBase = rRim * 0.76
        potMat = createVesselMaterial(K, vessel, name)
        built = buildTurnedVessel(K, g, potMat, soilMat, Obj(rBase=rBase, rRim=rRim, potH=potH, wallT=clamp(rRim * 0.12,
            0.011, 0.022), name=name))
        baseY = built.soilY
    else:
        # Grounded organic loam root mound strictly seated at y = 0
        moundR = clamp(spread * 0.34, 0.09, 0.36)
        moundH = clamp(height * 0.08, 0.025, 0.075)
        K.lathe(g, soilMat, [[0, 0], [moundR, 0], [moundR * 0.92, moundH * 0.42], [moundR * 0.52, moundH * 0.85], [0,
            moundH]], 0, 0, 0, 18).name = f"{text(name)}.rootMound"
        baseY = moundH * 0.65

    shrubH = max(0.18, height - baseY)
    halfSpread = spread * 0.5
    pivots = []

    if variant == "lavender":
        # Mounded basal foliage cushions + slender radiating flower spikes with tiered floret whorls
        cushionCount = 6
        basalCenterY = baseY + shrubH * 0.24
        basalRy = shrubH * 0.19
        for i in range(cushionCount):
            az = i * tau / cushionCount + hash01(seed, 5 + i) * 0.4
            dist = halfSpread * 0.34
            lobe = K.dynamic(g, f"{text(name)}.basal.{i}", cos(az) * dist, basalCenterY, sin(az) * dist)
            markAnimatedMesh(K.egg(lobe, mats.folDeep if i % 2 == 0 else mats.folMid, 0, 0, 0, halfSpread * 0.40,
                basalRy, halfSpread * 0.36, 10)).name = f"{text(name)}.basalMesh.{i}"
            pivots.append(Obj(node=lobe, home=[cos(az) * dist, basalCenterY, sin(az) * dist], localPos=[cos(az) * dist,
                basalCenterY + basalRy * 0.5, sin(az) * dist], baseRx=0, baseRy=0, baseRz=0, trunkAmp=0.012,
                branchAmp=0.014, leafAmp=0.008, rotGain=1.5, crossGain=1.1, translate=0, seed=seed * 11 + i * 2.3))

        spikes = 13
        for i in range(spikes):
            ring = 0.35 if i < 5 else 0.78
            az = i * 2.399963 + hash01(seed, 21 + i) * 0.25
            sx = cos(az) * halfSpread * 0.22 * ring
            sz = sin(az) * halfSpread * 0.22 * ring
            sLen = shrubH * lerp(0.98, 0.76, ring) * (0.9 + 0.18 * hash01(seed, 37 + i))
            tilt = lerp(0.14, 0.46, ring)

            pivot = K.dynamic(g, f"{text(name)}.spike.{i}", sx, baseY + shrubH * 0.12, sz)
            pivot.rotation.order = "YXZ"
            stemGeo = createTaperedTubeGeo(K, [[0, 0, 0], [0, sLen * 0.55, sLen * 0.08], [0, sLen, sLen * 0.14]],
                [0.0038, 0.0018], 5, 6)
            markAnimatedMesh(K.mesh(pivot, stemGeo, mats.folLit)).name = f"{text(name)}.spikeStem.{i}"

            # Tiered lavender floret whorls along upper 32% of spike
            for w in range(4):
                uw = lerp(0.70, 0.99, div(w, 3))
                rFloret = lerp(0.014, 0.007, div(w, 3)) * clamp(height / 0.78, 0.6, 1.5)
                markAnimatedMesh(K.egg(pivot, mats.bloomLit if w >= 2 else mats.bloom, 0, sLen * uw, sLen * 0.14 * uw,
                    rFloret, rFloret * 1.45, rFloret, 8)).name = f"{text(name)}.floret.{i}.{w}"

            pivots.append(Obj(node=pivot, home=[sx, baseY + shrubH * 0.12, sz], localPos=[sx, baseY + sLen, sz],
                baseRx=tilt, baseRy=az, baseRz=0, trunkAmp=0.032, branchAmp=0.038, leafAmp=0.022, rotGain=3.4,
                crossGain=2.6, translate=0, seed=seed * 17 + i * 3.1))
    else:
        # Hydrangea, Rose, Camellia: branching woody shrub canopy + variant-sculpted blooms
        leafGeo = createSculptedBladeGeo(K, Obj(length=(0.085 if variant == "hydrangea" else 0.068
            if variant == "camellia" else 0.056) * clamp(spread / 0.58, 0.65, 1.4), width=(0.062
            if variant == "hydrangea" else 0.038 if variant == "camellia" else 0.034) * clamp(spread / 0.58, 0.65, 1.4),
            thickness=0.0028, arch=0.010, cup=0.0024, segsL=5))

        branchCount = 7 if variant == "hydrangea" else 6 if variant == "rose" else 8
        # Inner foliage core cushion
        K.egg(g, mats.folDeep, 0, baseY + shrubH * 0.36, 0, halfSpread * 0.55, shrubH * 0.32, halfSpread * 0.55,
            12).name = f"{text(name)}.coreCanopy"

        for i in range(branchCount):
            inner = i < 2
            az = i * 2.399963 + hash01(seed, 19 + i) * 0.3
            reach = halfSpread * (0.32 if inner else 0.72) * (0.88 + 0.2 * hash01(seed, 29 + i))
            topY = shrubH * (0.92 if inner else 0.68 + 0.18 * hash01(seed, 41 + i))

            pivot = K.dynamic(g, f"{text(name)}.branch.{i}", 0, baseY + 0.02, 0)
            pivot.rotation.order = "YXZ"

            bGeo = createTaperedTubeGeo(K, [[0, 0, 0], [0, topY * 0.48, reach * 0.46], [0, topY, reach]], [0.0085,
                0.0036], 6, 7)
            markAnimatedMesh(K.mesh(pivot, bGeo, mats.stem)).name = f"{text(name)}.cane.{i}"

            # Foliage cluster along upper branch
            for l in range(4):
                ul = lerp(0.42, 0.88, div(l, 3))
                side = 1 if l % 2 == 0 else -1
                lf = markAnimatedMesh(K.mesh(pivot, leafGeo, mats.folLit if l > 1 else mats.folMid, side * 0.012,
                    topY * ul, reach * ul))
                lf.rotation.set(-0.2 + ul * 0.3, side * 0.9 + (0.2 if l % 2 else -0.2), side * 0.15)
                lf.name = f"{text(name)}.leaf.{i}.{l}"

            # Variant-specific watertight bloom head at branch tip
            bloomScale = clamp(spread / 0.58, 0.65, 1.45)
            if variant == "hydrangea":
                # Lush globular corymb head of clustered florets
                headR = 0.056 * bloomScale
                markAnimatedMesh(K.egg(pivot, mats.bloom, 0, topY + headR * 0.45, reach, headR, headR * 0.86, headR,
                    12)).name = f"{text(name)}.corymb.{i}"
                for f in range(5):
                    fa = f * tau / 5 + i
                    markAnimatedMesh(K.egg(pivot, mats.bloomLit if f % 2 == 0 else mats.bloom, cos(fa) * headR * 0.56,
                        topY + headR * (0.62 + 0.25 * (f % 2)), reach + sin(fa) * headR * 0.56, headR * 0.48,
                        headR * 0.44, headR * 0.48, 8)).name = f"{text(name)}.floret.{i}.{f}"
            elif variant == "rose":
                # Sculpted spiral-cupped rosette (inner bud + 5 cupped outer petals)
                rR = 0.026 * bloomScale
                markAnimatedMesh(K.egg(pivot, mats.bloom, 0, topY + rR * 0.8, reach, rR * 0.72, rR * 0.95, rR * 0.72,
                    10)).name = f"{text(name)}.roseBud.{i}"
                for p in range(5):
                    pa = p * tau / 5 + i * 0.6
                    pet = markAnimatedMesh(K.egg(pivot, mats.bloomLit if p % 2 == 0 else mats.bloom,
                        cos(pa) * rR * 0.68, topY + rR * 0.88, reach + sin(pa) * rR * 0.68, rR * 0.58, rR * 0.72,
                        rR * 0.34, 8))
                    pet.rotation.set(0.32 * sin(pa), pa, -0.32 * cos(pa))
                    pet.name = f"{text(name)}.rosePetal.{i}.{p}"
            else:
                # Camellia: formal symmetrical double rosette with golden stamen center
                cR = 0.032 * bloomScale
                for p in range(6):
                    pa = p * tau / 6 + i * 0.4
                    pet = markAnimatedMesh(K.egg(pivot, mats.bloomLit if p % 2 == 0 else mats.bloom,
                        cos(pa) * cR * 0.62, topY + cR * 0.42, reach + sin(pa) * cR * 0.62, cR * 0.58, cR * 0.30,
                        cR * 0.42, 8))
                    pet.rotation.y = pa
                    pet.name = f"{text(name)}.camelliaPetal.{i}.{p}"
                markAnimatedMesh(K.egg(pivot, K.m.gold, 0, topY + cR * 0.52, reach, cR * 0.22, cR * 0.18, cR * 0.22,
                    8)).name = f"{text(name)}.stamen.{i}"

            pivots.append(Obj(node=pivot, home=[0, baseY + 0.02, 0], localPos=[cos(az) * reach, baseY + topY,
                sin(az) * reach], baseRx=0, baseRy=az, baseRz=0, trunkAmp=0.022, branchAmp=0.028, leafAmp=0.016,
                rotGain=2.5, crossGain=2.0, translate=0, seed=seed * 23 + i * 3.7))

    setWind = makeWindDriver(g, pivots, height, 0.9)
    setWind(0, 1)

    info = Obj(variant=variant, potted=potted, vessel=vessel if potted else None, height=height, spread=spread,
        hueLevel=currentPalette.hueLevel, palette=currentPalette)

    def setHueLevel(hueOpts=undefined, *_):
        nonlocal currentPalette
        if hueOpts is undefined:
            hueOpts = Obj()
        next_ = resolvePlantPalette(K, merge(Obj(hueLevel=currentPalette.hueLevel,
            bloomBaseHex=undefined if hueOpts.bloomHueLevel else vSpec.bloomBaseHex,
            bloomLitBaseHex=undefined if hueOpts.bloomHueLevel else vSpec.bloomLitBaseHex), hueOpts))
        currentPalette = next_
        applyPalette(next_)
        info.hueLevel = next_.hueLevel
        info.palette = next_
        return next_

    tagProp(g, Obj(id=name, key=bool(opts.key)))
    crown = K.anchor(g, f"{text(name)}.crown", 0, height * 0.82, 0)
    return expose(g, Obj(setWind=setWind, setTime=setWind, setHueLevel=setHueLevel), Obj(crown=crown), info)

# ── 5. Monstera Planter ──────────────────────────────────────────────────────
PLANTER_VESSELS = freeze_data(["ceramic", "brass", "stone"])

def createMonsteraPlanter(K=undefined, parent=undefined, opts=undefined, *_):
    """Architectural Monstera deliciosa with watertight fenestrated-silhouette broad
    leaves in a ceramic, brass, or stone vessel (`y = 0`, `tagProp`).
    """
    if opts is undefined:
        opts = Obj()
    fnName = "createMonsteraPlanter"
    assertPlacementOpts(opts, fnName)
    vessel = assertEnum(default(opts.vessel, "ceramic"), PLANTER_VESSELS, "vessel", fnName)
    height = 1.05 if opts.height is undefined else assertFiniteRange(opts.height, 0.45, 2.2, "height", fnName)
    leafCount = 7 if opts.leafCount is undefined else assertIntegerRange(opts.leafCount, 3, 14, "leafCount", fnName)
    scale = 1.0 if opts.scale is undefined else assertFiniteRange(opts.scale, 0.5, 2.0, "scale", fnName)
    seed = default(opts.seed, 1)
    currentPalette = resolvePlantPalette(K, merge(Obj(hueLevel=(undefined if opts.season else "tropical_emerald")
        if nil(opts.hueLevel) else opts.hueLevel), opts))

    name = uid("MonsteraPlanter", opts.name)
    g = seat(K.anchor(parent, name), opts)
    src = createBotanicalMaterials(K, currentPalette, name)
    mats, applyPalette = src.mats, src.applyPalette
    vesselMat = createVesselMaterial(K, vessel, name)
    soilMat = createSoilMaterial(K, name)

    potH = clamp(height * 0.34, 0.18, 0.52) * scale
    rRim = clamp(height * 0.16, 0.095, 0.28) * scale
    rBase = rRim * 0.80
    soilY = buildTurnedVessel(K, g, vesselMat, soilMat, Obj(rBase=rBase, rRim=rRim, potH=potH, wallT=clamp(rRim * 0.11,
        0.012, 0.024), name=name)).soilY

    # Short central coir/bark support cane seated in soil
    caneH = (height - potH) * 0.42 * scale
    K.cylOn(g, mats.stem, 0, soilY - 0.01, 0, 0.018 * scale, caneH, 10).name = f"{text(name)}.mossCane"

    leafBaseGeo = createFenestratedLeafGeo(K, Obj(length=0.32 * scale * clamp(height / 1.05, 0.65, 1.5),
        width=0.27 * scale * clamp(height / 1.05, 0.65, 1.5), thickness=0.0052 * scale, arch=0.044 * scale))

    pivots = []
    plantSpan = max(0.28, (height - potH) * scale)

    for i in irange(leafCount):
        u = i / max(1, leafCount - 1)
        az = i * 2.399963 + hash01(seed, 11 + i) * 0.28
        petioleH = plantSpan * lerp(0.46, 0.94, u) * (0.9 + 0.16 * hash01(seed, 23 + i))
        petioleReach = rRim * lerp(1.55, 0.82, u) * (0.92 + 0.18 * hash01(seed, 31 + i))

        pivot = K.dynamic(g, f"{text(name)}.petiolePivot.{i}", 0, soilY + caneH * u * 0.32, 0)
        pivot.rotation.order = "YXZ"

        petioleGeo = createTaperedTubeGeo(K, [[0, 0, 0], [0, petioleH * 0.56, petioleReach * 0.36], [0, petioleH,
            petioleReach]], [0.0095 * scale, 0.0046 * scale], 7, 9)
        markAnimatedMesh(K.mesh(pivot, petioleGeo, mats.folDeep)).name = f"{text(name)}.petiole.{i}"

        leafMat = mats.folDeep if i < 2 else mats.folMid if i < leafCount - 2 else mats.folLit
        leafMesh = markAnimatedMesh(K.mesh(pivot, leafBaseGeo, leafMat, 0, petioleH, petioleReach))
        lfScale = lerp(0.76, 1.08, 1 - abs(u - 0.55))
        leafMesh.scale.setScalar(lfScale)
        leafMesh.rotation.set(lerp(0.42, 0.16, u), 0, (hash01(seed, 47 + i) - 0.5) * 0.18)
        leafMesh.name = f"{text(name)}.leaf.{i}"

        pivots.append(Obj(node=pivot, home=[0, soilY + caneH * u * 0.32, 0], localPos=[cos(az) * petioleReach,
            soilY + petioleH, sin(az) * petioleReach], baseRx=0, baseRy=az, baseRz=0, trunkAmp=0.024, branchAmp=0.026,
            leafAmp=0.014, rotGain=2.0, crossGain=1.5, translate=0, seed=seed * 19 + i * 3.3))

    setWind = makeWindDriver(g, pivots, height * scale, 0.8)
    setWind(0, 1)

    info = Obj(vessel=vessel, height=height * scale, leafCount=leafCount, scale=scale, potHeight=potH,
        hueLevel=currentPalette.hueLevel, palette=currentPalette)

    def setHueLevel(hueOpts=undefined, *_):
        nonlocal currentPalette
        if hueOpts is undefined:
            hueOpts = Obj()
        next_ = resolvePlantPalette(K, merge(Obj(hueLevel=currentPalette.hueLevel), hueOpts))
        currentPalette = next_
        applyPalette(next_)
        info.hueLevel = next_.hueLevel
        info.palette = next_
        return next_

    tagProp(g, Obj(id=name, key=bool(opts.key)))
    crown = K.anchor(g, f"{text(name)}.crown", 0, potH + plantSpan * 0.85, 0)
    return expose(g, Obj(setWind=setWind, setTime=setWind, setHueLevel=setHueLevel), Obj(crown=crown), info)

# ── 6. Indoor Palm (Parlor / Fan Fronds) ─────────────────────────────────────
PALM_VARIANTS = freeze_data(["parlor", "fan"])

def createIndoorPalm(K, parent, opts=undefined, *_):
    """Architectural indoor palm (`variant: 'parlor' | 'fan'`) with arching
    watertight fronds in a ceramic, brass, or stone vessel (`y = 0`, `tagProp`).
    """
    if opts is undefined:
        opts = Obj()
    fnName = "createIndoorPalm"
    assertPlacementOpts(opts, fnName)
    vessel = assertEnum(default(opts.vessel, "stone"), PLANTER_VESSELS, "vessel", fnName)
    variant = assertEnum(default(opts.variant, "parlor"), PALM_VARIANTS, "variant", fnName)
    height = 1.35 if opts.height is undefined else assertFiniteRange(opts.height, 0.55, 2.8, "height", fnName)
    frondCount = 9 if opts.frondCount is undefined else assertIntegerRange(opts.frondCount, 4, 16, "frondCount", fnName)
    scale = 1.0 if opts.scale is undefined else assertFiniteRange(opts.scale, 0.5, 2.0, "scale", fnName)
    seed = default(opts.seed, 1)
    currentPalette = resolvePlantPalette(K, merge(Obj(hueLevel=(undefined if opts.season else "tropical_emerald")
        if nil(opts.hueLevel) else opts.hueLevel), opts))

    name = uid("IndoorPalm", opts.name)
    g = seat(K.anchor(parent, name), opts)
    src = createBotanicalMaterials(K, currentPalette, name)
    mats, applyPalette = src.mats, src.applyPalette
    vesselMat = createVesselMaterial(K, vessel, name)
    soilMat = createSoilMaterial(K, name)

    potH = clamp(height * 0.28, 0.20, 0.54) * scale
    rRim = clamp(height * 0.14, 0.11, 0.29) * scale
    rBase = rRim * 0.78
    soilY = buildTurnedVessel(K, g, vesselMat, soilMat, Obj(rBase=rBase, rRim=rRim, potH=potH, wallT=clamp(rRim * 0.11,
        0.012, 0.024), name=name)).soilY

    # Ringed palm cluster canes rising from the soil collar
    caneCount = 3
    caneTopY = soilY + clamp((height - potH) * 0.18, 0.08, 0.26) * scale
    for c in range(caneCount):
        ca = c * tau / caneCount + 0.5
        cx = cos(ca) * rRim * 0.22
        cz = sin(ca) * rRim * 0.22
        cGeo = createTaperedTubeGeo(K, [[cx * 0.6, soilY - 0.01, cz * 0.6], [cx, lerp(soilY, caneTopY, 0.55), cz],
            [cx * 1.15, caneTopY + (c - 1) * 0.03 * scale, cz * 1.15]], [0.018 * scale, 0.012 * scale], 7, 6)
        K.solid(K.mesh(g, cGeo, mats.stem)).name = f"{text(name)}.cane.{c}"

    frondLen = max(0.35, (height - potH) * 0.92 * scale)
    leafletGeo = createSculptedBladeGeo(K, Obj(length=(0.18 if variant == "parlor" else 0.24) * scale * clamp(height
        / 1.35, 0.65, 1.5), width=(0.022 if variant == "parlor" else 0.030) * scale * clamp(height / 1.35, 0.65, 1.5),
        thickness=0.0022 * scale, arch=0.028 * scale, cup=0.0018 * scale, segsL=5))

    pivots = []
    for i in irange(frondCount):
        u = i / max(1, frondCount - 1)
        inner = i < math.ceil(frondCount * 0.35)
        az = i * 2.399963 + hash01(seed, 17 + i) * 0.22
        fLen = frondLen * (0.86 if inner else 1.0) * (0.88 + 0.22 * hash01(seed, 29 + i))
        archReach = fLen * (0.42 if inner else 0.68)
        archPeak = fLen * (0.92 if inner else 0.78)
        tipY = fLen * (0.88 if inner else 0.56)

        pivot = K.dynamic(g, f"{text(name)}.frondPivot.{i}", cos(az) * rRim * 0.14, lerp(soilY + 0.04 * scale, caneTopY,
            u), sin(az) * rRim * 0.14)
        pivot.rotation.order = "YXZ"

        rachisPts = [[0, 0, 0], [0, archPeak * 0.66, archReach * 0.34], [0, archPeak, archReach * 0.72], [0, tipY,
            archReach]]
        rachisGeo = createTaperedTubeGeo(K, rachisPts, [0.0068 * scale, 0.0020 * scale], 6, 10)
        markAnimatedMesh(K.mesh(pivot, rachisGeo, mats.folDeep)).name = f"{text(name)}.rachis.{i}"

        frondMat = mats.folLit if inner else mats.folMid if i % 2 == 0 else mats.folDeep

        if variant == "parlor":
            # Paired opposite drooping lanceolate leaflets along the arching rachis
            curve = T.CatmullRomCurve3([T.Vector3(p[0], p[1], p[2]) for p in rachisPts])
            pairs = 7
            pt = T.Vector3()
            tan = T.Vector3()
            for p in range(pairs):
                up = lerp(0.28, 0.94, div(p, pairs - 1))
                curve.getPointAt(up, pt)
                curve.getTangentAt(up, tan).normalize()
                pitch = math.atan2(-float(tan.y), max(0.05, tan.z))
                pScale = lerp(0.75, 1.05, math.sin(pi * up)) * lerp(1.0, 0.52, up)
                for side in [-1, 1]:
                    lf = markAnimatedMesh(K.mesh(pivot, leafletGeo, mats.folLit if p >= pairs - 2 else frondMat, pt.x,
                        pt.y, pt.z))
                    lf.scale.setScalar(pScale)
                    lf.rotation.set(pitch + 0.18, side * (pi * 0.36 + up * 0.14), side * -0.18)
                    lf.name = f"{text(name)}.leaflet.{i}.{p}.{"R" if side > 0 else "L"}"
            # Terminal leaflet
            curve.getPointAt(1, pt)
            term = markAnimatedMesh(K.mesh(pivot, leafletGeo, mats.folLit, pt.x, pt.y, pt.z))
            term.scale.setScalar(0.55)
            term.rotation.set(0.45, 0, 0)
            term.name = f"{text(name)}.terminal.{i}"
        else:
            # Fan palm: radiating pleated palmate blade array at the petiole apex
            endPt = rachisPts[3]
            rays = 9
            for r in range(rays):
                ur = div(r, rays - 1) - 0.5
                spreadAngle = ur * 1.95
                rScale = 1.0 - 0.32 * abs(ur * 2)
                blade = markAnimatedMesh(K.mesh(pivot, leafletGeo, mats.folLit if abs(ur) < 0.25 else frondMat,
                    endPt[0], endPt[1], endPt[2]))
                blade.scale.set(rScale * 1.15, rScale, rScale * 1.12)
                blade.rotation.set(0.32 + abs(ur) * 0.25, spreadAngle, -ur * 0.22)
                blade.name = f"{text(name)}.fanRay.{i}.{r}"

        pivots.append(Obj(node=pivot, home=[pivot.position.x, pivot.position.y, pivot.position.z],
            localPos=[cos(az) * archReach, soilY + archPeak, sin(az) * archReach], baseRx=0, baseRy=az, baseRz=0,
            trunkAmp=0.028, branchAmp=0.036, leafAmp=0.020, rotGain=2.3, crossGain=1.8, translate=0,
            seed=seed * 29 + i * 4.1))

    setWind = makeWindDriver(g, pivots, height * scale, 1.0)
    setWind(0, 1)

    info = Obj(vessel=vessel, variant=variant, height=height * scale, frondCount=frondCount, scale=scale,
        potHeight=potH, hueLevel=currentPalette.hueLevel, palette=currentPalette)

    def setHueLevel(hueOpts=undefined, *_):
        nonlocal currentPalette
        if hueOpts is undefined:
            hueOpts = Obj()
        next_ = resolvePlantPalette(K, merge(Obj(hueLevel=currentPalette.hueLevel), hueOpts))
        currentPalette = next_
        applyPalette(next_)
        info.hueLevel = next_.hueLevel
        info.palette = next_
        return next_

    tagProp(g, Obj(id=name, key=bool(opts.key)))
    crown = K.anchor(g, f"{text(name)}.crown", 0, potH + frondLen * 0.82, 0)
    return expose(g, Obj(setWind=setWind, setTime=setWind, setHueLevel=setHueLevel), Obj(crown=crown), info)

# ── Frozen Extended Botanical Catalog Manifest ───────────────────────────────
BOTANICAL_EXTENDED_CATALOG = freeze_data(Obj(createClimbingVine=createClimbingVine,
    createWindowPlanterBox=createWindowPlanterBox, createHedgeRow=createHedgeRow,
    createFloweringShrub=createFloweringShrub, createMonsteraPlanter=createMonsteraPlanter,
    createIndoorPalm=createIndoorPalm))
