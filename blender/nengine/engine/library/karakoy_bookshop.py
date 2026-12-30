# SPDX-License-Identifier: MIT
# Translated from src/library/karakoy_bookshop.js. Do not edit.
import math
from ..js import Obj, Uint8Array, assign, div, fill, irange, map_with, merge, rem, text as js_text, undefined
from .arch.geometry import emit, plate, shell
from .streetscape.atlas import createSheetAtlas
from .streetscape.brush_lettering import strokeCaps, strokeContours
from .streetscape.raster import (ellipse, move, rectPath, rgb, stream)

sides = [-1, 1]
halfPi = math.pi / 2

def ground(sheet, colour, *_):
    base = rgb(colour)
    return sheet.each(lambda *_: base)

# Original jacket designs. A single twelve-triangle volume shows the cover,
# printed spine and cut edges whether shelved, stacked or stood on a ledge.
def editions(atlas):
    titles = ["İSTANBUL", "HALİÇ", "KARAKÖY", "MODA", "BEYOĞLU", "SURLAR", "VAPUR", "GALATA", "ADALAR", "BOĞAZİÇİ",
        "KIYILAR", "BALAT", "KADIKÖY", "FENER", "KÖPRÜ", "ÜSKÜDAR"]
    inks = ["#C93228", "#1C6667", "#EBBC47", "#F3E8CB", "#354566", "#A44C38", "#225784", "#DF8342", "#8DBFBC",
        "#273439", "#E0C591", "#FAEFE4", "#672D39", "#D46536", "#48594C", "#F2D460"]
    paper = "#F4E9D4"
    black = "#262129"
    def cut(w, h=undefined, *_):
        def fn(sheet=undefined, *_):
            ground(sheet, paper)
            def rule(v, t, *_):
                return rectPath(0, v, w, t) if w > h else rectPath(v, 0, t, h)
            for i in range(1, 10):
                fill(sheet, rule(i * 0.003, 0.0009), "#C9B598")
            for v in [0, 0.03]:
                fill(sheet, rule(v, 0.002), "#756657")
        return atlas.face(w, h, fn, Obj(ppm=650))
    edges = cut(0.16, 0.032)
    foreEdge = cut(0.032, 0.24)
    def fn(title, i):
        colour = inks[i]
        ink = black if i in (2, 3, 7, 8, 10, 11, 15,) else paper
        type_ = strokeCaps(title, Obj(cap=0.021, width=0.132, dance=0, s=0.16))
        def fn(sheet=undefined, *_):
            ground(sheet, colour)
            def band(x, y=undefined, w=undefined, h=undefined, c=undefined, *_):
                if c is undefined:
                    c = ink
                return fill(sheet, rectPath(x, y, w, h), c)
            sun = inks[rem(i + 3, len(inks))]
            fill(sheet, ellipse(0.08, 0.126, 0.062), sun)
            if rem(i, 3) == 0:
                # A ferry in profile, with its cabin windows cut out in the ground colour.
                fill(sheet, [[[0.012, 0.143], [0.15, 0.143], [0.126, 0.16], [0.035, 0.16]]], ink)
                band(0.036, 0.121, 0.088, 0.02)
                band(0.07, 0.098, 0.015, 0.02)
                for k in range(7):
                    band(0.041 + k * 0.0115, 0.126, 0.008, 0.008, colour)
            elif rem(i, 3) == 1:
                band(0.057, 0.111, 0.046, 0.077)
                band(0.05, 0.103, 0.06, 0.008)
                fill(sheet, [[[0.048, 0.099], [0.08, 0.046], [0.112, 0.099]]], ink)
                for k in range(3):
                    band(0.064 + k * 0.013, 0.119, 0.006, 0.017, colour)
            else:
                for k in range(6):
                    y = 0.113 + k * 0.013
                    sheet.line([[0.012, y], [0.056, y - 0.019], [0.107, y], [0.15, y - 0.015]], 0.005, ink)
            band(0.015, 0.201, 0.13, 0.002)
            band(0.061, 0.216, 0.038, 0.006)
            fill(sheet, strokeContours(type_, (0.16 - type_.width) / 2, 0.038), ink)
        cover = atlas.face(0.16, 0.24, fn, Obj(ppm=650))
        def fn_2(sheet=undefined, *_):
            ground(sheet, colour)
            fill(sheet, move(strokeContours(type_), 0.009, 0.042, 0.76, halfPi), ink)
            fill(sheet, rectPath(0.003, 0.02, 0.026, 0.004), ink)
            fill(sheet, rectPath(0.01, 0.202, 0.012, 0.014), ink)
            fill(sheet, rectPath(0, 0.231, 0.032, 0.009), inks[rem(i + 5, len(inks))])
        spine = atlas.face(0.032, 0.24, fn_2, Obj(ppm=650))
        return Obj(colour=colour, faces=Obj(nx=spine, px=foreEdge, py=edges, ny=edges, pz=cover))
    list_ = map_with(titles, fn)
    # The scarlet shelves carry books wrapped in kraft paper, tied with a sprig.
    def fn_2(sheet=undefined, *_):
        ground(sheet, "#D3A567")
        fill(sheet, rectPath(0, 0, 0.045, 0.059), "#A3432E")
        for y in [0.111, 0.12]:
            sheet.line([[0, y], [0.16, 0.115]], 0.003, "#735136")
        sheet.line([[0.042, 0.2], [0.115, 0.054]], 0.003, "#49462B")
        for x in [0.063, 0.096]:
            sheet.line(ellipse(x, 0.114, 0.016, 0.013)[0], 0.003, "#795129")
        for i in range(6):
            fill(sheet, ellipse(0.101 + i * 0.004, 0.07 - i * 0.007, 0.008), "#9C3224")
    parcel = atlas.face(0.16, 0.24, fn_2, Obj(ppm=500))
    return Obj(list=list_, parcel=Obj(colour="#C6925F", faces=Obj(pz=parcel)))

