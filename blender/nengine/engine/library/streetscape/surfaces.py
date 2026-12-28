# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/surfaces.js. Do not edit.
"""NEngine Ground and Wall Surfaces

Paving, road and masonry as pure functions of position in metres. `surfaceMaterial(key, options)`
gives `at(u, v)` as `[r, g, b]` and `at.cell(u, v)`, the centre of the stone, brick or slab under a
point, so that repairs can end on whole units. `registerSurface` adds a local material.
"""
import math
from ...js import (Obj, RangeError, default, div, fields, freeze_data, get, has_own, iround, join, keys, merge, nil,
    omit, rem, take, text, undefined)
from ...core.math import hash2
from .raster import (rgb, mix, step, noise, fbm, clamp01)

def lay(joint=undefined, unit=undefined, k=undefined, grain=undefined):
    return [mix(joint[0], unit[0], k) + grain, mix(joint[1], unit[1], k) + grain, mix(joint[2], unit[2], k) + grain]

def turned(angle, *_):
    c = math.cos(angle)
    s = math.sin(angle)
    return [lambda u=undefined, v=undefined, *_: [u * c + v * s, v * c - u * s], lambda p=undefined, q=undefined,
        *_: [p * c - q * s, p * s + q * c]]

def coursed(opts):
    """Courses of units with half (or random) offset. Units wander a little in size, corners are rounded.
    settle: metres by which courses have sunk or crept, in places only. arc: { lane, rise } lays the courses in segments of a circle, lane by lane.
    """
    unit, joint, tone, jointTone, vary, warm, offset, angle, wander, settle, arc, seed, round, moss, light, lightTone = fields(opts,
        unit=[0.11, 0.1], joint=0.012, tone=undefined, jointTone=undefined, vary=26, warm=8, offset=0.5, angle=0,
        wander=0.2, settle=0, arc=None, seed=1, round=0.3, moss=0, light=0, lightTone="#D9D5C8")
    fwd, back = take(turned(angle), 2)
    T = rgb(tone)
    J = rgb(jointTone)
    L = rgb(lightTone)
    M = [92, 104, 66]
    def creep(p, q0):
        return (settle * 2 * (noise(p * 0.9, q0 * 0.7, seed + 31) - 0.5) * step(0.4, 0.75, noise(p * 0.5, q0 * 0.5,
            seed + 33)) + settle * 0.35 * (noise(p * 4.5, 1, seed + 37) - 0.5) if settle else 0) - (arc.rise * (1 - (2
            * rem(rem(div(p, arc.lane), 1) + 1, 1) - 1) ** 2) if arc else 0)
    def find(u=undefined, v=undefined, *_):
        p, q = take(fwd(u, v), 2)
        q += creep(p, q)
        row = math.floor(div(q, unit[1]))
        shift = row * offset + wander * hash2(row, 5, seed)
        x = div(p, unit[0]) + shift
        col = math.floor(x)
        a = wander * 0.5 * (hash2(col, row, seed + 1) - 0.5)
        b = wander * 0.5 * (hash2(col + 1, row, seed + 1) - 0.5)
        cell = col - 1 if x - col < a else col + 1 if x - col > 1 + b else col
        lo = cell + wander * 0.5 * (hash2(cell, row, seed + 1) - 0.5)
        hi = cell + 1 + wander * 0.5 * (hash2(cell + 1, row, seed + 1) - 0.5)
        return Obj(row=row, cell=cell, dx=min(x - lo, hi - x) * unit[0], dy=min(q - row * unit[1],
            (row + 1) * unit[1] - q), cx=((lo + hi) / 2 - shift) * unit[0], cy=(row + 0.5) * unit[1], p=p, q=q)
    def at(u=undefined, v=undefined, *_):
        c = find(u, v)
        r = min(unit[0], unit[1]) * round
        e = r - math.hypot(r - c.dx, r - c.dy) if c.dx < r and c.dy < r else min(c.dx, c.dy)
        k = step(joint * 0.35, joint * 0.35 + 0.007, e - joint * 0.25 * noise(u * 60, v * 60, seed))
        n = (hash2(c.cell, c.row, seed + 2) - 0.5) * vary
        w = (hash2(c.cell, c.row, seed + 3) - 0.5) * warm
        isLight = light and hash2(c.cell, c.row, seed + 4) < light
        b = L if isLight else T
        crown = 5 * step(0, 0.03, e)
        g = (noise(u * 70, v * 70, seed + 5) - 0.5) * 9
        m = moss * step(0.45, 0.7, fbm(u * 1.4, v * 1.4, seed + 6))
        jt = [mix(J[0], M[0], m), mix(J[1], M[1], m), mix(J[2], M[2], m)]
        return lay(jt, [b[0] + n * (0.4 if isLight else 1) + w + crown, b[1] + n * (0.4 if isLight else 1) + crown,
            b[2] + n * (0.4 if isLight else 1) - w + crown], k, g * (0.4 + 0.6 * k))
    def cell(u, v=undefined, *_):
        c = find(u, v)
        return back(c.cx, c.cy - creep(c.p, c.cy))
    at.cell = cell
    def key(u, v=undefined, *_):
        c = find(u, v)
        return [c.cell, c.row]
    at.key = key
    return at

