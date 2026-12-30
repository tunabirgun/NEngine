# SPDX-License-Identifier: MIT
# Translated from src/characters/motions.js. Do not edit.
"""NEngine Seek-Safe Character Motion Controllers

Every controller is a frame-pure function returning a stage-frame pose (see `figures.js`).
Nothing accumulates between frames, guaranteeing bit-exact forward, reverse, and shuffled
evaluation. Directly wired to `NEngine/src/kinematics/`:
- `planWalk` / `applyWalkCurve` / `applyTurnWalkTurn`: `evalTurnWalkTurn` + `evalGaitPose`
  + `createWalkGait` (upright 4-rocker gait, pinned feet) + `evalFollowThroughLag`
- `poseSitStand` / `applySitStand` / `poseStandToSit`: Schenkman 4-phase Sit-to-Stand
  (forward trunk lean before seat-off!) and Kralj asymmetric Stand-to-Sit
- `poseReachAndGrasp` / `planContactHandoff` / `poseCarry` / `posePlaceProp`:
  Flash & Hogan curved via-point reach (`evalCurvedReach`), Duhamel acceleration-coupled
  pendulum swing (`evalCoupledPendulum`), and rim-pivot tabletop settle (`evalSettleMotion`)
- `poseDoorAction` (`evalDoorSwing`), `poseLeverPull` (`evalLeverPull`),
  `poseDeskWrite` / `poseTypeHover` (grounded wrist-lock via `evalBreathCycle`),
  `poseBookTurn` (`evalConicalPageSchedule` + `evalConicalPageCorner`),
  `chainMotionPhases` (`evalQuinticInertialize` zero-overshoot transitions!)
"""
import math
from ..js import (Error, Float64Array, Map, Obj, RangeError, assign, at as js_at, default, define_property, div, fields,
    fixed, flat, fold, freeze_data, get, i32, index_of, irange, iround, is_finite, is_integer, is_number, is_object,
    is_view, join, length, map_with, merge, nil, number, pairs, put, rem as js_rem, sign, slice_of, sort, take, text,
    truthy, undefined)
from . import seat_postures as _seat_postures
from . import seat_fit as _seat_fit
from . import foot_steps as _foot_steps
from ..core import three as T
from ..core.math import (clamp, lerp, lerpAngle, wrapAngle, glide, hash01, pi, tau)
from ..kinematics.index import (evalQuinticInertialize, evalCoupledPendulum, evalFollowThroughLag, evalBreathCycle,
    solve2BoneSoftIK, distributeSpine, evalGaitPose, evalSitToStand, evalStandToSit, evalTurnWalkTurn, evalCurvedReach,
    evalSettleMotion, evalDoorSwing, evalLeverPull, evalConicalPageSchedule, evalConicalPageCorner, planReachDuration,
    planGait, createWalkGait, ankleOffset, stanceMargin)
from .figures import (RIG, HAND_PRESETS, resolveHandShape, blendHandShape, reachHandShape, blendPose, clonePose,
    shoulderSocket)
from ..library.anchors import anchorsOf
from .hand_grasp import (fitGrasp, fitPinchGrasp, fitWrapGrasp, gripScale, placeGrasp)
from .idle_engine import evalIdleProfile
from .pose_schema import materializeSpineDistribution
from .lip_contact import evalHeadStageFrame, pivotRimAtLip
from .vessel_grips import resolveDrinkHoldFit
from .motion_timing import MOTION_TIMING, motionDuration
from .body_outline import (planSmoothHandClearance, cachedTurnWalkClearance, bodyOutlineOf, armDepth, clearArms)
from .clothing import restClothes
from .arm_posture import readArmPosture, ARM_POSTURE_LIMITS
from .walk_manner import DEFAULT_WALK_MANNER, resolveWalkManner, walkMannerPace
from .cloth_swing import clothSwingForFigure, blendGarmentLag, inertializeGarmentLag

_seatRefs = Map()

def _smooth5(u):
    c = clamp(u, 0, 1)
    return c * c * c * (10 + c * (6 * c - 15))

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)

def bump(u, *_):
    return math.sin(pi * clamp(u)) ** 2

_m = T.Matrix4()
_p = T.Matrix4()
_s = V()
_one = V(1, 1, 1)
_qSwing = T.Quaternion()
_qYaw = T.Quaternion()
_eSwing = T.Euler(0, 0, 0, "XZY")
_upAxis = V(0, 1, 0)
GRIP_ENGAGE_THRESHOLD = 0.9

def resolvePropOwner(obj):
    o = obj
    while o:
        if anchorsOf(o) or get(get(o.userData, "nx"), "prop") or get(get(o.userData, "nx"),
                "furniture") or get(o.userData, "anchors"):
            return o
        o = o.parent
    return obj or None

# Legacy controllers receive a marker, newer ones receive a dimensioned frame.
# Match by identity and position, never by whichever grip happens to be first.
gripFits = Map()
_marker = V()
_origin = V()

def gripFrame(owner, marker):
    if get(marker, "node") and truthy(marker.origin) and marker.radius and length(marker):
        return marker
    if isinstance(marker, str):
        marker = get(get(get(owner, "userData"), "anchors"), marker)
    if not get(marker, "isObject3D"):
        return None
    marker.getWorldPosition(_marker)
    o = marker
    while o:
        frames = anchorsOf(o)
        if frames:
            for i in range(2):
                group = frames.handle if i else frames.grips
                if not truthy(group):
                    continue
                for frame in group:
                    frame.node.updateWorldMatrix(True, False)
                    if _origin.fromArray(frame.origin).applyMatrix4(frame.node.matrixWorld).distanceToSquared(_marker) < 1e-10:
                        return frame
        if o == owner:
            break
        o = o.parent
    return None

def handFits(figure):
    fits = gripFits.get(figure)
    if not fits:
        fits = Obj(frames=Map(), leaf=None, diameter=0, wrap=None)
        gripFits.set(figure, fits)
    return fits

def fittedContact(figure, hand, frame):
    if not frame:
        return None
    frames = handFits(figure).frames
    scale = gripScale(frame, figure)
    entry = frames.get(frame)
    if not entry or entry.scale != scale:
        entry = Obj(scale=scale, fit=fitGrasp(frame, Obj(figure=figure)))
        frames.set(frame, entry)
    fit = entry.fit
    if frame.kind == "lever":
        # Approach over the lever. Roll the palm toward the near face so the
        # elbow can stay below the shoulder as the lever rotates.
        y = V(*frame.y)
        toLocal = frame.node.matrixWorld.clone().invert().multiply(figure.root.parent.matrixWorld)
        z = V(0, 1, 0).transformDirection(toLocal).projectOnPlane(y)
        if z.lengthSq() < 1e-8:
            z.fromArray(frame.z)
        z.normalize().applyAxisAngle(y, 0.55 if hand else -0.55)
        return placeGrasp(Obj(), fit, merge(frame, x=V().crossVectors(y, z).toArray(), z=z.toArray()), figure,
            Obj(hand=hand, flip=hand == 1))
    # Both thumbs point up a vertical grip. On a crossbar both sets of fingers
    # curl forward together, so the left hand reverses its along-bar axis.
    flip = hand == 1 and frame.kind != "crank" and abs(frame.y[1]) < 0.5 and fit.object.kind == "cylinder" and get(fit.profile,
        "geometry") != "pen" and frame.handPose != "writing_pinch"
    return placeGrasp(Obj(), fit, frame, figure, Obj(hand=hand, flip=flip))

def turnIntoGrip(h, contact, weight):
    if not contact or weight <= 0:
        return
    h.quat = contact.quat
    h.hold = weight

def bindContact(obj, hand, marker, frame):
    if not frame:
        return Obj(obj=obj, hand=hand, anchor=marker)
    return Obj(obj=obj, hand=hand, anchor=frame.node, localPoint=frame.origin, contactFrame=frame)

def setPoseGrip(pose, hand, binding):
    if not pose or not get(pose.hands, hand):
        return
    pose.hands[hand].grip = binding or None
    list_ = [g for g in pose.gripTargets if g and g.hand != hand] if isinstance(pose.gripTargets, list) else []
    if binding:
        list_.append(binding)
    pose.gripTargets = list_

def clearPoseGrip(pose, hand):
    setPoseGrip(pose, hand, None)

def rootPoint(r, lx, ly, lz):
    """Stage point for a root-local offset (root at `r`, facing +Z at yaw 0)."""
    sn = math.sin(r.yaw)
    cs = math.cos(r.yaw)
    return [r.x + lx * cs + lz * sn, (r.y if truthy(r.y) else 0) + ly, r.z - lx * sn + lz * cs]

def stagePointOf(stage, obj, out=undefined):
    """Stage-frame position of a scene object (`stage = figure.root.parent`)."""
    if out is undefined:
        out = V()
    obj.getWorldPosition(out)
    return stage.worldToLocal(out) if stage else out

def setStageTransform(obj, stage, pos, quat):
    """Places `obj` at a stage-frame position and quaternion regardless of parent hierarchy."""
    _m.compose(pos, quat, _one)
    if stage:
        stage.updateWorldMatrix(True, False)
        _m.premultiply(stage.matrixWorld)
    if obj.parent:
        obj.parent.updateWorldMatrix(True, False)
        _m.premultiply(_p.copy(obj.parent.matrixWorld).invert())
    _m.decompose(obj.position, obj.quaternion, _s)
    obj.updateWorldMatrix(False, True)
    return obj

def alignAnchorTo(prop, anchor, stage, point, quat):
    """Moves `prop` so its descendant `anchor` lands on a stage point with a given stage quaternion."""
    local = V(*get(anchor, "origin")) if get(anchor, "node") else V()
    o = get(anchor, "node") or anchor
    while o and o != prop:
        o.updateMatrix()
        local.applyMatrix4(o.matrix)
        o = o.parent
    pos = V(point[0], point[1], point[2]).sub(local.applyQuaternion(quat))
    return setStageTransform(prop, stage, pos, quat)

def createGripBinding(figure, hand, prop, grip, origin=None):
    """Attach a rigid prop to the solved grasp, including a nested grip offset and
    authored prop scale. Call after applyPose. The orientation is stage-local.
    The prop must be a direct child of the figure's stage.
    """
    if hand != 0 and hand != 1:
        raise RangeError("Expected hand 0 or 1")
    target = grip if get(grip, "isObject3D") else get(grip, "node")
    off = origin or not get(grip, "isObject3D") and get(grip, "origin") or None
    if not figure.root.parent or figure.root.parent != prop.parent or not get(target, "isObject3D"):
        raise Error("Expected a grip anchor and a common stage for the figure and prop")
    ox = js_at(off, 0) if truthy(off) else 0
    oy = js_at(off, 1) if truthy(off) else 0
    oz = js_at(off, 2) if truthy(off) else 0
    local = V()
    chain = []
    node = target
    while node != prop:
        if not node:
            raise Error("Grip must belong to the prop")
        chain.append(node)
        node = node.parent
    def attach_2(orientation=undefined, *_):
        local.set(ox, oy, oz)
        for i in range(len(chain)):
            node = chain[i]
            if node.matrixAutoUpdate:
                node.updateMatrix()
            local.applyMatrix4(node.matrix)
        prop.quaternion.copy(orientation)
        local.multiply(prop.scale).applyQuaternion(prop.quaternion)
        prop.position.copy(figure.state.hands[hand].grasp).sub(local)
        prop.updateMatrix()
        prop.updateWorldMatrix(True, True)
        return prop
    return attach_2

def setHeld(prop, held=undefined):
    if get(get(get(prop, "userData"), "nx"), "prop"):
        prop.userData.nx.prop.held = held

# ── Idle layering ───────────────────────────────────────────────────────────
def withIdle(pose, profile, *_):
    """Layers an idle profile onto a pose while keeping planted feet and desk-locked hands pinned."""
    out = clonePose(pose)
    out.spine.pitch += profile.torso.pitch
    out.spine.yaw += profile.torso.yaw
    out.spine.roll += profile.torso.roll
    out.head.pitch += profile.head.pitch
    out.head.yaw += profile.head.yaw
    out.head.roll += profile.head.roll
    out.chestLift += (profile.torso.chestLift or 0) + (profile.shoulderBreath or 0) * 0.35
    if not nil(profile.shoulderBreath):
        out.shoulderBreath = (out.shoulderBreath or 0) + profile.shoulderBreath
    if out.spineDistribution and profile.spineDistribution:
        for seg in ["lumbar", "thoracic", "cervical"]:
            out.spineDistribution[seg].pitch += profile.spineDistribution[seg].pitch
            out.spineDistribution[seg].yaw += profile.spineDistribution[seg].yaw
            out.spineDistribution[seg].roll += profile.spineDistribution[seg].roll
    if profile.posture != "seated":
        out.hips.dx += profile.weightShift
    return out

