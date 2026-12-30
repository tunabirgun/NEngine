# SPDX-License-Identifier: MIT
# Translated from src/library/joinery.js. Do not edit.
"""NEngine Joinery — shared solids and hardware for doors, windows and wall controls

Builders for the shapes those catalogs repeat: mitred mouldings, arched outlines, fielded
panels, dense lattices fused into one mesh, and the ironmongery a hand meets. Everything is a
closed solid in metres. Plane work is drawn in XY with +Z toward the viewer; `outward` in a
profile is to the left of the direction the path runs, so a path that climbs the left jamb,
crosses the head and comes down the right one has its outward side away from the opening.
"""
import math
from ..js import (Error, Float32Array, Obj, RangeError, at as js_at, default, div, fields, filter_with, flat as js_flat,
    fold, irange, length as js_length, map_with, push, rem, reverse, same as js_same, slice_of, take, text, truthy,
    undefined)
from ..core import three as T

PI = math.pi
TAU = PI * 2
sin = math.sin
cos = math.cos

def brightSteel(K, polished=False):
    """Bare stainless or chromium steel. Every metal of the atelier is tinted warm for the brass-lit
    study, which turns bright steel to bronze under its lamps; this one is mixed from the theme's
    own ivory and accent instead, so it stays neutral there and follows any other theme. Its name
    is the registry's, which gives it the right density without a rule.
    """
    return K.mat(K.blend(K.swatch("ivory").color, K.swatch("accent").color, 0.42), 0.24 if polished else 0.38,
        0.62 if polished else 0.46, Obj(name="stainlessSteel"))

# ── Outlines ─────────────────────────────────────────────────────────────────
def archRise(w, kind=undefined):
    """Rise of an arch of width `w`: a round one is a half circle, a pointed one equilateral."""
    if kind is undefined:
        kind = "round"
    return w * math.sqrt(3) / 2 if kind == "pointed" else w / 2

def openingPath(w, h, kind=undefined, opts=undefined):
    """Outline of an opening from its lower left corner, up, over and down to the lower right. `kind`
    is `square`, `round` or `pointed`; `h` is the full height and `y0` the bottom.
    """
    if kind is undefined:
        kind = "square"
    y0, segs, rise = fields(opts, y0=0, segs=28, rise=undefined)
    if rise is undefined:
        rise = archRise(w, kind)
    r = w / 2
    if kind == "square":
        return [[-r, y0], [-r, y0 + h], [r, y0 + h], [r, y0]]
    spring = y0 + h - rise
    pts = [[-r, y0]]
    if kind == "round":
        for i in irange(0, segs, last=True):
            a = PI - div(PI * i, segs)
            pts.append([r * cos(a), spring + rise * sin(a)])
    else:
        # Two arcs struck from the springing line, meeting at the crown.
        R = div(r * r + rise * rise, w)
        top = math.asin(div(rise, R))
        half = segs / 2
        for i in irange(0, half, last=True):
            pts.append([-r + R - R * cos(div(top * i, half)), spring + R * sin(div(top * i, half))])
        i = half - 1
        while i >= 0:
            pts.append([r - R + R * cos(div(top * i, half)), spring + R * sin(div(top * i, half))])
            i -= 1
    pts.append([r, y0])
    return pts

def openingTop(w, h, kind, x, opts=undefined):
    """Height of an outline above `y0` at horizontal position `x`."""
    y0, rise = fields(opts, y0=0, rise=undefined)
    if rise is undefined:
        rise = archRise(w, kind)
    r = w / 2
    u = min(r, abs(x))
    if kind == "square":
        return y0 + h
    spring = y0 + h - rise
    if kind == "round":
        return spring + rise * math.sqrt(max(0, 1 - div(u, r) ** 2))
    R = div(r * r + rise * rise, w)
    return spring + math.sqrt(max(0, R * R - (u + R - r) ** 2))

def rectPath(x0=undefined, x1=undefined, y0=undefined, y1=undefined):
    """Clockwise rectangle, so that the outward side of a profile faces away from its middle."""
    return [[x0, y0], [x0, y1], [x1, y1], [x1, y0]]

