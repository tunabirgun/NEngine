# SPDX-License-Identifier: MIT
# Translated from src/library/vessels/forms.js. Do not edit.
"""Turned, swept and glazed forms shared by the vessel, chandelier and candle-holder catalogs.

A profile lists `[rx, y, rz, corner]` points along the outer wall, foot to lip. `rz` defaults
to `rx` (round plan) and flattens flasks; a truthy `corner` keeps a crisp edge, every other
point is rounded by a centripetal spline. All solids are closed and wound outward.
"""
import math
from ...js import (Map, Obj, RangeError, Regex, assign, at as js_at, default, div, fields, freeze_data, has, irange,
    iround, join, keys, map_keys, merge, nil, push, put, rem, replace, set_item, slice_of, take, text, truthy,
    undefined, whole)
from ...core import three as T

TAU = math.pi * 2

CORNER = 1

# Smooth tangent-continuous curve through `pts`, split at corners, at most `step` metres apart.
def splineRun(run, step, out):
    n = len(run)
    for i in range(n - 1):
        p1 = run[i]
        p2 = js_at(run, i + 1)
        p0 = js_at(run, i - 1) or [2 * p1[0] - p2[0], 2 * p1[1] - p2[1], 2 * p1[2] - p2[2]]
        p3 = js_at(run, i + 2) or [2 * p2[0] - p1[0], 2 * p2[1] - p1[1], 2 * p2[2] - p1[2]]
        def gap(a, b=undefined, *_):
            return max(1e-6, math.sqrt(math.hypot(a[0] - b[0], a[1] - b[1])))
        t01 = gap(p0, p1)
        t12 = gap(p1, p2)
        t23 = gap(p2, p3)
        count = max(1, min(14, math.ceil(div(math.hypot(p2[0] - p1[0], p2[1] - p1[1]), step))))
        for k in range(1, count + 1):
            u = div(k, count)
            point = [0, 0, 0]
            for c in range(3):
                m1 = t12 * (div(p1[c] - p0[c], t01) - div(p2[c] - p0[c], t01 + t12) + div(p2[c] - p1[c], t12))
                m2 = t12 * (div(p2[c] - p1[c], t12) - div(p3[c] - p1[c], t12 + t23) + div(p3[c] - p2[c], t23))
                a = 2 * (p1[c] - p2[c]) + m1 + m2
                b = -3 * (p1[c] - p2[c]) - 2 * m1 - m2
                put(point, c, ((a * u + b) * u + m1) * u + p1[c])
            if k == count:
                out.append([p2[0], p2[1], p2[2], 1 if js_at(run[i + 1], 3) else 0])
            else:
                out.append([max(1e-4, point[0]), point[1], max(1e-4, point[2]), 0])

def smoothProfile(points, step=undefined):
    """Dense copy of a profile, `[rx, y, rz, corner]` per point."""
    if step is undefined:
        step = 0.008
    def fn(item):
        rx, y, rz, corner = take(item, 4)
        return [rx, y, default(rz, rx), 1 if corner else 0]
    full = [fn(v) for v in points]
    out = [slice_of(full[0])]
    start = 0
    for i in range(1, len(full)):
        if js_at(full[i], 3) or i == len(full) - 1:
            splineRun(full[start:i + 1], step, out)
            start = i
    return out

def scaleProfile(points, s):
    def fn(item):
        rx, y, rz, corner = take(item, 4)
        return [rx * s, y * s, default(rz, rx) * s, 1 if corner else 0]
    return [fn(v) for v in points]

def radiiAt(profile, y, out=undefined):
    """Half-widths `[rx, rz]` of a dense profile at height `y`, written to `out`."""
    if out is undefined:
        out = [0, 0]
    last = len(profile) - 1
    if y <= profile[0][1]:
        put(out, 0, profile[0][0])
        put(out, 1, profile[0][2])
        return out
    for i in range(1, last + 1):
        b = profile[i]
        if y > b[1]:
            continue
        a = js_at(profile, i - 1)
        u = div(y - a[1], b[1] - a[1]) if b[1] - a[1] > 1e-9 else 1
        put(out, 0, a[0] + (b[0] - a[0]) * u)
        put(out, 1, a[2] + (b[2] - a[2]) * u)
        return out
    put(out, 0, profile[last][0])
    put(out, 1, profile[last][2])
    return out