def poseIdle(figure, base, preset, t, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    profile = evalIdleProfile(preset, t, merge(Obj(seed=figure.name, scale=figure.dims.scale), opts))
    pose = withIdle(base, profile)
    if profile.posture == "standing" and isRelaxedArm(figure):
        # A hanging arm travels with the hips. Leave room for the sleeve on
        # the loaded side, with a smooth change of direction at mid-stance.
        shift = profile.weightShift
        room = 0.6 * math.hypot(shift, 0.003 * figure.dims.scale)
        for i, h in pairs(pose.hands):
            if h.hold or h.grip or truthy(h.quat):
                continue
            lateral = shift + (room if i else -room)
            h.pos[0] += math.cos(pose.root.yaw) * lateral
            h.pos[2] -= math.sin(pose.root.yaw) * lateral
    return pose

# ── Locomotion: C2 Cruise, Walk Curves, Perry 4-Rocker Footsteps & Turn-Walk-Turn ─
def evalCosCruise(u, r=undefined, *_):
    """C2 cosine-ramped cruise in [0, 1]: zero velocity & acceleration at both ends, constant cruise between."""
    if r is undefined:
        r = 0.36
    if not u > 0:
        return 0
    if u >= 1:
        return 1
    rr = clamp(r, 0.08, 0.5)
    def ramp(s):
        return 0.5 * s - div(rr, tau) * math.sin(div(pi * s, rr))
    area = ramp(u) if u < rr else 0.5 * rr + (u - rr) if u <= 1 - rr else 1 - rr - ramp(1 - u)
    return div(area, 1 - rr)

WALK_DEG = pi / 180
WALK_SHARP_TURN_RAD = 100 * WALK_DEG
WALK_END_TURN_RAD = 35 * WALK_DEG
WALK_END_YAW_RATE = 0.72  # rad/m max heading alignment blend along path
WALK_CORNER_OMEGA_CAP = 1.38  # rad/s (~79 deg/s) path heading rate cap so total pelvis <= 185 deg/s
WALK_CORNER_ACCEL_CAP = 1.85  # m/s^2 centripetal accel cap so total pelvis accel <= 5.6 m/s^2
WALK_CORNER_LONG_ACCEL = 1.6  # m/s^2 longitudinal corner decel/accel cap
WALK_CHEST_LEAD_S = 0.22  # s shoulders lead pelvis on curved turns
WALK_HEAD_LEAD_S = 0.38  # s head leads pelvis on curved turns
WALK_BANK_MAX = 5.2 * WALK_DEG  # rad subtle inward trunk bank on curved turns
WALK_BEZIER_A = 0.36  # G2 quintic fillet control spacing (zero entry/exit curvature)

def evalQuinticBezier(q0, q1, q2, q3, q4, q5, u, out):
    """Evaluate a G2-continuous 3D quintic Bezier curve at `u in [0, 1]`."""
    m = 1 - u
    m2 = m * m
    m3 = m2 * m
    m4 = m3 * m
    m5 = m4 * m
    u2 = u * u
    u3 = u2 * u
    u4 = u3 * u
    u5 = u4 * u
    b0 = m5
    b1 = 5 * m4 * u
    b2 = 10 * m3 * u2
    b3 = 10 * m2 * u3
    b4 = 5 * m * u4
    b5 = u5
    out.set(b0 * q0.x + b1 * q1.x + b2 * q2.x + b3 * q3.x + b4 * q4.x + b5 * q5.x,
        b0 * q0.y + b1 * q1.y + b2 * q2.y + b3 * q3.y + b4 * q4.y + b5 * q5.y, b0 * q0.z + b1 * q1.z + b2 * q2.z + b3
        * q3.z + b4 * q4.z + b5 * q5.z)
    return out

def normalizeWalkPoints(waypoints):
    """Deduplicate consecutive identical waypoints into `THREE.Vector3` points."""
    if not isinstance(waypoints, list) or len(waypoints) < 2:
        raise RangeError("Expected at least two walk waypoints")
    raw = [V(p[0], 0, p[1]) if len(p) == 2 else V(p[0], p[1], p[2]) for p in waypoints]
    pts = [raw[0]]
    for i in range(1, len(raw)):
        if raw[i].distanceTo(pts[len(pts) - 1]) > 1e-5:
            pts.append(raw[i])
    if len(pts) < 2:
        pts.append(raw[len(raw) - 1].clone())
    return pts

def buildFilletedPolyline(pts):
    """Build a dense polyline with G2 quintic Bezier corner fillets for `pts`."""
    if len(pts) == 2:
        out = []
        segs = 24
        for i in range(segs + 1):
            out.append(pts[0].clone().lerp(pts[1], div(i, segs)))
        return out
    segCount = len(pts) - 1
    segDirs = []
    segLens = []
    for i in range(segCount):
        d = pts[i + 1].clone().sub(pts[i])
        len_ = d.length()
        segLens.append(len_)
        segDirs.append(d.divideScalar(len_) if len_ > 1e-9 else V(0, 0, 1))
    trims = Float64Array(len(pts))
    for i in range(1, len(pts) - 1):
        uIn = js_at(segDirs, i - 1)
        uOut = segDirs[i]
        hIn = got if truthy(got := math.hypot(uIn.x, uIn.z)) else 1
        hOut = got_2 if truthy(got_2 := math.hypot(uOut.x, uOut.z)) else 1
        dot = clamp((uIn.x * uOut.x + uIn.z * uOut.z) / (hIn * hOut), -1, 1)
        theta = math.acos(dot)
        if theta < 2 * WALK_DEG:
            continue
        availIn = (0.48 if i == 1 else 0.46) * js_at(segLens, i - 1)
        availOut = (0.48 if i == len(pts) - 2 else 0.46) * segLens[i]
        ideal = clamp(1.15 * math.tan(0.5 * min(theta, 120 * WALK_DEG)), 0.45, 1.35)
        trims[i] = min(ideal, availIn, availOut)

    dense = [pts[0].clone()]
    def pushPoint(v):
        if v.distanceTo(dense[len(dense) - 1]) > 1e-6:
            dense.append(v.clone())
    tmp = V()
    cur = pts[0].clone()
    for i in range(1, len(pts) - 1):
        c = pts[i]
        uIn = js_at(segDirs, i - 1)
        uOut = segDirs[i]
        d = trims[i]
        entry = c.clone().addScaledVector(uIn, -d)
        lineLen = cur.distanceTo(entry)
        if lineLen > 1e-5:
            nLine = max(2, math.ceil(lineLen / 0.08))
            for k in range(1, nLine + 1):
                pushPoint(tmp.copy(cur).lerp(entry, div(k, nLine)))
        if d > 1e-5:
            q0 = entry
            q1 = c.clone().addScaledVector(uIn, -(1 - WALK_BEZIER_A) * d)
            q2 = c.clone().addScaledVector(uIn, -(1 - 2 * WALK_BEZIER_A) * d)
            q3 = c.clone().addScaledVector(uOut, (1 - 2 * WALK_BEZIER_A) * d)
            q4 = c.clone().addScaledVector(uOut, (1 - WALK_BEZIER_A) * d)
            q5 = c.clone().addScaledVector(uOut, d)
            nArc = 48
            for k in range(1, nArc + 1):
                pushPoint(evalQuinticBezier(q0, q1, q2, q3, q4, q5, div(k, nArc), tmp))
            cur = q5
        else:
            pushPoint(c)
            cur = c.clone()
    tailLen = cur.distanceTo(pts[len(pts) - 1])
    if tailLen > 1e-5:
        nTail = max(2, math.ceil(tailLen / 0.08))
        for k in range(1, nTail + 1):
            pushPoint(tmp.copy(cur).lerp(pts[len(pts) - 1], div(k, nTail)))
    else:
        pushPoint(pts[len(pts) - 1])
    return dense

def buildExactWalkCurve(waypoints, startYaw=undefined, endYaw=undefined, samples=240):
    """Exact waypoint-interpolating walk curve (no corner cutting) for clearance-critical doorway paths."""
    if startYaw is undefined:
        startYaw = None
    if endYaw is undefined:
        endYaw = None
    pts = [V(p[0], 0, p[1]) if len(p) == 2 else V(p[0], p[1], p[2]) for p in waypoints]
    curve = T.LineCurve3(pts[0], pts[1]) if len(pts) == 2 else T.CatmullRomCurve3(pts, False, "centripetal")
    totalLen = curve.getLength()
    yaws = Float64Array(samples + 1)
    tan = V()
    for i in irange(0, samples, last=True):
        curve.getTangentAt(div(i, samples), tan)
        raw = math.atan2(tan.x, tan.z)
        yaws[i] = js_at(yaws, i - 1) + wrapAngle(raw - js_at(yaws, i - 1)) if i else raw
    y0 = yaws[0] if nil(startYaw) else yaws[0] + wrapAngle(startYaw - yaws[0])
    y1 = yaws[samples] if nil(endYaw) else yaws[samples] + wrapAngle(endYaw - yaws[samples])
    turn = min(0.45, totalLen / 2)
    pt = V()

    def sample(s, *_):
        u = clamp(s / max(1e-6, totalLen))
        f = u * samples
        i = min(samples - 1, math.floor(f))
        curve.getPointAt(u, pt)
        yaw = lerp(yaws[i], yaws[i + 1], f - i)
        yaw = lerp(y0, yaw, glide(0, turn, u * totalLen))
        yaw = lerp(yaw, y1, glide(totalLen - turn, totalLen, u * totalLen))
        return Obj(x=pt.x, y=pt.y, z=pt.z, yaw=yaw)

    return Obj(totalLen=totalLen, sample=sample, curvatureAt=lambda *_: 0, maxCurvature=0, startYaw=y0, endYaw=y1)

def buildWalkCurve(waypoints, startYaw=undefined, endYaw=undefined, samples=undefined, *_):
    """Arc-length parameterised walk curve through stage waypoints (`[x, z]` or `[x, y, z]`)
    with G2-smooth rounded corners, continuous unwrapped heading, local curvature, and
    angle-proportional start/end facing alignment (never forcing sharp yaw inside 0.45 m).
    """
    if startYaw is undefined:
        startYaw = None
    if endYaw is undefined:
        endYaw = None
    if samples is undefined:
        samples = 240
    pts = normalizeWalkPoints(waypoints)
    dense = buildFilletedPolyline(pts)
    cum = Float64Array(len(dense))
    for i in range(1, len(dense)):
        cum[i] = js_at(cum, i - 1) + dense[i].distanceTo(js_at(dense, i - 1))
    totalLen = cum[len(dense) - 1]

    px = Float64Array(samples + 1)
    py = Float64Array(samples + 1)
    pz = Float64Array(samples + 1)
    di = 0
    for i in irange(0, samples, last=True):
        s = div(i, samples) * totalLen
        while di < len(dense) - 2 and cum[di + 1] < s:
            di += 1
        segL = cum[di + 1] - cum[di]
        f = clamp((s - cum[di]) / segL, 0, 1) if segL > 1e-12 else 0
        px[i] = lerp(dense[di].x, dense[di + 1].x, f)
        py[i] = lerp(dense[di].y, dense[di + 1].y, f)
        pz[i] = lerp(dense[di].z, dense[di + 1].z, f)

    rawYaws = Float64Array(samples + 1)
    for i in irange(0, samples, last=True):
        i0 = max(0, i - 1)
        i1 = min(samples, i + 1)
        dx = px[i1] - px[i0]
        dz = pz[i1] - pz[i0]
        raw = math.atan2(dx, dz) if math.hypot(dx, dz) > 1e-9 else js_at(rawYaws, i - 1) if i else 0
        rawYaws[i] = js_at(rawYaws, i - 1) + wrapAngle(raw - js_at(rawYaws, i - 1)) if i else raw

    startTurnDelta = 0 if nil(startYaw) else wrapAngle(startYaw - rawYaws[0])
    endTurnDelta = 0 if nil(endYaw) else wrapAngle(endYaw - rawYaws[samples])
    y0 = rawYaws[0] + startTurnDelta
    y1 = rawYaws[samples] + endTurnDelta
    hasStartTurn = abs(startTurnDelta) > 1e-6
    hasEndTurn = abs(endTurnDelta) > 1e-6
    maxTurnDist = totalLen * (0.48 if hasStartTurn and hasEndTurn else 0.72)
    turnStart = min(maxTurnDist, max(0.45, abs(startTurnDelta) / WALK_END_YAW_RATE)) if hasStartTurn else 0
    turnEnd = min(maxTurnDist, max(0.45, abs(endTurnDelta) / WALK_END_YAW_RATE)) if hasEndTurn else 0

    yaws = Float64Array(samples + 1)
    for i in irange(0, samples, last=True):
        s = div(i, samples) * totalLen
        y = rawYaws[i]
        if turnStart > 1e-6:
            y = lerp(y0, y, glide(0, turnStart, s))
        if turnEnd > 1e-6:
            y = lerp(y, y1, glide(totalLen - turnEnd, totalLen, s))
        yaws[i] = y

    ds = max(1e-6, div(totalLen, samples))
    kappa = Float64Array(samples + 1)
    for i in irange(0, samples, last=True):
        i0 = max(0, i - 1)
        i1 = min(samples, i + 1)
        kappa[i] = (yaws[i1] - yaws[i0]) / max(1e-6, (i1 - i0) * ds)
    # Gentle 2-pass smoothing on curvature so speed modulation stays C1 smooth.
    kTmp = Float64Array(samples + 1)
    for pass_ in range(2):
        kTmp[0] = kappa[0]
        kTmp[samples] = kappa[samples]
        for i in irange(1, samples):
            kTmp[i] = 0.25 * js_at(kappa, i - 1) + 0.5 * kappa[i] + 0.25 * kappa[i + 1]
        kappa.set(kTmp)
    maxCurvature = 0
    for i in irange(0, samples, last=True):
        maxCurvature = max(maxCurvature, abs(kappa[i]))

    def sample(s, *_):
        u = clamp(s / max(1e-6, totalLen))
        f = u * samples
        i = min(samples - 1, math.floor(f))
        t = f - i
        return Obj(x=lerp(px[i], px[i + 1], t), y=lerp(py[i], py[i + 1], t), z=lerp(pz[i], pz[i + 1], t),
            yaw=lerp(yaws[i], yaws[i + 1], t))

    def curvatureAt(s, *_):
        u = clamp(s / max(1e-6, totalLen))
        f = u * samples
        i = min(samples - 1, math.floor(f))
        return lerp(kappa[i], kappa[i + 1], f - i)

    def truncate(maxS, *_):
        """Returns a new curve truncated cleanly to `[0, maxS]` along this curve."""
        L = clamp(maxS, 1e-4, totalLen)
        if L >= totalLen - 1e-5:
            return api
        nOut = samples
        tPx = Float64Array(nOut + 1)
        tPy = Float64Array(nOut + 1)
        tPz = Float64Array(nOut + 1)
        tYaw = Float64Array(nOut + 1)
        tKap = Float64Array(nOut + 1)
        maxK = 0
        for i in irange(0, nOut, last=True):
            s = div(i, nOut) * L
            p = sample(s)
            tPx[i] = p.x
            tPy[i] = p.y
            tPz[i] = p.z
            tYaw[i] = p.yaw
            tKap[i] = curvatureAt(s)
            maxK = max(maxK, abs(tKap[i]))
        def subSample(s=undefined, *_):
            u = clamp(s / max(1e-6, L))
            f = u * nOut
            i = min(nOut - 1, math.floor(f))
            t = f - i
            return Obj(x=lerp(tPx[i], tPx[i + 1], t), y=lerp(tPy[i], tPy[i + 1], t), z=lerp(tPz[i], tPz[i + 1], t),
                yaw=lerp(tYaw[i], tYaw[i + 1], t))
        def subCurv(s=undefined, *_):
            u = clamp(s / max(1e-6, L))
            f = u * nOut
            i = min(nOut - 1, math.floor(f))
            return lerp(tKap[i], tKap[i + 1], f - i)
        return Obj(totalLen=L, sample=subSample, curvatureAt=subCurv, startYaw=tYaw[0], endYaw=tYaw[nOut],
            startTurnDelta=startTurnDelta, endTurnDelta=0, maxCurvature=maxK, truncate=lambda s2, *_: truncate(min(L,
            s2)))

    api = Obj(totalLen=totalLen, sample=sample, curvatureAt=curvatureAt, startYaw=y0, endYaw=y1,
        startTurnDelta=startTurnDelta, endTurnDelta=endTurnDelta, maxCurvature=maxCurvature, truncate=truncate)
    return api

def splitSharpWalkWaypoints(waypoints):
    """Split waypoints into continuous walk sub-polylines whenever an interior corner exceeds `WALK_SHARP_TURN_RAD`."""
    pts = normalizeWalkPoints(waypoints)
    subPaths = []
    cur = [pts[0]]
    for i in range(1, len(pts) - 1):
        uIn = pts[i].clone().sub(js_at(pts, i - 1))
        uOut = pts[i + 1].clone().sub(pts[i])
        hIn = got if truthy(got := math.hypot(uIn.x, uIn.z)) else 1
        hOut = got_2 if truthy(got_2 := math.hypot(uOut.x, uOut.z)) else 1
        theta = math.acos(clamp((uIn.x * uOut.x + uIn.z * uOut.z) / (hIn * hOut), -1, 1))
        cur.append(pts[i])
        if theta > WALK_SHARP_TURN_RAD:
            subPaths.append(cur)
            cur = [pts[i]]
    cur.append(pts[len(pts) - 1])
    subPaths.append(cur)
    return [[[v.x, v.y, v.z] for v in list_] for list_ in subPaths]

def buildWalkSpeedProfile(curve, vCruise, scale):
    """Build a curvature-limited arc-length timing table for `curve` at cruising speed `vCruise`."""
    L = curve.totalLen
    N = 240
    ds = max(1e-6, L / N)
    v = Float64Array(N + 1)
    vFloorBase = 0.42 * math.sqrt(scale)
    for i in range(N + 1):
        k = abs(curve.curvatureAt(div(i, N) * L))
        vc = vCruise
        if k > 1e-4:
            vc = min(vc, WALK_CORNER_OMEGA_CAP / k, math.sqrt(WALK_CORNER_ACCEL_CAP / k))
        v[i] = max(min(vCruise, vFloorBase, 1.55 / k if k > 1e-4 else vCruise), vc)
    for i in range(1, N + 1):
        v[i] = min(v[i], math.sqrt(js_at(v, i - 1) * js_at(v, i - 1) + 2 * WALK_CORNER_LONG_ACCEL * ds))
    for i in range(N - 1, -1, -1):
        v[i] = min(v[i], math.sqrt(v[i + 1] * v[i + 1] + 2 * WALK_CORNER_LONG_ACCEL * ds))
    tmp = Float64Array(N + 1)
    for pass_ in range(3):
        tmp[0] = v[0]
        tmp[N] = v[N]
        for i in range(1, N):
            tmp[i] = 0.25 * js_at(v, i - 1) + 0.5 * v[i] + 0.25 * v[i + 1]
        v.set(tmp)
    tCum = Float64Array(N + 1)
    for i in range(1, N + 1):
        tCum[i] = js_at(tCum, i - 1) + ds / max(0.15, 0.5 * (js_at(v, i - 1) + v[i]))
    totalTime = tCum[N]

    def arcOfTau(tau, *_):
        u = clamp(tau, 0, 1)
        if u <= 0:
            return 0
        if u >= 1:
            return L
        target = u * totalTime
        lo = 0
        hi = N
        while lo + 1 < hi:
            mid = i32(lo + hi) >> 1
            if tCum[mid] <= target:
                lo = mid
            else:
                hi = mid
        spanT = tCum[hi] - tCum[lo]
        f = (target - tCum[lo]) / spanT if spanT > 1e-12 else 0
        return (lo + f) * ds

    def tauOfArc(s=undefined, *_):
        u = clamp(s / max(1e-6, L), 0, 1)
        f = u * N
        i = min(N - 1, math.floor(f))
        return lerp(tCum[i], tCum[i + 1], f - i) / totalTime if totalTime > 1e-12 else u

    hasBend = totalTime > L / max(0.15, vCruise) * 1.03
    return Obj(totalTime=totalTime, arcOfTau=arcOfTau, tauOfArc=tauOfArc, hasBend=hasBend)

def parseStopAt(stopAt, startFrame):
    """Validate and normalize `stopAt` (frame number, `{ frame }`, `{ distance }`, or `{ fraction }`)."""
    if nil(stopAt):
        return None
    if is_number(stopAt):
        if not is_finite(stopAt) or stopAt <= startFrame:
            raise RangeError(f"planWalk: stopAt frame must be finite and greater than startFrame ({text(startFrame)}), got {text(stopAt)}")
        return Obj(kind="frame", value=stopAt)
    if is_object(stopAt) and not isinstance(stopAt, list):
        if not nil(get(stopAt, "frame")):
            if not is_finite(get(stopAt, "frame")) or get(stopAt, "frame") <= startFrame:
                raise RangeError(f"planWalk: stopAt.frame must be finite and greater than startFrame ({text(startFrame)})")
            return Obj(kind="frame", value=get(stopAt, "frame"))
        if not nil(get(stopAt, "distance")):
            if not is_finite(get(stopAt, "distance")) or get(stopAt, "distance") <= 0:
                raise RangeError(f"planWalk: stopAt.distance must be positive (got {text(get(stopAt, "distance"))})")
            return Obj(kind="distance", value=get(stopAt, "distance"))
        if not nil(get(stopAt, "fraction")):
            if not is_finite(get(stopAt, "fraction")) or get(stopAt, "fraction") <= 0 or get(stopAt, "fraction") > 1:
                raise RangeError(f"planWalk: stopAt.fraction must be in (0, 1] (got {text(get(stopAt, "fraction"))})")
            return Obj(kind="fraction", value=get(stopAt, "fraction"))
    raise RangeError("planWalk: stopAt must be a frame number or { frame | distance | fraction }")

def compileWalkSegment(figure, curve, opts):
    """Compile a single continuous walk segment with pre-step weight shift, corner slowdown, and mirror stop settle."""
    segStart, segEnd, pace, stride, cruise, fps, lift, pad, settleSeconds, profile, leadScale, exactPath = fields(opts,
        segStart=undefined, segEnd=None, pace=undefined, stride=undefined, cruise=undefined, fps=undefined,
        lift=undefined, pad=undefined, settleSeconds=undefined, profile=undefined, leadScale=1, exactPath=False)
    d = figure.dims
    L = curve.totalLen
    effPace = walkMannerPace(pace, profile)
    naturalBase = planGait(Obj(height=d.height, pace=effPace))
    vNominal = clamp(naturalBase.speed, 0.35, 2.0)
    speedProf = buildWalkSpeedProfile(curve, vNominal, d.scale)

    leadSecNom = clamp(div(0.28, profile.turnPaceScale) * clamp(L / 0.85, 0.55, 1) * leadScale, 0.16,
        0.34) if leadScale > 0 else 0
    tailSecNom = clamp(div(0.24, profile.turnPaceScale) * clamp(L / 0.85, 0.55, 1) * leadScale, 0.14,
        0.30) if leadScale > 0 else 0

    endFrame = segEnd
    leadFrames = undefined
    tailFrames = undefined
    if nil(endFrame):
        walkSec = speedProf.totalTime / max(0.2, 1 - cruise)
        leadFrames = iround(leadSecNom * fps)
        tailFrames = iround(tailSecNom * fps)
        endFrame = segStart + max(12, iround(walkSec * fps)) + leadFrames + tailFrames
    else:
        totalSpan = max(6, endFrame - segStart)
        leadFrac = 0 if not nil(stride) else 0.14
        tailFrac = 0 if not nil(stride) else 0.12
        leadFrames = min(iround(leadSecNom * fps), math.floor(leadFrac * totalSpan))
        tailFrames = min(iround(tailSecNom * fps), math.floor(tailFrac * totalSpan))

    walkStart = segStart + leadFrames
    walkEnd = max(walkStart + 4, endFrame - tailFrames)
    walkSpan = max(1e-6, walkEnd - walkStart)
    effSpeed = clamp(div(L * fps, walkSpan * (1 - cruise)), 0.3, 2.2)
    natural = planGait(Obj(height=d.height, pace=effSpeed))
    cadenceRatio = div(profile.cadenceScale, math.sqrt(profile.paceScale)) if truthy(profile.active) else 1
    minSteps = 3 if exactPath or not nil(stride) else max(3, math.ceil(L / max(0.25,
        natural.stepLength * profile.stepLengthScale * 1.08)) + 1)
    n = max(minSteps, iround(div(L, (1 - cruise) * stride * d.scale * profile.stepLengthScale)) + 1 if not nil(stride)
        else iround(div(walkSpan, fps) * (natural.cadence * cadenceRatio) / 60))
    if not exactPath and nil(stride) and speedProf.hasBend:
        # On curved walks, speedProf slows in the bend and moves faster on straight segments; ensure no single step exceeds reach.
        maxStep = 0.78 * d.scale
        while n < 48:
            sl = div(walkSpan, n)
            mg = stanceMargin(div(effSpeed, math.sqrt(d.scale))) if nil(pad) else pad
            worst = 0
            prevS = 0
            for k in range(n):
                f = clamp(walkStart + (k + 1 - mg) * sl, walkStart, walkEnd)
                curS = speedProf.arcOfTau(evalCosCruise((f - walkStart) / walkSpan, cruise))
                if k > 0:
                    worst = max(worst, curS - prevS)
                prevS = curS
            if worst <= maxStep:
                break
            n += 1
    slot = div(walkSpan, n)
    margin = stanceMargin(div(effSpeed, math.sqrt(d.scale))) if nil(pad) else pad
    steps = [Obj(foot=js_rem(k, 2), strike=walkStart + (k + 1 - margin) * slot, off=math.inf if k >= n - 2
        else walkStart + (k + 2 + margin) * slot, final=k >= n - 2) for k in range(n)]

    def bodyAt(frame, out=undefined, *_):
        f = clamp(frame, walkStart, walkEnd)
        tau = evalCosCruise((f - walkStart) / walkSpan, cruise)
        out.s = L * tau if exactPath else speedProf.arcOfTau(tau)
        return assign(out, curve.sample(out.s))
    def placeAt(s, foot, out, *_):
        c = curve.sample(s)
        side = 1 if foot else -1
        out.x = c.x + side * d.stance * math.cos(c.yaw)
        out.y = c.y
        out.z = c.z - side * d.stance * math.sin(c.yaw)
        out.yaw = c.yaw + side * 0.08
        return out
    gait = createWalkGait(merge(walkRig(figure), steps=steps, 
# First lift starts after the pre-step pelvis weight shift completes over the standing foot.
start=[walkStart + 0.30 * slot, walkStart + (1 + margin)
    * slot], bodyAt=bodyAt, placeAt=placeAt, length=L, t0=walkStart, t1=walkEnd, cycle=2 * slot, clearance=0.2 * lift * profile.liftScale * d.scale))
    gait.settle(max(2, iround(max(0.12, settleSeconds) * fps)))

    firstFoot = steps[0].foot
    standSide0 = 1 if truthy(1 - firstFoot) else -1
    strike0 = steps[0].strike
    tPeakStart = walkStart + 0.26 * slot
    prevFinal = js_at(steps, max(0, n - 2))
    lastFinal = js_at(steps, n - 1)
    standSideEnd = 1 if prevFinal.foot else -1
    tPrevStrike = prevFinal.strike
    tStopPeak = 0.5 * (tPrevStrike + lastFinal.strike)

    poseOpts = Obj(speed=effSpeed, fps=fps, armSwing=profile.armSwing, trunkBias=profile.trunkPitchBias,
        profile=profile, segStart=segStart, segEnd=endFrame, walkStart=walkStart, walkEnd=walkEnd,
        standSide0=standSide0 if leadScale > 0 else 0, tPeakStart=tPeakStart if leadScale > 0 else None,
        strike0=strike0 if leadScale > 0 else None, standSideEnd=standSideEnd if leadScale > 0 else 0,
        tPrevStrike=tPrevStrike if leadScale > 0 else None, tStopPeak=tStopPeak if leadScale > 0 else None,
        exactPath=exactPath)

    def fn(st, k):
        hold = gait.holds[st.foot][(i32(k) >> 1) + 1]
        return Obj(pos=[hold.x, hold.y, hold.z], yaw=hold.yaw, foot=st.foot)
    return Obj(kind="walk", startFrame=segStart, endFrame=endFrame, walkStart=walkStart, walkEnd=walkEnd, slot=slot,
        steps=steps, gait=gait, curve=curve, speedProf=speedProf, pose=lambda frame=undefined, *_: poseWalk(figure,
        gait, clamp(frame, segStart, endFrame), poseOpts), footholds=map_with(steps, fn),
        windows=[[walkStart + (k + margin if k else 0.30) * slot, st.strike] for k, st in enumerate(steps)])

def planWalk(figure, opts, *_):
    """Plans a world-pinned walk along arbitrary stage waypoints with Perry 4-rocker footsteps,
    real pre-step lateral weight shift, smooth curvature-slowed corners, automatic step-turning
    via `planTurnInPlace()` for sharp angles (> 100 deg) or large end-yaw turns, optional individual
    character `manner: { seed, age, energy }`, and optional clean early `stopAt`.
    Omit `endFrame` to walk at `pace` ('slow', 'usual', 'medium', 'fast' or m/s).
    """
    waypoints, startFrame, lastFrame, pace, startYaw, endYaw, stride, cruise, fps, lift, pad, settleSeconds, manner, stopAt, autoTurn, leadScale, exactPath = fields(opts,
        waypoints=undefined, startFrame=undefined, endFrame=None, pace="usual", startYaw=None, endYaw=None, stride=None,
        cruise=0.3, fps=60, lift=0.075, pad=None, settleSeconds=0, manner=None, stopAt=None, autoTurn=True, leadScale=1,
        exactPath=False)
    if not is_finite(settleSeconds) or settleSeconds < 0:
        raise RangeError("Invalid settling time")
    if not is_finite(lift) or lift < 0 or not nil(pad) and (not is_finite(pad) or number(pad) < 0
            or number(pad) >= 0.5):
        raise RangeError("Expected nonnegative foot lift and stance padding in [0, 0.5)")
    useAutoTurn = False if exactPath else autoTurn
    effLeadScale = 0 if exactPath else leadScale
    profile = resolveWalkManner(manner)
    stopSpec = parseStopAt(stopAt, startFrame)
    subPaths = splitSharpWalkWaypoints(waypoints) if useAutoTurn else [waypoints]

    # Build initial sub-curves and decide where turn-in-place segments are required.
    def makeCurve(wp, sy, ey):
        return buildExactWalkCurve(wp, sy, ey) if exactPath else buildWalkCurve(wp, sy, ey)
    rawCurves = [makeCurve(wp, None, None) for wp in subPaths]
    blueprint = []

    if not nil(startYaw):
        d0 = wrapAngle(rawCurves[0].startYaw - startYaw)
        if useAutoTurn and abs(d0) > WALK_END_TURN_RAD:
            p0 = rawCurves[0].sample(0)
            blueprint.append(Obj(kind="turn", pos=[p0.x, p0.y, p0.z], fromYaw=startYaw, toYaw=rawCurves[0].startYaw))
        elif abs(d0) > 1e-6:
            rawCurves[0] = makeCurve(subPaths[0], startYaw, None)

    for i in range(len(rawCurves)):
        c = rawCurves[i]
        appendEndTurn = None
        if i == len(rawCurves) - 1 and not nil(endYaw):
            dEnd = wrapAngle(endYaw - c.endYaw)
            if useAutoTurn and abs(dEnd) > WALK_END_TURN_RAD:
                pEnd = c.sample(c.totalLen)
                appendEndTurn = Obj(kind="turn", pos=[pEnd.x, pEnd.y, pEnd.z], fromYaw=c.endYaw, toYaw=endYaw)
            elif abs(dEnd) > 1e-6:
                c = makeCurve(subPaths[i], startYaw if i == 0 and not len(blueprint) else None, endYaw)
        blueprint.append(Obj(kind="walk", curve=c))
        if i < len(rawCurves) - 1:
            next_ = js_at(rawCurves, i + 1)
            pJoin = c.sample(c.totalLen)
            delta = wrapAngle(next_.startYaw - c.endYaw)
            if abs(delta) > 2 * WALK_DEG:
                blueprint.append(Obj(kind="turn", pos=[pJoin.x, pJoin.y, pJoin.z], fromYaw=c.endYaw,
                    toYaw=next_.startYaw))
        if appendEndTurn:
            blueprint.append(appendEndTurn)

    # Estimate natural segment spans for `stopAt` truncation and explicit `endFrame` scaling.
    def estimateTurnFrames(item):
        delta = wrapAngle(item.toYaw - item.fromYaw)
        basePose = figure.restPose(Obj(x=item.pos[0], y=item.pos[1], z=item.pos[2], yaw=item.fromYaw))
        tp = _foot_steps.planTurnInPlace(figure, basePose, delta, Obj(pace=profile.turnPaceScale))
        return max(6, iround(tp.duration * fps))

    activeBlueprint = blueprint
    stoppedEarly = False

    if stopSpec:
        totalPathLen = fold(blueprint, lambda acc, it: acc + (it.curve.totalLen if it.kind == "walk" else 0), 0)
        if stopSpec.kind == "distance" or stopSpec.kind == "fraction":
            wantDist = stopSpec.value * totalPathLen if stopSpec.kind == "fraction" else stopSpec.value
            if wantDist < totalPathLen - 1e-4:
                seen = 0
                nextBp = []
                for it in blueprint:
                    if it.kind == "turn":
                        if seen < wantDist:
                            nextBp.append(it)
                        continue
                    if seen + it.curve.totalLen <= wantDist + 1e-4:
                        nextBp.append(it)
                        seen += it.curve.totalLen
                    else:
                        rem = max(0.35 * figure.dims.scale, wantDist - seen)
                        nextBp.append(Obj(kind="walk", curve=it.curve.truncate(rem)))
                        stoppedEarly = True
                        break
                if len(nextBp):
                    activeBlueprint = nextBp
        else:
            # Frame-based early stop: end cleanly on a whole step near `stopSpec.value`.
            cursor_2 = startFrame
            nextBp = []
            for it in blueprint:
                if it.kind == "turn":
                    tFrames = estimateTurnFrames(it)
                    if stopSpec.value <= cursor_2 + 0.5 * tFrames and len(nextBp) > 0:
                        stoppedEarly = True
                        break
                    nextBp.append(it)
                    cursor_2 += tFrames
                else:
                    probeSeg = compileWalkSegment(figure, it.curve, Obj(segStart=cursor_2, segEnd=None, pace=pace,
                        stride=stride, cruise=cruise, fps=fps, lift=lift, pad=pad, settleSeconds=settleSeconds,
                        profile=profile))
                    if stopSpec.value >= probeSeg.endFrame - 0.35 * probeSeg.slot:
                        nextBp.append(it)
                        cursor_2 = probeSeg.endFrame
                    else:
                        # Find whole step count `m >= 2` whose completed walk ends closest to `stopSpec.value`.
                        leadTail = probeSeg.walkStart - probeSeg.startFrame + (probeSeg.endFrame - probeSeg.walkEnd)
                        availWalk = max(2 * probeSeg.slot, stopSpec.value - cursor_2 - leadTail)
                        targetSteps = clamp(iround(div(availWalk, probeSeg.slot)), 2, max(2,
                            length(probeSeg.steps) - 1))
                        frac = clamp(div(targetSteps, length(probeSeg.steps)), 0.20, 0.92)
                        sStop = max(0.55 * figure.dims.scale, probeSeg.speedProf.arcOfTau(frac))
                        nextBp.append(Obj(kind="walk", curve=it.curve.truncate(min(it.curve.totalLen, sStop))))
                        stoppedEarly = True
                        break
            if len(nextBp):
                activeBlueprint = nextBp

    # Compute proportional frame budgets when explicit `endFrame` is given (and not stopped early).
    segEndBudgets = None
    if not nil(lastFrame) and not stoppedEarly:
        if len(activeBlueprint) == 1 and activeBlueprint[0].kind == "walk":
            segEndBudgets = [lastFrame]
        else:
            def fn(it):
                if it.kind == "turn":
                    return estimateTurnFrames(it)
                p = compileWalkSegment(figure, it.curve, Obj(segStart=0, segEnd=None, pace=pace, stride=stride,
                    cruise=cruise, fps=fps, lift=lift, pad=pad, settleSeconds=settleSeconds, profile=profile))
                return max(12, p.endFrame)
            natFrames = [fn(v) for v in activeBlueprint]
            sumNat = fold(natFrames, lambda a, b: a + b, 0) or 1
            totalSpan = max(12, lastFrame - startFrame)
            segEndBudgets = []
            acc = startFrame
            for i in range(len(natFrames)):
                acc = lastFrame if i == len(natFrames) - 1 else acc + max(6, iround(natFrames[i] / sumNat * totalSpan))
                segEndBudgets.append(acc)

    # Compile all walk and turn-in-place segments in order.
    segments = []
    cursor = startFrame
    lastEndPose = None

    for i in range(len(activeBlueprint)):
        it = activeBlueprint[i]
        budgetEnd = js_at(segEndBudgets, i) if truthy(segEndBudgets) else None
        if it.kind == "walk":
            seg = compileWalkSegment(figure, it.curve, Obj(segStart=cursor, segEnd=budgetEnd, pace=pace, stride=stride,
                cruise=cruise, fps=fps, lift=lift, pad=pad, settleSeconds=settleSeconds, profile=profile,
                leadScale=effLeadScale, exactPath=exactPath))
            segments.append(seg)
            cursor = seg.endFrame
            lastEndPose = seg.pose(seg.endFrame)
        else:
            delta = wrapAngle(it.toYaw - it.fromYaw)
            basePose = clonePose(lastEndPose) if lastEndPose else figure.restPose(Obj(x=it.pos[0], y=it.pos[1],
                z=it.pos[2], yaw=it.fromYaw))
            turnPace = profile.turnPaceScale
            tp = _foot_steps.planTurnInPlace(figure, basePose, delta, Obj(pace=turnPace))
            if not nil(budgetEnd):
                availSec = max(0.6, div(budgetEnd - cursor, fps))
                scalePace = clamp(tp.duration / availSec, 0.5, 1.55)
                if abs(scalePace - 1) > 0.05:
                    turnPace = profile.turnPaceScale * scalePace
                    tp = _foot_steps.planTurnInPlace(figure, basePose, delta, Obj(pace=turnPace))
            segStart = cursor
            segEnd = budgetEnd if not nil(budgetEnd) else segStart + max(6, iround(tp.duration * fps))
            segSpan = max(1e-6, segEnd - segStart)
            dur = tp.duration
            def pose_2(frame=undefined, *_, segStart=segStart, segSpan=segSpan, tp=tp, dur=dur):
                u = clamp((frame - segStart) / segSpan, 0, 1)
                return clonePose(tp.pose(u * dur))
            seg = Obj(kind="turn", startFrame=segStart, endFrame=segEnd, turnPlan=tp, pose=pose_2,
                footholds=[Obj(pos=[st.x, basePose.root.y if truthy(basePose.root.y) else 0, st.z], yaw=st.yaw,
                foot=st.foot) for st in tp.steps], windows=[[segStart + st.at / max(1e-6, dur) * segSpan,
                segStart + (st.at + st.take) / max(1e-6, dur) * segSpan] for st in tp.steps])
            segments.append(seg)
            cursor = segEnd
            lastEndPose = seg.pose(segEnd)

    endFrame = cursor
    def rawPose(frame, *_):
        f = clamp(frame, startFrame, endFrame)
        for i in range(len(segments)):
            seg = segments[i]
            if f <= seg.endFrame or i == len(segments) - 1:
                return seg.pose(f)
        return segments[len(segments) - 1].pose(endFrame)

    firstWalkSeg = next((s for s in segments if s.kind == "walk"), undefined) or js_at(segments, 0)
    smoothClear = planSmoothHandClearance(figure, rawPose, startFrame, endFrame,
        Obj(step=2) if exactPath else Obj(step=2, gap=0.017, ramp=0.008)) if figure.garments else None
    def fn_2(frame=undefined, *_):
        f = clamp(frame, startFrame, endFrame)
        if exactPath and firstWalkSeg.gait:
            u = clamp(firstWalkSeg.gait.pelvisAt(f).env / 0.065, 0, 1)
            return smoothClear.apply(rawPose(f), f, u * u * (3 - 2 * u))
        return smoothClear.apply(rawPose(f), f, 1)
    pose = fn_2 if smoothClear else rawPose
    footholds = flat([s.footholds for s in segments])
    windows = flat([s.windows for s in segments])

    return Obj(pose=pose, gait=default(firstWalkSeg.gait, None), footholds=footholds, windows=windows,
        startFrame=startFrame, endFrame=endFrame, startPose=lambda *_: pose(startFrame),
        endPose=lambda *_: pose(endFrame), curve=js_at(rawCurves, 0) if nil(firstWalkSeg.curve) else firstWalkSeg.curve,
        manner=profile, segments=[Obj(kind=it.kind, startFrame=it.startFrame, endFrame=it.endFrame) for it in segments],
        stoppedEarly=stoppedEarly)

def walkRig(figure):
    """Leg and shoe geometry of a figure for `createWalkGait`."""
    d = figure.dims
    s = d.scale
    return Obj(leg=Obj(thigh=RIG.thigh * s, shin=RIG.shin * s, hipX=RIG.hipX * s, stance=d.stance, rest=d.hipRest,
        peak=0.948 * s, scale=s), foot=Obj(ankle=d.ankle, heel=RIG.heel * s, ball=RIG.ball * s, toeTip=0.073 * s))

def poseWalk(figure, gait, t, opts):
    """Whole-body walking pose around `createWalkGait`: real weight shift, corner yaw cascade & bank, natural arm pronation/supination, coat lag."""
    speed, fps, armSwing, trunkBias, profile, segStart, segEnd, walkStart, walkEnd, standSide0, tPeakStart, strike0, standSideEnd, tPrevStrike, tStopPeak, exactPath = fields(opts,
        speed=undefined, fps=undefined, armSwing=0.18, trunkBias=0, profile=DEFAULT_WALK_MANNER, segStart=None,
        segEnd=None, walkStart=None, walkEnd=None, standSide0=1, tPeakStart=None, strike0=None, standSideEnd=1,
        tPrevStrike=None, tStopPeak=None, exactPath=False)
    d = figure.dims
    p = gait.pelvisAt(t)
    env, height = p.env, p.height
    r = Obj(x=p.x, y=p.y, z=p.z, yaw=p.yaw)
    g = evalGaitPose(p.phase, speed, d.scale, Obj(worldAdvance=False))

    # Pre-step lateral weight shift over the standing foot & mirror settle at stop.
    gaitSway = p.sway * profile.swayScale
    sway = gaitSway
    if not nil(segStart) and not nil(segEnd) and not nil(tPeakStart) and not nil(strike0) and not nil(tPrevStrike) and not nil(tStopPeak):
        steadyPeak = 0.018 * d.scale * profile.swayScale
        firstPeak = min(0.027 * d.scale, max(steadyPeak * 1.18, 0.022 * d.scale * profile.swayScale))
        stopPeak = min(0.025 * d.scale, max(steadyPeak * 1.06, 0.020 * d.scale * profile.swayScale))
        if t <= number(strike0):
            up = _smooth5((t - segStart) / max(1e-6, tPeakStart - segStart))
            blendOut = _smooth5((t - tPeakStart) / max(1e-6, strike0 - tPeakStart))
            sway = standSide0 * firstPeak * up * (1 - blendOut) + gaitSway * blendOut
        elif t >= number(tPrevStrike):
            blendIn = _smooth5((t - tPrevStrike) / max(1e-6, tStopPeak - tPrevStrike))
            down = 1 - _smooth5((t - tStopPeak) / max(1e-6, segEnd - tStopPeak))
            sway = gaitSway * (1 - blendIn) + standSideEnd * stopPeak * blendIn * down

    # Curved-corner cephalocaudal yaw cascade (head -> shoulders -> pelvis) & subtle inward trunk bank.
    w0 = default(default(walkStart, segStart), t)
    w1 = default(default(walkEnd, segEnd), t)
    chestLeadYaw = 0
    headLeadYaw = 0
    bankRoll = 0
    if not exactPath and w1 > w0 + 1e-3:
        turnFade = _smooth5((t - segStart) / max(1, 0.28 * fps)) * _smooth5((segEnd - t) / max(1,
            0.28 * fps)) if not nil(segStart) and not nil(segEnd) else env
        yawChestAhead = gait.bodyAt(clamp(t + WALK_CHEST_LEAD_S * fps, w0, w1)).yaw
        yawHeadAhead = gait.bodyAt(clamp(t + WALK_HEAD_LEAD_S * fps, w0, w1)).yaw
        chestLeadYaw = clamp(wrapAngle(yawChestAhead - r.yaw), -16 * WALK_DEG, 16 * WALK_DEG) * turnFade
        headLeadYaw = clamp(wrapAngle(yawHeadAhead - r.yaw) - chestLeadYaw, -26 * WALK_DEG, 26 * WALK_DEG) * turnFade

        dtBank = 0.08 * fps
        yawPrev = gait.bodyAt(clamp(t - dtBank, w0, w1)).yaw
        yawNext = gait.bodyAt(clamp(t + dtBank, w0, w1)).yaw
        yawRate = wrapAngle(yawNext - yawPrev) / (2 * 0.08)
        bankRoll = -clamp(yawRate / 1.35, -1, 1) * WALK_BANK_MAX * env

    pelvisTurn = p.turn * profile.pelvisTurnScale
    pelvisList = p.list * profile.swayScale
    thoraxGaitYaw = g.thoraxYaw * profile.thoraxScale * env
    spineYaw = thoraxGaitYaw - pelvisTurn + chestLeadYaw
    spinePitch = (g.trunkPitch + trunkBias) * env
    spineRoll = -pelvisList * 0.55 + bankRoll
    headYaw = -thoraxGaitYaw * 0.4 + headLeadYaw
    headPitch = (-0.015 + profile.headPitchBias) * env
    headRoll = profile.headRollBias * env - bankRoll * 0.35

    # Anchor arms to the live chest frame and pelvis lateral shift so shoulders & trunk stay clear on corners.
    chestYaw = r.yaw + pelvisTurn + spineYaw
    base = figure.restPose(r)
    rCs = math.cos(r.yaw)
    rSn = math.sin(r.yaw)
    cCs = math.cos(chestYaw)
    cSn = math.sin(chestYaw)
    shoulderLat = sway - math.sin(bankRoll) * 0.24 * d.scale
    shOffX = shoulderLat * rCs
    shOffZ = -shoulderLat * rSn
    bankClear = 0.014 * div(abs(bankRoll), WALK_BANK_MAX)

    if figure.garments:
        restAtChest = figure.restPose(Obj(x=r.x, y=r.y, z=r.z, yaw=chestYaw))
        for i in range(2):
            side = 1 if i else -1
            asym = 1 + (-1 if i else 1) * profile.armAsymmetry
            armPhi = p.phase + (0.5 if i else 0) - 0.06
            swingWave = -math.cos(tau * armPhi)
            swingVel = math.sin(tau * armPhi)
            swing = math.sin(g.leftShoulderPitch if i else g.rightShoulderPitch) * armSwing * asym * 2.2 * d.scale * env
            flex = math.sin(g.leftElbowFlex if i else g.rightElbowFlex)
            ly = height - d.hipRest + (0.025 + profile.elbowCarry * 0.35) * d.scale * env * flex + div(swing * swing,
                1.05 * d.scale)
            latClear = (0.012 + bankClear) * d.scale * env
            shLiftY = max(0, side * math.sin(bankRoll) * 0.16 * d.scale)
            h = restAtChest.hands[i]
            h.pos[0] += shOffX + side * latClear * cCs + swing * cSn
            h.pos[1] += ly + shLiftY
            h.pos[2] += shOffZ - side * latClear * cSn + swing * cCs
            h.swivel += (-0.04 + 0.05 * swingWave) * env
            h.roll += (-0.06 + profile.forearmRollRange * (0.78 * swingWave + 0.22 * swingVel)) * env
            if env > 1e-6:
                plain = resolveHandShape(h.shape)
                h.shape = merge(plain, wristPitch=(plain.wristPitch or 0) + (-profile.wristLag * swingVel + 0.03
                    * swingWave) * env, wristYaw=(plain.wristYaw or 0) - 0.04 * swingWave * env)
            base.hands[i] = h
    else:
        chestFrame = Obj(x=r.x + shOffX, y=r.y, z=r.z + shOffZ, yaw=chestYaw)
        for i in range(2):
            side = 1 if i else -1
            asym = 1 + (-1 if i else 1) * profile.armAsymmetry
            armPhi = p.phase + (0.5 if i else 0) - 0.06
            swingWave = -math.cos(tau * armPhi)
            swingVel = math.sin(tau * armPhi)
            swing = math.sin(g.leftShoulderPitch if i else g.rightShoulderPitch) * armSwing * asym * 2.2 * d.scale * env
            flex = math.sin(g.leftElbowFlex if i else g.rightElbowFlex)
            latClear = (0.006 + bankClear) * d.scale * env
            shLiftY = max(0, side * math.sin(bankRoll) * 0.16 * d.scale)
            base.hands[i].pos = rootPoint(chestFrame, side * (0.206 * figure.build * d.scale + latClear),
                height - 0.246 * d.scale + (0.025 + profile.elbowCarry * 0.35) * d.scale * env * flex + div(swing
                * swing, 1.05 * d.scale) + shLiftY, 0.052 * d.scale + swing)
            base.hands[i].swivel += (-0.08 + 0.05 * swingWave) * env
            base.hands[i].roll = -1.32 + profile.forearmRollRange * (0.78 * swingWave + 0.22 * swingVel) * env
            if env > 1e-6:
                plain = resolveHandShape(base.hands[i].shape)
                base.hands[i].shape = merge(plain, wristPitch=(plain.wristPitch or 0) + (-profile.wristLag * swingVel
                    + 0.03 * swingWave) * env, wristYaw=(plain.wristYaw or 0) - 0.04 * swingWave * env)
    tMinF = default(segStart, 0)
    tMaxF = default(segEnd, math.inf)
    def fn(tSec=undefined, out=undefined, *_):
        tf = clamp(tSec * fps, tMinF, tMaxF)
        bp = gait.pelvisAt(tf)
        sw = bp.sway * profile.swayScale
        yaw = bp.yaw
        cs = math.cos(yaw)
        sn = math.sin(yaw)
        o = out or Obj(x=0, y=0, z=0, yaw=0)
        o.x = bp.x + sw * cs
        o.y = bp.y + bp.height
        o.z = bp.z - sw * sn
        o.yaw = yaw + bp.turn * profile.pelvisTurnScale
        if truthy(o.pos):
            put(o.pos, 0, o.x)
            put(o.pos, 1, o.y)
            put(o.pos, 2, o.z)
        return o
    garmentLag = clothSwingForFigure(figure, fn, div(t, fps), Obj(dt=div(1, fps)))
    return merge(base, feet=[gait.footAt(0, t), gait.footAt(1, t)], hips=Obj(dx=sway, dy=height, dz=0,
        pitch=g.pelvisPitch * env, yaw=pelvisTurn, roll=pelvisList), spine=Obj(pitch=spinePitch, yaw=spineYaw,
        roll=spineRoll), head=Obj(pitch=headPitch, yaw=headYaw, roll=headRoll),
        spineDistribution=distributeSpine(spinePitch, spineYaw, spineRoll, Obj(gazeStabilize=0.72)),
        garmentLag=garmentLag)

def applyWalk(figure, plan, frame, *_):
    return figure.applyPose(plan.pose(frame))

def applyWalkCurve(figure=undefined, planOrOpts=undefined, frame=undefined, *_):
    """Convenience alias accepting either a precomputed `planWalk` plan or raw walk-curve options."""
    plan = planOrOpts if callable(get(planOrOpts, "pose")) else planWalk(figure, planOrOpts)
    return figure.applyPose(plan.pose(frame))

def poseTurnWalkTurnRaw(figure, config, t):
    """Cephalocaudal Turn-Walk-Turn pose evaluator powered by `evalTurnWalkTurn` + `evalGaitPose`
    (`createWalkGait` for the walk, `0.000 mm` planted foot slip, 180 ms head lead, 100 ms thorax lead,
    `<= 0.095 * scale` lateral sidestep cap, and coat-tail follow-through).
    """
    d = figure.dims
    cfg = merge(Obj(scale=d.scale, pelvisHeight=div(d.hipRest, d.scale), stanceHalfWidth=div(d.stance, d.scale),
        hipHalfWidth=RIG.hipX, ankleHeight=RIG.ankleY, thighLen=RIG.thigh, shankLen=RIG.shin), config)
    twt = evalTurnWalkTurn(t, cfg)
    pathCfg = merge(cfg, pelvisOnly=True)
    floorY = default(cfg.floorY, 0)
    r = Obj(x=twt.pelvisPos[0], y=floorY, z=twt.pelvisPos[2], yaw=twt.pelvisYaw)
    base = figure.restPose(r)

    # Dynamic pendulum cloth swing from analytical turn-walk-turn pelvis trajectory.
    def fn(tauSec=undefined, scratch=undefined, *_):
        s = evalTurnWalkTurn(tauSec, pathCfg)
        yaw = s.pelvisYaw
        cs = math.cos(yaw)
        sn = math.sin(yaw)
        sw = s.pelvisSway or 0
        x = s.pelvisPos[0] + sw * cs
        y = s.pelvisPos[1]
        z = s.pelvisPos[2] - sw * sn
        wyaw = yaw + (s.pelvisTurn or 0)
        if scratch:
            scratch.x = x
            scratch.y = y
            scratch.z = z
            scratch.yaw = wyaw
            if truthy(scratch.pos):
                put(scratch.pos, 0, x)
                put(scratch.pos, 1, y)
                put(scratch.pos, 2, z)
            return scratch
        return Obj(x=x, y=y, z=z, yaw=wyaw, pos=[x, y, z])
    garmentLag = clothSwingForFigure(figure, fn, t, Obj(dt=1 / 60))

    # feet[0] = rightFoot (-X_local); feet[1] = leftFoot (+X_local).
    feet = [Obj(pos=slice_of(f.pos), yaw=f.yaw, pitch=f.pitch, toeBend=f.toeBend, rocker=f.rocker, planted=get(f,
        "isStance")) for f in [twt.rightFoot, twt.leftFoot]]
    hipDy = twt.pelvisPos[1] - floorY

    # Contralateral arm swing. On one-piece figures hang from the live chest-aligned frame so pivot
    # turns carry the arms round the coat; on panels figures stay bit-identical to before.
    env = twt.walkEnvelope
    speed = default(cfg.walkSpeed, 1.25)
    gait = evalGaitPose(twt.gaitPhase, speed, d.scale, Obj(worldAdvance=False))
    if figure.garments:
        chestFrame = Obj(x=r.x, y=r.y, z=r.z, yaw=r.yaw + twt.relThoraxYaw)
        restAtChest = figure.restPose(chestFrame)
        rCs = math.cos(r.yaw)
        rSn = math.sin(r.yaw)
        cCs = math.cos(chestFrame.yaw)
        cSn = math.sin(chestFrame.yaw)
        for i in range(2):
            swingZ = math.sin(gait.leftShoulderPitch if i else gait.rightShoulderPitch) * 0.4 * d.scale * env
            ly = hipDy - d.hipRest + 0.028 * env * d.scale + div(swingZ * swingZ, 1.05 * d.scale)
            h = restAtChest.hands[i]
            h.pos[0] += twt.pelvisSway * rCs + swingZ * cSn
            h.pos[1] += ly
            h.pos[2] += -twt.pelvisSway * rSn + swingZ * cCs
            h.swivel += 0.04 * env
            base.hands[i] = h
    else:
        for i in range(2):
            side = 1 if i else -1
            swingZ = math.sin(gait.leftShoulderPitch if i else gait.rightShoulderPitch) * 0.4 * d.scale * env
            base.hands[i].pos = rootPoint(r, side * (0.202 + 0.004 * env) * figure.build * d.scale,
                hipDy - (0.256 - 0.028 * env) * d.scale + div(swingZ * swingZ, 1.05 * d.scale),
                (0.048 + 0.004 * env) * d.scale + swingZ)
            base.hands[i].swivel -= 0.10 * env
    spineYaw = twt.relThoraxYaw + gait.thoraxYaw * env - twt.pelvisTurn
    spinePitch = twt.spine.lumbar.pitch + twt.spine.thoracic.pitch

    return merge(base, hips=Obj(dx=twt.pelvisSway, dy=hipDy, dz=0, pitch=gait.pelvisPitch * env, yaw=twt.pelvisTurn,
        roll=twt.pelvisList), spine=Obj(pitch=spinePitch, yaw=spineYaw, roll=-twt.pelvisList * 0.55), head=Obj(pitch=0,
        yaw=twt.relHeadYaw - (spineYaw - twt.relThoraxYaw) * 0.4, roll=0), spineDistribution=twt.spine,
        garmentLag=garmentLag, feet=feet, turnWalkTurn=twt)

def poseTurnWalkTurn(figure, config, t, *_):
    raw = poseTurnWalkTurnRaw(figure, config, t)
    if not figure.garments:
        return raw
    tEnd = default(raw.turnWalkTurn.timings.t3, 0) + 0.5
    return cachedTurnWalkClearance(figure, config, lambda tau=undefined, *_: poseTurnWalkTurnRaw(figure, config, tau),
        raw, t, tEnd)

def planTurnWalkTurn(figure, config, opts=undefined, *_):
    opts = default(opts, Obj())
    fps = opts.fps
    if fps is undefined:
        fps = 60
    sample = evalTurnWalkTurn(default(config.tStart, 0), config)
    if not figure.garments:
        return Obj(pose=lambda frame=undefined, *_: poseTurnWalkTurnRaw(figure, config, div(frame, fps)),
            poseAtTime=lambda t, *_: poseTurnWalkTurnRaw(figure, config, t), timings=sample.timings)
    tEnd = default(sample.timings.t3, 0) + 0.5
    smoothClear = planSmoothHandClearance(figure, lambda t=undefined, *_: poseTurnWalkTurnRaw(figure, config, t), 0,
        tEnd, Obj(step=div(2, fps), gap=-0.002))
    def poseAtTime(t, *_):
        return smoothClear.apply(poseTurnWalkTurnRaw(figure, config, t), t)
    return Obj(pose=lambda frame=undefined, *_: poseAtTime(div(frame, fps)), poseAtTime=poseAtTime,
        timings=sample.timings)

def applyTurnWalkTurn(figure=undefined, config=undefined, t=undefined, *_):
    return figure.applyPose(poseTurnWalkTurn(figure, config, t))

def planStairClimb(figure, opts, *_):
    """Tread-locked stair ascent or descent. Each tread holds one pinned foot with zero slide.
    Omit `endFrame` to climb at a self-paced rate.
    """
    base, yaw, rise, run, steps, startFrame, lastFrame, ascending, fps = fields(opts, base=undefined, yaw=undefined,
        rise=undefined, run=undefined, steps=undefined, startFrame=undefined, endFrame=None, ascending=True, fps=60)
    endFrame = startFrame + motionDuration("planStairClimb", Obj(steps=steps),
        Obj(fps=fps)).frames if nil(lastFrame) else lastFrame
    d = figure.dims
    sn = math.sin(yaw)
    cs = math.cos(yaw)
    face = yaw if ascending else yaw + pi

    def spot(tread, foot=undefined, *_):
        dist = -0.42 * run if tread <= 0 else (tread - 0.5) * run
        side = (1 if foot else -1) * (1 if ascending else -1)
        return Obj(pos=[base[0] + sn * dist + side * d.stance * cs, base[1] + max(0, tread) * rise,
            base[2] + cs * dist - side * d.stance * sn], yaw=face, foot=foot)

    def place(f=undefined, *_):
        return Obj(x=f.pos[0], y=f.pos[1], z=f.pos[2], yaw=f.yaw)
    treads = []
    for k in irange(1, steps, last=True):
        treads.append(k if ascending else steps - k)
    treads.append(steps if ascending else 0)
    footholds = [spot(t, js_rem(k, 2)) for k, t in enumerate(treads)]
    startTread = 0 if ascending else steps
    from_ = -0.42 * run if ascending else (steps - 0.5) * run
    to = (steps - 0.5) * run if ascending else -0.42 * run
    def groundY(dist):
        t = div(dist, run) + 0.5
        x = t / 0.06
        return base[1] + rise * 0.06 * (x if x > 20 else math.log1p(math.exp(x)))

    n = len(footholds)
    slot = div(endFrame - startFrame, n)
    pad = 0.16
    span = max(1e-6, endFrame - startFrame)
    def bodyAt(frame, out=undefined, *_):
        dist = lerp(from_, to, evalCosCruise((clamp(frame, startFrame, endFrame) - startFrame) / span, 0.16))
        out.s = abs(dist - from_)
        out.x = base[0] + sn * dist
        out.y = min(base[1] + steps * rise, groundY(dist))
        out.z = base[2] + cs * dist
        out.yaw = face
        return out
    rig = walkRig(figure)
    src = rig.leg
    rest, scale = src.rest, src.scale
    # Pelvis height over the stair line, one value per contact: as high as the legs allow with a knee
    # of 12 deg. That is the support leg going up and the lead leg, on its forefoot, going down.
    # Descent also rides high over mid-stance.
    straight = math.sqrt(RIG.thigh ** 2 + RIG.shin ** 2 + 2 * RIG.thigh * RIG.shin * math.cos(12 * pi / 180)) * scale
    lateral = (d.stance - rig.leg.hipX) * 1.2
    def reachOver(f, pitch, frame):
        b = bodyAt(frame, Obj())
        offset = ankleOffset(pitch, min(pitch, 0.6), rig.foot, [0, 0])
        along = (b.x - f.pos[0]) * math.sin(face) + (b.z - f.pos[2]) * math.cos(face) - offset[0]
        return f.pos[1] + offset[1] + math.sqrt(max(0, straight * straight - along * along - lateral * lateral)) - b.y
    knots = [Obj(at=startFrame + 0.2 * slot, y=rest)]
    for k in range(n - 1):
        contact = startFrame + (k + 1 - pad) * slot
        behind = js_at(footholds, k - 1) if k else spot(startTread, 1)
        knots.append(Obj(at=contact, y=min(rest + 0.01 * scale, reachOver(behind, 0, contact), reachOver(behind, 1.05,
            contact + 2 * pad * slot), reachOver(footholds[k], 0 if ascending else 0.35, contact),
            reachOver(footholds[k], 0, contact + pad * slot))))
    # The last lead leg still reaches while the body settles onto it. Full standing height comes only with
    # the second foot: until it is down, that leg trails and needs the room.
    for wait, below in [[0.5, 0.0203], [0.75, 0.0203], [1, 0.0102]]:
        at = startFrame + (n - 1 - pad + wait) * slot
        knots.append(Obj(at=at, y=min(rest - below * scale, reachOver(js_at(footholds, n - 2), 0, at))))
    knots.append(Obj(at=endFrame, y=rest))
    def heightAt(frame, *_):
        k = 0
        while k < len(knots) - 2 and frame >= knots[k + 1].at:
            k += 1
        q = clamp(div(frame - knots[k].at, knots[k + 1].at - knots[k].at))
        ride = 0 if ascending or k == 0 or k >= n - 1 else 0.03 * scale
        return lerp(knots[k].y, knots[k + 1].y, glide(0, 1, q)) + ride * math.sin(pi * q) ** 2
    plan = createWalkGait(merge(rig, steps=[Obj(foot=f.foot, strike=startFrame + (k + 1 - pad) * slot,
        off=math.inf if k >= n - 2 else startFrame + (k + 2 + pad) * slot, final=k >= n - 2) for k,
        f in enumerate(footholds)], start=[startFrame + 0.3 * slot, startFrame + (1 + pad) * slot],
        stand=[place(spot(startTread, i)) for i in [0, 1]], bodyAt=bodyAt, placeAt=lambda s, foot, out, *_: assign(out,
        place(spot(startTread, foot))), length=abs(to - from_), t0=startFrame, t1=endFrame, cycle=2 * slot,
        clearance=0.055 * scale, stairs=Obj(up=ascending, places=[place(v) for v in footholds], heightAt=heightAt)))
    plan.settle(max(2, iround(0.2 * fps)))
    def pose(frame=undefined, *_):
        return poseWalk(figure, plan, clamp(frame, startFrame, endFrame), Obj(speed=0.85, fps=fps, armSwing=0.13,
            trunkBias=0.14 if ascending else 0.02))
    return Obj(pose=pose, gait=plan, footholds=footholds, windows=[[startFrame + (k + pad if k else 0.3) * slot,
        startFrame + (k + 1 - pad) * slot] for k, _ in enumerate(footholds)], startFrame=startFrame, endFrame=endFrame,
        startPose=lambda *_: pose(startFrame), endPose=lambda *_: pose(endFrame))

def applyStairClimb(figure=undefined, plan=undefined, frame=undefined, *_):
    return figure.applyPose(plan.pose(frame))

# ── Seated Transfers: Schenkman 4-Phase Sit-to-Stand & Kralj Stand-to-Sit ───
def seatSpecOf(figure, chair, facingYaw=None, *_):
    """Extracts a stage-frame seat descriptor `{ x, y, z, yaw, floorY }` from a chair object."""
    stage = figure.root.parent
    anchor = chair.getObjectByName(f"{text(chair.name)}.seatAnchor") or chair
    chair.updateWorldMatrix(True, True)
    p = stagePointOf(stage, anchor)
    f = stagePointOf(stage, chair)
    ahead = chair.localToWorld(V(0, 0, 1))
    if stage:
        stage.worldToLocal(ahead)
    spec = Obj(x=p.x, y=p.y, z=p.z, yaw=math.atan2(ahead.x - f.x, ahead.z - f.z) if nil(facingYaw) else facingYaw,
        floorY=f.y)
    piece = chair
    placeIndex = 0
    o = chair.parent
    while o:
        places = get(get(o.userData, "anchors"), "places")
        if isinstance(places, list):
            idx = index_of(places, chair)
            if idx >= 0:
                piece = o
                placeIndex = idx
                break
        o = o.parent
    _seatRefs.set(spec, Obj(piece=piece, place=chair, placeIndex=placeIndex, orig=[spec.x, spec.y, spec.z, spec.yaw,
        spec.floorY]))
    return spec

_armPostureBuf = Obj()

def isRelaxedArm(figure):
    return default(figure.standingSwivel, -0.72) > -0.4

def sampleSmoothCurve(arr, u):
    """Evaluates Catmull-Rom / cubic Hermite interpolation on a uniform `[0, 1]` sample array
    with clamped slopes so transitions stay smooth and overshoot-free.
    """
    n = len(arr)
    if n == 1:
        return arr[0]
    f = clamp(u, 0, 1) * (n - 1)
    i = min(n - 2, math.floor(f))
    t = f - i
    p0 = js_at(arr, max(0, i - 1))
    p1 = arr[i]
    p2 = js_at(arr, i + 1)
    p3 = js_at(arr, min(n - 1, i + 2))
    m1 = 0 if i == 0 else 0.5 * (p2 - p0)
    m2 = 0 if i == n - 2 else 0.5 * (p3 - p1)
    t2 = t * t
    t3 = t2 * t
    return (2 * t3 - 3 * t2 + 1) * p1 + (t3 - 2 * t2 + t) * m1 + (-2 * t3 + 3 * t2) * p2 + (t3 - t2) * m2

def chooseActSwivel(figure, poses, hand, baseSwivel, opts=undefined):
    """Chooses ONE constant natural elbow swivel for an act from its probe poses so the arm stays
    outside the dressed body outline without jumping or flickering between frames.
    """
    outline, includeHand, swivels = fields(opts, outline=undefined, includeHand=True, swivels=None)
    relaxed = isRelaxedArm(figure)
    cands = swivels or ([baseSwivel, 0.0, 0.12, 0.24, 0.36, 0.48, 0.62, 0.78, 0.96, 1.15] if relaxed else [baseSwivel,
        -0.78, -0.62, -0.46, -0.28, -0.08, 0.14, 0.36, 0.58])
    s = figure.dims.scale
    saved = clonePose(figure.pose) if figure.pose else None
    bestSw = baseSwivel
    bestCost = math.inf

    def fn(*_):
        nonlocal bestCost, bestSw
        for ci in range(len(cands)):
            sw = cands[ci]
            worstD = 0
            badPosture = 0
            worstAbd = 0
            for pi in range(len(poses)):
                p = poses[pi]
                prevSw = p.hands[hand].swivel
                p.hands[hand].swivel = sw
                figure.applyPose(p)
                figure.root.updateMatrixWorld(True)
                if ci == 0:
                    outline.update(None, Obj(unpressed=True))
                elif len(poses) > 1:
                    outline.update(None, Obj(unpressed=True))
                d = armDepth(figure, hand, Obj(outline=outline, includeHand=includeHand, from06=False, skipUpdate=True))
                if d > worstD:
                    worstD = d
                readArmPosture(figure, hand, _armPostureBuf)
                if _armPostureBuf.abduction > worstAbd:
                    worstAbd = _armPostureBuf.abduction
                if _armPostureBuf.drawnIn > ARM_POSTURE_LIMITS.drawnIn and _armPostureBuf.goesOut > ARM_POSTURE_LIMITS.goesOut:
                    badPosture += 10
                if _armPostureBuf.behind > ARM_POSTURE_LIMITS.behind:
                    badPosture += 8 * (_armPostureBuf.behind - ARM_POSTURE_LIMITS.behind)
                if _armPostureBuf.raised < ARM_POSTURE_LIMITS.raised and _armPostureBuf.level > ARM_POSTURE_LIMITS.level:
                    badPosture += 8 * (_armPostureBuf.level - ARM_POSTURE_LIMITS.level)
                p.hands[hand].swivel = prevSw
            overAbd = max(0, worstAbd - 45)
            cost = worstD * 1000 + badPosture * 50 + overAbd * 4 + abs(sw - baseSwivel) * 0.6
            if cost < bestCost:
                bestCost = cost
                bestSw = sw
            if worstD <= 0.001 * s and badPosture == 0 and overAbd == 0 and abs(sw - baseSwivel) < 1e-6:
                break
        if saved:
            figure.applyPose(saved)
            figure.root.updateMatrixWorld(True)
    restClothes(figure, fn)
    return bestSw

def sitStandClothSwing(figure, r, direction, k, kinOpts, d, dyOffset, rawSeatY, standY):
    """Biomechanical Sit-to-Stand (`direction = 'stand'`, Schenkman et al. 1990 4-phase transfer
    with natural 35–45 deg forward trunk lean BEFORE seat-off!) or asymmetric Stand-to-Sit
    (`direction = 'sit'`, Kralj et al. 1990 eccentric braking descent + damped cushion settle).
    Feet remain strictly planted throughout (`0.000 mm` slide).
    """
    dur = 1.65 if direction == "sit" else 1.60
    sn = math.sin(r.yaw)
    cs = math.cos(r.yaw)
    chestArm = 0.22 * d.scale
    def path(tauSec, scratch=undefined, *_):
        uTau = clamp(tauSec / dur, 0, 1)
        tr = evalStandToSit(uTau, d.scale, kinOpts) if direction == "sit" else evalSitToStand(uTau, d.scale, kinOpts)
        lf = clamp((tr.pelvisPos[1] - rawSeatY) / max(1e-6, standY - rawSeatY), -0.05, 1.05)
        py = tr.pelvisPos[1] + dyOffset * (1 - clamp(lf, 0, 1)) - chestArm * (1 - math.cos(tr.trunkPitch))
        pzLocal = tr.pelvisPos[2] + chestArm * math.sin(tr.trunkPitch)
        x = r.x + pzLocal * sn
        y = (r.y if truthy(r.y) else 0) + py
        z = r.z + pzLocal * cs
        o = scratch or Obj(x=0, y=0, z=0, yaw=0)
        o.x = x
        o.y = y
        o.z = z
        o.yaw = r.yaw
        if truthy(o.pos):
            put(o.pos, 0, x)
            put(o.pos, 1, y)
            put(o.pos, 2, z)
        return o
    return clothSwingForFigure(figure, path, k * dur, Obj(dt=1 / 60))

def poseSitStand(figure, opts, *_):
    seat, u, footForward, direction, peakTrunkLean = fields(opts, seat=undefined, u=undefined, footForward=None,
        direction="stand", peakTrunkLean=None)
    if not is_finite(u):
        raise RangeError(f"poseSitStand: u must be finite (got {text(u)})")
    d = figure.dims
    ref = _seatRefs.get(seat)
    sameSpec = ref and abs(seat.x - ref.orig[0]) < 1e-9 and abs(seat.y - ref.orig[1]) < 1e-9 and abs(seat.z
        - ref.orig[2]) < 1e-9 and abs(seat.yaw - ref.orig[3]) < 1e-9 and abs(default(seat.floorY,
        0) - ref.orig[4]) < 1e-9
    ctx = _seat_postures.seatContextOf(figure, ref.piece,
        Obj(placeIndex=ref.placeIndex)) if sameSpec and ref.piece else None
    fit = _seat_postures.uprightFit(figure, ctx, footForward) if ctx else None

    r = Obj(x=seat.x, y=default(seat.floorY, 0), z=seat.z, yaw=seat.yaw)
    ff = 0.36 * d.scale if nil(footForward) else footForward
    if fit and fit.pose.feet[0].planted:
        fp = fit.pose.feet[0].pos
        ff = (fp[0] - r.x) * math.sin(r.yaw) + (fp[2] - r.z) * math.cos(r.yaw)
    seatHeightLocal = seat.y - r.y
    seated = figure.restPose(r, Obj(posture="seated", seatHeight=seatHeightLocal, footForward=ff))
    standY = d.hipRest
    k = clamp(u, 0, 1)

    kinOpts = merge(Obj(floorY=0, seatHeight=div(seatHeightLocal, d.scale), standPelvisY=div(standY, d.scale),
        footOffsetZ=div(ff, d.scale)), Obj(peakTrunkLean=peakTrunkLean) if not nil(peakTrunkLean) else Obj())

    seatYExact = seatHeightLocal + d.seatDrop
    rawSeatY = seatHeightLocal + 0.08 * d.scale
    dyOffset = seatYExact - rawSeatY

    hasCloseArms = bool(not nil(got := get(ctx, "armRests")) and any(a and abs(a.x) < 0.55 for a in got))
    if not figure.garments or not fit or hasCloseArms:
        transfer = evalStandToSit(k, d.scale, kinOpts) if direction == "sit" else evalSitToStand(k, d.scale, kinOpts)
        pose_2 = clonePose(seated)
        liftFrac = clamp((transfer.pelvisPos[1] - rawSeatY) / max(1e-6, standY - rawSeatY), -0.05, 1.05)

        pose_2.hips.dy = transfer.pelvisPos[1] + dyOffset * (1 - clamp(liftFrac, 0, 1))
        pose_2.hips.dz = transfer.pelvisPos[2]
        pose_2.spine.pitch = transfer.trunkPitch
        pose_2.spineDistribution = transfer.spine
        pose_2.head.pitch = -0.35 * transfer.trunkPitch

        handW = 1 - glide(0.14, 0.78, k) if direction == "sit" else glide(0.22, 0.94, k)
        for i in range(2):
            side = 1 if i else -1
            stand = rootPoint(r, side * 0.202 * figure.build * d.scale, standY - 0.256 * d.scale, ff + 0.048 * d.scale)
            pose_2.hands[i].pos = [lerp(v, stand[q], handW) for q, v in enumerate(pose_2.hands[i].pos)]
            pose_2.hands[i].shape = blendHandShape(HAND_PRESETS.rest_flat, HAND_PRESETS.relaxed, handW)
            pose_2.hands[i].swivel = lerp(seated.hands[i].swivel, default(figure.standingSwivel, -0.72), handW)
            pose_2.hands[i].roll = lerp(0, -1.32, handW)
        if fit:
            w = 1 - clamp((pose_2.hips.dy - seatYExact) / max(1e-6, standY - seatYExact), 0, 1)
            _seat_fit.overFit(figure, ctx, fit, pose_2, _smooth5(w), 1 - handW)
        pose_2.sitStandState = transfer
        pose_2.garmentLag = sitStandClothSwing(figure, r, direction, k, kinOpts, d, dyOffset, rawSeatY, standY)
        return pose_2

    # One-piece dressed figure: preserve exact dressed lap & standing endpoints and plan a smooth,
    # cached arm-clearance envelope against the measured body outline so elbows and hands never cut
    # through thighs or coat during sitting down or rising.
    sn = math.sin(r.yaw)
    cs = math.cos(r.yaw)
    standing = figure.restPose(Obj(x=r.x + ff * sn, y=r.y, z=r.z + ff * cs, yaw=r.yaw))
    lapHands = [not fit or get(js_at(fit.on, 0), "kind") != "arm", not fit or get(js_at(fit.on, 1), "kind") != "arm"]

    seat0 = clonePose(seated)
    _seat_fit.overFit(figure, ctx, fit, seat0, 1, 1)
    placesLen = default((undefined if nil(got_3 := get(get(get(get(get(ref, "piece"), "parent"), "userData"),
        "anchors"), "places")) else length(got_3)) if nil(got_2 := undefined if nil(got_4 := get(get(get(get(ref,
        "piece"), "userData"), "anchors"), "places")) else length(got_4)) else got_2, 1)
    if (js_at(lapHands, 0) or js_at(lapHands, 1)) and placesLen <= 1:
        outS = bodyOutlineOf(figure)
        if not outS._seat0Clear:
            outS._seat0Clear = Map()
        s0Key = join([fixed(seatHeightLocal, 4), fixed(ff, 4), fixed(fit.z, 4) if fit else "nf", 1 if js_at(lapHands,
            0) else 0, 1 if js_at(lapHands, 1) else 0], "|")
        cachedS0 = outS._seat0Clear.get(s0Key)
        if not truthy(cachedS0):
            savedS = clonePose(figure.pose) if figure.pose else None
            clearHands = []
            if js_at(lapHands, 0):
                clearHands.append(0)
            if js_at(lapHands, 1):
                clearHands.append(1)
            # Keep overFit's lap anchor and lift onto the dressed lap cloth top via `rayDownLap`, then
            # resolve any residual coat/thigh overlap by moving up/forward along the thigh (never backward
            # into the trunk), capped in world metres so poseSitAndSettle seams stay continuous with
            # uprightFit (<= 35 mm). Multi-sitter benches (placesLen > 1) keep overFit's exact lane hands.
            pos0 = [slice_of(seat0.hands[0].pos), slice_of(seat0.hands[1].pos)]
            sw0 = [seat0.hands[0].swivel or 0, seat0.hands[1].swivel or 0]
            lapHit = Obj(y=0, nx=0, ny=1, nz=0)
            def fn(*_):
                figure.applyPose(seat0)
                outS.update(None, Obj(unpressed=True))
                for i in clearHands:
                    p = seat0.hands[i].pos
                    if outS.rayDownLap(p[0], p[1] + 0.16 * d.scale, p[2], lapHit):
                        minY = lapHit.y + 0.028 * d.scale
                        if p[1] < minY:
                            p[1] = minY
                if savedS:
                    figure.applyPose(savedS)
                    figure.root.updateMatrixWorld(True)
            restClothes(figure, fn)
            clearArms(figure, seat0, Obj(hands=clearHands, outline=outS, gap=0.002 * d.scale, rounds=10,
                swivelWeight=3.0 if isRelaxedArm(figure) else 0.08, posWeights=[0.32, 0.12, 0.18], maxAbduction=44,
                includeHand=True))
            maxShift = 0.025
            maxSw = 0.012 if isRelaxedArm(figure) else 0.18
            def clampSeatHand(i):
                p = seat0.hands[i].pos
                dx = p[0] - pos0[i][0]
                dy = p[1] - pos0[i][1]
                dz = p[2] - pos0[i][2]
                dlx = dx * cs - dz * sn
                dlz = dx * sn + dz * cs
                if dlz < 0:
                    dlz = 0
                ndx = dlx * cs + dlz * sn
                ndy = max(0, dy)
                ndz = -dlx * sn + dlz * cs
                len_ = math.hypot(ndx, ndy, ndz)
                if len_ > maxShift:
                    kCap = maxShift / len_
                    ndx *= kCap
                    ndy *= kCap
                    ndz *= kCap
                p[0] = pos0[i][0] + ndx
                p[1] = pos0[i][1] + ndy
                p[2] = pos0[i][2] + ndz
                seat0.hands[i].swivel = clamp(seat0.hands[i].swivel or 0, sw0[i] - maxSw, sw0[i] + maxSw)
            for i in clearHands:
                clampSeatHand(i)
            # If clamping backward drift left residual hand-in-coat contact, slide forward along the thigh
            # (+z_local) and slightly up (+y) within the seam budget.
            for pass_ in range(4):
                moved = False
                def fn_2(*_):
                    nonlocal moved
                    figure.applyPose(seat0)
                    outS.update(None, Obj(unpressed=True))
                    for i in clearHands:
                        dep = armDepth(figure, i, Obj(outline=outS, includeHand=True, skipUpdate=True))
                        if dep > 0.0005 * d.scale:
                            p = seat0.hands[i].pos
                            stepF = min(0.008 * d.scale, dep + 0.002 * d.scale)
                            stepU = min(0.004 * d.scale, dep * 0.5)
                            p[0] += stepF * sn
                            p[1] += stepU
                            p[2] += stepF * cs
                            clampSeatHand(i)
                            moved = True
                    if savedS:
                        figure.applyPose(savedS)
                        figure.root.updateMatrixWorld(True)
                restClothes(figure, fn_2)
                if not moved:
                    break
            if savedS:
                figure.applyPose(savedS)
                figure.root.updateMatrixWorld(True)
            def fn_3(i):
                dx = seat0.hands[i].pos[0] - pos0[i][0]
                dy = seat0.hands[i].pos[1] - pos0[i][1]
                dz = seat0.hands[i].pos[2] - pos0[i][2]
                return Obj(dlx=dx * cs - dz * sn, dy=dy, dlz=dx * sn + dz * cs, dsw=(seat0.hands[i].swivel or 0)
                    - sw0[i])
            cachedS0 = [fn_3(v) for v in [0, 1]]
            if outS._seat0Clear.size > 24:
                outS._seat0Clear.clear()
            outS._seat0Clear.set(s0Key, cachedS0)
        else:
            for i in range(2):
                c = cachedS0[i]
                seat0.hands[i].pos[0] += c.dlx * cs + c.dlz * sn
                seat0.hands[i].pos[1] += c.dy
                seat0.hands[i].pos[2] += -c.dlx * sn + c.dlz * cs
                seat0.hands[i].swivel = (seat0.hands[i].swivel or 0) + c.dsw

    def evalRaw(uVal):
        tr = evalStandToSit(uVal, d.scale, kinOpts) if direction == "sit" else evalSitToStand(uVal, d.scale, kinOpts)
        p = clonePose(seated)
        liftFrac = clamp((tr.pelvisPos[1] - rawSeatY) / max(1e-6, standY - rawSeatY), -0.05, 1.05)
        p.hips.dy = tr.pelvisPos[1] + dyOffset * (1 - clamp(liftFrac, 0, 1))
        p.hips.dz = tr.pelvisPos[2]
        p.spine.pitch = tr.trunkPitch
        p.spineDistribution = tr.spine
        p.head.pitch = -0.35 * tr.trunkPitch

        hw = 1 - glide(0.14, 0.78, uVal) if direction == "sit" else glide(0.16, 0.96, uVal)
        sweep = math.sin(pi * hw) ** 2
        for i in range(2):
            if js_at(lapHands, i):
                continue
            aH = seated.hands[i]
            bH = standing.hands[i]
            p.hands[i] = merge(p.hands[i], pos=[lerp(v, bH.pos[q], hw) for q, v in enumerate(aH.pos)],
                swivel=lerp(default(aH.swivel, 0), default(bH.swivel, 0), hw), roll=lerp(aH.roll or 0, bH.roll or 0,
                hw), shape=blendHandShape(aH.shape, bH.shape, hw))
        if fit:
            w = 1 - clamp((p.hips.dy - seatYExact) / max(1e-6, standY - seatYExact), 0, 1)
            _seat_fit.overFit(figure, ctx, fit, p, _smooth5(w), 1 - hw)
            if uVal > 0 and uVal < 1 and direction != "sit":
                s2 = math.sin(pi * uVal) ** 2
                p.hips.dy += 0.005 * d.scale * s2
                p.hips.dz += 0.025 * d.scale * s2
        for i in range(2):
            if not js_at(lapHands, i):
                continue
            side = 1 if i else -1
            aH = seat0.hands[i]
            bH_2 = standing.hands[i]
            outX = side * (0.016 if direction == "sit" else 0.036) * figure.build * d.scale * sweep
            upY = (0 if direction == "sit" else 0.022) * d.scale * sweep
            fwdZ = (0.006 if direction == "sit" else 0.012) * d.scale * sweep
            p.hands[i] = merge(p.hands[i], pos=[lerp(aH.pos[0], bH_2.pos[0], hw) + outX * cs + fwdZ * sn,
                lerp(aH.pos[1], bH_2.pos[1], hw) + upY, lerp(aH.pos[2], bH_2.pos[2], hw) - outX * sn + fwdZ * cs],
                quat=slice_of(aH.quat) if truthy(aH.quat) and 1 - hw > 1e-4 else None,
                hold=1 - hw if truthy(aH.quat) else 0, swivel=lerp(default(aH.swivel, 0), default(bH_2.swivel, 0), hw),
                roll=lerp(aH.roll or 0, bH_2.roll or 0, hw), shape=blendHandShape(aH.shape, bH_2.shape, hw))
        p.sitStandState = tr
        return p

    out = bodyOutlineOf(figure)
    if not out._sitStandClear:
        out._sitStandClear = Map()
    clearKey = join([direction, fixed(seatHeightLocal, 4), fixed(ff, 4), "d" if nil(peakTrunkLean)
        else fixed(peakTrunkLean, 3),
        f"{fixed(fit.z, 4)}:{1 if js_at(lapHands, 0) else 0}{1 if js_at(lapHands, 1) else 0}" if fit else "nf"], "|")

    plan = out._sitStandClear.get(clearKey)
    if not plan:
        N = 13
        sw = [Float64Array(N), Float64Array(N)]
        ox = [Float64Array(N), Float64Array(N)]
        oy = [Float64Array(N), Float64Array(N)]
        oz = [Float64Array(N), Float64Array(N)]
        saved = clonePose(figure.pose) if figure.pose else None
        def fn_4(*_):
            for j in range(1, N - 1):
                uJ = div(j, N - 1)
                p = evalRaw(uJ)
                hwJ = 1 - glide(0.14, 0.78, uJ) if direction == "sit" else glide(0.16, 0.96, uJ)
                p0 = [slice_of(p.hands[0].pos), slice_of(p.hands[1].pos)]
                sw0 = [p.hands[0].swivel or 0, p.hands[1].swivel or 0]
                gapSit = (0.0065 if isRelaxedArm(figure) else 0.009) * (1 - glide(0.74, 0.94,
                    uJ)) if direction == "sit" else (0.0055 if isRelaxedArm(figure) else 0.0085) + 0.0025 * math.sin(pi
                    * hwJ)
                clearArms(figure, p, Obj(hands=[0, 1], hold=[not js_at(lapHands, 0), not js_at(lapHands, 1)],
                    outline=out, gap=gapSit * d.scale, rounds=10, swivelWeight=0.028, posWeights=[0.22, 0.50, 0.30],
                    maxAbduction=44, includeHand=True))
                for i in range(2):
                    side = 1 if i else -1
                    dx = p.hands[i].pos[0] - p0[i][0]
                    dy = p.hands[i].pos[1] - p0[i][1]
                    dz = p.hands[i].pos[2] - p0[i][2]
                    sw[i][j] = (p.hands[i].swivel or 0) - sw0[i]
                    ox[i][j] = side * (dx * cs - dz * sn)
                    oy[i][j] = dy
                    oz[i][j] = dx * sn + dz * cs
            if saved:
                figure.applyPose(saved)
                figure.root.updateMatrixWorld(True)
        restClothes(figure, fn_4)
        # Smooth clearance channels so arm trajectories remain gentle (no spikes or sign flips).
        def smoothChannel(arr, keepEnvelope):
            tmp = Float64Array(arr)
            for pass_ in range(5):
                for j in range(1, N - 1):
                    avg = 0.25 * js_at(tmp, j - 1) + 0.5 * tmp[j] + 0.25 * tmp[j + 1]
                    tmp[j] = max(avg, arr[j]) if keepEnvelope else avg
            arr.set(tmp)
        for i in range(2):
            smoothChannel(sw[i], False)
            smoothChannel(ox[i], True)
            smoothChannel(oy[i], False)
            smoothChannel(oz[i], False)
        plan = Obj(sw=sw, ox=ox, oy=oy, oz=oz)
        if out._sitStandClear.size > 24:
            out._sitStandClear.clear()
        out._sitStandClear.set(clearKey, plan)

    pose = evalRaw(k)
    if k > 0 and k < 1:
        for i in range(2):
            side = 1 if i else -1
            dSw = sampleSmoothCurve(plan.sw[i], k)
            dOut = sampleSmoothCurve(plan.ox[i], k)
            dUp = sampleSmoothCurve(plan.oy[i], k)
            dFwd = sampleSmoothCurve(plan.oz[i], k)
            pose.hands[i].swivel = (pose.hands[i].swivel or 0) + dSw
            pose.hands[i].pos[0] += side * dOut * cs + dFwd * sn
            pose.hands[i].pos[1] += dUp
            pose.hands[i].pos[2] += -side * dOut * sn + dFwd * cs
    pose.garmentLag = sitStandClothSwing(figure, r, direction, k, kinOpts, d, dyOffset, rawSeatY, standY)
    return pose

def poseChairTransfer(figure=undefined, opts=undefined, *_):
    """A chair transfer whose standing endpoint is a walk-ready root at the feet.
    Both feet keep the same stance from the seated pause to the first step.
    During descent, the pelvis travels back before the torso settles over the seat.
    """
    seat, u, direction, footForward = fields(opts, seat=undefined, u=undefined, direction="stand",
        footForward=undefined)
    if footForward is undefined:
        footForward = 0.265 * figure.scale
    if direction != "stand" and direction != "sit":
        raise RangeError("Expected stand or sit")
    start = Obj(x=seat.x, y=default(seat.floorY, 0), z=seat.z, yaw=seat.yaw)
    x, y, z = take(rootPoint(start, 0, 0, footForward), 3)
    stand = figure.restPose(Obj(x=x, y=y, z=z, yaw=start.yaw))
    seated = figure.restPose(start, Obj(posture="seated", seatHeight=seat.y - y, footForward=footForward))
    rising = direction == "stand"
    phase = clamp(u)
    advance = glide(0.09, 0.83, phase) if rising else 1 - glide(0.12, 0.78, phase)
    height = glide(0.28, 0.90, phase) if rising else 1 - glide(0.16, 0.79, phase)
    lean = glide(0, 0.39, phase) * (1 - glide(0.38, 1, phase)) if rising else glide(0, 0.53, phase) * (1 - glide(0.65,
        1, phase))
    pose = blendPose(seated, stand, height)
    pose.root.x = lerp(start.x, x, advance)
    pose.root.z = lerp(start.z, z, advance)
    pose.spine.pitch = (0.52 if rising else 0.43) * lean
    pose.head.pitch = -0.33 * pose.spine.pitch
    pose.feet = stand.feet
    for hand in pose.hands:
        hand.pos[1] += 0.055 * figure.scale * lean
        hand.pos[0] += 0.085 * figure.scale * lean * math.sin(start.yaw)
        hand.pos[2] += 0.085 * figure.scale * lean * math.cos(start.yaw)
    transferDur = 1.65
    snT = math.sin(start.yaw)
    csT = math.cos(start.yaw)
    hipSeatY = seated.hips.dy
    hipStandY = stand.hips.dy
    def fn(tauSec=undefined, scratch=undefined, *_):
        ph = clamp(tauSec / transferDur, 0, 1)
        adv = glide(0.09, 0.83, ph) if rising else 1 - glide(0.12, 0.78, ph)
        hgt = glide(0.28, 0.90, ph) if rising else 1 - glide(0.16, 0.79, ph)
        ln = glide(0, 0.39, ph) * (1 - glide(0.38, 1, ph)) if rising else glide(0, 0.53, ph) * (1 - glide(0.65, 1, ph))
        pitch = (0.52 if rising else 0.43) * ln
        chestZ = 0.22 * figure.scale * math.sin(pitch)
        px = lerp(start.x, x, adv) + chestZ * snT
        py = y + lerp(hipSeatY, hipStandY, hgt) - 0.22 * figure.scale * (1 - math.cos(pitch))
        pz = lerp(start.z, z, adv) + chestZ * csT
        o = scratch or Obj(x=0, y=0, z=0, yaw=0)
        o.x = px
        o.y = py
        o.z = pz
        o.yaw = start.yaw
        if truthy(o.pos):
            put(o.pos, 0, px)
            put(o.pos, 1, py)
            put(o.pos, 2, pz)
        return o
    pose.garmentLag = clothSwingForFigure(figure, fn, phase * transferDur, Obj(dt=1 / 60))
    return pose

def poseStepTurn(figure=undefined, opts=undefined, *_):
    """Turn in place with alternating planted steps, a head lead and lateral loading.
    Supply linear progress. The turn uses an eased cruise while the feet follow
    individual arcs, so small finishing steps do not accelerate at mid-turn.
    """
    root, endYaw, steps, u = opts.root, opts.endYaw, opts.steps, opts.u
    if not is_integer(steps) or steps < 2:
        raise RangeError("A turn needs at least two steps")
    delta = wrapAngle(endYaw - root.yaw)
    phase = clamp(u)
    yaw = root.yaw + delta * evalCosCruise(phase, 0.22)
    pose = figure.restPose(merge(root, yaw=yaw))
    first = 1 if delta > 0 else 0
    support = math.sin(math.pi * phase)
    weight = (-1 if first else 1) * math.sin(math.pi * phase * steps)
    pose.hips.dx = 0.036 * figure.scale * weight * support
    pose.hips.dy -= 0.024 * figure.scale * support
    pose.spine.roll = -0.028 * weight * support
    pose.spine.yaw = delta * (evalCosCruise(phase * 1.12, 0.22) - evalCosCruise(phase, 0.22))
    pose.head.yaw = delta * (evalCosCruise(phase * 1.24, 0.22) - evalCosCruise(phase * 1.12, 0.22))
    for i in range(2):
        side = 1 if i else -1
        foot = pose.feet[i]
        heading = root.yaw
        lift = 0
        for j in irange(0 if i == first else 1, steps, 2):
            step = glide(j + 0.065, j + 0.935, phase * steps)
            target = 1 if j >= steps - 2 else div(j + 1.45, steps)
            heading = lerp(heading, root.yaw + delta * target, step)
            lift += math.sin(math.pi * step)
        offset = side * figure.dims.stance
        put(foot.pos, 0, root.x + offset * math.cos(heading))
        put(foot.pos, 1, default(root.y, 0) + 0.026 * figure.scale * lift)
        put(foot.pos, 2, root.z - offset * math.sin(heading))
        foot.yaw = heading + side * 0.09
        foot.planted = lift < 1e-8
    turnDur = max(1.0, steps * 0.55)
    hipBaseY = figure.dims.hipRest
    def fn(tauSec=undefined, scratch=undefined, *_):
        ph = clamp(tauSec / turnDur, 0, 1)
        yw = root.yaw + delta * evalCosCruise(ph, 0.22)
        sup = math.sin(math.pi * ph)
        wt = (-1 if first else 1) * math.sin(math.pi * ph * steps)
        dx = 0.036 * figure.scale * wt * sup
        dy = hipBaseY - 0.024 * figure.scale * sup
        cs = math.cos(yw)
        sn = math.sin(yw)
        o = scratch or Obj(x=0, y=0, z=0, yaw=0)
        o.x = root.x + dx * cs
        o.y = default(root.y, 0) + dy
        o.z = root.z - dx * sn
        o.yaw = yw
        if truthy(o.pos):
            put(o.pos, 0, o.x)
            put(o.pos, 1, o.y)
            put(o.pos, 2, o.z)
        return o
    pose.garmentLag = clothSwingForFigure(figure, fn, phase * turnDur, Obj(dt=1 / 60))
    return pose

def applySitStand(figure=undefined, opts=undefined, *_):
    return figure.applyPose(poseSitStand(figure, opts))

def poseStandToSit(figure, opts, *_):
    return poseSitStand(figure, merge(opts, direction="sit"))

def applyStandToSit(figure=undefined, opts=undefined, *_):
    return figure.applyPose(poseStandToSit(figure, opts))

# ── Desk Work with Grounded Wrist-Lock Respiration (`evalBreathCycle`) ──────
def poseDeskWrite(figure, opts, *_):
    """Seated writing with grounded wrist-lock respiration: thoracic breathing expands the chest
    via `evalBreathCycle(..., { wristLock: true })` while both hands stay locked on the folio/pen
    and elbows clear `deskTopY`.
    """
    seat, folio, pen, deskTopY, inkU, hand, t = fields(opts, seat=undefined, folio=undefined, pen=undefined,
        deskTopY=undefined, inkU=0, hand=0, t=None)
    d = figure.dims
    stage = figure.root.parent
    pose = poseSitStand(figure, Obj(seat=seat, u=0))
    lines = folio.userData.info.lines
    pageTop = folio.userData.info.pageTop
    total = clamp(inkU, 0, len(lines) - 1e-6)
    i = math.floor(total)
    frac = total - i
    line = lines[i]
    next_ = js_at(lines, min(len(lines) - 1, i + 1))
    writing = clamp(frac / 0.88)
    back = clamp((frac - 0.88) / 0.12)
    sweep = glide(0, 1, back)

    along = writing * length(line)
    nibLocal = V(lerp(line.x0 + along + 0.0009 * math.sin(along * 760), next_.x0, sweep),
        pageTop + 0.0005 + 0.009 * math.sin(pi * sweep), lerp(line.z + 0.0016 * math.sin(along * 540 + i), next_.z,
        sweep))
    folio.userData.api.setInk(i + writing)
    folio.updateWorldMatrix(True, False)
    nib = folio.localToWorld(nibLocal)
    if stage:
        stage.worldToLocal(nib)

    side = 1 if hand else -1
    shoulder = rootPoint(pose.root, side * d.shoulderX, pose.hips.dy + 0.46 * d.scale, 0)
    lean = V(shoulder[0] - nib.x, 0, shoulder[2] - nib.z).normalize()
    # The tripod rests the shaft in the thumb web, inward from the forearm.
    if figure.arms[hand].rig.articulated:
        lean.applyAxisAngle(_upAxis, side * 0.6)
    axis = V(0, 0.66, 0).addScaledVector(lean, 0.62).normalize()
    quat = T.Quaternion().setFromUnitVectors(V(1, 0, 0), axis)
    info = pen.userData.info
    nibRoot = V(-length(info) / 2, default(info.axisHeight, 0.0061), 0)
    penPos = V().copy(nib).sub(nibRoot.applyQuaternion(quat))
    setStageTransform(pen, stage, penPos, quat)
    setHeld(pen, True)

    grip = nib.clone().addScaledVector(axis, info.gripAlong)
    floor = deskTopY + pageTop + 0.055 * d.scale
    pose.hands[hand] = Obj(pos=grip.toArray(), quat=None, hold=0, swivel=-0.55, roll=0.35, floor=floor,
        shape=HAND_PRESETS.writing_pinch)
    if get(get(get(pen, "userData"), "anchors"), "grip"):
        marker = pen.userData.anchors.grip
        frame = gripFrame(pen, marker)
        fitted = fittedContact(figure, hand, frame)
        if fitted and figure.arms[hand].rig.articulated:
            # Roll the pads around the barrel until the wrist is on the little-finger
            # side of the shaft. Projecting toward the shoulder can put it below the nib.
            q = T.Quaternion().fromArray(fitted.quat)
            ray = V(*fitted.shape.contact)
            if hand:
                ray.x *= -1
            ray.applyQuaternion(q).projectOnPlane(axis).normalize()
            reach = V().crossVectors(lean, _upAxis).multiplyScalar(-side)
            roll = math.atan2(V().crossVectors(ray, reach).dot(axis), ray.dot(reach))
            fitted.quat = q.premultiply(T.Quaternion().setFromAxisAngle(axis, roll)).toArray()
            assign(pose.hands[hand], fitted)
        setPoseGrip(pose, hand, bindContact(pen, hand, marker, frame))
    other = 1 - hand
    rest = folio.localToWorld(V(-0.105 if hand == 0 else 0.2, pageTop + 0.002, 0.075))
    if stage:
        stage.worldToLocal(rest)
    pose.hands[other] = Obj(pos=[rest.x, rest.y, rest.z], quat=None, hold=0, swivel=-0.55, roll=0, floor=floor,
        shape=HAND_PRESETS.rest_flat)
    pose.spine.pitch = 0.1

    # Grounded wrist-lock breathing: thorax expands while wrist targets remain strictly unmoved.
    if not nil(t):
        bc = evalBreathCycle(t, Obj(rateHz=0.19, wristLock=True, scale=d.scale))
        pose.chestLift += bc.chestExpansion
        pose.spine.pitch += bc.thoracicPitch * 0.5
        pose.wristLocked = bc.wristLocked
    return pose

def applyDeskWrite(figure=undefined, opts=undefined, *_):
    return figure.applyPose(poseDeskWrite(figure, opts))

def poseTypeHover(figure, opts, *_):
    """Seated or standing typing with grounded wrist-lock respiration (`evalBreathCycle`)."""
    seat, base, typewriter, deskTopY, t, rate = fields(opts, seat=None, base=None, typewriter=undefined,
        deskTopY=undefined, t=undefined, rate=4.6)
    d = figure.dims
    stage = figure.root.parent
    pose = clonePose(base) if base else poseSitStand(figure, Obj(seat=seat, u=0))
    A = typewriter.userData.anchors
    phase = t * rate
    k = math.floor(phase)
    frac = phase - k
    def offset(q, i=undefined):
        return (hash01(f"key{text(i)}", q) - 0.5) * 0.09
    cyc = js_rem(js_rem(phase / 46, 1) + 1, 1)
    ret = 0.035  # ~0.35 s smooth carriage return at 4.6 keys/s
    typewriter.userData.api.setCarriage(div(cyc, 1 - ret) if cyc < 1 - ret else 1 - glide(1 - ret, 1, cyc))

    bc = evalBreathCycle(t, Obj(rateHz=0.21, wristLock=True, scale=d.scale))
    pose.chestLift += bc.chestExpansion
    pose.spine.pitch = (pose.spine.pitch or 0) + 0.07 + bc.thoracicPitch * 0.35
    pose.wristLocked = bc.wristLocked  # Guarantee: wristOffsetY === 0

    for i in range(2):
        home = stagePointOf(stage, A.homeL if i else A.homeR)
        def active(idx):
            return (hash01("hand", idx) > 0.5) == bool(i)
        dip = math.sin(pi * frac) ** 2 if active(k) else 0
        lateral = lerp(offset(k - 1, i), offset(k, i), glide(0, 1, frac))
        row = lerp(hash01(f"row{i}", k - 1), hash01(f"row{i}", k), glide(0, 1, frac)) - 0.5
        side = V(1, 0, 0).applyQuaternion(figure.stageQuat(typewriter))
        fore = V(0, 0, 1).applyQuaternion(figure.stageQuat(typewriter))
        home.addScaledVector(side, lateral).addScaledVector(fore, row * 0.05)
        pose.hands[i] = Obj(pos=[home.x, home.y + 0.012 * d.scale - 0.009 * dip + bc.wristOffsetY, home.z], quat=None,
            hold=0, swivel=-0.55, roll=0, floor=deskTopY + 0.034 * d.scale, shape=HAND_PRESETS.type_hover)
    return pose

def applyTypeHover(figure=undefined, opts=undefined, *_):
    return figure.applyPose(poseTypeHover(figure, opts))

# ── Reach, Grasp, Coupled-Pendulum Carry, Handoff & Tabletop Settle ─────────
def fadeFloor(from_, to, u, scale):
    """Bring an elbow floor in from far below, so clearance builds during the reach instead of
    lifting a hanging elbow on its first frame.
    """
    if nil(to):
        return from_
    w = glide(0, 1, u)
    if w >= 1:
        return to
    if not nil(from_):
        return lerp(from_, to, w)
    return to - 0.25 * scale * (1 / w - 1) if w > 1e-9 else None

def poseReachAndGrasp(figure, base, opts, *_):
    """Curved via-point minimum-jerk reach with Jeannerod prehension aperture & early forearm
    pronation powered by `evalCurvedReach`. `u = 0` leaves `base` untouched; `u = 1` lands
    identically on the target grip.
    """
    hand, target, u, shape, lift, bow, floor, duration, objectWidth, prop, obj, anchor, offset, localPoint = fields(opts,
        hand=undefined, target=undefined, u=undefined, shape="handle_grip", lift=0.05, bow=0.028, floor=None,
        duration=0.65, objectWidth=None, prop=None, obj=None, anchor=None, offset=None, localPoint=None)
    pose = clonePose(base)
    uc = clamp(u, 0, 1)
    if uc <= 0:
        return pose

    from_ = base.hands[hand]
    gripAnchor = anchor or (target if get(target, "isObject3D") or get(target, "node") else None)
    gripObj = obj or prop or resolvePropOwner(get(gripAnchor, "node") or gripAnchor)
    frame = gripFrame(gripObj, gripAnchor) if not truthy(localPoint) and not truthy(offset) else None
    contact = fittedContact(figure, hand, frame) if isinstance(shape, str) and (target.node
        or figure.arms[hand].rig.articulated) else None
    to = get(contact,
        "pos") or figure.root.parent.worldToLocal(target.node.localToWorld(V(*target.origin))).toArray() if target.node else figure.stagePoint(target).toArray() if get(target,
        "isObject3D") else target
    grip = get(contact, "shape") or resolveHandShape(gripAnchor.userData.handPose if get(get(gripAnchor, "userData"),
        "handPose") and shape == "handle_grip" else shape)
    if not frame and shape == "handle_grip" and number(objectWidth) > 0:
        fits = handFits(figure)
        if fits.diameter != objectWidth:
            fits.wrap = fitWrapGrasp(objectWidth / 2, Obj(figure=figure)).shape
            fits.diameter = objectWidth
        grip = fits.wrap
    reach = evalCurvedReach(from_.pos, to, uc, Obj(scale=figure.dims.scale, side="left" if hand else "right",
        arcLift=lift, arcBow=bow, duration=duration, objectWidth=(2 * frame.radius if frame else 0.075)
        if nil(objectWidth) else objectWidth, pronationStart=from_.roll or 0, pronationTarget=from_.roll or 0))

    # Jeannerod peak grip aperture opens fingers smoothly around 68% MT before closing flush onto grip.
    openPeak = clamp((reach.gripApertureRatio - 1.0) / 0.25, 0, 1)
    closeW = glide(0.62, 1, uc)
    handShape = grip if uc >= 1 else reachHandShape(from_.shape, grip, Obj(openW=max(openPeak, glide(0, 0.55,
        uc) * (1 - closeW)) * 0.9, closeW=closeW, u=uc, seconds=duration))

    pose.hands[hand] = merge(from_, pos=slice_of(reach.position), floor=fadeFloor(from_.floor, floor, uc,
        figure.dims.scale), 
# The relaxed rig measures swivel from a transported hanging elbow.
swivel=lerp(default(from_.swivel, -0.58), 0.12 if contact and isRelaxedArm(figure) else -0.56,
    reach.transportProgress), shape=handShape)
    turnIntoGrip(pose.hands[hand], contact, glide(0.14, 0.92, uc))
    if uc >= GRIP_ENGAGE_THRESHOLD and (gripAnchor or gripObj):
        binding = bindContact(gripObj or gripAnchor, hand, gripAnchor or gripObj, frame)
        if not contact or uc < 1:
            binding.contactFrame = None
        if truthy(offset):
            binding.offset = slice_of(offset) if isinstance(offset, list) else offset
        if truthy(localPoint):
            binding.localPoint = slice_of(localPoint) if isinstance(localPoint, list) else localPoint
        setPoseGrip(pose, hand, binding)
    else:
        clearPoseGrip(pose, hand)
    return pose

def applyReachAndGrasp(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseReachAndGrasp(figure, base, opts))

def planContactHandoff(opts, *_):
    """Contact handoff of a carried prop between two figures with Flash & Hogan curved reach arcs
    AND Duhamel acceleration-coupled pendulum swing (`evalCoupledPendulum`) so lanterns or
    hanging objects swing naturally under the hand and settle smoothly without grip slip.
    """
    giver, receiver, giverHand, receiverHand, prop, grip, meet, offset, giverCarry, receiverCarry, frames, fps, pendulum, pendulumLength, pendulumDamping = fields(opts,
        giver=undefined, receiver=undefined, giverHand=0, receiverHand=0, prop=undefined, grip=undefined,
        meet=undefined, offset=[0.04, 0, 0], giverCarry=undefined, receiverCarry=undefined, frames=undefined, fps=60,
        pendulum=True, pendulumLength=None, pendulumDamping=0.28)
    if frames.release - frames.contact < 4:
        raise Error("planContactHandoff: the shared window needs at least 4 frames")
    stage = giver.root.parent
    pLen = default(get(prop.userData.info, "pendulumLength") if nil(pendulumLength) else pendulumLength, 0.26)
    def add(a=undefined, b=undefined, k=undefined, *_):
        if k is undefined:
            k = 1
        return [a[0] + b[0] * k, a[1] + b[1] * k, a[2] + b[2] * k]
    def mix(a, b=undefined, w=undefined, *_):
        return [lerp(a[0], b[0], w), lerp(a[1], b[1], w), lerp(a[2], b[2], w)]

    def evaluate(frame, *_):
        toMeet = glide(frames.reach, frames.contact, frame)
        away = glide(frames.release, frames.retreat, frame)
        giverTarget = mix(giverCarry(frame), meet, toMeet)
        propGrip = mix(giverTarget, add(receiverCarry(frame), offset, -1), away)
        phase = "approach" if frame < frames.contact else "shared" if frame <= frames.release else "received"
        return Obj(phase=phase, propGrip=propGrip, giverTarget=giverTarget, receiverTarget=add(propGrip, offset),
            toMeet=toMeet, away=away)

    def gripAtTime(tSec=undefined, *_):
        return evaluate(tSec * fps).propGrip

    def apply(frame, giverBase=undefined, receiverBase=undefined, opts=undefined, *_):
        opts = default(opts, Obj())
        yaw = opts.yaw
        if yaw is undefined:
            yaw = 0
        e = evaluate(frame)
        gPose = clonePose(giverBase)
        rPose = clonePose(receiverBase)
        gh = gPose.hands[giverHand]
        rh = rPose.hands[receiverHand]
        section = gripFrame(prop, grip)
        giverFit = fittedContact(giver, giverHand, section)
        receiverFit = fittedContact(receiver, receiverHand, section)

        # Giver holds through release, opens, and retreats via single-eased Flash & Hogan curved path.
        retreatSpan = max(1, frames.retreat - frames.release)
        retreatStart = frames.release + 0.12 * retreatSpan
        retreatLin = clamp((frame - retreatStart) / max(1, frames.retreat - retreatStart), 0, 1)
        giverArc = evalCurvedReach(e.giverTarget, gh.pos, retreatLin, Obj(scale=giver.dims.scale,
            side="left" if giverHand else "right", arcLift=0.025, arcBow=0.015))
        gPose.hands[giverHand] = merge(gh, pos=e.giverTarget if retreatLin <= 0 else slice_of(giverArc.position),
            swivel=-0.58, shape=reachHandShape(get(giverFit, "shape") or HAND_PRESETS.handle_grip, gh.shape,
            Obj(openW=glide(0, 0.4, e.away), closeW=glide(0.45, 1, e.away), peak=0.4,
            u=clamp((frame - frames.release) / retreatSpan), seconds=div(retreatSpan, fps))))

        # Receiver reaches with single-eased Flash & Hogan curved arc and Jeannerod aperture closing onto contact.
        reachLin = clamp((frame - frames.reach) / max(1, frames.contact - frames.reach), 0, 1)
        # Reach for the meeting point, not for the prop while it is still at the giver's side.
        recvArc = evalCurvedReach(rh.pos, add(meet, offset), reachLin, Obj(scale=receiver.dims.scale,
            side="left" if receiverHand else "right", arcLift=0.04, arcBow=0.022))
        rPose.hands[receiverHand] = merge(rh, pos=rh.pos if reachLin <= 0 else e.receiverTarget if reachLin >= 1
            else slice_of(recvArc.position), swivel=-0.58, shape=reachHandShape(rh.shape, get(receiverFit,
            "shape") or HAND_PRESETS.handle_grip, Obj(openW=0.9 * glide(0, 0.5, reachLin) * (1 - glide(0.6, 1,
            reachLin)), closeW=glide(0.6, 1, reachLin), u=reachLin, seconds=div(frames.contact - frames.reach, fps))))

        # Automatic grip target propagation whenever giver or receiver engagement weight >= 0.9.
        giverEngage = 1 if e.phase != "received" else 0
        receiverEngage = 1 if e.phase != "approach" else 0
        if giverEngage >= GRIP_ENGAGE_THRESHOLD:
            setPoseGrip(gPose, giverHand, Obj(obj=prop, hand=giverHand, anchor=grip))
        else:
            clearPoseGrip(gPose, giverHand)
        if receiverEngage >= GRIP_ENGAGE_THRESHOLD:
            setPoseGrip(rPose, receiverHand, Obj(obj=prop, hand=receiverHand, anchor=grip,
                offset=slice_of(offset) if isinstance(offset, list) else offset))
        else:
            clearPoseGrip(rPose, receiverHand)

        # Duhamel causal acceleration-coupled pendulum swing driven by hand trajectory.
        swing = Obj(thetaX=0, thetaZ=0)
        if pendulum:
            swing = evalCoupledPendulum(gripAtTime, div(frame, fps), Obj(length=pLen, damping=pendulumDamping,
                dtAccel=div(1, fps)))

        _qYaw.setFromAxisAngle(_upAxis, yaw)
        if callable(get(prop.userData.api, "setSwing")):
            # Transform world swing angles into prop-local yaw frame so grip stays 0.000 mm pinned.
            cy = math.cos(-yaw)
            sy = math.sin(-yaw)
            localRx = swing.thetaX * cy - swing.thetaZ * sy
            localRz = swing.thetaX * sy + swing.thetaZ * cy
            prop.userData.api.setSwing(localRx, localRz)
            alignAnchorTo(prop, grip, stage, e.propGrip, _qYaw)
        elif pendulum:
            _eSwing.set(swing.thetaX, yaw, swing.thetaZ, "XZY")
            _qSwing.setFromEuler(_eSwing)
            alignAnchorTo(prop, grip, stage, e.propGrip, _qSwing)
        else:
            alignAnchorTo(prop, grip, stage, e.propGrip, _qYaw)
        setHeld(prop, True)

        # Resolve wrist orientation only after the prop has its pose for this frame.
        turnIntoGrip(gPose.hands[giverHand], fittedContact(giver, giverHand, section), 1 - e.away)
        turnIntoGrip(rPose.hands[receiverHand], fittedContact(receiver, receiverHand, section), glide(0.14, 0.92,
            reachLin))
        giver.applyPose(gPose)
        receiver.applyPose(rPose)

        at = stagePointOf(stage, grip)
        giverError = 0 if e.phase == "received" else giver.state.hands[giverHand].grasp.distanceTo(at)
        receiverError = 0 if e.phase == "approach" else receiver.state.hands[receiverHand].grasp.distanceTo(at.add(V(offset[0],
            offset[1], offset[2])))
        return merge(e, swing=swing, giverError=giverError, receiverError=receiverError, giverPose=gPose,
            receiverPose=rPose)

    return Obj(evaluate=evaluate, apply=apply, sharedFrames=frames.release - frames.contact + 1, frames=frames)

def carryPoint(figure, pose, hand, opts=undefined, *_):
    """Computes a comfortable side-carry stage grip point for one hand of `pose`."""
    forward, out, drop = fields(opts, forward=0.14, out=0.07, drop=0.1)
    d = figure.dims
    side = 1 if hand else -1
    return rootPoint(pose.root, side * (d.shoulderX + out * d.scale) + (pose.hips.dx or 0),
        pose.hips.dy - drop * d.scale, forward * d.scale + (pose.hips.dz or 0))

def poseCarry(figure, base, opts, *_):
    """Carries `prop` by `grip` in one hand of `base`, optionally driving coupled pendulum swing
    when `posFn` and `t` are supplied.
    """
    hand, prop, grip, point, yaw, shape, posFn, t, pendulumLength, pendulumDamping = fields(opts, hand=undefined,
        prop=undefined, grip=undefined, point=None, yaw=None, shape="handle_grip", posFn=None, t=None,
        pendulumLength=None, pendulumDamping=0.28)
    pose = clonePose(base)
    at = point or carryPoint(figure, base, hand)
    propYaw = base.root.yaw if nil(yaw) else yaw
    pose.hands[hand] = merge(pose.hands[hand], pos=at, swivel=-0.58, shape=js_at(HAND_PRESETS, shape) or shape)

    _qYaw.setFromAxisAngle(_upAxis, propYaw)
    if posFn and not nil(t):
        swing = evalCoupledPendulum(posFn, t, Obj(length=default(get(prop.userData.info,
            "pendulumLength") if nil(pendulumLength) else pendulumLength, 0.26), damping=pendulumDamping))
        if callable(get(prop.userData.api, "setSwing")):
            cy = math.cos(-propYaw)
            sy = math.sin(-propYaw)
            prop.userData.api.setSwing(swing.thetaX * cy - swing.thetaZ * sy, swing.thetaX * sy + swing.thetaZ * cy)
            alignAnchorTo(prop, grip, figure.root.parent, at, _qYaw)
        else:
            _eSwing.set(swing.thetaX, propYaw, swing.thetaZ, "XZY")
            _qSwing.setFromEuler(_eSwing)
            alignAnchorTo(prop, grip, figure.root.parent, at, _qSwing)
    else:
        alignAnchorTo(prop, grip, figure.root.parent, at, _qYaw)
    setHeld(prop, True)
    frame = gripFrame(prop, grip) if isinstance(shape, str) else None
    contact = fittedContact(figure, hand, frame)
    if contact:
        assign(pose.hands[hand], contact)
    setPoseGrip(pose, hand, bindContact(prop, hand, grip, frame))
    return pose

def posePlaceProp(figure, base, opts, *_):
    """Sets a carried prop smoothly down onto a resting surface using `evalSettleMotion`
    (velocity-matched approach + non-penetrating rim-pivot micro-settle + lantern bail clink).
    """
    hand, prop, grip, startPos, landPos, surfaceY, t, tStart, tLand, preset, yaw, floor, retract = fields(opts,
        hand=undefined, prop=undefined, grip=undefined, startPos=undefined, landPos=undefined, surfaceY=None,
        t=undefined, tStart=0, tLand=0.8, preset="lantern", yaw=0, floor=None, retract=None)
    stage = figure.root.parent
    settle = evalSettleMotion(t, Obj(preset=preset, startPos=startPos, landPos=landPos, surfaceY=js_at(landPos,
        1) if nil(surfaceY) else surfaceY, tStart=tStart, tLand=tLand))
    _eSwing.set(0, yaw, settle.rockAngle, "YXZ")
    _qSwing.setFromEuler(_eSwing)
    setStageTransform(prop, stage, V(settle.position[0], settle.position[1], settle.position[2]), _qSwing)
    if callable(get(prop.userData.api, "setSwing")):
        prop.userData.api.setSwing(0, 0)
    if callable(get(prop.userData.api, "setBail")):
        prop.userData.api.setBail(settle.bailAngle)

    released = t >= tLand
    setHeld(prop, not released)
    home = base.hands[hand].pos
    away = V(*fittedContact(figure, hand, grip).pos) if grip.node else stagePointOf(stage, grip)
    retractSeconds = planReachDuration(math.hypot(home[0] - away.x, home[1] - away.y,
        home[2] - away.z)) if nil(retract) else retract
    retractU = clamp((t - tLand) / max(0.1, retractSeconds), 0, 1) if released else 0
    pose = poseReachAndGrasp(figure, base, Obj(hand=hand, target=grip, u=1 - retractU, shape="handle_grip", lift=0.03,
        floor=floor, prop=prop, anchor=grip))
    pose.settle = settle
    return pose

def applyPlaceProp(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(posePlaceProp(figure, base, opts))

# ── Everyday Tactile Actions: Cup Sip, Conical Page Turn, Lever Pull, Door ──
def leanTrunk(pose, pitch):
    """Copy of `pose` with the trunk pitched forward from the hips and half of it returned at the neck."""
    out = clonePose(pose)
    out.spine.pitch += pitch
    out.head.pitch -= 0.5 * pitch
    if out.spineDistribution:
        out.spineDistribution.lumbar.pitch += 0.42 * pitch
        out.spineDistribution.thoracic.pitch += 0.58 * pitch
    return out

def leanForReach(figure, distance):
    """Trunk pitch that brings a point `distance` from the shoulder inside a bent-arm reach."""
    return clamp(div(1.3 * (distance - 0.93 * figure.dims.armReach), 0.46 * figure.dims.scale), 0, 0.42)

def handBasis(out, fingers):
    """Stage quaternion of a hand whose back faces `out` and whose fingers point along `fingers`."""
    y = out.clone().normalize()
    z = fingers.clone().addScaledVector(y, -fingers.dot(y)).normalize()
    return T.Quaternion().setFromRotationMatrix(_m.makeBasis(y.clone().cross(z), y, z))

def poseCupSip(figure, base, opts, *_):
    """Lifts a cup from its saucer to the lips, drinks and returns it to rest.

    The rim pivots at the lower lip (`pivotRimAtLip`) and tilts toward the face. The hand stays on its
    own side of the cup: it takes the handle when that faces the hand and the body otherwise, and it
    keeps the same hold until the cup is back.
    """
    hand, cup, home, u, floor = fields(opts, hand=undefined, cup=undefined, home=undefined, u=undefined, floor=None)
    stage = figure.root.parent
    d = figure.dims
    side = 1 if hand else -1
    # Linear phase: `evalCurvedReach` supplies the only ease of the reach.
    reach = u / 0.22 if u < 0.22 else 1 if u <= 0.82 else (1 - u) / 0.18
    carry = glide(0.22, 0.46, u) * (1 - glide(0.62, 0.82, u))
    sip = glide(0.44, 0.53, u) * (1 - glide(0.56, 0.65, u))

    # Hold, in the drinker's own horizontal frame: 0 rad is the hand side, positive turns forward.
    upright = T.Quaternion().setFromAxisAngle(_upAxis, base.root.yaw or 0)
    turned = upright.clone().invert().multiply(home.quat)
    handle = cup.userData.anchors.grip.position
    info = cup.userData.info or Obj()
    ear = V(handle.x, 0, handle.z).applyQuaternion(turned)
    earAngle = math.atan2(ear.z, side * ear.x)
    byHandle = ear.length() > 0.02 and abs(earAngle - 0.3) < 0.9
    fit = resolveDrinkHoldFit(figure, "mug", None, "handle_loop" if byHandle else "wrap_body", hand, cup)
    # Turn the wrapping thumb away from the cheek. When the ear is across
    # the cup, start farther around the wall so it stays clear of the chin.
    wrap = fit and not byHandle
    atMouth = 1.74 if wrap else 0.75
    holdAngle = 0.3
    if byHandle:
        holdAngle = earAngle
    elif wrap and abs(earAngle) > 2.6:
        holdAngle = 0.8 + wrapAngle(earAngle - pi)
    elif earAngle > 0 and earAngle < 1.75:
        holdAngle = earAngle - 1.45
    elif earAngle < -1.2:
        holdAngle = min(0.3, earAngle + 1.62) if earAngle > -1.95 else clamp(earAngle + 3.02, 0.3, 1.05)
    # High enough that the lower edge of the hand clears the saucer.
    holdY = fit.gripLocal[1] if fit else handle.y if byHandle else min(0.85 * default(info.rimY, 0.064),
        0.01 + 0.038 * d.scale)
    holdR = fit.handleOffset if fit else ear.length() if byHandle else default(info.bodyRadius, 0.038) + 0.003
    def around(angle, r=undefined, *_):
        if r is undefined:
            r = 1
        return V(side * r * math.cos(angle), 0, r * math.sin(angle))
    holdPoint = around(holdAngle, holdR).applyQuaternion(turned.clone().invert()).setY(holdY)

    setStageTransform(cup, stage, home.pos, home.quat)
    gripHome = holdPoint.clone().applyQuaternion(home.quat).add(home.pos)
    # A body grip targets the cup axis. Lean only as far as the wrist needs to reach.
    wristHome = gripHome.clone()
    if wrap:
        q = upright.clone().multiply(handBasis(_upAxis, around(holdAngle))).multiply(fit.qHandInGrip)
        x, y, z = take(fit.shape.contact, 3)
        wristHome.addScaledVector(V(-side * x, y, z).applyQuaternion(q), -figure.scale * d.handScale)
    fetch = leanForReach(figure, evalPoseHeadAndShoulders(figure, base).shoulderStage[hand].distanceTo(wristHome))
    seated = clonePose(leanTrunk(base, fetch * glide(0, 1, reach) * (1 - carry)) if fetch > 0 else base)
    tilt = 0.6 * sip
    nod = 0.4 * tilt
    seated.spine.pitch += 0.03 * carry
    seated.head.pitch -= nod

    # Cup path: straight up off the saucer, then to the lips, where the near rim stays put.
    lip = pivotRimAtLip(evalHeadStageFrame(figure, seated), Obj(qUpright=upright, follow=sip, tilt=tilt - nod,
        rimY=default(info.rimY, 0.064), rimRadius=default(info.rimRadius, 0.041)))
    # On the way the cup turns until the hand is in front of its shoulder side, clear of the cheek.
    spin = T.Quaternion().setFromAxisAngle(_upAxis, -side * (atMouth - holdAngle) * carry)
    quat = upright.clone().slerp(lip.quat, carry).multiply(spin).multiply(turned)
    pos = home.pos.clone().lerp(lip.basePos, carry)
    pos.y += 0.03 * math.sin(pi * carry)
    lifted = carry > 1e-6
    if lifted:
        setStageTransform(cup, stage, pos, quat)
    setHeld(cup, lifted)

    # The open hand comes in from its own side and a little above, and leaves the same way.
    toStage = quat.clone().multiply(turned.clone().invert())
    out = around(holdAngle).applyQuaternion(toStage)
    apart = 1 - glide(0.62, 1, reach) if wrap else 1 - glide(0.45, 0.9, reach)
    at = holdPoint.clone().applyQuaternion(quat).add(pos).addScaledVector(out, 0.07 * d.scale * apart)
    at.y += 0.05 * d.scale * apart
    pose = poseReachAndGrasp(figure, seated, Obj(hand=hand, target=at.toArray(), u=reach, shape=default(get(fit,
        "shape"), "cup_cradle"), 
# From below the table the hand rises before it moves in.
lift=0.03 + clamp(0.45 * (gripHome.y - base.hands[hand].pos[1]), 0,
    0.12), bow=0.014, floor=floor, prop=cup, anchor=cup.userData.anchors.grip if byHandle and not fit else cup, localPoint=None if byHandle and not fit else holdPoint.clone().divide(cup.scale).toArray()))
    # Swing the elbow out as the wrist crosses the desk edge. Let the
    # floor take over gradually once the sleeve is above the worktop.
    if fit and not nil(floor):
        arm = pose.hands[hand]
        swing = glide(0, 0.42, reach) * (1 - glide(0.42, 0.85, reach))
        arm.swivel = lerp(default(arm.swivel, 0), 1.22, swing)
        arm.floor = fadeFloor(base.hands[hand].floor, floor + 0.03 * d.scale, min(1, reach / 0.65), d.scale)
    # The palm keeps facing the cup axis; fingers run round the front and rise a little at the mouth.
    rise = lerp(0.1, 0.45, carry)
    fingers = around(holdAngle + 0.5 * pi).multiplyScalar(math.cos(rise)).setY(math.sin(rise))
    held = handBasis(_upAxis.clone().applyQuaternion(toStage), out).multiply(fit.qHandInGrip) if fit else handBasis(out,
        fingers.applyQuaternion(toStage))
    pose.hands[hand].quat = [held.x, held.y, held.z, held.w]
    pose.hands[hand].hold = glide(0, 1, reach)
    # A folded forearm at the mouth needs the carried bend plane before the lift begins.
    pose.hands[hand].elbowCarry = glide(0, 1, reach)
    return pose

def applyCupSip(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseCupSip(figure, base, opts))

def poseBookTurn(figure, base, opts, *_):
    """Turns a manuscript leaf using Hong, Card, & Chen (2006) isometric conical page schedule
    (`evalConicalPageSchedule` + `evalConicalPageCorner`). Synchronises fingertip IK with
    `createManuscriptFolio`'s `setPageTurn` / `setConicalPage` / `setLeaf`.
    """
    hand, book, pageTopY, halfWidth, pageHeight, u, floor, driveBook = fields(opts, hand=undefined, book=undefined,
        pageTopY=0.014, halfWidth=0.2, pageHeight=0.296, u=undefined, floor=None, driveBook=False)
    stage = figure.root.parent
    uc = clamp(u, 0, 1)
    progress = clamp((uc - 0.26) / 0.52, 0, 1)
    # Single-eased reach parameter so evalCurvedReach applies minimum-jerk ONCE (no double-ease velocity spike).
    reachU = uc / 0.26 if uc < 0.26 else 1 if uc <= 0.78 else (1 - uc) / 0.22
    headEngage = glide(0, 0.26, uc) * (1 - glide(0.78, 1, uc))

    info = get(get(book, "userData"), "info") or Obj()
    leafW = default(info.pageWidth, halfWidth)
    leafH = default(info.pageDepth, pageHeight)
    sched = evalConicalPageSchedule(progress, leafH)
    corner = evalConicalPageCorner(progress, leafW, leafH)

    if driveBook and callable(get(get(get(book, "userData"), "api"), "setConicalPage")):
        book.userData.api.setConicalPage(sched.theta, sched.rho, sched.apexY)

    # Pin fingertip target directly to the exact world coordinates of the conical leaf corner point.
    getCornerWorld = (lambda pU=undefined, *_: book.getLeafCornerWorld(pU)) if callable(get(book,
        "getLeafCornerWorld")) else (lambda pU=undefined,
        *_: book.userData.api.getLeafCornerWorld(pU)) if callable(get(get(get(book, "userData"), "api"),
        "getLeafCornerWorld")) else None

    p = undefined
    gripAnchor = None
    gripLocalPoint = None
    if getCornerWorld:
        cw = getCornerWorld(progress)
        p = V(cw[0], cw[1], cw[2]) if isinstance(cw, list) or is_view(cw) else V(get(cw, "x"), get(cw, "y"), get(cw,
            "z"))
        if get(book, "isObject3D"):
            book.updateWorldMatrix(True, True)
            gripAnchor = book
            lp = book.worldToLocal(p.clone())
            gripLocalPoint = [lp.x, lp.y, lp.z]
    else:
        book.updateWorldMatrix(True, True)
        turningLeaf = get(get(get(book, "userData"), "anchors"), "turningLeaf") or None
        pageCorner = get(get(get(book, "userData"), "anchors"), "pageCorner") or None
        if turningLeaf:
            local = V(corner[0], max(0, corner[2]), leafH * 0.5 - corner[1])
            p = turningLeaf.localToWorld(local.clone())
            if driveBook and pageCorner:
                gripAnchor = pageCorner
            else:
                gripAnchor = turningLeaf
                gripLocalPoint = [local.x, local.y, local.z]
        else:
            baseTop = default(info.pageTop, pageTopY)
            local = V(corner[0], baseTop + 0.0012 + max(0, corner[2]), leafH * 0.5 - corner[1])
            p = book.localToWorld(local.clone())
            gripAnchor = book
            gripLocalPoint = [local.x, local.y, local.z]
    if stage:
        stage.worldToLocal(p)

    # Lean until the farther page corner is inside a bent-arm reach. One lean serves the whole turn.
    shoulder = evalPoseHeadAndShoulders(figure, base).shoulderStage[hand]
    far = shoulder.distanceTo(p)
    if getCornerWorld:
        for end in [0, 1]:
            c = getCornerWorld(end)
            q = V(c[0], c[1], c[2]) if isinstance(c, list) or is_view(c) else V(get(c, "x"), get(c, "y"), get(c, "z"))
            if stage:
                stage.worldToLocal(q)
            far = max(far, shoulder.distanceTo(q))
    lean = leanForReach(figure, far)
    seated = leanTrunk(base, lean * glide(0, 1, reachU)) if lean > 0 else base

    fits = handFits(figure)
    if not fits.leaf:
        fits.leaf = fitPinchGrasp(Obj(figure=figure, thickness=0.00015, size=[0.018, 0.022], style="precision"))
    from_ = base.hands[hand]
    scale = figure.dims.scale
    # Clear the desk edge on the way out of the lap and on the return.
    lift = 0.02 if nil(floor) else 0.06 + div(max(0, floor - from_.pos[1]) * 0.5, scale)
    pose = poseReachAndGrasp(figure, seated, Obj(hand=hand, target=p.toArray(), u=reachU, shape=fits.leaf.shape, 
# Limit the pinch aperture to what the shorter release phase can close.
duration=0.22 * MOTION_TIMING.poseBookTurn.min, lift=lift, bow=0.012, floor=floor, prop=book, anchor=gripAnchor, localPoint=gripLocalPoint))
    if not nil(floor) and reachU > 0:
        h = pose.hands[hand]
        # Swing the elbow out before the floor lifts it. The cross-body approach
        # needs a wider arc than the return from the near corner.
        direction = p.clone().sub(shoulder)
        lateral = direction.x * math.cos(base.root.yaw) - direction.z * math.sin(base.root.yaw)
        crossBody = glide(0, 0.25 * scale, -lateral if hand else lateral)
        open = 0.26 * crossBody * (1 - glide(0.35, 1, reachU))
        # Give both elbow turns the same time, including the shorter release.
        phaseSeconds = (0.26 if uc < 0.26 else 0.22) * MOTION_TIMING.poseBookTurn.min
        h.swivel = lerp(default(from_.swivel, 0), 1.05 + open if isRelaxedArm(figure) else -1.52 - open, glide(0, 0.30,
            reachU * phaseSeconds))
        h.floor = fadeFloor(from_.floor, floor + 0.04 * scale, reachU / 0.68, scale)
        # Point the fingers across the spread so the wrist stays on the reader's side.
        aim = handBasis(_upAxis, direction)
        w = glide(0, 1, reachU)
        h.quat = T.Quaternion().fromArray(from_.quat).slerp(aim, w).toArray() if truthy(from_.quat) else aim.toArray()
        h.hold = lerp(default(from_.hold, 1) if truthy(from_.quat) else 0, 1, w)
    pose.leaf = sched.rho
    pose.pageProgress = progress
    pose.pageSchedule = sched
    pose.head.pitch += 0.05 * headEngage
    return pose

def applyBookTurn(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseBookTurn(figure, base, opts))

def poseLeverPull(figure, base, opts, *_):
    """Drives a mechanical lever or crank: supports both discrete preload/breakaway/detent pulls
    (`u` in [0, 1] evaluated via `evalLeverPull`) AND direct rotary `value` overrides (such as
    continuous hand cranks). Moves the mechanism first so arm IK lands on the grip with zero slip.
    """
    hand, grip, prop, obj, drive, value, u, startAngle, endAngle, engage, shape, floor = fields(opts, hand=undefined,
        grip=undefined, prop=None, obj=None, drive=None, value=None, u=None, startAngle=-0.61, endAngle=0.61, engage=1,
        shape="lever_pull", floor=None)
    leverState = None
    driveVal = value
    if not nil(u):
        leverState = evalLeverPull(u, Obj(startAngle=startAngle, endAngle=endAngle))
        if nil(driveVal):
            driveVal = leverState.angle
    if drive and not nil(driveVal):
        drive(driveVal)
    grip.updateWorldMatrix(True, False)
    pose = poseReachAndGrasp(figure, base, Obj(hand=hand, target=grip, u=engage, shape=shape, lift=0.03, bow=0.015,
        floor=None if nil(floor) else floor + 0.009 * figure.dims.scale, prop=obj or prop or resolvePropOwner(grip),
        anchor=grip))
    if shape == "handle_grip" and isRelaxedArm(figure):
        pose.hands[hand].swivel += 0.30 * glide(0, 0.45, engage)
    tensionLean = 0.04 * leverState.tension if leverState else 0
    pose.spine.pitch += 0.04 * glide(0, 1, engage) + tensionLean
    pose.leverState = leverState
    return pose

def applyLeverPull(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseLeverPull(figure, base, opts))

def poseDoorAction(figure, base, opts, *_):
    """Opens or closes a hinged door using `evalDoorSwing` (handle pre-turn detent -> smooth swing ->
    subtle open settle, or two-speed hydraulic closer on `'close'`). Drives both leaf and handle
    before solving the hand onto the moving lever grip (`0.000 mm` grip slip).
    Stand on the latch side, 0.4 to 0.6 m from the closed leaf and clear of its swing: the hand
    follows the lever wherever it goes.
    """
    hand, door, handle, u, open, mode, duration = fields(opts, hand=undefined, door=undefined, handle="handleFront",
        u=undefined, open=1, mode="open", duration=1.2)
    uc = clamp(u, 0, 1)
    maxAngle = default(get(door.userData.info, "maxAngle"), 96 * pi / 180) * open
    swingU = clamp((uc - 0.22) / 0.54, 0, 1)
    doorState = evalDoorSwing(swingU * duration, Obj(mode=mode, tStart=0, duration=duration, openAngle=max(0.1,
        maxAngle)))
    # Linear phase: `evalCurvedReach` supplies the only ease of the reach.
    engage = uc / 0.25 if uc < 0.25 else 1 if uc <= 0.75 else (1 - uc) / 0.25

    api = door.userData.api
    def setDoor(angle, handleAngle=undefined):
        if callable(get(api, "setDoorState")):
            api.setDoorState(angle, handleAngle)
        else:
            api.setOpen(angle / max(1e-4, default(get(door.userData.info, "maxAngle"), 1.675)))
    def drive(*_):
        return setDoor(doorState.doorAngle, doorState.handleAngle)

    # A lever beyond a bent-arm reach is met with the trunk, not with a locked elbow.
    grip = door.userData.anchors[handle]
    def shoulderGap(pose, point):
        return evalPoseHeadAndShoulders(figure, pose).shoulderStage[hand].distanceTo(point)
    def leanAt(angle):
        setDoor(angle, 0)
        point = figure.stagePoint(grip)
        gap = shoulderGap(base, point)
        first = leanForReach(figure, gap)
        if first <= 0:
            return 0
        # One secant step: how much a lean gains depends on the lever height.
        gain = max(0.05, div(gap - shoulderGap(leanTrunk(base, first), point), first))
        return clamp((gap - 0.93 * figure.dims.armReach) / gain, 0, 0.6)
    swung = clamp(doorState.doorAngle / max(0.1, maxAngle))
    lean = lerp(leanAt(0), leanAt(max(0.1, maxAngle)), swung)

    pose = poseLeverPull(figure, leanTrunk(base, lean * glide(0, 1, engage)) if lean > 0 else base, Obj(hand=hand,
        prop=door, grip=grip, drive=drive, value=0, engage=engage, shape="handle_grip"))
    # A high handle draws the shoulder around with the opening leaf.
    if isRelaxedArm(figure):
        height = div(figure.stagePoint(grip).y - base.root.y - base.hips.dy, figure.dims.scale)
        turn = (1 if hand else -1) * 0.22 * glide(0.10, 0.20, height) * glide(0.30, 1, swung)
        pose.spine.yaw += turn
        if pose.spineDistribution:
            pose.spineDistribution.thoracic.yaw += turn
    doorTotalDur = max(1.2, duration / 0.54)
    bRx = base.root.x if truthy(base.root.x) else 0
    bRy = (base.root.y if truthy(base.root.y) else 0) + (get(base.hips, "dy") or figure.dims.hipRest)
    bRz = base.root.z if truthy(base.root.z) else 0
    bYaw = base.root.yaw or 0
    bSn = math.sin(bYaw)
    bCs = math.cos(bYaw)
    reachDir = 1 if hand else -1
    effLean = max(lean, 0.08)
    def fn(tauSec=undefined, scratch=undefined, *_):
        uTau = clamp(tauSec / doorTotalDur, 0, 1)
        eng = uTau / 0.25 if uTau < 0.25 else 1 if uTau <= 0.75 else (1 - uTau) / 0.25
        swU = clamp((uTau - 0.22) / 0.54, 0, 1)
        ln = effLean * glide(0, 1, eng)
        swingYaw = reachDir * 0.14 * math.sin(pi * swU)
        lz = 0.22 * figure.dims.scale * math.sin(ln)
        o = scratch or Obj(x=0, y=0, z=0, yaw=0)
        o.x = bRx + lz * bSn
        o.y = bRy - 0.22 * figure.dims.scale * (1 - math.cos(ln))
        o.z = bRz + lz * bCs
        o.yaw = bYaw + swingYaw
        if truthy(o.pos):
            put(o.pos, 0, o.x)
            put(o.pos, 1, o.y)
            put(o.pos, 2, o.z)
        return o
    pose.garmentLag = clothSwingForFigure(figure, fn, uc * doorTotalDur, Obj(dt=1 / 60))
    pose.doorState = doorState
    return pose

def applyDoorAction(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseDoorAction(figure, base, opts))

def poseSilentDialogue(figures, bases, opts, *_):
    """Living multi-figure background conversation with turn-taking speaker gestures and attentive
    listener nodding.
    """
    t, seed, turnSeconds, amp = fields(opts, t=undefined, seed="dialogue", turnSeconds=6, amp=1)
    n = len(figures)
    turn = math.floor(div(t, turnSeconds))
    frac = div(t, turnSeconds) - turn
    def speakerOf(k):
        h = js_rem(math.floor(hash01(seed, k) * n), n)
        prev = js_rem(math.floor(hash01(seed, k - 1) * n), n)
        return js_rem(h + 1, n) if n > 1 and h == prev else h
    now = speakerOf(turn)
    before = speakerOf(turn - 1)
    w = glide(0, 0.16, frac)

    def fn(figure, i):
        base = bases[i]
        d = figure.dims
        def yawTo(j):
            return 0 if j == i else wrapAngle(math.atan2(bases[j].root.x - base.root.x,
                bases[j].root.z - base.root.z) - base.root.yaw)
        def target(s, *_):
            return clamp(yawTo(js_rem(i + 1, n) if s == i else s), -0.9, 0.9)
        partnerYaw = lerp(target(before), target(now), w)
        speaking = lerp(1 if before == i else 0, 1 if now == i else 0, w)
        seated = base.hips.dy < d.hipStand * 0.8
        opts = Obj(seed=figure.name, amp=amp, partnerYaw=partnerYaw, scale=d.scale)
        sp = evalIdleProfile("conversation_speaker", t, opts)
        ls = evalIdleProfile("conversation_listener", t, opts)
        def mixNum(a, b=undefined):
            return lerp(b, a, speaking)
        pose = clonePose(base)

        for key in ["pitch", "yaw", "roll"]:
            pose.spine[key] += mixNum(sp.torso[key], ls.torso[key])
            pose.head[key] += mixNum(sp.head[key], ls.head[key])
        pose.chestLift += mixNum(sp.torso.chestLift, ls.torso.chestLift)
        if not seated:
            pose.hips.dx += mixNum(sp.weightShift, ls.weightShift)

        hand = 1 if sp.persona.dominantHand == "left" else 0
        g = speaking * sp.habits.primary
        side = 1 if hand else -1
        if g > 1e-4:
            h = pose.hands[hand]
            beat = 0.02 * math.sin(tau * 1.3 * sp.habits.primaryU * 3)
            lift = rootPoint(base.root, side * 0.2 * d.scale, base.hips.dy + (0.24 + beat) * d.scale,
                (base.hips.dz or 0) + 0.3 * d.scale)
            pose.hands[hand] = merge(h, pos=[lerp(v, lift[q], g) for q, v in enumerate(h.pos)],
                shape=blendHandShape(h.shape, HAND_PRESETS.open_gesture, g), roll=lerp(h.roll or 0, 0.9, g),
                swivel=lerp(default(h.swivel, -0.72), -0.62, g))
        return pose
    return map_with(figures, fn)

def applySilentDialogue(figures=undefined, bases=undefined, opts=undefined, *_):
    return [figures[i].applyPose(pose) for i, pose in enumerate(poseSilentDialogue(figures, bases, opts))]

# ── Expressive Organic Gaze, Inspection, Contemplation, Gesture, Lean, Book & Pacing ──
_fkEuler = T.Euler(0, 0, 0, "YXZ")
_fkQuatH = T.Quaternion()
_fkQuatL = T.Quaternion()
_fkQuatT = T.Quaternion()
_fkQuatC = T.Quaternion()
_fkQuatHd = T.Quaternion()
_fkQuatTorso = T.Quaternion()
_fkMatRoot = T.Matrix4()
_fkMatBody = T.Matrix4()
_fkMatM = T.Matrix4()
_fkMatMInv = T.Matrix4()
_fkMatHips = T.Matrix4()
_fkMatLumb = T.Matrix4()
_fkMatThor = T.Matrix4()
_fkMatCerv = T.Matrix4()
_fkMatHead = T.Matrix4()
_fkMatTmp = T.Matrix4()
_fkScaleV = V()
_fkPosV = V()
_fkZero = V(0, 0, 0)
_fkFwd = V(0, 0, 1)
_fkSpineOut = Obj(lumbar=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), thoracic=Obj(pitch=0, yaw=0, roll=0,
    phaseOffset=0), cervical=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), lumbarYawClamped=False)
