# SPDX-License-Identifier: MIT
# Translated from src/library/ferry_surfaces.js. Do not edit.
"""Metre-space deck and roof finishes, shared by the three passenger ships.
Haliç yard records confirm timber decks, renewed stanchions and plating.
https://sehirhatlari.istanbul/tr/haberler/halic-tersanesi-bakimonarim-calismalari-baris-manco-vapuru-2005
https://www.arti.tc/pdf/6.pdf
Board widths, joints and local wear are illustrative.
"""
import math
from ..js import Map, Obj, Uint8Array, Uint8ClampedArray, assign, div, fill, irange, undefined
from ..core.math import hash2
from .streetscape.raster import noise, step

stock = Map()
W = 1024
H = 2048
boards = 1536
roof = 448

def fraction(x):
    return x - math.floor(x)

def dist(x, *_):
    return abs(fraction(x + 0.5) - 0.5)

# One atlas per class. Grain, black paying compound and the end joints
# are baked together so the narrow seams filter away at a distance.
def sheet(K, kind=undefined, *_):
    if not stock.has(K):
        stock.set(K, Map())
    cache = stock.get(K)
    if cache.has(kind):
        return cache.get(kind)
    commuter = kind == "kucuksu"
    classic = kind == "pasabahce"
    seed = 152 if commuter else 52 if classic else 73
    px = fill(Uint8ClampedArray(W * H * 4), 255)
    width = 0.108 if commuter else 0.134 if classic else 0.121
    for i in range(W):
        x = ((i + 0.5) / W - 0.5) * 14
        u = x / width
        index = math.floor(u)
        edge = dist(u)
        gum = 1 - step(0.008, 0.085, edge)
        pitch = 3.78 + hash2(index, 15, seed) * 1.78
        joint = hash2(index, 91, seed) * 0.54 + index * 0.378
        for j in range(boards):
            z = (j + 0.5) * 80 / boards
            end = div(z, pitch) + joint
            cut = 1 - step(0.002, 0.014, dist(end))
            tone = hash2(index, math.floor(end), seed) - 0.5
            fibre = 6.8 * math.sin(22 * u + 7 * noise(x * 6, z * 0.89, seed) + tone * 9)
            wear = noise(x * 1.41, z * 0.684, seed) - 0.5
            peg = 12 if abs(dist(end) - 0.013) < 0.005 and abs(edge - 0.216) < 0.066 else 0
            light = tone * 24 + wear * 13 + fibre + 9 * (hash2(i, j, seed) - 0.5) - 58 * gum - 44 * cut - peg
            k = (j * W + i) * 4
            px[k] = (145 if classic else 146 if commuter else 164) + light
            px[k + 1] = (107 if classic else 117 if commuter else 128) + light
            px[k + 2] = (77 if classic else 94 if commuter else 94) + light * 0.92
        for j in range(roof):
            # Soft streaks run down the camber to the drip edge. The joins in
            # the canopy over the upper terrace are also modelled in relief.
            z = (j + 0.5) / roof * 18
            damp = step(3.76, 5.25, abs(x)) * noise(x * 0.67, z * 5, seed)
            panel = hash2(math.floor(x / 0.8716), math.floor(z / 4.5), seed)
            light = 9 * (panel - 0.5) + 14 * (noise(x * 1.13, z * 0.85, seed) - 0.5) + 6 * (hash2(i, j,
                seed) - 0.5) - damp * 25 - 8 * (1 - step(0.001, 0.014, dist(z / 4.5)))
            k = ((boards + j) * W + i) * 4
            px[k] = 228 + light
            px[k + 1] = 229 + light
            px[k + 2] = 222 + light
    T = K.T
    map = T.DataTexture(Uint8Array(px.buffer), W, H)
    assign(map, Obj(colorSpace=T.SRGBColorSpace, anisotropy=8, generateMipmaps=True,
        minFilter=T.LinearMipmapLinearFilter, magFilter=T.LinearFilter, needsUpdate=True))
    cache.set(kind, map)
    return map

def deckFinish(K, kind):
    return K.mat("#FFFFFF", 0.694, 0.035, Obj(name="ferry.weatherDeck", map=sheet(K, kind), unique=True))

def dressSurface(mesh, canopy=False, centre=0):
    src = mesh.geometry.attributes
    p, uv = src.position, src.uv
    for i in irange(p.count):
        z = p.getZ(i) - centre
        uv.setXY(i, 0.5 + p.getX(i) / 14, (boards + roof * (0.5 + z / 18) if canopy else boards * (0.5 + z / 80)) / H)

# The double-ended ship batches decks, hull plating and the pilothouse.
# The slab builder emits a separate cap for each finish. Only the walking
# surfaces and the pilothouse roof need UVs. The hull uses a white swatch.
def dressShuttle(K, body, deckPaint, roofY):
    src = body.geometry.attributes
    p, uv, color = src.position, src.uv, src.color
    tint = K.T.Color(deckPaint)
    for i in irange(p.count):
        deck = abs(color.getX(i) - tint.r) + abs(color.getY(i) - tint.g) + abs(color.getZ(i) - tint.b) < 0.00001
        top = abs(p.getY(i) - roofY) < 0.001 and color.getZ(i) > 0.76
        if not deck and not top:
            uv.setXY(i, 0.5, 0.985)
            continue
        color.setXYZ(i, 1, 1, 1)
        uv.setXY(i, 0.5 + p.getX(i) / 14, (boards * (0.5 + p.getZ(i) / 80) if deck else boards + roof * (0.5 + p.getZ(i)
            / 18)) / H)
    body.material = K.mat("#ffffff", 0.58, 0.08, Obj(name="ferry.shuttlePlating", vertexColors=True, map=sheet(K,
        "kucuksu"), unique=True))

