# SPDX-License-Identifier: MIT
# Translated from src/library/karakoy_terminal.js. Do not edit.
"""Modern floating terminal. The shore hinge is at (0, deckY, 0).
+X runs along Rıhtım towards the port authority. +Z points out to sea.
Only the pontoon and vertical envelope are published dimensions.
"""
import math
from ..js import (Obj, RangeError, div, fields, freeze_data, index_of, irange, is_finite, is_integer, length, merge,
    text as js_text, undefined)
from .common import seat, expose, uid
from .seating.forms import board
from .arch.geometry import emit, loft
from .streetscape.atlas import createSheetAtlas
from .ferry_emblem import funnelMark
from .streetscape.lettering import fitText
from .roof_metal import createRoofMetal
from .karakoy_bookshop import buildKarakoyBookshop
from .karakoy_hall import buildKarakoyHall
from ..validation.spatial_tags import tagSurface

# Plan estimates, independent of the published pontoon dimensions. The
# enclosed café spans 10.13 m between its partitions (151 m²). The terrace
# clear of the outer rails is about 15.6 by 5.77 m (90 m²).
KARAKOY_PLAN = freeze_data(Obj(roofWidth=23.2, roofLength=72.6, roofCentre=40.5, wallAxis=7.55, insideWidth=14.9,
    shopStart=56.07, shopEnd=66.2, terraceEnd=72.026, terraceWidth=15.6))

KARAKOY_TERMINAL = freeze_data(Obj(length=81, width=27.6, mouldedDepth=3.5, roofHeight=7.5,
    source="https://sehirhatlari.istanbul/tr/iskeleler/karakoy-29"))
sides = [-1, 1]
pi = math.pi
graphite = "#30383D"
gold = "#F3B239"
ink = "#182C46"
ivory = "#F7F2DF"

def materials(K):
    def mat(c=undefined, r=undefined, m=undefined, *_):
        if r is undefined:
            r = 0.64
        if m is undefined:
            m = 0.11
        return K.mat(c, r, m)
    return Obj(sill=mat("#54585C"), skirt=mat("#383C40"), post=mat("#BBBFBB", 0.38, 0.42), housing=mat(graphite),
        grid=mat("#222B32"), grey=mat("#838587"), silver=mat("#AFB3B1", 0.34, 0.47), trim=mat("#606B70", 0.35, 0.46),
        green=mat("#475534"), dark=mat("#262D30"), tyre=mat("#232527", 0.94, 0), glass=K.mat("#385668", 0.18, 0.23,
        Obj(transparent=True, opacity=0.51, depthWrite=False)), light=K.mat("#F7EEDD", 0.32, 0.1,
        Obj(emissive="#FFF0C9", emissiveIntensity=0.56)), ochre=mat(gold), cedar=[K.mat(c, 0.74, 0.02,
        Obj(bumpMap=K.tex.oak, bumpScale=0.011)) for c in ["#904E37", "#A56349", "#A45B3E", "#91513C", "#9D583F"]],
        safety=mat("#D95329"), white=mat(ivory), deck=K.mat("#928D87", 0.93, 0.02, Obj(bumpMap=K.tex.plaster,
        bumpScale=0.026)))

