# SPDX-License-Identifier: MIT
# Translated from src/library/doors.js. Do not edit.
"""NEngine Door Catalog — 14 operable doors from the fourteenth century to the present, with two
small relatives, a cabinet and a chest of drawers

`createDoor(K, parent, { variant })` builds a leaf or pair in its frame, floor at y = 0, centred
on x = 0 with the wall's middle at z = 0. Leaves open toward +Z unless the type opens the other
way; `hinge: 'right'` mirrors a single leaf. Pass `opening` (see `fitOpening`) to size the door
to a hole in a wall. `userData.api` holds the setters: `setOpen(rad)` for every leaf,
`setLeaf(i, rad)`, `setHandle(rad)` from rest to `latch.release`, `setSlide(m)`,
`setTurn(rad)`. `userData.info.operation` tells a character how to work it (`openings.js`).
"""
import math
from ..js import (Obj, RangeError, at as js_at, default, div, fields as js_fields, filter_with, fixed, freeze_data, get,
    has_own, includes, irange, iround, is_integer, join, keys, length, map_with, merge, nil, push, rem, reverse, same,
    sign, take, text, truthy, undefined)
from ..validation.spatial_tags import tagSurface
from ..core.math import hash01
from ..kinematics.leaf_dynamics import OPERATION_SOURCES
from .common import solidSpan
from .physical import closerFor, defineVariants, designRow
from .joinery import (bar, barProfile, brightSteel, buttHinges, circlePath, clipPolygon, fieldedPanel, fuse, keyhole,
    knobHandle, leverHandle, moulding, openingPath, openingTop, plate, rectPath, ringHandle, starPath, strapHinge,
    tubePull)
from .openings import (UNDER, begin, bothFaces, finishOpening, hang, leafHandle, recommendedTimes, swingSetters)

PI = math.pi
DEG = PI / 180
sin = math.sin
cos = math.cos

def clamp(v, lo=undefined, hi=undefined):
    return lo if v < lo else hi if v > hi else v

SWING = recommendedTimes("handleTurn", "unlatchLag", "swingOpen", "pullOpen", "handleReturn", "passThrough",
    "closeBrisk", "closeTrailing", "pushEntry", "pullExit")
KNOB = recommendedTimes("knobTurn", "unlatchLag", "swingOpen", "pullOpen", "handleReturn", "passThrough", "closeBrisk",
    "closeTrailing", "pushEntry", "pullExit")
CLOSER = recommendedTimes("handleTurn", "unlatchLag", "swingOpen", "pullOpen", "handleReturn", "passThrough",
    "closerSweep", "pushEntry", "pullExit")
SLIDE = recommendedTimes("slideDoor")

# ── Shared construction ──────────────────────────────────────────────────────
# Clear opening and leaf size. A hole in a wall fixes the frame and the leaf follows; without
# one the leaf's recorded size fixes the frame. `head` is the shape the leaf itself takes; a
# round-headed hole over a square leaf keeps the arch for a lunette above a transom.
def measure(ctx, opts_2=undefined, *_):
    lining, gap, leaves, shapes, depth, transom = js_fields(opts_2, lining=undefined, gap=0.003, leaves=1, shapes=False,
        depth=0.13, transom=0.07)
    row, opts, name = ctx.row, ctx.opts, ctx.name
    hole = opts.opening
    W = undefined
    H = undefined
    head = "square"
    lunette = None
    if hole:
        W = hole.w
        H = hole.h
        if hole.arch != "square":
            if shapes:
                head = hole.arch
            else:
                lunette = Obj(w=W, rise=W / 2)
                H = H - W / 2 + lining - transom
    else:
        if shapes:
            head = default(row.leaf.head if nil(opts.head) else opts.head, "square")
        W = leaves * (row.leaf.w if nil(opts.leafWidth) else opts.leafWidth) + (leaves + 1) * gap + 2 * lining
        H = (row.leaf.h if nil(opts.leafHeight) else opts.leafHeight) + UNDER + gap + lining
    w = div(W - 2 * lining - (leaves + 1) * gap, leaves)
    h = H - lining - gap - UNDER
    fits = row.leaf.fits
    for v, range_, what in [[w, fits.w, "wide"], [h, fits.h, "high"]]:
        if v < range_[0] - 1e-6 or v > range_[1] + 1e-6:
            raise RangeError(f"createDoor {text(name)}: {text(row.id)} would need a leaf {fixed(v, 3)} m {text(what)}; it is made from {text(range_[0])} to {text(range_[1])} m")
    return Obj(W=W, H=H, w=w, h=h, gap=gap, lining=lining, head=head, lunette=lunette, clear=W - 2 * lining,
        clearH=H - lining, depth=default(opts.wallDepth if nil(got := get(hole, "depth")) else got, depth))

def casing(ctx, size, opts):
    """Lining, stop bead and architraves as mitred sections carried round the opening."""
    material, architrave, stop, front, back, profile = js_fields(opts, material=undefined, architrave=None, stop=None,
        front=True, back=True, profile=None)
    K, g, n = ctx.K, ctx.g, ctx.n
    clear, clearH, lining, head, depth = size.clear, size.clearH, size.lining, size.head, size.depth
    d = depth / 2
    path = openingPath(clear, clearH, head)
    n(moulding(K, g, material, path, profile or barProfile(0, lining, -d, d)), "lining")
    if truthy(stop):
        n(moulding(K, g, material, path, barProfile(-0.013, 0.013, stop[0], stop[1])), "stop")
    if architrave:
        section, skin = js_fields(architrave, section=undefined, material=material)
        reveal = default(architrave.reveal, 0.006)
        if front:
            n(moulding(K, g, skin, path, [[o + reveal, d + z] for o, z, *_ in section]), "architrave")
        if back:
            n(moulding(K, g, skin, path, [[o + reveal, -d - z] for o, z, *_ in section]), "architrave")
    wide = clear / 2
    edge = lining + (max([0, *[p[0] for p in architrave.section]]) - lining + 0.006 if architrave else 0)
    # Collision boxes stop at the lining: a face architrave lies on the wall, not in it.
    box = max(lining, 0.02)
    spring = clearH if head == "square" else clearH - clear / 2
    return Obj(edge=edge, solids=[solidSpan("jambLeft", -wide - box, -wide, 0, spring, -d, d), solidSpan("jambRight",
        wide, wide + box, 0, spring, -d, d), *([solidSpan("head", -wide - box, wide + box, clearH, clearH + box, -d,
        d)] if head == "square" else [])])

# Glazed half circle above a square leaf in a round-headed hole.
def lunette(ctx, size, material):
    if not size.lunette:
        return
    K, g, m, n = ctx.K, ctx.g, ctx.m, ctx.n
    src = size.lunette
    w, rise = src.w, src.rise
    y = size.H - size.lining
    bars = []
    t = 0.05
    r = rise - 0.045
    def arc(q, *_):
        return [*openingPath(2 * q, q, "round", Obj(y0=0))[1:-1]]
    n(plate(K, g, material, rectPath(-w / 2, w / 2, 0, 0.07), -size.depth / 2, size.depth / 2, Obj(y=y)), "transom")
    n(moulding(K, g, material, arc(r), barProfile(0, rise - r, -t, t), Obj(y=y + 0.07)), "lunetteFrame")
    n(plate(K, g, m.nightGlass, arc(r), -0.003, 0.003, Obj(y=y + 0.07)), "glass")
    for i in range(1, 6):
        a = PI * i / 6
        bars.append(bar(K, g, material, [0.13 * cos(a), y + 0.07 + 0.13 * sin(a)], [r * cos(a), y + 0.07 + r * sin(a)],
            0.018, 0.03))
    bars.append(plate(K, g, material, arc(0.14), -0.015, 0.015, Obj(y=y + 0.07)))
    fuse(K, g, bars, f"{text(ctx.name)}.lunetteBars")

def handOf(opts):
    return -1 if opts.hinge == "right" else 1

def jambPair(ctx, size, spec):
    return [hang(ctx, "left", merge(Obj(s=1, x=-size.clear / 2 + size.gap), spec)), hang(ctx, "right", merge(Obj(s=-1,
        x=size.clear / 2 - size.gap), spec))]

def framedLeaf(ctx, leaf, opts):
    """Stiles, rails and fielded panels. `rails` lists `[bottom, top]` from the foot up."""
    stile, rails, cols, muntin, material, panel, slope, bead, field = js_fields(opts, stile=undefined, rails=undefined,
        cols=2, muntin=0.09, material=undefined, panel=undefined, slope=0.035, bead=0.014, field=0.42)
    if panel is undefined:
        panel = material
    K, n = ctx.K, ctx.n
    b, w, h, t = leaf.b, leaf.w, leaf.h, leaf.t
    inner = w - 2 * stile
    for sx in [-1, 1]:
        n(K.boxOn(b, material, sx * (w - stile) / 2, 0, 0, stile, h, t), "stile")
    for a, c, *_ in rails:
        n(K.boxOn(b, material, 0, a, 0, inner, c - a, t), "rail")
    cells = []
    beads = []
    rim = t * 0.24
    r = 0
    while r + 1 < len(rails):
        y0, y1 = rails[r][1], rails[r + 1][0]
        count = cols[r] if isinstance(cols, list) else cols
        cw = div(inner - (count - 1) * muntin, count)
        for c in irange(count):
            x = -inner / 2 + cw / 2 + c * (cw + muntin)
            if c:
                n(K.boxOn(b, material, x - cw / 2 - muntin / 2, y0, 0, muntin, y1 - y0, t), "muntin")
            n(fieldedPanel(K, b, panel, x, (y0 + y1) / 2, 0, cw, y1 - y0, Obj(rim=rim, field=t * field, slope=slope)),
                "panel")
            if bead:
                for f in [1, -1]:
                    section = [[o, z * f] for o, z in [[0, t / 2], [-bead * 0.25, t / 2], [-bead * 0.8,
                        rim + (t / 2 - rim) * 0.45], [-bead, rim], [0, rim]]]
                    beads.append(moulding(K, b, material, rectPath(x - cw / 2, x + cw / 2, y0, y1), section,
                        Obj(closed=True)))
            cells.append(Obj(x=x, y=(y0 + y1) / 2, w=cw, h=y1 - y0, row=r, col=c))
        r += 1
    if len(beads):
        fuse(K, b, beads, f"{text(ctx.name)}.bead")
    return cells

GEORGIAN = [[0, 0], [0, 0.012], [0.024, 0.012], [0.031, 0.019], [0.066, 0.021], [0.078, 0.03], [0.108, 0.034], [0.108,
    0]]

def finishDoor(ctx, size, frame, leaves, opts):
    type_, times, gazeY, info, max_ = js_fields(opts, type=undefined, times=undefined, gazeY=1.5, info=Obj(),
        max=undefined)
    clear, clearH = size.clear, size.clearH
    first = js_at(leaves, 0)
    active = next((l for l in leaves if length(l.handles)), undefined) or first
    grip = [active.x + active.s * (active.w - 0.07), 1, active.z]
    return finishOpening(ctx, Obj(type=type_, leaves=leaves, solids=frame.solids, times=times, api=swingSetters(leaves),
        gaze=[grip, [0, gazeY, 0]], info=merge(Obj(leafWidth=first.w, leafHeight=first.h, thickness=first.t,
        clearWidth=clear, clearHeight=clearH, maxAngle=first.max if nil(max_) else max_), info),
        anchors=merge(Obj(leaf=first.node), Obj(leafRight=leaves[1].node) if js_at(leaves, 1) else Obj())))