_fkSpineLegacy = Obj(gazeStabilize=0, pitchWeights=[0.42, 0.58, 0.0], yawWeights=[0.14, 0.86, 0.0], rollWeights=[0.35,
    0.65, 0.0], cervicalCoupling=0)
_swOrig = [0, 0, 0]
_swTgt = [0, 0, 0]
_swIkOut = Obj(mid=[0, 0, 0], end=[0, 0, 0], upperDir=[0, 0, 0], lowerDir=[0, 0, 0], bendDir=[0, 0, 0], rawDist=0,
    effDist=0, upperAngle=0, hingeAngle=0, softClamped=False)
_swOriginV = V()
_swGoalV = V()
_swWristV = V()
_swEffV = V()
_swMidV = V()
_swTmpV = V()
_swEndQ = T.Quaternion()
_swGraspEuler = T.Euler(0, 0, 0, "XYZ")

def softClamp(x, lim, *_):
    cap = max(1e-5, abs(lim))
    knee = 0.8 * cap
    ax = abs(x)
    if ax <= knee:
        return x
    rem = cap - knee
    return sign(x) * (knee + rem * math.tanh(div(ax - knee, rem)))

def resolveStageTarget(figure, target, out=undefined):
    if out is undefined:
        out = V()
    if not truthy(target):
        return None
    if get(target, "isObject3D"):
        return figure.stagePoint(target, out)
    if isinstance(target, list) or is_view(target):
        if len(target) == 2:
            return out.set(target[0], 0, target[1])
        return out.set(target[0], target[1], target[2])
    if is_finite(get(target, "x")) and is_finite(get(target, "z")):
        return out.set(get(target, "x"), get(target, "y") if is_finite(get(target, "y")) else 0, get(target, "z"))
    return None

