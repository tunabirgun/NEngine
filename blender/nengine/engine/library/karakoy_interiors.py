# SPDX-License-Identifier: MIT
# Translated from src/library/karakoy_interiors.js. Do not edit.
"""Street rooms behind the café windows. All positions are relative to the
shop threshold. The side counter leaves the entrance and central aisle open.
"""
import math
from ..js import Obj, div, includes, merge, rem, undefined
from .arch.geometry import scatter

def roomDepth(id):
    return 4.85 if id == "eczane" else 6.75 if id == "afrodit" or id == "odessa" else 5.92

sides = [-1, 1]
coffeeHouses = ["espresso", "iskele", "mare", "mado", "derya"]
darkTimber = ["sinova", "espresso", "mare", "iskele"]

def joinery(opts, frame, white):
    K, g, m, w, id = opts.K, opts.g, opts.m, opts.w, opts.id
    door = 1.086
    span = (w - 0.422 - door) / 2
    knee = 0.185 if id == "sinova" or id == "espresso" else 0.48
    for y in [2.39, 2.952]:
        K.box(g, frame, 0, y, 0.04, w - 0.228, 0.09, 0.14)
    K.boxOn(g, frame, 0, 2.987, -0.06, w - 0.3, 0.739, 0.24)
    K.boxOn(g, m.glass, 0, 2.42, -0.036, w - 0.36, 0.491, 0.026)
    for s in sides:
        x = s * (door + span) / 2
        K.boxOn(g, frame, s * (w / 2 - 0.159), 0, 0.027, 0.194, 3.682, 0.191)
        K.boxOn(g, frame, s * door / 2, 0, -0.031, 0.089, 2.97, 0.162)
        K.boxOn(g, frame, x, 0, -0.038, span, knee, 0.14)
        K.boxOn(g, m.ivory if white else m.umber, x, 0.054, 0.038, span - 0.184, knee - 0.09, 0.054)
        K.box(g, K.m.steel if white else m.gold, x, knee, 0.084, span, 0.036, 0.163)
        K.boxOn(g, m.glass, x, knee + 0.012, -0.059, span - 0.058, 2.34 - knee, 0.023)
        K.boxOn(g, frame, x, 2.401, 0.012, 0.044, 0.56, 0.105)
        if span > 1.6:
            K.boxOn(g, frame, x, knee, 0.01, 0.038, 2.38 - knee, 0.089)
    leaf = K.anchor(g, "recessedDoor", -0.492, 0.043, -0.127)
    leaf.rotation.y = 0.04 if white else 1.46 if id == "odessa" else 0.84 + 0.47 * scatter(w, 7)
    for x in [0, 0.975]:
        K.boxOn(leaf, frame, x, 0, 0, 0.061, 2.28, 0.072)
    K.boxOn(leaf, m.glass, 0.487, 0.086, 0, 0.933, 2.11, 0.025)
    for y in [0.066, 2.219]:
        K.box(leaf, frame, 0.487, y, 0, 0.98, 0.12, 0.067)
    K.cylOn(leaf, m.gold, 0.876, 0.806, 0.105, 0.018, 0.64, 9)
    for y in [0.852, 1.398]:
        K.box(leaf, m.gold, 0.876, y, 0.066, 0.033, 0.031, 0.091)
    K.box(g, K.m.travertine, 0, 0.019, -0.112, door, 0.038, 0.374)

