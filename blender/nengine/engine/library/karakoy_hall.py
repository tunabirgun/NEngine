# SPDX-License-Identifier: MIT
# Translated from src/library/karakoy_hall.js. Do not edit.
"""Karaköy passenger hall. Metres above the pier deck, +Z out to sea."""
import math
from ..js import Obj, div, fill, rem, take, text, undefined
from .arch.geometry import emit, loft, profileX, softBlock
from .streetscape.atlas import createSheetAtlas
from .streetscape.lettering import fitText
from .streetscape.raster import (ellipse, move, rectPath, rgb, strokePath)

sides = [-1, 1]
halfPi = math.pi / 2
navy = "#162B44"
white = "#FAF9EA"
teal = "#107D78"
yellow = "#F6B422"
soffit = 3.22

def finishes(K):
    return Obj(enamel=K.mat("#EEECE0", 0.38, 0.19), steel=K.mat("#BAC1BF", 0.29, 0.56), rail=K.mat("#879498", 0.23,
        0.69), trim=K.mat("#525E63", 0.39, 0.46), frame=K.mat("#293239", 0.41, 0.36), black=K.mat("#11181C", 0.54,
        0.09), vinyl=K.mat("#262F33", 0.53, 0.04), ceiling=K.mat("#1C2225", 0.76, 0.1), blue=K.mat("#2C7882", 0.38,
        0.16), glass=K.mat("#8BBDC7", 0.15, 0.07, Obj(transparent=True, opacity=0.27, depthWrite=False)),
        light=K.mat("#FFF9E9", 0.32, 0.06, Obj(emissive="#FFFAEB", emissiveIntensity=1.4)), green=K.mat("#65F399", 0.24,
        0.1, Obj(emissive="#18FF66", emissiveIntensity=0.9)))

def line(sheet, value=undefined, x=undefined, y=undefined, width=undefined, cap=undefined, ink=undefined, face="plate",
        keep=None):
    type_ = fitText(face, value, width, Obj(cap=cap, tracking=0.036))
    fill(sheet, move(type_.contours, x - type_.width / 2, y + type_.cap / 2), ink, Obj(keep=keep))

def paper(sheet, colour):
    base = rgb(colour)
    return sheet.each(lambda *_: base)

def book(sheet, x, y, size, *_):
    for side in sides:
        for i in range(3):
            page = [[0.02, 0.36], [0.022, -0.29], [0.43, -0.42], [0.39, 0.23]]
            fill(sheet, move([[[side * (u + i * 0.065), v + i * 0.085] for u, v in page]], x, y, size), teal)

# Four bays of printed glazing above the admission line.
def bookshop(K, hall, atlas, m):
    g = K.anchor(hall, "bookshopTransom", 0, 4.4, 12)
    def fn(s=undefined, *_):
        paper(s, "#E7E9DD")
        line(s, "İSTANBUL", 3.3, 1.09, 1.95, 0.26, navy, "geometric")
        line(s, "KİTAPÇISI", 5.5, 1.09, 1.95, 0.26, navy, "geometric")
        for x in [1.1, 7.7]:
            book(s, x, 1.08, 0.52)
        line(s, "İSTANBUL", 3.3, 0.28, 1.2, 0.095, navy, "roman")
        line(s, "BÜYÜKŞEHİR BELEDİYESİ", 3.3, 0.43, 1.42, 0.054, navy)
        fill(s, rectPath(5, 0.14, 1, 0.39), navy)
        line(s, "KÜLTÜR AŞ", 5.5, 0.34, 0.84, 0.115, white)
        for i, label in enumerate(["KİTAP", "KAFE", "HEDİYE"]):
            line(s, label, 1.26 + i * 2.2, 1.84, 0.92, 0.12, teal)
        book(s, 0.76, 1.83, 0.24)
        fill(fill(s, ellipse(3.044, 1.824, 0.077, 0.065), teal), ellipse(3.044, 1.824, 0.05, 0.037), "#E7E9DD")
        fill(fill(s, [[[2.81, 1.76], [3.02, 1.76], [2.99, 1.902], [2.84, 1.902]]], teal), rectPath(2.8, 1.924, 0.24,
            0.018), teal)
        for x in [5.02, 5.157]:
            fill(fill(s, rectPath(x, 1.79, 0.109, 0.15), teal), ellipse(x + 0.055, 1.747, 0.054, 0.035), teal)
        line(s, "KARAKÖY", 7.7, 1.84, 1.38, 0.115, navy, "geometric")
    print_ = atlas.face(8.8, 2.16, fn, Obj(ppm=186))
    atlas.box(g, navy, 0, 0, 0, 8.8, 2.16, 0.038, Obj(faces=Obj(nz=print_))).name = "İSTANBUL KİTAPÇISI"
    for x in [-3.3, -1.1, 1.1, 3.3]:
        K.box(g, m.glass, x, 0, -0.029, 2.18, 2.15, 0.012)
    for x in [-4.4, -2.2, 0, 2.2, 4.4]:
        K.box(g, m.frame, x, 0, 0, 0.043, 2.2, 0.105)
    for y in [-1.078, -0.395, 0.395, 1.078]:
        K.box(g, m.frame, 0, y, -0.012, 8.85, 0.041, 0.09)