def sign(atlas, parent=undefined, x=undefined, y=undefined, z=undefined, w=undefined, h=undefined, label=undefined,
        yaw=undefined, background=undefined, colour=undefined, sub=""):
    if yaw is undefined:
        yaw = pi
    if background is undefined:
        background = gold
    if colour is undefined:
        colour = ink
    g = atlas.anchor(parent, label, x, y, z, yaw)
    # Folded aluminium channel on a backplate. The smaller type and the
    # pressed emblems share the rail but stand proud of the enamel.
    rim = "#657076"
    inset = "#B6BAB4"
    atlas.box(g, graphite, 0, 0, -0.046, w - 0.012, h - 0.012, 0.122, Obj(metal=True))
    atlas.box(g, background, 0, 0, 0.016, w - 0.022, h - 0.023, 0.029)
    for d in sides:
        atlas.box(g, rim, 0, d * (h / 2 - 0.008), 0.008, w, 0.016, 0.074, Obj(metal=True))
        atlas.box(g, rim, d * (w / 2 - 0.008), 0, 0.009, 0.016, h - 0.016, 0.074, Obj(metal=True))
        for s in sides:
            atlas.rod(g, inset, [s * (w / 2 - 0.043), d * (h / 2 - 0.042), 0.031], [s * (w / 2 - 0.043),
                d * (h / 2 - 0.042), 0.043], 0.01, Obj(segs=8))

    def row(text=undefined, cap=undefined, mid=undefined, face=undefined, depth=undefined, *_):
        type_ = fitText(face, text, w - 0.146, Obj(cap=cap, tracking=0.061))
        top = math.inf
        bottom = -math.inf
        for path in type_.contours:
            for _, v, *_ in path:
                top = min(top, v)
                bottom = max(bottom, v)
        for glyph in type_.glyphs:
            if length(glyph.contours):
                atlas.cutOut(g, colour, glyph.contours, depth, Obj(x=-type_.width / 2, y=mid + (top + bottom) / 2,
                    z=0.031))

    if w < 1:
        if sub == "KİTAPÇISI":
            for s in sides:
                for n in [2, 1, 0]:
                    icon = atlas.anchor(g, "book", s * (0.074 + 0.036 * n), 0.206 - 0.023 * n, 0.044 - n * 0.004)
                    icon.rotation.z = s * 0.19
                    atlas.box(icon, "#56A8A8" if n else ivory, 0, 0, 0, 0.126, 0.191, 0.009)
        elif label == "ŞEHİR":
            def fn(sheet=undefined, *_):
                sheet.each(lambda *_: [247, 244, 233])
                funnelMark(sheet, 0.125, 0.119, 0.231)
            emblem = atlas.face(0.25, 0.238, fn, Obj(ppm=768))
            atlas.box(g, ivory, 0, 0.181, 0.041, 0.25, 0.238, 0.016, Obj(faces=Obj(pz=emblem)))
        else:
            for j in range(-3, 3 + 1):
                len_ = h * (0.261 - 0.037 * abs(j))
                atlas.box(g, colour, 0.039 * j, h * 0.146 + len_ / 2, 0.042, 0.022, len_, 0.016)
            atlas.box(g, colour, 0, h * 0.124, 0.042, 0.282, 0.021, 0.016)
        row(label, 0.125, -0.032 if sub else -0.092, "plate", 0.012)
        if sub:
            row(sub, 0.092, -0.192, "plate", 0.009)
    else:
        row(label, h * 0.52, 0.1 if sub else 0, "grotesque", 0.026)
        if sub:
            row(sub, 0.103, -0.157, "plate", 0.013)

def columns(K, g, m, *_):
    for sign in sides:
        for z in [5.6, 71.44]:
            for edge in [4.22, 7.64]:
                x = sign * edge
                K.cylOn(g, m.post, x, 0, z, 0.235, 4.97, 24)
                K.cylOn(g, m.trim, x, 0, z, 0.257, 0.09, 24)
                K.cylOn(g, m.trim, x, 4.9, z, 0.276, 0.079, 24)
                for dx, dz in [[-1.2, 0], [1.2, 0], [0, -1.26], [0, 1.26]]:
                    K.rod(g, m.post, [x, 4.88, z], [x + dx, 6.76, z + dz], 0.098, 16)
    for s in sides:
        for z in [11.1, 20.4, 27.2, 48.7, 55.3, 64.3]:
            K.cylOn(g, m.grey, s * 8.03, 0, z, 0.139, 6.74, 16)
            K.cylOn(g, m.trim, s * 8.03, 0, z, 0.166, 0.178, 16)

