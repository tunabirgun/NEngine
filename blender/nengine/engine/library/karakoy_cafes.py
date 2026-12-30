# SPDX-License-Identifier: MIT
# Translated from src/library/karakoy_cafes.js. Do not edit.
"""Rıhtım Caddesi facing the pier. Metres, east along +X, sea along +Z."""
import math
from ..js import (Obj, Uint8Array, at as js_at, default, div, fields, fill, irange, iround, length as js_length, merge,
    nil, pairs, power, rem, sign as js_sign, take, text as js_text, truthy, undefined)
from .arch.geometry import (archRing, bar, beam, blockOn, concat, emit, loft, plate, profileX, scatter, slab, sweep,
    turned, wallPieces)
from .karakoy_interiors import furnishShop, roomDepth
from .arch.rules import archCurve
from .streetscape.atlas import createSheetAtlas
from .streetscape.emblems import drawEmblem
from .streetscape.lettering import fitText
from .streetscape.raster import move, rectPath

sides = [-1, 1]

def count(n, fn, *_):
    return [fn(i) for i in irange(n)]
cream = "#FFF6DC"
blue = "#174896"
cobalt = "#0662C2"
wine = "#842D39"
ink = "#28282A"

# West lot line, depth, upper floors, pitch, wall finish and shop valance.
# The first three plots fix the scale. The smaller shops share the remaining 38.4 m.
lots = [["han", -4.6, 14.3, 4, 3.62, "ivory"], ["iskele", -9.2, 12.2, 3, 3.22, "ivory", "İSKELE", ink, "condensed"],
    ["afrodit", -15.6, 14.6, 5, 3.04, "cement", "BALIK VE IZGARA", blue, "slab"], ["mare", -19.5, 11.7, 1, 3.62,
    "umber", "MARE KARAKÖY", "#EAB934", "fatserif"], ["derya", -23.8, 13.5, 4, 3.16, "white", "DERYA KAFETERYA", wine,
    "script"], ["odessa", -29.2, 13.1, 4, 3.01, "cement", "KARAKÖY BALIK DÜRÜM", cobalt, "slab"], ["sinova", -34.9,
    15.1, 5, 3.14, "slate", "BY SİNOVA", "#555353", "roman"], ["kilciksiz", -39, 12.4, 3, 3.35, "sand",
    "kılçıksız balık", cobalt, "script"], ["eczane", -42.2, 13.7, 5, 3.11, "rose", "ECZANE", "#9F2436", "grotesque"],
    ["olimpiyat", -46.4, 13.7, 5, 3.11, "rose", "OLİMPİYAT RESTAURANT", blue, "condensed"], ["espresso", -49.9, 14.3, 3,
    3.29, "umber", "ESPRESSOLAB", ink, "geometric"], ["mado", -54, 14.3, 3, 3.29, "sand", "MADO", "#B82935", "roman"]]

def finishes(K):
    def paint(name, color=undefined, roughness=0.8, metalness=undefined, opts=undefined):
        if metalness is undefined:
            metalness = 0
        if opts is undefined:
            opts = Obj()
        return K.mat(color, roughness, metalness, merge(Obj(name="rihtim." + js_text(name)), opts))
    # Share the grain across tints. Keep the metre projection on both returns and reveals.
    def finishMap(kind, span):
        sheet = Sheet(span, span, div(256, span))
        sheet.each(surfaceMaterial(kind, Obj(tone="#F5F5F5", seed=71)))
        map = K.T.DataTexture(Uint8Array(sheet.data.buffer), sheet.W, sheet.H)
        map.wrapS = map.wrapT = K.T.RepeatWrapping
        map.repeat.set(div(1, span), div(1, span))
        map.colorSpace = K.T.SRGBColorSpace
        map.magFilter = K.T.LinearFilter
        map.minFilter = K.T.LinearMipmapLinearFilter
        map.generateMipmaps = map.needsUpdate = True
        return map
    lime = Obj(map=finishMap("concrete", 3.65), bumpMap=K.tex.plaster, bumpScale=0.017)
    def render(name, tint=undefined):
        return paint(name, tint, 0.89, 0, lime)
    return Obj(ivory=render("ivory", "#F3EADA"), white=render("whitewash", "#FFFBF2"), stone=paint("cutStone",
        "#D3CABC", 0.85, 0, merge(lime, normalMap=K.tex.travertineNormal)), cement=render("concrete", "#BDB9AC"),
        rose=render("rose", "#D89F91"), sand=render("sand", "#E2CDA7"), umber=paint("umber", "#865E46", 0.69, 0,
        Obj(map=finishMap("timber", 2.56))), slate=paint("slate", "#48565D"), lace=paint("lace", "#FFF4DE", 0.92, 0,
        Obj(map=K.tex.linen, emissive=0xECD9BD, emissiveIntensity=0.16)), sage=paint("sage", "#72958C", 0.65),
        oxblood=paint("lacquer", "#902F36", 0.34), amber=paint("lamplitWall", "#EDC89D", 0.88, 0, Obj(emissive=0xFFC47D,
        emissiveIntensity=0.36)), dusk=paint("shadedWall", "#697D88", 0.91, 0, Obj(emissive=0x82969F,
        emissiveIntensity=0.18)), windows=paint("windowGlass", "#8AB2C4", 0.14, 0.25, Obj(transparent=True,
        opacity=0.135, depthWrite=False)), smoked=paint("curtainWall", "#447C9B", 0.1, 0.42, Obj(transparent=True,
        opacity=0.218, depthWrite=False)), black=paint("charcoal", ink, 0.57), shade=paint("shadow", "#19191B"),
        wood=paint("joinery", "#55362B", 0.42), teal=paint("faience", "#167C89", 0.27), gold=paint("gilt", "#C7A363",
        0.36, 0.47), iron=paint("iron", "#282930", 0.45, 0.43), tile=paint("pantile", "#AA5039"), ridge=paint("ridge",
        "#CE7352"), pane=paint("sashGlass", "#34434E", 0.17, 0.22), sky=paint("sky", "#586975", 0.22, 0.16),
        dark=paint("interior", "#242A31", 0.32, 0.11), mirror=paint("blueGlass", "#477B93", 0.16, 0.41),
        leaf=paint("leaves", "#3A573A"), bud=paint("geranium", "#D34941"), sapphire=paint("signBlue", cobalt, 0.41),
        enamel=paint("enamel", "#F2EFE3", 0.25), saffron=paint("wafer", "#DB9B4E"), pink=paint("strawberry", "#E89D8D"),
        glass=paint("displayGlass", "#ACC2C9", 0.14, 0.15, Obj(transparent=True, opacity=0.14, depthWrite=False)),
        globe=paint("opal", "#FFE7B4", 0.47, 0, Obj(emissive=0xF1B366, emissiveIntensity=0.34)))

def building(K, root, atlas, m, spec, east):
    id, west, depth, floors, pitch, color, title, cloth, face = take(spec, 9)
    w = east - west
    g = K.anchor(root, id, (west + east) / 2)
    base = 4.28 if id == "han" else 3.95
    h = base + floors * pitch
    wall = m[color]
    back = 3.16
    core = depth - back
    K.boxOn(g, wall, 0, base, -(core + back) / 2, w, h - base, core - back).name = "upperFloors"
    for side in [g, K.anchor(g, "laneRooms", 0, 0, -depth)]:
        if side != g:
            side.rotation.y = math.pi
        for s in sides:
            K.boxOn(side, wall, s * (w / 2 - 0.065), base, -(back + 0.18) / 2, 0.13, h - base, back - 0.18)
        for f in irange(floors):
            level = K.anchor(side, "furnishedFloor", 0, base + f * pitch)
            K.boxOn(level, K.m.walnut, 0, 0, -(back + 0.15) / 2, w - 0.25, 0.08, back - 0.15)
            upperRoom(K, level, m, w, pitch, id, f, back, side != g)
    room = 1.6 if id == "han" else roomDepth(id)
    K.boxOn(g, wall, 0, 0, -(depth + room) / 2, w, base, depth - room).name = "shopBlock"
    K.boxOn(g, wall, 0, base - 0.24, -room / 2, w, 0.24, room)
    for s in sides:
        K.boxOn(g, wall, s * (w / 2 - 0.09), 0, -room / 2, 0.18, base - 0.24, room)
    return Obj(K=K, g=g, m=m, atlas=atlas, id=id, w=w, depth=depth, floors=floors, pitch=pitch, wall=wall, base=base,
        h=h, title=title, cloth=cloth, face=face)

def buildKarakoyCafes(K, parent):
    """Builds and batches just the row of buildings, including the shop terraces."""
    root = K.anchor(parent, "karakoyCafes")
    atlas = createSheetAtlas(K)
    m = finishes(K)
    east = 12.4
    root.userData.rooms = []
    for lot in lots:
        b = building(K, root, atlas, m, lot, east)
        if b.id == "han":
            hanFront(b)
            tiledRoof(b)
        else:
            upperFloors(b)
            root.userData.rooms.append(shop(b))
            terrace(b)
        laneFront(b)
        east = lot[1]
    atlas.finish()
    K.applyShadowDefaults(root)
    K.bakeStaticGroup(root)
    return root

# Wrought rails. The outer balconies of the han bow both in plan and at the knees.
def balcony(b, x, y, width, depth, opts=undefined):
    bowed, gilt, plain = fields(opts, bowed=False, gilt=False, plain=False)
    K, g, m = b.K, b.g, b.m
    bay = K.anchor(g, "balcony", x, y)
    r = width / 2 - 0.065
    def face(u, *_):
        return depth - 0.065 + (0.2 * (1 - u * u) if bowed else 0)
    def line(n, *_):
        return count(n + 1, lambda i: [r * (div(2 * i, n) - 1), face(div(2 * i, n) - 1)])
    edge = [[-r, 0], *line(12 if bowed else 1), [r, 0]]
    def deck(extra, *_):
        def fn(item):
            u, z = take(item, 2)
            return [u * (1 + div(extra, r)), z + extra if z else -0.08]
        return [fn(v) for v in edge]
    emit(K, bay, m.stone, slab(deck(0.038), -0.18, -0.046), Obj(name="balconyBed"))
    emit(K, bay, m.white, slab(deck(0.065), -0.061, 0), Obj(name="dripEdge"))
    rail = m.gold if gilt else m.iron
    rails = []
    posts = []
    curls = []
    for h, t in [[0.1, 0.018], [0.84, 0.016], [0.99, 0.029]]:
        section = [[-t, -t], [t, -t], [t, t], [-t, t]]
        rails.append(sweep([[u, h, z] for u, z, *_ in edge], section, [0, 1, 0]))
    n = 2 * iround(width / (0.35 if plain else 0.43))
    for i, (u, z, *_) in enumerate(line(n)):
        t = 0.012 if truthy(rem(i, 4)) else 0.021
        if bowed:
            levels = [[0, 0], [0.11, 0.04], [0.27, 0.135], [0.39, 0.125], [0.63, 0.032], [0.83, 0], [0.99, 0]]
            posts.append(sweep([[u + div(0.33 * d * u, r), v, z + d] for v, d in levels], [[-t, -t], [t, -t], [t, t],
                [-t, t]], [1, 0, 0]))
        else:
            posts.append(blockOn(u, 0, z, 2 * t, 0.99, 2 * t))
        if rem(i, 2) == 0:
            posts.append(blockOn(u, 0.88, z, 0.075, 0.071, 0.075))
            if not plain:
                posts.append(blockOn(u, 0.97, z, 0.045, 0.074, 0.045))
        if plain or rem(i, 2) == 0:
            continue
        # Paired S-scrolls with a turned-in tip between the stanchions.
        for s in sides:
            path = [[0.066, 0.22], [0.119, 0.19], [0.159, 0.234], [0.151, 0.31], [0.024, 0.465], [0.019, 0.54], [0.142,
                0.655], [0.16, 0.731], [0.119, 0.786], [0.056, 0.776], [0.06, 0.718]]
            curls.append(sweep([[u + s * a, v, z + (0.142 * math.sin((0.85 - v) * 2.64) if bowed else 0.012)] for a,
                v in path], [[-0.009, -0.012], [0.009, -0.012], [0.009, 0.012], [-0.009, 0.012]], [0, 0, 1]))
    for s_2 in sides:
        steps = math.ceil(face(1) / 0.17)
        for j in range(steps):
            posts.append(blockOn(s_2 * r, 0, div(face(1) * j, steps), 0.025, 0.99, 0.025))
        if bowed:
            a = s_2 * (r - 0.24)
            emit(K, bay, m.ivory, profileX([[0, -0.16], [0.72, -0.16], [0.69, -0.26], [0.53, -0.28], [0.46, -0.39],
                [0.28, -0.43], [0.2, -0.61], [0, -0.68]], 0.19, a))
            K.box(bay, m.white, a, -0.24, 0.37, 0.28, 0.095, 0.77)
    emit(K, bay, rail, concat(*posts), Obj(name="balusters"))
    emit(K, bay, rail, concat(*rails), Obj(name="handrails"))
    if len(curls):
        emit(K, bay, rail, concat(*curls), Obj(name="scrollwork"))