def plain(tone, seed, opts=undefined):
    broad, fine, scale, streak = fields(opts, broad=14, fine=10, scale=2.2, streak=0)
    T = rgb(tone)
    def at(u=undefined, v=undefined, *_):
        n = (fbm(u * scale, v * scale, seed) - 0.5) * broad * 2 + (noise(u * 95, v * 95,
            seed + 1) - 0.5) * fine + ((noise(u * 60, v * 5, seed + 2) - 0.5) * streak if streak else 0)
        return [T[0] + n, T[1] + n, T[2] + n * 0.95]
    at.cell = lambda u=undefined, v=undefined, *_: [u, v]
    return at

def basalt(o=undefined, *_):
    if o is undefined:
        o = Obj()
    return coursed(merge(Obj(unit=[0.13, 0.115], joint=0.02, tone="#6E716E", jointTone="#45423A", vary=34, moss=0.4,
        round=0.36, wander=0.5, settle=0.05), o))

def granite(o=undefined, *_):
    if o is undefined:
        o = Obj()
    return coursed(merge(Obj(unit=[0.11, 0.1], joint=0.013, tone="#9C9D92", jointTone="#5C5A50", settle=0.035,
        wander=0.34, moss=0.35), o))

def cubes(o=undefined, *_):
    if o is undefined:
        o = Obj()
    return coursed(merge(Obj(unit=[0.085, 0.085], joint=0.009, tone="#85867F", jointTone="#5A584F", vary=20,
        settle=0.02, wander=0.26, light=0.05, moss=0), o))

def interlock(o=undefined, *_):
    if o is undefined:
        o = Obj()
    # zigzag concrete block
    tone, jointTone, seed, angle, second, secondShare = fields(o, tone="#A09D94", jointTone="#6B685F", seed=1, angle=0,
        second=None, secondShare=0)
    fwd, back = take(turned(angle), 2)
    T = rgb(tone)
    J = rgb(jointTone)
    Q = second and rgb(second)
    W = 0.225
    H = 0.1125
    def find(u=undefined, v=undefined, *_):
        p, q0 = take(fwd(u, v), 2)
        tri = abs(rem(rem(p / H, 2) + 2, 2) - 1)
        q = q0 + 0.022 * step(0.25, 0.75, tri)
        row = math.floor(q / H)
        x = p / W + rem(row, 2) * 0.5
        col = math.floor(x)
        return Obj(row=row, col=col, dx=min(x - col, col + 1 - x) * W, dy=min(q - row * H, (row + 1) * H - q),
            cx=(col + 0.5 - rem(row, 2) * 0.5) * W, cy=(row + 0.4) * H)
    def at(u=undefined, v=undefined, *_):
        c = find(u, v)
        b = Q if Q and hash2(c.col, c.row, seed + 8) < secondShare else T
        n = (hash2(c.col, c.row, seed) - 0.5) * 15 + (noise(u * 80, v * 80, seed) - 0.5) * 8
        return lay(J, [b[0] + n, b[1] + n, b[2] + n], step(0.002, 0.008, min(c.dx, c.dy)), 0)
    def cell(u, v=undefined, *_):
        c = find(u, v)
        return back(c.cx, c.cy)
    at.cell = cell
    return at

