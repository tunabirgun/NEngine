# SPDX-License-Identifier: MIT
# Translated from src/library/arch/geometry.js. Do not edit.
"""NEngine Watertight Geometry for Architectural Parts

Every builder returns a triangle soup (`number[]`, nine values per triangle) that is closed and
outward once welded. `emit` turns soup into one tagged mesh with creased normals and UVs in
metres, so mouldings stay crisp while curved faces stay smooth. Pieces that do not touch can
share a mesh through `concat`; pieces that abut must be emitted apart to stay two-manifold.
"""
import math
from ...js import (Float32Array, Float64Array, List, Map, Obj, RangeError, Set, at as js_at, default, div, fields,
    filter_with, flat, fold, get, index_of, irange, iround, join, length, map_with, nil, pairs, push, put, rem, reverse,
    slice_of, sort, take, truthy, undefined, whole)
from ...core import three as T
from ...core.math import hash01
from .rules import archCurve

PI = math.pi
TAU = 2 * PI

def lerp(a=undefined, b=undefined, t=undefined):
    return a + (b - a) * t

def tri(out, a, b, c=undefined):
    out.extend([a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]])

def scatter(*keys):
    """Repeatable value in [0, 1) for any list of keys."""
    keys = list(keys)
    return hash01(join(keys, ":"))

def concat(*soups):
    soups = list(soups)
    out = List([])
    # Piece starts let `emit` run timber grain along each member.
    out.pieces = []
    for s in soups:
        for p in default(get(s, "pieces"), [0]):
            get(out, "pieces").append(len(out) + p)
        for i in range(len(s)):
            out.append(s[i])
    return out

def mapSoup(soup, fn):
    """Applies `fn([x, y, z])` to every vertex; mirrored maps are re-wound."""
    out = List([undefined] * len(soup))
    for i in range(0, len(soup), 3):
        p = fn([soup[i], soup[i + 1], soup[i + 2]])
        out[i] = p[0]
        out[i + 1] = p[1]
        out[i + 2] = p[2]
    if truthy(get(soup, "pieces")):
        out.pieces = get(soup, "pieces")
    return outward(out)

def move(soup, x, y=undefined, z=undefined, *_):
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return mapSoup(soup, lambda p: [p[0] + x, p[1] + y, p[2] + z])

def turnY(soup, a):
    c = math.cos(a)
    s = math.sin(a)
    return mapSoup(soup, lambda p: [c * p[0] + s * p[2], p[1], c * p[2] - s * p[0]])

def volumeOf(s):
    v = 0
    for i in range(0, len(s), 9):
        v += s[i] * (s[i + 4] * s[i + 8] - s[i + 5] * s[i + 7]) + s[i + 1] * (s[i + 5] * s[i + 6] - s[i + 3] * s[i
            + 8]) + s[i + 2] * (s[i + 3] * s[i + 7] - s[i + 4] * s[i + 6])
    return v / 6

def outward(soup, *_):
    """Reverses inward-wound soup in place. Use on each piece before `concat`."""
    if volumeOf(soup) >= 0:
        return soup
    for i in range(0, len(soup), 9):
        for k in range(3):
            t = soup[i + 3 + k]
            soup[i + 3 + k] = soup[i + 6 + k]
            soup[i + 6 + k] = t
    return soup

TIMBER = Set(["oak", "walnut", "pine", "cypress", "mahogany", "ebony", "floorboard"])

