# SPDX-License-Identifier: MIT
# Translated from src/characters/prop_choreography.js. Do not edit.
"""NEngine Prop Choreography — Hands, Head & Objects on One Seek-Safe Score

The smoking and stick controllers share this layer. A score is written once: each hand moves
from key to key on minimum-jerk strokes, body channels ease between values, and every prop is
told who carries it from when to when. The finished plan is then sampled at any time in any
order, writes into its own pose buffer and allocates nothing per frame.

Keys are hand targets in the stage or in the moving frame of the head, so an article stays at
the lips while the head tilts. While a prop is in a hand its orientation follows the hand
rigidly through `createGripBinding`; the hand target of a pick-up or a set-down is computed
from the prop's resting place, so the two agree at the moment of contact.

The figure has no modelled lips. `MOUTH` is the point where the skull ellipsoid meets the lower
lip used by the drinking controllers, on the midline.
"""
import math
from ..js import (Float64Array, Map, Obj, RangeError, Regex, Uint8Array, at as js_at, default, define_property, div,
    fields, fold, for_each, freeze_data, get, has, includes, irange, is_number, is_object, keys as js_keys, length,
    map_with, merge, nil, pairs, put, remove_key, replace, same as js_same, set_item, sort, take, text, truthy,
    undefined, whole)
from . import motions as _motions
from ..core import three as T
from ..core.math import clamp, lerp, DEG
from ..kinematics.springs import minJerk
from ..kinematics.index import distributeSpine, planReachDuration
from .figures import RIG, resolveHandShape
from .pose_schema import createPoseBuffer
from .cloth_swing import clothSwingForFigure, copyGarmentLag
from .hand_model import createHandShapeBuffer
from .hand_motion import createReachGrasp, planHandTransition
from .hand_grasp import (fitCylinderGrasp, fitGrasp, fitPinchGrasp, fitScissorGrasp, fitSphereGrasp, fitTripodGrasp,
    graspCylinder, graspGap, graspSlab)
from .hand_model import (createHandFrame, createHandJoints, fingerJoint, HAND_FORM, handShapeFromJoints, palmDistanceTo,
    readHandShape, solveHandFrame)
from ..library.anchors import anchorsOf
from .arm_posture import ARM_POSTURE_LIMITS, readArmPosture
from .body_outline import armDepth, bodyOutlineOf
from ..runtime.solve_cache import computeFigureSignature, computeGarmentSignature, getGlobalSolveCache, hashSolveInput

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

# Lips in the head frame, metres at `RIG.height`: on the skull surface, 55 mm below its centre.
MOUTH = freeze_data([0, -0.055, 0.1006])
# Half axes of the skull ellipsoid in the head frame, metres at `RIG.height`.
SKULL = freeze_data([0.1, RIG.headR, 0.11])

def smoothStroke(u, early=0):
    """Stroke that starts and ends with zero speed, acceleration and jerk, so strokes join without a
    step in any of them (a minimum-jerk stroke steps in jerk at both ends). `early` above 0 moves
    the peak speed before the middle: 0.9 puts it at 34% of the time, as in reaching for a glass.
    """
    x = clamp(u)
    v = div(x * (1 + early), 1 + early * x)
    v4 = v * v * v * v
    return v4 * (35 + v * (-84 + v * (70 - 20 * v)))

# ── Frames of a pose, without applying it ────────────────────────────────────
_e = T.Euler(0, 0, 0, "YXZ")
_qa = Q()
_qb = Q()
_va = V()
_vb = V()
_spine = Obj(lumbar=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), thoracic=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0),
    cervical=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), lumbarYawClamped=False)
LEGACY_SPINE = freeze_data(Obj(gazeStabilize=0, pitchWeights=freeze_data([0.42, 0.58, 0]), yawWeights=freeze_data([0.14,
    0.86, 0]), rollWeights=freeze_data([0.35, 0.65, 0]), cervicalCoupling=0))

def createBodyFrames():
    return Obj(head=V(), headQ=Q(), thorax=V(), thoraxQ=Q(), mouth=V())

def evalBodyFrames(figure, pose, out):
    """Stage frames of thorax and head for a pose, matching `applyPose`. Allocates nothing."""
    s = figure.dims.scale
    h = pose.hips
    hd = pose.head
    d = pose.spineDistribution or distributeSpine(pose.spine.pitch or 0, pose.spine.yaw or 0, pose.spine.roll or 0,
        LEGACY_SPINE, _spine)
    def turn(q, pitch=undefined, yaw=undefined, roll=undefined, *_):
        return q.multiply(_qb.setFromEuler(_e.set(pitch or 0, yaw or 0, roll or 0, "YXZ")))
    q = _qa.setFromEuler(_e.set(0, pose.root.yaw or 0, 0, "YXZ"))
    p = _va.set(h.dx or 0, h.dy or 0, h.dz or 0).applyQuaternion(q)
    p.x += pose.root.x
    p.y += pose.root.y if truthy(pose.root.y) else 0
    p.z += pose.root.z
    turn(q, h.pitch, h.yaw, h.roll)
    turn(q, d.lumbar.pitch, d.lumbar.yaw, d.lumbar.roll)
    p.add(_vb.set(0, RIG.lumbarY * s + (pose.chestLift or 0), 0).applyQuaternion(q))
    turn(q, d.thoracic.pitch, d.thoracic.yaw, d.thoracic.roll)
    out.thorax.copy(p)
    out.thoraxQ.copy(q)
    p.add(_vb.set(0, RIG.cervicalY * s, 0.004 * s).applyQuaternion(q))
    turn(q, (d.cervical.pitch or 0) + 0.35 * (hd.pitch or 0), (d.cervical.yaw or 0) + 0.35 * (hd.yaw or 0),
        (d.cervical.roll or 0) + 0.35 * (hd.roll or 0))
    p.add(_vb.set(0, RIG.headFromCervicalY * s, 0.004 * s).applyQuaternion(q))
    turn(q, 0.65 * (hd.pitch or 0), 0.65 * (hd.yaw or 0), 0.65 * (hd.roll or 0))
    out.head.copy(p)
    out.headQ.copy(q)
    out.mouth.set(MOUTH[0] * s, MOUTH[1] * s, MOUTH[2] * s).applyQuaternion(q).add(p)
    return out

def skullClearance(figure, frames, point):
    """Signed distance in metres from a stage point to the skull; negative inside."""
    s = figure.dims.scale
    p = _va.copy(point).sub(frames.head).applyQuaternion(_qa.copy(frames.headQ).invert()).divideScalar(s)
    k0 = math.hypot(div(p.x, SKULL[0]), div(p.y, SKULL[1]), div(p.z, SKULL[2]))
    k1 = math.hypot(div(p.x, SKULL[0] ** 2), div(p.y, SKULL[1] ** 2), div(p.z, SKULL[2] ** 2))
    return -SKULL[0] * s if k1 < 1e-9 else div(k0 * (k0 - 1), k1) * s

# ── Holding ──────────────────────────────────────────────────────────────────
def unit(v, *_):
    n = math.hypot(v[0], v[1], v[2])

    return [div(v[0], n), div(v[1], n), div(v[2], n)]

def cross(a, b=undefined, *_):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

def reject(v, n):
    k = v[0] * n[0] + v[1] * n[1] + v[2] * n[2]
    return unit([v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2]])

def basisQuat(y, z, *_):
    x = cross(y, z)
    return Q().setFromRotationMatrix(T.Matrix4().makeBasis(V(*x), V(*y), V(*z)))

SCISSOR = ["cigar_hold"]
PINCHES = ["pinch", "chuck"]

# A smoker's free fingers lie almost straight beside the article. Curled under it, as in the plain
# scissor grasp, they would press into the chin.
def openScissor(fit):
    j = list(fit.shape.joints)
    def set_(f=undefined, mcp=undefined, pip=undefined, dip=undefined, *_):
        j[fingerJoint(f)] = mcp * DEG
        j[fingerJoint(f, 2)] = pip * DEG
        j[fingerJoint(f, 3)] = dip * DEG
    set_(2, 22, 30, 18)
    set_(3, 24, 30, 16)
    for i, v in enumerate([-4, -6, 8, 14]):
        j[i] = v * DEG
    return handShapeFromJoints(j, fit.shape.contact)

# Pipe-bowl holds in the grip frame: bowl axis `up`, bowl centre `across` and `along` the palm, and
# the way the stem leaves, `stem` degrees about the axis from straight back over the wrist. Found
# by searching for a relaxed wrist with every digit on the bowl and the stem clear of them.
#   cradle   at the lips and at rest: the bowl sits in the fingers, the stem runs back over the web
#   present  the stem runs out past the fingertips, to gesture with
BOWL_HOLDS = freeze_data(Obj(cradle=freeze_data(Obj(up=freeze_data([0.6, -0.6, 1]), across=0, along=0.092, stem=-40)),
    present=freeze_data(Obj(up=freeze_data([1, 0.4, 0.4]), across=0, along=0.078, stem=180))))

_palmPt = Float64Array(3)
_palmOut = Float64Array(1)

