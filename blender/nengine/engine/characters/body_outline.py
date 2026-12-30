# SPDX-License-Identifier: MIT
# Translated from src/characters/body_outline.js. Do not edit.
"""NEngine Dressed Body Outline, Lap Contact & Smooth Arm Clearance (Pure CPU)

Measures a figure's drawn trunk, coat, skirt, apron, and clothed legs directly on its posed
meshes via `solid_depth.js` BVHs (reusing `body_map.js` visibility rules and `clothing.js`
width/hand tables) so `outline.depth(point, radius)` agrees with `createSolid()` across
standing, bent, and seated postures with zero per-frame allocations.
"""
import math
from ..js import (Float64Array, Int32Array, JsTypeError, Map, Obj, RangeError, Regex, Set, at, default, div, fields,
    fixed, get, irange, is_finite, is_number, is_object, join, json_text, keys, length, map_with, merge, nil, omit,
    put as js_put, slice_of, take, text, truthy, undefined, with_getters)
from . import figures as _figures
from ..core import three as T
from ..core.math import clamp, lerp
from ..validation.body_map import isShown
from ..validation.solid_depth import createSolid, depthAtXYZ, outerWallIndex
from .clothing import SLEEVE, tubeWidthAt, handSpheresOf, restClothes
from .hand_model import createHandPose
from .arm_posture import ARM_POSTURE_LIMITS, readArmPosture
from ..runtime.solve_cache import (computeFigureSignature, computeGarmentSignature, createHasher, getGlobalSolveCache,
    hashSolveInput, mixActiveSeats)

_stack = Int32Array(256)
_closest = Float64Array(3)
_v0, _v1, _v2, _v3, _v4, _v5, _armS, _armE, _armW = take([T.Vector3() for _ in range(9)], 9)
_q0 = T.Quaternion()
_q1 = T.Quaternion()
_m0 = T.Matrix4()
_invParent = T.Matrix4()
_eZXY = T.Euler(0, 0, 0, "ZXY")
_fwdZ = T.Vector3(0, 0, 1)
_legBuf = Obj(hip=[0, 0, 0], knee=[0, 0, 0], ankle=[0, 0, 0])
_rawApply = Map()

def registerApplyPose(figure, fn):
    """Registers `createFigure`'s internal `applyPose` so planning probes never trip external spies."""
    _rawApply.set(figure, fn)

def applyRaw(figure, pose):
    return (_rawApply.get(figure) or figure.applyPose)(pose)

# ── Exact BVH exterior distance & vertical lap raycast on `solid_depth.js` solids ──
def closestPointOnTri(p, a, b, c, x, y, z):
    ax = p[a]
    ay = at(p, a + 1)
    az = at(p, a + 2)
    bx = p[b]
    by = at(p, b + 1)
    bz = at(p, b + 2)
    cx = p[c]
    cy = at(p, c + 1)
    cz = at(p, c + 2)
    abx = bx - ax
    aby = by - ay
    abz = bz - az
    acx = cx - ax
    acy = cy - ay
    acz = cz - az
    apx = x - ax
    apy = y - ay
    apz = z - az
    d1 = abx * apx + aby * apy + abz * apz
    d2 = acx * apx + acy * apy + acz * apz
    if d1 <= 0 and d2 <= 0:
        _closest[0] = ax
        _closest[1] = ay
        _closest[2] = az
        return
    bpx = x - bx
    bpy = y - by
    bpz = z - bz
    d3 = abx * bpx + aby * bpy + abz * bpz
    d4 = acx * bpx + acy * bpy + acz * bpz
    if d3 >= 0 and d4 <= d3:
        _closest[0] = bx
        _closest[1] = by
        _closest[2] = bz
        return
    vc = d1 * d4 - d3 * d2
    if vc <= 0 and d1 >= 0 and d3 <= 0:
        v_2 = d1 / (got if truthy(got := d1 - d3) else 1)
        _closest[0] = ax + v_2 * abx
        _closest[1] = ay + v_2 * aby
        _closest[2] = az + v_2 * abz
        return
    cpx = x - cx
    cpy = y - cy
    cpz = z - cz
    d5 = abx * cpx + aby * cpy + abz * cpz
    d6 = acx * cpx + acy * cpy + acz * cpz
    if d6 >= 0 and d5 <= d6:
        _closest[0] = cx
        _closest[1] = cy
        _closest[2] = cz
        return
    vb = d5 * d2 - d1 * d6
    if vb <= 0 and d2 >= 0 and d6 <= 0:
        w_2 = d2 / (got_2 if truthy(got_2 := d2 - d6) else 1)
        _closest[0] = ax + w_2 * acx
        _closest[1] = ay + w_2 * acy
        _closest[2] = az + w_2 * acz
        return
    va = d3 * d6 - d5 * d4
    if va <= 0 and d4 - d3 >= 0 and d5 - d6 >= 0:
        w_2 = (d4 - d3) / (got_3 if truthy(got_3 := d4 - d3 + (d5 - d6)) else 1)
        _closest[0] = bx + w_2 * (cx - bx)
        _closest[1] = by + w_2 * (cy - by)
        _closest[2] = bz + w_2 * (cz - bz)
        return
    den = 1 / (got_4 if truthy(got_4 := va + vb + vc) else 1)
    v = vb * den
    w = vc * den
    _closest[0] = ax + abx * v + acx * w
    _closest[1] = ay + aby * v + acy * w
    _closest[2] = az + abz * v + acz * w

def boxDistSq(bb, node, x, y, z):
    o = 6 * node
    dx = bb[o] - x if x < bb[o] else x - bb[o + 3] if x > bb[o + 3] else 0
    dy = bb[o + 1] - y if y < bb[o + 1] else y - bb[o + 4] if y > bb[o + 4] else 0
    dz = bb[o + 2] - z if z < bb[o + 2] else z - bb[o + 5] if z > bb[o + 5] else 0
    return dx * dx + dy * dy + dz * dz

def nearestDistSqBVH(solid, x, y, z, bestD2):
    """Squared Euclidean distance from `(x, y, z)` to nearest real (non-cap) triangle of `solid`. Zero GC."""
    if not solid.nt:
        return bestD2
    if not solid.loaded:
        solid.load()
    if solid.fit < 0:
        solid.refit()
    bb, na, nb, nr, order, tri, p, cap = solid.bb, solid.na, solid.nb, solid.nr, solid.order, solid.tri, solid.p, solid.cap
    top = 0
    _stack[(top := top + 1) - 1] = 0
    while top > 0:
        node = _stack[(top := top - 1)]
        if boxDistSq(bb, node, x, y, z) >= bestD2:
            continue
        right = nr[node]
        if right < 0:
            i = na[node]
            end = nb[node]
            while i < end:
                t = order[i]
                if at(cap, t):
                    i += 1
                    continue
                closestPointOnTri(p, 3 * tri[3 * t], 3 * tri[3 * t + 1], 3 * tri[3 * t + 2], x, y, z)
                dx = _closest[0] - x
                dy = _closest[1] - y
                dz = _closest[2] - z
                d2 = dx * dx + dy * dy + dz * dz
                if d2 < bestD2:
                    bestD2 = d2
                i += 1
            continue
        left = node + 1
        dl = boxDistSq(bb, left, x, y, z)
        dr = boxDistSq(bb, right, x, y, z)
        if dl < dr:
            if dr < bestD2:
                _stack[(top := top + 1) - 1] = right
            if dl < bestD2:
                _stack[(top := top + 1) - 1] = left
        else:
            if dl < bestD2:
                _stack[(top := top + 1) - 1] = left
            if dr < bestD2:
                _stack[(top := top + 1) - 1] = right
    return bestD2

def rayDownSolids(solids, x, yTop, z, outHit):
    """Highest upward-facing real triangle hit straight below `(x, yTop, z)` across `solids`. Zero GC."""
    bestY = -math.inf
    bnx = 0
    bny = 1
    bnz = 0
    for si in range(len(solids)):
        solid = solids[si]
        if not solid.nt:
            continue
        if not solid.loaded:
            solid.load()
        if solid.fit < 0:
            solid.refit()
        b = solid.box
        if x < b[0] - 1e-4 or x > b[3] + 1e-4 or z < b[2] - 1e-4 or z > b[5] + 1e-4 or b[4] <= bestY:
            continue
        bb, na, nb, nr, order, tri, p, cap, fn, sign = solid.bb, solid.na, solid.nb, solid.nr, solid.order, solid.tri, solid.p, solid.cap, solid.fn, solid.sign
        top = 0
        _stack[(top := top + 1) - 1] = 0
        while top > 0:
            node = _stack[(top := top - 1)]
            o = 6 * node
            if x < bb[o] - 1e-5 or x > bb[o + 3] + 1e-5 or z < bb[o + 2] - 1e-5 or z > bb[o + 5] + 1e-5 or bb[o
                    + 4] <= bestY:
                continue
            right = nr[node]
            if right >= 0:
                _stack[(top := top + 1) - 1] = right
                _stack[(top := top + 1) - 1] = node + 1
                continue
            i = na[node]
            end = nb[node]
            while i < end:
                t = order[i]
                if at(cap, t):
                    i += 1
                    continue
                ny = fn[3 * t + 1] * sign
                if ny < 0.15:
                    i += 1
                    continue
                ia = int(3 * tri[3 * t])
                ib = int(3 * tri[3 * t + 1])
                ic = int(3 * tri[3 * t + 2])
                ax = p[ia]
                ay = p[int(ia + 1)]
                az = p[int(ia + 2)]
                bx = p[ib]
                by = p[int(ib + 1)]
                bz = p[int(ib + 2)]
                cx = p[ic]
                cy = p[int(ic + 1)]
                cz = p[int(ic + 2)]
                d1 = (x - bx) * (az - bz) - (ax - bx) * (z - bz)
                d2 = (x - cx) * (bz - cz) - (bx - cx) * (z - cz)
                d3 = (x - ax) * (cz - az) - (cx - ax) * (z - az)
                if (d1 < -1e-6 or d2 < -1e-6 or d3 < -1e-6) and (d1 > 1e-6 or d2 > 1e-6 or d3 > 1e-6):
                    i += 1
                    continue
                den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
                if abs(den) < 1e-12:
                    i += 1
                    continue
                w0 = div((bz - cz) * (x - cx) + (cx - bx) * (z - cz), den)
                w1 = div((cz - az) * (x - cx) + (ax - cx) * (z - cz), den)
                y = w0 * ay + w1 * by + (1 - w0 - w1) * cy
                if y <= yTop and y > bestY:
                    bestY = y
                    bnx = fn[3 * t] * sign
                    bny = ny
                    bnz = fn[3 * t + 2] * sign
                i += 1
    if not is_finite(bestY):
        return False
    outHit.y = bestY
    outHit.nx = bnx
    outHit.ny = bny
    outHit.nz = bnz
    return True

