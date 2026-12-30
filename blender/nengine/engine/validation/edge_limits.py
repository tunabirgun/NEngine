# SPDX-License-Identifier: MIT
# Translated from src/validation/edge_limits.js. Do not edit.
"""NEngine Object Edge Limits & Safe Surface Placement Engine (Pure CPU, Zero-GC)

Single source of truth for:
  - Edge/corner clearance constants, presets (`standard` / `strict` / `hard`), and canonical subcodes
  - Zero-GC flat typed-array surface edge cache & angle-aware corner extraction (with macro-fillet recovery)
  - Non-suppressing prop edge/overhang/CoM/self-tipping auditing across all 5 edge classes
  - Multi-tier stack ancestor overhang, CoM, composite tipping, and cycle auditing
  - Furniture-vs-floor/dais edge, overhang, and CoM auditing
  - Unified `resolveSurface`, `placePropSafely` (preset + sibling-aware), and `stackProp` (ancestor-aware)

Zero circular imports: depends ONLY on `./geometry.js`, `./spatial_tags.js`, and `../core/three.js`.
"""
import math
from ..js import (Error, Float32Array, Float64Array, Map, Obj, RangeError, Set, at, default, div, fields, fixed,
    freeze_data, get, has_own, irange, iround, is_finite, is_number, is_object, join, keys, length, map_with, max_,
    max_pair, merge, min_pair, nil, now as js_now, power, rem, reverse, same, slice_of, take, text, truthy, u32,
    undefined)
from ..core.three import THREE
from .geometry import (convexHull2D, polygonArea, polygonCentroid, pointInConvex, distPointPolygon, convexGap,
    inwardDistance)
from .spatial_tags import collectTags, localComOf

DEG = math.pi / 180
HALF_PI = math.pi * 0.5
EPS = 1e-6

def now():
    return js_now() if not False else js_now()

_invMat = THREE.Matrix4()
_relMat = THREE.Matrix4()

# ── Constants, Presets & Canonical Subcodes ─────────────────────────────────
EDGE_LIMIT_DEFAULTS = freeze_data(Obj(
# Existing spatial_audit.js defaults preserved verbatim
edgeFreeBase=0.080, edgeFreeFull=0.050, edgeUserBase=0.060, edgeUserFull=0.040, cornerL2=0.140, cornerL1=0.200, ledgeDepthMin=0.20, ledgeDepthMax=0.45, ledgeLipMin=0.040, ledgeLipFrac=0.15, ledgeLipFull=0.025, openSide=0.080, wallBackedProp=0.015, comFreeEdge=0.140, comCorner=0.200, gapIndependent=0.050, gapPaired=0.015, gapShelfRow=0.003, stackInsetNested=0.006, stackInsetBook=0.015, stackCantilever=0.025, grounding=0.002, stackContact=0.002, 
# Hardened edge/corner/CoM/stack/floor limits
edgeWallFull=0.002, edgeBoundedBase=0.004, edgeBoundedFull=0.002, ledgeComMin=0.055, ledgeComFrac=0.28, ledgeCornerL2Min=0.060, cornerFullL2=0.100, cornerMinTurnDeg=50, comUserEdge=0.065, comMinInside=0.005, stackComBaseMargin=0.004, furnitureFloorFreeBase=0.015, furnitureFloorFreeFull=0.005, furnitureFloorWallBase=0.002, furnitureFloorWallFull=0.000, furnitureFloorCom=0.050, minTipAngleDeg=0))

EDGE_TARGETS = freeze_data(Obj(edgeFreeBase=0.11, edgeUserBase=0.07, cornerL2=0.16, cornerL1=0.22, gapIndependent=0.07))

EDGE_PRESETS = freeze_data(Obj(standard=EDGE_LIMIT_DEFAULTS, strict=freeze_data(merge(EDGE_LIMIT_DEFAULTS,
    edgeFreeBase=0.100, edgeFreeFull=0.065, edgeUserBase=0.075, edgeUserFull=0.055, openSide=0.100,
    wallBackedProp=0.020, edgeWallFull=0.005, edgeBoundedBase=0.010, edgeBoundedFull=0.005, ledgeLipMin=0.050,
    ledgeLipFrac=0.18, ledgeLipFull=0.035, ledgeComMin=0.065, ledgeComFrac=0.32, ledgeCornerL2Min=0.075, cornerL2=0.165,
    cornerL1=0.230, cornerFullL2=0.120, cornerMinTurnDeg=50, comFreeEdge=0.165, comCorner=0.230, comUserEdge=0.085,
    comMinInside=0.010, stackComBaseMargin=0.010, furnitureFloorFreeBase=0.040, furnitureFloorFreeFull=0.020,
    furnitureFloorWallBase=0.003, furnitureFloorWallFull=0.002, furnitureFloorCom=0.080, minTipAngleDeg=12)),
    hard=freeze_data(merge(EDGE_LIMIT_DEFAULTS, edgeFreeBase=0.120, edgeFreeFull=0.080, edgeUserBase=0.090,
    edgeUserFull=0.070, openSide=0.120, wallBackedProp=0.025, edgeWallFull=0.010, edgeBoundedBase=0.015,
    edgeBoundedFull=0.010, ledgeLipMin=0.060, ledgeLipFrac=0.20, ledgeLipFull=0.045, ledgeComMin=0.075,
    ledgeComFrac=0.35, ledgeCornerL2Min=0.090, cornerL2=0.190, cornerL1=0.260, cornerFullL2=0.140, cornerMinTurnDeg=45,
    comFreeEdge=0.190, comCorner=0.260, comUserEdge=0.105, comMinInside=0.015, stackComBaseMargin=0.018,
    furnitureFloorFreeBase=0.070, furnitureFloorFreeFull=0.040, furnitureFloorWallBase=0.005,
    furnitureFloorWallFull=0.003, furnitureFloorCom=0.120, minTipAngleDeg=18))))

EDGE_SUBCODES = freeze_data(Obj(edge_base="edge_base", bounded_base="bounded_base", ledge_lip="ledge_lip",
    furniture_floor_edge="furniture_floor_edge", edge_overhang="edge_overhang", bounded_overhang="bounded_overhang",
    wall_overhang="wall_overhang", corner_overhang="corner_overhang", stack_ancestor_overhang="stack_ancestor_overhang",
    stack_ancestor_corner="stack_ancestor_corner", furniture_floor_overhang="furniture_floor_overhang",
    corner_l2="corner_l2", ledge_corner_l2="ledge_corner_l2", corner_l1="corner_l1", ledge_corner_l1="ledge_corner_l1",
    edge_com="edge_com", ledge_com="ledge_com", user_edge_com="user_edge_com", corner_com="corner_com",
    self_tipping="self_tipping", stack_ancestor_com="stack_ancestor_com",
    stack_ancestor_corner_com="stack_ancestor_corner_com", stack_composite_base_tip="stack_composite_base_tip",
    stack_composite_edge_com="stack_composite_edge_com", furniture_floor_com="furniture_floor_com",
    stack_cycle="stack_cycle"))

def resolveEdgeLimits(opts=undefined):
    """Resolves `{ edgePreset / preset, limits }` (or a bare preset string) into a complete
    merged limits record. Throws `RangeError` for unknown preset names.
    """
    if opts is undefined:
        opts = Obj()
    if nil(opts):
        return EDGE_LIMIT_DEFAULTS
    presetName = opts if isinstance(opts, str) else default(get(opts, "preset") if nil(get(opts,
        "edgePreset")) else get(opts, "edgePreset"), "standard")
    if not isinstance(presetName, str) or not has_own(EDGE_PRESETS, presetName):
        raise RangeError(f"resolveEdgeLimits: unknown edge preset \"{text(presetName)}\" (expected one of: {join(keys(EDGE_PRESETS), ", ")})")
    base = EDGE_PRESETS[presetName]
    if is_object(opts) and get(opts, "limits") and is_object(get(opts, "limits")):
        return merge(base, get(opts, "limits"))
    return base

# ── Internal Scalar Math Helpers ────────────────────────────────────────────
def round(x, d=undefined, *_):
    if d is undefined:
        d = 4
    f = power(10, d)
    return div(iround(x * f), f)

def clampUnit(x):
    return -1 if x < -1 else 1 if x > 1 else x

def uniformScale(e):
    det = e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2] * e[5])
    return got if truthy(got := math.cbrt(abs(det))) else 1

def isMatrixUpright(e):
    """Scale-invariant upright test: checks whether the normalized local +Y column of
    column-major 4x4 matrix `e` aligns with world +Y (immune to non-uniform scaling).
    """
    colY = math.hypot(e[4], e[5], e[6])
    if colY < 1e-12:
        return True
    return div(e[5], colY) > 1 - 1e-3

def applyXYZ(e, x, y, z):
    return [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13],
        e[2] * x + e[6] * y + e[10] * z + e[14]]

def applyXZ(e, x, y, z):
    return [e[0] * x + e[4] * y + e[8] * z + e[12], e[2] * x + e[6] * y + e[10] * z + e[14]]

def hullInsetEdge(hull, ax, az, nx, nz):
    best = math.inf
    for i in range(len(hull)):
        p = hull[i]
        d = (p[0] - ax) * nx + (p[1] - az) * nz
        if d < best:
            best = d
    return best

def pointInsetConvex(px, pz, hull):
    n = len(hull)
    if n == 0:
        return -math.inf
    if n == 1:
        return -math.hypot(px - hull[0][0], pz - hull[0][1])
    if n == 2:
        a = hull[0]
        b = hull[1]
        dx = b[0] - a[0]
        dz = b[1] - a[1]
        len2 = dx * dx + dz * dz
        t = max_pair(0, min_pair(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / len2)) if len2 > 1e-18 else 0
        return -math.hypot(px - a[0] - t * dx, pz - a[1] - t * dz)
    ccw = 1 if polygonArea(hull) >= 0 else -1
    best = math.inf
    for i in range(n):
        a = hull[i]
        b = hull[rem(i + 1, n)]
        dx = b[0] - a[0]
        dz = b[1] - a[1]
        len_ = math.hypot(dx, dz)
        if len_ < 1e-12:
            continue
        d = div(dx * (pz - a[1]) - dz * (px - a[0]), len_) * ccw
        if d < best:
            best = d
    return best

def makeTranslateFix(id, dirX, dirZ, dist):
    return Obj(action="translate", id=id, world=[round(dirX * dist), 0, round(dirZ * dist)])

def isOpenEdge(c):
    return c == "free" or c == "user_edge" or c == "open_side"

def isOpenCornerPair(prev, next_):
    return isOpenEdge(prev) and isOpenEdge(next_) and (prev == "free" or next_ == "free" or prev == "open_side"
        or next_ == "open_side")