def innerProfile(outer, wall, floorY):
    """Inner wall of a dense outer profile, floor to lip, offset by `wall` metres along the surface
    normal. `wall` may be a function of height. Heights always rise, as `liquidPart` expects.
    """
    at = wall if callable(wall) else (lambda *_: wall)
    n = len(outer)
    lipY = js_at(outer, n - 1)[1]
    raw = []
    for i in range(n):
        a = js_at(outer, max(0, i - 1))
        b = js_at(outer, min(n - 1, i + 1))
        len_ = got if truthy(got := math.hypot(b[0] - a[0], b[1] - a[1])) else 1
        t_2 = at(outer[i][1])
        nr = (b[1] - a[1]) / len_
        ny = -(b[0] - a[0]) / len_
        y = outer[i][1] - ny * t_2
        if y <= floorY or y >= lipY:
            continue
        raw.append([outer[i][0] - nr * t_2, y, outer[i][2] - nr * t_2])
    lip = js_at(outer, n - 1)
    t = at(lipY)
    raw.append([lip[0] - t, lipY, lip[2] - t])
    rising = []
    for p in raw:
        if p[0] < 0.0008 or p[2] < 0.0008:
            continue
        if len(rising) and p[1] <= rising[len(rising) - 1][1] + 2e-4:
            continue
        rising.append(p)
    first = rising[0]
    blend = min(0.006, first[0] * 0.5, first[2] * 0.5)
    return [[first[0] - blend, floorY, first[2] - blend], [first[0], min(first[1], floorY + blend), first[2]],
        *[p for p in rising if p[1] > floorY + blend + 2e-4]]

def finishGeometry(K, positions, uvs, indices):
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(positions, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)
    geo.computeVertexNormals()
    K.ensureOutward(geo)
    return geo

def revolveGeometry(K, path, opts=undefined):
    """Closed solid of revolution along `path`, which starts and ends on the axis or on itself.
    `warp(point, rowIndex, theta)` may move each vertex, for folded rims and lobed bowls.
    """
    segs, warp = fields(opts, segs=48, warp=None)
    positions = []
    uvs = []
    indices = []
    def onAxis(p):
        return p[0] < 1e-6
    loop = not onAxis(path[0])
    point = [0, 0, 0]
    def ring(p=undefined, row=undefined, *_):
        base = whole(len(positions) / 3)
        if onAxis(p):
            positions.extend([0, p[1], 0])
            uvs.extend([0.5, p[1]])
            return Obj(base=base, pole=True)
        for j in irange(segs):
            th = div(j, segs) * TAU
            put(point, 0, p[0] * math.sin(th))
            put(point, 1, p[1])
            put(point, 2, (js_at(p, 0) if nil(js_at(p, 2)) else js_at(p, 2)) * math.cos(th))
            if warp:
                warp(point, row, th)
            positions.extend([point[0], point[1], point[2]])
            uvs.extend([div(j, segs), p[1]])
        return Obj(base=base, pole=False)
    previous = None
    first = None
    count = len(path)

    def stitch(a, b):
        for j in irange(segs):
            k = rem(j + 1, segs)
            if a.pole and b.pole:
                return
            if a.pole:
                indices.extend([a.base, b.base + k, b.base + j])
            elif b.pole:
                indices.extend([a.base + j, a.base + k, b.base])
            else:
                indices.extend([a.base + j, a.base + k, b.base + j, a.base + k, b.base + k, b.base + j])

    for i in range(count):
        p = path[i]
        here = ring(p, i)
        if not first:
            first = here
        if previous:
            stitch(previous, here)
        # A corner starts a fresh ring, so the two faces keep their own normals.
        previous = ring(p, i) if js_at(p, 3) and i > 0 and i < count - 1 and not here.pole else here
    if loop:
        stitch(previous, first)
    return finishGeometry(K, positions, uvs, indices)

