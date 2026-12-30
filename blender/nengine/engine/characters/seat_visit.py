# SPDX-License-Identifier: MIT
# Translated from src/characters/seat_visit.js. Do not edit.
"""NEngine Seat Visit Planner (`planSeatVisit`, `applySeatVisit`)

Composes a complete, frame-pure, seek-safe seated visit from existing NEngine planners:
  1. Approach & Gaze  — collision-free curved walk (`planWalk`) to a clear turn spot in front
                        of the seat, with smooth `lookAt` glance toward the seat before arriving.
  2. Turn & Back-In   — smooth in-place step turn (`planTurnInPlace`, heading <= 185 deg/s) to
                        face away from the seat, stepping cleanly back to the seat front edge
                        (`planFootSteps`) with a brief natural pause by default or smooth
                        `overlap` (`0..1`) into lowering.
  3. Lower & Settle   — eccentric braking stand-to-sit (`poseStandToSit`, trunk lean 30–35 deg)
                        onto the seat front edge, settling into `planSitting()`'s base posture
                        while progressively pressing soft cushions (`pressSeat()`).
  4. Living Stay      — evaluates `planSitting()` during `stay` (supporting leg-crossing changes
                        and subtle weight shifts).
  5. Uncross & Prep   — ALWAYS calls `uncross()` so both feet plant flat on the floor and draw
                        back under the seat edge BEFORE hips lift.
  6. Rise             — forward trunk lean 35–40 deg (`poseSitStand`), clean hip lift with
                        viscoelastic cushion rebound, unfolding directly into step 1.
  7. Departure Walk   — collision-free walk (`planWalk`) to `to`.

Returns `{ ok: true, duration, phases, pose(t, out), seatPlan, pressSeat(t, opts), ... }`
or a structured refusal `{ ok: false, reason }` whenever the seat/figure/approach is blocked
or physically impossible. Zero pelvis jump > 2.0 mm across every phase boundary and bit-exact
Forward / Reverse / Shuffled seek parity.
"""
import math
from ..js import (Error, Float64Array, JsTypeError, Map, Obj, RangeError, at, default, div, fields, fixed, freeze_data,
    get, has, irange, iround, is_finite, is_object, length, merge, message, nil, put, remove_key, slice_of, take, text,
    truthy, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, lerpAngle, wrapAngle, DEG)
from ..kinematics.index import minJerk
from ..library.soft_press import prepareSoft
from .pose_schema import (createPoseBuffer, clonePoseInto, materializeSpineDistribution, GAZE_LETS_GO, GAZE_FADE)
from .figures import blendHandShape, clonePose, legJoints
from .clothing import restClothes
from .body_outline import createBodyOutline, armDepth, clearArms
from .foot_steps import planFootSteps, planTurnInPlace
from .motions import (planWalk, seatSpecOf, poseStandToSit, poseSitStand, poseTurnHeadGaze)
from .walk_manner import resolveWalkManner
# Import `sitting.js` before `sitting_legs.js` to match `characters/index.js` module init order.
from .sitting import SITTING_WAYS, planSitting, uncross
from .sitting_legs import normalizeSeat
from .seat_softness import isSoftSeat, pressSeat as pressSeatSoft
from .transitions import blendPoseSmart
from ..validation.body_gate import auditBodies

PI = math.pi
abs_ = abs
cos = math.cos
hypot = math.hypot
max_ = max
min_ = min
sin = math.sin

SEAT_VISIT_PHASES = freeze_data(["approach", "turn", "lower", "stay", "uncross", "rise", "depart"])

SEAT_VISIT_DEFAULTS = freeze_data(Obj(stay=4.5, overlap=0, pause=0.24, pace="usual", fps=60, sitTrunkLeanDeg=33,
    riseTrunkLeanDeg=38, standToSitSeconds=1.95, sitToStandSeconds=1.65, riseDepartOverlap=0.36,
    approachDistanceFallback=1.8, departDistanceFallback=1.6))

_box0 = T.Box3()
_box1 = T.Box3()
_m0 = T.Matrix4()
_m1 = T.Matrix4()
_m2 = T.Matrix4()
_outlineCache = Map()

def smooth5(u):
    c = 0 if u <= 0 else 1 if u >= 1 else u
    return c * c * c * (10 + c * (6 * c - 15))

def bodyOutlineFor(figure):
    out = _outlineCache.get(figure)
    if not out:
        out = createBodyOutline(figure)
        _outlineCache.set(figure, out)
    return out

# ── Coordinate & Geometry Helpers ────────────────────────────────────────────
def stageToPlaceXZ(root, wx, wz):
    dx = wx - root.x
    dz = wz - root.z
    cs = cos(root.yaw or 0)
    sn = sin(root.yaw or 0)
    return [dx * cs - dz * sn, dx * sn + dz * cs]

def placeToStageXZ(root, lx, lz):
    cs = cos(root.yaw or 0)
    sn = sin(root.yaw or 0)
    return [root.x + lx * cs + lz * sn, root.z - lx * sn + lz * cs]

def worldPelvisOf(pose):
    r = pose.root
    h = pose.hips or Obj()
    cs = cos(r.yaw or 0)
    sn = sin(r.yaw or 0)
    dx = h.dx or 0
    dy = h.dy or 0
    dz = h.dz or 0
    return [r.x + dx * cs + dz * sn, (r.y if truthy(r.y) else 0) + dy, r.z - dx * sn + dz * cs]

def reframePoseToRoot(pose, targetRoot, out):
    """Re-expresses `pose` in `targetRoot` `(x, y, z)` coordinates while preserving the EXACT world
    pelvis position, feet, hands, and orientation. Prevents `blendPoseSmart` channel stagger
    (`w.root` vs `w.hips`) from surging world pelvis when blending two poses that use different
    root origins (e.g., `planTurnInPlace` rooted at `standPoint` vs `poseStandToSit` rooted at `seat`).
    """
    clonePoseInto(out, pose)
    pel = worldPelvisOf(pose)
    yaw = pose.root.yaw or 0
    dxW = pel[0] - targetRoot.x
    dzW = pel[2] - targetRoot.z
    cs = cos(yaw)
    sn = sin(yaw)
    out.root.x = targetRoot.x
    out.root.y = targetRoot.y if truthy(targetRoot.y) else 0
    out.root.z = targetRoot.z
    out.hips.dx = dxW * cs - dzW * sn
    out.hips.dy = pel[1] - (targetRoot.y if truthy(targetRoot.y) else 0)
    out.hips.dz = dxW * sn + dzW * cs
    return out

def parseStagePoint(pt, floorY):
    if nil(pt):
        return None
    if isinstance(pt, list):
        if len(pt) == 2 and is_finite(pt[0]) and is_finite(pt[1]):
            return Obj(x=pt[0], y=floorY, z=pt[1], yaw=None)
        if len(pt) >= 3 and is_finite(pt[0]) and is_finite(pt[1]) and is_finite(pt[2]):
            return Obj(x=pt[0], y=pt[1], z=pt[2], yaw=None)
        return None
    if is_object(pt) and is_finite(get(pt, "x")) and is_finite(get(pt, "z")):
        return Obj(x=get(pt, "x"), y=get(pt, "y") if is_finite(get(pt, "y")) else floorY, z=get(pt, "z"), yaw=get(pt,
            "yaw") if is_finite(get(pt, "yaw")) else None)
    return None

def measureSeatPlaceBounds(figure, seat, placeRoot, norm):
    """Measures the full seat piece bounding box in place-local coordinates (`+Z` forward, `+X` left)."""
    minX = -(norm.half if truthy(norm.half) else 0.25)
    maxX = norm.half if truthy(norm.half) else 0.25
    minZ = default(norm.backZ, -0.25)
    maxZ = default(norm.front, 0.25)

    if get(seat, "isObject3D"):
        seat.updateWorldMatrix(True, True)
        stage = get(get(figure, "root"), "parent") or None
        stageW = stage.matrixWorld if stage else _m0.identity()
        worldToPlace = _m1.copy(stageW).multiply(_m2.makeRotationY(placeRoot.yaw or 0).setPosition(placeRoot.x,
            placeRoot.y if truthy(placeRoot.y) else 0, placeRoot.z)).invert()

        _box0.makeEmpty()
        def fn(o, *_):
            if not get(o, "isMesh") or not o.visible or not get(get(o.geometry, "attributes"), "position"):
                return
            if not o.geometry.boundingBox:
                o.geometry.computeBoundingBox()
            _box1.copy(o.geometry.boundingBox).applyMatrix4(_m0.multiplyMatrices(worldToPlace, o.matrixWorld))
            _box0.union(_box1)
        seat.traverse(fn)
        if not _box0.isEmpty():
            minX = min_(minX, _box0.min.x)
            maxX = max_(maxX, _box0.max.x)
            minZ = min_(minZ, _box0.min.z)
            maxZ = max_(maxZ, _box0.max.z)
    return Obj(minX=minX, maxX=maxX, minZ=minZ, maxZ=maxZ)

def pointInsideBox2D(x, z, box, padX, padZBack, padZFront):
    return x >= box.minX - padX and x <= box.maxX + padX and z >= box.minZ - padZBack and z <= box.maxZ + padZFront

def segmentIntersectsRect(ax, az, bx, bz, rMinX, rMaxX, rMinZ, rMaxZ):
    """Tests whether 2D segment `(ax, az) -> (bx, bz)` intersects an axis-aligned rectangle."""
    t0 = 0
    t1 = 1
    dx = bx - ax
    dz = bz - az
    checks = [[-dx, ax - rMinX], [dx, rMaxX - ax], [-dz, az - rMinZ], [dz, rMaxZ - az]]
    for i in range(4):
        p = checks[i][0]
        q = checks[i][1]
        if abs_(p) < 1e-12:
            if q < 0:
                return False
        else:
            r = div(q, p)
            if p < 0:
                if r > t1:
                    return False
                if r > t0:
                    t0 = r
            else:
                if r < t0:
                    return False
                if r < t1:
                    t1 = r
    return t0 <= t1

