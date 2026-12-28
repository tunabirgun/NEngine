# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/sign_crafts.js. Do not edit.
"""NEngine Sign Crafts

Builders for signs made by hand or cut from film: brushed tin, domed enamel, ridged gold on glass, film
panels, shaped boards on an iron arm, city plates, price boards, window lettering and felt-pen cards. Same
contract as the bodies in `sign_bodies.js`: `(atlas, parent, options)` returns a group whose origin is the
centre of the sign on the wall plane, facing local +Z. `createSign` is the public entry.

Lettering is a list of lines, each stretched to the width of its field as a sign painter does:

  { text, hand | face, size, ink, shade, shadeBy, edge, arch, rise, flat, align }

  hand     a painter's hand or 'script' (`brush_lettering.js`); face: an outline face instead
  size     height relative to the other lines of the field
  shade    colour of a block shade; shadeBy: [right, down] in capital heights; shadeFrom: ground left between them, 0..1
  edge     colour of a contour round the letters
  flat     an even coat without the marks of the bristles, as with a stencil or film
"""
import math
from ...js import (Obj, RangeError, default, div, fields, fill as js_fill, flat as js_flat, fold, freeze_data, get,
    irange, join, keys, length, map_with, merge, nil, omit, pairs, reverse, sign as js_sign, take, text as js_text,
    truthy, undefined, whole)
from .raster import (rgb, mix, shade, step, noise, fbm, rectPath, roundRect, ellipse, strokePath, move, area,
    contrastRatio)
from .lettering import fitText
from .brush_lettering import (strokeLine, strokeContours, strokeReach, sweepShade, brushStrokes)
from .ridge import paintRidged, GOLD
from .weathering import weatherSheet, weatherOf
from .sign_pictures import drawPicture
from .sign_bodies import frame, screws
from .fixings import chain, screwEye, wireNail

max_ = max
min_ = min
sin = math.sin
cos = math.cos
exp = math.exp
hypot = math.hypot
sign = js_sign
PI = math.pi

def fine(w, ppm=560):
    """Pixels per metre of a painted face, kept to what one 2048 px sheet holds."""
    return min_(ppm, div(2030, w))
# Letters are squeezed to this share of their natural width at most; beyond it the line gets lower.
SQUEEZE = 0.7

def coat(s, colour, seed, amp=5):
    """Even coat with the faint marks of a wide brush drawn lengthways."""
    c = rgb(colour)
    def fn(u=undefined, v=undefined, *_):
        n = (noise(u * 2.2, v * 85, seed) - 0.5) * amp + (fbm(u * 5, v * 6, seed + 2) - 0.5) * amp
        return [c[0] + n, c[1] + n, c[2] + n]
    s.each(fn)

def edgeLine(s, colour, opts=undefined):
    """Edge line, with corners cut in by quarter circles as on painted tin where `notch` is above 0."""
    inset, width, notch, keep = fields(opts, inset=0.018, width=0.008, notch=0.03, keep=None)
    a = inset
    b = s.w - inset
    c = s.h - inset
    def corner(cx, cy=undefined, from_=undefined):
        def fn(_, i):
            t = from_ - i / 6 * (PI / 2)
            return [cx + notch * cos(t), cy + notch * sin(t)]
        return [fn(undefined, i) for i in range(7)]
    p = [*corner(a, a, PI / 2), *corner(b, a, PI), *corner(b, c, -PI / 2), *corner(a, c, 0)] if notch else [[a, a], [b,
        a], [b, c], [a, c]]
    s.line([*p, p[0]], width, colour, Obj(keep=keep))

def setLine(l, cap, width, seed):
    """One line of the list above, set at capital height `cap` and ready to paint."""
    if l.face:
        t_2 = fitText(l.face, l.text, width, Obj(cap=cap, limit=SQUEEZE, tracking=default(l.tracking, 0.04),
            slant=l.slant))
        k_2 = 1 if l.fill is False else min_(1.25, div(width, t_2.width))
        c = [[[x * k_2, y] for x, y, *_ in q] for q in t_2.contours]
        ys = [p[1] for p in js_flat(c)]
        def at(u=undefined, v=undefined, *_):
            return move(c, u, v)
        def paint(s, u=undefined, v=undefined, ink=undefined, *_):
            if l.shade:
                js_fill(s, at(u + t_2.cap * default(get(l.shadeBy, 0), -0.07), v + t_2.cap * default(get(l.shadeBy, 1),
                    0.07)), l.shade)
            s.text(at(u, v), ink)
        return Obj(width=t_2.width * k_2, cap=t_2.cap, reach=[min(ys, default=math.inf), max(ys, default=-math.inf)],
            paint=paint)
    text = l.text
    size = l.size
    _i = l.ink
    tone = l.shade
    shadeBy = l.shadeBy
    if shadeBy is undefined:
        shadeBy = [-0.075, 0.075]
    shadeFrom = l.shadeFrom
    if shadeFrom is undefined:
        shadeFrom = 0
    edge = l.edge
    arch = l.arch
    if arch is undefined:
        arch = 0
    rise = l.rise
    if rise is undefined:
        rise = 0
    flat = l.flat
    align = l.align
    face = l.face
    fill = l.fill
    if fill is undefined:
        fill = True
    own = omit(l, "text", "size", "ink", "shade", "shadeBy", "shadeFrom", "edge", "arch", "rise", "flat", "align",
        "face", "fill")
    o = merge(Obj(hand="square", seed=seed), own)
    k = strokeLine(text, merge(o, cap=cap)).width
    low = cap * min_(1, div(width, SQUEEZE * k))
    t = strokeLine(text, merge(o, cap=low, width=width, fill=fill, arch=arch * low, rise=rise * low))
    grow = low * 0.045 if edge else 0
    def paint_2(s, u=undefined, v=undefined, ink=undefined, *_):
        if tone:
            sweepShade(s, t, u, v, tone, Obj({"dx": shadeBy[0] * low, "dy": shadeBy[1] * low, "from": shadeFrom,
                "grow": grow}))
        if edge:
            js_fill(s, strokeContours(t, u, v, grow), edge)
        brushStrokes(s, t, u, v, ink, Obj(grain=0 if flat else 1, seed=seed + 3, lanes=6 if low > 0.1 else 3))
    return Obj(width=t.width, cap=low, reach=strokeReach(t, grow), paint=paint_2)