# Intersect each line x = k + slope*y with the sampled arch and its chord.
# Both families stop at the actual reveal, even on the pointed heads.
def fanlight(K, g, m, arc, y):
    bars = []
    points = arc.points
    for sign in sides:
        slope = sign * 0.78
        for i in range(-6, 6 + 1):
            hits = []
            k = (i + 0.23) * 0.202
            for j, (u, v, *_) in pairs(points):
                a, b = take(points[rem(j + 1, len(points))], 2)
                d = u - slope * v - k
                e = a - slope * b - k
                if (d < 0) == (e < 0):
                    continue
                t = div(d, d - e)
                hits.append([u + t * (a - u), y + v + t * (b - v), -0.072 + sign * 0.008])
            if len(hits) == 2:
                bars.append(beam(hits[0], hits[1], 0.024, 0.019))
    emit(K, g, m.wood, concat(*bars), Obj(name="lattice"))

def hanWindow(b, i, floor):
    K, g, m, base, pitch = b.K, b.g, b.m, b.base, b.pitch
    outer = abs(i) == 2
    door = outer and floor > 0
    top = floor == 3
    x = js_sign(i) * 7.04 if outer else i * 3.72
    y = base + pitch * floor
    z = 0 if outer else 0.89
    bay = 2.92 if outer else 3.72
    w = 2.34 if top and not outer else 1.58 if outer else 1.76
    sill = 0.12 if door else 0.87
    head = 3.01 if top else 3.13
    frame = K.anchor(g, "archedBay", x, y, z)
    op = Obj(x=0, y=sill, w=w, h=head - sill, segments=16, rise=0.55, profile="drop" if floor == 2 or outer and top
        else "tudor" if top else "segmental", sharpness=0.646)
    arc = archCurve(op.profile, w, op)
    spring = head - arc.rise
    for part in wallPieces(Obj(width=bay, height=pitch, thickness=0.228, openings=[op])):
        emit(K, frame, m.ivory, part, Obj(name="windowReveal"))
    headPath = [[u, spring + v] for u, v, *_ in arc.points]
    emit(K, frame, m.windows, plate([[-w / 2, sill], *headPath, [w / 2, sill]], 0.027, -0.153), Obj(name="glazing"))
    windowRoom(b, frame, 0, sill, w, head - sill, i + 2, floor)
    emit(K, frame, m.white, archRing(arc, 0.157, 0.215, Obj(y=spring, z=-0.029)), Obj(name="carvedArch"))
    emit(K, frame, m.stone, archRing(arc, 0.044, 0.071, Obj(y=spring, z=0.071)))
    if top and not outer:
        emit(K, frame, m.stone, archRing(arc, 0.302, 0.064, Obj(y=spring, z=0.002)))
        emit(K, frame, m.white, archRing(arc, 0.247, 0.06, Obj(y=spring, z=0.028, count=11, joint=0.011)))
    else:
        # Carved rectangular hood with recessed spandrels.
        side = w / 2 + 0.173
        for s in sides:
            K.box(frame, m.stone, s * side, (sill + head + 0.23) / 2, 0.037, 0.058, head + 0.23 - sill, 0.094)
        K.box(frame, m.white, 0, head + 0.222, 0.045, 2 * side + 0.144, 0.085, 0.16)
    span = spring - sill
    for s in sides:
        a = s * (w / 2 + 0.061)
        K.boxOn(frame, m.white, a, sill, 0.018, 0.131, span, 0.136)
        K.boxOn(frame, m.wood, s * (w / 2 - 0.022), sill, -0.073, 0.064, span, 0.116)
        K.box(frame, m.white, a, spring, 0.046, 0.214, 0.084, 0.193)
        K.boxOn(frame, m.stone, a, sill, 0.035, 0.183, 0.13, 0.166)
        K.boxOn(frame, m.wood, s * w / 4, sill, -0.088, 0.041, span, 0.083)
        if top or door:
            K.boxOn(frame, m.wood, s * w / 4, spring, -0.091, 0.035, arc.rise * 0.8, 0.071)
        if floor == 2 or top:
            u = s * (w / 2 + 0.022)
            v = head + 0.021
            rosette = count(16, lambda j: [u + (0.049 if truthy(rem(j, 2)) else 0.09) * math.sin(j * math.pi / 8),
                v + (0.049 if truthy(rem(j, 2)) else 0.09) * math.cos(j * math.pi / 8)])
            emit(K, frame, m.stone, plate(rosette, 0.043, 0.065))
    K.boxOn(frame, m.wood, 0, sill, -0.063, 0.073, span, 0.112)
    K.box(frame, m.wood, 0, spring, -0.062, w, 0.089, 0.129)
    K.box(frame, m.wood, 0, sill + span * 0.33, -0.086, w, 0.046, 0.088)
    K.box(frame, m.white, 0, sill - 0.032, 0.035, w + 0.38, 0.105, 0.365)
    fanlight(K, frame, m, arc, spring)
    if door:
        balcony(b, x, y + 0.085, 2.32, 0.84, Obj(bowed=True))
    else:
        K.box(frame, m.stone, 0, 0.456, 0.025, w + 0.183, 0.483, 0.086)
        K.box(frame, m.white, 0, 0.456, 0.072, w + 0.105, 0.392, 0.052)
        n = 7 if top else 5
        step = (w - 0.14) / n
        for j in range(n):
            a = step * (j - div(n - 1, 2))
            K.box(frame, K.m.zellige, a, 0.464, 0.104, step - 0.029, 0.244, 0.025)
            emit(K, frame, m.ivory, plate([[a - 0.089, 0.464], [a, 0.561], [a + 0.089, 0.464], [a, 0.367]], 0.023,
                0.12))

def hanFront(b):
    K, g, m, base, pitch, h, w = b.K, b.g, b.m, b.base, b.pitch, b.h, b.w
    for f in range(4):
        for i in range(-2, 2 + 1):
            hanWindow(b, i, f)
        K.boxOn(g, K.m.walnut, 0, base + f * pitch, 0.285, 11.16, 0.08, 0.87)
        for s in sides:
            K.boxOn(g, m.ivory, s * 5.519, base + f * pitch, 0.341, 0.122, pitch, 0.709)
        for s in sides:
            K.box(g, m.white, s * 7.04, base + f * pitch, 0.027, 2.92, 0.117, 0.259)
        K.box(g, m.white, 0, base + f * pitch, 0.48, 11.32, 0.135, 1.064)
        K.box(g, m.stone, 0, base + f * pitch - 0.082, 0.49, 11.23, 0.057, 0.978)
    for i in [-1.5, -0.5, 0.5, 1.5]:
        x = i * 3.72
        K.boxOn(g, m.white, x, base + 0.08, 0.91, 0.304, h - base - 0.13, 0.131)
        for f in range(4):
            y = base + f * pitch
            a = y + 0.58
            v = y + (1.73 if f == 3 else 3.37)
            emit(K, g, m.teal, plate([[x, a - 0.12], [x - 0.062, a], [x - 0.062, v], [x, v + 0.118], [x + 0.062, v],
                [x + 0.062, a]], 0.038, 0.986), Obj(name="faienceInlay"))
            K.egg(g, m.teal, x, y + 0.297, 0.992, 0.112, 0.112, 0.068, 9)
            K.box(g, m.ivory, x, y + 3.486, 0.94, 0.416, 0.112, 0.209)
        for s in sides:
            a = x + s * 0.184
            emit(K, g, m.stone, profileX([[0, base], [1.032, base], [1.032, base - 0.17], [0.934, base - 0.23], [0.91,
                base - 0.35], [0.718, base - 0.348], [0.568, base - 0.396], [0.381, base - 0.564], [0.28, base - 0.817],
                [0.158, base - 0.92], [0, base - 0.92]], 0.218, a), Obj(name="orielConsole"))
            K.box(g, m.white, a, base - 0.192, 0.502, 0.288, 0.115, 1.109)
    for s in sides:
        K.boxOn(g, m.stone, s * 8.33, base, 0.034, 0.264, h - base, 0.145)
        for j in range(25):
            K.box(g, m.ivory, s * 8.33, base + 0.29 + j * 0.572, 0.083, 0.304, 0.533, 0.087)
    # The ground storey was screened off during works.
    K.boxOn(g, m.slate, 0, 0, -0.69, w - 0.35, base - 0.24, 1.38)
    for j in range(16):
        x = (j - 7.5) * 1.06
        K.boxOn(g, m.cement if j % 4 == 1 else m.stone, x, 0.025, 0.087, 1.044, 3.482, 0.094)
        for i in range(-3, 3 + 1):
            K.boxOn(g, m.stone, x + i * 0.133, 0.057, 0.141, 0.034, 3.416, 0.033)
        for y in [0.213, 1.748, 3.333]:
            K.box(g, m.slate, x - 0.42, y, 0.165, 0.039, 0.039, 0.017)
    for y in [0.092, 3.475]:
        K.box(g, m.slate, 0, y, 0.179, w, 0.117, 0.088)
    K.box(g, m.ivory, 0, 3.805, 0.013, w, 0.499, 0.192)
    for s in sides:
        K.box(g, m.slate, 3.18 + s * 1.051, 1.741, 0.193, 0.083, 3.444, 0.08)
    K.box(g, m.slate, 3.18, 1.72, 0.195, 0.052, 3.424, 0.072)
    K.box(g, m.iron, 3.18, 1.14, 0.249, 0.373, 0.067, 0.069)
    K.box(g, m.white, 0, h - 0.026, 0.428, w, 0.215, 1.29)

