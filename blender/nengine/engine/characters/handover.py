# SPDX-License-Identifier: MIT
# Translated from src/characters/handover.js. Do not edit.
"""NEngine Hand-to-Hand Handover — Planner & Audit

Plans a seek-safe, frame-pure handover of any passable prop (`anchorsOf(prop).grips` or
`passPointsOf(prop)`) within clear bounds: heights within 35 cm, partners turned <= 60 deg from
each other, upright props kept upright (liquid-bearing props never tilt > 8 deg), start
orientation honoured for chains and hand-backs, and wrists kept within comfortable real-life
limits (<= 16 deg extension, <= 34 deg flexion, <= 12 deg radial/ulnar deviation) by adjusting
the meeting point, elbow height, forearm pronation/supination, and subtle trunk lean.

Hot tea and cup-with-saucer handovers automatically bring a supportive second hand near the
saucer/base. After releasing, the giver's open hand lingers briefly before returning to rest;
rigid glasses and bottles decelerate nearly vertically onto a lay target, stabilize briefly,
and release laterally.
"""
import math
from ..js import (Float64Array, Map, Obj, RangeError, Regex, at as js_at, default, div, fields, filter_with, fixed,
    fold, freeze_data, get, includes, index_of, irange, iround, is_finite, is_number, is_object, length, merge, nil,
    number, push as js_push, put, same, sign, slice_of, sort, take, text, truthy, u32, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, DEG, pi, hash01)
from ..kinematics.springs import minJerk
from ..kinematics.index import planReachDuration
from ..library.anchors import anchorsOf, anchorPoint
from ..library.pass_points import passPointsOf
from .figures import resolveHandShape
from .pose_schema import createPoseBuffer
from .hand_model import (HAND_FORM, createHandFrame, solveHandFrame, fingertipPadTo, createHandShapeBuffer,
    copyHandShape, clampHandJoints, clearThumb, readHandShape, handShapeFromJoints)
from .hand_motion import planHandTransition, gripAperture
from .hand_grasp import graspGap
from .pass_grips import OPEN_HAND, passRoles, gripFrom
from .motions import createGripBinding, evalCosCruise, carryPoint
from .prop_choreography import (createHold, comfortSpin, leanToReach, copyPose, placeKey, evalBodyFrames,
    createBodyFrames, rootSpace, createScore, tryPoses, armAngles, handQuat)
from .activity_kit import minJerkWindow, applyGazeToward, setPropStageTransform
from .arm_posture import readArmPosture, auditArmPosture
from .body_outline import createBodyOutline, armDepth
from ..validation.motion_continuity import auditHandFlips
from ..validation.motion_envelope import auditMotionEnvelope
from ..validation.geometry import distSegmentSegmentSq, distSegmentOBBSq, packOBB, OBB_STRIDE
from ..validation.proof import withChecked

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)

def Q():
    return T.Quaternion()
UP = freeze_data(V(0, 1, 0))

# Public limits for `planHandover` and `auditHandover`.
HANDOVER_LIMITS = freeze_data(Obj(maxGraspGap=0.008, minShared=0.06, maxShared=0.95, maxSharedMove=0.002,
    minApertureGain=0.008, releaseDist=0.004, maxPropAccel=60, maxPropStepSpeed=0.45, maxPropSpeed=1.85,
    maxPropTurnStep=0.42, maxPropTurnSpeed=13, maxLayError=0.003, maxLayTiltError=0.06, maxLean=0.35,
    maxHeightDiff=0.35, maxTurnAway=60 * DEG, maxUprightTilt=8 * DEG, pullBackDist=0.06, openStillDur=0.12,
    releaseHangDur=0.34, layTilt=0.26, layDropDur=0.10, layOpenLead=0.36, rigidLayStabilize=0.52, offerTakeShare=0.50,
    maxWristExtend=16 * DEG, maxWristFlex=34 * DEG, maxWristDev=12 * DEG))

PULL_DUR = 0.16
LAY_CLEAR_DUR = 0.14
TAKE_MOVE_LAG = 0.14
PEAK_SPIN_RATE = 205
REACH_RESIDUAL = 0.0025
SWIVELS = freeze_data([-0.98, -0.70, -0.42, -0.14, 0.14, 0.26, 0.38])
CYL_SPINS = freeze_data([i * pi / 8 for i in range(16)])
EDGE_SPINS = freeze_data([0])
SUPPORT_CUPPED = freeze_data([v * DEG for v in [8, 26, 12, 18, 22, 4, 28, 14, 28, 1, 32, 16, 34, -1, 35, 18, 38, -4, 34,
    18, 16]])

# Module-level scratch so `handover.js` adds zero allocations inside pose / propAt / apply.
_vA = V()
_vB = V()
_vC = V()
_vD = V()
_vE = V()
_vF = V()
_qA = Q()
_qB = Q()
_qC = Q()
_qD = Q()
_mA = T.Matrix4()
_obb = Float64Array(OBB_STRIDE)
_obb2 = Float64Array(OBB_STRIDE)
_auditShape = createHandShapeBuffer()
_wrist = Obj(flex=0, dev=0, twist=0, elbow=0)
_arm = Obj(across=0, abduction=0, flexion=0, extension=0, inside=0, drawnIn=0, goesOut=0, level=0, raised=0, behind=0)

def finite3(x=undefined, y=undefined, z=undefined):
    return is_finite(x) and is_finite(y) and is_finite(z)

def finiteVec(v):
    return bool(v) and finite3(v.x, v.y, v.z)

def finiteQuat(q):
    return bool(q) and is_finite(q.x) and is_finite(q.y) and is_finite(q.z) and is_finite(q.w)

def toVec3Raw(p, out=undefined):
    if out is undefined:
        out = V()
    return out.set(p[0], p[1], p[2]) if isinstance(p, list) else out.copy(p)

def isSeatedPose(fig, p):
    return p.hips.dy < fig.dims.hipRest - 0.18

def gripLocal(hold, out=undefined):
    if out is undefined:
        out = V()
    return out.copy(hold.at).multiply(hold.prop.scale)

def solvedQuat(fig, h, out=undefined):
    if out is undefined:
        out = Q()
    return out.copy(fig.root.quaternion).multiply(fig.arms[h].end.quaternion)

def segDist(a, b, c, d):
    return math.sqrt(distSegmentSegmentSq(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z, d.x, d.y, d.z))

def obbDist(a, b, obb):
    return math.sqrt(distSegmentOBBSq(a.x, a.y, a.z, b.x, b.y, b.z, obb, 0))

def packPropOBB(box, pos, quat, scale, out=undefined):
    if out is undefined:
        out = _obb
    return packOBB(box.min.x, box.min.y, box.min.z, box.max.x, box.max.y, box.max.z, _mA.compose(pos, quat,
        scale).elements, out, 0)

def freezeKey(pos, quat, hold, swivel, shape, roll=undefined):
    if roll is undefined:
        roll = 0
    return freeze_data(Obj(ref="stage", pos=freeze_data([pos.x, pos.y, pos.z]), quat=freeze_data([quat.x, quat.y,
        quat.z, quat.w]) if quat else None, hold=hold, swivel=swivel, carry=0, roll=roll, floor=None, shape=shape))

def radialPush(pt, root, r):
    dx = pt.x - root.x
    dz = pt.z - root.z
    d = math.hypot(dx, dz)
    if d < r and d > 1e-4:
        pt.x = root.x + dx * r / d
        pt.z = root.z + dz * r / d
    return pt

def readVec3(p, label=undefined, out=undefined):
    if out is undefined:
        out = V()
    if isinstance(p, list) and len(p) >= 3 and finite3(p[0], p[1], p[2]):
        return out.set(p[0], p[1], p[2])
    if truthy(p) and is_object(p) and finiteVec(p):
        return out.set(get(p, "x"), get(p, "y"), get(p, "z"))
    raise RangeError(f"planHandover: {text(label)} must be a finite [x, y, z] or Vector3")

def readQuat(q, label):
    if finiteQuat(q) and q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w > 1e-8:
        return Q().set(q.x, q.y, q.z, q.w).normalize()
    raise RangeError(f"planHandover: {text(label)} must be a finite non-zero Quaternion")

def evalBase(base, t=undefined, label="base", hand=undefined):
    if hand is undefined:
        hand = 0
    p = base(t) if callable(base) else base
    if not get(p, "root") or not p.hips or not get(get(p.hands, hand), "pos") or not finite3(p.root.x,
            p.root.y if truthy(p.root.y) else 0, p.root.z) or not finite3(*p.hands[hand].pos):
        raise RangeError(f"planHandover: {label} must supply a valid pose with finite root and hands[{text(hand)}].pos")
    return p

def resolveGrip(prop, grip, passInfo):
    if not passInfo.passable or not truthy(passInfo.grips) or length(passInfo.grips) < 2:
        raise RangeError(f"planHandover: {text(passInfo.reason or f"{text(get(prop, "name") or "prop")} needs at least two grip anchors")}")
    grips = passInfo.grips
    frame = grips[grip] if is_number(grip) else next((g for g in grips if same(g.name, grip)), undefined)
    if not frame:
        raise RangeError(f"planHandover: {text(prop.name)} has no grip \"{text(grip)}\"")
    return frame

def isSpillable(prop, passInfo=None):
    if get(passInfo, "spillable"):
        return True
    yes = False
    def fn(o, *_):
        nonlocal yes
        info = get(o.userData, "info")
        if get(info, "tea") or get(info, "cupId") or get(info, "kind") == "tea_glass" or get(info,
                "kind") == "saucer" or get(info,
                "kind") == "lantern" or Regex("lantern|candle|tray|coffee|saucer|tumbler",
                "i").test(o.name if truthy(o.name) else "") or get(info, "capacity") > 0 and get(info,
                "mouthRadius") > 0.025:
            yes = True
    prop.traverse(fn)
    return yes

def propLocalBounds(prop):
    p = prop.position.clone()
    q = prop.quaternion.clone()
    s = prop.scale.clone()
    prop.position.set(0, 0, 0)
    prop.quaternion.identity()
    prop.scale.set(1, 1, 1)
    prop.updateMatrix()
    prop.updateWorldMatrix(True, True)
    box = T.Box3().setFromObject(prop)
    prop.position.copy(p)
    prop.quaternion.copy(q)
    prop.scale.copy(s)
    prop.updateMatrix()
    prop.updateWorldMatrix(True, True)
    return box.set(V(-0.04, -0.04, -0.04), V(0.04, 0.04, 0.04)) if box.isEmpty() else box

def propWorldMinY(box, pos, quat, scale):
    lo = math.inf
    for i in range(8):
        _vE.set(box.max.x if u32(i) & 1 else box.min.x, box.max.y if u32(i) & 2 else box.min.y,
            box.max.z if u32(i) & 4 else box.min.z).multiply(scale).applyQuaternion(quat).add(pos)
        if _vE.y < lo:
            lo = _vE.y
    return lo

def addLean(buf, lean, fig):
    buf.spine.pitch += lean
    buf.hips.dz -= 0.1 * lean * fig.scale
    if buf.spineDistribution and abs(lean) > 1e-6:
        buf.spineDistribution.lumbar.pitch += 0.42 * lean
        buf.spineDistribution.thoracic.pitch += 0.58 * lean

def addMeetShift(buf, fig, hand, seated, hasRoles):
    """Applies the exact standing meet-time weight shift so `solveArm` matches `writeRawPose` at `[tTaken, tLet]`."""
    if seated:
        return buf
    sd = 1 if hand else -1
    buf.hips.dz += 0.015 * fig.scale
    buf.hips.dx += sd * 0.006 * fig.scale
    buf.hips.dy -= 0.003 * fig.scale
    buf.hips.roll += sd * 0.006
    buf.spine.roll -= sd * 0.005
    if hasRoles:
        buf.spine.pitch += 0.05
        buf.spine.yaw -= sd * 0.06
    return buf

def isFlat(hold):
    return hold.kind == "sheet" or hold.kind == "dish"

def levelled(q, base):
    """`q` without its tilt: only its turn about the vertical, on top of the way `base` stands at rest."""
    w = q.clone().multiply(base.clone().invert())
    w.x = w.z = 0
    return (w.normalize() if w.lengthSq() > 1e-9 else w.identity()).multiply(base)

def gripOutDir(hold, propQuat, propCenterLocal, out=undefined):
    if out is undefined:
        out = V()
    f = hold.frame
    _qA.copy(propQuat)
    o = f.node
    while o and o != hold.prop:
        _qA.multiply(o.quaternion)
        o = o.parent
    out.set(f.z[0], f.z[1], f.z[2]).applyQuaternion(_qA).normalize()
    _vE.copy(gripLocal(hold, _vF)).sub(propCenterLocal).applyQuaternion(propQuat)
    return out.negate() if _vE.lengthSq() > 4e-4 and out.dot(_vE) < -0.1 else out

def gripExitDir(hold, propQuat, handQuat, propCenterLocal, awayFrom=undefined, out=undefined):
    if awayFrom is undefined:
        awayFrom = None
    if out is undefined:
        out = V()
    if hold.exit:
        return out.copy(hold.exit).applyQuaternion(handQuat).normalize()
    out.set(0, 0.76, -0.65).applyQuaternion(handQuat).normalize()
    if awayFrom and awayFrom.lengthSq() > 1e-6 and out.dot(awayFrom) < 0.1:
        out.addScaledVector(awayFrom, 0.35).normalize()
    out.y = clamp(out.y, -0.25, 0.25)
    return out.normalize()

def createHoldSafe(fig, hand, prop, frame, grip, opts=undefined):
    """Builds a fallback hold when a grip frame was synthesized by `passPointsOf` rather than declared on `prop`."""
    if opts is undefined:
        opts = Obj()
    declared = get(anchorsOf(prop), "grips")
    if truthy(declared) and includes(declared, frame):
        return createHold(fig, hand, prop, default(frame.name, grip), opts)
    s = fig.scale
    f = V(*frame.z).negate().normalize()
    yA = V(*frame.y).normalize()
    palm = V().crossVectors(yA, f).normalize().multiplyScalar(-1 if opts.flip else 1)
    if palm.lengthSq() < 0.1:
        palm.set(0, 1, 0)
    r = clamp(frame.radius or 0.018, 0.004, 0.045)
    return gripFrom(fig, hand, prop, Q(), Obj(at=frame.origin, fingers=[f.x, f.y, f.z], palm=[palm.x, palm.y, palm.z],
        seat=[0, -0.024 - div(r, s), 0.086], solid=Obj(center=frame.origin, axis=frame.y, radius=r, half=max(0.03,
        (length(frame) or 0.06) * 0.5)), away=[-f.x, -f.y + 0.15, -f.z], leave=0.075, wide=True))

def cleanShape(shape, fig):
    b = copyHandShape(createHandShapeBuffer(), resolveHandShape(shape))

    clearThumb(b.joints, get(get(get(get(fig, "arms"), 0), "rig"), "form") or HAND_FORM)

    return b

def makeOpenShape(shape, fig, w, hold=None, gain=0.0105):
    """The hand on its way to half open, by `w`, and as far beyond as it takes to let go."""
    src = cleanShape(shape, fig)
    b = copyHandShape(createHandShapeBuffer(), src)
    j = b.joints
    before = gripAperture(src)
    # Fingers only stretch: a finger under a thing must not press up into it.
    for i in range(21):
        if not nil(got := get(hold, "idle")) and includes(got, i >> 2):
            continue
        d = OPEN_HAND[i] - j[i]
        j[i] += ((min(0, d - 12 * DEG) if get(hold, "wide") and i % 4 > 1 else (d if get(hold, "wide") else min(0,
            d)) if i % 4 == 0 else min(0, d)) if i > 3 and i < 20 and i % 4 != 1 else d) * w
    if get(hold, "lifted"):
        for i in range(4):
            j[i] = lerp(src.joints[i], (hold.lifted if w < 1 else hold.spread)[i], min(1, w * 2.5))
    form = fig.arms[0].rig.form or HAND_FORM
    for k in range(36):
        clampHandJoints(j)
        clearThumb(j, form)
        if gripAperture(b) - before >= gain:
            break
        if not get(hold, "lifted"):
            j[0] -= 1.5 * DEG
            j[1] += 1.5 * DEG
        elif get(hold, "kind") == "sheet":
            j[0] -= 1.5 * DEG
            j[1] += 1.5 * DEG
            j[2] -= 2.5 * DEG
            j[3] -= 3.5 * DEG
        for f in range(4, 20, 4):
            if not (not nil(got_2 := get(hold, "idle")) and includes(got_2, f >> 2)):
                j[f] -= (3 if f < 12 else 2) * DEG
                j[f + 2] -= 2 * DEG
                j[f + 3] -= 1.5 * DEG
    clampHandJoints(j)
    clearThumb(j, form)
    # No finger may enter the thing on its way out of the grip.
    if get(hold, "solid"):
        d = 1
        frame = createHandFrame(form)
        while d < 5:
            for k in range(24):
                solveHandFrame(j, frame)
                if graspGap(frame, d, hold.solid) > 0.002:
                    break
                j[4 * d] -= 1.5 * DEG
                clampHandJoints(j)
            d += 1
    k = 0
    while k < 18 and gripAperture(b) - before < gain:
        j[0] -= 1.5 * DEG
        j[1] += 1.5 * DEG
        j[2] -= 2.5 * DEG
        j[3] -= 3.5 * DEG
        clampHandJoints(j)
        clearThumb(j, form)
        k += 1
    return b

def shapesInTurn(shapes, targetDur, fig):
    """Shapes one after the other, the last ones as late as they can be."""
    legs = [planHandTransition(shapes[i], to, Obj(figure=fig)) for i, to in enumerate(slice_of(shapes, 1))]
    need = fold(legs, lambda sum, l: sum + l.duration, 0)
    duration = max(targetDur, need)
    starts = []
    if duration > need:
        legs[0] = planHandTransition(shapes[0], shapes[1], Obj(duration=legs[0].duration + duration - need, figure=fig))
    at = duration
    for i in range(len(legs) - 1, -1, -1):
        at -= legs[i].duration
        put(starts, i, at if i else 0)
    def sample(t, out=undefined, *_):
        if out is undefined:
            out = createHandShapeBuffer()
        i = len(legs) - 1
        while i > 0 and t < starts[i]:
            i -= 1
        return legs[i].sample(clamp(t - starts[i], 0, legs[i].duration), out)
    return Obj(duration=duration, minimum=need, sample=sample)

def makeReachGrasp(from_, grasp, targetDur, fig, hold):
    """An open hand comes, the fingers close first and the thumb last."""
    open = makeOpenShape(grasp, fig, 0.85, hold)
    near = copyHandShape(createHandShapeBuffer(), grasp)
    for i in range(4):
        near.joints[i] = lerp(open.joints[i], grasp.joints[i], 0.3)
    return shapesInTurn([from_, open, near, grasp], targetDur, fig)

# ── Wrist comfort & clearance penalties ─────────────────────────────────────
def wristOverRad(fig, hand, out=undefined, margin=0):
    if out is undefined:
        out = _wrist
    armAngles(fig, hand, out)
    ext = max(0, -out.flex - (HANDOVER_LIMITS.maxWristExtend - margin))
    flx = max(0, out.flex - (HANDOVER_LIMITS.maxWristFlex - margin))
    dev = max(0, abs(out.dev) - (HANDOVER_LIMITS.maxWristDev - margin))
    return max(ext, flx, dev)

def trunkSeg(fig, a, b):
    sL = fig.state.hands[1].shoulder
    sR = fig.state.hands[0].shoulder
    mx = 0.5 * (sL.x + sR.x)
    my = 0.5 * (sL.y + sR.y)
    mz = 0.5 * (sL.z + sR.z)
    a.set(mx, my - 0.40 * fig.scale, mz)
    b.set(mx, my - 0.03 * fig.scale, mz)

def pushClearOfTrunk(pt, base, fig, minR=0.30):
    s = fig.scale
    ry = base.root.yaw or 0
    fx = math.sin(ry)
    fz = math.cos(ry)
    if pt.y > base.hips.dy - 0.28 * s and pt.y < base.hips.dy + 0.58 * s:
        radialPush(pt, base.root, minR * s)
    fwd = (pt.x - base.root.x) * fx + (pt.z - base.root.z) * fz
    lat = abs((pt.x - base.root.x) * fz - (pt.z - base.root.z) * fx)
    if lat < 0.24 * s and fwd > -0.10 * s and fwd < 0.31 * s and pt.y > base.hips.dy - 0.22 * s and pt.y < base.hips.dy + 0.56 * s:
        pt.x += fx * (0.32 * s - fwd)
        pt.z += fz * (0.32 * s - fwd)
    if isSeatedPose(fig,
            base) and fwd > 0.02 * s and fwd < 0.54 * s and lat < 0.25 * s and pt.y < base.hips.dy + 0.16 * s:
        pt.y = base.hips.dy + 0.16 * s
    return pt

def makeClearCurve(p0, p1, base, fig, outV, opts=undefined):
    lift, out1, out2, lead, first, verticalEnd, minR1 = fields(opts, lift=0.03, out1=0.11, out2=0.06, lead=None,
        first=None, verticalEnd=0, minR1=0.31)
    c1 = p0.clone().lerp(p1, 0.35).addScaledVector(outV, out1 * fig.scale).addScaledVector(UP, lift * fig.scale)
    if lead:
        c1.addScaledVector(lead, 0.07 * fig.scale)
    if first:
        c1.copy(p0).addScaledVector(first, 0.13 * fig.scale)
    c2 = p1.clone().addScaledVector(UP, verticalEnd) if verticalEnd > 0 else pushClearOfTrunk(p0.clone().lerp(p1,
        0.70).addScaledVector(outV, out2 * fig.scale).addScaledVector(UP, lift * 0.5 * fig.scale), base, fig, 0.29)
    return T.CubicBezierCurve3(p0.clone(), pushClearOfTrunk(c1, base, fig, minR1), c2, p1.clone())

def clampHandQuatToComfort(fig, hand, quat, toProp=undefined, margin=undefined):
    """Computes a minimal forearm-aligned quaternion correction when a hand quaternion bends a wrist
    past its comfort bounds (`-16 deg` ext, `+34 deg` flex, `+-12 deg` dev). When `toProp` is
    supplied (spillables), rejects any correction that would tilt the prop past 6.5 deg from upright.
    """
    if toProp is undefined:
        toProp = None
    if margin is undefined:
        margin = 3.6 * DEG
    armAngles(fig, hand, _wrist)
    extLim = HANDOVER_LIMITS.maxWristExtend - margin
    flxLim = HANDOVER_LIMITS.maxWristFlex - margin
    devLim = HANDOVER_LIMITS.maxWristDev - margin
    side = -1 if hand else 1
    dFlex = _wrist.flex + extLim if _wrist.flex < -extLim else _wrist.flex - flxLim if _wrist.flex > flxLim else 0
    dDev = sign(_wrist.dev) * (abs(_wrist.dev) - devLim) if abs(_wrist.dev) > devLim else 0
    if abs(dFlex) < 1e-4 and abs(dDev) < 1e-4:
        return False
    _qB.setFromAxisAngle(_vE.set(1, 0, 0), -dFlex)
    _qC.setFromAxisAngle(_vF.set(0, 1, 0), -dDev * side)
    _qB.multiply(_qC)
    _qA.copy(quat).multiply(_qB).normalize()
    if toProp:
        tilt = math.acos(clamp(_vF.copy(UP).applyQuaternion(_qC.copy(_qA).multiply(toProp)).y, -1, 1))
        if tilt > 6.5 * DEG:
            # Scale correction back so a liquid vessel never tilts past 6.5 deg.
            beforeTilt = math.acos(clamp(_vF.copy(UP).applyQuaternion(_qC.copy(quat).multiply(toProp)).y, -1, 1))
            frac = clamp(div(6.5 * DEG - beforeTilt, tilt - beforeTilt), 0, 1) if tilt > beforeTilt + 1e-4 else 0
            if frac < 0.05:
                return False
            _qD.copy(_qA)
            _qA.copy(quat).slerp(_qD, frac)
    if not finiteQuat(_qA):
        return False
    quat.copy(_qA)
    return True

