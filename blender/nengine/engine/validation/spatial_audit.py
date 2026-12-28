# SPDX-License-Identifier: MIT
# Translated from src/validation/spatial_audit.js. Do not edit.
"""NEngine 22-Gate Spatial Placement & Anti-Overlap Auditor (Pure CPU)

Enforces all 27 deterministic spatial violation codes with actionable
`suggestedFix` records. Accelerated via flat Int32Array `SpatialHash2D`
broadphase, zero-allocation scalar Ericson 15-axis `satOBBScalar` narrowphase,
and local-space Float32Array AABB BVH ray-triangle occlusion.

Horizontal clearances scale with diorama scale `s = H_fig / 1.72`; vertical
grounding, coplanar steps, and pixel-scaled silhouette margins remain unscaled
physical/optical invariants.
"""
import math
from ..js import (Error, Float32Array, Float64Array, Int32Array, Map, Obj, Set, at as js_at, default, div,
    flat as js_flat, fold, freeze_data, get, i32, includes, irange, iround, is_integer, is_object, length, map_with,
    max_, max_pair, merge, min_pair, nil, now as js_now, planar_length, power, rem, reverse, same, slice_of, take, text,
    truthy, u32, undefined, whole)
from .sight import materialCovers, meshCovers, syncGeometryBounds
from ..characters.clothing import assertClothesDraped
from .edge_limits import (EDGE_LIMIT_DEFAULTS, EDGE_TARGETS, EDGE_PRESETS, EDGE_SUBCODES, resolveEdgeLimits,
    prepareSurfaceEdges, isMatrixUpright, auditPropEdges, auditStackAncestorEdges, auditFurnitureFloorEdges)
from ..core.three import THREE
from .geometry import (convexHull2D, polygonArea, polygonCentroid, pointInConvex, distPointPolygon, distPointSegment,
    convexGap, inwardDistance, OBB_STRIDE, packOBB, obbWorldAABB, obbFromBox, obbCorners, satOBBScalar, SpatialHash2D,
    triBoxOverlap, countTriangleIntersections, rayTriangle, buildTriBVH, raycastTriBVHAnyHit, rasterTriangles,
    maskCount, maskOverlap, dilateMask, trisInsideBoxThinSafe)
from .spatial_tags import collectTags, localComOf
from .physical_borders import BORDER_VIOLATION_CODES, BORDER_LIMITS, auditPhysicalBorders

from .spatial_tags import (tagSurface, tagProp, tagFurniture, tagWall, tagBorder, tagEnclosure, tagExclusionZone,
    tagWalkCorridor, tagDoorSwing, tagFocalTarget, tagHead, refreshPropGeometry, collectTags, localTriangles,
    EDGE_CLASSES, BORDER_EDGE_CLASSES, SURFACE_TYPES)
from .collision_gates import resolveCollisionLimits, auditCollisions

VIOLATION_CODES = freeze_data(["EDGE_PERCHED", "OVERHANG_BREACH", "CORNER_EXCLUDED", "CORNER_CHAMFER_BREACH",
    "COM_UNSTABLE", "TABLETOP_OVERFILL", "PROP_INTERSECTION", "PROP_CROWDING_3D", "UNDECLARED_PROP_OVERLAP",
    "STACK_CONTACT_GAP", "STACK_CANTILEVER", "COPLANAR_ZFIGHT", "FLOATING_PROP", "SINKING_PROP",
    "UNSUPPORTED_LEVITATION", "RESTING_SKATE", "FURNITURE_OVERLAP", "WALL_CLIP_OR_GAP", "CHAIR_KNEE_CRUSH",
    "CHAIR_LEG_CLIP", "CORRIDOR_PINCH", "DOOR_SWING_BLOCKED", "SILHOUETTE_CLUTTER_2D", "SILHOUETTE_TANGENCY_2D",
    "FOCAL_OCCLUDED", "CC_SAFE_ZONE_BREACH", "FRAME_MARGIN_BREACH"])

# Hard limits in metres at s = 1 unless noted. TARGETS are recommended placement margins.
LIMITS = freeze_data(merge(EDGE_LIMIT_DEFAULTS, wallFurnitureMin=0.003, wallFurnitureMax=0.040, fillMax=0.48,
    zfightYawDeg=4, kneeClearance=0.180, corridorCentre=0.390, corridorStep=0.005, corridorBodyHeight=1.80,
    levitationReach=0.25, 
# Unscaled invariants
zfightStep=0.004, coplanarMin=0.003, restingSkate=0.0005, furnitureOverlap=0.005, cabinetryOverlap=0.002, intersectionSlack=0.002, 
# Camera space (pixels at 1080p, scaled by height / 1080)
silhouetteOverlap=0.05, silhouetteGapPx=6, headGapPx=50, ccSafeY4k=1814, frameMargin=0.04))

TARGETS = freeze_data(Obj(edgeFreeBase=0.11, edgeUserBase=0.07, cornerL2=0.16, cornerL1=0.22, gapIndependent=0.07,
    kneeClearance=0.22, fillMax=0.35))

from .physical_borders import (BORDER_VIOLATION_CODES, BORDER_LIMITS, auditPhysicalBorders)

def now():
    return js_now() if not False else js_now()

# Module-scoped reusable broadphase grids and scratch buffers (zero steady-state GC)
_surfGrid = SpatialHash2D(Obj(cellSize=1.0, buckets=2048))
_propGrid = SpatialHash2D(Obj(cellSize=0.5, buckets=4096))
_furnGrid = SpatialHash2D(Obj(cellSize=0.6, buckets=2048))
_floorPropGrid = SpatialHash2D(Obj(cellSize=0.6, buckets=2048))
_candBuf = Int32Array(256)
_propObbBuf = Float64Array(256 * OBB_STRIDE)
_propAabbBuf = Float64Array(256 * 6)
_furnObbBuf = Float64Array(256 * OBB_STRIDE)
_furnAabbBuf = Float64Array(256 * 6)

_projMat = THREE.Matrix4()
_invWorldMat = THREE.Matrix4()
_instMat = THREE.Matrix4()
_instWorldMat = THREE.Matrix4()
_tmpSphere = THREE.Sphere()
_instSphere = THREE.Sphere()
_tmpBox = THREE.Box3()
_tmpV = THREE.Vector3()
_tmpRayOrigin = THREE.Vector3()
_tmpRayEnd = THREE.Vector3()
_tmpTri = Float32Array(9)

def ensureFloat64(buf, minLen):
    if length(buf) >= minLen:
        return buf
    cap = length(buf)
    while cap < minLen:
        cap = i32(u32(cap) << 1 & 0xFFFFFFFF)
    return Float64Array(cap)

def ensureInt32(buf, minLen):
    if length(buf) >= minLen:
        return buf
    cap = length(buf)
    while cap < minLen:
        cap = i32(u32(cap) << 1 & 0xFFFFFFFF)
    return Int32Array(cap)

def insertionSortSlice(arr, n):
    for i in irange(1, n):
        key = arr[i]
        j = i - 1
        while j >= 0 and arr[j] > key:
            arr[j + 1] = arr[j]
            j -= 1
        arr[j + 1] = key

def uniformScale(e):
    det = e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2] * e[5])
    return got if truthy(got := math.cbrt(abs(det))) else 1

def applyXYZ(e, x, y, z):
    return [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13],
        e[2] * x + e[6] * y + e[10] * z + e[14]]

def applyXZ(e, x, y, z):
    return [e[0] * x + e[4] * y + e[8] * z + e[12], e[2] * x + e[6] * y + e[10] * z + e[14]]

def round(x=undefined, d=4):
    f = power(10, d)
    return div(iround(x * f), f)

def isAncestor(a, o):
    p = o
    while p:
        if p == a:
            return True
        p = p.parent
    return False

def hullInset(hull, a, b):
    best = math.inf
    for i in range(len(hull)):
        d = inwardDistance(hull[i], a, b)
        if d < best:
            best = d
    return best

def inwardNormal(a, b):
    dx = b[0] - a[0]
    dz = b[1] - a[1]
    len_ = got if truthy(got := planar_length(dx, dz)) else 1
    return [-dz / len_, dx / len_]

def resolveSurfaces(tags):
    list_ = tags.surfaces
    out = [undefined] * len(list_)
    for idx in range(len(list_)):
        src = list_[idx]
        obj, tag = src.obj, src.tag
        e = obj.matrixWorld.elements
        poly = [applyXZ(e, x, tag.topY, z) for x, z, *_ in tag.polygon]
        classes = slice_of(tag.classes)
        if polygonArea(poly) < 0:
            n = len(poly)
            poly = reverse(slice_of(poly))
            classes = [js_at(tag.classes, rem(2 * n - 2 - j, n)) for j, _ in enumerate(classes)]
        s = uniformScale(e)
        cx = 0
        cz = 0
        for i in range(length(tag.polygon)):
            cx += tag.polygon[i][0]
            cz += tag.polygon[i][1]
        cx = div(cx, length(tag.polygon))
        cz = div(cz, length(tag.polygon))

        minX = math.inf
        maxX = -math.inf
        minZ = math.inf
        maxZ = -math.inf
        for i in range(len(poly)):
            x = poly[i][0]
            z = poly[i][1]
            if x < minX:
                minX = x
            if x > maxX:
                maxX = x
            if z < minZ:
                minZ = z
            if z > maxZ:
                maxZ = z

        out[idx] = Obj(idx=idx, id=tag.id, type=tag.type, obj=obj, tag=tag, poly=poly, classes=classes, s=s, minX=minX,
            maxX=maxX, minZ=minZ, maxZ=maxZ, topY=applyXYZ(e, cx, tag.topY, cz)[1], underApronY=None
            if nil(tag.underApronY) else applyXYZ(e, cx, tag.underApronY, cz)[1], area=abs(polygonArea(poly)), props=[])
    return out

