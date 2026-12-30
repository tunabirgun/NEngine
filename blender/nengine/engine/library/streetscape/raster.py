# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/raster.js. Do not edit.
"""NEngine Painted Sheets

RGBA sheets painted in metres (origin top left, v downwards) by an exact non-zero winding fill and
pure functions of position. No canvas element and no system font is involved, so Node and WebGL
read identical texels.
"""
import math
from ...js import (Base, Float32Array, Map, Obj, Uint8ClampedArray, at, default, div, fields, fill, fold, i32, irange,
    iround, is_finite, length as js_length, pairs, parse_int, power, push, put, rem, reverse, set_missing, slice_of,
    sort, take, to_string, truthy, u32, undefined)
from ...core.math import hash2

def clamp01(x):
    return 0 if x < 0 else 1 if x > 1 else x

def mix(a, b=undefined, t=undefined, *_):
    return a + (b - a) * t

def step(a, b=undefined, x=undefined):
    t = clamp01(div(x - a, b - a))
    return t * t * (3 - 2 * t)

def rgb(c, *_):
    if isinstance(c, list):
        return c
    n = parse_int(slice_of(c, 1), 16)
    return [i32(n) >> 16, u32(i32(n) >> 8) & 255, u32(n) & 255]

def blend(a, b, t):
    p = rgb(a)
    q = rgb(b)
    return [mix(p[0], q[0], t), mix(p[1], q[1], t), mix(p[2], q[2], t)]

def shade(c=undefined, d=undefined, *_):
    p = rgb(c)
    return [p[0] + d, p[1] + d, p[2] + d]

def hex(c=undefined):
    return f"#{"".join([to_string(iround(max(0, min(255, v))), 16).rjust(2, "0") for v in rgb(c)])}"

def noise(x, y, seed=undefined, *_):
    """Value noise in 0..1 on an integer lattice."""
    i = math.floor(x)
    j = math.floor(y)
    a = x - i
    b = y - j
    s = a * a * (3 - 2 * a)
    t = b * b * (3 - 2 * b)
    return mix(mix(hash2(i, j, seed), hash2(i + 1, j, seed), s), mix(hash2(i, j + 1, seed), hash2(i + 1, j + 1, seed),
        s), t)

def fbm(x, y, seed):
    return 0.53 * noise(x, y, seed) + 0.27 * noise(2.1 * x, 2.1 * y, seed + 7) + 0.2 * noise(4.3 * x, 4.3 * y,
        seed + 13)

def cells(x, y=undefined, seed=undefined):
    """Distance to the nearest wall between random cells of about unit size: a net of cracks."""
    i = math.floor(x)
    j = math.floor(y)
    a = 9
    b = 9
    for m in range(-1, 1 + 1):
        for n in range(-1, 1 + 1):
            d = math.hypot(i + m + hash2(i + m, j + n, seed) - x, j + n + hash2(i + m, j + n, seed + 1) - y)
            if d < a:
                b = a
                a = d
            elif d < b:
                b = d
    return b - a

def stream(seed):
    """Small seeded stream for layout choices."""
    n = 0
    def next_(*_):
        nonlocal n
        return hash2((n := n + 1) - 1, seed, 9176)
    next_.range = lambda a=undefined, b=undefined, *_: a + (b - a) * next_()
    next_.pick = lambda list_=undefined, *_: list_[rem(math.floor(next_() * js_length(list_)), js_length(list_))]
    return next_

def rectPath(x=undefined, y=undefined, w=undefined, h=undefined):
    return [[[x, y], [x + w, y], [x + w, y + h], [x, y + h]]]

def roundRect(x, y, w, h, r, n=5):
    out = []
    for cx, cy, a in [[x + w - r, y + r, -90], [x + w - r, y + h - r, 0], [x + r, y + h - r, 90], [x + r, y + r, 180]]:
        for i in irange(0, n, last=True):
            t = (a + div(90 * i, n)) * math.pi / 180
            out.append([cx + r * math.cos(t), cy + r * math.sin(t)])
    return [out]