# ── Outline creation & caching ───────────────────────────────────────────────
def clothSignature(figure):
    sig = f"{"c" if figure.garments else "p"}|{fixed(figure.build, 4)}|{fixed(figure.scale, 4)}"
    if get(figure.garments, "parts"):
        for m in figure.garments.parts:
            sig += f":{text(m.name)}:{1 if m.visible else 0}"
    elif truthy(figure.panels):
        for k in keys(figure.panels):
            if at(figure.panels, k):
                sig += f":{text(k)}:{1 if at(figure.panels, k).visible else 0}"
    return sig

def collectBodySolids(figure):
    clothParts = default(get(figure.garments, "parts"), [])
    hasCloth = len(clothParts) > 0
    prefix = default(figure.name, "")
    solids = []
    lapSolids = []
    taken = Set()

    # Split one-piece trouser tubes identically to `body_map.js` (80 mm clear of knee bend) so seated
    # knees match `createSolid()` to 0.000 mm.
    if hasCloth:
        trousers = [m for m in clothParts if Regex("\\.trouser$").test(m.name)]
        ti = 0
        for limb in figure.limbs:
            if limb.arm or limb.a.visible:
                continue
            m = at(trousers, (ti := ti + 1) - 1)
            if not m or not isShown(m):
                continue
            taken.add(m)
            uv = m.geometry.attributes.uv
            outer = outerWallIndex(m.geometry)
            upper = []
            bend = []
            lower = []
            for t in range(0, len(outer), 3):
                a = outer[t]
                b = at(outer, t + 1)
                c = at(outer, t + 2)
                y = max(uv.getY(a), uv.getY(b), uv.getY(c))
                if y > -limb.l1 + 0.080:
                    upper.extend([a, b, c])
                elif y <= -limb.l1 - 0.080:
                    lower.extend([a, b, c])
                else:
                    bend.extend([a, b, c])
            if len(upper):
                s = createSolid(m, Obj(index=upper, space=10, tag="thigh"))
                s._cloth = True
                solids.append(s)
                lapSolids.append(s)
            if len(bend):
                s = createSolid(m, Obj(index=bend, space=10, tag="bend"))
                s._cloth = True
                solids.append(s)
                lapSolids.append(s)
            if len(lower):
                s = createSolid(m, Obj(index=lower, space=10, tag="shin"))
                s._cloth = True
                solids.append(s)
                lapSolids.append(s)
    for limb in figure.limbs:
        if limb.arm:
            continue
        for m in [limb.a, limb.b, limb.shoulder, limb.joint]:
            taken.add(m)
            if isShown(m):
                s = createSolid(m, Obj(space=10, tag=m.name if truthy(m.name) else "leg"))
                solids.append(s)
                lapSolids.append(s)
    def fn(o, *_):
        if not get(o, "isMesh") or taken.has(o) or not isShown(o):
            return
        q = slice_of(o.name, length(prefix)) if prefix and o.name.startswith(prefix) else o.name
        if Regex("\\.garment$").test(q):
            s = createSolid(o, Obj(outerOnly=True, space=10, tag=q))
            s._cloth = True
            solids.append(s)
            lapSolids.append(s)
        elif Regex("\\.apron$").test(q):
            s = createSolid(o, Obj(space=10, tag=q))
            s._cloth = True
            solids.append(s)
            lapSolids.append(s)
        elif Regex("\\.(lapelCloth|apronTie|apronStrap)$").test(q):
            s = createSolid(o, Obj(open=True, space=10, tag=q))
            s._cloth = True
            solids.append(s)
        elif not hasCloth and Regex("\\.(torsoLower|torsoUpper|pelvis)$").test(q):
            solids.append(createSolid(o, Obj(space=10, tag=q)))
        elif not hasCloth and Regex("\\.(tail|coatFront|apron)\\w*Mesh$").test(q):
            s = createSolid(o, Obj(closeRims=False, open=True, space=10, tag=q))
            solids.append(s)
            lapSolids.append(s)
    figure.root.traverse(fn)
    return Obj(solids=solids, lapSolids=lapSolids)

def createBodyOutline_js(figure):
    """Measures `figure`'s drawn body, clothes, and legs into exact `solid_depth.js` BVH solids so
    `outline.depth(point, radius)` agrees with `createSolid()` across standing, bent, and seated
    postures with zero per-frame allocation.
    """
    if not get(figure, "root") or not isinstance(figure.arms, list):
        raise JsTypeError("createBodyOutline: expected a figure from createFigure()")
    sig = clothSignature(figure)
    figure.root.updateMatrixWorld(True)
    src = collectBodySolids(figure)
    solids, lapSolids = src.solids, src.lapSolids
    hasCloth = bool(not nil(got := get(figure.garments, "parts")) and length(got))

    upperArmR = [[tubeWidthAt(SLEEVE, 0.55), tubeWidthAt(SLEEVE, 0.80), tubeWidthAt(SLEEVE,
        1.0)] if hasCloth and not figure.arms[i].a.visible else [get(get(get(figure.arms[i].a.geometry, "boundingBox"),
        "max"), "x") or 0.052, (get(get(get(figure.arms[i].a.geometry, "boundingBox"), "max"), "x") or 0.052) * 0.96,
        0.048] for i in [0, 1]]
    forearmR = [[tubeWidthAt(SLEEVE, 1.25), tubeWidthAt(SLEEVE, 1.50), tubeWidthAt(SLEEVE, 1.75), tubeWidthAt(SLEEVE,
        2.0)] if hasCloth and not figure.arms[i].b.visible else [get(get(get(figure.arms[i].b.geometry, "boundingBox"),
        "max"), "x") or 0.044, (get(get(get(figure.arms[i].b.geometry, "boundingBox"), "max"), "x") or 0.044) * 0.93,
        (get(get(get(figure.arms[i].b.geometry, "boundingBox"), "max"), "x") or 0.044) * 0.86, 0.036] for i in [0, 1]]

    def loadAndRefit(clothDirty=False):
        figure.root.updateMatrixWorld(True)
        for i in range(len(solids)):
            if clothDirty and solids[i]._cloth:
                solids[i].version = -1
            solids[i].load()
            solids[i].refit()

    loadAndRefit(True)

    pendingUnpressed = False
    bodyCacheCtx = None

    def computeUnpressedBodyCtx():
        figure.root.updateMatrixWorld(True)
        h = createHasher()
        h.mixArray(figure.body.matrixWorld.elements)
        h.mixArray(figure.hips.matrixWorld.elements)
        h.mixArray(figure.lumbar.matrixWorld.elements)
        h.mixArray(figure.thoracic.matrixWorld.elements)
        for i in range(2):
            leg = figure.legs[i]
            _v0.setFromMatrixPosition(leg.start.matrixWorld)
            h.mixNum(_v0.x)
            h.mixNum(_v0.y)
            h.mixNum(_v0.z)
            _v0.setFromMatrixPosition(leg.joint.matrixWorld)
            h.mixNum(_v0.x)
            h.mixNum(_v0.y)
            h.mixNum(_v0.z)
            _v0.setFromMatrixPosition(leg.end.matrixWorld)
            h.mixNum(_v0.x)
            h.mixNum(_v0.y)
            h.mixNum(_v0.z)
        lag = get(figure.pose, "garmentLag")
        h.mixNum(get(lag, "trailPitch") or 0)
        h.mixNum(get(lag, "lateralWhip") or 0)
        _v0.setFromMatrixPosition(figure.hips.matrixWorld)
        mixActiveSeats(h, figure, [_v0.x, _v0.y, _v0.z])
        return Obj(figureSig=computeFigureSignature(figure), garmentSig=computeGarmentSignature(figure),
            bodyHash=h.hex())

    def flushUnpressed(*_):
        nonlocal pendingUnpressed
        if not pendingUnpressed:
            return
        pendingUnpressed = False
        dirty = bool(get(figure.garments, "drapeBody"))
        if dirty:
            figure.garments.drapeBody()
        loadAndRefit(dirty)

    def update(pose=undefined, opts=undefined, *_):
        nonlocal pendingUnpressed, bodyCacheCtx
        if pose is undefined:
            pose = None
        unpressed, cacheArm = fields(opts, unpressed=False, cacheArm=True)
        if not pose:
            if unpressed and get(figure.garments, "resting") is True and getGlobalSolveCache().isEnabled():
                # Hand-inclusive probes use every finger sphere and never read the arm-only cache.
                if not cacheArm:
                    figure.root.updateMatrixWorld(True)
                bodyCacheCtx = computeUnpressedBodyCtx() if cacheArm else None
                pendingUnpressed = True
                return outline
            pendingUnpressed = False
            bodyCacheCtx = None
            dirty = bool(unpressed and get(figure.garments, "drapeBody"))
            if dirty:
                figure.garments.drapeBody()
            loadAndRefit(dirty)
            return outline
        pendingUnpressed = False
        bodyCacheCtx = None
        saved = figure.pose
        def fn(*_):
            applyRaw(figure, pose)
            dirty = bool(get(figure.garments, "drapeBody"))
            if dirty:
                figure.garments.drapeBody()
            loadAndRefit(dirty)
            if saved:
                applyRaw(figure, saved)
        restClothes(figure, fn)
        return outline

    def depthXYZ(x, y, z, radius=undefined, incumbent=undefined, *_):
        """Signed depth in metres of world `(x, y, z)` expanded by `radius` metres (>0 inside, <0 outside). Zero GC."""
        if radius is undefined:
            radius = 0
        if incumbent is undefined:
            incumbent = -math.inf
        if pendingUnpressed:
            flushUnpressed()
        maxIn = 0
        minD2 = math.inf
        for i in range(len(solids)):
            s = solids[i]
            if not s.open:
                d = depthAtXYZ(s, x, y, z)
                if d > maxIn:
                    maxIn = d
        if maxIn > 0:
            return maxIn + radius
        # Outside all solids, a sphere can beat the current maximum only if a
        # surface is closer than radius - incumbent. Interior tests above stay exact.
        if radius <= incumbent:
            return incumbent
        bound = (radius - incumbent + 1e-12) ** 2
        minD2 = bound
        for i in range(len(solids)):
            minD2 = nearestDistSqBVH(solids[i], x, y, z, minD2)
        if minD2 == bound and bound < math.inf:
            return incumbent
        return (-math.sqrt(minD2) if minD2 < math.inf else -1) + radius

    def depth(point, radius=undefined, *_):
        if radius is undefined:
            radius = 0
        return depthXYZ(point[0], point[1], point[2], radius) if isinstance(point, list) else depthXYZ(get(point, "x"),
            get(point, "y"), get(point, "z"), radius)

    def rayDownLap(x, yTop, z, hit, *_):
        if pendingUnpressed:
            flushUnpressed()
        return rayDownSolids(lapSolids, x, yTop, z, hit)
    def _bodyCacheCtx(*_):
        return bodyCacheCtx
    outline = with_getters(Obj(figure=figure, signature=sig, solids=solids, lapSolids=lapSolids, upperArmR=upperArmR,
        forearmR=forearmR, update=update, depth=depth, depthXYZ=depthXYZ, rayDownLap=rayDownLap,
        _flushUnpressed=flushUnpressed, _bodyCacheCtx=undefined), _bodyCacheCtx=_bodyCacheCtx)
    figure._bodyOutline = outline
    return outline

