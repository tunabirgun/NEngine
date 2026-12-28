# SPDX-License-Identifier: MIT
# Translated from src/characters/sitting_legs.js. Do not edit.
"""NEngine Sitting Leg Solver & Worn-Shoe Geometry

Deterministic coordinate-descent search that places seated legs, feet and pelvis for any
figure height, build, garment cut, worn shoe outline, and seat (library piece or measured
step/kerb/wall/cushion/floor). `measureLibrarySeat()` takes library seats as they are drawn (`seatProfile()`)
and with the place where this person settles (`fitSeat()`).

Reuses `RIG` (`./figures.js`), `seatSpecOf` (`./motions.js`), `anchorsOf` (`../library/anchors.js`),
and `distSegmentSegmentSq` (Ericson 2004, §5.1.9).
"""
import math
from ..js import (Float64Array, Int32Array, Map, Obj, RangeError, Regex, assign, at as js_at, default, div, entries,
    fields, fill as js_fill, fixed, freeze_data, from_entries, get, irange, iround, is_finite, is_number,
    keys as js_keys, length, map_with, merge, nil, push, put, slice_of, take, text, truthy, u32, undefined, whole)
from . import motions as _motions
from . import seat_fit as _seat_fit
from . import seat_postures as _seat_postures
from ..core import three as T
from ..core.math import clamp, lerp
from ..library.anchors import anchorsOf, anchorPoint
from ..validation.geometry import distSegmentSegmentSq
from .figures import RIG

RAD = math.pi / 180
sin = math.sin
cos = math.cos
min_ = min
max_ = max
hypot = math.hypot
abs_ = abs
sqrt = math.sqrt
acos = math.acos
asin = math.asin
atan2 = math.atan2

LEG_AT = freeze_data([0, 0.20, 0.45, 0.80, 1, 1.25, 1.60, 1.88, 2])
LEG_W = freeze_data([0.0820, 0.0890, 0.0900, 0.0800, 0.0735, 0.0745, 0.0665, 0.0600, 0.0610])
KNEE_ROUND = 0.075
KNEE_POINT = 0.010
LEG_CLEAR = freeze_data(Obj(thighThigh=0.84, thighKnee=0.92, calfKnee=0.92, shinShin=0.96))
MIN_PELVIS_MARGIN = 0.05

def minLegRatioFor(qa, qb):
    """Real-body minimum leg-pair center-distance ratio (`d / (rA + rB)`) by anatomical zone."""
    aT = qa < 0.86
    bT = qb < 0.86
    aK = qa >= 0.86 and qa <= 1.14
    bK = qb >= 0.86 and qb <= 1.14
    aC = qa > 1.14 and qa <= 1.52
    bC = qb > 1.14 and qb <= 1.52
    if aT and bT:
        return LEG_CLEAR.thighThigh
    if aT and (bK or bC) or bT and (aK or aC) or aC and bK or bC and aK:
        return LEG_CLEAR.thighKnee
    if aT and qb > 1.52 or bT and qa > 1.52:
        return 0.94
    return LEG_CLEAR.shinShin

MAX_LEG_REACH = (RIG.thigh + RIG.shin) * 0.994
LEG_SAMPLES = 21

_e = T.Euler(0, 0, 0, "YXZ")
_v = T.Vector3()
_v2 = T.Vector3()
_bX = T.Vector3()
_bY = T.Vector3()
_bZ = T.Vector3()
_q = T.Quaternion()
_q2 = T.Quaternion()
_qInv = T.Quaternion()
_m = T.Matrix4()
_m2 = T.Matrix4()
_shoeCache = Map()
_solveCache = Map()
_legBuf = [Float64Array(LEG_SAMPLES * 5), Float64Array(LEG_SAMPLES * 5)]
_shoeWorld = [Float64Array(96 * 3), Float64Array(96 * 3)]

def legRadiusAt(q, fill=undefined, legCut=undefined):
    if fill is undefined:
        fill = 1
    if legCut is undefined:
        legCut = None
    at = get(legCut, "at") or LEG_AT
    w = get(legCut, "width") or LEG_W
    i = 0
    while i < len(at) - 2 and q > at[i + 1]:
        i += 1
    raw = (w[i] + div((w[i + 1] - w[i]) * (q - at[i]), at[i + 1] - at[i])) * fill
    # Over-the-trouser tall boots narrow the inner trouser leg (`legCut`), while the outer leather
    # shaft wraps the lower shin at ~68 mm radius; use the true outer silhouette for leg clearance.
    if legCut and q > 1.18 and raw < 0.070:
        return max_(raw, 0.070)
    return raw

_hems = Map()

def effectiveHemOf(figure):
    known = figure.garments and _hems.get(figure.garments)
    if not nil(known):
        return known
    hem = (-0.40 if get(figure.panels, "tailL") else -0.20) if nil(got := get(figure.garments, "hem")) else got
    if get(figure.panels, "apronFront"):
        hem = min_(hem, -0.36)
    parts = get(figure.garments, "parts")
    if truthy(parts):
        for i in range(len(parts)):
            if not Regex("\\.(garment|apron)$").test(parts[i].name):
                continue
            uv = get(get(parts[i].geometry, "attributes"), "uv")
            if not uv:
                continue
            for k in irange(uv.count):
                y = uv.getY(k)
                if y < hem:
                    hem = y
    if figure.garments:
        _hems.set(figure.garments, hem)
    return hem

def hasApronOf(figure):
    return bool(get(figure.panels, "apronFront") or not nil(got := get(figure.garments,
        "parts")) and any(Regex("\\.apron$").test(m.name) for m in got))

def shoeOutlineOf(figure, i):
    """Extracts and caches the actual worn shoe outline of foot `i` (`0` right, `1` left) in `leg.end` space."""
    pair = _shoeCache.get(figure)
    fwKey = figure.footwear.kind if figure.footwear else "default"
    if pair and pair.key == fwKey:
        return pair.feet[i]

    figure.root.updateWorldMatrix(True, True)
    def fn(fi):
        end = figure.legs[fi].end
        end.updateWorldMatrix(True, True)
        inv = _m.copy(end.matrixWorld).invert()
        list_ = figure.footwear.meshes[fi] if not nil(got := get(get(figure.footwear, "meshes"),
            fi)) and length(got) else []
        if not len(list_):
            def fn(o, *_):
                if get(o, "isMesh") and o.visible:
                    list_.append(o)
            end.traverse(fn)

        verts = []
        minX = math.inf
        maxX = -math.inf
        minY = math.inf
        maxY = -math.inf
        minZ = math.inf
        maxZ = -math.inf
        for mi in range(len(list_)):
            list_[mi].updateWorldMatrix(True, False)
            _m2.multiplyMatrices(inv, list_[mi].matrixWorld)
            pos = get(get(list_[mi].geometry, "attributes"), "position")
            if not pos:
                continue
            for k in irange(pos.count):
                _v.fromBufferAttribute(pos, k).applyMatrix4(_m2)
                verts.extend([_v.x, _v.y, _v.z])
                if _v.x < minX:
                    minX = _v.x
                if _v.x > maxX:
                    maxX = _v.x
                if _v.y < minY:
                    minY = _v.y
                if _v.y > maxY:
                    maxY = _v.y
                if _v.z < minZ:
                    minZ = _v.z
                if _v.z > maxZ:
                    maxZ = _v.z
        if not len(verts):
            minX = -0.043
            maxX = 0.043
            minY = -0.096
            maxY = 0.035
            minZ = -0.052
            maxZ = 0.190

        boxes = []
        pts = []
        SLICES = 7
        zSpan = max_(1e-4, maxZ - minZ)
        capY = min_(maxY, 0.045)
        for sl in range(SLICES):
            z0 = minZ + div(sl, SLICES) * zSpan
            z1 = minZ + div(sl + 1, SLICES) * zSpan
            sx0 = math.inf
            sx1 = -math.inf
            sy0 = math.inf
            sy1 = -math.inf
            hit = False
            for k in range(0, len(verts), 3):
                vx = verts[k]
                vy = js_at(verts, k + 1)
                vz = js_at(verts, k + 2)
                if vy > capY + 0.005 or vz < z0 - 1e-4 or vz > z1 + 1e-4:
                    continue
                hit = True
                if vx < sx0:
                    sx0 = vx
                if vx > sx1:
                    sx1 = vx
                if vy < sy0:
                    sy0 = vy
                if vy > sy1:
                    sy1 = vy
            if not hit:
                continue
            xm = 0.5 * (sx0 + sx1)
            ym = 0.5 * (sy0 + sy1)
            pts.extend([sx0, sy0, z0, sx1, sy0, z0, sx0, sy1, z0, sx1, sy1, z0])
            if sl == SLICES - 1:
                pts.extend([sx0, sy0, z1, sx1, sy0, z1, sx0, sy1, z1, sx1, sy1, z1, xm, ym, z1])
            elif sl == 0:
                pts.extend([xm, sy0, z0, xm, ym, z0])
            boxes.append([sx0, sy0, z0, sx1, sy1, z1])
        if not len(boxes):
            boxes.append([minX, minY, minZ, maxX, capY, maxZ])

        if maxY > 0.055 and not get(figure.footwear, "over"):
            bands = 3 if maxY > 0.16 else 1
            for b in range(bands):
                y0 = lerp(0.042, maxY, div(b, bands))
                y1 = lerp(0.042, maxY, div(b + 1, bands))
                bx0 = math.inf
                bx1 = -math.inf
                bz0 = math.inf
                bz1 = -math.inf
                for k in range(0, len(verts), 3):
                    vx = verts[k]
                    vy = js_at(verts, k + 1)
                    vz = js_at(verts, k + 2)
                    if vy < y0 - 0.005 or vy > y1 + 0.005:
                        continue
                    if vx < bx0:
                        bx0 = vx
                    if vx > bx1:
                        bx1 = vx
                    if vz < bz0:
                        bz0 = vz
                    if vz > bz1:
                        bz1 = vz
                if not is_finite(bx0):
                    continue
                boxes.append([bx0, y0, bz0, bx1, y1, bz1])
                xm = 0.5 * (bx0 + bx1)
                zm = 0.5 * (bz0 + bz1)
                pts.extend([bx0, y1, zm, bx1, y1, zm, xm, y1, bz0, xm, y1, bz1, bx0, y1, bz0, bx1, y1, bz1])
        return freeze_data(Obj(minX=minX, maxX=maxX, minY=minY, maxY=maxY, minZ=minZ, maxZ=maxZ, boxes=boxes,
            pts=Float64Array(pts), count=whole(len(pts) / 3)))
    feet = [fn(v) for v in [0, 1]]

    pair = Obj(key=fwKey, feet=feet)
    _shoeCache.set(figure, pair)
    return feet[i]

# ── Single Exchangeable Seat Adapter ─────────────────────────────────────────
def emptySeat(root):
    return Obj(isPiece=False, piece=None, drawn=None, root=root, top=0, sitTop=0, front=0, backZ=-0.5, depth=0, width=4,
        half=2, open=False, hasBack=False, backPitch=0, backTop=None, backFaceZ=-math.inf, sink=0, legless=True,
        rail=None, armClearR=-math.inf, armClearL=math.inf, armRests=[None, None], tableUnderY=math.inf,
        tableTopY=-math.inf, tableNearZ=math.inf, solids=[], floorOnly=True, cacheKey="")

