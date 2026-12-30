# SPDX-License-Identifier: MIT
# Translated from src/library/windows.js. Do not edit.
"""NEngine Window Catalog — 14 windows, screens and coverings from the thirteenth century on

`createWindow(K, parent, { variant })` builds a window in its frame with the foot of the opening
at y = 0, so place it at sill height; `info.sill` suggests one. The room lies on +Z, outdoors on
-Z. Pass `opening` (see `fitOpening`) to size it to a hole in a wall, or `width` and `height`.
Moving types expose `setOpen`, `setLeaf(i, rad)` or `setSlide(i, m)` and an operating record in
`userData.info.operation`; the lancet, rose, oriel, jali and picture window are fixed.

Two more setters are pure in what they are given. The curtain's `setWind(t, airAt)` bends the
cloth in moving air, where `airAt(x, y, z, t, out)` writes the world air velocity in m/s, or is
a wind field. The
lancet's and rose's `setDaylight(level)` sets how brightly the glass glows; `createGlassLight`
drives it and throws the coloured light into the room.
"""
import math
from ..js import (Float32Array, Obj, RangeError, assign, at as js_at, default, div, entries, fields, fixed, flat, fold,
    freeze_data, get, has_own, includes, irange, iround, join, keys, map_with, merge, nil, power, push, rem, take, text,
    truthy, undefined, values)
from ..core.math import hash01
from ..kinematics.leaf_dynamics import OPERATION_SOURCES
from .common import solidSpan
from .physical import defineVariants, designRow
from .joinery import (bar, barProfile, buttHinges, circlePath, clipLine, clipPolygon, fuse, knobHandle, leverHandle,
    moulding, openingPath, brightSteel, loft, plate, rectPath, ringHandle, starPath)
from .drapery import createDrape
from .openings import (begin, bothFaces, finishOpening, hang, leafHandle, recommendedTimes, swingSetters)
from .doors import shojiPanel

PI = math.pi
DEG = PI / 180
sin = math.sin
cos = math.cos

def clamp(v, lo=undefined, hi=undefined):
    return lo if v < lo else hi if v > hi else v
FIXED = freeze_data(Obj())

# ── Shared construction ──────────────────────────────────────────────────────
def measure(ctx, opts_2=undefined, *_):
    arches, depth = fields(opts_2, arches=False, depth=0.12)
    row, opts, name = ctx.row, ctx.opts, ctx.name
    hole = opts.opening
    W = row.light.w if nil(got := opts.width if nil(got_2 := get(hole, "w")) else got_2) else got
    H = row.light.h if nil(got_3 := opts.height if nil(got_4 := get(hole, "h")) else got_4) else got_3
    head = hole.arch if hole else default(row.light.head if nil(opts.head) else opts.head, "square")
    if head != "square" and not arches:
        if hole:
            raise RangeError(f"createWindow {text(name)}: {text(row.id)} is not made with an arched head; use {join(ARCHED, ", ")}")
        head = "square"
    fits = row.light.fits
    for v, range_, what in [[W, fits.w, "wide"], [H, fits.h, "high"]]:
        if v < range_[0] - 1e-6 or v > range_[1] + 1e-6:
            raise RangeError(f"createWindow {text(name)}: {text(row.id)} would be {fixed(v, 3)} m {text(what)}; it is made from {text(range_[0])} to {text(range_[1])} m")
    return Obj(W=W, H=H, head=head, depth=default(opts.wallDepth if nil(got_5 := get(hole, "depth")) else got_5, depth))

def boxed(W, H, t, d):
    return [solidSpan("jambLeft", -W / 2, -W / 2 + t, 0, H, -d / 2, d / 2), solidSpan("jambRight", W / 2 - t, W / 2, 0,
        H, -d / 2, d / 2), solidSpan("sill", -W / 2, W / 2, 0, t, -d / 2, d / 2), solidSpan("head", -W / 2, W / 2,
        H - t, H, -d / 2, d / 2)]

def pane(ctx, parent, points=undefined, opts=undefined):
    material, z, t, part, y = fields(opts, material=undefined, z=0, t=0.004, part="glass", y=0)
    if material is undefined:
        material = ctx.m.fresnelGlass
    o = ctx.n(plate(ctx.K, parent, material, points, z - t / 2, z + t / 2, Obj(y=y)), part)
    o.userData.nxNoOcclude = True
    return o

# Interior sill board. It fills the reveal between frame and wall face and only then spreads into
# horns, so it never cuts the masonry beside the opening.
def stool(ctx, material, size, front, opts=undefined):
    t, out, horn = fields(opts, t=0.026, out=0.055, horn=0.04)
    K, g, n = ctx.K, ctx.g, ctx.n
    W, depth = size.W, size.depth
    face = max(front, depth / 2)
    w = W / 2
    plan = [[-w, front - 0.004], [w, front - 0.004], [w, face], [w + horn, face], [w + horn, face + out], [-w - horn,
        face + out], [-w - horn, face], [-w, face]]
    return n(K.extrudePlan(g, material, plan, 0, t), "stool")

# Float glass seen from a room: hardly there, but for a cool edge where it meets its bead and one
# soft slanting band of sky. `lean` shifts the band, since no two panes stand quite alike.
def floatPane(ctx, parent, item, opts=undefined):
    x0, x1, y0, y1 = take(item, 4)
    z, t, lean, strength, y = fields(opts, z=0, t=0.006, lean=0, strength=1, y=0)
    K, n = ctx.K, ctx.n
    pane(ctx, parent, rectPath(x0, x1, y0, y1), Obj(t=t, z=z, y=y, material=ctx.m.nightGlass))
    edge = K.mat(K.palette.blueShade, 0.22, 0.1, Obj(name="glassEdge"))
    n(moulding(K, parent, edge, rectPath(x0, x1, y0, y1), barProfile(-0.007, 0.007, z - t / 2 - 0.0006,
        z + t / 2 + 0.0006), Obj(closed=True, y=y)), "glassEdge")
    w, h = x1 - x0, y1 - y0
    cells = 14
    geo = K.T.PlaneGeometry(w - 0.012, h - 0.012, cells, cells)
    rgba = Float32Array(geo.attributes.position.count * 4)
    sky = K.T.Color(K.blend(K.palette.blue, K.palette.ink, 0.3))
    for i in irange(geo.attributes.position.count):
        u = div(geo.attributes.position.getX(i), w) + 0.5
        v = div(geo.attributes.position.getY(i), h) + 0.5
        across = (u - 0.5) * 0.42 * div(w, h) + v - 0.62 - lean
        band = math.exp(-(across / 0.17) ** 2)
        rgba.set([sky.r, sky.g, sky.b, strength * (0.035 + 0.075 * v * v + 0.1 * band)], i * 4)
    geo.setAttribute("color", K.T.BufferAttribute(rgba, 4))
    # A reflection is not lit by the lamp beside it, so this layer takes no light of its own.
    material = K.T.MeshBasicMaterial(Obj(vertexColors=True, transparent=True, depthWrite=False))
    material.name = "glassSheen"
    sheen = n(K.mesh(parent, geo, material, (x0 + x1) / 2, y + (y0 + y1) / 2, z + t / 2 + 0.0015), "sheen")
    assign(sheen.userData, Obj(nxOpen="sheet", nxNoBake=True, nxNoCollide=True, nxNoOcclude=True))
    return sheen

# Leaded lights: lozenge or square quarries in a rectangle, as crossing strips of came.
def quarries(ctx, parent, rect, opts):
    dx, dy, square, z, w, d = fields(opts, dx=0.11, dy=0.15, square=False, z=0, w=0.0065, d=0.009)
    K, m, name = ctx.K, ctx.m, ctx.name
    x0, x1, y0, y1 = take(rect, 4)
    cames = []
    def add(p=undefined, dir=undefined, *_):
        seg = clipLine(p, dir, rect)
        if truthy(seg):
            cames.append(bar(K, parent, m.castIron, seg[0], seg[1], w, d, z))
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    if square:
        nx = max(1, iround(div(x1 - x0, dx)))
        ny = max(1, iround(div(y1 - y0, dy)))
        for i in range(1, nx):
            add([x0 + (x1 - x0) * i / nx, cy], [0, 1])
        for i in range(1, ny):
            add([cx, y0 + (y1 - y0) * i / ny], [1, 0])
    else:
        nx = max(2, iround(div(x1 - x0, dx)))
        px = (x1 - x0) / nx
        py = (y1 - y0) / max(2, iround(div(y1 - y0, dy)))
        span = math.ceil(div(x1 - x0, px) + div(y1 - y0, py)) + 1
        for i in range(-span, span + 1):
            for s in [1, -1]:
                add([x0 + (i + 0.5) * px, y0], [px * s, py])
    return fuse(K, parent, cames, f"{text(name)}.came") if len(cames) else None

# Stained glass is dark by its own colour and bright by what stands behind it, so each pane has
# a deep body and glows in its hue; `setDaylight` says how strongly. Two melts of every colour
# keep neighbouring panes from matching. The panes block the renderer's white sun, and
# `createGlassLight` puts the coloured light back into the room.
MELTS = [1, 0.8]
POT_METAL = Obj(blue=lambda K=undefined, *_: K.blend(K.palette.blueShade, "#1F3E78", 0.4), ruby=lambda *_: "#9A2B25",
    gold=lambda K=undefined, *_: K.palette.brass, pale=lambda K=undefined, *_: K.palette.parchment,
    sea=lambda K=undefined, *_: K.blend(K.palette.blueShade, "#3F6A3C", 0.4))