def ellipse(cx, cy, rx, ry=undefined, n=36, from_=0, to=undefined):
    if ry is undefined:
        ry = rx
    if to is undefined:
        to = math.pi * 2
    out = []
    for i in irange(n):
        t = from_ + div((to - from_) * i, n if to - from_ >= 6.283 else n - 1)
        out.append([cx + rx * math.cos(t), cy + ry * math.sin(t)])
    return [out]

def strokePath(points, width, closed=False):
    """Outline of a polyline with round joins, drawn as overlapping quads and discs."""
    r = width / 2
    out = []
    n = len(points)
    i = 0
    while i < (n if closed else n - 1):
        ax, ay = take(points[i], 2)
        bx, by = take(points[rem(i + 1, n)], 2)
        l = got if truthy(got := math.hypot(bx - ax, by - ay)) else 1e-9
        nx = -(by - ay) / l * r
        ny = (bx - ax) / l * r
        out.append([[ax + nx, ay + ny], [ax - nx, ay - ny], [bx - nx, by - ny], [bx + nx, by + ny]])
        i += 1
    for x, y, *_ in points:
        out.append(ellipse(x, y, r, r, 10)[0])
    return [reverse(c) if area(c) < 0 else c for c in out]

def area(c, *_):
    def fn(s, item, i):
        x, y = take(item, 2)
        u, v = take(c[rem(i + 1, len(c))], 2)
        return s + x * v - u * y
    return fold(c, fn, 0) / 2

def move(contours, x, y=undefined, s=undefined, turn=undefined):
    if s is undefined:
        s = 1
    if turn is undefined:
        turn = 0
    c = math.cos(turn) * s
    d = math.sin(turn) * s
    return [[[x + u * c - v * d, y + u * d + v * c] for u, v, *_ in k] for k in contours]

def linear(c):
    v = c / 255

    return v / 12.92 if v <= 0.04045 else power((v + 0.055) / 1.055, 2.4)

def luminance(r=undefined, g=undefined, b=undefined):
    """Relative luminance (WCAG 2.1) of 8-bit sRGB."""
    return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b)

def contrastRatio(a, b):
    p = luminance(*rgb(a))
    q = luminance(*rgb(b))
    return div(max(p, q) + 0.05, min(p, q) + 0.05)