def parseObstacleBoxes(obstacles, figure, placeRoot):
    """Extracts place-local obstacle boxes from optional `opts.obstacles`."""
    if not isinstance(obstacles, list) or len(obstacles) == 0:
        return []
    stage = get(get(figure, "root"), "parent") or None
    stageW = stage.matrixWorld if stage else _m0.identity()
    worldToPlace = _m1.copy(stageW).multiply(_m2.makeRotationY(placeRoot.yaw or 0).setPosition(placeRoot.x,
        placeRoot.y if truthy(placeRoot.y) else 0, placeRoot.z)).invert()
    out = []
    for i in range(len(obstacles)):
        ob = at(obstacles, i)
        if not ob:
            continue
        if get(ob, "isObject3D"):
            ob.updateWorldMatrix(True, True)
            _box0.makeEmpty()
            def fn(o, *_):
                if not get(o, "isMesh") or not o.visible or not get(get(o.geometry, "attributes"), "position"):
                    return
                if not o.geometry.boundingBox:
                    o.geometry.computeBoundingBox()
                _box1.copy(o.geometry.boundingBox).applyMatrix4(_m0.multiplyMatrices(worldToPlace, o.matrixWorld))
                _box0.union(_box1)
            ob.traverse(fn)
            if not _box0.isEmpty():
                out.append(Obj(minX=_box0.min.x, maxX=_box0.max.x, minZ=_box0.min.z, maxZ=_box0.max.z))
        elif is_finite(ob.minX) and is_finite(ob.maxX) and is_finite(ob.minZ) and is_finite(ob.maxZ):
            corners = [stageToPlaceXZ(placeRoot, ob.minX, ob.minZ), stageToPlaceXZ(placeRoot, ob.maxX, ob.minZ),
                stageToPlaceXZ(placeRoot, ob.minX, ob.maxZ), stageToPlaceXZ(placeRoot, ob.maxX, ob.maxZ)]
            out.append(Obj(minX=min_(corners[0][0], corners[1][0], corners[2][0], corners[3][0]),
                maxX=max_(corners[0][0], corners[1][0], corners[2][0], corners[3][0]), minZ=min_(corners[0][1],
                corners[1][1], corners[2][1], corners[3][1]), maxZ=max_(corners[0][1], corners[1][1], corners[2][1],
                corners[3][1])))
    return out

def buildClearRoute(placeRoot, seatBounds, startL, endL, scale, build, opts=undefined):
    """Builds collision-free stage waypoints from `startL` to `endL` in place-local coordinates,
    routing generously around the seat's footprint, armrests, and front overhang.
    """
    depart, floorY = fields(opts, depart=False, floorY=0)
    personR = 0.29 * scale * max_(1, build)
    keepMinX = seatBounds.minX - personR - 0.16 * scale
    keepMaxX = seatBounds.maxX + personR + 0.16 * scale
    keepMinZ = seatBounds.minZ - personR - 0.16 * scale
    corridorZ = max_((startL[1] if depart else endL[1]) + 0.42 * scale, seatBounds.maxZ + personR + 0.28 * scale)
    anchorX = startL[0] if depart else endL[0]
    anchorZ = startL[1] if depart else endL[1]

    localPts = []
    def pushUnique(lx, lz):
        prev = at(localPts, len(localPts) - 1)
        if truthy(prev) and hypot(lx - prev[0], lz - prev[1]) < 0.08 * scale:
            return
        localPts.append([lx, lz])

    if not depart:
        pushUnique(startL[0], startL[1])
        directHitsSeat = segmentIntersectsRect(startL[0], startL[1], anchorX, anchorZ, seatBounds.minX - personR * 0.90,
            seatBounds.maxX + personR * 0.90, seatBounds.minZ - personR * 0.90, seatBounds.maxZ + 0.12 * scale)
        sideApproach = abs_(startL[0] - anchorX) > 0.30 * scale and startL[1] < corridorZ + 0.14 * scale

        if directHitsSeat or sideApproach or startL[1] < anchorZ + 0.08 * scale:
            goRight = startL[0] < anchorX
            sideX = min_(startL[0], keepMinX) if goRight else max_(startL[0], keepMaxX)
            if startL[1] < seatBounds.minZ - 0.05 * scale:
                pushUnique(sideX, min_(startL[1], keepMinZ))
                pushUnique(sideX, corridorZ)
            elif startL[1] < corridorZ - 0.06 * scale:
                # Choose one smooth detour waypoint that keeps both legs >= 0.65 m and avoids > 95 deg hairpins.
                midX = min_(lerp(startL[0], anchorX, 0.48), min_(anchorX - 0.55 * scale,
                    keepMinX + 0.08 * scale)) if goRight else max_(lerp(startL[0], anchorX, 0.48),
                    max_(anchorX + 0.55 * scale, keepMaxX - 0.08 * scale))
                detZ = max_(corridorZ, startL[1] + 0.35 * scale)
                if hypot(midX - startL[0], detZ - startL[1]) >= 0.60 * scale:
                    pushUnique(midX, detZ)
            elif directHitsSeat:
                pushUnique(lerp(startL[0], anchorX, 0.50), corridorZ)
        pushUnique(anchorX, anchorZ)
    else:
        pushUnique(anchorX, anchorZ)
        directHitsSeat = segmentIntersectsRect(anchorX, anchorZ, endL[0], endL[1], seatBounds.minX - personR * 0.90,
            seatBounds.maxX + personR * 0.90, seatBounds.minZ - personR * 0.90, seatBounds.maxZ + 0.12 * scale)
        needsLead = directHitsSeat or endL[1] < corridorZ + 0.05 * scale
        if needsLead:
            pushUnique(anchorX, corridorZ)
            if endL[1] < seatBounds.maxZ + personR * 0.70:
                goRight = endL[0] < anchorX
                sideX = min_(endL[0], keepMinX) if goRight else max_(endL[0], keepMaxX)
                pushUnique(sideX, corridorZ)
                if endL[1] < seatBounds.minZ:
                    pushUnique(sideX, min_(endL[1], keepMinZ))
        pushUnique(endL[0], endL[1])

    put(localPts, len(localPts) - 1, [endL[0], endL[1]])
    if len(localPts) == 1:
        localPts.append([endL[0], endL[1]])

    def fn(item):
        lx, lz = take(item, 2)
        sx, sz = take(placeToStageXZ(placeRoot, lx, lz), 2)
        return [sx, floorY, sz]
    return [fn(v) for v in localPts]

