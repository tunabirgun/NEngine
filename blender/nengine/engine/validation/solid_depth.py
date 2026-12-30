# SPDX-License-Identifier: MIT
# Translated from src/validation/solid_depth.js. Do not edit.
"""NEngine Closed-Surface Depth Kernel (Pure CPU, Zero Per-Frame Allocation)

Measures whether a world-space point lies inside a drawn triangle mesh and, if so, how deep it
sits below the nearest real face (along with the shortest exit point on that face).

  - Equal vertex positions are welded once on build; open rims are closed with centroid fans
    whose cap triangles count for inside/outside parity but never as the way out.
  - Inside/outside is counted along rays (`wallsLeft - wallsEntered >= 1`), requiring three
    clean non-grazing rays to agree. Any ray that hits an edge, a vertex, or a face at a
    grazing angle (`|n . d| < 0.015`, ~0.86 deg) is skipped in favour of the next ray in a
    9-direction pool, with exact generalized solid-angle winding as a last-resort fallback.
    This prevents false alarms on pressed cloth surfaces 0.4 mm apart and on folded garments.
  - A median-split BVH is built once per solid and refitted in place when vertices or world
    transforms change, with zero heap allocations per frame.
"""
import math
from ..js import (Float64Array, Int32Array, Map, Obj, Uint8Array, at, default, div, fields, fill, freeze_data, get, i32,
    irange, iround, is_finite, is_nan, length, max_, max_pair, min_, min_pair, nil, pop, push, set_item, slice_of, sort,
    truthy, undefined, whole)
WELD_GRID = 2e6  # 0.5 micrometre weld grid for coincident corners
GRAZE_COS = 0.015  # ~0.86 deg: reject grazing hits on nearly parallel pressed surfaces
EDGE_EPS = 1e-6  # barycentric margin for ambiguous edge/vertex crossings
T_EPS = 1e-7  # metres: hit right on the query point
AREA2_MIN = 1e-14  # skip zero-area sliver triangles (e.g. clamped cloth creases)
REQUIRED_CLEAN_RAYS = 3

# Nine deterministic unit rays distributed across all octants (no three coplanar).
def fn(d):
    l = math.hypot(d[0], d[1], d[2])
    return Float64Array([div(d[0], l), div(d[1], l), div(d[2], l)])
RAYS = freeze_data([fn(v) for v in [[0.5377, 0.7071, 0.4594], [-0.6312, 0.2217, 0.7433], [0.1931, -0.8117, 0.5512],
    [-0.4183, -0.5872, -0.6929], [0.7891, -0.3418, -0.5103], [-0.2741, 0.8623, -0.4258], [0.8924, 0.1637, -0.4205],
    [-0.7453, -0.5189, 0.4186], [0.1429, 0.4712, -0.8704]]])

# Module-scoped scratch buffers (pure CPU, single-threaded JS, zero GC in hot loops).
_stack = Int32Array(256)
_closest = Float64Array(3)
_hit = Obj(d2=math.inf, t=-1, x=0, y=0, z=0)
_instMat = Float64Array(16)
_combMat = Float64Array(16)

def mulMat4(a, b, out):
    a00 = a[0]
    a01 = a[4]
    a02 = a[8]
    a03 = a[12]
    a10 = a[1]
    a11 = a[5]
    a12 = a[9]
    a13 = a[13]
    a20 = a[2]
    a21 = a[6]
    a22 = a[10]
    a23 = a[14]
    a30 = a[3]
    a31 = a[7]
    a32 = a[11]
    a33 = a[15]
    b00 = b[0]
    b01 = b[4]
    b02 = b[8]
    b03 = b[12]
    b10 = b[1]
    b11 = b[5]
    b12 = b[9]
    b13 = b[13]
    b20 = b[2]
    b21 = b[6]
    b22 = b[10]
    b23 = b[14]
    b30 = b[3]
    b31 = b[7]
    b32 = b[11]
    b33 = b[15]
    out[0] = a00 * b00 + a01 * b10 + a02 * b20 + a03 * b30
    out[1] = a10 * b00 + a11 * b10 + a12 * b20 + a13 * b30
    out[2] = a20 * b00 + a21 * b10 + a22 * b20 + a23 * b30
    out[3] = a30 * b00 + a31 * b10 + a32 * b20 + a33 * b30
    out[4] = a00 * b01 + a01 * b11 + a02 * b21 + a03 * b31
    out[5] = a10 * b01 + a11 * b11 + a12 * b21 + a13 * b31
    out[6] = a20 * b01 + a21 * b11 + a22 * b21 + a23 * b31
    out[7] = a30 * b01 + a31 * b11 + a32 * b21 + a33 * b31
    out[8] = a00 * b02 + a01 * b12 + a02 * b22 + a03 * b32
    out[9] = a10 * b02 + a11 * b12 + a12 * b22 + a13 * b32
    out[10] = a20 * b02 + a21 * b12 + a22 * b22 + a23 * b32
    out[11] = a30 * b02 + a31 * b12 + a32 * b22 + a33 * b32
    out[12] = a00 * b03 + a01 * b13 + a02 * b23 + a03 * b33
    out[13] = a10 * b03 + a11 * b13 + a12 * b23 + a13 * b33
    out[14] = a20 * b03 + a21 * b13 + a22 * b23 + a23 * b33
    out[15] = a30 * b03 + a31 * b13 + a32 * b23 + a33 * b33
    return out

def geometryIndex(geometry):
    """Reads triangle vertex indices from a BufferGeometry (indexed or non-indexed)."""
    if truthy(geometry.index):
        return list(geometry.index.array)
    count = geometry.attributes.position.count
    out = [undefined] * int(count)
    for i in irange(count):
        out[i] = i
    return out

def outerWallIndex(geometry):
    """Extracts only the outer wall of a double-walled one-piece garment mesh.
    In `clothing.js`, outer-wall corners occupy `[0, count / 2)` and inner-wall corners `[count / 2, count)`.
    """
    half = whole(geometry.attributes.position.count / 2)
    raw = get(geometry.index, "array")
    n = len(raw) if truthy(raw) else geometry.attributes.position.count
    out = []
    for t in irange(0, n, 3):
        a = at(raw, t) if truthy(raw) else t
        b = at(raw, t + 1) if truthy(raw) else t + 1
        c = at(raw, t + 2) if truthy(raw) else t + 2
        if a < half and b < half and c < half:
            out.extend([a, b, c])
    return out

EDGE_STRIDE = 2097152  # 2^21: packs two vertex IDs into an exact IEEE-754 integer (< 2^53)

def posKey(arr, stride, i):
    k = i * stride
    return f"{iround(arr[k] * WELD_GRID)},{iround(arr[k + 1] * WELD_GRID)},{iround(arr[k + 2] * WELD_GRID)}"

def weldReferenced(pos, index):
    """Welds only the vertex indices referenced in `index`, returning `{ weldOf, srcList }`."""
    n0 = pos.count
    arr = pos.array
    stride = pos.itemSize
    weldOf = fill(Int32Array(n0), -1)
    keyMap = Map()
    srcList = []
    for i in range(len(index)):
        v = index[i]
        if v >= n0 or weldOf[v] >= 0:
            continue
        key = posKey(arr, stride, v)
        id = keyMap.get(key)
        if id is undefined:
            id = len(srcList)
            keyMap.set(key, id)
            srcList.append(v)
        weldOf[v] = id
    return Obj(weldOf=weldOf, srcList=srcList)

def closeOpenRims(mesh, index, prewelded=None):
    """Closes open boundary loops of a triangle index list with centroid fans.
    Returns `{ index, extra, caps, openEdges }`, where each entry of `extra` is the ring of source
    vertex indices whose mean forms that cap's centre, and the last `caps` triangles are cap faces.
    """
    pos = mesh.geometry.attributes.position
    src = weldReferenced(pos, index) if nil(prewelded) else prewelded
    weldOf, srcList = src.weldOf, src.srcList
    directed = Map()
    for t in range(0, len(index), 3):
        v0 = index[t]
        v1 = at(index, t + 1)
        v2 = at(index, t + 2)
        w0 = weldOf[v0]
        w1 = weldOf[v1]
        w2 = weldOf[v2]
        if w0 == w1 or w1 == w2 or w2 == w0:
            continue
        vs = [v0, v1, v2]
        ws = [w0, w1, w2]
        for c in range(3):
            a = ws[c]
            b = ws[(c + 1) % 3]
            rev = b * EDGE_STRIDE + a
            revList = directed.get(rev)
            if truthy(revList) and len(revList):
                pop(revList)
                if not len(revList):
                    directed.delete(rev)
            else:
                fwd = a * EDGE_STRIDE + b
                list_ = directed.get(fwd)
                if not truthy(list_):
                    directed.set(fwd, (list_ := []))
                push(list_, [vs[c], vs[(c + 1) % 3], a, b])
    if not truthy(directed.size):
        return Obj(index=slice_of(index), extra=[], caps=0, openEdges=0, weldOf=weldOf, srcList=srcList)

    outgoing = Map()
    openEdges = 0
    for list_ in directed.values():
        for i in range(len(list_)):
            edge = list_[i]
            openEdges += 1
            bucket = outgoing.get(edge[2])
            if not truthy(bucket):
                outgoing.set(edge[2], (bucket := []))
            push(bucket, edge)

    out = slice_of(index)
    extra = []
    caps = 0
    while truthy(outgoing.size):
        startKey = next(iter(outgoing.keys()), undefined)
        loop = []
        cur = startKey
        while outgoing.has(cur):
            bucket = outgoing.get(cur)
            edge = pop(bucket)
            if not len(bucket):
                outgoing.delete(cur)
            loop.append(edge)
            cur = edge[3]
            if cur == startKey:
                break
        if len(loop) < 3:
            continue
        midIndex = pos.count + len(extra)
        extra.append([e[0] for e in loop])
        for i in range(len(loop)):
            # Reverse boundary edge orientation so cap fan normals point outward.
            push(out, loop[i][1], loop[i][0], midIndex)
            caps += 1
    return Obj(index=out, extra=extra, caps=caps, openEdges=openEdges, weldOf=weldOf, srcList=srcList)