def transformSolids(piece, worldToPlace, companion=False):
    raw = get(get(get(get(piece, "userData"), "nx"), "furniture"), "solids") or []
    toPlace = _m2.copy(worldToPlace).multiply(piece.matrixWorld)
    out = []
    for i in range(len(raw)):
        s = raw[i]
        x0 = math.inf
        y0 = math.inf
        z0 = math.inf
        x1 = -math.inf
        y1 = -math.inf
        z1 = -math.inf
        for c in range(8):
            _v.set(s.max[0] if u32(c) & 1 else s.min[0], s.max[1] if u32(c) & 2 else s.min[1],
                s.max[2] if u32(c) & 4 else s.min[2]).applyMatrix4(toPlace)
            if _v.x < x0:
                x0 = _v.x
            if _v.x > x1:
                x1 = _v.x
            if _v.y < y0:
                y0 = _v.y
            if _v.y > y1:
                y1 = _v.y
            if _v.z < z0:
                z0 = _v.z
            if _v.z > z1:
                z1 = _v.z
        out.append(Obj(name=s.name, minX=x0, minY=y0, minZ=z0, maxX=x1, maxY=y1, maxZ=z1, companion=companion))
    return out

def sampleArmrestCurve(piece, worldToPlace, r, seatTop, backZ, front):
    """Samples the actual drawn top curve `(x(z), y(z), slope(z))` of one armrest mesh band in place-local coordinates."""
    halfW = max_(0.065, (r.width or 0.04) * 1.25)
    zLo = backZ - 0.02
    zHi = front + 0.16
    step = 0.020
    nBins = max_(4, math.ceil((zHi - zLo) / step) + 1)
    maxY = js_fill(Float64Array(nBins), -math.inf)
    sumX = Float64Array(nBins)
    cntX = Int32Array(nBins)
    yMin = seatTop + 0.06
    yMax = max_(r.y + 0.12, seatTop + 0.42)

    def fn(obj, *_):
        if not get(obj, "isMesh") or not obj.visible:
            return
        pos = get(get(obj.geometry, "attributes"), "position")
        if not pos:
            return
        obj.updateWorldMatrix(True, False)
        _m2.multiplyMatrices(worldToPlace, obj.matrixWorld)
        for k in irange(pos.count):
            _v.fromBufferAttribute(pos, k).applyMatrix4(_m2)
            if abs_(_v.x - r.x) > halfW or _v.y < yMin or _v.y > yMax or _v.z < zLo or _v.z > zHi:
                continue
            bi = clamp(math.floor((_v.z - zLo) / step), 0, nBins - 1)
            if _v.y > maxY[bi] - 0.015:
                if _v.y > maxY[bi]:
                    maxY[bi] = _v.y
                sumX[bi] += _v.x
                cntX[bi] += 1
    piece.traverse(fn)

    # Collect populated bins near the rest anchor height (exclude vertical front/back posts and tall backrests).
    valid = []
    for b in irange(nBins):
        if not is_finite(maxY[b]):
            continue
        if maxY[b] < r.y - 0.09 or maxY[b] > r.y + 0.14:
            continue
        valid.append(Obj(z=zLo + (b + 0.5) * step, y=maxY[b], x=div(sumX[b], cntX[b]) if js_at(cntX, b) else r.x))
    if len(valid) < 2:
        d = r.depth or 0.24
        z0 = r.z - d * 0.45
        z1 = r.z + d * 0.45
        return Obj(x=r.x, y=r.y, z=r.z, depth=d, width=r.width or 0.05, zMin=z0, zMax=z1, topAt=lambda z,
            *_: r.y if z >= z0 - 0.025 and z <= z1 + 0.025 else None, xAt=lambda *_: r.x, slopeAt=lambda *_: 0)

    # Keep only the contiguous restable span containing (or nearest to) the armrest anchor `r.z`.
    bestStart = 0
    bestEnd = 0
    curStart = 0
    for i in range(1, len(valid) + 1):
        broken = i == len(valid) or valid[i].z - js_at(valid, i - 1).z > 0.075 or abs_(div(valid[i].y - js_at(valid,
            i - 1).y, max_(0.015, valid[i].z - js_at(valid, i - 1).z))) > 1.8
        if broken:
            span = [curStart, i - 1]
            contains = js_at(valid, span[0]).z <= r.z + 0.06 and js_at(valid, span[1]).z >= r.z - 0.06
            prevContains = valid[bestStart].z <= r.z + 0.06 and valid[bestEnd].z >= r.z - 0.06
            if contains and not prevContains or contains == prevContains and span[1] - span[0] > bestEnd - bestStart:
                bestStart = span[0]
                bestEnd = span[1]
            curStart = i
    pts = slice_of(valid, bestStart, bestEnd + 1)
    zMin = pts[0].z
    zMax = pts[len(pts) - 1].z

    def sample(z, *_):
        if len(pts) == 1:
            return pts[0]
        zc = clamp(z, zMin, zMax)
        i = 0
        while i < len(pts) - 2 and pts[i + 1].z < zc:
            i += 1
        a = pts[i]
        b = js_at(pts, i + 1)
        t = clamp(div(zc - a.z, max_(1e-5, b.z - a.z)), 0, 1)
        return Obj(x=lerp(a.x, b.x, t), y=lerp(a.y, b.y, t))
    def topAt(z, *_):
        return None if z < zMin - 0.025 or z > zMax + 0.025 else sample(z).y
    def xAt(z, *_):
        return sample(z).x
    def slopeAt(z, *_):
        z0 = clamp(z - 0.025, zMin, zMax)
        z1 = clamp(z + 0.025, zMin, zMax)
        if z1 - z0 < 0.008:
            return 0
        return atan2(sample(z1).y - sample(z0).y, z1 - z0)
    midZ = clamp(r.z, zMin, zMax)
    return Obj(x=xAt(midZ), y=r.y if nil(got := topAt(midZ)) else got, z=midZ, depth=max_(0.08, zMax - zMin),
        width=r.width or 0.05, zMin=zMin, zMax=zMax, topAt=topAt, xAt=xAt, slopeAt=slopeAt)

def measureLibrarySeat(figure, piece, opts=undefined):
    """Single adapter measuring a library seat `Object3D` via public anchors, solids, and `seatSpecOf()`."""
    placeIndex, table = fields(opts, placeIndex=0, table=None)
    piece.updateWorldMatrix(True, True)
    stage = get(get(figure, "root"), "parent") or None
    places = piece.userData.anchors.places if isinstance(get(get(piece.userData, "anchors"), "places"), list) else None
    place = js_at(places, clamp(math.floor(placeIndex), 0, length(places)
        - 1)) if not nil(places) and length(places) else piece
    place.updateWorldMatrix(True, True)

    spec = _motions.seatSpecOf(figure, place)
    root = Obj(x=spec.x, y=default(spec.floorY, 0), z=spec.z, yaw=spec.yaw)
    seatY = spec.y - root.y
    pA = anchorsOf(piece) or Obj()
    plA = anchorsOf(place) or Obj()
    sf = plA.seat or pA.seat or Obj()
    info = get(piece.userData, "info") or Obj()
    plInfo = get(place.userData, "info") or Obj()

    stageW = stage.matrixWorld if stage else _m.identity()
    worldToPlace = stageW.clone().multiply(T.Matrix4().makeRotationY(root.yaw).setPosition(root.x, root.y,
        root.z)).invert()
    solids = transformSolids(piece, worldToPlace, False)

    width = default(info.seatWidth if nil(sf.width) else sf.width, 0.50)
    depth = default(info.seatDepth if nil(sf.depth) else sf.depth, 0.45)
    sink = default(sf.sink, 0)
    legless = bool(sf.legless)
    front = default(plInfo.ahead, depth * 0.5)
    top = max_(seatY, (spec.y if nil(spec.top) else spec.top) - root.y)
    backZ = front - depth
    backFaceZ = -math.inf
    backTopY = -math.inf
    backTopZ = -0.25
    armClearR = -math.inf
    armClearL = math.inf
    blockedUnder = legless or top <= 0.12

    for i in range(len(solids)):
        s = solids[i]
        isPan = s.minX <= 0.20 and s.maxX >= -0.20 and s.maxY >= seatY - 0.12 and s.maxY <= seatY + 0.08 and not Regex("back|roll|wrap|quilt|slat|crest|stile|leg|foot|rail|base|arm",
            "i").test(s.name)
        if isPan and s.maxZ > 0.02 and not info.seatDepth > 0.9:
            front = max_(front, s.maxZ)
        if isPan and s.maxZ >= -0.04 and s.maxY > top:
            top = s.maxY
        if isPan and s.minZ < backZ and s.minZ >= -0.45:
            backZ = s.minZ
        if s.maxY > seatY + 0.055 and s.minY < seatY + 0.42 and s.maxZ > 0.02 and s.minZ < front + 0.14:
            if s.maxX < -0.06 and s.maxX > armClearR:
                armClearR = s.maxX
            if s.minX > 0.06 and s.minX < armClearL:
                armClearL = s.minX
        if s.minX <= 0.08 and s.maxX >= -0.08 and s.maxY > top + 0.06 and s.maxZ <= 0.02 and not Regex("cushion|deck|seat",
                "i").test(s.name):
            if s.maxZ > backFaceZ and s.minY <= top + 0.40:
                backFaceZ = s.maxZ
            if s.maxY > backTopY and s.maxZ < -0.04:
                backTopY = s.maxY
                backTopZ = 0.5 * (s.minZ + s.maxZ)
        if not blockedUnder and s.minY < top - 0.12 and s.maxY > 0.05 and s.maxZ > 0.02 and s.minZ < front - 0.02:
            if min_(s.maxX, 0.14) - max_(s.minX, -0.14) > 0.16 and min_(s.maxY, top - 0.08) - max_(s.minY, 0.02) > 0.12:
                blockedUnder = True
    if spec.front > 0.08 and not info.seatDepth > 0.9:
        front = max_(front, spec.front)

    def fn(f):
        f.node.updateWorldMatrix(True, False)
        wp = anchorPoint(f, _v.set(0, 0, 0)).clone().applyMatrix4(worldToPlace)
        return Obj(kind=f.kind, x=wp.x, y=wp.y, z=wp.z, width=f.width, depth=f.depth)
    rests = [fn(v) for v in (pA.rest if truthy(pA.rest) else [])]
    backRest = next((r for r in rests if r.kind == "back"), undefined) or None
    hasBack = bool(is_finite(backTopY) and backTopY >= top + 0.16 or not nil(sf.backHeight) and sf.backHeight >= top
        + 0.16 or backRest and not is_finite(backTopY))
    if not is_finite(backFaceZ) and backRest:
        backFaceZ = backRest.z
    backTop = Obj(y=backTopY, z=backTopZ, width=default(info.seatWidth,
        width)) if is_finite(backTopY) else Obj(y=sf.backHeight, z=default(get(backRest, "z"), backZ) - 0.05,
        width=width) if not nil(sf.backHeight) else None

    armRests = [None, None]
    for i in range(len(rests)):
        r = rests[i]
        if not r.kind in ("forearm", "elbow", "hand",) or abs_(r.x) < 0.14 or abs_(r.x) > 0.56:
            continue
        idx = 0 if r.x < 0 else 1
        sampled = sampleArmrestCurve(piece, worldToPlace, r, seatY, backZ, front)
        if not js_at(armRests, idx) or abs_(sampled.x) < abs_(armRests[idx].x):
            put(armRests, idx, sampled)

    rail = None
    fr = next((r for r in rests if r.kind == "foot"), undefined)
    if fr:
        ry = fr.y
        for i in range(len(solids)):
            if Regex("footBar|rail", "i").test(solids[i].name) and solids[i].maxY > ry and solids[i].maxY < top - 0.14:
                ry = solids[i].maxY
        if ry <= top - 0.14 and ry >= 0.05:
            rail = Obj(y=ry, z=fr.z, width=default(fr.width, width * 0.8))
    elif plInfo.rail and plInfo.rail.y <= top - 0.14 and plInfo.rail.y >= 0.05:
        rail = Obj(y=plInfo.rail.y, z=plInfo.rail.ahead, width=width * 0.72)

    tableUnderY = math.inf
    tableTopY = -math.inf
    tableNearZ = math.inf
    allSolids = solids[:]
    if table:
        if get(table, "isObject3D"):
            table.updateWorldMatrix(True, True)
            push(allSolids, *transformSolids(table, worldToPlace, True))
            surf = get(get(get(table.userData, "nx"), "surfaces"), 0)
            if surf:
                toPlace = worldToPlace.clone().multiply(table.matrixWorld)
                tableTopY = _v.set(0, surf.topY, 0).applyMatrix4(toPlace).y
                tableUnderY = _v.set(0, surf.topY - 0.05 if nil(surf.underApronY) else surf.underApronY,
                    0).applyMatrix4(toPlace).y
                for px, pz, *_ in surf.polygon if truthy(surf.polygon) else []:
                    lz = _v.set(px, surf.topY, pz).applyMatrix4(toPlace).z
                    if lz > 0.02 and lz < tableNearZ:
                        tableNearZ = lz
                if not is_finite(tableNearZ):
                    tableNearZ = 0.24
        else:
            tableTopY = default(table.top if nil(table.topY) else table.topY, 0.74) - root.y
            tableUnderY = (tableTopY - 0.05 + root.y if nil(table.underApronY) else table.underApronY) - root.y
            tableNearZ = default(table.nearZ, 0.22)

    # A raised seat is taken as it is drawn: surface, back rest, how deep it gives, and where this person settles.
    drawn = None
    if not legless and top > 0.12:
        ctx = _seat_postures.seatContextOf(figure, piece, Obj(placeIndex=placeIndex, table=table if get(table,
            "isObject3D") else None))
        profile = _seat_fit.seatProfile(ctx)
        fit = _seat_postures.settledFit(figure, ctx)
        z0 = profile.rear - 0.05
        give = Float64Array([_seat_fit.seatYield(figure, ctx, z0 + 0.01 * k) for k in range(math.ceil((profile.front
            - z0) / 0.01) + 12)])
        drawn = Obj(ctx=ctx, profile=profile, fit=fit, giveAt=lambda z, *_: js_at(give, clamp(iround((z - z0) / 0.01),
            0, length(give) - 1)))
        front = profile.front
        backZ = profile.rear

    e = piece.matrixWorld.elements
    return merge(emptySeat(root), isPiece=True, piece=piece, drawn=drawn, top=top,
        sitTop=(spec.y if nil(spec.top) else spec.top) - root.y, front=front, backZ=backZ, depth=depth, width=width,
        half=width * 0.5, open=not blockedUnder, hasBack=hasBack, backPitch=sf.backPitch or 0, backTop=backTop,
        backFaceZ=backFaceZ, sink=sink, legless=legless or top <= 0.12, rail=rail, armClearR=armClearR,
        armClearL=armClearL, armRests=armRests, tableUnderY=tableUnderY, tableTopY=tableTopY, tableNearZ=tableNearZ,
        solids=allSolids, floorOnly=legless or top <= 0.12,
        cacheKey=f"{text(piece.uuid)}|{text(placeIndex)}|{fixed(e[0], 3)},{fixed(e[12], 3)},{fixed(e[13], 3)},{fixed(e[14], 3)}|{text(get(table, "uuid") or "")}")

