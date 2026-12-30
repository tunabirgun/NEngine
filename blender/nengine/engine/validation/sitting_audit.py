# SPDX-License-Identifier: MIT
# Translated from src/validation/sitting_audit.js. Do not edit.
"""NEngine Sitting Posture Audit (`auditSitting`, `SITTING_LIMITS`)

Inspects posed seated figures on every frame against anatomical and contact rules:
`LEG_FLOATS` (> 6 mm), `LEG_CRUSHED` (> 20% thigh, > 12% calf, > 6% knee/shin), `OFF_THE_SEAT` (< 5 cm behind front edge
or > 6 mm above seat), `FOOT_FLOATS` (> 3 mm off ground/step/rail), `CHANGE_HURRIED` (< 1.2 s),
`KNEE_WRONG` (> 12 deg sideways knee bend, > 60 deg out, > 30 deg in, > 90 deg shin turn),
and `ALL_ALIKE` (warning when half of >= 3 people in a room share way and side).
Reports counts via `withChecked({ frames, people, contacts })`.
"""
import math
from ..js import (Float64Array, JsTypeError, Map, Obj, Regex, Set, at, default, div, fields, fixed, freeze_data, get,
    irange, iround, is_finite, is_object, map_with, merge, nil, number, pairs as js_pairs, put, slice_of, text, truthy,
    u32, undefined, values, whole)
from ..characters import sitting_legs as _sitting_legs
from ..characters import sitting as _sitting
from ..core import three as T
from ..core.math import clamp, lerp
from ..characters.figures import legJoints
from .geometry import distSegmentSegmentSq
from .motion_envelope import poseFigures
from .proof import withChecked

RAD = math.pi / 180
sin = math.sin
cos = math.cos
min_ = min
max_ = max
hypot = math.hypot
abs_ = abs
acos = math.acos
sqrt = math.sqrt

SITTING_LIMITS = freeze_data(Obj(legFloat=0.006, legCrush=0.20, thighCrush=0.20, calfCrush=0.12, kneeShinCrush=0.06,
    pelvisMargin=0.050, pelvisGap=0.006, footFloat=0.003, handFloat=0.006, minChangeSeconds=1.2, minSwitchPause=0.20,
    kneeSideDeg=12, thighOutDeg=60, thighInDeg=30, shinTurnDeg=90))

SITTING_VIOLATION_CODES = freeze_data(["LEG_FLOATS", "LEG_CRUSHED", "OFF_THE_SEAT", "FOOT_FLOATS", "SEATED_HAND_FLOAT",
    "CHANGE_HURRIED", "KNEE_WRONG", "ALL_ALIKE"])

_buf0 = Float64Array(_sitting_legs.LEG_SAMPLES * 5)
_buf1 = Float64Array(_sitting_legs.LEG_SAMPLES * 5)
_e = T.Euler(0, 0, 0, "YXZ")
_q0 = T.Quaternion()
_q1 = T.Quaternion()
_v0 = T.Vector3()

def normalizePairs(figures, plans):
    if not truthy(figures):
        return []
    byName = not isinstance(figures, list) and not truthy(get(figures, "root")) and is_object(figures)
    figs = [v for v in figures if truthy(v)] if isinstance(figures, list) else [figures] if truthy(get(figures,
        "root")) else [v for v in values(figures) if truthy(v)] if byName else None
    if not truthy(figs):
        raise JsTypeError("auditSitting: figures must be a figure, array, or name map")
    def fn(fig, idx):
        plan = None
        if isinstance(plans, list):
            plan = at(plans, idx) or None
        elif truthy(plans) and is_object(plans):
            plan = (plans if len(figs) == 1 else None) if truthy(get(plans, "way")) and callable(get(plans,
                "pose")) else at(plans, fig.name) or (values(plans)[idx] if byName else None)
        return Obj(fig=fig, plan=plan)
    return map_with(figs, fn)

def stageToPlaceLocal(r, p):
    dx = p[0] - r.x
    dz = p[2] - r.z
    cs = cos(r.yaw or 0)
    sn = sin(r.yaw or 0)
    return [dx * cs - dz * sn, p[1] - (r.y if truthy(r.y) else 0), dx * sn + dz * cs]

