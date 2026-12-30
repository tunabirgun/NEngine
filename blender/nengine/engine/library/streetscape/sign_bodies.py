# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/sign_bodies.js. Do not edit.
"""NEngine Sign Bodies

One builder per way of making a sign. Each takes `(atlas, parent, options)` and returns a group whose
origin is the centre of the sign on the wall plane, facing local +Z (standing things have their
origin on the ground). `createSign` in `signs.js` is the public entry; it adds period, culture,
ageing and audits.

Options: x, y, z, yaw, w, h, text, sub, face, subFace, mark, ink, ground, accent, cap, weight, tilt,
seed, and single histories (fade, rain, dents, lostScrew, paintedOut, shadowOf, touchUps, glue, moss,
missing, slipped).
"""
import math
from ...js import (Obj, at, concat, default, div, fields, fill, flat, fold, for_each, freeze_data, get, includes,
    irange, iround, join, length, merge, nil, pairs, push, rem, same, sign, take, text as js_text, truthy, undefined)
from .raster import (rgb, mix, blend, shade, step, noise, fbm, clamp01, rectPath, roundRect, ellipse, move, stream,
    contrastRatio)
from .lettering import setText, fitText
from .emblems import drawEmblem
from .fixings import (screw, screwEye, gland, cableClip, line, chain, wireNail)
from .surfaces import surfaceMaterial as material
from ...core.math import hash2

OUT = [0, 0, 1]

def screws(kit, g, points, z, r=0.009, tone="zinc", lost=undefined):
    """Screws through the face at the given points; a board thicker than its plug still reaches the wall."""
    if lost is undefined:
        lost = -1
    def fn(item, i):
        x, y = take(item, 2)
        return i != lost and screw(kit, g, Obj(at=[x, y, z], normal=OUT, r=r, tone=tone, depth=z + 0.028))
    return for_each(points, fn)

def history(s, o):
    """Individual histories, so that no two signs age the same way. fade: { side: 'left'|'right', amount }; dents: [[u, v, r]]; rain: strength of runs from the top edge; paintedOut: { u, v, w, h, text, tone } an old line covered with a near-match."""
    k = default(o.seed, 1) + 71
    if o.paintedOut:
        p = o.paintedOut
        t = fitText("grotesque", p.text, p.w * 0.94, Obj(cap=p.h * 0.62))
        fill(s, rectPath(p.u, p.v, p.w, p.h), p.tone, Obj(keep=lambda u, v, *_: 0.9 + 0.1 * noise(u * 5, v * 60, k)))
        fill(s, move(t.contours, p.u + p.w * 0.03, p.v + p.h * 0.81), default(o.ink, "#2A2A2A"), Obj(alpha=0.2))
    if o.fade:
        def fn(u=undefined, v=undefined, c=undefined, *_):
            q = 1 - div(u, s.w) if o.fade.side == "left" else div(u, s.w)
            a = o.fade.amount * step(0.25, 0.95, q + 0.12 * (noise(u * 2, v * 3, k) - 0.5))
            return [mix(c[0], 214, a), mix(c[1], 204, a), mix(c[2], 184, a)]
        s.adjust(fn)
    if o.rain:
        def fn_2(u=undefined, v=undefined, c=undefined, *_):
            a = o.rain * step(0.6, 0.86, noise(u * 17, v * 0.5, k + 2)) * math.exp(div(-v, s.h * 0.75))
            return [mix(c[0], 62, a), mix(c[1], 54, a), mix(c[2], 45, a)] if a > 0.01 else None
        s.adjust(fn_2)
    if o.shadowOf:
        u0, v0, w0, h0 = take(o.shadowOf, 4)  # where something hung for years the colour stayed fresh
        def fn_3(u=undefined, v=undefined, c=undefined, *_):
            e = min(u - u0, u0 + w0 - u, v - v0, v0 + h0 - v)
            if e < -0.012:
                return None
            a = 0.3 * step(-0.004, 0.004, e)
            d = 0.35 * math.exp(-(e / 0.006) ** 2)
            return [mix(c[0] * (1 - d), min(255, c[0] * 1.35 + 14), a), mix(c[1] * (1 - d), min(255, c[1] * 1.35 + 12),
                a), mix(c[2] * (1 - d), min(255, c[2] * 1.3 + 8), a)]
        s.adjust(fn_3)
    for u0_2, v0_2, w0_2, h0_2, tone, *_ in default(o.touchUps, []):
        t_2 = rgb(tone)  # brushed over in a near match
        def fn_4(u=undefined, v=undefined, c=undefined, *_, u0_2=u0_2, w0_2=w0_2, v0_2=v0_2, h0_2=h0_2, t_2=t_2):
            e = min(u - u0_2, u0_2 + w0_2 - u, v - v0_2, v0_2 + h0_2 - v) + 0.012 * (noise(u * 26, v * 60, k + 5) - 0.5)
            a = step(-0.002, 0.004, e) * (0.86 + 0.14 * noise(u * 9, v * 70, k + 6))
            return [mix(c[0], t_2[0], a), mix(c[1], t_2[1], a), mix(c[2], t_2[2], a)] if a > 0.01 else None
        s.adjust(fn_4)
    if o.moss:
        def fn_5(u=undefined, v=undefined, c=undefined, *_):
            a = o.moss * step(0.5, 0.78, fbm(u * 9, v * 9, k + 8) + 0.5 * div(v, s.h) - 0.18)
            return [mix(c[0], 84, a), mix(c[1], 96, a), mix(c[2], 58, a)] if a > 0.01 else None
        s.adjust(fn_5)
    if truthy(o.glue):
        for u0_3, v0_3, w0_3, h0_3, *_ in o.glue:
            def fn_6(u=undefined, v=undefined, c=undefined, *_, u0_3=u0_3, w0_3=w0_3, v0_3=v0_3, h0_3=h0_3):
                e = min(u - u0_3, u0_3 + w0_3 - u, v - v0_3, v0_3 + h0_3 - v)  # torn sticker backs
                if e < 0:
                    return None
                a = 0.75 * step(0.44, 0.56, 0.7 * noise(u * 40, v * 40, k + 9) + 0.5 * math.exp(-e / 0.01))
                return [mix(c[0], 205, a), mix(c[1], 196, a), mix(c[2], 176, a)]
            s.adjust(fn_6)
    for u0_4, v0_4, r, *_ in default(o.dents, []):
        def fn_7(u=undefined, v=undefined, c=undefined, *_, u0_4=u0_4, r=r, v0_4=v0_4):
            p = div(u - u0_4, r)
            q = div(v - v0_4, r * 0.7)
            d = math.hypot(p, q)
            if d > 1.15:
                return None
            e = math.exp(-((d - 0.82) / 0.2) ** 2) * (34 if q > 0 else -46) + 10 * (-q if d < 0.6 else 0)
            return [c[0] + e, c[1] + e, c[2] + e]
        s.adjust(fn_7)

def supply(kit, g, from_, down=0.5, side=0.06):
    """Supply cable: out of a gland in the sign, along the wall under two saddles, into the wall through a second gland."""
    a = gland(kit, g, Obj(at=from_, normal=[0, 1, 0], r=0.006)).attach
    x = from_[0] + side
    y = from_[1]
    kit.tube(kit.anchor(g, "fixing.cable", 0, 0, 0), "#1E1D1C", [a, [a[0] + side * 0.3, a[1] + 0.05, a[2] * 0.8], [x,
        a[1] + 0.05, 0.02], [x, y + 0.1 + down * 0.4, 0.007], [x, y + 0.12 + down, 0.007], [x, y + 0.14 + down, -0.02]],
        0.006, Obj(segs=6, steps=26))
    for k in [0.35, 0.85]:
        cableClip(kit, g, Obj(at=[x, y + 0.12 + down * k, 0], normal=OUT, along=[0, 1, 0], r=0.006))

def place(contours=undefined, u=undefined, v=undefined, *_):
    return move(contours, u, v)

def frame(kit, parent=undefined, type_=undefined, o=undefined):
    g = kit.anchor(parent, f"sign.{js_text(type_)}" if nil(o.name) else o.name, default(o.x, 0), default(o.y, 0),
        default(o.z, 0), default(o.yaw, 0))
    if o.tilt:
        g.rotateZ(o.tilt)
    g.userData.sign = Obj(type=type_, face=o.face, text=o.text)
    return g

def paintGround(s, colour, seed, amp=9):
    c = rgb(colour)
    def fn(u=undefined, v=undefined, *_):
        n = (fbm(u * 5, v * 9, seed) - 0.5) * amp
        return [c[0] + n, c[1] + n, c[2] + n]
    s.each(fn)

def reach(t, extra=undefined, *_):
    """Ink of a set line above and below its baseline, accents and cedillas included."""
    if extra is undefined:
        extra = 0
    lo = 0
    hi = 0
    for c in t.contours:
        for p in c:
            lo = min(lo, p[1])
            hi = max(hi, p[1])
    return [lo - extra, hi + extra]

def compose(s, o=undefined, opts=undefined):
    """Title, optional second line and mark, centred in a box of the sheet. Returns the title's metrics."""
    x, y, w, h, pad, keep, clear = fields(opts, x=0, y=0, w=undefined, h=undefined, pad=0.06, keep=None,
        clear=undefined)
    if w is undefined:
        w = s.w
    if h is undefined:
        h = s.h
    if clear is undefined:
        clear = min(0.03, h * 0.09)
    ink = o.ink
    second = default(o.accent, ink)
    sub = o.sub
    m = h * default(o.markSize, 0.74) if o.mark else 0
    room = w - 2 * pad - (m + pad * 0.7 if m else 0)
    cap0 = h * (0.4 if sub else 0.52) if nil(o.cap) else o.cap
    def set_(cap=undefined, *_):
        return fitText(o.face, o.text, room, Obj(cap=cap, tracking=default(o.tracking, 0.02), slant=o.slant,
            wobble=default(o.wobble, 0), arch=o.arch, skip=o.skip, seed=o.seed))
    q = fitText(default(o.subFace, "geometric"), sub, room * 0.96, Obj(cap=default(o.subCap, h * 0.15), tracking=0.07,
        seed=o.seed)) if sub else None
    subBase = y + h * default(o.subBaseline, 0.85)
    # Dots, accents and cedillas need room too: the whole ink stays between the lines of the board.
    over = y + clear
    under = subBase + reach(q)[0] - h * 0.03 if q and subBase > y + h * 0.6 else y + h - clear
    def brush(k):
        return reach(k, k.cap * default(o.weight, 0) * 0.5)
    t = set_(cap0)
    ink01 = brush(t)
    if ink01[1] - ink01[0] > under - over:
        t = set_(div(t.cap * (under - over), ink01[1] - ink01[0]))
        ink01 = brush(t)
    used = t.width + (m + pad * 0.7 if m else 0)
    left = x + pad if o.align == "left" else x + (w - used) / 2
    tx = left + (m + pad * 0.7 if m and o.markSide != "right" else 0)
    base = max(over - ink01[0], min(under - ink01[1], y + (h * default(o.baseline,
        0.565) if sub else h / 2 + t.cap / 2)))
    if o.shadowInk:
        fill(s, place(t.contours, tx + t.cap * 0.055, base + t.cap * 0.055), o.shadowInk, Obj(keep=keep))
    if o.outlineInk:
        for g in t.glyphs:
            for c in g.contours:
                s.line(place([[*c, c[0]]], tx, base)[0], t.cap * 0.09, o.outlineInk, Obj(keep=keep))
    if o.weight:
        for c in t.contours:
            s.line(place([[*c, c[0]]], tx, base)[0], t.cap * o.weight, ink, Obj(keep=keep))  # a loaded brush
    s.text(place(t.contours, tx, base), ink, Obj(keep=keep))
    if m:
        drawEmblem(s, o.mark, left + t.width + pad * 0.7 + m / 2 if o.markSide == "right" else left + m / 2,
            y + h * default(o.markAt, 0.5), m, Obj(a=default(o.markInk, second), b=default(o.markSecond, ink),
            c=o.ground if nil(o.markGround) else o.markGround), Obj(keep=keep))
    if sub:
        s.text(place(q.contours, tx + (0 if o.align == "left" else (t.width - q.width) / 2), subBase), default(o.subInk,
            second), Obj(keep=keep))
    return merge(Obj(left=tx, base=base), t)