def canopy(K, g, m=undefined, seed=undefined, *_):
    width, depth, roofCentre = KARAKOY_PLAN.roofWidth, KARAKOY_PLAN.roofLength, KARAKOY_PLAN.roofCentre
    roof = K.group(g, 0, 0, roofCentre)
    zinc = createRoofMetal(K, Obj(width=width, depth=depth, seed=seed, finish="zinc"))
    w = width / 2
    d = depth / 2
    ridge = 0.14
    run = w - ridge
    hip = d - run
    def rim(a, b=undefined, h=undefined):
        return [[-a, h, -b], [a, h, -b], [a, h, b], [-a, h, b]]
    cap = emit(K, roof, zinc, loft([rim(w, d, 6.87), rim(w, d, 6.96), rim(ridge, hip, 7.5)]), Obj(name="zincHip"))
    src = cap.geometry.attributes
    position, uv = src.position, src.uv
    for i in irange(position.count):
        uv.setXY(i, div(position.getX(i), width) + 0.5, div(position.getZ(i), depth) + 0.5)
    K.box(roof, m.housing, 0, 6.8, 0, width - 0.08, 0.23, depth - 0.19)
    K.roundedBox(roof, m.trim, 0, 6.785, 0, width + 0.08, 0.287, depth + 0.1, Obj(radius=0.138, segments=5))
    fold = K.mat("#78858B", 0.54, 0.25)
    # Folded drip edge and sleeve joints terminate each gutter run.
    for side in sides:
        K.rod(roof, fold, [side * w, 6.841, -d], [side * w, 6.841, d], 0.079, 9)
        for bay in range(-9, 9 + 1):
            K.box(roof, m.silver, side * w, 6.844, bay * 3.82, 0.177, 0.185, 0.071)
    for i in range(-58, 58 + 1):
        z = i * 0.621
        span = min(run, d - abs(z))
        for s in sides:
            K.rod(roof, fold, [s * (w - 0.02), 6.977, z], [s * (w - span), 6.977 + div(span * 0.54, run), z], 0.022, 6)
    for i in range(-18, 18 + 1):
        x = i * 0.624
        span = min(run, w - abs(x))
        for s in sides:
            K.rod(roof, fold, [x, 6.977, s * (d - 0.02)], [x, 6.977 + div(span * 0.54, run), s * (d - span)], 0.022, 6)
    for i in range(-36, 36 + 1):
        K.box(roof, m.grid, i * 0.315, 6.658, 0, 0.043, 0.066, depth - 0.39)
    for i in range(-17, 17 + 1):
        K.box(roof, m.grid, 0, 6.646, i * 2.06, width - 0.39, 0.089, 0.043)
    for s in sides:
        for i in range(-11, 11 + 1):
            K.box(roof, m.light, s * (w - 1.38), 6.605, i * 3.21, 0.084, 0.046, 1.65)
    for s in sides:
        for u in sides:
            K.rod(roof, m.trim, [u * ridge, 7.51, s * hip], [u * (w - 0.03), 6.966, s * (d - 0.02)], 0.037)
    K.rod(roof, m.silver, [0, 7.53, -hip], [0, 7.53, hip], 0.092)
    K.box(roof, m.housing, 0, 7.43, -23.8, 4.7, 0.41, 3.1)
    for x in [-1.5, 0, 1.5]:
        K.box(roof, m.grey, x, 7.76, -23.81, 1.41, 0.365, 2.73)
        for j in range(-5, 5 + 1):
            K.box(roof, m.trim, x, 7.96, -23.81 + j * 0.226, 1.29, 0.04, 0.091)