def refineHoldWrist(fig, base0, hand, hold, lean, swivel, propPos, propQuat, probe, maxDelta=undefined,
        margin=undefined, gaze=None):
    """Refines a hold's hand orientation at a fixed prop pose (`pos`, `quat`) by a small continuous
    forearm-aligned correction (at most `maxDelta`) when discrete candidate grips leave a residual
    wrist bend past comfort bounds. Keeps the grip point and prop transform strictly identical.
    """
    if maxDelta is undefined:
        maxDelta = 34 * DEG
    if margin is undefined:
        margin = 3.2 * DEG
    k = placeKey(hold, propPos, propQuat, Obj(swivel=swivel))
    origQ = Q().set(*k.quat).normalize()
    fixedQ = origQ.clone()
    changed = False
    def fn(*_):
        nonlocal changed
        prev = fig.pose
        def applyWith(q):
            copyPose(probe, base0)
            addLean(probe, lean, fig)
            probe.hands[hand].pos = [*k.pos]
            probe.hands[hand].quat = [q.x, q.y, q.z, q.w]
            probe.hands[hand].hold = 1
            probe.hands[hand].swivel = swivel
            if hold.shape:
                probe.hands[hand].shape = hold.shape
            if gaze:
                applyGazeToward(fig, probe, gaze.target, gaze.opts)
            fig.applyPose(probe)
        applyWith(fixedQ)
        if wristOverRad(fig, hand, _wrist, margin) > 1e-4:
            for it in range(3):
                if not clampHandQuatToComfort(fig, hand, fixedQ, None, margin + 0.5 * DEG):
                    break
                ang = origQ.angleTo(fixedQ)
                if ang > maxDelta:
                    _qD.copy(fixedQ)
                    fixedQ.copy(origQ).slerp(_qD, div(maxDelta, ang))
                    changed = True
                    break
                changed = True
                applyWith(fixedQ)
                if wristOverRad(fig, hand, _wrist, margin) <= 1e-4:
                    break
        if prev:
            fig.applyPose(prev)
    tryPoses(fig, fn)
    if not changed:
        return hold
    newToHand = propQuat.clone().invert().multiply(fixedQ)
    # Keep hand-local `exit` pointing in the exact same prop-frame escape direction after rotating `toHand`.
    deltaQ = hold.toHand.clone().invert().multiply(newToHand)
    newExit = hold.exit.clone().applyQuaternion(deltaQ.clone().invert()).normalize() if hold.exit else hold.exit
    refined = merge(hold, toHand=newToHand, toProp=newToHand.clone().invert(), exit=newExit)
    refined.setSpin = lambda *_: refined
    return refined

def solveArcMid(fig, base0, hand, pt, qMidInit, swInit, lean, seated, toProp, probe, shape=undefined):
    """Finds a wrist-comfortable midpoint swivel and optional quaternion adjustment along an arc."""
    if shape is undefined:
        shape = None
    bestSw = swInit
    bestCost = math.inf
    qMid = qMidInit.clone()
    def fn(*_):
        nonlocal bestCost, bestSw
        prev = fig.pose
        for sw in SWIVELS:
            copyPose(probe, base0)
            addLean(probe, lean, fig)
            probe.hands[hand].pos = [pt.x, pt.y, pt.z]
            probe.hands[hand].quat = [qMidInit.x, qMidInit.y, qMidInit.z, qMidInit.w]
            probe.hands[hand].hold = 1
            probe.hands[hand].swivel = sw
            if shape:
                probe.hands[hand].shape = shape
            fig.applyPose(probe)
            c = armPenalty(fig, hand, None, seated) + 60 * (sw - swInit) ** 2
            if c < bestCost:
                bestCost = c
                bestSw = sw
        copyPose(probe, base0)
        addLean(probe, lean, fig)
        probe.hands[hand].pos = [pt.x, pt.y, pt.z]
        probe.hands[hand].quat = [qMid.x, qMid.y, qMid.z, qMid.w]
        probe.hands[hand].hold = 1
        probe.hands[hand].swivel = bestSw
        if shape:
            probe.hands[hand].shape = shape
        fig.applyPose(probe)
        if wristOverRad(fig, hand, _wrist, 2.0 * DEG) > 1e-4:
            for it in range(2):
                if not clampHandQuatToComfort(fig, hand, qMid, toProp):
                    break
                probe.hands[hand].quat = [qMid.x, qMid.y, qMid.z, qMid.w]
                fig.applyPose(probe)
                if wristOverRad(fig, hand, _wrist, 2.0 * DEG) <= 1e-4:
                    break
        if prev:
            fig.applyPose(prev)
    tryPoses(fig, fn)
    return Obj(swivel=bestSw, quat=qMid, changed=qMid.angleTo(qMidInit) > 1e-4)

def handPenalty(fig, hand, toPartner=undefined):
    """Hands give and take with an easy wrist and never with the thumb down; clamping two handles, they do not show the partner the palm."""
    if toPartner is undefined:
        toPartner = None
    def over(v=undefined, lim=undefined, *_):
        return max(0, div(abs(v), DEG) - lim) / 10
    armAngles(fig, hand, _wrist)
    solvedQuat(fig, hand, _qC)
    flexLim = 15 if _wrist.flex < 0 else 33
    devLim = 11
    fOver = over(_wrist.flex, flexLim)
    dOver = over(_wrist.dev, devLim)
    # Gentle preference inside comfort bounds + hard barrier past 15/33 deg flex and 11 deg deviation.
    cost = 18 * div(_wrist.flex, 34 * DEG) ** 2 + 28 * div(_wrist.dev, 12 * DEG) ** 2
    cost += 2200 * fOver ** 2 + (4500 * fOver if fOver > 0.05 else 0)
    cost += 3200 * dOver ** 2 + (6000 * dOver if dOver > 0.05 else 0)
    cost += 280 * over(_wrist.twist, 86) ** 2
    cost += 1e6 * max(0, -0.2 - _vE.set(-1 if hand else 1, 0, 0).applyQuaternion(_qC).y) ** 2
    if not toPartner:
        return cost
    _vE.set(0, -1, 0).applyQuaternion(_qC)
    return cost + 8000 * max(0, -0.3 - _vE.y) ** 2 + 6000 * max(0, _vE.dot(toPartner) - 0.15) ** 2

def armPenalty(fig, hand, propOBB=undefined, seated=undefined, awayDir=undefined, toPartner=undefined):
    if propOBB is undefined:
        propOBB = None
    if seated is undefined:
        seated = False
    if awayDir is undefined:
        awayDir = None
    if toPartner is undefined:
        toPartner = None
    st = fig.state.hands[hand]
    s = fig.scale
    cost = handPenalty(fig, hand, toPartner)
    readArmPosture(fig, hand, _arm)
    if _arm.drawnIn > 0.40 and _arm.goesOut > 0.20:
        cost += 6000 * (1 + (_arm.drawnIn - 0.40) + (_arm.goesOut - 0.20))
    if _arm.inside > -0.03:
        cost += 4000 * ((_arm.inside + 0.03) / 0.02) ** 2
    if _arm.level > -0.06 and _arm.raised <= 0.04:
        cost += 320 * ((_arm.level + 0.06) / 0.05) ** 2
    if _arm.behind > 0.20:
        cost += 260 * ((_arm.behind - 0.20) / 0.04) ** 2
    if _arm.flexion > 62:
        cost += 350 * ((_arm.flexion - 62) / 8) ** 2
    if _arm.abduction > 36:
        cost += 450 * ((_arm.abduction - 36) / 6) ** 2
    trunkSeg(fig, _vA, _vB)
    dT = segDist(st.elbow, st.wrist, _vA, _vB)
    dU = segDist(st.shoulder, st.elbow, _vA, _vB)
    if dT < 0.215 * s:
        cost += 1100 * ((0.215 * s - dT) / 0.04) ** 2
    if dU < 0.205 * s:
        cost += 1100 * ((0.205 * s - dU) / 0.04) ** 2
    if seated:
        ry = fig.root.rotation.y if truthy(fig.root.rotation.y) else 0
        fx = math.sin(ry)
        fz = math.cos(ry)
        hy = fig.root.position.y + fig.pose.hips.dy + 0.03 * s
        for sx in [-1, 1]:
            ox = fig.root.position.x + sx * 0.11 * s * fz
            oz = fig.root.position.z - sx * 0.11 * s * fx
            dTh = segDist(st.elbow, st.wrist, _vA.set(ox, hy, oz), _vB.set(ox + 0.44 * s * fx, hy, oz + 0.44 * s * fz))
            if dTh < 0.145 * s:
                cost += 900 * ((0.145 * s - dTh) / 0.03) ** 2
    if propOBB:
        dP = obbDist(st.elbow, _vC.lerpVectors(st.elbow, st.wrist, 0.94), propOBB)
        if dP < 0.064 * s:
            cost += 6000 * ((0.064 * s - dP) / 0.025) ** 2
    if awayDir:
        wd = _vC.subVectors(st.wrist, st.grasp).dot(awayDir)
        if wd < -0.005:
            cost += 3500 * ((-0.005 - wd) / 0.04) ** 2
    return cost

_bones = [[V() for _ in range(20)] for _ in [0, 1]]

def fingerGap(a, wa, qa, b, wb, qb):
    """Least distance between the finger bones of two hands."""
    for n, (p, w, q, *_) in enumerate([[a, wa, qa], [b, wb, qb]]):
        for i in range(20):
            _bones[n][i].set(p[3 * i], p[3 * i + 1], p[3 * i + 2]).applyQuaternion(q).add(w)
    least = math.inf
    A, B = take(_bones, 2)
    for i in range(20):
        if i % 4 < 3:
            for k in range(20):
                if k % 4 < 3:
                    least = min(least, segDist(A[i], A[i + 1], B[k], B[k + 1]))
    return least

def pairHandPenalty(gFig, gHand, tFig, tHand, tight=False, close=None):
    gs = gFig.state.hands[gHand]
    ts = tFig.state.hands[tHand]
    s = 0.5 * (gFig.scale + tFig.scale)
    gQ = solvedQuat(gFig, gHand, _qA)
    tQ = solvedQuat(tFig, tHand, _qB)
    gTip = _vA.set(0, 0, 0.125 * gFig.scale).applyQuaternion(gQ).add(gs.wrist)
    tTip = _vB.set(0, 0, 0.125 * tFig.scale).applyQuaternion(tQ).add(ts.wrist)
    cost = 0
    dH = segDist(gs.wrist, gTip, ts.wrist, tTip)
    dA = segDist(gs.elbow, gs.wrist, ts.elbow, ts.wrist)
    dGA = segDist(gs.wrist, gTip, ts.elbow, ts.wrist)
    dTA = segDist(ts.wrist, tTip, gs.elbow, gs.wrist)
    dU = min(segDist(gs.shoulder, gs.elbow, ts.shoulder, ts.elbow), segDist(gs.shoulder, gs.elbow, ts.elbow, ts.wrist),
        segDist(ts.shoulder, ts.elbow, gs.elbow, gs.wrist))
    hLim = (0.062 if truthy(close) else 0.14 if tight else 0.115) * s
    pLim = (0.07 if truthy(close) else 0.12 if tight else 0.10) * s
    aLim = (0.10 if truthy(close) else 0.145) * s
    if dH < hLim:
        cost += 4800 * ((hLim - dH) / 0.025) ** 2
    if dA < 0.16 * s:
        cost += 900 * ((0.16 * s - dA) / 0.03) ** 2
    if dU < 0.19 * s:
        cost += 1600 * ((0.19 * s - dU) / 0.035) ** 2
    if dGA < aLim:
        cost += 1600 * ((aLim - dGA) / 0.025) ** 2
    if dTA < aLim:
        cost += 1600 * ((aLim - dTA) / 0.025) ** 2
    dP = _vC.set(0, -0.02 * gFig.scale, 0.068 * gFig.scale).applyQuaternion(gQ).add(gs.wrist).distanceTo(_vD.set(0,
        -0.02 * tFig.scale, 0.068 * tFig.scale).applyQuaternion(tQ).add(ts.wrist))
    if dP < pLim:
        cost += 5500 * ((pLim - dP) / 0.025) ** 2
    if tight:
        pd = _vE.set(0, -1, 0).applyQuaternion(gQ).dot(_vF.set(0, -1, 0).applyQuaternion(tQ))
        if pd > -0.55:
            cost += 500 * (pd + 0.55) ** 2
    trunkSeg(gFig, _vC, _vD)
    dOther = segDist(ts.elbow, tTip, _vC, _vD)
    if dOther < 0.23 * s:
        cost += 800 * ((0.23 * s - dOther) / 0.04) ** 2
    dotF = _vE.set(0, 0, 1).applyQuaternion(gQ).dot(_vF.set(0, 0, 1).applyQuaternion(tQ))
    if get(close, 0, "bones") and truthy(close[1].bones):
        cost += 20000 * (max(0, 0.026 * s - fingerGap(close[0].bones, gs.wrist, gQ, close[1].bones, ts.wrist,
            tQ)) / 0.006) ** 2
    # Real hands meet close by and at an angle, never like two mirrored clamps in one line.
    if truthy(close):
        cost += 3000 * (max(0, div(gs.grasp.distanceTo(ts.grasp), s) - 0.12) / 0.04) ** 2 + 9000 * (max(0,
            -0.78 - dotF) / 0.1) ** 2
    return cost + (180 * dotF if dotF > 0.05 else 0)

def propBodyPenalty(fig, propOBB, seated=undefined, propMinY=undefined):
    if seated is undefined:
        seated = False
    if propMinY is undefined:
        propMinY = 0.2
    s = fig.scale
    sL = fig.state.hands[1].shoulder
    sR = fig.state.hands[0].shoulder
    hx = 0.5 * (sL.x + sR.x)
    hz = 0.5 * (sL.z + sR.z)
    hipY = fig.root.position.y + (fig.dims.hipRest if nil(got := get(get(fig.pose, "hips"), "dy")) else got)
    cost = 1000 * ((0.04 - propMinY) / 0.03) ** 2 if propMinY < 0.04 else 0
    trunkSeg(fig, _vA, _vB)
    dT = obbDist(_vA, _vB, propOBB)
    if dT < 0.175 * s:
        cost += 900 * ((0.175 * s - dT) / 0.03) ** 2
    ry = fig.root.rotation.y if truthy(fig.root.rotation.y) else 0
    fx = math.sin(ry)
    fz = math.cos(ry)
    for sx in [-1, 1]:
        x0 = hx + (sL.x - sR.x) * 0.28 * sx
        z0 = hz + (sL.z - sR.z) * 0.28 * sx
        dTh = obbDist(_vA.set(x0, hipY + 0.03 * s, z0), _vB.set(x0 + 0.45 * s * fx, hipY + 0.03 * s,
            z0 + 0.45 * s * fz), propOBB) if seated else obbDist(_vA.set(x0, hipY, z0), _vB.set(x0, max(0.06,
            hipY - 0.82 * s), z0), propOBB)
        if dTh < 0.125 * s:
            cost += 900 * ((0.125 * s - dTh) / 0.03) ** 2
    return cost

# ── Lay-down hinge, verified clear lay exit & upright carry target ──────────
def buildLayDrop(layPos, layQuat, tHold, box, propScale, tilt):
    gStg = gripLocal(tHold, V()).applyQuaternion(layQuat)
    cStg = box.getCenter(V()).multiply(propScale).applyQuaternion(layQuat)
    toNear = V(gStg.x - cStg.x, 0, gStg.z - cStg.z)
    if toNear.lengthSq() < 1e-6:
        toNear.set(0, 0, -1).applyQuaternion(layQuat).setY(0)
    if toNear.lengthSq() < 1e-6:
        toNear.set(1, 0, 0)
    toNear.normalize()
    if tilt <= 1e-5:
        def evalAtAngle_2(_a, p, q, *_):
            p.copy(layPos)
            q.copy(layQuat)
        return Obj(tiltedPos=layPos.clone(), tiltedQuat=layQuat.clone(), toNear=toNear, evalAtAngle=evalAtAngle_2,
            tilt=0)
    axis = V().crossVectors(UP, toNear).normalize()
    if toNear.clone().applyQuaternion(Q().setFromAxisAngle(axis, tilt)).y < 0:
        axis.negate()
    farScore = math.inf
    minY = math.inf
    count = 0
    corners = [V(box.max.x if u32(i) & 1 else box.min.x, box.max.y if u32(i) & 2 else box.min.y,
        box.max.z if u32(i) & 4 else box.min.z).multiply(propScale).applyQuaternion(layQuat) for i in range(8)]
    for c in corners:
        if c.y < minY:
            minY = c.y
    pivotRel = V()
    for c in corners:
        if c.y > minY + 0.015:
            continue
        sc = c.dot(toNear)
        if sc < farScore - 1e-4:
            farScore = sc
            pivotRel.copy(c)
            count = 1
        elif abs(sc - farScore) <= 1e-4:
            pivotRel.add(c)
            count += 1
    if count > 1:
        pivotRel.divideScalar(count)
    pivotStage = layPos.clone().add(pivotRel)
    negPivot = pivotRel.clone().negate()
    def evalAtAngle(a, p, q, *_):
        _qA.setFromAxisAngle(axis, a)
        q.copy(_qA).multiply(layQuat)
        p.copy(negPivot).applyQuaternion(_qA).add(pivotStage)
    tiltedPos = V()
    tiltedQuat = Q()
    evalAtAngle(tilt, tiltedPos, tiltedQuat)
    return Obj(tiltedPos=tiltedPos, tiltedQuat=tiltedQuat, toNear=toNear, evalAtAngle=evalAtAngle, tilt=tilt)

def solveCarryTarget(tFig, tBase0, tHand, tHold, box, otherBase0, from_, spillable=False):
    s = tFig.scale
    seated = isSeatedPose(tFig, tBase0)
    ext = box.getSize(V()).multiply(tHold.prop.scale)
    pad = min(0.15, 0.5 * max(ext.x, ext.z)) + 0.05 * s
    outD = rootSpace(tBase0, tHand).dir(1, 0, 0)
    ox = otherBase0.root.x - tBase0.root.x
    oz = otherBase0.root.z - tBase0.root.z
    crowd = math.hypot(ox, oz) < 0.85 and ox * outD[0] + oz * outD[2] > 0.2
    minDrop = -0.14 if seated else min(0.02, -max(0, 0.16 - box.min.y * tHold.prop.scale.y - tBase0.hips.dy + 0.06))
    cands = [carryPoint(tFig, tBase0, tHand, Obj(forward=(0.31 if crowd else 0.25) + pad * 0.45,
        out=0.08 if crowd else 0.16 + pad * 0.45, drop=minDrop)), carryPoint(tFig, tBase0, tHand,
        Obj(forward=0.29 + pad * 0.40, out=0.20 + pad * 0.45, drop=-0.17 if seated else -0.05)), carryPoint(tFig,
        tBase0, tHand, Obj(forward=0.32 + pad * 0.35, out=0.12 + pad * 0.35, drop=-0.04 if seated else -0.08)),
        *([carryPoint(tFig, tBase0, tHand, Obj(forward=0.28 + pad * 0.35, out=0.18 + pad * 0.35,
        drop=0.02))] if seated else []), *[carryPoint(tFig, tBase0, tHand, Obj(forward=forward + pad * 0.3, out=out,
        drop=-0.22 if seated else -0.16)) for forward, out in [[0.27, 0.06], [0.33, 0.02], [0.24, 0.22]]]]
    best = None
    for cp in cands:
        pos0 = V(*cp)
        def solved(f, h, k, *_):
            _qB.set(*k.quat).multiply(tHold.toProp)
            _vD.copy(tHold.at).multiply(tHold.prop.scale).applyQuaternion(_qB).negate().add(f.state.hands[h].grasp)
            packPropOBB(box, _vD, _qB, tHold.prop.scale, _obb)
            return armPenalty(f, h, _obb, seated) + propBodyPenalty(f, _obb, seated, propWorldMinY(box, _vD, _qB,
                tHold.prop.scale))
        r = comfortSpin(tFig, tBase0, tHand, lambda a=undefined, *_, pos0=pos0: [freezeKey(pos0,
            Q().setFromAxisAngle(UP, a).multiply(from_).multiply(tHold.toHand), 1, -0.18, tHold.shape)],
            Obj(spins=CYL_SPINS, swivels=SWIVELS, solved=solved))
        if not best or r.cost < best.cost:
            pQ = Q().setFromAxisAngle(UP, r.spin).multiply(from_)
            best = Obj(cost=r.cost, pos0=pos0, quat=pQ.multiply(tHold.toHand), swivel=r.swivel)
    # Ensure the final carry hand orientation sits comfortably inside wrist bounds without pressing into vessel walls.
    def fn(*_):
        prev = tFig.pose
        p = createPoseBuffer()
        copyPose(p, tBase0)
        p.hands[tHand].pos = [best.pos0.x, best.pos0.y, best.pos0.z]
        p.hands[tHand].quat = [best.quat.x, best.quat.y, best.quat.z, best.quat.w]
        p.hands[tHand].hold = 1
        p.hands[tHand].swivel = best.swivel
        if tHold.shape:
            p.hands[tHand].shape = tHold.shape
        tFig.applyPose(p)
        carryTrig = 0.6 * DEG if spillable else 2.4 * DEG
        carryClamp = 1.4 * DEG if spillable else 3.6 * DEG
        if wristOverRad(tFig, tHand, _wrist, carryTrig) > 1e-4:
            for it in range(3):
                if not clampHandQuatToComfort(tFig, tHand, best.quat, tHold.toProp if spillable else None, carryClamp):
                    break
                p.hands[tHand].quat = [best.quat.x, best.quat.y, best.quat.z, best.quat.w]
                tFig.applyPose(p)
                if wristOverRad(tFig, tHand, _wrist, carryTrig) <= 1e-4:
                    break
        if prev:
            tFig.applyPose(prev)
    tryPoses(tFig, fn)
    side = 1 if tHand else -1
    ry = tBase0.root.yaw or 0
    c = math.cos(ry)
    sn = math.sin(ry)
    dx = best.pos0.x - tBase0.root.x
    dy = best.pos0.y - (tBase0.root.y if truthy(tBase0.root.y) else 0)
    dz = best.pos0.z - tBase0.root.z
    return Obj(localCarry=[(dx * c - dz * sn) * side, dy, dx * sn + dz * c], pos0=best.pos0, quat=best.quat,
        swivel=best.swivel)

