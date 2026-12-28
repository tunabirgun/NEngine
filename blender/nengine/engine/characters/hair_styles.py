# SPDX-License-Identifier: MIT
# Translated from src/characters/hair_styles.js. Do not edit.
"""Cuts, headscarves and face hair for `dressHair()`.

Every entry of `HAIR_STYLES` and `FACE_HAIR` is a function that adds its parts to a head `h`: `h.head` holds what sits
still on the head, `h.loose` what hangs and moves, `h.neck` and `h.chest` the wound and hanging ends of a shawl.
"""
import math
from ..js import Obj, default, div, fields, freeze_data, irange, map_with, merge, pairs, power, take, undefined
from ..core.math import clamp, lerp, pi as PI, tau as TAU
from .hair_geometry import (HEAD, RAD, V, angleOf, cloth, coil, curls, curve, fromCrown, hash, layout, lock, normalAt,
    onSkull, onSquare, scalp, smooth, strands, tube, unit)

sin = math.sin
cos = math.cos
min_ = min
max_ = max
abs_ = abs
floor = math.floor
acos = math.acos
hypot = math.hypot

# Lower edge of the hair round the head as `[degrees from the face, height in metres]`; one side, mirrored.
HAIRLINES = freeze_data(Obj(man=[[0, 0.088], [28, 0.087], [48, 0.070], [66, 0.046], [84, 0.030], [90, -0.012], [101,
    -0.016], [111, 0.004], [120, 0.002], [133, -0.040], [155, -0.066], [180, -0.070]], boy=[[0, 0.080], [30, 0.078],
    [52, 0.058], [72, 0.034], [90, 0.024], [97, -0.012], [104, 0.010], [118, 0.006], [132, -0.044], [180, -0.062]],
    thin=[[0, 0.106], [30, 0.108], [48, 0.092], [64, 0.058], [82, 0.032], [90, -0.012], [101, -0.016], [111, 0.004],
    [120, 0.002], [133, -0.040], [180, -0.070]], highDomed=[[0, 0.105], [26, 0.104], [46, 0.092], [60, 0.068], [70,
    0.036], [78, 0.000], [86, -0.048], [98, -0.076], [120, -0.088], [150, -0.096], [180, -0.098]], receding=[[0, 0.093],
    [26, 0.095], [44, 0.110], [55, 0.102], [67, 0.060], [82, 0.032], [90, -0.012], [101, -0.016], [111, 0.004], [120,
    0.002], [133, -0.040], [180, -0.070]], woman=[[0, 0.086], [30, 0.080], [54, 0.052], [76, 0.026], [92, -0.004], [108,
    -0.012], [126, -0.040], [155, -0.066], [180, -0.072]]))

def lineOf(points, lean=0):
    """A hairline as heights from -1 to 1; `lean` lifts one corner of the forehead."""
    f = curve(points)
    return lambda phi=undefined, *_: div(f(abs_(phi)), HEAD[1]) + lean * smooth(80, 20,
        abs_(phi)) * (1 if phi > 0 else -1)

# ── Building blocks ─────────────────────────────────────────────────────────
def sweep(h, list_, opts=undefined, *_):
    """Locks laid over the scalp. Each entry is `[from, to, own]` with `[degrees, height]` pairs; `rise` lifts the middle."""
    width, thick, lift, rise, drop, wiggle, first, start, end = fields(opts, width=0.026, thick=0.012, lift=0.012,
        rise=0.010, drop=0.004, wiggle=0, first=300, start=0.35, end=0.16)
    for n, item in pairs(list_):
        from_, to, own = take(item, 3)
        if own is undefined:
            own = Obj()
        a = unit(from_[0], div(from_[1], HEAD[1]))
        z = unit(to[0], div(to[1], HEAD[1]))
        id = first + n
        def fn(_, i):
            u = i / 4
            q = V().lerpVectors(a, z, u).normalize()
            q.x += 0.5 * wiggle * sin(u * 7 + id)
            height = lerp(default(own.lift, lift), default(own.drop, drop), power(u, 1.5)) + default(own.rise,
                rise) * sin(PI * u) + default(own.kick, 0) * u ** 3
            return onSkull(q.normalize(), height)
        path = [fn(undefined, i) for i in range(5)]
        lock(h.head, path, Obj(width=default(own.width, width) * (0.88 + 0.24 * hash(id, h.seed)),
            thick=default(own.thick, thick), steps=7, taper=[start, default(own.end, end)], tint=lambda u, s, *_,
            id=id: h.tint(id, Obj(along=lerp(0.2, 0.9, u), relief=0.62 + 0.38 * s))))

def curtain(h, opts):
    """Hanging lengths: broad locks from under the top hair, past the temples and round the nape to `end(phi)`. `flare`
    moves the ends outward, `curl` bends them in, `wave` ripples them, `blunt` is the width left at the tip.
    """
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 62
    count = opts.count
    if count is undefined:
        count = 13
    start = opts.start
    if start is undefined:
        start = 0.098
    end = opts.end
    puff = opts.puff
    if puff is undefined:
        puff = 0.026
    flare = opts.flare
    if flare is undefined:
        flare = 0
    curl = opts.curl
    if curl is undefined:
        curl = 0.008
    wave = opts.wave
    if wave is undefined:
        wave = 0
    width = opts.width
    if width is undefined:
        width = 0.060
    thick = opts.thick
    if thick is undefined:
        thick = 0.013
    blunt = opts.blunt
    if blunt is undefined:
        blunt = 0.62
    first = opts.first
    if first is undefined:
        first = 400
    for ring in range(2):
        for i in irange(count - ring):
            phi = lerp(from_, 360 - from_, div(i + 0.5 * ring, count - 1))
            id = first + ring * 40 + i
            low = end(phi - 360 if phi > 180 else phi) + 0.016 * (hash(id, h.seed) - 0.5) + 0.004 * ring
            phase = hash(id, h.seed, 8) * 2 + 0.5 * i
            lean = 14 * (hash(id, h.seed, 9) - 0.5)
            def fn(_, k):
                u = k / 7
                y = lerp(start - 0.03 * ring, low, u)
                level = max_(y, -0.030)
                turn = phi + lean * u
                p = onSkull(unit(turn, div(level, HEAD[1])), lerp(puff * 0.25, puff, smooth(0, 0.34, u)) - 0.008 * ring)
                r = 1 + flare * u * u - curl * u ** 5 / 0.1
                w = wave * sin(u * 9.5 + phase) * smooth(0.1, 0.5, u)
                p.x *= r
                p.z *= r
                p.y -= max_(0, level - y)
                p.x += w * (cos(turn * RAD) + 0.6 * sin(turn * RAD))
                p.z += w * (0.6 * cos(turn * RAD) - sin(turn * RAD))
                return p
            path = [fn(undefined, i) for i in range(8)]
            lock(h.loose, path, Obj(width=width * (0.9 + 0.2 * hash(id, h.seed, 2)), thick=thick * h.body,
                steps=12 if wave else 9, sides=6, taper=[0.55, blunt], belly=0.70, bundle=ring * 40 + i, out=lambda p,
                *_: V(p.x, max_(0, p.y) * 0.5, p.z), tint=lambda u, s, *_, id=id: h.lengthTint(id, Obj(along=lerp(0.40,
                1, u), relief=0.62 + 0.34 * s))))