# Four hipped slopes. Taper each course at both ends to meet the hip caps.
def tiledRoof(b):
    K, g, m, h, depth, w = b.K, b.g, b.m, b.h, b.depth, b.w
    eave = h + 0.397
    front = 1.47
    half = (depth + front) / 2
    z = front - half
    rise = 2.09
    roof = K.anchor(g, "hippedRoof", 0, eave, z)
    for up, out, height in [[0.021, 0.993, 0.21], [0.139, 1.184, 0.082], [0.239, 1.299, 0.184], [0.354, front, 0.109]]:
        K.box(g, m.white, 0, h + up, (out - depth) / 2, w, height, depth + out)
    for i in range(-21, 21 + 1):
        K.box(g, m.ivory, 0.39 * i, h + 0.025, 1.078, 0.184, 0.225, 0.237)
    def rectangle(v):
        a = w / 2 - v * half
        d = half * (1 - v)
        return [[-a, rise * v, -d], [a, rise * v, -d], [a, rise * v, d], [-a, rise * v, d]]
    emit(K, roof, m.tile, loft([rectangle(0), rectangle(0.997)]), Obj(name="roofBody", crease=0.12))
    hips = []
    rolls = []
    courses = []
    ridge = w / 2 - half
    for s in sides:
        for t in sides:
            hips.append(bar([s * (w / 2 - 0.089), 0.058, t * (half - 0.065)], [s * ridge, rise + 0.074, t * 0.018],
                0.092, 8))
        for across in [True, False]:
            arm = w / 2 if across else half
            def at(a=undefined, v=undefined, lift=undefined, *_):
                d = s * (arm - v * half + (-ridge if across else ridge))
                y = rise * v + lift
                return [a, y, d] if across else [d, y, a]
            n = math.floor(arm / 0.124)
            for i in range(n):
                a = arm * (div(2 * i + 1, n) - 1)
                v = min(0.994, div(arm - abs(a), half))
                rolls.append(bar(at(a, 0.002, 0.014), at(a, v, 0.014), 0.036, 5))
            for i in range(1, 31):
                v = div(i, 31)
                end = arm - v * half
                courses.append(beam(at(-end, v, 0.012), at(end, v, 0.012), 0.045, 0.034))
    hips.append(bar([-ridge, rise + 0.07, 0], [ridge, rise + 0.07, 0], 0.119, 9))
    emit(K, roof, m.ridge, concat(*rolls), Obj(name="tileRolls"))
    emit(K, roof, m.ridge, concat(*courses), Obj(name="tileLaps"))
    emit(K, roof, m.stone, concat(*hips), Obj(name="ridgeCaps"))
    for s_2 in sides:
        dormer = K.anchor(roof, "dormer", s_2 * 2.22, 0, half - 1.21)
        K.box(dormer, m.umber, 0, 0.692, -1.38, 1.19, 0.821, 2.76)
        K.box(dormer, m.dark, 0, 0.734, 0.031, 1.018, 0.697, 0.068)
        K.box(dormer, m.wood, 0, 0.734, 0.077, 0.054, 0.697, 0.063)
        emit(K, dormer, m.wood, plate([[-0.6, 1.082], [0, 1.413], [0.6, 1.082]], 2.72, -1.352))
        for t in sides:
            K.box(dormer, m.tile, t * 0.34, 1.276, -1.27, 0.826, 0.114, 2.998).rotation.z = -t * 0.489
            K.box(dormer, m.ivory, t * 0.34, 1.245, 0.242, 0.821, 0.065, 0.062).rotation.z = -t * 0.489
    K.boxOn(roof, m.umber, -0.91, 1.51, -1.95, 0.68, 1.44, 0.728)
    K.boxOn(roof, m.tile, -0.91, 2.91, -1.95, 0.805, 0.173, 0.854)

def pediment(b):
    K, g, m, w, h = b.K, b.g, b.m, b.w, b.h
    a = w / 2 - 0.112
    rise = 0.971 if b.id == "iskele" else 0.788
    crown = K.anchor(g, "pediment", 0, h)
    emit(K, crown, m.ivory, plate([[-a, 0], [0, rise], [a, 0]], 0.414, 0.018))
    emit(K, crown, m.stone, plate([[-a * 0.67, 0.135], [0, rise - 0.164], [a * 0.67, 0.135]], 0.101, 0.214))
    for s in sides:
        emit(K, crown, m.white, beam([0, rise, 0.081], [a * s, 0, 0.081], 0.567, 0.135))
        K.box(crown, m.stone, s * (a - 0.172), 0.088, 0.093, 0.344, 0.311, 0.385)
        K.box(crown, m.white, s * (a - 0.172), 0.26, 0.093, 0.41, 0.088, 0.43)
    K.cyl(crown, m.ivory, 0, rise * 0.421, 0.266, 0.199, 0.088, 16).rotation.x = math.pi / 2
    K.cyl(crown, m.teal, 0, rise * 0.421, 0.314, 0.117, 0.044, 16).rotation.x = math.pi / 2
    K.box(crown, m.white, 0, 0, 0.103, w, 0.147, 0.68)

def flatRoof(b):
    K, g, m, w, depth, id, h, wall = b.K, b.g, b.m, b.w, b.depth, b.id, b.h, b.wall
    K.boxOn(g, m.stone, 0, h, -depth / 2 + 0.081, w, 0.185, depth + 0.162)
    parapet = 0.15 if id == "iskele" or id == "kilciksiz" else 0.51
    for s in sides:
        K.boxOn(g, wall, s * (w / 2 - 0.076), h + 0.18, -depth / 2, 0.148, parapet, depth)
        K.boxOn(g, wall, 0, h + 0.18, (s - 1) * (depth - 0.16) / 2, w - 0.3, parapet, 0.169)
        K.box(g, m.stone, 0, h + 0.185 + parapet, (s - 1) * (depth - 0.16) / 2, w, 0.098, 0.267)
    if id == "iskele" or id == "kilciksiz":
        pediment(b)
    if id == "mare":
        return
    unit = K.anchor(g, "roofPlant", w * 0.116, h + 0.185, -depth * 0.6)
    K.boxOn(unit, m.cement, 0, 0, 0, w * 0.513, 1.438, 3.18)
    K.boxOn(unit, m.stone, 0, 1.429, 0, w * 0.531, 0.125, 3.346)
    K.boxOn(unit, m.slate, 0, 0.413, 1.622, 1.118, 0.716, 0.094)
    for j in range(6):
        K.box(unit, m.cement, 0, 0.465 + j * 0.116, 1.672, 1.13, 0.042, 0.081)
    if id == "afrodit" or id == "derya" or id == "olimpiyat":
        K.cylOn(unit, K.m.steel, -0.52, 1.528, 0, 0.028, 2.02, 7)
        for i in range(4):
            K.box(unit, m.iron, -0.52, 3.441 - i * 0.159, 0, 0.74 + i * 0.16, 0.023, 0.026)
        K.cylOn(unit, m.slate, 0.473, 1.52, -0.67, 0.139, 1.04, 10)
        K.cylOn(unit, m.stone, 0.473, 2.55, -0.67, 0.243, 0.115, 10, 0.059)

def flowers(b, x, y, z, width):
    K, g, m = b.K, b.g, b.m
    bed = K.anchor(g, "windowBox", x, y, z)
    K.boxOn(bed, m.umber, 0, 0, 0, width, 0.226, 0.265)
    K.boxOn(bed, m.tile, 0, 0.184, 0, width + 0.046, 0.074, 0.301)
    for s in sides:
        K.boxOn(bed, m.iron, s * width * 0.39, -0.026, 0.126, 0.055, 0.28, 0.057)
    leaves = []
    blossoms = []
    for j in range(iround(width * 7)):
        u = div(j + 0.5, iround(width * 7)) * width - width / 2
        v = 0.307 + 0.188 * scatter(x, y, j)
        a = 0.08 * math.sin(j * 1.7)
        leaves.append(turned([[0.038, 0.207], [0.127, 0.319], [0.074, v + 0.018]], 5, u, a))
        for s in sides:
            leaves.append(bar([u, 0.285, a], [u + s * 0.13, v * 0.88, 0.2], 0.053, 4, 0.016))
            blossoms.append(turned([[0.034, v - 0.053], [0.068, v], [0.023, v + 0.052]], 5, u + s * 0.058,
                a + 0.037 * s))
    emit(K, bed, m.leaf, concat(*leaves), Obj(name="foliage"))
    emit(K, bed, m.bud, concat(*blossoms), Obj(name="flowers"))

# The rooms share a floor across the whole frontage. The view along the
# street picks up the side returns more often than the far wall.
def upperRoom(K, g, m, w, pitch, id, f, depth, lane):
    k = scatter(id, f, lane)
    dining = id in ("mare", "afrodit", "odessa", "sinova",)
    room = K.anchor(g, "salon", 0, 0.08)
    span = w - 0.26
    right = span / 2
    upholstery = [m.teal, m.oxblood, m.sage, m.saffron, m.rose][math.floor(5 * k)]
    timber = K.m.walnut if k < 0.43 else m.wood
    wall = m.amber if k < 0.37 else m.dusk if k < 0.72 else m.sand
    def box(a, x, y=undefined, z=undefined, u=undefined, v=undefined, d=undefined, *_):
        return K.boxOn(room, a, x, y, z, u, v, d)
    box(wall, 0, 0, -depth + 0.036, span, pitch - 0.08, 0.072)
    for s in sides:
        box(wall, s * (right - 0.019), 0, -1.669, 0.038, pitch - 0.08, 2.958)
    # Book spines, fine shelves and a lower cupboard on the return.
    east = K.anchor(room, "bookcase", right - 0.038, 0, -1.069)
    east.rotation.y = -math.pi / 2
    def shelf(a=undefined, x=undefined, y=undefined, z=undefined, u=undefined, v=undefined, d=undefined):
        return K.boxOn(east, a, x, y, z, u, v, d)
    shelf(timber, 0, 0, 0.185, 1.364, 0.785, 0.37)
    for s in sides:
        shelf(m.sage if k < 0.5 else m.umber, s * 0.332, 0.073, 0.381, 0.641, 0.654, 0.03)
        shelf(m.gold, s * 0.069, 0.591, 0.406, 0.038, 0.084, 0.022)
        shelf(timber, s * 0.667, 0.785, 0.152, 0.042, 1.531, 0.304)
    spines = [m.oxblood, m.lace, m.saffron, m.sage, m.teal, m.sand, m.rose, m.slate]
    for j in range(4 + 1):
        y = 0.785 + 0.372 * j
        shelf(timber, 0, y, 0.161, 1.312, 0.039, 0.322)
        if j == 4:
            break
        for i in range(9):
            t = scatter(id, f, j, i, lane)
            if t < 0.156:
                continue
            shelf(spines[math.floor(t * 8)], (i - 4) * 0.139, y + 0.039, 0.171, 0.127, 0.18 + 0.141 * t, 0.225)

    def chair(x, z, yaw=undefined, *_):
        seat = K.anchor(room, "sideChair", x, 0, z)
        seat.rotation.y = yaw
        for s in sides:
            K.boxOn(seat, timber, 0.18 * s, 0, 0.182, 0.045, 0.446, 0.045)
            K.boxOn(seat, timber, 0.18 * s, 0, -0.182, 0.045, 0.917, 0.045)
        K.boxOn(seat, upholstery, 0, 0.422, 0, 0.452, 0.078, 0.439)
        K.boxOn(seat, upholstery, 0, 0.619, -0.181, 0.387, 0.285, 0.073)
        K.boxOn(seat, timber, 0, 0.904, -0.181, 0.448, 0.052, 0.081)

    def shade(x=undefined, z=undefined, y=undefined, standing=undefined, *_):
        if standing:
            K.cylOn(room, timber, x, 0, z, 0.183, 0.037, 9)
        K.cylOn(room, m.gold, x, 0.037 if standing else y, z, 0.019, y - 0.037 if standing else pitch - 0.08 - y, 6)
        K.cylOn(room, m.saffron if k < 0.24 else m.globe, x, y - 0.176, z, 0.24, 0.289, 10, 0.133)
        K.egg(room, m.globe, x, y - 0.17, z, 0.103, 0.085, 0.103, 7)

    def plant(x=undefined, y=undefined, z=undefined):
        K.cylOn(room, m.tile if k < 0.5 else m.enamel, x, y, z, 0.102, 0.249, 8, 0.148)
        for j in range(-2, 2 + 1):
            h = 0.279 if j == 0 else 0.222
            K.egg(room, m.leaf if rem(j, 2) else m.sage, x + j * 0.093, y + 0.211 + h * 0.72, z + 0.061 * rem(j, 2),
                0.086, h, 0.081, 6).rotation.z = -j * 0.514

    # Window tables and pendants are staggered across the panes, independent
    # of the transom spacing. Leave a clear path behind the chairs.
    if dining:
        n_2 = 3 if span > 4.64 else 2
        step = (span - 0.508) / n_2
        for i in range(n_2):
            x = -right + 0.072 + step * (i + 0.5)
            z = -0.785 - 0.206 * scatter(id, i, f)
            K.cylOn(room, timber, x, 0, z, 0.207, 0.047, 9)
            K.cylOn(room, m.iron, x, 0.047, z, 0.053, 0.681, 7)
            K.cylOn(room, K.m.oak if id == "mare" else m.lace, x, 0.728, z, 0.388, 0.062, 14)
            chair(x, z - 0.617, 0.32 * (1 if i % 2 else -1))
            K.cylOn(room, m.teal, x + 0.142, 0.79, z, 0.068, 0.177, 8, 0.046)
            K.cylOn(room, m.enamel, x - 0.149, 0.79, z - 0.07, 0.119, 0.027, 10)
            if i % 2 == 0 or k > 0.33:
                shade(x, z, 1.993 + 0.225 * k, False)
        box(timber, -0.095, 0, -2.694, span - 0.44, 0.341, 0.586)
        box(upholstery, -0.095, 0.341, -2.694, span - 0.44, 0.148, 0.586)
        box(upholstery, -0.095, 0.489, -2.929, span - 0.44, 0.632, 0.107)
    else:
        bays = 5 if id == "han" else 2 if span > 4.63 else 1
        step = (span - 0.54) / bays
        for j in range(bays):
            x = -right + 0.066 + step * (j + 0.5)
            t = scatter(id, j, f, lane, 3)
            z = -0.785 - 0.113 * t
            if t > 0.43:
                box(timber, x, 0.735, z, 1.358, 0.068, 0.635)
                for s in sides:
                    box(timber, x + s * 0.614, 0, z, 0.074, 0.735, 0.566)
                chair(x + 0.071, z - 0.546, -0.37)
                if t > 0.72:
                    plant(x + 0.382, 0.803, z)
                else:
                    box(m.iron, x + 0.331, 0.803, z, 0.283, 0.139, 0.086)
                    box(m.slate, x + 0.331, 0.942, z, 0.523, 0.336, 0.06)
                    box(m.dusk, x + 0.331, 0.963, z + 0.034, 0.48, 0.289, 0.012)
                for i in range(3):
                    box(spines[i + 2], x - 0.376, 0.803 + 0.046 * i, z, 0.354, 0.046, 0.27).rotation.y = 0.052 * i
                shade(x - 0.293, z, 1.887 + k * 0.311, False)
            else:
                chair(x - 0.241, -0.967, 0.574)
                shade(x + 0.33, -0.627, 1.529, True)
                plant(x + 0.436, 0, -1.352)
            box(timber, x, 0, -2.641, 1.841, 0.262, 0.767)
            box(upholstery, x, 0.262, -2.641, 1.841, 0.199, 0.767)
            box(upholstery, x, 0.461, -2.924, 1.841, 0.537, 0.201)
            for s in sides:
                box(upholstery, x + s * 0.851, 0.461, -2.638, 0.139, 0.251, 0.761)
                box(m.lace if s > 0 else m.saffron, x + s * 0.49, 0.461, -2.717, 0.391, 0.381, 0.168).rotation.x = -0.17
    n = max(1, math.floor(span / 1.86))
    for i in range(n):
        x = (i - (n - 1) / 2) * span / n
        box(timber, x, 1.283, -3.061, 1.28, 0.874, 0.054)
        box(m.lace, x, 1.335, -3.029, 1.166, 0.763, 0.016)
        box(m.sky if k > 0.62 else m.teal, x, 1.414, -3.017, 1.012, 0.596, 0.012)
        box(m.sage, x, 1.414, -3.008, 1.012, 0.208, 0.007)
        K.cyl(room, m.saffron, x + 0.24, 1.821, -3.004, 0.105, 0.01, 12).rotation.x = math.pi / 2

