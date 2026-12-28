# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/weathering.js. Do not edit.
"""NEngine Weathering of Painted Sheets

  weatherSheet(sheet, [['sun', 0.5], ['runs', 0.4], ['chips', 0.4], ['threads', 0.6]], { nails, seed })

One function and a list of effects, laid over a finished sheet in the order given. Every effect is a pure
function of position and seed. Amounts run from 0 to 1.

  sun        colours bleach to a chalky tone, reds most and blues least, more on the side that faces the sun
  runs       water stands under the top edge and runs down in thin dirty lines; dirt gathers at the foot
  scratches  a few fine lines down to the primer
  chips      paint or enamel gone to the metal at the nails, the corners and the edges, with a rusty rim
  breaks     larger pieces broken out of the edge
  threads    thin threads of rust that run down from the nails
  specks     small flecks of paint, gold or film gone everywhere, more towards the foot
  lifting    cut film shrunk and lifted from the ends of the sheet
"""
import math
from ...js import (Obj, RangeError, div, fields, fill, freeze_data, has_own, iround, join, keys, power, take, text,
    undefined)
from .raster import (rgb, mix, step, noise, fbm, stream)

min_ = min
max_ = max
exp = math.exp
hypot = math.hypot
abs_ = abs
cos = math.cos
sin = math.sin
round = iround
PI = math.pi

def toward(c, t=undefined, a=undefined):
    return [mix(c[0], t[0], a), mix(c[1], t[1], a), mix(c[2], t[2], a)]

def sun(s=undefined, a=undefined, o=undefined, k=undefined, *_):
    def fn(u=undefined, v=undefined, c=undefined, *_):
        red = max_(0, c[0] - max_(c[1], c[2])) / 255
        q = 1 - div(u, s.w) if o.side == "left" else div(u, s.w)
        return toward(c, [226, 214, 192], a * (0.13 + 0.3 * red) * (0.55 + 0.6 * q) * (0.75 + 0.5 * fbm(u * 3, v * 4,
            k)))
    s.adjust(fn)

def runs(s=undefined, a=undefined, o=undefined, k=undefined, *_):
    def fn(u=undefined, v=undefined, c=undefined, *_):
        line = step(0.66, 0.9, noise(u * 15, v * 0.6, k + 3)) * exp(div(-v, s.h * 0.6))
        foot = step(0.8, 1, div(v, s.h)) * noise(u * 7, v * 9, k + 4)
        q = a * (0.2 + 0.4 * a) * (0.6 * line + 0.4 * foot)
        return toward(c, o.dirt, q) if q > 0.01 else None
    s.adjust(fn)

def scratches(s=undefined, a=undefined, o=undefined, k=undefined, *_):
    r = stream(k + 17)
    i = 0
    while i < round(5 * a):
        x = r.range(0.1, 0.9) * s.w
        y = r.range(0.15, 0.85) * s.h
        l = r.range(0.04, 0.13)
        t = r.range(-0.5, 0.5)
        s.line([[x, y], [x + l * cos(t), y + l * sin(t)]], 0.0016, o.primer, Obj(alpha=0.5))
        i += 1

def chips(s=undefined, a=undefined, o=undefined, k=undefined, *_):
    def fn(u=undefined, v=undefined, c=undefined, *_):
        e = min_(u, s.w - u, v, s.h - v)
        corner = hypot(min_(u, s.w - u), min_(v, s.h - v))
        near = 0.4 * exp(div(-e, 0.002 + 0.004 * a)) + 0.44 * exp(div(-corner, 0.012 + 0.03 * a)) + 0.24 * exp(div(-e,
            0.006 + 0.022 * a * a)) * step(0.56, 0.8, noise(u * 9, v * 9, k + 8))
        for x, y, *_ in o.nails:
            near = max_(near, 0.62 * exp(div(-hypot(u - x, v - y), 0.008 + 0.018 * a * a)))
        n = 0.62 * fbm(u * 46, v * 46, k + 7) + near * (0.55 + 0.75 * a) * min_(1, a * 4)
        gone = step(0.74, 0.77, n)
        edge = step(0.69, 0.74, n) * (1 - gone) * 0.8
        if gone + edge < 0.01:
            return None
        p = toward(c, o.rim, edge)
        g = 22 * (noise(u * 90, v * 90, k) - 0.5)
        return toward(p, [o.metal[0] + g, o.metal[1] + g, o.metal[2] + g], gone)
    s.adjust(fn)

def breaks(s=undefined, a=undefined, o=undefined, k=undefined, *_):
    r = stream(k + 29)
    i = 0
    while i < round(14 * a):
        across = r() < 0.78
        at = r()
        low = r() < 0.62
        x = at * s.w if across else 0 if low else s.w
        y = (s.h if low else 0) if across else at * s.h
        p = r.range(0.006, 0.013 + 0.012 * a)
        q = p * r.range(0.35, 0.7)
        def fn(_, j):
            t = j / 13 * 2 * PI
            m = r.range(0.65, 1.25)
            return [x + (p if across else q) * m * cos(t), y + (q if across else p) * m * sin(t)]
        ring = [fn(undefined, i) for i in range(13)]
        if o.keepOff and x > o.keepOff[0] and x < o.keepOff[0] + o.keepOff[2] and y > o.keepOff[1] and y < o.keepOff[1] + o.keepOff[3]:
            i += 1
            continue
        for f, tone in [[1.22, o.primer], [1, o.rim], [0.66, o.metal]]:
            fill(s, [[[x + (m - x) * f, y + (n - y) * f] for m, n, *_ in ring]], tone)
        i += 1