def whorl(o):
    return strands(merge(Obj(pole=unit(170, 0.86), twist=0.10), o))

def combedBack(o):
    return strands(merge(Obj(pole=V(0, 0.42, 0.95), length=0.75), o))

def partAt(x):
    """Distance from a parting at `x`: 0 on the line, growing to both sides."""
    return lambda q, *_: q.x - x - 0.10 * (0.6 - q.z)

def longTop(h, side, volume, wave=0, line="woman"):
    """Parted top of long hair; `side` 0 parts it in the middle."""
    p = partAt(0.30 * side)
    thick = layout(Obj(top=0.021 * volume, front=0.018 * volume, side=0.022 * volume, back=0.022 * volume, low=0.8))
    def groove(q):
        return lerp(1, 0.42, smooth(0.13, 0.0, abs_(p(q) if side else q.x)) * smooth(-0.55, -0.1, q.z) * smooth(0.40,
            0.60, q.y))
    comb = strands(Obj(pole=V(0.95 * side, 0.62, 0.40), locks=30, length=1.1, wave=wave * 1.4,
        seed=h.seed)) if side else strands(Obj(pole=V(0, 0.95, 0.20), locks=30, length=1.0, wave=wave, seed=h.seed))
    # The hair grows out from the parting to both sides, so that is where its roots are
    def flow(q, *_):
        return merge(comb(q), along=min_(0.42, 1.3 * hypot(p(q) if side else q.x, max_(0, -0.3 - q.z))))
    scalp(h.head, merge(h.base(line), crown=unit(170, 0.93), thick=lambda q, *_: thick(q) * groove(q), relief=0.0040,
        flow=flow, cols=70, rows=21))

def fromTop(t, middle, height):
    """Height of a cloth over the skull: the same on all sides at the crown, so that no peak forms there."""
    return lerp(middle, height, smooth(0, 0.5, t))

def showing(h):
    """Front hair that shows under a scarf."""
    flow = strands(Obj(pole=V(0, 0.9, 0.45), locks=28, length=0.9, seed=h.seed))
    scalp(h.under, merge(h.base("woman"), tint=h.lengthTint, thick=layout(Obj(top=0.006, front=0.0075, side=0.0055,
        back=0.005)), relief=0.0022, flow=flow, cols=52, rows=11))

# ── Cuts and scarves ────────────────────────────────────────────────────────
def crop(h=undefined, opts=undefined, *_):
    length = opts.length
    if length is undefined:
        length = 1
    thick = layout(Obj(top=0.012 * length, front=0.013 * length, side=0.0065 * length, back=0.008 * length))
    scalp(h.head, merge(h.base("man"), thick=thick, relief=0.0022, soft=0.014, flow=whorl(Obj(locks=26, length=0.34,
        seed=h.seed)), jag=0.03))

def fade(h=undefined, opts=undefined, *_):
    length, skinSides = fields(opts, length=1, skinSides=False)
    comb = whorl(Obj(locks=18, length=0.42, twist=0.16, seed=h.seed))
    def calm(q=undefined, *_):
        f = comb(q)
        k = smooth(0.66, 0.46, q.y)
        return merge(f, relief=lerp(f.relief, 0.55, k), id=7 if k > 0.5 else f.id)
    sides = Obj(side=0.0030, back=0.0042, low=0.35) if skinSides else Obj(side=0.0068, back=0.0071, low=1)
    scalp(h.head, merge(h.base("man"), thick=layout(merge(Obj(top=0.021 * length, front=0.026 * length), sides)),
        relief=0.0038, soft=0.010 if skinSides else 0.044, sheer=0.55 if skinSides else 1,
        flow=comb if skinSides else calm, rows=19))
    front = [[[p * 0.9 + 6, 0.118], [p, 0.090], Obj(lift=0.018, drop=0.020 + 0.004 * hash(i, h.seed),
        kick=0.010)] for i, p in enumerate([-34, -17, 1, 18, 34])]
    sweep(h, front, Obj(width=0.027, thick=0.013))

def sidePart(h=undefined, opts=undefined, *_):
    side, length, volume = fields(opts, side=1, length=1, volume=1)
    p = partAt(0.42 * side)
    over = strands(Obj(pole=V(0.96 * side, 0.55, 0.35), length=0.8, locks=30, seed=h.seed))
    under = strands(Obj(pole=V(0.60 * side, 0.95, 0.25), length=0.7, locks=30, seed=h.seed + 5))
    thick = layout(Obj(top=0.019 * volume, front=0.026 * volume, side=0.010 * length, back=0.012 * length))
    def groove(q):
        return lerp(1, 0.10, smooth(0.075, 0.0, abs_(p(q))) * smooth(-0.35, 0.1, q.z) * smooth(0.45, 0.62, q.y))
    def flow(q, *_):
        if p(q) * side < 0:
            return over(q)
        f = under(q)
        return merge(f, id=900 + f.id)
    scalp(h.head, merge(h.base("man", 0.02 * side), crown=unit(150 * side, 0.93), cols=72, rows=21, relief=0.0034,
        flow=flow, thick=lambda q, *_: thick(q) * groove(q) * (1.12 if p(q) * side < 0 else 0.92)))

