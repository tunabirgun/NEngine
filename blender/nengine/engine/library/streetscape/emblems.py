# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/emblems.js. Do not edit.
"""NEngine Trade Emblems

Small original marks for shop signs, drawn as contours: one main tone, one second tone and the
ground showing through.
"""
import math
from ...js import (Obj, RangeError, at, call, concat, div, fill, flat, freeze_data, has_own, irange, keys, nil, rem,
    reverse, text, truthy, undefined)
from .raster import (ellipse, strokePath, rectPath, roundRect, move, area)
from .lettering import setText

T = math.pi * 2

def line(pts, w=undefined, *_):
    return strokePath(pts, w)

def curve(p, n=12, *_):
    # smooth line through control points
    out = []
    for i in range(len(p) - 1):
        a = at(p, max(0, i - 1))
        b = p[i]
        c = at(p, i + 1)
        d = at(p, min(len(p) - 1, i + 2))
        for k in irange(n):
            t = div(k, n)
            def f(j=undefined, *_):
                return 0.5 * (2 * b[j] + (c[j] - a[j]) * t + (2 * a[j] - 5 * b[j] + 4 * c[j] - d[j]) * t * t + (3 * b[j]
                    - a[j] - 3 * c[j] + d[j]) * t ** 3)
            out.append([f(0), f(1)])
    return [*out, p[len(p) - 1]]

def shape(p, n=undefined, *_):
    if n is undefined:
        n = 8
    c = curve([*p, p[0]], n)
    return [reverse(c) if area(c) < 0 else c]

def flip(cs):
    return [reverse([[-x, y] for x, y, *_ in c]) for c in cs]

def wheat(*_):
    c = line(curve([[0, 0.46], [0.02, 0.1], [0, -0.3]], 6), 0.035)
    for i in range(4):
        for s in [-1, 1]:
            c.extend(move(ellipse(0, 0, 0.05, 0.11, 14), s * 0.095, 0.1 - i * 0.14, 1, s * 0.55))
    c.extend(ellipse(0, -0.39, 0.045, 0.1, 14))
    return [Obj(tone="a", contours=c)]