def fitBowl(radius, half, scale, opts, figure):
    up, across, along, stem = opts.up, opts.across, opts.along, opts.stem
    form = get(get(get(figure, "hands"), 0), "form") or HAND_FORM
    axis = unit(up)
    r = div(radius, scale)
    h = div(half, scale)
    joints = createHandJoints()
    joints[20] = 16 * DEG
    def gap(y, *_):
        g = math.inf
        u = -1
        while u <= 1.001:
            _palmPt[0] = across + axis[0] * u * h
            _palmPt[1] = y + axis[1] * u * h
            _palmPt[2] = along + axis[2] * u * h
            palmDistanceTo(form, joints, _palmPt, 0, _palmOut)
            g = min(g, _palmOut[0])
            u += 0.5
        return g - r
    lo = -0.2
    hi = 0
    for i in range(40):
        y = (lo + hi) / 2
        if gap(y) > 0.0003:
            lo = y
        else:
            hi = y
    fit = fitGrasp(graspCylinder(Obj(center=[across, lo, along], axis=axis, radius=r, half=h)), Obj(figure=figure,
        arch=16, thumbSeed=[14, 34, 8, 18], curl=20))
    away = V(*axis)
    back = V(0, 0, -1).addScaledVector(away, axis[2]).normalize().applyAxisAngle(away, stem * DEG)
    return merge(fit, kind="bowl", axis=axis, toPalm=[-back.x, -back.y, -back.z], stem=[back.x, back.y, back.z])

def fitFor(frame, figure, opts):
    if get(opts, "fitter"):
        return opts.fitter(frame, figure)
    scale = figure.scale
    pose = frame.handPose if nil(get(opts, "grasp")) else get(opts, "grasp")
    radius = frame.radius if nil(get(opts, "radius")) else get(opts, "radius")
    if not nil(frame.graspType) or frame.gripShape or frame.task or not nil(get(opts, "graspType")):
        fit_2 = fitGrasp(frame, Obj(figure=figure, radius=radius, graspType=frame.graspType if nil(get(opts,
            "graspType")) else get(opts, "graspType")))
        return merge(fit_2, kind=fit_2.object.kind, axis=fit_2.grip.along, toPalm=fit_2.grip.palm)
    if not get(opts, "rod") and includes(SCISSOR, pose):
        fit_2 = fitScissorGrasp(Obj(radius=radius, figure=figure, lean=default(get(opts, "lean"), 21)))
        return merge(fit_2, shape=openScissor(fit_2), kind="scissor")
    if pose == "pipe_hold":
        return fitBowl(radius, whole(length(frame) / 2), scale, get(opts, "bowl") if is_object(get(opts,
            "bowl")) and get(opts, "bowl") else BOWL_HOLDS[default(get(opts, "bowl"), "cradle")], figure)
    if pose == "tripod":
        return merge(fitTripodGrasp(Obj(radius=radius, figure=figure)), kind="tripod")
    if pose == "book_hold":
        fit_2 = fitGrasp(frame if frame.handPose == pose else merge(frame, handPose=pose), Obj(figure=figure))
        return merge(fit_2, kind="book", axis=fit_2.grip.along, toPalm=fit_2.grip.palm)
    if includes(PINCHES, pose):
        return merge(fitPinchGrasp(Obj(thickness=radius * 2, style="precision" if pose == "pinch" else "chuck",
            figure=figure, offset=default(get(opts, "offset"), 0))), kind="pinch")
    if get(opts, "rod"):
        # A rod picked up across the fingertips: its axis runs along the width of the pads.
        fit_2 = fitPinchGrasp(Obj(thickness=radius * 2, style="precision", figure=figure))
        k = -1 if get(opts, "rod") < 0 else 1
        return merge(fit_2, kind="rod", axis=[v * k for v in fit_2.object.across],
            toPalm=[-v for v in fit_2.object.axis])
    if truthy(get(opts, "slab")):
        # A flat case upright in the fist, broad face to the palm, thumb free on top.
        height, width, thickness = take([div(v, scale) for v in get(opts, "slab")], 3)
        object_ = graspSlab(Obj(center=[0, -0.0215 - thickness / 2, 0.077], normal=[0, 1, 0], axis=[1, 0, 0],
            size=[height, width, thickness]))
        return merge(fitGrasp(object_, Obj(figure=figure, thumb="rest", thumbSeed=default(get(opts, "thumb"), [6, 24,
            14, 22]), curl=30)), kind="slab", axis=[1, 0, 0], toPalm=[0, 1, 0])
    if get(opts, "sphere"):
        return merge(fitSphereGrasp(Obj(radius=radius, figure=figure)), kind="cylinder", axis=[math.cos(12 * DEG), 0,
            math.sin(12 * DEG)])
    section = merge(Obj(radius=radius, figure=figure, scale=scale * default(figure.dims.handScale, 1),
        tilt=default(get(opts, "tilt"), 10)), get(opts, "fit"))
    fit = fitCylinderGrasp(section)
    # Some thin tool shafts sit inside the web of the thumb. Re-seat just
    # the thumb, keeping the planned wrist, support point and shaft tilt.
    if fit.gaps[0] > 0.002 and section.thumb != "rest" and not section.thumbSeed:
        opposed = fitCylinderGrasp(merge(section, thumbSeed=[0, 10, 0, 22]))
        if opposed.gaps[0] >= 0 and opposed.gaps[0] < fit.gaps[0]:
            fit = opposed
    return merge(fit, kind="cylinder")

def createHold(figure, hand, prop, grip=undefined, opts=undefined):
    """Closes one hand onto a grip frame of `prop` and fixes how the prop sits in it. `spin` turns the
    hand about the gripped section, in radians. The result carries the finger shape, the rotation
    from hand to prop and the binding that seats the prop in the solved hand. `alongGrip` shifts
    the contact in metres along the grip's local axis without moving the shared anchor.
    """
    if grip is undefined:
        grip = 0
    if opts is undefined:
        opts = Obj()
    grips = get(anchorsOf(prop), "grips")
    anchor = get(grips, grip) if is_number(grip) else undefined if nil(grips) else next((g for g in grips
        if g.name == grip), undefined)
    if not anchor:
        raise RangeError(f"createHold: {text(prop.name)} has no grip \"{text(grip)}\"")
    frame = merge(anchor, origin=[v + opts.alongGrip * anchor.y[i] for i,
        v in enumerate(anchor.origin)]) if opts.alongGrip else anchor
    fit = fitFor(frame, figure, opts)
    axis = (fit.axis if truthy(fit.axis) else fit.object.axis) or [1, 0, 0]
    mirror = -1 if hand else 1
    flip = -1 if opts.flip else 1
    toPalm = (fit.object.normal if fit.kind == "pinch" else [0, 1, 0] if fit.kind == "cylinder" else [0, 0,
        -1]) if nil(fit.toPalm) else fit.toPalm
    def m(v, s=undefined):
        if s is undefined:
            s = 1
        return [v[0] * mirror * s, v[1] * s, v[2] * s]
    ay = unit(m(axis, flip))
    az = reject(m(toPalm), ay)
    node = Q()
    o = frame.node
    while o != prop:
        node.premultiply(o.quaternion)
        o = o.parent
    inProp = node.multiply(basisQuat(frame.y, frame.z))
    inHand = basisQuat(ay, az)
    at = V(*frame.origin)
    o = frame.node
    while o != prop:
        at.applyQuaternion(o.quaternion).add(o.position)
        o = o.parent
    def setSpin(spin, *_):
        hold.spin = spin
        hold.toProp = hold.relative(spin)
        hold.toHand = hold.toProp.clone().invert()
        return hold
    hold = Obj(prop=prop, hand=hand, frame=frame, fit=fit, shape=fit.shape, object=fit.object, kind=fit.kind, at=at, 
# Rotation from hand to prop for a hand turned by `spin` about the section.
relative=lambda spin, *_: inHand.clone().multiply(Q().setFromAxisAngle(V(0, 1, 0),
    spin)).multiply(inProp.clone().invert()), toProp=None, toHand=None, spin=0, setSpin=setSpin, attach=None)
    hold.setSpin(default(opts.spin, 0))
    stage = figure.root.parent
    if prop.parent and stage:
        if prop.parent == stage:
            hold.attach = _motions.createGripBinding(figure, hand, prop, frame)
        else:
            local = V()
            pos = V()
            chain = []
            ox, oy, oz = take(frame.origin, 3)
            node_2 = frame.node
            while node_2 != prop:
                chain.append(node_2)
                node_2 = node_2.parent
            def attach(orientation=undefined, *_):
                local.set(ox, oy, oz)
                for i in range(len(chain)):
                    node = chain[i]
                    if node.matrixAutoUpdate:
                        node.updateMatrix()
                    local.applyMatrix4(node.matrix)
                local.multiply(prop.scale).applyQuaternion(orientation)
                pos.copy(figure.state.hands[hand].grasp).sub(local)
                _motions.setStageTransform(prop, stage, pos, orientation)
                return prop
            hold.attach = attach
    return hold

def stemGap(shape, object_, direction, radius, scale):
    """Digit gaps to a stem of `radius` that leaves the gripped section along `direction` in hand space."""
    frame = solveHandFrame(readHandShape(resolveHandShape(shape), createHandJoints(), [0, 0, 0]), createHandFrame())
    c = object_.center
    d = unit(direction)
    half = 0.05
    rod = graspCylinder(Obj(center=[c[0] + d[0] * half, c[1] + d[1] * half, c[2] + d[2] * half], axis=d,
        radius=div(radius, scale), half=half))
    gap = math.inf
    for k in range(5):
        gap = min(gap, graspGap(frame, k, rod))
    return gap * scale

