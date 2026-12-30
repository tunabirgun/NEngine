# SPDX-License-Identifier: MIT
# Translated from src/validation/physical_borders.js. Do not edit.
"""NEngine Physical Borders, Enclosures & Spatial Containment Auditor (Pure CPU)

Enforces 5 deterministic hard containment codes with exact world-space
`suggestedFix` vectors under arbitrary scale, yaw, offset, and reflections:
  - WALL_PENETRATION         (hard `tagWall` halfspaces & interior slabs with openings)
  - BORDER_BREACH            (explicit `tagBorder` planes, slabs & 2D segments)
  - ENCLOSURE_BREACH         (room & compartment `tagEnclosure` polygons, pockets & arches)
  - CEILING_CLEARANCE_BREACH (room `tagEnclosure` maxY ceiling clearance)
  - EXCLUSION_ZONE_BREACH    (box, extruded polygon & cylinder `tagExclusionZone`)

Zero circular imports: depends ONLY on `../core/three.js`, `./geometry.js`,
and `./spatial_tags.js`. Designed for zero steady-state GC via module-scoped
typed-array scratch buffers.
"""
import math
from ..js import (Float32Array, Float64Array, Map, Obj, Set, at, default, div, fill, freeze_data, get, i32, includes,
    irange, iround, is_finite, length, map_with, max_ as js_max_, max_pair, merge, min_ as js_min_, min_pair, nil,
    now as js_now, planar_length, power, put, rem as js_rem, reverse, same, slice_of, take, text, truthy, u32,
    undefined, whole)
from ..core.three import THREE
from .geometry import (convexHull2D, polygonArea, polygonCentroid, pointInConvex, distPointSegment, distPointPolygon,
    OBB_STRIDE, packOBB, obbWorldAABB, obbFromBox, obbCorners, satOBBScalar, triBoxOverlap)
from .spatial_tags import collectTags, localComOf

BORDER_VIOLATION_CODES = freeze_data(["WALL_PENETRATION", "BORDER_BREACH", "ENCLOSURE_BREACH",
    "CEILING_CLEARANCE_BREACH", "EXCLUSION_ZONE_BREACH"])

BORDER_LIMITS = freeze_data(Obj(wallPenetration=0.002, mountPenetration=0.002, openingJambSlack=0.002,
    enclosureSlack=0.002, ceilingClearance=0.002, exclusionSlack=0.002, corridorWallClearance=0.390,
    corridorPortalJambClearance=0.250, corridorOpenEdgeClearance=0.200, openEdgeLimbOverhang=0.150, fixMargin=0.010))

def now():
    return js_now() if not False else js_now()

def round(x, d=undefined, *_):
    if d is undefined:
        d = 4
    f = power(10, d)
    return div(iround(x * f), f)

def isAncestor(a, o):
    p = o
    while p:
        if p == a:
            return True
        p = p.parent
    return False

# Module-scoped zero-GC scratch buffers
_sdOut = Float64Array(6)
_sdAux = Float64Array(6)
_figBuf = Float64Array(11 * 5)
_obbCornersBuf = Float64Array(8 * 3)
_zoneObbScratch = Float64Array(OBB_STRIDE)
_zoneAabbScratch = Float64Array(6)
_tmpVec = THREE.Vector3()
_invMatScratch = THREE.Matrix4()
_identityElements = Float64Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1])

_standalonePropObb = Float64Array(128 * OBB_STRIDE)
_standalonePropAabb = Float64Array(128 * 6)
_standaloneFurnObb = Float64Array(128 * OBB_STRIDE)
_standaloneFurnAabb = Float64Array(128 * 6)

FIGURE_PART_NAMES = freeze_data(["head", "torso", "pelvis", "rightFoot", "leftFoot", "rightShoulder", "leftShoulder",
    "rightElbow", "leftElbow", "rightHand", "leftHand"])

FALLBACK_PART_NAMES = freeze_data(["feet", "torso", "head"])

def ensureFloat64(buf, minLen):
    if length(buf) >= minLen:
        return buf
    cap = length(buf)
    while cap < minLen:
        cap = i32(u32(cap) << 1 & 0xFFFFFFFF)
    return Float64Array(cap)

def uniformScale(e):
    det = e[0] * (e[5] * e[10] - e[6] * e[9]) - e[4] * (e[1] * e[10] - e[2] * e[9]) + e[8] * (e[1] * e[6] - e[2] * e[5])
    return got if truthy(got := math.cbrt(abs(det))) else 1

def applyXYZ(e, x, y, z):
    return [e[0] * x + e[4] * y + e[8] * z + e[12], e[1] * x + e[5] * y + e[9] * z + e[13],
        e[2] * x + e[6] * y + e[10] * z + e[14]]

def applyXZ(e, x, y, z):
    return [e[0] * x + e[4] * y + e[8] * z + e[12], e[2] * x + e[6] * y + e[10] * z + e[14]]

def edgePriority(cls):
    if cls == "solid":
        return 2
    if cls == "open":
        return 1
    return 0

# ── Low-Level Pure-CPU Zero-GC Math Helpers ─────────────────────────────────
def pointInPolygon2D(px, pz, polyFlat, n=undefined):
    """Even-odd ray-cast 2D point-in-polygon test with `<= 1e-9` boundary inclusion.
    Handles BOTH convex and concave/non-convex polygons with zero allocations.
    `polyFlat` is `[x0, z0, x1, z1, ...]` with `n` vertices.
    """
    if n is undefined:
        n = i32(whole(len(polyFlat) / 2))
    if n < 3:
        return False
    inside = False
    i = 0
    j = n - 1
    while i < n:
        ax = polyFlat[j * 2]
        az = polyFlat[j * 2 + 1]
        bx = polyFlat[i * 2]
        bz = polyFlat[i * 2 + 1]

        # Exact boundary inclusion (<= 1e-9)
        dx = bx - ax
        dz = bz - az
        len2 = dx * dx + dz * dz
        t = 0
        if len2 > 1e-18:
            t = ((px - ax) * dx + (pz - az) * dz) / len2
            if t < 0:
                t = 0
            elif t > 1:
                t = 1
        cx = ax + t * dx - px
        cz = az + t * dz - pz
        if cx * cx + cz * cz <= 1e-18:
            return True

        # Even-odd horizontal ray cast (+X)
        if (az > pz) != (bz > pz):
            xInt = ax + div((pz - az) * (bx - ax), bz - az)
            if px < xInt:
                inside = not inside
        j = (i := i + 1) - 1
    return inside

def polygonSignedDistance2D(px, pz, polyFlat, edgeClasses=None, n=undefined, out=undefined):
    """Signed distance from `(px, pz)` to a simple 2D polygon (convex OR concave).
    Positive inside, negative outside, 0 on boundary.
    Writes `[signedDist, pushX, pushZ, edgeIdx, closestX, closestZ]` into `out`
    where `(pushX, pushZ)` is a unit vector pointing INWARD into the polygon.
    """
    if n is undefined:
        n = i32(whole(len(polyFlat) / 2))
    if out is undefined:
        out = Float64Array(6)
    if n < 3:
        out[0] = -math.inf
        out[1] = 0
        out[2] = 0
        out[3] = -1
        out[4] = px
        out[5] = pz
        return out

    area2 = 0
    bestDist2 = math.inf
    bestEdge = 0
    bestCx = polyFlat[0]
    bestCz = polyFlat[1]
    bestPrio = -1

    for i in irange(n):
        j = i + 1 if i + 1 < n else 0
        ax = polyFlat[i * 2]
        az = polyFlat[i * 2 + 1]
        bx = polyFlat[j * 2]
        bz = polyFlat[j * 2 + 1]
        area2 += ax * bz - bx * az

        dx = bx - ax
        dz = bz - az
        len2 = dx * dx + dz * dz
        t = 0
        if len2 > 1e-18:
            t = ((px - ax) * dx + (pz - az) * dz) / len2
            if t < 0:
                t = 0
            elif t > 1:
                t = 1
        cx = ax + t * dx
        cz = az + t * dz
        vx = px - cx
        vz = pz - cz
        dist2 = vx * vx + vz * vz
        prio = edgePriority(edgeClasses[i]) if truthy(edgeClasses) else 0

        if dist2 < bestDist2 - 1e-12 or abs(dist2 - bestDist2) <= 1e-12 and prio > bestPrio:
            bestDist2 = dist2
            bestEdge = i
            bestCx = cx
            bestCz = cz
            bestPrio = prio

    dist = math.sqrt(bestDist2)
    inside = pointInPolygon2D(px, pz, polyFlat, n)
    signedDist = dist if inside else -dist

    pushX = 0
    pushZ = 0
    if dist > 1e-12:
        inv = 1 / dist
        if inside:
            pushX = (px - bestCx) * inv
            pushZ = (pz - bestCz) * inv
        else:
            pushX = (bestCx - px) * inv
            pushZ = (bestCz - pz) * inv
    else:
        j = bestEdge + 1 if bestEdge + 1 < n else 0
        dx = polyFlat[j * 2] - polyFlat[bestEdge * 2]
        dz = polyFlat[j * 2 + 1] - polyFlat[bestEdge * 2 + 1]
        len_ = got if truthy(got := planar_length(dx, dz)) else 1
        orient = 1 if area2 >= 0 else -1
        pushX = -orient * dz / len_
        pushZ = orient * dx / len_

    out[0] = signedDist
    out[1] = pushX
    out[2] = pushZ
    out[3] = bestEdge
    out[4] = bestCx
    out[5] = bestCz
    return out

def pointInWallOpening(u, v, d, op, slack=undefined, wallTol=undefined):
    """Tests whether a wall-frame point `(u, v, d)` is exempted by wall opening `op`.
    Supports rectangular and semicircular arched openings, plus opening-kind depth rules:
      - `'doorway' | 'portal'`: full pass-through (any `d`)
      - `'niche' | 'alcove'`:   exempt iff `d >= -recessDepth - wallTol`
      - `'window'`:             exempt iff `recessDepth > 0 && d >= -recessDepth - wallTol`
    """
    if slack is undefined:
        slack = BORDER_LIMITS.openingJambSlack
    if wallTol is undefined:
        wallTol = BORDER_LIMITS.wallPenetration
    if not op:
        return False
    eps = BORDER_LIMITS.openingJambSlack if nil(slack) else slack
    wTol = BORDER_LIMITS.wallPenetration if nil(wallTol) else wallTol
    kind = op.kind if truthy(op.kind) else "niche" if op.recessDepth > 0 else "doorway"
    recessDepth = op.recessDepth if is_finite(op.recessDepth) else 0

    if kind == "doorway" or kind == "portal":
        pass
    elif kind == "niche" or kind == "alcove":
        # Full pass-through
        if d < -recessDepth - wTol:
            return False
    elif kind == "window":
        if not (recessDepth > 0 and d >= -recessDepth - wTol):
            return False
    else:
        return False

    u0 = op.u if is_finite(op.u) else (op.u0
        + op.u1) * 0.5 if is_finite(op.u0) and is_finite(op.u1) else op.x if is_finite(op.x) else 0
    vMin = op.v if is_finite(op.v) else op.v0 if is_finite(op.v0) else op.y if is_finite(op.y) else op.sill if is_finite(op.sill) else 0
    w = op.w if is_finite(op.w) else op.width if is_finite(op.width) else abs(op.u1
        - op.u0) if is_finite(op.u0) and is_finite(op.u1) else 0
    h = op.h if is_finite(op.h) else op.height if is_finite(op.height) else abs(op.v1
        - op.v0) if is_finite(op.v0) and is_finite(op.v1) else 0

    if w <= 0 or h <= 0:
        return False
    hw = w * 0.5
    vMax = vMin + h

    if u < u0 - hw - eps or u > u0 + hw + eps:
        return False
    if v < vMin - eps or v > vMax + eps:
        return False

    if truthy(op.arch):
        r = op.archRadius if is_finite(op.archRadius) else hw
        springY = op.springY if is_finite(op.springY) else vMax - r
        if v > springY:
            du = u - u0
            dv = v - springY
            rLim = r + eps
            if du * du + dv * dv > rLim * rLim:
                return False
    return True

def extractFigureVolumes(obj, outBuf=undefined):
    """Extracts world-space body collision spheres for a human figure into caller-supplied
    `outBuf` (stride 5: `[x, y, z, radius, roleFlag]`).
      - `roleFlag = 0`: core/stance (head, torso, pelvis, feet)
      - `roleFlag = 1`: limb/extremity (shoulders, elbows, wrists/hands)
    Returns the number of spheres written (up to 11 for articulated figures, 3 fallback
    for synthetic test figures without `fig.state`, 0 if `obj` is not a figure).
    """
    if outBuf is undefined:
        outBuf = Float64Array(11 * 5)
    if not obj or not obj.userData:
        return 0
    fig = obj.userData.figure or None
    isFig = bool(fig or obj.userData.nxFigure or get(obj.userData, "isHumanFigure"))
    if not isFig:
        return 0

    rootE = obj.matrixWorld.elements
    worldS = uniformScale(rootE)
    figScale = default(get(obj.userData.figureMetrics, "s") if nil(got := get(fig, "scale")) else got, 1)
    build = default(get(fig, "build"), 1)
    S = worldS * figScale

    count = 0
    def pushSphere(x, y, z, r, role):
        nonlocal count
        o = count * 5
        if o + 5 > len(outBuf):
            return
        outBuf[o] = x
        outBuf[o + 1] = y
        outBuf[o + 2] = z
        outBuf[o + 3] = r
        outBuf[o + 4] = role
        count += 1

    state = get(fig, "state") or None
    if state and (isinstance(state.feet, list) or isinstance(state.hands, list)):
        pe = _identityElements if fig.stateSpace == "world" else rootE if fig.stateSpace == "local" else obj.parent.matrixWorld.elements if obj.parent else _identityElements

        # 0: Head (role 0)
        if get(fig.head, "matrixWorld"):
            he = fig.head.matrixWorld.elements
            headTagR = get(get(get(fig.head.userData, "nx"), "head"), "radius")
            headR = headTagR * S if is_finite(headTagR) else 0.125 * S
            pushSphere(he[12], he[13], he[14], headR, 0)
        else:
            hx = rootE[0] * 0 + rootE[4] * (1.62 * figScale) + rootE[8] * 0 + rootE[12]
            hy = rootE[1] * 0 + rootE[5] * (1.62 * figScale) + rootE[9] * 0 + rootE[13]
            hz = rootE[2] * 0 + rootE[6] * (1.62 * figScale) + rootE[10] * 0 + rootE[14]
            pushSphere(hx, hy, hz, 0.125 * S, 0)

        # 1: Torso / chest (role 0)
        if get(fig.thoracic, "matrixWorld"):
            te = fig.thoracic.matrixWorld.elements
            tx = te[4] * 0.16 + te[12]
            ty = te[5] * 0.16 + te[13]
            tz = te[6] * 0.16 + te[14]
            pushSphere(tx, ty, tz, 0.15 * min_pair(1.15, build) * S, 0)
        else:
            tx = rootE[4] * (1.28 * figScale) + rootE[12]
            ty = rootE[5] * (1.28 * figScale) + rootE[13]
            tz = rootE[6] * (1.28 * figScale) + rootE[14]
            pushSphere(tx, ty, tz, 0.15 * S, 0)

        # 2: Pelvis / hips (role 0)
        if get(fig.hips, "matrixWorld"):
            peH = fig.hips.matrixWorld.elements
            pushSphere(peH[12], peH[13], peH[14], 0.14 * min_pair(1.15, build) * S, 0)
        else:
            px = rootE[4] * (0.94 * figScale) + rootE[12]
            py = rootE[5] * (0.94 * figScale) + rootE[13]
            pz = rootE[6] * (0.94 * figScale) + rootE[14]
            pushSphere(px, py, pz, 0.14 * S, 0)

        # 3..4: Feet (role 0)
        for i in range(2):
            f = get(state.feet, i)
            if f and truthy(f.contact):
                cx = f.contact.x
                cy = f.contact.y
                cz = f.contact.z
                wx = pe[0] * cx + pe[4] * cy + pe[8] * cz + pe[12]
                wy = pe[1] * cx + pe[5] * cy + pe[9] * cz + pe[13] + 0.045 * S
                wz = pe[2] * cx + pe[6] * cy + pe[10] * cz + pe[14]
                pushSphere(wx, wy, wz, 0.07 * S, 0)

        # 5..10: Shoulders, elbows, wrists/hands (role 1)
        for i in range(2):
            h = get(state.hands, i)
            if h and h.shoulder:
                sx = h.shoulder.x
                sy = h.shoulder.y
                sz = h.shoulder.z
                pushSphere(pe[0] * sx + pe[4] * sy + pe[8] * sz + pe[12], pe[1] * sx + pe[5] * sy + pe[9] * sz + pe[13],
                    pe[2] * sx + pe[6] * sy + pe[10] * sz + pe[14], 0.065 * S, 1)
        for i in range(2):
            h = get(state.hands, i)
            if h and h.elbow:
                ex = h.elbow.x
                ey = h.elbow.y
                ez = h.elbow.z
                pushSphere(pe[0] * ex + pe[4] * ey + pe[8] * ez + pe[12], pe[1] * ex + pe[5] * ey + pe[9] * ez + pe[13],
                    pe[2] * ex + pe[6] * ey + pe[10] * ez + pe[14], 0.055 * S, 1)
        for i in range(2):
            h = get(state.hands, i)
            pt = get(h, "grasp") or get(h, "wrist")
            if pt:
                gx = pt.x
                gy = pt.y
                gz = pt.z
                pushSphere(pe[0] * gx + pe[4] * gy + pe[8] * gz + pe[12], pe[1] * gx + pe[5] * gy + pe[9] * gz + pe[13],
                    pe[2] * gx + pe[6] * gy + pe[10] * gz + pe[14], 0.055 * S, 1)
        return count

    # Clean 3-sphere fallback for synthetic test figures without `fig.state`
    figHeight = default(get(obj.userData.figureMetrics, "height"), figScale * 1.72)
    fs = figHeight / 1.72
    rScale = worldS * fs

    # 0: Feet/stance
    pushSphere(rootE[4] * (0.08 * fs) + rootE[12], rootE[5] * (0.08 * fs) + rootE[13],
        rootE[6] * (0.08 * fs) + rootE[14], 0.12 * rScale, 0)
    # 1: Pelvis/torso
    pushSphere(rootE[4] * (0.96 * fs) + rootE[12], rootE[5] * (0.96 * fs) + rootE[13],
        rootE[6] * (0.96 * fs) + rootE[14], 0.16 * rScale, 0)
    # 2: Head
    pushSphere(rootE[4] * (1.60 * fs) + rootE[12], rootE[5] * (1.60 * fs) + rootE[13],
        rootE[6] * (1.60 * fs) + rootE[14], 0.125 * rScale, 0)
    return count

