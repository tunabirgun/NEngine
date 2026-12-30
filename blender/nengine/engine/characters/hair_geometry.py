# SPDX-License-Identifier: MIT
# Translated from src/characters/hair_geometry.js. Do not edit.
"""Building parts of hair: closed volumes on the skull with colour in their vertices.

Lengths are metres in the head frame, where the skull is the ellipsoid `HEAD`, +Z is the face and +Y is up.
Angles round the head run in degrees from 0 at the face to 180 at the nape, positive to +X. A direction `q` is a
unit vector on the unfolded skull; `onSkull(q, h)` is the point `h` metres above the skin there. Everything is
seeded, so equal options give equal geometry.
"""
import math
from ..js import (Obj, at as js_at, default, div, fields, freeze_data, from_end, get, i32, imul, irange, iround, pairs,
    power, push, put, rem, take, truthy, u32, undefined, whole, with_getters)
from ..core import three as T
from ..core.math import clamp, lerp, pi as PI, tau as TAU

sin = math.sin
cos = math.cos
min_ = min
max_ = max
abs_ = abs
floor = math.floor
sqrt = math.sqrt
atan2 = math.atan2
acos = math.acos

# Half axes of the plain skull of `createFigure()`, metres before the figure's scale.
HEAD = freeze_data([0.1, 0.136, 0.11])
RAD = PI / 180

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)

def smooth(a, b=undefined, v=undefined):
    u = clamp(div(v - a, b - a), 0, 1)
    return u * u * (3 - 2 * u)

def hash(*keys):
    """Repeatable number from 0 to 1 for a list of keys."""
    keys = list(keys)
    h = 2166136261
    for v in keys:
        h = i32(h ^ u32(floor(v * 8191) + 0x9e37))
        h = imul(h ^ (h & 0xFFFFFFFF) >> 15, 16777619)
        h = i32(h ^ (h & 0xFFFFFFFF) >> 13)
    h = imul(h ^ (h & 0xFFFFFFFF) >> 16, 2246822507)
    return div(h & 0xFFFFFFFF ^ (h & 0xFFFFFFFF) >> 13, 4294967296)

def curve(points, *_):
    """Smooth curve through `[x, y]` pairs."""
    def fn(x, *_):
        if x <= points[0][0]:
            return points[0][1]
        for i in range(1, len(points)):
            if x <= points[i][0]:
                return lerp(js_at(points, i - 1)[1], points[i][1], smooth(js_at(points, i - 1)[0], points[i][0], x))
        return from_end(points, -1)[1]
    return fn

def unit(phi, y=undefined):
    """Direction at `phi` degrees round the head and height `y` from -1 to 1."""
    r = sqrt(max_(0, 1 - y * y))
    return V(r * sin(phi * RAD), y, r * cos(phi * RAD))

def angleOf(q):
    return div(atan2(q.x, q.z), RAD)

def polar(q):
    return acos(clamp(q.y, -1, 1))

def normalAt(q):
    """Outward normal of the skull at a direction."""
    return V(div(q.x, HEAD[0]), div(q.y, HEAD[1]), div(q.z, HEAD[2])).normalize()

def onSkull(q, h=undefined):
    if h is undefined:
        h = 0
    return V(q.x * HEAD[0], q.y * HEAD[1], q.z * HEAD[2]).addScaledVector(normalAt(q), h)

def fromCrown(t, phi):
    """Direction `t` radians from the crown at `phi` degrees."""
    return V(sin(t) * sin(phi * RAD), cos(t), sin(t) * cos(phi * RAD))

def onSquare(t, phi):
    """Place on the unfolded square, seen from the crown, for textures."""
    return [0.5 + 0.215 * t * sin(phi * RAD), 0.5 + 0.215 * t * cos(phi * RAD)]