def bodyOutlineOf(figure):
    sig = clothSignature(figure)
    return figure._bodyOutline if figure._bodyOutline and figure._bodyOutline.signature == sig else createBodyOutline(figure)

# ── Arm depth & smooth arm clearance ─────────────────────────────────────────
MAX_SPOTS = 64
_spots = Float64Array(MAX_SPOTS * 4)

def sampleArmSpots(figure, outline, hand, includeHand, from06=False):
    s = figure.dims.scale
    arm = figure.arms[hand]
    arm.start.getWorldPosition(_armS)
    arm.joint.getWorldPosition(_armE)
    arm.end.getWorldPosition(_armW)
    n = 0
    def push(x=undefined, y=undefined, z=undefined, r=undefined, *_):
        nonlocal n
        o = ((n := n + 1) - 1) * 4
        _spots[o] = x
        _spots[o + 1] = y
        _spots[o + 2] = z
        _spots[o + 3] = r
    startT = 0.60 if from06 else max(0.45, div(0.145, arm.l1))
    upR = outline.upperArmR[hand]
    loR = outline.forearmR[hand]
    for i in range(4):
        t = lerp(startT, 1.0, div(i, 3))
        ri = upR[0] if i == 0 else lerp(upR[0], upR[1], 0.5) if i == 1 else upR[1] if i == 2 else upR[2]
        push(_armS.x + (_armE.x - _armS.x) * t, _armS.y + (_armE.y - _armS.y) * t, _armS.z + (_armE.z - _armS.z) * t,
            ri * s)
    for i in range(4):
        t = (i + 1) * 0.25
        push(_armE.x + (_armW.x - _armE.x) * t, _armE.y + (_armW.y - _armE.y) * t, _armE.z + (_armW.z - _armE.z) * t,
            loR[i] * s)
    return handSpheresOf(figure, hand, None, _spots, n, s, 0.004) if includeHand else n

def armDepth(figure, hand, opts=undefined, *_):
    outline, includeHand, signed, from06, skipUpdate = fields(opts, outline=None, includeHand=False, signed=False,
        from06=True, skipUpdate=False)
    if hand != 0 and hand != 1:
        raise RangeError(f"armDepth: hand must be 0 or 1 (got {text(hand)})")
    out = outline or bodyOutlineOf(figure)
    if not skipUpdate:
        out.update(None)
    ctx = out._bodyCacheCtx if skipUpdate and not includeHand else None
    cache = getGlobalSolveCache() if ctx else None
    cacheKeyParts = None
    if ctx and cache.isEnabled():
        arm = figure.arms[hand]
        arm.start.getWorldPosition(_armS)
        arm.joint.getWorldPosition(_armE)
        arm.end.getWorldPosition(_armW)
        h = createHasher()
        h.mixStr(ctx.bodyHash)
        h.mixNum(hand)
        h.mixBool(from06)
        h.mixBool(signed)
        h.mixNum(_armS.x)
        h.mixNum(_armS.y)
        h.mixNum(_armS.z)
        h.mixNum(_armE.x)
        h.mixNum(_armE.y)
        h.mixNum(_armE.z)
        h.mixNum(_armW.x)
        h.mixNum(_armW.y)
        h.mixNum(_armW.z)
        cacheKeyParts = Obj(solver="armDepth", figureSig=ctx.figureSig, garmentSig=ctx.garmentSig, inputHash=h.hex())
        hit = cache.get(cacheKeyParts, Obj(ephemeral=True))
        if hit is not undefined:
            return hit
    if out._flushUnpressed:
        out._flushUnpressed()
    n = sampleArmSpots(figure, out, hand, includeHand, from06)
    worst = -math.inf
    for i in irange(n):
        o = i * 4
        d = out.depthXYZ(_spots[o], _spots[o + 1], _spots[o + 2], _spots[o + 3], worst)
        if d > worst:
            worst = d
    result = worst if signed else max(0, worst)
    if cacheKeyParts:
        cache.set(cacheKeyParts, result, Obj(ephemeral=True))
    return result

def assertFinitePose(pose, caller):
    if not pose or not is_object(pose):
        raise JsTypeError(f"{text(caller)}: expected a pose object")
    def chk(v, label):
        if not nil(v) and (not is_number(v) or not is_finite(v)):
            raise RangeError(f"{text(caller)}: non-finite {text(label)} ({text(v)})")
    if truthy(pose.root):
        for k in ["x", "y", "z", "yaw"]:
            chk(pose.root[k], f"root.{text(k)}")
    if pose.hips:
        for k in ["dx", "dy", "dz", "pitch", "yaw", "roll"]:
            chk(pose.hips[k], f"hips.{text(k)}")
    if pose.spine:
        for k in ["pitch", "yaw", "roll"]:
            chk(pose.spine[k], f"spine.{text(k)}")
    if pose.head:
        for k in ["pitch", "yaw", "roll"]:
            chk(pose.head[k], f"head.{text(k)}")
    if isinstance(pose.hands, list):
        for i in range(length(pose.hands)):
            h = at(pose.hands, i)
            if not h:
                continue
            if truthy(h.pos):
                for c in range(3):
                    chk(h.pos[c], f"hands[{i}].pos[{c}]")
            if truthy(h.quat):
                for c in range(4):
                    chk(h.quat[c], f"hands[{i}].quat[{c}]")
            chk(h.swivel, f"hands[{i}].swivel")
            chk(h.roll, f"hands[{i}].roll")

_res = Float64Array(MAX_SPOTS + 4)
_r0 = Float64Array(MAX_SPOTS + 4)
_jac = Float64Array((MAX_SPOTS + 4) * 4)
_matA = [Float64Array(5) for _ in range(4)]
_dx = Float64Array(4)
_posture = Obj()

def softplus(x, k):
    return 0 if x <= -k else x if x >= k else div((x + k) * (x + k), 4 * k)

