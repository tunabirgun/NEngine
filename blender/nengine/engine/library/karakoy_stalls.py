# SPDX-License-Identifier: MIT
# Translated from src/library/karakoy_stalls.js. Do not edit.
"""Static quay stalls. The long serving face looks along +Z, pavement is y = 0."""
import math
from ..js import (Obj, RangeError, at, div, fill, irange, is_finite, map_with, nil, power, rem, reverse, same,
    text as js_text, truthy, undefined)
from ..core import three as T
from ..core.math import pi, tau
from .common import expose, seat, uid
from .joinery import loft, plate
from .streetscape.atlas import createSheetAtlas
from .streetscape.lettering import fitText
from .streetscape.raster import (ellipse, move, rectPath, roundRect, stream)

sides = [-1, 1]
ivory = "#F7EFD8"
green = "#17563E"
cherry = "#AE1C22"
gold = "#F4C764"
iron = "#354349"
alloy = "#ACB5B1"
blue = "#337DB7"
wrappers = ["#DB4226", "#F5B634", "#489570", "#CE3535", "#3F86AF", "#EC8424", "#855039"]

def stall(K, kind, opts):
    for key in ["x", "y", "z", "yaw"]:
        if at(opts, key) is not undefined and not is_finite(opts[key]):
            raise RangeError(js_text(key) + " must be finite")
    root = K.anchor(None, uid(kind, opts.name))
    atlas = createSheetAtlas(K, Obj(width=1024 if kind == "SimitCart" else 2048))
    glass = K.mat("#B5DCE1", 0.14, 0.12, Obj(name="displayGlass", transparent=True, opacity=0.16, depthWrite=False))
    red = K.mat(cherry, 0.36, 0.14, Obj(name="redEnamel"))
    trim = K.mat("#E7B453", 0.32, 0.49, Obj(name="giltTrim"))
    cream = K.mat(ivory, 0.52, 0.08, Obj(name="ivoryEnamel"))
    metal = K.mat(alloy, 0.37, 0.54, Obj(name="aluminium"))
    def round(p, m=undefined, x=undefined, y=undefined, z=undefined, w=undefined, h=undefined, d=undefined,
            radius=undefined, *_):
        if radius is undefined:
            radius = 0.012
        return K.roundedBox(p, m, x, y, z, w, h, d, Obj(radius=radius, segments=1))

    def finish(parent=undefined, info=undefined, *_):
        atlas.finish(root)
        def fn(o, *_):
            if same(o.material, glass):
                o.castShadow = False
        root.traverse(fn)
        undefined if nil(parent) else parent.add(root)
        return expose(seat(root, opts), Obj(), Obj(), info)

    return Obj(K=K, root=root, atlas=atlas, glass=glass, red=red, trim=trim, cream=cream, metal=metal, round=round,
        finish=finish)

# Sheet coordinates run downwards. Centre the actual outline, including Turkish dots.
def lettering(sheet=undefined, text=undefined, x=undefined, y=undefined, w=undefined, cap=undefined, ink=undefined,
        face=undefined):
    if face is undefined:
        face = "grotesque"
    line = fitText(face, text, w, Obj(cap=cap, tracking=0.04))
    top = math.inf
    bottom = -math.inf
    for contour in line.contours:
        for _, v, *_ in contour:
            top = min(top, v)
            bottom = max(bottom, v)
    sheet.text(move(line.contours, x - line.width / 2, y - (top + bottom) / 2), ink)

def sign(atlas, w=undefined, h=undefined, text=undefined, paper=undefined, ink=undefined, face="grotesque", *_):
    def fn(s=undefined, *_):
        fill(s, rectPath(0, 0, w, h), paper)
        lettering(s, text, w / 2, h / 2, w * 0.94, h * (0.53 if face == "fatserif" else 0.62), ink, face)
    return atlas.face(w, h, fn, Obj(ppm=min(850, div(960, w))))

# The binding follows the cut edge of the fabric, including the returns at each end.
def valance(c, p, w, count, paint, binding, depth):
    edge = []
    for i in irange(0, count * 8, last=True):
        u = div(i, 8)
        edge.append([w * (div(u, count) - 0.5), -0.018 - depth * power(math.sin(pi * rem(u, 1)), 0.72)])
    plate(c.K, p, paint, [[-w / 2, 0], *edge, [w / 2, 0]], -0.008, 0.008)
    plate(c.K, p, binding, [*edge, *reverse([[x, y - 0.009] for x, y, *_ in edge])], -0.009, 0.009)

