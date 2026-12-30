# SPDX-License-Identifier: MIT
# Translated from src/library/outdoor.js. Do not edit.
"""NEngine Outdoor Scenery & Streetscape Catalog (13 Grounded Auto-Tagged Pieces)

Pure deterministic ESM procedural factories for European cobblestone and flagstone
paving inlays plus 11 sculptural 3D street and park architectural pieces.

Units: 1:1 metres, Y-up, front +Z, right-handed.
Every freestanding solid is grounded cleanly at local y = 0, closed outward
2-manifold (`auditManifolds`), indexed with UVs for both `createBatchedStaticGroup`
(`BatchedMesh`) and `bakeStaticGroup`, with `nxNoBake = true` strictly reserved for
dynamic/animated child meshes. All options are validated up front before any node is
attached to `parent`.
"""
import math
from ..js import (Float32Array, JsTypeError, Obj, RangeError, Regex, Uint8Array, Uint8ClampedArray, at, div, fields,
    fixed, freeze_data, get, i32, includes, irange, iround, is_finite, is_integer, is_number, is_object, join, merge,
    nil, number, rem, slice_of, text, truthy, u32, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, ease, hash2, hexToLinear, smoothNoise2, pi, tau, sin, cos)
from ..validation.spatial_tags import tagProp, tagFurniture, tagSurface, tagDoorSwing
from ..core.emitter_tags import createEmitterState, paintGlow, tagEmitter
from ..core.photometry import FULL_SPHERE, lumensToCandela
from ..kinematics.water_waves import waveOmega
from .common import (uid, seat, solidBox, solidSpan, expose, gripAnchor)

def frac(v):
    return v - math.floor(v)

# ── Up-Front Option Validation (Zero Parent Mutation on Throw) ───────────────
def assertOptsObject(opts, fn):
    if opts is not undefined and (not is_object(opts) or opts is None or isinstance(opts, list)):
        raise JsTypeError(f"{text(fn)}: opts must be a plain object")
    o = opts if truthy(opts) else Obj()
    for key in ["x", "y", "z", "yaw"]:
        if at(o, key) is not undefined and (not is_number(o[key]) or not is_finite(o[key])):
            raise RangeError(f"{text(fn)}: {text(key)} must be a finite number")
    if get(o, "name") is not undefined and not isinstance(get(o, "name"), str):
        raise JsTypeError(f"{text(fn)}: name must be a string")
    return o

def assertFinite(v, label, fn=undefined):
    if not is_number(v):
        raise JsTypeError(f"{text(fn)}: {text(label)} must be a number")
    if not is_finite(v):
        raise RangeError(f"{text(fn)}: {text(label)} must be finite")

def assertPosFinite(v, label, fn):
    assertFinite(v, label, fn)
    if v <= 0:
        raise RangeError(f"{text(fn)}: {text(label)} must be positive (got {text(v)})")

def assertRange(v, min_, max_, label, fn):
    assertFinite(v, label, fn)
    if v < min_ or v > max_:
        raise RangeError(f"{text(fn)}: {text(label)} must be in [{text(min_)}, {text(max_)}] (got {text(v)})")

def assertIntRange(v, min_, max_, label, fn):
    assertFinite(v, label, fn)
    if not is_integer(v) or v < min_ or v > max_:
        raise RangeError(f"{text(fn)}: {text(label)} must be an integer in [{text(min_)}, {text(max_)}] (got {text(v)})")

def assertEnum(v, allowed, label, fn=undefined):
    if not includes(allowed, v):
        raise RangeError(f"{text(fn)}: {text(label)} must be one of {join(allowed, ", ")} (got {text(v)})")

def assertBool(v, label, fn):
    if not isinstance(v, bool):
        raise JsTypeError(f"{text(fn)}: {text(label)} must be a boolean")

def assertHexOptional(v, label, fn):
    if v is undefined:
        return
    if not isinstance(v, str) or not Regex("^#?[0-9a-fA-F]{6}$").test(v):
        raise RangeError(f"{text(fn)}: {text(label)} must be a 6-digit hex color string (got {text(v)})")

def assertApiFinite(v, label, fn):
    if not is_number(v):
        raise JsTypeError(f"{text(fn)}: {text(label)} must be a number")
    if not is_finite(v):
        raise RangeError(f"{text(fn)}: {text(label)} must be finite")

def outdoorPalette(K, overrides):
    m = K.m
    return merge(Obj(iron=m.castIron, bronze=m.bronzeDark, brass=m.brass, copper=m.copper, steel=m.steel,
        stone=m.ashlar, sandstone=m.sandstone, plinth=m.plinthSlab, trim=m.plinthTrim, slate=m.wetSlate, wood=m.oak,
        walnut=m.walnut, glass=m.clearGlass, glow=m.gasGlow, paper=m.paper, linen=m.linen, oxblood=m.bookOxblood,
        navy=m.bookSlate, soil=m.recess), overrides)

def markSubtreeNoBake(obj):
    def fn(child, *_):
        if get(child, "isMesh"):
            child.userData.nxNoBake = True
    obj.traverse(fn)

# ── Shared Ground Inlay Helper (Matches venue.js Exactly) ────────────────────
def buildGroundInlay(K, parent, kind, opts, width, depth, pigment, roughness=undefined, extraInfo=undefined):
    if roughness is undefined:
        roughness = 0.85
    if extraInfo is undefined:
        extraInfo = Obj()
    pixelWidth, pixelHeight = fields(opts, pixelWidth=512, pixelHeight=512)
    group = seat(K.anchor(parent, uid(kind, opts.name)), opts)
    pixels = Uint8ClampedArray(pixelWidth * pixelHeight * 4)
    for row in irange(pixelHeight):
        for col in irange(pixelWidth):
            x = (div(col + 0.5, pixelWidth) - 0.5) * width
            z = (0.5 - div(row + 0.5, pixelHeight)) * depth
            rgb = pigment(x, z, col, row)
            index = (row * pixelWidth + col) * 4
            pixels[index] = clamp(iround(rgb[0]), 0, 255)
            pixels[index + 1] = clamp(iround(rgb[1]), 0, 255)
            pixels[index + 2] = clamp(iround(rgb[2]), 0, 255)
            pixels[index + 3] = 255
    map = T.DataTexture(Uint8Array(pixels.buffer), pixelWidth, pixelHeight)
    map.colorSpace = T.SRGBColorSpace
    map.generateMipmaps = True
    map.minFilter = T.LinearMipmapLinearFilter
    map.magFilter = T.LinearFilter
    map.anisotropy = 4
    map.needsUpdate = True
    material = K.mat("#FFFFFF", roughness, 0, Obj(map=map, polygonOffset=True, polygonOffsetFactor=-1))
    material.name = f"{text(kind)}Inlay"
    skin = K.mesh(group, T.PlaneGeometry(width, depth), material)
    skin.rotation.x = -pi / 2
    skin.userData.nxOpen = "inlay"
    skin.receiveShadow = True
    surface = tagSurface(group, Obj(id=f"{text(group.name)}.floor", type="floor", topY=0, rect=Obj(minX=-width / 2,
        maxX=width / 2, minZ=-depth / 2, maxZ=depth / 2)))
    return expose(group, Obj(), Obj(), merge(Obj(width=width, depth=depth, pixelWidth=pixelWidth,
        pixelHeight=pixelHeight, surfaceId=surface.id), extraInfo))

# ── 1. Cobblestone Paving Inlay ──────────────────────────────────────────────
CURB_EDGES = freeze_data(["minZ", "maxZ", "minX", "maxX", "bothZ", "bothX", "none"])

