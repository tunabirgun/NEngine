# SPDX-License-Identifier: MIT
# Translated from src/validation/geometry.js. Do not edit.
"""NEngine Pure-CPU Geometry & Acceleration Kernel

Zero-allocation scalar Ericson 15-axis OBB SAT, flat Int32Array 2D spatial
hash grid broadphase, local-space Float32Array AABB BVH, Akenine-Möller
triangle-vs-AABB and triangle-vs-triangle narrowphase, Möller-Trumbore
ray-triangle intersection, Andrew's monotone chain 2D convex hull,
closed-manifold verification, and 2D screen-space triangle rasterization.
"""
import math
from ..js import (ArrayBuffer, Base, Float32Array, Float64Array, Int32Array, Map, Obj, RangeError, Uint32Array,
    Uint8Array, at, bump, concat, default, div, fields, fill, i32 as js_i32, imul, irange, iround, is_finite,
    is_integer, length, max_ as js_max_, max_pair, min_ as js_min_, min_pair, nil, number, planar_length, pop, rem,
    reverse, slice_of, sort, text, truthy, u32, undefined, values, whole)
# ── 2D Convex Polygons (Andrew's Monotone Chain, XZ or Screen Space) ────────
def polygonArea(poly):
    a = 0
    n = len(poly)
    for i in range(n):
        p = poly[i]
        q = poly[rem(i + 1, n)]
        a += p[0] * q[1] - q[0] * p[1]
    return a * 0.5

def polygonCentroid(poly):
    cx = 0
    cy = 0
    a = 0
    n = len(poly)
    for i in range(n):
        p = poly[i]
        q = poly[rem(i + 1, n)]
        w = p[0] * q[1] - q[0] * p[1]
        cx += (p[0] + q[0]) * w
        cy += (p[1] + q[1]) * w
        a += w
    if abs(a) < 1e-12:
        inv_2 = div(1, n or 1)
        sx = 0
        sy = 0
        for i in range(n):
            sx += poly[i][0]
            sy += poly[i][1]
        return [sx * inv_2, sy * inv_2]
    inv = div(1, 3 * a)
    return [cx * inv, cy * inv]

# Returns polygon with counter-clockwise winding (positive area).
def ensureCCW(poly):
    return reverse(slice_of(poly)) if polygonArea(poly) < 0 else poly

def pointInConvex(pt, poly, eps=0):
    n = len(poly)
    ccw = 1 if polygonArea(poly) >= 0 else -1
    px = pt[0]
    py = pt[1]
    for i in range(n):
        a = poly[i]
        b = poly[rem(i + 1, n)]
        side = ((b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0])) * ccw
        if side < -eps:
            return False
    return True

def distPointSegment(p, a, b):
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    len2 = dx * dx + dy * dy
    t = max_pair(0, min_pair(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2)) if len2 > 1e-18 else 0
    return planar_length(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)

def distPointPolygon(p, poly):
    n = len(poly)
    if n == 1:
        return planar_length(p[0] - poly[0][0], p[1] - poly[0][1])
    if n >= 3 and pointInConvex(p, poly):
        return 0
    best = math.inf
    for i in range(n):
        d = distPointSegment(p, poly[i], poly[rem(i + 1, n)])
        if d < best:
            best = d
    return best

# Signed gap between two convex polygons: positive when separated, negative penetration depth when overlapping.
def convexGap(A, B):
    maxSep = -math.inf
    for pass_ in range(2):
        P = A if pass_ == 0 else B
        Q = B if pass_ == 0 else A
        pn = len(P)
        qn = len(Q)
        ccw = 1 if polygonArea(P) >= 0 else -1
        for i in range(pn):
            a = P[i]
            b = P[rem(i + 1, pn)]
            nx = (b[1] - a[1]) * ccw
            ny = -(b[0] - a[0]) * ccw
            len_ = planar_length(nx, ny)
            if len_ < 1e-12:
                continue
            nx = div(nx, len_)
            ny = div(ny, len_)
            minQ = math.inf
            for j in range(qn):
                q = Q[j]
                proj = (q[0] - a[0]) * nx + (q[1] - a[1]) * ny
                if proj < minQ:
                    minQ = proj
            if minQ > maxSep:
                maxSep = minQ
    if maxSep <= 0:
        return maxSep
    best = math.inf
    for i in range(len(A)):
        d = distPointPolygon(A[i], B)
        if d < best:
            best = d
    for i in range(len(B)):
        d = distPointPolygon(B[i], A)
        if d < best:
            best = d
    return best

# Inward signed distance from point p to directed edge a->b of a CCW polygon.
def inwardDistance(p, a, b):
    dx = b[0] - a[0]
    dy = b[1] - a[1]
    len_ = planar_length(dx, dy)
    return (dx * (p[1] - a[1]) - dy * (p[0] - a[0])) / (len_ or 1)

# ── 3D Oriented Bounding Boxes & Zero-Alloc Scalar Ericson 15-Axis SAT ──────
OBB_STRIDE = 15

def packOBB(minX=undefined, minY=undefined, minZ=undefined, maxX=undefined, maxY=undefined, maxZ=undefined, e=undefined,
        out=undefined, offset=undefined):
    """Packs a local AABB + column-major 4x4 world matrix into 15 float64 scalars:
      [cx, cy, cz, u0x, u0y, u0z, u1x, u1y, u1z, u2x, u2y, u2z, h0, h1, h2]
    Zero heap allocations when `out` is supplied by caller.
    """
    if offset is undefined:
        offset = 0
    cx = (minX + maxX) * 0.5
    cy = (minY + maxY) * 0.5
    cz = (minZ + maxZ) * 0.5

    out[offset] = e[0] * cx + e[4] * cy + e[8] * cz + e[12]
    out[offset + 1] = e[1] * cx + e[5] * cy + e[9] * cz + e[13]
    out[offset + 2] = e[2] * cx + e[6] * cy + e[10] * cz + e[14]

    a0x = e[0]
    a0y = e[1]
    a0z = e[2]
    l0 = got if truthy(got := math.sqrt(a0x * a0x + a0y * a0y + a0z * a0z)) else 1
    il0 = 1 / l0
    out[offset + 3] = a0x * il0
    out[offset + 4] = a0y * il0
    out[offset + 5] = a0z * il0

    a1x = e[4]
    a1y = e[5]
    a1z = e[6]
    l1 = got_2 if truthy(got_2 := math.sqrt(a1x * a1x + a1y * a1y + a1z * a1z)) else 1
    il1 = 1 / l1
    out[offset + 6] = a1x * il1
    out[offset + 7] = a1y * il1
    out[offset + 8] = a1z * il1

    a2x = e[8]
    a2y = e[9]
    a2z = e[10]
    l2 = got_3 if truthy(got_3 := math.sqrt(a2x * a2x + a2y * a2y + a2z * a2z)) else 1
    il2 = 1 / l2
    out[offset + 9] = a2x * il2
    out[offset + 10] = a2y * il2
    out[offset + 11] = a2z * il2

    out[offset + 12] = l0 * (maxX - minX) * 0.5
    out[offset + 13] = l1 * (maxY - minY) * 0.5
    out[offset + 14] = l2 * (maxZ - minZ) * 0.5
    return out

def obbWorldAABB(obbBuf, obbOffset, out, outOffset=0):
    """Computes exact world-space AABB [minX, minY, minZ, maxX, maxY, maxZ] of a packed OBB
    into `out` at `outOffset` in 9 multiplications with zero heap allocations.
    """
    cx = obbBuf[obbOffset]
    cy = at(obbBuf, obbOffset + 1)
    cz = at(obbBuf, obbOffset + 2)
    u0x = at(obbBuf, obbOffset + 3)
    u0y = at(obbBuf, obbOffset + 4)
    u0z = at(obbBuf, obbOffset + 5)
    u1x = at(obbBuf, obbOffset + 6)
    u1y = at(obbBuf, obbOffset + 7)
    u1z = at(obbBuf, obbOffset + 8)
    u2x = at(obbBuf, obbOffset + 9)
    u2y = at(obbBuf, obbOffset + 10)
    u2z = at(obbBuf, obbOffset + 11)
    h0 = at(obbBuf, obbOffset + 12)
    h1 = at(obbBuf, obbOffset + 13)
    h2 = at(obbBuf, obbOffset + 14)

    ex = (-u0x if u0x < 0 else u0x) * h0 + (-u1x if u1x < 0 else u1x) * h1 + (-u2x if u2x < 0 else u2x) * h2
    ey = (-u0y if u0y < 0 else u0y) * h0 + (-u1y if u1y < 0 else u1y) * h1 + (-u2y if u2y < 0 else u2y) * h2
    ez = (-u0z if u0z < 0 else u0z) * h0 + (-u1z if u1z < 0 else u1z) * h1 + (-u2z if u2z < 0 else u2z) * h2

    out[outOffset] = cx - ex
    out[outOffset + 1] = cy - ey
    out[outOffset + 2] = cz - ez
    out[outOffset + 3] = cx + ex
    out[outOffset + 4] = cy + ey
    out[outOffset + 5] = cz + ez
    return out

def obbFromBox(min_, max_, e):
    """Builds an OBB object from a local AABB and column-major world matrix.
    Includes a pre-packed `flat` Float64Array(15) for zero-allocation `satOBBScalar`.
    """
    flat = packOBB(min_[0], min_[1], min_[2], max_[0], max_[1], max_[2], e, Float64Array(OBB_STRIDE), 0)
    return Obj(c=[flat[0], flat[1], flat[2]], u=[[flat[3], flat[4], flat[5]], [flat[6], flat[7], flat[8]], [flat[9],
        flat[10], flat[11]]], h=[flat[12], flat[13], flat[14]], flat=flat)

