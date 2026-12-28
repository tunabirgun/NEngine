# SPDX-License-Identifier: MIT
# Translated from src/validation/collision_gates.js. Do not edit.
"""NEngine Hard Collision Limits, Overlap Gates & Dynamic/Figure Collision Engine

Pure-CPU, zero-GC collision auditor implementing 5 exact mathematical kernels
and 8 deterministic hard collision gates:
  1. PARENT_FURNITURE_CLIP       — prop vs non-supporting solids of parent furniture (thin-panel safe)
  2. PROP_CONTAINED_IN_SOLID     — complete solid containment via Van Oosterom–Strackee winding number
  3. PROP_FULL_HULL_OVERLAP      — 3D Y-overlapping full-hull overhang overlap & crowding
  4. PROP_CROSS_SUPPORT_PROXIMITY— 3D OBB separation between props on different supports
  5. HELD_PROP_INTERSECTION      — held/dynamic props vs all furniture solids & non-exempt props
  6. FIGURE_SOLID_COLLISION      — 15-capsule figure rig vs furniture solids (with principled exemptions)
  7. FIGURE_FIGURE_COLLISION     — 15x15 capsule-capsule clearance across multiple figures
  8. SWEPT_TUNNELING_COLLISION   — frame-to-frame swept CCD for held/dynamic props & figure limbs

Zero circular imports: depends ONLY on `../core/three.js`, `./geometry.js`, and `./spatial_tags.js`.
"""
import math
from ..js import (Float32Array, Float64Array, Int32Array, Map, Obj, RangeError, Set, at, default, div, freeze_data, get,
    i32, includes, irange, iround, is_finite, is_object, length, map_with, max_, max_pair, merge, min_, min_pair, nil,
    now as js_now, number, power, put, rem, remove_key, reverse, same, slice_of, take, text, truthy, u32, undefined,
    whole)
from ..core.three import THREE
from .geometry import (convexHull2D, polygonArea, polygonCentroid, pointInConvex, convexGap, OBB_STRIDE, packOBB,
    obbWorldAABB, obbFromBox, obbCorners, satOBBScalar, SpatialHash2D, triBoxOverlap, createTriangleBoxProbe,
    countTriangleIntersections, trisInsideBoxThinSafe, pointInClosedMeshWinding, distSegmentSegmentSq, distSegmentOBBSq,
    raycastOBB)
from .spatial_tags import collectTags, localComOf

from .geometry import (trisInsideBoxThinSafe, pointInClosedMeshWinding, distSegmentSegmentSq, distSegmentOBBSq,
    raycastOBB)

# ── Public Violation Codes & Limit Profiles ──────────────────────────────────
COLLISION_VIOLATION_CODES = freeze_data(["PARENT_FURNITURE_CLIP", "PROP_CONTAINED_IN_SOLID", "PROP_FULL_HULL_OVERLAP",
    "PROP_CROSS_SUPPORT_PROXIMITY", "HELD_PROP_INTERSECTION", "FIGURE_SOLID_COLLISION", "FIGURE_FIGURE_COLLISION",
    "SWEPT_TUNNELING_COLLISION"])

HARD_COLLISION_LIMITS = freeze_data(Obj(furnitureOverlap=0.001, cabinetryOverlap=0.0005, intersectionSlack=0.001,
    propIntersectionDepth=0.0002, containmentSlack=0.001, heldIntersectionSlack=0.0015, heldContactSlack=0.002,
    fullHullOverlapTol=0.001, gapFullHullIndependent=0.025, gapFullHullPaired=0.008, gapFullHullShelfRow=0.002,
    gapCrossSupport=0.008, figureSolidSlack=0.003, figureSleeveRestBand=0.048, figureCoreBoneSlack=0.004,
    figureFigureMinGap=0.020, sweptMinDisplacement=0.002, sweptMargin=0.001, sweptBisectSteps=4, grounding=0.002))

STRICT_COLLISION_LIMITS = freeze_data(merge(HARD_COLLISION_LIMITS, furnitureOverlap=0.0005, cabinetryOverlap=0.0002,
    intersectionSlack=0.0005, propIntersectionDepth=0.0001, heldIntersectionSlack=0.0008, fullHullOverlapTol=0.0005,
    gapFullHullIndependent=0.035, gapCrossSupport=0.010, figureSolidSlack=0.0015, figureFigureMinGap=0.040))

DEFAULT_COLLISION_LIMITS = freeze_data(merge(HARD_COLLISION_LIMITS, furnitureOverlap=0.005, cabinetryOverlap=0.002,
    intersectionSlack=0.002))

def resolveCollisionLimits(opts=undefined):
    if opts is undefined:
        opts = Obj()
    isStr = isinstance(opts, str)
    profile = opts if isStr else default(get(opts, "profile"), "hard")
    base = undefined
    if profile == "default":
        base = DEFAULT_COLLISION_LIMITS
    elif profile == "hard":
        base = HARD_COLLISION_LIMITS
    elif profile == "strict":
        base = STRICT_COLLISION_LIMITS
    else:
        raise RangeError(f"resolveCollisionLimits: unknown collision profile \"{text(profile)}\" (expected 'default', 'hard', or 'strict')")
    overrides = None if isStr else get(opts, "limits")
    return merge(base, overrides) if overrides else base

# ═════════════════════════════════════════════════════════════════════════════
# SECTION A: Re-exported from `./geometry.js` (zero circular dependencies)
# ═════════════════════════════════════════════════════════════════════════════
# Internal slab raycast returning both [tEnter, tExit] in a scratch pair (for thin-panel CCD midpoint).
_rayIntervalOut = Float64Array(2)

def raycastOBBInterval(ox, oy, oz, dx, dy, dz, obbBuf, off, infl=0, tMin=0, tMax=1):
    h0 = obbBuf[off + 12] + infl
    h1 = obbBuf[off + 13] + infl
    h2 = obbBuf[off + 14] + infl
    if h0 < 0 or h1 < 0 or h2 < 0:
        return False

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

    tLo = tMin
    tHi = tMax

    p0 = px * u0x + py * u0y + pz * u0z
    q0 = dx * u0x + dy * u0y + dz * u0z
    if abs(q0) < 1e-15:
        if p0 < -h0 or p0 > h0:
            return False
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
            return False

    p1 = px * u1x + py * u1y + pz * u1z
    q1 = dx * u1x + dy * u1y + dz * u1z
    if abs(q1) < 1e-15:
        if p1 < -h1 or p1 > h1:
            return False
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
            return False

    p2 = px * u2x + py * u2y + pz * u2z
    q2 = dx * u2x + dy * u2y + dz * u2z
    if abs(q2) < 1e-15:
        if p2 < -h2 or p2 > h2:
            return False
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
            return False

    _rayIntervalOut[0] = tLo
    _rayIntervalOut[1] = tHi
    return True