# ── Edge Requirement Rules & Surface Cache ──────────────────────────────────
def edgeRequirements(cls, ledge, depthNorm, L=undefined, insetEdgeOverride=undefined):
    """Computes normalized (s = 1) base, full-overhang, and CoM inset requirements
    for one edge class on a surface or ledge.
    """
    if L is undefined:
        L = EDGE_LIMIT_DEFAULTS
    if insetEdgeOverride is undefined:
        insetEdgeOverride = None
    ledgeDepthMax = EDGE_LIMIT_DEFAULTS.ledgeDepthMax if nil(L.ledgeDepthMax) else L.ledgeDepthMax
    ledgeComMin = EDGE_LIMIT_DEFAULTS.ledgeComMin if nil(L.ledgeComMin) else L.ledgeComMin
    ledgeComFrac = EDGE_LIMIT_DEFAULTS.ledgeComFrac if nil(L.ledgeComFrac) else L.ledgeComFrac
    comMinInside = EDGE_LIMIT_DEFAULTS.comMinInside if nil(L.comMinInside) else L.comMinInside

    base = EDGE_LIMIT_DEFAULTS.edgeBoundedBase if nil(L.edgeBoundedBase) else L.edgeBoundedBase
    full = EDGE_LIMIT_DEFAULTS.edgeBoundedFull if nil(L.edgeBoundedFull) else L.edgeBoundedFull
    com = comMinInside

    if cls == "free":
        if ledge and depthNorm < ledgeDepthMax:
            base = max_pair(L.ledgeLipMin, L.ledgeLipFrac * depthNorm)
            full = L.ledgeLipFull
            com = max_pair(ledgeComMin, ledgeComFrac * depthNorm)
        else:
            base = L.edgeFreeBase
            full = L.edgeFreeFull
            com = min_pair(L.comFreeEdge, max_pair(ledgeComMin, ledgeComFrac * depthNorm)) if ledge else L.comFreeEdge
        if not nil(insetEdgeOverride):
            base = max_pair(base, insetEdgeOverride)
    elif cls == "user_edge":
        base = L.edgeUserBase
        full = L.edgeUserFull
        com = EDGE_LIMIT_DEFAULTS.comUserEdge if nil(L.comUserEdge) else L.comUserEdge
        if not nil(insetEdgeOverride):
            base = max_pair(base, insetEdgeOverride)
    elif cls == "open_side":
        base = L.openSide
        full = L.edgeFreeFull
        com = min_pair(L.comFreeEdge, max_pair(ledgeComMin, ledgeComFrac * depthNorm)) if ledge else L.comFreeEdge
        if not nil(insetEdgeOverride):
            base = max_pair(base, insetEdgeOverride)
    elif cls == "wall_backed":
        base = L.wallBackedProp
        full = EDGE_LIMIT_DEFAULTS.edgeWallFull if nil(L.edgeWallFull) else L.edgeWallFull
        com = comMinInside

    return Obj(base=base, full=full, com=com)

def buildCornerRecord(index, px, pz, naX, naZ, nbX, nbZ, turnAngle, dMin, s, L, ledge, virtual):
    bisX = naX + nbX
    bisZ = naZ + nbZ
    bisLen = got if truthy(got := math.hypot(bisX, bisZ)) else 1
    awayX = bisX / bisLen
    awayZ = bisZ / bisLen

    kAngle = 1 / (math.sqrt(2) * max_pair(0.1, math.cos(turnAngle * 0.5))) if turnAngle > HALF_PI else 1

    cornerL2 = EDGE_LIMIT_DEFAULTS.cornerL2 if nil(L.cornerL2) else L.cornerL2
    cornerL1 = EDGE_LIMIT_DEFAULTS.cornerL1 if nil(L.cornerL1) else L.cornerL1
    cornerFullL2 = EDGE_LIMIT_DEFAULTS.cornerFullL2 if nil(L.cornerFullL2) else L.cornerFullL2
    comCorner = EDGE_LIMIT_DEFAULTS.comCorner if nil(L.comCorner) else L.comCorner

    needL2 = needL1 = needFullL2 = needCom = undefined
    if ledge:
        ledgeCornerL2Min = EDGE_LIMIT_DEFAULTS.ledgeCornerL2Min if nil(L.ledgeCornerL2Min) else L.ledgeCornerL2Min
        rL = min_pair(cornerL2, max_pair(ledgeCornerL2Min, 0.35 * dMin))
        ratio = rL / cornerL2 if cornerL2 > 1e-9 else 1
        needL2 = rL * kAngle * s
        needL1 = cornerL1 * ratio * kAngle * s
        needFullL2 = min_pair(rL, cornerFullL2 * ratio) * kAngle * s
        needCom = max_pair(rL, comCorner * ratio) * kAngle * s
    else:
        needL2 = cornerL2 * kAngle * s
        needL1 = cornerL1 * kAngle * s
        needFullL2 = cornerFullL2 * kAngle * s
        needCom = comCorner * kAngle * s

    return Obj(index=index, virtual=virtual, px=px, pz=pz, point=[px, pz], naX=naX, naZ=naZ, nbX=nbX, nbZ=nbZ,
        awayX=awayX, awayZ=awayZ, turnAngle=turnAngle, kAngle=kAngle, dMin=dMin, needL2=needL2, needL1=needL1,
        needFullL2=needFullL2, needCom=needCom)

def extractSurfaceCorners(poly, classes, s=undefined, L=undefined, ledge=False):
    """Angle-aware open-corner extraction with macro-fillet recovery.
    - Vertices with exterior turn < `L.cornerMinTurnDeg` are NOT treated as sharp corners
      (so 8/12/16/24-gon circular/oval tables emit zero spurious corner violations).
    - Contiguous runs of short open chords (`len < 0.12 * s`, `turn < minTurn`) flanked by
      straight open edges (`len >= 0.18 * s`) whose cumulative turn `>= minTurn` within arc
      length `<= 0.22 * s` recover one virtual sharp corner at the straight-line intersection.
    """
    if s is undefined:
        s = 1
    if L is undefined:
        L = EDGE_LIMIT_DEFAULTS
    n = len(poly)
    if n < 3:
        return []

    nx = Float64Array(n)
    nz = Float64Array(n)
    len_ = Float64Array(n)
    depthNorm = Float64Array(n)
    turnAt = Float64Array(n)

    for i in range(n):
        a = poly[i]
        b = poly[rem(i + 1, n)]
        dx = b[0] - a[0]
        dz = b[1] - a[1]
        l = got if truthy(got := math.hypot(dx, dz)) else 1
        inx = -dz / l
        inz = dx / l
        nx[i] = inx
        nz[i] = inz
        len_[i] = l

        maxD = 0
        for k in range(n):
            d = (poly[k][0] - a[0]) * inx + (poly[k][1] - a[1]) * inz
            if d > maxD:
                maxD = d
        depthNorm[i] = maxD / (s or 1)

    for i in range(n):
        prev = rem(i + n - 1, n)
        turnAt[i] = math.acos(clampUnit(nx[prev] * nx[i] + nz[prev] * nz[i]))

    minTurnRad = (EDGE_LIMIT_DEFAULTS.cornerMinTurnDeg if nil(L.cornerMinTurnDeg) else L.cornerMinTurnDeg) * DEG
    corners = []

    # 1. Real sharp open vertices
    for i in range(n):
        prev = rem(i + n - 1, n)
        if not isOpenCornerPair(classes[prev], classes[i]):
            continue
        turn = turnAt[i]
        if turn < minTurnRad - EPS:
            continue
        cross = nx[prev] * nz[i] - nz[prev] * nx[i]
        if cross <= 1e-6:
            continue
        dMin = min_pair(depthNorm[prev], depthNorm[i])
        corners.append(buildCornerRecord(i, poly[i][0], poly[i][1], nx[prev], nz[prev], nx[i], nz[i], turn, dMin, s, L,
            ledge, False))

    # 2. Macro-fillet recovery (filleted/beveled corners flanked by straight open edges)
    shortMax = 0.12 * s
    straightMin = 0.18 * s
    arcMax = 0.22 * s + 1e-9

    for eStart in range(n):
        if len_[eStart] < straightMin or not isOpenEdge(classes[eStart]):
            continue
        cur = rem(eStart + 1, n)
        if turnAt[cur] >= minTurnRad - EPS:
            continue
        shortCount = 0
        arcLen = 0
        smooth = True
        while cur != eStart and len_[cur] < shortMax and isOpenEdge(classes[cur]):
            shortCount += 1
            arcLen += len_[cur]
            next_ = rem(cur + 1, n)
            if turnAt[next_] >= minTurnRad - EPS:
                smooth = False
                break
            cur = next_
        if not smooth or shortCount == 0 or cur == eStart:
            continue
        eEnd = cur
        if len_[eEnd] < straightMin or arcLen > arcMax:
            continue
        if not isOpenCornerPair(classes[eStart], classes[eEnd]):
            continue

        cross = nx[eStart] * nz[eEnd] - nz[eStart] * nx[eEnd]
        if cross <= 1e-6:
            continue
        turnTotal = math.acos(clampUnit(nx[eStart] * nx[eEnd] + nz[eStart] * nz[eEnd]))
        if turnTotal < minTurnRad - EPS:
            continue

        pA0 = poly[eStart]
        pA1 = poly[rem(eStart + 1, n)]
        pB0 = poly[eEnd]
        pB1 = poly[rem(eEnd + 1, n)]
        dxA = pA1[0] - pA0[0]
        dzA = pA1[1] - pA0[1]
        dxB = pB1[0] - pB0[0]
        dzB = pB1[1] - pB0[1]
        denom = dxA * dzB - dzA * dxB
        if abs(denom) < 1e-12:
            continue

        t = div((pB0[0] - pA1[0]) * dzB - (pB0[1] - pA1[1]) * dxB, denom)
        vx = pA1[0] + t * dxA
        vz = pA1[1] + t * dzA
        if not is_finite(vx) or not is_finite(vz):
            continue

        dMin = min_pair(depthNorm[eStart], depthNorm[eEnd])
        corners.append(buildCornerRecord(eEnd, vx, vz, nx[eStart], nz[eStart], nx[eEnd], nz[eEnd], turnTotal, dMin, s,
            L, ledge, True))

    return corners