# ── Seated-Safe Pose Transition & Smooth Arm-Clearance Helpers ───────────────
def evalSeatedTransition(figure, poseA, poseB, u, out):
    uc = clamp(u, 0, 1)
    if uc <= 0:
        return clonePoseInto(out, poseA)
    if uc >= 1:
        return clonePoseInto(out, poseB)

    q = minJerk(uc)
    s = figure.dims.scale

    out.root.x = lerp(poseA.root.x if truthy(poseA.root.x) else 0, poseB.root.x if truthy(poseB.root.x) else 0, q)
    out.root.y = lerp(poseA.root.y if truthy(poseA.root.y) else 0, poseB.root.y if truthy(poseB.root.y) else 0, q)
    out.root.z = lerp(poseA.root.z if truthy(poseA.root.z) else 0, poseB.root.z if truthy(poseB.root.z) else 0, q)
    out.root.yaw = lerpAngle(poseA.root.yaw or 0, poseB.root.yaw or 0, q)

    hipShift = hypot((poseB.hips.dx or 0) - (poseA.hips.dx or 0), (poseB.hips.dz or 0) - (poseA.hips.dz or 0))
    scootLift = min_(0.014 * s, hipShift * 0.14) * sin(PI * q) if hipShift > 0.025 * s else 0
    out.hips.dx = lerp(poseA.hips.dx or 0, poseB.hips.dx or 0, q)
    out.hips.dy = lerp(poseA.hips.dy or 0, poseB.hips.dy or 0, q) + scootLift
    out.hips.dz = lerp(poseA.hips.dz or 0, poseB.hips.dz or 0, q)
    out.hips.pitch = lerpAngle(poseA.hips.pitch or 0, poseB.hips.pitch or 0, q)
    out.hips.yaw = lerpAngle(poseA.hips.yaw or 0, poseB.hips.yaw or 0, q)
    out.hips.roll = lerpAngle(poseA.hips.roll or 0, poseB.hips.roll or 0, q)

    out.spine.pitch = lerpAngle(get(poseA.spine, "pitch") or 0, get(poseB.spine, "pitch") or 0, q)
    out.spine.yaw = lerpAngle(get(poseA.spine, "yaw") or 0, get(poseB.spine, "yaw") or 0, q)
    out.spine.roll = lerpAngle(get(poseA.spine, "roll") or 0, get(poseB.spine, "roll") or 0, q)

    distA = materializeSpineDistribution(poseA)
    distB = materializeSpineDistribution(poseB)
    sd = out._pool.spineDistribution if out._pool else Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0,
        yaw=0, roll=0), cervical=Obj(pitch=0, yaw=0, roll=0))
    for seg in ["lumbar", "thoracic", "cervical"]:
        sd[seg].pitch = lerpAngle(distA[seg].pitch, distB[seg].pitch, q)
        sd[seg].yaw = lerpAngle(distA[seg].yaw, distB[seg].yaw, q)
        sd[seg].roll = lerpAngle(distA[seg].roll, distB[seg].roll, q)
    out.spineDistribution = sd

    out.head.pitch = lerpAngle(get(poseA.head, "pitch") or 0, get(poseB.head, "pitch") or 0, q)
    out.head.yaw = lerpAngle(get(poseA.head, "yaw") or 0, get(poseB.head, "yaw") or 0, q)
    out.head.roll = lerpAngle(get(poseA.head, "roll") or 0, get(poseB.head, "roll") or 0, q)
    out.chestLift = lerp(poseA.chestLift or 0, poseB.chestLift or 0, q)
    out.shoulderBreath = lerp(poseA.shoulderBreath or 0, poseB.shoulderBreath or 0, q)
    out.garmentLag = None
    out.wristLocked = bool(poseA.wristLocked and poseB.wristLocked)

    windows = [[0.06, 0.50], [0.28, 0.74]]
    for i in range(2):
        fa = poseA.feet[i]
        fb = poseB.feet[i]
        df = out.feet[i]
        dist = hypot(fb.pos[0] - fa.pos[0], fb.pos[1] - fa.pos[1], fb.pos[2] - fa.pos[2])
        dyaw = abs_(wrapAngle((fb.yaw or 0) - (fa.yaw or 0)))
        dpitch = abs_((fb.pitch or 0) - (fa.pitch or 0))

        if dist < 0.002 and dyaw < 0.015 and dpitch < 0.015 and not truthy(fa.anklePos) and not truthy(fb.anklePos):
            put(df.pos, 0, fa.pos[0])
            put(df.pos, 1, fa.pos[1])
            put(df.pos, 2, fa.pos[2])
            df.yaw = fa.yaw or 0
            df.pitch = fa.pitch or 0
            df.toeBend = fa.toeBend or 0
            df.planted = bool(fa.planted)
            df.rocker = default(fa.rocker, 2)
            df.anklePos = None
        elif truthy(fa.anklePos) or truthy(fb.anklePos):
            aA = fa.anklePos if truthy(fa.anklePos) else legJoints(figure, poseA, i).ankle
            aB = fb.anklePos if truthy(fb.anklePos) else legJoints(figure, poseB, i).ankle
            lift = min_(0.032 * s, max_(0.012 * s, dist * 0.45)) * sin(PI * q)
            put(df.pos, 0, lerp(fa.pos[0], fb.pos[0], q))
            put(df.pos, 1, lerp(fa.pos[1], fb.pos[1], q) + lift)
            put(df.pos, 2, lerp(fa.pos[2], fb.pos[2], q))
            df.yaw = lerpAngle(fa.yaw or 0, fb.yaw or 0, q)
            df.pitch = lerp(fa.pitch or 0, fb.pitch or 0, q)
            df.toeBend = lerp(fa.toeBend or 0, fb.toeBend or 0, q)
            df.planted = False
            df.rocker = 0
            dstA = out._pool.anklePos[i] if out._pool else [0, 0, 0]
            dstA[0] = lerp(aA[0], aB[0], q)
            dstA[1] = lerp(aA[1], aB[1], q) + lift
            dstA[2] = lerp(aA[2], aB[2], q)
            df.anklePos = dstA
        else:
            w0, w1 = take(windows[i], 2)
            if uc <= w0:
                put(df.pos, 0, fa.pos[0])
                put(df.pos, 1, fa.pos[1])
                put(df.pos, 2, fa.pos[2])
                df.yaw = fa.yaw or 0
                df.pitch = fa.pitch or 0
                df.toeBend = fa.toeBend or 0
                df.planted = True
                df.rocker = 2
                df.anklePos = None
            elif uc >= w1:
                put(df.pos, 0, fb.pos[0])
                put(df.pos, 1, fb.pos[1])
                put(df.pos, 2, fb.pos[2])
                df.yaw = fb.yaw or 0
                df.pitch = fb.pitch or 0
                df.toeBend = fb.toeBend or 0
                df.planted = True
                df.rocker = 2
                df.anklePos = None
            else:
                su = div(uc - w0, w1 - w0)
                sq = minJerk(su)
                lift = min_(0.028 * s, max_(0.010 * s, dist * 0.40)) * sin(PI * su)
                put(df.pos, 0, lerp(fa.pos[0], fb.pos[0], sq))
                put(df.pos, 1, lerp(fa.pos[1], fb.pos[1], sq) + lift)
                put(df.pos, 2, lerp(fa.pos[2], fb.pos[2], sq))
                df.yaw = lerpAngle(fa.yaw or 0, fb.yaw or 0, sq)
                df.pitch = lerp(fa.pitch or 0, fb.pitch or 0, sq)
                df.toeBend = lerp(fa.toeBend or 0, fb.toeBend or 0, sq)
                df.planted = False
                df.rocker = 0
                df.anklePos = None
        if has(df, "knee"):
            remove_key(df, "knee")
        if has(df, "quat"):
            remove_key(df, "quat")
        if has(df, "_ankleOff"):
            remove_key(df, "_ankleOff")

    for i in range(2):
        ha = poseA.hands[i]
        hb = poseB.hands[i]
        dh = out.hands[i]
        hDist = hypot(hb.pos[0] - ha.pos[0], hb.pos[1] - ha.pos[1], hb.pos[2] - ha.pos[2])
        hArc = min_(0.048 * s, hDist * 0.30) * sin(PI * q) if hDist > 0.04 * s else 0
        put(dh.pos, 0, lerp(ha.pos[0], hb.pos[0], q))
        put(dh.pos, 1, lerp(ha.pos[1], hb.pos[1], q) + hArc)
        put(dh.pos, 2, lerp(ha.pos[2], hb.pos[2], q))
        dh.swivel = lerp(default(ha.swivel, 0), default(hb.swivel, 0), q)
        dh.elbowCarry = lerp(default(ha.elbowCarry, 0), default(hb.elbowCarry, 0), q)
        dh.elbowSpread = lerp(default(ha.elbowSpread, 0), default(hb.elbowSpread, 0), q)
        dh.roll = lerpAngle(ha.roll or 0, hb.roll or 0, q)
        dh.hold = lerp(default(ha.hold, 0), default(hb.hold, 0), q)
        dh.floor = lerp(ha.floor, hb.floor, q) if not nil(ha.floor) and not nil(hb.floor) else default(ha.floor
            if nil(hb.floor) else hb.floor, None)
        dh.softZone = default(ha.softZone if nil(hb.softZone) else hb.softZone, None)
        dh.grip = None
        dh.shape = blendHandShape(ha.shape, hb.shape, q) if ha.shape or hb.shape else None

        if truthy(ha.quat) and truthy(hb.quat):
            qa = T.Quaternion(ha.quat[0], ha.quat[1], ha.quat[2], ha.quat[3]).normalize()
            qb = T.Quaternion(hb.quat[0], hb.quat[1], hb.quat[2], hb.quat[3]).normalize()
            if qa.dot(qb) < 0:
                qb.set(-qb.x, -qb.y, -qb.z, -qb.w)
            qa.slerp(qb, q)
            dstQ = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
            dstQ[0] = qa.x
            dstQ[1] = qa.y
            dstQ[2] = qa.z
            dstQ[3] = qa.w
            dh.quat = dstQ
        elif truthy(ha.quat) and not truthy(hb.quat):
            dstQ = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
            dstQ[0] = ha.quat[0]
            dstQ[1] = ha.quat[1]
            dstQ[2] = ha.quat[2]
            dstQ[3] = ha.quat[3]
            dh.quat = dstQ
            dh.hold = default(ha.hold, 1) * (1 - q)
        elif not truthy(ha.quat) and truthy(hb.quat):
            dstQ = out._pool.handQuat[i] if out._pool else [0, 0, 0, 1]
            dstQ[0] = hb.quat[0]
            dstQ[1] = hb.quat[1]
            dstQ[2] = hb.quat[2]
            dstQ[3] = hb.quat[3]
            dh.quat = dstQ
            dh.hold = default(hb.hold, 1) * q
        else:
            dh.quat = None
    return out

def sampleSmoothCurve(arr, u):
    """Evaluates smooth clamped Catmull-Rom interpolation on a uniform array over `[0, 1]`."""
    n = len(arr)
    if n <= 1:
        return at(arr, 0) or 0
    f = clamp(u, 0, 1) * (n - 1)
    i = min_(n - 2, math.floor(f))
    t = f - i
    p0 = at(arr, max_(0, i - 1))
    p1 = arr[i]
    p2 = at(arr, i + 1)
    p3 = at(arr, min_(n - 1, i + 2))
    m1 = 0 if i == 0 else 0.5 * (p2 - p0)
    m2 = 0 if i == n - 2 else 0.5 * (p3 - p1)
    t2 = t * t
    t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * p1 + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * p2 + (t3 - t2) * m2

