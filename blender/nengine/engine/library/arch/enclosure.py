# SPDX-License-Identifier: MIT
# Translated from src/library/arch/enclosure.js. Do not edit.
"""Walls, screens and floors. A wall spans local X, stands on y = 0 and keeps its inner face on
z = 0. Openings use the shell format `{ id, kind, u, v, w, h, arch?, recessDepth? }` with `u`
along the wall from its centre and `v` the sill; `profile` names an arch from `ARCH_PROFILES`.
`beyond` (true, or a depth in metres) puts an unlit room behind an opening. Door leaves and
window sashes are separate parts that fit into those openings.
"""
import math
from ...js import (Obj, RangeError, Set, at, default, div, entries, fields as js_fields, filter_with, find_with,
    flat as js_flat, fold, freeze_data, from_entries, irange, iround, length as js_length, map_with, merge, nil, number,
    pairs, push, rem, sort, take, text, truthy, undefined)
from .rules import KAMOI, TATAMI, TATAMI_ROOMS, tatamiLayout
from .geometry import (archRing, bar, beam, block, blockOn, concat, freeSpans, loft, mapSoup, move, openingCurve, plate,
    profileX, scatter, slab, softBlock, turned, wallPieces)
from .parts import (archMaterial, begin, finish, oneOf, positive)

sin = math.sin
cos = math.cos
min_ = min
max_ = max
round = iround
PI = math.pi

def lerp(a=undefined, b=undefined, t=undefined):
    return a + (b - a) * t

def range_(n=undefined, f=undefined, *_):
    return [f(i) for i in irange(n)]

def normalizeOpenings(openings, name, thickness):
    """Completes openings: ids, square-head defaults, and the arch fields the border audit reads."""
    def fn(o, i):
        op = merge(Obj(id=f"{text(name)}.opening.{text(i)}" if nil(o.id) else o.id, kind=default(o.kind, "window"),
            recessDepth=thickness if o.kind == "niche" else 0), o, v=default(o.v, 0))
        curve = openingCurve(op)
        if curve:
            op.arch = True
            op.rise = curve.rise
            op.springY = op.v + op.h - curve.rise
            # The audit tests a semicircle; a pointed or swelling head contains this one.
            op.archRadius = min_(op.w / 2, curve.rise)
        return op
    return map_with(openings, fn)

def local(openings, *_):
    return [merge(o, x=o.u, y=o.v) for o in openings]

# Courses of blocks that stop at the openings, on a core set back by `relief`.
def courses(width, height, opts):
    course, length, relief, gap, openings, seed, wobble, soft, y0, back, jitter, ring = js_fields(opts,
        course=undefined, block=undefined, relief=undefined, gap=undefined, openings=undefined, seed=undefined,
        wobble=0, soft=0.006, y0=0, back=0.008, jitter=0.24, ring=0)
    n = max_(1, round(div(height - y0, course)))
    h = div(height - y0, n)
    out = []
    for j in irange(n):
        a = y0 + j * h
        b = a + h
        for s, e, *_ in freeSpans(width, a, b, [steppedBack(o, a, ring) for o in openings] if ring else openings,
                0.004):
            count = max_(1, round(div(e - s, length))) if length else 1
            cuts = range_(count + 1, lambda i: s if i == 0 else e if i == count else s + div((e - s) * (i + (0.25
                if j % 2 else -0.25) + (scatter(seed, j, i) - 0.5) * jitter), count))
            for i in irange(count):
                z = -wobble * scatter(seed + 7, j, i)
                if cuts[i + 1] - cuts[i] > 0.05:
                    out.append(softBlock(cuts[i] + gap / 2, cuts[i + 1] - gap / 2, a + gap / 2, b - gap / 2,
                        -relief - back, z, soft))
    return concat(*out)

# Width an arched head and its ring still take at height `y`, so courses step up beside it.
def steppedBack(o, y, ring):
    curve = openingCurve(o)
    if not curve:
        return o
    spring = o.y + o.h - curve.rise
    if y <= spring:
        return merge(o, w=o.w + 2 * ring, h=o.h + ring)
    outer = curve.offset(ring)
    def fn(item):
        _, v = take(item, 2)
        return v >= y - spring - 1e-6
    half = max([0, *[abs(u) for u, *_ in filter_with(outer, fn)]])
    return merge(o, w=2 * half + 0.01, h=o.h + ring)

# Dressed stone round an opening: an arch ring, or a lintel and sill.
def dressing(p, material, openings, thickness, w=0.13, proud=0.03):
    depth = thickness + proud * 2
    z = -thickness / 2
    for o in openings:
        curve = openingCurve(o)
        if curve:
            p.add(material, archRing(curve, w, depth, Obj(x=o.x, y=o.y + o.h - curve.rise, z=z)), "surround")
        else:
            p.add(material, softBlock(o.x - o.w / 2 - w, o.x + o.w / 2 + w, o.y + o.h - 0.002, o.y + o.h + w * 1.5,
                -thickness - proud, proud, 0.012), "lintel")
        if o.y > 0.05:
            p.add(material, softBlock(o.x - o.w / 2 - w * 0.7, o.x + o.w / 2 + w * 0.7, o.y - 0.09, o.y + 0.002,
                -thickness - proud, proud * 1.9, 0.012), "sill")

# Wall body behind its facing. Shadow maps keep the faces turned from the light, so a second leaf
# inside the thickness is what stops the sun from grazing the joints on the room side.
def body(p, material=undefined, W=undefined, H=undefined, t=undefined, set_=undefined, ops=undefined, label="core"):
    half = (t - set_) / 2
    for z in [-set_, -set_ - half]:
        for s in wallPieces(Obj(width=W, height=H, thickness=half, openings=ops)):
            p.add(material, move(s, 0, 0, z), label)

# Heights of a strip `[x0, x1]` that no opening crosses.
def freeHeights(x0, x1, height, openings, margin=0.002):
    runs = [[0, height]]
    for o in openings:
        if x1 <= o.x - o.w / 2 + 1e-6 or x0 >= o.x + o.w / 2 - 1e-6:
            continue
        a = o.y - margin
        b = o.y + o.h + margin
        def fn(item):
            s, e = take(item, 2)
            def fn_2(item_2):
                p, q = take(item_2, 2)
                return q - p > 0.03
            return filter_with([[s, min_(e, a)], [max_(s, b), e]], fn_2)
        runs = js_flat([fn(v) for v in runs])
    return runs

def ashlar(p=undefined, W=undefined, H=undefined, t=undefined, ops=undefined, o=undefined, *_):
    body(p, o.stone, W, H, t, 0.022, ops)
    p.add(o.stone, courses(W, H, Obj(course=default(o.course, 0.44), block=default(o.block, 1.05), relief=0.022,
        gap=0.014, openings=ops, seed=o.seed, ring=0.13)), "blocks")
    dressing(p, o.stone, ops, t)