def resolveProps(tags, *_):
    global _propObbBuf, _propAabbBuf
    list_ = tags.props
    n = len(list_)
    _propObbBuf = ensureFloat64(_propObbBuf, n * OBB_STRIDE)
    _propAabbBuf = ensureFloat64(_propAabbBuf, n * 6)
    out = [undefined] * n

    for idx in range(n):
        src = list_[idx]
        obj, tag = src.obj, src.tag
        e = obj.matrixWorld.elements
        s = uniformScale(e)
        baseHull = convexHull2D([applyXZ(e, x, tag.localMinY, z) for x, z, *_ in tag.localBaseHull])
        fullHull = convexHull2D([applyXZ(e, x, tag.localMinY, z) for x, z, *_ in tag.localFullHull])
        lx, ly, lz = take(localComOf(tag), 3)
        com3 = applyXYZ(e, lx, ly, lz)
        upright = isMatrixUpright(e)

        minX = tag.localMinX
        maxX = tag.localMaxX
        minZ = tag.localMinZ
        maxZ = tag.localMaxZ
        if minX is undefined:
            minX = math.inf
            maxX = -math.inf
            minZ = math.inf
            maxZ = -math.inf
            for x, z, *_ in tag.localFullHull:
                if x < minX:
                    minX = x
                if x > maxX:
                    maxX = x
                if z < minZ:
                    minZ = z
                if z > maxZ:
                    maxZ = z

        obbOffset = idx * OBB_STRIDE
        aabbOffset = idx * 6
        packOBB(minX, tag.localMinY, minZ, maxX, tag.localMaxY, maxZ, e, _propObbBuf, obbOffset)
        obbWorldAABB(_propObbBuf, obbOffset, _propAabbBuf, aabbOffset)

        rec = Obj(idx=idx, id=tag.id, obj=obj, tag=tag, e=e, s=s, baseHull=baseHull, fullHull=fullHull, upright=upright,
            com=[com3[0], com3[2]], comY=com3[1], bottomY=applyXYZ(e, lx, tag.localMinY, lz)[1], topY=applyXYZ(e, lx,
            tag.localMaxY, lz)[1], obbOffset=obbOffset, aabbOffset=aabbOffset, minX=_propAabbBuf[aabbOffset],
            minY=_propAabbBuf[aabbOffset + 1], minZ=_propAabbBuf[aabbOffset + 2], maxX=_propAabbBuf[aabbOffset + 3],
            maxY=_propAabbBuf[aabbOffset + 4], maxZ=_propAabbBuf[aabbOffset + 5], support=None, stackParent=None,
            _tris=None)
        if not upright:
            tris = worldTris(rec)
            lo = math.inf
            hi = -math.inf
            for i in range(1, len(tris), 3):
                if tris[i] < lo:
                    lo = tris[i]
                if tris[i] > hi:
                    hi = tris[i]
            band = 0.006 * s
            fullPts = []
            basePts = []
            for i in range(0, len(tris), 3):
                pt = [tris[i], tris[i + 2]]
                fullPts.append(pt)
                if tris[i + 1] <= lo + band:
                    basePts.append(pt)
            rec.bottomY = lo
            rec.topY = hi
            rec.fullHull = convexHull2D(fullPts)
            rec.baseHull = convexHull2D(basePts) if len(basePts) > 0 else rec.fullHull
        out[idx] = rec
    return out

def worldTris(rec):
    if rec._tris:
        return rec._tris
    src = rec.tag.tris
    e = rec.e
    out = Float32Array(len(src))
    for i in range(0, len(src), 3):
        x = src[i]
        y = src[i + 1]
        z = src[i + 2]
        out[i] = e[0] * x + e[4] * y + e[8] * z + e[12]
        out[i + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]
        out[i + 2] = e[2] * x + e[6] * y + e[10] * z + e[14]
    rec._tris = out
    return out

def stackTopOf(rec):
    top = rec.tag.stackTop
    if not top:
        return Obj(y=rec.topY, hull=rec.fullHull, kind="flush")
    return Obj(y=applyXYZ(rec.e, 0, top.y, 0)[1], hull=convexHull2D([applyXZ(rec.e, x, top.y, z) for x, z,
        *_ in top.hull]), kind=top.kind)

def resolveFurniture(tags, *_):
    global _furnObbBuf, _furnAabbBuf
    list_ = tags.furniture
    totalSolids = 0
    for i in range(len(list_)):
        totalSolids += length(list_[i].tag.solids)
    _furnObbBuf = ensureFloat64(_furnObbBuf, totalSolids * OBB_STRIDE)
    _furnAabbBuf = ensureFloat64(_furnAabbBuf, totalSolids * 6)

    solidEntries = [undefined] * totalSolids
    sCursor = 0

    def fn(opts, furnIdx):
        obj, tag = opts.obj, opts.tag
        e = obj.matrixWorld.elements
        fy0 = math.inf
        fy1 = -math.inf
        allHullPts = []
        def fn(sol):
            nonlocal sCursor, fy0, fy1
            solidIdx = (sCursor := sCursor + 1) - 1
            obbOffset = solidIdx * OBB_STRIDE
            aabbOffset = solidIdx * 6
            packOBB(sol.min[0], sol.min[1], sol.min[2], sol.max[0], sol.max[1], sol.max[2], e, _furnObbBuf, obbOffset)
            obbWorldAABB(_furnObbBuf, obbOffset, _furnAabbBuf, aabbOffset)

            obb = obbFromBox(sol.min, sol.max, e)
            corners = obbCorners(obb)
            y0 = js_at(_furnAabbBuf, aabbOffset + 1)
            y1 = js_at(_furnAabbBuf, aabbOffset + 4)
            if y0 < fy0:
                fy0 = y0
            if y1 > fy1:
                fy1 = y1
            hull = convexHull2D([[c[0], c[2]] for c in corners])
            for k in range(len(hull)):
                allHullPts.append(hull[k])
            sRec = Obj(solidIdx=solidIdx, furnIdx=furnIdx, name=sol.name, obb=obb, obbOffset=obbOffset,
                aabbOffset=aabbOffset, minX=_furnAabbBuf[aabbOffset], minY=y0, minZ=_furnAabbBuf[aabbOffset + 2],
                maxX=_furnAabbBuf[aabbOffset + 3], maxY=y1, maxZ=_furnAabbBuf[aabbOffset + 5], corners=corners,
                hull=hull, y0=y0, y1=y1)
            solidEntries[solidIdx] = sRec
            return sRec
        solids = [fn(v) for v in tag.solids]
        hull = convexHull2D(allHullPts)
        return Obj(idx=furnIdx, id=tag.id, obj=obj, tag=tag, e=e, s=uniformScale(e), solids=solids, hull=hull, y0=fy0,
            y1=fy1, seatY=None if nil(tag.seatY) else applyXYZ(e, 0, tag.seatY, 0)[1])
    furniture = map_with(list_, fn)
    return Obj(furniture=furniture, solidEntries=solidEntries)

def makeReport(started=undefined):
    violations = []
    def add(code=undefined, data=undefined, *_):
        violations.append(merge(Obj(code=code, severity="hard"), data))
        return own
    def finish(stats=undefined, *_):
        if stats is undefined:
            stats = Obj()
        counts = Obj()
        for i in range(len(violations)):
            c = violations[i].code
            counts[c] = (js_at(counts, c) or 0) + 1
        return Obj(ok=len(violations) == 0, violations=violations, counts=counts, stats=merge(stats,
            ms=round(now() - started, 2)))
    return (own := Obj(violations=violations, add=add, finish=finish))

# Rule 7: declared stack child against its parent's resting plane.
def auditStack(report, child, parent, L):
    s = child.s
    top = stackTopOf(parent)
    ctx = Obj(ids=[child.id, parent.id])
    gap = child.bottomY - top.y
    if abs(gap) > L.stackContact:
        report.add("STACK_CONTACT_GAP", merge(ctx, measured=round(gap, 5), required=L.stackContact,
            message=f"{text(child.id)} rests {text(round(gap * 1000, 2))} mm off {text(parent.id)}",
            suggestedFix=Obj(action="translate", id=child.id, world=[0, round(-gap, 5), 0])))
    kind = child.tag.stackKind or top.kind or "flush"
    n = length(top.hull)
    inset = math.inf
    comInset = math.inf
    for i in range(n):
        a = top.hull[i]
        b = top.hull[rem(i + 1, n)]
        hi = hullInset(child.baseHull, a, b)
        if hi < inset:
            inset = hi
        ci = inwardDistance(child.com, a, b)
        if ci < comInset:
            comInset = ci
    def fix(deficit, *_):
        c = polygonCentroid(top.hull)
        dx = c[0] - child.com[0]
        dz = c[1] - child.com[1]
        len_ = got if truthy(got := planar_length(dx, dz)) else 1
        return Obj(action="translate", id=child.id, world=[round(dx / len_ * deficit), 0, round(dz / len_ * deficit)])
    if kind == "nested":
        if inset < L.stackInsetNested * s - 1e-6:
            report.add("STACK_CANTILEVER", merge(ctx, stackKind=kind, measured=round(inset),
                required=round(L.stackInsetNested * s),
                message=f"{text(child.id)} sits {text(round(inset * 1000, 1))} mm inside {text(parent.id)}; nested stacks need {text(round(L.stackInsetNested * s * 1000, 1))} mm",
                suggestedFix=fix(L.stackInsetNested * s - inset)))
    else:
        needCom = L.stackInsetBook * s if kind == "book" else 0
        if -inset > L.stackCantilever * s + 1e-6:
            report.add("STACK_CANTILEVER", merge(ctx, stackKind=kind, measured=round(-inset),
                required=round(L.stackCantilever * s),
                message=f"{text(child.id)} cantilevers {text(round(-inset * 1000, 1))} mm past {text(parent.id)}",
                suggestedFix=fix(-inset - L.stackCantilever * s)))
        elif comInset < needCom - 1e-6:
            report.add("STACK_CANTILEVER", merge(ctx, stackKind=kind, measured=round(comInset), required=round(needCom),
                message=f"{text(child.id)} centre of mass is only {text(round(comInset * 1000, 1))} mm inside {text(parent.id)}",
                suggestedFix=fix(needCom - comInset)))
        # Coplanar side walls flicker under contour passes unless yawed or stepped.
        m = length(child.baseHull)
        if m <= 8 and n <= 8:
            cosLimit = math.cos(L.zfightYawDeg * math.pi / 180)
            for i in irange(m):
                a = child.baseHull[i]
                b = child.baseHull[rem(i + 1, m)]
                la = planar_length(b[0] - a[0], b[1] - a[1])
                if la < 0.02 * s:
                    continue
                for j in range(n):
                    c = top.hull[j]
                    d = top.hull[rem(j + 1, n)]
                    lb = planar_length(d[0] - c[0], d[1] - c[1])
                    if lb < 0.02 * s:
                        continue
                    cosang = div((b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1]), la * lb)
                    if cosang < cosLimit:
                        continue
                    step = max_pair(abs(inwardDistance(a, c, d)), abs(inwardDistance(b, c, d)))
                    if step < L.zfightStep:
                        report.add("COPLANAR_ZFIGHT", merge(ctx, measured=round(step, 5), required=L.zfightStep,
                            message=f"{text(child.id)} and {text(parent.id)} share a coplanar side wall ({text(round(step * 1000, 2))} mm step, under {text(L.zfightYawDeg)} deg yaw)",
                            suggestedFix=Obj(action="rotateY", id=child.id, degrees=L.zfightYawDeg + 2)))
                        return