def clearArms_js(figure, pose, opts=undefined):
    """Smoothly moves hand and elbow of `pose` until each listed arm clears `figure`'s dressed body
    outline by `gap` metres (default `4 mm`). Arms >= 2 cm clear stay bit-identical. Refuses `NaN`.
    """
    hands, hold, gap, outline, rounds, swivelWeight, posWeights, maxAbduction, includeHand = fields(opts, hands=[0, 1],
        hold=[False, False], gap=0.004, outline=None, rounds=8, swivelWeight=0.02, posWeights=None, maxAbduction=42,
        includeHand=True)
    assertFinitePose(pose, "clearArms")
    for hi in hands:
        if hi != 0 and hi != 1:
            raise RangeError(f"clearArms: hand must be 0 or 1 (got {text(hi)})")
    out = outline or bodyOutlineOf(figure)
    savedPose = figure.pose
    s = figure.dims.scale
    yaw = get(pose.root, "yaw") or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    STEP = [0.02, 0.002 * s, 0.002 * s, 0.002 * s]
    WEIGHT = [swivelWeight, default(get(posWeights, 0), 0.05), default(get(posWeights, 1), 0.08),
        default(get(posWeights, 2), 0.05)]

    def evalArm(i):
        applyRaw(figure, pose)
        figure.root.updateMatrixWorld(True)
        n = sampleArmSpots(figure, out, i, includeHand, False)
        maxSigned = -math.inf
        for k in irange(n):
            o = k * 4
            d = out.depthXYZ(_spots[o], _spots[o + 1], _spots[o + 2], _spots[o + 3])
            if d > maxSigned:
                maxSigned = d
            _res[k] = softplus(d + gap, 0.004)
        readArmPosture(figure, i, _posture)
        _res[n] = softplus((_posture.abduction - maxAbduction) * 0.006, 0.004)
        _res[n + 1] = softplus((_posture.behind - ARM_POSTURE_LIMITS.behind) * 0.5, 0.005)
        _res[n + 2] = softplus((_posture.level - ARM_POSTURE_LIMITS.level) * 0.5,
            0.005) if _posture.raised < ARM_POSTURE_LIMITS.raised else 0
        _res[n + 3] = softplus(figure.state.hands[i].residual - 0.001, 0.002) * 2
        return Obj(n=n + 4, maxSigned=maxSigned)

    def fn(*_):
        applyRaw(figure, pose)
        out.update(None, Obj(unpressed=True))
        for hi in range(len(hands)):
            i = at(hands, hi)
            h = at(pose.hands, i)
            if not h:
                continue
            side = 1 if i else -1
            p0x = h.pos[0]
            p0y = h.pos[1]
            p0z = h.pos[2]
            w0 = h.swivel or 0
            if evalArm(i).maxSigned <= -0.02:
                continue
            nx = 1 if at(hold, i) else 4
            x = [0, 0, 0, 0]
            def put(*_):
                h.swivel = w0 + x[0]
                if nx > 1:
                    lx = side * x[1]
                    js_put(h.pos, 0, p0x + lx * cs + x[3] * sn)
                    js_put(h.pos, 1, p0y + x[2])
                    js_put(h.pos, 2, p0z - lx * sn + x[3] * cs)
                return evalArm(i).n
            for it in irange(rounds):
                n = put()
                for j in irange(n):
                    _r0[j] = _res[j]
                for k in range(nx):
                    x[k] += STEP[k]
                    put()
                    inv = div(1, STEP[k])
                    for j in irange(n):
                        _jac[4 * j + k] = (_res[j] - _r0[j]) * inv
                    x[k] -= STEP[k]
                for a in range(nx):
                    for b in range(nx):
                        sum = 0
                        for j in irange(n):
                            sum += _jac[4 * j + a] * _jac[4 * j + b]
                        _matA[a][b] = sum
                    w2 = WEIGHT[a] * WEIGHT[a]
                    _matA[a][a] += w2 + (1e-3 if a else 1e-5)
                    rhs = -w2 * x[a]
                    for j in irange(n):
                        rhs -= _jac[4 * j + a] * _r0[j]
                    _matA[a][nx] = rhs
                for a in range(nx):
                    piv = a
                    for b in range(a + 1, nx):
                        if abs(_matA[b][a]) > abs(_matA[piv][a]):
                            piv = b
                    if piv != a:
                        tmp = _matA[a]
                        _matA[a] = _matA[piv]
                        _matA[piv] = tmp
                    if abs(_matA[a][a]) < 1e-12:
                        continue
                    for b in range(a + 1, nx):
                        f = div(_matA[b][a], _matA[a][a])
                        for c in range(a, nx + 1):
                            _matA[b][c] -= f * _matA[a][c]
                for a in range(nx - 1, -1, -1):
                    q = _matA[a][nx]
                    for c in range(a + 1, nx):
                        q -= _matA[a][c] * _dx[c]
                    _dx[a] = div(q, _matA[a][a]) if abs(_matA[a][a]) > 1e-12 else 0
                for k in range(nx):
                    x[k] += clamp(_dx[k], -(0.03 * s if k else 0.35), 0.03 * s if k else 0.35)
            put()
        if savedPose:
            applyRaw(figure, savedPose)
            figure.root.updateMatrixWorld(True)
    restClothes(figure, fn)
    return pose

# ── Relaxed hanging & seated lap hand shapes ─────────────────────────────────
_hangArticShape = None

def hangingHandShape(figure):
    global _hangArticShape
    if not get(get(figure.hands, 0), "articulated"):
        return _figures.HAND_PRESETS.relaxed
    return _hangArticShape or (_hangArticShape := createHandPose(Obj(thumb=[10, 12, 14, 18], index=[14, 25, 8, 0],
        middle=[17, 26, 10, 0], ring=[20, 26, 12, 0], little=[24, 26, 12, 0], arch=6, contact=[0, -0.02, 0.062])))

def lapHandShape(*_):
    return _figures.HAND_PRESETS.rest_flat

# ── Exact seated lap placement (0–6 mm palm AND fingers on every one-piece figure) ──
_lapHit = Obj(y=0, nx=0, ny=1, nz=0)

def thighFrame(figure, pose, hand, orig, dir, lat, norm):
    lj = _figures.legJoints(figure, pose, hand, _legBuf)
    side = 1 if hand else -1
    orig.set(lj.hip[0], lj.hip[1], lj.hip[2])
    dir.set(lj.knee[0] - lj.hip[0], lj.knee[1] - lj.hip[1], lj.knee[2] - lj.hip[2])
    len_ = dir.length()
    if len_ > 1e-5:
        dir.divideScalar(len_)
    else:
        dir.set(0, 0, 1)
    lat.set(side * dir.z, 0, -side * dir.x)
    if lat.lengthSq() > 1e-6:
        lat.normalize()
    else:
        lat.set(side, 0, 0)
    norm.crossVectors(dir if side > 0 else lat, lat if side > 0 else dir).normalize()
    return len_

