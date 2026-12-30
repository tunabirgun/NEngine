# SPDX-License-Identifier: MIT
# Translated from src/library/karakoy_east.js. Do not edit.
"""Rıhtım Caddesi east of the pier. Front planes face +Z and the pavement is at y = 0."""
import math
from ..js import (Obj, at, default, define_property, div, fields, fill, find_index, from_end, get, irange, iround,
    length as js_length, merge, pairs, power, rem, reverse, set_missing, slice_of, sort, take, text as js_text, truthy,
    undefined)
from .arch.geometry import (archRing, bar, blockOn, concat, emit, loft, openingCurve, plate, profileX, scatter, slab,
    shell, turned, wallPieces)
from .arch.edges import createRoof
from .flags import createFlag
from .joinery import starPath
from .surface_craft import createStoneCraftTexture, STONE_STYLES
from .streetscape.atlas import createSheetAtlas
from .streetscape.lettering import fitText
from .streetscape.raster import ellipse, move, rectPath, rgb

sides = [-1, 1]
halfPi = math.pi / 2

def series(n, fn):
    return [fn(i) for i in irange(n)]

def finishes(K):
    def paint(name, color=undefined, roughness=0.8, metalness=undefined, opts=undefined):
        if metalness is undefined:
            metalness = 0.02
        if opts is undefined:
            opts = Obj()
        return K.mat(color, roughness, metalness, merge(Obj(name="rihtim." + js_text(name)), opts))
    # Keep the local limewash colours while retaining the stone's mineral variation.
    def masonry(name, color, style="aged_plaster", *_):
        src = createStoneCraftTexture(style, Obj(tile=[3.8, 3.8] if style == "aged_plaster" else [1.88, 1.644]))
        map, bumpMap, bumpScale, roughnessMap = src.map, src.bumpMap, src.bumpScale, src.roughnessMap
        base = K.T.Color(*[v / 255 for v in STONE_STYLES[style].base]).convertSRGBToLinear()
        tint = K.T.Color(color).multiply(K.T.Color(div(1, base.r), div(1, base.g), div(1, base.b)))
        return paint(name, tint, 1, 0, Obj(map=map, bumpMap=bumpMap, bumpScale=bumpScale, roughnessMap=roughnessMap))
    def glass(name, color, opacity=undefined):
        return paint(name, color, 0.14, 0.13, Obj(transparent=True, opacity=opacity, depthWrite=False))
    def linen(name, color):
        return paint(name, color, 0.91, 0, Obj(bumpMap=K.tex.linen, bumpScale=0.001))
    return Obj(peach=masonry("peach", "#E7AD84"), white=paint("whitewash", "#F4F2E8"), cream=masonry("cream",
        "#E7DAC2"), stone=K.m.travertine, limestone=masonry("limestone", "#E0DCD2", "carved_limestone"),
        shell=paint("shell", "#F1EADB"), tile=K.m.terracotta, ridge=paint("hipTile", "#BB7051"), brown=paint("oxide",
        "#8F5742"), wood=paint("joinery", "#55362B", 0.42, 0, Obj(bumpMap=K.tex.walnut, bumpScale=0.002)),
        iron=paint("iron", "#282930", 0.45, 0.43), brass=K.m.brass, silver=paint("aluminium", "#C3CBCD", 0.3, 0.55),
        dark=paint("interior", "#242A31", 0.32, 0.11), pane=glass("sashGlass", "#83ABBA", 0.21), sky=glass("sky",
        "#AFCBD0", 0.29), blue=paint("enamel", "#24486A", 0.25, 0.19), green=linen("awning", "#184539"),
        drapes=[linen("muslin", "#E8E1CF"), linen("duckEgg", "#8EAEAA"), linen("flax", "#CBAC83")], cool=paint("office",
        "#858D89"), sage=paint("sage", "#657873"), warm=paint("lamplitPlaster", "#C8A27A", 0.91, 0,
        Obj(emissive="#FFB668", emissiveIntensity=0.42)), opal=paint("opal", "#FFF0C9", 0.32, 0, Obj(emissive="#FFD38B",
        emissiveIntensity=1.65)), leaf=paint("laurel", "#314932"), olive=paint("palm", "#60703B"),
        tips=paint("palmTips", "#829050"))

# One course per storey leaves full-depth jambs around the recessed joinery.
def course(K, g, mat, width, bottom, top, openings, depth=0.36):
    cuts = [merge(o, y=o.y - bottom) for o in openings]
    for part in wallPieces(Obj(width=width, height=top - bottom, thickness=depth, openings=cuts)):
        emit(K, g, mat, part, Obj(y=bottom, name="masonry"))

# Folded linen hangs just behind the sash. The tie narrows the folds at hand height.
def curtains(opts, room, w, h, seed, clinic):
    K, m = opts.K, opts.m
    half = clinic and seed < 0.58
    top = h * (0.54 if half else 0.98)
    fabric = m.drapes[0 if clinic else math.floor(seed * js_length(m.drapes))]
    K.box(room, m.brass, 0, top, -0.47, w, 0.023, 0.022)
    for d in sides:
        reach = 0.49 if half else 0.17 + 0.29 * scatter(seed, d)
        folds = max(2, iround(w * reach / 0.115))
        def face(thickness, *_, folds=folds, d=d, reach=reach):
            def fn(u=undefined, v=undefined, *_):
                gather = 1 if half else 1 - 0.48 * math.sin(math.pi * power(v, 0.7))
                wave = math.sin(2 * math.pi * folds * u + 0.55 * v)
                return [d * w * (0.5 - reach * u * gather), top * v + (0.068 + 0.019 * wave) * (1 - v),
                    -0.47 + thickness + 0.034 * wave * gather]
            return fn
        emit(K, room, fabric, shell(4 * folds, 4, face(-0.005), face(0.005)), Obj(name="pleatedCurtain"))

# Two small framed ferry prints share the street atlas.
def harbourPrint(atlas, dusk):
    def fn(s=undefined, *_):
        s.each(lambda *_: [225, 180, 132] if dusk else [182, 199, 192])
        fill(s, ellipse(0.73 if dusk else 0.26, 0.19, 0.082), "#F3E0AD")
        shore = series(21, lambda i: [i / 20, 0.25 + 0.05 * math.sin(i / 4) + 0.044 * scatter(i, dusk)])
        fill(s, [[*shore, [1, 0.42], [0, 0.42]]], "#836065" if dusk else "#647F7A")
        fill(s, rectPath(0, 0.375, 1, 0.225), "#425768" if dusk else "#407087")
        x = 0.17 if dusk else 0.36
        fill(s, [[[x, 0.398], [x + 0.53, 0.398], [x + 0.45, 0.461], [x + 0.07, 0.461]]], "#25353C")
        fill(s, rectPath(x + 0.064, 0.319, 0.399, 0.077), "#F8E2BB")
        fill(s, rectPath(x + 0.21, 0.225, 0.06, 0.094), "#94382A")
        for i in range(7):
            fill(s, rectPath(x + 0.084 + i * 0.052, 0.339, 0.03, 0.024), "#323A40")
        for i in range(9):
            fill(s, rectPath(0.9 * scatter(i, 8), 0.47 + 0.11 * scatter(i, 9), 0.105, 0.009), "#D6C9AA")
    return atlas.face(1, 0.6, fn, Obj(ppm=144))

