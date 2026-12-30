# SPDX-License-Identifier: MIT
# Translated from src/library/arch/structure.js. Do not edit.
"""Supports and spanning members: the column orders, piers and posts, entablatures, pediments,
beams, arches, arcades, trusses, joists and slabs. See `arch_kit.js` for the shared contract.
"""
import math
from ...js import (Obj, RangeError, at as js_at, default, div, fields, flat, for_each, freeze_data, from_entries, get,
    includes, irange, iround, is_integer, is_object, merge, nil, power, push, reverse, slice_of, take, text, truthy,
    undefined)
from .rules import (COLUMN_ORDERS, STONE_LINTEL_GAP, archCurve, axialSpacing, columnOrder, columnSize, shaftDiminution,
    shaftRadius)
from .geometry import (archRing, bar, beam, block, blockOn, concat, loft, mapSoup, move, plate, profileX, ringAt, shell,
    slab, softBlock, sweep, torus, turnY, turned, wallPieces)
from .parts import (begin, finish, oneOf, positive, repeat, seen)

PI = math.pi
TAU = 2 * PI
sin = math.sin
cos = math.cos
abs_ = abs
min_ = min
max_ = max
round = iround
hypot = math.hypot
sqrt = math.sqrt

def lerp(a=undefined, b=undefined, t=undefined):
    return a + (b - a) * t

def range_(n=undefined, f=undefined, *_):
    return [f(i) for i in irange(n)]

# ── Columns ──────────────────────────────────────────────────────────────────
# Phases across one flute: arrises meet in the Doric shaft, flat fillets part the others.
ARRIS = [0, 0.18, 0.5, 0.82]
FILLET = [0, 0.2, 0.36, 0.6, 0.84]

def flutedRing(y, r, n, sharp, depth):
    phases = ARRIS if sharp else FILLET
    out = []
    for i in irange(n):
        for t in phases:
            u = t if sharp else max_(0, (t - 0.2) / 0.8)
            a = div(TAU * (i + t), n)
            d = r * (1 - depth * sin(PI * u))
            out.append([d * cos(a), y, d * sin(a)])
    return out

def shaft(y0, y1, foot=undefined, neck=undefined, opts=undefined):
    flutes, entasis, segs, steps, depth = fields(opts, flutes=0, entasis=0, segs=36, steps=9, depth=0.085)
    def ring(y=undefined, r=undefined, *_):
        return flutedRing(y, r, flutes, flutes == 20, depth) if flutes else ringAt(y, segs, r)
    return loft(range_(steps + 1, lambda i: ring(lerp(y0, y1, div(i, steps)), shaftRadius(div(i, steps), foot, neck,
        entasis))))

# Circle at the bottom easing into a square at the top; `belly` rounds the sides between.
def circleToSquare(y0, y1, r, half, opts=undefined):
    steps, n, sharp, swell = fields(opts, steps=7, n=48, sharp=18, swell=0.35)
    def fn(i):
        t = div(i, steps)
        e = 2 + (sharp - 2) * power(t, 1.6)
        w = lerp(r, half, lerp(t, sin(t * PI / 2), swell))
        return ringAt(lerp(y0, y1, t), n, lambda a=undefined, *_: div(w, power(power(abs_(cos(a)),
            e) + power(abs_(sin(a)), e), div(1, e))), 0, 0, PI / 4)
    return loft(range_(steps + 1, fn))

def atticBase(D, y0, h, opts=undefined):
    plinth, square = fields(opts, plinth=0.69, square=True)
    p = h * 0.33
    body = turned([[0.6 * D, y0 + p - 0.002], *torus(0.6 * D, y0 + p, y0 + h * 0.62, 0.07 * D), [0.57 * D,
        y0 + h * 0.64], [0.535 * D, y0 + h * 0.72], [0.55 * D, y0 + h * 0.79], *torus(0.53 * D, y0 + h * 0.8, y0 + h,
        0.05 * D)], 36)
    foot = softBlock(-plinth * D, plinth * D, y0, y0 + p, -plinth * D, plinth * D,
        0.012 * D) if square else turned([[plinth * D, y0], [plinth * D, y0 + p]], 36)
    return concat(foot, body)

def spiral(cx, cy, r=undefined, turns=undefined, dir=undefined, z=undefined, depth=undefined):
    n = 44
    def fn(i):
        t = i / n
        a = PI / 2 + dir * TAU * turns * t
        d = r * (1 - 0.84 * power(t, 0.82))
        return [cx + d * cos(a), cy + d * sin(a), z]
    path = range_(n + 1, fn)
    w = r * 0.12
    return sweep(path, [[-depth, -w], [depth, -w], [depth, w], [-depth, w]], [0, 0, 1], Obj(scale=lambda t,
        *_: 1 - 0.45 * t))

def ionicCapital(D=undefined, y=undefined, H=undefined, neck=undefined, *_):
    R = 0.232 * D
    cx = 0.44 * D
    top = y + H
    cy = top - 0.075 * D - R
    half = 0.46 * D
    # Each bolster is a baluster lying front to back, pinched at its waist.
    def bolster(s):
        def fn(item):
            a, b, c = take(item, 3)
            return [s * cx + a, cy + c, b]
        return mapSoup(turned([[R * 0.98, -half], [R, -half * 0.94], [R * 0.78, -half * 0.5], [R * 0.7, 0], [R * 0.78,
            half * 0.5], [R, half * 0.94], [R * 0.98, half]], 28), fn)
    soup = [turned([[neck, y - 0.004], [neck * 1.06, y + 0.02 * D], [neck * 1.02, y + 0.05 * D], [0.5 * D,
        y + H * 0.42], [0.5 * D, y + H * 0.6]], 36), bolster(-1), bolster(1), block(-cx, cx, cy + R * 0.22,
        top - 0.07 * D, -half * 0.96, half * 0.96), softBlock(-0.528 * D, 0.528 * D, top - 0.075 * D, top, -0.5 * D,
        0.5 * D, 0.016 * D)]
    for z in [-half, half]:
        for s in [-1, 1]:
            soup.append(spiral(s * cx, cy, R * 0.93, 2.1, s, z, 0.02 * D))
            def fn(item):
                a, b, c = take(item, 3)
                return [s * cx + a, cy + c, z + b]
            soup.append(mapSoup(turned([[R * 0.17, -0.03 * D], [R * 0.17, 0.03 * D]], 14), fn))
    return concat(*soup)

LEAF = [[0.02, 0], [0.05, 0.28], [0.09, 0.55], [0.17, 0.8], [0.3, 0.95], [0.42, 0.93], [0.47, 0.8], [0.43, 0.7]]

def leaf(angle, y, h, w=undefined, radius=undefined, t=0.02):
    def at(v=undefined, *_):
        f = v * (len(LEAF) - 1)
        i = min_(len(LEAF) - 2, math.floor(f))
        return [lerp(LEAF[i][0], LEAF[i + 1][0], f - i), lerp(LEAF[i][1], LEAF[i + 1][1], f - i)]
    def face(off, *_):
        def fn(u=undefined, v=undefined, *_):
            o, k = take(at(v), 2)
            # Broad at the foot, drawn to a point at the curl, folded along the midrib.
            side = (u - 0.5) * w * (1 - 0.74 * power(v, 2.6))
            r = radius(y + k * h) + o * h + off + 0.16 * w * (0.5 - abs_(u - 0.5)) - 0.04 * w
            a = angle + div(side, max_(0.2 * w, r))
            return [r * cos(a), y + k * h, r * sin(a)]
        return fn
    return shell(6, 12, face(-t), face(t))

