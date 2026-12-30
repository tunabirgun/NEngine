# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/road.js. Do not edit.
"""NEngine Road Details

Crossings, covers, stains, kerbs and guiding strips. Pieces take a frame from `atlas.ground()`,
whose local x and y lie on the surface and z is its normal.
"""
import math
from ...js import (Obj, call, default, div, fields, get, includes, irange, merge, omit, pairs, rem, take, truthy,
    undefined)
from ...core.math import hash2
from .raster import (rgb, mix, step, noise, fbm, clamp01, ellipse, rectPath, stream, shade)
from .surfaces import surfaceMaterial as material
from .patches import applyPatches as patch

def crossingPaint(surface, opts):
    """Zebra crossing. Bars run along u (the way traffic moves) and repeat along v.
    first: { age, bar, gap, from } the older paint; then repairs (cuts through it); second: { u0, u1, shift, age } the part
    painted again, shifted so that old and new bars miss each other. On setts paint leaves the joints and crowns first.
    """
    u0, u1, v0, bars, bar, gap, wear, tone, seed, only, skew = fields(opts, u0=0, u1=undefined, v0=0, bars=3, bar=0.27,
        gap=0.21, wear=0.6, tone="#D8D4C6", seed=1, only=None, skew=0)
    if u1 is undefined:
        u1 = surface.w
    m = material(surface.kind, surface.options)
    c = rgb(tone)
    stone = m if get(m, "key") else None
    def fn(u, v, k, *_):
        if only and not only(u, v):
            return None
        wob = 0.008 * (noise(u * 5, v * 3, seed) - 0.5)
        q = v - v0 - skew * (u - u0) + wob
        i = math.floor(div(q, bar + gap))
        t = q - i * (bar + gap)
        if i < 0 or i >= bars:
            return None
        e = min(t, bar - t, u - u0 + 0.03 * (hash2(i, 3, seed) - 0.5), u1 - u + 0.03 * (hash2(i, 4, seed) - 0.5))
        if e < -0.004:
            return None
        keep = step(-0.004, 0.004, e)
        track = math.exp(-((v - surface.h * 0.34) / 0.2) ** 2) * 0.35
        lost = wear * (0.62 + track) + 0.1 * math.exp(-e / 0.02)
        n = 0.5 * fbm(u * 4.6, v * 4.6, seed + 1) + 0.5 * noise(u * 42, v * 42, seed + 2)
        if stone:
            a_2, b = take(stone.key(u, v), 2)
            j = stone(u, v)
            n = 0.42 * hash2(a_2, b, seed + 3) + 0.36 * noise(u * 30, v * 30, seed + 2) + 0.22 * fbm(u * 3, v * 3,
                seed + 1)
            if j[0] < 112:
                keep *= 1 - 0.8 * clamp01(wear + 0.25)
        keep *= 1 - step(1 - lost - 0.05, 1 - lost + 0.05, n) * 0.93
        if keep < 0.02:
            return None
        g = (noise(u * 60, v * 60, seed + 5) - 0.5) * 10 - 34 * wear * noise(u * 3, v * 3, seed + 6)
        a = keep * 0.94
        return [mix(k[0], c[0] + g, a), mix(k[1], c[1] + g, a), mix(k[2], c[2] + g * 0.9, a), max(k[3], a)]
    return fn

def createCrossing(kit, frame, surface, opts=undefined):
    """A stretch of road with an old crossing, a later cut through it and a part painted again."""
    opts = default(opts, Obj())
    first = opts.first
    if first is undefined:
        first = Obj()
    cuts = opts.cuts
    if cuts is undefined:
        cuts = []
    second = opts.second
    if second is undefined:
        second = None
    after = opts.after
    if after is undefined:
        after = None
    o = omit(opts, "first", "cuts", "second", "after")
    painted = None
    seed = default(surface.seed, 1)
    paintFirst = crossingPaint(surface, merge(Obj(wear=0.62, seed=seed + 41), first))
    def wash(u, v, c, *_):
        k = default(surface.wash(u, v, c), c) if surface.wash else c
        return default(paintFirst(u, v, k), k)
    def finish(s=undefined, list_=undefined, *_):
        if second:
            p = crossingPaint(surface, merge(first, Obj(wear=0.16, tone="#E9E6DB", seed=seed + 67), second))
            s.adjust(lambda u=undefined, v=undefined, c=undefined, *_: p(u, v, c) if second.over else p(u, v,
                c) if any(k.inside(u, v) > 0 for k in list_) or default(second.u0, 0) > 0 or second.u1 else None)
        call(after, s, list_)
    painted = patch(kit, frame, merge(surface, wash=wash), cuts, merge(Obj(base=True, after=finish, name="crossing"),
        o))
    return painted