def roomBehind(ctx, g, o, opts=undefined):
    depth, clinic, entrance, blinds = fields(opts, depth=1.64, clinic=False, entrance=False, blinds=False)
    K, m, atlas = ctx.K, ctx.m, ctx.atlas
    x, y, w, h = o.x, o.y, o.w, o.h
    room = K.group(g, x, y)
    seed = scatter(x, y, g.position.x, g.position.z, g.rotation.y)
    lit = seed < (0.7 if entrance else 0.29) or entrance and w > 2.5
    side = -1 if scatter(seed, 1) < 0.5 else 1
    back = -depth
    wall = m.warm if lit else m.cool if seed < 0.6 else m.sage
    span = w + 0.14
    run = depth - 0.3
    K.boxOn(room, wall, 0, 0, back - 0.032, span, h + 0.04, 0.064).name = "roomBack"
    for d in sides:
        K.boxOn(room, wall, d * span / 2, 0, back + run / 2, 0.055, h + 0.04, run)
    K.boxOn(room, m.wood, 0, -min(y, 0.042), back + run / 2, span, 0.042, run)
    K.box(room, wall, 0, h + 0.02, back + run / 2, span, 0.04, run)
    K.boxOn(room, m.wood, 0, 0, back + 0.023, span, h * 0.22, 0.046)
    K.box(room, m.brown, 0, h * 0.22, back + 0.046, span, 0.042, 0.065)

    if lit:
        u = -side * w * 0.112
        drop = min(0.76, h * 0.23)
        K.box(room, m.iron, u, h - drop / 2, back * 0.7, 0.017, drop, 0.017)
        K.cyl(room, m.brass, u, h - drop, back * 0.7, 0.167, 0.121, 10, 0.058)
        K.egg(room, m.opal, u, h - drop - 0.068, back * 0.7, 0.114, 0.079, 0.114, 8).name = "pendant"

    if seed < 0.46 or entrance and side > 0:
        # A shallow records cabinet with uneven runs of cloth-bound ledgers.
        u = side * w * 0.245
        width = w * 0.46
        top = min(1.71, h * 0.66)
        K.boxOn(room, m.wood, u, 0, back + 0.036, width, top, 0.07)
        for d in sides:
            K.boxOn(room, m.wood, u + d * (width / 2 - 0.018), 0, back + 0.15, 0.036, top, 0.3)
        for row in range(3):
            v = top - row * 0.362
            K.box(room, m.wood, u, v, back + 0.153, width, 0.038, 0.306)
            if not row:
                continue
            count = math.floor((width - 0.09) / 0.092 * (0.56 + 0.42 * scatter(seed, row)))
            for i in range(count):
                tone = ["#8F4C37", "#C39356", "#486264", "#D7C8A7", "#455062"][math.floor(5 * scatter(row, i, seed))]
                height = 0.21 + 0.105 * scatter(seed, i, row)
                atlas.box(room, tone, u - width / 2 + 0.09 + i * 0.092, v + 0.02 + height / 2, back + 0.18, 0.084,
                    height, 0.218).name = "ledger"
    else:
        u = side * w * 0.107
        v = h * 0.56
        K.box(room, m.wood, u, v, back + 0.038, w * 0.57, 0.67, 0.061)
        K.box(room, m.shell, u, v, back + 0.072, w * 0.57 - 0.061, 0.61, 0.012)
        prints = set_missing(ctx, "prints", lambda: [harbourPrint(atlas, False), harbourPrint(atlas, True)])
        atlas.box(room, "#D3B289", u, v, back + 0.083, w * 0.46, 0.48, 0.012, Obj(faces=Obj(pz=prints[1 if seed > 0.73
            else 0]))).name = "ferryPrint"
    if depth < 1:
        return
    # Populate the bays opposite the record cases with seating. The desk
    # side alternates so the same window never repeats across a whole floor.
    if not entrance and seed <= 0.46 and w > 1.029:
        x_2 = -side * w * 0.206
        z = -0.892
        fabric = m.drapes[1] if clinic else m.drapes[math.floor(3 * scatter(seed, 22))]
        for dx in sides:
            for dz in sides:
                K.boxOn(room, m.wood, x_2 + 0.181 * dx, 0, z + 0.195 * dz, 0.049, 0.377, 0.049)
        K.box(room, fabric, x_2, 0.415, z, 0.516, 0.113, 0.505).name = "waitingChair"
        K.box(room, fabric, x_2, 0.69, z - 0.213, 0.524, 0.521, 0.106).rotation.x = -0.126
        if w > 1.58:
            table = x_2 + side * 0.643
            K.cylOn(room, m.brass, table, 0, z, 0.037, 0.558, 8)
            K.cylOn(room, m.wood, table, 0.552, z, 0.244, 0.041, 14)
            K.box(room, m.shell, table, 0.616, z, 0.197, 0.043, 0.251).rotation.y = seed
    if entrance or seed > 0.46:
        desk = -side * w * 0.16
        high = 1.01 if entrance else 0.48
        K.boxOn(room, m.wood, desk, 0, -0.866, w * 0.55, high, 0.419)
        K.box(room, m.brown, desk, high, -0.866, w * 0.61, 0.07, 0.485)
        K.box(room, m.shell, desk, high + 0.071, -0.851, 0.312, 0.074, 0.225).rotation.y = 0.23
        if seed < 0.655 and w > 1.36:
            screenX = desk - side * 0.152
            K.box(room, m.iron, screenX, high + 0.192, -0.997, 0.071, 0.328, 0.052)
            K.box(room, m.dark, screenX, high + 0.377, -0.985, 0.505, 0.326, 0.051).name = "officeMonitor"
            K.box(room, m.sage, screenX, high + 0.377, -0.952, 0.456, 0.27, 0.013)
        if seed > 0.69:
            u = desk + side * w * 0.183
            K.cylOn(room, m.ridge, u, high + 0.035, -0.8, 0.093, 0.198, 9, 0.134)
            for j in range(-1, 1 + 1):
                K.egg(room, m.olive if j else m.leaf, u + j * 0.104, high + 0.355, -0.8, 0.079, 0.196, 0.056,
                    6).rotation.z = -j * 0.66
    if blinds:
        length = h * (0.18 + 0.48 * scatter(seed, 3))
        v = 0.04
        while v < length:
            K.box(room, m.drapes[0], 0, h - v, -0.423, w, 0.022, 0.115).rotation.x = 0.64
            v += 0.091
        K.box(room, m.wood, 0, h - length, -0.42, w, 0.044, 0.085)
    elif not entrance and (clinic or scatter(seed, 5) < 0.63):
        curtains(ctx, room, w, h - default(get(openingCurve(o), "rise"), 0), seed, clinic)

def sash(ctx, g, o, frame, glass, opts=undefined):
    if opts is undefined:
        opts = Obj()
    K = ctx.K
    divisions, barWidth, z, transom = fields(opts, divisions=2, barWidth=0.053, z=-0.17, transom=0.71)
    roomBehind(ctx, g, o, opts)
    x, y, w, h = o.x, o.y, o.w, o.h
    curve = openingCurve(o)
    spring = y + h - default(get(curve, "rise"), 0)
    leg = spring - y
    bars = []
    t = barWidth
    K.boxOn(g, glass, x, y, z - 0.06, w, leg, 0.048).name = "glazing"
    if curve:
        emit(K, g, glass, plate(curve.points, 0.048), Obj(x=x, y=spring, z=z - 0.06, name="fanlight"))
        emit(K, g, frame, archRing(curve, t, 0.092), Obj(x=x, y=spring, z=z, name="archedSash"))
    for i in irange(0, divisions, last=True):
        u = (div(i, divisions) - 0.5) * (w - t)
        edge = not i or i == divisions
        rise = 0
        if curve and not edge:
            def fn(item):
                a = at(item, 0)
                return a >= u
            j = find_index(curve.points, fn)
            a, b = take(at(curve.points, j - 1), 2)
            c, d = take(curve.points[j], 2)
            rise = b + div((d - b) * (u - a), c - a)
        bars.append(blockOn(x + u, y, z, t, leg + rise, 0.11))
    for v in [y, spring - t, y + leg * transom]:
        bars.append(blockOn(x, v, z + 0.015, w, t, 0.092))
    emit(K, g, frame, concat(*bars), Obj(name="sashBars"))

def grille(K, g, mat, x, y, z, w, h, n, rows):
    rods = series(n, lambda i: blockOn(x + (div(i + 0.5, n) - 0.5) * w, y, z, 0.024, h, 0.03))
    for v in rows:
        rods.append(blockOn(x, y + h * v, z + 0.015, w, 0.032, 0.038))
    emit(K, g, mat, concat(*rods), Obj(name="ironwork"))

def lettering(sheet=undefined, text=undefined, x=undefined, y=undefined, width=undefined, cap=undefined, ink=undefined,
        face=undefined):
    if face is undefined:
        face = "plate"
    line = fitText(face, text, width, Obj(cap=cap, tracking=0.045, limit=1))
    sheet.text(move(line.contours, x - line.width / 2, y + line.cap / 2), ink)

def raisedLine(atlas, g, text, y, z, width, cap, ink, depth):
    line = fitText("plate", text, width, Obj(cap=cap, tracking=0.045, limit=1))
    for item in line.glyphs:
        contours = item.contours
        atlas.cutOut(g, ink, contours, depth, Obj(x=-line.width / 2, y=y - line.cap / 2, z=z,
            metal=True)).name = "raisedLetter"

def bezel(opts, g, w, h, z):
    K, m = opts.K, opts.m
    for d in sides:
        K.box(g, m.silver, d * w / 2, 0, z, 0.029, h, 0.065)
        K.box(g, m.silver, 0, d * h / 2, z, w + 0.029, 0.029, 0.065)
        for e in sides:
            K.cyl(g, m.brass, d * (w / 2 - 0.046), e * (h / 2 - 0.044), z, 0.014, 0.026, 8).rotation.x = halfPi