def paver(o=undefined, *_):
    if o is undefined:
        o = Obj()
    return coursed(merge(Obj(unit=[0.2, 0.1], joint=0.007, tone="#7B5449", jointTone="#4A413A", vary=26, warm=12,
        wander=0, round=0.05), o))

def brickOnEdge(o=undefined, *_):
    if o is undefined:
        o = Obj()
    return coursed(merge(Obj(unit=[0.065, 0.21], joint=0.012, tone="#85503F", jointTone="#857D70", vary=32, wander=0.1,
        round=0.06), o))

def slabs(o=undefined, *_):
    if o is undefined:
        o = Obj()
    return coursed(merge(Obj(unit=[0.3, 0.3], joint=0.008, tone="#A7A398", jointTone="#67635A", vary=18, offset=0,
        wander=0, round=0.03), o))

def asphalt(opts=undefined, *_):
    years, seed, tone = fields(opts, years=8, seed=1, tone=undefined)
    # black when laid, greys as the binder wears off the stone
    k = clamp01(years / 25)
    base = rgb(tone) if tone else [mix(44, 104, k), mix(43, 101, k), mix(43, 95, k)]
    def at(u=undefined, v=undefined, *_):
        n = (fbm(u * 3, v * 3, seed) - 0.5) * 16
        g = noise(u * 85, v * 85, seed + 1)
        s = 14 * step(0.62, 0.92, g) * (0.7 + k) - 8 * step(0.35, 0.1, g) + n
        return [base[0] + s, base[1] + s, base[2] + s]
    at.cell = lambda u=undefined, v=undefined, *_: [u, v]
    return at

def concrete(opts=undefined, *_):
    years, seed, tone = fields(opts, years=10, seed=1, tone=undefined)
    return plain([mix(176, 134, clamp01(years / 40)), mix(172, 129, clamp01(years / 40)), mix(160, 116,
        clamp01(years / 40))] if nil(tone) else tone, seed, Obj(broad=15, streak=7))

def marble(opts=undefined, *_):
    seed, tone = fields(opts, seed=1, tone="#D3CFC4")
    p = plain(tone, seed, Obj(broad=7, fine=4))
    def at(u=undefined, v=undefined, *_):
        c = p(u, v)
        w = abs(math.sin(u * 9 + 5 * v + 3.4 * fbm(u * 5, v * 5, seed + 3)))
        d = -34 * (1 - w / 0.13) if w < 0.13 else 0
        return [c[0] + d, c[1] + d, c[2] + d * 0.85]
    at.cell = lambda u=undefined, v=undefined, *_: [u, v]
    return at

def tactile(opts=undefined, *_):
    seed, tone, bars = fields(opts, seed=1, tone="#C79A2E", bars=True)
    # yellow guiding tiles, 0.3 m
    T = rgb(tone)
    def at(u=undefined, v=undefined, *_):
        x = rem(rem(u, 0.3) + 0.3, 0.3)
        y = rem(rem(v, 0.3) + 0.3, 0.3)
        j = min(x, y, 0.3 - x, 0.3 - y)
        r = abs(rem(y / 0.075, 1) - 0.5) < 0.24 and x > 0.025 and x < 0.275 if bars else math.hypot(rem(x / 0.06,
            1) - 0.5, rem(y / 0.06, 1) - 0.5) < 0.3
        n = (hash2(math.floor(u / 0.3), math.floor(v / 0.3), seed) - 0.5) * 26 + (noise(u * 60, v * 60, seed) - 0.5) * 8
        k = -70 if j < 0.005 else 13 if r else -10
        return [T[0] + n + k, T[1] + n + k, T[2] + n * 0.6 + k * 0.6]
    at.cell = lambda u=undefined, v=undefined, *_: [(math.floor(u / 0.3) + 0.5) * 0.3,
        (math.floor(v / 0.3) + 0.5) * 0.3]
    return at