def paintLines(s, lines, item, opts=undefined):
    """Fills a field [u, v, w, h] of the sheet with lines, their whole ink inside it."""
    u, v, w, h = take(item, 4)
    ink, gap, align, seed = fields(opts, ink="#1F2F3A", gap=0.12, align="middle", seed=1)
    def fn(l, i):
        q = setLine(l, 1, math.inf, seed + 7 * i)
        return q.reach[1] - q.reach[0]
    weight = [default(l.size, 1) for l in lines]
    one = map_with(lines, fn)
    room = div(h, fold(one, lambda a, r, i: a + r * weight[i], 0) + gap * fold(weight[1:], lambda a, q: a + q, 0))
    set_ = [setLine(l, room * weight[i], w, seed + 7 * i) for i, l in enumerate(lines)]
    used = fold(set_, lambda a, t: a + t.reach[1] - t.reach[0], 0)
    space = (h - used) / (len(lines) + 1)
    y = v
    for i, t in enumerate(set_):
        a = default(lines[i].align, align)
        y += space if len(lines) == 1 else min_(space * 1.6, div(h - used, max_(1, len(lines) - 1)))
        if i == 0 and len(lines) > 1:
            y = v + max_(0, (h - used - min_(space * 1.6, div(h - used, len(lines) - 1)) * (len(lines) - 1)) / 2)
        t.paint(s, u if a == "left" else u + (w - t.width) / 2, y - t.reach[0], default(lines[i].ink, ink))
        y += t.reach[1] - t.reach[0]
    return set_

def wearOf(o):
    return Obj(bleach=default(o.age, 0.4), flake=default(o.age, 0.4), dirt=default(o.age, 0.4), rust=default(o.age,
        0.4)) if nil(o.wear) else o.wear

def nailsOf(w, h, inset=0.022, mids=0):
    p = [[inset, inset], [w - inset, inset], [inset, h - inset], [w - inset, h - inset]]
    for i in irange(1, mids, last=True):
        p.extend([[div(w * i, mids + 1), inset], [div(w * i, mids + 1), h - inset]])
    return p

def toWall(pts, w, h):
    return [[u - w / 2, h / 2 - v] for u, v, *_ in pts]

def tin(kit, g, w, h, face, opts):
    """Sheet metal nailed on two laths."""
    edge, nails, lath, depth, lost = fields(opts, edge=undefined, nails=undefined, lath="#6E5540", depth=0.024,
        lost=undefined)
    for y in [-1, 1]:
        kit.box(g, lath, 0, y * (h / 2 - 0.026), (depth - 0.008) / 2, w - 0.012, 0.044, depth - 0.008)
    kit.box(g, edge, 0, 0, depth - 0.004, w, h, 0.008, Obj(faces=Obj(pz=face)))
    screws(kit, g, toWall(nails, w, h), depth, 0.0065, "iron", lost)

def brushedTin(kit=undefined, parent=undefined, o=undefined, *_):
    """Tin painted on the spot with a flat brush: a picture, the name in `lines` and a second column in `side`, which
    starts at `split`. `arrow`: the colour of a first field whose end points into the second.
    """
    w, h, ground, accent, lines, side, split, picture, arrow, seed = fields(o, w=1.9, h=0.38, ground="#E3E6D3",
        accent="#2F6E45", lines=undefined, side=None, split=undefined, picture=None, arrow=None, seed=3)
    if split is undefined:
        split = 0.7 if side else 1
    g = frame(kit, parent, "brushedTin", o)
    nails = nailsOf(w, h, 0.02, 2 if w > 1.2 else 0)
    def fn(s=undefined, *_):
        m = h * 0.17
        x = w * split
        tip = h * 0.28
        coat(s, ground, seed)
        if arrow:
            def f(d=undefined, *_):
                return [[[0, 0], [x + d, 0], [x + tip + d, h / 2], [x + d, h], [0, h]]]
            js_fill(s, f(h * 0.085), accent)
            js_fill(s, f(0), arrow, Obj(keep=lambda u, v, *_: 0.94 + 0.06 * noise(u * 3, v * 60, seed)))
        edgeLine(s, accent, Obj(inset=0.005, width=0.009, notch=0) if arrow else Obj(inset=0.02, width=0.011,
            notch=min_(0.034, h * 0.09)))
        size = h * default(o.pictureSize, 0.78) if picture else 0
        left = m * 0.9 + (size + m * 0.4 if size else 0)
        if picture:
            drawPicture(s, picture, m * 0.9 + size / 2, h * 0.5, size, o.pictureColours)
        paintLines(s, lines, [left, m, x - left - (m * 0.45 if side else m * 1.1), h - 2 * m], Obj(ink=default(o.ink,
            "#B32A20"), seed=seed))
        if side:
            a = x + (tip + h * 0.12 if arrow else m * 0.45)
            paintLines(s, side, [a, m, w - a - m * 0.75, h - 2 * m], Obj(ink=accent, seed=seed + 40))
        weatherSheet(s, weatherOf(wearOf(o)), Obj(seed=seed, nails=nails, side=o.sunSide))
    face = kit.face(w, h, fn, Obj(ppm=fine(w)))
    tin(kit, g, w, h, face, Obj(edge=shade(ground, -60) if nil(o.edge) else o.edge, nails=nails, depth=0.028,
        lost=o.lostScrew))
    return g