def createCobblestonePaving(K, parent, opts=undefined, *_):
    """Deterministic granite cobblestone paving inlay (`pattern: 'running' | 'fan'`)
    with optional curb/gutter border strips and rainwater sheen modulation.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createCobblestonePaving"
    o = assertOptsObject(opts, fn)
    width, depth, pattern, settSize, curbWidth, gutterWidth, curbEdge, wetness, seed, color, pixelWidth, pixelHeight = fields(o,
        width=6.0, depth=4.0, pattern="running", settSize=0.14, curbWidth=0, gutterWidth=0, curbEdge="minZ",
        wetness=0.25, seed=17, color=undefined, pixelWidth=512, pixelHeight=512)

    assertPosFinite(width, "width", fn)
    assertPosFinite(depth, "depth", fn)
    assertEnum(pattern, ["running", "fan"], "pattern", fn)
    assertRange(settSize, 0.04, 1.0, "settSize", fn)
    assertRange(curbWidth, 0, min(width, depth) * 0.45, "curbWidth", fn)
    assertRange(gutterWidth, 0, min(width, depth) * 0.45, "gutterWidth", fn)
    if curbWidth + gutterWidth > min(width, depth) * 0.48:
        raise RangeError(f"{fn}: curbWidth + gutterWidth exceeds 48% of paving span")
    assertEnum(curbEdge, CURB_EDGES, "curbEdge", fn)
    assertRange(wetness, 0, 1, "wetness", fn)
    assertFinite(seed, "seed", fn)
    assertHexOptional(color, "color", fn)
    assertIntRange(pixelWidth, 1, 4096, "pixelWidth", fn)
    assertIntRange(pixelHeight, 1, 4096, "pixelHeight", fn)

    seedInt = i32(iround(seed * 1009))
    def fn_2():
        c = K.hexRGB(K.palette.coal)
        a = K.hexRGB(K.palette.ash)
        return [lerp(c[0], a[0], 0.34), lerp(c[1], a[1], 0.34), lerp(c[2], a[2], 0.36)]
    base = K.hexRGB(color) if color else fn_2()
    mortar = [base[0] * 0.42, base[1] * 0.41, base[2] * 0.39]
    curbTone = [clamp(base[0] * 1.24 + 12, 0, 255), clamp(base[1] * 1.22 + 11, 0, 255), clamp(base[2] * 1.18 + 9, 0,
        255)]

    def edgeDistance(x, z):
        if curbEdge == "none":
            return math.inf
        if curbEdge == "minZ":
            return z + depth / 2
        if curbEdge == "maxZ":
            return depth / 2 - z
        if curbEdge == "minX":
            return x + width / 2
        if curbEdge == "maxX":
            return width / 2 - x
        if curbEdge == "bothZ":
            return min(z + depth / 2, depth / 2 - z)
        return min(x + width / 2, width / 2 - x)

    fanPitch = settSize * 6.4

    def pigment(x, z, col, row, *_):
        uNorm = div(x + width / 2, width)
        vNorm = div(z + depth / 2, depth)
        puddle = ease(0.38, 0.74, 0.62 * smoothNoise2(uNorm, vNorm, 4, 4, seedInt + 41) + 0.38 * smoothNoise2(uNorm,
            vNorm, 11, 11, seedInt + 79))
        wet = clamp(wetness * (0.45 + 0.75 * puddle), 0, 1)
        fine = (hash2(col, row, seedInt + 13) - 0.5) * 9

        dEdge = edgeDistance(x, z)
        along = z if curbEdge == "minX" or curbEdge == "maxX" or curbEdge == "bothX" else x

        if curbWidth > 0 and dEdge < curbWidth:
            blkIdx = math.floor((along + width) / 0.72)
            blkU = frac((along + width) / 0.72)
            joint = blkU < 0.018 or blkU > 0.982 or dEdge > curbWidth - 0.014
            vShift = (hash2(blkIdx, 5, seedInt + 23) - 0.5) * 14
            shade = 0.56 if joint else 1.0 - 0.12 * ease(curbWidth * 0.78, curbWidth, dEdge)
            damp_2 = 1 - wet * 0.22
            return [(curbTone[0] + vShift + fine) * shade * damp_2, (curbTone[1] + vShift + fine) * shade * damp_2,
                (curbTone[2] + vShift + fine) * shade * damp_2]

        if gutterWidth > 0 and dEdge < curbWidth + gutterWidth:
            gd = dEdge - curbWidth
            gIdx = math.floor(div(along + width, settSize * 1.5))
            gu = frac(div(along + width, settSize * 1.5))
            gv = gd / gutterWidth
            seam = gu < 0.06 or gv < 0.05 or gv > 0.95
            dish = 0.84 + 0.16 * abs(gv - 0.5) * 2
            stoneVar = (hash2(gIdx, 9, seedInt + 53) - 0.5) * 16
            wetGutter = clamp(wet + 0.25 * (1 - abs(gv - 0.5) * 2), 0, 1)
            c = mortar if seam else base
            scale = (0.9 if seam else dish) * (1 - wetGutter * 0.26)
            return [(c[0] + stoneVar + fine) * scale, (c[1] + stoneVar + fine) * scale,
                (c[2] + stoneVar + fine) * scale]

        idA = 0
        idB = 0
        lu = 0.5
        lv = 0.5

        if pattern == "running":
            courseH = settSize * 0.78
            rIdx = math.floor(div(z + depth / 2, courseH))
            stagger = (u32(rIdx) & 1) * 0.5 + (hash2(rIdx, 0, seedInt + 3) - 0.5) * 0.14
            cCoord = div(x + width / 2, settSize) + stagger
            cIdx = math.floor(cCoord)
            idA = cIdx
            idB = rIdx
            lu = frac(cCoord)
            lv = frac(div(z + depth / 2, courseH))
        else:
            # European interlocking fan / peacock-tail (Bogenpflaster) arc courses.
            gx = div(x + width / 2, fanPitch)
            gz = div(z + depth / 2, fanPitch * 0.62)
            baseCellX = math.floor(gx)
            baseCellZ = math.floor(gz)
            bestDist = math.inf
            bestDx = 0
            bestDz = 0
            bestFx = 0
            bestFz = 0
            for oz in range(-1, 1 + 1):
                for ox in range(-1, 1 + 1):
                    cx = baseCellX + ox
                    cz = baseCellZ + oz
                    oxWorld = (cx + (0.5 if u32(cz) & 1 else 0)) * fanPitch - width / 2
                    ozWorld = cz * fanPitch * 0.62 - depth / 2
                    dx = x - oxWorld
                    dz = z - ozWorld
                    d = math.hypot(dx, dz)
                    if dz >= -settSize * 0.35 and d < bestDist:
                        bestDist = d
                        bestDx = dx
                        bestDz = dz
                        bestFx = cx
                        bestFz = cz
            ringIdx = math.floor(div(bestDist, settSize * 0.86))
            arcPerRing = max(4, iround(div(pi * max(0.5, ringIdx + 0.5) * settSize * 0.86, settSize * 0.82)))
            ang = math.atan2(bestDz, bestDx)
            angNorm = div(ang + pi, tau)
            segCoord = angNorm * arcPerRing * 2 + (u32(ringIdx) & 1) * 0.35
            idA = bestFx * 37 + math.floor(segCoord)
            idB = bestFz * 29 + ringIdx
            lu = frac(segCoord)
            lv = frac(div(bestDist, settSize * 0.86))

        seamW = 0.085
        edgeDist = min(lu, 1 - lu, lv, 1 - lv)
        isSeam = edgeDist < seamW
        crown = ease(seamW, seamW + 0.18, edgeDist)
        toneJitter = (hash2(idA, idB, seedInt) - 0.5) * 28
        warmShift = (hash2(idA + 19, idB - 7, seedInt + 11) - 0.5) * 10

        if isSeam:
            mScale = 1 - wet * 0.3
            return [(mortar[0] + fine * 0.6) * mScale, (mortar[1] + fine * 0.6) * mScale,
                (mortar[2] + fine * 0.6) * mScale]

        sheen = 0.82 + 0.24 * crown
        damp = 1 - wet * 0.24
        wetTint = wet * 10
        return [(base[0] + toneJitter + warmShift + fine) * sheen * damp, (base[1] + toneJitter + fine) * sheen * damp
            + wetTint * 0.3, (base[2] + toneJitter - warmShift * 0.5 + fine) * sheen * damp + wetTint]

    roughness = lerp(0.88, 0.34, wetness)
    return buildGroundInlay(K, parent, "CobblestonePaving", o, width, depth, pigment, roughness, Obj(pattern=pattern,
        settSize=settSize, curbWidth=curbWidth, gutterWidth=gutterWidth, curbEdge=curbEdge, wetness=wetness, seed=seed))

# ── 2. Flagstone Path Inlay ──────────────────────────────────────────────────
def createFlagstonePath(K=undefined, parent=undefined, opts=undefined, *_):
    """Deterministic ashlar flagstone path inlay with staggered stone slabs, recessed
    mortar seams, organic moss growth, and centre-path foot-traffic wear.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createFlagstonePath"
    o = assertOptsObject(opts, fn)
    width, depth, slabSize, moss, wear, seed, color, pixelWidth, pixelHeight = fields(o, width=5.0, depth=2.4,
        slabSize=0.55, moss=0.28, wear=0.35, seed=31, color=undefined, pixelWidth=512, pixelHeight=512)

    assertPosFinite(width, "width", fn)
    assertPosFinite(depth, "depth", fn)
    assertRange(slabSize, 0.15, 2.5, "slabSize", fn)
    assertRange(moss, 0, 1, "moss", fn)
    assertRange(wear, 0, 1, "wear", fn)
    assertFinite(seed, "seed", fn)
    assertHexOptional(color, "color", fn)
    assertIntRange(pixelWidth, 1, 4096, "pixelWidth", fn)
    assertIntRange(pixelHeight, 1, 4096, "pixelHeight", fn)

    seedInt = i32(iround(seed * 1013))
    def fn_2():
        c = K.hexRGB(K.palette.coal)
        a = K.hexRGB(K.palette.ash)
        e = K.hexRGB(K.palette.ember)
        return [lerp(lerp(c[0], a[0], 0.44), e[0], 0.08), lerp(lerp(c[1], a[1], 0.43), e[1], 0.06), lerp(lerp(c[2],
            a[2], 0.40), e[2], 0.03)]
    base = K.hexRGB(color) if color else fn_2()
    mortarRgb = [base[0] * 0.46, base[1] * 0.45, base[2] * 0.41]
    mossRgb = [56, 76, 48]

    def pigment(x, z, col, row, *_):
        uNorm = div(x + width / 2, width)
        vNorm = div(z + depth / 2, depth)

        courseCoord = div(z + depth / 2, slabSize * 0.84)
        courseIdx = math.floor(courseCoord)
        lv = frac(courseCoord)

        rowRatio = 0.85 + 0.55 * hash2(courseIdx, 7, seedInt + 5)
        stagger = hash2(courseIdx, 13, seedInt + 17) * 1.4
        slabCoord = div(x + width / 2, slabSize * rowRatio) + stagger
        slabIdx = math.floor(slabCoord)
        lu = frac(slabCoord)

        seamU = 0.026
        seamV = 0.032
        dEdge = min(lu / seamU, (1 - lu) / seamU, lv / seamV, (1 - lv) / seamV)
        inSeam = dEdge < 1.0

        noiseBig = smoothNoise2(uNorm, vNorm, 6, 4, seedInt + 37)
        noiseMed = smoothNoise2(uNorm, vNorm, 18, 12, seedInt + 61)
        fine = (hash2(col, row, seedInt + 19) - 0.5) * 8

        # Centre-line foot traffic polish softens edges & lifts luminance gently.
        centerDist = div(abs(z), depth * 0.5)
        traffic = wear * math.exp(-centerDist * centerDist * 3.2) * (0.75 + 0.25 * noiseBig)

        # Organic moss thrives near borders and inside damp mortar crevices.
        mossField = moss * ease(0.28, 0.78, 0.55 * noiseMed + 0.45 * noiseBig) * (0.35 + 0.65 * clamp(centerDist * 1.15,
            0, 1))
        mossCreep = clamp(mossField * 1.65, 0, 0.92) if inSeam else clamp(mossField * ease(3.2, 1.0, dEdge) * 0.75, 0,
            0.7)

        r = undefined
        g = undefined
        b = undefined
        if inSeam:
            r = mortarRgb[0] + fine * 0.5
            g = mortarRgb[1] + fine * 0.5
            b = mortarRgb[2] + fine * 0.5
        else:
            slabVar = (hash2(slabIdx, courseIdx, seedInt) - 0.5) * 24
            warmVar = (hash2(slabIdx + 11, courseIdx - 3, seedInt + 9) - 0.5) * 10
            bevel = 0.88 + 0.12 * ease(1.0, 2.8, dEdge)
            mottle = (noiseMed - 0.5) * 14
            lift = traffic * 18
            r = (base[0] + slabVar + warmVar + mottle + lift + fine) * bevel
            g = (base[1] + slabVar + warmVar * 0.4 + mottle + lift + fine) * bevel
            b = (base[2] + slabVar - warmVar * 0.5 + mottle + lift * 0.9 + fine) * bevel

        if mossCreep > 0.005:
            r = lerp(r, mossRgb[0] + fine * 0.6, mossCreep)
            g = lerp(g, mossRgb[1] + fine * 0.8, mossCreep)
            b = lerp(b, mossRgb[2] + fine * 0.5, mossCreep)
        return [r, g, b]

    return buildGroundInlay(K, parent, "FlagstonePath", o, width, depth, pigment, 0.86, Obj(slabSize=slabSize,
        moss=moss, wear=wear, seed=seed))

# ── 3. Sculptural Cast-Iron Street Lamp ──────────────────────────────────────
def buildLampHead(K, parent, name, m, glowMat, style, x, y, z):
    head = K.anchor(parent, f"{text(name)}.head", x, y, z)
    cores = []
    lightLocalY = 0.22

    if style == "lantern":
        # Turned cast-iron lantern tray
        K.lathe(head, m.iron, [[0, 0], [0.095, 0], [0.105, 0.016], [0.088, 0.042], [0, 0.042]], 0, 0, 0,
            16).name = f"{text(name)}.tray"

        # 4 tapered corner astragals & glazed lantern panes
        for sx in [-1, 1]:
            for sz in [-1, 1]:
                K.rod(head, m.iron, [sx * 0.072, 0.038, sz * 0.072], [sx * 0.118, 0.39, sz * 0.118], 0.007,
                    6).name = f"{text(name)}.rib"
            px = K.box(head, m.glass, sx * 0.092, 0.215, 0, 0.005, 0.33, 0.155)
            px.rotation.z = -sx * 0.13
            px.name = f"{text(name)}.paneX"
            pz = K.box(head, m.glass, 0, 0.215, sx * 0.092, 0.155, 0.33, 0.005)
            pz.rotation.x = sx * 0.13
            pz.name = f"{text(name)}.paneZ"

        # Incandescent gas mantle core (dynamic glow mesh, nxNoBake = true)
        core = K.egg(head, glowMat, 0, 0.21, 0, 0.034, 0.068, 0.034, 14)
        core.name = f"{text(name)}.mantle"
        core.userData.nxNoBake = True
        cores.append(core)

        # Stepped cast-iron pagoda roof + spire finial
        K.lathe(head, m.iron, [[0, 0.38], [0.155, 0.38], [0.148, 0.405], [0.115, 0.425], [0.048, 0.515], [0.055, 0.535],
            [0.024, 0.565], [0.012, 0.635], [0, 0.655]], 0, 0, 0, 16).name = f"{text(name)}.roof"
        lightLocalY = 0.21
    else:
        # Classic opal globe gallery + translucent sphere + brass equator band + finial
        K.lathe(head, m.iron, [[0, 0], [0.078, 0], [0.088, 0.022], [0.068, 0.055], [0.092, 0.075], [0, 0.075]], 0, 0, 0,
            20).name = f"{text(name)}.gallery"

        K.egg(head, m.glass, 0, 0.23, 0, 0.155, 0.165, 0.155, 18).name = f"{text(name)}.globe"
        K.ring(head, m.brass, 0, 0.23, 0, 0.158, 0.006, 24, 8).name = f"{text(name)}.equator"

        core = K.egg(head, glowMat, 0, 0.23, 0, 0.052, 0.064, 0.052, 14)
        core.name = f"{text(name)}.filament"
        core.userData.nxNoBake = True
        cores.append(core)

        K.lathe(head, m.iron, [[0, 0.385], [0.072, 0.385], [0.064, 0.408], [0.028, 0.445], [0.014, 0.505], [0, 0.525]],
            0, 0, 0, 16).name = f"{text(name)}.finial"
        lightLocalY = 0.23

    return Obj(head=head, cores=cores, lightLocalY=lightLocalY)