# Curtains and blinds stay on the window side of the furniture.
def windowRoom(b, floor, x, sill, w, h, index, f, dining=False):
    K, m, id = b.K, b.m, b.id
    bay = K.anchor(floor, "windowRoom", x, sill)
    seed = scatter(id, index, f, bool(b.lane))
    blind = id == "sinova" and seed > 0.49 or id != "han" and seed > 0.82
    if blind:
        drop = h * (0.084 + 0.269 * scatter(index, id, f, 1))
        shade = m.cement if id == "sinova" else m.sand
        K.boxOn(bay, shade, 0, h - drop, -0.296, w, drop, 0.029)
        slats = count(math.floor(drop / 0.095), lambda j: blockOn(0, h - drop + j * 0.095, -0.266, w, 0.032, 0.052))
        emit(K, bay, m.ivory, concat(*slats), Obj(name="venetianBlind"))
    elif not dining and seed < 0.61:
        drape = m.lace if seed < 0.32 else m.oxblood if id == "odessa" else m.sage if seed < 0.49 else m.ivory
        for s in sides:
            fullness = w * (0.072 + 0.114 * scatter(id, index, s, f))
            def cloth(z, *_, s=s, fullness=fullness):
                return lambda u=undefined, v=undefined, *_: [s * (w / 2 - 0.009 - u * fullness * (1 - 0.36
                    * math.sin(math.pi * v))), 0.047 + v * (h - 0.053), z + 0.034 * math.cos(u * 6 * math.pi) - 0.026
                    * v]
            emit(K, bay, drape, shell(12, 3, cloth(-0.349), cloth(-0.326)), Obj(name="gatheredDrape"))
    if sill > 0.4:
        K.box(bay, m.wood, 0, -0.019, -0.271, w, 0.046, 0.148)

# Behind the documented frontage the lane is an interpretation. Return the
# stonework around each corner and build the upper bays into the same core.
def laneFront(b):
    K, g, m, w, h, depth, base, floors, id, atlas, pitch = b.K, b.g, b.m, b.w, b.h, b.depth, b.base, b.floors, b.id, b.atlas, b.pitch
    back = K.anchor(g, "laneFront", 0, 0, -depth)
    back.rotation.y = math.pi
    bay = merge(b, g=back, lane=True)
    for f in irange(floors):
        if id == "han":
            for i in range(-2, 2 + 1):
                hanWindow(bay, i, f)
            K.boxOn(back, K.m.walnut, 0, base + f * pitch, 0.285, 11.16, 0.08, 0.87)
            for s in sides:
                K.boxOn(back, m.ivory, s * 5.519, base + f * pitch, 0.341, 0.122, pitch, 0.709)
        elif id == "sinova":
            loggia(bay, f)
        else:
            sashWindows(bay, f)
    K.box(back, m.stone, 0, h, 0.04, w, 0.173, 0.342)
    K.box(back, m.white, 0, base - 0.143, 0.117, w, 0.176, 0.368)
    pipes = [-1, 1] if id == "han" else [1]
    for s in pipes:
        x = s * (w / 2 - 0.114)
        K.cylOn(back, m.iron, x, 0.154, 0.231, 0.063, h - 0.16, 9)
        for j in irange(0, floors, last=True):
            K.cyl(back, m.slate, x, 0.658 + j * b.pitch, 0.231, 0.078, 0.07, 8)
    n = 5 if id == "han" else 3 if id == "afrodit" or id == "sinova" or id == "odessa" else 2
    step = (w - 0.54) / n
    wood = id in ("derya", "mare", "espresso", "iskele",)
    frame = m.wood if wood else m.teal if id == "han" else m.slate
    for i in range(n):
        x = (i - div(n - 1, 2)) * step
        r = step * 0.43
        door = i == math.floor(n / 2)
        tint = m.amber if wood else m.dusk if i % 2 else m.sky
        K.box(back, tint, x, 1.62, 0.043, r * 2, 2.979, 0.089)
        for j in range(-1, 1 + 1):
            K.box(back, frame, x + j * r, 1.59, 0.291, 0.084, 3.07, 0.147)
            if not door:
                for k in range(3):
                    u = x + j * r * 0.562
                    K.box(back, m.stone if k % 2 else m.umber, u, 0.813 + 0.452 * k, 0.157, r * 0.487, 0.078, 0.168)
                    for d in sides:
                        K.cylOn(back, m.sand if k % 2 else m.ivory, u + d * r * 0.105, 0.853 + k * 0.452, 0.157, 0.06,
                            0.185, 7, 0.076)
        K.box(back, m.windows, x, 1.67, 0.238, r * 1.96, 2.8, 0.023)
        for y in [0.179, 2.53, 3.11]:
            K.box(back, frame, x, y, 0.293, r * 2 + 0.069, 0.114, 0.143)
        K.box(back, frame, x, 0.317, 0.317, 2 * r, 0.435, 0.091)
        K.box(back, m.stone, x, 0.092, 0.261, 2 * r + 0.13, 0.172, 0.723)
        if door:
            for s in sides:
                K.cylOn(back, m.gold, x + s * 0.114, 0.826, 0.385, 0.023, 0.552, 7)
        if id == "han":
            K.box(back, m.stone, x - r - 0.1, 1.865, 0.167, 0.214, 3.727, 0.338)
            K.box(back, m.stone, x, 3.445, 0.121, r * 2 + 0.08, 0.448, 0.213)
            for j in range(-3, 3 + 1):
                K.box(back, m.teal, x + j * 0.329, 3.44, 0.239, 0.174, 0.174, 0.045).rotation.z = math.pi / 4
    if id != "han":
        cloth = m.oxblood if wood else m.ivory if id == "mado" else m.sage
        K.box(back, cloth, 0, 3.057, 0.812, w - 0.182, 0.079, 1.354).rotation.x = 0.284
        K.box(back, cloth, 0, 2.762, 1.451, w - 0.18, 0.216, 0.062)
        for s in sides:
            K.rod(back, m.iron, [s * (w / 2 - 0.153), 2.512, 0.264], [s * (w / 2 - 0.153), 2.861, 1.421], 0.025, 7)
        K.box(back, frame, 0, 3.504, 0.221, w - 0.27, 0.462, 0.176)
        word = Obj(afrodit="AFRODİT", iskele="İSKELE", mare="MARE", derya="DERYA", odessa="ODESSA", sinova="SİNOVA",
            kilciksiz="KILÇIKSIZ", eczane="ECZANE", olimpiyat="OLİMPİYAT", espresso="ESPRESSOLAB", mado="MADO")[id]
        cap = default(js_at(Obj(iskele=0.289, derya=0.271, espresso=0.172, mado=0.268, odessa=0.252), id), 0.234)
        raised(b, back, word, b.face, 0, 3.51, 0.308, w - 0.59, cap, "#EDD598" if wood else "#FCF1D6")
        for side in sides:
            atlas.box(back, "#AF9163", 0, 3.5 + side * 0.209, 0.314, w - 0.332, 0.021, 0.012, Obj(metal=True))

def sashWindows(b, f):
    K, g, m, w, pitch, base, wall, id = b.K, b.g, b.m, b.w, b.pitch, b.base, b.wall, b.id
    ornate = id in ("iskele", "derya", "kilciksiz",)
    y = base + f * pitch
    doors = id == "iskele" or id == "olimpiyat" and rem(f, 2) == 0
    ribbon = id == "espresso" or id == "eczane"
    n = 1 if ribbon else 3 if id == "derya" else 2
    step = (w - 0.43) / n
    width = step * (0.935 if ribbon else 0.668 if ornate else 0.804)
    sill = 0.136 if doors else 0.502 if id == "mado" else 0.726
    top = pitch - 0.484
    storey = K.anchor(g, "sashFloor", 0, y)
    openings = count(n, lambda i: Obj(x=(i - (n - 1) / 2) * step, w=width, y=sill, h=top - sill))
    for piece in wallPieces(Obj(width=w, height=pitch, thickness=0.203, openings=openings)):
        emit(K, storey, wall, piece)
    for i, op in enumerate(openings):
        x, h = op.x, op.h
        jamb = m.sage if id == "iskele" else m.ivory if id == "derya" or id == "eczane" else m.wood if ornate or id == "mado" else m.slate
        windowRoom(b, storey, x, sill, width, h, i, f)
        K.boxOn(storey, m.windows, x, sill, -0.143, width, h, 0.028)
        for s in sides:
            K.boxOn(storey, jamb, x + s * (width / 2 - 0.038), sill, -0.066, 0.076, h, 0.116)
            if ornate:
                K.boxOn(storey, m.stone, x + s * (width / 2 + 0.045), sill, 0.029, 0.098, h, 0.109)
        lights = 4 if id == "espresso" else 3 if ribbon or id == "mado" else 2
        for j in range(1, lights):
            K.boxOn(storey, jamb, x + width * (div(j, lights) - 0.5), sill, -0.036, 0.053, h, 0.102)
        transom = sill + h * 0.51 if id == "kilciksiz" else top - (0.442 if doors else 0.512)
        for v in [sill + 0.042, transom, top - 0.039]:
            K.box(storey, jamb, x, v, -0.04, width, 0.077, 0.114)
        if id == "mado" or id == "iskele":
            for j in range(lights):
                K.boxOn(storey, jamb, x + width * ((j + 0.5) / lights - 0.5), transom, -0.061, 0.026, top - transom,
                    0.071)
        if id == "kilciksiz":
            s_2 = -1 if i else 1
            u = x + s_2 * step / 2
            leafWidth = (step - width) / 2 - 0.104
            K.boxOn(storey, m.sage, u - s_2 * leafWidth / 2, sill, 0.096, leafWidth - 0.008, h, 0.075)
            louvres = count(13, lambda j: blockOn(u - s_2 * leafWidth / 2, sill + 0.1 + j * (h - 0.22) / 12, 0.144,
                leafWidth - 0.046, 0.057, 0.051))
            emit(K, storey, m.teal, concat(*louvres), Obj(name="shutter"))
        K.box(storey, m.white, x, sill - 0.043, 0.038, width + 0.242, 0.096, 0.27)
        if ornate:
            K.box(storey, m.ivory, x, top + 0.073, 0.045, width + 0.243, 0.158, 0.167)
            K.box(storey, m.white, x, top + 0.16, 0.063, width + 0.338, 0.054, 0.218)
            K.box(storey, m.stone, x, top + 0.087, 0.127, 0.18, 0.226, 0.073)
    K.box(storey, m.white if ornate else m.stone, 0, 0, 0.035, w, 0.145, 0.259)
    for s in sides:
        K.boxOn(storey, m.ivory if ornate else m.cement, s * (w / 2 - 0.11), 0.078, 0.053, 0.19, pitch - 0.154, 0.163)
        if ornate:
            for j in range(5):
                K.box(storey, m.stone, s * (w / 2 - 0.12), 0.339 + 0.615 * j, 0.108, 0.228, 0.279, 0.091)
    if doors:
        balcony(b, 0, y + 0.088, w - 0.617, 0.766, Obj(plain=id != "iskele"))
    if id == "mado" and f == 1:
        balcony(b, 0, y + 0.162, w - 0.354, 0.427, Obj(gilt=True))
    if id == "espresso":
        K.box(storey, K.m.walnut, 0, sill - 0.328, 0.023, width, 0.47, 0.073)
        for j in range(16):
            K.box(storey, K.m.oak, width * ((j + 0.5) / 16 - 0.5), sill - 0.328, 0.081, 0.073, 0.463, 0.052)
    if id == "derya" and f == 0:
        flowers(b, 0, y + 0.676, 0.201, width + 0.102)