def age(s, o, opts=undefined):
    under, flake, bleach, dirt = fields(opts, under="#8C8577", flake=0.5, bleach=0.5, dirt=0.5)
    a = default(o.age, 0.4)
    k = default(o.seed, 1)
    e = Obj(bleach=a, flake=a, dirt=a) if nil(o.wear) else o.wear
    if bleach:
        s.bleach(e.bleach * bleach * 0.62, k + 11)
    if flake and e.flake > 0.08:
        s.flake(clamp01(e.flake * flake * 0.72), under, k + 23)
    if dirt:
        s.dirt(e.dirt * dirt, k + 31)
    history(s, o)

def tinSign(kit=undefined, parent=undefined, o=undefined, *_):
    """Tin sheet painted by hand: uneven capitals, folded edge, rust under the nails."""
    w, h, ground = fields(o, w=1.6, h=0.42, ground="#2F6B62")
    g = frame(kit, parent, "tin", o)
    seed = default(o.seed, 1)
    nails = [[0.05, 0.05], [w - 0.05, 0.05], [0.05, h - 0.05], [w - 0.05, h - 0.05], [w / 2, 0.04]]
    def fn(s=undefined, *_):
        paintGround(s, ground, seed, 12)
        s.line([[0.035, 0.035], [w - 0.035, 0.035], [w - 0.035, h - 0.035], [0.035, h - 0.035], [0.035, 0.035]], 0.012,
            default(o.accent, "#E0B75A"), Obj(keep=lambda u, v, *_: 0.6 + 0.4 * noise(u * 14, v * 14, seed)))
        compose(s, merge(Obj(face="hand", wobble=0.8, ink="#F0E6CF", accent="#E0B75A"), o, ground=ground), Obj(pad=0.1,
            clear=0.05))
        age(s, o, Obj(under="#7B5138", flake=0.75))
        s.rust(nails, 0.16, seed + 3, min(0.95, 2 * o.wear.rust) if o.wear else 0.95)
        for u, v in nails:
            fill(s, ellipse(u, v, 0.009), "#3B2A20")
    face = kit.face(w, h, fn)
    kit.box(g, shade(ground, -30), 0, 0, 0.018, w, h, 0.02, Obj(faces=Obj(pz=face)))
    for sx in [-1, 1]:
        kit.box(g, "#5A4636", sx * w * 0.36, 0, 0.004, 0.04, h * 0.86, 0.012)
    screws(kit, g, [[u - w / 2, h / 2 - v] for u, v in nails], 0.028, 0.008, "iron", o.lostScrew)
    return g

def timberFascia(kit=undefined, parent=undefined, o=undefined, *_):
    """Painted timber fascia with slab capitals between two gold lines ."""
    w, h, ground = fields(o, w=2, h=0.42, ground="#1D2428")
    g = frame(kit, parent, "timberFascia", o)
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        c = rgb(ground)
        def fn(u=undefined, v=undefined, *_):
            n = (noise(u * 3, v * 70, seed) - 0.5) * 11
            j = -10 if abs(v - h * 0.5) < 0.003 else 0
            return [c[0] + n + j, c[1] + n + j, c[2] + n + j]
        s.each(fn)
        line = default(o.accent, "#C79B4B")
        for v in [0.045, h - 0.045]:
            s.line([[0.06, v], [w - 0.06, v]], 0.009, line)
        for u in [0.05, w - 0.05]:
            s.line(ellipse(u, h / 2, 0.022, h / 2 - 0.05, 14, math.pi / 2 if u < 1 else -math.pi / 2,
                math.pi * 1.5 if u < 1 else math.pi / 2)[0], 0.009, line)
        compose(s, merge(Obj(face="slabnarrow", ink="#D9B36A", shadowInk=shade(ground, -18)), o, ground=ground),
            Obj(pad=0.12, clear=0.062))
        age(s, o, Obj(under="#6E5B48", flake=0.5, bleach=0.3))
    face = kit.face(w, h, fn)
    kit.box(g, ground, 0, 0, 0.03, w, h, 0.05, Obj(faces=Obj(pz=face)))
    kit.box(g, shade(ground, 16), 0, h / 2 + 0.022, 0.058, w + 0.07, 0.045, 0.11)
    kit.box(g, shade(ground, 9), 0, -h / 2 - 0.012, 0.04, w + 0.03, 0.026, 0.075)
    if o.angles is False:
        # no room below: bolted through the face
        screws(kit, g, [[-w * 0.42, 0], [w * 0.42, 0]], 0.055, 0.009, "iron", o.lostScrew)
    else:
        for s in [-1, 1]:
            # iron angles under the board
            x = s * w * 0.34
            y = -h / 2 - 0.028
            kit.box(g, "#2B2A28", x, y, 0.035, 0.035, 0.007, 0.07, Obj(metal=True))
            kit.box(g, "#2B2A28", x, y - 0.045, 0.004, 0.035, 0.09, 0.008, Obj(metal=True))
            screws(kit, g, [[x, y - 0.06]], 0.008, 0.007)
    return g

def woodLetters(kit=undefined, parent=undefined, o=undefined, *_):
    """Letters sawn from wood on a board. A lost letter leaves its unfaded print and nail holes."""
    w, h, ground, ink, missing, replaced = fields(o, w=2, h=0.42, ground="#6A4A33", ink="#D8B678", missing=[],
        replaced=None)
    g = frame(kit, parent, "woodLetters", o)
    seed = default(o.seed, 1)
    t = fitText(default(o.face, "geometric"), o.text, w - 0.2, Obj(cap=default(o.cap, h * 0.56), tracking=0.08,
        seed=seed))
    x0 = -t.width / 2
    y0 = -t.cap / 2
    def fn(s=undefined, *_):
        c = rgb(ground)
        def fn(u=undefined, v=undefined, *_):
            n = (noise(u * 2.2, v * 60, seed) - 0.5) * 26 + (noise(u * 1.3, v * 9, seed + 2) - 0.5) * 12
            j = -26 if rem(v, 0.14) < 0.005 else 0
            return [c[0] + n + j, c[1] + n * 0.85 + j, c[2] + n * 0.7 + j]
        s.each(fn)
        age(s, o, Obj(flake=0, bleach=0.6, dirt=0.7))
        s.stands(place(t.contours, w / 2 + x0, h / 2 - y0))
        for q in t.glyphs:
            if includes(missing, q.index):
                fill(s, place(q.contours, w / 2 + x0, h / 2 - y0), shade(ground, -22), Obj(alpha=0.85))
                u = w / 2 + x0 + q.x + t.cap * 0.3
                for v in [0.4, 0.6]:
                    fill(s, ellipse(u, h * v, 0.008), "#1C1410")
    face = kit.face(w, h, fn)
    undefined if nil(kit.owner) else kit.owner.note(contrastRatio(ink, ground))
    kit.box(g, shade(ground, -14), 0, 0, 0.02, w, h, 0.035, Obj(faces=Obj(pz=face)))
    screws(kit, g, flat([[[a * (w / 2 - 0.05), b * (h / 2 - 0.05)] for b in [-1, 1]] for a in [-1, 1]]), 0.0375, 0.01,
        "iron", o.lostScrew)
    for q in t.glyphs:
        if includes(missing, q.index):
            continue
        odd = same(get(replaced, "index"), q.index)
        tone = blend(ink, "#8E7A5E", default(o.age, 0.4) * 0.5 * noise(q.index, 3, seed) + 0.05)
        m = kit.cutOut(g, replaced.ink if odd else tone, q.contours, 0.022, Obj(x=x0, y=y0, z=0.0385))
        if same(o.slipped, q.index):
            # hangs from its upper nail
            a = -0.11
            px = x0 + q.x + t.cap * 0.3
            py = -y0
            m.rotation.z = a
            m.position.x = px - (px - x0) * math.cos(a) + (py - y0) * math.sin(a)
            m.position.y = py - (px - x0) * math.sin(a) - (py - y0) * math.cos(a) - 0.012
    return g

def metalLetters(kit=undefined, parent=undefined, o=undefined, *_):
    """Cast or cut metal letters standing off a strip."""
    w, h, ground, ink, missing = fields(o, w=2, h=0.36, ground="#33383A", ink="#B9BAB4", missing=[])
    g = frame(kit, parent, "metalLetters", o)
    seed = default(o.seed, 1)
    t = fitText(default(o.face, "geometric"), o.text, w - 0.16, Obj(cap=default(o.cap, h * 0.56), tracking=0.12,
        seed=seed))
    x0 = -t.width / 2
    y0 = -t.cap / 2
    def fn(s=undefined, *_):
        paintGround(s, ground, seed, 7)
        for u in [w / 3, 2 * w / 3]:
            s.line([[u, 0], [u, h]], 0.004, shade(ground, -26))
        age(s, o, Obj(flake=0, bleach=0.5, dirt=0.8))
        s.stands(place(t.contours, w / 2 + x0, h / 2 - y0))
        for q in t.glyphs:
            U = w / 2 + x0 + q.x
            base = h / 2 - y0
            if includes(missing, q.index):
                fill(s, place(q.contours, w / 2 + x0, base), shade(ground, -20), Obj(alpha=0.75))
                for v in [0.25, 0.75]:
                    fill(s, ellipse(U + t.cap * 0.32, base - t.cap * v, 0.009), "#17120F")
            s.rust([[U + t.cap * 0.18, base], [U + t.cap * 0.5, base]], 0.09, seed + q.index, min(1,
                1.2 * default(o.age, 0.4)) * 0.6)
    face = kit.face(w, h, fn)
    undefined if nil(kit.owner) else kit.owner.note(contrastRatio(ink, ground))
    kit.box(g, ground, 0, 0, 0.02, w, h, 0.034, Obj(faces=Obj(pz=face)))
    screws(kit, g, flat([[[a * (w / 2 - 0.035), b * (h / 2 - 0.035)] for b in [-1, 1]] for a in [-1, 1]]), 0.037, 0.008,
        "zinc", o.lostScrew)
    for q in t.glyphs:
        if not includes(missing, q.index):
            for v in [0.12, 0.88]:
                # studs carry the letter
                kit.rod(g, "#6E6F6C", [x0 + q.x + t.cap * 0.16, y0 + t.cap * v, 0.03], [x0 + q.x + t.cap * 0.16,
                    y0 + t.cap * v, 0.054], 0.006, Obj(segs=6))
            m = kit.cutOut(g, ink, q.contours, 0.03, Obj(metal=True, x=x0, y=y0, z=0.05))
            if same(o.slipped, q.index):
                # turned about the stud that still holds
                a = 0.1
                px = x0 + q.x + t.cap * 0.16
                py = y0 + t.cap * 0.88
                m.rotation.z = a
                m.position.x = px - (px - x0) * math.cos(a) + (py - y0) * math.sin(a)
                m.position.y = py - (px - x0) * math.sin(a) - (py - y0) * math.cos(a)
    return g

