# SPDX-License-Identifier: MIT
# Translated from src/characters/seat_softness.js. Do not edit.
"""NEngine Character-to-Cushion Softness Coupling (`pressSeat`, `pressBed`, `seatContactsOf`)

Connects posed figures (sitting or lying) to `pressSoft()` and `seatSinkOf()` in
`src/library/soft_press.js`:

  - `figureMassOf(figure, massOverride)`      — Stature- and build-scaled body mass (kg)
  - `isSoftSeat(seat)`                        — Zero-allocation check for compliant surfaces
  - `seatContactsOf(figure, pose, seat, opts)`— Real-weight contact descriptors (N) for pelvis,
                                                thighs, backrest, resting hands/forearms, or
                                                full-body lying support
  - `pressSeat(planOrPose, seat, t, opts)`    — Frame-pure cushion indentation & viscoelastic
                                                rebound synchronized with `seatSinkOf()`
  - `pressBed(planOrPose, bed, t, opts)`      — Sitting-on-edge or lying-on-mattress wrapper
  - `armrestSurfaceAt(seat, side, zOrPoint)`  — Exact curved armrest top surface, slope & pitch
  - `groundSeatedHands(figure, pose, seat)`   — Grounds armrest hands & forearms onto the real
                                                armrest curve (`gap <= 3 mm`, `0` clip)
  - `measureSeatContact(figure, pose, seat)`  — Exact ray-triangle gap/penetration/dent &
                                                seated hand-support readout

Hard seats (wood, stone, metal — `softnessLevel <= 0`) short-circuit immediately with 0.000 mm
deformation, zero allocations (when `opts.out` is passed), and zero geometry dirtiness.
Pure function of `(planOrPose, seat, t)`: bit-identical in Forward, Reverse, and Shuffled order.
"""
import math
from ..js import (Float32Array, JsTypeError, Map, Obj, RangeError, Regex, Set, at, default, div, fill as js_fill, get,
    irange, is_finite, is_number, is_object, length, merge, nil, number, put, set_length, slice_of, text, truthy,
    undefined)
from ..core import three as T
from ..core.math import clamp
from ..kinematics.index import solve2BoneSoftIK
from ..library.physical import GRAVITY
from ..library.soft_press import (SOFT_CONTACT_SHAPES, isSoftThing, pressSoft, sampleSoftRestHeight,
    sampleSoftSurfaceWorldY, seatSinkOf, softTargetsOf)
from .figures import RIG, clonePose

PI = math.pi
UP = T.Vector3(0, 1, 0)
DEFAULT_SIT_RAMP = 0.50  # ~500 ms progressive weight transfer onto an upholstered cushion
PELVIS_BOTTOM_RIG = 0.102  # `figures.js`: egg center -0.006, vertical radius 0.096
PALM_BOTTOM_RIG = 0.0085  # drawn palm underside offset below `pose.hands[i].pos`
HAND_SUPPORT_LIMIT = 0.004  # max allowed air gap (4 mm) for grounded seated hands
_restDir = T.Vector3(0, -0.6, 0.8)
_restPoleR = T.Vector3(-0.28, -0.8, -0.6).normalize()
_restPoleL = T.Vector3(0.28, -0.8, -0.6).normalize()
_qAux0 = T.Quaternion()
_qAux1 = T.Quaternion()
_vAux0 = T.Vector3()
_vAux1 = T.Vector3()
_vAux2 = T.Vector3()
_vAux3 = T.Vector3()
_armrestCache = Map()

# Module-scoped scratch buffers (zero per-frame heap churn in the hot loop).
_v0 = T.Vector3()
_v1 = T.Vector3()
_v2 = T.Vector3()
_v3 = T.Vector3()
_v4 = T.Vector3()
_v5 = T.Vector3()
_hipW = T.Vector3()
_segOrigin = T.Vector3()
_worldThigh = T.Vector3()
_lHip = T.Vector3()
_lKnee = T.Vector3()
_lAnk = T.Vector3()
_axisW = T.Vector3()
_trunkUp = T.Vector3()
_trunkBack = T.Vector3()
_qRoot = T.Quaternion()
_qH = T.Quaternion()
_qL = T.Quaternion()
_qT = T.Quaternion()
_qLum = T.Quaternion()
_qThor = T.Quaternion()
_e0 = T.Euler(0, 0, 0, "YXZ")
_invMat = T.Matrix4()
_hitSeat = Obj(target=None, topY=-math.inf)
_hitSeg = Obj(target=None, topY=-math.inf)
_timingOut = Obj(since=-math.inf, until=math.inf, ramp=undefined, markStays=undefined)
_sitterOut = Obj(figure=None, pose=None)
_legOut = Obj(mid=[0, 0, 0], end=[0, 0, 0], upperDir=[0, 0, 0], lowerDir=[0, 0, 0], bendDir=[0, 0, 0])
_legOpts = Obj(limbType="leg", refVector=T.Vector3(), softZone=0)
_armOut = Obj(mid=[0, 0, 0], end=[0, 0, 0], upperDir=[0, 0, 0], lowerDir=[0, 0, 0], bendDir=[0, 0, 0])
_armOpts = Obj(limbType="arm", torsoQuat=T.Quaternion(), softZone=0)
_spineScratch = Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0, yaw=0, roll=0), cervical=Obj(pitch=0,
    yaw=0, roll=0))

# Reusable internal contact pool for `pressSeat()` zero-GC evaluation.
_contactPool = [Obj(at=[0, 0, 0], dir=[0, -1, 0], shape=undefined, radius=undefined, area=undefined, load=0, yaw=0,
    since=-math.inf, until=math.inf, ramp=undefined, markStays=undefined) for _ in range(24)]
_activeContacts = []
_pressRes = Obj(active=False, depth=0, meshesTouched=0, trianglesAdded=0)
_pressOpts = Obj(t=0, space="world", maxEdge=None, recovery=None, markStays=undefined, out=_pressRes)

# Per-figure private height-grid cache so trouser draping follows deformed cushions without
# mutating `seat_fit.js`'s shared cached `prof.topGrid`.
_seatGridCache = Map()
_poseScratchCache = Map()

def smooth5(u):
    c = 0 if u <= 0 else 1 if u >= 1 else u
    return c * c * c * (10 + c * (6 * c - 15))

# ── Public Utilities ─────────────────────────────────────────────────────────
def figureMassOf(figure, massOverride=undefined):
    """Estimates body mass (kg) from a figure's stature and build (`70 * s^3 * (0.7 + 0.3 * b^2)`),
    or validates an explicit positive `massOverride`.
    """
    if massOverride is undefined:
        massOverride = None
    if not nil(massOverride):
        if not is_number(massOverride) or not is_finite(massOverride) or number(massOverride) <= 0:
            raise RangeError(f"figureMassOf: mass must be finite and positive (got {text(massOverride)})")
        return massOverride
    if not figure or not is_object(figure):
        return 75
    s = (get(figure, "height") / 1.768 if is_number(get(figure, "height")) else 1) if nil(got := get(get(figure,
        "dims"), "scale")) else got
    b = get(figure, "build") or 1
    return 70 * s * s * s * (0.7 + 0.3 * b * b)

def isSoftSeat(seat):
    """Zero-allocation check: `true` iff `seat` has at least one compliant soft surface
    (`softnessLevel > 0`). Hard wood, stone, and metal seats return `false` immediately.
    """
    return isSoftThing(seat)

# ── Internal Kinematic & Cushion Helpers ─────────────────────────────────────
def stageMatrixOf(figure, seat):
    parent = get(get(figure, "root"), "parent") or get(seat, "parent") or None
    if not parent or not get(parent, "isObject3D"):
        return None
    parent.updateWorldMatrix(True, False)
    e = parent.matrixWorld.elements
    # Fast identity check so the common origin-stage case skips matrix multiplies completely.
    if at(e, 0) == 1 and at(e, 5) == 1 and at(e, 10) == 1 and at(e, 15) == 1 and at(e, 1) == 0 and at(e,
            2) == 0 and at(e, 3) == 0 and at(e, 4) == 0 and at(e, 6) == 0 and at(e, 7) == 0 and at(e, 8) == 0 and at(e,
            9) == 0 and at(e, 11) == 0 and at(e, 12) == 0 and at(e, 13) == 0 and at(e, 14) == 0:
        return None
    return parent.matrixWorld

def stageToWorld(stageMat, x, y, z, out):
    out.set(x, y, z)
    if stageMat:
        out.applyMatrix4(stageMat)
    return out

def rootLocalToWorld(root, lx, ly, lz, stageMat, out):
    yaw = get(root, "yaw") or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    sx = (get(root, "x") or 0) + lx * cs + lz * sn
    sy = (get(root, "y") or 0) + ly
    sz = (get(root, "z") or 0) - lx * sn + lz * cs
    out.set(sx, sy, sz)
    if stageMat:
        out.applyMatrix4(stageMat)
    return out

def stagePointToRootLocalXYZ(root, px, py, pz, out):
    dx = px - (get(root, "x") or 0)
    dy = py - (get(root, "y") or 0)
    dz = pz - (get(root, "z") or 0)
    yaw = get(root, "yaw") or 0
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    out.set(dx * cs - dz * sn, dy, dx * sn + dz * cs)
    return out

def resolveSpine(pose):
    if get(pose.spineDistribution, "lumbar") and get(pose.spineDistribution, "thoracic"):
        return pose.spineDistribution
    sp = pose.spine
    p = get(sp, "pitch") or 0
    y = get(sp, "yaw") or 0
    r = get(sp, "roll") or 0
    _spineScratch.lumbar.pitch = 0.42 * p
    _spineScratch.lumbar.yaw = 0.14 * y
    _spineScratch.lumbar.roll = 0.35 * r
    _spineScratch.thoracic.pitch = 0.58 * p
    _spineScratch.thoracic.yaw = 0.86 * y
    _spineScratch.thoracic.roll = 0.65 * r
    return _spineScratch