# ── World-Frame Transform Helpers (Exact Cofactor Normal + Directional Scales) ─
def buildWorldPlaneFrame(e, ptLocal, nlLocal, tangentLocal=None):
    """Builds an orthonormal world-space wall/border frame `(u_w, v_w, n_w)` with
    exact cofactor normal transform `n_w = normalize(sign(det M) * cof(M) * n_l)`
    and exact directional scales `(s_u, s_v, s_n)`.
    """
    px = ptLocal[0]
    py = 0 if len(ptLocal) == 2 else ptLocal[1]
    pz = ptLocal[1] if len(ptLocal) == 2 else ptLocal[2]

    nlx = nlLocal[0]
    nly = 0 if len(nlLocal) == 2 else nlLocal[1]
    nlz = nlLocal[1] if len(nlLocal) == 2 else nlLocal[2]
    nLenL = got if truthy(got := math.hypot(nlx, nly, nlz)) else 1
    nlx /= nLenL
    nly /= nLenL
    nlz /= nLenL

    # Local vertical v_l and right-handed tangent u_l = v_l x n_l
    vlx = vly = vlz = undefined
    if abs(nly) > 0.999:
        vlx = 0
        vly = 0
        vlz = 1
    else:
        vlx = 0
        vly = 1
        vlz = 0
    ulx = uly = ulz = undefined
    if truthy(tangentLocal):
        ulx = tangentLocal[0]
        uly = 0 if len(tangentLocal) == 2 else tangentLocal[1]
        ulz = tangentLocal[1] if len(tangentLocal) == 2 else tangentLocal[2]
        dotUN = ulx * nlx + uly * nly + ulz * nlz
        ulx -= dotUN * nlx
        uly -= dotUN * nly
        ulz -= dotUN * nlz
        uLen = got_2 if truthy(got_2 := math.hypot(ulx, uly, ulz)) else 1
        ulx /= uLen
        uly /= uLen
        ulz /= uLen
    else:
        # v_l x n_l
        ulx = vly * nlz - vlz * nly
        uly = vlz * nlx - vlx * nlz
        ulz = vlx * nly - vly * nlx
        uLen = got_3 if truthy(got_3 := math.hypot(ulx, uly, ulz)) else 1
        ulx /= uLen
        uly /= uLen
        ulz /= uLen
    # Re-orthogonalize v_l = n_l x u_l
    vlx = nly * ulz - nlz * uly
    vly = nlz * ulx - nlx * ulz
    vlz = nlx * uly - nly * ulx
    vLenL = got_4 if truthy(got_4 := math.hypot(vlx, vly, vlz)) else 1
    vlx /= vLenL
    vly /= vLenL
    vlz /= vLenL

    # Exact cofactor matrix of upper-left 3x3 M
    c00 = e[5] * e[10] - e[6] * e[9]
    c10 = e[6] * e[8] - e[4] * e[10]
    c20 = e[4] * e[9] - e[5] * e[8]

    c01 = e[9] * e[2] - e[10] * e[1]
    c11 = e[10] * e[0] - e[8] * e[2]
    c21 = e[8] * e[1] - e[9] * e[0]

    c02 = e[1] * e[6] - e[2] * e[5]
    c12 = e[2] * e[4] - e[0] * e[6]
    c22 = e[0] * e[5] - e[1] * e[4]

    det = e[0] * c00 + e[1] * c10 + e[2] * c20
    absDet = abs(det)
    sgn = -1 if det < 0 else 1

    # n_w = normalize(sign(det M) * cof(M) * n_l)
    cnx = sgn * (c00 * nlx + c01 * nly + c02 * nlz)
    cny = sgn * (c10 * nlx + c11 * nly + c12 * nlz)
    cnz = sgn * (c20 * nlx + c21 * nly + c22 * nlz)
    cnLen = got_5 if truthy(got_5 := math.hypot(cnx, cny, cnz)) else 1
    nwx = cnx / cnLen
    nwy = cny / cnLen
    nwz = cnz / cnLen
    sn = absDet / cnLen if absDet > 1e-18 else 1

    # Transform u_l and v_l via M and orthonormalize against n_w
    uwx = e[0] * ulx + e[4] * uly + e[8] * ulz
    uwy = e[1] * ulx + e[5] * uly + e[9] * ulz
    uwz = e[2] * ulx + e[6] * uly + e[10] * ulz
    su = got_6 if truthy(got_6 := math.hypot(uwx, uwy, uwz)) else 1
    uDotN = uwx * nwx + uwy * nwy + uwz * nwz
    uwx -= uDotN * nwx
    uwy -= uDotN * nwy
    uwz -= uDotN * nwz
    uwLen = got_7 if truthy(got_7 := math.hypot(uwx, uwy, uwz)) else 1
    uwx /= uwLen
    uwy /= uwLen
    uwz /= uwLen

    vwx = e[0] * vlx + e[4] * vly + e[8] * vlz
    vwy = e[1] * vlx + e[5] * vly + e[9] * vlz
    vwz = e[2] * vlx + e[6] * vly + e[10] * vlz
    sv = got_8 if truthy(got_8 := math.hypot(vwx, vwy, vwz)) else 1
    vDotN = vwx * nwx + vwy * nwy + vwz * nwz
    vDotU = vwx * uwx + vwy * uwy + vwz * uwz
    vwx -= vDotN * nwx + vDotU * uwx
    vwy -= vDotN * nwy + vDotU * uwy
    vwz -= vDotN * nwz + vDotU * uwz
    vwLen = got_9 if truthy(got_9 := math.hypot(vwx, vwy, vwz)) else 1
    vwx /= vwLen
    vwy /= vwLen
    vwz /= vwLen

    ox = e[0] * px + e[4] * py + e[8] * pz + e[12]
    oy = e[1] * px + e[5] * py + e[9] * pz + e[13]
    oz = e[2] * px + e[6] * py + e[10] * pz + e[14]

    return Obj(ox=ox, oy=oy, oz=oz, uwx=uwx, uwy=uwy, uwz=uwz, vwx=vwx, vwy=vwy, vwz=vwz, nwx=nwx, nwy=nwy, nwz=nwz,
        su=su, sv=sv, sn=sn, s=got_10 if truthy(got_10 := math.cbrt(absDet)) else 1)

def scaleOpenings(openings, su, sv, sn):
    if not isinstance(openings, list) or len(openings) == 0:
        return None
    out = [undefined] * len(openings)
    for i in range(len(openings)):
        op = openings[i]
        uLocal = op.u if is_finite(op.u) else (op.u0
            + op.u1) * 0.5 if is_finite(op.u0) and is_finite(op.u1) else op.x if is_finite(op.x) else 0
        vLocal = op.v if is_finite(op.v) else op.v0 if is_finite(op.v0) else op.y if is_finite(op.y) else op.sill if is_finite(op.sill) else 0
        wLocal = op.w if is_finite(op.w) else op.width if is_finite(op.width) else abs(op.u1
            - op.u0) if is_finite(op.u0) and is_finite(op.u1) else 0
        hLocal = op.h if is_finite(op.h) else op.height if is_finite(op.height) else abs(op.v1
            - op.v0) if is_finite(op.v0) and is_finite(op.v1) else 0
        rdLocal = op.recessDepth if is_finite(op.recessDepth) else 0
        archR = op.archRadius * su if is_finite(op.archRadius) else wLocal * 0.5 * su
        springY = op.springY * sv if is_finite(op.springY) else vLocal * sv + hLocal * sv - archR
        out[i] = Obj(id=op.id if truthy(op.id) else f"opening.{i}", kind=op.kind if truthy(op.kind) else "niche"
            if rdLocal > 0 else "doorway", u=uLocal * su, v=vLocal * sv, w=wLocal * su, h=hLocal * sv,
            arch=bool(truthy(op.arch)), archRadius=archR, springY=springY, recessDepth=rdLocal * sn)
    return out

def resolvePlaneBorder(obj, tag, isWall):
    e = obj.matrixWorld.elements
    point = tag.point
    normal = tag.normal
    tangent = tag.tangent if truthy(tag.tangent) else None
    mode = tag.mode or "halfspace" if isWall else "slab" if tag.kind == "slab" else "halfspace"
    thickness = max_pair(0, tag.thickness) if is_finite(tag.thickness) else 0
    uMin = tag.uMin if is_finite(tag.uMin) else -math.inf
    uMax = tag.uMax if is_finite(tag.uMax) else math.inf
    yMin = tag.yMin if is_finite(tag.yMin) else -math.inf
    yMax = tag.yMax if is_finite(tag.yMax) else math.inf
    borderKind = ("wall_slab" if mode == "slab"
        else "wall") if isWall else f"border_{text(tag.kind if truthy(tag.kind) else "plane")}"

    if not isWall and tag.kind == "segment":
        a = tag.a
        b = tag.b
        dx = b[0] - a[0]
        dz = b[1] - a[1]
        segLen = got if truthy(got := planar_length(dx, dz)) else 1
        tx = dx / segLen
        tz = dz / segLen
        # Left normal of a->b in XZ (matches CCW inward normal [-dz/L, 0, dx/L])
        lnx = -tz
        lnz = tx
        side = tag.side or ("both" if thickness > 0 else "left")

        uMin = 0
        uMax = segLen
        if side == "right":
            point = [b[0], 0, b[1]]
            normal = [-lnx, 0, -lnz]
            tangent = [-tx, 0, -tz]
            mode = "slab" if thickness > 0 else "halfspace"
        elif side == "both":
            # Center slab on segment centerline by shifting reference plane by +thickness/2 along left normal
            halfT = thickness * 0.5
            point = [a[0] + lnx * halfT, 0, a[1] + lnz * halfT]
            normal = [lnx, 0, lnz]
            tangent = [tx, 0, tz]
            mode = "slab"
        else:
            # side === 'left'
            point = [a[0], 0, a[1]]
            normal = [lnx, 0, lnz]
            tangent = [tx, 0, tz]
            mode = "slab" if thickness > 0 else "halfspace"
        borderKind = "border_segment"

    frame = buildWorldPlaneFrame(e, point, normal, tangent)
    appliesTo = tag.appliesTo if isinstance(tag.appliesTo, list) else None
    appliesFurniture = not truthy(appliesTo) or includes(appliesTo, "furniture")
    appliesProps = not truthy(appliesTo) or includes(appliesTo, "props")
    appliesCorridors = not truthy(appliesTo) or includes(appliesTo, "corridors")
    appliesFigures = not truthy(appliesTo) or includes(appliesTo, "figures")

    return merge(Obj(id=tag.id, obj=obj, tag=tag, isWall=isWall, code="WALL_PENETRATION" if isWall else "BORDER_BREACH",
        borderKind=borderKind, mode=mode, thicknessW=thickness * frame.sn, isZeroSlab=mode == "slab" and thickness
        * frame.sn <= 1e-6, uMinW=uMin * frame.su if is_finite(uMin) else -math.inf,
        uMaxW=uMax * frame.su if is_finite(uMax) else math.inf, yMinW=yMin * frame.sv if is_finite(yMin) else -math.inf,
        yMaxW=yMax * frame.sv if is_finite(yMax) else math.inf, openingsW=scaleOpenings(tag.openings, frame.su,
        frame.sv, frame.sn), ignore=tag.ignore if isinstance(tag.ignore, list) else [],
        appliesFurniture=appliesFurniture, appliesProps=appliesProps, appliesCorridors=appliesCorridors,
        appliesFigures=appliesFigures), frame)

# ── Standalone Context Resolution Helpers (when called with context === null) ─
def getPropWorldTris(rec):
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

def resolveSurfacesLocal(tags):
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
            classes = [at(tag.classes, js_rem(2 * n - 2 - j, n)) for j, _ in enumerate(classes)]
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
            maxX=maxX, minZ=minZ, maxZ=maxZ, topY=applyXYZ(e, cx, tag.topY, cz)[1], area=abs(polygonArea(poly)))
    return out

def resolvePropsLocal(tags):
    global _standalonePropObb, _standalonePropAabb
    list_ = tags.props
    n = len(list_)
    _standalonePropObb = ensureFloat64(_standalonePropObb, n * OBB_STRIDE)
    _standalonePropAabb = ensureFloat64(_standalonePropAabb, n * 6)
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
        packOBB(minX, tag.localMinY, minZ, maxX, tag.localMaxY, maxZ, e, _standalonePropObb, obbOffset)
        obbWorldAABB(_standalonePropObb, obbOffset, _standalonePropAabb, aabbOffset)

        rec = Obj(idx=idx, id=tag.id, obj=obj, tag=tag, e=e, s=s, baseHull=baseHull, fullHull=fullHull, upright=upright,
            com=applyXZ(e, lx, tag.localMinY, lz), bottomY=applyXYZ(e, lx, tag.localMinY, lz)[1], topY=applyXYZ(e, lx,
            tag.localMaxY, lz)[1], obbOffset=obbOffset, aabbOffset=aabbOffset, minX=_standalonePropAabb[aabbOffset],
            minY=_standalonePropAabb[aabbOffset + 1], minZ=_standalonePropAabb[aabbOffset + 2],
            maxX=_standalonePropAabb[aabbOffset + 3], maxY=_standalonePropAabb[aabbOffset + 4],
            maxZ=_standalonePropAabb[aabbOffset + 5], support=None, stackParent=None, _tris=None)
        if not upright:
            tris = getPropWorldTris(rec)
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
    return out

def resolveFurnitureLocal(tags):
    global _standaloneFurnObb, _standaloneFurnAabb
    list_ = tags.furniture
    totalSolids = 0
    for i in range(len(list_)):
        totalSolids += length(list_[i].tag.solids)
    _standaloneFurnObb = ensureFloat64(_standaloneFurnObb, totalSolids * OBB_STRIDE)
    _standaloneFurnAabb = ensureFloat64(_standaloneFurnAabb, totalSolids * 6)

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
            packOBB(sol.min[0], sol.min[1], sol.min[2], sol.max[0], sol.max[1], sol.max[2], e, _standaloneFurnObb,
                obbOffset)
            obbWorldAABB(_standaloneFurnObb, obbOffset, _standaloneFurnAabb, aabbOffset)
            obb = obbFromBox(sol.min, sol.max, e)
            corners = obbCorners(obb)
            y0 = at(_standaloneFurnAabb, aabbOffset + 1)
            y1 = at(_standaloneFurnAabb, aabbOffset + 4)
            if y0 < fy0:
                fy0 = y0
            if y1 > fy1:
                fy1 = y1
            hull = convexHull2D([[c[0], c[2]] for c in corners])
            for k in range(len(hull)):
                allHullPts.append(hull[k])
            sRec = Obj(solidIdx=solidIdx, furnIdx=furnIdx, name=sol.name, obb=obb, obbOffset=obbOffset,
                aabbOffset=aabbOffset, minX=_standaloneFurnAabb[aabbOffset], minY=y0,
                minZ=_standaloneFurnAabb[aabbOffset + 2], maxX=_standaloneFurnAabb[aabbOffset + 3], maxY=y1,
                maxZ=_standaloneFurnAabb[aabbOffset + 5], corners=corners, hull=hull, y0=y0, y1=y1)
            solidEntries[solidIdx] = sRec
            return sRec
        solids = [fn(v) for v in tag.solids]
        return Obj(idx=furnIdx, id=tag.id, obj=obj, tag=tag, e=e, s=uniformScale(e), solids=solids,
            hull=convexHull2D(allHullPts), y0=fy0, y1=fy1)
    furniture = map_with(list_, fn)
    return Obj(furniture=furniture, solidEntries=solidEntries)