def evalPoseHeadAndShoulders(figure, pose):
    """Pure zero-GC forward kinematics for a pose's thoracic shoulders and head frame,
    matching `figures.js` (`applyPose`) identically without touching the scene graph.
    """
    s = figure.dims.scale
    r = pose.root
    h = pose.hips
    sp = pose.spine
    hd = pose.head

    _fkEuler.set(0, r.yaw or 0, 0, "YXZ")
    _fkQuatH.setFromEuler(_fkEuler)
    _fkMatRoot.compose(_fkPosV.set(r.x if truthy(r.x) else 0, r.y if truthy(r.y) else 0, r.z if truthy(r.z) else 0),
        _fkQuatH, _one)
    _fkMatBody.compose(_fkZero, _fkQuatL.identity(), _fkScaleV.set(s, s, s))
    _fkMatM.multiplyMatrices(_fkMatRoot, _fkMatBody)
    _fkMatMInv.copy(_fkMatM).invert()

    _fkEuler.set(h.pitch or 0, h.yaw or 0, h.roll or 0, "YXZ")
    _fkQuatH.setFromEuler(_fkEuler)
    _fkMatHips.compose(_fkPosV.set(div(h.dx or 0, s), div(h.dy or 0, s), div(h.dz or 0, s)), _fkQuatH, _one)

    dist = pose.spineDistribution or distributeSpine(sp.pitch or 0, sp.yaw or 0, sp.roll or 0, _fkSpineLegacy,
        _fkSpineOut)
    _fkEuler.set(dist.lumbar.pitch or 0, dist.lumbar.yaw or 0, dist.lumbar.roll or 0, "YXZ")
    _fkQuatL.setFromEuler(_fkEuler)
    _fkMatLumb.compose(_fkZero, _fkQuatL, _one)

    _fkEuler.set(dist.thoracic.pitch or 0, dist.thoracic.yaw or 0, dist.thoracic.roll or 0, "YXZ")
    _fkQuatT.setFromEuler(_fkEuler)
    _fkMatThor.compose(_fkPosV.set(0, RIG.lumbarY + div(pose.chestLift or 0, s), 0), _fkQuatT, _one)

    _fkEuler.set((dist.cervical.pitch or 0) + (hd.pitch or 0) * 0.35, (dist.cervical.yaw or 0) + (hd.yaw or 0) * 0.35,
        (dist.cervical.roll or 0) + (hd.roll or 0) * 0.35, "YXZ")
    _fkQuatC.setFromEuler(_fkEuler)
    _fkMatCerv.compose(_fkPosV.set(0, RIG.cervicalY, 0.004), _fkQuatC, _one)

    _fkEuler.set((hd.pitch or 0) * 0.65, (hd.yaw or 0) * 0.65, (hd.roll or 0) * 0.65, "YXZ")
    _fkQuatHd.setFromEuler(_fkEuler)
    _fkMatHead.compose(_fkPosV.set(0, RIG.headFromCervicalY, 0.004), _fkQuatHd, _one)

    # Body-local matrices for thoracic and head.
    _fkMatTmp.multiplyMatrices(_fkMatHips, _fkMatLumb)
    _fkMatThor.premultiply(_fkMatTmp)
    _fkMatCerv.premultiply(_fkMatThor)
    _fkMatHead.premultiply(_fkMatCerv)

    _fkQuatTorso.copy(_fkQuatH).multiply(_fkQuatL).multiply(_fkQuatT)

    toChest = _fkMatTmp.multiplyMatrices(_fkMatM, _fkMatThor).invert()
    shRBody = shoulderSocket(V(), figure.dims, pose, 0, toChest).applyMatrix4(_fkMatThor)
    shLBody = shoulderSocket(V(), figure.dims, pose, 1, toChest).applyMatrix4(_fkMatThor)
    shRStage = shRBody.clone().applyMatrix4(_fkMatM)
    shLStage = shLBody.clone().applyMatrix4(_fkMatM)
    headStageMat = T.Matrix4().multiplyMatrices(_fkMatM, _fkMatHead)
    headStagePos = V(0, 0, 0).applyMatrix4(headStageMat)

    return Obj(mLocal=_fkMatM.clone(), mInv=_fkMatMInv.clone(), torsoQuat=_fkQuatTorso.clone(), shoulderBody=[shRBody,
        shLBody], shoulderStage=[shRStage, shLStage], headBodyMat=_fkMatHead.clone(), headStageMat=headStageMat,
        headStagePos=headStagePos)