def circlePath(cx, cy, r, n=32, turn=0):
    """Clockwise circle or regular polygon."""
    return [[cx + r * cos(turn - div(TAU * i, n)), cy + r * sin(turn - div(TAU * i, n))] for i in irange(n)]

def starPath(cx, cy, r, inner, n, turn=undefined):
    """Star outline with `n` points between radii `r` and `inner`."""
    if turn is undefined:
        turn = PI / 2
    def fn(_, i):
        q = inner if truthy(rem(i, 2)) else r
        return [cx + q * cos(turn - div(PI * i, n)), cy + q * sin(turn - div(PI * i, n))]
    return [fn(undefined, i) for i in irange(2 * n)]

def areaOf(pts):
    def fn(a, p, i):
        q = pts[rem(i + 1, len(pts))]

        return a + p[0] * q[1] - q[0] * p[1]
    return fold(pts, fn, 0) / 2

def wound(pts, ccw):
    return pts if (areaOf(pts) > 0) == ccw else reverse(slice_of(pts))

# The extruder only closes a shape whose outline and holes run opposite ways round.
def shapeOf(points, holes=undefined):
    if holes is undefined:
        holes = []
    def trace(path, pts):
        path.moveTo(pts[0][0], pts[0][1])
        for i in range(1, len(pts)):
            path.lineTo(pts[i][0], pts[i][1])
        path.closePath()
        return path
    shape = trace(T.Shape(), wound(points, True))
    for hole in holes:
        shape.holes.append(trace(T.Path(), wound(hole, False)))
    return shape

# ── Solids ───────────────────────────────────────────────────────────────────
# Timber textures run their grain along U. Projects each face from its flattest side and turns
# the grain to `along` ('x' or 'y'), so a stile is not veined like a rail.
def grainUVs(geo, along):
    pos = geo.attributes.position
    uv = Float32Array(pos.count * 2)
    for i in irange(0, pos.count, 3):
        ax, ay, az, bx, by, bz, cx, cy, cz = take(js_flat([[pos.getX(i + k), pos.getY(i + k),
            pos.getZ(i + k)] for k in [0, 1, 2]]), 9)
        nx = abs((by - ay) * (cz - az) - (bz - az) * (cy - ay))
        ny = abs((bz - az) * (cx - ax) - (bx - ax) * (cz - az))
        nz = abs((bx - ax) * (cy - ay) - (by - ay) * (cx - ax))
        for k in range(3):
            x, y, z = pos.getX(i + k), pos.getY(i + k), pos.getZ(i + k)
            u, v = take(([y, x] if nz >= nx and nz >= ny else [y, z] if nx >= ny else [z, x]) if along == "y" else [x,
                y] if nz >= nx and nz >= ny else [x, z] if ny >= nx else [z, y], 2)
            uv[(i + k) * 2] = u
            uv[(i + k) * 2 + 1] = v
    geo.setAttribute("uv", T.BufferAttribute(uv, 2))
    return geo

def longSide(pts):
    x0, x1, y0, y1 = math.inf, -math.inf, math.inf, -math.inf
    for x, y, *_ in pts:
        x0 = min(x0, x)
        x1 = max(x1, x)
        y0 = min(y0, y)
        y1 = max(y1, y)
    return "y" if y1 - y0 > x1 - x0 else "x"

def plate(K, parent, material=undefined, points=undefined, z0=undefined, z1=undefined, opts=undefined):
    """Flat plate of an XY outline between `z0` and `z1`, with optional `holes`. `bevel` chamfers
    both faces without growing the outline or the thickness.
    """
    holes, bevel, x, y = fields(opts, holes=[], bevel=0, x=0, y=0)
    lo = min(z0, z1)
    depth = abs(z1 - z0)
    b = min(bevel, depth * 0.45)
    geo = T.ExtrudeGeometry(shapeOf(points, holes), Obj(depth=depth - 2 * b, bevelThickness=b, bevelSize=b,
        bevelOffset=-b, bevelSegments=1, curveSegments=1) if b > 0 else Obj(depth=depth, bevelEnabled=False,
        curveSegments=1))
    geo.translate(0, 0, lo + b)
    grainUVs(geo, longSide(points))
    K.ensureOutward(geo)
    return K.solid(K.mesh(parent, geo, material, x, y, 0))