# ── Hinged leaves ────────────────────────────────────────────────────────────
def plankGreat(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(lining=0.11, shapes=True, depth=0.18))
    d = size.depth / 2
    w, h, head = size.w, size.h, size.head
    path = openingPath(size.clear, size.clearH, head)
    n(moulding(K, g, m.ashlar, path, [[0, -d], [0.11, -d], [0.11, d], [0.045, d], [0, d - 0.045]], Obj(block=True)),
        "surround")
    s = handOf(ctx.opts)
    t = 0.056
    leaf = hang(ctx, "leaf", Obj(s=s, x=-s * size.clear / 2 + s * size.gap, z=d - 0.048, w=w, h=h, t=t, max=95 * DEG))
    b = leaf.b
    boards = max(4, iround(w / 0.23))
    bw = w / boards
    face = t / 2
    for i in range(boards):
        x0, x1 = -w / 2 + i * bw + 0.0012, -w / 2 + (i + 1) * bw - 0.0012
        top = []
        for k in range(6 + 1):
            x_2 = x0 + (x1 - x0) * k / 6
            top.append([x_2, openingTop(w, h, head, x_2)])
        n(plate(K, b, m.oak, [[x0, 0], *top, [x1, 0]], face - 0.028, face, Obj(bevel=0.0045)), "plank")
    spring = h if head == "square" else h - w / 2
    rows = [0.3, min(1.02, spring * 0.62), min(spring - 0.1, h - 0.3)]
    for y_2 in rows:
        n(plate(K, b, m.oak, rectPath(-w / 2 + 0.05, w / 2 - 0.05, y_2 - 0.08, y_2 + 0.08), -face, face - 0.028,
            Obj(bevel=0.009)), "ledge")
    for y_2 in [rows[0], rows[2]]:
        n(strapHinge(K, b, m.castIron, f"{text(name)}.strap", Obj(x=-s * w / 2, y=y_2, z=face, face=1, s=s,
            length=w * 0.82, h=0.058)), "strap")
    studs = []
    for i in range(boards):
        for dy in [-0.045, 0.045]:
            if s * (-w / 2 + (i + 0.5) * bw) < w / 2 - bw:
                studs.append(K.egg(b, m.castIron, -w / 2 + (i + 0.5) * bw, rows[1] + dy, face, 0.013, 0.013, 0.009, 8))
    fuse(K, b, studs, f"{text(name)}.stud")
    x = s * (w / 2 - 0.15)
    y = 1.12
    n(K.box(b, m.oak, s * (w / 2 - 0.17), y + 0.03, -face - 0.026, 0.27, 0.17, 0.052), "stockLock")
    # Packing brings the lock case level with the ledge below it.
    n(K.box(b, m.oak, s * (w / 2 - 0.17), y + 0.0475, -face / 2, 0.25, 0.135, face + 0.002), "stockLock")
    bothFaces(leaf, lambda f, *_: ringHandle(K, b, m.castIron, name, Obj(x=x, y=y if f > 0 else y + 0.05,
        z=face if f > 0 else -face - 0.052, face=f, r=0.052, tube=0.0075, boss=0.042)), Obj(motion="turn",
        turn=45 * DEG, both=True, returnTorque=0.4))
    leaf.latch = Obj(release=38 * DEG, angle=3 * DEG)
    wide = size.clear / 2
    frame = Obj(solids=[solidSpan("jambLeft", -wide - 0.11, -wide, 0, spring, -d, d), solidSpan("jambRight", wide,
        wide + 0.11, 0, spring, -d, d)])
    return finishDoor(ctx, size, frame, [leaf], Obj(type="hinged", times=SWING))

def sixPanel(ctx=undefined, *_):
    K, m, n, name, g = ctx.K, ctx.m, ctx.n, ctx.name, ctx.g
    size = measure(ctx, Obj(lining=0.032, depth=0.14))
    paint = K.swatch("ivory", Obj(roughness=0.62))
    t = 0.044
    d = size.depth / 2
    frame = casing(ctx, size, Obj(material=paint, architrave=Obj(section=GEORGIAN), stop=[d - t - 0.03, d - t - 0.001]))
    lunette(ctx, size, paint)
    for sx in [-1, 1]:
        for f in [1, -1]:
            n(K.boxOn(g, paint, sx * (size.clear / 2 + 0.066), 0, f * (d + 0.02), 0.116, 0.19, 0.04), "plinth")
    s = handOf(ctx.opts)
    leaf = hang(ctx, "leaf", Obj(s=s, x=-s * size.clear / 2 + s * size.gap, z=d, w=size.w, h=size.h, t=t,
        max=100 * DEG))
    h, b, w = leaf.h, leaf.b, leaf.w
    k = h / 1.981
    framedLeaf(ctx, leaf, Obj(stile=0.108, muntin=0.098, material=m.mahogany, slope=0.036, rails=[[0, 0.225 * k],
        [0.79 * k, 0.985 * k], [1.575 * k, 1.68 * k], [h - 0.108, h]]))
    buttHinges(K, leaf.node, m.brass, name, [0.24, h / 2, h - 0.24], Obj(z=0.003))
    bothFaces(leaf, lambda f, z: knobHandle(K, b, m.brass, name, Obj(x=s * (w / 2 - 0.055), y=0.9 * k, z=z, face=f)),
        Obj(motion="turn", turn=85 * DEG, both=True, returnTorque=0.35))
    for f in [1, -1]:
        keyhole(K, b, m.brass, m.recess, name, Obj(x=s * (w / 2 - 0.055), y=0.9 * k - 0.078, z=f * t / 2, face=f))
    leaf.latch = Obj(release=60 * DEG, angle=2.5 * DEG)
    return finishDoor(ctx, size, frame, [leaf], Obj(type="hinged", times=KNOB))

def oakGrid(ctx=undefined, *_):
    K, m, name, n = ctx.K, ctx.m, ctx.name, ctx.n
    size = measure(ctx, Obj(lining=0.095, depth=0.12))
    d = size.depth / 2
    frame = casing(ctx, size, Obj(material=m.oak, profile=[[0, -d], [0.095, -d], [0.095, d], [0.026, d], [0,
        d - 0.026]]))
    lunette(ctx, size, m.oak)
    t = 0.034
    s = handOf(ctx.opts)
    leaf = hang(ctx, "leaf", Obj(s=s, x=-s * size.clear / 2 + s * size.gap, z=d - 0.028, w=size.w, h=size.h, t=t,
        max=100 * DEG))
    b, h, w = leaf.b, leaf.h, leaf.w
    rows = 5
    rail = 0.066
    cell = (h - rail * (rows + 1) - 0.04) / rows
    rails = [[0, rail + 0.04]]
    for i in range(1, rows + 1):
        y_2 = js_at(rails, i - 1)[1] + cell
        rails.append([y_2, y_2 + rail])
    rails[rows][1] = h
    framedLeaf(ctx, leaf, Obj(stile=0.068, muntin=0.052, cols=3, rails=rails, material=m.oak, slope=0.022, bead=0.009,
        field=0.4))
    for y_2 in [rails[1][0] + rail / 2, rails[4][0] + rail / 2]:
        n(strapHinge(K, b, m.castIron, f"{text(name)}.strap", Obj(x=-s * w / 2, y=y_2, z=t / 2, face=1, s=s,
            length=0.24, h=0.04, t=0.005)), "strap")
    y = rails[2][1] + 0.012
    bothFaces(leaf, lambda f, z: ringHandle(K, b, m.castIron, name, Obj(x=s * (w / 2 - 0.047), y=y, z=z, face=f,
        r=0.034, tube=0.005, boss=0.024)), Obj(motion="turn", turn=40 * DEG, both=True, returnTorque=0.25))
    leaf.latch = Obj(release=32 * DEG, angle=3 * DEG)
    return finishDoor(ctx, size, frame, [leaf], Obj(type="hinged", times=SWING))

# Panel outline with stepped shoulders under a flattened arch, clockwise.
def shoulderPath(x0, x1, y0, y1):
    a = (x1 - x0) * 0.13
    rise = (x1 - x0) * 0.24
    ys = y1 - rise - a * 0.6
    pts = [[x0, y0], [x0, ys], [x0 + a, ys], [x0 + a, ys + a * 0.6]]
    cx = (x0 + x1) / 2
    rx = (x1 - x0) / 2 - a
    for i in range(1, 20):
        pts.append([cx - rx * cos(PI * i / 20), ys + a * 0.6 + rise * sin(PI * i / 20)])
    return [*pts, [x1 - a, ys + a * 0.6], [x1 - a, ys], [x1, ys], [x1, y0]]

# Fan of lobes springing from a point, the shell that crowns a Regence panel.
def shell(K, parent, material, x, y=undefined, z=undefined, r=undefined, lobes=7):
    parts = [K.egg(parent, material, x, y, z, r * 0.24, r * 0.2, 0.011, 10)]
    for i in irange(lobes):
        a = PI * (0.1 + div(0.8 * i, lobes - 1))
        o = K.egg(parent, material, x + cos(a) * r * 0.56, y + sin(a) * r * 0.56, z, r * 0.42, r * 0.13, 0.009, 10)
        o.rotation.z = a
        parts.append(o)
    return parts

def salonPair(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(lining=0.036, leaves=2, depth=0.16))
    paint = K.swatch("ivory", Obj(roughness=0.58))
    t = 0.045
    d = size.depth / 2
    section = [[0, 0], [0, 0.014], [0.03, 0.014], [0.036, 0.026], [0.086, 0.03], [0.1, 0.046], [0.132, 0.05], [0.132,
        0]]
    frame = casing(ctx, size, Obj(material=paint, architrave=Obj(section=section), stop=[d - t - 0.03, d - t - 0.001]))
    lunette(ctx, size, paint)
    path = openingPath(size.clear, size.clearH)
    for f in [1, -1]:
        n(moulding(K, g, m.gold, path, [[o, z * f] for o, z in [[0.034, d + 0.012], [0.046, d + 0.012], [0.046,
            d + 0.031], [0.04, d + 0.034], [0.034, d + 0.029]]]), "gilt")
    leaves = jambPair(ctx, size, Obj(z=d, w=size.w, h=size.h, t=t, max=100 * DEG))
    for leaf in leaves:
        b, w, h, s = leaf.b, leaf.w, leaf.h, leaf.s
        n(K.boxOn(b, paint, 0, 0, 0, w, h, t), "slab")
        k = h / 3.048
        inset = 0.082
        x0, x1 = -w / 2 + inset, w / 2 - inset
        outlines = [rectPath(x0, x1, 0.2 * k, 0.8 * k), rectPath(x0, x1, 0.9 * k, 1.12 * k), shoulderPath(x0, x1,
            1.22 * k, h - 0.12)]
        gilt = []
        relief = []
        for f_2 in [1, -1]:
            z = f_2 * t / 2
            for o in outlines:
                relief.append(moulding(K, b, paint, o, [[a, z + f_2 * c] for a, c in [[0, 0], [0, 0.005], [-0.01,
                    0.016], [-0.026, 0.017], [-0.034, 0.006], [-0.036, 0]]], Obj(closed=True)))
                gilt.append(moulding(K, b, m.gold, o, [[a, z + f_2 * c] for a, c in [[-0.038, 0], [-0.039, 0.009],
                    [-0.045, 0.012], [-0.051, 0.009], [-0.052, 0]]], Obj(closed=True)))
            gilt.extend([*shell(K, b, m.gold, 0, h - 0.32, z + f_2 * 0.004, 0.11), *shell(K, b, m.gold, 0, 0.98 * k,
                z + f_2 * 0.004, 0.075)])
            foot = shell(K, b, m.gold, 0, 0.36 * k, z + f_2 * 0.004, 0.085)
            gilt.extend(foot)
        fuse(K, b, relief, f"{text(name)}.relief")
        fuse(K, b, gilt, f"{text(name)}.gilt")
        buttHinges(K, leaf.node, m.gold, name, [0.3, h * 0.38, h * 0.68, h - 0.3], Obj(z=0.003, r=0.008, length=0.13))
        if s > 0:
            # The leading leaf carries the astragal that covers the joint, and the espagnolette.
            ex = w / 2 - 0.043
            n(K.boxOn(b, paint, w / 2, 0.004, t / 2 + 0.005, 0.042, h - 0.008, 0.01), "astragal")
            n(K.cylOn(b, m.gold, ex, 0.05, -t / 2 - 0.016, 0.0075, h - 0.1, 12), "espagnolette")
            guides = [K.box(b, m.gold, ex, y * k, -t / 2 - 0.011, 0.034, 0.03, 0.022) for y in [0.35, 0.8, 1.35, 1.9,
                2.5]]
            fuse(K, b, guides, f"{text(name)}.guide")
            bothFaces(leaf, lambda f, z: knobHandle(K, b, m.gold, name, Obj(x=ex, y=1.03 * k,
                z=z if f > 0 else z - 0.022, face=f, r=0.026, reach=0.056)), Obj(motion="turn", turn=90 * DEG,
                both=True, returnTorque=0))
            leaf.latch = Obj(release=80 * DEG, angle=2 * DEG)
        else:
            bothFaces(leaf, lambda f, z: knobHandle(K, b, m.gold, name, Obj(x=-w / 2 + 0.043, y=1.03 * k, z=z, face=f,
                r=0.026, reach=0.056)), Obj(motion="fixed"))
    return finishDoor(ctx, size, frame, leaves, Obj(type="double", times=KNOB, gazeY=1.6))

# Paired scrolls with lobed leaves on a stem: the arabesque at the engine's level of abstraction.
def arabesque(K, parent, material, x, y0, y1, half, z, pairs):
    parts = [K.pipe(parent, material, [[x, y0, z], [x, (y0 + y1) / 2, z], [x, y1, z]], 0.0095, 10)]
    step = div(y1 - y0, pairs + 0.4)
    for i in irange(pairs):
        y = y0 + step * (i + 0.62)
        shrink = 0.78 if i == pairs - 1 else 1
        R = min(half * 0.46, step * 0.5) * shrink
        for sx in [-1, 1]:
            cx = x + sx * R * 1.08
            pts = [[x, y - step * 0.52, z]]
            for k in range(12 + 1):
                u = div(k, 12)
                a = PI * 1.02 + u * PI * 1.75
                r = R * (1 - 0.68 * u)
                pts.append([cx - sx * -r * cos(a), y + r * sin(a) * -1, z])
            parts.append(K.pipe(parent, material, pts, 0.0078, 9, False, 44))
            for ax, ay, turn, len_ in [[0, 0, 0.7, 0.42], [0.14, 0.26, 2.3, 0.34], [0.74, 0.86, 0.9, 0.5], [0.8, -0.82,
                    -0.8, 0.46], [-0.42, 0.98, 2.2, 0.34]]:
                leaf = K.egg(parent, material, cx + sx * R * ax, y + R * ay, z, R * len_, R * len_ * 0.42, 0.012, 10)
                leaf.rotation.z = sx * turn
                parts.append(leaf)
    bud = K.egg(parent, material, x, y1 + half * 0.05, z, half * 0.15, half * 0.26, 0.014, 12)
    return [*parts, bud]