def lightBox(kit=undefined, parent=undefined, o=undefined, *_):
    """Aluminium light box with a faded acrylic panel, tube shadows and a crack; one end may be a later, whiter panel."""
    w, h, d, ground = fields(o, w=2, h=0.5, d=0.16, ground="#E9DDB8")
    g = frame(kit, parent, "lightBox", o)
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        c = rgb(ground)
        fresh = w * o.newPanel if o.newPanel else math.inf
        def fn(u=undefined, v=undefined, *_):
            tube = 7 * math.cos((div(v, h) * 2 - 0.5) * math.pi * 2)
            soft = (fbm(u * 2, v * 3, seed) - 0.5) * 10
            k = [240, 236, 224] if u > fresh else c
            return [k[0] + tube * 0.6 + soft, k[1] + tube * 0.5 + soft, k[2] + tube * 0.2 + soft]
        s.each(fn)
        if o.band:
            fill(s, rectPath(0, h * 0.68, w, h * 0.32), o.band)
        compose(s, merge(Obj(face="geometric", ink="#B5382B", accent="#2C5A86", subInk="#F3ECDA" if o.band
            else undefined, baseline=0.54, subBaseline=0.895), o, ground=ground))
        s.bleach(default(o.age, 0.6) * 0.62, seed + 1, "#E6D9BC")
        for k in range(1, 3):
            s.line([[w * k / 3, 0], [w * k / 3, h]], 0.005, "#8F8468", Obj(alpha=0.8))
        if o.cracked:
            s.crack([[w * 0.79, 0], [w * 0.83, h * 0.42], [w * 0.77, h]], 0.006, "#3A3128", seed)
            fill(s, [[[w * 0.79, 0], [w * 0.86, 0], [w * 0.83, h * 0.3]]], "#2C2822")
        s.dirt(default(o.age, 0.6) * 0.55, seed + 9)
        history(s, o)
    face = kit.face(w, h, fn)
    alu = "#8E8F88"
    kit.box(g, "#5B5B55", 0, 0, d / 2, w - 0.02, h - 0.02, d - 0.012, Obj(faces=Obj(pz=face)))
    for s in [-1, 1]:
        kit.box(g, alu, 0, s * (h / 2), d / 2, w + 0.03, 0.032, d + 0.006, Obj(metal=True))
        kit.box(g, alu, s * (w / 2), 0, d / 2, 0.03, h, d + 0.004, Obj(metal=True))
    for s in [-1, 1]:
        kit.box(g, "#4B4A45", s * w * 0.38, -h / 2 - 0.02, d * 0.5, 0.04, 0.008, d, Obj(metal=True))
        kit.box(g, "#4B4A45", s * w * 0.38, -h / 2 - 0.07, 0.004, 0.04, 0.1, 0.008, Obj(metal=True))
        screws(kit, g, [[s * w * 0.38, -h / 2 - 0.09]], 0.008)
    if o.stays is not False:
        for s in [-1, 1]:
            # stay rods between an eye on the box and an eye in the wall
            x = s * w * 0.3
            lo = [x, h / 2 + 0.012, d - 0.03]
            hi = [x, h / 2 + 0.34, 0]
            dir = [0, hi[1] - lo[1], -lo[2]]
            a = screwEye(kit, g, Obj(at=lo, normal=[0, 1, 0], pull=dir))
            b = screwEye(kit, g, Obj(at=hi, normal=OUT, pull=[-v for v in dir]))
            if s > 0 and o.wired:
                line(kit, g, a, b, Obj(sag=0.004, r=0.002, tone="zinc", segs=5))
            else:
                kit.rod(g, "#4B4A45", a.attach, b.attach, 0.006)
    if o.cable is not False:
        supply(kit, g, [w / 2 - 0.14, h / 2 + 0.015, d * 0.5])
    return g

def vinylBanner(kit=undefined, parent=undefined, o=undefined, *_):
    """Printed vinyl laced over a steel frame: hard gradient, big italic, creases, eyelets, a loose corner."""
    w, h, ground = fields(o, w=2, h=0.5, ground="#C23A2C")
    g = frame(kit, parent, "vinyl", o)
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        a = rgb(ground)
        b = rgb(shade(ground, 38) if nil(o.ground2) else o.ground2)
        def fn(u=undefined, v=undefined, *_):
            t = div(v, h)
            k = 7 * math.sin(u * 21 + 7 * v + 5 * noise(u * 3, v * 2, seed)) * math.exp(-min(v, h - v) / 0.05)
            return [mix(a[0], b[0], t) + k, mix(a[1], b[1], t) + k, mix(a[2], b[2], t) + k]
        s.each(fn)
        if o.band:
            fill(s, rectPath(0, h * 0.68, w, h * 0.32), o.band)
        compose(s, merge(Obj(face="italic", ink="#FFF6E2", accent="#FFF6E2", outlineInk=o.outline, baseline=0.55,
            subBaseline=0.875), o, ground=ground))
        s.bleach(default(o.age, 0.3) * 0.5, seed)
        u = 0.04
        while u < w:
            for v in [0.028, h - 0.028]:
                fill(s, ellipse(u, v, 0.012), "#8E8D86")
                fill(s, ellipse(u, v, 0.006), "#1B1815")
            u += (w - 0.08) / 8
        s.dirt(default(o.age, 0.3) * 0.4, seed + 4)
        history(s, o)
    face = kit.face(w, h, fn)
    for s in [-1, 1]:
        kit.box(g, "#6D6C66", 0, s * (h / 2 + 0.02), 0.03, w + 0.08, 0.028, 0.028, Obj(metal=True))
        kit.box(g, "#6D6C66", s * (w / 2 + 0.025), 0, 0.03, 0.028, h + 0.06, 0.028, Obj(metal=True))
    geo = kit.T.BoxGeometry(w, h, 0.008, 8, 4, 1)
    p = geo.attributes.position
    for i in irange(p.count):
        u = div(p.getX(i), w) + 0.5
        v = div(p.getY(i), h) + 0.5
        p.setZ(i, p.getZ(i) - 0.012 * math.sin(math.pi * u) * math.sin(math.pi * v) + (0.07 * max(0,
            u + v - 1.55) if o.loose else 0))
    geo.computeVertexNormals()
    for s in [-1, 1]:
        for y in [-1, 1]:
            kit.box(g, "#6D6C66", s * w * 0.4, y * (h / 2 + 0.045), 0.012, 0.035, 0.06, 0.024, Obj(metal=True))
            screws(kit, g, [[s * w * 0.4, y * (h / 2 + 0.058)]], 0.024)
    for i in range(8 + 1):
        for s in [-1, 1]:
            # cord from each eyelet round the frame tube
            x = -w / 2 + 0.04 + i * (w - 0.08) / 8
            y = s * (h / 2 - 0.028)
            e = s * (h / 2 + 0.036)
            if o.loose and s > 0 and i == 8:
                kit.tube(g, "#E4DFD0", [[x, e - 0.016, 0.046], [x + 0.004, e - 0.05, 0.052], [x - 0.006, e - 0.13,
                    0.05]], 0.003, Obj(segs=5, steps=10, metal=False))
                continue
            kit.tube(g, "#E4DFD0", [[x, y, 0.05], [x, y, 0.058], [x + 0.006, (y + e) / 2, 0.056], [x + 0.008, e, 0.032],
                [x + 0.004, e - s * 0.004, 0.014], [x, y + s * 0.02, 0.03], [x, y, 0.05]], 0.0028, Obj(segs=4, steps=16,
                metal=False))
    first = 0
    ranges = []
    for item in [[4, 1], [4, 1], [8, 1], [8, 1], [8, 4, "f"], [8, 4]]:
        a, b, id = take(item, 3)
        n = (a + 1) * (b + 1)
        ranges.append([first, n, face if id else kit.swatch(shade(ground, -40)), not id])
        first += n
    kit.piece(g, geo, ranges, "matte", 0, 0, 0.05)
    return g

def bladeSign(kit=undefined, parent=undefined, o=undefined, *_):
    """Double-sided sign on a bracket, square to the wall."""
    w, h, ground, round, reach = fields(o, w=0.6, h=0.6, ground="#7A2B26", round=False, reach=0.12)
    g = frame(kit, parent, "blade", o)
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        c = rgb(ground)
        corner = rgb(default(o.rim, "#D9C08A"))
        s.each(lambda *_: corner)
        inset = 0.022
        fill(s, ellipse(w / 2, h / 2, w / 2 - inset, h / 2 - inset, 40) if round else rectPath(inset, inset,
            w - 2 * inset, h - 2 * inset), c)
        m = h * default(o.markSize, 0.5) if o.mark else 0
        if m:
            drawEmblem(s, o.mark, w / 2, h * ((0.37 if o.text else 0.5) if nil(o.markAt) else o.markAt), m,
                Obj(a=default(o.ink, "#F1E3BF"), b=default(o.accent, "#D9A441"), c=ground))
        if o.text:
            t = fitText(default(o.face, "condensed"), o.text, w - 0.12, Obj(cap=h * (0.17 if m else 0.3) if nil(o.cap)
                else o.cap, seed=seed))
            s.text(place(t.contours, (w - t.width) / 2, h * ((0.86 if m else 0.5) if nil(o.baseline) else o.baseline)
                + (0 if m or o.baseline else t.cap / 2)), default(o.ink, "#F1E3BF"))
        if o.sub:
            q = fitText(default(o.face if nil(o.subFace) else o.subFace, "condensed"), o.sub, w - 0.12,
                Obj(cap=default(o.subCap, h * 0.12), tracking=0.04, seed=seed))
            fill(s, place(q.contours, (w - q.width) / 2, h * 0.88), default(o.accent, "#D9A441"))
        age(s, o, Obj(under="#5C4638", flake=0.6))
    face = kit.face(w, h, fn)
    out = reach + w / 2
    if round:
        geo = kit.T.CylinderGeometry(w / 2, w / 2, 0.036, 28)
        geo.rotateZ(math.pi / 2)
        # side rows, then centre points and rim of each cap
        side = (28 + 1) * 2
        cap = 28 * 2 + 1
        m = kit.piece(g, geo, [[0, side, kit.swatch(shade(ground, -30)), True], [side, 2 * cap, face, False]], "matte",
            0, 0, out)
        m.userData.disc = True
        uv = geo.attributes.uv
        p = geo.attributes.position
        for i in irange(side, p.count):
            uv.setXY(i, 0.5 - div(sign(geo.attributes.normal.getX(i)) * p.getZ(i), w), 0.5 + div(p.getY(i), h))
    else:
        kit.box(g, shade(ground, -30), 0, 0, out, 0.036, h, w, Obj(faces=Obj(px=face, nx=face)))
    iron = "#2B2A28"
    top = h / 2 + 0.05
    kit.rod(g, iron, [0, top, 0], [0, top, out + w / 2 - 0.03], 0.011)
    kit.tube(g, iron, [[0, top - 0.24, 0.01], [0, top - 0.19, reach * 0.55], [0, top - 0.03, reach + 0.07]], 0.007)
    kit.box(g, iron, 0, top - 0.1, 0.006, 0.05, 0.34, 0.012, Obj(metal=True))
    screws(kit, g, [[0, top + 0.045], [0, top - 0.245]], 0.012, 0.01)
    drop = [out - w * 0.16, out + w * 0.16] if round else [out - w * 0.3, out + w * 0.3]
    def rim(z, *_):
        return math.sqrt((h / 2) ** 2 - (z - out) ** 2) if round else h / 2
    for z in drop:
        # clamp on the board, links on the arm
        kit.box(g, iron, 0, rim(z) + 0.004, z, 0.044, 0.03, 0.022, Obj(metal=True))
        chain(kit, g, Obj({"from": [0, top - 0.008, z], "to": [0, rim(z) + 0.016, z], "r": 0.0032, "link": 0.026,
            "tone": "iron"}))
    return g