def solveOneLapHand(figure, out, pose, hand, along, latExtra=0):
    s = figure.dims.scale
    side = 1 if hand else -1
    h = pose.hands[hand]
    hip = _v1
    dir = _v3
    outDir = _v4
    thighLen = thighFrame(figure, pose, hand, hip, dir, outDir, _v2)
    # On steep high seats (e.g. bar stools where thighs slope steeply down), stay on the upper lap above the seat rim.
    seatY = pose.hips.dy - figure.dims.seatDrop
    if dir.y < -0.35 and thighLen > 1e-5:
        maxAlong = div(seatY + 0.055 * s - (hip.y + 0.075 * s), dir.y * thighLen)
        if maxAlong < along:
            along = clamp(maxAlong, 0.28, along)
    px = hip.x + dir.x * (along * thighLen) + outDir.x * ((0.012 + latExtra) * s)
    py = hip.y + dir.y * (along * thighLen)
    pz = hip.z + dir.z * (along * thighLen) + outDir.z * ((0.012 + latExtra) * s)
    yTop = py + 0.35 * s
    parentMat = figure.root.parent.matrixWorld if figure.root.parent else None
    if parentMat:
        _invParent.copy(parentMat).invert()
    def rayStageY(sx, sy, sz, fallback):
        wx = sx
        wy = sy
        wz = sz
        if parentMat:
            _v0.set(sx, sy, sz).applyMatrix4(parentMat)
            wx = _v0.x
            wy = _v0.y
            wz = _v0.z
        if not out.rayDownLap(wx, wy, wz, _lapHit):
            return fallback
        if not parentMat:
            return _lapHit.y
        return _v0.set(wx, _lapHit.y, wz).applyMatrix4(_invParent).y

    hitC = rayStageY(px, yTop, pz, py + 0.095 * s)
    dF = 0.055 * s
    dO = 0.028 * s
    hitFwd = rayStageY(px + dir.x * dF, yTop, pz + dir.z * dF, hitC)
    hitBck = rayStageY(px - dir.x * (0.025 * s), yTop, pz - dir.z * (0.025 * s), hitC)
    hitOut = rayStageY(px + outDir.x * dO, yTop, pz + outDir.z * dO, hitC)
    hitIn = rayStageY(px - outDir.x * dO, yTop, pz - outDir.z * dO, hitC)

    tFwd = _v5.set(dir.x * (dF + 0.025 * s), hitFwd - hitBck, dir.z * (dF + 0.025 * s)).normalize()
    tOut = T.Vector3(outDir.x * (2 * dO), hitOut - hitIn, outDir.z * (2 * dO)).normalize()
    lapN = T.Vector3().crossVectors(tFwd if side > 0 else tOut, tOut if side > 0 else tFwd).normalize()
    if lapN.y < 0:
        lapN.negate()
    if lapN.y < 0.85:
        lapN.y = 0.85
        lapN.normalize()

    fBase = tFwd.clone().addScaledVector(tOut, -0.26)
    fBase.addScaledVector(lapN, -fBase.dot(lapN)).normalize()

    baseShape = lapHandShape(figure)
    h.quat = None
    h.hold = 0
    h.shape = baseShape
    h.roll = 0
    h.pos = [px + lapN.x * (0.015 * s), hitC + lapN.y * (0.015 * s), pz + lapN.z * (0.015 * s)]
    applyRaw(figure, pose)
    figure.root.updateMatrixWorld(True)
    fFore = _armW.subVectors(figure.arms[hand].end.position, figure.arms[hand].joint.position)
    fFore.addScaledVector(lapN, -fFore.dot(lapN))
    if fFore.lengthSq() > 1e-6:
        fFore.normalize()
        if fFore.dot(tFwd) > 0.35:
            fBase.copy(fFore).lerp(tFwd, 0.15).normalize()
        fBase.addScaledVector(lapN, -fBase.dot(lapN)).normalize()
    metrics = Obj(all=0, palm=0, idx=0, mid=0, outD=0, thm=0)
    def setFrame(pitchAdd, rollAdd, lift):
        nCur = lapN.clone()
        fCur = fBase.clone()
        x0 = T.Vector3().crossVectors(nCur, fCur).normalize()
        if pitchAdd:
            _q0.setFromAxisAngle(x0, pitchAdd)
            nCur.applyQuaternion(_q0)
            fCur.applyQuaternion(_q0)
        if rollAdd:
            _q0.setFromAxisAngle(fCur, -side * rollAdd)
            nCur.applyQuaternion(_q0)
        _q1.setFromRotationMatrix(_m0.makeBasis(T.Vector3().crossVectors(nCur, fCur).normalize(), nCur, fCur))
        h.quat = None
        h.hold = 0
        h._lapQ = _q1.toArray()
        h.pos = [px + lapN.x * lift, hitC + lapN.y * lift, pz + lapN.z * lift]
        for p in range(2):
            applyRaw(figure, pose)
            _armS.subVectors(figure.arms[hand].end.position, figure.arms[hand].joint.position)
            if _armS.lengthSq() > 1e-8:
                _armS.normalize()
            else:
                _armS.set(0, 0, 1)
            _q0.setFromUnitVectors(_fwdZ, _armS).invert().multiply(_q1)
            _eZXY.setFromQuaternion(_q0, "ZXY")
            h.roll = clamp(side * _eZXY.z, -1.65, 1.65)
            h.shape = merge(baseShape, wristPitch=clamp(_eZXY.x, -1.05, 1.15), wristYaw=clamp(-side * _eZXY.y, -0.42,
                0.42))

    isMitt = not get(at(figure.hands, hand), "articulated")
    targetGap = (0.0007 if isMitt else 0.0004) * min(1.1, s)
    def settle(pitchAdd=undefined, rollAdd=undefined, *_):
        lo = -0.015 * s
        hi = 0.045 * s
        for it in range(10):
            mid = 0.5 * (lo + hi)
            setFrame(pitchAdd, rollAdd, mid)
            applyRaw(figure, pose)
            figure.root.updateMatrixWorld(True)
            measureHandLapMetrics(figure, out, hand, metrics)
            if metrics.all < targetGap:
                lo = mid
            else:
                hi = mid
        setFrame(pitchAdd, rollAdd, hi)
        applyRaw(figure, pose)
        figure.root.updateMatrixWorld(True)
        measureHandLapMetrics(figure, out, hand, metrics)

    # Mitt wrist cuff sits below the palm heel; pitch gently downward so the wrist clears the lap while palm and thumb touch.
    pitchAdd = 0.24 if isMitt else 0
    rollAdd = 0
    settle(pitchAdd, rollAdd)
    for pass_ in range(4):
        changed = False
        if isMitt:
            if is_finite(metrics.palm) and metrics.palm > 0.0028:
                pitchAdd = clamp(pitchAdd + 0.07, 0.16, 0.42)
                changed = True
            if is_finite(metrics.thm) and is_finite(metrics.palm) and abs(metrics.thm - metrics.palm) > 0.0012:
                rollAdd = clamp(rollAdd - math.atan2(metrics.thm - metrics.palm, 0.042 * s) * 0.85, -0.40, 0.26)
                changed = True
        else:
            fingFront = 0.5 * (metrics.idx + metrics.mid)
            if is_finite(fingFront) and is_finite(metrics.palm) and abs(fingFront - metrics.palm) > 0.0012:
                pitchAdd = clamp(pitchAdd + math.atan2(fingFront - metrics.palm, 0.068 * s) * 0.80, -0.36, 0.34)
                changed = True
            if is_finite(metrics.outD) and is_finite(metrics.idx) and abs(metrics.outD - metrics.idx) > 0.0012:
                rollAdd = clamp(rollAdd + math.atan2(metrics.outD - metrics.idx, 0.055 * s) * 0.75, -0.36, 0.36)
                changed = True
        if not changed:
            break
        settle(pitchAdd, rollAdd)

def solveCanonicalSeatedLap(figure, canonPose, along=0.625):
    baseShape = lapHandShape(figure)
    cache = getGlobalSolveCache()
    cacheKeyParts = None
    if cache.isEnabled():
        parentMat = figure.root.parent.matrixWorld if figure.root.parent else None
        _v0.set(canonPose.hips.dx or 0, canonPose.hips.dy, canonPose.hips.dz or 0)
        if parentMat:
            _v0.applyMatrix4(parentMat)
        figureSig = computeFigureSignature(figure, Obj(seatRefHip=[_v0.x, _v0.y, _v0.z]))
        garmentSig = computeGarmentSignature(figure)
        inputHash = hashSolveInput(Obj(along=along, hips=canonPose.hips, spine=canonPose.spine, head=canonPose.head,
            chestLift=canonPose.chestLift or 0, shoulderBreath=canonPose.shoulderBreath or 0,
            spineDistribution=canonPose.spineDistribution or None, garmentLag=canonPose.garmentLag or None,
            feet=canonPose.feet, hands=[Obj(swivel=default(h.swivel, 0), roll=default(h.roll, 0), floor=default(h.floor,
            None), softZone=default(h.softZone, None), elbowCarry=default(h.elbowCarry, 0),
            elbowSpread=default(h.elbowSpread, 0)) for h in canonPose.hands]))
        cacheKeyParts = Obj(solver="seatedLap", figureSig=figureSig, garmentSig=garmentSig, inputHash=inputHash)
        hit = cache.get(cacheKeyParts)
        if truthy(hit):
            return [Obj(pos=slice_of(e.pos), uAlong=e.uAlong, latOff=e.latOff, normOff=e.normOff, qRel=slice_of(e.qRel),
                swivel=e.swivel, roll=e.roll, wp=e.wp, wy=e.wy, baseShape=baseShape) for e in hit]
    out = bodyOutlineOf(figure)
    saved = figure.pose
    work = _figures.clonePose(canonPose)
    def fn(*_):
        applyRaw(figure, work)
        out.update(None, Obj(unpressed=True))
        for i in range(2):
            solveOneLapHand(figure, out, work, i, along)
        sw0 = [work.hands[0].swivel, work.hands[1].swivel]
        clearArms(figure, work, Obj(hold=[True, True], outline=out, includeHand=False, gap=-0.015, rounds=10,
            swivelWeight=0.008, maxAbduction=38))
        # Re-settle hand wrist angles whenever elbow swivel shifted (or nudge slightly outward on wide overcoats).
        for i in range(2):
            applyRaw(figure, work)
            if armDepth(figure, i, Obj(outline=out, includeHand=False, from06=False,
                    skipUpdate=True)) > 0.018 * figure.dims.scale:
                solveOneLapHand(figure, out, work, i, along + 0.04, 0.016)
                clearArms(figure, work, Obj(hands=[i], hold=[True, True], outline=out, includeHand=False, gap=-0.010,
                    rounds=10, swivelWeight=0.008, maxAbduction=40))
                solveOneLapHand(figure, out, work, i, along + 0.04, 0.016)
            elif abs(work.hands[i].swivel - sw0[i]) > 0.015:
                solveOneLapHand(figure, out, work, i, along)
        if saved:
            applyRaw(figure, saved)
            figure.root.updateMatrixWorld(True)
    restClothes(figure, fn)
    def fn_2(h, i):
        len_ = thighFrame(figure, work, i, _v1, _v2, _v3, _v4)
        dx = h.pos[0] - _v1.x
        dy = h.pos[1] - _v1.y
        dz = h.pos[2] - _v1.z
        uAlong = (dx * _v2.x + dy * _v2.y + dz * _v2.z) / len_ if len_ > 1e-5 else along
        _q0.setFromRotationMatrix(_m0.makeBasis(_v5.crossVectors(_v4, _v2).normalize(), _v4, _v2)).invert()
        if h._lapQ:
            _q0.multiply(_q1.fromArray(h._lapQ))
        return Obj(pos=slice_of(h.pos), uAlong=uAlong, latOff=dx * _v3.x + dy * _v3.y + dz * _v3.z,
            normOff=dx * _v4.x + dy * _v4.y + dz * _v4.z, qRel=_q0.toArray(), swivel=h.swivel, roll=h.roll,
            wp=h.shape.wristPitch or 0, wy=h.shape.wristYaw or 0, baseShape=baseShape)
    result = map_with(work.hands, fn_2)
    if cacheKeyParts:
        def fn_3(opts):
            _b = opts.baseShape
            rest = omit(opts, "baseShape")
            return merge(rest, pos=slice_of(rest.pos), qRel=slice_of(rest.qRel))
        cache.set(cacheKeyParts, [fn_3(v) for v in result])
    return result

def writeRootLocalHand(dst, src, root):
    yaw = root.yaw or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    js_put(dst.pos, 0, root.x + src.pos[0] * cs + src.pos[2] * sn)
    js_put(dst.pos, 1, (root.y if truthy(root.y) else 0) + src.pos[1])
    js_put(dst.pos, 2, root.z - src.pos[0] * sn + src.pos[2] * cs)
    dst.quat = None
    dst.hold = 0
    dst.swivel = src.swivel
    dst.roll = src.roll
    dst.shape = merge(src.baseShape, wristPitch=src.wp, wristYaw=src.wy)

