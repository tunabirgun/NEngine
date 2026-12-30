# SPDX-License-Identifier: MIT
# Translated from src/characters/seat_fit.js. Do not edit.
"""How a person sits on a seat as it is drawn.

One search over a single unknown — how far forward the pelvis sits (`z`); hip height, trunk lean,
feet, and hands follow in order (cascade model of Reed et al. 2002, UMTRI). Rules are checked in
fixed priority order and the first pose that satisfies every rule wins; nothing is weighted.

Seat surfaces are rasterized from the drawn triangles into 1 cm height maps widened by one cell
and sloped by a two-pass chamfer distance transform (Rosenfeld & Pfaltz 1966), so slatted or
curved seats have no cliffs and draped clothes cannot jump at an edge.
"""
import math
from ..js import (Error, Float32Array, Map, Obj, Regex, assign, at as js_at, default, div, fields, fill as js_fill,
    freeze_data, get, includes, irange, iround, is_finite, is_nan, is_number, last_index_of, length, merge, nil, number,
    put as js_put, same, set_missing, slice_of, take, text, truthy, undefined)
from . import seat_postures as _seat_postures
from ..core import three as T
from ..core.math import clamp, lerp
from ..library.physical import GRAVITY
from ..library.seating.index import SEATING_VARIANTS
from ..library.softness import complianceOf, giveUnder, softnessOf
from ..validation.geometry import rayTriangle, triangleAABBIntersect
from .figures import RIG, HAND_PRESETS, blendHandShape

# A hand at ease on a thigh or on the other hand: fingers half bent, not a flat board.
HAND_SOFT = freeze_data(Obj(curl=0.30, cup=0.15, thumbAbduct=0.20, thumbOppose=0.16, wristPitch=0, wristYaw=0,
    grasp=freeze_data([0, -0.017, 0.058])))

CELL = 0.01
FALL = 0.04
X0 = -0.40
NX = 81
Z0 = -0.50
NZ = 141
DEG = math.pi / 180
LIMIT = freeze_data(Obj(lean=30 * DEG, leanDeep=36 * DEG, behindEdge=0.06, armInCoat=0.012))

# Clothed back and head-with-hair depth behind the spine (`[h, rz, rx]` in rig units, matching `clothing.js`).
BACK_PROFILE = freeze_data([[0.00, 0.130, 0.174], [0.10, 0.120, 0.168], [0.20, 0.118, 0.166], [0.30, 0.122, 0.173],
    [0.35, 0.127, 0.181], [0.40, 0.131, 0.189], [0.46, 0.136, 0.200], [0.64, 0.140, 0.110], [0.74, 0.158, 0.105]])

profiles = Map()
_v = T.Vector3()
_m = T.Matrix4()
_q0 = T.Quaternion()
_q1 = T.Quaternion()

def smooth5(u):
    c = clamp(u, 0, 1)
    return c * c * c * (10 + c * (6 * c - 15))

def smooth3(u):
    c = clamp(u, 0, 1)
    return c * c * (3 - 2 * c)

def lerp3(a, b, t):
    return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]

def shareLean(lean):
    return Obj(hips=-0.4 * lean, spine=-0.6 * lean)

def figureMass(fig):
    s = fig.dims.scale
    b = fig.build or 1
    return 70 * s * s * s * (0.7 + 0.3 * b * b)

def setTrunk(pose, dx, dy, dz, lean):
    a = shareLean(lean)
    assign(pose.hips, Obj(dx=dx, dy=dy, dz=dz, pitch=a.hips, yaw=0, roll=0))
    pose.spine = Obj(pitch=a.spine, yaw=0, roll=0)
    pose.spineDistribution = _seat_postures.makeSpineDist(a.spine, 0, 0)
    pose.head = Obj(pitch=clamp(0.94 * lean, -0.35, 0.62), yaw=0, roll=0)

# Lowest height of the drawn coat (rig units from the hip joints), 0 without one-piece cloth.
hems = Map()

def hemOf(figure):
    cloth = figure.garments
    if not cloth:
        return 0
    if not hems.has(cloth):
        uv = get(get(get(undefined if nil(cloth.parts) else next((m for m in cloth.parts
            if Regex("garment$").test(m.name)), undefined), "geometry"), "attributes"), "uv")
        low = 0
        if uv:
            for i in irange(uv.count):
                low = min(low, uv.getY(i))
        hems.set(cloth, low)
    return hems.get(cloth)

def giveOf(figure, material, share, area, thickness=undefined):
    """Depth (m) that `material` gives under `share` of the figure's weight on `area` rig square metres."""
    s = figure.dims.scale
    b = figure.build or 1
    return giveUnder(material, merge(Obj(force=share * figureMass(figure) * GRAVITY,
        radius=s * math.sqrt(area * b / math.pi)), Obj(thickness=thickness) if thickness else Obj()))

def seatSink(figure, ctx, z=undefined):
    """How deep `ctx`'s seat surface yields (m) under `figure` at place-local forward offset `z`; thighs press less at the front edge."""
    if z is undefined:
        z = 0
    prof = seatProfile(ctx)
    s = figure.dims.scale
    if not is_finite(z) or not prof.soft or z < prof.rear - 0.04 or z > prof.front + 0.04:
        return 0
    edgeW = smooth3(div(z - (prof.front - 0.25 * s), 0.18 * s))
    return giveOf(figure, prof.material, lerp(0.75, 0.35, edgeW), lerp(0.12, 0.07, edgeW), prof.padThickness)

def buttockYield(figure):
    """Seated soft tissue of the pelvis pressed over bone (m) by `figure`'s own weight."""
    return giveOf(figure, "buttock", 0.75, 0.12)

def seatYield(figure, ctx, z=undefined):
    """Total give (m) of flesh, cloth and seat under the thigh at `z`: as the pelvis behind, more over the narrow front edge."""
    if z is undefined:
        z = 0
    s = figure.dims.scale
    edgeW = smooth5(div(z - (seatProfile(ctx).front - 0.16 * s), 0.11 * s))
    cloth = giveOf(figure, "wool", 0.80, 0.12) if figure.garments else 0
    return seatSink(figure, ctx, z) + lerp(buttockYield(figure), giveOf(figure, "buttock", 0.80, 0.020), edgeW) + cloth

def sampleGrid(grid, b0, nb, x, y):
    """Bilinear sample of a cliff-free `Float32Array` height grid; `-Infinity` outside."""
    u = (x - X0) / CELL
    v = (y - b0) / CELL
    i = math.floor(u)
    j = math.floor(v)
    if not (i >= 0 and i < NX - 1 and j >= 0 and j < nb - 1):
        return -math.inf
    o = j * NX + i
    a = grid[o]
    b1 = js_at(grid, o + 1)
    c1 = grid[o + NX]
    d = grid[o + NX + 1]
    if a == -math.inf or b1 == -math.inf or c1 == -math.inf or d == -math.inf:
        return max(a, b1, c1, d)
    return lerp(lerp(a, b1, u - i), lerp(c1, d, u - i), v - j)