def vesselGeometry(K, outer, opts):
    """Hollow turned vessel. `recess = [radius, depth]` hollows the foot, `floorY` is the inside
    floor. Returns `{ geometry, inner }` with the inner wall as `[rx, y, rz]`, floor to lip.
    """
    wall, floorY, recess, segs, warp = fields(opts, wall=undefined, floorY=undefined, recess=None, segs=56, warp=None)
    inner = innerProfile(outer, wall, floorY)
    foot = outer[0]
    path = [[0, recess[1]], [recess[0], recess[1], recess[0] * div(foot[2], foot[0]), 1], [recess[0], foot[1],
        recess[0] * div(foot[2], foot[0]), 1], [foot[0], foot[1], foot[2], 1]] if truthy(recess) else [[0, foot[1]],
        [foot[0], foot[1], foot[2], 1]]
    for i in range(1, len(outer)):
        path.append(outer[i])
    start = len(path)
    for i in range(len(inner) - 1, -1, -1):
        path.append([inner[i][0], inner[i][1], inner[i][2], 1 if i == len(inner) - 1 else 0])
    path.append([0, floorY])
    return Obj(geometry=revolveGeometry(K, path, Obj(segs=segs, warp=(lambda p=undefined, row=undefined, th=undefined,
        *_: warp(p, row >= start, th)) if warp else None)), inner=inner)

def patchGeometry(K, profile, opts):
    """Broad glaze or gilding field laid on a dense profile: a closed skin `lift` metres proud of the
    surface and `sink` metres deep. `lower(u)` and `upper(u)` give its edges at `u` in [0, 1]
    across the arc `from`..`to` (radians, 0 faces +Z); a full turn closes on itself.
    """
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 0
    to = opts.to
    if to is undefined:
        to = TAU
    lower = opts.lower
    upper = opts.upper
    lift = opts.lift
    if lift is undefined:
        lift = 0.0005
    sink = opts.sink
    if sink is undefined:
        sink = 0.0006
    across = opts.across
    if across is undefined:
        across = 0
    along = opts.along
    if along is undefined:
        along = 0
    inside = opts.inside
    if inside is undefined:
        inside = False
    warp = opts.warp
    if warp is undefined:
        warp = None
    span = to - from_
    full = span > TAU - 1e-6
    # Finer than the body it lies on, so no facet of the body can break through.
    cols = max(across, 5, math.ceil(112 * span / TAU))
    columns = cols if full else cols + 1
    low = lower if callable(lower) else (lambda *_: lower)
    high = upper if callable(upper) else (lambda *_: upper)
    if not along:
        tall = 0
        wide = 0
        for i in irange(0, cols, last=True):
            tall = max(tall, high(i / cols) - low(i / cols))
        for p in profile:
            wide = max(wide, p[0])
        along = min(40, max(4, math.ceil(div(tall, min(0.006, 0.05 * wide)))))
    positions = []
    uvs = []
    indices = []
    side = -1 if inside else 1
    point = [0, 0, 0]
    r0 = [0, 0]
    r1 = [0, 0]
    def id(layer, i, j=undefined):
        return layer * columns * (along + 1) + (rem(i, columns) if full else i) * (along + 1) + j
    for layer in range(2):
        off = lift * side if layer == 0 else -sink * side
        for i in irange(columns):
            u = i / cols
            th = from_ + span * u
            y0 = low(u)
            y1 = max(high(u), y0 + 1e-3)
            for j in irange(0, along, last=True):
                y = y0 + div((y1 - y0) * j, along)
                radiiAt(profile, y - 0.0015, r0)
                radiiAt(profile, y + 0.0015, r1)
                slope = max(-3, min(3, (r1[0] - r0[0]) / 0.003))
                k = 1 / math.hypot(1, slope)
                rx = (r0[0] + r1[0]) / 2 + off * k
                rz = (r0[1] + r1[1]) / 2 + off * k
                put(point, 0, rx * math.sin(th))
                put(point, 1, y - off * slope * k)
                put(point, 2, rz * math.cos(th))
                if warp:
                    warp(point, False, th)
                positions.extend([point[0], point[1], point[2]])
                uvs.extend([u, div(j, along)])
    def quad(a=undefined, b=undefined, c=undefined, d=undefined, *_):
        return push(indices, a, b, c, a, c, d)
    for i in irange(cols):
        for j in irange(along):
            quad(id(0, i, j), id(0, i + 1, j), id(0, i + 1, j + 1), id(0, i, j + 1))
            quad(id(1, i, j), id(1, i, j + 1), id(1, i + 1, j + 1), id(1, i + 1, j))
        quad(id(1, i, 0), id(1, i + 1, 0), id(0, i + 1, 0), id(0, i, 0))
        quad(id(0, i, along), id(0, i + 1, along), id(1, i + 1, along), id(1, i, along))
    if not full:
        for j in irange(along):
            quad(id(1, 0, j), id(0, 0, j), id(0, 0, j + 1), id(1, 0, j + 1))
            quad(id(0, cols, j), id(1, cols, j), id(1, cols, j + 1), id(0, cols, j + 1))
    return finishGeometry(K, positions, uvs, indices)