def obbCorners(b):
    out = [undefined] * 8
    f = b.flat
    if truthy(f):
        cx = f[0]
        cy = f[1]
        cz = f[2]
        u0x = f[3] * f[12]
        u0y = f[4] * f[12]
        u0z = f[5] * f[12]
        u1x = f[6] * f[13]
        u1y = f[7] * f[13]
        u1z = f[8] * f[13]
        u2x = f[9] * f[14]
        u2y = f[10] * f[14]
        u2z = f[11] * f[14]
        for i in range(8):
            s0 = 1 if u32(i) & 1 else -1
            s1 = 1 if u32(i) & 2 else -1
            s2 = 1 if u32(i) & 4 else -1
            out[i] = [cx + s0 * u0x + s1 * u1x + s2 * u2x, cy + s0 * u0y + s1 * u1y + s2 * u2y,
                cz + s0 * u0z + s1 * u1z + s2 * u2z]
        return out
    for i in range(8):
        p = [b.c[0], b.c[1], b.c[2]]
        for k in range(3):
            s = 1 if u32(i >> (k & 31)) & 1 else -1
            p[0] += s * b.h[k] * b.u[k][0]
            p[1] += s * b.h[k] * b.u[k][1]
            p[2] += s * b.h[k] * b.u[k][2]
        out[i] = p
    return out

def satOBBScalar(a, oa, b, ob):
    """Zero-allocation scalar Ericson 15-axis Separating Axis Theorem test on flat OBB buffers.

    Operates directly on packed Float64Array / ArrayLike slices of stride 15:
      [cx, cy, cz, u0x, u0y, u0z, u1x, u1y, u1z, u2x, u2y, u2z, h0, h1, h2]

    Returns exact Euclidean minimum penetration depth (> 0 when overlapping)
    or negative separation gap (< 0) on the first separating axis found, matching
    the normalized 15-axis SAT with zero heap allocations.
    """
    dx = b[ob] - a[oa]
    dy = b[ob + 1] - a[oa + 1]
    dz = b[ob + 2] - a[oa + 2]

    a0x = at(a, oa + 3)
    a0y = at(a, oa + 4)
    a0z = at(a, oa + 5)
    a1x = at(a, oa + 6)
    a1y = at(a, oa + 7)
    a1z = at(a, oa + 8)
    a2x = at(a, oa + 9)
    a2y = at(a, oa + 10)
    a2z = at(a, oa + 11)
    ah0 = at(a, oa + 12)
    ah1 = at(a, oa + 13)
    ah2 = at(a, oa + 14)

    b0x = at(b, ob + 3)
    b0y = at(b, ob + 4)
    b0z = at(b, ob + 5)
    b1x = at(b, ob + 6)
    b1y = at(b, ob + 7)
    b1z = at(b, ob + 8)
    b2x = at(b, ob + 9)
    b2y = at(b, ob + 10)
    b2z = at(b, ob + 11)
    bh0 = at(b, ob + 12)
    bh1 = at(b, ob + 13)
    bh2 = at(b, ob + 14)

    # Translation expressed in A's local orthonormal frame
    t0 = dx * a0x + dy * a0y + dz * a0z
    t1 = dx * a1x + dy * a1y + dz * a1z
    t2 = dx * a2x + dy * a2y + dz * a2z

    # Rotation matrix R = A^T * B and its elementwise absolute values
    r00 = a0x * b0x + a0y * b0y + a0z * b0z
    ar00 = -r00 if r00 < 0 else r00
    r01 = a0x * b1x + a0y * b1y + a0z * b1z
    ar01 = -r01 if r01 < 0 else r01
    r02 = a0x * b2x + a0y * b2y + a0z * b2z
    ar02 = -r02 if r02 < 0 else r02

    r10 = a1x * b0x + a1y * b0y + a1z * b0z
    ar10 = -r10 if r10 < 0 else r10
    r11 = a1x * b1x + a1y * b1y + a1z * b1z
    ar11 = -r11 if r11 < 0 else r11
    r12 = a1x * b2x + a1y * b2y + a1z * b2z
    ar12 = -r12 if r12 < 0 else r12

    r20 = a2x * b0x + a2y * b0y + a2z * b0z
    ar20 = -r20 if r20 < 0 else r20
    r21 = a2x * b1x + a2y * b1y + a2z * b1z
    ar21 = -r21 if r21 < 0 else r21
    r22 = a2x * b2x + a2y * b2y + a2z * b2z
    ar22 = -r22 if r22 < 0 else r22

    depth = math.inf
    ov = undefined
    dVal = undefined
    lenSq = undefined

    # Axes 0..2: L = A0, A1, A2
    dVal = -t0 if t0 < 0 else t0
    ov = ah0 + bh0 * ar00 + bh1 * ar01 + bh2 * ar02 - dVal
    if ov < 0:
        return ov
    if ov < depth:
        depth = ov

    dVal = -t1 if t1 < 0 else t1
    ov = ah1 + bh0 * ar10 + bh1 * ar11 + bh2 * ar12 - dVal
    if ov < 0:
        return ov
    if ov < depth:
        depth = ov

    dVal = -t2 if t2 < 0 else t2
    ov = ah2 + bh0 * ar20 + bh1 * ar21 + bh2 * ar22 - dVal
    if ov < 0:
        return ov
    if ov < depth:
        depth = ov

    # Axes 3..5: L = B0, B1, B2
    dVal = t0 * r00 + t1 * r10 + t2 * r20
    if dVal < 0:
        dVal = -dVal
    ov = ah0 * ar00 + ah1 * ar10 + ah2 * ar20 + bh0 - dVal
    if ov < 0:
        return ov
    if ov < depth:
        depth = ov

    dVal = t0 * r01 + t1 * r11 + t2 * r21
    if dVal < 0:
        dVal = -dVal
    ov = ah0 * ar01 + ah1 * ar11 + ah2 * ar21 + bh1 - dVal
    if ov < 0:
        return ov
    if ov < depth:
        depth = ov

    dVal = t0 * r02 + t1 * r12 + t2 * r22
    if dVal < 0:
        dVal = -dVal
    ov = ah0 * ar02 + ah1 * ar12 + ah2 * ar22 + bh2 - dVal
    if ov < 0:
        return ov
    if ov < depth:
        depth = ov

    # Axes 6..8: L = A0 x B0, A0 x B1, A0 x B2
    lenSq = r10 * r10 + r20 * r20
    if lenSq >= 1e-18:
        dVal = t2 * r10 - t1 * r20
        if dVal < 0:
            dVal = -dVal
        ov = div(ah1 * ar20 + ah2 * ar10 + bh1 * ar02 + bh2 * ar01 - dVal, math.sqrt(lenSq))
        if ov < 0:
            return ov
        if ov < depth:
            depth = ov

    lenSq = r11 * r11 + r21 * r21
    if lenSq >= 1e-18:
        dVal = t2 * r11 - t1 * r21
        if dVal < 0:
            dVal = -dVal
        ov = div(ah1 * ar21 + ah2 * ar11 + bh0 * ar02 + bh2 * ar00 - dVal, math.sqrt(lenSq))
        if ov < 0:
            return ov
        if ov < depth:
            depth = ov

    lenSq = r12 * r12 + r22 * r22
    if lenSq >= 1e-18:
        dVal = t2 * r12 - t1 * r22
        if dVal < 0:
            dVal = -dVal
        ov = div(ah1 * ar22 + ah2 * ar12 + bh0 * ar01 + bh1 * ar00 - dVal, math.sqrt(lenSq))
        if ov < 0:
            return ov
        if ov < depth:
            depth = ov

    # Axes 9..11: L = A1 x B0, A1 x B1, A1 x B2
    lenSq = r20 * r20 + r00 * r00
    if lenSq >= 1e-18:
        dVal = t0 * r20 - t2 * r00
        if dVal < 0:
            dVal = -dVal
        ov = div(ah0 * ar20 + ah2 * ar00 + bh1 * ar12 + bh2 * ar11 - dVal, math.sqrt(lenSq))
        if ov < 0:
            return ov
        if ov < depth:
            depth = ov

    lenSq = r21 * r21 + r01 * r01
    if lenSq >= 1e-18:
        dVal = t0 * r21 - t2 * r01
        if dVal < 0:
            dVal = -dVal
        ov = div(ah0 * ar21 + ah2 * ar01 + bh0 * ar12 + bh2 * ar10 - dVal, math.sqrt(lenSq))
        if ov < 0:
            return ov
        if ov < depth:
            depth = ov

    lenSq = r22 * r22 + r02 * r02
    if lenSq >= 1e-18:
        dVal = t0 * r22 - t2 * r02
        if dVal < 0:
            dVal = -dVal
        ov = div(ah0 * ar22 + ah2 * ar02 + bh0 * ar11 + bh1 * ar10 - dVal, math.sqrt(lenSq))
        if ov < 0:
            return ov
        if ov < depth:
            depth = ov

    # Axes 12..14: L = A2 x B0, A2 x B1, A2 x B2
    lenSq = r00 * r00 + r10 * r10
    if lenSq >= 1e-18:
        dVal = t1 * r00 - t0 * r10
        if dVal < 0:
            dVal = -dVal
        ov = div(ah0 * ar10 + ah1 * ar00 + bh1 * ar22 + bh2 * ar21 - dVal, math.sqrt(lenSq))
        if ov < 0:
            return ov
        if ov < depth:
            depth = ov

    lenSq = r01 * r01 + r11 * r11
    if lenSq >= 1e-18:
        dVal = t1 * r01 - t0 * r11
        if dVal < 0:
            dVal = -dVal
        ov = div(ah0 * ar11 + ah1 * ar01 + bh0 * ar22 + bh2 * ar20 - dVal, math.sqrt(lenSq))
        if ov < 0:
            return ov
        if ov < depth:
            depth = ov

    lenSq = r02 * r02 + r12 * r12
    if lenSq >= 1e-18:
        dVal = t1 * r02 - t0 * r12
        if dVal < 0:
            dVal = -dVal
        ov = div(ah0 * ar12 + ah1 * ar02 + bh0 * ar21 + bh1 * ar20 - dVal, math.sqrt(lenSq))
        if ov < 0:
            return ov
        if ov < depth:
            depth = ov

    return depth

_satScratchA = Float64Array(OBB_STRIDE)
_satScratchB = Float64Array(OBB_STRIDE)

def fillScratchOBB(obb, out):
    out[0] = obb.c[0]
    out[1] = obb.c[1]
    out[2] = obb.c[2]
    out[3] = obb.u[0][0]
    out[4] = obb.u[0][1]
    out[5] = obb.u[0][2]
    out[6] = obb.u[1][0]
    out[7] = obb.u[1][1]
    out[8] = obb.u[1][2]
    out[9] = obb.u[2][0]
    out[10] = obb.u[2][1]
    out[11] = obb.u[2][2]
    out[12] = obb.h[0]
    out[13] = obb.h[1]
    out[14] = obb.h[2]
    return out

