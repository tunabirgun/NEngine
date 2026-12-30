# SPDX-License-Identifier: MIT
# Translated from src/library/arch/vaults.js. Do not edit.
"""Vaults and domes. The springing line lies on y = 0, so a vault is placed at the height of its
supports. `section: 'stage'` drops the webs that face the stage camera and keeps the ribs.
"""
import math
from ...js import (Obj, RangeError, assign, at as js_at, default, div, entries, fields, filter_with, freeze_data,
    has_own, irange, iround, join, keys, length as js_length, merge, nil, power, take, text, truthy, undefined)
from .rules import archCurve
from .geometry import (archRing, blockOn, concat, loft, mapSoup, move, shell, slab, softBlock, sweep, turnY, turned,
    wallPieces)
from .parts import begin, finish, positive, seen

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

# Azimuths kept by a stage section: the half turned away from the camera quarter (+X, +Z).
FAR = [PI * 0.72, PI * 1.78]

def facing(x, z=undefined, *_):
    return x + z > 1e-6

# Moulded rib: a flat back let into the web, a keeled roll toward the room.
def ribSection(w, h):
    return [[-w / 2, h * 0.22], [w / 2, h * 0.22], [w / 2, -h * 0.2], [w * 0.3, -h * 0.42], [w * 0.24, -h * 0.66], [0,
        -h * 0.78], [-w * 0.24, -h * 0.66], [-w * 0.3, -h * 0.42], [-w / 2, -h * 0.2]]

def curveTo(span, rise, segments=24):
    """Pointed curve over `span` that reaches exactly `rise`; round when the rise is half the span."""
    h = span / 2
    if rise < h - 1e-6:
        return archCurve("segmental", span, Obj(rise=rise, segments=segments))
    if rise < h + 1e-6:
        return archCurve("round", span, Obj(segments=segments))
    sharpness = div(h * h + rise * rise, 4 * h * h)
    return archCurve("drop" if sharpness < 1 else "lancet", span, Obj(sharpness=sharpness, segments=segments))

SIDES = Obj(back=[0, -1], left=[-1, 0], front=[0, 1], right=[1, 0])

# Web of one cell, ruled between a wall arch and the diagonal above it.
def web(side, w, d, wall, diag, t):
    sx, sz = take(SIDES[side], 2)
    alongX = sx == 0
    L = hypot(w, d)
    n = js_length(wall.points) - 1
    def at(u=undefined, v=undefined, *_):
        i = round(u * n)
        a, y = take(wall.points[i], 2)
        s, yd = take(diag[i], 2)
        p = [a, y, sz * d / 2] if alongX else [sx * w / 2, y, a]
        q = [div(s, L) * w, yd, div(sz * abs_(s) * d, L)] if alongX else [div(sx * abs_(s) * w, L), yd, div(s, L) * d]
        return [lerp(p[0], q[0], v), lerp(p[1], q[1], v), lerp(p[2], q[2], v)]
    def fn(u, v):
        p = at(u, v)
        a, b = take(wall.normals[round(u * n)], 2)
        return [p[0] + a * t, p[1] + b * t, p[2]] if alongX else [p[0], p[1] + b * t, p[2] + a * t]
    return shell(n, 5, at, fn)

VAULT_VARIANT = freeze_data(Obj(barrel="vault.barrel", groin="vault.groin", rib="vault.rib_bay", fan="vault.fan_bay"))