# The paint between the diode centres stays faintly lit at a distance.
def display(atlas, destination, time=undefined, *_):
    def fn(s=undefined, *_):
        paper(s, "#0E090B")
        def dot(u, v=undefined, *_):
            return 0.44 + 0.56 * min(1, max(0, 1.32 - 4 * ((rem(u * 72, 1) - 0.5) ** 2 + (rem(v * 72, 1) - 0.5) ** 2)))
        red = "#FF392C"
        if time:
            fill(s, strokePath([[0.025, 0.025], [2.395, 0.025], [2.395, 0.335], [0.025, 0.335]], 0.009, True),
                "#D42A21")
            fill(s, rectPath(0.802, 0.026, 0.009, 0.308), "#D42A21")
            line(s, time, 0.414, 0.189, 0.665, 0.184, red, "plate", dot)
        line(s, destination, 1.6 if time else 1.21, 0.188, 1.45 if time else 2.28, 0.168, red, "plate", dot)
    return atlas.face(2.42, 0.36, fn, Obj(ppm=384))

def suspended(K, hall, atlas, m, x, z, yaw, w, face, back, lit=False):
    g = K.anchor(hall, "overheadBoard", x, 2.69, z)
    g.rotation.y = yaw
    h = div(w * face.h, face.w)
    for side in sides:
        K.cylOn(g, m.rail, side * w * 0.34, h / 2, 0, 0.016, soffit + 0.018 - 2.69 - h / 2, 8)
    K.box(g, m.frame, 0, 0, 0, w + 0.07, h + 0.065, 0.105)
    atlas.box(g, "#101517", 0, 0, 0.055, w, h, 0.008, Obj(faces=Obj(pz=face), metal=lit))
    if back:
        atlas.box(g, navy, 0, 0, -0.055, w, h, 0.008, Obj(faces=Obj(nz=back)))
    return g

def wayfinding(atlas, exit):
    def fn(s=undefined, *_):
        paper(s, "#12604C" if exit else navy)
        fill(s, rectPath(0, 0.315, s.w, 0.025), white if exit else yellow)
        fill(fill(s, strokePath([[0.1, 0.161], [0.183, 0.077], [0.266, 0.161]], 0.026), white), rectPath(0.17, 0.083,
            0.026, 0.168), white)
        line(s, "ÇIKIŞ" if exit else "VAPURLAR", 0.8, 0.155, 0.87, 0.123, white)
        line(s, "Exit" if exit else "Ferries", 1.525, 0.155, 0.468, 0.095, white)
    return atlas.face(1.84, 0.34, fn, Obj(ppm=240))