def normalizeSeat(figure, seat, opts=undefined):
    placeIndex, table = fields(opts, placeIndex=0, table=None)
    if nil(seat):
        r = Obj(x=figure.pose.root.x, y=figure.pose.root.y if truthy(figure.pose.root.y) else 0, z=figure.pose.root.z,
            yaw=figure.pose.root.yaw or 0) if get(figure.pose, "root") else Obj(x=figure.root.position.x,
            y=figure.root.position.y, z=figure.root.position.z, yaw=figure.root.rotation.y)
        return emptySeat(r)
    if get(seat, "isObject3D"):
        return measureLibrarySeat(figure, seat, Obj(placeIndex=placeIndex, table=table))
    if truthy(get(seat, "solids")) and truthy(get(seat, "root")) and not nil(get(seat, "half")):
        return seat

    ground = default(get(seat, "floorY") if nil(get(seat, "ground")) else get(seat, "ground"), 0)
    top = max_(0, default(get(seat, "y") if nil(get(seat, "top")) else get(seat, "top"), 0) - ground)
    depth = (0.42 if top > 0.05 else 0.60) if nil(get(seat, "depth")) else get(seat, "depth")
    front = (depth * 0.5 if top > 0.05 else 0) if nil(get(seat, "front")) else get(seat, "front")
    width = default(get(seat, "width"), 0.80)
    half = width * 0.5
    backZ = front - depth
    open = bool(get(seat, "open"))
    hasBack = bool(truthy(get(seat, "back")))
    sink = default(get(seat, "sink"), 0)
    root = Obj(x=default(get(seat, "x"), 0), y=ground, z=default(get(seat, "z"), 0), yaw=default(get(seat, "yaw"), 0))
    solids = []
    if top > 0.005:
        solids.append(Obj(name="seatSlab", minX=-half, maxX=half, minY=max_(0, top - 0.06) if open else 0, maxY=top,
            minZ=backZ, maxZ=front))
    if hasBack:
        solids.append(Obj(name="seatBack", minX=-half, maxX=half, minY=top, maxY=get(seat,
            "back") if is_number(get(seat, "back")) else top + 0.45, minZ=backZ - 0.08, maxZ=backZ))

    tableUnderY = math.inf
    tableTopY = -math.inf
    tableNearZ = math.inf
    tbl = table or get(seat, "table") or None
    if tbl:
        tableTopY = default(tbl.top if nil(tbl.topY) else tbl.topY, 0.74) - ground
        tableUnderY = (tableTopY - 0.05 + ground if nil(tbl.underApronY) else tbl.underApronY) - ground
        tableNearZ = default(tbl.nearZ, 0.22)
    rail = Obj(y=get(seat, "rail").y - ground, z=default(get(seat, "rail").z, front), width=default(get(seat,
        "rail").width, width)) if not nil(get(get(seat, "rail"), "y")) else None
    return merge(emptySeat(root), top=top, sitTop=top, front=front, backZ=backZ, depth=depth, width=width, half=half,
        open=open, hasBack=hasBack, backPitch=default(get(seat, "backPitch"), 0.08),
        backFaceZ=backZ if hasBack else -math.inf, backTop=Obj(y=get(seat, "back") if is_number(get(seat,
        "back")) else top + 0.45, z=backZ - 0.03, width=width) if hasBack else None, sink=sink, legless=top <= 0.12,
        rail=rail, armClearR=default(get(seat, "armClearR"), -math.inf), armClearL=default(get(seat, "armClearL"),
        math.inf), tableUnderY=tableUnderY, tableTopY=tableTopY, tableNearZ=tableNearZ, solids=solids,
        floorOnly=top <= 0.12)

def seatHipYRig(figure, seat, dzRig=undefined):
    if dzRig is undefined:
        dzRig = 0
    s = figure.dims.scale
    if seat.drawn:
        return div(_seat_fit.hipHeight(figure, seat.drawn.ctx, dzRig * s), s)
    allowSink = 0.0012 * min_(1, s)
    return div(seat.top + 0.102 * s - allowSink, s)

def seatBackZAt(seat, x, y):
    if seat.drawn:
        return seat.drawn.profile.back(x, y) if y > seat.drawn.profile.low else -math.inf
    best = -math.inf
    for i in range(length(seat.solids)):
        s = seat.solids[i]
        if s.companion or s.maxZ > 0.02 or s.maxY <= seat.top + 0.008:
            continue
        if s.minX > x + 0.02 or s.maxX < x - 0.02 or s.minY > y + 0.02 or s.maxY < y - 0.02:
            continue
        if Regex("cushion|deck|seat(?!Back)", "i").test(s.name) and s.maxY <= seat.top + 0.035:
            continue
        if s.maxZ > best:
            best = s.maxZ
    return best

# Dense clothed back contour `[h, rz, rx]` in rig units (dense, to cross open hoops smoothly).
BACK_PROFILE = freeze_data([[0.00, 0.130, 0.174], [0.04, 0.126, 0.172], [0.08, 0.122, 0.170], [0.12, 0.120, 0.168],
    [0.16, 0.119, 0.167], [0.20, 0.118, 0.166], [0.24, 0.120, 0.169], [0.28, 0.121, 0.172], [0.32, 0.124, 0.176], [0.36,
    0.128, 0.183], [0.40, 0.131, 0.189], [0.44, 0.134, 0.196], [0.46, 0.136, 0.200]])

def backGapOf(figure, seat, hipX, hipZ, hipY, leanRad, minH=0):
    """Signed air gap (m) between clothed back (`h >= minH`) and backrest; negative = inside."""
    s = figure.dims.scale
    b = figure.build or 1
    hem = effectiveHemOf(figure)
    cloth = (0.015 if hem < -0.30 else 0.009 if hem < -0.15 else 0.004) + (0.008 if hasApronOf(figure) else 0)
    hp = -min_(0.4 * leanRad, 5 * RAD) if leanRad > 0 else -0.4 * leanRad
    sp = -leanRad - hp
    p1 = hp + 0.42 * sp
    p2 = hp + sp
    least = math.inf
    fine = 2 if seat.drawn else 1  # between the rows as well: a thin top rail would slip through 4 cm
    for k in range((len(BACK_PROFILE) - 1) * fine + 1):
        lo = BACK_PROFILE[math.floor(k / fine)]
        hi = BACK_PROFILE[math.ceil(k / fine)]
        h = 0.5 * (lo[0] + hi[0])
        r0 = 0.5 * (lo[1] + hi[1])
        rx0 = 0.5 * (lo[2] + hi[2])
        if h < minH:
            continue
        rz = r0 * b + cloth
        rx = rx0 * b + cloth * 0.5
        hLow = min_(h, RIG.lumbarY)
        hHigh = max_(0, h - RIG.lumbarY)
        p = p2 if hHigh > 0 else p1
        c1 = hLow * cos(p1) + hHigh * cos(p2)
        s1 = hLow * sin(p1) + hHigh * sin(p2)
        snP = sin(p)
        csP = cos(p)
        xs = [-0.17, -0.13, -0.07, 0, 0.07, 0.13, 0.17] if h >= 0.30 else [-0.14, -0.07, 0, 0.07, 0.14]
        for xi in range(len(xs)):
            u = div(xs[xi], rx)
            if u * u >= 0.96:
                continue
            r = rz * sqrt(1 - u * u)
            py = hipY + s * (c1 + r * snP)
            if py <= seat.top + 0.06:
                continue
            bz = seatBackZAt(seat, hipX + xs[xi] * s, py)
            if is_finite(bz):
                least = min_(least, hipZ + s * (s1 - r * csP) - bz)
        if h >= (0.24 if seat.drawn else 0.32):
            for sx in [-0.25, -0.215, 0.215, 0.25] if seat.drawn else [-0.215, 0.215]:
                py = hipY + s * (c1 + 0.068 * snP)
                if py <= seat.top + 0.06:
                    continue
                bz = seatBackZAt(seat, hipX + sx * s, py)
                if is_finite(bz):
                    least = min_(least, hipZ + s * (s1 - 0.068 * csP) - bz)
    return least