def closestPointOnTri(p, a, b, c, x, y, z):
    """Closest point on triangle (a, b, c) to (x, y, z) (Ericson, Real-Time Collision Detection 5.1.5)."""
    ax = p[a]
    ay = at(p, a + 1)
    az = at(p, a + 2)
    bx = p[b]
    by = at(p, b + 1)
    bz = at(p, b + 2)
    cx = p[c]
    cy = at(p, c + 1)
    cz = at(p, c + 2)
    abx = bx - ax
    aby = by - ay
    abz = bz - az
    acx = cx - ax
    acy = cy - ay
    acz = cz - az
    apx = x - ax
    apy = y - ay
    apz = z - az
    d1 = abx * apx + aby * apy + abz * apz
    d2 = acx * apx + acy * apy + acz * apz
    if d1 <= 0 and d2 <= 0:
        _closest[0] = ax
        _closest[1] = ay
        _closest[2] = az
        return
    bpx = x - bx
    bpy = y - by
    bpz = z - bz
    d3 = abx * bpx + aby * bpy + abz * bpz
    d4 = acx * bpx + acy * bpy + acz * bpz
    if d3 >= 0 and d4 <= d3:
        _closest[0] = bx
        _closest[1] = by
        _closest[2] = bz
        return
    vc = d1 * d4 - d3 * d2
    if vc <= 0 and d1 >= 0 and d3 <= 0:
        v_2 = d1 / (got if truthy(got := d1 - d3) else 1)
        _closest[0] = ax + v_2 * abx
        _closest[1] = ay + v_2 * aby
        _closest[2] = az + v_2 * abz
        return
    cpx = x - cx
    cpy = y - cy
    cpz = z - cz
    d5 = abx * cpx + aby * cpy + abz * cpz
    d6 = acx * cpx + acy * cpy + acz * cpz
    if d6 >= 0 and d5 <= d6:
        _closest[0] = cx
        _closest[1] = cy
        _closest[2] = cz
        return
    vb = d5 * d2 - d1 * d6
    if vb <= 0 and d2 >= 0 and d6 <= 0:
        w_2 = d2 / (got_2 if truthy(got_2 := d2 - d6) else 1)
        _closest[0] = ax + w_2 * acx
        _closest[1] = ay + w_2 * acy
        _closest[2] = az + w_2 * acz
        return
    va = d3 * d6 - d5 * d4
    if va <= 0 and d4 - d3 >= 0 and d5 - d6 >= 0:
        w_2 = (d4 - d3) / (got_3 if truthy(got_3 := d4 - d3 + (d5 - d6)) else 1)
        _closest[0] = bx + w_2 * (cx - bx)
        _closest[1] = by + w_2 * (cy - by)
        _closest[2] = bz + w_2 * (cz - bz)
        return
    denom = 1 / (got_4 if truthy(got_4 := va + vb + vc) else 1)
    v = vb * denom
    w = vc * denom
    _closest[0] = ax + abx * v + acx * w
    _closest[1] = ay + aby * v + acy * w
    _closest[2] = az + abz * v + acz * w

def boxDistSq(bb, node, x, y, z):
    o = 6 * node
    dx = bb[o] - x if x < bb[o] else x - bb[o + 3] if x > bb[o + 3] else 0
    dy = bb[o + 1] - y if y < bb[o + 1] else y - bb[o + 4] if y > bb[o + 4] else 0
    dz = bb[o + 2] - z if z < bb[o + 2] else z - bb[o + 5] if z > bb[o + 5] else 0
    return dx * dx + dy * dy + dz * dz

def nearestRealFace(solid, x, y, z, over):
    """Nearest non-cap triangle to `(x, y, z)`. Returns false early as soon as any real face lies
    within `over` metres, because the true depth cannot then exceed `over`.
    """
    bb, na, nb, nr, order, tri, p, cap = solid.bb, solid.na, solid.nb, solid.nr, solid.order, solid.tri, solid.p, solid.cap
    over2 = over * over if over > 0 else 0
    _hit.d2 = math.inf
    _hit.t = -1
    top = 0
    _stack[(top := top + 1) - 1] = 0
    while top > 0:
        node = _stack[(top := top - 1)]
        if boxDistSq(bb, node, x, y, z) >= _hit.d2:
            continue
        right = nr[node]
        if right < 0:
            i = na[node]
            end = nb[node]
            while i < end:
                t = order[i]
                if at(cap, t):
                    i += 1
                    continue
                closestPointOnTri(p, 3 * tri[3 * t], 3 * tri[3 * t + 1], 3 * tri[3 * t + 2], x, y, z)
                dx = _closest[0] - x
                dy = _closest[1] - y
                dz = _closest[2] - z
                d2 = dx * dx + dy * dy + dz * dz
                if d2 <= over2:
                    return False
                if d2 < _hit.d2:
                    _hit.d2 = d2
                    _hit.t = t
                    _hit.x = _closest[0]
                    _hit.y = _closest[1]
                    _hit.z = _closest[2]
                i += 1
            continue
        left = node + 1
        dl = boxDistSq(bb, left, x, y, z)
        dr = boxDistSq(bb, right, x, y, z)
        if dl < dr:
            if dr < _hit.d2:
                _stack[(top := top + 1) - 1] = right
            if dl < _hit.d2:
                _stack[(top := top + 1) - 1] = left
        else:
            if dl < _hit.d2:
                _stack[(top := top + 1) - 1] = left
            if dr < _hit.d2:
                _stack[(top := top + 1) - 1] = right
    return _hit.t >= 0

def castWalls(solid, x, y, z, dir):
    """Net signed crossings (`wallsLeft - wallsEntered`) along ray `dir` from `(x, y, z)`.
    Returns `NaN` if the ray grazes a triangle (`|n . d| < GRAZE_COS`), passes within `EDGE_EPS`
    of a triangle edge or vertex, or hits a face within `T_EPS` of the origin.
    """
    bb, na, nb, nr, order, tri, p, fn, fa = solid.bb, solid.na, solid.nb, solid.nr, solid.order, solid.tri, solid.p, solid.fn, solid.fa
    dx = dir[0]
    dy = dir[1]
    dz = dir[2]
    ix = div(1, dx)
    iy = div(1, dy)
    iz = div(1, dz)
    top = 0
    net = 0
    _stack[(top := top + 1) - 1] = 0
    while top > 0:
        node = _stack[(top := top - 1)]
        o = 6 * node
        x1 = (bb[o] - 1e-9 - x) * ix
        x2 = (bb[o + 3] + 1e-9 - x) * ix
        y1 = (bb[o + 1] - 1e-9 - y) * iy
        y2 = (bb[o + 4] + 1e-9 - y) * iy
        z1 = (bb[o + 2] - 1e-9 - z) * iz
        z2 = (bb[o + 5] + 1e-9 - z) * iz
        lo = max_(min_pair(x1, x2), min_pair(y1, y2), min_pair(z1, z2), 0)
        hi = min_(max_pair(x1, x2), max_pair(y1, y2), max_pair(z1, z2))
        if lo > hi:
            continue
        right = nr[node]
        if right >= 0:
            _stack[(top := top + 1) - 1] = right
            _stack[(top := top + 1) - 1] = node + 1
            continue
        i = na[node]
        end = nb[node]
        while i < end:
            t = order[i]
            area2 = fa[t]
            if area2 < AREA2_MIN:
                i += 1
                continue
            a = int(3 * tri[3 * t])
            b = int(3 * tri[3 * t + 1])
            c = int(3 * tri[3 * t + 2])
            ax = p[a]
            ay = p[int(a + 1)]
            az = p[int(a + 2)]
            e1x = p[b] - ax
            e1y = p[int(b + 1)] - ay
            e1z = p[int(b + 2)] - az
            e2x = p[c] - ax
            e2y = p[int(c + 1)] - ay
            e2z = p[int(c + 2)] - az
            px = dy * e2z - dz * e2y
            py = dz * e2x - dx * e2z
            pz = dx * e2y - dy * e2x
            det = e1x * px + e1y * py + e1z * pz
            cosTheta = div(-det, area2)
            if abs(det) < 1e-15:
                planeDist = abs((x - ax) * fn[3 * t] + (y - ay) * fn[3 * t + 1] + (z - az) * fn[3 * t + 2])
                if planeDist < 1e-5:
                    return math.nan
                i += 1
                continue
            invDet = div(1, det)
            tx = x - ax
            ty = y - ay
            tz = z - az
            u = (tx * px + ty * py + tz * pz) * invDet
            if u < -EDGE_EPS or u > 1 + EDGE_EPS:
                i += 1
                continue
            qx = ty * e1z - tz * e1y
            qy = tz * e1x - tx * e1z
            qz = tx * e1y - ty * e1x
            v = (dx * qx + dy * qy + dz * qz) * invDet
            if v < -EDGE_EPS or u + v > 1 + EDGE_EPS:
                i += 1
                continue
            dist = (e2x * qx + e2y * qy + e2z * qz) * invDet
            if dist < -T_EPS:
                i += 1
                continue
            if abs(cosTheta) < GRAZE_COS or dist < T_EPS or u < EDGE_EPS or v < EDGE_EPS or u + v > 1 - EDGE_EPS:
                return math.nan
            net += 1 if cosTheta > 0 else -1
            i += 1
    return net * solid.sign