# ── Keys ─────────────────────────────────────────────────────────────────────
def key(ref, pos=undefined, quat=undefined, extra=undefined):
    return freeze_data(merge(Obj(ref=ref, pos=freeze_data([pos.x, pos.y, pos.z]), quat=freeze_data([quat.x, quat.y,
        quat.z, quat.w]) if quat else None, hold=1 if quat else 0, swivel=-0.3, carry=0, spread=0, roll=0, floor=None),
        extra))

def baseKey(base, hand):
    """Key at the hand's place in the base pose."""
    h = base.hands[hand]
    return freeze_data(Obj(ref="stage", pos=freeze_data([h.pos[0], h.pos[1], h.pos[2]]),
        quat=freeze_data([*h.quat]) if truthy(h.quat) else None, hold=default(h.hold, 1) if truthy(h.quat) else 0,
        swivel=default(h.swivel, 0), carry=default(h.elbowCarry, 0), spread=default(h.elbowSpread, 0),
        roll=default(h.roll, 0), floor=default(h.floor, None), shape=resolveHandShape(h.shape)))

def handQuat(fingers, palm, out=undefined, *_):
    """Hand orientation from the directions of the fingers and of the palm, in stage space."""
    if out is undefined:
        out = Q()
    z = unit(fingers)
    y = reject([-palm[0], -palm[1], -palm[2]], z)
    x = cross(y, z)
    return out.setFromRotationMatrix(T.Matrix4().makeBasis(V(*x), V(*y), V(*z)))

def rootSpace(base, hand):
    """Stage point and directions from root-local ones, with +X pointing outward on the hand's side."""
    side = 1 if hand else -1
    c = math.cos(base.root.yaw)
    s = math.sin(base.root.yaw)
    r = base.root
    def turn(x, y=undefined, z=undefined, *_):
        return [x * side * c + z * s, y, -x * side * s + z * c]
    def point(x, y=undefined, z=undefined, *_):
        v = turn(x, y, z)
        return V(r.x + v[0], (r.y if truthy(r.y) else 0) + v[1], r.z + v[2])
    return Obj(point=point, dir=lambda x=undefined, y=undefined, z=undefined, *_: turn(x, y, z))

def poseKey(point, fingers, palm, extra=undefined):
    """Key for a free hand or for a prop carried in it: grip point, finger and palm directions."""
    if extra is undefined:
        extra = Obj()
    return key("stage", point, handQuat(fingers, palm), extra)

def placeKey(hold, position, quaternion, extra=undefined):
    """Key that puts a held prop at a stage position and orientation."""
    if extra is undefined:
        extra = Obj()
    p = hold.at.clone().multiply(hold.prop.scale).applyQuaternion(quaternion).add(position)
    return key("stage", p, quaternion.clone().multiply(hold.toHand), merge(Obj(shape=hold.shape), extra))

def mouthPlacement(figure, prop, opts=undefined):
    """Key in the head frame that brings the prop's mouthpiece to the lips. `pitch` lowers the far end,
    `yaw` swings it to the hand's side, `gap` keeps it off the lips and `side` moves the bite point
    sideways along the mouth.
    """
    pitch, yaw, roll, gap, side = fields(opts, pitch=0, yaw=0, roll=0, gap=0.0005, side=0)
    f = get(anchorsOf(prop), "mouthpiece")
    s = figure.dims.scale
    if not f:
        raise RangeError(f"mouthPlacement: {text(prop.name)} has no mouthpiece")
    # Draw axis runs from the object into the mouth, along -Z of the head.
    want = Q().setFromEuler(T.Euler(pitch, yaw, roll, "YXZ"))
    node = Q()
    target = basisQuat([0, 1, 0], [0, 0, -1])
    o = f.node
    while o != prop:
        node.premultiply(o.quaternion)
        o = o.parent
    q = want.clone().multiply(target).multiply(node.multiply(basisQuat(f.y, f.z)).invert())
    at = V(*f.origin)
    o = f.node
    while o != prop:
        at.applyQuaternion(o.quaternion).add(o.position)
        o = o.parent
    x = side * s
    z = SKULL[2] * s * math.sqrt(max(0, 1 - div(MOUTH[1], SKULL[1]) ** 2 - div(side, SKULL[0]) ** 2))
    out = V(0, 0, 1).applyQuaternion(want)
    p = V(x, MOUTH[1] * s, z).addScaledVector(out, gap).sub(at.applyQuaternion(q))
    return Obj(position=p, quaternion=q)

def mouthKey(hold, placement, extra=undefined):
    if extra is undefined:
        extra = Obj()
    p = hold.at.clone().applyQuaternion(placement.quaternion).add(placement.position)
    return key("head", p, placement.quaternion.clone().multiply(hold.toHand), merge(Obj(shape=hold.shape), extra))

# ── Joint comfort, used while planning ───────────────────────────────────────
_f = V()
_u = V()
_n = V()
_m = V()
_t = V()
_hq = Q()

def armAngles(figure, hand, out=undefined):
    """Wrist and forearm angles of the solved arm in radians: `flex` (positive toward the palm), `dev`
    (positive toward the thumb) and `twist` (0 with the thumb up at a bent elbow, negative pronated).
    """
    if out is undefined:
        out = Obj(flex=0, dev=0, twist=0, elbow=0)
    st = figure.state.hands[hand]
    q = _hq.copy(figure.root.quaternion).multiply(figure.arms[hand].end.quaternion)
    side = -1 if hand else 1
    _f.subVectors(st.wrist, st.elbow).normalize()
    _u.subVectors(st.elbow, st.shoulder).normalize()
    _t.copy(_f).applyQuaternion(_qa.copy(q).invert())
    out.flex = math.atan2(_t.y, _t.z)
    out.dev = math.atan2(-_t.x * side, _t.z)
    out.elbow = math.acos(clamp(_u.dot(_f), -1, 1))
    _n.crossVectors(_u, _f)
    l = _n.length()
    if l > 1e-4:
        _n.divideScalar(l)
        _m.crossVectors(_f, _n)
        _t.set(side, 0, 0).applyQuaternion(q)
        out.twist = math.atan2(_t.dot(_n) * side, -float(_t.dot(_m)))
    return out

# Active range of the wrist and forearm in radians; `twist` is for the hand against the elbow.
WRIST_RANGE = freeze_data(Obj(flex=72 * DEG, extend=65 * DEG, radial=25 * DEG, ulnar=38 * DEG, pronate=88 * DEG,
    supinate=92 * DEG))

def wristStrain(a):
    """Cost of a wrist posture: 1 at the edge of the range on any axis, growing with the square."""
    R = WRIST_RANGE
    return max(0, div(a.flex, R.flex if a.flex > 0 else R.extend) ** 2 + div(a.dev,
        R.radial if a.dev > 0 else R.ulnar) ** 2 * 0.8) + div(a.twist, R.supinate if a.twist > 0 else R.pronate) ** 4

_angles = Obj(flex=0, dev=0, twist=0, elbow=0)
_armPosture = Obj()
_thoraxQ = Q()
COS_TILT_LIMIT = math.cos(30 * DEG)

ELBOW_SWIVELS = freeze_data([-1.15, -0.92, -0.72, -0.45, -0.2, 0.05, 0.3])
BODY_ELBOW_SWIVELS = freeze_data([-1.15, -0.92, -0.72, -0.45, -0.2, 0.05, 0.3, 0.55, 0.8, 1.05])

def tryPoses(figure, work, cacheOpts=None):
    """Runs a search that poses the figure many times, without draping its cloth for each pose."""
    if get(cacheOpts, "solver"):
        cache = getGlobalSolveCache()
        if cache.isEnabled():
            figureSig = computeFigureSignature(figure, Obj(seatRefHip=default(cacheOpts.seatRefHip,
                None))) if nil(cacheOpts.figureSig) else cacheOpts.figureSig
            garmentSig = (computeGarmentSignature(figure) if cacheOpts.useGarment
                else "none") if nil(cacheOpts.garmentSig) else cacheOpts.garmentSig
            inputHash = hashSolveInput(default(cacheOpts.input,
                None)) if nil(cacheOpts.inputHash) else cacheOpts.inputHash
            parts = Obj(solver=cacheOpts.solver, figureSig=figureSig, garmentSig=garmentSig, inputHash=inputHash)
            hit = cache.get(parts)
            if hit is not undefined:
                return hit
            value = figure.garments.rest(work) if get(figure.garments, "rest") else work()
            cache.set(parts, value)
            return value
    return figure.garments.rest(work) if get(figure.garments, "rest") else work()

def spinPoseInput(p, *_):
    return Obj(root=[p.root.x, p.root.y if truthy(p.root.y) else 0, p.root.z, p.root.yaw or 0], hips=[p.hips.dx or 0,
        p.hips.dy or 0, p.hips.dz or 0, p.hips.pitch or 0, p.hips.yaw or 0, p.hips.roll or 0],
        spine=[p.spine.pitch or 0, p.spine.yaw or 0, p.spine.roll or 0], head=[p.head.pitch or 0, p.head.yaw or 0,
        p.head.roll or 0], chestLift=p.chestLift or 0, shoulderBreath=p.shoulderBreath or 0,
        spineDistribution=p.spineDistribution or None, garmentLag=p.garmentLag or None, feet=[[f.pos, f.yaw or 0,
        f.pitch or 0, f.toeBend or 0, bool(f.planted), f.anklePos if truthy(f.anklePos) else None,
        f.knee if truthy(f.knee) else None, f.quat if truthy(f.quat) else None] for f in p.feet], hands=[[h.pos,
        h.quat if truthy(h.quat) else None, default(h.hold, 0), default(h.swivel, 0), default(h.elbowCarry, 0),
        default(h.elbowSpread, 0), default(h.roll, 0), default(h.floor, None), default(h.softZone,
        None)] for h in p.hands])