def stock(atlas, *_):
    src = editions(atlas)
    list_, parcel = src.list, src.parcel
    random = stream(732)

    def book(g, title, x, y, z=undefined, w=undefined, h=undefined, t=undefined):
        volume = atlas.box(g, title.colour, x, y, z, w, h, t, title)
        volume.name = "book"
        return volume

    def row(g=undefined, x=undefined, y=undefined, width=undefined, *_):
        left = x - width / 2
        remaining = 0
        title = undefined
        height = undefined
        thickness = undefined
        while left < x + width / 2:
            if (remaining := remaining - 1) + 1 <= 0:
                remaining = math.floor(random.range(2, 8)) if random() < 0.35 else 0
                title = random.pick(list_)
                height = random.range(0.192, 0.275)
                thickness = random.range(0.018, 0.046)
            if left + thickness > x + width / 2:
                break
            w = height * 0.69
            z = 0.278 - w / 2 + random.range(-0.019, 0.009)
            book(g, title, left + thickness / 2, y + height / 2, z, w, height, thickness).rotation.y = halfPi
            left += thickness + 0.0015

    def stack(g, x, y, z, count, yaw=undefined, *_):
        if yaw is undefined:
            yaw = 0
        title = random.pick(list_)
        w = random.range(0.147, 0.196)
        t = random.range(0.015, 0.033)
        for i in irange(count):
            b = book(g, title, x + random.range(-0.004, 0.004), y + (i + 0.5) * t, z, w, w * 1.42, t)
            b.rotation.set(-halfPi, yaw + random.range(-0.035, 0.035), 0, "YXZ")

    def display(g, x, y=undefined, z=undefined, wrapped=undefined, yaw=undefined, *_):
        if yaw is undefined:
            yaw = 0
        tilt = -0.24
        h = 0.258
        t = 0.032
        centre = y + (h * math.cos(tilt) - t * math.sin(tilt)) / 2
        book(g, parcel if wrapped else list_[0], x, centre, z, 0.184, h, t).rotation.set(tilt, yaw, 0, "YXZ")

    return Obj(row=row, stack=stack, display=display, random=random)