marks = Obj(loaf=lambda *_: [Obj(tone="a", contours=shape([[-0.46, 0.12], [-0.42, -0.12], [-0.2, -0.24], [0.2, -0.24],
    [0.42, -0.12], [0.46, 0.12], [0.36, 0.22], [-0.36, 0.22]])), Obj(tone="c", contours=flat([line(curve([[x - 0.07,
    0.04], [x, -0.06], [x + 0.05, -0.17]], 5), 0.045) for x in [-0.24, 0, 0.24]]))], scissors=lambda *_: [Obj(tone="a",
    contours=[*line([[-0.17, 0.2], [0.26, -0.44]], 0.075), *line([[0.17, 0.2], [-0.26, -0.44]], 0.075),
    *line(concat(ellipse(-0.23, 0.32, 0.13, 0.13, 18)[0], [[-0.1, 0.32]]), 0.06), *line(concat(ellipse(0.23, 0.32, 0.13,
    0.13, 18)[0], [[0.36, 0.32]]), 0.06)]), Obj(tone="c", contours=ellipse(0, -0.055, 0.028, 0.028, 10))],
    teaGlass=lambda *_: [Obj(tone="a", contours=shape([[-0.2, -0.4], [-0.16, -0.18], [-0.11, -0.02], [-0.19, 0.16],
    [-0.14, 0.3], [0.14, 0.3], [0.19, 0.16], [0.11, -0.02], [0.16, -0.18], [0.2, -0.4]])), Obj(tone="c",
    contours=rectPath(-0.145, -0.34, 0.29, 0.07)), Obj(tone="a", contours=ellipse(0, 0.38, 0.36, 0.055, 24))],
    needle=lambda *_: [Obj(tone="a", contours=line([[-0.34, 0.4], [0.3, -0.34]], 0.05)), Obj(tone="c",
    contours=line([[0.21, -0.235], [0.27, -0.305]], 0.018)), Obj(tone="b", contours=line(curve([[0.24, -0.27], [0.4,
    -0.05], [0.16, 0.14], [0.02, -0.12], [-0.24, -0.3], [-0.4, -0.1], [-0.2, 0.06]], 8), 0.032))],
    key=lambda *_: [Obj(tone="a", contours=[*line(concat(ellipse(-0.27, 0, 0.14, 0.14, 20)[0], [[-0.13, 0]]), 0.075),
    *rectPath(-0.12, -0.035, 0.56, 0.07), *rectPath(0.22, 0, 0.065, 0.17), *rectPath(0.36, 0, 0.065, 0.13)])],
    fish=lambda *_: [Obj(tone="a", contours=[*shape([[-0.44, 0], [-0.2, -0.17], [0.1, -0.13], [0.27, 0], [0.1, 0.13],
    [-0.2, 0.17]]), *shape([[0.2, 0], [0.45, -0.19], [0.38, 0], [0.45, 0.19]], 4)]), Obj(tone="c",
    contours=[*ellipse(-0.31, -0.03, 0.026, 0.026, 10), *line(curve([[-0.18, -0.12], [-0.13, 0], [-0.18, 0.12]], 5),
    0.026)])], wheat=wheat, comb=lambda *_: [Obj(tone="a", contours=[*roundRect(-0.42, -0.2, 0.84, 0.15, 0.05),
    *[rectPath(-0.4 + i * 0.0755, -0.08, 0.042, 0.32 if i < 1 or i > 9 else 0.28)[0] for i in range(11)]])],
    pot=lambda *_: [Obj(tone="a", contours=[*roundRect(-0.3, 0, 0.6, 0.34, 0.1), *roundRect(-0.35, -0.08, 0.7, 0.06,
    0.02), *line([[-0.3, 0.1], [-0.43, 0.1]], 0.06), *line([[0.3, 0.1], [0.43, 0.1]], 0.06)]), Obj(tone="b",
    contours=flat([line(curve([[x, -0.16], [x + 0.06, -0.24], [x - 0.04, -0.33], [x + 0.03, -0.43]], 6),
    0.04) for x in [-0.13, 0.13]]))], boot=lambda *_: [Obj(tone="a", contours=shape([[-0.2, -0.42], [0.1, -0.42], [0.09,
    -0.05], [0.2, 0.06], [0.4, 0.13], [0.42, 0.26], [-0.22, 0.26]], 6)), Obj(tone="b", contours=[*rectPath(-0.24, 0.27,
    0.68, 0.06), *rectPath(-0.24, 0.31, 0.18, 0.09)]), Obj(tone="c", contours=flat([line([[0, y], [0.1, y + 0.01]],
    0.026) for y in [-0.28, -0.19, -0.1]]))], crescentPastry=lambda *_: [Obj(tone="a", contours=shape([[-0.42, 0.2],
    [-0.36, -0.12], [-0.12, -0.3], [0.12, -0.3], [0.36, -0.12], [0.42, 0.2], [0.3, 0.2], [0.16, 0.02], [-0.16, 0.02],
    [-0.3, 0.2]], 6)), Obj(tone="c", contours=flat([line([[a, b], [c, d]], 0.024) for a, b, c, d in [[-0.27, 0.0, -0.33,
    -0.14], [-0.1, 0.01, -0.13, -0.3], [0.1, 0.01, 0.13, -0.3], [0.27, 0.0, 0.33, -0.14]]]))],
    cat=lambda *_: [Obj(tone="a", contours=[*shape([[-0.2, 0.42], [-0.24, 0.12], [-0.13, -0.08], [0.1, -0.06], [0.2,
    0.16], [0.18, 0.42]], 6), *ellipse(-0.08, -0.2, 0.15, 0.135, 20), [[-0.22, -0.24], [-0.2, -0.43], [-0.08, -0.32]],
    [[-0.04, -0.33], [0.07, -0.42], [0.07, -0.22]], *line(curve([[0.14, 0.38], [0.36, 0.34], [0.38, 0.12], [0.3, 0.02]],
    6), 0.065)])], apple=lambda *_: [Obj(tone="a", contours=shape([[0, -0.16], [0.2, -0.22], [0.34, -0.04], [0.26,
    0.26], [0.1, 0.38], [0, 0.34], [-0.1, 0.38], [-0.26, 0.26], [-0.34, -0.04], [-0.2, -0.22]], 5)), Obj(tone="b",
    contours=[*line([[0, -0.16], [0.03, -0.36]], 0.04), *move(ellipse(0, 0, 0.12, 0.05, 14), 0.15, -0.34, 1, -0.4)])],
    thimble=lambda *_: [Obj(tone="a", contours=[*shape([[-0.2, 0.28], [-0.16, -0.18], [-0.08, -0.32], [0.08, -0.32],
    [0.16, -0.18], [0.2, 0.28]], 5), *rectPath(-0.24, 0.28, 0.48, 0.09)]), Obj(tone="c",
    contours=flat([flat([ellipse(x + (0.02 if truthy(rem(i, 2)) else -0.02), y, 0.02, 0.02, 8) for x in [-0.09, 0,
    0.09]]) for i, y in enumerate([-0.16, -0.04, 0.08])]))], teapot=lambda *_: [
# two-storey kettle and pot
Obj(tone="a", contours=[*roundRect(-0.24, 0.04, 0.48, 0.34, 0.12), *roundRect(-0.16, -0.22, 0.32, 0.24, 0.09),
    *rectPath(-0.05, -0.3, 0.1, 0.06), *line(curve([[0.2, 0.26], [0.36, 0.14], [0.4, 0.02]], 5), 0.06),
    *line(curve([[0.14, -0.08], [0.26, -0.14], [0.3, -0.22]], 5), 0.045), *line(curve([[-0.22, 0.1], [-0.4, 0.14],
    [-0.38, 0.3], [-0.22, 0.3]], 5), 0.05), *line(curve([[-0.15, -0.17], [-0.29, -0.15], [-0.28, -0.03], [-0.15,
    -0.02]], 5), 0.04)]), Obj(tone="c", contours=line([[-0.2, 0.03], [0.2, 0.03]], 0.018))],
    hat=lambda *_: [Obj(tone="a", contours=[*ellipse(0, 0.2, 0.44, 0.1, 30), *shape([[-0.25, 0.18], [-0.22, -0.18],
    [-0.1, -0.26], [0, -0.2], [0.1, -0.26], [0.22, -0.18], [0.25, 0.18]], 5)]), Obj(tone="b", contours=rectPath(-0.245,
    0.04, 0.49, 0.09))], umbrella=lambda *_: [Obj(tone="a", contours=[*shape([[-0.44, 0.02], [-0.3, -0.24], [0, -0.36],
    [0.3, -0.24], [0.44, 0.02], [0.3, -0.05], [0.15, 0.02], [0, -0.05], [-0.15, 0.02], [-0.3, -0.05]], 5),
    *line(curve([[0, -0.4], [0, 0.32], [0.07, 0.42], [0.15, 0.34]], 6), 0.045)])], clock=lambda *_: [Obj(tone="a",
    contours=ellipse(0, 0, 0.42, 0.42, 40)), Obj(tone="c", contours=[ellipse(0, 0, 0.35, 0.35, 40)[0]]), Obj(tone="a",
    contours=[*line([[0, 0.02], [0, -0.24]], 0.05), *line([[0, 0], [0.17, 0.09]], 0.05),
    *flat([ellipse(0.29 * math.cos(i * T / 4), 0.29 * math.sin(i * T / 4), 0.026, 0.026, 8) for i in [0, 1, 2, 3]])])],
    spool=lambda *_: [Obj(tone="a", contours=[*roundRect(-0.26, -0.38, 0.52, 0.12, 0.03), *roundRect(-0.26, 0.26, 0.52,
    0.12, 0.03), *rectPath(-0.13, -0.28, 0.26, 0.56)]), Obj(tone="b", contours=flat([line([[-0.19, y + 0.025], [0.19,
    y - 0.025]], 0.07) for y in [-0.2, -0.1, 0, 0.1, 0.2]]))], hammer=lambda *_: [Obj(tone="a",
    contours=[*move(rectPath(-0.045, -0.2, 0.09, 0.66), 0, 0, 1, 0.6), *move(shape([[-0.24, -0.3], [0.1, -0.31], [0.25,
    -0.24], [0.1, -0.17], [-0.24, -0.16]], 4), 0, 0, 1, 0.6)])], bird=lambda *_: [Obj(tone="a",
    contours=[*shape([[-0.42, 0.04], [-0.26, -0.12], [-0.06, -0.08], [0.12, 0.02], [0.44, 0.1], [0.1, 0.2], [-0.14,
    0.2], [-0.3, 0.08]], 6), *shape([[-0.08, -0.04], [0.06, -0.36], [0.24, -0.4], [0.16, 0.04]], 5)]), Obj(tone="c",
    contours=ellipse(-0.27, -0.02, 0.022, 0.022, 8))], lemon=lambda *_: [Obj(tone="a", contours=[*move(ellipse(0, 0,
    0.36, 0.25, 30), 0, 0.04, 1, -0.35), *move(ellipse(0, 0, 0.08, 0.06, 12), 0.34, -0.09, 1, -0.35)]), Obj(tone="b",
    contours=move(shape([[0, 0], [0.14, -0.1], [0.32, -0.08], [0.2, 0.05]], 5), -0.3, -0.2))],
    pretzel=lambda *_: [Obj(tone="a", contours=line(curve([[-0.23, 0.23], [-0.1, 0.13], [0.03, -0.02], [0.09, -0.18],
    [0.24, -0.31], [0.41, -0.2], [0.4, 0.03], [0.24, 0.25], [0, 0.33], [-0.24, 0.25], [-0.4, 0.03], [-0.41, -0.2],
    [-0.24, -0.31], [-0.09, -0.18], [-0.03, -0.02], [0.1, 0.13], [0.23, 0.23]], 7), 0.08))],
    tankard=lambda *_: [Obj(tone="a", contours=[*roundRect(-0.26, -0.18, 0.4, 0.56, 0.05), *line(curve([[0.12, -0.08],
    [0.36, -0.08], [0.36, 0.24], [0.12, 0.26]], 7), 0.07)]), Obj(tone="b", contours=[*ellipse(-0.18, -0.22, 0.11, 0.09,
    14), *ellipse(-0.04, -0.27, 0.13, 0.1, 14), *ellipse(0.09, -0.21, 0.09, 0.08, 14)])], wave=lambda *_: [Obj(tone="a",
    contours=flat([line(curve([[-0.42, y], [-0.27, y - 0.11], [-0.14, y], [0, y - 0.11], [0.14, y], [0.27, y - 0.11],
    [0.42, y]], 5), 0.06) for y in [-0.16, 0.04, 0.24]]))])