def computeTorsoFrames(pose):
    root = pose.root
    h = pose.hips or Obj()
    sd = resolveSpine(pose)
    _qRoot.setFromAxisAngle(UP, get(root, "yaw") or 0)
    _qH.setFromEuler(_e0.set(h.pitch or 0, h.yaw or 0, h.roll or 0, "YXZ"))
    _qL.setFromEuler(_e0.set(sd.lumbar.pitch or 0, sd.lumbar.yaw or 0, sd.lumbar.roll or 0, "YXZ"))
    _qT.setFromEuler(_e0.set(sd.thoracic.pitch or 0, sd.thoracic.yaw or 0, sd.thoracic.roll or 0, "YXZ"))
    _qLum.copy(_qH).multiply(_qL)
    _qThor.copy(_qLum).multiply(_qT)
    # World-aligned trunk up & rear vectors (root yaw * thoracic orientation).
    _trunkUp.set(0, 1, 0).applyQuaternion(_qThor).applyQuaternion(_qRoot).normalize()
    _trunkBack.set(0, 0, -1).applyQuaternion(_qThor).applyQuaternion(_qRoot).normalize()

def predictLegRootLocal(figure, pose, i, hipOut, kneeOut, ankleOut):
    """Pure zero-GC leg joint predictor (hip, knee, ankle in root-local coordinates)."""
    side = 1 if i else -1
    s = default(get(get(figure, "dims"), "scale"), 1)
    ankleH = RIG.ankleY * s if nil(got := get(get(figure, "dims"), "ankle")) else got
    f = get(pose.feet, i)
    r = pose.root if truthy(pose.root) else Obj(x=0, y=0, z=0, yaw=0)
    h = pose.hips or Obj()

    _e0.set(h.pitch or 0, h.yaw or 0, h.roll or 0, "YXZ")
    hipOut.set(side * RIG.hipX * s, 0, 0).applyEuler(_e0)
    hipOut.x += h.dx or 0
    hipOut.y += h.dy or 0
    hipOut.z += h.dz or 0

    if not f or not truthy(f.pos) and not truthy(f.anklePos):
        kneeOut.set(hipOut.x, hipOut.y, hipOut.z + RIG.thigh * s)
        ankleOut.set(hipOut.x, max(ankleH, hipOut.y - RIG.shin * s), hipOut.z + RIG.thigh * s)
        return

    yawLocal = (r.yaw if nil(f.yaw) else f.yaw) - r.yaw
    pitch = f.pitch or 0
    toeBend = f.toeBend or 0

    if truthy(f.anklePos):
        stagePointToRootLocalXYZ(r, f.anklePos[0], f.anklePos[1], f.anklePos[2], ankleOut)
    else:
        pivot = RIG.ball * s if pitch > 0 else -RIG.heel * s if pitch < 0 else 0
        forePitch = max(0, pitch - toeBend)
        toeExtra = 0.073 * s
        along = pivot - pivot * math.cos(pitch) + ankleH * math.sin(pitch) + (toeExtra * (1 - math.cos(forePitch))
            if forePitch > 1e-6 else 0)
        up = ankleH * math.cos(pitch) + pivot * math.sin(pitch) + (toeExtra * math.sin(forePitch) if forePitch > 1e-6
            else 0)
        fx = math.sin(r.yaw if nil(f.yaw) else f.yaw)
        fz = math.cos(r.yaw if nil(f.yaw) else f.yaw)
        stagePointToRootLocalXYZ(r, f.pos[0] + fx * along, f.pos[1] + up, f.pos[2] + fz * along, ankleOut)

    if truthy(f.knee):
        _legOpts.refVector.set(f.knee[0], f.knee[1], f.knee[2])
    else:
        _legOpts.refVector.set(side * 0.08, 0, 1).applyAxisAngle(UP, yawLocal)
    _legOpts.softZone = 0.004 * (RIG.thigh + RIG.shin) * s
    solve2BoneSoftIK(hipOut, ankleOut, RIG.thigh * s, RIG.shin * s, 0, _legOpts, _legOut)
    kneeOut.set(_legOut.mid[0], _legOut.mid[1], _legOut.mid[2])
    ankleOut.set(_legOut.end[0], _legOut.end[1], _legOut.end[2])

def solveLoadForDepth(tg, desiredDepth, maxLoad, maxDepth):
    """Closed-form inverse of `giveUnder()`'s smooth cubic stop:
      `d = x / (1 + (x/S)^3)^(1/3)`  =>  `x = d / (1 - (d/S)^3)^(1/3)`
    Returns the exact real-world force (N) in `[0, maxLoad]` that compresses `tg` to `desiredDepth`.
    """
    if desiredDepth <= 0 or maxLoad <= 0 or maxDepth <= 0:
        return 0
    if desiredDepth >= maxDepth:
        return maxLoad
    S = tg.maxStrain * tg.thickness
    if S > 1e-5 and maxDepth < S * 0.9995:
        rD = desiredDepth / S
        rM = maxDepth / S
        xD = div(desiredDepth, math.cbrt(max(1e-9, 1 - rD * rD * rD)))
        xM = div(maxDepth, math.cbrt(max(1e-9, 1 - rM * rM * rM)))
        return clamp(maxLoad * div(xD, xM), 0, maxLoad)
    return clamp(maxLoad * div(desiredDepth, maxDepth), 0, maxLoad)

def findHorizontalTargetAt(targets, wx, wz, margin, preferredY, hitOut):
    """Finds the horizontal (`axis === 1`) soft target directly beneath `(wx, wz)`, or nearest within `margin`."""
    best = None
    bestScore = math.inf
    bestTopWorldY = -math.inf

    for i in range(len(targets)):
        tg = targets[i]
        if tg.axis != 1:
            continue
        me = tg.mesh.matrixWorld.elements
        _axisW.set(me[4], me[5], me[6]).normalize()
        if _axisW.y < 0.35:
            continue

        _invMat.copy(tg.mesh.matrixWorld).invert()
        _v0.set(wx, 0, wz).applyMatrix4(_invMat)
        bb = tg.restBox
        dx = bb.min.x - _v0.x if _v0.x < bb.min.x else _v0.x - bb.max.x if _v0.x > bb.max.x else 0
        dz = bb.min.z - _v0.z if _v0.z < bb.min.z else _v0.z - bb.max.z if _v0.z > bb.max.z else 0
        distXZ = math.hypot(dx, dz)
        if distXZ > margin:
            continue

        localTop = sampleSoftRestHeight(tg, _v0.x, _v0.z)
        _v1.set(clamp(_v0.x, bb.min.x, bb.max.x), localTop, clamp(_v0.z, bb.min.z,
            bb.max.z)).applyMatrix4(tg.mesh.matrixWorld)
        worldTopY = _v1.y

        # Prefer targets directly under (wx, wz); break ties by vertical proximity to preferredY (or highest surface).
        score = distXZ * 10
        if not nil(preferredY):
            # Avoid picking a raised pillow beside a sitter when the sitter is lower than the pillow's middle.
            if distXZ > 0 and preferredY < worldTopY - tg.thickness * 0.5:
                continue
            score += abs(worldTopY - preferredY)
        else:
            score -= worldTopY * 0.01
        if score < bestScore:
            bestScore = score
            best = tg
            bestTopWorldY = worldTopY
    if not best:
        return None
    hitOut.target = best
    hitOut.topY = bestTopWorldY
    return hitOut

def allocContact(outArr, poolCursor, usePool):
    if usePool and poolCursor < len(_contactPool):
        c_2 = _contactPool[poolCursor]
        c_2.dir = None
        c_2.shape = undefined
        c_2.radius = undefined
        c_2.area = undefined
        c_2.load = 0
        c_2.yaw = 0
        c_2.since = -math.inf
        c_2.until = math.inf
        c_2.ramp = undefined
        c_2.markStays = undefined
        outArr.append(c_2)
        return c_2
    c = Obj(at=[0, 0, 0], load=0)
    outArr.append(c)
    return c

def assignTiming(c, since, until, ramp, markStays):
    if since != -math.inf:
        c.since = since
    if until != math.inf:
        c.until = until
    if ramp is not undefined:
        c.ramp = ramp
    if markStays is not undefined:
        c.markStays = markStays