def plaque(atlas, g, text, x, y, z, width, height, *_):
    dark = "#252122"
    def fn(sheet=undefined, *_):
        line = strokeCaps(text, Obj(cap=height * 0.43, width=width * 0.9, dance=0))
        fill(ground(sheet, dark), strokeContours(line, (width - line.width) / 2, height * 0.72), "#FDE9C5")
    face = atlas.face(width, height, fn, Obj(ppm=320))
    atlas.box(g, dark, x, y, z, width, height, 0.012, Obj(faces=Obj(pz=face)))

def cases(opts, g, start, end, count, red=False):
    K, m, books, atlas = opts.K, opts.m, opts.books, opts.atlas
    timber = m.red if red else K.m.ebony
    pitch = div(end - start, count)
    K.boxOn(g, timber, (start + end) / 2, 0, 0.015, end - start, 2.44, 0.03)
    K.boxOn(g, timber, (start + end) / 2, 0, 0.157, end - start, 0.13, 0.254)
    for i in irange(0, count, last=True):
        x = start + i * pitch
        K.boxOn(g, timber, x, 0, 0.176, 0.036, 2.44, 0.308)
        if i == count:
            break
        cx = x + pitch / 2
        for j in range(7 + 1):
            y = 0.16 + j * 0.325
            K.box(g, timber, cx, y - 0.015, 0.178, pitch - 0.036, 0.03, 0.304)
            if j == 7:
                break
            if red:
                K.box(g, m.red, cx, y + 0.013, 0.316, pitch - 0.036, 0.026, 0.024)
                K.box(g, m.red, cx, y + 0.076, 0.212, pitch - 0.045, 0.152, 0.034)
                for k in range(-1, 1 + 1):
                    books.display(g, cx + k * pitch * 0.29, y, 0.25, True)
            else:
                books.row(g, cx, y, pitch - 0.065)
        if not red:
            label = ["İBB YAYINLARI", "YENİ ÇIKANLAR", "ÇOK SATANLAR", "EDEBİYAT"][i % 4]
            plaque(atlas, g, label, cx, 2.39, 0.337, pitch - 0.05, 0.09)

def shopWalls(c, shop):
    K, m, books, atlas = c.K, c.m, c.books, c.atlas
    rear = K.anchor(shop, "partition", 0, 0, 56.07)
    K.box(rear, m.wood, 0, 2.75, 0, 2.6, 0.5, 0.14)
    plaque(atlas, rear, "İSTANBUL KİTAPÇISI", 0, 2.664, 0.077, 2.46, 0.235)
    for s in sides:
        K.box(rear, m.wood, s * 4.4, 1.5, 0, 6.2, 3, 0.14)
        wall = K.group(rear, s * 4.4, 0, 0.07)
        cases(c, wall, -1.93, 1.93, 4)
        cases(c, wall, -2.97, -1.978, 1, True)
        cases(c, wall, 1.978, 2.97, 1, True)

        # Local +Z faces the shop on both sides. Keep the shell's round reveals
        # exposed, with a low sill and three copies of the featured edition.
        side = K.anchor(shop, "windowCases", 7.48 * s, 0, 61.225)
        side.rotation.y = -s * halfPi
        for mid in [-3.85, 0, 3.85]:
            cases(c, side, mid - 0.825, mid + 0.825, 2)
        for x in [-1.925, 1.925]:
            hole = ellipse(0, 1.53, 0.996, 0.996, 64)
            lining = plate(rectPath(-1.08, 0.34, 2.16, 2.22)[0], 0.035, 0.024, hole)
            emit(K, side, K.m.ebony, lining, Obj(name="windowLining", x=x))
            K.boxOn(side, K.m.ebony, x, 0, 0.177, 2.16, 0.36, 0.354)
            for d in sides:
                K.box(side, m.red, x + d * 0.54, 0.187, 0.359, 1.073, 0.292, 0.019)
            for j in range(-1, 1 + 1):
                lift = 0 if j else 0.028
                if lift:
                    K.boxOn(side, m.wood, x, 0.36, 0.184, 0.215, lift, 0.207)
                K.boxOn(side, K.m.ebony, x + j * 0.484, 0.36 + lift, 0.143, 0.105, 0.136, 0.04)
                books.display(side, x + j * 0.484, 0.36 + lift, 0.18, False, -j * 0.18)