def solveLayExit(tFig, tBase0, tHand, tHold, tLayP, tLayQuat, tLaySwivel, tLayLean, tAwayPos, tAwayQuat, layPos,
        layQuat, layInfo, box, propScale, tOpenShape, probe):
    s = tFig.scale
    seated = isSeatedPose(tFig, tBase0)
    outV = V(*rootSpace(tBase0, tHand).dir(1, 0, 0))
    isBook = isFlat(tHold)
    isRound = tHold.kind == "round"
    toTaker = V(tBase0.root.x - layPos.x, 0, tBase0.root.z - layPos.z)
    if toTaker.lengthSq() > 1e-6:
        toTaker.normalize()
    else:
        toTaker.copy(layInfo.toNear)
    exitDir = gripExitDir(tHold, layInfo.tiltedQuat, tLayQuat, box.getCenter(V()).multiply(propScale), None, V())
    if isBook:
        exitDir.y = clamp(exitDir.y, 0.0, 0.14)
        if exitDir.lengthSq() > 1e-6:
            exitDir.normalize()
    horizExit = exitDir.clone().setY(0)
    if horizExit.lengthSq() > 1e-6:
        horizExit.normalize()
    else:
        horizExit.copy(toTaker)
    ext = box.getSize(V()).multiply(propScale)
    topY = layPos.y + max(0.035, box.max.y * propScale.y)
    propRad = 0.5 * math.hypot(ext.x, ext.z) + 0.05
    liftOver = max(0.095, topY - tLayP.y + 0.075)
    packPropOBB(box, layPos, layQuat, propScale, _obb)
    packPropOBB(box, layInfo.tiltedPos, layInfo.tiltedQuat, propScale, _obb2)
    clearQuat = tLayQuat.clone().slerp(tAwayQuat, 0.05 if isBook else 0.18)
    midLeaveQ = tLayQuat.clone().slerp(clearQuat, 0.5)
    sideV = outV.clone().projectOnPlane(exitDir).setY(0).normalize()
    rawCands = [[tLayP.clone().addScaledVector(exitDir, back * s).addScaledVector(sideV, side * s), bias] for back,
        side, bias in [[0.165, 0, 0], [0.16, 0.05, 2], [0.16, 0.09, 4], [0.16, -0.05, 5]]] if isBook else [
# Round glasses and bottles release laterally/back toward the taker so short figures never hoist elbows above shoulders.
[tLayP.clone().addScaledVector(horizExit, 0.13 * s).addScaledVector(UP, -0.015 * s),
    0], [tLayP.clone().addScaledVector(horizExit, 0.115 * s).addScaledVector(outV, 0.065 * s).addScaledVector(UP,
    -0.01 * s), 4], [tLayP.clone().addScaledVector(toTaker, 0.13 * s).addScaledVector(outV,
    0.04 * s).addScaledVector(UP, -0.01 * s), 8], [tLayP.clone().addScaledVector(outV, 0.13 * s).addScaledVector(UP,
    0.015 * s), 14], [tLayP.clone().addScaledVector(exitDir, 0.13 * s).addScaledVector(UP, 0.025 * s),
    20]] if isRound else [[tLayP.clone().addScaledVector(exitDir, 0.135 * s).addScaledVector(UP, 0.035 * s),
    0], [tLayP.clone().addScaledVector(exitDir, 0.115 * s).addScaledVector(outV, 0.06 * s).addScaledVector(UP,
    0.04 * s), 10], [tLayP.clone().addScaledVector(outV, 0.13 * s).addScaledVector(UP, 0.055 * s),
    20], [tLayP.clone().addScaledVector(UP, liftOver * s).addScaledVector(exitDir, 0.05 * s),
    40], [tLayP.clone().addScaledVector(toTaker, 0.125 * s).addScaledVector(UP, 0.075 * s), 45]]
    best = None
    def fn(*_):
        nonlocal best
        prev = tFig.pose
        for cRaw, bias, *_ in rawCands:
            cP = radialPush(cRaw.clone(), tBase0.root, 0.245 * s)
            if cP.y < layPos.y + 0.006:
                cP.y = layPos.y + 0.006
            midLeaveP = tLayP.clone().lerp(cP, 0.52)
            awayProp = V(cP.x - layPos.x, 0, cP.z - layPos.z)
            if awayProp.lengthSq() > 1e-6:
                awayProp.normalize()
            else:
                awayProp.copy(toTaker)
            mid1 = radialPush(cP.clone().lerp(tAwayPos, 0.36).addScaledVector(awayProp, 0.055 * s).addScaledVector(outV,
                (0.09 if seated else 0.12 if isBook else 0.06) * s).addScaledVector(UP, (0.0 if isRound else 0.03) * s),
                tBase0.root, (0.31 if seated else 0.285) * s)
            mid2 = radialPush(cP.clone().lerp(tAwayPos, 0.72).addScaledVector(outV,
                (0.07 if seated or isBook else 0.035) * s), tBase0.root, (0.30 if seated else 0.28) * s)
            if not isRound and math.hypot(mid1.x - layPos.x, mid1.z
                    - layPos.z) < propRad + 0.08 and mid1.y < topY + 0.045:
                mid1.y = topY + 0.045
            if isRound and math.hypot(mid1.x - layPos.x, mid1.z - layPos.z) < propRad + 0.06:
                mid1.x = layPos.x + awayProp.x * (propRad + 0.07)
                mid1.z = layPos.z + awayProp.z * (propRad + 0.07)
            # Off the table first, then down.
            mid1.y = max(mid1.y, layPos.y + 0.05)
            mid2.y = max(mid2.y, min(layPos.y + 0.05, cP.y))
            curve = T.CubicBezierCurve3(cP.clone(), mid1, mid2, tAwayPos.clone())
            for sw in [min(tLaySwivel, 0.08), -0.35, -0.6, -0.85] if isBook else [min(tLaySwivel, 0.08), -0.25, -0.55,
                    -0.82]:
                cost = bias
                worstRes = 0
                minTrunk = math.inf
                minMidD = math.inf
                minClearD = math.inf
                minTable = math.inf
                for pt, q, lnW, stageK, hd in [[midLeaveP, midLeaveQ, 0.90, 0, 1], [cP, clearQuat, 0.80, 1, 1],
                        [curve.getPoint(0.35, _vE).clone(), clearQuat.clone().slerp(tAwayQuat, 0.42), 0.52, 1,
                        0.55 if isBook else 0.5], [curve.getPoint(0.72, _vF).clone(), clearQuat.clone().slerp(tAwayQuat,
                        0.80), 0.20, 2, 0]]:
                    copyPose(probe, tBase0)
                    addLean(probe, tLayLean * lnW, tFig)
                    probe.hands[tHand].pos = [pt.x, pt.y, pt.z]
                    probe.hands[tHand].quat = [q.x, q.y, q.z, q.w]
                    probe.hands[tHand].hold = hd
                    probe.hands[tHand].swivel = sw
                    probe.hands[tHand].shape = tOpenShape
                    tFig.applyPose(probe)
                    st = tFig.state.hands[tHand]
                    obbUse = _obb2 if stageK == 0 else _obb
                    worstRes = max(worstRes, st.residual)
                    trunkSeg(tFig, _vA, _vB)
                    minTrunk = min(minTrunk, segDist(st.elbow, st.wrist, _vA, _vB))
                    cost += armPenalty(tFig, tHand, _obb if stageK > 0 else None, seated)
                    tip = _vA.set(0, 0, (0.18 if isBook else 0.115) * s).applyQuaternion(solvedQuat(tFig, tHand,
                        _qA)).add(st.wrist)
                    dMin = min(obbDist(st.wrist, tip, obbUse), obbDist(st.elbow, st.wrist, obbUse))
                    if stageK == 0:
                        minMidD = min(minMidD, dMin)
                    else:
                        minClearD = min(minClearD, dMin)
                    if stageK == 1 and math.hypot(pt.x - layPos.x, pt.z - layPos.z) < propRad + 0.08:
                        minTable = min(minTable, min(st.wrist.y, tip.y) - layPos.y)
                if not isBook and minMidD < 0.008 * s:
                    cost += 2400 * ((0.008 * s - minMidD) / 0.015) ** 2
                if minClearD < 0.028 * s:
                    cost += 2400 * ((0.028 * s - minClearD) / 0.02) ** 2
                if minTable < 0.006:
                    cost += 900 * ((0.006 - minTable) / 0.02) ** 2
                if worstRes > 0.008:
                    cost += 3000 * ((worstRes - 0.008) / 0.01) ** 2
                ok = worstRes <= 0.020 and minClearD >= 0.006 * s and (not isBook or minTrunk > 0.14 * s)
                if not best or ok and not best.ok or ok == best.ok and cost < best.cost:
                    best = Obj(ok=ok, cost=cost, cP=cP, clearQuat=clearQuat, swivel=sw, curve=curve)
        if prev:
            tFig.applyPose(prev)
    tryPoses(tFig, fn)
    return best

def solveSupportHand(fig, base0, sHand, primaryHand, lean, propPos, propQuat, localBox, propScale, towardPartner,
        otherFig, otherHand, probe):
    """Plans a supportive second-hand cradle beneath/beside a saucer or hot cup, clear of prop and partner."""
    s = fig.scale
    seated = isSeatedPose(fig, base0)
    ext = localBox.getSize(V()).multiply(propScale)
    minY = propWorldMinY(localBox, propPos, propQuat, propScale)
    outD = V(*rootSpace(base0, sHand).dir(1, 0, 0))
    backD = towardPartner.clone().negate()
    sShape = cleanShape(handShapeFromJoints(SUPPORT_CUPPED, [0, -0.024, 0.082]), fig)
    packPropOBB(localBox, propPos, propQuat, propScale, _obb)

    # Place the supportive hand gently underneath and slightly on the person's own side of the saucer/base.
    rad = 0.5 * max(ext.x, ext.z)
    cands = [pushClearOfTrunk(propPos.clone().setY(minY - 0.028 * s).addScaledVector(backD, max(0.028,
        rad * 0.42)).addScaledVector(outD, 0.055 * s), base0, fig, 0.34), pushClearOfTrunk(propPos.clone().setY(minY
        - 0.038 * s).addScaledVector(backD, max(0.042, rad * 0.55)).addScaledVector(outD, 0.072 * s), base0, fig, 0.34),
        pushClearOfTrunk(propPos.clone().setY(minY - 0.024 * s).addScaledVector(backD, max(0.022,
        rad * 0.30)).addScaledVector(outD, 0.088 * s), base0, fig, 0.34)]
    best = None
    def fn(*_):
        nonlocal best
        prev = fig.pose
        for pos in cands:
            for pitch in [0.06, 0.16, -0.06]:
                fDir = towardPartner.clone().addScaledVector(outD, -0.20).setY(pitch).normalize()
                qBase = handQuat([fDir.x, fDir.y, fDir.z], [0, 1, 0])
                for sw in [-0.75, -0.50, -0.25, 0.0, 0.25]:
                    copyPose(probe, base0)
                    addLean(probe, lean, fig)
                    probe.hands[sHand].pos = [pos.x, pos.y, pos.z]
                    probe.hands[sHand].quat = [qBase.x, qBase.y, qBase.z, qBase.w]
                    probe.hands[sHand].hold = 1
                    probe.hands[sHand].swivel = sw
                    probe.hands[sHand].shape = sShape
                    fig.applyPose(probe)
                    qFixed = qBase.clone()
                    clampHandQuatToComfort(fig, sHand, qFixed, None)
                    probe.hands[sHand].quat = [qFixed.x, qFixed.y, qFixed.z, qFixed.w]
                    fig.applyPose(probe)
                    st = fig.state.hands[sHand]
                    if st.residual > 0.008:
                        continue
                    readArmPosture(fig, sHand, _arm)
                    if _arm.inside > -0.025:
                        continue
                    tip = _vA.set(0, 0, 0.115 * s).applyQuaternion(solvedQuat(fig, sHand, _qA)).add(st.wrist)
                    dProp = min(obbDist(st.wrist, tip, _obb), obbDist(st.elbow, st.wrist, _obb))
                    dOwn = segDist(st.wrist, tip, fig.state.hands[primaryHand].wrist,
                        fig.state.hands[primaryHand].grasp)
                    cost = armPenalty(fig, sHand, _obb, seated)
                    if dProp < 0.016 * s:
                        cost += 8000 * ((0.016 * s - dProp) / 0.01) ** 2
                    if dOwn < 0.060 * s:
                        cost += 5000 * ((0.060 * s - dOwn) / 0.02) ** 2
                    if otherFig:
                        cost += pairHandPenalty(otherFig, otherHand, fig, sHand, False, None) * 0.7
                    if wristOverRad(fig, sHand) > 1e-3:
                        cost += 4000
                    if not best or cost < best.cost:
                        best = Obj(cost=cost, pos=pos.clone(), quat=qFixed, swivel=sw, shape=sShape,
                            ok=dProp >= 0.008 * s and wristOverRad(fig, sHand) <= 1e-3)
        if prev:
            fig.applyPose(prev)
    tryPoses(fig, fn)
    return best if best and best.ok else None

def measureRestAndStart(fig, base0, hand, awayPos, hasAway, probe):
    rest = fig.restPose(base0.root, Obj(posture="seated" if isSeatedPose(fig, base0) else "standing"))
    startSwivel = default(base0.hands[hand].swivel, -0.08)
    startRoll = default(base0.hands[hand].roll, 0)
    awaySwivel = rest.hands[hand].swivel if hasAway else startSwivel
    awayRoll = default(rest.hands[hand].roll, 0) if hasAway else startRoll
    shoulder = V()
    startQuat = Q()
    awayQuat = Q()
    elbowY = 1.05
    def fn(*_):
        nonlocal elbowY
        prev = fig.pose
        fig.applyPose(rest)
        elbowY = fig.state.hands[hand].elbow.y
        copyPose(probe, base0)
        probe.hands[hand].pos = [awayPos.x, awayPos.y, awayPos.z]
        probe.hands[hand].quat = None
        probe.hands[hand].hold = 0
        probe.hands[hand].swivel = awaySwivel
        probe.hands[hand].roll = awayRoll
        fig.applyPose(probe)
        solvedQuat(fig, hand, awayQuat)
        fig.applyPose(base0)
        shoulder.copy(fig.state.hands[hand].shoulder)
        solvedQuat(fig, hand, startQuat)
        if prev:
            fig.applyPose(prev)
    tryPoses(fig, fn)
    return Obj(shoulder=shoulder, startQuat=startQuat, awayQuat=awayQuat, elbowY=elbowY, startSwivel=startSwivel,
        startRoll=startRoll, awaySwivel=awaySwivel, awayRoll=awayRoll)