def spinKeyInput(k=undefined, *_):
    shp = resolveHandShape(k.shape) if k.shape else None
    return Obj(ref=k.ref, pos=k.pos, quat=k.quat if truthy(k.quat) else None, hold=default(k.hold, 0),
        swivel=default(k.swivel, 0), carry=default(k.carry, 0), spread=default(k.spread, 0), roll=default(k.roll, 0),
        floor=default(k.floor, None), pitch=default(k.pitch, None), shape=Obj(grasp=shp.grasp or None,
        contact=shp.contact if truthy(shp.contact) else None, wristPitch=shp.wristPitch or 0,
        wristYaw=shp.wristYaw or 0, curl=shp.curl or 0, cup=shp.cup or 0, joints=shp.joints if truthy(shp.joints)
        else None) if shp else None)

def comfortSpin(figure, base, hand, make, options=undefined):
    """Finds the turn of the hand about its grip, and the elbow swivel, that suit one or more keys
    best. `make(spin)` returns the keys for a spin. The figure is posed while searching and put
    back afterwards, so this belongs to planning, never to a frame. `elbow` asks for a bend in radians.

    Pass `body: true` (or a `createBodyOutline()` instance) to weigh upper arm (from 0.6), forearm
    and wrist penetration in the figure's own outline (`100` per metre and key), extend the elbow
    swivel search past `0.3` (`0.55, 0.8, 1.05`), and refuse `ELBOW_LEVEL` and `ELBOW_BEHIND` via
    `readArmPosture()`. Pass `bodies` (array of poses per key or `(index, key) => pose`) so each key
    is checked against its live trunk and leg posture. Without `body` or `bodies`, every result stays
    identical to the bit.
    """
    if options is undefined:
        options = Obj()
    spins, swivels, elbow, prefer, solved, body, bodies = fields(options, spins=undefined, swivels=None, elbow=None,
        prefer=None, solved=None, body=False, bodies=None)
    useBody = bool(body)
    useBodies = bool(bodies)
    cache = getGlobalSolveCache() if not solved else None
    if cache and cache.isEnabled():
        activeSwivels = (BODY_ELBOW_SWIVELS if useBody else ELBOW_SWIVELS) if nil(swivels) else swivels
        keysBySpin = [make(spin) for spin in spins]
        nSpins = len(spins)
        nSw = len(activeSwivels)
        nKeys = default(undefined if nil(js_at(keysBySpin, 0)) else length(js_at(keysBySpin, 0)), 0)
        preferCosts = Float64Array(nSpins * nSw) if prefer else None
        if truthy(preferCosts):
            for si in range(nSpins):
                for wi in range(nSw):
                    preferCosts[si * nSw + wi] = prefer(spins[si], activeSwivels[wi])
        bodyPoses = [default(bodies(ki, keysBySpin[0][ki]) if callable(bodies) else bodies[ki],
            base) for ki in irange(nKeys)] if useBodies else None
        figureSig = computeFigureSignature(figure, Obj(seatRefHip=True) if useBody else Obj())
        garmentSig = computeGarmentSignature(figure) if useBody else "none"
        inputHash = hashSolveInput(Obj(hand=hand, spins=spins, activeSwivels=activeSwivels, elbow=elbow,
            bodyWeight=(body if is_number(body) else 100) if useBody else 0, base=spinPoseInput(base),
            bodies=[spinPoseInput(v) for v in bodyPoses] if truthy(bodyPoses) else None,
            keysBySpin=[[spinKeyInput(v) for v in ks] for ks in keysBySpin], preferCosts=preferCosts))
        keyParts = Obj(solver="comfortSpin", figureSig=figureSig, garmentSig=garmentSig, inputHash=inputHash)
        hit = cache.get(keyParts)
        if hit:
            return Obj(cost=hit.cost, spin=hit.spin, swivel=hit.swivel, reach=hit.reach)
        outline_2 = (body if is_object(body) and callable(get(body, "depth"))
            else bodyOutlineOf(figure)) if useBody else None
        res = tryPoses(figure, lambda *_: searchSpin(figure, base, hand, make, options, outline_2,
            Obj(keysBySpin=keysBySpin, preferCosts=preferCosts, bodyPoses=bodyPoses)))
        cache.set(keyParts, Obj(cost=res.cost, spin=res.spin, swivel=res.swivel, reach=res.reach))
        return res
    outline = (body if is_object(body) and callable(get(body, "depth")) else bodyOutlineOf(figure)) if useBody else None
    return tryPoses(figure, lambda *_: searchSpin(figure, base, hand, make, options, outline))

def scoreSpinKey(figure, hand, out, elbow):
    st = figure.state.hands[hand]
    c = wristStrain(armAngles(figure, hand, _angles)) + (st.residual / 0.004) ** 2
    c += 11 * max(0, div(st.elbow.y - st.shoulder.y, figure.scale) + 0.16)
    outward = div((st.elbow.x - st.shoulder.x) * out[0] + (st.elbow.z - st.shoulder.z) * out[2], figure.scale)
    c += 9 * max(0, 0.05 - outward) + 160 * max(0, -0.01 - outward) ** 2
    if elbow is not None:
        c += 1.4 * div(_angles.elbow - elbow, 25 * DEG) ** 2
    return c

def searchSpin(figure, base, hand, make, opts=undefined, outline=undefined, pre=None):
    spins, swivels, elbow, prefer, solved, body, bodies = fields(opts, spins=undefined, swivels=None, elbow=None,
        prefer=None, solved=None, body=False, bodies=None)
    if outline is undefined:
        outline = None
    useBody = body
    useBodies = bool(truthy(bodies))
    before = figure.pose
    pose = createPoseBuffer()
    frames = createBodyFrames()
    if not useBody and not useBodies:
        # Bit-identical original search path when neither `body` nor `bodies` is requested.
        active = default(swivels, ELBOW_SWIVELS)
        out = rootSpace(base, hand).dir(1, 0, 0)
        best_2 = Obj(cost=math.inf, spin=0, swivel=0, reach=0)
        copyPose(pose, base)
        for si in range(len(spins)):
            spin = spins[si]
            keys = pre.keysBySpin[si] if pre else make(spin)
            for wi in range(len(active)):
                swivel = active[wi]
                cost = pre.preferCosts[si * len(active) + wi] if get(pre, "preferCosts") else prefer(spin,
                    swivel) if prefer else 0
                reach = 0
                for k in keys:
                    if k.pitch is not undefined:
                        pose.head.pitch = k.pitch
                    evalBodyFrames(figure, pose, frames)
                    writeKey(pose.hands[hand], k, frames, 1)
                    pose.hands[hand].swivel = swivel
                    figure.applyPose(pose)
                    cost += scoreSpinKey(figure, hand, out, elbow)
                    if solved:
                        cost += solved(figure, hand, k)
                    st = figure.state.hands[hand]
                    reach = max(reach, div(st.wrist.distanceTo(st.shoulder), figure.dims.armReach))
                if cost < best_2.cost:
                    best_2 = Obj(cost=cost, spin=spin, swivel=swivel, reach=reach)
        if before:
            figure.applyPose(before)
        return best_2

    # Body-aware search: outer-loop over key index so unpressed cloth + BVH refit runs ONCE per key.
    activeSwivels = (BODY_ELBOW_SWIVELS if useBody else ELBOW_SWIVELS) if nil(swivels) else swivels
    bodyWeight = body if is_number(body) else 100
    keysBySpin = pre.keysBySpin if pre else [make(spin) for spin in spins]
    nSpins = len(spins)
    nSw = len(activeSwivels)
    nKeys = default(undefined if nil(js_at(keysBySpin, 0)) else length(js_at(keysBySpin, 0)), 0)
    costs = Float64Array(nSpins * nSw)
    reaches = Float64Array(nSpins * nSw)
    refused = Uint8Array(nSpins * nSw)
    if get(pre, "preferCosts"):
        costs.set(pre.preferCosts)
    else:
        for si in range(nSpins):
            for wi in range(nSw):
                costs[si * nSw + wi] = prefer(spins[si], activeSwivels[wi]) if prefer else 0

    bodyRefittedOnce = False
    for ki in irange(nKeys):
        copyPose(pose, (pre.bodyPoses[ki] if get(pre, "bodyPoses") else default(bodies(ki,
            keysBySpin[0][ki]) if callable(bodies) else bodies[ki], base)) if useBodies else base)
        out = rootSpace(pose, hand).dir(1, 0, 0)
        if useBody and (useBodies or not bodyRefittedOnce):
            figure.applyPose(pose)
            outline.update(None, Obj(unpressed=True))
            bodyRefittedOnce = True
        for si in range(nSpins):
            k = keysBySpin[si][ki]
            if k.pitch is not undefined:
                pose.head.pitch = k.pitch
            evalBodyFrames(figure, pose, frames)
            for wi in range(nSw):
                idx = si * nSw + wi
                writeKey(pose.hands[hand], k, frames, 1)
                pose.hands[hand].swivel = activeSwivels[wi]
                figure.applyPose(pose)
                c = scoreSpinKey(figure, hand, out, elbow)
                if useBody:
                    c += bodyWeight * armDepth(figure, hand, Obj(outline=outline, includeHand=False, skipUpdate=True))
                    readArmPosture(figure, hand, _armPosture)
                    figure.thoracic.getWorldQuaternion(_thoraxQ)
                    tilted = 1 - 2 * (_thoraxQ.x * _thoraxQ.x + _thoraxQ.z * _thoraxQ.z) < COS_TILT_LIMIT
                    if not tilted and _armPosture.level > ARM_POSTURE_LIMITS.level and _armPosture.raised < ARM_POSTURE_LIMITS.raised or _armPosture.behind > ARM_POSTURE_LIMITS.behind:
                        refused[idx] = 1
                if solved:
                    c += solved(figure, hand, k)
                costs[idx] += c
                st = figure.state.hands[hand]
                rch = div(st.wrist.distanceTo(st.shoulder), figure.dims.armReach)
                if rch > reaches[idx]:
                    reaches[idx] = rch
    best = Obj(cost=math.inf, spin=0, swivel=0, reach=0)
    fallback = None
    for si in range(nSpins):
        for wi in range(nSw):
            idx = si * nSw + wi
            cand = Obj(cost=costs[idx], spin=spins[si], swivel=activeSwivels[wi], reach=reaches[idx])
            if not js_at(refused, idx):
                if cand.cost < best.cost:
                    best = cand
            elif not fallback or cand.cost < fallback.cost:
                fallback = cand
    if before:
        figure.applyPose(before)
    return best if best.cost < math.inf or not fallback else fallback