_curve = Obj(p=T.Vector3(), t=T.Vector3(), n=T.Vector3(), b=T.Vector3(), last=T.Vector3(), q=T.Quaternion())

def sweepGeometry(K, points, opts):
    """Closed swept bar through `points` with an elliptical section: `width` across `side`, `thick`
    along the remaining normal; either may be a function of `u` in [0, 1].
    """
    width, thick, side, radial, tubular, closed = fields(opts, width=undefined, thick=undefined, side=[0, 0, 1],
        radial=10, tubular=0, closed=False)
    if thick is undefined:
        thick = width
    curve = T.CatmullRomCurve3([T.Vector3(*a) for a in points], closed, "centripetal")
    segs = tubular or max(8, len(points) * 6)
    w = width if callable(width) else (lambda *_: width)
    h = thick if callable(thick) else (lambda *_: thick)
    positions = []
    uvs = []
    indices = []
    p, t, n, b, last, q = _curve.p, _curve.t, _curve.n, _curve.b, _curve.last, _curve.q
    rings = segs if closed else segs + 1
    for i in irange(rings):
        u = i / segs
        curve.getPointAt(u, p)
        curve.getTangentAt(u, t).normalize()
        if i == 0 or closed:
            b.set(side[0], side[1], side[2])
            b.addScaledVector(t, -b.dot(t))
            if b.lengthSq() < 1e-6:
                b.set(t.y, t.z, t.x).addScaledVector(t, -(t.y * t.x + t.z * t.y + t.x * t.z))
        else:
            b.applyQuaternion(q.setFromUnitVectors(last, t))
            b.addScaledVector(t, -b.dot(t))
        b.normalize()
        n.crossVectors(b, t)
        last.copy(t)
        for j in irange(radial):
            a = div(j, radial) * TAU
            cw = math.cos(a) * w(u) * 0.5
            sh = math.sin(a) * h(u) * 0.5
            positions.extend([p.x + b.x * cw + n.x * sh, p.y + b.y * cw + n.y * sh, p.z + b.z * cw + n.z * sh])
            uvs.extend([div(j, radial), u])
    rows = segs if closed else segs
    for i in irange(rows):
        i1 = rem(i + 1, rings)
        for j in irange(radial):
            k = rem(j + 1, radial)
            indices.extend([i * radial + j, i * radial + k, i1 * radial + k, i * radial + j, i1 * radial + k,
                i1 * radial + j])
    if not closed:
        for row, u in [[0, 0], [segs, 1]]:
            pole = whole(len(positions) / 3)
            curve.getPointAt(u, p)
            positions.extend([p.x, p.y, p.z])
            uvs.extend([0.5, u])
            for j in irange(radial):
                k = rem(j + 1, radial)
                if row == 0:
                    indices.extend([pole, k, j])
                else:
                    indices.extend([pole, row * radial + j, row * radial + k])
    return finishGeometry(K, positions, uvs, indices)

