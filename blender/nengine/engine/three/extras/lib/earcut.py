# SPDX-License-Identifier: MIT
# Translated from three.js 0.187.0, src/extras/lib/earcut.js, shortened to the used part. Do not edit.
import math
from ....js import Obj, at, div, i32, length, same, sort, truthy, u32, undefined

def earcut(data, holeIndices, dim=2):
    hasHoles = len(holeIndices) if truthy(holeIndices) else holeIndices
    outerLen = holeIndices[0] * dim if hasHoles else len(data)
    outerNode = linkedList(data, 0, outerLen, dim, True)
    triangles = []

    if not outerNode or outerNode.next == outerNode.prev:
        return triangles

    minX = minY = invSize = undefined

    if hasHoles:
        outerNode = eliminateHoles(data, holeIndices, outerNode, dim)

    if len(data) > 80 * dim:
        minX = data[0]
        minY = data[1]
        maxX = minX
        maxY = minY

        i = dim
        while i < outerLen:
            x = data[i]
            y = at(data, i + 1)
            if x < minX:
                minX = x
            if y < minY:
                minY = y
            if x > maxX:
                maxX = x
            if y > maxY:
                maxY = y
            i += dim

        invSize = max(maxX - minX, maxY - minY)
        invSize = div(32767, invSize) if invSize != 0 else 0

    earcutLinked(outerNode, triangles, dim, minX, minY, invSize, 0)

    return triangles

default_export = earcut

def linkedList(data, start, end, dim, clockwise):
    last = undefined

    if clockwise == (signedArea(data, start, end, dim) > 0):
        i = start
        while i < end:
            last = insertNode(i32(div(i, dim)), data[i], data[i + 1], last)
            i += dim
    else:
        i = end - dim
        while i >= start:
            last = insertNode(i32(div(i, dim)), data[i], data[i + 1], last)
            i -= dim

    if last and equals(last, last.next):
        removeNode(last)
        last = last.next

    return last

def filterPoints(start, end=undefined):
    if not start:
        return start
    if not end:
        end = start

    p = start
    again = undefined
    while True:
        again = False

        if not p.steiner and (equals(p, p.next) or area(p.prev, p, p.next) == 0):
            removeNode(p)
            p = end = p.prev
            if p == p.next:
                break
            again = True
        else:
            p = p.next
        if not (again or p != end):
            break

    return end

def earcutLinked(ear, triangles, dim, minX, minY, invSize, pass_):
    if not ear:
        return

    if not pass_ and invSize:
        indexCurve(ear, minX, minY, invSize)

    stop = ear

    while ear.prev != ear.next:
        prev = ear.prev
        next_ = ear.next

        if isEarHashed(ear, minX, minY, invSize) if invSize else isEar(ear):
            triangles.extend([prev.i, ear.i, next_.i])

            removeNode(ear)

            ear = next_.next
            stop = next_.next

            continue

        ear = next_

        if ear == stop:
            if not pass_:
                earcutLinked(filterPoints(ear), triangles, dim, minX, minY, invSize, 1)
            elif pass_ == 1:
                ear = cureLocalIntersections(filterPoints(ear), triangles)
                earcutLinked(ear, triangles, dim, minX, minY, invSize, 2)
            elif pass_ == 2:
                splitEarcut(ear, triangles, dim, minX, minY, invSize)

            break

def isEar(ear):
    a = ear.prev
    b = ear
    c = ear.next

    if area(a, b, c) >= 0:
        return False

    ax = a.x
    bx = b.x
    cx = c.x
    ay = a.y
    by = b.y
    cy = c.y

    x0 = min(ax, bx, cx)
    y0 = min(ay, by, cy)
    x1 = max(ax, bx, cx)
    y1 = max(ay, by, cy)

    p = c.next
    while p != a:
        if p.x >= x0 and p.x <= x1 and p.y >= y0 and p.y <= y1 and pointInTriangleExceptFirst(ax, ay, bx, by, cx, cy,
                p.x, p.y) and area(p.prev, p, p.next) >= 0:
            return False
        p = p.next

    return True