# ── Meshes ──────────────────────────────────────────────────────────────────
def createPartBuilder():
    """Collects closed parts with vertex colours into one mesh."""
    positions = []
    normals = []
    colors = []
    uvs = []
    index = []
    bundles = []

    def part(points, tints=undefined, faces=undefined, places=None, twins=undefined, bundle=undefined, *_):
        """Adds one part. `twins` are pairs of points on both sides of a seam; they share their shading. `bundle(i)` numbers the
        points that give way together when hair or cloth comes to lie on the back.
        """
        if twins is undefined:
            twins = None
        if bundle is undefined:
            bundle = None
        base = whole(len(positions) / 3)
        n = [V() for _ in points]
        e1, e2 = V(), V()
        for a, b, c, *_ in faces:
            e1.subVectors(points[b], points[a])
            e2.subVectors(points[c], points[a])
            e1.cross(e2)
            if e1.lengthSq() < 1e-18:
                continue
            n[a].add(e1)
            n[b].add(e1)
            n[c].add(e1)
            index.extend([base + a, base + b, base + c])
        if truthy(twins):
            for a, b, *_ in twins:
                n[a].add(n[b])
                n[b].copy(n[a])
        for i, p in pairs(points):
            n[i].normalize()
            positions.extend([p.x, p.y, p.z])
            normals.extend([n[i].x, n[i].y, n[i].z])
            colors.extend(tints[i])
            uvs.extend([default(get(get(places, i), 0), 0), default(get(get(places, i), 1), 0)])
            bundles.append(bundle(i) if bundle else 0)

    def unfold(*_):
        """Lays every point on the square seen from the crown, for a texture that runs over the whole head."""
        for i in irange(whole(len(positions) / 3)):
            q = V(div(positions[3 * i], HEAD[0]), div(positions[3 * i + 1], HEAD[1]), div(positions[3 * i + 2],
                HEAD[2])).normalize()
            part, part_2 = take(onSquare(polar(q), angleOf(q)), 2)
            put(uvs, 2 * i, part)
            put(uvs, 2 * i + 1, part_2)

    def mesh(K, parent, material, name=undefined, *_):
        if not len(index):
            return None
        geometry = T.BufferGeometry()
        geometry.setAttribute("position", T.Float32BufferAttribute(positions, 3))
        geometry.setAttribute("normal", T.Float32BufferAttribute(normals, 3))
        geometry.setAttribute("color", T.Float32BufferAttribute(colors, 3))
        geometry.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
        geometry.setIndex(index)
        m = K.solid(K.mesh(parent, geometry, material))
        m.name = name
        m.userData.nxNoBake = True
        m.castShadow = m.receiveShadow = True
        return m

    def triangles(*_):
        return whole(len(index) / 3)
    return with_getters(Obj(part=part, unfold=unfold, mesh=mesh, bundles=bundles, triangles=undefined),
        triangles=triangles)

def tube(b, m=undefined, n=undefined, at=undefined, opts=undefined):
    """`n` rings of `m` points from a start to an end, closed by a fan at both, or with `round` joined to a ring. `at(i, j)` gives `{ p, c, uv }`."""
    flip, round, bundle = fields(opts, flip=False, round=False, bundle=0)
    points = []
    tints = []
    places = []
    faces = []
    j = 0
    while j < n + (0 if round else 1):
        for i in irange(m):
            r = at(i, j)
            points.append(r.p)
            tints.append(r.c)
            places.append(r.uv)
        j += 1
    for j in irange(n):
        for i in irange(m):
            k = rem(i + 1, m)
            next_ = rem(j + 1, n if round else n + 1) * m
            a, d, e, g = j * m + i, next_ + i, j * m + k, next_ + k
            if flip:
                faces.extend([[a, e, d], [d, e, g]])
            else:
                faces.extend([[a, d, e], [d, g, e]])
    for row, end, *_ in [] if round else [[0, False], [n, True]]:
        middle = V()
        w = len(points)
        for i in irange(m):
            middle.addScaledVector(points[row * m + i], div(1, m))
        points.append(middle)
        tints.append(tints[row * m])
        places.append(places[row * m])
        for i in irange(m):
            a = row * m + i
            d = row * m + rem(i + 1, m)
            faces.append([w, d, a] if end != flip else [w, a, d])
    b.part(points, tints, faces, places, None, lambda *_: bundle)