# ── Contact Builder (`seatContactsOf`) ───────────────────────────────────────
def collectContactsInto(figure, pose, seat, opts, outArr, usePool, statsOut):
    set_length(outArr, 0)
    if statsOut:
        statsOut.sink = 0
        statsOut.weight = 0
        statsOut.mode = "none"
    if not pose or not isSoftThing(seat):
        return outArr

    targets = softTargetsOf(seat)
    if len(targets) == 0:
        return outArr

    seat.updateWorldMatrix(True, True)
    stageMat = stageMatrixOf(figure, seat)

    s = (figure.height / 1.768 if is_number(get(figure, "height")) else 1) if nil(got := get(get(figure, "dims"),
        "scale")) else got
    b = get(figure, "build") or 1
    seatDrop = RIG.seatDrop * s if nil(got_2 := get(get(figure, "dims"), "seatDrop")) else got_2
    mass = figureMassOf(figure, default(get(opts, "mass"), None))
    weight = mass * GRAVITY

    since = default(get(opts, "since"), -math.inf)
    until = default(get(opts, "until"), math.inf)
    ramp = opts.ramp if get(opts, "ramp") is not undefined else DEFAULT_SIT_RAMP if is_finite(since) else undefined
    markStays = get(opts, "markStays")
    syncDepth = default(get(opts, "syncDepth"), "auto")
    loadScale = default(get(opts, "loadScale"), 1)

    root = pose.root if truthy(pose.root) else Obj(x=0, y=0, z=0, yaw=0)
    hips = pose.hips or Obj(dx=0, dy=0, dz=0, pitch=0, yaw=0, roll=0)
    hipYaw = (root.yaw or 0) + (hips.yaw or 0)

    computeTorsoFrames(pose)
    hipW = rootLocalToWorld(root, hips.dx or 0, hips.dy or 0, hips.dz or 0, stageMat, _hipW)
    isLying = get(opts, "mode") == "lying" or get(opts, "mode") != "seated" and _trunkUp.y <= 0.61
    if statsOut:
        statsOut.weight = weight
        statsOut.mode = "lying" if isLying else "seated"

    cursor = 0

    if isLying:
        # ── Full-Body Lying Contact Distribution (Winter 2009 segment weight shares) ──
        pelvisHit = findHorizontalTargetAt(targets, hipW.x, hipW.z, 0.28, hipW.y, _hitSeat)
        if not pelvisHit:
            return outArr

        pelvisArea = SOFT_CONTACT_SHAPES.buttock.area * s * s * b
        pelvisFullLoad = weight * 0.34 * loadScale
        pelvisFullSink = seatSinkOf(seat, Obj(load=pelvisFullLoad, area=pelvisArea, material=pelvisHit.target.material,
            thickness=pelvisHit.target.thickness))
        if statsOut:
            statsOut.sink = pelvisFullSink

        pelvisUnderY = hipW.y - 0.105 * s
        pelvisImm = pelvisHit.topY - pelvisUnderY
        contactFrac = (1 if pelvisUnderY <= pelvisHit.topY + 0.04 * s
            else 0) if syncDepth == "load" else 0 if pelvisImm <= -0.025 * s else clamp((pelvisImm + 0.015 * s)
            / max(0.025, pelvisFullSink + 0.015 * s), 0, 1)
        if contactFrac <= 0:
            return outArr

        # 1. Pelvis / hips (34% body weight)
        c = allocContact(outArr, (cursor := cursor + 1) - 1, usePool)
        c.at[0] = hipW.x
        c.at[1] = pelvisHit.topY
        c.at[2] = hipW.z
        c.shape = "buttock"
        c.load = pelvisFullLoad if syncDepth == "load" else solveLoadForDepth(pelvisHit.target, max(0.004,
            min(pelvisFullSink, max(0, pelvisImm))), pelvisFullLoad, pelvisFullSink)
        if c.load < pelvisFullLoad * contactFrac * 0.35:
            c.load = pelvisFullLoad * contactFrac
        c.area = pelvisArea
        c.yaw = hipYaw
        assignTiming(c, since, until, ramp, markStays)

        # 2. Upper back / shoulders / thorax (32% body weight)
        _v3.set(0, 0.30 * s, 0).applyQuaternion(_qThor).applyQuaternion(_qRoot)
        _segOrigin.set(hipW.x + _v3.x, hipW.y + _v3.y, hipW.z + _v3.z)
        thorHit = findHorizontalTargetAt(targets, _segOrigin.x, _segOrigin.z, 0.20, _segOrigin.y, _hitSeg)
        if thorHit and _segOrigin.y - 0.13 * s <= thorHit.topY + 0.06 * s:
            c = allocContact(outArr, (cursor := cursor + 1) - 1, usePool)
            c.at[0] = _segOrigin.x
            c.at[1] = thorHit.topY
            c.at[2] = _segOrigin.z
            c.radius = 0.165 * s
            c.area = 0.11 * s * s * b
            c.load = weight * 0.32 * contactFrac * loadScale
            c.yaw = hipYaw
            assignTiming(c, since, until, ramp, markStays)

        # 3. Head (8% body weight — presses head pillow if present, else mattress)
        _v3.set(0, (RIG.shoulderY + 0.14) * s, 0).applyQuaternion(_qThor).applyQuaternion(_qRoot)
        _segOrigin.set(hipW.x + _v3.x, hipW.y + _v3.y, hipW.z + _v3.z)
        headHit = findHorizontalTargetAt(targets, _segOrigin.x, _segOrigin.z, 0.18, _segOrigin.y, _hitSeg)
        if headHit and _segOrigin.y - 0.11 * s <= headHit.topY + 0.08 * s:
            c = allocContact(outArr, (cursor := cursor + 1) - 1, usePool)
            c.at[0] = _segOrigin.x
            c.at[1] = headHit.topY
            c.at[2] = _segOrigin.z
            c.shape = "head"
            c.area = SOFT_CONTACT_SHAPES.head.area * s * s
            c.load = weight * 0.08 * contactFrac * loadScale
            c.yaw = hipYaw
            assignTiming(c, since, until, ramp, markStays)

        # 4. Thighs (8% each) & calves/heels (5% each)
        for i in range(2):
            predictLegRootLocal(figure, pose, i, _lHip, _lKnee, _lAnk)
            # Mid-thigh
            rootLocalToWorld(root, 0.5 * (_lHip.x + _lKnee.x), 0.5 * (_lHip.y + _lKnee.y), 0.5 * (_lHip.z + _lKnee.z),
                stageMat, _segOrigin)
            thHit = findHorizontalTargetAt(targets, _segOrigin.x, _segOrigin.z, 0.14, _segOrigin.y, _hitSeg)
            if thHit and _segOrigin.y - 0.095 * s <= thHit.topY + 0.05 * s:
                c = allocContact(outArr, (cursor := cursor + 1) - 1, usePool)
                c.at[0] = _segOrigin.x
                c.at[1] = thHit.topY
                c.at[2] = _segOrigin.z
                c.radius = 0.088 * s
                c.load = weight * 0.08 * contactFrac * loadScale
                assignTiming(c, since, until, ramp, markStays)
            # Mid-calf / heel
            rootLocalToWorld(root, 0.35 * _lKnee.x + 0.65 * _lAnk.x, 0.35 * _lKnee.y + 0.65 * _lAnk.y,
                0.35 * _lKnee.z + 0.65 * _lAnk.z, stageMat, _segOrigin)
            caHit = findHorizontalTargetAt(targets, _segOrigin.x, _segOrigin.z, 0.14, _segOrigin.y, _hitSeg)
            if caHit and _segOrigin.y - 0.075 * s <= caHit.topY + 0.05 * s:
                c = allocContact(outArr, (cursor := cursor + 1) - 1, usePool)
                c.at[0] = _segOrigin.x
                c.at[1] = caHit.topY
                c.at[2] = _segOrigin.z
                c.radius = 0.068 * s
                c.load = weight * 0.05 * contactFrac * loadScale
                assignTiming(c, since, until, ramp, markStays)

        # 5. Resting hands on mattress beside torso
        if isinstance(pose.hands, list):
            for i in range(2):
                hp = get(at(pose.hands, i), "pos")
                if not truthy(hp):
                    continue
                stageToWorld(stageMat, hp[0], hp[1], hp[2], _segOrigin)
                hHit = findHorizontalTargetAt(targets, _segOrigin.x, _segOrigin.z, 0.06, _segOrigin.y, _hitSeg)
                if hHit and _segOrigin.y - hHit.topY >= -0.09 and _segOrigin.y - hHit.topY <= 0.045 * s:
                    c = allocContact(outArr, (cursor := cursor + 1) - 1, usePool)
                    c.at[0] = _segOrigin.x
                    c.at[1] = hHit.topY
                    c.at[2] = _segOrigin.z
                    c.shape = "hand"
                    c.radius = 0.055 * s
                    c.load = weight * 0.03 * contactFrac * loadScale
                    assignTiming(c, since, until, ramp, markStays)
        return outArr

    # ── Seated Contact Distribution (Pelvis, Thighs, Backrest, Forearms/Hands) ──
    seatHit = findHorizontalTargetAt(targets, hipW.x, hipW.z, 0.22, hipW.y - seatDrop, _hitSeat)
    if not seatHit:
        return outArr

    feet = pose.feet
    plantedCount = (1 if get(get(feet, 0), "planted") else 0) + (1 if get(get(feet, 1), "planted") else 0)
    seatShare = 0.80 if plantedCount == 2 else 0.88 if plantedCount == 1 else 0.96
    seatArea = SOFT_CONTACT_SHAPES.buttock.area * s * s * b
    fullSeatLoad = weight * seatShare * loadScale
    fullSink = seatSinkOf(seat, Obj(load=fullSeatLoad, area=seatArea, material=seatHit.target.material,
        thickness=seatHit.target.thickness))
    if statsOut:
        statsOut.sink = fullSink

    restTopY = seatHit.topY
    seatContactY = hipW.y - seatDrop
    pelvisBotY = hipW.y - PELVIS_BOTTOM_RIG * s
    immersion = restTopY - seatContactY

    buttockLoad = 0
    if syncDepth == "load":
        if pelvisBotY < restTopY + 0.025 * s:
            buttockLoad = fullSeatLoad
    else:
        if immersion >= fullSink:
            buttockLoad = fullSeatLoad
        elif immersion > 0:
            buttockLoad = solveLoadForDepth(seatHit.target, immersion, fullSeatLoad, fullSink)
        elif pelvisBotY < restTopY:
            # Initial flesh-meets-fabric touch just before anatomical seatContactY crosses restTopY.
            touchSpan = max(0.012, (PELVIS_BOTTOM_RIG - RIG.seatDrop) * s)
            touchU = clamp((restTopY - pelvisBotY) / touchSpan, 0, 1)
            initDepth = min(fullSink * 0.12, 0.004 * smooth5(touchU))
            buttockLoad = solveLoadForDepth(seatHit.target, initDepth, fullSeatLoad, fullSink)

    weightFrac = clamp(buttockLoad / fullSeatLoad, 0, 1) if fullSeatLoad > 0 else 0

    # 1. Primary Pelvis / Buttocks Contact
    if buttockLoad > 0:
        c = allocContact(outArr, (cursor := cursor + 1) - 1, usePool)
        c.at[0] = hipW.x
        c.at[1] = restTopY
        c.at[2] = hipW.z
        c.shape = "buttock"
        c.load = buttockLoad
        c.area = seatArea
        c.yaw = hipYaw
        assignTiming(c, since, until, ramp, markStays)

    # 2. Distal Thigh Contacts (extends dent footprint along splayed or deep-seat thighs without double-dipping)
    if weightFrac > 0.05:
        thighRadius = 0.085 * s * (0.94 + 0.06 * b)
        thighArea = PI * thighRadius * thighRadius
        thighBaseLoad = weight * 0.10 * weightFrac * loadScale
        thighCapDepth = min(fullSink * 0.78, max(0.004, immersion * 0.85))

        for i in range(2):
            predictLegRootLocal(figure, pose, i, _lHip, _lKnee, _lAnk)
            # Sample mid-distal thigh at 62% from hip to knee.
            lx = _lHip.x + (_lKnee.x - _lHip.x) * 0.62
            ly = _lHip.y + (_lKnee.y - _lHip.y) * 0.62
            lz = _lHip.z + (_lKnee.z - _lHip.z) * 0.62
            rootLocalToWorld(root, lx, ly, lz, stageMat, _worldThigh)

            thHit = findHorizontalTargetAt(targets, _worldThigh.x, _worldThigh.z, 0.04, _worldThigh.y - thighRadius,
                _hitSeg)
            if not thHit:
                continue
            thUnderY = _worldThigh.y - thighRadius * 0.85
            thGap = thUnderY - thHit.topY
            if thGap > 0.025 * s:
                continue  # raised/crossed upper leg stays clear of the cushion

            thFullSink = seatSinkOf(seat, Obj(load=thighBaseLoad, area=thighArea, material=thHit.target.material,
                thickness=thHit.target.thickness))
            thLoad = thighBaseLoad if syncDepth == "load" else solveLoadForDepth(thHit.target, min(thFullSink,
                max(0.002, thighCapDepth)), thighBaseLoad, thFullSink)
            if thLoad <= 0:
                continue

            c = allocContact(outArr, (cursor := cursor + 1) - 1, usePool)
            c.at[0] = _worldThigh.x
            c.at[1] = thHit.topY
            c.at[2] = _worldThigh.z
            c.radius = thighRadius
            c.area = thighArea
            c.load = thLoad
            assignTiming(c, since, until, ramp, markStays)

    # 3. Soft Backrest Contact (when leaning against an upholstered back / tufted quilting)
    if weightFrac > 0.12:
        trunkLeanPitch = (hips.pitch or 0) + (get(pose.spine, "pitch") or 0)
        # Forward lean (> 14 deg) pulls the back off the backrest; upright/reclined presses into it.
        if trunkLeanPitch < 0.24:
            # Mid-thoracic rear surface in world space.
            _v0.set(0, RIG.lumbarY * s, 0).applyQuaternion(_qLum)
            _v1.set(0, 0.16 * s, -0.125 * b * s).applyQuaternion(_qThor)
            backLocalX = (hips.dx or 0) + _v0.x + _v1.x
            backLocalY = (hips.dy or 0) + _v0.y + _v1.y
            backLocalZ = (hips.dz or 0) + _v0.z + _v1.z
            backW = rootLocalToWorld(root, backLocalX, backLocalY, backLocalZ, stageMat, _v3)

            for ti in range(len(targets)):
                tg = targets[ti]
                me = tg.mesh.matrixWorld.elements
                if tg.axis == 1:
                    _axisW.set(me[4], me[5], me[6]).normalize()
                else:
                    _axisW.set(me[8], me[9], me[10]).normalize()
                # Backrest target must have a predominantly horizontal outward normal.
                if abs(_axisW.y) > 0.72:
                    continue
                # Backrest outward normal should oppose the torso's rear direction (dot < -0.35).
                if _trunkBack.dot(_axisW) > -0.35:
                    continue

                _invMat.copy(tg.mesh.matrixWorld).invert()
                _v0.copy(backW).applyMatrix4(_invMat)
                bb = tg.restBox
                alongX = _v0.x >= bb.min.x - 0.12 and _v0.x <= bb.max.x + 0.12
                across = _v0.z if tg.axis == 1 else _v0.y
                acrossMin = bb.min.z if tg.axis == 1 else bb.min.y
                acrossMax = bb.max.z if tg.axis == 1 else bb.max.y
                if not alongX or across < acrossMin - 0.14 or across > acrossMax + 0.14:
                    continue

                faceCoord = bb.max.y if tg.axis == 1 else bb.max.z
                ptAxis = _v0.y if tg.axis == 1 else _v0.z
                gapToFace = ptAxis - faceCoord
                if gapToFace > 0.10 * s or gapToFace < -tg.thickness - 0.10:
                    continue

                prox = clamp(1 - div(max(0, gapToFace - 0.02 * s), 0.08 * s), 0, 1)
                if prox <= 0.02:
                    continue

                recline = clamp(-trunkLeanPitch, 0, 0.70)
                backLoad = weight * (0.14 + 0.22 * recline) * prox * weightFrac * loadScale
                # Project contact onto backrest front face.
                if tg.axis == 1:
                    _v0.y = faceCoord
                else:
                    _v0.z = faceCoord
                _v0.applyMatrix4(tg.mesh.matrixWorld)

                c = allocContact(outArr, (cursor := cursor + 1) - 1, usePool)
                c.at[0] = _v0.x
                c.at[1] = _v0.y
                c.at[2] = _v0.z
                c.shape = "back"
                if usePool and isinstance(get(at(_contactPool, cursor - 1), "dir"), list):
                    c.dir = at(_contactPool, cursor - 1).dir
                    c.dir[0] = -_axisW.x
                    c.dir[1] = -_axisW.y
                    c.dir[2] = -_axisW.z
                else:
                    c.dir = [-_axisW.x, -_axisW.y, -_axisW.z]
                c.area = SOFT_CONTACT_SHAPES.back.area * s * s * b
                c.load = backLoad
                assignTiming(c, since, until, ramp, markStays)
                break  # primary backrest target found

    # 4. Resting Hands & Forearms on Soft Cushion / Armrest Surfaces
    if isinstance(pose.hands, list):
        handW = _v4
        elbowW = _v5
        shX = default(get(get(figure, "dims"), "shoulderX"), 0.195 * s)
        eDrop = 0.035 if get(get(figure, "dims"), "articulated") else 0
        l1 = (RIG.upperArm + eDrop) * s
        l2 = (RIG.forearm - eDrop) * s

        for i in range(2):
            hSpec = at(pose.hands, i)
            if not get(hSpec, "pos"):
                continue
            stageToWorld(stageMat, hSpec.pos[0], hSpec.pos[1], hSpec.pos[2], handW)
            hHit = findHorizontalTargetAt(targets, handW.x, handW.z, 0.04, handW.y, _hitSeg)
            if hHit:
                hGap = handW.y - hHit.topY
                # Hands resting on thighs sit well above cushion (> +0.08 m); only hands resting on a
                # soft cushion/armrest/bed surface (`<= 4.5 cm` above rest top) transfer arm load there.
                if hGap >= -0.09 and hGap <= 0.045 * s:
                    prox = clamp(1 - div(max(0, hGap - 0.012 * s), 0.035 * s), 0, 1)
                    if prox > 0.02:
                        c = allocContact(outArr, (cursor := cursor + 1) - 1, usePool)
                        c.at[0] = handW.x
                        c.at[1] = hHit.topY
                        c.at[2] = handW.z
                        c.shape = "hand"
                        c.radius = 0.055 * s
                        c.load = weight * 0.055 * prox * loadScale
                        assignTiming(c, since, until, ramp, markStays)

            # Check elbow/forearm contact on upholstered armrests or cushions beside the sitter.
            side = 1 if i else -1
            _v0.set(0, RIG.lumbarY * s, 0).applyQuaternion(_qLum)
            _v1.set(side * shX, (RIG.shoulderY - RIG.lumbarY) * s, 0).applyQuaternion(_qThor)
            shLocal = _v0.set((hips.dx or 0) + _v0.x + _v1.x, (hips.dy or 0) + _v0.y + _v1.y,
                (hips.dz or 0) + _v0.z + _v1.z)
            stagePointToRootLocalXYZ(root, hSpec.pos[0], hSpec.pos[1], hSpec.pos[2], _v1)
            _armOpts.torsoQuat.copy(_qThor)
            _armOpts.softZone = 0.004 * (l1 + l2)
            solve2BoneSoftIK(shLocal, _v1, l1, l2, -side * (0.28 + (hSpec.swivel or 0)), _armOpts, _armOut)
            rootLocalToWorld(root, _armOut.mid[0], _armOut.mid[1], _armOut.mid[2], stageMat, elbowW)
            eHit = findHorizontalTargetAt(targets, elbowW.x, elbowW.z, 0.04, elbowW.y, _hitSeg)
            if eHit:
                eGap = elbowW.y - eHit.topY
                if eGap >= -0.08 and eGap <= 0.050 * s:
                    prox = clamp(1 - div(max(0, eGap - 0.015 * s), 0.035 * s), 0, 1)
                    if prox > 0.02:
                        c = allocContact(outArr, (cursor := cursor + 1) - 1, usePool)
                        c.at[0] = elbowW.x
                        c.at[1] = eHit.topY
                        c.at[2] = elbowW.z
                        c.shape = "elbow"
                        c.radius = 0.048 * s
                        c.load = weight * 0.055 * prox * loadScale
                        assignTiming(c, since, until, ramp, markStays)

    return outArr