# ── Main planner ────────────────────────────────────────────────────────────
def planHandover_js(spec):
    """Plans a handover from `giver` to `taker`. Returns a frozen `{ duration, events, pose, propAt, apply }`."""
    src = default(spec, Obj())
    prop, giver, taker, meet, start, shared, lay, seed, twoHanded = fields(src, prop=undefined, giver=undefined,
        taker=undefined, meet=None, start=0, shared=0.24, lay=None, seed=0, twoHanded="auto")
    if not get(prop, "isObject3D"):
        raise RangeError("planHandover: prop must be a Three.js Object3D")
    if not get(giver, "figure") or not get(taker, "figure") or get(giver, "figure") == get(taker, "figure"):
        raise RangeError("planHandover: giver and taker must be two different figures")
    if not is_finite(start) or start < 0 or not is_finite(seed):
        raise RangeError("planHandover: start must be >= 0 and seed finite")
    gHand = default(get(giver, "hand"), 0)
    tHand = default(get(taker, "hand"), 1)
    if gHand != 0 and gHand != 1 or tHand != 0 and tHand != 1:
        raise RangeError("planHandover: hand must be 0 or 1")
    gFig = get(giver, "figure")
    tFig = get(taker, "figure")
    stage = gFig.root.parent
    propAnc = prop.parent
    while propAnc and propAnc != stage:
        propAnc = propAnc.parent
    if not stage or tFig.root.parent != stage or not propAnc:
        raise RangeError("planHandover: prop, giver, and taker must share the same stage")
    passInfo = passPointsOf(prop)
    gFrame = resolveGrip(prop, default(get(giver, "grip"), 0), passInfo)
    tFrame = resolveGrip(prop, default(get(taker, "grip"), 1), passInfo)
    if gFrame == tFrame:
        raise RangeError("planHandover: giver and taker grips must differ")
    hDiff = abs((gFig.dims.height if nil(gFig.height) else gFig.height) - (tFig.dims.height if nil(tFig.height)
        else tFig.height))
    if hDiff > HANDOVER_LIMITS.maxHeightDiff + 1e-6:
        raise RangeError(f"planHandover: figure heights differ by {fixed(hDiff * 100, 0)} cm (maximum supported is 35 cm)")
    gBase0 = evalBase(get(giver, "base"), start, "giver.base", gHand)
    tBase0 = evalBase(get(taker, "base"), start, "taker.base", tHand)
    gSeated = isSeatedPose(gFig, gBase0)
    tSeated = isSeatedPose(tFig, tBase0)
    gFX = math.sin(gBase0.root.yaw or 0)
    gFZ = math.cos(gBase0.root.yaw or 0)
    tFX = math.sin(tBase0.root.yaw or 0)
    tFZ = math.cos(tBase0.root.yaw or 0)
    dxPair = tBase0.root.x - gBase0.root.x
    dzPair = tBase0.root.z - gBase0.root.z
    dPair = math.hypot(dxPair, dzPair)
    if dPair > 0.05:
        ux = dxPair / dPair
        uz = dzPair / dPair
        gAng = math.acos(clamp(gFX * ux + gFZ * uz, -1, 1))
        tAng = math.acos(clamp(-(tFX * ux + tFZ * uz), -1, 1))
        if gAng > HANDOVER_LIMITS.maxTurnAway + 1e-4:
            raise RangeError(f"planHandover: giver ({text(gFig.name)}) is turned {fixed(div(gAng, DEG), 0)} deg away from partner (max 60 deg); turn to each other first (planTurnInPlace)")
        if tAng > HANDOVER_LIMITS.maxTurnAway + 1e-4:
            raise RangeError(f"planHandover: taker ({text(tFig.name)}) is turned {fixed(div(tAng, DEG), 0)} deg away from partner (max 60 deg); turn to each other first (planTurnInPlace)")
    explicitPos = None
    fixedMeetQ = None
    layPos = None
    layQuat = None
    if not nil(meet):
        if isinstance(meet, list) or get(meet, "isVector3"):
            explicitPos = readVec3(meet, "meet")
        elif is_object(meet):
            if not nil(get(meet, "position")):
                explicitPos = readVec3(get(meet, "position"), "meet.position")
            if not nil(get(meet, "quaternion")):
                fixedMeetQ = readQuat(get(meet, "quaternion"), "meet.quaternion")
            if not explicitPos and not fixedMeetQ:
                raise RangeError("planHandover: meet object must supply position and/or quaternion")
        else:
            raise RangeError("planHandover: meet must be [x, y, z], Vector3, or { position, quaternion }")
    if not nil(lay):
        if not is_object(lay) or nil(lay.position):
            raise RangeError("planHandover: lay must be { position, quaternion? }")
        layPos = readVec3(lay.position, "lay.position")
        if not nil(lay.quaternion):
            layQuat = readQuat(lay.quaternion, "lay.quaternion")
    spillable = isSpillable(prop, passInfo)
    useTwoHanded = twoHanded is True or twoHanded == "auto" and passInfo.twoHanded
    localBox = propLocalBounds(prop)
    propCenterLocal = localBox.getCenter(V()).multiply(prop.scale)
    gStartPos = readVec3(gBase0.hands[gHand].pos, "giver.base hand")
    tStartPos = readVec3(tBase0.hands[tHand].pos, "taker.base hand")
    hasGAway = bool(get(giver, "away"))
    hasTAway = bool(get(taker, "away"))
    gAwayPos = readVec3(get(giver, "away"), "giver.away") if hasGAway else gStartPos.clone()
    tAwayPos = readVec3(get(taker, "away"), "taker.away") if hasTAway else tStartPos.clone()
    gProbe = createPoseBuffer()
    tProbe = createPoseBuffer()
    gM = measureRestAndStart(gFig, gBase0, gHand, gAwayPos, hasGAway, gProbe)
    tM = measureRestAndStart(tFig, tBase0, tHand, tAwayPos, hasTAway, tProbe)
    prop.updateWorldMatrix(True, True)
    gToT = V(dxPair, 0, dzPair)
    if gToT.lengthSq() > 1e-6:
        gToT.normalize()
    else:
        gToT.set(1, 0, 0)
    pairYaw = math.atan2(-float(gToT.z), gToT.x)
    def yawOf(q):
        return 2 * math.atan2(q.y, q.w)
    hasExplicitGQuat = bool(truthy(gBase0.hands[gHand].quat))
    inProp = gStartPos.clone().sub(prop.position).applyQuaternion(prop.quaternion.clone().invert()).divide(prop.scale)
    chainedHold = hasExplicitGQuat and localBox.distanceToPoint(inProp) <= 0.03
    def twoWays(fig, hand, frame, grip):
        return [createHoldSafe(fig, hand, prop, frame, grip, Obj(flip=flip)) for flip in [False, True]]
    keepEdge = bool(layQuat and isinstance(get(giver, "grip"), str) and isinstance(get(taker, "grip"), str))
    roles = passRoles(Obj(prop=prop, box=localBox, giver=Obj(figure=gFig, hand=gHand, frame=gFrame),
        taker=Obj(figure=tFig, hand=tHand, frame=tFrame), spill=spillable, rise=0 if gSeated == tSeated else 1
        if gSeated else -1, yaw=yawOf(fixedMeetQ) - pairYaw if fixedMeetQ else 0, around=chainedHold,
        keepEdge=keepEdge))
    gHolds = undefined
    if chainedHold:
        # The giver has the thing in hand already and keeps it as it is.
        toProp = gM.startQuat.clone().invert().multiply(prop.quaternion)
        frame = merge(gFrame, node=prop, origin=inProp.toArray())
        locked = merge(createHoldSafe(gFig, gHand, prop, gFrame, default(get(giver, "grip"), 0)), frame=frame,
            at=inProp, kind="round", role=bool(roles), exit=V(0, 0.5, -0.87), leave=0.08, toProp=toProp,
            toHand=toProp.clone().invert(), spin=0, shape=cleanShape(gBase0.hands[gHand].shape, gFig))
        locked.attach = createGripBinding(gFig, gHand, prop, frame)
        locked.setSpin = lambda *_: locked
        gHolds = [locked]
    else:
        gHolds = roles.giver() if roles else twoWays(gFig, gHand, gFrame, default(get(giver, "grip"), 0))
    tHolds = roles.taker(gripLocal(gHolds[0], V())) if roles else twoWays(tFig, tHand, tFrame, default(get(taker,
        "grip"), 1))
    gGripLocal = gripLocal(gHolds[0], V())
    tGripLocal = gripLocal(tHolds[0], V())
    gripMidLocal = roles.mid if roles else gGripLocal.clone().add(tGripLocal).multiplyScalar(0.5)
    if not roles and gGripLocal.distanceTo(tGripLocal) < 0.015 and V(*gFrame.z).dot(V(*tFrame.z)) > 0.5:
        raise RangeError("planHandover: giver and taker grips occupy the same point and side on the prop")
    loY = max(gM.shoulder.y - 0.56 * gFig.scale, tM.shoulder.y - 0.56 * tFig.scale)
    hiY = min(gM.shoulder.y - 0.16 * gFig.scale, tM.shoulder.y - 0.16 * tFig.scale)
    defaultTarget = V(0.5 * (gM.shoulder.x + tM.shoulder.x), clamp(0.5 * (gM.elbowY + tM.elbowY), loY,
        hiY) if loY <= hiY else 0.5 * (loY + hiY), 0.5 * (gM.shoulder.z + tM.shoulder.z))
    if roles:
        defaultTarget.x = lerp(defaultTarget.x, 0.5 * (gBase0.root.x + tBase0.root.x), 0.5)
        defaultTarget.z = lerp(defaultTarget.z, 0.5 * (gBase0.root.z + tBase0.root.z), 0.5)
    faceDot = gFX * tFX + gFZ * tFZ
    if faceDot > 0.15:
        sc = (0.24 + 0.14 * clamp((faceDot - 0.15) / 0.55)) * min(gFig.scale, tFig.scale)
        defaultTarget.x += 0.5 * (gFX + tFX) * sc
        defaultTarget.z += 0.5 * (gFZ + tFZ) * sc
    gSpins = EDGE_SPINS if chainedHold or roles else CYL_SPINS
    tSpins = EDGE_SPINS if roles else CYL_SPINS
    tightGrips = gGripLocal.distanceTo(tGripLocal) < 0.13
    tToG = gToT.clone().negate()
    headings = [fixedMeetQ] if fixedMeetQ else [Q().setFromAxisAngle(UP, i * 2 * pi / 12) for i in range(12)]
    if roles and not fixedMeetQ:
        toPair = Q().setFromAxisAngle(UP, pairYaw)
        headings = [q.multiply(roles.base) for q in headings] if chainedHold else [toPair.clone().multiply(q)
            for q in roles.turns]
    gMeetBase0 = addMeetShift(copyPose(createPoseBuffer(), gBase0), gFig, gHand, gSeated, bool(roles))
    tMeetBase0 = addMeetShift(copyPose(createPoseBuffer(), tBase0), tFig, tHand, tSeated, bool(roles))
    def applySol(fig, base0, hand, sol, buf):
        copyPose(buf, base0)
        addLean(buf, sol.lean, fig)
        buf.hands[hand].pos = [*sol.key.pos]
        buf.hands[hand].quat = [*sol.key.quat]
        buf.hands[hand].hold = 1
        buf.hands[hand].swivel = sol.swivel
        if sol.key.shape:
            buf.hands[hand].shape = sol.key.shape
        fig.applyPose(buf)
    def solveArm(fig, base0, hand, holds, spins, mPos, mQuat, obb, buf, seated, awayDir=undefined, extraSolved=None,
            preferHold=undefined, toPartner=undefined):
        if awayDir is undefined:
            awayDir = None
        if preferHold is undefined:
            preferHold = None
        if toPartner is undefined:
            toPartner = None
        def evalOne(hold, extraLean=undefined, *_):
            if extraLean is undefined:
                extraLean = 0
            def fn(leaned):
                dl = leaned.spine.pitch - (base0.spine.pitch or 0) + extraLean
                if extraLean > 0:
                    addLean(leaned, extraLean, fig)
                elif leaned.spineDistribution and abs(dl) > 1e-6:
                    leaned.spineDistribution.lumbar.pitch = (get(get(base0.spineDistribution, "lumbar"),
                        "pitch") or 0) + 0.42 * dl
                    leaned.spineDistribution.thoracic.pitch = (get(get(base0.spineDistribution, "thoracic"),
                        "pitch") or 0) + 0.58 * dl
                r = comfortSpin(fig, leaned, hand, lambda spin=undefined, *_: [placeKey(hold.setSpin(spin), mPos,
                    mQuat)], Obj(spins=spins, swivels=SWIVELS, prefer=(lambda spin=undefined, *_: preferHold(hold,
                    spin)) if preferHold else None, solved=lambda f, h, *_: armPenalty(f, h, obb, seated, awayDir,
                    toPartner) + (propBodyPenalty(f, obb, seated, propWorldMinY(localBox, mPos, mQuat,
                    prop.scale)) if obb else 0) + (extraSolved(f, h, hold) if extraSolved else 0)))
                return merge(r, key=placeKey(hold.setSpin(r.spin), mPos, mQuat, Obj(swivel=r.swivel)), hold=hold)
            lr = leanToReach(fig, base0, fn, Obj(most=max(0.02, HANDOVER_LIMITS.maxLean - extraLean - (0 if explicitPos
                else 0.025)), reach=0.835 if roles and not seated else 0.925))
            totalLean = clamp(lr.lean + extraLean, 0, HANDOVER_LIMITS.maxLean)
            residual = 0
            wOver = 0
            armBad = False
            cand = merge(lr.key, lean=totalLean)
            def fn_2(*_):
                nonlocal residual, wOver, armBad
                prev = fig.pose
                applySol(fig, base0, hand, cand, buf)
                residual = fig.state.hands[hand].residual
                wOver = wristOverRad(fig, hand, _wrist, 2.0 * DEG if hold.kind == "sheet" else 0)
                readArmPosture(fig, hand, _arm)
                armBad = _arm.drawnIn > 0.40 and _arm.goesOut > 0.20 or _arm.inside > -0.02
                if prev:
                    fig.applyPose(prev)
            tryPoses(fig, fn_2)
            return merge(cand, residual=residual, wOver=wOver, armBad=armBad)
        # Fast 2-swivel pre-screen when a role returns many candidate grips so planning stays fast without pruning good holds.
        pool = holds
        if len(holds) > 10 and len(spins) == 1:
            scored = []
            def fn(*_):
                prev = fig.pose
                for hold in holds:
                    k = placeKey(hold.setSpin(spins[0]), mPos, mQuat, Obj(swivel=-0.35))
                    bestSc = math.inf
                    for sw in [-0.80, -0.25, 0.25]:
                        copyPose(buf, base0)
                        buf.hands[hand].pos = [*k.pos]
                        buf.hands[hand].quat = [*k.quat]
                        buf.hands[hand].hold = 1
                        buf.hands[hand].swivel = sw
                        if hold.shape:
                            buf.hands[hand].shape = hold.shape
                        fig.applyPose(buf)
                        sc = (preferHold(hold, spins[0]) if preferHold else 0) + armPenalty(fig, hand, obb, seated,
                            awayDir, toPartner) + (extraSolved(fig, hand, hold) if extraSolved else 0) + 1e5 * max(0,
                            fig.state.hands[hand].residual - 0.06)
                        if sc < bestSc:
                            bestSc = sc
                    scored.append(Obj(hold=hold, sc=bestSc))
                if prev:
                    fig.applyPose(prev)
            tryPoses(fig, fn)
            scored.sort(key=lambda a: a.sc)
            pool = [x.hold for x in scored[0:10]]
        results = sort([evalOne(hold, 0) for hold in pool], lambda a, b: a.cost - b.cost)
        # Before bending a wrist past comfort bounds, allow a subtle trunk lean across the top candidates.
        if js_at(results, 0) and results[0].wOver > 1e-3:
            topK = results[0:min(3, len(results))]
            extraLeans = [0.14, 0.24, 0.32] if gSeated != tSeated else [0.08]
            for cand in topK:
                if cand.lean >= 0.30:
                    continue
                for el in extraLeans:
                    if cand.lean + el > HANDOVER_LIMITS.maxLean + 1e-3:
                        continue
                    alt = evalOne(cand.hold, el)
                    if alt.residual <= REACH_RESIDUAL and alt.cost + 70 * alt.lean < results[0].cost + 70 * results[0].lean:
                        results[0] = alt
            results.sort(key=lambda a: a.cost)
        return results
    # Cache each giver hold's start-pose wrist comfort so the planner picks a hold comfortable at BOTH start and meet.
    gStartCache = Map()
    def gStartComfortPen(hold):
        if chainedHold or hasExplicitGQuat:
            return 0
        if gStartCache.has(hold):
            return gStartCache.get(hold)
        bestPen = math.inf
        baseQ = Q() if nil(got := get(roles, "base")) else got
        def fn(*_):
            nonlocal bestPen
            prev = gFig.pose
            for i in range(8):
                q = Q().setFromAxisAngle(UP, i * pi / 4).multiply(baseQ).multiply(hold.toHand)
                for sw in [-0.70, -0.35, 0.0, 0.25]:
                    copyPose(gProbe, gBase0)
                    gProbe.hands[gHand].pos = [gStartPos.x, gStartPos.y, gStartPos.z]
                    gProbe.hands[gHand].quat = [q.x, q.y, q.z, q.w]
                    gProbe.hands[gHand].hold = 1
                    gProbe.hands[gHand].swivel = sw
                    gFig.applyPose(gProbe)
                    ov = wristOverRad(gFig, gHand)
                    c = 2600 * div(ov, 10 * DEG) ** 2 + 1200 * div(ov, 10 * DEG) if ov > 1e-3 else 0
                    if c < bestPen:
                        bestPen = c
                    if bestPen == 0:
                        break
                if bestPen == 0:
                    break
            if prev:
                gFig.applyPose(prev)
        tryPoses(gFig, fn)
        gStartCache.set(hold, bestPen)
        return bestPen
    def fn(hold=undefined, spin=undefined, *_):
        hold.setSpin(spin)
        uY = _vE.copy(UP).applyQuaternion(_qA.copy(gM.startQuat).multiply(hold.toProp)).y
        return 3500 * (1 - uY) if uY < 0.985 else 0
    gPreferHold = (fn if hasExplicitGQuat else (lambda hold=undefined,
        *_: gStartComfortPen(hold))) if not chainedHold else None
    hintFor = None
    hintKey = ""
    hintCost = 0
    def layTiltFor(hold):
        return 0 if spillable or hold.kind == "round" else HANDOVER_LIMITS.layTilt
    def tLayHint(hold, spin, mQuat):
        nonlocal hintFor, hintKey, hintCost
        if hintFor == hold and hintKey == f"{text(spin)} {text(mQuat.toArray())}":
            return hintCost
        hintFor = hold
        hintKey = f"{text(spin)} {text(mQuat.toArray())}"
        hold.setSpin(spin)
        # When layQuat is omitted, evaluate the taker's natural side-table facing orientation rather than meet orientation.
        qUse = layQuat
        if not qUse:
            out = V(0, 0, -1)
            if hold.exit:
                out.copy(hold.exit)
            out.applyQuaternion(hold.toHand).applyQuaternion(Q() if nil(got := get(roles, "base")) else got)
            own = V(tBase0.root.x - layPos.x, 0, tBase0.root.z
                - layPos.z).normalize().addScaledVector(V(*rootSpace(tBase0, tHand).dir(1, 0, 0)), 0.35)
            qUse = Q().setFromAxisAngle(UP, math.atan2(own.x, own.z) - math.atan2(out.x,
                out.z)).multiply(Q() if nil(got_2 := get(roles, "base")) else got_2)
        li = buildLayDrop(layPos, qUse, hold, localBox, prop.scale, layTiltFor(hold))
        k = placeKey(hold, li.tiltedPos, li.tiltedQuat)
        pen = math.inf
        def fn(*_):
            nonlocal pen
            prev = tFig.pose
            packPropOBB(localBox, li.tiltedPos, li.tiltedQuat, prop.scale, _obb2)
            for sw in [-0.70, -0.35, 0.0, 0.25]:
                copyPose(tProbe, tBase0)
                tProbe.hands[tHand].pos = [*k.pos]
                tProbe.hands[tHand].quat = [*k.quat]
                tProbe.hands[tHand].hold = 1
                tProbe.hands[tHand].swivel = sw
                tFig.applyPose(tProbe)
                c = armPenalty(tFig, tHand, _obb2, tSeated) * 0.95 + (600 if tFig.state.hands[tHand].residual > 0.04
                    else 0)
                if c < pen:
                    pen = c
            if prev:
                tFig.applyPose(prev)
        tryPoses(tFig, fn)
        hintCost = pen
        return hintCost
    bestMeet = None
    bestShort = Obj(who="giver", shortM=math.inf, gripY=gM.elbowY)
    sideAxis = V(-gToT.z, 0, gToT.x)
    lifts = ([-0.14, -0.06, 0.02, 0.09] if not gSeated and tSeated else [0, 0.07, 0.14, -0.06]) if nil(got := get(roles,
        "lifts")) else got
    targetAttempts = [explicitPos] if explicitPos else [*[defaultTarget.clone().addScaledVector(UP,
        up) for up in lifts], defaultTarget.clone().addScaledVector(gToT, 0.08).addScaledVector(UP,
        0.08 if gSeated and not tSeated else -0.10 if not gSeated and tSeated else 0.03),
        defaultTarget.clone().addScaledVector(gToT, -0.08).addScaledVector(UP, 0.02 if not gSeated and tSeated
        else 0.05), defaultTarget.clone().addScaledVector(sideAxis, 0.06).addScaledVector(UP,
        -0.10 if not gSeated and tSeated else 0), defaultTarget.clone().addScaledVector(sideAxis,
        -0.06).addScaledVector(UP, -0.10 if not gSeated and tSeated else 0)]
    gAwayD = V()
    tAwayD = V()
    sameOrigin = gGripLocal.distanceTo(tGripLocal) < 0.015
    useAwayG = gGripLocal.distanceTo(propCenterLocal) > 0.025 or sameOrigin
    useAwayT = tGripLocal.distanceTo(propCenterLocal) > 0.025 or sameOrigin
    for tgt in targetAttempts:
        for mQuat in headings:
            mPos = explicitPos.clone() if explicitPos else tgt.clone().sub(gripMidLocal.clone().applyQuaternion(mQuat))
            packPropOBB(localBox, mPos, mQuat, prop.scale, _obb)
            gOut = gripOutDir(gHolds[0], mQuat, propCenterLocal, gAwayD) if useAwayG and not roles else None
            tOut = gripOutDir(tHolds[0], mQuat, propCenterLocal, tAwayD) if useAwayT and not roles else None
            gRanked = solveArm(gFig, gMeetBase0, gHand, gHolds, gSpins, mPos, mQuat, _obb, gProbe, gSeated, gOut, None,
                gPreferHold, None if roles else gToT)
            # Evaluate the top 3 giver holds to keep planning fast while still exploring wrist-friendly pairs.
            for gSol_2 in gRanked[0:3]:
                if gSol_2.residual > (0.0008 if gSol_2.lean > 0.25 else REACH_RESIDUAL):
                    if gSol_2.residual < bestShort.shortM:
                        bestShort = Obj(who="giver", shortM=gSol_2.residual, gripY=gSol_2.key.pos[1])
                    continue
                tSol_2 = None
                pairCost = 0
                def fn_2(*_, gSol_2=gSol_2, mPos=mPos, mQuat=mQuat, tOut=tOut):
                    nonlocal tSol_2
                    gp = gFig.pose
                    applySol(gFig, gMeetBase0, gHand, gSol_2, gProbe)
                    tSol_2 = solveArm(tFig, tMeetBase0, tHand, tHolds, tSpins, mPos, mQuat, _obb, tProbe, tSeated, tOut,
                        lambda f=undefined, h=undefined, hold=undefined, *_: pairHandPenalty(gFig, gHand, f, h,
                        tightGrips and not roles, roles and [gSol_2.hold, hold]), (lambda hold=undefined,
                        spin=undefined, *_: tLayHint(hold, spin, mQuat)) if lay else None, None if roles else tToG)[0]
                    def fn(*_):
                        nonlocal pairCost
                        tp = tFig.pose
                        applySol(tFig, tMeetBase0, tHand, tSol_2, tProbe)
                        pairCost = pairHandPenalty(gFig, gHand, tFig, tHand, tightGrips and not roles,
                            roles and [gSol_2.hold, tSol_2.hold])
                        if tp:
                            tFig.applyPose(tp)
                    tryPoses(tFig, fn)
                    if gp:
                        gFig.applyPose(gp)
                tryPoses(gFig, fn_2)
                if tSol_2.residual > REACH_RESIDUAL:
                    if tSol_2.residual < bestShort.shortM:
                        bestShort = Obj(who="taker", shortM=tSol_2.residual, gripY=tSol_2.key.pos[1])
                    continue
                sideAlign = gToT.dot(_vA.copy(tGripLocal).sub(gGripLocal).applyQuaternion(mQuat))
                armClean = not gSol_2.armBad and not tSol_2.armBad
                wristClean = gSol_2.wOver <= 1e-4 and tSol_2.wOver <= 1e-4
                leanWeight = 140 if gSeated != tSeated else 450
                total = gSol_2.cost + tSol_2.cost + pairCost + (8000 * (-sideAlign / 0.1) if not roles and sideAlign < 0
                    else 0) + 18 * (gSol_2.lean + tSol_2.lean) + (leanWeight * ((gSol_2.lean / 0.15) ** 2 + (tSol_2.lean
                    / 0.15) ** 2) if roles else 0)
                pairClean = not roles or pairCost < 4000
                rank = (2 if armClean else 0) + (1 if armClean and pairClean and wristClean else 0)
                if not bestMeet or rank > bestMeet.rank or rank == bestMeet.rank and total < bestMeet.total:
                    bestMeet = Obj(total=total, rank=rank, armClean=armClean, wristClean=wristClean, mPos=mPos,
                        mQuat=mQuat, gSol=gSol_2, tSol=tSol_2)
        if bestMeet and bestMeet.armClean and bestMeet.wristClean and bestMeet.total < 90 and index_of(targetAttempts,
                tgt) > 0:
            break
    if not bestMeet:
        hint = "" if explicitPos and abs(bestShort.gripY
            - explicitPos.y) <= 0.25 else f" (grip at y = {fixed(bestShort.gripY, 2)} m; pass an explicit meet)"
        raise RangeError(f"planHandover: {text(bestShort.who)} ({text(gFig.name if bestShort.who == "giver" else tFig.name)}) cannot reach meet even with 0.35 rad lean (short by {fixed(bestShort.shortM * 100, 1)} cm){hint}")
    meetPos, meetQuat, gSol, tSol = bestMeet.mPos, bestMeet.mQuat, bestMeet.gSol, bestMeet.tSol
    # Something small is caught as it hangs (`tCatch`) and then lies in the closed hand (`tHold`).
    gHold = gSol.hold.setSpin(gSol.spin)
    tCatch = tSol.hold.setSpin(tSol.spin)
    # Apply continuous micro-alignment with the exact meet-time gaze posture so wrists stay inside comfort bounds.
    meetGazePt = toVec3Raw(placeKey(gHold, meetPos, meetQuat).pos).add(toVec3Raw(placeKey(tCatch, meetPos,
        meetQuat).pos)).multiplyScalar(0.5)
    meetMaxPitch = 0.22 if gSeated != tSeated else 0.28
    gMeetGaze = Obj(target=meetGazePt, opts=Obj(weight=1, maxYaw=0.52, maxPitch=meetMaxPitch, thoraxShare=max(0,
        0.18 * (1 - div(gSol.lean, HANDOVER_LIMITS.maxLean)))))
    tMeetGaze = Obj(target=meetGazePt, opts=Obj(weight=1, maxYaw=0.52, maxPitch=meetMaxPitch, thoraxShare=max(0,
        0.18 * (1 - div(tSol.lean, HANDOVER_LIMITS.maxLean)))))
    def meetMaxDelta(h):
        return ((9.0 * DEG if gSeated != tSeated else 2.5 * DEG) if h.thick else 5.0
            * DEG) if h.kind == "sheet" else 46 * DEG if fixedMeetQ else 34 * DEG
    meetMargin = 0.9 * DEG if spillable else 2.8 * DEG
    # Nudge keyframe swivel slightly outward when dressed-body outline shows the upper arm grazing the trunk.
    def clearPoseSwivel(fig, base0, hand, pos, quat, sw0, lean, shape, gaze, allowOver, probe):
        if not fig.garments or not roles:
            return sw0
        bestSw = sw0
        def fn(*_):
            nonlocal bestSw
            prev = fig.pose
            outline = createBodyOutline(fig)
            copyPose(probe, base0)
            addLean(probe, lean, fig)
            probe.hands[hand].pos = [pos.x, pos.y, pos.z]
            probe.hands[hand].quat = [quat.x, quat.y, quat.z, quat.w]
            probe.hands[hand].hold = 1
            probe.hands[hand].swivel = sw0
            if shape:
                probe.hands[hand].shape = shape
            if gaze:
                applyGazeToward(fig, probe, gaze.target, gaze.opts)
            fig.applyPose(probe)
            outline.update(None, Obj(unpressed=True))
            dep0 = armDepth(fig, hand, Obj(outline=outline, includeHand=False, from06=False, signed=True,
                skipUpdate=True))
            if dep0 > -0.005:
                bestDep = dep0
                for ds in [0.04, 0.08, 0.12, 0.16, 0.22, 0.28, 0.36, 0.44]:
                    sw = clamp(sw0 + ds, -1.02, 0.44)
                    probe.hands[hand].swivel = sw
                    fig.applyPose(probe)
                    if fig.state.hands[hand].residual > REACH_RESIDUAL:
                        continue
                    readArmPosture(fig, hand, _arm)
                    if _arm.drawnIn > 0.38 and _arm.goesOut > 0.18 or _arm.inside > -0.025 or _arm.abduction > 42:
                        continue
                    if wristOverRad(fig, hand, _wrist, 0) > allowOver:
                        continue
                    dep = armDepth(fig, hand, Obj(outline=outline, includeHand=False, from06=False, signed=True,
                        skipUpdate=True))
                    if dep < bestDep - 0.0003:
                        bestDep = dep
                        bestSw = sw
                    if bestDep <= -0.006:
                        break
            if prev:
                fig.applyPose(prev)
        tryPoses(fig, fn)
        return bestSw
    kg0 = placeKey(gHold, meetPos, meetQuat, Obj(swivel=gSol.swivel))
    gSol.swivel = clearPoseSwivel(gFig, gMeetBase0, gHand, toVec3Raw(kg0.pos), Q().set(*kg0.quat), gSol.swivel,
        gSol.lean, gHold.shape, gMeetGaze, 1e-4, gProbe)
    kt0 = placeKey(tCatch, meetPos, meetQuat, Obj(swivel=tSol.swivel))
    tSol.swivel = clearPoseSwivel(tFig, tMeetBase0, tHand, toVec3Raw(kt0.pos), Q().set(*kt0.quat), tSol.swivel,
        tSol.lean, get(tCatch, "shape"), tMeetGaze, 1e-4, tProbe)
    if not chainedHold and meetMaxDelta(gHold) > 0:
        gHold = refineHoldWrist(gFig, gMeetBase0, gHand, gHold, gSol.lean, gSol.swivel, meetPos, meetQuat, gProbe,
            meetMaxDelta(gHold), meetMargin, gMeetGaze)
    if meetMaxDelta(tCatch) > 0:
        tCatch = refineHoldWrist(tFig, tMeetBase0, tHand, tCatch, tSol.lean, tSol.swivel, meetPos, meetQuat, tProbe,
            meetMaxDelta(tCatch), meetMargin, tMeetGaze)
    tHold = default(get(tCatch, "rest"), tCatch)
    falls = bool(truthy(get(tCatch, "rest")))
    tIsBook = isFlat(tHold)
    gGripLocal = gripLocal(gHold, V())
    tGripLocal = gripLocal(tHold, V())
    gHoldShape = cleanShape(gHold.shape, gFig)
    tHoldShape = cleanShape(tHold.shape, tFig)
    tCatchShape = cleanShape(get(tCatch, "shape"), tFig) if falls else tHoldShape
    gMeetKey = placeKey(gHold, meetPos, meetQuat, Obj(swivel=gSol.swivel, shape=gHoldShape))
    tMeetKey = placeKey(tCatch, meetPos, meetQuat, Obj(swivel=tSol.swivel, shape=tHoldShape))
    gMeetPos = toVec3Raw(gMeetKey.pos)
    tMeetPos = toVec3Raw(tMeetKey.pos)
    gMeetQuat = Q().set(*gMeetKey.quat)
    tMeetQuat = Q().set(*tMeetKey.quat)
    keepUpright = spillable or bool(roles) or _vE.copy(UP).applyQuaternion(meetQuat).y > math.cos(HANDOVER_LIMITS.maxUprightTilt)
    gStartToProp = None
    if not hasExplicitGQuat and keepUpright:
        level = levelled(meetQuat, Q() if nil(got_2 := get(roles, "base")) else got_2)
        def solved(f, h, k, *_):
            _qB.set(*k.quat).multiply(gHold.toProp)
            _vD.copy(gGripLocal).applyQuaternion(_qB).negate().add(f.state.hands[h].grasp)
            packPropOBB(localBox, _vD, _qB, prop.scale, _obb)
            return armPenalty(f, h, _obb, gSeated) + propBodyPenalty(f, _obb, gSeated, propWorldMinY(localBox, _vD, _qB,
                prop.scale))
        uSol = comfortSpin(gFig, gBase0, gHand, lambda a=undefined, *_: [freezeKey(gStartPos, Q().setFromAxisAngle(UP,
            a).multiply(level).multiply(gHold.toHand), 1, gM.startSwivel, gHoldShape)], Obj(spins=CYL_SPINS,
            swivels=SWIVELS, solved=solved))
        uprightPropQ = Q().setFromAxisAngle(UP, uSol.spin).multiply(level)
        candQ = uprightPropQ.clone().multiply(gHold.toHand)
        uRes = 1
        def fn_3(*_):
            nonlocal uRes, gStartToProp
            prev = gFig.pose
            copyPose(gProbe, gBase0)
            gProbe.hands[gHand].pos = [gStartPos.x, gStartPos.y, gStartPos.z]
            gProbe.hands[gHand].quat = [candQ.x, candQ.y, candQ.z, candQ.w]
            gProbe.hands[gHand].hold = 1
            gProbe.hands[gHand].swivel = uSol.swivel
            gProbe.hands[gHand].shape = gHoldShape
            gFig.applyPose(gProbe)
            uRes = gFig.state.hands[gHand].residual
            # Align the starting hand wrist within comfort bounds while keeping spillable props strictly upright and clear of walls.
            startMargin = 0.6 * DEG if spillable else 2.6 * DEG
            if wristOverRad(gFig, gHand, _wrist, startMargin) > 1e-4:
                beforeQ = candQ.clone()
                maxStartDelta = 28 * DEG if spillable else 38 * DEG
                clampMargin = 1.4 * DEG if spillable else 3.6 * DEG
                for it in range(3):
                    if not clampHandQuatToComfort(gFig, gHand, candQ, None, clampMargin):
                        break
                    dStart = beforeQ.angleTo(candQ)
                    if dStart > maxStartDelta:
                        _qD.copy(candQ)
                        candQ.copy(beforeQ).slerp(_qD, div(maxStartDelta, dStart))
                        break
                    gProbe.hands[gHand].quat = [candQ.x, candQ.y, candQ.z, candQ.w]
                    gFig.applyPose(gProbe)
                    if wristOverRad(gFig, gHand, _wrist, startMargin) <= 1e-4:
                        break
                if spillable and beforeQ.angleTo(candQ) > 1e-4:
                    gStartToProp = candQ.clone().invert().multiply(uprightPropQ)
            if prev:
                gFig.applyPose(prev)
        tryPoses(gFig, fn_3)
        if uRes <= REACH_RESIDUAL + 0.002:
            gM.startQuat.copy(candQ)
            gM.startSwivel = uSol.swivel
        elif spillable:
            raise RangeError(f"planHandover: giver ({text(gFig.name)}) cannot hold {text(prop.name)} upright at start pose")
    if spillable:
        startPropQ = _qA.copy(gM.startQuat).multiply(gHold.toProp if nil(gStartToProp) else gStartToProp)
        tilt = max(math.acos(clamp(_vE.copy(UP).applyQuaternion(startPropQ).y, -1, 1)),
            math.acos(clamp(_vE.copy(UP).applyQuaternion(meetQuat).y, -1, 1)))
        if tilt > HANDOVER_LIMITS.maxUprightTilt + 1e-3:
            raise RangeError(f"planHandover: {text(prop.name)} tilts {fixed(div(tilt, DEG), 1)} deg (upright liquid limit is 8 deg)")

    # Optional supportive second hand for hot tea and cup-with-saucer handovers.
    gSupport = None
    tSupport = None
    if useTwoHanded:
        def fn_4(*_):
            def fn(*_):
                nonlocal gSupport, tSupport
                gp = gFig.pose
                tp = tFig.pose
                applySol(gFig, gBase0, gHand, gSol, gProbe)
                applySol(tFig, tBase0, tHand, tSol, tProbe)
                gSupport = solveSupportHand(gFig, gBase0, 1 - gHand, gHand, gSol.lean, meetPos, meetQuat, localBox,
                    prop.scale, gToT, tFig, tHand, gProbe)
                tSupport = solveSupportHand(tFig, tBase0, 1 - tHand, tHand, tSol.lean, meetPos, meetQuat, localBox,
                    prop.scale, tToG, gFig, gHand, tProbe)
                if gp:
                    gFig.applyPose(gp)
                if tp:
                    tFig.applyPose(tp)
            return tryPoses(tFig, fn)
        tryPoses(gFig, fn_4)

    # The fingers open while the thing still rests in them, and go on opening as the hand leaves.
    pullDist = gHold.leave * gFig.scale if gHold.leave else HANDOVER_LIMITS.pullBackDist
    pullDur = clamp(pullDist / 0.34, PULL_DUR, 0.32)
    gOpenShape = makeOpenShape(gHoldShape, gFig, 0.4 if gHold.wide else 0.2 if gHold.kind == "dish" else 0.55
        if gHold.kind == "sheet" else 0.35, gHold)
    gOpenPlan = planHandTransition(gHoldShape, gOpenShape, Obj(duration=HANDOVER_LIMITS.openStillDur, figure=gFig))
    gOpenDur = max(HANDOVER_LIMITS.openStillDur, gOpenPlan.duration)
    gPullShapePlan = planHandTransition(gOpenShape, makeOpenShape(gHoldShape, gFig, 0.4 if gHold.kind == "dish" else 1,
        gHold, -1), Obj(duration=pullDur, figure=gFig))
    gPullEndShape = copyHandShape(createHandShapeBuffer(), gPullShapePlan.sample(pullDur))
    if not is_finite(shared) or shared < 0.04 or shared > 0.5:
        raise RangeError(f"planHandover: shared ({text(shared)} s) must lie in [0.04, 0.50] s")
    gAwayShape = resolveHandShape(gBase0.hands[gHand].shape)
    tAwayShape = resolveHandShape(tBase0.hands[tHand].shape)
    layInfo = None
    tLayKey = None
    tLayLean = 0
    tLayYaw = 0
    tLayHold = tHold
    tLayOpenShape = None
    tLayOpenPlan = None
    layExit = None
    if lay:
        # Natural torso yaw turn toward a side-table lay target keeps wrists relaxed without twisting across the body.
        tRy = tBase0.root.yaw or 0
        tCs = math.cos(tRy)
        tSn = math.sin(tRy)
        ldx = layPos.x - tBase0.root.x
        ldz = layPos.z - tBase0.root.z
        layFwd = ldx * tSn + ldz * tCs
        layLeft = ldx * tCs - ldz * tSn
        tSide = 1 if tHand else -1
        sameSide = layLeft * tSide > 0
        tLayYaw = clamp(math.atan2(layLeft, max(0.22, layFwd)) * (0.22 if sameSide else 0.56),
            -0.16 if sameSide else -0.34, 0.16 if sameSide else 0.34)
        tLayBase0 = copyPose(createPoseBuffer(), tMeetBase0)
        tLayBase0.spine.yaw = (tLayBase0.spine.yaw or 0) + tLayYaw
        # Without a given turn something round may stand any way it likes, and a flat thing has some choice.
        free = 1 if layQuat else 24 if get(roles, "kind") == "round" or get(roles, "kind") == "dish" else 5
        spread = pi / 12 if free == 24 else 0.35
        if not layQuat:
            # Laid with the hand on the near side: it can leave toward the own body.
            out = V(0, 0, -1)
            if tHold.exit:
                out.copy(tHold.exit)
            out.applyQuaternion(tHold.toHand).applyQuaternion(Q() if nil(got_3 := get(roles, "base")) else got_3)
            own = V(tBase0.root.x - layPos.x, 0, tBase0.root.z
                - layPos.z).normalize().addScaledVector(V(*rootSpace(tBase0, tHand).dir(1, 0, 0)), 0.35)
            layQuat = Q().setFromAxisAngle(UP, math.atan2(own.x, own.z) - math.atan2(out.x,
                out.z)).multiply(Q() if nil(got_4 := get(roles, "base")) else got_4)
        if spillable and math.acos(clamp(_vE.copy(UP).applyQuaternion(layQuat).y, -1,
                1)) > HANDOVER_LIMITS.maxUprightTilt + 1e-3:
            raise RangeError(f"planHandover: lay quaternion tilts {text(prop.name)} past 8 deg")
        # While carrying to a side table, fingers naturally reorient slightly on a cylinder or along the held edge.
        layHoldPool = [tHold, *[h for h in tHolds if h != tHold and abs(h.at.y
            - tHold.at.y) < 0.005][0:8]] if get(roles, "kind") == "round" else [tHold,
            *[h for h in tHolds if h != tHold and h.at.distanceTo(tHold.at) < 0.002][0:8]] if get(roles,
            "kind") == "sheet" else [tHold]
        lSol = None
        for i in range(free):
            q = Q().setFromAxisAngle(UP, (1 if i % 2 else -1) * math.ceil(i / 2) * spread).multiply(layQuat)
            for lh in layHoldPool:
                info = buildLayDrop(layPos, q, lh, localBox, prop.scale, layTiltFor(lh))
                packPropOBB(localBox, info.tiltedPos, info.tiltedQuat, prop.scale, _obb)
                sol = solveArm(tFig, tLayBase0, tHand, [lh], [lh.spin], info.tiltedPos, info.tiltedQuat, _obb, tProbe,
                    tSeated)[0]
                reorientPen = 0 if lh == tHold else 12 * lh.toHand.angleTo(tHold.toHand)
                cost = sol.cost + reorientPen + (1e6 * sol.residual if sol.residual > REACH_RESIDUAL else 0)
                if not lSol or sol.wOver <= 1e-4 and lSol.wOver > 1e-4 and sol.residual <= REACH_RESIDUAL or (sol.wOver <= 1e-4) == (lSol.wOver <= 1e-4) and cost < lSol.total:
                    lSol = merge(sol, total=cost, q=q, hold=lh)
                    layInfo = info
            if lSol and lSol.wOver <= 1e-4 and lSol.residual <= REACH_RESIDUAL and lSol.total < 80:
                break
        tLayHold = lSol.hold
        layGaze = Obj(target=layPos.clone().addScaledVector(UP, 0.02), opts=Obj(weight=1, maxYaw=0.52,
            maxPitch=meetMaxPitch, thoraxShare=max(0, 0.18 * (1 - div(max(tSol.lean, lSol.lean),
            HANDOVER_LIMITS.maxLean)))))
        tLayRefinedFull = refineHoldWrist(tFig, tLayBase0, tHand, tLayHold, lSol.lean, lSol.swivel, layInfo.tiltedPos,
            layInfo.tiltedQuat, tProbe, 54 * DEG, 3.0 * DEG, layGaze)
        tLayRefinedMid = refineHoldWrist(tFig, tLayBase0, tHand, tLayHold, lSol.lean, lSol.swivel, layInfo.tiltedPos,
            layInfo.tiltedQuat, tProbe, 34 * DEG, 3.0 * DEG, layGaze) if tLayRefinedFull != tLayHold else tLayHold
        tLayRefinedMild = refineHoldWrist(tFig, tLayBase0, tHand, tLayHold, lSol.lean, lSol.swivel, layInfo.tiltedPos,
            layInfo.tiltedQuat, tProbe, 20 * DEG, 3.0 * DEG, layGaze) if tLayRefinedFull != tLayHold else tLayHold
        layQuat = lSol.q
        packPropOBB(localBox, layInfo.tiltedPos, layInfo.tiltedQuat, prop.scale, _obb)
        if lSol.residual > REACH_RESIDUAL:
            raise RangeError(f"planHandover: taker ({text(tFig.name)}) cannot reach lay even with 0.35 rad lean (short by {fixed(lSol.residual * 100, 1)} cm)")
        tLayLean = lSol.lean
        # Try wrist-comfortable lay hold first; step down refinement if exit clearance needs it.
        layCands = filter_with([tLayRefinedFull, tLayRefinedMid, tLayRefinedMild, tLayHold], lambda h, idx,
            arr: index_of(arr, h) == idx)
        for candHold in layCands:
            kRaw = placeKey(candHold, layInfo.tiltedPos, layInfo.tiltedQuat, Obj(swivel=lSol.swivel, shape=tHoldShape))
            laySw = clearPoseSwivel(tFig, tLayBase0, tHand, toVec3Raw(kRaw.pos), Q().set(*kRaw.quat), kRaw.swivel,
                tLayLean, tHoldShape, layGaze, 1e-3, tProbe)
            kCand = kRaw if laySw == kRaw.swivel else merge(kRaw, swivel=laySw)
            oShape = makeOpenShape(tHoldShape, tFig, 1 if candHold.kind == "sheet" else 0.8, merge(candHold, idle=[1, 2,
                3, 4]) if candHold.kind == "sheet" else candHold)
            exCand = solveLayExit(tFig, tLayBase0, tHand, candHold, toVec3Raw(kCand.pos), Q().set(*kCand.quat),
                kCand.swivel, tLayLean, tAwayPos, tM.awayQuat, layPos, layQuat, layInfo, localBox, prop.scale, oShape,
                tProbe)
            if get(exCand, "ok") or not layExit:
                tLayHold = candHold
                tLayKey = kCand
                tLayOpenShape = oShape
                layExit = exCand
                if get(exCand, "ok"):
                    break
        tLayOpenPlan = planHandTransition(tHoldShape, tLayOpenShape, Obj(duration=0.24, figure=tFig))
        if not get(layExit, "ok"):
            raise RangeError(f"planHandover: taker ({text(tFig.name)}) has no clear exit path after laying {text(prop.name)}; turn its grip toward the taker or move lay farther away")
    tCarry = solveCarryTarget(tFig, tBase0, tHand, tHold, localBox, gBase0, tMeetQuat.clone().multiply(tHold.toProp)
        if falls else levelled(meetQuat, Q() if nil(got_5 := get(roles, "base")) else got_5) if keepUpright
        else meetQuat, spillable) if not lay and not hasTAway else None
    gAwayFromT = gMeetPos.clone().sub(tMeetPos)
    tAwayFromG = tMeetPos.clone().sub(gMeetPos)
    if gAwayFromT.lengthSq() > 1e-6:
        gAwayFromT.normalize()
        tAwayFromG.normalize()
    gExitDir = gripExitDir(gHold, meetQuat, gMeetQuat, propCenterLocal, gAwayFromT, V())
    tApproachDir = gripExitDir(tHold, meetQuat, tMeetQuat, propCenterLocal, tAwayFromG, V())
    gPullPos = gMeetPos.clone().addScaledVector(gExitDir, pullDist)
    gHangPos = gPullPos.clone().addScaledVector(gExitDir, 0.014 * gFig.scale).addScaledVector(UP, -0.008 * gFig.scale)
    microArc = (hash01(seed + 17) - 0.5) * 0.02
    microGaze = (hash01(seed + 53) - 0.5) * 0.04
    gOutV = V(*rootSpace(gBase0, gHand).dir(1, 0, 0))
    tOutV = V(*rootSpace(tBase0, tHand).dir(1, 0, 0))
    gStartClose = math.hypot(gStartPos.x - gBase0.root.x, gStartPos.z - gBase0.root.z) < 0.22 * gFig.scale
    gOfferCurve = makeClearCurve(gStartPos, gMeetPos, gBase0, gFig, gOutV, Obj(lift=0.03 + microArc,
        out1=0.16 if gStartClose else 0.07, out2=0.04, lead=gToT if gStartClose else None,
        minR1=0.54 if gStartClose else 0.31))
    gRetCurve = makeClearCurve(gHangPos, gAwayPos, gBase0, gFig, gOutV, Obj(lift=0.03, out1=0.14, out2=0.08,
        lead=gExitDir))
    tReachDist = tStartPos.distanceTo(tMeetPos)
    tM1 = radialPush(tStartPos.clone().lerp(tMeetPos, 0.36).addScaledVector(tOutV,
        (0.15 if tSeated or tIsBook else 0.09) * tFig.scale).addScaledVector(UP, (0.04 + microArc) * tFig.scale),
        tBase0.root, (0.32 if tSeated or tIsBook else 0.26) * tFig.scale)
    if tSeated and tM1.y < tBase0.hips.dy + 0.16 * tFig.scale:
        tM1.y = tBase0.hips.dy + 0.16 * tFig.scale
    tApproachCurve = T.CubicBezierCurve3(tStartPos.clone(), tM1, tMeetPos.clone().addScaledVector(tApproachDir,
        max(0.11, 0.22 * tReachDist) * tFig.scale).addScaledVector(tOutV, 0.08 * tFig.scale if tIsBook else 0),
        tMeetPos.clone())
    tDestPos = toVec3Raw(tLayKey.pos) if lay else tCarry.pos0 if tCarry else tAwayPos
    tDestQuat = Q().set(*tLayKey.quat) if lay else tCarry.quat if tCarry else tMeetQuat
    rigidVerticalLay = bool(lay and (spillable or tHold.kind == "round"))
    tCarryCurve = makeClearCurve(tMeetPos, tDestPos, tBase0, tFig, tOutV, Obj(lift=0.05 if lay else 0.025,
        out1=0.16 if tSeated else (0.18 if lay else 0) if roles else 0.12, out2=0.11 if tSeated else (0.12 if lay
        else 0.04) if roles else 0.07, first=gToT if roles and not lay else None, verticalEnd=0.072 * tFig.scale
        if rigidVerticalLay else 0))

    # Pre-solve wrist-comfortable mid-arc swivels and release/transit quaternions so wrists stay relaxed on every frame.
    gOfferMid = solveArcMid(gFig, gBase0, gHand, gOfferCurve.getPoint(0.5, V()), gM.startQuat.clone().slerp(gMeetQuat,
        0.5), 0.5 * (gM.startSwivel + gSol.swivel), 0.5 * gSol.lean, gSeated, gHold.toProp if spillable else None,
        gProbe, gHoldShape)
    tAppMid = solveArcMid(tFig, tBase0, tHand, tApproachCurve.getPoint(0.65, V()), tM.startQuat.clone().slerp(tMeetQuat,
        0.65), 0.5 * (tM.startSwivel + tSol.swivel), 0.65 * tSol.lean, tSeated, None, tProbe, tAwayShape)
    tDestSwivel = tLayKey.swivel if lay else tCarry.swivel if tCarry else tSol.swivel
    tCarryMid = solveArcMid(tFig, tBase0, tHand, tCarryCurve.getPoint(0.5, V()), tMeetQuat.clone().slerp(tDestQuat,
        0.5), 0.5 * (tSol.swivel + tDestSwivel), 0.5 * (tSol.lean + (tLayLean if lay else 0)), tSeated,
        tHold.toProp if spillable else None, tProbe, tHoldShape)
    tCarryMid.swivel = clearPoseSwivel(tFig, tBase0, tHand, tCarryCurve.getPoint(0.5, V()), tCarryMid.quat,
        tCarryMid.swivel, 0.5 * (tSol.lean + (tLayLean if lay else 0)), tHoldShape, None, 1e-3, tProbe)
    gPullCalm = solveArcMid(gFig, gBase0, gHand, gHangPos, gMeetQuat, gSol.swivel, gSol.lean * 0.7, gSeated, None,
        gProbe, gPullEndShape)

    # Supportive second-hand trunk-safe curves & smooth shape transitions when two-handed mode is active.
    gSuppHand = 1 - gHand
    tSuppHand = 1 - tHand
    gSuppStartPos = readVec3(gBase0.hands[gSuppHand].pos, "giver support") if gSupport else None
    tSuppStartPos = readVec3(tBase0.hands[tSuppHand].pos, "taker support") if tSupport else None
    gSuppOutV = V(*rootSpace(gBase0, gSuppHand).dir(1, 0, 0)) if gSupport else None
    tSuppOutV = V(*rootSpace(tBase0, tSuppHand).dir(1, 0, 0)) if tSupport else None
    gSuppCurve = makeClearCurve(gSuppStartPos, gSupport.pos, gBase0, gFig, gSuppOutV, Obj(lift=0.02, out1=0.18,
        out2=0.10)) if gSupport else None
    tSuppCurve = makeClearCurve(tSuppStartPos, tSupport.pos, tBase0, tFig, tSuppOutV, Obj(lift=0.02, out1=0.18,
        out2=0.10)) if tSupport else None
    gSuppStartShape = cleanShape(gBase0.hands[gSuppHand].shape, gFig) if gSupport else None
    tSuppStartShape = cleanShape(tBase0.hands[tSuppHand].shape, tFig) if tSupport else None
    tSuppCarryPos = pushClearOfTrunk(tSupport.pos.clone().add(tDestPos).sub(tMeetPos).addScaledVector(tSuppOutV,
        0.075 * tFig.scale), tBase0, tFig, 0.36) if tSupport and not lay else None
    tSuppCarryCurve = makeClearCurve(tSupport.pos, tSuppCarryPos, tBase0, tFig, tSuppOutV, Obj(lift=0.015, out1=0.16,
        out2=0.10)) if tSupport and tSuppCarryPos else None
    # Validate support curves stay clear of both trunks (`_arm.inside < -0.025`); disable a support hand if its transit would clip the torso.
    def verifySuppCurve(fig, base0, sHand, curve, sup, pr, isCarry=False):
        if not sup or not curve:
            return sup
        clean = True
        def fn(*_):
            nonlocal clean
            prev = fig.pose
            for w in [0.25, 0.5, 0.75, 1.0]:
                curve.getPoint(w, _vE)
                copyPose(pr, base0)
                pr.hands[sHand].pos = [_vE.x, _vE.y, _vE.z]
                pr.hands[sHand].quat = [sup.quat.x, sup.quat.y, sup.quat.z, sup.quat.w]
                pr.hands[sHand].hold = 1 if isCarry else minJerk(clamp((w - 0.25) / 0.65))
                pr.hands[sHand].swivel = sup.swivel if isCarry else lerp(default(base0.hands[sHand].swivel, -0.18),
                    sup.swivel, w) + 0.20 * math.sin(pi * w) ** 2
                fig.applyPose(pr)
                readArmPosture(fig, sHand, _arm)
                if _arm.inside > -0.025:
                    clean = False
                    break
            if prev:
                fig.applyPose(prev)
        tryPoses(fig, fn)
        return sup if clean else None
    gSupport = verifySuppCurve(gFig, gBase0, gSuppHand, gSuppCurve, gSupport, gProbe, False)
    tSupport = verifySuppCurve(tFig, tBase0, tSuppHand, tSuppCurve, tSupport, tProbe, False)
    if tSupport and tSuppCarryCurve and not verifySuppCurve(tFig, tBase0, tSuppHand, tSuppCarryCurve, tSupport, tProbe,
            True):
        tSupport = None

    gFace0 = evalBodyFrames(gFig, gBase0, createBodyFrames()).head.clone()
    tFace0 = evalBodyFrames(tFig, tBase0, createBodyFrames()).head.clone()
    gDyn = callable(get(giver, "base"))
    tDyn = callable(get(taker, "base"))
    gBuf = createPoseBuffer()
    tBuf = createPoseBuffer()
    gazeTarget = V()
    gazeOpts = Obj(weight=0, maxYaw=0.52, maxPitch=0.22 if gSeated != tSeated else 0.28, thoraxShare=0)
    propBufPos = V()
    propBufQuat = Q()
    applyOut = freeze_data(Obj(giver=gBuf, taker=tBuf))
    def turnDur(q0, q1):
        return div(q0.angleTo(q1), DEG) * (1.875 / PEAK_SPIN_RATE)
    def metaOf(b):
        return freeze_data(Obj(prop=prop, giver=freeze_data(Obj(figure=gFig, hand=gHand, frame=gHold.frame, hold=gHold,
            supportHand=gSuppHand if gSupport else None)), taker=freeze_data(Obj(figure=tFig, hand=tHand,
            frame=tHold.frame, hold=tHold, supportHand=tSuppHand if tSupport else None)),
            meet=freeze_data(Obj(position=meetPos.clone(), quaternion=meetQuat.clone())),
            lay=freeze_data(Obj(position=layPos.clone(), quaternion=layQuat.clone(), dropStart=b.tDropStart,
            touch=b.tTouch)) if lay else None, leans=freeze_data(Obj(giver=gSol.lean, taker=tSol.lean,
            takerLay=tLayLean)), twoHanded=bool(gSupport or tSupport), pattern=passInfo.pattern, seed=seed))
    built = None
    fallback = None

    def buildAtPace(pace, detour=undefined, swBump=undefined):
        if detour is undefined:
            detour = 0
        if swBump is undefined:
            swBump = 0
        seamRelQuat = Q()
        seamPosOff = V()
        def midOf(q0, q1):
            return q0.clone().slerp(q1, 0.5).premultiply(Q().setFromAxisAngle(UP, detour)) if detour else None
        gOfferMidQ = midOf(gM.startQuat, gMeetQuat) if detour else gOfferMid.quat if gOfferMid.changed else None
        tMidQ = midOf(tM.startQuat, tMeetQuat) if detour else tAppMid.quat if tAppMid.changed else None
        gRetMidQ = midOf(gPullCalm.quat, gM.awayQuat)
        tCarryMidQ = midOf(tMeetQuat, tDestQuat) if swBump else tCarryMid.quat if tCarryMid.changed else None
        tLayRetMidQ = midOf(layExit.clearQuat, tM.awayQuat) if lay else None
        def slerpQ(q0, q1, mid, w, out):
            if not mid:
                return out.copy(q0).slerp(q1, w)
            _qA.copy(q0).slerp(mid, w)
            _qB.copy(mid).slerp(q1, w)
            return out.copy(_qA).slerp(_qB, w)
        reachPace = min(pace, 1.45)
        gOfferDur = max(0.55, planReachDuration(gStartPos.distanceTo(gMeetPos)), turnDur(gM.startQuat,
            gMeetQuat)) * pace
        tOfferEnd = start + gOfferDur
        tTakeStart = start + HANDOVER_LIMITS.offerTakeShare * gOfferDur
        tReachBase = max(0.60, planReachDuration(tReachDist), turnDur(tM.startQuat, tMeetQuat)) * reachPace
        tTaken0 = max(tOfferEnd + 0.08, tTakeStart + tReachBase)
        tReachGrasp = makeReachGrasp(tAwayShape, tCatchShape, tTaken0 - tTakeStart, tFig, tCatch)
        tTaken = max(tTaken0, tTakeStart + tReachGrasp.duration)
        tLet = tTaken + shared
        tClear = tLet + gOpenDur
        gPullEnd = tClear + pullDur
        # Brief open-hand follow-through hang-time after release before dropping to rest.
        hangDur = HANDOVER_LIMITS.releaseHangDur
        gHangEnd = gPullEnd + hangDur
        gClosePlan = planHandTransition(gPullEndShape, gAwayShape, Obj(figure=gFig))
        gRetDur = max(0.68, planReachDuration(gHangPos.distanceTo(gAwayPos)), turnDur(gMeetQuat, gM.awayQuat),
            gClosePlan.duration) * pace
        gRelax = planHandTransition(gPullEndShape, gAwayShape, Obj(duration=gRetDur * 0.65, figure=gFig))
        gRetEnd = gHangEnd + gRetDur
        tShut = planHandTransition(tCatchShape, tHoldShape, Obj(duration=0.34, figure=tFig)) if falls else None
        tTakeMoveStart = tClear + (tShut.duration + 0.08 if falls else pullDur + 0.03 if roles else TAKE_MOVE_LAG)
        dropDur = HANDOVER_LIMITS.layDropDur if lay and layInfo.tilt > 0 else 0
        clearDur = (0.32 if tIsBook else LAY_CLEAR_DUR) * pace
        dropWait = (clearDur - 0.03) * (0.54 if tHold.kind == "sheet" else 1) if tIsBook else 0
        tTouch = tTakeMoveStart
        tDropStart = tTakeMoveStart
        tLaid = None
        tFree = gRetEnd
        tCarryDur = 0
        tLayRetDur = 0
        tLayClearEnd = 0
        tLayClosePlan = None
        if lay:
            tCarryDur = max(0.82, planReachDuration(tMeetPos.distanceTo(tDestPos)), div(tMeetQuat.angleTo(tDestQuat),
                DEG) * (1.875 / 155)) * pace
            openLead = HANDOVER_LIMITS.rigidLayStabilize if rigidVerticalLay else HANDOVER_LIMITS.layOpenLead
            tTouch = tTakeMoveStart + tCarryDur
            tDropStart = tTouch + max(openLead - dropDur, tLayOpenPlan.duration)
            tLaid = tDropStart + dropWait + dropDur
            tLayClearEnd = tDropStart + clearDur
            tLayClosePlan = planHandTransition(tLayOpenShape, tAwayShape, Obj(duration=0.60 * pace, figure=tFig))
            tLayRetDur = max(0.68, planReachDuration(layExit.cP.distanceTo(tAwayPos)), turnDur(layExit.clearQuat,
                tM.awayQuat), tLayClosePlan.duration + 0.08) * pace
            tFree = max(gRetEnd, tLayClearEnd + tLayRetDur)
        else:
            tCarryDur = max(0.70, planReachDuration(tMeetPos.distanceTo(tDestPos)), turnDur(tMeetQuat,
                tDestQuat)) * pace
            tFree = max(gRetEnd, tTakeMoveStart + tCarryDur, tLet + 2.35 + 0.45 * max(1, pace * 0.85))
        duration = tFree
        gStartKey = freezeKey(gStartPos, gM.startQuat, 1, gM.startSwivel, gHoldShape, gM.startRoll)
        gScore = createScore(gFig, gBase0, Obj({"from": [gStartKey, None] if gHand == 0 else [None, gStartKey]}))
        if start > 0:
            gScore.wait(gHand, start)
        def overlay(u, _dt=undefined, pos=undefined, quat=undefined, *_):
            gOfferCurve.getPoint(minJerk(u), pos)
            slerpQ(gM.startQuat, gMeetQuat, gOfferMidQ, minJerk(u), quat)
        gScore.wait(gHand, gOfferDur, Obj(overlay=overlay))
        gScore.rebase(gHand, gMeetKey)
        if tLet > tOfferEnd:
            gScore.wait(gHand, tLet - tOfferEnd)
        gScore.wait(gHand, gOpenDur, Obj(shape=gOpenPlan))
        gScore.rebase(gHand, freeze_data(merge(gMeetKey, shape=gOpenShape)))
        def overlay_2(u, _dt=undefined, pos=undefined, quat=undefined, *_):
            pos.lerpVectors(gMeetPos, gPullPos, evalCosCruise(u, 0.14))
            quat.copy(gMeetQuat).slerp(gPullCalm.quat, minJerk(u))
        gScore.wait(gHand, pullDur, Obj(shape=gPullShapePlan, overlay=overlay_2))
        gScore.rebase(gHand, freeze_data(merge(gMeetKey, pos=freeze_data([gPullPos.x, gPullPos.y, gPullPos.z]),
            quat=freeze_data([gPullCalm.quat.x, gPullCalm.quat.y, gPullCalm.quat.z, gPullCalm.quat.w]),
            shape=gPullEndShape)))
        def overlay_3(u, _dt=undefined, pos=undefined, quat=undefined, *_):
            pos.lerpVectors(gPullPos, gHangPos, minJerk(u))
            quat.copy(gPullCalm.quat)
        gScore.wait(gHand, hangDur, Obj(overlay=overlay_3))
        gScore.rebase(gHand, freeze_data(merge(gMeetKey, pos=freeze_data([gHangPos.x, gHangPos.y, gHangPos.z]),
            quat=freeze_data([gPullCalm.quat.x, gPullCalm.quat.y, gPullCalm.quat.z, gPullCalm.quat.w]),
            shape=gPullEndShape)))
        def overlay_4(u, _dt=undefined, pos=undefined, quat=undefined, *_):
            gRetCurve.getPoint(minJerk(u), pos)
            slerpQ(gPullCalm.quat, gM.awayQuat, gRetMidQ, minJerk(clamp(u / 0.90, 0, 1)), quat)
        gScore.wait(gHand, gRetDur, Obj(shape=gRelax, overlay=overlay_4))
        gScore.rebase(gHand, freezeKey(gAwayPos, gM.awayQuat, 1, gM.awaySwivel, gAwayShape, gM.awayRoll))
        if gSol.lean > 1e-4:
            gScore.bow(gSol.lean, start, tOfferEnd)
            gScore.bow(0, tClear, gRetEnd)
        gPlan = gScore.finish("handover_giver", Obj(duration=duration))
        tStartKey = freezeKey(tStartPos, tM.startQuat, 0, tM.startSwivel, tAwayShape, tM.startRoll)
        tScore = createScore(tFig, tBase0, Obj({"from": [tStartKey, None] if tHand == 0 else [None, tStartKey]}))
        if tTakeStart > 0:
            tScore.wait(tHand, tTakeStart)
        tEaseTail = clamp(0.13 / max(0.5, tTaken - tTakeStart), 0.08, 0.16)
        def overlay_5(u, _dt=undefined, pos=undefined, quat=undefined, *_):
            tApproachCurve.getPoint(evalCosCruise(u, tEaseTail), pos)
            slerpQ(tM.startQuat, tMeetQuat, tMidQ, minJerk(clamp((u - 0.06) / 0.84, 0, 1)), quat)
        tScore.wait(tHand, tTaken - tTakeStart, Obj(shape=tReachGrasp, overlay=overlay_5))
        if falls:
            tScore.rebase(tHand, freeze_data(merge(tMeetKey, shape=tCatchShape)))
            tScore.wait(tHand, tClear + 0.08 - tTaken)
            tScore.wait(tHand, tShut.duration, Obj(shape=tShut))
            tScore.rebase(tHand, tMeetKey)
        else:
            tScore.rebase(tHand, tMeetKey)
            tScore.wait(tHand, tTakeMoveStart - tTaken)
        def overlay_6(u, _dt=undefined, pos=undefined, quat=undefined, *_):
            tCarryCurve.getPoint(minJerk(u), pos)
            slerpQ(tMeetQuat, tDestQuat, tCarryMidQ, minJerk(u), quat)
        tScore.wait(tHand, tCarryDur, Obj(overlay=overlay_6))
        if lay:
            tScore.rebase(tHand, tLayKey)
            tScore.wait(tHand, tDropStart - tTouch, Obj(shape=tLayOpenPlan))
            tScore.rebase(tHand, freeze_data(merge(tLayKey, shape=tLayOpenShape)))
            tScore.move(tHand, freezeKey(layExit.cP, layExit.clearQuat, 1, layExit.swivel, tLayOpenShape),
                Obj(duration=tLayClearEnd - tDropStart, ease=lambda u, *_: evalCosCruise(u, 0.18)))
            def overlay_7(u, _dt=undefined, pos=undefined, quat=undefined, *_):
                layExit.curve.getPoint(minJerk(u), pos)
                slerpQ(layExit.clearQuat, tM.awayQuat, tLayRetMidQ, minJerk(clamp(u / 0.90, 0, 1)), quat)
            tScore.wait(tHand, tLayRetDur, Obj(shape=tLayClosePlan, overlay=overlay_7))
            tScore.rebase(tHand, freezeKey(tAwayPos, tM.awayQuat, 1, tM.awaySwivel, tAwayShape, tM.awayRoll))
        else:
            tScore.rebase(tHand, freezeKey(tDestPos, tDestQuat, 1, tCarry.swivel if tCarry else tSol.swivel,
                tHoldShape))
        if tSol.lean > 1e-4 or tLayLean > 1e-4:
            tScore.bow(tSol.lean, tTakeStart, tTaken)
            if lay:
                if abs(tLayLean - tSol.lean) > 1e-4:
                    tScore.bow(tLayLean, tTakeMoveStart, tTouch)
                if tLayLean > 1e-4:
                    tScore.bow(0, tDropStart, tLayClearEnd + tLayRetDur)
            elif tSol.lean > 1e-4:
                tScore.bow(0, tTakeMoveStart, tTakeMoveStart + tCarryDur)
        tPlan = tScore.finish("handover_taker", Obj(duration=duration))

        # Pre-build smooth finger shape transitions for supportive second hands.
        gSuppIn = planHandTransition(gSuppStartShape, gSupport.shape, Obj(duration=max(0.32, gOfferDur * 0.65),
            figure=gFig)) if gSupport else None
        gSuppOut = planHandTransition(gSupport.shape, gSuppStartShape, Obj(duration=max(0.35, gRetDur * 0.65),
            figure=gFig)) if gSupport else None
        tSuppIn = planHandTransition(tSuppStartShape, tSupport.shape, Obj(duration=max(0.32,
            (tTaken - tTakeStart) * 0.65), figure=tFig)) if tSupport else None
        tSuppOut = planHandTransition(tSupport.shape, tSuppStartShape, Obj(duration=max(0.35, tCarryDur * 0.5),
            figure=tFig)) if tSupport and lay else None
        gSuppBuf = createHandShapeBuffer() if gSupport else None
        tSuppBuf = createHandShapeBuffer() if tSupport else None

        meetLookPt = gMeetPos.clone().add(tMeetPos).multiplyScalar(0.5)
        backLookPt = layPos.clone().addScaledVector(UP, 0.02) if lay else tDestPos.clone()
        ramp = (0.56 if gSeated != tSeated else 0.48) * max(1, pace * 0.85)
        gMutA = tLet + 0.12 + microGaze * 0.4
        gMutB = gMutA + ramp
        gMutC = gMutB + 0.66
        gMutD = gMutC + ramp
        tMutA = tLet + 0.26 + microGaze * 0.4
        tMutB = tMutA + ramp
        tMutC = tMutB + 0.62
        tMutD = tMutC + ramp
        tBackA = min(tMutC, tTouch - 0.85 * pace) if lay else tMutC
        tBackB = min(duration - 0.52, tBackA + max(ramp, 0.80 * pace if lay else ramp))
        tBackC = max(tBackB + 0.06, min(tLaid + 0.22, duration - 0.48) if lay else duration - 0.48)
        tBackD = duration
        gBackA = gMutC
        gBackB = min(duration - 0.52, gBackA + ramp)
        gBackC = max(gBackB + 0.06, duration - 0.48)
        gBackD = duration
        seamHasDiff = False
        tFall = tClear - 0.4 * gOpenDur
        def settled(tc):
            return clamp((tc - tFall) / 0.3) ** 2 * (3 - 2 * clamp((tc - tFall) / 0.3)) if falls else minJerk(clamp((tc
                - tTakeMoveStart) / 0.22))
        # Pre-solved smooth per-trajectory wrist comfort spline (C2, zero per-frame allocation, preserves shared & lay holds).
        WRIST_N = 56
        gSwCorr = Float64Array(WRIST_N + 1)
        tSwCorr = Float64Array(WRIST_N + 1)
        gQCorr = [Q() for _ in range(WRIST_N + 1)]
        tQCorr = [Q() for _ in range(WRIST_N + 1)]
        hasWristCorr = False

        def writeRawPose(who, t, out):
            tc = clamp(t, 0, duration)
            isG = who == "giver"
            hand = gHand if isG else tHand
            fig = gFig if isG else tFig
            base0 = gBase0 if isG else tBase0
            sp = (gPlan if isG else tPlan).at(tc)
            ry0 = base0.root.yaw or 0
            cs0 = math.cos(ry0)
            sn0 = math.sin(ry0)
            if not (gDyn if isG else tDyn):
                copyPose(out, sp)
                br = 0.5 - 0.5 * math.cos(1.15 * tc + (0.3 if isG else 1.7) + seed * 0.13)
                dCh = 0.0014 * fig.scale * br
                out.chestLift += dCh
                fh = js_at(out.hands, 1 - hand)
                fSide = 1 if truthy(1 - hand) else -1
                swF = 0.002 * fig.scale * math.sin(0.95 * tc + (0 if isG else 1.4))
                swO = (0.007 + 0.006 * br) * fig.scale
                if not (gSeated if isG else tSeated) and not (gSupport if isG else tSupport):
                    fh.pos[0] += swF * sn0 + fSide * swO * cs0
                    fh.pos[1] += dCh
                    fh.pos[2] += swF * cs0 - fSide * swO * sn0
            else:
                live = evalBase(get(giver, "base") if isG else get(taker, "base"), tc,
                    "giver.base" if isG else "taker.base", hand)
                copyPose(out, live)
                addLean(out, sp.spine.pitch - base0.spine.pitch, fig)
                h_2 = out.hands[hand]
                sh = sp.hands[hand]
                lh = live.hands[hand]
                liveW = 0
                swayW = 0
                if isG:
                    if tc < tOfferEnd:
                        liveW = 1 - minJerk(clamp((tc - start) / max(1e-6, gOfferDur)))
                    elif tc > gHangEnd:
                        w = minJerk(clamp((tc - gHangEnd) / max(1e-6, gRetDur)))
                        if hasGAway:
                            swayW = w
                        else:
                            liveW = w
                else:
                    if tc < tTaken:
                        liveW = 1 - minJerk(clamp((tc - tTakeStart) / max(1e-6, tTaken - tTakeStart)))
                    elif lay and tc > tLayClearEnd:
                        w = minJerk(clamp((tc - tLayClearEnd) / max(1e-6, tLayRetDur)))
                        if hasTAway:
                            swayW = w
                        else:
                            liveW = w
                for k in range(3):
                    put(h_2.pos, k, sh.pos[k] + (lh.pos[k] - base0.hands[hand].pos[k]) * liveW)
                if swayW > 0:
                    ry = live.root.yaw or 0
                    cs = math.cos(ry)
                    sn = math.sin(ry)
                    ddx = live.hips.dx or 0
                    h_2.pos[0] += (live.root.x - base0.root.x + ddx * cs) * swayW
                    h_2.pos[2] += (live.root.z - base0.root.z - ddx * sn) * swayW
                dYawCarry = 0
                if not isG and not lay and tCarry and tc > tTakeMoveStart:
                    cw = minJerk(clamp((tc - tTakeMoveStart) / max(1e-6, tCarryDur)))
                    side = 1 if tHand else -1
                    ry = live.root.yaw or 0
                    cs = math.cos(ry)
                    sn = math.sin(ry)
                    lc = tCarry.localCarry
                    h_2.pos[0] += (live.root.x + lc[0] * side * cs + lc[2] * sn - tCarry.pos0.x) * cw
                    h_2.pos[1] += ((live.root.y if truthy(live.root.y) else 0) + lc[1] - tCarry.pos0.y) * cw
                    h_2.pos[2] += (live.root.z - lc[0] * side * sn + lc[2] * cs - tCarry.pos0.z) * cw
                    dYawCarry = ((live.root.yaw or 0) - ry0) * cw
                if truthy(sh.quat):
                    c = out._pool.handQuat[hand]
                    if abs(dYawCarry) > 1e-6:
                        _qA.setFromAxisAngle(UP, dYawCarry).multiply(_qB.set(sh.quat[0], sh.quat[1], sh.quat[2],
                            sh.quat[3]))
                        c[0] = _qA.x
                        c[1] = _qA.y
                        c[2] = _qA.z
                        c[3] = _qA.w
                    else:
                        c[0] = sh.quat[0]
                        c[1] = sh.quat[1]
                        c[2] = sh.quat[2]
                        c[3] = sh.quat[3]
                    h_2.quat = c
                else:
                    h_2.quat = None
                h_2.hold = sh.hold
                h_2.swivel = sh.swivel
                h_2.elbowCarry = sh.elbowCarry
                h_2.roll = sh.roll
                h_2.shape = sh.shape
            h = out.hands[hand]
            if not (gSeated if isG else tSeated):
                wW = minJerkWindow(tc, max(0, start - 0.30), start + 0.25, tClear,
                    gRetEnd) if isG else minJerkWindow(tc, max(0, tTakeStart - 0.30), tTakeStart + 0.25,
                    tDropStart if lay else tTakeMoveStart + tCarryDur * 0.7, duration)
                if wW > 1e-5:
                    sd = 1 if hand else -1
                    wDz = 0.015 * fig.scale * wW
                    wDx = sd * 0.006 * fig.scale * wW
                    ry = out.root.yaw or 0
                    cs = math.cos(ry)
                    sn = math.sin(ry)
                    out.hips.dz += wDz
                    out.hips.dx += wDx
                    out.hips.dy -= 0.003 * fig.scale * wW
                    out.hips.roll += sd * 0.006 * wW
                    out.spine.roll -= sd * 0.005 * wW
                    if roles:
                        out.spine.pitch += 0.05 * wW
                        out.spine.yaw -= sd * 0.06 * wW
                    sX = wDx * cs + wDz * sn
                    sZ = -wDx * sn + wDz * cs
                    fh = js_at(out.hands, 1 - hand)
                    fOut = -sd * 0.016 * fig.scale * wW
                    if not (gSupport if isG else tSupport):
                        fh.pos[0] += sX + fOut * cs
                        fh.pos[1] -= 0.003 * fig.scale * wW
                        fh.pos[2] += sZ - fOut * sn
                    restRide = (1 if tc < start else 1 - minJerk((tc - start) / 0.25) if tc < start + 0.25
                        else 0) if isG else 1 if tc < tTakeStart else 1 - minJerk((tc - tTakeStart)
                        / 0.25) if tc < tTakeStart + 0.25 else 0
                    if restRide > 1e-5:
                        hOut = sd * 0.008 * fig.scale * wW * restRide
                        h.pos[0] += sX * restRide + hOut * cs
                        h.pos[2] += sZ * restRide - hOut * sn
            if not isG:
                if lay and abs(tLayYaw) > 1e-4:
                    yw = minJerkWindow(tc, tTakeMoveStart, tTouch, tDropStart, tLayClearEnd + tLayRetDur)
                    if yw > 1e-5:
                        out.spine.yaw += tLayYaw * yw
                if tc > tTakeMoveStart and tc < tTakeMoveStart + 0.24:
                    b = math.sin(pi * ((tc - tTakeMoveStart) / 0.24)) ** 2
                    h.pos[1] -= 0.0045 * tFig.scale * b
                    out.spine.pitch += 0.009 * b
                if tc >= tTakeStart and tc <= tTaken:
                    u = clamp((tc - tTakeStart) / max(1e-6, tTaken - tTakeStart))
                    h.hold = minJerk(clamp(u / 0.06))
                    swMidOff = tAppMid.swivel - 0.5 * (tM.startSwivel + tSol.swivel)
                    h.swivel = clamp(lerp(tM.startSwivel, tSol.swivel, minJerk(u)) + (swMidOff + swBump * 0.6)
                        * math.sin(pi * u) ** 2, -1.02, 0.44)
                elif tc > tTakeMoveStart and tc <= (tTouch if lay else tTakeMoveStart + tCarryDur):
                    u = clamp((tc - tTakeMoveStart) / max(1e-6, tCarryDur))
                    swMidOff = tCarryMid.swivel - 0.5 * (tSol.swivel + tDestSwivel)
                    h.swivel = clamp(lerp(tSol.swivel, tDestSwivel, minJerk(u)) + (swMidOff + swBump) * math.sin(pi
                        * u) ** 2, -1.02, 0.44)
                elif lay and tc >= tLayClearEnd and tc <= tLayClearEnd + tLayRetDur:
                    u = clamp((tc - tLayClearEnd) / max(1e-6, tLayRetDur))
                    h.hold = 1 - minJerk(clamp((u - 0.90) / 0.10))
                    h.swivel = clamp(lerp(layExit.swivel, tM.awaySwivel, minJerk(u)) + swBump * 0.7 * math.sin(pi
                        * u) ** 2, -1.02, 0.44)
                    h.roll = lerp(0, tM.awayRoll, minJerk(u))
                elif lay and tc > tLayClearEnd + tLayRetDur:
                    h.hold = 0
                    h.quat = None
                    h.swivel = tM.awaySwivel
                    h.roll = tM.awayRoll
            else:
                if tc > tClear and tc < tClear + 0.26:
                    b = math.sin(pi * ((tc - tClear) / 0.26)) ** 2
                    out.chestLift += 0.0022 * gFig.scale * b
                    out.spine.pitch -= 0.007 * b
                if tc >= start and tc <= tOfferEnd:
                    u = clamp((tc - start) / max(1e-6, gOfferDur))
                    swMidOff = gOfferMid.swivel - 0.5 * (gM.startSwivel + gSol.swivel)
                    h.swivel = clamp(lerp(gM.startSwivel, gSol.swivel, minJerk(u)) + swMidOff * math.sin(pi * u) ** 2,
                        -1.02, 0.44)
                elif tc > tClear and tc <= gPullEnd:
                    u = clamp((tc - tClear) / max(1e-6, pullDur))
                    h.swivel = lerp(gSol.swivel, gPullCalm.swivel, minJerk(u))
                elif tc > gPullEnd and tc <= gHangEnd:
                    h.hold = 1
                    h.swivel = gPullCalm.swivel
                elif tc > gHangEnd:
                    u = clamp((tc - gHangEnd) / max(1e-6, gRetDur))
                    h.hold = 1 - minJerk(clamp((u - 0.90) / 0.10))
                    h.swivel = clamp(lerp(gPullCalm.swivel, gM.awaySwivel, minJerk(u)) + swBump * 0.5 * math.sin(pi
                        * u) ** 2, -1.02, 0.44)
                    h.roll = lerp(0, gM.awayRoll, minJerk(u))
                    if u >= 0.999:
                        h.hold = 0
                        h.quat = None
                        h.swivel = gM.awaySwivel
                        h.roll = gM.awayRoll

            # Supportive second hand for hot tea and cup-with-saucer handovers, routed along trunk-safe curves.
            if isG and gSupport:
                sh = out.hands[gSuppHand]
                w = minJerkWindow(tc, start, tOfferEnd, tLet, gRetEnd)
                if w > 1e-5:
                    gSuppCurve.getPoint(w, _vE)
                    put(sh.pos, 0, _vE.x)
                    put(sh.pos, 1, _vE.y)
                    put(sh.pos, 2, _vE.z)
                    qPool = out._pool.handQuat[gSuppHand]
                    qPool[0] = gSupport.quat.x
                    qPool[1] = gSupport.quat.y
                    qPool[2] = gSupport.quat.z
                    qPool[3] = gSupport.quat.w
                    sh.quat = qPool
                    sh.hold = minJerk(clamp((w - 0.25) / 0.65))
                    sh.swivel = lerp(default(base0.hands[gSuppHand].swivel, -0.18), gSupport.swivel,
                        w) + 0.20 * math.sin(pi * w) ** 2
                    sh.shape = gSuppIn.sample(clamp(tc - start, 0, gSuppIn.duration),
                        gSuppBuf) if tc <= tLet else gSuppOut.sample(clamp(tc - tLet, 0, gSuppOut.duration), gSuppBuf)
            elif not isG and tSupport:
                sh = out.hands[tSuppHand]
                wIn = minJerk(clamp((tc - tTakeStart) / max(1e-6, tTaken - tTakeStart)))
                wOut = minJerk(clamp((tc - (tTakeMoveStart + tCarryDur * 0.35)) / max(1e-6,
                    tCarryDur * 0.55))) if lay else 0
                w = wIn * (1 - wOut)
                if w > 1e-5:
                    carryW = minJerk(clamp((tc - tTakeMoveStart) / max(1e-6,
                        tCarryDur))) if not lay and tc > tTakeMoveStart else 0
                    if carryW > 1e-5 and tSuppCarryCurve:
                        tSuppCarryCurve.getPoint(carryW, _vE)
                    else:
                        tSuppCurve.getPoint(w, _vE)
                    put(sh.pos, 0, _vE.x)
                    put(sh.pos, 1, _vE.y)
                    put(sh.pos, 2, _vE.z)
                    qPool = out._pool.handQuat[tSuppHand]
                    qPool[0] = tSupport.quat.x
                    qPool[1] = tSupport.quat.y
                    qPool[2] = tSupport.quat.z
                    qPool[3] = tSupport.quat.w
                    sh.quat = qPool
                    sh.hold = minJerk(clamp((w - 0.25) / 0.65))
                    sh.swivel = lerp(default(base0.hands[tSuppHand].swivel, -0.18), tSupport.swivel,
                        w) + 0.20 * math.sin(pi * w) ** 2
                    sh.shape = tSuppOut.sample(clamp(tc - (tTakeMoveStart + tCarryDur * 0.35), 0, tSuppOut.duration),
                        tSuppBuf) if wOut > 1e-4 and tSuppOut else tSuppIn.sample(clamp(tc - tTakeStart, 0,
                        tSuppIn.duration), tSuppBuf)
            # Apply smooth pre-solved wrist-comfort spline in transit (zero allocation, bit-exact in any seek order).
            if hasWristCorr and h.hold > 1e-4 and truthy(h.quat):
                u = tc / max(1e-6, duration) * WRIST_N
                i0 = min(WRIST_N - 1, math.floor(u))
                frac = clamp(u - i0)
                swA = gSwCorr if isG else tSwCorr
                qA = gQCorr if isG else tQCorr
                h.swivel = clamp(h.swivel + lerp(swA[i0], swA[i0 + 1], frac), -1.02, 0.44)
                _qA.copy(qA[i0]).slerp(qA[i0 + 1], frac)
                if abs(_qA.w) < 0.9999995:
                    _qB.set(h.quat[0], h.quat[1], h.quat[2], h.quat[3]).multiply(_qA)
                    dst = out._pool.handQuat[hand]
                    dst[0] = _qB.x
                    dst[1] = _qB.y
                    dst[2] = _qB.z
                    dst[3] = _qB.w
                    h.quat = dst
            return out

        def evalLayDrop(tc, pOut, qOut):
            return layInfo.evalAtAngle(layInfo.tilt * (1 - minJerk(clamp((tc - tDropStart - dropWait) / dropDur))
                if dropDur > 0 else 0), pOut, qOut)
        layReorient = lay and tLayHold != tHold
        def evalGiverToProp(tc, outQ):
            if not gStartToProp or tc >= tOfferEnd:
                return outQ.copy(gHold.toProp)
            w = minJerk(clamp((tc - start) / max(1e-6, gOfferDur)))
            return outQ.copy(gStartToProp).slerp(gHold.toProp, w)
        def evalTakerToProp(tc, outQ):
            blend = settled(tc) if seamHasDiff else 1
            outQ.copy(seamRelQuat).slerp(tHold.toProp, blend)
            if layReorient and tc > tTakeMoveStart:
                w = minJerk(clamp((tc - tTakeMoveStart) / max(1e-6, tCarryDur)))
                outQ.slerp(tLayHold.toProp, w)
            return outQ

        def evalPropRaw(t, posOut, quatOut):
            tc = clamp(t, 0, duration)
            if lay and tc >= tDropStart:
                evalLayDrop(tc, posOut, quatOut)
                return posOut
            if tc < tLet:
                h_2 = writeRawPose("giver", tc, gProbe).hands[gHand]
                quatOut.set(h_2.quat[0], h_2.quat[1], h_2.quat[2], h_2.quat[3]).multiply(evalGiverToProp(tc, _qC))
                posOut.copy(gGripLocal).applyQuaternion(quatOut).negate()
                posOut.x += h_2.pos[0]
                posOut.y += h_2.pos[1]
                posOut.z += h_2.pos[2]
                return posOut
            h = writeRawPose("taker", tc, tProbe).hands[tHand]
            blend = settled(tc) if seamHasDiff else 1
            quatOut.set(h.quat[0], h.quat[1], h.quat[2], h.quat[3]).multiply(evalTakerToProp(tc, _qC))
            posOut.copy(tGripLocal).applyQuaternion(quatOut).negate()
            posOut.x += h.pos[0] + seamPosOff.x * (1 - blend)
            posOut.y += h.pos[1] + seamPosOff.y * (1 - blend)
            posOut.z += h.pos[2] + seamPosOff.z * (1 - blend)
            return posOut

        def pose(who=undefined, t=undefined, out=undefined, *_):
            if out is undefined:
                out = createPoseBuffer()
            if who != "giver" and who != "taker":
                raise RangeError(f"planHandover.pose: expected \"giver\" or \"taker\", got \"{text(who)}\"")
            tc = clamp(t, 0, duration)
            isG = who == "giver"
            writeRawPose(who, tc, out)
            wMeet = minJerkWindow(tc, max(0, start - 0.35), start + 0.42, gMutA, gMutB) if isG else minJerkWindow(tc,
                max(0, tTakeStart - 0.30), tTakeStart + 0.42, tMutA, tMutB)
            wMut = minJerkWindow(tc, gMutA, gMutB, gMutC, gMutD) if isG else minJerkWindow(tc, tMutA, tMutB, tMutC,
                tMutD)
            wBack = minJerkWindow(tc, gBackA, gBackB, gBackC, gBackD) if isG else minJerkWindow(tc, tBackA, tBackB,
                tBackC, tBackD)
            wSum = wMeet + wMut + wBack
            if wSum <= 1e-5:
                return out
            other = tFace0 if isG else gFace0
            gazeTarget.set(div(meetLookPt.x * wMeet + other.x * wMut + backLookPt.x * wBack, wSum),
                div(meetLookPt.y * wMeet + other.y * wMut + backLookPt.y * wBack, wSum),
                div(meetLookPt.z * wMeet + other.z * wMut + backLookPt.z * wBack, wSum))
            gazeOpts.weight = 1 - (1 - wMeet) * (1 - wMut) * (1 - wBack)
            gazeOpts.thoraxShare = max(0, 0.18 * (1 - div(gSol.lean if isG else max(tSol.lean, tLayLean),
                HANDOVER_LIMITS.maxLean)))
            return applyGazeToward(gFig if isG else tFig, out, gazeTarget, gazeOpts)

        takenGRes = 0
        takenTRes = 0
        def fn(*_):
            def fn(*_):
                nonlocal hasWristCorr, takenGRes, takenTRes, seamHasDiff
                gp = gFig.pose
                tp = tFig.pose
                pp = prop.position.clone()
                pq = prop.quaternion.clone()
                # Pre-solve smooth transit wrist-comfort corrections (leaving shared hold and lay contact strictly untouched).
                knotDt = duration / WRIST_N
                def lockMask(who, tc):
                    if tc >= tTaken - knotDt - 0.025 and tc <= (tClear if gHold.kind == "sheet"
                            else tLet) + knotDt + 0.025:
                        return True
                    if who == "taker" and lay and tc >= tTouch - knotDt - 0.025 and tc <= tDropStart + knotDt + 0.025:
                        return True
                    if who == "giver" and chainedHold and tc <= start + knotDt + 0.025:
                        return True
                    return False
                for who, fig, hand, holdObj, swArr, qArr in [["giver", gFig, gHand, gHold, gSwCorr, gQCorr], ["taker",
                        tFig, tHand, tHold, tSwCorr, tQCorr]]:
                    for i in range(WRIST_N + 1):
                        tk = div(i, WRIST_N) * duration
                        if lockMask(who, tk):
                            continue
                        pr = gProbe if who == "giver" else tProbe
                        pose(who, tk, pr)
                        ph = pr.hands[hand]
                        if not ph.hold > 0.05 or not truthy(ph.quat):
                            continue
                        fig.applyPose(pr)
                        if wristOverRad(fig, hand) <= 1e-3:
                            continue
                        # 1. Try gentle elbow swivel adjustment first so prop orientation stays untouched (never creating ELBOW_INSIDE_OUT).
                        baseSw = ph.swivel
                        bestSw = baseSw
                        bestOver = wristOverRad(fig, hand)
                        for ds in [-0.16, -0.08, 0.08, 0.16]:
                            sw = clamp(baseSw + ds, -1.02, 0.44)
                            ph.swivel = sw
                            fig.applyPose(pr)
                            readArmPosture(fig, hand, _arm)
                            if _arm.drawnIn > 0.38 and _arm.goesOut > 0.18 or _arm.inside > -0.025 or _arm.abduction > 42:
                                continue
                            ov = wristOverRad(fig, hand)
                            if ov < bestOver - 1e-4:
                                bestOver = ov
                                bestSw = sw
                        put(swArr, i, bestSw - baseSw)
                        ph.swivel = bestSw
                        fig.applyPose(pr)
                        # 2. If still past comfort bounds, apply minimal forearm-aligned quaternion delta.
                        if bestOver > 1e-3:
                            origQ = Q().set(ph.quat[0], ph.quat[1], ph.quat[2], ph.quat[3])
                            fixedQ = origQ.clone()
                            isHolding = tk < tClear if who == "giver" else tk >= tTaken and (not lay or tk < tDropStart)
                            maxStep = 55 * DEG if not isHolding else 18 * DEG if spillable else 26 * DEG
                            propTo = (evalGiverToProp(tk, _qC).clone() if who == "giver" else evalTakerToProp(tk,
                                _qC).clone()) if isHolding and spillable else None
                            changed = False
                            for it in range(3):
                                if not clampHandQuatToComfort(fig, hand, fixedQ, propTo):
                                    break
                                stepA = origQ.angleTo(fixedQ)
                                if stepA > maxStep:
                                    _qD.copy(fixedQ)
                                    fixedQ.copy(origQ).slerp(_qD, div(maxStep, stepA))
                                    changed = True
                                    break
                                changed = True
                                ph.quat = [fixedQ.x, fixedQ.y, fixedQ.z, fixedQ.w]
                                fig.applyPose(pr)
                                if wristOverRad(fig, hand) <= 1e-4:
                                    break
                            if changed:
                                qArr[i].copy(origQ).invert().multiply(fixedQ)
                    # Two C1 smoothing passes prevent acceleration/twist spikes across lock boundaries.
                    for pass_ in range(2):
                        swTmp = Float64Array(swArr)
                        qTmp = [q.clone() for q in qArr]
                        for i in range(1, WRIST_N):
                            if lockMask(who, div(i, WRIST_N) * duration):
                                continue
                            put(swArr, i, 0.25 * js_at(swTmp, i - 1) + 0.5 * swTmp[i] + 0.25 * swTmp[i + 1])
                            _qA.copy(js_at(qTmp, i - 1)).slerp(qTmp[i + 1], 0.5)
                            qArr[i].copy(qTmp[i]).slerp(_qA, 0.30)
                    # Gentle post-smooth trim on any unlocked knot near or past bounds so smoothing never leaves residual overbend.
                    hasWristCorr = True
                    for i in range(WRIST_N + 1):
                        tk = div(i, WRIST_N) * duration
                        if lockMask(who, tk):
                            continue
                        pr = gProbe if who == "giver" else tProbe
                        pose(who, tk, pr)
                        ph = pr.hands[hand]
                        if not ph.hold > 0.05 or not truthy(ph.quat):
                            continue
                        fig.applyPose(pr)
                        if wristOverRad(fig, hand, _wrist, 2.0 * DEG) <= 1e-4:
                            continue
                        curQ = Q().set(ph.quat[0], ph.quat[1], ph.quat[2], ph.quat[3])
                        fixedQ = curQ.clone()
                        isHolding = tk < tClear if who == "giver" else tk >= tTaken and (not lay or tk < tDropStart)
                        propTo = (evalGiverToProp(tk, _qC).clone() if who == "giver" else evalTakerToProp(tk,
                            _qC).clone()) if isHolding and spillable else None
                        trimmed = False
                        for it in range(2):
                            if not clampHandQuatToComfort(fig, hand, fixedQ, propTo, 2.2 * DEG):
                                break
                            dAng = curQ.angleTo(fixedQ)
                            if dAng > 16 * DEG:
                                _qD.copy(fixedQ)
                                fixedQ.copy(curQ).slerp(_qD, div(16 * DEG, dAng))
                                trimmed = True
                                break
                            trimmed = True
                            ph.quat = [fixedQ.x, fixedQ.y, fixedQ.z, fixedQ.w]
                            fig.applyPose(pr)
                            if wristOverRad(fig, hand, _wrist, 2.0 * DEG) <= 1e-4:
                                break
                        if trimmed:
                            qArr[i].multiply(curQ.invert().multiply(fixedQ))
                    hasWristCorr = False
                hasWristCorr = True

                gFig.applyPose(pose("giver", tLet, gProbe))

                tFig.applyPose(pose("taker", tLet, tProbe))
                takenGRes = gFig.state.hands[gHand].residual
                takenTRes = tFig.state.hands[tHand].residual
                gHold.attach(solvedQuat(gFig, gHand, _qA).multiply(gHold.toProp))
                seamRelQuat.copy(solvedQuat(tFig, tHand, _qB).invert()).multiply(prop.quaternion)
                seamPosOff.copy(prop.position).sub(_vA.copy(tGripLocal).applyQuaternion(prop.quaternion).negate().add(tFig.state.hands[tHand].grasp))
                seamHasDiff = seamPosOff.lengthSq() > 1e-12 or seamRelQuat.angleTo(tHold.toProp) > 1e-6
                prop.position.copy(pp)
                prop.quaternion.copy(pq)
                prop.updateMatrix()
                prop.updateWorldMatrix(True, True)
                if gp:
                    gFig.applyPose(gp)
                if tp:
                    tFig.applyPose(tp)
            return tryPoses(tFig, fn)
        tryPoses(gFig, fn)

        def propAt(t, position=undefined, quaternion=undefined, *_):
            if position is undefined:
                position = V()
            if quaternion is undefined:
                quaternion = Q()
            return evalPropRaw(t, position, quaternion)

        def apply(t, *_):
            tc = clamp(t, 0, duration)
            pose("giver", tc, gBuf)
            pose("taker", tc, tBuf)
            gFig.applyPose(gBuf)
            tFig.applyPose(tBuf)
            if lay and tc >= tDropStart:
                evalLayDrop(tc, propBufPos, propBufQuat)
                setPropStageTransform(prop, stage, propBufPos, propBufQuat)
            elif tc < tLet:
                gHold.attach(solvedQuat(gFig, gHand, propBufQuat).multiply(evalGiverToProp(tc, _qC)))
            else:
                blend = settled(tc) if seamHasDiff else 1
                tHold.attach(solvedQuat(tFig, tHand, propBufQuat).multiply(evalTakerToProp(tc, _qC)))
                if seamHasDiff and blend < 1:
                    prop.position.addScaledVector(seamPosOff, 1 - blend)
                    prop.updateMatrix()
                    prop.updateWorldMatrix(True, True)
            return applyOut

        return Obj(duration=duration, events=freeze_data(Obj(taken=tTaken, let=tLet, clear=tClear, laid=tLaid,
            free=tFree)), pose=pose, propAt=propAt, apply=apply, takenGRes=takenGRes, takenTRes=takenTRes,
            tDropStart=tDropStart, tTouch=tTouch)

    def fn_5(*_):
        def fn(*_):
            nonlocal fallback, built
            gp = gFig.pose
            tp = tFig.pose
            pp = prop.position.clone()
            pq = prop.quaternion.clone()
            gHandsCheck = [0, 1] if gSupport else [gHand]
            tHandsCheck = [0, 1] if tSupport else [tHand]
            for pace, detour, swBump in [[1.0, 0, 0], [1.0, 0, 0.35], [1.0, 0, -0.35], [1.25, 0, 0], [1.25, 0.6, 0.42],
                    [1.25, -0.6, -0.35], [1.55, 0, 0], [1.55, 0, -0.45], [1.85, 0.5, 0.50]]:
                cand = buildAtPace(pace, detour, swBump)
                frames = math.ceil(cand.duration * 60)
                half = math.ceil(cand.duration * 30)
                def at60(f=undefined, *_, cand=cand):
                    cand.apply(f / 60)
                def at30(f=undefined, *_, cand=cand):
                    cand.apply(f / 30)
                figs = [gFig, tFig]
                env60 = auditMotionEnvelope(figs, at60, 0, frames, Obj(fps=60))
                env30 = auditMotionEnvelope(figs, at30, 0, half, Obj(fps=30))
                armG = auditArmPosture(gFig, at30, 0, half, Obj(hands=gHandsCheck, fps=30))
                armT = auditArmPosture(tFig, at30, 0, half, Obj(hands=tHandsCheck, fps=30))
                flp = auditHandFlips(figs, at60, 0, frames, Obj(fps=60))
                ho = auditHandover(Obj(duration=cand.duration, events=cand.events, apply=cand.apply,
                    _meta=metaOf(cand)), Obj(fps=30))
                ok = env60.ok and env30.ok and armG.ok and armT.ok and not any(v.code != "NOTHING_CHECKED"
                    for v in flp.violations) and ho.ok
                if ok:
                    built = cand
                    break
                if not fallback:
                    fallback = cand
            prop.position.copy(pp)
            prop.quaternion.copy(pq)
            prop.updateMatrix()
            prop.updateWorldMatrix(True, True)
            if gp:
                gFig.applyPose(gp)
            if tp:
                tFig.applyPose(tp)
        return tryPoses(tFig, fn)
    tryPoses(gFig, fn_5)
    full = built or fallback
    if full.takenGRes > 0.008 or full.takenTRes > 0.008:
        who = "giver" if full.takenGRes >= full.takenTRes else "taker"
        shortM = max(full.takenGRes, full.takenTRes)
        raise RangeError(f"planHandover: {who} ({text(gFig.name if who == "giver" else tFig.name)}) cannot reach meet in full pose (short by {fixed(shortM * 100, 1)} cm)")
    if not built:
        raise RangeError(f"planHandover: found no natural movement for {text(prop.name if truthy(prop.name) else "the prop")} between {text(gFig.name)} and {text(tFig.name)}; bring them closer together, choose other grips or hands, or move meet or lay")
    return freeze_data(Obj(duration=built.duration, events=built.events, pose=built.pose, propAt=built.propAt,
        apply=built.apply, _meta=metaOf(built)))