def numberPlate(atlas, g, text, x, y, z):
    def fn(sheet=undefined, *_):
        sheet.each(lambda *_: [157, 48, 44])
        lettering(sheet, text, 0.135, 0.1, 0.23, 0.13, "#FFFFFF")
    pz = atlas.face(0.27, 0.2, fn, Obj(ppm=400))
    atlas.box(g, "#953128", x, y, z, 0.27, 0.2, 0.036, Obj(faces=Obj(pz=pz))).name = text

# Project the enamel artwork onto the clock and seal.
def enamel(atlas, g=undefined, geo=undefined, face=undefined, project=undefined, x=undefined, y=undefined, z=undefined):
    src = geo.attributes
    position, uv = src.position, src.uv
    for i in irange(position.count):
        uv.setXY(i, *project(position.getX(i), position.getY(i), position.getZ(i)))
    return atlas.piece(g, geo, [[0, position.count, face, False]], "matte", x, y, z)

def flagpole(opts, g, x, z, national):
    K, m = opts.K, opts.m
    pole = K.group(g, x, 0, z)
    emit(K, pole, m.silver, turned([[0.124, 0], [0.124, 0.18], [0.08, 0.29], [0.069, 0.54], [0.055, 0.58], [0.034,
        9.88]], 14), Obj(name="flagstaff"))
    K.egg(pole, m.brass, 0, 9.93, 0, 0.082, 0.11, 0.082, 10)
    K.rod(pole, m.silver, [0.066, 1.21, 0], [0.044, 9.8, 0], 0.008, 6)
    return createFlag(K, pole, Obj(name="Türk bayrağı" if national else "yellowFlag",
        variant="turkish" if national else "plain", color=undefined if national else "#F7C82A",
        seed=31 if national else 32, x=-0.041, y=8.725, yaw=2.48, width=1.5, height=1))

def streetClock(opts, g):
    K, m, atlas = opts.K, opts.m, opts.atlas
    post = K.anchor(g, "streetClock", -6.46, 0, 2.48)
    emit(K, post, m.iron, turned([[0.17, 0], [0.17, 0.09], [0.13, 0.14], [0.115, 0.51], [0.14, 0.55], [0.14, 0.6],
        [0.073, 0.69], [0.062, 3.76], [0.098, 3.83], [0.098, 3.88], [0.055, 3.93], [0.013, 4.16]], 16))
    for y in [0.6, 2.8, 3.76]:
        K.cyl(post, m.brass, 0, y, 0, 0.101, 0.041, 14)
    def scroll(points, r, *_):
        return K.pipe(post, m.iron, [[x, y, 0] for x, y, *_ in points], r, 7, False, 36)
    scroll([[0, 3.79], [0.38, 3.79], [0.97, 3.79], [1.19, 3.81], [1.24, 3.96], [1.15, 4.01], [1.1, 3.94]], 0.029)
    scroll([[0.19, 3.08], [0.12, 3.04], [0.07, 3.13], [0.18, 3.23], [0.34, 3.46], [0.53, 3.68], [0.73, 3.72], [0.77,
        3.61], [0.68, 3.61]], 0.022)
    scroll([[0.04, 3.75], [0.18, 3.67], [0.32, 3.73], [0.35, 3.89], [0.23, 3.96], [0.17, 3.89], [0.24, 3.83]], 0.018)
    K.box(post, m.iron, 0.92, 3.71, 0, 0.09, 0.19, 0.1)
    dial = K.anchor(post, "clockDial", 0.92, 3.25, 0)
    K.cyl(dial, m.iron, 0, 0, 0, 0.404, 0.16, 48).rotation.x = halfPi
    def fn(s=undefined, *_):
        s.each(lambda *_: [250, 242, 213])
        for i in range(60):
            a = i * math.pi / 30
            def point(r, *_):
                return [0.5 + r * math.sin(a), 0.5 - r * math.cos(a)]
            s.line([point(0.475), point(0.451 if i % 5 else 0.426)], 0.005 if i % 5 else 0.012, "#272323")
            if i % 5 == 0:
                lettering(s, js_text(got if truthy(got := i / 5) else 12), *point(0.353), 0.137, 0.091, "#201F1C",
                    "roman")
    face = atlas.face(1, 1, fn, Obj(ppm=320))
    for d in sides:
        side = K.group(dial)
        if d < 0:
            side.rotation.y = math.pi
        K.ring(side, m.brass, 0, 0, 0.078, 0.366, 0.021, 44, 6).rotation.x = 0
        disk = K.T.CylinderGeometry(0.35, 0.35, 0.014, 44)
        enamel(atlas, side, disk, face, lambda x, y, z: [0.5 + x / 0.7, 0.5 - z / 0.7], 0, 0, 0.086).rotation.x = halfPi
        for angle, len_, z in [[-55, 0.165, 0.099], [60, 0.239, 0.109]]:
            hand = K.group(side, 0, 0, z)
            hand.rotation.z = -angle * math.pi / 180
            emit(K, hand, m.iron, plate([[-0.012, -0.032], [-0.019, 0.086], [0, len_], [0.019, 0.086], [0.012, -0.032]],
                0.01))
        K.cyl(side, m.brass, 0, 0, 0.117, 0.022, 0.016, 10).rotation.x = halfPi

def garden(opts, g):
    K, m = opts.K, opts.m
    for d in sides:
        bed = K.group(g, d * 4.23, 0, 1.29)
        K.boxOn(bed, m.stone, 0, 0, 0, 4.84, 0.36, 1.94)
        K.boxOn(bed, m.wood, 0, 0.36, -0.04, 4.58, 0.05, 1.56)
        K.box(bed, m.white, 0, 0.37, 0.89, 4.88, 0.088, 0.21)
        pickets = []
        tips = []
        for i in range(-14, 14 + 1):
            x = i * 0.168
            z = 0.889
            bend = 0.046 * (-1 if rem(i, 2) else 1)
            def section(u, y=undefined, r=undefined, *_):
                return [[u - r, y, z - r], [u + r, y, z - r], [u + r, y, z + r], [u - r, y, z + r]]
            pickets.append(loft([section(x, 0.398, 0.018), section(x, 0.59, 0.016), section(x + bend, 0.9, 0.016),
                section(x, 1.23, 0.016), section(x, 1.36, 0.014)]))
            tips.append(loft([section(x, 1.35, 0.014), section(x, 1.407, 0.037), section(x, 1.52, 0.003)]))
        emit(K, bed, m.iron, concat(*pickets, *tips), Obj(name="lanceFence"))
        for y in [0.55, 1.22]:
            K.box(bed, m.iron, 0, y, 0.889, 4.8, 0.045, 0.06)
        for x in [-2.37, 0, 2.37]:
            K.boxOn(bed, m.iron, x, 0.39, 0.889, 0.063, 1.13, 0.063)
            K.egg(bed, m.iron, x, 1.53, 0.889, 0.06, 0.074, 0.06, 8)
        for i in range(6):
            x = (i - 2.5) * 0.706
            h = 0.61 + scatter(d, i) * 0.47
            K.cylOn(bed, m.wood, x, 0.39, 0, 0.038, h * 0.74, 6)
            for j in range(6):
                a = j * 2.4
                r = 0.16 + scatter(i, j) * 0.146
                K.egg(bed, m.leaf if j % 3 else m.olive, x + 0.227 * math.cos(a), h + 0.058 * j, 0.25 * math.sin(a), r,
                    r * 1.31, r, 7).rotation.z = math.cos(a) * 0.48

    palm = K.anchor(g, "datePalm", 4.09, 0.405, 1.25)
    bark = [[0.205, 0]]
    for i in range(17):
        bark.extend([[0.155 + i * 0.002, 0.137 * i + 0.021], [0.211, 0.137 * i + 0.13]])
    emit(K, palm, m.wood, turned(bark, 10))
    # Paired leaflets follow the droop and twist of each frond.
    for i_2 in range(16):
        frond = K.group(palm, 0, 2.22 + i_2 * 0.024, 0)
        frond.rotation.y = 2.4 * i_2
        reach = (2.08 - 0.073 * i_2) / (1 + 0.8 * abs(math.sin(frond.rotation.y)))
        def path(t, *_):
            return [reach * t, 3.37 * t - (3.6 - 0.161 * i_2) * t * t, 0.104 * t * math.sin(4 * t + i_2)]
        K.pipe(frond, m.olive, series(7, lambda j: path(j / 6)), 0.023, 5, False, 10)
        leaves = []
        for j in range(12):
            for d_2 in sides:
                t = 0.135 + j * 0.069 + d_2 * 0.009
                length = 0.16 + 0.39 * math.sin(math.pi * t)
                x_2, y_2, z_2 = take(path(t), 3)
                def section(u, w=undefined, *_):
                    a = x_2 + length * u * 0.41
                    b = y_2 + u * (0.13 - t * 0.19) - 0.26 * u * u
                    c = z_2 + length * d_2 * u
                    return [[a - w, b, c], [a, b + 0.014, c], [a + w, b, c], [a, b - 0.008, c]]
                leaves.append(loft([section(0, 0.019), section(0.45, 0.058), section(1, 0.004)]))
        emit(K, frond, [m.leaf, m.olive, m.tips][i_2 % 3], concat(*leaves), Obj(name="palmLeaflets"))

