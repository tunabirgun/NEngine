# SPDX-License-Identifier: MIT
# Translated from src/library/arch/edges.js. Do not edit.
"""Stairs, platforms, railings, roofs, and the walks and porches composed from other parts."""
import math
from ...js import (Obj, RangeError, default, div, entries, fields, filter_with, flat, fold, freeze_data, from_entries,
    irange, iround, length as js_length, merge, nil, power, push, rem, reverse, sign, take, text, truthy, undefined)
from .rules import STAIR_LIMITS, TATAMI, stairPlan
from .geometry import (bar, beam, block, blockOn, concat, move, plate, profileX, shell, slab, softBlock, sweep, turned,
    openingCurve, wallPieces)
from .parts import (begin, finish, oneOf, positive, seen)
from .structure import createArcade, createColonnade, createEntablature, createPediment
from .vaults import createVault

PI = math.pi
sin = math.sin
cos = math.cos
abs_ = abs
min_ = min
max_ = max
round = iround
hypot = math.hypot
tan = math.tan

def lerp(a=undefined, b=undefined, t=undefined):
    return a + (b - a) * t

def range_(n=undefined, f=undefined, *_):
    return [f(i) for i in irange(n)]

# ── Platforms and stairs ─────────────────────────────────────────────────────
def createStylobate(K, parent, opts=undefined):
    """Stepped platform whose top measures `width` by `depth` at `info.topY`. `faces` is `all` or
    `front`; `cls` takes its rise and going from `STAIR_LIMITS` (`temple` for a crepidoma).
    """
    if opts is undefined:
        opts = Obj()
    width, depth, steps, cls, faces, joints = fields(opts, width=6, depth=3, steps=3, cls="temple", faces="all",
        joints=1.3)
    positive("createStylobate", Obj(width=width, depth=depth, steps=steps))
    lim = oneOf(STAIR_LIMITS, cls, "createStylobate", "stair class")
    rise = (lim.rise[0] + lim.rise[1]) / 2 if nil(opts.rise) else opts.rise
    going = lim.going[0] + 0.02 if nil(opts.going) else opts.going
    p = begin(K, parent, "Stylobate", opts)
    stone = default(opts.material, "limestone")
    treads = []
    for i in irange(steps):
        out = (steps - 1 - i) * going
        x = width / 2 + (out if faces == "all" else 0)
        z0 = -depth / 2 - (out if faces == "all" else 0)
        z1 = depth / 2 + out
        y0 = i * rise - (0.004 if i else 0)
        y1 = (i + 1) * rise
        # Long blocks with fine joints, set out from the middle of the front.
        n = max_(1, round(div(2 * x, joints))) if joints else 1
        p.add(stone, concat(*range_(n, lambda k: softBlock(-x + div(2 * x * k, n) + 0.002, -x + div(2 * x * (k + 1),
            n) - 0.002, y0, y1, z0, z1, 0.014))), f"step.{i}")
        treads.append(Obj(minX=-x, maxX=x, minZ=z0, maxZ=z1, y=y1))
    if steps > 1:
        p.record(Obj(kind="stair", cls=cls, rise=rise, going=going, steps=steps))
    return finish(p, "stair.stylobate", Obj(width=width, depth=depth, steps=steps, rise=rise, going=going,
        topY=steps * rise, height=steps * rise, treads=treads))

def createDais(K, parent, opts=undefined):
    """Low platform with a projecting nosing; `material` decides whether it reads as stone or timber."""
    if opts is undefined:
        opts = Obj()
    width, depth, height, nosing = fields(opts, width=3, depth=1.8, height=0.18, nosing=0.03)
    positive("createDais", Obj(width=width, depth=depth, height=height))
    p = begin(K, parent, "Dais", opts)
    m = default(opts.material, "oak")
    lip = min_(0.05, height * 0.4)
    p.add(m, block(-width / 2 + nosing, width / 2 - nosing, 0, height - lip + 0.002, -depth / 2, depth / 2 - nosing),
        "riser")
    p.add(m, softBlock(-width / 2, width / 2, height - lip, height, -depth / 2, depth / 2, 0.012), "top")
    return finish(p, "stair.dais", Obj(width=width, depth=depth, height=height, topY=height,
        treads=[Obj(minX=-width / 2, maxX=width / 2, minZ=-depth / 2, maxZ=depth / 2, y=height)]))