def leanToBack(figure, seat, hipX, hipZ, hipY, mostRad):
    """Bisects backward lean to shoulder-blade backrest contact; `null` if unreachable, `NaN` if inside."""
    if not seat.hasBack or not seat.backTop or seat.backTop.y < seat.top + 0.16:
        return None
    lo = -4 * RAD
    hi = mostRad
    if backGapOf(figure, seat, hipX, hipZ, hipY, lo, 0) < 0:
        return math.nan
    if backGapOf(figure, seat, hipX, hipZ, hipY, hi, 0.12) > 0.008:
        return None
    for i in range(14):
        m = 0.5 * (lo + hi)
        # Far back the shoulder blades round out over the top of the back rest: a little more room there.
        if backGapOf(figure, seat, hipX, hipZ, hipY, m, 0) > 0.002 + 0.07 * max_(0, m - 28 * RAD):
            lo = m
        else:
            hi = m
    return lo if backGapOf(figure, seat, hipX, hipZ, hipY, lo, 0.12) <= 0.018 else None

# ── Leg Kinematics & Curved-Leg Sampling ─────────────────────────────────────
def hipOf(h, side):
    _v.set(side * RIG.hipX, 0, 0).applyEuler(_e.set(h.pitch or 0, h.yaw or 0, h.roll or 0, "YXZ"))
    return [h.dx + _v.x, h.dy + _v.y, h.dz + _v.z]

def finishLeg(hip, knee, ankle, pointDeg, rollDeg):
    sx = ankle[0] - knee[0]
    sy = ankle[1] - knee[1]
    sz = ankle[2] - knee[2]
    tx = knee[0] - hip[0]
    ty = knee[1] - hip[1]
    tz = knee[2] - hip[2]
    sl = hypot(sx, sy, sz) or 1
    tl = hypot(tx, ty, tz) or 1
    sx /= sl
    sy /= sl
    sz /= sl
    tx /= tl
    ty /= tl
    tz /= tl
    d = tx * sx + ty * sy + tz * sz
    fx = tx - d * sx
    fy = ty - d * sy
    fz = tz - d * sz
    fl = hypot(fx, fy, fz)
    if fl < 0.05:
        fx = 0
        fy = 0
        fz = 1
        fl = 1
    fx = div(fx, fl)
    fy = div(fy, fl)
    fz = div(fz, fl)
    lx = -sy * fz + sz * fy
    ly = -sz * fx + sx * fz
    lz = -sx * fy + sy * fx
    ll = hypot(lx, ly, lz) or 1
    quat = T.Quaternion().setFromRotationMatrix(_m.makeBasis(_bX.set(lx / ll, ly / ll, lz / ll), _bY.set(-sx, -sy, -sz),
        _bZ.set(fx, fy, fz)))
    if pointDeg:
        quat.multiply(_q.setFromEuler(_e.set(pointDeg * RAD, 0, 0, "YXZ")))
    if rollDeg:
        quat.multiply(_q.setFromEuler(_e.set(0, 0, rollDeg * RAD, "YXZ")))
    return Obj(hip=hip, knee=knee, ankle=ankle, ref=[fx, fy, fz], quat=quat, planted=False, pitch=0, yaw=0, toeBend=0,
        miss=0, pos=None)

def buildFreeLeg(hip, side, l):
    a = l.out * RAD
    e = l.up * RAD
    k = l.bend * RAD
    t = l.turn * RAD
    tx = side * sin(a) * cos(e)
    ty = sin(e)
    tz = cos(a) * cos(e)
    nx = tx * ty
    ny = ty * ty - 1
    nz = tz * ty
    nl = hypot(nx, ny, nz) or 1
    nx /= nl
    ny /= nl
    nz /= nl
    mx = ny * tz - nz * ty
    my = nz * tx - nx * tz
    mz = nx * ty - ny * tx
    ml = hypot(mx, my, mz) or 1
    mx /= ml
    my /= ml
    mz /= ml
    if mx * side > 0:
        mx = -mx
        my = -my
        mz = -mz
    ct = cos(t)
    st = sin(t)
    ck = cos(k)
    sk = sin(k)
    knee = [hip[0] + tx * RIG.thigh, hip[1] + ty * RIG.thigh, hip[2] + tz * RIG.thigh]
    ankle = [knee[0] + (tx * ck + (nx * ct + mx * st) * sk) * RIG.shin, knee[1] + (ty * ck + (ny * ct + my * st) * sk)
        * RIG.shin, knee[2] + (tz * ck + (nz * ct + mz * st) * sk) * RIG.shin]
    return finishLeg(hip, knee, ankle, default(l.point, 24), l.roll or 0)

def buildFootLeg(hip, side, l):
    p = (l.lift or 0) * RAD
    yaw0 = (l.yaw or 0) * RAD
    fy = l.y if truthy(l.y) else 0
    o = (l.knee if truthy(l.knee) else 0) * RAD
    pivot = RIG.ball if p > 0 else -RIG.heel if p < 0 else 0
    along = pivot - pivot * cos(p) + RIG.ankleY * sin(p)
    up = RIG.ankleY * cos(p) + pivot * sin(p)
    def solveAt(y):
        dx = l.x + sin(y) * along - hip[0]
        dy = fy + up - hip[1]
        dz = l.z + cos(y) * along - hip[2]
        rawL = hypot(dx, dy, dz)
        L = min_(max_(rawL, 0.12), MAX_LEG_REACH)
        invL = 1 / (rawL or 1)
        nx = dx * invL
        ny = dy * invL
        nz = dz * invL
        c = div(RIG.thigh * RIG.thigh - RIG.shin * RIG.shin + L * L, 2 * L)
        r = sqrt(max_(0, RIG.thigh * RIG.thigh - c * c))
        ux = side * sin(o)
        uy = 0.15
        uz = cos(o)
        un = ux * nx + uy * ny + uz * nz
        ux -= un * nx
        uy -= un * ny
        uz -= un * nz
        ul = hypot(ux, uy, uz) or 1
        leg = finishLeg(hip, [hip[0] + nx * c + ux / ul * r, hip[1] + ny * c + uy / ul * r,
            hip[2] + nz * c + uz / ul * r], [hip[0] + nx * L, hip[1] + ny * L, hip[2] + nz * L], 0, 0)
        leg.miss = max_(0, rawL - MAX_LEG_REACH)
        return leg
    leg = solveAt(yaw0)
    flexYaw = atan2(leg.ref[0], leg.ref[2])
    dyaw = yaw0 - flexYaw
    while dyaw > math.pi:
        dyaw -= 2 * math.pi
    while dyaw < -math.pi:
        dyaw += 2 * math.pi
    alignedYaw = flexYaw + clamp(dyaw, -5 * RAD, 5 * RAD)
    if abs_(p) > 0.05 and abs_(alignedYaw - yaw0) > 0.02:
        leg = solveAt(alignedYaw)
    leg.quat = T.Quaternion().setFromEuler(_e.set(p, alignedYaw, 0, "YXZ"))
    leg.planted = True
    leg.pitch = p
    leg.yaw = alignedYaw
    leg.toeBend = p if p > 0 else 0
    leg.kneeDeg = l.knee if truthy(l.knee) else 0
    leg.pos = [l.x, fy, l.z]
    leg.supportY = fy
    leg.onRail = bool(l.onRail)
    return leg

def legAnglesOf(leg, hipQuatInv, side):
    _v.set(leg.knee[0] - leg.hip[0], leg.knee[1] - leg.hip[1], leg.knee[2] - leg.hip[2]).normalize()
    _v2.set(leg.ankle[0] - leg.knee[0], leg.ankle[1] - leg.knee[1], leg.ankle[2] - leg.knee[2]).normalize()
    if hipQuatInv:
        _v.applyQuaternion(hipQuatInv)
        _v2.applyQuaternion(hipQuatInv)
    tx = _v.x
    ty = _v.y
    tz = _v.z
    sx = _v2.x
    sy = _v2.y
    sz = _v2.z
    nx = tx * ty
    ny = ty * ty - 1
    nz = tz * ty
    nl = hypot(nx, ny, nz) or 1
    nx /= nl
    ny /= nl
    nz /= nl
    mx = ny * tz - nz * ty
    my = nz * tx - nx * tz
    mz = nx * ty - ny * tx
    ml = hypot(mx, my, mz) or 1
    mx /= ml
    my /= ml
    mz /= ml
    if mx * side > 0:
        mx = -mx
        my = -my
        mz = -mz
    return Obj(out=atan2(side * tx, tz) / RAD, up=asin(clamp(ty, -1, 1)) / RAD, bend=acos(clamp(tx * sx + ty * sy + tz
        * sz, -1, 1)) / RAD, turn=atan2(sx * mx + sy * my + sz * mz, sx * nx + sy * ny + sz * nz) / RAD)

def sampleCurvedLeg(joints, scale, fill, legCut, buf):
    h = joints.hip
    k = joints.knee
    a = joints.ankle
    d1x = k[0] - h[0]
    d1y = k[1] - h[1]
    d1z = k[2] - h[2]
    d2x = a[0] - k[0]
    d2y = a[1] - k[1]
    d2z = a[2] - k[2]
    l1 = hypot(d1x, d1y, d1z) or 1
    l2 = hypot(d2x, d2y, d2z) or 1
    d1x /= l1
    d1y /= l1
    d1z /= l1
    d2x /= l2
    d2y /= l2
    d2z /= l2
    folded = 0.5 - 0.5 * (d1x * d2x + d1y * d2y + d1z * d2z)
    rd = KNEE_ROUND * scale
    fx = k[0] - d1x * rd
    fy = k[1] - d1y * rd
    fz = k[2] - d1z * rd
    tx = k[0] + d2x * rd
    ty = k[1] + d2y * rd
    tz = k[2] + d2z * rd
    total = l1 + l2
    for n in range(LEG_SAMPLES):
        t = div(n, LEG_SAMPLES - 1) * total
        share = t / l1 if t <= l1 else 1 + (t - l1) / l2
        r = legRadiusAt(share, fill, legCut) * scale
        px = undefined
        py = undefined
        pz = undefined
        bq = clamp(div(t - l1 + rd, 2 * rd), 0, 1)
        if bq <= 0:
            px = h[0] + d1x * t
            py = h[1] + d1y * t
            pz = h[2] + d1z * t
        elif bq >= 1:
            v = t - l1
            px = k[0] + d2x * v
            py = k[1] + d2y * v
            pz = k[2] + d2z * v
        else:
            u1 = 1 - bq
            px = u1 * u1 * fx + 2 * bq * u1 * k[0] + bq * bq * tx
            py = u1 * u1 * fy + 2 * bq * u1 * k[1] + bq * bq * ty
            pz = u1 * u1 * fz + 2 * bq * u1 * k[2] + bq * bq * tz
            r += KNEE_POINT * scale * folded * sin(math.pi * bq) ** 2
        o = n * 5
        buf[o] = px
        buf[o + 1] = py
        buf[o + 2] = pz
        buf[o + 3] = r
        buf[o + 4] = share