def stock(opts, group=undefined, span=undefined, pharmacy=undefined, coffee=undefined):
    K, m, id, w = opts.K, opts.m, opts.id, opts.w
    n = math.floor(span / 0.168)
    colours = [m.enamel, m.ivory, m.enamel, m.teal, m.sky] if pharmacy else [m.rose, m.tile, m.wood, m.teal, m.gold,
        m.leaf, m.ivory]
    for j in range(4):
        y = 0.912 + j * 0.409
        K.box(group, K.m.oak, 0, y, 0, span, 0.05, 0.343)
        K.box(group, m.globe, 0, y - 0.041, 0.115, span * 0.97, 0.015, 0.024)
        for i in range(n):
            u = span * (div(i + 0.5, n) - 0.5)
            k = scatter(i + j, w, 4)
            if k < 0.083:
                continue
            h = (0.114 if pharmacy else 0.203) + 0.105 * k
            tint = colours[rem(i + 2 * j + math.floor(w), len(colours))]
            if pharmacy or coffee and j % 2 == 1:
                K.boxOn(group, tint, u, y + 0.026, 0.015, 0.134, h, 0.141)
                K.boxOn(group, m.sky if pharmacy else m.sand, u, y + 0.052, 0.087, 0.099, 0.039, 0.006)
            elif coffee:
                K.cylOn(group, m.ivory, u, y + 0.026, 0.02, 0.057, 0.153, 10, 0.061)
                K.cylOn(group, m.gold, u, y + 0.179, 0.02, 0.062, 0.02, 10)
            else:
                K.lathe(group, tint, [[0, 0], [0.049, 0], [0.048, 0.61 * h], [0.021, 0.744 * h], [0.019, h], [0, h]], u,
                    y + 0.026, 0.027, 8)
                K.cylOn(group, m.ivory, u, y + 0.072, 0.027, 0.05, h * 0.301, 8)
    K.boxOn(group, K.m.walnut, 0, 0.03, 0, span, 0.849, 0.45)
    for i in range(1, 5):
        K.box(group, m.gold, span * (div(i, 5) - 0.5), 0.629, 0.23, 0.08, 0.022, 0.025)

def service(opts, side, coffee, pharmacy):
    K, g, m, id, w = opts.K, opts.g, opts.m, opts.id, opts.w
    x = side * (w / 2 - 0.874)
    bar = K.anchor(g, "servingCounter", x, 0.031, -1.141)
    width = min(w / 2 - 0.63, 1.718)
    face = m.enamel if pharmacy else K.m.walnut if coffee else m.teal
    K.boxOn(bar, face, 0, 0, 0, width, 0.921, 0.671)
    for k in range(1, 12):
        K.box(bar, m.ivory if pharmacy else m.gold, width * (div(k, 12) - 0.5), 0.445, 0.337, 0.012, 0.827, 0.014)
    K.boxOn(bar, K.m.travertine, 0, 0.921, 0, width + 0.082, 0.066, 0.732)
    if coffee and id != "mado" and id != "iskele":
        machine = K.anchor(bar, "espressoMachine", 0, 0.987, 0)
        K.roundedBox(machine, m.iron, 0, 0.03, 0, 0.583, 0.056, 0.418, Obj(radius=0.021))
        K.roundedBox(machine, K.m.stainless, 0, 0.27, -0.144, 0.555, 0.459, 0.12, Obj(radius=0.031))
        K.roundedBox(machine, m.tile if id == "mare" else m.iron, 0, 0.414, 0.019, 0.597, 0.221, 0.399,
            Obj(radius=0.045))
        for s in sides:
            K.cylOn(machine, m.gold, s * 0.139, 0.253, 0.049, 0.054, 0.055, 10)
            K.rod(machine, m.wood, [s * 0.139, 0.27, 0.075], [s * 0.191, 0.27, 0.283], 0.015, 7)
            for j in range(3):
                K.cylOn(machine, m.ivory, s * 0.129, 0.525 + 0.057 * j, 0, 0.051, 0.06, 10, 0.036)
    elif not pharmacy:
        h = 0.457
        caseW = width * 0.93
        K.boxOn(bar, m.glass, 0, 0.987, 0.299, caseW, h, 0.021)
        for y in [1.006, 1.215, 1.448]:
            K.box(bar, m.glass if y > 1.3 else K.m.steel, 0, y, 0, caseW, 0.023, 0.592)
        for d in sides:
            K.cylOn(bar, m.iron, d * caseW * 0.49, 0.987, 0.297, 0.017, h, 7)
        for j in range(2):
            for i in range(5):
                fill = ([m.pink, m.wood, m.ivory, m.saffron, m.leaf] if coffee else [m.leaf, m.tile, m.saffron, m.ivory,
                    m.rose])[(i + j) % 5]
                u = caseW * (i - 2) * 0.187
                K.cylOn(bar, m.white, u, 1.023 + j * 0.211, 0.042, 0.082, 0.028, 10, 0.091)
                K.egg(bar, fill, u, 1.088 + j * 0.211, 0.042, 0.074, 0.046, 0.069, 9)
    else:
        K.box(bar, m.iron, 0, 1.183, 0, 0.411, 0.312, 0.065).rotation.x = -0.127
        K.box(bar, m.slate, 0, 1.023, 0, 0.168, 0.081, 0.22)
    return x