def createStair(K, parent, opts=undefined):
    """Flight climbing toward -Z from z = 0. `straight`, or `winder`, which turns a right angle to
    the left through three tapered steps; its going is measured on the walking line.
    """
    if opts is undefined:
        opts = Obj()
    type_, width, height, cls, solid = fields(opts, type="straight", width=1.1, height=1.6, cls=undefined, solid=True)
    if cls is undefined:
        cls = "private" if type_ == "winder" else "general"
    positive("createStair", Obj(width=width, height=height))
    plan = stairPlan(height, Obj(cls=cls, steps=opts.steps, going=opts.going))
    steps, rise, going = plan.steps, plan.rise, plan.going
    p = begin(K, parent, "Stair", opts)
    m = default(opts.material, "limestone")
    treads = []
    lip = 0.022
    w = width / 2
    if type_ == "straight":
        L = steps * going
        for i in irange(steps):
            y = (i + 1) * rise
            z1 = -i * going
            z0 = -L if solid else z1 - going
            if solid:
                p.add(m, block(-w, w, i * rise - (0.002 if i else 0), y - 0.042, z0, z1), "riser")
            p.add(m, softBlock(-w - 0.012, w + 0.012, y - 0.045, y, z1 - going - (0.01 if i < steps - 1 else 0),
                z1 + lip, 0.01), "tread")
            treads.append(Obj(minX=-w, maxX=w, minZ=z1 - going, maxZ=z1, y=y))
        if not solid:
            p.add(m, concat(*[beam([s * (w - 0.05), -0.02, 0.02], [s * (w - 0.05), height - rise * 0.6, -L + 0.02],
                0.07, 0.24) for s in [-1, 1]]), "string")
        p.record(Obj(kind="stair", cls=cls, rise=rise, going=going, steps=steps))
        return finish(p, "stair.straight", Obj(type=type_, width=width, height=height, steps=steps, rise=rise,
            going=going, run=L, topY=height, treads=treads))
    if type_ != "winder":
        raise RangeError(f"createStair: unknown type \"{text(type_)}\" (expected one of: straight, winder)")
    turn = 3
    if steps < turn + 2:
        raise RangeError("createStair: a winder needs at least five steps")
    lower = math.ceil((steps - turn) / 2)
    zt = -lower * going
    def add(poly=undefined, i=undefined, box=undefined, *_):
        y = (i + 1) * rise
        p.add(m, slab(poly, 0, y - 0.042), "riser")
        def fn(item):
            a, b = take(item, 2)
            cx = div(fold(poly, lambda s, q: s + q[0], 0), len(poly))
            cz = div(fold(poly, lambda s, q: s + q[1], 0), len(poly))
            d = hypot(a - cx, b - cz)
            return [a + div(a - cx, d) * 0.014, b + div(b - cz, d) * 0.014]
        p.add(m, slab([fn(v) for v in poly], y - 0.045, y), "tread")
        treads.append(merge(box, y=y, polygon=poly))
    for i in range(lower):
        add([[-w, -(i + 1) * going], [w, -(i + 1) * going], [w, -i * going], [-w, -i * going]], i, Obj(minX=-w, maxX=w,
            minZ=-(i + 1) * going, maxZ=-i * going))
    # Winders fan round the newel at the inner corner of the square landing.
    c = [-w, zt]
    def edge(a, *_):
        t = tan(a)
        return [w, zt - width * t] if a <= PI / 4 else [-w + div(width, t), zt - width]
    for k in range(turn):
        a0 = PI / 2 * k / turn
        a1 = PI / 2 * (k + 1) / turn
        p1 = [-w, zt - width] if a1 > PI / 2 - 1e-6 else edge(a1)
        poly = [c, edge(a0), *([[w, zt - width]] if a0 < PI / 4 - 1e-6 and a1 > PI / 4 + 1e-6 else []), p1]
        add(poly, lower + k, Obj(minX=-w, maxX=w, minZ=zt - width, maxZ=zt))
    for i in irange(lower + turn, steps):
        q = i - lower - turn
        x1 = -w - q * going
        x0 = x1 - going
        add([[x0, zt - width], [x1, zt - width], [x1, zt], [x0, zt]], i, Obj(minX=x0, maxX=x1, minZ=zt - width,
            maxZ=zt))
    p.add(m, move(turned([[0.07, 0], [0.07, height + 0.92], [0.1, height + 0.96], [0.075, height + 1.05], [0.02,
        height + 1.08]], 16), c[0], 0, c[1]), "newel")
    line = width / 2 * (PI / 2 / turn)
    p.record(Obj(kind="stair", cls=cls, rise=rise, going=going, steps=steps))
    p.record(Obj(kind="stair", cls=cls, rise=rise, going=line, steps=steps))
    return finish(p, "stair.winder", Obj(type=type_, width=width, height=height, steps=steps, rise=rise, going=going,
        walkGoing=line, topY=height, treads=treads))

# ── Railings ─────────────────────────────────────────────────────────────────
def classical(p=undefined, L=undefined, h=undefined, m=undefined, *_):
    base = 0.13
    top = 0.12
    H = h - base - top
    n = max_(2, round(L / 0.24))
    vase = [[0.075, 0], [0.075, 0.07], [0.045, 0.1], [0.05, 0.14], [0.085, 0.3], [0.078, 0.42], [0.044, 0.62], [0.036,
        0.76], [0.056, 0.8], [0.036, 0.84], [0.042, 0.91], [0.07, 0.94], [0.07, 1]]
    p.add(m, concat(softBlock(-L / 2, L / 2, 0, base, -0.13, 0.13, 0.015), softBlock(-L / 2, L / 2, h - top, h, -0.145,
        0.145, 0.025)), "rails")
    p.add(m, concat(*[softBlock(s * (L / 2 - 0.12) - 0.12, s * (L / 2 - 0.12) + 0.12, base - 0.004, h - top + 0.004,
        -0.12, 0.12, 0.012) for s in [-1, 1]]), "dies")
    inner = L - 0.48
    if inner > 0.2:
        def fn(i, q=undefined):
            if q is undefined:
                q = max_(1, round(inner / 0.2))
            return turned([[r, base - 0.003 + y * (H + 0.006)] for r, y in vase], 18,
                -inner / 2 + div(inner * (i + 0.5), q))
        p.add(m, concat(*range_(max_(1, round(inner / 0.2)), fn)), "balusters")
    return n

def gothic(p=undefined, L=undefined, h=undefined, m=undefined, *_):
    n = max_(1, round(L / 0.44))
    w = div(L, n)
    c = openingCurve(Obj(w=w - 0.1, profile="equilateral", segments=14))
    lights = range_(n, lambda i: Obj(x=-L / 2 + w * (i + 0.5), y=0.1, w=w - 0.1, h=max_(c.rise + 0.02, h - 0.26),
        profile="equilateral", segments=14))
    for s in wallPieces(Obj(width=L, height=h - 0.1, thickness=0.13, openings=lights)):
        p.add(m, move(s, 0, 0.05, 0.065), "tracery")
    p.add(m, concat(softBlock(-L / 2, L / 2, 0, 0.1, -0.12, 0.12, 0.02), softBlock(-L / 2, L / 2, h - 0.1, h, -0.11,
        0.11, 0.03)), "rails")

def iron(p, L, h, m, *_):
    n = max_(2, round(L / 0.125))
    def rail(y, r, *_):
        return blockOn(0, y - r, 0, L, 2 * r, 0.045)
    def fn(i):
        x = lerp(-L / 2 + 0.02, L / 2 - 0.02, div(i, n))
        thick = rem(i, 8) == 0 or i == n
        return concat(bar([x, 0, 0], [x, h - (0.02 if thick else 0.08), 0], 0.018 if thick else 0.0095, 8),
            turned([[0.006, h - 0.1], [0.024, h - 0.055], [0.004, h + (0.05 if thick else 0)]], 8, x))
    spears = range_(n + 1, fn)
    p.add(m, concat(rail(0.1, 0.012), rail(h - 0.16, 0.014), rail(h - 0.3, 0.01), *spears), "railing")