def awning(c, *_):
    K, root, atlas, metal, round = c.K, c.root, c.atlas, c.metal, c.round
    p = K.anchor(root, "retractableAwning")
    cloth = K.mat(green, 0.9, 0, Obj(name="greenCanvas"))
    slope = math.atan2(0.33, 1.12)
    round(p, cloth, 0, 2.415, 1.63, 4.58, 0.03, math.hypot(0.33, 1.12)).rotation.x = slope
    for i in range(-3, 3 + 1):
        atlas.box(p, "#34694F", 0.57 * i, 2.43, 1.635, 0.013, 0.005, 1.16).rotation.x = slope
    K.rod(p, cloth, [-2.29, 2.588, 1.12], [2.29, 2.588, 1.12], 0.073, 20)
    K.rod(p, metal, [-2.31, 2.24, 2.18], [2.31, 2.24, 2.18], 0.032, 12)
    for side in sides:
        x = side * 2.17
        K.rod(p, metal, [side * 2.26, 2.588, 1.12], [side * 2.314, 2.588, 1.12], 0.081, 16)
        round(p, metal, x, 2.25, 1.1, 0.081, 0.55, 0.087)
        for i in range(2):
            z = 1.12 + i * 0.53
            y = 2.255 - i * 0.058
            a = 0.214 - 0.086 * i
            b = a - 0.086
            for s in sides:
                u = x + s * 0.017
                K.rod(p, metal, [u, y + s * a, z], [u, y - 0.058 - s * b, z + 0.53], 0.017, 8)
                K.rod(p, metal, [x - 0.038, y + s * a, z], [x + 0.038, y + s * a, z], 0.026)
            t = div(a, a + b)
            atlas.rod(p, iron, [x - 0.041, y - t * 0.058, z + t * 0.53], [x + 0.041, y - t * 0.058, z + t * 0.53],
                0.024)
        K.rod(p, metal, [x, 2.09, 2.18], [x, 2.24, 2.18], 0.022)
    hem = K.anchor(p, "awningSkirt", 0, 2.08, 2.207)
    def fn(s=undefined, *_):
        fill(s, rectPath(0, 0, s.w, s.h), green)
        for x, text in [[0.79, "BÜFE"], [2.29, "GAZETE"], [3.79, "BÜFE"]]:
            lettering(s, text, x, 0.09, 1.19, 0.108, ivory)
    fascia = atlas.face(4.58, 0.18, fn, Obj(ppm=380))
    atlas.box(hem, green, 0, 0.09, 0, 4.58, 0.18, 0.018, Obj(faces=Obj(pz=fascia)))
    valance(c, hem, 4.58, 16, cloth, c.cream, 0.058)

def kiosk(c):
    K, root, atlas, metal, cream, glass, round = c.K, c.root, c.atlas, c.metal, c.cream, c.glass, c.round
    p = K.anchor(root, "kiosk")
    round(p, metal, 0, 0.065, 0, 4.45, 0.13, 2.15, 0.025)
    atlas.box(p, "#C2B799", 0, 1.35, -1.024, 4.41, 2.48, 0.1)
    for i in range(-5, 5 + 1):
        atlas.box(p, ivory, i * 0.397, 1.35, -1.076, 0.389, 2.46, 0.019)
    for side in sides:
        x = 2.18 * side
        for z in [-1.03, 0.22, 1.03]:
            round(p, metal, x, 1.36, z, 0.09, 2.53, 0.09)
        for y, h in [[0.55, 0.85], [2.38, 0.46]]:
            round(p, cream, x, y, 0, 0.073, h, 2.06)
        K.box(p, glass, x, 1.56, 0, 0.012, 1.19, 2.06)
        for y in [0.98, 2.15]:
            round(p, metal, x, y, 0, 0.086, 0.048, 2.06)
        for i in range(7):
            atlas.box(p, "#A9A690", x + side * 0.04, 0.3 + i * 0.063, -0.53, 0.012, 0.019, 0.65)
        round(p, metal, side * 1.06, 1.73, 1.03, 0.064, 1.56, 0.075)
    round(p, cream, 0.54, 0.54, 0.83, 3.21, 0.88, 0.49, 0.026)
    for i in range(5):
        atlas.box(p, "#DED6BD", -0.72 + i * 0.63, 0.54, 1.081, 0.595, 0.725, 0.018)
    round(p, metal, 0.54, 0.97, 0.923, 3.23, 0.075, 0.727, 0.029)
    round(p, cream, 0, 2.403, 0, 4.44, 0.276, 2.14)
    round(p, metal, 0, 2.562, 0, 4.55, 0.074, 2.245, 0.028)
    round(p, cream, 0, 2.785, 0, 4.5, 0.39, 2.2, 0.041)
    round(p, metal, 0, 2.994, 0, 4.59, 0.083, 2.27, 0.035)
    for i in range(-6, 6 + 1):
        round(p, metal, i * 0.342, 3.04, 0, 0.042, 0.018, 2.19)
    title = sign(atlas, 3.3, 0.305, "GAZETE BAYİ", ivory, cherry)
    end = sign(atlas, 1.56, 0.305, "BÜFE", ivory, cherry)
    atlas.box(p, ivory, 0, 2.802, 0, 4.51, 0.305, 2.214, Obj(faces=Obj(pz=title, nz=title, px=end, nx=end)))
    awning(c)