def kneeSideBendDeg(leg, footQuatBody, kneeBendDeg):
    """Mediolateral ankle-to-knee hinge twist (degrees), invariant to ankle plantarflexion/dorsiflexion."""
    if kneeBendDeg < 8:
        return 0
    tx = leg.knee[0] - leg.hip[0]
    ty = leg.knee[1] - leg.hip[1]
    tz = leg.knee[2] - leg.hip[2]
    sx = leg.ankle[0] - leg.knee[0]
    sy = leg.ankle[1] - leg.knee[1]
    sz = leg.ankle[2] - leg.knee[2]
    tl = hypot(tx, ty, tz) or 1
    sl = hypot(sx, sy, sz) or 1
    tx /= tl
    ty /= tl
    tz /= tl
    sx /= sl
    sy /= sl
    sz /= sl
    kx = ty * sz - tz * sy
    ky = tz * sx - tx * sz
    kz = tx * sy - ty * sx
    kl = hypot(kx, ky, kz)
    if kl < 0.08:
        return 0
    kx = div(kx, kl)
    ky = div(ky, kl)
    kz = div(kz, kl)
    _v0.set(1, 0, 0).applyQuaternion(footQuatBody)
    xs = _v0.x * sx + _v0.y * sy + _v0.z * sz
    bx = _v0.x - xs * sx
    by = _v0.y - xs * sy
    bz = _v0.z - xs * sz
    bl = hypot(bx, by, bz)
    return 0 if bl < 0.08 else acos(clamp(abs_(kx * div(bx, bl) + ky * div(by, bl) + kz * div(bz, bl)), 0, 1)) / RAD

def distPointCurve(px, py, pz, buf, maxQ=2):
    best = math.inf
    for n in range(_sitting_legs.LEG_SAMPLES - 1):
        o0 = n * 5
        o1 = (n + 1) * 5
        if buf[o0 + 4] > maxQ:
            break
        ax = buf[o0]
        ay = at(buf, o0 + 1)
        az = at(buf, o0 + 2)
        ux = buf[o1] - ax
        uy = buf[o1 + 1] - ay
        uz = buf[o1 + 2] - az
        l2 = ux * ux + uy * uy + uz * uz
        t = clamp(((px - ax) * ux + (py - ay) * uy + (pz - az) * uz) / l2, 0, 1) if l2 > 1e-12 else 0
        r = buf[o0 + 3] + (buf[o1 + 3] - buf[o0 + 3]) * t
        d = hypot(px - (ax + ux * t), py - (ay + uy * t), pz - (az + uz * t)) - r
        if d < best:
            best = d
    return best

_vh = T.Vector3()
_tri = T.Triangle()
_tc = T.Vector3()
_ta = T.Vector3()
_tb = T.Vector3()
_td = T.Vector3()
_elW = T.Vector3()
_wrW = T.Vector3()

def sleeveMeshFor(fig, handIdx):
    if not get(fig.garments, "parts"):
        return None
    seen = 0
    for m in fig.garments.parts:
        if not get(m, "isMesh") or not m.visible or not Regex("\\.sleeve$", "i").test(m.name if truthy(m.name) else ""):
            continue
        if seen == handIdx:
            return m
        seen += 1
    return None