def japanese(p=undefined, L=undefined, h=undefined, m=undefined, *_):
    e = L / 2 + 0.16
    def lift(t, *_):
        return 0.1 * max_(0, abs_(t) - 0.78) ** 2 * 20
    def fn(i):
        t = -1 + i / 12
        return [t * e, h - 0.03 + lift(t), 0]
    top = range_(25, fn)
    oct = range_(10, lambda i: [0.034 * cos(PI / 5 * i), 0.034 * sin(PI / 5 * i)])
    n = max_(1, round(L / 0.95))
    p.add(m, concat(sweep(top, oct, [0, 0, 1]), softBlock(-L / 2 - 0.1, L / 2 + 0.1, h * 0.52, h * 0.52 + 0.045, -0.03,
        0.03, 0.006), softBlock(-L / 2 - 0.05, L / 2 + 0.05, 0.03, 0.11, -0.045, 0.045, 0.008), *range_(n + 1,
        lambda i: blockOn(lerp(-L / 2, L / 2, div(i, n)), 0, 0, 0.075, h - 0.045, 0.07))), "railing")

def glass(p, L, h=undefined, m=undefined, *_):
    n = max_(1, round(L / 1.2))
    w = div(L, n)
    p.add("clearGlass", concat(*range_(n, lambda i: blockOn(-L / 2 + w * (i + 0.5), 0.06, 0, w - 0.02, h - 0.1,
        0.018))), "panes")
    p.add(m, concat(blockOn(0, 0, 0, L, 0.1, 0.07), bar([-L / 2, h - 0.02, 0], [L / 2, h - 0.02, 0], 0.024, 14)),
        "rails")
RAILS = Obj(classical=classical, gothic=gothic, iron=iron, japanese=japanese, glass=glass)
RAIL_STYLES = freeze_data(Obj(classical=Obj(variant="rail.classical", material="limestone", height=0.92),
    gothic=Obj(variant="rail.gothic", material="limestone", height=0.98), iron=Obj(variant="rail.iron", material="iron",
    height=1.02), japanese=Obj(variant="rail.japanese", material="cypress", height=0.62),
    glass=Obj(variant="rail.glass", material="steel", height=1.08)))

def createBalustrade(K, parent, opts=undefined):
    """Railing of `length` along X in the manner of an era; see `RAIL_STYLES`."""
    if opts is undefined:
        opts = Obj()
    style, length = fields(opts, style="classical", length=2.4)
    spec = oneOf(RAIL_STYLES, style, "createBalustrade", "style")
    height = spec.height if nil(opts.height) else opts.height
    positive("createBalustrade", Obj(length=length, height=height))
    p = begin(K, parent, "Balustrade", opts)
    RAILS[style](p, length, height, spec.material if nil(opts.material) else opts.material)
    return finish(p, spec.variant, Obj(style=style, length=length, height=height, topY=height))

# ── Roofs ────────────────────────────────────────────────────────────────────
# Sheet laid on a slope from eave to ridge: `at(u, v)` gives its underside, `t` its thickness.
def sheet(at, t=undefined, nu=1, nv=1):
    def fn(u, v):
        p = at(u, v)
        return [p[0], p[1] + t, p[2]]
    return shell(nu, nv, at, fn)

def gable(p=undefined, W=undefined, D=undefined, o=undefined, cut=undefined, *_):
    half = D / 2 + o.eave
    rise = half * tan(o.pitch)
    s = 0.12
    wood = o.wood
    n = max_(2, round(W / 0.62))
    sides = [-1, 1]
    for k in sides:
        def fn(i):
            x = lerp(-W / 2 + s / 2, W / 2 - s / 2, div(i, n))
            return beam([x, 0, k * half], [x, rise, 0.02 * k], s, s * 1.3)
        p.add(wood, concat(*range_(n + 1, fn)), "rafters")
        if cut and k > 0:
            continue
        lift = div(s * 0.75, cos(o.pitch))
        p.add(o.cover, sheet(lambda u=undefined, v=undefined, *_, lift=lift, k=k: [(u - 0.5) * (W + 0.3),
            lift + rise * v, k * half * (1 - v)], 0.06), "cover")
        if o.tiles:
            def fn_2(i, q=undefined):
                if q is undefined:
                    q = max_(3, round(W / 0.36))
                x = -W / 2 + div(W * (i + 0.5), q)
                return bar([x, lift + 0.055, k * (half + 0.03)], [x, rise + lift + 0.05, 0.05 * k], 0.055, 8)
            p.add(o.cover, concat(*range_(max_(3, round(W / 0.36)), fn_2)), "tiles")
    p.add(wood, softBlock(-W / 2 - 0.1, W / 2 + 0.1, rise - s * 1.1, rise + s * 0.7, -s * 0.55, s * 0.55, 0.012),
        "ridge")
    p.add(wood, concat(*[softBlock(-W / 2 - 0.05, W / 2 + 0.05, o.eave * tan(o.pitch) - s * 1.6,
        o.eave * tan(o.pitch) - s * 0.4, k * D / 2 - s * 0.6, k * D / 2 + s * 0.6, 0.012) for k in sides]), "plates")
    return rise + 0.2