def satOBB(a, b):
    """Convenience wrapper for `{ c, u, h }` or `{ flat }` OBB objects.
    Zero heap allocations in both fast (`flat`) and plain-object paths.
    """
    fa = a.flat or fillScratchOBB(a, _satScratchA)
    fb = b.flat or fillScratchOBB(b, _satScratchB)
    return satOBBScalar(fa, 0, fb, 0)

# ── Flat Int32Array 2D Spatial Hash Grid Broadphase ─────────────────────────
def nextPow2(n):
    p = 1
    while p < n:
        p = js_i32((p & 0xFFFFFFFF) << 1 & 0xFFFFFFFF)
    return p

class SpatialHash2D(Base):
    """Zero-GC flat Int32Array uniform 2D spatial hash grid (XZ plane).

    Uses open-chaining linked lists backed by flat typed arrays and a monotonic
    Uint32Array deduplication stamp so clear(), insert(), and query() perform
    zero heap allocations in steady state.
    """

    def __init__(self, opts=undefined):
        cellSize, buckets, initialEntries, initialItems, maxCellsPerItem = fields(opts, cellSize=0.5, buckets=4096,
            initialEntries=4096, initialItems=1024, maxCellsPerItem=256)
        bCount = nextPow2(max_pair(16, math.floor(buckets)))
        self._cellSize = max_pair(1e-4, got if truthy(got := number(cellSize)) else 0.5)
        self._invCell = div(1, self._cellSize)
        self._buckets = bCount
        self._mask = bCount - 1
        self._maxCellsPerItem = max_pair(16, math.floor(maxCellsPerItem))

        self._head = Int32Array(bCount)
        fill(self._head, -1)

        capE = max_pair(64, math.floor(initialEntries))
        self._next = Int32Array(capE)
        self._item = Int32Array(capE)
        self._entryCount = 0

        self._stamp = Uint32Array(max_pair(64, math.floor(initialItems)))
        self._queryId = 1

        self._oversized = Int32Array(64)
        self._oversizedCount = 0

    @property
    def cellSize(self):
        return self._cellSize

    @property
    def entryCount(self):
        return self._entryCount

    def clear(self, cellSize=undefined, *_):
        if cellSize is undefined:
            cellSize = None
        if not nil(cellSize) and is_finite(cellSize) and number(cellSize) > 1e-4:
            self._cellSize = cellSize
            self._invCell = 1 / cellSize
        fill(self._head, -1)
        self._entryCount = 0
        self._oversizedCount = 0

    def _ensureStamp(self, id):
        if id < length(self._stamp):
            return
        grown = Uint32Array(nextPow2(id + 1))
        grown.set(self._stamp)
        self._stamp = grown

    def _growEntries(self, minNeeded):
        cap = length(self._next)
        while cap < minNeeded:
            cap = js_i32(u32(cap) << 1 & 0xFFFFFFFF)
        nextBuf = Int32Array(cap)
        itemBuf = Int32Array(cap)
        nextBuf.set(self._next)
        itemBuf.set(self._item)
        self._next = nextBuf
        self._item = itemBuf

    def insert(self, id, minX, minZ, maxX, maxZ):
        if id >= length(self._stamp):
            self._ensureStamp(id)
        inv = self._invCell
        cx0 = math.floor(minX * inv)
        cx1 = math.floor(maxX * inv)
        cz0 = math.floor(minZ * inv)
        cz1 = math.floor(maxZ * inv)
        spanX = cx1 - cx0 + 1
        spanZ = cz1 - cz0 + 1
        totalCells = spanX * spanZ

        if totalCells <= 0:
            return
        if totalCells > self._maxCellsPerItem:
            if self._oversizedCount >= length(self._oversized):
                grown = Int32Array(js_i32(u32(length(self._oversized)) << 1 & 0xFFFFFFFF))
                grown.set(self._oversized)
                self._oversized = grown
            self._oversized[bump(self, "_oversizedCount", 1)] = id
            return

        needed = self._entryCount + totalCells
        if needed > length(self._next):
            self._growEntries(needed)

        head = self._head
        next_ = self._next
        item = self._item
        mask = self._mask
        cursor = self._entryCount

        for cz in range(cz0, cz1 + 1):
            hz = imul(cz, 19349663)
            for cx in range(cx0, cx1 + 1):
                h = js_i32((u32(cx) * 73856093 & 0xFFFFFFFF ^ hz) & u32(mask))
                item[cursor] = id
                next_[cursor] = head[h]
                head[h] = cursor
                cursor += 1
        self._entryCount = cursor

    def query(self, minX, minZ, maxX, maxZ, callback):
        """Visits every unique item id overlapping [minX..maxX] x [minZ..maxZ].
        Returning `false` from `callback(id)` terminates the query early.
        """
        qid = self._queryId + 1
        if qid >= 0xffffffff:
            fill(self._stamp, 0)
            qid = 1
        self._queryId = qid

        stamp = self._stamp
        oversizedCount = self._oversizedCount
        if oversizedCount > 0:
            oversized = self._oversized
            for i in irange(oversizedCount):
                id = oversized[i]
                if at(stamp, id) != qid:
                    stamp[id] = qid
                    if callback(id) is False:
                        return

        inv = self._invCell
        cx0 = math.floor(minX * inv)
        cx1 = math.floor(maxX * inv)
        cz0 = math.floor(minZ * inv)
        cz1 = math.floor(maxZ * inv)

        head = self._head
        next_ = self._next
        item = self._item
        mask = self._mask

        for cz in range(cz0, cz1 + 1):
            hz = imul(cz, 19349663)
            for cx in range(cx0, cx1 + 1):
                e = head[js_i32((u32(cx) * 73856093 & 0xFFFFFFFF ^ hz) & u32(mask))]
                while e != -1:
                    id = item[e]
                    if at(stamp, id) != qid:
                        stamp[id] = qid
                        if callback(id) is False:
                            return
                    e = next_[e]

    def queryInto(self, minX, minZ, maxX, maxZ, out, filterMinId=undefined):
        """Collects unique overlapping item ids into a caller-supplied Int32Array or Array
        (zero allocations when `out` is large enough). Returns number of written ids.
        """
        if filterMinId is undefined:
            filterMinId = -math.inf
        qid = self._queryId + 1
        if qid >= 0xffffffff:
            fill(self._stamp, 0)
            qid = 1
        self._queryId = qid

        stamp = self._stamp
        count = 0

        oversizedCount = self._oversizedCount
        if oversizedCount > 0:
            oversized = self._oversized
            for i in irange(oversizedCount):
                id = oversized[i]
                if id > filterMinId and at(stamp, id) != qid:
                    stamp[id] = qid
                    out[(count := count + 1) - 1] = id

        inv = self._invCell
        cx0 = math.floor(minX * inv)
        cx1 = math.floor(maxX * inv)
        cz0 = math.floor(minZ * inv)
        cz1 = math.floor(maxZ * inv)

        head = self._head
        next_ = self._next
        item = self._item
        mask = self._mask

        for cz in range(cz0, cz1 + 1):
            hz = imul(cz, 19349663)
            for cx in range(cx0, cx1 + 1):
                e = head[js_i32((u32(cx) * 73856093 & 0xFFFFFFFF ^ hz) & u32(mask))]
                while e != -1:
                    id = item[e]
                    if id > filterMinId and at(stamp, id) != qid:
                        stamp[id] = qid
                        out[(count := count + 1) - 1] = id
                    e = next_[e]
        return count

    def stats(self):
        return Obj(buckets=self._buckets, cellSize=self._cellSize, entries=self._entryCount,
            oversized=self._oversizedCount)

# ── Akenine-Möller Triangle-vs-AABB Narrowphase (Zero-Alloc 13-Axis SAT) ────
def triBoxOverlap(cx, cy, cz, hx, hy, hz, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z):
    """Exact Akenine-Möller (2001) triangle-vs-AABB overlap test in pure scalar registers.
    Box is defined by center (cx, cy, cz) and non-negative half-extents (hx, hy, hz).
    """
    # Translate triangle so AABB is centered at origin
    ax = v0x - cx
    ay = v0y - cy
    az = v0z - cz
    bx = v1x - cx
    by = v1y - cy
    bz = v1z - cz
    gx = v2x - cx
    gy = v2y - cy
    gz = v2z - cz

    # 3 AABB face-normal tests (quick reject first)
    mn = (ax if ax < gx else gx) if ax < bx else bx if bx < gx else gx
    mx = (ax if ax > gx else gx) if ax > bx else bx if bx > gx else gx
    if mn > hx or mx < -hx:
        return False

    mn = (ay if ay < gy else gy) if ay < by else by if by < gy else gy
    mx = (ay if ay > gy else gy) if ay > by else by if by > gy else gy
    if mn > hy or mx < -hy:
        return False

    mn = (az if az < gz else gz) if az < bz else bz if bz < gz else gz
    mx = (az if az > gz else gz) if az > bz else bz if bz > gz else gz
    if mn > hz or mx < -hz:
        return False

    # Triangle edges
    e0x = bx - ax
    e0y = by - ay
    e0z = bz - az
    e1x = gx - bx
    e1y = gy - by
    e1z = gz - bz
    e2x = ax - gx
    e2y = ay - gy
    e2z = az - gz

    p0 = p1 = rad = undefined
    fex = fey = fez = undefined

    # Edge e0 (a and b project identically, g is odd vertex)
    fex = -e0x if e0x < 0 else e0x
    fey = -e0y if e0y < 0 else e0y
    fez = -e0z if e0z < 0 else e0z

    # X x e0
    p0 = e0z * ay - e0y * az
    p1 = e0z * gy - e0y * gz
    rad = fez * hy + fey * hz
    if (p0 if p0 < p1 else p1) > rad or (p0 if p0 > p1 else p1) < -rad:
        return False

    # Y x e0
    p0 = -e0z * ax + e0x * az
    p1 = -e0z * gx + e0x * gz
    rad = fez * hx + fex * hz
    if (p0 if p0 < p1 else p1) > rad or (p0 if p0 > p1 else p1) < -rad:
        return False

    # Z x e0
    p0 = e0y * bx - e0x * by
    p1 = e0y * gx - e0x * gy
    rad = fey * hx + fex * hy
    if (p0 if p0 < p1 else p1) > rad or (p0 if p0 > p1 else p1) < -rad:
        return False

    # Edge e1 (b and g project identically, a is odd vertex)
    fex = -e1x if e1x < 0 else e1x
    fey = -e1y if e1y < 0 else e1y
    fez = -e1z if e1z < 0 else e1z

    # X x e1
    p0 = e1z * ay - e1y * az
    p1 = e1z * gy - e1y * gz
    rad = fez * hy + fey * hz
    if (p0 if p0 < p1 else p1) > rad or (p0 if p0 > p1 else p1) < -rad:
        return False

    # Y x e1
    p0 = -e1z * ax + e1x * az
    p1 = -e1z * gx + e1x * gz
    rad = fez * hx + fex * hz
    if (p0 if p0 < p1 else p1) > rad or (p0 if p0 > p1 else p1) < -rad:
        return False

    # Z x e1
    p0 = e1y * ax - e1x * ay
    p1 = e1y * bx - e1x * by
    rad = fey * hx + fex * hy
    if (p0 if p0 < p1 else p1) > rad or (p0 if p0 > p1 else p1) < -rad:
        return False

    # Edge e2 (g and a project identically, b is odd vertex)
    fex = -e2x if e2x < 0 else e2x
    fey = -e2y if e2y < 0 else e2y
    fez = -e2z if e2z < 0 else e2z

    # X x e2
    p0 = e2z * ay - e2y * az
    p1 = e2z * by - e2y * bz
    rad = fez * hy + fey * hz
    if (p0 if p0 < p1 else p1) > rad or (p0 if p0 > p1 else p1) < -rad:
        return False

    # Y x e2
    p0 = -e2z * ax + e2x * az
    p1 = -e2z * bx + e2x * bz
    rad = fez * hx + fex * hz
    if (p0 if p0 < p1 else p1) > rad or (p0 if p0 > p1 else p1) < -rad:
        return False

    # Z x e2
    p0 = e2y * bx - e2x * by
    p1 = e2y * gx - e2x * gy
    rad = fey * hx + fex * hy
    if (p0 if p0 < p1 else p1) > rad or (p0 if p0 > p1 else p1) < -rad:
        return False

    # 1 Triangle plane-vs-AABB test
    nx = e0y * e1z - e0z * e1y
    ny = e0z * e1x - e0x * e1z
    nz = e0x * e1y - e0y * e1x
    r = hx * (-nx if nx < 0 else nx) + hy * (-ny if ny < 0 else ny) + hz * (-nz if nz < 0 else nz)
    s = nx * ax + ny * ay + nz * az
    return (-s if s < 0 else s) <= r