def easiestKey(figure, base, hand, keys, opts=undefined):
    """Most comfortable of several keys, with its elbow swivel and `index` written in. `prefer(i)` adds
    a cost, as `solved(figure, hand, key)` does once the arm is solved.
    """
    prefer, swivels, elbow, solved, body, bodies = fields(opts, prefer=None, swivels=undefined, elbow=None, solved=None,
        body=False, bodies=None)
    best = comfortSpin(figure, base, hand, lambda i=undefined, *_: [keys[i]], merge(Obj(spins=[i for i,
        _ in enumerate(keys)], prefer=prefer, elbow=elbow, solved=solved), Obj(swivels=swivels) if swivels else Obj(),
        Obj(body=body) if body else Obj(), Obj(bodies=bodies) if bodies else Obj()))
    return freeze_data(merge(keys[best.spin], swivel=best.swivel, strain=best.cost, reach=best.reach, index=best.spin))

def leanToReach(figure, base, make, opts=undefined):
    """Least bend of the trunk that brings a target within a bent-arm reach. `make(leaned)` returns the
    key for a base pose; the result is `{ key, lean }`, with `lean` the added trunk pitch in radians.
    """
    most, reach = fields(opts, most=0.72, reach=0.965)
    leaned = copyPose(createPoseBuffer(), base)
    found = None
    lean = 0
    while lean <= most + 1e-9:
        leaned.spine.pitch = (base.spine.pitch or 0) + lean
        leaned.hips.dz = (base.hips.dz or 0) - 0.1 * lean * figure.scale
        found = Obj(key=make(leaned), lean=lean)
        if found.key.reach < reach:
            break
        lean += 0.08
    return found

def reachFan(base, hand, point, shape, falls=undefined):
    """Fan of hand orientations reaching down and forward to a stage point: `{ key, fall }` each."""
    if falls is undefined:
        falls = [0.5, 0.8, 1.1]
    sp = rootSpace(base, hand)
    out = []
    for heading in [-0.9, -0.5, -0.1, 0.3]:
        for fall in falls:
            for roll in [-1.3, -0.9, -0.45, 0, 0.45]:
                c = math.cos(fall)
                f = sp.dir(math.sin(heading) * c, -math.sin(fall), math.cos(heading) * c)
                # Palm down, then rolled about the fingers toward the thumb or the little finger.
                palm = V(0, -1, 0).applyAxisAngle(V(*f), roll * (-1 if hand else 1))
                out.append(Obj(key=poseKey(point, f, palm.toArray(), Obj(shape=shape)), fall=fall))
    return out

def pickUp(figure, base, hand, hold, place, opts=undefined):
    """How a hand picks `hold.prop` up from a stage `place`, or sets it down there. The hand comes from
    above at whatever angle suits the arm, not at the angle of the final grip; `turn` is the rotation
    of the prop in the hand at that moment, to pass to a regrip on the way.
    """
    steep, solved, falls = fields(opts, steep=0.45, solved=None, falls=undefined)
    at = hold.at.clone().applyQuaternion(place.quaternion).add(place.position)
    fan = reachFan(base, hand, at, hold.shape, falls)
    rel = Q()
    seats = [hold.relative(i * math.pi / 6) for i in range(12)]
    def fn(opts):
        k, fall = opts.key, opts.fall
        rel.set(k.quat[0], k.quat[1], k.quat[2], k.quat[3]).invert().multiply(place.quaternion)
        turn = math.inf
        for seat in seats:
            turn = min(turn, seat.angleTo(rel))
        return 0.35 * turn * turn + steep * (1 - math.sin(fall))
    cost = [fn(v) for v in fan]
    best = easiestKey(figure, base, hand, [f.key for f in fan], Obj(prefer=lambda i, *_: cost[i], solved=solved))
    return Obj(key=best, turn=Q().set(*best.quat).invert().multiply(place.quaternion))

# ── Evaluation ───────────────────────────────────────────────────────────────
def copyPose(out, p):
    """Copies a pose into a buffer without allocating; hand shapes are shared by reference."""
    pool = out._pool
    out.root.x = p.root.x
    out.root.y = p.root.y if truthy(p.root.y) else 0
    out.root.z = p.root.z
    out.root.yaw = p.root.yaw or 0
    for k in ["dx", "dy", "dz", "pitch", "yaw", "roll"]:
        out.hips[k] = js_at(p.hips, k) or 0
    for k in ["pitch", "yaw", "roll"]:
        out.spine[k] = js_at(p.spine, k) or 0
        out.head[k] = js_at(p.head, k) or 0
    out.chestLift = p.chestLift or 0
    out.shoulderBreath = p.shoulderBreath or 0
    out.wristLocked = False
    out.gripTargets = None
    if p.spineDistribution:
        d = pool.spineDistribution
        for seg in js_keys(d):
            a = js_at(d, seg)
            b = js_at(p.spineDistribution, seg)
            a.pitch = b.pitch or 0
            a.yaw = b.yaw or 0
            a.roll = b.roll or 0
        out.spineDistribution = d
    else:
        out.spineDistribution = None
    if p.garmentLag:
        out.garmentLag = copyGarmentLag(pool.garmentLag, p.garmentLag)
    else:
        out.garmentLag = None
    for i in range(2):
        a = out.feet[i]
        b = p.feet[i]
        put(a.pos, 0, b.pos[0])
        put(a.pos, 1, b.pos[1])
        put(a.pos, 2, b.pos[2])
        a.yaw = b.yaw or 0
        a.pitch = b.pitch or 0
        a.toeBend = b.toeBend or 0
        a.planted = bool(b.planted)
        a.rocker = (2 if b.planted else 0) if nil(b.rocker) else b.rocker
        if truthy(b.anklePos):
            c = pool.anklePos[i]
            c[0] = b.anklePos[0]
            c[1] = b.anklePos[1]
            c[2] = b.anklePos[2]
            a.anklePos = c
        else:
            a.anklePos = None
        if truthy(b.knee) and length(b.knee) >= 3:
            c = pool.footKnee[i]
            c[0] = b.knee[0]
            c[1] = b.knee[1]
            c[2] = b.knee[2]
            a.knee = c
        elif has(a, "knee"):
            remove_key(a, "knee")
        if truthy(b.quat) and length(b.quat) >= 4:
            c = pool.footQuat[i]
            c[0] = b.quat[0]
            c[1] = b.quat[1]
            c[2] = b.quat[2]
            c[3] = b.quat[3]
            a.quat = c
        elif has(a, "quat"):
            remove_key(a, "quat")
        if b._ankleOff and length(b._ankleOff) >= 6:
            c = pool.ankleOff[i]
            for k in range(6):
                c[k] = b._ankleOff[k]
            a._ankleOff = c
        elif has(a, "_ankleOff"):
            remove_key(a, "_ankleOff")
        h = out.hands[i]
        g = p.hands[i]
        put(h.pos, 0, g.pos[0])
        put(h.pos, 1, g.pos[1])
        put(h.pos, 2, g.pos[2])
        if truthy(g.quat):
            c = pool.handQuat[i]
            c[0] = g.quat[0]
            c[1] = g.quat[1]
            c[2] = g.quat[2]
            c[3] = g.quat[3]
            h.quat = c
        else:
            h.quat = None
        h.hold = default(g.hold, 0)
        h.swivel = default(g.swivel, 0)
        h.elbowCarry = default(g.elbowCarry, 0)
        h.elbowSpread = default(g.elbowSpread, 0)
        h.roll = default(g.roll, 0)
        h.floor = default(g.floor, None)
        h.softZone = default(g.softZone, None)
        h.shape = g.shape
        h.grip = None
    return out