def carvedLeaf(ctx=undefined, *_):
    K, m, name, n = ctx.K, ctx.m, ctx.name, ctx.n
    size = measure(ctx, Obj(lining=0.07, depth=0.13))
    d = size.depth / 2
    wood = m.walnut
    frame = casing(ctx, size, Obj(material=wood, profile=[[0, -d], [0.07, -d], [0.07, d], [0.05, d], [0.044, d - 0.01],
        [0.02, d - 0.01], [0.014, d], [0, d]]))
    lunette(ctx, size, wood)
    s = handOf(ctx.opts)
    t = 0.064
    leaf = hang(ctx, "leaf", Obj(s=s, x=-s * size.clear / 2 + s * size.gap, z=d - 0.012, w=size.w, h=size.h, t=t,
        max=100 * DEG))
    b, w, h = leaf.b, leaf.w, leaf.h
    k = h / 2.083
    stile = 0.086
    rails = [[0, 0.1 * k], [0.5 * k, 0.585 * k], [1.6 * k, 1.685 * k], [h - 0.09, h]]
    cells = framedLeaf(ctx, leaf, Obj(stile=stile, cols=1, rails=rails, material=wood, slope=0.012, bead=0.02,
        field=0.3))
    z = t * 0.3
    relief = []
    # Running lozenges along the frame.
    face = t / 2
    run = []
    def lozenge(x, y, a):
        return push(run, plate(K, b, wood, [[x - a, y], [x, y + a * 1.35], [x + a, y], [x, y - a * 1.35]], face - 0.001,
            face + 0.006, Obj(bevel=0.0035)))
    count = iround(h / 0.074)
    for i in range(count):
        for sx in [-1, 1]:
            lozenge(sx * (w / 2 - stile / 2), div(h * (i + 0.5), count), 0.021)
    for a, c, *_ in rails[1:3]:
        for i in range(-3, 3 + 1):
            lozenge(i * (w - 2 * stile) / 7.4, (a + c) / 2, 0.021)
    fuse(K, b, run, f"{text(name)}.lozenge")
    low, mid, top = take(cells, 3)
    # Middle field: a pointed niche filled with scrolls.
    iw = mid.w - 0.09
    ih = mid.h - 0.08
    y0 = mid.y - ih / 2
    relief.append(moulding(K, b, wood, openingPath(iw, ih, "pointed", Obj(y0=y0)), [[0, z], [0, z + 0.011], [0.01,
        z + 0.014], [0.02, z + 0.008], [0.022, z]]))
    relief.append(plate(K, b, wood, rectPath(-iw / 2 - 0.018, iw / 2 + 0.018, y0 - 0.018, y0), z - 0.002, z + 0.012))
    relief.extend(arabesque(K, b, wood, 0, y0 + 0.01, y0 + ih * 0.8, iw / 2, z + 0.003, 3))
    for sx in [-1, 1]:
        relief.append(plate(K, b, wood, starPath(sx * (iw / 2 - 0.02), mid.y + ih / 2 - 0.05, 0.042, 0.022, 8),
            z - 0.001, z + 0.01, Obj(bevel=0.004)))
    # Upper field: a lobed cartouche.
    cw = top.w - 0.1
    ch = top.h * 0.5
    lobed = []
    for i in range(12 + 1):
        lobed.append([-cw / 2 + ch / 2 - ch / 2 * sin(PI * i / 12), top.y - ch / 2 * cos(PI * i / 12)])
    for i in range(12 + 1):
        lobed.append([cw / 2 - ch / 2 + ch / 2 * sin(PI * i / 12), top.y + ch / 2 * cos(PI * i / 12)])
    relief.append(moulding(K, b, wood, lobed, [[-0.01, z], [-0.008, z + 0.009], [0, z + 0.013], [0.008, z + 0.009],
        [0.01, z]], Obj(closed=True)))
    for i in range(-3, 3 + 1):
        o = K.egg(b, wood, i * cw * 0.105, top.y + (0.012 if rem(i, 2) else -0.006), z + 0.002, 0.036, 0.0145, 0.012,
            10)
        o.rotation.z = 0.8 if rem(i, 2) else -0.5
        relief.append(o)
    # Lower field: eight-pointed star in a ring of petals.
    R = min(low.w, low.h) * 0.4
    relief.append(plate(K, b, wood, starPath(0, low.y, R * 0.52, R * 0.34, 8), z - 0.001, z + 0.013, Obj(bevel=0.006)))
    relief.append(moulding(K, b, wood, circlePath(0, low.y, R, 40), [[-0.009, z], [-0.006, z + 0.009], [0.004,
        z + 0.009], [0.008, z]], Obj(closed=True)))
    for i in range(16):
        a = PI * (i + 0.5) / 8
        o = K.egg(b, wood, R * 0.76 * cos(a), low.y + R * 0.76 * sin(a), z + 0.001, R * 0.2, R * 0.085, 0.009, 8)
        o.rotation.z = a
        relief.append(o)
    fuse(K, b, relief, f"{text(name)}.relief")
    for y in [0.05, h - 0.05]:
        n(K.cyl(leaf.node, m.castIron, 0, y, -t / 2, 0.016, 0.09, 14), "pin")
    hx = s * (w / 2 - 0.047)
    bothFaces(leaf, lambda f, *_: ringHandle(K, b, m.bronzeDark, name, Obj(x=hx, y=1.13 * k, z=f * t / 2, face=f,
        r=0.04, tube=0.006, boss=0.028)), Obj(motion="fixed"))
    return finishDoor(ctx, size, frame, [leaf], Obj(type="hinged", times=recommendedTimes("swingOpen", "pullOpen",
        "passThrough", "closeBrisk", "closeTrailing")))

# Twelve-fold rosette of separate raised pieces; the ground shows between them as inlaid lines.
def rosette(K, parent, stars, petals, x, y, R, z, n=12):
    dark = [plate(K, parent, stars, starPath(x, y, R * 0.36, R * 0.2, n), z, z + 0.005)]
    warm = []
    half = div(PI, n)
    def at(r=undefined, a=undefined, *_):
        return [x + r * cos(a), y + r * sin(a)]
    for i in irange(n):
        a = PI / 2 + (2 * i + 1) * half
        warm.append(plate(K, parent, petals, reverse([at(R * 0.255, a), at(R * 0.42, a + half * 0.74), at(R * 0.72,
            a + half * 0.6), at(R * 0.9, a), at(R * 0.72, a - half * 0.6), at(R * 0.42, a - half * 0.74)]), z,
            z + 0.0045))
        c = PI / 2 + 2 * i * half
        dark.append(plate(K, parent, stars, reverse([at(R * 0.68, c), at(R * 0.86, c + half * 0.34), at(R * 0.985,
            c + half * 0.78), at(R * 0.985, c - half * 0.78), at(R * 0.86, c - half * 0.34)]), z, z + 0.004))
    return Obj(dark=dark, warm=warm)

def starPair(ctx=undefined, *_):
    K, m, name, n, g = ctx.K, ctx.m, ctx.name, ctx.n, ctx.g
    size = measure(ctx, Obj(lining=0.075, leaves=2, depth=0.13))
    d = size.depth / 2
    frame = casing(ctx, size, Obj(material=m.walnut, profile=[[0, -d], [0.075, -d], [0.075, d], [0.03, d], [0.022,
        d - 0.012], [0, d - 0.012]]))
    lunette(ctx, size, m.walnut)
    ivory = K.swatch("ivory", Obj(roughness=0.42))
    n(moulding(K, g, ivory, openingPath(size.clear, size.clearH), barProfile(0.046, 0.006, d - 0.004, d + 0.0025)),
        "inlay")
    t = 0.044
    leaves = jambPair(ctx, size, Obj(z=d - 0.014, w=size.w, h=size.h, t=t, max=100 * DEG))
    for leaf in leaves:
        b, w, h, s = leaf.b, leaf.w, leaf.h, leaf.s
        stile = 0.047
        iw = w - 2 * stile
        k = h / 1.962
        rails = [[0, 0.07 * k], [0.25 * k, 0.3 * k], [h - 0.3 * k, h - 0.25 * k], [h - 0.07 * k, h]]
        for sx in [-1, 1]:
            n(K.boxOn(b, m.walnut, sx * (w - stile) / 2, 0, 0, stile, h, t), "stile")
        for a, c in rails:
            n(K.boxOn(b, m.walnut, 0, a, 0, iw, c - a, t), "rail")
        z = t / 2 - 0.011
        n(K.boxOn(b, ivory, 0, rails[0][1], z - 0.003, iw, rails[3][0] - rails[0][1], 0.006), "ground")
        n(K.boxOn(b, m.walnut, 0, rails[0][1], -t / 4 + 0.001, iw, rails[3][0] - rails[0][1], t / 2 - 0.006),
            "backboard")
        ebony = []
        wood = []
        y0, y1 = rails[1][1], rails[2][0]
        fields = max(2, iround(div(y1 - y0, iw)))
        fh = (y1 - y0) / fields
        R = min(iw, fh) / 2.12
        for i in range(fields):
            cy = y0 + fh * (i + 0.5)
            src = rosette(K, b, m.ebony, m.mahogany, 0, cy, R, z)
            dark, warm = src.dark, src.warm
            ebony.extend(dark)
            wood.extend(warm)
            wood.append(plate(K, b, m.mahogany, rectPath(-iw / 2 + 0.004, iw / 2 - 0.004, cy - fh / 2 + 0.003,
                cy + fh / 2 - 0.003), z, z + 0.0045, Obj(holes=[circlePath(0, cy, R * 1.035, 24, PI / 24)])))
        for a, c in [[rails[0][1], rails[1][0]], [rails[2][1], rails[3][0]]]:
            cy = (a + c) / 2
            hh = (c - a) / 2 - 0.012
            ebony.append(plate(K, b, m.ebony, rectPath(-iw / 2 + 0.01, iw / 2 - 0.01, cy - hh, cy + hh), z, z + 0.004,
                Obj(holes=[starPath(0, cy, hh * 0.86, hh * 0.52, 8)])))
            wood.append(plate(K, b, m.mahogany, starPath(0, cy, hh * 0.72, hh * 0.42, 8), z, z + 0.005))
        fuse(K, b, ebony, f"{text(name)}.ebony")
        fuse(K, b, wood, f"{text(name)}.marquetry")
        if s > 0:
            n(K.boxOn(b, m.walnut, w / 2, 0.003, t / 2 + 0.004, 0.03, h - 0.006, 0.008), "astragal")
        for y in [0.03, h - 0.03]:
            n(K.cyl(leaf.node, m.bronzeDark, 0, y, -t / 2, 0.012, 0.05, 12), "pin")
        bothFaces(leaf, lambda f, zf: ringHandle(K, b, m.bronzeDark, name, Obj(x=s * (w / 2 - 0.05), y=1.0 * k, z=zf,
            face=f, r=0.03, tube=0.0045, boss=0.023)), Obj(motion="fixed"))
    return finishDoor(ctx, size, frame, leaves, Obj(type="double", times=recommendedTimes("swingOpen", "pullOpen",
        "passThrough", "closeBrisk", "closeTrailing"), gazeY=1.4))