def threads(s=undefined, a=undefined, o=undefined, k=undefined, *_):
    r = stream(k + 41)
    list_ = []
    for x, y, *_ in o.nails:
        i = 0
        while i < 2 + (r() > 0.5):
            list_.append([x + r.range(-0.006, 0.006), y + 0.004, min_(s.h - y, (0.3 if y > s.h * 0.6 else 1)
                * r.range(0.05, 0.15) * (0.4 + 1.3 * a)), r.range(0.0011, 0.0021) * (0.7 + 1.2 * a * a), r.range(0, 9)])
            i += 1
    def fn(u=undefined, v=undefined, c=undefined, *_):
        q = 0
        for x, y, l, w, n, *_ in list_:
            d = v - y
            if d < 0 or d > l or abs_(u - x) > 0.012:
                continue
            q = max_(q, exp(-div(u - x - 0.0035 * (noise(v * 38, n, k) - 0.5), w) ** 2) * (1 - power(div(d, l), 1.6)))
        q *= min_(1, 3 * a) * (0.45 + 0.45 * a)
        return toward(c, [122, 62, 30], q) if q > 0.01 else None
    s.adjust(fn)

def specks(s=undefined, a=undefined, o=undefined, k=undefined, *_):
    def fn(u=undefined, v=undefined, c=undefined, *_):
        q = step(0.79, 0.82, fbm(u * 42, v * 42, k + 9) + 0.12 * a * exp(-(s.h - v) / 0.03) - 0.06 * (1 - a))
        return toward(c, o.under, q) if q > 0.01 else None
    s.adjust(fn)

def lifting(s=undefined, a=undefined, o=undefined, k=undefined, *_):
    def fn(u=undefined, v=undefined, c=undefined, *_):
        q = step(0.86, 0.88, fbm(u * 24, v * 24, k + 3) + (0.1 + 0.25 * a) * exp(-min_(u,
            s.w - u) / 0.012) - 0.05 * (1 - a))
        return toward(c, o.under, q) if q > 0.01 else None
    s.adjust(fn)
EFFECTS = Obj(sun=sun, runs=runs, scratches=scratches, chips=chips, breaks=breaks, threads=threads, specks=specks,
    lifting=lifting)
WEATHER_EFFECTS = freeze_data(keys(EFFECTS))

def registerWeather(key, draw):
    """Adds an effect: draw(sheet, amount, options, seed)."""
    if has_own(EFFECTS, key):
        raise RangeError(f"registerWeather: \"{text(key)}\" exists already")
    if not callable(draw):
        raise RangeError(f"registerWeather: \"{text(key)}\" needs a function (sheet, amount, options, seed)")
    EFFECTS[key] = draw
    return key

def weatherSheet(sheet, effects, opts=undefined):
    """effects: [[key, amount], ...].

      nails    [[u, v]] fixings on the sheet, where chips start and rust runs from
      side     'left' or 'right': the side that faces the sun
      metal, rim, primer, under, dirt  colours of the bare metal, its rusty rim, the primer, the ground under gold or film, and dirt
      keepOff  [u, v, w, h] field that `breaks` leaves alone
    """
    seed, nails, side, metal, rim, primer, under, dirt, keepOff = fields(opts, seed=1, nails=[], side="right",
        metal="#5B3A28", rim="#8A4A25", primer="#CFC7B4", under="#26262A", dirt="#4A3E30", keepOff=None)
    o = Obj(nails=nails, side=side, metal=rgb(metal), rim=rgb(rim), primer=rgb(primer), under=rgb(under),
        dirt=rgb(dirt), keepOff=keepOff)
    for item in effects:
        key, amount = take(item, 2)
        if not has_own(EFFECTS, key):
            raise RangeError(f"weatherSheet: unknown effect \"{text(key)}\" (expected {join(keys(EFFECTS), ", ")})")
        if not (amount >= 0 and amount <= 1):
            raise RangeError(f"weatherSheet: {text(key)} must lie within 0 and 1 (got {text(amount)})")
        if amount:
            EFFECTS[key](sheet, amount, o, seed + 61)
    return sheet

def weatherOf(opts):
    """List of effects for a painted or enamelled sheet from the result of `evalAgeing`."""
    bleach, flake, dirt, rust = fields(opts, bleach=0, flake=0, dirt=0, rust=0)
    return [["sun", bleach], ["runs", dirt], ["scratches", flake], ["chips", flake * 0.8], ["breaks", flake * 0.7],
        ["threads", rust]]