def brushedBack(h=undefined, opts=undefined, *_):
    length, volume, receding = fields(opts, length=1, volume=1, receding=False)
    thick = layout(Obj(top=0.021 * volume, front=(0.024 if receding else 0.032) * volume, side=0.010,
        back=0.015 * length, low=lerp(0.55, 1, clamp(length - 1, 0, 1))))
    scalp(h.head, merge(h.base("receding" if receding else "man"), thick=thick, relief=0.0046,
        flow=combedBack(Obj(locks=26, wave=0.004, seed=h.seed)), cols=70, rows=20))
    if length <= 1.2:
        return
    for i in range(9):
        phi = 180 + (i - 4) * 17
        id = 330 + i
        def fn(u):
            q = onSkull(unit(phi, lerp(0.10, -0.40, min_(1, u * 1.2))), 0.011)
            q.y -= 0.014 * u * (length - 1)
            q.z -= 0.016 * u * u
            return q
        path = [fn(v) for v in [0, 0.35, 0.7, 1]]
        lock(h.head, path, Obj(width=0.038, thick=0.014 * h.body, steps=6, taper=[0.5, 0.55], belly=0.7, tint=lambda u,
            s, *_, id=id: h.tint(id, Obj(along=0.5 + 0.5 * u, relief=0.62 + 0.38 * s))))

def curly(h=undefined, opts=undefined, *_):
    volume, line, short = fields(opts, volume=1, line="man", short=True)
    thick = layout(Obj(top=0.027 * volume, front=0.028 * volume, side=0.013 if short else 0.026 * volume,
        back=0.015 if short else 0.027 * volume, low=0.75))
    scalp(h.head, merge(h.base(line), thick=thick, relief=0.0085 * lerp(0.85, 1, volume), soft=0.011,
        flow=curls(Obj(size=0.27, seed=h.seed)), cols=84, rows=24))

def wavy(h=undefined, opts=undefined, *_):
    volume, side = fields(opts, volume=1, side=1)
    thick = layout(Obj(top=0.024 * volume, front=0.024 * volume, side=0.016 * volume, back=0.020 * volume, low=0.9))
    scalp(h.head, merge(h.base("man"), thick=thick, relief=0.0060, flow=strands(Obj(pole=V(0.45 * side, 0.72, 0.62),
        locks=19, length=0.55, wave=0.016, seed=h.seed)), cols=76, rows=22))
    sweep(h, [[[30 * side, 0.106], [-42 * side, 0.078], Obj(rise=0.013, drop=0.010, end=0.4)], [[18 * side, 0.119],
        [-64 * side, 0.062], Obj(rise=0.013, drop=0.010, end=0.4)], [[36 * side, 0.106], [78 * side, 0.046],
        Obj(rise=0.015, drop=0.012, end=0.4)], [[150, 0.02], [140, -0.074]], [[176, 0.02], [172, -0.082]], [[-156,
        0.02], [-146, -0.076]], [[-124, 0.03], [-122, -0.052]], [[124, 0.03], [122, -0.052]]], Obj(width=0.034,
        thick=0.017, lift=0.014, drop=0.014, wiggle=0.10))

def sweptBack1840s(h=undefined, opts=undefined, *_):
    side, volume = fields(opts, side=1, volume=1)
    p = partAt(0.32 * side)
    def groove(q):
        return lerp(1, 0.45, smooth(0.11, 0.0, abs_(p(q))) * smooth(-0.40, 0.15, q.z) * smooth(0.45, 0.65, q.y))
    baseThick = layout(Obj(top=0.0165 * volume, front=0.0160 * volume, side=0.0245 * volume, back=0.0225 * volume,
        low=0.96))
    scalp(h.head, merge(h.base("highDomed", -0.04 * side), thick=lambda q, *_: baseThick(q) * groove(q), relief=0.0052,
        flow=strands(Obj(pole=V(0.55 * side, 0.80, 0.35), locks=24, length=0.62, wave=0.013, seed=h.seed)), cols=80,
        rows=22))
    # Cohesive, overlapping wavy side locks seated closely onto the scalp (zero front-view air gaps,
    # ~10% trimmer overall width than loose puffed locks, blunt rounded ends to avoid hooks).
    sweep(h, [
# Forehead sweep from the off-center parting (+28 deg) across the upper brow to the temples
[[26 * side, 0.119], [-36 * side, 0.095], Obj(rise=0.011, lift=0.013, drop=0.009, width=0.038, thick=0.016,
    end=0.40)], [[20 * side, 0.126], [-62 * side, 0.074], Obj(rise=0.013, lift=0.014, drop=0.012, width=0.040,
    thick=0.017, end=0.44)], [[34 * side, 0.116], [70 * side, 0.056], Obj(rise=0.010, lift=0.012, drop=0.011,
    width=0.038, thick=0.016, end=0.44)], 
# Larger swept side (-X / viewer's left): tight inner foundation + soft wavy outer contour
[[-64 * side, 0.072], [-79 * side, -0.022], Obj(rise=0.013, lift=0.013, drop=0.015, end=0.72, width=0.044,
    thick=0.020)], [[-76 * side, 0.056], [-89 * side, -0.058], Obj(rise=0.016, lift=0.016, drop=0.018, end=0.74,
    width=0.046, thick=0.022)], [[-92 * side, 0.038], [-102 * side, -0.074], Obj(rise=0.017, lift=0.017, drop=0.019,
    end=0.74, width=0.048, thick=0.022)], [[-108 * side, 0.030], [-118 * side, -0.084], Obj(rise=0.015, lift=0.016,
    drop=0.017, end=0.72, width=0.048, thick=0.021)], 
# Parted side (+X / viewer's right): matching gap-free wavy volume covering ear to mouth level
[[68 * side, 0.066], [81 * side, -0.024], Obj(rise=0.012, lift=0.012, drop=0.014, end=0.72, width=0.044,
    thick=0.020)], [[80 * side, 0.052], [92 * side, -0.060], Obj(rise=0.015, lift=0.015, drop=0.017, end=0.74,
    width=0.046, thick=0.021)], [[96 * side, 0.038], [105 * side, -0.076], Obj(rise=0.016, lift=0.016, drop=0.018,
    end=0.74, width=0.048, thick=0.021)], [[112 * side, 0.030], [120 * side, -0.084], Obj(rise=0.014, lift=0.015,
    drop=0.016, end=0.72, width=0.048, thick=0.020)], 
# Nape and back waves curving neatly toward the standing collar
[[130, 0.028], [130, -0.088], Obj(rise=0.012, lift=0.014, drop=0.015, end=0.70, width=0.046, thick=0.020)], [[154,
    0.022], [146, -0.092], Obj(rise=0.012, lift=0.014, drop=0.015, end=0.70, width=0.046, thick=0.020)], [[178, 0.020],
    [174, -0.095], Obj(rise=0.012, lift=0.014, drop=0.015, end=0.70, width=0.046, thick=0.020)], [[-154, 0.022], [-146,
    -0.092], Obj(rise=0.012, lift=0.014, drop=0.015, end=0.70, width=0.046, thick=0.020)], [[-130, 0.028], [-130,
    -0.088], Obj(rise=0.012, lift=0.014, drop=0.015, end=0.70, width=0.046, thick=0.020)]],
    Obj(width=0.042, thick=0.019, lift=0.014, drop=0.015, wiggle=0.12))