def exactWinding(solid, x, y, z):
    """Exact generalized solid-angle winding fallback (Van Oosterom & Strackee) when all rays graze."""
    w = 0
    p, tri, nt = solid.p, solid.tri, solid.nt
    for t in irange(nt):
        ia = int(3 * tri[3 * t])
        ib = int(3 * tri[3 * t + 1])
        ic = int(3 * tri[3 * t + 2])
        ax = p[ia] - x
        ay = p[int(ia + 1)] - y
        az = p[int(ia + 2)] - z
        bx = p[ib] - x
        by = p[int(ib + 1)] - y
        bz = p[int(ib + 2)] - z
        cx = p[ic] - x
        cy = p[int(ic + 1)] - y
        cz = p[int(ic + 2)] - z
        la = math.hypot(ax, ay, az)
        lb = math.hypot(bx, by, bz)
        lc = math.hypot(cx, cy, cz)
        if la < 1e-12 or lb < 1e-12 or lc < 1e-12:
            continue
        det = ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)
        denom = la * lb * lc + (ax * bx + ay * by + az * bz) * lc + (bx * cx + by * cy + bz * cz) * la + (cx * ax + cy
            * ay + cz * az) * lb
        w += 2 * math.atan2(det, denom)
    return w * solid.sign / (4 * math.pi)

def depthAtXYZ(solid, x, y, z, over=undefined, out=None):
    """Depth of world-space point `(x, y, z)` inside `solid` in metres; returns `0` if outside or not
    deeper than `over`. When inside and deeper than `over`, writes nearest real-face point into `out`
    (if provided) as `{ x, y, z, t }`.
    """
    if over is undefined:
        over = 0
    if not solid.nt:
        return 0
    if not solid.loaded:
        solid.load()
    b = solid.box
    if x <= b[0] or y <= b[1] or z <= b[2] or x >= b[3] or y >= b[4] or z >= b[5]:
        return 0
    if solid.fit < 0:
        solid.refit()

    # Fast reject on the first clean non-grazing ray.
    rayIndex = 0
    cleanCount = 0
    while rayIndex < len(RAYS):
        net = castWalls(solid, x, y, z, RAYS[(rayIndex := rayIndex + 1) - 1])
        if is_nan(net):
            continue
        cleanCount += 1
        if net < 1:
            return 0
        break

    # Fallback if every single ray grazed (e.g. point right on a degenerate crease).
    if cleanCount == 0:
        if exactWinding(solid, x, y, z) <= 0.5:
            return 0
        if not nearestRealFace(solid, x, y, z, over):
            return 0
        d_2 = math.sqrt(_hit.d2)
        if out:
            out.x = _hit.x
            out.y = _hit.y
            out.z = _hit.z
            out.t = _hit.t
        return d_2

    # Compute nearest real face (early-outs if depth <= over before paying for rays 2 and 3).
    if not nearestRealFace(solid, x, y, z, over):
        return 0
    d = math.sqrt(_hit.d2)
    if d <= over:
        return 0

    # Confirm with a second and third clean ray.
    while cleanCount < REQUIRED_CLEAN_RAYS and rayIndex < len(RAYS):
        net = castWalls(solid, x, y, z, RAYS[(rayIndex := rayIndex + 1) - 1])
        if is_nan(net):
            continue
        cleanCount += 1
        if net < 1:
            return 0
    if cleanCount < REQUIRED_CLEAN_RAYS and exactWinding(solid, x, y, z) <= 0.5:
        return 0

    if out:
        out.x = _hit.x
        out.y = _hit.y
        out.z = _hit.z
        out.t = _hit.t
    return d