def furnishShop(b, table):
    K, g, m, w, id = b.K, b.g, b.m, b.w, b.id
    coffee = includes(coffeeHouses, id)
    pharmacy = id == "eczane"
    walnut = includes(darkTimber, id)
    depth = roomDepth(id)
    span = w - 0.374
    face = K.m.walnut if walnut else m.enamel if pharmacy else m.iron
    side = -1 if id in ("iskele", "odessa", "derya", "kilciksiz", "espresso",) else 1
    joinery(b, face, pharmacy)
    K.boxOn(g, K.m.herringboneOak if walnut else K.m.travertine, 0, 0, -depth / 2, span, 0.032, depth)
    K.boxOn(g, m.ivory, 0, 3.03, -depth / 2, span, 0.68, depth)
    palette = "#CCDAD4" if pharmacy else "#E2B787" if coffee else "#9DB9B4" if id == "afrodit" else "#E0C9A3"
    plaster = K.mat(palette, 0.88, 0, Obj(emissive=palette, emissiveIntensity=0.34 if pharmacy else 0.21))
    warm = K.mat("#FFDBA6", 0.44, 0, Obj(emissive="#E8FAF9" if pharmacy else "#FFB969", emissiveIntensity=1.75))
    K.boxOn(g, plaster, 0, 0, -depth + 0.032, span, 3.03, 0.071)
    for s in sides:
        K.boxOn(g, plaster, s * (span / 2 - 0.025), 0, -depth / 2, 0.05, 3.03, depth)
        K.boxOn(g, K.m.oak if walnut else m.white if pharmacy else K.m.zellige, s * (span / 2 - 0.067), 0.032,
            -depth / 2, 0.045, 1.175, depth)
        K.box(g, m.gold, s * (span / 2 - 0.069), 1.196, -depth / 2, 0.062, 0.038, depth)
        for i in range(2):
            art = K.anchor(g, "wallPrint", s * (span / 2 - 0.098), 1.942, -1.65 - 2.09 * i)
            art.rotation.y = -s * math.pi / 2
            K.box(art, K.m.walnut, 0, 0, 0, 0.681, 0.855, 0.048)
            K.box(art, m.ivory, 0, 0, 0.025, 0.593, 0.758, 0.01)
            K.box(art, m.teal if i else m.sky, 0, 0, 0.034, 0.48, 0.607, 0.01)
            K.egg(art, m.saffron, -0.105, 0.122, 0.041, 0.087, 0.087, 0.008, 10)
            for j in range(4):
                K.box(art, m.white if j % 2 else m.rose, 0.02, -0.098 - 0.037 * j, 0.041, 0.346, 0.018, 0.012)
        for j in range(3):
            x_2 = s * span * 0.263
            z = -0.672 - j * (depth - 1.66) / 2
            pen = 2.04 + 0.34 * scatter(w, j, s)
            K.cylOn(g, m.iron, x_2, pen, z, 0.009, 3.037 - pen, 7)
            K.cylOn(g, m.gold if walnut else m.tile if coffee else m.teal, x_2, pen, z, 0.169, 0.17, 14, 0.047)
            K.egg(g, warm, x_2, pen - 0.041, z, 0.086, 0.089, 0.086, 10)
    for j in range(4):
        K.box(g, m.wood if walnut else m.stone, 0, 2.995, -0.36 - j * (depth - 0.72) / 3, span, 0.112, 0.122)
    stock(b, K.anchor(g, "pantry", 0, 0, -depth + 0.343), span - 0.227, pharmacy, coffee)
    x = service(b, side, coffee, pharmacy)
    tables = []
    if not pharmacy:
        dining = K.anchor(g, "diningRoom", 0, 0.032, 0)
        for z in [-1.287, -3.711]:
            tables.append(table(merge(b, g=dining), -side * (w / 2 - 0.867), z, side * 0.041))
    else:
        shelf = K.anchor(g, "dispensary", -span / 2 + 0.356, 0, -1.94)
        shelf.rotation.y = math.pi / 2
        stock(b, shelf, 2.87, True, False)
    return Obj(id=id, depth=depth, width=w, centre=g.position.x, counter=x, tables=tables)