def rammed_earth(p=undefined, W=undefined, H=undefined, t=undefined, ops=undefined, o=undefined, *_):
    body(p, o.stone, W, H, t, 0.03, ops)
    p.add(o.stone, courses(W, H, Obj(course=default(o.course, 0.36), block=0, relief=0.03, gap=0.004, openings=ops,
        seed=o.seed, wobble=0.016, soft=0.012)), "lifts")
    dressing(p, "oak", [q for q in ops if not openingCurve(q)], t, 0.16, 0.012)

def mud_brick(p=undefined, W=undefined, H=undefined, t=undefined, ops=undefined, o=undefined, *_):
    def lean(s, *_):
        def fn(item):
            x, y, z = take(item, 3)
            return [x, y, z * (1 + 0.55 * (1 - div(y, H)))]
        return mapSoup(s, fn)
    for s in wallPieces(Obj(width=W, height=H, thickness=t, openings=ops)):
        p.add(o.stone, lean(s), "wall")
    def fn(item):
        x, y, z = take(item, 3)
        return [x, H + y * t * 0.42, -t / 2 + z * t * 0.5]
    p.add(o.stone, mapSoup(bar([-W / 2 + 0.002, 0, 0], [W / 2 - 0.002, 0, 0], 1, 18), fn), "coping")
    if o.toron is not False:
        n = max_(2, round(W / 0.95))
        def fn_2(item):
            x, y = take(item, 2)
            return all(x < q.x - q.w / 2 - 0.12 or x > q.x + q.w / 2 + 0.12 or y < q.y - 0.1 or y > q.y + q.h + 0.14
                for q in ops)
        poles = filter_with(js_flat(range_(2, lambda j: range_(n, lambda i: [-W / 2 + div(W * (i + 0.5), n),
            H * (0.62 + 0.24 * j)]))), fn_2)
        if len(poles):
            p.add("oak", concat(*[bar([x, y, -t * 0.8], [x, y - 0.012, 0.24], 0.042, 9, 0.036) for x, y, *_ in poles]),
                "toron")
    flat = [q for q in ops if not openingCurve(q)]
    if len(flat):
        p.add("oak", concat(*[softBlock(q.x - q.w / 2 - 0.18, q.x + q.w / 2 + 0.18, q.y + q.h - 0.002, q.y + q.h + 0.13,
            -t * 1.05, 0.014, 0.014) for q in flat]), "lintel")

def half_timber(p=undefined, W=undefined, H=undefined, t=undefined, ops=undefined, o=undefined, *_):
    s = default(o.size, 0.17)
    body(p, "limewash", W, H, t, 0.03, ops, "infill")
    wood = []
    def post(x, y0=undefined, y1=undefined, *_):
        return push(wood, softBlock(x - s / 2, x + s / 2, y0, y1, -t * 0.8, 0, 0.012))
    def rail(x0, x1, y=undefined, h=undefined, *_):
        if h is undefined:
            h = s
        return push(wood, softBlock(x0, x1, y, y + h, -t * 0.78, -0.004, 0.012))
    rail(-W / 2, W / 2, 0, s * 1.15)
    rail(-W / 2, W / 2, H - s * 1.15, s * 1.15)
    edges = js_flat([[q.x - q.w / 2 - s / 2 - 0.002, q.x + q.w / 2 + s / 2 + 0.002] for q in ops])
    n = max_(2, round(div(W, default(o.bay, 1.05))))
    even = [x for x in range_(n + 1, lambda i: lerp(-W / 2 + s / 2, W / 2 - s / 2, div(i,
        n))) if all(abs(x - q.x) > q.w / 2 + s * 1.7 for q in ops)]
    xs = sort([*even, *edges], lambda a, b: a - b)
    for x in xs:
        post(x, 0.01, H - 0.01)
    for q in ops:
        if q.y > 0.05:
            rail(q.x - q.w / 2 - 0.01, q.x + q.w / 2 + 0.01, q.y - s)
        rail(q.x - q.w / 2 - 0.01, q.x + q.w / 2 + 0.01, q.y + q.h)
    mid = H * default(o.rail, 0.52)
    for i, x in enumerate(xs[0:-1]):
        a = x + s / 2
        b = xs[i + 1] - s / 2
        inside = any((a + b) / 2 > q.x - q.w / 2 and (a + b) / 2 < q.x + q.w / 2 for q in ops)
        if inside or b - a < 0.25:
            continue
        rail(a - 0.01, b + 0.01, mid - s / 2)
        # Braces lean toward the middle of the wall, as the frame was stiffened.
        k = 1 if (a + b) / 2 < 0 else -1
        y0 = s
        y1 = mid - s / 2
        wood.append(beam([a if k > 0 else b, y0 + 0.04, -t * 0.38], [b if k > 0 else a, y1 - 0.02, -t * 0.38], t * 0.72,
            s * 0.86))
    p.add(o.stone, concat(*wood), "frame")

def plaster_dado(p=undefined, W=undefined, H=undefined, t=undefined, ops=undefined, o=undefined, *_):
    body(p, o.stone, W, H, t, 0, ops, "wall")
    dado = default(o.dado, 0.92)
    def strip(y0, y1, d, *_):
        return [block(a, b, y0, y1, -0.004, d) for a, b, *_ in freeSpans(W, y0, y1, ops, 0.05)]
    p.add(default(o.panel, "wainscot"), concat(*strip(0.13, dado, 0.014)), "dado")
    p.add("walnut", concat(*strip(0, 0.14, 0.022), *strip(dado - 0.001, dado + 0.045, 0.032), *strip(H - 0.1, H, 0.05)),
        "rails")

def panelled(p=undefined, W=undefined, H=undefined, t=undefined, ops=undefined, o=undefined, *_):
    wood = o.stone
    body(p, wood, W, H, t, 0.012, ops, "wall")
    dado = default(o.dado, 0.86)
    crown = 0.22
    frames = []
    fields = []
    for y0, y1 in [[0.2, dado - 0.05], [dado + 0.13, H - crown - 0.09]]:
        for a, b, *_ in freeSpans(W, y0, y1, ops, 0.12):
            n = max_(1, round(div(b - a, default(o.panelWidth, 0.78))))
            for i in irange(n):
                x0 = lerp(a, b, div(i, n)) + 0.055
                x1 = lerp(a, b, div(i + 1, n)) - 0.055
                if x1 - x0 < 0.16:
                    continue
                def r(e=undefined, *_):
                    return [[x0 + e, y0 + e], [x1 - e, y0 + e], [x1 - e, y1 - e], [x0 + e, y1 - e]]
                frames.append(plate(r(0), 0.044, 0, [r(0.042)]))
                if x1 - x0 > 0.26 and y1 - y0 > 0.3:
                    fields.append(softBlock(x0 + 0.1, x1 - 0.1, y0 + 0.1, y1 - 0.1, -0.016, 0.01, 0.018))
    p.add(default(o.trim, wood), concat(*frames), "mouldings")
    if len(fields):
        p.add(wood, concat(*fields), "fields")
    def strip(y0, y1, d, *_):
        return [softBlock(a, b, y0, y1, -0.02, d, 0.012) for a, b, *_ in freeSpans(W, y0, y1, ops, 0.05)]
    p.add(wood, concat(*strip(0, 0.15, 0.035), *strip(dado, dado + 0.07, 0.045), *strip(H - crown, H - crown * 0.45,
        0.05), *strip(H - crown * 0.47, H, 0.12)), "rails")