def raster(tris, b, c, b0, nb, lo, hi, minNormalC=0):
    """Rasterizes highest `c` over `(x, b)`, widens by one cell, and slopes via 2-pass chamfer transform."""
    raw = js_fill(Float32Array(NX * nb), -math.inf)
    def put(i=undefined, j=undefined, h=undefined, *_):
        if i >= 0 and i < NX and j >= 0 and j < nb and h >= lo and h <= hi and h > raw[j * NX + i]:
            raw[j * NX + i] = h
    for t in range(0, len(tris), 9):
        if minNormalC > 0:
            ux = tris[t + 3] - tris[t]
            uy = tris[t + 4] - tris[t + 1]
            uz = tris[t + 5] - tris[t + 2]
            vx = tris[t + 6] - tris[t]
            vy = tris[t + 7] - tris[t + 1]
            vz = tris[t + 8] - tris[t + 2]
            nx = uy * vz - uz * vy
            ny = uz * vx - ux * vz
            nz = ux * vy - uy * vx
            len_ = math.hypot(nx, ny, nz)
            if len_ > 1e-12 and div(abs(ny if c == 1 else nz), len_) < minNormalC:
                continue
        x1 = (tris[t] - X0) / CELL
        x2 = (tris[t + 3] - X0) / CELL
        x3 = (tris[t + 6] - X0) / CELL
        y1 = (tris[t + b] - b0) / CELL
        y2 = (tris[t + 3 + b] - b0) / CELL
        y3 = (tris[t + 6 + b] - b0) / CELL
        h1 = tris[t + c]
        h2 = tris[t + 3 + c]
        h3 = tris[t + 6 + c]
        put(iround(x1), iround(y1), h1)
        put(iround(x2), iround(y2), h2)
        put(iround(x3), iround(y3), h3)
        det = (y2 - y3) * (x1 - x3) + (x3 - x2) * (y1 - y3)
        if abs(det) < 1e-9:
            continue
        j0 = max(0, math.ceil(min(y1, y2, y3)))
        j1 = min(nb - 1, math.floor(max(y1, y2, y3)))
        i0 = max(0, math.ceil(min(x1, x2, x3)))
        i1 = min(NX - 1, math.floor(max(x1, x2, x3)))
        for j in irange(j0, j1, last=True):
            for i in range(i0, i1 + 1):
                u = div((y2 - y3) * (i - x3) + (x3 - x2) * (j - y3), det)
                v = div((y3 - y1) * (i - x3) + (x1 - x3) * (j - y3), det)
                if u >= -1e-9 and v >= -1e-9 and u + v <= 1 + 1e-9:
                    put(i, j, u * h1 + v * h2 + (1 - u - v) * h3)
    grid = Float32Array(raw)
    diag = 1.4142 * FALL
    def rawAt(i, j):
        return raw[j * NX + i] if i >= 0 and i < NX and j >= 0 and j < nb else -math.inf
    def at(i=undefined, j=undefined, *_):
        return grid[j * NX + i] if i >= 0 and i < NX and j >= 0 and j < nb else -math.inf
    for j in irange(nb):
        for i in range(NX):
            best = grid[j * NX + i]
            for q in range(-1, 1 + 1):
                for p in range(-1, 1 + 1):
                    val = rawAt(i + p, j + q)
                    if val > best:
                        best = val
            grid[j * NX + i] = best
    for j in irange(nb):
        for i in range(NX):
            grid[j * NX + i] = max(at(i, j), at(i - 1, j) - FALL, at(i, j - 1) - FALL, at(i - 1, j - 1) - diag,
                at(i + 1, j - 1) - diag)
    j = nb - 1
    while j >= 0:
        for i in range(NX - 1, -1, -1):
            grid[j * NX + i] = max(at(i, j), at(i + 1, j) - FALL, at(i, j + 1) - FALL, at(i + 1, j + 1) - diag,
                at(i - 1, j + 1) - diag)
        j -= 1
    return Obj(grid=grid, raw=raw, b0=b0, nb=nb, fn=lambda x=undefined, y=undefined, *_: sampleGrid(grid, b0, nb, x, y))

def pieceSignature(piece):
    """Structural signature so adding a cushion or unhiding a child mesh invalidates a cached profile."""
    count = 0
    verts = 0
    def walk(o, *_):
        nonlocal count, verts
        if not o.visible and o != piece:
            return
        if get(o, "isMesh") and not get(o, "isInstancedMesh"):
            count += 1
            verts += get(get(get(o.geometry, "attributes"), "position"), "count") or 0
        for i in range(length(o.children)):
            walk(o.children[i])
    walk(piece)
    return f"{count}:{text(verts)}"