def shelving(c):
    K, root, atlas, metal = c.K, c.root, c.atlas, c.metal
    range_ = stream(67)

    def shelves(x, z, w, rows, columns, yaw=0, onCounter=False):
        p = atlas.anchor(root, "stock", x, 0, z, yaw)
        base = 1.0075 if onCounter else 0.84
        height = 2.235 - base
        if not onCounter:
            atlas.box(p, "#B6A78C", 0, 0.485, 0, w, 0.71, 0.27)
        atlas.box(p, "#65594B", 0, base + height / 2, -0.131, w, height, 0.03)
        for s in sides:
            K.box(p, metal, s * (w / 2 - 0.012), base + height / 2, 0, 0.024, height, 0.26)
        pitch = div(w - 0.06, columns)
        for j in irange(rows):
            y = base + 0.0145 + j * div(height, rows)
            atlas.box(p, ivory, 0, y, 0, w, 0.029, 0.28)
            for i in irange(columns):
                if range_() < 0.065:
                    continue
                x_2 = (i - (columns - 1) / 2) * pitch
                k = math.floor(i / 3) + j * 2
                h = (div(height, rows) - 0.029) * (0.71 + 0.076 * rem(k, 4))
                tint = wrappers[rem(k, len(wrappers))]
                z_2 = range_.range(0.022, 0.061)
                atlas.box(p, tint, x_2, y + 0.0145 + h / 2, z_2, pitch * 0.9, h, 0.124)
                atlas.box(p, ivory if rem(k, 2) else gold, x_2, y + 0.67 * h, z_2 + 0.063, pitch * 0.76, 0.029, 0.004)
                atlas.box(p, "#E8DAB8", x_2, y, 0.142, pitch * 0.55, 0.018, 0.007)

    shelves(0, -0.8, 4.17, 5, 28)
    shelves(1.61, 0.819, 0.98, 5, 8, 0, True)
    for s in sides:
        shelves(s * 1.987, -0.051, 1.166, 4, 9, s * pi / 2)