def bow(w, skew=undefined, *_):
    """Height of a unit bow at `w`: a parabola, or one that peaks at 2/3 (`skew` 1) or 1/3 (-1) of the way."""
    if skew is undefined:
        skew = 0
    even = 4 * w * (1 - w)
    if not skew:
        return even
    return lerp(even, 6.75 * w * (1 - w) * (w if skew > 0 else 1 - w), abs(skew))

_kp = [V(), V()]
_kq = [Q(), Q()]

def resolveKey(k, frames=undefined, p=undefined, q=undefined):
    p.set(k.pos[0], k.pos[1], k.pos[2])
    if truthy(k.quat):
        q.set(k.quat[0], k.quat[1], k.quat[2], k.quat[3])
    if k.ref == "head":
        p.applyQuaternion(frames.headQ).add(frames.head)
        if truthy(k.quat):
            q.premultiply(frames.headQ)
    elif k.ref == "thorax":
        p.applyQuaternion(frames.thoraxQ).add(frames.thorax)
        if truthy(k.quat):
            q.premultiply(frames.thoraxQ)

def setQuat(h, i, pool, q):
    c = pool.handQuat[i] if pool else h._q or set_item(h, "_q", [0, 0, 0, 1])
    c[0] = q.x
    c[1] = q.y
    c[2] = q.z
    c[3] = q.w
    h.quat = c

def writeKey(h, k, frames, *_):
    """Writes a key into one hand of a pose."""
    resolveKey(k, frames, _kp[0], _kq[0])
    put(h.pos, 0, _kp[0].x)
    put(h.pos, 1, _kp[0].y)
    put(h.pos, 2, _kp[0].z)
    if truthy(k.quat):
        setQuat(h, 0, None, _kq[0])
    else:
        h.quat = None
    h.hold = k.hold
    h.swivel = k.swivel
    h.elbowCarry = k.carry
    h.elbowSpread = default(k.spread, 0)
    h.roll = k.roll
    h.floor = k.floor
    if k.shape:
        h.shape = k.shape

CHANNELS = freeze_data(Obj({"head.pitch": ["head", "pitch"], "head.yaw": ["head", "yaw"], "head.roll": ["head", "roll"],
    "spine.pitch": ["spine", "pitch"], "spine.yaw": ["spine", "yaw"], "spine.roll": ["spine", "roll"],
    "hips.dx": ["hips", "dx"], "hips.dy": ["hips", "dy"], "hips.dz": ["hips", "dz"], "hips.pitch": ["hips", "pitch"],
    "hips.yaw": ["hips", "yaw"], "hips.roll": ["hips", "roll"], "chestLift": [None, "chestLift"],
    "shoulderBreath": [None, "shoulderBreath"]}))

def channelAt(segs, t):
    v = 0
    for i in range(len(segs)):
        g = segs[i]
        if t <= g.t0:
            break
        v = g.to if t >= g.t1 else g["from"] + (g.to - g["from"]) * g.ease(div(t - g.t0, g.t1 - g.t0))
    return v

def breathing(clock):
    """Quiet breathing at 15 breaths a minute, layered on every plan through `clock`."""
    return 0.5 - 0.5 * math.cos(2 * math.pi * clock / 4)

def createScore(figure, base, opts=undefined):
    """Starts a score on `figure` over the static pose `base`. `from` hands over the key each hand
    holds at the start (default: its place in the base pose).
    """
    opts = default(opts, Obj())
    from_ = opts["from"]
    if from_ is undefined:
        from_ = [None, None]
    tracks = [Obj(hand=hand, segs=[], last=baseKey(base, hand) if nil(js_at(from_, hand)) else js_at(from_, hand),
        t=0) for hand in [0, 1]]
    channels = Map()
    props = []
    events = []
    scale = figure.dims.scale
    basis = createBodyFrames()
    evalBodyFrames(figure, base, basis)
    def stageOf(k):
        p = V()
        q = Q()
        resolveKey(k, basis, p, q)
        return Obj(p=p, q=q if truthy(k.quat) else None)
    def shapeOf(k, *_):
        return resolveHandShape("relaxed") if nil(k.shape) else k.shape

    def paceTo(hand, k, opts=undefined, *_):
        vigor, spinRate = fields(opts, vigor=1, spinRate=190)
        a = stageOf(tracks[hand].last)
        b = stageOf(k)
        path = a.p.distanceTo(b.p)
        turn = div(a.q.angleTo(b.q), DEG) * div(1.875, spinRate) if a.q and b.q else 0.55 if a.q or b.q else 0
        return max(0.3, planReachDuration(path, Obj(vigor=vigor)), turn)
    def move(hand, k, opts=undefined, *_):
        duration, at, lift, out, ahead, skew, grasp, open, vigor, release, ease = fields(opts, duration=0, at=None,
            lift=0, out=0, ahead=0, skew=0, grasp=False, open=None, vigor=1, release=False, ease=minJerk)
        tr = tracks[hand]
        t0 = tr.t if nil(at) else at
        if t0 < tr.t - 1e-9:
            raise RangeError(f"score.move: hand {text(hand)} is busy until {text(tr.t)} s")
        if t0 > tr.t:
            score.wait(hand, t0 - tr.t)
        T1 = duration or score.paceTo(hand, k, Obj(vigor=vigor))
        a = shapeOf(tr.last)
        b = shapeOf(k)
        shape = None
        if a != b:
            plan = createReachGrasp(merge(Obj({"from": a, "grasp": b, "duration": T1}),
                open)) if grasp else planHandTransition(a, b, Obj(duration=min(T1, 0.7 * T1 + 0.1) if release else T1))
            T1 = max(T1, plan.duration)
            shape = createReachGrasp(merge(Obj({"from": a, "grasp": b, "duration": T1}),
                open)) if grasp and plan.duration < T1 else plan
        side = rootSpace(base, hand)
        arc = side.dir(out * scale, lift * scale, ahead * scale)
        tr.segs.append(Obj(t0=t0, t1=t0 + T1, a=tr.last, b=k, arc=freeze_data(arc), shape=shape, overlay=None,
            ease=ease, skew=skew))
        tr.last = k
        tr.t = t0 + T1
        return tr.t
    def wait(hand, duration, opts=undefined, *_):
        overlay, shape = fields(opts, overlay=None, shape=None)
        tr = tracks[hand]
        if not duration >= 0:
            raise RangeError("score.wait: duration must be zero or more")
        tr.segs.append(Obj(t0=tr.t, t1=tr.t + duration, a=tr.last, b=tr.last, arc=None, shape=shape, overlay=overlay))
        tr.t += duration
        return tr.t
    def rebase(hand, k, *_):
        tracks[hand].last = k
    def body(name, value=undefined, t0=undefined, t1=undefined, ease=undefined, *_):
        if ease is undefined:
            ease = minJerk
        if not js_at(CHANNELS, name):
            raise RangeError(f"score.body: unknown channel \"{text(name)}\"")
        if not t1 > t0:
            raise RangeError("score.body: the end must follow the start")
        list_ = default(channels.get(name), [])
        last = js_at(list_, len(list_) - 1)
        if last and t0 < last.t1 - 1e-9:
            raise RangeError(f"score.body: {text(name)} is still moving at {text(t0)} s")
        list_.append(Obj({"t0": t0, "t1": t1, "from": last.to if last else 0, "to": value, "ease": ease}))
        channels.set(name, list_)
        return t1
    def prop(obj, t, state, *_):
        entry = next((p for p in props if p.obj == obj), undefined)
        if not entry:
            props.append((entry := Obj(obj=obj, segs=[], update=None)))
        entry.segs.append(merge(Obj(t=max(0, t)), state))
        entry.segs.sort(key=lambda x: x.t)
        return entry
    def fetch(hand, hold, place, opts=undefined, *_):
        lift, at, settle, grasp = fields(opts, lift=0.05, at=None, settle=1, grasp=True)
        pick = pickUp(figure, base, hand, hold, place)
        score.prop(hold.prop, 0, Obj(rest=place))
        score.move(hand, pick.key, Obj(grasp=grasp, lift=lift, at=at))
        score.wait(hand, 0.16)
        got = score.time(hand)
        score.prop(hold.prop, got - 0.08, Obj(hold=hold, turn=pick.turn))
        score.prop(hold.prop, got, Obj(hold=hold, regrip=Obj({"from": pick.turn, "duration": settle})))
        return merge(pick, place=place, hold=hold)
    def putBack(hand, pick, opts=undefined, *_):
        lift, at, home = fields(opts, lift=0.05, at=None, home=True)
        t0 = max(score.time(hand), default(at, 0))
        T1 = max(1, score.paceTo(hand, pick.key))
        score.move(hand, pick.key, Obj(lift=lift, at=t0, duration=T1))
        score.prop(pick.hold.prop, t0, Obj(hold=pick.hold, regrip=Obj({"from": pick.hold.toProp, "to": pick.turn,
            "duration": T1})))
        score.wait(hand, 0.14)
        score.prop(pick.hold.prop, score.time(hand) - 0.07, Obj(rest=pick.place))
        if home:
            score.move(hand, baseKey(base, hand), Obj(lift=lift, release=True))
        return score.time(hand)
    def drive(obj, update=undefined, *_):
        (score.prop(obj, 0, Obj()) if nil(got := next((p for p in props if p.obj == obj),
            undefined)) else got).update = update
    def bow(lean, t0=undefined, t1=undefined, *_):
        score.body("spine.pitch", lean, t0, t1)
        score.body("hips.dz", -0.1 * lean * scale, t0, t1)
        return t1
    def mark(type_=undefined, t=undefined, duration=undefined, extra=undefined, *_):
        if duration is undefined:
            duration = 0
        if extra is undefined:
            extra = None
        events.append(merge(Obj(type=type_, t=t, duration=duration), extra))
        return t
    def finish(name=undefined, opts=undefined, *_):
        duration, info = fields(opts, duration=None, info=Obj())
        end = max(tracks[0].t, tracks[1].t) if nil(duration) else duration
        for tr in tracks:
            if tr.t < end:
                score.wait(tr.hand, end - tr.t)
        return buildPlan(name, figure, base, Obj(tracks=tracks, channels=channels, props=props, events=events, end=end,
            info=info))
    score = Obj(figure=figure, base=base, frames=basis, events=events, 
# Straight distance from where a hand is to a key, in metres.
pathTo=lambda hand, k, *_: stageOf(tracks[hand].last).p.distanceTo(stageOf(k).p), 
# Time one hand would take to a key at its own pace.
paceTo=paceTo, 
# Moves a hand to `k`. `duration` defaults to its own pace; `lift`, `out` and `ahead` bow the
# path in metres at `RIG.height` and `skew` moves the top of the bow toward the end (1) or the
# start (-1), to come down on a thing or rise straight off it; `grasp: true` pre-shapes the fingers for an object, with
# `open` for the `peak` and `overshoot` of `createReachGrasp`. `ease`
# maps time to path, both 0..1; the default is the minimum-jerk stroke.
move=move, 
# Holds a hand still, or under a small `overlay(u, seconds, position, quaternion)`.
wait=wait, 
# Makes `k` the place the next stroke starts from, after an overlay has carried the hand there.
rebase=rebase, time=lambda hand, *_: tracks[hand].t, keyOf=lambda hand, *_: tracks[hand].last, 
# Eases a body channel to `value` (added to the base pose) between two times.
body=body, 
# Hands a prop over at time `t`: `{ rest }`, `{ hold }`, `{ head }`, `{ fall }` or `{ hidden }`.
# With `hold`, `turn` replaces the rotation of the prop in the hand, and `regrip: { from, to,
# duration, ease }` turns it from one to the other (`to` defaults to the hold's own).
prop=prop, 
# Reaches for a prop at rest, takes it and turns it into `hold` over the next `settle` seconds.
# Returns the pick, for `putBack`.
fetch=fetch, 
# Returns a fetched prop to its place and takes the hand back to the base pose.
putBack=putBack, 
# Registers a per-frame setter `(t, prop) => void` for a prop's own state.
drive=drive, 
# Bows the trunk by `lean` radians between two times; the hips give way and the head stays up.
bow=bow, mark=mark, finish=finish)
    return score