def loggia(b, f):
    K, g, m, w, pitch, base, id = b.K, b.g, b.m, b.w, b.pitch, b.base, b.id
    y = base + f * pitch
    blueGlass = id == "sinova"
    floor = K.anchor(g, "diningFloor", 0, y)
    n = 5 if blueGlass else 3 if id == "mare" else 4
    step = (w - 0.32) / n
    frame = m.slate if blueGlass else m.iron
    depth = 1.462 if id == "mare" else 1.125
    for i in range(n):
        x = (i - div(n - 1, 2)) * step
        windowRoom(b, floor, x, 0.084, step, pitch - 0.19, i, f, True)
        K.boxOn(floor, m.smoked if blueGlass else m.windows, x, 0.015, -0.091, step - 0.009, pitch - 0.03, 0.03)
        K.boxOn(floor, frame, x - step / 2, 0, 0.004, 0.069, pitch, 0.148)
        if not blueGlass:
            K.box(floor, frame, x, 1.083, -0.012, step, 0.036, 0.105)
    for s in sides:
        K.boxOn(floor, frame if blueGlass else b.wall, s * (w / 2 - 0.081), 0, -0.044, 0.178, pitch, 0.319)
        if not blueGlass:
            K.boxOn(floor, b.wall, s * (w / 2 - 0.141), 0, depth - 0.171, 0.192, pitch, 0.196)
    K.box(floor, frame, 0, pitch - 0.622, 0, w, 0.073, 0.153)
    K.box(floor, frame, 0, pitch - 0.069, 0, w, 0.144, 0.154)
    if blueGlass:
        K.box(floor, m.slate, 0, 0.223, 0.014, w, 0.437, 0.146)
        K.box(floor, K.m.steel, 0, 0.46, 0.066, w, 0.059, 0.094)
        return
    balcony(b, 0, y + 0.05, w - 0.076, depth, Obj(gilt=id == "odessa", plain=id == "mare"))
    K.box(floor, b.wall, 0, pitch - 0.107, depth / 2, w, 0.184, depth + 0.105)
    if id == "afrodit":
        for s in sides:
            flowers(b, s * 1.691, y + 0.813, depth + 0.029, 1.411)
        K.box(floor, m.ivory, 0, pitch - 0.187, depth + 0.044, w, 0.149, 0.106)
    if id == "odessa":
        sign = K.anchor(floor, "balconyFascia", 0, pitch - 0.257, depth + 0.118)
        named = f == 0 or f == b.floors - 1
        K.box(sign, m.sapphire if named else K.m.walnut, 0, 0, 0, w - 0.084, 0.454, 0.172)
        for s in sides:
            K.box(sign, m.gold, 0, s * 0.218, 0.096, w - 0.101, 0.027, 0.033)
        if named:
            raised(b, sign, "ODESSA", b.face, -1.207, 0, 0.085, 2.25, 0.318, cream, Obj(tracking=0.093))
            raised(b, sign, "RESTAURANT", "plate", 1.243, 0, 0.085, 1.992, 0.181, "#FFE3A2", Obj(tracking=0.139))
            def fn(j):
                r = 0.044 if truthy(rem(j, 2)) else 0.085 if truthy(rem(j, 4)) else 0.149
                return [r * math.sin(j * math.pi / 8), r * math.cos(j * math.pi / 8)]
            compass = count(16, fn)
            emit(K, sign, m.gold, plate(compass, 0.029, 0.099), Obj(name="compassRose"))
        else:
            for j in range(-3, 3 + 1):
                K.box(sign, K.m.zellige, j * 0.702, 0, 0.084, 0.639, 0.354, 0.049)

def upperFloors(b):
    K, g, m, id, h, base, w, depth = b.K, b.g, b.m, b.id, b.h, b.base, b.w, b.depth
    open = id in ("mare", "afrodit", "odessa", "sinova",)
    for f in irange(b.floors):
        if open:
            loggia(b, f)
        else:
            sashWindows(b, f)
    if id == "derya":
        K.boxOn(g, m.rose, w / 2, base, -depth / 2, 0.041, h - base, depth - 0.115)
    if id != "sinova":
        x = -w / 2 + 0.098
        K.cylOn(g, m.slate, x, base - 0.118, 0.19, 0.051, h - base + 0.194, 8)
        for i in irange(b.floors):
            K.box(g, K.m.steel, x, base + 0.527 + i * b.pitch, 0.145, 0.14, 0.057, 0.215)
    flatRoof(b)

from .arch.geometry import shell, softBlock
from .streetscape.raster import noise, rgb, Sheet
from .streetscape.surfaces import surfaceMaterial

# Paint shop names into a single shared atlas. Measure real outlines including
# dotted İ, umlauts and descenders before centring on the cut fabric.
def typeContours(text, face, width, cap, options):
    contours = fitText(face, text, width, merge(Obj(cap=cap), options)).contours
    left = math.inf
    right = -math.inf
    top = math.inf
    bottom = -math.inf
    for contour in contours:
        for u, v, *_ in contour:
            left = min(left, u)
            right = max(right, u)
            top = min(top, v)
            bottom = max(bottom, v)
    scale = min(1, div(width, right - left), div(cap * 1.17, bottom - top))
    return move(contours, -scale * (left + right) / 2, -scale * (top + bottom) / 2, scale)

def textLine(sheet, text, face, x, y, width, cap, color, options=undefined):
    sheet.text(move(typeContours(text, face, width, cap, options), x, y), color)

def raised(b, parent, text, face, x, y, z, width, cap, color, options=undefined):
    if options is undefined:
        options = Obj()
    contours = typeContours(text, face, width, cap, options)
    depth = min(0.052, 0.13 * cap) if nil(options.depth) else options.depth
    letters = b.atlas.cutOut(parent, color, contours, depth, Obj(x=x, y=y, z=z, metal=options.metal))
    letters.name = text
    return letters

def lettering(b=undefined, title=undefined, w=undefined, h=undefined, bg=undefined, font=undefined, fg=undefined, *_):
    if fg is undefined:
        fg = cream
    def fn(sheet=undefined, *_):
        fill(sheet, rectPath(0, 0, w, h), bg)
        for v in [0.026, h - 0.026]:
            sheet.line([[0.024, v], [w - 0.024, v]], 0.012, fg)
        textLine(sheet, title, font, w / 2, h / 2, w * 0.915, 0.644 * h, fg)
    return b.atlas.face(w, h, fn, Obj(ppm=min(300, math.floor(div(1008, w)))))

def afroditSign(b):
    K, g, m = b.K, b.g, b.m
    box = K.anchor(g, "KARAKÖY AFRODİT RESTAURANT", 0, 4.305)
    outline = [[-3.094, 1.12], [-1.744, 2.558], [1.744, 2.558], [3.094, 1.12]]
    emit(K, box, m.sapphire, slab(outline, -0.53, 0.53))
    for y in [-0.564, 0.564]:
        emit(K, box, m.enamel, slab(outline, y - 0.034, y + 0.034))
    for i in range(3):
        x0, z0 = take(outline[i], 2)
        x1, z1 = take(outline[i + 1], 2)
        face = K.anchor(box, "enamelReturn", (x0 + x1) / 2, 0, (z0 + z1) / 2)
        face.rotation.y = -math.atan2(z1 - z0, x1 - x0)
        width = math.hypot(x1 - x0, z1 - z0)
        front = i == 1
        emit(K, face, m.sapphire, softBlock(-width / 2, width / 2, -0.54, 0.54, -0.035, 0.049, 0.017))
        for s in sides:
            K.box(face, m.gold, 0, s * 0.496, 0.053, width - 0.065, 0.023, 0.026)
            K.box(face, m.enamel, s * (width / 2 - 0.039), 0, 0.051, 0.035, 1.015, 0.029)
            for v in [-0.425, 0.425]:
                K.egg(face, m.gold, s * (width / 2 - 0.106), v, 0.054, 0.028, 0.028, 0.018, 7)
        if front:
            # The central enamel rises in a shallow arch above the two mitred returns.
            def fn(j):
                u = (j - 10) / 10
                return [u * 1.52, 0.469 + 0.294 * (1 - u * u)]
            crown = count(21, fn)
            emit(K, face, m.gold, plate(crown, 0.174, -0.021), Obj(name="giltCrest"))
            emit(K, face, m.sapphire, plate([*[[u * 0.984, v - 0.033] for u, v, *_ in crown], [1.496, 0.283], [-1.496,
                0.283]], 0.039, 0.059))
            raised(b, face, "KARAKÖY", "geometric", 0, 0.515, 0.078, 1.895, 0.15, "#FFE4AA", Obj(tracking=0.365,
                arch=0.089))
            raised(b, face, "AFRODİT", "slab", 0, 0.016, 0.048, width - 0.38, 0.402, "#FFFDF0", Obj(tracking=0.039))
            raised(b, face, "RESTAURANT", "plate", 0, -0.356, 0.048, 2.47, 0.144, cream, Obj(tracking=0.343))
        else:
            raised(b, face, "AFRODİT", "condensed", 0, 0.09, 0.048, width - 0.249, 0.336, cream, Obj(tracking=0.19))
            raised(b, face, "RESTAURANT", "plate", 0, -0.268, 0.048, width - 0.38, 0.139, "#FFE4AA", Obj(tracking=0.11))
    for s in sides:
        K.rod(box, m.iron, [s * 1.506, 0.569, 2.438], [s * 1.506, 1.23, 1.023], 0.019, 6)
        K.box(box, m.iron, s * 1.506, 1.157, 1.041, 0.074, 0.253, 0.109)