def createVault(K, parent, opts=undefined):
    """Vault over one bay, `width` along X by `depth` along Z.
      `barrel`  runs along `axis`, banded every `bands` metres (0 for none)
      `groin`   two crossing barrels
      `rib`     quadripartite: round diagonals, pointed wall arches rising to the same crown
      `fan`     four conoids meeting a flat panel
    """
    if opts is undefined:
        opts = Obj()
    type_, w, d, t, section, openCorner = fields(opts, type="rib", width=4, depth=3.6, thickness=0.14, section="full",
        openCorner=False)
    if not has_own(VAULT_VARIANT, type_):
        raise RangeError(f"createVault: unknown type \"{text(type_)}\" (expected one of: {join(keys(VAULT_VARIANT), ", ")})")
    positive("createVault", Obj(width=w, depth=d, thickness=t))
    cut = seen(section, "createVault")
    p = begin(K, parent, "Vault", opts)
    stone = default(opts.material, "limestone")
    skin = default(opts.webMaterial, "limewash")
    sides = ["back", "left"] if cut else keys(SIDES)
    rise = 0
    height = 0

    if type_ == "barrel":
        axis, profile, bands = fields(opts, axis="x", profile="round", bands=2)
        span = d if axis == "x" else w
        length = w if axis == "x" else d
        curve = archCurve(profile, span, Obj(rise=opts.rise, segments=32))
        n = js_length(curve.points) - 1
        keep = round(n * 0.6) if cut else n
        def lay(item=undefined, *_):
            a, y, l = take(item, 3)
            return [l, y, a] if axis == "x" else [a, y, l]
        out = curve.offset(t)
        p.add(skin, shell(keep, 1, lambda u, v: lay([*curve.points[round(u * keep)], (v - 0.5) * length]), lambda u,
            v: lay([*out[round(u * keep)], (v - 0.5) * length])), "shell")
        g = 0.07
        if bands:
            inner = archCurve(profile, span - 2 * g, Obj(rise=opts.rise, segments=32))
            count = max_(2, round(div(length, bands)) + 1)
            def fn(i):
                z = lerp(-length / 2 + 0.16, length / 2 - 0.16, div(i, count - 1))
                ring = archRing(inner, g + t * 0.6, 0.3, Obj(z=z))
                def fn(item):
                    a, b, c = take(item, 3)
                    return [c, b, a]
                return mapSoup(ring, fn) if axis == "x" else ring
            p.add(stone, concat(*range_(count, fn)), "bands")
        for s in [-1] if cut else [-1, 1]:
            b = softBlock(-0.05, 0.12, -0.16, 0.03, -length / 2, length / 2, 0.02)
            def fn_2(item):
                a, y, l = take(item, 3)
                return lay([s * (span / 2 - a), y, l])
            laid = mapSoup(b, fn_2)
            p.add(stone, laid, "impost")
        rise = curve.rise
        height = rise + t
        p.record(Obj(kind="arch", profile=profile, span=span, rise=rise, points=curve.points,
            opts=Obj(rise=opts.rise) if opts.rise else Obj()))
    elif type_ == "fan":
        ribs = opts.ribs
        if ribs is undefined:
            ribs = 7
        R = min_(w, d) / 2
        r0 = 0.1
        rise = default(opts.rise, R * 0.92)
        def radius(k, *_):
            return r0 + (R - r0) * (1 - sqrt(max_(0, 1 - power(k, 2.1))))
        def fn_3(item):
            _, b = take(item, 2)
            return not cut or b < 0
        corners = filter_with([[-1, -1], [1, -1], [-1, 1], [1, 1]], fn_3)
        for sx, sz, *_ in corners:
            cx = sx * w / 2
            cz = sz * d / 2
            # The conoid fills a quarter turn that opens toward the middle of the bay.
            def dir(u=undefined, *_):
                a = PI / 2 * u
                return [-sx * cos(a), -sz * sin(a)]
            ks = range_(13, lambda i: sin(PI / 2 * (i / 12)))
            def fn_4(k):
                def fn_2(i):
                    a, b = take(dir(i / 16), 2)
                    return [cx + a * radius(k), rise * k, cz + b * radius(k)]
                return [[cx, rise * k, cz], *range_(17, fn_2)]
            p.add(stone, loft([fn_4(v) for v in ks]), "conoid")
            def fn_5(i):
                a, b = take(dir(div(i, ribs - 1)), 2)
                return sweep([[cx + a * (radius(k) + 0.004), rise * k, cz + b * (radius(k) + 0.004)] for k in [q * 0.998
                    for q in ks]], [[-0.024, 0.002], [0.024, 0.002], [0.02, -0.03], [0, -0.05], [-0.02, -0.03]], [-b, 0,
                    a], Obj(toward=[cx + a * R * 2, 0, cz + b * R * 2]))
            lines = range_(ribs, fn_5)
            def fn_6(k):
                def fn_2(i):
                    a, b = take(dir(i / 14), 2)
                    return [cx + a * (radius(k) + 0.012), rise * k, cz + b * (radius(k) + 0.012)]
                return sweep(range_(15, fn_2), [[-0.022, -0.022], [0.022, -0.022], [0.022, 0.022], [-0.022, 0.022]], [0,
                    1, 0])
            hoops = [fn_6(v) for v in [0.62, 0.9]]
            p.add(stone, concat(*lines, *hoops), "ribs")
        p.add(stone, blockOn(0, rise - 0.002, -d / 2 + d * 0.06, w, t, d * 0.12) if cut else blockOn(0, rise - 0.002, 0,
            w, t, d), "panel")
        if not cut:
            p.add(stone, turned([[0.03, rise - 0.34], [0.14, rise - 0.26], [0.1, rise - 0.16], [0.24, rise - 0.08],
                [0.3, rise + 0.01]], 24), "boss")
        height = rise + t
    else:
        L = hypot(w, d)
        ribbed = type_ == "rib"
        rise = (L / 2 if ribbed else max_(w, d) / 2) if nil(opts.rise) else opts.rise
        def make(span=undefined, *_):
            return curveTo(span, rise) if ribbed else archCurve("round", span, Obj(segments=24))
        def stretch(c, span):
            return c if ribbed else merge(c, points=[[a, div(y * rise, span / 2)] for a, y, *_ in c.points])
        arches = Obj(back=stretch(make(w), w), left=stretch(make(d), d))
        arches.front = arches.back
        arches.right = arches.left
        diagonal = make(L).points if ribbed else None
        for s_2 in sides:
            wall = arches[s_2]
            spanS = w if js_at(SIDES[s_2], 0) == 0 else d
            # A groin lies at the height of the wall arch, so its web is ruled level.
            p.add(skin, web(s_2, w, d, wall, [[div(a, spanS) * L, y] for a, y, *_ in wall.points] if nil(diagonal)
                else diagonal, t), f"web.{text(s_2)}")
        if not ribbed:
            # Broad flat bands mark the bay where the cut has taken the webs away.
            band = [[-0.14, -0.05], [0.14, -0.05], [0.14, t * 0.55], [-0.14, t * 0.55]]
            for s_2, (sx_2, sz_2, *_) in entries(SIDES):
                p.add(stone, sweep([[a, y, sz_2 * (d / 2 - 0.13)] if sx_2 == 0 else [sx_2 * (w / 2 - 0.13), y, a] for a,
                    y, *_ in js_at(arches, s_2).points], band, [0 if abs_(sz_2) else 1, 0, 1 if abs_(sz_2) else 0],
                    Obj(toward=[0, -0.01, 0])), "band")
        if ribbed:
            rib = default(opts.rib, 0.17)
            wallRib = ribSection(rib * 1.25, rib * 1.35)
            diagRib = ribSection(rib, rib * 1.35)
            ribSides = ["back", "left"] if openCorner else keys(SIDES)
            for s_2 in ribSides:
                sx_3, sz_3 = take(SIDES[s_2], 2)
                path = [[a, y, sz_3 * d / 2] if sx_3 == 0 else [sx_3 * w / 2, y, a] for a, y, *_ in arches[s_2].points]
                p.add(stone, sweep(path, wallRib, [0 if abs_(sz_3) else 1, 0, 1 if abs_(sz_3) else 0],
                    Obj(toward=[sx_3 * w / 2, -0.01, sz_3 * d / 2])), "wallRib")
            for s_3 in [-1, 1]:
                def fn_7(item):
                    a = js_at(item, 0)
                    return a <= 1e-6
                pts = filter_with(diagonal, fn_7) if openCorner and s_3 == 1 else diagonal
                path = [[div(a, L) * w, y, div(s_3 * a * d, L)] for a, y, *_ in pts]
                p.add(stone, sweep(path, diagRib, [-s_3 * d, 0, w], Obj(toward=[0, -0.01, 0])), "diagonalRib")
            p.add(stone, turned([[0.05, rise - rib * 1.9], [rib * 0.95, rise - rib * 1.6], [rib * 1.15,
                rise - rib * 0.8], [rib * 0.9, rise + 0.02]], 24), "boss")
            p.record(Obj(kind="arch", profile=arches.back.profile, span=w, rise=arches.back.rise,
                points=arches.back.points, opts=Obj(sharpness=div(w * w / 4 + rise * rise,
                w * w)) if arches.back.profile in ("drop", "lancet",) else Obj()))
        height = rise + t
    return finish(p, VAULT_VARIANT[type_], Obj(type=type_, width=w, depth=d, rise=rise, height=height, crownY=rise,
        thickness=t, section=section), Obj(crown=K.anchor(p.g, f"{text(p.name)}.crown", 0, rise - 0.3, 0)))