_m = T.Matrix4()
_q = T.Quaternion()
_e = T.Euler()
_v = T.Vector3()
_s = T.Vector3()

def placed(x=undefined, y=undefined, z=undefined, rx=undefined, ry=undefined, rz=undefined, s=undefined,
        order=undefined):
    """Matrix from a position, XYZ Euler angles and a scale (number or triple)."""
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    if rx is undefined:
        rx = 0
    if ry is undefined:
        ry = 0
    if rz is undefined:
        rz = 0
    if s is undefined:
        s = 1
    if order is undefined:
        order = "XYZ"
    k = s if isinstance(s, list) else [s, s, s]
    return T.Matrix4().compose(_v.set(x, y, z), _q.setFromEuler(_e.set(rx, ry, rz, order)), _s.set(k[0], k[1], k[2]))

def createCollector(K, parent, name=undefined):
    """Collects many small closed solids and emits one mesh per part and material, so a fixture of
    a hundred pieces costs a handful of draw calls. `part` names feed the body rules.
    """
    buckets = Map()
    def add(part=undefined, material=undefined, geometry=undefined, matrix=undefined, *_):
        if matrix is undefined:
            matrix = None
        geo = geometry.clone() if truthy(geometry.index) else geometry.clone().setIndex([*map_keys([undefined]
            * int(geometry.attributes.position.count))])
        for key_2 in keys(geo.attributes):
            if not key_2 in ("position", "normal", "uv",):
                geo.deleteAttribute(key_2)
        geo.clearGroups()
        if matrix:
            geo.applyMatrix4(matrix)
        key = f"{text(part)}|{text(material.uuid)}"
        if not buckets.has(key):
            buckets.set(key, Obj(part=part, material=material, list=[]))
        buckets.get(key).list.append(geo)
        return own
    def around(part, material=undefined, geometry=undefined, count=undefined, matrix=undefined, phase=undefined, *_):
        if matrix is undefined:
            matrix = None
        if phase is undefined:
            phase = 0
        for i in irange(count):
            _m.makeRotationY(phase + div(i, count) * TAU)
            if matrix:
                _m.multiply(matrix)
            own.add(part, material, geometry, _m)
        return own
    def flush(flags=undefined, *_):
        if flags is undefined:
            flags = None
        out = Obj()
        for item in buckets.values():
            part, material, list_ = item.part, item.material, item.list
            geo = list_[0] if len(list_) == 1 else T.mergeGeometries(list_, False)
            mesh = K.solid(K.mesh(parent, geo, material))
            mesh.name = f"{text(name)}.{text(part)}"
            if flags:
                assign(mesh.userData, flags)
            (js_at(out, part) or set_item(out, part, [])).append(mesh)
        buckets.clear()
        return out
    return (own := Obj(add=add, 
# Adds `count` copies turned about +Y, each through `matrix` first.
around=around, flush=flush))

def turnedGeometry(K, points, segs=24, step=0.012):
    """Turned solid from a radius-height list that starts and ends on the axis."""
    return revolveGeometry(K, solidPath(points, step), Obj(segs=segs))

def solidPath(points, step):
    body = [p for p in points if p[0] > 1e-6]
    dense = smoothProfile(body, step)
    path = [[p[0], p[1], p[2], 1] if i == 0 or i == len(dense) - 1 else p for i, p in enumerate(dense)]
    return [[0, points[0][1]], *path, [0, points[len(points) - 1][1]]]

def beadGeometry(rx, ry=undefined, rz=undefined, detail=12):
    """One round bead, faceted when `detail` is low."""
    if ry is undefined:
        ry = rx
    if rz is undefined:
        rz = rx
    geo = T.SphereGeometry(1, detail, max(4, iround(detail * 0.7)))
    geo.scale(rx, ry, rz)
    return geo