def thinBrick(o=undefined, *_):
    if o is undefined:
        o = Obj()
    return coursed(merge(Obj(unit=[0.27, 0.068], joint=0.032, tone="#7F4E40", jointTone="#968A78", vary=34, warm=12,
        wander=0.5, round=0.2), o))

def redBrick(o=undefined, *_):
    if o is undefined:
        o = Obj()
    return coursed(merge(Obj(unit=[0.235, 0.077], joint=0.013, tone="#884B3A", jointTone="#8E8475", vary=30, warm=10,
        wander=0.05, round=0.05), o))

def hollowBlock(opts=undefined, *_):
    seed, tone, onSide = fields(opts, seed=1, tone="#A5644A", onSide=0)
    # clay block, scored face, fat grey mortar; whole courses laid on their side show the holes
    b = coursed(Obj(unit=[0.255, 0.2], joint=0.024, tone=tone, jointTone="#8F897D", vary=28, wander=0.08, round=0.03,
        seed=seed))
    def at(u=undefined, v=undefined, *_):
        c = b(u, v)
        cx, cy = take(b.cell(u, v), 2)
        x = u - cx
        y = v - cy
        side = hash2(3, iround(cy * 40), seed + 6) < onSide
        if abs(x) > 0.105 or abs(y) > 0.08:
            return c
        d = (-78 if abs(rem((x + 0.105) / 0.052, 1) - 0.5) < 0.32 and abs(rem((y + 0.08) / 0.053,
            1) - 0.5) < 0.32 else 5) if side else -19 if abs(rem((y + 0.08) / 0.027, 1) - 0.5) < 0.14 else 0
        return [c[0] + d, c[1] + d * 0.8, c[2] + d * 0.7]
    at.cell = get(b, "cell")
    at.key = get(b, "key")
    return at

def briquette(o=undefined, *_):
    if o is undefined:
        o = Obj()
    return coursed(merge(Obj(unit=[0.4, 0.2], joint=0.014, tone="#98958B", jointTone="#77736A", vary=17, warm=4,
        wander=0.03, round=0.02), o))

def banded(opts=undefined, *_):
    opts = default(opts, Obj())
    seed = opts.seed
    if seed is undefined:
        seed = 1
    # stone courses between three of thin brick
    brick = surfaces.thinBrick(Obj(seed=seed))
    stone = coursed(Obj(unit=[0.31, 0.17], joint=0.028, tone="#A89C84", jointTone="#968B78", vary=26, wander=0.5,
        round=0.25, seed=seed + 5))
    def at(u=undefined, v=undefined, *_):
        k = rem(rem(v, 0.374) + 0.374, 0.374)
        return brick(u, math.floor(v / 0.374) * 0.204 + k) if k < 0.204 else stone(u,
            math.floor(v / 0.374) * 0.17 + k - 0.204)
    at.cell = lambda u=undefined, v=undefined, *_: [u, v]
    return at

def render(opts=undefined, *_):
    tone, seed, trowel = fields(opts, tone="#C9858A", seed=1, trowel=6)
    # float strokes that change direction from one reach to the next
    p = plain(tone, seed, Obj(broad=13, fine=5, scale=1.7))
    def at(u=undefined, v=undefined, *_):
        c = p(u, v)
        w = 2.4 * noise(u * 0.8, v * 0.8, seed + 8)
        a = (noise((u * math.cos(w) + v * math.sin(w)) * 2.6, (v * math.cos(w) - u * math.sin(w)) * 26,
            seed + 9) - 0.5) * trowel * (0.3 + 0.8 * step(0.45, 0.75, noise(u * 1.8, v * 1.8, seed + 10)))
        return [c[0] + a, c[1] + a, c[2] + a]
    at.cell = lambda u=undefined, v=undefined, *_: [u, v]
    return at

