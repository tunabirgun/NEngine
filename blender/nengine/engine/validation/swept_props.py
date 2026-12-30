# SPDX-License-Identifier: MIT
# Translated from src/validation/swept_props.js. Do not edit.
"""Continuous prop/solid and prop/prop tests. IPC Toolkit separates swept candidates from primitive
tests. Tight Inclusion motivates bounding a time interval before refining it.
For translation we can clip the interval analytically using moving separating
axes (Eberly, Dynamic Collision Detection using Oriented Bounding Boxes).
Rotation uses bounded subdivision and exact triangle witnesses.
https://github.com/ipc-sim/ipc-toolkit
https://github.com/Continuous-Collision-Detection/Tight-Inclusion
https://www.geometrictools.com/Documentation/DynamicCollisionDetection.pdf
"""
import math
from ..js import (Float64Array, Map, Obj, at, div, i32, irange, max_, max_pair, min_, min_pair, nil, power, rem,
    undefined)
from ..core.three import THREE
from .geometry import (buildTriBVH, OBB_STRIDE, packOBB, satOBBScalar, triTriIntersect)

motions = Map()
trees = Map()

def treeFor(tris):
    tree = trees.get(tris)
    if not tree:
        tree = buildTriBVH(Obj(attributes=Obj(position=THREE.BufferAttribute(tris, 3))))
        trees.set(tris, tree)
    return tree

def newMotion():
    return Obj(p0=THREE.Vector3(), p1=THREE.Vector3(), p=THREE.Vector3(), s0=THREE.Vector3(), s1=THREE.Vector3(),
        s=THREE.Vector3(), q0=THREE.Quaternion(), q1=THREE.Quaternion(), q=THREE.Quaternion(), matrix=THREE.Matrix4(),
        box=Float64Array(OBB_STRIDE), tri=Float64Array(9), bounds=Float64Array(6), normal=THREE.Vector3(),
        rates=Float64Array(3), previous=Obj(_tris=None, _triBuffer=None))

# World-space origin travels linearly. Bound the extra speed of every
# point under shortest-arc rotation and linear scale change about that origin.
def prepareMotion(key, current, before, bounds):
    m = motions.get(key)
    if not m:
        m = newMotion()
        motions.set(key, m)
    e = current.elements
    f = before.elements
    tag = bounds.tag
    m.localMinX = tag.localMinX if tag else bounds.localMin[0]
    m.localMinY = tag.localMinY if tag else bounds.localMin[1]
    m.localMinZ = tag.localMinZ if tag else bounds.localMin[2]
    m.localMaxX = tag.localMaxX if tag else bounds.localMax[0]
    m.localMaxY = tag.localMaxY if tag else bounds.localMax[1]
    m.localMaxZ = tag.localMaxZ if tag else bounds.localMax[2]
    m.before = before
    m.current = current
    m.dx = e[12] - f[12]
    m.dy = e[13] - f[13]
    m.dz = e[14] - f[14]
    m.turn = 0
    for i in range(12):
        if at(e, i) == at(f, i):
            continue
        x = max_pair(abs(m.localMinX), abs(m.localMaxX))
        y = max_pair(abs(m.localMinY), abs(m.localMaxY))
        z = max_pair(abs(m.localMinZ), abs(m.localMaxZ))
        before.decompose(m.p0, m.q0, m.s0)
        current.decompose(m.p1, m.q1, m.s1)
        radius = max_pair(math.hypot(x * m.s0.x, y * m.s0.y, z * m.s0.z), math.hypot(x * m.s1.x, y * m.s1.y,
            z * m.s1.z))
        m.turn = radius * m.q0.angleTo(m.q1) + math.hypot(x * (m.s0.x - m.s1.x), y * (m.s0.y - m.s1.y),
            z * (m.s0.z - m.s1.z))
        break
    # Equal rows under pure rotation identify an invariant projection (e.g.
    # height through a yaw). Keep that bound tight on sliding surfaces.
    rigid = m.turn and m.s0.equals(m.s1)
    for k in range(3):
        m.rates[k] = 0 if rigid and at(e, k) == at(f, k) and at(e, k + 4) == at(f, k + 4) and at(e, k + 8) == at(f,
            k + 8) else m.turn
    m.minX = bounds.minX - max_pair(0, m.dx) - m.rates[0]
    m.minY = bounds.minY - max_pair(0, m.dy) - m.rates[1]
    m.minZ = bounds.minZ - max_pair(0, m.dz) - m.rates[2]
    m.maxX = bounds.maxX - min_pair(0, m.dx) + m.rates[0]
    m.maxY = bounds.maxY - min_pair(0, m.dy) + m.rates[1]
    m.maxZ = bounds.maxZ - min_pair(0, m.dz) + m.rates[2]
    return m