def makeStandaloneReport(started):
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
            counts[c] = (at(counts, c) or 0) + 1
        return Obj(ok=len(violations) == 0, violations=violations, counts=counts, stats=merge(stats,
            ms=round(now() - started, 2)))
    return (own := Obj(violations=violations, add=add, finish=finish))

# ── OBB & Triangle Narrowphase Helpers (Zero-GC) ────────────────────────────
def obbPlaneSignedRange(obbBuf, off, W):
    dx = obbBuf[off] - W.ox
    dy = obbBuf[off + 1] - W.oy
    dz = obbBuf[off + 2] - W.oz
    dc = dx * W.nwx + dy * W.nwy + dz * W.nwz
    r = abs(obbBuf[off + 3] * W.nwx + obbBuf[off + 4] * W.nwy + obbBuf[off + 5] * W.nwz) * obbBuf[off
        + 12] + abs(obbBuf[off + 6] * W.nwx + obbBuf[off + 7] * W.nwy + obbBuf[off + 8] * W.nwz) * obbBuf[off
        + 13] + abs(obbBuf[off + 9] * W.nwx + obbBuf[off + 10] * W.nwy + obbBuf[off + 11] * W.nwz) * obbBuf[off + 14]
    return [dc - r, dc + r]

def writeObbCornersFlat(obbBuf, off, out):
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
    for i in range(8):
        s0 = 1 if u32(i) & 1 else -1
        s1 = 1 if u32(i) & 2 else -1
        s2 = 1 if u32(i) & 4 else -1
        k = i * 3
        out[k] = cx + s0 * u0x + s1 * u1x + s2 * u2x
        out[k + 1] = cy + s0 * u0y + s1 * u1y + s2 * u2y
        out[k + 2] = cz + s0 * u0z + s1 * u1z + s2 * u2z

def trisInsideBox(tris, obbBuf, off, slack):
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
    hx = obbBuf[off + 12] - slack
    hy = obbBuf[off + 13] - slack
    hz = obbBuf[off + 14] - slack
    if hx <= 0 or hy <= 0 or hz <= 0:
        return False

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

def pointExemptByOpenings(u, v, d, openingsW, slack, wallTol):
    if not truthy(openingsW):
        return False
    for i in range(len(openingsW)):
        if pointInWallOpening(u, v, d, openingsW[i], slack, wallTol):
            return True
    return False

def sphereExemptByOpenings(u, v, d, r, openingsW, slack, wallTol):
    if not truthy(openingsW):
        return False
    diag = r * 0.7071067811865476
    for i in range(len(openingsW)):
        op = openingsW[i]
        if pointInWallOpening(u, v, d, op, slack, wallTol) and pointInWallOpening(u - r, v, d, op, slack,
                wallTol) and pointInWallOpening(u + r, v, d, op, slack, wallTol) and pointInWallOpening(u, v - r, d, op,
                slack, wallTol) and pointInWallOpening(u, v + r, d, op, slack, wallTol) and pointInWallOpening(u - diag,
                v + diag, d, op, slack, wallTol) and pointInWallOpening(u + diag, v + diag, d, op, slack, wallTol):
            return True
    return False

# ── Wall & Plane/Slab Border Evaluation ─────────────────────────────────────
def evaluateCornersAgainstPlane(corners, count, isFlat, W, tol, jambSlack):
    minU = math.inf
    maxU = -math.inf
    minV = math.inf
    maxV = -math.inf
    minD = math.inf
    maxD = -math.inf

    for i in irange(count):
        px = corners[i * 3] if isFlat else corners[i][0]
        py = corners[i * 3 + 1] if isFlat else corners[i][1]
        pz = corners[i * 3 + 2] if isFlat else corners[i][2]
        dx = px - W.ox
        dy = py - W.oy
        dz = pz - W.oz
        u = dx * W.uwx + dy * W.uwy + dz * W.uwz
        v = dx * W.vwx + dy * W.vwy + dz * W.vwz
        d = dx * W.nwx + dy * W.nwy + dz * W.nwz
        if u < minU:
            minU = u
        if u > maxU:
            maxU = u
        if v < minV:
            minV = v
        if v > maxV:
            maxV = v
        if d < minD:
            minD = d
        if d > maxD:
            maxD = d

    # Span rejection
    if maxU < W.uMinW - 1e-6 or minU > W.uMaxW + 1e-6:
        return None
    if maxV < W.yMinW - 1e-6 or minV > W.yMaxW + 1e-6:
        return None

    if W.mode == "halfspace":
        if minD >= -tol:
            return None
        worstD = math.inf
        atX_2 = 0
        atY_2 = 0
        atZ_2 = 0
        anyInSpan_2 = False

        for i in irange(count):
            px = corners[i * 3] if isFlat else corners[i][0]
            py = corners[i * 3 + 1] if isFlat else corners[i][1]
            pz = corners[i * 3 + 2] if isFlat else corners[i][2]
            dx = px - W.ox
            dy = py - W.oy
            dz = pz - W.oz
            d = dx * W.nwx + dy * W.nwy + dz * W.nwz
            if d >= -tol:
                continue
            u = dx * W.uwx + dy * W.uwy + dz * W.uwz
            v = dx * W.vwx + dy * W.vwy + dz * W.vwz
            if u < W.uMinW - 1e-6 or u > W.uMaxW + 1e-6 or v < W.yMinW - 1e-6 or v > W.yMaxW + 1e-6:
                continue
            anyInSpan_2 = True
            if pointExemptByOpenings(u, v, d, W.openingsW, jambSlack, tol):
                continue
            if d < worstD:
                worstD = d
                atX_2 = px
                atY_2 = py
                atZ_2 = pz

        # Fallback: wide solid spanning across a finite wall segment where all corners lie outside [uMin, uMax]
        if not anyInSpan_2 and worstD == math.inf:
            cu = max_pair(max_pair(minU, W.uMinW), min_pair(min_pair(maxU, W.uMaxW), (minU + maxU) * 0.5))
            cv = max_pair(max_pair(minV, W.yMinW), min_pair(min_pair(maxV, W.yMaxW), (minV + maxV) * 0.5))
            if not pointExemptByOpenings(cu, cv, minD, W.openingsW, jambSlack, tol):
                worstD = minD
                atX_2 = W.ox + cu * W.uwx + cv * W.vwx + minD * W.nwx
                atY_2 = W.oy + cu * W.uwy + cv * W.vwy + minD * W.nwy
                atZ_2 = W.oz + cu * W.uwz + cv * W.vwz + minD * W.nwz

        if worstD == math.inf:
            return None
        return Obj(pen=-worstD, sign=1,  # push along +n_w
at=[atX_2, atY_2, atZ_2])

    # mode === 'slab' (thicknessW >= 0)
    T = W.thicknessW
    if get(W, "isZeroSlab"):
        if minD >= -tol or maxD <= tol:
            return None
    else:
        if minD >= -tol or maxD <= -T + tol:
            return None

    probeD = -T * 0.5
    breached = False
    atX = 0
    atY = 0
    atZ = 0
    anyInSpan = False

    for i in irange(count):
        px = corners[i * 3] if isFlat else corners[i][0]
        py = corners[i * 3 + 1] if isFlat else corners[i][1]
        pz = corners[i * 3 + 2] if isFlat else corners[i][2]
        dx = px - W.ox
        dy = py - W.oy
        dz = pz - W.oz
        u = dx * W.uwx + dy * W.uwy + dz * W.uwz
        v = dx * W.vwx + dy * W.vwy + dz * W.vwz
        d = dx * W.nwx + dy * W.nwy + dz * W.nwz
        if u < W.uMinW - 1e-6 or u > W.uMaxW + 1e-6 or v < W.yMinW - 1e-6 or v > W.yMaxW + 1e-6:
            continue
        anyInSpan = True
        inSlabDepth = True if get(W, "isZeroSlab") else d < -tol and d > -T + tol
        testD = d if inSlabDepth else probeD
        if pointExemptByOpenings(u, v, testD, W.openingsW, jambSlack, tol):
            continue
        if inSlabDepth or minD <= -T + tol and maxD >= -tol:
            breached = True
            atX = px
            atY = py
            atZ = pz
            break

    if not breached and not anyInSpan:
        cu = max_pair(max_pair(minU, W.uMinW), min_pair(min_pair(maxU, W.uMaxW), (minU + maxU) * 0.5))
        cv = max_pair(max_pair(minV, W.yMinW), min_pair(min_pair(maxV, W.yMaxW), (minV + maxV) * 0.5))
        if not pointExemptByOpenings(cu, cv, probeD, W.openingsW, jambSlack, tol):
            breached = True
            atX = W.ox + cu * W.uwx + cv * W.vwx + probeD * W.nwx
            atY = W.oy + cu * W.uwy + cv * W.vwy + probeD * W.nwy
            atZ = W.oz + cu * W.uwz + cv * W.vwz + probeD * W.nwz

    if not breached:
        return None
    shiftFront = -minD
    shiftBack = maxD + T
    if shiftFront <= shiftBack:
        return Obj(pen=shiftFront, sign=1, at=[atX, atY, atZ])
    return Obj(pen=shiftBack, sign=-1, at=[atX, atY, atZ])

def evaluatePropTrisAgainstPlane(prop, propObbBuf, W, tol, jambSlack):
    # Fast 12-flop OBB projection check
    obbMinD, obbMaxD = take(obbPlaneSignedRange(propObbBuf, prop.obbOffset, W), 2)
    T = W.thicknessW
    if W.mode == "halfspace":
        if obbMinD >= -tol:
            return None
    elif get(W, "isZeroSlab"):
        if obbMinD >= -tol or obbMaxD <= tol:
            return None
    else:
        if obbMinD >= -tol or obbMaxD <= -T + tol:
            return None

    # Exact world-space triangle vertices eliminate rotated-OBB false positives on round/tapered props
    tris = getPropWorldTris(prop)
    minU = math.inf
    maxU = -math.inf
    minV = math.inf
    maxV = -math.inf
    minD = math.inf
    maxD = -math.inf
    worstD = math.inf
    slabBreach = False
    atX = 0
    atY = 0
    atZ = 0
    anyInSpan = False

    for i in range(0, len(tris), 3):
        px = tris[i]
        py = at(tris, i + 1)
        pz = at(tris, i + 2)
        dx = px - W.ox
        dy = py - W.oy
        dz = pz - W.oz
        d = dx * W.nwx + dy * W.nwy + dz * W.nwz
        if d < minD:
            minD = d
        if d > maxD:
            maxD = d
        u = dx * W.uwx + dy * W.uwy + dz * W.uwz
        v = dx * W.vwx + dy * W.vwy + dz * W.vwz
        if u < minU:
            minU = u
        if u > maxU:
            maxU = u
        if v < minV:
            minV = v
        if v > maxV:
            maxV = v

        if u < W.uMinW - 1e-6 or u > W.uMaxW + 1e-6 or v < W.yMinW - 1e-6 or v > W.yMaxW + 1e-6:
            continue
        anyInSpan = True

        if W.mode == "halfspace":
            if d >= -tol:
                continue
            if pointExemptByOpenings(u, v, d, W.openingsW, jambSlack, tol):
                continue
            if d < worstD:
                worstD = d
                atX = px
                atY = py
                atZ = pz
        elif not get(W, "isZeroSlab"):
            if d < -tol and d > -T + tol:
                if not pointExemptByOpenings(u, v, d, W.openingsW, jambSlack, tol):
                    slabBreach = True
                    atX = px
                    atY = py
                    atZ = pz

    if maxU < W.uMinW - 1e-6 or minU > W.uMaxW + 1e-6:
        return None
    if maxV < W.yMinW - 1e-6 or minV > W.yMaxW + 1e-6:
        return None

    if W.mode == "halfspace":
        if minD >= -tol:
            return None
        if worstD == math.inf and not anyInSpan:
            cu = max_pair(max_pair(minU, W.uMinW), min_pair(min_pair(maxU, W.uMaxW), (minU + maxU) * 0.5))
            cv = max_pair(max_pair(minV, W.yMinW), min_pair(min_pair(maxV, W.yMaxW), (minV + maxV) * 0.5))
            if not pointExemptByOpenings(cu, cv, minD, W.openingsW, jambSlack, tol):
                worstD = minD
                atX = W.ox + cu * W.uwx + cv * W.vwx + minD * W.nwx
                atY = W.oy + cu * W.uwy + cv * W.vwy + minD * W.nwy
                atZ = W.oz + cu * W.uwz + cv * W.vwz + minD * W.nwz
        if worstD == math.inf:
            return None
        return Obj(pen=-worstD, sign=1, at=[atX, atY, atZ])

    # mode === 'slab'
    if get(W, "isZeroSlab"):
        if minD >= -tol or maxD <= tol:
            return None
    else:
        if minD >= -tol or maxD <= -T + tol:
            return None

    if not slabBreach:
        # Check if triangles span across the slab from front to back outside openings
        probeD = -T * 0.5
        if minD <= -T + tol and maxD >= -tol:
            if anyInSpan:
                for i in range(0, len(tris), 3):
                    px = tris[i]
                    py = at(tris, i + 1)
                    pz = at(tris, i + 2)
                    dx = px - W.ox
                    dy = py - W.oy
                    dz = pz - W.oz
                    u = dx * W.uwx + dy * W.uwy + dz * W.uwz
                    v = dx * W.vwx + dy * W.vwy + dz * W.vwz
                    if u < W.uMinW - 1e-6 or u > W.uMaxW + 1e-6 or v < W.yMinW - 1e-6 or v > W.yMaxW + 1e-6:
                        continue
                    if not pointExemptByOpenings(u, v, probeD, W.openingsW, jambSlack, tol):
                        slabBreach = True
                        atX = px
                        atY = py
                        atZ = pz
                        break
            else:
                cu = max_pair(max_pair(minU, W.uMinW), min_pair(min_pair(maxU, W.uMaxW), (minU + maxU) * 0.5))
                cv = max_pair(max_pair(minV, W.yMinW), min_pair(min_pair(maxV, W.yMaxW), (minV + maxV) * 0.5))
                if not pointExemptByOpenings(cu, cv, probeD, W.openingsW, jambSlack, tol):
                    slabBreach = True
                    atX = W.ox + cu * W.uwx + cv * W.vwx + probeD * W.nwx
                    atY = W.oy + cu * W.uwy + cv * W.vwy + probeD * W.nwy
                    atZ = W.oz + cu * W.uwz + cv * W.vwz + probeD * W.nwz

    if not slabBreach:
        return None
    shiftFront = -minD
    shiftBack = maxD + T
    if shiftFront <= shiftBack:
        return Obj(pen=shiftFront, sign=1, at=[atX, atY, atZ])
    return Obj(pen=shiftBack, sign=-1, at=[atX, atY, atZ])