def lean_to(p=undefined, W=undefined, D=undefined, o=undefined, cut=undefined, *_):
    # One slope falling from the back wall to an eave on the +Z side.
    rise = D * tan(o.pitch)
    over = o.eave
    s = 0.13
    n = max_(2, round(W / 0.62))
    z1 = D / 2 + over
    y1 = -over * tan(o.pitch)
    def fn(i):
        x = lerp(-W / 2 + s / 2, W / 2 - s / 2, div(i, n))
        return beam([x, y1 + s * 0.7, z1], [x, rise + s * 0.7, -D / 2], s, s * 1.3)
    p.add(o.wood, concat(*range_(n + 1, fn)), "rafters")
    p.add(o.wood, softBlock(-W / 2 + 0.002, W / 2 - 0.002, rise - s * 0.6, rise + s * 0.3, -D / 2 + 0.01, -D / 2 + s,
        0.01), "plate")
    lift = div(s * 1.42, cos(o.pitch))
    v0 = 0.86 if cut else 0
    def fn_2(u=undefined, v=undefined, *_):
        k = lerp(v0, 1, v)
        return [(u - 0.5) * (W + (0 if cut else 0.2)), lerp(y1, rise, k) + lift, lerp(z1, -D / 2, k)]
    p.add(o.cover, sheet(fn_2, 0.06), "cover")
    return rise + lift + 0.06

def hipped(p=undefined, W=undefined, D=undefined, o=undefined, cut=undefined, *_):
    w = W / 2 + o.eave
    d = D / 2 + o.eave
    m = min_(w, d)
    rise = m * tan(o.pitch)
    rx = w - m
    rz = d - m
    slopes = Obj(back=lambda u, v=undefined, *_: [lerp(-w + (w - rx) * v, w - (w - rx) * v, u), rise * v,
        -d + (d - rz) * v], front=lambda u, v=undefined, *_: [lerp(-w + (w - rx) * v, w - (w - rx) * v, u), rise * v,
        d - (d - rz) * v], left=lambda u, v=undefined, *_: [-w + (w - rx) * v, rise * v, lerp(-d + (d - rz) * v,
        d - (d - rz) * v, u)], right=lambda u, v, *_: [w - (w - rx) * v, rise * v, lerp(-d + (d - rz) * v,
        d - (d - rz) * v, u)])
    for k, at in entries(slopes):
        if not (cut and (k == "front" or k == "right")):
            def fn(u=undefined, v=undefined, *_, at=at):
                q = at(u, v)
                return [q[0], q[1] + 0.07, q[2]]
            p.add(o.cover, sheet(fn, 0.07), f"cover.{text(k)}")
        n = max_(3, round((2 * w if k == "back" or k == "front" else 2 * d) / 0.7))
        def fn_2(i):
            u = div(i + 1, n)
            # Jack rafters stop where they meet the hip.
            a = at(u, 0)
            end = at(0.5, 1)
            across = k == "back" or k == "front"
            run = d - rz if across else w - rx
            reach = min_(1, div(w - abs_(a[0]) if across else d - abs_(a[2]), run))
            b = [a[0], rise * reach, sign(a[2]) * (d - run * reach)] if across else [sign(a[0]) * (w - run * reach),
                rise * reach, a[2]]
            return beam(a, b, 0.09, 0.13) if hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > 0.25 and end else None
        def fn_3(i):
            u = div(i + 1, n)
            a = at(u, 0)
            end = at(0.5, 1)
            across = k == "back" or k == "front"
            run = d - rz if across else w - rx
            reach = min_(1, div(w - abs_(a[0]) if across else d - abs_(a[2]), run))
            b = [a[0], rise * reach, sign(a[2]) * (d - run * reach)] if across else [sign(a[0]) * (w - run * reach),
                rise * reach, a[2]]
            return beam(a, b, 0.09, 0.13) if hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]) > 0.25 and end else None
        p.add(o.wood, concat(*[v for v in range_(n - 1, fn_3) if truthy(v)]), f"rafters.{text(k)}")
    hips = [beam([a * w, 0.015, b * d], [a * rx, rise + 0.015, b * rz], 0.14, 0.19) for a, b in [[-1, -1], [1, -1], [-1,
        1], [1, 1]]]
    if rx > 0.05 or rz > 0.05:
        push(hips, beam([-rx - 0.02, rise + 0.05, -rz], [rx + 0.02, rise + 0.05, rz], 0.14, 0.2))
    p.add(o.wood, concat(*hips), "hips")
    return rise + 0.2