def prepareSurfaceEdges(surf, L=undefined):
    """Precomputes flat Float64Array edge geometry & angle-aware corner records for one surface."""
    if L is undefined:
        L = EDGE_LIMIT_DEFAULTS
    poly = surf.poly
    classes = surf.classes
    s = surf.s or 1
    n = len(poly)
    ledge = surf.type == "shelf" or surf.type == "ledge"

    ax = Float64Array(n)
    az = Float64Array(n)
    bx = Float64Array(n)
    bz = Float64Array(n)
    nx = Float64Array(n)
    nz = Float64Array(n)
    len_ = Float64Array(n)
    depthNorm = Float64Array(n)
    needBase = Float64Array(n)
    needFull = Float64Array(n)
    needCom = Float64Array(n)

    for i in range(n):
        a = poly[i]
        b = poly[rem(i + 1, n)]
        dx = b[0] - a[0]
        dz = b[1] - a[1]
        l = got if truthy(got := math.hypot(dx, dz)) else 1
        inx = -dz / l
        inz = dx / l

        ax[i] = a[0]
        az[i] = a[1]
        bx[i] = b[0]
        bz[i] = b[1]
        nx[i] = inx
        nz[i] = inz
        len_[i] = l

        maxD = 0
        for k in range(n):
            d = (poly[k][0] - a[0]) * inx + (poly[k][1] - a[1]) * inz
            if d > maxD:
                maxD = d
        dn = maxD / s
        depthNorm[i] = dn

        req = edgeRequirements(classes[i], ledge, dn, L)
        needBase[i] = req.base * s
        needFull[i] = req.full * s
        needCom[i] = req.com * s

    corners = extractSurfaceCorners(poly, classes, s, L, ledge)

    return Obj(id=surf.id, type=surf.type, s=s, topY=surf.topY, ledge=ledge, n=n, poly=poly, classes=classes, ax=ax,
        az=az, bx=bx, bz=bz, nx=nx, nz=nz, len=len_, depthNorm=depthNorm, needBase=needBase, needFull=needFull,
        needCom=needCom, corners=corners)

# ── Core Auditors (Zero Heap Allocations on Passing Edges & Corners) ────────
def auditPropEdges(report, prop, surfCache, L=undefined):
    """Audits one resting prop against all edges and open corners of `surfCache`,
    plus static self-tipping equilibrium and height-aware CoM tipping setback.
    Never suppresses `OVERHANG_BREACH` or `COM_UNSTABLE` behind `EDGE_PERCHED` or `CORNER_EXCLUDED`.
    """
    if L is undefined:
        L = EDGE_LIMIT_DEFAULTS
    s = surfCache.s
    n = surfCache.n
    ax = surfCache.ax
    az = surfCache.az
    nx = surfCache.nx
    nz = surfCache.nz
    depthNorm = surfCache.depthNorm
    needBaseArr = surfCache.needBase
    needFullArr = surfCache.needFull
    needComArr = surfCache.needCom
    classes = surfCache.classes
    ledge = surfCache.ledge
    ledgeDepthMax = EDGE_LIMIT_DEFAULTS.ledgeDepthMax if nil(L.ledgeDepthMax) else L.ledgeDepthMax

    baseHull = prop.baseHull
    fullHull = prop.fullHull
    comX = prop.com[0]
    comZ = prop.com[1]
    minTipDeg = default(L.minTipAngleDeg, 0)
    tipTan = math.tan(minTipDeg * DEG) if minTipDeg > 0 else 0
    hCom = max_pair(0, ((prop.bottomY + prop.topY) * 0.5 if nil(prop.comY) else prop.comY)
        - surfCache.topY) if tipTan > 0 else 0
    tipSetback = hCom * tipTan if tipTan > 0 else 0

    for i in irange(n):
        axi = ax[i]
        azi = az[i]
        nxi = nx[i]
        nzi = nz[i]
        cls = classes[i]

        base = hullInsetEdge(baseHull, axi, azi, nxi, nzi)
        needBase = needBaseArr[i]
        if base < needBase - EPS:
            subcode = EDGE_SUBCODES.bounded_base if cls == "bounded" else EDGE_SUBCODES.ledge_lip if ledge and cls == "free" and depthNorm[i] < ledgeDepthMax else EDGE_SUBCODES.edge_base
            report.add("EDGE_PERCHED", Obj(subcode=subcode, ids=[prop.id], surfaceId=surfCache.id, edge=i,
                edgeClass=cls, measured=round(base), required=round(needBase),
                message=f"{text(prop.id)} base sits {text(round(base * 1000, 1))} mm from the {text(cls)} edge of {text(surfCache.id)}; {text(round(needBase * 1000, 1))} mm required",
                suggestedFix=makeTranslateFix(prop.id, nxi, nzi, needBase - base + 0.02 * s)))

        full = hullInsetEdge(fullHull, axi, azi, nxi, nzi)
        needFull = needFullArr[i]
        if full < needFull - EPS:
            subcode = EDGE_SUBCODES.bounded_overhang if cls == "bounded" else EDGE_SUBCODES.wall_overhang if cls == "wall_backed" else EDGE_SUBCODES.edge_overhang
            report.add("OVERHANG_BREACH", Obj(subcode=subcode, ids=[prop.id], surfaceId=surfCache.id, edge=i,
                edgeClass=cls, measured=round(full), required=round(needFull),
                message=f"{text(prop.id)} overhang reaches {text(round(full * 1000, 1))} mm from the {text(cls)} edge of {text(surfCache.id)}; {text(round(needFull * 1000, 1))} mm required",
                suggestedFix=makeTranslateFix(prop.id, nxi, nzi, needFull - full + 0.02 * s)))

        comDist = (comX - axi) * nxi + (comZ - azi) * nzi
        needCom = needComArr[i]
        if tipSetback > 0 and (cls == "free" or cls == "open_side") and tipSetback > needCom:
            needCom = tipSetback
        if comDist < needCom - EPS:
            subcode = EDGE_SUBCODES.user_edge_com if cls == "user_edge" else EDGE_SUBCODES.ledge_com if ledge and (cls == "free"
                or cls == "open_side") else EDGE_SUBCODES.edge_com
            report.add("COM_UNSTABLE", Obj(subcode=subcode, ids=[prop.id], surfaceId=surfCache.id, edge=i,
                edgeClass=cls, measured=round(comDist), required=round(needCom),
                message=f"{text(prop.id)} centre of mass is {text(round(comDist * 1000, 1))} mm from the {text(cls)} edge of {text(surfCache.id)}; {text(round(needCom * 1000, 1))} mm required",
                suggestedFix=makeTranslateFix(prop.id, nxi, nzi, needCom - comDist + 0.02 * s)))

    # Static self-tipping equilibrium: projected 3D CoM must lie inside the contact base polygon
    selfInset = pointInsetConvex(comX, comZ, baseHull)
    if selfInset < -EPS:
        bc = polygonCentroid(baseHull)
        report.add("COM_UNSTABLE", Obj(subcode=EDGE_SUBCODES.self_tipping, ids=[prop.id], surfaceId=surfCache.id,
            measured=round(selfInset), required=0,
            message=f"{text(prop.id)} centre of mass projects {text(round(-selfInset * 1000, 1))} mm outside its own base footprint (self-tipping)",
            suggestedFix=Obj(action="recenterCom", id=prop.id, world=[round(bc[0] - comX), 0, round(bc[1] - comZ)])))

    # Angle-aware open corners (real + recovered macro-fillet virtual corners)
    corners = surfCache.corners
    cCount = len(corners)
    for ci in range(cCount):
        cn = corners[ci]
        l2 = distPointPolygon(cn.point, baseHull)
        if l2 < cn.needL2 - EPS:
            report.add("CORNER_EXCLUDED", Obj(subcode=EDGE_SUBCODES.ledge_corner_l2 if ledge
                else EDGE_SUBCODES.corner_l2, ids=[prop.id], surfaceId=surfCache.id, corner=cn.index,
                virtualCorner=cn.virtual, measured=round(l2), required=round(cn.needL2),
                message=f"{text(prop.id)} is {text(round(l2 * 1000, 1))} mm from an open corner of {text(surfCache.id)}; {text(round(cn.needL2 * 1000, 1))} mm required",
                suggestedFix=makeTranslateFix(prop.id, cn.awayX, cn.awayZ, cn.needL2 - l2 + 0.02 * s)))
        else:
            l1 = math.inf
            for k in range(len(baseHull)):
                v = baseHull[k]
                dx = v[0] - cn.px
                dz = v[1] - cn.pz
                dA = dx * cn.naX + dz * cn.naZ
                dB = dx * cn.nbX + dz * cn.nbZ
                val = (dA if dA > 0 else 0) + (dB if dB > 0 else 0)
                if val < l1:
                    l1 = val
            if l1 < cn.needL1 - EPS:
                report.add("CORNER_CHAMFER_BREACH", Obj(subcode=EDGE_SUBCODES.ledge_corner_l1 if ledge
                    else EDGE_SUBCODES.corner_l1, ids=[prop.id], surfaceId=surfCache.id, corner=cn.index,
                    virtualCorner=cn.virtual, measured=round(l1), required=round(cn.needL1),
                    message=f"{text(prop.id)} hugs an open corner of {text(surfCache.id)}: edge distances sum to {text(round(l1 * 1000, 1))} mm; {text(round(cn.needL1 * 1000, 1))} mm required",
                    suggestedFix=makeTranslateFix(prop.id, cn.awayX, cn.awayZ, (cn.needL1 - l1) * 0.71 + 0.02 * s)))

        fullL2 = distPointPolygon(cn.point, fullHull)
        if fullL2 < cn.needFullL2 - EPS:
            report.add("OVERHANG_BREACH", Obj(subcode=EDGE_SUBCODES.corner_overhang, ids=[prop.id],
                surfaceId=surfCache.id, corner=cn.index, virtualCorner=cn.virtual, measured=round(fullL2),
                required=round(cn.needFullL2),
                message=f"{text(prop.id)} overhang reaches {text(round(fullL2 * 1000, 1))} mm from an open corner of {text(surfCache.id)}; {text(round(cn.needFullL2 * 1000, 1))} mm required",
                suggestedFix=makeTranslateFix(prop.id, cn.awayX, cn.awayZ, cn.needFullL2 - fullL2 + 0.02 * s)))

        comCorner = math.hypot(comX - cn.px, comZ - cn.pz)
        if comCorner < cn.needCom - EPS:
            report.add("COM_UNSTABLE", Obj(subcode=EDGE_SUBCODES.corner_com, ids=[prop.id], surfaceId=surfCache.id,
                corner=cn.index, virtualCorner=cn.virtual, measured=round(comCorner), required=round(cn.needCom),
                message=f"{text(prop.id)} centre of mass is {text(round(comCorner * 1000, 1))} mm from an open corner of {text(surfCache.id)}; {text(round(cn.needCom * 1000, 1))} mm required",
                suggestedFix=makeTranslateFix(prop.id, cn.awayX, cn.awayZ, cn.needCom - comCorner + 0.02 * s)))

def estimatePropMass(prop):
    if is_finite(get(prop.tag, "mass")) and prop.tag.mass > 0:
        return prop.tag.mass
    area = abs(polygonArea(prop.fullHull))
    height = max_pair(0.005 * (prop.s or 1), default(prop.topY, 0) - default(prop.bottomY, 0))
    return max_pair(1e-6, area * height)