def seatContactsOf(figure, pose, seat, opts=undefined):
    """Extracts real-weight soft-contact descriptors (in newtons) for `figure` in `pose` on `seat`
    (or bed), ready to pass directly to `pressSoft()`.

    Returns an empty array immediately for hard seats (`softnessLevel <= 0`). Pass `opts.out`
    (an Array) to reuse storage in tight per-frame loops.
    """
    if opts is undefined:
        opts = Obj()
    out = opts.out if isinstance(get(opts, "out"), list) else []
    if not seat or not isSoftThing(seat):
        set_length(out, 0)
        return out
    return collectContactsInto(figure, pose, seat, opts, out, False, None)

# ── Private Draped-Garment Height-Map Sync (Zero Mutation of `seat_fit.js`) ──
def syncFigureSeatGrid(figure, seat, contacts, pressRes, t):
    if not get(get(figure, "seats"), "size"):
        return
    seatEntry = None
    for node, entry, *_ in figure.seats:
        if get(entry.ctx, "piece") == seat or node == seat:
            seatEntry = entry
            break
        cur = node
        while cur:
            if cur == seat:
                seatEntry = entry
                break
            cur = cur.parent
        if seatEntry:
            break
    if not seatEntry or not seatEntry.topGrid:
        return

    figMap = _seatGridCache.get(figure)
    if not figMap:
        figMap = Map()
        _seatGridCache.set(figure, figMap)
    rec = figMap.get(seatEntry)
    if not rec:
        rec = Obj(restGrid=seatEntry.topGrid, pressedGrid=Float32Array(length(seatEntry.topGrid)),
            restTopMax=seatEntry.topMax, active=False, lastDepth=-1, lastCount=-1, lastX=math.nan, lastZ=math.nan)
        figMap.set(seatEntry, rec)

    if not truthy(pressRes.active) or pressRes.depth <= 1e-5 or len(contacts) == 0:
        if truthy(rec.active):
            seatEntry.topGrid = rec.restGrid
            seatEntry.topMax = rec.restTopMax
            rec.active = False
            rec.lastDepth = -1
            rec.lastCount = -1
        return

    c0 = contacts[0]
    if truthy(rec.active) and rec.lastDepth == pressRes.depth and rec.lastCount == len(contacts) and rec.lastX == at(c0.at,
            0) and rec.lastZ == at(c0.at, 2):
        seatEntry.topGrid = rec.pressedGrid
        return

    # Transform primary buttock/pelvis contact into seatEntry's place frame and indent `pressedGrid`
    # cleanly so continuous-garment trousers drape directly into the pressed cushion depression.
    ctx = seatEntry.ctx
    if not get(ctx, "worldToPlace"):
        return
    rest = rec.restGrid
    dst = rec.pressedGrid
    dst.set(rest)

    nx = seatEntry.nx
    nz = seatEntry.topNZ
    x0 = seatEntry.x0
    z0 = seatEntry.topZ0
    cell = seatEntry.cell
    depth = pressRes.depth

    for cIdx in range(len(contacts)):
        c = contacts[cIdx]
        if c.shape == "back" or c.load <= 0:
            continue
        preset = SOFT_CONTACT_SHAPES[c.shape] if c.shape else None
        rx = default(get(preset, "rx") if nil(c.radius) else c.radius, 0.22)
        rzB = default(get(preset, "rzBack") if nil(c.radius) else c.radius, rx)
        rzF = default(get(preset, "rzFront") if nil(c.radius) else c.radius, rx)
        skirt = max(0.08, 1.3 * depth)
        rMax = max(rx, rzB, rzF) + skirt

        _v0.set(c.at[0], c.at[1], c.at[2]).applyMatrix4(ctx.worldToPlace)
        cx = _v0.x
        cz = _v0.z
        i0 = max(0, math.floor(div(cx - rMax - x0, cell)))
        i1 = min(nx - 1, math.ceil(div(cx + rMax - x0, cell)))
        j0 = max(0, math.floor(div(cz - rMax - z0, cell)))
        j1 = min(nz - 1, math.ceil(div(cz + rMax - z0, cell)))
        qCore = 0.45 if not nil(c.radius) else default(get(preset, "core"), 0.72)
        aRef = math.sqrt(rx * 0.5 * (rzF + rzB))
        qRim = 1 + skirt / max(1e-4, aRef)
        invSpan = 1 / max(1e-4, qRim - qCore)
        p4 = nil(c.radius) and default(get(preset, "power"), 2) > 2.5
        cDepth = depth if c.shape == "buttock" else depth * 0.65

        for j in irange(j0, j1, last=True):
            gz = z0 + j * cell
            dz = gz - cz
            uz = div(abs(dz), rzF if dz >= 0 else rzB)
            uz2 = uz * uz
            row = j * nx
            for i in irange(i0, i1, last=True):
                idx = row + i
                baseY = rest[idx]
                if baseY == -math.inf:
                    continue
                gx = x0 + i * cell
                ux = div(abs(gx - cx), rx)
                ux2 = ux * ux
                q = math.sqrt(math.sqrt(ux2 * ux2 + uz2 * uz2)) if p4 else math.sqrt(ux2 + uz2)
                if q >= qRim:
                    continue
                fDip = 1 if q <= qCore else smooth5(1 - (q - qCore) * invSpan)
                yNew = baseY - cDepth * fDip
                if yNew < dst[idx]:
                    dst[idx] = yNew

    seatEntry.topGrid = dst
    rec.active = True
    rec.lastDepth = depth
    rec.lastCount = len(contacts)
    rec.lastX = c0.at[0]
    rec.lastZ = c0.at[2]