def healthSign(ctx, g):
    K, m, atlas = ctx.K, ctx.m, ctx.atlas
    sign = K.anchor(g, "İSTANBUL SEYAHAT SAĞLIĞI MERKEZİ", 0, 7.85, 0.37)
    blue = "#133970"
    red = "#A62936"
    white = "#FFFBED"
    for x in [-2.64, 2.64]:
        K.box(sign, m.white, x, -0.77, -0.68, 0.12, 1.14, 0.12)
        K.rod(sign, m.silver, [x, -0.39, -0.14], [x, -1.08, -0.68], 0.056)
    K.box(sign, m.white, 0, -0.73, -0.62, 6.47, 0.13, 1.19)
    w = 1.18
    def fn(sheet=undefined, *_):
        sheet.each(lambda *_: rgb(blue))
        for y in [0.036, 0.914]:
            fill(sheet, rectPath(0, y, w, 0.037), red)
        lettering(sheet, "İSTANBUL", w / 2, 0.228, w * 0.78, 0.2, white)
        lettering(sheet, "SEYAHAT SAĞLIĞI MERKEZİ", w / 2, 0.645, w * 0.945, 0.34, white)
    side = atlas.face(w, 0.99, fn, Obj(ppm=216))
    atlas.box(sign, blue, 0, 0, -0.584, 6.42, 0.99, 1.18, Obj(faces=Obj(nx=side, px=side))).name = sign.name
    bezel(ctx, sign, 6.42, 0.99, 0.016)
    for d in sides:
        atlas.box(sign, red, 0, d * 0.44, 0.013, 6.38, 0.037, 0.02)
    raisedLine(atlas, sign, "İSTANBUL", 0.243, 0.006, 5, 0.2, white, 0.045)
    raisedLine(atlas, sign, "SEYAHAT SAĞLIĞI MERKEZİ", -0.157, 0.006, 6.06, 0.34, white, 0.066)
    emit(K, sign, m.iron, plate([[-1.06, 0.48], [-0.47, 1.03], [0.47, 1.03], [1.06, 0.48]], 0.16, -0.09))
    def fn_2(s=undefined, *_):
        s.each(lambda *_: rgb(white))
        for r in [0.466, 0.329]:
            fill(fill(s, ellipse(0.5, 0.5, r), red), ellipse(0.5, 0.5, r - 0.018), white)
        for i in range(16):
            a = i * math.pi / 8
            fill(s, [starPath(0.5 + 0.399 * math.cos(a), 0.5 + 0.399 * math.sin(a), 0.033, 0.014, 5)], red)
        fill(fill(s, ellipse(0.5, 0.39, 0.114), red), ellipse(0.538, 0.37, 0.09), white)
        fill(s, [starPath(0.606, 0.342, 0.047, 0.02, 5)], red)
        s.line([[0.27, 0.51], [0.5, 0.593], [0.73, 0.51]], 0.045, red).line([[0.5, 0.49], [0.5, 0.753]], 0.03, red)
    seal = atlas.face(1, 1, fn_2)
    disk = K.T.CylinderGeometry(0.452, 0.452, 0.121, 36)
    enamel(atlas, sign, disk, seal, lambda x, y, z: [0.5 + x / 0.904, 0.5 - z / 0.904], 0, 0.959,
        0.019).rotation.x = halfPi
    K.ring(sign, m.silver, 0, 0.959, 0.079, 0.452, 0.018, 40, 6).rotation.x = 0

def healthOffice(ctx, g):
    K, m, atlas = ctx.K, ctx.m, ctx.atlas
    door = Obj(x=0, y=0.48, w=2.88, h=5.28, profile="drop", sharpness=0.585, segments=20)
    windows = [Obj(x=x, y=1.38, w=1.27, h=4.19, profile="drop", sharpness=0.72, segments=18) for x in [-4.96, -2.88,
        2.88, 4.96]]
    K.boxOn(g, m.peach, 0, 0, -5.2, 13.6, 6.54, 6.8)
    lane = K.anchor(g, "clinicLane", 0, 0, -10.35)
    lane.rotation.y = math.pi
    bays = series(5, lambda i: Obj(x=(i - 2) * 2.55, y=1.32, w=1.47, h=3.84, profile="drop", sharpness=0.64,
        segments=16))
    course(K, lane, m.peach, 13.6, 0, 6.54, bays)
    for d in sides:
        K.boxOn(lane, m.peach, d * 6.617, 0, -1.05, 0.366, 6.54, 1.38)
    for o in bays:
        curve = openingCurve(o)
        spring = o.y + o.h - curve.rise
        sash(ctx, lane, o, m.white, m.pane, Obj(clinic=True, divisions=3))
        emit(K, lane, m.white, archRing(curve, 0.133, 0.158), Obj(x=o.x, y=spring, z=0.043))
        for d in sides:
            K.boxOn(lane, m.white, o.x + d * 0.801, o.y, 0.034, 0.133, spring - o.y, 0.11)
        K.box(lane, m.stone, o.x, o.y, 0.079, 1.896, 0.129, 0.26)
        grille(K, lane, m.iron, o.x, o.y, 0.04, o.w, spring - o.y, 7, [0.12, 0.51, 0.93])
    K.box(lane, m.white, 0, 6.39, -0.76, 13.6, 0.245, 1.894)
    K.box(lane, m.stone, 0, 0.413, 0.034, 13.6, 0.826, 0.138)
    for d in sides:
        K.boxOn(g, m.peach, d * 6.614, 0, -1.085, 0.372, 6.54, 1.43)
    K.box(g, m.peach, 0, 6.43, -1.085, 12.856, 0.22, 1.43)
    course(K, g, m.peach, 13.6, 0, 6.54, [door, *windows], 0.37)
    for o in [door, *windows]:
        x, y, w, h = o.x, o.y, o.w, o.h
        curve = openingCurve(o)
        spring = y + h - curve.rise
        trim = 0.177 if o is door else 0.133
        emit(K, g, m.white, archRing(curve, trim, 0.158), Obj(x=x, y=spring, z=0.043, name="pointedHood"))
        for d in sides:
            u = x + d * (w + trim) / 2
            K.boxOn(g, m.white, u, y, 0.033, trim, spring - y, 0.11)
            K.box(g, m.white, u, spring, 0.074, trim + 0.111, 0.125, 0.216)
        if o is door:
            sash(ctx, g, o, m.white, m.pane, Obj(entrance=True, z=-0.292, divisions=6, transom=0.97, barWidth=0.062))
            K.box(g, m.white, 0, spring - 0.19, -0.224, w, 0.38, 0.076)
            K.box(g, m.white, 0, spring + 0.41, -0.257, 2.54, 0.047, 0.09)
            K.box(g, m.white, 0, spring + 0.95, -0.257, 1.76, 0.05, 0.09)
            for d in sides:
                u = d * 0.576
                K.boxOn(g, m.white, d * 1.291, 0.48, -0.228, 0.292, 3.32, 0.119)
                K.boxOn(g, m.white, u, 0.48, -0.176, 1.141, 1.6, 0.106)
                K.boxOn(g, m.white, u, 3.644, -0.176, 1.141, 0.146, 0.106)
                for e in sides:
                    K.boxOn(g, m.white, u + e * 0.506, 2.08, -0.176, 0.129, 1.564, 0.106)
                K.box(g, m.stone, u, 1.158, -0.11, 0.911, 1.092, 0.032)
                K.box(g, m.white, u, 1.158, -0.088, 0.82, 0.994, 0.033)
                K.box(g, m.iron, u, 1.89, -0.109, 0.262, 0.057, 0.059)
                K.rod(g, m.brass, [d * 0.102, 1.71, -0.084], [d * 0.102, 2.04, -0.084], 0.023)
                K.boxOn(g, m.white, d * 1.774, 3.91, 0.048, 0.1, 2.13, 0.092)
            K.box(g, m.white, 0, 6.04, 0.056, 3.648, 0.094, 0.13)
            K.box(g, m.white, 0, 3.93, 0.079, 3.69, 0.113, 0.194)
        else:
            sash(ctx, g, o, m.white, m.pane, Obj(clinic=True, divisions=3, transom=0.82))
            grille(K, g, m.iron, x, y, 0.042, w, spring - y, 7, [0.09, 0.29, 0.48, 0.69, 0.89])
            K.box(g, m.white, x, y, 0.073, 1.71, 0.13, 0.29)
    for i in range(3):
        depth = 1.95 - i * 0.363
        K.boxOn(g, m.white, 0, i * 0.16, depth / 2 - 0.34, 3.31 - i * 0.094, 0.16, depth).name = "marbleStep"
        K.box(g, m.stone, 0, 0.16 * i + 0.121, depth - 0.34, 3.326 - i * 0.094, 0.027, 0.051)
    for y, h, d in [[6.24, 0.066, 0.119], [6.39, 0.181, 0.229], [6.54, 0.089, 0.377]]:
        K.box(g, m.white, 0, y, 0, 13.58, h, d)
    createRoof(K, g, Obj(type="hipped", name="healthOfficeRoof", y=6.51, z=-5.12, width=13.18, depth=10.3, pitch=0.404,
        eave=0.13, cover=m.tile, wood=m.ridge))
    rolls = []
    for i in range(-27, 27 + 1):
        x = i * 0.24
        run = min(5.23, 6.69 - abs(x))
        rolls.append(bar([x, 6.65, 0.16], [x, 6.65 + run * math.tan(0.404), 0.16 - run], 0.051, 6))
    emit(K, g, m.ridge, concat(*rolls), Obj(name="roofTiles"))
    numberPlate(atlas, g, "31", -1.98, 2.16, 0.044)
    healthSign(ctx, g)
    garden(ctx, g)
    streetClock(ctx, g)
    return [flagpole(ctx, g, 3.251 * d, 2.419, d == -1) for d in sides]