def receding(h=undefined, opts=undefined, *_):
    length = opts.length
    if length is undefined:
        length = 1
    thick = layout(Obj(top=0.011 * length, front=0.015 * length, side=0.0085 * length, back=0.0100 * length, low=0.6))
    scalp(h.head, merge(h.base("receding"), thick=thick, relief=0.0030, soft=0.013, flow=combedBack(Obj(locks=28,
        seed=h.seed)), cols=76, rows=20))

def crown(h=undefined, opts=undefined, *_):
    length, height = fields(opts, length=1, height=0.066)
    top = curve([[60, 0.020], [78, 0.052], [105, height], [180, height + 0.012]])
    line = lineOf([[0, 0.030], [50, 0.030], [66, 0.030], [80, 0.004], [92, -0.012], [112, -0.016], [130, -0.034], [180,
        -0.068]])
    scalp(h.head, merge(h.base("man"), crown=V(0, 1, 0), line=h.behindGlasses(line), inner=lambda phi,
        *_: div(top(abs_(phi)), HEAD[1]) - (0.6 * smooth(64, 54, abs_(phi)) if abs_(phi) < 64 else 0), thick=lambda q,
        *_: (0.013 + 0.004 * smooth(110, 170, abs_(angleOf(q)))) * length * smooth(62, 82, abs_(angleOf(q))) - 0.0012,
        sheer=1, topJag=0.02, relief=0.0020, soft=0.034, softTop=0.042, sink=0.005, flow=strands(Obj(pole=V(0, 0.75,
        0.66), locks=30, length=0.45, seed=h.seed)), cols=84, rows=12))

def thin(h, opts, *_):
    side = opts.side
    if side is undefined:
        side = 1
    thick = layout(Obj(top=0.0044, front=0.0040, side=0.0100, back=0.0110, low=0.6))
    scalp(h.head, merge(h.base("thin"), thick=thick, relief=0.0020, soft=0.016, sheer=0.55,
        flow=strands(Obj(pole=V(0.95 * side, 0.6, 0.2), locks=34, length=0.9, seed=h.seed)), cols=72, rows=19))
    over = [[[84 * side, 0.098], [-66 * side, 0.108]], [[108 * side, 0.096], [-94 * side, 0.106]]]
    sweep(h, over, Obj(width=0.034, thick=0.006, lift=-0.001, rise=0.0055, drop=0.002, start=0.10))

def fringe(h=undefined, opts=undefined, *_):
    side, length = fields(opts, side=1, length=1)
    thick = layout(Obj(top=0.021, front=0.020, side=0.017 * length, back=0.018, low=0.85))
    scalp(h.head, merge(h.base("boy"), thick=thick, relief=0.0038, soft=0.008, flow=whorl(Obj(locks=22, length=0.5,
        twist=0.05 * side, seed=h.seed)), rows=19))
    def fn(p, i):
        y = 0.050 + 0.007 * (hash(i, h.seed, 9) - 0.5) + 0.000009 * (p + 12 * side) ** 2
        return [[p * 0.66 + 12 * side, 0.116], [p - 8 * side, y], Obj(width=0.036 + 0.012 * hash(i, h.seed, 10))]
    locks = map_with([-60, -46, -33, -19, -5, 9, 23, 37, 50], fn)
    sweep(h, locks, Obj(thick=0.011, lift=0.015, rise=0.008, drop=0.008, end=0.5))

def tousled(h=undefined, opts=undefined, *_):
    volume, sides, line = fields(opts, volume=1, sides=undefined, line="boy")
    if sides is undefined:
        sides = 0.015 * volume
    thick = layout(Obj(top=0.021 * volume, side=sides, back=sides - 0.003, low=0.8))
    scalp(h.head, merge(h.base(line), thick=thick, relief=0.0055, soft=0.009, flow=whorl(Obj(locks=15, length=0.34,
        twist=0.3, wave=0.02, seed=h.seed)), rows=19))
    def fn(_, i):
        a = i * 137.5 + 40 * (hash(i, h.seed, 31) - 0.5)
        y = 0.131 - 0.0038 * i
        return [[a, y], [a + 46 * (hash(i, h.seed, 32) - 0.4), max_(0.066, y - 0.026)], Obj(drop=0.019 + 0.006 * hash(i,
            h.seed, 33))]
    tufts = [fn(undefined, i) for i in range(16)]
    sweep(h, tufts, Obj(width=0.040, thick=0.018, lift=0.010, rise=0.009, end=0.34))
    front = [[[p * 0.6, 0.108], [p + 16 * (hash(i, h.seed, 34) - 0.5), 0.062 + 0.010 * hash(i, h.seed, 35)],
        Obj(drop=0.009)] for i, p in enumerate([-40, -20, 2, 22, 40])]
    sweep(h, front, Obj(width=0.034, thick=0.014, lift=0.014, first=330, end=0.35))

def bob(h=undefined, opts=undefined, *_):
    side, length, fringe, volume = fields(opts, side=1, length=1, fringe=False, volume=1)
    longTop(h, side, volume)
    curtain(h, Obj({"from": 66, "end": lambda p=undefined, *_: lerp(-0.104, -0.092, smooth(120, 180, abs_(p))) * length,
        "puff": 0.027 * volume, "curl": 0.014, "blunt": 0.8}))
    if fringe:
        sweep(h, [[[p * 0.6, 0.118], [p, 0.044]] for p in [-52, -36, -20, -4, 12, 28, 44]], Obj(width=0.040,
            thick=0.011, lift=0.017, rise=0.008, drop=0.009, end=0.62))

