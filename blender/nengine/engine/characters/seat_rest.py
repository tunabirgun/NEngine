# SPDX-License-Identifier: MIT
# Translated from src/characters/seat_rest.js. Do not edit.
"""The seat under a figure as its clothes feel it: which of `figure.seats` is below the hips, how high it is drawn
at a place, and how a trouser leg lies on it.

Seats come from `seat_fit.js` with height maps of the drawn seat and back rest; one given by hand with only
`{ from, y, halfW, rear, front }` is a plain bench, on which trousers are left as they are.
"""
import math
from ..js import Obj, div, get, i32, put, undefined
from ..core import three as T
from ..library.softness import ovalOf

AIR = 0.0014  # m between the seat and the outside of a trouser leg

def smooth(a, b=undefined, x=undefined):
    t = min(1, max(0, div(x - a, b - a)))
    return t * t * (3 - 2 * t)

def createSeatRest(figure):
    """`find()` once per pose, then everything else, for points in the space of `figure.body`."""
    body, hips = figure.body, figure.hips
    toSeat = T.Matrix4()
    fromSeat = T.Matrix4()
    inv = T.Matrix4()
    p = T.Vector3()
    _oval = Obj(inward=1, across=1)
    scale = [1, 1]  # half widths of the current leg ring: away from the other leg, toward it
    seat = None
    a = None
    f = None
    topGrid = None
    backGrid = None
    nx = 0
    topNZ = 0
    backNB = 0
    x0 = 0
    topZ0 = 0
    low = 0
    invCell = 0
    nxMax = 0
    hasBack = False
    seatY = 0
    seatTopMax = 0
    seatBox = None
    moved = False
    dx = 0
    dy = 0
    dz = 0

    def find(*_):
        """Selects the nearest remembered seat beneath the hips, or null."""
        nonlocal seat, moved, a, f, topGrid, backGrid, nx, topNZ, backNB, x0, topZ0, low, invCell, nxMax, hasBack, seatY, seatTopMax, seatBox
        seat = None
        moved = False
        if not get(figure.seats, "size"):
            return None
        nearest = math.inf
        for node, s, *_ in figure.seats:
            if node.matrixWorldNeedsUpdate:
                node.updateWorldMatrix(True, False)
            inv.multiplyMatrices(node.matrixWorld, s["from"]).invert()
            p.setFromMatrixPosition(hips.matrixWorld).applyMatrix4(inv)
            if abs(p.x) > s.halfW + 0.22 or p.z < s.rear - 0.30 or p.z > s.front + 0.60 or p.y < s.y - 0.15 or p.y > s.y + 0.55:
                continue
            mz = 0.5 * (s.rear + s.front)
            d2 = p.x * p.x + (p.z - mz) * (p.z - mz)
            if d2 < nearest:
                nearest = d2
                seat = s
                toSeat.copy(inv)
        if not seat:
            return None
        toSeat.multiply(body.matrixWorld)
        fromSeat.copy(toSeat).invert()
        a = toSeat.elements
        f = fromSeat.elements
        topGrid = seat.topGrid or None
        backGrid = seat.backGrid or None
        nx = seat.nx or 0
        topNZ = seat.topNZ or 0
        backNB = seat.backNB or 0
        x0 = seat.x0 or 0
        topZ0 = seat.topZ0 or 0
        low = seat.low or 0
        invCell = div(1, seat.cell) if seat.cell else 0
        nxMax = nx - 1.001
        hasBack = bool(seat.hasBack and backGrid)
        seatY = seat.y
        seatTopMax = seat.topMax
        seatBox = seat.box
        return seat

    def sample(grid, w=undefined, h=undefined, u=undefined, v=undefined):
        i = i32(u)
        j = i32(v)
        if u < 0 or i >= w - 1 or v < 0 or j >= h - 1:
            return -math.inf
        o = j * w + i
        fu = u - i
        fv = v - j
        c0 = grid[o]
        c1 = grid[o + w]
        r = (c0 + (grid[o + 1] - c0) * fu) * (1 - fv) + (c1 + (grid[o + w + 1] - c1) * fu) * fv
        return r if r > -math.inf else -math.inf  # cells with nothing drawn in them would give NaN

    def topAt(x, z=undefined, *_):
        """Height of the seat's top at `(x, z)`, on a wide seat as at the side of its map, and how far forward its back rest stands at `(x, y)`; seat space, m."""
        if not topGrid:
            return seatY
        u = (x - x0) * invCell
        if u < 0:
            u = 0
        elif u > nxMax:
            u = nxMax
        return sample(topGrid, nx, topNZ, u, (z - topZ0) * invCell)

    def topWideAt(x, z, *_):
        """`Math.max(topAt(x, z), topAt(x - 0.03 * Math.sign(x), z))` sharing the `z` row lookup (bit-exact)."""
        if not topGrid:
            return seatY
        v = (z - topZ0) * invCell
        j = i32(v)
        if v < 0 or j >= topNZ - 1:
            return -math.inf
        fv = v - j
        f1 = 1 - fv
        row = j * nx
        u1 = (x - x0) * invCell
        if u1 < 0:
            u1 = 0
        elif u1 > nxMax:
            u1 = nxMax
        i1 = i32(u1)
        fu1 = u1 - i1
        o1 = row + i1
        c01 = topGrid[o1]
        c11 = topGrid[o1 + nx]
        r1 = (c01 + (topGrid[o1 + 1] - c01) * fu1) * f1 + (c11 + (topGrid[o1 + nx + 1] - c11) * fu1) * fv
        h1 = r1 if r1 > -math.inf else -math.inf
        if x == 0:
            return h1
        x2 = x - 0.03 if x > 0 else x + 0.03
        u2 = (x2 - x0) * invCell
        if u2 < 0:
            u2 = 0
        elif u2 > nxMax:
            u2 = nxMax
        i2 = i32(u2)
        fu2 = u2 - i2
        o2 = row + i2
        c02 = topGrid[o2]
        c12 = topGrid[o2 + nx]
        r2 = (c02 + (topGrid[o2 + 1] - c02) * fu2) * f1 + (c12 + (topGrid[o2 + nx + 1] - c12) * fu2) * fv
        h2 = r2 if r2 > -math.inf else -math.inf
        return h1 if h1 >= h2 else h2

    def backAt(x, y, *_):
        return sample(backGrid, nx, backNB, (x - x0) * invCell, (y - low)
            * invCell) if hasBack and y > low else -math.inf

    def ring(c=undefined, r0=undefined, *_):
        """Whether the leg ring at `c`, half width `r0`, may touch the seat; sets `scale` to the oval of equal area it is pressed into."""
        put(scale, 0, 1)
        put(scale, 1, 1)
        r = r0 * figure.scale
        if not seat or not topGrid or r < 0.02:
            return False
        y = a[1] * c.x + a[5] * c.y + a[9] * c.z + a[13]
        b = seatBox
        if y - r > seatTopMax + 0.01:
            return False
        x = a[0] * c.x + a[4] * c.y + a[8] * c.z + a[12]
        z = a[2] * c.x + a[6] * c.y + a[10] * c.z + a[14]
        if x + r < b[0] or x - r > b[3] or z + r < b[2] or z - r > b[5]:
            return False
        top = topAt(x, z)
        if top == -math.inf:
            return False
        press = (top + AIR - (y - r)) * smooth(seatY - 0.16, seatY - 0.09, y - r)
        if press > 0:
            wider = ovalOf(min(0.22, div(press, 2 * r)), _oval).across - 1
            put(scale, 0, 1 + wider)
            put(scale, 1, 1 + min(wider, div(max(0, abs(x) - r - 0.004), r)))
        return True

    def lay(out=undefined, inner=undefined, *_):
        """Lifts a point of a leg onto the seat; the inner wall (`inner`) goes along with the outer point laid before it."""
        nonlocal moved, dx, dy, dz
        if inner:
            if moved:
                out.x += dx
                out.y += dy
                out.z += dz
            return out
        moved = False
        y = a[1] * out.x + a[5] * out.y + a[9] * out.z + a[13]
        if y >= seatTopMax or y < seatBox[1]:
            return out
        up = topAt(a[0] * out.x + a[4] * out.y + a[8] * out.z + a[12], a[2] * out.x + a[6] * out.y + a[10] * out.z
            + a[14]) + AIR - y
        if not up > 0:
            return out
        h = up * smooth(seatY - 0.16, seatY - 0.09, y)
        dx = f[4] * h
        dy = f[5] * h
        dz = f[6] * h
        moved = True
        out.x += dx
        out.y += dy
        out.z += dz
        return out

    return Obj(find=find, seat=lambda *_: seat, topAt=topAt, topWideAt=topWideAt, backAt=backAt, ring=ring, scale=scale,
        lay=lay, toSeat=toSeat, fromSeat=fromSeat)

