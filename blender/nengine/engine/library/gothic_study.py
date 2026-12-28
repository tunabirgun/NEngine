# SPDX-License-Identifier: MIT
# Translated from src/library/gothic_study.js. Do not edit.
"""NEngine Gothic Study Architecture & Furnishings Catalog (1:1 Metres)

Six reusable 19th-century Gothic Revival architectural assemblies and study props:
  - `createGothicCasementWindow`: Pointed-arch lancet/tracery leaded-glass window with
    deep carved stone embrasure, wind-coupled velvet draperies (`setWind(t, airAt)`), and
    optional swaying bare exterior autumn branches.
  - `createGothicBookcase`: Carved dark walnut Gothic Revival bookcase with pointed-arch
    crown mouldings, 5–6 shelves packed with deterministically seeded leather-bound folios
    (material-batched for low draw calls), and named shelf surface anchors.
  - `createGothicFireplace`: Carved dark stone/slate Tudor-pointed-arch hearth mantel with
    wrought-iron andirons, charred split logs, ember/flame bed hooks, and mantel surface anchors.
  - `createWaxSealKit`: Brass signet stamp (grip-tagged), scarlet sealing-wax stick, melted
    wax seal boss, and folded sealed parchment letter.
  - `createDrippingChamberstick`: Tarnished brass saucer candlestick with ring handle (grip-tagged),
    tapered beeswax candle with sculpted frozen wax drips, charred wick, and live `flame` anchor
    compatible with `createFlameBody` / physical `beeswax_candle` emitters.
  - `createLooseFloorboard`: Slightly proud/ajar aged dark oak floorboard plank (`setLift(u)`)
    over a recessed dark cavity with a controllable under-floor crimson-amber glow (`setPulse(v)`).
"""
import math
from ..js import (Map, Obj, Uint8Array, at, default, div, fields, freeze_data, get, i32, irange, iround, is_finite,
    join, keys, length as js_length, map_with, merge, nil, parse_int, power, rem, replace, slice_of, take, text, truthy,
    u32, undefined)
from ..core import three as T
from ..core.math import (clamp, ease, hash01, hash2, lerp, smoothNoise2)
from ..core.emitter_tags import tagEmitter
from ..kinematics.wind_field import airVelocity
from ..validation.spatial_tags import tagFurniture, tagProp, tagSurface
from .common import (expose, gripAnchor, seat, solidSpan, uid)
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants, designRow
from .joinery import (bar, barProfile, clipLine, fuse, moulding, openingPath, openingTop, plate)
from .openings import recommendedTimes, restOf
from .drapery import createDrape
from .fire_elements import createFlameBody
from .vessels.forms import beadGeometry, sweepGeometry, turnedGeometry

PI = math.pi
TAU = PI * 2
sin = math.sin
cos = math.cos

# ── Deterministic Procedural Surface Textures (Zero External Assets) ─────────
GOTHIC_TEX_CACHE = Map()

def parseHexRGB(hex):
    n = parse_int(replace(text(hex), "#", ""), 16)
    return [u32(i32(n) >> 16) & 255, u32(i32(n) >> 8) & 255, u32(n) & 255]

def makeDataTex(data, N, opts=undefined, *_):
    srgb, repeat = fields(opts, srgb=True, repeat=[1, 1])
    tex = T.DataTexture(data, N, N, T.RGBAFormat)
    if srgb:
        tex.colorSpace = T.SRGBColorSpace
    tex.wrapS = T.RepeatWrapping
    tex.wrapT = T.RepeatWrapping
    tex.repeat.set(repeat[0], repeat[1])
    tex.needsUpdate = True
    return tex

def createWoodGrainTexture(baseHex, darkHex, seed=601, repeat=undefined, contrast=1.0):
    if repeat is undefined:
        repeat = [1.4, 2.0]
    key = f"wood:{text(baseHex)}|{text(darkHex)}|{text(seed)}|{join(repeat, ",")}|{text(contrast)}"
    if GOTHIC_TEX_CACHE.has(key):
        return GOTHIC_TEX_CACHE.get(key)
    base = parseHexRGB(baseHex)
    dark = parseHexRGB(darkHex)
    N = 128
    data = Uint8Array(N * N * 4)
    for y in range(N):
        for x in range(N):
            u = div(x, N)
            v = div(y, N)
            warp = (smoothNoise2(u, v, 3, 2, seed) - 0.5) * 2.4 + (smoothNoise2(u, v, 9, 4, seed + 7) - 0.5) * 0.7
            ring = 0.5 + 0.5 * sin((v * 13 + warp * 4.4) * TAU)
            grain = power(ring, 1.75)
            fiber = (smoothNoise2(u, v, 5, 34, seed + 13) - 0.5) * 16 * contrast
            wear = (smoothNoise2(u, v, 4, 4, seed + 23) - 0.5) * 10 * contrast
            pore = (hash2(x, y >> 1, seed + 31) - 0.5) * 6 * contrast
            mix = clamp(grain * 0.62 * contrast, 0, 0.84)
            off = (y * N + x) * 4
            data[off] = iround(clamp(lerp(base[0], dark[0], mix) + fiber + wear + pore, 6, 232))
            data[off + 1] = iround(clamp(lerp(base[1], dark[1], mix) + fiber * 0.88 + wear * 0.9 + pore, 5, 232))
            data[off + 2] = iround(clamp(lerp(base[2], dark[2], mix) + fiber * 0.76 + wear * 0.8 + pore, 5, 232))
            data[off + 3] = 255
    tex = makeDataTex(data, N, Obj(srgb=True, repeat=repeat))
    GOTHIC_TEX_CACHE.set(key, tex)
    return tex

def createAshlarStoneTexture(baseHex, mortarHex, seed=641, repeat=undefined):
    if repeat is undefined:
        repeat = [1.8, 1.8]
    key = f"stone:{text(baseHex)}|{text(mortarHex)}|{text(seed)}|{join(repeat, ",")}"
    if GOTHIC_TEX_CACHE.has(key):
        return GOTHIC_TEX_CACHE.get(key)
    base = parseHexRGB(baseHex)
    mortar = parseHexRGB(mortarHex)
    N = 128
    col = Uint8Array(N * N * 4)
    rgh = Uint8Array(N * N * 4)
    courses = 6
    blocks = 3
    for y in range(N):
        for x in range(N):
            u = div(x, N)
            v = div(y, N)
            row = math.floor(v * courses)
            rv = rem(v * courses, 1)
            shift = rem(row, 2) * 0.5
            bu = rem(rem(u * blocks + shift, 1) + 1, 1)
            blockId = math.floor(u * blocks + shift)
            blockTone = (hash2(blockId, row, seed) - 0.5) * 14
            mortarMask = 1 if rv < 0.055 or bu < 0.032 else 0
            micro = (smoothNoise2(u, v, 14, 14, seed + 5) - 0.5) * 14 + (smoothNoise2(u, v, 5, 5, seed + 11) - 0.5) * 11
            speckle = (hash2(x, y, seed + 17) - 0.5) * 7
            off = (y * N + x) * 4
            if mortarMask:
                col[off] = iround(clamp(mortar[0] + speckle * 0.5, 4, 220))
                col[off + 1] = iround(clamp(mortar[1] + speckle * 0.5, 4, 220))
                col[off + 2] = iround(clamp(mortar[2] + speckle * 0.5, 4, 220))
                r = iround(0.95 * 255)
                rgh[off] = r
                rgh[off + 1] = r
                rgh[off + 2] = r
            else:
                col[off] = iround(clamp(base[0] + blockTone + micro + speckle, 8, 225))
                col[off + 1] = iround(clamp(base[1] + blockTone + micro + speckle, 8, 225))
                col[off + 2] = iround(clamp(base[2] + blockTone + micro * 1.05 + speckle, 8, 225))
                r = iround(clamp(0.76 + (smoothNoise2(u, v, 9, 9, seed + 23) - 0.5) * 0.22, 0.58, 0.96) * 255)
                rgh[off] = r
                rgh[off + 1] = r
                rgh[off + 2] = r
            col[off + 3] = 255
            rgh[off + 3] = 255
    out = Obj(map=makeDataTex(col, N, Obj(srgb=True, repeat=repeat)), roughnessMap=makeDataTex(rgh, N, Obj(srgb=False,
        repeat=repeat)))
    GOTHIC_TEX_CACHE.set(key, out)
    return out

def createVelvetNapTexture(baseHex, shadowHex, seed=677):
    key = f"velvet:{text(baseHex)}|{text(shadowHex)}|{text(seed)}"
    if GOTHIC_TEX_CACHE.has(key):
        return GOTHIC_TEX_CACHE.get(key)
    base = parseHexRGB(baseHex)
    dark = parseHexRGB(shadowHex)
    N = 128
    data = Uint8Array(N * N * 4)
    for y in range(N):
        for x in range(N):
            u = div(x, N)
            v = div(y, N)
            # Tactile crushed velvet pile nap + fine twill micro-weave.
            nap = smoothNoise2(u, v, 6, 12, seed) * 0.65 + smoothNoise2(u, v, 18, 24, seed + 7) * 0.35
            weave = 3.5 if u32(x + y) & 1 else -3.5
            fine = (hash2(x, y, seed + 13) - 0.5) * 6
            mix = clamp((nap - 0.22) * 1.15, 0, 0.85)
            off = (y * N + x) * 4
            data[off] = iround(clamp(lerp(dark[0], base[0], mix) + weave + fine, 6, 220))
            data[off + 1] = iround(clamp(lerp(dark[1], base[1], mix) + weave * 0.6 + fine * 0.6, 4, 200))
            data[off + 2] = iround(clamp(lerp(dark[2], base[2], mix) + weave * 0.6 + fine * 0.6, 4, 200))
            data[off + 3] = 255
    tex = makeDataTex(data, N, Obj(srgb=True, repeat=[2.2, 3.0]))
    GOTHIC_TEX_CACHE.set(key, tex)
    return tex

def createTarnishedBrassTexture(seed=701):
    key = f"brass:{text(seed)}"
    if GOTHIC_TEX_CACHE.has(key):
        return GOTHIC_TEX_CACHE.get(key)
    N = 128
    col = Uint8Array(N * N * 4)
    rgh = Uint8Array(N * N * 4)
    bright = [190, 150, 78]
    tarnish = [104, 78, 38]
    for y in range(N):
        for x in range(N):
            u = div(x, N)
            v = div(y, N)
            mottle = smoothNoise2(u, v, 5, 5, seed) * 0.62 + smoothNoise2(u, v, 15, 15, seed + 7) * 0.38
            latheLine = (smoothNoise2(u, v, 2, 30, seed + 13) - 0.5) * 14
            t = clamp((mottle - 0.26) * 1.18, 0, 0.86)
            off = (y * N + x) * 4
            col[off] = iround(clamp(lerp(bright[0], tarnish[0], t) + latheLine, 36, 232))
            col[off + 1] = iround(clamp(lerp(bright[1], tarnish[1], t) + latheLine * 0.85, 28, 220))
            col[off + 2] = iround(clamp(lerp(bright[2], tarnish[2], t) + latheLine * 0.55, 16, 175))
            col[off + 3] = 255
            rv = iround(clamp(lerp(0.24, 0.52, t) + (hash2(x, y, seed + 19) - 0.5) * 0.04, 0.2, 0.6) * 255)
            rgh[off] = rv
            rgh[off + 1] = rv
            rgh[off + 2] = rv
            rgh[off + 3] = 255
    out = Obj(map=makeDataTex(col, N, Obj(srgb=True, repeat=[1.5, 1.5])), roughnessMap=makeDataTex(rgh, N,
        Obj(srgb=False, repeat=[1.5, 1.5])))
    GOTHIC_TEX_CACHE.set(key, out)
    return out

def createLeatherBindingTexture(baseHex, seed=733):
    key = f"leather:{text(baseHex)}|{text(seed)}"
    if GOTHIC_TEX_CACHE.has(key):
        return GOTHIC_TEX_CACHE.get(key)
    base = parseHexRGB(baseHex)
    N = 64
    data = Uint8Array(N * N * 4)
    for y in range(N):
        for x in range(N):
            u = div(x, N)
            v = div(y, N)
            pebble = (smoothNoise2(u, v, 20, 20, seed) - 0.5) * 20
            patina = (smoothNoise2(u, v, 4, 6, seed + 11) - 0.5) * 14
            fine = (hash2(x, y, seed + 19) - 0.5) * 6
            off = (y * N + x) * 4
            data[off] = iround(clamp(base[0] + pebble + patina + fine, 10, 224))
            data[off + 1] = iround(clamp(base[1] + pebble * 0.85 + patina * 0.85 + fine, 8, 220))
            data[off + 2] = iround(clamp(base[2] + pebble * 0.78 + patina * 0.78 + fine, 8, 216))
            data[off + 3] = 255
    tex = makeDataTex(data, N, Obj(srgb=True, repeat=[2.4, 2.4]))
    GOTHIC_TEX_CACHE.set(key, tex)
    return tex

def createLaidParchmentTexture(seed=761):
    key = f"parchment:{text(seed)}"
    if GOTHIC_TEX_CACHE.has(key):
        return GOTHIC_TEX_CACHE.get(key)
    base = [210, 198, 174]
    N = 128
    data = Uint8Array(N * N * 4)
    for y in range(N):
        for x in range(N):
            u = div(x, N)
            v = div(y, N)
            # Laid paper horizontal wire lines + spaced vertical chain lines + deckle aging + fold crease.
            wire = sin(v * 64 * PI) * 2.6
            chain = -5.5 if abs(rem(u * 6, 1) - 0.5) < 0.025 else 0
            stain = (smoothNoise2(u, v, 4, 4, seed) - 0.5) * 16 + (smoothNoise2(u, v, 12, 12, seed + 7) - 0.5) * 8
            edgeDist = min(u, 1 - u, v, 1 - v)
            deckle = (1 - ease(0, 0.12, edgeDist)) * -14
            crease = math.exp(-((v - 0.5) / 0.018) ** 2) * -7
            fiber = (hash2(x, y, seed + 17) - 0.5) * 5
            delta = wire + chain + stain + deckle + crease + fiber
            off = (y * N + x) * 4
            data[off] = iround(clamp(base[0] + delta, 120, 234))
            data[off + 1] = iround(clamp(base[1] + delta * 0.96, 110, 226))
            data[off + 2] = iround(clamp(base[2] + delta * 0.88, 96, 210))
            data[off + 3] = 255
    tex = makeDataTex(data, N, Obj(srgb=True, repeat=[1, 1]))
    GOTHIC_TEX_CACHE.set(key, tex)
    return tex

def createEmberSlitTexture():
    key = "ember_slit"
    if GOTHIC_TEX_CACHE.has(key):
        return GOTHIC_TEX_CACHE.get(key)
    N = 128
    data = Uint8Array(N * N * 4)
    for y in range(N):
        for x in range(N):
            u = div(x, N - 1)
            v = div(y, N - 1)
            # Narrow glowing ember centerline across V, tapering softly toward ends along U.
            across = math.exp(-((v - 0.5) / 0.19) ** 2)
            along = power(sin(PI * clamp(u, 0, 1)), 0.55)
            crackle = 0.78 + 0.22 * smoothNoise2(u, v, 8, 4, 797)
            heat = clamp(across * along * crackle, 0, 1)
            off = (y * N + x) * 4
            data[off] = iround(clamp(lerp(18, 215, power(heat, 0.72)), 0, 224))
            data[off + 1] = iround(clamp(lerp(6, 78, power(heat, 1.45)), 0, 160))
            data[off + 2] = iround(clamp(lerp(5, 22, power(heat, 2.2)), 0, 80))
            data[off + 3] = 255
    tex = makeDataTex(data, N, Obj(srgb=True, repeat=[1, 1]))
    GOTHIC_TEX_CACHE.set(key, tex)
    return tex

def createHonedSlateTexture(baseHex, veinHex, seed=667, repeat=undefined):
    if repeat is undefined:
        repeat = [1.0, 1.0]
    key = f"honed_slate:{text(baseHex)}|{text(veinHex)}|{text(seed)}|{join(repeat, ",")}"
    if GOTHIC_TEX_CACHE.has(key):
        return GOTHIC_TEX_CACHE.get(key)
    base = parseHexRGB(baseHex)
    vein = parseHexRGB(veinHex)
    N = 128
    col = Uint8Array(N * N * 4)
    rgh = Uint8Array(N * N * 4)
    for y in range(N):
        for x in range(N):
            u = div(x, N)
            v = div(y, N)
            # Monolithic honed stone / slate slab: subtle mineral clouding & hairline strata, zero brick mortar!
            cloud = smoothNoise2(u, v, 4, 4, seed) * 0.58 + smoothNoise2(u, v, 11, 9, seed + 7) * 0.42
            warp = (smoothNoise2(u, v, 3, 3, seed + 13) - 0.5) * 1.4
            strata = abs(sin((u * 2.5 + v * 6.0 + warp) * PI)) ** 6.0
            fine = (hash2(x, y, seed + 19) - 0.5) * 6
            mix = clamp((cloud - 0.25) * 0.85, 0, 0.72)
            off = (y * N + x) * 4
            col[off] = iround(clamp(lerp(base[0], vein[0], mix) + strata * 10 + fine, 10, 210))
            col[off + 1] = iround(clamp(lerp(base[1], vein[1], mix) + strata * 10 + fine, 10, 210))
            col[off + 2] = iround(clamp(lerp(base[2], vein[2], mix) + strata * 11 + fine, 12, 215))
            col[off + 3] = 255
            rv = iround(clamp(0.56 + (cloud - 0.5) * 0.20 - strata * 0.08, 0.38, 0.78) * 255)
            rgh[off] = rv
            rgh[off + 1] = rv
            rgh[off + 2] = rv
            rgh[off + 3] = 255
    out = Obj(map=makeDataTex(col, N, Obj(srgb=True, repeat=repeat)), roughnessMap=makeDataTex(rgh, N, Obj(srgb=False,
        repeat=repeat)))
    GOTHIC_TEX_CACHE.set(key, out)
    return out

def createHearthEmberTexture(seed=809):
    key = f"hearth_ember:{text(seed)}"
    if GOTHIC_TEX_CACHE.has(key):
        return GOTHIC_TEX_CACHE.get(key)
    N = 128
    col = Uint8Array(N * N * 4)
    em = Uint8Array(N * N * 4)
    for y in range(N):
        for x in range(N):
            u = div(x, N)
            v = div(y, N)
            radial = 1 - clamp(math.hypot((u - 0.5) * 1.9, (v - 0.5) * 1.9), 0, 1)
            # Charred coal fissures: ridged low-frequency cracks glowing deep molten amber-crimson underneath.
            n1 = smoothNoise2(u, v, 6, 6, seed)
            n2 = smoothNoise2(u, v, 14, 14, seed + 11)
            ridge = 1 - abs(n1 * 2 - 1)
            fissure = power(clamp(ridge * 0.75 + (1 - abs(n2 * 2 - 1)) * 0.35, 0, 1), 3.2)
            heat = clamp(fissure * (0.35 + 0.85 * radial), 0, 1)
            ash = (hash2(x, y, seed + 23) - 0.5) * 10
            off = (y * N + x) * 4
            # Base albedo: charred coal black-grey crust with warm dark-red glowing crevices.
            col[off] = iround(clamp(lerp(20, 165, heat) + ash, 10, 210))
            col[off + 1] = iround(clamp(lerp(17, 56, power(heat, 1.35)) + ash * 0.7, 8, 150))
            col[off + 2] = iround(clamp(lerp(16, 16, power(heat, 1.8)) + ash * 0.5, 8, 90))
            col[off + 3] = 255
            # Emissive map: dark coal crust emits 0; deep molten fissures glow incandescent orange-crimson.
            em[off] = iround(clamp(power(heat, 0.78) * 235, 0, 235))
            em[off + 1] = iround(clamp(power(heat, 1.55) * 112, 0, 180))
            em[off + 2] = iround(clamp(power(heat, 2.6) * 28, 0, 90))
            em[off + 3] = 255
    out = Obj(map=makeDataTex(col, N, Obj(srgb=True, repeat=[1, 1])), emissiveMap=makeDataTex(em, N, Obj(srgb=True,
        repeat=[1, 1])))
    GOTHIC_TEX_CACHE.set(key, out)
    return out

def createRainGlassTexture(seed=823):
    key = f"rain_glass:{text(seed)}"
    if GOTHIC_TEX_CACHE.has(key):
        return GOTHIC_TEX_CACHE.get(key)
    N = 128
    rgh = Uint8Array(N * N * 4)
    # Precompute subtle deterministic wet rivulets & beaded droplets so glass catches wet highlights.
    drops = []
    for i in range(42):
        drops.append(Obj(u=hash01(f"rgu_{text(seed)}", i), v=hash01(f"rgv_{text(seed)}", i), r=lerp(0.008, 0.022,
            hash01(f"rgr_{text(seed)}", i)), tail=lerp(0.05, 0.16, hash01(f"rgt_{text(seed)}", i))))
    for y in range(N):
        for x in range(N):
            u = div(x, N)
            v = div(y, N)
            # Aged crown-glass slight waviness + damp mistiness, sharpened along wet raindrop rivulets.
            wet = 0
            for i in range(len(drops)):
                d = drops[i]
                du = min(abs(u - d.u), 1 - abs(u - d.u))
                dv = v - d.v
                bead = math.hypot(du, dv * 0.72)
                if bead < d.r:
                    wet = max(wet, 1 - div(bead, d.r))
                if dv > 0 and dv < d.tail and du < d.r * 0.32:
                    wet = max(wet, (1 - div(dv, d.tail)) * (1 - div(du, d.r * 0.32)) * 0.72)
            mist = smoothNoise2(u, v, 8, 8, seed) * 0.14
            rough = clamp(0.32 + mist - wet * 0.28, 0.04, 0.52)
            rv = iround(rough * 255)
            off = (y * N + x) * 4
            rgh[off] = rv
            rgh[off + 1] = rv
            rgh[off + 2] = rv
            rgh[off + 3] = 255
    tex = makeDataTex(rgh, N, Obj(srgb=False, repeat=[1.6, 2.4]))
    GOTHIC_TEX_CACHE.set(key, tex)
    return tex