def shoulder(h=undefined, opts=undefined, *_):
    side = opts.side
    if side is undefined:
        side = -1
    length = opts.length
    if length is undefined:
        length = 1
    wave = opts.wave
    if wave is undefined:
        wave = 0.006
    volume = opts.volume
    if volume is undefined:
        volume = 1
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 68
    blunt = opts.blunt
    if blunt is undefined:
        blunt = 0.42
    longTop(h, side, volume, wave)
    curtain(h, Obj({"from": from_, "end": lambda p=undefined, *_: lerp(-0.122, -0.158, smooth(100, 165,
        abs_(p))) * length, "puff": 0.028 * volume, "flare": 0.08, "curl": 0.004, "wave": wave, "blunt": blunt,
        "thick": 0.026}))

def ponytail(h=undefined, opts=undefined, *_):
    length, height = fields(opts, length=1, height=0.050)
    thick = layout(Obj(top=0.011, front=0.010, side=0.0072, back=0.0085))
    scalp(h.head, merge(h.base("woman"), thick=thick, relief=0.0026, drawnBack=True, flow=strands(Obj(pole=V(0,
        div(-height, HEAD[1]), 0.93), locks=36, length=3, seed=h.seed)), cols=68))
    knot = onSkull(unit(180, div(height, HEAD[1])), 0.012)
    coil(h.head, Obj(at=knot.clone(), size=[0.017, 0.017, 0.013], axis=V(0, 0.35, -1), turns=0, locks=5,
        tint=lambda *_: h.band, cols=14, rows=6))
    for i in range(7):
        a = TAU * i / 6
        r = 0.013 if i < 6 else 0
        id = 360 + i
        l = 0.17 * length * (0.86 + 0.18 * hash(id, h.seed))
        path = [V(knot.x + r * s * cos(a), knot.y + y + r * s * sin(a) * 0.4, knot.z + z + r * s * sin(a) * 0.7) for s,
            y, z in [[0, 0, 0], [0.4, 0.010, -0.026], [0.9, -0.022, -0.046], [1.3, -0.45 * l, -0.050], [1.1, -0.78 * l,
            -0.042], [0.5, -l, -0.034]]]
        lock(h.loose, path, Obj(width=0.034, thick=0.026 * h.body, out=lambda *_, a=a: V(cos(a), 0.2, sin(a) or -0.3),
            taper=[0.5, 0.22], belly=0.55, tint=lambda u, s, *_, id=id: h.lengthTint(id, Obj(along=lerp(0.45, 1, u),
            relief=0.62 + 0.38 * s))))

def plait(h=undefined, opts=undefined, *_):
    length = opts.length
    if length is undefined:
        length = 1
    longTop(h, 0, 0.72)
    root = onSkull(unit(180, -0.34), 0.012)
    L = 0.23 * length
    def at(u=undefined, *_):
        return V(0, root.y - L * u, root.z - 0.014 * sin(PI * min_(1, u * 1.3)) - 0.012 * u)
    def back(*_):
        return V(0, 0, -1)
    for s in range(3):
        def fn(_, k):
            u = k / 39
            a = TAU * (2.6 * length * u + div(s, 3))
            r = 0.0135 * lerp(1, 0.55, u)
            return at(u * 0.86).add(V(r * 1.25 * sin(a), 0, -0.62 * r * sin(2 * a)))
        path = [fn(undefined, i) for i in range(40)]
        lock(h.loose, path, Obj(width=0.023, thick=0.017 * h.body, steps=34, sides=6, out=back, taper=[0.9, 0.62],
            belly=0.2, tint=lambda u, r, *_, s=s: h.lengthTint(370 + s + 3 * floor(u * 8), Obj(along=lerp(0.35, 0.9, u),
            relief=0.60 + 0.4 * r))))
    coil(h.loose, Obj(at=at(0.87), size=[0.0085, 0.0085, 0.008], axis=V(0, 1, 0), turns=0, locks=4,
        tint=lambda *_: h.band, cols=10, rows=5))
    lock(h.loose, [at(0.88), at(0.95), at(1.04)], Obj(width=0.020, thick=0.014, steps=4, out=back, taper=[0.6, 0.25],
        tint=lambda u, r, *_: h.lengthTint(395, Obj(along=1, relief=0.6 + 0.4 * r))))

def looseBun(h=undefined, opts=undefined, *_):
    height, size = fields(opts, height=0.092, size=1)
    flow = strands(Obj(pole=V(0, div(-height, HEAD[1]), 0.74), locks=26, length=0.9, wave=0.006, seed=h.seed))
    scalp(h.head, merge(h.base("woman"), thick=layout(Obj(top=0.017, front=0.018, side=0.012, back=0.012)),
        relief=0.0040, drawnBack=True, flow=flow, cols=68))
    at = onSkull(unit(180, div(height, HEAD[1])), 0.026 * size)
    coil(h.head, Obj(at=at, size=[0.046 * size, 0.043 * size, 0.034 * size], axis=V(0.15, 0.75, -0.75), turns=1.2,
        locks=6, relief=0.30, tint=h.tint, seed=h.seed, cols=26, rows=13))

def pinned(h=undefined, opts=undefined, *_):
    size, height = fields(opts, size=1, height=-0.027)
    longTop(h, 0, 0.78)
    back = unit(180, div(height, HEAD[1]))
    axis = onSkull(back).multiply(V(0, 1, 1))
    coil(h.head, Obj(at=onSkull(back, 0.021 * size), size=[0.044 * size, 0.034 * size, 0.024 * size], axis=axis,
        turns=1.5, locks=5, relief=0.36, tint=h.tint, seed=h.seed, cols=30, rows=12))

def permed(h=undefined, opts=undefined, *_):
    volume = opts.volume
    if volume is undefined:
        volume = 1
    thick = layout(Obj(top=0.030 * volume, front=0.026 * volume, side=0.027 * volume, back=0.027 * volume, low=0.72))
    scalp(h.head, merge(h.base("woman"), thick=thick, relief=0.0070, soft=0.013, flow=curls(Obj(size=0.31,
        seed=h.seed)), cols=84, rows=24))

