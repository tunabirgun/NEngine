# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/sign_pictures.js. Do not edit.
"""NEngine Trade Pictures

Small pictures as sign painters set them beside a name: a few flat colours, one shade, one light. Where an
emblem (`emblems.js`) takes the colours of its sign, a picture brings its own. Each fills about a unit square
round (cx, cy), `size` metres across, v downwards, and paints straight onto the sheet.
"""
import math
from ...js import (Obj, RangeError, concat, fields, fill, freeze_data, has_own, iround, join, keys, reverse, text,
    undefined)
from .raster import (ellipse, move, rectPath, strokePath, area)
from .brush_lettering import through

def ring(p=undefined, n=undefined, *_):
    if n is undefined:
        n = 9
    c = through([*p, p[0]], n)

    return [reverse(c) if area(c) < 0 else c]

def pen(s, cx, cy, k, turn=0):
    return lambda c, colour, o=undefined, *_: fill(s, [reverse(q) if area(q) < 0 else q for q in move(c, cx, cy, k,
        turn)], colour, o)

def line(p, w=undefined, n=undefined, *_):
    if n is undefined:
        n = 8
    return strokePath(through(p, n), w)

def produce(s=undefined, cx=undefined, cy=undefined, k=undefined, *_):
    """Watermelon slice, two tomatoes and a green pepper."""
    f = pen(s, cx, cy, k)
    def half(r, y=undefined):
        return [[*ellipse(-0.02, y, r, r * 0.92, 26, 0, math.pi)[0]]]
    f(half(0.42, -0.16), "#2C5A32")
    f(half(0.385, -0.16), "#8FB06A")
    f(half(0.355, -0.16), "#EFE9D2")
    f(half(0.325, -0.16), "#C8352C")
    f([[[-0.36, -0.16], [-0.3, -0.16], [-0.06, 0.12], [-0.12, 0.16]]], "#DB5A48", Obj(alpha=0.55))
    for x, y, t in [[-0.2, -0.06, 0.3], [-0.08, -0.02, 0.1], [0.04, -0.06, -0.1], [0.16, -0.03, -0.3], [-0.12, 0.07,
            0.2], [0.03, 0.06, 0]]:
        f(move(ellipse(0, 0, 0.017, 0.032, 9), x, y, 1, t), "#2B1A16")
    p = ring([[0.3, -0.12], [0.42, -0.08], [0.46, 0.08], [0.4, 0.26], [0.28, 0.4], [0.2, 0.44], [0.24, 0.3], [0.22,
        0.1], [0.24, -0.06]])
    f(p, "#3E7A3A")
    f(line([[0.4, -0.02], [0.41, 0.12], [0.36, 0.26]], 0.03), "#8DB765")
    f(line([[0.32, -0.12], [0.35, -0.22], [0.42, -0.27]], 0.04), "#2C5A32")
    for x, y, r in [[-0.24, 0.3, 0.145], [0.05, 0.31, 0.135]]:
        f(ellipse(x, y, r, r * 0.9), "#B5271F")
        f(ellipse(x - r * 0.1, y - r * 0.1, r * 0.8, r * 0.7), "#D0402F")
        f(ellipse(x - r * 0.38, y - r * 0.4, r * 0.22, r * 0.14), "#F2B7A0")
        for a in [-2.4, -1.57, -0.7, 0.3, 2.9]:
            f(strokePath([[x, y - r * 0.72], [x + math.cos(a) * r * 0.5, y - r * 0.72 + math.sin(a) * r * 0.24]],
                0.022), "#2C5A32")

def profile(s, cx=undefined, cy=undefined, k=undefined, opts=undefined, *_):
    """Head of a woman with waved hair, seen from the side, in two tones as cut from film."""
    hair, skin, lip = fields(opts, hair="#3A1830", skin="#F0D6C0", lip="#B22A4E")
    f = pen(s, cx, cy, k)
    f(ring([[-0.02, 0.5], [0.02, 0.3], [-0.06, 0.22], [-0.19, 0.24], [-0.25, 0.19], [-0.235, 0.14], [-0.265, 0.11],
        [-0.25, 0.075], [-0.27, 0.04], [-0.33, 0.005], [-0.275, -0.08], [-0.28, -0.2], [-0.12, -0.33], [0.16, -0.22],
        [0.2, 0.1], [0.2, 0.32], [0.26, 0.5], [0.1, 0.52]], 6), skin)
    f(ring([[-0.3, -0.16], [-0.24, -0.34], [-0.06, -0.47], [0.18, -0.46], [0.38, -0.3], [0.44, -0.06], [0.4, 0.14],
        [0.45, 0.3], [0.34, 0.4], [0.2, 0.34], [0.12, 0.2], [0.03, 0.12], [0.02, 0.0], [-0.05, -0.1], [-0.12, -0.2]],
        8), hair)
    for q in [[[-0.2, -0.26], [0, -0.38], [0.2, -0.32], [0.32, -0.14]], [[0.02, -0.18], [0.16, -0.18], [0.26, -0.02],
            [0.24, 0.16]], [[0.36, 0.0], [0.33, 0.16], [0.38, 0.28]]]:
        f(line(q, 0.02), skin, Obj(alpha=0.75))
    f(ring([[-0.255, 0.105], [-0.2, 0.1], [-0.16, 0.125], [-0.2, 0.15], [-0.24, 0.145]], 4), lip)
    f(line([[-0.245, -0.055], [-0.2, -0.045], [-0.165, -0.06]], 0.022), hair)
    f(line([[-0.255, -0.115], [-0.2, -0.14], [-0.15, -0.125]], 0.016), hair)
    f(ellipse(0.04, 0.17, 0.026, 0.036), lip)