# Direction between two far corners of a piece, close enough to its length for grain.
def longAxis(s, from_, to):
    def far(o):
        best = from_
        d = -1
        for i in irange(from_, to, 3):
            e = (s[i] - s[o]) ** 2 + (s[i + 1] - s[o + 1]) ** 2 + (s[i + 2] - s[o + 2]) ** 2
            if e > d:
                d = e
                best = i
        return best
    a = far(from_)
    b = far(a)
    v = [s[b] - s[a], s[b + 1] - s[a + 1], s[b + 2] - s[a + 2]]
    n = got if truthy(got := math.hypot(*v)) else 1
    wide = 0
    lo = [math.inf, math.inf, math.inf]
    hi = [-math.inf, -math.inf, -math.inf]
    for i in irange(from_, to, 3):
        p = [s[i] - s[a], s[i + 1] - s[a + 1], s[i + 2] - s[a + 2]]
        t = (p[0] * v[0] + p[1] * v[1] + p[2] * v[2]) / (n * n)
        wide = max(wide, math.hypot(p[0] - v[0] * t, p[1] - v[1] * t, p[2] - v[2] * t))
        for k_2 in range(3):
            put(lo, k_2, min(lo[k_2], s[i + k_2]))
            put(hi, k_2, max(hi[k_2], s[i + k_2]))
    # The far corners of a broad board lie on its diagonal, so it takes its longest side instead.
    size = [h - lo[k] for k, h in enumerate(hi)]
    k = index_of(size, max(size, default=-math.inf)) if wide / n > 0.16 else next((i_ for i_,
        c in enumerate(v) if abs(c) / n > 0.94), -1)
    return [1 if i == k else 0 for i in [0, 1, 2]] if k >= 0 else [c / n for c in v]

def keyOf(x, y=undefined, z=undefined):
    return f"{iround(x * 65536)},{iround(y * 65536)},{iround(z * 65536)}"

def emit(K, parent, material, soup=undefined, opts=undefined):
    """Adds soup to `parent` as one solid mesh. `crease` (radians) splits normals across sharper
    edges. `uv` is `'box'` (metres along the dominant axes), `['cyl', radius]`, or `'grain'`,
    which runs along the length of every piece and is the default for figured timber.
    """
    name, crease, uv, x, y, z = fields(opts, name="", crease=0.62, uv=undefined, x=0, y=0, z=0)
    if uv is undefined:
        uv = "grain" if TIMBER.has(material.name) else "box"
    pos = []
    outward(soup)
    grain = map_with(default(get(soup, "pieces"), [0]), (lambda from_, i, all_: Obj({"from": from_,
        "axis": longAxis(soup, from_, len(soup) if nil(got := js_at(all_, i + 1))
        else got)}))) if uv == "grain" else None
    run = []
    piece = 0
    for i in range(0, len(soup), 9):
        while truthy(grain) and piece + 1 < len(grain) and grain[piece + 1]["from"] <= i:
            piece += 1
        a = keyOf(soup[i], soup[i + 1], soup[i + 2])
        b = keyOf(soup[i + 3], soup[i + 4], soup[i + 5])
        c = keyOf(soup[i + 6], soup[i + 7], soup[i + 8])
        if a == b or b == c or a == c:
            continue
        if truthy(grain):
            run.append(grain[piece].axis)
        for k in range(9):
            pos.append(soup[i + k])
    if not len(pos):
        raise RangeError(f"emit: {name or "part"} has no triangles")
    faces = whole(len(pos) / 9)
    fn = Float64Array(faces * 3)
    area = Float64Array(faces)
    at = Map()
    keys = [undefined] * int(faces * 3)
    for f in irange(faces):
        o = f * 9
        ux = pos[o + 3] - pos[o]
        uy = pos[o + 4] - pos[o + 1]
        uz = pos[o + 5] - pos[o + 2]
        vx = pos[o + 6] - pos[o]
        vy = pos[o + 7] - pos[o + 1]
        vz = pos[o + 8] - pos[o + 2]
        nx = uy * vz - uz * vy
        ny = uz * vx - ux * vz
        nz = ux * vy - uy * vx
        len_ = got if truthy(got := math.hypot(nx, ny, nz)) else 1
        fn[f * 3] = nx / len_
        fn[f * 3 + 1] = ny / len_
        fn[f * 3 + 2] = nz / len_
        area[f] = len_
        for k in range(3):
            key = keyOf(pos[o + k * 3], pos[o + k * 3 + 1], pos[o + k * 3 + 2])
            keys[f * 3 + k] = key
            list_ = at.get(key)
            if truthy(list_):
                push(list_, f)
            else:
                at.set(key, [f])
    cos = math.cos(crease)
    nrm = Float32Array(len(pos))
    tex = Float32Array(faces * 6)
    cyl = uv[1] if isinstance(uv, list) else 0
    upright = TIMBER.has(material.name)
    for f in irange(faces):
        ax = abs(fn[f * 3])
        ay = abs(fn[f * 3 + 1])
        az = abs(fn[f * 3 + 2])
        base = None
        for k in range(3):
            nx = 0
            ny = 0
            nz = 0
            for g in at.get(keys[f * 3 + k]):
                if fn[f * 3] * fn[g * 3] + fn[f * 3 + 1] * fn[g * 3 + 1] + fn[f * 3 + 2] * fn[g * 3 + 2] < cos:
                    continue
                nx += fn[g * 3] * area[g]
                ny += fn[g * 3 + 1] * area[g]
                nz += fn[g * 3 + 2] * area[g]
            len_ = got_2 if truthy(got_2 := math.hypot(nx, ny, nz)) else 1
            o = f * 9 + k * 3
            nrm[o] = nx / len_
            nrm[o + 1] = ny / len_
            nrm[o + 2] = nz / len_
            px = pos[o]
            py = js_at(pos, o + 1)
            pz = js_at(pos, o + 2)
            q = f * 6 + k * 2
            if truthy(grain):
                gx, gy, gz = take(run[f], 3)
                fx = fn[f * 3]
                fy = fn[f * 3 + 1]
                fz = fn[f * 3 + 2]
                wx = fy * gz - fz * gy
                wy = fz * gx - fx * gz
                wz = fx * gy - fy * gx
                wl = math.hypot(wx, wy, wz)
                tex[q] = px * gx + py * gy + pz * gz
                tex[q + 1] = (px * wx + py * wy + pz * wz) / wl if wl > 0.2 else px + py + pz
            elif ay >= ax and ay >= az:
                tex[q] = px
                tex[q + 1] = pz
            elif cyl:
                a = math.atan2(pz, px)
                if base is None:
                    base = a
                elif a - base > PI:
                    a -= TAU
                elif base - a > PI:
                    a += TAU
                # Timber figure runs up a turned post, masonry figure around it.
                if upright:
                    tex[q] = py
                    tex[q + 1] = a * cyl
                else:
                    tex[q] = a * cyl
                    tex[q + 1] = py
            else:
                tex[q] = pz if ax >= az else px
                tex[q + 1] = py
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setAttribute("normal", T.BufferAttribute(nrm, 3))
    geo.setAttribute("uv", T.BufferAttribute(tex, 2))
    mesh = K.solid(K.mesh(parent, geo, material, x, y, z))
    mesh.name = name
    return mesh