# ── Audit ───────────────────────────────────────────────────────────────────
def gripStageOf(spec, stage, out):
    f = spec.frame or spec.grip
    if get(f, "isObject3D"):
        f.updateWorldMatrix(True, False)
        out.setFromMatrixPosition(f.matrixWorld)
    else:
        f.node.updateWorldMatrix(True, False)
        anchorPoint(f, out)
    if stage:
        stage.updateWorldMatrix(True, False)
        out.applyMatrix4(_mA.copy(stage.matrixWorld).invert())
    if truthy(spec.offset):
        out.set(out.x + spec.offset[0], out.y + spec.offset[1], out.z + spec.offset[2])
    return out

def posedAperture(figure, hand):
    rig = figure.arms[hand].rig
    if rig.articulated and rig.joints:
        _auditShape.joints.set(rig.joints)
        return gripAperture(_auditShape)
    readHandShape(resolveHandShape(default(get(get(get(figure.pose, "hands"), hand), "shape"), "relaxed")),
        _auditShape.joints, _auditShape.contact)
    return gripAperture(_auditShape)

def checkSheetHoldBalance(fig, hand, prop, hold, localBox):
    """Verifies that a held flat/sheet prop is physically balanced (CoM inside under-support OR opposing thumb within 2.5 mm clamping >= 3 touching digits)."""
    rig = fig.arms[hand].rig
    if not get(rig, "articulated") or not rig.joints:
        return None
    form = rig.form or HAND_FORM
    fr = solveHandFrame(rig.joints, createHandFrame(form))
    qW = solvedQuat(fig, hand, _qA)
    wPos = fig.state.hands[hand].wrist
    mir = -1 if hand else 1
    s = fig.scale
    prop.updateWorldMatrix(True, True)
    pInv = _mA.copy(prop.matrixWorld).invert()
    lCenter = localBox.getCenter(_vC).multiply(prop.scale)
    lSize = localBox.getSize(_vD).multiply(prop.scale)
    hx = 0.5 * lSize.x
    hy = 0.5 * lSize.y
    hz = 0.5 * lSize.z
    sa = get(hold, "sheetAxes")
    axN = V(*sa.n) if sa else V(0, 1, 0)
    axE = V(*sa.e) if sa else V(1, 0, 0)
    axA = V(*sa.a) if sa else V(0, 0, 1)
    halfN = sa.halfN if sa else hy
    halfE = sa.halfW if sa else hx
    halfA = sa.halfL if sa else hz
    refCenter = lCenter.clone()
    if get(sa, "isBulky"):
        refCenter.addScaledVector(axN, sa.midN - lCenter.dot(axN))

    padOut = [0, 0, 0]
    pads = []
    touching = 0
    for d in range(5):
        fingertipPadTo(fr, d, padOut)
        pW = V(padOut[0] * mir * s, padOut[1] * s, padOut[2] * s).applyQuaternion(qW).add(wPos)
        pBox = pW.clone().applyMatrix4(pInv).multiply(prop.scale)
        pRel = pBox.clone().sub(lCenter)
        dx = max(0, abs(pRel.x) - hx)
        dy = max(0, abs(pRel.y) - hy)
        dz = max(0, abs(pRel.z) - hz)
        if math.hypot(dx, dy, dz) <= 0.014:
            touching += 1
        pRef = pBox.sub(refCenter)
        pads.append(Obj(e=pRef.dot(axE), n=pRef.dot(axN), a=pRef.dot(axA)))
    if touching < 3:
        return Obj(reason=f"only {touching} digits contact {text(prop.name if truthy(prop.name) else "prop")} (minimum 3)",
            measured=touching, required=3)
    wristRef = wPos.clone().applyMatrix4(pInv).multiply(prop.scale).sub(refCenter)
    uInE = -wristRef.dot(axE)
    uInA = -wristRef.dot(axA)
    uLen = math.hypot(uInE, uInA)
    if uLen > 1e-5:
        uInE /= uLen
        uInA /= uLen
    else:
        uInE = 0
        uInA = 1
    halfSpanIn = abs(uInE) * halfE + abs(uInA) * halfA
    maxUnderReach = -math.inf
    for d in range(1, 5):
        if pads[d].n <= 0.008:
            maxUnderReach = max(maxUnderReach, pads[d].e * uInE + pads[d].a * uInA)
    palmW = V(0, -0.020 * s, 0.055 * s).applyQuaternion(qW).add(wPos)
    palmRef = palmW.applyMatrix4(pInv).multiply(prop.scale).sub(refCenter)
    if palmRef.dot(axN) <= 0.008:
        maxUnderReach = max(maxUnderReach, palmRef.dot(axE) * uInE + palmRef.dot(axA) * uInA)

    isCradled = get(sa, "isLoaf") or get(sa, "isBulky") if sa else hy >= 0.025
    comSupported = maxUnderReach >= -0.008
    edgeDepth = halfSpanIn + maxUnderReach
    tPad = pads[0]
    thumbInFootprint = abs(tPad.e) <= halfE + 0.006 and abs(tPad.a) <= halfA + 0.006
    thumbGapTop = abs(tPad.n - halfN)
    thumbOnTop = thumbInFootprint and tPad.n >= halfN - 0.004 and thumbGapTop <= 0.004
    thumbClamps = thumbInFootprint and tPad.n >= halfN - 0.003 and thumbGapTop <= 0.0025 and (maxUnderReach >= -0.042
        if halfSpanIn <= 0.11 else edgeDepth >= 0.065)

    if not isCradled:
        if get(hold, "thumbMiss") and (abs(hold.thumbMiss.normalErr) > 0.005 or hold.thumbMiss.gap > 0.0025):
            return Obj(reason=f"thumb missed top cover ({fixed(max(abs(hold.thumbMiss.normalErr), hold.thumbMiss.gap) * 1000, 1)} mm)",
                measured=max(abs(hold.thumbMiss.normalErr), hold.thumbMiss.gap), required=0.0025)
        if not thumbOnTop:
            return Obj(reason=f"thumb pad missed top cover (gap {fixed(thumbGapTop * 1000, 1)} mm, inFootprint={text(thumbInFootprint)})",
                measured=thumbGapTop, required=0.0025)
        if not comSupported and not thumbClamps:
            return Obj(reason=f"CoM overhangs holding fingers by {fixed(-maxUnderReach * 1000, 1)} mm without opposing 2 mm thumb clamp",
                measured=-maxUnderReach, required=0.008)
    elif not comSupported if halfSpanIn <= 0.105 else edgeDepth < 0.055:
        return Obj(reason=f"CoM overhangs cupped fingers by {fixed(-maxUnderReach * 1000, 1)} mm",
            measured=-maxUnderReach, required=0.008)
    return None