def post_plaster(p=undefined, W=undefined, H=undefined, t=undefined, ops=undefined, o=undefined, *_):
    # Plaster set back between exposed posts, tied by a rail at the height of the door lintel.
    s = default(o.size, 0.11)
    set_ = 0.032
    body(p, o.stone, W, H, t, set_, ops, "plaster")
    n = max_(1, round(div(W, 2 * TATAMI.general.short if nil(o.bay) else o.bay)))
    even = [x for x in range_(n + 1, lambda i: lerp(-W / 2 + s / 2, W / 2 - s / 2, div(i,
        n))) if all(abs(x - q.x) > q.w / 2 + s for q in ops)]
    jambs = [x for x in js_flat([[q.x - q.w / 2 - s / 2 - 0.001, q.x + q.w / 2 + s / 2 + 0.001] for q in ops])
        if abs(x) < W / 2 - s / 4]
    wood = [softBlock(max_(-W / 2, x - s / 2), min_(W / 2, x + s / 2), 0, H, -t * 0.7, 0, 0.006) for x in [*even,
        *jambs]]
    rail = KAMOI.height.value + KAMOI.thickness.value if nil(o.rail) else o.rail
    for a, b, *_ in freeSpans(W, rail, rail + 0.1, ops):
        push(wood, softBlock(a, b, rail, rail + 0.1, -t * 0.5, 0.012, 0.005))
    for q in ops:
        push(wood, softBlock(q.x - q.w / 2 - 0.002, q.x + q.w / 2 + 0.002, q.y + q.h, q.y + q.h + 0.1, -t * 0.7, 0.004,
            0.005))
        if q.y > 0.02:
            push(wood, softBlock(q.x - q.w / 2 - 0.002, q.x + q.w / 2 + 0.002, max_(0, q.y - 0.12), q.y, -t * 0.7,
                0.006, 0.005))
    push(wood, softBlock(-W / 2 + 0.001, W / 2 - 0.001, H - 0.06, H - 0.001, -t * 0.5, 0.02, 0.005))
    p.add(default(o.wood, "cypress"), concat(*wood), "frame")

def brick_pier(p=undefined, W=undefined, H=undefined, t=undefined, ops=undefined, o=undefined, *_):
    pitch = default(o.pitch, 2.4)
    pw = default(o.pier, 0.46)
    set_ = 0.12
    body(p, o.stone, W, H, t, set_, ops, "panel")
    n = max_(1, round(div(W, pitch)))
    def free(x, *_):
        return all(abs(x - q.x) > q.w / 2 + pw / 2 - 0.01 for q in ops)
    xs = filter_with(range_(n + 1, lambda i: lerp(-W / 2 + pw / 2, W / 2 - pw / 2, div(i, n))), free)
    p.add(o.stone, concat(*[block(x - pw / 2, x + pw / 2, 0, H - 0.36, -set_ - 0.02, 0) for x in xs]), "piers")
    # Three oversailing courses close the panels under the wall head.
    p.add(o.stone, concat(*range_(3, lambda i: block(-W / 2 + 0.001 * i, W / 2 - 0.001 * i, H - 0.37 + 0.12 * i,
        H - (0.245 - 0.12 * i if i < 2 else 0), -set_ - 0.02, -set_ * (2 - i) / 3))), "corbel")
    p.add("limestone", concat(*[softBlock(x - pw / 2 - 0.03, x + pw / 2 + 0.03, 0, 0.3, -set_, 0.03,
        0.02) for x in xs]), "plinth")
    dressing(p, "limestone", [q for q in ops], t - set_, 0.15, 0.02)

def board_concrete(p=undefined, W=undefined, H=undefined, t=undefined, ops=undefined, o=undefined, *_):
    body(p, o.stone, W, H, t, 0.022, ops)
    p.add(o.stone, courses(W, H, Obj(course=default(o.course, 0.17), block=1.9, relief=0.022, gap=0.005, openings=ops,
        seed=o.seed, wobble=0.013, soft=0.003, jitter=0.5)), "boards")
    ties = []
    y = 0.6
    while y < H - 0.2:
        x = -W / 2 + 0.6
        while x < W / 2 - 0.2:
            if all(abs(x - q.x) > q.w / 2 + 0.1 or y < q.y - 0.1 or y > q.y + q.h + 0.1 for q in ops):
                ties.append(bar([x, y, -0.02], [x, y, 0.002], 0.022, 12))
            x += 1.2
        y += 1.2
    if len(ties):
        p.add("recess", concat(*ties), "ties")

def iron_glass(p=undefined, W=undefined, H=undefined, t=undefined, ops=undefined, o=undefined, *_):
    pitch = default(o.pitch, 2.44)
    n = max_(1, round(div(W, pitch)))
    bay = div(W, n)
    sill = default(o.sill, 0.62)
    z = -t / 2
    r = 0.062
    head = min_(H - 0.34, H * 0.92)
    iron = []
    glass = []
    bars = []
    for i in irange(0, n, last=True):
        x = lerp(-W / 2 + r, W / 2 - r, div(i, n))
        if any(abs(q.x - x) < q.w / 2 + r for q in ops):
            continue
        iron.append(move(turned([[r * 1.7, 0], [r * 1.7, sill * 0.55], [r * 1.25, sill * 0.62], [r, sill * 0.7], [r,
            H - 0.5], [r * 1.3, H - 0.46], [r * 1.02, H - 0.4], [r * 1.8, H - 0.3]], 14), x, 0, z))
    iron.extend([softBlock(-W / 2, W / 2, H - 0.3, H, z - 0.07, z + 0.07, 0.01), *[softBlock(a + 0.002, b - 0.002,
        sill - 0.09, sill, z - 0.06, z + 0.06, 0.01) for a, b, *_ in freeSpans(W, sill - 0.09, sill, ops)]])
    for i in irange(n):
        cx = -W / 2 + bay * (i + 0.5)
        w = bay - 2 * r
        cut = [q for q in ops if abs(q.x - cx) < bay / 2 + q.w / 2 - 0.01]
        if len(cut):
            # A bay with an opening is glazed plainly around a cast frame.
            for q in cut:
                iron.extend([*[blockOn(q.x + k * (q.w / 2 + 0.03), max_(0, q.y - 0.05), z, 0.059, min_(q.h + 0.05,
                    H - 0.3 - q.y) + min_(0.05, q.y), 0.11) for k in [-1, 1]], blockOn(q.x, q.y + q.h + 0.001, z,
                    q.w + 0.118, 0.06, 0.108)])
            x0, x1 = cx - w / 2, cx + w / 2
            edge = sort([*Set([x0, x1, *[c for c in js_flat([[q.x - q.w / 2, q.x + q.w / 2] for q in cut]) if c > x0
                and c < x1]])], lambda a, b: a - b)
            for j, c in enumerate(edge[0:-1]):
                for a, b, *_ in freeHeights(c, edge[j + 1], H - 0.3, cut):
                    p.add("nightGlass", block(c, edge[j + 1], max_(a, 0.01), b, z - 0.004, z + 0.004), "glass")
            continue
        m = max_(2, round(w / 0.62))
        curve = openingCurve(Obj(w=div(w, m), profile="round", segments=14))
        for k in irange(m):
            x_2 = cx - w / 2 + div(w * (k + 0.5), m)
            iron.append(archRing(openingCurve(Obj(w=div(w, m) - 0.05, profile="round", segments=14)), 0.04, 0.06,
                Obj(x=x_2, y=head - curve.rise - 0.05, z=z)))
            if k:
                bars.append(blockOn(x_2 - div(w, m) / 2, sill - 0.01, z, 0.034, head - sill, 0.05))
        y = sill + 1.2
        while y < head - curve.rise - 0.2:
            bars.append(blockOn(cx, y, z, w, 0.028, 0.04))
            y += 1.2
        p.add("nightGlass", blockOn(cx, sill, z, w, H - 0.3 - sill, 0.008), "glass")
        glass.append(blockOn(cx, 0.03, z, w - 0.01, sill - 0.12, 0.05))
    p.add(o.stone, concat(*iron), "frame")
    if len(bars):
        p.add(o.stone, concat(*bars), "bars")
    if len(glass):
        p.add("slate", concat(*glass), "apron")