def triangleAABBIntersect(S, offset, min_, max_):
    """Array wrapper for Akenine-Möller triangle-vs-AABB test.
    `S` is a flat triangle soup (9 numbers per triangle starting at `offset`).
    """
    cx = (min_[0] + max_[0]) * 0.5
    cy = (min_[1] + max_[1]) * 0.5
    cz = (min_[2] + max_[2]) * 0.5
    hx = (max_[0] - min_[0]) * 0.5
    hy = (max_[1] - min_[1]) * 0.5
    hz = (max_[2] - min_[2]) * 0.5
    return triBoxOverlap(cx, cy, cz, hx, hy, hz, S[offset], S[offset + 1], S[offset + 2], S[offset + 3], S[offset + 4],
        S[offset + 5], S[offset + 6], S[offset + 7], S[offset + 8])

def createTriangleBoxProbe(geometry):
    """Compile a triangle-surface probe for a rigid, indexed or non-indexed mesh.
    Pass the current mesh-to-box affine Matrix4 on each query. Bounds and inset
    are in box-local units. A positive inset permits shallow surface contact.
    Vertex buffers may deform in place. Rebuild the probe if topology changes.
    """
    positions = geometry.getAttribute("position")
    index = geometry.getIndex()
    count = index.count if index else positions.count
    if rem(count, 3) != 0:
        raise RangeError("Expected complete triangles")
    transformed = Float64Array(positions.count * 3)
    offsets = Uint32Array(count)
    for i in irange(count):
        vertex = index.getX(i) if index else i
        if not is_integer(vertex) or vertex < 0 or vertex >= positions.count:
            raise RangeError("Invalid triangle index")
        offsets[i] = vertex * 3

    def intersects_2(meshToBox=undefined, min_=undefined, max_=undefined, inset=undefined, *_):
        if inset is undefined:
            inset = 0
        hx = (max_.x - min_.x) * 0.5 - inset
        hy = (max_.y - min_.y) * 0.5 - inset
        hz = (max_.z - min_.z) * 0.5 - inset
        if not (inset >= 0 and hx > 0 and hy > 0 and hz > 0 and is_finite(hx + hy + hz)):
            raise RangeError("Expected a finite box with positive interior after inset")
        m = meshToBox.elements
        tx = m[12] - (min_.x + max_.x) * 0.5
        ty = m[13] - (min_.y + max_.y) * 0.5
        tz = m[14] - (min_.z + max_.z) * 0.5
        v = transformed
        i = 0
        j = 0
        while i < positions.count:
            x = positions.getX(i)
            y = positions.getY(i)
            z = positions.getZ(i)
            v[j] = m[0] * x + m[4] * y + m[8] * z + tx
            v[j + 1] = m[1] * x + m[5] * y + m[9] * z + ty
            v[j + 2] = m[2] * x + m[6] * y + m[10] * z + tz
            i += 1
            j += 3
        for i in irange(0, count, 3):
            a = offsets[i]
            b = offsets[i + 1]
            c = offsets[i + 2]
            if triBoxOverlap(0, 0, 0, hx, hy, hz, v[a], v[a + 1], v[a + 2], v[b], v[b + 1], v[b + 2], v[c], v[c + 1],
                    v[c + 2]):
                return True
        return False
    return intersects_2

# ── Triangle-vs-Triangle Narrowphase (Akenine-Möller 1997, Zero-Alloc) ──────
_iv = Float64Array(5)
_iu = Float64Array(5)

def computeInterval(vv0, vv1, vv2, d0, d1, d2, d0d1, d0d2, out):
    if d0d1 > 0:
        out[0] = vv2
        out[1] = (vv0 - vv2) * d2
        out[2] = (vv1 - vv2) * d2
        out[3] = d2 - d0
        out[4] = d2 - d1
        return True
    if d0d2 > 0:
        out[0] = vv1
        out[1] = (vv0 - vv1) * d1
        out[2] = (vv2 - vv1) * d1
        out[3] = d1 - d0
        out[4] = d1 - d2
        return True
    if d1 * d2 > 0 or d0 != 0:
        out[0] = vv0
        out[1] = (vv1 - vv0) * d0
        out[2] = (vv2 - vv0) * d0
        out[3] = d0 - d1
        out[4] = d0 - d2
        return True
    if d1 != 0:
        out[0] = vv1
        out[1] = (vv0 - vv1) * d1
        out[2] = (vv2 - vv1) * d1
        out[3] = d1 - d0
        out[4] = d1 - d2
        return True
    if d2 != 0:
        out[0] = vv2
        out[1] = (vv0 - vv2) * d2
        out[2] = (vv1 - vv2) * d2
        out[3] = d2 - d0
        out[4] = d2 - d1
        return True
    return False

# Triangles are 9-number slices of flat arrays. Coplanar pairs count as resting contact, not intersection.
def triTriIntersect(A, ia, B, ib, eps=1e-7):
    v0x = A[ia]
    v0y = at(A, ia + 1)
    v0z = at(A, ia + 2)
    v1x = at(A, ia + 3)
    v1y = at(A, ia + 4)
    v1z = at(A, ia + 5)
    v2x = at(A, ia + 6)
    v2y = at(A, ia + 7)
    v2z = at(A, ia + 8)
    u0x = B[ib]
    u0y = at(B, ib + 1)
    u0z = at(B, ib + 2)
    u1x = at(B, ib + 3)
    u1y = at(B, ib + 4)
    u1z = at(B, ib + 5)
    u2x = at(B, ib + 6)
    u2y = at(B, ib + 7)
    u2z = at(B, ib + 8)

    e1x = v1x - v0x
    e1y = v1y - v0y
    e1z = v1z - v0z
    e2x = v2x - v0x
    e2y = v2y - v0y
    e2z = v2z - v0z
    n1x = e1y * e2z - e1z * e2y
    n1y = e1z * e2x - e1x * e2z
    n1z = e1x * e2y - e1y * e2x
    len_ = math.sqrt(n1x * n1x + n1y * n1y + n1z * n1z)
    if len_ < 1e-14:
        return False
    n1x = div(n1x, len_)
    n1y = div(n1y, len_)
    n1z = div(n1z, len_)
    d1 = -(n1x * v0x + n1y * v0y + n1z * v0z)

    du0 = n1x * u0x + n1y * u0y + n1z * u0z + d1
    du1 = n1x * u1x + n1y * u1y + n1z * u1z + d1
    du2 = n1x * u2x + n1y * u2y + n1z * u2z + d1
    if abs(du0) < eps:
        du0 = 0
    if abs(du1) < eps:
        du1 = 0
    if abs(du2) < eps:
        du2 = 0
    du0du1 = du0 * du1
    du0du2 = du0 * du2
    if du0du1 > 0 and du0du2 > 0:
        return False

    e1x = u1x - u0x

    e1y = u1y - u0y

    e1z = u1z - u0z
    e2x = u2x - u0x
    e2y = u2y - u0y
    e2z = u2z - u0z
    n2x = e1y * e2z - e1z * e2y
    n2y = e1z * e2x - e1x * e2z
    n2z = e1x * e2y - e1y * e2x
    len_ = math.sqrt(n2x * n2x + n2y * n2y + n2z * n2z)
    if len_ < 1e-14:
        return False
    n2x = div(n2x, len_)
    n2y = div(n2y, len_)
    n2z = div(n2z, len_)
    d2 = -(n2x * u0x + n2y * u0y + n2z * u0z)

    dv0 = n2x * v0x + n2y * v0y + n2z * v0z + d2
    dv1 = n2x * v1x + n2y * v1y + n2z * v1z + d2
    dv2 = n2x * v2x + n2y * v2y + n2z * v2z + d2
    if abs(dv0) < eps:
        dv0 = 0
    if abs(dv1) < eps:
        dv1 = 0
    if abs(dv2) < eps:
        dv2 = 0
    dv0dv1 = dv0 * dv1
    dv0dv2 = dv0 * dv2
    if dv0dv1 > 0 and dv0dv2 > 0:
        return False

    dx = abs(n1y * n2z - n1z * n2y)
    dy = abs(n1z * n2x - n1x * n2z)
    dz = abs(n1x * n2y - n1y * n2x)
    vp0 = vp1 = vp2 = up0 = up1 = up2 = undefined
    if dx >= dy and dx >= dz:
        vp0 = v0x
        vp1 = v1x
        vp2 = v2x
        up0 = u0x
        up1 = u1x
        up2 = u2x
    elif dy >= dz:
        vp0 = v0y
        vp1 = v1y
        vp2 = v2y
        up0 = u0y
        up1 = u1y
        up2 = u2y
    else:
        vp0 = v0z
        vp1 = v1z
        vp2 = v2z
        up0 = u0z
        up1 = u1z
        up2 = u2z

    if not computeInterval(vp0, vp1, vp2, dv0, dv1, dv2, dv0dv1, dv0dv2, _iv):
        return False
    if not computeInterval(up0, up1, up2, du0, du1, du2, du0du1, du0du2, _iu):
        return False

    xx = _iv[3] * _iv[4]
    yy = _iu[3] * _iu[4]
    xxyy = xx * yy
    tmp = _iv[0] * xxyy
    a0 = tmp + _iv[1] * _iv[4] * yy
    a1 = tmp + _iv[2] * _iv[3] * yy
    tmp = _iu[0] * xxyy
    b0 = tmp + _iu[1] * xx * _iu[4]
    b1 = tmp + _iu[2] * xx * _iu[3]
    if a0 > a1:
        t = a0
        a0 = a1
        a1 = t
    if b0 > b1:
        t = b0
        b0 = b1
        b1 = t
    return not (a1 < b0 or b1 < a0)