# ── Plan / Pose Resolution ───────────────────────────────────────────────────
def extractTiming(src, opts):
    _timingOut.since = default(get(get(src, "seatedInterval"), 0) if nil(got := get(src,
        "sitStart") if nil(got_2 := get(src, "sitAt") if nil(got_3 := get(src, "since") if nil(got_4 := get(opts,
        "since")) else got_4) else got_3) else got_2) else got, -math.inf)
    _timingOut.until = default(get(get(src, "seatedInterval"), 1) if nil(got_5 := get(src,
        "riseEnd") if nil(got_6 := get(src, "riseAt") if nil(got_7 := get(src, "until") if nil(got_8 := get(opts,
        "until")) else got_8) else got_7) else got_6) else got_5, math.inf)
    _timingOut.ramp = opts.ramp if get(opts, "ramp") is not undefined else get(src, "ramp")
    _timingOut.markStays = opts.markStays if get(opts, "markStays") is not undefined else get(src, "markStays")
    return _timingOut

def resolveSitterPose(src, t, until, opts):
    _sitterOut.figure = default(get(src, "figure") if nil(got := get(opts, "figure")) else got, None)
    if not src:
        _sitterOut.pose = None
        return _sitterOut
    # After release (`t > until`), anchor the contact footprint at the exact liftoff pose so
    # `pressSoft()` plays pure viscoelastic rebound (`depthLeft()`) from where the sitter rose!
    evalT = until if is_finite(until) and t > until else t

    if callable(src):
        _sitterOut.pose = src(evalT)
    elif callable(get(src, "pose")):
        if is_finite(until) and t > until and get(opts, "seatedPose"):
            _sitterOut.pose = opts.seatedPose
        elif truthy(get(src, "base")):
            buf = _poseScratchCache.get(src)
            if not buf:
                buf = clonePose(get(src, "base"))
                _poseScratchCache.set(src, buf)
            _sitterOut.pose = src.pose(evalT, buf)
        else:
            _sitterOut.pose = src.pose(evalT)
    elif get(src, "pose") and is_object(get(src, "pose")):
        _sitterOut.pose = opts.seatedPose if is_finite(until) and t > until and get(opts, "seatedPose") else get(src,
            "pose")
    elif truthy(get(src, "base")) and is_object(get(src, "base")):
        _sitterOut.pose = get(src, "base")
    elif get(src, "hips") or truthy(get(src, "root")) or truthy(get(src, "feet")):
        _sitterOut.pose = opts.seatedPose if is_finite(until) and t > until and get(opts, "seatedPose") else src
    else:
        _sitterOut.pose = None
    return _sitterOut

# ── Primary Public Entry Points (`pressSeat`, `pressBed`) ────────────────────
_statsScratch = Obj(sink=0, weight=0, mode="none")
_singleTimingOpts = Obj(since=-math.inf, until=math.inf, ramp=undefined, markStays=undefined, mass=None, mode="auto",
    syncDepth="auto", loadScale=1)

def pressSeat(planOrPose, seat=undefined, t=0, opts=undefined):
    """Presses `seat`'s soft surfaces using the real-weight body contacts of `planOrPose` at time `t` (s).

    Accepts a `planSitting()` plan, a `(t) => pose` function, a raw pose object, `{ figure, pose, since?, until? }`,
    or an array of multiple sitters on a shared sofa/bench.

    Hard seats (`softnessLevel <= 0`: wood, stone, metal) short-circuit immediately with 0.000 mm
    deformation, zero allocations (when `opts.out` is passed), and zero geometry dirtiness.
    """
    if opts is undefined:
        opts = None
    if not seat or not is_object(seat) or not get(seat, "isObject3D"):
        raise JsTypeError("pressSeat: expected a seat Three.js Object3D")
    if not is_number(t) or not is_finite(t):
        raise RangeError(f"pressSeat: time t must be finite (got {text(t)})")

    out = Obj(active=False, soft=False, depth=0, sink=0, contactsCount=0, meshesTouched=0,
        trianglesAdded=0) if nil(got := get(opts, "out")) else got

    # Hard-seat short-circuit: zero work, zero allocations, zero geometry dirtiness.
    if not isSoftThing(seat):
        out.active = False
        out.soft = False
        out.depth = 0
        out.sink = 0
        out.contactsCount = 0
        out.meshesTouched = 0
        out.trianglesAdded = 0
        return out

    set_length(_activeContacts, 0)
    maxSink = 0
    primaryFigure = default(get(opts, "figure"), None)

    if isinstance(planOrPose, list):
        poolOffset = 0
        for i in range(len(planOrPose)):
            item = at(planOrPose, i)
            if not item:
                continue
            itemOpts = merge(opts, get(item, "opts")) if get(item, "opts") else opts
            timing = extractTiming(item, itemOpts)
            src = resolveSitterPose(default(get(item, "plan"), item), t, timing.until, itemOpts)
            resolvedFig, pose = src.figure, src.pose
            figure = default(get(item, "figure"), resolvedFig)
            if not pose:
                continue
            if not primaryFigure and figure:
                primaryFigure = figure
            _singleTimingOpts.since = timing.since
            _singleTimingOpts.until = timing.until
            _singleTimingOpts.ramp = timing.ramp
            _singleTimingOpts.markStays = timing.markStays
            _singleTimingOpts.mass = default(get(itemOpts, "mass") if nil(get(item, "mass")) else get(item, "mass"),
                None)
            _singleTimingOpts.mode = default(get(itemOpts, "mode") if nil(get(item, "mode")) else get(item, "mode"),
                "auto")
            _singleTimingOpts.syncDepth = default(get(itemOpts, "syncDepth") if nil(get(item,
                "syncDepth")) else get(item, "syncDepth"), "auto")
            _singleTimingOpts.loadScale = default(get(itemOpts, "loadScale") if nil(get(item,
                "loadScale")) else get(item, "loadScale"), 1)
            sub = collectContactsInto(figure, pose, seat, _singleTimingOpts, [], False, _statsScratch)
            for k in range(len(sub)):
                _activeContacts.append(sub[k])
            if _statsScratch.sink > maxSink:
                maxSink = _statsScratch.sink
            poolOffset += len(sub)
        poolOffset
    elif truthy(planOrPose):
        timing = extractTiming(planOrPose, opts)
        src_2 = resolveSitterPose(planOrPose, t, timing.until, opts)
        figure, pose = src_2.figure, src_2.pose
        primaryFigure = figure
        if pose:
            _singleTimingOpts.since = timing.since
            _singleTimingOpts.until = timing.until
            _singleTimingOpts.ramp = timing.ramp
            _singleTimingOpts.markStays = timing.markStays
            _singleTimingOpts.mass = default(get(planOrPose, "mass") if nil(got_2 := get(opts, "mass")) else got_2,
                None)
            _singleTimingOpts.mode = default(get(planOrPose, "mode") if nil(got_3 := get(opts, "mode")) else got_3,
                "auto")
            _singleTimingOpts.syncDepth = default(get(planOrPose, "syncDepth") if nil(got_4 := get(opts,
                "syncDepth")) else got_4, "auto")
            _singleTimingOpts.loadScale = default(get(planOrPose, "loadScale") if nil(got_5 := get(opts,
                "loadScale")) else got_5, 1)
            collectContactsInto(figure, pose, seat, _singleTimingOpts, _activeContacts, True, _statsScratch)
            maxSink = _statsScratch.sink

    _pressOpts.t = t
    _pressOpts.space = "world"
    _pressOpts.maxEdge = default(get(opts, "maxEdge"), None)
    _pressOpts.recovery = default(get(opts, "recovery"), None)
    _pressOpts.markStays = get(opts, "markStays")
    _pressOpts.out = _pressRes

    pressSoft(seat, _activeContacts, _pressOpts)

    if primaryFigure and get(opts, "syncGarments") is not False:
        syncFigureSeatGrid(primaryFigure, seat, _activeContacts, _pressRes, t)

    out.active = _pressRes.active
    out.soft = True
    out.depth = _pressRes.depth
    out.sink = maxSink
    out.contactsCount = len(_activeContacts)
    out.meshesTouched = _pressRes.meshesTouched
    out.trianglesAdded = _pressRes.trianglesAdded
    return out