def authorityEntry(ctx, g):
    K, m, atlas = ctx.K, ctx.m, ctx.atlas
    frame = m.shell
    roomBehind(ctx, g, Obj(x=0, y=0, w=2.97, h=2.65), Obj(entrance=True))
    K.box(g, m.stone, 0, 0.027, 0.445, 2.97, 0.054, 1.5)
    for d in sides:
        K.boxOn(g, m.pane, d * 1.47, 0, 0.586, 0.039, 2.54, 1.193)
        K.boxOn(g, m.sky, d * 1.168, 0, 1.132, 0.594, 2.54, 0.03)
        K.boxOn(g, m.pane, d * 0.45, 0, 1.115, 0.885, 2.54, 0.036)
        for u in [0.905, 1.483]:
            K.boxOn(g, frame, d * u, 0, 1.16, 0.093, 2.55, 0.114)
        K.box(g, frame, d * 1.48, 2.654, 0.56, 0.095, 0.126, 1.39).rotation.x = 0.143
        K.cyl(g, frame, d * 0.486, 1.27, 1.141, 0.101, 0.029, 16).rotation.x = halfPi
    K.boxOn(g, frame, 0, 0, 1.161, 0.066, 2.54, 0.085)
    K.box(g, frame, 0, 2.532, 1.274, 3.291, 0.078, 0.115)
    K.box(g, m.stone, 0, 2.654, 0.64, 3.27, 0.069, 1.358).rotation.x = 0.143
    K.box(g, m.white, 0, 2.786, 0.182, 3.23, 0.128, 0.373)
    K.box(g, m.cream, 0, 2.74, -0.18, 2.97, 0.18, 0.36)
    sash(ctx, g, Obj(x=0, y=2.83, w=2.97, h=2.488), m.wood, m.sky, Obj(divisions=4))
    for d in sides:
        K.boxOn(g, m.cream, d * 0.941, 2.83, -0.119, 0.337, 2.44, 0.45)
    grille(K, g, m.iron, 0, 2.846, -0.023, 1.57, 2.4, 10, [0.07, 0.34, 0.62, 0.91])
    numberPlate(atlas, g, "33", 12.256, 3.465, 0.035)

def crest(ctx, g):
    K, m, atlas = ctx.K, ctx.m, ctx.atlas
    head = K.anchor(g, "harbourCrest", 0, 13.48, 0.836)
    outline = [[-5.633, 0], [-5.633, 0.978], [-3.13, 0.978], [-2.788, 1.08], [-2.565, 1.326], [-2.32, 2.283], [-1.92,
        2.283], [-1.92, 2.92], [-0.945, 2.92], [-0.945, 3.344]]
    def mirror(a):
        return [*a, *[[-x, y] for x, y, *_ in reverse(slice_of(a))]]
    emit(K, head, m.cream, plate(mirror(outline), 0.568, -0.241), Obj(name="steppedParapet"))
    trim = [[-1.921, 0.072], [-1.921, 2.159], [-0.765, 2.159], [-0.765, 2.417]]
    K.pipe(head, m.brown, [[x, y, 0.108] for x, y, *_ in mirror(trim)], 0.035, 6, False, 50)
    for i in range(-1, 1 + 1):
        x = i * 0.974
        h = 1.531 if i else 1.766
        K.boxOn(head, m.wood, x, 0.19, 0.093, 0.62, h, 0.16).name = "slitVent"
        K.boxOn(head, m.dark, x, 0.227, 0.186, 0.526, h - 0.082, 0.035)
        for j in range(1, 5):
            K.box(head, m.wood, x, 0.19 + j * h / 5, 0.21, 0.543, 0.052, 0.057)
    for d in sides:
        for x, h in [[2.204, 2.616], [5.53, 1.438]]:
            K.boxOn(head, m.shell, x * d, -0.24, 0.054, 0.37, h, 0.537)
            K.egg(head, m.shell, x * d, h - 0.24, 0.061, 0.18, 0.305, 0.22, 10)
            K.boxOn(head, m.brown, x * d, -0.48, 0.061, 0.265, 0.258, 0.452)
    K.box(head, m.brown, 0, 2.919, 0.083, 3.752, 0.103, 0.51)
    K.cyl(head, m.shell, 0, 3.668, -0.047, 0.587, 0.363, 24).rotation.x = halfPi
    K.ring(head, m.blue, 0, 3.778, 0.141, 0.35, 0.041, 24, 6).rotation.x = 0
    K.box(head, m.blue, 0, 3.766, 0.166, 0.064, 0.473, 0.054)
    K.box(head, m.blue, 0, 3.855, 0.165, 0.283, 0.06, 0.06)
    K.pipe(head, m.blue, [[-0.244, 3.705, 0.162], [0, 3.559, 0.162], [0.244, 3.705, 0.162]], 0.033, 6)
    sign = K.anchor(head, "İstanbul Bölge Liman Başkanlığı", 0, 3.285, 0.2515)
    K.box(sign, m.shell, 0, 0, -0.1755, 2.587, 0.628, 0.351)
    bezel(ctx, sign, 2.587, 0.628, 0.004)
    raisedLine(atlas, sign, "İSTANBUL BÖLGE", 0.117, 0, 2.42, 0.181, "#23446B", 0.034)
    raisedLine(atlas, sign, "LİMAN BAŞKANLIĞI", -0.155, 0, 2.42, 0.19, "#23446B", 0.034)
    K.cylOn(head, m.silver, 0, 4.21, 0, 0.038, 0.421, 10, 0.013)

def authorityWindows(ctx, g, bays, width, upper):
    K, m = ctx.K, ctx.m
    levels = [[6.16, 6.955, 9.847], [9.847, 10.433, 13.48]] if upper else [[2.093, 2.974, 6.16]]
    for bottom, y, top, *_ in levels:
        windows = [Obj(x=x, y=bottom, w=2.97, h=y + 2.344 - bottom) if not upper and x == 0 else Obj(x=x, y=y, w=1.835,
            h=2.344) for x in bays]
        course(K, g, m.cream, width, bottom, top, windows)
        for o in windows:
            x, w = o.x, o.w
            if not upper and not x:
                continue
            shade = scatter(x + g.position.x, y)
            sash(ctx, g, o, m.wood, m.sky if shade < 0.29 else m.pane, Obj(divisions=4, transom=0.618, barWidth=0.068,
                blinds=shade < 0.46))
            K.box(g, m.wood, x, y + 0.448, -0.161, w, 0.041, 0.072)
            K.box(g, m.brown, x, y - 0.055, 0.019, w + 0.106, 0.091, 0.259)
            K.box(g, m.stone, x, y - 0.136, 0.02, w + 0.012, 0.076, 0.168)
    for x in bays:
        if not upper and x == 0:
            continue
        y_2 = 7.095 if upper else 3.127
        h = 5.964 if upper else 2.508
        for d in sides:
            K.boxOn(g, m.brown, x + d * 1.211, y_2, 0.024, 0.092, h, 0.116)
            K.boxOn(g, m.shell, x + d * 1.287, y_2 - 0.055, 0.031, 0.055, h + 0.192, 0.079)
            K.box(g, m.brown, x + d * 1.057, y_2, 0.03, 0.302, 0.098, 0.126)
        K.box(g, m.brown, x, y_2 + h, 0.025, 2.507, 0.101, 0.112)
        K.box(g, m.shell, x, y_2 + h + 0.101, 0.064, 2.649, 0.117, 0.157)