def createStreetLamp(K, parent, opts=undefined, *_):
    """Cast-iron fluted street lamp (`variant: 'single' | 'double'`, `style: 'lantern' | 'globe'`).
    Creates zero `THREE.Light` instances; exposes `anchors: { light, target }`,
    `info.light` (compatible with `createMotivatedLight`), `userData.practical` (compatible
    with `createPracticalFixtureLight`), and `api.setGlow(u)`.

    `lumens` declares the physical flux. The authored look lights at a fixed 10 or 14 cd
    whatever the flux; `photometric: true` derives the intensity from `lumens` with
    inverse-square falloff and no cutoff, for scenes that also set an exposure.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createStreetLamp"
    o = assertOptsObject(opts, fn)
    variant, style, height, glow, kelvin, lumens, priority, source, photometric = fields(o, variant="single",
        style="lantern", height=3.4, glow=1.0, kelvin=2700, lumens=1800, priority=1, source="gas_mantle",
        photometric=False)

    assertEnum(variant, ["single", "double"], "variant", fn)
    assertEnum(style, ["lantern", "globe"], "style", fn)
    assertRange(height, 1.8, 6.5, "height", fn)
    assertRange(glow, 0, 2, "glow", fn)
    assertRange(kelvin, 1500, 10000, "kelvin", fn)
    assertPosFinite(lumens, "lumens", fn)
    assertIntRange(priority, 0, 100, "priority", fn)

    name = uid("StreetLamp", o.name)
    m = outdoorPalette(K, o.materials)
    g = seat(K.anchor(parent, name), o)

    headH = 0.655 if style == "lantern" else 0.525
    postTop = height - headH
    plinthTop = 0.78

    # Stepped cast-iron plinth & fluted pedestal base (grounded at y = 0)
    K.lathe(g, m.iron, [[0, 0], [0.21, 0], [0.21, 0.05], [0.175, 0.085], [0.165, 0.14], [0.125, 0.22], [0.112, 0.62],
        [0.132, 0.68], [0.095, 0.74], [0.072, plinthTop], [0, plinthTop]], 0, 0, 0, 16).name = f"{text(name)}.plinth"

    # Tapered cast-iron main shaft + 8 vertical decorative fluting ribs
    shaftLen = max(0.4, postTop - plinthTop)
    K.cylOn(g, m.iron, 0, plinthTop, 0, 0.064, shaftLen, 16, 0.044).name = f"{text(name)}.shaft"
    for i in range(8):
        a = i * tau / 8
        rBot = 0.062
        rTop = 0.043
        K.rod(g, m.iron, [cos(a) * rBot, plinthTop + 0.04, sin(a) * rBot], [cos(a) * rTop, postTop - 0.12,
            sin(a) * rTop], 0.0085, 6).name = f"{text(name)}.flute"

    # Moulded neck capital & lamplighter ladder rest bar
    K.lathe(g, m.iron, [[0, postTop - 0.14], [0.056, postTop - 0.14], [0.088, postTop - 0.08], [0.072, postTop - 0.02],
        [0.092, postTop], [0, postTop]], 0, 0, 0, 16).name = f"{text(name)}.capital"
    K.rod(g, m.iron, [-0.22, postTop - 0.18, 0], [0.22, postTop - 0.18, 0], 0.011, 8).name = f"{text(name)}.ladderBar"
    for sx in [-1, 1]:
        K.egg(g, m.brass, sx * 0.22, postTop - 0.18, 0, 0.018).name = f"{text(name)}.barTip"

    glowMat = m.glow.clone()
    glowMat.name = f"{text(name)}.glowMat"

    cores = []
    headAnchors = Obj()
    lightY = postTop + 0.21
    headSpanX = 0.22

    if variant == "single":
        for sx in [-1, 1]:
            K.pipe(g, m.iron, [[sx * 0.048, postTop - 0.14, 0], [sx * 0.14, postTop - 0.08, 0], [sx * 0.12,
                postTop + 0.01, 0], [sx * 0.082, postTop + 0.02, 0]], 0.01, 8).name = f"{text(name)}.scrollBracket"
        built = buildLampHead(K, g, name, m, glowMat, style, 0, postTop, 0)
        cores.extend(built.cores)
        lightY = postTop + built.lightLocalY
        headSpanX = 0.22
    else:
        armX = 0.44
        armY = postTop - 0.04
        # Central post finial between twin scroll arms
        K.lathe(g, m.iron, [[0, postTop], [0.055, postTop], [0.036, postTop + 0.08], [0.018, postTop + 0.19], [0,
            postTop + 0.22]], 0, 0, 0, 14).name = f"{text(name)}.centerFinial"

        for sx in [-1, 1]:
            # Main scrolled bracket arm + lower decorative volute brace
            K.pipe(g, m.iron, [[sx * 0.042, postTop - 0.16, 0], [sx * 0.18, postTop - 0.02, 0], [sx * 0.34,
                postTop + 0.04, 0], [sx * armX, armY + 0.01, 0]], 0.014, 8).name = f"{text(name)}.arm"
            K.pipe(g, m.iron, [[sx * 0.048, postTop - 0.34, 0], [sx * 0.19, postTop - 0.25, 0], [sx * 0.31,
                postTop - 0.11, 0], [sx * (armX - 0.04), armY - 0.01, 0]], 0.009, 8).name = f"{text(name)}.scrollBrace"

            built = buildLampHead(K, g, f"{text(name)}.{"left" if sx < 0 else "right"}", m, glowMat, style, sx * armX,
                armY, 0)
            cores.extend(built.cores)
            lightY = armY + built.lightLocalY
            anchorKey = "lightLeft" if sx < 0 else "lightRight"
            headAnchors[anchorKey] = K.anchor(g, f"{text(name)}.{anchorKey}", sx * armX, lightY, 0)
        headSpanX = armX + 0.18

    light = K.anchor(g, f"{text(name)}.light", 0, lightY, 0)
    target = K.anchor(g, f"{text(name)}.target", 0, 0, 0.35)

    def setGlow(u, *_):
        assertApiFinite(u, "u", f"{fn}.setGlow")
        level = clamp(u, 0, 2)
        glowMat.emissiveIntensity = 0.78 * level
        scale = 0.72 + 0.28 * level
        for i in range(len(cores)):
            cores[i].scale.setScalar(scale)
        state.set(level)
        if g.userData.practical:
            g.userData.practical.dimmer = level
            g.userData.practical.intensity = g.userData.practical.baseIntensity * level

    state = createEmitterState(setGlow)
    setGlow(glow)

    tagFurniture(g, Obj(id=name, kind="streetLamp", solids=[solidSpan("plinth", -0.21, 0.21, 0, plinthTop, -0.21, 0.21),
        solidSpan("post", -0.075, 0.075, plinthTop, postTop - 0.18, -0.075, 0.075), solidSpan("luminaire", -headSpanX,
        headSpanX, postTop - 0.18, height, -0.20, 0.20)]))

    lightSpec = Obj(color="#E8C58E", intensity=lumensToCandela(lumens, FULL_SPHERE) if photometric else 14
        if variant == "double" else 10, distance=0 if photometric else max(4.5, height * 2.2), angle=0.68,
        penumbra=0.74, decay=2.0)
    level = clamp(glow, 0, 2)
    g.userData.practical = Obj(id=name, kind="street_lamp", priority=priority, dimmer=level, kelvin=kelvin,
        lumens=lumens, pos=[0, lightY, 0], baseIntensity=lightSpec.intensity, intensity=lightSpec.intensity * level,
        distance=max(4.5, height * 6) if photometric else lightSpec.distance, decay=2.0,
        color=hexToLinear(lightSpec.color), anchor=light, target=target, hasSpot=False, angle=lightSpec.angle,
        penumbra=lightSpec.penumbra, beam=None)
    tagEmitter(g, Obj(id=name, source=source, anchor=light, lumens=lumens, count=2 if variant == "double" else 1,
        kelvin=kelvin, priority=priority, state=state, look=Obj(color=lightSpec.color, intensity=lightSpec.intensity,
        distance=lightSpec.distance, decay=2.0), drive=lambda f, amount=undefined, tone=undefined,
        *_: tone and paintGlow(glowMat, tone, f.gain * amount, 0.25)))

    return expose(g, Obj(setGlow=setGlow), merge(Obj(light=light, target=target), headAnchors), Obj(variant=variant,
        style=style, height=height, lightY=lightY, kelvin=kelvin, lumens=lumens, priority=priority,
        photometric=photometric, light=lightSpec))

# ── 4. Park Bench ────────────────────────────────────────────────────────────
def createParkBench(K, parent, opts=undefined, *_):
    """Classic cast-iron and contoured timber-slat park bench (`seats = 2 | 3`, `seatY = 0.44`)."""
    if opts is undefined:
        opts = Obj()
    fn = "createParkBench"
    o = assertOptsObject(opts, fn)
    seats, seatY, depth = fields(o, seats=3, seatY=0.44, depth=0.62)

    if seats != 2 and seats != 3:
        raise RangeError(f"{fn}: seats must be 2 or 3 (got {text(seats)})")
    width = (1.32 if seats == 2 else 1.84) if nil(o.width) else o.width
    assertRange(width, 0.85, 3.2, "width", fn)
    assertRange(seatY, 0.36, 0.54, "seatY", fn)
    assertRange(depth, 0.48, 0.85, "depth", fn)

    name = uid("ParkBench", o.name)
    m = outdoorPalette(K, o.materials)
    g = seat(K.anchor(parent, name), o)

    legXs = [-(width / 2 - 0.12), 0, width / 2 - 0.12] if seats == 3 else [-(width / 2 - 0.12), width / 2 - 0.12]
    halfD = depth / 2
    frontZ = halfD - 0.06
    backZ = -halfD + 0.06
    backTopY = seatY + 0.42

    # Cast-iron scrolled leg frames & armrests
    for i in range(len(legXs)):
        lx = legXs[i]
        isOuter = i == 0 or i == len(legXs) - 1
        # Grounded cast-iron foot pads at y = 0
        K.boxOn(g, m.iron, lx, 0, frontZ, 0.044, 0.022, 0.068).name = f"{text(name)}.footFront"
        K.boxOn(g, m.iron, lx, 0, backZ, 0.044, 0.022, 0.068).name = f"{text(name)}.footBack"

        # Front leg & curved seat support rail
        K.pipe(g, m.iron, [[lx, 0.016, frontZ], [lx, seatY * 0.48, frontZ - 0.02], [lx, seatY - 0.032, frontZ - 0.03],
            [lx, seatY - 0.036, 0.02], [lx, seatY - 0.045, backZ + 0.09]], 0.018, 8).name = f"{text(name)}.frontLeg"

        # Rear leg sweeping continuously into ergonomic angled backrest stanchion
        K.pipe(g, m.iron, [[lx, 0.016, backZ], [lx, seatY * 0.52, backZ + 0.04], [lx, seatY - 0.035, backZ + 0.09], [lx,
            seatY + 0.16, backZ + 0.04], [lx, backTopY, backZ - 0.04]], 0.018, 8).name = f"{text(name)}.backStanchion"

        # Decorative side leg scroll brace
        K.pipe(g, m.iron, [[lx, 0.18, frontZ - 0.02], [lx, 0.25, 0.01], [lx, 0.19, backZ + 0.05]], 0.011,
            8).name = f"{text(name)}.legScroll"

        if isOuter:
            armY = seatY + 0.21
            K.pipe(g, m.iron, [[lx, seatY - 0.02, frontZ - 0.04], [lx, armY - 0.02, frontZ - 0.05], [lx, armY,
                frontZ - 0.09], [lx, armY + 0.01, backZ + 0.04]], 0.016, 8).name = f"{text(name)}.armrest"
            K.egg(g, m.iron, lx, armY - 0.015, frontZ - 0.03, 0.02, 0.02, 0.022, 10).name = f"{text(name)}.armScroll"

    # Horizontal lower tie-bar connecting frames
    K.rod(g, m.iron, [legXs[0], 0.20, -0.02], [legXs[len(legXs) - 1], 0.20, -0.02], 0.011,
        8).name = f"{text(name)}.tieBar"

    # Contoured timber seat slats (crown at exact seatY)
    seatSlatProfiles = [Obj(z=frontZ - 0.015, y=seatY - 0.024, tilt=0.36), Obj(z=frontZ - 0.095, y=seatY - 0.011,
        tilt=0.08), Obj(z=frontZ - 0.185, y=seatY - 0.012, tilt=-0.03), Obj(z=frontZ - 0.275, y=seatY - 0.018,
        tilt=-0.07), Obj(z=frontZ - 0.365, y=seatY - 0.026, tilt=-0.09)]
    for s in range(len(seatSlatProfiles)):
        sp = seatSlatProfiles[s]
        slat = K.roundedBox(g, m.wood, 0, sp.y, sp.z, width, 0.022, 0.072, Obj(radius=0.005))
        slat.rotation.x = sp.tilt
        slat.name = f"{text(name)}.seatSlat.{s}"
        for j in range(len(legXs)):
            K.cyl(g, m.brass, legXs[j], sp.y + 0.012, sp.z, 0.005, 0.005, 8).name = f"{text(name)}.bolt"

    # Contoured backrest slats
    backSlats = 4
    for s in range(backSlats):
        f = div(s, backSlats - 1)
        by = lerp(seatY + 0.10, backTopY - 0.02, f)
        bz = lerp(backZ + 0.065, backZ - 0.025, f)
        slat = K.roundedBox(g, m.wood, 0, by, bz, width, 0.072, 0.022, Obj(radius=0.005))
        slat.rotation.x = -0.22
        slat.name = f"{text(name)}.backSlat.{s}"

    # Seat anchors (array of length `seats` + primary `seatAnchor`)
    seatAnchors = []
    seatSpan = width - 0.44
    for i in irange(seats):
        sx = 0 if seats == 1 else lerp(-seatSpan / 2, seatSpan / 2, div(i, seats - 1))
        seatAnchors.append(K.anchor(g, f"{text(name)}.seatAnchor.{i}", sx, seatY, 0.04))
    seatAnchor = K.anchor(g, f"{text(name)}.seatAnchor", 0, seatY, 0.04)

    solids = [solidSpan("legs", -width / 2, width / 2, 0, seatY, backZ - 0.04, frontZ + 0.04), solidSpan("back",
        -width / 2, width / 2, seatY, backTopY + 0.04, backZ - 0.07, backZ + 0.09), solidSpan("armLeft", -width / 2,
        -width / 2 + 0.16, seatY, seatY + 0.24, backZ + 0.02, frontZ), solidSpan("armRight", width / 2 - 0.16,
        width / 2, seatY, seatY + 0.24, backZ + 0.02, frontZ)]

    tagFurniture(g, Obj(id=name, kind="chair", seatY=seatY, solids=solids))
    return expose(g, Obj(), Obj(seatAnchor=seatAnchor, seatAnchors=seatAnchors), Obj(seats=seats, width=width,
        depth=depth, seatY=seatY, height=backTopY + 0.04))

# ── 5. Carved Stone Fountain with Deterministic Ripple Wave ──────────────────
def buildFountainWaterGeometry(K, shape, waterR, yBot, yTop):
    sides = 8 if shape == "octagonal" else 24
    sub = 2 if shape == "octagonal" else 1
    ns = sides * sub
    nr = 7

    outerX = Float32Array(ns)
    outerZ = Float32Array(ns)
    for j in range(ns):
        s = math.floor(j / sub)
        f = div(rem(j, sub), sub)
        a0 = div(s, sides) * tau
        a1 = div(s + 1, sides) * tau
        outerX[j] = lerp(waterR * sin(a0), waterR * sin(a1), f)
        outerZ[j] = lerp(waterR * cos(a0), waterR * cos(a1), f)

    topCount = 1 + nr * ns
    vertCount = topCount * 2
    positions = Float32Array(vertCount * 3)
    uvs = Float32Array(vertCount * 2)
    baseR = Float32Array(topCount)
    baseAng = Float32Array(topCount)
    baseRho = Float32Array(topCount)

    # Top center (0) & bottom center (topCount)
    positions[0] = 0
    positions[1] = yTop
    positions[2] = 0
    uvs[0] = 0.5
    uvs[1] = 0.5
    baseR[0] = 0
    baseAng[0] = 0
    baseRho[0] = 0

    positions[topCount * 3] = 0
    positions[topCount * 3 + 1] = yBot
    positions[topCount * 3 + 2] = 0
    uvs[topCount * 2] = 0.5
    uvs[topCount * 2 + 1] = 0.5

    for ir in range(1, nr + 1):
        rho = div(ir, nr)
        for j in range(ns):
            idx = 1 + (ir - 1) * ns + j
            x = outerX[j] * rho
            z = outerZ[j] * rho
            bIdx = topCount + idx

            positions[idx * 3] = x
            positions[idx * 3 + 1] = yTop
            positions[idx * 3 + 2] = z
            uvs[idx * 2] = 0.5 + div(x, 2 * waterR)
            uvs[idx * 2 + 1] = 0.5 + div(z, 2 * waterR)
            baseR[idx] = math.hypot(x, z)
            baseAng[idx] = math.atan2(z, x)
            baseRho[idx] = rho

            positions[bIdx * 3] = x
            positions[bIdx * 3 + 1] = yBot
            positions[bIdx * 3 + 2] = z
            uvs[bIdx * 2] = uvs[idx * 2]
            uvs[bIdx * 2 + 1] = uvs[idx * 2 + 1]

    indices = []
    def topRing(ir, j):
        return 1 + (ir - 1) * ns + rem(j, ns)
    def botRing(ir, j):
        return topCount + 1 + (ir - 1) * ns + rem(j, ns)

    # Center fans (top & bottom)
    for j in range(ns):
        j1 = rem(j + 1, ns)
        indices.extend([0, topRing(1, j), topRing(1, j1)])
        indices.extend([topCount, botRing(1, j1), botRing(1, j)])
    # Concentric annulus rings (top & bottom)
    for ir in range(1, nr):
        for j in range(ns):
            j1 = rem(j + 1, ns)
            t00 = topRing(ir, j)
            t01 = topRing(ir, j1)
            t10 = topRing(ir + 1, j)
            t11 = topRing(ir + 1, j1)
            indices.extend([t00, t10, t11, t00, t11, t01])

            b00 = botRing(ir, j)
            b01 = botRing(ir, j1)
            b10 = botRing(ir + 1, j)
            b11 = botRing(ir + 1, j1)
            indices.extend([b00, b11, b10, b00, b01, b11])
    # Outer perimeter wall closing the volume cleanly
    for j in range(ns):
        j1 = rem(j + 1, ns)
        t0 = topRing(nr, j)
        t1 = topRing(nr, j1)
        b0 = botRing(nr, j)
        b1 = botRing(nr, j1)
        indices.extend([t0, b0, b1, t0, b1, t1])

    geo = T.BufferGeometry()
    posAttr = T.Float32BufferAttribute(positions, 3)
    geo.setAttribute("position", posAttr)
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)
    K.ensureOutward(geo)
    geo.computeVertexNormals()
    return Obj(geo=geo, posAttr=posAttr, topCount=topCount, baseR=baseR, baseAng=baseAng, baseRho=baseRho)

def createStoneFountain(K, parent, opts=undefined, *_):
    """Carved stone plaza fountain (`shape: 'octagonal' | 'round'`) with stepped basin,
    central tiered spout pedestal, and watertight dynamic ripple water volume driven
    statelessly by `api.setTime(t)`. The default waves run 2.6 to 4.2 times too slowly for the
    basin; `physical: true` corrects them, and `createFountainWater` adds the running water.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createStoneFountain"
    o = assertOptsObject(opts, fn)
    shape, radius, basinHeight, tierHeight, seed, waterColor, physical = fields(o, shape="octagonal", radius=1.25,
        basinHeight=0.56, tierHeight=1.48, seed=7, waterColor="#2E4C58", physical=False)

    assertEnum(shape, ["octagonal", "round"], "shape", fn)
    assertRange(radius, 0.65, 3.5, "radius", fn)
    assertRange(basinHeight, 0.35, 1.1, "basinHeight", fn)
    assertRange(tierHeight, basinHeight + 0.35, 3.2, "tierHeight", fn)
    assertFinite(seed, "seed", fn)
    assertHexOptional(waterColor, "waterColor", fn)

    name = uid("StoneFountain", o.name)
    m = outdoorPalette(K, o.materials)
    g = seat(K.anchor(parent, name), o)

    segs = 8 if shape == "octagonal" else 32
    plinthR = radius + 0.14
    wallT = min(0.18, radius * 0.17)
    innerR = radius - wallT
    floorY = 0.14
    waterBaseY = floorY + 0.02
    waterTopY = basinHeight - 0.075

    # Stepped carved plinth & hollow basin coping wall (grounded at y = 0)
    K.turnHollow(g, m.stone, [[0, 0], [plinthR, 0], [plinthR, 0.085], [radius + 0.04, 0.11], [radius, 0.16],
        [radius - 0.02, basinHeight - 0.09], [radius + 0.055, basinHeight - 0.045], [radius + 0.055, basinHeight]],
        [[innerR, basinHeight], [innerR, floorY], [0, floorY]], 0, 0, 0, segs).name = f"{text(name)}.basin"

    # Carved central pedestal column & tiered catch-bowl
    pedR = min(0.24, innerR * 0.30)
    bowlY = lerp(basinHeight, tierHeight, 0.54)
    bowlR = min(0.46, innerR * 0.46)
    K.lathe(g, m.sandstone, [[0, floorY - 0.01], [pedR * 1.25, floorY - 0.01], [pedR * 1.12, floorY + 0.08],
        [pedR * 0.72, basinHeight + 0.08], [pedR * 0.62, bowlY - 0.10], [pedR * 0.92, bowlY - 0.04], [bowlR,
        bowlY + 0.05], [bowlR * 1.03, bowlY + 0.095], [bowlR * 0.90, bowlY + 0.095], [bowlR * 0.76, bowlY + 0.035],
        [pedR * 0.48, bowlY + 0.04], [pedR * 0.34, tierHeight - 0.18], [pedR * 0.46, tierHeight - 0.12], [pedR * 0.22,
        tierHeight - 0.04], [0, tierHeight]], 0, 0, 0, segs).name = f"{text(name)}.pedestal"

    # Bronze spout collar & 4 radial fountain nozzles
    spoutY = tierHeight - 0.13
    K.ring(g, m.bronze, 0, spoutY, 0, pedR * 0.44, 0.016, 20, 8).name = f"{text(name)}.spoutRing"
    for i in range(4):
        a = i * pi / 2
        K.rod(g, m.brass, [cos(a) * pedR * 0.36, spoutY, sin(a) * pedR * 0.36], [cos(a) * (pedR * 0.36 + 0.08),
            spoutY - 0.025, sin(a) * (pedR * 0.36 + 0.08)], 0.012, 8).name = f"{text(name)}.nozzle"

    # Watertight closed water volume (`nxNoBake = true`, `nxDynamicVertices = true`)
    waterR = innerR - 0.008
    waterMat = K.mat(waterColor, 0.14, 0.24, Obj(transparent=True, opacity=0.84, depthWrite=True))
    waterMat.name = f"{text(name)}.waterMat"

    src = buildFountainWaterGeometry(K, shape, waterR, waterBaseY, waterTopY)
    waterGeo, posAttr, topCount, baseR, baseAng, baseRho = src.geo, src.posAttr, src.topCount, src.baseR, src.baseAng, src.baseRho
    waterMesh = K.mesh(g, waterGeo, waterMat)
    waterMesh.name = f"{text(name)}.water"
    waterMesh.userData.nxSolid = True
    waterMesh.userData.nxNoBake = True
    waterMesh.userData.nxDynamicVertices = True
    waterMesh.userData.nxNoShadow = True

    maxAmp = min(0.013, (waterTopY - waterBaseY) * 0.24)
    phaseOff = rem(seed, 97) * 0.17
    omega = [waveOmega(k, waterTopY - waterBaseY) for k in [16.5, 27, 9.5]] if physical else [4.2, 6.4, 2.3]
    lastT = math.nan

    def setTime(t, *_):
        nonlocal lastT
        assertApiFinite(t, "t", f"{fn}.setTime")
        if t == lastT:
            return
        lastT = t
        arr = posAttr.array
        for i in irange(topCount):
            rho = baseRho[i]
            damp = (1 - rho * rho) * (1 - rho * 0.25)
            r = baseR[i]
            ang = baseAng[i]
            concentric = sin(r * 16.5 - t * omega[0] + phaseOff) * 0.62
            harmonic = sin(r * 27.0 - t * omega[1] + ang * 2 + phaseOff * 1.3) * 0.24
            cross = sin(r * 9.5 * cos(ang) + t * omega[2] + phaseOff) * 0.14
            dy = clamp((concentric + harmonic + cross) * maxAmp * damp, -maxAmp, maxAmp)
            arr[i * 3 + 1] = waterTopY + dy
        posAttr.needsUpdate = True
        waterGeo.computeVertexNormals()

    setTime(0)

    spout = K.anchor(g, f"{text(name)}.spout", 0, spoutY, 0)
    waterAnchor = K.anchor(g, f"{text(name)}.waterSurface", 0, waterTopY, 0)

    tagFurniture(g, Obj(id=name, kind="fountain", solids=[solidSpan("basin", -plinthR, plinthR, 0, basinHeight,
        -plinthR, plinthR), solidSpan("pedestal", -bowlR, bowlR, basinHeight, tierHeight, -bowlR, bowlR)]))

    return expose(g, Obj(setTime=setTime), Obj(spout=spout, water=waterAnchor), Obj(shape=shape, radius=radius,
        basinHeight=basinHeight, tierHeight=tierHeight, waterY=waterTopY, waterRadius=waterR,
        waterDepth=waterTopY - waterBaseY, spoutY=spoutY, bowlY=bowlY + 0.095, bowlRadius=bowlR,
        nozzleRadius=pedR * 0.36 + 0.08, physical=physical))