def curved_eave(p=undefined, W=undefined, D=undefined, o=undefined, cut=undefined, *_):
    # Concave slopes that steepen to the ridge, with the eave line swept up at the corners.
    w = W / 2 + o.eave
    d = D / 2 + o.eave
    rise = d * tan(o.pitch) * 1.12
    ridge = max_(w * 0.5, w - d * 0.78)
    def drop(v, *_):
        return rise * (0.62 * v + 0.38 * power(v, 2.3))
    def sweepUp(u, v):
        return 0.62 * o.eave * power(abs_(2 * u - 1), 3.4) * power(1 - v, 1.6)
    def flare(u, v, *_):
        return 0.14 * o.eave * abs_(2 * u - 1) ** 5 * (1 - v) ** 2
    def long(k):
        return lambda u, v, *_: [(2 * u - 1) * (lerp(w, ridge, v) + flare(u, v)), drop(v) + sweepUp(u, v),
            k * (d * (1 - v) + flare(u, v))]
    def short(k):
        return lambda u=undefined, v=undefined, *_: [k * (lerp(w, ridge, v) + flare(u, v)), drop(v) + sweepUp(u, v),
            (2 * u - 1) * (d * (1 - v) + flare(u, v))]
    faces = Obj(back=long(-1), left=short(-1), front=long(1), right=short(1))
    for k, at in entries(faces):
        off = cut and (k == "front" or k == "right")
        along = k == "back" or k == "front"
        n = max_(6, round((2 * w if along else 2 * d) / 0.32))
        if not off:
            p.add(o.cover, sheet(at, 0.08, 24, 10), f"cover.{text(k)}", Obj(crease=0.8))
            # Rolls of cover tiles run up the slope and end at the hip.
            def fn(i):
                u = div(i + 0.5, n)
                x = (2 * u - 1) * (w if along else d)
                top = min_(1, 1 if abs_(x) <= ridge else div(w - abs_(x), w - ridge)) if along else 1 - div(abs_(x), d)
                if top < 0.12:
                    return None
                def fn(j):
                    v = top * j / 8
                    half = lerp(w, ridge, v) if along else d * (1 - v)
                    q = at(min_(1, max_(0, 0.5 + x / (2 * half))) if half > 1e-3 else 0.5, v)
                    return [q[0], q[1] + 0.085, q[2]]
                path = range_(9, fn)
                return sweep(path, range_(7, lambda a: [0.05 * cos(2 * PI * a / 7), 0.05 * sin(2 * PI * a / 7)]), [1, 0,
                    0] if along else [0, 0, 1])
            def fn_2(i):
                u = div(i + 0.5, n)
                x = (2 * u - 1) * (w if along else d)
                top = min_(1, 1 if abs_(x) <= ridge else div(w - abs_(x), w - ridge)) if along else 1 - div(abs_(x), d)
                if top < 0.12:
                    return None
                def fn_2(j):
                    v = top * j / 8
                    half = lerp(w, ridge, v) if along else d * (1 - v)
                    q = at(min_(1, max_(0, 0.5 + x / (2 * half))) if half > 1e-3 else 0.5, v)
                    return [q[0], q[1] + 0.085, q[2]]
                path = range_(9, fn_2)
                return sweep(path, range_(7, lambda a: [0.05 * cos(2 * PI * a / 7), 0.05 * sin(2 * PI * a / 7)]), [1, 0,
                    0] if along else [0, 0, 1])
            rolls = [v for v in range_(n, fn_2) if truthy(v)]
            p.add(o.cover, concat(*rolls), f"rolls.{text(k)}")
        def fn_3(i):
            u = div(i + 0.5, n * 2)
            a = at(u, 0.015)
            b = at(u, 0.3 if off else 0.34)
            return beam([a[0], a[1] - 0.055, a[2]], [b[0], b[1] - 0.055, b[2]], 0.065, 0.085)
        rafters = range_(n * 2, fn_3)
        p.add(o.wood, concat(*rafters), f"rafters.{text(k)}")
    ridgeLine = []
    for a, b in [[-1, -1], [1, -1], [-1, 1], [1, 1]]:
        def fn_4(i):
            v = i / 12
            q = long(b)(0 if a < 0 else 1, v)
            return [q[0], q[1] + 0.13, q[2]]
        ridgeLine.append(sweep(range_(13, fn_4), [[-0.07, -0.08], [0.07, -0.08], [0.06, 0.1], [-0.06, 0.1]], [b * 0.7,
            0, -a * 0.7]))
    y = drop(1)
    def fn_5(i):
        t = -1 + i / 8
        return [t * (ridge + 0.05), y + 0.16 + 0.16 * abs_(t) ** 5, 0]
    ridgeLine.append(sweep(range_(17, fn_5), [[-0.09, -0.13], [0.09, -0.13], [0.08, 0.13], [-0.08, 0.13]], [0, 0, 1]))
    for s in [-1, 1]:
        ridgeLine.append(plate([[s * (ridge - 0.1 + a), y + 0.06 + b] for a, b in [[0, 0], [0.24, 0], [0.3, 0.16],
            [0.16, 0.42], [0.06, 0.5], [0.12, 0.3], [0, 0.2]]], 0.16))
    p.add(o.cover, concat(*ridgeLine), "ridges")
    pl = 0.16
    p.add(o.wood, concat(*flat([[softBlock(-W / 2 - pl, W / 2 + pl, -pl * 0.55, pl * 0.75, s * D / 2 - pl / 2,
        s * D / 2 + pl / 2, 0.012), softBlock(s * W / 2 - pl / 2, s * W / 2 + pl / 2, -pl * 0.55 + 0.003,
        pl * 0.75 - 0.003, -D / 2 - pl, D / 2 + pl, 0.012)] for s in [-1, 1]])), "plates")
    return y + 0.45

def flat_parapet(p=undefined, W=undefined, D=undefined, o=undefined, cut=undefined, *_):
    h = o.parapet
    t = 0.24
    p.add(o.cover, block(-W / 2, W / 2, 0, 0.22, -D / 2, D / 2), "deck")
    runs = [softBlock(-W / 2, W / 2, 0.2, 0.22 + h, -D / 2, -D / 2 + t, 0.012), softBlock(-W / 2, -W / 2 + t, 0.201,
        0.219 + h, -D / 2 + 0.01, D / 2, 0.012)]
    low = 0.12 if cut else h
    runs.extend([softBlock(-W / 2 + 0.01, W / 2, 0.202, 0.218 + low, D / 2 - t, D / 2, 0.012), softBlock(W / 2 - t,
        W / 2, 0.203, 0.217 + low, -D / 2 + 0.01, D / 2 - 0.01, 0.012)])
    p.add(o.wall, concat(*runs), "parapet")
    p.add("limestone", concat(softBlock(-W / 2 - 0.04, W / 2 + 0.04, 0.215 + h, 0.3 + h, -D / 2 - 0.04,
        -D / 2 + t + 0.04, 0.02), softBlock(-W / 2 - 0.04, -W / 2 + t + 0.04, 0.216 + h, 0.299 + h, -D / 2 + 0.01,
        D / 2 + 0.04, 0.02)), "coping")
    return 0.3 + h