STORM_SKY_VERTEX = "\nvarying vec2 vUv;\nvoid main() {\n  vUv = uv;\n  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);\n}"

STORM_SKY_FRAGMENT = "\nvarying vec2 vUv;\nuniform float uTime;\nuniform float uWindX;\nuniform float uLightning;\nuniform float uRain;\nuniform float uLoopPeriod;\n\nfloat hash21(vec2 p) {\n  p = fract(p * vec2(123.34, 456.21));\n  p += dot(p, p + 45.32);\n  return fract(p.x * p.y);\n}\n\nfloat vnoise(vec2 p) {\n  vec2 i = floor(p);\n  vec2 f = fract(p);\n  vec2 u = f * f * (3.0 - 2.0 * f);\n  float a = hash21(i);\n  float b = hash21(i + vec2(1.0, 0.0));\n  float c = hash21(i + vec2(0.0, 1.0));\n  float d = hash21(i + vec2(1.0, 1.0));\n  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);\n}\n\nfloat vnoiseP(vec2 p, vec2 per) {\n  vec2 i = floor(p);\n  vec2 f = fract(p);\n  vec2 u = f * f * (3.0 - 2.0 * f);\n  vec2 i00 = mod(mod(i, per) + per, per);\n  vec2 i10 = mod(i00 + vec2(1.0, 0.0), per);\n  vec2 i01 = mod(i00 + vec2(0.0, 1.0), per);\n  vec2 i11 = mod(i00 + vec2(1.0, 1.0), per);\n  float a = hash21(i00);\n  float b = hash21(i10);\n  float c = hash21(i01);\n  float d = hash21(i11);\n  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);\n}\n\nfloat fbm(vec2 p) {\n  float v = 0.0;\n  float a = 0.5;\n  for (int i = 0; i < 4; i++) {\n    v += a * vnoise(p);\n    p = p * 2.06 + vec2(13.1, 7.7);\n    a *= 0.5;\n  }\n  return v;\n}\n\nfloat fbmP(vec2 p, vec2 per) {\n  float v = 0.0;\n  float a = 0.5;\n  vec2 q = p;\n  vec2 pr = per;\n  for (int i = 0; i < 4; i++) {\n    v += a * vnoiseP(q, pr);\n    q = q * 2.0 + vec2(13.0, 7.0);\n    pr *= 2.0;\n    a *= 0.5;\n  }\n  return v;\n}\n\nvoid main() {\n  vec2 uv = clamp(vUv, 0.0, 1.0);\n  // Genuinely dark brooding midnight storm sky (darker than warm candlelit study except on lightning flash!).\n  vec3 zenith = vec3(0.005, 0.008, 0.018);\n  vec3 horizon = vec3(0.024, 0.036, 0.064);\n  vec3 sky = mix(horizon, zenith, smoothstep(0.06, 0.90, uv.y));\n\n  // Drifting multi-layer heavy thunderheads coupled to time & wind (strictly periodic when uLoopPeriod > 0).\n  float c1;\n  float c2;\n  float streak;\n  if (uLoopPeriod > 0.0) {\n    float ph = fract(uTime / uLoopPeriod);\n    float p1 = 4.0;\n    float k1 = max(1.0, floor((0.042 * uLoopPeriod) / p1 + 0.5));\n    float d1 = ph * p1 * k1;\n    c1 = fbmP(vec2(uv.x * 3.0 - d1, uv.y * 2.6 + 0.35), vec2(p1, 16.0));\n    float p2 = 6.0;\n    float k2 = max(1.0, floor((0.042 * 1.65 * uLoopPeriod) / p2 + 0.5));\n    float d2 = ph * p2 * k2;\n    c2 = fbmP(vec2(uv.x * 6.2 - d2 + 2.7, uv.y * 5.0 - 0.65), vec2(p2, 24.0));\n    float pr = 16.0;\n    float kr = max(1.0, floor((8.5 * uLoopPeriod) / pr + 0.5));\n    streak = vnoiseP(vec2(uv.x * 52.0 + uv.y * 12.0, uv.y * 14.0 + ph * pr * kr), vec2(64.0, pr));\n  } else {\n    float drift = uTime * (0.042 + 0.024 * uWindX);\n    c1 = fbm(vec2(uv.x * 3.0 - drift, uv.y * 2.6 + 0.35));\n    c2 = fbm(vec2(uv.x * 6.2 - drift * 1.65 + 2.7, uv.y * 5.0 - 0.65));\n    streak = vnoise(vec2(uv.x * 52.0 + uv.y * 12.0, uv.y * 14.0 + uTime * 8.5));\n  }\n  float cloud = smoothstep(0.24, 0.72, c1 * 0.64 + c2 * 0.36);\n\n  // Subtle veiled moonlit silver-blue rift peeking faintly behind the upper storm clouds.\n  vec2 moonPos = vec2(0.58, 0.74);\n  float moonDist = length((uv - moonPos) * vec2(0.85, 1.35));\n  float moonGlow = exp(-moonDist * moonDist * 13.0) * (1.0 - 0.68 * cloud);\n  sky += vec3(0.11, 0.15, 0.24) * moonGlow;\n\n  // Heavy bruised indigo cloud undersides vs cool silver-blue backlit rims.\n  vec3 cloudDark = vec3(0.004, 0.006, 0.013);\n  vec3 cloudSilver = vec3(0.068, 0.098, 0.160);\n  sky = mix(sky, mix(cloudDark, cloudSilver, smoothstep(0.45, 0.84, c2) * (0.35 + 0.65 * uv.y)), cloud * 0.92);\n\n  // Electric silver-blue lightning flash illuminates cloud rifts & undersides dramatically!\n  float rift = smoothstep(0.16, 0.76, 1.0 - cloud * 0.58) * (0.32 + 0.68 * smoothstep(0.10, 0.92, uv.y));\n  float sheet = 0.40 + 0.60 * smoothstep(0.30, 0.76, c2);\n  sky += vec3(0.50, 0.64, 0.88) * uLightning * rift * sheet;\n\n  // Fine distant rain-sheet mist shimmer inside the storm air.\n  sky += vec3(0.035, 0.055, 0.088) * uRain * smoothstep(0.76, 0.96, streak) * (0.35 + 1.35 * uLightning);\n\n  gl_FragColor = vec4(clamp(sky, 0.0, 0.84), 1.0);\n}"

GOTHIC_STUDY_SOURCES = freeze_data(Obj(PUGIN_GOTHIC="19th-century Gothic Revival architectural pattern books (lancet window, bookcase, and hearth proportions)",
    VAM_STUDY="Victoria and Albert Museum, 19th-century Gothic Revival furniture, fireplaces, and brass writing/lighting implements",
    MET_STUDY="The Metropolitan Museum of Art, 18th–19th century chambersticks, seals, and carved oak joinery records"))

GOTHIC_STUDY_CATALOG = freeze_data(Obj(gothic_casement_window=freeze_data(Obj(id="gothic_casement_window",
    label="Gothic Revival Pointed-Arch Casement Window", factory="createGothicCasementWindow", width=1.18, height=2.15,
    depth=0.24, eraStart=1760, eraEnd=1920)), gothic_bookcase=freeze_data(Obj(id="gothic_bookcase",
    label="Carved Gothic Revival Walnut Bookcase", factory="createGothicBookcase", width=1.24, depth=0.40, height=2.68,
    eraStart=1780, eraEnd=1920)), gothic_fireplace=freeze_data(Obj(id="gothic_fireplace",
    label="Carved Stone Gothic Arched Fireplace", factory="createGothicFireplace", width=1.32, depth=0.56, height=1.56,
    eraStart=1760, eraEnd=1920)), wax_seal_kit=freeze_data(Obj(id="wax_seal_kit",
    label="Brass Signet & Sealing Wax Letter Kit", factory="createWaxSealKit", width=0.24, depth=0.16, height=0.092,
    eraStart=1600, eraEnd=1940)), dripping_chamberstick=freeze_data(Obj(id="dripping_chamberstick",
    label="Tarnished Brass Dripping Chamberstick", factory="createDrippingChamberstick", width=0.19, depth=0.15,
    height=0.21, eraStart=1680, eraEnd=1920)), loose_floorboard=freeze_data(Obj(id="loose_floorboard",
    label="Hinged Loose Oak Floorboard Insert", factory="createLooseFloorboard", width=0.88, depth=0.48, height=0.036,
    eraStart=1600, eraEnd=None)), parlor_oil_lamp=freeze_data(Obj(id="parlor_oil_lamp",
    label="1840s Brass & Marble Parlor Solar Oil Lamp", factory="createParlorOilLamp", width=0.17, depth=0.17,
    height=0.58, eraStart=1784, eraEnd=1890)), gothic_candelabrum=freeze_data(Obj(id="gothic_candelabrum",
    label="Three-Branch Gothic Brass Candelabrum", factory="createGothicCandelabrum", width=0.26, depth=0.15,
    height=0.50, eraStart=1760, eraEnd=1920)), gothic_wall_sconce=freeze_data(Obj(id="gothic_wall_sconce",
    label="Hammered Brass Gothic Trefoil Wall Sconce", factory="createGothicWallSconce", width=0.12, depth=0.16,
    height=0.30, eraStart=1760, eraEnd=1920))))

GOTHIC_STUDY_VARIANTS = defineVariants([designRow(Obj(id="storage.gothic_bookcase", family="storage",
    label="Carved Gothic Revival Walnut Bookcase", eraStart=1780, eraEnd=1920, culture=["european", "american"],
    style="gothic_revival", size=[1.32, 0.46, 2.74], range=Obj(w=[0.9, 1.8], d=[0.32, 0.56], h=[2.0, 2.8]), kg=266,
    materials=["walnut", "leather"], factory="createGothicBookcase", body=Obj(fallback="walnut",
    mesh=Obj(plinthFoot=Obj(material="walnut", fill=0.95), cupboardBody=Obj(material="walnut", fill=0.42)),
    material=Obj(gothic_walnut=Obj(material="walnut", fill=0.28), gothic_walnut_dark=Obj(material="walnut", fill=0.28),
    folio_oxblood=Obj(material="paper", fill=0.36), folio_umber=Obj(material="paper", fill=0.36),
    folio_indigo=Obj(material="paper", fill=0.36), folio_vellum=Obj(material="paper", fill=0.36),
    folio_pages=Obj(material="paper", fill=0.28), folio_gilt=Obj(material="brass", fill=0.2))), src=["PUGIN_GOTHIC",
    "VAM_STUDY"])), designRow(Obj(id="wall.gothic_fireplace", family="wall",
    label="Carved Stone Gothic Arched Fireplace", eraStart=1760, eraEnd=1920, culture=["european", "american"],
    style="gothic_revival", size=[1.48, 0.66, 1.56], range=Obj(w=[1.0, 2.2], d=[0.42, 0.85], h=[1.25, 2.2]), kg=960,
    materials=["slateStone", "wroughtIron"], factory="createGothicFireplace", body=Obj(fallback="slateStone",
    material=Obj(hearth_stone=Obj(material="slateStone", fill=0.42), hearth_slate=Obj(material="slateStone", fill=0.52),
    hearth_soot=Obj(material="brick", fill=0.42), hearth_iron=Obj(material="wroughtIron", fill=0.85),
    hearth_char=Obj(material="oak", fill=0.55), hearth_ember=Obj(mode="skip"))), src=["PUGIN_GOTHIC", "VAM_STUDY"])),
    designRow(Obj(id="device.wax_seal_kit", family="device", label="Brass Signet & Sealing Wax Letter Kit",
    eraStart=1600, eraEnd=1940, culture=["european", "american"], style="victorian", size=[0.24, 0.16, 0.092],
    range=Obj(w=[0.16, 0.36], d=[0.10, 0.26], h=[0.06, 0.14]), kg=0.32, materials=["brass", "ebony", "beeswax",
    "parchment"], factory="createWaxSealKit", body=Obj(fallback="ebony", material=Obj(seal_ebony=Obj(material="brass",
    fill=1.0), seal_brass=Obj(material="brass", fill=1.0), seal_wax=Obj(material="beeswax", fill=1.0),
    seal_parchment=Obj(material="parchment", fill=1.0))), src=["VAM_STUDY", "MET_STUDY"])),
    designRow(Obj(id="lamp.dripping_chamberstick", family="lamp", form="table",
    label="Tarnished Brass Dripping Chamberstick", eraStart=1680, eraEnd=1920, culture=["european", "american"],
    style="georgian", size=[0.19, 0.15, 0.19], range=Obj(w=[0.12, 0.28], d=[0.10, 0.24], h=[0.12, 0.32]), kg=0.62,
    materials=["brass", "beeswax"], factory="createDrippingChamberstick", body=Obj(fallback="brass",
    material=Obj(chamber_brass=Obj(material="brass", fill=0.38), chamber_wax=Obj(material="beeswax", fill=1.0),
    chamber_wick=Obj(material="cotton", fill=1.0), flameBody=Obj(mode="skip"))), src=["VAM_STUDY", "MET_STUDY"])),
    designRow(Obj(id="decor.loose_floorboard", family="decor", label="Hinged Loose Oak Floorboard Insert",
    eraStart=1600, eraEnd=None, culture=["european", "american"], style="vernacular", size=[0.88, 0.48, 0.036],
    range=Obj(w=[0.55, 1.4], d=[0.30, 0.8], h=[0.02, 0.08]), kg=7.4, materials=["oak"], factory="createLooseFloorboard",
    body=Obj(fallback="oak", material=Obj(floor_oak=Obj(material="oak", fill=0.95), floor_oak_dark=Obj(material="oak",
    fill=0.95), floor_cavity=Obj(material="oak", fill=0.65), floor_iron=Obj(material="wroughtIron", fill=1.0),
    floor_glow=Obj(mode="skip"))), src=["MET_STUDY"])), designRow(Obj(id="lamp.parlor_oil_lamp", family="lamp",
    form="table", label="1840s Brass & Marble Parlor Solar Oil Lamp", eraStart=1784, eraEnd=1890, culture=["european",
    "american"], style="victorian", size=[0.17, 0.17, 0.58], range=Obj(w=[0.12, 0.24], d=[0.12, 0.24], h=[0.46, 0.72]),
    kg=3.05, materials=["marble", "brass", "sodaGlass"], factory="createParlorOilLamp", body=Obj(fallback="brass",
    material=Obj(oil_lamp_marble=Obj(material="marble", fill=1.0), oil_lamp_brass=Obj(material="brass", fill=0.14),
    oil_lamp_globe=Obj(material="sodaGlass", fill=0.12), oil_lamp_chimney=Obj(material="sodaGlass", fill=0.10),
    flameBody=Obj(mode="skip"))), src=["VAM_STUDY", "MET_STUDY"])), designRow(Obj(id="lamp.gothic_candelabrum_mantel",
    family="lamp", form="table", label="Three-Branch Gothic Mantel Candelabrum", eraStart=1760, eraEnd=1920,
    culture=["european", "american"], style="gothic_revival", size=[0.26, 0.15, 0.50], range=Obj(w=[0.18, 0.38],
    d=[0.10, 0.24], h=[0.36, 0.68]), kg=2.35, materials=["brass", "beeswax"], factory="createGothicCandelabrum",
    options=Obj(variant="mantel"), body=Obj(fallback="brass", material=Obj(candelabrum_brass=Obj(material="brass",
    fill=0.25), candelabrum_iron=Obj(material="wroughtIron", fill=0.60), chamber_wax=Obj(material="beeswax", fill=1.0),
    chamber_wick=Obj(material="cotton", fill=1.0), flameBody=Obj(mode="skip"))), src=["PUGIN_GOTHIC", "VAM_STUDY"])),
    designRow(Obj(id="lamp.gothic_candelabrum_floor", family="lamp", form="floor",
    label="Three-Branch Gothic Floor Candelabrum", eraStart=1760, eraEnd=1920, culture=["european", "american"],
    style="gothic_revival", size=[0.36, 0.30, 1.60], range=Obj(w=[0.24, 0.54], d=[0.20, 0.46], h=[1.30, 1.95]),
    kg=12.58, materials=["wroughtIron", "brass", "beeswax"], factory="createGothicCandelabrum",
    options=Obj(variant="floor"), body=Obj(fallback="wroughtIron", mesh=Obj(basePlinth=Obj(material="castIron",
    fill=0.42), tripodLeg0=Obj(material="wroughtIron", fill=0.85), tripodLeg1=Obj(material="wroughtIron", fill=0.85),
    tripodLeg2=Obj(material="wroughtIron", fill=0.85)), material=Obj(candelabrum_brass=Obj(material="brass", fill=0.25),
    candelabrum_iron=Obj(material="wroughtIron", fill=0.28), chamber_wax=Obj(material="beeswax", fill=1.0),
    chamber_wick=Obj(material="cotton", fill=1.0), flameBody=Obj(mode="skip"))), src=["PUGIN_GOTHIC", "VAM_STUDY"])),
    designRow(Obj(id="lamp.gothic_wall_sconce", family="lamp", form="wall",
    label="Hammered Brass Gothic Trefoil Wall Sconce", eraStart=1760, eraEnd=1920, culture=["european", "american"],
    style="gothic_revival", size=[0.12, 0.16, 0.30], range=Obj(w=[0.09, 0.20], d=[0.11, 0.24], h=[0.22, 0.42]), kg=1.29,
    mountY=2.1, materials=["brass", "wroughtIron", "beeswax"], factory="createGothicWallSconce",
    body=Obj(fallback="brass", material=Obj(sconce_brass=Obj(material="brass", fill=0.38),
    sconce_iron=Obj(material="wroughtIron", fill=0.72), chamber_wax=Obj(material="beeswax", fill=1.0),
    chamber_wick=Obj(material="cotton", fill=1.0), flameBody=Obj(mode="skip"))), src=["PUGIN_GOTHIC", "VAM_STUDY"]))],
    Obj(sources=GOTHIC_STUDY_SOURCES))

# ── 1. Gothic Revival Pointed-Arch Casement Window ───────────────────────────
def markVistaNoShadow(obj):
    obj.castShadow = False
    obj.receiveShadow = False
    obj.userData.nxNoShadow = True
    obj.userData.nxShadowSet = True
    obj.userData.nxNoCollide = True
    return obj

def buildShearedVistaTunnel(K, parent, mat, archPts, zFront, zBack, shearX, shearY, wallT, expand, name):
    """Watertight 2-manifold sheared exterior vista tunnel following oblique camera sightlines
    (`shiftX = shearX * depth`, `shiftY = shearY * depth`) so angled views never clip into black.
    """
    # Deduplicate closing vertex if present.
    pts = slice_of(archPts, 0, -1) if len(archPts) > 2 and math.hypot(archPts[0][0] - archPts[len(archPts) - 1][0],
        archPts[0][1] - archPts[len(archPts) - 1][1]) < 1e-5 else slice_of(archPts)
    M = len(pts)
    cx = 0
    cy = 0
    for i in range(M):
        cx += pts[i][0]
        cy += pts[i][1]
    cx = div(cx, M)
    cy = div(cy, M)

    depth = max(0.05, zFront - zBack)
    dx = shearX * depth
    dy = shearY * depth
    rings = [[], [], [], []]  # 0: innerFront, 1: innerBack, 2: outerBack, 3: outerFront
    for i in range(M):
        px = pts[i][0]
        py = pts[i][1]
        vx = px - cx
        vy = py - cy
        vl = got if truthy(got := math.hypot(vx, vy)) else 1
        nx = vx / vl
        ny = vy / vl
        rings[0].append([px, py, zFront])
        rings[1].append([px + dx + nx * expand, py + dy + ny * expand, zBack])
        rings[2].append([px + dx + nx * (expand + wallT), py + dy + ny * (expand + wallT), zBack])
        rings[3].append([px + nx * wallT, py + ny * wallT, zFront])
    positions = []
    uvs = []
    indices = []
    for r in range(4):
        for i in range(M):
            p = rings[r][i]
            positions.extend([p[0], p[1], p[2]])
            uvs.extend([div(i, M), div(r, 4)])
    for r in range(4):
        rNext = (r + 1) % 4
        for i in range(M):
            iNext = rem(i + 1, M)
            a = r * M + i
            b = r * M + iNext
            c = rNext * M + iNext
            d = rNext * M + i
            indices.extend([a, b, c, a, c, d])
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(positions, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)
    geo.computeVertexNormals()
    K.ensureOutward(geo)
    mesh = K.solid(K.mesh(parent, geo, mat))
    mesh.name = name
    return markVistaNoShadow(mesh)

def updateBranchSway(swayPivots, periodicT, lp, gustX, gustZ):
    wZ = TAU * max(1, iround(1.15 * lp / TAU)) / lp if lp > 0 else 1.15
    wX = TAU * max(1, iround(0.92 * lp / TAU)) / lp if lp > 0 else 0.92
    amp = 0.018 + 0.028 * math.hypot(gustX, gustZ)
    for i in range(len(swayPivots)):
        sp = swayPivots[i]
        sp.piv.rotation.z = amp * sin(periodicT * wZ + sp.phase) + gustX * 0.014
        sp.piv.rotation.x = amp * 0.55 * cos(periodicT * wX + sp.phase) + gustZ * 0.012