def curtain_wall(p=undefined, W=undefined, H=undefined, t=undefined, ops=undefined, o=undefined, *_):
    pitch = default(o.pitch, 1.25)
    n = max_(1, round(div(W, pitch)))
    bay = div(W, n)
    z = -t / 2
    band = default(o.spandrel, 0.55)
    metal = []
    for i in irange(0, n, last=True):
        x = lerp(-W / 2 + 0.03, W / 2 - 0.03, div(i, n))
        for a, b, *_ in freeHeights(x - 0.028, x + 0.028, H, ops):
            metal.append(block(x - 0.028, x + 0.028, a, b, z - 0.075, z + 0.075))
    # Trimmers frame each opening where it interrupts the grid.
    for q in ops:
        for k in [-1, 1]:
            metal.append(blockOn(q.x + k * (q.w / 2 + 0.022), q.y, z, 0.043, min_(q.h + 0.04, H - q.y), 0.14))
    for q in ops:
        metal.append(blockOn(q.x, q.y + q.h + 0.001, z, q.w - 0.002, 0.04, 0.138))
    for y in [0, H - band - 0.05, H - 0.06]:
        for a, b, *_ in freeSpans(W, y, y + 0.05, ops):
            metal.append(block(a + 0.001, b - 0.001, y + 0.001, y + 0.055, z - 0.05, z + 0.05))
    p.add(o.stone, concat(*metal), "mullions")
    for i in irange(n):
        x = -W / 2 + bay * (i + 0.5)
        x0, x1 = x - bay / 2 + 0.03, x + bay / 2 - 0.03
        # Glass fills the bay in vertical strips that stop at any opening.
        cuts = sort([*Set([x0, x1, *[c for c in js_flat([[q.x - q.w / 2, q.x + q.w / 2] for q in ops]) if c > x0
            and c < x1]])], lambda a, b: a - b)
        for j, c in enumerate(cuts[0:-1]):
            for a, b, *_ in freeHeights(c, cuts[j + 1], H - band - 0.05, ops):
                if cuts[j + 1] - c > 0.02:
                    p.add("nightGlass", block(c, cuts[j + 1], max_(a, 0.055), b, z - 0.006, z + 0.006), "glass")
        p.add("slate", blockOn(x, H - band + 0.006, z, bay - 0.062, band - 0.068, 0.03), "spandrel")
WALLS = Obj(ashlar=ashlar, rammed_earth=rammed_earth, mud_brick=mud_brick, half_timber=half_timber,
    plaster_dado=plaster_dado, panelled=panelled, post_plaster=post_plaster, brick_pier=brick_pier,
    board_concrete=board_concrete, iron_glass=iron_glass, curtain_wall=curtain_wall)

WALL_TYPES = freeze_data(Obj(ashlar=Obj(variant="wall.ashlar", material="limestone", thickness=0.4),
    rammed_earth=Obj(variant="wall.rammed_earth", material="mudBrick", thickness=0.45),
    mud_brick=Obj(variant="wall.mud_brick", material="mudBrick", thickness=0.42),
    half_timber=Obj(variant="wall.half_timber", material="darkTimber", thickness=0.2),
    plaster_dado=Obj(variant="wall.plaster_dado", material="plaster", thickness=0.16),
    post_plaster=Obj(variant="wall.post_plaster", material="earthPlaster", thickness=0.14),
    panelled=Obj(variant="wall.panelled", material="limewash", thickness=0.18),
    brick_pier=Obj(variant="wall.brick_pier", material="brick", thickness=0.46),
    board_concrete=Obj(variant="wall.board_concrete", material="concrete", thickness=0.3),
    iron_glass=Obj(variant="wall.iron_glass", material="iron", thickness=0.16),
    curtain_wall=Obj(variant="wall.curtain_wall", material="steel", thickness=0.16)))