def auditStackAncestorEdges(report, props, surfCacheById, L=undefined):
    """Walks stacked prop chains to detect cycles and enforce root ancestor surface overhang,
    CoM, open-corner, and composite stack static equilibrium limits.
    """
    if L is undefined:
        L = EDGE_LIMIT_DEFAULTS
    nProps = len(props)
    if nProps == 0:
        return

    propById = None
    stackGroups = Map()
    cyclicReported = Set()
    minTipDeg = default(L.minTipAngleDeg, 0)
    tipTan = math.tan(minTipDeg * DEG) if minTipDeg > 0 else 0

    for pi in range(nProps):
        p = props[pi]
        if p.tag.held or p.tag.mounted:
            continue
        parent = p.stackParent
        if not parent and p.tag.stackParentId:
            if not propById:
                propById = Map()
                for k in range(nProps):
                    propById.set(props[k].id, props[k])
            parent = propById.get(p.tag.stackParentId) or None
        if not parent:
            continue

        # Walk up ancestor stack chain with cycle detection
        cur = parent
        steps = 0
        cycle = False
        visited = Set([p])
        while cur and steps <= nProps:
            if visited.has(cur):
                cycle = True
                break
            visited.add(cur)
            steps += 1
            next_ = cur.stackParent
            if not next_ and cur.tag.stackParentId:
                if not propById:
                    propById = Map()
                    for k in range(nProps):
                        propById.set(props[k].id, props[k])
                next_ = propById.get(cur.tag.stackParentId) or None
            if not next_:
                break
            cur = next_
        if cycle or steps > nProps:
            if not cyclicReported.has(p.id):
                cyclicReported.add(p.id)
                report.add("UNSUPPORTED_LEVITATION", Obj(subcode=EDGE_SUBCODES.stack_cycle, ids=[p.id,
                    cur.id if cur else p.id], measured=steps, required=0,
                    message=f"{text(p.id)} participates in a cyclic stackParentId chain",
                    suggestedFix=Obj(action="breakStackCycle", id=p.id)))
            continue

        rootProp = cur
        group = stackGroups.get(rootProp.id)
        if not group:
            group = Obj(root=rootProp, members=[rootProp])
            stackGroups.set(rootProp.id, group)
        group.members.append(p)

        rootSurf = get(rootProp.support, "surf")
        surfCache = surfCacheById.get(rootSurf.id) if rootSurf else None
        if not surfCache:
            continue

        s = surfCache.s
        n = surfCache.n
        ax = surfCache.ax
        az = surfCache.az
        nx = surfCache.nx
        nz = surfCache.nz
        classes = surfCache.classes
        needFullArr = surfCache.needFull
        needComArr = surfCache.needCom
        fullHull = p.fullHull
        comX = p.com[0]
        comZ = p.com[1]
        hCom = max_pair(0, ((p.bottomY + p.topY) * 0.5 if nil(p.comY) else p.comY)
            - surfCache.topY) if tipTan > 0 else 0
        tipSetback = hCom * tipTan if tipTan > 0 else 0

        for i in irange(n):
            axi = ax[i]
            azi = az[i]
            nxi = nx[i]
            nzi = nz[i]
            cls = classes[i]

            full = hullInsetEdge(fullHull, axi, azi, nxi, nzi)
            needFull = needFullArr[i]
            if full < needFull - EPS:
                report.add("OVERHANG_BREACH", Obj(subcode=EDGE_SUBCODES.stack_ancestor_overhang, ids=[p.id,
                    rootProp.id], surfaceId=surfCache.id, edge=i, edgeClass=cls, measured=round(full),
                    required=round(needFull),
                    message=f"stacked {text(p.id)} overhangs within {text(round(full * 1000, 1))} mm of the {text(cls)} edge of ancestor surface {text(surfCache.id)}; {text(round(needFull * 1000, 1))} mm required",
                    suggestedFix=makeTranslateFix(p.id, nxi, nzi, needFull - full + 0.02 * s)))

            comDist = (comX - axi) * nxi + (comZ - azi) * nzi
            needCom = needComArr[i]
            if tipSetback > 0 and (cls == "free" or cls == "open_side") and tipSetback > needCom:
                needCom = tipSetback
            if comDist < needCom - EPS:
                report.add("COM_UNSTABLE", Obj(subcode=EDGE_SUBCODES.stack_ancestor_com, ids=[p.id, rootProp.id],
                    surfaceId=surfCache.id, edge=i, edgeClass=cls, measured=round(comDist), required=round(needCom),
                    message=f"stacked {text(p.id)} centre of mass sits {text(round(comDist * 1000, 1))} mm from the {text(cls)} edge of ancestor surface {text(surfCache.id)}; {text(round(needCom * 1000, 1))} mm required",
                    suggestedFix=makeTranslateFix(p.id, nxi, nzi, needCom - comDist + 0.02 * s)))

        corners = surfCache.corners
        for ci in range(len(corners)):
            cn = corners[ci]
            fullL2 = distPointPolygon(cn.point, fullHull)
            if fullL2 < cn.needFullL2 - EPS:
                report.add("OVERHANG_BREACH", Obj(subcode=EDGE_SUBCODES.stack_ancestor_corner, ids=[p.id, rootProp.id],
                    surfaceId=surfCache.id, corner=cn.index, virtualCorner=cn.virtual, measured=round(fullL2),
                    required=round(cn.needFullL2),
                    message=f"stacked {text(p.id)} overhangs within {text(round(fullL2 * 1000, 1))} mm of an open corner of ancestor surface {text(surfCache.id)}; {text(round(cn.needFullL2 * 1000, 1))} mm required",
                    suggestedFix=makeTranslateFix(p.id, cn.awayX, cn.awayZ, cn.needFullL2 - fullL2 + 0.02 * s)))

            comCorner = math.hypot(comX - cn.px, comZ - cn.pz)
            if comCorner < cn.needCom - EPS:
                report.add("COM_UNSTABLE", Obj(subcode=EDGE_SUBCODES.stack_ancestor_corner_com, ids=[p.id, rootProp.id],
                    surfaceId=surfCache.id, corner=cn.index, virtualCorner=cn.virtual, measured=round(comCorner),
                    required=round(cn.needCom),
                    message=f"stacked {text(p.id)} centre of mass sits {text(round(comCorner * 1000, 1))} mm from an open corner of ancestor surface {text(surfCache.id)}; {text(round(cn.needCom * 1000, 1))} mm required",
                    suggestedFix=makeTranslateFix(p.id, cn.awayX, cn.awayZ, cn.needCom - comCorner + 0.02 * s)))

    # Composite stack CoM checks per stack root
    stackBaseMargin = EDGE_LIMIT_DEFAULTS.stackComBaseMargin if nil(L.stackComBaseMargin) else L.stackComBaseMargin
    for item in stackGroups.values():
        rootProp, members = item.root, item.members
        if len(members) < 2:
            continue
        totalMass = 0
        sumX = 0
        sumY = 0
        sumZ = 0
        for i in range(len(members)):
            m = members[i]
            w = estimatePropMass(m)
            totalMass += w
            sumX += m.com[0] * w
            sumY += ((m.bottomY + m.topY) * 0.5 if nil(m.comY) else m.comY) * w
            sumZ += m.com[1] * w
        if totalMass <= 0:
            continue
        compX = div(sumX, totalMass)
        compY = div(sumY, totalMass)
        compZ = div(sumZ, totalMass)

        rootSurf = get(rootProp.support, "surf")
        surfCache = surfCacheById.get(rootSurf.id) if rootSurf else None
        memberIds = [m.id for m in members]

        # 1. Composite CoM must sit inside root prop's contact base with safety margin
        baseInset = pointInsetConvex(compX, compZ, rootProp.baseHull)
        needBase = stackBaseMargin * rootProp.s
        if baseInset < needBase - EPS:
            bc = polygonCentroid(rootProp.baseHull)
            report.add("COM_UNSTABLE", Obj(subcode=EDGE_SUBCODES.stack_composite_base_tip, ids=memberIds,
                surfaceId=default(get(surfCache, "id"), None), measured=round(baseInset), required=round(needBase),
                message=f"composite stack on {text(rootProp.id)} places combined CoM {text(round(baseInset * 1000, 1))} mm inside base footprint; {text(round(needBase * 1000, 1))} mm required",
                suggestedFix=Obj(action="recenterStack", id=rootProp.id, world=[round(bc[0] - compX), 0,
                round(bc[1] - compZ)])))

        # 2. Composite CoM against ancestor surface edges
        if surfCache:
            s = surfCache.s
            n = surfCache.n
            ax = surfCache.ax
            az = surfCache.az
            nx = surfCache.nx
            nz = surfCache.nz
            classes = surfCache.classes
            needComArr = surfCache.needCom
            tipSetback = max_pair(0, compY - surfCache.topY) * tipTan if tipTan > 0 else 0

            for i in irange(n):
                cls = classes[i]
                comDist = (compX - ax[i]) * nx[i] + (compZ - az[i]) * nz[i]
                needCom = needComArr[i]
                if tipSetback > 0 and (cls == "free" or cls == "open_side") and tipSetback > needCom:
                    needCom = tipSetback
                if comDist < needCom - EPS:
                    report.add("COM_UNSTABLE", Obj(subcode=EDGE_SUBCODES.stack_composite_edge_com, ids=memberIds,
                        surfaceId=surfCache.id, edge=i, edgeClass=cls, measured=round(comDist), required=round(needCom),
                        message=f"composite stack on {text(rootProp.id)} places combined CoM {text(round(comDist * 1000, 1))} mm from the {text(cls)} edge of {text(surfCache.id)}; {text(round(needCom * 1000, 1))} mm required",
                        suggestedFix=makeTranslateFix(rootProp.id, nx[i], nz[i], needCom - comDist + 0.02 * s)))