def front(K, g=undefined, m=undefined, atlas=undefined):
    for s in sides:
        # Two shorter cabinets flank the original clear entrance. Retain full
        # door, mullion and grip sizes while narrowing the cladding and fascia.
        x = 6.01 * s
        K.box(g, m.housing, x, 3.306, 6.07, 3.068, 6.59, 0.18)
        K.box(g, m.dark, 4.48 * s, 3.28, 9.04, 0.133, 6.56, 6.19)
        for j in range(32):
            y = 0.118 + j * 0.203
            if y > 3.4:
                for d in sides:
                    K.box(g, m.cedar[(j * j + 2) % 5], x + d * 1.065, y, 5.954, 0.908, 0.195, 0.083)
            else:
                K.box(g, m.cedar[(j + 1) % 5], x, y, 5.954, 3.034, 0.197, 0.083)
            if y > 2.3:
                K.box(g, m.cedar[(j + 2) % 5], s * 4.391, y, 9.11, 0.074, 0.199, 6.119)
        for i in range(35):
            K.box(g, m.trim, x, 3.53 + 0.084 * i, 5.923, 1.14, 0.043, 0.113).rotation.x = 0.26
        for f in sides:
            K.box(g, m.housing, x + f * 1.283, 3.62, 5.831, 0.414, 0.145, 0.29)
            K.box(g, m.light, x + f * 1.283, 3.574, 5.682, 0.326, 0.082, 0.025)
        sign(atlas, g, x, 3.015, 5.805, 1.94, 0.672, "KARAKÖY İSKELESİ", pi, gold, ink, "KARAKÖY PIER")
        sign(atlas, g, x + 1.256, 3.015, 5.806, 0.564, 0.672, "ŞEHİR", pi, ivory, "#72453A", "HATLARI")
        sign(atlas, g, x - 1.256, 3.015, 5.806, 0.564, 0.672, "İSTANBUL", pi, "#2C4272", ivory, "BÜYÜKŞEHİR")
        sign(atlas, g, s * 7.137, 1.98, 5.806, 0.693, 0.729, "İSTANBUL", pi, "#2B4878", ivory, "KİTAPÇISI")
        K.box(g, m.trim, x, 1.282, 5.839, 1.478, 2.564, 0.213)
        for d in sides:
            K.box(g, m.grid, x + d * 0.344, 1.279, 5.717, 0.646, 2.422, 0.04)
            K.box(g, m.glass if s > 0 else K.mat("#528697"), x + d * 0.344, 1.518, 5.681, 0.594, 1.796, 0.041)
            K.box(g, m.silver, x + d * 0.344, 1.055, 5.648, 0.348, 0.039, 0.051)
        K.box(g, m.white, s * 4.899, 1.45, 5.845, 0.658, 1.157, 0.086)
        for j in range(8):
            K.box(g, m.trim if j % 3 else m.ochre, s * 4.899, 1.89 - j * 0.113, 5.79, 0.545, 0.025, 0.023)
    K.box(g, m.silver, 0, 6.295, 5.951, 9.07, 0.068, 0.088)

def cheeks(K, g, m, atlas):
    for s in sides:
        wall = K.group(g, s * KARAKOY_PLAN.wallAxis, 0, 0)
        wall.rotation.y = s * pi / 2
        def slab(material, a, b=undefined, y=undefined, h=undefined, depth=0.17, lift=0, *_):
            return K.box(wall, material, -s * (a + b) / 2, y, lift, b - a, h, depth)
        # Steel gate bays alternate with banded opaque sections. No hidden
        # wall crosses the actual passenger openings.
        for a, b in [[6, 19.6], [55.4, 66.2]]:
            slab(m.housing, a, b, 1.62, 3.24)
            for i in range(16):
                slab(m.cedar[(i + 2) % 5], a, b, 0.101 + 0.201 * i, 0.194, 0.068, 0.108)
            zs = [9.88, 13.91] if a == 6 else [59.3, 63.15]
            holes = [[[-s * z + 0.87 * math.cos(j * pi / 24), 5.07 + 0.87 * math.sin(j * pi / 24)] for j in range(48)]
                for z in zs]
            board(K, wall, m.cedar[1], [[-s * a, 3.54], [-s * b, 3.54], [-s * b, 6.64], [-s * a, 6.64]], 0, 0.157,
                holes)
            for z in zs:
                x = -s * z
                board(K, wall, m.grey, [[x - 1.13, 3.95], [x + 1.13, 3.95], [x + 1.13, 6.19], [x - 1.13, 6.19]], 0.097,
                    0.08, [holes[index_of(zs, z)]])
                K.cyl(wall, m.glass, x, 5.07, 0, 0.868, 0.044, 48).rotation.x = pi / 2
                K.ring(wall, m.silver, x, 5.07, 0.143, 0.87, 0.047, 56, 8).rotation.x = 0
                K.ring(wall, m.trim, x, 5.07, 0.131, 0.942, 0.021, 56, 8).rotation.x = 0
            for z in [a + 0.04, b - 0.04]:
                slab(m.trim, z - 0.085, z + 0.085, 3.29, 6.54, 0.265)
        slab(m.trim, 19.6, 55.4, 4.99, 2.962)
        for i in range(26):
            slab(m.silver, 19.6, 55.4, 3.707 + i * 0.109, 0.046, 0.146, 0.153).rotation.x = 0.31
        for i in range(23 + 1):
            z = 19.6 + i * 35.8 / 23
            slab(m.post, z - 0.024, z + 0.024, 5.028, 2.92, 0.285, 0.119)
        bays = [22.8, 30.15, 37.5, 44.85, 52.2]
        last = 19.6
        for z in [*bays, 56.89]:
            a = last
            b = z - 1.49
            if b > a + 0.001:
                for i in range(8):
                    slab(m.sill if i % 2 else m.grey, a, b, 0.2 + 0.404 * i, 0.403, 0.21)
                for u in [a + 0.121, b - 0.121]:
                    slab(m.trim, u - 0.089, u + 0.089, 1.613, 3.226, 0.294)
                if b - a > 2.7:
                    x = -s * (a + b) / 2
                    K.ring(wall, m.safety, x, 1.443, 0.217, 0.303, 0.066, 36, 9).rotation.x = 0
                    for i in range(4):
                        K.rod(wall, m.white, [x + 0.3 * math.sin(i * pi / 2 - 0.107),
                            1.443 + 0.3 * math.cos(i * pi / 2 - 0.107), 0.217], [x + 0.3 * math.sin(i * pi / 2 + 0.107),
                            1.443 + 0.3 * math.cos(i * pi / 2 + 0.107), 0.217], 0.068, 9)
            if z < 55.4:
                slab(m.grid, z - 1.49, z + 1.49, 2.883, 0.723, 0.27)
                for d in sides:
                    u = z + 1.336 * d
                    slab(m.glass, u - 0.144, u + 0.144, 1.271, 2.455, 0.053)
                    slab(m.silver, u - 0.025, u + 0.025, 1.241, 2.482, 0.098)
                for i in range(3):
                    slab(m.light if i == 1 else m.trim, z - 0.758, z + 0.758, 2.742 + i * 0.091, 0.032, 0.025, 0.154)
            last = z + 1.49
        slab(m.sill, 6, 66.2, 3.38, 0.38, 0.49, 0.055)
        sign(atlas, wall, -s * 37.5, 3.411, 0.359, 4.64, 0.594, "KARAKÖY", 0)
        for d in sides:
            sign(atlas, wall, -s * 37.5 + 2.733 * d, 3.411, 0.359, 0.821, 0.594, "İSTANBUL", 0, ink if d > 0 else ivory,
                ivory if d > 0 else ink)