def sampleLimbWorldPoints(fig, handIdx, includeElbow=False):
    """Collects world-space vertices of hand skin + distal forearm/sleeve (`0` right, `1` left) for drawn-surface support distance."""
    pts = []
    arm = get(fig.arms, handIdx)
    if not arm:
        return pts
    arm.joint.getWorldPosition(_elW)
    arm.end.getWorldPosition(_wrW)
    fx = _wrW.x - _elW.x
    fy = _wrW.y - _elW.y
    fz = _wrW.z - _elW.z
    fLenSq = max_(1e-6, fx * fx + fy * fy + fz * fz)
    maxForearmR = 0.095 * fig.dims.scale

    # 1) All hand skin vertices (palm + fingers).
    def fn(o, *_):
        if not get(o, "isMesh") or not o.visible:
            return
        pos = get(get(o.geometry, "attributes"), "position")
        if not pos or not pos.count:
            return
        o.updateWorldMatrix(True, False)
        step = max_(1, math.floor(pos.count / 48))
        k = 0
        while k < pos.count:
            _vh.fromBufferAttribute(pos, k).applyMatrix4(o.matrixWorld)
            pts.extend([_vh.x, _vh.y, _vh.z])
            k += step
    undefined if nil(got := get(arm.rig, "root")) else got.traverse(fn)

    # 2) Forearm mesh (simple figures) or distal forearm sleeve (continuous garments), strictly past the elbow (never shoulder!).
    elbowR2 = (0.11 * fig.dims.scale) ** 2
    def collectForearm(m, stride):
        if not get(m, "isMesh") or not m.visible:
            return
        pos = get(get(m.geometry, "attributes"), "position")
        if not pos or not pos.count:
            return
        m.updateWorldMatrix(True, False)
        # Use odd/prime stride so cylindrical sleeve rings never alias onto only the upper face.
        k = 0
        while k < pos.count:
            _vh.fromBufferAttribute(pos, k).applyMatrix4(m.matrixWorld)
            if includeElbow:
                ex = _vh.x - _elW.x
                ey = _vh.y - _elW.y
                ez = _vh.z - _elW.z
                if ex * ex + ey * ey + ez * ez <= elbowR2:
                    pts.extend([_vh.x, _vh.y, _vh.z])
                    k += stride
                    continue
            t = div((_vh.x - _elW.x) * fx + (_vh.y - _elW.y) * fy + (_vh.z - _elW.z) * fz, fLenSq)
            if t < -0.05 or t > 1.05:
                k += stride
                continue
            dx = _vh.x - (_elW.x + fx * t)
            dy = _vh.y - (_elW.y + fy * t)
            dz = _vh.z - (_elW.z + fz * t)
            if dx * dx + dy * dy + dz * dz > maxForearmR * maxForearmR:
                k += stride
                continue
            pts.extend([_vh.x, _vh.y, _vh.z])
            k += stride
    undefined if nil(arm.lower) else arm.lower.traverse(lambda o, *_: collectForearm(o, 5))
    if includeElbow:
        undefined if nil(arm.upper) else arm.upper.traverse(lambda o, *_: collectForearm(o, 7))
    sleeve = sleeveMeshFor(fig, handIdx)
    if sleeve:
        collectForearm(sleeve, 7)
    return pts

def collectSupportMeshes(fig, seatInfo):
    """Collects drawn physical support meshes for seated hands: legs/trousers, lap cloth (coat/apron below waist), and seat piece."""
    meshes = []
    for i in range(2):
        def fn(o, *_):
            if get(o, "isMesh") and o.visible:
                meshes.append(Obj(mesh=o, dynamic=False))
        undefined if nil(got := get(get(fig.legs, i), "upper")) else got.traverse(fn)
        def fn_2(o, *_):
            if get(o, "isMesh") and o.visible:
                meshes.append(Obj(mesh=o, dynamic=False))
        undefined if nil(got_2 := get(get(fig.legs, i), "lower")) else got_2.traverse(fn_2)
    if get(fig.garments, "parts"):
        for m in fig.garments.parts:
            if not get(m, "isMesh") or not m.visible:
                continue
            if Regex("sleeve|collar|lapel|button", "i").test(m.name if truthy(m.name) else ""):
                continue
            meshes.append(Obj(mesh=m, dynamic=True))
    if get(seatInfo, "piece"):
        seatInfo.piece.updateWorldMatrix(True, True)
        def fn_3(o, *_):
            if get(o, "isMesh") and o.visible:
                meshes.append(Obj(mesh=o, dynamic=False))
        seatInfo.piece.traverse(fn_3)
    return meshes

def directHandSupportGap(fig, pose, seatInfo, way, wayInfo, buf0, buf1, scale, i, handPts, supportMeshes):
    """Measures signed air gap (m) of actual drawn hand/forearm `i` to drawn legs/lap/cloth/armrests/floor."""
    best = minDistPointsToMeshes(handPts, supportMeshes, 0.08 * scale)
    if best <= 0.002 * scale:
        return best

    # Fallback for synthetic/non-piece seats (e.g., slab/kerb/floor descriptors without a 3D piece mesh).
    if get(seatInfo, "root"):
        armRests = seatInfo.armRests if truthy(seatInfo.armRests) else []
        for ai in range(len(armRests)):
            ar = at(armRests, ai)
            if not ar:
                continue
            halfArm = (ar.width or 0.05) * 0.95 + 0.05 * scale
            for k in range(0, len(handPts), 3):
                pl = stageToPlaceLocal(seatInfo.root, [handPts[k], handPts[k + 1], handPts[k + 2]])
                pTop = ar.topAt(pl[2]) if ar.topAt else ar.y if abs_(pl[2] - ar.z) <= (ar.depth or 0.24) * 0.6 else None
                if not nil(pTop) and abs_(pl[0] - (ar.xAt(pl[2]) if ar.xAt else ar.x)) <= halfArm:
                    best = min_(best, max_(0, pl[1] - pTop))
        if way == "arm_back" and seatInfo.backTop:
            bt = seatInfo.backTop
            for k in range(0, len(handPts), 3):
                pl = stageToPlaceLocal(seatInfo.root, [handPts[k], handPts[k + 1], handPts[k + 2]])
                if abs_(pl[2] - bt.z) <= 0.26 * scale:
                    best = min_(best, abs_(pl[1] - bt.y))
        if get(wayInfo, "floor") or seatInfo.floorOnly or seatInfo.top <= 0.14:
            floorY = (seatInfo.root.y if truthy(seatInfo.root.y) else 0) + seatInfo.top
            for k in range(0, len(handPts), 3):
                best = min_(best, max_(0, handPts[k + 1] - floorY))
    return best