def islands(opts, shop):
    K, m, books = opts.K, opts.m, opts.books
    for s in sides:
        island = K.anchor(shop, "newEditions", s * 2.19, 0, 61.2)
        K.boxOn(island, K.m.ebony, 0, 0, 0, 1.23, 0.096, 6.06)
        K.boxOn(island, K.m.mahogany, 0, 0.096, 0, 1.338, 0.674, 6.2)
        for d in sides:
            for j in range(-5, 5 + 1):
                K.box(island, m.wood, d * 0.682, 0.433, j * 0.563, 0.028, 0.667, 0.557)
            for j in range(-1, 1 + 1):
                K.box(island, m.wood, j * 0.461, 0.433, d * 3.114, 0.456, 0.667, 0.03)
        K.roundedSlab(island, m.wood, 0, 0.77, 0, 1.454, 0.051, 6.32, 0.028)
        for i in range(6):
            for j in range(-9, 9 + 1):
                copies = math.floor(books.random.range(1, 6))
                books.stack(island, (i - 2.5) * 0.231, 0.821, j * 0.327, copies, math.pi if j < 0 else 0)

        rack = K.anchor(shop, "lowShelves", s * 5.06, 0, 61.2)
        for d in sides:
            for z in [-2.33, 0, 2.33]:
                K.boxOn(rack, m.black, d * 0.411, 0, z, 0.029, 0.851, 0.031)
        for y in [0.125, 0.489, 0.853]:
            K.box(rack, m.black, 0, y - 0.025, 0, 0.82, 0.027, 4.708)
            K.box(rack, m.wood, 0, y - 0.009, 0, 0.791, 0.018, 4.696)
            for i in range(-1, 1 + 1):
                for j in range(14):
                    books.stack(rack, 0.242 * i, y, (j - 6.5) * 0.326, math.floor(books.random.range(2, 6)))

def ceiling(opts, shop, *_):
    K, m = opts.K, opts.m
    ceiling = K.anchor(shop, "waveCeiling")
    # Profile runs across the room. Shadow gaps separate successive bays.
    for i in range(5):
        def face(h, start=undefined, depth=undefined, *_, i=i):
            if start is undefined:
                start = 0
            if depth is undefined:
                depth = 1.89
            def fn(u=undefined, v=undefined, *_):
                x = (u - 0.5) * 14.76
                return [x, h + 0.138 * math.cos(x * math.pi / 3), 56.23 + i * 1.982 + start + v * depth]
            return fn
        emit(K, ceiling, m.white, shell(72, 1, face(2.78), face(2.845)), Obj(name="acousticRaft"))
        if i < 4:
            def seam(h):
                return face(h, 1.887, 0.098)
            emit(K, ceiling, m.black, shell(72, 1, seam(2.81), seam(2.83)), Obj(name="ceilingReveal"))
    for s in sides:
        for x in [s * 1.56, s * 5.15]:
            K.box(ceiling, m.white, x, 2.616, 61.18, 0.045, 0.043, 9.26)
            for j in range(-3, 3 + 1):
                z = 61.18 + j * 1.409
                K.cyl(ceiling, m.white, x, 2.75, z, 0.009, 0.49, 6)
                lamp = K.group(ceiling, x, 2.524, z)
                lamp.rotation.z = s * (0.56 if rem(j, 2) else -0.41)
                K.cyl(lamp, m.white, 0, 0, 0, 0.074, 0.134, 12)
                K.cyl(lamp, m.lit, 0, -0.068, 0, 0.059, 0.005, 12)
        for z in [58.64, 61.2, 63.76]:
            for d in sides:
                K.cyl(ceiling, m.black, 2.19 * s + d * 0.75, 2.728, z, 0.0045, 0.54, 5)
            K.box(ceiling, m.white, s * 2.19, 2.451, z, 1.96, 0.061, 0.107)
            K.box(ceiling, m.lit, s * 2.19, 2.417, z, 1.91, 0.008, 0.086)