def verticalStrip(kit=undefined, parent=undefined, o=undefined, *_):
    """Tall narrow strip beside a door with the word running down it."""
    w, h, ground = fields(o, w=0.32, h=1.6, ground="#A8322A")
    g = frame(kit, parent, "verticalStrip", o)
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        paintGround(s, ground, seed, 8)
        s.line([[0.022, 0.022], [w - 0.022, 0.022], [w - 0.022, h - 0.022], [0.022, h - 0.022], [0.022, 0.022]], 0.01,
            default(o.accent, "#F0DDA6"))
        L = [*o.text]
        pitch = div(h - 0.14, len(L))
        cap = min(pitch * 0.74, w * 0.72)
        for i, ch in enumerate(L):
            t = setText(default(o.face, "grotesque"), ch, Obj(cap=cap, squeeze=min(1, div(w * 0.74,
                setText(default(o.face, "grotesque"), ch, Obj(cap=cap)).width))))
            s.text(place(t.contours, (w - t.width) / 2, 0.07 + pitch * (i + 0.5) + cap / 2), default(o.ink, "#FBF1D8"))
        age(s, o, Obj(under="#77706A", flake=0.55, bleach=0.7))
    face = kit.face(w, h, fn)
    kit.box(g, shade(ground, -34), 0, 0, 0.022, w, h, 0.034, Obj(faces=Obj(pz=face)))
    screws(kit, g, [[0, h / 2 - 0.035], [0, -h / 2 + 0.035]], 0.039, 0.009)
    return g

def brassPlate(kit=undefined, parent=undefined, o=undefined, *_):
    """Engraved plate, four screws."""
    w, h, ground = fields(o, w=0.46, h=0.3, ground="#B08F4C")
    g = frame(kit, parent, "brassPlate", o)
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        c = rgb(ground)
        def fn(u=undefined, v=undefined, *_):
            n = (noise(u * 160, v * 4, seed) - 0.5) * 12
            e = min(u, w - u, v, h - v)
            k = -26 * math.exp(-e / 0.022) * (0.5 + noise(u * 20, v * 20, seed + 1))
            return [c[0] + n + k, c[1] + n + k * 0.9, c[2] + n + k * 0.5]
        s.each(fn)
        compose(s, merge(Obj(face="roman", ink="#2E2417", accent="#2E2417", subFace="roman"), o, ground=ground),
            Obj(pad=0.05))
        s.line([[0.018, 0.018], [w - 0.018, 0.018], [w - 0.018, h - 0.018], [0.018, h - 0.018], [0.018, 0.018]], 0.004,
            "#4A3B22")
    face = kit.face(w, h, fn, Obj(ppm=480))
    kit.box(g, shade(ground, -30), 0, 0, 0.008, w, h, 0.012, Obj(metal=True, faces=Obj(pz=face)))
    screws(kit, g, flat([[[a * (w / 2 - 0.03), b * (h / 2 - 0.03)] for b in [-1, 1]] for a in [-1, 1]]), 0.014, 0.007,
        "brass", o.lostScrew)
    return g

def glassLettering(kit=undefined, parent=undefined, o=undefined, *_):
    """Lettering on the inside of a pane: brush script with a drop shade, or stacked block lines. Origin at its centre, on the glass."""
    w, h, lines, ink, behind = fields(o, w=1, h=0.6, lines=undefined, ink="#E8C667", behind="#2A2F31")
    g = frame(kit, parent, "glass", o)
    seed = default(o.seed, 1)
    for r in [Obj(ink=ink)] if nil(lines) else lines:
        # read against the dark behind the pane
        undefined if nil(kit.owner) else kit.owner.note(contrastRatio(default(r.ink, ink), behind))
    def fn(s=undefined, *_):
        def keep(u, v, *_):
            return 1 - default(o.age, 0.3) * step(0.56, 0.7, fbm(u * 22, v * 22, seed))
        rows = [Obj(text=o.text, face=default(o.face, "script"), cap=h * 0.42)] if nil(lines) else lines
        total = fold(rows, lambda a, r: a + r.cap * 1.5, 0) - rows[len(rows) - 1].cap * 0.5
        v = (h - total) / 2
        for r in rows:
            t = fitText(default(r.face, "script"), r.text, w * 0.96, Obj(cap=r.cap, arch=default(r.arch, 0),
                tracking=default(r.tracking, 0.01), seed=seed))
            v += t.cap
            if r.shade is not False:
                fill(s, place(t.contours, (w - t.width) / 2 + t.cap * 0.05, v + t.cap * 0.05), "#231A14", Obj(alpha=0.8,
                    keep=keep))
            fill(s.stands(place(t.contours, (w - t.width) / 2, v)), place(t.contours, (w - t.width) / 2, v),
                default(r.ink, ink), Obj(keep=keep))
            if r.rule:
                s.line([[w * 0.2, v + r.cap * 0.28], [w * 0.8, v + r.cap * 0.22]], 0.011, default(r.ink, ink),
                    Obj(keep=keep))
            v += r.cap * 0.5
    kit.decal(g, w, h, fn, Obj(ppm=320, lift=0.004))
    return g

def neonSign(kit=undefined, parent=undefined, o=undefined, *_):
    """Glass tube sign, unlit: dull tube over its own shadow, blacked-out joins, transformer box. One length may be out."""
    w, h, ground, tube = fields(o, w=0.9, h=0.5, ground="#1B1D20", tube="#D7C4B8")
    g = frame(kit, parent, "neon", o)
    seed = default(o.seed, 1)
    undefined if nil(kit.owner) else kit.owner.note(contrastRatio(tube, ground))
    def fn(s=undefined, *_):
        paintGround(s, ground, seed, 5)
        t = fitText(default(o.face, "geometric"), o.text, w - 0.16, Obj(cap=default(o.cap, h * 0.42), tracking=0.12,
            seed=seed))
        s.stands(place(t.contours, (w - t.width) / 2, h * 0.5 + t.cap / 2))
        runs = flat([[Obj(c=[*c, c[0]], dead=same(q.index, o.dead)) for c in place(q.contours, (w - t.width) / 2,
            h * 0.5 + t.cap / 2)] for q in t.glyphs])
        push(runs, Obj(c=concat([*roundRect(0.045, 0.045, w - 0.09, h - 0.09, 0.07)[0]], [[w - 0.115, 0.045]]),
            frame=True))
        for r in runs:
            s.line([[a + 0.008, b + 0.012] for a, b, *_ in r.c], 0.012, "#0B0B0C", Obj(alpha=0.8))
        for r in runs:
            c = default(o.frameTube, "#A9B7B4") if r.frame else tube
            s.line(r.c, 0.015, "#5A5250" if r.dead else c)
            s.line([[a - 0.002, b - 0.002] for a, b, *_ in r.c], 0.005, "#6E6664" if r.dead else shade(c, 26))
        s.dirt(default(o.age, 0.5) * 0.5, seed)
        history(s, o)
    face = kit.face(w, h, fn, Obj(ppm=420))
    kit.box(g, "#17181A", 0, 0, 0.03, w, h, 0.045, Obj(faces=Obj(pz=face)))
    kit.box(g, "#4C4B47", w / 2 - 0.12, h / 2 + 0.044, 0.046, 0.16, 0.09, 0.09, Obj(metal=True))
    screws(kit, g, flat([[[a * (w / 2 - 0.022), b * (h / 2 - 0.022)] for b in [-1, 1]] for a in [-1, 1]]), 0.0525,
        0.008)
    supply(kit, g, [w / 2 - 0.1, h / 2 + 0.088, 0.05], 0.3, 0.1)
    return g

def chalkBoard(kit=undefined, parent=undefined, o=undefined, *_):
    """Slate with chalk prices, standing on the pavement or hung. rows: [[item, price], ...]."""
    w, h, rows, standing = fields(o, w=0.56, h=0.84, rows=[], standing=True)
    g = frame(kit, parent, "chalk", o)
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        def fn(u=undefined, v=undefined, *_):
            n = 16 * step(0.45, 0.8, fbm(u * 5, v * 3 + u * 2, seed)) + (noise(u * 90, v * 90, seed) - 0.5) * 5
            return [38 + n, 43 + n, 41 + n]
        s.each(fn)
        def dust(u=undefined, v=undefined, *_):
            return 0.62 + 0.38 * noise(u * 130, v * 130, seed + 2)
        W = w - 0.12
        t = fitText("casual", o.text, W, Obj(cap=0.09, wobble=0.4, seed=seed))
        s.text(place(t.contours, (w - t.width) / 2, 0.16), default(o.accent, "#E9C46A"), Obj(keep=dust))
        s.line([[0.08, 0.195], [w - 0.09, 0.19]], 0.007, "#DAD6CB", Obj(keep=dust))
        pitch = min(0.13, (h - 0.27) / max(1, len(rows)))
        for i, item in pairs(rows):
            a, b, struck = take(item, 3)
            v = 0.21 + pitch * (i + 0.8)
            cap = pitch * 0.56
            p = setText("casual", b, Obj(cap=cap, wobble=0.4, seed=seed + i))
            q = fitText("casual", a, W - p.width - 0.03, Obj(cap=cap, wobble=0.5, seed=seed + 9 * i))
            fill(s, place(q.contours, 0.06, v), "#E4E0D5", Obj(keep=dust))
            fill(s, place(p.contours, w - 0.06 - p.width, v), "#E4E0D5", Obj(keep=dust))
            if struck:
                s.line([[w - 0.07 - p.width, v - cap * 0.4], [w - 0.05, v - cap * 0.55]], 0.008, "#C9685C",
                    Obj(keep=dust))
    face = kit.face(w, h, fn, Obj(ppm=380))
    # standing boards have their origin on the ground
    b = kit.anchor(g, "chalk.board", 0, 0.06 + h / 2 if standing else 0, 0.14 if standing else 0.015)
    if standing:
        b.rotation.x = -0.16
    kit.box(b, "#2A2E2C", 0, 0, 0, w, h, 0.016, Obj(faces=Obj(pz=face)))
    for s in [-1, 1]:
        kit.box(b, "#7C5A3B", s * (w / 2 + 0.008), -0.02, 0, 0.036, h + (0.12 if standing else 0.04), 0.03)
        kit.box(b, "#7C5A3B", 0, s * (h / 2 + 0.006), 0.001, w, 0.036, 0.028)
    if standing:
        chain(kit, g, Obj({"from": [0, 0.3, 0.075], "to": [0, 0.27, -0.1], "r": 0.0024}))
    if standing:
        # rail between the back legs, chain stops them sliding
        kit.rod(g, "#6B4C32", [-(w / 2 - 0.03), 0.27, -0.1], [w / 2 - 0.03, 0.27, -0.1], 0.01, Obj(metal=False, segs=6))
    else:
        screws(kit, g, [[-w * 0.4, h / 2 + 0.006], [w * 0.4, h / 2 + 0.006]], 0.028)
    if standing:
        for s in [-1, 1]:
            kit.rod(g, "#6B4C32", [s * (w / 2 - 0.03), 0.012, -0.16], [s * (w / 2 - 0.03), h * 0.95, 0.055], 0.014,
                Obj(metal=False, segs=6))
    return g

def paperNotice(kit=undefined, parent=undefined, o=undefined, *_):
    """Sheet of paper held with tape, corners lifting."""
    w, h, lines, ground = fields(o, w=0.3, h=0.42, lines=[], ground="#E6DFCB")
    g = frame(kit, parent, "paper", o)
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        c = rgb(ground)
        r = stream(seed)
        tear = r.range(0.02, 0.05)
        fill(s, [[[0.02, 0.02], [w + 0.02, 0.02], [w + 0.02, h + 0.02 - tear * 1.6], [w + 0.02 - tear, h + 0.02], [0.02,
            h + 0.02]]], c)
        for k in [0.34, 0.67]:
            s.line([[0.02, h * k], [w + 0.02, h * k + 0.004]], 0.004, shade(c, -22), Obj(alpha=0.7))
        v = 0.02 + h * 0.1
        for l in lines:
            t = fitText(default(l.face, "hand"), l.text, w * 0.88, Obj(cap=l.cap, wobble=default(l.wobble, 0.5),
                seed=seed))
            v += t.cap
            s.text(place(t.contours, 0.02 + (w - t.width) / 2, v), default(l.ink, "#28303E"))
            v += l.cap * 0.55
        s.adjust(lambda u=undefined, v2=undefined, k=undefined, *_: [k[0] - 10 * noise(u * 7, v2 * 7, seed),
            k[1] - 12 * noise(u * 7, v2 * 7, seed), k[2] - 22 * noise(u * 7, v2 * 7, seed),
            k[3]] if k[3] > 0.1 else None)
        for u, t in [[0.05, 0.5], [w - 0.01, -0.5]]:
            fill(s, move(rectPath(-0.045, -0.016, 0.09, 0.032), u, 0.03, 1, t), "#CDB98A", Obj(alpha=0.78))
    kit.decal(g, w + 0.04, h + 0.04, fn, Obj(ppm=460, lift=0.005))
    return g