def auditFurnitureFloorEdges(report, furniture, floors, floorCacheById, L=undefined, opts=undefined):
    """Audits grounded furniture footprints, ground-contact bases, and CoM against floor/dais edges.
    Catches furniture perched on, overhanging, or pushed >50% off a floor or raised dais.
    """
    if L is undefined:
        L = EDGE_LIMIT_DEFAULTS
    if opts is undefined:
        opts = Obj()
    if not truthy(floors) or len(floors) == 0 or not truthy(furniture) or len(furniture) == 0:
        return

    freeBase = EDGE_LIMIT_DEFAULTS.furnitureFloorFreeBase if nil(L.furnitureFloorFreeBase) else L.furnitureFloorFreeBase
    freeFull = EDGE_LIMIT_DEFAULTS.furnitureFloorFreeFull if nil(L.furnitureFloorFreeFull) else L.furnitureFloorFreeFull
    wallBase = EDGE_LIMIT_DEFAULTS.furnitureFloorWallBase if nil(L.furnitureFloorWallBase) else L.furnitureFloorWallBase
    wallFull = EDGE_LIMIT_DEFAULTS.furnitureFloorWallFull if nil(L.furnitureFloorWallFull) else L.furnitureFloorWallFull
    floorCom = EDGE_LIMIT_DEFAULTS.furnitureFloorCom if nil(L.furnitureFloorCom) else L.furnitureFloorCom
    comMinInside = EDGE_LIMIT_DEFAULTS.comMinInside if nil(L.comMinInside) else L.comMinInside

    for fi in range(len(furniture)):
        f = furniture[fi]
        if not f.tag.grounded:
            continue

        centroid = polygonCentroid(f.hull)
        floor = None

        # Pass 1: closest floor containing furniture centroid
        for k in range(len(floors)):
            s_2 = floors[k]
            if pointInConvex(centroid, s_2.poly, 1e-9):
                if not floor or abs(f.y0 - s_2.topY) < abs(f.y0 - floor.topY):
                    floor = s_2

        # Pass 2: if centroid is outside all floors (e.g. pushed >50% off a raised dais),
        # match closest overlapping floor within vertical grounding band (skip door frames)
        if not floor and f.tag.kind != "door":
            band = 0.05 * (f.s or 1)
            for k in range(len(floors)):
                s_2 = floors[k]
                if abs(f.y0 - s_2.topY) > band:
                    continue
                if convexGap(f.hull, s_2.poly) < 0:
                    if not floor or abs(f.y0 - s_2.topY) < abs(f.y0 - floor.topY):
                        floor = s_2

        if not floor:
            continue

        flCache = undefined if nil(floorCacheById) else floorCacheById.get(floor.id)
        if not flCache:
            flCache = prepareSurfaceEdges(floor, L)
            if floorCacheById:
                floorCacheById.set(floor.id, flCache)

        # Build ground-contact baseHull from solids touching the floor band
        groundBand = f.y0 + 0.05 * (f.s or 1)
        basePts = []
        for si in range(length(f.solids)):
            sol = f.solids[si]
            if sol.minY <= groundBand and truthy(sol.hull):
                for k in range(length(sol.hull)):
                    basePts.append(sol.hull[k])
        baseHull = convexHull2D(basePts) if len(basePts) >= 3 else f.hull
        fullHull = f.hull
        own = f.tag.com
        com = applyXZ(f.obj.matrixWorld.elements, own[0], own[1] if len(own) == 3 else 0,
            own[len(own) - 1]) if truthy(own) else centroid
        comX = com[0]
        comZ = com[1]

        s = flCache.s
        n = flCache.n
        ax = flCache.ax
        az = flCache.az
        nx = flCache.nx
        nz = flCache.nz
        classes = flCache.classes

        for i in irange(n):
            axi = ax[i]
            azi = az[i]
            nxi = nx[i]
            nzi = nz[i]
            cls = classes[i]
            bounded = cls == "wall_backed" or cls == "bounded"

            needBase = (wallBase if bounded else freeBase) * s
            needFull = (wallFull if bounded else freeFull) * s
            needCom = (comMinInside if bounded else floorCom) * s

            base = hullInsetEdge(baseHull, axi, azi, nxi, nzi)
            if base < needBase - EPS:
                report.add("EDGE_PERCHED", Obj(subcode=EDGE_SUBCODES.furniture_floor_edge, ids=[f.id],
                    surfaceId=flCache.id, edge=i, edgeClass=cls, measured=round(base), required=round(needBase),
                    message=f"furniture {text(f.id)} base sits {text(round(base * 1000, 1))} mm from the {text(cls)} edge of floor {text(flCache.id)}; {text(round(needBase * 1000, 1))} mm required",
                    suggestedFix=makeTranslateFix(f.id, nxi, nzi, needBase - base + 0.02 * s)))

            full = hullInsetEdge(fullHull, axi, azi, nxi, nzi)
            if full < needFull - EPS:
                report.add("OVERHANG_BREACH", Obj(subcode=EDGE_SUBCODES.furniture_floor_overhang, ids=[f.id],
                    surfaceId=flCache.id, edge=i, edgeClass=cls, measured=round(full), required=round(needFull),
                    message=f"furniture {text(f.id)} overhangs within {text(round(full * 1000, 1))} mm of the {text(cls)} edge of floor {text(flCache.id)}; {text(round(needFull * 1000, 1))} mm required",
                    suggestedFix=makeTranslateFix(f.id, nxi, nzi, needFull - full + 0.02 * s)))

            comDist = (comX - axi) * nxi + (comZ - azi) * nzi
            if comDist < needCom - EPS:
                report.add("COM_UNSTABLE", Obj(subcode=EDGE_SUBCODES.furniture_floor_com, ids=[f.id],
                    surfaceId=flCache.id, edge=i, edgeClass=cls, measured=round(comDist), required=round(needCom),
                    message=f"furniture {text(f.id)} centre of mass sits {text(round(comDist * 1000, 1))} mm from the {text(cls)} edge of floor {text(flCache.id)}; {text(round(needCom * 1000, 1))} mm required",
                    suggestedFix=makeTranslateFix(f.id, nxi, nzi, needCom - comDist + 0.02 * s)))

# ── Standalone Pure-CPU Edge-Only Audit Entrypoint ──────────────────────────
def resolveWorldTris(rec):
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
    return out

def resolveStandaloneSurfaces(tags):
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
            classes = [at(tag.classes, rem(2 * n - 2 - j, n)) for j, _ in enumerate(classes)]
        s = uniformScale(e)
        cx = 0
        cz = 0
        for i in range(length(tag.polygon)):
            cx += tag.polygon[i][0]
            cz += tag.polygon[i][1]
        cx = div(cx, length(tag.polygon))
        cz = div(cz, length(tag.polygon))
        out[idx] = Obj(idx=idx, id=tag.id, type=tag.type, obj=obj, tag=tag, poly=poly, classes=classes, s=s,
            topY=applyXYZ(e, cx, tag.topY, cz)[1])
    return out

def resolveStandaloneProps(tags):
    list_ = tags.props
    out = [undefined] * len(list_)
    for idx in range(len(list_)):
        src = list_[idx]
        obj, tag = src.obj, src.tag
        e = obj.matrixWorld.elements
        s = uniformScale(e)
        upright = isMatrixUpright(e)

        lx, ly, lz = take(localComOf(tag), 3)
        com3 = applyXYZ(e, lx, ly, lz)

        rec = Obj(idx=idx, id=tag.id, obj=obj, tag=tag, e=e, s=s, upright=upright, com=[com3[0], com3[2]], comY=com3[1],
            baseHull=convexHull2D([applyXZ(e, x, tag.localMinY, z) for x, z, *_ in tag.localBaseHull]),
            fullHull=convexHull2D([applyXZ(e, x, tag.localMinY, z) for x, z, *_ in tag.localFullHull]),
            bottomY=applyXYZ(e, lx, tag.localMinY, lz)[1], topY=applyXYZ(e, lx, tag.localMaxY, lz)[1], support=None,
            stackParent=None)

        if not upright:
            tris = resolveWorldTris(rec)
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
            rec.baseHull = convexHull2D(basePts) if len(basePts) >= 3 else convexHull2D(basePts) if len(basePts) > 0 else rec.fullHull

        out[idx] = rec
    return out

def resolveStandaloneFurniture(tags):
    def fn(opts, idx):
        obj, tag = opts.obj, opts.tag
        e = obj.matrixWorld.elements
        fy0 = math.inf
        fy1 = -math.inf
        allPts = []
        def fn(sol):
            nonlocal fy0, fy1
            pts = []
            sy0 = math.inf
            sy1 = -math.inf
            for c in range(8):
                x = sol.max[0] if u32(c) & 1 else sol.min[0]
                y = sol.max[1] if u32(c) & 2 else sol.min[1]
                z = sol.max[2] if u32(c) & 4 else sol.min[2]
                w = applyXYZ(e, x, y, z)
                if w[1] < sy0:
                    sy0 = w[1]
                if w[1] > sy1:
                    sy1 = w[1]
                pts.append([w[0], w[2]])
            if sy0 < fy0:
                fy0 = sy0
            if sy1 > fy1:
                fy1 = sy1
            hull = convexHull2D(pts)
            for k in range(len(hull)):
                allPts.append(hull[k])
            return Obj(name=sol.name, minY=sy0, maxY=sy1, hull=hull)
        solids = [fn(v) for v in tag.solids]
        return Obj(idx=idx, id=tag.id, obj=obj, tag=tag, e=e, s=uniformScale(e), solids=solids,
            hull=convexHull2D(allPts), y0=fy0, y1=fy1)
    return map_with(tags.furniture, fn)

def auditEdgeLimits(root, opts=undefined):
    """Standalone pure-CPU edge-only spatial audit entrypoint.
    Evaluates prop edge/corner/CoM/self-tipping, multi-tier stack ancestor limits,
    and furniture-vs-floor/dais edge limits under the chosen preset/limits.
    """
    if opts is undefined:
        opts = Obj()
    started = now()
    L = resolveEdgeLimits(opts)
    root.updateMatrixWorld(True)
    tags = collectTags(root)
    surfaces = resolveStandaloneSurfaces(tags)
    props = resolveStandaloneProps(tags)
    furniture = resolveStandaloneFurniture(tags)

    violations = []
    def add(code=undefined, data=undefined, *_):
        violations.append(merge(Obj(code=code, severity="hard"), data))
        return own
    report = (own := Obj(violations=violations, add=add))

    surfById = Map()
    surfCacheById = Map()
    floorCacheById = Map()
    floors = []
    for i in range(len(surfaces)):
        s = surfaces[i]
        surfById.set(s.id, s)
        cache = prepareSurfaceEdges(s, L)
        surfCacheById.set(s.id, cache)
        if s.type == "floor":
            floors.append(s)
            floorCacheById.set(s.id, cache)

    propById = Map()
    for i in range(len(props)):
        propById.set(props[i].id, props[i])

    for i in range(len(props)):
        p = props[i]
        if p.tag.held or p.tag.mounted:
            continue
        if p.tag.stackParentId:
            parent = propById.get(p.tag.stackParentId)
            if parent:
                p.stackParent = parent
                p.support = Obj(kind="stack", key="stack:" + text(parent.id))
            continue

        best = None
        if p.tag.restOn:
            s = surfById.get(p.tag.restOn)
            if s:
                inside = pointInConvex(p.com, s.poly, 1e-9)
                d = p.bottomY - s.topY
                best = Obj(surf=s, d=d, score=abs(d) + (0 if inside else 0.02))
        else:
            for si in range(len(surfaces)):
                s = surfaces[si]
                inside = pointInConvex(p.com, s.poly, 1e-9)
                if not inside and not convexGap(p.baseHull, s.poly) < 0:
                    continue
                d = p.bottomY - s.topY
                if d < -0.05:
                    continue
                score = abs(d) + (0 if inside else 0.02)
                if not best or score < best.score:
                    best = Obj(surf=s, d=d, score=score)

        if not best or best.d > 0.25 * p.s:
            continue
        p.support = Obj(kind="surface", key="surface:" + text(best.surf.id), surf=best.surf)
        auditPropEdges(report, p, surfCacheById.get(best.surf.id), L)

    auditStackAncestorEdges(report, props, surfCacheById, L)
    auditFurnitureFloorEdges(report, furniture, floors, floorCacheById, L, opts)

    counts = Obj()
    for i in range(len(violations)):
        c = violations[i].code
        counts[c] = (at(counts, c) or 0) + 1

    return Obj(ok=len(violations) == 0, violations=violations, counts=counts, stats=Obj(props=len(props),
        surfaces=len(surfaces), furniture=len(furniture), ms=round(now() - started, 2)))