def auditPlaneBorder(report, W, furniture, props, propObbBuf, corridors, figures, L):
    fixMarginW = max_pair(0.004, L.fixMargin * W.s)

    # 1. Furniture solids
    if W.appliesFurniture:
        for fi in range(len(furniture)):
            f = furniture[fi]
            if f.obj == W.obj or includes(W.ignore, f.id):
                continue
            # Skip exact wallBacked pair on tagWall (audited by WALL_CLIP_OR_GAP in spatial_audit.js)
            if get(W, "isWall") and f.tag.wallBacked and same(f.tag.wallBacked.wallId, W.id):
                continue

            worst = None
            worstPart = None
            for si in range(length(f.solids)):
                sol = f.solids[si]
                hit = evaluateCornersAgainstPlane(sol.corners, length(sol.corners), False, W, L.wallPenetration,
                    L.openingJambSlack)
                if hit and (not worst or hit.pen > worst.pen):
                    worst = hit
                    worstPart = sol.name
            if worst:
                shift = worst.pen + max_pair(0.004, L.fixMargin * f.s)
                dir = worst.sign
                report.add(W.code, Obj(severity="hard", ids=[f.id, W.id], part=worstPart, borderKind=W.borderKind,
                    measured=round(worst.pen), required=round(L.wallPenetration), at=[round(worst.at[0]),
                    round(worst.at[1]), round(worst.at[2])],
                    message=f"{text(f.id)} ({text(worstPart)}) penetrates {text(W.id)} by {text(round(worst.pen * 1000, 1))} mm",
                    suggestedFix=Obj(action="translate", id=f.id, world=[round(W.nwx * dir * shift),
                    round(W.nwy * dir * shift), round(W.nwz * dir * shift)])))

    # 2. Props (including mounted, held, dynamic, stacked!)
    if W.appliesProps:
        for pi in range(len(props)):
            p = props[pi]
            if p.obj == W.obj or includes(W.ignore, p.id):
                continue
            tol = L.mountPenetration if p.tag.mounted else L.wallPenetration
            hit = evaluatePropTrisAgainstPlane(p, propObbBuf, W, tol, L.openingJambSlack)
            if hit:
                shift = hit.pen + max_pair(0.004, L.fixMargin * p.s)
                dir = hit.sign
                report.add(W.code, Obj(severity="hard", ids=[p.id, W.id], part="mounted" if p.tag.mounted else "held"
                    if p.tag.held else "mesh", borderKind=W.borderKind, measured=round(hit.pen), required=round(tol),
                    at=[round(hit.at[0]), round(hit.at[1]), round(hit.at[2])],
                    message=f"{text(p.id)} penetrates {text(W.id)} by {text(round(hit.pen * 1000, 1))} mm",
                    suggestedFix=Obj(action="translate", id=p.id, world=[round(W.nwx * dir * shift),
                    round(W.nwy * dir * shift), round(W.nwz * dir * shift)])))

    # 3. Walk corridors
    if W.appliesCorridors:
        for ci in range(len(corridors)):
            cor = corridors[ci]
            if includes(W.ignore, cor.id) or includes(cor.ignore, W.id):
                continue
            s = cor.s
            bodyBot = cor.floorY + 0.02 * s
            bodyTop = cor.floorY + 1.80 * s
            vBot = (bodyBot - W.oy) * W.vwy
            vTop = (bodyTop - W.oy) * W.vwy
            if max_pair(vBot, vTop) < W.yMinW or min_pair(vBot, vTop) > W.yMaxW:
                continue

            needWall = L.corridorWallClearance * s
            needJamb = L.corridorPortalJambClearance * s
            stepLen = max_pair(0.005, 0.01 * s)
            T = W.thicknessW

            worstClear = math.inf
            worstNeed = needWall
            worstAt = None
            worstSign = 1

            for k in range(length(cor.path) - 1):
                ax = cor.path[k][0]
                az = cor.path[k][1]
                bx = cor.path[k + 1][0]
                bz = cor.path[k + 1][1]
                segLen = planar_length(bx - ax, bz - az)
                steps = max_pair(1, math.ceil(segLen / stepLen))
                py = cor.floorY + 0.90 * s

                for q in range(steps + 1):
                    t = div(q, steps)
                    px = ax + (bx - ax) * t
                    pz = az + (bz - az) * t
                    dx = px - W.ox
                    dy = py - W.oy
                    dz = pz - W.oz
                    u = dx * W.uwx + dy * W.uwy + dz * W.uwz
                    d = dx * W.nwx + dy * W.nwy + dz * W.nwz

                    if u < W.uMinW - needWall or u > W.uMaxW + needWall:
                        continue

                    # Distance from wall surface along normal
                    distN = undefined
                    sign = 1
                    if W.mode == "halfspace":
                        distN = d
                        sign = 1
                    else:
                        if d >= 0:
                            distN = d
                            sign = 1
                        elif d <= -T:
                            distN = -T - d
                            sign = -1
                        else:
                            df = -d
                            db = d + T
                            if df <= db:
                                distN = -df
                                sign = 1
                            else:
                                distN = -db
                                sign = -1

                    # Adjust for finite u-ends if outside [uMinW, uMaxW]
                    effDist = distN
                    if u < W.uMinW:
                        effDist = planar_length(W.uMinW - u, distN) if distN > 0 else W.uMinW - u
                    elif u > W.uMaxW:
                        effDist = planar_length(u - W.uMaxW, distN) if distN > 0 else u - W.uMaxW

                    if effDist >= needWall - 1e-6:
                        continue

                    # Check doorway/portal opening pass-through
                    inPortal = False
                    bestJambClear = -math.inf
                    bestOpCenterU = 0
                    if W.openingsW:
                        for oi in irange(length(W.openingsW)):
                            op = W.openingsW[oi]
                            if op.kind != "doorway" and op.kind != "portal":
                                continue
                            # Opening must clear full human height
                            if op.v > vBot + 0.05 * s or op.v + op.h < vTop - 0.05 * s:
                                continue
                            hw = op.w * 0.5
                            leftClear = u - (op.u - hw)
                            rightClear = op.u + hw - u
                            jClear = min_pair(leftClear, rightClear)
                            if jClear > bestJambClear:
                                bestJambClear = jClear
                                bestOpCenterU = op.u
                            if jClear >= needJamb - 1e-6:
                                inPortal = True
                                break
                    if inPortal:
                        continue

                    # If inside doorway opening width but too close to jamb
                    if bestJambClear >= 0:
                        jambDist = planar_length(distN, bestJambClear) if distN > 0 else bestJambClear
                        if jambDist < needJamb - 1e-6 and needJamb - jambDist > (worstNeed - worstClear
                                if truthy(worstAt) else -1):
                            worstClear = jambDist
                            worstNeed = needJamb
                            worstAt = [px, cor.floorY, pz]
                            worstSign = 2 if u <= bestOpCenterU else -2  # push along +/-u_w toward doorway center
                    elif effDist < needWall - 1e-6 and needWall - effDist > (worstNeed - worstClear if truthy(worstAt)
                            else -1):
                        worstClear = effDist
                        worstNeed = needWall
                        worstAt = [px, cor.floorY, pz]
                        worstSign = sign

            if truthy(worstAt):
                deficit = worstNeed - worstClear + fixMarginW
                fx = W.uwx * (1 if worstSign > 0
                    else -1) * deficit if abs(worstSign) == 2 else W.nwx * worstSign * deficit
                fz = W.uwz * (1 if worstSign > 0
                    else -1) * deficit if abs(worstSign) == 2 else W.nwz * worstSign * deficit
                report.add(W.code, Obj(severity="hard", ids=[cor.id, W.id], part="corridor", borderKind=W.borderKind,
                    measured=round(worstClear), required=round(worstNeed), at=[round(worstAt[0]), round(worstAt[1]),
                    round(worstAt[2])],
                    message=f"corridor {text(cor.id)} comes within {text(round(worstClear * 1000, 1))} mm of {text(W.id)}; {text(round(worstNeed * 1000, 1))} mm required",
                    suggestedFix=Obj(action="clearBorder", id=cor.id, borderId=W.id, world=[round(fx), 0, round(fz)])))

    # 4. Human figures (all 11 body spheres or 3 fallback spheres)
    if W.appliesFigures:
        T = W.thicknessW
        for fi in range(len(figures)):
            fig = figures[fi]
            if includes(W.ignore, fig.id):
                continue
            nSpheres = extractFigureVolumes(fig.obj, _figBuf)
            partNames = FALLBACK_PART_NAMES if nSpheres <= 3 else FIGURE_PART_NAMES

            worstPen = 0
            worstPart = None
            worstAt = None
            worstSign = 1

            for k in range(nSpheres):
                o = k * 5
                sx = _figBuf[o]
                sy = _figBuf[o + 1]
                sz = _figBuf[o + 2]
                sr = _figBuf[o + 3]
                dx = sx - W.ox
                dy = sy - W.oy
                dz = sz - W.oz
                u = dx * W.uwx + dy * W.uwy + dz * W.uwz
                v = dx * W.vwx + dy * W.vwy + dz * W.vwz
                d = dx * W.nwx + dy * W.nwy + dz * W.nwz

                if u + sr < W.uMinW or u - sr > W.uMaxW or v + sr < W.yMinW or v - sr > W.yMaxW:
                    continue

                if W.mode == "halfspace":
                    pen = sr - d
                    if pen <= L.wallPenetration:
                        continue
                    if sphereExemptByOpenings(u, v, d - sr, sr, W.openingsW, L.openingJambSlack, L.wallPenetration):
                        continue
                    if pen > worstPen:
                        worstPen = pen
                        worstPart = at(partNames, k) or f"sphere.{k}"
                        worstAt = [sx, sy, sz]
                        worstSign = 1
                else:
                    # Slab: sphere intersects [-T, 0] iff d - sr < -tol && d + sr > -T + tol
                    if d - sr >= -L.wallPenetration or d + sr <= -T + L.wallPenetration:
                        continue
                    probeD = max_pair(-T * 0.5, d - sr)
                    if sphereExemptByOpenings(u, v, probeD, sr, W.openingsW, L.openingJambSlack, L.wallPenetration):
                        continue
                    shiftFront = sr - d
                    shiftBack = d + sr + T
                    pen = shiftFront if shiftFront <= shiftBack else shiftBack
                    sign = 1 if shiftFront <= shiftBack else -1
                    if pen > worstPen:
                        worstPen = pen
                        worstPart = at(partNames, k) or f"sphere.{k}"
                        worstAt = [sx, sy, sz]
                        worstSign = sign

            if worstPen > 0:
                shift = worstPen + max_pair(0.004, L.fixMargin * fig.s)
                report.add(W.code, Obj(severity="hard", ids=[fig.id, W.id], part=worstPart, borderKind=W.borderKind,
                    measured=round(worstPen), required=round(L.wallPenetration), at=[round(worstAt[0]),
                    round(worstAt[1]), round(worstAt[2])],
                    message=f"figure {text(fig.id)} ({text(worstPart)}) penetrates {text(W.id)} by {text(round(worstPen * 1000, 1))} mm",
                    suggestedFix=Obj(action="translate", id=fig.id, world=[round(W.nwx * worstSign * shift), 0,
                    round(W.nwz * worstSign * shift)])))

# ── Enclosure Resolution & Evaluation ───────────────────────────────────────
def resolvePolyToFlatCCW(polyLocal, classesLocal, e, refY=undefined):
    if refY is undefined:
        refY = 0
    n = len(polyLocal)
    pts = [undefined] * n
    for i in range(n):
        pts[i] = applyXZ(e, polyLocal[i][0], refY, polyLocal[i][1])
    classes = slice_of(classesLocal) if truthy(classesLocal) else ["solid"] * n
    if polygonArea(pts) < 0:
        pts = reverse(slice_of(pts))
        classes = [at(classesLocal, js_rem(2 * n - 2 - j, n)) if truthy(classesLocal) else "solid" for j,
            _ in enumerate(classes)]
    polyFlat = Float64Array(n * 2)
    minX = math.inf
    maxX = -math.inf
    minZ = math.inf
    maxZ = -math.inf
    for i in range(n):
        x = pts[i][0]
        z = pts[i][1]
        polyFlat[i * 2] = x
        polyFlat[i * 2 + 1] = z
        if x < minX:
            minX = x
        if x > maxX:
            maxX = x
        if z < minZ:
            minZ = z
        if z > maxZ:
            maxZ = z
    return Obj(polyFlat=polyFlat, n=n, classes=classes, minX=minX, maxX=maxX, minZ=minZ, maxZ=maxZ)

def resolveEnclosure(obj, tag):
    e = obj.matrixWorld.elements
    s = uniformScale(e)
    refY = tag.minY if is_finite(tag.minY) else 0
    polyLocal = tag.polygon
    cxL = 0
    czL = 0
    for i in range(len(polyLocal)):
        cxL += polyLocal[i][0]
        czL += polyLocal[i][1]
    cxL /= len(polyLocal) or 1
    czL /= len(polyLocal) or 1

    src = resolvePolyToFlatCCW(polyLocal, tag.edges, e, refY)
    polyFlat, n, classes, minX, maxX, minZ, maxZ = src.polyFlat, src.n, src.classes, src.minX, src.maxX, src.minZ, src.maxZ
    minY = None if nil(tag.minY) else applyXYZ(e, cxL, tag.minY, czL)[1]
    maxY = None if nil(tag.maxY) else applyXYZ(e, cxL, tag.maxY, czL)[1]

    needsInv = bool(truthy(tag.arch))
    pockets = []
    if isinstance(tag.pockets, list) and length(tag.pockets) > 0:
        for i in range(length(tag.pockets)):
            pk = tag.pockets[i]
            pkPoly = pk.polygon if truthy(pk.polygon) else [[pk.rect.minX, pk.rect.minZ], [pk.rect.maxX, pk.rect.minZ],
                [pk.rect.maxX, pk.rect.maxZ], [pk.rect.minX, pk.rect.maxZ]]
            pcx = 0
            pcz = 0
            for k in range(len(pkPoly)):
                pcx += pkPoly[k][0]
                pcz += pkPoly[k][1]
            pcx /= len(pkPoly) or 1
            pcz /= len(pkPoly) or 1
            pkRefY = pk.minY if is_finite(pk.minY) else refY
            resolved = resolvePolyToFlatCCW(pkPoly, None, e, pkRefY)
            if truthy(pk.arch):
                needsInv = True
            pockets.append(Obj(id=pk.id if truthy(pk.id) else f"pocket.{i}", polyFlat=resolved.polyFlat, n=resolved.n,
                minY=None if nil(pk.minY) else applyXYZ(e, pcx, pk.minY, pcz)[1], maxY=None if nil(pk.maxY)
                else applyXYZ(e, pcx, pk.maxY, pcz)[1], arch=pk.arch if truthy(pk.arch) else None))

    invMat = None
    if needsInv:
        invMat = THREE.Matrix4().copy(obj.matrixWorld).invert()

    return Obj(id=tag.id, scope=tag.scope or "room", obj=obj, tag=tag, e=e, s=s, polyFlat=polyFlat, n=n,
        edgeClasses=classes, minX=minX, maxX=maxX, minZ=minZ, maxZ=maxZ, minY=minY, maxY=maxY,
        arch=tag.arch if truthy(tag.arch) else None, invMat=invMat, pockets=pockets,
        surfaceIds=Set(tag.surfaceIds) if isinstance(tag.surfaceIds, list) and length(tag.surfaceIds) > 0 else None,
        ignore=tag.ignore if isinstance(tag.ignore, list) else [])

def pointInsideArchLocal(wx, wy, wz, invMat, arch, tolWorld, encScale):
    _tmpVec.set(wx, wy, wz).applyMatrix4(invMat)
    lx = _tmpVec.x
    ly = _tmpVec.y
    lz = _tmpVec.z
    if ly <= arch.springY:
        return True
    coord = lz if arch.axis == "z" else lx
    du = coord - arch.center
    dv = ly - arch.springY
    rLim = arch.radius + tolWorld / (encScale or 1)
    return du * du + dv * dv <= rLim * rLim

def pointInAnyPocket(wx, wy, wz, E, tol):
    for i in range(length(E.pockets)):
        pk = E.pockets[i]
        if not nil(pk.minY) and wy < pk.minY - tol:
            continue
        if not nil(pk.maxY) and wy > pk.maxY + tol:
            continue
        polygonSignedDistance2D(wx, wz, pk.polyFlat, None, pk.n, _sdAux)
        if _sdAux[0] < -tol:
            continue
        if truthy(pk.arch) and not pointInsideArchLocal(wx, wy, wz, E.invMat, pk.arch, tol, E.s):
            continue
        return True
    return False

def rootSupportSurfaceId(prop):
    cur = prop
    while cur.stackParent:
        cur = cur.stackParent
    return get(get(cur.support, "surf"), "id") or cur.tag.restOn or None

def accumulatePush2D(corr, pushX, pushZ, reqMag):
    proj = corr[0] * pushX + corr[1] * pushZ
    if proj < reqMag:
        add = reqMag - proj
        corr[0] += pushX * add
        corr[1] += pushZ * add