def layeredSign(kit=undefined, parent=undefined, o=undefined, *_):
    """Fascia painted over an older sign that shows through, or a small new board fixed on a larger old one."""
    w, h, ground, old, fresh = fields(o, w=2.1, h=0.46, ground="#C9BFA6", old=undefined, fresh=undefined)
    g = frame(kit, parent, "layered", merge(o, face=get(fresh, "face"), text=get(fresh, "text")))
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        c = rgb(ground)
        under = rgb(old.ground)
        def thin(u, v):
            # the new coat was brushed on lengthways and has worn along the strokes and the edges
            k = 0.55 * noise(u * 1.6, v * 34, seed) + 0.45 * fbm(u * 6, v * 11, seed + 2) + 0.3 * math.exp(-min(v,
                h - v, u, w - u) / 0.03)
            return 0.22 + 0.78 * step(0.55, 0.68, k)
        def fn(u=undefined, v=undefined, *_):
            n = (fbm(u * 8, v * 8, seed + 1) - 0.5) * 10
            k = 0.7 * (thin(u, v) - 0.22)
            return [mix(c[0], under[0], k) + n, mix(c[1], under[1], k) + n, mix(c[2], under[2], k) + n]
        s.each(fn)
        t = fitText(old.face, old.text, w - 0.16, Obj(cap=h * 0.6, tracking=0.05, seed=seed))
        fill(s, place(t.contours, (w - t.width) / 2, h / 2 + t.cap / 2), old.ink, Obj(keep=lambda u, v,
            *_: 0.3 + 0.6 * thin(u, v)))
        s.dirt(0.35, seed + 5)
        s.rust([[0.08, 0.05], [w - 0.09, 0.05], [w * 0.55, 0.04]], 0.2, seed, 0.7)
        history(s, o)
    face = kit.face(w, h, fn)
    kit.box(g, shade(ground, -34), 0, 0, 0.02, w, h, 0.034, Obj(faces=Obj(pz=face)))
    screws(kit, g, flat([[[a * (w / 2 - 0.05), b * (h / 2 - 0.045)] for b in [-1, 1]] for a in [-1, 1]]), 0.037, 0.01,
        "iron")
    if o.wired:
        # the corner that came away is hung on a nail
        a = wireNail(kit, g, Obj(at=[-w / 2 + 0.16, h / 2 + 0.13, 0], normal=OUT, pull=[0, -1, 0.1]))
        b = screwEye(kit, g, Obj(at=[-w / 2 + 0.16, h / 2 - 0.02, 0.037], normal=OUT, pull=[0, 1, 0]))
        line(kit, g, a, b, Obj(sag=0, r=0.0018, tone="zinc", segs=5))
    if fresh:
        (tinSign if fresh.type == "tin" else vinylPlate)(kit, g, merge(Obj(age=0.12), fresh, x=default(fresh.x, 0),
            y=default(fresh.y, 0), z=0.038))
    return g

def vinylPlate(kit=undefined, parent=undefined, o=undefined, *_):
    """Flat printed plastic board, the cheapest new sign."""
    w, h, ground = fields(o, w=1.2, h=0.34, ground="#F1EDE2")
    g = frame(kit, parent, "plate", o)
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        paintGround(s, ground, seed, 4)
        if o.stripe:
            fill(s, rectPath(0, h * 0.86, w, h * 0.14), o.stripe)
        compose(s, merge(Obj(face="grotesque", ink="#1F4F86", accent="#C0392B", baseline=0.5, subBaseline=0.76), o,
            ground=ground))
        age(s, o, Obj(flake=0, dirt=0.6))
    face = kit.face(w, h, fn)
    kit.box(g, shade(ground, -40), 0, 0, 0.007, w, h, 0.012, Obj(faces=Obj(pz=face)))
    for a in [-1, 1]:
        for b in [-1, 1]:
            screws(kit, g, [[a * (w / 2 - 0.028), b * (h / 2 - 0.028)]], 0.013, 0.008)
    return g

def wallAdvert(kit=undefined, parent=undefined, o=undefined, *_):
    """Advertisement painted straight on a wall and mostly gone. Origin on the wall plane."""
    w, h, ground, lines, mark = fields(o, w=2, h=1.4, ground="#C9A44E", lines=undefined, mark=undefined)
    g = frame(kit, parent, "wallAdvert", merge(o, text=join([l.text for l in lines], " "), face=lines[0].face))
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        def keep(u, v, *_):
            # brick joints telegraph through
            e = min(u, w - u, v, h - v)
            course = 0.55 if abs(rem(v / 0.075, 1) - 0.5) > 0.43 else 1
            L = (mix(1, 0.44, o.wear.flake) if o.wear else 0.5) if nil(o.left) else o.left
            n = 0.62 * fbm(u * 2.1, v * 2.1, seed) + 0.23 * noise(u * 14, v * 14, seed + 1) + 0.15 * noise(u * 46,
                v * 46, seed + 2) + 0.2 * div(u, w) - 0.1 + 0.16 * math.exp(-e / 0.05)
            # chips off in flakes, thin before it goes
            return course * (1 - step(L - 0.012, L + 0.012, n)) * (0.92 - 0.5 * step(L - 0.16, L, n))
        fill(s, rectPath(0, 0, w, h), ground, Obj(keep=keep, alpha=0.85))
        s.line([[0.08, 0.08], [w - 0.08, 0.08], [w - 0.08, h - 0.08], [0.08, h - 0.08], [0.08, 0.08]], 0.03,
            lines[0].ink, Obj(keep=keep))
        tall = fold(lines, lambda q, l, i: q + l.cap + ((l.cap * 0.45 if nil(l.gap) else l.gap) if i < len(lines) - 1
            else 0), 0)
        v = max(h * 0.12, h * 0.12 if mark else (h - tall) / 2)  # centred, unless a mark shares the panel
        for l in lines:
            t = fitText(l.face, l.text, w - 0.34, Obj(cap=l.cap, tracking=0.03, seed=seed))
            v += t.cap
            s.text(place(t.contours, 0.17 if l.align == "left" else (w - t.width) / 2, v), l.ink, Obj(keep=keep))
            v += l.cap * 0.45 if nil(l.gap) else l.gap
        if mark:
            drawEmblem(s, mark.kind, mark.u, mark.v, mark.size, Obj(a=mark.ink, b=mark.ink, c=ground), Obj(keep=keep))
    kit.decal(g, w, h, fn, Obj(ppm=170, lift=default(o.lift, 0.004)))
    return g

def streetPlate(kit=undefined, parent=undefined, o=undefined, *_):
    """Street name plate: `bands` of colour from the top, one rim, name and kind of street. Colours follow the town, never a town's emblem."""
    w, h, text, sub, ground, ink, rim, foot, enamel = fields(o, w=0.62, h=0.27, text=undefined, sub="",
        ground="#24467C", ink="#F1EEE3", rim=undefined, foot=None, enamel=True)
    if rim is undefined:
        rim = ink
    g = frame(kit, parent, "streetPlate", merge(Obj(face="plate"), o))
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        paintGround(s, ground, seed, 5)
        if foot:
            fill(s, rectPath(0, h * 0.74, w, h), foot)
            fill(s, rectPath(0, h * 0.715, w, h * 0.03), ink)
        elif rim:
            s.line([[0.018, 0.018], [w - 0.018, 0.018], [w - 0.018, h - 0.018], [0.018, h - 0.018], [0.018, 0.018]],
                0.007, rim)
        # lines are stacked by their ink, so a cedilla never meets the line below
        top = 0.014 if foot else 0.03
        field = h * 0.715 - 0.014 if foot else h - 0.03
        gap = h * 0.05
        def lay(f=undefined, *_):
            t = fitText(default(o.face, "plate"), text, w - 0.1, Obj(cap=h * (0.34 if sub else 0.42) * f,
                tracking=0.04))
            k = fitText(default(o.face if nil(o.subFace) else o.subFace, "plate"), sub, w - 0.1, Obj(cap=h * 0.18 * f,
                tracking=0.06)) if sub else None
            rows = [Obj(q=q, r=reach(q)) for q in (([k, t] if o.kindFirst else [t, k]) if k else [t])]
            def fn(n, opts):
                r = opts.r
                return n + r[1] - r[0]
            return Obj(rows=rows, tall=fold(rows, fn, (len(rows) - 1) * gap))
        set_ = lay(1)
        if set_.tall > field - top:
            set_ = lay(div(field - top - gap, set_.tall - gap) * 0.99)
        if length(set_.rows) == 1:
            src = set_.rows[0]
            q, r = src.q, src.r
            s.text(place(q.contours, (w - q.width) / 2, max(top - r[0], min(field - r[1], (top + field + q.cap) / 2))),
                ink)
        else:
            spare = (field - top - set_.tall) / 3
            v = top + spare
            for item in set_.rows:
                q, r = item.q, item.r
                s.text(place(q.contours, (w - q.width) / 2, v - r[0]), ink)
                v += r[1] - r[0] + gap + spare
        age(s, merge(Obj(age=0.3), o), Obj(flake=0, bleach=0.2 if enamel else 0.6))
        if enamel:
            r = stream(seed)
            i = 0
            while i < iround(6 * default(o.age, 0.3)):
                u = r.pick([0.02, w - 0.03, r.range(0.1, w - 0.1)])
                v = r.pick([0.025, h - 0.03])
                q = r.range(0.01, 0.024)
                fill(s, ellipse(u, v, q * 1.3, q, 9), "#6B3A24")
                fill(s, ellipse(u, v, q * 0.8, q * 0.6, 9), "#241D1A")
                i += 1
            s.rust([[0.03, 0.03], [w - 0.03, 0.03]], 0.14, seed, 0.9 * default(o.age, 0.3))
    face = kit.face(w, h, fn, Obj(ppm=460))
    kit.box(g, shade(ground, -30), 0, 0, 0.006, w, h, 0.01, Obj(faces=Obj(pz=face)))
    screws(kit, g, flat([[[a * (w / 2 - 0.018), b * (h / 2 - 0.02)] for b in [-1, 1]] for a in [-1, 1]]), 0.011, 0.007,
        "zinc", o.lostScrew)
    return g

def valanceText(kit=undefined, parent=undefined, o=undefined, *_):
    """Text for a cloth valance. Parent it to the awning's own valance group so that it moves with the cloth."""
    w, h = fields(o, w=2, h=0.16)
    g = frame(kit, parent, "valance", o)
    def fn(s=undefined, *_):
        t = fitText(default(o.face, "grotesque"), o.text, w * 0.94, Obj(cap=default(o.cap, h * 0.58),
            tracking=default(o.tracking, 0.12), seed=o.seed))
        if truthy(o.ground):
            fill(s, rectPath(0, 0, w, h), o.ground, Obj(keep=lambda u, v, *_: 0.94 - 0.1 * noise(u * 6, v * 12, 3)))
        s.text(place(t.contours, (w - t.width) / 2, h / 2 + t.cap / 2), default(o.ink, "#F2E9D6"), Obj(keep=lambda u, v,
            *_: 1 - default(o.age, 0.4) * 0.8 * step(0.5, 0.72, fbm(u * 16, v * 16, 7))))
    kit.decal(g, w, h, fn, Obj(lift=default(o.lift, 0.004), ppm=300))
    return g