def scarfChin(h=undefined, opts=undefined, *_):
    show = opts.show
    if show is undefined:
        show = 0.35
    if show > 0:
        showing(h)
    face = curve([[0, 0.094 + 0.012 * show], [26, 0.090 + 0.010 * show], [50, 0.060], [66, 0.010], [76, -0.050], [82,
        -0.090]])
    reach = 1.78
    split = 0.58
    # From the crown to the edge round the face in front, from the crown to the hem at the back
    def fn(u, v):
        phi = lerp(-180, 180, u)
        a = abs_(phi)
        # Whole numbers of folds round the head, so that the cloth meets itself at the back
        fold = 0.0026 * sin(12 * phi * RAD + 5 * v) * smooth(0.15, 0.7, v) + 0.0022 * sin(27 * phi * RAD + 2) * v
        base = 0.0165 + 0.006 * smooth(110, 175, a) * smooth(1, 0.3, v)
        if a < 82:
            t = lerp(0.0004, acos(clamp(div(face(a), HEAD[1]), -1, 1)), v)
            q = fromCrown(t, phi)
            return Obj(p=onSkull(q, fromTop(t, 0.0190, base + fold) + 0.004 * smooth(0.90, 1, v)), uv=onSquare(t, phi),
                out=normalAt(q))
        if v <= split:
            t = lerp(0.0004, reach, v / split)
            q = fromCrown(t, phi)
            return Obj(p=onSkull(q, fromTop(t, 0.0190, base + fold)), uv=onSquare(t, phi), out=normalAt(q))
        w = div(v - split, 1 - split)
        p = onSkull(fromCrown(reach, phi), base + fold)
        out = V(sin(phi * RAD), 0, cos(phi * RAD))
        p.y = lerp(p.y, lerp(-0.100, -0.142, smooth(96, 176, a)), w)
        p.addScaledVector(out, lerp(-0.004, 0.034, smooth(100, 165, a)) * sin(w * PI * 0.5) + 0.006 * sin(9 * phi * RAD)
            * w)
        return Obj(p=p, uv=onSquare(reach + w * 0.55, phi), out=out)
    cloth(h.head, 46, 14, fn, Obj(tint=h.print))
    knot = V(0, -0.096, 0.090)
    def near(x, y=undefined, z=undefined):
        return knot.clone().add(V(x, y, z))
    for s in [-1, 1]:
        strap = [onSkull(unit(74 * s, 0.10), 0.013), onSkull(unit(77 * s, -0.35), 0.014), onSkull(unit(69 * s, -0.55),
            0.012), onSkull(unit(37 * s, -0.68), 0.007), near(0.006 * s, 0.002, 0)]
        lock(h.head, strap, Obj(width=0.030, thick=0.011, steps=9, taper=[0.5, 0.45], belly=0.5, out=lambda p,
            *_: V(p.x, p.y * 0.4, p.z * 0.5), tint=lambda *_: h.print(0, 0.5)))
        lock(h.head, [near(0, 0, 0), near(0.017 * s, 0.006, 0.008), near(0.034 * s, 0.002, 0.010)], Obj(width=0.024,
            thick=0.007, steps=5, taper=[0.4, 0.8], out=lambda *_: V(0, 0.3, 1), tint=lambda u, *_: h.print(0,
            1 if u > 0.7 else 0.5)))
    coil(h.head, Obj(at=knot, size=[0.013, 0.012, 0.011], axis=V(0, 0.3, 1), turns=0.4, locks=4,
        tint=lambda *_: h.print(0, 0.5), cols=12, rows=6))

def scarfNape(h=undefined, *_):
    showing(h)
    edge = curve([[0, 0.100], [34, 0.096], [70, 0.066], [104, 0.018], [140, -0.036], [180, -0.052]])
    def fn(u, v):
        phi = lerp(-180, 180, u)
        t = lerp(0.0004, acos(div(edge(abs_(phi)), HEAD[1])), v)
        q = fromCrown(t, phi)
        height = 0.017 + 0.006 * smooth(110, 180, abs_(phi)) + 0.0024 * sin(7 * phi * RAD + 6 * v) * smooth(0.2, 0.8,
            v) - 0.004 * smooth(0.88, 1, v)
        return Obj(p=onSkull(q, fromTop(t, 0.0195, height)), uv=onSquare(t, phi), out=normalAt(q))
    cloth(h.head, 48, 11, fn, Obj(tint=h.print, thick=0.005))
    knot = onSkull(unit(180, -0.40), 0.022)
    def near(x, y=undefined, z=undefined):
        return knot.clone().add(V(x, y, z))
    coil(h.head, Obj(at=knot, size=[0.019, 0.015, 0.013], axis=V(0, 0, -1), turns=0.5, locks=4,
        tint=lambda *_: h.print(0, 0.5), cols=14, rows=7))
    for s in [-1, 1]:
        lock(h.loose, [near(0, 0, 0), near(0.020 * s, -0.012, -0.012), near(0.026 * s, -0.052, -0.016), near(0.022 * s,
            -0.082, -0.014)], Obj(width=0.034, thick=0.007, steps=7, taper=[0.4, 0.75], out=lambda *_, s=s: V(0.2 * s,
            0.1, -1), tint=lambda u, *_: h.print(0, 1 if u > 0.8 else 0.5)))

def scarfShawl(h=undefined, *_):
    face = curve([[0, 0.092], [26, 0.088], [48, 0.060], [62, 0.016], [70, -0.036], [72, -0.080], [180, -0.104]])
    def fn(u, v):
        phi = lerp(-180, 180, u)
        a = abs_(phi)
        t = lerp(0.0004, acos(clamp(div(face(a), HEAD[1]), -1, 1)), v)
        q = fromCrown(t, phi)
        run = 13 * q.y - 6 * q.z * smooth(0, 60, a)
        fold = 0.0046 * sin(1.5 * run + 1.4 * abs_(q.x) + 0.8 * sin(2 * run)) * smooth(0.10, 0.5, v) * smooth(10, 50, a)
        height = 0.013 + 0.009 * smooth(100, 170, a) * smooth(1, 0.4, v) + fold + 0.0045 * smooth(0.90, 1,
            v) * smooth(90, 60, a)
        return Obj(p=onSkull(q, fromTop(t, 0.0170, height)), uv=onSquare(t, phi), out=normalAt(q))
    cloth(h.head, 50, 13, fn, Obj(tint=h.print, thick=0.005))
    # Two turns round the neck, carried by the neck itself
    for y, r, w, tilt, id in [[0.052, 0.074, 0.052, 0.20, 1], [0.020, 0.083, 0.050, 0.05, 2]]:
        def fn_2(i, j):
            a = TAU * i / 26
            s = TAU * j / 9 - PI / 2
            R = r * (1 + 0.05 * sin(3 * a + id)) + 0.013 * cos(s)
            p = V(R * sin(a), y - tilt * r * cos(a) * 0.8 + 0.5 * w * sin(s) + 0.003 * sin(2 * a + 5 * s),
                0.004 + R * 1.02 * cos(a))
            return Obj(p=p, c=h.print(0, 0.5), uv=[3 * i / 26 * 0.4 + 0.1, 0.3 + 0.3 * j / 9])
        tube(h.neck, 26, 9, fn_2, Obj(flip=True, round=True))
    def fn_3(u, v):
        x = lerp(-0.036, 0.036, u) * lerp(0.7, 1.15, v) + 0.034
        y = lerp(0.330, 0.130, v)
        return Obj(p=V(x, y, h.chestFront(x, y) + 0.010 + 0.0035 * sin(u * 11 + 2 * v)), out=V(0, 0.1, 1).normalize())
    cloth(h.chest, 7, 10, fn_3, Obj(tint=lambda u, v, *_: h.print(0, 1 if v > 0.86 else 0.45), thick=0.006))