def corinthianCapital(D=undefined, y=undefined, H=undefined, neck=undefined, *_):
    top = y + H
    abacus = H / 7
    def bell(v, *_):
        return lerp(neck * 0.97, 0.56 * D, power(div(v - y, H), 2.4))
    def fn(i):
        v = y - 0.004 + (H - abacus + 0.008) * i / 8
        return [bell(max_(y, v)), v]
    soup = [turned([*range_(9, fn)], 36)]
    th = 0.018 * D
    for i in range(8):
        soup.append(leaf(TAU * i / 8 + PI / 8, y + 0.01 * D, H * 0.42, 0.36 * D, bell, th))
    for i in range(8):
        soup.append(leaf(TAU * i / 8, y + H * 0.2, H * 0.5, 0.34 * D, bell, th))
    # Corner stalks run up to scrolls under the horns of the abacus.
    for i in range(4):
        a = PI / 4 + PI / 2 * i
        c = [cos(a), sin(a)]
        def fn_2(k):
            t = k / 10
            r = lerp(0.47 * D, 0.82 * D, power(t, 2.1))
            return [c[0] * r, lerp(y + H * 0.45, top - abacus - 0.03 * D, sin(t * PI / 2)), c[1] * r]
        path = range_(11, fn_2)
        soup.append(sweep(path, [[-0.05 * D, -0.025 * D], [0.05 * D, -0.025 * D], [0.05 * D, 0.025 * D], [-0.05 * D,
            0.025 * D]], [-c[1], 0, c[0]]))
        curl = turned([[0.105 * D, -0.06 * D], [0.125 * D, -0.05 * D], [0.125 * D, 0.05 * D], [0.105 * D, 0.06 * D]],
            18)
        def fn_3(item):
            p, q, s = take(item, 3)
            return [c[0] * (0.8 * D + p) - c[1] * q, top - abacus - 0.125 * D + s, c[1] * (0.8 * D + p) + c[0] * q]
        soup.append(mapSoup(turned([[0.045 * D, -0.075 * D], [0.045 * D, 0.075 * D]], 12), fn_3))
        def fn_4(item):
            p, q, s = take(item, 3)
            return [c[0] * (0.8 * D + p) - c[1] * q, top - abacus - 0.125 * D + s, c[1] * (0.8 * D + p) + c[0] * q]
        soup.append(mapSoup(curl, fn_4))
    # Abacus with hollowed sides and clipped horns; its diagonal is twice the capital height.
    plan = []
    for i in range(4):
        a_2 = PI / 4 + PI / 2 * i
        def horn(s):
            return [cos(a_2) * 0.955 * D - s * sin(a_2) * 0.075 * D, sin(a_2) * 0.955 * D + s * cos(a_2) * 0.075 * D]
        p = horn(1)
        q0 = PI / 4 + PI / 2 * (i + 1)
        q = [cos(q0) * 0.955 * D + sin(q0) * 0.075 * D, sin(q0) * 0.955 * D - cos(q0) * 0.075 * D]
        plan.append(horn(-1))
        for k in range(8):
            t = div(k, 8)
            dip = 4 * t * (1 - t) * 0.157 * D
            m = a_2 + PI / 4
            plan.append([lerp(p[0], q[0], t) - cos(m) * dip, lerp(p[1], q[1], t) - sin(m) * dip])
    soup.append(slab(plan, top - abacus, top))
    for i in range(4):
        soup.append(turnY(blockOn(0, top - abacus * 1.15, 0.545 * D, 0.14 * D, abacus * 1.2, 0.09 * D), PI / 2 * i))
    return concat(*soup)

# Kneeling foreparts back to back; the saddle between them takes the beam.
def doubleBull(D, y, H):
    half = [[0, 0.52], [0.2, 0.56], [0.34, 0.74], [0.44, 0.93], [0.55, 1], [0.66, 0.95], [0.78, 0.8], [0.88, 0.7], [0.9,
        0.58], [0.82, 0.52], [0.7, 0.55], [0.67, 0.47], [0.8, 0.38], [0.86, 0.27], [1.04, 0.24], [1.07, 0.12], [0.98,
        0.04], [0.76, 0.06], [0.68, 0]]
    L = 1.25 * D
    outline = [*[[-a * L, y + b * H] for a, b, *_ in reverse(half[:])], *[[a * L, y + b * H] for a, b, *_ in half[1:]]]
    soup = [plate(outline, 0.5 * D)]
    for s in [-1, 1]:
        # Heavy shoulder and folded foreleg stand out from the body.
        soup.append(plate([[s * a * L, y + b * H] for a, b in [[0.5, 0.52], [0.36, 0.58], [0.24, 0.4], [0.3, 0.14],
            [0.5, 0.04], [0.7, 0.12], [0.74, 0.32]]], 0.74 * D))
        soup.append(plate([[s * a * L, y + b * H] for a, b in [[0.52, 0.22], [0.98, 0.21], [1.03, 0.12], [0.94, 0.06],
            [0.5, 0.05]]], 0.66 * D))
        for z in [-1, 1]:
            def p(a, b=undefined, c=undefined):
                return [s * a * L, y + b * H, z * c * D]
            soup.extend([bar(p(0.5, 0.95, 0.12), p(0.56, 1.06, 0.36), 0.065 * D, 9, 0.05 * D), bar(p(0.555, 1.05, 0.35),
                p(0.7, 1.2, 0.3), 0.052 * D, 9, 0.012 * D)])
            soup.append(bar(p(0.44, 0.86, 0.2), p(0.38, 0.82, 0.44), 0.06 * D, 8, 0.02 * D))
    return concat(*soup)

# Bracket arm along X with its ends cut in a rising curve.
def bracketArm(len_, y, h, w, axis):
    e = len_ / 2
    cut = [[-e, y + h], [-e, y + h * 0.55], [-e * 0.92, y + h * 0.27], [-e * 0.78, y + h * 0.08], [-e * 0.62, y]]
    p = plate([*cut, *[[-a, b] for a, b, *_ in reverse(cut[:])]], w)
    return turnY(p, PI / 2) if axis == "z" else p

def bearingBlock(x, y, z, w, h):
    def ring(yy=undefined, s=undefined, *_):
        return [[x + a, yy, z + b] for a, b in [[-s, -s], [s, -s], [s, s], [-s, s]]]
    return loft([ring(y, w * 0.36), ring(y + h * 0.4, w * 0.5), ring(y + h, w * 0.5)])

def bracketSet(D, y, tiers):
    """Bracket set of `tiers` crossed arms on a bearing block; returns its soup and height."""
    soup = [bearingBlock(0, y, 0, 1.3 * D, 0.55 * D)]
    at = y + 0.42 * D
    for t in irange(tiers):
        len_ = (2.5 + 1.1 * t) * D
        soup.extend([bracketArm(len_, at, 0.42 * D, 0.32 * D, "x"), bracketArm(len_ * 0.96, at + 0.002, 0.416 * D,
            0.3 * D, "z")])
        reach = len_ / 2 - 0.26 * D
        for a, b in [[-reach, 0], [reach, 0], [0, -reach * 0.96], [0, reach * 0.96], [0, 0]]:
            soup.append(bearingBlock(a, at + 0.4 * D, b, 0.58 * D, 0.3 * D))
        at += 0.68 * D
    return Obj(soup=concat(*soup), top=at + 0.02 * D)

def ironBracket(s, r, y, reach, t):
    """Curved iron spandrel bracket in the XY plane, rising from the column to the beam."""
    def fn(i):
        a = PI / 2 * (i / 12)
        return [s * (r + reach * (1 - cos(a))), y + reach * sin(a), 0]
    arc = range_(13, fn)
    sec = [[-t, -t * 0.7], [t, -t * 0.7], [t, t * 0.7], [-t, t * 0.7]]
    def ring(cx=undefined, cy=undefined, q=undefined, *_):
        return sweep(range_(21, lambda i: [cx + q * cos(TAU * i / 20.5), cy + q * sin(TAU * i / 20.5), 0]), [[a * 0.8,
            b * 0.8] for a, b in sec], [0, 0, 1])
    def rail(a, b, *_):
        return sweep([a, b], sec, [0, 0, 1])
    return concat(sweep(arc, sec, [0, 0, 1]), ring(s * (r + reach * 0.17), y + reach * 0.83, reach * 0.125),
        rail([s * r, y + reach - t, 0], [s * (r + reach), y + reach - t, 0]))

def ionicLike(p, D, H, o, cap, capital):
    neck = o.taper / 2 * D
    b = 0.5 * D
    y = H - cap
    sh = shaft(b + 0.06 * D, y - 0.05 * D, D / 2, neck, Obj(flutes=24, entasis=o.entasis, depth=0.1))
    p.add(o.material, concat(atticBase(D, 0, b), turned([[0.545 * D, b - 0.004], [0.545 * D, b + 0.03 * D], [0.5 * D,
        b + 0.065 * D]], 36), sh, turned([[neck, y - 0.055 * D], *torus(neck, y - 0.04 * D, y + 0.006 * D, 0.025 * D,
        4)], 36)), "column", Obj(uv=["cyl", D / 2]))
    p.add(o.material, capital(D, y, cap, neck), "capital")