# ── 6. Wrought-Iron Fence Section (with Optional Swinging Gate) ──────────────
def addPicketWithFinial(K, parent, m, name, x, yBot, yTop, z=0):
    shaftH = max(0.1, yTop - yBot - 0.11)
    K.cylOn(parent, m.iron, x, yBot, z, 0.009, shaftH, 8).name = f"{text(name)}.picket"
    K.lathe(parent, m.iron, [[0, yBot + shaftH], [0.014, yBot + shaftH], [0.011, yBot + shaftH + 0.018], [0.022,
        yBot + shaftH + 0.048], [0.013, yBot + shaftH + 0.082], [0, yTop]], x, 0, z, 8).name = f"{text(name)}.spear"

def addFencePost(K, parent, m, name, x, height):
    K.boxOn(parent, m.iron, x, 0, 0, 0.072, 0.08, 0.072).name = f"{text(name)}.postBase"
    K.boxOn(parent, m.iron, x, 0.08, 0, 0.056, height - 0.18, 0.056).name = f"{text(name)}.postShaft"
    K.boxOn(parent, m.iron, x, height - 0.10, 0, 0.076, 0.024, 0.076).name = f"{text(name)}.postCollar"
    K.lathe(parent, m.iron, [[0, height - 0.076], [0.032, height - 0.076], [0.036, height - 0.048], [0.018,
        height - 0.02], [0, height + 0.03]], x, 0, 0, 12).name = f"{text(name)}.postFinial"