def auditSceneSpatial(root=undefined, opts=undefined):
    """Audits every tagged object under `root` in its current pose.
    Returns { ok, violations, counts, stats }.
    opts: { limits, previous (Map from snapshotResting), requireFloor }
    """
    global _candBuf
    if opts is undefined:
        opts = Obj()
    started = now()
    edgeL = resolveEdgeLimits(opts)
    L = LIMITS if edgeL is EDGE_LIMIT_DEFAULTS and not opts.limits else merge(LIMITS, edgeL, opts.limits or Obj())
    if opts.profile:
        colL = resolveCollisionLimits(opts)
        L = merge(L, Obj(furnitureOverlap=colL.furnitureOverlap, cabinetryOverlap=colL.cabinetryOverlap,
            intersectionSlack=colL.intersectionSlack), opts.limits or Obj())
    root.updateMatrixWorld(True)
    tags = collectTags(root)
    surfaces = resolveSurfaces(tags)
    props = resolveProps(tags)
    src = resolveFurniture(tags)
    furniture, solidEntries = src.furniture, src.solidEntries
    report = makeReport(started)

    propById = Map()
    for i in range(len(props)):
        propById.set(props[i].id, props[i])
    surfById = Map()
    surfCacheById = Map()
    floorCacheById = Map()
    for i in range(len(surfaces)):
        surfById.set(surfaces[i].id, surfaces[i])
        sc = prepareSurfaceEdges(surfaces[i], L)
        surfCacheById.set(surfaces[i].id, sc)
        if surfaces[i].type == "floor":
            floorCacheById.set(surfaces[i].id, sc)

    # Broadphase grid over support surfaces (avoids O(P * S) scan)
    refScale = props[0].s if len(props) > 0 else surfaces[0].s if len(surfaces) > 0 else 1
    _surfGrid.clear(max_pair(0.5, 1.0 * refScale))
    for i in range(len(surfaces)):
        s = surfaces[i]
        _surfGrid.insert(i, s.minX, s.minZ, s.maxX, s.maxZ)
    _candBuf = ensureInt32(_candBuf, max_(len(surfaces), len(props), len(solidEntries), 64))

    # Support resolution (rules 7 and 8).
    for pi in range(len(props)):
        p = props[pi]
        if p.tag.held or p.tag.mounted:
            continue
        if p.tag.stackParentId:
            parent = propById.get(p.tag.stackParentId)
            if not parent:
                report.add("UNSUPPORTED_LEVITATION", Obj(ids=[p.id],
                    message=f"{text(p.id)} declares missing stack parent {text(p.tag.stackParentId)}",
                    suggestedFix=Obj(action="declareStack", id=p.id)))
                continue
            p.stackParent = parent
            p.support = Obj(kind="stack", key="stack:" + text(parent.id))
            auditStack(report, p, parent, L)
            continue

        best = None
        if p.tag.restOn:
            s = surfById.get(p.tag.restOn)
            if s:
                inside = pointInConvex(p.com, s.poly, 1e-9)
                d = p.bottomY - s.topY
                best = Obj(surf=s, d=d, score=abs(d) + (0 if inside else 0.02), inside=inside)
        else:
            nCand = _surfGrid.queryInto(p.minX - 1e-3, p.minZ - 1e-3, p.maxX + 1e-3, p.maxZ + 1e-3, _candBuf)
            for ci in irange(nCand):
                s = js_at(surfaces, _candBuf[ci])
                inside = pointInConvex(p.com, s.poly, 1e-9)
                if not inside and not convexGap(p.baseHull, s.poly) < 0:
                    continue
                d = p.bottomY - s.topY
                if d < -0.05:
                    continue
                score = abs(d) + (0 if inside else 0.02)
                if not best or score < best.score:
                    best = Obj(surf=s, d=d, score=score, inside=inside)

        if not best or best.d > L.levitationReach * p.s:
            report.add("UNSUPPORTED_LEVITATION", Obj(ids=[p.id], measured=round(best.d) if best else None,
                required=round(L.levitationReach * p.s) if best else None,
                message=f"{text(p.id)} has no support plane under it", suggestedFix=Obj(action="placeOnSurface",
                id=p.id)))
            continue
        p.support = Obj(kind="surface", key="surface:" + text(best.surf.id), surf=best.surf)
        best.surf.props.append(p)
        if best.d > L.grounding:
            report.add("FLOATING_PROP", Obj(ids=[p.id], surfaceId=best.surf.id, measured=round(best.d, 5),
                required=L.grounding,
                message=f"{text(p.id)} floats {text(round(best.d * 1000, 2))} mm above {text(best.surf.id)}",
                suggestedFix=Obj(action="translate", id=p.id, world=[0, round(-best.d, 5), 0])))
        elif best.d < -L.grounding:
            report.add("SINKING_PROP", Obj(ids=[p.id], surfaceId=best.surf.id, measured=round(best.d, 5),
                required=L.grounding,
                message=f"{text(p.id)} sinks {text(round(-best.d * 1000, 2))} mm into {text(best.surf.id)}",
                suggestedFix=Obj(action="translate", id=p.id, world=[0, round(-best.d, 5), 0])))
        if p.topY - p.bottomY < L.coplanarMin:
            report.add("COPLANAR_ZFIGHT", Obj(ids=[p.id], surfaceId=best.surf.id, measured=round(p.topY - p.bottomY, 5),
                required=L.coplanarMin,
                message=f"{text(p.id)} is thinner than {text(L.coplanarMin * 1000)} mm and would be coplanar with {text(best.surf.id)}",
                suggestedFix=Obj(action="thicken", id=p.id, minHeight=L.coplanarMin)))
        auditPropEdges(report, p, surfCacheById.get(best.surf.id), L)

    auditStackAncestorEdges(report, props, surfCacheById, L)

    # Rule 5: tabletop fill ratio.
    for i in range(len(surfaces)):
        s = surfaces[i]
        if s.type == "floor" or not length(s.props):
            continue
        covered = 0
        for k in range(length(s.props)):
            covered += abs(polygonArea(s.props[k].baseHull))
        fill = covered / max_pair(1e-9, s.area)
        if fill > L.fillMax + 1e-9:
            report.add("TABLETOP_OVERFILL", Obj(ids=[p.id for p in s.props], surfaceId=s.id, measured=round(fill, 3),
                required=L.fillMax,
                message=f"{text(s.id)} is {text(round(fill * 100, 1))}% covered; the limit is {text(L.fillMax * 100)}%",
                suggestedFix=Obj(action="removeProps", surfaceId=s.id, targetFill=TARGETS.fillMax)))

    # Rule 6: neighbouring props via SpatialHash2D + zero-alloc satOBBScalar.
    def stackRelated(a, b):
        p = a
        while p:
            if p == b:
                return True
            p = p.stackParent
        p = b
        while p:
            if p == a:
                return True
            p = p.stackParent
        return False
    _propGrid.clear(max_pair(0.25, 0.5 * refScale))
    for i in range(len(props)):
        p = props[i]
        if p.tag.held:
            continue
        _propGrid.insert(i, p.minX, p.minZ, p.maxX, p.maxZ)

    maxPropGap = max_(L.gapIndependent, L.gapPaired, L.gapShelfRow)
    narrow = 0
    broadphasePairs = 0
    for i in range(len(props)):
        a = props[i]
        if a.tag.held:
            continue
        pad = maxPropGap * a.s + 0.005
        nCand = _propGrid.queryInto(a.minX - pad, a.minZ - pad, a.maxX + pad, a.maxZ + pad, _candBuf, i)
        if nCand > 1:
            insertionSortSlice(_candBuf, nCand)
        for ci in irange(nCand):
            j = _candBuf[ci]
            b = props[j]
            if b.tag.held or stackRelated(a, b):
                continue
            broadphasePairs += 1
            sameSupport = a.support and b.support and a.support.key == b.support.key
            s = min_pair(a.s, b.s)
            aabbOverlap3D = a.minX <= b.maxX and a.maxX >= b.minX and a.minY <= b.maxY and a.maxY >= b.minY and a.minZ <= b.maxZ and a.maxZ >= b.minZ

            ctx = Obj(ids=[a.id, b.id])
            if aabbOverlap3D:
                depth = satOBBScalar(_propObbBuf, a.obbOffset, _propObbBuf, b.obbOffset)
                if depth > 0.0002:
                    narrow += 1
                    if countTriangleIntersections(worldTris(a), worldTris(b), 1) > 0:
                        report.add("PROP_INTERSECTION", merge(ctx, measured=round(depth), required=0,
                            message=f"{text(a.id)} and {text(b.id)} intersect in 3D", suggestedFix=separation(a, b,
                            depth + L.gapIndependent * s)))
                        continue
            if not sameSupport:
                continue
            row = a.tag.shelfRow and a.tag.shelfRow == b.tag.shelfRow
            paired = a.tag.pairedGroup and a.tag.pairedGroup == b.tag.pairedGroup
            need = (L.gapShelfRow if row else L.gapPaired if paired else L.gapIndependent) * s
            # Quick XZ AABB gap lower bound before convex polygon SAT
            dxBox = max_(0, a.minX - b.maxX, b.minX - a.maxX)
            dzBox = max_(0, a.minZ - b.maxZ, b.minZ - a.maxZ)
            if dxBox * dxBox + dzBox * dzBox > (need + 1e-4) * (need + 1e-4):
                continue

            gap = convexGap(a.baseHull, b.baseHull)
            if gap < -0.001:
                report.add("UNDECLARED_PROP_OVERLAP", merge(ctx, measured=round(gap), required=0,
                    message=f"{text(a.id)} and {text(b.id)} overlap in plan without a declared stack",
                    suggestedFix=Obj(action="declareStack", childId=a.id if a.bottomY > b.bottomY else b.id,
                    parentId=b.id if a.bottomY > b.bottomY else a.id)))
                continue
            if gap < need - 1e-6:
                report.add("PROP_CROWDING_3D", merge(ctx, measured=round(gap), required=round(need),
                    message=f"{text(a.id)} and {text(b.id)} stand {text(round(gap * 1000, 1))} mm apart; {text(round(need * 1000, 1))} mm required",
                    suggestedFix=separation(a, b, need - gap + 0.01 * s)))

    # Broadphase grid over furniture solids (accelerates prop-vs-furniture, furniture-vs-furniture, corridors, doors)
    _furnGrid.clear(max_pair(0.4, 0.6 * refScale))
    for i in range(len(solidEntries)):
        sol = solidEntries[i]
        _furnGrid.insert(i, sol.minX, sol.minZ, sol.maxX, sol.maxZ)

    # Props against furniture they neither rest on nor belong to.
    reportedFurn = Set()
    for pi in range(len(props)):
        p = props[pi]
        if p.tag.held:
            continue
        nCand = _furnGrid.queryInto(p.minX, p.minZ, p.maxX, p.maxZ, _candBuf)
        if nCand == 0:
            continue
        if nCand > 1:
            insertionSortSlice(_candBuf, nCand)
        reportedFurn.clear()
        for ci in irange(nCand):
            sol = js_at(solidEntries, _candBuf[ci])
            if reportedFurn.has(sol.furnIdx):
                continue
            if p.minY > sol.maxY or p.maxY < sol.minY:
                continue
            f = furniture[sol.furnIdx]
            if isAncestor(f.obj, p.obj) or get(p.support, "surf") and isAncestor(f.obj, p.support.surf.obj):
                continue
            if satOBBScalar(_propObbBuf, p.obbOffset, _furnObbBuf, sol.obbOffset) <= L.intersectionSlack:
                continue
            if not trisInsideBoxThinSafe(worldTris(p), _furnObbBuf, sol.obbOffset, L.intersectionSlack):
                continue
            reportedFurn.add(sol.furnIdx)
            report.add("PROP_INTERSECTION", Obj(ids=[p.id, f.id], solid=sol.name,
                message=f"{text(p.id)} penetrates {text(f.id)} ({text(sol.name)})", suggestedFix=separation(p,
                Obj(com=polygonCentroid(sol.hull), id=f.id), L.gapIndependent * p.s, True)))

    # Rule 9: furniture against furniture, floor, desk aprons, and walls.
    def fn(opts):
        obj, tag = opts.obj, opts.tag
        e = obj.matrixWorld.elements
        pt = [tag.point[0], 0, tag.point[1]] if length(tag.point) == 2 else tag.point
        nl = [tag.normal[0], 0, tag.normal[1]] if length(tag.normal) == 2 else tag.normal
        n = [e[0] * nl[0] + e[4] * nl[1] + e[8] * nl[2], e[1] * nl[0] + e[5] * nl[1] + e[9] * nl[2],
            e[2] * nl[0] + e[6] * nl[1] + e[10] * nl[2]]
        len_ = got if truthy(got := math.hypot(n[0], n[1], n[2])) else 1
        return Obj(id=tag.id, point=applyXYZ(e, pt[0], pt[1], pt[2]), normal=[n[0] / len_, n[1] / len_, n[2] / len_])
    walls = [fn(v) for v in tags.walls]

    # Spatial-hash accelerated furniture-vs-furniture overlap
    pairWorst = Map()
    for si in range(len(solidEntries)):
        sa = solidEntries[si]
        a = furniture[sa.furnIdx]
        nCand = _furnGrid.queryInto(sa.minX, sa.minZ, sa.maxX, sa.maxZ, _candBuf)
        for ci in irange(nCand):
            sj = _candBuf[ci]
            sb = solidEntries[sj]
            if sb.furnIdx <= sa.furnIdx:
                continue
            if sa.minY > sb.maxY or sa.maxY < sb.minY:
                continue
            b = furniture[sb.furnIdx]
            if includes(a.tag.allowContactWith, b.id) or includes(b.tag.allowContactWith, a.id):
                continue
            if isAncestor(a.obj, b.obj) or isAncestor(b.obj, a.obj):
                continue
            depth = satOBBScalar(_furnObbBuf, sa.obbOffset, _furnObbBuf, sb.obbOffset)
            if depth <= 0:
                continue
            key = sa.furnIdx * 1048576.0 + sb.furnIdx
            prev = pairWorst.get(key)
            if not prev or depth > prev.depth:
                pairWorst.set(key, Obj(fa=a, fb=b, depth=depth, pair=[sa.name, sb.name]))
    for rec in pairWorst.values():
        a, b, worst, pair = rec.fa, rec.fb, rec.depth, rec.pair
        tol = L.cabinetryOverlap if a.tag.cabinetry or b.tag.cabinetry else L.furnitureOverlap
        if worst > tol:
            chair = a.tag.kind == "chair" or b.tag.kind == "chair"
            report.add("CHAIR_LEG_CLIP" if chair else "FURNITURE_OVERLAP", Obj(ids=[a.id, b.id], solids=pair,
                measured=round(worst), required=tol,
                message=f"{text(a.id)} ({text(pair[0])}) and {text(b.id)} ({text(pair[1])}) overlap by {text(round(worst * 1000, 1))} mm",
                suggestedFix=separation(Obj(com=polygonCentroid(a.hull), id=a.id), Obj(com=polygonCentroid(b.hull),
                id=b.id), worst + 0.01)))

    floors = [s for s in surfaces if s.type == "floor"]
    for i in range(len(furniture)):
        f_2 = furniture[i]
        if f_2.tag.grounded:
            c = polygonCentroid(f_2.hull)
            floor = None
            for fi in range(len(floors)):
                s = floors[fi]
                if pointInConvex(c, s.poly, 1e-9) and (not floor or abs(f_2.y0 - s.topY) < abs(f_2.y0 - floor.topY)):
                    floor = s
            if floor:
                d = f_2.y0 - floor.topY
                if abs(d) > L.grounding:
                    report.add("FLOATING_PROP" if d > 0 else "SINKING_PROP", Obj(ids=[f_2.id], surfaceId=floor.id,
                        measured=round(d, 5), required=L.grounding,
                        message=f"{text(f_2.id)} {"floats" if d > 0 else "sinks"} {text(round(abs(d) * 1000, 2))} mm {"above" if d > 0 else "into"} {text(floor.id)}",
                        suggestedFix=Obj(action="translate", id=f_2.id, world=[0, round(-d, 5), 0])))
            elif opts.requireFloor:
                report.add("UNSUPPORTED_LEVITATION", Obj(ids=[f_2.id],
                    message=f"{text(f_2.id)} stands on no tagged floor", suggestedFix=Obj(action="placeOnSurface",
                    id=f_2.id)))
        if not nil(f_2.seatY) and f_2.tag.pairedSurfaceId:
            desk = surfById.get(f_2.tag.pairedSurfaceId)
            if desk and not nil(desk.underApronY):
                clear = desk.underApronY - f_2.seatY
                need = L.kneeClearance * f_2.s
                if clear < need - 1e-6:
                    report.add("CHAIR_KNEE_CRUSH", Obj(ids=[f_2.id], surfaceId=desk.id, measured=round(clear),
                        required=round(need),
                        message=f"{text(f_2.id)} seat leaves {text(round(clear * 1000, 1))} mm under the apron of {text(desk.id)}; {text(round(need * 1000, 1))} mm required",
                        suggestedFix=Obj(action="lowerSeat", id=f_2.id, by=round(TARGETS.kneeClearance * f_2.s
                        - clear))))
        if f_2.tag.wallBacked:
            wall = next((w for w in walls if same(w.id, f_2.tag.wallBacked.wallId)), undefined)
            if wall:
                near = math.inf
                for sol in f_2.solids:
                    for c in sol.corners:
                        dist = (c[0] - wall.point[0]) * wall.normal[0] + (c[1] - wall.point[1]) * wall.normal[1] + (c[2]
                            - wall.point[2]) * wall.normal[2]
                        if dist < near:
                            near = dist
                lo = L.wallFurnitureMin * f_2.s
                hi = L.wallFurnitureMax * f_2.s
                if near < lo - 1e-6 or near > hi + 1e-6:
                    target = (lo + hi) * 0.5 - near
                    report.add("WALL_CLIP_OR_GAP", Obj(ids=[f_2.id, wall.id], measured=round(near), required=[round(lo),
                        round(hi)],
                        message=f"{text(f_2.id)} stands {text(round(near * 1000, 1))} mm from {text(wall.id)}; {text(round(lo * 1000, 1))}-{text(round(hi * 1000, 1))} mm required",
                        suggestedFix=Obj(action="translate", id=f_2.id, world=[round(wall.normal[0] * target), 0,
                        round(wall.normal[2] * target)])))

    # Broadphase grid over floor-standing props for walk corridor and door swing gates
    auditFurnitureFloorEdges(report, furniture, floors, floorCacheById, L, opts)

    floorProps = [p for p in props if get(get(p.support, "surf"), "type") == "floor"]
    _floorPropGrid.clear(max_pair(0.4, 0.6 * refScale))
    for i in range(len(floorProps)):
        p = floorProps[i]
        _floorPropGrid.insert(i, p.minX, p.minZ, p.maxX, p.maxZ)

    # Walk corridors: body centre keeps 0.39 m from every obstacle, sampled every 5 mm.
    for item in tags.corridors:
        obj, tag = item.obj, item.tag
        e = obj.matrixWorld.elements
        s = uniformScale(e)
        path = [applyXZ(e, x, tag.floorY, z) for x, z, *_ in tag.path]
        floorY = applyXYZ(e, 0, tag.floorY, 0)[1]
        need = L.corridorCentre * s

        pMinX = math.inf
        pMaxX = -math.inf
        pMinZ = math.inf
        pMaxZ = -math.inf
        for k in range(len(path)):
            x = path[k][0]
            z = path[k][1]
            if x < pMinX:
                pMinX = x
            if x > pMaxX:
                pMaxX = x
            if z < pMinZ:
                pMinZ = z
            if z > pMaxZ:
                pMaxZ = z

        obstacles = []
        nFurn = _furnGrid.queryInto(pMinX - need, pMinZ - need, pMaxX + need, pMaxZ + need, _candBuf)
        if nFurn > 1:
            insertionSortSlice(_candBuf, nFurn)
        for ci in irange(nFurn):
            sol = js_at(solidEntries, _candBuf[ci])
            f = furniture[sol.furnIdx]
            if f.tag.corridorExempt or includes(tag.ignore, f.id):
                continue
            if sol.y1 > floorY + 0.02 * s and sol.y0 < floorY + L.corridorBodyHeight * s:
                obstacles.append(Obj(id=f.id, part=sol.name, hull=sol.hull))
        nFp = _floorPropGrid.queryInto(pMinX - need, pMinZ - need, pMaxX + need, pMaxZ + need, _candBuf)
        if nFp > 1:
            insertionSortSlice(_candBuf, nFp)
        for ci in irange(nFp):
            p = js_at(floorProps, _candBuf[ci])
            if not includes(tag.ignore, p.id):
                obstacles.append(Obj(id=p.id, part="base", hull=p.fullHull))

        for ob in obstacles:
            worst = math.inf
            at = None
            for k in range(len(path) - 1):
                a = path[k]
                b = js_at(path, k + 1)
                len_ = planar_length(b[0] - a[0], b[1] - a[1])
                if segmentHullDistanceBound(a, b, ob.hull) > need + len_:
                    continue
                steps = max_pair(1, math.ceil(div(len_, L.corridorStep * s)))
                for q in range(steps + 1):
                    t = div(q, steps)
                    pt = [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
                    d = distPointPolygon(pt, ob.hull)
                    if d < worst:
                        worst = d
                        at = pt
            if worst < need - 1e-6:
                report.add("CORRIDOR_PINCH", Obj(ids=[tag.id, ob.id], part=ob.part, measured=round(worst),
                    required=round(need), at=[round(v) for v in at],
                    message=f"{text(ob.id)} ({text(ob.part)}) is {text(round(worst * 1000, 1))} mm from the walk line {text(tag.id)}; {text(round(need * 1000, 1))} mm required",
                    suggestedFix=Obj(action="clearCorridor", id=ob.id, by=round(need - worst + 0.02 * s))))

    # Door swing sectors stay clear of furniture and floor-standing props.
    for item_2 in tags.doors:
        obj, tag_2 = item_2.obj, item_2.tag
        e_2 = obj.matrixWorld.elements
        span = tag_2.toAngle - tag_2.fromAngle
        steps = max_pair(4, math.ceil(abs(span) / 0.12))
        pts = [applyXZ(e_2, tag_2.hinge[0], 0, tag_2.hinge[1])]
        for k in range(steps + 1):
            a = tag_2.fromAngle + span * k / steps
            pts.append(applyXZ(e_2, tag_2.hinge[0] + math.cos(a) * tag_2.radius, 0,
                tag_2.hinge[1] + math.sin(a) * tag_2.radius))
        sector = convexHull2D(pts)
        sMinX = math.inf
        sMaxX = -math.inf
        sMinZ = math.inf
        sMaxZ = -math.inf
        for k in range(len(sector)):
            x = sector[k][0]
            z = sector[k][1]
            if x < sMinX:
                sMinX = x
            if x > sMaxX:
                sMaxX = x
            if z < sMinZ:
                sMinZ = z
            if z > sMaxZ:
                sMaxZ = z

        blockers = []
        seenFurn = Set()
        nFurn = _furnGrid.queryInto(sMinX, sMinZ, sMaxX, sMaxZ, _candBuf)
        if nFurn > 1:
            insertionSortSlice(_candBuf, nFurn)
        for ci in irange(nFurn):
            sol = js_at(solidEntries, _candBuf[ci])
            if seenFurn.has(sol.furnIdx):
                continue
            f = furniture[sol.furnIdx]
            if isAncestor(f.obj, obj) or isAncestor(obj, f.obj) or includes(tag_2.ignore, f.id):
                continue
            g = convexGap(sector, sol.hull)
            if g < -0.001:
                seenFurn.add(sol.furnIdx)
                blockers.append(Obj(id=f.id, part=sol.name, depth=-g))
        nFp = _floorPropGrid.queryInto(sMinX, sMinZ, sMaxX, sMaxZ, _candBuf)
        if nFp > 1:
            insertionSortSlice(_candBuf, nFp)
        for ci in irange(nFp):
            p = js_at(floorProps, _candBuf[ci])
            if includes(tag_2.ignore, p.id):
                continue
            g = convexGap(sector, p.fullHull)
            if g < -0.001:
                blockers.append(Obj(id=p.id, part="base", depth=-g))
        for b in blockers:
            report.add("DOOR_SWING_BLOCKED", Obj(ids=[tag_2.id, b.id], part=b.part, measured=round(b.depth), required=0,
                message=f"{text(b.id)} stands {text(round(b.depth * 1000, 1))} mm inside the swing of {text(tag_2.id)}",
                suggestedFix=Obj(action="clearSwing", id=b.id, by=round(b.depth + 0.03))))

    if opts.collisionGates or opts.profile == "hard" or opts.profile == "strict":
        colRes = auditCollisions(root, Obj(profile=opts.profile or "hard", limits=opts.collisionLimits,
            figures=opts.figures, previous=opts.previousCollisionState or None,
            contactExemptions=opts.contactExemptions, figureSeats=opts.figureSeats,
            floorFurnitureIds=opts.floorFurnitureIds, interactions=opts.interactions,
            figureMeshNarrowphase=opts.figureMeshNarrowphase, skipFurnitureOverlap=True))
        for i in range(length(colRes.violations)):
            report.violations.append(colRes.violations[i])

    # Rule 8: resting props must not creep between sampled frames.
    if opts.previous:
        for i in range(len(props)):
            p = props[i]
            if p.tag.held or p.tag.dynamic:
                continue
            before = opts.previous.get(p.id)
            if not truthy(before):
                continue
            drift = math.hypot(p.e[12] - before[0], p.e[13] - before[1], p.e[14] - before[2])
            if drift > L.restingSkate:
                report.add("RESTING_SKATE", Obj(ids=[p.id], measured=round(drift, 5), required=L.restingSkate,
                    message=f"{text(p.id)} drifted {text(round(drift * 1000, 2))} mm while resting",
                    suggestedFix=Obj(action="pinTransform", id=p.id)))

    borderStats = auditPhysicalBorders(root, Obj(tags=tags, surfaces=surfaces, props=props, furniture=furniture,
        solidEntries=solidEntries, propObbBuf=_propObbBuf, furnObbBuf=_furnObbBuf, report=report), opts)

    return report.finish(Obj(props=len(props), surfaces=len(surfaces), furniture=len(furniture),
        corridors=length(tags.corridors), doors=length(tags.doors), broadphasePairs=broadphasePairs,
        narrowPhasePairs=narrow, walls=default(get(borderStats.stats, "walls") if nil(borderStats.walls)
        else borderStats.walls, 0), borders=default(get(borderStats.stats, "borders") if nil(borderStats.borders)
        else borderStats.borders, 0), enclosures=default(get(borderStats.stats, "enclosures")
        if nil(borderStats.enclosures) else borderStats.enclosures, 0), exclusionZones=default(get(borderStats.stats,
        "exclusionZones") if nil(borderStats.exclusionZones) else borderStats.exclusionZones, 0)))

def separation(a, b, amount, moveFirstOnly=False):
    dx = a.com[0] - b.com[0]
    dz = a.com[1] - b.com[1]
    len_ = got if truthy(got := planar_length(dx, dz)) else 1
    k = 1 if moveFirstOnly else 0.5
    return Obj(action="separate", ids=[a.id, b.id], world=[round(dx / len_ * amount * k), 0,
        round(dz / len_ * amount * k)])

def segmentHullDistanceBound(a, b, hull):
    best = math.inf
    for i in range(len(hull)):
        d = distPointSegment(hull[i], a, b)
        if d < best:
            best = d
    return best

# World positions of every resting prop, keyed by id, for RESTING_SKATE checks across frames.
def snapshotResting(root=undefined):
    root.updateMatrixWorld(True)
    out = Map()
    for item in collectTags(root).props:
        obj, tag = item.obj, item.tag
        e = obj.matrixWorld.elements
        out.set(tag.id, [e[12], e[13], e[14]])
    return out

def makeProjector(camera, width, height):
    camera.updateMatrixWorld(True)
    m = _projMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse).elements
    def fn(x, y, z, *_):
        w = m[3] * x + m[7] * y + m[11] * z + m[15] or 1
        return [((m[0] * x + m[4] * y + m[8] * z + m[12]) / w * 0.5 + 0.5) * width,
            (0.5 - (m[1] * x + m[5] * y + m[9] * z + m[13]) / w * 0.5) * height]
    return fn