def adjustRestHands(figure, pose, opts=undefined):
    """Adjusts `figure.restPose()` hands for one-piece continuous figures (standing natural hang,
    seated flush 0–6 mm on the clothed lap). Figures with `garments: 'panels'` stay untouched.
    """
    posture, seatHeight, footForward = fields(opts, posture="standing", seatHeight=0.45, footForward=None)
    if not figure.garments:
        return pose
    out = bodyOutlineOf(figure)
    s = figure.dims.scale
    r = pose.root
    sn = math.sin(r.yaw or 0)
    cs = math.cos(r.yaw or 0)

    if posture != "seated":
        cached_2 = out._standRest
        if not truthy(cached_2):
            hipY = figure.dims.hipRest
            hangShape = hangingHandShape(figure)
            baseSwivel = default(figure.standingSwivel, -0.72)
            cache = getGlobalSolveCache()
            standKeyParts = None
            if cache.isEnabled():
                figureSig = computeFigureSignature(figure)
                garmentSig = computeGarmentSignature(figure)
                inputHash = hashSolveInput(Obj(hipY=hipY, baseSwivel=baseSwivel, articulated=bool(get(get(figure.hands,
                    0), "articulated"))))
                standKeyParts = Obj(solver="standingRest", figureSig=figureSig, garmentSig=garmentSig,
                    inputHash=inputHash)
                hit = cache.get(standKeyParts)
                if truthy(hit):
                    cached_2 = [merge(e, shape=hangShape) for e in hit]
            if not truthy(cached_2):
                local = _figures.clonePose(pose)
                local.root = Obj(x=0, y=0, z=0, yaw=0)
                local.hips = Obj(dx=0, dy=hipY, dz=0, pitch=0, yaw=0, roll=0)
                for i in range(2):
                    side = 1 if i else -1
                    local.feet[i].pos = [side * _figures.RIG.stance * s, 0, 0]
                    local.feet[i].yaw = side * 0.09
                yHand = hipY - 0.252 * s
                zHand = 0.064 * s
                savedPose = figure.pose
                parentMat = figure.root.parent.matrixWorld if figure.root.parent else None

                def fn(*_):
                    nonlocal cached_2
                    applyRaw(figure, local)
                    out.update(None, Obj(unpressed=True))
                    # Scan outward-to-inward so thin 5 mm open/shell garments (aprons, skirts) are never skipped.
                    edgeX = 0.10 * s
                    x = 0.34 * s
                    while x >= 0.10 * s:
                        wx = -x
                        wy = yHand
                        wz = zHand
                        if parentMat:
                            _v0.set(wx, wy, wz).applyMatrix4(parentMat)
                            wx = _v0.x
                            wy = _v0.y
                            wz = _v0.z
                        if out.depthXYZ(wx, wy, wz, 0.004 * s) > 0:
                            edgeX = max(0.10 * s, x - 0.004 * s)
                            break
                        x -= 0.003 * s
                    hasApron = bool(not nil(got := get(figure.garments, "parts"))
                        and any(Regex("\\.apron$").test(m.name) for m in got))
                    maxDeg = 11.5 if figure.build > 1.04 or not hasApron and edgeX > 0.195 * s else 8.0
                    rawStart = max(edgeX + 0.024 * s, 0.192 * figure.build * s)
                    # An apron hangs free at its sides, 10 mm further out than the trunk under it.
                    xStart = min(rawStart, 0.217 * s) if hasApron else rawStart
                    depthBudget = min(0.0272 * s, 0.0272)
                    hangRoll = -1.46 if hasApron else -1.32
                    bestX = xStart
                    bestSw = baseSwivel
                    bestCost = math.inf
                    keptBase = False
                    def evalCand(xCand, swCand, step):
                        nonlocal bestCost, bestX, bestSw
                        local.hands[0].pos = [-xCand, yHand, zHand]
                        local.hands[0].roll = hangRoll
                        local.hands[0].swivel = swCand
                        local.hands[0].shape = hangShape
                        applyRaw(figure, local)
                        figure.root.updateMatrixWorld(True)
                        readArmPosture(figure, 0, _posture)
                        dPen = armDepth(figure, 0, Obj(outline=out, includeHand=True, from06=False, skipUpdate=True))
                        shX = -figure.arms[0].start.position.x * s
                        elX = -figure.arms[0].joint.position.x * s
                        wrX = -figure.arms[0].end.position.x * s
                        idealElX = shX + 0.55 * (wrX - shX)
                        overDeg = max(0, _posture.abduction - maxDeg)
                        overDepth = max(0, dPen - depthBudget)
                        overBeh = max(0, _posture.behind - (ARM_POSTURE_LIMITS.behind - 0.03))
                        elbowBad = max(0, elX - wrX - 0.015 * s) + max(0, shX - elX - 0.015 * s)
                        cost = overDepth * 900 + overDeg * 14 + overBeh * 60 + step * 0.40 + abs(elX
                            - idealElX) * 4 + elbowBad * 85 + abs(swCand - baseSwivel) * 18
                        if cost < bestCost:
                            bestCost = cost
                            bestX = xCand
                            bestSw = swCand
                        return overDepth <= 1e-5 and overDeg <= 1e-5 and overBeh <= 1e-5 and elbowBad <= 1e-5

                    # Keep the figure's natural standingSwivel whenever a small outward step hangs cleanly without elbow protrusion.
                    for step in range(14 + 1):
                        if evalCand(xStart + step * 0.002 * s, baseSwivel, step):
                            keptBase = True
                            break
                    if not keptBase:
                        for step in range(14 + 1):
                            cleanHere = False
                            for k in range(-10, 6 + 1):
                                if k != 0 and evalCand(xStart + step * 0.002 * s, baseSwivel + k * 0.05, step):
                                    cleanHere = True
                            if cleanHere and step >= 1:
                                break
                    cached_2 = [Obj(lx=side * bestX, ly=yHand, lz=zHand, swivel=bestSw, roll=hangRoll,
                        shape=hangShape) for side in [-1, 1]]
                    if savedPose:
                        applyRaw(figure, savedPose)
                        figure.root.updateMatrixWorld(True)
                restClothes(figure, fn)
                if standKeyParts:
                    def fn_2(opts):
                        _s = opts.shape
                        rest = omit(opts, "shape")
                        return rest
                    cache.set(standKeyParts, [fn_2(v) for v in cached_2])
            out._standRest = cached_2
        for i in range(2):
            c = cached_2[i]
            h = pose.hands[i]
            js_put(h.pos, 0, r.x + c.lx * cs + c.lz * sn)
            js_put(h.pos, 1, (r.y if truthy(r.y) else 0) + c.ly)
            js_put(h.pos, 2, r.z - c.lx * sn + c.lz * cs)
            h.swivel = c.swivel
            h.roll = c.roll
            h.shape = c.shape
        return pose

    key = f"{fixed(seatHeight, 4)}|{"d" if nil(footForward) else fixed(footForward, 4)}"
    if not out._seatRest:
        out._seatRest = Map()
    cached = out._seatRest.get(key)
    if not truthy(cached):
        local_2 = _figures.clonePose(pose)
        hipY = seatHeight + figure.dims.seatDrop
        ff = default(footForward, 0.36 * s)
        local_2.root = Obj(x=0, y=0, z=0, yaw=0)
        local_2.hips = Obj(dx=0, dy=hipY, dz=0, pitch=0, yaw=0, roll=0)
        for i in range(2):
            side = 1 if i else -1
            local_2.feet[i].pos = [side * 0.112 * s, 0, ff]
            local_2.feet[i].yaw = side * 0.06
        cached = solveCanonicalSeatedLap(figure, local_2, 0.625)
        if out._seatRest.size > 16:
            out._seatRest.clear()
        out._seatRest.set(key, cached)
    for i in range(2):
        writeRootLocalHand(pose.hands[i], cached[i], r)
    return pose

def applySeatedLapHands(figure, base, pose, free, shift, personaSide, *_):
    if not figure.garments or not at(free, 0) and not at(free, 1):
        return False
    out = bodyOutlineOf(figure)
    r = base.root
    yaw = r.yaw or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    def toLocal(p, *_):
        dx = p[0] - r.x
        dz = p[2] - r.z
        return [dx * cs - dz * sn, p[1] - (r.y if truthy(r.y) else 0), dx * sn + dz * cs]
    key = join([fixed(base.hips.dy, 4), fixed(base.hips.dx or 0, 4), fixed(base.hips.dz or 0, 4), ",".join([fixed(v,
        4) for v in toLocal(base.feet[0].pos)]), ",".join([fixed(v, 4) for v in toLocal(base.feet[1].pos)])], "|")
    if not out._seatIdle:
        out._seatIdle = Map()
    cached = out._seatIdle.get(key)
    if not truthy(cached):
        canon = _figures.clonePose(base)
        canon.root = Obj(x=0, y=0, z=0, yaw=0)
        for i in range(2):
            canon.feet[i].pos = toLocal(base.feet[i].pos)
            canon.feet[i].yaw = (base.feet[i].yaw or 0) - yaw
            if truthy(base.feet[i].anklePos):
                canon.feet[i].anklePos = toLocal(base.feet[i].anklePos)
            canon.hands[i].pos = toLocal(base.hands[i].pos)
            canon.hands[i].quat = None
            canon.hands[i].grip = None
            canon.hands[i].hold = 0
        cached = solveCanonicalSeatedLap(figure, canon, 0.625)
        if out._seatIdle.size > 16:
            out._seatIdle.clear()
        out._seatIdle.set(key, cached)
    s = figure.dims.scale
    for i in range(2):
        if not at(free, i):
            continue
        m = cached[i]
        len_ = thighFrame(figure, pose, i, _v1, _v2, _v3, _v4)
        du = 0.016 * shift + 0.014 * (1 if i else -1) * personaSide
        u = m.uAlong + du
        nOff = m.normOff - 0.024 * du * s
        h = pose.hands[i]
        js_put(h.pos, 0, _v1.x + _v2.x * (u * len_) + _v3.x * m.latOff + _v4.x * nOff)
        js_put(h.pos, 1, _v1.y + _v2.y * (u * len_) + _v3.y * m.latOff + _v4.y * nOff)
        js_put(h.pos, 2, _v1.z + _v2.z * (u * len_) + _v3.z * m.latOff + _v4.z * nOff)
        _q0.setFromRotationMatrix(_m0.makeBasis(_v5.crossVectors(_v4, _v2).normalize(), _v4,
            _v2)).multiply(_q1.fromArray(m.qRel))
        h.quat = _q0.toArray()
        h.hold = 1
        h.swivel = m.swivel
        h.roll = 0
        h.shape = m.baseShape
    return True