_triIdxA = Int32Array(256)
_triIdxB = Int32Array(256)
_triBoxB = Float32Array(256 * 6)

def ensureTriBuf(buf, needed, Ctor):
    if length(buf) >= needed:
        return buf
    cap = length(buf)
    while cap < needed:
        cap = js_i32(u32(cap) << 1 & 0xFFFFFFFF)
    return Ctor(cap)

# Counts intersecting triangle pairs between two world-space triangle soups, culled to their shared AABB.
def countTriangleIntersections(A, B, limit=1):
    global _triIdxA, _triIdxB, _triBoxB
    a0 = math.inf
    a1 = math.inf
    a2 = math.inf
    a3 = -math.inf
    a4 = -math.inf
    a5 = -math.inf
    for i in range(0, len(A), 3):
        x = A[i]
        y = at(A, i + 1)
        z = at(A, i + 2)
        if x < a0:
            a0 = x
        if x > a3:
            a3 = x
        if y < a1:
            a1 = y
        if y > a4:
            a4 = y
        if z < a2:
            a2 = z
        if z > a5:
            a5 = z
    b0 = math.inf
    b1 = math.inf
    b2 = math.inf
    b3 = -math.inf
    b4 = -math.inf
    b5 = -math.inf
    for i in range(0, len(B), 3):
        x = B[i]
        y = at(B, i + 1)
        z = at(B, i + 2)
        if x < b0:
            b0 = x
        if x > b3:
            b3 = x
        if y < b1:
            b1 = y
        if y > b4:
            b4 = y
        if z < b2:
            b2 = z
        if z > b5:
            b5 = z
    loX = a0 if a0 > b0 else b0
    loY = a1 if a1 > b1 else b1
    loZ = a2 if a2 > b2 else b2
    hiX = a3 if a3 < b3 else b3
    hiY = a4 if a4 < b4 else b4
    hiZ = a5 if a5 < b5 else b5
    if loX > hiX or loY > hiY or loZ > hiZ:
        return 0

    maxTa = js_i32(whole(len(A) / 9))
    maxTb = js_i32(whole(len(B) / 9))
    _triIdxA = ensureTriBuf(_triIdxA, maxTa, Int32Array)
    _triIdxB = ensureTriBuf(_triIdxB, maxTb, Int32Array)
    _triBoxB = ensureTriBuf(_triBoxB, maxTb * 6, Float32Array)

    na = 0
    for i in range(0, len(A), 9):
        x0 = js_min_(A[i], A[i + 3], A[i + 6])
        x1 = js_max_(A[i], A[i + 3], A[i + 6])
        if x1 < loX or x0 > hiX:
            continue
        y0 = js_min_(A[i + 1], A[i + 4], A[i + 7])
        y1 = js_max_(A[i + 1], A[i + 4], A[i + 7])
        if y1 < loY or y0 > hiY:
            continue
        z0 = js_min_(A[i + 2], A[i + 5], A[i + 8])
        z1 = js_max_(A[i + 2], A[i + 5], A[i + 8])
        if z1 < loZ or z0 > hiZ:
            continue
        _triIdxA[(na := na + 1) - 1] = i
    if na == 0:
        return 0

    nb = 0
    for i in range(0, len(B), 9):
        x0 = js_min_(B[i], B[i + 3], B[i + 6])
        x1 = js_max_(B[i], B[i + 3], B[i + 6])
        if x1 < loX or x0 > hiX:
            continue
        y0 = js_min_(B[i + 1], B[i + 4], B[i + 7])
        y1 = js_max_(B[i + 1], B[i + 4], B[i + 7])
        if y1 < loY or y0 > hiY:
            continue
        z0 = js_min_(B[i + 2], B[i + 5], B[i + 8])
        z1 = js_max_(B[i + 2], B[i + 5], B[i + 8])
        if z1 < loZ or z0 > hiZ:
            continue
        o = nb * 6
        _triBoxB[o] = x0
        _triBoxB[o + 1] = y0
        _triBoxB[o + 2] = z0
        _triBoxB[o + 3] = x1
        _triBoxB[o + 4] = y1
        _triBoxB[o + 5] = z1
        _triIdxB[(nb := nb + 1) - 1] = i
    if nb == 0:
        return 0

    hits = 0
    for p in range(na):
        i = _triIdxA[p]
        x0 = js_min_(A[i], A[i + 3], A[i + 6])
        x1 = js_max_(A[i], A[i + 3], A[i + 6])
        y0 = js_min_(A[i + 1], A[i + 4], A[i + 7])
        y1 = js_max_(A[i + 1], A[i + 4], A[i + 7])
        z0 = js_min_(A[i + 2], A[i + 5], A[i + 8])
        z1 = js_max_(A[i + 2], A[i + 5], A[i + 8])
        for j in range(nb):
            o = j * 6
            if x1 < _triBoxB[o] or x0 > _triBoxB[o + 3] or y1 < _triBoxB[o + 1] or y0 > _triBoxB[o
                    + 4] or z1 < _triBoxB[o + 2] or z0 > _triBoxB[o + 5]:
                continue
            if triTriIntersect(A, i, B, _triIdxB[j]):
                hits += 1
                if hits >= limit:
                    return hits
    return hits

# ── Möller-Trumbore Ray-Triangle Intersection ───────────────────────────────
def rayTriangle(ox, oy, oz, dx, dy, dz, S, i):
    e1x = S[i + 3] - S[i]
    e1y = S[i + 4] - S[i + 1]
    e1z = S[i + 5] - S[i + 2]
    e2x = S[i + 6] - S[i]
    e2y = S[i + 7] - S[i + 1]
    e2z = S[i + 8] - S[i + 2]
    px = dy * e2z - dz * e2y
    py = dz * e2x - dx * e2z
    pz = dx * e2y - dy * e2x
    det = e1x * px + e1y * py + e1z * pz
    if abs(det) < 1e-12:
        return -1
    inv = div(1, det)
    tx = ox - S[i]
    ty = oy - S[i + 1]
    tz = oz - S[i + 2]
    u = (tx * px + ty * py + tz * pz) * inv
    if u < 0 or u > 1:
        return -1
    qx = ty * e1z - tz * e1y
    qy = tz * e1x - tx * e1z
    qz = tx * e1y - ty * e1x
    v = (dx * qx + dy * qy + dz * qz) * inv
    if v < 0 or u + v > 1:
        return -1
    return (e2x * qx + e2y * qy + e2z * qz) * inv

# ── Flat Local-Space Float32Array AABB BVH (Ray Occlusion Accelerator) ──────
_bvhStack = Int32Array(64)