def createSolid_js(mesh, options=undefined):
    """Creates a closed-surface solid backed by a Three.js mesh.

    @param {object} mesh - Three.js Mesh with a `position` BufferAttribute
    @param {object} [options]
    @param {number[]} [options.index] - Custom triangle vertex indices (defaults to full geometry or outer wall)
    @param {boolean} [options.outerOnly=false] - Use only the outer wall (first half of corners) of double-walled cloth
    @param {boolean} [options.closeRims=true] - Close open boundary loops with centroid cap fans
    @param {number} [options.space=0.012] - Max spacing in metres between surface samples
    @param {string|null} [options.tag=null] - Label for reporting
    @param {boolean} [options.open=false] - Marker for thin/open sheets
    @param {number} [options.maxSubdiv=160] - Cap on per-edge sample subdivisions
    """
    if options is undefined:
        options = Obj()
    givenIndex, outerOnly, closeRims, space, tag, open, maxSubdiv, instanceIndex = fields(options, index=None,
        outerOnly=False, closeRims=True, space=0.012, tag=None, open=False, maxSubdiv=160, instanceIndex=-1)

    pos = mesh.geometry.attributes.position
    n0 = pos.count
    baseIndex = (outerWallIndex(mesh.geometry) if outerOnly
        else geometryIndex(mesh.geometry)) if nil(givenIndex) else givenIndex
    pre = weldReferenced(pos, baseIndex)
    closed = closeOpenRims(mesh, baseIndex, pre) if closeRims else Obj(index=baseIndex, extra=[], caps=0, openEdges=0,
        weldOf=pre.weldOf, srcList=pre.srcList)
    capFrom = whole(length(closed.index) / 3) - closed.caps

    weldOf, srcList = closed.weldOf, closed.srcList
    baseNv = len(srcList)
    for i in range(length(closed.extra)):
        srcList.append(n0 + i)

    triList = []
    capList = []
    for t in range(0, length(closed.index), 3):
        i0 = closed.index[t]
        i1 = at(closed.index, t + 1)
        i2 = at(closed.index, t + 2)
        a = weldOf[i0] if i0 < n0 else baseNv + (i0 - n0)
        b = weldOf[i1] if i1 < n0 else baseNv + (i1 - n0)
        c = weldOf[i2] if i2 < n0 else baseNv + (i2 - n0)
        if a == b or b == c or c == a:
            continue
        triList.extend([a, b, c])
        capList.append(1 if t / 3 >= capFrom else 0)

    nv = len(srcList)
    nt = len(capList)
    src = Int32Array(srcList)
    tri = Int32Array(triList)
    cap = Uint8Array(capList)

    # Count remaining unclosed edges (only needed when `closeRims: false`, e.g. scene props).
    rim = 0
    if not closeRims:
        edgeCount = Map()
        for t in range(nt):
            for k in range(3):
                a = tri[3 * t + k]
                b = tri[3 * t + (k + 1) % 3]
                e = a * EDGE_STRIDE + b if a < b else b * EDGE_STRIDE + a
                edgeCount.set(e, default(edgeCount.get(e), 0) + 1)
        for count in edgeCount.values():
            if count == 1:
                rim += 1

    p = Float64Array(nv * 3)
    box = Float64Array(6)
    fn = Float64Array(nt * 3)
    fa = Float64Array(nt)
    lastMatrix = fill(Float64Array(16), math.nan)
    lastMorph = None

    def buildSamples(sp=undefined, isFine=False):
        """Builds surface samples in barycentric form: every non-cap vertex + anisotropic edge/face
        subdivisions at spacing <= `sp` along both legs of each triangle (avoids oversampling narrow strips).
        """
        if sp is undefined:
            sp = space
        idxList = []
        baryList = []
        seen = Uint8Array(nv)
        def dist(a, b=undefined):
            return math.hypot(p[3 * a] - p[3 * b], p[3 * a + 1] - p[3 * b + 1], p[3 * a + 2] - p[3 * b + 2])
        for t in range(nt):
            if at(cap, t):
                continue
            a = tri[3 * t]
            b = tri[3 * t + 1]
            c = tri[3 * t + 2]
            if not at(seen, a):
                seen[a] = 1
                idxList.extend([a, a, a])
                baryList.extend([1, 0, 0])
            if not at(seen, b):
                seen[b] = 1
                idxList.extend([b, b, b])
                baryList.extend([1, 0, 0])
            if not at(seen, c):
                seen[c] = 1
                idxList.extend([c, c, c])
                baryList.extend([1, 0, 0])
            lab = dist(a, b)
            lbc = dist(b, c)
            lca = dist(c, a)
            # Reorder so `bc` is the longest edge and `ab`, `ac` are the two legs meeting at `a`.
            if lab >= lbc and lab >= lca:
                tmp = a
                a = c
                c = b
                b = tmp
            elif lca >= lbc and lca >= lab:
                tmp = a
                a = b
                b = c
                c = tmp
            lu = dist(a, b)
            lv = dist(a, c)
            lh = dist(b, c)
            nu = min_pair(maxSubdiv, max_pair(1, math.ceil(div(lu, sp))))
            nv2 = min_pair(maxSubdiv, max_pair(1, math.ceil(div(lv, sp))))
            if nu >= 2 or nv2 >= 2:
                for i in irange(0, nu, last=True):
                    u = div(i, nu)
                    jMax = math.floor((1 - u + 1e-9) * nv2)
                    for j in range(jMax + 1):
                        v = div(j, nv2)
                        w = 1 - u - v
                        if w < -1e-9:
                            continue
                        if i == 0 and j == 0 or i == nu and j == 0 or i == 0 and j == nv2:
                            continue
                        idxList.extend([a, b, c])
                        baryList.extend([max_pair(0, w), u, v])
                # Ensure the hypotenuse `bc` also has samples at spacing <= `sp`.
                nh = min_pair(maxSubdiv, math.ceil(div(lh, sp)))
                if nh > max_pair(nu, nv2):
                    for k in irange(1, nh):
                        u = div(k, nh)
                        idxList.extend([a, b, c])
                        baryList.extend([0, u, 1 - u])
        if isFine:
            solid.fineCount = whole(len(idxList) / 3)
            solid.fineIdx = Int32Array(idxList)
            solid.fineBary = Float64Array(baryList)
            solid.finePts = Float64Array(solid.fineCount * 3)
            solid.finePtsDirty = True
        else:
            solid.sampleCount = whole(len(idxList) / 3)
            solid.sampleIdx = Int32Array(idxList)
            solid.sampleBary = Float64Array(baryList)
            solid.pts = Float64Array(solid.sampleCount * 3)
            solid.ptsDirty = True

    def evalSamples(idx, bary, pts, ns):
        for i in irange(ns):
            o = 3 * i
            a = 3 * idx[o]
            b = 3 * idx[o + 1]
            c = 3 * idx[o + 2]
            u = bary[o]
            v = at(bary, o + 1)
            w = at(bary, o + 2)
            pts[o] = u * p[a] + v * p[b] + w * p[c]
            pts[o + 1] = u * p[a + 1] + v * p[b + 1] + w * p[c + 1]
            pts[o + 2] = u * p[a + 2] + v * p[b + 2] + w * p[c + 2]

    def buildBVH():
        """Builds a median-split BVH topology once; only node bounds are refitted on subsequent frames."""
        cent = Float64Array(nt * 3)
        for t in range(nt):
            a = 3 * tri[3 * t]
            b = 3 * tri[3 * t + 1]
            c = 3 * tri[3 * t + 2]
            cent[3 * t] = (p[a] + p[b] + p[c]) / 3
            cent[3 * t + 1] = (p[a + 1] + p[b + 1] + p[c + 1]) / 3
            cent[3 * t + 2] = (p[a + 2] + p[b + 2] + p[c + 2]) / 3
        order = Int32Array([i for i in range(nt)])
        nodes = []
        def build(a=undefined, b=undefined, *_):
            me = len(nodes)
            nodes.append([a, b, -1])
            if b - a <= 4:
                return me
            axis = 0
            bestSpan = -1
            for k in range(3):
                lo = math.inf
                hi = -math.inf
                for i in irange(a, b):
                    v = cent[3 * order[i] + k]
                    if v < lo:
                        lo = v
                    if v > hi:
                        hi = v
                if hi - lo > bestSpan:
                    bestSpan = hi - lo
                    axis = k
            slice = sort(slice_of(order, a, b), lambda x, y: cent[3 * x + axis] - cent[3 * y + axis])
            order.set(slice, a)
            mid = i32(a + b) >> 1
            build(a, mid)
            nodes[me][2] = build(mid, b)
            return me
        if nt > 0:
            build(0, nt)
        solid.order = order
        solid.nn = len(nodes)
        solid.na = Int32Array([n[0] for n in nodes])
        solid.nb = Int32Array([n[1] for n in nodes])
        solid.nr = Int32Array([n[2] for n in nodes])
        solid.bb = Float64Array(solid.nn * 6)

    def load(frame=undefined, prevP=undefined, prevBox=None, *_):
        nonlocal lastMorph
        if frame is undefined:
            frame = math.nan
        if prevP is undefined:
            prevP = None
        if not is_nan(frame) and solid.stamp == frame and solid.loaded:
            return False
        solid.stamp = frame
        e = mesh.matrixWorld.elements
        if instanceIndex >= 0 and get(mesh, "isInstancedMesh") and mesh.instanceMatrix:
            iArr = mesh.instanceMatrix.array
            off = instanceIndex * 16
            for i in range(16):
                _instMat[i] = iArr[off + i]
            e = mulMat4(e, _instMat, _combMat)
        attr = mesh.geometry.attributes.position
        ver = attr.version
        morphAttrs = get(mesh.geometry.morphAttributes, "position")
        morphInf = mesh.morphTargetInfluences if not nil(morphAttrs) and len(morphAttrs) else None
        same = solid.loaded and ver == solid.version and not solid.hasNonFinite
        if same:
            for i in range(16):
                if at(lastMatrix, i) != at(e, i):
                    same = False
                    break
        if same and truthy(morphInf) and len(morphInf):
            if not truthy(lastMorph) or len(lastMorph) != len(morphInf):
                same = False
            else:
                for i in range(len(morphInf)):
                    if at(lastMorph, i) != at(morphInf, i):
                        same = False
                        break
        if same:
            solid.still = True
            return False
        if prevP and solid.loaded:
            prevP.set(p)
            if prevBox:
                prevBox.set(box)
        solid.still = False
        solid.loaded = True
        solid.version = ver
        for i in range(16):
            lastMatrix[i] = e[i]
        if truthy(morphInf) and len(morphInf):
            if not truthy(lastMorph) or len(lastMorph) != len(morphInf):
                lastMorph = Float64Array(len(morphInf))
            for i in range(len(morphInf)):
                lastMorph[i] = morphInf[i]
        solid.fit = -1
        solid.ptsDirty = True
        solid.finePtsDirty = True
        solid.hasNonFinite = False

        arr = attr.array
        stride = attr.itemSize
        e0 = e[0]
        e1 = e[1]
        e2 = e[2]
        e4 = e[4]
        e5 = e[5]
        e6 = e[6]
        e8 = e[8]
        e9 = e[9]
        e10 = e[10]
        e12 = e[12]
        e13 = e[13]
        e14 = e[14]
        det3 = e0 * (e5 * e10 - e6 * e9) - e4 * (e1 * e10 - e2 * e9) + e8 * (e1 * e6 - e2 * e5)
        solid.sign = -1 if det3 < 0 else 1
        if not is_finite(det3 + e12 + e13 + e14):
            solid.hasNonFinite = True
            box[0] = set_item(box, 1, set_item(box, 2, set_item(box, 3, set_item(box, 4, set_item(box, 5, math.nan)))))
            return True
        hasMorph = bool(truthy(morphInf) and len(morphInf) and (not nil(morphAttrs) and len(morphAttrs)))
        morphRel = bool(mesh.geometry.morphTargetsRelative) if hasMorph else False
        b0 = math.inf
        b1 = math.inf
        b2 = math.inf
        b3 = -math.inf
        b4 = -math.inf
        b5 = -math.inf

        for i in range(nv):
            s = src[i]
            x = y = z = undefined
            if s < n0:
                k = s * stride
                x = arr[k]
                y = arr[k + 1]
                z = arr[k + 2]
                if hasMorph:
                    bx0 = x
                    by0 = y
                    bz0 = z
                    nM = min_pair(len(morphInf), len(morphAttrs))
                    for m in range(nM):
                        w = at(morphInf, m)
                        if not w:
                            continue
                        ma = morphAttrs[m]
                        mk = s * ma.itemSize
                        mx = ma.array[mk]
                        my = at(ma.array, mk + 1)
                        mz = at(ma.array, mk + 2)
                        if morphRel:
                            x += w * mx
                            y += w * my
                            z += w * mz
                        else:
                            x += w * (mx - bx0)
                            y += w * (my - by0)
                            z += w * (mz - bz0)
            else:
                ring = at(closed.extra, s - n0)
                x = 0
                y = 0
                z = 0
                for j in range(len(ring)):
                    rv = ring[j]
                    k = rv * stride
                    rx = arr[k]
                    ry = at(arr, k + 1)
                    rz = at(arr, k + 2)
                    if hasMorph:
                        bx0 = rx
                        by0 = ry
                        bz0 = rz
                        nM = min_pair(len(morphInf), len(morphAttrs))
                        for m in range(nM):
                            w = at(morphInf, m)
                            if not w:
                                continue
                            ma = morphAttrs[m]
                            mk = rv * ma.itemSize
                            mx = ma.array[mk]
                            my = at(ma.array, mk + 1)
                            mz = at(ma.array, mk + 2)
                            if morphRel:
                                rx += w * mx
                                ry += w * my
                                rz += w * mz
                            else:
                                rx += w * (mx - bx0)
                                ry += w * (my - by0)
                                rz += w * (mz - bz0)
                    x += rx
                    y += ry
                    z += rz
                inv = div(1, len(ring))
                x *= inv
                y *= inv
                z *= inv
            X = e0 * x + e4 * y + e8 * z + e12
            Y = e1 * x + e5 * y + e9 * z + e13
            Z = e2 * x + e6 * y + e10 * z + e14
            if not is_finite(X) or not is_finite(Y) or not is_finite(Z):
                solid.hasNonFinite = True
                box[0] = set_item(box, 1, set_item(box, 2, set_item(box, 3, set_item(box, 4, set_item(box, 5,
                    math.nan)))))
                return True
            o = 3 * i
            p[o] = X
            p[o + 1] = Y
            p[o + 2] = Z
            if X < b0:
                b0 = X
            if Y < b1:
                b1 = Y
            if Z < b2:
                b2 = Z
            if X > b3:
                b3 = X
            if Y > b4:
                b4 = Y
            if Z > b5:
                b5 = Z
        box[0] = b0
        box[1] = b1
        box[2] = b2
        box[3] = b3
        box[4] = b4
        box[5] = b5
        maxDim = max_(b3 - b0, b4 - b1, b5 - b2)
        if not solid.sampleIdx or maxDim > solid.sampleMaxDim * 1.5 + 0.005:
            buildSamples(space, False)
            solid.sampleMaxDim = maxDim
            solid.fineIdx = None
        return True
    def loadInterpolated(prevP, currP, u, *_):
        b0 = math.inf
        b1 = math.inf
        b2 = math.inf
        b3 = -math.inf
        b4 = -math.inf
        b5 = -math.inf
        for i in range(0, len(p), 3):
            X = prevP[i] + u * (currP[i] - prevP[i])
            Y = prevP[i + 1] + u * (currP[i + 1] - prevP[i + 1])
            Z = prevP[i + 2] + u * (currP[i + 2] - prevP[i + 2])
            p[i] = X
            p[i + 1] = Y
            p[i + 2] = Z
            if X < b0:
                b0 = X
            if Y < b1:
                b1 = Y
            if Z < b2:
                b2 = Z
            if X > b3:
                b3 = X
            if Y > b4:
                b4 = Y
            if Z > b5:
                b5 = Z
        box[0] = b0
        box[1] = b1
        box[2] = b2
        box[3] = b3
        box[4] = b4
        box[5] = b5
        lastMatrix[0] = math.nan
        solid.stamp = math.nan
        solid.loaded = True
        solid.fit = -1
        solid.ptsDirty = True
        solid.finePtsDirty = True
    def restorePositions(savedP, savedBox, *_):
        p.set(savedP)
        box.set(savedBox)
        solid.fit = -1
        solid.ptsDirty = True
        solid.finePtsDirty = True
    def points(*_):
        if not solid.loaded:
            solid.load()
        if not solid.ptsDirty:
            return solid.pts
        solid.ptsDirty = False
        evalSamples(solid.sampleIdx, solid.sampleBary, solid.pts, solid.sampleCount)
        return solid.pts
    def pointsFine(fineSpace=undefined, *_):
        if fineSpace is undefined:
            fineSpace = 0.006
        if not solid.loaded:
            solid.load()
        if fineSpace >= space:
            return Obj(pts=solid.points(), count=solid.sampleCount)
        if not solid.fineIdx or solid.fineSpace != fineSpace:
            buildSamples(fineSpace, True)
            solid.fineSpace = fineSpace
            solid.finePtsDirty = True
        if solid.finePtsDirty:
            solid.finePtsDirty = False
            evalSamples(solid.fineIdx, solid.fineBary, solid.finePts, solid.fineCount)
        return Obj(pts=solid.finePts, count=solid.fineCount)
    def refit(*_):
        if solid.fit >= 0 or not nt:
            return
        if not solid.order:
            buildBVH()
        solid.fit = 1
        bb, nn, na, nb, nr, order = solid.bb, solid.nn, solid.na, solid.nb, solid.nr, solid.order
        for t in range(nt):
            a = 3 * tri[3 * t]
            b = 3 * tri[3 * t + 1]
            c = 3 * tri[3 * t + 2]
            ux = p[b] - p[a]
            uy = p[b + 1] - p[a + 1]
            uz = p[b + 2] - p[a + 2]
            vx = p[c] - p[a]
            vy = p[c + 1] - p[a + 1]
            vz = p[c + 2] - p[a + 2]
            nx = uy * vz - uz * vy
            ny = uz * vx - ux * vz
            nz = ux * vy - uy * vx
            len_ = math.sqrt(nx * nx + ny * ny + nz * nz)
            fa[t] = len_
            if len_ > 0:
                inv = 1 / len_
                fn[3 * t] = nx * inv
                fn[3 * t + 1] = ny * inv
                fn[3 * t + 2] = nz * inv
            else:
                fn[3 * t] = 0
                fn[3 * t + 1] = 0
                fn[3 * t + 2] = 0
        n = nn - 1
        while n >= 0:
            o = 6 * n
            right = nr[n]
            if right < 0:
                a0 = math.inf
                a1 = math.inf
                a2 = math.inf
                b0 = -math.inf
                b1 = -math.inf
                b2 = -math.inf
                i = na[n]
                end = nb[n]
                while i < end:
                    t = 3 * order[i]
                    for k in range(3):
                        v = 3 * tri[t + k]
                        vx = p[v]
                        vy = p[v + 1]
                        vz = p[v + 2]
                        if vx < a0:
                            a0 = vx
                        if vy < a1:
                            a1 = vy
                        if vz < a2:
                            a2 = vz
                        if vx > b0:
                            b0 = vx
                        if vy > b1:
                            b1 = vy
                        if vz > b2:
                            b2 = vz
                    i += 1
                bb[o] = a0
                bb[o + 1] = a1
                bb[o + 2] = a2
                bb[o + 3] = b0
                bb[o + 4] = b1
                bb[o + 5] = b2
            else:
                l = 6 * (n + 1)
                r = 6 * right
                bb[o] = bb[l] if bb[l] < bb[r] else bb[r]
                bb[o + 1] = bb[l + 1] if bb[l + 1] < bb[r + 1] else bb[r + 1]
                bb[o + 2] = bb[l + 2] if bb[l + 2] < bb[r + 2] else bb[r + 2]
                bb[o + 3] = bb[l + 3] if bb[l + 3] > bb[r + 3] else bb[r + 3]
                bb[o + 4] = bb[l + 4] if bb[l + 4] > bb[r + 4] else bb[r + 4]
                bb[o + 5] = bb[l + 5] if bb[l + 5] > bb[r + 5] else bb[r + 5]
            n -= 1
    def depthAt(point=undefined, out=undefined, over=undefined, *_):
        if out is undefined:
            out = None
        if over is undefined:
            over = 0
        x = point[0] if isinstance(point, list) else get(point, "x")
        y = point[1] if isinstance(point, list) else get(point, "y")
        z = point[2] if isinstance(point, list) else get(point, "z")
        return depthAtXYZ(solid, x, y, z, over, out)
    solid = Obj(mesh=mesh, tag=tag, open=open, space=space, instanceIndex=instanceIndex, n0=n0, baseNv=baseNv, nv=nv,
        nt=nt, rim=rim, capCount=closed.caps, src=src, extra=closed.extra, tri=tri, cap=cap, p=p, box=box, fn=fn, fa=fa,
        loaded=False, still=False, hasNonFinite=False, sign=1, stamp=math.nan, version=-1, fit=-1, order=None, nn=0,
        na=None, nb=None, nr=None, bb=None, sampleIdx=None, sampleBary=None, sampleCount=0, sampleMaxDim=0, pts=None,
        ptsDirty=True, fineIdx=None, fineBary=None, fineCount=0, fineSpace=0, finePts=None, finePtsDirty=True, 
# Loads current world-space vertex positions into `p` and updates `box`. Zero allocations.
# Supports standard meshes, morph targets, and per-instance matrices on `InstancedMesh`.
# When `prevP`/`prevBox` are provided, snapshots the old positions into them only if the solid
# actually moved (avoiding redundant copies on static parts).
load=load, 
# Linearly interpolates `p` between two vertex snapshots (used for between-frame sweeps).
loadInterpolated=loadInterpolated, 
# Restores `p` and `box` from saved snapshots after between-frame sweeps.
restorePositions=restorePositions, 
# Surface sample points (vertices + barycentric subdivisions at spacing <= `space`), zero-GC.
points=points, 
# Lazily-built finer surface samples (e.g. 6 mm hand refinement in `quick` stage).
pointsFine=pointsFine, 
# Refits face normals, doubled areas, and BVH node bounds in place.
refit=refit, 
# Depth in metres of `point` (`[x, y, z]` or `{ x, y, z }`) inside this solid; `0` outside.
# If `out` is supplied, writes nearest real-face point `{ x, y, z, t }` into it.
depthAt=depthAt)

    return solid