# ── Finishes ─────────────────────────────────────────────────────────────────
# Restrained surface colours. `gloss` is a clear glaze coat over the body; `iris` adds a
# thin-film sheen. Every colour leans toward the theme's lit neutral, so a theme recolours them.
FINISHES = freeze_data(Obj(terracotta=Obj(color="#A8704E", roughness=0.84), terracotta_pale=Obj(color="#B98E6C",
    roughness=0.86), attic_clay=Obj(color="#B1663A", roughness=0.5), attic_black=Obj(color="#1C1917", roughness=0.34,
    gloss=0.35), celadon=Obj(color="#8EA899", roughness=0.4, gloss=0.9), celadon_grey=Obj(color="#8C9C8F",
    roughness=0.42, gloss=0.8), porcelain_white=Obj(color="#D3D4CC", roughness=0.4, gloss=0.9),
    cobalt=Obj(color="#2F4870", roughness=0.4, gloss=0.9), turquoise=Obj(color="#4B8788", roughness=0.4, gloss=0.85),
    tin_white=Obj(color="#CFC6B2", roughness=0.46, gloss=0.7), ochre=Obj(color="#B07C38", roughness=0.46, gloss=0.7),
    basalt=Obj(color="#272421", roughness=0.62), red_stoneware=Obj(color="#84422F", roughness=0.5, gloss=0.4),
    grey_glaze=Obj(color="#B9B2A4", roughness=0.48, gloss=0.55), pitted_white=Obj(color="#C9C4B7", roughness=0.82),
    slip_white=Obj(color="#B5AB99", roughness=0.88), latticino_white=Obj(color="#D6D4CC", roughness=0.4, gloss=0.6),
    oxide=Obj(color="#4C4238", roughness=0.9), cameo_amber=Obj(color="#8E3F1F", roughness=0.34, gloss=0.6,
    emissive=0.05), cameo_dark=Obj(color="#21100C", roughness=0.42, gloss=0.4), favrile=Obj(color="#7C8A4C",
    roughness=0.26, metalness=0.55, gloss=0.5, iris=1), favrile_feather=Obj(color="#8A5E7E", roughness=0.24,
    metalness=0.6, gloss=0.5, iris=1), latten=Obj(color="#B28C4B", roughness=0.34, metalness=0.72),
    gilt=Obj(color="#C39A54", roughness=0.3, metalness=0.78), copper_dark=Obj(color="#6E5238", roughness=0.5,
    metalness=0.6), black_iron=Obj(color="#2B2826", roughness=0.62, metalness=0.5), silver_plate=Obj(color="#C6C2B9",
    roughness=0.27, metalness=0.8), bronze_paint=Obj(color="#4A3B2B", roughness=0.5, metalness=0.3),
    enamel_green=Obj(color="#34463C", roughness=0.4, gloss=0.6), enamel_white=Obj(color="#D8D5CB", roughness=0.42,
    gloss=0.5), white_metal=Obj(color="#C9C6BE", roughness=0.5, metalness=0.1)))

caches = Map()

def cached(K, key, build=undefined):
    store = caches.get(K)
    if not store:
        caches.set(K, (store := Map()))
    material = store.get(key)
    if not material:
        material = build()
        material.name = key
        store.set(key, material)
    return material

def finish(K=undefined, key=undefined, *_):
    """One shared material per atelier for a `FINISHES` key."""
    spec = js_at(FINISHES, key)
    if not spec:
        raise RangeError(f"finish: unknown finish \"{text(key)}\" (expected {join(keys(FINISHES), ", ")})")
    def fn():
        color = K.blend(spec.color, K.palette.ash, 0.08)
        common = Obj(color=color, roughness=spec.roughness, metalness=default(spec.metalness, 0.02))
        if not spec.gloss and not spec.iris:
            return T.MeshStandardMaterial(common)
        material = T.MeshPhysicalMaterial(merge(common, Obj(clearcoat=default(spec.gloss, 0), clearcoatRoughness=0.16),
            Obj(emissive=color, emissiveIntensity=spec.emissive) if spec.emissive else Obj(), Obj(iridescence=spec.iris,
            iridescenceIOR=1.55) if spec.iris else Obj()))
        if spec.iris:
            # The range property was split in two in later three.js releases.
            if has(material, "iridescenceThicknessMaximum"):
                assign(material, Obj(iridescenceThicknessMinimum=240, iridescenceThicknessMaximum=420))
            else:
                material.iridescenceThicknessRange = [240, 420]
        return material
    return cached(K, f"finish.{text(key)}", fn)