def createWallBay(K, parent, opts=undefined):
    """Wall of a given `type` (see `WALL_TYPES`) with `openings`; niches receive a back panel."""
    if opts is undefined:
        opts = Obj()
    type_, width, height, openings, seed = js_fields(opts, type="ashlar", width=3.6, height=3, openings=[], seed=1)
    spec = oneOf(WALL_TYPES, type_, "createWallBay", "type")
    t = spec.thickness if nil(opts.thickness) else opts.thickness
    positive("createWallBay", Obj(width=width, height=height, thickness=t))
    p = begin(K, parent, "WallBay", opts)
    tagged = normalizeOpenings(openings, p.name, t)
    ops = local(tagged)
    WALLS[type_](p, width, height, t, ops, merge(opts, stone=spec.material if nil(opts.material) else opts.material,
        seed=seed))
    for o in ops:
        if o.kind == "niche":
            x0 = o.x - o.w / 2
            x1 = o.x + o.w / 2
            y0 = o.y
            y1 = o.y + o.h
            deep = max_(t, o.recessDepth)
            back = (spec.material if deep > t + 0.02 else "recess") if nil(opts.nicheMaterial) else opts.nicheMaterial
            p.add(back, block(x0 - 0.05, x1 + 0.05, y0 - 0.03, y1 + 0.05, -deep - 0.045, -deep - 0.002), "nicheBack")
            # An alcove deeper than the wall needs its own cheeks, floor and soffit.
            if deep > t + 0.02:
                p.add(back, concat(block(x0 - 0.05, x0, y0, y1, -deep, -t + 0.004), block(x1, x1 + 0.05, y0, y1, -deep,
                    -t + 0.004), block(x0 - 0.05, x1 + 0.05, y1 + 0.001, y1 + 0.05, -deep, -t + 0.003)), "nicheBox")
            if deep > t + 0.02:
                p.add(default(opts.nicheFloor, "oak"), block(x0 - 0.049, x1 + 0.049, y0 - 0.05, y0 - 0.001, -deep,
                    -t * 0.69), "nicheFloor")
    for o in ops:
        if o.beyond:
            # An unlit room behind the opening, so it reads as depth and not as a hole in the set.
            x0 = o.x - o.w / 2 - 0.12
            x1 = o.x + o.w / 2 + 0.12
            y0 = max_(0, o.y - 0.12)
            y1 = min_(height - 0.02, o.y + o.h + 0.12)
            z1 = -t - 0.002
            z0 = -t - (0.9 if o.beyond is True else o.beyond)
            p.add("night", concat(block(x0, x1, y0, y1, z0 - 0.05, z0), block(x0 - 0.05, x0 - 0.001, y0, y1, z0, z1),
                block(x1 + 0.001, x1 + 0.05, y0, y1, z0, z1), block(x0, x1, y1 + 0.001, y1 + 0.05, z0 + 0.001, z1),
                block(x0, x1, y0 - 0.05, y0, z0 + 0.001, z1)), "beyond")
    for o_2 in ops:
        curve = openingCurve(o_2)
        if curve:
            p.record(Obj(kind="arch", profile=curve.profile, span=o_2.w, rise=curve.rise, points=curve.points,
                opts=from_entries([[k, o_2[k]] for k in [k for k in ["rise", "sharpness", "lift"] if at(o_2,
                k) is not undefined]])))
    return finish(p, spec.variant, Obj(type=type_, width=width, height=height, thickness=t, openings=tagged))

# ── Screens ──────────────────────────────────────────────────────────────────
def lattice(x0, x1, y0, y1, z, cols, rows, bar0, depth):
    out = []
    for i in irange(1, cols):
        out.append(blockOn(lerp(x0, x1, div(i, cols)), y0, z, bar0, y1 - y0, depth))
    for j in irange(1, rows):
        y = lerp(y0, y1, div(j, rows))
        out.append(block(x0, x1, y - bar0 / 2, y + bar0 / 2, z - depth * 0.46, z + depth * 0.46))
    return out

def createScreenBay(K, parent, opts=undefined):
    """Partition bay of sliding panels on the mat module, or a turned lattice.
      `shoji`       paper on a light grid; `api.setGlow(level)` lights the paper from behind
      `fusuma`      opaque papered panels in lacquered frames
      `mashrabiya`  bobbin lattice, projecting by `project` metres on corbels
    `open` slides the panels, 0 to 1, and is fixed at construction.
    """
    if opts is undefined:
        opts = Obj()
    type_, open, module = js_fields(opts, type="shoji", open=0, module="general")
    p = begin(K, parent, "ScreenBay", opts)
    if type_ == "mashrabiya":
        return mashrabiya(p, opts)
    if type_ != "shoji" and type_ != "fusuma":
        raise RangeError(f"createScreenBay: unknown type \"{text(type_)}\" (expected one of: shoji, fusuma, mashrabiya)")
    half = TATAMI[module].short
    width = default(opts.width, half * 4)
    height = default(opts.height, 2.42)
    post = 0.115
    t = 0.12
    positive("createScreenBay", Obj(width=width, height=height))
    panels = max_(2, 2 * round(div(width, half) / 2)) if nil(opts.panels) else opts.panels
    head = KAMOI.height.value if nil(opts.head) else opts.head
    k = KAMOI.thickness.value
    inner = width - post
    pw = div(inner, panels) + 0.012
    wood = default(opts.material, "cypress")
    x0 = -inner / 2
    p.add(wood, concat(*([] if opts.posts is False else [softBlock(s * width / 2 - post / 2, s * width / 2 + post / 2,
        0, height, -t, -0.004, 0.006) for s in [-1, 1]]), block(x0, -x0, 0, 0.006, -t + 0.012, -0.014), block(x0, -x0,
        head, head + k, -t + 0.012, -0.014), softBlock(-width / 2 - 0.02, width / 2 + 0.02, head + k + 0.001,
        head + k + 0.1, -0.03, 0.008, 0.005), block(x0, -x0, height - 0.07, height, -t + 0.012, -0.014)), "frame")
    y2 = head + k + 0.1
    y3 = height - 0.07
    if y3 - y2 > 0.12:
        if opts.transom == "lattice":
            p.add(wood, concat(*lattice(x0, -x0, y2, y3, -t / 2, round(inner / 0.11), 2, 0.016, 0.03)), "ranma")
        else:
            p.add("limewash", block(x0 + 0.002, -x0 - 0.002, y2 - 0.002, y3 + 0.002, -t / 2 - 0.018, -t / 2 + 0.018),
                "transom")
    # Even panels run on the inner track; the middle pair, or the last panel, slides away.
    glow = default(opts.glow, 0)
    paper = K.mat(K.blend(K.palette.parchment, "#FFFFFF", 0.25), 0.92, 0, Obj(name="shojiPaper",
        emissive=K.blend(K.palette.parchment, "#E9C98F", 0.3), emissiveIntensity=glow,
        unique=True)) if type_ == "shoji" else archMaterial(K, default(opts.paper, "limewash"))
    frame = []
    grid = []
    fields = []
    def shift(i=undefined, *_):
        return (-open if i == 1
            else 0) if panels == 2 else -open if i == panels / 2 - 1 else open if i == panels / 2 else 0
    def trackOf(i, *_):
        return -0.036 if (i if panels == 2 else 1 if i == panels / 2 - 1 or i == panels / 2 else 0) else -0.082
    for i in irange(panels):
        track = trackOf(i)
        c = x0 + div(inner * (i + 0.5), panels) + shift(i) * (div(inner, panels) - 0.03)
        a = c - pw / 2
        b = c + pw / 2
        s = 0.034 if type_ == "shoji" else 0.022
        d = 0.03
        y0 = 0.008
        y1 = head - 0.002
        outer = [[a, y0], [b, y0], [b, y1], [a, y1]]
        base = default(opts.board, 0.3) if type_ == "shoji" and opts.board != 0 else 0
        frame.append(plate(outer, d, track, [[[a + s, y0 + s + base], [b - s, y0 + s + base], [b - s, y1 - s], [a + s,
            y1 - s]]]))
        if type_ == "shoji":
            grid.extend(lattice(a + s - 0.002, b - s + 0.002, y0 + s + base - 0.002, y1 - s + 0.002, track + 0.004, 3,
                round((head - base) / 0.24), 0.0085, 0.014))
        fields.append(blockOn(c, y0 + s + base - 0.004, track - (0.0075 if type_ == "shoji" else 0), pw - 2 * s + 0.008,
            y1 - y0 - 2 * s - base + 0.008, 0.003 if type_ == "shoji" else 0.018))
    p.add(default(opts.lacquer, "ebony") if type_ == "fusuma" else wood, concat(*frame, *grid), "panels")
    p.add(paper, concat(*fields), "paper").userData.nxNoShadow = type_ == "shoji"
    if type_ == "fusuma":
        def fn(i):
            c = x0 + div(inner * (i + 0.5), panels) + shift(i) * (div(inner, panels) - 0.03)
            s = -1 if truthy(rem(i, 2)) else 1
            f = trackOf(i) + 0.0165
            return bar([c + s * (pw / 2 - 0.09), 0.9, f - 0.02], [c + s * (pw / 2 - 0.09), 0.9, f], 0.028, 16)
        p.add("bronzeDark", concat(*range_(panels, fn)), "pulls")
    cell = div(inner, panels)
    gap = open * (cell - 0.03) * (1 if panels == 2 else 2)
    openings = []
    if gap > 0.05:
        openings.append(Obj(id=f"{text(p.name)}.passage", kind="doorway", u=inner / 2 - gap / 2 if panels == 2 else 0,
            v=0, w=gap, h=head, recessDepth=0))
    if type_ == "shoji":
        openings.append(Obj(id=f"{text(p.name)}.paper", kind="window", u=0, v=0.35, w=inner, h=head - 0.35,
            recessDepth=0, translucent=True))
    def setGlow(level, *_):
        if type_ == "shoji":
            paper.emissiveIntensity = max_(0, level)
    return finish(p, f"wall.{text(type_)}", Obj(type=type_, width=width, height=height, thickness=t, panels=panels,
        head=head, openings=openings, module=module, passage=gap), Obj(), Obj(setGlow=setGlow))