def papyrus(p, D, H, o, bud):
    foot = 0.16 * D
    cap = (1.15 if bud else 1.1) * D
    y = H - cap
    neck = o.taper / 2 * D
    def lobe(r, *_):
        return lambda a=undefined, *_: r * (0.88 + 0.12 * abs_(cos(4 * a)) if bud else 1)
    body = [[foot - 0.004, 0.41], [foot + 0.18 * D, 0.47], [foot + 0.6 * D, 0.5], [lerp(foot, y, 0.55), 0.485],
        [y + 0.01, div(neck, D)]]
    profile = [[0, neck], [0.08, neck * 1.16], [0.24, neck * 1.32], [0.42, neck * 1.3], [0.62, neck * 1.17], [0.84,
        neck * 1.0]] if bud else [[0, neck], [0.12, neck * 1.05], [0.34, neck * 1.2], [0.56, neck * 1.44], [0.72,
        neck * 1.68], [0.8, neck * 1.79], [0.84, neck * 1.79], [0.86, neck * 1.66]]
    p.add(o.material, concat(turned([[0.68 * D, 0], [0.7 * D, foot * 0.3], [0.66 * D, foot]], 40), loft([ringAt(yy, 64,
        lobe(r * D)) for yy, r in body]), turned([[neck * 0.98, y - 0.46 * D], *flat(range_(5,
        lambda i: torus(neck * 1.0, y - (0.44 - 0.088 * i) * D, y - (0.365 - 0.088 * i) * D, 0.022 * D, 4))),
        [neck * 0.98, y + 0.005]], 40), loft([ringAt(y + t * cap, 64, lobe(r)) for t, r, *_ in profile]),
        softBlock(-0.43 * D, 0.43 * D, y + 0.835 * cap, H, -0.43 * D, 0.43 * D, 0.012 * D)), "column", Obj(uv=["cyl",
        D / 2]))