def buildTriBVH(geometry, leafSize=4, rangeStart=undefined, rangeCount=undefined):
    """Builds a contiguous 32-byte/node flat AABB BVH over a triangle BufferGeometry
    in local space (median-axis split, leaf size <= 4).
    """
    if rangeStart is undefined:
        rangeStart = 0
    if rangeCount is undefined:
        rangeCount = None
    pos = geometry.attributes.position
    idx = geometry.index
    fullCount = idx.count if idx else pos.count
    startOffset = max_pair(0, js_i32(rangeStart))
    count = max_pair(0, fullCount - startOffset) if nil(rangeCount) else max_pair(0, min_pair(js_i32(rangeCount),
        fullCount - startOffset))
    triCount = js_i32(count / 3)
    if triCount == 0:
        return None

    rawTris = Float32Array(triCount * 9)
    centroids = Float32Array(triCount * 3)
    order = Int32Array(triCount)

    for t in range(triCount):
        order[t] = t
        base = startOffset + t * 3
        i0 = idx.getX(base) if idx else base
        i1 = idx.getX(base + 1) if idx else base + 1
        i2 = idx.getX(base + 2) if idx else base + 2
        x0 = pos.getX(i0)
        y0 = pos.getY(i0)
        z0 = pos.getZ(i0)
        x1 = pos.getX(i1)
        y1 = pos.getY(i1)
        z1 = pos.getZ(i1)
        x2 = pos.getX(i2)
        y2 = pos.getY(i2)
        z2 = pos.getZ(i2)
        o = t * 9
        rawTris[o] = x0
        rawTris[o + 1] = y0
        rawTris[o + 2] = z0
        rawTris[o + 3] = x1
        rawTris[o + 4] = y1
        rawTris[o + 5] = z1
        rawTris[o + 6] = x2
        rawTris[o + 7] = y2
        rawTris[o + 8] = z2
        co = t * 3
        centroids[co] = (x0 + x1 + x2) / 3
        centroids[co + 1] = (y0 + y1 + y2) / 3
        centroids[co + 2] = (z0 + z1 + z2) / 3

    maxNodes = max_pair(1, 2 * triCount)
    nodesBuf = ArrayBuffer(maxNodes * 32)
    nodesF32 = Float32Array(nodesBuf)
    nodesI32 = Int32Array(nodesBuf)
    nodeCount = 0

    def buildNode(start, end):
        nonlocal nodeCount
        nodeIdx = (nodeCount := nodeCount + 1) - 1
        off = nodeIdx * 8
        minX = math.inf
        minY = math.inf
        minZ = math.inf
        maxX = -math.inf
        maxY = -math.inf
        maxZ = -math.inf
        cMinX = math.inf
        cMinY = math.inf
        cMinZ = math.inf
        cMaxX = -math.inf
        cMaxY = -math.inf
        cMaxZ = -math.inf

        for k in irange(start, end):
            t = order[k]
            o = t * 9
            for v in range(0, 9, 3):
                x = rawTris[o + v]
                y = rawTris[o + v + 1]
                z = rawTris[o + v + 2]
                if x < minX:
                    minX = x
                if x > maxX:
                    maxX = x
                if y < minY:
                    minY = y
                if y > maxY:
                    maxY = y
                if z < minZ:
                    minZ = z
                if z > maxZ:
                    maxZ = z
            co = t * 3
            cx = centroids[co]
            cy = centroids[co + 1]
            cz = centroids[co + 2]
            if cx < cMinX:
                cMinX = cx
            if cx > cMaxX:
                cMaxX = cx
            if cy < cMinY:
                cMinY = cy
            if cy > cMaxY:
                cMaxY = cy
            if cz < cMinZ:
                cMinZ = cz
            if cz > cMaxZ:
                cMaxZ = cz

        nodesF32[off] = minX

        nodesF32[off + 1] = minY

        nodesF32[off + 2] = minZ
        nodesF32[off + 3] = maxX
        nodesF32[off + 4] = maxY
        nodesF32[off + 5] = maxZ

        span = end - start
        if span <= leafSize:
            nodesI32[off + 6] = ~js_i32(start)
            nodesI32[off + 7] = span
            return nodeIdx

        ex = cMaxX - cMinX
        ey = cMaxY - cMinY
        ez = cMaxZ - cMinZ
        axis = 0 if ex >= ey and ex >= ez else 1 if ey >= ez else 2
        split = (cMinX + cMaxX) * 0.5 if axis == 0 else (cMinY + cMaxY) * 0.5 if axis == 1 else (cMinZ + cMaxZ) * 0.5

        i = start
        j = end - 1
        while i <= j:
            if centroids[order[i] * 3 + axis] < split:
                i += 1
            else:
                tmp = order[i]
                order[i] = order[j]
                order[j] = tmp
                j -= 1
        mid = i
        if mid == start or mid == end:
            mid = js_i32(start + end) >> 1

        left = buildNode(start, mid)
        right = buildNode(mid, end)
        nodesI32[off + 6] = left
        nodesI32[off + 7] = right
        return nodeIdx

    buildNode(0, triCount)

    # Reorder triangle soup sequentially for cache-friendly leaf scans
    tris = Float32Array(triCount * 9)
    for k in range(triCount):
        src = order[k] * 9
        dst = k * 9
        for q in range(9):
            tris[dst + q] = rawTris[src + q]

    return Obj(nodesF32=memoryview(nodesF32)[0:nodeCount * 8], nodesI32=memoryview(nodesI32)[0:nodeCount * 8],
        tris=tris, triCount=triCount, version=default(pos.version, 0))

def raycastTriBVHAnyHit(bvh, ox, oy, oz, dx, dy, dz, tMin, tMax):
    """Zero-allocation ray traversal against a flat local-space BVH.
    Returns the first hit parameter t in (tMin, tMax) or -1 if unoccluded.
    """
    f32 = bvh.nodesF32
    i32 = bvh.nodesI32
    tris = bvh.tris
    invX = div(1, dx) if abs(dx) > 1e-18 else -1e18 if dx < 0 else 1e18
    invY = div(1, dy) if abs(dy) > 1e-18 else -1e18 if dy < 0 else 1e18
    invZ = div(1, dz) if abs(dz) > 1e-18 else -1e18 if dz < 0 else 1e18

    sp = 0
    _bvhStack[(sp := sp + 1) - 1] = 0

    while sp > 0:
        off = _bvhStack[(sp := sp - 1)] * 8
        # Slab intersection test
        t1 = (f32[off] - ox) * invX
        t2 = (f32[off + 3] - ox) * invX
        tNear = t1 if t1 < t2 else t2
        tFar = t1 if t1 > t2 else t2

        t1 = (f32[off + 1] - oy) * invY
        t2 = (f32[off + 4] - oy) * invY
        tyNear = t1 if t1 < t2 else t2
        tyFar = t1 if t1 > t2 else t2
        if tyNear > tNear:
            tNear = tyNear
        if tyFar < tFar:
            tFar = tyFar

        t1 = (f32[off + 2] - oz) * invZ
        t2 = (f32[off + 5] - oz) * invZ
        tzNear = t1 if t1 < t2 else t2
        tzFar = t1 if t1 > t2 else t2
        if tzNear > tNear:
            tNear = tzNear
        if tzFar < tFar:
            tFar = tzFar

        if tFar < tNear or tFar < tMin or tNear > tMax:
            continue

        meta0 = at(i32, off + 6)
        if meta0 < 0:
            start = ~js_i32(meta0)
            count = at(i32, off + 7)
            for k in irange(count):
                t = rayTriangle(ox, oy, oz, dx, dy, dz, tris, (start + k) * 9)
                if t > tMin and t < tMax:
                    return t
        else:
            if sp + 2 <= len(_bvhStack):
                _bvhStack[(sp := sp + 1) - 1] = i32[off + 7]
                _bvhStack[(sp := sp + 1) - 1] = meta0
    return -1

# ── Watertight Closed-Manifold Verification & Outward Winding ───────────────
# Welds vertices by position, requiring every directed edge to pair with exactly one opposite edge.
def manifoldReport(position, index, start=undefined, count=None):
    if start is undefined:
        start = 0
    total = (length(index) if index else whole(length(position) / 3)) - start if nil(count) else count
    def run(offset=undefined, *_):
        quantum = div(1, 131072)
        ids = Map()
        def weld(i):
            key = text(iround(position[i * 3] / quantum + offset)) + "," + text(iround(position[i * 3 + 1] / quantum
                + offset)) + "," + text(iround(position[i * 3 + 2] / quantum + offset))
            id = ids.get(key)
            if id is undefined:
                id = ids.size
                ids.set(key, id)
            return id
        edges = Map()
        triangles = 0
        for t in irange(start, start + total, 3):
            a = weld(at(index, t) if index else t)
            b = weld(at(index, t + 1) if index else t + 1)
            c = weld(at(index, t + 2) if index else t + 2)
            if a == b or b == c or a == c:
                continue
            triangles += 1
            k0 = a * 4194304.0 + b
            k1 = b * 4194304.0 + c
            k2 = c * 4194304.0 + a
            edges.set(k0, (edges.get(k0) or 0) + 1)
            edges.set(k1, (edges.get(k1) or 0) + 1)
            edges.set(k2, (edges.get(k2) or 0) + 1)
        boundary = 0
        nonManifold = 0
        for key, n in edges:
            p = math.floor(key / 4194304)
            q = rem(key, 4194304)
            back = edges.get(q * 4194304.0 + p) or 0
            if n > 1:
                nonManifold += 1
            elif back != 1:
                boundary += 1
        return Obj(closed=boundary == 0 and nonManifold == 0, boundary=boundary, nonManifold=nonManifold,
            triangles=triangles)
    first = run(0)
    if first.closed:
        return first
    second = run(0.5)
    return second if second.closed else first

def signedVolumeOf(position, index, start=undefined, count=None):
    if start is undefined:
        start = 0
    total = (length(index) if index else whole(length(position) / 3)) - start if nil(count) else count
    vol = 0
    for t in irange(start, start + total, 3):
        a = (at(index, t) if index else t) * 3
        b = (at(index, t + 1) if index else t + 1) * 3
        c = (at(index, t + 2) if index else t + 2) * 3
        vol += (position[a] * (position[b + 1] * position[c + 2] - position[b + 2] * position[c + 1]) + position[a + 1]
            * (position[b + 2] * position[c] - position[b] * position[c + 2]) + position[a + 2] * (position[b]
            * position[c + 1] - position[b + 1] * position[c])) / 6
    return vol

def signedVolume(geo):
    """Signed volume of a Three.js BufferGeometry (or raw attribute arrays).
    Positive for outward-wound closed manifolds.
    """
    pos = geo.attributes.position
    idx = geo.index
    return signedVolumeOf(pos.array, idx.array if idx else None, 0, idx.count if idx else pos.count)

def flipWinding(geo):
    """Reverses triangle winding in-place on a BufferGeometry."""
    if truthy(geo.index):
        arr = geo.index.array
        for i in range(0, len(arr), 3):
            t = at(arr, i + 1)
            arr[i + 1] = arr[i + 2]
            arr[i + 2] = t
        geo.index.needsUpdate = True
    else:
        for attr in values(geo.attributes):
            n = attr.itemSize
            a = attr.array
            for i in irange(0, attr.count, 3):
                for k in irange(n):
                    t = a[(i + 1) * n + k]
                    a[(i + 1) * n + k] = a[(i + 2) * n + k]
                    a[(i + 2) * n + k] = t
            attr.needsUpdate = True
    return geo

def ensureOutward(geo):
    """Guarantees outward-facing closed-manifold winding (signedVolume >= 0) while
    preserving seam-free generator normals when present.
    """
    flipped = signedVolume(geo) < 0
    if flipped:
        flipWinding(geo)
    normal = geo.attributes.normal
    if not normal:
        geo.computeVertexNormals()
    elif flipped:
        for i in range(length(normal.array)):
            normal.array[i] = -normal.array[i]
        normal.needsUpdate = True
    return geo