def harbourAuthority(ctx, g):
    K, m = ctx.K, ctx.m
    pitch = div(26, 7)
    half = 1.5 * pitch
    bays = series(7, lambda i: (i - 3) * pitch)
    # Leave space along both party walls as well as behind the front offices.
    K.boxOn(g, m.cream, 0, 0, -7, 24.1, 13.48, 10.4)
    # Kemankeş side. Grilled basement lights below timber sashes and a service door.
    rear = K.anchor(g, "portLane", 0, 0, -14.012)
    rear.rotation.y = math.pi
    lights = [Obj(x=x, y=0.3, w=1.764, h=1.39) for x in [x for x in bays if x != 0]]
    course(K, rear, m.limestone, 26, 0, 2.093, [*lights, Obj(x=0, y=0, w=2.97, h=2.093)])
    for o in lights:
        sash(ctx, rear, o, m.wood, m.sky, Obj(depth=0.81))
        grille(K, rear, m.shell, o.x, o.y, -0.04, o.w, o.h, 9, [0.26, 0.73])
    authorityWindows(ctx, rear, bays, 26, False)
    authorityWindows(ctx, rear, bays, 26, True)
    sash(ctx, rear, Obj(x=0, y=0, w=2.97, h=5.318), m.wood, m.pane, Obj(divisions=4, transom=0.51))
    for d in sides:
        K.boxOn(rear, m.sage, d * 0.738, 0, -0.085, 1.413, 2.612, 0.091)
        K.box(rear, m.brass, d * 0.132, 1.212, -0.009, 0.036, 0.46, 0.062)
        K.cylOn(rear, m.brown, d * 12.49, 0, 0.156, 0.074, 13.384, 9)
    for y in [2.093, 6.16, 13.4]:
        K.box(rear, m.shell, 0, y, 0.09, 26, 0.172, 0.255)
    K.box(g, m.cream, 0, 13.4, -7.186, 25.28, 0.16, 13.652)
    cuts = [Obj(x=0, y=0, w=2.97, h=2.093)]
    for x in bays:
        if x == 0:
            continue
        for d in sides:
            u = x + d * 0.516
            cuts.append(Obj(x=u, y=0.297, w=0.602, h=1.366))
            sash(ctx, g, from_end(cuts, -1), m.wood, m.sky, Obj(divisions=1, depth=0.81))
            grille(K, g, m.shell, u, 0.296, -0.056, 0.601, 1.375, 4, [0.225, 0.736])
    course(K, g, m.cream, 26, 0, 2.093, cuts)
    for d in sides:
        K.boxOn(g, m.brown, d * 7.25, 0, 0.036, 11.5, 0.217, 0.175)
    authorityWindows(ctx, g, bays, 26, False)
    authorityEntry(ctx, g)
    # The central oriel projects above the lower office windows on four tapered corbels.
    centre = K.anchor(g, "threeBayOriel", 0, 0, 0.868)
    for d in sides:
        K.boxOn(centre, m.cream, d * (half - 0.084), 6.16, -0.806, 0.168, 7.32, 0.892)
    authorityWindows(ctx, centre, [-pitch, 0, pitch], 2 * half, True)
    for d in sides:
        wing = K.group(g, d * 2.5 * pitch)
        authorityWindows(ctx, wing, [-pitch / 2, pitch / 2], 2 * pitch, True)
        K.boxOn(wing, m.shell, 0, 6.128, 0.044, 0.393, 7.228, 0.137)
        K.boxOn(wing, m.cream, 0, 13.469, -0.165, 2 * pitch, 0.67, 0.335)
        K.box(wing, m.stone, 0, 14.151, -0.143, 2 * pitch, 0.104, 0.492)
        for x in [0, d * 3.32]:
            K.box(wing, m.shell, x, 13.793, 0.025, 0.152, 0.619, 0.137)
        # High, narrow windows on the party walls exposed by the setback and the lane.
        flank = K.group(g, d * 12.95, 0, -7.186)
        flank.rotation.y = d * halfPi
        for bottom, y_2, top in [[0, 2.95, 6.16], [6.16, 6.95, 9.847], [9.847, 10.425, 13.48]]:
            bays_2 = [5.668] if d == -1 and y_2 < 10 else [-4.912, -1.64, 1.64, 5.668]
            openings = [Obj(x=x, y=y_2, h=2.29, w=1.112) for x in bays_2]
            course(K, flank, m.cream, 13.652, bottom, top, openings, 0.31)
            for o in openings:
                sash(ctx, flank, o, m.wood, m.pane, Obj(depth=0.71))
                K.box(flank, m.stone, o.x, y_2 - 0.054, -0.054, 1.382, 0.123, 0.208)
        K.box(flank, m.brown, 0, 13.382, -0.051, 13.652, 0.163, 0.192)
        K.box(flank, m.shell, 0, 13.168, -0.051, 13.652, 0.196, 0.202)
    for part, w, y, reach in [[g, 26, 6.04, 0.18], [centre, 2 * half + 0.17, 6.04, 1.129], [g, 26, 13.42, 0.26],
            [centre, 2 * half + 0.189, 13.42, 1.146]]:
        K.box(part, m.brown, 0, y, 0.187 - reach / 2, w, 0.247, reach)
        K.box(part, m.shell, 0, y + 0.148, 0.214 - reach / 2, w, 0.074, reach + 0.074)
        K.box(part, m.brown, 0, y - 0.176, 0.119 - reach / 2, w, 0.065, reach)
    for i in [-1.5, -0.5, 0.5, 1.5]:
        x = i * pitch
        section = [[-0.06, 5.844], [0.969, 5.844], [0.969, 5.602], [0.856, 5.535], [0.823, 5.378], [0.663, 5.281],
            [0.551, 5.057], [0.469, 4.831], [0.407, 4.495], [0.37, 2.912], [0.279, 2.618], [-0.06, 2.618]]
        emit(K, g, m.brown, profileX(section, 0.437, x), Obj(name="orielCorbel"))
        K.boxOn(g, m.stone, x, 3.371, 0.409, 0.286, 1.624, 0.094)
        K.box(g, m.stone, x, 5.596, 0.474, 0.503, 0.061, 0.967)
        K.box(g, m.brown, x, 2.685, 0.148, 0.32, 0.211, 0.387)
        K.egg(g, m.brown, x, 2.491, 0.149, 0.089, 0.137, 0.086, 8)
        K.boxOn(centre, m.brown, x, 11.554, 0.041, 0.141, 1.697, 0.153)
        K.egg(centre, m.brown, x, 11.542, 0.041, 0.068, 0.158, 0.076, 8)
    createRoof(K, g, Obj(name="harbourRoof", type="hipped", width=25.67, depth=13.68, y=13.51, z=-7.04, pitch=0.296,
        eave=0.096, cover=m.tile, wood=m.ridge))
    K.boxOn(g, m.cream, -8.66, 14.28, -6.289, 0.779, 2.293, 0.887)
    K.box(g, m.stone, -8.66, 16.594, -6.289, 0.918, 0.106, 1.017)
    crest(ctx, g)

# Merkez Han has broad glazed bays between paired piers and narrow groups of three.
# Coloured tiles sit behind the cornices and fill the panels between the attic windows.
def tilePanel(atlas):
    def fn(s=undefined, *_):
        s.each(lambda *_: [61, 101, 116])
        for i in range(4 + 1):
            for j in range(6 + 1):
                x = div(i, 4)
                y = div(j, 6)
                fill(s, [starPath(x, y, 0.098, 0.057, 8)], "#9FB4B7")
                fill(s, [starPath(x, y, 0.075, 0.038, 8)], "#294F65")
                fill(s, ellipse(x, y, 0.022, 0.019, 8), "#CBA470")
    tile = atlas.face(1, 1, fn, Obj(ppm=192))
    def fn_2(g=undefined, x=undefined, y=undefined, z=undefined, w=undefined, h=undefined, *_):
        atlas.box(g, "#426372", x, y, z, w, h, 0.05, Obj(faces=Obj(pz=tile))).name = "faience"
    return fn_2