def underCap(h=undefined, opts=undefined, *_):
    length, curl = fields(opts, length=1, curl=False)
    edge = h.base("man").line
    temple = curve([[62, 0.115], [88, 0.018]])
    depth = layout(Obj(top=0.006, side=0.0105, back=0.0145, low=0.7))
    scalp(h.head, merge(h.base("man"), crown=V(0, 1, 0), line=lambda phi, *_: max_(edge(phi), div(temple(abs_(phi)),
        HEAD[1])) if abs_(phi) < 90 else edge(phi), inner=lambda *_: 0.86, thick=lambda q,
        *_: depth(q) * length * smooth(60, 76, abs_(angleOf(q))) - 0.0012 * smooth(66, 60, abs_(angleOf(q))),
        relief=0.0060 if curl else 0.0034, soft=0.012, flow=curls(Obj(size=0.24, seed=h.seed)) if curl
        else strands(Obj(pole=V(0, 0.8, 0.6), locks=30, length=0.4, seed=h.seed)), cols=80, rows=14))
HAIR_STYLES = freeze_data(Obj(
# Even short cut, close to the head.
crop=crop, 
# Short sides under a full top, combed forward and up. The clipped sides are one calm dark tone with a soft edge, which
# holds at a distance; `skinSides` cuts them down to the skin instead, for close views.
fade=fade, 
# Side parting: the larger side lies across the head, the smaller one falls straight down.
sidePart=sidePart, 
# Brushed straight back with some height above the forehead; `length` above 1.2 lets it reach the collar.
brushedBack=brushedBack, 
# Close curls all over; `volume` above 1 stands well off the head, `short: false` keeps the sides full.
curly=curly, 
# Collar-length waves, loosely pushed back from the forehead.
wavy=wavy, 
# 1840s swept-back hair: broad exposed domed forehead (~36% brow height),
# off-center parting on the wearer's left / viewer's right (+X when side = 1), sleek dark waves sweeping
# back behind the temples and framing the sides over the ears to mouth/collar level with zero gaps.
sweptBack1840s=sweptBack1840s, 
# High corners at the temples, fuller sides.
receding=receding, 
# Bare crown with hair round the sides and back; `height` is how far up it reaches.
crown=crown, 
# Thin old hair combed over, skin nearly showing on top.
thin=thin, 
# Straight fringe falling over the forehead to one side.
fringe=fringe, 
# Thick uncombed hair, tufts going their own way; `sides` is the depth at the sides.
tousled=tousled, 
# Chin-length bob with a parting, or with a `fringe`.
bob=bob, 
# Loose hair to the shoulders, straight or in waves; `from` is where it begins, in degrees from the face.
shoulder=shoulder, 
# Combed back tightly into a tail that hangs clear of the neck.
ponytail=ponytail, 
# Centre parting and one thick plait down the back.
plait=plait, 
# Hair gathered high at the back in a loose knot. No single strands beside the face: at a distance they read as scratches.
looseBun=looseBun, 
# Centre parting, hair laid over the ears and pinned in a flat knot; `height` 0.09 brings it up to the crown.
pinned=pinned, 
# Short set curls, full at the sides.
permed=permed, 
# Scarf folded to a triangle, knotted under the chin, the point down the back; `show` is the hair left free in front.
scarfChin=scarfChin, 
# Scarf laid over the hair and knotted at the nape; ears, neck and the front hair stay free.
scarfNape=scarfNape, 
# Long shawl drawn round the face, wound about the neck, one end lying on the chest. Dress the figure first.
scarfShawl=scarfShawl, 
# Hair under a hat: sides and nape only, never outside it; `curl` makes it curly.
underCap=underCap))

# ── Face hair ───────────────────────────────────────────────────────────────
def beard(h, opts):
    """Hair on the lower face. `top(phi)` and `low(phi)` are heights, `thick(phi, w)` the depth from cheek (0) to jaw (1)."""
    top, low, thick, to, relief, cols, even = fields(opts, top=undefined, low=undefined, thick=undefined, to=98,
        relief=0.002, cols=34, even=False)
    flow = strands(Obj(pole=V(0, 0.9, 0.45), locks=34, length=0.22, seed=h.seed))
    def fn(u, v):
        phi = lerp(-to, to, u)
        q = unit(phi, clamp(div(lerp(top(phi), low(phi), v), HEAD[1]), -0.995, 1))
        s = flow(q)
        rim = min_(smooth(0, 0.14, u), smooth(1, 0.86, u), smooth(0, 0.16, v), smooth(1.0, 0.80, v))
        height = lerp(-0.0015, thick(phi, v) + relief * (s.relief - 0.5) * (smooth(0.95, 0.5, v) if even else 1), rim)
        return Obj(p=onSkull(q, height), out=normalAt(q), s=s)
    cloth(h.face, cols, 9, fn, Obj(thick=0.006, tint=lambda u, v, r=undefined, *_: h.beardTint(500 + r.s.id,
        Obj(along=0.5, relief=r.s.relief, temple=0.3))))

def cheek(y):
    return curve([[0, y], [18, y + 0.004], [40, y + 0.020], [70, 0.004], [98, 0.012]])

def jaw(d=0):
    return curve([[0, -0.121 - d], [40, -0.117 - d], [70, -0.098], [98, -0.044]])