def prepareSolidSweep(solid, current, before):
    # Each tagged solid owns a distinct, stable local box, even on a shared owner.
    return prepareMotion(solid.localMin, current, before, solid)

def preparePropSweep(prop, before):
    m = prepareMotion(prop.obj, prop.obj.matrixWorld, before, prop)
    previous = m.previous
    previous.obj = prop.obj
    previous.tag = prop.tag
    previous.e = before.elements
    previous._triBuffer = previous._triBuffer if nil(previous._tris) else previous._tris
    previous._tris = None
    previous._shellRanges = undefined
    return m

def pose(m=undefined, t=undefined, *_):
    if m.turn:
        m.matrix.compose(m.p.lerpVectors(m.p0, m.p1, t), m.q.slerpQuaternions(m.q0, m.q1, t), m.s.lerpVectors(m.s0,
            m.s1, t))
    else:
        e = m.matrix.copy(m.before).elements
        e[12] += t * m.dx
        e[13] += t * m.dy
        e[14] += t * m.dz

def box(m=undefined, e=undefined, *_):
    return packOBB(m.localMinX, m.localMinY, m.localMinZ, m.localMaxX, m.localMaxY, m.localMaxZ, e, m.box)

# Project a local BVH node onto the three world axes at the interval midpoint.
def nodeBounds(m, offset):
    b = m.tree.nodesF32
    e = m.matrix.elements
    for k in range(3):
        x0 = e[k] * b[offset]
        x1 = e[k] * b[offset + 3]
        y0 = e[k + 4] * b[offset + 1]
        y1 = e[k + 4] * b[offset + 4]
        z0 = e[k + 8] * b[offset + 2]
        z1 = e[k + 8] * b[offset + 5]
        m.bounds[k] = e[k + 12] + min_pair(x0, x1) + min_pair(y0, y1) + min_pair(z0, z1)
        m.bounds[k + 3] = e[k + 12] + max_pair(x0, x1) + max_pair(y0, y1) + max_pair(z0, z1)