def sawtooth(p=undefined, W=undefined, D=undefined, o=undefined, cut=undefined, *_):
    # Steep glass faces north (-X); the long slope falls away from the light.
    teeth = o.teeth
    w = div(W, teeth)
    rise = default(o.rise, w * 0.52)
    lean = rise * 0.16
    n = max_(2, round(D / 1.1))
    iron = []
    glass = []
    cover = []
    for i in irange(teeth):
        # Neighbouring frames stay a hair apart so their ends never share an edge.
        x0 = -W / 2 + w * i + 0.002
        peak = x0 + lean
        x1 = x0 + w - 0.004
        for j in irange(0, n, last=True):
            z = lerp(-D / 2 + 0.05, D / 2 - 0.05, div(j, n))
            heavy = j == 0 or j == n or j == round(n / 2)
            iron.append(beam([x0, 0.06, z], [peak, rise, z], 0.05, 0.11 if heavy else 0.05))
            if heavy:
                iron.extend([beam([peak + 0.002, rise + 0.001, z], [x1, 0.08, z], 0.07, 0.13), beam([x0 + 0.001, 0, z],
                    [x1, 0, z], 0.08, 0.12), beam([x0 + w * 0.52, rise * 0.5, z], [x0 + w * 0.3, 0.02, z], 0.045, 0.06),
                    beam([x0 + w * 0.52, rise * 0.5, z], [x0 + w * 0.76, 0.02, z], 0.045, 0.06)])
        iron.extend([beam([peak, rise, -D / 2], [peak, rise, D / 2], 0.1, 0.12), beam([x0, 0.02, -D / 2], [x0, 0.02,
            D / 2], 0.14, 0.18)])
        glass.append(shell(1, 1, lambda u, v: [lerp(x0, peak, v) - 0.01, lerp(0.12, rise - 0.05, v), lerp(-D / 2 + 0.06,
            D / 2 - 0.06, u)], lambda u, v: [lerp(x0, peak, v) - 0.022, lerp(0.12, rise - 0.05, v), lerp(-D / 2 + 0.06,
            D / 2 - 0.06, u)]))
        z1 = -D / 2 + D * 0.5 if cut else D / 2
        cover.append(sheet(lambda u=undefined, v=undefined, *_, peak=peak, x1=x1, z1=z1: [lerp(peak - 0.05, x1 - 0.06,
            u), lerp(rise + 0.06, 0.16, u), lerp(-D / 2, z1, v)], 0.06))
    p.add("iron", concat(*iron), "frames")
    p.add("nightGlass", concat(*glass), "northlight")
    for s in cover:
        p.add(o.cover, s, "cover")
    return rise + 0.15

def train_shed(p=undefined, W=undefined, D=undefined, o=undefined, cut=undefined, *_):
    # Lattice ribs in pairs spring from the platform edge and meet at a slight point.
    curve = openingCurve(Obj(w=W, profile="drop", sharpness=default(o.sharpness, 0.56), segments=40))
    depth = max_(0.22, W * 0.045)
    chord = depth * 0.17
    outer = curve.offset(depth)
    n = js_length(curve.points) - 1
    ribs = max_(2, round(D / 2.4) + 1 if nil(o.ribs) else o.ribs)
    zs = range_(ribs, lambda i: lerp(-D / 2 + 0.1, D / 2 - 0.1, div(i, ribs - 1)))
    sec = [[-chord * 0.6, -chord / 2], [chord * 0.6, -chord / 2], [chord * 0.6, chord / 2], [-chord * 0.6, chord / 2]]
    for z in zs:
        def at(list_=undefined, i=undefined, *_):
            return [list_[i][0], list_[i][1], z]
        def fn(i):
            a = at(outer if truthy(rem(i, 2)) else curve.points, i)
            b = at(curve.points if truthy(rem(i, 2)) else outer, i + 1)
            # Lattice bars stop short of the node, where neighbours would share a cap.
            return bar([lerp(a[0], b[0], 0.02), lerp(a[1], b[1], 0.02), z], [lerp(a[0], b[0], 0.98), lerp(a[1], b[1],
                0.98), z], chord * 0.24, 6)
        web = range_(n, fn)
        p.add("iron", concat(sweep([at(curve.points, i) for i, _ in enumerate(curve.points)], sec, [0, 0, 1]),
            sweep([at(outer, i) for i, _ in enumerate(outer)], sec, [0, 0, 1]), *web), "rib")
    kept = round(n * 0.6) if cut else n
    purlins = [beam([outer[i][0], outer[i][1] + chord * 0.8, -D / 2], [outer[i][0], outer[i][1] + chord * 0.8, D / 2],
        0.06, 0.09) for i in range_(11, lambda i: round(n * i / 10))]
    p.add("iron", concat(*purlins), "purlins")
    def skin(off, *_):
        def fn(u=undefined, v=undefined, *_):
            x, y = take(curve.offset(depth + chord + off)[round(u * kept)], 2)
            return [x, y, (v - 0.5) * D]
        return fn
    a, b = skin(0.02), skin(0.032)
    p.add("nightGlass", shell(kept, 1, a, b), "glazing")
    m = round(D / 0.6)
    def fn_2(j):
        def fn(i):
            q = a(div(i, kept), div(j, m))
            return [q[0], q[1], q[2] * 0.998]
        return sweep(range_(kept + 1, fn), [[-0.014, -0.02], [0.014, -0.02], [0.014, 0.02], [-0.014, 0.02]], [0, 0, 1])
    p.add("iron", concat(*range_(m + 1, fn_2)), "bars")
    return curve.rise + depth + chord + 0.05
ROOFS = Obj(gable=gable, lean_to=lean_to, hipped=hipped, curved_eave=curved_eave, flat_parapet=flat_parapet,
    sawtooth=sawtooth, train_shed=train_shed)
ROOF_TYPES = freeze_data(Obj(gable=Obj(variant="roof.gable", pitch=0.7, eave=0.35, cover="earthenware", wood="oak"),
    lean_to=Obj(variant="roof.lean_to", pitch=0.3, eave=0.3, cover="earthenware", wood="oak"),
    hipped=Obj(variant="roof.hipped", pitch=0.61, eave=0.4, cover="greyTile", wood="oak"),
    curved_eave=Obj(variant="roof.curved_eave", pitch=0.56, eave=0.95, cover="greyTile", wood="cypress"),
    flat_parapet=Obj(variant="roof.flat_parapet", parapet=0.9, cover="greyTile", wall="brick"),
    sawtooth=Obj(variant="roof.sawtooth", teeth=3, cover="greyTile"), train_shed=Obj(variant="roof.train_shed")))