def coldDrinks(c):
    K, root, atlas, red, metal, glass, round = c.K, c.root, c.atlas, c.red, c.metal, c.glass, c.round
    p = K.anchor(root, "doubleCooler", -1.612, 0, 0.951)
    round(p, red, 0, 1.058, -0.14, 1.005, 2.116, 0.54, 0.043)
    atlas.box(p, "#293B3E", 0, 1.04, 0.137, 0.937, 1.644, 0.018)
    label = sign(atlas, 0.924, 0.165, "SOĞUK İÇECEK", cherry, ivory, "condensed")
    atlas.box(p, cherry, 0, 1.992, 0.232, 0.924, 0.165, 0.034, Obj(faces=Obj(pz=label)))
    for y in [0.122, 1.994]:
        round(p, red, 0, y, 0.18, 1, 0.244, 0.127, 0.024)
    for i in range(6):
        atlas.box(p, iron, 0, 0.055 + 0.024 * i, 0.245, 0.837, 0.012, 0.01)
    for j in range(6):
        y = 0.258 + j * 0.264
        atlas.box(p, ivory, 0, y, 0.19, 0.932, 0.022, 0.102)
        for i in range(10):
            x = (i - 4.5) * 0.091
            tint = wrappers[rem(j + (0 if i < 5 else 2), len(wrappers))]
            if j < 3:
                atlas.cyl(p, tint, x, y + 0.089, 0.191, 0.036, 0.157, Obj(segs=8))
                atlas.cyl(p, tint, x, y + 0.19, 0.191, 0.036, 0.047, Obj(top=0.015, segs=8))
                atlas.cyl(p, ivory, x, y + 0.222, 0.191, 0.016, 0.019, Obj(segs=8))
            else:
                atlas.cyl(p, tint, x, y + 0.093, 0.191, 0.037, 0.165, Obj(segs=9))
                atlas.cyl(p, alloy, x, y + 0.176, 0.191, 0.0375, 0.01, Obj(segs=9, metal=True))
            atlas.cyl(p, ivory if j % 2 else gold, x, y + 0.109, 0.191, 0.038, 0.039, Obj(segs=9))
    for side in sides:
        x = side * 0.235
        K.box(p, glass, x, 1.056, 0.251, 0.445, 1.636, 0.01)
        for u in sides:
            round(p, red, x + u * 0.221, 1.056, 0.25, 0.026, 1.65, 0.041)
        for y in [0.247, 1.871]:
            round(p, red, x, y, 0.25, 0.472, 0.036, 0.043)
        round(p, metal, side * 0.046, 1.056, 0.29, 0.024, 0.38, 0.038)
        for y in [0.89, 1.222]:
            round(p, metal, side * 0.046, y, 0.264, 0.022, 0.022, 0.055)

def freezer(c):
    K, atlas, root, red, glass, cream, round = c.K, c.atlas, c.root, c.red, c.glass, c.cream, c.round
    p = K.anchor(root, "iceCreamChest", 1.014, 0, 1.47)
    round(p, red, 0, 0.434, 0, 0.858, 0.758, 0.549, 0.055)
    round(p, cream, 0, 0.806, 0, 0.88, 0.09, 0.568, 0.037)
    atlas.box(p, "#557D83", 0, 0.855, 0, 0.805, 0.015, 0.495)
    for side in sides:
        round(p, glass, side * 0.198, 0.872, 0, 0.396, 0.021, 0.49)
        round(p, cream, side * 0.33, 0.896, 0, 0.026, 0.03, 0.17)
        for z in sides:
            atlas.cyl(p, iron, side * 0.34, 0.034, z * 0.19, 0.038, 0.068)
    def fn(s=undefined, *_):
        fill(s, rectPath(0, 0, s.w, s.h), cherry)
        fill(s, [[[0.27, 0.218], [0.521, 0.218], [0.395, 0.439]]], gold)
        for x, y, color in [[0.33, 0.176, "#F49D85"], [0.457, 0.176, "#7F3A27"], [0.395, 0.117, ivory]]:
            fill(s, ellipse(x, y, 0.084), color)
        lettering(s, "DONDURMA", 0.395, 0.517, 0.696, 0.08, ivory, "slab")
    panel = atlas.face(0.791, 0.607, fn, Obj(ppm=420))
    atlas.box(p, cherry, 0, 0.428, 0.276, 0.791, 0.607, 0.011, Obj(faces=Obj(pz=panel)))

def water(c, *_):
    K, root, atlas, glass, round = c.K, c.root, c.atlas, c.glass, c.round
    p = K.anchor(root, "bottledWater", 0.283, 0, 1.507)
    for j in range(3):
        y = j * 0.262
        round(p, glass, 0, y + 0.131, 0, 0.452, 0.262, 0.345, 0.04)
        atlas.box(p, "#95BED2", 0, y + 0.012, 0, 0.428, 0.024, 0.326)
        for n in range(3):
            for i in range(4):
                x = (i - 1.5) * 0.106
                z = (n - 1) * 0.107
                atlas.cyl(p, "#A8D9E5", x, y + 0.106, z, 0.048, 0.163, Obj(segs=8))
                atlas.cyl(p, "#C2E6EA", x, y + 0.213, z, 0.048, 0.052, Obj(top=0.02, segs=8))
                atlas.cyl(p, blue, x, y + 0.25, z, 0.021, 0.022, Obj(segs=8))
                atlas.cyl(p, blue, x, y + 0.106, z, 0.049, 0.04, Obj(segs=8))