def measureSeatedHandGaps(fig, seatInfo, way, side, pose, handLim=undefined):
    """Measures the drawn-surface support gap (m) for each seated resting hand `[right, left]`.
    Returns `[gapR, gapL]` where `0` means flush contact (or non-resting/active hand).
    Used both by `auditSitting()` (`SEATED_HAND_FLOAT`) and `planSitting()` (`clearPose()`).
    """
    if handLim is undefined:
        handLim = SITTING_LIMITS.handFloat * (get(get(fig, "dims"), "scale") or 1)
    if not get(fig, "arms") or not get(pose, "hands"):
        return [0, 0]
    scale = fig.dims.scale
    wayInfo = _sitting.SITTING_WAYS[way] if way else None
    def fn(i):
        h = get(pose.hands, i)
        if not h or not truthy(h.pos):
            return False
        if h.grip or h.gripAnchor or not nil(pose.gripTargets) and any(get(g, "hand") == i for g in pose.gripTargets):
            return False
        return bool(h.hold or truthy(h.quat))
    resting = [fn(v) for v in [0, 1]]
    supportMeshes = collectSupportMeshes(fig, seatInfo) if at(resting, 0) or at(resting, 1) else []
    handPts = [None, None]
    gaps = [0, 0]
    sideIdx = 1 if side == "left" else 0
    for i in range(2):
        if not at(resting, i):
            continue
        put(handPts, i, sampleLimbWorldPoints(fig, i, way == "knee_up" and i == sideIdx))
        put(gaps, i, directHandSupportGap(fig, pose, seatInfo, way, wayInfo, _buf0, _buf1, scale, i, handPts[i],
            supportMeshes))
    for i in range(2):
        if not at(resting, i) or gaps[i] <= handLim:
            continue
        o = 1 - i
        if not at(resting, o) or gaps[o] > handLim:
            continue
        otherMeshes = []
        def fn_2(m, *_):
            if get(m, "isMesh") and m.visible:
                otherMeshes.append(Obj(mesh=m, dynamic=False))
        undefined if nil(got := get(get(get(fig.arms, o), "rig"), "root")) else got.traverse(fn_2)
        def fn_3(m, *_):
            if get(m, "isMesh") and m.visible:
                otherMeshes.append(Obj(mesh=m, dynamic=False))
        undefined if nil(got_2 := get(get(fig.arms, o), "lower")) else got_2.traverse(fn_3)
        otherSleeve = sleeveMeshFor(fig, o)
        if otherSleeve:
            otherMeshes.append(Obj(mesh=otherSleeve, dynamic=True))
        put(gaps, i, min_(gaps[i], minDistPointsToMeshes(handPts[i], otherMeshes, 0.08 * scale)))
    return gaps

def activeStateAt(plan, t):
    if callable(get(plan, "stateAt")):
        st = plan.stateAt(t)
        return Obj(way=default(st.way, None), side=default(st.side, None), changing=bool(st.changing),
            legs=(st.legs if truthy(st.legs) else get(plan, "legs")) or None)
    way = default(get(plan, "way"), None)
    side = default(get(plan, "side"), None)
    changing = False
    legs = get(plan, "legs") or None
    list_ = get(plan, "changes") or []
    for i in range(len(list_)):
        ch = list_[i]
        if t >= get(ch, "at") - 1e-6 and t <= get(ch, "at") + get(ch, "take") + 1e-6:
            changing = True
        if t >= get(ch, "at") + get(ch, "take"):
            way = get(ch, "to") if isinstance(get(ch, "to"), str) else default(get(get(ch, "to"), "way"), way)
            side = default(get(get(ch, "to"), "side"), side)
            if truthy(get(ch, "legs")):
                legs = get(ch, "legs")
    return Obj(way=way, side=side, changing=changing, legs=legs)