# ── Prisms, lofts and shells ─────────────────────────────────────────────────
def block(x0, x1, y0, y1=undefined, z0=undefined, z1=undefined, *_):
    """Axis-aligned block from its minimum and maximum corners."""
    def p(i, j=undefined, k=undefined):
        return [x1 if i else x0, y1 if j else y0, z1 if k else z0]
    out = []
    def quad(a=undefined, b=undefined, c=undefined, d=undefined, *_):
        tri(out, a, b, c)
        tri(out, a, c, d)
    quad(p(1, 0, 0), p(1, 1, 0), p(1, 1, 1), p(1, 0, 1))
    quad(p(0, 0, 0), p(0, 0, 1), p(0, 1, 1), p(0, 1, 0))
    quad(p(0, 1, 0), p(0, 1, 1), p(1, 1, 1), p(1, 1, 0))
    quad(p(0, 0, 0), p(1, 0, 0), p(1, 0, 1), p(0, 0, 1))
    quad(p(0, 0, 1), p(1, 0, 1), p(1, 1, 1), p(0, 1, 1))
    quad(p(0, 0, 0), p(0, 1, 0), p(1, 1, 0), p(1, 0, 0))
    return out

def blockOn(x, y, z, w, h, d):
    """Block centred on `x`, `z` and standing on `y`."""
    return block(x - w / 2, x + w / 2, y, y + h, z - d / 2, z + d / 2)