def moustache(h, opts=undefined, *_):
    """Two wings from under the nose. Seen from above a level moustache curves up like a grin, so `droop` brings the ends well down."""
    length, droop, depth, width = fields(opts, length=0.040, droop=0.016, depth=0.013, width=0.020)
    for s in [-1, 1]:
        def fn(u):
            phi = div(s * u * length / 0.105, RAD) + s
            return onSkull(unit(phi, div(-0.0285 - droop * (0.35 * u + 0.65 * u * u), HEAD[1])),
                0.0025 + 0.0015 * sin(PI * u))
        path = [fn(v) for v in [0, 0.33, 0.67, 1]]
        lock(h.face, path, Obj(width=width, thick=depth, steps=6, sides=8, taper=[0.86, 0.14], belly=0.40, out=lambda p,
            *_: V(p.x, p.y * 0.4, p.z), tint=lambda u, r, *_: h.beardTint(520, Obj(along=u, relief=0.64 + 0.3 * r))))

def droopingMoustache(h=undefined, opts=undefined, *_):
    """1840s drooping moustache: dense, downward-drooping wings (~44% face width,
    width ~0.0185) resting smoothly on the clean ovoid head with a subtle natural 2.5 mm asymmetry.
    """
    length, droop, depth, width, asym = fields(opts, length=0.043, droop=0.023, depth=0.011, width=0.0185, asym=0.0025)
    for s in [-1, 1]:
        endDrop = droop + (asym if s > 0 else 0)
        def fn(u):
            phi = div(s * u * length / 0.102, RAD) + s * 0.5
            y = -0.036 - endDrop * (0.28 * u + 0.72 * u * u)
            return onSkull(unit(phi, div(y, HEAD[1])), 0.0020 + 0.0014 * sin(PI * u))
        path = [fn(v) for v in [0, 0.32, 0.66, 1]]
        lock(h.face, path, Obj(width=width, thick=depth, steps=7, sides=8, taper=[0.84, 0.24], belly=0.42, out=lambda p,
            *_: V(p.x, p.y * 0.4, p.z), tint=lambda u, r, *_: h.beardTint(524, Obj(along=0.45 * u,
            relief=0.62 + 0.32 * r))))

def stubble(h=undefined, *_):
    def beardTint(id, o, *_):
        return [lerp(v, h.skin[i], 0.60) for i, v in enumerate(h.beardTint(id, merge(o, relief=0.6)))]
    beard(merge(h, beardTint=beardTint), Obj(top=cheek(-0.026), low=jaw(-0.004), thick=lambda *_: 0.0022,
        relief=0.0004))

def shortBeard(h=undefined, opts=undefined, *_):
    top, low = fields(opts, top=-0.060, low=-0.020)
    def thick(p, w=undefined, *_):
        return lerp(0.004, 0.0072, smooth(0, 0.5, w)) * lerp(1, 0.5, smooth(0.65, 1, w)) * lerp(1, 0.7, smooth(55, 95,
            abs_(p)))
    beard(h, Obj(top=cheek(top), low=jaw(low), relief=0.0012, even=True, thick=thick))
    moustache(h, Obj(length=0.044, droop=0.026, depth=0.009, width=0.016))

def fullBeard(h=undefined, *_):
    beard(h, Obj(top=cheek(-0.060), low=jaw(0.0005), thick=lambda p, w=undefined, *_: lerp(0.006, 0.019, smooth(0.1,
        0.8, w)) * lerp(1, 0.6, smooth(45, 95, abs_(p))), relief=0.005))
    moustache(h, Obj(length=0.044, droop=0.026, depth=0.011, width=0.017))

def goatee(h=undefined, *_):
    beard(h, Obj(to=30, cols=14, top=curve([[0, -0.071], [30, -0.078]]), low=curve([[0, -0.121], [30, -0.112]]),
        thick=lambda p, w=undefined, *_: lerp(0.005, 0.012, w), relief=0.003))
    moustache(h, Obj(length=0.034, droop=0.022, depth=0.008, width=0.013))
FACE_HAIR = freeze_data(Obj(moustache=moustache, wideMoustache=lambda h=undefined, o=undefined, *_: moustache(h,
    merge(Obj(length=0.046, droop=0.023, depth=0.010, width=0.019), o)), droopingMoustache=droopingMoustache,
    stubble=stubble, shortBeard=shortBeard, fullBeard=fullBeard, goatee=goatee))

# One example of every cut in natural colours, as a starting point. `figure` holds what `createFigure()` needs with it.
HAIR_EXAMPLES = freeze_data(Obj(crop=Obj(model="crop", color="#3A2D25", seed=3), fade=Obj(model="fade", color="#2B211B",
    seed=5, face="stubble"), sidePart=Obj(model="sidePart", color="#5A4636", seed=7, grey=0.12),
    brushedBack=Obj(model="brushedBack", color="#332822", seed=4, face="shortBeard"), curly=Obj(model="curly",
    color="#2A1F1A", seed=6), wavy=Obj(model="wavy", color="#4A3728", seed=8),
    sweptBack1840s=Obj(model="sweptBack1840s", color="#261F1B", seed=5, face="droopingMoustache"),
    receding=Obj(model="receding", color="#4B3E35", grey=0.35, seed=2, face="moustache"), crown=Obj(model="crown",
    color="#8F887E", grey=0.5, seed=12, face="wideMoustache"), thin=Obj(model="thin", color="#CCC8C0", seed=14,
    figure=Obj(glasses=True)), fringe=Obj(model="fringe", color="#5B4636", seed=15), tousled=Obj(model="tousled",
    color="#3B2A20", seed=16), bob=Obj(model="bob", color="#43322A", seed=17), shoulder=Obj(model="shoulder",
    color="#3E2C22", wave=0.007, seed=19), ponytail=Obj(model="ponytail", color="#4C382D", tips="#7D6249", seed=20),
    plait=Obj(model="plait", color="#45342A", seed=21), looseBun=Obj(model="looseBun", color="#5F493B", roots="#B9B2A8",
    seed=22), pinned=Obj(model="pinned", color="#C9C5BD", seed=23, figure=Obj(glasses=True)), permed=Obj(model="permed",
    color="#B5AEA4", grey=0.4, seed=24), scarfChin=Obj(model="scarfChin", color="#A9A299", scarf=Obj(ground="#6B7F5E",
    print="#CDBB8E"), seed=25), scarfNape=Obj(model="scarfNape", color="#4B3428", scarf=Obj(ground="#9C4F48",
    print="#E4D3B4", motif="dot"), seed=26), scarfShawl=Obj(model="scarfShawl", scarf=Obj(ground="#4E767C",
    print="#6FA0A4", motif="plain"), seed=27), underCap=Obj(model="underCap", color="#CFCAC0", seed=28,
    face="fullBeard", figure=Obj(hat="flatcap", glasses=True))))