def seatProfile(ctx):
    """Drawn geometry of `ctx.piece` in `ctx.place` space: cliff-free `top`/`back`, span, material, and queries."""
    sig = pieceSignature(ctx.piece)
    cached = profiles.get(ctx)
    if cached and cached.sig == sig:
        return cached

    tris = []
    ctx.piece.updateWorldMatrix(True, True)
    xMin = math.inf
    xMax = -math.inf
    yMin = math.inf
    yMax = -math.inf
    zMin = math.inf
    zMax = -math.inf
    padThickness = None
    padNamed = False
    taggedMat = get(get(ctx.place, "userData"), "softness") or get(get(ctx.place, "userData"),
        "seatMaterial") or get(get(ctx.piece, "userData"), "softness") or get(get(ctx.piece, "userData"),
        "seatMaterial") or None
    def read(o=undefined, *_):
        nonlocal xMin, xMax, yMin, yMax, zMin, zMax, padThickness, padNamed, taggedMat
        if not o.visible and o != ctx.piece:
            return
        if get(o, "isMesh") and not get(o, "isInstancedMesh"):
            pos = o.geometry.attributes.position
            ix = o.geometry.index
            n = ix.count if ix else pos.count
            _m.multiplyMatrices(ctx.worldToPlace, o.matrixWorld)
            mx0 = math.inf
            mx1 = -math.inf
            my0 = math.inf
            my1 = -math.inf
            cy0 = math.inf
            cy1 = -math.inf
            for i in irange(n):
                _v.fromBufferAttribute(pos, ix.getX(i) if ix else i).applyMatrix4(_m)
                tris.extend([_v.x, _v.y, _v.z])
                if _v.x < xMin:
                    xMin = _v.x
                if _v.x > xMax:
                    xMax = _v.x
                if _v.y < yMin:
                    yMin = _v.y
                if _v.y > yMax:
                    yMax = _v.y
                if _v.z < zMin:
                    zMin = _v.z
                if _v.z > zMax:
                    zMax = _v.z
                if _v.x < mx0:
                    mx0 = _v.x
                if _v.x > mx1:
                    mx1 = _v.x
                if _v.y < my0:
                    my0 = _v.y
                if _v.y > my1:
                    my1 = _v.y
                if abs(_v.x) <= 0.08 and abs(_v.z) <= 0.04:
                    if _v.y < cy0:
                        cy0 = _v.y
                    if _v.y > cy1:
                        cy1 = _v.y
            part = slice_of(o.name, last_index_of(o.name, ".") + 1)
            if not Regex("leg|foot|base|column|arm|back|rail|stretcher|wheel|fork|frame|shell|spine|scroll|skirt|apron",
                    "i").test(part) and mx0 <= 0.08 and mx1 >= -0.08 and my1 >= ctx.seatY - 0.05 and my1 <= ctx.seatY + 0.14 and my0 < ctx.seatY - 0.005:
                h = cy1 - cy0 if is_finite(cy0) and cy1 > cy0 + 0.01 else my1 - my0
                isPad = Regex("cushion|pad|mattress", "i").test(part)
                if h > 0.012 and h < 0.45 and (nil(padThickness) or isPad):
                    padThickness = min(h, 0.145)
                    padNamed = padNamed or isPad
                    if not taggedMat and (get(o.userData, "softness") or get(o.userData, "material")):
                        taggedMat = o.userData.softness or o.userData.material
        for i in range(length(o.children)):
            read(o.children[i])
    read(ctx.piece)

    # Resolve seat surface material from explicit tags, catalog materials, or soft pad geometry.
    spec = js_at(SEATING_VARIANTS, get(get(get(ctx.piece, "userData"), "info"), "variant"))
    mats = get(spec, "materials") or []
    material = taggedMat
    if not material and get(spec, "form") == "upholstered" and padNamed and includes(mats, "polyurethaneFoam"):
        material = "upholstery"
    if not material:
        for k in ["down", "upholstery", "polyurethaneFoam", "wool"]:
            if includes(mats, k):
                material = k
                break
    if not material and (ctx.sink or 0) > 0:
        material = "polyurethaneFoam"
    if not material and padNamed and padThickness >= 0.05:
        material = "upholstery"
    if not material:
        for k in mats:
            try:
                softnessOf(k)
                material = k
                break
            except Error:
                pass
    soft = complianceOf((material := "wood") if not material else material) > 0
    padH = ((max(0.04, ctx.sink * 3) if (ctx.sink or 0) > 0 else undefined) if nil(padThickness)
        else padThickness) if soft else undefined

    # Exclude near-vertical walls/spindles/backrests (`|ny| < 0.35`) so they never lift `top(x, z)`.
    topR = raster(tris, 2, 1, Z0, NZ, ctx.seatY - 0.16, ctx.seatY + 0.12, 0.35)
    low = ctx.seatY + 0.08
    backTris = []
    for t in range(0, len(tris), 9):
        if max(tris[t + 1], tris[t + 4], tris[t + 7]) > low:
            for k in range(9):
                backTris.append(tris[t + k])
    backR = raster(backTris, 1, 2, low, 113, -1.2, 0.04)

    # Measure undilated `[rear, front]` and backrest height (`>= 16 cm` over seat = real backrest).
    rear = math.inf
    front = -math.inf
    backTopY = -math.inf
    iA = iround((-0.11 - X0) / CELL)
    iB = iround((0.11 - X0) / CELL)
    for j in range(NZ):
        for i in range(iA, iB + 1):
            if topR.raw[j * NX + i] > ctx.seatY - 0.05:
                z = Z0 + j * CELL
                if z < rear:
                    rear = z
                if z > front:
                    front = z
                break
    if not is_finite(front):
        front = default(ctx.frontAhead, 0.2)
    if not is_finite(rear):
        rear = -max(0.15, default(ctx.seatDepth, 0.4) - front)
    bA = iround((-0.14 - X0) / CELL)
    bB = iround((0.14 - X0) / CELL)
    for j in irange(backR.nb):
        for i in range(bA, bB + 1):
            if backR.raw[j * NX + i] > -0.85:
                y = low + j * CELL
                if y > backTopY:
                    backTopY = y
                break
    hasBack = backTopY >= ctx.seatY + 0.16

    def armTopAt(x, z, refY, *_):
        best = math.inf
        oy = refY + 0.08
        for t in range(0, len(tris), 9):
            if min(tris[t], tris[t + 3], tris[t + 6]) > x or max(tris[t], tris[t + 3], tris[t + 6]) < x:
                continue
            if min(tris[t + 2], tris[t + 5], tris[t + 8]) > z or max(tris[t + 2], tris[t + 5], tris[t + 8]) < z:
                continue
            d = rayTriangle(x, oy, z, 0, -1, 0, tris, t)
            if d > 0 and d < best and oy - d >= refY - 0.09:
                best = d
        return oy - best if best < math.inf else None
    _min = [0, 0, 0]
    _max = [0, 0, 0]
    def hitsCapsule(a, b, r, ignoreBelowY=undefined, *_):
        if ignoreBelowY is undefined:
            ignoreBelowY = -math.inf
        rad = max(0.005, r * 0.68)
        if max(a[0], b[0]) + rad < xMin or min(a[0], b[0]) - rad > xMax or max(a[1], b[1]) + rad < yMin or min(a[1],
                b[1]) - rad > yMax or max(a[2], b[2]) + rad < zMin or min(a[2], b[2]) - rad > zMax:
            return False
        for k in range(5 + 1):
            f = div(k, 5)
            px = lerp(a[0], b[0], f)
            py = lerp(a[1], b[1], f)
            pz = lerp(a[2], b[2], f)
            js_put(_min, 0, px - rad)
            js_put(_min, 1, max(py - rad, ignoreBelowY))
            js_put(_min, 2, pz - rad)
            js_put(_max, 0, px + rad)
            js_put(_max, 1, py + rad)
            js_put(_max, 2, pz + rad)
            if _max[1] <= _min[1]:
                continue
            for t in range(0, len(tris), 9):
                if max(tris[t], tris[t + 3], tris[t + 6]) < _min[0] or min(tris[t], tris[t + 3], tris[t + 6]) > _max[0]:
                    continue
                if max(tris[t + 1], tris[t + 4], tris[t + 7]) < _min[1] or min(tris[t + 1], tris[t + 4],
                        tris[t + 7]) > _max[1]:
                    continue
                if max(tris[t + 2], tris[t + 5], tris[t + 8]) < _min[2] or min(tris[t + 2], tris[t + 5],
                        tris[t + 8]) > _max[2]:
                    continue
                if triangleAABBIntersect(tris, t, _min, _max):
                    return True
        return False

    topMax = -math.inf
    backMax = -math.inf
    for i in irange(length(topR.grid)):
        if topR.grid[i] > topMax:
            topMax = topR.grid[i]
    for i in irange(length(backR.grid)):
        if backR.grid[i] > backMax:
            backMax = backR.grid[i]
    profile = Obj(sig=sig, top=topR.fn, back=backR.fn, armTopAt=armTopAt, hitsCapsule=hitsCapsule, topGrid=topR.grid,
        backGrid=backR.grid, topZ0=Z0, topNZ=NZ, backNB=backR.nb, topMax=topMax + 0.005, backMax=backMax + 0.005, x0=X0,
        nx=NX, cell=CELL, rear=rear, front=front, y=ctx.seatY, low=low, backTopY=backTopY, hasBack=hasBack,
        material=material, padThickness=padH, soft=soft, sink=ctx.sink or 0, halfW=max(0.24, min(0.45, max(abs(xMin),
        abs(xMax)))), box=[xMin - 0.04 if is_finite(xMin) else -0.45, yMin - 0.04 if is_finite(yMin) else 0,
        zMin - 0.04 if is_finite(zMin) else -0.6, xMax + 0.04 if is_finite(xMax) else 0.45,
        yMax + 0.06 if is_finite(yMax) else 1.2, zMax + 0.04 if is_finite(zMax) else 0.6])
    profiles.set(ctx, profile)
    return profile