def stairs(K, g, m):
    # A full-size flight behind the east cabinet. The slab is cut away
    # for the stair, leaving a level connection to the upper landing.
    for j in range(21):
        y = (j + 1) * 3.54 / 21
        K.boxOn(g, m.grey, 5.97, 0, 11.134 + j * 0.282, 1.946, y, 0.282)
        K.box(g, m.silver, 5.97, y, 11.023 + j * 0.282, 1.958, 0.014, 0.054)
        if j % 4 == 0:
            for d in sides:
                K.cylOn(g, m.trim, 5.97 + d * 0.934, y, 11.134 + j * 0.282, 0.023, 0.94)
    for d in sides:
        K.rod(g, m.silver, [5.97 + d * 0.934, 1.1, 11.11], [5.97 + d * 0.934, 4.49, 16.82], 0.041)
    K.box(g, m.housing, 0, 3.414, 36.509, 15.1, 0.252, 39.01)
    K.box(g, m.housing, -1.315, 3.414, 14.506, 12.47, 0.252, 5)
    K.box(g, m.housing, 7.291, 3.414, 14.506, 0.518, 0.252, 5)
    K.box(g, m.housing, 0, 3.414, 61.105, 15.1, 0.252, 10.19)
    K.box(g, m.housing, 0, 3.414, 69.155, 15.81, 0.252, 5.92)