# ── Domes ────────────────────────────────────────────────────────────────────
def sphere(r, y, a, phi):
    return [r * cos(phi) * cos(a), y + r * sin(phi), r * cos(phi) * sin(a)]

# Shell of revolution between two elevations, whole or cut to the far side.
def domeShell(r, t, y, phi0, phi1, arc, nu, nv):
    a0, a1 = take(default(arc, [0, TAU]), 2)
    def f(rad=undefined, *_):
        return lambda u=undefined, v=undefined, *_: sphere(rad, y, lerp(a0, a1, u), lerp(phi0, phi1, v))
    return shell(nu, nv, f(r), f(r + t), Obj(wrap=not arc))

# Moulded ring of rectangular section on radius `r`.
def hoop(r0, r1=undefined, y0=undefined, y1=undefined, arc=undefined, n=64, *_):
    a0, a1 = take(default(arc, [0, TAU]), 2)
    def f(r=undefined, *_):
        def fn(u=undefined, v=undefined, *_):
            a = lerp(a0, a1, u)
            return [r * cos(a), lerp(y0, y1, v), r * sin(a)]
        return fn
    return shell(n, 1, f(r0), f(r1), Obj(wrap=not arc))

# Dome over a ring at `y`, on an optional drum of `windows` arched lights.
def drumAndDome(p, stone, skin, opts):
    r, t, y, arc, drum, windows = opts.r, opts.t, opts.y, opts.arc, opts.drum, opts.windows
    def kept(a):
        return not truthy(arc) or a > arc[0] and a < arc[1]
    p.add(stone, hoop(r - 0.09, r + t + 0.06, y - 0.02, y + 0.1, arc), "cornice")
    at = y + 0.1
    if drum > 0:
        step = div(TAU, windows)
        w = step * (r + t / 2) * 0.46
        ring = []
        for i in irange(windows):
            a = (i + 0.5) * step
            if not kept(a):
                continue
            full = 2 * (r + t) * math.tan(step / 2)
            for s in wallPieces(Obj(width=full, height=drum, thickness=t, openings=[Obj(x=0, y=drum * 0.16, w=w,
                    h=drum * 0.72, arch=True, segments=10)])):
                ring.append(move(turnY(move(s, 0, at - 0.004, -r), -a - PI / 2), 0))
        for s in ring:
            p.add(skin, s, "drum")
        at += drum - 0.01
        p.add(stone, hoop(r - 0.05, r + t + 0.05, at - 0.01, at + 0.07, arc), "ring")
        at += 0.06
    p.add(skin, domeShell(r, t, at, 0, PI / 2, arc, 40 if truthy(arc) else 64, 16), "dome")
    return at + r + t