def buildPlan(name=undefined, figure=undefined, base=undefined, opts=undefined):
    tracks, channels, props, events, end, info = opts.tracks, opts.channels, opts.props, opts.events, opts.end, opts.info
    pose = createPoseBuffer()
    probe = createPoseBuffer()
    frames = createBodyFrames()
    probeFrames = createBodyFrames()
    shapes = [createHandShapeBuffer() for _ in [0, 1]]
    probeShapes = [createHandShapeBuffer() for _ in [0, 1]]
    lanes = [Obj(group=CHANNELS[key_][0], field=CHANNELS[key_][1], segs=segs) for key_, segs, *_ in [*channels]]
    s = figure.dims.scale
    hasBodyMotion = any(l.group == "hips" or l.group == "spine" for l in lanes)
    baseRx = base.root.x if truthy(base.root.x) else 0
    baseRy = base.root.y if truthy(base.root.y) else 0
    baseRz = base.root.z if truthy(base.root.z) else 0
    baseYaw = base.root.yaw or 0
    baseCos = math.cos(baseYaw)
    baseSin = math.sin(baseYaw)
    baseHdx = base.hips.dx or 0
    baseHdy = base.hips.dy or 0
    baseHdz = base.hips.dz or 0
    baseHyaw = base.hips.yaw or 0
    baseSpPitch = base.spine.pitch or 0
    baseSpYaw = base.spine.yaw or 0
    baseSpRoll = base.spine.roll or 0
    def scorePelvisPath(tau=undefined, scratch=undefined, *_):
        tc = clamp(tau, 0, end)
        dx = baseHdx
        dy = baseHdy
        dz = baseHdz
        hy = baseHyaw
        spP = baseSpPitch
        spY = baseSpYaw
        spR = baseSpRoll
        for i in range(len(lanes)):
            l = lanes[i]
            if l.group == "hips":
                v = channelAt(l.segs, tc)
                if l.field == "dx":
                    dx += v
                elif l.field == "dy":
                    dy += v
                elif l.field == "dz":
                    dz += v
                elif l.field == "yaw":
                    hy += v
            elif l.group == "spine":
                v = channelAt(l.segs, tc)
                if l.field == "pitch":
                    spP += v
                elif l.field == "yaw":
                    spY += v
                elif l.field == "roll":
                    spR += v
        lx = dx - 0.22 * s * math.sin(spR)
        lz = dz + 0.22 * s * math.sin(spP)
        wx = baseRx + lx * baseCos + lz * baseSin
        wy = baseRy + dy - 0.22 * s * (1 - math.cos(spP))
        wz = baseRz - lx * baseSin + lz * baseCos
        wyaw = baseYaw + hy + 0.55 * spY
        o = scratch or Obj(x=0, y=0, z=0, yaw=0)
        o.x = wx
        o.y = wy
        o.z = wz
        o.yaw = wyaw
        if truthy(o.pos):
            put(o.pos, 0, wx)
            put(o.pos, 1, wy)
            put(o.pos, 2, wz)
        return o

    def write(out=undefined, fr=undefined, buffers=undefined, t=undefined, clock=undefined, fingers=undefined):
        copyPose(out, base)
        for i in range(len(lanes)):
            l = lanes[i]
            v = channelAt(l.segs, t)
            if l.group:
                out[l.group][l.field] += v
                # A pose with explicit segments ignores `spine`, so the share goes to the segments.
                if l.group == "spine" and out.spineDistribution:
                    lumbar = 0.42 if l.field == "pitch" else 0.14 if l.field == "yaw" else 0.35
                    out.spineDistribution.lumbar[l.field] += lumbar * v
                    out.spineDistribution.thoracic[l.field] += (1 - lumbar) * v
            else:
                out[l.field] += v * s
        b = breathing(clock)
        out.chestLift += 0.0032 * s * b
        out.shoulderBreath += 0.003 * s * b
        if fingers and hasBodyMotion:
            out.garmentLag = clothSwingForFigure(figure, scorePelvisPath, t, None, out._pool.garmentLag)
        evalBodyFrames(figure, out, fr)
        for i in range(2):
            segs = tracks[i].segs
            k = length(segs) - 1
            while k > 0 and t < segs[k].t0:
                k -= 1
            g = js_at(segs, k)
            if not g:
                continue
            span = g.t1 - g.t0
            u = clamp((t - g.t0) / span) if span > 0 else 1
            w = 1 if js_same(g.a, g.b) else g.ease(u)
            h = out.hands[i]
            a = g.a
            c = g.b
            resolveKey(a, fr, _kp[0], _kq[0])
            if a == c:
                _kp[1].copy(_kp[0])
                _kq[1].copy(_kq[0])
            else:
                resolveKey(c, fr, _kp[1], _kq[1])
            _kp[0].lerp(_kp[1], w)
            if g.arc:
                e = bow(w, g.skew)
                _kp[0].x += g.arc[0] * e
                _kp[0].y += g.arc[1] * e
                _kp[0].z += g.arc[2] * e
            locked = True
            if truthy(a.quat) and truthy(c.quat):
                _kq[0].slerp(_kq[1], w)
                h.hold = lerp(a.hold, c.hold, w)
            elif truthy(c.quat):
                _kq[0].copy(_kq[1])
                h.hold = w * c.hold
            elif truthy(a.quat):
                h.hold = (1 - w) * a.hold
            else:
                locked = False
            if g.overlay:
                g.overlay(u, t - g.t0, _kp[0], _kq[0])
            put(h.pos, 0, _kp[0].x)
            put(h.pos, 1, _kp[0].y)
            put(h.pos, 2, _kp[0].z)
            if locked:
                setQuat(h, i, out._pool, _kq[0])
            else:
                h.quat = None
                h.hold = 0
            h.swivel = lerp(a.swivel, c.swivel, w)
            h.elbowCarry = lerp(a.carry, c.carry, w)
            h.elbowSpread = lerp(default(a.spread, 0), default(c.spread, 0), w)
            h.roll = lerp(a.roll, c.roll, w)
            h.floor = lerp(a.floor, c.floor, w) if not nil(a.floor) and not nil(c.floor) else None
            if fingers:
                h.shape = g.shape.sample(t - g.t0, buffers[i]) if g.shape else h.shape if nil(got := a.shape
                    if nil(c.shape) else c.shape) else got
        return out

    def segAt(entry, t):
        k = 0

        for i in range(1, length(entry.segs)):
            if entry.segs[i].t <= t + 1e-9:
                k = i

        return entry.segs[k]
    _p = V()
    _q = Q()
    _turn = Q()

    # While the fingers shift their grip, the prop turns from one seat in the hand to the next.
    def turnInHand(g, t):
        if not g.regrip:
            return g.hold.toProp if nil(g.turn) else g.turn
        return _turn.copy(g.regrip["from"]).slerp(g.hold.toProp if nil(g.regrip.to) else g.regrip.to,
            default(g.regrip.ease, minJerk)(clamp(div(t - g.t, g.regrip.duration))))

    def seatProp(e, t, solved):
        stage = figure.root.parent
        g = segAt(e, t)
        tag = get(e.obj.userData.nx, "prop")
        e.obj.visible = not g.hidden
        if tag:
            tag.held = bool(g.hold or g.head or g.held)
        if g.hold and solved:
            _q.copy(figure.root.quaternion).multiply(figure.arms[g.hold.hand].end.quaternion).multiply(turnInHand(g, t))
            g.hold.attach(_q)
        elif g.head and solved:
            _q.copy(g.head.quaternion).premultiply(frames.headQ)
            _p.copy(g.head.position).applyQuaternion(frames.headQ).add(frames.head)
            _motions.setStageTransform(e.obj, stage, _p, _q)
        elif not g.hidden and (g.hold or g.head or g.fall or truthy(g.rest)):
            plan.propAt(e.obj, t, _p, _q)
            _motions.setStageTransform(e.obj, stage, _p, _q)
        if e.update:
            e.update(t, e.obj)

    def at_2(t=undefined, clock=undefined, *_):
        if clock is undefined:
            clock = t
        return write(pose, frames, shapes, clamp(t, 0, end), clock, True)
    def apply(t, clock=undefined, *_):
        if clock is undefined:
            clock = t
        x = clamp(t, 0, end)
        figure.applyPose(plan.at(x, clock))
        for i in range(len(props)):
            seatProp(props[i], x, True)
        return pose
    def seat(obj=undefined, t=undefined, *_):
        e = next((p for p in props if p.obj == obj), undefined)
        if e:
            seatProp(e, clamp(t, 0, end), False)
    def propAt(obj, t, position, quaternion, clock=undefined, *_):
        if clock is undefined:
            clock = t
        e = next((p for p in props if p.obj == obj), undefined)
        x = clamp(t, 0, end)
        g = segAt(e, x)
        if g.hold or g.head:
            write(probe, probeFrames, probeShapes, x, clock, False)
        if g.hold:
            h = probe.hands[g.hold.hand]
            quaternion.set(h.quat[0], h.quat[1], h.quat[2], h.quat[3]).multiply(turnInHand(g, x))
            position.copy(g.hold.at).multiply(g.hold.prop.scale).applyQuaternion(quaternion).negate()
            position.x += h.pos[0]
            position.y += h.pos[1]
            position.z += h.pos[2]
        elif g.head:
            quaternion.copy(g.head.quaternion).premultiply(probeFrames.headQ)
            position.copy(g.head.position).applyQuaternion(probeFrames.headQ).add(probeFrames.head)
        elif g.fall:
            g.fall(x - g.t, position, quaternion)
        elif truthy(g.rest):
            position.copy(g.rest.position)
            quaternion.copy(g.rest.quaternion)
        return position
    def mouthAt(t, position, direction, clock=undefined, *_):
        if clock is undefined:
            clock = t
        write(probe, probeFrames, probeShapes, clamp(t, 0, end), clock, False)
        position.copy(probeFrames.mouth)
        direction.set(0, -0.12, 1).normalize().applyQuaternion(probeFrames.headQ)
        return position
    plan = Obj(name=name, figure=figure, base=base, duration=end, info=info, events=freeze_data(sort(map_with(events,
        (lambda value, *_: freeze_data(value))), lambda a, b: a.t - b.t)), props=[p.obj for p in props], 
# Keys each hand starts and ends on, to continue from in the next plan.
keys=Obj(start=[tr.segs[0].a for tr in tracks], end=[tr.last for tr in tracks]), segments=[tr.segs
    for tr in tracks], frames=frames, 
# Pose at `t` seconds, in a buffer that the next call overwrites.
at=at_2, 
# Poses the figure and places every prop.
apply=apply, 
# Puts one prop where this plan has it at `t`, whatever the figure is doing now.
seat=seat, 
# Planned stage transform of a prop at `t`, from the score alone. Exact while the arm reaches
# its target; used for smoke, which needs the past positions of a tip.
propAt=propAt, 
# Stage point of the lips and the direction they face at `t`.
mouthAt=mouthAt)
    return plan