def auditSitting(figures, plans, options=undefined):
    """Audits seated poses over a frame range (or the current posed state when no range is passed)."""
    if options is undefined:
        options = Obj()
    evalFrame, start, end, givenFrames, fps, seatOverride, limitOverrides = fields(options, evalFrame=None, start=0,
        end=None, frames=None, fps=60, seat=None, limits=None)
    lim = merge(SITTING_LIMITS, limitOverrides) if limitOverrides else SITTING_LIMITS
    pairs = normalizePairs(figures, plans)
    frameList = slice_of(givenFrames) if isinstance(givenFrames, list) else [start + k for k in irange(end
        - start)] if not nil(end) and number(end) > start else [0]

    violations = []
    warnings = []
    seen = Set()
    def add(arr=undefined, key=undefined, entry=undefined, *_):
        if not seen.has(key):
            seen.add(key)
            arr.append(entry)

    for pi in range(len(pairs)):
        src = pairs[pi]
        fig, plan = src.fig, src.plan
        curWay = default(get(plan, "way"), None)
        curSide = default(get(plan, "side"), None)
        lastCrossSide = curSide if curWay and get(at(_sitting.SITTING_WAYS, curWay), "crossed") else None
        uncrossedAt = -math.inf
        for ch in get(plan, "changes") or []:
            toWay = get(ch, "to") if isinstance(get(ch, "to"), str) else default(get(get(ch, "to"), "way"), curWay)
            toSide = default(get(get(ch, "to"), "side"), curSide)
            if get(ch, "take") < lim.minChangeSeconds:
                violations.append(Obj(code="CHANGE_HURRIED", id=fig.name, frame=iround((get(ch, "at") if truthy(get(ch,
                    "at")) else 0) * fps), measured=get(ch, "take"), required=lim.minChangeSeconds,
                    message=f"{text(fig.name)}: sitting change takes {fixed(get(ch, "take"), 2)} s (minimum {text(lim.minChangeSeconds)} s)."))
            fromCrossed = bool(curWay and get(at(_sitting.SITTING_WAYS, curWay), "crossed"))
            toCrossed = bool(toWay and get(at(_sitting.SITTING_WAYS, toWay), "crossed"))
            if fromCrossed and toCrossed and curSide and toSide and curSide != toSide and not get(at(_sitting.SITTING_WAYS,
                    curWay), "floor"):
                violations.append(Obj(code="CHANGE_HURRIED", id=fig.name, frame=iround((get(ch, "at") if truthy(get(ch,
                    "at")) else 0) * fps), measured=0, required=lim.minSwitchPause,
                    message=f"{text(fig.name)}: switches crossed leg directly from {text(curSide)} to {text(toSide)} without pausing with both feet down ({text(lim.minSwitchPause)} s minimum)."))
            elif not fromCrossed and toCrossed and lastCrossSide and toSide and lastCrossSide != toSide and is_finite(uncrossedAt):
                pause = (get(ch, "at") if truthy(get(ch, "at")) else 0) - uncrossedAt
                if pause < lim.minSwitchPause - 1e-6:
                    violations.append(Obj(code="CHANGE_HURRIED", id=fig.name, frame=iround((get(ch,
                        "at") if truthy(get(ch, "at")) else 0) * fps), measured=pause, required=lim.minSwitchPause,
                        message=f"{text(fig.name)}: pauses only {fixed(pause, 2)} s with both feet down before switching crossed leg (minimum {text(lim.minSwitchPause)} s)."))
            if fromCrossed and not toCrossed:
                lastCrossSide = curSide
                uncrossedAt = (get(ch, "at") if truthy(get(ch, "at")) else 0) + (get(ch, "take") or 0)
            elif toCrossed:
                lastCrossSide = toSide
                uncrossedAt = -math.inf
            curWay = toWay
            curSide = toSide

    contacts = 0
    figList = [p.fig for p in pairs]
    multiFrame = len(frameList) > 1 or callable(evalFrame)

    for fi in range(len(frameList)):
        frame = frameList[fi]
        t = div(frame, fps)
        if callable(evalFrame):
            res = evalFrame(frame)
            if res is not undefined:
                poseFigures(figList, res)
        elif multiFrame:
            for pi in range(len(pairs)):
                if get(pairs[pi].plan, "pose"):
                    pairs[pi].fig.applyPose(pairs[pi].plan.pose(t))

        roomCounts = Map()
        for pi in range(len(pairs)):
            src_2 = pairs[pi]
            fig, plan_2 = src_2.fig, src_2.plan
            pose = fig.pose
            if not pose:
                continue
            fig.root.updateMatrixWorld(True)
            scale = fig.dims.scale
            fill = 0.94 + 0.06 * fig.build
            legCut = get(fig.footwear, "legCut") or None
            src_3 = activeStateAt(plan_2, t)
            way, side, changing, activeLegs = src_3.way, src_3.side, src_3.changing, src_3.legs
            wayInfo = _sitting.SITTING_WAYS[way] if way else None
            if way and side:
                roomCounts.set(f"{text(way)}:{text(side)}", (roomCounts.get(f"{text(way)}:{text(side)}") or 0) + 1)

            rawSeat = seatOverride[pi] if isinstance(seatOverride, list) else (not get(seatOverride,
                "isObject3D") if truthy(seatOverride) else seatOverride) and at(seatOverride,
                fig.name) or seatOverride or None
            seatInfo = _sitting_legs.normalizeSeat(fig, rawSeat) if rawSeat else get(activeLegs,
                "seat") or get(get(plan_2, "legs"), "seat") or None

            j0 = legJoints(fig, pose, 0, Obj(hip=[0, 0, 0], knee=[0, 0, 0], ankle=[0, 0, 0]))
            j1 = legJoints(fig, pose, 1, Obj(hip=[0, 0, 0], knee=[0, 0, 0], ankle=[0, 0, 0]))
            _sitting_legs.sampleCurvedLeg(j0, scale, fill, legCut, _buf0)
            _sitting_legs.sampleCurvedLeg(j1, scale, fill, legCut, _buf1)
            src_4 = _sitting_legs.measureLegBuffers(_buf0, _buf1, 0.36)
            minGap, minRatio, maxCrush, worstLimit = src_4.minGap, src_4.minRatio, src_4.maxCrush, src_4.worstLimit
            contacts += 1

            if get(wayInfo, "crossed") and not changing and default(get(activeLegs, "rest"),
                    0.8) > 0 and minGap > lim.legFloat:
                add(violations, f"{text(fig.name)}:LEG_FLOATS:{text(frame)}", Obj(code="LEG_FLOATS", id=fig.name,
                    frame=frame, measured=minGap, required=lim.legFloat,
                    message=f"{text(fig.name)}: crossed leg floats {fixed(minGap * 1000, 1)} mm off the other leg at frame {text(frame)} (limit {text(lim.legFloat * 1000)} mm)."))
            crushLim = lim.thighCrush if worstLimit <= 0.85 else lim.calfCrush if worstLimit <= 0.95 else lim.kneeShinCrush
            worstCrush = max_(1 - minRatio if 1 - minRatio > lim.legCrush else 0,
                maxCrush + (1 - worstLimit) if maxCrush > 0 else 0)
            if worstCrush > crushLim or 1 - minRatio > lim.legCrush:
                meas = max_(worstCrush, 1 - minRatio)
                req = crushLim if worstCrush > crushLim else lim.legCrush
                add(violations, f"{text(fig.name)}:LEG_CRUSHED:{text(frame)}", Obj(code="LEG_CRUSHED", id=fig.name,
                    frame=frame, measured=meas, required=req,
                    message=f"{text(fig.name)}: legs flatten by {fixed(meas * 100, 1)}% of their radius at frame {text(frame)} (limit {fixed(req * 100, 0)}%)."))

            if seatInfo:
                cs = cos(pose.root.yaw or 0)
                sn = sin(pose.root.yaw or 0)
                hipLoc = stageToPlaceLocal(seatInfo.root, [pose.root.x + pose.hips.dx * cs + pose.hips.dz * sn,
                    (pose.root.y if truthy(pose.root.y) else 0) + pose.hips.dy, pose.root.z - pose.hips.dx * sn
                    + pose.hips.dz * cs])
                contacts += 1
                if not seatInfo.floorOnly and not get(wayInfo,
                        "floor") and seatInfo.front - hipLoc[2] < lim.pelvisMargin:
                    margin = seatInfo.front - hipLoc[2]
                    add(violations, f"{text(fig.name)}:OFF_THE_SEAT:edge:{text(frame)}", Obj(code="OFF_THE_SEAT",
                        id=fig.name, frame=frame, measured=margin, required=lim.pelvisMargin,
                        message=f"{text(fig.name)}: pelvis centre is {fixed(margin * 100, 1)} cm behind front edge at frame {text(frame)} (need {text(lim.pelvisMargin * 100)} cm)."))
                # How high the hips rest: as planned, on the drawn seat, or on a plain slab.
                plannedHipY = get(get(get(plan_2, "legs"), "seat"), "hipY") if nil(got := get(get(activeLegs, "seat"),
                    "hipY")) else got
                restY = plannedHipY if plannedHipY and not rawSeat and not changing else _sitting_legs.seatHipYRig(fig,
                    seatInfo, div(hipLoc[2], scale)) * scale if seatInfo.drawn else seatInfo.top + 0.102 * scale
                gap = hipLoc[1] - restY
                if way != "kneeling" and gap > lim.pelvisGap:
                    add(violations, f"{text(fig.name)}:OFF_THE_SEAT:gap:{text(frame)}", Obj(code="OFF_THE_SEAT",
                        id=fig.name, frame=frame, measured=gap, required=lim.pelvisGap,
                        message=f"{text(fig.name)}: pelvis hovers {fixed(gap * 1000, 1)} mm above seat at frame {text(frame)} (limit {text(lim.pelvisGap * 1000)} mm)."))

            for i in range(2):
                if not (get(at(pose.feet, i), "planted") or not changing and get(get(activeLegs, "planted"), i)):
                    continue
                contacts += 1
                expectedY = default(get(get(seatInfo, "root"), "y"), 0) if nil(got_2 := get(get(get(plan_2, "legs"),
                    "supportY"), i) if nil(got_3 := get(get(activeLegs, "supportY"), i)) else got_3) else got_2
                err = abs_(fig.state.feet[i].soleY - expectedY)
                if err > lim.footFloat:
                    add(violations, f"{text(fig.name)}:FOOT_FLOATS:{i}:{text(frame)}", Obj(code="FOOT_FLOATS",
                        id=fig.name, frame=frame, part="footL" if i else "footR", measured=err, required=lim.footFloat,
                        message=f"{text(fig.name)}: {"left" if i else "right"} foot floats {fixed(err * 1000, 1)} mm off support at frame {text(frame)} (limit {text(lim.footFloat * 1000)} mm)."))

            # Seated hand-support check: resting hands (not mid-change, not holding a prop, not gesturing)
            # must rest within `lim.handFloat` (6 mm) of thighs/lap, an armrest surface, backrest, floor, or the other supported hand.
            if not changing:
                def fn(i):
                    h = get(pose.hands, i)
                    if not h or not truthy(h.pos):
                        return False
                    if h.grip or h.gripAnchor or not nil(pose.gripTargets) and any(get(g,
                            "hand") == i for g in pose.gripTargets):
                        return False
                    return bool(h.hold or truthy(h.quat) or get(get(plan_2, "hands"), i))
                resting = [fn(v) for v in [0, 1]]
                supportMeshes = collectSupportMeshes(fig, seatInfo) if at(resting, 0) or at(resting, 1) else []
                handPts = [None, None]
                gaps = [math.inf, math.inf]
                sideIdx = 1 if side == "left" else 0
                for i in range(2):
                    if not at(resting, i):
                        continue
                    put(handPts, i, sampleLimbWorldPoints(fig, i, way == "knee_up" and i == sideIdx))
                    put(gaps, i, directHandSupportGap(fig, pose, seatInfo, way, wayInfo, _buf0, _buf1, scale, i,
                        handPts[i], supportMeshes))
                handLim = lim.handFloat * scale
                # Second pass: a hand resting on top of the other supported hand/wrist/forearm (folded lap, wrist rest, clasped knee).
                for i in range(2):
                    if not at(resting, i) or gaps[i] <= handLim:
                        continue
                    o = 1 - i
                    if not at(resting, o) or gaps[o] > handLim:
                        continue
                    otherMeshes = []
                    def fn_2(m, *_):
                        if get(m, "isMesh") and m.visible:
                            otherMeshes.append(Obj(mesh=m, dynamic=False))
                    undefined if nil(got_4 := get(get(get(fig.arms, o), "rig"), "root")) else got_4.traverse(fn_2)
                    def fn_3(m, *_):
                        if get(m, "isMesh") and m.visible:
                            otherMeshes.append(Obj(mesh=m, dynamic=False))
                    undefined if nil(got_5 := get(get(fig.arms, o), "lower")) else got_5.traverse(fn_3)
                    otherSleeve = sleeveMeshFor(fig, o)
                    if otherSleeve:
                        otherMeshes.append(Obj(mesh=otherSleeve, dynamic=True))
                    onOther = minDistPointsToMeshes(handPts[i], otherMeshes, 0.08 * scale)
                    put(gaps, i, min_(gaps[i], onOther))
                for i in range(2):
                    if not at(resting, i):
                        continue
                    contacts += 1
                    if gaps[i] > handLim:
                        add(violations, f"{text(fig.name)}:SEATED_HAND_FLOAT:{i}:{text(frame)}",
                            Obj(code="SEATED_HAND_FLOAT", id=fig.name, frame=frame, part="handL" if i else "handR",
                            measured=gaps[i], required=handLim,
                            message=f"{text(fig.name)}: {"left" if i else "right"} resting hand floats {fixed(gaps[i] * 1000, 1)} mm above lap/armrest at frame {text(frame)} (limit {fixed(handLim * 1000, 0)} mm)."))

            hipQInv = _q0.setFromEuler(_e.set(pose.hips.pitch or 0, pose.hips.yaw or 0, pose.hips.roll or 0,
                "YXZ")).invert()
            for i in range(2):
                j = j1 if i else j0
                legLoc = Obj(hip=stageToPlaceLocal(pose.root, j.hip), knee=stageToPlaceLocal(pose.root, j.knee),
                    ankle=stageToPlaceLocal(pose.root, j.ankle))
                ang = _sitting_legs.legAnglesOf(legLoc, hipQInv, 1 if i else -1)
                sideBend = kneeSideBendDeg(legLoc, _q1.copy(fig.legs[i].end.quaternion), ang.bend)
                if ang.out > lim.thighOutDeg or -ang.out > lim.thighInDeg or abs_(ang.turn) > lim.shinTurnDeg or sideBend > lim.kneeSideDeg:
                    add(violations, f"{text(fig.name)}:KNEE_WRONG:{i}:{text(frame)}", Obj(code="KNEE_WRONG",
                        id=fig.name, frame=frame, part="legL" if i else "legR", measured=max_(sideBend, ang.out,
                        -ang.out, abs_(ang.turn)),
                        message=f"{text(fig.name)}: {"left" if i else "right"} leg exceeds joint limits (side={fixed(sideBend, 1)}, out={fixed(ang.out, 1)}, turn={fixed(ang.turn, 1)} deg) at frame {text(frame)}."))

        if len(pairs) >= 3:
            for key, count in js_pairs(roomCounts):
                if count >= whole(len(pairs) / 2):
                    add(warnings, f"ALL_ALIKE:{text(key)}", Obj(code="ALL_ALIKE", frame=frame, measured=count,
                        required=whole(len(pairs) / 2),
                        message=f"{text(count)} of {len(pairs)} seated people share \"{text(key)}\" at frame {text(frame)}."))

    return withChecked(Obj(ok=len(violations) == 0, violations=violations, warnings=warnings),
        Obj(frames=len(frameList), people=len(pairs), contacts=contacts), Obj(name="auditSitting"))