def cement(opts=undefined, *_):
    years, seed = fields(opts, years=12, seed=1)
    return surfaces.render(Obj(tone=[mix(168, 132, clamp01(years / 40)), mix(163, 126, clamp01(years / 40)), mix(150,
        113, clamp01(years / 40))], seed=seed, trowel=9))

def timber(opts=undefined, *_):
    tone, seed = fields(opts, tone="#6B4C37", seed=1)
    T = rgb(tone)
    def at(u=undefined, v=undefined, *_):
        n = (noise(u * 2.4, v * 55, seed) - 0.5) * 28
        j = -30 if rem(rem(v, 0.16) + 0.16, 0.16) < 0.008 else 0
        return [T[0] + n + j, T[1] + n * 0.85 + j, T[2] + n * 0.7 + j]
    at.cell = lambda u=undefined, v=undefined, *_: [u, v]
    return at

def mosaic(o=undefined, *_):
    if o is undefined:
        o = Obj()
    # small limestone cubes with a dark pattern: 'waves' or 'bands'
    pattern = o.pattern
    if pattern is undefined:
        pattern = "waves"
    dark = o.dark
    if dark is undefined:
        dark = "#3A3835"
    period = o.period
    if period is undefined:
        period = 1.1
    rest = omit(o, "pattern", "dark", "period")
    light = coursed(merge(Obj(unit=[0.058, 0.058], joint=0.007, tone="#CFCABB", jointTone="#8B8677", vary=18, warm=5,
        wander=0.5, settle=0.012, round=0.3), rest))
    D = rgb(dark)
    def on(u, v=undefined, *_):
        q = div(v, period) + (0.28 * math.sin(div(u, period) * math.pi) if pattern == "waves" else 0)
        return rem(rem(q, 1) + 1, 1) < 0.42
    def at(u=undefined, v=undefined, *_):
        c = light(u, v)
        a, b = take(light.cell(u, v), 2)
        return [D[0] + (c[0] - 205) * 0.8, D[1] + (c[1] - 200) * 0.8, D[2] + (c[2] - 185) * 0.8] if on(a,
            b) and c[0] > 150 else c
    at.cell = get(light, "cell")
    at.key = get(light, "key")
    return at

def flagstone(o=undefined, *_):
    if o is undefined:
        o = Obj()
    return coursed(merge(Obj(unit=[0.74, 0.5], joint=0.012, tone="#A29A86", jointTone="#5E594D", vary=22, warm=12,
        wander=0.6, round=0.02), o))

def clinker(o=undefined, *_):
    if o is undefined:
        o = Obj()
    return coursed(merge(Obj(unit=[0.22, 0.056], joint=0.006, tone="#7C4A3C", jointTone="#4D443C", vary=32, warm=14,
        wander=0.05, round=0.04), o))
surfaces = Obj(
# ground
basalt=basalt, granite=granite, cubes=cubes, interlock=interlock, paver=paver, brickOnEdge=brickOnEdge, slabs=slabs, asphalt=asphalt, concrete=concrete, marble=marble, tactile=tactile, 
# walls
thinBrick=thinBrick, redBrick=redBrick, hollowBlock=hollowBlock, briquette=briquette, banded=banded, render=render, cement=cement, timber=timber, 
# regional paving
mosaic=mosaic, flagstone=flagstone, clinker=clinker)
SURFACE_KEYS = freeze_data(keys(surfaces))

def registerSurface(key, make):
    """Adds a surface: a function of its options returning `at(u, v)` with `at.cell(u, v)`."""
    if has_own(surfaces, key):
        raise RangeError(f"registerSurface: \"{text(key)}\" exists already")
    at = make(Obj(seed=1))
    if not callable(at) or not callable(get(at, "cell")):
        raise RangeError(f"registerSurface: \"{text(key)}\" must return at(u, v) with at.cell(u, v)")
    surfaces[key] = make
    return key

def surfaceMaterial(key, options):
    if not has_own(surfaces, key):
        raise RangeError(f"surfaceMaterial: unknown surface \"{text(key)}\" (expected {join(keys(surfaces), ", ")})")
    return surfaces[key](options)