def auditHandover(plan, opts=undefined):
    """Audits every frame of a handover plan (or external controller via `observe`)."""
    fps, observe, checkWrist, checkBalance = fields(opts, fps=60, observe=None, checkWrist=True, checkBalance=True)
    L = HANDOVER_LIMITS
    meta = get(plan, "_meta")
    obsFn = observe if callable(observe) else None
    obsObj = observe if observe and is_object(observe) else None
    duration = default(get(plan, "duration") if nil(got := get(obsObj, "duration")) else got, 0)
    if not duration > 0 or not fps > 0:
        raise RangeError("auditHandover: positive duration and fps are required")
    gSpec = get(meta, "giver") if nil(got_2 := get(obsObj, "giver")) else got_2
    tSpec = get(meta, "taker") if nil(got_3 := get(obsObj, "taker")) else got_3
    gFig = gSpec.figure
    tFig = tSpec.figure
    gHand = default(gSpec.hand, 0)
    tHand = default(tSpec.hand, 1)
    prop = get(meta, "prop") if nil(got_4 := get(obsObj, "prop")) else got_4
    stage = gFig.root.parent
    layPos = toVec3Raw(obsObj.lay.position) if get(obsObj, "lay") else default(get(get(meta, "lay"), "position"), None)
    layQuat = default(get(get(meta, "lay"), "quaternion") if nil(got_5 := get(get(obsObj, "lay"),
        "quaternion")) else got_5, None)
    tDropStart = default(get(get(meta, "lay"), "dropStart") if nil(got_6 := get(get(obsObj, "lay"),
        "dropStart")) else got_6, None)
    tTouch = default(get(get(meta, "lay"), "touch") if nil(got_7 := get(get(obsObj, "lay"), "touch")) else got_7, None)
    tLaid = default(get(get(plan, "events"), "laid") if nil(got_8 := get(get(obsObj, "events"), "laid")) else got_8,
        None)
    totalFrames = max(2, math.ceil(duration * fps))
    violations = []
    warnings = []
    def push(code=undefined, id=undefined, frame=undefined, message=undefined, measured=undefined, required=undefined,
            extra=undefined, *_):
        if extra is undefined:
            extra = None
        return js_push(violations, merge(Obj(code=code, id=id, frame=frame, message=message, measured=measured,
            required=required), extra) if extra else Obj(code=code, id=id, frame=frame, message=message,
            measured=measured, required=required))
    pPos = []
    pQuat = []
    gDist = []
    tDist = []
    gAp = []
    tAp = []
    tTimes = []
    def applyFrame(f):
        t = min(duration, div(f, fps))
        if obsFn:
            obsFn(t, f)
        elif get(obsObj, "evalFrame"):
            obsObj.evalFrame(f, t)
        elif get(obsObj, "apply"):
            obsObj.apply(t, f)
        else:
            plan.apply(t)
        return t
    sharedFrames = 0
    firstShared = -1
    lastShared = -1
    nonFinite = False
    wristTrack = [Obj(who=who, fig=fig, hand=hand, worstExt=0, worstFlx=0, worstDev=0, overFrame=-1, overUntil=-1,
        overKind="", overVal=0, overLim=0) for who, fig, hand in [["giver", gFig, gHand], ["taker", tFig, tHand]]]
    for f in range(totalFrames + 1):
        t = applyFrame(f)
        prop.updateWorldMatrix(True, True)
        pp = prop.position.clone()
        pq = prop.quaternion.clone()
        gd = gFig.state.hands[gHand].grasp.distanceTo(gripStageOf(gSpec, stage, _vA))
        td = tFig.state.hands[tHand].grasp.distanceTo(gripStageOf(tSpec, stage, _vB))
        ga = posedAperture(gFig, gHand)
        ta = posedAperture(tFig, tHand)
        pPos.append(pp)
        pQuat.append(pq)
        gDist.append(gd)
        tDist.append(td)
        gAp.append(ga)
        tAp.append(ta)
        tTimes.append(t)
        if not finiteVec(pp) or not finiteQuat(pq) or not is_finite(gd) or not is_finite(td) or not is_finite(ga) or not is_finite(ta):
            if not nonFinite:
                push("PROP_FLOATS", prop.name if truthy(prop.name) else "prop", f,
                    f"non-finite prop or hand state at frame {f}", math.nan, L.maxGraspGap)
                nonFinite = True
            continue
        if gd <= L.maxGraspGap and td <= L.maxGraspGap:
            sharedFrames += 1
            if firstShared < 0:
                firstShared = f
            lastShared = f
        if checkWrist:
            for wt in wristTrack:
                armAngles(wt.fig, wt.hand, _wrist)
                ext = max(0, -_wrist.flex)
                flx = max(0, _wrist.flex)
                dev = abs(_wrist.dev)
                if ext > wt.worstExt:
                    wt.worstExt = ext
                if flx > wt.worstFlx:
                    wt.worstFlx = flx
                if dev > wt.worstDev:
                    wt.worstDev = dev
                extO = ext - L.maxWristExtend
                flxO = flx - L.maxWristFlex
                devO = dev - L.maxWristDev
                maxO = max(extO, flxO, devO)
                if maxO > 1e-4:
                    if wt.overFrame < 0:
                        wt.overFrame = f
                    wt.overUntil = f
                    if maxO > wt.overVal - wt.overLim or wt.overKind == "":
                        if devO >= extO and devO >= flxO:
                            wt.overKind = "deviation"
                            wt.overVal = dev
                            wt.overLim = L.maxWristDev
                        elif extO >= flxO:
                            wt.overKind = "extension"
                            wt.overVal = ext
                            wt.overLim = L.maxWristExtend
                        else:
                            wt.overKind = "flexion"
                            wt.overVal = flx
                            wt.overLim = L.maxWristFlex
    if checkWrist:
        for wt in wristTrack:
            if wt.overFrame >= 0:
                side = "left" if wt.hand else "right"
                push("WRIST_OVERBENT", f"{text(wt.fig.name if truthy(wt.fig.name) else wt.who)}.{side}", wt.overFrame,
                    f"{text(wt.who)} {side} wrist {text(wt.overKind)} reaches {fixed(div(wt.overVal, DEG), 1)} deg (limit {fixed(div(wt.overLim, DEG), 0)} deg)",
                    wt.overVal, wt.overLim, Obj(who=wt.who, until=wt.overUntil))
    if layPos and nil(tLaid) and finiteVec(pPos[totalFrames]) and pPos[totalFrames].distanceTo(layPos) <= L.maxLayError and (not layQuat
            or pQuat[totalFrames].angleTo(layQuat) <= L.maxLayTiltError):
        fArr = totalFrames
        while fArr > 0 and finiteVec(js_at(pPos, fArr - 1)) and js_at(pPos, fArr
                - 1).distanceTo(layPos) <= L.maxLayError and (not layQuat or js_at(pQuat,
                fArr - 1).angleTo(layQuat) <= L.maxLayTiltError):
            fArr -= 1
        tLaid = tTimes[fArr]
        if nil(tDropStart):
            fRel = fArr
            while fRel < totalFrames and tDist[fRel] <= L.releaseDist:
                fRel += 1
            tDropStart = js_at(tTimes, max(fArr, fRel - 1)) if fRel > fArr else max(0, tLaid - L.layDropDur)
    floatStart = -1
    floatWorst = 0
    floatFrame = 0
    for f in range(totalFrames + 1):
        if not finiteVec(pPos[f]) or not finiteQuat(pQuat[f]) or not is_finite(gDist[f]) or not is_finite(tDist[f]):
            continue
        t = tTimes[f]
        inDrop = layPos and not nil(tDropStart) and not nil(tLaid) and t >= tDropStart - 1e-6 and t < tLaid - 1e-6
        isLaid = layPos and not nil(tLaid) and t >= tLaid - 1e-6
        if isLaid:
            err = pPos[f].distanceTo(layPos)
            qErr = pQuat[f].angleTo(layQuat) if layQuat else 0
            if err > L.maxLayError or qErr > L.maxLayTiltError:
                if floatStart < 0:
                    floatStart = f
                    floatWorst = err
                    floatFrame = f
                elif err > floatWorst:
                    floatWorst = err
                    floatFrame = f
        elif not inDrop:
            nearest = min(gDist[f], tDist[f])
            if nearest > L.maxGraspGap:
                if floatStart < 0:
                    floatStart = f
                    floatWorst = nearest
                    floatFrame = f
                elif nearest > floatWorst:
                    floatWorst = nearest
                    floatFrame = f
            elif floatStart >= 0:
                push("PROP_FLOATS", prop.name if truthy(prop.name) else "prop", floatFrame,
                    f"prop unheld ({fixed(floatWorst * 1000, 1)} mm)", floatWorst, L.maxGraspGap,
                    Obj(until=f - 1) if f - 1 > floatStart else None)
                floatStart = -1
    if floatStart >= 0:
        atLaid = layPos and not nil(tLaid) and tTimes[floatFrame] >= tLaid - 1e-6
        push("LAID_OFF_GROUND" if atLaid else "PROP_FLOATS", prop.name if truthy(prop.name) else "prop", floatFrame,
            f"prop leaves lay target after laid ({fixed(floatWorst * 1000, 1)} mm)" if atLaid
            else f"prop unheld ({fixed(floatWorst * 1000, 1)} mm)", floatWorst, L.maxLayError if atLaid
            else L.maxGraspGap, Obj(until=totalFrames) if totalFrames > floatStart else None)
    sharedSec = div(sharedFrames, fps)
    if sharedSec < L.minShared:
        push("SHARED_TOO_SHORT", prop.name if truthy(prop.name) else "prop", max(0, firstShared),
            f"both hands within 8 mm for {fixed(sharedSec * 1000, 0)} ms", sharedSec, L.minShared)
    elif sharedSec > L.maxShared:
        push("SHARED_TOO_LONG", prop.name if truthy(prop.name) else "prop", firstShared,
            f"both hands within 8 mm for {fixed(sharedSec * 1000, 0)} ms", sharedSec, L.maxShared,
            Obj(until=lastShared))
    maxSharedMove = 0
    moveFrame = firstShared
    if firstShared >= 0 and lastShared > firstShared:
        letAt = default(get(get(plan, "events"), "let"), math.inf)
        for f in range(firstShared + 1, lastShared + 1):
            if tTimes[f] <= letAt + 0.021 and gDist[f] <= L.maxGraspGap and tDist[f] <= L.maxGraspGap:
                d = pPos[f].distanceTo(pPos[firstShared])
                if d > maxSharedMove:
                    maxSharedMove = d
                    moveFrame = f
        if maxSharedMove > L.maxSharedMove:
            push("MOVES_WHILE_SHARED", prop.name if truthy(prop.name) else "prop", moveFrame,
                f"prop moves {fixed(maxSharedMove * 1000, 1)} mm while shared", maxSharedMove, L.maxSharedMove)
    giverApGain = 0
    if firstShared >= 0:
        baseAp = gAp[firstShared]
        leftF = totalFrames
        for f in range(firstShared, totalFrames + 1):
            if gAp[f] - baseAp > giverApGain:
                giverApGain = gAp[f] - baseAp
            if gDist[f] > L.releaseDist:
                leftF = f
                break
        if not giverApGain >= L.minApertureGain:
            push("FINGERS_CLOSED", "giver", leftF,
                f"giver aperture grew {fixed(giverApGain * 1000, 1)} mm before leaving grip", giverApGain,
                L.minApertureGain)
    takerLayApGain = None
    if layPos and not nil(tDropStart):
        dropF = clamp(iround(tDropStart * fps), 1, totalFrames)
        refF = clamp(iround(tTouch * fps) if not nil(tTouch) else max(0, dropF - iround(0.30 * fps)), 0, dropF)
        baseTAp = tAp[max(0, min(refF, lastShared if lastShared >= 0 else refF))]
        takerLayApGain = 0
        for f in irange(refF, dropF, last=True):
            if tAp[f] - baseTAp > number(takerLayApGain):
                takerLayApGain = tAp[f] - baseTAp
            if tDist[f] > L.releaseDist and f < dropF:
                break
        if not number(takerLayApGain) >= L.minApertureGain:
            push("FINGERS_CLOSED", "taker", dropF,
                f"taker aperture grew {fixed(takerLayApGain * 1000, 1)} mm before releasing at lay", takerLayApGain,
                L.minApertureGain)
    maxAccel = 0
    worstJerkF = -1
    jerkReason = None
    jerkVal = 0
    jerkReq = L.maxPropAccel
    steps = Float64Array(totalFrames + 1)
    turns = Float64Array(totalFrames + 1)
    for f in range(1, totalFrames + 1):
        steps[f] = pPos[f].distanceTo(js_at(pPos, f - 1)) if finiteVec(pPos[f]) and finiteVec(js_at(pPos,
            f - 1)) else math.nan
        turns[f] = pQuat[f].angleTo(js_at(pQuat, f - 1)) if finiteQuat(pQuat[f]) and finiteQuat(js_at(pQuat,
            f - 1)) else math.nan
    for f in range(1, totalFrames + 1):
        if f < totalFrames and finiteVec(js_at(pPos, f - 1)) and finiteVec(pPos[f]) and finiteVec(pPos[f + 1]):
            accel = math.hypot(pPos[f + 1].x - 2 * pPos[f].x + js_at(pPos, f - 1).x,
                pPos[f + 1].y - 2 * pPos[f].y + js_at(pPos, f - 1).y, pPos[f + 1].z - 2 * pPos[f].z + js_at(pPos,
                f - 1).z) * fps * fps
            if accel > maxAccel:
                maxAccel = accel
            if accel > L.maxPropAccel and accel > jerkVal:
                jerkVal = accel
                worstJerkF = f
                jerkReq = L.maxPropAccel
                jerkReason = f"prop accelerates at {fixed(accel, 1)} m/s^2"
        nb = max(js_at(steps, f - 1) if f > 1 else 0, steps[f + 1] if f < totalFrames else 0)
        dvJump = (steps[f] - nb) * fps
        spd = steps[f] * fps
        dv2 = (0.5 * (steps[f] + steps[f + 1]) - max(js_at(steps, f - 1) if f > 1 else 0,
            steps[f + 2] if f + 2 <= totalFrames else 0)) * fps if f < totalFrames else 0
        if not jerkReason and dvJump > L.maxPropStepSpeed:
            jerkVal = dvJump
            worstJerkF = f
            jerkReq = L.maxPropStepSpeed
            jerkReason = f"prop steps {fixed(steps[f] * 1000, 1)} mm in one frame"
        if not jerkReason and (spd > L.maxPropSpeed or dv2 > L.maxPropStepSpeed):
            jerkVal = max(spd, dv2)
            worstJerkF = f
            jerkReq = L.maxPropSpeed if spd > L.maxPropSpeed else L.maxPropStepSpeed
            jerkReason = f"prop bursts {fixed(spd, 2)} m/s"
        turnRate = turns[f] * fps
        if not jerkReason and (turns[f] > L.maxPropTurnStep or turnRate > L.maxPropTurnSpeed):
            jerkVal = turns[f] if turns[f] > L.maxPropTurnStep else turnRate
            worstJerkF = f
            jerkReq = L.maxPropTurnStep if turns[f] > L.maxPropTurnStep else L.maxPropTurnSpeed
            jerkReason = f"prop snaps {fixed(div(turns[f], DEG), 1)} deg in one frame ({fixed(div(turnRate, DEG), 0)} deg/s)"
    if worstJerkF >= 0:
        push("PROP_JERKS", prop.name if truthy(prop.name) else "prop", worstJerkF, jerkReason, jerkVal, jerkReq)
    if layPos:
        pEnd = pPos[totalFrames]
        qEnd = pQuat[totalFrames]
        layErr = pEnd.distanceTo(layPos) if finiteVec(pEnd) else math.nan
        qErr = qEnd.angleTo(layQuat) if layQuat and finiteQuat(qEnd) else 0
        if (not layErr <= L.maxLayError or not qErr <= L.maxLayTiltError) and not any(v.code == "LAID_OFF_GROUND"
                for v in violations):
            push("LAID_OFF_GROUND", prop.name if truthy(prop.name) else "prop", totalFrames,
                f"prop lies {fixed(layErr * 1000, 1)} mm off lay at free", layErr, L.maxLayError)
    for who, fig, hand, supp in [["giver", gFig, gHand, get(get(meta, "giver"), "supportHand")], ["taker", tFig, tHand,
            get(get(meta, "taker"), "supportHand")]]:
        hands = [hand, supp] if not nil(supp) else [hand]
        def fn(f):
            applyFrame(f)
        res = auditArmPosture(fig, fn, 0, totalFrames, Obj(hands=hands, fps=fps))
        for v in res.violations:
            violations.append(merge(v, who=who))
        for w in res.warnings:
            warnings.append(merge(w, who=who))
    if checkBalance and prop:
        gHoldM = get(gSpec, "hold")
        tHoldM = get(tSpec, "hold")
        sheetCheck = get(gHoldM, "kind") == "sheet" or get(tHoldM, "kind") == "sheet"
        if sheetCheck:
            lBox = propLocalBounds(prop)
            gSoloF = max(0, firstShared - 2) if firstShared > 2 else firstShared if firstShared >= 0 else -1
            tSoloF = min(totalFrames, lastShared
                + 2) if lastShared >= 0 and lastShared + 2 <= totalFrames and (not layPos or nil(tDropStart)
                or tTimes[min(totalFrames, lastShared + 2)] < tDropStart
                - 0.04) else lastShared if lastShared >= 0 else -1
            for who, fig, hand, holdM, fCheck in [["giver", gFig, gHand, gHoldM, gSoloF], ["taker", tFig, tHand, tHoldM,
                    tSoloF]]:
                if get(holdM, "kind") != "sheet" or fCheck < 0:
                    continue
                applyFrame(fCheck)
                fail = checkSheetHoldBalance(fig, hand, prop, holdM, lBox)
                if fail:
                    push("HELD_UNBALANCED",
                        f"{text(fig.name if truthy(fig.name) else who)}.{"left" if hand else "right"}", fCheck,
                        f"{text(who)}: {text(fail.reason)}", fail.measured, fail.required, Obj(who=who))
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, warnings=warnings,
        metrics=freeze_data(Obj(sharedSec=sharedSec, maxSharedMove=maxSharedMove, giverApGain=giverApGain,
        takerLayApGain=takerLayApGain, maxAccel=maxAccel,
        wrist=freeze_data(Obj(giver=freeze_data(Obj(extend=wristTrack[0].worstExt, flex=wristTrack[0].worstFlx,
        dev=wristTrack[0].worstDev)), taker=freeze_data(Obj(extend=wristTrack[1].worstExt, flex=wristTrack[1].worstFlx,
        dev=wristTrack[1].worstDev))))))), Obj(frames=totalFrames + 1, sharedFrames=sharedFrames, hands=2),
        Obj(name="auditHandover"))



# Written by hand: the search asks for bones and grips only, so the cloth is draped once at its end, not after every step.
from .clothing import restClothes


def planHandover(spec):
    figures = [f for f in (get(spec, "giver", "figure"), get(spec, "taker", "figure")) if get(f, "garments")]
    return restClothes(figures, lambda *_: planHandover_js(spec))