def visibleMeshes(root):
    out = []
    def visit(o, *_):
        if not o.visible:
            return
        if get(o, "isMesh") and not o.userData.nxNoFrame:
            out.append(o)
        for i in range(length(o.children)):
            visit(o.children[i])
    visit(root)
    return out

def getOrBuildLocalBVH(geo):
    pos = geo.attributes.position
    idx = geo.index
    triCount = i32((idx.count if idx else pos.count) / 3)
    if triCount < 24:
        return None
    ver = default(pos.version, 0)
    cached = geo.userData._neBvh
    if cached and cached.triCount == triCount and cached.version == ver:
        return cached
    built = buildTriBVH(geo)
    geo.userData._neBvh = built
    return built

def getOrBuildLocalBVHRange(geo, start, count):
    pos = geo.attributes.position
    triCount = i32(count / 3)
    if triCount < 24:
        return None
    ver = default(pos.version, 0)
    cache = geo.userData._neBvhRanges
    if not cache or cache.version != ver:
        cache = Obj(version=ver, map=Map())
        geo.userData._neBvhRanges = cache
    key = f"{text(start)}:{text(count)}"
    built = cache.map.get(key)
    if not built:
        built = buildTriBVH(geo, 4, start, count)
        cache.map.set(key, built)
    return built