def isEarHashed(ear, minX, minY, invSize):
    a = ear.prev
    b = ear
    c = ear.next

    if area(a, b, c) >= 0:
        return False

    ax = a.x
    bx = b.x
    cx = c.x
    ay = a.y
    by = b.y
    cy = c.y

    x0 = min(ax, bx, cx)
    y0 = min(ay, by, cy)
    x1 = max(ax, bx, cx)
    y1 = max(ay, by, cy)

    minZ = zOrder(x0, y0, minX, minY, invSize)
    maxZ = zOrder(x1, y1, minX, minY, invSize)

    p = ear.prevZ
    n = ear.nextZ

    while p and p.z >= minZ and n and n.z <= maxZ:
        if p.x >= x0 and p.x <= x1 and p.y >= y0 and p.y <= y1 and p != a and p != c and pointInTriangleExceptFirst(ax,
                ay, bx, by, cx, cy, p.x, p.y) and area(p.prev, p, p.next) >= 0:
            return False
        p = p.prevZ

        if n.x >= x0 and n.x <= x1 and n.y >= y0 and n.y <= y1 and n != a and n != c and pointInTriangleExceptFirst(ax,
                ay, bx, by, cx, cy, n.x, n.y) and area(n.prev, n, n.next) >= 0:
            return False
        n = n.nextZ

    while p and p.z >= minZ:
        if p.x >= x0 and p.x <= x1 and p.y >= y0 and p.y <= y1 and p != a and p != c and pointInTriangleExceptFirst(ax,
                ay, bx, by, cx, cy, p.x, p.y) and area(p.prev, p, p.next) >= 0:
            return False
        p = p.prevZ

    while n and n.z <= maxZ:
        if n.x >= x0 and n.x <= x1 and n.y >= y0 and n.y <= y1 and n != a and n != c and pointInTriangleExceptFirst(ax,
                ay, bx, by, cx, cy, n.x, n.y) and area(n.prev, n, n.next) >= 0:
            return False
        n = n.nextZ

    return True

def cureLocalIntersections(start, triangles):
    p = start
    while True:
        a = p.prev
        b = p.next.next

        if not equals(a, b) and intersects(a, p, p.next, b) and locallyInside(a, b) and locallyInside(b, a):
            triangles.extend([a.i, p.i, b.i])

            removeNode(p)
            removeNode(p.next)

            p = start = b
        p = p.next
        if not (p != start):
            break

    return filterPoints(p)

def splitEarcut(start, triangles, dim, minX, minY, invSize):
    a = start
    while True:
        b = a.next.next
        while b != a.prev:
            if a.i != b.i and isValidDiagonal(a, b):
                c = splitPolygon(a, b)

                a = filterPoints(a, a.next)
                c = filterPoints(c, c.next)

                earcutLinked(a, triangles, dim, minX, minY, invSize, 0)
                earcutLinked(c, triangles, dim, minX, minY, invSize, 0)
                return
            b = b.next
        a = a.next
        if not (a != start):
            break

def eliminateHoles(data, holeIndices, outerNode, dim):
    queue = []

    i = 0
    len_ = len(holeIndices)
    while i < len_:
        start = holeIndices[i] * dim
        end = holeIndices[i + 1] * dim if i < len_ - 1 else length(data)
        list_ = linkedList(data, start, end, dim, False)
        if list_ == list_.next:
            list_.steiner = True
        queue.append(getLeftmost(list_))
        i += 1

    sort(queue, compareXYSlope)

    for i in range(len(queue)):
        outerNode = eliminateHole(queue[i], outerNode)

    return outerNode

def compareXYSlope(a=undefined, b=undefined, *_):
    result = a.x - b.x

    if result == 0:
        result = a.y - b.y
        if result == 0:
            aSlope = div(a.next.y - a.y, a.next.x - a.x)
            bSlope = div(b.next.y - b.y, b.next.x - b.x)
            result = aSlope - bSlope
    return result

def eliminateHole(hole, outerNode):
    bridge = findHoleBridge(hole, outerNode)
    if not bridge:
        return outerNode

    bridgeReverse = splitPolygon(bridge, hole)

    filterPoints(bridgeReverse, bridgeReverse.next)
    return filterPoints(bridge, bridge.next)