def moulding(K, parent, material, path, profile, opts=undefined):
    """Moulding: carries a closed `profile` of `[outward, z]` points along an XY `path` with mitred
    corners. Bends below about 30 degrees are shaded as one curve. `closed` joins the last point
    to the first; an open path gets flat ends. Grain follows the path; `block: true` keeps a
    masonry texture level instead.
    """
    closed, block, x, y, z = fields(opts, closed=False, block=False, x=0, y=0, z=0)
    prof = wound(profile, True)
    n = len(path)
    segs = n if closed else n - 1
    dir = []
    for i in range(segs):
        a = path[i]
        b = path[rem(i + 1, n)]
        len_ = math.hypot(b[0] - a[0], b[1] - a[1])
        dir.append([div(b[0] - a[0], len_), div(b[1] - a[1], len_)])
    out = [[-dy, dx] for dx, dy, *_ in dir]
    def fn(_, i):
        before = js_at(out, rem(i - 1 + n, n)) if closed else js_at(out, max(0, i - 1))
        after = out[i] if closed else js_at(out, min(segs - 1, i))
        dot = before[0] * after[0] + before[1] * after[1]
        k = div(1, 1 + dot)
        miter = [(before[0] + after[0]) * k, (before[1] + after[1]) * k]
        len_ = math.hypot(miter[0], miter[1])
        return Obj(miter=miter, smooth=dot > 0.86, mean=[div(miter[0], len_), div(miter[1], len_)])
    joints = map_with(path, fn)
    pos = []
    nrm = []
    uvs = []
    run = [0]
    for i in range(segs):
        a, b = path[i], path[rem(i + 1, n)]
        run.append(run[i] + math.hypot(b[0] - a[0], b[1] - a[1]))
    girth = [0]
    for j in range(len(prof)):
        a, b = prof[j], prof[rem(j + 1, len(prof))]
        girth.append(girth[j] + math.hypot(b[0] - a[0], b[1] - a[1]))
    def at(i=undefined, j=undefined, *_):
        return [path[i][0] + joints[i].miter[0] * prof[j][0], path[i][1] + joints[i].miter[1] * prof[j][0], prof[j][1]]
    for s in range(segs):
        e = rem(s + 1, n)
        n0 = joints[s].mean if joints[s].smooth else out[s]
        n1 = joints[e].mean if joints[e].smooth else out[s]
        for j in range(len(prof)):
            k = rem(j + 1, len(prof))
            dn = prof[k][0] - prof[j][0]
            dz = prof[k][1] - prof[j][1]
            len_ = math.hypot(dn, dz)
            a, b, c, d = at(s, j), at(s, k), at(e, k), at(e, j)
            va = [div(n0[0] * dz, len_), div(n0[1] * dz, len_), div(-dn, len_)]
            vb = [div(n1[0] * dz, len_), div(n1[1] * dz, len_), div(-dn, len_)]
            pos.extend([*a, *b, *c, *a, *c, *d])
            nrm.extend([*va, *va, *vb, *va, *vb, *vb])
            u0, u1, v0, v1 = run[s], run[s + 1], girth[j], girth[j + 1]
            uvs.extend([u0, v0, u0, v1, u1, v1, u0, v0, u1, v1, u1, v0])
    if not closed:
        flat = [T.Vector2(p[0], p[1]) for p in prof]
        for tri in T.ShapeUtils.triangulateShape(flat, []):
            p, q, r = take([prof[k] for k in tri], 3)
            ccw = (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]) > 0
            order = tri if ccw else [tri[0], tri[2], tri[1]]
            for k in [order[0], order[2], order[1]]:
                pos.extend(at(0, k))
                nrm.extend([-dir[0][0], -dir[0][1], 0])
                uvs.extend([prof[k][0], prof[k][1]])
            for k in order:
                pos.extend(at(n - 1, k))
                nrm.extend([js_at(dir, segs - 1)[0], js_at(dir, segs - 1)[1], 0])
                uvs.extend([prof[k][0], prof[k][1]])
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setAttribute("normal", T.Float32BufferAttribute(nrm, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    if block:
        K.applyBoxProjectedUVs(geo, 1)
    K.ensureOutward(geo)
    return K.solid(K.mesh(parent, geo, material, x, y, z))

def barProfile(inner, w, z0, z1):
    """Rectangular bar profile for `moulding`, `w` wide from `inner` outward, between two depths."""
    return [[inner, z0], [inner + w, z0], [inner + w, z1], [inner, z1]]

def fieldedPanel(K, parent, material, x, y, z, w, h, opts=undefined):
    """Raised-and-fielded panel seen from both faces: a thin rim of half depth `rim` that slopes over
    `slope` metres up to a flat field of half depth `field`. Centred on `x`, `y`, `z`.
    """
    rim, field, slope = fields(opts, rim=0.006, field=0.014, slope=0.04)
    s = min(slope, w * 0.42, h * 0.42)
    def ring(dx=undefined, dy=undefined, d=undefined, *_):
        return [[-dx, -dy, d], [dx, -dy, d], [dx, dy, d], [-dx, dy, d]]
    levels = [ring(w / 2 - s, h / 2 - s, -field), ring(w / 2, h / 2, -rim), ring(w / 2, h / 2, rim), ring(w / 2 - s,
        h / 2 - s, field)]
    pos = []
    def quad(a=undefined, b=undefined, c=undefined, d=undefined, *_):
        return push(pos, *a, *b, *c, *a, *c, *d)
    quad(levels[0][0], levels[0][3], levels[0][2], levels[0][1])
    for l in range(3):
        for i in range(4):
            quad(levels[l][i], levels[l][(i + 1) % 4], levels[l + 1][(i + 1) % 4], levels[l + 1][i])
    quad(*levels[3])
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.computeVertexNormals()
    grainUVs(geo, "y" if h > w else "x")
    K.ensureOutward(geo)
    return K.solid(K.mesh(parent, geo, material, x, y, z))

def loft(K, parent=undefined, material=undefined, levels=undefined, opts=undefined):
    """Solid carried through horizontal outlines, each `{ y, points: [[x, z], ...] }` with the same
    number of points: hipped roofs, coved corbels, tapering plinths. `round` shades neighbouring
    levels as one curve where they turn by less than about 40 degrees; corners in plan stay crisp.
    """
    opts = default(opts, Obj())
    round = opts.round
    if round is undefined:
        round = False
    pos = []
    smooth = []
    count = js_length(levels[0].points)
    def at(l=undefined, i=undefined, *_):
        return [levels[l].points[rem(i, count)][0], levels[l].y, levels[l].points[rem(i, count)][1]]
    def quad(a=undefined, b=undefined, c=undefined, d=undefined, *_):
        return push(pos, *a, *b, *c, *a, *c, *d)
    def flat(l=undefined, i=undefined, *_):
        p, q, r = at(l, i), at(l, i + 1), at(l + 1, i)
        e, f = [v - p[k] for k, v in enumerate(q)], [v - p[k] for k, v in enumerate(r)]
        n = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]]
        len_ = got if truthy(got := math.hypot(*n)) else 1
        return [v / len_ for v in n]
    l = 0
    while l + 1 < len(levels):
        for i in range(count):
            quad(at(l, i), at(l, i + 1), at(l + 1, i + 1), at(l + 1, i))
            if not round:
                continue
            own = flat(l, i)
            def meet(k, *_):
                if k < 0 or k + 1 >= len(levels):
                    return own
                other = flat(k, i)
                if own[0] * other[0] + own[1] * other[1] + own[2] * other[2] < 0.76:
                    return own
                sum = [v + other[c] for c, v in enumerate(own)]
                len_ = math.hypot(*sum)
                return [div(v, len_) for v in sum]
            lo, hi = meet(l - 1), meet(l + 1)
            smooth.extend([*lo, *lo, *hi, *lo, *hi, *hi])
        l += 1
    ccw = areaOf(levels[0].points) > 0
    for l_2, up in [[0, False], [len(levels) - 1, True]]:
        flat_2 = [T.Vector2(p[0], p[1]) for p in levels[l_2].points]
        for tri in T.ShapeUtils.triangulateShape(flat_2, []):
            p, q, w = take([levels[l_2].points[k] for k in tri], 3)
            same = ((q[0] - p[0]) * (w[1] - p[1]) - (q[1] - p[1]) * (w[0] - p[0]) > 0) == ccw
            order = tri if same == up else [tri[0], tri[2], tri[1]]
            for k in order:
                pos.extend(at(l_2, k))
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.computeVertexNormals()
    if round:
        geo.attributes.normal.array.set(smooth)
    K.applyBoxProjectedUVs(geo, 1)
    K.ensureOutward(geo)
    return K.solid(K.mesh(parent, geo, material))