# ── Screen-Space 2D Triangle Rasterization ──────────────────────────────────
def rasterTriangles(tris2d, x0, y0, cell, size=64):
    mask = Uint8Array(size * size)
    invCell = div(1, cell)
    for i in range(0, len(tris2d), 6):
        ax = (tris2d[i] - x0) * invCell
        ay = (tris2d[i + 1] - y0) * invCell
        bx = (tris2d[i + 2] - x0) * invCell
        by = (tris2d[i + 3] - y0) * invCell
        cx = (tris2d[i + 4] - x0) * invCell
        cy = (tris2d[i + 5] - y0) * invCell
        minX = max_pair(0, math.floor(js_min_(ax, bx, cx)))
        maxX = min_pair(size - 1, math.floor(js_max_(ax, bx, cx)))
        minY = max_pair(0, math.floor(js_min_(ay, by, cy)))
        maxY = min_pair(size - 1, math.floor(js_max_(ay, by, cy)))
        if minX > maxX or minY > maxY:
            continue
        area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
        if abs(area) < 1e-9:
            continue
        invArea = div(1, area)
        for gy in irange(minY, maxY, last=True):
            py = gy + 0.5
            row = gy * size
            for gx in irange(minX, maxX, last=True):
                px = gx + 0.5
                w0 = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) * invArea
                if w0 < 0:
                    continue
                w1 = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) * invArea
                if w1 < 0:
                    continue
                w2 = ((ax - cx) * (py - cy) - (ay - cy) * (px - cx)) * invArea
                if w2 >= 0:
                    mask[row + gx] = 1
    return mask

def maskCount(mask):
    n = 0
    for i in range(len(mask)):
        n += mask[i]
    return n

def maskOverlap(a, b):
    n = 0
    for i in range(len(a)):
        n += js_i32(u32(a[i]) & u32(b[i]))
    return n

# Chebyshev dilation by r cells.
def dilateMask(mask, r, size=64):
    cur = mask
    for step in irange(r):
        next_ = Uint8Array(size * size)
        for y in irange(size):
            row = y * size
            for x in irange(size):
                if not at(cur, row + x):
                    continue
                y0 = y - 1 if y > 0 else 0
                y1 = y + 1 if y + 1 < size else size - 1
                x0 = x - 1 if x > 0 else 0
                x1 = x + 1 if x + 1 < size else size - 1
                for ny in irange(y0, y1, last=True):
                    nRow = ny * size
                    for nx in irange(x0, x1, last=True):
                        next_[nRow + nx] = 1
        cur = next_
    return cur

# ── Hard Collision Pure-CPU Zero-GC Math Kernels ────────────────────────────
TWO_PI = 2 * math.pi
_segObbBreaks = Float64Array(8)

def trisInsideBoxThinSafe(tris, obbBuf, off, slack=undefined):
    """Thin-panel-safe triangle-soup vs OBB overlap test (zero allocations).
    Clamps per-axis slack to `Math.min(slack, h * 0.5)` so thin glass panels or
    dividers (`<= 4 mm` thick) never collapse to negative half-extents.
    """
    if slack is undefined:
        slack = 0
    h0 = at(obbBuf, off + 12)
    h1 = at(obbBuf, off + 13)
    h2 = at(obbBuf, off + 14)
    if h0 < 0 or h1 < 0 or h2 < 0:
        return False

    s = slack if slack > 0 else 0
    hx = h0 - (s if s < h0 * 0.5 else h0 * 0.5) if h0 > 0 else 0
    hy = h1 - (s if s < h1 * 0.5 else h1 * 0.5) if h1 > 0 else 0
    hz = h2 - (s if s < h2 * 0.5 else h2 * 0.5) if h2 > 0 else 0

    cx = obbBuf[off]
    cy = at(obbBuf, off + 1)
    cz = at(obbBuf, off + 2)
    u0x = at(obbBuf, off + 3)
    u0y = at(obbBuf, off + 4)
    u0z = at(obbBuf, off + 5)
    u1x = at(obbBuf, off + 6)
    u1y = at(obbBuf, off + 7)
    u1z = at(obbBuf, off + 8)
    u2x = at(obbBuf, off + 9)
    u2y = at(obbBuf, off + 10)
    u2z = at(obbBuf, off + 11)

    for i in range(0, len(tris), 9):
        d0x = tris[i] - cx
        d0y = tris[i + 1] - cy
        d0z = tris[i + 2] - cz
        d1x = tris[i + 3] - cx
        d1y = tris[i + 4] - cy
        d1z = tris[i + 5] - cz
        d2x = tris[i + 6] - cx
        d2y = tris[i + 7] - cy
        d2z = tris[i + 8] - cz

        v0x = d0x * u0x + d0y * u0y + d0z * u0z
        v0y = d0x * u1x + d0y * u1y + d0z * u1z
        v0z = d0x * u2x + d0y * u2y + d0z * u2z

        v1x = d1x * u0x + d1y * u0y + d1z * u0z
        v1y = d1x * u1x + d1y * u1y + d1z * u1z
        v1z = d1x * u2x + d1y * u2y + d1z * u2z

        v2x = d2x * u0x + d2y * u0y + d2z * u0z
        v2y = d2x * u1x + d2y * u1y + d2z * u1z
        v2z = d2x * u2x + d2y * u2y + d2z * u2z

        if triBoxOverlap(0, 0, 0, hx, hy, hz, v0x, v0y, v0z, v1x, v1y, v1z, v2x, v2y, v2z):
            return True
    return False

def pointInClosedMeshWinding(px, py, pz, tris, start=undefined, end=undefined):
    """Exact Van Oosterom & Strackee (1983) solid-angle generalized winding number
    point-in-closed-mesh test (zero allocations).
    """
    if start is undefined:
        start = 0
    if end is undefined:
        end = length(tris)
    omega = 0
    i = start
    while i + 8 < end:
        ax = tris[i] - px
        ay = tris[i + 1] - py
        az = tris[i + 2] - pz
        bx = tris[i + 3] - px
        by = tris[i + 4] - py
        bz = tris[i + 5] - pz
        cx = tris[i + 6] - px
        cy = tris[i + 7] - py
        cz = tris[i + 8] - pz

        la = math.sqrt(ax * ax + ay * ay + az * az)
        lb = math.sqrt(bx * bx + by * by + bz * bz)
        lc = math.sqrt(cx * cx + cy * cy + cz * cz)
        if la < 1e-12 or lb < 1e-12 or lc < 1e-12:
            i += 9
            continue

        num = ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx)
        ab = ax * bx + ay * by + az * bz
        bc = bx * cx + by * cy + bz * cz
        ca = cx * ax + cy * ay + cz * az
        den = la * lb * lc + ab * lc + bc * la + ca * lb

        omega += 2 * math.atan2(num, den)
        i += 9
    return (-omega if omega < 0 else omega) > TWO_PI

def distSegmentSegmentSq(p1x=undefined, p1y=undefined, p1z=undefined, q1x=undefined, q1y=undefined, q1z=undefined,
        p2x=undefined, p2y=undefined, p2z=undefined, q2x=undefined, q2y=undefined, q2z=undefined):
    """Exact Ericson RTCD §5.1.9 clamped segment-segment squared distance (zero allocations)."""
    d1x = q1x - p1x
    d1y = q1y - p1y
    d1z = q1z - p1z
    d2x = q2x - p2x
    d2y = q2y - p2y
    d2z = q2z - p2z
    rx = p1x - p2x
    ry = p1y - p2y
    rz = p1z - p2z

    a = d1x * d1x + d1y * d1y + d1z * d1z
    e = d2x * d2x + d2y * d2y + d2z * d2z
    f = d2x * rx + d2y * ry + d2z * rz
    EPS = 1e-18

    if a <= EPS and e <= EPS:
        return rx * rx + ry * ry + rz * rz

    s = undefined
    t = undefined
    if a <= EPS:
        s = 0
        t = div(f, e)
        if t < 0:
            t = 0
        elif t > 1:
            t = 1
    else:
        c = d1x * rx + d1y * ry + d1z * rz
        if e <= EPS:
            t = 0
            s = div(-c, a)
            if s < 0:
                s = 0
            elif s > 1:
                s = 1
        else:
            b = d1x * d2x + d1y * d2y + d1z * d2z
            denom = a * e - b * b
            if denom > 1e-12 * a * e:
                s = (b * f - c * e) / denom
                if s < 0:
                    s = 0
                elif s > 1:
                    s = 1
                t = div(b * s + f, e)
                if t < 0:
                    t = 0
                    s = div(-c, a)
                    if s < 0:
                        s = 0
                    elif s > 1:
                        s = 1
                elif t > 1:
                    t = 1
                    s = div(b - c, a)
                    if s < 0:
                        s = 0
                    elif s > 1:
                        s = 1
            else:
                best = math.inf

                t0 = div(f, e)
                s0 = 0
                if t0 < 0:
                    t0 = 0
                    s0 = div(-c, a)
                    if s0 < 0:
                        s0 = 0
                    elif s0 > 1:
                        s0 = 1
                elif t0 > 1:
                    t0 = 1
                    s0 = div(b - c, a)
                    if s0 < 0:
                        s0 = 0
                    elif s0 > 1:
                        s0 = 1
                dx_2 = rx + d1x * s0 - d2x * t0
                dy_2 = ry + d1y * s0 - d2y * t0
                dz_2 = rz + d1z * s0 - d2z * t0
                dSq = dx_2 * dx_2 + dy_2 * dy_2 + dz_2 * dz_2
                if dSq < best:
                    best = dSq

                t1 = div(b + f, e)
                s1 = 1
                if t1 < 0:
                    t1 = 0
                    s1 = div(-c, a)
                    if s1 < 0:
                        s1 = 0
                    elif s1 > 1:
                        s1 = 1
                elif t1 > 1:
                    t1 = 1
                    s1 = div(b - c, a)
                    if s1 < 0:
                        s1 = 0
                    elif s1 > 1:
                        s1 = 1
                dx_2 = rx + d1x * s1 - d2x * t1
                dy_2 = ry + d1y * s1 - d2y * t1
                dz_2 = rz + d1z * s1 - d2z * t1
                dSq = dx_2 * dx_2 + dy_2 * dy_2 + dz_2 * dz_2
                if dSq < best:
                    best = dSq
                return best

    dx = rx + d1x * s - d2x * t
    dy = ry + d1y * s - d2y * t
    dz = rz + d1z * s - d2z * t
    return dx * dx + dy * dy + dz * dz