def auditRoomEnclosure(report, E, furniture, props, corridors, figures, L):
    tol = L.enclosureSlack
    ceilTol = L.ceilingClearance
    corr = [0, 0]

    # 1. Furniture solids
    for fi in range(len(furniture)):
        f = furniture[fi]
        if f.obj == E.obj or includes(E.ignore, f.id):
            continue
        if not nil(E.minY) and f.y1 < E.minY - 0.5:
            continue

        put(corr, 0, 0)

        put(corr, 1, 0)
        worstOut = 0
        worstPart = None
        worstAt = None
        worstCeil = 0
        ceilPart = None
        ceilAt = None

        fixM = max_pair(0.004, L.fixMargin * f.s)
        for si in range(length(f.solids)):
            sol = f.solids[si]
            if not nil(E.maxY) and sol.maxY > E.maxY + ceilTol:
                over = sol.maxY - E.maxY
                if over > worstCeil:
                    worstCeil = over
                    ceilPart = sol.name
                    ceilAt = [(sol.minX + sol.maxX) * 0.5, sol.maxY, (sol.minZ + sol.maxZ) * 0.5]
            for ci in range(length(sol.corners)):
                c = sol.corners[ci]
                polygonSignedDistance2D(c[0], c[2], E.polyFlat, E.edgeClasses, E.n, _sdOut)
                sd = _sdOut[0]
                if sd >= -tol:
                    continue
                edgeIdx = i32(_sdOut[3])
                if at(E.edgeClasses, edgeIdx) == "portal":
                    continue
                if pointInAnyPocket(c[0], c[1], c[2], E, tol):
                    continue
                out = -sd
                accumulatePush2D(corr, _sdOut[1], _sdOut[2], out + fixM)
                if out > worstOut:
                    worstOut = out
                    worstPart = sol.name
                    worstAt = c

        if worstOut > 0:
            report.add("ENCLOSURE_BREACH", Obj(severity="hard", ids=[f.id, E.id], part=worstPart, borderKind="room",
                measured=round(worstOut), required=round(tol), at=[round(worstAt[0]), round(worstAt[1]),
                round(worstAt[2])],
                message=f"{text(f.id)} ({text(worstPart)}) extends {text(round(worstOut * 1000, 1))} mm outside room enclosure {text(E.id)}",
                suggestedFix=Obj(action="translate", id=f.id, world=[round(corr[0]), 0, round(corr[1])])))
        if worstCeil > 0:
            report.add("CEILING_CLEARANCE_BREACH", Obj(severity="hard", ids=[f.id, E.id], part=ceilPart,
                borderKind="room_ceiling", measured=round(worstCeil), required=round(ceilTol), at=[round(ceilAt[0]),
                round(ceilAt[1]), round(ceilAt[2])],
                message=f"{text(f.id)} ({text(ceilPart)}) exceeds ceiling of {text(E.id)} by {text(round(worstCeil * 1000, 1))} mm",
                suggestedFix=Obj(action="translate", id=f.id, world=[0, round(-(worstCeil + fixM)), 0])))

    # 2. Props (all fullHull vertices, incl. held/mounted/stacked)
    for pi in range(len(props)):
        p = props[pi]
        if p.obj == E.obj or includes(E.ignore, p.id):
            continue
        if not nil(E.minY) and p.maxY < E.minY - 0.5:
            continue

        fixM = max_pair(0.004, L.fixMargin * p.s)

        if not nil(E.maxY) and p.maxY > E.maxY + ceilTol:
            over = p.maxY - E.maxY
            report.add("CEILING_CLEARANCE_BREACH", Obj(severity="hard", ids=[p.id, E.id], part="top",
                borderKind="room_ceiling", measured=round(over), required=round(ceilTol), at=[round(p.com[0]),
                round(p.maxY), round(p.com[1])],
                message=f"{text(p.id)} exceeds ceiling of {text(E.id)} by {text(round(over * 1000, 1))} mm",
                suggestedFix=Obj(action="translate", id=p.id, world=[0, round(-(over + fixM)), 0])))

        put(corr, 0, 0)

        put(corr, 1, 0)
        worstOut = 0
        worstAt = None

        for vi in irange(length(p.fullHull)):
            vx = p.fullHull[vi][0]
            vz = p.fullHull[vi][1]
            polygonSignedDistance2D(vx, vz, E.polyFlat, E.edgeClasses, E.n, _sdOut)
            sd = _sdOut[0]
            if sd >= -tol:
                continue
            edgeIdx = i32(_sdOut[3])
            if at(E.edgeClasses, edgeIdx) == "portal":
                continue
            if pointInAnyPocket(vx, p.minY, vz, E, tol) and pointInAnyPocket(vx, p.maxY, vz, E, tol):
                continue
            out = -sd
            accumulatePush2D(corr, _sdOut[1], _sdOut[2], out + fixM)
            if out > worstOut:
                worstOut = out
                worstAt = [vx, (p.minY + p.maxY) * 0.5, vz]

        if worstOut > 0:
            report.add("ENCLOSURE_BREACH", Obj(severity="hard", ids=[p.id, E.id],
                part="held" if p.tag.held else "footprint", borderKind="room", measured=round(worstOut),
                required=round(tol), at=[round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
                message=f"{text(p.id)} extends {text(round(worstOut * 1000, 1))} mm outside room enclosure {text(E.id)}",
                suggestedFix=Obj(action="translate", id=p.id, world=[round(corr[0]), 0, round(corr[1])])))

    # 3. Walk corridors against room perimeter
    for ci in range(len(corridors)):
        cor = corridors[ci]
        if includes(E.ignore, cor.id) or includes(cor.ignore, E.id):
            continue
        s = cor.s
        needOpen = L.corridorOpenEdgeClearance * s
        stepLen = max_pair(0.005, 0.01 * s)
        worstDef = 0
        worstClear = math.inf
        worstNeed = needOpen
        worstAt = None
        pushX = 0
        pushZ = 0

        for k in range(length(cor.path) - 1):
            ax = cor.path[k][0]
            az = cor.path[k][1]
            bx = cor.path[k + 1][0]
            bz = cor.path[k + 1][1]
            segLen = planar_length(bx - ax, bz - az)
            steps = max_pair(1, math.ceil(segLen / stepLen))
            for q in range(steps + 1):
                t = div(q, steps)
                px = ax + (bx - ax) * t
                pz = az + (bz - az) * t
                polygonSignedDistance2D(px, pz, E.polyFlat, E.edgeClasses, E.n, _sdOut)
                sd = _sdOut[0]
                edgeIdx = i32(_sdOut[3])
                cls = E.edgeClasses[edgeIdx]
                if cls == "portal":
                    continue
                if sd < 0 and pointInAnyPocket(px, cor.floorY + 0.5 * s, pz, E, tol):
                    continue
                need = needOpen if cls == "open" else L.corridorWallClearance * s
                if sd < need - 1e-6:
                    # If crossing a solid edge near a pocket (doorway), allow pocket clearance
                    if cls == "solid" and length(E.pockets) > 0 and pointInAnyPocket(px, cor.floorY + 0.5 * s, pz, E,
                            need):
                        continue
                    def_ = need - sd
                    if def_ > worstDef:
                        worstDef = def_
                        worstClear = sd
                        worstNeed = need
                        worstAt = [px, cor.floorY, pz]
                        pushX = _sdOut[1]
                        pushZ = _sdOut[2]

        if truthy(worstAt):
            shift = worstDef + max_pair(0.004, L.fixMargin * s)
            report.add("ENCLOSURE_BREACH", Obj(severity="hard", ids=[cor.id, E.id], part="corridor", borderKind="room",
                measured=round(worstClear), required=round(worstNeed), at=[round(worstAt[0]), round(worstAt[1]),
                round(worstAt[2])],
                message=f"corridor {text(cor.id)} breaches room enclosure {text(E.id)} ({text(round(worstClear * 1000, 1))} mm vs {text(round(worstNeed * 1000, 1))} mm required)",
                suggestedFix=Obj(action="clearBorder", id=cor.id, borderId=E.id, world=[round(pushX * shift), 0,
                round(pushZ * shift)])))

    # 4. Human figures (role 0 core/stance vs role 1 extremities on solid vs open edges + ceiling)
    for fi in range(len(figures)):
        fig = figures[fi]
        if includes(E.ignore, fig.id):
            continue
        nSpheres = extractFigureVolumes(fig.obj, _figBuf)
        partNames = FALLBACK_PART_NAMES if nSpheres <= 3 else FIGURE_PART_NAMES
        fixM = max_pair(0.004, L.fixMargin * fig.s)
        limbOverhang = L.openEdgeLimbOverhang * fig.s

        put(corr, 0, 0)

        put(corr, 1, 0)
        worstOut = 0
        worstPart = None
        worstAt = None
        worstCeil = 0
        ceilAt = None

        for k in range(nSpheres):
            o = k * 5
            sx = _figBuf[o]
            sy = _figBuf[o + 1]
            sz = _figBuf[o + 2]
            sr = _figBuf[o + 3]
            role = _figBuf[o + 4]

            # Ceiling check
            if not nil(E.maxY) and sy + sr > E.maxY + ceilTol:
                over = sy + sr - E.maxY
                if over > worstCeil:
                    worstCeil = over
                    ceilAt = [sx, sy + sr, sz]

            polygonSignedDistance2D(sx, sz, E.polyFlat, E.edgeClasses, E.n, _sdOut)
            sd = _sdOut[0]
            edgeIdx = i32(_sdOut[3])
            cls = E.edgeClasses[edgeIdx]

            if sd < 0:
                if cls == "portal":
                    continue
                if pointInAnyPocket(sx, sy, sz, E, tol):
                    continue
                def_ = 0
                if cls == "open":
                    if role == 0:
                        if sd < -tol:
                            def_ = -sd
                    else:
                        if sd < -limbOverhang - tol:
                            def_ = -sd - limbOverhang
                else:
                    # solid edge
                    def_ = sr - sd
                if def_ > 0:
                    accumulatePush2D(corr, _sdOut[1], _sdOut[2], def_ + fixM)
                    if def_ > worstOut:
                        worstOut = def_
                        worstPart = at(partNames, k) or f"sphere.{k}"
                        worstAt = [sx, sy, sz]
            else:
                # Inside polygon: check every solid edge against sphere radius sr
                for ei in irange(E.n):
                    if at(E.edgeClasses, ei) != "solid":
                        continue
                    ej = ei + 1 if ei + 1 < E.n else 0
                    ax = E.polyFlat[ei * 2]
                    az = E.polyFlat[ei * 2 + 1]
                    bx = E.polyFlat[ej * 2]
                    bz = E.polyFlat[ej * 2 + 1]
                    dx = bx - ax
                    dz = bz - az
                    len2 = dx * dx + dz * dz
                    t = 0
                    if len2 > 1e-18:
                        t = ((sx - ax) * dx + (sz - az) * dz) / len2
                        if t < 0:
                            t = 0
                        elif t > 1:
                            t = 1
                    cx = ax + t * dx
                    cz = az + t * dz
                    distEdge = planar_length(sx - cx, sz - cz)
                    if distEdge >= sr - tol:
                        continue
                    elen = got if truthy(got := math.sqrt(len2)) else 1
                    inNx = -dz / elen
                    inNz = dx / elen
                    if pointInAnyPocket(sx - inNx * sr, sy, sz - inNz * sr, E, tol):
                        continue
                    def_ = sr - distEdge
                    accumulatePush2D(corr, inNx, inNz, def_ + fixM)
                    if def_ > worstOut:
                        worstOut = def_
                        worstPart = at(partNames, k) or f"sphere.{k}"
                        worstAt = [sx, sy, sz]

        if worstOut > 0:
            report.add("ENCLOSURE_BREACH", Obj(severity="hard", ids=[fig.id, E.id], part=worstPart, borderKind="room",
                measured=round(worstOut), required=round(tol), at=[round(worstAt[0]), round(worstAt[1]),
                round(worstAt[2])],
                message=f"figure {text(fig.id)} ({text(worstPart)}) breaches room enclosure {text(E.id)} by {text(round(worstOut * 1000, 1))} mm",
                suggestedFix=Obj(action="translate", id=fig.id, world=[round(corr[0]), 0, round(corr[1])])))
        if worstCeil > 0:
            report.add("CEILING_CLEARANCE_BREACH", Obj(severity="hard", ids=[fig.id, E.id], part="head",
                borderKind="room_ceiling", measured=round(worstCeil), required=round(ceilTol), at=[round(ceilAt[0]),
                round(ceilAt[1]), round(ceilAt[2])],
                message=f"figure {text(fig.id)} head exceeds ceiling of {text(E.id)} by {text(round(worstCeil * 1000, 1))} mm",
                suggestedFix=Obj(action="translate", id=fig.id, world=[0, round(-(worstCeil + fixM)), 0])))

def auditCompartmentEnclosure(report, E, props, L):
    tol = L.enclosureSlack
    corr = [0, 0]

    for pi in range(len(props)):
        p = props[pi]
        if p.obj == E.obj or includes(E.ignore, p.id):
            continue
        if truthy(E.surfaceIds):
            surfId = rootSupportSurfaceId(p)
            if not surfId or not E.surfaceIds.has(surfId):
                continue
        elif not isAncestor(E.obj, p.obj):
            continue

        fixM = max_pair(0.004, L.fixMargin * p.s)
        put(corr, 0, 0)
        put(corr, 1, 0)
        pushY = 0
        worstOut = 0
        worstPart = None
        worstAt = None

        # 1. 2D polygon bounds
        for vi in irange(length(p.fullHull)):
            vx = p.fullHull[vi][0]
            vz = p.fullHull[vi][1]
            polygonSignedDistance2D(vx, vz, E.polyFlat, E.edgeClasses, E.n, _sdOut)
            sd = _sdOut[0]
            if sd >= -tol:
                continue
            edgeIdx = i32(_sdOut[3])
            if at(E.edgeClasses, edgeIdx) == "portal":
                continue
            out = -sd
            accumulatePush2D(corr, _sdOut[1], _sdOut[2], out + fixM)
            if out > worstOut:
                worstOut = out
                worstPart = "side"
                worstAt = [vx, (p.minY + p.maxY) * 0.5, vz]

        # 2. Vertical [minY, maxY] bounds
        if not nil(E.maxY) and p.maxY > E.maxY + tol:
            over = p.maxY - E.maxY
            pushY = -(over + fixM)
            if over > worstOut:
                worstOut = over
                worstPart = "top"
                worstAt = [p.com[0], p.maxY, p.com[1]]
        if not nil(E.minY) and p.minY < E.minY - tol:
            under = E.minY - p.minY
            pushY = under + fixM
            if under > worstOut:
                worstOut = under
                worstPart = "bottom"
                worstAt = [p.com[0], p.minY, p.com[1]]

        # 3. Optional semicircular arch at upper corners
        if truthy(E.arch) and E.invMat:
            arch = E.arch
            for vi in irange(length(p.fullHull)):
                vx = p.fullHull[vi][0]
                vz = p.fullHull[vi][1]
                _tmpVec.set(vx, p.maxY, vz).applyMatrix4(E.invMat)
                lx = _tmpVec.x
                ly = _tmpVec.y
                lz = _tmpVec.z
                if ly <= arch.springY:
                    continue
                coord = lz if arch.axis == "z" else lx
                du = coord - arch.center
                dv = ly - arch.springY
                dist = planar_length(du, dv)
                rLim = arch.radius + tol / (E.s or 1)
                if dist > rLim:
                    overWorld = (dist - arch.radius) * E.s
                    if overWorld > worstOut:
                        worstOut = overWorld
                        worstPart = "arch"
                        worstAt = [vx, p.maxY, vz]
                        # Push inward horizontally toward arch center if near sides, else downward
                        invD = 1 / (dist or 1)
                        localPushC = -du * invD * (dist - arch.radius + fixM / (E.s or 1))
                        localPushY = -dv * invD * (dist - arch.radius + fixM / (E.s or 1))
                        e = E.e
                        lpx = 0 if arch.axis == "z" else localPushC
                        lpz = localPushC if arch.axis == "z" else 0
                        put(corr, 0, e[0] * lpx + e[8] * lpz)
                        put(corr, 1, e[2] * lpx + e[10] * lpz)
                        pushY = e[5] * localPushY

        if worstOut > 0:
            report.add("ENCLOSURE_BREACH", Obj(severity="hard", ids=[p.id, E.id], part=worstPart,
                borderKind="compartment", measured=round(worstOut), required=round(tol), at=[round(worstAt[0]),
                round(worstAt[1]), round(worstAt[2])],
                message=f"{text(p.id)} ({text(worstPart)}) breaches compartment {text(E.id)} by {text(round(worstOut * 1000, 1))} mm",
                suggestedFix=Obj(action="translate", id=p.id, world=[round(corr[0]), round(pushY), round(corr[1])])))

# ── Exclusion Zone Evaluation (Box, Polygon Prism, Cylinder) ────────────────
def segsIntersect2D(ax, az, bx, bz, cx, cz, dx, dz):
    d1 = (dx - cx) * (az - cz) - (dz - cz) * (ax - cx)
    d2 = (dx - cx) * (bz - cz) - (dz - cz) * (bx - cx)
    d3 = (bx - ax) * (cz - az) - (bz - az) * (cx - ax)
    d4 = (bx - ax) * (dz - az) - (bz - az) * (dx - ax)
    return (d1 > 0 and d2 < 0 or d1 < 0 and d2 > 0) and (d3 > 0 and d4 < 0 or d3 < 0 and d4 > 0)

def shortestHorizontalExitBoxOBB(entObbBuf, entOff, zoneObb, fixMargin):
    dx = entObbBuf[entOff] - zoneObb[0]
    dy = entObbBuf[entOff + 1] - zoneObb[1]
    dz = entObbBuf[entOff + 2] - zoneObb[2]

    a0x = at(entObbBuf, entOff + 3)
    a0y = at(entObbBuf, entOff + 4)
    a0z = at(entObbBuf, entOff + 5)
    a1x = at(entObbBuf, entOff + 6)
    a1y = at(entObbBuf, entOff + 7)
    a1z = at(entObbBuf, entOff + 8)
    a2x = at(entObbBuf, entOff + 9)
    a2y = at(entObbBuf, entOff + 10)
    a2z = at(entObbBuf, entOff + 11)
    ah0 = at(entObbBuf, entOff + 12)
    ah1 = at(entObbBuf, entOff + 13)
    ah2 = at(entObbBuf, entOff + 14)

    bestMag = math.inf
    bestX = 1
    bestY = 0
    bestZ = 0

    for axis in range(3):
        ux = zoneObb[3 + axis * 3]
        uy = zoneObb[4 + axis * 3]
        uz = zoneObb[5 + axis * 3]
        # Prefer horizontal exit axes (skip nearly-vertical axis unless nothing else exists)
        if abs(uy) > 0.7:
            continue
        zh = zoneObb[12 + axis]
        rEnt = abs(ux * a0x + uy * a0y + uz * a0z) * ah0 + abs(ux * a1x + uy * a1y + uz * a1z) * ah1 + abs(ux * a2x + uy
            * a2y + uz * a2z) * ah2
        proj = dx * ux + dy * uy + dz * uz
        pushPos = zh + rEnt - proj
        pushNeg = zh + rEnt + proj
        if pushPos >= 0 and pushPos < bestMag:
            bestMag = pushPos
            bestX = ux
            bestY = 0
            bestZ = uz
        if pushNeg >= 0 and pushNeg < bestMag:
            bestMag = pushNeg
            bestX = -ux
            bestY = 0
            bestZ = -uz

    hLen = got if truthy(got := planar_length(bestX, bestZ)) else 1
    total = (bestMag if is_finite(bestMag) else 0.05) + fixMargin
    return [bestX / hLen * total, bestY, bestZ / hLen * total]

def hullPolygonOverlapAndExit(hull, polyFlat, n, tol, fixMargin):
    maxPen = 0
    bestAtX = hull[0][0]
    bestAtZ = hull[0][1]
    bestOutX = 0
    bestOutZ = 0
    overlapped = False

    # 1. Any hull vertex inside zone polygon?
    for i in range(len(hull)):
        vx = hull[i][0]
        vz = hull[i][1]
        polygonSignedDistance2D(vx, vz, polyFlat, None, n, _sdOut)
        if _sdOut[0] > tol:
            overlapped = True
            if _sdOut[0] > maxPen:
                maxPen = _sdOut[0]
                bestAtX = vx
                bestAtZ = vz
                bestOutX = -_sdOut[1]
                bestOutZ = -_sdOut[2]

    # 2. Any zone polygon vertex inside hull?
    for i in irange(n):
        px = polyFlat[i * 2]
        pz = polyFlat[i * 2 + 1]
        if pointInConvex([px, pz], hull, -tol):
            overlapped = True
            c = polygonCentroid(hull)
            dx = c[0] - px
            dz = c[1] - pz
            len_ = got if truthy(got := planar_length(dx, dz)) else 1
            if maxPen < tol + 0.005:
                maxPen = max_pair(maxPen, 0.005)
                bestAtX = px
                bestAtZ = pz
                bestOutX = dx / len_
                bestOutZ = dz / len_

    # 3. Any edge-edge crossing?
    if not overlapped:
        outer_done = False
        for i in range(len(hull)):
            a = hull[i]
            b = hull[js_rem(i + 1, len(hull))]
            for j in irange(n):
                j2 = j + 1 if j + 1 < n else 0
                if segsIntersect2D(a[0], a[1], b[0], b[1], polyFlat[j * 2], polyFlat[j * 2 + 1], polyFlat[j2 * 2],
                        polyFlat[j2 * 2 + 1]):
                    overlapped = True
                    maxPen = max_pair(maxPen, tol + 0.005)
                    bestAtX = (a[0] + b[0]) * 0.5
                    bestAtZ = (a[1] + b[1]) * 0.5
                    c = polygonCentroid(hull)
                    polygonSignedDistance2D(c[0], c[1], polyFlat, None, n, _sdOut)
                    bestOutX = -_sdOut[1] if _sdOut[0] >= 0 else _sdOut[1]
                    bestOutZ = -_sdOut[2] if _sdOut[0] >= 0 else _sdOut[2]
                    outer_done = True
                    break
            if outer_done:
                break

    if not overlapped:
        return None

    # Compute shortest outward shift along candidate directions (edge outward normals + vertex exit)
    # that clears ALL hull vertices outside the zone polygon + fixMargin.
    candDirs = []
    if planar_length(bestOutX, bestOutZ) > 1e-6:
        candDirs.append([bestOutX, bestOutZ])
    for j in irange(n):
        j2 = j + 1 if j + 1 < n else 0
        dx = polyFlat[j2 * 2] - polyFlat[j * 2]
        dz = polyFlat[j2 * 2 + 1] - polyFlat[j * 2 + 1]
        len_ = got_2 if truthy(got_2 := planar_length(dx, dz)) else 1
        # Outward normal of CCW polygon edge is [dz/len, -dx/len]
        candDirs.append([dz / len_, -dx / len_])

    bestShiftMag = math.inf
    fixX = bestOutX * (maxPen + fixMargin)
    fixZ = bestOutZ * (maxPen + fixMargin)

    for di in range(len(candDirs)):
        ux = candDirs[di][0]
        uz = candDirs[di][1]
        # Find minimal t >= 0 such that shifted hull does not overlap zone polygon
        maxZoneProj = -math.inf
        for j in irange(n):
            pr = polyFlat[j * 2] * ux + polyFlat[j * 2 + 1] * uz
            if pr > maxZoneProj:
                maxZoneProj = pr
        minHullProj = math.inf
        for i in range(len(hull)):
            pr = hull[i][0] * ux + hull[i][1] * uz
            if pr < minHullProj:
                minHullProj = pr
        # Upper bound guaranteeing complete separation along (ux, uz)
        fullSep = max_pair(0, maxZoneProj - minHullProj) + fixMargin
        # Also check if a smaller shift along (ux, uz) already clears the concave polygon
        t = min_pair(maxPen + fixMargin, fullSep)
        for step in range(8):
            stillIn = False
            rem = 0
            for i in range(len(hull)):
                polygonSignedDistance2D(hull[i][0] + ux * t, hull[i][1] + uz * t, polyFlat, None, n, _sdAux)
                if _sdAux[0] > -fixMargin * 0.5:
                    stillIn = True
                    if _sdAux[0] + fixMargin > rem:
                        rem = _sdAux[0] + fixMargin
            if not stillIn:
                # Verify no zone vertex inside shifted hull
                for j in irange(n):
                    if pointInConvex([polyFlat[j * 2] - ux * t, polyFlat[j * 2 + 1] - uz * t], hull, 0):
                        stillIn = True
                        rem = max_pair(rem, fixMargin)
                        break
            if not stillIn:
                break
            t += max_pair(rem * 0.75, 0.01)
            if t > fullSep:
                t = fullSep
                break
        if t < bestShiftMag:
            bestShiftMag = t
            fixX = ux * t
            fixZ = uz * t

    return Obj(pen=maxPen, atX=bestAtX, atZ=bestAtZ, fixX=fixX, fixZ=fixZ)

def closestPointOnConvexHull(px, pz, hull):
    bestD2 = math.inf
    bestX = hull[0][0]
    bestZ = hull[0][1]
    for i in range(len(hull)):
        a = hull[i]
        b = hull[js_rem(i + 1, len(hull))]
        dx = b[0] - a[0]
        dz = b[1] - a[1]
        len2 = dx * dx + dz * dz
        t = 0
        if len2 > 1e-18:
            t = ((px - a[0]) * dx + (pz - a[1]) * dz) / len2
            if t < 0:
                t = 0
            elif t > 1:
                t = 1
        cx = a[0] + t * dx
        cz = a[1] + t * dz
        d2 = (px - cx) * (px - cx) + (pz - cz) * (pz - cz)
        if d2 < bestD2:
            bestD2 = d2
            bestX = cx
            bestZ = cz
    return [bestX, bestZ, math.sqrt(bestD2)]

def trisOverlapCylinder(tris, cx, cz, R, yMin, yMax, tol):
    rEff = R - tol
    if rEff <= 0:
        return False
    r2 = rEff * rEff
    yLo = yMin + tol
    yHi = yMax - tol

    for i in range(0, len(tris), 9):
        y0 = at(tris, i + 1)
        y1 = at(tris, i + 4)
        y2 = at(tris, i + 7)
        if js_max_(y0, y1, y2) < yLo or js_min_(y0, y1, y2) > yHi:
            continue
        # Check 3 vertices and 3 edges in XZ against circle (cx, cz, rEff)
        for v in range(3):
            ax = tris[i + v * 3]
            az = tris[i + v * 3 + 2]
            bx = tris[i + (v + 1) % 3 * 3]
            bz = tris[i + (v + 1) % 3 * 3 + 2]
            dx = bx - ax
            dz = bz - az
            len2 = dx * dx + dz * dz
            t = 0
            if len2 > 1e-18:
                t = ((cx - ax) * dx + (cz - az) * dz) / len2
                if t < 0:
                    t = 0
                elif t > 1:
                    t = 1
            ex = ax + t * dx - cx
            ez = az + t * dz - cz
            if ex * ex + ez * ez < r2:
                return True
    return False

def auditExclusionZone(report, obj, tag, furniture, solidEntries, furnObbBuf, props, propObbBuf, corridors, figures, L):
    e = obj.matrixWorld.elements
    s = uniformScale(e)
    tol = L.exclusionSlack
    ignore = tag.ignore if isinstance(tag.ignore, list) else []
    appliesTo = tag.appliesTo if isinstance(tag.appliesTo, list) else None
    appliesFurn = not truthy(appliesTo) or includes(appliesTo, "furniture")
    appliesProps = not truthy(appliesTo) or includes(appliesTo, "props")
    appliesCorridors = not truthy(appliesTo) or includes(appliesTo, "corridors")
    appliesFigures = not truthy(appliesTo) or includes(appliesTo, "figures")
    shape = tag.shape or ("box" if truthy(tag.min) and truthy(tag.max) else "cylinder" if is_finite(tag.radius)
        else "polygon")

    # ── Shape 1: BOX (packed OBB + satOBBScalar + prop triangles) ──────────
    if shape == "box":
        min_ = tag.min
        max_ = tag.max
        packOBB(min_[0], min_[1], min_[2], max_[0], max_[1], max_[2], e, _zoneObbScratch, 0)
        obbWorldAABB(_zoneObbScratch, 0, _zoneAabbScratch, 0)
        zMinX = _zoneAabbScratch[0]
        zMinY = _zoneAabbScratch[1]
        zMinZ = _zoneAabbScratch[2]
        zMaxX = _zoneAabbScratch[3]
        zMaxY = _zoneAabbScratch[4]
        zMaxZ = _zoneAabbScratch[5]

        if appliesFurn:
            for fi in range(len(furniture)):
                f = furniture[fi]
                if f.obj == obj or includes(ignore, f.id):
                    continue
                worstDepth = 0
                worstSol = None
                for si in range(length(f.solids)):
                    sol = f.solids[si]
                    if sol.maxX < zMinX or sol.minX > zMaxX or sol.maxY < zMinY or sol.minY > zMaxY or sol.maxZ < zMinZ or sol.minZ > zMaxZ:
                        continue
                    depth = satOBBScalar(furnObbBuf, sol.obbOffset, _zoneObbScratch, 0)
                    if depth > tol and depth > worstDepth:
                        worstDepth = depth
                        worstSol = sol
                if worstSol:
                    fix = shortestHorizontalExitBoxOBB(furnObbBuf, worstSol.obbOffset, _zoneObbScratch, max_pair(0.004,
                        L.fixMargin * f.s))
                    report.add("EXCLUSION_ZONE_BREACH", Obj(severity="hard", ids=[f.id, tag.id], part=worstSol.name,
                        borderKind="exclusion_box", measured=round(worstDepth), required=round(tol),
                        at=[round(furnObbBuf[worstSol.obbOffset]), round(furnObbBuf[worstSol.obbOffset + 1]),
                        round(furnObbBuf[worstSol.obbOffset + 2])],
                        message=f"{text(f.id)} ({text(worstSol.name)}) enters exclusion zone {text(tag.id)} by {text(round(worstDepth * 1000, 1))} mm",
                        suggestedFix=Obj(action="translate", id=f.id, world=[round(fix[0]), round(fix[1]),
                        round(fix[2])])))

        if appliesProps:
            for pi in range(len(props)):
                p = props[pi]
                if p.obj == obj or includes(ignore, p.id):
                    continue
                if p.maxX < zMinX or p.minX > zMaxX or p.maxY < zMinY or p.minY > zMaxY or p.maxZ < zMinZ or p.minZ > zMaxZ:
                    continue
                depth = satOBBScalar(propObbBuf, p.obbOffset, _zoneObbScratch, 0)
                if depth <= tol:
                    continue
                if not trisInsideBox(getPropWorldTris(p), _zoneObbScratch, 0, tol):
                    continue
                fix = shortestHorizontalExitBoxOBB(propObbBuf, p.obbOffset, _zoneObbScratch, max_pair(0.004,
                    L.fixMargin * p.s))
                report.add("EXCLUSION_ZONE_BREACH", Obj(severity="hard", ids=[p.id, tag.id], part="mesh",
                    borderKind="exclusion_box", measured=round(depth), required=round(tol), at=[round(p.com[0]),
                    round((p.minY + p.maxY) * 0.5), round(p.com[1])],
                    message=f"{text(p.id)} enters exclusion zone {text(tag.id)} by {text(round(depth * 1000, 1))} mm",
                    suggestedFix=Obj(action="translate", id=p.id, world=[round(fix[0]), round(fix[1]), round(fix[2])])))

        if appliesCorridors:
            zcx = _zoneObbScratch[0]
            zcy = _zoneObbScratch[1]
            zcz = _zoneObbScratch[2]
            u0x = _zoneObbScratch[3]
            u0y = _zoneObbScratch[4]
            u0z = _zoneObbScratch[5]
            u1x = _zoneObbScratch[6]
            u1y = _zoneObbScratch[7]
            u1z = _zoneObbScratch[8]
            u2x = _zoneObbScratch[9]
            u2y = _zoneObbScratch[10]
            u2z = _zoneObbScratch[11]
            h0 = _zoneObbScratch[12]
            h1 = _zoneObbScratch[13]
            h2 = _zoneObbScratch[14]

            for ci in range(len(corridors)):
                cor = corridors[ci]
                if includes(ignore, cor.id) or includes(cor.ignore, tag.id):
                    continue
                if cor.floorY + 1.80 * cor.s < zMinY or cor.floorY + 0.02 * cor.s > zMaxY:
                    continue
                stepLen = max_pair(0.005, 0.01 * cor.s)
                worstPen = 0
                worstAt = None
                outX = 0
                outZ = 0

                for k in range(length(cor.path) - 1):
                    ax = cor.path[k][0]
                    az = cor.path[k][1]
                    bx = cor.path[k + 1][0]
                    bz = cor.path[k + 1][1]
                    segLen = planar_length(bx - ax, bz - az)
                    steps = max_pair(1, math.ceil(segLen / stepLen))
                    py = max_pair(zMinY, min_pair(zMaxY, cor.floorY + 0.5 * cor.s))
                    for q in range(steps + 1):
                        t = div(q, steps)
                        px = ax + (bx - ax) * t
                        pz = az + (bz - az) * t
                        dx = px - zcx
                        dy = py - zcy
                        dz = pz - zcz
                        l0 = dx * u0x + dy * u0y + dz * u0z
                        l1 = dx * u1x + dy * u1y + dz * u1z
                        l2 = dx * u2x + dy * u2y + dz * u2z
                        p0 = h0 - abs(l0)
                        p1 = h1 - abs(l1)
                        p2 = h2 - abs(l2)
                        if p0 > tol and p1 > tol and p2 > tol:
                            pen = min_pair(p0, p2)
                            if pen > worstPen:
                                worstPen = pen
                                worstAt = [px, cor.floorY, pz]
                                if p0 <= p2:
                                    sg = 1 if l0 >= 0 else -1
                                    outX = u0x * sg
                                    outZ = u0z * sg
                                else:
                                    sg = 1 if l2 >= 0 else -1
                                    outX = u2x * sg
                                    outZ = u2z * sg
                if truthy(worstAt):
                    oLen = got if truthy(got := planar_length(outX, outZ)) else 1
                    shift = worstPen + max_pair(0.004, L.fixMargin * cor.s)
                    report.add("EXCLUSION_ZONE_BREACH", Obj(severity="hard", ids=[cor.id, tag.id], part="corridor",
                        borderKind="exclusion_box", measured=round(worstPen), required=round(tol),
                        at=[round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
                        message=f"corridor {text(cor.id)} enters exclusion zone {text(tag.id)} by {text(round(worstPen * 1000, 1))} mm",
                        suggestedFix=Obj(action="clearBorder", id=cor.id, borderId=tag.id,
                        world=[round(outX / oLen * shift), 0, round(outZ / oLen * shift)])))

        if appliesFigures:
            zcx = _zoneObbScratch[0]
            zcy = _zoneObbScratch[1]
            zcz = _zoneObbScratch[2]
            u0x = _zoneObbScratch[3]
            u0y = _zoneObbScratch[4]
            u0z = _zoneObbScratch[5]
            u1x = _zoneObbScratch[6]
            u1y = _zoneObbScratch[7]
            u1z = _zoneObbScratch[8]
            u2x = _zoneObbScratch[9]
            u2y = _zoneObbScratch[10]
            u2z = _zoneObbScratch[11]
            h0 = _zoneObbScratch[12]
            h1 = _zoneObbScratch[13]
            h2 = _zoneObbScratch[14]

            for fi in range(len(figures)):
                fig = figures[fi]
                if includes(ignore, fig.id):
                    continue
                nSpheres = extractFigureVolumes(fig.obj, _figBuf)
                partNames = FALLBACK_PART_NAMES if nSpheres <= 3 else FIGURE_PART_NAMES
                worstPen = 0
                worstPart = None
                worstAt = None
                bestOutX = 1
                bestOutZ = 0

                for k in range(nSpheres):
                    o = k * 5
                    sx = _figBuf[o]
                    sy = _figBuf[o + 1]
                    sz = _figBuf[o + 2]
                    sr = _figBuf[o + 3]
                    dx = sx - zcx
                    dy = sy - zcy
                    dz = sz - zcz
                    l0 = dx * u0x + dy * u0y + dz * u0z
                    l1 = dx * u1x + dy * u1y + dz * u1z
                    l2 = dx * u2x + dy * u2y + dz * u2z
                    cx = max_pair(-h0, min_pair(h0, l0))
                    cy = max_pair(-h1, min_pair(h1, l1))
                    cz = max_pair(-h2, min_pair(h2, l2))
                    dist = math.hypot(l0 - cx, l1 - cy, l2 - cz)
                    pen = 0
                    ox = 0
                    oz = 0
                    if dist > 1e-9:
                        pen = sr - dist
                        if pen > tol:
                            dl0 = l0 - cx
                            dl2 = l2 - cz
                            ox = dl0 * u0x + dl2 * u2x
                            oz = dl0 * u0z + dl2 * u2z
                    else:
                        # Sphere center inside box
                        p0 = h0 - abs(l0) + sr
                        p2 = h2 - abs(l2) + sr
                        pen = min_pair(p0, p2)
                        if p0 <= p2:
                            sg = 1 if l0 >= 0 else -1
                            ox = u0x * sg
                            oz = u0z * sg
                        else:
                            sg = 1 if l2 >= 0 else -1
                            ox = u2x * sg
                            oz = u2z * sg
                    if pen > tol and pen > worstPen:
                        worstPen = pen
                        worstPart = at(partNames, k) or f"sphere.{k}"
                        worstAt = [sx, sy, sz]
                        ol = got_2 if truthy(got_2 := planar_length(ox, oz)) else 1
                        bestOutX = ox / ol
                        bestOutZ = oz / ol
                if worstPen > 0:
                    shift = worstPen + max_pair(0.004, L.fixMargin * fig.s)
                    report.add("EXCLUSION_ZONE_BREACH", Obj(severity="hard", ids=[fig.id, tag.id], part=worstPart,
                        borderKind="exclusion_box", measured=round(worstPen), required=round(tol),
                        at=[round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
                        message=f"figure {text(fig.id)} ({text(worstPart)}) enters exclusion zone {text(tag.id)} by {text(round(worstPen * 1000, 1))} mm",
                        suggestedFix=Obj(action="translate", id=fig.id, world=[round(bestOutX * shift), 0,
                        round(bestOutZ * shift)])))
        return

    # ── Shape 2: POLYGON (extruded convex or concave prism) ────────────────
    if shape == "polygon":
        polyLocal = tag.polygon if truthy(tag.polygon) else [[tag.rect.minX, tag.rect.minZ], [tag.rect.maxX,
            tag.rect.minZ], [tag.rect.maxX, tag.rect.maxZ], [tag.rect.minX, tag.rect.maxZ]]
        cxL = 0
        czL = 0
        for i in range(len(polyLocal)):
            cxL += polyLocal[i][0]
            czL += polyLocal[i][1]
        cxL /= len(polyLocal) or 1
        czL /= len(polyLocal) or 1
        refY = tag.yMin if is_finite(tag.yMin) else 0
        src = resolvePolyToFlatCCW(polyLocal, None, e, refY)
        polyFlat, n, minX, maxX, minZ, maxZ = src.polyFlat, src.n, src.minX, src.maxX, src.minZ, src.maxZ
        yMinW_2 = applyXYZ(e, cxL, tag.yMin, czL)[1] if is_finite(tag.yMin) else -math.inf
        yMaxW_2 = applyXYZ(e, cxL, tag.yMax, czL)[1] if is_finite(tag.yMax) else math.inf

        if appliesFurn:
            for fi in range(len(furniture)):
                f = furniture[fi]
                if f.obj == obj or includes(ignore, f.id):
                    continue
                if f.y1 < yMinW_2 + tol or f.y0 > yMaxW_2 - tol:
                    continue
                worst = None
                worstPart = None
                for si in range(length(f.solids)):
                    sol = f.solids[si]
                    if sol.maxX < minX or sol.minX > maxX or sol.maxZ < minZ or sol.minZ > maxZ:
                        continue
                    if sol.maxY < yMinW_2 + tol or sol.minY > yMaxW_2 - tol:
                        continue
                    hit = hullPolygonOverlapAndExit(sol.hull, polyFlat, n, tol, max_pair(0.004, L.fixMargin * f.s))
                    if hit and (not worst or hit.pen > worst.pen):
                        worst = hit
                        worstPart = sol.name
                if worst:
                    report.add("EXCLUSION_ZONE_BREACH", Obj(severity="hard", ids=[f.id, tag.id], part=worstPart,
                        borderKind="exclusion_polygon", measured=round(worst.pen), required=round(tol),
                        at=[round(worst.atX), round(f.y0), round(worst.atZ)],
                        message=f"{text(f.id)} ({text(worstPart)}) enters polygon exclusion zone {text(tag.id)} by {text(round(worst.pen * 1000, 1))} mm",
                        suggestedFix=Obj(action="translate", id=f.id, world=[round(worst.fixX), 0, round(worst.fixZ)])))

        if appliesProps:
            for pi in range(len(props)):
                p = props[pi]
                if p.obj == obj or includes(ignore, p.id):
                    continue
                if p.maxX < minX or p.minX > maxX or p.maxZ < minZ or p.minZ > maxZ:
                    continue
                if p.maxY < yMinW_2 + tol or p.minY > yMaxW_2 - tol:
                    continue
                hit = hullPolygonOverlapAndExit(p.fullHull, polyFlat, n, tol, max_pair(0.004, L.fixMargin * p.s))
                if hit:
                    report.add("EXCLUSION_ZONE_BREACH", Obj(severity="hard", ids=[p.id, tag.id], part="footprint",
                        borderKind="exclusion_polygon", measured=round(hit.pen), required=round(tol),
                        at=[round(hit.atX), round((p.minY + p.maxY) * 0.5), round(hit.atZ)],
                        message=f"{text(p.id)} enters polygon exclusion zone {text(tag.id)} by {text(round(hit.pen * 1000, 1))} mm",
                        suggestedFix=Obj(action="translate", id=p.id, world=[round(hit.fixX), 0, round(hit.fixZ)])))

        if appliesCorridors:
            for ci in range(len(corridors)):
                cor = corridors[ci]
                if includes(ignore, cor.id) or includes(cor.ignore, tag.id):
                    continue
                if cor.floorY + 1.80 * cor.s < yMinW_2 or cor.floorY + 0.02 * cor.s > yMaxW_2:
                    continue
                stepLen = max_pair(0.005, 0.01 * cor.s)
                worstPen = 0
                worstAt = None
                outX = 0
                outZ = 0

                for k in range(length(cor.path) - 1):
                    ax = cor.path[k][0]
                    az = cor.path[k][1]
                    bx = cor.path[k + 1][0]
                    bz = cor.path[k + 1][1]
                    segLen = planar_length(bx - ax, bz - az)
                    steps = max_pair(1, math.ceil(segLen / stepLen))
                    for q in range(steps + 1):
                        t = div(q, steps)
                        px = ax + (bx - ax) * t
                        pz = az + (bz - az) * t
                        polygonSignedDistance2D(px, pz, polyFlat, None, n, _sdOut)
                        if _sdOut[0] > tol and _sdOut[0] > worstPen:
                            worstPen = _sdOut[0]
                            worstAt = [px, cor.floorY, pz]
                            outX = -_sdOut[1]
                            outZ = -_sdOut[2]
                if truthy(worstAt):
                    shift = worstPen + max_pair(0.004, L.fixMargin * cor.s)
                    report.add("EXCLUSION_ZONE_BREACH", Obj(severity="hard", ids=[cor.id, tag.id], part="corridor",
                        borderKind="exclusion_polygon", measured=round(worstPen), required=round(tol),
                        at=[round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
                        message=f"corridor {text(cor.id)} enters polygon exclusion zone {text(tag.id)} by {text(round(worstPen * 1000, 1))} mm",
                        suggestedFix=Obj(action="clearBorder", id=cor.id, borderId=tag.id, world=[round(outX * shift),
                        0, round(outZ * shift)])))

        if appliesFigures:
            for fi in range(len(figures)):
                fig = figures[fi]
                if includes(ignore, fig.id):
                    continue
                nSpheres = extractFigureVolumes(fig.obj, _figBuf)
                partNames = FALLBACK_PART_NAMES if nSpheres <= 3 else FIGURE_PART_NAMES
                worstPen = 0
                worstPart = None
                worstAt = None
                outX = 1
                outZ = 0

                for k in range(nSpheres):
                    o = k * 5
                    sx = _figBuf[o]
                    sy = _figBuf[o + 1]
                    sz = _figBuf[o + 2]
                    sr = _figBuf[o + 3]
                    if sy + sr < yMinW_2 + tol or sy - sr > yMaxW_2 - tol:
                        continue
                    polygonSignedDistance2D(sx, sz, polyFlat, None, n, _sdOut)
                    pen = _sdOut[0] + sr
                    if pen > tol and pen > worstPen:
                        worstPen = pen
                        worstPart = at(partNames, k) or f"sphere.{k}"
                        worstAt = [sx, sy, sz]
                        outX = -_sdOut[1]
                        outZ = -_sdOut[2]
                if worstPen > 0:
                    shift = worstPen + max_pair(0.004, L.fixMargin * fig.s)
                    report.add("EXCLUSION_ZONE_BREACH", Obj(severity="hard", ids=[fig.id, tag.id], part=worstPart,
                        borderKind="exclusion_polygon", measured=round(worstPen), required=round(tol),
                        at=[round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
                        message=f"figure {text(fig.id)} ({text(worstPart)}) enters polygon exclusion zone {text(tag.id)} by {text(round(worstPen * 1000, 1))} mm",
                        suggestedFix=Obj(action="translate", id=fig.id, world=[round(outX * shift), 0,
                        round(outZ * shift)])))
        return

    # ── Shape 3: CYLINDER ([center, radius, yMin, yMax]) ───────────────────
    cLocal = tag.center if truthy(tag.center) else [0, 0]
    clx = cLocal[0]
    clz = cLocal[2] if len(cLocal) == 3 else cLocal[1]
    wcx, wcz = take(applyXZ(e, clx, 0, clz), 2)
    R = (tag.radius or 0) * s
    yMinW = applyXYZ(e, clx, tag.yMin, clz)[1] if is_finite(tag.yMin) else -math.inf
    yMaxW = applyXYZ(e, clx, tag.yMax, clz)[1] if is_finite(tag.yMax) else math.inf

    if appliesFurn:
        for fi in range(len(furniture)):
            f = furniture[fi]
            if f.obj == obj or includes(ignore, f.id):
                continue
            if f.y1 < yMinW + tol or f.y0 > yMaxW - tol:
                continue
            worstPen = 0
            worstSol = None
            bestFixX = 0
            bestFixZ = 0
            atX = wcx
            atZ = wcz

            for si in range(length(f.solids)):
                sol = f.solids[si]
                if sol.maxX < wcx - R or sol.minX > wcx + R or sol.maxZ < wcz - R or sol.minZ > wcz + R:
                    continue
                if sol.maxY < yMinW + tol or sol.minY > yMaxW - tol:
                    continue
                d = distPointPolygon([wcx, wcz], sol.hull)
                pen = R - d
                if pen > tol and pen > worstPen:
                    worstPen = pen
                    worstSol = sol
                    fixM = max_pair(0.004, L.fixMargin * f.s)
                    if d > 1e-6:
                        qx, qz = take(closestPointOnConvexHull(wcx, wcz, sol.hull), 2)
                        ux = (qx - wcx) / d
                        uz = (qz - wcz) / d
                        bestFixX = ux * (pen + fixM)
                        bestFixZ = uz * (pen + fixM)
                        atX = qx
                        atZ = qz
                    else:
                        cen = polygonCentroid(sol.hull)
                        ux = cen[0] - wcx
                        uz = cen[1] - wcz
                        ul = planar_length(ux, uz)
                        if ul > 1e-9:
                            ux /= ul
                            uz /= ul
                        else:
                            ux = 1
                            uz = 0
                        minPr = math.inf
                        for vi in range(length(sol.hull)):
                            pr = (sol.hull[vi][0] - wcx) * ux + (sol.hull[vi][1] - wcz) * uz
                            if pr < minPr:
                                minPr = pr
                        shift = R - minPr + fixM
                        bestFixX = ux * shift
                        bestFixZ = uz * shift
                        atX = cen[0]
                        atZ = cen[1]
            if worstSol:
                report.add("EXCLUSION_ZONE_BREACH", Obj(severity="hard", ids=[f.id, tag.id], part=worstSol.name,
                    borderKind="exclusion_cylinder", measured=round(worstPen), required=round(tol), at=[round(atX),
                    round(worstSol.y0), round(atZ)],
                    message=f"{text(f.id)} ({text(worstSol.name)}) enters cylindrical exclusion zone {text(tag.id)} by {text(round(worstPen * 1000, 1))} mm",
                    suggestedFix=Obj(action="translate", id=f.id, world=[round(bestFixX), 0, round(bestFixZ)])))

    if appliesProps:
        for pi in range(len(props)):
            p = props[pi]
            if p.obj == obj or includes(ignore, p.id):
                continue
            if p.maxX < wcx - R or p.minX > wcx + R or p.maxZ < wcz - R or p.minZ > wcz + R:
                continue
            if p.maxY < yMinW + tol or p.minY > yMaxW - tol:
                continue
            d = distPointPolygon([wcx, wcz], p.fullHull)
            pen = R - d
            if pen <= tol:
                continue
            if not trisOverlapCylinder(getPropWorldTris(p), wcx, wcz, R, yMinW, yMaxW, tol):
                continue
            fixM = max_pair(0.004, L.fixMargin * p.s)
            fixX = fixZ = atX = atZ = undefined
            if d > 1e-6:
                qx, qz = take(closestPointOnConvexHull(wcx, wcz, p.fullHull), 2)
                ux = (qx - wcx) / d
                uz = (qz - wcz) / d
                fixX = ux * (pen + fixM)
                fixZ = uz * (pen + fixM)
                atX = qx
                atZ = qz
            else:
                ux = p.com[0] - wcx
                uz = p.com[1] - wcz
                ul = planar_length(ux, uz)
                if ul > 1e-9:
                    ux /= ul
                    uz /= ul
                else:
                    ux = 1
                    uz = 0
                minPr = math.inf
                for vi in irange(length(p.fullHull)):
                    pr = (p.fullHull[vi][0] - wcx) * ux + (p.fullHull[vi][1] - wcz) * uz
                    if pr < minPr:
                        minPr = pr
                shift = R - minPr + fixM
                fixX = ux * shift
                fixZ = uz * shift
                atX = p.com[0]
                atZ = p.com[1]
            report.add("EXCLUSION_ZONE_BREACH", Obj(severity="hard", ids=[p.id, tag.id], part="mesh",
                borderKind="exclusion_cylinder", measured=round(pen), required=round(tol), at=[round(atX),
                round((p.minY + p.maxY) * 0.5), round(atZ)],
                message=f"{text(p.id)} enters cylindrical exclusion zone {text(tag.id)} by {text(round(pen * 1000, 1))} mm",
                suggestedFix=Obj(action="translate", id=p.id, world=[round(fixX), 0, round(fixZ)])))

    if appliesCorridors:
        for ci in range(len(corridors)):
            cor = corridors[ci]
            if includes(ignore, cor.id) or includes(cor.ignore, tag.id):
                continue
            if cor.floorY + 1.80 * cor.s < yMinW or cor.floorY + 0.02 * cor.s > yMaxW:
                continue
            stepLen = max_pair(0.005, 0.01 * cor.s)
            worstPen = 0
            worstAt = None
            outX = 1
            outZ = 0

            for k in range(length(cor.path) - 1):
                ax = cor.path[k][0]
                az = cor.path[k][1]
                bx = cor.path[k + 1][0]
                bz = cor.path[k + 1][1]
                segLen = planar_length(bx - ax, bz - az)
                steps = max_pair(1, math.ceil(segLen / stepLen))
                for q in range(steps + 1):
                    t = div(q, steps)
                    px = ax + (bx - ax) * t
                    pz = az + (bz - az) * t
                    dist = planar_length(px - wcx, pz - wcz)
                    pen = R - dist
                    if pen > tol and pen > worstPen:
                        worstPen = pen
                        worstAt = [px, cor.floorY, pz]
                        if dist > 1e-9:
                            outX = (px - wcx) / dist
                            outZ = (pz - wcz) / dist
                        else:
                            outX = 1
                            outZ = 0
            if truthy(worstAt):
                shift = worstPen + max_pair(0.004, L.fixMargin * cor.s)
                report.add("EXCLUSION_ZONE_BREACH", Obj(severity="hard", ids=[cor.id, tag.id], part="corridor",
                    borderKind="exclusion_cylinder", measured=round(worstPen), required=round(tol),
                    at=[round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
                    message=f"corridor {text(cor.id)} enters cylindrical exclusion zone {text(tag.id)} by {text(round(worstPen * 1000, 1))} mm",
                    suggestedFix=Obj(action="clearBorder", id=cor.id, borderId=tag.id, world=[round(outX * shift), 0,
                    round(outZ * shift)])))

    if appliesFigures:
        for fi in range(len(figures)):
            fig = figures[fi]
            if includes(ignore, fig.id):
                continue
            nSpheres = extractFigureVolumes(fig.obj, _figBuf)
            partNames = FALLBACK_PART_NAMES if nSpheres <= 3 else FIGURE_PART_NAMES
            worstPen = 0
            worstPart = None
            worstAt = None
            outX = 1
            outZ = 0

            for k in range(nSpheres):
                o = k * 5
                sx = _figBuf[o]
                sy = _figBuf[o + 1]
                sz = _figBuf[o + 2]
                sr = _figBuf[o + 3]
                if sy + sr < yMinW + tol or sy - sr > yMaxW - tol:
                    continue
                dist = planar_length(sx - wcx, sz - wcz)
                pen = R + sr - dist
                if pen > tol and pen > worstPen:
                    worstPen = pen
                    worstPart = at(partNames, k) or f"sphere.{k}"
                    worstAt = [sx, sy, sz]
                    if dist > 1e-9:
                        outX = (sx - wcx) / dist
                        outZ = (sz - wcz) / dist
                    else:
                        outX = 1
                        outZ = 0
            if worstPen > 0:
                shift = worstPen + max_pair(0.004, L.fixMargin * fig.s)
                report.add("EXCLUSION_ZONE_BREACH", Obj(severity="hard", ids=[fig.id, tag.id], part=worstPart,
                    borderKind="exclusion_cylinder", measured=round(worstPen), required=round(tol),
                    at=[round(worstAt[0]), round(worstAt[1]), round(worstAt[2])],
                    message=f"figure {text(fig.id)} ({text(worstPart)}) enters cylindrical exclusion zone {text(tag.id)} by {text(round(worstPen * 1000, 1))} mm",
                    suggestedFix=Obj(action="translate", id=fig.id, world=[round(outX * shift), 0,
                    round(outZ * shift)])))

# ── Scene Traversal Helper (Figures + Fallback Tag Collection) ──────────────
def collectBorderExtras(root, tags):
    needBorders = not isinstance(tags.borders, list)
    needEnclosures = not isinstance(tags.enclosures, list)
    needExclusions = not isinstance(tags.exclusionZones, list)
    needFigures = not isinstance(tags.figures, list)

    borders = [] if needBorders else tags.borders
    enclosures = [] if needEnclosures else tags.enclosures
    exclusionZones = [] if needExclusions else tags.exclusionZones
    figureObjs = [] if needFigures else tags.figures

    if needBorders or needEnclosures or needExclusions or needFigures:
        def visit(o, *_):
            if not o.visible:
                return
            u = o.userData
            if u:
                nx = u.nx
                if nx:
                    if needBorders and truthy(nx.borders):
                        for i in range(length(nx.borders)):
                            borders.append(Obj(obj=o, tag=nx.borders[i]))
                    if needEnclosures and truthy(nx.enclosures):
                        for i in range(length(nx.enclosures)):
                            enclosures.append(Obj(obj=o, tag=nx.enclosures[i]))
                    if needExclusions and truthy(nx.exclusionZones):
                        for i in range(length(nx.exclusionZones)):
                            exclusionZones.append(Obj(obj=o, tag=nx.exclusionZones[i]))
                if needFigures and (u.figure or u.nxFigure or get(u, "isHumanFigure")):
                    figureObjs.append(o)
            for i in range(length(o.children)):
                visit(o.children[i])
        visit(root)

    return Obj(borders=borders, enclosures=enclosures, exclusionZones=exclusionZones, figureObjs=figureObjs)

# ── Public Entry Point: auditPhysicalBorders ────────────────────────────────
def auditPhysicalBorders(root, context=None, opts=undefined):
    """Audits physical borders, hard walls, room/compartment enclosures, ceiling
    clearance, and exclusion zones under `root`.

    Works BOTH:
      1. Embedded inside `auditSceneSpatial(root)` via shared `context = { tags,
         surfaces, props, furniture, solidEntries, propObbBuf, furnObbBuf, report }`
         (zero duplicate scene traversal or OBB packing!).
      2. Standalone (`context = null`), returning `{ ok, violations, counts, stats }`.
    """
    if opts is undefined:
        opts = Obj()
    started = now()
    L = merge(BORDER_LIMITS, opts.borderLimits) if opts.borderLimits else BORDER_LIMITS
    standalone = not context or not context.report

    tags = surfaces = props = furniture = solidEntries = propObbBuf = furnObbBuf = report = undefined
    if standalone:
        root.updateMatrixWorld(True)
        tags = collectTags(root)
        surfaces = resolveSurfacesLocal(tags)
        props = resolvePropsLocal(tags)
        resolvedF = resolveFurnitureLocal(tags)
        furniture = resolvedF.furniture
        solidEntries = resolvedF.solidEntries
        propObbBuf = _standalonePropObb
        furnObbBuf = _standaloneFurnObb
        report = makeStandaloneReport(started)

        # Resolve prop stack links and support surfaces for compartment matching in standalone mode
        propById = Map()
        for i in range(len(props)):
            propById.set(props[i].id, props[i])
        surfById = Map()
        for i in range(len(surfaces)):
            surfById.set(surfaces[i].id, surfaces[i])
        for i in range(len(props)):
            p = props[i]
            if p.tag.stackParentId:
                p.stackParent = propById.get(p.tag.stackParentId) or None
                continue
            if p.tag.restOn and surfById.has(p.tag.restOn):
                p.support = Obj(kind="surface", surf=surfById.get(p.tag.restOn))
                continue
            if p.tag.held or p.tag.mounted:
                continue
            bestSurf = None
            bestScore = math.inf
            for si in range(len(surfaces)):
                s = surfaces[si]
                if p.maxX < s.minX - 1e-3 or p.minX > s.maxX + 1e-3 or p.maxZ < s.minZ - 1e-3 or p.minZ > s.maxZ + 1e-3:
                    continue
                inside = pointInConvex(p.com, s.poly, 1e-9)
                if not inside:
                    continue
                d = p.bottomY - s.topY
                if d < -0.05 or d > 0.25 * p.s:
                    continue
                score = abs(d)
                if score < bestScore:
                    bestScore = score
                    bestSurf = s
            if bestSurf:
                p.support = Obj(kind="surface", surf=bestSurf)
    else:
        tags = context.tags
        surfaces = context.surfaces
        props = context.props
        furniture = context.furniture
        solidEntries = context.solidEntries
        propObbBuf = context.propObbBuf
        furnObbBuf = context.furnObbBuf
        report = context.report

    beforeViolations = length(report.violations)
    src = collectBorderExtras(root, tags)
    borderTags, enclosureTags, exclusionTags, figureObjs = src.borders, src.enclosures, src.exclusionZones, src.figureObjs

    # Fast exit if nothing to audit
    hardWalls = []
    for i in range(length(tags.walls)):
        entry = tags.walls[i]
        if entry.tag.hard is not False:
            hardWalls.append(entry)
    enforceFloorPerimeter = bool(opts.enforceFloorPerimeter)

    if len(hardWalls) == 0 and len(borderTags) == 0 and len(enclosureTags) == 0 and len(exclusionTags) == 0 and not enforceFloorPerimeter:
        if standalone:
            return report.finish(Obj(walls=0, borders=0, enclosures=0, exclusionZones=0, figures=len(figureObjs)))
        return Obj(walls=0, borders=0, enclosures=0, exclusionZones=0, figures=len(figureObjs), violationsAdded=0)

    # Resolve corridors & figures once
    def fn(opts):
        obj, tag = opts.obj, opts.tag
        e = obj.matrixWorld.elements
        s = uniformScale(e)
        return Obj(id=tag.id, obj=obj, tag=tag, s=s, floorY=applyXYZ(e, 0, tag.floorY or 0, 0)[1], path=[applyXZ(e, x,
            tag.floorY or 0, z) for x, z, *_ in tag.path], ignore=tag.ignore if isinstance(tag.ignore, list) else [])
    corridors = [fn(v) for v in tags.corridors]

    figures = [Obj(id=get(get(obj.userData, "figure"), "name") or obj.name or f"figure.{text(idx)}", obj=obj,
        s=uniformScale(obj.matrixWorld.elements) * default(get(get(obj.userData, "figureMetrics"),
        "s") if nil(got := get(get(obj.userData, "figure"), "scale")) else got, 1)) for idx,
        obj in enumerate(figureObjs)]

    # Pre-resolve room enclosures so multi-room scenes scope both room walls and enclosures per shell
    resolvedEnclosures = [resolveEnclosure(it.obj, it.tag) for it in enclosureTags]
    roomEnclosures = []
    compEnclosures = []
    for i in range(len(resolvedEnclosures)):
        if resolvedEnclosures[i].scope == "room":
            roomEnclosures.append(resolvedEnclosures[i])
        else:
            compEnclosures.append(resolvedEnclosures[i])
    hasRoomEnclosure = len(roomEnclosures) > 0

    rFurn = None
    rProps = None
    rCors = None
    rFigs = None
    if len(roomEnclosures) > 1:
        def pickRoom(obj, px, pz):
            for ri in range(len(roomEnclosures)):
                if isAncestor(roomEnclosures[ri].obj, obj):
                    return ri
            bestIdx = 0
            bestSd = -math.inf
            for ri in range(len(roomEnclosures)):
                E = roomEnclosures[ri]
                polygonSignedDistance2D(px, pz, E.polyFlat, E.edgeClasses, E.n, _sdAux)
                if _sdAux[0] > bestSd:
                    bestSd = _sdAux[0]
                    bestIdx = ri
            return bestIdx
        rFurn = [[] for _ in roomEnclosures]
        rProps = [[] for _ in roomEnclosures]
        rCors = [[] for _ in roomEnclosures]
        rFigs = [[] for _ in roomEnclosures]
        for i in range(len(furniture)):
            f = furniture[i]
            c = polygonCentroid(f.hull)
            rFurn[pickRoom(f.obj, c[0], c[1])].append(f)
        for i in range(len(props)):
            p = props[i]
            rProps[pickRoom(p.obj, p.com[0], p.com[1])].append(p)
        for i in range(len(corridors)):
            cor = corridors[i]
            pt = at(cor.path, 0) or [0, 0]
            rCors[pickRoom(cor.obj, pt[0], pt[1])].append(cor)
        for i in range(len(figures)):
            fig = figures[i]
            fe = fig.obj.matrixWorld.elements
            rFigs[pickRoom(fig.obj, fe[12], fe[14])].append(fig)

    # 1. Hard walls (`WALL_PENETRATION`)
    for i in range(len(hardWalls)):
        W = resolvePlaneBorder(hardWalls[i].obj, hardWalls[i].tag, True)
        roomIdx = -1
        if len(roomEnclosures) > 1:
            for ri in range(len(roomEnclosures)):
                if W.obj == roomEnclosures[ri].obj or isAncestor(roomEnclosures[ri].obj, W.obj):
                    roomIdx = ri
                    break
        if roomIdx >= 0:
            auditPlaneBorder(report, W, rFurn[roomIdx], rProps[roomIdx], propObbBuf, rCors[roomIdx], rFigs[roomIdx], L)
        else:
            auditPlaneBorder(report, W, furniture, props, propObbBuf, corridors, figures, L)

    # 2. Explicit borders (`BORDER_BREACH`)
    for i in range(len(borderTags)):
        B = resolvePlaneBorder(borderTags[i].obj, borderTags[i].tag, False)
        auditPlaneBorder(report, B, furniture, props, propObbBuf, corridors, figures, L)

    # 3. Enclosures (`ENCLOSURE_BREACH` & `CEILING_CLEARANCE_BREACH`)
    if len(roomEnclosures) == 1:
        auditRoomEnclosure(report, roomEnclosures[0], furniture, props, corridors, figures, L)
    elif len(roomEnclosures) > 1:
        for ri in range(len(roomEnclosures)):
            auditRoomEnclosure(report, roomEnclosures[ri], rFurn[ri], rProps[ri], rCors[ri], rFigs[ri], L)

    for i in range(len(compEnclosures)):
        auditCompartmentEnclosure(report, compEnclosures[i], props, L)

    # Optional synthesized open-edge floor perimeter when no explicit room enclosure exists
    if enforceFloorPerimeter and not hasRoomEnclosure:
        bestFloor = None
        for i in range(len(surfaces)):
            if surfaces[i].type == "floor" and (not bestFloor or surfaces[i].area > bestFloor.area):
                bestFloor = surfaces[i]
        if bestFloor:
            n = length(bestFloor.poly)
            polyFlat = Float64Array(n * 2)
            for i in irange(n):
                polyFlat[i * 2] = bestFloor.poly[i][0]
                polyFlat[i * 2 + 1] = bestFloor.poly[i][1]
            synth = Obj(id=f"{text(bestFloor.id)}.perimeter", scope="room", obj=bestFloor.obj, tag=None,
                e=bestFloor.obj.matrixWorld.elements, s=bestFloor.s, polyFlat=polyFlat, n=n,
                edgeClasses=fill([undefined] * int(n), "open"), minX=bestFloor.minX, maxX=bestFloor.maxX,
                minZ=bestFloor.minZ, maxZ=bestFloor.maxZ, minY=None, maxY=None, arch=None, invMat=None, pockets=[],
                surfaceIds=None, ignore=[])
            auditRoomEnclosure(report, synth, furniture, props, corridors, figures, L)

    # 4. Exclusion zones (`EXCLUSION_ZONE_BREACH`)
    for i in range(len(exclusionTags)):
        auditExclusionZone(report, exclusionTags[i].obj, exclusionTags[i].tag, furniture, solidEntries, furnObbBuf,
            props, propObbBuf, corridors, figures, L)

    stats = Obj(walls=len(hardWalls), borders=len(borderTags), enclosures=len(resolvedEnclosures),
        exclusionZones=len(exclusionTags), figures=len(figures))
    if standalone:
        return report.finish(stats)
    return merge(stats, violationsAdded=length(report.violations) - beforeViolations)