def domedEnamel(kit=undefined, parent=undefined, o=undefined, *_):
    """Domed enamel plate with a rolled rim: letters laid on with a stencil, a lighter line inside the rim, chips at the screws."""
    w, h, rise, ground, ink, rim, lines, seed = fields(o, w=0.76, h=0.33, rise=0.012, ground="#1B3C86", ink="#F6F2E6",
        rim=undefined, lines=undefined, seed=5)
    if rim is undefined:
        rim = ink
    g = frame(kit, parent, "domedEnamel", o)
    nails = nailsOf(w, h, 0.02)
    z = 0.006
    NX = 14
    NY = 8
    def fn(s=undefined, *_):
        c = rgb(ground)
        e = wearOf(o)
        m = min_(0.05, h * 0.16)
        def fn(u=undefined, v=undefined, *_):
            n = 3 * (fbm(u * 5, v * 5, seed) - 0.5) + 9 * exp(-div(v - h * 0.15 - 0.02 * u, h * 0.09) ** 2)
            return [c[0] + n, c[1] + n, c[2] + n]
        s.each(fn)
        edgeLine(s, rim, Obj(inset=0, width=0.016, notch=0))
        edgeLine(s, rim, Obj(inset=0.0225, width=0.0045, notch=0.022))
        paintLines(s, [merge(Obj(flat=True, dance=0), l) for l in lines], [m * 1.2, m, w - 2.4 * m, h - 2 * m],
            Obj(ink=ink, seed=seed))
        weatherSheet(s, [["runs", e.dirt * 0.6], ["chips", e.flake], ["breaks", e.flake * 0.8], ["threads", e.rust]],
            Obj(seed=seed, nails=nails, metal="#2B2A2E", rim="#5E3B2C", primer="#3A3B45", keepOff=[m, m, w - 2 * m,
            h - 2 * m]))
    face = kit.face(w, h, fn, Obj(ppm=fine(w, 640)))
    geo = kit.T.BoxGeometry(w, h, 0.004, NX, NY, 1)
    p = geo.attributes.position
    def lift(x, y=undefined):
        return rise * (1 - div(2 * x, w) ** 6) * (1 - div(2 * y, h) ** 6)
    for i in irange(p.count):
        p.setZ(i, p.getZ(i) + lift(p.getX(i), p.getY(i)))
    geo.computeVertexNormals()
    first = 0
    ranges = []
    for item in [[1, NY], [1, NY], [NX, 1], [NX, 1], [NX, NY, True], [NX, NY]]:
        a, b, front = take(item, 3)
        n = (a + 1) * (b + 1)
        ranges.append([first, n, face if front else kit.swatch(rim), not front])
        first += n
    kit.piece(g, geo, ranges, "matte", 0, 0, z)
    kit.box(g, rim, 0, 0, z / 2, w * 0.94, h * 0.9, z)
    screws(kit, g, toWall(nails, w, h), z + 0.002 + lift(w / 2 - 0.02, h / 2 - 0.02), 0.0085, "zinc", o.lostScrew)
    return g