def fuse(K, parent, meshes, name):
    """Welds sibling meshes of one material into a single mesh, so a lattice of hundreds of beads is
    one draw. Every piece stays a shell of its own for the manifold audit. Static batching later
    reads the mesh as a single solid, so each piece is nudged by under a tenth of a millimetre and
    touching pieces never share an edge.
    """
    shells = []
    parts = []
    start = 0
    for o in meshes:
        if not js_same(o.material, meshes[0].material):
            raise RangeError(f"fuse {text(name)}: the pieces must share one material")
        o.updateMatrix()
        geo = o.geometry.toNonIndexed() if truthy(o.geometry.index) else o.geometry.clone()
        geo.applyMatrix4(o.matrix)
        if o.matrix.determinant() < 0:
            K.flipWinding(geo)
        i = len(parts)
        geo.translate((rem(i * 0.618034, 1) - 0.5) * 1.2e-4, (rem(i * 0.754878, 1) - 0.5) * 1.2e-4, (rem(i * 0.569841,
            1) - 0.5) * 1.2e-4)
        count = geo.attributes.position.count
        shells.append(Obj(start=start, count=count, solid=True, open=None))
        start += count
        parts.append(geo)
        o.parent.remove(o)
        o.geometry.dispose()
    geometry = parts[0] if len(parts) == 1 else T.mergeGeometries(parts, False)
    if not geometry:
        raise Error(f"fuse {text(name)}: the pieces do not merge")
    geometry.userData = Obj(nxShells=shells)
    mesh = K.solid(K.mesh(parent, geometry, meshes[0].material))
    mesh.name = name
    return mesh