def mashrabiya(p, opts):
    width, height, pitch, project = js_fields(opts, width=1.6, height=2.2, pitch=0.1, project=0.42)
    positive("createScreenBay", Obj(width=width, height=height, pitch=pitch))
    wood = default(opts.material, "walnut")
    s = 0.07
    base = height * 0.22
    head = height * 0.9
    frame = []
    bobbins = []
    # One lattice face along X at depth z, or along Z when turned.
    def face(w, place=undefined, *_):
        frame.append(place(plate([[-w / 2, base], [w / 2, base], [w / 2, head], [-w / 2, head]], s, 0,
            [js_flat([[[-w / 2 + s, base + s], [w / 2 - s, base + s]] if k < 0 else [[w / 2 - s, head - s], [-w / 2 + s,
            head - s]] for k in [-1, 1]])])))
        mid = base + (head - base) * 0.66
        frame.append(place(blockOn(0, mid, 0, w - s, s * 0.8, s * 0.86)))
        for y0, y1, q in [[base + s, mid, pitch], [mid + s * 0.8, head - s, pitch * 1.5]]:
            nx = max_(2, round(div(w - 2 * s, q)))
            ny = max_(2, round(div(y1 - y0, q)))
            def X(i):
                return lerp(-w / 2 + s, w / 2 - s, div(i, nx))
            def Y(j):
                return lerp(y0, y1, div(j, ny))
            for i in irange(1, nx):
                bobbins.append(place(bar([X(i), y0 - 0.01, 0], [X(i), y1 + 0.01, 0], q * 0.09, 6)))
            for j in irange(1, ny):
                bobbins.append(place(bar([-w / 2 + s - 0.01, Y(j), 0], [w / 2 - s + 0.01, Y(j), 0], q * 0.09, 6)))
            for i_2 in irange(1, nx):
                for j_2 in irange(1, ny):
                    r = q * 0.27
                    bobbins.append(place(loft([range_(6, lambda a: [X(i_2) + k * cos(PI / 3 * a), Y(j_2) + dy,
                        k * sin(PI / 3 * a)]) for dy, k in [[-r, r * 0.34], [0, r], [r, r * 0.34]]])))
    face(width, lambda q: move(q, 0, 0, project - s / 2))
    # The returns stop just short of the front so no two frames share an edge.
    if project > 0.1:
        for k in [-1, 1]:
            def fn(q):
                def fn_2(item_2):
                    x, y, z = take(item_2, 3)
                    return [k * (width / 2 - s / 2 - 0.002) + z, y, project / 2 - 0.003 + x]
                return mapSoup(q, fn_2)
            face(project - 0.006, fn)
    d = max_(project, s)
    frame.extend([softBlock(-width / 2 - 0.05, width / 2 + 0.05, head - 0.001, head + 0.12, 0, d + 0.06, 0.02),
        softBlock(-width / 2 - 0.03, width / 2 + 0.03, base - 0.1, base + 0.001, 0, d + 0.03, 0.02)])
    frame.append(loft([[[-width / 2 - 0.05 + e, y, 0], [width / 2 + 0.05 - e, y, 0], [width / 2 + 0.05 - e, y,
        d + 0.06 - e], [-width / 2 - 0.05 + e, y, d + 0.06 - e]] for y, e, *_ in [[head + 0.119, 0, 0.1], [height, 0.16,
        0.02]]]))
    if project > 0.1:
        for k_2 in [-1, 0, 1]:
            frame.append(profileX([[0, 0], [0.09, 0], [project * 0.42, base * 0.34], [project * 0.86, base - 0.099], [0,
                base - 0.099]], 0.1, k_2 * (width - 0.16) / 2))
    p.add(wood, concat(*frame), "frame")
    p.add(wood, concat(*bobbins), "lattice", Obj(crease=0.9))
    return finish(p, "wall.mashrabiya", Obj(type="mashrabiya", width=width, height=height, thickness=0, project=project,
        openings=[Obj(id=f"{text(p.name)}.lattice", kind="window", u=0, v=base, w=width, h=head - base, recessDepth=0,
        translucent=True)]))

# ── Floors ───────────────────────────────────────────────────────────────────
def clipTo(poly, w, d):
    out = poly
    for axis, sign, lim in [[0, 1, w / 2], [0, -1, w / 2], [1, 1, d / 2], [1, -1, d / 2]]:
        next_ = []
        for i, a in pairs(out):
            b = out[rem(i + 1, len(out))]
            da = lim - sign * a[axis]
            db = lim - sign * b[axis]
            if da >= 0:
                next_.append(a)
            if da * db < 0:
                t = div(da, da - db)
                next_.append([lerp(a[0], b[0], t), lerp(a[1], b[1], t)])
        out = next_
        if not len(out):
            return out
    return out

def polyArea(q):
    def fn(s, a, i):
        b = q[rem(i + 1, len(q))]
        return s + a[0] * b[1] - b[0] * a[1]
    return abs(fold(q, fn, 0) / 2)

def floorMod(a, n):
    return rem(rem(a, n) + n, n)