def ridgedGlass(kit=undefined, parent=undefined, o=undefined, *_):
    """Glass painted from behind, with ridged gold letters over a coloured shade, in a narrow metal frame."""
    w, h, ground, gold, shadeInk, text, sub, seed = fields(o, w=1.24, h=0.35, ground="#11141A", gold=GOLD,
        shadeInk="#7A2019", text=undefined, sub=None, seed=5)
    g = frame(kit, parent, "ridgedGlass", o)
    line = gold[1]
    frameTone = default(o.accent, "#8C6A34")
    def fn(s=undefined, *_):
        c = rgb(ground)
        W = s.w
        H = s.h
        def fn(u=undefined, v=undefined, *_):
            n = 3 * (fbm(u * 3, v * 3, seed) - 0.5)
            k = 10 * exp(-((u - 0.55 * v - W / 2) / 0.1) ** 2)
            return [c[0] + n + k, c[1] + n + k, c[2] + n + k * 1.15]
        s.each(fn)
        edgeLine(s, line, Obj(inset=0.02, width=0.0055, notch=0.026))
        edgeLine(s, line, Obj(inset=0.03, width=0.002, notch=0.026))
        most = W - 0.17
        def set_(cap=undefined, *_):
            return fitText(o.face, text, most, Obj(cap=cap, tracking=default(o.tracking, 0.09), limit=SQUEEZE))
        def ink(t, *_):
            y = [p[1] for p in js_flat(t.contours)]
            return [min(y, default=math.inf), max(y, default=-math.inf)]
        top = 0.05
        foot = H - 0.05 - h * 0.15 if sub else H - 0.05
        t = set_(default(o.cap, h * 0.55))
        r = ink(t)
        if r[1] - r[0] > foot - top:
            t = set_(div(t.cap * (foot - top), r[1] - r[0]))
            r = ink(t)
        u = (W - t.width) / 2
        v = (top + foot - r[0] - r[1]) / 2
        d = t.cap * 0.04
        js_fill(s, move(t.contours, u + d, v + d), shadeInk)
        paintRidged(s, t, u, v, Obj(tones=gold, keep=lambda a, b, *_: 0.93 + 0.07 * noise(a * 60, b * 60, seed)))
        if sub:
            q = strokeLine(sub, Obj(hand="wide", cap=h * 0.095, W=0.6, s=0.17, dance=0, gap=0.42, width=most * 0.8))
            x = (W - q.width) / 2
            y = H - 0.047
            brushStrokes(s, q, x, y, gold[3], Obj(grain=0))
            for k in [-1, 1]:
                from_ = W / 2 + k * (q.width / 2 + 0.03)
                to = W / 2 + k * min_(W / 2 - 0.07, q.width / 2 + 0.15)
                if (to - from_) * k > 0.02:
                    s.line([[from_, y - q.cap / 2], [to, y - q.cap / 2]], 0.003, line)
        e = wearOf(o)
        weatherSheet(s, [["specks", e.flake], ["runs", e.dirt * 0.5]], Obj(seed=seed, under=shade(ground, 14)))
    face = kit.face(w - 0.03, h - 0.03, fn, Obj(ppm=fine(w, 640)))
    kit.box(g, ground, 0, 0, 0.018, w - 0.03, h - 0.03, 0.02, Obj(faces=Obj(pz=face), metal=True))
    for q in [-1, 1]:
        kit.box(g, frameTone, 0, q * (h / 2 - 0.011), 0.018, w, 0.022, 0.036, Obj(metal=True))
        kit.box(g, frameTone, q * (w / 2 - 0.011), 0, 0.018, 0.022, h - 0.044, 0.036, Obj(metal=True))
    screws(kit, g, toWall(nailsOf(w, h, 0.011, 1), w, h), 0.036, 0.006, "brass", o.lostScrew)
    return g

def filmPanel(kit=undefined, parent=undefined, o=undefined, *_):
    """Aluminium panel with letters cut from film by machine, on two fields of film that meet at a slant."""
    w, h, ground, second, ink, lines, side, split, picture, seed = fields(o, w=1.95, h=0.24, ground="#F0BE1E",
        second="#C4241D", ink="#1B1B1D", lines=undefined, side=undefined, split=0.63, picture=None, seed=51)
    g = frame(kit, parent, "filmPanel", o)
    alu = "#B4B5B0"
    def fn(s=undefined, *_):
        c = rgb(ground)
        x = w * split if truthy(side) else w
        lean = h * 0.25
        m = h * 0.2
        size = h * 1.15 if picture else 0
        left = m * 0.8 + (size + m * 0.6 if size else 0)
        def fn(u=undefined, v=undefined, *_):
            n = 4 * (fbm(u * 3, v * 5, seed) - 0.5)
            return [c[0] + n, c[1] + n, c[2] + n]
        s.each(fn)
        if truthy(side):
            for a, b, tone in [[0.02, 0.032, ink], [0.04, w, second]]:
                js_fill(s, [[[x + a, 0], [min_(w, x + b), 0], [min_(w, x + b - (lean if b < w else 0)), h],
                    [x + a - lean, h]]], tone)
        if picture:
            drawPicture(s, picture, m * 0.8 + size / 2, h / 2, size, o.pictureColours)
        def cut(l, i=undefined, *_):
            return merge(Obj(flat=True, dance=0), l) if l.hand else merge(Obj(face="grotesque" if i else "italic"), l)
        paintLines(s, map_with(lines, cut), [left, m, x - left - lean - 0.01, h - 2 * m], Obj(ink=ink, seed=seed))
        if truthy(side):
            paintLines(s, [cut(l, 1) for l in side], [x + 0.075, m, w - x - 0.075 - m * 0.8, h - 2 * m],
                Obj(ink="#F6F1E2", seed=seed + 9))
        e = wearOf(o)
        weatherSheet(s, [["lifting", e.flake], ["runs", e.dirt], ["sun", e.bleach]], Obj(seed=seed, under="#CECCC4",
            side=o.sunSide))
    face = kit.face(w, h, fn, Obj(ppm=fine(w)))
    kit.box(g, "#A7A8A3", 0, 0, 0.008, w, h, 0.012, Obj(faces=Obj(pz=face)))
    for q in [-1, 1]:
        kit.box(g, alu, 0, q * (h / 2 - 0.004), 0.013, w, 0.008, 0.022, Obj(metal=True))
    screws(kit, g, toWall(nailsOf(w, h, 0.017, 1), w, h), 0.014, 0.0045, "zinc", o.lostScrew)
    return g