def pressBed(planOrPose, bed, t=0, opts=None):
    """Presses a bed/mattress (`createFeatherBed`, daybed, divan) under a sitting or lying figure.
    Automatically detects whether the figure is seated on the edge or lying along the mattress.
    """
    return pressSeat(planOrPose, bed, t, opts)

# ── Curved Armrest Surface Sampling & Hand Grounding ─────────────────────────
def triTopYAtXZ(ax, ay, az, bx, by, bz, cx, cy, cz, x, z):
    """2D vertical-ray triangle top-Y intersection in local XZ; returns `-Infinity` on miss."""
    minX = (ax if ax < cx else cx) if ax < bx else bx if bx < cx else cx
    if x < minX - 1e-6:
        return -math.inf
    maxX = (ax if ax > cx else cx) if ax > bx else bx if bx > cx else cx
    if x > maxX + 1e-6:
        return -math.inf
    minZ = (az if az < cz else cz) if az < bz else bz if bz < cz else cz
    if z < minZ - 1e-6:
        return -math.inf
    maxZ = (az if az > cz else cz) if az > bz else bz if bz > cz else cz
    if z > maxZ + 1e-6:
        return -math.inf
    det = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz)
    if abs(det) < 1e-11:
        return -math.inf
    inv = div(1, det)
    u = ((bz - cz) * (x - cx) + (cx - bx) * (z - cz)) * inv
    if u < -1e-5 or u > 1 + 1e-5:
        return -math.inf
    v = ((cz - az) * (x - cx) + (ax - cx) * (z - cz)) * inv
    if v < -1e-5 or u + v > 1 + 1e-5:
        return -math.inf
    return u * ay + v * by + (1 - u - v) * cy

def buildArmrestProfile(seat):
    cached = _armrestCache.get(seat)
    if cached:
        return cached

    seat.updateWorldMatrix(True, True)
    invSeat = T.Matrix4().copy(seat.matrixWorld).invert()
    toSeat = T.Matrix4()
    vA = T.Vector3()
    vB = T.Vector3()
    vC = T.Vector3()
    softTargets = softTargetsOf(seat)
    softSet = Set([tg.mesh for tg in softTargets])

    sides = [None, None]  # 0 = right (-X in seat space), 1 = left (+X in seat space)
    sideTris = [[], []]
    sideSoft = [False, False]

    # Measure overall horizontal span of the piece to distinguish side rolls from rear back rolls.
    seatBox = T.Box3()
    tmpBox = T.Box3()
    def fn(o, *_):
        if not get(o, "isMesh") or not o.visible or not get(get(o.geometry, "attributes"), "position"):
            return
        o.geometry.computeBoundingBox()
        tmpBox.copy(o.geometry.boundingBox).applyMatrix4(toSeat.multiplyMatrices(invSeat, o.matrixWorld))
        seatBox.union(tmpBox)
    seat.traverse(fn)
    sideMinAbsX = max(0.14, 0.45 * max(abs(seatBox.min.x), abs(seatBox.max.x)))

    def fn_2(o, *_):
        if not get(o, "isMesh") or not o.visible or not get(get(o.geometry, "attributes"), "position"):
            return
        nm = o.name if truthy(o.name) else ""
        isDedicatedArm = Regex("\\.(arm|armRoll|armRest|armPad)\\d*$", "i").test(nm)
        isWrapRoll = not isDedicatedArm and Regex("\\.(roll|wrap)\\d*$", "i").test(nm) and not Regex("backRoll",
            "i").test(nm)
        if not isDedicatedArm and not isWrapRoll:
            return
        o.updateWorldMatrix(True, False)
        toSeat.multiplyMatrices(invSeat, o.matrixWorld)
        pos = o.geometry.attributes.position
        idx = o.geometry.index
        nTri = math.floor(idx.count / 3) if idx else math.floor(pos.count / 3)
        if nTri == 0:
            return

        isSoftMesh = softSet.has(o)
        for t in range(nTri):
            ia = idx.getX(3 * t) if idx else 3 * t
            ib = idx.getX(3 * t + 1) if idx else 3 * t + 1
            ic = idx.getX(3 * t + 2) if idx else 3 * t + 2
            vA.fromBufferAttribute(pos, ia).applyMatrix4(toSeat)
            vB.fromBufferAttribute(pos, ib).applyMatrix4(toSeat)
            vC.fromBufferAttribute(pos, ic).applyMatrix4(toSeat)
            tx = (vA.x + vB.x + vC.x) / 3
            tz = (vA.z + vB.z + vC.z) / 3
            # For wrap-around sofa/tub rolls, keep only side arm wings (exclude rear back rail).
            if isWrapRoll and (abs(tx) < sideMinAbsX or tz < seatBox.min.z + 0.14):
                continue
            if abs(tx) < 0.08:
                continue
            sIdx = 0 if tx < 0 else 1
            sideTris[sIdx].extend([vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z])
            if isSoftMesh:
                put(sideSoft, sIdx, True)
    seat.traverse(fn_2)

    for sIdx in range(2):
        raw = sideTris[sIdx]
        if length(raw) == 0:
            continue
        allTris = Float32Array(raw)
        minX = math.inf
        maxX = -math.inf
        minY = math.inf
        maxY = -math.inf
        minZ = math.inf
        maxZ = -math.inf
        for k in range(0, len(allTris), 3):
            vx = allTris[k]
            vy = at(allTris, k + 1)
            vz = at(allTris, k + 2)
            if vx < minX:
                minX = vx
            if vx > maxX:
                maxX = vx
            if vy < minY:
                minY = vy
            if vy > maxY:
                maxY = vy
            if vz < minZ:
                minZ = vz
            if vz > maxZ:
                maxZ = vz

        # Pre-sample 1D armrest curve (centerX, topY, width) every 1 cm along [minZ, maxZ].
        nZ = max(8, math.ceil((maxZ - minZ) / 0.01) + 1)
        curveY = js_fill(Float32Array(nZ), -math.inf)
        curveX = Float32Array(nZ)
        curveW = Float32Array(nZ)
        nX = 9
        for j in range(nZ):
            gz = minZ + div(j, nZ - 1) * (maxZ - minZ)
            bestY = -math.inf
            hitMinX = math.inf
            hitMaxX = -math.inf
            for ix in range(nX):
                gx = minX + (ix + 0.5) / nX * (maxX - minX)
                yHere = -math.inf
                for k in range(0, len(allTris), 9):
                    y = triTopYAtXZ(allTris[k], allTris[k + 1], allTris[k + 2], allTris[k + 3], allTris[k + 4],
                        allTris[k + 5], allTris[k + 6], allTris[k + 7], allTris[k + 8], gx, gz)
                    if y > yHere:
                        yHere = y
                if yHere > -math.inf:
                    if gx < hitMinX:
                        hitMinX = gx
                    if gx > hitMaxX:
                        hitMaxX = gx
                    if yHere > bestY:
                        bestY = yHere
            curveY[j] = bestY
            curveX[j] = 0.5 * (hitMinX + hitMaxX) if is_finite(hitMinX) else 0.5 * (minX + maxX)
            curveW[j] = max(0.025, hitMaxX - hitMinX) if is_finite(hitMinX) else maxX - minX
        put(sides, sIdx, Obj(tris=allTris, minX=minX, maxX=maxX, minY=minY, maxY=maxY, minZ=minZ, maxZ=maxZ, nZ=nZ,
            curveY=curveY, curveX=curveX, curveW=curveW, soft=sideSoft[sIdx]))

    cached = sides
    _armrestCache.set(seat, cached)
    return cached

def sampleArmCurveY(prof, z):
    u = clamp((z - prof.minZ) / max(1e-5, prof.maxZ - prof.minZ), 0, 1) * (prof.nZ - 1)
    i0 = math.floor(u)
    i1 = min(prof.nZ - 1, i0 + 1)
    f = u - i0
    y0 = prof.curveY[i0]
    y1 = prof.curveY[i1]
    if y0 == -math.inf and y1 == -math.inf:
        return -math.inf
    if y0 == -math.inf:
        return y1
    if y1 == -math.inf:
        return y0
    return y0 + (y1 - y0) * f

def sampleArmCurveX(prof, z):
    u = clamp((z - prof.minZ) / max(1e-5, prof.maxZ - prof.minZ), 0, 1) * (prof.nZ - 1)
    i0 = math.floor(u)
    i1 = min(prof.nZ - 1, i0 + 1)
    f = u - i0
    return prof.curveX[i0] + (prof.curveX[i1] - prof.curveX[i0]) * f

def normalizeArmSide(side):
    if side == 0 or side == "right" or side == "R" or side == -1:
        return 0
    if side == 1 or side == "left" or side == "L" or side == 1:
        return 1
    raise RangeError(f"armrestSurfaceAt: side must be 'right'/0/-1 or 'left'/1/+1 (got {text(side)})")