def pointToCurve(px, py, pz, buf, minQ=0):
    bestD = math.inf
    bestR = 0.07
    bestQ = 0
    for n in range(LEG_SAMPLES - 1):
        o0 = n * 5
        o1 = (n + 1) * 5
        if buf[o1 + 4] < minQ:
            continue
        ax = buf[o0]
        ay = js_at(buf, o0 + 1)
        az = js_at(buf, o0 + 2)
        ux = buf[o1] - ax
        uy = buf[o1 + 1] - ay
        uz = buf[o1 + 2] - az
        lenSq = ux * ux + uy * uy + uz * uz
        t = clamp(((px - ax) * ux + (py - ay) * uy + (pz - az) * uz) / lenSq, 0, 1) if lenSq > 1e-12 else 0
        q = buf[o0 + 4] + (buf[o1 + 4] - buf[o0 + 4]) * t
        if q < minQ:
            continue
        d = hypot(px - (ax + ux * t), py - (ay + uy * t), pz - (az + uz * t))
        r = buf[o0 + 3] + (buf[o1 + 3] - buf[o0 + 3]) * t
        if d - r < bestD - bestR:
            bestD = d
            bestR = r
            bestQ = q
    return Obj(d=bestD, r=bestR, q=bestQ)

def measureLegBuffers(buf0, buf1, minQ=0.36):
    minGap = math.inf
    minRatio = math.inf
    maxCrush = 0
    worstLimit = 1
    worstAt = None
    touchAt = None
    for i in range(2):
        A = buf1 if i else buf0
        B = buf0 if i else buf1
        for n in range(LEG_SAMPLES):
            o = n * 5
            q = js_at(A, o + 4)
            if q <= minQ:
                continue
            hit = pointToCurve(A[o], A[o + 1], A[o + 2], B, minQ)
            sumR = A[o + 3] + hit.r
            ratio = div(hit.d, sumR)
            req = minLegRatioFor(q, hit.q)
            if hit.d - sumR < minGap:
                minGap = hit.d - sumR
            if ratio < minRatio:
                minRatio = ratio
                touchAt = [hit.q, q] if i else [q, hit.q]
            if req - ratio > maxCrush:
                maxCrush = req - ratio
                worstLimit = req
                worstAt = [hit.q, q] if i else [q, hit.q]
    return Obj(minGap=minGap, minRatio=minRatio, maxCrush=maxCrush, worstLimit=worstLimit, worstAt=worstAt,
        touchAt=touchAt)

def pointToBoxSigned(px, py, pz, x0, y0, z0, x1, y1, z1):
    dx = x0 - px if px < x0 else px - x1 if px > x1 else 0
    dy = y0 - py if py < y0 else py - y1 if py > y1 else 0
    dz = z0 - pz if pz < z0 else pz - z1 if pz > z1 else 0
    return hypot(dx, dy, dz) if dx or dy or dz else -min_(px - x0, x1 - px, py - y0, y1 - py, pz - z0, z1 - pz)

def rateCandidate(figure, legs, hips, seat, way, sideSign, wayName=undefined):
    if wayName is undefined:
        wayName = ""
    s = figure.dims.scale
    invS = div(1, s)
    fill = 0.94 + 0.06 * figure.build
    legCut = get(figure.footwear, "legCut") or None
    shoes = [shoeOutlineOf(figure, 0), shoeOutlineOf(figure, 1)]
    hem = effectiveHemOf(figure)
    cost = 0
    why = Obj()
    def pay(name, x, w=1):
        nonlocal cost
        if x > 0:
            cost += w * (x * 100) ** 2
            if not why[name] >= x:
                why[name] = x

    sampleCurvedLeg(legs[0], 1, fill, legCut, _legBuf[0])
    sampleCurvedLeg(legs[1], 1, fill, legCut, _legBuf[1])
    src_2 = measureLegBuffers(_legBuf[0], _legBuf[1], 0.36)
    minGap, least, maxCrush, touchAt = src_2.minGap, src_2.minRatio, src_2.maxCrush, src_2.touchAt
    if maxCrush > 0:
        pay("press", maxCrush * 0.16 * fill, 6)

    for i in range(2):
        sh = shoes[i]
        leg = legs[i]
        ank = leg.ankle
        dst = _shoeWorld[i]
        src = sh.pts
        tb = leg.toeBend or 0
        cTb = cos(-tb) if tb > 1e-5 else 1
        sTb = sin(-tb) if tb > 1e-5 else 0
        for k in irange(sh.count):
            o = k * 3
            sx = src[o]
            sy = src[o + 1]
            sz = src[o + 2]
            if tb > 1e-5 and sz > RIG.ball:
                dy = sy + RIG.ankleY
                dz = sz - RIG.ball
                sy = dy * cTb - dz * sTb - RIG.ankleY
                sz = dy * sTb + dz * cTb + RIG.ball
            _v.set(sx, sy, sz).applyQuaternion(leg.quat)
            dst[o] = ank[0] + _v.x
            dst[o + 1] = ank[1] + _v.y
            dst[o + 2] = ank[2] + _v.z

    seatTopRig = seat.top * invS
    seatSitTopRig = seat.sitTop * invS
    seatFrontRig = seat.front * invS
    seatHalfRig = seat.half * invS
    seatBackRig = seat.backZ * invS
    tableUnderRig = seat.tableUnderY * invS
    tableNearRig = seat.tableNearZ * invS
    allowFront = 0.001 if seat.sink > 0 else 0.009
    allowMid = 0.0005
    shoePad = default(way.shoeLegPad, 0.0075)
    solids = seat.solids
    hipQInv = _q2.setFromEuler(_e.set(hips.pitch or 0, hips.yaw or 0, hips.roll or 0, "YXZ")).invert()
    longCoat = hem < -0.30 and not hasApronOf(figure)

    for i in range(2):
        leg = legs[i]
        otherBuf = js_at(_legBuf, 1 - i)
        sh = shoes[i]
        oSh = js_at(shoes, 1 - i)
        oLeg = js_at(legs, 1 - i)
        sw = _shoeWorld[i]
        if leg.miss > 0:
            pay("reach", leg.miss, 4)
        _qInv.copy(oLeg.quat).invert()
        for k in irange(sh.count):
            o = k * 3
            px = sw[o]
            py = js_at(sw, o + 1)
            pz = js_at(sw, o + 2)
            hitL = pointToCurve(px, py, pz, otherBuf, 0.05)
            pay("shoeLeg", hitL.r + shoePad - hitL.d, 4.5)
            _v.set(px - oLeg.ankle[0], py - oLeg.ankle[1], pz - oLeg.ankle[2]).applyQuaternion(_qInv)
            for bi in irange(length(oSh.boxes)):
                b = oSh.boxes[bi]
                sd = pointToBoxSigned(_v.x, _v.y, _v.z, b[0], b[1], b[2], b[3], b[4], b[5])
                if sd < 0.005:
                    pay("shoes", 0.005 - sd, 4.5)
            if not leg.planted:
                pay("shoeFloor", 0.004 - py, 3)
            for si in range(len(solids)):
                sol = solids[si]
                if leg.onRail and Regex("footBar|rail",
                        "i").test(sol.name) and py >= sol.maxY * invS - 0.012 or leg.planted and sol.maxY * invS < 0.015:
                    continue
                sd = pointToBoxSigned(px, py, pz, sol.minX * invS, sol.minY * invS, sol.minZ * invS, sol.maxX * invS,
                    sol.maxY * invS, sol.maxZ * invS)
                if sd < 0.009:
                    pay("shoeSeat", 0.009 - sd, 3.5)

        if seat.drawn:
            # The thigh lies on the drawn seat, as deep in it as flesh and seat give.
            level = max_(0.5, div(hypot(leg.knee[0] - leg.hip[0], leg.knee[2] - leg.hip[2]), RIG.thigh))
            for k in range(1, 12 + 1):
                t = div(k, 12)
                x = lerp(leg.hip[0], leg.knee[0], t) * s
                z = lerp(leg.hip[2], leg.knee[2], t) * s
                pay("seat", (seat.drawn.profile.top(x, z) - seat.drawn.giveAt(z)) * invS + div(legRadiusAt(t, fill,
                    legCut) + 0.0005, level) - lerp(leg.hip[1], leg.knee[1], t), 14)
        if longCoat and seat.drawn and (not way.crossed
                or wayName == "crossed_knee") and leg.planted and not leg.onRail and wayName != "foot_on_rung":
            pay("shoeSeat", leg.knee[2] + 0.02 - leg.ankle[2], 1)  # calves out of the hem
        buf = _legBuf[i]
        for n in range(LEG_SAMPLES):
            o = n * 5
            px = buf[o]
            py = js_at(buf, o + 1)
            pz = js_at(buf, o + 2)
            r = js_at(buf, o + 3)
            q = js_at(buf, o + 4)
            pay("floor", r - 0.003 - py, 3)
            if tableUnderRig < 1e6 and pz > tableNearRig - 0.06:
                pay("table", py + r + 0.005 - tableUnderRig, 4)
            if q < 0.16:
                continue
            give = seat.drawn.giveAt(pz * s) * invS if seat.drawn and q <= 1.25 else 0
            if not (seat.drawn
                    and q <= 1.02) and abs_(px) <= seatHalfRig + r and pz <= seatFrontRig + r and pz >= seatBackRig - 0.06 and seat.top > 0.01:
                if q <= 1.02:
                    nearFront = pz >= seatFrontRig - 0.10 * invS
                    allow = allowFront if nearFront else allowMid
                    surfY = seatTopRig if nearFront else seatSitTopRig
                    if pz <= seatFrontRig:
                        if py - r < surfY - allow:
                            pay("seat", surfY - allow - (py - r), 2.5)
                    else:
                        dE = hypot(pz - seatFrontRig, abs_(seatTopRig - py))
                        if py < seatTopRig + r and dE < r - allow:
                            pay("seat", r - allow - dE, 2.5)
                elif pz < seatFrontRig + r and py > seatTopRig - 0.09 * invS and py < seatTopRig + r:
                    pay("shinSeat", min_(seatFrontRig + r - pz, seatTopRig + r - py) - (give if get(seat.drawn,
                        "profile", "soft") else 0), 3)
            for si in range(len(solids)):
                sol = solids[si]
                if q <= 1.02 and sol.maxY <= seat.top + 0.05 and (seat.drawn
                        or not Regex("arm|wrap|roll|back|post|spindle|rail|footBar|crest",
                        "i").test(sol.name)) or leg.onRail and q > 1.75 and Regex("footBar|rail", "i").test(sol.name):
                    continue
                sd = pointToBoxSigned(px, py, pz, sol.minX * invS, sol.minY * invS, sol.minZ * invS, sol.maxX * invS,
                    sol.maxY * invS, sol.maxZ * invS)
                need = (r + 0.004 if q <= 1.02 else r + 0.005) - (give if q > 1.02 and get(seat.drawn, "profile",
                    "soft") and sol.maxY <= seat.top + 0.05 else 0)
                if sd < need:
                    pay("armrest" if sol.maxY > seat.top + 0.05 and (sol.maxX < -0.05 or sol.minX > 0.05)
                        else "shinSeat" if q > 1.02 else "seat", need - sd, 3.5)
        ang = legAnglesOf(leg, hipQInv, 1 if i else -1)
        if ang.out > 56:
            pay("angle", (ang.out - 56) * 0.01, 4)
        if ang.out < -26:
            pay("angle", (-26 - ang.out) * 0.01, 4)
        if abs_(ang.turn) > 86:
            pay("angle", (abs_(ang.turn) - 86) * 0.01, 4)

    if not seat.floorOnly and not way.floor:
        marginM = seat.front - hips.dz * s
        if marginM < MIN_PELVIS_MARGIN + 0.004:
            pay("offSeat", (MIN_PELVIS_MARGIN + 0.004 - marginM) * invS, 6)
    if way.rest > 0 and minGap > -0.001:
        pay("floats", minGap + 0.002, 5)
    if way.touch and truthy(touchAt) and sideSign:
        a, b = take([touchAt[1], touchAt[0]] if sideSign > 0 else touchAt, 2)
        def off(x, item):
            lo, hi = take(item, 2)
            return max_(0, lo - x, x - hi)
        pay("place", 0.30 * off(a, way.touch[0]) + 0.30 * off(b, way.touch[1]), 2.5)
    return Obj(cost=cost, why=why, least=least, minGap=minGap, maxCrush=maxCrush, touchAt=touchAt)