def satOBBSigned(a, oa, b, ob):
    """Full 15-axis OBB signed overlap/separation without early exit on negative axes.
    Returns `> 0` penetration depth when overlapping (identical to `satOBBScalar`),
    or `<= 0` equal to `-maxSeparatingAxisGap` when separated (eliminates early-exit
    under-reporting of diagonal or vertical separation).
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

    t0 = dx * a0x + dy * a0y + dz * a0z
    t1 = dx * a1x + dy * a1y + dz * a1z
    t2 = dx * a2x + dy * a2y + dz * a2z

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

    minOv = math.inf
    ov = dVal = lenSq = undefined

    # Axes 0..2: A0, A1, A2
    dVal = -t0 if t0 < 0 else t0
    ov = ah0 + bh0 * ar00 + bh1 * ar01 + bh2 * ar02 - dVal
    if ov < minOv:
        minOv = ov

    dVal = -t1 if t1 < 0 else t1
    ov = ah1 + bh0 * ar10 + bh1 * ar11 + bh2 * ar12 - dVal
    if ov < minOv:
        minOv = ov

    dVal = -t2 if t2 < 0 else t2
    ov = ah2 + bh0 * ar20 + bh1 * ar21 + bh2 * ar22 - dVal
    if ov < minOv:
        minOv = ov

    # Axes 3..5: B0, B1, B2
    dVal = t0 * r00 + t1 * r10 + t2 * r20
    if dVal < 0:
        dVal = -dVal
    ov = ah0 * ar00 + ah1 * ar10 + ah2 * ar20 + bh0 - dVal
    if ov < minOv:
        minOv = ov

    dVal = t0 * r01 + t1 * r11 + t2 * r21
    if dVal < 0:
        dVal = -dVal
    ov = ah0 * ar01 + ah1 * ar11 + ah2 * ar21 + bh1 - dVal
    if ov < minOv:
        minOv = ov

    dVal = t0 * r02 + t1 * r12 + t2 * r22
    if dVal < 0:
        dVal = -dVal
    ov = ah0 * ar02 + ah1 * ar12 + ah2 * ar22 + bh2 - dVal
    if ov < minOv:
        minOv = ov

    # Axes 6..14: cross products
    lenSq = r10 * r10 + r20 * r20
    if lenSq >= 1e-18:
        dVal = t2 * r10 - t1 * r20
        if dVal < 0:
            dVal = -dVal
        ov = div(ah1 * ar20 + ah2 * ar10 + bh1 * ar02 + bh2 * ar01 - dVal, math.sqrt(lenSq))
        if ov < minOv:
            minOv = ov
    lenSq = r11 * r11 + r21 * r21
    if lenSq >= 1e-18:
        dVal = t2 * r11 - t1 * r21
        if dVal < 0:
            dVal = -dVal
        ov = div(ah1 * ar21 + ah2 * ar11 + bh0 * ar02 + bh2 * ar00 - dVal, math.sqrt(lenSq))
        if ov < minOv:
            minOv = ov
    lenSq = r12 * r12 + r22 * r22
    if lenSq >= 1e-18:
        dVal = t2 * r12 - t1 * r22
        if dVal < 0:
            dVal = -dVal
        ov = div(ah1 * ar22 + ah2 * ar12 + bh0 * ar01 + bh1 * ar00 - dVal, math.sqrt(lenSq))
        if ov < minOv:
            minOv = ov
    lenSq = r20 * r20 + r00 * r00
    if lenSq >= 1e-18:
        dVal = t0 * r20 - t2 * r00
        if dVal < 0:
            dVal = -dVal
        ov = div(ah0 * ar20 + ah2 * ar00 + bh1 * ar12 + bh2 * ar11 - dVal, math.sqrt(lenSq))
        if ov < minOv:
            minOv = ov
    lenSq = r21 * r21 + r01 * r01
    if lenSq >= 1e-18:
        dVal = t0 * r21 - t2 * r01
        if dVal < 0:
            dVal = -dVal
        ov = div(ah0 * ar21 + ah2 * ar01 + bh0 * ar12 + bh2 * ar10 - dVal, math.sqrt(lenSq))
        if ov < minOv:
            minOv = ov
    lenSq = r22 * r22 + r02 * r02
    if lenSq >= 1e-18:
        dVal = t0 * r22 - t2 * r02
        if dVal < 0:
            dVal = -dVal
        ov = div(ah0 * ar22 + ah2 * ar02 + bh0 * ar11 + bh1 * ar10 - dVal, math.sqrt(lenSq))
        if ov < minOv:
            minOv = ov
    lenSq = r00 * r00 + r10 * r10
    if lenSq >= 1e-18:
        dVal = t1 * r00 - t0 * r10
        if dVal < 0:
            dVal = -dVal
        ov = div(ah0 * ar10 + ah1 * ar00 + bh1 * ar22 + bh2 * ar21 - dVal, math.sqrt(lenSq))
        if ov < minOv:
            minOv = ov
    lenSq = r01 * r01 + r11 * r11
    if lenSq >= 1e-18:
        dVal = t1 * r01 - t0 * r11
        if dVal < 0:
            dVal = -dVal
        ov = div(ah0 * ar11 + ah1 * ar01 + bh0 * ar22 + bh2 * ar20 - dVal, math.sqrt(lenSq))
        if ov < minOv:
            minOv = ov
    lenSq = r02 * r02 + r12 * r12
    if lenSq >= 1e-18:
        dVal = t1 * r02 - t0 * r12
        if dVal < 0:
            dVal = -dVal
        ov = div(ah0 * ar12 + ah1 * ar02 + bh0 * ar21 + bh1 * ar20 - dVal, math.sqrt(lenSq))
        if ov < minOv:
            minOv = ov

    return minOv

# ═════════════════════════════════════════════════════════════════════════════
# SECTION B: Reusable Zero-GC Buffers & Scene Extraction Helpers
# ═════════════════════════════════════════════════════════════════════════════
FIG_CAP_STRIDE = 8
FIG_CAP_COUNT = 15
FIG_CAP_NAMES = freeze_data(["head", "torsoUpper", "torsoLower", "upperArmR", "upperArmL", "forearmR", "forearmL",
    "handR", "handL", "thighR", "thighL", "shinR", "shinL", "footR", "footL"])

RIG_ANKLE_Y = 0.096
RIG_BALL_Z = 0.118

def now():
    return js_now() if not False else js_now()

def round(x=undefined, d=4):
    f = power(10, d)
    return div(iround(x * f), f)

_colSurfGrid = SpatialHash2D(Obj(cellSize=1.0, buckets=2048))
_colPropGrid = SpatialHash2D(Obj(cellSize=0.5, buckets=4096))
_colAllPropGrid = SpatialHash2D(Obj(cellSize=0.5, buckets=4096))
_colFurnGrid = SpatialHash2D(Obj(cellSize=0.6, buckets=2048))
_colFigGrid = SpatialHash2D(Obj(cellSize=1.0, buckets=512))

_colCandBuf = Int32Array(256)
_colPropObbBuf = Float64Array(256 * OBB_STRIDE)
_colPropAabbBuf = Float64Array(256 * 6)
_colFurnObbBuf = Float64Array(256 * OBB_STRIDE)
_colFurnAabbBuf = Float64Array(256 * 6)
_colFigCapBuf = Float64Array(16 * FIG_CAP_COUNT * FIG_CAP_STRIDE)

_interpObb = Float64Array(OBB_STRIDE)
_prevCorners = Float64Array(9 * 3)
_curCorners = Float64Array(9 * 3)
_tmpV0 = THREE.Vector3()
_tmpV1 = THREE.Vector3()
_tmpMatA = THREE.Matrix4()
_tmpMatB = THREE.Matrix4()
_tmpBoxMin = THREE.Vector3()
_tmpBoxMax = THREE.Vector3()
_probeCache = Map()

def ensureFloat64(buf, minLen):
    if length(buf) >= minLen:
        return buf
    cap = length(buf) or 64
    while cap < minLen:
        cap = i32(u32(cap) << 1 & 0xFFFFFFFF)
    return Float64Array(cap)

def ensureInt32(buf, minLen):
    if length(buf) >= minLen:
        return buf
    cap = length(buf) or 64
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

def isAncestor(a, o):
    p = o
    while p:
        if p == a:
            return True
        p = p.parent
    return False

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

def getShellRanges(rec):
    if rec._shellRanges is not undefined:
        return rec._shellRanges
    mesh = None
    meshCount = 0
    def visit(o, *_):
        nonlocal mesh, meshCount
        if o != rec.obj and get(o.userData.nx, "prop"):
            return
        if get(o, "isMesh") and not o.userData.nxNoCollide:
            mesh = o
            meshCount += 1
        for i in range(length(o.children)):
            visit(o.children[i])
    visit(rec.obj)
    if meshCount == 1 and isinstance(get(get(mesh.geometry, "userData"), "nxShells"),
            list) and length(mesh.geometry.userData.nxShells) > 0:
        shells = mesh.geometry.userData.nxShells
        totalFloats = length(rec.tag.tris)
        ranges = []
        covered = 0
        for i in range(len(shells)):
            sh = shells[i]
            s0 = default(sh.start, 0) * 3
            s1 = s0 + default(sh.count, 0) * 3
            covered += default(sh.count, 0) * 3
            if not sh.open and s1 <= totalFloats and s1 - s0 >= 9:
                ranges.append([s0, s1])
        if covered == totalFloats and len(ranges) > 0:
            rec._shellRanges = ranges
            return ranges
    rec._shellRanges = None
    return None

def pointInsidePropSolid(px, py, pz, rec):
    tris = worldTris(rec)
    if length(tris) < 9:
        return False
    ranges = getShellRanges(rec)
    if truthy(ranges):
        for i in range(len(ranges)):
            if pointInClosedMeshWinding(px, py, pz, tris, ranges[i][0], ranges[i][1]):
                return True
        return False
    return pointInClosedMeshWinding(px, py, pz, tris, 0, length(tris))

def propContainedInProp(inner, outer):
    trisA = worldTris(inner)
    nVerts = i32(whole(len(trisA) / 3))
    if nVerts == 0:
        return False
    # Test up to 6 well-spaced witness vertices + first triangle centroid (never test
    # inner's OBB center, which lies in empty air for concave shapes like saucers/bowls!)
    stride = max_pair(1, math.floor(nVerts / 6))
    tested = 0
    vi = 0
    while vi < nVerts and tested < 6:
        o = vi * 3
        if pointInsidePropSolid(trisA[o], trisA[o + 1], trisA[o + 2], outer):
            return True
        tested += 1
        vi += stride
    if len(trisA) >= 9:
        cx = (trisA[0] + trisA[3] + trisA[6]) / 3
        cy = (trisA[1] + trisA[4] + trisA[7]) / 3
        cz = (trisA[2] + trisA[5] + trisA[8]) / 3
        if pointInsidePropSolid(cx, cy, cz, outer):
            return True
    return False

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
            classes = [at(tag.classes, rem(2 * n - 2 - j, n)) for j, _ in enumerate(classes)]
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
            if nil(tag.underApronY) else applyXYZ(e, cx, tag.underApronY, cz)[1])
    return out

def resolveProps(tags, obbBufRef=undefined, aabbBufRef=undefined):
    list_ = tags.props
    n = len(list_)
    obbBuf = ensureFloat64(obbBufRef, n * OBB_STRIDE)
    aabbBuf = ensureFloat64(aabbBufRef, n * 6)
    out = [undefined] * n

    for idx in range(n):
        src = list_[idx]
        obj, tag = src.obj, src.tag
        e = obj.matrixWorld.elements
        s = uniformScale(e)
        baseHull = convexHull2D([applyXZ(e, x, tag.localMinY, z) for x, z, *_ in tag.localBaseHull])
        fullHull = convexHull2D([applyXZ(e, x, tag.localMinY, z) for x, z, *_ in tag.localFullHull])
        lx, _, lz = take(localComOf(tag), 3)
        upright = abs(div(e[5], s) - 1) < 1e-3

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
        packOBB(minX, tag.localMinY, minZ, maxX, tag.localMaxY, maxZ, e, obbBuf, obbOffset)
        obbWorldAABB(obbBuf, obbOffset, aabbBuf, aabbOffset)

        rec = Obj(idx=idx, id=tag.id, obj=obj, tag=tag, e=e, s=s, baseHull=baseHull, fullHull=fullHull, upright=upright,
            com=applyXZ(e, lx, tag.localMinY, lz), bottomY=applyXYZ(e, lx, tag.localMinY, lz)[1], topY=applyXYZ(e, lx,
            tag.localMaxY, lz)[1], obbOffset=obbOffset, aabbOffset=aabbOffset, minX=aabbBuf[aabbOffset],
            minY=aabbBuf[aabbOffset + 1], minZ=aabbBuf[aabbOffset + 2], maxX=aabbBuf[aabbOffset + 3],
            maxY=aabbBuf[aabbOffset + 4], maxZ=aabbBuf[aabbOffset + 5], support=None, stackParent=None, rootSurf=None,
            _tris=None, _shellRanges=undefined)
        if not upright:
            tris = worldTris(rec)
            lo = math.inf
            hi = -math.inf
            for i in range(1, len(tris), 3):
                if tris[i] < lo:
                    lo = tris[i]
                if tris[i] > hi:
                    hi = tris[i]
            rec.bottomY = lo
            rec.topY = hi
        out[idx] = rec
    return Obj(props=out, obbBuf=obbBuf, aabbBuf=aabbBuf)

def resolveFurniture(tags, obbBufRef=undefined, aabbBufRef=undefined):
    list_ = tags.furniture
    totalSolids = 0
    for i in range(len(list_)):
        totalSolids += length(list_[i].tag.solids)
    obbBuf = ensureFloat64(obbBufRef, totalSolids * OBB_STRIDE)
    aabbBuf = ensureFloat64(aabbBufRef, totalSolids * 6)

    solidEntries = [undefined] * totalSolids
    sCursor = 0

    def fn(opts, furnIdx):
        obj, tag = opts.obj, opts.tag
        e = obj.matrixWorld.elements
        fy0 = math.inf
        fy1 = -math.inf
        fMinX = math.inf
        fMaxX = -math.inf
        fMinZ = math.inf
        fMaxZ = -math.inf
        allHullPts = []
        def fn(sol):
            nonlocal sCursor, fy0, fy1, fMinX, fMaxX, fMinZ, fMaxZ
            solidIdx = (sCursor := sCursor + 1) - 1
            obbOffset = solidIdx * OBB_STRIDE
            aabbOffset = solidIdx * 6
            packOBB(sol.min[0], sol.min[1], sol.min[2], sol.max[0], sol.max[1], sol.max[2], e, obbBuf, obbOffset)
            obbWorldAABB(obbBuf, obbOffset, aabbBuf, aabbOffset)

            obb = obbFromBox(sol.min, sol.max, e)
            corners = obbCorners(obb)
            minX = aabbBuf[aabbOffset]
            minY = at(aabbBuf, aabbOffset + 1)
            minZ = at(aabbBuf, aabbOffset + 2)
            maxX = at(aabbBuf, aabbOffset + 3)
            maxY = at(aabbBuf, aabbOffset + 4)
            maxZ = at(aabbBuf, aabbOffset + 5)
            if minY < fy0:
                fy0 = minY
            if maxY > fy1:
                fy1 = maxY
            if minX < fMinX:
                fMinX = minX
            if maxX > fMaxX:
                fMaxX = maxX
            if minZ < fMinZ:
                fMinZ = minZ
            if maxZ > fMaxZ:
                fMaxZ = maxZ
            hull = convexHull2D([[c[0], c[2]] for c in corners])
            for k in range(len(hull)):
                allHullPts.append(hull[k])
            sRec = Obj(solidIdx=solidIdx, furnIdx=furnIdx, name=sol.name, role=sol.role or None, localMin=sol.min,
                localMax=sol.max, obb=obb, obbOffset=obbOffset, aabbOffset=aabbOffset, minX=minX, minY=minY, minZ=minZ,
                maxX=maxX, maxY=maxY, maxZ=maxZ, h0=obbBuf[obbOffset + 12], h1=obbBuf[obbOffset + 13],
                h2=obbBuf[obbOffset + 14], corners=corners, hull=hull)
            solidEntries[solidIdx] = sRec
            return sRec
        solids = [fn(v) for v in tag.solids]
        hull = convexHull2D(allHullPts)
        return Obj(idx=furnIdx, id=tag.id, obj=obj, tag=tag, e=e, s=uniformScale(e), solids=solids, hull=hull,
            minX=fMinX, maxX=fMaxX, minZ=fMinZ, maxZ=fMaxZ, y0=fy0, y1=fy1, seatY=None if nil(tag.seatY)
            else applyXYZ(e, 0, tag.seatY, 0)[1])
    furniture = map_with(list_, fn)

    return Obj(furniture=furniture, solidEntries=solidEntries, obbBuf=obbBuf, aabbBuf=aabbBuf)

def discoverFigures(root, explicitFigures=undefined):
    if isinstance(explicitFigures, list):
        return explicitFigures
    if not root or not callable(get(root, "traverse")):
        return []
    found = []
    seen = Set()
    def fn(o, *_):
        f = get(o.userData, "figure")
        if f and not seen.has(f):
            seen.add(f)
            found.append(f)
    root.traverse(fn)
    return found

# ── Skeletal 15-Capsule Extraction (Zero-GC Into Flat Float64Array) ─────────
def setCap(buf, base, ci, ax, ay, az, bx, by, bz, r, flags=0):
    o = base + ci * FIG_CAP_STRIDE
    buf[o] = ax
    buf[o + 1] = ay
    buf[o + 2] = az
    buf[o + 3] = bx
    buf[o + 4] = by
    buf[o + 5] = bz
    buf[o + 6] = r
    buf[o + 7] = flags

def worldPt(obj, lx, ly, lz, out):
    return out.set(lx, ly, lz).applyMatrix4(obj.matrixWorld)

def extractFigureCapsules(fig, buf, baseOffset):
    root = fig.root
    body = fig.body if truthy(fig.body) else root
    bodyScale = uniformScale(body.matrixWorld.elements) if body else default(fig.scale if nil(got := get(fig.dims,
        "scale")) else got, 1)
    build = default(fig.build, 1)
    legFill = 0.94 + 0.06 * build

    # Initialize all 15 slots as inactive (r = -1)
    for ci in range(FIG_CAP_COUNT):
        setCap(buf, baseOffset, ci, 0, 0, 0, 0, 0, 0, -1, 0)

    minX = math.inf
    minY = math.inf
    minZ = math.inf
    maxX = -math.inf
    maxY = -math.inf
    maxZ = -math.inf
    def expand(ax, ay, az, bx, by, bz, r):
        nonlocal minX, maxX, minY, maxY, minZ, maxZ
        x0 = (ax if ax < bx else bx) - r
        x1 = (ax if ax > bx else bx) + r
        y0 = (ay if ay < by else by) - r
        y1 = (ay if ay > by else by) + r
        z0 = (az if az < bz else bz) - r
        z1 = (az if az > bz else bz) + r
        if x0 < minX:
            minX = x0
        if x1 > maxX:
            maxX = x1
        if y0 < minY:
            minY = y0
        if y1 > maxY:
            maxY = y1
        if z0 < minZ:
            minZ = z0
        if z1 > maxZ:
            maxZ = z1

    def writeCap(ci, a, b, r, flags=0):
        setCap(buf, baseOffset, ci, a.x, a.y, a.z, b.x, b.y, b.z, r, flags)
        expand(a.x, a.y, a.z, b.x, b.y, b.z, r)

    # 0: head
    if fig.head:
        worldPt(fig.head, 0, -0.024, 0, _tmpV0)
        worldPt(fig.head, 0, 0.024, 0, _tmpV1)
        writeCap(0, _tmpV0, _tmpV1, 0.104 * bodyScale)

    # 1: torsoUpper
    if fig.thoracic:
        worldPt(fig.thoracic, 0, 0.04, 0, _tmpV0)
        worldPt(fig.thoracic, 0, 0.24, 0, _tmpV1)
        writeCap(1, _tmpV0, _tmpV1, 0.122 * bodyScale)

    # 2: torsoLower
    if fig.lumbar or fig.hips:
        obj = fig.lumbar or fig.hips
        worldPt(obj, 0, -0.01, 0, _tmpV0)
        worldPt(obj, 0, 0.18, 0, _tmpV1)
        writeCap(2, _tmpV0, _tmpV1, 0.106 * bodyScale)

    # 3..8: arms (0 = right, 1 = left)
    arms = fig.arms
    if isinstance(arms, list):
        for i in range(2):
            arm = at(arms, i)
            if not arm:
                continue
            uR = 0.054 * legFill * bodyScale
            fR = 0.044 * legFill * bodyScale
            hR = 0.015 * bodyScale
            if arm.shoulder and arm.joint:
                arm.shoulder.getWorldPosition(_tmpV0)
                arm.joint.getWorldPosition(_tmpV1)
                writeCap(3 + i, _tmpV0, _tmpV1, uR, i)
            if arm.joint and truthy(arm.end):
                arm.joint.getWorldPosition(_tmpV0)
                arm.end.getWorldPosition(_tmpV1)
                writeCap(5 + i, _tmpV0, _tmpV1, fR, i)
            if truthy(arm.end):
                # Curl-aware hand length: straight open fingers reach ~0.105 m; clenched handle_grip fist reaches ~0.062 m
                curl = default(get(arm.rig, "curl"), 0.5)
                curlT = max_pair(0, min_pair(1, curl / 1.45))
                tipZ = 0.105 - 0.043 * curlT
                tipY = -0.008 - 0.012 * curlT
                worldPt(arm.end, 0, -0.005, 0.016, _tmpV0)
                if get(arm.rig, "articulated"):
                    # Articulated hands reach as far as the most distal joint of the middle finger.
                    P = arm.rig.frame.points
                    far = 24
                    for k in range(27, 36, 3):
                        if P[k + 2] > P[far + 2]:
                            far = k
                    worldPt(arm.rig.root, 0, P[far + 1], P[far + 2], _tmpV1)
                else:
                    worldPt(arm.end, 0, tipY, tipZ, _tmpV1)
                writeCap(7 + i, _tmpV0, _tmpV1, hR, i)

    # 9..14: legs (0 = right, 1 = left)
    legs = fig.legs
    if isinstance(legs, list):
        for i in range(2):
            leg = at(legs, i)
            if not leg:
                continue
            tR = 0.076 * legFill * bodyScale
            sR = 0.062 * legFill * bodyScale
            ftR = 0.024 * bodyScale
            if leg.shoulder and leg.joint:
                leg.shoulder.getWorldPosition(_tmpV0)
                leg.joint.getWorldPosition(_tmpV1)
                writeCap(9 + i, _tmpV0, _tmpV1, tR, i)
            if leg.joint and truthy(leg.end):
                leg.joint.getWorldPosition(_tmpV0)
                leg.end.getWorldPosition(_tmpV1)
                writeCap(11 + i, _tmpV0, _tmpV1, sR, i)
            if truthy(leg.end):
                worldPt(leg.end, 0, -RIG_ANKLE_Y + 0.026, -0.024, _tmpV0)
                worldPt(leg.end, 0, -RIG_ANKLE_Y + 0.026, RIG_BALL_Z + 0.044, _tmpV1)
                writeCap(13 + i, _tmpV0, _tmpV1, ftR, i)

    hipsX = 0
    hipsY = 0
    hipsZ = 0
    if fig.hips:
        fig.hips.getWorldPosition(_tmpV0)
        hipsX = _tmpV0.x
        hipsY = _tmpV0.y
        hipsZ = _tmpV0.z
    elif root:
        root.getWorldPosition(_tmpV0)
        hipsX = _tmpV0.x
        hipsY = _tmpV0.y + 0.9 * bodyScale
        hipsZ = _tmpV0.z

    return Obj(fig=fig, name=(fig.name if truthy(fig.name) else get(root, "name")) or "Figure", s=bodyScale,
        baseOffset=baseOffset, hipsX=hipsX, hipsY=hipsY, hipsZ=hipsZ, minX=minX, minY=minY, minZ=minZ, maxX=maxX,
        maxY=maxY, maxZ=maxZ)

# ═════════════════════════════════════════════════════════════════════════════
# SECTION C: Core Gate Helpers & Exemption Resolvers
# ═════════════════════════════════════════════════════════════════════════════
def isSupportingSolid(sol, prop, surf, grounding=undefined):
    """Returns `true` iff furniture solid `sol` is the supporting surface slab
    directly underneath `prop` on `surf`.
    """
    if grounding is undefined:
        grounding = HARD_COLLISION_LIMITS.grounding
    if not sol or not prop or not surf:
        return False
    return abs(sol.maxY - surf.topY) <= grounding + 0.005 * prop.s and prop.minY >= surf.topY - grounding - 1e-4

def buildExemptionSet(exemptions):
    if not truthy(exemptions):
        return None
    if isinstance(exemptions, Set):
        return exemptions
    set_ = Set()
    if isinstance(exemptions, list):
        for i in range(len(exemptions)):
            pair = exemptions[i]
            if isinstance(pair, list) and len(pair) >= 2:
                set_.add(f"{text(pair[0])}|{text(pair[1])}")
                set_.add(f"{text(pair[1])}|{text(pair[0])}")
    return set_

def isContactExempt(idA, idB, allowA, allowB, exemptSet):
    if exemptSet and exemptSet.has(f"{text(idA)}|{text(idB)}"):
        return True
    if truthy(allowA) and includes(allowA, idB):
        return True
    if truthy(allowB) and includes(allowB, idA):
        return True
    return False

INTERACTION_ALLOW_PRESETS = freeze_data(Obj(handoff=freeze_data([["handR", "handR"], ["handR", "handL"], ["handL",
    "handR"], ["handL", "handL"]]), pat=freeze_data([["handR", "torsoUpper"], ["handL", "torsoUpper"], ["handR",
    "upperArmR"], ["handR", "upperArmL"], ["handL", "upperArmR"], ["handL", "upperArmL"]]),
    hug=freeze_data([["torsoUpper", "torsoUpper"], ["torsoLower", "torsoLower"], ["handR", "torsoUpper"], ["handL",
    "torsoUpper"], ["handR", "torsoLower"], ["handL", "torsoLower"], ["forearmR", "torsoUpper"], ["forearmL",
    "torsoUpper"], ["forearmR", "torsoLower"], ["forearmL", "torsoLower"], ["upperArmR", "upperArmL"], ["upperArmL",
    "upperArmR"], ["head", "upperArmR"], ["head", "upperArmL"], ["head", "torsoUpper"]]), kiss=freeze_data([["head",
    "head"], ["handR", "head"], ["handL", "head"], ["handR", "torsoUpper"], ["handL", "torsoUpper"], ["handR",
    "torsoLower"], ["handL", "torsoLower"]])))

def buildInteractionMap(interactions):
    if not truthy(interactions) or not len(interactions):
        return None
    map = Map()
    def stripHead(s):
        return slice_of(s, 0, -5) if isinstance(s, str) and s.endswith(".head") else s
    def addRule(a, b, allowPairs, maxPenetration):
        keyAB = f"{text(a)}|{text(b)}"
        keyBA = f"{text(b)}|{text(a)}"
        rAB = map.get(keyAB)
        rBA = map.get(keyBA)
        if not rAB:
            rAB = Obj(handToHand=True, allow=Set(), maxPenetration=0)
            map.set(keyAB, rAB)
        if not rBA:
            rBA = Obj(handToHand=True, allow=Set(), maxPenetration=0)
            map.set(keyBA, rBA)
        if is_finite(maxPenetration) and maxPenetration > rAB.maxPenetration:
            rAB.maxPenetration = maxPenetration
            rBA.maxPenetration = maxPenetration
        if truthy(allowPairs):
            for k in range(len(allowPairs)):
                pair = allowPairs[k]
                if not isinstance(pair, list) or len(pair) < 2:
                    continue
                rAB.allow.add(f"{text(pair[0])}|{text(pair[1])}")
                rBA.allow.add(f"{text(pair[1])}|{text(pair[0])}")
    for i in range(len(interactions)):
        entry = at(interactions, i)
        if isinstance(entry, list) and len(entry) >= 2:
            a = entry[0]
            b = entry[1]
            addRule(a, b, None, 0)
            as_ = stripHead(a)
            bs = stripHead(b)
            if as_ != a or bs != b:
                addRule(as_, bs, None, 0)
        elif truthy(entry) and is_object(entry) and isinstance(get(entry, "a"), str) and isinstance(get(entry, "b"),
                str):
            a = stripHead(get(entry, "a"))
            b = stripHead(get(entry, "b"))
            preset = INTERACTION_ALLOW_PRESETS[get(entry, "kind")] if truthy(get(entry,
                "kind")) and at(INTERACTION_ALLOW_PRESETS, get(entry, "kind")) else None
            maxPen = max_pair(0, get(entry, "maxPenetration")) if is_finite(get(entry,
                "maxPenetration")) else 0.012 if preset else 0
            if preset:
                addRule(a, b, preset, maxPen)
            if isinstance(get(entry, "allow"), list):
                addRule(a, b, get(entry, "allow"), maxPen)
            if not preset and not isinstance(get(entry, "allow"), list):
                addRule(a, b, None, maxPen)
    return map

def resolveSeatChair(figRec, furniture, opts):
    fig = figRec.fig
    explicitId = get(get(fig.root, "userData"), "seatChairId") or get(opts.figureSeats, figRec.name) or None
    if explicitId:
        for i in range(len(furniture)):
            if same(furniture[i].id, explicitId):
                return furniture[i]

    # Auto-infer occupied seat chair when figure hips sit within chair seat XZ footprint
    # (covers seated posture and sit-to-stand transfer rising directly in front of the seat)
    s = figRec.s
    fe = fig.root.matrixWorld.elements if truthy(fig.root) else None
    figFwdX = at(fe, 8) if truthy(fe) else 0
    figFwdZ = at(fe, 10) if truthy(fe) else 1
    figFwdLen = got if truthy(got := math.hypot(figFwdX, figFwdZ)) else 1
    fnx = figFwdX / figFwdLen
    fnz = figFwdZ / figFwdLen

    best = None
    bestDist = math.inf
    for i in range(len(furniture)):
        f = furniture[i]
        if f.tag.kind != "chair":
            continue
        seatedHeight = not nil(f.seatY) and figRec.hipsY >= f.seatY - 0.05 * s and figRec.hipsY <= f.seatY + 0.35 * s
        ce = f.e
        cFwdLen = got_2 if truthy(got_2 := math.hypot(ce[8], ce[10])) else 1
        aligned = fnx * (ce[8] / cFwdLen) + fnz * (ce[10] / cFwdLen) > 0.5
        if not seatedHeight and not aligned:
            continue

        margin = 0.15 * s if seatedHeight else 0.08 * s
        if figRec.hipsX < f.minX - margin or figRec.hipsX > f.maxX + margin or figRec.hipsZ < f.minZ - margin or figRec.hipsZ > f.maxZ + margin:
            continue
        cx = (f.minX + f.maxX) * 0.5
        cz = (f.minZ + f.maxZ) * 0.5
        d = math.hypot(figRec.hipsX - cx, figRec.hipsZ - cz)
        if d < bestDist:
            bestDist = d
            best = f
    return best

def collectActiveGraspIds(fig, handIdx):
    ids = Set()
    def addRef(ref):
        if not ref:
            return
        if isinstance(ref, str):
            ids.add(ref)
            return
        if truthy(get(ref, "id")) and isinstance(get(ref, "id"), str):
            ids.add(get(ref, "id"))
        obj = ref if get(ref, "isObject3D") else get(ref, "obj") if get(get(ref, "obj"), "isObject3D") else get(ref,
            "anchor") if get(get(ref, "anchor"), "isObject3D") else None
        o = obj
        while o:
            if get(get(get(o.userData, "nx"), "furniture"), "id"):
                ids.add(o.userData.nx.furniture.id)
            if get(get(get(o.userData, "nx"), "prop"), "id"):
                ids.add(o.userData.nx.prop.id)
            if truthy(o.name):
                ids.add(o.name)
            o = o.parent

    pose = fig.pose
    if isinstance(get(pose, "gripTargets"), list):
        for i in range(length(pose.gripTargets)):
            g = at(pose.gripTargets, i)
            if g and (nil(g.hand) or g.hand == handIdx):
                addRef(g)
    stHand = get(get(fig.state, "hands"), handIdx)
    if get(stHand, "grip"):
        addRef(stHand.grip)
    if get(stHand, "gripAnchor"):
        addRef(stHand.gripAnchor)
    pHand = get(get(pose, "hands"), handIdx)
    if get(pHand, "grip"):
        addRef(pHand.grip)
    if get(pHand, "gripAnchor"):
        addRef(pHand.gripAnchor)

    udGrasps = get(get(fig.root, "userData"), "activeGrasps")
    if truthy(udGrasps):
        if isinstance(udGrasps, list):
            for i in range(len(udGrasps)):
                g = at(udGrasps, i)
                if isinstance(g, str):
                    ids.add(g)
                elif g and (nil(g.hand) or g.hand == handIdx):
                    addRef(g)
        elif at(udGrasps, handIdx):
            addRef(udGrasps[handIdx])
    return ids

def isPairedDeskTopForHand(figRec, handIdx, f, sol, seatChair, surfById, surfaces):
    s = figRec.s
    # Case 1: occupied chair declares `pairedSurfaceId` owned by furniture `f`
    if get(get(seatChair, "tag"), "pairedSurfaceId"):
        surf = surfById.get(seatChair.tag.pairedSurfaceId)
        if surf and isAncestor(f.obj, surf.obj):
            if abs(sol.maxY - surf.topY) <= 0.015 * s:
                return True
    # Case 2: active hand has `elbowFloor` matching a support surface slab owned by `f`
    stHand = get(get(figRec.fig.state, "hands"), handIdx)
    pHand = get(get(figRec.fig.pose, "hands"), handIdx)
    elbowFloor = default(get(pHand, "floor") if nil(got := get(stHand, "elbowFloor")) else got, None)
    if not nil(elbowFloor):
        for i in range(len(surfaces)):
            surf = surfaces[i]
            if surf.type == "floor":
                continue
            if not isAncestor(f.obj, surf.obj):
                continue
            if abs(sol.maxY
                    - surf.topY) <= 0.015 * s and elbowFloor >= surf.topY - 0.01 * s and elbowFloor <= surf.topY + 0.08 * s:
                return True
    return False

def isChairExemptCapsule(ci):
    # torsoLower (2), upperArm (3,4), forearm (5,6), thigh (9,10), shin (11,12), foot (13,14)
    return ci == 2 or ci == 3 or ci == 4 or ci == 5 or ci == 6 or ci >= 9

def isMeshNarrowphaseHit(fig, ci, f, sol, inset):
    mesh = None
    if ci == 3 or ci == 4:
        mesh = get(undefined if nil(fig.arms) else at(fig.arms, ci - 3), "a")
    elif ci == 5 or ci == 6:
        mesh = get(undefined if nil(fig.arms) else at(fig.arms, ci - 5), "b")
    elif ci == 7 or ci == 8:
        mesh = get(get(undefined if nil(fig.arms) else at(fig.arms, ci - 7), "rig"), "mitt")
    elif ci == 9 or ci == 10:
        mesh = get(undefined if nil(fig.legs) else at(fig.legs, ci - 9), "a")
    elif ci == 11 or ci == 12:
        mesh = get(undefined if nil(fig.legs) else at(fig.legs, ci - 11), "b")
    if not mesh or not get(mesh, "isMesh") or not mesh.geometry:
        return True

    hx = (sol.localMax[0] - sol.localMin[0]) * 0.5
    hy = (sol.localMax[1] - sol.localMin[1]) * 0.5
    hz = (sol.localMax[2] - sol.localMin[2]) * 0.5
    minH = min_(hx, hy, hz)
    effInset = max_pair(0, min_pair(inset, minH * 0.5))
    if minH - effInset <= 0:
        return True

    probe = _probeCache.get(mesh.geometry)
    if not probe:
        probe = createTriangleBoxProbe(mesh.geometry)
        _probeCache.set(mesh.geometry, probe)
    _tmpMatA.copy(f.obj.matrixWorld).invert()
    _tmpMatB.multiplyMatrices(_tmpMatA, mesh.matrixWorld)
    _tmpBoxMin.set(sol.localMin[0], sol.localMin[1], sol.localMin[2])
    _tmpBoxMax.set(sol.localMax[0], sol.localMax[1], sol.localMax[2])
    return probe(_tmpMatB, _tmpBoxMin, _tmpBoxMax, effInset)

def separationFix(aCom, aId, bCom, bId, amount, moveFirstOnly=False):
    dx = aCom[0] - bCom[0]
    dz = aCom[1] - bCom[1]
    len_ = got if truthy(got := math.hypot(dx, dz)) else 1
    k = 1 if moveFirstOnly else 0.5
    return Obj(action="separate", ids=[aId, bId], world=[round(dx / len_ * amount * k), 0,
        round(dz / len_ * amount * k)])

# ── Gram–Schmidt Interpolated OBB & 9-Point Corner Extraction for Swept CCD ─
def fillCenterAndCorners(obbBuf, off, out):
    cx = obbBuf[off]
    cy = at(obbBuf, off + 1)
    cz = at(obbBuf, off + 2)
    u0x = obbBuf[off + 3] * obbBuf[off + 12]
    u0y = obbBuf[off + 4] * obbBuf[off + 12]
    u0z = obbBuf[off + 5] * obbBuf[off + 12]
    u1x = obbBuf[off + 6] * obbBuf[off + 13]
    u1y = obbBuf[off + 7] * obbBuf[off + 13]
    u1z = obbBuf[off + 8] * obbBuf[off + 13]
    u2x = obbBuf[off + 9] * obbBuf[off + 14]
    u2y = obbBuf[off + 10] * obbBuf[off + 14]
    u2z = obbBuf[off + 11] * obbBuf[off + 14]

    # Point 0: center
    out[0] = cx
    out[1] = cy
    out[2] = cz
    # Points 1..8: 8 OBB corners
    for i in range(8):
        s0 = 1 if u32(i) & 1 else -1
        s1 = 1 if u32(i) & 2 else -1
        s2 = 1 if u32(i) & 4 else -1
        k = (i + 1) * 3
        out[k] = cx + s0 * u0x + s1 * u1x + s2 * u2x
        out[k + 1] = cy + s0 * u0y + s1 * u1y + s2 * u2y
        out[k + 2] = cz + s0 * u0z + s1 * u1z + s2 * u2z

def interpolateOBB(a, oa, b, ob, t, out):
    omt = 1 - t
    out[0] = a[oa] * omt + b[ob] * t
    out[1] = a[oa + 1] * omt + b[ob + 1] * t
    out[2] = a[oa + 2] * omt + b[ob + 2] * t

    # u0 with antipodal sign alignment
    dot0 = a[oa + 3] * b[ob + 3] + a[oa + 4] * b[ob + 4] + a[oa + 5] * b[ob + 5]
    s0 = -1 if dot0 < 0 else 1
    u0x = a[oa + 3] * omt + b[ob + 3] * s0 * t
    u0y = a[oa + 4] * omt + b[ob + 4] * s0 * t
    u0z = a[oa + 5] * omt + b[ob + 5] * s0 * t
    l0 = math.hypot(u0x, u0y, u0z)
    if l0 < 1e-12:
        u0x = a[oa + 3]
        u0y = a[oa + 4]
        u0z = a[oa + 5]
        l0 = 1
    u0x = div(u0x, l0)
    u0y = div(u0y, l0)
    u0z = div(u0z, l0)

    # u1 orthogonalized via Gram-Schmidt against u0
    dot1 = a[oa + 6] * b[ob + 6] + a[oa + 7] * b[ob + 7] + a[oa + 8] * b[ob + 8]
    s1 = -1 if dot1 < 0 else 1
    u1x = a[oa + 6] * omt + b[ob + 6] * s1 * t
    u1y = a[oa + 7] * omt + b[ob + 7] * s1 * t
    u1z = a[oa + 8] * omt + b[ob + 8] * s1 * t
    proj = u1x * u0x + u1y * u0y + u1z * u0z
    u1x -= proj * u0x
    u1y -= proj * u0y
    u1z -= proj * u0z
    l1 = math.hypot(u1x, u1y, u1z)
    if l1 < 1e-12:
        # Pick arbitrary orthogonal vector
        if abs(u0x) < 0.9:
            u1x = 0
            u1y = -u0z
            u1z = u0y
        else:
            u1x = -u0z
            u1y = 0
            u1z = u0x
        l1 = got if truthy(got := math.hypot(u1x, u1y, u1z)) else 1
    u1x = div(u1x, l1)
    u1y = div(u1y, l1)
    u1z = div(u1z, l1)

    # u2 = u0 x u1 (orthonormal)
    u2x = u0y * u1z - u0z * u1y
    u2y = u0z * u1x - u0x * u1z
    u2z = u0x * u1y - u0y * u1x

    out[3] = u0x

    out[4] = u0y

    out[5] = u0z
    out[6] = u1x
    out[7] = u1y
    out[8] = u1z
    out[9] = u2x
    out[10] = u2y
    out[11] = u2z
    out[12] = a[oa + 12] * omt + b[ob + 12] * t
    out[13] = a[oa + 13] * omt + b[ob + 13] * t
    out[14] = a[oa + 14] * omt + b[ob + 14] * t
    return out

# ═════════════════════════════════════════════════════════════════════════════
# SECTION D: Public Collision State Snapshot, Auditor & Stateful Multi-Frame Probe
# ═════════════════════════════════════════════════════════════════════════════
def snapshotCollisionState(root=undefined, figures=undefined, out=None):
    """Captures a zero-GC reusable snapshot of all held/dynamic prop OBBs and figure
    skeletal capsules for frame-to-frame swept tunneling CCD (`SWEPT_TUNNELING_COLLISION`).
    """
    if figures is undefined:
        figures = None
    root.updateMatrixWorld(True)
    tags = collectTags(root)
    figs = discoverFigures(root, figures)

    snap = out or Obj(props=Map(), figures=Map(), _propPool=[], _figPool=[])
    snap.props.clear()
    snap.figures.clear()

    pSlot = 0
    for i in range(length(tags.props)):
        src = tags.props[i]
        obj, tag = src.obj, src.tag
        if not tag.held and not tag.dynamic:
            continue
        obb = at(snap._propPool, pSlot)
        if not obb:
            obb = Float64Array(OBB_STRIDE)
            put(snap._propPool, pSlot, obb)
        pSlot += 1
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
        packOBB(minX, tag.localMinY, minZ, maxX, tag.localMaxY, maxZ, obj.matrixWorld.elements, obb, 0)
        snap.props.set(tag.id, obb)

    for fi in range(len(figs)):
        rec = at(snap._figPool, fi)
        if not rec:
            rec = Obj(s=1, caps=Float64Array(FIG_CAP_COUNT * FIG_CAP_STRIDE))
            put(snap._figPool, fi, rec)
        info = extractFigureCapsules(figs[fi], rec.caps, 0)
        rec.s = info.s
        snap.figures.set(info.name, rec)

    return snap

def auditCollisions(root=undefined, opts=undefined):
    """Runs all 8 hard collision gates over `root` in its current pose.

    @param {THREE.Object3D} root
    @param {object} [opts] - `{ profile: 'default'|'hard'|'strict', limits, figures, previous,
      contactExemptions, figureSeats, floorFurnitureIds, interactions, figureMeshNarrowphase,
      skipFurnitureOverlap }`
    """
    global _colPropObbBuf, _colPropAabbBuf, _colFurnObbBuf, _colFurnAabbBuf, _colCandBuf, _colFigCapBuf
    if opts is undefined:
        opts = Obj()
    started = now()
    L = resolveCollisionLimits(opts)
    root.updateMatrixWorld(True)

    tags = collectTags(root)
    surfaces = resolveSurfaces(tags)
    propRes = resolveProps(tags, _colPropObbBuf, _colPropAabbBuf)
    props = propRes.props
    _colPropObbBuf = propRes.obbBuf
    _colPropAabbBuf = propRes.aabbBuf

    furnRes = resolveFurniture(tags, _colFurnObbBuf, _colFurnAabbBuf)
    furniture = furnRes.furniture
    solidEntries = furnRes.solidEntries
    _colFurnObbBuf = furnRes.obbBuf
    _colFurnAabbBuf = furnRes.aabbBuf

    figures = discoverFigures(root, opts.figures)
    contactExemptSet = buildExemptionSet(opts.contactExemptions)
    interactionMap = buildInteractionMap(opts.interactions)
    floorFurnSet = Set(opts.floorFurnitureIds) if isinstance(opts.floorFurnitureIds, list) else None

    violations = []
    def add(code=undefined, data=undefined, *_):
        violations.append(merge(Obj(code=code, severity="hard"), data))

    # Index surfaces & props and resolve support/stack relations
    propById = Map()
    for i in range(len(props)):
        propById.set(props[i].id, props[i])
    surfById = Map()
    for i in range(len(surfaces)):
        surfById.set(surfaces[i].id, surfaces[i])

    refScale = props[0].s if len(props) > 0 else surfaces[0].s if len(surfaces) > 0 else 1
    _colSurfGrid.clear(max_pair(0.5, 1.0 * refScale))
    for i in range(len(surfaces)):
        s = surfaces[i]
        _colSurfGrid.insert(i, s.minX, s.minZ, s.maxX, s.maxZ)
    _colCandBuf = ensureInt32(_colCandBuf, max_(len(surfaces), len(props), len(solidEntries), len(figures), 64))

    for pi in range(len(props)):
        p = props[pi]
        if p.tag.stackParentId:
            parent = propById.get(p.tag.stackParentId)
            if parent:
                p.stackParent = parent
                if not p.tag.held:
                    p.support = Obj(kind="stack", key="stack:" + text(parent.id))
            if not p.tag.held:
                continue
        if p.tag.held or p.tag.mounted:
            continue

        best = None
        if p.tag.restOn:
            s = surfById.get(p.tag.restOn)
            if s:
                inside = pointInConvex(p.com, s.poly, 1e-9)
                d = p.bottomY - s.topY
                best = Obj(surf=s, d=d, score=abs(d) + (0 if inside else 0.02))
        else:
            nCand = _colSurfGrid.queryInto(p.minX - 1e-3, p.minZ - 1e-3, p.maxX + 1e-3, p.maxZ + 1e-3, _colCandBuf)
            for ci in irange(nCand):
                s = at(surfaces, _colCandBuf[ci])
                inside = pointInConvex(p.com, s.poly, 1e-9)
                if not inside and not convexGap(p.baseHull, s.poly) < 0:
                    continue
                d = p.bottomY - s.topY
                if d < -0.05:
                    continue
                score = abs(d) + (0 if inside else 0.02)
                if not best or score < best.score:
                    best = Obj(surf=s, d=d, score=score)
        if best and best.d <= 0.25 * p.s:
            p.support = Obj(kind="surface", key="surface:" + text(best.surf.id), surf=best.surf)

    for pi in range(len(props)):
        cur = at(props, pi)
        hops = 0
        while cur and hops < 16:
            if get(cur.support, "surf"):
                props[pi].rootSurf = cur.support.surf
                break
            cur = cur.stackParent
            hops += 1

    def stackRelated(a, b):
        p = a
        k = 0
        while p and k < 16:
            if p == b:
                return True
            p = p.stackParent
            k += 1
        p = b
        k = 0
        while p and k < 16:
            if p == a:
                return True
            p = p.stackParent
            k += 1
        return False

    # Build spatial hash grids
    _colFurnGrid.clear(max_pair(0.4, 0.6 * refScale))
    for i in range(len(solidEntries)):
        sol = solidEntries[i]
        _colFurnGrid.insert(i, sol.minX, sol.minZ, sol.maxX, sol.maxZ)

    _colPropGrid.clear(max_pair(0.25, 0.5 * refScale))
    _colAllPropGrid.clear(max_pair(0.25, 0.5 * refScale))
    for i in range(len(props)):
        p = props[i]
        _colAllPropGrid.insert(i, p.minX, p.minZ, p.maxX, p.maxZ)
        if not p.tag.held:
            _colPropGrid.insert(i, p.minX, p.minZ, p.maxX, p.maxZ)

    # ── GATE 1: Parent-Furniture Solid Check (`PARENT_FURNITURE_CLIP`) ────────
    reportedParentSolid = Set()
    for pi in range(len(props)):
        p = props[pi]
        if p.tag.held:
            continue
        nCand = _colFurnGrid.queryInto(p.minX, p.minZ, p.maxX, p.maxZ, _colCandBuf)
        if nCand == 0:
            continue
        if nCand > 1:
            insertionSortSlice(_colCandBuf, nCand)
        reportedParentSolid.clear()

        for ci in irange(nCand):
            sol = at(solidEntries, _colCandBuf[ci])
            if sol.role == "enclosure":
                continue
            if p.minY > sol.maxY or p.maxY < sol.minY:
                continue
            f = furniture[sol.furnIdx]
            isParent = isAncestor(f.obj, p.obj) or p.rootSurf and isAncestor(f.obj, p.rootSurf.obj)
            if not isParent:
                continue
            if p.rootSurf and isSupportingSolid(sol, p, p.rootSurf, L.grounding):
                continue
            if isContactExempt(p.id, f.id, p.tag.allowContactWith, f.tag.allowContactWith, contactExemptSet):
                continue

            minSolHalf = min_(sol.h0, sol.h1, sol.h2)
            effSlack = min_pair(L.intersectionSlack, minSolHalf * 0.5) if minSolHalf > 0 else 0
            depth = satOBBScalar(_colPropObbBuf, p.obbOffset, _colFurnObbBuf, sol.obbOffset)
            if depth <= effSlack:
                continue

            tris = worldTris(p)
            hit = trisInsideBoxThinSafe(tris, _colFurnObbBuf, sol.obbOffset, L.intersectionSlack)
            if not hit:
                sOff = sol.obbOffset
                hit = pointInsidePropSolid(_colFurnObbBuf[sOff], _colFurnObbBuf[sOff + 1], _colFurnObbBuf[sOff + 2], p)
            if not hit:
                continue

            dedupKey = f"{text(f.idx)}:{text(sol.name)}"
            if reportedParentSolid.has(dedupKey):
                continue
            reportedParentSolid.add(dedupKey)
            add("PARENT_FURNITURE_CLIP", Obj(ids=[p.id, f.id], solid=sol.name, measured=round(depth), required=0,
                message=f"{text(p.id)} penetrates parent furniture {text(f.id)} ({text(sol.name)}) by {text(round(depth * 1000, 1))} mm",
                suggestedFix=separationFix(p.com, p.id, polygonCentroid(sol.hull), f.id, depth + 0.01 * p.s, True)))

    # ── GATE 2 (Standalone): Hardened Furniture-vs-Furniture Overlap ──────────
    if not opts.skipFurnitureOverlap:
        pairWorst = Map()
        for si in range(len(solidEntries)):
            sa = solidEntries[si]
            if sa.role == "enclosure":
                continue
            a = furniture[sa.furnIdx]
            nCand = _colFurnGrid.queryInto(sa.minX, sa.minZ, sa.maxX, sa.maxZ, _colCandBuf)
            for ci in irange(nCand):
                sb = at(solidEntries, _colCandBuf[ci])
                if sb.furnIdx <= sa.furnIdx or sb.role == "enclosure":
                    continue
                if sa.minY > sb.maxY or sa.maxY < sb.minY:
                    continue
                b = furniture[sb.furnIdx]
                if isContactExempt(a.id, b.id, a.tag.allowContactWith, b.tag.allowContactWith, contactExemptSet):
                    continue
                if isAncestor(a.obj, b.obj) or isAncestor(b.obj, a.obj):
                    continue
                depth = satOBBScalar(_colFurnObbBuf, sa.obbOffset, _colFurnObbBuf, sb.obbOffset)
                if depth <= 0:
                    continue
                key = sa.furnIdx * 1048576.0 + sb.furnIdx
                prev_2 = pairWorst.get(key)
                if not prev_2 or depth > prev_2.depth:
                    pairWorst.set(key, Obj(fa=a, fb=b, depth=depth, pair=[sa.name, sb.name]))
        for rec in pairWorst.values():
            a, b, worst, pair = rec.fa, rec.fb, rec.depth, rec.pair
            tol = L.cabinetryOverlap if a.tag.cabinetry or b.tag.cabinetry else L.furnitureOverlap
            if worst > tol:
                chair = a.tag.kind == "chair" or b.tag.kind == "chair"
                add("CHAIR_LEG_CLIP" if chair else "FURNITURE_OVERLAP", Obj(ids=[a.id, b.id], solids=pair,
                    measured=round(worst), required=tol,
                    message=f"{text(a.id)} ({text(pair[0])}) and {text(b.id)} ({text(pair[1])}) overlap by {text(round(worst * 1000, 1))} mm (limit {text(round(tol * 1000, 2))} mm)",
                    suggestedFix=separationFix(polygonCentroid(a.hull), a.id, polygonCentroid(b.hull), b.id,
                    worst + 0.01)))

    # ── GATES 3 & 4: Containment, 3D Full-Hull Overlap & Cross-Support Proximity ─
    maxPairPad = max_pair(L.gapFullHullIndependent, L.gapCrossSupport)
    for i in range(len(props)):
        a = props[i]
        if a.tag.held:
            continue
        pad = maxPairPad * a.s + 0.005
        nCand = _colPropGrid.queryInto(a.minX - pad, a.minZ - pad, a.maxX + pad, a.maxZ + pad, _colCandBuf, i)
        if nCand > 1:
            insertionSortSlice(_colCandBuf, nCand)

        for ci in irange(nCand):
            j = _colCandBuf[ci]
            b = props[j]
            if b.tag.held or stackRelated(a, b):
                continue
            if isContactExempt(a.id, b.id, a.tag.allowContactWith, b.tag.allowContactWith, contactExemptSet):
                continue

            s = min_pair(a.s, b.s)
            sameSupport = bool(a.support and b.support and a.support.key == b.support.key)
            aabbOverlap3D = a.minX <= b.maxX and a.maxX >= b.minX and a.minY <= b.maxY and a.maxY >= b.minY and a.minZ <= b.maxZ and a.maxZ >= b.minZ

            # Complete containment (PROP_CONTAINED_IN_SOLID): zero surface tri-tri intersections, witness strictly inside solid
            if aabbOverlap3D:
                depth = satOBBScalar(_colPropObbBuf, a.obbOffset, _colPropObbBuf, b.obbOffset)
                if depth > L.containmentSlack:
                    if countTriangleIntersections(worldTris(a), worldTris(b), 1) == 0:
                        aInB = propContainedInProp(a, b)
                        bInA = not aInB and propContainedInProp(b, a)
                        if aInB or bInA:
                            inner = a if aInB else b
                            outer = b if aInB else a
                            add("PROP_CONTAINED_IN_SOLID", Obj(ids=[inner.id, outer.id], measured=round(depth),
                                required=0,
                                message=f"{text(inner.id)} is completely contained inside solid {text(outer.id)}",
                                suggestedFix=separationFix(inner.com, inner.id, outer.com, outer.id,
                                depth + L.gapFullHullIndependent * s, True)))
                            continue

            # Same-support 3D full-hull overlap & crowding (PROP_FULL_HULL_OVERLAP)
            if sameSupport:
                if a.minY < b.maxY - L.intersectionSlack and b.minY < a.maxY - L.intersectionSlack:
                    row = bool(a.tag.shelfRow and a.tag.shelfRow == b.tag.shelfRow)
                    paired = bool(a.tag.pairedGroup and a.tag.pairedGroup == b.tag.pairedGroup)
                    needFull = (L.gapFullHullShelfRow if row else L.gapFullHullPaired if paired
                        else L.gapFullHullIndependent) * s
                    dxBox = max_(0, a.minX - b.maxX, b.minX - a.maxX)
                    dzBox = max_(0, a.minZ - b.maxZ, b.minZ - a.maxZ)
                    if dxBox * dxBox + dzBox * dzBox <= (needFull + 1e-4) * (needFull + 1e-4):
                        fg = convexGap(a.fullHull, b.fullHull)
                        if fg < -L.fullHullOverlapTol:
                            add("PROP_FULL_HULL_OVERLAP", Obj(ids=[a.id, b.id], measured=round(fg), required=0,
                                message=f"{text(a.id)} and {text(b.id)} upper/full 3D hulls overlap by {text(round(-fg * 1000, 1))} mm",
                                suggestedFix=separationFix(a.com, a.id, b.com, b.id, -fg + needFull)))
                        elif fg < needFull - 1e-6:
                            add("PROP_FULL_HULL_OVERLAP", Obj(ids=[a.id, b.id], measured=round(fg),
                                required=round(needFull),
                                message=f"{text(a.id)} and {text(b.id)} full hulls stand {text(round(fg * 1000, 1))} mm apart; {text(round(needFull * 1000, 1))} mm required",
                                suggestedFix=separationFix(a.com, a.id, b.com, b.id, needFull - fg + 0.005 * s)))
                continue

            # Cross-support proximity (PROP_CROSS_SUPPORT_PROXIMITY) — 3D AABB broadphase guarded
            needCross = L.gapCrossSupport * s
            if a.maxX + needCross < b.minX or b.maxX + needCross < a.minX or a.maxZ + needCross < b.minZ or b.maxZ + needCross < a.minZ or a.maxY + needCross < b.minY or b.maxY + needCross < a.minY:
                continue

            signedOv = satOBBSigned(_colPropObbBuf, a.obbOffset, _colPropObbBuf, b.obbOffset)
            sep = -signedOv
            if sep >= 0 and sep < needCross - 1e-6:
                add("PROP_CROSS_SUPPORT_PROXIMITY", Obj(ids=[a.id, b.id], measured=round(sep),
                    required=round(needCross),
                    message=f"cross-support props {text(a.id)} and {text(b.id)} come within {text(round(sep * 1000, 1))} mm; {text(round(needCross * 1000, 1))} mm required",
                    suggestedFix=separationFix(a.com, a.id, b.com, b.id, needCross - sep + 0.005 * s)))

    # Non-parent furniture OBB center enclosed inside a non-held prop (PROP_CONTAINED_IN_SOLID)
    for pi in range(len(props)):
        p = props[pi]
        if p.tag.held:
            continue
        nCand = _colFurnGrid.queryInto(p.minX, p.minZ, p.maxX, p.maxZ, _colCandBuf)
        if nCand == 0:
            continue
        if nCand > 1:
            insertionSortSlice(_colCandBuf, nCand)
        for ci in irange(nCand):
            sol = at(solidEntries, _colCandBuf[ci])
            if sol.role == "enclosure":
                continue
            if p.minY > sol.maxY or p.maxY < sol.minY:
                continue
            f = furniture[sol.furnIdx]
            if isAncestor(f.obj, p.obj) or p.rootSurf and isAncestor(f.obj, p.rootSurf.obj):
                continue
            if isContactExempt(p.id, f.id, p.tag.allowContactWith, f.tag.allowContactWith, contactExemptSet):
                continue

            depth = satOBBScalar(_colPropObbBuf, p.obbOffset, _colFurnObbBuf, sol.obbOffset)
            if depth <= L.containmentSlack:
                continue
            sOff = sol.obbOffset
            if not trisInsideBoxThinSafe(worldTris(p), _colFurnObbBuf, sOff,
                    L.intersectionSlack) and pointInsidePropSolid(_colFurnObbBuf[sOff], _colFurnObbBuf[sOff + 1],
                    _colFurnObbBuf[sOff + 2], p):
                add("PROP_CONTAINED_IN_SOLID", Obj(ids=[p.id, f.id], solid=sol.name, measured=round(depth), required=0,
                    message=f"furniture solid {text(f.id)} ({text(sol.name)}) is completely enclosed inside {text(p.id)}",
                    suggestedFix=separationFix(p.com, p.id, polygonCentroid(sol.hull), f.id, depth + 0.02 * p.s, True)))

    # ── GATE 5: Held / Dynamic Prop Solid Collision (`HELD_PROP_INTERSECTION`) ─
    reportedHeldFurn = Set()
    for pi in range(len(props)):
        p = props[pi]
        if not p.tag.held:
            continue

        # 5a. Held prop vs ALL furniture solids
        nFurn = _colFurnGrid.queryInto(p.minX, p.minZ, p.maxX, p.maxZ, _colCandBuf)
        if nFurn > 1:
            insertionSortSlice(_colCandBuf, nFurn)
        reportedHeldFurn.clear()
        for ci in irange(nFurn):
            sol = at(solidEntries, _colCandBuf[ci])
            if sol.role == "enclosure" or reportedHeldFurn.has(sol.furnIdx):
                continue
            if p.minY > sol.maxY or p.maxY < sol.minY:
                continue
            f = furniture[sol.furnIdx]
            if isContactExempt(p.id, f.id, p.tag.allowContactWith, f.tag.allowContactWith, contactExemptSet):
                continue

            minSolHalf = min_(sol.h0, sol.h1, sol.h2)
            effSlack = min_pair(L.heldIntersectionSlack, minSolHalf * 0.5) if minSolHalf > 0 else 0
            depth = satOBBScalar(_colPropObbBuf, p.obbOffset, _colFurnObbBuf, sol.obbOffset)
            if depth <= effSlack:
                continue

            tris = worldTris(p)
            hit = trisInsideBoxThinSafe(tris, _colFurnObbBuf, sol.obbOffset, L.heldIntersectionSlack)
            if not hit:
                sOff = sol.obbOffset
                hit = pointInsidePropSolid(_colFurnObbBuf[sOff], _colFurnObbBuf[sOff + 1], _colFurnObbBuf[sOff + 2], p)
            if not hit:
                continue

            reportedHeldFurn.add(sol.furnIdx)
            add("HELD_PROP_INTERSECTION", Obj(ids=[p.id, f.id], solid=sol.name, measured=round(depth), required=0,
                message=f"held prop {text(p.id)} intersects {text(f.id)} ({text(sol.name)}) by {text(round(depth * 1000, 1))} mm",
                suggestedFix=separationFix(p.com, p.id, polygonCentroid(sol.hull), f.id, depth + 0.01 * p.s, True)))

        # 5b. Held prop vs ALL non-exempt props (resting or other held)
        nProps = _colAllPropGrid.queryInto(p.minX, p.minZ, p.maxX, p.maxZ, _colCandBuf)
        if nProps > 1:
            insertionSortSlice(_colCandBuf, nProps)
        for ci in irange(nProps):
            qi = _colCandBuf[ci]
            if qi == pi:
                continue
            q = props[qi]
            if q.tag.held and qi < pi:
                continue
            if p.minY > q.maxY or p.maxY < q.minY:
                continue
            if isContactExempt(p.id, q.id, p.tag.allowContactWith, q.tag.allowContactWith, contactExemptSet):
                continue

            depth = satOBBScalar(_colPropObbBuf, p.obbOffset, _colPropObbBuf, q.obbOffset)
            if p.stackParent == q or q.stackParent == p:
                if depth <= L.heldContactSlack:
                    continue
            if depth <= L.heldIntersectionSlack:
                continue

            hit = countTriangleIntersections(worldTris(p), worldTris(q), 1) > 0 or propContainedInProp(p,
                q) or propContainedInProp(q, p)
            if not hit:
                continue

            add("HELD_PROP_INTERSECTION", Obj(ids=[p.id, q.id], measured=round(depth), required=0,
                message=f"held prop {text(p.id)} intersects {text(q.id)} by {text(round(depth * 1000, 1))} mm",
                suggestedFix=separationFix(p.com, p.id, q.com, q.id, depth + 0.01 * p.s, True)))

    # ── Extract 15 Skeletal Capsules Per Figure (Shared by Gates 6, 7, 8) ─────
    nFigs = len(figures)
    _colFigCapBuf = ensureFloat64(_colFigCapBuf, max_pair(1, nFigs) * FIG_CAP_COUNT * FIG_CAP_STRIDE)
    figRecs = [undefined] * nFigs
    for fi in range(nFigs):
        rec = extractFigureCapsules(figures[fi], _colFigCapBuf, fi * FIG_CAP_COUNT * FIG_CAP_STRIDE)
        rec.seatChair = resolveSeatChair(rec, furniture, opts)
        rec.graspIds = [collectActiveGraspIds(rec.fig, 0), collectActiveGraspIds(rec.fig, 1)]
        figRecs[fi] = rec

    # ── GATE 6: Figure-to-Solid Collision (`FIGURE_SOLID_COLLISION`) ──────────
    for fi in range(nFigs):
        fRec = figRecs[fi]
        s = fRec.s
        base = fRec.baseOffset
        reportedPair = Set()

        for ci in range(FIG_CAP_COUNT):
            o = base + ci * FIG_CAP_STRIDE
            r = at(_colFigCapBuf, o + 6)
            if r <= 0:
                continue
            ax = _colFigCapBuf[o]
            ay = at(_colFigCapBuf, o + 1)
            az = at(_colFigCapBuf, o + 2)
            bx = at(_colFigCapBuf, o + 3)
            by = at(_colFigCapBuf, o + 4)
            bz = at(_colFigCapBuf, o + 5)
            cMinX = (ax if ax < bx else bx) - r
            cMaxX = (ax if ax > bx else bx) + r
            cMinY = (ay if ay < by else by) - r
            cMaxY = (ay if ay > by else by) + r
            cMinZ = (az if az < bz else bz) - r
            cMaxZ = (az if az > bz else bz) + r

            nCand = _colFurnGrid.queryInto(cMinX, cMinZ, cMaxX, cMaxZ, _colCandBuf)
            if nCand == 0:
                continue
            if nCand > 1:
                insertionSortSlice(_colCandBuf, nCand)

            isUpperArm = ci == 3 or ci == 4
            isForearm = ci == 5 or ci == 6
            isHand = ci == 7 or ci == 8
            isFoot = ci == 13 or ci == 14
            handIdx = ci - 3 if isUpperArm else ci - 5 if isForearm else ci - 7 if isHand else -1
            thresh = r - L.figureSolidSlack * s

            for si in irange(nCand):
                sol = at(solidEntries, _colCandBuf[si])
                if sol.role == "enclosure":
                    continue
                if cMinY > sol.maxY or cMaxY < sol.minY:
                    continue
                f = furniture[sol.furnIdx]

                # Exemption 1: Occupied seat chair
                if fRec.seatChair and same(fRec.seatChair.idx, f.idx) and isChairExemptCapsule(ci):
                    continue
                # Exemption 2: Active grasp for this specific hand
                if isHand and fRec.graspIds[handIdx].has(f.id):
                    continue
                # Exemption 3: Optional floor furniture plinths/steps for feet
                if isFoot and floorFurnSet and floorFurnSet.has(f.id):
                    continue
                # Exemption 4: Explicit contact exemptions
                if contactExemptSet and contactExemptSet.has(f"{text(fRec.name)}|{text(f.id)}"):
                    continue

                dSq = distSegmentOBBSq(ax, ay, az, bx, by, bz, _colFurnObbBuf, sol.obbOffset)
                if thresh <= 0 or dSq >= thresh * thresh:
                    continue

                dist = math.sqrt(dSq)
                pen = r - dist

                # Exemption 5: Paired desk/table top slab for arm/elbow/hand sleeve rest band ONLY
                # Core bone MUST stay >= sol.maxY - figureCoreBoneSlack * s; sleeve compression allowed <= figureSleeveRestBand * s
                if (isUpperArm or isForearm or isHand) and isPairedDeskTopForHand(fRec, handIdx, f, sol, fRec.seatChair,
                        surfById, surfaces):
                    minBoneY = ay if ay < by else by
                    if minBoneY >= sol.maxY - L.figureCoreBoneSlack * s and pen <= L.figureSleeveRestBand * s:
                        continue

                if opts.figureMeshNarrowphase and not isMeshNarrowphaseHit(fRec.fig, ci, f, sol,
                        L.figureSolidSlack * s):
                    continue

                pairKey = f"{text(f.idx)}:{ci}:{text(sol.name)}"
                if reportedPair.has(pairKey):
                    continue
                reportedPair.add(pairKey)
                add("FIGURE_SOLID_COLLISION", Obj(ids=[fRec.name, f.id], part=FIG_CAP_NAMES[ci], solid=sol.name,
                    measured=round(pen), required=round(L.figureSolidSlack * s),
                    message=f"{text(fRec.name)}.{text(FIG_CAP_NAMES[ci])} penetrates {text(f.id)} ({text(sol.name)}) by {text(round(pen * 1000, 1))} mm",
                    suggestedFix=separationFix([(ax + bx) * 0.5, (az + bz) * 0.5], fRec.name, polygonCentroid(sol.hull),
                    f.id, pen + 0.02 * s, True)))

    # ── GATE 7: Figure-to-Figure Collision (`FIGURE_FIGURE_COLLISION`) ────────
    if nFigs >= 2:
        _colFigGrid.clear(max_pair(0.8, 1.0 * refScale))
        for fi in range(nFigs):
            f = figRecs[fi]
            if not is_finite(f.minX):
                continue
            _colFigGrid.insert(fi, f.minX, f.minZ, f.maxX, f.maxZ)

        for fi in range(nFigs):
            a = figRecs[fi]
            if not is_finite(a.minX):
                continue
            pad = L.figureFigureMinGap * a.s + 0.05
            nCand = _colFigGrid.queryInto(a.minX - pad, a.minZ - pad, a.maxX + pad, a.maxZ + pad, _colCandBuf, fi)
            if nCand > 1:
                insertionSortSlice(_colCandBuf, nCand)

            for k in irange(nCand):
                fj = _colCandBuf[k]
                b = figRecs[fj]
                if not is_finite(b.minX):
                    continue
                minS = min_pair(a.s, b.s)
                baseGap = L.figureFigureMinGap * minS
                if a.minY - baseGap > b.maxY or a.maxY + baseGap < b.minY:
                    continue

                interRule = interactionMap.get(f"{text(a.name)}|{text(b.name)}") if interactionMap else None
                worstDeficit = 0
                worstInfo = None

                for ci in range(FIG_CAP_COUNT):
                    oa = a.baseOffset + ci * FIG_CAP_STRIDE
                    rA = at(_colFigCapBuf, oa + 6)
                    if rA <= 0:
                        continue
                    ax1 = _colFigCapBuf[oa]
                    ay1 = at(_colFigCapBuf, oa + 1)
                    az1 = at(_colFigCapBuf, oa + 2)
                    bx1 = at(_colFigCapBuf, oa + 3)
                    by1 = at(_colFigCapBuf, oa + 4)
                    bz1 = at(_colFigCapBuf, oa + 5)
                    aMinX = ax1 if ax1 < bx1 else bx1
                    aMaxX = ax1 if ax1 > bx1 else bx1
                    aMinY = ay1 if ay1 < by1 else by1
                    aMaxY = ay1 if ay1 > by1 else by1
                    aMinZ = az1 if az1 < bz1 else bz1
                    aMaxZ = az1 if az1 > bz1 else bz1
                    aIsHand = ci == 7 or ci == 8
                    nameA = FIG_CAP_NAMES[ci]

                    for cj in range(FIG_CAP_COUNT):
                        ob = b.baseOffset + cj * FIG_CAP_STRIDE
                        rB = at(_colFigCapBuf, ob + 6)
                        if rB <= 0:
                            continue
                        gapReq = baseGap
                        if interRule:
                            if interRule.allow.size > 0 and interRule.allow.has(f"{text(nameA)}|{text(FIG_CAP_NAMES[cj])}"):
                                gapReq = -interRule.maxPenetration * minS
                            elif interRule.handToHand and aIsHand and (cj == 7 or cj == 8):
                                gapReq = 0
                        need = max_pair(0, rA + rB + gapReq)

                        ax2 = _colFigCapBuf[ob]
                        ay2 = at(_colFigCapBuf, ob + 1)
                        az2 = at(_colFigCapBuf, ob + 2)
                        bx2 = at(_colFigCapBuf, ob + 3)
                        by2 = at(_colFigCapBuf, ob + 4)
                        bz2 = at(_colFigCapBuf, ob + 5)
                        if aMinX - need > (ax2 if ax2 > bx2 else bx2) or aMaxX + need < (ax2 if ax2 < bx2 else bx2):
                            continue
                        if aMinY - need > (ay2 if ay2 > by2 else by2) or aMaxY + need < (ay2 if ay2 < by2 else by2):
                            continue
                        if aMinZ - need > (az2 if az2 > bz2 else bz2) or aMaxZ + need < (az2 if az2 < bz2 else bz2):
                            continue

                        dSq = distSegmentSegmentSq(ax1, ay1, az1, bx1, by1, bz1, ax2, ay2, az2, bx2, by2, bz2)
                        if dSq < need * need - 1e-12:
                            actualGap = math.sqrt(dSq) - rA - rB
                            deficit = gapReq - actualGap
                            if deficit > worstDeficit:
                                worstDeficit = deficit
                                worstInfo = Obj(ci=ci, cj=cj, actualGap=actualGap, gapReq=gapReq)

                if worstInfo:
                    add("FIGURE_FIGURE_COLLISION", Obj(ids=[a.name, b.name], parts=[FIG_CAP_NAMES[worstInfo.ci],
                        FIG_CAP_NAMES[worstInfo.cj]], measured=round(worstInfo.actualGap),
                        required=round(worstInfo.gapReq),
                        message=f"{text(a.name)}.{text(FIG_CAP_NAMES[worstInfo.ci])} and {text(b.name)}.{text(FIG_CAP_NAMES[worstInfo.cj])} clearance is {text(round(worstInfo.actualGap * 1000, 1))} mm ({text(round(worstInfo.gapReq * 1000, 1))} mm required)",
                        suggestedFix=separationFix([a.hipsX, a.hipsZ], a.name, [b.hipsX, b.hipsZ], b.name,
                        worstDeficit + 0.03 * minS)))

    # ── GATE 8: Swept Frame-to-Frame Tunneling CCD (`SWEPT_TUNNELING_COLLISION`) ─
    prev = opts.previous
    if prev and truthy(prev.props) and truthy(prev.figures):
        bisectSteps = max_pair(1, i32(L.sweptBisectSteps))

        # 8a. Held / dynamic props swept against furniture solids
        for pi in range(len(props)):
            p = props[pi]
            if not p.tag.held and not p.tag.dynamic:
                continue
            prevObb = prev.props.get(p.id)
            if not prevObb:
                continue

            fillCenterAndCorners(prevObb, 0, _prevCorners)
            fillCenterAndCorners(_colPropObbBuf, p.obbOffset, _curCorners)

            maxDisp = 0
            sMinX = math.inf
            sMinY = math.inf
            sMinZ = math.inf
            sMaxX = -math.inf
            sMaxY = -math.inf
            sMaxZ = -math.inf
            for k in range(9):
                o = k * 3
                px = _prevCorners[o]
                py = _prevCorners[o + 1]
                pz = _prevCorners[o + 2]
                qx = _curCorners[o]
                qy = _curCorners[o + 1]
                qz = _curCorners[o + 2]
                d = math.hypot(qx - px, qy - py, qz - pz)
                if d > maxDisp:
                    maxDisp = d
                if px < sMinX:
                    sMinX = px
                if px > sMaxX:
                    sMaxX = px
                if py < sMinY:
                    sMinY = py
                if py > sMaxY:
                    sMaxY = py
                if pz < sMinZ:
                    sMinZ = pz
                if pz > sMaxZ:
                    sMaxZ = pz
                if qx < sMinX:
                    sMinX = qx
                if qx > sMaxX:
                    sMaxX = qx
                if qy < sMinY:
                    sMinY = qy
                if qy > sMaxY:
                    sMaxY = qy
                if qz < sMinZ:
                    sMinZ = qz
                if qz > sMaxZ:
                    sMaxZ = qz
            if maxDisp <= L.sweptMinDisplacement:
                continue

            margin = L.sweptMargin
            nCand = _colFurnGrid.queryInto(sMinX - margin, sMinZ - margin, sMaxX + margin, sMaxZ + margin, _colCandBuf)
            if nCand == 0:
                continue
            if nCand > 1:
                insertionSortSlice(_colCandBuf, nCand)

            reportedFurn = Set()
            for ci in irange(nCand):
                sol = at(solidEntries, _colCandBuf[ci])
                if sol.role == "enclosure" or reportedFurn.has(sol.furnIdx):
                    continue
                if sMinY - margin > sol.maxY or sMaxY + margin < sol.minY:
                    continue
                f = furniture[sol.furnIdx]
                if isContactExempt(p.id, f.id, p.tag.allowContactWith, f.tag.allowContactWith, contactExemptSet):
                    continue

                earliestEnter = math.inf
                bestMid = -1
                for k in range(9):
                    o = k * 3
                    ox = _prevCorners[o]
                    oy = _prevCorners[o + 1]
                    oz = _prevCorners[o + 2]
                    dx = _curCorners[o] - ox
                    dy = _curCorners[o + 1] - oy
                    dz = _curCorners[o + 2] - oz
                    if raycastOBBInterval(ox, oy, oz, dx, dy, dz, _colFurnObbBuf, sol.obbOffset, 0, 0, 1):
                        tEn = _rayIntervalOut[0]
                        tEx = _rayIntervalOut[1]
                        if tEn < earliestEnter:
                            earliestEnter = tEn
                            bestMid = 0.5 * (tEn + tEx)
                if bestMid < 0:
                    continue

                # Confirm via Gram-Schmidt interpolated OBB SAT at slab midpoint and bisect to refine TOI
                interpolateOBB(prevObb, 0, _colPropObbBuf, p.obbOffset, bestMid, _interpObb)
                midDepth = satOBBScalar(_interpObb, 0, _colFurnObbBuf, sol.obbOffset)
                if midDepth <= 0:
                    continue

                lo = 0
                hi = bestMid
                for step in range(bisectSteps):
                    mid = 0.5 * (lo + hi)
                    interpolateOBB(prevObb, 0, _colPropObbBuf, p.obbOffset, mid, _interpObb)
                    if satOBBScalar(_interpObb, 0, _colFurnObbBuf, sol.obbOffset) > 0:
                        hi = mid
                    else:
                        lo = mid

                reportedFurn.add(sol.furnIdx)
                add("SWEPT_TUNNELING_COLLISION", Obj(ids=[p.id, f.id], solid=sol.name, toi=round(hi, 4),
                    measured=round(maxDisp), required=round(L.sweptMinDisplacement),
                    message=f"prop {text(p.id)} tunneled through {text(f.id)} ({text(sol.name)}) at toi={text(round(hi, 3))} (disp {text(round(maxDisp * 1000, 1))} mm)",
                    suggestedFix=Obj(action="rerouteTrajectory", id=p.id, avoid=f.id, toi=round(hi, 4))))

        # 8b. Figure limbs swept against furniture solids (2-triangle swept ribbon + distSegmentOBBSq bisection)
        for fi in range(nFigs):
            fRec = figRecs[fi]
            prevFig = prev.figures.get(fRec.name)
            if not prevFig:
                continue
            s = fRec.s
            curBase = fRec.baseOffset
            prevCaps = prevFig.caps
            reportedSwept = Set()

            for ci in range(FIG_CAP_COUNT):
                oc = curBase + ci * FIG_CAP_STRIDE
                op = ci * FIG_CAP_STRIDE
                rC = at(_colFigCapBuf, oc + 6)
                rP = prevCaps[op + 6]
                if rC <= 0 or rP <= 0:
                    continue

                p0x = prevCaps[op]
                p0y = prevCaps[op + 1]
                p0z = prevCaps[op + 2]
                q0x = prevCaps[op + 3]
                q0y = prevCaps[op + 4]
                q0z = prevCaps[op + 5]
                p1x = _colFigCapBuf[oc]
                p1y = at(_colFigCapBuf, oc + 1)
                p1z = at(_colFigCapBuf, oc + 2)
                q1x = at(_colFigCapBuf, oc + 3)
                q1y = at(_colFigCapBuf, oc + 4)
                q1z = at(_colFigCapBuf, oc + 5)

                dP = math.hypot(p1x - p0x, p1y - p0y, p1z - p0z)
                dQ = math.hypot(q1x - q0x, q1y - q0y, q1z - q0z)
                maxDisp = dP if dP > dQ else dQ
                if maxDisp <= L.sweptMinDisplacement:
                    continue

                r = rC if rC < rP else rP
                infl = max_pair(0, r - L.figureSolidSlack * s)
                threshSq = infl * infl

                pad = r + L.sweptMargin
                sMinX = min_(p0x, q0x, p1x, q1x) - pad
                sMaxX = max_(p0x, q0x, p1x, q1x) + pad
                sMinY = min_(p0y, q0y, p1y, q1y) - pad
                sMaxY = max_(p0y, q0y, p1y, q1y) + pad
                sMinZ = min_(p0z, q0z, p1z, q1z) - pad
                sMaxZ = max_(p0z, q0z, p1z, q1z) + pad

                nCand = _colFurnGrid.queryInto(sMinX, sMinZ, sMaxX, sMaxZ, _colCandBuf)
                if nCand == 0:
                    continue
                if nCand > 1:
                    insertionSortSlice(_colCandBuf, nCand)

                isUpperArm = ci == 3 or ci == 4
                isForearm = ci == 5 or ci == 6
                isHand = ci == 7 or ci == 8
                isFoot = ci == 13 or ci == 14
                handIdx = ci - 3 if isUpperArm else ci - 5 if isForearm else ci - 7 if isHand else -1

                for si in irange(nCand):
                    sol = at(solidEntries, _colCandBuf[si])
                    if sol.role == "enclosure":
                        continue
                    if sMinY > sol.maxY or sMaxY < sol.minY:
                        continue
                    f = furniture[sol.furnIdx]

                    if fRec.seatChair and same(fRec.seatChair.idx, f.idx) and isChairExemptCapsule(ci):
                        continue
                    if isHand and fRec.graspIds[handIdx].has(f.id):
                        continue
                    if isFoot and floorFurnSet and floorFurnSet.has(f.id):
                        continue
                    if contactExemptSet and contactExemptSet.has(f"{text(fRec.name)}|{text(f.id)}"):
                        continue

                    if (isUpperArm or isForearm or isHand) and isPairedDeskTopForHand(fRec, handIdx, f, sol,
                            fRec.seatChair, surfById, surfaces):
                        minBoneY = min_(p0y, q0y, p1y, q1y)
                        if minBoneY >= sol.maxY - L.figureCoreBoneSlack * s:
                            continue

                    # Transform ribbon quad vertices into solid OBB local frame and run 2-triangle triBoxOverlap
                    sOff_2 = sol.obbOffset
                    cx = _colFurnObbBuf[sOff_2]
                    cy = at(_colFurnObbBuf, sOff_2 + 1)
                    cz = at(_colFurnObbBuf, sOff_2 + 2)
                    u0x = at(_colFurnObbBuf, sOff_2 + 3)
                    u0y = at(_colFurnObbBuf, sOff_2 + 4)
                    u0z = at(_colFurnObbBuf, sOff_2 + 5)
                    u1x = at(_colFurnObbBuf, sOff_2 + 6)
                    u1y = at(_colFurnObbBuf, sOff_2 + 7)
                    u1z = at(_colFurnObbBuf, sOff_2 + 8)
                    u2x = at(_colFurnObbBuf, sOff_2 + 9)
                    u2y = at(_colFurnObbBuf, sOff_2 + 10)
                    u2z = at(_colFurnObbBuf, sOff_2 + 11)
                    hx = _colFurnObbBuf[sOff_2 + 12] + infl
                    hy = _colFurnObbBuf[sOff_2 + 13] + infl
                    hz = _colFurnObbBuf[sOff_2 + 14] + infl

                    lp0x = (p0x - cx) * u0x + (p0y - cy) * u0y + (p0z - cz) * u0z
                    lp0y = (p0x - cx) * u1x + (p0y - cy) * u1y + (p0z - cz) * u1z
                    lp0z = (p0x - cx) * u2x + (p0y - cy) * u2y + (p0z - cz) * u2z

                    lq0x = (q0x - cx) * u0x + (q0y - cy) * u0y + (q0z - cz) * u0z
                    lq0y = (q0x - cx) * u1x + (q0y - cy) * u1y + (q0z - cz) * u1z
                    lq0z = (q0x - cx) * u2x + (q0y - cy) * u2y + (q0z - cz) * u2z

                    lp1x = (p1x - cx) * u0x + (p1y - cy) * u0y + (p1z - cz) * u0z
                    lp1y = (p1x - cx) * u1x + (p1y - cy) * u1y + (p1z - cz) * u1z
                    lp1z = (p1x - cx) * u2x + (p1y - cy) * u2y + (p1z - cz) * u2z

                    lq1x = (q1x - cx) * u0x + (q1y - cy) * u0y + (q1z - cz) * u0z
                    lq1y = (q1x - cx) * u1x + (q1y - cy) * u1y + (q1z - cz) * u1z
                    lq1z = (q1x - cx) * u2x + (q1y - cy) * u2y + (q1z - cz) * u2z

                    ribbonHit = triBoxOverlap(0, 0, 0, hx, hy, hz, lp0x, lp0y, lp0z, lq0x, lq0y, lq0z, lq1x, lq1y,
                        lq1z) or triBoxOverlap(0, 0, 0, hx, hy, hz, lp0x, lp0y, lp0z, lq1x, lq1y, lq1z, lp1x, lp1y,
                        lp1z)
                    if not ribbonHit:
                        continue

                    # Find exact hit parameter in [0, 1] using endpoint/midpoint slab rays + midplane crossings, then bisect
                    def testAt(t):
                        omt = 1 - t
                        return distSegmentOBBSq(p0x * omt + p1x * t, p0y * omt + p1y * t, p0z * omt + p1z * t,
                            q0x * omt + q1x * t, q0y * omt + q1y * t, q0z * omt + q1z * t, _colFurnObbBuf,
                            sOff_2) < threshSq

                    tHit = -1
                    # Check slab midpoints of p0->p1, q0->q1, and midpoint trajectory
                    m0x = 0.5 * (p0x + q0x)
                    m0y = 0.5 * (p0y + q0y)
                    m0z = 0.5 * (p0z + q0z)
                    m1x = 0.5 * (p1x + q1x)
                    m1y = 0.5 * (p1y + q1y)
                    m1z = 0.5 * (p1z + q1z)
                    if raycastOBBInterval(m0x, m0y, m0z, m1x - m0x, m1y - m0y, m1z - m0z, _colFurnObbBuf, sOff_2, infl,
                            0, 1):
                        tm = 0.5 * (_rayIntervalOut[0] + _rayIntervalOut[1])
                        if testAt(tm):
                            tHit = tm
                    if tHit < 0 and raycastOBBInterval(p0x, p0y, p0z, p1x - p0x, p1y - p0y, p1z - p0z, _colFurnObbBuf,
                            sOff_2, infl, 0, 1):
                        tm = 0.5 * (_rayIntervalOut[0] + _rayIntervalOut[1])
                        if testAt(tm):
                            tHit = tm
                    if tHit < 0 and raycastOBBInterval(q0x, q0y, q0z, q1x - q0x, q1y - q0y, q1z - q0z, _colFurnObbBuf,
                            sOff_2, infl, 0, 1):
                        tm = 0.5 * (_rayIntervalOut[0] + _rayIntervalOut[1])
                        if testAt(tm):
                            tHit = tm
                    if tHit < 0:
                        # Check thin-axis midplane crossings of midpoint + uniform grid fallback
                        dm0 = 0.5 * (lp1x + lq1x) - 0.5 * (lp0x + lq0x)
                        dm1 = 0.5 * (lp1y + lq1y) - 0.5 * (lp0y + lq0y)
                        dm2 = 0.5 * (lp1z + lq1z) - 0.5 * (lp0z + lq0z)
                        if abs(dm0) > 1e-12:
                            tc = div(-0.5 * (lp0x + lq0x), dm0)
                            if tc >= 0 and tc <= 1 and testAt(tc):
                                tHit = tc
                        if tHit < 0 and abs(dm1) > 1e-12:
                            tc = div(-0.5 * (lp0y + lq0y), dm1)
                            if tc >= 0 and tc <= 1 and testAt(tc):
                                tHit = tc
                        if tHit < 0 and abs(dm2) > 1e-12:
                            tc = div(-0.5 * (lp0z + lq0z), dm2)
                            if tc >= 0 and tc <= 1 and testAt(tc):
                                tHit = tc
                        if tHit < 0:
                            steps = i32(1 << (min_pair(4, bisectSteps) & 31) & 0xFFFFFFFF)
                            for k in range(1, steps + 1):
                                tc = div(k, steps)
                                if testAt(tc):
                                    tHit = tc
                                    break
                    if tHit < 0:
                        continue

                    lo = 0
                    hi = tHit
                    for step in range(bisectSteps):
                        mid = 0.5 * (lo + hi)
                        if testAt(mid):
                            hi = mid
                        else:
                            lo = mid

                    key = f"{text(f.idx)}:{ci}:{text(sol.name)}"
                    if reportedSwept.has(key):
                        continue
                    reportedSwept.add(key)
                    add("SWEPT_TUNNELING_COLLISION", Obj(ids=[fRec.name, f.id], part=FIG_CAP_NAMES[ci], solid=sol.name,
                        toi=round(hi, 4), measured=round(maxDisp), required=round(L.sweptMinDisplacement),
                        message=f"{text(fRec.name)}.{text(FIG_CAP_NAMES[ci])} swept through {text(f.id)} ({text(sol.name)}) at toi={text(round(hi, 3))} (disp {text(round(maxDisp * 1000, 1))} mm)",
                        suggestedFix=Obj(action="rerouteLimb", id=fRec.name, part=FIG_CAP_NAMES[ci], avoid=f.id,
                        toi=round(hi, 4))))

    counts = Obj()
    for i in range(len(violations)):
        c = violations[i].code
        counts[c] = (at(counts, c) or 0) + 1

    return Obj(ok=len(violations) == 0, violations=violations, counts=counts, stats=Obj(props=len(props),
        furniture=length(furniture), solids=len(solidEntries), figures=nFigs, ms=round(now() - started, 2)))

def createCollisionProbe(opts=undefined):
    """Stateful multi-frame collision probe with halo window support (`coreStart` / `coreEnd`)
    for single-threaded and P-core parallel chunked timelines (`parallel_worker.mjs`).

    Halo frames strictly update the previous-frame snapshot without emitting violations
    so chunk-boundary swept tunneling CCD matches single-threaded evaluation identically.
    """
    if opts is undefined:
        opts = Obj()
    coreStart = default(opts.coreStart, -math.inf)
    coreEnd = default(opts.coreEnd, math.inf)
    auditOpts = merge(opts)
    remove_key(auditOpts, "coreStart")
    remove_key(auditOpts, "coreEnd")
    remove_key(auditOpts, "previous")

    # Validate profile upfront so misconfigured probes fail immediately
    resolveCollisionLimits(auditOpts)

    violations = []
    counts = Obj()
    prevSnap = None
    hasPrev = False
    framesSampled = 0
    haloFramesSampled = 0

    def sample(root, figures=None, frame=undefined, *_):
        nonlocal prevSnap, hasPrev, framesSampled, haloFramesSampled
        if frame is undefined:
            frame = None
        inCore = True if nil(frame) else number(frame) >= coreStart and number(frame) < coreEnd
        if inCore:
            framesSampled += 1
            res = auditCollisions(root, merge(auditOpts, figures=auditOpts.figures if nil(figures) else figures,
                previous=prevSnap if hasPrev else None))
            for i in range(length(res.violations)):
                v = res.violations[i] if nil(frame) else merge(res.violations[i], frame=frame)
                violations.append(v)
                counts[v.code] = (at(counts, v.code) or 0) + 1
        else:
            haloFramesSampled += 1
        prevSnap = snapshotCollisionState(root, auditOpts.figures if nil(figures) else figures, prevSnap)
        hasPrev = True

    def resetPrevious(*_):
        nonlocal hasPrev
        hasPrev = False

    def report(*_):
        return Obj(ok=len(violations) == 0, violations=violations, counts=merge(counts), framesSampled=framesSampled,
            haloFramesSampled=haloFramesSampled)

    return Obj(sample=sample, resetPrevious=resetPrevious, report=report)