# Written by hand: solids with numpy. Every sum keeps the order of the JavaScript, so the numbers are the same to the
# last bit; whatever a shortcut cannot decide for certain goes to the translated function (`..._js`).
from array import array
from functools import lru_cache
from hashlib import blake2b

import numpy as np
from mathutils.bvhtree import BVHTree

from ..js import merge

_shapes = {}  # welding pattern and index -> what follows from them
_sampled = {}  # places of the corners, faces and spacing -> samples


def _d2(corners, x, y, z):
    """Squared distance to one face, step for step as `closestPointOnTri`."""
    ax, ay, az, bx, by, bz, cx, cy, cz = corners
    abx, aby, abz, acx, acy, acz = bx - ax, by - ay, bz - az, cx - ax, cy - ay, cz - az
    px, py, pz = x - ax, y - ay, z - az
    d1, d2 = abx * px + aby * py + abz * pz, acx * px + acy * py + acz * pz
    if d1 <= 0 and d2 <= 0:
        return (ax - x) * (ax - x) + (ay - y) * (ay - y) + (az - z) * (az - z)
    px, py, pz = x - bx, y - by, z - bz
    d3, d4 = abx * px + aby * py + abz * pz, acx * px + acy * py + acz * pz
    if d3 >= 0 and d4 <= d3:
        return (bx - x) * (bx - x) + (by - y) * (by - y) + (bz - z) * (bz - z)
    vc = d1 * d4 - d3 * d2
    if vc <= 0 and d1 >= 0 and d3 <= 0:
        v = d1 / (d1 - d3 or 1)
        px, py, pz = ax + v * abx, ay + v * aby, az + v * abz
    else:
        px, py, pz = x - cx, y - cy, z - cz
        d5, d6 = abx * px + aby * py + abz * pz, acx * px + acy * py + acz * pz
        if d6 >= 0 and d5 <= d6:
            return (cx - x) * (cx - x) + (cy - y) * (cy - y) + (cz - z) * (cz - z)
        vb = d5 * d2 - d1 * d6
        va = d3 * d6 - d5 * d4
        if vb <= 0 and d2 >= 0 and d6 <= 0:
            w = d2 / (d2 - d6 or 1)
            px, py, pz = ax + w * acx, ay + w * acy, az + w * acz
        elif va <= 0 and d4 - d3 >= 0 and d5 - d6 >= 0:
            w = (d4 - d3) / (d4 - d3 + (d5 - d6) or 1)
            px, py, pz = bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz)
        else:
            n = 1 / (va + vb + vc or 1)
            v, w = vb * n, vc * n
            px, py, pz = ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w
    px -= x
    py -= y
    pz -= z
    return px * px + py * py + pz * pz