def fishSign(b):
    K, g, m, title = b.K, b.g, b.m, b.title
    fish = K.anchor(g, title, 0.428, 4.428, 1.45)
    fish.rotation.y = -1.05
    path = [[-1.183, 0.488], [-0.705, 0.178], [-0.298, 0.395], [0.086, 0.482], [0.458, 0.446], [0.849, 0.313], [1.104,
        0.137], [1.233, 0.009], [1.106, -0.155], [0.788, -0.335], [0.35, -0.474], [0.097, -0.484], [-0.29, -0.378],
        [-0.724, -0.172], [-1.193, -0.469], [-1.037, -0.008]]
    emit(K, fish, m.white, plate(path, 0.128))
    emit(K, fish, m.sapphire, plate([[u * 0.954, v * 0.926] for u, v in path], 0.161))
    for s in sides:
        side = K.anchor(fish, "fishEnamel", 0, 0, s * 0.08)
        side.rotation.y = 0 if s == 1 else math.pi
        raised(b, side, "kılçıksız", "script", s * 0.031, 0.117, 0, 1.208, 0.205, cream, Obj(arch=0.052, depth=0.013))
        raised(b, side, "balık", "slabnarrow", s * 0.104, -0.153, 0, 0.732, 0.174, "#FFE4AA", Obj(tracking=0.053,
            depth=0.013))
        gill = [[0.799, 0.21], [0.736, 0.103], [0.725, -0.037], [0.754, -0.137], [0.834, -0.207]]
        emit(K, side, m.gold, sweep([[u * s, v, 0.01] for u, v in gill], [[-0.012, -0.013], [0.012, -0.013], [0.012,
            0.013], [-0.012, 0.013]], [0, 0, 1]))
        for t in [-1, 0, 1]:
            K.rod(side, m.enamel, [-0.772 * s, t * 0.072, 0.007], [-1.025 * s, t * 0.251, 0.007], 0.011, 5)
    K.cyl(fish, m.white, 0.926, 0.065, 0, 0.071, 0.182, 12).rotation.x = math.pi / 2
    K.cyl(fish, m.iron, 0.939, 0.066, 0, 0.034, 0.19, 10).rotation.x = math.pi / 2
    # The cantilever and its hangers share the projecting sign's diagonal.
    reach = div(fish.position.z, math.sin(-fish.rotation.y))
    K.box(fish, m.iron, (0.56 - reach) / 2, 0.735, 0, reach + 0.56, 0.084, 0.081)
    K.rod(fish, m.iron, [-reach, 1.251, 0], [-0.392, 0.735, 0], 0.026, 7)
    for u in [-0.494, 0.461]:
        K.cylOn(fish, m.iron, u, 0.239, 0, 0.017, 0.496, 6)

# A folded enamel blade, hung clear of the first-floor window and its flower box.
def deryaBlade(b):
    K, g, m, w = b.K, b.g, b.m, b.w
    x = w / 2 - 0.31
    y = 5.381
    blade = K.anchor(g, "Derya", x, y, 0.858)
    blade.rotation.y = -1.152
    for v in [-0.832, 0.832]:
        K.box(g, m.iron, x - 0.118, y + v, 0.303, 0.049, 0.061, 0.539)
        K.box(g, m.iron, x - 0.118, y + v, 0.099, 0.098, 0.174, 0.064)
    path = [[-0.325, 1.042], [-0.244, 1.131], [0.244, 1.131], [0.325, 1.042], [0.325, -0.954], [0, -1.138], [-0.325,
        -0.954]]
    emit(K, blade, m.gold, plate(path, 0.132))
    emit(K, blade, m.oxblood, plate([[u * 0.899, v * 0.968] for u, v in path], 0.167))
    for s in sides:
        face = K.anchor(blade, "enamelFace", 0, 0, s * 0.083)
        face.rotation.y = 0 if s > 0 else math.pi
        for i, ch in enumerate([*"DERYA"]):
            raised(b, face, ch, "slab", 0, 0.839 - i * 0.399, 0, 0.436, 0.284, cream, Obj(depth=0.025))

def iskeleCanopy(b, width, reach):
    K, g, m = b.K, b.g, b.m
    K.box(g, m.black, 0, 3.112, reach / 2, width, 0.856, reach)
    K.box(g, K.m.walnut, 0, 2.686, reach / 2, width - 0.16, 0.056, reach - 0.092)
    for s in [-1, 0, 1]:
        w = reach if s else width
        panel = K.anchor(g, "İSKELE", s * width / 2, 3.112, reach / 2 if s else reach)
        panel.rotation.y = s * math.pi / 2
        if not s:
            raised(b, panel, b.title, "condensed", -0.799, 0, -0.003, 2.369, 0.544, "#FF795E", Obj(tracking=0.155,
                depth=0.061))
            K.box(panel, m.gold, 0.491, 0, 0.007, 0.024, 0.515, 0.022)
            raised(b, panel, "sokak", "casual", 1.335, 0.136, -0.002, 1.284, 0.207, cream, Obj(slant=0.068))
            raised(b, panel, "lezzetleri", "casual", 1.335, -0.129, -0.002, 1.38, 0.194, cream, Obj(slant=0.068))
        else:
            raised(b, panel, b.title, "condensed", 0, 0.12, -0.003, w - 0.423, 0.358, "#FF795E", Obj(tracking=0.208))
            raised(b, panel, "sokak lezzetleri", "geometric", 0, -0.217, -0.002, w - 0.662, 0.132, cream,
                Obj(tracking=0.095))
        for t in sides:
            K.box(panel, m.gold, 0, 0.377 * t, 0.006, w - 0.052, 0.023, 0.025)
            K.box(panel, K.m.walnut, t * (w / 2 - 0.071), 0, 0.009, 0.089, 0.849, 0.063)
            K.egg(panel, m.gold, t * (w / 2 - 0.073), 0, 0.047, 0.025, 0.025, 0.013, 8)
    for s in sides:
        K.boxOn(g, m.black, s * (width / 2 - 0.079), 0, reach - 0.102, 0.092, 2.697, 0.092)
        K.boxOn(g, m.gold, s * (width / 2 - 0.079), 0.041, reach - 0.102, 0.12, 0.107, 0.12)
        K.box(g, m.black, s * (width / 2 - 0.079), 2.673, reach / 2, 0.109, 0.104, reach + 0.034)
        K.rod(g, m.gold, [s * (width / 2 - 0.079), 2.164, reach - 0.102], [s * (width / 2 - 0.079), 2.687,
            reach - 0.725], 0.029, 7)
        for z in [0.83, 2.33]:
            K.cyl(g, m.globe, s * 1.24, 2.646, z, 0.135, 0.038, 12)
    K.box(g, m.wood, 0, 2.672, reach, width, 0.071, 0.1)

# One ink pass over the weave. The pale yarn and the paint fade together along the fold.
def paintedHem(b, shop, w, h, reach, fall, upper):
    K, m, atlas, id, title, cloth, face = b.K, b.m, b.atlas, b.id, b.title, b.cloth, b.face
    gold = "#F4CB7B"
    fg = ink if id == "mare" else cream
    spacing = Obj(mare=0.38 if upper else 0.63, derya=0.302, kilciksiz=0.70, mado=0.412)
    panels = iround(div(w, default(js_at(spacing, id), 0.383)))
    n = panels * 8
    drop = default(js_at(Obj(mare=0.054 if upper else 0.096, derya=0.073, kilciksiz=0.058, mado=0.091), id), 0.009)
    def fn(s=undefined, *_):
        dye = rgb(cloth)
        def fn(u=undefined, v=undefined, *_):
            yarn = (noise(13 * u, 110 * v, 7) - 0.5) * 13 + (noise(105 * u, v * 3, 11) - 0.5) * 11
            wear = 12 * div(v, h) ** 3 - 17 * math.exp(-v * 28) + 9 * math.sin(div(u * panels * 2 * math.pi, w))
            return [dye[0] + yarn + wear, dye[1] + yarn + wear, dye[2] + yarn + wear]
        s.each(fn)
        def line(text, font=undefined, x=undefined, width=undefined, size=undefined, tone=undefined, options=undefined,
                y=0.493, *_):
            return textLine(s, text, font, w * (0.5 + x), h * y, w * width, h * size, tone, options)
        def mark(key=undefined, x=undefined, size=undefined, *_):
            return drawEmblem(s, key, w * (0.5 + x), h * 0.5, size, Obj(a=fg, b=gold, c=cloth))
        if id == "mare":
            if upper:
                line(title, "geometric", 0, 0.75, 0.494, ink, Obj(tracking=0.234))
            else:
                line("MARE", "fatserif", 0, 0.597, 0.538, ink, Obj(tracking=0.082, arch=0.058), 0.379)
                line("KARAKÖY", "geometric", 0, 0.375, 0.207, ink, Obj(tracking=0.254), 0.811)
            for a in sides:
                mark("wave", a * 0.389, h * 1.064)
        elif id == "derya":
            mark("teapot", -0.412, h * 0.836)
            line("Derya", "script", -0.133, 0.408, 0.681, cream, Obj(slant=0.178, wobble=0.085))
            line("KAFETERYA", "condensed", 0.269, 0.344, 0.407, "#FFE1A0", Obj(tracking=0.115), 0.554)
        elif id == "odessa":
            line("KARAKÖY", "plate", -0.35, 0.227, 0.388, "#FFDC86", Obj(tracking=0.037))
            line("BALIK DÜRÜM", "italic", 0.134, 0.649, 0.658, cream, Obj(tracking=0.016))
        elif id == "kilciksiz":
            line(title, face, -0.074, 0.762, 0.68, cream, Obj(wobble=0.136, arch=0.046))
            mark("fish", 0.394, h * 1.206)
        elif id == "afrodit":
            mark("fish", -0.403, h * 1.728)
            line("BALIK", "condensed", -0.174, 0.218, 0.67, cream, Obj(tracking=0.17))
            line("ve", "casual", 0, 0.08, 0.404, gold, Obj(slant=0.12))
            line("IZGARA", "condensed", 0.202, 0.289, 0.67, cream, Obj(tracking=0.17))
            mark("lemon", 0.416, h * 0.988)
        elif id == "mado":
            # Leave the centre free for the carved oval mounted over the canvas.
            for x in [0.041, 0.851]:
                for v in [0.412, 0.556]:
                    s.line([[x * w, v * h], [(x + 0.108) * w, v * h]], 0.014, gold)
    faceMap = atlas.face(w, h, fn, Obj(ppm=min(295, math.floor(div(1008, w)))))

    # Work on the hanging edge only so the painted baseline stays level and
    # the piping follows the same cloth on the reverse and at the end caps.
    def hem(u):
        return power(abs(math.sin(math.pi * panels * u)), 0.68 if id == "derya" else 1 if id == "mare" else 2)
    def bow(u, *_):
        return 0.021 * hem(u) + 0.009 * math.sin(6 * math.pi * u)
    geo = K.T.BoxGeometry(w, h, 0.028, n, 4, 1)
    p = geo.attributes.position
    uv = geo.attributes.uv
    for i in irange(p.count):
        u = div(p.getX(i), w) + 0.5
        v = div(p.getY(i), h) + 0.5
        uv.setXY(i, u, v)
        p.setZ(i, p.getZ(i) + bow(u) * (1 - v))
        if v < 0.01:
            p.setY(i, p.getY(i) - drop * hem(u))
    geo.computeVertexNormals()
    end = geo.groups[4]
    first = geo.index.getX(end.start)
    vertices = (n + 1) * 5
    blank = atlas.swatch(cloth)
    atlas.piece(shop, geo, [[0, first, blank, True], [first, vertices, faceMap, False], [first + vertices,
        p.count - first - vertices, blank, True]], "matte", 0, -fall - h / 2, reach).name = "paintedValance"
    edge = count(n + 1, lambda j: [w * (div(j, n) - 0.5), -fall - h - drop * hem(div(j, n)), reach + bow(div(j, n))])
    binding = m.wood if id == "mare" else m.gold if id == "mado" or id == "derya" else m.ivory
    emit(K, shop, binding, sweep(edge, [[-0.013, -0.019], [0.013, -0.019], [0.013, 0.019], [-0.013, 0.019]], [0, 0, 1]),
        Obj(name="boundHem"))
    if not upper:
        K.rod(shop, binding, [-w / 2, -fall - 0.027, reach + 0.014], [w / 2, -fall - 0.027, reach + 0.014], 0.01, 6)
    if id == "mado":
        oval = K.anchor(shop, "ovalFascia", 0, -fall - h / 2, reach + 0.066)
        rim = count(40, lambda i: [w * 0.332 * math.cos(i * math.pi / 20), 0.404 * math.sin(i * math.pi / 20)])
        emit(K, oval, m.gold, plate(rim, 0.102))
        emit(K, oval, m.oxblood, plate([[x * 0.967, y * 0.902] for x, y, *_ in rim], 0.042, 0.065))
        raised(b, oval, title, face, 0, 0, 0.085, w * 0.51, 0.367, cream, Obj(tracking=0.086))