DOME_VARIANT = freeze_data(Obj(pendentive="vault.pendentive_dome", squinch="vault.squinch_dome",
    coffered="vault.coffered_dome"))

def createDome(K, parent, opts=undefined):
    """Dome over a square bay of `side`, or a coffered rotunda of that diameter.
      `pendentive`  spherical triangles between four round arches, then a drum with `windows`
      `squinch`     corner hoods turn the square into an octagon
      `coffered`    `rings` of `coffers` under an open eye of `oculus` times the diameter
    """
    if opts is undefined:
        opts = Obj()
    type_, side, t, section = fields(opts, type="pendentive", side=4, thickness=0.16, section="full")
    if not has_own(DOME_VARIANT, type_):
        raise RangeError(f"createDome: unknown type \"{text(type_)}\" (expected one of: {join(keys(DOME_VARIANT), ", ")})")
    positive("createDome", Obj(side=side, thickness=t))
    cut = seen(section, "createDome")
    arc = FAR if cut else None
    p = begin(K, parent, "Dome", opts)
    r = side / 2
    stone = default(opts.material, "limestone")
    skin = ("concrete" if type_ == "coffered" else "limewash") if nil(opts.webMaterial) else opts.webMaterial
    anchors = Obj()
    info = Obj(type=type_, side=side, radius=r, section=section)

    if type_ == "pendentive":
        drum, windows = fields(opts, drum=undefined, windows=20)
        if drum is undefined:
            drum = side * 0.16
        R = r * math.sqrt(2)
        for q in range(4):
            mid = PI / 4 + PI / 2 * q
            if cut and q == 0:
                continue
            def f(rad=undefined, *_, mid=mid):
                def fn(u=undefined, v=undefined, *_):
                    y = v * r
                    rho = sqrt(R * R - y * y)
                    open = PI / 4 - math.acos(min_(1, div(r, rho)))
                    a = mid + (u - 0.5) * 2 * open
                    k = div(rad, R)
                    return [rho * cos(a) * k, y * k, rho * sin(a) * k]
                return fn
            p.add(skin, shell(16, 12, f(R), f(R + t)), "pendentive")
        curve = archCurve("round", side, Obj(segments=32))
        for s, (sx, sz, *_) in entries(SIDES):
            ring = archRing(archCurve("round", side - 0.12, Obj(segments=32)), t + 0.1, 0.34, Obj(count=0))
            p.add(stone, move(ring, 0, 0, sz * (r + 0.1)) if sx == 0 else move(turnY(ring, PI / 2), sx * (r + 0.1)),
                f"arch.{text(s)}")
        info.height = drumAndDome(p, stone, skin, Obj(r=r, t=t, y=r, arc=arc, drum=drum, windows=windows))
        info.drumY = r + 0.1
        p.record(Obj(kind="arch", profile="round", span=side, rise=curve.rise, points=curve.points, opts=Obj()))
    elif type_ == "squinch":
        drum, windows = fields(opts, drum=0, windows=16)
        a = side / (1 + math.sqrt(2))
        zone = a / 2 + 0.24
        for k in range(8):
            yaw = PI / 4 * k
            nx = -sin(yaw)
            nz = -cos(yaw)
            if cut and facing(nx, nz):
                continue
            def lay(s=undefined, *_):
                return turnY(move(s, 0, 0, -r), yaw)
            corner = k % 2 == 1
            openings = [Obj(x=0, y=0, w=a - 0.1, h=a / 2 - 0.05, arch=True, segments=20)] if corner else []
            for s in wallPieces(Obj(width=a, height=zone, thickness=t, openings=openings)):
                p.add(skin, lay(s), "octagon")
            if not corner:
                continue
            # Hood: a cone from the corner of the square to the arch across it, in receding orders.
            deep = r * (math.sqrt(2) - 1)
            c = archCurve("round", a - 0.1, Obj(segments=20))
            n = js_length(c.points) - 1
            def hood(off, *, c=c, n=n, deep=deep):
                def fn(u=undefined, v=undefined, *_):
                    x, y = take(c.points[round(u * n)], 2)
                    mx, my = take(c.normals[round(u * n)], 2)
                    return [(x + mx * off) * v, (y + my * off) * v + (1 - v) * off * 0.5,
                        -deep * (1 - v) - (1 - v) * off * 0.6 - 0.001]
                return fn
            p.add(skin, lay(shell(n, 6, hood(0), hood(t))), "squinch")
            # The square corner outside the hood, so the conical back never shows.
            n1 = [-math.sqrt(0.5), -math.sqrt(0.5)]
            c0 = [0, -deep]
            def leg(sx):
                return [[sx * a / 2, 0], [sx * a / 2 - sx * n1[0] * t, n1[1] * t], [0, -deep - t * math.sqrt(2)], c0]
            for sx in [-1, 1]:
                p.add(skin, lay(slab(leg(-1) if sx < 0 else leg(1), 0, zone - 0.001)), "corner")
            p.add(skin, lay(slab([[-a / 2, -t], [a / 2, -t], [0, -deep + 0.02]], zone - 0.1, zone - 0.004)),
                "cornerTop")
            for v, w in [[1, 0.09], [0.66, 0.07], [0.36, 0.05]]:
                inner = archCurve("round", (a - 0.1) * v - 0.02, Obj(segments=20))
                p.add(stone, lay(archRing(inner, w + 0.01, 0.1, Obj(z=-deep * (1 - v) + (0.02 if v == 1 else 0)))),
                    "order")
        info.height = drumAndDome(p, stone, skin, Obj(r=r, t=t, y=zone, arc=arc, drum=drum, windows=windows))
    else:
        rings, coffers, oculus = fields(opts, rings=5, coffers=28, oculus=0.21)
        top = math.acos(oculus)
        field = top * 0.74
        foot = 0.06
        deep_2 = default(opts.recess, r * 0.065)
        p.add(skin, domeShell(r + deep_2, t, 0, 0, top, arc, 48 if truthy(arc) else 84, 18), "shell")
        a0, a1 = take(default(arc, [0, TAU]), 2)
        step = div(TAU, coffers)
        def patch(r0, b0, b1, f0, f1, nu=undefined, nv=undefined):
            def f(rad=undefined, *_):
                return lambda u=undefined, v=undefined, *_: sphere(rad, 0, lerp(b0, b1, u), lerp(f0, f1, v))
            return shell(nu, nv, f(r0), f(r + deep_2 + 0.012))
        def level(y, *_):
            return foot + (field - foot) * (1 - power(1 - div(y, rings), 1.25))
        # Two orders of ribs give each coffer its stepped sinking.
        for k, meridian, parallel in [[0, 0.2, 0.024], [0.5, 0.38, 0.05]]:
            lines = []
            n0 = math.ceil(div(a0, step) - 1e-6)
            n1_2 = math.floor(div(a1, step) + 1e-6)
            i = n0
            while i <= (n1_2 if truthy(arc) else n1_2 - 1):
                lines.append(patch(r + deep_2 * k, max_(a0, i * step - step * meridian / 2),
                    min_(a1 if truthy(arc) else 1e9, i * step + step * meridian / 2), foot * 0.5, field, 1, 14))
                i += 1
            p.add(skin, concat(*lines), "meridians")
            for j in irange(0, rings, last=True):
                f = level(j)
                band = [max_(0, f - parallel), top if j == rings else f + parallel]
                def g(rad, *, band=band):
                    return lambda u=undefined, v=undefined, *_: sphere(rad, 0, lerp(a0, a1, u), lerp(band[0], band[1],
                        v))
                p.add(skin, shell(48 if truthy(arc) else 84, 5 if j == rings else 1,
                    g(r + deep_2 * k + (0.003 if j == rings else 0)), g(r + deep_2 + 0.014), Obj(wrap=not truthy(arc))),
                    "parallel")
        er = r * oculus
        ey = r * sin(top)
        p.add(default(opts.rimMaterial, "bronzeDark"), hoop(er - 0.035, er + 0.05, ey - 0.02, ey + deep_2 + t + 0.03,
            arc, 40), "rim")
        p.add(stone, hoop(r - 0.1, r + deep_2 + t + 0.08, -0.16, 0.02, arc, 84), "cornice")
        anchors.oculus = K.anchor(p.g, f"{text(p.name)}.oculus", 0, ey, 0)
        assign(info, Obj(height=r + deep_2 + t, oculusRadius=er, oculusY=ey, coffers=coffers, rings=rings))
    return finish(p, DOME_VARIANT[type_], info, anchors)