def createRoof(K, parent, opts=undefined):
    """Roof over `width` (X, along the ridge) by `depth` (Z), its wall plate on y = 0. A `stage`
    section lifts the covering off the slopes that face the camera and leaves the frame.
    """
    if opts is undefined:
        opts = Obj()
    type_, width, depth, section = fields(opts, type="gable", width=5, depth=4, section="full")
    spec = oneOf(ROOF_TYPES, type_, "createRoof", "type")
    positive("createRoof", Obj(width=width, depth=depth))
    p = begin(K, parent, "Roof", opts)
    def fn(item):
        _, v = take(item, 2)
        return v is not undefined
    height = ROOFS[type_](p, width, depth, merge(spec, from_entries(filter_with(entries(opts), fn))), seen(section,
        "createRoof"))
    return finish(p, spec.variant, Obj(type=type_, width=width, depth=depth, height=height, section=section))

# ── Porches and walks ────────────────────────────────────────────────────────
def createPortico(K, parent, opts=undefined):
    """Temple front: stylobate, columns, entablature and pediment on one module."""
    if opts is undefined:
        opts = Obj()
    order, columns, columnHeight, steps, pediment = fields(opts, order="ionic", columns=4, columnHeight=3.2, steps=3,
        pediment=True)
    p = begin(K, parent, "Portico", opts)
    spacing = default(opts.spacing, "eustyle")
    row = createColonnade(K, p.g, Obj(order=order, count=columns, height=columnHeight, spacing=spacing,
        name=f"{text(p.name)}.columns", material=opts.material))
    src = row.userData.info
    D, pitch, footprint = src.diameter, src.pitch, src.footprint
    span = pitch * (columns - 1) + 1.1 * D
    base = createStylobate(K, p.g, Obj(width=span + 0.5 * D, depth=footprint * 1.5, steps=steps, faces="front",
        name=f"{text(p.name)}.steps", material=opts.material))
    y = base.userData.info.topY
    row.position.y = y
    ent = createEntablature(K, p.g, Obj(style="doric" if order == "doric" else "tuscan" if order == "tuscan"
        else "ionic", length=span, diameter=D, pitch=pitch, y=y + columnHeight, name=f"{text(p.name)}.entablature",
        material=opts.material))
    top = y + columnHeight + ent.userData.info.height
    if pediment:
        e = ent.userData.info
        gable = createPediment(K, p.g, Obj(span=span + e.reach, depth=e.depth + 0.7 * e.reach, thickness=0.3 * D,
            reach=0.4 * e.reach, y=top, name=f"{text(p.name)}.pediment", material=opts.material))
        top += gable.userData.info.height
    return finish(p, "span.portico", Obj(order=order, columns=columns, diameter=D, pitch=pitch, width=span, height=top,
        topY=y, positions=row.userData.info.positions, treads=base.userData.info.treads))

def createCoveredWalk(K, parent, opts=undefined):
    """One side of a covered walk along X, open toward +Z.
      `cloister`  paired shafts and round or pointed arches on a dwarf wall, lean-to rafters
      `loggia`    Renaissance arcade with a groin vault over each bay
    """
    if opts is undefined:
        opts = Obj()
    style, bays, pitch, depth, section = fields(opts, style="cloister", bays=3, pitch=undefined, depth=undefined,
        section="full")
    if pitch is undefined:
        pitch = 2.8 if style == "loggia" else 1.55
    if depth is undefined:
        depth = 2.8 if style == "loggia" else 2.2
    positive("createCoveredWalk", Obj(bays=bays, pitch=pitch, depth=depth))
    cut = seen(section, "createCoveredWalk")
    p = begin(K, parent, "CoveredWalk", opts)
    L = bays * pitch
    if style == "cloister":
        dwarf = 0.62
        spring_2 = default(opts.springY, 1.35)
        p.add("limestone", softBlock(-L / 2 - 0.3, L / 2 + 0.3, 0, dwarf - 0.08, depth / 2 - 0.2, depth / 2 + 0.2,
            0.012), "dwarfWall")
        p.add("limestone", softBlock(-L / 2 - 0.34, L / 2 + 0.34, dwarf - 0.09, dwarf, depth / 2 - 0.26,
            depth / 2 + 0.26, 0.022), "coping")
        arcade_2 = createArcade(K, p.g, Obj(style="romanesque", order="colonnette", profile=default(opts.profile,
            "round"), bays=bays, pitch=pitch, springY=spring_2, depth=0.4, band=0.2, archivolt=0.1, paired=True,
            diameter=spring_2 / 7.8, y=dwarf, z=depth / 2, name=f"{text(p.name)}.arcade"))
        top = dwarf + arcade_2.userData.info.height
        back = top + depth * tan(0.44)
        n = max_(2, round(L / 0.55))
        def fn(i):
            x = lerp(-L / 2, L / 2, div(i, n))
            return beam([x, top + 0.02, depth / 2 + 0.42], [x, back, -depth / 2], 0.1, 0.13)
        p.add("oak", concat(*range_(n + 1, fn)), "rafters")
        if not cut:
            p.add("earthenware", sheet(lambda u=undefined, v=undefined, *_: [(u - 0.5) * (L + 0.5), lerp(top - 0.02,
                back + 0.08, v) + 0.08, lerp(depth / 2 + 0.48, -depth / 2, v)], 0.06), "cover")
        return finish(p, "roof.cloister_walk", Obj(style=style, bays=bays, pitch=pitch, depth=depth, width=L,
            height=back + 0.2, positions=arcade_2.userData.info.positions, dwarf=dwarf))
    if style != "loggia":
        raise RangeError(f"createCoveredWalk: unknown style \"{text(style)}\" (expected one of: cloister, loggia)")
    # Square bays: the columns stand as tall as they are apart.
    spring = default(opts.springY, pitch)
    arcade = createArcade(K, p.g, Obj(style="renaissance", bays=bays, pitch=pitch, springY=spring, z=depth / 2,
        name=f"{text(p.name)}.arcade"))
    vaults = range_(bays, lambda i: createVault(K, p.g, Obj(type="groin", width=pitch, depth=depth - 0.42,
        rise=arcade.userData.info.crownY - spring + 0.06, x=(i - (bays - 1) / 2) * pitch, y=spring, z=0,
        section=section, name=f"{text(p.name)}.vault.{text(i)}")))
    return finish(p, "span.loggia", Obj(style=style, bays=bays, pitch=pitch, depth=depth,
        width=arcade.userData.info.width, height=max_(arcade.userData.info.height,
        spring + vaults[0].userData.info.height), positions=arcade.userData.info.positions))