def teaGlass(s=undefined, cx=undefined, cy=undefined, k=undefined, opts=undefined, *_):
    """Tea in a waisted glass on its saucer; steam: a colour, or null."""
    ink, tea, plate, rim, steam = fields(opts, line="#2A2320", tea="#A8321C", plate="#F4EEDF", rim="#C0392B",
        steam=None)
    f = pen(s, cx, cy, k)
    side = [[-0.165, -0.34], [-0.15, -0.2], [-0.105, -0.06], [-0.1, 0.02], [-0.15, 0.14], [-0.15, 0.23], [-0.1, 0.3]]
    R = [[-x, y] for x, y in side]
    f(ellipse(0, 0.36, 0.38, 0.085, 30), ink)
    f(ellipse(0, 0.352, 0.355, 0.068, 30), plate)
    f(ellipse(0, 0.35, 0.25, 0.042, 26), rim)
    f(ellipse(0, 0.35, 0.215, 0.033, 26), plate)
    L = through(side, 7)
    r = reverse(through(R, 7))
    cup = [[*L, *r]]
    n = len(L)
    f(cup, "#E8E2D2")
    from_ = iround(n * 0.17)
    f([[*L[from_:], *r[0:n - from_]]], tea)
    f([[*L[iround(n * 0.62):], *r[0:n - iround(n * 0.62)]]], "#7A1E12", Obj(alpha=0.6))
    f(line(side, 0.026), ink)
    f(line(R, 0.026), ink)
    f(line([[-0.165, -0.34], [0.165, -0.34]], 0.02), ink)
    f(line([[-0.1, 0.3], [0.1, 0.3]], 0.026), ink)
    f(line([[-0.1, -0.2], [-0.06, -0.06], [-0.1, 0.14]], 0.022), "#F3C9A0", Obj(alpha=0.85))
    f(line([[0.18, 0.33], [0.34, 0.27]], 0.022, 2), ink)
    f(ellipse(0.17, 0.335, 0.04, 0.02), ink)
    if steam:
        for x in [-0.06, 0.06]:
            f(line([[x, -0.38], [x + 0.035, -0.43], [x - 0.02, -0.48], [x + 0.02, -0.53]], 0.018), steam)

def loaf(s=undefined, cx=undefined, cy=undefined, k=undefined, opts=undefined, *_):
    """Round country loaf with a cross cut and two wheat ears."""
    crust, light, cut, ear = fields(opts, crust="#A8642A", light="#D79A4C", cut="#F0D9A4", ear="#B98A2C")
    f = pen(s, cx, cy, k)
    for d in [-1, 1]:
        f(line([[d * 0.06, 0.42], [d * 0.34, 0.24], [d * 0.44, -0.08]], 0.022), ear)
        for i in range(4):
            for e in [-1, 1]:
                f(move(ellipse(0, 0, 0.03, 0.062, 10), d * (0.36 + 0.026 * i) + e * 0.034, 0.16 - i * 0.1, 1,
                    d * 0.2 + e * 0.5), ear)
        f(move(ellipse(0, 0, 0.026, 0.06, 10), d * 0.45, -0.2, 1, d * 0.2), ear)
    f(ellipse(0, 0.06, 0.31, 0.235, 34), "#6B3A18")
    f(ellipse(0, 0.04, 0.3, 0.22, 34), crust)
    f(ellipse(-0.03, -0.0, 0.24, 0.15, 30), light)
    for q in [[[-0.17, -0.06], [0, 0.02], [0.18, 0.1]], [[0.15, -0.08], [0, 0.02], [-0.14, 0.12]]]:
        f(line(q, 0.05), "#7E471D")
        f(line(q, 0.034), cut)

def compass(s=undefined, cx=undefined, cy=undefined, k=undefined, opts=undefined, *_):
    """Compass star; one ray is long and red and points to `ray`, radians clockwise from the right."""
    ink, hot, pale, aim = fields(opts, ink="#1F2F3A", hot="#B3271F", pale="#F3EAD0", ray=undefined)
    if aim is undefined:
        aim = -math.pi / 2
    f = pen(s, cx, cy, k)
    def ray(a, r=undefined, w=undefined, c1=undefined, c2=undefined):
        x = math.cos(a)
        y = math.sin(a)
        t = [x * r, y * r]
        l = [y * w, -x * w]
        q = [-y * w, x * w]
        f([[[0, 0], l, t]], c1)
        f([[[0, 0], q, t]], c2)
    f(ellipse(0, 0, 0.33, 0.33, 40), ink)
    f(ellipse(0, 0, 0.3, 0.3, 40), pale)
    for a in [math.pi / 4, 3 * math.pi / 4, -math.pi / 4]:
        ray(a, 0.31, 0.055, ink, "#6D7C82")
    for i in range(4):
        ray(i * math.pi / 2, 0.42, 0.075, ink, hot if pale == ink else "#8C989B")
    ray(aim, 0.6, 0.105, hot, "#D65A44")
    f(ellipse(0, 0, 0.05, 0.05, 14), pale)