def stainedGlazing(ctx, z=0):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    deep = K.T.Color(K.palette.aoTarget)
    melts = Obj()
    for hue, mix in entries(POT_METAL):
        def fn(share, i):
            color = K.T.Color(mix(K)).multiplyScalar(share)
            material = K.mat(K.blend(color, deep, 0.74), 0.22, 0, Obj(name="potMetal", emissive=color,
                emissiveIntensity=0.5, transparent=True, opacity=0.97, unique=True))
            # Transmission falls with depth of colour; pale glass passes most of the light.
            passed = [min(0.9, 1.35 * v) for v in [color.r, color.g, color.b]]
            return Obj(material=material, passed=passed, tone=i)
        melts[hue] = map_with(MELTS, fn)
    panes = []
    leads = []
    cames = []
    turn = 0
    def pane(hue, points, opts=undefined, *_):
        nonlocal turn
        holes, lift = fields(opts, holes=[], lift=0)
        melt = melts[hue][rem((turn := turn + 1) - 1, len(MELTS))]
        o = n(plate(K, g, melt.material, points, z - 0.002 + lift, z + 0.002 + lift, Obj(holes=holes)), "glass")
        assign(o.userData, Obj(nxNoOcclude=True, nxShadowSet=True))
        o.castShadow = True
        panes.append(Obj(points=points, holes=holes, color=melt.passed))
        return o
    def lead(points, w, closed=undefined, *_):
        if closed is undefined:
            closed = False
        cames.append(bar(K, g, m.castIron, points[0], points[1], w, 0.0105, z) if len(points) == 2 else moulding(K, g,
            m.castIron, points, barProfile(-w / 2, w, z - 0.0052, z + 0.0052), Obj(closed=closed)))
        leads.append(Obj(points=points, width=w, closed=closed))
    def finish(*_):
        fuse(K, g, cames, f"{text(name)}.came")
        all_ = flat(values(melts))
        def setDaylight(level, *_):
            for i in range(len(all_)):
                all_[i].material.emissiveIntensity = max(0, level)
        return Obj(api=Obj(setDaylight=setDaylight), info=Obj(glazing=freeze_data(Obj(z=z, panes=freeze_data(panes),
            leads=freeze_data(leads)))))
    return Obj(
# One pane of `hue`, with holes for the panes set inside it.
pane=pane, 
# Lead along a path, `w` wide.
lead=lead, finish=finish)

def room(H):
    return [[0, H * 0.55, 0], [0, H * 0.6, -2]]

def finishWindow(ctx, size, spec):
    opts, row = ctx.opts, ctx.row
    return finishOpening(ctx, Obj(kind="window", grounded=False, type=spec.type or "fixed", times=spec.times or FIXED,
        api=spec.api or Obj(), leaves=spec.leaves, slides=spec.slides, solids=spec.solids if truthy(spec.solids)
        else boxed(size.W, size.H, 0.05, min(size.depth, 0.16)), gaze=room(size.H), info=merge(Obj(width=size.W,
        height=size.H, sill=row.light.sill if nil(got := get(opts.opening, "sill")) else got), spec.info),
        anchors=spec.anchors if truthy(spec.anchors) else Obj()))

# ── Stone and leaded lights ──────────────────────────────────────────────────
def lancet(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(arches=True, depth=0.2))
    W, H, head = size.W, size.H, size.head
    d = size.depth / 2
    stone = 0.075
    w = W - 2 * stone
    h = H - 2 * stone
    path = openingPath(w, h, head, Obj(y0=stone))
    # Splayed reveals narrow toward the glass from both sides.
    splay = [[0, -0.028], [0.075, -d], [0.0752, -d], [0.0752, d], [0.075, d], [0, 0.028]]
    n(moulding(K, g, m.sandstone, path, splay, Obj(block=True)), "surround")
    n(plate(K, g, m.sandstone, rectPath(-W / 2, W / 2, 0, stone), -d, d), "sill")
    glass = stainedGlazing(ctx)
    border = 0.034
    iw = w - 2 * border
    field = openingPath(iw, h - 2 * border, head, Obj(y0=stone + border))
    glass.pane("ruby", path, Obj(holes=[field]))
    r = iw * 0.4
    spring = stone + h - (0 if head == "square" else w * (math.sqrt(3) if head == "pointed" else 1) / 2)
    count = max(1, math.floor(div(spring - stone, r * 2.45)))
    step = (spring - stone) / count
    centres = [stone + step * (i + 0.5) for i in range(count)]
    if head != "square":
        push(centres, spring + iw * 0.2)
    discs = [Obj(y=y, r=r * 0.62 if head != "square" and i == count else r) for i, y in enumerate(centres)]
    # The ground is cut across between medallions, so no pane is larger than a hand can blow.
    cuts = [stone + border, *[(y + centres[i + 1]) / 2 for i, y in enumerate(centres[0:count - 1])], stone + h]
    gems = []
    i = 0
    while i + 1 < len(cuts):
        for y in [cuts[i] + 0.042, cuts[i + 1] - 0.042]:
            if y < spring:
                for u in [-0.5, 0.5]:
                    gems.append(starPath(u * (iw - 0.075), y, 0.024, 0.017, 4))
        i += 1
    i_2 = 0
    while i_2 + 1 < len(cuts):
        band = clipPolygon(field, [-iw / 2, iw / 2, cuts[i_2], cuts[i_2 + 1]])
        def inside(y, *_):
            return y > cuts[i_2] and y < cuts[i_2 + 1]
        glass.pane("blue", band, Obj(holes=[*[circlePath(0, q.y, q.r, 28) for q in [q for q in discs if inside(q.y)]],
            *[q for q in gems if inside(q[0][1])]]))
        if i_2:
            glass.lead([[-iw / 2, cuts[i_2]], [iw / 2, cuts[i_2]]], 0.005)
        i_2 += 1
    for gem in gems:
        glass.pane("gold", gem)
    glass.lead(field, 0.006, True)
    y = stone + border
    while y < spring:
        for sx in [-1, 1]:
            glass.lead([[sx * iw / 2, y], [sx * w / 2, y]], 0.005)
        y += 0.11
    for i, q in enumerate(discs):
        inner = q.r * 0.83
        glass.pane("gold", circlePath(0, q.y, q.r, 28), Obj(holes=[circlePath(0, q.y, inner, 28)]))
        R = q.r * 0.8
        def fn(_, k):
            a = PI / 2 - 2 * PI * k / 48
            f = 0.6 + 0.36 * abs(cos(2 * a))
            return [R * f * cos(a), q.y + R * f * sin(a)]
        foil = [fn(undefined, i) for i in range(48)]
        star = starPath(0, q.y, R * 0.42, R * 0.2, 4)
        glass.pane("ruby" if truthy(rem(i, 2)) else "sea", circlePath(0, q.y, inner, 28), Obj(holes=[foil]))
        glass.pane("pale", foil, Obj(holes=[star]))
        glass.pane("ruby", star)
        glass.lead(circlePath(0, q.y, q.r, 28), 0.007, True)
        glass.lead(circlePath(0, q.y, inner, 28), 0.0055, True)
        glass.lead(foil, 0.005, True)
        glass.lead(star, 0.004, True)
    lit = glass.finish()
    # Saddle bars let into the stone carry the panels.
    for i in range(count + 1):
        y = stone + step * i
        if i and y < spring + 0.01:
            n(K.rod(g, m.castIron, [-w / 2 - 0.012, y, 0.013], [w / 2 + 0.012, y, 0.013], 0.006, 8), "saddle")
    return finishWindow(ctx, size, Obj(api=lit.api, info=lit.info))