def lock(b, path, opts):
    """One tapering lock along `path`, flat on the head: `out(p)` points away from it."""
    width, thick, tint, out, sides, steps, taper, belly, bundle = fields(opts, width=undefined, thick=undefined,
        tint=undefined, out=undefined, sides=7, steps=9, taper=[0.35, 0.12], belly=0.45, bundle=0)
    if out is undefined:
        out = lambda p, *_: V(p.x, p.y * 0.55, p.z)
    line = T.CatmullRomCurve3(path, False, "centripetal")
    N, S = V(), V()
    def fn(i, j):
        u = div(j, steps)
        p = line.getPoint(u)
        t = line.getTangent(u)
        N.copy(out(p))
        N.addScaledVector(t, -N.dot(t)).normalize()
        S.crossVectors(t, N)
        size = min_(1, lerp(taper[0], 1, smooth(0, 0.3, u))) * lerp(1, taper[1], power(smooth(belly, 1, u), 1.4))
        a = div(TAU * i, sides)
        h = sin(a)
        p.addScaledVector(S, cos(a) * width * size * 0.5).addScaledVector(N, (h if h > 0 else h * 0.6) * thick
            * sqrt(size) * 0.5)
        return Obj(p=p, c=tint(u, h), uv=[cos(a) * width * 2.2 + 0.3, u * 0.5])
    tube(b, sides, steps, fn, Obj(bundle=bundle))

def cloth(b, m=undefined, n=undefined, at=undefined, opts=undefined):
    """Folded cloth closed at every edge. `at(u, v)` gives the outer point `p` and its direction `out`."""
    thick, tint = fields(opts, thick=0.0035, tint=undefined)
    points = []
    tints = []
    places = []
    faces = []
    W = m + 1
    S = (n + 1) * W
    def id(side, i, j=undefined):
        return side * S + j * W + i
    for side in [0, 1]:
        for j in irange(0, n, last=True):
            for i in irange(0, m, last=True):
                r = at(div(i, m), div(j, n))
                points.append(r.p.clone().addScaledVector(r.out, -thick) if side else r.p)
                tints.append(tint(div(i, m), div(j, n), r))
                places.append(default(r.uv, [div(i, m), div(j, n)]))
    def quad(a=undefined, d=undefined, e=undefined, g=undefined, *_):
        return push(faces, [a, d, e], [d, g, e])
    for j in irange(n):
        for i in irange(m):
            quad(id(0, i, j), id(0, i, j + 1), id(0, i + 1, j), id(0, i + 1, j + 1))
            quad(id(1, i + 1, j), id(1, i + 1, j + 1), id(1, i, j), id(1, i, j + 1))
    for i in irange(m):
        quad(id(0, i, n), id(1, i, n), id(0, i + 1, n), id(1, i + 1, n))
        quad(id(1, i, 0), id(0, i, 0), id(1, i + 1, 0), id(0, i + 1, 0))
    # Cloth that meets itself round the head needs no side walls, and shows no seam when both edges share their shading
    twins = []
    for side in [0, 1]:
        for j in irange(0, n, last=True):
            if points[id(side, 0, j)].distanceTo(points[id(side, m, j)]) < 1e-6:
                twins.append([id(side, 0, j), id(side, m, j)])
    round = len(twins) == 2 * (n + 1)
    j = 0
    while j < n and not round:
        quad(id(1, 0, j), id(1, 0, j + 1), id(0, 0, j), id(0, 0, j + 1))
        quad(id(0, m, j), id(0, m, j + 1), id(1, m, j), id(1, m, j + 1))
        j += 1
    # Both walls of a column of cloth give way together, and so do both sides of a seam
    b.part(points, tints, faces, places, twins, lambda k=undefined, *_: rem(rem(k, W), m) if round else rem(k, W))

# ── The way the hair is combed ──────────────────────────────────────────────
# A flow answers for a direction: `relief` from 0 between two locks to 1 on top of one, the lock's number `id`,
# and `along`, how far it is from the root.
def strands(opts):
    """Overlapping locks that run away from `pole`."""
    pole, twist, locks, length, wave, seed, tip = fields(opts, pole=undefined, twist=0, locks=20, length=0.55, wave=0,
        seed=1, tip=0.5)
    P = pole.clone().normalize()
    X = V(0, 0, 1) if abs_(P.y) > 0.9 else V(0, 1, 0)
    A = X.addScaledVector(P, -X.dot(P)).normalize()
    B = V().crossVectors(P, A)
    def fn(q, *_):
        far = acos(clamp(q.dot(P), -1, 1))
        a = (div(atan2(q.dot(B), q.dot(A)), TAU) + 1 + twist * far + wave * sin(far * 9 + 2.2 * sin(3 * far))) * locks
        a = rem(rem(a, locks) + locks, locks)
        i = floor(a)
        if a < i + 0.5 * (hash(i, seed) - 0.5):
            i = rem(i - 1 + locks, locks)
        next_ = rem(i + 1, locks)
        lo = i + 0.5 * (hash(i, seed) - 0.5)
        hi = i + 1 + 0.5 * (hash(next_, seed) - 0.5)
        c = clamp(div(2 * ((a + locks if a < lo else a) - lo), hi - lo) - 1, -1, 1)
        s = div(far, length) + hash(i, seed, 11) + tip * c * c
        k = floor(s)
        f = s - k
        relief = sqrt(max_(0, 1 - 0.86 * c * c)) * (0.42 + 0.58 * smooth(0, 0.55, f)) * (1 - smooth(0.90, 1, f) * 0.55)
        return Obj(relief=relief, id=i * 31 + k, along=far / 2.2)
    return fn