def updateRainStreaks(rainInstanced, rainSpecs, periodicT, lp, v, currentWindX, currentLightning, lightW, sillH,
        isShearedSpire, shearX, shearY):
    rainInstanced.visible = v > 0.01
    if not rainInstanced.visible:
        return
    slant = clamp(-0.16 - currentWindX * 0.04, -0.38, 0.38)
    cs = cos(slant)
    sn = sin(slant)
    arr = rainInstanced.instanceMatrix.array
    lenMul = 0.72 + 0.48 * v
    xLim = lightW * 0.44
    sxMul = shearX if isShearedSpire else 0
    syMul = shearY if isShearedSpire else 0
    rainInstanced.material.opacity = (0.08 + 0.14 * v) * (1 + 1.45 * currentLightning)
    rainInstanced.material.emissiveIntensity = 0.12 + 0.86 * currentLightning
    for i in range(len(rainSpecs)):
        rs = rainSpecs[i]
        span = max(0.16, rs.topLim - sillH - 0.08)
        # Constant downward fall rate (independent of varying `intensity` so rain NEVER reverses upward!),
        # snapped to exact integer vertical cycles when `loopPeriod > 0` for a 0.0 mm loop seam!
        rate = max(1, iround(rs.speed * lp)) / lp if lp > 0 else rs.speed
        fall = rem(rem(rs.phase + periodicT * rate, 1) + 1, 1)
        y = rs.topLim - fall * span
        x = rs.x + (rs.topLim - y) * slant * 0.35
        px = clamp(x, -xLim, xLim) + sxMul * rs.depth
        py = y + syMul * rs.depth
        sw = rs.widthScale
        sh = rs.lenScale * lenMul
        o = i * 16
        arr[o] = cs * sw
        arr[o + 1] = sn * sw
        arr[o + 2] = 0
        arr[o + 3] = 0
        arr[o + 4] = -sn * sh
        arr[o + 5] = cs * sh
        arr[o + 6] = 0
        arr[o + 7] = 0
        arr[o + 8] = 0
        arr[o + 9] = 0
        arr[o + 10] = sw
        arr[o + 11] = 0
        arr[o + 12] = px
        arr[o + 13] = py
        arr[o + 14] = rs.z
        arr[o + 15] = 1
    rainInstanced.instanceMatrix.needsUpdate = True

def buildExteriorBranches(K, parent, W, H, zPlane, name, opts=undefined):
    """Builds gnarled leafless exterior autumn branches clipped strictly behind the window opening."""
    offsetX, offsetY, noShadow = fields(opts, offsetX=0, offsetY=0, noShadow=True)
    barkMap = createWoodGrainTexture("#2D241F", "#140F0D", 611, [1.5, 3.0], 1.15)
    barkMat = K.mat("#FFFFFF", 0.90, 0.0, Obj(name="gothic_branch", map=barkMap))
    branchGroup = K.dynamic(parent, f"{text(name)}.branches", offsetX, offsetY, zPlane)

    limbSpecs = [Obj(pivot=[-W * 0.40, H * 0.30, -0.02], pts=[[0, 0, 0], [0.19, 0.14, 0.02], [0.39, 0.25, -0.01], [0.58,
        0.36, 0.01]], r0=0.022, r1=0.0045, twigs=[[[0.19, 0.14, 0.02], [0.29, 0.31, 0.01], [0.37, 0.45, 0.0]], [[0.39,
        0.25, -0.01], [0.52, 0.16, 0.01], [0.62, 0.12, -0.01]]]), Obj(pivot=[W * 0.39, H * 0.46, -0.05], pts=[[0, 0, 0],
        [-0.18, 0.11, 0.01], [-0.37, 0.18, -0.01], [-0.52, 0.10, 0.01]], r0=0.019, r1=0.0042, twigs=[[[-0.18, 0.11,
        0.01], [-0.27, 0.26, 0.0], [-0.32, 0.38, 0.01]]])]

    swayPivots = []
    for i in range(len(limbSpecs)):
        spec = limbSpecs[i]
        piv = K.dynamic(branchGroup, f"{text(name)}.limb{i}", spec.pivot[0], spec.pivot[1], spec.pivot[2])
        mainGeo = sweepGeometry(K, spec.pts, Obj(width=lambda u=undefined, *_, spec=spec: lerp(spec.r0 * 2, spec.r1 * 2,
            u), thick=lambda u, *_, spec=spec: lerp(spec.r0 * 1.9, spec.r1 * 1.9, u), side=[0, 1, 0], radial=8,
            tubular=16))
        m = K.solid(K.mesh(piv, mainGeo, barkMat))
        m.name = f"{text(name)}.limbMesh{i}"
        m.userData.nxNoBake = True
        m.userData.nxNoCollide = True
        if noShadow:
            markVistaNoShadow(m)

        for j in irange(js_length(spec.twigs)):
            tGeo = sweepGeometry(K, spec.twigs[j], Obj(width=lambda u=undefined, *_: lerp(0.011, 0.0036, u),
                thick=lambda u, *_: lerp(0.010, 0.0036, u), side=[0, 0, 1], radial=6, tubular=10))
            tm = K.solid(K.mesh(piv, tGeo, barkMat))
            tm.name = f"{text(name)}.twig{i}_{j}"
            tm.userData.nxNoBake = True
            tm.userData.nxNoCollide = True
            if noShadow:
                markVistaNoShadow(tm)
        swayPivots.append(Obj(piv=piv, phase=i * 1.9 + 0.4))
    return Obj(branchGroup=branchGroup, swayPivots=swayPivots)

def createGothicCasementWindow(K, parent, opts=undefined):
    """Creates a tall pointed-arch Gothic Revival casement window with deep weathered stone embrasure,
    wrought-iron casement latch & hinges, stone mullion & quatrefoil tracery, diamond-leaded glazing,
    wind-coupled heavy velvet draperies (`setWind(t, airAt)`), and a true 3D recessed stormy-night
    exterior vista with drifting storm clouds, silhouetted treeline & swaying autumn branches,
    animated 3D falling rain streaks (`setRain(t, intensity)`), and lightning flash (`setLightning(v)`).

    Foot of the sill lies at `y = 0`; room lies on `+Z`, exterior storm vista on `-Z`.
    """
    if opts is undefined:
        opts = Obj()
    W = default(opts.width, 1.18)
    H = default(opts.height, 2.15)
    wallDepth = default(opts.wallDepth, 0.28)
    includeDrapes = opts.drapes is not False
    includeBranches = opts.branches is not False
    includeSpandrels = opts.spandrels is not False
    isShearedSpire = opts.vista == "gothic_spire" or opts.vista == "ruined_abbey"
    includeVista = opts.vista is not False
    mullionW = (0.070 if W >= 1.0 else 0.048) if nil(opts.mullionWidth) else opts.mullionWidth
    backdropColor = default(opts.backdropColor, None)
    drapeGather = clamp(default(opts.drapeOpen, 0.42), 0.22, 0.95)
    name = uid("GothicWindow", opts.name)
    g = seat(K.anchor(parent, name), opts)

    stoneTex = createAshlarStoneTexture(opts.stoneColor or "#38363B", "#1B1A1D", 641, [1.8, 2.2])
    darkStoneTex = createAshlarStoneTexture("#2B292E", "#151417", 653, [1.6, 1.8])
    velvetMap = createVelvetNapTexture(opts.drapeColor or "#5E1E26", "#2B0C10", 677)
    brassTex = createTarnishedBrassTexture(701)

    stoneMat = K.mat("#FFFFFF", 1.0, 0.02, Obj(name="gothic_stone", map=stoneTex.map,
        roughnessMap=stoneTex.roughnessMap))
    darkStoneMat = K.mat("#FFFFFF", 1.0, 0.02, Obj(name="gothic_stone_dark", map=darkStoneTex.map,
        roughnessMap=darkStoneTex.roughnessMap))
    spandrelMat = K.mat(opts.spandrelColor, 0.88, 0.02,
        Obj(name="gothic_spandrel")) if opts.spandrelColor else darkStoneMat
    ironMat = K.mat("#1E1D1F", 0.48, 0.62, Obj(name="gothic_iron"))
    velvetMat = K.mat("#FFFFFF", 0.93, 0.0, Obj(name="gothic_velvet", map=velvetMap))
    brassMat = K.mat("#FFFFFF", 1.0, 0.74, Obj(name="gothic_brass", map=brassTex.map,
        roughnessMap=brassTex.roughnessMap))

    dHalf = wallDepth * 0.5
    frameT = 0.078
    sillH = 0.044
    lightW = W - frameT * 2
    lightH = H - sillH - frameT

    # 1. Deep splayed stone embrasure & pointed-arch surround.
    outerArch = openingPath(W, H, "pointed", Obj(y0=0, segs=28))
    embrasureProf = [[0, -dHalf], [0.09, -dHalf], [0.09, dHalf + 0.018], [0.016, dHalf + 0.018], [0, dHalf - 0.012],
        [-frameT, dHalf - 0.056], [-frameT, -dHalf + 0.028], [0, -dHalf]]
    moulding(K, g, stoneMat, outerArch, embrasureProf, Obj(closed=False, block=True)).name = f"{text(name)}.embrasure"

    # Carved masonry spandrel cheeks filling the upper corners strictly OUTSIDE the curved pointed arch
    # so rectangular wall openings never leak exterior sky around the arch shoulders.
    springY = H - W * math.sqrt(3) / 2
    if includeSpandrels:
        spOuterX = W * 0.5 + 0.088
        spTopY = H + 0.075
        arcSegs = 14
        leftPts = []
        rightPts = []
        for i in range(arcSegs + 1):
            lx = lerp(-W * 0.5, 0, div(i, arcSegs))
            leftPts.append([lx, openingTop(W, H, "pointed", lx, Obj(y0=0))])
            rx = lerp(W * 0.5, 0, div(i, arcSegs))
            rightPts.append([rx, openingTop(W, H, "pointed", rx, Obj(y0=0))])
        leftPts.extend([[0, spTopY], [-spOuterX, spTopY], [-spOuterX, springY]])
        rightPts.extend([[0, spTopY], [spOuterX, spTopY], [spOuterX, springY]])
        plate(K, g, spandrelMat, leftPts, -dHalf, dHalf - 0.006).name = f"{text(name)}.spandrelL"
        plate(K, g, spandrelMat, rightPts, -dHalf, dHalf - 0.006).name = f"{text(name)}.spandrelR"

    # Moulded stone sill stool projecting slightly into the room (+Z).
    sillW = W + 0.22
    sillD = wallDepth + 0.10
    K.roundedBox(g, darkStoneMat, 0, sillH * 0.5, 0.032, sillW, sillH, sillD, Obj(radius=0.005,
        segments=2)).name = f"{text(name)}.sillStool"

    # 2. Central carved stone mullion + unified continuous Gothic lancet & quatrefoil tracery slab + iron hardware.
    lightSpringY = sillH + lightH - lightW * math.sqrt(3) / 2
    mullionTop = min(H - 0.56, max(lightSpringY + 0.04, H * 0.56))
    K.boxOn(g, stoneMat, 0, sillH, 0.012, mullionW, mullionTop - sillH + 0.02, 0.072).name = f"{text(name)}.mullion"
    # Transom horizontal stone bar mid-height for crisp Gothic grid.
    transomY = sillH + (mullionTop - sillH) * 0.48
    K.box(g, stoneMat, 0, transomY, 0.012, lightW + 0.01, 0.040, 0.062).name = f"{text(name)}.transom"

    # Forged wrought-iron casement latch on central mullion & flanking strap hinges on stone jambs.
    latchY = sillH + (transomY - sillH) * 0.52
    K.box(g, ironMat, mullionW * 0.5, latchY, 0.052, 0.014, 0.068, 0.012).name = f"{text(name)}.latchPlate"
    K.cyl(g, ironMat, mullionW * 0.5 + 0.012, latchY - 0.014, 0.066, 0.0045, 0.052, 8).rotation.z = 0.25
    for sx in [-1, 1]:
        for hy in [sillH + 0.24, transomY - 0.14]:
            K.box(g, ironMat, sx * (lightW * 0.5 - 0.018), hy, 0.036, 0.048, 0.016,
                0.008).name = f"{text(name)}.hingeStrap"
            K.cyl(g, ironMat, sx * (lightW * 0.5 - 0.004), hy, 0.042, 0.005, 0.034, 8).name = f"{text(name)}.hingePin"

    # Unified continuous Gothic stone tracery tympanum slab (single watertight pierced plate!):
    # Traces both pointed lancet sub-arches cleanly underneath and punches one continuous 4-lobed cusped
    # quatrefoil aperture in the upper pointed apex (zero separate blobs or disconnected rings!).
    subHalfW = (lightW - mullionW) * 0.25
    subRise = min(0.28, (sillH + lightH - mullionTop) * 0.38)
    subApexY = mullionTop + subRise
    def subPtsLocal(cx):
        pts = []
        segs = 12
        xL = cx - subHalfW
        xR = cx + subHalfW
        # Left half of pointed sub-arch going up from (xL, mullionTop) to (cx, subApexY).
        for i in range(segs + 1):
            f = div(i, segs)
            px = lerp(xL, cx, f)
            py = mullionTop + subRise * power(math.sin(f * PI * 0.5), 0.78)
            pts.append([px, py])
        # Right half descending from (cx, subApexY) to (xR, mullionTop).
        for i in range(1, segs + 1):
            f = div(i, segs)
            px = lerp(cx, xR, f)
            py = mullionTop + subRise * power(math.cos(f * PI * 0.5), 0.78)
            pts.append([px, py])
        return pts
    cxL = -(subHalfW + mullionW * 0.5)
    cxR = subHalfW + mullionW * 0.5
    traceryOuter = []
    # Start at left outer jamb at mullionTop, trace left lancet sub-arch across to mullion, then right sub-arch.
    traceryOuter.append([-lightW * 0.5 - 0.014, mullionTop])
    for pt in subPtsLocal(cxL):
        traceryOuter.append(pt)
    for pt in subPtsLocal(cxR):
        traceryOuter.append(pt)
    traceryOuter.append([lightW * 0.5 + 0.014, mullionTop])
    # Sweep UP the right outer pointed arch and DOWN the left outer pointed arch back to start.
    crownSegs = 20
    for i in range(crownSegs + 1):
        rx = lerp(lightW * 0.5 + 0.014, 0, div(i, crownSegs))
        ry = openingTop(lightW + 0.028, lightH + 0.024, "pointed", rx, Obj(y0=sillH - 0.002))
        if ry > mullionTop + 0.004:
            traceryOuter.append([rx, ry])
    for i in range(1, crownSegs + 1):
        lx = lerp(0, -lightW * 0.5 - 0.014, div(i, crownSegs))
        ly = openingTop(lightW + 0.028, lightH + 0.024, "pointed", lx, Obj(y0=sillH - 0.002))
        if ly > mullionTop + 0.004:
            traceryOuter.append([lx, ly])

    # Sculpted 4-lobed Gothic cusped quatrefoil aperture punched cleanly through the unified tympanum slab.
    qR = min(lightW * 0.165, (sillH + lightH - subApexY) * 0.34)
    qY = subApexY + qR * 1.06
    traceryHoles = []
    if qR > 0.055 and qY + qR < sillH + lightH - 0.06:
        qSegs = 48
        qHole = []
        for i in range(qSegs):
            a = div(i, qSegs) * TAU
            lobe = abs(cos(2 * a))
            r = qR * (0.62 + 0.38 * power(lobe, 0.52))
            qHole.append([cos(a) * r, qY + sin(a) * r])
        traceryHoles.append(qHole)
    tracerySlab = plate(K, g, stoneMat, traceryOuter, -0.026, 0.028, Obj(holes=traceryHoles))
    tracerySlab.name = f"{text(name)}.tracerySlab"

    # 3. Translucent Wet-Glazed Pane (strictly clipped to pointed-arch light) & Diamond Leaded Quarries.
    glassOutline = openingPath(lightW + 0.012, lightH + 0.012, "pointed", Obj(y0=sillH - 0.002, segs=24))
    rainGlassRough = createRainGlassTexture(823)
    glassMat = K.m.fresnelGlass.clone()
    glassMat.name = "gothic_rain_glass"
    glassMat.color.set("#141C2B")
    glassMat.roughnessMap = rainGlassRough
    glassMat.envMapIntensity = 0.22
    glassPane = plate(K, g, glassMat, glassOutline, -0.003, 0.003)
    glassPane.name = f"{text(name)}.glass"
    glassPane.userData.nxNoOcclude = True
    glassPane.castShadow = False
    glassPane.userData.nxNoShadow = True
    glassPane.userData.nxShadowSet = True

    # 3b. True 3D Recessed Exterior Stormy Vista Box (masked strictly behind pointed-arch aperture!).
    vistaDepth = (1.5 if isShearedSpire else 0.44) if nil(opts.vistaDepth) else opts.vistaDepth
    vistaBackZ = -dHalf - vistaDepth
    shearX = default(opts.vistaShearX, -0.78) if isShearedSpire else 0
    shearY = default(opts.vistaShearY, -0.62) if isShearedSpire else 0
    stormSkyMat = None
    rainInstanced = None
    rainSpecs = None
    treelineMat = None
    manorWingMat = None

    if includeVista:
        # Closed dark exterior tunnel hood around the recessed vista (sheared along camera sightline when gothic_spire/ruined_abbey).
        tunnelMat = K.mat("#06080D", 0.96, 0.0, Obj(name="gothic_vista_tunnel"))
        tunnelArch = openingPath(lightW + 0.024, lightH + 0.024, "pointed", Obj(y0=sillH - 0.006, segs=24))
        if isShearedSpire:
            buildShearedVistaTunnel(K, g, tunnelMat, tunnelArch, -dHalf + 0.02, vistaBackZ - 0.04, shearX, shearY,
                0.044, 0.08, f"{text(name)}.vistaTunnel")
        else:
            tunnel = moulding(K, g, tunnelMat, tunnelArch, barProfile(0, 0.044, vistaBackZ - 0.016, -dHalf + 0.02),
                Obj(closed=True))
            tunnel.name = f"{text(name)}.vistaTunnel"
            markVistaNoShadow(tunnel)

        # Layer 3 (Deepest): Dark brooding storm sky & drifting thunderclouds on a watertight pointed-arch plate!
        stormSkyMat = T.ShaderMaterial(Obj(name="gothic_storm_sky", uniforms=Obj(uTime=Obj(value=0),
            uWindX=Obj(value=0), uLightning=Obj(value=0), uRain=Obj(value=0.65), uLoopPeriod=Obj(value=0)),
            vertexShader=STORM_SKY_VERTEX, fragmentShader=STORM_SKY_FRAGMENT))
        skyScaleW = lightW * 1.18 if isShearedSpire else lightW + 0.012
        skyScaleH = lightH * 1.14 if isShearedSpire else lightH + 0.012
        skyOutline = openingPath(skyScaleW, skyScaleH, "pointed", Obj(y0=sillH - lightH * 0.05,
            segs=24)) if isShearedSpire else glassOutline
        skyPlate = plate(K, g, stormSkyMat, skyOutline, vistaBackZ - 0.012, vistaBackZ)
        if isShearedSpire:
            skyPlate.position.set(shearX * vistaDepth, shearY * vistaDepth, 0)
        # Normalize planar UVs across [0..1] x [0..1] inside the pointed arch for clean cloud/moon projection.
        spPos = skyPlate.geometry.attributes.position
        spUv = skyPlate.geometry.attributes.uv
        for i in irange(spPos.count):
            spUv.setXY(i, div(spPos.getX(i) + skyScaleW * 0.5, skyScaleW), div(spPos.getY(i) - sillH, skyScaleH))
        spUv.needsUpdate = True
        skyPlate.name = f"{text(name)}.stormSky"
        markVistaNoShadow(skyPlate)
        skyPlate.userData.nxNoBake = True

        # Layer 2 / 3b silhouettes: sheared Gothic battlemented manor wing (0.8 m) + distant Gothic spire (1.38 m)
        # when `vista: 'gothic_spire' | 'ruined_abbey'`, or standard treeline silhouette otherwise.
        treelineMat = K.mat("#0B0F18", 0.96, 0.0, Obj(name="gothic_treeline", emissive="#1D2940",
            emissiveIntensity=0.02, unique=True))

        if isShearedSpire:
            # Mid-ground layer (depth 0.8 m): Distant Gothic battlemented manor wing silhouette.
            wingDepth = 0.80
            wingZ = -dHalf - wingDepth
            manorWingMat = K.mat("#0E121C", 0.94, 0.0, Obj(name="gothic_vista_manor_wing", emissive="#22314C",
                emissiveIntensity=0.015, unique=True))
            wingW = lightW * 1.12
            wingBaseY = sillH - 0.04
            wingProfile = [[-0.52, 0.0], [-0.52, 0.34], [-0.46, 0.34], [-0.46, 0.39], [-0.41, 0.39], [-0.41, 0.34],
                [-0.36, 0.34], [-0.36, 0.39], [-0.31, 0.39], [-0.31, 0.34], [-0.26, 0.34], 
# Stepped Gothic gable wing
[-0.22, 0.34], [-0.14, 0.52], [-0.06, 0.34], [0.02, 0.30], [0.08, 0.30], [0.08, 0.35], [0.14, 0.35], [0.14,
    0.30], [0.20, 0.30], [0.20, 0.35], [0.26, 0.35], [0.26, 0.30], [0.34, 0.24], [0.52, 0.22], [0.52, 0.0]]
            wingPts = [[fx * wingW, wingBaseY + fy * lightH] for fx, fy in wingProfile]
            wingMesh = plate(K, g, manorWingMat, wingPts, wingZ - 0.02, wingZ)
            wingMesh.position.set(shearX * wingDepth, shearY * wingDepth, 0)
            wingMesh.name = f"{text(name)}.vistaManorWing"
            markVistaNoShadow(wingMesh)

            # Far layer (depth 1.38 m): Tall distant Gothic spire & dark storm-swept ridge silhouette.
            spireDepth = max(1.1, vistaDepth - 0.12)
            spireZ = -dHalf - spireDepth
            spireW = lightW * 1.16
            spireProfile = [[-0.54, 0.0], [-0.54, 0.24], [-0.44, 0.34], [-0.36, 0.26], [-0.28, 0.38], [-0.20, 0.28],
                [-0.10, 0.32], [0.00, 0.30], [0.06, 0.34], [0.09, 0.44], [0.115, 0.44], 
# Slender Gothic cathedral spire reaching toward the veiled storm moon
[0.14, 0.78], [0.165, 0.44], [0.19, 0.44], [0.22, 0.34], [0.30, 0.38], [0.38, 0.28], [0.46, 0.35], [0.54, 0.26], [0.54,
    0.0]]
            spirePts = [[fx * spireW, wingBaseY + fy * lightH] for fx, fy in spireProfile]
            spireMesh = plate(K, g, treelineMat, spirePts, spireZ - 0.02, spireZ)
            spireMesh.position.set(shearX * spireDepth, shearY * spireDepth, 0)
            spireMesh.name = f"{text(name)}.vistaSpire"
            markVistaNoShadow(spireMesh)
        else:
            ridgePts = [[-lightW * 0.5, sillH - 0.002]]
            ridgeProfile = [[-0.50, 0.24], [-0.43, 0.30], [-0.39, 0.23], [-0.33, 0.34], [-0.28, 0.22], 
# Distant Gothic manor gable + narrow turret spire peeking above the misty pine ridge
[-0.22, 0.26], [-0.22, 0.36], [-0.15, 0.48], [-0.08, 0.36], [-0.04, 0.36], [-0.02, 0.56], [0.00, 0.36], [0.06, 0.24], 
# Jagged storm-swept pine trees along right ridge
[0.14, 0.32], [0.19, 0.22], [0.26, 0.36], [0.32, 0.24], [0.38, 0.33], [0.44, 0.25], [0.50, 0.29]]
            for i in range(len(ridgeProfile)):
                rx = ridgeProfile[i][0] * lightW
                maxArchY = openingTop(lightW, lightH, "pointed", rx, Obj(y0=sillH)) - 0.14
                ry = min(maxArchY, sillH + lightH * ridgeProfile[i][1])
                ridgePts.append([rx, ry])
            ridgePts.append([lightW * 0.5, sillH - 0.002])
            ridgeMesh = plate(K, g, treelineMat, ridgePts, vistaBackZ + 0.09, vistaBackZ + 0.11)
            ridgeMesh.name = f"{text(name)}.distantTreeline"
            markVistaNoShadow(ridgeMesh)

        # Fine wind-driven slanted 3D falling rain filaments strictly behind the glass & lead cames!
        RAIN_COUNT = 38
        rainGeo = T.BoxGeometry(0.0018, 0.14, 0.0018)
        K.ensureOutward(rainGeo)
        rainMat = K.mat("#B8D0EC", 0.18, 0.0, Obj(name="gothic_rain_streak", emissive="#8AA9D6", emissiveIntensity=0.22,
            transparent=True, opacity=0.30, depthWrite=False, unique=True))
        rainInstanced = T.InstancedMesh(rainGeo, rainMat, RAIN_COUNT)
        rainInstanced.name = f"{text(name)}.rainStreaks"
        markVistaNoShadow(rainInstanced)
        rainInstanced.userData.nxNoBake = True
        rainInstanced.userData.nxDynamic = True
        g.add(rainInstanced)

        def fn(_, i):
            x = lerp(-lightW * 0.44, lightW * 0.44, hash01("rainX", i))
            topLim = openingTop(lightW, lightH, "pointed", x, Obj(y0=sillH)) - 0.12
            depthMax = 0.55 if isShearedSpire else max(0.10, vistaDepth - 0.16)
            depth = lerp(0.06, depthMax, hash01("rainZ", i))
            return Obj(x=x, depth=depth, topLim=max(sillH + 0.22, topLim), z=-dHalf - depth, phase=hash01("rainP", i),
                speed=lerp(2.0, 3.8, hash01("rainS", i)), lenScale=lerp(0.55, 1.48, hash01("rainL", i)),
                widthScale=lerp(0.65, 1.25, hash01("rainW", i)))
        rainSpecs = [fn(undefined, i) for i in range(RAIN_COUNT)]
    elif backdropColor:
        # Lightweight flat twilight backdrop strictly clipped to the pointed arch when `vista: false`.
        skyMat = K.mat(backdropColor, 0.92, 0.0, Obj(name="gothic_sky_backdrop", emissive=backdropColor,
            emissiveIntensity=default(opts.backdropEmissive, 0.65)))
        skyBacking = plate(K, g, skyMat, glassOutline, -dHalf + 0.008, -dHalf + 0.014)
        skyBacking.name = f"{text(name)}.skyBackdrop"
        markVistaNoShadow(skyBacking)

    # Diamond leaded cames clipped inside each lancet half below the sub-arch crown.
    cames = []
    def halfRect(sx):
        return [-lightW * 0.5 + 0.006 if sx < 0 else mullionW * 0.5, -mullionW * 0.5 if sx < 0 else lightW * 0.5
            - 0.006, sillH + 0.004, subApexY - 0.01]
    def subArchCeilingAt(x, cx):
        u = clamp(div(abs(x - cx), subHalfW), 0, 1)
        return mullionTop + subRise * power(math.cos(u * PI * 0.5), 0.78) - 0.006
    for sx in [-1, 1]:
        rect = halfRect(sx)
        cxBay = cxL if sx < 0 else cxR
        x0, x1, y0, y1 = take(rect, 4)
        px = (x1 - x0) / 4
        py = px * 1.45
        span = math.ceil(div(x1 - x0, px) + div(y1 - y0, py)) + 1
        for i in range(-span, span + 1):
            for dirSign in [1, -1]:
                seg = clipLine([x0 + (i + 0.5) * px, y0], [px * dirSign, py], rect)
                if not truthy(seg):
                    continue
                # Trim segment cleanly against the pointed lancet sub-arch soffit so cames never poke over stone.
                p0 = seg[0]
                p1 = seg[1]
                if p0[1] > p1[1]:
                    p0, p1 = p1, p0
                ceil0 = subArchCeilingAt(p0[0], cxBay)
                if p0[1] >= ceil0:
                    continue
                ceil1 = subArchCeilingAt(p1[0], cxBay)
                if p1[1] > ceil1:
                    # Binary search intersection along segment with pointed sub-arch ceiling.
                    lo = 0
                    hi = 1
                    for it in range(10):
                        mid = (lo + hi) * 0.5
                        mx = lerp(p0[0], p1[0], mid)
                        my = lerp(p0[1], p1[1], mid)
                        if my <= subArchCeilingAt(mx, cxBay):
                            lo = mid
                        else:
                            hi = mid
                    p1 = [lerp(p0[0], p1[0], lo), lerp(p0[1], p1[1], lo)]
                if math.hypot(p1[0] - p0[0], p1[1] - p0[1]) > 0.014:
                    cames.append(bar(K, g, ironMat, p0, p1, 0.0055, 0.0085, 0))
    # Slender cruciform diamond lead cames inside the upper quatrefoil aperture.
    if qR > 0.055 and qY + qR < sillH + lightH - 0.06:
        qSpan = qR * 0.94
        cames.append(bar(K, g, ironMat, [-qSpan, qY], [qSpan, qY], 0.0048, 0.008, 0))
        cames.append(bar(K, g, ironMat, [0, qY - qSpan], [0, qY + qSpan], 0.0048, 0.008, 0))
    if len(cames):
        fuse(K, g, cames, f"{text(name)}.leadCames")

    # 4. Heavy Floor-Length Velvet Draperies & Wrought-Iron Rod Cleanly ABOVE Pointed-Arch Apex.
    leftDrape = None
    rightDrape = None
    rodY = H + 0.165
    rodZ = dHalf + 0.058
    rodSpan = W + 0.56
    rodAnchor = K.anchor(g, f"{text(name)}.curtainRod", 0, rodY, rodZ)

    if includeDrapes:
        rodMesh = K.cyl(g, ironMat, 0, rodY, rodZ, 0.012, rodSpan, 14)
        rodMesh.rotation.z = PI / 2
        rodMesh.name = f"{text(name)}.rod"
        for sx in [-1, 1]:
            # Wall brackets & Gothic spear-point rod finials.
            K.box(g, ironMat, sx * (W * 0.5 + 0.16), rodY, rodZ - 0.032, 0.022, 0.036,
                0.064).name = f"{text(name)}.rodBracket{"L" if sx < 0 else "R"}"
            finial = K.cyl(g, ironMat, sx * (rodSpan * 0.5 + 0.032), rodY, rodZ, 0.022, 0.072, 10, 0.002)
            finial.rotation.z = -sx * (PI / 2)
            finial.name = f"{text(name)}.rodFinial{"L" if sx < 0 else "R"}"

        panelMaxW = W * 0.62
        gatheredW = panelMaxW * drapeGather
        # Floor-length heavy crimson drapes hanging all the way down to y = 0.01 m above the room floor!
        sillAboveFloor = max(0, default(opts.y, 0)) if nil(opts.sillHeight) else opts.sillHeight
        dropLen = rodY - 0.018 + sillAboveFloor - 0.01 if nil(opts.drapeDrop) else opts.drapeDrop
        leftAnchor = K.anchor(g, f"{text(name)}.drapeL", -W * 0.5 - 0.18, rodY - 0.018, rodZ)
        rightAnchor = K.anchor(g, f"{text(name)}.drapeR", W * 0.5 + 0.18, rodY - 0.018, rodZ)

        leftDrape = createDrape(K, leftAnchor, velvetMat, Obj(w=panelMaxW, drop=dropLen, s=1, folds=6, fullness=2.0,
            areal=0.42, thickness=0.004, back=0.04, seed=default(opts.seed, 7) + 1))
        rightDrape = createDrape(K, rightAnchor, velvetMat, Obj(w=panelMaxW, drop=dropLen, s=-1, folds=6, fullness=2.0,
            areal=0.42, thickness=0.004, back=0.04, seed=default(opts.seed, 7) + 2))
        leftDrape.shape(gatheredW)
        rightDrape.shape(gatheredW)
        leftDrape.mesh.name = f"{text(name)}.velvetDrapeL"
        rightDrape.mesh.name = f"{text(name)}.velvetDrapeR"
        leftDrape.mesh.userData.nxDynamicVertices = True
        rightDrape.mesh.userData.nxDynamicVertices = True

        # Brass curtain rings along each heading.
        for drape, anchorNode, tag in [[leftDrape, leftAnchor, "L"], [rightDrape, rightAnchor, "R"]]:
            for i in irange(0, drape.folds, last=True):
                rx = drape.ring(i)
                rMesh = K.ring(anchorNode, brassMat, rx, 0.018, 0, 0.018, 0.0035, 12, 6)
                rMesh.rotation.y = PI / 2
                rMesh.rotation.x = 0
                rMesh.name = f"{text(name)}.ring{text(tag)}{i}"

    # 5. Optional Exterior Swaying Bare Autumn Branches (recessed cleanly inside the 3D storm vista).
    branchDepth = 0.30 if isShearedSpire else 0.17 if includeVista else -0.052 if backdropColor else 0.16
    branchZ = -dHalf - branchDepth
    exterior = buildExteriorBranches(K, g, lightW * 0.92, lightH * 0.92, branchZ, name,
        Obj(offsetX=shearX * branchDepth if isShearedSpire else 0, offsetY=shearY * branchDepth if isShearedSpire
        else 0, noShadow=True)) if includeBranches else None

    loopPeriod = opts.loopPeriod if opts.loopPeriod > 0 else 0

    # 6. Frame-Pure Zero-Allocation Storm Controllers (`setWind`, `setRain`, `setLightning`, `setTime`).
    windSampleScratch = [0, 0, 0]
    cachedWindSrc = None
    cachedAirFn = None
    cachedDrapeAirSrc = None
    cachedDrapeAirWrap = None
    currentWindX = 0.6
    currentLightning = 0

    def setWind(t, airAt=undefined, windOpts=undefined, *_):
        nonlocal currentWindX, cachedDrapeAirSrc, cachedDrapeAirWrap, cachedAirFn, cachedWindSrc
        if airAt is undefined:
            airAt = None
        if windOpts is undefined:
            windOpts = None
        safeT = t if is_finite(t) else 0
        lpOpt = windOpts.loopPeriod if windOpts and windOpts.loopPeriod > 0 else 0
        lp = lpOpt if lpOpt > 0 else loopPeriod
        wrapT = rem(rem(safeT, lp) + lp, lp) if lp > 0 else safeT
        periodicT = 0 if lp > 0 and wrapT >= lp else wrapT
        drapeScale = max(1, iround(1.1 * lp)) / (1.1 * lp) if lp > 0 else 1
        drapeT = periodicT * drapeScale
        drapeAir = airAt
        if lp > 0 and airAt and drapeScale != 1:
            if airAt != cachedDrapeAirSrc:
                baseFn = airVelocity(airAt)
                cachedDrapeAirSrc = airAt
                cachedDrapeAirWrap = (lambda x=undefined, y=undefined, z=undefined, dt=undefined, out=undefined,
                    *_: baseFn(x, y, z, div(dt, drapeScale), out)) if baseFn else None
            drapeAir = cachedDrapeAirWrap
        if leftDrape:
            leftDrape.air(drapeT, drapeAir)
        if rightDrape:
            rightDrape.air(drapeT, drapeAir)
        if airAt != cachedWindSrc:
            cachedAirFn = airVelocity(airAt)
            cachedWindSrc = airAt
        gustX = 0
        gustZ = 0
        if cachedAirFn:
            cachedAirFn(g.position.x, g.position.y + H * 0.5, g.position.z - dHalf - 0.24, periodicT, windSampleScratch)
            gustX = clamp(windSampleScratch[0], -6, 6)
            gustZ = clamp(windSampleScratch[2], -6, 6)
        currentWindX = gustX
        if stormSkyMat:
            stormSkyMat.uniforms.uLoopPeriod.value = lp
            stormSkyMat.uniforms.uTime.value = periodicT
            stormSkyMat.uniforms.uWindX.value = gustX
        if exterior:
            updateBranchSway(exterior.swayPivots, periodicT, lp, gustX, gustZ)

    def setRain(t, intensity=undefined, rainOpts=undefined, *_):
        if intensity is undefined:
            intensity = 0.7
        if rainOpts is undefined:
            rainOpts = None
        safeT = t if is_finite(t) else 0
        lpOpt = rainOpts.loopPeriod if rainOpts and rainOpts.loopPeriod > 0 else 0
        lp = lpOpt if lpOpt > 0 else loopPeriod
        wrapT = rem(rem(safeT, lp) + lp, lp) if lp > 0 else safeT
        periodicT = 0 if lp > 0 and wrapT >= lp else wrapT
        v = clamp(intensity if is_finite(intensity) else 0, 0, 1)
        if stormSkyMat:
            stormSkyMat.uniforms.uLoopPeriod.value = lp
            stormSkyMat.uniforms.uTime.value = periodicT
            stormSkyMat.uniforms.uRain.value = v
        # Subtle wet raindrop glaze shift on the antique leaded panes (low opacity keeps dark night exterior genuinely dark!).
        glassMat.opacity = 0.055 + 0.035 * v
        glassMat.roughness = 0.62 - 0.20 * v

        if rainInstanced and rainSpecs:
            updateRainStreaks(rainInstanced, rainSpecs, periodicT, lp, v, currentWindX, currentLightning, lightW, sillH,
                isShearedSpire, shearX, shearY)

    def setLightning(intensity=undefined, *_):
        nonlocal currentLightning
        if intensity is undefined:
            intensity = 0
        v = clamp(intensity if is_finite(intensity) else 0, 0, 1)
        currentLightning = v
        if stormSkyMat:
            stormSkyMat.uniforms.uLightning.value = v
        if treelineMat:
            treelineMat.emissiveIntensity = 0.02 + 0.18 * v
        if manorWingMat:
            manorWingMat.emissiveIntensity = 0.015 + 0.14 * v
        if rainInstanced:
            rainInstanced.material.emissiveIntensity = 0.20 + 0.78 * v

    def setTime(t, state=undefined, *_):
        if state is undefined:
            state = None
        setWind(t, default(get(state, "wind"), None), state)
        setLightning(default(get(state, "lightning"), 0))
        setRain(t, default(get(state, "rain"), 0.65), state)

    # Initialize deterministic rain & lightning state at t = 0.
    setLightning(default(opts.lightning, 0))
    setRain(0, default(opts.rain, 0.65))

    # 7. Surface & Anchor Contracts (stone sill ledge ready for props or perched birds).
    sillTopY = sillH
    sillZ = 0.032
    tagSurface(g, Obj(id=f"{text(name)}.sill", type="ledge", topY=sillTopY, rect=Obj(minX=-W * 0.48, maxX=W * 0.48,
        minZ=-dHalf * 0.2, maxZ=dHalf + 0.07), edges=Obj(minZ="bounded", maxZ="free", minX="bounded", maxX="bounded")))

    tagAnchors(g, Obj(rest=Obj(name="sillLedge", at=[0, sillTopY, sillZ], y=[0, 1, 0], z=[0, 0, 1], kind="hand",
        width=W * 0.84, depth=0.09)))

    sillAnchor = K.anchor(g, f"{text(name)}.sillCenter", 0, sillTopY, sillZ)
    centerAnchor = K.anchor(g, f"{text(name)}.center", 0, H * 0.5, 0)

    return expose(g, Obj(setWind=setWind, setRain=setRain, setLightning=setLightning, setTime=setTime),
        Obj(sill=sillAnchor, center=centerAnchor, curtainRod=rodAnchor), Obj(width=W, height=H, wallDepth=wallDepth,
        mullionWidth=mullionW, sillTopY=sillTopY, hasDrapes=includeDrapes, hasBranches=includeBranches,
        hasVista=includeVista, vistaStyle="gothic_spire" if isShearedSpire else "standard" if includeVista else "none"))