def _typed(kind, values):
    """A typed array from numpy without a step over single numbers."""
    out = kind(values.size)
    np.asarray(out)[:] = values.ravel()
    return out


class Faces:
    """The nearest of many faces. Blender's tree counts in 32 bits, so it only names the faces that can be the nearest;
    the distance itself is worked out in 64 bits."""

    def __init__(self, P, faces, index=None):
        low, high = P.min(0), P.max(0)
        self.P, self.faces, self.corners = P, faces, {}
        self.middle = ((low + high) / 2).tolist()
        self.margin = 1e-6 * max(1.0, float((high - low).max()))
        self.tree = BVHTree.FromPolygons((P - self.middle).tolist(), index or faces.tolist(), all_triangles=True)

    def __reduce__(self):  # Blender's tree cannot be saved
        return Faces, (self.P, self.faces)

    def d2(self, x, y, z, most=None):
        """Squared distance to the nearest face; inf where none is nearer than `most`."""
        a, b, c = self.middle
        q = x - a, y - b, z - c
        near = self.tree.find_nearest(q) if most is None else self.tree.find_nearest(q, most * 1.000001 + self.margin)
        if near[3] is None:
            return math.inf
        best, corners = math.inf, self.corners
        for _, _, i, _ in self.tree.find_nearest_range(q, near[3] * 1.000001 + self.margin):
            face = corners.get(i)
            if face is None:
                face = corners[i] = self.P[self.faces[i]].ravel().tolist()
            d = _d2(face, x, y, z)
            if d < best:
                best = d
        return best


def _welded(pos, index):
    """`weldReferenced` for arrays: the class of every corner in `index`, classes in the order of their first corner."""
    corners, first = np.unique(index, return_index=True)
    inside = corners < pos.count
    corners = corners[inside][np.argsort(first[inside])]
    xyz = np.asarray(pos.array).reshape(-1, pos.itemSize)[corners, :3].astype(float) * WELD_GRID
    low = np.floor(xyz)
    x, y, z = (low + (xyz - low >= 0.5)).astype(np.int64).T
    order = np.lexsort((z, y, x))
    new = np.ones(len(order), bool)
    new[1:] = np.any([np.diff(v[order]) for v in (x, y, z)], 0)
    group = np.empty(len(order), np.int64)
    group[order] = np.cumsum(new) - 1
    _, first = np.unique(group, return_index=True)
    rank = np.empty(len(first), np.int32)
    rank[np.argsort(first)] = np.arange(len(first))
    weld = np.full(pos.count, -1, np.int32)
    weld[corners] = rank[group]
    return weld, corners[np.sort(first)].astype(np.int32)


def _shape(mesh, index, closeRims):
    """Faces, caps and open edges. They depend on which corners coincide, not on where they are, so moving cloth keeps them."""
    pos = mesh.geometry.attributes.position
    index = np.array(index, np.int32)
    weld, source = _welded(pos, index)
    key = blake2b(weld.tobytes() + index.tobytes() + bytes([closeRims]), digest_size=16).digest()
    found = _shapes.pop(key, None)
    if found is None:
        welded = Obj(weldOf=_typed(Int32Array, weld), srcList=source.tolist())
        closed = closeOpenRims(mesh, index.tolist(), welded) if closeRims else merge(welded, index=index, extra=[],
            caps=0)
        n0, faces = pos.count, np.array(closed.index, np.int32).reshape(-1, 3)
        number = np.concatenate([weld, len(source) + np.arange(len(closed.extra), dtype=np.int32)])
        faces, caps = number[faces], np.arange(len(faces)) >= len(faces) - closed.caps
        a, b, c = faces.T
        keep = (a != b) & (b != c) & (c != a)
        faces, caps = faces[keep], caps[keep]
        rim = 0
        if not closeRims and len(faces):
            ends = np.sort(np.concatenate([faces[:, [0, 1]], faces[:, [1, 2]], faces[:, [2, 0]]]), 1).astype(np.int64)
            rim = int(np.sum(np.unique(ends[:, 0] * EDGE_STRIDE + ends[:, 1], return_counts=True)[1] == 1))
        found = Obj(src=[*source.tolist(), *range(n0, n0 + len(closed.extra))], baseNv=len(source), extra=closed.extra,
                    capCount=closed.caps, rim=rim, faces=faces, caps=caps, real=faces[~caps])
        if len(_shapes) > 2000:
            _shapes.pop(next(iter(_shapes)))
    _shapes[key] = found
    return found