def arcOf(cx, cy, rx, ry=undefined, from_=undefined, to=undefined, n=undefined):
    def fn(_, i):
        t = from_ + div((to - from_) * i, n)

        return [cx + rx * cos(t), cy + ry * sin(t)]
    return [fn(undefined, i) for i in irange(n + 1)]
# Outlines of boards in a w x h box, v downwards; `field` is the part that takes lettering, `[u, v, w, h]` in shares.
BOARD_SHAPES = freeze_data(Obj(shield=Obj(outline=lambda w, h=undefined, *_: [[0, 0], [w, 0], *arcOf(w / 2, h * 0.68,
    w / 2, h * 0.32, 0, PI, 18)], field=[0.1, 0.1, 0.8, 0.52], picture=[0.5, 0.79, 0.3]), disc=Obj(outline=lambda w,
    h=undefined, *_: arcOf(w / 2, h / 2, w / 2, h / 2, 0, 2 * PI, 40)[0:-1], field=[0.17, 0.27, 0.66, 0.46],
    picture=[0.5, 0.5, 0.74]), arch=Obj(outline=lambda w, h=undefined, *_: [[w, h], [0, h], *arcOf(w / 2, h * 0.34,
    w / 2, h * 0.34, PI, 2 * PI, 18)], field=[0.1, 0.55, 0.8, 0.36], picture=[0.5, 0.33, 0.46]),
    tongue=Obj(outline=lambda w, h=undefined, *_: [[0, 0], [w * 0.86, 0], [w, h / 2], [w * 0.86, h], [0, h]],
    field=[0.09, 0.15, 0.74, 0.7], picture=[0.5, 0.5, 0.6])))

def shapedBlade(kit=undefined, parent=undefined, o=undefined, *_):
    """Board of any outline on an iron arm, painted on both sides and hung from two chains.
    shape: a key of `BOARD_SHAPES` or `{ outline: (w, h) => [[u, v], ...], field, picture }`, convex or not.
    """
    w, h, shape, ground, accent, lines, picture, reach, thick, seed = fields(o, w=0.7, h=0.56, shape="shield",
        ground="#F2EBD8", accent="#1C3A5E", lines=[], picture=None, reach=0.1, thick=0.026, seed=24)
    g = frame(kit, parent, "shapedBlade", o)
    T = kit.T
    form = BOARD_SHAPES[shape] if isinstance(shape, str) else shape
    if not get(form, "outline"):
        raise RangeError(f"shapedBlade: unknown shape \"{js_text(shape)}\" (expected {join(keys(BOARD_SHAPES), ", ")} or {{ outline, field, picture }})")
    ring = form.outline(w, h)
    edgeOf = reverse([*ring]) if area(ring) < 0 else ring
    out = reach + w / 2
    top = h / 2 + 0.05
    def topAt(u, *_):
        v = math.inf
        i = 0
        j = len(ring) - 1
        while i < len(ring):
            a, b = take(ring[j], 2)
            c, d = take(ring[i], 2)
            if (a <= u) == (c <= u):
                j = (i := i + 1) - 1
                continue
            v = min_(v, b + div((d - b) * (u - a), c - a))
            j = (i := i + 1) - 1
        return v
    # the back of a board shows its outline mirrored
    even = all(any(hypot(w - u - x, v - y) < 1e-6 * w for x, y, *_ in ring) for u, v, *_ in ring)
    def side(turned, *_):
        def fn(s=undefined, *_):
            def at(u=undefined, *_):
                return w - u if turned else u
            inner = [[w / 2 + (u - w / 2) * (1 - div(0.05, w)), h / 2 + (v - h / 2) * (1 - div(0.05, h))] for u, v,
                *_ in [[at(q), v] for q, v, *_ in edgeOf]]
            f, b, c, d = take(default(form.field, [0.12, 0.12, 0.76, 0.76]), 4)
            a = 1 - f - c if turned else f
            coat(s, ground, seed)
            s.line([*inner, inner[0]], 0.011, accent)
            if picture:
                x, y, k = take(default(form.picture, [0.5, 0.8, 0.28]) if length(lines) else [0.5, 0.5, 0.74], 3)
                drawPicture(s, picture, at(w * x), h * y, min_(w, h) * k, o.pictureColours)
            if length(lines):
                paintLines(s, lines, [a * w, b * h, c * w, d * h], Obj(ink=default(o.ink, "#B32A20"), seed=seed))
            weatherSheet(s, weatherOf(wearOf(o)), Obj(seed=seed, nails=[[at(w * k), topAt(w * k) + 0.02] for k in [0.25,
                0.75]], side=o.sunSide))
        return kit.face(w, h, fn, Obj(ppm=fine(w)))
    front = side(False)
    back = front if even else side(True)
    geo = T.ExtrudeGeometry(T.Shape([T.Vector2(w / 2 - u, h / 2 - v) for u, v, *_ in edgeOf]), Obj(depth=thick,
        bevelEnabled=False))
    geo.translate(0, 0, -thick / 2)  # now seen along +X
    geo.rotateY(PI / 2)
    p = geo.attributes.position
    n = geo.attributes.normal
    uv = geo.attributes.uv
    caps, sides = take(geo.groups, 2)
    i = caps.start
    while i < caps.start + caps.count:
        uv.setXY(i, 0.5 - div(sign(n.getX(i)) * p.getZ(i), w), 0.5 + div(p.getY(i), h))
        i += 1
    # the two caps follow each other
    half = whole(caps.count / 2)
    first = [front, back] if n.getX(caps.start) < 0 else [back, front]
    kit.piece(g, geo, [[caps.start, half, first[0], False], [caps.start + half, half, first[1], False], [sides.start,
        sides.count, kit.swatch(shade(accent, 14) if nil(o.edge) else o.edge), True]], "matte", 0, 0, out)
    iron = "#2B2A28"
    kit.rod(g, iron, [0, top, 0], [0, top, out + w / 2 - 0.02], 0.011)
    kit.tube(g, iron, [[0, top - 0.24, 0.01], [0, top - 0.19, reach * 0.55], [0, top - 0.03, reach + 0.07]], 0.007)
    kit.box(g, iron, 0, top - 0.1, 0.006, 0.05, 0.34, 0.012, Obj(metal=True))
    screws(kit, g, [[0, top + 0.045], [0, top - 0.245]], 0.012, 0.01)
    for k in [-0.25, 0.25]:
        # a clamp on the upper edge, a chain from the arm
        z = k * w
        y = h / 2 - topAt(w / 2 + z)
        kit.box(g, iron, 0, y + 0.004, out + z, thick + 0.012, 0.03, 0.022, Obj(metal=True))
        chain(kit, g, Obj({"from": [0, top - 0.008, out + z], "to": [0, y + 0.016, out + z], "r": 0.0032, "link": 0.026,
            "tone": "iron"}))
    return g