def breadRing(s=undefined, cx=undefined, cy=undefined, k=undefined, opts=undefined, *_):
    """Twisted bread ring with sesame."""
    crust, light, seed, hole = fields(opts, crust="#9C5420", light="#D18A3C", seed="#F4E2B4", hole=None)
    f = pen(s, cx, cy, k)
    n = 13
    for i in range(n):
        a = i * 2 * math.pi / n
        f(move(ellipse(0, 0, 0.17, 0.105, 16), math.cos(a) * 0.32, math.sin(a) * 0.32, 1, a + 2.2),
            crust if i % 2 else light)
        f(move(ellipse(0, 0, 0.11, 0.03, 10), math.cos(a) * 0.35, math.sin(a) * 0.35, 1, a + 2.2), "#E3A859",
            Obj(alpha=0.6))
    for i in range(34):
        a = i * 2.4
        r = 0.32 + 0.075 * math.sin(i * 5.3)
        f(move(ellipse(0, 0, 0.018, 0.01, 6), math.cos(a) * r, math.sin(a) * r, 1, i), seed)
    if hole:
        f(ellipse(0, 0, 0.17), hole)

def key(s, cx=undefined, cy=undefined, k=undefined, opts=undefined, *_):
    """Door key, drawn long."""
    ink, light, turn = fields(opts, ink="#2B2A2C", light="#E9D28A", turn=0)
    f = pen(s, cx, cy, k, turn)
    def body(g, *_):
        return [*strokePath(concat(ellipse(-0.36, 0, 0.105, 0.105, 24)[0], [[-0.255, 0]]), 0.075 + g),
            *rectPath(-0.25 - g / 2, -0.032 - g / 2, 0.7 + g, 0.064 + g), *rectPath(-0.2 - g / 2, -0.055 - g / 2,
            0.035 + g, 0.11 + g), *rectPath(0.27 - g / 2, 0, 0.06 + g, 0.13 + g / 2), *rectPath(0.36 - g / 2, 0,
            0.07 + g, 0.17 + g / 2)]
    f(body(0.03), ink)
    f(body(-0.012), light)
    f(rectPath(-0.22, -0.022, 0.64, 0.014), "#FFF6D8")

def shoe(s=undefined, cx=undefined, cy=undefined, k=undefined, opts=undefined, *_):
    """Man's lace-up shoe, with a shine."""
    ink, body, light = fields(opts, ink="#241A16", body="#6E3A20", light="#D9A56E")
    f = pen(s, cx, cy, k)
    f(ring([[-0.44, -0.2], [-0.2, -0.22], [-0.06, -0.08], [0.2, 0.0], [0.43, 0.06], [0.47, 0.16], [0.1, 0.2], [-0.42,
        0.17]], 8), ink)
    f(ring([[-0.41, -0.16], [-0.22, -0.18], [-0.08, -0.05], [0.18, 0.03], [0.4, 0.085], [0.43, 0.14], [0.1, 0.16],
        [-0.4, 0.13]], 8), body)
    f([*rectPath(-0.45, 0.17, 0.92, 0.045), *rectPath(-0.45, 0.19, 0.24, 0.1)], ink)
    f(line([[0.22, 0.06], [0.34, 0.08], [0.4, 0.12]], 0.03), light)
    f(line([[-0.36, -0.08], [-0.34, 0.06]], 0.025), light, Obj(alpha=0.7))
    for i in range(4):
        f(strokePath([[-0.17 + i * 0.055, -0.12 + i * 0.042], [-0.09 + i * 0.055, -0.13 + i * 0.03]], 0.018), light)

pictures = Obj(produce=produce, profile=profile, teaGlass=teaGlass, loaf=loaf, compass=compass, breadRing=breadRing,
    key=key, shoe=shoe)
PICTURE_KEYS = freeze_data(keys(pictures))

def registerPicture(name, draw):
    """Adds a picture: draw(sheet, cx, cy, size, colours)."""
    if has_own(pictures, name):
        raise RangeError(f"registerPicture: \"{text(name)}\" exists already")
    if not callable(draw):
        raise RangeError(f"registerPicture: \"{text(name)}\" needs a function (sheet, cx, cy, size, colours)")
    pictures[name] = draw
    return name

def drawPicture(sheet=undefined, name=undefined, cx=undefined, cy=undefined, size=undefined, colours=undefined):
    """Paints a picture by key; colours are the named colours of that picture."""
    if colours is undefined:
        colours = Obj()
    if not has_own(pictures, name):
        raise RangeError(f"drawPicture: unknown picture \"{text(name)}\" (expected {join(keys(pictures), ", ")})")
    pictures[name](sheet, cx, cy, size, colours)