def softBlock(x0, x1, y0, y1, z0, z1, c=undefined):
    """Block with every edge chamfered by `c`, so carved stone catches the light along its arrises."""
    if c is undefined:
        c = 0.012
    e = min(c, (x1 - x0) * 0.3, (y1 - y0) * 0.3, (z1 - z0) * 0.3)
    def ring(y=undefined, i=undefined, *_):
        a = x0 + i
        b = x1 - i
        f = z0 + i
        g = z1 - i
        return [[a + e, y, f], [b - e, y, f], [b, y, f + e], [b, y, g - e], [b - e, y, g], [a + e, y, g], [a, y, g - e],
            [a, y, f + e]]
    return loft([ring(y0, e), ring(y0 + e, 0), ring(y1 - e, 0), ring(y1, e)])

def clean(points):
    def near(a, b=undefined, *_):
        return abs(a[0] - b[0]) < 1e-7 and abs(a[1] - b[1]) < 1e-7
    list_ = [p for i, p in enumerate(points) if not near(p, points[rem(i + 1, len(points))])]
    # Earcut drops collinear corners, which would leave the side walls unpaired.
    def fn(p, i):
        a = js_at(list_, rem(i + len(list_) - 1, len(list_)))
        b = list_[rem(i + 1, len(list_))]
        return abs((p[0] - a[0]) * (b[1] - a[1]) - (p[1] - a[1]) * (b[0] - a[0])) > 1e-9
    list_ = filter_with(list_, fn)
    return list_

def areaOf(pts):
    def fn(s, p, i):
        q = pts[rem(i + 1, len(pts))]
        return s + p[0] * q[1] - q[0] * p[1]
    return fold(pts, fn, 0) / 2

def prism(outline, depth, opts=undefined, *_):
    """Prism over a 2D outline with holes. `place(x, y, d)` maps outline coordinates and depth
    `d` in `[0, depth]` to space; the default raises the outline along +Z.
    """
    holes, place = fields(opts, holes=[], place=undefined)
    if place is undefined:
        place = lambda x=undefined, y=undefined, d=undefined, *_: [x, y, d]
    outer = clean(outline)
    if areaOf(outer) < 0:
        reverse(outer)
    def fn(h):
        c = clean(h)
        if areaOf(c) > 0:
            reverse(c)
        return c
    inner = [fn(v) for v in holes]
    all_ = flat([outer, *inner])
    def v(p=undefined, *_):
        return T.Vector2(p[0], p[1])
    faces = T.ShapeUtils.triangulateShape([v(e) for e in outer], [[v(e) for e in h] for h in inner])
    out = []
    for a, b, c, *_ in faces:
        ccw = areaOf([all_[a], all_[b], all_[c]]) >= 0
        p, q, r = take([all_[a], all_[b], all_[c]] if ccw else [all_[a], all_[c], all_[b]], 3)
        tri(out, place(p[0], p[1], depth), place(q[0], q[1], depth), place(r[0], r[1], depth))
        tri(out, place(p[0], p[1], 0), place(r[0], r[1], 0), place(q[0], q[1], 0))
    for loop in [outer, *inner]:
        for i, p in pairs(loop):
            q = loop[rem(i + 1, len(loop))]
            a = place(p[0], p[1], 0)
            b = place(q[0], q[1], 0)
            c = place(q[0], q[1], depth)
            d = place(p[0], p[1], depth)
            tri(out, a, b, c)
            tri(out, a, c, d)
    return outward(out)

def slab(plan, y0, y1=undefined, holes=undefined, *_):
    """Plan outline `[[x, z], ...]` raised from `y0` to `y1`."""
    if holes is undefined:
        holes = []
    return prism(plan, y1 - y0, Obj(holes=holes, place=lambda x=undefined, z=undefined, d=undefined, *_: [x, y0 + d,
        z]))

def plate(outline, depth, z=undefined, holes=undefined, *_):
    """Outline in the XY plane, `depth` thick and centred on `z`."""
    if z is undefined:
        z = 0
    if holes is undefined:
        holes = []
    return prism(outline, depth, Obj(holes=holes, place=lambda x=undefined, y=undefined, d=undefined, *_: [x, y,
        z - depth / 2 + d]))