def flagstone(p=undefined, W=undefined, D=undefined, T=undefined, o=undefined, *_):
    out = []
    rows = max_(2, round(div(D, default(o.size, 0.62))))
    cuts = range_(rows + 1, lambda j: -D / 2 if j == 0 else D / 2 if j == rows else -D / 2 + div(D * (j
        + (scatter(o.seed, j) - 0.5) * 0.42), rows))
    for j in irange(rows):
        n = max_(2, round(div(W, default(o.size, 0.62) * (1.15 + 0.6 * scatter(o.seed, j, 5)))))
        xs = range_(n + 1, lambda i: -W / 2 if i == 0 else W / 2 if i == n else -W / 2 + div(W * (i + (scatter(o.seed,
            j, i + 9) - 0.5) * 0.5), n))
        for i in irange(n):
            out.append(softBlock(xs[i] + 0.006, xs[i + 1] - 0.006, -0.03, 0, cuts[j] + 0.006, cuts[j + 1] - 0.006,
                0.007))
    p.add(o.stone, concat(*out), "flags")

def mosaic(p=undefined, W=undefined, D=undefined, T=undefined, o=undefined, *_):
    s = default(o.size, 0.15)
    nx = max_(8, 2 * round(div(W, s) / 2))
    nz = max_(8, 2 * round(div(D, s) / 2))
    a = div(W, nx)
    b = div(D, nz)
    tones = Obj(statuary=[], slate=[], earthenware=[])
    for i in irange(nx):
        for j in irange(nz):
            e = min_(i, j, nx - 1 - i, nz - 1 - j)
            u = abs(i + 0.5 - nx / 2)
            v = abs(j + 0.5 - nz / 2)
            tone = "statuary"
            if e == 1 or e == 4:
                tone = "slate"
            elif e == 2 or e == 3:
                tone = "earthenware" if floorMod(i + j + (2 if e == 3 else 0), 4) < 2 else "statuary"
            elif e > 5:
                k = u + v
                R = min_(nx, nz) / 2 - 7
                tone = "earthenware" if k < R * 0.4 else "statuary" if k < R * 0.4 + 1 else "slate" if k < R * 0.4 + 2 else "slate" if k > R and k < R + 1.01 else "statuary"
            tones[tone].append(block(-W / 2 + a * i + 0.004, -W / 2 + a * (i + 1) - 0.004, -0.02, 0,
                -D / 2 + b * j + 0.004, -D / 2 + b * (j + 1) - 0.004))
    for m, list_ in entries(tones):
        if js_length(list_):
            p.add(m, concat(*list_), f"tesserae.{text(m)}")

def boards(p=undefined, W=undefined, D=undefined, T=undefined, o=undefined, *_):
    n = max_(2, round(div(D, default(o.size, 0.17))))
    out = []
    for j in irange(n):
        z0 = -D / 2 + div(D * j, n)
        z1 = z0 + div(D, n)
        joint = -W / 2 + W * (0.25 + 0.5 * scatter(o.seed, j, 3)) if W > 2.6 else None
        for a, b, *_ in [[-W / 2, W / 2]] if joint is None else [[-W / 2, joint], [joint, W / 2]]:
            out.append(softBlock(a + 0.0015, b - 0.0015, -0.03, 0, z0 + 0.0022, z1 - 0.0022, 0.003))
    p.add(o.stone, concat(*out), "boards")

def tatami(p=undefined, W=undefined, D=undefined, T=undefined, o=undefined, *_):
    src = o.layout
    cols, rows, mats = src.cols, src.rows, src.mats
    a = div(W, cols)
    b = div(D, rows)
    edge = 0.032
    straw = Obj(tatami=[], tatamiTurned=[])
    cloth = []
    for item in mats:
        c, r, w, h = item.c, item.r, item.w, item.h
        x0 = -W / 2 + a * c + 0.0012
        x1 = -W / 2 + a * (c + w) - 0.0012
        z0 = -D / 2 + b * r + 0.0012
        z1 = -D / 2 + b * (r + h) - 0.0012
        list_ = straw["tatami" if w >= h else "tatamiTurned"]
        if w >= h:
            list_.append(block(x0, x1, -T + 0.002, 0, z0 + edge, z1 - edge))
            cloth.extend([block(x0, x1, -T + 0.002, 0.0008, z0, z0 + edge - 0.0006), block(x0, x1, -T + 0.002, 0.0008,
                z1 - edge + 0.0006, z1)])
        else:
            list_.append(block(x0 + edge, x1 - edge, -T + 0.002, 0, z0, z1))
            cloth.extend([block(x0, x0 + edge - 0.0006, -T + 0.002, 0.0008, z0, z1), block(x1 - edge + 0.0006, x1,
                -T + 0.002, 0.0008, z0, z1)])
    for m, list_ in entries(straw):
        if js_length(list_):
            p.add(m, concat(*list_), f"mats.{text(m)}")
    p.add(default(o.border, "suit"), concat(*cloth), "borders")
    p.record(Obj(kind="tatami", module=o.module, long=2 * max(a, b), short=min(a, b), layout=o.layout))

def herringbone(p=undefined, W=undefined, D=undefined, T=undefined, o=undefined, *_):
    l = default(o.size, 0.24)
    w = l / 2
    c = math.sqrt(0.5)
    out = []
    reach = math.ceil(div(W + D, l)) + 3
    # Bricks two to one step diagonally: each course pairs a lying and a standing brick.
    def lay(x=undefined, z=undefined, a=undefined, b=undefined):
        g = 0.0045
        q = [[(u - v) * c, (u + v) * c] for u, v in [[x + g, z + g], [x + a - g, z + g], [x + a - g, z + b - g], [x + g,
            z + b - g]]]
        cut = clipTo(q, W - 0.004, D - 0.004)
        if js_length(cut) > 2 and polyArea(cut) > 2e-4:
            out.append(slab(cut, -0.03, 0))
    for i in range(-reach, reach + 1):
        for k in range(-reach, reach + 1):
            x = i * w + k * 2 * w
            z = i * w - k * 2 * w
            lay(x, z, l, w)
            lay(x, z + w, w, l)
    p.add(o.stone, concat(*out), "bricks")

def terrazzo(p=undefined, W=undefined, D=undefined, T=undefined, o=undefined, *_):
    s = default(o.size, 1.2)
    nx = max_(1, round(div(W, s)))
    nz = max_(1, round(div(D, s)))
    def fn(k):
        i = rem(k, nx)
        j = div(k - i, nx)
        return block(-W / 2 + div(W * i, nx) + 0.004, -W / 2 + div(W * (i + 1), nx) - 0.004, -0.02, 0,
            -D / 2 + div(D * j, nz) + 0.004, -D / 2 + div(D * (j + 1), nz) - 0.004)
    p.add(o.stone, concat(*range_(nx * nz, fn)), "panels")
    strips = [*range_(nx - 1, lambda i: blockOn(-W / 2 + div(W * (i + 1), nx), -0.018, 0, 0.0065, 0.0184, D - 0.002)),
        *range_(nz - 1, lambda j: blockOn(0, -0.018, -D / 2 + div(D * (j + 1), nz), W - 0.002, 0.0182, 0.0065))]
    if len(strips):
        p.add("brass", concat(*strips), "strips")