# Glass seen edge-on passes through far more material than glass seen face-on, so its rim
# carries the drawing. The term scales with the light that reaches it and stays dark in the dark.
RIM_GLSL = "\n  float nxRim = 1.0 - abs(dot(normalize(vViewPosition), normal));\n  float nxEdge = nxRim * nxRim * nxRim * nxRim;\n  diffuseColor.a = mix(diffuseColor.a, uRimAlpha, nxEdge);\n"

# A highlight is reflected light, so it must not fade with the see-through body; the little the
# body itself scatters fades with it and levels off under a lamp close by, or clear glass would
# turn into painted wood.
GLINT_GLSL = "\n  vec3 nxGlint = totalSpecular + clearcoatSpecularDirect;\n  float nxBody = diffuseColor.a;\n  diffuseColor.a = max(nxBody, clamp(max(nxGlint.r, max(nxGlint.g, nxGlint.b)), 0.0, 1.0));\n  vec3 nxScatter = max(outgoingLight - nxGlint, vec3(0.0));\n  nxScatter /= 1.0 + 1.6 * max(0.0, max(nxScatter.r, max(nxScatter.g, nxScatter.b)) - 0.35);\n  outgoingLight = nxGlint + nxScatter * (nxBody / max(diffuseColor.a, 1e-3));\n"

def glassSkin(K, mesh):
    """Depth-only twin of a glass mesh. The walls of a glass body blend over each other, so they
    cannot write depth themselves; the twin does it afterwards and gives glass the same drawn
    contour as every other object.
    """
    veil = cached(K, "glass.depth", lambda: T.MeshBasicMaterial(Obj(colorWrite=False, depthWrite=True,
        transparent=True)))
    skin = K.mesh(mesh.parent, mesh.geometry, veil)
    skin.name = f"{text(replace(mesh.name, Regex("\\.[^.]*$"), ""))}.skin"
    skin.renderOrder = mesh.renderOrder + 1
    assign(skin.userData, Obj(nxSolid=True, nxNoCollide=True, nxNoShadow=True, nxNoOcclude=True, nxNoBake=True))
    return skin

def glass(K, opts=undefined, *_):
    """Blown or cut glass that reads against a dark ground: thin and clear face-on, dense at the
    rim. `cut` keeps flat facets. Contents drawn before it stay visible, unlike with
    the refracting `opticalGlass`, which samples only opaque objects.
    """
    tint, body, rim, roughness, cut, name, glow = fields(opts, tint="#DDE3DF", body=0.05, rim=0.8, roughness=0.06,
        cut=False, name="clear", glow=None)
    def fn():
        color = K.blend(tint, K.palette.ink, 0.12)
        material = T.MeshPhysicalMaterial(merge(Obj(color=color, roughness=roughness, metalness=0, transparent=True,
            opacity=body, ior=1.52, clearcoat=1, clearcoatRoughness=0.05, flatShading=cut, depthWrite=False,
            side=T.FrontSide), Obj(emissive=T.Color(glow), emissiveIntensity=0) if glow else Obj()))
        def onBeforeCompile(shader=undefined, *_):
            shader.uniforms.uRimAlpha = Obj(value=rim)
            shader.fragmentShader = replace(replace(replace(shader.fragmentShader, "void main() {",
                "uniform float uRimAlpha;\nvoid main() {"), "#include <normal_fragment_maps>",
                f"#include <normal_fragment_maps>\n{RIM_GLSL}"), "#include <opaque_fragment>",
                f"{GLINT_GLSL}\n#include <opaque_fragment>")
        material.onBeforeCompile = onBeforeCompile
        material.customProgramCacheKey = lambda *_: "nengine.rimGlass"
        return material
    return cached(K, f"glass.{name}", fn)