# ── 2. Carved Gothic Revival Bookcase with Batched Leather Folios ────────────
def createGothicBookcase(K, parent, opts=undefined):
    """Creates a tall carved dark walnut Gothic Revival bookcase with pointed-arch crown mouldings,
    lower panelled cupboard base, 5–6 shelves packed with varied leather-bound antique folios &
    gilt spine bands (batched per material), and named shelf surface anchors.
    """
    if opts is undefined:
        opts = Obj()
    W = default(opts.width, 1.24)
    D = default(opts.depth, 0.40)
    H = default(opts.height, 2.68)
    shelfCount = clamp(iround(default(opts.shelves, 5)), 4, 6)
    seed = default(opts.seed, 42)
    includeBooks = opts.includeBooks is not False
    name = uid("GothicBookcase", opts.name)
    g = seat(K.anchor(parent, name), opts)

    walnutMap = createWoodGrainTexture(opts.color if truthy(opts.color) else "#3D2A1E", "#1B110B", 613, [1.5, 2.2],
        1.12)
    darkWalnutMap = createWoodGrainTexture("#291B13", "#120B08", 619, [1.4, 2.0], 1.05)
    brassTex = createTarnishedBrassTexture(709)

    walnutMat = K.mat("#FFFFFF", 0.48, 0.03, Obj(name="gothic_walnut", map=walnutMap))
    darkWalnutMat = K.mat("#FFFFFF", 0.54, 0.03, Obj(name="gothic_walnut_dark", map=darkWalnutMap))
    brassMat = K.mat("#FFFFFF", 1.0, 0.76, Obj(name="folio_gilt", map=brassTex.map, roughnessMap=brassTex.roughnessMap))

    baseH = 0.52
    crownZoneH = 0.24
    sideT = 0.036
    backT = 0.020
    shelfT = 0.026
    innerW = W - sideT * 2
    innerD = D - backT - 0.022
    topShelfCeiling = H - crownZoneH

    # 1. Lower Cupboard Plinth Base (0 .. baseH) with Recessed Linenfold Doors & Brass Ring Pulls.
    K.roundedBox(g, darkWalnutMat, 0, 0.038, 0, W + 0.024, 0.076, D + 0.02, Obj(radius=0.004,
        segments=2)).name = f"{text(name)}.plinthFoot"
    K.boxOn(g, walnutMat, 0, 0.076, 0, W, baseH - 0.11, D).name = f"{text(name)}.cupboardBody"
    K.roundedBox(g, darkWalnutMat, 0, baseH - 0.018, 0.008, W + 0.032, 0.036, D + 0.028, Obj(radius=0.004,
        segments=2)).name = f"{text(name)}.waistLedge"

    doorW = (W - 0.10) * 0.5
    doorH = baseH - 0.14
    handleAnchors = []
    for sx in [-1, 1]:
        dx = sx * (doorW * 0.5 + 0.012)
        K.roundedBox(g, darkWalnutMat, dx, 0.095 + doorH * 0.5, D * 0.5 + 0.006, doorW - 0.014, doorH, 0.016,
            Obj(radius=0.003, segments=2)).name = f"{text(name)}.cupboardDoor{"L" if sx < 0 else "R"}"
        # Pointed-arch recessed relief on each cupboard door (rise bounded cleanly inside door panel).
        dArch = [[px + dx, py] for px, py, *_ in openingPath(doorW * 0.62, doorH * 0.72, "pointed", Obj(y0=0.14,
            rise=doorH * 0.32, segs=12))]
        moulding(K, g, walnutMat, dArch, barProfile(-0.006, 0.006, D * 0.5 + 0.012, D * 0.5 + 0.022),
            Obj(closed=False)).name = f"{text(name)}.doorArch{"L" if sx < 0 else "R"}"

        pullX = sx * 0.056
        pullY = 0.095 + doorH * 0.56
        pullZ = D * 0.5 + 0.022
        rPull = K.ring(g, brassMat, pullX, pullY, pullZ, 0.016, 0.0035, 14, 6)
        rPull.rotation.x = 0
        rPull.name = f"{text(name)}.doorPull{"L" if sx < 0 else "R"}"
        handleAnchors.append(Obj(name="leftCupboardPull" if sx < 0 else "rightCupboardPull", at=[pullX, pullY, pullZ],
            y=[0, 1, 0], z=[0, 0, 1], kind="ring", motion="pull", arm=0, min=0, max=0.02, radius=0.016, length=0.032,
            handPose="writing_pinch"))

    # 2. Upper Carcass: Back Panel, Stepped Gothic Buttress Side Pilasters & Cornice Crown.
    upperH = topShelfCeiling - baseH
    K.boxOn(g, darkWalnutMat, 0, baseH, -D * 0.5 + backT * 0.5, W - 0.02, upperH + crownZoneH * 0.65,
        backT).name = f"{text(name)}.backPanel"
    for sx in [-1, 1]:
        px = sx * (W * 0.5 - sideT * 0.5)
        K.boxOn(g, walnutMat, px, baseH, 0, sideT, upperH + crownZoneH * 0.65,
            D).name = f"{text(name)}.side{"L" if sx < 0 else "R"}"
        # Moulded front buttress strip with stepped Gothic cap.
        K.roundedBox(g, darkWalnutMat, sx * (W * 0.5 - 0.016), baseH + upperH * 0.5, D * 0.5 + 0.008, 0.044,
            upperH + 0.04, 0.024, Obj(radius=0.003, segments=2)).name = f"{text(name)}.pilaster{"L" if sx < 0 else "R"}"

    # Carved Gothic pointed-arch valence frieze below the cornice.
    archCount = 3
    bayW = innerW / archCount
    for i in range(archCount):
        bx = -innerW * 0.5 + (i + 0.5) * bayW
        pts = [[px + bx, py] for px, py, *_ in openingPath(bayW * 0.92, 0.14, "pointed", Obj(y0=topShelfCeiling - 0.05,
            segs=14))]
        moulding(K, g, darkWalnutMat, pts, barProfile(-0.014, 0.014, D * 0.5 - 0.024, D * 0.5 + 0.014),
            Obj(closed=False)).name = f"{text(name)}.crownArch{i}"

    # Stepped Gothic Cornice & Corner Pinnacles.
    K.boxOn(g, walnutMat, 0, topShelfCeiling + 0.06, 0, W + 0.02, 0.09, D + 0.02).name = f"{text(name)}.frieze"
    K.roundedBox(g, darkWalnutMat, 0, H - 0.045, 0.012, W + 0.08, 0.052, D + 0.064, Obj(radius=0.005,
        segments=2)).name = f"{text(name)}.cornice"
    pinnacleGeo = turnedGeometry(K, [[0, 0], [0.024, 0, None, 1], [0.020, 0.024], [0.012, 0.062], [0.005, 0.092], [0,
        0.105]], 10)
    for sx in [-1, 1]:
        K.solid(K.mesh(g, pinnacleGeo, darkWalnutMat, sx * (W * 0.5 + 0.014), H - 0.022,
            D * 0.5 + 0.014)).name = f"{text(name)}.pinnacle{"L" if sx < 0 else "R"}"

    # 3. Graduated Shelves & Deterministically Seeded Batched Antique Folios.
    shelfAnchors = []
    shelfSurfaceIds = []
    shelfUsableSpan = topShelfCeiling - 0.04 - baseH
    bookMats = [K.mat("#FFFFFF", 0.78, 0.02, Obj(name="folio_oxblood", map=createLeatherBindingTexture("#582622",
        733))), K.mat("#FFFFFF", 0.80, 0.02, Obj(name="folio_umber", map=createLeatherBindingTexture("#412E22", 739))),
        K.mat("#FFFFFF", 0.80, 0.02, Obj(name="folio_indigo", map=createLeatherBindingTexture("#28303E", 743))),
        K.mat("#FFFFFF", 0.76, 0.0, Obj(name="folio_vellum", map=createLeatherBindingTexture("#A09278", 751)))]
    pagesMat = K.mat("#C6BA9F", 0.86, 0.0, Obj(name="folio_pages"))
    coverBuckets = [[] for _ in bookMats]
    pageMeshes = []
    giltMeshes = []

    for sIdx in irange(shelfCount):
        f0 = div(sIdx, shelfCount)
        f1 = div(sIdx + 1, shelfCount)
        # Slight weighting so lower shelves are slightly taller for large folios.
        yBottom = baseH + shelfUsableSpan * power(f0, 0.92)
        yNext = baseH + shelfUsableSpan * power(f1, 0.92)
        topY = baseH if sIdx == 0 else yBottom + shelfT
        clearH = yNext - topY - 0.016

        if sIdx > 0:
            K.boxOn(g, walnutMat, 0, yBottom, 0.006, innerW + 0.004, shelfT, innerD).name = f"{text(name)}.shelf{sIdx}"

        surf = tagSurface(g, Obj(id=f"{text(name)}.shelf_{sIdx}", type="shelf", topY=topY, rect=Obj(minX=-innerW * 0.5,
            maxX=innerW * 0.5, minZ=-D * 0.5 + backT + 0.004, maxZ=D * 0.5 - 0.016), edges=Obj(minZ="bounded",
            maxZ="free", minX="bounded", maxX="bounded")))
        shelfSurfaceIds.append(surf.id)
        shelfAnchors.append(K.anchor(g, f"{text(name)}.shelfAnchor_{sIdx}", 0, topY, 0.02))

        if not includeBooks:
            continue

        # Pack varied antique leather folios across each shelf with occasional subtle tilt & gaps.
        cursorX = -innerW * 0.5 + 0.014
        maxX = innerW * 0.5 - 0.014
        bookIdx = 0
        while cursorX < maxX - 0.036:
            hKey = f"{text(seed)}.s{sIdx}.b{bookIdx}"
            # Occasional small breathing gap or leaning end-book.
            if bookIdx > 4 and hash01(hKey, 11) > 0.88 and cursorX < maxX - 0.14:
                cursorX += 0.045 + 0.035 * hash01(hKey, 12)
            thick = lerp(0.022, 0.052, hash01(hKey, 1))
            if cursorX + thick > maxX:
                break
            bH = clamp(clearH * lerp(0.64, 0.92, hash01(hKey, 2)), 0.15, clearH - 0.012)
            bD = clamp(innerD * lerp(0.66, 0.86, hash01(hKey, 3)), 0.16, innerD - 0.02)
            matIdx = rem(math.floor(hash01(hKey, 4) * len(bookMats)), len(bookMats))
            zFront = D * 0.5 - 0.024 - 0.028 * hash01(hKey, 5)
            zCenter = zFront - bD * 0.5
            cx = cursorX + thick * 0.5

            # Subtle tilt on final book before a gap.
            willGap = hash01(f"{text(seed)}.s{sIdx}.b{bookIdx + 1}", 11) > 0.88
            tilt = -0.11 if willGap and cursorX + thick + 0.04 < maxX else 0

            body = K.box(g, bookMats[matIdx], cx, topY + bH * 0.5, zCenter, thick - 0.002, bH, bD)
            if tilt != 0:
                body.rotation.z = tilt
                body.position.x += abs(sin(tilt)) * bH * 0.5
                body.position.y -= (1 - cos(tilt)) * bH * 0.45
            coverBuckets[matIdx].append(body)

            # Pale recessed page block inset on top edge.
            pg = K.box(g, pagesMat, body.position.x, body.position.y + 0.001, zCenter - 0.005, max(0.008,
                thick - 0.009), bH - 0.008, bD - 0.014)
            pg.rotation.z = tilt
            pageMeshes.append(pg)

            # Raised gilt spine bands (2-3 per leather volume) catching warm study light!
            bands = 3 if hash01(hKey, 6) > 0.45 else 2
            for bi in range(bands):
                bf = [0.22, 0.52, 0.80][bi] if bands == 3 else [0.28, 0.74][bi]
                by = topY + bH * bf
                bx_2 = cx + (bf * bH * -sin(tilt) if tilt != 0 else 0)
                gilt = K.box(g, brassMat, bx_2, by, zFront + 0.0018, max(0.012, thick - 0.004), 0.0045, 0.003)
                gilt.rotation.z = tilt
                giltMeshes.append(gilt)

            cursorX += thick + (0.024 if tilt != 0 else 0.002)
            bookIdx += 1

    # Fuse all folio meshes per material so 80+ books cost only ~6 draw calls while keeping every book a closed shell!
    for i in range(len(coverBuckets)):
        if js_length(coverBuckets[i]):
            fuse(K, g, coverBuckets[i], f"{text(name)}.folios_{i}")
    if len(pageMeshes):
        fuse(K, g, pageMeshes, f"{text(name)}.folioPages")
    if len(giltMeshes):
        fuse(K, g, giltMeshes, f"{text(name)}.folioGilt")

    corniceSurf = tagSurface(g, Obj(id=f"{text(name)}.corniceTop", type="ledge", topY=H - 0.019,
        rect=Obj(minX=-W * 0.48, maxX=W * 0.48, minZ=-D * 0.46, maxZ=D * 0.46), edges=Obj(minZ="wall_backed",
        maxZ="free", minX="free", maxX="free")))

    solids = [solidSpan("cupboard", -W / 2, W / 2, 0, baseH, -D / 2, D / 2), solidSpan("back", -W / 2, W / 2, baseH, H,
        -D / 2, -D / 2 + backT), solidSpan("sideL", -W / 2, -W / 2 + sideT, baseH, H, -D / 2, D / 2), solidSpan("sideR",
        W / 2 - sideT, W / 2, baseH, H, -D / 2, D / 2), solidSpan("cornice", -W / 2 - 0.04, W / 2 + 0.04,
        topShelfCeiling, H, -D / 2 - 0.02, D / 2 + 0.04)]

    tagFurniture(g, merge(Obj(id=name, kind="bookcase", solids=solids, wallBacked=opts.wallBacked), bodySpec(g,
        GOTHIC_STUDY_VARIANTS["storage.gothic_bookcase"])))

    tagAnchors(g, Obj(handle=handleAnchors))
    corniceTopAnchor = K.anchor(g, f"{text(name)}.corniceTop", 0, H - 0.019, 0)

    return expose(g, Obj(), Obj(shelves=shelfAnchors, corniceTop=corniceTopAnchor), Obj(width=W, depth=D, height=H,
        shelfCount=shelfCount, shelfSurfaceIds=shelfSurfaceIds, corniceSurfaceId=corniceSurf.id,
        variantId="storage.gothic_bookcase"))