@lru_cache(512)
def _halves(nt):
    """The nodes over `nt` faces: they halve the row of faces, so their numbers depend on nothing else."""
    nodes, depth = [], []

    def build(a, b, d):
        me = len(nodes)
        nodes.append([a, b, -1])
        depth.append(d)
        if b - a > 4:
            mid = a + b >> 1
            build(a, mid, d + 1)
            nodes[me][2] = build(mid, b, d + 1)
        return me

    if nt:
        build(0, nt, 0)
    a, b, right = np.array(nodes, np.int64).reshape(-1, 3).T
    depth, split = np.array(depth), right >= 0
    cuts, joins = [], []
    for d in range(max(depth, default=-1) + 1):
        n = np.flatnonzero((depth == d) & split)
        if len(n):
            size = b[n] - a[n]
            start = np.cumsum(size) - size
            node = np.repeat(np.arange(len(n)), size)
            cuts.append((np.arange(size.sum()) - start[node] + a[n][node], start, node))
            joins.append((n, n + 1, right[n]))
    leaves = np.flatnonzero(~split)
    leaves = leaves[np.argsort(a[leaves])]
    return Obj(nn=len(nodes), na=_typed(Int32Array, a), nb=_typed(Int32Array, b), nr=_typed(Int32Array, right),
               cuts=cuts, joins=joins[::-1], leaves=leaves, starts=a[leaves])


@lru_cache(4096)
def _pattern(nu, nv, nh):
    """Barycentric samples of a face whose short sides are cut into `nu` and `nv` pieces and the long one into `nh`."""
    out = []
    if nu >= 2 or nv >= 2:
        for i in range(nu + 1):
            u = i / nu
            for j in range(math.floor((1 - u + 1e-9) * nv) + 1):
                v = j / nv
                w = 1 - u - v
                if w >= -1e-9 and (i or j) and (i != nu or j) and (i or j != nv):
                    out.append((max(0, w), u, v))
        if nh > max(nu, nv):
            out.extend((0, k / nh, 1 - k / nh) for k in range(1, nh))
    return np.array(out, float).reshape(-1, 3)


def _hypot(d):
    """Length of each row, to the last bit as V8's `Math.hypot`: on it depends which of two equal sides is the long one."""
    d = np.abs(d)
    most = d.max(1, initial=0)
    total = lost = np.zeros(len(d))
    for x in (d / np.where(most == 0, 1, most)[:, None]).T:
        add = x * x - lost
        new = total + add
        lost, total = new - total - add, new
    return np.sqrt(total) * most


def _samples(P, faces, space, most):
    """Corners and points on the faces at most `space` apart, as corner numbers and shares."""
    a, b, c = faces.T
    ab, bc, ca = (_hypot(P[i] - P[j]) for i, j in ((a, b), (b, c), (c, a)))
    # The long side goes opposite the first corner.
    one = (ab >= bc) & (ab >= ca)
    two = ~one & (ca >= bc) & (ca >= ab)
    pick = [one, two]
    turned = np.stack([np.select(pick, [c, b], a), np.select(pick, [a, c], b), np.select(pick, [b, a], c)], 1)
    lu, lv, lh = np.select(pick, [ca, bc], ab), np.select(pick, [bc, ab], ca), np.select(pick, [ab, ca], bc)
    cut = np.minimum(most, np.maximum([[1], [1], [0]], np.ceil(np.stack([lu, lv, lh]) / space))).astype(int)
    kinds, kind = np.unique(cut, axis=1, return_inverse=True)
    parts = [_pattern(*k) for k in kinds.T.tolist()]
    size = np.array([len(p) for p in parts], int)
    begin, count = np.cumsum(size) - size, size[kind.ravel()]
    face = np.repeat(np.arange(len(faces)), count)
    nth = np.arange(len(face)) - np.repeat(np.cumsum(count) - count, count)
    # Before the points of a face come those of its corners that no earlier face has.
    corner, first = np.unique(faces, return_index=True)
    order = np.argsort(first)
    corner, first = corner[order], first[order]
    new = np.bincount(first // 3, minlength=len(faces))
    row = np.cumsum(new + count) - count
    at_corner = np.arange(len(corner)) + (np.cumsum(count) - count)[first // 3]
    idx, share = np.empty((len(corner) + len(face), 3), np.int32), np.empty((len(corner) + len(face), 3))
    idx[at_corner], share[at_corner] = corner[:, None], (1, 0, 0)
    at_face = row[face] + nth
    idx[at_face] = turned[face]
    if len(face):
        share[at_face] = np.concatenate(parts)[begin[kind.ravel()][face] + nth]
    return idx, share


def createSolid(mesh, options=undefined):
    """See `createSolid_js`: the same solid with the same fields; `solid.view` holds its arrays for numpy."""
    index, outerOnly, closeRims, space, tag, open_, most, instance = fields(options, index=None, outerOnly=False,
        closeRims=True, space=0.012, tag=None, open=False, maxSubdiv=160, instanceIndex=-1)
    geometry = mesh.geometry
    n0 = geometry.attributes.position.count
    if index is None:
        index = outerWallIndex(geometry) if truthy(outerOnly) else geometryIndex(geometry)
    shape = _shape(mesh, index, bool(truthy(closeRims)))
    nv, nt = len(shape.src), len(shape.faces)
    numbers = {k: Float64Array(n) for k, n in dict(p=nv * 3, box=6, fn=nt * 3, fa=nt).items()}
    p, box = numbers["p"], numbers["box"]
    P, F, A = (np.frombuffer(numbers[k]) for k in ("p", "fn", "fa"))
    P, F = P.reshape(-1, 3), F.reshape(-1, 3)
    source = np.array(shape.src[: shape.baseNv], np.int64)
    last = morph = None
    solid = Obj(mesh=mesh, tag=tag, open=open_, space=space, instanceIndex=instance, n0=n0, baseNv=shape.baseNv, nv=nv,
        nt=nt, rim=shape.rim, capCount=shape.capCount, src=_typed(Int32Array, np.array(shape.src,
            int)), extra=shape.extra,
        tri=_typed(Int32Array, shape.faces), cap=_typed(Uint8Array, shape.caps), **numbers, loaded=False,
        still=False, hasNonFinite=False, sign=1, stamp=math.nan, version=-1, fit=-1, order=None, nn=0, na=None, nb=None,
        nr=None, bb=None, sampleIdx=None, sampleBary=None, sampleCount=0, sampleMaxDim=0, pts=None, ptsDirty=True,
        fineIdx=None, fineBary=None, fineCount=0, fineSpace=0, finePts=None, finePtsDirty=True)
    # The native acceleration arrays are an implementation detail. Enumerate
    # the engine's geometric data once, without exposing NumPy views of it.
    from ..js import define_property
    view = Obj(P=P, faces=shape.faces, real=shape.real, fn=F, fa=A, grid=None, turn=0)
    define_property(solid, "view", Obj(value=view, enumerable=False))

    def moved():
        low, high = P.min(0), P.max(0)
        box[:] = array("d", [*low.tolist(), *high.tolist()])
        solid.fit = -1
        solid.ptsDirty = solid.finePtsDirty = True

    def load(frame=math.nan, prevP=None, prevBox=None, *_):
        nonlocal last, morph
        if frame is undefined:
            frame = math.nan
        if frame == frame and solid.stamp == frame and solid.loaded:
            return False
        solid.stamp = frame
        e = mesh.matrixWorld.elements
        if instance >= 0 and mesh.isInstancedMesh and mesh.instanceMatrix:
            e = mulMat4(e, mesh.instanceMatrix.array[instance * 16 : instance * 16 + 16], [0] * 16)
        e = list(e)
        pos = mesh.geometry.attributes.position
        targets = get(mesh.geometry.morphAttributes, "position")
        weights = list(mesh.morphTargetInfluences or []) if targets else []
        if solid.loaded and pos.version == solid.version and not solid.hasNonFinite and last == e and morph == weights:
            solid.still = True
            return False
        if solid.loaded and prevP:
            prevP.set(p)
            if prevBox:
                prevBox.set(box)
        solid.still, solid.loaded, solid.version = False, True, pos.version
        last, morph = e, weights
        det = e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2]
            * e[5])
        solid.sign = -1 if det < 0 else 1

        xyz = np.asarray(pos.array).reshape(-1, pos.itemSize)[:, :3].astype(float)
        if weights:
            first = xyz
            for w, m in zip(weights, targets):
                if w:
                    to = np.asarray(m.array).reshape(-1, m.itemSize)[:, :3].astype(float)
                    xyz = xyz + w * (to if truthy(mesh.geometry.morphTargetsRelative) else to - first)
        middles = [np.add.accumulate(xyz[ring])[-1] * (1 / len(ring)) for ring in shape.extra]
        x, y, z = np.concatenate([xyz[source], *(m[None] for m in middles)]).T
        with np.errstate(all="ignore"):
            world = np.stack([e[k] * x + e[4 + k] * y + e[8 + k] * z + e[12 + k] for k in range(3)], 1)
        solid.hasNonFinite = not (math.isfinite(det + e[12] + e[13] + e[14]) and np.isfinite(world).all())
        if solid.hasNonFinite:
            solid.fit = -1
            solid.ptsDirty = solid.finePtsDirty = True
            fill(box, math.nan)
            return True
        if not nv:
            box[:] = array("d", [math.inf] * 3 + [-math.inf] * 3)
            return True
        P[:] = world
        moved()
        size = max(box[3] - box[0], box[4] - box[1], box[5] - box[2])
        if not solid.sampleIdx or size > solid.sampleMaxDim * 1.5 + 0.005:
            sample(space, "sample", "pts")
            solid.sampleMaxDim = size
            solid.fineIdx = None
        return True

    def loadInterpolated(prevP, currP, u):
        nonlocal last
        a, b = (np.frombuffer(v).reshape(-1, 3) for v in (prevP, currP))
        P[:] = a + u * (b - a)
        moved()
        last = None
        solid.stamp, solid.loaded = math.nan, True

    def restorePositions(savedP, savedBox):
        p.set(savedP)
        box.set(savedBox)
        solid.fit = -1
        solid.ptsDirty = solid.finePtsDirty = True

    def sample(sp, name, to):
        # Furniture that stands still gets the same samples in every audit.
        key = blake2b(P.tobytes() + shape.real.tobytes(), digest_size=16).digest(), sp, most
        found = _sampled.pop(key, None)
        if found is None:
            found = _samples(P, shape.real, sp, most) if len(shape.real) else (np.empty((0, 3), int), np.empty((0, 3)))
            if len(_sampled) > 500:
                _sampled.pop(next(iter(_sampled)))
        _sampled[key] = idx, share = found
        solid[f"{name}Count"] = len(idx)
        solid[f"{name}Idx"], solid[f"{name}Bary"] = _typed(Int32Array, idx), _typed(Float64Array, share)
        solid[to] = Float64Array(3 * len(idx))
        view[to], view[name] = np.frombuffer(solid[to]).reshape(-1, 3), (*idx.T, *share.T[:, :, None])
        solid[f"{to}Dirty"] = True

    def placed(name, to):
        if solid[f"{to}Dirty"]:
            solid[f"{to}Dirty"] = False
            a, b, c, u, v, w = view[name]
            view[to][:] = u * P[a] + v * P[b] + w * P[c]
        return solid[to]

    def points(*_):
        if not solid.loaded:
            solid.load()
        return placed("sample", "pts")

    def pointsFine(fineSpace=0.006):
        if not solid.loaded:
            solid.load()
        if fineSpace >= space:
            return Obj(pts=solid.points(), count=solid.sampleCount)
        if not solid.fineIdx or solid.fineSpace != fineSpace:
            sample(fineSpace, "fine", "finePts")
            solid.fineSpace = fineSpace
        return Obj(pts=placed("fine", "finePts"), count=solid.fineCount)

    def refit(*_):
        if solid.fit >= 0 or not nt:
            return
        halves = _halves(nt)
        a, b, c = (P[k] for k in shape.faces.T)
        if solid.order is None:
            centre, order = (a + b + c) / 3, np.arange(nt)
            for where, start, node in halves.cuts:
                part = order[where]
                mid = centre[part]
                span = np.maximum.reduceat(mid, start) - np.minimum.reduceat(mid, start)
                order[where] = part[np.lexsort((mid[np.arange(len(node)), np.argmax(span, 1)[node]], node))]
            solid.order, view.order = _typed(Int32Array, order), order
            solid.nn, solid.na, solid.nb, solid.nr = halves.nn, halves.na, halves.nb, halves.nr
            solid.bb = Float64Array(solid.nn * 6)
            view.bb = np.frombuffer(solid.bb).reshape(-1, 6)
        solid.fit = 1
        view.grid, view.turn = None, view.turn + 1
        (ux, uy, uz), (vx, vy, vz) = (b - a).T, (c - a).T
        n = np.stack([uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx])
        A[:] = np.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2])
        with np.errstate(divide="ignore"):
            F[:] = np.where(A > 0, n * (1 / A), 0).T
        bb = view.bb
        bb[halves.leaves, :3] = np.minimum.reduceat(np.minimum(np.minimum(a, b), c)[view.order], halves.starts)
        bb[halves.leaves, 3:] = np.maximum.reduceat(np.maximum(np.maximum(a, b), c)[view.order], halves.starts)
        for n, left, right in halves.joins:
            bb[n, :3] = np.minimum(bb[left, :3], bb[right, :3])
            bb[n, 3:] = np.maximum(bb[left, 3:], bb[right, 3:])

    def depthAt(point, out=None, over=0):
        x, y, z = point[:3] if isinstance(point, list) else (point.x, point.y, point.z)
        return depthAtXYZ(solid, x, y, z, over, out)

    solid.load, solid.loadInterpolated, solid.restorePositions = load, loadInterpolated, restorePositions
    solid.points, solid.pointsFine, solid.refit, solid.depthAt = points, pointsFine, refit, depthAt
    return solid