def evalArmSolvedBody(originBody, goalBody, torsoQuat, arm, swivelParam, roll, shape, floorBody, outMid=undefined, *_):
    """Evaluates the exact solved elbow body-local coordinates for one arm matching `figures.js`,
    used by `posePonderChin` to ground elbows cleanly on `supportY` or support them under the
    opposite forearm with sub-millimetre accuracy across arbitrary body heights.
    """
    if outMid is undefined:
        outMid = V()
    side, l1, l2 = arm.side, arm.l1, arm.l2
    softZone = 0.004 * (l1 + l2)
    shp = resolveHandShape(shape)
    _swGraspEuler.set(shp.wristPitch or 0, -side * (shp.wristYaw or 0), 0, "XYZ")
    _swTmpV.set(shp.grasp[0], shp.grasp[1], shp.grasp[2]).applyEuler(_swGraspEuler)
    gx = _swTmpV.x
    gy = _swTmpV.y
    gz = _swTmpV.z

    _swOriginV.copy(originBody)
    _swGoalV.copy(goalBody)
    _swWristV.copy(goalBody)
    put(_swOrig, 0, originBody.x)
    put(_swOrig, 1, originBody.y)
    put(_swOrig, 2, originBody.z)

    swivelRad = -side * (0.28 + swivelParam)

    def solveOne(targetVec):
        put(_swTgt, 0, targetVec.x)
        put(_swTgt, 1, targetVec.y)
        put(_swTgt, 2, targetVec.z)
        solve2BoneSoftIK(_swOrig, _swTgt, l1, l2, swivelRad, Obj(limbType="arm", torsoQuat=torsoQuat,
            softZone=softZone), _swIkOut)
        _swEffV.set(_swIkOut.end[0], _swIkOut.end[1], _swIkOut.end[2])
        _swMidV.set(_swIkOut.mid[0], _swIkOut.mid[1], _swIkOut.mid[2])
        arm.resolveElbow(_swOriginV, _swEffV, torsoQuat, _swIkOut.bendDir, swivelParam, floorBody, _swMidV)

    for pass_ in range(3):
        solveOne(_swWristV)
        _swTmpV.subVectors(_swEffV, _swMidV).normalize()
        _swEndQ.setFromUnitVectors(_fkFwd, _swTmpV)
        if roll:
            _swEndQ.multiply(_qSwing.setFromAxisAngle(_fkFwd, side * roll))
        _swWristV.copy(_swGoalV).sub(_swTmpV.set(gx, gy, gz).applyQuaternion(_swEndQ))
    solveOne(_swWristV)
    return outMid.copy(_swMidV)