def findHoleBridge(hole, outerNode):
    p = outerNode
    hx = hole.x
    hy = hole.y
    qx = -math.inf
    m = undefined

    if equals(hole, p):
        return p
    while True:
        if equals(hole, p.next):
            return p.next
        elif hy <= p.y and hy >= p.next.y and not same(p.next.y, p.y):
            x = p.x + div((hy - p.y) * (p.next.x - p.x), p.next.y - p.y)
            if x <= hx and x > qx:
                qx = x
                m = p if p.x < p.next.x else p.next
                if x == hx:
                    return m
        p = p.next
        if not (p != outerNode):
            break

    if not m:
        return None

    stop = m
    mx = m.x
    my = m.y
    tanMin = math.inf

    p = m

    while True:
        if hx >= p.x and p.x >= mx and not same(hx, p.x) and pointInTriangle(hx if hy < my else qx, hy, mx, my,
                qx if hy < my else hx, hy, p.x, p.y):
            tan = div(abs(hy - p.y), hx - p.x)

            if locallyInside(p, hole) and (tan < tanMin or tan == tanMin and (p.x > m.x or same(p.x,
                    m.x) and sectorContainsSector(m, p))):
                m = p
                tanMin = tan

        p = p.next
        if not (p != stop):
            break

    return m

def sectorContainsSector(m, p):
    return area(m.prev, m, p.prev) < 0 and area(p.next, m, m.next) < 0

def indexCurve(start, minX, minY, invSize):
    p = start
    while True:
        if p.z == 0:
            p.z = zOrder(p.x, p.y, minX, minY, invSize)
        p.prevZ = p.prev
        p.nextZ = p.next
        p = p.next
        if not (p != start):
            break

    p.prevZ.nextZ = None
    p.prevZ = None

    sortLinked(p)

def sortLinked(list_):
    numMerges = undefined
    inSize = 1

    while True:
        p = list_
        e = undefined
        list_ = None
        tail = None
        numMerges = 0

        while p:
            numMerges += 1
            q = p
            pSize = 0
            for i in range(inSize):
                pSize += 1
                q = q.nextZ
                if not q:
                    break
            qSize = inSize

            while pSize > 0 or qSize > 0 and q:
                if pSize != 0 and (qSize == 0 or not q or p.z <= q.z):
                    e = p
                    p = p.nextZ
                    pSize -= 1
                else:
                    e = q
                    q = q.nextZ
                    qSize -= 1

                if tail:
                    tail.nextZ = e
                else:
                    list_ = e

                e.prevZ = tail
                tail = e

            p = q

        tail.nextZ = None
        inSize *= 2
        if not (numMerges > 1):
            break

    return list_

def zOrder(x, y, minX, minY, invSize):
    x = i32(float(x - minX) * invSize)
    y = i32(float(y - minY) * invSize)

    x = (u32(x) | u32(x) << 8 & 0xFFFFFFFF) & 0x00FF00FF
    x = (u32(x) | u32(x) << 4 & 0xFFFFFFFF) & 0x0F0F0F0F
    x = (u32(x) | u32(x) << 2 & 0xFFFFFFFF) & 0x33333333
    x = (u32(x) | u32(x) << 1 & 0xFFFFFFFF) & 0x55555555

    y = (u32(y) | u32(y) << 8 & 0xFFFFFFFF) & 0x00FF00FF
    y = (u32(y) | u32(y) << 4 & 0xFFFFFFFF) & 0x0F0F0F0F
    y = (u32(y) | u32(y) << 2 & 0xFFFFFFFF) & 0x33333333
    y = (u32(y) | u32(y) << 1 & 0xFFFFFFFF) & 0x55555555

    return i32(u32(x) | u32(y) << 1 & 0xFFFFFFFF)

def getLeftmost(start):
    p = start
    leftmost = start
    while True:
        if p.x < leftmost.x or same(p.x, leftmost.x) and p.y < leftmost.y:
            leftmost = p
        p = p.next
        if not (p != start):
            break

    return leftmost