# ── Unified Zero-Duplication Safe Placement Helpers ─────────────────────────
def assertFinite(value, label, fnName=undefined):
    if not is_number(value) or not is_finite(value):
        raise RangeError(f"{text(fnName)}: {text(label)} must be a finite number (got {text(value)})")

def readPositiveScale(obj, fnName):
    sx = default(get(get(obj, "scale"), "x"), 1)
    sy = default(get(get(obj, "scale"), "y"), 1)
    sz = default(get(get(obj, "scale"), "z"), 1)
    if not is_number(sx) or not is_finite(sx) or sx <= 0 or not is_number(sy) or not is_finite(sy) or sy <= 0 or not is_number(sz) or not is_finite(sz) or sz <= 0:
        raise RangeError(f"{text(fnName)}: prop.scale must have finite positive components (got [{text(sx)}, {text(sy)}, {text(sz)}])")
    return [sx, sy, sz]

def resolveSurface(ref, surfaceId=undefined):
    """Resolves either an Object3D that owns tagged surfaces or an explicit `{ obj, tag }` pair."""
    if surfaceId is undefined:
        surfaceId = None
    if ref and ref.tag and ref.obj:
        return ref
    surfaces = get(get(get(ref, "userData"), "nx"), "surfaces")
    if not truthy(surfaces) or not len(surfaces):
        raise Error(f"resolveSurface: {text(get(ref, "name") or "object")} owns no tagged surface")
    tag = next((s for s in surfaces if same(s.id, surfaceId)), undefined) if surfaceId else surfaces[0]
    if not tag:
        raise Error(f"resolveSurface: no surface {text(surfaceId)} on {text(ref.name)}")
    return Obj(obj=ref, tag=tag)

def placementEdgeRequirement(cls, ledge, depthNorm, L, insetEdge, tipSetback):
    req = edgeRequirements(cls, ledge, depthNorm, L, insetEdge)
    base = req.base
    full = req.full
    com = req.com

    if cls == "free":
        if ledge and depthNorm < (EDGE_LIMIT_DEFAULTS.ledgeDepthMax if nil(L.ledgeDepthMax) else L.ledgeDepthMax):
            base = max_pair(req.base + 0.004, default(insetEdge, 0))
            full = req.full + 0.003
            com = req.com + 0.003
        else:
            targetFree = max_pair(EDGE_TARGETS.edgeFreeBase, req.base + 0.005)
            base = max_pair(default(insetEdge, targetFree), req.base)
            full = req.full + 0.010
            com = req.com + 0.005
        if tipSetback > 0:
            com = max_pair(com, tipSetback + 0.004)
    elif cls == "user_edge":
        targetUser = max_pair(EDGE_TARGETS.edgeUserBase, req.base + 0.005)
        base = max_pair(default(insetEdge, targetUser), req.base)
        full = req.full + 0.005
        com = req.com + 0.004
    elif cls == "open_side":
        base = max_pair(req.base + 0.005 if nil(insetEdge) else insetEdge, req.base)
        full = req.full + 0.005
        com = req.com + 0.005
        if tipSetback > 0:
            com = max_pair(com, tipSetback + 0.004)
    elif cls == "wall_backed":
        base = req.base + 0.005
        full = req.full + 0.002
        com = req.com + 0.002
    else:
        # bounded
        base = req.base
        full = req.full
        com = req.com

    return Obj(base=base, full=full, com=com)

def collectSurfaceSiblings(ownerObj, surfaceTag, prop, ptag, L, siblingGap):
    ownerObj.updateWorldMatrix(True, True)
    _invMat.copy(ownerObj.matrixWorld).invert()
    siblings = []

    def visit(o, *_):
        if not o.visible or o == prop:
            return
        stag = get(o.userData.nx, "prop")
        if stag and not stag.held and not stag.mounted and not stag.stackParentId:
            sameSurf = same(stag.restOn, surfaceTag.id) or not stag.restOn and abs(o.position.y + stag.localMinY
                * default(get(o.scale, "y"), 1) - surfaceTag.topY) < 0.02
            if sameSurf:
                _relMat.multiplyMatrices(_invMat, o.matrixWorld)
                e = _relMat.elements
                baseHull = convexHull2D([applyXZ(e, x, stag.localMinY, z) for x, z, *_ in stag.localBaseHull])
                center = polygonCentroid(baseHull)
                needGap = undefined
                if not nil(siblingGap):
                    needGap = siblingGap
                elif ptag.shelfRow and ptag.shelfRow == stag.shelfRow:
                    needGap = L.gapShelfRow + 0.003
                elif ptag.pairedGroup and ptag.pairedGroup == stag.pairedGroup:
                    needGap = L.gapPaired + 0.004
                else:
                    needGap = L.gapIndependent + 0.006
                siblings.append(Obj(id=stag.id, baseHull=baseHull, center=center, needGap=needGap))
            return
        for i in range(length(o.children)):
            visit(o.children[i])

    for i in range(length(ownerObj.children)):
        visit(ownerObj.children[i])
    return siblings

def placePropSafely(prop, surfaceRef, opts=undefined):
    """Parents `prop` to the surface owner and seats it at normalized `(u, v)` or explicit
    surface-local `(x, z)` metres while enforcing all edge, angle-aware open-corner,
    overhang, CoM, height-aware tipping, and optional sibling-clearance invariants.
    """
    if opts is undefined:
        opts = Obj()
    u, v, yaw, insetEdge, insetCorner, strict, surfaceId, preset, edgePreset, limits, avoidSiblings, siblingGap = fields(opts,
        u=0.5, v=0.5, yaw=0, insetEdge=None, insetCorner=None, strict=False, surfaceId=None, preset="standard",
        edgePreset=None, limits=None, avoidSiblings=False, siblingGap=None)

    assertFinite(u, "u", "placePropSafely")
    assertFinite(v, "v", "placePropSafely")
    assertFinite(yaw, "yaw", "placePropSafely")
    if opts.x is not undefined:
        assertFinite(opts.x, "x", "placePropSafely")
    if opts.z is not undefined:
        assertFinite(opts.z, "z", "placePropSafely")
    if insetEdge is not None:
        assertFinite(insetEdge, "insetEdge", "placePropSafely")
    if insetCorner is not None:
        assertFinite(insetCorner, "insetCorner", "placePropSafely")
    if siblingGap is not None:
        assertFinite(siblingGap, "siblingGap", "placePropSafely")

    L = resolveEdgeLimits(Obj(edgePreset=default(edgePreset, preset), limits=limits))
    src = resolveSurface(surfaceRef, surfaceId)
    obj, tag = src.obj, src.tag
    ptag = get(prop.userData.nx, "prop")
    if not ptag:
        raise Error(f"placePropSafely: {text(prop.name if truthy(prop.name) else "object")} is not a tagged prop")
    sx, sy, sz = take(readPositiveScale(prop, "placePropSafely"), 3)
    assertFinite(tag.topY, "surface.topY", "placePropSafely")
    assertFinite(ptag.localMinY, "prop.localMinY", "placePropSafely")

    c = math.cos(yaw)
    s = math.sin(yaw)
    def rot(item, *_):
        x, z = take(item, 2)
        xs = x * sx
        zs = z * sz
        return [xs * c + zs * s, -xs * s + zs * c]
    base = [rot(v) for v in ptag.localBaseHull]
    full = [rot(v) for v in ptag.localFullHull]

    comLocalX, comLocalY, comLocalZ = take(localComOf(ptag), 3)
    com = rot([comLocalX, comLocalZ])
    hCom = max_pair(0, (comLocalY - ptag.localMinY) * sy)
    tipSetback = hCom * math.tan(L.minTipAngleDeg * DEG) if default(L.minTipAngleDeg, 0) > 0 else 0

    poly = tag.polygon
    classes = tag.classes
    if polygonArea(poly) < 0:
        n_2 = len(poly)
        poly = reverse(slice_of(poly))
        classes = [at(tag.classes, rem(2 * n_2 - 2 - j, n_2)) for j, _ in enumerate(classes)]
    n = len(poly)
    ledge = tag.type == "shelf" or tag.type == "ledge"

    minX = math.inf
    maxX = -math.inf
    minZ = math.inf
    maxZ = -math.inf
    for i in range(n):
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

    want = [minX + (maxX - minX) * u if nil(opts.x) else opts.x, minZ + (maxZ - minZ) * v if nil(opts.z) else opts.z]
    assertFinite(want[0], "target x", "placePropSafely")
    assertFinite(want[1], "target z", "placePropSafely")

    edges = []
    for i in range(n):
        a = poly[i]
        b = poly[rem(i + 1, n)]
        dx = b[0] - a[0]
        dz = b[1] - a[1]
        len_ = got if truthy(got := math.hypot(dx, dz)) else 1
        normal = [-dz / len_, dx / len_]
        depth = 0
        for k in range(n):
            d = inwardDistance(poly[k], a, b)
            if d > depth:
                depth = d
        need = placementEdgeRequirement(classes[i], ledge, depth, L, insetEdge, tipSetback)
        reachBase = math.inf
        for k in range(len(base)):
            proj = base[k][0] * normal[0] + base[k][1] * normal[1]
            if proj < reachBase:
                reachBase = proj
        reachFull = math.inf
        for k in range(len(full)):
            proj = full[k][0] * normal[0] + full[k][1] * normal[1]
            if proj < reachFull:
                reachFull = proj
        reachCom = com[0] * normal[0] + com[1] * normal[1]
        edges.append(Obj(a=a, normal=normal, need=max_(need.base - reachBase, need.full - reachFull,
            need.com - reachCom)))

    # Exact same angle-aware & macro-fillet corner extraction as the auditor
    rawCorners = extractSurfaceCorners(poly, classes, 1, L, ledge)
    def fn(cn):
        targetL2 = max_pair(cn.needL2 + 0.004 if nil(insetCorner) else insetCorner,
            cn.needL2 + 0.002) if ledge else max_pair(max_pair(EDGE_TARGETS.cornerL2 * cn.kAngle,
            cn.needL2 + 0.005) if nil(insetCorner) else insetCorner, cn.needL2 + 0.002)
        return merge(cn, targetL2=targetL2, targetL1=cn.needL1 + (0.006 if ledge else 0.010),
            targetFullL2=cn.needFullL2 + (0.004 if ledge else 0.005), targetCom=cn.needCom + (0.004 if ledge
            else 0.005))
    corners = [fn(v) for v in rawCorners]

    siblings = collectSurfaceSiblings(obj, tag, prop, ptag, L, siblingGap) if avoidSiblings else []

    def edgeDeficit(edge, p):
        return edge.need - ((p[0] - edge.a[0]) * edge.normal[0] + (p[1] - edge.a[1]) * edge.normal[1])

    def cornerDeficit(cn, p):
        bHull = [[q[0] + p[0], q[1] + p[1]] for q in base]
        l2 = distPointPolygon(cn.point, bHull)
        l1 = math.inf
        for k in range(len(bHull)):
            v = bHull[k]
            dx = v[0] - cn.px
            dz = v[1] - cn.pz
            dA = dx * cn.naX + dz * cn.naZ
            dB = dx * cn.nbX + dz * cn.nbZ
            val = (dA if dA > 0 else 0) + (dB if dB > 0 else 0)
            if val < l1:
                l1 = val
        fHull = [[q[0] + p[0], q[1] + p[1]] for q in full]
        fullL2 = distPointPolygon(cn.point, fHull)
        comDist = math.hypot(com[0] + p[0] - cn.px, com[1] + p[1] - cn.pz)
        return max_(cn.targetL2 - l2, (cn.targetL1 - l1) * 0.71, cn.targetFullL2 - fullL2, cn.targetCom - comDist)

    def siblingDeficit(sib, p):
        bHull = [[q[0] + p[0], q[1] + p[1]] for q in base]
        return sib.needGap - convexGap(bHull, sib.baseHull)

    baseCenterLocal = polygonCentroid(base)

    def solveFrom(start, tieDirX=undefined, tieDirZ=undefined):
        if tieDirX is undefined:
            tieDirX = 1
        if tieDirZ is undefined:
            tieDirZ = 0
        p = [start[0], start[1]]
        maxIters = 180 if len(siblings) > 0 else 120
        for iter_ in range(maxIters):
            moved = False
            for i in range(len(edges)):
                edge = edges[i]
                d = edgeDeficit(edge, p)
                if d > 1e-9:
                    p[0] += edge.normal[0] * d
                    p[1] += edge.normal[1] * d
                    moved = True
            for i in range(len(corners)):
                cn = corners[i]
                d = cornerDeficit(cn, p)
                if d > 1e-9:
                    p[0] += cn.awayX * (d + 1e-4)
                    p[1] += cn.awayZ * (d + 1e-4)
                    moved = True
            for i in range(len(siblings)):
                sib = siblings[i]
                d = siblingDeficit(sib, p)
                if d > 1e-9:
                    dx = p[0] + baseCenterLocal[0] - sib.center[0]
                    dz = p[1] + baseCenterLocal[1] - sib.center[1]
                    dist = math.hypot(dx, dz)
                    if dist < 1e-6:
                        dx = tieDirX
                        dz = tieDirZ
                    else:
                        dx = div(dx, dist)
                        dz = div(dz, dist)
                    p[0] += dx * (d + 5e-4)
                    p[1] += dz * (d + 5e-4)
                    moved = True
            if not moved:
                break
        worst = 0
        for i in range(len(edges)):
            d = edgeDeficit(edges[i], p)
            if d > worst:
                worst = d
        for i in range(len(corners)):
            d = cornerDeficit(corners[i], p)
            if d > worst:
                worst = d
        for i in range(len(siblings)):
            d = siblingDeficit(siblings[i], p)
            if d > worst:
                worst = d
        return Obj(p=p, worst=worst)

    bestSol = solveFrom(want, 1, 0)

    # Deterministic directional fallback if sibling repulsion hits a corner/edge dead-end
    if bestSol.worst > EPS and len(siblings) > 0:
        surfCenter = polygonCentroid(poly)
        span = max_pair(maxX - minX, maxZ - minZ) * 0.25
        dirs = [[1, 0], [-1, 0], [0, 1], [0, -1], [0.7071, 0.7071], [-0.7071, 0.7071], [0.7071, -0.7071], [-0.7071,
            -0.7071]]
        bestFeasible = None
        bestDist = math.inf
        for di in range(len(dirs)):
            dx, dz = take(dirs[di], 2)
            seeds = [[want[0] + dx * 0.08, want[1] + dz * 0.08], [want[0] + dx * span, want[1] + dz * span],
                [surfCenter[0] + dx * span * 0.5, surfCenter[1] + dz * span * 0.5]]
            for si in range(len(seeds)):
                cand = solveFrom(seeds[si], dx, dz)
                if cand.worst <= EPS:
                    dist = math.hypot(cand.p[0] - want[0], cand.p[1] - want[1])
                    if dist < bestDist:
                        bestDist = dist
                        bestFeasible = cand
        if bestFeasible:
            bestSol = bestFeasible

    p, worst = bestSol.p, bestSol.worst
    assertFinite(p[0], "solved x", "placePropSafely")
    assertFinite(p[1], "solved z", "placePropSafely")
    if not is_finite(worst):
        raise RangeError(f"placePropSafely: non-finite placement margin for {text(ptag.id)} on {text(tag.id)}")
    if worst > EPS:
        raise Error(f"placePropSafely: {text(ptag.id)} does not fit on {text(tag.id)} with the required margins (short by {fixed(worst * 1000, 1)} mm)")

    shift = [p[0] - want[0], p[1] - want[1]]
    clamped = math.hypot(shift[0], shift[1]) > EPS
    if clamped and strict:
        raise Error(f"placePropSafely: {text(ptag.id)} at (u {text(u)}, v {text(v)}) on {text(tag.id)} is too near an edge, corner, or sibling; move it {fixed(math.hypot(shift[0], shift[1]) * 1000, 0)} mm inward")

    obj.add(prop)
    prop.position.set(p[0], tag.topY - ptag.localMinY * sy, p[1])
    prop.rotation.set(0, yaw, 0)
    ptag.held = False
    ptag.restOn = tag.id
    ptag.stackParentId = None
    prop.userData.placement = Obj(surfaceId=tag.id, clamped=clamped, shift=shift)
    return prop