def newspapers(c):
    K, root, atlas, metal = c.K, c.root, c.atlas, c.metal
    p = K.anchor(root, "newspaperRack", -0.516, 0, 1.476)
    def fn(title, i):
        def fn(s=undefined, *_):
            ink = "#273339"
            tint = [cherry, "#225E92", "#186B50", "#B12923"][i]
            fill(s, rectPath(0, 0, s.w, s.h), "#F3EBD9")
            fill(s, rectPath(0.007, 0.007, 0.208, 0.05), tint)
            lettering(s, title, 0.111, 0.032, 0.197, 0.029, ivory, "condensed" if truthy(rem(i, 2)) else "slab")
            fill(s, rectPath(0.008, 0.064, 0.205, 0.011), ink)
            fill(s, rectPath(0.008, 0.082, 0.16, 0.008), ink)
            u = 0.008 if truthy(rem(i, 2)) else 0.08
            fill(s, rectPath(u, 0.099, 0.134, 0.086), "#96BCC8")
            fill(s, ellipse(u + 0.104, 0.116, 0.011), gold)
            for k in range(7):
                h = 0.013 + 0.034 * abs(math.sin(k + i))
                fill(s, rectPath(u + 0.019 * k, 0.185 - h, 0.02, h), tint if k % 2 else "#53666C")
            for row in range(26):
                for col in range(3):
                    if row < 12 and (col < 2 if truthy(rem(i, 2)) else col > 0):
                        continue
                    fill(s, rectPath(0.008 + col * 0.07, 0.1 + row * 0.0075, 0.061 if row % 5 else 0.041, 0.003), ink)
        return atlas.face(0.222, 0.306, fn, Obj(ppm=800))
    covers = map_with(["GÜN", "HABER", "SPOR", "AKŞAM"], fn)
    for s in sides:
        for z in [0.156, -0.154]:
            atlas.cyl(p, iron, s * 0.492, 0.009, z, 0.022, 0.018)
        K.rod(p, metal, [s * 0.492, 0.012, 0.156], [s * 0.492, 0.91, -0.115], 0.015)
        K.rod(p, metal, [s * 0.492, 0.012, -0.154], [s * 0.492, 0.682, -0.051], 0.015)
    for j in range(3):
        y = 0.075 + j * 0.259
        z = 0.136 - j * 0.08
        atlas.box(p, iron, 0, y, z, 1.005, 0.022, 0.128, Obj(metal=True))
        for i in range(4):
            atlas.box(p, "#DFD6BD", (i - 1.5) * 0.242, y + 0.157, z - 0.022, 0.222, 0.306, 0.038,
                Obj(faces=Obj(pz=covers[(i + j) % 4]))).rotation.x = -0.28
        K.rod(p, metal, [-0.504, y + 0.072, z + 0.04], [0.504, y + 0.072, z + 0.04], 0.008, 7)
        for s in sides:
            K.rod(p, metal, [s * 0.49, y, z + 0.04], [s * 0.49, y + 0.072, z + 0.04], 0.009, 7)