def solveElbowSwivelForY(originBody, goalBody, torsoQuat, arm, roll, shape, floorBody, targetElbowBodyY, minOutX=-0.08):
    N = 40
    loAll = -2.2
    hiAll = 1.8
    midOut = V()
    bestSwivel = -1.0
    bestErr = math.inf
    bracketA = None
    bracketB = None
    prevSw = loAll
    prevErr = math.nan
    prevValid = False

    for i in range(N + 1):
        sw = loAll + (hiAll - loAll) * i / N
        evalArmSolvedBody(originBody, goalBody, torsoQuat, arm, sw, roll, shape, floorBody, midOut)
        forwardAndOutward = midOut.z >= originBody.z + 0.02 and arm.side * (midOut.x - originBody.x) >= minOutX
        err = midOut.y - targetElbowBodyY
        absErr = abs(err)
        if forwardAndOutward and absErr < bestErr:
            bestErr = absErr
            bestSwivel = sw
        if i > 0 and forwardAndOutward and prevValid and is_finite(prevErr) and prevErr * err <= 0:
            bracketA = prevSw
            bracketB = sw
            break
        prevSw = sw
        prevErr = err
        prevValid = forwardAndOutward

    if not nil(bracketA) and not nil(bracketB):
        a = bracketA
        b = bracketB
        evalArmSolvedBody(originBody, goalBody, torsoQuat, arm, a, roll, shape, floorBody, midOut)
        fa = midOut.y - targetElbowBodyY
        for k in range(14):
            m = 0.5 * (a + b)
            evalArmSolvedBody(originBody, goalBody, torsoQuat, arm, m, roll, shape, floorBody, midOut)
            fm = midOut.y - targetElbowBodyY
            if abs(fm) < 1e-5:
                bestSwivel = m
                break
            if fa * fm <= 0:
                b = m
            else:
                a = m
                fa = fm
            bestSwivel = m
    elif minOutX > -0.075:
        return solveElbowSwivelForY(originBody, goalBody, torsoQuat, arm, roll, shape, floorBody, targetElbowBodyY,
            -0.08)
    return bestSwivel

def poseTurnHeadGaze(figure, base, opts=undefined, *_):
    """Smooth, anatomically clamped gaze tracking toward any 3D stage/world point `target`
    (`[x, y, z]`, `{ x, y, z }`, or `Object3D`) with coupled cervical-thoracic distribution
    (head leads, upper spine shares `thoraxShare` within White & Panjabi safe limits).
    """
    target, weight, maxYaw, maxPitch, thoraxShare = fields(opts, target=undefined, weight=1, maxYaw=0.72, maxPitch=0.38,
        thoraxShare=0.28)
    out = clonePose(base)
    w = clamp(weight, 0, 1)
    if w <= 0 or not target:
        return out

    tgt = resolveStageTarget(figure, target, V())
    if not tgt:
        return out

    fk = evalPoseHeadAndShoulders(figure, base)
    dx = tgt.x - fk.headStagePos.x
    dy = tgt.y - fk.headStagePos.y
    dz = tgt.z - fk.headStagePos.z
    horiz = math.hypot(dx, dz)
    if math.hypot(dx, dy, dz) < 1e-6:
        return out

    r = base.root
    safeMaxYaw = clamp(maxYaw, 0.05, 1.25)
    safeMaxPitch = clamp(maxPitch, 0.05, 0.78)
    tShare = clamp(thoraxShare, 0, 0.52)

    # Stage yaw toward target relative to root + pelvis heading; +pitch looks downward (-dy).
    rawYaw = wrapAngle(math.atan2(dx, dz) - ((r.yaw or 0) + (base.hips.yaw or 0)))
    rawPitch = math.atan2(-float(dy), max(1e-4, horiz)) - (base.hips.pitch or 0)

    clampedYaw = softClamp(rawYaw, safeMaxYaw)
    clampedPitch = softClamp(rawPitch, safeMaxPitch)

    baseSpineYaw = base.spine.yaw or 0
    baseSpinePitch = base.spine.pitch or 0
    baseHeadYaw = base.head.yaw or 0
    baseHeadPitch = base.head.pitch or 0

    deltaYaw = wrapAngle(clampedYaw - (baseSpineYaw + baseHeadYaw))
    deltaPitch = clampedPitch - (baseSpinePitch + baseHeadPitch)

    # Coupled cervical-thoracic share: head leads while upper spine contributes `thoraxShare`.
    addSpineYaw = clamp(deltaYaw * tShare, -0.42, 0.42)
    addHeadYaw = deltaYaw - addSpineYaw
    addSpinePitch = clamp(deltaPitch * (tShare * 0.42), -0.22, 0.22)
    addHeadPitch = deltaPitch - addSpinePitch
    addHeadRoll = clamp(addHeadYaw * 0.055, -0.075, 0.075)

    out.spine.yaw = baseSpineYaw + addSpineYaw * w
    out.spine.pitch = baseSpinePitch + addSpinePitch * w
    out.head.yaw = baseHeadYaw + addHeadYaw * w
    out.head.pitch = baseHeadPitch + addHeadPitch * w
    out.head.roll = (base.head.roll or 0) + addHeadRoll * w

    # Enforce White & Panjabi 3-bone spine allocation (+/- 8 deg lumbar facet yaw cap).
    gazeDist = distributeSpine(out.spine.pitch, out.spine.yaw, out.spine.roll or 0, Obj(gazeStabilize=0,
        pitchWeights=[0.34, 0.66, 0.0], yawWeights=[0.12, 0.88, 0.0], rollWeights=[0.35, 0.65, 0.0],
        cervicalCoupling=0))
    if base.spineDistribution:
        bd = base.spineDistribution
        out.spineDistribution = Obj(lumbar=Obj(pitch=lerp(bd.lumbar.pitch or 0, gazeDist.lumbar.pitch, w),
            yaw=lerp(bd.lumbar.yaw or 0, gazeDist.lumbar.yaw, w), roll=lerp(bd.lumbar.roll or 0, gazeDist.lumbar.roll,
            w)), thoracic=Obj(pitch=lerp(bd.thoracic.pitch or 0, gazeDist.thoracic.pitch, w),
            yaw=lerp(bd.thoracic.yaw or 0, gazeDist.thoracic.yaw, w), roll=lerp(bd.thoracic.roll or 0,
            gazeDist.thoracic.roll, w)), cervical=Obj(pitch=lerp(bd.cervical.pitch or 0, gazeDist.cervical.pitch, w),
            yaw=lerp(bd.cervical.yaw or 0, gazeDist.cervical.yaw, w), roll=lerp(bd.cervical.roll or 0,
            gazeDist.cervical.roll, w)))
    else:
        out.spineDistribution = gazeDist
    return out

def applyTurnHeadGaze(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseTurnHeadGaze(figure, base, opts))

def poseInspectObject(figure, base, opts=undefined, *_):
    """Organic inquisitive object inspection: figure leans gently forward, tracks `target`
    with coupled cervical-thoracic gaze, and lifts one hand along a curved minimum-jerk
    trajectory to a comfortable examining distance (or supports `prop`/`anchor` when provided),
    with subtle breathing wrist-stabilization.
    """
    target, t, duration, hand, distance, weight, prop, anchor, floor, deskY = fields(opts, target=undefined, t=0,
        duration=4.0, hand=0, distance=0.34, weight=1, prop=None, anchor=None, floor=None, deskY=None)
    out = clonePose(base)
    w = clamp(weight, 0, 1)
    if w <= 0 or not target:
        return out

    d = figure.dims
    s = d.scale
    side = 1 if hand else -1
    dur = max(0.6, duration)
    u = clamp(t / dur, 0, 1)

    tgt = resolveStageTarget(figure, target, V())
    if not tgt:
        return out

    # Keep ungrounded free-hand inspection within <= 3.15 s at nominal duration = 4.0 s
    # so seated-at-desk inspections never violate prolonged hover limits.
    riseStart = 0.08
    riseEnd = 0.34
    holdEnd = 0.66
    retEnd = 0.92

    reachMode = "rest"
    reachLin = 0
    engage = 0
    if u <= riseStart or u >= retEnd:
        reachMode = "rest"
        reachLin = 0
        engage = 0
    elif u < riseEnd:
        reachMode = "rise"
        reachLin = div(u - riseStart, riseEnd - riseStart)
        engage = glide(riseStart, riseEnd, u)
    elif u <= holdEnd:
        reachMode = "hold"
        reachLin = 1
        engage = 1
    else:
        reachMode = "return"
        reachLin = div(u - holdEnd, retEnd - holdEnd)
        engage = 1 - glide(holdEnd, retEnd, u)
    effEngage = engage * w

    # Gentle inquisitive forward lean + subtle breathing wrist stabilization.
    bc = evalBreathCycle(t, Obj(rateHz=0.19, wristLock=True, scale=s))
    out.chestLift += bc.chestExpansion * effEngage
    out.spine.pitch = (out.spine.pitch or 0) + (0.095 + bc.thoracicPitch * 0.35) * effEngage
    out.spineDistribution = None

    # Coupled cervical-thoracic gaze tracking toward target.
    gazed = poseTurnHeadGaze(figure, out, Obj(target=tgt, weight=effEngage, maxYaw=0.72, maxPitch=0.42,
        thoraxShare=0.26))

    # Compute comfortable examining hand destination strictly within arm IK reach.
    fk = evalPoseHeadAndShoulders(figure, gazed)
    sh = fk.shoulderStage[hand]
    vecX = tgt.x - sh.x
    vecY = tgt.y - sh.y
    vecZ = tgt.z - sh.z
    distToTarget = math.hypot(vecX, vecY, vecZ)
    invDist = 1 / distToTarget if distToTarget > 1e-5 else 1
    dirX = vecX * invDist if distToTarget > 1e-5 else math.sin(base.root.yaw)
    dirY = vecY * invDist if distToTarget > 1e-5 else 0
    dirZ = vecZ * invDist if distToTarget > 1e-5 else math.cos(base.root.yaw)

    gripAnchor = anchor or default(get(get(get(prop, "userData"), "anchors"), "grip"), None)
    gripObj = prop or (resolvePropOwner(gripAnchor) if get(gripAnchor, "isObject3D") else None)
    supportingProp = bool(gripObj or gripAnchor)

    destX = undefined
    destY = undefined
    destZ = undefined
    if supportingProp:
        pPt = figure.stagePoint(gripAnchor, V()) if get(gripAnchor, "isObject3D") else tgt
        dxP = pPt.x - sh.x
        dyP = pPt.y - sh.y
        dzP = pPt.z - sh.z
        dP = math.hypot(dxP, dyP, dzP)
        maxR = d.armReach * 0.92
        kR = maxR / dP if dP > maxR and dP > 1e-5 else 1
        destX = sh.x + dxP * kR
        destY = sh.y + dyP * kR
        destZ = sh.z + dzP * kR
    else:
        comfortDist = clamp(distToTarget - clamp(distance, 0.14, 0.55) * s, 0.22 * s, d.armReach * 0.8)
        # Subtle organic inquisitive examining arc during hold so the free hand stays gently alive.
        holdU = clamp((u - riseEnd) / max(1e-4, holdEnd - riseEnd), 0, 1)
        holdEnv = math.sin(pi * holdU) ** 2
        lx = math.cos(base.root.yaw)
        lz = -math.sin(base.root.yaw)
        examLat = (0.045 * side + 0.024 * math.sin(tau * holdU)) * s * holdEnv
        examUp = (-0.02 + 0.014 * math.sin(pi * holdU)) * s * holdEnv
        destX = sh.x + dirX * comfortDist + lx * examLat
        destY = sh.y + dirY * comfortDist + examUp
        destZ = sh.z + dirZ * comfortDist + lz * examLat

    handFloor = (deskY + 0.032 * s if not nil(deskY) else base.hands[hand].floor) if nil(floor) else floor
    if not nil(handFloor) and not supportingProp:
        destY = max(destY, handFloor + 0.02 * s)

    # Clamp final destination strictly inside soft-IK comfort envelope for zero reach residual.
    rx = destX - sh.x
    ry = destY - sh.y
    rz = destZ - sh.z
    rDist = math.hypot(rx, ry, rz)
    maxR = d.armReach * (0.92 if supportingProp else 0.82)
    if rDist > maxR and rDist > 1e-5:
        k = maxR / rDist
        destX = sh.x + rx * k
        destY = sh.y + ry * k
        destZ = sh.z + rz * k

    relaxed = isRelaxedArm(figure)
    defaultSwivel = 0.18 if relaxed else -0.58
    fromHand = gazed.hands[hand]
    inspectShape = HAND_PRESETS.cup_cradle if supportingProp else blendHandShape(HAND_PRESETS.relaxed,
        HAND_PRESETS.open_gesture, 0.62)

    def buildAt(uVal, swTarget, dOut, dUp, dFwd, bowExtra, otherSwAdd):
        rMode = "rest"
        rLin = 0
        eng = 0
        if uVal <= riseStart or uVal >= retEnd:
            rMode = "rest"
            rLin = 0
            eng = 0
        elif uVal < riseEnd:
            rMode = "rise"
            rLin = div(uVal - riseStart, riseEnd - riseStart)
            eng = glide(riseStart, riseEnd, uVal)
        elif uVal <= holdEnd:
            rMode = "hold"
            rLin = 1
            eng = 1
        else:
            rMode = "return"
            rLin = div(uVal - holdEnd, retEnd - holdEnd)
            eng = 1 - glide(holdEnd, retEnd, uVal)
        ee = eng * w
        def fn():
            o2 = clonePose(base)
            bc2 = evalBreathCycle(uVal * dur, Obj(rateHz=0.19, wristLock=True, scale=s))
            o2.chestLift += bc2.chestExpansion * ee
            o2.spine.pitch = (o2.spine.pitch or 0) + (0.095 + bc2.thoracicPitch * 0.35) * ee
            o2.spineDistribution = None
            return poseTurnHeadGaze(figure, o2, Obj(target=tgt, weight=ee, maxYaw=0.72, maxPitch=0.42,
                thoraxShare=0.26))
        pPose = gazed if uVal == u else fn()

        csY = math.cos(base.root.yaw)
        snY = math.sin(base.root.yaw)
        fh = pPose.hands[hand]
        dest = [destX + (0 if supportingProp else side * dOut * csY + dFwd * snY),
            destY + (0 if supportingProp else dUp), destZ + (0 if supportingProp else -side * dOut * snY + dFwd * csY)]
        pos = fh.pos
        riseArc = [side * (0.032 + bowExtra) * s * csY + (0.022 + 0.5 * bowExtra) * s * snY,
            (0.036 + 0.35 * bowExtra) * s, -side * (0.032 + bowExtra) * s * snY + (0.022 + 0.5 * bowExtra) * s * csY]
        retArc = [side * (0.028 + bowExtra) * s * csY + (0.020 + 0.5 * bowExtra) * s * snY,
            (0.028 + 0.35 * bowExtra) * s, -side * (0.028 + bowExtra) * s * snY + (0.020 + 0.5 * bowExtra) * s * csY]
        if rMode == "rise":
            rc = evalCurvedReach(fh.pos, dest, rLin, Obj(scale=s, arcOffset=riseArc,
                duration=(riseEnd - riseStart) * dur))
            pos = [lerp(fh.pos[q], v, w) for q, v in enumerate(rc.position)]
        elif rMode == "hold":
            pos = [lerp(fh.pos[q], v, w) for q, v in enumerate(dest)]
        elif rMode == "return":
            rc = evalCurvedReach(dest, fh.pos, rLin, Obj(scale=s, arcOffset=retArc, duration=(retEnd - holdEnd) * dur))
            pos = [lerp(fh.pos[q], v, w) for q, v in enumerate(rc.position)]

        pPose.hands[hand] = merge(fh, pos=pos, floor=handFloor, quat=slice_of(fh.quat) if truthy(fh.quat) and 1
            - ee > 1e-4 else None, hold=1 - ee if truthy(fh.quat) else 0, swivel=lerp((-0.08 if relaxed else -0.65)
            if nil(fh.swivel) else fh.swivel, swTarget, ee), roll=lerp(fh.roll or 0, 0.22 if supportingProp else 0.48,
            ee), shape=blendHandShape(fh.shape, inspectShape, ee))
        if otherSwAdd:
            oth = 1 - hand
            pPose.hands[oth] = merge(pPose.hands[oth], swivel=(pPose.hands[oth].swivel or 0) + otherSwAdd * ee)
        return pPose

    chosenSw = defaultSwivel
    dOut = 0
    dUp = 0
    dFwd = 0
    bowExtra = 0
    otherSwAdd = 0

    if figure.garments:
        outl = bodyOutlineOf(figure)
        if not outl._inspectClear:
            outl._inspectClear = Map()
        key = join([hand, 1 if supportingProp else 0, iround(distance * 100), iround(base.hips.dy * 100),
            iround((tgt.x - base.root.x) * 50), iround((tgt.y - (base.root.y if truthy(base.root.y) else 0)) * 50),
            iround((tgt.z - base.root.z) * 50), iround((base.root.yaw or 0) * 20)], "|")
        cached = outl._inspectClear.get(key)
        if not cached:
            saved = clonePose(figure.pose) if figure.pose else None
            probes = [buildAt(uv, defaultSwivel, 0, 0, 0, 0, 0) for uv in [0.21, 0.50, 0.79]]
            sw = chooseActSwivel(figure, probes, hand, defaultSwivel, Obj(outline=outl, includeHand=True))
            cOut = 0
            cUp = 0
            cFwd = 0
            cBow = 0
            cOth = 0
            csY = math.cos(base.root.yaw)
            snY = math.sin(base.root.yaw)
            def fn(*_):
                nonlocal sw, cOut, cUp, cFwd, cBow, cOth
                if not supportingProp:
                    pHold = buildAt(0.50, sw, 0, 0, 0, 0, 0)
                    figure.applyPose(pHold)
                    outl.update(None, Obj(unpressed=True))
                    if armDepth(figure, hand, Obj(outline=outl, includeHand=True, from06=False,
                            skipUpdate=True)) > 0.001 * s:
                        p0 = slice_of(pHold.hands[hand].pos)
                        clearArms(figure, pHold, Obj(hands=[hand], outline=outl, gap=0.008 * s, rounds=10,
                            swivelWeight=0.015, maxAbduction=44, includeHand=True))
                        dx = pHold.hands[hand].pos[0] - p0[0]
                        dy = pHold.hands[hand].pos[1] - p0[1]
                        dz = pHold.hands[hand].pos[2] - p0[2]
                        sw = pHold.hands[hand].swivel
                        cOut = side * (dx * csY - dz * snY)
                        cUp = dy
                        cFwd = dx * snY + dz * csY
                # Check rise & return transit clearance and add smooth outward bow if needed.
                for bStep in range(6 + 1):
                    cBow = bStep * 0.016
                    worstT = -math.inf
                    for uv in [0.14, 0.21, 0.28, 0.74, 0.80, 0.86]:
                        pt = buildAt(uv, sw, cOut, cUp, cFwd, cBow, 0)
                        figure.applyPose(pt)
                        outl.update(None, Obj(unpressed=True))
                        worstT = max(worstT, armDepth(figure, hand, Obj(outline=outl, includeHand=True, from06=False,
                            signed=True, skipUpdate=True)))
                    if worstT <= -0.003 * s:
                        break
                # Keep opposite arm clear if forward lean pitches the coat toward it.
                oth = 1 - hand
                pHold2 = buildAt(0.50, sw, cOut, cUp, cFwd, cBow, 0)
                figure.applyPose(pHold2)
                outl.update(None, Obj(unpressed=True))
                if armDepth(figure, oth, Obj(outline=outl, includeHand=True, from06=False,
                        skipUpdate=True)) > 0.001 * s:
                    othSw0 = pHold2.hands[oth].swivel or 0
                    clearArms(figure, pHold2, Obj(hands=[oth], hold=[True, True], outline=outl, gap=0.006 * s, rounds=8,
                        swivelWeight=0.01, maxAbduction=44, includeHand=True))
                    cOth = (pHold2.hands[oth].swivel or 0) - othSw0
                if saved:
                    figure.applyPose(saved)
                    figure.root.updateMatrixWorld(True)
            restClothes(figure, fn)
            cached = Obj(sw=sw, dOut=cOut, dUp=cUp, dFwd=cFwd, bowExtra=cBow, otherSwAdd=cOth)
            if outl._inspectClear.size > 32:
                outl._inspectClear.clear()
            outl._inspectClear.set(key, cached)
        chosenSw = cached.sw
        dOut = cached.dOut
        dUp = cached.dUp
        dFwd = cached.dFwd
        bowExtra = cached.bowExtra
        otherSwAdd = cached.otherSwAdd

    buildAt(u, chosenSw, dOut, dUp, dFwd, bowExtra, otherSwAdd)

    if supportingProp and reachMode == "hold" and w >= GRIP_ENGAGE_THRESHOLD:
        setPoseGrip(gazed, hand, Obj(obj=gripObj or gripAnchor, hand=hand, anchor=gripAnchor or gripObj))
        gazed.wristLocked = True
    elif supportingProp:
        clearPoseGrip(gazed, hand)
    return gazed