def frontage(opts, shop):
    K, m = opts.K, opts.m
    wall = K.anchor(shop, "terraceFront", 0, 0, 66.2)
    start = 1.333
    pitch = (7.487 - start) / 5
    K.box(wall, m.bronze, 0, 2.958, 0, 15.02, 0.084, 0.134)
    K.box(wall, m.bronze, 0, 2.443, 0, 15.02, 0.078, 0.148)
    K.box(wall, m.glass, 0, 2.699, 0, 2.6, 0.434, 0.022)
    K.box(wall, m.bronze, 0, 2.39, -0.097, 5.6, 0.095, 0.117)
    for s in sides:
        for j in range(5 + 1):
            post = start + pitch * j
            K.boxOn(wall, m.bronze, s * post, 0, 0, 0.066, 2.916, 0.117)
            if j == 5:
                break
            x = s * (post + pitch / 2)
            K.boxOn(wall, m.bronze, x, 0, 0, pitch - 0.066, 0.09, 0.124)
            K.boxOn(wall, m.glass, x, 0.09, 0, pitch - 0.066, 2.314, 0.022)
            K.boxOn(wall, m.glass, x, 2.482, 0, pitch - 0.066, 0.434, 0.022)
        # Sliding leaves parked on the shop side, with no threshold across the route.
        door = K.anchor(wall, "slidingLeaf", s * 1.989, 0, -0.113)
        K.boxOn(door, m.glass, 0, 0.108, 0, 1.225, 2.189, 0.018)
        for d in sides:
            K.boxOn(door, m.bronze, d * 0.641, 0.014, 0, 0.057, 2.334, 0.061)
            x = -s * 0.532
            K.cyl(door, m.steel, x, 1.054, 0.069 * d, 0.014, 0.648, 9)
            for y in [0.811, 1.297]:
                K.rod(door, m.steel, [x, y, 0], [x, y, 0.069 * d], 0.011, 7)
        K.boxOn(door, m.bronze, 0, 0.014, 0, 1.225, 0.094, 0.061)
        K.boxOn(door, m.bronze, 0, 2.297, 0, 1.225, 0.051, 0.061)

def balustrade(opts, terrace):
    K, m = opts.K, opts.m
    edge = 7.8
    front = 72.026
    rear = 66.256

    def run(x=undefined, z=undefined, width=undefined, yaw=undefined):
        rail = K.anchor(terrace, "glassRail", x, 0, z)
        rail.rotation.y = yaw
        count = math.ceil(width / 1.34)
        pitch = div(width, count)
        K.boxOn(rail, m.bronze, 0, 0, 0, width, 0.103, 0.098)
        K.boxOn(rail, m.steel, 0, 0.103, 0, width, 0.018, 0.084)
        K.box(rail, m.steel, 0, 1.103, 0, width, 0.043, 0.058)
        for j in range(count):
            cx = (j + 0.5) * pitch - width / 2
            K.boxOn(rail, m.glass, cx, 0.121, 0, pitch - 0.012, 0.961, 0.023)
            K.boxOn(rail, m.edge, cx + pitch / 2 - 0.007, 0.121, 0, 0.004, 0.961, 0.024)

    run(0, front, edge * 2 + 0.058, 0)
    for s in sides:
        run(s * edge, (front + rear) / 2, front - rear - 0.058, halfPi)
        run(s * (edge + 7.48) / 2, rear, edge - 7.48 + 0.058, 0)

