# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/laying.js. Do not edit.
"""NEngine Ways of Laying Stone

Each way is a function of a point on the ground, in metres measured along the surface. It fills `at` with the stone
under the point: its number `i`, `j`, the distance `e` to its edge, its middle `x`, `z` and its full area `a`.
"""
import math
from ...js import Obj, default, div, fields, freeze_data, iround, merge, rem, take, u32, undefined
from ...core.math import hash2
from .raster import clamp01, noise, step

floor = math.floor
abs_ = abs
min_ = min
max_ = max
hypot = math.hypot
sin = math.sin
cos = math.cos
sqrt = math.sqrt
round = iround
PI = math.pi

at = Obj(i=0, j=0, e=0, x=0, z=0, a=0)

def corner(dx, dy=undefined, r=undefined):
    """Distance to the edge of a block with rounded corners."""
    return r - hypot(r - dx, r - dy) if dx < r and dy < r else min_(dx, dy)

def turned(angle, ox=undefined, oz=undefined, lay=undefined, *_):
    """Turns a way of laying by `angle` about (ox, oz)."""
    c = cos(angle)
    s = sin(angle)
    def fn(x=undefined, z=undefined, *_):
        a = x - ox
        b = z - oz
        lay(a * c + b * s, b * c - a * s)
        p, q = at.x, at.z
        at.x = p * c - q * s + ox
        at.z = p * s + q * c + oz
        return at
    return fn

def rows(opts=undefined, *_):
    """Rows of blocks along local x. `l`, `w`: length and width; `vary`: how much lengths differ, 0 to 0.6; `rowVary`: the same
    for the rows; `bond`: shift from row to row; `sway`: metres by which rows wander.
    """
    l, w, vary, rowVary, bond, sway, angle, ox, oz, r, seed = fields(opts, l=0.17, w=0.09, vary=0.3, rowVary=0.1,
        bond=0.5, sway=0, angle=0, ox=0, oz=0, corner=0.012, seed=1)
    def edge(j, *_):
        return (j + rowVary * (hash2(j, 1, seed) - 0.5)) * w
    def fn(p=undefined, q0=undefined, *_):
        q = q0 + (sway * 2 * (noise(p * 0.8, q0 * 0.6, seed + 3) - 0.5) if sway else 0)
        j = floor(div(q, w))
        if q < edge(j):
            j -= 1
        elif q >= edge(j + 1):
            j += 1
        shift = (j * bond + vary * hash2(j, 2, seed)) * l
        def cut(i, *_):
            return (i + vary * (hash2(i, j, seed + 5) - 0.5)) * l + shift
        i = floor(div(p - shift, l))
        if p < cut(i):
            i -= 1
        elif p >= cut(i + 1):
            i += 1
        x0, x1, y0, y1 = cut(i), cut(i + 1), edge(j), edge(j + 1)
        at.i = i
        at.j = j
        at.e = corner(min_(p - x0, x1 - p), min_(q - y0, y1 - q), r)
        at.x = (x0 + x1) / 2
        at.z = (y0 + y1) / 2 - (q - q0)
        at.a = (x1 - x0) * (y1 - y0)
    return turned(angle, ox, oz, fn)

def arcs(opts=undefined, *_):
    """Small setts in segments of a circle, lane beside lane; at the flanks of an arc there is less room, so the smaller setts lie there. `s`: size of a sett; `lane`: width of a lane; `rise`: height of the arc."""
    s, lane, rise, vary, angle, ox, oz, r, seed = fields(opts, s=0.1, lane=1.2, rise=0.24, vary=0.22, angle=0, ox=0,
        oz=0, corner=0.016, seed=1)
    n = round(div(lane * 1.12, s))
    def fn(p=undefined, q=undefined, *_):
        k = floor(div(p, lane))
        t = (div(p, lane) - k) * 2 - 1
        slope = div(-4 * rise * t, lane)
        g = sqrt(1 + slope * slope)
        y = q + rise * (1 - t * t)
        j = floor(div(y, s))
        across = p - div((y - (j + 0.5) * s) * slope, g * g)
        u = clamp01(div(across, lane) - k) * n + (0.5 if u32(j) & 1 else 0) + 0.1 * s * (hash2(j, k, seed) - 0.5)
        def lo(i):
            return i + vary * (hash2(i + k * 97, j, seed + 5) - 0.5)
        i = floor(u)
        if u < lo(i):
            i -= 1
        elif u >= lo(i + 1):
            i += 1
        unit = div(lane, n) * g
        a, b = lo(i), lo(i + 1)
        side = min_(p - k * lane, (k + 1) * lane - p) * 0.8 + 0.002
        at.i = i + k * 97
        at.j = j
        at.e = corner(min_((u - a) * unit, (b - u) * unit, side), min_(div(y - j * s, g), div((j + 1) * s - y, g)), r)
        tc = clamp01(div((a + b) / 2 - (0.5 if u32(j) & 1 else 0), n)) * 2 - 1
        at.x = (k + (tc + 1) / 2) * lane
        at.z = (j + 0.5) * s - rise * (1 - tc * tc)
        at.a = div((b - a) * unit * s, g)
    return turned(angle, ox, oz, fn)

def herringbone(opts=undefined, *_):
    """Blocks twice as long as wide, in herringbone."""
    w, angle, ox, oz, r = fields(opts, w=0.1, angle=undefined, ox=0, oz=0, corner=0.004)
    if angle is undefined:
        angle = PI / 4
    def fn(p=undefined, q=undefined, *_):
        i, j = floor(div(p, w)), floor(div(q, w))
        k = rem(rem(i - j, 4) + 4, 4)
        flat = k < 2
        x0, y0 = i - k if flat else i, j if flat else j - 1 if k == 2 else j
        L, W = take([2 * w, w] if flat else [w, 2 * w], 2)
        at.i = x0 + (0 if flat else 5000)
        at.j = y0
        at.e = corner(min_(p - x0 * w, x0 * w + L - p), min_(q - y0 * w, y0 * w + W - q), r)
        at.x = x0 * w + L / 2
        at.z = y0 * w + W / 2
        at.a = 2 * w * w
    return turned(angle, ox, oz, fn)