def raycastGeometryRange(geo, worldMat, start, count, orx, ory, orz, dx, dy, dz, limit, useFullCache=False):
    pos = geo.attributes.position
    idx = geo.index
    triCount = i32(count / 3)
    if triCount <= 0:
        return -1
    bvh = getOrBuildLocalBVH(geo) if useFullCache else getOrBuildLocalBVHRange(geo, start, count)
    if bvh:
        _invWorldMat.copy(worldMat).invert()
        _tmpRayOrigin.set(orx, ory, orz).applyMatrix4(_invWorldMat)
        _tmpRayEnd.set(orx + dx, ory + dy, orz + dz).applyMatrix4(_invWorldMat)
        ldx = _tmpRayEnd.x - _tmpRayOrigin.x
        ldy = _tmpRayEnd.y - _tmpRayOrigin.y
        ldz = _tmpRayEnd.z - _tmpRayOrigin.z
        t = raycastTriBVHAnyHit(bvh, _tmpRayOrigin.x, _tmpRayOrigin.y, _tmpRayOrigin.z, ldx, ldy, ldz, 1e-4, limit)
        return t if t > 1e-4 and t < limit else -1
    end = start + count
    i = start
    while i + 2 < end:
        for q in range(3):
            _tmpV.fromBufferAttribute(pos, idx.getX(i + q) if idx else i + q).applyMatrix4(worldMat)
            _tmpTri[q * 3] = _tmpV.x
            _tmpTri[q * 3 + 1] = _tmpV.y
            _tmpTri[q * 3 + 2] = _tmpV.z
        t = rayTriangle(orx, ory, orz, dx, dy, dz, _tmpTri, 0)
        if t > 1e-4 and t < limit:
            return t
        i += 3
    return -1