def districtPlate(kit=undefined, parent=undefined, o=undefined, *_):
    """Street plate of a city standard: name, kind of street and house numbers with an arrow, over a white line and a
    band in the colour of the district. numbers: [from, to] or null; arrow: 'left' | 'right'; foot: { text, over, ground }.
    """
    w, h, text, sub, numbers, arrow, foot, ground, ink, seed = fields(o, w=0.5, h=0.22, text=undefined, sub=None,
        numbers=None, arrow="right", foot=None, ground="#A21E36", ink="#F5F1E8", seed=1)
    g = frame(kit, parent, "districtPlate", o)
    nails = nailsOf(w, h, 0.013)
    def fn(s=undefined, *_):
        m = 0.029
        def set_(t=undefined, cap=undefined, tracking=undefined, room=undefined, *_):
            if room is undefined:
                room = w - 2 * m
            return fitText("plate", t, room, Obj(cap=cap, tracking=tracking, limit=SQUEEZE))
        base = h * 0.735 if foot else h
        low = base - h * 0.1
        e = wearOf(o)
        coat(s, ground, seed, 4)
        if foot:
            js_fill(s, rectPath(0, base, w, h - base), ink)
            js_fill(s, rectPath(0, h * 0.825, w, h * 0.175), default(foot.ground, "#4FB0AE"))
            if foot.over:
                js_fill(s, move(set_(foot.over, h * 0.05, 0.12).contours, m, h * 0.802), ground)
            if foot.text:
                s.text(move(set_(foot.text, h * 0.09, 0.1).contours, m, h * 0.957), default(foot.ink, ink))
        right = w - m
        if truthy(numbers):
            cap = h * 0.145
            b = set_(numbers[1], cap, 0)
            a = set_(numbers[0], cap, 0)
            ub = right - b.width
            ua = ub - 0.062 - a.width
            x0 = ua + a.width + 0.007
            x1 = ub - 0.007
            y = low - cap / 2
            d = 1 if arrow == "right" else -1
            tip = x1 if d > 0 else x0
            s.text(move(b.contours, ub, low), ink)
            s.text(move(a.contours, ua, low), ink)
            js_fill(s, [*strokePath([[x0, y], [x1, y]], 0.004), *strokePath([[tip - d * 0.013, y - 0.01], [tip, y],
                [tip - d * 0.013, y + 0.01]], 0.004)], ink)
            right = ua - 0.02
        k = set_(sub, h * 0.145, 0.05, right - m) if sub else None
        t = set_(text, h * 0.315, 0.02)
        ys = [p[1] for p in js_flat(t.contours)]
        above = 0.024
        under = (low + min([p[1] for p in js_flat(k.contours)], default=math.inf) if k else low - h * 0.145
            if truthy(numbers) else base) - 0.009
        q = min_(1, div(under - above, max(ys, default=-math.inf) - min(ys, default=math.inf)))
        v = under - max(ys, default=-math.inf) * q
        s.text([[[m + x * q, v + y * q] for x, y, *_ in c] for c in t.contours], ink)
        if k:
            s.text(move(k.contours, m, low), ink)
        weatherSheet(s, [["sun", e.bleach], ["runs", e.dirt * 0.7], ["chips", e.flake * 0.7]], Obj(seed=seed,
            nails=nails, metal="#8E8C86", rim="#B9B5AA"))
    face = kit.face(w, h, fn, Obj(ppm=760))
    kit.box(g, shade(ground, -44), 0, 0, 0.005, w, h, 0.008, Obj(faces=Obj(pz=face)))
    screws(kit, g, toWall(nails, w, h), 0.009, 0.0055, "zinc", o.lostScrew)
    return g