# ── Sitting Way Leg Recipes & Coordinate-Descent Search ──────────────────────
LEG_WAYS = freeze_data(Obj(crossed_knee=Obj(crossed=True, rest=0.95, leanBack=True, touch=[[0.50, 1.38], [0.42, 1.15]],
    spine=-5, start=Obj(roll=[4.5, 1.2], x=[-0.06, 0.05], z=[0.36, 0.07], out=[-22, 6], up=[18, 6], bend=[84, 12],
    turn=[8, 10], hipYaw=[5, 3]), make=lambda v=undefined, s=undefined, *_: Obj(hips=Obj(roll=s * clamp(v.roll, 4, 6),
    yaw=-s * v.hipYaw), up=["free", Obj(out=v.out, up=v.up, bend=v.bend, turn=v.turn, point=24)], low=["foot",
    Obj(x=s * v.x, z=v.z, knee=5, yaw=-s * 6)])), ankle_on_knee=Obj(crossed=True, rest=0.97, leanBack=True,
    touch=[[1.36, 1.88], [0.54, 1.06]], spine=-5, start=Obj(x=[-0.11, 0.04], z=[0.42, 0.06], out=[36, 8], up=[14, 7],
    bend=[96, 9], turn=[80, 7], pt=[22, 4]), make=lambda v=undefined, s=undefined, *_: Obj(hips=Obj(roll=s * 2,
    yaw=s * 3), up=["free", Obj(out=v.out, up=v.up, bend=v.bend, turn=v.turn, point=clamp(v.pt, 18, 25))], low=["foot",
    Obj(x=s * v.x, z=v.z, knee=6, yaw=-s * 8)])), ankles_out=Obj(crossed=True, rest=0.985, leanBack=True, fwd=0.11,
    touch=[[1.48, 1.94], [1.54, 1.96]], spine=-11, start=Obj(x=[-0.02, 0.05], z=[0.64, 0.10], out=[-2, 8], up=[-10, 10],
    bend=[18, 14], turn=[22, 14], lift=[-14, 7], pt=[23, 6], roll=[5, 3]), make=lambda v=undefined, s=undefined,
    *_: Obj(hips=Obj(roll=0, yaw=0), up=["free", Obj(out=v.out, up=v.up, bend=v.bend, turn=v.turn, point=v.pt,
    roll=s * clamp(v.roll, -8, 8))], low=["foot", Obj(x=s * v.x, z=v.z, lift=v.lift, knee=12, yaw=-s * 8)])),
    ankles_under=Obj(crossed=True, open=True, rest=0.985, leanBack=True, touch=[[1.44, 1.84], [1.44, 1.84]], spine=-4,
    start=Obj(x=[0.068, 0.035], z=[0.22, 0.05], z2=[0.09, 0.05], lift=[32, 8], knee=[14, 6]), make=lambda v=undefined,
    s=undefined, *_: Obj(hips=Obj(roll=0, yaw=0), up=["foot", Obj(x=-s * v.x, z=v.z, lift=v.lift, knee=v.knee,
    yaw=-s * 18)], low=["foot", Obj(x=s * v.x, z=v.z2, lift=v.lift, knee=v.knee, yaw=s * 18)])),
    knees_turned=Obj(crossed=False, rest=0.99, leanBack=True, spine=-4, start=Obj(x=[0.19, 0.035], gap=[0.150, 0.020],
    z=[0.37, 0.05], knee=[14, 5], hipYaw=[7, 3]), make=lambda v=undefined, s=undefined, *_: Obj(hips=Obj(roll=0,
    yaw=-s * v.hipYaw), up=["foot", Obj(x=-s * (v.x - v.gap * 0.5), z=v.z, knee=-v.knee - 2, yaw=-s * 14)], low=["foot",
    Obj(x=-s * (v.x + v.gap * 0.5), z=v.z - 0.025, knee=v.knee, yaw=-s * 14)])), forearms=Obj(crossed=False, rest=0,
    fwd=0.04, spine=24, start=Obj(x=[0.17, 0.03], z=[0.42, 0.06], knee=[12, 4]), make=lambda v=undefined, s=undefined,
    *_: Obj(hips=Obj(roll=0, yaw=0, pitch=0), up=["foot", Obj(x=s * v.x, z=v.z, knee=v.knee, yaw=s * 12)], low=["foot",
    Obj(x=-s * v.x, z=v.z + 0.025, knee=v.knee, yaw=-s * 12)])), one_forward=Obj(crossed=False, rest=0, leanBack=True,
    spine=-4, start=Obj(x1=[0.115, 0.025], z1=[0.55, 0.07], x2=[0.105, 0.025], z2=[0.35, 0.05], lift1=[-10, 6], knee=[7,
    4]), make=lambda v=undefined, s=undefined, *_: Obj(hips=Obj(roll=0, yaw=s * 2.5), up=["foot", Obj(x=s * v.x1,
    z=v.z1, lift=v.lift1, knee=v.knee, yaw=s * 8)], low=["foot", Obj(x=-s * v.x2, z=v.z2, knee=v.knee, yaw=-s * 6)])),
    feet_down=Obj(crossed=False, rest=0, leanBack=True, spine=-4, start=Obj(x=[0.115, 0.025], z=[0.42, 0.06], knee=[7,
    4]), make=lambda v=undefined, s=undefined, *_: Obj(hips=Obj(roll=0, yaw=0), up=["foot", Obj(x=s * v.x, z=v.z + 0.02,
    knee=v.knee, yaw=s * 7)], low=["foot", Obj(x=-s * v.x, z=v.z - 0.01, knee=v.knee, yaw=-s * 6)])),
    on_a_step=Obj(crossed=False, rest=0, spine=8, start=Obj(x=[0.17, 0.035], z=[0.40, 0.06], knee=[12, 4]),
    make=lambda v=undefined, s=undefined, *_: Obj(hips=Obj(roll=0, yaw=0, pitch=0), up=["foot", Obj(x=s * v.x, z=v.z,
    knee=v.knee, yaw=s * 12)], low=["foot", Obj(x=-s * v.x, z=v.z + 0.025, knee=v.knee, yaw=-s * 12)])),
    feet_hang=Obj(crossed=False, rest=0, leanBack=True, spine=-3, start=Obj(bend=[80, 6], up=[-1, 3], out=[6, 3]),
    make=lambda v=undefined, *_: Obj(hips=Obj(roll=0, yaw=0), up=["free", Obj(out=v.out, up=v.up, bend=v.bend - 9,
    turn=0, point=22)], low=["free", Obj(out=v.out, up=v.up, bend=v.bend + 6, turn=0, point=25)])),
    foot_on_rung=Obj(crossed=False, rest=0, fwd=0, spine=3, start=Obj(x=[0.115, 0.03], z=[0.38, 0.06], x2=[0.085,
    0.025], rz=[0, 0.04], knee=[8, 5]), make=lambda v=undefined, s=undefined, S=undefined, *_: Obj(hips=Obj(roll=s * 2,
    yaw=s * 3), up=["foot", Obj(x=s * v.x2, y=S.railY, z=S.railZ + v.rz, knee=v.knee, yaw=s * 8, onRail=True)],
    low=["foot", Obj(x=-s * v.x2, y=S.railY, z=S.railZ + v.rz + 0.015, knee=v.knee, yaw=-s * 10,
    onRail=True)] if S.bothOnRail else ["foot", Obj(x=-s * v.x, y=0, z=v.z, knee=v.knee, yaw=-s * 10)])),
    cross_legged=Obj(floor=True, crossed=True, rest=0.985, shoeLegPad=0.0124, spine=12, start=Obj(out=[44, 8], up=[20,
    7], bend=[106, 12], turn=[68, 9], out2=[48, 8], up2=[14, 7], bend2=[118, 12], turn2=[70, 9], hipY=[0.104, 0.002],
    pt1=[28, 14], pt2=[26, 14], r1=[5, 3], r2=[-5, 3]), make=lambda v=undefined, s=undefined, *_: Obj(hips=Obj(roll=0,
    yaw=0, y=clamp(v.hipY, 0.100, 0.1055)), up=["free", Obj(out=v.out, up=v.up, bend=v.bend, turn=v.turn, point=v.pt1,
    roll=s * clamp(v.r1, -8, 8))], low=["free", Obj(out=v.out2, up=v.up2, bend=v.bend2, turn=v.turn2, point=v.pt2,
    roll=s * clamp(v.r2, -8, 8))])), knee_up=Obj(floor=True, crossed=False, rest=0, spine=10, start=Obj(out=[52, 4],
    up=[6, 5], bend=[132, 7], turn=[78, 6], x=[0.17, 0.03], z=[0.56, 0.05], hipY=[0.104, 0.002]),
    make=lambda v=undefined, s=undefined, *_: Obj(hips=Obj(roll=-s * 2, yaw=s * 4, pitch=4, y=clamp(v.hipY, 0.100,
    0.1055)), up=["foot", Obj(x=s * v.x, z=v.z, knee=10, yaw=s * 10)], low=["free", Obj(out=v.out, up=v.up,
    bend=clamp(v.bend, 100, 134), turn=v.turn, point=28)])), side_saddle=Obj(floor=True, crossed=True, rest=0.985,
    shoeLegPad=0.0118, spine=6, start=Obj(out=[50, 8], up=[8, 6], bend=[120, 12], turn=[78, 9], out2=[-18, 9], up2=[6,
    6], bend2=[124, 12], turn2=[-68, 10], hipY=[0.104, 0.002], pt1=[34, 14], pt2=[34, 14]), make=lambda v=undefined,
    s=undefined, *_: Obj(hips=Obj(roll=s * 4, yaw=s * 8, y=clamp(v.hipY, 0.100, 0.1055)), up=["free", Obj(out=v.out,
    up=v.up, bend=v.bend, turn=v.turn, point=v.pt1)], low=["free", Obj(out=v.out2, up=v.up2, bend=v.bend2, turn=v.turn2,
    point=v.pt2)])), kneeling=Obj(floor=True, crossed=False, rest=0, spine=-10, start=Obj(out=[16, 4], up=[-32, 5],
    bend=[148, 6], turn=[-6, 4], hipY=[0.300, 0.012], pt=[48, 8], fwd=[0.06, 0.08]), make=lambda v=undefined,
    *_: Obj(hips=Obj(roll=0, yaw=0, pitch=12, y=clamp(v.hipY, 0.275, 0.325)), up=["free", Obj(out=v.out, up=v.up,
    bend=clamp(v.bend, 136, 154), turn=v.turn, point=v.pt)], low=["free", Obj(out=v.out, up=v.up, bend=clamp(v.bend,
    136, 154), turn=v.turn, point=v.pt)])), slouched=Obj(crossed=False, rest=0, leanBack=True, fwd=0.085, spine=-16,
    start=Obj(x=[0.135, 0.03], z=[0.56, 0.07], knee=[12, 5]), make=lambda v=undefined, s=undefined,
    *_: Obj(hips=Obj(roll=0, yaw=0, pitch=-4), up=["foot", Obj(x=s * v.x, z=v.z + 0.03, knee=v.knee, yaw=s * 12)],
    low=["foot", Obj(x=-s * v.x, z=v.z, knee=v.knee, yaw=-s * 10)])), arm_back=Obj(crossed=False, rest=0, leanBack=True,
    spine=-5, start=Obj(x=[0.12, 0.025], z=[0.43, 0.06], knee=[8, 4]), make=lambda v=undefined, s=undefined,
    *_: Obj(hips=Obj(roll=-s * 2, yaw=-s * 6), up=["foot", Obj(x=s * v.x, z=v.z + 0.02, knee=v.knee, yaw=s * 8)],
    low=["foot", Obj(x=-s * v.x, z=v.z - 0.01, knee=v.knee, yaw=-s * 7)]))))