def zigzag(opts=undefined, *_):
    """Interlocking blocks with zigzag long sides."""
    l, w, amp, angle, ox, oz = fields(opts, l=0.225, w=0.1125, amp=0.021, angle=0, ox=0, oz=0)
    g = div(1, sqrt(1 + div(amp * 4, l) ** 2 * 2))
    def fn(p=undefined, q0=undefined, *_):
        u = rem(rem(div(p, l) * 2, 1) + 1, 1)
        q = q0 + amp * (step(0.12, 0.88, abs_(u - 0.5) * 2) - 0.5)
        j = floor(div(q, w))
        shift = 0.5 if u32(j) & 1 else 0
        x = div(p, l) + shift
        i = floor(x)
        at.i = i
        at.j = j
        at.e = min_(min_(x - i, i + 1 - x) * l, min_(q - j * w, (j + 1) * w - q) * g)
        at.x = (i + 0.5 - shift) * l
        at.z = (j + 0.5) * w
        at.a = l * w
    return turned(angle, ox, oz, fn)

def offcuts(opts=undefined, *_):
    """Broken slabs fitted together as they came. `s`: usual size."""
    s, angle, ox, oz, seed = fields(opts, s=0.22, angle=0, ox=0, oz=0, seed=1)
    def px(i, j=undefined):
        return (i + 0.15 + 0.7 * hash2(i, j, seed)) * s
    def py(i, j=undefined):
        return (j + 0.15 + 0.7 * hash2(i, j, seed + 1)) * s
    def fn(p=undefined, q=undefined, *_):
        ci, cj = floor(div(p, s)), floor(div(q, s))
        best = math.inf
        bi, bj = 0, 0
        i = ci - 1
        while i <= ci + 1:
            j = cj - 1
            while j <= cj + 1:
                d = (p - px(i, j)) ** 2 + (q - py(i, j)) ** 2
                if d < best:
                    best, bi, bj = d, i, j
                j += 1
            i += 1
        cx, cy = px(bi, bj), py(bi, bj)
        e = math.inf
        i = bi - 2
        while i <= bi + 2:
            j = bj - 2
            while j <= bj + 2:
                if i == bi and j == bj:
                    j += 1
                    continue
                a, b = px(i, j), py(i, j)
                e = min_(e, div((p - a) ** 2 + (q - b) ** 2 - best, 2 * hypot(a - cx, b - cy)))
                j += 1
            i += 1
        at.i = bi
        at.j = bj
        at.e = e
        at.x = cx
        at.z = cy
        at.a = s * s
    return turned(angle, ox, oz, fn)

def rings(opts=undefined, *_):
    """Setts in rings round a cover at (x, z). `r`: inner radius; `s`: depth of a ring."""
    x, z, r, s, seed = fields(opts, x=0, z=0, r=0.3, s=0.11, seed=1)
    def fn(px=undefined, pz=undefined, *_):
        dx, dz = px - x, pz - z
        d = hypot(dx, dz)
        j = max_(0, floor(div(d - r, s)))
        middle = r + (j + 0.5) * s
        n = round(div(2 * PI * middle, s * 0.98))
        t = (div(math.atan2(dz, dx), 2 * PI) + 1 + hash2(j, 1, seed)) * n
        i = floor(t)
        at.i = rem(rem(i, n) + n, n)
        at.j = j
        at.e = corner(div(min_(t - i, i + 1 - t) * 2 * PI * d, n), 1 if d < r else min_(d - r - j * s,
            r + (j + 1) * s - d), 0.014)
        a = (div(i + 0.5, n) - 1 - hash2(j, 1, seed)) * 2 * PI
        at.x = x + middle * cos(a)
        at.z = z + middle * sin(a)
        at.a = s * s
        return at
    return fn

# Ways of laying: `make(options)`, the first year each was used (1952 for interlocking blocks is documented, the rest is assumed), and the usual size of a stone as `[length, width]` in metres.
LAYINGS = freeze_data(Obj(rows=Obj({"make": rows, "from": -3000, "size": lambda o=undefined, *_: [default(o.l, 0.17),
    default(o.w, 0.09)]}), slabs=Obj({"make": lambda o=undefined, *_: rows(merge(Obj(l=0.3, w=0.3, vary=0, rowVary=0,
    bond=0, corner=0.003), o)), "from": -3000, "size": lambda o=undefined, *_: [default(o.l, 0.3), default(o.w, 0.3)]}),
    arcs=Obj({"make": arcs, "from": 1800, "size": lambda o=undefined, *_: [default(o.s, 0.1), default(o.s, 0.1)]}),
    herringbone=Obj({"make": herringbone, "from": -100, "size": lambda o=undefined, *_: [2 * default(o.w, 0.1),
    default(o.w, 0.1)]}), zigzag=Obj({"make": zigzag, "from": 1952, "size": lambda o=undefined, *_: [default(o.l,
    0.225), default(o.w, 0.1125)]}), offcuts=Obj({"make": offcuts, "from": -3000, "size": lambda o=undefined,
    *_: [default(o.s, 0.22), default(o.s, 0.22)]}), rings=Obj({"make": rings, "from": 1800, "size": lambda o=undefined,
    *_: [default(o.s, 0.11), default(o.s, 0.11)]})))