def plankSign(kit=undefined, parent=undefined, o=undefined, *_):
    """Slice of log or plank with a burnt or painted word, as sold and hung by the craft shops."""
    w, h, ground = fields(o, w=0.7, h=0.24, ground="#A9835A")
    g = frame(kit, parent, "plank", o)
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        c = rgb(ground)
        def fn(u=undefined, v=undefined, *_):
            n = (noise(u * 3 + 0.6 * v, v * 34, seed) - 0.5) * 34
            e = 40 * math.exp(-min(v, h - v) / 0.012)
            return [c[0] + n - e, c[1] + n * 0.9 - e, c[2] + n * 0.7 - e]
        s.each(fn)
        compose(s, merge(Obj(face="roman", ink="#2B1B12", accent="#2B1B12"), o, ground=ground), Obj(pad=0.05))
        s.crack([[0, h * 0.62], [w * 0.16, h * 0.55]], 0.006, "#22150E", seed)
    face = kit.face(w, h, fn)
    kit.box(g, shade(ground, -46), 0, 0, 0.02, w, h, 0.03, Obj(faces=Obj(pz=face)))
    nail = [0, h / 2 + 0.17, 0]  # cord from two eyes in the top edge, over a nail and knotted
    f = kit.anchor(g, "fixing.nail", 0, 0, 0)
    f.userData.nxFixing = Obj(at=nail, normal=[0, 0, 1])
    kit.rod(f, "#2B2A28", [0, nail[1], -0.03], [0, nail[1], 0.034], 0.0045)
    kit.rod(f, "#2B2A28", [0, nail[1], 0.032], [0, nail[1], 0.036], 0.011)
    ends = [screwEye(kit, g, Obj(at=[s * w * 0.36, h / 2, 0.02], normal=[0, 1, 0], pull=[-s * w * 0.36, 0.15, 0],
        tone="iron")).attach for s in [-1, 1]]
    top = nail[1] + 0.0085
    kit.tube(g, "#A08A62", [ends[0], [-0.02, top - 0.012, 0.02], [0, top, 0.02], [0.02, top - 0.012, 0.02], ends[1]],
        0.004, Obj(segs=6, steps=30, metal=False))
    for e in ends:
        kit.tube(g, "#A08A62", [[e[0], e[1] + 0.006, e[2] - 0.007], [e[0] + 0.007, e[1] + 0.003, e[2]], [e[0],
            e[1] - 0.002, e[2] + 0.007], [e[0] - 0.007, e[1] + 0.004, e[2]], [e[0], e[1] + 0.01, e[2] - 0.004]], 0.004,
            Obj(segs=6, steps=14, metal=False))
    return g

def crossBox(kit=undefined, parent=undefined, o=undefined, *_):
    """Plain cross-shaped light box on an arm; unlit, no institution's emblem. Square to the wall."""
    size, ground, reach = fields(o, size=0.62, ground="#2E7A56", reach=0.14)
    g = frame(kit, parent, "crossBox", o)
    T = kit.T
    a = size / 2
    b = size * 0.17
    d = 0.12
    c = reach + a
    seed = default(o.seed, 1)
    pts = [[-b, a], [b, a], [b, b], [a, b], [a, -b], [b, -b], [b, -a], [-b, -a], [-b, -b], [-a, -b], [-a, b], [-b, b]]
    def fn(s=undefined, *_):
        k = rgb(ground)
        def in2(u, v):
            p = abs(u - a)
            q = abs(v - a)
            return max(min(a - p, b - q), min(b - p, a - q))
        def fn(u=undefined, v=undefined, *_):
            e = in2(u, v)
            n = 6 * math.cos(u * 60) + (fbm(u * 5, v * 5, seed) - 0.5) * 14
            r = 62 if e > 0.028 and e < 0.044 else 0
            return [k[0] + n + r, k[1] + n + r, k[2] + n + r]
        s.each(fn)
        age(s, merge(Obj(age=0.5), o), Obj(flake=0, bleach=0.7))
    face = kit.face(size, size, fn)
    geo = T.ExtrudeGeometry(T.Shape([T.Vector2(p, q) for p, q in pts]), Obj(depth=d, bevelEnabled=False))
    geo.translate(0, 0, -d / 2)
    geo.rotateY(math.pi / 2)
    kit.K.ensureOutward(geo)
    p = geo.attributes.position
    n = geo.attributes.normal
    uv = geo.attributes.uv
    sides = 0
    while abs(n.getX(sides)) > 0.5:
        sides += 1
    for i in irange(p.count):
        uv.setXY(i, 0.5 - div(sign(n.getX(i)) * p.getZ(i), size), 0.5 + div(p.getY(i), size))
    kit.piece(g, geo, [[0, sides, face, False], [sides, p.count - sides, kit.swatch("#8E8F88"), True]], "matte", 0, 0,
        c)
    kit.box(g, "#4B4A45", 0, 0, 0.005, 0.09, 0.24, 0.01, Obj(metal=True))
    screws(kit, g, [[0, 0.095], [0, -0.095]], 0.01, 0.009)
    for y in [0.05, -0.05]:
        kit.rod(g, "#4B4A45", [0, y, 0.008], [0, y, reach + 0.004], 0.011)
    return g

def barberPole(kit=undefined, parent=undefined, o=undefined, *_):
    """Striped barber's pole in a glass-ended case."""
    h, r, colours = fields(o, h=0.72, r=0.07, colours=["#B4342E", "#E6E0D0", "#2C5A8C"])
    g = frame(kit, parent, "barberPole", o)
    T = kit.T
    reach = default(o.reach, 0.15)
    C = 2 * math.pi * r
    def fn(s=undefined, *_):
        k = [rgb(v) for v in colours]
        def fn(u=undefined, v=undefined, *_):
            t = rem(rem(div(u, C) + div(v, h) * 2.2, 1) + 1, 1)
            i = 0 if t < 0.2 else 1 if t < 0.5 else 2 if t < 0.7 else 1
            n = (noise(u * 30, v * 30, 3) - 0.5) * 8
            return [c + n for c in k[i]]
        s.each(fn)
        age(s, merge(Obj(age=0.35), o), Obj(flake=0.2))
    face = kit.face(C, h, fn)
    geo = T.CylinderGeometry(r, r, h, 24)
    kit.piece(g, geo, [[0, 50, face, False], [50, geo.attributes.position.count - 50, kit.swatch("#C9C2B0"), True]],
        "matte", 0, 0, reach)
    for s in [-1, 1]:
        kit.lathe(g, "#9EA09C", [[0, 0], [r * 1.25, 0], [r * 1.25, 0.03], [r * 0.9, 0.07], [r * 0.3, 0.1], [0,
            0.105]] if s > 0 else [[0, 0], [r * 1.25, 0], [r * 1.25, -0.03], [r * 0.8, -0.055], [0, -0.06]], 0,
            s * h / 2, reach, Obj(segs=16))
        kit.box(g, "#6E6D68", 0, s * h * 0.42, 0.005, 0.07, 0.08, 0.01, Obj(metal=True))
        screw(kit, g, Obj(at=[0, s * h * 0.42 + 0.02, 0.01], normal=OUT, r=0.007))
        kit.rod(g, "#6E6D68", [0, s * h * 0.42 - 0.01, 0.008], [0, s * h * 0.42 - 0.01, reach - r + 0.003], 0.009)
    return g

def enamelPlate(kit=undefined, parent=undefined, o=undefined, *_):
    """Vitreous enamel trade plate: domed, thick rim colour, chips down to black iron with rust halos."""
    w, h, ground, oval = fields(o, w=0.62, h=0.42, ground="#1F4C7A", oval=False)
    g = frame(kit, parent, "enamelPlate", o)
    seed = default(o.seed, 1)
    r = stream(seed)
    def fn(s=undefined, *_):
        rim = rgb(default(o.accent, "#E9E3D2"))
        k = rgb(ground)
        def shapeOf(q, *_):
            return ellipse(w / 2, h / 2, w / 2 - q, h / 2 - q, 48) if oval else roundRect(q, q, w - 2 * q, h - 2 * q,
                0.04)
        s.each(lambda *_: shade(ground, -26))
        fill(s, shapeOf(0), rim)
        fill(s, shapeOf(0.02), k)
        compose(s, merge(Obj(ink=default(o.accent, "#E9E3D2"), face="grotesque"), o, ground=ground),
            Obj(pad=w * 0.16 if oval else 0.06))
        def fn(u=undefined, v=undefined, c=undefined, *_):
            d = 13 * (1 - (div(2 * v, h) - 0.5) ** 2)
            return [c[0] + d, c[1] + d, c[2] + d]
        s.adjust(fn)
        i = 0
        while i < iround(11 * default(o.age, 0.5)):
            # struck at the rim and the screws
            t = r() * math.pi * 2
            on = 0.48 if r() < 0.7 else r.range(0.41, 0.46)
            u = w / 2 + math.cos(t) * w * on
            v = h / 2 + math.sin(t) * h * on
            q = r.range(0.012, 0.03) * (1 if on == 0.48 else 0.6)
            fill(s, move(ellipse(0, 0, q * 1.5, q * 1.2, 11), u, v, 1, t), "#7A4325", Obj(alpha=0.75))
            fill(s, move(ellipse(0, 0, q, q * 0.8, 9), u, v, 1, t), "#241D1A")
            fill(s, move(ellipse(0, 0, q * 0.4, q * 0.3, 7), u + q * 0.3, v, 1, 0), "#5E3420")
            i += 1
        s.dirt(default(o.age, 0.5) * 0.3, seed)
    face = kit.face(w, h, fn, Obj(ppm=420))
    if oval:
        geo = kit.T.CylinderGeometry(0.5, 0.5, 0.014, 40)
        geo.rotateX(math.pi / 2)
        geo.scale(w, h, 1)
        side = 82
        m = kit.piece(g, geo, [[0, side, kit.swatch(shade(ground, -40)), True], [side,
            geo.attributes.position.count - side, face, False]], "matte", 0, 0, 0.008)
        p = m.geometry.attributes.position
        uv = m.geometry.attributes.uv
        for i in irange(side, p.count):
            uv.setXY(i, 0.5 + div(p.getX(i), w), 0.5 + div(p.getY(i), h))
    else:
        kit.box(g, shade(ground, -40), 0, 0, 0.008, w, h, 0.014, Obj(faces=Obj(pz=face)))
    screws(kit, g, [[0, h / 2 - 0.03], [0, -h / 2 + 0.03]] if oval else flat([[[a * (w / 2 - 0.028),
        b * (h / 2 - 0.028)] for b in [-1, 1]] for a in [-1, 1]]), 0.0155, 0.008, "brass", o.lostScrew)
    return g

def tileLettering(kit=undefined, parent=undefined, o=undefined, *_):
    """Letters laid in small square tiles, set into a wall; some tiles gone, some replaced."""
    w, h, tile, ground, ink, border = fields(o, w=1.7, h=0.44, tile=0.022, ground="#DAD3C0", ink="#23517A",
        border="#A8432F")
    g = frame(kit, parent, "tileLettering", o)
    seed = default(o.seed, 1)
    undefined if nil(kit.owner) else kit.owner.note(contrastRatio(ink, ground))
    def fn(s=undefined, *_):
        t = fitText(default(o.face, "slabnarrow"), o.text, w - 0.22, Obj(cap=default(o.cap, h * 0.5), tracking=0.1))
        ref = type(s)(w, h, div(1, tile))
        ref.each(lambda *_: [0, 0, 0])
        fill(ref, place(t.contours, (w - t.width) / 2, h / 2 + t.cap / 2), "#ffffff")
        s.stands(place(t.contours, (w - t.width) / 2, h / 2 + t.cap / 2))
        G = rgb(ground)
        I = rgb(ink)
        B = rgb(border)
        cem = material("cement", Obj(seed=seed, years=25))
        def fn(u=undefined, v=undefined, *_):
            i = math.floor(div(u, tile))
            j = math.floor(div(v, tile))
            x = u - i * tile
            y = v - j * tile
            on = at(ref.data, (min(ref.H - 1, j) * ref.W + min(ref.W - 1, i)) * 4) > 120
            e = min(i, j, math.ceil(div(w, tile)) - 1 - i, math.ceil(div(h, tile)) - 1 - j)
            lost = fbm(i * 0.21, j * 0.21, seed) > 0.8 - 0.22 * default(o.age, 0.4)
            odd = hash2(i, j, seed + 2) < 0.02
            q = (hash2(i, j, seed) - 0.5) * 24
            if lost or min(x, y, tile - x, tile - y) < 0.0016:
                c_2 = cem(u, v)
                d = -14 if lost else -38
                return [c_2[0] + d, c_2[1] + d, c_2[2] + d]
            c = [122, 132, 104] if odd else B if e == 1 else I if on else G
            return [c[0] + q, c[1] + q, c[2] + q]
        s.each(fn)
        s.dirt(default(o.age, 0.4) * 0.5, seed)
    face = kit.face(w, h, fn, Obj(ppm=330))
    kit.box(g, "#8B8578", 0, 0, 0.009, w, h, 0.016, Obj(faces=Obj(pz=face)))
    return g