def swahiliPair(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(lining=0.175, leaves=2, gap=0.004, depth=0.19))
    d = size.depth / 2
    clear, W, H = size.clear, size.W, size.H
    wide = clear / 2
    # Massive jambs and lintel: a sunk band between two raised borders, stepped in to the leaves.
    sunk = 0.024
    section = [[0, -d], [0.175, -d], [0.175, d], [0.158, d], [0.15, d - sunk], [0.064, d - sunk], [0.056, d], [0.04, d],
        [0.03, d - 0.034], [0, d - 0.034]]
    n(moulding(K, g, m.walnut, openingPath(clear, size.clearH), section), "surround")
    # Carving fills the band and stands back up to the borders, so raking light finds every edge.
    carving = []
    bed = d - sunk
    def lobe(x, y=undefined, a=undefined, long=undefined, wide=undefined, high=undefined):
        o = K.egg(g, m.walnut, x, y, bed + 0.002, long, wide, high, 8)
        o.rotation.z = a
        carving.append(o)
    chain = 0.066
    links = math.floor((size.clearH - 0.05) / chain)
    for i in range(links):
        for sx in [-1, 1]:
            x, y = sx * (wide + 0.107), 0.05 + i * chain
            carving.append(moulding(K, g, m.walnut, circlePath(x, y, 0.0335, 16), [[-0.0095, bed - 0.001], [-0.007,
                bed + 0.017], [0, bed + 0.0225], [0.007, bed + 0.017], [0.0095, bed - 0.001]], Obj(closed=True)))
            lobe(x, y, 0, 0.0145, 0.0145, 0.021)
            for v in [-1, 1]:
                lobe(x + v * 0.034, y + chain / 2, PI / 2, 0.018, 0.0085, 0.017)
    ly = size.clearH + 0.107
    def flower(x, r, petals):
        for i in irange(petals):
            a = div(2 * PI * i, petals)
            lobe(x + r * 0.58 * cos(a), ly + r * 0.58 * sin(a), a, r * 0.4, r * 0.19, 0.024)
        lobe(x, ly, 0, r * 0.26, r * 0.26, 0.031)
    flower(0, 0.041, 10)
    for u in [-1, 1]:
        flower(u * (wide + 0.107), 0.041, 8)
        flower(u * wide * 0.56, 0.038, 8)
        # Lotus buds on a wave between the flowers.
        for from_, to in [[0.055, wide * 0.56 - 0.052], [wide * 0.56 + 0.052, wide + 0.052]]:
            count = max(1, iround((to - from_) / 0.05))
            for i in range(count):
                x = u * (from_ + (to - from_) * (i + 0.5) / count)
                v = 1 if i % 2 else -1
                lobe(x, ly + v * 0.013, u * v * 0.75, 0.027, 0.011, 0.022)
                lobe(x + u * 0.012, ly - v * 0.02, -u * v * 0.5, 0.0145, 0.0075, 0.015)
    fuse(K, g, carving, f"{text(name)}.carving")
    n(K.boxOn(g, m.walnut, 0, 0, 0, clear, 0.055, 0.15), "threshold")
    t = 0.05
    y0 = 0.063
    h = size.h + UNDER - y0
    # The leaves open inward, away from the street and the bosses.
    leaves = jambPair(ctx, size, Obj(z=d - 0.045 - t, w=size.w, h=h, t=t, max=88 * DEG, toward=-1, y0=y0))
    for leaf in leaves:
        b, w, s = leaf.b, leaf.w, leaf.s
        boards = 3
        for i in range(boards):
            n(plate(K, b, m.walnut, rectPath(-w / 2 + i * w / boards + 0.001, -w / 2 + (i + 1) * w / boards - 0.001, 0,
                h), -t / 2 + 0.014, t / 2, Obj(bevel=0.003)), "plank")
        for y in [0.2, h * 0.5, h - 0.2]:
            n(K.box(b, m.walnut, 0, y, -t / 2 + 0.007, w - 0.06, 0.11, 0.014), "ledge")
        bosses = []
        rows = 6
        for r in range(rows):
            for c in range(boards):
                x = -w / 2 + (c + 0.5) * w / boards
                y = 0.16 + div(r * (h - 0.32), rows - 1)
                o = K.lathe(b, m.brass, [[0, 0], [0.045, 0], [0.045, 0.004], [0.041, 0.008], [0.033, 0.009], [0.03,
                    0.02], [0.021, 0.034], [0.011, 0.058], [0.0045, 0.074], [0, 0.076]], x, y, t / 2, 20)
                o.rotation.x = PI / 2
                bosses.append(o)
        fuse(K, b, bosses, f"{text(name)}.boss")
        if s > 0:
            # Carved centre post on the leading leaf.
            deep, half = 0.052, 0.049
            post = [moulding(K, b, m.walnut, [[w / 2, 0.004], [w / 2, h - 0.004]], [[-half, t / 2 - 0.001], [half,
                t / 2 - 0.001], [half, t / 2 + deep - 0.008], [half - 0.008, t / 2 + deep], [half - 0.017,
                t / 2 + deep], [half - 0.022, t / 2 + deep - 0.022], [-half + 0.022, t / 2 + deep - 0.022],
                [-half + 0.017, t / 2 + deep], [-half + 0.008, t / 2 + deep], [-half, t / 2 + deep - 0.008]])]
            pitch = 0.092
            steps = math.floor((h - 0.06) / pitch)
            for i in range(steps):
                y = (h - (steps - 1) * pitch) / 2 + i * pitch
                z = t / 2 + deep - 0.023
                post.append(plate(K, b, m.walnut, [[w / 2 - 0.0255, y], [w / 2, y + 0.041], [w / 2 + 0.0255, y], [w / 2,
                    y - 0.041]], z, z + 0.021, Obj(bevel=0.0085)))
                post.append(K.egg(b, m.walnut, w / 2, y, z + 0.021, 0.0085, 0.0085, 0.009, 10))
            fuse(K, b, post, f"{text(name)}.post")
            bothFaces(leaf, lambda f, zf: ringHandle(K, b, m.castIron, name, Obj(x=w / 2 - (0.1 if f > 0 else 0.05),
                y=1.06, z=zf if f > 0 else zf, face=f, r=0.042, tube=0.0065, boss=0.028)), Obj(motion="fixed"))
        else:
            bothFaces(leaf, lambda f, zf: ringHandle(K, b, m.castIron, name, Obj(x=-w / 2 + (0.1 if f > 0 else 0.05),
                y=1.06, z=zf, face=f, r=0.042, tube=0.0065, boss=0.028)), Obj(motion="fixed"))
    frame = Obj(solids=[solidSpan("jambLeft", -W / 2, -wide, 0, size.clearH, -d, d), solidSpan("jambRight", wide, W / 2,
        0, size.clearH, -d, d), solidSpan("head", -W / 2, W / 2, size.clearH, H, -d, d)])
    return finishDoor(ctx, size, frame, leaves, Obj(type="double", times=recommendedTimes("swingOpen", "pullOpen",
        "passThrough", "closeBrisk", "closeTrailing")))

def bronzePair(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(lining=0.05, leaves=2, gap=0.004, depth=0.2))
    d = size.depth / 2
    section = [[0, 0], [0, 0.012], [0.03, 0.012], [0.04, 0.03], [0.07, 0.036], [0.085, 0.052], [0.12, 0.056], [0.12, 0]]
    frame = casing(ctx, size, Obj(material=m.marble, architrave=Obj(section=section), back=False))
    lunette(ctx, size, m.bronzeDark)
    t = 0.05
    leaves = jambPair(ctx, size, Obj(z=d - 0.012, w=size.w, h=size.h, t=t, max=90 * DEG))
    for li, leaf in enumerate(leaves):
        b, w, h, s = leaf.b, leaf.w, leaf.h, leaf.s
        face = t / 2
        n(K.boxOn(b, m.bronzeDark, 0, 0, 0, w, h, t), "cast")
        cols = 2
        rows = max(4, iround(h / 0.62))
        edge = 0.055
        cw = (w - 2 * edge) / cols
        ch = (h - 2 * edge) / rows
        grid = []
        half = [[-0.02, face - 0.001], [-0.017, face + 0.008], [-0.007, face + 0.016], [0.007, face + 0.016], [0.017,
            face + 0.008], [0.02, face - 0.001]]
        def line(a, c=undefined, *_):
            return push(grid, moulding(K, b, m.bronzeDark, [a, c], half))
        for c in range(cols + 1):
            line([-w / 2 + edge + c * cw, edge], [-w / 2 + edge + c * cw, h - edge])
        for r in range(rows + 1):
            line([-w / 2 + edge, edge + r * ch], [w / 2 - edge, edge + r * ch])
        for c in range(cols + 1):
            for r in range(rows + 1):
                grid.append(K.egg(b, m.bronzeDark, -w / 2 + edge + c * cw, edge + r * ch, face + 0.008, 0.03, 0.03,
                    0.019, 12))
        fuse(K, b, grid, f"{text(name)}.grid")
        # One small scene to a panel: robed figures under an arch, a tree or a rosette.
        relief = []
        for r in range(rows):
            for c in range(cols):
                cx = -w / 2 + edge + (c + 0.5) * cw
                y0 = edge + r * ch + 0.055
                pick = hash01(f"bronze.{text(li)}", r * 7 + c)
                aw = cw * 0.68
                ah = ch - 0.11
                relief.append(moulding(K, b, m.bronzeDark, openingPath(aw, ah, "round", Obj(y0=y0)), [[0, face - 0.001],
                    [0, face + 0.006], [0.009, face + 0.008], [0.013, face - 0.001]], Obj(x=cx)))
                def person(x, tall, lean, *_):
                    robe = K.lathe(b, m.bronzeDark, [[0, 0], [tall * 0.17, 0], [tall * 0.15, tall * 0.25], [tall * 0.1,
                        tall * 0.55], [tall * 0.135, tall * 0.72], [tall * 0.05, tall * 0.83], [0, tall * 0.84]], x,
                        y0 + 0.002, face - 0.004, 14)
                    robe.scale.z = 0.55
                    robe.rotation.z = lean
                    relief.extend([robe, K.egg(b, m.bronzeDark, x - lean * tall * 0.9, y0 + tall * 0.92, face + 0.005,
                        tall * 0.07, tall * 0.085, 0.014, 10)])
                if pick < 0.62:
                    count = 1 if pick < 0.2 else 2 if pick < 0.45 else 3
                    for k in range(count):
                        person(cx + (k - div(count - 1, 2)) * aw * 0.29, ah * (0.7 if count == 1 else 0.6 - 0.05
                            * (k % 2)), 0 if count == 1 else -0.05 if k == 0 else 0.05)
                elif pick < 0.82:
                    relief.append(K.rod(b, m.bronzeDark, [cx, y0, face], [cx, y0 + ah * 0.5, face], 0.009, 8))
                    for k in range(7):
                        relief.append(K.egg(b, m.bronzeDark, cx + 0.052 * cos(k * PI / 3) * (1 if k < 6 else 0),
                            y0 + ah * 0.6 + 0.052 * sin(k * PI / 3) * (1 if k < 6 else 0), face, 0.03, 0.03, 0.013, 8))
                else:
                    for k in range(8):
                        o = K.egg(b, m.bronzeDark, cx + 0.06 * cos(k * PI / 4), y0 + ah * 0.48 + 0.06 * sin(k * PI / 4),
                            face, 0.044, 0.018, 0.013, 8)
                        o.rotation.z = k * PI / 4
                        relief.append(o)
                    relief.append(K.egg(b, m.bronzeDark, cx, y0 + ah * 0.48, face, 0.026, 0.026, 0.018, 10))
        fuse(K, b, relief, f"{text(name)}.relief")
        if s > 0:
            n(K.boxOn(b, m.bronzeDark, w / 2, 0.004, face + 0.005, 0.05, h - 0.008, 0.01), "astragal")
        for y in [0.04, h - 0.04]:
            n(K.cyl(leaf.node, m.bronzeDark, 0, y, -face, 0.024, 0.07, 16), "pin")
        bothFaces(leaf, lambda f, *_: ringHandle(K, b, m.brass, name, Obj(x=s * (w / 2 - edge - cw * 0.5 + 0.02),
            y=edge + 2 * ch + 0.028, z=face + 0.0155 if f > 0 else -face, face=f, r=0.062, tube=0.0095, boss=0.048)),
            Obj(motion="fixed"))
    return finishDoor(ctx, size, frame, leaves, Obj(type="double", times=recommendedTimes("passThrough"), gazeY=1.7))