EMBLEM_KEYS = freeze_data(keys(marks))

def registerEmblem(key, draw):
    """Adds a mark: a function returning `[{ tone: 'a'|'b'|'c', contours }]` in a unit box centred on 0, 0 with v downwards."""
    if has_own(marks, key):
        raise RangeError(f"registerEmblem: \"{text(key)}\" exists already")
    if not callable(draw):
        raise RangeError(f"registerEmblem: \"{text(key)}\" needs a drawing function")
    marks[key] = draw
    return key

def roundel(letters, face="roman"):
    """Initials in a roundel."""
    t = setText(face, letters, Obj(cap=0.34))
    return [Obj(tone="a", contours=ellipse(0, 0, 0.48, 0.48, 44)), Obj(tone="c", contours=[ellipse(0, 0, 0.42, 0.42,
        44)[0], reverse(ellipse(0, 0, 0.395, 0.395, 44)[0])]), Obj(tone="c", contours=move(t.contours, -t.width / 2,
        0.17))]

def drawEmblem(sheet, mark, u, v, size, tones, opts=undefined):
    """Draws a mark on a sheet. tones: { a, b, c } colours; c defaults to the ground colour."""
    layers = call(marks[mark]) if isinstance(mark, str) else mark
    if not truthy(layers):
        raise RangeError(f"drawEmblem: unknown mark \"{text(mark)}\"")
    for l in layers:
        fill(sheet, move(l.contours, u, v, size), tones.a if nil(at(tones, l.tone)) else at(tones, l.tone), opts)