def applyInspectObject(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseInspectObject(figure, base, opts))

def posePonderChin(figure, base, opts=undefined, *_):
    """Contemplative seated or standing hand-to-chin pose:
    - Seated with `supportY`: grounds the pondering elbow cleanly atop `supportY`
      (`elbowGap ~ 0.000 mm`, passing `no_floating_idle_hands`), cradles the chin cleanly,
      and rests the opposite hand flat on `supportY` (unless already gripping a prop).
    - Standing (`supportY == null`): cradles the chin with the pondering hand while the
      opposite forearm crosses gently beneath to support the pondering elbow.
    """
    hand, supportY, weight, t, floor = fields(opts, hand=0, supportY=None, weight=1, t=0, floor=None)
    out = clonePose(base)
    w = clamp(weight, 0, 1)
    if w <= 0:
        return out

    d = figure.dims
    s = d.scale
    r = base.root
    side = 1 if hand else -1
    other = 1 - hand
    hasSupport = not nil(supportY) and is_finite(supportY)

    # Subtle contemplative respiration (wrist-locked when grounded on desk/armrest).
    bc = evalBreathCycle(t, Obj(rateHz=0.175, wristLock=hasSupport, scale=s))
    out.chestLift += bc.chestExpansion * 0.8 * w

    targetSpinePitch = undefined
    targetHeadPitch = undefined
    targetHeadRoll = undefined
    targetHeadYaw = undefined
    if hasSupport:
        shY0 = r.y + base.hips.dy + RIG.shoulderY * s
        chinY0 = r.y + base.hips.dy + (RIG.headY - 0.12) * s
        targetElbowY = supportY + 0.028 * s
        diffRatio = div(chinY0 - targetElbowY, s)
        dropRatio = div(shY0 - targetElbowY, s)
        targetSpinePitch = clamp(0.16 + max(0, diffRatio - 0.27) * 1.35 + max(0, dropRatio - 0.24) * 0.45, 0.15, 0.38)
        targetHeadPitch = -targetSpinePitch * 0.42 + 0.08 + bc.thoracicPitch * 0.2
        targetHeadRoll = -side * 0.065
        targetHeadYaw = side * 0.04
    else:
        targetSpinePitch = (base.spine.pitch or 0) + 0.06 + bc.thoracicPitch * 0.35
        targetHeadPitch = (base.head.pitch or 0) + 0.085
        targetHeadRoll = (base.head.roll or 0) - side * 0.07
        targetHeadYaw = (base.head.yaw or 0) + side * 0.035

    # Build full-ponder posture (`w = 1`) first to compute exact chin & elbow targets without drift.
    full = clonePose(base)
    full.chestLift += bc.chestExpansion * 0.8
    full.spine.pitch = targetSpinePitch
    full.head.pitch = targetHeadPitch
    full.head.roll = targetHeadRoll
    full.head.yaw = targetHeadYaw
    full.spineDistribution = None

    out.spine.pitch = lerp(base.spine.pitch or 0, targetSpinePitch, w)
    out.head.pitch = lerp(base.head.pitch or 0, targetHeadPitch, w)
    out.head.roll = lerp(base.head.roll or 0, targetHeadRoll, w)
    out.head.yaw = lerp(base.head.yaw or 0, targetHeadYaw, w)
    out.spineDistribution = None

    fkNow = evalPoseHeadAndShoulders(figure, out)
    fkFull = evalPoseHeadAndShoulders(figure, full)
    relaxed = isRelaxedArm(figure)

    ponderShape = blendHandShape(HAND_PRESETS.relaxed, HAND_PRESETS.cup_cradle, 0.72)
    ponderRoll = 0.25
    handFloor = supportY + 0.014 * s if hasSupport else base.hands[hand].floor if nil(floor) else floor
    floorBody = div(handFloor - r.y, s) if not nil(handFloor) else None

    # Chin underside contact point in head-local coordinates: placed cleanly beneath and slightly
    # ahead of the jaw/chin so cupped fingertips cradle the chin without clipping head, neck, or chest.
    chinLocal = V(side * 0.056, -0.120, 0.148) if figure.garments else V(side * 0.045, -0.105, 0.118)
    targetSwivel = 0.34 if relaxed else -0.88
    arcOutAdd = 0.055 if figure.garments else 0
    arcFwdAdd = 0.075 if figure.garments else 0.012
    otherDeskOut = 0.225
    otherSwAdd = 0

    def solveSupportSwivel(cLocal):
        cFullStage = cLocal.clone().applyMatrix4(fkFull.headStageMat)
        cFullBody = cFullStage.clone().applyMatrix4(fkFull.mInv)
        targetElbowBodyY = div(supportY + 0.028 * s - r.y, s)
        full.hands[hand].pos = cFullStage.toArray()
        support = evalPoseHeadAndShoulders(figure, full) if figure.dims.articulated else fkFull
        return solveElbowSwivelForY(support.shoulderBody[hand], cFullBody, support.torsoQuat, figure.arms[hand],
            ponderRoll, ponderShape, floorBody, targetElbowBodyY, 0.0 if relaxed else -0.02)

    if hasSupport and not figure.garments:
        targetSwivel = solveSupportSwivel(chinLocal)

    lx = math.cos(r.yaw)
    lz = -math.sin(r.yaw)
    fx = math.sin(r.yaw)
    fz = math.cos(r.yaw)

    def applyPonderAt(pDst, wVal, fkAt, cLocal, swTarget, aOut, aFwd, oDeskOut, oSwAdd):
        chinSt = cLocal.clone().applyMatrix4(fkAt.headStageMat)
        fromH = base.hands[hand]
        arc = math.sin(pi * wVal)
        shH = fkAt.shoulderStage[hand]
        r0x = fromH.pos[0] - shH.x
        r0y = fromH.pos[1] - shH.y
        r0z = fromH.pos[2] - shH.z
        r1x = chinSt.x - shH.x
        r1y = chinSt.y - shH.y
        r1z = chinSt.z - shH.z
        len0 = got if truthy(got := math.hypot(r0x, r0y, r0z)) else 1e-4
        len1 = got_2 if truthy(got_2 := math.hypot(r1x, r1y, r1z)) else 1e-4
        v0x = r0x / len0
        v0y = r0y / len0
        v0z = r0z / len0
        v1x = r1x / len1
        v1y = r1y / len1
        v1z = r1z / len1
        omH = math.acos(clamp(v0x * v1x + v0y * v1y + v0z * v1z, -1, 1))
        wArm = wVal if hasSupport else wVal - 0.3 * wVal * (1 - wVal)
        arcArm = math.sin(pi * wArm)
        dxH = dyH = dzH = undefined
        if omH > 1e-4 and omH < pi - 1e-4:
            invSin = div(1, math.sin(omH))
            a0 = math.sin((1 - wArm) * omH) * invSin
            a1 = math.sin(wArm * omH) * invSin
            dxH = a0 * v0x + a1 * v1x
            dyH = a0 * v0y + a1 * v1y
            dzH = a0 * v0z + a1 * v1z
        else:
            dxH = lerp(v0x, v1x, wArm)
            dyH = lerp(v0y, v1y, wArm)
            dzH = lerp(v0z, v1z, wArm)
            dl = got_3 if truthy(got_3 := math.hypot(dxH, dyH, dzH)) else 1
            dxH /= dl
            dyH /= dl
            dzH /= dl
        radH = lerp(len0, len1, wArm) + (0.024 if hasSupport else 0.022 if figure.garments else -0.022) * s * arcArm
        handPos = [shH.x + dxH * radH + (side * lx * (0.036 + aOut * 0.5 if hasSupport else aOut) + fx * aFwd) * s
            * arcArm, shH.y + dyH * radH, shH.z + dzH * radH + (side * lz * (0.036 + aOut * 0.5 if hasSupport else aOut)
            + fz * aFwd) * s * arcArm]
        effFloor = (lerp(fromH.floor, handFloor, wVal) if not nil(fromH.floor) else lerp(min(fromH.pos[1],
            r.y + 0.35 * s), handFloor, wVal)) if hasSupport else handFloor
        fromSw = (-0.08 if relaxed else -0.72) if nil(fromH.swivel) else fromH.swivel
        wSw = wArm if not figure.garments else wArm * wArm * wArm if relaxed and swTarget < fromSw else 1 - (1
            - wVal) ** 4.0
        swBump = 0.24 * math.sin(pi * wArm) if figure.garments and hasSupport and relaxed and swTarget < fromSw else 0
        earlyOut = 0.042 * s * math.sin(pi * wVal) if figure.garments and not hasSupport else 0
        pDst.hands[hand] = merge(fromH, pos=[handPos[0] + side * lx * earlyOut, handPos[1],
            handPos[2] + side * lz * earlyOut], floor=effFloor, quat=slice_of(fromH.quat) if truthy(fromH.quat) and 1
            - wVal > 1e-4 else None, hold=1 - wVal if truthy(fromH.quat) else 0, swivel=lerp(fromSw, swTarget,
            wSw) + swBump, elbowCarry=fromH.elbowCarry or 0 if hasSupport or relaxed or figure.garments else glide(0,
            0.6, wVal), elbowSpread=default(fromH.elbowSpread, 0) * (1 - wVal), roll=lerp(fromH.roll or 0, ponderRoll,
            wVal), shape=blendHandShape(fromH.shape, ponderShape, wVal))

        fromOther = base.hands[other]
        if not fromOther.grip:
            if hasSupport:
                restDesk = rootPoint(r, -side * oDeskOut * figure.build * s, supportY - r.y + 0.0005, 0.36 * s)
                otherTargetFloor = supportY + 0.022 * s
                needsLift = fromOther.pos[1] < supportY - 0.02 * s
                otherFloor = lerp(fromOther.floor, otherTargetFloor,
                    wVal) if not nil(fromOther.floor) else lerp(min(fromOther.pos[1], r.y + 0.35 * s), otherTargetFloor,
                    wVal)
                deskSw = 0.14 if relaxed else -0.56
                pDst.hands[other] = merge(fromOther, pos=[lerp(fromOther.pos[0], restDesk[0],
                    wVal) - side * lx * 0.035 * s * arc, lerp(fromOther.pos[1], restDesk[1],
                    wVal) + (0.028 * s * arc if needsLift else 0), lerp(fromOther.pos[2], restDesk[2],
                    wVal) - side * lz * 0.035 * s * arc], floor=otherFloor, quat=slice_of(fromOther.quat)
                    if truthy(fromOther.quat) and 1 - wVal > 1e-4 else None, hold=1 - wVal if truthy(fromOther.quat)
                    else 0, swivel=lerp((-0.08 if relaxed else -0.58) if nil(fromOther.swivel) else fromOther.swivel,
                    deskSw + oSwAdd, wVal), roll=lerp(fromOther.roll or 0, 0, wVal),
                    shape=blendHandShape(fromOther.shape, HAND_PRESETS.rest_flat, wVal))
            elif figure.garments:
                # Keep the opposite hand naturally anchored where `base` placed it (side or lap) so it never
                # cuts through the dressed coat or thighs; only gently adjust swivel if forward pitch needs room.
                pDst.hands[other] = merge(fromOther, pos=slice_of(fromOther.pos),
                    quat=slice_of(fromOther.quat) if truthy(fromOther.quat) else None, swivel=((-0.08 if relaxed
                    else -0.72) if nil(fromOther.swivel) else fromOther.swivel) + oSwAdd * wVal)
            else:
                seatedLike = base.hips.dy < d.hipStand * 0.8
                relaxTarget = rootPoint(r, -side * 0.195 * figure.build * s, base.hips.dy + 0.06 * s,
                    0.28 * s) if seatedLike else rootPoint(r, -side * 0.212 * figure.build * s,
                    base.hips.dy - 0.252 * s, 0.052 * s)
                relaxShape = HAND_PRESETS.rest_flat if seatedLike else HAND_PRESETS.relaxed
                pDst.hands[other] = merge(fromOther, pos=[lerp(fromOther.pos[0], relaxTarget[0], wVal),
                    lerp(fromOther.pos[1], relaxTarget[1], wVal), lerp(fromOther.pos[2], relaxTarget[2], wVal)],
                    swivel=lerp((-0.58 if seatedLike else -0.72) if nil(fromOther.swivel) else fromOther.swivel,
                    -0.58 if seatedLike else -0.72, wVal), roll=lerp((0 if seatedLike else -1.32) if nil(fromOther.roll)
                    else fromOther.roll, 0 if seatedLike else -1.32, wVal), shape=blendHandShape(fromOther.shape,
                    relaxShape, wVal))

    if figure.garments:
        outl = bodyOutlineOf(figure)
        if not outl._ponderClear:
            outl._ponderClear = Map()
        key = join([hand, iround((supportY - r.y) * 200) if hasSupport else "ns", iround(base.hips.dy * 100),
            iround((base.spine.pitch or 0) * 50), iround((base.hands[hand].pos[0] - r.x) * 50)], "|")
        cached = outl._ponderClear.get(key)
        if not cached:
            saved = clonePose(figure.pose) if figure.pose else None
            headInv = T.Matrix4()
            headV = V()
            # Check hand & forearm clearance against head ellipsoid [0.10, 0.136, 0.11] and neck cylinder.
            def headNeckDepth():
                figure.root.updateMatrixWorld(True)
                headInv.copy(figure.head.matrixWorld).invert()
                worst = 0
                def checkPt(wx, wy, wz=undefined, rad=undefined):
                    nonlocal worst
                    headV.set(wx, wy, wz).applyMatrix4(headInv)
                    q = math.hypot(headV.x / 0.10, headV.y / 0.136, headV.z / 0.11)
                    dHead = (1 - q) * 0.10 * s + rad
                    if dHead > worst:
                        worst = dHead
                    if headV.y >= -0.22 and headV.y <= -0.02:
                        dNeck = (0.056 - math.hypot(headV.x, headV.z)) * s + rad
                        if dNeck > worst:
                            worst = dNeck
                rig = figure.hands[hand]
                posAttr = get(get(get(rig.mitt, "geometry"), "attributes"), "position")
                if posAttr:
                    mw = rig.mitt.matrixWorld
                    for i in irange(0, posAttr.count, 4):
                        headV.fromBufferAttribute(posAttr, i).applyMatrix4(mw)
                        checkPt(headV.x, headV.y, headV.z, 0.002 * s)
                el = figure.state.hands[hand].elbow
                wr = figure.state.hands[hand].wrist
                for i in range(1, 4 + 1):
                    f = i * 0.25
                    checkPt(lerp(el.x, wr.x, f), lerp(el.y, wr.y, f), lerp(el.z, wr.z, f), 0.040 * s)
                return worst

            bestLocal = chinLocal.clone()
            bestSw = solveSupportSwivel(bestLocal) if hasSupport else targetSwivel
            bestOut = arcOutAdd
            bestFwd = arcFwdAdd
            bestDesk = otherDeskOut
            bestOthSw = 0

            def fn(*_):
                nonlocal bestLocal, bestSw, bestOut, bestFwd, bestDesk, bestOthSw
                # 1. Choose chin position & single elbow swivel cleanly outside trunk, head, and neck.
                foundClean = False
                shifts = [[0, 0, 0], [0.010, 0, 0.012], [0.020, 0, 0.024], [0.032, 0, 0.036], [0.044, -0.008, 0.048],
                    [0.056, -0.014, 0.060]]
                bestScore = math.inf
                for dx, dy, dz in shifts:
                    cTry = V(side * (0.056 + dx), -0.120 + dy, 0.148 + dz)
                    swCands = [solveSupportSwivel(cTry)] if hasSupport else [0.18, 0.30, 0.42,
                        0.52] if relaxed else [-0.88, -0.68, -0.48, -0.28, -0.08, 0.14, 0.36]
                    for swTry in swCands:
                        pTest = clonePose(full)
                        applyPonderAt(pTest, 1, fkFull, cTry, swTry, bestOut, bestFwd, bestDesk, 0)
                        figure.applyPose(pTest)
                        outl.update(None, Obj(unpressed=True))
                        bdSigned = armDepth(figure, hand, Obj(outline=outl, includeHand=True, from06=False, signed=True,
                            skipUpdate=True))
                        bd = max(0, bdSigned + 0.004 * s)
                        hd = headNeckDepth()
                        readArmPosture(figure, hand, _armPostureBuf)
                        badP = (10 if _armPostureBuf.drawnIn > ARM_POSTURE_LIMITS.drawnIn
                            and _armPostureBuf.goesOut > ARM_POSTURE_LIMITS.goesOut else 0) + (10
                            if _armPostureBuf.raised < ARM_POSTURE_LIMITS.raised
                            and _armPostureBuf.level > ARM_POSTURE_LIMITS.level else 0) + max(0,
                            _armPostureBuf.abduction - 42) * 0.6 + max(0, _armPostureBuf.behind
                            - ARM_POSTURE_LIMITS.behind) * 5
                        sc = (bd + hd) * 1000 + badP * 20 + (dx + dz) * 15 + abs(swTry - (0.30 if relaxed
                            else -0.68)) * 0.8
                        if sc < bestScore:
                            bestScore = sc
                            bestLocal = cTry
                            bestSw = swTry
                        if bd <= 0 and hd <= 0.001 * s and badP == 0:
                            foundClean = True
                            break
                    if foundClean:
                        break

                # 2. Ensure the approach arc (including early lift w = 0.08..0.70) clears thigh and trunk smoothly.
                for stepA in range(7 + 1):
                    aO = 0.060 + stepA * 0.022
                    aF = 0.080 + stepA * 0.022
                    worstArc = -math.inf
                    for wv in [0.025, 0.08, 0.16, 0.28, 0.48, 0.72]:
                        pw = clonePose(base)
                        pw.chestLift += bc.chestExpansion * 0.8 * wv
                        pw.spine.pitch = lerp(base.spine.pitch or 0, targetSpinePitch, wv)
                        pw.head.pitch = lerp(base.head.pitch or 0, targetHeadPitch, wv)
                        pw.head.roll = lerp(base.head.roll or 0, targetHeadRoll, wv)
                        pw.head.yaw = lerp(base.head.yaw or 0, targetHeadYaw, wv)
                        pw.spineDistribution = None
                        applyPonderAt(pw, wv, evalPoseHeadAndShoulders(figure, pw), bestLocal, bestSw, aO, aF, bestDesk,
                            0)
                        figure.applyPose(pw)
                        outl.update(None, Obj(unpressed=True))
                        worstArc = max(worstArc, armDepth(figure, hand, Obj(outline=outl, includeHand=True,
                            from06=False, signed=True, skipUpdate=True)))
                    bestOut = aO
                    bestFwd = aF
                    if worstArc <= -0.003 * s:
                        break

                # 3. Ensure opposite arm stays clear of the trunk across the whole ponder.
                if not base.hands[other].grip:
                    for stepO in range(6 + 1):
                        tryDesk = 0.225 + (stepO * 0.015 if hasSupport else 0)
                        trySw = stepO * (0.14 if relaxed else -0.10)
                        worstO = 0
                        for wv in [0.35, 0.70, 1.0]:
                            pw = clonePose(base)
                            pw.chestLift += bc.chestExpansion * 0.8 * wv
                            pw.spine.pitch = lerp(base.spine.pitch or 0, targetSpinePitch, wv)
                            pw.head.pitch = lerp(base.head.pitch or 0, targetHeadPitch, wv)
                            pw.head.roll = lerp(base.head.roll or 0, targetHeadRoll, wv)
                            pw.head.yaw = lerp(base.head.yaw or 0, targetHeadYaw, wv)
                            pw.spineDistribution = None
                            applyPonderAt(pw, wv, evalPoseHeadAndShoulders(figure, pw), bestLocal, bestSw, bestOut,
                                bestFwd, tryDesk, trySw)
                            figure.applyPose(pw)
                            outl.update(None, Obj(unpressed=True))
                            worstO = max(worstO, armDepth(figure, other, Obj(outline=outl, includeHand=True,
                                from06=False, skipUpdate=True)))
                        bestDesk = tryDesk
                        bestOthSw = trySw
                        if worstO <= 0.001 * s:
                            break
                if saved:
                    figure.applyPose(saved)
                    figure.root.updateMatrixWorld(True)
            restClothes(figure, fn)

            cached = Obj(chinLocal=bestLocal.toArray(), swivel=bestSw, arcOut=bestOut, arcFwd=bestFwd,
                otherDeskOut=bestDesk, otherSwAdd=bestOthSw)
            if outl._ponderClear.size > 32:
                outl._ponderClear.clear()
            outl._ponderClear.set(key, cached)
        chinLocal = V(cached.chinLocal[0], cached.chinLocal[1], cached.chinLocal[2])
        targetSwivel = cached.swivel
        arcOutAdd = cached.arcOut
        arcFwdAdd = cached.arcFwd
        otherDeskOut = cached.otherDeskOut
        otherSwAdd = cached.otherSwAdd

    applyPonderAt(out, w, fkNow, chinLocal, targetSwivel, arcOutAdd, arcFwdAdd, otherDeskOut, otherSwAdd)
    if hasSupport:
        out.wristLocked = True
    return out