def _grid(solid):
    """Seen along the first ray: every face with the cells its shadow touches, so that a point finds the faces before it."""
    d = np.array(RAYS[0])
    s = np.cross(d, (0.0, 0.0, 1.0))
    s /= np.linalg.norm(s)
    flat = np.stack([s, np.cross(d, s)], 1)
    keep = np.flatnonzero(solid.view.fa >= AREA2_MIN)
    if not len(keep):
        return None
    a, b, c = (solid.view.P[k] for k in solid.view.faces[keep].T)
    (e1x, e1y, e1z), (e2x, e2y, e2z), (dx, dy, dz) = (b - a).T, (c - a).T, d.tolist()
    q = dy * e2z - dz * e2y, dz * e2x - dx * e2z, dx * e2y - dy * e2x
    det = e1x * q[0] + e1y * q[1] + e1z * q[2]
    thin = np.abs(det) < 1e-15
    corners = np.stack([a @ flat, b @ flat, c @ flat])
    low, high = corners.min(0) - 1e-5, corners.max(0) + 1e-5
    origin, n = low.min(0), min(64, max(4, int(len(keep) ** 0.5)))
    scale = n / (high.max(0) - origin)
    first, last = ((v - origin) * scale for v in (low, high))
    first, last = (np.clip(v.astype(int), 0, n - 1) for v in (first, last))
    wide = last - first + 1
    count = np.where(thin, 0, wide[:, 0] * wide[:, 1])
    face = np.repeat(np.arange(len(keep)), count)
    nth = np.arange(len(face)) - np.repeat(np.cumsum(count) - count, count)
    cell = (first[face, 0] + nth // wide[face, 1]) * n + first[face, 1] + nth % wide[face, 1]
    order = np.argsort(cell, kind="stable")
    row = np.searchsorted(cell[order], np.arange(n * n + 1))
    with np.errstate(divide="ignore"):
        rows = np.stack([*a.T, e1x, e1y, e1z, e2x, e2y, e2z, *q, 1 / det, -det / solid.view.fa[keep]])
    edge = solid.view.fn[keep[thin]], a[thin]
    return Obj(d=(dx, dy, dz), flat=flat, origin=origin, scale=scale, n=n, row=row, face=face[order], rows=rows,
        thin=edge)


def surelyOutside(solid, Q):
    """For the rows of `Q`: True where the first ray leaves no doubt that `depthAtXYZ` answers 0."""
    if solid.fit < 0:
        solid.refit()
    g = solid.view.grid
    if g is None:
        g = solid.view.grid = _grid(solid)
    if g is None:
        return np.ones(len(Q), bool)
    cell = (Q @ g.flat - g.origin) * g.scale
    off = ((cell < 0) | (cell >= g.n)).any(1)
    cell = cell.astype(int)
    cell = np.where(off, 0, cell[:, 0] * g.n + cell[:, 1])
    count = np.where(off, 0, g.row[cell + 1] - g.row[cell])
    who = np.repeat(np.arange(len(Q)), count)
    face = g.face[np.repeat(g.row[cell] - (np.cumsum(count) - count), count) + np.arange(len(who))]
    ax, ay, az, e1x, e1y, e1z, e2x, e2y, e2z, px, py, pz, inv, cos = g.rows[:, face]
    (dx, dy, dz), (x, y, z) = g.d, Q[who].T
    tx, ty, tz = x - ax, y - ay, z - az
    u = (tx * px + ty * py + tz * pz) * inv
    qx, qy, qz = ty * e1z - tz * e1y, tz * e1x - tx * e1z, tx * e1y - ty * e1x
    v = (dx * qx + dy * qy + dz * qz) * inv
    far = (e2x * qx + e2y * qy + e2z * qz) * inv
    hit = (u >= -EDGE_EPS) & (u <= 1 + EDGE_EPS) & (v >= -EDGE_EPS) & (u + v <= 1 + EDGE_EPS) & (far >= -T_EPS)
    vague = hit & ((np.abs(cos) < GRAZE_COS) | (far < T_EPS) | (u < EDGE_EPS) | (v < EDGE_EPS) | (u + v > 1 - EDGE_EPS))
    net = np.bincount(who, np.where(hit, np.where(cos > 0, 1, -1), 0), len(Q)) * solid.sign
    sure = (net < 1) & (np.bincount(who, vague, len(Q)) == 0)
    normals, start = g.thin
    if len(start):
        sure &= ~(np.abs(((Q[:, None] - start) * normals).sum(2)) < 2e-5).any(1)
    return sure