def decoMetal(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    size = measure(ctx, Obj(lining=0.034, depth=0.14))
    d = size.depth / 2
    frame = casing(ctx, size, Obj(material=m.bronzeDark))
    lunette(ctx, size, m.bronzeDark)
    # Three receding steps, taller at each one.
    path = openingPath(size.clear, size.clearH)
    for i, (o, w_2, z, *_) in enumerate([[0.006, 0.036, 0.02], [0.042, 0.03, 0.036], [0.072, 0.026, 0.052]]):
        n(moulding(K, g, brightSteel(K) if i == 1 else m.bronzeDark, path, barProfile(o, w_2, d, d + z)), "step")
    s = handOf(ctx.opts)
    t = 0.045
    leaf = hang(ctx, "leaf", Obj(s=s, x=-s * size.clear / 2 + s * size.gap, z=d, w=size.w, h=size.h, t=t,
        max=100 * DEG))
    b, w, h = leaf.b, leaf.w, leaf.h
    face = t / 2
    n(K.boxOn(b, m.bronzeDark, 0, 0, 0, w, h, t), "slab")
    # Sunburst: tapering rays from a half disc at waist height, over a fluted base.
    cy = h * 0.42
    field = [-w / 2 + 0.05, w / 2 - 0.05, cy + 0.002, h - 0.06]
    rays = []
    count = 11
    for i in range(count):
        a = PI * (i + 0.5) / count
        half_2 = PI / count * (0.24 if i % 2 else 0.4)
        def p(r, q=undefined, *_):
            return [r * cos(q), cy + r * sin(q)]
        ray = clipPolygon([p(0.15, a - half_2), p(4, a - half_2), p(4, a + half_2), p(0.15, a + half_2)], field)
        rays.append(plate(K, b, brightSteel(K) if i % 2 else m.brass, ray, face, face + (0.005 if i % 2 else 0.008),
            Obj(bevel=0.002)))
    fuse(K, b, [o for o in rays if same(o.material, m.brass)], f"{text(name)}.ray")
    fuse(K, b, [o for o in rays if same(o.material, brightSteel(K))], f"{text(name)}.raySteel")
    def half(r, *_):
        return openingPath(2 * r, r, "round", Obj(y0=cy))[1:-1]
    n(plate(K, b, brightSteel(K), half(0.13), face, face + 0.01, Obj(bevel=0.002)), "sun")
    n(plate(K, b, m.brass, half(0.085), face + 0.01, face + 0.018, Obj(bevel=0.003)), "sun")
    n(K.box(b, m.brass, 0, cy - 0.014, face + 0.005, w - 0.1, 0.02, 0.01), "horizon")
    flutes = []
    for i in range(13):
        flutes.append(K.boxOn(b, m.bronzeDark, (i - 6) * ((w - 0.13) / 12.6), 0.16, face + 0.005, 0.03, cy - 0.22,
            0.01))
    fuse(K, b, flutes, f"{text(name)}.flute")
    n(K.boxOn(b, brightSteel(K), 0, 0.02, face + 0.002, w - 0.06, 0.1, 0.004), "kick")
    for o, q in [[0.06, 0.012], [0.09, 0.008]]:
        n(moulding(K, b, brightSteel(K), rectPath(-w / 2 + o, w / 2 - o, 0.16, h - o), barProfile(-q, q, -face - 0.005,
            -face + 0.0005), Obj(closed=True)), "backLine")
    bothFaces(leaf, lambda f, z: tubePull(K, b, brightSteel(K), name, Obj(x=s * (w / 2 - 0.075), y=1.06,
        z=z + f * (0.006 if f > 0 else 0), face=f, length=0.3, r=0.0135, reach=0.06)), Obj(motion="fixed"))
    buttHinges(K, leaf.node, brightSteel(K), name, [0.22, h / 2, h - 0.22], Obj(z=0.003, r=0.0075, length=0.12))
    return finishDoor(ctx, size, frame, [leaf], Obj(type="hinged", times=recommendedTimes("swingOpen", "pullOpen",
        "passThrough", "closeBrisk", "closeTrailing", "pushEntry", "pullExit")))

# Surface closer with its two-part arm, on the side the leaf opens toward. The arm runs above the
# leaf to a foot on the head of the frame; it is solved as a planar two-link chain from the
# pinion on the leaf, a pure function of the opening angle.
def surfaceCloser(ctx, leaf, headZ):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    s, b, w, h, t = leaf.s, leaf.b, leaf.w, leaf.h, leaf.t
    y = h - 0.042
    at = -w / 2 + 0.19
    n(K.roundedBox(b, brightSteel(K), s * at, y, t / 2 + 0.024, 0.23, 0.058, 0.046, Obj(radius=0.006)), "closerBody")
    pin = Obj(u=0.19 + 0.02, v=0.024)
    foot = Obj(u=0.21 + 0.115, v=headZ - leaf.z + 0.016)
    L1, L2 = 0.235, 0.255
    top = leaf.y0 + h + 0.022
    n(K.box(g, brightSteel(K), leaf.x + s * foot.u, top + 0.004, leaf.z + foot.v - 0.01, 0.062, 0.024, 0.012),
        "closerFoot")
    n(K.box(g, brightSteel(K), leaf.x + s * foot.u, top + 0.013, leaf.z + foot.v - 0.003, 0.018, 0.005, 0.024),
        "closerFoot")
    main = K.dynamic(g, f"{text(name)}.closerArm", 0, top, 0)
    fore = K.dynamic(g, f"{text(name)}.closerFore", 0, top + 0.009, 0)
    n(K.box(main, brightSteel(K), L1 / 2, 0, 0, L1 + 0.02, 0.007, 0.019), "arm")
    n(K.cyl(main, brightSteel(K), 0, -0.014, 0, 0.0095, 0.036, 16), "arm")
    n(K.cyl(main, brightSteel(K), L1, 0.004, 0, 0.0095, 0.016, 16), "arm")
    n(K.cyl(fore, brightSteel(K), L2 / 2, 0, 0, 0.0055, L2, 12), "fore").rotation.z = PI / 2
    def follow(q=undefined, *_):
        c = cos(q)
        e = sin(q)
        pu = pin.u * c - pin.v * e
        pv = pin.u * e + pin.v * c
        du = foot.u - pu
        dv = foot.v - pv
        D = min(math.hypot(du, dv), L1 + L2 - 1e-6)
        base = math.atan2(dv, du)
        # The elbow stands out from the frame, on the side of the opening leaf's back.
        bend = math.acos(clamp(div(L1 * L1 + D * D - L2 * L2, 2 * L1 * D), -1, 1))
        a = base + bend
        eu = pu + L1 * cos(a)
        ev = pv + L1 * sin(a)
        f = math.atan2(foot.v - ev, foot.u - eu)
        main.position.x = leaf.x + s * pu
        main.position.z = leaf.z + pv
        main.rotation.y = math.atan2(-float(sin(a)), s * cos(a))
        fore.position.x = leaf.x + s * eu
        fore.position.z = leaf.z + ev
        fore.rotation.y = math.atan2(-float(sin(f)), s * cos(f))
    leaf.follow = follow
    leaf.follow(0)

def flushLever(ctx=undefined, *_):
    K, m, name, n = ctx.K, ctx.m, ctx.name, ctx.n
    size = measure(ctx, Obj(lining=0.045, depth=0.13))
    d = size.depth / 2
    t = 0.044
    steel = K.swatch("charcoal", Obj(roughness=0.55))
    frame = casing(ctx, size, Obj(material=steel, profile=[[0, -d], [0.045, -d], [0.045, d], [0, d], [0, d - t - 0.002],
        [-0.014, d - t - 0.002], [-0.014, -d + t + 0.002], [0, -d + t + 0.002]]))
    lunette(ctx, size, steel)
    s = handOf(ctx.opts)
    leaf = hang(ctx, "leaf", Obj(s=s, x=-s * size.clear / 2 + s * size.gap, z=d, w=size.w, h=size.h, t=t,
        max=100 * DEG))
    b, w, h = leaf.b, leaf.w, leaf.h
    skin = K.swatch(ctx.opts.finish or "slate", Obj(roughness=0.52))
    n(K.roundedBox(b, skin, 0, h / 2, 0, w, h, t, Obj(radius=0.003, segments=2)), "slab")
    buttHinges(K, leaf.node, brightSteel(K), name, [0.2, h / 2, h - 0.2], Obj(z=0.003, r=0.0065, length=0.1))
    x = s * (w / 2 - 0.06)
    bothFaces(leaf, lambda f, z: leverHandle(K, b, brightSteel(K), name, Obj(x=x, y=1.0, z=z, face=f, s=s)),
        Obj(motion="turn", turn=45 * DEG, returnTorque=0.9))
    for f in [1, -1]:
        keyhole(K, b, brightSteel(K), m.recess, name, Obj(x=x, y=0.925, z=f * t / 2, face=f, r=0.019))
        n(K.boxOn(b, brightSteel(K), 0, 0.008, f * (t / 2 + 0.0007), w - 0.03, 0.22, 0.0014), "kick")
    leaf.latch = Obj(release=38 * DEG, angle=2.5 * DEG)
    if ctx.opts.closer is not False:
        surfaceCloser(ctx, leaf, d)
        leaf.closer = Obj(size=default(get(closerFor(min(w, 1.6), 46), "size"), 4), latchAngle=12 * DEG)
    return finishDoor(ctx, size, frame, [leaf], Obj(type="hinged", times=CLOSER if leaf.closer else SWING))

def glassLeaf(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    # Patch fittings stand proud of the glass, so the leaf keeps a wider gap than a timber one.
    size = measure(ctx, Obj(lining=0.03, gap=0.009, depth=0.1))
    d = size.depth / 2
    frame = casing(ctx, size, Obj(material=brightSteel(K), profile=barProfile(0, 0.03, -d, d)))
    lunette(ctx, size, brightSteel(K))
    s = handOf(ctx.opts)
    t = 0.012
    leaf = hang(ctx, "leaf", Obj(s=s, x=-s * size.clear / 2 + s * size.gap, z=t / 2, w=size.w, h=size.h, t=t,
        max=90 * DEG))
    b, w, h = leaf.b, leaf.w, leaf.h
    n(K.roundedBox(b, m.fresnelGlass, 0, h / 2, 0, w, h, t, Obj(radius=0.002, segments=2)),
        "glass").userData.nxNoOcclude = True
    # Polished edges catch the light and draw the leaf.
    rim = K.swatch("ivory", Obj(roughness=0.25))
    n(moulding(K, b, rim, rectPath(-w / 2, w / 2, 0, h), barProfile(-0.0025, 0.0026, -t / 2 - 0.0002, t / 2 + 0.0002),
        Obj(closed=True)), "edge")
    for y in [0.028, h - 0.028]:
        n(K.roundedBox(b, brightSteel(K), s * (-w / 2 + 0.085), y, 0, 0.17, 0.056, 0.026, Obj(radius=0.003)), "patch")
    n(K.box(g, brightSteel(K), -s * size.clear / 2 + s * 0.14, 0.0015, 0, 0.29, 0.003, 0.1), "floorSpring")
    n(K.cylOn(g, brightSteel(K), leaf.node.position.x + s * 0.012, 0, t / 2, 0.009, 0.014, 16), "floorSpring")
    bothFaces(leaf, lambda f, z: tubePull(K, b, brightSteel(K), name, Obj(x=s * (w / 2 - 0.08), y=1.08, z=z, face=f,
        length=0.62, r=0.0145, reach=0.052)), Obj(motion="fixed"))
    leaf.closer = Obj(size=3, latchAngle=12 * DEG)
    return finishDoor(ctx, size, frame, [leaf], Obj(type="hinged", times=recommendedTimes("swingOpen", "pullOpen",
        "passThrough", "closerSweep", "pushEntry", "pullExit")))

# ── Sliding, revolving ───────────────────────────────────────────────────────
def shojiPanel(ctx, b, opts):
    """Paper screen: a slender frame, a lattice of laths on one side and paper on the other."""
    w, h, t, cols, rows, skirt, material = js_fields(opts, w=undefined, h=undefined, t=0.03, cols=4, rows=8, skirt=0,
        material=undefined)
    K, name, n = ctx.K, ctx.name, ctx.n
    stile = 0.032
    n(moulding(K, b, material, rectPath(-w / 2, w / 2, 0, h), barProfile(-stile, stile, -t / 2, t / 2),
        Obj(closed=True)), "frame")
    base = stile + skirt
    if skirt:
        n(K.boxOn(b, material, 0, base - 0.012, 0, w - 2 * stile, 0.024, t * 0.9), "waist")
        n(K.boxOn(b, material, 0, stile, 0, w - 2 * stile, skirt - 0.012, 0.007), "skirt")
    y0 = base + (0.012 if skirt else 0)
    laths = []
    iw, ih = w - 2 * stile, h - stile - y0
    for i in irange(1, cols):
        laths.append(K.boxOn(b, material, -iw / 2 + div(iw * i, cols), y0, 0.0065, 0.0075, ih, 0.0115))
    for i in irange(1, rows):
        laths.append(K.box(b, material, 0, y0 + div(ih * i, rows), 0.0055, iw, 0.0075, 0.0095))
    fuse(K, b, laths, f"{text(name)}.lath")
    paper = K.mat(K.palette.parchment, 0.92, 0, Obj(name="shojiPaper", emissive=K.palette.parchment,
        emissiveIntensity=0.16))
    n(K.boxOn(b, paper, 0, y0, -0.0005, iw, ih, 0.0008), "paper")

# Shallow round finger recess in a lath frame.
def fingerPull(ctx, b, x, y, z, face):
    K, m, n = ctx.K, ctx.m, ctx.n
    o = n(moulding(K, b, m.bronzeDark, circlePath(x, y, 0.017, 24), [[-0.004, z - face * 0.004], [-0.004,
        z + face * 0.0012], [0.005, z + face * 0.0022], [0.006, z - face * 0.004]], Obj(closed=True)), "recess")
    n(plate(K, b, m.bronzeDark, circlePath(x, y, 0.013, 20), z - face * 0.007, z - face * 0.0045), "recess")
    return o

def slidePull(b, name, x, y, z, face, along=undefined):
    return Obj(anchor=Obj(node=b, name=name, at=[x, y, z], y=[0, 1, 0], z=[0, 0, face], kind="pull", motion="fixed",
        arm=0, min=None, max=None, radius=0.012, length=0.04, returnTorque=None, handPose="handle_grip"),
        note=Obj(face=face, sign=0), along=along)

def shojiPair(ctx=undefined, *_):
    K, m, g, n = ctx.K, ctx.m, ctx.g, ctx.n
    size = measure(ctx, Obj(lining=0.05, leaves=2, gap=0, depth=0.12))
    wood = m.pine
    d = size.depth / 2
    clear = size.clear
    path = openingPath(clear, size.clearH)
    n(moulding(K, g, wood, path, barProfile(0, 0.05, -d, d)), "lining")
    lunette(ctx, size, wood)
    n(K.boxOn(g, wood, 0, 0, 0, clear, 0.012, size.depth), "sill")
    for z in [-0.036, 0, 0.036]:
        n(K.boxOn(g, wood, 0, size.clearH - 0.02, z, clear, 0.02, 0.008), "groove")
    h = size.clearH - 0.018 - 0.013
    w = clear / 2 + 0.016
    travel = clear - w
    def fn(item, i):
        sx, z = take(item, 2)
        node = K.dynamic(g, f"{text(ctx.name)}.panel.{text(i)}", sx * (clear / 2 - w / 2), 0.013, z)
        shojiPanel(ctx, node, Obj(w=w, h=h, cols=4, rows=9, skirt=0.28, material=wood))
        px = sx * (-w / 2 + 0.016) * -1
        y = 0.86
        def fn(f):
            fingerPull(ctx, node, px, y, f * 0.03 / 2, f)
            return slidePull(node, f"panel{text(i)}.{"front" if f > 0 else "back"}", px, y, f * 0.03 / 2, f)
        handles = [fn(v) for v in [1, -1]]
        return Obj(id=f"panel{text(i)}", node=node, home=node.position.x, x=node.position.x, y=0.013, z=z, along=[-sx,
            0, 0], min=0, max=travel, handles=handles, mu=0.3, w=w, h=h, d=0.03, sweep=False)
    slides = map_with([[-1, 0.018], [1, -0.018]], fn)
    def setPanel(i, v):
        p = js_at(slides, i)
        if p:
            p.node.position.x = p.home + p.along[0] * clamp(v, 0, travel)
    def setSlide(i, v=undefined, *_):
        if v is undefined:
            v = 0
        return setPanel(i, v)
    def setOpen(v, second=undefined, *_):
        if second is undefined:
            second = 0
        setPanel(0, v)
        setPanel(1, second)
    wide = clear / 2
    return finishOpening(ctx, Obj(type="sliding", slides=slides, times=SLIDE, api=Obj(setSlide=setSlide,
        setOpen=setOpen), solids=[solidSpan("jambLeft", -wide - 0.05, -wide, 0, size.clearH, -d, d),
        solidSpan("jambRight", wide, wide + 0.05, 0, size.clearH, -d, d), solidSpan("head", -wide - 0.05, wide + 0.05,
        size.clearH, size.H, -d, d)], gaze=[[0, 0.9, 0], [0, 1.4, 0]], info=Obj(leafWidth=w, leafHeight=h,
        thickness=0.03, clearWidth=travel, clearHeight=h, travel=travel), anchors=Obj(leaf=slides[0].node,
        leafRight=slides[1].node)))

def barnSlider(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    row, opts = ctx.row, ctx.opts
    hole = opts.opening
    over = 0.06
    w = hole.w + 2 * over if hole else row.leaf.w if nil(opts.leafWidth) else opts.leafWidth
    h = hole.h + over if hole else row.leaf.h if nil(opts.leafHeight) else opts.leafHeight
    for v, range_, what in [[w, row.leaf.fits.w, "wide"], [h, row.leaf.fits.h, "high"]]:
        if v < range_[0] or v > range_[1]:
            raise RangeError(f"createDoor {text(name)}: {text(row.id)} would need a leaf {fixed(v, 3)} m {text(what)}; it is made from {text(range_[0])} to {text(range_[1])} m")
    clear = w - 2 * over
    depth = default(get(hole, "depth"), 0.13)
    d = depth / 2
    s = handOf(opts)
    lining = 0.022
    n(moulding(K, g, m.pine, openingPath(clear - 2 * lining, h - over - lining), barProfile(0, lining, -d, d)),
        "lining")
    t = 0.044
    wall = d + 0.022  # the leaf hangs clear of the wall face
    node = K.dynamic(g, f"{text(name)}.leaf", 0, 0.014, wall + t / 2)
    boards = iround(w / 0.15)
    bw = div(w, boards)
    for i in range(boards):
        n(plate(K, node, m.pine, rectPath(-w / 2 + i * bw + 0.001, -w / 2 + (i + 1) * bw - 0.001, 0, h), -t / 2,
            t / 2 - 0.02, Obj(bevel=0.003)), "plank")
    z = t / 2 - 0.01
    rail = 0.13
    n(moulding(K, node, m.pine, rectPath(-w / 2, w / 2, 0, h), barProfile(-0.11, 0.11, z - 0.01, z + 0.01),
        Obj(closed=True)), "brace")
    n(K.box(node, m.pine, 0, h / 2, z, w - 0.22, rail, 0.02), "brace")
    for a, c in [[0.11, h / 2 - rail / 2], [h / 2 + rail / 2, h - 0.11]]:
        # Diagonal braces run from the foot on the trailing side, cut to the corners.
        x0, x1 = -s * (w / 2 - 0.11), s * (w / 2 - 0.11)
        e = div(0.055, cos(math.atan2(c - a, abs(x1 - x0))))
        n(plate(K, node, m.pine, filter_with([[x0, a], [x0, a + e * 1.6], [x1 - sign(x1) * 0.0, c], [x1, c], [x1,
            c - e * 1.6], [x0, a]], lambda p, i, l: i == 0 or js_at(p, 0) != js_at(js_at(l, i - 1), 0) or js_at(p,
            1) != js_at(js_at(l, i - 1), 1))[0:5], z - 0.01, z + 0.009), "brace")
    # Flat track on stand-offs, two strap hangers with rolling wheels.
    railY = h + 0.105
    railZ = wall + t / 2
    track = 2 * w + 0.06
    cx = s * w / 2
    n(K.box(g, m.castIron, cx, railY, railZ, track, 0.042, 0.008), "track")
    posts = []
    for i in range(5):
        posts.append(K.rod(g, m.castIron, [cx - track / 2 + 0.08 + i * (track - 0.16) / 4, railY, d],
            [cx - track / 2 + 0.08 + i * (track - 0.16) / 4, railY, railZ + 0.012], 0.0115, 12))
    for e in [-1, 1]:
        posts.append(K.box(g, m.castIron, cx + e * track / 2 - e * 0.02, railY + 0.03, railZ, 0.03, 0.05, 0.03))
    fuse(K, g, posts, f"{text(name)}.standoff")
    wheels = []
    R = 0.046
    for e in [-1, 1]:
        x = e * (w / 2 - 0.16)
        n(K.boxOn(node, m.castIron, x, h - 0.24, t / 2 + 0.003, 0.05, 0.42, 0.006), "hanger")
        for y in [h - 0.19, h - 0.08]:
            n(K.egg(node, m.castIron, x, y, t / 2 + 0.006, 0.012, 0.012, 0.007, 10), "bolt")
        wheel = K.dynamic(node, f"{text(name)}.wheel", x, railY - 0.014 + 0.021 + R, 0)
        n(K.cyl(wheel, m.castIron, 0, 0, 0, R, 0.018, 28), "wheel").rotation.x = PI / 2
        for i in range(4):
            n(K.cyl(wheel, m.steel, 0.026 * cos(i * PI / 2), 0.026 * sin(i * PI / 2), 0, 0.006, 0.021, 10),
                "hub").rotation.x = PI / 2
        n(K.box(node, m.castIron, x, railY - 0.014 + 0.021 + R - 0.03, t / 2 + 0.003, 0.05, 0.12, 0.006), "hanger")
        n(K.rod(node, m.castIron, [x, railY - 0.014 + 0.021 + R, 0], [x, railY - 0.014 + 0.021 + R, t / 2 + 0.012],
            0.008, 12), "axle")
        wheels.append(wheel)
    hx = -s * (w / 2 - 0.055)
    front = tubePull(K, node, m.castIron, name, Obj(x=hx, y=1.0, z=t / 2, face=1, length=0.32, r=0.011, reach=0.046))
    # The far side has a flush pull, set in so that it shows in the clear opening of the shut door.
    fx = -s * (clear / 2 - lining - 0.036)
    fingerPull(ctx, node, fx, 1.0, -t / 2, -1)
    handles = [leafHandle(front, Obj(name="leaf.front", motion="fixed")), slidePull(node, "leaf.back", fx, 1.0, -t / 2,
        -1)]
    # It stops while the flush pull is still in reach, or nobody could shut the door behind them.
    travel = clear - 2 * lining - 0.072
    def setSlide(v, *_):
        x = clamp(v, 0, travel)
        node.position.x = s * x
        for i in range(len(wheels)):
            wheels[i].rotation.z = -s * x / R
    setOpen = setSlide
    return finishOpening(ctx, Obj(type="sliding", times=SLIDE, api=Obj(setSlide=setSlide, setOpen=setOpen),
        slides=[Obj(id="leaf", set="setSlide", node=node, x=0, y=0.014, z=wall + t / 2, along=[s, 0, 0], min=0,
        max=travel, handles=handles, mu=0.02, w=w, h=h, d=t + 0.06)], solids=[solidSpan("jambLeft", -clear / 2,
        -clear / 2 + lining, 0, h - over, -d, d), solidSpan("jambRight", clear / 2 - lining, clear / 2, 0, h - over, -d,
        d), solidSpan("track", cx - track / 2, cx + track / 2, railY - 0.03, railY + 0.03, d + 0.001, railZ + 0.01)],
        gaze=[[hx, 1, wall], [0, 1.5, 0]], info=Obj(leafWidth=w, leafHeight=h, thickness=t,
        clearWidth=clear - 2 * lining, clearHeight=h - over - lining, travel=travel), anchors=Obj(leaf=node)))

def revolving(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    opts, row = ctx.opts, ctx.row
    R = (row.leaf.w * 2 + 0.16 if nil(opts.diameter) else opts.diameter) / 2
    h = row.leaf.h if nil(opts.leafHeight) else opts.leafHeight
    wings = default(opts.wings, 4)
    if wings != 3 and wings != 4:
        raise RangeError(f"createDoor {text(name)}: a revolving door has 3 or 4 wings (got {text(wings)})")
    skin = m.bronzeDark
    arc = 62 * DEG  # half angle of each curved side wall
    wallT = 0.05
    Ro = R + wallT
    for sx in [0, 1]:
        # `curvedArcSolid` measures from -X; the walls stand left and right of the way through.
        t0 = -arc / 2 + sx * PI
        span = Obj(cx=0, cz=0, t0=t0, t1=t0 + arc, segs=24)
        n(K.curvedArcSolid(g, m.fresnelGlass, merge(span, rIn=R + 0.018, rOut=R + 0.03, yBot=0.12, yTop=h)),
            "curved").userData.nxNoOcclude = True
        n(K.curvedArcSolid(g, skin, merge(span, rIn=R, rOut=Ro, yBot=0.012, yTop=0.12)), "drum")
        n(K.curvedArcSolid(g, skin, merge(span, rIn=R, rOut=Ro, yBot=h, yTop=h + 0.05)), "drum")
        for u in [0, 0.5, 1]:
            a = t0 + arc * u
            n(K.boxOn(g, skin, -(R + wallT / 2) * cos(a), 0.012, (R + wallT / 2) * sin(a), 0.042, h - 0.012,
                wallT + 0.012), "post").rotation.y = a
    n(K.cylOn(g, m.terrazzo, 0, 0, 0, Ro + 0.03, 0.012, 64), "mat")
    n(K.cylOn(g, skin, 0, h + 0.05, 0, Ro + 0.03, 0.32, 64), "canopy")
    for y in [h + 0.08, h + 0.34]:
        n(K.lathe(g, m.brass, [[Ro + 0.028, y], [Ro + 0.038, y], [Ro + 0.038, y + 0.02], [Ro + 0.028, y + 0.02],
            [Ro + 0.028, y]], 0, 0, 0, 64), "band")
    rotor = K.dynamic(g, f"{text(name)}.rotor", 0, 0, 0)
    n(K.cylOn(rotor, skin, 0, 0.014, 0, 0.034, h - 0.014, 20), "shaft")
    n(K.cylOn(g, brightSteel(K), 0, 0.011, 0, 0.02, 0.012, 20), "floorPivot")
    handles = []
    x0 = 0.03
    x1 = R - 0.012
    ww = x1 - x0
    for i in irange(wings):
        wing = K.group(rotor)
        wing.rotation.y = div(i * 2 * PI, wings) + PI / 4
        wing.name = f"{text(name)}.wing"
        c = (x0 + x1) / 2
        n(moulding(K, wing, skin, rectPath(x0, x1, 0.024, h - 0.012), barProfile(-0.052, 0.052, -0.021, 0.021),
            Obj(closed=True)), "wingFrame")
        n(K.boxOn(wing, skin, c, 0.076, 0, ww - 0.104, 0.16, 0.034), "wingKick")
        n(K.boxOn(wing, m.fresnelGlass, c, 0.236, 0, ww - 0.104, h - 0.3, 0.008), "glass").userData.nxNoOcclude = True
        n(K.boxOn(wing, m.rubber, x1 + 0.004, 0.03, 0, 0.007, h - 0.05, 0.008), "seal")
        # The walker follows the wing ahead, so the bar stands on its trailing face.
        y = 1.04
        parts = [K.rod(wing, m.brass, [x0 + 0.07, y, 0.07], [x1 - 0.026, y, 0.07], 0.015, 16)]
        for x in [x0 + 0.1, x1 - 0.026]:
            parts.append(K.rod(wing, m.brass, [x, y, 0.018], [x, y, 0.071], 0.009, 10))
        fuse(K, wing, parts, f"{text(name)}.pushBar")
        handles.append(Obj(anchor=Obj(node=wing, name=f"wing{i}", at=[x0 + ww * 0.7, y, 0.07], y=[1, 0, 0], z=[0, 0, 1],
            kind="bar", motion="push", arm=0, min=None, max=None, radius=0.015, length=ww - 0.12, returnTorque=None,
            handPose="handle_grip"), note=Obj(face=1, sign=0)))
    def setTurn(q=undefined, *_):
        rotor.rotation.y = q
    setOpen = setTurn
    def post(sx, *_):
        return solidSpan("drumLeft" if sx < 0 else "drumRight", sx * (Ro + 0.006), sx * R * cos(arc / 2), 0, h,
            -R * sin(arc / 2), R * sin(arc / 2))
    return finishOpening(ctx, Obj(type="revolving", times=recommendedTimes("halfTurn", "passThrough"),
        api=Obj(setTurn=setTurn, setOpen=setOpen), rotor=Obj(node=rotor, wings=wings, radius=R, height=h, maxSpeed=1.2,
        handles=handles), solids=[post(-1), post(1)], gaze=[[R * 0.4, 1.04, R], [0, 1.5, 0]], info=Obj(diameter=2 * R,
        leafWidth=ww, leafHeight=h, wings=wings, clearWidth=2 * R * cos(arc / 2 + PI / 5)), anchors=Obj(leaf=rotor)))

BUILDERS = Obj({"door.plank_great": plankGreat, "door.oak_panelled": oakGrid, "door.six_panel": sixPanel,
    "door.salon_pair": salonPair, "door.carved_leaf": carvedLeaf, "door.star_pair": starPair,
    "door.swahili_pair": swahiliPair, "door.bronze_pair": bronzePair, "door.deco_metal": decoMetal,
    "door.flush_lever": flushLever, "door.glass_leaf": glassLeaf, "door.shoji_pair": shojiPair,
    "door.barn_slider": barnSlider, "door.revolving": revolving})

def createDoor(K, parent, opts=undefined, *_):
    """Door of the catalog, by `variant` id (`'door.six_panel'` or `'six_panel'`). Options: `name`,
    `x`, `y`, `z`, `yaw`, `hinge` 'left' or 'right', `leafWidth`, `leafHeight`, `opening`,
    `clearance: false` to leave out the swept volumes, and per type `head`, `finish`, `closer`,
    `wings`, `diameter`.
    """
    if opts is undefined:
        opts = Obj()
    id = (opts.variant if includes(opts.variant, ".")
        else f"door.{text(opts.variant)}") if truthy(opts.variant) else "door.six_panel"
    build = BUILDERS[id] if has_own(BUILDERS, id) else None
    if not build:
        raise RangeError(f"createDoor: unknown variant \"{text(opts.variant)}\" (expected one of {join(keys(BUILDERS), ", ")})")
    return build(begin(K, parent, opts, "Door", DOOR_VARIANTS[id]))

# ── Small relatives ──────────────────────────────────────────────────────────
def createCabinetUnit(K, parent, opts=undefined, *_):
    """Two-door kitchen cabinet with a shelf behind; the doors open to 110 degrees on their own."""
    if opts is undefined:
        opts = Obj()
    ctx = begin(K, parent, opts, "CabinetUnit", DOOR_VARIANTS["storage.cabinet_unit"])
    m, g, name, n = ctx.m, ctx.g, ctx.name, ctx.n
    width, depth, topY = js_fields(opts, width=0.8, depth=0.58, topY=0.9)
    paint = K.swatch("taupe", Obj(roughness=0.6))
    side = 0.018
    top = topY - 0.03
    n(K.boxOn(g, K.swatch("taupe", Obj(roughness=0.6, shaded=True)), 0, 0, -0.025, width - 0.02, 0.1, depth - 0.07),
        "plinth")
    for sx in [-1, 1]:
        n(K.boxOn(g, paint, sx * (width / 2 - side / 2), 0.1, -0.011, side, top - 0.1, depth - 0.022), "side")
    for y in [0.1, 0.49]:
        n(K.boxOn(g, m.pine, 0, y, -0.011, width - 2 * side, side, depth - 0.022), "shelf")
    n(K.boxOn(g, m.pine, 0, 0.1 + side, -depth / 2 + 0.006, width - 2 * side, top - 0.1 - side, 0.008), "back")
    n(K.boxOn(g, paint, 0, top - 0.03, depth / 2 - 0.05, width - 2 * side, 0.03, 0.06), "rail")
    n(K.roundedSlab(g, m.oak, 0, top, 0.006, width + 0.02, 0.03, depth + 0.03, 0.006), "top")
    w = width / 2 - 0.003
    h = top - 0.106
    t = 0.02
    def fn(s):
        leaf = hang(ctx, "left" if s > 0 else "right", Obj(s=s, x=-s * (width / 2 - 0.0015), z=depth / 2, w=w, h=h, t=t,
            max=110 * DEG, y0=0.103))
        framedLeaf(ctx, leaf, Obj(stile=0.058, cols=1, rails=[[0, 0.058], [h - 0.058, h]], material=paint, slope=0.02,
            bead=0.006, field=0.3))
        built = knobHandle(K, leaf.b, m.brass, name, Obj(x=s * (w / 2 - 0.029), y=h - 0.1, z=t / 2, face=1, r=0.0145,
            reach=0.028))
        leaf.handles.append(leafHandle(built, Obj(name=f"{text(leaf.id)}.front", motion="fixed")))
        return leaf
    leaves = [fn(v) for v in [1, -1]]
    tagSurface(g, Obj(id=f"{text(name)}.top", type="counter", topY=topY, rect=Obj(minX=-width / 2, maxX=width / 2,
        minZ=-depth / 2, maxZ=depth / 2), edges=Obj(maxZ="user_edge", minZ=opts.backEdge or "free")))
    src = swingSetters(leaves)
    setOpen, setLeaf = src.setOpen, src.setLeaf
    return finishOpening(ctx, Obj(type="double", kind="cabinet", leaves=leaves, times=recommendedTimes("cabinetDoor"),
        api=Obj(setOpen=setOpen, setLeaf=setLeaf), solids=[solidSpan("carcass", -width / 2 - 0.01, width / 2 + 0.01, 0,
        topY, -depth / 2 - 0.009, depth / 2 + 0.021)], gaze=[[0, h, depth / 2]], info=Obj(width=width, depth=depth,
        topY=topY, leafWidth=w, leafHeight=h, thickness=t, maxAngle=110 * DEG), anchors=Obj(leaf=leaves[0].node,
        leafRight=leaves[1].node)))

def createDrawerUnit(K, parent, opts=undefined, *_):
    """Chest of drawers with real drawer boxes on runners; each opens to four fifths of its length."""
    if opts is undefined:
        opts = Obj()
    ctx = begin(K, parent, opts, "DrawerUnit", DOOR_VARIANTS["storage.drawer_unit"])
    m, g, name, n = ctx.m, ctx.g, ctx.name, ctx.n
    width, depth, topY, drawers = js_fields(opts, width=0.76, depth=0.46, topY=0.86, drawers=4)
    if not is_integer(drawers) or drawers < 2 or drawers > 6:
        raise RangeError(f"createDrawerUnit {text(name)}: drawers must be a whole number from 2 to 6 (got {text(drawers)})")
    side = 0.02
    top = topY - 0.026
    foot = 0.09
    for sx in [-1, 1]:
        n(K.boxOn(g, m.walnut, sx * (width / 2 - side / 2), 0, 0, side, top, depth), "side")
    n(K.boxOn(g, m.walnut, 0, 0, depth / 2 - 0.02, width - 2 * side, foot, 0.022), "plinth")
    n(K.boxOn(g, m.pine, 0, foot, -depth / 2 + 0.005, width - 2 * side, top - foot, 0.008), "back")
    n(K.roundedSlab(g, m.walnut, 0, top, 0.004, width + 0.024, 0.026, depth + 0.026, 0.008), "top")
    gap = 0.004
    iw = width - 2 * side - 0.006
    fh = div(top - foot - gap * (drawers + 1), drawers)
    travel = (depth - 0.03) * 0.8
    slides = []
    for i in irange(drawers):
        y = foot + gap + i * (fh + gap)
        if i:
            n(K.boxOn(g, m.pine, 0, y - gap, -0.01, width - 2 * side, gap * 0.8, depth - 0.05), "dustboard")
        node = K.dynamic(g, f"{text(name)}.drawer.{i}", 0, y, depth / 2)
        bh = fh - 0.034
        bd = depth - 0.036
        n(K.roundedBox(node, m.walnut, 0, fh / 2, -0.009, iw, fh, 0.018, Obj(radius=0.003, segments=2)), "front")
        for sx in [-1, 1]:
            n(K.boxOn(node, m.pine, sx * (iw / 2 - 0.007), 0.006, -0.018 - bd / 2, 0.01, bh, bd), "box")
        n(K.boxOn(node, m.pine, 0, 0.006, -0.018 - bd + 0.005, iw - 0.026, bh, 0.01), "box")
        n(K.boxOn(node, m.pine, 0, 0.008, -0.018 - bd / 2, iw - 0.026, 0.006, bd - 0.012), "box")
        # Two swan-neck pulls; one hand takes the nearer, two hands a full drawer.
        pulls = []
        handles = []
        for sx in [-1, 1]:
            x = sx * iw * 0.27
            for e in [-1, 1]:
                pulls.append(K.cyl(node, m.brass, x + e * 0.036, fh / 2 + 0.008, 0.006, 0.0075, 0.014, 12))
            for o in pulls[-2:]:
                o.rotation.x = PI / 2
            pulls.append(K.pipe(node, m.brass, [[x - 0.036, fh / 2 + 0.008, 0.012], [x - 0.036, fh / 2 - 0.006, 0.021],
                [x - 0.02, fh / 2 - 0.015, 0.025], [x + 0.02, fh / 2 - 0.015, 0.025], [x + 0.036, fh / 2 - 0.006,
                0.021], [x + 0.036, fh / 2 + 0.008, 0.012]], 0.0042, 9, False, 30))
            handles.append(Obj(anchor=Obj(node=node, name=f"drawer{i}.{"left" if sx < 0 else "right"}", at=[x,
                fh / 2 - 0.015, 0.025], y=[1, 0, 0], z=[0, 0, 1], kind="pull", motion="pull", arm=0, min=0, max=travel,
                radius=0.0042, length=0.06, returnTorque=None, handPose="handle_grip"), note=Obj(face=1, sign=0)))
        fuse(K, node, pulls, f"{text(name)}.swanNeck")
        slides.append(Obj(id=f"drawer{i}", node=node, home=depth / 2, x=0, y=y, z=depth / 2, along=[0, 0, 1], min=0,
            max=travel, handles=handles, mu=0.3, w=iw, h=fh, d=0.05))
    def setSlide(i, v=undefined, *_):
        if v is undefined:
            v = 0
        s = js_at(slides, i)
        if s:
            s.node.position.z = s.home + clamp(v, 0, travel)
    tagSurface(g, Obj(id=f"{text(name)}.top", type="counter", topY=topY, rect=Obj(minX=-width / 2, maxX=width / 2,
        minZ=-depth / 2, maxZ=depth / 2), edges=Obj(minZ=opts.backEdge or "free")))
    return finishOpening(ctx, Obj(type="drawer", kind="cabinet", slides=slides, times=recommendedTimes("drawer"),
        api=Obj(setSlide=setSlide), solids=[solidSpan("carcass", -width / 2 - 0.012, width / 2 + 0.012, 0, topY,
        -depth / 2 - 0.009, depth / 2 + 0.017)], gaze=[[0, topY * 0.7, depth / 2]], info=Obj(width=width, depth=depth,
        topY=topY, drawers=drawers, travel=travel), anchors=Obj(drawers=[s.node for s in slides])))

DOOR_CATALOG = freeze_data(Obj(createDoor=createDoor, createCabinetUnit=createCabinetUnit,
    createDrawerUnit=createDrawerUnit))

# Citations for the door rows beyond the shared registry.
DOOR_SOURCES = freeze_data(merge(OPERATION_SOURCES,
    VAM84679="Victoria and Albert Museum, record O84679, oak door with iron strap hinges, England, about 1500-30 (81 kg)",
    VAM133856="Victoria and Albert Museum, record O133856, oak panelled door, England, 1600-25",
    VAM1304458="Victoria and Albert Museum, record O1304458, mahogany door and door case, London, 1733-40",
    MET207753="The Metropolitan Museum of Art, object 207753, pair of carved oak salon doors, France, about 1710",
    MET447633="The Metropolitan Museum of Art, object 447633, carved cypress door, Central Asia, late 15th century (57.6 kg)",
    MET444812="The Metropolitan Museum of Art, object 444812, pair of minbar doors, Cairo, about 1325-30 (36-54 kg)",
    MET930777="The Metropolitan Museum of Art, object 930777, carved door, Swahili coast, mid to late 19th century",
    VAM40946="Victoria and Albert Museum, record O40946, cast of bronze double doors, Italy, 12th century",
    VAM138142="Victoria and Albert Museum, records O138142 and O97292, lacquered lift panels and enamelled surround, London, 1922-28",
    HMDOOR="Door Closers USA, How much does a hollow metal door weigh (weight by gauge and core)",
    TANIHATA="Tanihata Co., Kumiko basic specifications (lath and frame sizes)",
    CSREVOLVE="The Construction Specifier, The ins and outs of revolving doors (diameters and wings)"))

def leafSize(w, t, h, basis, src, fits, mass=None, extra=undefined):
    if extra is undefined:
        extra = Obj()
    return merge(Obj(w=w, t=t, h=h, basis=basis, src=src, fits=fits, mass=mass), extra)
IVORY_OAK = Obj({"swatch.ivory": Obj(material="oak")})

# `dims` and `mass` describe the built object, frame included. `leaf` keeps the researched leaf:
# its size, the sizes the type is made in (`fits`), and a recorded or published mass where one
# exists, for a single leaf unless `massOf` says otherwise.
DOOR_VARIANTS = defineVariants([designRow(Obj(id="door.plank_great", family="door", form="framed",
    label="Plank great door on strap hinges", factory="createDoor", options=Obj(variant="door.plank_great"),
    eraStart=1300, eraEnd=1650, culture=["english", "european"], style="gothic", size=[1.676, 0.186, 2.441], kg=375,
    range=Obj(w=[1.1, 1.95], d=[0.15, 0.42], h=[1.95, 2.8]), materials=["oak", "castIron", "limestone"],
    src=["VAM84679", "DESIGN"], leaf=leafSize(1.45, 0.056, 2.32, "rec", "VAM84679", Obj(w=[0.85, 1.7], h=[1.8, 2.6]),
    Obj(value=81, basis="rec", src="VAM84679"), Obj(head="round")))), designRow(Obj(id="door.oak_panelled",
    family="door", form="framed", label="Joined oak door of small panels", factory="createDoor",
    options=Obj(variant="door.oak_panelled"), eraStart=1560, eraEnd=1680, culture=["english"], style="jacobean",
    size=[0.823, 0.122, 2.043], kg=64.6, range=Obj(w=[0.75, 1.3], d=[0.1, 0.4], h=[1.8, 3]), materials=["oak",
    "castIron"], src=["VAM133856", "DESIGN"], leaf=leafSize(0.627, 0.034, 1.937, "rec", "VAM133856", Obj(w=[0.55, 1],
    h=[1.6, 2.3])))), designRow(Obj(id="door.six_panel", family="door", form="framed", label="Six-panel mahogany door",
    factory="createDoor", options=Obj(variant="door.six_panel"), eraStart=1720, eraEnd=1840, culture=["british",
    "american"], style="georgian", size=[1.016, 0.238, 2.106], kg=58, range=Obj(w=[0.85, 1.5], d=[0.14, 0.45], h=[1.95,
    3.2]), materials=["mahogany", "pine", "brass"], src=["VAM1304458", "DESIGN"], leaf=leafSize(0.762, 0.044, 1.981,
    "rec", "VAM1304458", Obj(w=[0.62, 1], h=[1.8, 2.5]), Obj(value=27, basis="calc", src="VAM1304458")),
    body=Obj(material=Obj({"swatch.ivory": Obj(material="pine")})))), designRow(Obj(id="door.salon_pair", family="door",
    form="framed", label="Tall gilded salon double doors", factory="createDoor", options=Obj(variant="door.salon_pair"),
    eraStart=1700, eraEnd=1780, culture=["french"], style="regence", size=[1.707, 0.266, 3.197], kg=252,
    range=Obj(w=[1.3, 2.2], d=[0.16, 0.45], h=[2.3, 4.1]), materials=["oak", "poplar", "brass"], src=["MET207753",
    "DESIGN"], leaf=leafSize(0.711, 0.045, 3.048, "rec", "MET207753", Obj(w=[0.5, 0.95], h=[2.1, 3.6])),
    body=Obj(material=IVORY_OAK, mesh=Obj(gilt=Obj(material="poplar"))))), designRow(Obj(id="door.carved_leaf",
    family="door", form="framed", label="Carved cypress door in three fields", factory="createDoor",
    options=Obj(variant="door.carved_leaf"), eraStart=1400, eraEnd=1600, culture=["central_asian", "timurid"],
    style="timurid", size=[0.927, 0.152, 2.164], kg=68.4, range=Obj(w=[0.8, 1.3], d=[0.12, 0.42], h=[1.9, 3.1]),
    materials=["cypress", "bronze", "castIron"], src=["MET447633", "DESIGN"], leaf=leafSize(0.781, 0.064, 2.083, "rec",
    "MET447633", Obj(w=[0.62, 1], h=[1.75, 2.5]), Obj(value=57.6, basis="rec", src="MET447633")),
    body=Obj(material=Obj(walnut=Obj(material="cypress"))))), designRow(Obj(id="door.star_pair", family="door",
    form="framed", label="Pair with twelve-fold star marquetry", factory="createDoor",
    options=Obj(variant="door.star_pair"), eraStart=1290, eraEnd=1500, culture=["egyptian", "mamluk"], style="mamluk",
    size=[1.048, 0.146, 2.048], kg=75.3, range=Obj(w=[0.9, 1.7], d=[0.12, 0.42], h=[1.8, 3.1]), materials=["walnut",
    "mahogany", "ebony", "ivory", "bronze"], src=["MET444812", "DESIGN"], leaf=leafSize(0.4445, 0.044, 1.962, "rec",
    "MET444812", Obj(w=[0.38, 0.7], h=[1.7, 2.5]), Obj(value=45, basis="est", src="MET444812", massOf="pair")),
    body=Obj(material=Obj({"swatch.ivory": Obj(material="ivory")})))), designRow(Obj(id="door.swahili_pair",
    family="door", form="framed", label="Bossed door with carved frame and centre post", factory="createDoor",
    options=Obj(variant="door.swahili_pair"), eraStart=1800, eraEnd=1920, culture=["swahili", "east_african"],
    style="swahili", size=[1.56, 0.221, 2.371], kg=240, range=Obj(w=[1.3, 2], d=[0.15, 0.45], h=[2, 3]),
    materials=["teak", "brass", "castIron"], src=["MET930777", "DESIGN"], leaf=leafSize(0.599, 0.05, 2.184, "est",
    "MET930777", Obj(w=[0.45, 0.8], h=[1.75, 2.6])), body=Obj(material=Obj(walnut=Obj(material="teak"))))),
    designRow(Obj(id="door.bronze_pair", family="door", form="bronze", label="Cast bronze doors with relief panels",
    factory="createDoor", options=Obj(variant="door.bronze_pair"), eraStart=1000, eraEnd=1500, culture=["italian",
    "byzantine"], style="romanesque", size=[2.04, 0.256, 3.418], kg=1260, range=Obj(w=[1.5, 2.6], d=[0.15, 0.4], h=[2.4,
    4.3]), materials=["bronze", "brass", "marble"], src=["VAM40946", "DESIGN"], leaf=leafSize(0.888, 0.05, 3.28, "rec",
    "VAM40946", Obj(w=[0.6, 1.15], h=[2.2, 3.7])), 
# A cast shell about 15 mm thick on ribs, not a solid slab.
body=Obj(mesh=Obj(cast=Obj(fill=0.3), grid=Obj(fill=0.5), relief=Obj(fill=0.4))))),
    designRow(Obj(id="door.deco_metal", family="door", form="framed", label="Sunburst metal door in a stepped surround", factory="createDoor", options=Obj(variant="door.deco_metal"), eraStart=1925, eraEnd=1940, culture=["british",
    "american"], style="art_deco", size=[1.124, 0.219, 2.213], kg=118, range=Obj(w=[0.95, 1.5], d=[0.12, 0.42], h=[2,
    3.1]), materials=["bronze", "stainlessSteel", "brass"], src=["VAM138142", "HMDOOR", "DESIGN"], leaf=leafSize(0.914,
    0.045, 2.1, "est", "VAM138142", Obj(w=[0.7, 1.05], h=[1.9, 2.6])), body=Obj(mesh=Obj(slab=Obj(density=560),
    flute=Obj(fill=0.1), ray=Obj(fill=0.3), raySteel=Obj(fill=0.3), lining=Obj(fill=0.14), step=Obj(fill=0.1),
    sun=Obj(fill=0.3), lunetteFrame=Obj(fill=0.1), transom=Obj(fill=0.05))))),
    designRow(Obj(id="door.flush_lever", family="door", form="framed", label="Flush steel door with lever set and closer", factory="createDoor", options=Obj(variant="door.flush_lever"), eraStart=1960, eraEnd=None, culture=["international"], style="modern", size=[1.01,
    0.398, 2.088], kg=82.1, range=Obj(w=[0.75, 1.3], d=[0.12, 0.6], h=[1.95, 3]), materials=["steel",
    "stainlessSteel"], src=["HMDOOR", "ADA404", "DESIGN"], leaf=leafSize(0.914, 0.044, 2.032, "spec", "HMDOOR",
    Obj(w=[0.62, 1.12], h=[1.85, 2.6]), Obj(value=46, basis="calc",
    src="HMDOOR")), body=Obj(material=Obj({"swatch.charcoal": Obj(material="steel", fill=0.12),
    "swatch.slate": Obj(density=520), "swatch.taupe": Obj(density=520), "swatch.umber": Obj(density=520),
    "swatch.ivory": Obj(density=520)}), mesh=Obj(closerBody=Obj(fill=0.55))))),
    designRow(Obj(id="door.glass_leaf", family="door", form="framed", label="Frameless glass door with tube pulls", factory="createDoor", options=Obj(variant="door.glass_leaf"), eraStart=1955, eraEnd=None, culture=["international"], style="modern", size=[0.978,
    0.145, 2.147], kg=94.6, range=Obj(w=[0.75, 1.3], d=[0.09, 0.4], h=[1.95, 3]), materials=["sodaGlass",
    "stainlessSteel"], src=["MAKERS", "DESIGN"], leaf=leafSize(0.9, 0.012, 2.1, "spec", "MAKERS", Obj(w=[0.62, 1.15],
    h=[1.85, 2.6]), Obj(value=57, basis="calc",
    src="MAKERS")), body=Obj(material=Obj({"swatch.ivory": Obj(material="sodaGlass")}), mesh=Obj(lining=Obj(fill=0.25),
    pull=Obj(fill=0.3), lunetteFrame=Obj(fill=0.15), transom=Obj(fill=0.05))))),
    designRow(Obj(id="door.shoji_pair", family="door", label="Sliding shoji pair", factory="createDoor", options=Obj(variant="door.shoji_pair"), eraStart=1400, eraEnd=None, culture=["japanese"], style="shoin", size=[1.9,
    0.12, 1.858], kg=19.3, range=Obj(w=[1.3, 2.4], d=[0.1, 0.42], h=[1.7, 2.7]), materials=["cedar", "paper",
    "bronze"], src=["TANIHATA", "DESIGN"], leaf=leafSize(0.9, 0.03, 1.8, "est", "TANIHATA", Obj(w=[0.6, 1.1], h=[1.6,
    2.2])), body=Obj(material=Obj(pine=Obj(material="cedar"), shojiPaper=Obj(material="paper", fill=0.15))))),
    designRow(Obj(id="door.barn_slider", family="door", label="Plank barn slider on a flat track", factory="createDoor", options=Obj(variant="door.barn_slider"), eraStart=1900, eraEnd=None, culture=["american"], style="industrial", size=[2.2,
    0.253, 2.348], kg=46.5, range=Obj(w=[1.6, 2.8], d=[0.2, 0.55], h=[2, 2.9]), materials=["pine", "castIron",
    "steel"], src=["DESIGN"], leaf=leafSize(1.07, 0.044, 2.13, "est", "DESIGN", Obj(w=[0.75, 1.4], h=[1.9, 2.6])))),
    designRow(Obj(id="door.revolving", family="door", form="revolving", label="Four-wing revolving door", factory="createDoor", options=Obj(variant="door.revolving"), eraStart=1900, eraEnd=None, culture=["american",
    "international"], style="metropolitan", size=[2.176, 2.176, 2.67], kg=672, range=Obj(w=[1.7, 3.1], d=[1.7, 3.1],
    h=[2.4, 3.2]), materials=["bronze", "sodaGlass", "brass", "concrete", "rubber"], src=["CSREVOLVE",
    "DESIGN"], leaf=leafSize(0.92, 0.042, 2.3, "est", "CSREVOLVE", Obj(w=[0.7, 1.4], h=[2,
    2.6])), body=Obj(mesh=Obj(canopy=Obj(density=70), drum=Obj(fill=0.14), post=Obj(fill=0.14),
    wingFrame=Obj(fill=0.16), wingKick=Obj(fill=0.1), shaft=Obj(fill=0.3), band=Obj(fill=0.4))))),
    designRow(Obj(id="storage.cabinet_unit", family="storage", label="Two-door base cabinet", factory="createCabinetUnit", eraStart=1930, eraEnd=None, culture=["european",
    "american"], style="fitted_kitchen", size=[0.82, 0.617, 0.9], kg=40.9, range=Obj(w=[0.5, 1.3], d=[0.36, 0.75],
    h=[0.8, 1]), anchors=["hinge", "handle"], materials=["birch", "pine", "oak", "brass"], src=["NKBA",
    "DESIGN"], leaf=leafSize(0.397, 0.02, 0.764, "est", "NKBA", Obj(w=[0.24, 0.65], h=[0.6,
    0.9])), body=Obj(material=Obj({"swatch.taupe": Obj(material="birch")}), mesh=Obj(plinth=Obj(material="birch",
    fill=0.15))))),
    designRow(Obj(id="storage.drawer_unit", family="storage", label="Chest of four drawers", factory="createDrawerUnit", eraStart=1680, eraEnd=None, culture=["british",
    "european"], style="georgian", size=[0.784, 0.499, 0.86], kg=31.9, range=Obj(w=[0.5, 1.3], d=[0.36, 0.65], h=[0.6,
    1.3]), anchors=["slider", "handle"], materials=["walnut", "pine", "brass"], src=["DESIGN"], leaf=leafSize(0.714,
    0.018, 0.182, "est", "DESIGN", Obj(w=[0.4, 1.25], h=[0.1, 0.4]))))], Obj(sources=DOOR_SOURCES))