def information(K, hall, atlas, m):
    # Afternoon snapshot of the two inner-city lines via Eminönü.
    routes = [["KADIKÖY", 25], ["EMİNÖNÜ", 25], ["ÜSKÜDAR", 35]]
    def time(mins, *_):
        return text(13 + math.floor(mins / 60)) + ":" + text(rem(mins, 60)).rjust(2, "0")
    boards = []
    exit = wayfinding(atlas, True)
    ferries = wayfinding(atlas, False)
    K.boxOn(hall, m.frame, 0, 2.91, 12, 8.89, 0.39, 0.32)
    for x in [-4.41, -2.2, 0, 2.2, 4.41]:
        K.box(hall, m.black, x, 3.105, 11.837, 0.016, 0.386, 0.012)
    for i, (to, first, *_) in enumerate(routes):
        face = display(atlas, to, time(first))
        board = suspended(K, hall, atlas, m, (1 - i) * 3, 11.855, math.pi, 2.42, face, None, True)
        board.name = text(to) + " " + time(first)
        boards.append(board)
    for side in sides:
        route = "EMİNÖNÜ - KADIKÖY" if side > 0 else "EMİNÖNÜ - ÜSKÜDAR"
        board = suspended(K, hall, atlas, m, side * 6.61, 37.5, -side * halfPi, 3.5, display(atlas, route), None, True)
        board.name = route
        boards.append(board)
    for z in [17.4, 28.2]:
        suspended(K, hall, atlas, m, 0, z, math.pi, 2.13, ferries, exit)
    suspended(K, hall, atlas, m, 0, 47.4, 0, 2.13, exit, None)

    stop = K.anchor(hall, "timetable", -3.65, 0, 15.3)
    stop.rotation.y = -0.34
    def fn(s=undefined, *_):
        fill(fill(paper(s, white), rectPath(0, 0, s.w, 0.229), navy), rectPath(0, 0.229, s.w, 0.026), yellow)
        line(s, "ŞEHİR HATLARI", 0.56, 0.064, 0.9, 0.042, white)
        line(s, "KARAKÖY", 0.56, 0.157, 0.94, 0.084, white, "geometric")
        line(s, "Kalkış saatleri  /  Departures", 0.56, 0.322, 1, 0.056, navy)
        for i, (to, first, *_) in enumerate(routes):
            u = 0.21 + 0.35 * i
            line(s, to, u, 0.433, 0.3, 0.047, navy)
            for row in range(6):
                v = 0.57 + row * 0.13
                if not row % 2:
                    fill(s, rectPath(u - 0.174, v - 0.065, 0.348, 0.13), "#DCE6E8")
                line(s, time(first + (10 if to == "EMİNÖNÜ" else 20) * row), u, v, 0.27, 0.064, navy)
    poster = atlas.face(1.12, 1.35, fn, Obj(ppm=296))
    for x in [-0.526, 0.526]:
        K.boxOn(stop, m.rail, x, 0, 0, 0.22, 0.035, 0.46)
        K.boxOn(stop, m.trim, x, 0.033, 0, 0.072, 0.6, 0.072)
    K.boxOn(stop, m.frame, 0, 0.58, 0, 1.206, 1.44, 0.115)
    atlas.box(stop, navy, 0, 1.3, -0.06, 1.12, 1.35, 0.009, Obj(faces=Obj(nz=poster)))
    return Obj(boards=boards, stop=stop)

# The drum turns about an inclined axis. At rest one arm is horizontal
# across the lane and the other two hang below, fore and aft.
def tripod(K, g, m, side):
    origin = [side * 0.179, 0.824, 0]
    K.rod(g, m.trim, [side * 0.092, 0.911, 0], origin, 0.105, 16)
    K.rod(g, m.rail, origin, [side * 0.2, 0.803, 0], 0.094, 16)
    for i in range(3):
        a = i * math.pi * 2 / 3
        c = math.cos(a)
        def point(r, *_):
            return [origin[0] + side * r * (1 + c) / 2, origin[1] + r * (c - 1) / 2, r * math.sin(a) / math.sqrt(2)]
        K.rod(g, m.rail, point(0.065), point(0.53), 0.0215, 12)
        K.rod(g, m.steel, point(0.062), point(0.113), 0.028, 12)
        K.rod(g, m.black, point(0.526), point(0.538), 0.0216, 10)