def createPergola(K, parent, opts=undefined):
    """Garden pergola along X: paired posts, side beams, and cross rafters with cut ends."""
    if opts is undefined:
        opts = Obj()
    bays, pitch, depth, height, post = fields(opts, bays=3, pitch=1.9, depth=2, height=2.5, post="stone")
    positive("createPergola", Obj(bays=bays, pitch=pitch, depth=depth, height=height))
    p = begin(K, parent, "Pergola", opts)
    L = bays * pitch
    wood = default(opts.material, "oak")
    spots = flat(range_(bays + 1, lambda i: [[(i - bays / 2) * pitch, s * depth / 2] for s in [-1, 1]]))
    if post == "stone":
        def fn(item):
            x, z = take(item, 2)
            return concat(softBlock(x - 0.2, x + 0.2, 0, 0.16, z - 0.2, z + 0.2, 0.015), turned([[0.155, 0.155], [0.15,
                height * 0.4], [0.135, height - 0.13]], 28, x, z), softBlock(x - 0.19, x + 0.19, height - 0.135, height,
                z - 0.19, z + 0.19, 0.018))
        p.add("limestone", concat(*[fn(v) for v in spots]), "posts")
    else:
        p.add(wood, concat(*[softBlock(x - 0.075, x + 0.075, 0, height, z - 0.075, z + 0.075, 0.01) for x, z,
            *_ in spots]), "posts")
    p.add(wood, concat(*[softBlock(-L / 2 - 0.42, L / 2 + 0.42, height - 0.001, height + 0.19, s * depth / 2 - 0.07,
        s * depth / 2 + 0.07, 0.012) for s in [-1, 1]]), "beams")
    n = round(L / 0.48)
    e = depth / 2 + 0.45
    end = [[-e, 0.15], [-e, 0.09], [-e + 0.05, 0.045], [-e + 0.17, 0]]
    p.add(wood, concat(*range_(n + 1, lambda i: profileX([[a, height + 0.165 + b] for a, b, *_ in [*end, *[[-a,
        b] for a, b, *_ in reverse(end[:])]]], 0.075, lerp(-L / 2 - 0.22, L / 2 + 0.22, div(i, n))))), "rafters")
    return finish(p, "roof.pergola", Obj(bays=bays, pitch=pitch, depth=depth, width=L, height=height + 0.32,
        positions=spots, footprint=0.4 if post == "stone" else 0.15))

def createEngawa(K, parent, opts=undefined):
    """Engawa: boarded veranda along X on the house module, its deck at `deckY`, posts toward +Z and
    short eaves with exposed rafters. Leave the eaves off with `eaves: false`.
    """
    if opts is undefined:
        opts = Obj()
    width, depth, deckY, height, eaves, posts = fields(opts, width=3.64, depth=0.91, deckY=0.45, height=2.3, eaves=True,
        posts=True)
    positive("createEngawa", Obj(width=width, depth=depth, deckY=deckY, height=height))
    p = begin(K, parent, "Engawa", opts)
    wood = default(opts.material, "cypress")
    y = deckY
    n = max_(2, round(depth / 0.13))
    p.add(wood, concat(*range_(n, lambda i: softBlock(-width / 2, width / 2, y - 0.035, y, -depth / 2 + div(depth * i,
        n) + 0.002, -depth / 2 + div(depth * (i + 1), n) - 0.002, 0.003))), "deck")
    p.add(wood, concat(softBlock(-width / 2 + 0.001, width / 2 - 0.001, y - 0.17, y - 0.036, depth / 2 - 0.1,
        depth / 2 - 0.012, 0.006), block(-width / 2 + 0.003, width / 2 - 0.003, y - 0.13, y - 0.037, -depth / 2 + 0.03,
        -depth / 2 + 0.1)), "beams")
    bays = max_(1, round(div(width, 2 * TATAMI.general.short)))
    xs = range_(bays + 1, lambda i: lerp(-width / 2 + 0.06, width / 2 - 0.06, div(i, bays)))
    p.add("limestone", concat(*[move(turned([[0.15, 0], [0.16, 0.05], [0.11, 0.11]], 14), x, 0,
        depth / 2 - 0.055) for x in xs]), "stones")
    p.add(wood, concat(*[blockOn(x, 0.1, depth / 2 - 0.055, 0.11, (y + height if posts else y) - 0.1 - (0 if posts
        else 0.038), 0.11) for x in xs]), "posts")
    top = y
    if posts:
        p.add(wood, bar([-width / 2 - 0.12, y + height + 0.055, depth / 2 - 0.055], [width / 2 + 0.12,
            y + height + 0.055, depth / 2 - 0.055], 0.075, 14), "eaveBeam")
        top = y + height + 0.13
    if posts and eaves:
        m = round(width / 0.4)
        z0 = -depth / 2
        z1 = depth / 2 + 0.62
        fall = tan(0.3) * (z1 - z0)
        yb = y + height + 0.12 + tan(0.3) * depth
        def fn(i):
            x = lerp(-width / 2 + 0.04, width / 2 - 0.04, div(i, m))
            return beam([x, yb + 0.05, z0], [x, yb + 0.05 - fall, z1], 0.05, 0.07)
        p.add(wood, concat(*range_(m + 1, fn)), "rafters")
        if seen(default(opts.section, "full"), "createEngawa") is False:
            p.add(default(opts.cover, "cypress"), sheet(lambda u=undefined, v=undefined,
                *_: [(u - 0.5) * (width + 0.16), yb + 0.09 - fall * v, lerp(z0, z1 + 0.05, v)], 0.045), "cover")
        top = yb + 0.15
    return finish(p, "floor.engawa", Obj(width=width, depth=depth, deckY=y, topY=y, height=top, positions=[[x,
        depth / 2 - 0.055] for x in xs], footprint=0.11, treads=[Obj(minX=-width / 2, maxX=width / 2, minZ=-depth / 2,
        maxZ=depth / 2, y=y)]))