def profileX(outline, width, x=undefined, holes=undefined):
    """Outline drawn as `[z, y]`, `width` thick and centred on `x`."""
    if x is undefined:
        x = 0
    if holes is undefined:
        holes = []
    return prism(outline, width, Obj(holes=holes, place=lambda a=undefined, y=undefined, d=undefined,
        *_: [x - width / 2 + d, y, a]))

def loft(rings, opts=undefined, *_):
    """Skin through rings of equal count, closed by fans to each end ring's centroid."""
    opts = default(opts, Obj())
    loop = opts.loop
    if loop is undefined:
        loop = False
    out = []
    n = length(rings[0])
    last = len(rings) - (0 if loop else 1)
    for i in range(last):
        a = rings[i]
        b = rings[rem(i + 1, len(rings))]
        for j in irange(n):
            k = rem(j + 1, n)
            tri(out, a[j], a[k], b[k])
            tri(out, a[j], b[k], b[j])
    if not loop:
        for ring, flip in [[rings[0], True], [rings[len(rings) - 1], False]]:
            c = [div(fold(ring, lambda s, p: s + p[k], 0), n) for k in [0, 1, 2]]
            for j in irange(n):
                tri(out, c, ring[rem(j + 1, n)] if flip else ring[j], ring[j] if flip else ring[rem(j + 1, n)])
    return outward(out)

def ringAt(y, n, r, x=0, z=0, phase=0):
    """Horizontal ring at height `y` whose radius is `r(angle)`."""
    def fn(_, i):
        a = phase + div(TAU * i, n)
        d = r(a, i) if callable(r) else r
        return [x + d * math.cos(a), y, z + d * math.sin(a)]
    return [fn(undefined, i) for i in irange(n)]

def turned(profile, n=undefined, x=undefined, z=undefined, *_):
    """Turned solid from a `[radius, y]` profile listed upward."""
    if n is undefined:
        n = 32
    if x is undefined:
        x = 0
    if z is undefined:
        z = 0
    return loft([ringAt(y, n, max(r, 1e-4), x, z) for r, y, *_ in profile])

def torus(r, y0, y1, out, steps=6):
    """Half-round moulding between two heights that swells by `out` beyond radius `r`."""
    def fn(_, i):
        a = -PI / 2 + div(PI * i, steps)
        return [r + out * math.cos(a), (y0 + y1) / 2 + (y1 - y0) / 2 * math.sin(a)]
    return [fn(undefined, i) for i in irange(steps + 1)]

def shell(nu, nv, inner, outer, opts=undefined, *_):
    """Thick patch between `inner(u, v)` and `outer(u, v)` on `[0, 1]^2`. `wrap` closes it around
    `u`; an edge that collapses to a point is allowed.
    """
    opts = default(opts, Obj())
    wrap = opts.wrap
    if wrap is undefined:
        wrap = False
    def grid(f):
        return [[f(0 if wrap and i == nu else div(i, nu), div(j, nv)) for j in irange(nv + 1)] for i in irange(nu + 1)]
    A = grid(inner)
    B = grid(outer)
    out = []
    def quad(a=undefined, b=undefined, c=undefined, d=undefined, *_):
        tri(out, a, b, c)
        tri(out, a, c, d)
    for i in irange(nu):
        for j in irange(nv):
            quad(A[i][j], A[i][j + 1], A[i + 1][j + 1], A[i + 1][j])
            quad(B[i][j], B[i + 1][j], B[i + 1][j + 1], B[i][j + 1])
    for i in irange(nu):
        quad(A[i][0], A[i + 1][0], B[i + 1][0], B[i][0])
        quad(A[i + 1][nv], A[i][nv], B[i][nv], B[i + 1][nv])
    if not wrap:
        for j in irange(nv):
            quad(A[0][j + 1], A[0][j], B[0][j], B[0][j + 1])
            quad(A[nu][j], A[nu][j + 1], B[nu][j + 1], B[nu][j])
    return outward(out)