def admission(K, hall, atlas, m):
    barrier = K.anchor(hall, "admission", 0, 0, 11.9)
    def fn(s=undefined, *_):
        fill(paper(s, "#0F1922"), rectPath(0.015, 0.016, 0.147, 0.075), "#23495D")
        line(s, "İstanbulkart", 0.0885, 0.052, 0.13, 0.015, white)
        for r in [0.023, 0.036, 0.049]:
            wave = ellipse(0.066, 0.17, r, r, 14, -0.85, 0.85)[0]
            fill(s, strokePath(wave, 0.004), white)
        fill(fill(s, ellipse(0.069, 0.17, 0.006), white), rectPath(0.05, 0.232, 0.077, 0.005), "#7BEAA2")
    reader = atlas.face(0.177, 0.26, fn, Obj(ppm=720))
    def fn_2(s=undefined, *_):
        fill(paper(s, "#135BA4"), ellipse(0.064, 0.032, 0.013), white)
        fill(s, strokePath([[0.062, 0.052], [0.069, 0.085], [0.096, 0.085], [0.112, 0.113], [0.124, 0.108]], 0.011),
            white)
        fill(s, strokePath([[0.066, 0.065], [0.09, 0.065]], 0.009), white)
        fill(s, strokePath(ellipse(0.061, 0.095, 0.031, 0.031, 22, 0.25, 4.36)[0], 0.009), white)
    access = atlas.face(0.148, 0.148, fn_2, Obj(ppm=640))
    gates = []
    for side in sides:
        for i in range(3):
            g = K.anchor(barrier, "turnstile." + text(len(gates)), side * (1.81 + i * 0.855))
            gates.append(g)
            K.boxOn(g, m.trim, 0, 0, 0, 0.254, 0.073, 1.055)
            emit(K, g, m.steel, softBlock(-0.117, 0.117, 0.061, 1.028, -0.515, 0.515, 0.018))
            K.box(g, m.trim, 0, 0.49, -0.517, 0.193, 0.767, 0.007)
            K.box(g, m.steel, 0, 0.487, -0.523, 0.18, 0.746, 0.007)
            for y in [0.163, 0.648]:
                K.cyl(g, m.black, side * 0.046, y, -0.528, 0.013, 0.008, 10).rotation.x = halfPi
            K.box(g, m.black, 0, 0.933, -0.52, 0.112, 0.097, 0.018)
            K.box(g, m.green, 0, 0.933, -0.531, 0.066, 0.007, 0.006)
            for d in sides:
                K.box(g, m.green, side * 0.018, 0.933 + d * 0.014, -0.531, 0.042, 0.008,
                    0.006).rotation.z = -side * d * 0.76
            K.box(g, m.trim, 0, 1.031, 0, 0.227, 0.021, 0.966)
            emit(K, g, m.black, profileX([[-0.492, 1.037], [-0.482, 1.068], [-0.238, 1.176], [-0.2, 1.169], [-0.15,
                1.037]], 0.207))
            pad = atlas.box(g, navy, 0, 1.127, -0.361, 0.177, 0.26, 0.012, Obj(faces=Obj(pz=reader)))
            pad.rotation.set(-1.155, math.pi, 0, "YXZ")
            tripod(K, g, m, side)
            if i == 0:
                atlas.box(g, navy, 0, 0.757, -0.53, 0.148, 0.148, 0.009, Obj(faces=Obj(nz=access)))
        # The centre leaves are parked parallel to the direction of travel.
        x = side * 1.644
        K.cylOn(barrier, m.rail, x, 0, -0.39, 0.034, 1.05, 14)
        K.boxOn(barrier, m.glass, x, 0.196, 0.389, 0.019, 0.798, 1.56)
        for y in [0.201, 0.998]:
            K.rod(barrier, m.rail, [x, y, -0.39], [x, y, 1.17], 0.018)
        K.cylOn(barrier, m.rail, x, 0.204, 1.17, 0.017, 0.79, 10)
        K.box(barrier, m.blue, x, 0.816, 0.39, 0.021, 0.043, 1.54)
        # Outer handrail returns towards the entrance.
        for z in [-2.29, -0.92, 0.55]:
            K.cylOn(barrier, m.rail, side * 4.355, 0, z, 0.032, 0.943, 12)
            K.cylOn(barrier, m.steel, side * 4.355, 0, z, 0.082, 0.024, 14)
        for y in [0.529, 0.94]:
            K.rod(barrier, m.rail, [side * 4.355, y, -2.29], [side * 4.355, y, 0.55], 0.024, 12)
        K.boxOn(barrier, m.glass, side * 4.355, 0.16, -0.87, 0.014, 0.743, 2.81)
    return gates