def crateBoard(kit=undefined, parent=undefined, o=undefined, *_):
    """Slatted crate end with a stencilled word; origin at the bottom centre, standing or stacked."""
    w, h, d, slats, ground, ink = fields(o, w=0.56, h=0.3, d=0.38, slats=3, ground="#C6A87A", ink="#12211A")
    g = frame(kit, parent, "crate", o)
    seed = default(o.seed, 1)
    sh = div(h - 0.012 * (slats - 1), slats)
    def fn(s=undefined, *_):
        c = rgb(ground)  # the word sits on one slat, clear of the gaps
        def fn(u=undefined, v=undefined, *_):
            i = math.floor(div(v, sh + 0.012))
            n = (noise(u * 3 + i * 7, v * 60, seed) - 0.5) * 34 + (hash2(i, 1, seed) - 0.5) * 22
            return [c[0] + n, c[1] + n * 0.9, c[2] + n * 0.7]
        s.each(fn)
        t = fitText("stencil", o.text, w - 0.1, Obj(cap=default(o.cap, sh * 0.68), tracking=0.05))
        low = h - sh / 2
        k = Obj(keep=lambda u, v, *_: 0.92 - 0.55 * step(0.5, 0.7, noise(u * 60, v * 60, seed)))
        if o.mark:
            drawEmblem(s, o.mark, w * 0.5, sh * 1.5 + 0.012, sh * 1.25, Obj(a=ink, b=ink, c=ground), k)
        s.text(place(t.contours, (w - t.width) / 2, (low if o.mark or rem(slats, 2) == 0 else h / 2) + t.cap / 2), ink,
            k)
    face = kit.face(w, h, fn)
    for f in [1, -1]:
        for i in irange(slats):
            y = h - sh / 2 - i * (sh + 0.012)
            r = merge(face)
            b = kit.box(g, shade(ground, -12), 0, y, f * (d / 2 - 0.006), w, sh, 0.012,
                Obj(faces=Obj(pz=face) if f > 0 else Obj()))
            if f > 0:
                uv = b.geometry.attributes.uv
                for q in range(16, 20):
                    uv.setY(q, 1 - div(i * (sh + 0.012) + (1 - uv.getY(q)) * sh, h))
            r
    for s in [-1, 1]:
        for i in range(2):
            kit.box(g, shade(ground, -20), s * (w / 2 - 0.006), h * (0.3 + 0.42 * i), 0, 0.012, h * 0.26, d - 0.026)
        for f in [-1, 1]:
            kit.box(g, shade(ground, -30), s * (w / 2 - 0.026), h / 2, f * (d / 2 - 0.026), 0.026, h, 0.026)
    kit.box(g, shade(ground, -34), 0, 0.006, 0, w - 0.03, 0.01, d - 0.03)
    return g

def vinylWindow(kit=undefined, parent=undefined, o=undefined, *_):
    """Cut vinyl on a pane in several styles and colours at once, one line lifting at the end. lines as in glassLettering."""
    w, h, lines, behind = fields(o, w=1.1, h=1.0, lines=undefined, behind="#2A2F31")
    g = frame(kit, parent, "vinylWindow", o)
    seed = default(o.seed, 1)
    for l in lines:
        undefined if nil(kit.owner) else kit.owner.note(contrastRatio(l.ink, behind))
    def fn(s=undefined, *_):
        v = 0.03
        for i, l in pairs(lines):
            t = fitText(l.face, l.text, w * default(l.width, 0.94), Obj(cap=l.cap, arch=default(l.arch, 0),
                tracking=default(l.tracking, 0.02), slant=default(l.slant, 0)))
            v += t.cap + default(l.arch, 0)
            u = 0.03 if l.align == "left" else (w - t.width) / 2
            def lost(a=undefined, b=undefined, *_, i=i, u=u, t=t):
                return 1 - step(0.4, 0.55, noise(a * 24, b * 24, seed)) if i == default(o.peeling,
                    -1) and a > u + t.width * 0.8 else 1
            if l.edge:
                for c in t.contours:
                    s.line(place([[*c, c[0]]], u, v)[0], t.cap * 0.1, l.edge, Obj(keep=lost))
            fill(s.stands(place(t.contours, u, v)), place(t.contours, u, v), l.ink, Obj(keep=lost))
            if l.bar:
                fill(s, rectPath(0.03, v + l.cap * 0.22, w - 0.06, 0.014), l.ink)
            v += l.cap * 0.5 if nil(l.gap) else l.gap
        if o.mark:
            drawEmblem(s, o.mark.kind, o.mark.u, o.mark.v, o.mark.size, Obj(a=o.mark.ink, b=o.mark.ink, c=[30, 36, 38]))
        if o.sun:
            s.adjust(lambda u=undefined, q=undefined, c=undefined, *_: [mix(c[0], 206, o.sun * div(q, h)), mix(c[1],
                200, o.sun * div(q, h)), mix(c[2], 188, o.sun * div(q, h)), c[3]] if c[3] > 0.02 else None)
    kit.decal(g, w, h, fn, Obj(ppm=330, lift=0.004))
    return g

def paintedShutter(kit=undefined, parent=undefined, o=undefined, *_):
    """Rolled-down shutter with the shop painted across its slats, box above, guides, padlocks. Origin at the bottom centre."""
    w, h, slat, ground = fields(o, w=1.6, h=2.1, slat=0.085, ground="#7F8886")
    g = frame(kit, parent, "shutter", o)
    seed = default(o.seed, 1)
    T = kit.T
    def fn(s=undefined, *_):
        c = rgb(ground)
        def fn(u=undefined, v=undefined, *_):
            y = rem(div(v, S), 1)
            k = 16 * math.sin(y * math.pi) - 18 * step(0.9, 1, y) + (noise(u * 2, math.floor(div(v, S)) * 3.1,
                seed) - 0.5) * 12
            return [c[0] + k, c[1] + k, c[2] + k]
        s.each(fn)
        def keep(u, v, *_):
            return (0.25 if rem(div(v, S), 1) > 0.9 else 1) * (1 - 0.75 * step(0.55, 0.72, fbm(u * 6, v * 6, seed + 2)))
        # the second line starts below the tails of the first
        t = fitText(default(o.face, "script"), o.text, w - 0.24, Obj(cap=default(o.cap, 0.34)))
        v0 = default(o.at, h * 0.42)
        q = fitText(default(o.subFace, "condensed"), o.sub, w - 0.3, Obj(cap=default(o.subCap, 0.12),
            tracking=0.06)) if o.sub else None
        v1 = v0 + max(t.cap * 0.42, reach(t)[1]) + 0.035 - reach(q)[0] if q else 0
        if o.panel:
            top = v0 - t.cap * 1.4
            fill(s, roundRect(0.07, top, w - 0.14, max(t.cap * 2.2, v1 + reach(q)[1] + 0.05 - top if q else 0), 0.05),
                o.panel, Obj(keep=keep))
        fill(s, place(t.contours, (w - t.width) / 2 + 0.014, v0 + 0.014), "#2A2A28", Obj(keep=keep))
        s.text(place(t.contours, (w - t.width) / 2, v0), default(o.ink, "#E8D9A8"), Obj(keep=keep))
        if q:
            s.text(place(q.contours, (w - q.width) / 2, v1), default(o.accent, "#E6E1D2"), Obj(keep=keep))
        s.dirt(default(o.age, 0.5) * 0.7, seed)
        s.rust([[0.05, h * 0.9], [w - 0.06, h * 0.82], [w * 0.4, h * 0.95]], 0.12, seed, 0.6)
    n = iround(div(h, slat))
    S = div(h, n)
    face = kit.face(w, h, fn, Obj(ppm=200))
    geo = T.BoxGeometry(w, h, 0.02)
    m = kit.piece(g, geo, [[0, 4, kit.swatch(shade(ground, -30)), True], [4, 12, kit.swatch(shade(ground, -30)), True],
        [16, 4, face, False], [20, 4, kit.swatch(shade(ground, -30)), True]], "matte", 0, h / 2, 0.03)
    m
    for s in [-1, 1]:
        kit.box(g, shade(ground, -24), s * (w / 2 + 0.018), h / 2, 0.035, 0.05, h, 0.06, Obj(metal=True))
    kit.box(g, shade(ground, -8), 0, h + 0.1, 0.09, w + 0.09, 0.2, 0.17, Obj(metal=True))
    kit.box(g, shade(ground, -34), 0, 0.03, 0.034, w - 0.02, 0.06, 0.036, Obj(metal=True))
    for s in [-1, 1]:
        kit.box(g, "#8C7A45", s * w * 0.3, 0.035, 0.066, 0.05, 0.045, 0.022, Obj(metal=True))
        kit.tube(g, "#A9ABA6", [[s * w * 0.3 - 0.014, 0.055, 0.066], [s * w * 0.3 - 0.014, 0.078, 0.062], [s * w * 0.3,
            0.09, 0.058], [s * w * 0.3 + 0.014, 0.078, 0.062], [s * w * 0.3 + 0.014, 0.055, 0.066]], 0.004, Obj(segs=5,
            steps=12))
    return g

def priceBoard(kit=undefined, parent=undefined, o=undefined, *_):
    """Board with slots and loose number cards for prices that change every day. rows: [[item, digits], ...]."""
    w, h, rows, ground = fields(o, w=0.72, h=0.9, rows=[], ground="#1F4A3A")
    g = frame(kit, parent, "priceBoard", o)
    seed = default(o.seed, 1)
    r = stream(seed)
    pitch = (h - 0.24) / max(1, len(rows))
    def fn(s=undefined, *_):
        paintGround(s, ground, seed, 8)
        fill(s, rectPath(0, 0, w, 0.16), default(o.band, "#C9A03C"))
        t = fitText(default(o.face, "condensed"), o.text, w - 0.1, Obj(cap=0.09, tracking=0.06))
        s.text(place(t.contours, (w - t.width) / 2, 0.125), default(o.ink, "#23271F"))
        for i, (a, *_) in pairs(rows):
            v = 0.2 + pitch * (i + 0.62)
            q = fitText("hand", a, w * 0.56, Obj(cap=pitch * 0.4, wobble=0.5, seed=seed + i))
            fill(s, place(q.contours, 0.05, v), "#EDE6D2")
            s.line([[0.04, 0.2 + pitch * (i + 0.94)], [w - 0.04, 0.2 + pitch * (i + 0.94)]], 0.006, shade(ground, 30))
        age(s, merge(Obj(age=0.35), o), Obj(flake=0.4))
    face = kit.face(w, h, fn)
    kit.box(g, shade(ground, -26), 0, 0, 0.014, w, h, 0.02, Obj(faces=Obj(pz=face)))
    for i, (_, digits, *_) in pairs(rows):
        def fn_2(ch, k, all_, *, i=i):
            def fn(s=undefined, *_):
                s.each(lambda *_: [214, 188, 92] if o.oddCard == i and k == 0 else [226, 220, 204])
                t = setText("condensed", ch, Obj(cap=pitch * 0.5))
                s.text(place(t.contours, (cw - t.width) / 2, pitch * 0.61), "#22303E" if k == 0 and o.oddCard == i
                    else "#9C2B25")
            cw = 0.066
            x = w / 2 - 0.05 - (length(all_) - k - 0.5) * (cw + 0.006)
            y = h / 2 - 0.2 - pitch * (i + 0.5)
            card = kit.face(cw, pitch * 0.72, fn)
            b = kit.box(g, "#CFC8B6", x, y, 0.0275, cw, pitch * 0.72, 0.005, Obj(faces=Obj(pz=card)))
            b.rotation.z = r.range(-0.05, 0.05)
        for_each([*digits], fn_2)
    for i_2, _ in pairs(rows):
        kit.box(g, "#8E8F88", w / 2 - 0.16, h / 2 - 0.2 - pitch * (i_2 + 0.5) - pitch * 0.35, 0.029, 0.26, 0.012, 0.012,
            Obj(metal=True))
    for s in [-1, 1]:
        top = [s * w * 0.4, h / 2, 0.014]
        e = screwEye(kit, g, Obj(at=top, normal=[0, 1, 0], pull=[0, 1, 0]))
        k = screwEye(kit, g, Obj(at=[s * w * 0.4, h / 2 + 0.16, 0], normal=OUT, pull=[0, -1, 0]))
        chain(kit, g, Obj({"from": e.attach, "to": k.attach}))
    return g