def buildCandidate(figure, way, s, seat, x, opts):
    scale = figure.dims.scale
    invS = div(1, scale)
    ctxS = Obj(railY=seat.rail.y * invS if seat.rail else 0, railZ=(seat.rail.z - 0.01 * scale) * invS if seat.rail
        else 0.20, bothOnRail=bool(opts.bothOnRail))
    spec = opts.makeOverride(x, s, ctxS) if opts.makeOverride else way.make(x, s, ctxS)
    maxDz = (seat.front - MIN_PELVIS_MARGIN - 0.005) * invS if not seat.floorOnly and not way.floor else 0.4
    dz = clamp(default(opts.baseDzRig, 0) + (x.fwd or 0), seat.backZ * invS + 0.11 if nil(opts.minDzRig)
        else opts.minDzRig, maxDz)
    rollRad = (spec.hips.roll or 0) * RAD
    rollLift = min_(0.0055, abs_(sin(rollRad)) * RIG.hipX * 0.68) if not seat.floorOnly and not way.floor else 0
    dy = (seat.top * invS + spec.hips.y if not nil(spec.hips.y) else seatHipYRig(figure, seat,
        dz)) + clamp(rollLift + (x.liftY or 0), 0, 0.0056)
    hips = Obj(dx=default(opts.baseDxRig, 0), dy=dy, dz=dz, pitch=(spec.hips.pitch or 0) * RAD,
        yaw=(spec.hips.yaw or 0) * RAD, roll=rollRad)
    legs = [None, None]
    for k, desc in [[s, spec.up], [-s, spec.low]]:
        hip = hipOf(hips, k)
        put(legs, 1 if k > 0 else 0, buildFreeLeg(hip, k, desc[1]) if js_at(desc, 0) == "free" else buildFootLeg(hip, k,
            merge(desc[1], lift=(desc[1].lift or 0) + (0 if desc[1].onRail else x.heel or 0),
            z=desc[1].z if desc[1].onRail else desc[1].z + hips.dz, y=default(desc[1].y, 0))))
    return Obj(hips=hips, legs=legs)

def isSolutionClean(rated, scale, way, drawn=None):
    lim = Obj(seat=0.0022 if drawn else 0.0035, shinSeat=0.0035, shoeSeat=0.0025, armrest=0.0025, table=0.0025,
        press=0.0012, shoeLeg=0.002, shoes=0.002, floor=0.003, shoeFloor=0.003, reach=0.005, offSeat=0.001)
    for k, val in entries(rated.why):
        if k == "angle" and val > 0.005 or k == "place" and val > 0.04 or not nil(js_at(lim,
                k)) and val * scale > js_at(lim, k):
            return False
    return not (way.rest > 0 and rated.minGap > 0.0045)

def evaluateTransitionClearance(figure, legs, hips, seat, opts=undefined):
    """Evaluates mid-transition leg, shoe, seat, table, and joint-angle clearance in rig units
    without enforcing static leg-on-leg resting contact. Used during plan-time clearance search
    for posture changes (e.g., crossing or uncrossing legs over a raised clearance key).
    """
    reqShinRatio, shoePad = fields(opts, reqShinRatio=0.99, shoePad=0.012)
    s = figure.dims.scale
    invS = div(1, s)
    fill = 0.94 + 0.06 * figure.build
    legCut = get(figure.footwear, "legCut") or None
    shoes = [shoeOutlineOf(figure, 0), shoeOutlineOf(figure, 1)]
    cost = 0
    why = Obj()
    def pay(name, x, w=1):
        nonlocal cost
        if x > 0:
            cost += w * (x * 100) ** 2
            if not why[name] >= x:
                why[name] = x

    sampleCurvedLeg(legs[0], 1, fill, legCut, _legBuf[0])
    sampleCurvedLeg(legs[1], 1, fill, legCut, _legBuf[1])
    src_2 = measureLegBuffers(_legBuf[0], _legBuf[1], 0.36)
    minGap, maxCrush = src_2.minGap, src_2.maxCrush
    if maxCrush > 0:
        pay("press", maxCrush * 0.18 * fill, 12)

    # Strict knee/shin clearance during swing so active leg clears stance leg cleanly.
    minShinRatio = math.inf
    for i in range(2):
        A = _legBuf[1] if i else _legBuf[0]
        B = _legBuf[0] if i else _legBuf[1]
        for n in range(LEG_SAMPLES):
            o = n * 5
            q = js_at(A, o + 4)
            if q < 0.85:
                continue
            hit = pointToCurve(A[o], A[o + 1], A[o + 2], B, 0.85)
            sumR = A[o + 3] + hit.r
            ratio = div(hit.d, sumR)
            if ratio < minShinRatio:
                minShinRatio = ratio
            if ratio < reqShinRatio:
                pay("shinShin", (reqShinRatio - ratio) * sumR, 14)

    for i in range(2):
        sh = shoes[i]
        leg = legs[i]
        ank = leg.ankle
        dst = _shoeWorld[i]
        src = sh.pts
        tb = leg.toeBend or 0
        cTb = cos(-tb) if tb > 1e-5 else 1
        sTb = sin(-tb) if tb > 1e-5 else 0
        for k in irange(sh.count):
            o = k * 3
            sx = src[o]
            sy = src[o + 1]
            sz = src[o + 2]
            if tb > 1e-5 and sz > RIG.ball:
                dy = sy + RIG.ankleY
                dz = sz - RIG.ball
                sy = dy * cTb - dz * sTb - RIG.ankleY
                sz = dy * sTb + dz * cTb + RIG.ball
            _v.set(sx, sy, sz).applyQuaternion(leg.quat)
            dst[o] = ank[0] + _v.x
            dst[o + 1] = ank[1] + _v.y
            dst[o + 2] = ank[2] + _v.z

    solids = seat.solids
    tableUnderRig = seat.tableUnderY * invS
    tableNearRig = seat.tableNearZ * invS
    hipQInv = _q2.setFromEuler(_e.set(hips.pitch or 0, hips.yaw or 0, hips.roll or 0, "YXZ")).invert()

    for i in range(2):
        leg = legs[i]
        otherBuf = js_at(_legBuf, 1 - i)
        sh = shoes[i]
        oSh = js_at(shoes, 1 - i)
        oLeg = js_at(legs, 1 - i)
        sw = _shoeWorld[i]
        if leg.miss > 0:
            pay("reach", leg.miss, 6)
        _qInv.copy(oLeg.quat).invert()
        for k in irange(sh.count):
            o = k * 3
            px = sw[o]
            py = js_at(sw, o + 1)
            pz = js_at(sw, o + 2)
            hitL = pointToCurve(px, py, pz, otherBuf, 0.05)
            pay("shoeLeg", hitL.r + shoePad - hitL.d, 10)
            _v.set(px - oLeg.ankle[0], py - oLeg.ankle[1], pz - oLeg.ankle[2]).applyQuaternion(_qInv)
            for bi in irange(length(oSh.boxes)):
                b = oSh.boxes[bi]
                sd = pointToBoxSigned(_v.x, _v.y, _v.z, b[0], b[1], b[2], b[3], b[4], b[5])
                if sd < 0.008:
                    pay("shoes", 0.008 - sd, 8)
            if not leg.planted:
                pay("shoeFloor", 0.004 - py, 4)
            for si in range(len(solids)):
                sol = solids[si]
                if leg.onRail and Regex("footBar|rail",
                        "i").test(sol.name) and py >= sol.maxY * invS - 0.012 or leg.planted and sol.maxY * invS < 0.015:
                    continue
                sd = pointToBoxSigned(px, py, pz, sol.minX * invS, sol.minY * invS, sol.minZ * invS, sol.maxX * invS,
                    sol.maxY * invS, sol.maxZ * invS)
                if sd < 0.008:
                    pay("shoeSeat", 0.008 - sd, 5)
        buf = _legBuf[i]
        for n in range(LEG_SAMPLES):
            o = n * 5
            px = buf[o]
            py = js_at(buf, o + 1)
            pz = js_at(buf, o + 2)
            r = js_at(buf, o + 3)
            q = js_at(buf, o + 4)
            pay("floor", r - 0.003 - py, 4)
            if tableUnderRig < 1e6 and pz > tableNearRig - 0.06:
                pay("table", py + r + 0.006 - tableUnderRig, 6)
            if q < 0.16:
                continue
            for si in range(len(solids)):
                sol = solids[si]
                if q <= 1.02 and sol.maxY <= seat.top + 0.05 and (seat.drawn
                        or not Regex("arm|wrap|roll|back|post|spindle|rail|footBar|crest", "i").test(sol.name)):
                    continue
                sd = pointToBoxSigned(px, py, pz, sol.minX * invS, sol.minY * invS, sol.minZ * invS, sol.maxX * invS,
                    sol.maxY * invS, sol.maxZ * invS)
                need = r + 0.003 if q <= 1.02 else r + 0.005
                if sd < need:
                    pay("armrest" if sol.maxY > seat.top + 0.05 and (sol.maxX < -0.05 or sol.minX > 0.05)
                        else "shinSeat", need - sd, 5)
        ang = legAnglesOf(leg, hipQInv, 1 if i else -1)
        if ang.out > 56:
            pay("angle", (ang.out - 56) * 0.01, 5)
        if ang.out < -26:
            pay("angle", (-26 - ang.out) * 0.01, 5)
        if abs_(ang.turn) > 86:
            pay("angle", (abs_(ang.turn) - 86) * 0.01, 5)
    return Obj(cost=cost, why=why, minGap=minGap, minShinRatio=minShinRatio)