# A shallow saddle in the pan, a bowed back and a rolled lip at the knees.
# Form one chair and reuse its geometry along all the four-place beams.
def chair(K, m, *_):
    g = K.group()
    rings = [-0.258, -0.242, 0, 0.242, 0.258]
    pan = [[-0.205, 0.411], [-0.196, 0.436], [0.188, 0.455], [0.228, 0.452], [0.244, 0.438], [0.242, 0.415], [0.22,
        0.4], [-0.186, 0.399]]
    back = [[-0.213, 0.52], [-0.176, 0.526], [-0.183, 0.603], [-0.303, 0.933], [-0.324, 0.951], [-0.351, 0.946],
        [-0.365, 0.923], [-0.238, 0.55]]
    for section in [pan, back]:
        def fn(x):
            def fn_2(item_2):
                z, y = take(item_2, 2)
                edge = abs(x) > 0.25
                bow = (x / 0.258) ** 2
                if section is pan:
                    return [x, y + 0.012 * bow - (0.009 if edge and y > 0.43 else 0), z * 0.95 if edge else z]
                return [x, 0.732 + (y - 0.732) * 0.94 if edge else y, z + 0.022 * bow]
            return [fn_2(v) for v in section]
        pad = loft([fn(v) for v in rings])
        emit(K, g, m.vinyl, pad, Obj(crease=0.94))
    shell = [[0.208, 0.387], [0.208, 0.403], [-0.166, 0.408], [-0.2, 0.44], [-0.349, 0.924], [-0.369, 0.929], [-0.22,
        0.428], [-0.184, 0.39]]
    emit(K, g, m.enamel, profileX(shell, 0.515))
    K.box(g, m.enamel, 0, 0.37, 0, 0.166, 0.057, 0.17)
    return g