def pointInTriangle(ax, ay, bx, by, cx, cy, px, py):
    return (cx - px) * (ay - py) >= (ax - px) * (cy - py) and (ax - px) * (by - py) >= (bx - px) * (ay - py) and (bx
        - px) * (cy - py) >= (cx - px) * (by - py)

def pointInTriangleExceptFirst(ax, ay, bx, by, cx, cy, px, py):
    return not (ax == px and ay == py) and pointInTriangle(ax, ay, bx, by, cx, cy, px, py)

def isValidDiagonal(a, b):
    return a.next.i != b.i and a.prev.i != b.i and not intersectsPolygon(a, b) and (locallyInside(a,
        b) and locallyInside(b, a) and middleInside(a, b) and (got if truthy(got := area(a.prev, a,
        b.prev)) else area(a, b.prev, b)) or equals(a, b) and area(a.prev, a, a.next) > 0 and area(b.prev, b,
        b.next) > 0)

def area(p, q=undefined, r=undefined):
    return (q.y - p.y) * (r.x - q.x) - (q.x - p.x) * (r.y - q.y)

def equals(p1, p2=undefined):
    return same(p1.x, p2.x) and same(p1.y, p2.y)

def intersects(p1, q1, p2=undefined, q2=undefined):
    o1 = sign(area(p1, q1, p2))
    o2 = sign(area(p1, q1, q2))
    o3 = sign(area(p2, q2, p1))
    o4 = sign(area(p2, q2, q1))

    if o1 != o2 and o3 != o4:
        return True

    if o1 == 0 and onSegment(p1, p2, q1):
        return True
    if o2 == 0 and onSegment(p1, q2, q1):
        return True
    if o3 == 0 and onSegment(p2, p1, q2):
        return True
    if o4 == 0 and onSegment(p2, q1, q2):
        return True

    return False

def onSegment(p, q, r):
    return q.x <= max(p.x, r.x) and q.x >= min(p.x, r.x) and q.y <= max(p.y, r.y) and q.y >= min(p.y, r.y)

def sign(num, *_):
    return 1 if num > 0 else -1 if num < 0 else 0

def intersectsPolygon(a, b):
    p = a
    while True:
        if p.i != a.i and p.next.i != a.i and p.i != b.i and p.next.i != b.i and intersects(p, p.next, a, b):
            return True
        p = p.next
        if not (p != a):
            break

    return False

def locallyInside(a, b):
    return area(a, b, a.next) >= 0 and area(a, a.prev, b) >= 0 if area(a.prev, a, a.next) < 0 else area(a, b,
        a.prev) < 0 or area(a, a.next, b) < 0

def middleInside(a, b):
    p = a
    inside = False
    px = (a.x + b.x) / 2
    py = (a.y + b.y) / 2
    while True:
        if (p.y > py) != (p.next.y > py) and not same(p.next.y, p.y) and px < div((p.next.x - p.x) * (py - p.y),
                p.next.y - p.y) + p.x:
            inside = not inside
        p = p.next
        if not (p != a):
            break

    return inside

def splitPolygon(a, b):
    a2 = createNode(a.i, a.x, a.y)
    b2 = createNode(b.i, b.x, b.y)
    an = a.next
    bp = b.prev

    a.next = b
    b.prev = a

    a2.next = an
    an.prev = a2

    b2.next = a2
    a2.prev = b2

    bp.next = b2
    b2.prev = bp

    return b2

def insertNode(i, x, y, last):
    p = createNode(i, x, y)

    if not last:
        p.prev = p
        p.next = p
    else:
        p.next = last.next
        p.prev = last
        last.next.prev = p
        last.next = p
    return p

def removeNode(p):
    p.next.prev = p.prev
    p.prev.next = p.next

    if p.prevZ:
        p.prevZ.nextZ = p.nextZ
    if p.nextZ:
        p.nextZ.prevZ = p.prevZ

def createNode(i, x, y):
    return Obj(i=i, x=x, y=y, prev=None, next=None, z=0, prevZ=None, nextZ=None, steiner=False)

def signedArea(data, start, end, dim):
    sum = 0
    i = start
    j = end - dim
    while i < end:
        sum += (data[j] - data[i]) * (data[i + 1] + data[j + 1])
        j = i
        i += dim
    return sum