def rememberSeat(figure, ctx):
    """Registers a seat on `figure.seats` so `clothing.js` drapes coats and thighs onto the nearest seat."""
    seats = set_missing(figure, "seats", lambda: Map())
    prof = seatProfile(ctx)
    known = seats.get(ctx.place)
    if known and known.ctx == ctx and known.sig == prof.sig:
        return
    ctx.place.updateWorldMatrix(True, False)
    seats.set(ctx.place, merge(prof, Obj({"ctx": ctx,
        "from": ctx.place.matrixWorld.clone().invert().multiply(ctx.placeToWorld)})))

def hipHeight(figure, ctx, z):
    """Hip height at which the pelvis rests on the drawn seat at forward offset `z`."""
    prof = seatProfile(ctx)
    s = figure.dims.scale
    h = -math.inf
    for x in [-0.09, 0, 0.09]:
        d = -0.08
        while d <= 0.0801:
            t = prof.top(x * s, clamp(z + d * s, prof.rear, prof.front))
            if t > -math.inf:
                h = max(h, t + 0.095 * s * math.sqrt(1 - (d / 0.125) ** 2))
            d += 0.02
    return (h if is_finite(h) else ctx.seatY + 0.095 * s) - seatSink(figure, ctx, z) - buttockYield(figure)

def backGap(figure, ctx, z, y, lean, minH=0):
    """Signed air between clothed back (`height >= minH`) and drawn backrest; negative = inside."""
    prof = seatProfile(ctx)
    s = figure.dims.scale
    build = figure.build or 1
    a = shareLean(lean)
    least = math.inf
    for h, r0, rx0 in BACK_PROFILE:
        if h < minH:
            continue
        sc = build if h <= 0.46 else 1
        rz = r0 * sc
        rx = rx0 * sc
        hLow = min(h, RIG.lumbarY)
        hHigh = max(0, h - RIG.lumbarY)
        p1 = a.hips + 0.42 * a.spine
        p2 = a.hips + a.spine
        p = p2 if hHigh > 0 else p1
        c1 = hLow * math.cos(p1) + hHigh * math.cos(p2)
        s1 = hLow * math.sin(p1) + hHigh * math.sin(p2)
        sinP = math.sin(p)
        cosP = math.cos(p)
        for x in [-0.14, -0.07, 0, 0.07, 0.14]:
            u = div(x, rx)
            if u * u >= 0.96:
                continue
            r = rz * math.sqrt(1 - u * u)
            py = y + s * (c1 + r * sinP)
            if py <= prof.low:
                continue
            b = prof.back(x * s, py)
            if b > -math.inf:
                least = min(least, z + s * (s1 - r * cosP) - b)
    return least

def leanTo(figure, ctx, z, y, most):
    """Bisects trunk lean to a real backrest; `null` if unreachable, `NaN` if inside at `-4°`."""
    if not seatProfile(ctx).hasBack:
        return None
    lo = -4 * DEG
    hi = most
    if backGap(figure, ctx, z, y, lo, 0) < 0:
        return math.nan
    if backGap(figure, ctx, z, y, hi, 0.10) > 0.004:
        return None
    for i in range(12):
        m = 0.5 * (lo + hi)
        if backGap(figure, ctx, z, y, m, 0) > 0.0004:
            lo = m
        else:
            hi = m
    return lo if backGap(figure, ctx, z, y, lo, 0.10) <= 0.008 else None

def footPose(ctx, x, z, side, heel):
    return Obj(pos=_seat_postures.atPlace(ctx.root, x, 0, z), yaw=ctx.root.yaw + side * 0.07, pitch=heel, toeBend=heel,
        planted=True, rocker=2, anklePos=None)

def airFoot(ctx, fig, x, y, z, side, pitch, spread=0.07):
    return Obj(pos=_seat_postures.atPlace(ctx.root, x, max(0, y - fig.dims.ankle), z), yaw=ctx.root.yaw + side * spread,
        pitch=pitch, toeBend=0, planted=False, rocker=0, anklePos=_seat_postures.atPlace(ctx.root, x, y, z))

def legsAt(figure, ctx, pose, low=1, ignoreRail=False, shinScale=0.068):
    """Evaluates thigh seat depth, shin solid clearance, knee height, leg stretch ratio, and how far the ankles are behind the knees."""
    prof = seatProfile(ctx)
    s = figure.dims.scale
    fill = 0.94 + 0.06 * figure.build
    shinFilter = (lambda o=undefined, *_: not Regex("footBar", "i").test(o.name)) if ignoreRail else None
    deep = -math.inf
    shin = math.inf
    knee = 0
    stretch = 0
    tuck = -math.inf
    for i in range(2):
        l = _seat_postures.predictLegLocal(figure, pose, i)
        cosH = max(0.5, math.hypot(l.upperDir[0], l.upperDir[2]))
        for k in range(1, 12 + 1):
            t = div(k, 12)
            r0 = lerp(0.082, 0.089, t / 0.20) if t < 0.20 else lerp(0.089, 0.090,
                (t - 0.20) / 0.25) if t < 0.45 else lerp(0.090, 0.0735, (t - 0.45) / 0.55)
            z = lerp(l.hip[2], l.knee[2], t)
            d = prof.top(lerp(l.hip[0], l.knee[0], t), z) - seatYield(figure, ctx,
                z) + r0 * fill * s / cosH - lerp(l.hip[1], l.knee[1], t)
            if d > deep:
                deep = d
        c = _seat_postures.capsuleClearanceAgainst(*lerp3(l.knee, l.ankle, 0.12), *lerp3(l.knee, l.ankle, low),
            shinScale * fill * s, ctx.allSolids, shinFilter).clearance
        if c < shin:
            shin = c
        tuck = max(tuck, l.knee[2] - l.ankle[2])
        knee = max(knee, l.knee[1] + 0.08 * s)
        stretch = max(stretch, div(math.hypot(l.ankle[0] - l.hip[0], l.ankle[1] - l.hip[1], l.ankle[2] - l.hip[2]),
            figure.dims.legReach))
    return Obj(deep=deep, shin=shin, knee=knee, stretch=stretch, tuck=tuck)