# ── 3. Carved Stone Gothic Fireplace Hearth ──────────────────────────────────
def createGothicFireplace(K, parent, opts=undefined):
    """Creates a carved dark stone/slate Gothic arched hearth mantel with wrought-iron andirons,
    charred split logs, glowing ember bed hooks for `createEmbers()` / `createFlameBody()`,
    and tagged mantel surface anchors.
    """
    if opts is undefined:
        opts = Obj()
    W = default(opts.width, 1.32)
    D = default(opts.depth, 0.56)
    H = default(opts.height, 1.56)
    name = uid("GothicFireplace", opts.name)
    g = seat(K.anchor(parent, name), opts)

    stoneTex = createAshlarStoneTexture(opts.stoneColor or "#333136", "#19181B", 659, [1.8, 1.8])
    # Monolithic honed dark stone/slate slab (zero brick mortar courses!) for mantel, hearthstone & carved arch trim.
    honedSlateTex = createHonedSlateTexture("#2B2A2F", "#1D1C21", 667, [1.0, 1.0])
    charMap = createWoodGrainTexture("#251C17", "#0E0A09", 631, [1.2, 2.4], 1.2)
    emberTex = createHearthEmberTexture(809)

    stoneMat = K.mat("#FFFFFF", 1.0, 0.03, Obj(name="hearth_stone", map=stoneTex.map,
        roughnessMap=stoneTex.roughnessMap))
    slateMat = K.mat("#FFFFFF", 1.0, 0.04, Obj(name="hearth_slate", map=honedSlateTex.map,
        roughnessMap=honedSlateTex.roughnessMap))
    sootMat = K.mat("#171516", 0.94, 0.0, Obj(name="hearth_soot"))
    ironMat = K.mat("#1D1B1C", 0.52, 0.66, Obj(name="hearth_iron"))
    charMat = K.mat("#FFFFFF", 0.92, 0.0, Obj(name="hearth_char", map=charMap))
    emberMat = K.mat("#FFFFFF", 0.84, 0.0, Obj(name="hearth_ember", map=emberTex.map, emissive="#FF5B1F",
        emissiveMap=emberTex.emissiveMap, emissiveIntensity=default(opts.glow, 0.65) * 1.15, unique=True))

    hearthH = 0.045
    openW = W * 0.58
    openH = H * 0.56
    jambW = (W - openW) * 0.5
    mantelH = 0.072
    mantelTopY = H
    bodyD = D * 0.74
    bodyBackZ = -D * 0.5
    bodyFrontZ = bodyBackZ + bodyD

    # 1. Beveled Dark Slate Hearthstone Slab flush at y = 0..hearthH.
    K.roundedBox(g, slateMat, 0, hearthH * 0.5, 0.03, W + 0.14, hearthH, D + 0.10, Obj(radius=0.005,
        segments=2)).name = f"{text(name)}.hearthSlab"

    # 2. Heavy Carved Stone Jamb Piers, Tudor-Pointed Arch Lintel & Deep Firebox.
    fireboxH = H - hearthH - mantelH
    backWallT = 0.09
    K.boxOn(g, sootMat, 0, hearthH, bodyBackZ + backWallT * 0.5, W - 0.06, fireboxH,
        backWallT).name = f"{text(name)}.fireback"
    # Decorative cast-iron relief fireback plate inside hearth.
    K.roundedBox(g, ironMat, 0, hearthH + openH * 0.44, bodyBackZ + backWallT + 0.012, openW * 0.76, openH * 0.76,
        0.022, Obj(radius=0.004, segments=2)).name = f"{text(name)}.ironFireback"

    for sx in [-1, 1]:
        jx = sx * (openW * 0.5 + jambW * 0.5)
        K.roundedBox(g, stoneMat, jx, hearthH + fireboxH * 0.5, bodyBackZ + bodyD * 0.5, jambW, fireboxH, bodyD,
            Obj(radius=0.006, segments=2)).name = f"{text(name)}.jamb{"L" if sx < 0 else "R"}"
        # Chamfered Gothic pier plinth & corbel capital.
        K.roundedBox(g, slateMat, jx, hearthH + 0.09, bodyFrontZ - 0.02, jambW + 0.022, 0.18, 0.14, Obj(radius=0.004,
            segments=2)).name = f"{text(name)}.jambBase{"L" if sx < 0 else "R"}"
        K.roundedBox(g, stoneMat, jx, mantelTopY - mantelH - 0.08, bodyFrontZ + 0.02, jambW * 0.65, 0.16, 0.14,
            Obj(radius=0.005, segments=2)).name = f"{text(name)}.corbel{"L" if sx < 0 else "R"}"

    # Tudor-pointed arch lintel frieze across the top of the hearth opening.
    archRiseH = 0.16
    archStartY = hearthH + openH - archRiseH
    archPath = openingPath(openW, openH, "pointed", Obj(y0=hearthH, rise=archRiseH, segs=20))
    moulding(K, g, slateMat, archPath, barProfile(-0.004, 0.056, bodyFrontZ - 0.08, bodyFrontZ + 0.028),
        Obj(closed=False, block=True)).name = f"{text(name)}.archMoulding"

    # Upper breast masonry wall above the Tudor arch up to the mantel shelf.
    breastBottom = hearthH + openH - 0.01
    breastH = max(0.12, mantelTopY - mantelH - breastBottom)
    K.boxOn(g, stoneMat, 0, breastBottom, bodyBackZ + bodyD * 0.5, openW + 0.04, breastH,
        bodyD).name = f"{text(name)}.lintelBreast"
    # Three recessed Gothic quatrefoil/shield panels across the over-mantel frieze.
    for fx in [-0.30, 0, 0.30]:
        K.roundedBox(g, slateMat, fx, breastBottom + breastH * 0.5, bodyFrontZ + 0.006, 0.18, min(0.16, breastH * 0.66),
            0.016, Obj(radius=0.004, segments=2)).name = f"{text(name)}.friezePanel"

    # Carved Heavy Mantel Shelf (topY = H).
    K.roundedBox(g, slateMat, 0, mantelTopY - mantelH * 0.5, bodyBackZ + bodyD * 0.5 + 0.035, W + 0.16, mantelH,
        bodyD + 0.12, Obj(radius=0.006, segments=2)).name = f"{text(name)}.mantelShelf"

    # 3. Wrought-Iron Heraldic Andirons (Fire-Dogs) & Charred Split Logs.
    andironZ = bodyFrontZ - 0.06
    for sx in [-1, 1]:
        ax = sx * (openW * 0.30)
        # Splayed arched iron feet + upright standard + Gothic ring finial.
        footGeo = sweepGeometry(K, [[ax - 0.055, hearthH + 0.008, andironZ + 0.035], [ax, hearthH + 0.062, andironZ],
            [ax + 0.055, hearthH + 0.008, andironZ + 0.035]], Obj(width=0.018, thick=0.014, side=[0, 0, 1], radial=8,
            tubular=12))
        K.solid(K.mesh(g, footGeo, ironMat)).name = f"{text(name)}.andironFoot{"L" if sx < 0 else "R"}"
        K.cylOn(g, ironMat, ax, hearthH + 0.05, andironZ, 0.014, 0.27, 10,
            0.010).name = f"{text(name)}.andironPost{"L" if sx < 0 else "R"}"
        finial = K.ring(g, ironMat, ax, hearthH + 0.34, andironZ, 0.028, 0.0065, 14, 6)
        finial.rotation.x = 0
        finial.name = f"{text(name)}.andironFinial{"L" if sx < 0 else "R"}"
        # Horizontal billet bar extending into the firebox to hold logs.
        K.box(g, ironMat, ax, hearthH + 0.085, andironZ - 0.14, 0.022, 0.022,
            0.28).name = f"{text(name)}.andironBar{"L" if sx < 0 else "R"}"

    # Charred split oak logs resting across the iron grate bars.
    fireZ = bodyBackZ + backWallT + 0.15
    logSpecs = [Obj(x=0, y=hearthH + 0.125, z=fireZ - 0.02, r=0.044, l=0.46, ry=0.12, rz=PI / 2 + 0.03), Obj(x=-0.02,
        y=hearthH + 0.128, z=fireZ + 0.055, r=0.038, l=0.42, ry=-0.18, rz=PI / 2 - 0.04), Obj(x=0.03, y=hearthH + 0.188,
        z=fireZ + 0.01, r=0.034, l=0.38, ry=0.34, rz=PI / 2 + 0.14)]
    for i in range(len(logSpecs)):
        ls = logSpecs[i]
        log = K.cyl(g, charMat, ls.x, ls.y, ls.z, ls.r, ls.l, 12, ls.r * 0.92)
        log.rotation.set(0, ls.ry, ls.rz)
        log.name = f"{text(name)}.log{i}"

    # Sculpted volcanic charred-coal bed with glowing incandescent molten fissures (frame-pure `api.setGlow`).
    emberMound = K.solid(K.mesh(g, beadGeometry(0.21, 0.038, 0.125, 18), emberMat, 0, hearthH + 0.014, fireZ))
    emberMound.name = f"{text(name)}.emberMound"
    emberMound.userData.nxNoBake = True
    # Irregular charred coal chunks & dark cinder blocks nestled around the glowing crevices for realistic depth!
    for i in range(11):
        a = div(i, 11) * TAU + 0.25
        rad = 0.025 + i * 0.02 if i < 2 else 0.068 + 0.065 * hash01("coalR", i)
        ex = cos(a) * rad * 1.42
        ez = fireZ + sin(a) * rad * 0.68
        sx = 0.018 + 0.018 * hash01("coalW", i)
        sy = 0.012 + 0.014 * hash01("coalH", i)
        sz = 0.016 + 0.016 * hash01("coalD", i)
        isGlowing = i % 3 == 1
        coal = K.solid(K.mesh(g, beadGeometry(sx, sy, sz, 7), emberMat if isGlowing else charMat, ex,
            hearthH + 0.028 + sy * 0.35, ez))
        coal.rotation.set((hash01("crx", i) - 0.5) * 0.45, a, (hash01("crz", i) - 0.5) * 0.45)
        coal.name = f"{text(name)}.coal{i}"
        coal.userData.nxNoBake = True

    fireCenterAnchor = K.anchor(g, f"{text(name)}.fireCenter", 0, hearthH + 0.18, fireZ)
    emberBedAnchor = K.anchor(g, f"{text(name)}.emberBed", 0, hearthH + 0.04, fireZ)
    mantelTopAnchor = K.anchor(g, f"{text(name)}.mantelTop", 0, mantelTopY, bodyBackZ + bodyD * 0.5 + 0.035)

    if opts.emit is not False:
        tagEmitter(g, Obj(id=f"{text(name)}.hearthLight", source="hearth", anchor=fireCenterAnchor,
            lumens=default(opts.lumens, 120), priority=default(opts.priority, 85), state=Obj(on=default(opts.glow,
            0.65) > 0.01, level=default(opts.glow, 0.65))))

    def setGlow(intensity, *_):
        v = clamp(intensity, 0, 1.5)
        emberMat.emissiveIntensity = v * 1.15
        if get(g.userData.emitters, 0):
            g.userData.emitters[0].state.on = v > 0.01
            g.userData.emitters[0].state.level = clamp(v, 0, 2)

    # 4. Surfaces, Furniture Solids & Anchors.
    mantelSurf = tagSurface(g, Obj(id=f"{text(name)}.mantelTop", type="ledge", topY=mantelTopY, rect=Obj(minX=-W * 0.54,
        maxX=W * 0.54, minZ=bodyBackZ, maxZ=bodyFrontZ + 0.09), edges=Obj(minZ="wall_backed", maxZ="free", minX="free",
        maxX="free")))
    hearthSurf = tagSurface(g, Obj(id=f"{text(name)}.hearthSlab", type="floor", topY=hearthH, rect=Obj(minX=-W * 0.52,
        maxX=W * 0.52, minZ=bodyBackZ, maxZ=D * 0.5 + 0.05), edges=Obj(minZ="wall_backed", maxZ="free", minX="free",
        maxX="free")))

    solids = [solidSpan("hearthSlab", -W / 2 - 0.07, W / 2 + 0.07, 0, hearthH, -D / 2 - 0.02, D / 2 + 0.08),
        solidSpan("jambL", -W / 2, -openW / 2, hearthH, mantelTopY - mantelH, bodyBackZ, bodyFrontZ), solidSpan("jambR",
        openW / 2, W / 2, hearthH, mantelTopY - mantelH, bodyBackZ, bodyFrontZ), solidSpan("breast", -W / 2, W / 2,
        breastBottom, mantelTopY, bodyBackZ, bodyFrontZ + 0.09)]

    tagFurniture(g, merge(Obj(id=name, kind="fireplace", solids=solids, wallBacked=opts.wallBacked), bodySpec(g,
        GOTHIC_STUDY_VARIANTS["wall.gothic_fireplace"])))

    tagAnchors(g, Obj(rest=Obj(name="mantelTop", at=[0, mantelTopY, bodyBackZ + bodyD * 0.5 + 0.035], y=[0, 1, 0], z=[0,
        0, 1], kind="hand", width=W * 0.9, depth=bodyD * 0.75), ember=Obj(at=[0, hearthH + 0.14, fireZ], y=[0, 1, 0],
        z=[0, 0, 1], radius=0.15)))

    return expose(g, Obj(setGlow=setGlow), Obj(fireCenter=fireCenterAnchor, emberBed=emberBedAnchor,
        mantelTop=mantelTopAnchor), Obj(width=W, depth=D, height=H, mantelTopY=mantelTopY, hearthH=hearthH,
        mantelSurfaceId=mantelSurf.id, hearthSurfaceId=hearthSurf.id, variantId="wall.gothic_fireplace"))