def rose(ctx, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    row, opts = ctx.row, ctx.opts
    D = min(opts.opening.w, opts.opening.h) if opts.opening else row.light.w if nil(opts.diameter) else opts.diameter
    size = Obj(W=D, H=D, depth=default(get(opts.opening, "depth"), 0.3))
    fits = row.light.fits
    if D < fits.w[0] or D > fits.w[1]:
        raise RangeError(f"createWindow {text(name)}: {text(row.id)} is made from {text(fits.w[0])} to {text(fits.w[1])} m across (got {text(D)})")
    R = D / 2
    k = R / 1.3
    petals = 12
    glass = stainedGlazing(ctx)
    d = size.depth / 2
    rim = 0.16 * k
    n(moulding(K, g, m.sandstone, circlePath(0, R, R - rim, 72), [[0, -0.05], [rim * 0.55, -d], [rim, -d], [rim, d],
        [rim * 0.72, d], [rim * 0.6, d * 0.72], [rim * 0.4, d * 0.72], [rim * 0.24, d * 0.45], [0, 0.05]],
        Obj(closed=True, block=True)), "rim")
    def at(r=undefined, a=undefined, *_):
        return [r * cos(a), R + r * sin(a)]
    bar2 = 0.022 * k  # half width of a tracery bar
    Ro = R - rim
    holes = []
    eye = Ro * 0.17
    def fn(_, i):
        a = 2 * PI * i / 48
        return at(eye * (0.78 + 0.2 * abs(cos(3 * a))), a)
    foil = [fn(undefined, i) for i in range(48)]
    holes.append(Obj(path=foil, hue="gold"))
    half = PI / petals
    ringR = Ro * 0.79
    small = ringR * sin(half) - bar2
    for i in range(petals):
        a = PI / 2 + 2 * half * i
        # Petal: straight sides along the spokes, a round head, a pointed foot.
        foot = Ro * 0.235
        neck = Ro * 0.5
        def across(r, *_):
            return r * sin(half) - bar2
        local = [[foot, 0]]
        for r in [Ro * 0.3, neck]:
            local.append([r, across(r)])
        hr = across(neck)
        for q in range(1, 12):
            b = PI / 2 - PI * q / 12
            local.append([neck + hr * 1.05 * cos(b), hr * sin(b)])
        for r in [neck, Ro * 0.3]:
            local.append([r, -across(r)])
        holes.append(Obj(path=[[u * cos(a) - v * sin(a), R + u * sin(a) + v * cos(a)] for u, v, *_ in local],
            hue="ruby" if i % 2 else "blue"))
        c = a + half
        def fn_2(_, q):
            b = 2 * PI * q / 40
            s = small * (0.76 + 0.24 * abs(cos(2 * b)))
            x, y = take(at(ringR, c), 2)
            return [x + s * cos(b + c), y + s * sin(b + c)]
        cusp = [fn_2(undefined, i) for i in range(40)]
        holes.append(Obj(path=cusp, hue="blue" if i % 2 else "sea"))
        # Triangles left between the petals and the ring of quatrefoils.
        spandrel = [at(Ro * 0.965, a - half * 0.36), at(Ro * 0.965, a), at(Ro * 0.965, a + half * 0.36), at(Ro * 0.86,
            a)]
        holes.append(Obj(path=spandrel, hue="gold"))
    n(plate(K, g, m.sandstone, circlePath(0, R, Ro + 0.004, 72), -0.045 * k, 0.045 * k,
        Obj(holes=[h.path for h in holes], bevel=0.014 * k)), "tracery")
    # Every light is one ground pane with a roundel leaded into it and leads out to the stone.
    roundels = []
    def disc(x, y=undefined, rad=undefined, hue=undefined, *_):
        path = circlePath(x, y, rad, 24)
        roundels.append(Obj(x=x, y=y, path=path))
        glass.pane(hue, path)
        glass.lead(path, 0.007 * k, True)
    for i in range(petals):
        a_2 = PI / 2 + 2 * half * i
        px, py = take(at(Ro * 0.5, a_2), 2)
        disc(px, py, Ro * 0.062, "gold" if i % 2 else "pale")
        qx, qy = take(at(ringR, a_2 + half), 2)
        disc(qx, qy, small * 0.4, "gold" if i % 2 else "ruby")
        for j in range(4):
            b = a_2 + half + PI / 4 + PI * j / 2
            glass.lead([[qx + small * 0.42 * cos(b), qy + small * 0.42 * sin(b)], [qx + small * 0.8 * cos(b),
                qy + small * 0.8 * sin(b)]], 0.006 * k)
        for r0, r1 in [[0.27, 0.435], [0.565, 0.6]]:
            glass.lead([at(Ro * r0, a_2), at(Ro * r1, a_2)], 0.006 * k)
    disc(0, R, eye * 0.42, "ruby")
    def holds(path, x, y):
        def fn(odd, p, i):
            q = path[rem(i + 1, len(path))]
            return not odd if (p[1] > y) != (q[1] > y) and x < p[0] + div(y - p[1],
                q[1] - p[1]) * (q[0] - p[0]) else odd
        return fold(path, fn, False)
    for h in holes:
        glass.pane(h.hue, h.path, Obj(holes=[q.path for q in [q for q in roundels if holds(h.path, q.x, q.y)]]))
    lit = glass.finish()
    rolls = []
    for i in range(petals):
        a_2 = PI / 2 + half + 2 * half * i
        # Colonnette: moulded base toward the eye, bell capital toward the ring.
        p, q = at(Ro * 0.235, a_2), at(Ro * 0.575, a_2)
        len_ = math.hypot(q[0] - p[0], q[1] - p[1])
        v = 0.015 * k
        shaft = K.lathe(g, m.sandstone, [[0, 0], [v * 1.75, 0], [v * 1.75, len_ * 0.03], [v * 1.2, len_ * 0.055], [v,
            len_ * 0.085], [v * 0.94, len_ * 0.84], [v * 1.2, len_ * 0.85], [v * 1.05, len_ * 0.87], [v * 1.7,
            len_ * 0.95], [v * 1.95, len_ * 0.955], [v * 1.95, len_], [0, len_]], p[0], p[1], 0.047 * k, 14)
        shaft.rotation.z = a_2 - PI / 2
        rolls.append(shaft)
    rolls.append(moulding(K, g, m.sandstone, circlePath(0, R, Ro * 0.205, 40), [[-0.018 * k, 0.04 * k], [-0.012 * k,
        0.066 * k], [0.012 * k, 0.066 * k], [0.018 * k, 0.04 * k]], Obj(closed=True)))
    fuse(K, g, rolls, f"{text(name)}.shaft")
    return finishWindow(ctx, size, Obj(api=lit.api, solids=[solidSpan("rim", -R, R, 0, 2 * R, -d, d)],
        info=merge(Obj(diameter=D), lit.info)))

def jali(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(depth=0.07))
    W, H = size.W, size.H
    d = 0.035
    edge = min(W, H) * 0.085
    iw, ih = W - 2 * edge, H - 2 * edge
    # Trihexagonal net: hexagons and triangles left between three families of straight bars.
    across = max(3, iround(iw / 0.14))
    a = iw / across / 2  # edge of the net
    wide = a * 0.118  # half width of a bar
    row = a * math.sqrt(3)
    rows = max(2, iround(div(ih, row)))
    fit = div(ih, rows * row)
    rect = [-iw / 2 + 0.003, iw / 2 - 0.003, edge + 0.003, H - edge - 0.003]
    holes = []
    def keep(cx, cy, r=undefined, count=undefined, turn=undefined):
        cell = [[cx + r * cos(turn - div(2 * PI * i, count)), cy + r * sin(turn - div(2 * PI * i,
            count)) * fit] for i in irange(count)]
        cut = clipPolygon(cell, rect)
        # Slivers at the border are left solid, as a carver would leave them.
        area = 0
        girth = 0
        for i, p in enumerate(cut):
            q = cut[rem(i + 1, len(cut))]
            area += (p[0] * q[1] - q[0] * p[1]) / 2
            girth += math.hypot(q[0] - p[0], q[1] - p[1])
        if len(cut) < 3 or div(2 * abs(area), girth) < 0.0075:
            return
        # The triangulator drops exactly collinear corners, which would leave the net open; a tenth
        # of a millimetre of hand carving keeps every corner.
        k = len(holes) * 8
        holes.append([[x + (hash01("jali.x", k + i) - 0.5) * 2e-4, y + (hash01("jali.y", k + i) - 0.5) * 2e-4] for i,
            (x, y, *_) in enumerate(cut)])
    for j in range(-1, rows + 1 + 1):
        for i in range(-across - 1, across + 1 + 1):
            cx = (i + (0.5 if rem(j, 2) else 0)) * 2 * a
            cy = edge + j * row * fit
            keep(cx, cy, a - wide * 2 / math.sqrt(3), 6, 0)
            tri = a / math.sqrt(3) - 2 * wide
            keep(cx + a, cy + row / 3 * fit * 1, tri, 3, -PI / 2)
            keep(cx + a, cy - row / 3 * fit * 1, tri, 3, PI / 2)
    n(plate(K, g, m.marble, rectPath(-W / 2, W / 2, 0, H), -d + 0.008, d - 0.008, Obj(holes=holes, bevel=0.004)),
        "screen")
    n(moulding(K, g, m.marble, rectPath(-iw / 2, iw / 2, edge, H - edge), [[0.002, -d], [edge, -d], [edge, d], [0.012,
        d], [0.002, d - 0.012]], Obj(closed=True, block=True)), "border")
    return finishWindow(ctx, merge(size, depth=0.07), Obj(solids=[solidSpan("screen", -W / 2, W / 2, 0, H, -d, d)]))

# ── Timber frames ────────────────────────────────────────────────────────────
def OAK_FRAME(t, d):
    return [[0, -d], [t, -d], [t, d], [0.018, d], [0, d - 0.018]]

def mullioned(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(depth=0.13))
    W, H = size.W, size.H
    d = min(size.depth, 0.15) / 2
    f = 0.07
    lights = max(2, iround((W - f) / 0.62))
    mull = 0.06
    cw = (W - 2 * f - (lights - 1) * mull) / lights
    n(moulding(K, g, m.oak, rectPath(-W / 2 + f, W / 2 - f, f, H - f), OAK_FRAME(f, d), Obj(closed=True)), "frame")
    for i in range(1, lights):
        x = -W / 2 + f + i * cw + (i - 0.5) * mull
        n(plate(K, g, m.oak, [[x - mull / 2, f], [x - mull / 2, H - f], [x + mull / 2, H - f], [x + mull / 2, f]], -d,
            d, Obj(bevel=0.016)), "mullion")
    stool(ctx, m.oak, size, d)
    # The outer lights are casements; any between them are fixed.
    leaves = []
    t = 0.03
    def glaze(b, w, h):
        n(moulding(K, b, m.castIron, rectPath(-w / 2 + 0.014, w / 2 - 0.014, 0.014, h - 0.014), barProfile(0, 0.014,
            -t / 2, t / 2), Obj(closed=True)), "casement")
        rect = [-w / 2 + 0.014, w / 2 - 0.014, 0.014, h - 0.014]
        pane(ctx, b, rectPath(*rect))
        quarries(ctx, b, rect, Obj(dx=0.095, dy=0.13))
    for i in range(lights):
        x0 = -W / 2 + f + i * (cw + mull)
        h = H - 2 * f - 0.006
        if i > 0 and i < lights - 1:
            glaze(K.group(g, x0 + cw / 2, f + 0.003, 0), cw - 0.004, h)
            continue
        s = 1 if i == 0 else -1
        leaf = hang(ctx, "left" if i == 0 else "right", Obj(s=s, x=x0 + 0.003 if s > 0 else x0 + cw - 0.003,
            z=d - 0.006, w=cw - 0.006, h=h, t=t, max=110 * DEG, y0=f + 0.003))
        glaze(leaf.b, leaf.w, h)
        buttHinges(K, leaf.node, m.castIron, name, [0.13, h - 0.13], Obj(z=0.002, r=0.007, length=0.06))
        y = h * 0.46
        built = leverHandle(K, leaf.b, m.castIron, name, Obj(x=s * (leaf.w / 2 - 0.012), y=y, z=t / 2, face=1, s=s,
            length=0.075, reach=0.034))
        leaf.handles.append(leafHandle(built, Obj(name=f"{text(leaf.id)}.front", motion="turn", turn=90 * DEG, sign=s,
            returnTorque=0)))
        leaf.latch = Obj(release=80 * DEG, angle=3 * DEG)
        leaves.append(leaf)
    return finishWindow(ctx, size, Obj(type="casement", leaves=leaves, api=swingSetters(leaves),
        times=recommendedTimes("casementLatch", "casementSwing"), anchors=Obj(leaf=leaves[0].node,
        leafRight=leaves[1].node)))

def sashWindow(ctx=undefined, *_):
    K, g, name, n, m = ctx.K, ctx.g, ctx.name, ctx.n, ctx.m
    glazing = ctx.row.light.glazing
    size = measure(ctx, Obj(depth=0.16))
    W, H = size.W, size.H
    paint = K.swatch("ivory", Obj(roughness=0.6))
    d = min(size.depth, 0.2) / 2
    f = 0.055
    n(moulding(K, g, paint, openingPath(W - 2 * f, H - f, "square", Obj(y0=0)), [[0, -d], [f, -d], [f, d], [0, d], [0,
        0.052], [-0.012, 0.052], [-0.012, 0.043], [0, 0.043], [0, 0.0045], [-0.009, 0.0045], [-0.009, -0.0045], [0,
        -0.0045], [0, -0.043], [-0.012, -0.043], [-0.012, -0.056], [0, -0.056]]), "box")
    n(plate(K, g, paint, rectPath(-W / 2, W / 2, 0, 0.04), -d - 0.035, 0.05), "sill")
    stool(ctx, paint, size, d, Obj(t=0.034))
    t = 0.037
    stile = 0.046
    meet = 0.034
    w = W - 2 * f - 0.004
    clear = H - f - 0.04
    h = (clear + meet) / 2
    travel = h - meet - 0.05
    def build(id=undefined, y=undefined, z=undefined, lower=undefined):
        node = K.dynamic(g, f"{text(name)}.{text(id)}", 0, y, z)
        foot, top = take([0.078, meet] if lower else [meet, 0.05], 2)
        for sx in [-1, 1]:
            n(K.boxOn(node, paint, sx * (w - stile) / 2, 0, 0, stile, h, t), "stile")
        n(K.boxOn(node, paint, 0, 0, 0, w - 2 * stile, foot, t), "rail")
        n(K.boxOn(node, paint, 0, h - top, 0, w - 2 * stile, top, t), "rail")
        rect = [-w / 2 + stile, w / 2 - stile, foot, h - top]
        pane(ctx, node, rectPath(*rect), Obj(t=0.003))
        bars = []
        cols, rows, bw = glazing.cols, glazing.rows, glazing.bar
        # Glazing bars: a flat fillet with an ovolo standing on it, toward the room.
        def section(p, q=undefined, *_):
            return push(bars, moulding(K, node, paint, [p, q], [[-bw / 2, -t / 2 + 0.004], [bw / 2, -t / 2 + 0.004],
                [bw / 2, 0.004], [bw * 0.16, t / 2 - 0.002], [-bw * 0.16, t / 2 - 0.002], [-bw / 2, 0.004]]))
        for i in irange(1, cols):
            x = rect[0] + div((rect[1] - rect[0]) * i, cols)
            section([x, rect[2]], [x, rect[3]])
        for i in irange(1, rows):
            yy = rect[2] + div((rect[3] - rect[2]) * i, rows)
            section([rect[0], yy], [rect[1], yy])
        if len(bars):
            fuse(K, node, bars, f"{text(name)}.glazingBar")
        if glazing.horns and not lower:
            for sx in [-1, 1]:
                n(plate(K, node, paint, [[sx * w / 2, 0], [sx * (w / 2 - stile), 0], [sx * (w / 2 - stile), -0.018],
                    [sx * (w / 2 - stile * 0.62), -0.03], [sx * (w / 2 - stile * 0.55), -0.052],
                    [sx * (w / 2 - stile * 0.2), -0.07], [sx * w / 2, -0.07]], -t / 2 + 0.002, t / 2 - 0.002), "horn")
        return node
    front = 0.0245
    upper = build("upper", 0.04 + clear - h, -front, False)
    lower = build("lower", 0.04, front, True)
    # Two hooks on the bottom rail: one hand each.
    handles = []
    lifts = []
    for sx in [-1, 1]:
        x = sx * w * 0.24
        lifts.extend([K.box(lower, m.brass, x, 0.038, t / 2 + 0.0015, 0.05, 0.036, 0.003), K.box(lower, m.brass, x,
            0.024, t / 2 + 0.014, 0.044, 0.005, 0.024), K.box(lower, m.brass, x, 0.03, t / 2 + 0.0275, 0.044, 0.016,
            0.004)])
        handles.append(Obj(anchor=Obj(node=lower, name=f"lower.{"left" if sx < 0 else "right"}", at=[x, 0.0215,
            t / 2 + 0.018], y=[1, 0, 0], z=[0, 0, 1], kind="pull", motion="fixed", arm=0, min=None, max=None,
            radius=0.006, length=0.044, returnTorque=None, handPose="handle_grip"), note=Obj(face=1, sign=0)))
    fuse(K, lower, lifts, f"{text(name)}.lift")
    catchParts = [K.cyl(lower, m.brass, 0, h + 0.006, 0, 0.017, 0.012, 16), K.box(lower, m.brass, 0.02, h + 0.015,
        -0.01, 0.055, 0.006, 0.013), K.egg(lower, m.brass, 0.05, h + 0.015, -0.01, 0.008, 0.008, 0.008, 10)]
    fuse(K, lower, catchParts, f"{text(name)}.fastener")
    slides = [Obj(id="lower", node=lower, home=0.04, y=0.04, z=front, along=[0, 1, 0], min=0, max=travel,
        handles=handles, balanced=True, friction=45, w=w, h=h, d=t, sweep=False), Obj(id="upper", node=upper,
        home=0.04 + clear - h, y=0.04 + clear - h, z=-front, along=[0, -1, 0], min=0, max=min(travel,
        clear - h - 0.072) if glazing.horns else travel, handles=[], balanced=True, friction=45, w=w, h=h, d=t,
        sweep=False)]
    # The upper sash comes down no further than its horns allow; they end on the sill.
    def setSlide(i, v=undefined, *_):
        if v is undefined:
            v = 0
        s = js_at(slides, i)
        if s:
            s.node.position.y = s.home + s.along[1] * clamp(v, 0, s.max)
    def setOpen(v, second=undefined, *_):
        if second is undefined:
            second = 0
        setSlide(0, v)
        setSlide(1, second)
    return finishWindow(ctx, size, Obj(type="sash", slides=slides, api=Obj(setSlide=setSlide, setOpen=setOpen),
        times=recommendedTimes("sashLift"), info=Obj(travel=travel, bars=glazing), anchors=Obj(lower=lower,
        upper=upper)))

def oriel(ctx=undefined, *_):
    K, m, g, n = ctx.K, ctx.m, ctx.g, ctx.n
    size = measure(ctx, Obj(depth=0.14))
    W, H = size.W, size.H
    D = default(ctx.opts.projection, 0.48)
    f = 0.062
    cant = min(D, W * 0.26)
    # Plan of the bay, springing from the outer face of the wall.
    wall = -size.depth / 2
    xo, xi = W / 2 - f / 2, W / 2 - f / 2 - cant * 0.72
    plan = [[-xo, wall - f / 2], [-xi, wall - D], [xi, wall - D], [xo, wall - f / 2]]
    def grow(e, back=undefined, *_):
        if back is undefined:
            back = wall - 0.001
        return [[-xo - e, back], [-xi - e * 0.55, wall - D - e], [xi + e * 0.55, wall - D - e], [xo + e, back]]
    y0 = 0.05
    y1 = H - 0.05
    n(K.extrudePlan(g, m.oak, grow(0.05), 0, y0), "sill")
    n(K.extrudePlan(g, m.oak, grow(0.05), y1, H), "cornice")
    n(moulding(K, g, m.oak, rectPath(-W / 2 + 0.03, W / 2 - 0.03, 0.03, H - 0.03), barProfile(0, 0.03, wall - 0.001,
        min(-wall, 0.06)), Obj(closed=True)), "lining")
    if -wall > 0.06:
        stool(ctx, m.oak, size, 0.06)
    def shrink(u, y):
        # Walks the outline back toward the wall: 0 at the bay, 1 where it dies into the masonry.
        back = wall - 0.002
        return Obj(y=y, points=[[x * (1 - 0.34 * u), z + (back - 0.03 - z) * u] for x, z, *_ in grow(0.03, back)])
    # Carved stone corbel: ovolo, fillet and hollow in turn, each course set back from the one above.
    drop = 0.44
    course = [Obj(y=0, u=0)]
    courses = 4
    for c in range(courses):
        y0c, y1c = -drop * c / courses, -drop * (c + 1) / courses
        u0, u1 = take([power(v, 1.25) * 0.94 for v in [c / courses, (c + 1) / courses]], 2)
        tall = y0c - y1c
        course.extend([Obj(y=y0c - tall * 0.14, u=u0), Obj(y=y0c - tall * 0.16, u=u0 + (u1 - u0) * 0.14)])
        for q in range(1, 6 + 1):
            a = PI / 2 * div(q, 6)
            course.append(Obj(y=y0c - tall * (0.16 + 0.84 * sin(a)), u=u0 + (u1 - u0) * (0.14 + 0.86 * (1 - cos(a)))))
    n(loft(K, g, m.sandstone, [shrink(it.u, it.y) for it in course], Obj(round=True)), "corbel")
    # Leaves on the hollows and a pendant where the courses meet the wall.
    carving = []
    for c in range(courses - 1):
        points = shrink(power((c + 0.62) / courses, 1.25) * 0.94, 0).points
        y = -drop * (c + 0.62) / courses
        a, b = points[1], points[2]
        count = max(2, iround((b[0] - a[0]) / 0.17))
        for i in range(count):
            x = a[0] + (b[0] - a[0]) * (i + 0.5) / count
            for lobe in [-1, 0, 1]:
                o = K.egg(g, m.sandstone, x + lobe * 0.022, y - (0.004 if lobe else -0.006), a[1] + 0.004, 0.019, 0.034,
                    0.02, 10)
                o.rotation.set(-0.55, 0, lobe * -0.5)
                carving.append(o)
    carving.extend([K.egg(g, m.sandstone, 0, -drop - 0.035, wall - 0.054, 0.062, 0.07, 0.048, 14), K.egg(g, m.sandstone,
        0, -drop - 0.1, wall - 0.054, 0.026, 0.034, 0.026, 12)])
    fuse(K, g, carving, f"{text(ctx.name)}.leaf")
    def eave(e, y):
        return Obj(y=y, points=grow(e, wall - 0.002))
    n(loft(K, g, m.slateBoard, [eave(0.075, H), eave(0.09, H + 0.012), eave(0.09, H + 0.034), shrink(0.02, H + 0.05),
        shrink(0.95, H + 0.27), shrink(0.95, H + 0.282)]), "roof")
    for x, z in plan:
        n(K.cylOn(g, m.oak, x, y0, z, f * 0.6, y1 - y0, 8), "post")
    faces = [[plan[0], plan[1], 1], [plan[1], plan[2], max(2, iround((plan[2][0] - plan[1][0]) / 0.38))], [plan[2],
        plan[3], 1]]
    for a, b, lights in faces:
        len_ = math.hypot(b[0] - a[0], b[1] - a[1]) - f * 0.9
        face = K.group(g, (a[0] + b[0]) / 2, y0, (a[1] + b[1]) / 2)
        face.rotation.y = -math.atan2(b[1] - a[1], b[0] - a[0])
        h = y1 - y0
        split = h * 0.66
        n(moulding(K, face, m.oak, rectPath(-len_ / 2 + 0.028, len_ / 2 - 0.028, 0.03, h - 0.03), barProfile(0, 0.028,
            -0.032, 0.032), Obj(closed=True)), "frame")
        n(K.box(face, m.oak, 0, split, 0, len_ - 0.056, 0.042, 0.056), "transom")
        cw = div(len_ - 0.056, lights)
        for i in irange(1, lights):
            n(K.boxOn(face, m.oak, -len_ / 2 + 0.028 + i * cw, 0.03, 0, 0.04, h - 0.06, 0.06), "mullion")
        for i in irange(lights):
            for lo, hi in [[0.03, split - 0.021], [split + 0.021, h - 0.03]]:
                x0 = -len_ / 2 + 0.028 + i * cw + (0.02 if i else 0)
                x1 = -len_ / 2 + 0.028 + (i + 1) * cw - (0.02 if i < lights - 1 else 0)
                rect = [x0, x1, lo, hi]
                pane(ctx, face, rectPath(*rect))
                quarries(ctx, face, rect, Obj(dx=0.075, dy=0.105) if lo < split * 0.5 else Obj(square=True, dx=0.08,
                    dy=0.1))
    return finishWindow(ctx, size, Obj(solids=[solidSpan("bay", -W / 2 - 0.02, W / 2 + 0.02, 0, H, wall - D - 0.06,
        wall - 0.003), solidSpan("lining", -W / 2, W / 2, 0, 0.03, wall, -wall)], info=Obj(projection=D)))

def clerestory(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(arches=True, depth=0.12))
    W, H, head = size.W, size.H, size.head
    d = min(size.depth, 0.14) / 2
    f = 0.05
    paint = m.oak
    path = openingPath(W - 2 * f, H - 2 * f, head, Obj(y0=f))
    n(moulding(K, g, paint, path, OAK_FRAME(f, d)), "frame")
    n(plate(K, g, paint, rectPath(-W / 2, W / 2, 0, f), -d, d + 0.015), "frame")
    spring = H * 0.68 if head == "square" else H - W / 2
    w = W - 2 * f
    n(K.box(g, paint, 0, spring, 0, w, 0.042, 2 * d - 0.024), "transom")
    # Fixed fan or light above, hopper below.
    top = openingPath(w, H - f - spring - 0.021, head, Obj(y0=spring + 0.021, rise=0 if head == "square" else min(H - f
        - spring - 0.021, w / 2) - 1e-4))
    pane(ctx, g, top)
    bars = []
    if head != "square":
        hub = 0.11 * (w / 0.8)
        cy = spring + 0.021
        for i in range(1, 5):
            a = PI * i / 5
            r = min(w / 2, (H - f - cy) / max(0.2, sin(a)))
            bars.append(bar(K, g, paint, [hub * cos(a), cy + hub * sin(a)], [r * 0.995 * cos(a),
                cy + r * 0.975 * sin(a)], 0.017, 0.03))
        bars.append(moulding(K, g, paint, openingPath(2 * hub, hub, "round", Obj(y0=cy, rise=hub - 1e-4,
            segs=16))[1:-1], barProfile(-0.009, 0.018, -0.0152, 0.0152)))
    else:
        for u in [-1 / 6, 1 / 6]:
            bars.append(K.boxOn(g, paint, u * w, spring + 0.021, 0, 0.017, H - f - spring - 0.021, 0.03))
    fuse(K, g, bars, f"{text(name)}.glazingBar")
    h = spring - 0.021 - f - 0.006
    t = 0.036
    leaf = hang(ctx, "hopper", Obj(x=0, y=f + 0.003, z=d - 0.02, w=w - 0.006, h=h, t=t, max=35 * DEG, axis="sill"))
    b = leaf.b
    s = 0.04
    n(moulding(K, b, paint, rectPath(-leaf.w / 2 + s, leaf.w / 2 - s, s, h - s), [[0, -t / 2], [s, -t / 2], [s, t / 2],
        [0.008, t / 2], [0, t / 2 - 0.008]], Obj(closed=True)), "sash")
    pane(ctx, b, rectPath(-leaf.w / 2 + s, leaf.w / 2 - s, s, h - s))
    cols = max(2, iround(leaf.w / 0.3))
    sashBars = []
    for i in range(1, cols):
        sashBars.append(K.boxOn(b, paint, -leaf.w / 2 + s + (leaf.w - 2 * s) * i / cols, s, 0, 0.017, h - 2 * s, 0.028))
    if len(sashBars):
        fuse(K, b, sashBars, f"{text(name)}.glazingBar")
    # Out of arm's reach: the ring takes the hook of a window pole.
    built = ringHandle(K, b, m.brass, name, Obj(x=0, y=h - s / 2, z=t / 2, face=1, r=0.022, tube=0.004, boss=0.017))
    leaf.handles.append(leafHandle(built, Obj(name="hopper.front", motion="fixed")))
    return finishWindow(ctx, size, Obj(type="casement", leaves=[leaf], api=swingSetters([leaf]),
        times=recommendedTimes("casementSwing"), info=Obj(pole=True), anchors=Obj(leaf=leaf.node)))

def picture(ctx=undefined, *_):
    K, m, g, n = ctx.K, ctx.m, ctx.g, ctx.n
    size = measure(ctx, Obj(depth=0.14))
    W, H = size.W, size.H
    d = min(size.depth, 0.16) / 2
    f = 0.058
    inner = rectPath(-W / 2 + f, W / 2 - f, f, H - f)
    # Deep frame, stepped back to a slim bead: the glass lies well behind the wall face.
    n(moulding(K, g, m.walnut, inner, [[0, -d], [f, -d], [f, d], [0.022, d], [0.018, d - 0.006], [0.018, d - 0.036], [0,
        d - 0.054]], Obj(closed=True)), "frame")
    glassZ = -d * 0.35
    floatPane(ctx, g, [-W / 2 + f, W / 2 - f, f, H - f], Obj(z=glassZ, t=0.008, strength=1.15))
    n(moulding(K, g, brightSteel(K), inner, [[-0.011, glassZ + 0.006], [0, glassZ + 0.006], [0, glassZ + 0.021],
        [-0.004, glassZ + 0.021], [-0.011, glassZ + 0.012]], Obj(closed=True)), "bead")
    # The horns stop short of a curtain drawn in front of them.
    stool(ctx, m.walnut, size, d, Obj(t=0.036, out=0.065, horn=0.06))
    return finishWindow(ctx, size, Obj())

def curtainWall(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(depth=0.16))
    W, H = size.W, size.H
    bays = max(2, iround(W / 1.2))
    bay = W / bays
    metal = brightSteel(K)
    mull = 0.052
    spandrel, vent = H * 0.27, H * 0.78
    # Mullions stand proud of the glass on both sides, with a dark gasket line between.
    for i in range(bays + 1):
        x = clamp(-W / 2 + i * bay, -W / 2 + mull / 2, W / 2 - mull / 2)
        n(K.boxOn(g, metal, x, 0, 0.022, mull, H, 0.15), "mullion")
        n(K.boxOn(g, m.rubber, x, 0, -0.055, mull * 0.55, H, 0.008), "gasket")
        n(K.boxOn(g, metal, x, 0, -0.077, mull * 0.8, H, 0.04), "cap")
    leaves = []
    # One top-hung vent, opening outward, stands where its handle comes to hand over the ledge.
    low, high = spandrel + 0.25, spandrel + 0.25 + min(0.7, vent - spandrel - 0.5)
    for i in range(bays):
        x0 = -W / 2 + mull if i == 0 else -W / 2 + i * bay + mull / 2
        x1 = W / 2 - mull if i == bays - 1 else -W / 2 + (i + 1) * bay - mull / 2
        c = (x0 + x1) / 2
        w = x1 - x0
        airy = i == math.floor(bays / 2)
        bars = [0.025, spandrel, *([low, high] if airy else []), vent, H - 0.025]
        for y in bars:
            n(K.box(g, metal, c, y, 0.006, w, 0.05, 0.118), "transom")
        lights = [[bars[j] + 0.025, y - 0.025] for j, y in enumerate(bars[1:])]
        for j, (lo, hi, *_) in enumerate(lights):
            if airy and j == 2:
                continue
            n(moulding(K, g, m.rubber, rectPath(x0, x1, lo, hi), barProfile(-0.009, 0.009, -0.052, -0.028),
                Obj(closed=True)), "gasket")
            if j:
                floatPane(ctx, g, [x0, x1, lo, hi], Obj(t=0.008, z=-0.045, lean=0.16 * (hash01("pane",
                    9 + i if j == len(lights) - 1 else i) - 0.5)))
        n(K.boxOn(g, K.swatch("slate", Obj(roughness=0.4, shaded=True)), c, 0.05, -0.045, w, spandrel - 0.075, 0.024),
            "spandrel")
        if not airy:
            continue
        h = high - low - 0.056
        t = 0.04
        leaf = hang(ctx, "vent", Obj(x=c, y=high - 0.028, z=-0.06, w=w - 0.006, h=h, t=t, max=25 * DEG, toward=-1,
            axis="head"))
        n(moulding(K, leaf.b, metal, rectPath(-leaf.w / 2 + 0.036, leaf.w / 2 - 0.036, 0.036, h - 0.036), barProfile(0,
            0.036, -t / 2, t / 2), Obj(closed=True)), "sash")
        floatPane(ctx, leaf.b, [-leaf.w / 2 + 0.036, leaf.w / 2 - 0.036, 0.036, h - 0.036], Obj(t=0.008, lean=-0.1))
        built = leverHandle(K, leaf.b, metal, name, Obj(x=0.05, y=0.032, z=t / 2, face=1, s=1, length=0.1, reach=0.038))
        leaf.handles.append(leafHandle(built, Obj(name="vent.back", motion="turn", turn=90 * DEG, sign=1,
            returnTorque=0)))
        leaf.latch = Obj(release=80 * DEG, angle=2 * DEG)
        leaves.append(leaf)
    # Ledge over the convector, at sitting height inside the room.
    n(K.roundedSlab(g, m.slateBoard, 0, spandrel + 0.026, 0.185, W, 0.03, 0.2, 0.006), "ledge")
    n(K.boxOn(g, K.swatch("slate", Obj(roughness=0.5)), 0, 0.05, 0.255, W - 0.02, spandrel - 0.023, 0.02), "convector")
    return finishWindow(ctx, size, Obj(type="casement", leaves=leaves, api=swingSetters(leaves),
        times=recommendedTimes("casementLatch", "casementSwing"), solids=[solidSpan("wall", -W / 2, W / 2, 0, H, -0.097,
        0.097), solidSpan("ledge", -W / 2, W / 2, 0, spandrel + 0.056, 0.097, 0.285)], info=Obj(bays=bays),
        anchors=Obj(leaf=leaves[0].node)))

# ── Screens and coverings ────────────────────────────────────────────────────
def shojiWindow(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(depth=0.12))
    W, H = size.W, size.H
    d = min(size.depth, 0.14) / 2
    f = 0.045
    wood = m.pine
    n(moulding(K, g, wood, rectPath(-W / 2 + f, W / 2 - f, f, H - f), barProfile(0, f, -d, d), Obj(closed=True)),
        "frame")
    clear = W - 2 * f
    for z in [-0.032, 0, 0.032]:
        for y in [f, H - f - 0.012]:
            n(K.boxOn(g, wood, 0, y, z, clear, 0.012, 0.007), "groove")
    h = H - 2 * f - 0.008
    w = clear / 2 + 0.014
    travel = clear - w
    def fn(item, i):
        sx, z = take(item, 2)
        node = K.dynamic(g, f"{text(name)}.panel.{text(i)}", sx * (clear / 2 - w / 2), f + 0.004, z)
        shojiPanel(ctx, node, Obj(w=w, h=h, t=0.024, cols=3, rows=max(4, iround(h / 0.13)), material=wood))
        px = sx * (w / 2 - 0.016)
        y = h * 0.42
        n(moulding(K, node, m.bronzeDark, circlePath(px, y, 0.0115, 20), [[-0.004, 0.009], [-0.004, 0.0128], [0.004,
            0.0136], [0.0045, 0.009]], Obj(closed=True)), "recess")
        handles = [Obj(anchor=Obj(node=node, name=f"panel{text(i)}.front", at=[px, y, 0.012], y=[0, 1, 0], z=[0, 0, 1],
            kind="pull", motion="fixed", arm=0, min=None, max=None, radius=0.012, length=0.03, returnTorque=None,
            handPose="handle_grip"), note=Obj(face=1, sign=0))]
        return Obj(id=f"panel{text(i)}", node=node, home=node.position.x, x=node.position.x, y=f + 0.004, z=z,
            along=[-sx, 0, 0], min=0, max=travel, handles=handles, mu=0.3, w=w, h=h, d=0.024, sweep=False)
    slides = map_with([[-1, 0.016], [1, -0.016]], fn)
    def setSlide(i, v=undefined, *_):
        if v is undefined:
            v = 0
        p = js_at(slides, i)
        if p:
            p.node.position.x = p.home + p.along[0] * clamp(v, 0, travel)
    def setOpen(v, second=undefined, *_):
        if second is undefined:
            second = 0
        setSlide(0, v)
        setSlide(1, second)
    return finishWindow(ctx, size, Obj(type="sliding", slides=slides, api=Obj(setSlide=setSlide, setOpen=setOpen),
        times=recommendedTimes("slideDoor"), info=Obj(travel=travel), anchors=Obj(leaf=slides[0].node,
        leafRight=slides[1].node)))

# Turned lattice: spindles both ways with a bead at every crossing. Beads are nearly as wide as
# the gaps, so from across a room the screen reads as a surface and throws a net of light.
# `figure(x, y)` marks openings that are closed with a further bead, which draws a darker device
# in the screen, as Cairene turners did. Low-sided beads keep a panel near ten thousand triangles.
def turnery(ctx, parent, w, y0, y1, pitch, opts=undefined):
    opts = default(opts, Obj())
    figure = opts.figure
    if figure is undefined:
        figure = None
    K, m, name = ctx.K, ctx.m, ctx.name
    nx = max(2, iround(div(w, pitch)))
    ny = max(2, iround(div(y1 - y0, pitch)))
    px, py = w / nx, (y1 - y0) / ny
    def at(i=undefined, j=undefined, *_):
        return [-w / 2 + (i + 0.5) * px, y0 + (j + 0.5) * py]
    parts = []
    def bead(x, y, r):
        o = K.solid(K.mesh(parent, K.T.SphereGeometry(r, 6, 4), m.walnut, x, y, 0))
        parts.append(o)
    for i in range(nx):
        parts.append(K.cylOn(parent, m.walnut, at(i, 0)[0], y0 - 0.004, 0, pitch * 0.13, y1 - y0 + 0.008, 5))
    for j in range(ny):
        parts.append(K.rod(parent, m.walnut, [-w / 2 - 0.004, at(0, j)[1], 0], [w / 2 + 0.004, at(0, j)[1], 0],
            pitch * 0.13, 5))
    for i in range(nx):
        for j in range(ny):
            x, y = take(at(i, j), 2)
            bead(x, y, pitch * 0.33)
            cx, cy = x + px / 2, y + py / 2
            if figure and i < nx - 1 and j < ny - 1 and figure(cx, cy):
                bead(cx, cy, pitch * 0.42)
    return fuse(K, parent, parts, f"{text(name)}.turnery")

def mashrabiya(ctx, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(depth=0.1))
    W, H = size.W, size.H
    D = default(ctx.opts.projection, 0.33)
    wood = m.walnut
    post = 0.042
    wall = -size.depth / 2
    back = wall - D
    levels = [H * 0.24, H * 0.72]
    for x in [-1, 1]:
        for z in [back + post / 2, wall - post / 2]:
            n(K.boxOn(g, wood, x * (W / 2 - post / 2), 0, z, post, H, post), "post")
    n(moulding(K, g, wood, rectPath(-W / 2 + post, W / 2 - post, post, H - post), barProfile(0, post, wall - 0.001,
        -wall), Obj(closed=True)), "lining")
    # Head, foot and rails go round the three outer sides.
    def ring(y0=undefined, y1=undefined, e=undefined, part=undefined, *_):
        return n(K.extrudePlan(g, wood, [[-W / 2 - e, back - e], [W / 2 + e, back - e], [W / 2 + e, wall - 0.002],
            [-W / 2 - e, wall - 0.002]], y0, y1), part)
    ring(0, 0.032, 0.012, "foot")
    ring(-0.04, 0, -0.03, "corbel")
    ring(-0.08, -0.04, -0.09, "corbel")
    ring(H - 0.035, H, 0.014, "head")
    ring(H, H + 0.03, 0.045, "cornice")
    ring(H + 0.03, H + 0.05, 0.02, "cornice")
    crest = []
    teeth = iround(W / 0.075)
    for i in range(teeth):
        crest.append(plate(K, g, wood, openingPath(0.05, 0.075, "pointed", Obj(y0=0, segs=10)), back - 0.044,
            back - 0.028, Obj(x=-W / 2 + div((i + 0.5) * W, teeth), y=H + 0.028)))
    fuse(K, g, crest, f"{text(name)}.crest")
    sides = [[0, back + post / 2, W - 2 * post, 0], [-(W / 2 - post / 2), (back + wall) / 2, D - 2 * post, PI / 2],
        [W / 2 - post / 2, (back + wall) / 2, D - 2 * post, PI / 2]]
    hatchW = min(0.34, (W - 2 * post) * 0.46)
    leaf = None
    for i, (x, z, w, yaw, *_) in enumerate(sides):
        f = K.group(g, x, 0, z)
        f.rotation.y = yaw
        for y in levels:
            n(K.box(f, wood, 0, y, 0, w, 0.03, 0.034), "rail")
        # Foot: solid panels under small arches.
        arches = max(1, iround(w / 0.17))
        n(K.boxOn(f, wood, 0, 0.032, 0, w, levels[0] - 0.047, 0.012), "apron")
        for k in range(arches):
            n(moulding(K, f, wood, openingPath(w / arches * 0.7, levels[0] - 0.1, "pointed", Obj(y0=0.055, segs=12)),
                barProfile(0, 0.012, -0.012, 0.012), Obj(x=-w / 2 + (k + 0.5) * w / arches)), "arch")
        # Middle: fine turnery, with the hatch in the front.
        if i > 0:
            turnery(ctx, f, w, levels[0] + 0.015, levels[1] - 0.015, 0.027)
        else:
            sidesW = (w - hatchW) / 2 - 0.022
            for sx in [-1, 1]:
                sub = K.group(f, sx * (hatchW / 2 + 0.022 + sidesW / 2), 0, 0)
                turnery(ctx, sub, sidesW, levels[0] + 0.015, levels[1] - 0.015, 0.027)
                n(K.boxOn(f, wood, sx * (hatchW / 2 + 0.011), levels[0] + 0.015, 0, 0.022, levels[1] - levels[0] - 0.03,
                    0.034), "rail")
            h = levels[1] - levels[0] - 0.036
            t = 0.028
            leaf = hang(ctx, "hatch", Obj(x=0, y=levels[1] - 0.018, z=z - 0.018, w=hatchW - 0.006, h=h, t=t,
                max=70 * DEG, toward=-1, axis="head"))
            n(moulding(K, leaf.b, wood, rectPath(-leaf.w / 2 + 0.03, leaf.w / 2 - 0.03, 0.03, h - 0.03), barProfile(0,
                0.03, -t / 2, t / 2), Obj(closed=True)), "hatchFrame")
            turnery(ctx, leaf.b, leaf.w - 0.06, 0.03, h - 0.03, 0.025)
            built = knobHandle(K, leaf.b, m.bronzeDark, name, Obj(x=0, y=0.021, z=t / 2, face=1, r=0.011, reach=0.024))
            leaf.handles.append(leafHandle(built, Obj(name="hatch.back", motion="fixed")))
        # Upper panel: an eight-pointed star, open at its heart, between two lozenges.
        mid = (levels[1] + H - 0.02) / 2
        tall = H - 0.05 - levels[1]
        def star(x=undefined, y=undefined, *_, mid=mid, tall=tall, w=w):
            u, v = abs(x), abs(y - mid)
            q = tall * 0.31
            hollow = max(u, v) < q * 0.42
            return not hollow and (max(u, v) < q or u + v < q * 1.414) or abs(u - w * 0.37) + v < tall * 0.2
        turnery(ctx, f, w, levels[1] + 0.015, H - 0.035, 0.024, Obj(figure=None if i else star))
    return finishWindow(ctx, size, Obj(type="casement", leaves=[leaf], api=swingSetters([leaf]),
        times=recommendedTimes("cabinetDoor"), info=Obj(projection=D), anchors=Obj(leaf=leaf.node),
        solids=[solidSpan("box", -W / 2, W / 2, -0.08, H + 0.05, back - 0.05, wall - 0.003), solidSpan("lining", -W / 2,
        W / 2, 0, 0.03, wall, -wall)]))

def shutters(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(depth=0.1))
    W, H = size.W, size.H
    paint = K.swatch(ctx.opts.finish or "slate", Obj(roughness=0.66))
    # Hung flush with the wall face whatever the wall's depth, or the leaves could not fold back.
    d = size.depth / 2
    f = 0.03
    n(moulding(K, g, m.oak, rectPath(-W / 2 + f, W / 2 - f, f, H - f), barProfile(0, f, d - min(size.depth, 0.12), d),
        Obj(closed=True)), "lining")
    t = 0.034
    w = (W - 2 * f - 0.009) / 2
    h = H - 2 * f - 0.008
    def fn(s):
        leaf = hang(ctx, "left" if s > 0 else "right", Obj(s=s, x=-s * (W / 2 - f - 0.003), z=d, w=w, h=h, t=t,
            max=172 * DEG, y0=f + 0.004))
        b = leaf.b
        stile = 0.052
        rails = [[0, 0.09], [h * 0.46, h * 0.46 + 0.062], [h - 0.062, h]]
        for sx in [-1, 1]:
            n(K.boxOn(b, paint, sx * (w - stile) / 2, 0, 0, stile, h, t), "stile")
        for y0, y1 in rails:
            n(K.boxOn(b, paint, 0, y0, 0, w - 2 * stile, y1 - y0, t), "rail")
        slats = []
        for r in range(2):
            y0, y1 = rails[r][1], rails[r + 1][0]
            count = iround((y1 - y0) / 0.036)
            for i in range(count):
                o = K.box(b, paint, 0, y0 + div((i + 0.5) * (y1 - y0), count), 0, w - 2 * stile + 0.004, 0.0075, 0.043)
                o.rotation.x = 42 * DEG
                slats.append(o)
        fuse(K, b, slats, f"{text(name)}.louvre")
        for y in [0.16, h - 0.16]:
            n(K.box(b, m.castIron, -s * (w / 2 - 0.075), y, t / 2 + 0.002, 0.15, 0.024, 0.004), "strap")
            n(K.cyl(leaf.node, m.castIron, 0, y, 0.003, 0.0085, 0.05, 12), "pintle")
        if s > 0:
            n(K.boxOn(b, paint, w / 2, 0.002, -t / 2 - 0.004, 0.026, h - 0.004, 0.008), "astragal")
        bothFaces(leaf, lambda face, z: ringHandle(K, b, m.castIron, name, Obj(x=s * (w / 2 - 0.026),
            y=h * 0.46 + 0.045, z=z - (0.008 if face < 0 and s > 0 else 0), face=face, r=0.018, tube=0.0034,
            boss=0.013)), Obj(motion="fixed"))
        return leaf
    leaves = [fn(v) for v in [1, -1]]
    return finishWindow(ctx, size, Obj(type="shutters", leaves=leaves, api=swingSetters(leaves),
        times=recommendedTimes("casementSwing"), info=Obj(maxAngle=172 * DEG), anchors=Obj(leaf=leaves[0].node,
        leafRight=leaves[1].node)))

def drapes(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(depth=0.12))
    W, H = size.W, size.H
    # Far enough from the wall to fall clear of an interior sill.
    wallZ = size.depth / 2 if ctx.opts.opening else 0
    out = wallZ + 0.17
    over = 0.16 if ctx.opts.opening else 0
    span = W + 2 * over
    railY = H + (0.12 if ctx.opts.opening else -0.03)
    top = railY - 0.034
    # To just above the floor, which lies a sill's height below the opening.
    drop = top + default(get(ctx.opts.opening, "sill"), 0) - 0.02 if nil(ctx.opts.drop) else ctx.opts.drop
    n(K.rod(g, m.brass, [-span / 2 - 0.07, railY, out], [span / 2 + 0.07, railY, out], 0.013, 16), "rail")
    for sx in [-1, 1]:
        n(K.egg(g, m.brass, sx * (span / 2 + 0.09), railY, out, 0.028, 0.026, 0.026, 16), "finial")
        n(K.rod(g, m.brass, [sx * (span / 2 + 0.03), railY, wallZ], [sx * (span / 2 + 0.03), railY, out], 0.009, 10),
            "bracket")
    w = span / 2
    folds = max(4, iround(w / 0.13))
    rings = folds + 1
    travel = w * 0.8
    cloth = js_at(m, ctx.opts.cloth) or m.linen
    slides = []
    # Closed halves lap over each other, so no thread of light shows between them.
    lap = 0.025
    def fn(s, i):
        # The half hangs from its outer end and keeps its cloth however far it is drawn.
        node = K.dynamic(g, f"{text(name)}.half.{text(i)}", -s * w, top, out + 0.004 * s)
        # Air from the room presses the folds no further back than the sill board they hang before.
        cloths = createDrape(K, node, cloth, Obj(w=w + lap, drop=drop, s=s, folds=folds, areal=default(ctx.opts.areal,
            0.3), back=0.01, seed=1 + i * 2.1))
        n(cloths.mesh, "cloth")
        own = []
        for r in range(rings):
            hook = K.dynamic(g, f"{text(name)}.ring.{text(i)}", 0, railY, out)
            # Each ring rides on the rail and grips the heading between two folds with a clip.
            n(K.ring(hook, m.brass, 0, -0.0046, 0, 0.02, 0.0024, 20, 6), "ring").rotation.set(0, PI / 2, 0)
            n(K.roundedBox(hook, m.brass, 0, -0.0335, 0, 0.007, 0.017, 0.011, Obj(radius=0.002, segments=2)), "clip")
            own.append(hook)
        return Obj(node=node, own=own, cloths=cloths, edge=K.dynamic(g, f"{text(name)}.edge.{text(i)}", 0, 0, out), s=s)
    halves = map_with([1, -1], fn)
    y = min(railY - 0.35, 1.35 - default(ctx.opts.opening.sill, 0) if ctx.opts.opening else 1.35)
    tip = [0, 0, 0]
    # The hand holds the free edge, which the air moves with the rest of the cloth.
    def settle(half=undefined, *_):
        half.cloths.edge(y - top, tip)
        half.edge.position.set(-half.s * w + tip[0], 0, out + 0.004 * half.s + tip[2])
    def setSlide(i, v=undefined, *_):
        if v is undefined:
            v = 0
        half = js_at(halves, i)
        if not half:
            return
        half.cloths.shape(w + lap - clamp(v, 0, travel))
        for r in range(rings):
            half.own[r].position.x = -half.s * w + half.cloths.ring(r)
        settle(half)
    def setOpen(v, second=undefined, *_):
        if second is undefined:
            second = v
        setSlide(0, v)
        setSlide(1, second)
    def setWind(t, airAt=undefined, *_):
        if airAt is undefined:
            airAt = None
        for i in range(len(halves)):
            halves[i].cloths.air(t, airAt)
            settle(halves[i])
    for i, half in enumerate(halves):
        slides.append(Obj(id="right" if i else "left", node=half.node, x=0, y=top, z=out, along=[-half.s, 0, 0], min=0,
            max=travel, mu=0.25, w=w, h=drop, d=0.1, sweep=False, handles=[Obj(anchor=Obj(node=half.edge,
            name="right.edge" if i else "left.edge", at=[-half.s * 0.012, y, 0], y=[0, 1, 0], z=[0, 0, 1], kind="pull",
            motion="fixed", arm=0, min=None, max=None, radius=0.03, length=0.1, returnTorque=None,
            handPose="handle_grip"), note=Obj(face=1, sign=0))]))
    setOpen(0)
    return finishWindow(ctx, size, Obj(type="curtain", slides=slides, api=Obj(setSlide=setSlide, setOpen=setOpen,
        setWind=setWind), times=recommendedTimes("curtainSweep"), info=Obj(travel=travel, drop=drop),
        anchors=Obj(left=halves[0].node, right=halves[1].node), solids=[solidSpan("rail", -span / 2 - 0.1,
        span / 2 + 0.1, railY - 0.03, railY + 0.03, out - 0.03, out + 0.03)]))

BUILDERS = Obj({"window.lancet": lancet, "window.rose": rose, "window.mullioned_casement": mullioned,
    "window.oriel": oriel, "window.jali": jali, "window.georgian_sash": sashWindow, "window.victorian_sash": sashWindow,
    "window.mashrabiya": mashrabiya, "window.clerestory": clerestory, "window.shoji_screen": shojiWindow,
    "window.shutters": shutters, "window.picture": picture, "window.curtain_wall": curtainWall,
    "window.curtain": drapes})
ARCHED = freeze_data(["window.lancet", "window.clerestory"])

def createWindow(K, parent, opts=undefined, *_):
    """Window of the catalog, by `variant` id (`'window.georgian_sash'` or `'georgian_sash'`).
    Options: `name`, `x`, `y`, `z`, `yaw`, `width`, `height`, `opening`, `head` for the two types
    with arched heads, `diameter` for the rose, `projection` for bays, `finish`, `cloth`, `drop`,
    `clearance: false` to leave out the swept volumes.
    """
    if opts is undefined:
        opts = Obj()
    id = (opts.variant if includes(opts.variant, ".")
        else f"window.{text(opts.variant)}") if truthy(opts.variant) else "window.georgian_sash"
    build = BUILDERS[id] if has_own(BUILDERS, id) else None
    if not build:
        raise RangeError(f"createWindow: unknown variant \"{text(opts.variant)}\" (expected one of {join(keys(BUILDERS), ", ")})")
    return build(begin(K, parent, opts, "Window", WINDOW_VARIANTS[id]))

WINDOW_CATALOG = freeze_data(Obj(createWindow=createWindow))

# Citations for the window rows beyond the shared registry.
WINDOW_SOURCES = freeze_data(merge(OPERATION_SOURCES,
    VAM7321="Victoria and Albert Museum, record O7321, leaded stained glass panel, England, about 1220-70 (7.0 kg framed)",
    NDROSE="Friends of Notre-Dame de Paris, Rose windows (diameters of the transept roses, about 1260)",
    VAM1247653="Victoria and Albert Museum, record O1247653, leaded oak casement, France, 1575-1625",
    MET1457="The Metropolitan Museum of Art, object 1457, leaded casement, New England, 1600-1700",
    VAM39115="Victoria and Albert Museum, record O39115, oak house front with oriel, London, 1600",
    VAM8165="Victoria and Albert Museum, record O8165, stained glass oriel, England, about 1895",
    HULL="Hull City Council, The conservation and renewal of timber windows (glazing bar widths by date)",
    MET445978="The Metropolitan Museum of Art, object 445978, projecting mashrabiya, Egypt, 18th-19th century",
    MET445979="The Metropolitan Museum of Art, object 445979, mashrabiya screen, Egypt, 18th century",
    MET453241="The Metropolitan Museum of Art, object 453241, pierced marble jali, India, early 17th century (96.6 kg)",
    AAMA101="AAMA/NWWDA 101/I.S. 2-97 (1997), Voluntary specifications for windows (operating force)",
    TANIHATA="Tanihata Co., Kumiko basic specifications (lath and frame sizes)"))

def lightSize(w, h, basis, src, sill, fits, extra=undefined):
    if extra is undefined:
        extra = Obj()
    return merge(Obj(w=w, h=h, basis=basis, src=src, sill=sill, fits=fits), extra)
STAINED = Obj(potMetal=Obj(material="sodaGlass"))
# Cames are H-sections and iron casements slim angles, both drawn as full bars.
LEAD = Obj(came=Obj(material="lead", fill=0.35), casement=Obj(material="wroughtIron", fill=0.45))

# `dims` and `mass` describe the built object with its frame. `light` keeps the researched
# opening: its size, the usual sill height and the sizes the type is made in.
WINDOW_VARIANTS = defineVariants([designRow(Obj(id="window.lancet", family="window", form="stone",
    label="Lancet with stained medallions", factory="createWindow", options=Obj(variant="window.lancet"), eraStart=1180,
    eraEnd=1300, culture=["english", "french"], style="early_gothic", size=[0.62, 0.2, 1.914], kg=116, range=Obj(w=[0.4,
    1.3], d=[0.12, 0.45], h=[0.9, 4]), materials=["sandstone", "sodaGlass", "lead", "castIron"], src=["VAM7321",
    "DESIGN"], light=lightSize(0.62, 1.9, "est", "VAM7321", 1.1, Obj(w=[0.45, 1.2], h=[0.95, 3.8]),
    Obj(head="pointed")), body=Obj(material=STAINED, mesh=LEAD))), designRow(Obj(id="window.rose", family="window",
    form="stone", label="Rose window of twelve petals", factory="createWindow", options=Obj(variant="window.rose"),
    eraStart=1200, eraEnd=1500, culture=["french", "european"], style="rayonnant", status="reconstruction", size=[2.6,
    0.3, 2.6], kg=982, range=Obj(w=[1.4, 13], d=[0.15, 0.8], h=[1.4, 13]), materials=["sandstone", "sodaGlass"],
    src=["NDROSE", "DESIGN"], note="Built at room scale; the transept roses it follows are almost 13 m across.",
    light=lightSize(2.6, 2.6, "est", "NDROSE", 2.2, Obj(w=[1.4, 13], h=[1.4, 13])), body=Obj(material=STAINED,
    mesh=LEAD))), designRow(Obj(id="window.mullioned_casement", family="window", form="casement",
    label="Mullioned oak window with leaded casements", factory="createWindow",
    options=Obj(variant="window.mullioned_casement"), eraStart=1550, eraEnd=1700, culture=["english", "french",
    "american"], style="vernacular", size=[1.4, 0.185, 1.07], kg=59.6, range=Obj(w=[0.9, 1.6], d=[0.09, 0.34], h=[0.7,
    1.9]), materials=["oak", "wroughtIron", "sodaGlass", "lead"], src=["VAM1247653", "MET1457", "DESIGN"],
    light=lightSize(1.32, 1.07, "est", "VAM1247653", 0.95, Obj(w=[0.9, 1.5], h=[0.7, 1.8])), body=Obj(mesh=LEAD))),
    designRow(Obj({"id": "window.oriel", "family": "window", "form": "glazed", "label": "Canted oak oriel",
    "factory": "createWindow", "options": Obj(variant="window.oriel"), "eraStart": 1500, "eraEnd": 1900,
    "culture": ["english"], "style": "tudor", "size": [1.818, 0.765, 2.506], "kg": 472, "status": "reconstruction",
    "range": Obj(w=[1.2, 2.9], d=[0.35, 1.1], h=[1.5, 3.2]), "form": None, "materials": ["oak", "sandstone",
    "slateStone", "sodaGlass", "lead"], "src": ["VAM39115", "VAM8165", "DESIGN"], "light": lightSize(1.7, 1.65, "est",
    "VAM8165", 0.8, Obj(w=[1.1, 2.6], h=[1.1, 2.4])), "body": Obj(mesh=merge(LEAD, roof=Obj(material="pine", fill=0.8),
    corbel=Obj(material="sandstone", fill=0.7)))})), designRow(Obj(id="window.jali", family="window", form="stone",
    label="Pierced marble screen", factory="createWindow", options=Obj(variant="window.jali"), eraStart=1560,
    eraEnd=1750, culture=["indian", "mughal"], style="mughal", size=[0.673, 0.07, 1.23], kg=99.5, range=Obj(w=[0.45,
    1.4], d=[0.05, 0.1], h=[0.6, 2.2]), materials=["marble"], src=["MET453241", "DESIGN"], light=lightSize(0.673, 1.23,
    "rec", "MET453241", 0.9, Obj(w=[0.45, 1.3], h=[0.6, 2.1]), Obj(mass=Obj(value=96.6, basis="rec",
    src="MET453241"))))), designRow(Obj(id="window.georgian_sash", family="window", form="sash",
    label="Six-over-six sash", factory="createWindow", options=Obj(variant="window.georgian_sash"), eraStart=1700,
    eraEnd=1840, culture=["british", "american"], style="georgian", size=[1.08, 0.25, 1.75], kg=34, range=Obj(w=[0.8,
    1.5], d=[0.15, 0.34], h=[1.1, 2.6]), materials=["pine", "sodaGlass", "brass"], src=["HULL", "AAMA101", "DESIGN"],
    light=lightSize(1, 1.75, "est", "HULL", 0.75, Obj(w=[0.75, 1.4], h=[1.1, 2.5]), Obj(glazing=Obj(cols=3, rows=2,
    bar=0.022, horns=False))), body=Obj(material=Obj({"swatch.ivory": Obj(material="pine")})))),
    designRow(Obj(id="window.victorian_sash", family="window", form="sash", label="Two-over-two sash with horns",
    factory="createWindow", options=Obj(variant="window.victorian_sash"), eraStart=1840, eraEnd=1910,
    culture=["british", "american"], style="victorian", size=[1.08, 0.25, 1.9], kg=35.6, range=Obj(w=[0.8, 1.5],
    d=[0.15, 0.34], h=[1.1, 2.6]), materials=["pine", "sodaGlass", "brass"], src=["HULL", "AAMA101", "DESIGN"],
    light=lightSize(1, 1.9, "est", "HULL", 0.6, Obj(w=[0.75, 1.4], h=[1.1, 2.5]), Obj(glazing=Obj(cols=2, rows=1,
    bar=0.024, horns=True))), body=Obj(material=Obj({"swatch.ivory": Obj(material="pine")})))),
    designRow(Obj(id="window.mashrabiya", family="window", form="lattice", label="Projecting mashrabiya with a hatch",
    factory="createWindow", options=Obj(variant="window.mashrabiya"), eraStart=1500, eraEnd=1900, culture=["egyptian",
    "ottoman"], style="cairene", size=[0.877, 0.475, 1.402], kg=62.3, range=Obj(w=[0.6, 1.8], d=[0.3, 0.6], h=[0.9,
    2.4]), materials=["beech", "bronze"], src=["MET445978", "MET445979", "DESIGN"], light=lightSize(0.787, 1.219, "rec",
    "MET445978", 0.9, Obj(w=[0.6, 1.6], h=[0.9, 2.2])), body=Obj(material=Obj(walnut=Obj(material="beech"))))),
    designRow(Obj(id="window.clerestory", family="window", form="glazed", label="Clerestory light with a hopper",
    factory="createWindow", options=Obj(variant="window.clerestory"), eraStart=1860, eraEnd=1940, culture=["british",
    "american", "european"], style="institutional", size=[0.9, 0.135, 1.2], kg=28.3, range=Obj(w=[0.5, 1.8], d=[0.09,
    0.3], h=[0.7, 2.2]), materials=["oak", "sodaGlass", "brass"], src=["DESIGN"], light=lightSize(0.9, 1.2, "est",
    "DESIGN", 2.2, Obj(w=[0.55, 1.7], h=[0.75, 2.1]), Obj(head="round")))), designRow(Obj(id="window.shoji_screen",
    family="window", label="Sliding shoji window", factory="createWindow", options=Obj(variant="window.shoji_screen"),
    eraStart=1400, eraEnd=None, culture=["japanese"], style="sukiya", size=[1.6, 0.12, 1.05], kg=12.5, range=Obj(w=[0.9,
    2.6], d=[0.08, 0.3], h=[0.6, 1.8]), materials=["cedar", "paper", "bronze"], src=["TANIHATA", "DESIGN"],
    light=lightSize(1.6, 1.05, "est", "TANIHATA", 0.45, Obj(w=[0.9, 2.5], h=[0.6, 1.7])),
    body=Obj(material=Obj(pine=Obj(material="cedar"), shojiPaper=Obj(material="paper", fill=0.15))))),
    designRow(Obj(id="window.shutters", family="window", form="casement", label="Pair of louvred shutters",
    factory="createWindow", options=Obj(variant="window.shutters"), eraStart=1750, eraEnd=None, culture=["french",
    "italian", "mediterranean"], style="louvred", size=[1, 0.13, 1.4], kg=19.7, range=Obj(w=[0.6, 1.5], d=[0.08, 0.32],
    h=[0.7, 2.5]), materials=["pine", "oak", "castIron"], src=["DESIGN"], light=lightSize(1, 1.4, "est", "DESIGN", 0.9,
    Obj(w=[0.6, 1.5], h=[0.7, 2.4])), body=Obj(material=Obj({"swatch.slate": Obj(material="pine"),
    "swatch.umber": Obj(material="pine"), "swatch.ivory": Obj(material="pine"),
    "swatch.accent": Obj(material="pine")})))), designRow(Obj(id="window.picture", family="window", form="glazed",
    label="Picture window", factory="createWindow", options=Obj(variant="window.picture"), eraStart=1935, eraEnd=None,
    culture=["american", "international"], style="mid_century", size=[2.52, 0.28, 1.5], kg=114, range=Obj(w=[1, 4],
    d=[0.1, 0.36], h=[0.9, 2.8]), materials=["walnut", "sodaGlass", "stainlessSteel"], src=["DESIGN"],
    light=lightSize(2.4, 1.5, "est", "DESIGN", 0.7, Obj(w=[1, 3.8], h=[0.9, 2.7])),
    body=Obj(material=Obj(glassEdge=Obj(material="sodaGlass"))))), designRow(Obj(id="window.curtain_wall",
    family="window", label="Curtain-wall bays with a vent", factory="createWindow",
    options=Obj(variant="window.curtain_wall"), eraStart=1950, eraEnd=None, culture=["american", "international"],
    style="international", size=[3.6, 0.382, 3], kg=343, range=Obj(w=[2, 6], d=[0.3, 0.5], h=[2.2, 4.5]),
    materials=["aluminium", "sodaGlass", "rubber", "slateStone"], src=["DESIGN"], light=lightSize(3.6, 3, "est",
    "DESIGN", 0, Obj(w=[2, 6], h=[2.2, 4.5])), body=Obj(material=Obj({"stainlessSteel": Obj(material="aluminium",
    fill=0.22), "swatch.slate": Obj(material="aluminium", fill=0.3), "slateBoard": Obj(fill=0.5),
    "glassEdge": Obj(material="sodaGlass")})))), designRow(Obj(id="window.curtain", family="window",
    label="Pair of curtains on a brass rail", factory="createWindow", options=Obj(variant="window.curtain"),
    eraStart=1800, eraEnd=None, culture=["european", "american"], style="domestic", size=[1.935, 0.214, 2.176], kg=7.84,
    range=Obj(w=[1, 4.4], d=[0.05, 0.4], h=[0.9, 3.4]), materials=["linen", "brass"], src=["DESIGN"],
    light=lightSize(1.7, 2.2, "est", "DESIGN", 0, Obj(w=[0.7, 3.6], h=[0.8, 3.2])),
    body=Obj(mesh=Obj(cloth=Obj(material="linen", fill=0.32), rail=Obj(fill=0.35)))))], Obj(sources=WINDOW_SOURCES))