def chipRack(c):
    K, root, atlas, red = c.K, c.root, c.atlas, c.red
    p = K.anchor(root, "chipRack", 1.835, 0, 1.482)
    def fn(colour, i):
        def fn(s=undefined, *_):
            fill(s, rectPath(0, 0, s.w, s.h), colour)
            for y in [0.009, 0.202]:
                fill(s, rectPath(0, y, s.w, 0.004), gold)
            fill(s, ellipse(0.072, 0.081, 0.061, 0.036), "#8B2023")
            lettering(s, "CİPS", 0.072, 0.081, 0.097, 0.026, ivory, "slab")
            for k in range(3):
                fill(s, ellipse(0.047 + 0.025 * k, 0.147 + 0.012 * math.sin(i + k), 0.024, 0.017),
                    ivory if k % 2 else gold)
        return atlas.face(0.145, 0.211, fn, Obj(ppm=640))
    bags = map_with(wrappers[0:4], fn)
    for s in sides:
        for z in [-0.157, 0.157]:
            K.cyl(p, red, s * 0.326, 0.833, z, 0.012, 1.666, 8)
        K.rod(p, red, [s * 0.326, 1.658, -0.157], [s * 0.326, 1.658, 0.157], 0.012, 8)
    for j in range(6):
        y = 0.074 + j * 0.264
        atlas.box(p, cherry, 0, y, 0, 0.657, 0.017, 0.335, Obj(metal=True))
        for z in [-0.157, 0.157]:
            K.rod(p, red, [-0.326, y + 0.059, z], [0.326, y + 0.059, z], 0.008, 7)
        for s in sides:
            K.rod(p, red, [s * 0.326, y + 0.059, -0.157], [s * 0.326, y + 0.059, 0.157], 0.008, 7)
        for i in range(4):
            k = rem(j + (i >> 1), len(bags))
            # Pinch the heat seals and let the foil bow out around the contents.
            geo = T.BoxGeometry(0.145, 0.211, 0.094, 2, 4, 1)
            pos = geo.attributes.position
            for v in irange(pos.count):
                x = pos.getX(v)
                y_2 = pos.getY(v)
                z = pos.getZ(v)
                puff = (1 - (y_2 / 0.1055) ** 2) * (1 - 0.37 * (x / 0.0725) ** 2)
                pos.setZ(v, z * (0.1 + 0.9 * puff))
            geo.computeVertexNormals()
            swatch = atlas.swatch(wrappers[k])
            ranges = []
            first = 0
            for face, n in enumerate([10, 10, 6, 6, 15, 15]):
                ranges.append([first, n, bags[k] if face == 4 else swatch, face != 4])
                first += n
            bag = atlas.piece(p, geo, ranges, "matte", (i - 1.5) * 0.154, y + 0.11, 0.086)
            bag.rotation.set(-0.26, 0.08 * math.cos(i + j), 0.034 * math.sin(j * 3 + i))

def candy(c):
    K, root, atlas, metal, red = c.K, c.root, c.atlas, c.metal, c.red
    p = K.anchor(root, "candySpinner", 0.813, 1.0075, 1.105)
    K.cyl(p, red, 0, 0.021, 0, 0.132, 0.042, 16, 0.106)
    K.cyl(p, metal, 0, 0.384, 0, 0.016, 0.69)
    for j in range(4):
        y = 0.074 + j * 0.159
        K.cyl(p, metal, 0, y, 0, 0.137, 0.013, 16)
        for i in range(9):
            a = tau * i / 9 + j * 0.21
            x = math.sin(a)
            z = math.cos(a)
            atlas.box(p, wrappers[(i + j) % 7], 0.099 * x, y + 0.068, 0.099 * z, 0.059, 0.123, 0.028).rotation.y = a
            atlas.box(p, ivory, 0.115 * x, y + 0.079, 0.115 * z, 0.05, 0.028, 0.006).rotation.y = a
        K.ring(p, red, 0, y + 0.028, 0, 0.127, 0.005, 16, 5)
        for s in sides:
            K.cyl(p, red, s * 0.127, y + 0.014, 0, 0.005, 0.028, 6)
    K.egg(p, red, 0, 0.737, 0, 0.033, 0.033, 0.033, 8)

def createQuayNewsstand(K, parent, opts=undefined):
    """4.45 × 2.15 m kiosk body, with a 1.12 m projecting awning."""
    if opts is undefined:
        opts = Obj()
    c = stall(K, "QuayNewsstand", opts)
    kiosk(c)
    shelving(c)
    coldDrinks(c)
    freezer(c)
    newspapers(c)
    chipRack(c)
    water(c)
    candy(c)
    return c.finish(parent, Obj(width=4.45, depth=2.15, counterY=1.0075, awningReach=1.12))