def applyPonderChin(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(posePonderChin(figure, base, opts))

def poseGestureExplain(figure, base, opts=undefined, *_):
    """Natural, grounded explanatory/lecturing gesture: open-palm lift from rest/desk ->
    calm sweeping arc -> gentle return to grounded rest strictly within `<= 3.0 s`
    (never tripping prolonged hover limits) with peak arm velocity `<= 2.5 deg/f`.
    """
    t, startTime, duration, hand, emphasis, side, deskY = fields(opts, t=undefined, startTime=0, duration=3.2, hand=0,
        emphasis=0.6, side=1, deskY=None)
    out = clonePose(base)
    d = figure.dims
    s = d.scale
    r = base.root
    handSide = 1 if hand else -1
    arcDir = handSide * (1 if side >= 0 else -1)
    emp = clamp(emphasis, 0.1, 1.0)
    hasDesk = not nil(deskY) and is_finite(deskY)

    # Ensure seated/desk resting hands stay grounded on `deskY` whenever a desk datum is supplied.
    if hasDesk:
        for i in range(2):
            h = out.hands[i]
            if not h.grip and abs(h.pos[1] - deskY) > 0.003 * s:
                sd = 1 if i else -1
                out.hands[i] = merge(h, pos=rootPoint(r, sd * 0.2 * figure.build * s, deskY - r.y + 0.0005, 0.33 * s),
                    floor=deskY + 0.032 * s, shape=HAND_PRESETS.rest_flat)
            elif nil(h.floor):
                out.hands[i] = merge(h, floor=deskY + 0.032 * s)

    # Cap active ungrounded gesture window strictly <= 2.85 s (well inside 3.0 s / 3.5 s limits)
    # centered inside `[startTime, startTime + duration]`.
    totalDur = max(0.8, duration)
    activeDur = min(totalDur, 2.85)
    pad = 0.5 * (totalDur - activeDur)
    t0 = startTime + pad
    t1 = t0 + activeDur
    if t <= t0 or t >= t1:
        return out

    u = clamp((t - t0) / activeDur, 0, 1)
    liftW = glide(0, 0.36, u) if u < 0.36 else 1 if u <= 0.68 else 1 - glide(0.68, 1, u)
    sweepW = glide(0.22, 0.78, u)
    beat = 0.016 * emp * s * math.sin(tau * u) * liftW

    restHand = out.hands[hand]
    baseY = deskY if hasDesk else base.hips.dy + 0.1 * s
    liftY = min(d.shoulderHeight - 0.04 * s, max(baseY + (0.12 + 0.08 * emp) * s,
        base.hips.dy + (0.16 + 0.07 * emp) * s))
    apexA = rootPoint(r, (handSide * 0.21 + arcDir * 0.055 * emp) * figure.build * s, liftY - r.y + beat,
        (base.hips.dz or 0) + (0.29 + 0.06 * emp) * s)
    apexB = rootPoint(r, (handSide * 0.23 + arcDir * 0.135 * emp) * figure.build * s,
        liftY - r.y - 0.022 * emp * s + beat, (base.hips.dz or 0) + (0.32 + 0.04 * emp) * s)
    arcTarget = [lerp(apexA[0], apexB[0], sweepW), lerp(apexA[1], apexB[1], sweepW), lerp(apexA[2], apexB[2], sweepW)]

    # Subtle coordinated torso/head emphasis without shifting planted feet or opposite hand.
    out.spine.yaw = (out.spine.yaw or 0) + arcDir * 0.05 * emp * liftW
    out.spine.pitch = (out.spine.pitch or 0) + 0.028 * emp * liftW
    out.head.yaw = (out.head.yaw or 0) + arcDir * 0.038 * emp * liftW
    out.head.pitch = (out.head.pitch or 0) - 0.018 * emp * liftW
    out.spineDistribution = None

    # Clamp arcTarget comfortably inside arm reach after torso update.
    fk = evalPoseHeadAndShoulders(figure, out)
    sh = fk.shoulderStage[hand]
    dx = arcTarget[0] - sh.x
    dy = arcTarget[1] - sh.y
    dz = arcTarget[2] - sh.z
    dist = math.hypot(dx, dy, dz)
    maxR = d.armReach * 0.84
    if dist > maxR and dist > 1e-5:
        k = maxR / dist
        put(arcTarget, 0, sh.x + dx * k)
        put(arcTarget, 1, sh.y + dy * k)
        put(arcTarget, 2, sh.z + dz * k)

    lx = math.cos(r.yaw)
    lz = -math.sin(r.yaw)
    relaxed = isRelaxedArm(figure)
    targetSw = 0.14 if relaxed else -0.60
    dOut = 0
    dFwd = 0
    if figure.garments:
        outl = bodyOutlineOf(figure)
        if not outl._explainClear:
            outl._explainClear = Map()
        key = join([hand, iround(emp * 20), 1 if side >= 0 else -1, iround((deskY - r.y) * 100) if hasDesk else "nd",
            iround(base.hips.dy * 100)], "|")
        cached = outl._explainClear.get(key)
        if not cached:
            def makeProbe(uP, swP):
                lw = glide(0, 0.36, uP) if uP < 0.36 else 1 if uP <= 0.68 else 1 - glide(0.68, 1, uP)
                swW = glide(0.22, 0.78, uP)
                p = clonePose(out)
                aT = [lerp(apexA[0], apexB[0], swW), lerp(apexA[1], apexB[1], swW), lerp(apexA[2], apexB[2], swW)]
                tB = math.sin(pi * lw) * 0.022 * s
                p.hands[hand] = merge(restHand, pos=[lerp(restHand.pos[0], aT[0], lw) + arcDir * lx * tB,
                    lerp(restHand.pos[1], aT[1], lw) + tB * 0.65, lerp(restHand.pos[2], aT[2], lw) + arcDir * lz * tB],
                    floor=deskY + 0.032 * s if hasDesk else restHand.floor, quat=slice_of(restHand.quat)
                    if truthy(restHand.quat) and 1 - lw > 1e-4 else None, hold=1 - lw if truthy(restHand.quat) else 0,
                    swivel=lerp((-0.08 if relaxed else -0.65) if nil(restHand.swivel) else restHand.swivel, swP, lw),
                    roll=lerp(restHand.roll or 0, 0.85 * emp, lw), shape=blendHandShape(restHand.shape,
                    HAND_PRESETS.open_gesture, lw))
                return p
            probes = [makeProbe(up, targetSw) for up in [0.22, 0.50, 0.78]]
            bestSw = chooseActSwivel(figure, probes, hand, targetSw, Obj(outline=outl, includeHand=True))
            cOut = 0
            cFwd = 0
            saved = clonePose(figure.pose) if figure.pose else None
            sn_2 = math.sin(r.yaw)
            def fn(*_):
                nonlocal bestSw, cOut, cFwd
                pMid = makeProbe(0.50, bestSw)
                figure.applyPose(pMid)
                outl.update(None, Obj(unpressed=True))
                if armDepth(figure, hand, Obj(outline=outl, includeHand=True, from06=False,
                        skipUpdate=True)) > 0.001 * s:
                    p0 = slice_of(pMid.hands[hand].pos)
                    clearArms(figure, pMid, Obj(hands=[hand], outline=outl, gap=0.008 * s, rounds=8, swivelWeight=0.015,
                        maxAbduction=44, includeHand=True))
                    dx = pMid.hands[hand].pos[0] - p0[0]
                    dz = pMid.hands[hand].pos[2] - p0[2]
                    bestSw = pMid.hands[hand].swivel
                    cOut = handSide * (dx * lx - dz * sn_2)
                    cFwd = dx * sn_2 + dz * lx
                if saved:
                    figure.applyPose(saved)
                    figure.root.updateMatrixWorld(True)
            restClothes(figure, fn)
            cached = Obj(sw=bestSw, dOut=cOut, dFwd=cFwd)
            if outl._explainClear.size > 32:
                outl._explainClear.clear()
            outl._explainClear.set(key, cached)
        targetSw = cached.sw
        dOut = cached.dOut
        dFwd = cached.dFwd

    sn = math.sin(r.yaw)
    transitBow = math.sin(pi * liftW) * 0.022 * s
    out.hands[hand] = merge(restHand, pos=[lerp(restHand.pos[0], arcTarget[0], liftW) + arcDir * lx * transitBow
        + (handSide * dOut * lx + dFwd * sn) * liftW, lerp(restHand.pos[1], arcTarget[1], liftW) + transitBow * 0.65,
        lerp(restHand.pos[2], arcTarget[2], liftW) + arcDir * lz * transitBow + (-handSide * dOut * sn + dFwd * lx)
        * liftW], floor=deskY + 0.032 * s if hasDesk else restHand.floor, quat=slice_of(restHand.quat)
        if truthy(restHand.quat) and 1 - liftW > 1e-4 else None, hold=1 - liftW if truthy(restHand.quat) else 0,
        swivel=lerp((-0.08 if relaxed else -0.65) if nil(restHand.swivel) else restHand.swivel, targetSw, liftW),
        roll=lerp(restHand.roll or 0, 0.85 * emp, liftW), shape=blendHandShape(restHand.shape,
        HAND_PRESETS.open_gesture, liftW))
    return out

def applyGestureExplain(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseGestureExplain(figure, base, opts))

def poseLeanRail(figure, base, opts=undefined, *_):
    """Organic balcony/bench/console lean with subtle hip weight shift, gentle torso pitch,
    wrist-locked breathing, and both palms resting squarely atop `railY` (`0.000 mm` slip).
    """
    railPos, railY, weight, t, handSpan, floor = fields(opts, railPos=None, railY=None, weight=1, t=0, handSpan=None,
        floor=None)
    out = clonePose(base)
    w = clamp(weight, 0, 1)
    if w <= 0:
        return out

    d = figure.dims
    s = d.scale
    r = base.root
    sn = math.sin(r.yaw)
    cs = math.cos(r.yaw)
    lx = cs
    lz = -sn

    railCenter = undefined
    if truthy(railPos):
        rp = resolveStageTarget(figure, railPos, V())
        railCenter = [rp.x, rp.y, rp.z] if rp else rootPoint(r, 0, 1.02 * s, 0.36 * s)
    else:
        railCenter = rootPoint(r, 0, 1.02 * s, 0.36 * s)
    topY = railY if not nil(railY) and is_finite(railY) else railPos[1] if isinstance(railPos,
        list) and len(railPos) >= 3 else get(railPos, "y") if not nil(get(railPos, "y")) and is_finite(get(railPos,
        "y")) else r.y + 1.02 * s

    # Determine natural forward lean adapted to rail/console height relative to shoulder height.
    dropRatio = div(d.shoulderHeight - (topY - r.y), s)
    leanPitch = clamp(0.11 + max(0, dropRatio - 0.16) * 0.82, 0.1, 0.54)

    # Subtle living hip weight shift + wrist-locked asymmetric respiration (`0.000 mm` palm slip).
    bc = evalBreathCycle(t, Obj(rateHz=0.18, wristLock=True, scale=s))
    weightShift = 0.014 * s * math.sin(tau * 0.055 * t) * w
    forwardHipShift = clamp(max(0, dropRatio - 0.32) * 0.09, 0, 0.045) * s * w
    kneeSoften = clamp(max(0, dropRatio - 0.45) * 0.08, 0, 0.032) * s * w

    out.hips.dx = (base.hips.dx or 0) + weightShift
    out.hips.dz = (base.hips.dz or 0) + forwardHipShift
    out.hips.dy = (base.hips.dy or d.hipRest) - kneeSoften
    # Ensure pelvis height respects leg-reach ceiling during forward hip shift (0.000 mm soleErr).
    maxShift = math.hypot(out.hips.dx, out.hips.dz)
    maxHipY = d.ankle + math.sqrt(max(0.01 * s * s, d.legStand ** 2 - maxShift * maxShift))
    if out.hips.dy > maxHipY:
        out.hips.dy = maxHipY

    out.chestLift += bc.chestExpansion * w
    out.spine.pitch = lerp(base.spine.pitch or 0, leanPitch + bc.thoracicPitch * 0.4, w)
    out.spine.roll = (base.spine.roll or 0) - 0.018 * math.sin(tau * 0.055 * t) * w
    out.head.pitch = lerp(base.head.pitch or 0, -leanPitch * 0.54 + 0.018 * math.sin(tau * 0.07 * t), w)
    out.head.yaw = (base.head.yaw or 0) + 0.045 * math.sin(tau * 0.042 * t + 0.6) * w
    out.spineDistribution = None

    # Resolve rail center in figure-local XZ, keeping hands comfortably reachable along the rail.
    relX = railCenter[0] - r.x
    relZ = railCenter[2] - r.z
    latLocal = relX * lx + relZ * lz
    fwdLocal = relX * sn + relZ * cs
    effFwd = clamp(fwdLocal if fwdLocal > 0.08 * s else 0.36 * s, 0.22 * s, 0.48 * s)
    effLat = clamp(latLocal, -0.14 * s, 0.14 * s)
    halfSpan = default(handSpan, 0.21) * figure.build * s
    handFloor = topY + 0.014 * s if nil(floor) else floor
    arc = math.sin(pi * w)

    fk = evalPoseHeadAndShoulders(figure, out)

    for i in range(2):
        side = 1 if i else -1
        fromH = base.hands[i]
        palm = rootPoint(r, effLat + side * halfSpan, topY - r.y + 0.0005, effFwd)

        # Verify palm sits within arm reach (preserving exact `topY + 0.0005` height on the rail).
        sh = fk.shoulderStage[i]
        dy = palm[1] - sh.y
        dx = palm[0] - sh.x
        dz = palm[2] - sh.z
        maxR = d.armReach * 0.96
        maxHorizSq = max(0.01 * s * s, maxR * maxR - dy * dy)
        horiz = math.hypot(dx, dz)
        if horiz * horiz > maxHorizSq and horiz > 1e-5:
            k = math.sqrt(maxHorizSq) / horiz
            palm[0] = sh.x + dx * k
            palm[2] = sh.z + dz * k

        # Adapt outward swivel smoothly for higher rails (shorter heights) so elbows clear
        # `railY` organically without abrupt floor-plane flips, and ramp `floor` linearly with `w`.
        targetSwivel = -0.58 - clamp((0.36 - dropRatio) * 0.55, 0, 0.32)
        restFloor = min(fromH.pos[1] + 0.12 * s, handFloor)
        effFloor = lerp(fromH.floor, handFloor, w) if not nil(fromH.floor) else lerp(restFloor, handFloor, w)

        out.hands[i] = merge(fromH, pos=[lerp(fromH.pos[0], palm[0], w) + side * lx * 0.02 * s * arc, lerp(fromH.pos[1],
            palm[1], w) + 0.028 * s * arc, lerp(fromH.pos[2], palm[2], w) + side * lz * 0.02 * s * arc], floor=effFloor,
            swivel=lerp(default(fromH.swivel, -0.65), targetSwivel, w), roll=lerp(fromH.roll or 0, 0, w),
            shape=blendHandShape(fromH.shape, HAND_PRESETS.rest_flat, w))
    out.wristLocked = True
    return out

def applyLeanRail(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseLeanRail(figure, base, opts))

# Curved reach to a book cover edge, smooth opening/closing arc driving
# `book.userData.api?.setCoverOpen?.(val)`, automatic grip binding strictly while
# engaged (`u in [0.22, 0.78]`), and clean release.
# Self-paced time of the whole action; paces the fingers of articulated hands.
BOOK_SECONDS = 3.5

def poseOpenCloseBook(figure, base, opts=undefined, *_):
    book, hand, u, mode, floor = fields(opts, book=undefined, hand=0, u=undefined, mode="open", floor=None)
    stage = figure.root.parent
    s = figure.dims.scale
    uc = clamp(u, 0, 1)
    isClose = mode == "close"

    driveProg = evalCosCruise(clamp((uc - 0.22) / 0.56, 0, 1), 0.32)
    coverVal = 1 - driveProg if isClose else driveProg
    engaged = uc >= 0.22 and uc <= 0.78

    # Always drive `setCoverOpen` unconditionally so reverse/shuffled seeks stay bit-exact.
    if callable(get(get(get(book, "userData"), "api"), "setCoverOpen")):
        book.userData.api.setCoverOpen(coverVal)
    if get(book, "isObject3D"):
        book.updateWorldMatrix(True, True)

    info = get(get(book, "userData"), "info") or Obj()
    coverAnchor = get(get(get(book, "userData"), "anchors"), "coverEdge") or get(get(get(book, "userData"), "anchors"),
        "coverGrip") or get(get(get(book, "userData"), "anchors"), "frontCover") or None

    def evalCoverEdge(val):
        if get(coverAnchor, "isObject3D"):
            if val != coverVal and callable(get(get(get(book, "userData"), "api"), "setCoverOpen")):
                book.userData.api.setCoverOpen(val)
                book.updateWorldMatrix(True, True)
            p_2 = stagePointOf(stage, coverAnchor, V())
            if val != coverVal and callable(get(get(get(book, "userData"), "api"), "setCoverOpen")):
                book.userData.api.setCoverOpen(coverVal)
                book.updateWorldMatrix(True, True)
            return Obj(point=p_2.toArray(), anchor=coverAnchor, localPoint=None)
        coverW = default(info.pageWidth if nil(info.coverWidth) else info.coverWidth, 0.2)
        topY = default(info.height if nil(got := info.pageTop if nil(info.coverTop) else info.coverTop) else got, 0.032)
        spineX = (0 if info.pageWidth else -coverW * 0.5) if nil(info.spineX) else info.spineX
        edgeR = default(info.edgeRadius, coverW * 0.78)
        edgeZ = default(info.coverGripZ, 0.035)
        theta = clamp(val, 0, 1) * pi
        lx = spineX + edgeR * math.cos(theta)
        ly = topY + 0.002 + edgeR * math.sin(theta)
        lz = edgeZ
        localPt = [lx, ly, lz]
        p = V(lx, ly, lz)
        if get(book, "isObject3D"):
            book.localToWorld(p)
            if stage:
                stage.worldToLocal(p)
        return Obj(point=p.toArray(), anchor=book if get(book, "isObject3D") else None, localPoint=localPt)

    out = clonePose(base)
    fromHand = base.hands[hand]
    handFloor = fromHand.floor if nil(floor) else floor
    engageEnv = glide(0, 0.22, uc) * (1 - glide(0.78, 1, uc))

    currentEdge = evalCoverEdge(coverVal)
    pos = fromHand.pos
    handShape = fromHand.shape
    swivel = default(fromHand.swivel, -0.62)

    pendingGrip = None
    if uc <= 0 or uc >= 1:
        pendingGrip = None
    elif uc < 0.22:
        aU = uc / 0.22
        q = evalCosCruise(aU, 0.32)
        psi = 64 * (q * (1 - q)) ** 3
        bowSide = -1 if hand else 1
        pos = [lerp(fromHand.pos[0], currentEdge.point[0], q) + bowSide * 0.015 * s * psi, lerp(fromHand.pos[1],
            currentEdge.point[1], q) + 0.026 * s * psi, lerp(fromHand.pos[2], currentEdge.point[2], q)]
        closeW = glide(0.62, 1, aU)
        handShape = reachHandShape(fromHand.shape, HAND_PRESETS.book_hold, Obj(openW=glide(0, 0.55,
            aU) * (1 - closeW) * 0.85, closeW=closeW, u=aU, seconds=0.22 * BOOK_SECONDS))
        swivel = lerp(default(fromHand.swivel, -0.62), -0.58, q)
        pendingGrip = None
    elif engaged:
        pos = slice_of(currentEdge.point)
        handShape = HAND_PRESETS.book_hold
        swivel = -0.58
        if currentEdge.anchor:
            pendingGrip = Obj(obj=book or currentEdge.anchor, hand=hand, anchor=currentEdge.anchor)
            if truthy(currentEdge.localPoint):
                pendingGrip.localPoint = slice_of(currentEdge.localPoint)
    else:
        rU = (uc - 0.78) / 0.22
        q = evalCosCruise(rU, 0.32)
        psi = 64 * (q * (1 - q)) ** 3
        bowSide = -1 if hand else 1
        pos = [lerp(currentEdge.point[0], fromHand.pos[0], q) + bowSide * 0.014 * s * psi, lerp(currentEdge.point[1],
            fromHand.pos[1], q) + 0.024 * s * psi, lerp(currentEdge.point[2], fromHand.pos[2], q)]
        handShape = reachHandShape(HAND_PRESETS.book_hold, fromHand.shape, Obj(openW=glide(0, 0.4, rU),
            closeW=glide(0.45, 1, rU), u=rU, seconds=0.22 * BOOK_SECONDS, peak=0.4))
        swivel = lerp(-0.58, default(fromHand.swivel, -0.62), q)
        pendingGrip = None

    out.hands[hand] = merge(fromHand, pos=pos, floor=handFloor, swivel=swivel, shape=handShape)
    if pendingGrip:
        setPoseGrip(out, hand, pendingGrip)
    else:
        clearPoseGrip(out, hand)
    out.head.pitch = (base.head.pitch or 0) + 0.055 * engageEnv
    out.spine.pitch = (base.spine.pitch or 0) + 0.035 * engageEnv
    out.spineDistribution = None
    out.coverOpen = coverVal
    out.coverMode = mode
    return out

def applyOpenCloseBook(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseOpenCloseBook(figure, base, opts))

def planPaceLoop(figure=undefined, opts=undefined, *_):
    """Continuous deterministic contemplative pacing between `from` and `to` using
    `planTurnWalkTurn` (cephalocaudal 180 ms head lead, 100 ms thorax lead, planted-pivot
    turns, `0` crab walk, `0.000 mm` foot slip) interleaved with `standing_contemplative`
    pauses at each turnaround.
    """
    from_ = opts["from"]
    to = opts.to
    startFrame = opts.startFrame
    endFrame = opts.endFrame
    pauseFrames = opts.pauseFrames
    if pauseFrames is undefined:
        pauseFrames = 90
    fps = opts.fps
    if fps is undefined:
        fps = 60
    floorY = opts.floorY
    if floorY is undefined:
        floorY = 0
    walkSpeed = opts.walkSpeed
    if walkSpeed is undefined:
        walkSpeed = None
    turnDuration = opts.turnDuration
    if turnDuration is undefined:
        turnDuration = 1.9
    d = figure.dims
    s = d.scale
    fPt = [from_[0], from_[1] if len(from_) == 2 else from_[2]] if isinstance(from_, list) else [get(from_, "x"),
        get(from_, "z")]
    tPt = [to[0], to[1] if len(to) == 2 else to[2]] if isinstance(to, list) else [get(to, "x"), get(to, "z")]
    dx = tPt[0] - fPt[0]
    dz = tPt[1] - fPt[1]
    dist = math.hypot(dx, dz)
    pauseF = max(0, iround(pauseFrames))

    if dist < 1e-4 or endFrame <= startFrame:
        restBase = figure.restPose(Obj(x=fPt[0], y=floorY, z=fPt[1], yaw=0))
        def pose_2(frameRaw=undefined, *_):
            frame = clamp(frameRaw, startFrame, max(startFrame, endFrame))
            return poseIdle(figure, restBase, "standing_contemplative", div(frame, fps))
        return Obj(pose=pose_2, poseAtTime=lambda tSec, *_: pose_2(tSec * fps), startFrame=startFrame,
            endFrame=endFrame, startPose=lambda *_: pose_2(startFrame), endPose=lambda *_: pose_2(endFrame), legs=[],
            totalLegs=0, cycleFrames=0)

    yawFwd = math.atan2(dx, dz)
    yawBack = wrapAngle(yawFwd + pi)
    speed = clamp(walkSpeed, 0.45, 1.8) if not nil(walkSpeed) else 1.02 * math.sqrt(s)
    preTurnSec = 0.25  # Exceeds 180 ms head lead so pause->turn seam is C2-exact.
    settleSec = 0.20  # Exceeds 120 ms coat-tail lag so walk->pause seam is C2-exact.
    turnSec = max(0.9, turnDuration)
    walkSec = max(0.5, div(dist, speed))

    preTurnF = iround(preTurnSec * fps)
    settleF = iround(settleSec * fps)
    turnF = iround(turnSec * fps)
    walkF = max(iround(0.5 * fps), iround(walkSec * fps))

    segments = []
    cursor = startFrame
    legIdx = 0

    while cursor < endFrame or len(segments) == 0:
        isForward = legIdx % 2 == 0
        isFirst = legIdx == 0
        origin = fPt if isForward else tPt
        prevYaw = (yawFwd if isFirst else yawBack) if isForward else yawFwd
        legYaw = yawFwd if isForward else yawBack
        hasTurn1 = not isFirst

        legPreF = preTurnF if hasTurn1 else 0
        legTurnF = turnF if hasTurn1 else 0
        legDurF = legPreF + legTurnF + walkF + settleF

        cfg = Obj(startPos=[origin[0], floorY, origin[1]], startYaw=prevYaw, walkYaw=legYaw, endYaw=legYaw,
            walkDist=dist, walkSpeed=div(dist, div(walkF, fps)), tStart=div(legPreF, fps), turn1Duration=div(legTurnF,
            fps), walkDuration=div(walkF, fps), turn2Duration=0, floorY=floorY)
        twtPlan = planTurnWalkTurn(figure, cfg, Obj(fps=fps))
        legStart = cursor
        legEnd = cursor + legDurF
        segments.append(Obj(kind="leg", legIdx=legIdx, start=legStart, end=legEnd, plan=twtPlan, endTimeSec=div(legDurF,
            fps)))
        cursor = legEnd
        legIdx += 1

        if pauseF > 0 and cursor < endFrame:
            pauseBase = twtPlan.poseAtTime(div(legDurF, fps))
            segments.append(Obj(kind="pause", legIdx=legIdx, start=cursor, end=cursor + pauseF, base=pauseBase))
            cursor += pauseF

    def evalPausePose(seg, frame):
        dur = max(1, seg.end - seg.start)
        localF = clamp(frame - seg.start, 0, dur)
        fadeF = min(24, dur * 0.35)
        env = glide(0, fadeF, localF) * (1 - glide(dur - fadeF, dur, localF))
        if env <= 1e-6:
            return clonePose(seg.base)
        prof = evalIdleProfile("standing_contemplative", div(frame, fps), Obj(seed=figure.name, scale=s, amp=env))
        out = clonePose(seg.base)
        out.spine.pitch += prof.torso.pitch * env
        out.spine.yaw += prof.torso.yaw * env
        out.spine.roll += prof.torso.roll * env
        out.head.pitch += prof.head.pitch * env
        out.head.yaw += prof.head.yaw * env
        out.head.roll += prof.head.roll * env
        out.chestLift += (prof.torso.chestLift + (prof.shoulderBreath or 0) * 0.35) * env
        out.shoulderBreath += (prof.shoulderBreath or 0) * env
        out.hips.dx += prof.weightShift * env
        out.spineDistribution = None
        # Keep pelvis safely inside leg-reach ceiling during subtle lateral weight shift.
        maxShift = math.hypot(out.hips.dx, out.hips.dz or 0)
        maxHipY = d.ankle + math.sqrt(max(0.01 * s * s, d.legStand ** 2 - maxShift * maxShift))
        if out.hips.dy > maxHipY:
            out.hips.dy = maxHipY
        return out

    def pose(frameRaw=undefined, *_):
        frame = clamp(frameRaw, startFrame, endFrame)
        seg = segments[len(segments) - 1]
        for i in range(len(segments)):
            if frame < segments[i].end or i == len(segments) - 1:
                seg = segments[i]
                break
        if seg.kind == "leg":
            localT = clamp(div(frame - seg.start, fps), 0, seg.endTimeSec)
            return seg.plan.poseAtTime(localT)
        return evalPausePose(seg, frame)

    fullLegF = preTurnF + turnF + walkF + settleF + pauseF
    return Obj(pose=pose, poseAtTime=lambda tSec, *_: pose(tSec * fps), startFrame=startFrame, endFrame=endFrame,
        startPose=lambda *_: pose(startFrame), endPose=lambda *_: pose(endFrame), legs=[seg for seg in segments
        if seg.kind == "leg"], totalLegs=legIdx, cycleFrames=fullLegF * 2)

def applyPaceLoop(figure=undefined, plan=undefined, frame=undefined, *_):
    return figure.applyPose(plan.pose(frame))

# ── Phase Chaining: Bollo Overshoot-Free Quintic Inertialization ────────────
def addInertialScalar(dstVal, srcCut, srcPrev, dstCut, dstNext, dtStep, dur, elapsed):
    x0 = srcCut - dstCut
    if abs(x0) < 1e-10:
        return dstVal
    vSrc = div(srcCut - srcPrev, dtStep)
    vDst = div(dstNext - dstCut, dtStep)
    return dstVal + evalQuinticInertialize(x0, vSrc - vDst, dur, elapsed)

def addInertialAngle(dstVal, srcCut, srcPrev, dstCut, dstNext, dtStep, dur, elapsed):
    x0 = wrapAngle(srcCut - dstCut)
    if abs(x0) < 1e-10:
        return dstVal
    vSrc = div(wrapAngle(srcCut - srcPrev), dtStep)
    vDst = div(wrapAngle(dstNext - dstCut), dtStep)
    return dstVal + evalQuinticInertialize(x0, vSrc - vDst, dur, elapsed)

def inertializePose(dstNow, srcCut, srcPrev, dstCut, dstNext, dtStep, dur, elapsed):
    out = clonePose(dstNow)
    def sc(dv, a, ap, b, bn, *_):
        return addInertialScalar(dv, a or 0, ap or 0, b or 0, bn or 0, dtStep, dur, elapsed)
    def an(dv, a, ap, b, bn, *_):
        return addInertialAngle(dv, a or 0, ap or 0, b or 0, bn or 0, dtStep, dur, elapsed)

    out.root.x = sc(dstNow.root.x, srcCut.root.x, srcPrev.root.x, dstCut.root.x, dstNext.root.x)
    out.root.y = sc(dstNow.root.y, srcCut.root.y, srcPrev.root.y, dstCut.root.y, dstNext.root.y)
    out.root.z = sc(dstNow.root.z, srcCut.root.z, srcPrev.root.z, dstCut.root.z, dstNext.root.z)
    out.root.yaw = an(dstNow.root.yaw, srcCut.root.yaw, srcPrev.root.yaw, dstCut.root.yaw, dstNext.root.yaw)

    out.hips.dx = sc(dstNow.hips.dx, srcCut.hips.dx, srcPrev.hips.dx, dstCut.hips.dx, dstNext.hips.dx)
    out.hips.dy = sc(dstNow.hips.dy, srcCut.hips.dy, srcPrev.hips.dy, dstCut.hips.dy, dstNext.hips.dy)
    out.hips.dz = sc(dstNow.hips.dz, srcCut.hips.dz, srcPrev.hips.dz, dstCut.hips.dz, dstNext.hips.dz)
    out.hips.pitch = an(dstNow.hips.pitch, srcCut.hips.pitch, srcPrev.hips.pitch, dstCut.hips.pitch, dstNext.hips.pitch)
    out.hips.yaw = an(dstNow.hips.yaw, srcCut.hips.yaw, srcPrev.hips.yaw, dstCut.hips.yaw, dstNext.hips.yaw)
    out.hips.roll = an(dstNow.hips.roll, srcCut.hips.roll, srcPrev.hips.roll, dstCut.hips.roll, dstNext.hips.roll)

    for key in ["pitch", "yaw", "roll"]:
        out.spine[key] = an(dstNow.spine[key], srcCut.spine[key], srcPrev.spine[key], dstCut.spine[key],
            dstNext.spine[key])
        out.head[key] = an(dstNow.head[key], srcCut.head[key], srcPrev.head[key], dstCut.head[key], dstNext.head[key])
    out.chestLift = sc(dstNow.chestLift, srcCut.chestLift, srcPrev.chestLift, dstCut.chestLift, dstNext.chestLift)
    out.shoulderBreath = sc(out.shoulderBreath, srcCut.shoulderBreath, srcPrev.shoulderBreath, dstCut.shoulderBreath,
        dstNext.shoulderBreath)
    # Decay the segment offsets too: dropping an explicit distribution here snaps the head when the seam ends.
    out.spineDistribution = None
    if dstNow.spineDistribution or srcCut.spineDistribution:
        now, cut, prev, dst, next_ = take([materializeSpineDistribution(p) for p in [dstNow, srcCut, srcPrev, dstCut,
            dstNext]], 5)
        for seg in ["lumbar", "thoracic", "cervical"]:
            for key in ["pitch", "yaw", "roll"]:
                now[seg][key] = an(now[seg][key], cut[seg][key], prev[seg][key], dst[seg][key], next_[seg][key])
        out.spineDistribution = now
    out.garmentLag = inertializeGarmentLag(dstNow.garmentLag, srcCut.garmentLag, srcPrev.garmentLag, dstCut.garmentLag,
        dstNext.garmentLag, lambda dv=undefined, a=undefined, ap=undefined, b=undefined, bn=undefined, *_: sc(dv, a, ap,
        b, bn), dur, None)

    shapeBlend = glide(0, dur, elapsed)
    for i in range(2):
        sf = srcCut.feet[i]
        sfp = srcPrev.feet[i]
        df = dstCut.feet[i]
        dfn = dstNext.feet[i]
        nf = dstNow.feet[i]
        gap = math.hypot(sf.pos[0] - df.pos[0], sf.pos[1] - df.pos[1], sf.pos[2] - df.pos[2])
        if gap > 1e-6:
            out.feet[i].pos = [sc(nf.pos[0], sf.pos[0], sfp.pos[0], df.pos[0], dfn.pos[0]), sc(nf.pos[1], sf.pos[1],
                sfp.pos[1], df.pos[1], dfn.pos[1]), sc(nf.pos[2], sf.pos[2], sfp.pos[2], df.pos[2], dfn.pos[2])]
            out.feet[i].planted = False
        out.feet[i].yaw = an(nf.yaw, sf.yaw, sfp.yaw, df.yaw, dfn.yaw)
        out.feet[i].pitch = an(nf.pitch, sf.pitch, sfp.pitch, df.pitch, dfn.pitch)
        out.feet[i].toeBend = sc(nf.toeBend, sf.toeBend, sfp.toeBend, df.toeBend, dfn.toeBend)

        sh = srcCut.hands[i]
        shp = srcPrev.hands[i]
        dh = dstCut.hands[i]
        dhn = dstNext.hands[i]
        nh = dstNow.hands[i]
        out.hands[i].pos = [sc(nh.pos[0], sh.pos[0], shp.pos[0], dh.pos[0], dhn.pos[0]), sc(nh.pos[1], sh.pos[1],
            shp.pos[1], dh.pos[1], dhn.pos[1]), sc(nh.pos[2], sh.pos[2], shp.pos[2], dh.pos[2], dhn.pos[2])]
        out.hands[i].swivel = sc(nh.swivel, sh.swivel, shp.swivel, dh.swivel, dhn.swivel)
        out.hands[i].elbowCarry = lerp(default(sh.elbowCarry, 0), default(nh.elbowCarry, 0), shapeBlend)
        out.hands[i].elbowSpread = lerp(default(sh.elbowSpread, 0), default(nh.elbowSpread, 0), shapeBlend)
        out.hands[i].roll = an(nh.roll, sh.roll, shp.roll, dh.roll, dhn.roll)
        out.hands[i].shape = blendHandShape(sh.shape, nh.shape, shapeBlend)
    return out

def chainMotionPhases(phases, opts=undefined, *_):
    """Chains contiguous motion phases with overshoot-free Bollo quintic inertialization
    (`evalQuinticInertialize`, default) or symmetric minimum-jerk cross-blending (`mode: 'crossfade'`).
    100% pure and seek-safe in forward, reverse, and shuffled order.
    """
    blend, mode, memoizeSeams = fields(opts, blend=24, mode="inertialize", memoizeSeams=False)
    list_ = sort(slice_of(phases), lambda a, b: a.start - b.start)
    for i in range(1, len(list_)):
        if abs(list_[i].start - js_at(list_, i - 1).end) > 1e-9:
            raise Error("chainMotionPhases: phases must be contiguous")

    if mode == "crossfade":
        def pose_3(frame=undefined, *_):
            i = 0
            while i < len(list_) - 1 and frame >= list_[i].end:
                i += 1
            cur = list_[i]
            def half(j, *_):
                return min(blend / 2, (list_[j].end - list_[j].start) / 2, (list_[j + 1].end - list_[j + 1].start) / 2)
            if i < len(list_) - 1 and frame > cur.end - half(i):
                h = half(i)
                pA = cur.pose(frame)
                pB = list_[i + 1].pose(frame)
                u = glide(cur.end - h, cur.end + h, frame)
                blended = blendPose(pA, pB, u)
                blended.garmentLag = blendGarmentLag(pA.garmentLag, pB.garmentLag, u)
                return blended
            if i > 0 and frame < cur.start + half(i - 1):
                h = half(i - 1)
                pA = js_at(list_, i - 1).pose(frame)
                pB = cur.pose(frame)
                u = glide(cur.start - h, cur.start + h, frame)
                blended = blendPose(pA, pB, u)
                blended.garmentLag = blendGarmentLag(pA.garmentLag, pB.garmentLag, u)
                return blended
            return cur.pose(frame)
        return pose_3

    # Causal overshoot-free Bollo quintic inertialization at every boundary (zero pop, zero anticipation artifact).
    # Opt-in `memoizeSeams: true` caches constant boundary poses for pure phases; default `false` preserves live-scene seek parity.
    dtStep = 1
    boundaryCache = [undefined] * len(list_) if memoizeSeams else None
    cacheHits = 0
    cacheMisses = 0

    def pose(frame=undefined, *_):
        nonlocal cacheMisses, cacheHits
        i = 0
        while i < len(list_) - 1 and frame >= list_[i].end:
            i += 1
        cur = list_[i]
        if i > 0:
            prev = js_at(list_, i - 1)
            dur = min(blend, cur.end - cur.start, prev.end - prev.start)
            elapsed = frame - cur.start
            if dur > 0 and elapsed >= 0 and elapsed < dur:
                seam = undefined
                if truthy(boundaryCache):
                    seam = boundaryCache[i]
                    if not seam:
                        cut = cur.start
                        seam = Obj(srcCut=prev.pose(cut), srcPrev=prev.pose(max(prev.start, cut - dtStep)),
                            dstCut=cur.pose(cut), dstNext=cur.pose(min(cur.end, cut + dtStep)))
                        boundaryCache[i] = seam
                        cacheMisses += 1
                    else:
                        cacheHits += 1
                else:
                    cut = cur.start
                    seam = Obj(srcCut=prev.pose(cut), srcPrev=prev.pose(max(prev.start, cut - dtStep)),
                        dstCut=cur.pose(cut), dstNext=cur.pose(min(cur.end, cut + dtStep)))
                dstNow = cur.pose(frame)
                return inertializePose(dstNow, seam.srcCut, seam.srcPrev, seam.dstCut, seam.dstNext, dtStep, dur,
                    elapsed)
        return cur.pose(frame)

    define_property(pose, "cacheStats", Obj(enumerable=False, get=lambda *_: Obj(hits=cacheHits, misses=cacheMisses)))
    return pose

# `timing` holds the duration metadata and stays off the enumerable controller list.
MOTION_CATALOG = freeze_data(define_property(Obj(buildWalkCurve=buildWalkCurve, evalCosCruise=evalCosCruise,
    planWalk=planWalk, applyWalk=applyWalk, applyWalkCurve=applyWalkCurve, planTurnWalkTurn=planTurnWalkTurn,
    poseTurnWalkTurn=poseTurnWalkTurn, applyTurnWalkTurn=applyTurnWalkTurn, planStairClimb=planStairClimb,
    applyStairClimb=applyStairClimb, seatSpecOf=seatSpecOf, poseSitStand=poseSitStand,
    poseChairTransfer=poseChairTransfer, poseStepTurn=poseStepTurn, applySitStand=applySitStand,
    poseStandToSit=poseStandToSit, applyStandToSit=applyStandToSit, poseDeskWrite=poseDeskWrite,
    applyDeskWrite=applyDeskWrite, poseTypeHover=poseTypeHover, applyTypeHover=applyTypeHover,
    poseReachAndGrasp=poseReachAndGrasp, applyReachAndGrasp=applyReachAndGrasp, planContactHandoff=planContactHandoff,
    carryPoint=carryPoint, poseCarry=poseCarry, posePlaceProp=posePlaceProp, applyPlaceProp=applyPlaceProp,
    poseCupSip=poseCupSip, applyCupSip=applyCupSip, poseBookTurn=poseBookTurn, applyBookTurn=applyBookTurn,
    poseLeverPull=poseLeverPull, applyLeverPull=applyLeverPull, poseDoorAction=poseDoorAction,
    applyDoorAction=applyDoorAction, poseSilentDialogue=poseSilentDialogue, applySilentDialogue=applySilentDialogue,
    poseTurnHeadGaze=poseTurnHeadGaze, applyTurnHeadGaze=applyTurnHeadGaze, poseInspectObject=poseInspectObject,
    applyInspectObject=applyInspectObject, posePonderChin=posePonderChin, applyPonderChin=applyPonderChin,
    poseGestureExplain=poseGestureExplain, applyGestureExplain=applyGestureExplain, poseLeanRail=poseLeanRail,
    applyLeanRail=applyLeanRail, poseOpenCloseBook=poseOpenCloseBook, applyOpenCloseBook=applyOpenCloseBook,
    planPaceLoop=planPaceLoop, applyPaceLoop=applyPaceLoop, chainMotionPhases=chainMotionPhases, poseIdle=poseIdle,
    withIdle=withIdle), "timing", Obj(value=MOTION_TIMING)))