def balcony(opts, g, x, y, w, balustrade):
    K, m = opts.K, opts.m
    metal = m.shell if balustrade else m.iron
    z = 0.44 if balustrade else 0.286
    K.box(g, m.shell, x, y - 0.063, z / 2, w + 0.18, 0.126, z + 0.174)
    K.box(g, m.stone, x, y - 0.161, z / 2, w + 0.055, 0.074, z + 0.091)
    if balustrade:
        n = math.ceil(w / 0.265)
        emit(K, g, metal, concat(*series(n, lambda i: turned([[0.083, 0], [0.083, 0.098], [0.063, 0.133], [0.079, 0.23],
            [0.052, 0.363], [0.051, 0.605], [0.091, 0.669], [0.091, 0.714]], 7, x + w * (div(i + 0.5, n) - 0.5), z))),
            Obj(y=y, name="balusters"))
        K.box(g, metal, x, y + 0.737, z, w + 0.137, 0.103, 0.265)
    else:
        grille(K, g, metal, x, y, z, w, 0.746, math.ceil(w / 0.134), [0.067, 0.746, 0.869])
        K.box(g, metal, x, y + 0.748, z, w + 0.075, 0.059, 0.061)
    for d in sides:
        t = 0.166 if balustrade else 0.047
        K.boxOn(g, metal, x + d * w / 2, y, z, t, 0.752, t)
        K.box(g, metal, x + d * w / 2, y + 0.738, z / 2, t, t, z)

def pilaster(opts, g, x):
    K, m = opts.K, opts.m
    K.boxOn(g, m.limestone, x, 8.141, 0.023, 0.746, 10.224, 0.394)
    emit(K, g, m.shell, turned([[0.317, 8.227], [0.32, 8.49], [0.36, 8.544], [0.353, 8.687], [0.297, 8.801], [0.265,
        10.815], [0.227, 17.583], [0.261, 17.635], [0.266, 17.802], [0.339, 18.082], [0.351, 18.157], [0.403, 18.198],
        [0.403, 18.275]], 14, x, 0.205), Obj(name="engagedColumn"))
    for y in [8.936, 9.283, 9.63, 9.977, 10.324, 10.671, 17.353, 17.525]:
        K.cyl(g, m.stone, x, y, 0.203, 0.303 if y < 11 else 0.255, 0.057, 14)
    for d in sides:
        K.ring(g, m.shell, x + d * 0.244, 18.019, 0.554, 0.093, 0.034, 12, 5).rotation.x = 0
        K.cyl(g, m.stone, x + d * 0.244, 18.019, 0.553, 0.064, 0.068, 10).rotation.x = halfPi
    K.box(g, m.shell, x, 18.311, 0.186, 0.867, 0.094, 0.865)

awning = Obj(z=0.359, height=0.117, depth=0.937, pitch=0.307)

def hanBay(ctx, g, bay, openings, panel):
    K, m = ctx.K, ctx.m
    x, wide, width, corner = bay.x, bay.wide, bay.width, bay.corner
    door, arch, *upper = openings
    sash(ctx, g, door, m.iron, m.pane, Obj(entrance=True, divisions=4 if wide else 3, barWidth=0.078))
    if wide:
        grille(K, g, m.iron, x, 0.036, -0.021, door.w, 3.354, 17, [0.03, 0.23, 0.408, 0.54, 0.798, 0.937])
        for j in range(-2, 2 + 1):
            for i in range(3):
                K.box(g, m.iron, x + j * 0.44, 0.687 + i * 0.899, 0.009, 0.31, 0.31, 0.046).rotation.z = math.pi / 4
    else:
        K.box(g, m.green, x, 2.75, awning.z, door.w + 0.13, awning.height, awning.depth).rotation.x = awning.pitch
        K.box(g, m.green, x, 2.527, 0.788, door.w + 0.129, 0.197, 0.067)
        if x > 0:
            shop = K.anchor(g, "awningLettering", x, 2.527, 0.824)
            raisedLine(ctx.atlas, shop, "PUNTO", 0, 0, 0.673, 0.102, "#F7EDE0", 0.008)
        for d in sides:
            K.rod(g, m.iron, [x + door.w * d * 0.49, 2.176, 0], [x + door.w * d * 0.49, 2.539, 0.779], 0.019, 6)
    sash(ctx, g, arch, m.iron, m.sky, Obj(divisions=4 if wide else 3))
    head = openingCurve(arch)
    emit(K, g, m.shell, archRing(head, 0.28 if wide else 0.093, 0.419 if wide else 0.15, Obj(count=15 if wide else 0,
        joint=0.014)), Obj(x=x, y=arch.y + arch.h - head.rise, z=0.065, name="archStones"))
    K.box(g, m.stone, x, arch.y - 0.073, 0.063, arch.w + 0.21, 0.139, 0.32)
    if wide:
        for d in sides:
            pilaster(ctx, g, x + d * (2.153 if corner else width / 2 - 0.378))
    for i in range(len(upper)):
        o = upper[i]
        w, y, h = o.w, o.y, o.h
        curve = openingCurve(o)
        top = y + h
        sash(ctx, g, o, m.iron, m.sky if scatter(x, y) < 0.38 else m.pane, Obj(divisions=4 if wide else 2,
            barWidth=0.055, transom=0.837))
        for d in sides:
            K.boxOn(g, m.shell, x + d * (w / 2 + 0.068), y, 0.021, 0.122, h - default(get(curve, "rise"), 0), 0.164)
        if curve:
            emit(K, g, m.shell, archRing(curve, 0.142, 0.218), Obj(x=x, y=top - curve.rise, z=0.033))
            K.box(g, m.shell, x, top + 0.074, 0.103, 0.153, 0.233, 0.149)
        else:
            K.box(g, m.shell, x, top + 0.068, 0.071, w + 0.343, 0.143, 0.284)
            K.box(g, m.stone, x, top + 0.18, 0.097, w + 0.556, 0.083, 0.396)
            if i == 0 or wide:
                panel(g, x, top + 0.327, 0.023, w + 0.093, 0.176)
        if i == 0 and not wide:
            K.box(g, m.stone, x, y - 0.058, 0.068, w + 0.229, 0.102, 0.337)
        else:
            balcony(ctx, g, x, y + 0.02, w + 0.187, i == 3 and wide)
        if i == 2 and not wide:
            for d in sides:
                a = x + d * w * 0.433
                emit(K, g, m.shell, profileX([[-0.023, y - 0.163], [0.337, y - 0.163], [0.302, y - 0.269], [0.204,
                    y - 0.321], [0.114, y - 0.541], [-0.023, y - 0.559]], 0.188, a))

def hanOpenings(opts=undefined, *_):
    x, wide, width = opts.x, opts.wide, opts.width
    w = 2.72 if wide else width * 0.473
    return [Obj(x=x, y=0.063, w=2.56 if wide else width * 0.707, h=3.35), Obj(x=x, y=4.243,
        w=2.811 if wide else width * 0.705, h=2.872, profile="segmental", rise=0.68 if wide else 0.383, segments=16),
        Obj(x=x, y=8.527, w=w, h=2.649), Obj(x=x, y=11.963, w=w, h=2.831), Obj(x=x, y=15.502, w=w + 0.127, h=2.697,
        profile="segmental", rise=0.419, segments=14), merge(Obj(x=x, y=19.467, w=2.633 if wide else w, h=2.462),
        Obj(profile="segmental", rise=0.803, segments=16) if wide else Obj())]

def hanWall(ctx, g, width, bays, panel):
    K, m = ctx.K, ctx.m
    cuts = [hanOpenings(v) for v in bays]
    levels = [0, 3.716, 7.959, 11.758, 15.315, 18.98, 23.273]
    for i in range(len(levels) - 1):
        course(K, g, m.limestone, width, levels[i], levels[i + 1], [ops[i] for ops in cuts])
    for i_2, bay in pairs(bays):
        hanBay(ctx, g, bay, cuts[i_2], panel)
    if len(bays) == 1:
        return
    for i_2 in range(1, len(bays)):
        a = at(bays, i_2 - 1)
        b = bays[i_2]
        if a.wide or b.wide:
            continue
        x = (a.x + b.x) / 2
        K.boxOn(g, m.shell, x, 8.293, 0.004, 0.47, 10.318, 0.164)
        K.boxOn(g, m.shell, x, 18.952, 0.041, 1.025, 3.274, 0.168)
        panel(g, x, 20.605, 0.137, 0.858, 2.889)
        K.box(g, m.shell, x, 22.089, 0.068, 1.182, 0.139, 0.354)
    for item in bays:
        x, wide = item.x, item.wide
        if wide:
            continue
        for d in sides:
            K.boxOn(g, m.shell, x + d * 0.99, 19.095, 0.062, 0.14, 3.034, 0.233)
    # Rusticated joints stop at the jambs.
    for i_2 in range(1, 18 + 1):
        y = 0.411 * i_2
        left = -width / 2
        for openings in cuts:
            o = next((t for t in openings if y > t.y and y < t.y + t.h), undefined)
            if not o:
                continue
            right = o.x - o.w / 2
            K.box(g, m.stone, (left + right) / 2, y, 0.006, right - left, 0.031, 0.029)
            left = o.x + o.w / 2
        K.box(g, m.stone, (left + width / 2) / 2, y, 0.006, width / 2 - left, 0.031, 0.029)