def runningGear(c, *_):
    K, root, atlas, red, trim, metal, round = c.K, c.root, c.atlas, c.red, c.trim, c.metal, c.round
    for x in [-0.392, 0.392]:
        p = K.anchor(root, "axle", x, 0.23, 0)
        K.rod(p, metal, [0, 0, -0.407], [0, 0, 0.407], 0.018, 10)
        for s in sides:
            z = s * 0.37
            for u in sides:
                K.rod(p, red, [0, 0, s * 0.264], [u * 0.128, 0.234, s * 0.264], 0.017, 8)
            K.ring(p, K.m.rubber, 0, 0, z, 0.207, 0.023, 28, 8).rotation.x = 0
            K.ring(p, metal, 0, 0, z, 0.186, 0.012, 28, 6).rotation.x = 0
            K.rod(p, red, [0, 0, z - 0.035], [0, 0, z + 0.035], 0.037, 12)
            K.rod(p, trim, [0, 0, z + s * 0.033], [0, 0, z + s * 0.046], 0.025, 10)
            for i in range(16):
                a = i * tau / 16
                atlas.rod(p, alloy, [0.022 * math.cos(a + 0.56), 0.022 * math.sin(a + 0.56),
                    z + (0.02 if i % 2 else -0.02)], [0.186 * math.cos(a), 0.186 * math.sin(a), z], 0.0036, Obj(segs=5))
    for s in sides:
        round(root, red, 0, 0.459, s * 0.264, 1.18, 0.046, 0.064)
        z = s * 0.255
        K.pipe(root, red, [[0.492, 0.768, z], [0.632, 0.77, z], [0.766, 0.896, z], [0.836, 0.907, z]], 0.019, 8, False,
            9)
        K.rod(root, K.m.walnut, [0.807, 0.907, z], [1.008, 0.907, z], 0.025, 12)
        for x in [0.815, 1.003]:
            K.rod(root, trim, [x - 0.006, 0.907, z], [x + 0.006, 0.907, z], 0.027, 12)

def cartCase(c):
    K, root, atlas, red, trim, glass, round = c.K, c.root, c.atlas, c.red, c.trim, c.glass, c.round
    round(root, red, 0, 0.645, 0, 1.17, 0.354, 0.641, 0.026)
    def fn(s=undefined, *_):
        fill(s, rectPath(0, 0, s.w, s.h), "#941920")
        fill(s, roundRect(0.009, 0.009, 1.086, 0.23, 0.047), gold)
        fill(s, roundRect(0.017, 0.017, 1.07, 0.214, 0.041), "#941920")
        lettering(s, "TAZE SİMİT", 0.552, 0.124, 0.784, 0.107, ivory, "slab")
        for side in sides:
            x = 0.552 + side * 0.457
            fill(s, [[[x, 0.064], [x + 0.031, 0.124], [x, 0.184], [x - 0.031, 0.124]]], gold)
            fill(s, ellipse(x, 0.124, 0.012), cherry)
    panel = atlas.face(1.104, 0.248, fn, Obj(ppm=740))
    atlas.box(root, cherry, 0, 0.637, 0, 1.104, 0.248, 0.649, Obj(faces=Obj(pz=panel, nz=panel)))
    for y in [0.488, 0.789]:
        round(root, trim, 0, y, 0, 1.184, 0.018, 0.653)
    for s in sides:
        round(root, K.m.walnut, s * 0.586, 0.634, 0, 0.015, 0.246, 0.56)
        round(root, red, s * 0.594, 0.634, 0, 0.014, 0.201, 0.511)
        for u in sides:
            x = s * 0.561
            z = u * 0.306
            round(root, red, x, 1.31, z, 0.046, 0.956, 0.046)
            for y in [0.914, 1.341, 1.581]:
                K.cyl(root, trim, x, y, z, 0.034, 0.03, 10)
            K.rod(root, trim, [x, 1.46, z], [x - 0.184 * s, 1.665, z], 0.012, 8)
        K.box(root, glass, s * 0.561, 1.122, 0, 0.011, 0.478, 0.58)
        K.box(root, glass, 0, 1.122, s * 0.307, 1.084, 0.478, 0.011)
        round(root, K.m.walnut, 0, 1.139, s * 0.312, 1.094, 0.022, 0.022)
        round(root, red, 0, 1.672, s * 0.306, 1.158, 0.036, 0.042)
    round(root, K.m.walnut, 0, 0.829, 0, 1.231, 0.055, 0.729, 0.019)
    round(root, K.m.oak, 0, 0.871, 0, 1.153, 0.029, 0.629)
    round(root, K.m.oak, 0, 1.135, 0, 1.105, 0.023, 0.602)
    round(root, red, 0, 1.38, 0, 1.193, 0.059, 0.698, 0.025)
    round(root, trim, 0, 1.413, 0, 1.175, 0.012, 0.679)