def buildVisitArmClearance(figure, evalRaw, tStart, tEnd, seatYaw, norm=undefined):
    """Precomputes a smooth, zero-allocation body-outline arm-clearance correction curve over
    `[tStart, tEnd]` so dressed figures (including `armPosture: 'relaxed'` on multi-place sofas)
    keep both hands and forearms cleanly outside the trunk, thighs, and coat across lower, stay
    changes, uncross, and rise without per-frame solver jitter.
    """
    if norm is undefined:
        norm = None
    if not figure.garments or tEnd <= tStart + 1e-3:
        return None
    s = figure.dims.scale
    span = tEnd - tStart
    n = clamp(math.ceil(span / 0.05) + 1, 25, 220)
    sw = [Float64Array(n), Float64Array(n)]
    ox = [Float64Array(n), Float64Array(n)]
    oy = [Float64Array(n), Float64Array(n)]
    oz = [Float64Array(n), Float64Array(n)]
    cs = cos(seatYaw)
    sn = sin(seatYaw)
    hasArmSide = [bool(norm and is_finite(norm.armClearR) and norm.armClearR > -0.36),
        bool(norm and is_finite(norm.armClearL) and norm.armClearL < 0.36)]
    maxOutSide = [0.014 * s if at(hasArmSide, 0) else 0.055 * s, 0.014 * s if at(hasArmSide, 1) else 0.055 * s]
    anyTightArm = at(hasArmSide, 0) or at(hasArmSide, 1)

    outline = bodyOutlineFor(figure)
    saved = clonePose(figure.pose) if figure.pose else None
    lapHit = Obj(y=0, nx=0, ny=1, nz=0)
    anyActive = False

    def fn(*_):
        nonlocal anyActive
        for j in irange(n):
            u = div(j, n - 1)
            t = tStart + u * span
            p = clonePose(evalRaw(t))
            p0 = [slice_of(p.hands[0].pos), slice_of(p.hands[1].pos)]
            sw0 = [p.hands[0].swivel or 0, p.hands[1].swivel or 0]

            figure.applyPose(p)
            outline.update(None, Obj(unpressed=True))

            d0 = armDepth(figure, 0, Obj(outline=outline, includeHand=True, signed=True, from06=False, skipUpdate=True))
            d1 = armDepth(figure, 1, Obj(outline=outline, includeHand=True, signed=True, from06=False, skipUpdate=True))

            # Check hand-into-opposite-forearm and hand-to-hand clearance even when trunk depth is zero.
            crossArmFix = False
            if figure.proportions == "natural" and get(get(get(figure.state, "hands"), 0),
                    "elbow") and get(get(get(figure.state, "hands"), 1), "elbow"):
                for i in range(2):
                    other = 1 - i
                    hp = p.hands[i].pos
                    el = figure.state.hands[other].elbow
                    wr = figure.state.hands[other].wrist
                    fx = wr.x - el.x
                    fy = wr.y - el.y
                    fz = wr.z - el.z
                    fl2 = max_(1e-6, fx * fx + fy * fy + fz * fz)
                    proj = clamp(div((hp[0] - el.x) * fx + (hp[1] - el.y) * fy + (hp[2] - el.z) * fz, fl2), 0.15, 0.92)
                    cx = el.x + fx * proj
                    cy = el.y + fy * proj
                    cz = el.z + fz * proj
                    dist = hypot(hp[0] - cx, hp[1] - cy, hp[2] - cz)
                    minClear = 0.064 * s
                    if dist < minClear:
                        lift = minClear - dist + 0.005 * s
                        side = 1 if i else -1
                        p.hands[i].pos[1] += lift * 0.72
                        p.hands[i].pos[0] += side * lift * 0.55 * cs
                        p.hands[i].pos[2] -= side * lift * 0.55 * sn
                        crossArmFix = True
                        anyActive = True

            # Guard against hand-to-hand pinch (articulated fingertips reach ~6 cm past wrist center).
            h01Dist = hypot(p.hands[0].pos[0] - p.hands[1].pos[0], p.hands[0].pos[1] - p.hands[1].pos[1],
                p.hands[0].pos[2] - p.hands[1].pos[2])
            minHandGap = 0.138 * s * max_(1, figure.build or 1)
            if h01Dist < minHandGap and h01Dist > 1e-4:
                push = 0.5 * (minHandGap - h01Dist) + 0.005 * s
                for i in range(2):
                    side = 1 if i else -1
                    p.hands[i].pos[0] += side * push * cs
                    p.hands[i].pos[2] -= side * push * sn
                crossArmFix = True
                anyActive = True

            if d0 <= -0.008 * s and d1 <= -0.008 * s:
                if crossArmFix:
                    for i in range(2):
                        side = 1 if i else -1
                        dx = p.hands[i].pos[0] - p0[i][0]
                        dy = p.hands[i].pos[1] - p0[i][1]
                        dz = p.hands[i].pos[2] - p0[i][2]
                        sw[i][j] = (p.hands[i].swivel or 0) - sw0[i]
                        ox[i][j] = clamp(side * (dx * cs - dz * sn), 0, maxOutSide[i])
                        oy[i][j] = dy
                        oz[i][j] = dx * sn + dz * cs
                continue

            anyActive = True
            for i in range(2):
                dep = d0 if i == 0 else d1
                if dep <= -0.008 * s:
                    continue
                hp = p.hands[i].pos
                if outline.rayDownLap(hp[0], hp[1] + 0.18 * s, hp[2], lapHit):
                    minY = lapHit.y + 0.028 * s
                    if hp[1] < minY and minY - hp[1] < 0.12 * s:
                        hp[1] = minY

            clearArms(figure, p, Obj(hands=[0, 1], outline=outline, gap=0.016 * s, rounds=14,
                swivelWeight=0.08 if anyTightArm else 0.04, posWeights=[0.18, 0.45, 0.32] if anyTightArm else [0.30,
                0.38, 0.28], maxAbduction=38 if anyTightArm else 44, includeHand=True))

            figure.applyPose(p)
            outline.update(None, Obj(unpressed=True))
            for i in range(2):
                dep2 = armDepth(figure, i, Obj(outline=outline, includeHand=True, signed=True, from06=False,
                    skipUpdate=True))
                if dep2 > -0.004 * s:
                    side = 1 if i else -1
                    nudge = min_(0.040 * s, max_(0, dep2) + 0.012 * s)
                    latShare = 0.22 if at(hasArmSide, i) else 0.72
                    p.hands[i].swivel = (p.hands[i].swivel or 0) + min_(0.22, (max_(0, dep2) + 0.006 * s) * 10)
                    p.hands[i].pos[0] += side * nudge * latShare * cs + nudge * 0.72 * sn
                    p.hands[i].pos[1] += nudge * 0.65
                    p.hands[i].pos[2] += -side * nudge * latShare * sn + nudge * 0.72 * cs

            origHandDist = hypot(p0[0][0] - p0[1][0], p0[0][1] - p0[1][1], p0[0][2] - p0[1][2])
            origDy = p0[1][1] - p0[0][1]
            if origHandDist < 0.16 * s and abs_(origDy) > 0.025 * s:
                lower = 0 if origDy > 0 else 1
                upper = 1 - lower
                minTopY = p.hands[lower].pos[1] + abs_(origDy)
                if p.hands[upper].pos[1] < minTopY:
                    put(p.hands[upper].pos, 1, minTopY)
            newHandDist = hypot(p.hands[0].pos[0] - p.hands[1].pos[0], p.hands[0].pos[1] - p.hands[1].pos[1],
                p.hands[0].pos[2] - p.hands[1].pos[2])
            if origHandDist < 0.16 * s and newHandDist < origHandDist + 0.006 * s:
                for i in range(2):
                    side = 1 if i else -1
                    sep = (0.006 if at(hasArmSide, i) else 0.010) * s
                    p.hands[i].pos[0] += side * sep * cs
                    p.hands[i].pos[2] -= side * sep * sn

            for i in range(2):
                side = 1 if i else -1
                dx = p.hands[i].pos[0] - p0[i][0]
                dy = p.hands[i].pos[1] - p0[i][1]
                dz = p.hands[i].pos[2] - p0[i][2]
                sw[i][j] = (p.hands[i].swivel or 0) - sw0[i]
                ox[i][j] = clamp(side * (dx * cs - dz * sn), 0, maxOutSide[i])
                oy[i][j] = dy
                oz[i][j] = dx * sn + dz * cs
        if saved:
            figure.applyPose(saved)
            figure.root.updateMatrixWorld(True)
    restClothes(figure, fn)

    if not anyActive:
        return None

    # Envelope-preserving smoothing passes so arm clearance never spikes or violates hand/wrist rates.
    def smoothArr(arr, keepPeak):
        tmp = Float64Array(arr)
        for pass_ in range(3):
            for j in irange(1, n - 1):
                avg = 0.25 * at(tmp, j - 1) + 0.5 * tmp[j] + 0.25 * tmp[j + 1]
                tmp[j] = (max_(avg, arr[j]) if arr[j] >= 0 else min_(avg, arr[j])) if keepPeak else avg
        # Pin endpoints to 0 so transition into/out of [tStart, tEnd] has zero jump.
        tmp[0] = 0
        tmp[n - 1] = 0
        arr.set(tmp)

    for i in range(2):
        smoothArr(sw[i], True)
        smoothArr(ox[i], True)
        smoothArr(oy[i], True)
        smoothArr(oz[i], True)

    def apply(pose, t=undefined, *_):
        if t <= tStart or t >= tEnd:
            return pose
        u = div(t - tStart, span)
        edgeFade = smooth5(min_(u / 0.04, (1 - u) / 0.04))
        for i in range(2):
            side = 1 if i else -1
            dSw = sampleSmoothCurve(sw[i], u) * edgeFade
            dOut = sampleSmoothCurve(ox[i], u) * edgeFade
            dUp = sampleSmoothCurve(oy[i], u) * edgeFade
            dFwd = sampleSmoothCurve(oz[i], u) * edgeFade
            pose.hands[i].swivel = (pose.hands[i].swivel or 0) + dSw
            pose.hands[i].pos[0] += side * dOut * cs + dFwd * sn
            pose.hands[i].pos[1] += dUp
            pose.hands[i].pos[2] += -side * dOut * sn + dFwd * cs
        return pose
    return Obj(tStart=tStart, tEnd=tEnd, apply=apply)

def buildBackUpPlan(figure, turnEndPose, targetFeet, targetYaw, opts=undefined):
    """Plans a calm 2-step backward positioning walk from `turnEndPose` (at `turnZ`, already facing
    `seatYaw`) to `targetFeet` (at `standZ`, right in front of the seat edge) using `planFootSteps`
    with gentle `foot_steps.js` lead/settle constants (`0` `ROOT_ACCEL` violations!).
    """
    opts = default(opts, Obj())
    pace = opts.pace
    if pace is undefined:
        pace = 1
    s = figure.dims.scale
    d0 = hypot(targetFeet[0].pos[0] - turnEndPose.feet[0].pos[0], targetFeet[0].pos[2] - turnEndPose.feet[0].pos[2])
    d1 = hypot(targetFeet[1].pos[0] - turnEndPose.feet[1].pos[0], targetFeet[1].pos[2] - turnEndPose.feet[1].pos[2])
    maxD = max_(d0, d1)
    if maxD <= 0.006 * s:
        return None

    invPace = div(1, clamp(pace, 0.75, 1.25))
    lead = 0.30 * invPace
    settle = 0.35 * invPace
    pairs = max_(1, math.ceil(div(maxD, 0.28 * s)))
    first = (0.56 if pairs > 1 else 0.62) * invPace
    share = 0.18 * invPace
    second = (0.48 if pairs > 1 else 0.54) * invPace
    gap = 0.12 * invPace

    steps = []
    cursor = lead
    for p in irange(pairs):
        frac = div(p + 1, pairs)
        x0 = lerp(turnEndPose.feet[0].pos[0], targetFeet[0].pos[0], frac)
        z0 = lerp(turnEndPose.feet[0].pos[2], targetFeet[0].pos[2], frac)
        y0 = lerpAngle(turnEndPose.feet[0].yaw or targetYaw, default(targetFeet[0].yaw, targetYaw), frac)
        x1 = lerp(turnEndPose.feet[1].pos[0], targetFeet[1].pos[0], frac)
        z1 = lerp(turnEndPose.feet[1].pos[2], targetFeet[1].pos[2], frac)
        y1 = lerpAngle(turnEndPose.feet[1].yaw or targetYaw, default(targetFeet[1].yaw, targetYaw), frac)

        steps.extend([Obj(foot=0, at=cursor, take=first, x=x0, z=z0, yaw=y0, lift=0.022, ball=False), Obj(foot=1,
            at=cursor + first + share, take=second, x=x1, z=z1, yaw=y1, lift=0.018, ball=False)])
        cursor += first + share + second + gap

    return planFootSteps(figure, turnEndPose, steps, Obj(lead=lead, settle=settle, chestLead=0.10 * min_(1, invPace),
        headLead=0.22 * min_(1, invPace)))

def poseDiffMetrics(poseA, poseB):
    pA = worldPelvisOf(poseA)
    pB = worldPelvisOf(poseB)
    dPelvis = hypot(pA[0] - pB[0], pA[1] - pB[1], pA[2] - pB[2])
    dFoot = max_(hypot(poseA.feet[0].pos[0] - poseB.feet[0].pos[0], poseA.feet[0].pos[1] - poseB.feet[0].pos[1],
        poseA.feet[0].pos[2] - poseB.feet[0].pos[2]), hypot(poseA.feet[1].pos[0] - poseB.feet[1].pos[0],
        poseA.feet[1].pos[1] - poseB.feet[1].pos[1], poseA.feet[1].pos[2] - poseB.feet[1].pos[2]))
    dHand = max_(hypot(poseA.hands[0].pos[0] - poseB.hands[0].pos[0], poseA.hands[0].pos[1] - poseB.hands[0].pos[1],
        poseA.hands[0].pos[2] - poseB.hands[0].pos[2]), hypot(poseA.hands[1].pos[0] - poseB.hands[1].pos[0],
        poseA.hands[1].pos[1] - poseB.hands[1].pos[1], poseA.hands[1].pos[2] - poseB.hands[1].pos[2]))
    dSpine = abs_((get(poseA.spine, "pitch") or 0) - (get(poseB.spine, "pitch") or 0)) + abs_((get(poseA.spine,
        "yaw") or 0) - (get(poseB.spine, "yaw") or 0)) + abs_((get(poseA.hips, "pitch") or 0) - (get(poseB.hips,
        "pitch") or 0))
    return Obj(dPelvis=dPelvis, dFoot=dFoot, dHand=dHand, dSpine=dSpine)