def seating(K, hall, m):
    place = chair(K, m)
    seats = []
    foot = [[-0.268, 0.012], [0.25, 0.012], [0.24, 0.032], [0.111, 0.056], [0.082, 0.091], [0.056, 0.255], [0.088,
        0.306], [0.092, 0.345], [-0.118, 0.345], [-0.074, 0.25], [-0.12, 0.074], [-0.16, 0.044], [-0.257, 0.034]]
    end = [[0.19, 0.382], [0.18, 0.408], [-0.155, 0.411], [-0.2, 0.452], [-0.35, 0.938], [-0.376, 0.937], [-0.234,
        0.435], [-0.172, 0.377], [-0.082, 0.321], [0.051, 0.322], [0.12, 0.373]]

    def bench(x, z, side, *_):
        g = K.anchor(hall, "seatBeam." + text(len(seats)), x, 0, z)
        g.rotation.y = side * halfPi
        K.box(g, m.trim, 0, 0.339, 0, 2.257, 0.085, 0.094)
        for d in sides:
            leg = d * 0.76
            arm = d * 1.115
            emit(K, g, m.enamel, profileX(foot, 0.102, leg))
            K.boxOn(g, m.trim, leg, 0, -0.009, 0.092, 0.015, 0.485)
            emit(K, g, m.enamel, profileX(end, 0.046, arm))
            K.pipe(g, m.enamel, [[arm, 0.672, -0.277], [arm, 0.668, -0.172], [arm, 0.649, 0.132], [arm, 0.633, 0.169],
                [arm, 0.579, 0.166], [arm, 0.395, 0.088]], 0.018, 8, False, 10)
            K.cyl(g, m.rail, d * 1.14, 0.364, 0, 0.023, 0.012, 10).rotation.z = halfPi
        for i in range(4):
            x_2 = (i - 1.5) * 0.548
            unit = place.clone()
            unit.position.x = x_2
            g.add(unit)
            seats.append(K.anchor(g, "seat." + text(len(seats)), x_2, 0.446, 0))

    for side in sides:
        for z in [21.55, 24.2, 26.85, 29.5, 32.15, 34.8, 40.2, 42.85, 45.5, 48.15, 50.8, 53.45]:
            for facing in sides:
                bench(side * 2.41 + facing * 0.39, z, facing)
        for z in [24.2, 50.65, 61.15]:
            bench(side * 6.86, z, -side)
    bench(-6.86, 16.8, 1)
    return seats

def fittings(K, hall, m):
    for side in sides:
        for z in [21.2, 27.9, 47.5, 55.9, 64.3]:
            post = K.anchor(hall, "hallColumn", side * 4.93, 0, z)
            K.cylOn(post, m.enamel, 0, 0, 0, 0.178, soffit, 24)
            K.cylOn(post, m.rail, 0, 0, 0, 0.197, 0.147, 24)
            K.cylOn(post, m.trim, 0, 0.145, 0, 0.184, 0.016, 24)
            K.cylOn(post, m.steel, 0, soffit - 0.11, 0, 0.19, 0.128, 24, 0.251)
        for z in [20.62, 28.41, 55.33, 64.89]:
            bin = K.anchor(hall, "bin", side * 4.93, 0, z)
            K.cylOn(bin, m.trim, 0, 0, 0, 0.181, 0.056, 20)
            K.cylOn(bin, m.blue, 0, 0.055, 0, 0.182, 0.613, 24, 0.208)
            K.lathe(bin, m.steel, [[0.209, 0.64], [0.218, 0.649], [0.218, 0.705], [0.19, 0.73], [0.125, 0.73], [0.115,
                0.711], [0.115, 0.661], [0.209, 0.64]], 0, 0, 0, 24)
            K.cylOn(bin, m.black, 0, 0.668, 0, 0.118, 0.014, 24)
            for y in [0.1, 0.58]:
                K.cylOn(bin, m.rail, 0, y, 0, 0.19 + 0.042 * y, 0.017, 24)