def chair(opts, table, angle=undefined, distance=undefined):
    K, m = opts.K, opts.m
    seat = K.anchor(table, "terraceChair", -math.sin(angle) * distance, 0, -math.cos(angle) * distance)
    seat.rotation.y = angle
    K.roundedSlab(seat, m.black, 0, 0.399, 0, 0.449, 0.023, 0.433, 0.061)
    K.roundedSlab(seat, m.cushion, 0, 0.422, 0, 0.439, 0.043, 0.421, 0.055)
    for s in sides:
        x = s * 0.226
        for z in [-0.227, 0.215]:
            K.cylOn(seat, m.black, x, 0, z, 0.015, 0.017, 7)
        K.rod(seat, m.black, [x, 0.003, -0.227], [x, 0.442, -0.164], 0.013, 7)
        K.pipe(seat, m.black, [[x, 0.003, 0.215], [x, 0.416, 0.177], [x, 0.603, 0.149], [x, 0.642, 0.118], [x, 0.642,
            -0.127], [x, 0.621, -0.191]], 0.012, 6, False, 11)
        K.rod(seat, m.black, [x, 0.411, -0.164], [x, 0.815, -0.216], 0.012, 7)
    # The fabric cups the sitter between the two bent rails.
    def back(offset, *_):
        def fn(u, v, *_):
            bow = 4 * u * (1 - u)
            return [0.452 * (u - 0.5), 0.484 + 0.328 * v + 0.012 * bow, -0.174 - 0.042 * v - 0.05 * bow + offset]
        return fn
    emit(K, seat, m.mesh, shell(8, 1, back(-0.002), back(0.002)), Obj(name="wovenBack"))
    for v in [0, 1]:
        curve = [back(0)(j / 4, v) for j in range(5)]
        K.pipe(seat, m.black, curve, 0.011, 6, False, 6)

# A static, low-resolution version of the tea glass profile in drinkware.js.
def tea(opts, table, x, z):
    K, m = opts.K, opts.m
    g = K.anchor(table, "teaGlass", x, 0.76, z)
    K.lathe(g, m.white, [[0, 0], [0.038, 0], [0.064, 0.011], [0.064, 0.015], [0.036, 0.005], [0, 0.005]], 0, 0, 0, 16)
    K.lathe(g, m.glass, [[0, 0], [0.024, 0], [0.028, 0.022], [0.0215, 0.057], [0.03, 0.09], [0.028, 0.09], [0.0195,
        0.057], [0.026, 0.022], [0.023, 0.008], [0, 0.008]], 0, 0.005, 0, 14)
    K.lathe(g, m.tea, [[0, 0.008], [0.023, 0.008], [0.026, 0.022], [0.0195, 0.057], [0.0236, 0.073], [0, 0.073]], 0,
        0.005, 0, 14)
    K.rod(g, m.steel, [-0.044, 0.016, -0.039], [-0.044, 0.016, 0.064], 0.0028, 6)
    K.egg(g, m.steel, -0.044, 0.016, -0.039, 0.009, 0.002, 0.015, 8)