iron = "#4B4643"

def createCover(kit, frame, opts=undefined):
    """Cast covers in generic patterns: 'rings', 'waffle', 'slots' (round), 'grate', 'plate' (square). No lettering, no body's mark."""
    kind, size, x, y, seed, turn, tone = fields(opts, kind="waffle", size=0.6, x=0, y=0, seed=1, turn=0, tone=iron)
    round = kind == "rings" or kind == "waffle" or kind == "slots"
    g = kit.anchor(frame, f"cover.{kind}", x, y, 0)
    h = size / 2
    g.rotation.z = turn
    def fn(s=undefined, *_):
        c = rgb(tone)
        def fn(u=undefined, v=undefined, *_):
            p = u - h
            q = v - h
            r = div(math.hypot(p, q), h)
            a = math.atan2(q, p)
            k = -26
            if kind == "grate":
                k = 4 if abs(q) > h * 0.84 or abs(p) > h * 0.84 else -50 if rem(rem((p + q) / 0.075, 1) + 1,
                    1) < 0.5 else 12
            elif kind == "plate":
                k = -14 if min(h - abs(p), h - abs(q)) < 0.025 else 14 if rem(rem((p + q) / 0.05, 1) + 1,
                    1) < 0.55 and rem(rem((p - q) / 0.05, 1) + 1, 1) < 0.55 else -20
            elif r > 0.9:
                k = 6 if r > 0.94 else -40
            elif kind == "rings":
                k = 8 if r < 0.17 else 15 if rem(r * 7, 1) < 0.55 and rem(a / math.pi * (4 + 3 * math.floor(r * 7)) + 9,
                    1) < 0.72 else -24
            elif kind == "slots":
                k = (-56 if rem(a / math.pi * 5 + 5, 1) < 0.5 else 2) if r > 0.68 and r < 0.84 else 13 if rem(rem(p
                    / 0.034, 1) + 1, 1) < 0.6 and rem(rem(q / 0.034, 1) + 1, 1) < 0.6 else -18
            else:
                k = 6 if r < 0.2 else (-4 if rem(rem(p / 0.03, 1) + 1, 1) < 0.25 else 14) if rem(r * 5,
                    1) < 0.7 and rem(a / math.pi * 9 + 9, 1) < 0.78 else -26
            w = 9 * (noise(u * 20, v * 20, seed) - 0.5)
            rust = 0.45 * step(0.45, 0.75, fbm(u * 5, v * 5, seed + 1))
            return [mix(c[0] + k + w, 118, rust * 0.5), mix(c[1] + k + w, 84, rust * 0.5), mix(c[2] + k + w, 62,
                rust * 0.5)]
        s.each(fn)
    face = kit.face(size, size, fn, Obj(ppm=260))
    if round:
        geo = kit.T.CylinderGeometry(h, h, 0.012, 32)
        side = 66
        geo.rotateX(math.pi / 2)
        m = kit.piece(g, geo, [[0, side, kit.swatch(shade(tone, -20)), True], [side,
            geo.attributes.position.count - side, face, False]], "metal", 0, 0, 0.004)
        uv = geo.attributes.uv
        p = geo.attributes.position
        for i in irange(side, p.count):
            uv.setXY(i, 0.5 + div(p.getX(i), size), 0.5 + div(p.getY(i), size))
        return m
    return kit.box(g, shade(tone, -20), 0, 0, 0.004, size, size, 0.012, Obj(metal=True, faces=Obj(pz=face)))

def createStain(kit, frame, opts=undefined):
    """Thin marks on the ground: 'oil' drip patch, 'puddle' tide mark, 'chalk' goal and lines, 'leak' run from a pipe."""
    kind, w, h, x, y, seed, strength = fields(opts, kind="oil", w=0.6, h=0.5, x=0, y=0, seed=1, strength=0.6)
    T = Obj(oil=[34, 31, 30], puddle=[58, 56, 52], leak=[70, 62, 50], chalk=[226, 222, 208])[kind]
    def fn(s=undefined, *_):
        def fn(u=undefined, v=undefined, *_):
            p = div(u, w) * 2 - 1
            q = div(v, h) * 2 - 1
            r = math.hypot(p, q) + 0.5 * (fbm(u * 5, v * 5, seed) - 0.5)
            a = 0
            if kind == "oil":
                a = step(0.8, 0.25, r) * 0.7 + step(0.6, 0.72, noise(u * 16, v * 16, seed + 1)) * step(1, 0.5, r) * 0.5
            if kind == "puddle":
                a = 0.34 * step(0.84, 0.7, r) + 0.5 * math.exp(-((r - 0.78) / 0.04) ** 2)
            if kind == "leak":
                a = step(1, 0, abs(p) * (1.6 - 0.6 * div(v, h)) + 0.35 * noise(u * 8, v * 3, seed)) * (1 - div(v,
                    h) * 0.6)
            return [*T, clamp01(a * strength)]
        return s.each(fn)
    return kit.decal(frame, w, h, fn, Obj(x=x, y=y, lift=0.0045, ppm=150))