def sphereIntersectsRay(sphere, orx, ory, orz, dx, dy, dz, limit):
    cx = sphere.center.x - orx
    cy = sphere.center.y - ory
    cz = sphere.center.z - orz
    along = cx * dx + cy * dy + cz * dz
    if along < -sphere.radius or along > limit + sphere.radius:
        return False
    return cx * cx + cy * cy + cz * cz - along * along <= sphere.radius * sphere.radius

def getBatchInstanceMeta(mesh, iid):
    list_ = get(mesh.userData, "nxBatchInstances")
    if isinstance(list_, list):
        if js_at(list_, iid) and (nil(list_[iid].instanceId) or list_[iid].instanceId == iid):
            return list_[iid]
        for i in range(len(list_)):
            if js_at(list_, i) and list_[i].instanceId == iid:
                return list_[i]
    shells = get(get(mesh.geometry, "userData"), "nxShells")
    if isinstance(shells, list) and js_at(shells, iid):
        return shells[iid]
    return None

def describeSource(meta, fallbackMesh):
    if meta:
        if isinstance(get(meta, "tagId"), str) and get(meta, "tagId"):
            return get(meta, "tagId")
        if isinstance(get(meta, "sourceTagId"), str) and get(meta, "sourceTagId"):
            return get(meta, "sourceTagId")
        if isinstance(get(meta, "ownerId"), str) and get(meta, "ownerId"):
            return get(meta, "ownerId")
        if get(meta, "owner") and is_object(get(meta, "owner")):
            return describe(get(meta, "owner"))
        if get(meta, "sourceOwner") and is_object(get(meta, "sourceOwner")):
            return describe(get(meta, "sourceOwner"))
        if isinstance(get(meta, "name"), str) and truthy(get(meta, "name")):
            return get(meta, "name")
    return describe(fallbackMesh)