def sweep(line=undefined, section=undefined, side=undefined, opts=undefined, *_):
    """Sweeps a section along a path. `section` lists `[a, b]` offsets: `a` along the fixed `side`
    direction, `b` along the path normal, which points away from `toward` when it is given.
    """
    toward, scale = fields(opts, toward=None, scale=None)
    path = [p for i, p in enumerate(line) if not i or math.hypot(p[0] - js_at(line, i - 1)[0], p[1] - js_at(line,
        i - 1)[1], p[2] - js_at(line, i - 1)[2]) > 1e-4]
    S = T.Vector3(*side).normalize()
    def fn(p, i):
        a = js_at(path, max(0, i - 1))
        b = js_at(path, min(len(path) - 1, i + 1))
        t = T.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize()
        n = T.Vector3().crossVectors(t, S).normalize()
        if truthy(toward) and n.x * (toward[0] - p[0]) + n.y * (toward[1] - p[1]) + n.z * (toward[2] - p[2]) > 0:
            n.negate()
        k = scale(div(i, len(path) - 1)) if scale else 1
        return [[p[0] + (S.x * u + n.x * v) * k, p[1] + (S.y * u + n.y * v) * k, p[2] + (S.z * u + n.z * v) * k] for u,
            v, *_ in section]
    rings = map_with(path, fn)
    return loft(rings)

def bar(a, b, r, n=undefined, r2=undefined, *_):
    """Round bar between two points."""
    if n is undefined:
        n = 10
    if r2 is undefined:
        r2 = r
    d = T.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize()
    s = T.Vector3(0, 1, 0) if abs(d.y) < 0.9 else T.Vector3(1, 0, 0)
    u = T.Vector3().crossVectors(d, s).normalize()
    v = T.Vector3().crossVectors(d, u)
    def ring(p=undefined, k=undefined, *_):
        def fn(_, i):
            c = math.cos(div(TAU * i, n)) * k
            q = math.sin(div(TAU * i, n)) * k
            return [p[0] + u.x * c + v.x * q, p[1] + u.y * c + v.y * q, p[2] + u.z * c + v.z * q]
        return [fn(undefined, i) for i in irange(n)]
    return loft([ring(a, r), ring(b, r2)])

def beam(a, b, w, h):
    """Rectangular beam between two points; `w` is horizontal, `h` across the length."""
    d = T.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]).normalize()
    side = T.Vector3(-d.z, 0, d.x).normalize() if math.hypot(d.x, d.z) > 1e-6 else T.Vector3(1, 0, 0)
    up = T.Vector3().crossVectors(side, d).normalize()
    def ring(p=undefined, *_):
        return [[p[0] + side.x * i * w / 2 + up.x * j * h / 2, p[1] + side.y * i * w / 2 + up.y * j * h / 2,
            p[2] + side.z * i * w / 2 + up.z * j * h / 2] for i, j in [[-1, -1], [1, -1], [1, 1], [-1, 1]]]
    return loft([ring(a), ring(b)])

# ── Walls with openings ──────────────────────────────────────────────────────
def openingCurve(op):
    """Crown outline of an opening above its springing, or null for a square head."""
    profile = op.profile if op.profile and op.profile != "flat" else "round" if truthy(op.arch) else None
    return archCurve(profile, op.w, Obj(rise=op.rise, sharpness=op.sharpness, lift=op.lift,
        segments=default(op.segments, 22))) if profile else None