def createMendedKerb(kit, frame, stones, opts=undefined):
    """One kerb course along local x, made of stones of different material. stones: [{ l, kind: 'stone'|'concrete'|'brick'|'cement', paint, drop, chip }]."""
    x, y, d, h, seed, gap = fields(opts, x=0, y=0, d=0.16, h=0.13, seed=1, gap=0.012)
    u = x
    steps = []
    for i, s in pairs(stones):
        tone = Obj(stone="#A6A294", concrete="#B7B3A8", brick="#8E4B36", cement="#9A958A",
            dark="#77766F")[default(s.kind, "stone")]
        m = material("brickOnEdge" if s.kind == "brick" else "concrete", merge(Obj(seed=seed + i, years=20),
            Obj() if s.kind == "brick" else Obj(tone=shade(tone, (hash2(i, 2, seed) - 0.5) * 16))))
        paint = s.paint and rgb(s.paint)
        def skin(W, H=undefined, *_, m=m, paint=paint, s=s, i=i):
            def fn(q=undefined, *_):
                def fn(a=undefined, b=undefined, *_):
                    c = m(a, b)
                    k = step(default(s.wear, 0.5), default(s.wear, 0.5) + 0.08, 1 - fbm(a * 9, b * 9,
                        seed + i) * 0.9) * 0.92 if truthy(paint) else 0
                    e = -20 * math.exp(-min(a, W - a) / 0.012)
                    return [mix(c[0], paint[0], k) + e, mix(c[1], paint[1], k) + e, mix(c[2], paint[2],
                        k) + e] if truthy(paint) else [c[0] + e, c[1] + e, c[2] + e]
                return q.each(fn)
            return kit.face(W, H, fn, Obj(ppm=200))
        L = s.l - gap
        H = h - default(s.drop, 0) + default(s.rise, 0)
        b = kit.box(frame, tone, u + s.l / 2, y, H / 2, L, d, H, Obj(faces=Obj(pz=skin(L, d), ny=skin(L, H), py=skin(L,
            H))))
        if s.turn:
            b.rotation.z = s.turn
        if s.chip:
            kit.box(frame, "#6E6A60", u + s.l * s.chip, y - d / 2 + 0.012, H - 0.018, 0.09, 0.04,
                0.042).rotation.x = 0.5
        steps.append(Obj({"from": u, "to": u + s.l, "kind": default(s.kind, "stone"), "top": H}))
        u += s.l
    return steps

def createTactileStrip(kit, frame, opts=undefined):
    """Yellow guiding strip of 0.3 m tiles with some lost to cement or odd tiles."""
    n, x, y, missing, odd, bars, seed, turn = fields(opts, n=7, x=0, y=0, missing=[2], odd=[5], bars=True, seed=1,
        turn=0)
    w = n * 0.3
    t = material("tactile", Obj(seed=seed, bars=bars))
    hole = material("concrete", Obj(years=25, seed=seed + 2))
    other = material("slabs", Obj(seed=seed + 4, tone="#B0A898"))
    g = kit.anchor(frame, "tactile", x, y, 0)
    g.rotation.z = turn
    def fn(s=undefined, *_):
        def fn(u=undefined, v=undefined, *_):
            i = math.floor(u / 0.3)
            chip = noise(u * 11, v * 11, seed + 5) > 0.8
            if includes(missing, i):
                return [c - 14 - 20 * math.exp(-min(u - i * 0.3, (i + 1) * 0.3 - u, v, 0.3 - v) / 0.02) for c in hole(u,
                    v)]
            if includes(odd, i):
                return other(u, v)
            return hole(u, v) if chip else [c - 24 * fbm(u * 3, v * 3, seed) for c in t(u, v)]
        return s.each(fn)
    kit.decal(g, w, 0.3, fn, Obj(lift=0.004, ppm=210))
    return g