# ── 4. Brass Signet & Scarlet Wax Seal Kit ───────────────────────────────────
def createWaxSealKit(K, parent, opts=undefined):
    """Creates a desktop wax-seal stationery kit:
      - Turned ebony-handled brass signet stamp (tagged with `grips` anchor!).
      - Rectangular scarlet sealing-wax stick with melted beveled tip.
      - Folded aged parchment letter sealed with a raised scarlet wax seal disc.

    Rests flush on local `y = 0`.
    """
    if opts is undefined:
        opts = Obj()
    name = uid("WaxSealKit", opts.name)
    g = seat(K.anchor(parent, name), opts)

    ebonyMap = createWoodGrainTexture("#261F1F", "#100D0E", 607, [1.2, 1.8], 0.9)
    brassTex = createTarnishedBrassTexture(719)
    paperMap = createLaidParchmentTexture(761)

    ebonyMat = K.mat("#FFFFFF", 0.34, 0.04, Obj(name="seal_ebony", map=ebonyMap))
    brassMat = K.mat("#FFFFFF", 1.0, 0.78, Obj(name="seal_brass", map=brassTex.map, roughnessMap=brassTex.roughnessMap))
    waxMat = K.mat(opts.waxColor or "#8F2020", 0.34, 0.02, Obj(name="seal_wax"))
    paperMat = K.mat("#FFFFFF", 0.84, 0.0, Obj(name="seal_parchment", map=paperMap))

    # 1. Folded Sealed Parchment Letter (centered slightly left-front, y = 0..0.005 m).
    letterX = -0.028
    letterZ = 0.012
    letterW = 0.142
    letterD = 0.096
    letterGroup = K.anchor(g, f"{text(name)}.letter", letterX, 0, letterZ)
    letterGroup.rotation.y = 0.08

    K.roundedBox(letterGroup, paperMat, 0, 0.0022, 0, letterW, 0.0044, letterD, Obj(radius=0.001,
        segments=1)).name = f"{text(name)}.letterBody"
    # Folded triangular top envelope flap meeting at the center wax seal.
    flapShape = T.Shape()
    flapShape.moveTo(-letterW * 0.48, letterD * 0.48)
    flapShape.lineTo(letterW * 0.48, letterD * 0.48)
    flapShape.lineTo(0, -letterD * 0.04)
    flapShape.closePath()
    flapGeo = T.ExtrudeGeometry(flapShape, Obj(depth=0.0016, bevelEnabled=False))
    flapGeo.rotateX(PI / 2)
    K.ensureOutward(flapGeo)
    K.solid(K.mesh(letterGroup, flapGeo, paperMat, 0, 0.0058, 0)).name = f"{text(name)}.letterFlap"

    # Melted raised scarlet wax seal disc with lipped organic rim & recessed crest boss.
    sealGeo = turnedGeometry(K, [[0, 0.0042], [0.0145, 0.0042, None, 1], [0.0155, 0.0068], [0.0128, 0.0086], [0.0095,
        0.0072], [0.0072, 0.0080], [0, 0.0078]], 24)
    K.solid(K.mesh(letterGroup, sealGeo, waxMat, 0, 0, 0.002)).name = f"{text(name)}.waxSealDisc"

    # 2. Turned Ebony & Brass Signet Stamp (standing upright at right-rear, well-spaced from wax stick).
    stampX = 0.088
    stampZ = -0.016
    stampGroup = K.anchor(g, f"{text(name)}.stamp", stampX, 0, stampZ)

    # Flared engraved brass signet die & collar (0 .. 0.026 m).
    dieGeo = turnedGeometry(K, [[0, 0], [0.0145, 0, None, 1], [0.0145, 0.004, None, 1], [0.0115, 0.010], [0.0072,
        0.019], [0.0086, 0.024], [0, 0.026]], 24)
    K.solid(K.mesh(stampGroup, dieGeo, brassMat)).name = f"{text(name)}.stampDie"

    # Turned ebony baluster handle (0.024 .. 0.090 m).
    handleGeo = turnedGeometry(K, [[0, 0.024], [0.0072, 0.024, None, 1], [0.0064, 0.036], [0.0112, 0.056], [0.0132,
        0.072], [0.0105, 0.084], [0.0052, 0.089], [0, 0.090]], 24)
    K.solid(K.mesh(stampGroup, handleGeo, ebonyMat)).name = f"{text(name)}.stampHandle"

    # 3. Scarlet Sealing-Wax Stick (resting neatly behind letter with >= 30 mm clear gap from signet stamp!).
    stickX = -0.020
    stickZ = -0.068
    stickGroup = K.anchor(g, f"{text(name)}.waxStick", stickX, 0, stickZ)
    stickGroup.rotation.y = -0.10
    K.roundedBox(stickGroup, waxMat, 0, 0.0052, 0, 0.098, 0.0104, 0.013, Obj(radius=0.0018,
        segments=2)).name = f"{text(name)}.stickBar"
    # Softly melted rounded wax drip nose at +X tip of stick.
    K.solid(K.mesh(stickGroup, beadGeometry(0.0085, 0.0052, 0.0065, 10), waxMat, 0.049, 0.0052,
        0)).name = f"{text(name)}.stickTip"

    # 4. Prop Tag & Grip Anchor Contract.
    stampGripNode = gripAnchor(K, g, f"{text(name)}.stampGrip", stampX, 0.058, stampZ, "writing_pinch")
    sealCenter = K.anchor(letterGroup, f"{text(name)}.sealCenter", 0, 0.008, 0.002)

    tagProp(g, merge(Obj(id=name, com="measured"), bodySpec(g, GOTHIC_STUDY_VARIANTS["device.wax_seal_kit"])))

    tagAnchors(g, Obj(grips=Obj(name="stampHandle", at=[stampX, 0.058, stampZ], y=[0, 1, 0], z=[0, 0, 1], radius=0.012,
        length=0.052, hands=1, role="operate", handPose="writing_pinch")))

    return expose(g, Obj(), Obj(stampGrip=stampGripNode, sealCenter=sealCenter, letter=letterGroup, stamp=stampGroup),
        Obj(width=0.24, depth=0.16, height=0.09, variantId="device.wax_seal_kit"))

# ── Shared Beeswax Taper & Periodic Flame Helpers ────────────────────────────
MAX_FLAME_LEAN_RAD = 8 * PI / 180

def createSubsurfaceWaxEmissiveMap():
    """Vertical subsurface-translucency gradient map for beeswax candles:
    softly glowing shaft rising to warm translucent honey-amber in the top ~30 mm near the flame.
    """
    key = "subsurface_wax_emissive"
    if GOTHIC_TEX_CACHE.has(key):
        return GOTHIC_TEX_CACHE.get(key)
    W = 8
    H = 64
    data = Uint8Array(W * H * 4)
    for y in range(H):
        v = div(y, H - 1)
        # Warm base glow ~0.36 ramping brightly across the upper 30 mm (top ~18-22% of taper).
        topGlow = ease(0.68, 0.98, v)
        val = clamp(0.36 + 0.64 * power(topGlow, 1.35), 0, 1)
        r = iround(val * 255)
        g = iround(val * (0.76 + 0.22 * topGlow) * 255)
        b = iround(val * (0.42 + 0.28 * topGlow) * 255)
        for x in range(W):
            off = (y * W + x) * 4
            data[off] = r
            data[off + 1] = g
            data[off + 2] = b
            data[off + 3] = 255
    tex = T.DataTexture(data, W, H, T.RGBAFormat)
    tex.colorSpace = T.SRGBColorSpace
    tex.wrapS = T.RepeatWrapping
    tex.wrapT = T.ClampToEdgeWrapping
    tex.needsUpdate = True
    GOTHIC_TEX_CACHE.set(key, tex)
    return tex

def setPeriodicFlameTime(flameBody, basePulse, t, loopPeriod=undefined):
    """Snaps `createFlameBody` pulse harmonic to an integer multiple of 100 cycles over `loopPeriod`
    so all three internal shader rates (`1.0`, `0.61`, `0.53`) close seamlessly across `loopPeriod -> 0`.
    """
    if loopPeriod is undefined:
        loopPeriod = 0
    safeT = t if is_finite(t) else 0
    u = flameBody.mesh.material.uniforms
    if loopPeriod > 0:
        cycles100 = max(1, iround(basePulse * loopPeriod / 100))
        u.uPulse.value = cycles100 * 100 / loopPeriod
        time = rem(rem(safeT, loopPeriod) + loopPeriod, loopPeriod)
        if time >= loopPeriod:
            time = 0
        flameBody.setTime(time)
    else:
        u.uPulse.value = basePulse
        flameBody.setTime(safeT)

def buildBeeswaxTaper(K, parent, opts):
    """Reusable tapered beeswax candle with normalized vertical UVs (for subsurface top-30mm translucency),
    sculpted watertight frozen wax drips, curved charred wick, and live `createFlameBody`.
    """
    x, y, z, height, radius, waxMat, wickMat, seed, name, lit, dripCount, flameScale = fields(opts, x=0, y=0, z=0,
        height=0.17, radius=0.0105, waxMat=undefined, wickMat=undefined, seed=3, name="Taper", lit=True, dripCount=5,
        flameScale=0.32)
    seatY = y
    topY = seatY + height
    rBase = radius
    rTop = radius * 0.92
    candleGeo = turnedGeometry(K, [[0, seatY], [rBase, seatY, None, 1], [rBase * 0.98, seatY + height * 0.48],
        [rTop * 1.03, topY - 0.008], [rTop, topY], [rTop * 0.72, topY - 0.0035], [0.003, topY - 0.0055], [0,
        topY - 0.0055]], 24)
    # Normalize UV.y strictly onto [0..1] along candle height so subsurface emissiveMap brightens top 30 mm.
    cPos = candleGeo.attributes.position
    cUv = candleGeo.attributes.uv
    for i in irange(cPos.count):
        cUv.setY(i, clamp((cPos.getY(i) - seatY) / max(1e-4, height), 0, 1))
    cUv.needsUpdate = True
    K.solid(K.mesh(parent, candleGeo, waxMat, x, 0, z)).name = f"{name}.candle"

    for i in irange(dripCount):
        angle = div(i, dripCount) * TAU + hash01(f"drA_{text(seed)}", i) * 0.65
        len_ = height * lerp(0.24, 0.72, hash01(f"drL_{text(seed)}", i))
        dr = lerp(0.0018, 0.0025, hash01(f"drR_{text(seed)}", i))
        ca = cos(angle)
        sa = sin(angle)
        rWall = rTop + 0.0007
        yEnd = max(seatY + 0.014, topY - len_)
        dripPts = [[x + ca * (rTop * 0.88), topY - 0.001, z + sa * (rTop * 0.88)], [x + ca * (rWall + 0.0013),
            topY - 0.006, z + sa * (rWall + 0.0013)], [x + ca * (rWall + 0.0011), lerp(topY, yEnd, 0.55),
            z + sa * (rWall + 0.0011)], [x + ca * (rWall + 0.0017), yEnd, z + sa * (rWall + 0.0017)]]
        dGeo = sweepGeometry(K, dripPts, Obj(width=lambda u=undefined, *_, dr=dr: dr * 2 * (0.75 + 0.55 * u * u),
            thick=lambda u, *_, dr=dr: dr * 1.5 * (0.75 + 0.55 * u * u), side=[-sa, 0, ca], radial=8, tubular=10))
        dPos = dGeo.attributes.position
        dUv = dGeo.attributes.uv
        for vi in irange(dPos.count):
            dUv.setY(vi, clamp((dPos.getY(vi) - seatY) / max(1e-4, height), 0, 1))
        dUv.needsUpdate = True
        K.solid(K.mesh(parent, dGeo, waxMat)).name = f"{name}.waxDrip{i}"
        bGeo = beadGeometry(dr * 1.3, dr * 1.65, dr * 1.3, 8)
        bUv = bGeo.attributes.uv
        beadV = clamp((yEnd - seatY) / max(1e-4, height), 0, 1)
        for vi in irange(bUv.count):
            bUv.setY(vi, beadV)
        bUv.needsUpdate = True
        K.solid(K.mesh(parent, bGeo, waxMat, x + ca * (rWall + 0.0015), yEnd, z + sa * (rWall
            + 0.0015))).name = f"{name}.waxBead{i}"

    wickBaseY = topY - 0.0055
    wickTipY = topY + 0.011
    wickGeo = sweepGeometry(K, [[x, wickBaseY, z], [x + 0.0005, wickBaseY + 0.008, z + 0.0004], [x + 0.0016, wickTipY,
        z + 0.0007]], Obj(width=0.0016, thick=0.0016, side=[0, 0, 1], radial=6, tubular=8))
    K.solid(K.mesh(parent, wickGeo, wickMat)).name = f"{name}.wick"

    flameAnchor = K.anchor(parent, f"{name}.flame", x + 0.001, wickTipY + 0.003, z + 0.0005)
    flameBody = createFlameBody(K, flameAnchor, Obj(diameter=0.024, heatReleaseKw=0.08, tongues=2, seed=seed,
        name=f"{name}.flameBody"))
    flameBody.mesh.scale.setScalar(flameScale)
    flameBody.mesh.visible = lit
    basePulse = flameBody.mesh.material.uniforms.uPulse.value
    return Obj(flameAnchor=flameAnchor, flameBody=flameBody, basePulse=basePulse, topY=topY, flameY=wickTipY + 0.003)

# ── 5. Tarnished Brass Dripping Chamberstick ─────────────────────────────────
def createDrippingChamberstick(K, parent, opts=undefined):
    """Creates a tarnished brass saucer chamberstick with finger-ring handle (`grips` anchor),
    miniature conical snuffer, tapered beeswax candle with sculpted watertight frozen wax drips,
    charred wick, and live `flame` anchor compatible with `createFlameBody` / physical `beeswax_candle`.
    """
    if opts is undefined:
        opts = Obj()
    candleH = clamp(default(opts.candleHeight, 0.145), 0.06, 0.24)
    lit = opts.lit is not False
    name = uid("DrippingChamberstick", opts.name)
    g = seat(K.anchor(parent, name), opts)

    brassTex = createTarnishedBrassTexture(727)
    waxEmissiveMap = createSubsurfaceWaxEmissiveMap()
    brassMat = K.mat(opts.brassColor, 1.0, 0.74, Obj(name="chamber_brass", map=brassTex.map,
        roughnessMap=brassTex.roughnessMap)) if opts.brassColor else K.mat("#FFFFFF", 1.0, 0.74,
        Obj(name="chamber_brass", map=brassTex.map, roughnessMap=brassTex.roughnessMap))
    # Warm honey-ivory beeswax with subsurface translucency glow brighter in the top 30 mm when lit.
    waxMat = K.mat(opts.waxColor or "#E4D4AF", 0.48, 0.0, Obj(name="chamber_wax", emissive="#C98434",
        emissiveMap=waxEmissiveMap, emissiveIntensity=0.44 if lit else 0.0, unique=True))
    wickMat = K.mat("#1E1A18", 0.92, 0.0, Obj(name="chamber_wick"))

    # 1. Wide Dished Circular Brass Saucer & Turned Candle Socket (y = 0 .. 0.050 m).
    saucerGeo = turnedGeometry(K, [[0, 0], [0.058, 0, None, 1], [0.064, 0.005], [0.070, 0.014], [0.073, 0.019], [0.069,
        0.021], [0.064, 0.015], [0.052, 0.008], [0.022, 0.008], [0.018, 0.012], [0.0155, 0.022], [0.0175, 0.036],
        [0.021, 0.046], [0.021, 0.050], [0.013, 0.050], [0.0114, 0.044], [0.0114, 0.034], [0, 0.034]], 36)
    K.solid(K.mesh(g, saucerGeo, brassMat)).name = f"{text(name)}.saucer"

    # 2. Finger-Ring Handle on +X with Thumb-Rest Finial.
    loopPts = [[0.066, 0.014, 0], [0.081, 0.010, 0], [0.094, 0.018, 0], [0.097, 0.031, 0], [0.090, 0.043, 0], [0.079,
        0.046, 0], [0.070, 0.036, 0], [0.068, 0.020, 0]]
    K.solid(K.mesh(g, sweepGeometry(K, loopPts, Obj(width=0.010, thick=0.0055, side=[0, 0, 1], radial=10, tubular=28)),
        brassMat)).name = f"{text(name)}.ringHandle"
    thumbRest = K.solid(K.mesh(g, beadGeometry(0.007, 0.0032, 0.008, 10), brassMat, 0.084, 0.047, 0))
    thumbRest.rotation.z = -0.2
    thumbRest.name = f"{text(name)}.thumbRest"

    # Miniature conical brass snuffer resting squarely ON the dished saucer interior (zero floating lug!).
    snufferGeo = turnedGeometry(K, [[0, 0], [0.0118, 0, None, 1], [0.0126, 0.003], [0.0088, 0.020], [0.0040, 0.036],
        [0.0032, 0.042], [0, 0.044]], 18)
    K.solid(K.mesh(g, snufferGeo, brassMat, -0.038, 0.008, 0.012)).name = f"{text(name)}.snuffer"

    # 3. Tapered Beeswax Pillar with Melted Crater Rim & Sculpted Frozen Wax Drips.
    seatY = 0.034
    topY = seatY + candleH
    rBase = 0.0108
    rTop = 0.0098
    candleGeo = turnedGeometry(K, [[0, seatY], [rBase, seatY, None, 1], [rBase * 0.98, seatY + candleH * 0.45],
        [rTop * 1.03, topY - 0.008], [rTop, topY], [rTop * 0.72, topY - 0.0035], [0.003, topY - 0.0055], [0,
        topY - 0.0055]], 24)
    csPos = candleGeo.attributes.position
    csUv = candleGeo.attributes.uv
    for i in irange(csPos.count):
        csUv.setY(i, clamp((csPos.getY(i) - seatY) / max(1e-4, candleH), 0, 1))
    csUv.needsUpdate = True
    K.solid(K.mesh(g, candleGeo, waxMat)).name = f"{text(name)}.candle"

    # 6 sculpted frozen wax drip rivulets cascading down the pillar onto the socket rim & saucer!
    dripSpecs = [Obj(angle=0.35, len=candleH * 0.62, r=0.0024), Obj(angle=1.48, len=candleH * 0.42, r=0.0021),
        Obj(angle=2.35, len=candleH * 0.78, r=0.0026), Obj(angle=3.45, len=candleH * 0.34, r=0.0019), Obj(angle=4.55,
        len=candleH * 0.56, r=0.0023), Obj(angle=5.55, len=candleH * 0.85, r=0.0025)]
    for i in range(len(dripSpecs)):
        ds = dripSpecs[i]
        ca = cos(ds.angle)
        sa = sin(ds.angle)
        rWall = rTop + 0.0008
        yEnd = max(0.048, topY - ds.len)
        dripPts = [[ca * (rTop * 0.88), topY - 0.001, sa * (rTop * 0.88)], [ca * (rWall + 0.0014), topY - 0.006,
            sa * (rWall + 0.0014)], [ca * (rWall + 0.0012), lerp(topY, yEnd, 0.55), sa * (rWall + 0.0012)],
            [ca * (rWall + 0.0018), yEnd, sa * (rWall + 0.0018)]]
        dGeo = sweepGeometry(K, dripPts, Obj(width=lambda u=undefined, *_, ds=ds: ds.r * 2 * (0.75 + 0.55 * u * u),
            thick=lambda u, *_, ds=ds: ds.r * 1.5 * (0.75 + 0.55 * u * u), side=[-sa, 0, ca], radial=8, tubular=12))
        K.solid(K.mesh(g, dGeo, waxMat)).name = f"{text(name)}.waxDrip{i}"
        # Frozen teardrop bead at bottom of each rivulet.
        K.solid(K.mesh(g, beadGeometry(ds.r * 1.35, ds.r * 1.75, ds.r * 1.35, 8), waxMat, ca * (rWall + 0.0016), yEnd,
            sa * (rWall + 0.0016))).name = f"{text(name)}.waxBead{i}"

    # Wax pool splash clinging to brass saucer floor beside socket (clear of snuffer on -X).
    K.solid(K.mesh(g, beadGeometry(0.014, 0.0032, 0.011, 10), waxMat, 0.026, 0.010,
        -0.018)).name = f"{text(name)}.saucerPool"

    # 4. Curved Charred Cotton Wick & Live Flame Anchor.
    wickBaseY = topY - 0.0055
    wickTipY = topY + 0.011
    wickGeo = sweepGeometry(K, [[0, wickBaseY, 0], [0.0005, wickBaseY + 0.008, 0.0004], [0.0018, wickTipY, 0.0008]],
        Obj(width=0.0016, thick=0.0016, side=[0, 0, 1], radial=6, tubular=8))
    K.solid(K.mesh(g, wickGeo, wickMat)).name = f"{text(name)}.wick"

    flameAnchor = K.anchor(g, f"{text(name)}.flame", 0.001, wickTipY + 0.003, 0.0005)

    # Optional live FlameBody & physical `beeswax_candle` emitter (compatible with createEmitterPool!).
    flameBody = createFlameBody(K, flameAnchor, Obj(diameter=0.024, heatReleaseKw=0.08, tongues=2,
        seed=default(opts.seed, 3), name=f"{text(name)}.flameBody"))
    flameBody.mesh.scale.setScalar(0.32)
    flameBody.mesh.visible = lit
    baseFlamePulse = flameBody.mesh.material.uniforms.uPulse.value

    def drive(f, level=undefined, glow=undefined, *_):
        flameBody.drive(f, level, glow)
        waxMat.emissiveIntensity = 0.32 + 0.16 * clamp(default(level, 1), 0, 1.5) if flameBody.mesh.visible else 0.0
    emitter = tagEmitter(g, Obj(id=f"{text(name)}.candleLight", source="beeswax_candle", anchor=flameAnchor,
        priority=default(opts.priority, 80), state=Obj(on=lit, level=1 if lit else 0),
        drive=drive)) if opts.emit is not False else None

    def setLit(on, *_):
        active = bool(on)
        flameBody.mesh.visible = active
        waxMat.emissiveIntensity = 0.44 if active else 0.0
        if emitter:
            emitter.state.on = active
            emitter.state.level = 1 if active else 0

    def setTime(t, timeOpts=None, *_):
        setPeriodicFlameTime(flameBody, baseFlamePulse, t, default(get(timeOpts, "loopPeriod"), 0))

    def setFlameLean(rx=undefined, rz=undefined, *_):
        if rx is undefined:
            rx = 0
        if rz is undefined:
            rz = 0
        flameAnchor.rotation.set(clamp(rx if is_finite(rx) else 0, -MAX_FLAME_LEAN_RAD, MAX_FLAME_LEAN_RAD), 0,
            clamp(rz if is_finite(rz) else 0, -MAX_FLAME_LEAN_RAD, MAX_FLAME_LEAN_RAD))

    # 5. Prop Tag, Grip & Ember Anchor Contracts.
    gripNode = gripAnchor(K, g, f"{text(name)}.grip", 0.095, 0.028, 0, "writing_pinch")

    tagProp(g, merge(Obj(id=name, com="measured"), bodySpec(g, GOTHIC_STUDY_VARIANTS["lamp.dripping_chamberstick"])))

    tagAnchors(g, Obj(grips=Obj(name="ringHandle", at=[0.095, 0.028, 0], y=[0, 1, 0], z=[1, 0, 0], radius=0.007,
        length=0.032, hands=1, role="support", handPose="writing_pinch"), ember=Obj(at=[0.001, wickTipY + 0.003,
        0.0005], y=[0, 1, 0], z=[0, 0, 1], radius=0.004)))

    return expose(g, Obj(setLit=setLit, setTime=setTime, setFlameLean=setFlameLean), Obj(flame=flameAnchor,
        grip=gripNode), Obj(candleHeight=candleH, flameY=wickTipY + 0.003, variantId="lamp.dripping_chamberstick"))