def chainPlans(plans):
    """Joins plans end to end on one clock in seconds. Each plan must start on the keys the one before
    it ended on; `chain` checks that, so a seam can never jump.
    """
    if not len(plans):
        raise RangeError("chainPlans: at least one plan is required")
    starts = []
    t = 0
    for i, p in pairs(plans):
        starts.append(t)
        t += p.duration
        if i == 0:
            continue
        prev = js_at(plans, i - 1)
        if p.figure != prev.figure:
            raise RangeError("chainPlans: plans belong to different figures")
        for h in range(2):
            a = prev.keys.end[h]
            b = p.keys.start[h]
            same = a == b or a.ref == b.ref and all(abs(v - b.pos[k]) < 1e-6 for k,
                v in enumerate(a.pos)) and (not truthy(a.quat) and not truthy(b.quat) if not truthy(a.quat)
                or not truthy(b.quat) else abs(abs(fold(a.quat, lambda s, v, k: s + v * b.quat[k], 0)) - 1) < 1e-9)
            if not same:
                raise RangeError(f"chainPlans: hand {h} jumps between \"{text(prev.name)}\" and \"{text(p.name)}\"")
    def pick(x, *_):
        i = len(plans) - 1
        while i > 0 and x < starts[i]:
            i -= 1
        return i
    # A prop that the current plan does not mention stays where the last plan that used it left it,
    # or waits where the first plan to use it will find it. Without this, seeking would strand it.
    def fn(p, i):
        list_ = []
        for other in plans:
            def fn(obj):
                if includes(p.props, obj) or any(e.obj == obj for e in list_):
                    return
                from_ = i - 1
                while from_ >= 0 and not includes(plans[from_].props, obj):
                    from_ -= 1
                next_ = from_ if from_ >= 0 else next((i_ for i_, q in enumerate(plans) if includes(q.props, obj)), -1)
                list_.append(Obj(obj=obj, plan=plans[next_], t=plans[next_].duration if from_ >= 0 else 0))
            for_each(other.props, fn)
        return list_
    idle = map_with(plans, fn)
    events = []
    for i, p in pairs(plans):
        for e in p.events:
            events.append(freeze_data(merge(e, t=e.t + starts[i], plan=p.name)))
    def at_2(x=undefined, *_):
        i = pick(x)
        return plans[i].at(x - starts[i], x)
    def apply(x, *_):
        i = pick(x)
        pose = plans[i].apply(x - starts[i], x)
        k = 0
        while k < length(idle[i]):
            idle[i][k].plan.seat(idle[i][k].obj, idle[i][k].t)
            k += 1
        return pose
    def propAt(obj, x, p, q, *_):
        i = pick(x)
        return plans[i].propAt(obj, x - starts[i], p, q, x)
    def mouthAt(x, p, d, *_):
        i = pick(x)
        return plans[i].mouthAt(x - starts[i], p, d, x)
    return freeze_data(Obj(plans=freeze_data([*plans]), starts=freeze_data(starts), duration=t,
        events=freeze_data(events), figure=plans[0].figure, planAt=pick, at=at_2, apply=apply, propAt=propAt,
        mouthAt=mouthAt))

def definePropController(name, planner):
    """Turns a planner into the engine's usual pair: `pose(figure, base, opts)` with a normalised phase
    `u` (or `t` in seconds), and `apply` with the same arguments, which also places the props. The
    plan is built on the first call and reused while the arguments stay the same.
    """
    last = None
    def same(figure, base, opts):
        if not last or last.figure != figure or not js_same(last.base, base):
            return False
        n = 0
        for k in js_keys(opts):
            if k == "u" or k == "t" or k == "clock":
                continue
            n += 1
            if js_at(last.opts, k) != js_at(opts, k):
                return False
        return n == last.count
    def planFor(figure, base, opts):
        nonlocal last
        if opts.plan:
            return opts.plan
        if not same(figure, base, opts):
            kept = merge(opts)
            remove_key(kept, "u")
            remove_key(kept, "t")
            remove_key(kept, "clock")
            last = Obj(figure=figure, base=base, opts=kept, count=len(js_keys(kept)), plan=planner(figure, base, kept))
        return last.plan
    def time(plan, opts=undefined, *_):
        return opts.t if opts.t is not undefined else clamp(default(opts.u, 0)) * plan.duration
    def pose(figure=undefined, base=undefined, opts=undefined, *_):
        if opts is undefined:
            opts = Obj()
        p = planFor(figure, base, opts)
        t = time(p, opts)
        return p.at(t, default(opts.clock, t))
    def apply(figure, base=undefined, opts=undefined, *_):
        if opts is undefined:
            opts = Obj()
        p = planFor(figure, base, opts)
        t = time(p, opts)
        return p.apply(t, default(opts.clock, t))
    define_property(pose, "name", Obj(value=name))
    define_property(apply, "name", Obj(value=replace(name, Regex("^pose"), "apply")))
    return freeze_data(Obj(pose=pose, apply=apply, plan=planner))