def armrestSurfaceAt(seat, side, zOrPoint, opts=None):
    """Samples the real drawn curved armrest top surface of `seat` on `side` (`'right'`/0 or `'left'`/1)
    at seat-local forward offset `z` or world position `[wx, wy, wz]`.
    Returns `{ found, side, x, y, z, worldPos, slope, pitch, width, minX, maxX, minZ, maxZ, soft }` or `null`.
    """
    if not seat or not is_object(seat) or not get(seat, "isObject3D"):
        raise JsTypeError("armrestSurfaceAt: expected a seat Three.js Object3D")
    sIdx = normalizeArmSide(side)
    sides = buildArmrestProfile(seat)
    prof = at(sides, sIdx)
    if not prof:
        return None

    seat.updateWorldMatrix(True, False)
    lx = None
    lz = 0
    if is_number(zOrPoint):
        if not is_finite(zOrPoint):
            raise RangeError(f"armrestSurfaceAt: z must be finite (got {text(zOrPoint)})")
        lz = zOrPoint
    elif isinstance(zOrPoint, list) or get(zOrPoint, "isVector3"):
        _invMat.copy(seat.matrixWorld).invert()
        if isinstance(zOrPoint, list):
            _v0.set(zOrPoint[0], zOrPoint[1], zOrPoint[2])
        else:
            _v0.copy(zOrPoint)
        _v0.applyMatrix4(_invMat)
        lx = _v0.x
        lz = _v0.z
    else:
        raise JsTypeError("armrestSurfaceAt: expected numeric z or world point [x, y, z]")

    marginX = default(get(opts, "margin"), 0.065)
    marginZ = default(get(opts, "marginZ"), 0.025)
    if get(opts, "clampZ"):
        lz = clamp(lz, prof.minZ + 0.015, prof.maxZ - 0.015)
    elif lz < prof.minZ - marginZ or lz > prof.maxZ + marginZ:
        return None

    cx = sampleArmCurveX(prof, lz)
    if lx is not None and not get(opts, "ignoreX"):
        if lx < prof.minX - marginX or lx > prof.maxX + marginX:
            return None

    yTop = sampleArmCurveY(prof, lz)
    if not is_finite(yTop) or yTop == -math.inf:
        return None

    dz = 0.015
    yBack = sampleArmCurveY(prof, clamp(lz - dz, prof.minZ + 0.005, prof.maxZ - 0.005))
    yFwd = sampleArmCurveY(prof, clamp(lz + dz, prof.minZ + 0.005, prof.maxZ - 0.005))
    span = max(1e-4, clamp(lz + dz, prof.minZ + 0.005, prof.maxZ - 0.005) - clamp(lz - dz, prof.minZ + 0.005,
        prof.maxZ - 0.005))
    slope = (yFwd - yBack) / span if is_finite(yFwd) and is_finite(yBack) else 0
    pitch = -math.atan(clamp(slope, -1.0, 1.0))

    _v1.set(cx, yTop, lz).applyMatrix4(seat.matrixWorld)
    return Obj(found=True, side=sIdx, x=cx, y=yTop, z=lz, worldPos=[_v1.x, _v1.y, _v1.z], slope=slope, pitch=pitch,
        width=prof.maxX - prof.minX, minX=prof.minX, maxX=prof.maxX, minZ=prof.minZ, maxZ=prof.maxZ, soft=prof.soft)

def predictArmJointsRootLocal(figure, pose, i, goalLocal, swivel, pitch, localYaw, roll, shOut, elOut, wrOut):
    """Exact arm IK matching `figures.js` + `seat_postures.js` (`predictArmLocal`), zero-GC."""
    side = 1 if i else -1
    s = default(get(get(figure, "dims"), "scale"), 1)
    h = pose.hips or Obj()
    shX = default(get(get(figure, "dims"), "shoulderX"), 0.195 * s)
    eDrop = 0.035 if get(get(figure, "dims"), "articulated") else 0
    l1 = (RIG.upperArm + eDrop) * s
    l2 = (RIG.forearm - eDrop) * s

    computeTorsoFrames(pose)
    _v0.set(0, (RIG.lumbarY + div(pose.chestLift or 0, s)) * s, 0).applyQuaternion(_qLum)
    _v1.set(side * shX, (RIG.shoulderY - RIG.lumbarY) * s, 0).applyQuaternion(_qThor)
    shOut.set((h.dx or 0) + _v0.x + _v1.x, (h.dy or 0) + _v0.y + _v1.y, (h.dz or 0) + _v0.z + _v1.z)

    _qAux0.setFromEuler(_e0.set(pitch, localYaw, roll, "YXZ"))
    _vAux0.set(0, -0.0205 * s, 0.055 * s).applyQuaternion(_qAux0)
    _vAux1.set(goalLocal.x - _vAux0.x, goalLocal.y - _vAux0.y, goalLocal.z - _vAux0.z)

    _armOpts.torsoQuat.copy(_qThor)
    _armOpts.softZone = 0.004 * (l1 + l2)
    solve2BoneSoftIK(shOut, _vAux1, l1, l2, -side * (0.28 + (swivel or 0)), _armOpts, _armOut)

    wrOut.set(_armOut.end[0], _armOut.end[1], _armOut.end[2])
    elOut.set(_armOut.mid[0], _armOut.mid[1], _armOut.mid[2])

    relaxed = not nil(get(figure, "standingSwivel")) and abs(figure.standingSwivel + 0.08) < 0.05
    if relaxed:
        _vAux0.subVectors(wrOut, shOut)
        len_ = max(1e-5, _vAux0.length())
        _vAux0.divideScalar(len_)
        along = (l1 * l1 - l2 * l2 + len_ * len_) / (2 * len_)
        rad = math.sqrt(max(0, l1 * l1 - along * along))
        _qAux0.copy(_qThor).invert()
        _vAux2.copy(_vAux0).applyQuaternion(_qAux0)
        _qAux1.setFromUnitVectors(_restDir, _vAux2)
        _vAux3.copy(_restPoleL if side > 0 else _restPoleR).applyQuaternion(_qAux1)
        if swivel:
            _vAux3.applyAxisAngle(_vAux2, side * swivel)
        _vAux3.applyQuaternion(_qThor).normalize()
        elOut.copy(shOut).addScaledVector(_vAux0, along).addScaledVector(_vAux3, rad)

def groundSeatedHands(figure, pose, seat, opts=undefined):
    """Grounds a seated figure's hands and forearms cleanly onto `seat`'s real curved armrests
    (matching `armrestSurfaceAt()` height and tangent pitch, `gap <= 3 mm`, `0` wood penetration).
    Hands already resting inward on thighs/lap are left untouched unless `opts.target === 'armrest'`.
    """
    if opts is undefined:
        opts = Obj()
    if not pose or not isinstance(pose.hands, list) or not get(seat, "isObject3D"):
        return pose
    sides = buildArmrestProfile(seat)
    if not at(sides, 0) and not at(sides, 1):
        return pose if opts.inPlace else clonePose(pose)

    outPose = pose if opts.inPlace else clonePose(pose)
    s = default(get(get(figure, "dims"), "scale"), 1)
    stageMat = stageMatrixOf(figure, seat)
    root = outPose.root if truthy(outPose.root) else Obj(x=0, y=0, z=0, yaw=0)
    forearmR = 0.044 * s
    shLoc = T.Vector3()
    elLoc = T.Vector3()
    wrLoc = T.Vector3()
    goalLoc = T.Vector3()
    ptW = T.Vector3()
    elW = T.Vector3()
    wrW = T.Vector3()
    qHand = T.Quaternion()

    seat.updateWorldMatrix(True, False)
    invSeat = T.Matrix4().copy(seat.matrixWorld).invert()

    for i in range(2):
        prof = at(sides, i)
        hSpec = at(outPose.hands, i)
        if not prof or not get(hSpec, "pos"):
            continue
        isArt = bool(get(get(get(figure, "hands"), i), "articulated"))
        palmDrop = (0.0175 if isArt else PALM_BOTTOM_RIG + 0.0008) * s

        stageToWorld(stageMat, hSpec.pos[0], hSpec.pos[1], hSpec.pos[2], ptW)
        curLocal = ptW.clone().applyMatrix4(invSeat)
        curCenterX = sampleArmCurveX(prof, clamp(curLocal.z, prof.minZ, prof.maxZ))
        # Only ground hands over/near the armrest unless caller explicitly requests `target: 'armrest'`.
        if opts.target != "armrest" and abs(curLocal.x - curCenterX) > 0.11 * s:
            continue

        side = 1 if i else -1
        zMinRest = prof.minZ + 0.05
        zMaxRest = prof.maxZ - 0.055  # keep palm ahead of rear riser and before steep front scroll drop
        zBase = clamp(curLocal.z, zMinRest, zMaxRest)
        zCandidates = [clamp(zBase - 0.02, zMinRest, zMaxRest), zBase, clamp(zBase - 0.05, zMinRest, zMaxRest),
            clamp(zBase - 0.08, zMinRest, zMaxRest), clamp(0.5 * (zMinRest + zMaxRest) + 0.04, zMinRest, zMaxRest)]
        swivels = [-0.30, -0.22, -0.14, -0.06, 0.0, 0.08, 0.16, 0.24, 0.34, 0.44]
        localYaw = -side * 0.05

        best = None
        for zi in range(len(zCandidates)):
            zTry = zCandidates[zi]
            surf = armrestSurfaceAt(seat, i, zTry, Obj(clampZ=True))
            if not surf:
                continue
            # Follow local armrest slope gently (avoid over-bending wrist on steep scroll tips).
            handPitch = clamp(surf.pitch, -0.24, 0.28)
            # On flat armrests (pitch ~ 0), mitt underside sits ~5 mm lower below grasp; articulated hands use exact palmDrop.
            flatBoost = 0 if isArt else 0.005 * max(0, 1 - abs(handPitch) / 0.22) * s
            goalW = [surf.worldPos[0], surf.worldPos[1] + palmDrop + flatBoost, surf.worldPos[2]]
            # Convert goalW to stage space if stage has non-identity matrix.
            if stageMat:
                _v0.set(goalW[0], goalW[1], goalW[2]).applyMatrix4(stageMat.clone().invert())
                put(goalW, 0, _v0.x)
                put(goalW, 1, _v0.y)
                put(goalW, 2, _v0.z)
            stagePointToRootLocalXYZ(root, goalW[0], goalW[1], goalW[2], goalLoc)

            for wi in range(len(swivels)):
                sw = swivels[wi]
                predictArmJointsRootLocal(figure, outPose, i, goalLoc, sw, handPitch, localYaw, 0, shLoc, elLoc, wrLoc)
                # Reject unnaturally high elbows or elbows behind shoulder.
                if elLoc.y > shLoc.y - 0.12 * s:
                    continue
                rootLocalToWorld(root, elLoc.x, elLoc.y, elLoc.z, stageMat, elW)
                rootLocalToWorld(root, wrLoc.x, wrLoc.y, wrLoc.z, stageMat, wrW)

                # Measure forearm clearance against the actual curved armrest profile at 6 stations!
                minClear = math.inf
                sumGap = 0
                samples = 0
                for k in range(5 + 1):
                    f = div(k, 5)
                    fx = elW.x + (wrW.x - elW.x) * f
                    fy = elW.y + (wrW.y - elW.y) * f
                    fz = elW.z + (wrW.z - elW.z) * f
                    aHit = armrestSurfaceAt(seat, i, [fx, fy, fz], Obj(margin=0.085))
                    if not aHit:
                        continue
                    clear = fy - forearmR - aHit.worldPos[1]
                    if clear < minClear:
                        minClear = clear
                    if clear > 0:
                        sumGap += clear
                    samples += 1
                # Check palm tip clearance slightly ahead (+5 cm along fingers) against front armrest scroll.
                fwdHit = armrestSurfaceAt(seat, i, zTry + 0.05, Obj(marginZ=0.06))
                if fwdHit:
                    tipY = surf.worldPos[1] + 0.001 - 0.05 * math.sin(handPitch)
                    tipClear = tipY - fwdHit.worldPos[1]
                    if tipClear < minClear:
                        minClear = tipClear
                meanGap = sumGap / samples if samples > 0 else 0.05
                pen = -minClear if minClear < 0 else 0
                # Prefer 0 penetration, tight forearm-to-armrest conformance, low natural elbow flare.
                score = -pen * 400 - meanGap * 6 - abs(sw) * 0.25 - abs(zTry - zBase) * 0.4
                if not best or score > best.score:
                    best = Obj(score=score, goalW=goalW, handPitch=handPitch, sw=sw, minClear=minClear, meanGap=meanGap,
                        zTry=zTry)

        if best:
            qHand.setFromEuler(_e0.set(best.handPitch, (root.yaw or 0) + localYaw, 0, "YXZ"))
            outPose.hands[i] = merge(hSpec, pos=slice_of(best.goalW), quat=[qHand.x, qHand.y, qHand.z, qHand.w],
                swivel=best.sw, hold=1, roll=0, floor=None)
    return outPose