# ── 6. Hinged / Pried Loose Oak Floorboard with Under-Floor Pulse Glow ───────
def createLooseFloorboard(K, parent, opts=undefined):
    """Creates a 3-plank aged dark oak floorboard assembly whose center plank is slightly proud/ajar
    and lifts cleanly via `api.setLift(u)`, revealing a recessed dark under-floor cavity with an
    atmospheric crimson-amber glow strip driven via `api.setPulse(intensity)`.

    By default sits cleanly on `y = 0` (`flush: false`); pass `flush: true` to offset top face
    flush with `y = 0` when inlaid into a room floor.
    """
    if opts is undefined:
        opts = Obj()
    length = default(js_length(opts), 0.88)
    width = default(opts.width, 0.48)
    thickness = default(opts.thickness, 0.028)
    flush = bool(opts.flush)
    name = uid("LooseFloorboard", opts.name)
    g = seat(K.anchor(parent, name), opts)

    oakMap = createWoodGrainTexture(opts.color if truthy(opts.color) else "#3D2B20", "#1A110C", 601, [2.0, 1.2], 1.18)
    darkOakMap = createWoodGrainTexture("#312219", "#140D09", 605, [2.0, 1.2], 1.15)
    emberSlitMap = createEmberSlitTexture()

    oakMat = K.mat("#FFFFFF", 0.70, 0.02, Obj(name="floor_oak", map=oakMap))
    darkOakMat = K.mat("#FFFFFF", 0.74, 0.02, Obj(name="floor_oak_dark", map=darkOakMap))
    cavityMat = K.mat("#0E0A09", 0.96, 0.0, Obj(name="floor_cavity"))
    ironMat = K.mat("#1F1D1E", 0.56, 0.62, Obj(name="floor_iron"))
    glowMat = K.mat("#3A0E0A", 0.65, 0.0, Obj(name="floor_glow", map=emberSlitMap, emissive="#CC281A",
        emissiveMap=emberSlitMap, emissiveIntensity=0, unique=True))

    yOffset = -thickness if flush else 0
    boardW = (width - 0.012) / 3
    subH = 0.008
    plankH = thickness - subH

    # 1. Dark recessed under-floor sub-base tray & joist cheeks (keeps bottom flush at yOffset).
    K.boxOn(g, cavityMat, 0, yOffset, 0, length, subH, width).name = f"{text(name)}.cavityBase"

    # Dark recessed sub-floor joist cheeks framing a narrow eerie crimson ember slit deep in the cavity.
    for sz in [-1, 1]:
        K.boxOn(g, cavityMat, 0, yOffset + subH, sz * (boardW * 0.34), length - 0.04, 0.006,
            boardW * 0.32).name = f"{text(name)}.joistCheek{"L" if sz < 0 else "R"}"

    # Left & right fixed flanking dark oak floorboards with wrought-iron cut nails.
    for sz in [-1, 1]:
        pz = sz * (boardW + 0.004)
        K.roundedBox(g, darkOakMat, 0, yOffset + subH + plankH * 0.5, pz, length, plankH, boardW, Obj(radius=0.002,
            segments=1)).name = f"{text(name)}.flankBoard{"L" if sz < 0 else "R"}"
        for sx in [-1, 1]:
            for nz in [-0.036, 0.036]:
                K.cyl(g, ironMat, sx * (length * 0.5 - 0.032), yOffset + thickness + 0.0005, pz + nz, 0.0038, 0.002,
                    8).name = f"{text(name)}.nail"

    # Narrow eerie crimson-amber ember slits tucked right inside the pried oak seam crack so even a subtle
    # 10-18 mm proud pry reveals a razor-sharp breathing crimson line from isometric view!
    seamY = yOffset + thickness - 0.006
    glowMesh = K.boxOn(g, glowMat, 0.06, seamY, boardW * 0.50, length * 0.78, 0.0055, 0.009)
    glowMesh.name = f"{text(name)}.underGlowFront"
    glowMesh.userData.nxNoBake = True
    glowMesh.userData.nxNoCollide = True

    glowEnd = K.boxOn(g, glowMat, length * 0.485, seamY, 0, 0.012, 0.0055, boardW * 0.94)
    glowEnd.name = f"{text(name)}.underGlowEnd"
    glowEnd.userData.nxNoBake = True
    glowEnd.userData.nxNoCollide = True

    # 2. Articulated Hinged / Pried Center Oak Plank pivoting from -X end.
    hingeX = -length * 0.5
    hingeY = yOffset + subH
    centerPlankPivot = K.dynamic(g, f"{text(name)}.centerPlankPivot", hingeX, hingeY, 0)
    plankMesh = K.roundedBox(centerPlankPivot, oakMat, length * 0.5, plankH * 0.5, 0, length - 0.004, plankH,
        boardW - 0.004, Obj(radius=0.002, segments=1))
    plankMesh.name = f"{text(name)}.centerPlank"
    plankMesh.userData.nxNoBake = True

    # Slightly proud pry-marks / lifted wrought-iron nail heads at free (+X) end of center plank.
    for nz in [-0.034, 0.034]:
        nail = K.cyl(centerPlankPivot, ironMat, length - 0.032, plankH + 0.0025, nz, 0.004, 0.006, 8)
        nail.name = f"{text(name)}.looseNail"
        nail.userData.nxNoBake = True

    # 3. Frame-Pure Zero-Allocation Lift & Heartbeat Pulse Controllers.
    maxLiftAngle = 0.16  # ~9.2 deg (~0.14 m max pry; subtle 0.06..0.14 lift reads as an eerie ajar seam!)

    def setLift(u, *_):
        v = clamp(u, 0, 1)
        centerPlankPivot.rotation.z = v * maxLiftAngle

    def setPulse(intensity, *_):
        v = clamp(intensity, 0, 1)
        # Strictly restrained luminance so peak sRGB stays well below Night Study ceiling (<= 210).
        glowMat.emissiveIntensity = v * 0.92

    def evalPulse(t=undefined, pulseOpts=None, *_):
        """Frame-pure physiological double-peak ("lub-dub") heartbeat envelope in [0, 1].
        When `loopPeriod > 0`, beat frequency snaps to exact integer beats per loop.
        """
        bpm = default(get(pulseOpts, "bpm"), 54)
        loopPeriod = default(get(pulseOpts, "loopPeriod"), 0)
        time = rem(rem(t, loopPeriod) + loopPeriod, loopPeriod) if loopPeriod > 0 else t
        beatsPerSec = bpm / 60
        if loopPeriod > 0:
            totalBeats = max(1, iround(loopPeriod * beatsPerSec))
            beatsPerSec = totalBeats / loopPeriod
        phase = rem(rem(time * beatsPerSec, 1) + 1, 1)
        s1 = math.exp(-((phase - 0.12) / 0.055) ** 2)
        s2 = 0.72 * math.exp(-((phase - 0.32) / 0.068) ** 2)
        level = clamp(s1 + s2, 0, 1)
        setPulse(level)
        return level

    # Measure resting physical body in closed datum before applying initial pry-lift angle.
    setLift(0)
    setPulse(0)

    # 4. Physical Prop & Anchor Contracts.
    if not flush:
        tagProp(g, merge(Obj(id=name, com="measured"), bodySpec(g, GOTHIC_STUDY_VARIANTS["decor.loose_floorboard"])))

    # Initial state: subtly proud/ajar (`lift = 0.06` -> ~12 mm proud lip) and dormant glow (`0`).
    setLift(default(opts.lift, 0.06))
    setPulse(default(opts.pulse, 0))

    tagAnchors(g, Obj(hinge=Obj(name="plankHinge", at=[hingeX, hingeY + plankH, 0], x=[1, 0, 0], y=[0, 0, -1], z=[0, 1,
        0], min=0, max=maxLiftAngle, width=length, mass=2.1, inertia=0.54), grips=Obj(name="plankFreeEdge",
        node=centerPlankPivot, at=[length - 0.015, plankH * 0.5, 0], y=[0, 0, 1], z=[0, 1, 0], radius=0.014,
        length=boardW * 0.85, hands=1, role="operate", handPose="writing_pinch")))

    glowAnchor = K.anchor(g, f"{text(name)}.glowCenter", 0.04, yOffset + subH + 0.008, 0)

    return expose(g, Obj(setLift=setLift, setPulse=setPulse, evalPulse=evalPulse), Obj(plankPivot=centerPlankPivot,
        glowCenter=glowAnchor), Obj(length=length, width=width, thickness=thickness, flush=flush,
        maxLiftAngle=maxLiftAngle, variantId="decor.loose_floorboard"))

# ── 7. 1840s Brass & Marble Parlor Solar Oil Lamp (`argand_lamp`) ───────────
def createParlorOilLamp(K, parent, opts=undefined):
    """Creates an 1840s parlor solar / Argand oil lamp (`totalH = 0.58 m`) with a stepped dark marble
    plinth, fluted tarnished brass column, oil font, pierced brass gallery ring, etched milk-glass
    globe, clear glass chimney, knurled brass wick wheel (tagged with `grips` + `turn` control
    compatible with `planThermostatDial`), and a physical `argand_lamp` emitter.

    Globe and chimney cast no shadow so the enclosed flame shines freely across the room.
    """
    if opts is undefined:
        opts = Obj()
    initLevel = clamp((0 if opts.lit is False else 1) if nil(opts.level) else opts.level, 0, 1)
    name = uid("ParlorOilLamp", opts.name)
    g = seat(K.anchor(parent, name), opts)

    marbleTex = createHonedSlateTexture("#242328", "#3E3C42", 671, [1.0, 1.0])
    brassTex = createTarnishedBrassTexture(731)

    marbleMat = K.mat("#FFFFFF", 0.34, 0.04, Obj(name="oil_lamp_marble", map=marbleTex.map,
        roughnessMap=marbleTex.roughnessMap))
    brassMat = K.mat("#FFFFFF", 1.0, 0.78, Obj(name="oil_lamp_brass", map=brassTex.map,
        roughnessMap=brassTex.roughnessMap))
    globeMat = K.mat("#ECE2D0", 0.46, 0.0, Obj(name="oil_lamp_globe", emissive="#E9B56A",
        emissiveIntensity=0.16 + 0.68 * initLevel if initLevel > 0.001 else 0, transparent=True, opacity=0.80,
        unique=True))
    chimneyMat = K.m.fresnelGlass.clone()
    chimneyMat.name = "oil_lamp_chimney"
    chimneyMat.color.set("#E2E8EE")
    chimneyMat.opacity = 0.24
    chimneyMat.roughness = 0.08

    # 1. Stepped Dark Marble Base (0.13 x 0.13 x 0.035 m, 4 mm bevel).
    K.roundedBox(g, marbleMat, 0, 0.011, 0, 0.13, 0.022, 0.13, Obj(radius=0.004,
        segments=2)).name = f"{text(name)}.marblePlinth"
    K.roundedBox(g, marbleMat, 0, 0.0285, 0, 0.106, 0.013, 0.106, Obj(radius=0.003,
        segments=2)).name = f"{text(name)}.marbleStep"

    # 2. Turned Brass Foot & Fluted Brass Column (y = 0.035 .. 0.205 m).
    columnGeo = turnedGeometry(K, [[0, 0.035], [0.044, 0.035, None, 1], [0.044, 0.042, None, 1], [0.034, 0.052], [0.024,
        0.064], [0.0185, 0.072], [0.0175, 0.188], [0.024, 0.196], [0.035, 0.205], [0, 0.205]], 28)
    K.solid(K.mesh(g, columnGeo, brassMat)).name = f"{text(name)}.column"

    flutes = []
    fluteCount = 12
    for i in range(fluteCount):
        a = div(i, fluteCount) * TAU
        flutes.append(K.cyl(g, brassMat, cos(a) * 0.0185, 0.130, sin(a) * 0.0185, 0.0032, 0.122, 8))
    fuse(K, g, flutes, f"{text(name)}.flutes")

    # 3. Turned Brass Oil Font (y = 0.205 .. 0.268 m, r = 0.035 .. 0.075 m).
    fontGeo = turnedGeometry(K, [[0, 0.203], [0.035, 0.205, None, 1], [0.056, 0.216], [0.073, 0.232], [0.075, 0.244],
        [0.068, 0.256], [0.050, 0.266], [0.046, 0.268, None, 1], [0, 0.268]], 36)
    K.solid(K.mesh(g, fontGeo, brassMat)).name = f"{text(name)}.font"

    # 4. Pierced Brass Gallery Ring (y = 0.265 .. 0.310 m) & Central Argand Burner Tube.
    galleryLowerGeo = turnedGeometry(K, [[0, 0.265], [0.046, 0.265, None, 1], [0.055, 0.275], [0.057, 0.285, None, 1],
        [0.051, 0.285], [0.044, 0.276], [0, 0.276]], 32)
    K.solid(K.mesh(g, galleryLowerGeo, brassMat)).name = f"{text(name)}.galleryBase"

    galleryStruts = []
    strutCount = 12
    for i in range(strutCount):
        a = div(i, strutCount) * TAU
        galleryStruts.append(K.cyl(g, brassMat, cos(a) * 0.054, 0.294, sin(a) * 0.054, 0.0024, 0.024, 6))
    fuse(K, g, galleryStruts, f"{text(name)}.galleryStruts")

    galleryCrown = K.ring(g, brassMat, 0, 0.306, 0, 0.055, 0.0042, 32, 8)
    galleryCrown.name = f"{text(name)}.galleryCrown"

    burnerGeo = turnedGeometry(K, [[0, 0.272], [0.022, 0.272, None, 1], [0.019, 0.305], [0.012, 0.336, None, 1], [0,
        0.336]], 20)
    K.solid(K.mesh(g, burnerGeo, brassMat)).name = f"{text(name)}.burner"

    # 5. Etched Milk-Glass Globe (r = 0.085, scaleY = 0.86, centerY = 0.375 m, castShadow = false).
    globeCenterY = 0.375
    globeR = 0.085
    globeScaleY = 0.86
    globePts = []
    globeSegs = 20
    wallT = 0.004
    # Open-necked closed hollow shell profile (outer arc bottom->top, inner arc top->bottom).
    tStart = -0.96
    tEnd = 1.02
    for i in range(globeSegs + 1):
        a = lerp(tStart, tEnd, div(i, globeSegs))
        globePts.append([max(0.026, cos(a) * globeR), globeCenterY + sin(a) * globeR * globeScaleY])
    for i in range(globeSegs, -1, -1):
        a = lerp(tStart, tEnd, div(i, globeSegs))
        globePts.append([max(0.022, cos(a) * (globeR - wallT)), globeCenterY + sin(a) * (globeR - wallT) * globeScaleY])
    globeGeo = turnedGeometry(K, globePts, 36)
    globeMesh = K.solid(K.mesh(g, globeGeo, globeMat))
    globeMesh.name = f"{text(name)}.globe"
    globeMesh.castShadow = False
    globeMesh.userData.nxNoShadow = True
    globeMesh.userData.nxShadowSet = True
    globeMesh.userData.nxNoBake = True

    # 6. Clear Glass Chimney (r = 0.022 m, y = 0.44 .. 0.58 m, castShadow = false).
    chimPts = [[0.025, 0.440, None, 1], [0.026, 0.458], [0.022, 0.482], [0.022, 0.578], [0.0235, 0.580, None, 1],
        [0.0205, 0.580, None, 1], [0.0195, 0.578], [0.0195, 0.482], [0.023, 0.458], [0.022, 0.440, None, 1]]
    chimneyMesh = K.solid(K.mesh(g, turnedGeometry(K, chimPts, 28), chimneyMat))
    chimneyMesh.name = f"{text(name)}.chimney"
    chimneyMesh.castShadow = False
    chimneyMesh.userData.nxNoShadow = True
    chimneyMesh.userData.nxShadowSet = True

    # 7. Burner Stub Shaft & Rotating Knurled Brass Wick Wheel (r = 0.014, y = 0.285, x = 0.066 m).
    wheelY = 0.285
    wheelX = 0.066
    stub = K.cyl(g, brassMat, 0.051, wheelY, 0, 0.0036, 0.032, 10)
    stub.rotation.z = PI / 2
    stub.name = f"{text(name)}.wickShaft"

    wheelPivot = K.dynamic(g, f"{text(name)}.wickWheelPivot", wheelX, wheelY, 0)
    wheelDisc = K.cyl(wheelPivot, brassMat, 0, 0, 0, 0.014, 0.0052, 24)
    wheelDisc.rotation.z = PI / 2
    wheelDisc.name = f"{text(name)}.wickWheelDisc"
    knurls = []
    for i in range(18):
        a = div(i, 18) * TAU
        kn = K.cyl(wheelPivot, brassMat, 0, cos(a) * 0.0138, sin(a) * 0.0138, 0.0011, 0.0056, 6)
        kn.rotation.z = PI / 2
        knurls.append(kn)
    knurlMesh = fuse(K, wheelPivot, knurls, f"{text(name)}.wickWheelKnurls")
    knurlMesh.userData.nxNoBake = True
    wheelDisc.userData.nxNoBake = True

    # 8. Live Argand Flame Inside Milk-Glass Globe & Physical `argand_lamp` Emitter.
    flameAnchor = K.anchor(g, f"{text(name)}.flame", 0, 0.340, 0)
    flameBody = createFlameBody(K, flameAnchor, Obj(diameter=0.032, heatReleaseKw=0.24, tongues=3,
        seed=default(opts.seed, 11), name=f"{text(name)}.flameBody"))
    flameBody.mesh.scale.setScalar(0.30)
    flameBody.mesh.visible = initLevel > 0.001
    baseFlamePulse = flameBody.mesh.material.uniforms.uPulse.value

    currentLevel = initLevel
    currentWheelAngle = 0
    wheelTravel = PI

    def applyVisualLevel(lv, gain=1):
        active = lv > 0.001
        flameBody.mesh.visible = active
        globeMat.emissiveIntensity = clamp((0.16 + 0.68 * lv) * gain, 0, 1.15) if active else 0
        if active:
            flameBody.mesh.material.uniforms.uStretch.value = max(0.05, 0.45 + 0.85 * lv)
            flameBody.mesh.material.uniforms.uWidth.value = 0.72 + 0.34 * lv

    def drive(f, lv=undefined, glow=undefined, *_):
        v = clamp(default(lv, currentLevel), 0, 1.5)
        flameBody.drive(f, v, glow)
        active = v > 0.001
        flameBody.mesh.visible = active
        globeMat.emissiveIntensity = clamp((0.16 + 0.68 * v) * f.gain, 0, 1.15) if active else 0
    emitter = tagEmitter(g, Obj(id=f"{text(name)}.lampLight", source="argand_lamp", anchor=flameAnchor,
        lumens=default(opts.lumens, 100), priority=default(opts.priority, 90), group=default(opts.group, None),
        shadow=default(opts.shadow, None), state=Obj(on=initLevel > 0.001, level=initLevel),
        drive=drive)) if opts.emit is not False else None

    def setLevel(level, *_):
        nonlocal currentLevel
        currentLevel = clamp(level if is_finite(level) else 0, 0, 1)
        applyVisualLevel(currentLevel, 1)
        if emitter:
            emitter.state.on = currentLevel > 0.001
            emitter.state.level = currentLevel

    def setLit(on, *_):
        setLevel(1 if on else 0)

    def setTime(t, timeOpts=None, *_):
        setPeriodicFlameTime(flameBody, baseFlamePulse, t, default(get(timeOpts, "loopPeriod"), 0))

    def setWheelAngle(rad=undefined, *_):
        nonlocal currentWheelAngle
        currentWheelAngle = rad if is_finite(rad) else 0
        wheelPivot.rotation.x = currentWheelAngle

    applyVisualLevel(initLevel, 1)

    # 9. Prop Tag, Grip Anchor & Rotary Control Contract (compatible with `planThermostatDial`).
    wheelGripNode = gripAnchor(K, wheelPivot, f"{text(name)}.wheelGrip", 0, 0.012, 0, "writing_pinch")

    tagProp(g, merge(Obj(id=name, com="measured"), bodySpec(g, GOTHIC_STUDY_VARIANTS["lamp.parlor_oil_lamp"])))

    handleFrames = tagAnchors(g, Obj(grips=Obj(name="wickWheel", node=wheelPivot, at=[0, 0.012, 0], y=[0, 1, 0], z=[1,
        0, 0], radius=0.014, length=0.012, hands=1, role="operate", handPose="writing_pinch"),
        handle=Obj(name="wickWheel", node=wheelPivot, at=[0, 0.012, 0], x=[0, 0, -1], y=[0, 1, 0], z=[1, 0, 0],
        kind="knob", motion="turn", arm=0.012, min=-wheelTravel, max=wheelTravel, radius=0.014, length=0.012,
        returnTorque=None, handPose="writing_pinch"), ember=Obj(at=[0, 0.340, 0], y=[0, 1, 0], z=[0, 0, 1],
        radius=0.016))).handle

    wheelRest = restOf(g, handleFrames[0])
    for key in keys(wheelRest):
        freeze_data(at(wheelRest, key))
    operation = freeze_data(Obj(type="control", parts=freeze_data([freeze_data(Obj(id="wickWheel", frame="handle",
        index=0, set="setHandle", slot=None, handing=None, latch=None,
        handles=freeze_data([freeze_data(merge(Obj(index=0, side="both", lead="left", trail="right", sign=1,
        stand=freeze_data([0.38, 0, 0]), toward=freeze_data([-1, 0, 0])), wheelRest))]),
        joint=freeze_data(Obj(kind="turn", at=wheelRest.pivot, axis=freeze_data([1, 0, 0]))), push=None, edge=None,
        travel=wheelTravel, actuation=0.25, snap=False, stays=True, force=freeze_data([0.4, 1.8]),
        states=freeze_data([freeze_data(Obj({"name": "low", "from": -wheelTravel, "to": 0.25})),
        freeze_data(Obj({"name": "bright", "from": 0.25, "to": wheelTravel}))]), times=recommendedTimes("knobTurn")))]),
        sweep=freeze_data([]), gaze=freeze_data([freeze_data([0, 0.35, 0])])))

    return expose(g, Obj(setLevel=setLevel, setLit=setLit, setTime=setTime, setWheelAngle=setWheelAngle,
        setHandle=setWheelAngle, stateOf=lambda rad, *_: "bright" if rad >= 0.25 else "low"), Obj(flame=flameAnchor,
        wheel=wheelPivot, grip=wheelGripNode), Obj(width=0.17, depth=0.17, height=0.58, flameY=0.340, wheelPos=[wheelX,
        wheelY, 0], operation=operation, variantId="lamp.parlor_oil_lamp"))