def distSegmentOBBSq(ax, ay, az, bx, by, bz, obbBuf, off):
    """Exact piecewise-quadratic breakpoint solver for segment-to-OBB squared distance
    in OBB local frame (zero allocations, exact global minimum in <= 7 scalar intervals).
    """
    cx = obbBuf[off]
    cy = at(obbBuf, off + 1)
    cz = at(obbBuf, off + 2)
    u0x = at(obbBuf, off + 3)
    u0y = at(obbBuf, off + 4)
    u0z = at(obbBuf, off + 5)
    u1x = at(obbBuf, off + 6)
    u1y = at(obbBuf, off + 7)
    u1z = at(obbBuf, off + 8)
    u2x = at(obbBuf, off + 9)
    u2y = at(obbBuf, off + 10)
    u2z = at(obbBuf, off + 11)
    h0 = at(obbBuf, off + 12)
    h1 = at(obbBuf, off + 13)
    h2 = at(obbBuf, off + 14)

    pax = ax - cx
    pay = ay - cy
    paz = az - cz
    pbx = bx - cx
    pby = by - cy
    pbz = bz - cz

    a0 = pax * u0x + pay * u0y + paz * u0z
    a1 = pax * u1x + pay * u1y + paz * u1z
    a2 = pax * u2x + pay * u2y + paz * u2z

    b0 = pbx * u0x + pby * u0y + pbz * u0z
    b1 = pbx * u1x + pby * u1y + pbz * u1z
    b2 = pbx * u2x + pby * u2y + pbz * u2z

    d0 = b0 - a0
    d1 = b1 - a1
    d2 = b2 - a2

    sLo = 0
    sHi = 1
    hit = True

    if abs(d0) < 1e-15:
        if a0 < -h0 or a0 > h0:
            hit = False
    else:
        inv = div(1, d0)
        t1 = (-h0 - a0) * inv
        t2 = (h0 - a0) * inv
        if t1 > t2:
            tmp = t1
            t1 = t2
            t2 = tmp
        if t1 > sLo:
            sLo = t1
        if t2 < sHi:
            sHi = t2
        if sLo > sHi:
            hit = False
    if hit:
        if abs(d1) < 1e-15:
            if a1 < -h1 or a1 > h1:
                hit = False
        else:
            inv = div(1, d1)
            t1 = (-h1 - a1) * inv
            t2 = (h1 - a1) * inv
            if t1 > t2:
                tmp = t1
                t1 = t2
                t2 = tmp
            if t1 > sLo:
                sLo = t1
            if t2 < sHi:
                sHi = t2
            if sLo > sHi:
                hit = False
    if hit:
        if abs(d2) < 1e-15:
            if a2 < -h2 or a2 > h2:
                hit = False
        else:
            inv = div(1, d2)
            t1 = (-h2 - a2) * inv
            t2 = (h2 - a2) * inv
            if t1 > t2:
                tmp = t1
                t1 = t2
                t2 = tmp
            if t1 > sLo:
                sLo = t1
            if t2 < sHi:
                sHi = t2
            if sLo > sHi:
                hit = False
    if hit and sLo <= sHi:
        return 0

    if d0 * d0 + d1 * d1 + d2 * d2 <= 1e-30:
        e0 = -h0 - a0 if a0 < -h0 else a0 - h0 if a0 > h0 else 0
        e1 = -h1 - a1 if a1 < -h1 else a1 - h1 if a1 > h1 else 0
        e2 = -h2 - a2 if a2 < -h2 else a2 - h2 if a2 > h2 else 0
        return e0 * e0 + e1 * e1 + e2 * e2

    brk = _segObbBreaks
    nb = 0
    brk[(nb := nb + 1) - 1] = 0
    brk[(nb := nb + 1) - 1] = 1

    if abs(d0) > 1e-15:
        inv = div(1, d0)
        tA = (-h0 - a0) * inv
        if tA > 0 and tA < 1:
            brk[(nb := nb + 1) - 1] = tA
        tB = (h0 - a0) * inv
        if tB > 0 and tB < 1:
            brk[(nb := nb + 1) - 1] = tB
    if abs(d1) > 1e-15:
        inv = div(1, d1)
        tA = (-h1 - a1) * inv
        if tA > 0 and tA < 1:
            brk[(nb := nb + 1) - 1] = tA
        tB = (h1 - a1) * inv
        if tB > 0 and tB < 1:
            brk[(nb := nb + 1) - 1] = tB
    if abs(d2) > 1e-15:
        inv = div(1, d2)
        tA = (-h2 - a2) * inv
        if tA > 0 and tA < 1:
            brk[(nb := nb + 1) - 1] = tA
        tB = (h2 - a2) * inv
        if tB > 0 and tB < 1:
            brk[(nb := nb + 1) - 1] = tB

    for i in range(1, nb):
        key = brk[i]
        j = i - 1
        while j >= 0 and brk[j] > key:
            brk[j + 1] = brk[j]
            j -= 1
        brk[j + 1] = key

    best = math.inf
    for i in range(nb - 1):
        tLo = brk[i]
        tHi = brk[i + 1]
        if tHi - tLo <= 1e-15:
            continue
        tm = (tLo + tHi) * 0.5

        A = 0
        B = 0

        v0 = a0 + tm * d0
        if v0 < -h0:
            A += d0 * d0
            B += (a0 + h0) * d0
        elif v0 > h0:
            A += d0 * d0
            B += (a0 - h0) * d0

        v1 = a1 + tm * d1
        if v1 < -h1:
            A += d1 * d1
            B += (a1 + h1) * d1
        elif v1 > h1:
            A += d1 * d1
            B += (a1 - h1) * d1

        v2 = a2 + tm * d2
        if v2 < -h2:
            A += d2 * d2
            B += (a2 + h2) * d2
        elif v2 > h2:
            A += d2 * d2
            B += (a2 - h2) * d2

        tStar = -B / A if A > 1e-18 else tLo
        if tStar < tLo:
            tStar = tLo
        elif tStar > tHi:
            tStar = tHi

        p0 = a0 + tStar * d0
        p1 = a1 + tStar * d1
        p2 = a2 + tStar * d2
        e0 = -h0 - p0 if p0 < -h0 else p0 - h0 if p0 > h0 else 0
        e1 = -h1 - p1 if p1 < -h1 else p1 - h1 if p1 > h1 else 0
        e2 = -h2 - p2 if p2 < -h2 else p2 - h2 if p2 > h2 else 0
        dSq = e0 * e0 + e1 * e1 + e2 * e2
        if dSq < best:
            best = dSq
    return best

def raycastOBB(ox, oy, oz, dx, dy, dz, obbBuf, off, tMin=0, tMax=1):
    """Exact Kay–Kajiya slab raycast against a packed OBB (zero allocations).
    Returns earliest hit parameter `t` in `[tMin, tMax]`, or `-1` on miss.
    """
    h0 = at(obbBuf, off + 12)
    h1 = at(obbBuf, off + 13)
    h2 = at(obbBuf, off + 14)
    if h0 < 0 or h1 < 0 or h2 < 0:
        return -1

    px = ox - obbBuf[off]
    py = oy - obbBuf[off + 1]
    pz = oz - obbBuf[off + 2]
    u0x = at(obbBuf, off + 3)
    u0y = at(obbBuf, off + 4)
    u0z = at(obbBuf, off + 5)
    u1x = at(obbBuf, off + 6)
    u1y = at(obbBuf, off + 7)
    u1z = at(obbBuf, off + 8)
    u2x = at(obbBuf, off + 9)
    u2y = at(obbBuf, off + 10)
    u2z = at(obbBuf, off + 11)

    p0 = px * u0x + py * u0y + pz * u0z
    q0 = dx * u0x + dy * u0y + dz * u0z
    tLo = tMin
    tHi = tMax

    if abs(q0) < 1e-15:
        if p0 < -h0 or p0 > h0:
            return -1
    else:
        inv = div(1, q0)
        t1 = (-h0 - p0) * inv
        t2 = (h0 - p0) * inv
        if t1 > t2:
            tmp = t1
            t1 = t2
            t2 = tmp
        if t1 > tLo:
            tLo = t1
        if t2 < tHi:
            tHi = t2
        if tLo > tHi:
            return -1

    p1 = px * u1x + py * u1y + pz * u1z
    q1 = dx * u1x + dy * u1y + dz * u1z
    if abs(q1) < 1e-15:
        if p1 < -h1 or p1 > h1:
            return -1
    else:
        inv = div(1, q1)
        t1 = (-h1 - p1) * inv
        t2 = (h1 - p1) * inv
        if t1 > t2:
            tmp = t1
            t1 = t2
            t2 = tmp
        if t1 > tLo:
            tLo = t1
        if t2 < tHi:
            tHi = t2
        if tLo > tHi:
            return -1

    p2 = px * u2x + py * u2y + pz * u2z
    q2 = dx * u2x + dy * u2y + dz * u2z
    if abs(q2) < 1e-15:
        if p2 < -h2 or p2 > h2:
            return -1
    else:
        inv = div(1, q2)
        t1 = (-h2 - p2) * inv
        t2 = (h2 - p2) * inv
        if t1 > t2:
            tmp = t1
            t1 = t2
            t2 = tmp
        if t1 > tLo:
            tLo = t1
        if t2 < tHi:
            tHi = t2
        if tLo > tHi:
            return -1

    return tLo if tLo >= tMin and tLo <= tMax else -1



# Written by hand: fast Andrew's monotone chain convexHull2D (avoids JS cmp_to_key overhead).


def convexHull2D(points):
    n = len(points)
    if n < 3:
        return [[p[0], p[1]] for p in points]
    uniq = sorted({(p[0], p[1]) for p in points})
    if len(uniq) < 3:
        pts = sorted(([p[0], p[1]] for p in points), key=lambda q: (q[0], q[1]))
    else:
        pts = [[x, y] for x, y in uniq]
    lower = []
    for p in pts:
        px, py = p[0], p[1]
        while len(lower) >= 2:
            o = lower[-2]
            a = lower[-1]
            if (a[0] - o[0]) * (py - o[1]) - (a[1] - o[1]) * (px - o[0]) <= 1e-12:
                lower.pop()
            else:
                break
        lower.append(p)
    upper = []
    for p in reversed(pts):
        px, py = p[0], p[1]
        while len(upper) >= 2:
            o = upper[-2]
            a = upper[-1]
            if (a[0] - o[0]) * (py - o[1]) - (a[1] - o[1]) * (px - o[0]) <= 1e-12:
                upper.pop()
            else:
                break
        upper.append(p)
    lower.pop()
    upper.pop()
    return lower + upper