def hanTerrace(opts, g):
    K, m = opts.K, opts.m
    K.boxOn(g, m.cool, 17.6, 23.639, -12.72, 13.14, 2.327, 7.367)
    K.boxOn(g, m.pane, 16.715, 23.639, -7.304, 14.91, 2.327, 0.043)
    K.boxOn(g, m.sky, 9.281, 23.639, -11.843, 0.042, 2.327, 9.121)
    K.boxOn(g, m.iron, 10.145, 23.639, -16.341, 1.77, 2.327, 0.125)
    K.boxOn(g, m.iron, 24.11, 23.639, -8.159, 0.12, 2.327, 1.753)
    for i in range(5):
        x = 10.87 + i * 2.938
        K.cylOn(g, m.iron, x, 23.89, -8.17, 0.065, 0.72, 8)
        K.cyl(g, m.wood, x, 24.61, -8.17, 0.542, 0.067, 14)
        K.box(g, m.iron, x, 25.612, -8.17, 0.018, 0.52, 0.018)
        K.egg(g, m.shell if i % 2 else m.opal, x, 25.32, -8.17, 0.159, 0.128, 0.159, 8)
    for i in range(-5, 5 + 1):
        K.boxOn(g, m.iron, 16.715 + i * 1.469, 23.686, -7.25, 0.102, 2.288, 0.124)
    for i in range(6 + 1):
        K.boxOn(g, m.iron, 9.234, 23.686, -7.365 - i * 1.46, 0.12, 2.288, 0.095)
    K.box(g, m.iron, 16.715, 25.959, -11.76, 15.682, 0.213, 9.848)
    K.box(g, m.stone, 16.715, 26.092, -11.76, 15.782, 0.081, 9.977)
    for x, z in [[5, -3.29], [8.63, -3.657], [25.831, -4.114], [3.491, -13.739]]:
        K.cylOn(g, m.wood, x, 23.617, z, 0.112, 1.419, 8, 0.075)
        for j in range(7):
            a = j * 2.4
            r = 0.65 + scatter(x, j) * 0.532
            K.egg(g, m.leaf if j % 3 else m.olive, x + r * math.sin(a), 24.864 + scatter(z, j) * 0.58,
                z + r * math.cos(a), r, 0.564, r, 8)

def merkezHan(ctx, root):
    K, m, atlas = ctx.K, ctx.m, ctx.atlas
    panel = tilePanel(atlas)
    # Keep even the ends of the awnings inside the lot.
    inset = awning.z + (awning.depth * math.cos(awning.pitch) + awning.height * math.sin(awning.pitch)) / 2
    g = K.group(root, inset)
    radius = 4.5
    depth = 23
    width = 31 - inset
    half = 1.84
    # A flat window chord in a quarter-circle bay. The cheeks and projecting
    # string courses continue around the corner from the quay into the lane.
    reach = math.sqrt(radius * radius - half * half)
    def arc(a, r=undefined, *_):
        if r is undefined:
            r = radius
        return [radius + r * math.sin(a), -radius + r * math.cos(a)]
    def point(x, z=undefined, *_):
        return [radius + (x - z) * math.sqrt(0.5), -radius + (x + z) * math.sqrt(0.5)]
    core = [[1.8, -depth], [1.8, -radius], point(-half, reach - 1.8), point(half, reach - 1.8), [radius, -1.8], [width,
        -1.8], [width, -depth]]
    emit(K, g, m.limestone, slab(core, 0, 23.273), Obj(name="hanBlock"))
    K.boxOn(g, m.limestone, 1.08, 0, -depth + 0.09, 1.44, 23.273, 0.18)
    K.boxOn(g, m.limestone, width - 0.09, 0, -1.08, 0.18, 23.273, 1.44)
    angle = math.asin(half / radius)
    for d in sides:
        edge = -halfPi if d < 0 else 0
        inner = -math.pi / 4 + d * angle
        cheek = series(8, lambda i: arc(edge + (inner - edge) * i / 7))
        cheek.extend([point(d * half, reach - 0.36), arc(edge, radius - 0.36)])
        emit(K, g, m.limestone, slab(cheek, 0, 23.273), Obj(name="roundedCorner"))
    cx, cz = take(point(0, reach), 2)
    corner = K.anchor(g, "cornerBay", cx, 0, cz)
    corner.rotation.y = -math.pi / 4
    hanWall(ctx, corner, 2 * half, [Obj(x=0, width=2 * half, wide=True, corner=True)], panel)
    nameplate = K.anchor(corner, "Merkez Han", 0, 3.762, 0.123)
    K.box(nameplate, m.blue, 0, 0, -0.064, 2.867, 0.472, 0.128)
    bezel(ctx, nameplate, 2.867, 0.472, 0.005)
    raisedLine(atlas, nameplate, "MERKEZ HAN", 0, 0, 2.61, 0.286, "#E7CA86", 0.049)
    front = K.group(g, (width + radius) / 2)
    lane = K.group(g, 0, 0, -(depth + radius) / 2)
    lane.rotation.y = -halfPi
    for wall, span, count in [[front, width - radius, 3], [lane, depth - radius, 2]]:
        centre = 4.994
        step = div(span - centre, 2 * count)
        bays = [Obj(x=0, width=centre, wide=True)]
        for d in sides:
            for i in irange(count):
                bays.append(Obj(x=d * (centre / 2 + (i + 0.5) * step), width=step))
        hanWall(ctx, wall, span, sort(bays, lambda a, b: a.x - b.x), panel)
        n = iround(span / 0.314)
        dentils = series(n, lambda i: blockOn(span * (div(i + 0.5, n) - 0.5), 22.279, 0.127, 0.179, 0.219, 0.263))
        emit(K, wall, m.shell, concat(*dentils), Obj(name="corniceDentils"))
    for bottom, top, out, mat in [[7.519, 7.623, 0.14, m.stone], [7.623, 7.972, 0.295, m.shell], [7.972, 8.083, 0.456,
            m.stone], [8.083, 8.238, 0.519, m.shell], [18.67, 18.767, 0.182, m.stone], [18.767, 18.935, 0.286, m.shell],
            [18.935, 19.048, 0.401, m.stone], [22.463, 22.578, 0.318, m.shell], [22.578, 22.717, 0.429, m.stone],
            [22.717, 22.87, 0.507, m.shell], [23.273, 23.763, 0.128, m.limestone], [23.763, 23.891, 0.246, m.shell]]:
        outline = [[-out, -depth], *series(19, lambda i: arc(-halfPi + halfPi * i / 18, radius + out)), [width, out]]
        if bottom >= 23.273:
            outline.append([width, -depth])
        else:
            outline.extend([[width, -0.04], [radius, -0.04], point(half, reach - 0.04), point(-half, reach - 0.04),
                [0.04, -radius], [0.04, -depth]])
        emit(K, g, mat, slab(outline, bottom, top), Obj(name="curvedCornice"))
    hanTerrace(ctx, g)

def buildKarakoyEast(K, parent, opts=undefined):
    """Add only the three east frontage buildings. All coordinates are local to parent."""
    opts = default(opts, Obj())
    slice = opts.slice
    if slice is undefined:
        slice = False
    root = K.anchor(parent, "KarakoyEast")
    ctx = Obj(K=K, m=finishes(K), atlas=createSheetAtlas(K))
    health = K.anchor(root, "İstanbul Seyahat Sağlığı Merkezi", 19.2, 0, -2.5)
    port = K.anchor(root, "İstanbul Bölge Liman Başkanlığı", 39, 0, 0)
    han = K.anchor(root, "Merkez Han", 80 if slice else 58, 0, 0)
    # Runtime handles only. The scene already owns the flag groups through their poles.
    define_property(root.userData, "flags", Obj(value=healthOffice(ctx, health)))
    harbourAuthority(ctx, port)
    merkezHan(ctx, han)
    ctx.atlas.finish()
    K.applyShadowDefaults(root)
    for part in [health, port, han]:
        K.bakeStaticGroup(part)
    return root