def findAncestorSurfaceForProp(parent):
    rootPropObj = parent
    hops = 0
    cur = parent
    while cur and hops < 32:
        if get(get(cur.userData, "nx"), "prop"):
            rootPropObj = cur
        surfaces = get(get(cur.userData, "nx"), "surfaces")
        if truthy(surfaces) and len(surfaces) > 0 and cur != parent:
            restId = get(get(get(rootPropObj.userData, "nx"), "prop"), "restOn")
            tag = next((s for s in surfaces if same(s.id, restId)), undefined) or at(surfaces,
                0) if restId else surfaces[0]
            return Obj(surfObj=cur, surfTag=tag)
        cur = cur.parent
        hops += 1
    return None

def stackProp(child, parent, opts=undefined):
    """Rests `child` on `parent`'s declared stack plane and records the stack link.
    When `checkAncestor`, `clamp`, or `strict` is enabled, resolves the parent's
    ancestor surface and enforces BOTH parent `stackTop` and ancestor surface edge/corner limits.
    """
    if opts is undefined:
        opts = Obj()
    x, z, yaw, kind, checkAncestor, clamp, strict, preset, edgePreset, limits = fields(opts, x=0, z=0, yaw=0, kind=None,
        checkAncestor=False, clamp=False, strict=False, preset="standard", edgePreset=None, limits=None)

    assertFinite(x, "x", "stackProp")
    assertFinite(z, "z", "stackProp")
    assertFinite(yaw, "yaw", "stackProp")

    ctag = get(child.userData.nx, "prop")
    ptag = get(parent.userData.nx, "prop")
    if not ctag or not ptag:
        raise Error("stackProp: both objects must be tagged props")
    csx, csy, csz = take(readPositiveScale(child, "stackProp"), 3)
    topY = ptag.stackTop.y if ptag.stackTop else ptag.localMaxY
    assertFinite(topY, "parent.topY", "stackProp")
    assertFinite(ctag.localMinY, "child.localMinY", "stackProp")

    L = resolveEdgeLimits(Obj(edgePreset=default(edgePreset, preset),
        limits=limits)) if checkAncestor or clamp or strict else None

    stackKind = kind or ctag.stackKind or get(ptag.stackTop, "kind") or "flush"
    prevParent = child.parent
    prevPosX = child.position.x
    prevPosY = child.position.y
    prevPosZ = child.position.z
    prevRotX = child.rotation.x
    prevRotY = child.rotation.y
    prevRotZ = child.rotation.z
    prevHeld = ctag.held
    prevStackParentId = ctag.stackParentId
    prevStackKind = ctag.stackKind
    prevRestOn = ctag.restOn

    def rollback():
        if prevParent and prevParent != parent:
            prevParent.add(child)
        elif not prevParent and child.parent == parent:
            parent.remove(child)
        child.position.set(prevPosX, prevPosY, prevPosZ)
        child.rotation.set(prevRotX, prevRotY, prevRotZ)
        ctag.held = prevHeld
        ctag.stackParentId = prevStackParentId
        ctag.stackKind = prevStackKind
        ctag.restOn = prevRestOn

    parent.add(child)
    child.position.set(x, topY - ctag.localMinY * csy, z)
    child.rotation.set(0, yaw, 0)
    ctag.held = False
    ctag.stackParentId = ptag.id
    ctag.stackKind = stackKind
    ctag.restOn = None

    if not checkAncestor and not clamp and not strict:
        return child

    want = [x, z]

    # Build parent-local stackTop polygon (CCW) and child local footprints rotated by yaw
    cy = math.cos(yaw)
    syaw = math.sin(yaw)
    def rotChild(item, *_):
        lx, lz = take(item, 2)
        xs = lx * csx
        zs = lz * csz
        return [xs * cy + zs * syaw, -xs * syaw + zs * cy]
    cBase = [rotChild(v) for v in ctag.localBaseHull]
    cFull = [rotChild(v) for v in ctag.localFullHull]
    clx, cly, clz = take(localComOf(ctag), 3)
    cCom = rotChild([clx, clz])

    parentHull = ptag.stackTop.hull if ptag.stackTop else ptag.localFullHull
    if polygonArea(parentHull) < 0:
        parentHull = reverse(slice_of(parentHull))
    pEdges = []
    for i in range(len(parentHull)):
        a = parentHull[i]
        b = parentHull[rem(i + 1, len(parentHull))]
        dx = b[0] - a[0]
        dz = b[1] - a[1]
        l = got if truthy(got := math.hypot(dx, dz)) else 1
        pEdges.append(Obj(a=a, nx=-dz / l, nz=dx / l))

    needBaseOnParent = L.stackInsetNested if stackKind == "nested" else -L.stackCantilever
    needComOnParent = L.stackInsetBook if stackKind == "book" else 0 if stackKind == "nested" else 0

    # Resolve ancestor surface (if parent rests on a surface)
    anc = findAncestorSurfaceForProp(parent)
    surfCache = None
    pInS = None
    invDet = 0
    inv00 = 1
    inv01 = 0
    inv10 = 0
    inv11 = 1
    childComSurfY = 0

    if anc:
        surfObj, surfTag = anc.surfObj, anc.surfTag
        surfObj.updateWorldMatrix(True, True)
        _invMat.copy(surfObj.matrixWorld).invert()
        _relMat.multiplyMatrices(_invMat, parent.matrixWorld)
        pInS = slice_of(_relMat.elements)

        a00 = pInS[0]
        a01 = pInS[8]
        a10 = pInS[2]
        a11 = pInS[10]
        det = a00 * a11 - a01 * a10
        if abs(det) > 1e-12:
            invDet = div(1, det)
            inv00 = a11 * invDet
            inv01 = -a01 * invDet
            inv10 = -a10 * invDet
            inv11 = a00 * invDet

        poly = surfTag.polygon
        classes = surfTag.classes
        if polygonArea(poly) < 0:
            n = len(poly)
            poly = reverse(slice_of(poly))
            classes = [at(surfTag.classes, rem(2 * n - 2 - j, n)) for j, _ in enumerate(classes)]
        surfCache = prepareSurfaceEdges(Obj(id=surfTag.id, type=surfTag.type, topY=surfTag.topY, poly=poly,
            classes=classes, s=1), L)
        childLocalY = topY - ctag.localMinY * csy + cly * csy
        childComSurfY = pInS[1] * (x + cCom[0]) + pInS[5] * childLocalY + pInS[9] * (z + cCom[1]) + pInS[13]

    tipTan = math.tan(L.minTipAngleDeg * DEG) if default(L.minTipAngleDeg, 0) > 0 else 0
    tipSetback = max_pair(0, childComSurfY - surfCache.topY) * tipTan if surfCache and tipTan > 0 else 0

    def toSurfXZ(px, pz):
        py = topY
        return [pInS[0] * px + pInS[4] * py + pInS[8] * pz + pInS[12], pInS[2] * px + pInS[6] * py + pInS[10] * pz
            + pInS[14]]

    def evaluateAt(px, pz, pad=0):
        violations = []
        maxDeficit = 0

        # 1. Parent stackTop constraints
        for i in range(len(pEdges)):
            pe = pEdges[i]
            minBase = math.inf
            for k in range(len(cBase)):
                d = (px + cBase[k][0] - pe.a[0]) * pe.nx + (pz + cBase[k][1] - pe.a[1]) * pe.nz
                if d < minBase:
                    minBase = d
            dBase = needBaseOnParent + pad - minBase
            if dBase > EPS:
                if dBase > maxDeficit:
                    maxDeficit = dBase
                violations.append(Obj(code="STACK_CANTILEVER", subcode="stack_parent_base", deficit=dBase,
                    pushParent=[pe.nx * dBase, pe.nz * dBase]))
            if needComOnParent > 0:
                comIn = (px + cCom[0] - pe.a[0]) * pe.nx + (pz + cCom[1] - pe.a[1]) * pe.nz
                dCom = needComOnParent + pad - comIn
                if dCom > EPS:
                    if dCom > maxDeficit:
                        maxDeficit = dCom
                    violations.append(Obj(code="STACK_CANTILEVER", subcode="stack_parent_com", deficit=dCom,
                        pushParent=[pe.nx * dCom, pe.nz * dCom]))

        # 2. Ancestor surface overhang, CoM & open-corner constraints
        if surfCache and truthy(pInS) and invDet != 0:
            sFull = [toSurfXZ(px + fx, pz + fz) for fx, fz, *_ in cFull]
            sCom = toSurfXZ(px + cCom[0], pz + cCom[1])

            for i in irange(surfCache.n):
                axi = surfCache.ax[i]
                azi = surfCache.az[i]
                nxi = surfCache.nx[i]
                nzi = surfCache.nz[i]
                cls = surfCache.classes[i]

                fullIn = hullInsetEdge(sFull, axi, azi, nxi, nzi)
                dFull = surfCache.needFull[i] + pad - fullIn
                if dFull > EPS:
                    if dFull > maxDeficit:
                        maxDeficit = dFull
                    sxPush = nxi * dFull
                    szPush = nzi * dFull
                    violations.append(Obj(code="OVERHANG_BREACH", subcode=EDGE_SUBCODES.stack_ancestor_overhang,
                        deficit=dFull, pushParent=[inv00 * sxPush + inv01 * szPush, inv10 * sxPush + inv11 * szPush]))

                needCom = surfCache.needCom[i]
                if tipSetback > 0 and (cls == "free" or cls == "open_side") and tipSetback > needCom:
                    needCom = tipSetback
                comIn = (sCom[0] - axi) * nxi + (sCom[1] - azi) * nzi
                dCom = needCom + pad - comIn
                if dCom > EPS:
                    if dCom > maxDeficit:
                        maxDeficit = dCom
                    sxPush = nxi * dCom
                    szPush = nzi * dCom
                    violations.append(Obj(code="COM_UNSTABLE", subcode=EDGE_SUBCODES.stack_ancestor_com, deficit=dCom,
                        pushParent=[inv00 * sxPush + inv01 * szPush, inv10 * sxPush + inv11 * szPush]))

            for ci in range(length(surfCache.corners)):
                cn = surfCache.corners[ci]
                fullL2 = distPointPolygon(cn.point, sFull)
                dFullC = cn.needFullL2 + pad - fullL2
                if dFullC > EPS:
                    if dFullC > maxDeficit:
                        maxDeficit = dFullC
                    sxPush = cn.awayX * (dFullC + 1e-4)
                    szPush = cn.awayZ * (dFullC + 1e-4)
                    violations.append(Obj(code="OVERHANG_BREACH", subcode=EDGE_SUBCODES.stack_ancestor_corner,
                        deficit=dFullC, pushParent=[inv00 * sxPush + inv01 * szPush, inv10 * sxPush + inv11 * szPush]))

                comL2 = math.hypot(sCom[0] - cn.px, sCom[1] - cn.pz)
                dComC = cn.needCom + pad - comL2
                if dComC > EPS:
                    if dComC > maxDeficit:
                        maxDeficit = dComC
                    sxPush = cn.awayX * (dComC + 1e-4)
                    szPush = cn.awayZ * (dComC + 1e-4)
                    violations.append(Obj(code="COM_UNSTABLE", subcode=EDGE_SUBCODES.stack_ancestor_corner_com,
                        deficit=dComC, pushParent=[inv00 * sxPush + inv01 * szPush, inv10 * sxPush + inv11 * szPush]))

        return Obj(violations=violations, maxDeficit=maxDeficit)

    px = x
    pz = z

    if clamp:
        pad = 0.002
        for iter_ in range(120):
            moved = False
            # 1. Sequential projection against parent stackTop edges
            for i in range(len(pEdges)):
                pe = pEdges[i]
                minBase = math.inf
                for k in range(len(cBase)):
                    d = (px + cBase[k][0] - pe.a[0]) * pe.nx + (pz + cBase[k][1] - pe.a[1]) * pe.nz
                    if d < minBase:
                        minBase = d
                dBase = needBaseOnParent + pad - minBase
                if dBase > 1e-9:
                    px += pe.nx * dBase
                    pz += pe.nz * dBase
                    moved = True
                if needComOnParent > 0:
                    comIn = (px + cCom[0] - pe.a[0]) * pe.nx + (pz + cCom[1] - pe.a[1]) * pe.nz
                    dCom = needComOnParent + pad - comIn
                    if dCom > 1e-9:
                        px += pe.nx * dCom
                        pz += pe.nz * dCom
                        moved = True
            # 2. Sequential projection against ancestor surface edges & open corners
            if surfCache and truthy(pInS) and invDet != 0:
                for i in irange(surfCache.n):
                    axi = surfCache.ax[i]
                    azi = surfCache.az[i]
                    nxi = surfCache.nx[i]
                    nzi = surfCache.nz[i]
                    cls = surfCache.classes[i]
                    sFull = [toSurfXZ(px + fx, pz + fz) for fx, fz, *_ in cFull]
                    fullIn = hullInsetEdge(sFull, axi, azi, nxi, nzi)
                    dFull = surfCache.needFull[i] + pad - fullIn
                    if dFull > 1e-9:
                        sxPush = nxi * dFull
                        szPush = nzi * dFull
                        px += inv00 * sxPush + inv01 * szPush
                        pz += inv10 * sxPush + inv11 * szPush
                        moved = True
                    needCom = surfCache.needCom[i]
                    if tipSetback > 0 and (cls == "free" or cls == "open_side") and tipSetback > needCom:
                        needCom = tipSetback
                    sCom = toSurfXZ(px + cCom[0], pz + cCom[1])
                    comIn = (sCom[0] - axi) * nxi + (sCom[1] - azi) * nzi
                    dCom = needCom + pad - comIn
                    if dCom > 1e-9:
                        sxPush = nxi * dCom
                        szPush = nzi * dCom
                        px += inv00 * sxPush + inv01 * szPush
                        pz += inv10 * sxPush + inv11 * szPush
                        moved = True
                for ci in range(length(surfCache.corners)):
                    cn = surfCache.corners[ci]
                    sFull = [toSurfXZ(px + fx, pz + fz) for fx, fz, *_ in cFull]
                    fullL2 = distPointPolygon(cn.point, sFull)
                    dFullC = cn.needFullL2 + pad - fullL2
                    sCom = toSurfXZ(px + cCom[0], pz + cCom[1])
                    comL2 = math.hypot(sCom[0] - cn.px, sCom[1] - cn.pz)
                    dComC = cn.needCom + pad - comL2
                    dMax = dFullC if dFullC > dComC else dComC
                    if dMax > 1e-9:
                        sxPush = cn.awayX * (dMax + 1e-4)
                        szPush = cn.awayZ * (dMax + 1e-4)
                        px += inv00 * sxPush + inv01 * szPush
                        pz += inv10 * sxPush + inv11 * szPush
                        moved = True
            if not moved:
                break
        assertFinite(px, "clamped x", "stackProp")
        assertFinite(pz, "clamped z", "stackProp")

    finalCheck = evaluateAt(px, pz, 0)
    shift = [px - want[0], pz - want[1]]
    clamped = math.hypot(shift[0], shift[1]) > EPS

    if clamp and finalCheck.maxDeficit > EPS:
        rollback()
        raise Error(f"stackProp: {text(ctag.id)} cannot fit on {text(ptag.id)}{f" / {text(surfCache.id)}" if surfCache else ""} within edge limits (short by {fixed(finalCheck.maxDeficit * 1000, 1)} mm)")

    if strict and (length(finalCheck.violations) > 0 or clamped):
        rollback()
        first = finalCheck.violations[0]
        reason = f"{text(first.code)} ({text(first.subcode)}, short by {fixed(first.deficit * 1000, 1)} mm)" if first else f"clamped by {fixed(math.hypot(shift[0], shift[1]) * 1000, 1)} mm"
        raise Error(f"stackProp: {text(ctag.id)} on {text(ptag.id)} violates strict stack/ancestor edge limits: {reason}")

    child.position.set(px, topY - ctag.localMinY * csy, pz)
    child.userData.placement = Obj(stackParentId=ptag.id, surfaceId=default(get(surfCache, "id"), None),
        clamped=clamped, shift=shift, ok=length(finalCheck.violations) == 0, violations=[Obj(code=it.code,
        subcode=it.subcode, deficit=round(it.deficit)) for it in finalCheck.violations])
    return child