def raised_access(p=undefined, W=undefined, D=undefined, T=undefined, o=undefined, *_):
    s = 0.61
    nx = max_(1, round(W / s))
    nz = max_(1, round(D / s))
    tiles = []
    vents = []
    for i in irange(nx):
        for j in irange(nz):
            x0 = -W / 2 + div(W * i, nx) + 0.004
            x1 = -W / 2 + div(W * (i + 1), nx) - 0.004
            z0 = -D / 2 + div(D * j, nz) + 0.004
            z1 = -D / 2 + div(D * (j + 1), nz) - 0.004
            tiles.append(softBlock(x0, x1, -0.032, 0, z0, z1, 0.003))
            if scatter(o.seed, i, j) > 0.86:
                for k in range(6):
                    vents.append(block(x0 + 0.07, x1 - 0.07, -0.01, 0.0006, lerp(z0 + 0.07, z1 - 0.07, (k + 0.2) / 6),
                        lerp(z0 + 0.07, z1 - 0.07, (k + 0.62) / 6)))
    p.add(o.stone, concat(*tiles), "tiles")
    if len(vents):
        p.add("recess", concat(*vents), "vents")

def earth(p=undefined, W=undefined, D=undefined, T=undefined, o=undefined, *_):
    p.add(o.stone, softBlock(-W / 2, W / 2, -0.03, 0, -D / 2, D / 2, 0.008), "surface")
    out = []
    i = 0
    while i < round(W * D * 0.8):
        x = (scatter(o.seed, i, 1) - 0.5) * (W - 0.4)
        z = (scatter(o.seed, i, 2) - 0.5) * (D - 0.4)
        r = 0.05 + 0.11 * scatter(o.seed, i, 3) ** 2
        if all(math.hypot(q[0] - x, q[1] - z) > q[2] + r + 0.03 for q in out):
            out.append([x, z, r])
        i += 1
    def fn(item, i):
        x, z, r = take(item, 3)
        def fn_2(item_2):
            y, k = take(item_2, 2)
            def fn_4(q):
                a = 2 * PI * q / 9
                d = r * k * (0.8 + 0.35 * scatter(o.seed, i, q + 20))
                return [x + d * cos(a), y, z + d * 0.72 * sin(a)]
            return range_(9, fn_4)
        return loft([fn_2(v) for v in [[-0.02, 0.96], [0.0012, 1], [0.005, 0.8]]])
    p.add("limestone", concat(*map_with(out, fn)), "stones")

def raked_gravel(p=undefined, W=undefined, D=undefined, T=undefined, o=undefined, *_):
    n = max_(4, round(D / 0.085))
    k = 6
    def fn(i):
        u = i / k
        return [-D / 2 + div(D * i, n * k), -0.007 + 0.0068 * cos(2 * PI * u)]
    line = range_(n * k + 1, fn)
    p.add(o.stone, profileX([[-D / 2, -0.04], *line, [D / 2, -0.04]], W), "gravel", Obj(crease=1.2))
FLOORS = Obj(flagstone=flagstone, mosaic=mosaic, boards=boards, tatami=tatami, herringbone=herringbone,
    terrazzo=terrazzo, raised_access=raised_access, earth=earth, raked_gravel=raked_gravel)

FLOOR_TYPES = freeze_data(Obj(flagstone=Obj(variant="floor.flagstone", material="limestone", thickness=0.06),
    mosaic=Obj(variant="floor.mosaic", material="statuary", thickness=0.05), boards=Obj(variant="floor.boards",
    material="oak", thickness=0.05), tatami=Obj(variant="floor.tatami", material="tatami", thickness=0.05),
    herringbone=Obj(variant="floor.brick_herringbone", material="brickPlain", thickness=0.06),
    terrazzo=Obj(variant="floor.terrazzo", material="terrazzoPale", thickness=0.05),
    raised_access=Obj(variant="floor.raised_access", material="plastic", thickness=0.05),
    earth=Obj(variant="floor.compacted_earth", material="earth", thickness=0.06),
    raked_gravel=Obj(variant="floor.raked_gravel", material="limewash", thickness=0.06)))

def createFloorBay(K, parent, opts=undefined):
    """Floor finish with its walking surface on y = 0 and `thickness` below it. A `tatami` floor
    takes `mats` (3 to 15) and a `module`; its size then follows unless `width` and `depth` are given.
    """
    if opts is undefined:
        opts = Obj()
    type_, seed = js_fields(opts, type="flagstone", seed=3)
    spec = oneOf(FLOOR_TYPES, type_, "createFloorBay", "type")
    o = merge(opts, stone=spec.material if nil(opts.material) else opts.material, seed=seed)
    width, depth = js_fields(opts, width=3.6, depth=3.6)
    if type_ == "tatami":
        o.module = default(opts.module, "general")
        unit = TATAMI[o.module].short
        mats = default(matsFor(opts.width, opts.depth, unit) if nil(opts.mats) else opts.mats, 8)
        c, r = take(TATAMI_ROOMS[mats], 2)
        flat = tatamiLayout(mats) if nil(opts.layout) else opts.layout
        # The search lays the longer side along X; turn the plan when the room runs along Z.
        turn = opts.depth is not undefined and opts.width is not undefined and opts.depth > opts.width and c > r
        o.layout = Obj(cols=flat.rows, rows=flat.cols, mats=[Obj(c=m.r, r=m.c, w=m.h,
            h=m.w) for m in flat.mats]) if turn else flat
        width = o.layout.cols * unit if nil(opts.width) else opts.width
        depth = o.layout.rows * unit if nil(opts.depth) else opts.depth
        o.mats = mats
    T = spec.thickness if nil(opts.thickness) else opts.thickness
    positive("createFloorBay", Obj(width=width, depth=depth, thickness=T))
    p = begin(K, parent, "FloorBay", opts)
    p.add("recess", block(-width / 2, width / 2, -T, -0.0125, -depth / 2, depth / 2), "bed")
    FLOORS[type_](p, width, depth, T, o)
    return finish(p, spec.variant, merge(Obj(type=type_, width=width, depth=depth, thickness=T, topY=0),
        Obj(mats=o.mats, module=o.module) if truthy(o.mats) else Obj()))

def matsFor(width, depth, unit=undefined):
    """Mat count whose room matches `width` by `depth`, or null."""
    if unit is undefined:
        unit = TATAMI.general.short
    if not width or not depth:
        return None
    c = round(div(max_(width, depth), unit))
    r = round(div(min_(width, depth), unit))
    def fn(item):
        _, part = take(item, 2)
        a, b = take(part, 2)
        return a == c and b == r
    hit = find_with(entries(TATAMI_ROOMS), fn)
    return number(hit[0]) if truthy(hit) else None