def placeFeet(figure, ctx, pose, mode, footForward=undefined):
    """Places both feet in `mode` (`'flat' | 'heels' | 'rung' | 'hang'`) keeping thighs and shins clear."""
    if footForward is undefined:
        footForward = None
    s = figure.dims.scale
    d = figure.dims
    overBoot = bool(get(figure.footwear, "over"))
    w = (0.112 if overBoot else 0.10) * s
    prof = seatProfile(ctx)
    hx = pose.hips.dx
    hz = pose.hips.dz
    under = default(get(ctx.table, "underApronY"), None)
    def good(l, most=undefined):
        if most is undefined:
            most = math.inf
        return l.tuck <= most and l.deep <= 0 and l.shin >= 0.002 and l.stretch < 0.985 and not (under
            and l.knee > under - 0.005)
    def set_(make=undefined, low=undefined, ignoreRail=undefined, shinScale=undefined, *_):
        if low is undefined:
            low = 1
        if ignoreRail is undefined:
            ignoreRail = False
        if shinScale is undefined:
            shinScale = 0.068
        for i in range(2):
            pose.feet[i] = make(1 if i else -1)
        return legsAt(figure, ctx, pose, low, ignoreRail, shinScale)
    if mode == "rung":
        f = ctx.footRail
        if not f or f.y > ctx.seatY - 0.20 * s:
            return False
        widths = [min(0.125 * s, 0.42 * f.width), min(w, 0.35 * f.width), 0.075 * s] if overBoot else [min(w,
            0.35 * f.width), 0.068 * s, 0.056 * s]
        rungShin = 0.068 if overBoot else 0.052
        for contact in [RIG.ball, 0.10, 0.07, 0.04, 0.01]:
            for deg in [0, 8, 16, 24, 30]:
                heel = deg * DEG
                along = contact * s * math.cos(heel) - d.ankle * math.sin(heel)
                ay = f.y + 0.006 + d.ankle * math.cos(heel) + contact * s * math.sin(heel)
                az = f.z - along
                for fx in widths:
                    l = set_(lambda sd: airFoot(ctx, figure, hx + sd * fx, ay, az, sd, heel, 0.04), 0.88, True,
                        rungShin)
                    if good(l) and l.knee <= pose.hips.dy + 0.14 * s:
                        return True
        return False
    if mode == "hang":
        for k in [0.40, 0.44, 0.48, 0.52, 0.56, 0.60]:
            for drop in [0.44, 0.40, 0.36, 0.32]:
                ay_2 = pose.hips.dy - drop * s
                az_2 = max(hz + k * s, prof.front + 0.085 * s)
                if ay_2 - d.ankle >= 0.015 and good(set_(lambda sd: airFoot(ctx, figure, hx + sd * w, ay_2, az_2, sd,
                        0.30))):
                    return True
        return False
    # Under a long hem the calves stay ahead of the knees if they can, out of the cloth that falls behind them.
    for most in [-0.02 * s, math.inf] if hemOf(figure) < -0.30 else [math.inf]:
        for heel_2 in [0] if mode == "flat" else [x * DEG for x in [8, 16, 24, 30, 35]]:
            z0 = max(hz + 0.28 * s, prof.front + 0.02 * s)
            if not nil(footForward) and heel_2 == 0 and number(footForward) >= z0 - 0.03 * s and good(set_(lambda sd: footPose(ctx,
                    hx + sd * w, footForward, sd, 0))):
                return True
            for k_2 in range(15):
                if good(set_(lambda sd: footPose(ctx, hx + sd * w, z0 + (0.03 * k_2 - 0.10 * math.sin(heel_2)) * s, sd,
                        heel_2)), most):
                    return True
    return False

def armTrunkDepth(figure, pose, arm):
    """Max penetration (m) of lower upper-arm and forearm into clothed trunk (`clothing.js` contour)."""
    s = figure.dims.scale
    h = pose.hips
    build = figure.build or 1
    src = _seat_postures.predictTorsoAndShoulder(figure, pose, 0)
    qLum, qThor = src.qLum, src.qThor
    bx = h.dx or 0
    by = h.dy or 0
    bz = h.dz or 0
    _v.set(0, (RIG.lumbarY + div(pose.chestLift or 0, s)) * s, 0).applyQuaternion(qLum)
    tx = bx + _v.x
    ty = by + _v.y
    tz = bz + _v.z
    invLum = _q0.copy(qLum).invert()
    invThor = _q1.copy(qThor).invert()
    hem = hemOf(figure)
    isOver = hem < -0.30
    isLong = hem < -0.15
    sh = arm.shoulder
    shSkip = 0.170 * s
    maxDepth = 0
    def checkPt(pt, armR, *_):
        nonlocal maxDepth
        if math.hypot(pt[0] - sh[0], pt[1] - sh[1], pt[2] - sh[2]) < shSkip:
            return
        _v.set(pt[0] - bx, pt[1] - by, pt[2] - bz).applyQuaternion(invLum)
        yRig = div(_v.y, s)
        if yRig > RIG.lumbarY:
            _v.set(pt[0] - tx, pt[1] - ty, pt[2] - tz).applyQuaternion(invThor)
            yRig = RIG.lumbarY + div(_v.y, s)
        if yRig < -0.35 or yRig > 0.50:
            return
        baseW = lerp(0.173, 0.201, clamp((yRig - 0.28) / 0.18, 0, 1)) if yRig > 0.28 else 0.166 + (0.012 if isOver
            else 0) if yRig > 0.11 else 0.175 + (0.010 + 0.012 * clamp(-yRig / 0.30, 0, 1) if isLong else 0)
        rx = baseW * build * s
        rz = rx * (0.67 if yRig > 0.10 else 0.73)
        q = math.hypot(div(_v.x, rx), div(_v.z, rz))
        g = got if truthy(got := math.hypot(div(_v.x, rx * rx), div(_v.z, rz * rz))) else 1
        depth = armR - ((q - 1) * q / g if q > 1e-6 else -rz)
        if depth > maxDepth:
            maxDepth = depth
    for t in [0.65, 0.85, 1.0]:
        checkPt(lerp3(arm.shoulder, arm.elbow, t), 0.053 * s)
    for k in range(1, 4 + 1):
        checkPt(lerp3(arm.elbow, arm.wrist, div(k, 4)), 0.048 * s)
    return maxDepth

def tableEdgeZ(ctx, x):
    """Nearest tabletop edge Z at lateral coordinate `x` (handles curved kidney/round tables)."""
    edgeZ = ctx.table.nearZ
    for o in ctx.allSolids:
        if o.companion and o.maxY >= ctx.table.topY - 0.06 and o.maxY <= ctx.table.topY + 0.02 and o.minX <= x + 0.05 and o.maxX >= x - 0.05 and o.minZ < edgeZ:
            edgeZ = o.minZ
    return edgeZ