def createIronFenceSection(K, parent, opts=undefined, *_):
    """Wrought-iron perimeter fence section with dressed stone plinth curb, spear finials,
    decorative scroll rails, and optional hinged swinging gate leaf (`gate: true`)
    exposing `api.setOpen(u)` and `tagDoorSwing`.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createIronFenceSection"
    o = assertOptsObject(opts, fn)
    length, height, picketSpacing, gate, gateWidth, maxAngleDeg, open, plinthHeight = fields(o, length=2.4, height=1.45,
        picketSpacing=0.14, gate=False, gateWidth=1.0, maxAngleDeg=95, open=0, plinthHeight=0.24)

    assertRange(length, 0.8, 6.0, "length", fn)
    assertRange(height, 0.7, 2.8, "height", fn)
    assertRange(picketSpacing, 0.08, 0.35, "picketSpacing", fn)
    assertBool(gate, "gate", fn)
    assertRange(plinthHeight, 0.08, min(0.5, height * 0.35), "plinthHeight", fn)
    if gate:
        assertRange(gateWidth, 0.55, length - 0.24, "gateWidth", fn)
        assertRange(maxAngleDeg, 15, 135, "maxAngleDeg", fn)
        assertRange(open, 0, 1, "open", fn)

    name = uid("IronFenceSection", o.name)
    m = outdoorPalette(K, o.materials)
    g = seat(K.anchor(parent, name), o)

    plinthD = 0.18
    topRailY = height - 0.16
    subRailY = topRailY - 0.12
    botRailY = plinthHeight + 0.08

    def populateBay(x0, x1):
        span = x1 - x0
        if span < 0.10:
            return
        cx = (x0 + x1) * 0.5
        # Ashlar plinth curb + beveled coping
        K.boxOn(g, m.stone, cx, 0, 0, span, plinthHeight - 0.035, plinthD).name = f"{text(name)}.plinth"
        K.roundedBox(g, m.stone, cx, plinthHeight - 0.0175, 0, span + 0.01, 0.035, plinthD + 0.025,
            Obj(radius=0.006)).name = f"{text(name)}.coping"
        # Horizontal wrought-iron rails
        K.box(g, m.iron, cx, botRailY, 0, span, 0.024, 0.028).name = f"{text(name)}.railBot"
        K.box(g, m.iron, cx, subRailY, 0, span, 0.022, 0.026).name = f"{text(name)}.railMid"
        K.box(g, m.iron, cx, topRailY, 0, span, 0.024, 0.028).name = f"{text(name)}.railTop"

        count = max(1, math.floor(div(span - 0.06, picketSpacing)))
        for i in range(count):
            px = lerp(x0 + 0.06, x1 - 0.06, 0.5 if count == 1 else div(i, count - 1))
            addPicketWithFinial(K, g, m, name, px, plinthHeight, height)
            if i < count - 1:
                nextPx = lerp(x0 + 0.06, x1 - 0.06, div(i + 1, count - 1))
                ringX = (px + nextPx) * 0.5
                rScroll = min(0.044, (nextPx - px) * 0.38)
                scroll = K.ring(g, m.iron, ringX, (subRailY + topRailY) * 0.5, 0, rScroll, 0.006, 14, 6)
                scroll.rotation.set(0, 0, 0)
                scroll.name = f"{text(name)}.scroll"

    solids = []
    api = Obj()
    anchors = Obj()

    if not gate:
        addFencePost(K, g, m, name, -length / 2 + 0.036, height)
        addFencePost(K, g, m, name, length / 2 - 0.036, height)
        populateBay(-length / 2 + 0.064, length / 2 - 0.064)
        solids.append(solidSpan("fence", -length / 2, length / 2, 0, height + 0.03, -plinthD / 2 - 0.015,
            plinthD / 2 + 0.015))
    else:
        halfGate = gateWidth / 2
        leftPostX = -halfGate - 0.036
        rightPostX = halfGate + 0.036
        endLeftX = -length / 2 + 0.036
        endRightX = length / 2 - 0.036

        addFencePost(K, g, m, f"{text(name)}.gatePierL", leftPostX, height + 0.04)
        addFencePost(K, g, m, f"{text(name)}.gatePierR", rightPostX, height + 0.04)

        if leftPostX - endLeftX > 0.14:
            addFencePost(K, g, m, f"{text(name)}.endPostL", endLeftX, height)
            populateBay(endLeftX + 0.028, leftPostX - 0.028)
        if endRightX - rightPostX > 0.14:
            addFencePost(K, g, m, f"{text(name)}.endPostR", endRightX, height)
            populateBay(rightPostX + 0.028, endRightX - 0.028)

        # Hinged swinging gate leaf (hinge at x = -gateWidth / 2, swings toward +Z)
        maxRad = maxAngleDeg * pi / 180
        pivot = K.dynamic(g, f"{text(name)}.gatePivot", -halfGate, 0, 0)
        leafW = gateWidth - 0.016
        leafBot = 0.045
        leafTop = height - 0.02

        # Gate stiles & rails
        K.boxOn(pivot, m.iron, 0.02, leafBot, 0, 0.032, leafTop - leafBot - 0.08,
            0.032).name = f"{text(name)}.stileHinge"
        K.boxOn(pivot, m.iron, leafW - 0.02, leafBot, 0, 0.032, leafTop - leafBot - 0.08,
            0.032).name = f"{text(name)}.stileLatch"
        K.box(pivot, m.iron, leafW / 2, leafBot + 0.04, 0, leafW, 0.026, 0.028).name = f"{text(name)}.gateBotRail"
        K.box(pivot, m.iron, leafW / 2, subRailY, 0, leafW, 0.022, 0.026).name = f"{text(name)}.gateMidRail"
        K.box(pivot, m.iron, leafW / 2, topRailY, 0, leafW, 0.026, 0.028).name = f"{text(name)}.gateTopRail"
        K.rod(pivot, m.iron, [0.024, leafBot + 0.05, 0], [leafW - 0.024, subRailY - 0.02, 0], 0.01,
            8).name = f"{text(name)}.gateBrace"

        gCount = max(2, math.floor(div(leafW - 0.10, picketSpacing)))
        for i in range(gCount):
            px = lerp(0.08, leafW - 0.08, 0.5 if gCount == 1 else div(i, gCount - 1))
            addPicketWithFinial(K, pivot, m, f"{text(name)}.gate", px, leafBot + 0.04, leafTop)

        # Brass latch plate & grip handle on both faces
        K.box(pivot, m.brass, leafW - 0.055, 0.94, 0, 0.055, 0.14, 0.042).name = f"{text(name)}.latchPlate"
        for sz in [-1, 1]:
            K.rod(pivot, m.brass, [leafW - 0.055, 0.96, sz * 0.02], [leafW - 0.055, 0.96, sz * 0.06], 0.008,
                8).name = f"{text(name)}.handlePost"
            K.rod(pivot, m.brass, [leafW - 0.055, 0.96, sz * 0.06], [leafW - 0.14, 0.96, sz * 0.06], 0.007,
                8).name = f"{text(name)}.handleLever"
        anchors.gate = pivot
        anchors.handleFront = gripAnchor(K, pivot, f"{text(name)}.handleFront", leafW - 0.10, 0.96, 0.06)

        # Mark ONLY the animated gate leaf meshes `nxNoBake = true`
        markSubtreeNoBake(pivot)

        def setOpen_2(u, *_):
            assertApiFinite(u, "u", f"{fn}.setOpen")
            pivot.rotation.y = -maxRad * clamp(u, 0, 1)
        api.setOpen = setOpen_2
        api.setOpen(open)

        tagDoorSwing(g, Obj(id=f"{text(name)}.swing", hinge=[-halfGate, 0], radius=gateWidth, fromAngle=0,
            toAngle=maxRad))

        solids.extend([solidSpan("leftWing", -length / 2, -halfGate, 0, height + 0.07, -plinthD / 2 - 0.015,
            plinthD / 2 + 0.015), solidSpan("rightWing", halfGate, length / 2, 0, height + 0.07, -plinthD / 2 - 0.015,
            plinthD / 2 + 0.015)])

    tagFurniture(g, Obj(id=name, kind="fence", corridorExempt=bool(gate), solids=solids))

    return expose(g, api, anchors, Obj(length=length, height=height, plinthHeight=plinthHeight, gate=gate,
        gateWidth=gateWidth if gate else 0, maxAngle=maxAngleDeg * pi / 180 if gate else 0))

# ── 7. Sidewalk Bistro Set (Round Cafe Table + 0..4 Paired Chairs) ──────────
def buildBistroChair(K, parent, m, name, seatY, pairedSurfaceId, x, z, yaw):
    c = K.anchor(parent, name, x, 0, z)
    c.rotation.y = yaw
    seatR = 0.185
    boardY = seatY - 0.024
    backTopY = seatY + 0.41

    # Bentwood/iron contoured circular seat
    K.lathe(c, m.wood, [[0, boardY], [seatR - 0.008, boardY], [seatR, boardY + 0.012], [seatR - 0.006, seatY], [0,
        seatY]], 0, 0, 0, 20).name = f"{text(name)}.seat"

    # 4 slender splayed cast-iron legs with grounded foot pads at y = 0
    legAngles = [pi * 0.25, pi * 0.75, pi * 1.25, pi * 1.75]
    for i in range(4):
        a = legAngles[i]
        bx = cos(a) * 0.175
        bz = sin(a) * 0.175
        tx = cos(a) * 0.145
        tz = sin(a) * 0.145
        K.cylOn(c, m.iron, bx, 0, bz, 0.012, 0.012, 8).name = f"{text(name)}.foot"
        K.rod(c, m.iron, [bx, 0.008, bz], [tx, boardY + 0.004, tz], 0.01, 8).name = f"{text(name)}.leg"
    K.ring(c, m.iron, 0, 0.17, 0, 0.155, 0.007, 20, 6).name = f"{text(name)}.stretcher"

    # Curved bentwood / wrought-iron Parisian café hoop backrest at -Z (sitter faces +Z)
    K.pipe(c, m.iron, [[-0.14, boardY, -0.11], [-0.16, seatY + 0.18, -0.155], [-0.11, backTopY, -0.185], [0,
        backTopY + 0.02, -0.19], [0.11, backTopY, -0.185], [0.16, seatY + 0.18, -0.155], [0.14, boardY, -0.11]], 0.011,
        8).name = f"{text(name)}.backHoop"
    K.pipe(c, m.iron, [[-0.08, seatY + 0.02, -0.145], [-0.06, seatY + 0.21, -0.172], [0, backTopY - 0.07, -0.182],
        [0.06, seatY + 0.21, -0.172], [0.08, seatY + 0.02, -0.145]], 0.008, 8).name = f"{text(name)}.backInnerHoop"

    seatAnchor = K.anchor(c, f"{text(name)}.seatAnchor", 0, seatY, 0.01)
    solids = [solidSpan("legsAndSeat", -0.19, 0.19, 0, seatY, -0.19, 0.19), solidSpan("back", -0.175, 0.175, seatY,
        backTopY + 0.032, -0.205, -0.11)]
    tagFurniture(c, Obj(id=name, kind="chair", seatY=seatY, pairedSurfaceId=pairedSurfaceId, solids=solids))
    return expose(c, Obj(), Obj(seatAnchor=seatAnchor), Obj(seatY=seatY, width=0.38, depth=0.39))

def createSidewalkBistroSet(K=undefined, parent=undefined, opts=undefined, *_):
    """Parisian sidewalk bistro set: round marble/oak cafe table (`topY = 0.74`,
    `underApronY = 0.686`) on weighted cast-iron tripod pedestal with `chairs = 0..4`
    paired bentwood/iron bistro chairs (`seatY = 0.45`, `underApronY - seatY = 0.236 m >= 0.22 m`).
    """
    if opts is undefined:
        opts = Obj()
    fn = "createSidewalkBistroSet"
    o = assertOptsObject(opts, fn)
    chairs, radius, topY, seatY = fields(o, chairs=2, radius=0.44, topY=0.74, seatY=0.45)

    assertIntRange(chairs, 0, 4, "chairs", fn)
    assertRange(radius, 0.32, 0.85, "radius", fn)
    assertRange(topY, 0.68, 0.84, "topY", fn)
    assertRange(seatY, 0.38, 0.50, "seatY", fn)

    slabH = 0.028
    apronH = 0.026
    underApronY = number(fixed(topY - slabH - apronH, 4))  # 0.686 for default topY = 0.74
    if underApronY - seatY < 0.22 - 1e-9:
        raise RangeError(f"{fn}: underApronY ({text(underApronY)}) - seatY ({text(seatY)}) must be >= 0.22 m")

    name = uid("SidewalkBistroSet", o.name)
    m = outdoorPalette(K, o.materials)
    g = seat(K.anchor(parent, name), o)

    # Weighted cast-iron 3-claw tripod pedestal grounded cleanly at y = 0
    K.lathe(g, m.iron, [[0, 0.025], [0.09, 0.025], [0.10, 0.07], [0.068, 0.14], [0.044, 0.20], [0.036,
        underApronY - 0.04], [0.072, underApronY], [0, underApronY]], 0, 0, 0, 20).name = f"{text(name)}.column"

    for i in range(3):
        a = i * tau / 3 + pi / 6
        cx = cos(a)
        cz = sin(a)
        K.pipe(g, m.iron, [[cx * 0.05, 0.16, cz * 0.05], [cx * 0.14, 0.095, cz * 0.14], [cx * 0.22, 0.035, cz * 0.22],
            [cx * 0.245, 0.015, cz * 0.245]], 0.016, 8).name = f"{text(name)}.clawLeg"
        K.cylOn(g, m.iron, cx * 0.245, 0, cz * 0.245, 0.022, 0.018, 10).name = f"{text(name)}.clawPad"

    # Under-apron spider & round tabletop with brass edge gallery
    K.cylOn(g, m.iron, 0, underApronY, 0, radius * 0.42, apronH, 16, radius * 0.56).name = f"{text(name)}.apron"
    K.lathe(g, m.paper, [[0, topY - slabH], [radius - 0.006, topY - slabH], [radius - 0.006, topY], [0, topY]], 0, 0, 0,
        28).name = f"{text(name)}.top"
    K.turnHollow(g, m.brass, [[radius - 0.006, topY - slabH - 0.002], [radius + 0.004, topY - slabH - 0.002],
        [radius + 0.006, topY - slabH * 0.5], [radius + 0.004, topY + 0.001]], [[radius - 0.006, topY + 0.001],
        [radius - 0.006, topY - slabH - 0.002]], 0, 0, 0, 28).name = f"{text(name)}.brassRim"

    # Tag round tabletop as 16-sided convex polygon of user edges for placePropSafely & pairChairToDesk
    polySides = 16
    polygon = []
    edges = []
    for i in range(polySides):
        a = i * tau / polySides
        polygon.append([radius * cos(a), radius * sin(a)])
        edges.append("user_edge")

    surface = tagSurface(g, Obj(id=f"{text(name)}.top", type="table", topY=topY, underApronY=underApronY,
        polygon=polygon, edges=edges))

    tagFurniture(g, Obj(id=name, kind="table", solids=[solidSpan("base", -0.265, 0.265, 0, 0.18, -0.265, 0.265),
        solidSpan("column", -0.072, 0.072, 0.18, underApronY, -0.072, 0.072), solidSpan("top", -radius - 0.006,
        radius + 0.006, underApronY, topY + 0.001, -radius - 0.006, radius + 0.006)]))

    # Paired bentwood/iron café chairs arranged cleanly around the table
    chairList = []
    chairDist = radius + 0.19
    for i in irange(chairs):
        a = i * tau / max(1, chairs)
        cx = cos(a) * chairDist
        cz = sin(a) * chairDist
        yaw = math.atan2(-float(cos(a)), -float(sin(a)))
        chairList.append(buildBistroChair(K, g, m, f"{text(name)}.chair.{i}", seatY, surface.id, cx, cz, yaw))

    return expose(g, Obj(), Obj(chairs=chairList, tableTop=K.anchor(g, f"{text(name)}.tableTop", 0, topY, 0)),
        Obj(radius=radius, topY=topY, underApronY=underApronY, seatY=seatY, chairs=chairs, surfaceId=surface.id))

# ── 8. Street Bollard ────────────────────────────────────────────────────────
def createStreetBollard(K, parent, opts=undefined, *_):
    """Chamfered cast-iron or dressed-stone street bollard with decorative neck ring & cap."""
    if opts is undefined:
        opts = Obj()
    fn = "createStreetBollard"
    o = assertOptsObject(opts, fn)
    style, height, radius, chainRings = fields(o, style="iron", height=0.92, radius=0.11, chainRings=False)

    assertEnum(style, ["iron", "stone"], "style", fn)
    assertRange(height, 0.55, 1.45, "height", fn)
    assertRange(radius, 0.06, 0.25, "radius", fn)
    assertBool(chainRings, "chainRings", fn)

    name = uid("StreetBollard", o.name)
    m = outdoorPalette(K, o.materials)
    g = seat(K.anchor(parent, name), o)

    segs = 8 if style == "stone" else 16
    mat = m.stone if style == "stone" else m.iron
    baseR = radius * 1.24
    neckY = height - radius * 1.45

    K.lathe(g, mat, [[0, 0], [baseR, 0], [baseR, 0.065], [radius * 1.12, 0.11], [radius * 1.04, 0.18], [radius * 0.94,
        neckY - 0.04], [radius * 0.80, neckY], [radius * 0.96, neckY + 0.035], [radius * 0.86, neckY + 0.07],
        [radius * 0.64, height - 0.035], [radius * 0.28, height - 0.008], [0, height]], 0, 0, 0,
        segs).name = f"{text(name)}.body"

    # Decorative brass/bronze neck collar ring
    K.ring(g, m.bronze if style == "stone" else m.brass, 0, neckY + 0.015, 0, radius * 0.92, 0.012, 20,
        8).name = f"{text(name)}.neckRing"

    if chainRings:
        for sx in [-1, 1]:
            eye = K.ring(g, m.iron, sx * (radius * 0.98), neckY - 0.06, 0, 0.032, 0.007, 14, 6)
            eye.rotation.set(0, pi / 2, 0)
            eye.name = f"{text(name)}.chainRing"

    cap = K.anchor(g, f"{text(name)}.cap", 0, height, 0)
    spanX = baseR + 0.04 if chainRings else baseR

    tagFurniture(g, Obj(id=name, kind="bollard", solids=[solidSpan("bollard", -spanX, spanX, 0, height, -baseR,
        baseR)]))

    return expose(g, Obj(), Obj(cap=cap), Obj(style=style, height=height, radius=radius, chainRings=chainRings))

# ── 9. Carved Ashlar Stone Planter Box ───────────────────────────────────────
def createStonePlanterBox(K=undefined, parent=undefined, opts=undefined, *_):
    """Carved ashlar street planter with recessed soil bed (`tagSurface` at `soilY`
    with bounded walls so `placePropSafely(pottedPlant, planter, { strict: true })`
    seats botanicals cleanly without wall penetration).
    """
    if opts is undefined:
        opts = Obj()
    fn = "createStonePlanterBox"
    o = assertOptsObject(opts, fn)
    width, depth, height, wallThickness = fields(o, width=0.96, depth=0.68, height=0.56, wallThickness=0.08)

    assertRange(width, 0.45, 3.0, "width", fn)
    assertRange(depth, 0.45, 2.0, "depth", fn)
    assertRange(height, 0.30, 1.2, "height", fn)
    assertRange(wallThickness, 0.04, min(width, depth) * 0.30, "wallThickness", fn)

    name = uid("StonePlanterBox", o.name)
    m = outdoorPalette(K, o.materials)
    g = seat(K.anchor(parent, name), o)

    plinthH = 0.07
    copingH = 0.05
    soilY = number(fixed(height - 0.075, 4))
    innerW = width - wallThickness * 2
    innerD = depth - wallThickness * 2
    plinthOver = 0.025
    copingOver = 0.022

    # Grounded stepped plinth base (y = 0..plinthH)
    K.boxOn(g, m.plinth, 0, 0, 0, width + plinthOver * 2, plinthH, depth + plinthOver * 2).name = f"{text(name)}.plinth"

    # 4 carved ashlar enclosure walls (plinthH .. height - copingH)
    wallH = height - plinthH - copingH
    for sz in [-1, 1]:
        K.boxOn(g, m.stone, 0, plinthH, sz * (innerD / 2 + wallThickness / 2), width, wallH,
            wallThickness).name = f"{text(name)}.wallZ"
        # Relief frame panel bar on outer face
        K.box(g, m.sandstone, 0, plinthH + wallH * 0.5, sz * (depth / 2 + 0.008), width - 0.14, wallH - 0.10,
            0.016).name = f"{text(name)}.panelZ"
    for sx in [-1, 1]:
        K.boxOn(g, m.stone, sx * (innerW / 2 + wallThickness / 2), plinthH, 0, wallThickness, wallH,
            innerD).name = f"{text(name)}.wallX"
        K.box(g, m.sandstone, sx * (width / 2 + 0.008), plinthH + wallH * 0.5, 0, 0.016, wallH - 0.10,
            depth - 0.14).name = f"{text(name)}.panelX"

    # Moulded overhanging stone coping rim (4 perimeter bars, inner cavity open)
    rimW = wallThickness + copingOver
    for sz in [-1, 1]:
        K.roundedBox(g, m.stone, 0, height - copingH / 2, sz * (innerD / 2 + rimW / 2), width + copingOver * 2, copingH,
            rimW, Obj(radius=0.006)).name = f"{text(name)}.copingZ"
    for sx in [-1, 1]:
        K.roundedBox(g, m.stone, sx * (innerW / 2 + rimW / 2), height - copingH / 2, 0, rimW, copingH, innerD,
            Obj(radius=0.006)).name = f"{text(name)}.copingX"

    # Dark loam soil bed inside the planter cavity reaching exact `soilY`
    soilMat = m.soil.clone()
    soilMat.color.set("#2A211B")
    soilMat.roughness = 0.96
    soilMat.name = "planterLoamSoil"
    K.boxOn(g, soilMat, 0, plinthH, 0, innerW - 0.002, soilY - plinthH, innerD - 0.002).name = f"{text(name)}.soil"

    surface = tagSurface(g, Obj(id=f"{text(name)}.soil", type="pedestal", topY=soilY, rect=Obj(minX=-innerW / 2,
        maxX=innerW / 2, minZ=-innerD / 2, maxZ=innerD / 2), edges=Obj(minZ="bounded", maxZ="bounded", minX="bounded",
        maxX="bounded")))

    # 5 non-overlapping solids leaving the cavity above `soilY` open for planted props
    tagFurniture(g, Obj(id=name, kind="planter", solids=[solidSpan("base", -width / 2 - plinthOver,
        width / 2 + plinthOver, 0, soilY, -depth / 2 - plinthOver, depth / 2 + plinthOver), solidSpan("rimFront",
        -width / 2 - copingOver, width / 2 + copingOver, soilY, height, innerD / 2, depth / 2 + copingOver),
        solidSpan("rimBack", -width / 2 - copingOver, width / 2 + copingOver, soilY, height, -depth / 2 - copingOver,
        -innerD / 2), solidSpan("rimLeft", -width / 2 - copingOver, -innerW / 2, soilY, height, -innerD / 2,
        innerD / 2), solidSpan("rimRight", innerW / 2, width / 2 + copingOver, soilY, height, -innerD / 2,
        innerD / 2)]))

    return expose(g, Obj(), Obj(soilCenter=K.anchor(g, f"{text(name)}.soilCenter", 0, soilY, 0)), Obj(width=width,
        depth=depth, height=height, soilY=soilY, innerWidth=innerW, innerDepth=innerD, surfaceId=surface.id))

# ── 10. Wall-Mounted Shop Awning ─────────────────────────────────────────────
def createShopAwning(K, parent, opts=undefined, *_):
    """Wall-mounted (`mounted: true`, rear plane `z = 0`, projecting `+Z`) sloped striped
    canvas shop awning with scalloped valance, front roller bar, and brass wall brackets.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createShopAwning"
    o = assertOptsObject(opts, fn)
    width, projection, drop, valanceHeight, stripes, colors = fields(o, width=2.6, projection=1.05, drop=0.58,
        valanceHeight=0.22, stripes=10, colors=Obj())

    assertRange(width, 0.8, 6.0, "width", fn)
    assertRange(projection, 0.4, 2.2, "projection", fn)
    assertRange(drop, 0.2, 1.4, "drop", fn)
    assertRange(valanceHeight, 0.08, 0.45, "valanceHeight", fn)
    assertIntRange(stripes, 2, 32, "stripes", fn)
    if not is_object(colors) or colors is None or isinstance(colors, list):
        raise JsTypeError(f"{fn}: colors must be an object")
    assertHexOptional(get(colors, "primary"), "colors.primary", fn)
    assertHexOptional(get(colors, "secondary"), "colors.secondary", fn)

    name = uid("ShopAwning", o.name)
    m = outdoorPalette(K, o.materials)
    g = seat(K.anchor(parent, name), o)

    stripeMatA = K.mat(get(colors, "primary"), 0.86, 0) if get(colors, "primary") else m.oxblood
    stripeMatB = K.mat(get(colors, "secondary"), 0.86, 0) if get(colors, "secondary") else m.linen

    # Wall-flush rear header ledger (z in [0, 0.048], y in [-0.064, 0])
    K.box(g, m.walnut, 0, -0.032, 0.024, width + 0.04, 0.064, 0.048).name = f"{text(name)}.ledger"

    # Sloped striped canvas canopy panels (strictly z >= 0.02)
    startZ = 0.035
    startY = -0.024
    endZ = projection
    endY = -drop
    runZ = endZ - startZ
    runY = startY - endY
    slopeLen = math.hypot(runZ, runY)
    slopeAng = math.atan2(runY, runZ)
    midZ = (startZ + endZ) * 0.5
    midY = (startY + endY) * 0.5
    stripeW = div(width, stripes)

    for i in irange(stripes):
        sx = -width / 2 + (i + 0.5) * stripeW
        mat = stripeMatA if i % 2 == 0 else stripeMatB

        panel = K.box(g, mat, sx, midY, midZ, stripeW - 0.001, 0.018, slopeLen)
        panel.rotation.x = slopeAng
        panel.name = f"{text(name)}.canopyStripe.{i}"

        # Scalloped hanging valance tab along front edge (z = projection - 0.014 .. projection)
        hw = (stripeW - 0.001) * 0.5
        archR = min(hw, valanceHeight * 0.42)
        straightH = valanceHeight - archR
        scallop = T.Shape()
        scallop.moveTo(-hw, 0)
        scallop.lineTo(hw, 0)
        scallop.lineTo(hw, -straightH)
        scallop.absarc(0, -straightH, archR, 0, -pi, True)
        scallop.lineTo(-hw, -straightH)
        scallop.closePath()
        K.carve(g, mat, scallop, 0.014, 0, sx, endY, endZ - 0.014).name = f"{text(name)}.valance.{i}"

    # Front brass roller tube & end caps
    roller = K.cyl(g, m.brass, 0, endY - 0.006, endZ - 0.018, 0.018, width + 0.04, 14)
    roller.rotation.z = pi / 2
    roller.name = f"{text(name)}.roller"
    for sx in [-1, 1]:
        K.egg(g, m.brass, sx * (width / 2 + 0.025), endY - 0.006, endZ - 0.018, 0.024).name = f"{text(name)}.rollerCap"

    # Brass wall brackets (flush against z = 0)
    bracketXs = [-(width / 2 - 0.08), 0, width / 2 - 0.08] if width >= 3.2 else [-(width / 2 - 0.08), width / 2 - 0.08]
    strutBotY = endY - valanceHeight * 0.85
    for i in range(len(bracketXs)):
        bx = bracketXs[i]
        # Flush brass mounting backplate at z = [0, 0.018]
        K.box(g, m.brass, bx, (endY + strutBotY) * 0.5, 0.009, 0.052, valanceHeight + 0.08,
            0.018).name = f"{text(name)}.backplate"
        # Horizontal extension arm & diagonal tension brace
        K.rod(g, m.brass, [bx, endY - 0.006, 0.018], [bx, endY - 0.006, endZ - 0.018], 0.012,
            8).name = f"{text(name)}.arm"
        K.rod(g, m.brass, [bx, strutBotY, 0.018], [bx, endY - 0.01, endZ - 0.08], 0.01, 8).name = f"{text(name)}.brace"
        K.pipe(g, m.brass, [[bx, endY - 0.01, 0.14], [bx, endY - 0.09, 0.24], [bx, strutBotY + 0.04, 0.12]], 0.007,
            6).name = f"{text(name)}.scroll"

    totalHeight = drop + valanceHeight
    tagProp(g, Obj(id=name, mounted=True, bottomY=-totalHeight))

    return expose(g, Obj(), Obj(frontEdge=K.anchor(g, f"{text(name)}.frontEdge", 0, endY, endZ)), Obj(width=width,
        projection=projection, drop=drop, valanceHeight=valanceHeight, totalHeight=totalHeight, stripes=stripes,
        rainSurface=Obj(minX=-width / 2, maxX=width / 2, minZ=startZ, maxZ=endZ, y=startY + div(0.009,
        math.cos(slopeAng)), yEnd=endY + div(0.009, math.cos(slopeAng)))))