def curls(opts):
    """Curls: rounded lumps, each with a small dimple where the curl closes."""
    size, seed = fields(opts, size=0.24, seed=1)
    n = iround(div(12.6, size * size))
    def fn(_, i):
        a = i * 2.39996 + 0.9 * (hash(i, seed) - 0.5)
        return unit(div(a, RAD), clamp(1 - div(2 * (i + 0.5), n) + 0.5 * size * (hash(i, seed, 2) - 0.5), -1, 1))
    middles = [fn(undefined, i) for i in range(n)]
    def fn_2(q=undefined, *_):
        nearest = 9
        id = 0
        for i in range(n):
            e = q.distanceToSquared(middles[i])
            if e < nearest:
                nearest = e
                id = i
        r = div(sqrt(nearest), size * (0.62 + 0.16 * hash(id, seed, 4)))
        return Obj(relief=sqrt(max_(0, 1 - r * r)) * (1 - 0.30 * smooth(0.42, 0.05, r)), id=id,
            along=0.4 + 0.5 * hash(id, seed, 6))
    return fn_2

# ── Scalp ───────────────────────────────────────────────────────────────────
def layout(opts, *_):
    """Thickness by region, blended without a step; `low` is the share left at the lower edge."""
    top, front, side, back, low = fields(opts, top=undefined, front=undefined, side=undefined, back=undefined, low=0.5)
    if front is undefined:
        front = top
    if back is undefined:
        back = side
    def fn(q, *_):
        phi = abs_(angleOf(q))
        rim = lerp(low, 1, smooth(-0.45, 0.25, q.y))
        return lerp(lerp(side, back, smooth(95, 150, phi)) * rim, lerp(top, front, smooth(0, 0.6, q.z)), smooth(0.25,
            0.80, q.y))
    return fn

