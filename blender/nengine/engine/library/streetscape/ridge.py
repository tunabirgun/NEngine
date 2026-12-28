# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/ridge.js. Do not edit.
"""NEngine Ridged Letters

Letters with a ridge along the middle of every limb, as cut into stone, carved in wood or laid in gold
behind glass. The face of a ridged limb falls from the ridge to the nearest outline, so each point takes
its light from the direction of that outline: straight limbs get two flat facets with mitred corners,
bows turn smoothly. Works for every outline face and so for every letter a face has.
"""
import math
from ...js import Obj, at, div, fields, flat, fold, freeze_data, i32, irange, put, set_item, take, truthy, undefined
from .raster import rgb, mix, clamp01, area

# Shaded, plain and lit gold, from dark to bright.
GOLD = freeze_data(["#8F6424", "#BD8A36", "#DDAE50", "#F0CB74", "#FBE8AE"])
SUBS = freeze_data([[0.25, 0.25], [0.75, 0.25], [0.25, 0.75], [0.75, 0.75]])

def crossings(contours, y):
    """Where outlines cross height `y` as [x, winding] pairs; inside at (x, y) is a non-zero sum beyond x."""
    out = []
    for c in contours:
        i = 0
        j = len(c) - 1
        while i < len(c):
            ax, ay = take(c[j], 2)
            bx, by = take(c[i], 2)
            if (ay <= y) != (by <= y):
                out.extend([ax + div((bx - ax) * (y - ay), by - ay), 1 if by > ay else -1])
            j = (i := i + 1) - 1
    return out

def within(row, x, *_):
    w = 0
    for i in range(0, len(row), 2):
        if row[i] > x:
            w += row[i + 1]
    return w != 0

def ridgeEdges(contours):
    """Edges of a glyph as [ax, ay, dx, dy, length squared, nx, ny]; n points out of the letter. Edges that lie inside the letter are left out."""
    out = []
    reach = math.sqrt(fold(contours, lambda s, c: s + abs(area(c)), 0)) * 0.004
    for c in contours:
        i = 0
        j = len(c) - 1
        while i < len(c):
            ax, ay = take(c[j], 2)
            bx, by = take(c[i], 2)
            dx = bx - ax
            dy = by - ay
            l = math.hypot(dx, dy)
            if l < 1e-7:
                j = (i := i + 1) - 1
                continue
            nx = div(dy, l)
            ny = div(-dx, l)
            mx = (ax + bx) / 2
            my = (ay + by) / 2
            p = within(crossings(contours, my + ny * reach), mx + nx * reach)
            q = within(crossings(contours, my - ny * reach), mx - nx * reach)
            if p == q:
                j = (i := i + 1) - 1
                continue
            out.append([ax, ay, dx, dy, l * l, -nx, -ny] if p else [ax, ay, dx, dy, l * l, nx, ny])
            j = (i := i + 1) - 1
    return out

def ridgeAt(edges, x, y, out=None):
    """Outward direction and distance of the outline nearest to (x, y)."""
    best = math.inf
    nx = 0
    ny = 0
    for i in range(len(edges)):
        e = edges[i]
        ax = x - e[0]
        ay = y - e[1]
        s = ax * e[5] + ay * e[6]
        if not s <= 0 or s * s > best * 1.000001:
            continue  # unit normal => dist^2 >= s^2; tiny slack prevents ULP misses
        t = clamp01(div(ax * e[2] + ay * e[3], e[4]))
        d = (ax - t * e[2]) ** 2 + (ay - t * e[3]) ** 2
        if d < best:
            best = d
            nx = e[5]
            ny = e[6]
    return (set_item(out, 0, nx), set_item(out, 1, ny), out)[-1] if truthy(out) else Obj(distance=math.sqrt(best),
        normal=[nx, ny])

def paintRidged(sheet, line, u, v, opts=undefined):
    """Paints a line from `setText` or `fitText` with its baseline at (u, v) (`tones`, `sun`, `keep`)."""
    tones, sun, keep = fields(opts, tones=GOLD, sun=[-0.55, -0.84], keep=None)
    ramp = [rgb(v) for v in tones]
    last = len(ramp) - 1
    l = math.hypot(*sun)
    sx = div(sun[0], l)
    sy = div(sun[1], l)
    sheet.text([[[x + u, y + v] for x, y, *_ in c] for c in line.contours], ramp[i32(len(ramp)) >> 1], Obj(keep=keep))
    ku = div(sheet.w, sheet.W)
    kv = div(sheet.h, sheet.H)
    nrm = [0, 0]
    sum = [0, 0, 0]
    for g in line.glyphs:
        C = [[[x + u, y + v] for x, y, *_ in c] for c in g.contours]
        E = ridgeEdges(C)
        P = flat(C)
        x0 = max(0, math.floor(div(min([p[0] for p in P], default=math.inf), ku)))
        x1 = min(sheet.W - 1, math.ceil(div(max([p[0] for p in P], default=-math.inf), ku)))
        y = max(0, math.floor(div(min([p[1] for p in P], default=math.inf), kv)))
        y1 = min(sheet.H - 1, math.ceil(div(max([p[1] for p in P], default=-math.inf), kv)))
        while y <= y1:
            r0 = crossings(C, (y + 0.25) * kv)
            r1 = crossings(C, (y + 0.75) * kv)
            if not len(r0) and not len(r1):
                y += 1
                continue
            for x in irange(x0, x1, last=True):
                n = 0
                put(sum, 0, set_item(sum, 1, set_item(sum, 2, 0)))
                for s in range(4):
                    px = (x + SUBS[s][0]) * ku
                    if not within(r0 if s < 2 else r1, px):
                        continue
                    ridgeAt(E, px, (y + SUBS[s][1]) * kv, nrm)
                    q = clamp01((nrm[0] * sx + nrm[1] * sy + 1) / 2) * last
                    idx = min(last - 1, math.floor(q))
                    t = q - idx
                    rA = ramp[idx]
                    rB = at(ramp, idx + 1)
                    sum[0] += mix(rA[0], rB[0], t)
                    sum[1] += mix(rA[1], rB[1], t)
                    sum[2] += mix(rA[2], rB[2], t)
                    n += 1
                if n:
                    i = (y * sheet.W + x) * 4
                    w = div(n, 4) * (keep((x + 0.5) * ku, (y + 0.5) * kv) if keep else 1)
                    for k in range(3):
                        sheet.data[i + k] = mix(sheet.data[i + k], div(sum[k], n), w)
            y += 1
    return line