# ── Smooth coat-skimming walk & turn-walk-turn hand clearance (one-piece only) ──
def c2Ramp(x, e):
    return 0 if x <= 0 else x - 0.5 * e if x >= e else e * div(x, e) ** 3 * (1 - 0.5 * div(x, e))
ENVELOPE_W = [0.60, 0.82, 0.95, 1.0, 0.95, 0.82, 0.60]

def measureWalkPushAtCurrentOutline(figure, out, pose, outPush, opts=undefined):
    gap, ramp = fields(opts, gap=-0.016, ramp=0.010)
    s = figure.dims.scale
    yaw = get(pose.root, "yaw") or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    hasApron = bool(not nil(got := get(figure.garments, "parts")) and any(Regex("\\.apron$").test(m.name) for m in got))
    useGap = (0.024 if gap > -0.010 else -0.008) if hasApron else gap
    effGap = -min(-useGap * s, -useGap) if useGap < 0 else useGap * s
    for i in range(2):
        h = at(pose.hands, i)
        if not h or h.hold or h.grip or truthy(h.quat):
            outPush[i] = 0
            continue
        side = 1 if i else -1
        ox = side * cs
        oz = -side * sn
        x0 = h.pos[0]
        z0 = h.pos[2]
        sw0 = h.swivel or 0
        totalPush = 0
        for pass_ in range(3):
            if pass_ > 0:
                js_put(h.pos, 0, x0 + ox * totalPush)
                js_put(h.pos, 2, z0 + oz * totalPush)
                h.swivel = sw0 + div(0.22 * totalPush, s)
                applyRaw(figure, pose)
                figure.root.updateMatrixWorld(True)
            maxD = armDepth(figure, i, Obj(outline=out, includeHand=True, from06=False, signed=True, skipUpdate=True))
            push = c2Ramp(maxD + effGap, ramp * s)
            if push <= 1e-6:
                break
            totalPush += min(push, 0.09 * s)
        js_put(h.pos, 0, x0)
        js_put(h.pos, 2, z0)
        h.swivel = sw0
        if totalPush > 0:
            applyRaw(figure, pose)
            figure.root.updateMatrixWorld(True)
        outPush[i] = totalPush
    return outPush

def applyHandClearPush(figure, pose, pushR, pushL):
    s = figure.dims.scale
    yaw = get(pose.root, "yaw") or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    for i in range(2):
        push = pushL if i else pushR
        h = at(pose.hands, i)
        if not push > 1e-7 or not h or h.hold or h.grip or truthy(h.quat):
            continue
        side = 1 if i else -1
        h.pos[0] += side * cs * push
        h.pos[2] -= side * sn * push
        h.swivel = (h.swivel or 0) + div(0.22 * push, s)
    return pose

def planSmoothHandClearance(figure, evalRaw, tStart, tEnd, opts=undefined):
    step, gap, ramp = fields(opts, step=2, gap=-0.016, ramp=0.010)
    if not figure.garments:
        return Obj(apply=lambda pose, *_: pose)
    out = bodyOutlineOf(figure)
    span = max(0, tEnd - tStart)
    n = max(2, math.ceil(div(span, step)) + 1)
    dt = div(span, n - 1) if span > 1e-9 else 1
    ch = [Float64Array(n), Float64Array(n)]
    tmp = Float64Array(n)
    buf = [0, 0]
    saved = figure.pose

    def fn(*_):
        for k in range(n):
            p = evalRaw(tStart + k * dt)
            applyRaw(figure, p)
            out.update(None, Obj(unpressed=True, cacheArm=False))
            measureWalkPushAtCurrentOutline(figure, out, p, buf, Obj(gap=gap, ramp=ramp))
            ch[0][k] = buf[0]
            ch[1][k] = buf[1]
        if saved:
            applyRaw(figure, saved)
            figure.root.updateMatrixWorld(True)
    restClothes(figure, fn)

    for i in range(2):
        arr = ch[i]
        if not any(v > 1e-6 for v in arr):
            continue
        for k in range(n):
            mx = arr[k]
            for d in range(-3, 3 + 1):
                mx = max(mx, at(arr, clamp(k + d, 0, n - 1)) * ENVELOPE_W[d + 3])
            tmp[k] = mx
        arr.set(tmp)
        for pass_ in range(6):
            tmp[0] = arr[0]
            tmp[n - 1] = at(arr, n - 1)
            for k in range(1, n - 1):
                tmp[k] = 0.25 * at(arr, k - 1) + 0.5 * arr[k] + 0.25 * arr[k + 1]
            arr.set(tmp)

    def evalArr(arr, t):
        if span <= 1e-9:
            return arr[0]
        u = clamp(div(t - tStart, dt), 0, n - 1)
        i1 = min(n - 2, math.floor(u))
        f = u - i1
        f2 = f * f
        f3 = f2 * f
        p0 = at(arr, max(0, i1 - 1))
        p1 = arr[i1]
        p2 = at(arr, min(n - 1, i1 + 1))
        p3 = at(arr, min(n - 1, i1 + 2))
        return max(0, 0.5 * (2 * p1 + (-p0 + p2) * f + (2 * p0 - 5 * p1 + 4 * p2 - p3) * f2 + (-p0 + 3 * p1 - 3 * p2
            + p3) * f3))
    def apply(pose, t=undefined, scale=undefined, *_):
        if scale is undefined:
            scale = 1
        return applyHandClearPush(figure, pose, evalArr(ch[0], t) * scale, evalArr(ch[1], t) * scale)
    return Obj(apply=apply)

def cachedTurnWalkClearance(figure, config, evalRaw, pose, t, tEnd):
    if not figure.garments:
        return pose
    out = bodyOutlineOf(figure)
    key = json_text([config.startPos, config.endPos, config.startYaw, config.endYaw, default(config.walkSpeed, 1.25),
        default(config.floorY, 0)])
    if not out._twtPlans:
        out._twtPlans = Map()
    plan = out._twtPlans.get(key)
    if not plan:
        plan = planSmoothHandClearance(figure, evalRaw, 0, tEnd, Obj(step=2 / 60, gap=-0.002))
        if out._twtPlans.size > 16:
            out._twtPlans.clear()
        out._twtPlans.set(key, plan)
    return plan.apply(pose, t)



# Written by hand: distances from a tree of all faces, cloth draped once for each posture of the body, and only one arm
# moved while an arm looks for its place. Numbers and decisions are those of the translated functions.
import numpy as np

from .arm_posture import DEG, worldScaleOf
from ..js import define_property
from ..validation.solid_depth import Faces, surelyOutside


class _Body:
    """Several solids measured as one."""

    def __init__(self, solids):
        self.solids = [s for s in solids if s.nt]
        self.closed = [s for s in self.solids if not s.open]
        first = np.cumsum([0, *(s.nv for s in self.solids)]).tolist()
        self.faces = np.concatenate([s.view.real + n for s, n in zip(self.solids, first)] or [np.empty((0, 3), int)])
        self.index = self.faces.tolist()
        self.state = self.tree = None

    def fresh(self):
        """The tree over the faces where they are now."""
        for s in self.solids:
            if not s.loaded:
                s.load()
            if s.fit < 0:
                s.refit()
        state = [s.view.turn for s in self.solids]
        if state != self.state:
            self.state = state
            self.tree = Faces(np.concatenate([s.view.P for s in self.solids]), self.faces,
                self.index) if self.index else None
        return self.tree

    def inside(self, x, y, z):
        """Depth in the closed solids, 0 outside all of them."""
        most = 0
        for s in self.closed:
            b = s.box
            if b[0] < x < b[3] and b[1] < y < b[4] and b[2] < z < b[5]:
                most = max(most, depthAtXYZ(s, x, y, z))
        return most


def createBodyOutline(figure):
    outline = createBodyOutline_js(figure)
    body, lap = _Body(outline.solids), _Body(outline.lapSolids)
    define_property(outline, "_body", Obj(value=body, enumerable=False))
    define_property(outline, "_lap", Obj(value=lap, enumerable=False))
    update, flush, rayDownLap = outline.update, outline._flushUnpressed, outline.rayDownLap
    waiting, draped = False, None

    def update_(pose=None, opts=undefined, *_):
        nonlocal waiting, draped
        update(pose, opts)
        waiting = outline._bodyCacheCtx is not None
        if not waiting:
            draped = None
        return outline

    def flushed():
        """The solids keep the cloth of the last posture; the same posture needs no new one."""
        nonlocal waiting, draped
        if waiting:
            waiting = False
            ctx = outline._bodyCacheCtx
            posture = ctx.figureSig, ctx.garmentSig, ctx.bodyHash
            if posture != draped:
                flush()
                draped = posture

    def depthXYZ(x, y, z, radius=undefined, *_):
        flushed()
        inside = body.inside(x, y, z)
        if inside > 0:
            return inside + (radius or 0)
        tree = body.fresh()
        return (-math.sqrt(tree.d2(x, y, z)) if tree else -1) + (radius or 0)

    def depth(point, radius=undefined, *_):
        x, y, z = point[:3] if isinstance(point, list) else (point.x, point.y, point.z)
        return depthXYZ(x, y, z, radius)

    def rayDownLap_(x, yTop, z, hit, *_):
        flushed()
        return rayDownSolids(outline.lapSolids, x, yTop, z, hit)

    outline.update, outline._flushUnpressed, outline.rayDownLap = update_, flushed, rayDownLap_
    outline.depthXYZ, outline.depth = depthXYZ, depth
    return outline