def auditFrameSpatial(root=undefined, camera=undefined, opts=undefined):
    """Camera-space audit of the current pose (rule 10): silhouette clutter and tangency
    between key props, head spacing, focal-target occlusion, caption safe zone, and frame margins.
    """
    if opts is undefined:
        opts = Obj()
    assertClothesDraped(root, "auditFrameSpatial")
    started = now()
    L = merge(LIMITS, opts.limits) if opts.limits else LIMITS
    width = opts.width or 1920
    height = opts.height or 1080
    k = height / 1080
    root.updateMatrixWorld(True)
    project = makeProjector(camera, width, height)
    tags = collectTags(root)
    props = resolveProps(tags)
    report = makeReport(started)

    propById = Map()
    for i in range(len(props)):
        propById.set(props[i].id, props[i])
    for i in range(len(props)):
        p = props[i]
        p.stackParent = propById.get(p.tag.stackParentId) or None if p.tag.stackParentId else None
    def stackRelated(a, b):
        p = a
        while p:
            if p == b:
                return True
            p = p.stackParent
        p = b
        while p:
            if p == a:
                return True
            p = p.stackParent
        return False
    def inShot(id):
        return not truthy(opts.subjects) or includes(opts.subjects, id)
    declared = Set(js_flat([[f"{text(a)}|{text(b)}", f"{text(b)}|{text(a)}"] for a, b, *_ in opts.interactions or []]))
    def interacting(a, b):
        return declared.has(f"{text(a)}|{text(b)}")

    # Key-prop silhouettes.
    def fn(p):
        tris = worldTris(p)
        flat = Float32Array(whole(len(tris) / 3) * 2)
        x0 = math.inf
        y0 = math.inf
        x1 = -math.inf
        y1 = -math.inf
        i = 0
        j = 0
        while i < len(tris):
            x, y = take(project(tris[i], tris[i + 1], tris[i + 2]), 2)
            flat[j] = x
            flat[j + 1] = y
            if x < x0:
                x0 = x
            if x > x1:
                x1 = x
            if y < y0:
                y0 = y
            if y > y1:
                y1 = y
            i += 3
            j += 2
        cell = max_(x1 - x0, y1 - y0, 1e-6) / 64
        area = maskCount(rasterTriangles(flat, x0, y0, cell)) * cell * cell
        return Obj(p=p, flat=flat, x0=x0, y0=y0, x1=x1, y1=y1, area=area)
    shapes = [fn(v) for v in [p for p in props if p.tag.key and inShot(p.id)]]

    gapPx = L.silhouetteGapPx * k
    keyShapes = [sh for sh in shapes if sh.p.tag.key]
    for i in range(len(keyShapes)):
        for j in range(i + 1, len(keyShapes)):
            a = keyShapes[i]
            b = keyShapes[j]
            if stackRelated(a.p, b.p) or interacting(a.p.id, b.p.id):
                continue
            wx0 = max_pair(a.x0, b.x0) - gapPx
            wy0 = max_pair(a.y0, b.y0) - gapPx
            wx1 = min_pair(a.x1, b.x1) + gapPx
            wy1 = min_pair(a.y1, b.y1) + gapPx
            if wx0 >= wx1 or wy0 >= wy1:
                continue
            cell = max_pair(wx1 - wx0, wy1 - wy0) / 64
            ma = rasterTriangles(a.flat, wx0, wy0, cell)
            mb = rasterTriangles(b.flat, wx0, wy0, cell)
            frac = maskOverlap(ma, mb) * cell * cell / max_pair(1e-9, min_pair(a.area, b.area))
            ctx = Obj(ids=[a.p.id, b.p.id])
            if frac >= L.silhouetteOverlap:
                report.add("SILHOUETTE_CLUTTER_2D", merge(ctx, measured=round(frac, 3), required=L.silhouetteOverlap,
                    message=f"{text(a.p.id)} and {text(b.p.id)} overlap {text(round(frac * 100, 1))}% in frame",
                    suggestedFix=Obj(action="separateInFrame", ids=ctx.ids, pixels=math.ceil(math.sqrt(frac
                    * min_pair(a.area, b.area)) + gapPx))))
            elif maskOverlap(dilateMask(ma, max_pair(1, math.ceil(div(gapPx, cell)))), mb) > 0:
                report.add("SILHOUETTE_TANGENCY_2D", merge(ctx, measured=round(frac, 3), required=round(gapPx, 1),
                    message=f"{text(a.p.id)} and {text(b.p.id)} silhouettes come within {text(round(gapPx, 1))} px",
                    suggestedFix=Obj(action="separateInFrame", ids=ctx.ids, pixels=math.ceil(2 * gapPx))))

    # Heads against heads and against instruments.
    camE = camera.matrixWorld.elements
    up = [camE[4], camE[5], camE[6]]
    fwd = [-camE[8], -camE[9], -camE[10]]
    def fn_2(opts):
        obj, tag = opts.obj, opts.tag
        e = obj.matrixWorld.elements
        r = tag.radius * uniformScale(e)
        c = project(e[12], e[13], e[14])
        edge = project(e[12] + up[0] * r, e[13] + up[1] * r, e[14] + up[2] * r)
        return Obj(id=tag.id, obj=obj, c=c, r=planar_length(edge[0] - c[0], edge[1] - c[1]))
    heads = [fn_2(v) for v in [it for it in tags.heads if inShot(it.tag.id)]]
    headGap = L.headGapPx * k
    for i in range(len(heads)):
        for j in range(i + 1, len(heads)):
            a = heads[i]
            b = heads[j]
            gap = planar_length(a.c[0] - b.c[0], a.c[1] - b.c[1]) - a.r - b.r
            if gap < headGap and not interacting(a.id, b.id):
                report.add("SILHOUETTE_TANGENCY_2D", Obj(ids=[a.id, b.id], pair="head_to_head", measured=round(gap, 1),
                    required=round(headGap, 1),
                    message=f"heads {text(a.id)} and {text(b.id)} are {text(round(gap, 1))} px apart in frame",
                    suggestedFix=Obj(action="separateInFrame", ids=[a.id, b.id], pixels=math.ceil(headGap - gap))))
        for sh in shapes:
            if not sh.p.tag.instrument or sh.p.tag.held or interacting(heads[i].id, sh.p.id):
                continue
            a = heads[i]
            if a.c[0] < sh.x0 - headGap - a.r or a.c[0] > sh.x1 + headGap + a.r or a.c[1] < sh.y0 - headGap - a.r or a.c[1] > sh.y1 + headGap + a.r:
                continue
            pts = []
            for q in irange(0, length(sh.flat), 2):
                pts.append([sh.flat[q], sh.flat[q + 1]])
            gap = distPointPolygon(a.c, convexHull2D(pts)) - a.r
            if gap < headGap:
                report.add("SILHOUETTE_TANGENCY_2D", Obj(ids=[a.id, sh.p.id], pair="head_to_instrument",
                    measured=round(gap, 1), required=round(headGap, 1),
                    message=f"head {text(a.id)} is {text(round(gap, 1))} px from instrument {text(sh.p.id)}",
                    suggestedFix=Obj(action="separateInFrame", ids=[a.id, sh.p.id], pixels=math.ceil(headGap - gap))))

    # Focal targets: unobstructed (local-space BVH ray-triangle) and inside frame margins.
    meshes = visibleMeshes(root)
    ortho = bool(get(camera, "isOrthographicCamera"))
    camPos = [camE[12], camE[13], camE[14]]
    marginPx = L.frameMargin * height
    ccY = L.ccSafeY4k / 2160 * height

    for item in tags.focals:
        obj, tag = item.obj, item.tag
        e = obj.matrixWorld.elements
        centre = applyXYZ(e, tag.offset[0], tag.offset[1], tag.offset[2])
        r = tag.radius * uniformScale(e)
        px = project(centre[0], centre[1], centre[2])
        edge = project(centre[0] + up[0] * r, centre[1] + up[1] * r, centre[2] + up[2] * r)
        rPx = planar_length(edge[0] - px[0], edge[1] - px[1])
        subject = includes(opts.subjects, tag.id) and tag.mustFrame if truthy(opts.subjects) else tag.mustFrame
        if subject:
            over = max_(marginPx - (px[0] - rPx), px[0] + rPx - (width - marginPx), marginPx - (px[1] - rPx),
                px[1] + rPx - ccY)
            if over > 0:
                report.add("FRAME_MARGIN_BREACH", Obj(ids=[tag.id], measured=round(over, 1), required=0, at=[round(q,
                    1) for q in px],
                    message=f"focal target {text(tag.id)} sits {text(round(over, 1))} px outside the safe frame",
                    suggestedFix=Obj(action="reframe", id=tag.id, pixels=math.ceil(over + 8 * k))))
                continue

        right = [camE[0], camE[1], camE[2]]
        offsets = [[0, 0], [0.7, 0], [-0.7, 0], [0, 0.7], [0, -0.7]]
        focalOwner = ownerOf(obj)
        focalIds = collectFocalOwnerIds(obj, focalOwner, tag)
        blocked = None
        for ox, oy in offsets:
            tx = centre[0] + (right[0] * ox + up[0] * oy) * r
            ty = centre[1] + (right[1] * ox + up[1] * oy) * r
            tz = centre[2] + (right[2] * ox + up[2] * oy) * r
            orx = ory = orz = dx = dy = dz = reach = undefined
            if ortho:
                dx = fwd[0]
                dy = fwd[1]
                dz = fwd[2]
                reach = (tx - camPos[0]) * dx + (ty - camPos[1]) * dy + (tz - camPos[2]) * dz
                orx = tx - dx * reach
                ory = ty - dy * reach
                orz = tz - dz * reach
            else:
                vx = tx - camPos[0]
                vy = ty - camPos[1]
                vz = tz - camPos[2]
                reach = math.hypot(vx, vy, vz)
                dx = div(vx, reach)
                dy = div(vy, reach)
                dz = div(vz, reach)
                orx = camPos[0]
                ory = camPos[1]
                orz = camPos[2]
            limit = reach - max_pair(0.01, r)

            for mi in range(len(meshes)):
                mesh = meshes[mi]
                if not meshCovers(mesh):
                    continue

                # BatchedMesh: expand every active, visible instance with its exact instance matrix
                # (`getMatrixAt`) and owner-aware exemption metadata (`nxBatchInstances`), skipping deleted IDs.
                if get(mesh, "isBatchedMesh") and callable(get(mesh, "getMatrixAt")) and callable(get(mesh,
                        "getGeometryIdAt")):
                    geo_2 = get(mesh, "geometry")
                    idx = geo_2.index
                    instInfo = get(mesh, "_instanceInfo") if isinstance(get(mesh, "_instanceInfo"), list) else None
                    geoInfo = get(mesh, "_geometryInfo") if isinstance(get(mesh, "_geometryInfo"), list) else None
                    slotCount = len(instInfo) if truthy(instInfo) else max_pair(default(get(mesh, "instanceCount"), 0),
                        default(undefined if nil(get(mesh, "userData").nxBatchInstances) else length(get(mesh,
                        "userData").nxBatchInstances), 0))
                    for iid in irange(slotCount):
                        if truthy(instInfo):
                            info = js_at(instInfo, iid)
                            if not info or not truthy(info.active) or not info.visible:
                                continue
                        elif callable(get(mesh, "getVisibleAt")):
                            vis = False
                            try:
                                vis = bool(mesh.getVisibleAt(iid))
                            except Error:
                                continue
                            if not vis:
                                continue
                        instMeta = getBatchInstanceMeta(mesh, iid)
                        if instMeta and sourceMetaExempt(instMeta, obj, focalOwner, focalIds):
                            continue
                        if not instMeta and focalExempt(mesh, obj, tag):
                            continue
                        gid = -1
                        if truthy(instInfo):
                            gid = instInfo[iid].geometryIndex
                        else:
                            try:
                                gid = mesh.getGeometryIdAt(iid)
                            except Error:
                                continue
                        if not is_integer(gid) or gid < 0:
                            continue
                        if geoInfo and (not js_at(geoInfo, gid) or not truthy(geoInfo[gid].active)):
                            continue
                        try:
                            mesh.getMatrixAt(iid, _instMat)
                        except Error:
                            continue
                        _instWorldMat.multiplyMatrices(get(mesh, "matrixWorld"), _instMat)
                        if callable(get(mesh, "getBoundingSphereAt")):
                            sp = None
                            try:
                                sp = mesh.getBoundingSphereAt(gid, _instSphere)
                            except Error:
                                sp = None
                            if sp:
                                sp.applyMatrix4(_instWorldMat)
                                if not sphereIntersectsRay(sp, orx, ory, orz, dx, dy, dz, limit):
                                    continue
                        range_ = None
                        if callable(get(mesh, "getGeometryRangeAt")):
                            try:
                                range_ = mesh.getGeometryRangeAt(gid)
                            except Error:
                                continue
                        start = 0
                        count = 0
                        if idx:
                            start = default(range_.start if nil(range_.indexStart) else range_.indexStart,
                                0) if range_ else default(get(instMeta, "start"), 0)
                            count = default(range_.count if nil(range_.indexCount) else range_.indexCount,
                                0) if range_ else default(get(instMeta, "count"), 0)
                        else:
                            start = default(range_.vertexStart, 0) if range_ else default(get(instMeta,
                                "start") if nil(got := get(instMeta, "vertexStart")) else got, 0)
                            count = default(range_.vertexCount, 0) if range_ else default(get(instMeta,
                                "count") if nil(got_2 := get(instMeta, "vertexCount")) else got_2, 0)
                        if count < 3:
                            continue
                        t_2 = raycastGeometryRange(geo_2, _instWorldMat, start, count, orx, ory, orz, dx, dy, dz, limit,
                            False)
                        if t_2 > 1e-4 and t_2 < limit:
                            blocked = Obj(mesh=describeSource(instMeta, mesh), depth=round(reach - t_2, 3))
                            break
                    if blocked:
                        break
                    continue

                if focalExempt(mesh, obj, tag):
                    continue
                geo = get(mesh, "geometry")
                if not syncGeometryBounds(geo):
                    continue
                _tmpSphere.copy(geo.boundingSphere).applyMatrix4(get(mesh, "matrixWorld"))
                if not sphereIntersectsRay(_tmpSphere, orx, ory, orz, dx, dy, dz, limit):
                    continue

                # Merged baked mesh with mixed exempt & non-exempt shells: skip only exempt source shells.
                shells = get(geo.userData, "nxShells")
                if isinstance(shells, list) and len(shells) > 0 and hasAnyExemptShell(shells, obj, focalOwner,
                        focalIds):
                    for si in range(len(shells)):
                        shell = shells[si]
                        if sourceMetaExempt(shell, obj, focalOwner, focalIds):
                            continue
                        t_2 = raycastGeometryRange(geo, get(mesh, "matrixWorld"), default(shell.start, 0),
                            default(shell.count, 0), orx, ory, orz, dx, dy, dz, limit, False)
                        if t_2 > 1e-4 and t_2 < limit:
                            blocked = Obj(mesh=describeSource(shell, mesh), depth=round(reach - t_2, 3))
                            break
                    if blocked:
                        break
                    continue

                if isinstance(get(mesh, "material"), list) and (undefined if nil(geo.groups)
                        else length(geo.groups)) > 0 and any(not materialCovers(m) for m in get(mesh, "material")):
                    for gi in range(length(geo.groups)):
                        grp = geo.groups[gi]
                        if not materialCovers(get(mesh, "material")[grp.materialIndex]):
                            continue
                        t_2 = raycastGeometryRange(geo, get(mesh, "matrixWorld"), grp.start, grp.count, orx, ory, orz,
                            dx, dy, dz, limit, False)
                        if t_2 > 1e-4 and t_2 < limit:
                            blocked = Obj(mesh=describe(mesh), depth=round(reach - t_2, 3))
                            break
                    if blocked:
                        break
                    continue

                fullCount = geo.index.count if truthy(geo.index) else geo.attributes.position.count
                t = raycastGeometryRange(geo, get(mesh, "matrixWorld"), 0, fullCount, orx, ory, orz, dx, dy, dz, limit,
                    True)
                if t > 1e-4 and t < limit:
                    blocked = Obj(mesh=describe(mesh), depth=round(reach - t, 3))
                    break
            if blocked:
                break
        if blocked:
            report.add("FOCAL_OCCLUDED", Obj(ids=[tag.id], occluder=blocked.mesh, measured=blocked.depth, required=0,
                message=f"focal target {text(tag.id)} is hidden by {text(blocked.mesh)}",
                suggestedFix=Obj(action="clearSightLine", id=tag.id, occluder=blocked.mesh)))

    # Caption band: nothing may project at or below y = ccSafeY4k px (4K).
    ccLimit = L.ccSafeY4k / 2160 * height
    worst = None
    def checkCCBoundsAndVerts(geo, worldMat, vertStart, vertCount, label, box):
        nonlocal worst
        maxY = -math.inf
        minX = math.inf
        maxX = -math.inf
        minY = math.inf
        for i in range(8):
            _tmpV.set(box.max.x if u32(i) & 1 else box.min.x, box.max.y if u32(i) & 2 else box.min.y,
                box.max.z if u32(i) & 4 else box.min.z).applyMatrix4(worldMat)
            x, y = take(project(_tmpV.x, _tmpV.y, _tmpV.z), 2)
            if y > maxY:
                maxY = y
            if y < minY:
                minY = y
            if x < minX:
                minX = x
            if x > maxX:
                maxX = x
        if maxY < ccLimit or maxX < 0 or minX > width or minY > height:
            return
        pos = geo.attributes.position
        exact = -math.inf
        end = min_pair(pos.count, vertStart + vertCount)
        i = vertStart
        while i < end:
            _tmpV.fromBufferAttribute(pos, i).applyMatrix4(worldMat)
            x, y = take(project(_tmpV.x, _tmpV.y, _tmpV.z), 2)
            if x >= 0 and x <= width and y > exact:
                exact = y
            i += 1
        if exact >= ccLimit and (not worst or exact > worst.y):
            worst = Obj(y=exact, mesh=label)

    for mesh in [] if opts.ccMatte else meshes:
        geo = get(mesh, "geometry")
        if get(mesh, "isBatchedMesh") and callable(get(mesh, "getMatrixAt")) and callable(get(mesh, "getGeometryIdAt")):
            instInfo = get(mesh, "_instanceInfo") if isinstance(get(mesh, "_instanceInfo"), list) else None
            geoInfo = get(mesh, "_geometryInfo") if isinstance(get(mesh, "_geometryInfo"), list) else None
            slotCount = len(instInfo) if truthy(instInfo) else max_pair(default(get(mesh, "instanceCount"), 0),
                default(undefined if nil(get(mesh, "userData").nxBatchInstances) else length(get(mesh,
                "userData").nxBatchInstances), 0))
            for iid in irange(slotCount):
                if truthy(instInfo):
                    info = js_at(instInfo, iid)
                    if not info or not truthy(info.active) or not info.visible:
                        continue
                elif callable(get(mesh, "getVisibleAt")):
                    vis = False
                    try:
                        vis = bool(mesh.getVisibleAt(iid))
                    except Error:
                        continue
                    if not vis:
                        continue
                instMeta = getBatchInstanceMeta(mesh, iid)
                if instMeta and (instMeta.noFrame or instMeta.nxNoFrame):
                    continue
                gid = -1
                if truthy(instInfo):
                    gid = instInfo[iid].geometryIndex
                else:
                    try:
                        gid = mesh.getGeometryIdAt(iid)
                    except Error:
                        continue
                if not is_integer(gid) or gid < 0:
                    continue
                if geoInfo and (not js_at(geoInfo, gid) or not truthy(geoInfo[gid].active)):
                    continue
                range_ = None
                if callable(get(mesh, "getGeometryRangeAt")):
                    try:
                        range_ = mesh.getGeometryRangeAt(gid)
                    except Error:
                        continue
                vStart = default(range_.vertexStart, 0) if range_ else 0
                vCount = default(range_.vertexCount, 0) if range_ else 0
                if vCount <= 0:
                    continue
                try:
                    mesh.getMatrixAt(iid, _instMat)
                except Error:
                    continue
                _instWorldMat.multiplyMatrices(get(mesh, "matrixWorld"), _instMat)
                box = None
                if callable(get(mesh, "getBoundingBoxAt")):
                    try:
                        box = mesh.getBoundingBoxAt(gid, _tmpBox)
                    except Error:
                        box = None
                if not box:
                    continue
                checkCCBoundsAndVerts(geo, _instWorldMat, vStart, vCount, describeSource(instMeta, mesh), box)
            continue
        if not geo.boundingBox:
            geo.computeBoundingBox()
        _tmpBox.copy(geo.boundingBox)
        checkCCBoundsAndVerts(geo, get(mesh, "matrixWorld"), 0, geo.attributes.position.count, describe(mesh), _tmpBox)
    if worst:
        y4k = worst.y / height * 2160
        report.add("CC_SAFE_ZONE_BREACH", Obj(ids=[worst.mesh], measured=round(y4k, 1), required=L.ccSafeY4k,
            message=f"{text(worst.mesh)} reaches y = {text(round(y4k, 1))} px at 4K; the caption band starts at {text(L.ccSafeY4k)}",
            suggestedFix=Obj(action="raiseFraming", pixels4k=math.ceil(y4k - L.ccSafeY4k + 12))))

    return report.finish(Obj(keyProps=len(keyShapes), heads=len(heads), focals=length(tags.focals), meshes=len(meshes)))