def simit(c):
    K, root, atlas = c.K, c.root, c.atlas
    bread = K.anchor(root, "sesameRings")
    random = stream(287)
    def fn(s=undefined, *_):
        # Two twisted ropes brown more strongly on the ridges than along the join.
        def fn(x=undefined, y=undefined, *_):
            ridge = math.cos(tau * (div(10 * x, s.w) + div(2 * y, s.h)))
            toast = 21 * ridge + random.range(-13, 13)
            return [186 + toast, 86 + toast, 29 + 0.55 * toast]
        s.each(fn)
        for i in range(680):
            x = random() * s.w
            y = random() * s.h
            a = random() * pi
            fill(s, move(ellipse(0, 0, 0.00275, 0.00136, 6), x, y, 1, a), "#FFE1A2" if i % 3 else "#EFB867")
    crust = atlas.face(0.49, 0.125, fn, Obj(ppm=940))
    torus = T.TorusGeometry(0.077, 0.021, 7, 24)
    src = torus.attributes
    position, uv = src.position, src.uv
    for i in irange(position.count):
        a = tau * uv.getX(i)
        b = tau * uv.getY(i)
        r = 0.021 + 0.0021 * math.cos(10 * a + 2 * b)
        d = 0.077 + 0.0017 * math.cos(3 * a) + r * math.cos(b)
        position.setXYZ(i, d * math.cos(a), d * math.sin(a), r * math.sin(b))
    torus.computeVertexNormals()

    def ring(x=undefined, y=undefined, z=undefined, tilt=undefined, *_):
        geo = torus.clone()
        o = atlas.piece(bread, geo, [[0, position.count, crust, False]], "matte", x, y, z)
        o.rotation.set(tilt, 0, random() * tau)

    for i in range(5):
        x = (i - 2) * 0.211
        j = 0
        while j < [3, 2, 4, 3, 2][i]:
            ring(x + random.range(-0.004, 0.004), 0.908 + j * 0.044, 0.149 + random.range(-0.005, 0.005), pi / 2)
            j += 1
        ring(x, 0.908, -0.109, pi / 2)
        ring(x, 1.242, 0.135, -0.276)
    K.rod(bread, c.trim, [-0.562, 1.252, 0.105], [0.562, 1.252, 0.105], 0.009, 8)

def cartRoof(c):
    K, root, atlas, trim, round = c.K, c.root, c.atlas, c.trim, c.round
    p = K.anchor(root, "canopy")
    cloth = K.mat("#BF2225", 0.83, 0.01, Obj(name="redCanvas"))
    levels = [[1.779, 1.56, 1.025], [1.809, 1.56, 1.025], [1.862, 1.22, 0.741], [1.94, 0.817, 0.364], [2.023, 0.483,
        0.087]]
    loft(K, p, cloth, [Obj(y=y, points=roundRect(-w / 2, -d / 2, w, d, 0.035, 3)[0]) for y, w, d in levels],
        Obj(round=True))
    round(p, trim, 0, 2.024, 0, 0.497, 0.023, 0.087)
    for s in sides:
        K.egg(p, trim, s * 0.211, 2.055, 0, 0.022, 0.034, 0.022, 9)
        for u in sides:
            K.pipe(p, trim, [[s * (w / 2 - 0.011), y, u * (d / 2 - 0.011)] for y, w, d, *_ in levels[1:]], 0.008, 6,
                False, 9)
    for w, z, yaw, count in [[1.56, 0.501, 0, 10], [1.01, 0.768, pi / 2, 7]]:
        label = sign(atlas, w, 0.133, "SİMİT", "#BF2225", ivory, "fatserif")
        for s_2 in sides:
            hem = atlas.anchor(p, "scallopedHem", s_2 * z * math.sin(yaw), 1.649, s_2 * z * math.cos(yaw),
                yaw + (pi if s_2 < 0 else 0))
            atlas.box(hem, "#BF2225", 0, 0.0665, 0, w, 0.133, 0.019, Obj(faces=Obj(pz=label)))
            round(hem, trim, 0, 0.133, 0.005, w, 0.017, 0.026)
            valance(c, hem, w, count, cloth, trim, 0.049)

def createSimitCart(K, parent, opts=undefined):
    """1.20 × 0.70 m pushcart with its handles on the +X end."""
    if opts is undefined:
        opts = Obj()
    c = stall(K, "SimitCart", opts)
    runningGear(c)
    cartCase(c)
    simit(c)
    cartRoof(c)
    return c.finish(parent, Obj(width=1.2, depth=0.7, counterY=0.8855, canopyWidth=1.56))