def measureHandLapMetrics(figure, out, hand, res):
    rig, lap, best = figure.hands[hand], out._lap, [math.inf] * 6  # palm, index, middle, ring and little, thumb, cuff
    tree = lap.fresh()

    def placed(pos, e):
        x, y, z = np.asarray(pos.array).reshape(-1, pos.itemSize)[:, :3].T.astype(float)
        w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15])
        return (x, y, z), np.stack([(e[k] * x + e[4 + k] * y + e[8 + k] * z + e[12 + k]) * w for k in range(3)], 1)

    def probe(mesh, kind):
        pos = get(mesh, "geometry", "attributes", "position")
        if not pos:
            return
        step = 2 if pos.count > 450 else 1
        (x, _, z), Q = placed(pos, mesh.matrixWorld.elements)
        Q, kinds = Q[::step], np.broadcast_to(kind(x, z), len(x))[::step]
        depth = np.zeros(len(Q))
        for s in lap.closed:
            box = np.array(s.box)
            at = np.flatnonzero(((Q > box[:3]) & (Q < box[3:])).all(1))
            if len(at):
                for i in at[~surelyOutside(s, Q[at])].tolist():
                    depth[i] = max(depth[i], depthAtXYZ(s, *Q[i].tolist()))
        for (x, y, z), k, d in zip(Q.tolist(), kinds.tolist(), depth.tolist()):
            if d > 0:
                best[k] = min(best[k], -d)
            elif best[k] > 0:
                d2 = tree.d2(x, y, z, None if best[k] == math.inf else best[k]) if tree else math.inf
                best[k] = min(best[k], math.sqrt(d2) if d2 < math.inf else best[k] if tree else 1)

    if truthy(rig.articulated):
        mirror = -rig.side
        probe(rig.mitt, lambda x, z: np.where(z < 0.078, np.where(x * mirror > 0.026, 4, 0),
                                              np.where(x * mirror > 0.010, 1, np.where(x * mirror > -0.010, 2, 3))))
    else:
        probe(rig.mitt, lambda x, z: 0)
        thigh, pos = get(at(figure.legs, hand), "a"), get(rig.mitt, "geometry", "attributes", "position")
        if thigh and pos:
            _, P = placed(pos, _m0.copy(thigh.matrixWorld).invert().multiply(rig.mitt.matrixWorld).elements)
            wide = 0.088 * (0.94 + 0.06 * figure.build) * (1.04 - 0.08 * (P[:, 1] + 0.14) / 0.28)
            best[0] = min(best[0], float((np.hypot(P[:, 0], P[:, 2]) - wide).min()))
        if rig.thumb:
            rig.thumb.traverse(lambda o: probe(o, lambda x, z: 4) if o.isMesh else None)
        cuff = next((c for c in figure.arms[hand].end.children if c.isMesh and c.visible), None)
        if cuff:
            probe(cuff, lambda x, z: 5)
    res.palm, res.idx, res.mid, res.outD, res.thm, _ = best
    res.all = min(best)
    return res


def _place(node, out):
    e = node.matrixWorld.elements
    return out.set(e[12], e[13], e[14])


def clearArms(figure, pose, opts=undefined):
    hands, hold, gap, outline, rounds, swivelWeight, posWeights, most, includeHand = fields(opts, hands=[0, 1],
        hold=[False, False], gap=0.004, outline=None, rounds=8, swivelWeight=0.02, posWeights=None, maxAbduction=42,
        includeHand=True)
    if not figure.garments:
        return clearArms_js(figure, pose, opts)
    assertFinitePose(pose, "clearArms")
    if any(i != 0 and i != 1 for i in hands):
        raise RangeError(f"clearArms: hand must be 0 or 1 (got {text(next(i for i in hands if i not in (0, 1)))})")
    out, savedPose, s = outline or bodyOutlineOf(figure), figure.pose, figure.dims.scale
    yaw = pose.root.yaw or 0
    cs, sn = math.cos(yaw), math.sin(yaw)
    a, b, c = posWeights[:3] if posWeights else (0.05, 0.08, 0.05)
    STEP, WEIGHT = (0.02, 0.002 * s, 0.002 * s, 0.002 * s), (swivelWeight, a, b, c)
    LIMIT = ARM_POSTURE_LIMITS
    body, softness = out._body, 0.004

    def soft(x, k):
        return 0 if x <= -k else x if x >= k else (x + k) * (x + k) / (4 * k)

    def spots(i):
        n = sampleArmSpots(figure, out, i, includeHand, False)
        return [tuple(_spots[4 * k : 4 * k + 4]) for k in range(n)]

    def measure(i, reach):
        """The residuals that are not 0, by number, and the depth of the deepest spot where it is above -`reach`."""
        res, worst = {}, -math.inf
        out._flushUnpressed()
        tree = body.fresh()
        for k, (x, y, z, r) in enumerate(spots(i)):
            d = body.inside(x, y, z)
            # A figure with no outline faces uses depthXYZ's outside value.
            d = (d if d > 0 else -math.sqrt(tree.d2(x, y, z, reach + r)) if tree else -1) + r
            worst = max(worst, d)
            v = soft(d + gap, softness)
            if v:
                res[k] = v
        arm, side = figure.arms[i], 1 if i else -1
        _place(arm.start, _armS), _place(arm.joint, _armE), _place(arm.end, _armW)
        level = (_armE.y - _armS.y) / scale
        raised = _armW.sub(_armE).applyQuaternion(ribs).divideScalar(scale).y
        v = _armE.sub(_armS).applyQuaternion(ribs).divideScalar(scale)
        if mirrored:
            v.x = -v.x
        abduction = max(0, math.asin(min(1, v.x * side / v.length())) / DEG)
        for k, v in ((64, soft((abduction - most) * 0.006, 0.004)), (65, soft((-v.z - LIMIT.behind) * 0.5, 0.005)),
                     (66, soft((level - LIMIT.level) * 0.5, 0.005) if raised < LIMIT.raised else 0),
                     (67, soft(figure.state.hands[i].residual - 0.001, 0.002) * 2)):
            if v:
                res[k] = v
        return res, worst

    def work(*_):
        nonlocal ribs, scale, mirrored
        applyRaw(figure, pose)
        out.update(None, Obj(unpressed=True))
        scale = worldScaleOf(figure)
        ribs = figure.thoracic.getWorldQuaternion(_q0.clone()).invert()
        mirrored = figure.thoracic.matrixWorld.determinant() < 0
        for i in hands:
            h = pose.hands[i]
            if not h:
                continue
            figure.onlyArm = i
            side = 1 if i else -1
            p0x, p0y, p0z = h.pos[:3]
            w0 = h.swivel or 0
            reach = max(gap + softness, 0.02)
            if measure(i, reach)[1] <= -0.02:
                continue
            reach = gap + softness
            n = 1 if truthy(hold[i]) else 4
            x = [0, 0, 0, 0]

            def put():
                h.swivel = w0 + x[0]
                if n > 1:
                    lx = side * x[1]
                    h.pos[0] = p0x + lx * cs + x[3] * sn
                    h.pos[1] = p0y + x[2]
                    h.pos[2] = p0z - lx * sn + x[3] * cs
                applyRaw(figure, pose)

            for _ in range(int(rounds)):
                put()
                r0 = measure(i, reach)[0]
                slopes = []
                for k in range(n):
                    x[k] += STEP[k]
                    put()
                    r, inv = measure(i, reach)[0], 1 / STEP[k]
                    slopes.append({j: (r.get(j, 0) - r0.get(j, 0)) * inv for j in r0.keys() | r.keys()})
                    x[k] -= STEP[k]
                rows = sorted(set().union(*slopes))
                J = [[d.get(j, 0) for j in rows] for d in slopes]
                M = []
                for a in range(n):
                    row = []
                    for b in range(n):
                        t = 0
                        for u, v in zip(J[a], J[b]):
                            t += u * v
                        row.append(t)
                    w2 = WEIGHT[a] * WEIGHT[a]
                    row[a] += w2 + (1e-3 if a else 1e-5)
                    t = -w2 * x[a]
                    for u, j in zip(J[a], rows):
                        t -= u * r0.get(j, 0)
                    M.append([*row, t])
                for a in range(n):
                    p = a
                    for b in range(a + 1, n):
                        if abs(M[b][a]) > abs(M[p][a]):
                            p = b
                    M[a], M[p] = M[p], M[a]
                    if abs(M[a][a]) < 1e-12:
                        continue
                    for b in range(a + 1, n):
                        f = M[b][a] / M[a][a]
                        for c in range(a, n + 1):
                            M[b][c] -= f * M[a][c]
                dx = [0] * n
                for a in range(n - 1, -1, -1):
                    q = M[a][n]
                    for c in range(a + 1, n):
                        q -= M[a][c] * dx[c]
                    dx[a] = q / M[a][a] if abs(M[a][a]) > 1e-12 else 0
                for k in range(n):
                    limit = 0.03 * s if k else 0.35
                    x[k] += clamp(dx[k], -limit, limit)
            put()

    ribs = scale = mirrored = None

    def rested(*_):
        try:
            work()
        finally:
            figure.onlyArm = None
            if savedPose:
                applyRaw(figure, savedPose)
                figure.root.updateMatrixWorld(True)

    restClothes(figure, rested)
    return pose