def scalp(b, opts):
    """Hair over the scalp. `line(phi)` is its lower edge and `inner(phi)` an upper edge where the crown is bare, both as
    heights from -1 to 1. `thick(q)` is the depth, `soft` the distance over which it rises from the skin, `relief` the
    depth of the locks. `sheer` lets the skin show where the hair is thin; `density` below 1 thins it out between the
    locks, most of all on top. `limit(p, q)` keeps points out of a cap.
    """
    line, inner, thick, soft, softTop, relief, flow, tint, crown, cols, rows, topJag, jag, limit, seed, sink, sheer, skin, density, drawnBack = fields(opts,
        line=undefined, inner=None, thick=undefined, soft=0.012, softTop=undefined, relief=0.004, flow=undefined,
        tint=undefined, crown=undefined, cols=64, rows=17, topJag=0.10, jag=0, limit=None, seed=1, sink=0.004, sheer=0,
        skin=None, density=1, drawnBack=False)
    if softTop is undefined:
        softTop = soft
    if crown is undefined:
        crown = unit(180, 0.90)
    P = crown.clone().normalize()
    X = V(0, 0, 1).addScaledVector(P, -P.z).normalize()
    Y = V().crossVectors(P, X)
    def at(u=undefined, a=undefined, *_):
        return V().addScaledVector(P, cos(a)).addScaledVector(X, sin(a) * cos(u)).addScaledVector(Y, sin(a) * sin(u))
    def inside(q, *_):
        return q.y > line(angleOf(q))
    def bare(q=undefined, *_):
        return inner and q.y > inner(angleOf(q))
    def crossing(u, test, from_):
        hi = from_
        while hi < 3 and test(at(u, hi)):
            hi += 0.03
        lo = hi - 0.03
        for k in range(12):
            m = (lo + hi) / 2
            if test(at(u, m)):
                lo = m
            else:
                hi = m
        return max_(0, hi)
    # Columns are spread evenly along the hairline
    def fn(_, i):
        u = TAU * i / 360
        a0 = crossing(u, bare, 0) if inner else 0
        return Obj(u=u, a0=a0, a1=crossing(u, inside, a0 + 0.03))
    fine = [fn(undefined, i) for i in range(361)]
    run = [0]
    for i in range(1, 360 + 1):
        run.append(js_at(run, i - 1) + min_(0.12, at(fine[i].u, fine[i].a1).distanceTo(at(js_at(fine, i - 1).u,
            js_at(fine, i - 1).a1))) + 0.004)
    def fn_2(_, i):
        w = div(run[360] * i, cols)
        k = 1
        while run[k] < w:
            k += 1
        f = div(w - js_at(run, k - 1), run[k] - js_at(run, k - 1))
        def g(key):
            return lerp(js_at(fine, k - 1)[key], fine[k][key], f)
        return Obj(u=g("u"), a0=g("a0") + (topJag * (hash(i32(i) >> 1, seed, 22) - 0.5) if inner else 0),
            a1=g("a1") + jag * (hash(i, seed, 21) - 0.5))
    ends = [fn_2(undefined, i) for i in irange(cols)]
    def rise(x, r=undefined):
        v = clamp(div(x, r), 0, 1)
        return sqrt(max_(0, 1 - (1 - v) ** 2))
    R = 0.115
    full = 1 if density == 1 else power(density, 0.6)
    def fn_3(i, j):
        e = ends[i]
        w = clamp(div(j, rows - 1), 0, 1)
        a = lerp(e.a0 if inner else 0.02, e.a1, 1 - power(1 - w, 1.25))
        q = at(e.u, a)
        s = flow(q)
        d = (e.a1 - a) * R
        d0 = (a - e.a0) * R if inner else 9
        g = min_(rise(d, soft), smooth(0, softTop, d0) if softTop > 0.02 else rise(d0, softTop))
        deep = thick(q) * full
        h = -sink if deep < 0 else (deep + relief * full * (s.relief - 0.5) * 2) * g
        if j == rows or inner and j == 0:
            h = -sink
        elif j == rows - 1:
            h = min_(h, 0.0006)
        p = onSkull(q, h)
        if limit:
            while h > -sink and limit(p, q):
                h -= 0.0015
                p = onSkull(q, h)
        c = tint(s.id, Obj(along=clamp(d / 0.115, 0, 1) * 0.5 if drawnBack else s.along, relief=s.relief * lerp(0.6, 1,
            g), temple=smooth(120, 70, abs_(angleOf(q))) * smooth(0.75, 0.2, q.y)))
        see = sheer * smooth(0.0085, 0.0004, deep * g) if sheer else 0
        if density < 1:
            see = max_(see, min_(0.95, 1.7 * (1 - density)) * (1 - 0.75 * s.relief) * lerp(0.35, 1, smooth(0.2, 0.8,
                q.y)))
        if see and skin:
            c = [lerp(v, skin[k], see) for k, v in enumerate(c)]
        return Obj(p=p, c=c)
    tube(b, cols, rows, fn_3)

def coil(b, opts, *_):
    """Coiled hair: an ellipsoid wound with locks, for buns, knots and hair ties."""
    at, size, axis, turns, locks, tint, seed, relief, cols, rows = fields(opts, at=undefined, size=undefined,
        axis=undefined, turns=1.1, locks=7, tint=undefined, seed=1, relief=0.16, cols=22, rows=12)
    if axis is undefined:
        axis = V(0, 0, -1)
    flow = strands(Obj(pole=V(0, 1, 0), twist=div(turns, PI), locks=locks, length=9, seed=seed))
    spin = T.Quaternion().setFromUnitVectors(V(0, 1, 0), axis.clone().normalize())
    def fn(i, j):
        t = lerp(0.03, PI - 0.03, div(j, rows))
        u = div(TAU * i, cols)
        q = V(sin(t) * cos(u), cos(t), sin(t) * sin(u))
        s = flow(q)
        r = 1 + relief * (s.relief - 0.6)
        return Obj(p=V(q.x * size[0] * r, q.y * size[2] * r, q.z * size[1] * r).applyQuaternion(spin).add(at),
            c=tint(200 + s.id, Obj(along=0.6, relief=s.relief)))
    tube(b, cols, rows, fn, Obj(flip=True))