def spotOn(figure, pose, ctx, i, kind, t):
    """Palm position and wrist angles on `'table'`, `'arm'`, or thigh (`'thigh'` / `'thigh_in'` / `0..1`)."""
    s = figure.dims.scale
    side = 1 if i else -1
    if kind == "table":
        tb = ctx.table
        shoulder = _seat_postures.predictTorsoAndShoulder(figure, pose, i).shoulder
        tx = pose.hips.dx + side * clamp(abs(shoulder[0] - pose.hips.dx) * 0.88, 0.14 * s, 0.22 * s)
        edgeZ = tableEdgeZ(ctx, tx)
        return Obj(p=[tx, tb.topY + 0.027 * s, edgeZ + lerp(0.05, 0.30, t) * s], pitch=0, yaw=-side * 0.10, edgeZ=edgeZ)
    if kind == "arm":
        rest = ctx.armRests[i]
        shoulder = _seat_postures.predictTorsoAndShoulder(figure, pose, i).shoulder
        inset = min(max(0, (rest.width - 0.06) * 0.30), max(0, side * (rest.x - shoulder[0]) - 0.06 * s))
        ax = rest.x - side * inset
        az = rest.z + rest.depth * (0.90 * t - 0.45)
        ay = seatProfile(ctx).armTopAt(ax, az, rest.y)
        return None if nil(ay) else Obj(p=[ax, ay + 0.015 * s, az], pitch=0, yaw=-side * 0.06, armY=ay)
    l = _seat_postures.predictLegLocal(figure, pose, i)
    u = l.upperDir
    n = got if truthy(got := math.hypot(u[0] * u[1], 1 - u[1] * u[1], u[2] * u[1])) else 1
    lift = (lerp(0.090, 0.076, t) * (0.94 + 0.06 * figure.build) + (0.034 if hemOf(figure) < -0.30 else 0.020)) * s
    pt = lerp3(l.hip, l.knee, t)
    inFrac = kind if is_number(kind) else 1 if kind == "thigh_in" else 0
    pt[0] += -u[0] * u[1] * lift / n + side * (1 - inFrac) * 0.016 * s
    pt[1] += (1 - u[1] * u[1]) * lift / n
    pt[2] += -u[2] * u[1] * lift / n
    # turned in, if there is room for the elbow
    return Obj(p=pt, pitch=-math.asin(clamp(u[1], -1, 1)), yaw=math.atan2(u[0], u[2]) - side * (0.08
        if js_at(ctx.armRests, i) else 0.16))

def putHand(figure, pose, ctx, i, opts):
    """Writes resolved hand placement `{ kind, t, swivel, inward }` onto `pose.hands[i]`."""
    kind, t, swivel, inward = fields(opts, kind=undefined, t=undefined, swivel=undefined, inward=0)
    mode = (inward if is_number(inward) else 1 if inward else 0) if kind == "thigh" else kind
    c = spotOn(figure, pose, ctx, i, 0, 0.65) if nil(got := spotOn(figure, pose, ctx, i, mode, t)) else got
    assign(pose.hands[i], Obj(pos=_seat_postures.atPlace(pose.root, *c.p), quat=_seat_postures.handQuat(pose.root.yaw,
        c.pitch, c.yaw, 0), hold=1, swivel=swivel, roll=0, floor=None, shape=HAND_SOFT if kind == "thigh"
        else HAND_PRESETS.rest_flat))