def doric(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    neck = o.taper / 2 * D
    cap = 0.5 * D
    y = H - cap
    h = cap / 3
    ech = 0.525 * D
    p.add(o.material, concat(shaft(0, y + 0.004, D / 2, neck, Obj(flutes=20, entasis=o.entasis)), turned([[neck * 1.005,
        y], [neck * 1.01, y + h * 0.7], *range_(3, lambda i: [neck * (1.03 + 0.022 * i), y + h * (0.74 + 0.09 * i)]),
        [lerp(neck, ech, 0.42), y + h * 1.18], [lerp(neck, ech, 0.76), y + h * 1.5], [lerp(neck, ech, 0.96),
        y + h * 1.82], [ech, y + h * 1.95], [ech * 0.985, y + h * 2.02]], 40), softBlock(-0.5417 * D, 0.5417 * D,
        y + h * 2, H, -0.5417 * D, 0.5417 * D, 0.012 * D)), "column", Obj(uv=["cyl", D / 2]))

def ionic(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    ionicLike(p, D, H, o, 0.5 * D, ionicCapital)

def corinthian(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    ionicLike(p, D, H, o, D, corinthianCapital)

def tuscan(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    neck = o.taper / 2 * D
    b = 0.5 * D
    y = H - 0.5 * D
    h = D / 6
    p.add(o.material, concat(turned([[0.68 * D, 0], [0.68 * D, b * 0.5], [0.58 * D, b * 0.505], *torus(0.58 * D,
        b * 0.5, b * 0.9, 0.09 * D), [0.53 * D, b * 0.93], [0.53 * D, b + 0.004]], 36), shaft(b, y + h * 0.4, D / 2,
        neck, Obj(entasis=o.entasis)), turned([[neck, y - 0.1 * D], *torus(neck, y - 0.085 * D, y - 0.03 * D, 0.03 * D),
        [neck, y], [neck * 1.02, y + h], [neck * 1.1, y + h * 1.04], [0.46 * D, y + h * 1.6], [0.47 * D, y + h * 2.01]],
        36), softBlock(-0.5 * D, 0.5 * D, y + h * 2, H, -0.5 * D, 0.5 * D, 0.015 * D)), "column", Obj(uv=["cyl",
        D / 2]))

def papyrus_bud(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    papyrus(p, D, H, o, True)

def papyrus_bell(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    papyrus(p, D, H, o, False)

def persian(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    neck = 0.44 * D
    b = 0.85 * D
    cap = 3 * D
    y = H - cap
    def flare(r0, r1, ya=undefined, yb=undefined, k=undefined):
        def fn(i):
            t = i / 7
            return [lerp(r0, r1, power(t, 2.2) if k else 1 - power(1 - t, 2.2)), lerp(ya, yb, t)]
        return range_(8, fn)
    def scroll(x, yy, s=undefined):
        def fn(item):
            a, q, c = take(item, 3)
            return [x + a, yy + c, q] if s == "x" else [q, yy + c, x + a]
        return mapSoup(turned([[0.17 * D, -0.46 * D], [0.19 * D, -0.43 * D], [0.19 * D, 0.43 * D], [0.17 * D,
            0.46 * D]], 18), fn)
    p.add(o.material, concat(turned([[0.92 * D, 0], [0.95 * D, 0.05 * D], [0.93 * D, 0.16 * D], [0.8 * D, 0.4 * D],
        [0.66 * D, 0.58 * D], [0.6 * D, 0.66 * D], *torus(0.56 * D, 0.67 * D, b, 0.07 * D)], 40), shaft(b - 0.004,
        y + 0.01, D / 2, neck, Obj(flutes=32, steps=7, depth=0.07)), turned([*torus(neck, y - 0.02, y + 0.12 * D,
        0.06 * D), *flare(0.72 * D, 0.5 * D, y + 0.16 * D, y + 0.5 * D, False)], 36), turned(flare(0.44 * D, 0.68 * D,
        y + 0.48 * D, y + 0.86 * D, True), 36), blockOn(0, y + 0.84 * D, 0, 0.66 * D, 0.82 * D, 0.66 * D),
        *flat([flat([[scroll(x * D, y + (0.84 + k) * D, "x"), scroll(x * D, y + (0.84 + k) * D + 0.003,
        "z")] for x in [-0.42, 0.42]]) for k in [0.22, 0.62]]), doubleBull(D, y + 1.62 * D, 1.38 * D)), "column",
        Obj(uv=["cyl", D / 2]))

def byzantine(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    neck = 0.43 * D
    b = 0.4 * D
    y = H - 1.25 * D
    p.add(o.material, concat(atticBase(D, 0, b), shaft(b - 0.004, y + 0.01, D / 2, neck, Obj(entasis=o.entasis)),
        turned([[neck, y - 0.02 * D], *torus(neck, y - 0.015 * D, y + 0.07 * D, 0.045 * D)], 36)), "column",
        Obj(uv=["cyl", D / 2]))
    p.add("limestone", concat(circleToSquare(y + 0.05 * D, y + 0.74 * D, neck * 1.02, 0.66 * D, Obj(swell=0.95,
        sharp=9)), softBlock(-0.68 * D, 0.68 * D, y + 0.73 * D, y + 0.82 * D, -0.68 * D, 0.68 * D, 0.012 * D),
        loft([ringAt(y + (0.815 + [0, 0.33, 0.435][i]) * D, 4, [0.6, 0.81, 0.81][i] * D * math.sqrt(2), 0, 0,
        PI / 4) for i in [0, 1, 2]])), "capital")

def nasrid(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    r = D / 2
    b = 0.6 * D
    y = H - 2.5 * D
    rings = flat(range_(4, lambda i: torus(r, y - (0.62 - 0.15 * i) * D, y - (0.52 - 0.15 * i) * D, 0.05 * D, 4)))
    p.add(o.material, concat(turned([[1.0 * D, 0], [1.0 * D, 0.14 * D], [0.82 * D, 0.16 * D], [0.72 * D, 0.3 * D],
        *torus(0.62 * D, 0.32 * D, 0.5 * D, 0.1 * D), [0.54 * D, 0.52 * D], [r, b + 0.01]], 32), shaft(b, y + 0.01, r,
        r, Obj(steps=2, segs=32)), turned([[r, y - 0.7 * D], *rings, [r, y]], 32), turned([[r * 1.02, y - 0.004],
        [0.62 * D, y + 0.12 * D], [0.66 * D, y + 0.55 * D], [0.6 * D, y + 0.95 * D], [0.66 * D, y + 1.0 * D]], 32),
        circleToSquare(y + 0.98 * D, y + 1.95 * D, 0.62 * D, 0.86 * D, Obj(swell=0.9, sharp=16)), softBlock(-0.92 * D,
        0.92 * D, y + 1.94 * D, H, -0.92 * D, 0.92 * D, 0.03 * D)), "column", Obj(uv=["cyl", D / 2]))

def romanesque(p, D, H, o, *_):
    r = D / 2
    b = 0.42 * D
    y = H - 0.95 * D
    half = 0.62 * D
    # Cube cut by a sphere: vertices follow the crease, so each face ends in a true half circle.
    def fn(i):
        t = i / 14
        rho = sqrt(lerp(r * r, 2 * half * half, 1 - (1 - t) ** 2))
        phi = math.acos(min_(1, div(half, rho)))
        def fn(q):
            def at(a=undefined, d=undefined, *_):
                return [d * cos(a + q * PI / 2), y + 0.08 * D + 0.66 * D * t, d * sin(a + q * PI / 2)]
            def fn(k):
                a = -phi + phi * k / 3
                return at(a, min_(rho, div(half, cos(a))))
            return [*range_(7, fn), *range_(7, lambda k: at(phi + (PI / 2 - 2 * phi) * (k + 1) / 8, rho))]
        return flat(range_(4, fn))
    cube = range_(15, fn)
    def fn_2(i):
        a = PI / 4 + PI / 2 * i
        return bar([cos(a) * 0.6 * D, b * 0.46, sin(a) * 0.6 * D], [cos(a) * 0.93 * D, b * 0.34, sin(a) * 0.93 * D],
            0.085 * D, 10, 0.008 * D)
    p.add(o.material, concat(atticBase(D, 0, b, Obj(plinth=0.7)), *range_(4, fn_2), shaft(b - 0.004, y + 0.02, r, r,
        Obj(steps=3)), turned([[r, y - 0.05 * D], *torus(r, y - 0.02 * D, y + 0.08 * D, 0.06 * D), [r, y + 0.1 * D]],
        36), loft(cube), softBlock(-0.62 * D, 0.62 * D, y + 0.735 * D, y + 0.8 * D, -0.62 * D, 0.62 * D, 0.01 * D),
        loft([ringAt(y + k * D, 4, w * D * math.sqrt(2), 0, 0, PI / 4) for k, w in [[0.79, 0.62], [0.89, 0.7], [0.95,
        0.7]]])), "pier", Obj(uv=["cyl", D / 2]))

def colonnette(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    BUILD.romanesque(p, D, H, o)

def gothic(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    cap = 0.42 * D
    b = 0.62 * D
    y = H - cap
    ring = [*range_(4, lambda i: [PI / 2 * i, 0.36, 0.135]), *range_(4, lambda i: [PI / 2 * i + PI / 4, 0.345, 0.092])]
    soup = [turned([[0.36 * D, b * 0.5], [0.36 * D, H - 0.02]], 32), loft([ringAt(b * k, 8, div(w * D, cos(PI / 8)), 0,
        0, PI / 8) for k, w in [[0, 0.66], [0.62, 0.66], [0.68, 0.6]]])]
    for a, off, r, *_ in ring:
        x = cos(a) * off * D
        z = sin(a) * off * D
        R = r * D
        soup.append(turned([[R, b * 0.6], [R, y + cap * 0.2]], 18, x, z))
        soup.append(turned([*torus(R * 1.12, b * 0.66, b * 0.86, R * 0.42, 5), *torus(R, b * 0.88, b, R * 0.24, 5)], 18,
            x, z))
        soup.append(turned([*torus(R, y, y + cap * 0.14, R * 0.22, 4), [R * 1.02, y + cap * 0.2], [R * 1.18,
            y + cap * 0.5], [R * 1.62, y + cap * 0.76], [R * 1.66, y + cap * 0.8]], 18, x, z))
    soup.append(loft([ringAt(y + cap * k, 8, div(w * D, cos(PI / 8)), 0, 0, PI / 8) for k, w in [[0.78, 0.6], [0.86,
        0.66], [1, 0.66]]]))
    p.add(o.material, concat(*soup), "pier")

def timber(p, D=undefined, H=undefined, o=undefined, *_):
    tiers = o.tiers
    capital = (0.44 + 0.68 * tiers) * D
    y = H - capital
    p.add("limestone", concat(softBlock(-0.82 * D, 0.82 * D, 0, 0.1 * D, -0.82 * D, 0.82 * D, 0.01), turned([[0.74 * D,
        0.098 * D], [0.76 * D, 0.2 * D], [0.6 * D, 0.34 * D]], 32)), "base")
    p.add(o.material, concat(shaft(0.33 * D, y + 0.012, D / 2, 0.47 * D, Obj(entasis=o.entasis, steps=7)), bracketSet(D,
        y, tiers).soup), "post", Obj(uv=["cyl", D / 2]))

def cast_iron(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    r = D / 2
    b = 1.8 * D
    y = H - 1.2 * D
    neck = 0.43 * D
    def oct(list_):
        return loft([ringAt(k * D, 8, div(w * D, cos(PI / 8)), 0, 0, PI / 8) for k, w, *_ in list_])
    soup = [oct([[0, 1.05], [0.22, 1.05], [0.3, 0.86], [1.3, 0.8], [1.38, 0.95], [1.5, 0.95], [1.56, 0.7]]),
        turned([[0.66 * D, 1.55 * D], *torus(0.56 * D, 1.57 * D, b, 0.13 * D, 5)], 28), shaft(b - 0.004, y + 0.01, r,
        neck, Obj(flutes=16, steps=4, depth=0.1)), turned([*torus(neck, b + (y - b) * 0.3, b + (y - b) * 0.3 + 0.16 * D,
        0.14 * D, 5)], 28), turned([*torus(neck, y - 0.02 * D, y + 0.14 * D, 0.14 * D, 5), [neck, y + 0.16 * D],
        [0.5 * D, y + 0.6 * D], [0.78 * D, y + 0.92 * D], [0.8 * D, y + 0.98 * D]], 28), *range_(8,
        lambda i: leaf(TAU * i / 8, y + 0.14 * D, 0.72 * D, 0.38 * D, lambda *_: 0.46 * D, 0.03 * D)),
        softBlock(-0.95 * D, 0.95 * D, y + 0.97 * D, H, -0.95 * D, 0.95 * D, 0.04 * D)]
    if o.brackets:
        for s in [-1, 1]:
            soup.append(ironBracket(s, 0.5 * D, H - o.brackets, o.brackets, 0.024))
    p.add(o.material, concat(*soup), "column")

def pilotis(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    p.add(o.material, shaft(0, H, D / 2, D / 2, Obj(steps=1, segs=48)), "column", Obj(uv=["cyl", D / 2]))

def mushroom(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    cap = 1.35 * D
    y = H - cap
    R = 1.95 * D
    def fn(i):
        t = (i + 1) / 10
        return [0.5 * D + (R - 0.5 * D) * (1 - sqrt(1 - power(t, 1.9))), y + (cap - 0.24 * D) * t]
    p.add(o.material, concat(turned([[0.5 * D, 0], [0.5 * D, y], *range_(10, fn), [R, H - 0.16 * D]], 48),
        softBlock(-2.1 * D, 2.1 * D, H - 0.165 * D, H, -2.1 * D, 2.1 * D, 0.02 * D)), "column", Obj(uv=["cyl", D / 2]))

def cruciform(p=undefined, D=undefined, H=undefined, o=undefined, *_):
    a = D / 2
    w = 0.13 * D
    e = 0.06 * D
    arm = [[a - e, -w], [a, -w + e], [a, w - e], [a - e, w], [w, w]]
    def fn(i):
        def fn(item):
            x, z = take(item, 2)
            c = round(cos(PI / 2 * i))
            s = round(sin(PI / 2 * i))
            return [c * x - s * z, s * x + c * z]
        return [fn(v) for v in arm]
    plan = flat(range_(4, fn))
    p.add(o.material, slab(plan, 0, H), "column")
BUILD = Obj(doric=doric, ionic=ionic, corinthian=corinthian, tuscan=tuscan, papyrus_bud=papyrus_bud,
    papyrus_bell=papyrus_bell, persian=persian, byzantine=byzantine, nasrid=nasrid, romanesque=romanesque,
    colonnette=colonnette, gothic=gothic, timber=timber, cast_iron=cast_iron, pilotis=pilotis, mushroom=mushroom,
    cruciform=cruciform)

COLUMN_VARIANT = freeze_data(Obj(doric="column.greek_doric", ionic="column.greek_ionic", corinthian="column.corinthian",
    tuscan="column.tuscan", papyrus_bud="column.papyrus_bud", papyrus_bell="column.papyrus_bell",
    persian="column.persian", byzantine="column.byzantine", nasrid="column.nasrid", romanesque="column.romanesque_pier",
    colonnette="column.colonnette", gothic="column.gothic_pier", timber="column.timber_bracket",
    cast_iron="column.cast_iron", pilotis="column.pilotis", mushroom="column.mushroom", cruciform="column.cruciform"))

def createColumn(K, parent, opts=undefined):
    """Column, pier or post of a given `order` (see `COLUMN_ORDERS`). Give `diameter`, `height` or
    both; a missing one follows the order's ratio. `tiers` sets the arms of a bracket set and
    `brackets` the reach in metres of cast-iron spandrel brackets.
    """
    if opts is undefined:
        opts = Obj()
    order = opts.order
    if order is undefined:
        order = "doric"
    spec = columnOrder(order)
    src = columnSize(order, Obj(height=3.6) if nil(opts.diameter) and nil(opts.height) else opts)
    D, H, ratio = src.diameter, src.height, src.ratio
    positive("createColumn", Obj(diameter=D, height=H))
    p = begin(K, parent, "Column", opts)
    taper = shaftDiminution(H) if spec.taper == "vitruvius" else spec.taper
    tiers = default(opts.tiers, 2)
    BUILD[order](p, D, H, Obj(material=spec.material if nil(opts.material) else opts.material, taper=taper,
        entasis=spec.entasis if nil(opts.entasis) else opts.entasis, tiers=tiers, brackets=default(opts.brackets, 0)))
    p.record(Obj(kind="column", order=order, diameter=D, height=H))
    wide = (1.4 + 1.1 * tiers) * D if order == "timber" else spec.abacus * D
    return finish(p, COLUMN_VARIANT[order], Obj(order=order, diameter=D, height=H, ratio=ratio, topY=H, taper=taper,
        abacus=wide, footprint=max_(D, 2.1 * D if order == "cast_iron" else 1.4 * D if truthy(spec.base) else D)),
        Obj(top=K.anchor(p.g, f"{text(p.name)}.top", 0, H, 0)))

def gapLimit(order, carries):
    """Range of clear gaps, in diameters, for what the row carries: `stone`, `timber` or `arch`."""
    gap = columnOrder(order).gap
    if carries == "stone":
        return [STONE_LINTEL_GAP.lo, STONE_LINTEL_GAP.hi]
    # An arch turns the load along the wall, so slim supports may stand far apart; a working bound.
    return [gap.lo * 0.5, min_(gap.hi * 3, 14)] if carries == "arch" else [gap.lo, max_(gap.hi, 4.5)]

def createColonnade(K, parent, opts=undefined):
    """Row of `count` columns along X, centred. `spacing` is a class name, a clear gap in diameters,
    or `{ axial }` in metres. `carries` picks the spacing rule: `stone` lintels, `timber` or `arch`.
    """
    if opts is undefined:
        opts = Obj()
    order, count, carries = fields(opts, order="doric", count=4, carries=undefined)
    if carries is undefined:
        carries = "timber" if order in ("timber", "cast_iron", "pilotis", "mushroom", "cruciform",) else "stone"
    if not is_integer(count) or count < 1:
        raise RangeError("createColonnade: count must be a positive integer")
    size = columnSize(order, Obj(height=3.6) if nil(get(opts, "diameter")) and nil(get(opts, "height")) else opts)
    pitch = get(get(opts, "spacing"), "axial") if get(opts, "spacing") and is_object(get(opts,
        "spacing")) else axialSpacing(size.diameter, columnOrder(order).gap.value if nil(get(opts,
        "spacing")) else get(opts, "spacing"))
    p = begin(K, parent, "Colonnade", opts)
    xs = range_(count, lambda i: (i - (count - 1) / 2) * pitch)
    first = createColumn(K, p.g, merge(opts, size, name=f"{text(p.name)}.0", x=xs[0], y=0, z=0, yaw=0))
    for i, x in enumerate(xs[1:]):
        repeat(K, first, p.g, f"{text(p.name)}.{text(i + 1)}", x, 0)
    if count > 1:
        p.record(Obj(kind="spacing", gap=div(pitch, size.diameter) - 1, limit=gapLimit(order, carries)))
    return finish(p, COLUMN_VARIANT[order], merge(first.userData.info, count=count, pitch=pitch, positions=[[x,
        0] for x in xs], width=pitch * (count - 1)))

# ── Lintels, entablatures and pediments ──────────────────────────────────────
ENTABLATURE = Obj(
# Heights in lower diameters: architrave, frieze, cornice.
doric=Obj(parts=[0.5, 0.75, 0.34], reach=0.42, variant="span.doric_entablature",
    material="statuary"), ionic=Obj(parts=[0.55, 0.42, 0.42], reach=0.5, variant="span.ionic_entablature",
    material="statuary"), tuscan=Obj(parts=[0.5, 0.4, 0.36], reach=0.4, variant="span.tuscan_entablature",
    material="travertine"), egyptian=Obj(parts=[0.62, 0.12, 0.6], reach=0.34, variant="span.egyptian_cornice",
    material="sandstone"))

def createEntablature(K, parent, opts=undefined):
    """Entablature of `length` along X over columns of lower `diameter`, `pitch` apart. Doric puts a
    triglyph on every column axis and evenly between, `perBay` to a bay.
    """
    if opts is undefined:
        opts = Obj()
    style, length, D, pitch, perBay, faces = fields(opts, style="doric", length=6, diameter=0.5, pitch=undefined,
        perBay=2, faces="both")
    if pitch is undefined:
        pitch = length / 3
    spec = oneOf(ENTABLATURE, style, "createEntablature", "style")
    positive("createEntablature", Obj(length=length, diameter=D, pitch=pitch))
    p = begin(K, parent, "Entablature", opts)
    stone = spec.material if nil(opts.material) else opts.material
    ha, hf, hc = take([v * D for v in spec.parts], 3)
    t = default(opts.depth, 0.84 * D)
    half = t / 2
    L = length
    H = ha + hf + hc
    sides = [1, -1] if faces == "both" else [1] if faces == "front" else [-1]
    def both(soup):
        def fn(s):
            def fn_3(item_3):
                a, b, c = take(item_3, 3)
                return [a, b, -c]
            return slice_of(soup if s > 0 else mapSoup(soup, fn_3))
        return [fn(v) for v in sides]
    out = []
    if style == "doric":
        out.extend([block(-L / 2, L / 2, 0, ha + 0.003, -half, half), block(-L / 2 - 0.004, L / 2 + 0.004,
            ha - 0.07 * D, ha, -half - 0.035 * D, half + 0.035 * D)])
        out.append(block(-L / 2 + 0.002, L / 2 - 0.002, ha - 0.001, ha + hf + 0.003, -half + 0.05 * D, half - 0.05 * D))
        w = 0.5 * D
        g = w / 6
        plan = [[-w / 2, 0], [-w / 2, 0.055 * D], [-w / 2 + g * 0.5, 0.085 * D], [-g * 1.5, 0.085 * D], [-g, 0.04 * D],
            [-g * 0.5, 0.085 * D], [g * 0.5, 0.085 * D], [g, 0.04 * D], [g * 1.5, 0.085 * D], [w / 2 - g * 0.5,
            0.085 * D], [w / 2, 0.055 * D], [w / 2, 0]]
        bays = round(div(L, pitch))
        n = bays * perBay
        for i in irange(0, n, last=True):
            x = -(bays * pitch / 2) + div(i * pitch, perBay)
            cx = min_(L / 2 - w / 2, max_(-L / 2 + w / 2, x))
            for s in both(move(slab(plan, ha + 0.002, ha + hf - 0.09 * D), cx, 0, half - 0.055 * D)):
                out.append(s)
            for s in both(block(cx - w / 2, cx + w / 2, ha - 0.115 * D, ha - 0.068 * D, half - 0.01, half + 0.032 * D)):
                out.append(s)
        out.append(block(-L / 2 - 0.02 * D, L / 2 + 0.02 * D, ha + hf - 0.092 * D, ha + hf + 0.002, -half - 0.05 * D,
            half + 0.05 * D))
    elif style == "egyptian":
        out.append(block(-L / 2, L / 2, 0, ha + 0.004, -half, half))
        for s in sides:
            out.append(bar([-L / 2 - 0.01, ha + hf / 2, s * half], [L / 2 + 0.01, ha + hf / 2, s * half], hf * 0.62,
                16))
        out.append(block(-L / 2 + 0.003, L / 2 - 0.003, ha, ha + hf + 0.004, -half + 0.01, half - 0.01))
    else:
        # Fasciae step out in the ratio 3:4:5; the Tuscan architrave stays plain.
        steps = [0, 3 / 12, 7 / 12, 1] if style == "ionic" else [0, 1]
        for i, u in enumerate(steps[1:]):
            out.append(block(-L / 2 - 0.012 * D * i, L / 2 + 0.012 * D * i, ha * 0.9 * steps[i], ha * 0.9 * u + 0.003,
                -half - 0.022 * D * i, half + 0.022 * D * i))
        out.append(block(-L / 2 - 0.05 * D, L / 2 + 0.05 * D, ha * 0.9, ha, -half - 0.08 * D, half + 0.08 * D))
        out.append(block(-L / 2 + 0.002, L / 2 - 0.002, ha - 0.002, ha + hf + 0.003, -half, half))
        if style == "ionic":
            n = max_(3, round(div(L, 0.17 * D)))
            for i in irange(n):
                for s in both(blockOn(-L / 2 + div(L * (i + 0.5), n), ha + hf + 0.001, half + 0.05 * D, div(L, n) * 0.6,
                        0.15 * D, 0.14 * D)):
                    out.append(s)
            out.append(block(-L / 2 - 0.03 * D, L / 2 + 0.03 * D, ha + hf, ha + hf + 0.155 * D, -half - 0.02 * D,
                half + 0.02 * D))
    # Cornice section, projecting on both faces, or a hollow cavetto for Egypt.
    y = ha + hf + (0.15 * D if style == "ionic" else 0)
    h = H - y
    r = spec.reach * D
    def fn(i):
        a = PI / 2 * (i + 1) / 8
        return [r * (1 - cos(a)), h * 0.72 * sin(a)]
    prof = [[0, 0], *range_(8, fn), [r, h]] if style == "egyptian" else [[0.03 * D, 0], [0.09 * D, h * 0.16], [r * 0.84,
        h * 0.24], [r * 0.86, h * 0.68], [r * 0.94, h * 0.76], [r, h * 0.96], [r, h]]
    def face(s, *_):
        return [[s * (half + a), y + b] for a, b, *_ in (prof if includes(sides, s) else [[0.02 * D, 0], [0.02 * D,
            h]])]
    end = 0 if opts.ends == "flush" else r * 0.94
    out.append(profileX([*face(1), *reverse(face(-1))], L + 2 * end))
    p.each(stone, [concat(*out)], "entablature")
    return finish(p, spec.variant, Obj(style=style, length=L, height=H, depth=t, reach=r, topY=H, pitch=pitch,
        architrave=ha, frieze=hf))

def createPediment(K, parent, opts=undefined):
    """Gabled pediment over `span`: tympanum one ninth of the span, raking cornices, recessed field."""
    if opts is undefined:
        opts = Obj()
    span, depth, thickness, acroteria, reach = fields(opts, span=5, depth=0.5, thickness=0.16, acroteria=True,
        reach=0.16)
    positive("createPediment", Obj(span=span, depth=depth, thickness=thickness))
    p = begin(K, parent, "Pediment", opts)
    rise = default(opts.rise, span / 9)
    stone = default(opts.material, "statuary")
    e = span / 2
    slope = div(rise, e)
    v = thickness * hypot(1, slope)
    p.add(stone, plate([[-e, 0], [e, 0], [0, rise]], depth * 0.7, -depth * 0.06), "tympanum")
    rake = [[-e - reach, -reach * slope], [0, rise], [e + reach, -reach * slope], [e + reach, v * 0.55 - reach * slope],
        [e, v], [0, rise + v], [-e, v], [-e - reach, v * 0.55 - reach * slope]]
    p.add(stone, plate(rake, depth + 0.02, 0.002), "raking")
    p.add(stone, plate([[-e - reach * 0.6, v * 0.45 - reach * 0.6 * slope], [0, rise + v * 0.45], [e + reach * 0.6,
        v * 0.45 - reach * 0.6 * slope], [e + reach * 0.6, v * 0.98 - reach * 0.6 * slope], [0, rise + v * 1.06],
        [-e - reach * 0.6, v * 0.98 - reach * 0.6 * slope]], depth + 2 * reach, 0.001), "corona")
    if acroteria:
        s = rise * 0.42
        def fn(i):
            u = PI * (0.02 + 0.96 * (i / 12))
            return [0.5 * cos(u), 0.42 + 0.5 * sin(u) + 0.16 * sin(u) ** 6]
        fan = [[-0.3, 0], [0.3, 0], [0.22, 0.16], *range_(13, fn), [-0.22, 0.16]]
        def palmette(x, y, k):
            return move(plate([[a * k, b * k] for a, b, *_ in fan], depth * 0.3), x, y, depth * 0.3)
        p.add(stone, concat(palmette(0, rise + v * 1.02, s * 1.25), palmette(-e, v * 0.9, s), palmette(e, v * 0.9, s)),
            "acroteria")
    return finish(p, "span.pediment", Obj(span=span, rise=rise, depth=depth, height=rise + v, slope=math.atan(slope)))

BEAMS = Obj(stone=Obj(w=0.42, h=0.46, variant="span.stone_lintel", material="limestone"), timber=Obj(w=0.22, h=0.28,
    variant="span.timber_beam", material="oak"), steel=Obj(w=0.18, h=0.3, variant="span.steel_beam", material="iron"))

def createBeam(K, parent, opts=undefined):
    """Straight member along X: `kind` is `stone`, `timber` or `steel` (rolled I section)."""
    if opts is undefined:
        opts = Obj()
    kind, length = fields(opts, kind="timber", length=3)
    spec = oneOf(BEAMS, kind, "createBeam", "kind")
    width = spec.w if nil(opts.width) else opts.width
    height = spec.h if nil(opts.height) else opts.height
    positive("createBeam", Obj(length=length, width=width, height=height))
    p = begin(K, parent, "Beam", opts)
    a = width / 2
    f = height * 0.09
    t = width * 0.06
    soup = profileX([[-a, 0], [a, 0], [a, f], [t, f * 1.5], [t, height - f * 1.5], [a, height - f], [a, height], [-a,
        height], [-a, height - f], [-t, height - f * 1.5], [-t, f * 1.5], [-a, f]],
        length) if kind == "steel" else softBlock(-length / 2, length / 2, 0, height, -a, a,
        0.02 if kind == "stone" else 0.016)
    p.add(spec.material if nil(opts.material) else opts.material, soup, "beam")
    return finish(p, spec.variant, Obj(kind=kind, length=length, width=width, height=height, topY=height))

# ── Arches and arcades ───────────────────────────────────────────────────────
ARCH_VARIANT = freeze_data(Obj(round="span.round_arch", segmental="span.segmental_arch",
    equilateral="span.pointed_arch", lancet="span.lancet_arch", drop="span.drop_arch", horseshoe="span.horseshoe_arch",
    ogee="span.ogee_arch", tudor="span.tudor_arch", keel="span.keel_arch"))

def curveOpts(o):
    return from_entries([[k, o[k]] for k in [k for k in ["rise", "sharpness", "lift", "turn", "sweep",
        "segments"] if js_at(o, k) is not undefined]])

def createArch(K, parent, opts=undefined):
    """Free-standing arch of clear `span`, its ring `ring` deep and `depth` thick, cut into
    `voussoirs` wedges (0 for one ring). `jamb` adds piers of that height below the springing.
    """
    if opts is undefined:
        opts = Obj()
    profile, span, ring, depth, voussoirs, jamb, keystone = fields(opts, profile="round", span=2, ring=0.26, depth=0.4,
        voussoirs=13, jamb=1.6, keystone=undefined)
    if keystone is undefined:
        keystone = profile == "round" or profile == "segmental"
    positive("createArch", Obj(span=span, ring=ring, depth=depth))
    curve = archCurve(profile, span, curveOpts(opts))
    p = begin(K, parent, "Arch", opts)
    stone = default(opts.material, "limestone")
    p.add(stone, archRing(curve, ring, depth, Obj(count=voussoirs, y=jamb)), "ring")
    if keystone:
        w = min_(0.12 * span, ring * 0.55)
        p.add(stone, plate([[-w * 0.72, jamb + curve.rise - 0.02], [w * 0.72, jamb + curve.rise - 0.02], [w * 1.15,
            jamb + curve.rise + ring * 1.18], [-w * 1.15, jamb + curve.rise + ring * 1.18]], depth + 0.07), "keystone")
    foot = -curve.offset(ring)[0][0]
    if jamb > 0:
        def fn(s):
            a = -foot if s < 0 else span / 2
            b = -span / 2 if s < 0 else foot
            courses = max_(2, round(jamb / 0.42))
            wide = 0.045
            return concat(*range_(courses, lambda i: softBlock(a, b, div(i * (jamb - 0.13), courses) + 0.004,
                div((i + 1) * (jamb - 0.13), courses) - 0.004, -depth / 2, depth / 2, 0.01)), softBlock(a - wide,
                b + wide, jamb - 0.13, jamb - 0.004, -depth / 2 - wide, depth / 2 + wide, 0.018))
        p.each(stone, [fn(v) for v in [-1, 1]], "jamb")
    p.record(Obj(kind="arch", profile=profile, span=span, rise=curve.rise, points=curve.points, opts=curveOpts(opts)))
    return finish(p, ARCH_VARIANT[profile], Obj(profile=profile, span=span, rise=curve.rise, ring=ring, depth=depth,
        springY=jamb, crownY=jamb + curve.rise, height=jamb + curve.rise + ring, width=2 * foot))

ARCADES = Obj(roman=Obj(profile="round", order="pier", variant="span.roman_arcade", material="travertine"),
    renaissance=Obj(profile="round", order="corinthian", variant="span.renaissance_arcade", material="limestone"),
    romanesque=Obj(profile="round", order="romanesque", variant="span.romanesque_arcade", material="limestone"),
    gothic=Obj(profile="equilateral", order="gothic", variant="span.gothic_arcade", material="limestone"),
    nasrid=Obj(profile="horseshoe", order="nasrid", variant="span.nasrid_arcade", material="limewash",
    columns="statuary"), ottoman=Obj(profile="keel", order="nasrid", variant="span.ottoman_arcade",
    material="limestone", columns="statuary"), persian=Obj(profile="keel", order="pier", variant="span.persian_arcade",
    material="brickPlain"))

def createArcade(K, parent, opts=undefined):
    """Arcade of `bays` arches, `pitch` apart, on supports `springY` tall. `style` picks the arch,
    the support and the stone; `paired` doubles slender supports across the wall. `ends: false`
    drops the end supports so runs can meet at a corner pier.
    """
    if opts is undefined:
        opts = Obj()
    style, bays, pitch, springY, depth, band, archivolt, paired, ends = fields(opts, style="renaissance", bays=3,
        pitch=2.4, springY=2.4, depth=0.42, band=0.32, archivolt=0.14, paired=False, ends=True)
    spec = oneOf(ARCADES, style, "createArcade", "style")
    positive("createArcade", Obj(bays=bays, pitch=pitch, springY=springY, depth=depth))
    p = begin(K, parent, "Arcade", opts)
    profile = spec.profile if nil(opts.profile) else opts.profile
    order = spec.order if nil(opts.order) else opts.order
    pier = default(opts.pier, pitch * 0.24) if order == "pier" else None
    slim = order == "nasrid"
    D = div(springY, COLUMN_ORDERS[order].ratio.value) if nil(got := opts.diameter if nil(pier) else pier) else got
    cut = curveOpts(opts)
    # A horseshoe swells past its jambs, so its supports must keep that much wall between arches.
    swell = 2 * archCurve(profile, 1, merge(cut, rise=div(cut.rise, pitch)) if cut.rise else cut).maxHalf - 1
    seatW = max_(pier + 0.02 if pier else min_(pitch * 0.3, COLUMN_ORDERS[order].abacus * D * (1 if slim else 0.94)),
        div(swell * pitch, 1 + swell) + 0.07 if swell > 1e-6 else 0)
    span = pitch - seatW
    curve = archCurve(profile, span, cut)
    top = curve.rise + archivolt + band
    L = bays * pitch + seatW
    mat = spec.material if nil(opts.material) else opts.material
    openings = range_(bays, lambda i: merge(Obj(x=(i - (bays - 1) / 2) * pitch, y=0, w=span, h=curve.rise,
        profile=profile), cut))
    for s in wallPieces(Obj(width=L, height=top, thickness=depth, openings=openings)):
        p.add(mat, move(s, 0, springY, depth / 2), "spandrel")
    ringDepth = depth + 0.1
    for o in openings:
        p.add(mat, archRing(curve, archivolt, ringDepth, Obj(x=o.x, y=springY + 0.002)), "archivolt")
    p.add(mat, softBlock(-L / 2 - 0.03, L / 2 + 0.03, springY + top - 0.004, springY + top + 0.1, -depth / 2 - 0.05,
        depth / 2 + 0.05, 0.025), "string")
    xs = [_ for i, _ in enumerate(range_(bays + 1, lambda i: (i - bays / 2) * pitch)) if ends or i > 0 and i < bays]
    if pier:
        p.add(mat, concat(*[concat(softBlock(x - pier / 2 - 0.05, x + pier / 2 + 0.05, 0, 0.26, -depth / 2 - 0.05,
            depth / 2 + 0.05, 0.02), block(x - pier / 2, x + pier / 2, 0.25, springY - 0.1, -depth / 2, depth / 2),
            softBlock(x - pier / 2 - 0.05, x + pier / 2 + 0.05, springY - 0.12, springY - 0.001, -depth / 2 - 0.05,
            depth / 2 + 0.05, 0.02)) for x in xs]), "pier")
    else:
        first = None
        for i, x in enumerate(xs):
            def fn(s):
                nonlocal first
                z = s * (depth / 2 - D * 0.5)
                name = f"{text(p.name)}.support.{text(i)}{"b" if s > 0 else ""}"
                if not first:
                    first = createColumn(K, p.g, Obj(order=order, diameter=D, height=springY, name=name, x=x, z=z,
                        material=default(spec.columns if nil(opts.columnMaterial) else opts.columnMaterial, mat)))
                else:
                    repeat(K, first, p.g, name, x, z)
            for_each([-1, 1] if paired else [0], fn)
        p.record(Obj(kind="spacing", gap=div(pitch, D) - 1, limit=gapLimit(order, "arch")))
    p.record(Obj(kind="arch", profile=profile, span=span, rise=curve.rise, points=curve.points, opts=cut))
    return finish(p, spec.variant, Obj(style=style, profile=profile, bays=bays, pitch=pitch, span=span, springY=springY,
        crownY=springY + curve.rise, height=springY + top + 0.1, depth=depth, width=L, positions=[[x, 0] for x in xs],
        footprint=pier + 0.1 if pier else 1.4 * D))

# ── Timber trusses, joists and slabs ─────────────────────────────────────────
def createTruss(K, parent, opts=undefined):
    """Roof truss in the XY plane across `span`. `king_post`: tie, principals, post and struts.
    `hammerbeam`: brackets step in from the walls on curved braces and leave the middle clear.
    """
    if opts is undefined:
        opts = Obj()
    type_, span, pitch, size = fields(opts, type="king_post", span=6, pitch=undefined, size=0.2)
    if pitch is undefined:
        pitch = 0.96 if type_ == "hammerbeam" else 0.56
    positive("createTruss", Obj(span=span, pitch=pitch, size=size))
    p = begin(K, parent, "Truss", opts)
    e = span / 2
    rise = e * math.tan(pitch)
    s = size
    out = []
    def add(a=undefined, b=undefined, w=undefined, h=undefined, *_):
        return push(out, beam([a[0], a[1], 0], [b[0], b[1], 0], w, h))
    def curved(a, b, bulge, w, h):
        m = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]
        d = hypot(b[0] - a[0], b[1] - a[1])
        n = [div(b[1] - a[1], d), div(a[0] - b[0], d)]
        def fn(i):
            t = i / 12
            k = 4 * t * (1 - t) * bulge
            return [lerp(a[0], b[0], t) + n[0] * k, lerp(a[1], b[1], t) + n[1] * k, 0]
        path = range_(13, fn)
        out.append(sweep(path, [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]], [0, 0, 1]))
        return m
    if type_ == "king_post":
        out.append(softBlock(-e, e, 0, s * 1.35, -s / 2, s / 2, 0.012))
        for k in [-1, 1]:
            add([k * (e - s * 0.3), s * 1.1], [k * s * 0.3, rise], s * 0.98, s * 1.05)
            add([k * s * 0.35, s * 1.75], [k * e * 0.5, rise * 0.5], s * 0.8, s * 0.7)
        w = s * 0.55
        out.append(plate([[-w * 1.45, s * 1.3], [w * 1.45, s * 1.3], [w * 1.45, s * 2.1], [w * 0.85, s * 2.7],
            [w * 0.85, rise - s * 1.7], [w * 1.5, rise - s * 0.9], [w * 1.5, rise], [0, rise + s * 0.8], [-w * 1.5,
            rise], [-w * 1.5, rise - s * 0.9], [-w * 0.85, rise - s * 1.7], [-w * 0.85, s * 2.7], [-w * 1.45, s * 2.1]],
            s * 1.06))
    elif type_ == "hammerbeam":
        inn = e * 0.52
        y1 = rise * 0.06
        def slopeY(x):
            return rise * (1 - div(x, e))
        for k in [-1, 1]:
            add([k * e, 0], [k * s * 0.25, rise], s, s * 1.15)
            out.append(softBlock(min_(k * e, k * inn), max_(k * e, k * inn), y1, y1 + s * 1.2, -s * 0.55, s * 0.55,
                0.014))
            add([k * (inn + s * 0.5), y1 + s], [k * (inn + s * 0.5), slopeY(inn + s * 0.5) - s * 0.2], s * 0.94,
                s * 0.9)
            add([k * (e - s * 0.4), -rise * 0.46], [k * (e - s * 0.4), y1 + s * 0.1], s * 0.9, s * 0.8)
            curved([k * (e - s * 0.7), -rise * 0.42], [k * (inn + s * 0.4), y1 + s * 0.1], k * e * 0.1, s * 0.74,
                s * 0.85)
            curved([k * (inn + s * 0.2), y1 + s * 1.3], [k * s * 0.1, rise * 0.7 + s * 0.3], k * e * 0.16, s * 0.76,
                s * 0.85)
            out.append(turned([[s * 0.2, y1 - s * 0.75], [s * 0.52, y1 - s * 0.45], [s * 0.3, y1 - s * 0.15], [s * 0.6,
                y1 + s * 0.05]], 14, k * (inn + s * 0.5), 0))
        out.append(softBlock(-e * 0.29, e * 0.29, rise * 0.7, rise * 0.7 + s, -s * 0.46, s * 0.46, 0.01))
    else:
        raise RangeError(f"createTruss: unknown type \"{text(type_)}\" (expected one of: king_post, hammerbeam)")
    p.add(default(opts.material, "oak"), concat(*out), "truss")
    return finish(p, f"roof.{text(type_)}_truss", Obj(type=type_, span=span, rise=rise, pitch=pitch, height=rise + s,
        size=s), Obj(ridge=K.anchor(p.g, f"{text(p.name)}.ridge", 0, rise, 0)))

def createJoistCeiling(K, parent, opts=undefined):
    """Exposed joists over `width` by `depth` on `beams` main beams along X, boarded above."""
    if opts is undefined:
        opts = Obj()
    width, depth, spacing, beams, joist, boards, section = fields(opts, width=5, depth=4, spacing=0.52, beams=1,
        joist=0.13, boards=True, section="full")
    positive("createJoistCeiling", Obj(width=width, depth=depth, spacing=spacing, joist=joist))
    cut = seen(section, "createJoistCeiling")
    p = begin(K, parent, "JoistCeiling", opts)
    wood = default(opts.material, "oak")
    n = max_(2, round(div(width, spacing)))
    z1 = -depth / 2 + depth * 0.45 if cut else depth / 2
    h = joist * 1.4
    H = joist * 2.1 if beams else 0
    def fn(i):
        x = -width / 2 + joist / 2 + div((width - joist) * i, n)
        return softBlock(x - joist / 2, x + joist / 2, H, H + h, -depth / 2, z1, 0.012)
    p.add(wood, concat(*range_(n + 1, fn)), "joists")
    if beams:
        def fn_2(i):
            z = -depth / 2 + div(depth * (i + 1), beams + 1)
            return softBlock(-width / 2, width / 2, 0, H + 0.02, z - joist * 0.9, z + joist * 0.9, 0.02)
        p.add(wood, concat(*range_(beams, fn_2)), "beams")
    if boards:
        p.add(wood, block(-width / 2, width / 2, H + h - 0.001, H + h + 0.03, -depth / 2,
            -depth / 2 + depth * 0.2 if cut else depth / 2), "boards")
    return finish(p, "span.joist_ceiling", Obj(width=width, depth=depth, height=H + h + 0.03, count=n + 1,
        spacing=div(width, n)))

def createFlatSlab(K, parent, opts=undefined):
    """Reinforced flat slab with a recessed shadow edge; `coffers` presses a square grid into it."""
    if opts is undefined:
        opts = Obj()
    width, depth, thickness, coffers = fields(opts, width=5, depth=4, thickness=0.26, coffers=0)
    positive("createFlatSlab", Obj(width=width, depth=depth, thickness=thickness))
    p = begin(K, parent, "FlatSlab", opts)
    stone = default(opts.material, "concrete")
    if coffers:
        nx = max_(1, round(div(width, coffers)))
        nz = max_(1, round(div(depth, coffers)))
        rib = min_(div(width, nx), div(depth, nz)) * 0.24
        y = thickness * 0.72
        def fn(i):
            x = lerp(-width / 2 + rib / 2, width / 2 - rib / 2, div(i, nx))
            return block(x - rib / 2, x + rib / 2, 0, y + 0.004, -depth / 2, depth / 2)
        def fn_2(i):
            z = lerp(-depth / 2 + rib / 2, depth / 2 - rib / 2, div(i, nz))
            return block(-width / 2 + 0.001, width / 2 - 0.001, 0.003, y + 0.002, z - rib / 2, z + rib / 2)
        strips = [*range_(nx + 1, fn), *range_(nz + 1, fn_2)]
        p.add(stone, concat(*strips), "ribs")
        p.add(stone, block(-width / 2, width / 2, y, thickness, -depth / 2, depth / 2), "slab")
    else:
        p.add(stone, softBlock(-width / 2, width / 2, thickness * 0.2, thickness, -depth / 2, depth / 2, 0.02), "slab")
        p.add(stone, block(-width / 2 + 0.1, width / 2 - 0.1, 0, thickness * 0.21, -depth / 2 + 0.1, depth / 2 - 0.1),
            "shadow")
    return finish(p, "span.coffered_slab" if coffers else "span.flat_slab", Obj(width=width, depth=depth,
        thickness=thickness, height=thickness))