def houseNumber(kit=undefined, parent=undefined, o=undefined, *_):
    """Pressed house number: a line inside the rim."""
    w, h, text, ground, ink, seed = fields(o, w=0.19, h=0.14, text=undefined, ground="#A21E36", ink="#F5F1E8", seed=2)
    g = frame(kit, parent, "houseNumber", o)
    nails = nailsOf(w, h, 0.011)
    def fn(s=undefined, *_):
        p = roundRect(0.021, 0.021, w - 0.042, h - 0.042, 0.018)[0]
        t = fitText(o.face, text, w - 0.075, Obj(cap=h * 0.46, limit=SQUEEZE))
        e = wearOf(o)
        coat(s, ground, seed, 4)
        s.line([*p, p[0]], 0.0042, ink)
        s.text(move(t.contours, (w - t.width) / 2, h / 2 + t.cap / 2), ink)
        weatherSheet(s, [["sun", e.bleach], ["runs", e.dirt * 0.7], ["chips", e.flake * 0.7]], Obj(seed=seed,
            nails=nails, metal="#8E8C86", rim="#B9B5AA"))
    face = kit.face(w, h, fn, Obj(ppm=760))
    kit.box(g, shade(ground, -44), 0, 0, 0.004, w, h, 0.007, Obj(faces=Obj(pz=face)))
    screws(kit, g, toWall(nails, w, h), 0.0075, 0.005, "zinc", o.lostScrew)
    return g

def handPrices(kit=undefined, parent=undefined, o=undefined, *_):
    """Prices in the owner's own hand on a painted board in a wooden frame, dots between word and price. rows: [[word, price], ...]"""
    w, h, rows, rowHand, ground, ink, accent, seed = fields(o, w=0.54, h=0.46, rows=undefined, rowHand="homemade",
        ground="#24473A", ink="#F1E8CF", accent="#E7B648", seed=31)
    g = frame(kit, parent, "handPrices", o)
    fw = w - 0.05
    fh = h - 0.05
    m = 0.03
    def fn(s=undefined, *_):
        pitch = div(fh - 2 * m, len(rows))
        e = wearOf(o)
        coat(s, ground, seed, 8)
        for i, (a, b, *_) in pairs(rows):
            cap = min_(pitch * 0.58, 0.075)
            p = strokeLine(b, Obj(hand=rowHand, cap=cap * 1.05, s=0.17, seed=seed + i))
            t = strokeLine(a, Obj(hand=rowHand, cap=cap, s=0.15, width=fw - p.width - 0.1, seed=seed + 7 * i,
                rise=0.004))
            r = strokeReach(t)
            v = m + pitch * (i + 0.5) - (r[0] + r[1]) / 2
            brushStrokes(s, t, m, v, ink, Obj(seed=i, lanes=3))
            brushStrokes(s, p, fw - m - p.width, v, accent, Obj(seed=i + 5, lanes=3))
            from_ = m + t.width + 0.016
            to = fw - p.width - m - 0.014
            if to - from_ > 0.04:
                u = from_
                while u < to:
                    js_fill(s, ellipse(u, v - 0.004, 0.0028), ink, Obj(alpha=0.7))
                    u += 0.016
        weatherSheet(s, [["runs", e.dirt], ["specks", e.flake * 0.4]], Obj(seed=seed, under=shade(ground, 26)))
        def fn(u=undefined, v=undefined, c=undefined, *_):
            a = 0.2 * step(0.55, 0.8, fbm(u * 7, v * 12, seed + 3))  # wiped with a cloth
            return [mix(c[0], 200, a), mix(c[1], 200, a), mix(c[2], 186, a)]
        s.adjust(fn)
    face = kit.face(fw, fh, fn, Obj(ppm=fine(w, 640)))
    kit.box(g, ground, 0, 0, 0.011, fw, fh, 0.016, Obj(faces=Obj(pz=face)))
    for q in [-1, 1]:
        kit.box(g, "#6A4A30", 0, q * (h / 2 - 0.0125), 0.014, w, 0.025, 0.028)
        kit.box(g, "#624329", q * (w / 2 - 0.0125), 0, 0.014, 0.025, h - 0.05, 0.028)
    screws(kit, g, [[-w / 2 + 0.0125, 0], [w / 2 - 0.0125, 0]], 0.028, 0.006, "iron", o.lostScrew)
    return g

def windowBrush(kit=undefined, parent=undefined, o=undefined, *_):
    """Lettering brushed on a window; origin on the glass. An `edge` helps where the room behind is restless. behind: what is seen through the pane, for the contrast."""
    w, h, lines, ink, behind, seed = fields(o, w=0.8, h=0.34, lines=undefined, ink="#F2EBD8", behind="#2A2F31", seed=27)
    g = frame(kit, parent, "windowBrush", o)
    for l in lines:
        undefined if nil(kit.owner) else kit.owner.note(contrastRatio(default(l.ink, ink), default(l.edge, behind)))
    def fn(s=undefined, *_):
        paintLines(s, [merge(Obj(flat=True), l) for l in lines], [0.02, 0.02, w - 0.04, h - 0.04], Obj(ink=ink,
            seed=seed))
        a = 0.8 * wearOf(o).flake  # rubbed away by years of cleaning
        s.adjust(lambda u=undefined, v=undefined, c=undefined, *_: [c[0], c[1], c[2], c[3] * (1 - a * step(0.52, 0.66,
            fbm(u * 24, v * 24, seed)))])
    kit.decal(g, w, h, fn, Obj(ppm=640, lift=0.0005))
    return g