# Written by hand: the same faces as in the translated function, searched with a tree.
import numpy as np

from .solid_depth import Faces


def minDistPointsToMeshes(pts, meshes, pad=0.08):
    if not len(pts) or not len(meshes):
        return math.inf
    Q = np.array(pts, float).reshape(-1, 3)
    low, high = Q.min(0) - pad, Q.max(0) + pad
    best = math.inf
    for entry in meshes:
        m = entry.mesh or entry
        pos = get(m, "geometry", "attributes", "position") if m.isMesh and m.visible else None
        if not pos or not pos.count:
            continue
        if not entry.dynamic and not m.geometry.boundingBox:
            m.geometry.computeBoundingBox()  # others read it
        m.updateWorldMatrix(True, False)
        e = m.matrixWorld.elements
        x, y, z = np.asarray(pos.array).reshape(-1, pos.itemSize)[:, :3].T.astype(float)
        w = 1 / (e[3] * x + e[7] * y + e[11] * z + e[15])
        P = np.stack([(e[k] * x + e[4 + k] * y + e[8 + k] * z + e[12 + k]) * w for k in range(3)], 1)
        index = m.geometry.index
        faces = np.array(index.array if index else range(len(P) // 3 * 3), np.int64)
        faces = faces[: len(faces) // 3 * 3].reshape(-1, 3)
        a, b, c = (P[k] for k in faces.T)
        near = (np.maximum(np.maximum(a, b), c) >= low) & (np.minimum(np.minimum(a, b), c) <= high)
        faces = faces[near.all(1)]
        if len(faces):
            tree = Faces(P, faces)
            for q in Q.tolist():
                best = min(best, tree.d2(*q, None if best == math.inf else math.sqrt(best)))
                if best <= 1e-6:
                    return 0
    return math.sqrt(best)