def cabinet(b, shop, w, h, reach, fall):
    K, m, id, title = b.K, b.m, b.id, b.title
    sign = K.anchor(shop, "fascia", 0, -fall - h / 2, reach)
    a = w / 2
    c = h / 2
    if id == "eczane":
        emit(K, sign, m.enamel, softBlock(-a, a, -c, c, -0.179, 0.019, 0.018))
        emit(K, sign, m.oxblood, softBlock(-a + 0.049, a - 0.049, -c + 0.052, c - 0.052, 0.013, 0.046, 0.011))
        raised(b, sign, title, "grotesque", 0, 0, 0.045, w - 0.278, 0.489, "#FFF9ED", Obj(tracking=0.058, depth=0.059))
    elif id == "espresso":
        # Open channel letters fastened to a pair of rails below the coffee canopy.
        K.box(sign, m.iron, 0, c - 0.046, -0.06, w, 0.1, 0.157)
        for s in sides:
            K.box(sign, m.black, 0, s * 0.082 - 0.029, -0.021, w - 0.398, 0.044, 0.051)
            K.box(sign, m.iron, s * (a - 0.192), 0, -0.045, 0.04, h - 0.107, 0.053)
        raised(b, sign, "ESPRESSO", "geometric", -0.411, -0.031, 0.003, 2.012, 0.278, cream, Obj(tracking=0.034))
        raised(b, sign, "LAB", "geometric", 1.014, -0.031, 0.003, 0.747, 0.278, "#F46651", Obj(tracking=0.034))
    elif id == "olimpiyat":
        def corners(x, y):
            return [[-x, y], [x, y], [x, -y + 0.167], [x - 0.166, -y], [-x + 0.166, -y], [-x, -y + 0.167]]
        emit(K, sign, m.enamel, plate(corners(a, c), 0.152, -0.065))
        emit(K, sign, m.sapphire, plate(corners(a - 0.034, c - 0.034), 0.041, 0.029))
        raised(b, sign, "OLİMPİYAT", b.face, 0, 0.096, 0.048, w - 0.656, 0.265, cream, Obj(tracking=0.144))
        raised(b, sign, "RESTAURANT", "plate", 0, -0.182, 0.048, w * 0.471, 0.115, "#FFDF92", Obj(tracking=0.25))
        for s in sides:
            for i in range(3):
                d = 0.673 - i * 0.121
                K.box(sign, m.gold, s * (1.076 + d / 2), -0.134 - i * 0.044, 0.056, d, 0.019, 0.024)
    else:
        # A high centre and dropped apron, like the carved crest on a sideboard.
        def profile(x, y=undefined, *_):
            return [[-x, y], [-1.559, y], [-1.412, y + 0.089], [-0.79, y + 0.089], *count(13,
                lambda j: [(j - 6) * 0.117, y + 0.113 + 0.089 * math.sin(j * math.pi / 12)]), [0.79, y + 0.089], [1.412,
                y + 0.089], [1.559, y], [x, y], [x, -y + 0.097], [1.742, -y + 0.097], [1.526, -y - 0.069], [-1.526,
                -y - 0.069], [-1.742, -y + 0.097], [-x, -y + 0.097]]
        emit(K, sign, m.gold, plate(profile(a, c), 0.179, -0.073))
        emit(K, sign, K.m.walnut, plate(profile(a - 0.039, c - 0.033), 0.041, 0.031))
        raised(b, sign, "BY", "roman", 0, 0.298, 0.05, 0.596, 0.114, cream, Obj(tracking=0.291))
        raised(b, sign, "SİNOVA", "roman", 0, -0.051, 0.05, 2.963, 0.377, "#FFD991", Obj(tracking=0.386, metal=True))
        for s in sides:
            K.box(sign, m.gold, s * 2.052, 0.037, 0.055, 0.901, 0.021, 0.024)
            K.box(sign, m.gold, s * 2.514, 0.037, 0.055, 0.089, 0.089, 0.031).rotation.z = math.pi / 4

def paintAwningTop(s, opts):
    """Paints a weathered canvas awning top: single dye lot, subtle ~2 cm sewn seams, even weave, light soot and optional woven block stripes."""
    width, length, cloth, panels, seed, stripeHex = fields(opts, width=undefined, length=undefined, cloth=undefined,
        panels=undefined, seed=0, stripeHex=None)
    dyeA = rgb(cloth)
    dyeB = rgb(stripeHex) if stripeHex else None
    nStripes = 2 * max(3, iround(width / 0.36)) + 1 if dyeB else 0
    desat = [146, 140, 132]
    def fn(u=undefined, v=undefined, *_):
        fu = div(u, width)
        fv = div(v, length)
        idx = min(panels - 1, math.floor(fu * panels))
        baseC = dyeB if dyeB and rem(math.floor(fu * nStripes), 2) == 1 else dyeA
        # One cloth, one dye lot: keep panel-to-panel shift mild so strips do not read as boards.
        panelVar = (scatter(seed, idx, 11) - 0.5) * 5
        weave = (noise(64 * u, 64 * v, 3) - 0.5) * 6
        patch = (noise(1.5 * u + seed, 1.9 * v + seed * 0.4, 21) - 0.5) * 20
        rain = (noise(7.5 * u + seed, 0.9 * v, 41) - 0.48) * 7 * (0.35 + 0.65 * (1 - fv))
        sootWarp = (noise(1.5 * u, 4 * v, 31) - 0.5) * 0.14
        wallGrime = -30 * math.exp(-max(0, fv + sootWarp) * 5.2) - 9 * math.exp(-(1 - fv) * 9.5)
        sunMask = math.sin(math.pi * fv) * (0.55 + 0.45 * noise(1.2 * u, 1.2 * v, 15))
        sunFade = 14 * sunMask
        bleach = min(0.28, sunMask * 0.2)
        pFrac = abs(rem(fu * panels, 1) - 0.5)
        # Sewn lap seam about 2 cm wide with faint flanking stitch ticks.
        seam = -12 * math.exp(-((0.5 - pFrac) * 52) ** 2)
        stitch = 2.5 * math.exp(-((0.465 - pFrac) * 55) ** 2) * (1 if math.sin(v * 90) > 0.2 else 0)
        delta = panelVar + weave + patch + rain + sunFade + seam + stitch
        r = baseC[0] * (1 - bleach) + desat[0] * bleach + wallGrime * 0.94 + delta
        g = baseC[1] * (1 - bleach) + desat[1] * bleach + wallGrime * 0.98 + delta
        b = baseC[2] * (1 - bleach) + desat[2] * bleach + wallGrime * 1.06 + delta
        return [max(18, min(242, r)), max(18, min(242, g)), max(18, min(242, b))]
    s.each(fn)

def awning(b, high=undefined, reach=undefined, fall=undefined, upper=False, opts=undefined):
    opts = default(opts, Obj())
    stripeHex = opts.stripeHex
    if stripeHex is undefined:
        stripeHex = None
    K, g, m, w, id, title, cloth, atlas = b.K, b.g, b.m, b.w, b.id, b.title, b.cloth, b.atlas
    width = w - 0.072
    shop = K.anchor(g, "terraceAwning" if upper else title, 0, high)
    rigid = id in ("sinova", "eczane", "espresso", "olimpiyat",)
    height = 0.307 if upper else default(js_at(Obj(eczane=0.733, sinova=0.594, mado=0.439, odessa=0.395, mare=0.555,
        derya=0.514, afrodit=0.402, espresso=0.552, olimpiyat=0.672), id), 0.476)
    canvas = K.mat(cloth, 0.94, 0, Obj(name="rihtim.canvas." + js_text(id), bumpMap=K.tex.linen, bumpScale=0.011))
    length = math.hypot(reach, fall)
    angle = math.atan2(fall, reach)
    panels = 2 * iround(width / 1.25) + 1
    if id == "eczane":
        K.box(shop, m.enamel, 0, -fall / 2, reach / 2, width, 0.093, length).rotation.x = angle
    else:
        seedT = scatter(id, 1 if upper else 0, 53) * 37
        def paintTop(s=undefined, *_):
            return paintAwningTop(s, Obj(width=width, length=length, cloth=cloth, panels=panels, seed=seedT,
                stripeHex=stripeHex))
        topFace = atlas.face(width, length, paintTop, Obj(ppm=min(68, math.floor(div(320, max(width, length))))))
        nu = panels * 4
        nv = 7
        geo = K.T.BoxGeometry(width, 0.024, length, nu, 1, nv)
        p = geo.attributes.position
        uv = geo.attributes.uv
        for i in irange(p.count):
            u = div(p.getX(i), width) + 0.5
            v = div(p.getZ(i), length) + 0.5
            uv.setXY(i, u, 1 - v)
            # Stretched cloth sags smoothly across seams with no sharp V-shaped ridges.
            rafterSag = (0.044 + 0.006 * math.sin(math.pi * u * panels) ** 2) * math.sin(math.pi * v)
            ripple = 0.005 * math.sin(math.pi * u * panels * 2) * (0.25 + 0.75 * v)
            seamRidge = 0.002 * math.exp(-(abs(rem(u * panels + 0.5, 1) - 0.5) * 18) ** 2)
            p.setY(i, p.getY(i) - fall * v - rafterSag + ripple + seamRidge)
            p.setZ(i, reach * v)
        geo.computeVertexNormals()
        blank = atlas.swatch(cloth)
        spans = []
        for gi in range(js_length(geo.groups)):
            grp = geo.groups[gi]
            v0 = geo.index.getX(grp.start)
            vmax = v0
            ii = grp.start
            while ii < grp.start + grp.count:
                vi = geo.index.getX(ii)
                if vi < v0:
                    v0 = vi
                if vi > vmax:
                    vmax = vi
                ii += 1
            spans.append([v0, vmax - v0 + 1, topFace if gi == 2 else blank, gi != 2])
        atlas.piece(shop, geo, spans, "matte", 0, 0, 0).name = "weatheredCanvas"
    if rigid:
        cabinet(b, shop, width, height, reach, fall)
    else:
        paintedHem(b, shop, width, height, reach, fall, upper)
    K.box(shop, m.iron, 0, 0, 0.067, width, 0.142, 0.124)
    K.rod(shop, m.slate, [-width / 2, -fall - 0.045, reach - 0.052], [width / 2, -fall - 0.045, reach - 0.052], 0.063,
        9)
    for s in sides:
        x = s * (width / 2 - 0.097)
        joint = [x, -0.121 - fall * 0.59, reach * 0.59]
        K.rod(shop, m.slate, [x, -0.15, 0.05], [x, -fall - 0.063, reach - 0.058], 0.038, 7)
        K.rod(shop, m.iron, [x, -0.815, 0.05], joint, 0.028, 6)
        K.cyl(shop, K.m.steel, *joint, 0.059, 0.101, 8).rotation.z = math.pi / 2
        K.box(shop, m.iron, x, -0.486, 0.039, 0.136, 0.838, 0.103)
        deep = id in ("derya", "odessa", "mado",)
        skirt = 0.254 if deep else 0.106
        K.box(shop, canvas, x + s * 0.071, -fall / 2 - skirt / 2, reach / 2, 0.047, skirt, length).rotation.x = angle