def wallPieces(opts):
    """Wall slab of `width` by `height`, face at z = 0 and thickness behind it, cut by openings
    `{ x, y, w, h, arch?, profile? }` measured from the floor at the wall centre. Returns one soup
    per abutting piece.
    """
    width, height, thickness, openings = fields(opts, width=undefined, height=undefined, thickness=undefined,
        openings=[])
    pieces = []
    def place(x=undefined, y=undefined, d=undefined, *_):
        return [x, y, d - thickness]
    def add(pts=undefined, *_):
        pieces.append(prism(pts, thickness, Obj(place=place)))
    def rect(x0, x1, y0=undefined, y1=undefined, *_):
        if x1 - x0 > 1e-6 and y1 - y0 > 1e-6:
            add([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])
    cursor = -width / 2
    for o in sort(slice_of(openings), lambda a, b: a.x - b.x):
        curve = openingCurve(o)
        swell = curve.maxHalf - o.w / 2 if curve else 0
        wide = o.w / 2 + (swell + 0.03 if swell > 1e-6 else 0)
        x0 = o.x - wide
        x1 = o.x + wide
        if x0 < cursor - 1e-6 or x1 > width / 2 + 1e-6:
            raise RangeError("wallPieces: openings overlap or exceed the wall")
        top = o.y + o.h
        if top > height + 1e-6 or curve and top > height - 1e-6:
            raise RangeError("wallPieces: an opening rises past the wall head")
        rect(cursor, x0, 0, height)
        rect(x0, x1, 0, o.y)
        if not curve:
            rect(x0, x1, top, height)
        else:
            spring = top - curve.rise
            if spring < o.y - 1e-6:
                raise RangeError("wallPieces: an arched opening is lower than its own rise")
            arc = [[o.x + x, spring + y] for x, y, *_ in slice_of(curve.points, 1, -1)]
            l = o.x - o.w / 2
            r = o.x + o.w / 2
            if swell > 1e-6:
                add([[x0, o.y], [l, o.y], [l, spring], *arc, [r, spring], [r, o.y], [x1, o.y], [x1, height], [x0,
                    height]])
            else:
                add([[l, spring], *arc, [r, spring], [r, height], [l, height]])
        cursor = x1
    rect(cursor, width / 2, 0, height)
    return pieces

def freeSpans(width, y0, y1, openings, margin=0):
    """Free intervals of `[-width/2, width/2]` in a course from `y0` to `y1`, clear of openings."""
    spans = [[-width / 2, width / 2]]
    for o in openings:
        if y1 <= o.y - margin + 1e-6 or y0 >= o.y + o.h + margin - 1e-6:
            continue
        a = o.x - o.w / 2 - margin
        b = o.x + o.w / 2 + margin
        def fn(item):
            s, e = take(item, 2)
            def fn_2(item_2):
                p, q = take(item_2, 2)
                return q - p > 0.02
            return [[s, e]] if b <= s or a >= e else filter_with([[s, a], [b, e]], fn_2)
        spans = flat([fn(v) for v in spans])
    return spans

def archRing(curve, ring, depth, opts=undefined):
    """Arch ring between the intrados and its offset by `ring`, cut into `count` wedges with joints."""
    count, joint, z, y, x = fields(opts, count=0, joint=0.008, z=0, y=0, x=0)
    outer = curve.offset(ring)
    inner = curve.points
    n = len(inner)
    if not count:
        return plate([[a + x, b + y] for a, b, *_ in [*inner, *reverse(slice_of(outer))]], depth, z)
    # Wedge joints fall at equal arc length; each block takes the samples between its joints.
    s = [0]
    for i in range(1, n):
        s.append(js_at(s, i - 1) + math.hypot(inner[i][0] - js_at(inner, i - 1)[0], inner[i][1] - js_at(inner,
            i - 1)[1]))
    def at(list_=undefined, d=undefined, *_):
        t = min(js_at(s, n - 1), max(0, d))
        i = 1
        while i < n - 1 and s[i] < t:
            i += 1
        u = (t - js_at(s, i - 1)) / (got if truthy(got := s[i] - js_at(s, i - 1)) else 1)
        return [lerp(js_at(list_, i - 1)[0], list_[i][0], u), lerp(js_at(list_, i - 1)[1], list_[i][1], u)]
    out = []
    for k in irange(count):
        a = div(js_at(s, n - 1) * k, count) + (joint / 2 if k else 0)
        b = div(js_at(s, n - 1) * (k + 1), count) - (joint / 2 if k < count - 1 else 0)
        def fn(item):
            v = js_at(item, 0)
            return v > a + 1e-4 and v < b - 1e-4
        mid = [i for _, i, *_ in filter_with([[v, i] for i, v in enumerate(s)], fn)]
        lower = [at(inner, a), *[inner[i] for i in mid], at(inner, b)]
        upper = [at(outer, a), *[outer[i] for i in mid], at(outer, b)]
        out.append(plate([[p + x, q + y] for p, q, *_ in [*lower, *reverse(upper)]], depth, z))
    return concat(*out)