def bar(K, parent, material, a, b=undefined, w=undefined, d=undefined, z=0):
    """Straight flat bar between two XY points, `w` wide and centred in depth on `z`."""
    len_ = math.hypot(b[0] - a[0], b[1] - a[1])
    o = K.box(parent, material, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, z, len_, w, d)
    o.rotation.z = math.atan2(b[1] - a[1], b[0] - a[0])
    return o

def clipPolygon(points, item):
    """Part of a convex polygon inside the rectangle `[x0, x1, y0, y1]`."""
    x0, x1, y0, y1 = take(item, 4)
    poly = points
    for axis, limit, sign in [[0, x0, 1], [0, x1, -1], [1, y0, 1], [1, y1, -1]]:
        next_ = []
        for i in range(len(poly)):
            a = poly[i]
            b = poly[rem(i + 1, len(poly))]
            da = (a[axis] - limit) * sign
            db = (b[axis] - limit) * sign
            if da >= 0:
                next_.append(a)
            if da * db < 0:
                t = div(da, da - db)
                next_.append([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
        poly = next_
    def fn(p, i):
        q = poly[rem(i + 1, len(poly))]
        return math.hypot(p[0] - q[0], p[1] - q[1]) > 1e-4
    return filter_with(poly, fn)

def clipLine(p, d, item):
    """Part of the line `p + t * d` that lies in a rectangle, or `null`."""
    x0, x1, y0, y1 = take(item, 4)
    lo = -math.inf
    hi = math.inf
    for o, v, a, b in [[p[0], d[0], x0, x1], [p[1], d[1], y0, y1]]:
        if abs(v) < 1e-12:
            if o < a or o > b:
                return None
            continue
        s, e = take([(a - o) / v, (b - o) / v] if v > 0 else [div(b - o, v), div(a - o, v)], 2)
        lo = max(lo, s)
        hi = min(hi, e)
    return [[p[0] + d[0] * lo, p[1] + d[1] * lo], [p[0] + d[0] * hi, p[1] + d[1] * hi]] if hi - lo > 1e-6 else None

# ── Hardware ─────────────────────────────────────────────────────────────────
# Turned profile laid along +Z or -Z from a face, as a closed lathe.
def turned(K, parent=undefined, material=undefined, profile=undefined, face=undefined, x=undefined, y=undefined,
        z=undefined, segs=24):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    o = K.lathe(parent, material, profile, x, y, z, segs)
    o.rotation.x = face * PI / 2
    return o

def rose(K, parent, material, face, x, y, z, r=0.026, d=0.009):
    """Round rose behind a knob or lever."""
    return turned(K, parent, material, [[0, 0], [r, 0], [r, d * 0.55], [r * 0.82, d], [0, d]], face, x, y, z)

def keyhole(K, parent, material, dark, name, opts):
    """Round escutcheon with a keyhole."""
    x, y, z, face, r = fields(opts, x=undefined, y=undefined, z=undefined, face=undefined, r=0.0155)
    rose(K, parent, material, face, x, y, z, r, 0.005).name = f"{text(name)}.escutcheon"
    slot = []
    for i in range(12 + 1):
        a = -PI / 2 + 0.5 + (TAU - 1) * i / 12
        slot.append([r * 0.26 * cos(a), r * 0.2 + r * 0.26 * sin(a)])
    slot.extend([[-r * 0.2, -r * 0.55], [r * 0.2, -r * 0.55]])
    plate(K, parent, dark, slot, z + face * 0.003, z + face * 0.0054, Obj(x=x, y=y)).name = f"{text(name)}.keyhole"

def leverHandle(K, parent, material, name, opts):
    """Lever on a dynamic pivot. `s` points from the hinge to the free edge, so the lever reaches back
    over the leaf. Returns the pivot and the frame of the hand on it.
    """
    x, y, z, face, s, length, reach = fields(opts, x=undefined, y=undefined, z=undefined, face=undefined, s=undefined,
        length=0.12, reach=0.052)
    rose(K, parent, material, face, x, y, z).name = f"{text(name)}.rose"
    pivot = K.dynamic(parent, f"{text(name)}.leverPivot", x, y, z)
    w = -s
    K.pipe(pivot, material, [[0, 0, face * 0.004], [0, 0, face * (reach - 0.012)], [w * 0.004, 0,
        face * (reach - 0.003)], [w * 0.018, 0, face * reach], [w * (length - 0.02), 0, face * reach],
        [w * (length - 0.004), 0, face * (reach - 0.004)], [w * length, 0, face * (reach - 0.03)]], 0.0088, 12, False,
        44).name = f"{text(name)}.lever"
    return Obj(pivot=pivot, frame=Obj(node=pivot, at=[w * length * 0.55, 0, face * reach], y=[w, 0, 0], z=[0, 0, face],
        kind="lever", arm=length * 0.55, radius=0.0088, length=length, handPose="handle_grip"))

def knobHandle(K, parent, material, name, opts):
    """Round knob on a dynamic pivot, turned about its own axis."""
    x, y, z, face, r, reach, plateMaterial = fields(opts, x=undefined, y=undefined, z=undefined, face=undefined,
        r=0.027, reach=0.058, plateMaterial=material)
    rose(K, parent, plateMaterial, face, x, y, z, r * 1.05).name = f"{text(name)}.rose"
    pivot = K.dynamic(parent, f"{text(name)}.knobPivot", x, y, z)
    turned(K, pivot, material, [[0, 0.004], [r * 0.36, 0.004], [r * 0.34, reach * 0.42], [r * 0.62, reach * 0.52], [r,
        reach * 0.72], [r * 0.98, reach * 0.84], [r * 0.7, reach * 0.97], [0, reach]], face, 0, 0, 0,
        28).name = f"{text(name)}.knob"
    return Obj(pivot=pivot, frame=Obj(node=pivot, at=[0, 0, face * reach * 0.76], y=[0, 1, 0], z=[0, 0, face],
        kind="knob", arm=0, radius=r, length=0.03, handPose="handle_grip"))

def ringHandle(K, parent, material, name, opts):
    """Hanging ring on a boss; `turns` makes the ring work a latch, otherwise it is only pulled."""
    x, y, z, face, r, tube, boss = fields(opts, x=undefined, y=undefined, z=undefined, face=undefined, r=0.05,
        tube=0.0065, boss=0.034)
    turned(K, parent, material, [[0, 0], [boss, 0], [boss * 0.9, 0.006], [boss * 0.42, 0.012], [boss * 0.34, 0.026], [0,
        0.03]], face, x, y, z, 20).name = f"{text(name)}.boss"
    pivot = K.dynamic(parent, f"{text(name)}.ringPivot", x, y, z)
    K.solid(K.mesh(pivot, T.TorusGeometry(r, tube, 10, 32), material, 0, -r + 0.004,
        face * 0.02)).name = f"{text(name)}.ring"
    return Obj(pivot=pivot, frame=Obj(node=pivot, at=[0, -2 * r + 0.004, face * 0.02], y=[0, -1, 0], z=[0, 0, face],
        kind="ring", arm=2 * r - 0.004, radius=tube, length=0.07, handPose="handle_grip"))

def tubePull(K, parent, material, name, opts):
    """Upright tube pull on two stand-offs, fixed to the leaf."""
    x, y, z, face, length, r, reach = fields(opts, x=undefined, y=undefined, z=undefined, face=undefined, length=0.6,
        r=0.016, reach=0.055)
    half = length / 2
    parts = [K.cyl(parent, material, x, y, z + face * reach, r, length, 20)]
    for s in [-1, 1]:
        parts.append(K.rod(parent, material, [x, y + s * half * 0.72, z], [x, y + s * half * 0.72, z + face * reach],
            r * 0.55, 12))
    fuse(K, parent, parts, f"{text(name)}.pull")
    return Obj(pivot=None, frame=Obj(node=parent, at=[x, y, z + face * reach], y=[0, 1, 0], z=[0, 0, face], kind="bar",
        arm=0, radius=r, length=length, handPose="handle_grip"))

def buttHinges(K, parent, material, name, heights, opts=undefined):
    """Knuckles of a pair or trio of butt hinges on the hinge line, in the leaf's pivot frame."""
    x, z, r, length = fields(opts, x=0, z=0.004, r=0.0065, length=0.09)
    parts = []
    for y in heights:
        for k in range(-1, 1 + 1):
            parts.append(K.cyl(parent, material, x, y + k * length / 3, z, r, length / 3 - 0.0014, 12))
        for k in [-1, 1]:
            parts.append(K.egg(parent, material, x, y + k * (length / 2 + 0.003), z, r * 0.8, r * 0.8, r * 0.8, 8))
    return fuse(K, parent, parts, f"{text(name)}.butts")

def strapHinge(K, parent, material, name, opts):
    """Forged strap from the hinge eye to a pierced spear, laid on a face at depth `z`."""
    x, y, z, face, s, length, h, t = fields(opts, x=undefined, y=undefined, z=undefined, face=undefined, s=undefined,
        length=undefined, h=0.05, t=0.006)
    tip = h * 1.15
    def X(u):
        return x + s * u
    half = [[0, h * 0.5], [length * 0.62, h * 0.34], [length - tip * 1.7, h * 0.24], [length - tip * 1.25, h * 0.62],
        [length - tip * 0.7, h * 0.5], [length, 0]]
    outline = [*[[X(u), y + v] for u, v in half], *[[X(u), y - v] for u, v, *_ in reverse(half[0:-1])]]
    parts = [plate(K, parent, material, outline, z, z + face * t, Obj(bevel=0.0016))]
    for u in [0.1, 0.36, 0.62]:
        parts.append(K.egg(parent, material, X(length * u), y, z + face * t, 0.009, 0.009, 0.005, 10))
    parts.append(K.cyl(parent, material, x, y, z + face * t * 0.4, 0.013, h * 1.15, 14))
    return fuse(K, parent, parts, name)