def cafe(c, terrace):
    K, m, books = c.K, c.m, c.books
    random = stream(283)
    for s in sides:
        for x, z, count in [[2.29, 67.72, 3], [4.48, 67.57, 2], [6.61, 67.73, 3], [2.64, 70.46, 2], [5.87, 70.39, 2]]:
            table = K.anchor(terrace, "cafeTable", x * s, 0, z)
            table.rotation.y = random.range(-0.19, 0.19)
            K.cylOn(table, m.black, 0, 0, 0, 0.256, 0.021, 22, 0.245)
            K.cylOn(table, m.black, 0, 0.021, 0, 0.078, 0.054, 14, 0.043)
            K.cylOn(table, m.black, 0, 0.075, 0, 0.042, 0.62, 14)
            K.cylOn(table, m.black, 0, 0.695, 0, 0.148, 0.024, 16)
            K.cylOn(table, K.m.ebony, 0, 0.719, 0, 0.392, 0.033, 32)
            K.cylOn(table, m.top, 0, 0.752, 0, 0.39, 0.008, 32)
            angles = [0, 2.12, -2.12] if count == 3 else [-halfPi, halfPi]
            for angle in angles:
                chair(c, table, angle + random.range(-0.113, 0.113), random.range(0.61, 0.72))
            if random() < 0.34:
                books.stack(table, 0.098, 0.76, -0.107, 1, random.range(-1, 1))
            if count == 3 or z > 70:
                tea(c, table, -0.183, 0.087)

def finishes(K):
    def paint(name, colour=undefined, roughness=0.48, metalness=undefined, extra=undefined):
        if metalness is undefined:
            metalness = 0.04
        return K.mat(colour, roughness, metalness, merge(Obj(name="bookshop." + js_text(name)), extra))
    # One repeat per 7 mm. Mips retain the average weave density at a distance.
    T = K.T
    thread = Uint8Array(8 * 8 * 4)
    for i in range(64):
        fill(thread, 255 if i % 8 < 2 or i < 16 else 0, 4 * i, 4 * i + 4)
    weave = T.DataTexture(thread, 8, 8)
    weave.repeat.set(144, 144)
    assign(weave, Obj(wrapS=T.RepeatWrapping, wrapT=T.RepeatWrapping, minFilter=T.LinearMipmapLinearFilter,
        magFilter=T.LinearFilter, generateMipmaps=True, needsUpdate=True))
    return Obj(mesh=paint("weave", "#17191A", 0.63, 0.14, Obj(transparent=True, alphaMap=weave, depthWrite=False,
        unique=True)), wood=paint("wood", "#FFB976", 0.44, 0.01, Obj(map=K.m.pine.map)), bronze=paint("bronze",
        "#443830", 0.33, 0.57), steel=paint("steel", "#A2A19B", 0.32, 0.68), red=paint("lacquer", "#BC1823", 0.36),
        black=paint("enamel", "#1E2023", 0.4, 0.37), white=paint("ivory", "#F6F2E8", 0.72), lit=paint("diffuser",
        "#FFF4DC", 0.45, 0, Obj(emissive="#FFDE9C", emissiveIntensity=0.76)), glass=paint("glass", "#AADADA", 0.16,
        0.19, Obj(transparent=True, opacity=0.127, depthWrite=False)), edge=paint("glassEdge", "#528077", 0.28, 0.2,
        Obj(transparent=True, opacity=0.49, depthWrite=False)), cushion=paint("canvas", "#C6AC91", 0.88),
        top=paint("laminate", "#A6907B", 0.36), tea=paint("tea", "#8F3518", 0.16, 0))

def buildKarakoyBookshop(K, upper):
    """Upper floor in terminal coordinates. The parent supplies the deck, columns and shell."""
    root = K.anchor(upper, "KarakoyBookshop")
    shop = K.anchor(root, "bookshop")
    terrace = K.anchor(root, "readingTerrace")
    atlas = createSheetAtlas(K, Obj(width=1024))
    c = Obj(K=K, atlas=atlas, m=finishes(K), books=stock(atlas))
    shopWalls(c, shop)
    islands(c, shop)
    ceiling(c, shop)
    frontage(c, shop)
    balustrade(c, terrace)
    cafe(c, terrace)
    atlas.finish()
    K.applyShadowDefaults(root)
    K.bakeStaticGroup(shop)
    K.bakeStaticGroup(terrace)
    return root