def shop(b):
    K, g, m, w, id, atlas, cloth = b.K, b.g, b.m, b.w, b.id, b.atlas, b.cloth
    room = furnishShop(b, table)
    if id == "iskele":
        iskeleCanopy(b, w - 0.064, 3.327)
    elif id == "eczane":
        awning(b, 3.612, 0.685, 0.138)
        e = lettering(b, "E", 0.709, 0.769, cloth, "grotesque")
        atlas.box(g, cloth, w / 2 - 0.209, 4.051, 0.791, 0.155, 0.769, 0.709, Obj(faces=Obj(px=e, nx=e)))
        K.box(g, m.iron, w / 2 - 0.209, 4.093, 0.27, 0.093, 0.075, 0.59)
    else:
        reach = default(js_at(Obj(afrodit=3.477, mare=2.94, derya=3.223, sinova=2.847, mado=3.532), id), 2.654)
        fall = Obj(sinova=0.384, derya=0.481, mare=0.586, olimpiyat=0.477, espresso=0.289, mado=0.548)
        stripeHex = "#D8CEB5" if id in ("derya", "mado", "olimpiyat",) else None
        awning(b, 3.617, reach, default(js_at(fall, id), 0.64), False, Obj(stripeHex=stripeHex))
        if id == "afrodit":
            afroditSign(b)
        if id == "derya":
            deryaBlade(b)
        if id == "kilciksiz":
            fishSign(b)
        if id == "mare":
            awning(b, 7.372, 2.102, 0.577, True, Obj(stripeHex="#D8CEB5"))
    return room

def coneStand(b, x, flavors):
    K, g, m = b.K, b.g, b.m
    stand = K.anchor(g, "dondurma", x, 0, 2.937)
    K.cylOn(stand, m.iron, 0, 0, 0, 0.236, 0.071, 16, 0.213)
    K.cylOn(stand, m.gold, 0, 0.071, 0, 0.054, 0.332, 9)
    emit(K, stand, m.saffron, turned([[0.048, 0.303], [0.226, 1.096], [0.255, 1.116], [0.248, 1.209]], 16))
    ridges = []
    for i in range(10):
        for s in sides:
            def fn(j):
                a = (2 * i + s * 0.798 * j) * math.pi / 10
                r = 0.059 + 0.028 * j
                return [r * math.sin(a), 0.349 + j * 0.123, r * math.cos(a)]
            line = count(7, fn)
            ridges.append(sweep(line, [[-0.007, -0.008], [0.007, -0.008], [0.007, 0.008], [-0.007, 0.008]], [0, 1, 0]))
    emit(K, stand, m.gold, concat(*ridges), Obj(name="waffle"))
    K.cylOn(stand, m.gold, 0, 1.15, 0, 0.263, 0.031, 16)
    for i_2, flavor in pairs(flavors):
        r = 0.231 - i_2 * 0.021
        y = 1.233 + i_2 * 0.255
        K.egg(stand, flavor, 0, y, 0, r, r * 0.92, r, 13)
        for j in range(8):
            a = j * math.pi / 4 + 0.43 * i_2
            K.egg(stand, flavor, 0.804 * r * math.cos(a), y - 0.053, 0.804 * r * math.sin(a), 0.069, 0.059, 0.073, 7)

def menuBoard(b, x, z, heading, items, yaw, fish=True):
    K, g, m, atlas = b.K, b.g, b.m, b.atlas
    sign = K.anchor(g, heading, x, 0, z)
    sign.rotation.y = yaw
    w = 0.612
    h = 0.832
    black = "#20312E"
    def fn(s=undefined, *_):
        fill(s, rectPath(0, 0, w, h), black)
        textLine(s, heading, "casual", w / 2, 0.127, 0.559, 0.105, "#F1C67C")
        s.line([[0.064, 0.224], [0.535, 0.224]], 0.009, "#EAC594")
        for i, item in pairs(items):
            textLine(s, item, "geometric", w / 2, 0.316 + 0.105 * i, 0.539, 0.056, cream)
        drawEmblem(s, "fish" if fish else "teaGlass", w / 2, 0.695, 0.35 if fish else 0.196, Obj(a=cream, c=black))
    board = atlas.face(w, h, fn, Obj(ppm=443))
    for side in sides:
        panel = K.anchor(sign, "menuFace", 0, 0.58, side * 0.114)
        panel.rotation.y = 0 if side > 0 else math.pi
        boardFrame = K.group(panel)
        boardFrame.rotation.x = -0.184
        atlas.box(boardFrame, black, 0, 0, 0, w, h, 0.042, Obj(faces=Obj(pz=board)))
        for s in sides:
            K.box(boardFrame, K.m.oak, 0, s * (h / 2 + 0.02), 0, w + 0.085, 0.053, 0.066)
            K.box(boardFrame, K.m.oak, s * (w / 2 + 0.021), -0.052, 0, 0.047, 1.062, 0.062)
    K.cyl(sign, m.gold, 0, 1.037, 0, 0.032, 0.746, 8).rotation.z = math.pi / 2
    for s in sides:
        K.box(sign, m.iron, 0.319 * s, 0.227, 0, 0.026, 0.019, 0.355)

def bistroChair(b, table, angle, tone):
    K, m = b.K, b.m
    d = 0.574
    seat = K.anchor(table, "cafeChair", d * math.sin(angle), 0, d * math.cos(angle))
    seat.rotation.y = angle
    frame = m.umber if b.id == "mado" or b.id == "iskele" else m.iron
    for s in sides:
        u = 0.189 * s
        K.rod(seat, frame, [u * 1.111, 0.008, -0.206], [u, 0.434, -0.166], 0.019, 6)
        K.rod(seat, frame, [u * 1.111, 0.008, 0.217], [u, 0.434, 0.167], 0.02, 6)
        K.rod(seat, frame, [u, 0.414, 0.165], [u, 0.847, 0.223], 0.021, 6)
        K.rod(seat, frame, [u, 0.206, 0.183], [u, 0.206, -0.181], 0.012, 5)
    K.box(seat, frame, 0, 0.415, 0, 0.425, 0.041, 0.406)
    for j in range(5):
        K.box(seat, tone, 0, 0.454, (j - 2) * 0.082, 0.42, 0.033, 0.076)
    for j_2 in range(3):
        def fn(i):
            v = i / 2.5 - 1
            return [v * 0.209, 0.607 + j_2 * 0.095, 0.189 + j_2 * 0.013 + 0.051 * (1 - v * v)]
        rail = count(6, fn)
        emit(K, seat, tone, sweep(rail, [[-0.035, -0.014], [0.035, -0.014], [0.035, 0.014], [-0.035, 0.014]], [0, 1,
            0]))

def table(b=undefined, x=undefined, z=undefined, angle=undefined, *_):
    K, g, m, id = b.K, b.g, b.m, b.id
    top = K.anchor(g, "cafeTable", x, 0, z)
    top.rotation.y = angle
    wood = id in ("iskele", "derya", "espresso", "mado",)
    tone = K.m.oak if wood else m.saffron if id == "mare" else m.teal
    emit(K, top, m.iron, turned([[0.262, 0], [0.254, 0.036], [0.095, 0.067], [0.041, 0.133], [0.038, 0.663], [0.147,
        0.701], [0.158, 0.716]], 12))
    K.cylOn(top, K.m.walnut if wood else m.enamel, 0, 0.711, 0, 0.352, 0.042, 22)
    K.cylOn(top, m.gold if wood else m.slate, 0, 0.716, 0, 0.355, 0.016, 22)
    for s in sides:
        bistroChair(b, top, (s + 1) * math.pi / 2 + (scatter(x, z, s) - 0.5) * 0.228, tone)
        if s == 1 and scatter(x, z) > 0.71:
            continue
        K.cylOn(top, m.enamel, -0.071 * s, 0.754, 0.171 * s, 0.073, 0.013, 10, 0.079)
        emit(K, top, m.tile, turned([[0.032, 0.767], [0.037, 0.803], [0.024, 0.835], [0.032, 0.879]], 8, -0.071 * s,
            0.171 * s))
        K.cylOn(top, m.gold, -0.071 * s, 0.878, 0.171 * s, 0.033, 0.005, 8)
    K.boxOn(top, m.umber, 0.211, 0.754, 0, 0.096, 0.107, 0.146)
    K.boxOn(top, m.white, 0.211, 0.838, 0, 0.051, 0.069, 0.129)
    return top

def seafoodCase(b, x, z):
    K, g, m, atlas = b.K, b.g, b.m, b.atlas
    counter = K.anchor(g, "fishCounter", x, 0, z)
    K.boxOn(counter, m.slate, 0, 0, 0, 1.278, 0.127, 0.609)
    K.boxOn(counter, K.m.stainless, 0, 0.122, 0, 1.339, 0.633, 0.668)
    face = lettering(b, "GÜNLÜK BALIK", 1.309, 0.434, blue, "plate")
    atlas.box(counter, blue, 0, 0.468, 0.341, 1.309, 0.434, 0.066, Obj(faces=Obj(pz=face)))
    tray = K.anchor(counter, "iceBed", 0, 0.865)
    tray.rotation.x = 0.358
    K.box(tray, m.white, 0, 0, 0, 1.427, 0.125, 0.791)
    for s in sides:
        K.box(tray, K.m.steel, s * 0.724, 0.016, 0, 0.041, 0.211, 0.804)
        K.box(tray, K.m.steel, 0, 0.015, s * 0.405, 1.477, 0.237, 0.034)
        K.boxOn(counter, K.m.steel, s * 0.713, 0.803, -0.298, 0.026, 0.536, 0.032)
    K.box(counter, m.glass, 0, 1.336, -0.014, 1.474, 0.023, 0.633)
    K.box(counter, K.m.steel, 0, 1.301, 0.287, 1.495, 0.058, 0.033)
    for j in range(9):
        a = (j - 4) * 0.143
        for s in sides:
            fish = K.anchor(tray, "catch", a, 0.119, s * 0.17)
            fish.rotation.y = 0.084 + 0.206 * scatter(x, j, s)
            K.egg(fish, m.sky if j % 2 else K.m.steel, 0, 0, 0.013, 0.053, 0.046, 0.139, 7)
            emit(K, fish, m.slate, slab([[-0.001, -0.079], [-0.059, -0.176], [0, -0.163], [0.051, -0.177]], -0.016,
                0.017))
            K.egg(fish, m.iron, 0.013, 0.031, 0.104, 0.013, 0.011, 0.013, 6)

def terrace(b):
    id, m = b.id, b.m
    if id == "iskele":
        table(b, -1.36, 1.379, 0.132)
        table(b, 1.358, 1.29, -0.063)
        coneStand(b, -1.621, [m.pink, m.enamel, m.wood])
        coneStand(b, 1.645, [m.wood, m.pink, m.enamel])
        menuBoard(b, 0.894, 3.805, "İSKELE", ["Gözleme", "Dondurma", "Çay"], 0.219, False)
    elif id == "afrodit":
        for x in [-2.51, 1.159, 2.398]:
            table(b, x, 1.942, x * 0.061)
        seafoodCase(b, -1.174, 2.919)
        menuBoard(b, 1.354, 3.81, "AFRODİT", ["Levrek", "Çipura", "Kalamar"], -0.24)
    elif id == "mare":
        table(b, 1.026, 1.447, 0.11)
        table(b, -1.061, 2.566, -0.165)
        menuBoard(b, 1.164, 3.657, "MARE", ["Kahvaltı", "Türk kahvesi", "Çay"], 0.125, False)
    elif id == "derya":
        for x in [-1.33, 1.248]:
            table(b, x, 1.648, 0.162)
        menuBoard(b, -1.192, 3.53, "GÖZLEME", ["Peynirli", "Patatesli", "Ispanaklı"], -0.292, False)
    elif id == "odessa":
        table(b, 1.395, 1.719, -0.193)
        seafoodCase(b, -1.667, 2.012)
        menuBoard(b, 1.046, 3.108, "Balık dürüm", ["Uskumru", "Hamsi tava", "Ayran"], 0.157)
    elif id == "kilciksiz":
        seafoodCase(b, 1.178, 1.688)
        table(b, -1.099, 1.818, -0.124)
        menuBoard(b, -1.336, 3.183, "Taze balık", ["Balık ekmek", "Balık dürüm", "Midye tava"], -0.182)
    elif id == "sinova" or id == "olimpiyat" or id == "espresso" or id == "mado":
        for s in sides:
            x = s * b.w * 0.294
            table(b, x, 1.239, s * 0.11)
            if id != "espresso":
                table(b, x, 3.192, s * 0.087)
        if id == "espresso":
            menuBoard(b, -1.05, 3.038, "Kahve", ["Espresso", "Latte", "Filtre kahve"], 0.272, False)