def pontoon(K, g, m, atlas):
    K.roundedBox(g, m.skirt, 0, -1.8, 40.5, 27.6, 3.4, 81, Obj(radius=0.22, segments=3))
    floor = K.box(g, m.deck, 0, -0.056, 40.5, 27.58, 0.112, 80.98)
    K.applyAssemblyUVs(floor, g)
    for j in range(1, 27):
        K.box(g, m.sill, 0, 0.0004, 3 * j, 27.2, 0.001, 0.014)
    for i in range(-4, 4 + 1):
        K.box(g, m.sill, i * 3.02, 0.0004, 40.5, 0.014, 0.001, 80.89)
    K.box(g, m.green, 0, -1.365, 40.5, 27.62, 0.147, 80.91)
    K.box(g, m.sill, 0, 3.346, 72.079, 15.84, 0.374, 0.21)
    sign(atlas, g, 0, 3.385, 72.239, 4.56, 0.615, "KARAKÖY", 0)
    for s in sides:
        K.box(g, m.trim, s * 13.66, -0.089, 40.5, 0.218, 0.181, 80.94)
        for i in range(10):
            z = 6.7 + i * 7.35
            K.box(g, m.white, s * 11.3, 0.006, z, 4.42, 0.009, 0.077)
            K.box(g, m.ochre, s * 13.32, 0.006, z + 0.143, 0.103, 0.01, 6.92)
            x = s * 12.962
            K.cylOn(g, m.dark, x, 0, z, 0.14, 0.394, 14)
            K.cylOn(g, m.dark, x, 0.394, z, 0.201, 0.083, 16)
            K.box(g, m.trim, x, 0.023, z, 0.59, 0.046, 0.455)
        for i in range(6):
            x = s * (1.103 + i * 2.212)
            K.ring(g, m.tyre, x, -0.855, 81, 0.789, 0.253, 28, 8).rotation.x = 0
        for i in range(4):
            K.ring(g, m.tyre, s * 13.77, -0.723, 79.71 - i * 1.621, 0.585, 0.198, 24, 8).rotation.set(0, pi / 2, 0)
        for z in [6.5, 25, 50, 71]:
            x = s * 12.418
            K.cylOn(g, m.ochre, x, 0, z, 0.066, 3.43, 12)
            K.rod(g, m.ochre, [x, 3.12, z], [x + s * 0.615, 3.618, z], 0.055)
            K.box(g, m.grid, x + s * 0.64, 3.65, z, 0.51, 0.105, 0.32)
            K.box(g, m.light, x + s * 0.64, 3.59, z, 0.478, 0.034, 0.294)
        for j in range(44):
            K.cylOn(g, m.dark, s * 12.725, 0, j * 0.232, 0.022, 1.28, 8)
        for h in [0.103, 1.24]:
            K.box(g, m.dark, s * 12.725, h, 5, 0.06, 0.051, 10.063)
        K.box(g, m.glass, s * 4.323, 1.545, 66.1, 6.334, 3.09, 0.088)
        for j in range(6):
            K.box(g, m.trim, s * (1.14 + j * 1.26), 1.554, 66.13, 0.096, 3.11, 0.16)

def createKarakoyTerminal(K, parent, opts=undefined):
    if opts is undefined:
        opts = Obj()
    deckY, seed = fields(opts, deckY=1.45, seed=155)
    if not is_finite(deckY) or not is_integer(seed):
        raise RangeError("Expected a finite deck level and integer seed")
    root = seat(K.anchor(parent, uid("KarakoyTerminal", opts.name)), opts)
    deck = K.anchor(root, "passengerDeck", 0, deckY, 0)
    upper = K.anchor(deck, "upperDeck", 0, 3.54, 0)
    structure = K.group(deck)
    atlas = createSheetAtlas(K)
    m = materials(K)
    pontoon(K, structure, m, atlas)
    front(K, structure, m, atlas)
    columns(K, structure, m)
    stairs(K, structure, m)
    cheeks(K, structure, m, atlas)
    canopy(K, structure, m, seed)
    atlas.finish()
    K.applyShadowDefaults(structure)
    K.bakeStaticGroup(structure)
    hall = buildKarakoyHall(K, deck)
    shop = buildKarakoyBookshop(K, upper)
    west = K.anchor(deck, "westLanding", -13.8, 0, 37.5)
    east = K.anchor(deck, "eastLanding", 13.8, 0, 37.5)
    entrance = K.anchor(deck, "entrance", 0, 0, 6)
    tagSurface(root, Obj(id=js_text(root.name) + ".deck", type="floor", topY=deckY, rect=Obj(minX=-13.8, maxX=13.8,
        minZ=0, maxZ=81)))
    return expose(root, Obj(), merge(Obj(deck=deck, upper=upper, west=west, east=east, entrance=entrance, hall=hall,
        shop=shop), hall.userData.anchors), merge(KARAKOY_TERMINAL, plan=KARAKOY_PLAN, deckY=deckY))