# ── 11. Vintage Freestanding Pillar Mailbox ──────────────────────────────────
def createVintageMailbox(K, parent, opts=undefined, *_):
    """Freestanding cast-iron pillar postbox with hinged brass letter flap (`api.setFlap(u)`,
    `nxNoBake = true`) and collection schedule frame.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createVintageMailbox"
    o = assertOptsObject(opts, fn)
    height, radius, flap, color = fields(o, height=1.38, radius=0.20, flap=0, color=undefined)

    assertRange(height, 0.95, 1.85, "height", fn)
    assertRange(radius, 0.13, 0.34, "radius", fn)
    assertRange(flap, 0, 1, "flap", fn)
    assertHexOptional(color, "color", fn)

    name = uid("VintageMailbox", o.name)
    m = outdoorPalette(K, o.materials)
    g = seat(K.anchor(parent, name), o)

    bodyMat = K.mat(color, 0.44, 0.35) if color else m.oxblood
    baseR = radius * 1.24
    plinthH = 0.18
    capBaseY = height - 0.24
    slotY = capBaseY - 0.14

    # Grounded cast-iron stepped plinth (y = 0..plinthH)
    K.lathe(g, m.iron, [[0, 0], [baseR, 0], [baseR, 0.06], [radius * 1.14, 0.10], [radius * 1.06, plinthH], [0,
        plinthH]], 0, 0, 0, 24).name = f"{text(name)}.plinth"

    # Main cylindrical cast-iron pillar body
    K.cylOn(g, bodyMat, 0, plinthH, 0, radius, capBaseY - plinthH, 24).name = f"{text(name)}.pillar"

    # Decorative waist collar rings
    K.ring(g, bodyMat, 0, plinthH + 0.02, 0, radius + 0.012, 0.014, 24, 8).name = f"{text(name)}.baseRing"
    K.ring(g, bodyMat, 0, capBaseY - 0.02, 0, radius + 0.016, 0.016, 24, 8).name = f"{text(name)}.neckRing"

    # Front collection schedule frame (+Z)
    plateY = lerp(plinthH, slotY, 0.54)
    K.roundedBox(g, m.brass, 0, plateY, radius + 0.006, radius * 0.92, 0.18, 0.022,
        Obj(radius=0.005)).name = f"{text(name)}.plateFrame"
    K.box(g, m.paper, 0, plateY, radius + 0.019, radius * 0.76, 0.135, 0.006).name = f"{text(name)}.schedule"

    # Letter-slot aperture surround hood
    slotW = min(0.24, radius * 1.16)
    K.roundedBox(g, bodyMat, 0, slotY, radius + 0.008, slotW + 0.044, 0.088, 0.036,
        Obj(radius=0.008)).name = f"{text(name)}.slotFrame"
    K.box(g, m.iron, 0, slotY, radius + 0.024, slotW, 0.042, 0.012).name = f"{text(name)}.slotRecess"

    # Hinged mail flap (`nxNoBake = true`) pivoted along top lip of the slot
    flapPivot = K.dynamic(g, f"{text(name)}.flapPivot", 0, slotY + 0.024, radius + 0.028)
    K.roundedBox(flapPivot, m.brass, 0, -0.024, 0.007, slotW + 0.012, 0.052, 0.012,
        Obj(radius=0.004)).name = f"{text(name)}.flapPlate"
    K.box(flapPivot, m.brass, 0, -0.046, 0.016, slotW * 0.65, 0.010, 0.012).name = f"{text(name)}.flapLip"
    markSubtreeNoBake(flapPivot)

    # Overhanging fluted weather cap & dome finial crown
    K.lathe(g, bodyMat, [[0, capBaseY], [radius * 1.24, capBaseY], [radius * 1.26, capBaseY + 0.035], [radius * 1.12,
        capBaseY + 0.065], [radius * 0.96, capBaseY + 0.14], [radius * 0.56, capBaseY + 0.195], [radius * 0.24,
        height - 0.025], [0, height]], 0, 0, 0, 24).name = f"{text(name)}.cap"

    def setFlap(u, *_):
        assertApiFinite(u, "u", f"{fn}.setFlap")
        flapPivot.rotation.x = -1.08 * clamp(u, 0, 1)

    setFlap(flap)

    tagFurniture(g, Obj(id=name, kind="mailbox", solids=[solidSpan("pillar", -baseR, baseR, 0, height, -baseR,
        baseR + 0.045)]))

    return expose(g, Obj(setFlap=setFlap), Obj(flap=flapPivot, slot=K.anchor(g, f"{text(name)}.slot", 0, slotY,
        radius + 0.03)), Obj(height=height, radius=radius, slotY=slotY))

# ── 12. Cast-Iron Street Signpost ────────────────────────────────────────────
def createStreetSignpost(K=undefined, parent=undefined, opts=undefined, *_):
    """Cast-iron directional street signpost with stacked arrow blade arms (`blades = 1..4`)
    and turned finial crown.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createStreetSignpost"
    o = assertOptsObject(opts, fn)
    height, blades, bladeLength, bladeHeight, bladeAngles = fields(o, height=2.85, blades=2, bladeLength=0.62,
        bladeHeight=0.14, bladeAngles=undefined)

    assertRange(height, 1.8, 4.5, "height", fn)
    assertIntRange(blades, 1, 4, "blades", fn)
    assertRange(bladeLength, 0.30, 1.10, "bladeLength", fn)
    assertRange(bladeHeight, 0.08, 0.24, "bladeHeight", fn)

    defaultAngles = [0, pi * 0.5, pi, -pi * 0.5]
    angles = undefined
    if bladeAngles is not undefined:
        if not isinstance(bladeAngles, list) or len(bladeAngles) < blades:
            raise RangeError(f"{fn}: bladeAngles must be an array of at least {text(blades)} finite angles")
        angles = []
        for i in irange(blades):
            assertFinite(bladeAngles[i], f"bladeAngles[{i}]", fn)
            angles.append(bladeAngles[i])
    else:
        angles = slice_of(defaultAngles, 0, blades)

    name = uid("StreetSignpost", o.name)
    m = outdoorPalette(K, o.materials)
    g = seat(K.anchor(parent, name), o)

    plinthTop = 0.58
    finialBaseY = height - 0.18

    # Grounded turned cast-iron pedestal base (y = 0..plinthTop)
    K.lathe(g, m.iron, [[0, 0], [0.16, 0], [0.16, 0.045], [0.13, 0.08], [0.105, 0.16], [0.088, 0.44], [0.102, 0.49],
        [0.062, plinthTop], [0, plinthTop]], 0, 0, 0, 12).name = f"{text(name)}.plinth"

    # Tapered cast-iron post & decorative collar rings
    K.cylOn(g, m.iron, 0, plinthTop, 0, 0.048, finialBaseY - plinthTop, 16, 0.036).name = f"{text(name)}.post"
    K.ring(g, m.iron, 0, lerp(plinthTop, finialBaseY, 0.45), 0, 0.048, 0.011, 16, 6).name = f"{text(name)}.midRing"

    # Stacked directional arrow blade arms
    bladeAnchors = []
    stepY = bladeHeight + 0.038
    firstBladeY = finialBaseY - 0.06 - bladeHeight * 0.5
    lowestBladeY = firstBladeY - (blades - 1) * stepY - bladeHeight * 0.5

    for i in irange(blades):
        by = firstBladeY - i * stepY
        arm = K.anchor(g, f"{text(name)}.blade.{i}", 0, by, 0)
        arm.rotation.y = angles[i]

        K.cyl(arm, m.iron, 0, 0, 0, 0.046, bladeHeight * 0.72, 14).name = f"{text(name)}.collar.{i}"

        # Closed pointed pentagonal directional arrow blade extending along +X
        tipStart = bladeLength - bladeHeight * 0.55
        hh = bladeHeight * 0.5
        bladeShape = T.Shape()
        bladeShape.moveTo(0.038, -hh)
        bladeShape.lineTo(tipStart, -hh)
        bladeShape.lineTo(bladeLength, 0)
        bladeShape.lineTo(tipStart, hh)
        bladeShape.lineTo(0.038, hh)
        bladeShape.closePath()
        K.carve(arm, m.iron, bladeShape, 0.022, 0, 0, 0, -0.011).name = f"{text(name)}.bladeBody.{i}"

        # Recessed parchment enamel sign face on both sides
        faceW = max(0.12, tipStart - 0.08)
        for sz in [-1, 1]:
            K.box(arm, m.paper, 0.055 + faceW * 0.5, 0, sz * 0.0125, faceW, bladeHeight - 0.032,
                0.004).name = f"{text(name)}.bladeFace.{i}"

        # Small decorative scroll bracket under blade root
        K.pipe(arm, m.iron, [[0.038, -hh - 0.035, 0], [0.11, -hh - 0.022, 0], [0.16, -hh, 0]], 0.007,
            6).name = f"{text(name)}.bladeBrace.{i}"

        bladeAnchors.append(arm)

    # Turned cast-iron acorn finial crown
    K.lathe(g, m.iron, [[0, finialBaseY], [0.052, finialBaseY], [0.046, finialBaseY + 0.03], [0.032,
        finialBaseY + 0.055], [0.044, finialBaseY + 0.10], [0.028, finialBaseY + 0.145], [0.012, height - 0.015], [0,
        height]], 0, 0, 0, 14).name = f"{text(name)}.finial"

    tagFurniture(g, Obj(id=name, kind="signpost", solids=[solidSpan("plinth", -0.16, 0.16, 0, plinthTop, -0.16, 0.16),
        solidSpan("post", -0.052, 0.052, plinthTop, lowestBladeY, -0.052, 0.052), solidSpan("blades", -bladeLength,
        bladeLength, lowestBladeY - 0.04, height, -bladeLength, bladeLength)]))

    return expose(g, Obj(), Obj(finial=K.anchor(g, f"{text(name)}.finialAnchor", 0, height, 0), blades=bladeAnchors),
        Obj(height=height, blades=blades, bladeLength=bladeLength, bladeHeight=bladeHeight))