def triangle(m, offset):
    src = m.tree.tris
    e = m.matrix.elements
    out = m.tri
    for k in range(0, 9, 3):
        x = src[offset + k]
        y = src[offset + k + 1]
        z = src[offset + k + 2]
        out[k] = e[0] * x + e[4] * y + e[8] * z + e[12]
        out[k + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
        out[k + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]

# Scratch for one synchronous pair query. Recursive calls pass interval
# endpoints by value and refresh the poses before reading them again.
velocity = Float64Array(3)
rates = Float64Array(3)
lo = hi = mid = pad = best = slack = turn = tolerance = undefined

def clip(low=undefined, high=undefined, speed=undefined):
    global lo, hi
    if low > high:
        return False
    if abs(speed) < 1e-15:
        return low <= 0 and high >= 0
    t0 = mid + div(low, speed)
    t1 = mid + div(high, speed)
    lo = max_pair(lo, min_pair(t0, t1))
    hi = min_pair(hi, max_pair(t0, t1))
    return lo < hi

def projectedRadius(b, x, y, z):
    return abs(x * b[3] + y * b[4] + z * b[5]) * b[12] + abs(x * b[6] + y * b[7] + z * b[8]) * b[13] + abs(x * b[9] + y
        * b[10] + z * b[11]) * b[14]

# Exact time window for translation on one separating axis. Bound motion
# from rotation and scale separately, tightening it at each subdivision.
def boxAxis(a, b, x, y, z):
    length = math.hypot(x, y, z)
    if length < 1e-9:
        return True
    x = div(x, length)
    y = div(y, length)
    z = div(z, length)
    distance = x * (b[0] - a[0]) + y * (b[1] - a[1]) + z * (b[2] - a[2])
    speed = x * velocity[0] + y * velocity[1] + z * velocity[2]
    rate = abs(x) * rates[0] + abs(y) * rates[1] + abs(z) * rates[2]
    radius = projectedRadius(a, x, y, z) + projectedRadius(b, x, y, z) + pad * rate - slack
    return clip(distance - radius, distance + radius, speed)

def visitBoxes(a, b, start, end):
    global lo, hi, mid, pad
    lo = start
    hi = end
    mid = 0.5 * (lo + hi)
    pad = 0.5 * (hi - lo)
    pose(a, mid)
    pose(b, mid)
    A = box(a, a.matrix.elements)
    B = box(b, b.matrix.elements)
    for i in range(3, 9 + 1, 3):
        if not boxAxis(A, B, A[i], A[i + 1], A[i + 2]) or not boxAxis(A, B, B[i], B[i + 1], B[i + 2]):
            return math.inf
    for i in range(3, 9 + 1, 3):
        for j in range(3, 9 + 1, 3):
            if not boxAxis(A, B, A[i + 1] * B[j + 2] - A[i + 2] * B[j + 1], A[i + 2] * B[j] - A[i] * B[j + 2],
                    A[i] * B[j + 1] - A[i + 1] * B[j]):
                return math.inf
    if not turn:
        return lo
    left = lo
    right = hi
    t = 0.5 * (left + right)
    pose(a, t)
    pose(b, t)
    hit = satOBBScalar(box(a, a.matrix.elements), 0, box(b, b.matrix.elements), 0) > slack
    if right - left <= tolerance:
        return t if hit else math.inf
    first = visitBoxes(a, b, left, t)
    if first != math.inf:
        return first
    return t if hit else visitBoxes(a, b, t, right)

def preparePair(a, b, limits, resolution):
    global turn, tolerance
    velocity[0] = a.dx - b.dx
    velocity[1] = a.dy - b.dy
    velocity[2] = a.dz - b.dz
    for k in range(3):
        rates[k] = a.rates[k] + b.rates[k]
    turn = a.turn + b.turn
    # Resolve rotational travel to a fraction of contact slack. Bound time
    # resolution between 1e-6 and 1e-4 of a frame even at extreme scales.
    tolerance = max_pair(1e-6, min_pair(1e-4, div(div(resolution, turn), power(2,
        i32(limits.sweptBisectSteps))))) if turn else 0

def solidSweepTOI(a, b, limits):
    global slack
    preparePair(a, b, limits, limits.heldIntersectionSlack)
    slack = 1e-9
    # Interpolating the origin of a tipping load can move a corner slightly
    # below its support. Allow that sagitta only for sustained contact.
    if turn and abs(satOBBScalar(box(a, a.before.elements), 0, box(b, b.before.elements),
            0)) <= 1e-6 and abs(satOBBScalar(box(a, a.current.elements), 0, box(b, b.current.elements), 0)) <= 1e-6:
        slack = min_pair(limits.heldIntersectionSlack, 0.25 * min_(b.box[12], b.box[13], b.box[14]))
    return visitBoxes(a, b, 0, 1)

def axis(a, b, x, y, z):
    len_ = math.sqrt(x * x + y * y + z * z)
    if len_ < 1e-18:
        return True
    x = div(x, len_)
    y = div(y, len_)
    z = div(z, len_)
    a0 = x * a[0] + y * a[1] + z * a[2]
    a1 = x * a[3] + y * a[4] + z * a[5]
    a2 = x * a[6] + y * a[7] + z * a[8]
    b0 = x * b[0] + y * b[1] + z * b[2]
    b1 = x * b[3] + y * b[4] + z * b[5]
    b2 = x * b[6] + y * b[7] + z * b[8]
    low = min_(b0, b1, b2) - max_(a0, a1, a2)
    high = max_(b0, b1, b2) - min_(a0, a1, a2)
    speed = x * velocity[0] + y * velocity[1] + z * velocity[2]
    # Edge-only sliding on a component inside a much larger bounding box.
    fixed = abs(x) * rates[0] + abs(y) * rates[1] + abs(z) * rates[2] < 1e-12
    if fixed and abs(speed) < 1e-12:
        margin = min_pair(slack, (high - low) * 0.125)
        return low < -margin and high > margin
    return clip(low - pad, high + pad, speed)

def edgeAxis(a, b, u, i, v, j):
    k = rem(i + 3, 9)
    l = rem(j + 3, 9)
    x = u[k] - u[i]
    y = u[k + 1] - u[i + 1]
    z = u[k + 2] - u[i + 2]
    r = v[l] - v[j]
    s = v[l + 1] - v[j + 1]
    t = v[l + 2] - v[j + 2]
    return axis(a, b, y * t - z * s, z * r - x * t, x * s - y * r)

def faceNormal(t, out):
    x = t[3] - t[0]
    y = t[4] - t[1]
    z = t[5] - t[2]
    r = t[6] - t[0]
    s = t[7] - t[1]
    u = t[8] - t[2]
    return out.set(y * u - z * s, z * r - x * u, x * s - y * r).normalize()

# Equal cross sections can pass through with only coplanar face crossings
# and sliding edges. Require nonzero normal speed and positive in-plane area.
def crossingFaces(a, b, n):
    global pad, best
    speed = n.x * velocity[0] + n.y * velocity[1] + n.z * velocity[2]
    if abs(speed) < 1e-12:
        return
    t = mid + div((b[0] - a[0]) * n.x + (b[1] - a[1]) * n.y + (b[2] - a[2]) * n.z, speed)
    if t <= 0 or t >= 1 or t < lo or t > hi:
        return
    pad = -slack
    for k in range(2):
        p = a if k else b
        for i in range(0, 9, 3):
            j = (i + 3) % 9
            x = p[j] - p[i]
            y = p[j + 1] - p[i + 1]
            z = p[j + 2] - p[i + 2]
            if not axis(a, b, n.y * z - n.z * y, n.z * x - n.x * z, n.x * y - n.y * x) or t < lo or t > hi:
                return
    best = min_pair(best, t)

def visit(a, i=undefined, b=undefined, j=undefined, start=undefined, end=undefined, *_):
    global lo, hi, mid, pad, best
    if start >= best:
        return
    lo = start
    hi = min_pair(end, best)
    mid = (lo + hi) * 0.5
    pad = turn * (hi - lo) * 0.5 + 1e-10
    pose(a, mid)
    pose(b, mid)
    if i >= 0:
        nodeBounds(a, i)
        nodeBounds(b, j)
        for k in range(3):
            extra = rates[k] * (mid - start) + 1e-10
            if not clip(b.bounds[k] - a.bounds[k + 3] - extra, b.bounds[k + 3] - a.bounds[k] + extra, velocity[k]):
                return
        left_2 = lo
        right_2 = hi
        ai = at(a.tree.nodesI32, i + 6)
        aj = at(a.tree.nodesI32, i + 7)
        bi = at(b.tree.nodesI32, j + 6)
        bj = at(b.tree.nodesI32, j + 7)
        if ai >= 0:
            visit(a, ai * 8, b, j, left_2, right_2)
            visit(a, aj * 8, b, j, left_2, right_2)
        elif bi >= 0:
            visit(a, i, b, bi * 8, left_2, right_2)
            visit(a, i, b, bj * 8, left_2, right_2)
        else:
            for u in irange(aj):
                for v in irange(bj):
                    visit(a, ai - u, b, bi - v, left_2, right_2)
        return

    # Leaf indices are bitwise complements of triangle indices. Intersect
    # time windows on both face normals and all nine edge cross products.
    triangle(a, ~i32(i) * 9)
    triangle(b, ~i32(j) * 9)
    A = a.tri
    B = b.tri
    na = faceNormal(A, a.normal)
    nb = faceNormal(B, b.normal)
    if not na.lengthSq() or not nb.lengthSq():
        return
    if not turn and abs(na.dot(nb)) > 1 - 1e-14:
        crossingFaces(A, B, na)
        return
    if not axis(A, B, na.x, na.y, na.z) or not axis(A, B, nb.x, nb.y, nb.z):
        return
    for u in range(0, 9, 3):
        for v in range(0, 9, 3):
            if not edgeAxis(A, B, A, u, B, v):
                return
    left = lo
    right = hi
    witness = (lo + hi) * 0.5
    pose(a, witness)
    pose(b, witness)
    triangle(a, ~i32(i) * 9)
    triangle(b, ~i32(j) * 9)
    hit = triTriIntersect(A, 0, B, 0, 1e-9) and satOBBScalar(box(a, a.matrix.elements), 0, box(b, b.matrix.elements),
        0) > slack
    if not turn:
        # A triangle pair touching at t=0 must not discard later crossings
        # through the opposite side of the same object.
        if hit and left > 0:
            best = min_pair(best, left)
        return
    if hit:
        best = min_pair(best, witness)
    if right - left <= tolerance:
        return
    visit(a, i, b, j, left, witness)
    if not hit:
        visit(a, i, b, j, witness, right)

def propSweepTOI(p, q, limits, intersects, previouslyHeld):
    global slack, best
    a = p.sweep
    b = q.sweep
    A = box(a, p.e)
    B = box(b, q.e)
    # Limit contact slack to a quarter of the thinnest box dimension.
    slack = min_pair(limits.propIntersectionDepth, 0.5 * min_(A[12], A[13], A[14], B[12], B[13], B[14]))
    if a.maxX <= b.minX + slack or b.maxX <= a.minX + slack or a.maxY <= b.minY + slack or b.maxY <= a.minY + slack or a.maxZ <= b.minZ + slack or b.maxZ <= a.minZ + slack:
        return math.inf
    # Only skip a pair already caught by the held endpoint test. A shallow
    # overlap at the far edge of a panel can follow a full crossing.
    if (p.tag.held or q.tag.held) and satOBBScalar(A, 0, B, 0) > limits.heldIntersectionSlack and intersects(p, q):
        return math.inf
    if previouslyHeld and satOBBScalar(box(a, a.before.elements), 0, box(b, b.before.elements),
            0) > limits.heldIntersectionSlack and intersects(a.previous, b.previous):
        return math.inf

    a.tree = treeFor(p.tag.tris)
    b.tree = treeFor(q.tag.tris)
    preparePair(a, b, limits, slack)
    best = math.inf
    visit(a, 0, b, 0, 0, 1)
    return best