def createMuqarnas(K, parent, opts=undefined):
    """Muqarnas hood reduced to its corbelled order: `tiers` of small concave cells, each row half a
    cell out of step with the last and leaning further over the space. `arc` is `half` (a portal
    hood facing +Z), `quarter` (a corner) or `full` (a dome).
    """
    if opts is undefined:
        opts = Obj()
    width, tiers, cells, arc = fields(opts, width=2.4, tiers=5, cells=9, arc="half")
    positive("createMuqarnas", Obj(width=width, tiers=tiers, cells=cells))
    span = js_at(Obj(half=[PI, TAU], quarter=[PI, PI * 1.5], full=[0, TAU]), arc)
    if not truthy(span):
        raise RangeError(f"createMuqarnas: unknown arc \"{text(arc)}\" (expected one of: half, quarter, full)")
    p = begin(K, parent, "Muqarnas", opts)
    R = width / 2
    H = default(opts.rise, width * 0.62)
    back = R * 1.18 + 0.1
    def radius(i, *_):
        return R * cos(div(min_(tiers, i), tiers) * PI * 0.47)
    def level(i, *_):
        return H * power(div(i, tiers), 0.94)
    for i in irange(tiers):
        n = max_(3, round(cells * (2 if arc == "full" else 1 if arc == "half" else 0.5) * (1 - 0.55 * power(div(i,
            tiers), 1.6))))
        shift = 0.5 if i % 2 else 0
        per = 8
        nu = n * per
        r0 = radius(i)
        r1 = radius(i + 1)
        y0 = level(i)
        y1 = level(i + 1)
        pitch = div((span[1] - span[0]) * r0, n)
        def front(u, v=undefined, *_, n=n, shift=shift, r0=r0, r1=r1, pitch=pitch, y0=y0, y1=y1, i=i):
            a = lerp(span[0], span[1], u)
            s = abs_(sin(PI * (u * n + shift)))
            lean = power(v, 2.4)
            rho = max_(0.02, lerp(r0 - 0.02, r1, lean) + pitch * 0.42 * power(s, 0.7) * power(1 - lean, 0.6))
            return [rho * cos(a), lerp(y0, y1, v) + (0.001 if i else 0), rho * sin(a)]
        def rear(u=undefined, v=undefined, *_, y0=y0, y1=y1, i=i):
            a = lerp(span[0], span[1], u)
            return [back * cos(a), lerp(y0, y1, v) + (0.001 if i else 0), back * sin(a)]
        p.add(default(opts.material, "limewash"), shell(nu, 9, front, rear, Obj(wrap=arc == "full")), "tier",
            Obj(crease=0.5))
    return finish(p, "vault.muqarnas", Obj(width=width, height=H, tiers=tiers, cells=cells, arc=arc, radius=R))