def layHand(figure, pose, ctx, i, opts=undefined):
    """Places hand `i` by strict rules (no scores): table -> armrest (elbow outside trunk) -> thigh."""
    allowArmRest, allowTable, preferNear = fields(opts, allowArmRest=True, allowTable=True, preferNear=False)
    s = figure.dims.scale
    side = 1 if i else -1
    fill = 0.94 + 0.06 * figure.build
    relaxed = abs(default(figure.standingSwivel, 0) + 0.08) < 0.05
    src = _seat_postures.predictTorsoAndShoulder(figure, pose, i)
    shoulder, qThor = src.shoulder, src.qThor
    invThor = qThor.clone().invert()
    rest = ctx.armRests[i] if allowArmRest else None
    hasTable = bool(allowTable and ctx.table and ctx.table.topY <= shoulder[1] - 0.04 * s
        and ctx.table.topY >= pose.hips.dy - 0.06 * s)
    kinds = ["table", "thigh", "thigh_in"] if hasTable else ["arm", "thigh", "thigh_in"] if rest else ["thigh",
        "thigh_in"]
    neutralSw = 0 if relaxed else -0.42
    swivelsA = [0, 0.16, -0.10, 0.32, -0.24] if relaxed else [-0.42, -0.28, -0.58]
    swivelsB = [0.48, 0.68, 0.84, -0.38] if relaxed else [-0.72, -0.14, 0.10]
    prof = seatProfile(ctx)
    compSolids = [o for o in ctx.allSolids if o.companion]

    def tryKind(kind=undefined, minClear=undefined, maxCoat=undefined, useMesh=undefined, swivels=undefined):
        if useMesh is undefined:
            useMesh = False
        if swivels is undefined:
            swivels = swivelsA
        ts = [0.45, 0.30, 0.60, 0.15, 0.75, 0.90, 1.0, 0.0] if kind == "table" else [0.95, 0.82, 0.68, 0.52,
            0.36] if kind == "arm" else [0.56, 0.64, 0.72, 0.80, 0.88, 0.94, 0.98, 0.48, 0.40,
            0.32] if preferNear else [0.72, 0.80, 0.88, 0.94, 0.98, 0.64, 0.56, 0.48, 0.40, 0.32]
        for t in ts:
            c = spotOn(figure, pose, ctx, i, kind, t)
            if not c or math.hypot(c.p[0] - shoulder[0], c.p[1] - shoulder[1], c.p[2] - shoulder[2]) > (0.97
                    if kind == "table" or kind == "arm" else 1.03) * figure.dims.armReach:
                continue
            armY = default(get(rest, "y") if nil(c.armY) else c.armY, 0)
            def armTopFilter(o=undefined, *_, armY=armY, c=c):
                return not (kind == "table" and o.companion and o.maxY <= ctx.table.topY + 0.005
                    and o.maxY >= ctx.table.topY - 0.05) and not (kind == "arm" and abs(o.maxY - armY) < 0.06
                    and o.minX <= c.p[0] + 0.08 and o.maxX >= c.p[0] - 0.08 and o.maxY <= armY + 0.04)
            for swivel in swivels:
                a = _seat_postures.predictArmLocal(figure, pose, i, c.p, Obj(swivel=swivel, pitch=c.pitch,
                    localYaw=c.yaw))
                if a.elbow[1] > shoulder[1] - 0.10 * s or a.elbow[2] < shoulder[2] - 0.16 * s:
                    continue
                if kind == "arm":
                    if a.elbow[1] < armY + 0.032 * s or a.wrist[2] < a.elbow[2] + 0.06 * s:
                        continue
                    _v.set(a.elbow[0] - shoulder[0], a.elbow[1] - shoulder[1], a.elbow[2]
                        - shoulder[2]).applyQuaternion(invThor)
                    vLen = _v.length() or 1
                    if _v.z < -0.22 * s or side * _v.x / vLen > math.sin(44 * DEG) or math.atan2(-float(_v.z),
                            -float(_v.y)) > 48 * DEG:
                        continue
                if kind == "table":
                    edgeZ = ctx.table.nearZ if nil(c.edgeZ) else c.edgeZ
                    f = clamp((edgeZ - a.elbow[2]) / max(1e-4, a.wrist[2] - a.elbow[2]), 0, 1)
                    if lerp(a.elbow[1], a.wrist[1],
                            f) < ctx.table.topY + 0.036 * s or a.elbow[2] > edgeZ - 0.02 * s and a.elbow[1] < ctx.table.topY + 0.024 * s:
                        continue
                if armTrunkDepth(figure, pose, a) > maxCoat:
                    continue
                uStart = lerp3(a.shoulder, a.elbow, 0.25 if useMesh else 0.12)
                uEnd = lerp3(a.shoulder, a.elbow, 0.80) if kind == "arm" else a.elbow
                solids = compSolids if useMesh else ctx.allSolids
                filt = armTopFilter if useMesh or kind == "arm" else None
                if useMesh:
                    ignY = armY + 0.01 if kind == "arm" else -math.inf
                    if prof.hitsCapsule(uStart, uEnd, 0.048 * fill * s, ignY) or prof.hitsCapsule(a.elbow, a.wrist,
                            0.038 * fill * s, ignY):
                        continue
                if length(solids) and min(_seat_postures.capsuleClearanceAgainst(*uStart, *uEnd, 0.056 * fill * s,
                        solids, filt).clearance, _seat_postures.capsuleClearanceAgainst(*a.elbow, *a.wrist,
                        0.044 * fill * s, solids, filt).clearance) < minClear:
                    continue
                return Obj(kind="thigh" if kind == "thigh_in" else kind, t=t, swivel=swivel, inward=kind == "thigh_in")
        return None

    cleanTiers = [[0.002 * s, 0.018 * s, False, [neutralSw]], [0.002 * s, LIMIT.armInCoat * s, False, swivelsA],
        [0.002 * s, 0.019 * s, False, swivelsA], [0.002 * s, LIMIT.armInCoat * s, False, swivelsB], [0.002 * s,
        0.019 * s, False, swivelsB], [0.002 * s, 0.018 * s, True, [neutralSw]], [0.002 * s, LIMIT.armInCoat * s, True,
        swivelsA], [0.002 * s, 0.022 * s, True, [neutralSw]], [0.002 * s, 0.019 * s, True, swivelsA], [0.002 * s,
        0.020 * s, True, swivelsB]]
    picked = None
    for kind in kinds:
        for t in cleanTiers:
            picked = tryKind(kind, *t)
            if picked:
                break
        if picked:
            break
    if not picked:
        for t in [[-0.004 * s, 0.020 * s, False, swivelsA], [-0.014 * s, 0.021 * s, False, swivelsA]]:
            for kind in ["thigh", "thigh_in"]:
                picked = tryKind(kind, *t)
                if picked:
                    break
            if picked:
                break
    if nil(picked):
        picked = Obj(kind="thigh", t=0.94, swivel=neutralSw, inward=False)
    putHand(figure, pose, ctx, i, picked)
    return picked

def fitSeat(figure, ctx, opts=undefined):
    """Solves how `figure` sits on `ctx` (`'settled'` leans when reachable, `'upright'` sits ready to rise)."""
    goal, armRest, slouch, extraRecline, footForward = fields(opts, goal="settled", armRest=undefined, slouch=0,
        extraRecline=0, footForward=None)
    if armRest is undefined:
        armRest = "none" if goal == "upright" else "both"
    rememberSeat(figure, ctx)
    s = figure.dims.scale
    prof = seatProfile(ctx)
    rawFar = max(prof.rear + LIMIT.behindEdge * s, prof.front - LIMIT.behindEdge * s)
    far = max(prof.rear + LIMIT.behindEdge * s, min(rawFar, ctx.table.nearZ - 0.23 * s)) if ctx.table else rawFar
    minZ = min(far, prof.rear + LIMIT.behindEdge * s)
    gap = (RIG.hipX + 0.09) * s + 0.008
    loX = ctx.clearRightX + gap if ctx.clearRightX > -math.inf else -math.inf
    hiX = ctx.clearLeftX - gap if ctx.clearLeftX < math.inf else math.inf
    dx = clamp(clamp(0, loX, hiX) if loX <= hiX else 0.5 * (loX + hiX), -0.06 * s, 0.06 * s)
    pose = figure.restPose(ctx.root, Obj(posture="seated", seatHeight=ctx.seatY))
    def finish(fit=undefined, *_):
        # not both hands at the same place
        fit.on = [layHand(figure, fit.pose, ctx, i, Obj(allowArmRest=armRest == "both" or armRest == "right" and i == 0
            or armRest == "left" and i == 1, allowTable=goal == "settled",
preferNear=goal == "upright" or i == 1 and not js_at(ctx.armRests, 1))) for i in [0, 1]]
        right, left = take(fit.on, 2)
        if right.kind == "thigh" and left.kind == "thigh" and right.t == left.t and not js_at(ctx.armRests, 1):
            putHand(figure, fit.pose, ctx, 1, assign(left, Obj(t=left.t + (-0.12 if left.t > 0.8 else 0.12),
                inward=0.5)))
        return fit
    def sweep(from_=undefined, to=undefined, feet=undefined, lean=undefined, *_):
        start = max(minZ, from_)
        end = min(far, to)
        if end < start - 1e-6:
            return None
        n = max(1, math.ceil(div(end - start, 0.015 * s)))
        for k in range(n + 1):
            z = lerp(start, end, div(k, n))
            if prof.top(dx, z) < ctx.seatY - 0.05 or prof.top(dx, z - 0.05 * s) < ctx.seatY - 0.05:
                continue
            y = hipHeight(figure, ctx, z)
            a = (lean if backGap(figure, ctx, z, y, lean, 0) >= 0 else math.nan) if is_number(lean) else leanTo(figure,
                ctx, z, y, lean.most)
            if a is None or is_nan(a):
                continue
            setTrunk(pose, dx, y, z, a)
            if placeFeet(figure, ctx, pose, feet, footForward):
                return Obj(pose=pose, feet=feet, back=not is_number(lean), z=z, lean=a)
        return None

    on = Obj(most=min(40 * DEG, LIMIT.lean + extraRecline))
    deep = Obj(most=min(42 * DEG, max(LIMIT.leanDeep, (ctx.backPitch or 0) + 12 * DEG) + extraRecline))
    freeLean = -5 * DEG if goal == "settled" else 0
    startBack = min(far, minZ + 0.08 * s * slouch) if slouch > 0 else minZ
    if goal == "settled" and prof.hasBack:
        for feet, lean in [["flat", on], ["heels", on], ["flat", deep], ["heels", deep]]:
            f = sweep(startBack, far, feet, lean)
            if f:
                return finish(f)
    high = bool(goal == "settled" and ctx.footRail and not ctx.table and ctx.seatY > (RIG.ankleY + RIG.shin - 0.07
        + 0.21) * s)
    modes = ["rung", "flat", "heels", "hang"] if high else ["flat", "heels", "hang",
        "rung"] if goal == "upright" else ["flat", "heels", "rung", "hang"]
    if goal == "upright" and prof.soft and prof.top(dx, far) > ctx.seatY + 0.025:
        f = sweep(max(minZ, -0.04 * s), min(far, 0.08 * s), "flat", freeLean)
        if f:
            return finish(f)
    for feet in modes:
        f = sweep(max(minZ, 0), far, feet, freeLean)
        if f:
            return finish(f)
    fallbackZ = clamp(0, minZ, far)
    setTrunk(pose, dx, hipHeight(figure, ctx, fallbackZ), fallbackZ, 0)
    placeFeet(figure, ctx, pose, "hang")
    return finish(Obj(pose=pose, feet="hang", back=False, z=fallbackZ, lean=0))