# ── Main Planner (`planSeatVisit`) ───────────────────────────────────────────
def planSeatVisit(figure, seat, opts=undefined):
    """Plans a complete walk-to-seat, turn, sit, living stay, uncross, rise, and departure visit.

    @param {object} figure - NEngine figure created by `createFigure()`.
    @param {object} seat - Library seat `Object3D` (or seat descriptor).
    @param {object} [opts]
    @param {[number,number]|[number,number,number]|{x,y?,z,yaw?}} [opts.from] - Approach start point.
    @param {[number,number]|[number,number,number]|{x,y?,z,yaw?}} [opts.to] - Departure destination.
    @param {string} [opts.way='feet_down'] - Seated leg way (`'feet_down'`, `'crossed_knee'`, etc.).
    @param {'right'|'left'} [opts.side] - Leading leg side for asymmetric ways.
    @param {number} [opts.stay=4.5] - Seated dwell duration in seconds.
    @param {number} [opts.overlap=0] - Turn-into-lowering overlap in `[0, 1]` (0 = finish turn + brief pause).
    @param {object} [opts.manner] - Walk manner `{ seed, age, energy }` passed to `planWalk()`.
    @param {Array|false} [opts.changes] - Explicit sitting changes passed to `planSitting()`.
    @param {object|string} [opts.posture] - Optional posture/form or `{ way, side, hands, form, occasion }`.
    @param {number} [opts.placeIndex=0] - Seat place index on multi-sitter sofas/benches.
    @param {number} [opts.fps=60] - Timeline sampling rate for walk planning.
    @param {Array} [opts.obstacles] - Optional additional obstacle boxes / Object3Ds to check.
    @returns {object} Seek-safe visit plan `{ ok: true, duration, phases, pose(t, out), seatPlan, pressSeat(t, opts), ... }`
                      or structured refusal `{ ok: false, reason }`.
    """
    if opts is undefined:
        opts = Obj()
    if not get(figure, "root") or not isinstance(figure.legs, list):
        return freeze_data(Obj(ok=False, reason="Invalid figure: expected a figure created by createFigure()."))
    if not seat or not is_object(seat):
        return freeze_data(Obj(ok=False, reason="Invalid seat: expected a seat Object3D or seat descriptor."))

    postureOpt = Obj(way=get(opts, "posture")) if isinstance(get(opts, "posture"), str) else get(opts,
        "posture") if get(opts, "posture") and is_object(get(opts, "posture")) else Obj()

    stayRaw = SEAT_VISIT_DEFAULTS.stay if nil(get(opts, "stay")) else get(opts, "stay")
    overlapRaw = SEAT_VISIT_DEFAULTS.overlap if nil(get(opts, "overlap")) else get(opts, "overlap")
    fps = SEAT_VISIT_DEFAULTS.fps if nil(get(opts, "fps")) else get(opts, "fps")

    if not is_finite(stayRaw) or stayRaw < 0:
        raise RangeError(f"planSeatVisit: stay must be a finite non-negative number (got {text(stayRaw)})")
    if not is_finite(overlapRaw) or overlapRaw < 0 or overlapRaw > 1:
        raise RangeError(f"planSeatVisit: overlap must be in [0, 1] (got {text(overlapRaw)})")
    if not is_finite(fps) or fps <= 0:
        raise RangeError(f"planSeatVisit: fps must be positive (got {text(fps)})")

    placeIndexRaw = default(get(opts, "placeIndex"), 0)
    places = seat.userData.anchors.places if isinstance(get(get(seat.userData, "anchors"), "places"), list) else None
    placeIndex = clamp(math.floor(placeIndexRaw), 0, length(places) - 1) if not nil(places) and length(places) else 0
    place = places[placeIndex] if not nil(places) and length(places) else seat
    table = default(get(opts, "table"), None)

    if get(seat, "isObject3D"):
        # If a soft seat was previously indented by an earlier evaluation, restore both its exact
        # unpressed rest geometry AND `figure.seats`'s synced cloth height grid before planning.
        if isSoftSeat(seat):
            pressSeatSoft(None, seat, 0, Obj(figure=figure))
        seat.updateWorldMatrix(True, True)

    # Measure seat geometry on its fast base mesh (before optional cushion refinement!).
    norm = undefined
    try:
        norm = normalizeSeat(figure, seat, Obj(placeIndex=placeIndex, table=table))
    except Error as err:
        return freeze_data(Obj(ok=False, reason=f"Cannot measure seat geometry: {text(message(err))}"))

    if norm.floorOnly or norm.legless or norm.top <= 0.14:
        return freeze_data(Obj(ok=False,
            reason=f"Seat top ({fixed(norm.top, 3)} m) is a floor/legless seat; floor seating is outside standing seat-visit transfers."))

    s = figure.dims.scale
    b = figure.build or 1
    maxStandSitHeight = 0.62 * s
    if norm.top > maxStandSitHeight:
        return freeze_data(Obj(ok=False,
            reason=f"Seat top ({fixed(norm.top, 3)} m) is too high for a floor-planted sit-down and rise for a {fixed(figure.dims.height, 2)} m figure (max {fixed(maxStandSitHeight, 2)} m)."))

    placeRoot = norm.root
    floorY = default(placeRoot.y, 0)
    seatYaw = default(placeRoot.yaw, 0)
    seed = default(get(get(opts, "manner"), "seed") if nil(get(opts, "seed")) else get(opts, "seed"), 0)
    requestedWay = default(postureOpt.way if nil(get(opts, "way")) else get(opts, "way"), None)
    requestedSide = default(postureOpt.side if nil(get(opts, "side")) else get(opts, "side"), None)
    requestedHands = default(postureOpt.hands if nil(get(opts, "hands")) else get(opts, "hands"), None)
    form = default(postureOpt.form if nil(get(opts, "form")) else get(opts, "form"), None)
    occasion = default(postureOpt.occasion if nil(get(opts, "occasion")) else get(opts, "occasion"), None)

    # 1. Plan living stay (`planSitting`) & automatic `uncross()` in ONE pass (reusing `norm`!).
    wantsCrossedStart = bool(requestedWay and requestedWay != "feet_down" and get(at(SITTING_WAYS, requestedWay),
        "crossed"))
    stayChanges = default(get(opts, "changes"), None)
    initialWay = "feet_down" if wantsCrossedStart else default(requestedWay, "feet_down")

    if wantsCrossedStart:
        enterChange = Obj(at=0.35, to=merge(Obj(way=requestedWay), Obj(side=requestedSide) if requestedSide else Obj(),
            Obj(hands=requestedHands) if requestedHands else Obj()))
        if isinstance(stayChanges, list):
            stayChanges = [enterChange, *[merge(ch, at=max_(2.1, default(ch.at, 0) + 1.8)) for ch in stayChanges]]
        elif stayChanges is not False:
            stayChanges = [enterChange]

    stayDur = stayRaw
    if wantsCrossedStart and stayDur > 0 and stayDur < 2.2:
        stayDur = 2.2

    seatPlan = undefined
    try:
        seatPlan = planSitting(figure, Obj(seat=norm, placeIndex=placeIndex, table=table, way=initialWay,
            side=requestedSide, hands=None if wantsCrossedStart else requestedHands, seed=seed, form=form,
            occasion=occasion, duration=stayDur, changes=stayChanges, weightShifts=default(get(opts, "weightShifts"),
            stayDur >= 2.0), dwell=default(get(opts, "dwell"), None)))
    except Error as err:
        return freeze_data(Obj(ok=False, reason=f"Cannot plan seated stay: {text(message(err))}"))

    # If the caller explicitly asked for a crossed `way` and `planSitting` silently skipped it because
    # it didn't fit on this seat for this person, refuse clearly instead of ignoring the request!
    if wantsCrossedStart and not any(get(ch.to, "way") == requestedWay for ch in seatPlan.changes):
        return freeze_data(Obj(ok=False,
            reason=f"Requested sitting way \"{text(requestedWay)}\" does not fit cleanly on this seat for this figure."))

    # ALWAYS call `uncross()` before rising so both feet are guaranteed planted flat on the floor!
    uncrossedPlan = undefined
    try:
        uncrossedPlan = uncross(seatPlan, stayDur, merge(Obj(way="feet_down", side=seatPlan.side), Obj(take=get(opts,
            "uncrossTake")) if not nil(get(opts, "uncrossTake")) else Obj()))
    except Error as err:
        return freeze_data(Obj(ok=False,
            reason=f"Cannot uncross to grounded feet_down before rising: {text(message(err))}"))

    uncrossTake = max_(0, uncrossedPlan.readyAt - stayDur)
    uncrossEndPose = clonePose(uncrossedPlan.pose(uncrossedPlan.readyAt))

    for i in range(2):
        f = uncrossEndPose.feet[i]
        if not f.planted or f.pos[1] > floorY + 0.015:
            return freeze_data(Obj(ok=False,
                reason=f"Seat does not allow both feet to plant flat on the floor before rising (foot {i} y={fixed(f.pos[1], 3)} m)."))

    # 2. Build stand-to-sit (`poseStandToSit`) & sit-to-stand (`poseSitStand`) endpoints
    # using the exact `place` anchor so pelvis and feet align to sub-millimeter precision.
    spec = seatSpecOf(figure, place) if get(seat, "isObject3D") else Obj(x=placeRoot.x, y=floorY + norm.top,
        z=placeRoot.z, yaw=seatYaw, floorY=floorY)

    sitLean = clamp(SEAT_VISIT_DEFAULTS.sitTrunkLeanDeg * DEG if nil(get(opts, "sitTrunkLean")) else get(opts,
        "sitTrunkLean"), 30 * DEG, 35 * DEG)
    riseLean = clamp(SEAT_VISIT_DEFAULTS.riseTrunkLeanDeg * DEG if nil(get(opts, "riseTrunkLean")) else get(opts,
        "riseTrunkLean"), 35 * DEG, 40 * DEG)

    # Pre-warm arm-clearance caches once during planning so frame evaluation is pure and fast.
    s2s0 = poseStandToSit(figure, Obj(seat=spec, u=0, peakTrunkLean=sitLean))
    poseStandToSit(figure, Obj(seat=spec, u=0.5, peakTrunkLean=sitLean))
    s2s1 = poseStandToSit(figure, Obj(seat=spec, u=1, peakTrunkLean=sitLean))

    rise0 = poseSitStand(figure, Obj(seat=spec, u=0, direction="stand", peakTrunkLean=riseLean))
    poseSitStand(figure, Obj(seat=spec, u=0.5, direction="stand", peakTrunkLean=riseLean))
    rise1Raw = poseSitStand(figure, Obj(seat=spec, u=1, direction="stand", peakTrunkLean=riseLean))

    seatBounds = measureSeatPlaceBounds(figure, seat, placeRoot, norm)
    for i in range(2):
        f = rise0.feet[i]
        if not f.planted or f.pos[1] > floorY + 0.015:
            return freeze_data(Obj(ok=False,
                reason=f"Cannot plant both feet flat for rise on this seat (foot {i} y={fixed(f.pos[1], 3)} m)."))

    # Exact world standing position right in front of the seat (`s2s0` pelvis XZ = `s2s0` foot midpoint).
    standPelvis = worldPelvisOf(s2s0)
    rise1Pelvis = worldPelvisOf(rise1Raw)
    riseCarryX = standPelvis[0] - rise1Pelvis[0]
    riseCarryZ = standPelvis[2] - rise1Pelvis[2]
    standL = stageToPlaceXZ(placeRoot, standPelvis[0], standPelvis[2])

    panFrontZ = seatBounds.maxZ if nil(norm.front) else norm.front
    if standL[1] < panFrontZ - 0.02 * s:
        return freeze_data(Obj(ok=False,
            reason=f"Standing perch ({fixed(standL[1], 3)} m) is blocked by the seat front edge ({fixed(panFrontZ, 3)} m)."))

    # Clear turn spot well in front of the seat front edge so toes/shins never sweep into the seat
    # deck, cushion, or flared front legs while approaching or turning! After turning to face
    # `seatYaw`, the figure steps calmly backward to `standL` until calves feel the seat front edge.
    turnZ = max_(standL[1], max_(panFrontZ, seatBounds.maxZ) + 0.30 * s)
    turnL = [standL[0], turnZ]
    turnStageX, turnStageZ = take(placeToStageXZ(placeRoot, turnL[0], turnL[1]), 2)

    # 3. Parse & validate approach (`from`) and departure (`to`) points + obstacles.
    defaultFromXZ = placeToStageXZ(placeRoot, 0, max_(turnZ + SEAT_VISIT_DEFAULTS.approachDistanceFallback,
        seatBounds.maxZ + 2.0))
    defaultToXZ = placeToStageXZ(placeRoot, 0, max_(standL[1] + SEAT_VISIT_DEFAULTS.departDistanceFallback,
        seatBounds.maxZ + 1.8))

    fromPt = parseStagePoint(get(opts, "from"), floorY) if not nil(get(opts, "from")) else Obj(x=defaultFromXZ[0],
        y=floorY, z=defaultFromXZ[1], yaw=None)
    toPt = parseStagePoint(get(opts, "to"), floorY) if not nil(get(opts, "to")) else Obj(x=defaultToXZ[0], y=floorY,
        z=defaultToXZ[1], yaw=None)

    if not nil(get(opts, "from")) and not fromPt:
        return freeze_data(Obj(ok=False, reason="Invalid `from` point: expected [x, z], [x, y, z], or { x, z }."))
    if not nil(get(opts, "to")) and not toPt:
        return freeze_data(Obj(ok=False, reason="Invalid `to` point: expected [x, z], [x, y, z], or { x, z }."))

    fromL = stageToPlaceXZ(placeRoot, fromPt.x, fromPt.z)
    toL = stageToPlaceXZ(placeRoot, toPt.x, toPt.z)
    blockPadX = 0.20 * s * max_(1, b)
    blockPadBack = 0.20 * s * max_(1, b)
    blockPadFront = 0.08 * s

    if pointInsideBox2D(fromL[0], fromL[1], seatBounds, blockPadX, blockPadBack, blockPadFront):
        return freeze_data(Obj(ok=False,
            reason="Approach start point `from` is blocked by or overlaps the seat footprint."))
    if pointInsideBox2D(toL[0], toL[1], seatBounds, blockPadX, blockPadBack, blockPadFront):
        return freeze_data(Obj(ok=False,
            reason="Departure destination `to` is blocked by or overlaps the seat footprint."))

    obstacles = parseObstacleBoxes(get(opts, "obstacles"), figure, placeRoot)
    obsPad = 0.24 * s * max_(1, b)
    for i in range(len(obstacles)):
        ob = obstacles[i]
        if pointInsideBox2D(standL[0], standL[1], ob, obsPad, obsPad, obsPad) or pointInsideBox2D(turnL[0], turnL[1],
                ob, obsPad, obsPad, obsPad):
            return freeze_data(Obj(ok=False,
                reason="Standing/turning space in front of the seat is blocked by an obstacle."))
        if pointInsideBox2D(fromL[0], fromL[1], ob, obsPad, obsPad, obsPad):
            return freeze_data(Obj(ok=False, reason="Approach start point `from` is blocked by an obstacle."))
        if pointInsideBox2D(toL[0], toL[1], ob, obsPad, obsPad, obsPad):
            return freeze_data(Obj(ok=False, reason="Departure destination `to` is blocked by an obstacle."))

    # 4. Plan Approach Walk (`planWalk`) to `turnL`.
    manner = default(get(opts, "manner"), None)
    walkProfile = resolveWalkManner(manner)
    pace = SEAT_VISIT_DEFAULTS.pace if nil(get(opts, "pace")) else get(opts, "pace")
    approachDist = hypot(fromPt.x - turnStageX, fromPt.z - turnStageZ)

    approachPlan = None
    approachDur = 0
    walkEndPose = undefined

    if approachDist >= 0.22 * s:
        approachWaypoints = buildClearRoute(placeRoot, seatBounds, fromL, turnL, s, b, Obj(depart=False, floorY=floorY))
        for oi in range(len(obstacles)):
            ob = obstacles[oi]
            for wi in range(len(approachWaypoints) - 1):
                aL = stageToPlaceXZ(placeRoot, approachWaypoints[wi][0], approachWaypoints[wi][2])
                bL = stageToPlaceXZ(placeRoot, approachWaypoints[wi + 1][0], approachWaypoints[wi + 1][2])
                if segmentIntersectsRect(aL[0], aL[1], bL[0], bL[1], ob.minX - obsPad * 0.7, ob.maxX + obsPad * 0.7,
                        ob.minZ - obsPad * 0.7, ob.maxZ + obsPad * 0.7):
                    return freeze_data(Obj(ok=False, reason="Approach path to the seat is blocked by an obstacle."))

        try:
            approachPlan = planWalk(figure, Obj(waypoints=approachWaypoints, startFrame=0, startYaw=fromPt.yaw,
                pace=pace, fps=fps, manner=manner))
        except Error as err:
            return freeze_data(Obj(ok=False, reason=f"Cannot plan approach walk: {text(message(err))}"))
        approachDur = div(approachPlan.endFrame - approachPlan.startFrame, fps)
        walkEndPose = clonePose(approachPlan.pose(approachPlan.endFrame))
    else:
        initYaw = wrapAngle(seatYaw + PI) if nil(fromPt.yaw) else fromPt.yaw
        walkEndPose = figure.restPose(Obj(x=turnStageX, y=floorY, z=turnStageZ, yaw=initYaw))

    # 5. Plan Calm In-Place Turn (`planTurnInPlace` directly -> 0 `ROOT_ACCEL` violations!)
    # followed by a natural step-back (`planFootSteps`) from `turnZ` to `standZ` onto `s2s0.feet`.
    turnPace = walkProfile.turnPaceScale * default(get(opts, "turnPace"), 1)
    deltaYaw = wrapAngle(seatYaw - (walkEndPose.root.yaw or 0))
    pureTurnPlan = undefined
    try:
        pureTurnPlan = planTurnInPlace(figure, walkEndPose, deltaYaw if abs_(deltaYaw) > 1.5 * DEG else 0,
            Obj(pace=turnPace))
    except Error as err:
        return freeze_data(Obj(ok=False, reason=f"Cannot plan turn in front of seat: {text(message(err))}"))
    pureTurnDur = pureTurnPlan.duration
    afterTurnPose = clonePose(pureTurnPlan.pose(pureTurnDur))

    backUpPlan = None
    backUpDur = 0
    try:
        backUpPlan = buildBackUpPlan(figure, afterTurnPose, s2s0.feet, seatYaw, Obj(pace=turnPace))
        if backUpPlan:
            backUpDur = backUpPlan.duration
    except Error as err:
        return freeze_data(Obj(ok=False, reason=f"Cannot step back cleanly to seat edge: {text(message(err))}"))

    turnTotalDur = pureTurnDur + backUpDur
    turnEndPose = clonePose(backUpPlan.pose(backUpDur)) if backUpPlan else afterTurnPose

    # 6. Compute Lowering, Settling, Stay, Uncross, Rise-Prep, Rise, and Departure Timings.
    tempo = clamp(default(walkProfile.speedScale, 1), 0.78, 1.18)
    statureScale = max_(1, s)
    standToSitDur = max_(1.72 * statureScale, div(SEAT_VISIT_DEFAULTS.standToSitSeconds if nil(get(opts,
        "standToSitSeconds")) else get(opts, "standToSitSeconds"), tempo))
    sitToStandDur = max_(1.62 * max_(1, s * 1.03), div(SEAT_VISIT_DEFAULTS.sitToStandSeconds if nil(get(opts,
        "sitToStandSeconds")) else get(opts, "sitToStandSeconds"), tempo))

    stayStartPose = clonePose(seatPlan.pose(0))
    lowerSettleDiff = poseDiffMetrics(s2s1, stayStartPose)
    lowerSettleDur = clamp(0.54 + lowerSettleDiff.dPelvis * 3.4 + lowerSettleDiff.dFoot * 2.2 + lowerSettleDiff.dHand
        * 1.1, 0.54,
        1.05) if lowerSettleDiff.dPelvis > 0.003 or lowerSettleDiff.dFoot > 0.003 or lowerSettleDiff.dHand > 0.015 or lowerSettleDiff.dSpine > 0.03 else 0

    prepRiseDiff = poseDiffMetrics(uncrossEndPose, rise0)
    prepRiseDur = clamp(0.54 + prepRiseDiff.dPelvis * 3.4 + prepRiseDiff.dFoot * 2.2 + prepRiseDiff.dHand * 1.1, 0.54,
        1.05) if prepRiseDiff.dPelvis > 0.003 or prepRiseDiff.dFoot > 0.003 or prepRiseDiff.dHand > 0.015 or prepRiseDiff.dSpine > 0.03 else 0

    basePause = div(SEAT_VISIT_DEFAULTS.pause, tempo) if nil(get(opts, "pause")) else get(opts, "pause")
    # When `overlap > 0`, lowering overlaps directly into the tail of `turn` (no pause in between),
    # guaranteeing `actualOverlap === tTurnEnd - tLowerStart` so `blendU` runs smoothly 0 -> 1.
    maxSafeOverlap = min_(0.32 * turnTotalDur, 0.26 * standToSitDur, 0.44) if turnTotalDur > 0.35 else 0
    turnPauseDur = 0 if overlapRaw > 0 else basePause
    turnLowerOverlap = clamp(overlapRaw * maxSafeOverlap, min_(0.22, maxSafeOverlap),
        maxSafeOverlap) if overlapRaw > 0 else 0

    # Plan Departure Walk (`planWalk`) starting at `standPelvis` with `startYaw: seatYaw`.
    departDist = hypot(toPt.x - standPelvis[0], toPt.z - standPelvis[2])
    departPlan = None
    departDur = 0

    if departDist >= 0.22 * s:
        departWaypoints = buildClearRoute(placeRoot, seatBounds, standL, toL, s, b, Obj(depart=True, floorY=floorY))
        for oi in range(len(obstacles)):
            ob = obstacles[oi]
            for wi in range(len(departWaypoints) - 1):
                aL = stageToPlaceXZ(placeRoot, departWaypoints[wi][0], departWaypoints[wi][2])
                bL = stageToPlaceXZ(placeRoot, departWaypoints[wi + 1][0], departWaypoints[wi + 1][2])
                if segmentIntersectsRect(aL[0], aL[1], bL[0], bL[1], ob.minX - obsPad * 0.7, ob.maxX + obsPad * 0.7,
                        ob.minZ - obsPad * 0.7, ob.maxZ + obsPad * 0.7):
                    return freeze_data(Obj(ok=False, reason="Departure path from the seat is blocked by an obstacle."))
        try:
            departPlan = planWalk(figure, Obj(waypoints=departWaypoints, startFrame=0, startYaw=seatYaw,
                endYaw=toPt.yaw, pace=pace, fps=fps, manner=manner))
        except Error as err:
            return freeze_data(Obj(ok=False, reason=f"Cannot plan departure walk: {text(message(err))}"))
        departDur = div(departPlan.endFrame - departPlan.startFrame, fps)

    # Timeline assembly (exact monotonic timestamps).
    tApproachStart = 0
    tApproachEnd = approachDur
    tTurnStart = tApproachEnd
    tTurnEnd = tTurnStart + turnTotalDur
    tLowerStart = max_(tTurnStart, tTurnEnd + turnPauseDur - turnLowerOverlap)
    actualTurnOverlap = max_(0, tTurnEnd - tLowerStart)
    tStandToSitEnd = tLowerStart + standToSitDur
    tLowerEnd = tStandToSitEnd + lowerSettleDur
    tStayStart = tLowerEnd
    tStayEnd = tStayStart + stayDur
    tUncrossStart = tStayEnd
    tUncrossDone = tUncrossStart + uncrossTake
    tUncrossEnd = tUncrossDone + prepRiseDur
    tRiseStart = tUncrossEnd
    tRiseEnd = tRiseStart + sitToStandDur

    riseDepartBlend = min_(div(SEAT_VISIT_DEFAULTS.riseDepartOverlap, tempo), 0.24 * sitToStandDur,
        0.28 * departDur) if departPlan else 0
    tDepartStart = tRiseEnd - riseDepartBlend
    tDepartEnd = tDepartStart + departDur
    totalDuration = tDepartEnd

    # Precompute gentle hand relaxation offsets so `planWalk`'s wide lateral clearance relaxes
    # smoothly over the turn/backup into `s2s0` and eases back out over the tail of `rise` into
    # `departPlan` (zero `HAND_ACCEL` or `ARM_JUMP` spikes at the standing seams!).
    turnHandRelaxWin = min_(0.65, max_(0.28, turnTotalDur * 0.35)) + turnPauseDur
    turnHandTarget = [slice_of(s2s0.hands[0].pos), slice_of(s2s0.hands[1].pos)]
    turnHandTargetSw = [s2s0.hands[0].swivel or 0, s2s0.hands[1].swivel or 0]
    departStartPose = clonePose(departPlan.pose(departPlan.startFrame)) if departPlan else None

    # Cushion loading begins as lowering starts (`syncDepth: 'auto'` keeps dent = 0 mm until
    # buttocks contact the cushion top, then tracks immersion smoothly to full depth).
    # During rising, plush foam holds its compressed bowl until hips & coat tail clear the
    # cushion surface (~52% of `poseSitStand`), then plays pure viscoelastic rebound (`depthLeft()`).
    isLongCoat = figure.coat == "overcoat" or figure.coat == "frockCoat" or figure.coat == "longRobe" or figure.coat == "wrappedRobe"
    sitAt = tLowerStart
    seatOffAt = tRiseStart + 0.35 * sitToStandDur
    riseAt = tRiseStart + (0.74 if isLongCoat else 0.52) * sitToStandDur

    phases = freeze_data([freeze_data(Obj(name="approach", start=tApproachStart, end=tApproachEnd,
        duration=approachDur)), freeze_data(Obj(name="turn", start=tTurnStart, end=tTurnEnd, duration=turnTotalDur,
        turnDur=pureTurnDur, backUpDur=backUpDur, pause=turnPauseDur, overlap=turnLowerOverlap)),
        freeze_data(Obj(name="lower", start=tLowerStart, end=tLowerEnd, duration=tLowerEnd - tLowerStart,
        standToSitDur=standToSitDur, settleDur=lowerSettleDur)), freeze_data(Obj(name="stay", start=tStayStart,
        end=tStayEnd, duration=stayDur)), freeze_data(Obj(name="uncross", start=tUncrossStart, end=tUncrossEnd,
        duration=tUncrossEnd - tUncrossStart, uncrossDur=uncrossTake, prepRiseDur=prepRiseDur)),
        freeze_data(Obj(name="rise", start=tRiseStart, end=tRiseEnd, duration=sitToStandDur, seatOffAt=seatOffAt,
        cushionReleaseAt=riseAt, departOverlap=riseDepartBlend)), freeze_data(Obj(name="depart", start=tDepartStart,
        end=tDepartEnd, duration=departDur))])

    gazeTarget = [spec.x, spec.y + 0.04 * s, spec.z]
    seatedLiftoffPose = clonePose(rise0)

    # Private reusable scratch buffers for zero-GC pure evaluation.
    _bufA = createPoseBuffer()
    _bufB = createPoseBuffer()
    _bufC = createPoseBuffer()
    _bufOut = createPoseBuffer()

    def evalTurnStageAt(turnT):
        if turnT <= pureTurnDur or not backUpPlan:
            return pureTurnPlan.pose(clamp(turnT, 0, pureTurnDur))
        return backUpPlan.pose(clamp(turnT - pureTurnDur, 0, backUpDur))

    def evalStandToSitAt(u):
        return poseStandToSit(figure, Obj(seat=spec, u=clamp(u, 0, 1), peakTrunkLean=sitLean))

    def evalRiseAt(u):
        uc = clamp(u, 0, 1)
        p = poseSitStand(figure, Obj(seat=spec, u=uc, direction="stand", peakTrunkLean=riseLean))
        if uc > 0.65 and (abs_(riseCarryX) > 1e-6 or abs_(riseCarryZ) > 1e-6):
            carry = minJerk((uc - 0.65) / 0.35)
            cs = cos(p.root.yaw or 0)
            sn = sin(p.root.yaw or 0)
            dLocX = riseCarryX * cs - riseCarryZ * sn
            dLocZ = riseCarryX * sn + riseCarryZ * cs
            p.hips.dx = (p.hips.dx or 0) + dLocX * carry
            p.hips.dz = (p.hips.dz or 0) + dLocZ * carry
        return p

    def applyApproachGaze(rawPose, weight):
        if weight <= 1e-4:
            return rawPose
        pel = worldPelvisOf(rawPose)
        heading = (rawPose.root.yaw or 0) + (get(rawPose.hips, "yaw") or 0)
        toSeatYaw = math.atan2(gazeTarget[0] - pel[0], gazeTarget[2] - pel[2])
        rel = abs_(wrapAngle(toSeatYaw - heading))
        vis = 1 - smooth5(div(rel - (GAZE_LETS_GO - 18 * DEG), GAZE_FADE))
        w = weight * vis
        if w <= 1e-4:
            return rawPose
        return poseTurnHeadGaze(figure, rawPose, Obj(target=gazeTarget, weight=w, maxYaw=0.62, maxPitch=0.32,
            thoraxShare=0.20))

    def evalRawPose(t=undefined, out=None):
        if t is undefined:
            t = 0
        tv = clamp(t, 0, totalDuration) if is_finite(t) else 0
        dst = out or createPoseBuffer()

        # 1. Approach Walk + Glance toward seat
        if approachPlan and tv < tApproachEnd:
            frame = (tv - tApproachStart) * fps
            raw = approachPlan.pose(frame)
            uApp = clamp(tv / approachDur, 0, 1) if approachDur > 1e-6 else 1
            gazeW = 0.85 * smooth5((uApp - 0.12) / 0.28) * (1 - smooth5((uApp - 0.86) / 0.14))
            return clonePoseInto(dst, applyApproachGaze(raw, gazeW))

        # 2. Turn + Back-In (plus optional overlap into lowering)
        if tv < tTurnEnd:
            turnT = clamp(tv - tTurnStart, 0, turnTotalDur)
            turnPose = evalTurnStageAt(turnT)
            outTurn = clonePoseInto(_bufA, turnPose)

            # Always relax `planWalk`'s lateral arm clearance smoothly toward `s2s0`'s resting hand width
            # before `tLowerStart` (both with and without `overlap`!) so hand acceleration stays gentle.
            if turnHandRelaxWin > 0.1:
                relaxStart = tLowerStart - turnHandRelaxWin
                if tv > relaxStart:
                    rw = minJerk(clamp((tv - relaxStart) / turnHandRelaxWin, 0, 1))
                    csCur = cos(outTurn.root.yaw or 0)
                    snCur = sin(outTurn.root.yaw or 0)
                    csEnd = cos(seatYaw)
                    snEnd = sin(seatYaw)
                    for i in range(2):
                        pEnd = turnEndPose.hands[i].pos
                        dEndX = turnHandTarget[i][0] - pEnd[0]
                        dEndY = turnHandTarget[i][1] - pEnd[1]
                        dEndZ = turnHandTarget[i][2] - pEnd[2]
                        dlx = dEndX * csEnd - dEndZ * snEnd
                        dlz = dEndX * snEnd + dEndZ * csEnd
                        outTurn.hands[i].pos[0] += (dlx * csCur + dlz * snCur) * rw
                        outTurn.hands[i].pos[1] += dEndY * rw
                        outTurn.hands[i].pos[2] += (-dlx * snCur + dlz * csCur) * rw
                        outTurn.hands[i].swivel = (outTurn.hands[i].swivel or 0) + (turnHandTargetSw[i]
                            - (turnEndPose.hands[i].swivel or 0)) * rw

            if actualTurnOverlap > 1e-6 and tv > tLowerStart:
                blendU = clamp((tv - tLowerStart) / actualTurnOverlap, 0, 1)
                lowerU = clamp(div(tv - tLowerStart, max_(1e-6, standToSitDur)), 0, 1)
                reframePoseToRoot(evalStandToSitAt(lowerU), outTurn.root, _bufB)
                return blendPoseSmart(outTurn, _bufB, blendU, Obj(figure=figure, scale=s, footMode="ball_pivot",
                    skipPelvisClamp=True, out=dst))

            if turnTotalDur > 0.25 and turnLowerOverlap <= 1e-6:
                uT = turnT / turnTotalDur
                glanceDown = 0.14 * smooth5((uT - 0.72) / 0.18) * (1 - smooth5((uT - 0.94) / 0.06))
                outTurn.head.pitch = (outTurn.head.pitch or 0) + glanceDown
            return clonePoseInto(dst, outTurn)

        # 2b. Brief natural pause between turn completion and lowering (root-matched & hand-relaxed -> 0 spikes!)
        if tv < tLowerStart:
            pauseSpan = max_(1e-6, tLowerStart - tTurnEnd)
            uP = clamp(div(tv - tTurnEnd, pauseSpan), 0, 1)
            clonePoseInto(_bufA, turnEndPose)
            if turnHandRelaxWin > 0.1:
                relaxStart = tLowerStart - turnHandRelaxWin
                rw = minJerk(clamp((tv - relaxStart) / turnHandRelaxWin, 0, 1))
                for i in range(2):
                    put(_bufA.hands[i].pos, 0, lerp(turnEndPose.hands[i].pos[0], turnHandTarget[i][0], rw))
                    put(_bufA.hands[i].pos, 1, lerp(turnEndPose.hands[i].pos[1], turnHandTarget[i][1], rw))
                    put(_bufA.hands[i].pos, 2, lerp(turnEndPose.hands[i].pos[2], turnHandTarget[i][2], rw))
                    _bufA.hands[i].swivel = lerp(turnEndPose.hands[i].swivel or 0, turnHandTargetSw[i], rw)
            reframePoseToRoot(s2s0, _bufA.root, _bufB)
            # Pass linear `uP` (blendPoseSmart applies its own smooth C2 channel curves!).
            return blendPoseSmart(_bufA, _bufB, uP, Obj(figure=figure, scale=s, footMode="ball_pivot",
                skipPelvisClamp=True, out=dst))

        # 3. Lower (`poseStandToSit`) + optional Settle into `seatPlan.pose(0)`
        if tv < tStandToSitEnd:
            uSit = clamp(div(tv - tLowerStart, max_(1e-6, standToSitDur)), 0, 1)
            return clonePoseInto(dst, evalStandToSitAt(uSit))
        if tv < tLowerEnd:
            uSettle = clamp(div(tv - tStandToSitEnd, max_(1e-6, lowerSettleDur)), 0, 1)
            return evalSeatedTransition(figure, s2s1, stayStartPose, uSettle, dst)

        # 4. Living Stay (`planSitting`)
        if tv < tStayEnd:
            stayT = clamp(tv - tStayStart, 0, stayDur)
            return clonePoseInto(dst, seatPlan.pose(stayT, _bufA))

        # 5. Automatic Uncross (`uncross()`) + Draw Feet Back Under Seat Edge (`prepRiseDur`)
        if tv < tUncrossDone:
            uncT = stayDur + clamp(tv - tUncrossStart, 0, uncrossTake)
            return clonePoseInto(dst, uncrossedPlan.pose(uncT, _bufA))
        if tv < tUncrossEnd:
            uPrep = clamp(div(tv - tUncrossDone, max_(1e-6, prepRiseDur)), 0, 1)
            return evalSeatedTransition(figure, uncrossEndPose, rise0, uPrep, dst)

        # 6. Rise (`poseSitStand`) smoothly unfolding into Departure Step 1 (root-matched -> 0 mm surge!)
        if tv < tRiseEnd:
            uRise = clamp(div(tv - tRiseStart, max_(1e-6, sitToStandDur)), 0, 1)
            risePose = evalRiseAt(uRise)

            # Ease `risePose`'s late standing hands gently toward `departStartPose`'s lateral clearance
            # over the final 35% of `rise` so `rise -> depart` has zero hand-accel or arm-jump spikes.
            if departStartPose and uRise > 0.65:
                hw = minJerk((uRise - 0.65) / 0.35)
                for i in range(2):
                    dHx = departStartPose.hands[i].pos[0] - rise1Raw.hands[i].pos[0]
                    dHy = departStartPose.hands[i].pos[1] - rise1Raw.hands[i].pos[1]
                    dHz = departStartPose.hands[i].pos[2] - rise1Raw.hands[i].pos[2]
                    risePose.hands[i].pos[0] += dHx * hw
                    risePose.hands[i].pos[1] += dHy * hw
                    risePose.hands[i].pos[2] += dHz * hw
                    risePose.hands[i].swivel = (risePose.hands[i].swivel or 0) + ((departStartPose.hands[i].swivel or 0)
                        - (rise1Raw.hands[i].swivel or 0)) * hw

            if departPlan and riseDepartBlend > 1e-6 and tv > tDepartStart:
                depFrame = (tv - tDepartStart) * fps
                depPose = departPlan.pose(depFrame)
                blendU = clamp((tv - tDepartStart) / riseDepartBlend, 0, 1)
                reframePoseToRoot(risePose, depPose.root, _bufA)
                clonePoseInto(_bufB, depPose)
                # Pass linear `blendU` (blendPoseSmart applies its own smooth C2 channel curves!).
                return blendPoseSmart(_bufA, _bufB, blendU, Obj(figure=figure, scale=s, footMode="ball_pivot",
                    skipPelvisClamp=True, bodyClearance=False, out=dst))
            return clonePoseInto(dst, risePose)

        # 7. Departure Walk (`planWalk`)
        if departPlan:
            depFrame = clamp((tv - tDepartStart) * fps, departPlan.startFrame, departPlan.endFrame)
            return clonePoseInto(dst, departPlan.pose(depFrame))
        return clonePoseInto(dst, evalRiseAt(1))

    # 7. Precompute smooth body-outline arm-clearance envelope across [tLowerStart, tRiseEnd]
    # so dressed figures (including relaxed arms on multi-place sofas & armchairs) stay clear!
    armClearance = buildVisitArmClearance(figure, lambda t=undefined, *_: evalRawPose(t, _bufC), tLowerStart, tRiseEnd,
        seatYaw, norm)

    def evalPose(t=undefined, out=undefined, *_):
        if t is undefined:
            t = 0
        if out is undefined:
            out = None
        tv = clamp(t, 0, totalDuration) if is_finite(t) else 0
        pose = evalRawPose(tv, out)
        if armClearance:
            armClearance.apply(pose, tv)
        return pose

    # Pre-refine soft cushions AFTER all seat planning so planning runs on the fast base mesh
    # while Forward / Reverse / Shuffled evaluations share identical refined topology from frame 0.
    softSeat = bool(get(seat, "isObject3D") and isSoftSeat(seat))
    if softSeat:
        prepareSoft(seat, Obj(refine=True))

    def pressSeat(t=undefined, pressOpts=None, *_):
        if t is undefined:
            t = 0
        if not get(seat, "isObject3D"):
            return Obj(active=False, soft=False, depth=0, sink=0, contactsCount=0, meshesTouched=0, trianglesAdded=0)
        # During rising seat-off (between `seatOffAt` and `riseAt`), keep the compressed bowl anchored
        # to `seatedLiftoffPose` so viscoelastic foam never snaps upward into the rising coat tail.
        useAnchor = t >= seatOffAt
        return pressSeatSoft(seatedLiftoffPose if useAnchor else planObj, seat, t, merge(Obj(figure=figure,
            seatedPose=seatedLiftoffPose, since=sitAt, until=riseAt, ramp=0), pressOpts or Obj()))
    planObj = Obj(ok=True, reason=None, figure=figure, seat=seat, placeIndex=placeIndex, duration=totalDuration,
        phases=phases, sitAt=sitAt, riseAt=riseAt, seatedInterval=freeze_data([sitAt, riseAt]),
        seatedPose=seatedLiftoffPose, base=clonePose(evalPose(0, _bufOut)), pose=evalPose, seatPlan=seatPlan,
        uncrossedPlan=uncrossedPlan, approachPlan=approachPlan, turnPlan=pureTurnPlan, backUpPlan=backUpPlan,
        departPlan=departPlan, standPoint=freeze_data(standPelvis[:]), turnPoint=freeze_data([turnStageX, floorY,
        turnStageZ]), softSeat=softSeat, pressSeat=pressSeat)

    # 8. Honest dressed-figure vs seat-structure transfer feasibility check across key transfer
    # frames (lowering, settled, rising): if a long coat, broad build, or narrow armchair
    # physically penetrates rigid seat structure (e.g., stretcher ring, sabre legs, wrap arms),
    # refuse clearly with a structured reason instead of returning a clipping visit!
    if get(opts, "checkTransfer") is not False and get(seat, "isObject3D") and figure.root.parent:
        stageRoot = figure.root.parent
        savedPose = clonePose(figure.pose) if figure.pose else None
        probeTimes = [tLowerStart + 0.55 * standToSitDur, tLowerStart + 0.92 * standToSitDur,
            *([tStandToSitEnd + 0.50 * lowerSettleDur] if lowerSettleDur > 0.05 else []), tStayStart + min_(0.25,
            stayDur * 0.5), *([tUncrossDone + 0.50 * prepRiseDur] if prepRiseDur > 0.05 else []),
            tRiseStart + 0.15 * sitToStandDur, tRiseStart + 0.48 * sitToStandDur, tRiseStart + 0.58 * sitToStandDur]
        probeFrames = [iround(clamp(pt, 0, totalDuration) * fps) for pt in probeTimes]
        hit = None
        try:
            def evalFrame(f, *_):
                t = div(f, fps)
                planObj.pressSeat(t)
                figure.applyPose(evalPose(t, _bufOut))
            checkRes = auditBodies(Obj(root=stageRoot, figures=[figure], evalFrame=evalFrame, frames=probeFrames,
                stage="exact", things=True, fps=fps))
            hit = next((v for v in checkRes.violations if v.code == "BODY_THROUGH_THING"), undefined) or None
        finally:
            if softSeat:
                planObj.pressSeat(0)
            if savedPose:
                figure.applyPose(savedPose)
                figure.root.updateMatrixWorld(True)
        if hit:
            mm = fixed(default(hit.depth if nil(hit.measured) else hit.measured, 0) * 1000, 1)
            return freeze_data(Obj(ok=False,
                reason=f"Dressed figure ({text(figure.coat or "garment")}, {fixed(figure.dims.height, 2)} m) cannot clear seat structure ({text(hit.partA)} vs {text(hit.partB)}, {mm} mm) during sit-down/rise transfer."))

    return freeze_data(planObj)

def applySeatVisit(figure, plan, t=0, opts=undefined):
    """Convenience wrapper that presses the cushion at `t` and applies `plan.pose(t)`. In this order the clothes lie on
    the cushion of this moment; the other way round they lie on that of whatever moment was drawn before.
    """
    press, out = fields(opts, press=True, out=None)
    if not get(plan, "ok") or not callable(get(plan, "pose")):
        raise JsTypeError("applySeatVisit: expected a valid plan returned by planSeatVisit()")
    if press and callable(get(plan, "pressSeat")):
        plan.pressSeat(t)
    pose = plan.pose(t, out)
    figure.applyPose(pose)
    return pose