# ── 13. Chamfered Granite Curb Section & Gutter Apron ────────────────────────
def createCurbSection(K, parent, opts=undefined, *_):
    """Segmented chamfered granite curbstone and street gutter apron (`tagFurniture` + `tagSurface`).
    Curbstone lies toward `-Z` and gutter apron projects toward `+Z` (street side).
    """
    if opts is undefined:
        opts = Obj()
    fn = "createCurbSection"
    o = assertOptsObject(opts, fn)
    length, curbWidth, curbHeight, gutterWidth, gutterThickness, chamfer, blocks = fields(o, length=2.4, curbWidth=0.24,
        curbHeight=0.16, gutterWidth=0.34, gutterThickness=0.04, chamfer=0.025, blocks=3)

    assertRange(length, 0.4, 8.0, "length", fn)
    assertRange(curbWidth, 0.10, 0.60, "curbWidth", fn)
    assertRange(curbHeight, 0.06, 0.35, "curbHeight", fn)
    assertRange(gutterWidth, 0.10, 0.80, "gutterWidth", fn)
    assertRange(gutterThickness, 0.018, curbHeight - 0.015, "gutterThickness", fn)
    assertRange(chamfer, 0.005, min(curbWidth, curbHeight) * 0.42, "chamfer", fn)
    assertIntRange(blocks, 1, 20, "blocks", fn)

    name = uid("CurbSection", o.name)
    m = outdoorPalette(K, o.materials)
    g = seat(K.anchor(parent, name), o)

    totalD = curbWidth + gutterWidth
    zBack = -totalD / 2
    zCurbFront = zBack + curbWidth
    zGutterFront = totalD / 2

    # Build chamfered granite curbstone blocks along X (with crisp mortar reveals)
    blockLen = div(length, blocks)
    jointGap = min(0.008, blockLen * 0.025) if blocks > 1 else 0

    curbProfile = T.Shape()
    # Shape XY maps to local (Z, Y) after rotating +pi/2 around Y (or extruding along +X via rotateY)
    # Using (-z, y) so after rotateY(pi/2): (x, y, z)_world = (z_ext, y_shape, -x_shape) -> z = x_orig!
    curbProfile.moveTo(-zBack, 0)
    curbProfile.lineTo(-zCurbFront, 0)
    curbProfile.lineTo(-zCurbFront, curbHeight - chamfer)
    curbProfile.lineTo(-(zCurbFront - chamfer), curbHeight)
    curbProfile.lineTo(-zBack, curbHeight)
    curbProfile.closePath()

    for i in irange(blocks):
        x0 = -length / 2 + i * blockLen + (0 if i == 0 else jointGap * 0.5)
        segLen = blockLen - (jointGap * 0.5 if i == 0 or i == blocks - 1 else jointGap)
        geo = T.ExtrudeGeometry(curbProfile, Obj(depth=segLen, bevelEnabled=False))
        geo.rotateY(pi / 2)
        K.applyBoxProjectedUVs(geo, 1.0)
        K.ensureOutward(geo)
        blk = K.solid(K.mesh(g, geo, m.stone, x0, 0, 0))
        blk.name = f"{text(name)}.curbBlock.{i}"

    # Mortar backing joints between blocks so there is no light leak
    if blocks > 1:
        for i in irange(1, blocks):
            jx = -length / 2 + i * blockLen
            K.boxOn(g, m.plinth, jx, 0, (zBack + zCurbFront - chamfer * 0.5) * 0.5, jointGap + 0.002,
                curbHeight - 0.008, curbWidth - 0.012).name = f"{text(name)}.joint.{i}"

    # Gently dished street gutter apron running along +Z edge
    gutterProfile = T.Shape()
    midGutterZ = zCurbFront + gutterWidth * 0.35
    dishY = max(0.012, gutterThickness - 0.008)
    gutterProfile.moveTo(-zCurbFront, 0)
    gutterProfile.lineTo(-zGutterFront, 0)
    gutterProfile.lineTo(-zGutterFront, gutterThickness)
    gutterProfile.lineTo(-midGutterZ, dishY)
    gutterProfile.lineTo(-zCurbFront, gutterThickness * 0.92)
    gutterProfile.closePath()

    gutterGeo = T.ExtrudeGeometry(gutterProfile, Obj(depth=length, bevelEnabled=False))
    gutterGeo.rotateY(pi / 2)
    K.applyBoxProjectedUVs(gutterGeo, 1.0)
    K.ensureOutward(gutterGeo)
    gutterMesh = K.solid(K.mesh(g, gutterGeo, m.slate, -length / 2, 0, 0))
    gutterMesh.name = f"{text(name)}.gutter"

    surface = tagSurface(g, Obj(id=f"{text(name)}.top", type="ledge", topY=curbHeight, rect=Obj(minX=-length / 2,
        maxX=length / 2, minZ=zBack, maxZ=zCurbFront - chamfer), edges=Obj(minZ="bounded", maxZ="free",
        minX="open_side", maxX="open_side")))

    tagFurniture(g, Obj(id=name, kind="curb", solids=[solidSpan("curbstone", -length / 2, length / 2, 0, curbHeight,
        zBack, zCurbFront), solidSpan("gutter", -length / 2, length / 2, 0, gutterThickness, zCurbFront,
        zGutterFront)]))

    return expose(g, Obj(), Obj(), Obj(length=length, curbWidth=curbWidth, curbHeight=curbHeight,
        gutterWidth=gutterWidth, gutterThickness=gutterThickness, chamfer=chamfer, blocks=blocks, totalDepth=totalD,
        surfaceId=surface.id))

# ── Frozen Outdoor Scenery Catalog ───────────────────────────────────────────
OUTDOOR_CATALOG = freeze_data(Obj(createCobblestonePaving=createCobblestonePaving,
    createFlagstonePath=createFlagstonePath, createStreetLamp=createStreetLamp, createParkBench=createParkBench,
    createStoneFountain=createStoneFountain, createIronFenceSection=createIronFenceSection,
    createSidewalkBistroSet=createSidewalkBistroSet, createStreetBollard=createStreetBollard,
    createStonePlanterBox=createStonePlanterBox, createShopAwning=createShopAwning,
    createVintageMailbox=createVintageMailbox, createStreetSignpost=createStreetSignpost,
    createCurbSection=createCurbSection))