def betweenFits(figure, ctx, a, b, u):
    """Blends solver parameters between two fits on one seat so pelvis and hands keep contact cleanly."""
    q = smooth5(u)
    s = figure.dims.scale
    z = lerp(a.z, b.z, q)
    pose = figure.restPose(ctx.root, Obj(posture="seated", seatHeight=ctx.seatY))
    scootLift = 0.014 * s * math.sin(math.pi * q) if abs(b.z - a.z) > 0.02 * s else 0
    setTrunk(pose, lerp(a.pose.hips.dx, b.pose.hips.dx, q), hipHeight(figure, ctx, z) + scootLift, z, lerp(a.lean,
        b.lean, q))
    for i in range(2):
        w = smooth5(u * 1.5 - i * 0.5)
        fa = a.pose.feet[i]
        fb = b.pose.feet[i]
        A = _seat_postures.predictLegLocal(figure, a.pose, i).ankle
        B = _seat_postures.predictLegLocal(figure, b.pose, i).ankle
        far = math.hypot(A[0] - B[0], A[1] - B[1], A[2] - B[2])
        if far < 0.002 or w <= 0 or w >= 1:
            src = fb if w >= 1 else fa
            pose.feet[i] = merge(src, pos=slice_of(src.pos), anklePos=slice_of(src.anklePos) if truthy(src.anklePos)
                else None)
        else:
            p = lerp3(A, B, w)
            p[1] += min(0.03 * s, 0.5 * far) * math.sin(math.pi * w)
            pose.feet[i] = merge(fa, pos=_seat_postures.atPlace(ctx.root, p[0], max(0, p[1] - figure.dims.ankle), p[2]),
                anklePos=_seat_postures.atPlace(ctx.root, *p), pitch=lerp(fa.pitch or 0, fb.pitch or 0, w), toeBend=0,
                planted=False, rocker=0)
        ha = a.on[i]
        hb = b.on[i]
        hMix = lerp(default(a.pose.hands[i].hold, 1), default(b.pose.hands[i].hold, 1), q)
        if same(ha.kind, hb.kind):
            putHand(figure, pose, ctx, i, Obj(kind=ha.kind, t=lerp(ha.t, hb.t, q), swivel=lerp(ha.swivel, hb.swivel, q),
                inward=lerp(1 if ha.inward else 0, 1 if hb.inward else 0, q)))
            pose.hands[i].hold = hMix
        else:
            other = merge(pose, hands=[merge(x) for x in pose.hands])
            putHand(figure, pose, ctx, i, ha)
            putHand(figure, other, ctx, i, hb)
            pose.hands[i].pos = lerp3(pose.hands[i].pos, other.hands[i].pos, q)
            pose.hands[i].pos[1] += 0.10 * s * math.sin(math.pi * q)
            pose.hands[i].swivel = lerp(ha.swivel, hb.swivel, q)
            pose.hands[i].hold = hMix
            _q0.set(*pose.hands[i].quat).normalize()
            _q1.set(*other.hands[i].quat).normalize()
            if _q0.dot(_q1) < 0:
                _q1.set(-_q1.x, -_q1.y, -_q1.z, -_q1.w)
            _q0.slerp(_q1, q)
            pose.hands[i].quat = [_q0.x, _q0.y, _q0.z, _q0.w]
    return pose

def overFit(figure, ctx, fit, pose, seated, hands):
    """Lays `poseSitStand()` onto an upright fit so hips never drop below the drawn seat."""
    s = figure.dims.scale
    w = seated
    prof = seatProfile(ctx)
    pose.hips.dx = fit.pose.hips.dx * w
    pose.hips.dz += fit.z * w
    lifted = pose.hips.dy + (fit.pose.hips.dy - ctx.seatY - figure.dims.seatDrop) * w
    minY = hipHeight(figure, ctx, clamp(pose.hips.dz, prof.rear + 0.03 * s, prof.front - 0.03
        * s)) if pose.hips.dz < prof.front + 0.10 * s else 0
    pose.hips.dy = max(lifted, minY)
    k = smooth5(hands)
    relaxed = abs(default(figure.standingSwivel, 0) + 0.08) < 0.05
    tuckW = max(math.sin(math.pi * w) if w > 0 and w < 1 else 0, clamp((get(pose.spine, "pitch") or 0) / 0.35, 0,
        1)) if js_at(ctx.armRests, 0) or js_at(ctx.armRests, 1) else 0
    armTuck = (-0.18 if relaxed else 0.18) * tuckW if tuckW > 0 else 0
    for i in range(2):
        f = fit.pose.feet[i]
        free = merge(pose.hands[i], pos=slice_of(pose.hands[i].pos), quat=None)
        pose.feet[i] = merge(f, pos=slice_of(f.pos), anklePos=slice_of(f.anklePos) if truthy(f.anklePos) else None,
            pitch=(f.pitch or 0) * w, toeBend=(f.toeBend or 0) * w)
        putHand(figure, pose, ctx, i, fit.on[i])
        on = pose.hands[i]
        if k < 1:
            pose.hands[i] = merge(on, pos=lerp3(free.pos, on.pos, k), swivel=lerp(free.swivel, on.swivel, k) + armTuck,
                roll=lerp(free.roll or 0, 0, k), hold=k, shape=blendHandShape(free.shape, on.shape, k))
        elif armTuck:
            on.swivel = (on.swivel or 0) + armTuck
    return pose