def solveSittingLegs(figure, wayName, side, seat, opts=undefined):
    if opts is undefined:
        opts = Obj()
    way = js_at(LEG_WAYS, wayName)
    if not way:
        raise RangeError(f"solveSittingLegs: unknown way \"{text(wayName)}\"")
    s = 1 if side == "left" else -1
    scale = figure.dims.scale
    invS = div(1, scale)
    hem = effectiveHemOf(figure)
    cacheKey = f"{text(wayName)}|{s}|{text(opts.form or "")}|{1 if opts.bothOnRail else 0}|{text(default(opts.baseDzRig, ""))}|{fixed(figure.dims.height, 4)}|{fixed(figure.build, 3)}|{fixed(hem, 2)}|{text(get(figure.footwear, "kind") or "def")}|{fixed(seat.top, 4)}|{fixed(seat.front, 4)}|{fixed(seat.width, 3)}|{1 if seat.open else 0}|{1 if seat.hasBack else 0}|{fixed(seat.rail.y, 3) + "," + fixed(seat.rail.z, 3) if seat.rail else ""}|{fixed(seat.tableUnderY, 3) if seat.tableUnderY < 1e6 else ""}|{text(seat.cacheKey)}"
    cached = _solveCache.get(cacheKey)
    if cached:
        return cached

    baseDzRig = default(opts.baseDzRig, 0)
    minDzRig = seat.backZ * invS + (0.08 if seat.hasBack else 0.11)
    if not seat.floorOnly and not way.floor:
        maxSafeDz = (seat.front - MIN_PELVIS_MARGIN - 0.008) * invS
        estHipY = seatHipYRig(figure, seat) * scale
        clothB = (0.015 if hem < -0.30 else 0.009 if hem < -0.15 else 0.004) + (0.008 if hasApronOf(figure) else 0)
        rearClearZ = -math.inf
        for hF in [-0.04, 0.02, 0.08]:
            for xF in [-0.09, 0, 0.09]:
                bz = seatBackZAt(seat, xF * scale, estHipY + hF * scale)
                if bz > rearClearZ:
                    rearClearZ = bz
        if is_finite(rearClearZ):
            minDzRig = min_(maxSafeDz, max_(minDzRig, (rearClearZ + (0.130 * figure.build + clothB + 0.004) * scale)
                * invS))
        if nil(opts.baseDzRig):
            # Pelvis goes back as far as the knee pit allows (3–5 cm before front edge), or against backrest.
            if seat.drawn:
                baseDzRig = clamp(seat.drawn.fit.z * invS, minDzRig, maxSafeDz)
            else:
                kneePitDz = (seat.front - (RIG.thigh - 0.095) * scale) * invS
                baseDzRig = (minDzRig if wayName == "slouched" else clamp(max_(minDzRig, kneePitDz), minDzRig,
                    maxSafeDz)) if seat.hasBack else clamp(0, minDzRig, maxSafeDz)
    def keep(built, rated, x=undefined, *_):
        res = Obj(ok=isSolutionClean(rated, scale, way, seat.drawn), wayName=wayName, sideSign=s, hips=built.hips,
            legs=built.legs, v=x, cost=rated.cost, why=rated.why, least=rated.least, minGap=rated.minGap,
            maxCrush=rated.maxCrush, touchAt=rated.touchAt)
        if _solveCache.size >= 256:
            _solveCache.delete(next(iter(_solveCache.keys()), undefined))
        _solveCache.set(cacheKey, res)
        return res
    runOpts = merge(opts, baseDzRig=baseDzRig, minDzRig=minDzRig)
    maxFwdRig = default(way.fwd, 0) + 0.06 if seat.drawn else max_(0.16 * invS, (seat.front - MIN_PELVIS_MARGIN - 0.008)
        * invS - baseDzRig) if not seat.floorOnly and not way.floor else 0.16 * invS
    longCoat = hem < -0.30 and not hasApronOf(figure)
    overBoot = bool(get(figure.footwear, "over"))
    start = merge(way.start, Obj(fwd=[0.05, 0.05]) if way.floor and length(seat.solids) > 0 and not way.start.fwd
        else Obj()) if way.floor or wayName == "feet_hang" else merge(way.start, heel=[0, 14 if seat.drawn else 9],
        fwd=[min_(default(way.fwd, 0), 0.085), 0.025] if get(seat.drawn, "fit", "back") and way.leanBack
        else [default(way.fwd, 0), 0.06], liftY=[0, 0.002])
    if wayName == "ankle_on_knee" and longCoat and not opts.startOverride:
        deepLounge = seat.hasBack and not seat.open and default(get(seat.drawn, "fit", "lean"), 0) > 28 * RAD
        if deepLounge:
            assign(start, Obj(x=[-0.07, 0.04], z=[0.46, 0.06], out=[28, 8], up=[14, 7], bend=[82, 9], turn=[74, 7],
                pt=[24, 4]))
        else:
            assign(start, Obj(x=[-0.06, 0.04], z=[0.50, 0.06], out=[30, 8], up=[8, 7], bend=[84, 9], turn=[72, 7],
                pt=[24, 4], fwd=[0.05, 0.04]))
    if wayName == "ankle_on_knee" and overBoot and not opts.startOverride:
        start.up = [start.up[0] + 3, start.up[1]]
        start.out = [start.out[0] + 2, start.out[1]]
    if wayName == "ankles_under" and overBoot and not opts.startOverride:
        assign(start, Obj(x=[0.088, 0.035], z=[0.24, 0.05], z2=[0.07, 0.05]))
    if opts.startOverride:
        assign(start, opts.startOverride)

    keys = js_keys(start)
    v = Obj()
    for i in range(len(keys)):
        v[keys[i]] = js_at(start, keys[i])[0]

    if wayName == "feet_down" and seat.drawn and not longCoat and Regex("^(flat|heels)$").test(seat.drawn.fit.feet) and seat.drawn.fit.z * invS >= minDzRig - 1e-3:
        # Nothing to search: this is how the person settles.
        pose = seat.drawn.fit.pose
        h = pose.hips
        r = pose.root
        hips = Obj(dx=h.dx * invS, dy=h.dy * invS, dz=h.dz * invS, pitch=0, yaw=0, roll=0)
        def fn(f, i):
            dx = (f.pos[0] - r.x) * invS
            dz = (f.pos[2] - r.z) * invS
            c = cos(r.yaw)
            n = sin(r.yaw)
            k = 1 if i else -1
            return buildFootLeg(hipOf(hips, k), k, Obj(x=dx * c - dz * n, z=dx * n + dz * c, lift=f.pitch / RAD,
                yaw=(f.yaw - r.yaw) / RAD, knee=4))
        legs = map_with(pose.feet, fn)
        rated = rateCandidate(figure, legs, hips, seat, way, s, wayName)
        if isSolutionClean(rated, scale, way, seat.drawn):
            return keep(Obj(hips=hips, legs=legs), rated, v)

    def evalX(x):
        built = buildCandidate(figure, way, s, seat, x, runOpts)
        c = rateCandidate(figure, built.legs, built.hips, seat, way, s, wayName).cost
        for i in range(len(keys)):
            k = keys[i]
            c += 0.35 * div(x[k] - start[k][0], start[k][1]) ** 2
        if x.heel is not undefined:
            c += (60 * (x.heel / 9) ** 2 if x.heel < 0 else 0) + (80 * ((x.heel - 35) / 5) ** 2 if x.heel > 35 else 0)
        if x.fwd is not undefined:
            c += (40 * ((x.fwd + 0.04) / 0.03) ** 2 if x.fwd < -0.04 else 0) + (60 * ((x.fwd - maxFwdRig) / 0.03) ** 2
                if x.fwd > maxFwdRig else 0)
        if x.liftY is not undefined:
            c += (80 * (x.liftY / 0.002) ** 2 if x.liftY < 0 else 0) + (80 * ((x.liftY - 0.0045) / 0.002) ** 2
                if x.liftY > 0.0045 else 0)
        return c

    def descend(v0):
        best = evalX(v0)
        step = 1.0
        while step > 0.025:
            for round in range(10):
                moved = False
                for ki in range(len(keys)):
                    k = keys[ki]
                    delta = step * start[k][1]
                    old = v0[k]
                    v0[k] = old + delta
                    c = evalX(v0)
                    if c < best - 1e-9:
                        best = c
                        moved = True
                        continue
                    v0[k] = old - delta
                    c = evalX(v0)
                    if c < best - 1e-9:
                        best = c
                        moved = True
                        continue
                    v0[k] = old
                if not moved:
                    break
            step *= 0.58
        b = buildCandidate(figure, way, s, seat, v0, runOpts)
        return Obj(b=b, r=rateCandidate(figure, b.legs, b.hips, seat, way, s, wayName), v=v0)
    bestRun = descend(v)
    if not isSolutionClean(bestRun.r, scale, way, seat.drawn) and way.crossed and not opts.makeOverride:
        vAlt = merge(start)
        for i in range(len(keys)):
            vAlt[keys[i]] = js_at(start, keys[i])[0]
        if not nil(vAlt.up):
            vAlt.up += 5
        if not nil(vAlt.out):
            vAlt.out -= 3
        if not nil(vAlt.fwd):
            vAlt.fwd += 0.04
        alt = descend(vAlt)
        if isSolutionClean(alt.r, scale, way, seat.drawn) or alt.r.cost < bestRun.r.cost:
            bestRun = alt
    if seat.drawn and not way.floor and not isSolutionClean(bestRun.r, scale, way, seat.drawn):
        # Short legs: heels up and the feet nearer lift the knees off the front edge.
        vHeel = from_entries([[k, start[k][0] - (0.07 if Regex("^z\\d?$").test(k) else 0)] for k in keys])
        if not nil(vHeel.heel):
            vHeel.heel = 24
        alt = descend(vHeel)
        if isSolutionClean(alt.r, scale, way, seat.drawn) or alt.r.cost < bestRun.r.cost:
            bestRun = alt
    return keep(bestRun.b, bestRun.r, bestRun.v)