class Sheet(Base):
    def __init__(self, w, h, ppm):
        self.w = w
        self.h = h
        self.ppm = ppm
        self.W = max(4, iround(w * ppm))
        self.H = max(4, iround(h * ppm))
        self.data = Uint8ClampedArray(self.W * self.H * 4)

    def each(self, fn, *_):
        """fn(u, v) returns [r, g, b, a?]. Replaces the pixel."""
        src = self
        W, H, data = src.W, src.H, src.data
        su = div(self.w, W)
        sv = div(self.h, H)
        y = 0
        i = 0
        while y < H:
            x = 0
            while x < W:
                c = fn((x + 0.5) * su, (y + 0.5) * sv)
                if not truthy(c):
                    x += 1
                    i += 4
                    continue
                data[i] = c[0]
                data[i + 1] = c[1]
                data[i + 2] = c[2]
                data[i + 3] = 255 if at(c, 3) is undefined else c[3] * 255
                x += 1
                i += 4
            y += 1
        return self

    def adjust(self, fn, *_):
        """fn(u, v, colour) returns [r, g, b, a?] or nothing to leave the pixel; alpha (0..1) defaults to the old one."""
        src = self
        W, H, data = src.W, src.H, src.data
        su = div(self.w, W)
        sv = div(self.h, H)
        y = 0
        i = 0
        while y < H:
            x = 0
            while x < W:
                c = fn((x + 0.5) * su, (y + 0.5) * sv, [data[i], data[i + 1], data[i + 2], data[i + 3] / 255])
                if not truthy(c):
                    x += 1
                    i += 4
                    continue
                data[i] = c[0]
                data[i + 1] = c[1]
                data[i + 2] = c[2]
                if at(c, 3) is not undefined:
                    data[i + 3] = c[3] * 255
                x += 1
                i += 4
            y += 1
        return self

    def fill(self, contours=undefined, colour=undefined, opts=undefined, *_):
        """Fills contours (non-zero winding, 4 sub-lines per pixel, exact horizontal coverage).
        keep(u, v) in 0..1 thins the paint; mode 'cut' removes alpha instead of adding paint.
        """
        alpha, keep, mode = fields(opts, alpha=1, keep=None, mode="over")
        src = self
        W, H, data = src.W, src.H, src.data
        S = 4
        kx = div(W, self.w)
        ky = div(H, self.h) * S
        lines = Map()
        for c in contours:
            for i in range(len(c)):
                p = c[i]
                q = c[rem(i + 1, len(c))]
                x0 = p[0] * kx
                y0 = p[1] * ky
                x1 = q[0] * kx
                y1 = q[1] * ky
                dir = 1
                if y0 == y1:
                    continue
                if y0 > y1:
                    x0, y0, x1, y1 = x1, y1, x0, y0
                    dir = -1
                a = max(0, math.ceil(y0 - 0.5))
                b = min(H * S - 1, math.ceil(y1 - 0.5) - 1)
                g = div(x1 - x0, y1 - y0)
                for y in irange(a, b, last=True):
                    l = lines.get(y)
                    if not truthy(l):
                        lines.set(y, (l := []))
                    push(l, [x0 + (y + 0.5 - y0) * g, dir])
        col = rgb(colour) if colour else None
        cov = Float32Array(W)
        def flush(y=undefined):
            for x in irange(W):
                a = min(1, cov[x]) * alpha
                if a <= 0.002:
                    cov[x] = 0
                    continue
                cov[x] = 0
                if keep:
                    a *= keep(div(x + 0.5, W) * self.w, div(y + 0.5, H) * self.h)
                if a <= 0.002:
                    continue
                i = (y * W + x) * 4
                A = data[i + 3] / 255
                if mode == "cut":
                    data[i + 3] = A * (1 - a) * 255
                    continue
                o = a + A * (1 - a)
                for k in range(3):
                    data[i + k] = div(col[k] * a + data[i + k] * A * (1 - a), o)
                data[i + 3] = o * 255
        row = -1
        for y in sort([*lines.keys()], lambda p, q: p - q):
            r = i32(y / S)
            if r != row:
                if row >= 0:
                    flush(row)
                row = r
            l = sort(lines.get(y), lambda p, q: p[0] - q[0])
            wind = 0
            for i in range(len(l) - 1):
                wind += l[i][1]
                if not wind:
                    continue
                a = max(0, l[i][0])
                b = min(W, l[i + 1][0])
                if b <= a:
                    continue
                xa = i32(a)
                xb = min(W - 1, i32(b))
                if xa == xb:
                    cov[xa] += (b - a) / S
                else:
                    cov[xa] += (xa + 1 - a) / S
                    for x in irange(xa + 1, xb):
                        cov[x] += 1 / S
                    cov[xb] += (b - xb) / S
        if row >= 0:
            flush(row)
        return self

    def text(self, contours, colour=undefined, opts=undefined):
        """Fills lettering and remembers where it stands, so that its contrast can be measured once the sheet is finished."""
        set_missing(self, "marks", lambda: []).append(contours)
        return fill(self, contours, colour, opts)

    def stands(self, contours, *_):
        """Says where lettering stands that is laid, cut out or thinned and so not measured on the sheet."""
        set_missing(self, "places", lambda: []).append(contours)
        return self

    def lettered(self):
        """Box round all lettering of the sheet, `[u0, v0, u1, v1]` in metres; null without any."""
        b = [math.inf, math.inf, -math.inf, -math.inf]
        for k in [*default(self.marks, []), *default(self.places, [])]:
            for c in k:
                for u, v, *_ in c:
                    put(b, 0, min(b[0], u))
                    put(b, 1, min(b[1], v))
                    put(b, 2, max(b[2], u))
                    put(b, 3, max(b[3], v))
        return b if b[2] > b[0] else None

    def margin(self):
        """Least distance from the remembered lettering to the edge of the sheet or to another line of it, metres; negative where it is cut off."""
        m = math.inf
        lines = default(self.marks, [])
        def near(contours, u=undefined, v=undefined):
            d = math.inf
            for c in contours:
                i = 0
                j = len(c) - 1
                while i < len(c):
                    a, b = take(c[j], 2)
                    x = c[i][0] - a
                    y = c[i][1] - b
                    t = clamp01(((u - a) * x + (v - b) * y) / (got if truthy(got := x * x + y * y) else 1))
                    d = min(d, math.hypot(u - a - t * x, v - b - t * y))
                    j = (i := i + 1) - 1
            return d
        def fn(k):
            b = [math.inf, math.inf, -math.inf, -math.inf]
            for c in k:
                for u, v, *_ in c:
                    put(b, 0, min(b[0], u))
                    put(b, 1, min(b[1], v))
                    put(b, 2, max(b[2], u))
                    put(b, 3, max(b[3], v))
            return b
        box = [fn(v) for v in lines]
        def apart(item, u=undefined, v=undefined):
            a, b, c, d = take(item, 4)
            return math.hypot(max(a - u, 0, u - c), max(b - v, 0, v - d))
        for i, contours in pairs(lines):
            for c in contours:
                for u, v, *_ in c:
                    m = min(m, u, v, self.w - u, self.h - v)
                    for j in range(len(lines)):
                        if j != i and apart(box[j], u, v) < m:
                            m = min(m, near(lines[j], u, v))
        return m if is_finite(m) else None

    def contrast(self):
        """WCAG contrast of the remembered lettering against the ground around it, on the pixels as they are now; `null` without lettering."""
        if not truthy(self.marks):
            return None
        worst = math.inf
        for contours in self.marks:
            m = Sheet(self.w, self.h, self.ppm)
            fill(m, contours, "#FFFFFF")
            x0 = math.inf
            x1 = -math.inf
            y0 = math.inf
            y1 = -math.inf
            for c_2 in contours:
                for u, v, *_ in c_2:
                    x0 = min(x0, u)
                    x1 = max(x1, u)
                    y0 = min(y0, v)
                    y1 = max(y1, v)
            if not x1 > x0:
                continue
            kx = div(self.W, self.w)
            ky = div(self.H, self.h)
            a = max(0, math.floor(x0 * kx))
            b = min(self.W - 1, math.ceil(x1 * kx))
            c = max(0, math.floor(y0 * ky))
            d = min(self.H - 1, math.ceil(y1 * ky))
            sum = [0, 0]
            n = [0, 0]
            for y in irange(c, d, last=True):
                for x in irange(a, b, last=True):
                    i = (y * self.W + x) * 4
                    cover = m.data[i + 3]
                    if cover > 40 and cover < 215:
                        continue
                    k = 1 if cover >= 215 else 0
                    f = self.data[i + 3] / 255
                    if k == 0 and f < 0.5:
                        continue
                    sum[k] += luminance(self.data[i], self.data[i + 1], self.data[i + 2]) * (f if k else 1)
                    n[k] += 1
            if not at(n, 1) or not at(n, 0):
                continue
            p = div(sum[0], n[0])
            q = div(sum[1], n[1])
            worst = min(worst, div(max(p, q) + 0.05, min(p, q) + 0.05))
        return worst if is_finite(worst) else None

    def line(self, points, width=undefined, colour=undefined, opts=undefined, *_):
        return fill(self, strokePath(points, width), colour, opts)

    def bleach(self, amount, seed=undefined, to=undefined):
        """Ageing. Every one is a pure function of position and seed.
        Sun bleaching: colour drifts to a chalky tone, more towards the top.
        """
        if seed is undefined:
            seed = 1
        if to is undefined:
            to = "#D8CFBD"
        t = rgb(to)
        def fn(u=undefined, v=undefined, c=undefined, *_):
            a = amount * (0.72 + 0.4 * (1 - div(v, self.h))) * (0.75 + 0.5 * noise(u * 2.2, v * 2.2, seed))
            return [mix(c[0], t[0], a), mix(c[1], t[1], a), mix(c[2], t[2], a)]
        return self.adjust(fn)

    def dirt(self, amount, seed=undefined, colour=undefined):
        """Soot and rain dirt: gathers at the foot and runs in thin vertical lines from the top."""
        if seed is undefined:
            seed = 1
        if colour is undefined:
            colour = "#3A322A"
        d = rgb(colour)
        def fn(u=undefined, v=undefined, c=undefined, *_):
            run = step(0.62, 0.95, noise(u * 13, v * 0.7, seed)) * (1 - 0.6 * div(v, self.h))
            foot = step(0.55, 1, div(v, self.h)) * (0.4 + 0.6 * noise(u * 5, v * 5, seed + 3))
            a = clamp01(amount * (0.55 * run + 0.6 * foot + 0.25 * fbm(u * 6, v * 6, seed + 5)))
            return [mix(c[0], d[0], a), mix(c[1], d[1], a), mix(c[2], d[2], a)]
        return self.adjust(fn)

    def flake(self, amount, under, seed=undefined, size=undefined):
        """Paint flaking to an undercoat, mostly from the edges."""
        if seed is undefined:
            seed = 1
        if size is undefined:
            size = 0.05
        p = rgb(under)
        def fn(u=undefined, v=undefined, c=undefined, *_):
            e = min(u, self.w - u, v, self.h - v)
            n = fbm(div(u, size), div(v, size), seed) + 0.34 * math.exp(-e / 0.035)
            a = step(1 - amount, 1 - amount + 0.05, n)
            rim = step(1 - amount - 0.05, 1 - amount, n) * (1 - a) * 0.22
            return [mix(c[0], p[0], a) * (1 - rim), mix(c[1], p[1], a) * (1 - rim), mix(c[2], p[2],
                a) * (1 - rim)] if a + rim > 0.01 else None
        return self.adjust(fn)

    def rust(self, points, length=undefined, seed=undefined, strength=undefined):
        """Rust weeping below fixings at the given points."""
        if length is undefined:
            length = 0.12
        if seed is undefined:
            seed = 1
        if strength is undefined:
            strength = 0.8
        c = rgb("#7A3E1E")
        def fn(u=undefined, v=undefined, k=undefined, *_):
            a = 0
            for i, (x, y, *_) in pairs(points):
                dv = v - y
                w = 0.006 + 0.012 * noise(v * 30, i, seed)
                if dv > -0.012 and dv < length:
                    a = max(a, math.exp(-div(u - x, w) ** 2) * (1 - div(max(0, dv), length)))
            a *= strength
            return [mix(k[0], c[0], a), mix(k[1], c[1], a), mix(k[2], c[2], a)] if a > 0.01 else None
        return self.adjust(fn)

    def crack(self, points, width=undefined, colour=undefined, seed=undefined):
        if width is undefined:
            width = 0.004
        if colour is undefined:
            colour = "#1E1A17"
        if seed is undefined:
            seed = 1
        r = stream(seed)
        out = [points[0]]
        for i in range(1, len(points)):
            ax, ay = take(at(points, i - 1), 2)
            bx, by = take(points[i], 2)
            n = 5
            for k in range(1, n + 1):
                out.append([mix(ax, bx, div(k, n)) + (r.range(-0.016, 0.016) if k < n else 0), mix(ay, by, div(k,
                    n)) + (r.range(-0.016, 0.016) if k < n else 0)])
        return self.line(out, width, colour, Obj(alpha=0.85))