def feltCard(kit=undefined, parent=undefined, o=undefined, *_):
    """Card written with a felt pen and held by two strips of tape."""
    w, h, lines, ground, ink, tape, seed = fields(o, w=0.24, h=0.17, lines=undefined, ground="#EFE6CF", ink="#1F3F86",
        tape="#D8CBA2", seed=6)
    g = frame(kit, parent, "feltCard", o)
    t = 0.0024
    def fn(s=undefined, *_):
        e = wearOf(o)
        coat(s, ground, seed, 4)
        paintLines(s, [merge(Obj(hand="homemade", s=0.13, flat=True, fill=False), l) for l in lines], [0.02, 0.024,
            w - 0.04, h - 0.044], Obj(ink=ink, seed=seed))
        weatherSheet(s, [["sun", e.bleach * 0.6], ["runs", e.dirt * 0.4]], Obj(seed=seed))
    face = kit.face(w, h, fn, Obj(ppm=900))
    kit.box(g, shade(ground, -26), 0, 0, t / 2, w, h, t, Obj(faces=Obj(pz=face)))
    for q in [-1, 1]:
        kit.box(g, tape, q * (w / 2 - 0.012), h / 2 - 0.004, t + 0.0004, 0.05, 0.018, 0.0012).rotation.z = q * 0.6
    return g

def traySign(kit=undefined, parent=undefined, o=undefined, *_):
    """Old metal tray used as a sign, hung by a wire from a nail."""
    w, lines, ground, ink, seed = fields(o, w=0.46, lines=undefined, ground="#8F5430", ink="#F6ECD2", seed=33)
    r = w / 2
    g = frame(kit, parent, "traySign", o)
    T = kit.T
    def fn(s=undefined, *_):
        c = rgb(ground)
        def fn(u=undefined, v=undefined, *_):
            q = hypot(u - r, v - r)
            turned = 7 * sin(q * 190) * step(0.55, 0.7, div(q, r)) + 12 * (noise(u * 60, v * 60, seed) - 0.5)
            light = 26 * exp(-((u + v - w * 0.7) / 0.12) ** 2)
            dull = 30 * step(0.45, 0.7, fbm(u * 6, v * 6, seed))
            return [c[0] + turned + light - dull, c[1] + turned + light * 0.8 - dull * 0.6,
                c[2] + turned + light * 0.5 - dull * 0.3]
        s.each(fn)
        for i in range(28):
            a = div(i, 28) * 2 * PI
            js_fill(s, move([[[0, -0.012], [0.007, 0], [0, 0.012], [-0.007, 0]]], r + cos(a) * r * 0.86,
                r + sin(a) * r * 0.86, 1, a + PI / 2), shade(ground, -50), Obj(alpha=0.7))
        paintLines(s, [merge(Obj(hand="homemade", s=0.17), l) for l in lines], [w * 0.2, w * 0.27, w * 0.6, w * 0.46],
            Obj(ink=ink, seed=seed))
    face = kit.face(w, w, fn, Obj(ppm=fine(w, 640)))
    disc = T.CylinderGeometry(r - 0.012, r - 0.03, 0.012, 40)
    disc.rotateX(PI / 2)
    p = disc.attributes.position
    uv = disc.attributes.uv
    side = 41 * 2
    cap = 40 * 2 + 1
    for i in irange(side, p.count):
        uv.setXY(i, 0.5 + div(p.getX(i), w), 0.5 + div(p.getY(i), w))
    kit.piece(g, disc, [[0, side, kit.swatch(shade(ground, -58)), True], [side, 2 * cap, face, False]], "metal", 0, 0,
        0.014)
    js_flat(kit, g, T.TorusGeometry(r - 0.008, 0.008, 8, 44), shade(ground, -30), Obj(metal=True,
        z=0.02)).name = "tray.rim"
    nail = wireNail(kit, g, Obj(at=[0, r + 0.05, 0], normal=[0, 0, 1], pull=[0, -1, 0.2]))
    eye = screwEye(kit, g, Obj(at=[0, r - 0.002, 0.02], normal=[0, 1, 0], pull=[0, 1, -0.2], tone="brass"))
    kit.tube(g, "#8C8C88", [nail.attach, eye.attach], 0.0018, Obj(segs=6, steps=6))
    return g

CRAFT_BODIES = freeze_data(Obj(brushedTin=brushedTin, domedEnamel=domedEnamel, ridgedGlass=ridgedGlass,
    filmPanel=filmPanel, shapedBlade=shapedBlade, districtPlate=districtPlate, houseNumber=houseNumber,
    handPrices=handPrices, windowBrush=windowBrush, feltCard=feltCard, traySign=traySign))