# ── Exact Contact Gap / Penetration & Hand-Support Measurement Helper ────────
def measureHandSupport(figure, pose, seat, stageMat):
    """Measures hand & forearm support against curved armrests, thighs, cushions, or the other hand."""
    s = default(get(get(figure, "dims"), "scale"), 1)
    b = get(figure, "build") or 1
    root = get(pose, "root") or Obj(x=0, y=0, z=0, yaw=0)
    fill = 0.94 + 0.06 * b
    coatPad = 0.024 * s if get(figure, "garments") else 0.005 * s
    results = []
    if not isinstance(get(pose, "hands"), list) or length(pose.hands) < 2:
        return Obj(hands=results, maxHandGap=0, maxHandPenetration=0, handSupportOk=True)

    # Precompute both legs' world hip->knee segments for thigh/lap support measurement.
    legHips = [T.Vector3(), T.Vector3()]
    legKnees = [T.Vector3(), T.Vector3()]
    tmpAnk = T.Vector3()
    for li in range(2):
        predictLegRootLocal(figure, pose, li, _lHip, _lKnee, tmpAnk)
        rootLocalToWorld(root, _lHip.x, _lHip.y, _lHip.z, stageMat, legHips[li])
        rootLocalToWorld(root, _lKnee.x, _lKnee.y, _lKnee.z, stageMat, legKnees[li])

    handWorlds = [T.Vector3(), T.Vector3()]
    for i in range(2):
        hp = get(at(pose.hands, i), "pos")
        if truthy(hp):
            stageToWorld(stageMat, hp[0], hp[1], hp[2], handWorlds[i])

    softSeat = isSoftThing(seat)
    maxGap = 0
    maxPen = 0
    maxRigidArmPen = 0

    for i in range(2):
        hp = get(at(pose.hands, i), "pos")
        if not hp:
            continue
        hw = handWorlds[i]
        palmBottomY = hw.y - PALM_BOTTOM_RIG * s

        # Cross-check against actual drawn palm vertices near `(hw.x, hw.z)` when figure holds this pose.
        # Restricting to the palm contact zone avoids confusing fingertips draping cleanly over the
        # front scroll of a curved armrest with palm penetration at the palm's Z coordinate.
        handGroup = get(get(get(figure, "arms"), i), "end")
        if handGroup and get(get(get(get(figure, "state"), "hands"), i), "wrist"):
            handGroup.updateWorldMatrix(True, True)
            wr = figure.state.hands[i].wrist
            if wr.distanceTo(hw) < 0.10 * s:
                palmMinY = math.inf
                def fn(m, *_):
                    nonlocal palmMinY
                    if not get(m, "isMesh") or not get(get(m.geometry, "attributes"), "position"):
                        return
                    posAttr = m.geometry.attributes.position
                    for k in irange(posAttr.count):
                        _v0.fromBufferAttribute(posAttr, k).applyMatrix4(m.matrixWorld)
                        if math.hypot(_v0.x - hw.x, _v0.z - hw.z) <= 0.045 * s and _v0.y < palmMinY:
                            palmMinY = _v0.y
                handGroup.traverse(fn)
                if is_finite(palmMinY) and abs(hw.y - palmMinY - PALM_BOTTOM_RIG * s) < 0.025 * s:
                    palmBottomY = palmMinY

        bestOn = "floating"
        bestGap = math.inf
        bestPen = 0
        armrestY = None
        isRigidArm = False

        def consider(kind, surfY, rigidArm=False):
            nonlocal bestOn, bestGap, bestPen, isRigidArm
            if not is_finite(surfY) or surfY == -math.inf:
                return
            gap = max(0, palmBottomY - surfY)
            pen = max(0, surfY - palmBottomY)
            err = gap + pen * 0.5
            curErr = bestGap + bestPen * 0.5
            if err < curErr:
                bestOn = kind
                bestGap = gap
                bestPen = pen
                isRigidArm = rigidArm

        # 1. Curved armrest top surface directly beneath the hand.
        armHit = armrestSurfaceAt(seat, 1 - i, [hw.x, hw.y, hw.z],
            Obj(margin=0.055)) if nil(got := armrestSurfaceAt(seat, i, [hw.x, hw.y, hw.z], Obj(margin=0.065))) else got
        if armHit:
            armrestY = armHit.worldPos[1]
            consider("armrest", armHit.worldPos[1], not armHit.soft)

        # 2. Sitter's own thighs / knees / lap directly beneath the hand.
        for li in range(2):
            H = legHips[li]
            K = legKnees[li]
            dx = K.x - H.x
            dz = K.z - H.z
            len2 = dx * dx + dz * dz
            t = clamp(((hw.x - H.x) * dx + (hw.z - H.z) * dz) / len2, -0.08, 1.08) if len2 > 1e-6 else 0.5
            px = H.x + dx * t
            py = H.y + (K.y - H.y) * t
            pz = H.z + dz * t
            lat = math.hypot(hw.x - px, hw.z - pz)
            thR = (0.089 - 0.014 * clamp(t, 0, 1)) * fill * s + coatPad
            if lat <= thR + 0.045 * s:
                crown = math.sqrt(max(0, thR * thR - lat * lat)) if lat < thR else thR * 0.5
                consider("thigh", py + crown, False)

        # 3. Soft seat cushion surface beneath the hand (e.g., hand resting beside thigh on sofa/bed).
        if softSeat:
            cushY = sampleSoftSurfaceWorldY(seat, hw.x, hw.z, Obj(pressed=True))
            if is_finite(cushY):
                consider("cushion", cushY, False)

        # 4. Other hand (folded / wrist lap rest).
        otherW = at(handWorlds, 1 - i)
        if get(at(pose.hands, 1 - i), "pos") and math.hypot(hw.x - otherW.x, hw.z
                - otherW.z) <= 0.095 * s and hw.y > otherW.y:
            consider("hand", otherW.y + 0.014 * s, False)

        if not is_finite(bestGap):
            bestGap = math.inf

            bestOn = "floating"
        if bestGap > HAND_SUPPORT_LIMIT:
            bestOn = "floating"
        if bestGap > maxGap:
            maxGap = bestGap
        if bestPen > maxPen:
            maxPen = bestPen
        if isRigidArm and bestPen > maxRigidArmPen:
            maxRigidArmPen = bestPen

        results.append(Obj(side="right" if i == 0 else "left", on=bestOn, palmBottomY=palmBottomY, armrestY=armrestY,
            gap=bestGap, penetration=bestPen))

    return Obj(hands=results, maxHandGap=maxGap, maxHandPenetration=maxPen, handSupportOk=maxGap <= HAND_SUPPORT_LIMIT
        and maxRigidArmPen <= 0.003)

def measureSeatContact(figure, pose, seat, opts=undefined):
    """Measures exact geometric agreement between `figure`'s posed seat contact plane and `seat`'s
    live deformed cushion surface directly beneath the hips via vertical ray-triangle intersection,
    plus seated hand/forearm support against curved armrests, thighs, or cushions.
    """
    if opts is undefined:
        opts = Obj()
    if not seat or not get(seat, "isObject3D"):
        raise JsTypeError("measureSeatContact: expected a seat Object3D")
    s = default(get(get(figure, "dims"), "scale"), 1)
    b = get(figure, "build") or 1
    seatDrop = RIG.seatDrop * s if nil(got := get(get(figure, "dims"), "seatDrop")) else got
    stageMat = stageMatrixOf(figure, seat)
    root = get(pose, "root") or Obj(x=0, y=0, z=0, yaw=0)
    hips = get(pose, "hips") or Obj(dx=0, dy=0, dz=0)
    hipW = rootLocalToWorld(root, hips.dx or 0, hips.dy or 0, hips.dz or 0, stageMat, _v2).clone()
    seatContactY = hipW.y - seatDrop
    handInfo = measureHandSupport(figure, pose, seat, stageMat)

    if not isSoftThing(seat):
        return merge(Obj(soft=False, restSurfaceY=None, pressedSurfaceY=None, seatContactY=seatContactY, dentDepth=0,
            expectedSink=0, gap=0, penetration=0), handInfo)

    restSurfaceY = sampleSoftSurfaceWorldY(seat, hipW.x, hipW.z, Obj(pressed=False))
    pressedSurfaceY = sampleSoftSurfaceWorldY(seat, hipW.x, hipW.z, Obj(pressed=True))
    dentDepth = max(0, restSurfaceY - pressedSurfaceY) if is_finite(restSurfaceY) and is_finite(pressedSurfaceY) else 0
    mass = figureMassOf(figure, default(opts.mass, None))
    expectedSink = seatSinkOf(seat, Obj(load=mass * GRAVITY * 0.80, area=SOFT_CONTACT_SHAPES.buttock.area * s * s * b))
    gap = max(0, seatContactY - pressedSurfaceY) if is_finite(pressedSurfaceY) else 0
    penetration = max(0, pressedSurfaceY - seatContactY) if is_finite(pressedSurfaceY) else 0

    return merge(Obj(soft=True, restSurfaceY=restSurfaceY, pressedSurfaceY=pressedSurfaceY, seatContactY=seatContactY,
        dentDepth=dentDepth, expectedSink=expectedSink, gap=gap, penetration=penetration), handInfo)