# ── 8. Three-Branch Gothic Candelabrum (`mantel` | `floor`) ──────────────────
def createGothicCandelabrum(K, parent, opts=undefined):
    """Creates a three-branch Gothic Revival candelabrum in `mantel` (stem 0.26 m, turned brass base)
    or `floor` (stem 1.34 m, forged knops, tripod wrought-iron/brass base) variant.

    Swept ogee side arms visibly join the stem with drip pans & sockets; three staggered beeswax
    tapers with sculpted drips & subsurface top-30mm glow carry separate seeded flames sharing one
    pooled `beeswax_candle` emitter group (`shadow: false` by default).
    """
    if opts is undefined:
        opts = Obj()
    variant = "floor" if opts.variant == "floor" else "mantel"
    isFloor = variant == "floor"
    lit = opts.lit is not False
    seed = (29 if isFloor else 19) if nil(opts.seed) else opts.seed
    name = uid("GothicFloorCandelabrum" if isFloor else "GothicMantelCandelabrum", opts.name)
    g = seat(K.anchor(parent, name), opts)

    brassTex = createTarnishedBrassTexture(743 if isFloor else 739)
    waxEmissiveMap = createSubsurfaceWaxEmissiveMap()
    brassMat = K.mat("#FFFFFF", 1.0, 0.74, Obj(name="candelabrum_brass", map=brassTex.map,
        roughnessMap=brassTex.roughnessMap))
    ironMat = K.mat("#242224", 0.54, 0.68, Obj(name="candelabrum_iron"))
    waxMat = K.mat(opts.waxColor or "#E4D4AF", 0.48, 0.0, Obj(name="chamber_wax", emissive="#C98434",
        emissiveMap=waxEmissiveMap, emissiveIntensity=0.44 if lit else 0.0, unique=True))
    wickMat = K.mat("#1E1A18", 0.92, 0.0, Obj(name="chamber_wick"))

    stemH = 1.34 if isFloor else 0.26
    armReach = 0.15 if isFloor else 0.10
    centerRaise = 0.06
    bodyMat = ironMat if isFloor else brassMat

    # 1. Base & Turned Stem with Knops.
    if isFloor:
        # Tripod-footed forged base (r = 0.150 at floor to 0.120 collar, stem 1.34 m with two forged knops).
        hubGeo = turnedGeometry(K, [[0, 0.026], [0.056, 0.026, None, 1], [0.062, 0.048], [0.048, 0.092], [0.032, 0.140],
            [0.022, 0.200], [0.017, 0.490], [0.038, 0.525], [0.042, 0.545], [0.036, 0.568], [0.016, 0.596], [0.015,
            0.910], [0.034, 0.945], [0.038, 0.965], [0.032, 0.988], [0.015, 1.015], [0.015, stemH - 0.06], [0.026,
            stemH - 0.025], [0.022, stemH + centerRaise - 0.028], [0, stemH + centerRaise - 0.028]], 24)
        K.solid(K.mesh(g, hubGeo, ironMat)).name = f"{text(name)}.stem"

        # Weighted forged cast-iron lower base collar (r = 0.120 m) + tripod scrolled feet (r = 0.150 m) for > 12 deg tip stability.
        basePlinthGeo = turnedGeometry(K, [[0, 0.010], [0.120, 0.010, None, 1], [0.118, 0.032], [0.092, 0.056], [0.058,
            0.072], [0, 0.072]], 24)
        K.solid(K.mesh(g, basePlinthGeo, ironMat)).name = f"{text(name)}.basePlinth"

        # Three forged scrolled tripod legs planting flat paw pads at y = 0 (r = 0.150 m).
        for i in range(3):
            a = div(i, 3) * TAU + PI / 6
            ca = cos(a)
            sa = sin(a)
            legPts = [[ca * 0.028, 0.145, sa * 0.028], [ca * 0.074, 0.112, sa * 0.074], [ca * 0.126, 0.064, sa * 0.126],
                [ca * 0.150, 0.014, sa * 0.150]]
            legGeo = sweepGeometry(K, legPts, Obj(width=lambda u=undefined, *_: lerp(0.022, 0.016, u), thick=lambda u,
                *_: lerp(0.018, 0.014, u), side=[-sa, 0, ca], radial=8, tubular=14))
            K.solid(K.mesh(g, legGeo, ironMat)).name = f"{text(name)}.tripodLeg{i}"
            # Paw foot pad resting strictly flush on y = 0.
            K.cylOn(g, brassMat, ca * 0.148, 0, sa * 0.148, 0.018, 0.016, 12, 0.013).name = f"{text(name)}.tripodPad{i}"
        # Decorative tarnished brass collar rings framing the two forged knops.
        for ky in [0.545, 0.965]:
            K.ring(g, brassMat, 0, ky, 0, 0.039, 0.0045, 24, 8).name = f"{text(name)}.knopRing_{iround(ky * 100)}"
    else:
        # Turned tarnished brass mantel base (r = 0.075 bottom -> 0.060 step) & 0.26 m baluster stem.
        stemGeo = turnedGeometry(K, [[0, 0], [0.075, 0, None, 1], [0.075, 0.010, None, 1], [0.064, 0.020], [0.060,
            0.028, None, 1], [0.044, 0.042], [0.020, 0.068], [0.014, 0.112], [0.028, 0.138], [0.026, 0.156], [0.014,
            0.178], [0.015, stemH - 0.030], [0.024, stemH - 0.012], [0.016, stemH + centerRaise - 0.028], [0,
            stemH + centerRaise - 0.028]], 32)
        K.solid(K.mesh(g, stemGeo, brassMat)).name = f"{text(name)}.stem"

    # Helper for turned brass drip pan + candle socket cup at `(cx, cy, 0)`.
    def buildBobecheAndSocket(cx, cy, tag):
        cupGeo = turnedGeometry(K, [[0, cy - 0.008], [0.012, cy - 0.008, None, 1], [0.030, cy + 0.004], [0.034,
            cy + 0.010, None, 1], [0.029, cy + 0.011], [0.017, cy + 0.005], [0.0145, cy + 0.026], [0.017, cy + 0.032,
            None, 1], [0.012, cy + 0.032], [0.011, cy + 0.018], [0, cy + 0.018]], 24)
        K.solid(K.mesh(g, cupGeo, brassMat, cx, 0, 0)).name = f"{text(name)}.cup_{text(tag)}"
        return cy + 0.018

    # 2. Swept Ogee Side Arms Visibly Rooted Inside the Stem.
    armJoinY = stemH - (0.12 if isFloor else 0.08)
    sideCupY = stemH - 0.012
    centerCupY = stemH + centerRaise - 0.028

    for sx in [-1, 1]:
        armPts = [[0, armJoinY, 0], [sx * armReach * 0.34, armJoinY - 0.018, 0], [sx * armReach * 0.72,
            armJoinY + 0.010, 0], [sx * armReach * 0.98, sideCupY - 0.028, 0], [sx * armReach, sideCupY - 0.004, 0]]
        armGeo = sweepGeometry(K, armPts, Obj(width=lambda u=undefined, *_: lerp(0.012, 0.0085, u), thick=lambda u,
            *_: lerp(0.011, 0.0080, u), side=[0, 0, 1], radial=10, tubular=20))
        K.solid(K.mesh(g, armGeo, bodyMat)).name = f"{text(name)}.arm_{"L" if sx < 0 else "R"}"

    # 3. Three Staggered Subsurface-Glowing Beeswax Tapers & Separate Seeded Flames.
    leftSeatY = buildBobecheAndSocket(-armReach, sideCupY, "L")
    rightSeatY = buildBobecheAndSocket(armReach, sideCupY, "R")
    centerSeatY = buildBobecheAndSocket(0, centerCupY, "C")

    taperSpecs = [Obj(x=-armReach, y=leftSeatY, h=0.166, seed=seed + 1, tag="L"), Obj(x=0, y=centerSeatY, h=0.190,
        seed=seed + 2, tag="C"), Obj(x=armReach, y=rightSeatY, h=0.174, seed=seed + 3, tag="R")]

    tapers = [buildBeeswaxTaper(K, g, Obj(x=ts.x, y=ts.y, z=0, height=ts.h, radius=0.0105, waxMat=waxMat,
        wickMat=wickMat, seed=ts.seed, name=f"{text(name)}.taper{text(ts.tag)}", lit=lit,
        dripCount=4)) for ts in taperSpecs]

    # 4. One Shared Emitter Group (`3 x beeswax_candle`, `shadow: false` by default).
    groupId = f"{text(name)}.candles" if nil(opts.group) else opts.group
    priority = (58 if isFloor else 60) if nil(opts.priority) else opts.priority
    shadow = default(opts.shadow, False)
    def fn(tp, idx):
        def drive(f, level=undefined, glow=undefined, *_):
            tp.flameBody.drive(f, level, glow)
            if idx == 1:
                waxMat.emissiveIntensity = 0.32 + 0.16 * clamp(default(level, 1), 0,
                    1.5) if tp.flameBody.mesh.visible else 0.0
        return tagEmitter(g, Obj(id=f"{text(name)}.candleLight{text(idx)}", source="beeswax_candle",
            anchor=tp.flameAnchor, group=groupId, priority=priority, shadow=shadow, flicker=Obj(seed=seed + idx * 7
            + 3), state=Obj(on=lit, level=1 if lit else 0), drive=drive))
    emitters = map_with(tapers, fn) if opts.emit is not False else []

    def setLit(on, *_):
        active = bool(on)
        waxMat.emissiveIntensity = 0.44 if active else 0.0
        for i in range(len(tapers)):
            tapers[i].flameBody.mesh.visible = active
        for i in range(len(emitters)):
            emitters[i].state.on = active
            emitters[i].state.level = 1 if active else 0

    def setTime(t, timeOpts=None, *_):
        lp = default(get(timeOpts, "loopPeriod"), 0)
        for i in range(len(tapers)):
            setPeriodicFlameTime(tapers[i].flameBody, tapers[i].basePulse, t, lp)

    # 5. Physical Body & Anchor Contracts.
    variantId = "lamp.gothic_candelabrum_floor" if isFloor else "lamp.gothic_candelabrum_mantel"
    if isFloor:
        tagFurniture(g, merge(Obj(id=name, kind="lamp_stand", grounded=True, solids=[solidSpan("base", -0.15, 0.15, 0,
            0.15, -0.15, 0.15), solidSpan("stem", -0.045, 0.045, 0.15, stemH, -0.045, 0.045), solidSpan("arms",
            -armReach - 0.035, armReach + 0.035, stemH - 0.12, tapers[1].topY, -0.04, 0.04)]), bodySpec(g,
            GOTHIC_STUDY_VARIANTS[variantId])))
    else:
        tagProp(g, merge(Obj(id=name, com="measured"), bodySpec(g, GOTHIC_STUDY_VARIANTS[variantId])))

    tagAnchors(g, Obj(ember=Obj(at=[0, tapers[1].flameY, 0], y=[0, 1, 0], z=[0, 0, 1], radius=0.006)))

    return expose(g, Obj(setLit=setLit, setTime=setTime), Obj(flames=[tp.flameAnchor for tp in tapers],
        flame=tapers[1].flameAnchor), Obj(variant=variant, stemHeight=stemH, armReach=armReach, height=tapers[1].topY,
        flameY=tapers[1].flameY, variantId=variantId))

# ── 9. Hammered Brass Gothic Trefoil Wall Sconce ─────────────────────────────
def createGothicWallSconce(K, parent, opts=undefined):
    """Creates a Gothic Revival hammered tarnished brass trefoil wall sconce (`0.12 x 0.30 x 0.012 m`)
    with two visible wrought-iron wall rivets, a forged scrolled bracket reaching `0.12 m` forward,
    turned drip pan & socket, and one `0.15 m` subsurface-glowing beeswax taper + live flame.

    The hammered brass backplate carries ZERO emissive glow and is illuminated solely by its candle
    and room lighting. Back sits at `z = 0`, projecting into `+Z`, centred vertically at `y = 0`.
    """
    if opts is undefined:
        opts = Obj()
    lit = opts.lit is not False
    seed = default(opts.seed, 37)
    name = uid("GothicWallSconce", opts.name)
    g = seat(K.anchor(parent, name), opts)

    brassTex = createTarnishedBrassTexture(751)
    waxEmissiveMap = createSubsurfaceWaxEmissiveMap()
    # Plain metallic hammered brass material: ZERO emissive glow!
    brassMat = K.mat("#FFFFFF", 1.0, 0.76, Obj(name="sconce_brass", map=brassTex.map,
        roughnessMap=brassTex.roughnessMap, emissive="#000000", emissiveIntensity=0))
    ironMat = K.mat("#232123", 0.56, 0.68, Obj(name="sconce_iron"))
    waxMat = K.mat(opts.waxColor or "#E4D4AF", 0.48, 0.0, Obj(name="chamber_wax", emissive="#C98434",
        emissiveMap=waxEmissiveMap, emissiveIntensity=0.44 if lit else 0.0, unique=True))
    wickMat = K.mat("#1E1A18", 0.92, 0.0, Obj(name="chamber_wick"))

    # 1. Hammered Brass Gothic Trefoil Backplate (0.12 x 0.30 x 0.012 m, z = 0 .. 0.012).
    plateW = 0.12
    plateH = 0.30
    plateT = 0.012
    hw = plateW * 0.5
    hh = plateH * 0.5
    # Sculpted Gothic trefoil shield silhouette (upper trefoil crown, waisted sides, pointed finial foot).
    trefoilPts = [[0, -hh], [hw * 0.48, -hh * 0.80], [hw * 0.84, -hh * 0.44], [hw * 0.78, -hh * 0.08], [hw, hh * 0.24],
        [hw * 0.94, hh * 0.48], [hw * 0.62, hh * 0.62], [hw * 0.56, hh * 0.78], [hw * 0.28, hh * 0.94], [0, hh],
        [-hw * 0.28, hh * 0.94], [-hw * 0.56, hh * 0.78], [-hw * 0.62, hh * 0.62], [-hw * 0.94, hh * 0.48], [-hw,
        hh * 0.24], [-hw * 0.78, -hh * 0.08], [-hw * 0.84, -hh * 0.44], [-hw * 0.48, -hh * 0.80]]
    backplate = plate(K, g, brassMat, trefoilPts, 0, plateT, Obj(bevel=0.002))
    backplate.name = f"{text(name)}.backplate"

    # Raised central mounting boss & two visible domed wrought-iron wall rivets.
    K.roundedBox(g, brassMat, 0, -0.02, plateT + 0.003, 0.030, 0.068, 0.008, Obj(radius=0.002,
        segments=2)).name = f"{text(name)}.bracketBoss"
    for ry, tag in [[0.102, "Top"], [-0.104, "Bot"]]:
        K.solid(K.mesh(g, beadGeometry(0.0065, 0.0065, 0.0055, 10), ironMat, 0, ry,
            plateT + 0.0015)).name = f"{text(name)}.rivet{text(tag)}"

    # 2. Forged Scrolled Bracket Reaching 0.12 m Forward (+Z) + Drip Pan & Candle Socket.
    reachZ = 0.12
    panY = -0.038
    mainArmPts = [[0, -0.044, plateT - 0.002], [0, -0.072, 0.042], [0, -0.078, 0.086], [0, panY - 0.016,
        reachZ - 0.006], [0, panY, reachZ]]
    K.solid(K.mesh(g, sweepGeometry(K, mainArmPts, Obj(width=lambda u=undefined, *_: lerp(0.014, 0.0095, u),
        thick=lambda u, *_: lerp(0.011, 0.0085, u), side=[1, 0, 0], radial=8, tubular=18)),
        ironMat)).name = f"{text(name)}.bracketArm"

    # Forged upper scroll strut bracing the arm cleanly back to the plate.
    scrollPts = [[0, 0.004, plateT - 0.002], [0, -0.016, 0.042], [0, -0.056, 0.062], [0, -0.074, 0.080]]
    K.solid(K.mesh(g, sweepGeometry(K, scrollPts, Obj(width=0.008, thick=0.0065, side=[1, 0, 0], radial=6, tubular=12)),
        ironMat)).name = f"{text(name)}.bracketScroll"

    cupGeo = turnedGeometry(K, [[0, panY - 0.006], [0.012, panY - 0.006, None, 1], [0.031, panY + 0.005], [0.035,
        panY + 0.011, None, 1], [0.029, panY + 0.012], [0.017, panY + 0.006], [0.0145, panY + 0.026], [0.017,
        panY + 0.032, None, 1], [0.012, panY + 0.032], [0.011, panY + 0.018], [0, panY + 0.018]], 24)
    K.solid(K.mesh(g, cupGeo, brassMat, 0, 0, reachZ)).name = f"{text(name)}.dripPan"

    # 3. One 0.15 m Subsurface-Glowing Beeswax Taper & Live Flame.
    taper = buildBeeswaxTaper(K, g, Obj(x=0, y=panY + 0.018, z=reachZ, height=0.15, radius=0.0105, waxMat=waxMat,
        wickMat=wickMat, seed=seed, name=f"{text(name)}.taper", lit=lit, dripCount=5))

    # 4. Physical `beeswax_candle` Emitter (`shadow: false` by default).
    def drive(f, level=undefined, glow=undefined, *_):
        taper.flameBody.drive(f, level, glow)
        waxMat.emissiveIntensity = 0.32 + 0.16 * clamp(default(level, 1), 0,
            1.5) if taper.flameBody.mesh.visible else 0.0
    emitter = tagEmitter(g, Obj(id=f"{text(name)}.sconceLight", source="beeswax_candle", anchor=taper.flameAnchor,
        group=default(opts.group, None), priority=default(opts.priority, 50), shadow=default(opts.shadow, False),
        flicker=Obj(seed=seed + 5), state=Obj(on=lit, level=1 if lit else 0),
        drive=drive)) if opts.emit is not False else None

    def setLit(on, *_):
        active = bool(on)
        taper.flameBody.mesh.visible = active
        waxMat.emissiveIntensity = 0.44 if active else 0.0
        if emitter:
            emitter.state.on = active
            emitter.state.level = 1 if active else 0

    def setTime(t, timeOpts=None, *_):
        setPeriodicFlameTime(taper.flameBody, taper.basePulse, t, default(get(timeOpts, "loopPeriod"), 0))

    # 5. Wall-Mounted Prop & Ember Contracts.
    tagProp(g, merge(Obj(id=name, mounted=True, bottomY=-hh, com="measured"), bodySpec(g,
        GOTHIC_STUDY_VARIANTS["lamp.gothic_wall_sconce"])))

    tagAnchors(g, Obj(ember=Obj(at=[0, taper.flameY, reachZ], y=[0, 1, 0], z=[0, 0, 1], radius=0.004)))

    return expose(g, Obj(setLit=setLit, setTime=setTime), Obj(flame=taper.flameAnchor), Obj(width=plateW, height=plateH,
        depth=reachZ + 0.035, reach=reachZ, flameY=taper.flameY, variantId="lamp.gothic_wall_sconce"))