def describe(mesh, *_):
    o = mesh
    while o:
        nx = o.userData.nx
        if get(nx, "prop"):
            return nx.prop.id
        if get(nx, "furniture"):
            return nx.furniture.id
        if truthy(o.name):
            return o.name
        o = o.parent
    return "mesh"

def ownerOf(o):
    p = o
    while p:
        if get(p.userData.nx, "prop") or get(p.userData.nx, "furniture") or p.userData.nxFigure:
            return p
        p = p.parent
    return None

def collectFocalOwnerIds(focalObj, focalOwner, tag):
    ids = Set()
    if focalOwner:
        if truthy(focalOwner.name):
            ids.add(focalOwner.name)
        if get(get(get(focalOwner.userData, "nx"), "prop"), "id"):
            ids.add(focalOwner.userData.nx.prop.id)
        if get(get(get(focalOwner.userData, "nx"), "furniture"), "id"):
            ids.add(focalOwner.userData.nx.furniture.id)
    if focalObj:
        if truthy(focalObj.name):
            ids.add(focalObj.name)
        if get(get(get(focalObj.userData, "nx"), "prop"), "id"):
            ids.add(focalObj.userData.nx.prop.id)
        if get(get(get(focalObj.userData, "nx"), "furniture"), "id"):
            ids.add(focalObj.userData.nx.furniture.id)
    for ig in tag.ignore if truthy(tag.ignore) else []:
        if isinstance(ig, str) and ig:
            ids.add(ig)
    return ids

def ownerMatchesFocal(candidate, focalObj, focalOwner, focalIds):
    if not candidate:
        return False
    if isinstance(candidate, str):
        if focalIds.has(candidate):
            return True
        for id in focalIds:
            if candidate.startswith(f"{text(id)}."):
                return True
        return False
    if is_object(candidate):
        if candidate == focalObj or isAncestor(focalObj, candidate):
            return True
        if focalOwner and (candidate == focalOwner or isAncestor(focalOwner, candidate)):
            return True
        if truthy(candidate.name) and focalIds.has(candidate.name):
            return True
        if get(get(get(candidate.userData, "nx"), "prop"), "id") and focalIds.has(candidate.userData.nx.prop.id):
            return True
        if get(get(get(candidate.userData, "nx"), "furniture"),
                "id") and focalIds.has(candidate.userData.nx.furniture.id):
            return True
    return False

def sourceMetaExempt(meta, focalObj, focalOwner, focalIds):
    if not meta:
        return False
    if meta.noOcclude or meta.nxNoOcclude or meta.noFrame or meta.nxNoFrame or meta.transparent:
        return True
    if ownerMatchesFocal(meta.owner, focalObj, focalOwner, focalIds):
        return True
    if ownerMatchesFocal(meta.sourceOwner, focalObj, focalOwner, focalIds):
        return True
    if ownerMatchesFocal(meta.ownerObj, focalObj, focalOwner, focalIds):
        return True
    if ownerMatchesFocal(meta.ownerId, focalObj, focalOwner, focalIds):
        return True
    if ownerMatchesFocal(meta.tagId, focalObj, focalOwner, focalIds):
        return True
    if ownerMatchesFocal(meta.sourceTagId, focalObj, focalOwner, focalIds):
        return True
    if ownerMatchesFocal(meta.name, focalObj, focalOwner, focalIds):
        return True
    listFields = [meta.owners, meta.sourceOwners, meta.tagIds, meta.sourceTagIds, meta.ancestorNames]
    for fi in range(len(listFields)):
        items = js_at(listFields, fi)
        if not truthy(items):
            continue
        for item in items:
            if ownerMatchesFocal(item, focalObj, focalOwner, focalIds):
                return True
    return False

def allEntriesMatchFocal(entries, focalObj, focalOwner, focalIds):
    if not truthy(entries):
        return False
    arr = entries if isinstance(entries, list) else [*entries] if isinstance(entries, Set) else None
    if not truthy(arr) or len(arr) == 0:
        return False
    for i in range(len(arr)):
        if not ownerMatchesFocal(arr[i], focalObj, focalOwner, focalIds):
            return False
    return True

def hasAnyExemptShell(shells, focalObj, focalOwner, focalIds):
    for i in range(len(shells)):
        if sourceMetaExempt(shells[i], focalObj, focalOwner, focalIds):
            return True
    return False

def focalExempt(mesh, focalObj, tag):
    if isAncestor(focalObj, mesh):
        return True
    owner = ownerOf(focalObj)
    if owner and ownerOf(mesh) == owner:
        return True
    o = mesh
    while o:
        if includes(tag.ignore, o.name) or includes(tag.ignore, get(get(o.userData.nx, "prop"),
                "id")) or includes(tag.ignore, get(get(o.userData.nx, "furniture"), "id")):
            return True
        o = o.parent
    focalIds = collectFocalOwnerIds(focalObj, owner, tag)
    u = mesh.userData or Obj()
    if allEntriesMatchFocal(u.nxSourceOwners, focalObj, owner, focalIds):
        return True
    if allEntriesMatchFocal(u.nxSourceTagIds, focalObj, owner, focalIds):
        return True
    shells = get(get(mesh.geometry, "userData"), "nxShells")
    if isinstance(shells, list) and len(shells) > 0:
        allExempt = True
        for i in range(len(shells)):
            if not sourceMetaExempt(shells[i], focalObj, owner, focalIds):
                allExempt = False
                break
        if allExempt:
            return True
    return False

# Convenience: scene audit plus one frame audit per camera. Returns merged report.
def auditWorld(root, cameras=undefined, opts=undefined):
    if cameras is undefined:
        cameras = []
    if opts is undefined:
        opts = Obj()
    assertClothesDraped(root, "auditWorld")
    scene = auditSceneSpatial(root, opts)
    frames = [auditFrameSpatial(root, camera, opts) for camera in cameras]
    violations = [*scene.violations, *js_flat([f.violations for f in frames])]
    counts = Obj()
    for i in range(len(violations)):
        c = violations[i].code
        counts[c] = (js_at(counts, c) or 0) + 1
    return Obj(ok=len(violations) == 0, violations=violations, counts=counts, scene=scene, frames=frames,
        stats=Obj(ms=round(scene.stats.ms + fold(frames, lambda s, f: s + f.stats.ms, 0), 2)))

# ── Safe Surface Placement Helpers (Re-Exported from edge_limits.js) ───────
from .edge_limits import (EDGE_LIMIT_DEFAULTS, EDGE_TARGETS, EDGE_PRESETS, EDGE_SUBCODES, resolveEdgeLimits,
    resolveSurface, placePropSafely, stackProp)