def stickerLayers(kit=undefined, parent=undefined, o=undefined, *_):
    """Years of small stickers on a door or shutter: torn, bleached, overlapping. Words are generic trades, no names or numbers."""
    w, h, count, words = fields(o, w=0.7, h=0.9, count=14, words=["LOCKS", "REMOVALS", "PLUMBER", "CARPETS", "TO LET",
        "REPAIRS", "KEYS", "WINDOWS"])
    g = frame(kit, parent, "stickers", merge(o, face="condensed", text=""))
    r = stream(default(o.seed, 1))
    tones = [["#E9E4D4", "#A8261F"], ["#E0B93A", "#22303E"], ["#2C5A8C", "#EEE8D8"], ["#B4342E", "#F3E9CF"], ["#E9E4D4",
        "#23517A"], ["#4C7A4E", "#F0EAD8"]]
    def fn(s=undefined, *_):
        for i in irange(count):
            cw = r.range(0.13, 0.24)
            ch = cw * r.range(0.32, 0.6)
            u = r.range(0.02, w - cw - 0.02)
            v = r.range(0.02, h - ch - 0.02)
            turn = r.range(-0.12, 0.12)
            bg, ink = take(r.pick(tones), 2)
            torn = r() < 0.4
            cx = u + cw / 2
            cy = v + ch / 2
            fade = r.range(0, 0.5)
            seed = i * 31 + default(o.seed, 1)
            W = r.pick(words)
            keep = (lambda a=undefined, b=undefined, *_, seed=seed: 1 - step(0.47, 0.5, noise(a * 13, b * 13,
                seed) * 0.6 + 0.4 * noise(a * 41, b * 41, seed + 1))) if torn else None
            def old(c):
                k = rgb(c)
                return [mix(k[0], 208, fade), mix(k[1], 202, fade), mix(k[2], 188, fade)]
            if torn:
                fill(s, move(rectPath(-cw / 2, -ch / 2, cw, ch), cx, cy, 1, turn), "#CFC8B8", Obj(keep=lambda a, b, *_,
                    seed=seed: 0.5 * noise(a * 50, b * 50, seed + 3)))
            fill(s, move(rectPath(-cw / 2, -ch / 2, cw, ch), cx, cy, 1, turn), old(bg), Obj(keep=keep))
            t = fitText("condensed" if i % 3 else "grotesque", W, cw * 0.86, Obj(cap=ch * 0.42))
            fill(s, move(place(t.contours, -t.width / 2, t.cap / 2), cx, cy, 1, turn), old(ink), Obj(keep=keep))
    kit.decal(g, w, h, fn, Obj(ppm=420, lift=default(o.lift, 0.003)))
    return g

def lintelInscription(kit=undefined, parent=undefined, o=undefined, *_):
    """Stone over an old door with cut letters or a date, worn soft, whitewash left in the cuts."""
    w, h, d, ground = fields(o, w=1.3, h=0.32, d=0.09, ground="#BCB29B")
    g = frame(kit, parent, "lintel", o)
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        st = material("concrete", Obj(seed=seed, tone=ground, years=60))
        def fn(u=undefined, v=undefined, *_):
            c = st(u, v)
            p = -22 if noise(u * 34, v * 34, seed) > 0.86 else 0
            e = -20 * math.exp(-min(u, w - u, v, h - v) / 0.02)
            return [c[0] + p + e, c[1] + p + e, c[2] + p + e]
        s.each(fn)
        t = fitText(default(o.face, "roman"), o.text, w - 0.3, Obj(cap=default(o.cap, h * 0.44), tracking=0.16))
        u = (w - t.width) / 2
        v = h / 2 + t.cap / 2
        def keep(a, b, *_):
            return 0.97 - 0.35 * step(0.6, 0.78, fbm(a * 7, b * 7, seed + 3))
        fill(s, place(t.contours, u + 0.003, v + 0.004), shade(ground, 34), Obj(keep=keep))
        s.text(place(t.contours, u, v), shade(ground, -124), Obj(keep=keep))
        fill(s, place(t.contours, u - 0.001, v + 0.001), "#D8D2C2", Obj(keep=lambda a, b, *_: 0.6 * step(0.74, 0.8,
            noise(a * 26, b * 26, seed + 6))))
        for x in [0.09, w - 0.09]:
            drawEmblem(s, default(o.mark, "wheat"), x, h / 2, h * 0.5, Obj(a=shade(ground, -48), b=shade(ground, -48),
                c=ground), Obj(keep=keep))
        s.crack([[w * 0.68, 0], [w * 0.7, h * 0.5], [w * 0.66, h]], 0.005, "#3C352C", seed)
        s.dirt(0.5, seed + 2)
    face = kit.face(w, h, fn)
    kit.box(g, shade(ground, -14), 0, 0, d / 2, w, h, d, Obj(faces=Obj(pz=face)))
    kit.box(g, shade(ground, 6), 0, h / 2 + 0.028, d / 2 + 0.015, w + 0.1, 0.055, d + 0.03)
    return g

def glazedTiles(kit=undefined, parent=undefined, o=undefined, *_):
    """Painted glazed tiles, each a picture of its own part: a name in a frame of leaves, as street and house names in Iberia."""
    cols, rows, tile, ground, ink, accent = fields(o, cols=5, rows=2, tile=0.14, ground="#E9E6DA", ink="#23477C",
        accent="#C79A34")
    w = cols * tile
    h = rows * tile
    g = frame(kit, parent, "glazedTiles", o)
    seed = default(o.seed, 1)
    def fn(s=undefined, *_):
        k = rgb(ground)
        def fn(u=undefined, v=undefined, *_):
            n = (fbm(u * 9, v * 9, seed) - 0.5) * 12 + (hash2(math.floor(div(u, tile)), math.floor(div(v, tile)),
                seed) - 0.5) * 12
            return [k[0] + n, k[1] + n, k[2] + n + 3]
        s.each(fn)
        wash = Obj(keep=lambda u, v, *_: 0.72 + 0.28 * noise(u * 40, v * 40, seed))
        e = 0.032
        for q in [e, e + 0.014]:
            s.line([[q, q], [w - q, q], [w - q, h - q], [q, h - q], [q, q]], 0.005, accent if q > e else ink, wash)
        i = 0
        while i * 0.07 < w - 0.12:
            for y in [e / 2, h - e / 2]:
                fill(s, move(ellipse(0, 0, 0.018, 0.007, 10), 0.07 + i * 0.07, y, 1, 0.5 if i % 2 else -0.5), ink, wash)
            i += 1
        compose(s, merge(Obj(face="roman", weight=0.03), o, ink=ink, accent=ink, ground=ground), Obj(pad=0.075,
            keep=wash.keep))
        def fn_2(u=undefined, v=undefined, c=undefined, *_):
            x = u - math.floor(div(u, tile)) * tile
            y = v - math.floor(div(v, tile)) * tile
            d = min(x, y, tile - x, tile - y)
            i = math.floor(div(u, tile))
            j = math.floor(div(v, tile))
            if d < 0.0018:
                return [118, 110, 96]
            if hash2(i, j, seed + 4) < 0.12 * default(o.age, 0.3) + 0.02 and noise(u * 30, v * 30,
                    seed) > 0.62 and d < 0.03:
                return [186, 168, 136]
            return None
        s.adjust(fn_2)
        s.dirt(default(o.age, 0.3) * 0.25, seed)
    face = kit.face(w, h, fn, Obj(ppm=460))
    kit.box(g, "#8B8578", 0, 0, 0.007, w, h, 0.012, Obj(faces=Obj(pz=face)))
    return g

def hangingBoard(kit=undefined, parent=undefined, o=undefined, *_):
    """Upright lacquered or bare board with the name running down it, hung from two hooks under an eave."""
    w, h, ground, ink = fields(o, w=0.42, h=1.3, ground="#4A3526", ink="#E4D5AE")
    g = frame(kit, parent, "hangingBoard", o)
    seed = default(o.seed, 1)
    L = [*o.text]
    def fn(s=undefined, *_):
        c = rgb(ground)
        def fn(u=undefined, v=undefined, *_):
            n = (noise(u * 46, v * 1.6, seed) - 0.5) * 24
            return [c[0] + n, c[1] + n * 0.85, c[2] + n * 0.7]
        s.each(fn)
        pitch = div(h - 0.2, len(L))
        cap = min(pitch * 0.72, w * 0.62)
        for i, ch in enumerate(L):
            t = setText(default(o.face, "roman"), ch, Obj(cap=cap))
            s.text(place(t.contours, (w - t.width) / 2, 0.1 + pitch * (i + 0.5) + cap / 2), ink)
        age(s, o, Obj(flake=0.25, bleach=0.5))
    face = kit.face(w, h, fn)
    kit.box(g, shade(ground, -14), 0, 0, 0.055, w, h, 0.034, Obj(faces=Obj(pz=face)))
    kit.box(g, shade(ground, -26), 0, h / 2 + 0.018, 0.06, w + 0.1, 0.036, 0.09)
    for s in [-1, 1]:
        b = screwEye(kit, g, Obj(at=[s * w * 0.32, h / 2 + 0.036, 0.055], normal=[0, 1, 0], pull=[0, 1, 0]))
        a = screwEye(kit, g, Obj(at=[s * w * 0.32, h / 2 + 0.2, 0], normal=OUT, pull=[0, -1, 0.6], size=0.02))
        chain(kit, g, Obj({"from": b.attach, "to": a.attach}))
    return g

SIGN_BODIES = freeze_data(Obj(tinSign=tinSign, timberFascia=timberFascia, woodLetters=woodLetters,
    metalLetters=metalLetters, lightBox=lightBox, vinylBanner=vinylBanner, bladeSign=bladeSign,
    verticalStrip=verticalStrip, brassPlate=brassPlate, glassLettering=glassLettering, neonSign=neonSign,
    chalkBoard=chalkBoard, paperNotice=paperNotice, layeredSign=layeredSign, vinylPlate=vinylPlate,
    wallAdvert=wallAdvert, streetPlate=streetPlate, valanceText=valanceText, plankSign=plankSign, crossBox=crossBox,
    barberPole=barberPole, enamelPlate=enamelPlate, tileLettering=tileLettering, crateBoard=crateBoard,
    vinylWindow=vinylWindow, paintedShutter=paintedShutter, priceBoard=priceBoard, stickerLayers=stickerLayers,
    lintelInscription=lintelInscription, glazedTiles=glazedTiles, hangingBoard=hangingBoard))