def ceiling(K, hall, m=undefined):
    g = K.anchor(hall, "suspendedCeiling", 0, soffit, 0)
    start = 12.06
    step = 0.6
    end = start + 90 * step
    stair = start + 14 * step
    # Black acoustic panels in a narrow exposed metal grid. Shorten the
    # eastern runs over the stairwell, including the fittings and the trim.
    K.boxOn(g, m.ceiling, -1.395, 0.015, (start + stair) / 2, 12.09, 0.034, stair - start)
    K.boxOn(g, m.ceiling, 0, 0.015, (stair + end) / 2, 14.88, 0.034, end - stair)
    for i in range(90 + 1):
        short = i < 14
        K.boxOn(g, m.trim, -1.395 if short else 0, 0.003, start + i * step, 12.09 if short else 14.88, 0.016, 0.014)
    for i in range(-12, 12 + 1):
        from_ = stair if i > 7 else start
        K.boxOn(g, m.trim, i * 0.59, 0, (from_ + end) / 2, 0.019, 0.018, end - from_)
    # Glazed windbreak separates the waiting area from the end lobby.
    # A clear central pair of leaves retains a view to the water.
    for s in sides:
        for i in range(5):
            x = s * (1.34 + 1.214 * (i + 0.5))
            K.box(hall, m.glass, x, 1.601, 55.12, 1.188, 3.18, 0.042)
            K.box(hall, m.frame, x - s * 0.601, 1.609, 55.12, 0.054, 3.218, 0.079)
            for y in [0.092, 1.025, 2.48]:
                K.box(hall, m.trim, x, y, 55.12, 1.217, 0.067, 0.074)
    K.box(hall, m.frame, 0, 2.49, 55.12, 2.69, 0.115, 0.102)
    K.box(hall, m.glass, 0, 2.875, 55.12, 2.64, 0.651, 0.042)
    K.boxOn(g, m.frame, 4.638, 0, (start + stair) / 2, 0.04, 0.038, stair - start)
    for side in sides:
        for lane in [3.5, 10.5]:
            x = side * lane * 0.59
            for row in range(2, 89, 6):
                if side > 0 and lane > 7 and row < 14:
                    continue
                z = start + (row + 1.5) * step
                K.box(g, m.frame, x, -0.002, z, 0.143, 0.028, 1.8)
                K.box(g, m.light, x, -0.014, z, 0.083, 0.012, 1.751)
                for d in sides:
                    K.box(g, m.rail, x + d * 0.056, -0.015, z, 0.013, 0.022, 1.777)
        for row in range(7, 90, 12):
            x = side * 5.5 * 0.59
            z = start + (row + 0.5) * step
            K.box(g, m.trim, x, 0.002, z, 0.563, 0.032, 0.551)
            K.box(g, m.black, x, -0.015, z, 0.492, 0.012, 0.494)
            for j in range(-4, 4 + 1):
                K.box(g, m.trim, x, -0.024, z + j * 0.051, 0.473, 0.025, 0.015).rotation.x = 0.54
            K.cyl(g, m.enamel, side * 0.885, -0.002, z, 0.087, 0.035, 16)
            K.cyl(g, m.trim, side * 0.885, -0.03, z, 0.053, 0.025, 16, 0.073)
        for z in [12.55, 36.3, 38.7]:
            x = side * (3.91 if z < 14 else 7.13)
            K.cyl(g, m.trim, x, -0.039, z, 0.109, 0.115, 16)
            K.lathe(g, m.black, [[0, -0.155], [0.046, -0.142], [0.082, -0.113], [0.09, -0.093], [0, -0.093]], x, 0, z,
                16)

def buildKarakoyHall(K, deck):
    """Returns the baked hall group with placement nodes under userData.anchors."""
    hall = K.anchor(deck, "KarakoyHall")
    m = finishes(K)
    atlas = createSheetAtlas(K)
    # The same atlas serves the printed glass and the independently lit LEDs.
    for mat in [atlas.mats.matte, atlas.mats.metal]:
        mat.emissiveMap = mat.map
        mat.emissive.set(0xffffff)
        mat.emissiveIntensity = 1.65 if mat == atlas.mats.metal else 0.19
        mat.roughness = 0.39 if mat == atlas.mats.metal else 0.26
        mat.metalness = 0.08
    bookshop(K, hall, atlas, m)
    src = information(K, hall, atlas, m)
    boards, stop = src.boards, src.stop
    gates = admission(K, hall, atlas, m)
    seats = seating(K, hall, m)
    fittings(K, hall, m)
    ceiling(K, hall, m)
    hall.userData.anchors = Obj(gates=gates, seats=seats, boards=boards, timetable=stop)
    atlas.finish()
    K.applyShadowDefaults(hall)
    K.bakeStaticGroup(hall)
    return hall

