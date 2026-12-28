# SPDX-License-Identifier: MIT
# Translated from src/characters/tea.js. Do not edit.
"""NEngine Tea Choreography — sipping hot tea from a waisted glass, sugar and stirring

`planTeaSip`, `planTeaStir` and `planTeaRest` return seek-safe plans on one clock in seconds
(`at`, `apply`, `events`); `planTeaSession` chains them. The glass stands on its saucer on a
table, or on a saucer the other hand holds. Right and left hands, seated and standing.

The hold is its own grip: thumb against index near the rim, the middle finger under the index on
the neck, ring and little finger free, nothing on the hot belly.

Timing. Healthy adults drinking from a glass take 1.21 s to reach and grasp, 1.15 s to the mouth,
1.71 s at it, 1.77 s back and 1.00 s to return the hand; the reach peaks after 34% of its time and
the shoulder is 39 deg out at the mouth (Alt Murphy et al. 2006, n = 20). Gaze leads the hand by
0.56 s (Land et al. 1999, tea making). Timed frame by frame on two openly licensed films: a man
with a small glass of tea and a saucer in the other hand (Wikimedia Commons, CC0) lowers it to
the chest in 0.7 to 0.8 s and keeps it there; a family meal of 1897 (public domain, transfer
speed uncertain) shows 0.8 s up, 0.9 to 1.0 s at the lips, 0.8 s down and 1.2 s before the next
sip. Natural sips of water are 16 ml, instructed ones 7 ml (Bennett et al. 2009); 8 ml is
assumed for hot tea. Stirring pace and blowing are working values.
"""
import math
from ..js import (Float64Array, Map, Obj, RangeError, assign, at as js_at, default, div, fields, flat, for_each,
    freeze_data, frozen, get, includes, irange, iround, is_integer, join, length as js_length, merge, nil, omit, pairs,
    put, slice_of, sort, take as js_take, text, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, hash01, lerp, DEG
from .figures import clonePose, resolveHandShape
from .hand_model import (createHandFrame, createHandJoints, createHandShapeBuffer, fingertipPadTo, handShapeFromJoints,
    HAND_JOINT_LIMITS, readHandShape, solveHandFrame, HAND_FORM)
from .hand_grasp import fitCylinderGrasp, fitPinchGrasp
from .hand_motion import createReachGrasp, planHandTransition
from .prop_choreography import (MOUTH, SKULL, baseKey, chainPlans, comfortSpin, copyPose, createBodyFrames, createHold,
    createScore, definePropController, easiestKey, evalBodyFrames, pickUp, placeKey, rootSpace, smoothStroke, stemGap,
    poseKey, writeKey, bow)
from .pose_schema import createPoseBuffer
from .tea_glass import (TEA_CAPACITY, TEA_GLASS, TEA_SPOON, teaGlassDistance, teaSaucerTop, teaSaucerUnder, teaTiltFor)
from .smoking import placeOf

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
UP = V(0, 1, 0)
RIGHT = V(1, 0, 0)
ML = 1e-6

# Supported realistic tulip tea-glass holds selectable via `hold`.
TEA_HOLDS = freeze_data(["pinch_rim", "wrap_body", "base_cupped", "saucer_two_hand"])

# Durations in seconds; `basis` in the header.
TEA_TIMING = freeze_data(Obj(look=0.45, reach=1.15, settle=0.24, lift=1.35, blow=1.15, sip=1.0, tilt=0.5, swallow=0.7,
    lower=1.6, toChest=1.0, rest=0.3, release=1.05, sipVolume=8 * ML, stirTurn=0.72, stirTurns=6))

def reachEase(u=undefined, *_):
    return smoothStroke(u, 0.9)

def landEase(u=undefined, *_):
    return smoothStroke(u, 0.7)

def evenEase(u, *_):
    return smoothStroke(u, 0.15)

# ── Holds ────────────────────────────────────────────────────────────────────
# Gap in canonical metres between the balls of one digit and the glass fixed in the hand.
_c = V()
_u = V()
_n1 = V()

def glassGap(frame, digit, scale, refY=undefined):
    if refY is undefined:
        refY = TEA_GLASS.gripY
    B = frame.balls
    gap = math.inf
    i = (digit * 16 + frame.form["from"][digit]) * 4
    while i < (digit + 1) * 64:
        x = B[i] - _c.x
        y = B[i + 1] - _c.y
        z = B[i + 2] - _c.z
        h = x * _u.x + y * _u.y + z * _u.z
        rad = math.sqrt(max(0, x * x + y * y + z * z - h * h))
        gap = min(gap, div(teaGlassDistance(rad * scale, refY + h * scale, 0), scale) - B[i + 3])
        i += 4
    return gap

def fitTeaWrapHold(slant=undefined, *_):
    """Full-hand wrap around the upper waist & body of the tulip glass (all five digits conformed to
    the exact waisted glass profile with `<= 1.0 mm` penetration and staying clear of the saucer rim).
    """
    def fn(frame=undefined, figure=undefined, *_):
        scale = figure.scale
        form = get(get(figure.hands, 0), "form") or HAND_FORM
        fit = fitCylinderGrasp(Obj(radius=0.0262, half=0.032, tilt=12, arch=12, figure=figure))
        joints = Float64Array(readHandShape(fit.shape, createHandJoints(), [0, 0, 0]))
        hand = createHandFrame(form)
        solveHandFrame(joints, hand)
        ax = fit.object.axis
        c = fit.object.center
        _u.set(ax[0], ax[1], ax[2]).normalize()
        if _u.x < 0:
            _u.negate()
        if slant:
            _u.applyAxisAngle(_n1.set(0, 1, 0), slant).normalize()
        yCenter = 0.060 + 0.006 * max(0, scale - 1)
        _c.set(c[0], c[1], c[2])
        def closeTo(digit, joint, from_, to):
            lo = clamp(joints[joint] + from_ * DEG, HAND_JOINT_LIMITS[joint][0], HAND_JOINT_LIMITS[joint][1])
            hi = clamp(joints[joint] + to * DEG, HAND_JOINT_LIMITS[joint][0], HAND_JOINT_LIMITS[joint][1])
            for k in range(24):
                joints[joint] = (lo + hi) * 0.5
                solveHandFrame(joints, hand)
                if glassGap(hand, digit, scale, yCenter) > 0.0005:
                    lo = joints[joint]
                else:
                    hi = joints[joint]
            joints[joint] = lo
            solveHandFrame(joints, hand)
        for d in range(1, 5):
            closeTo(d, 4 * d, -32, 48)
        closeTo(0, 2, -32, 42)
        # If any primary grip digit still sits off the tulip waist, bend its PIP/IP joint smoothly to meet it.
        for d in range(3):
            if glassGap(hand, d, scale, yCenter) > 0.0008:
                closeTo(d, 3 if d == 0 else 4 * d + 2, -10, 42)
        # Refine any digit that still sits slightly inside due to the flared tulip silhouette.
        for d in range(5):
            g = glassGap(hand, d, scale, yCenter)
            if g < 0.00035:
                J = 1 if d == 0 else 4 * d
                lo = joints[J]
                hi = clamp(joints[J] + (22 if d == 0 else -22) * DEG, HAND_JOINT_LIMITS[J][0], HAND_JOINT_LIMITS[J][1])
                for k in range(20):
                    joints[J] = (lo + hi) * 0.5
                    solveHandFrame(joints, hand)
                    if glassGap(hand, d, scale, yCenter) < 0.0004:
                        lo = joints[J]
                    else:
                        hi = joints[J]
                joints[J] = hi
                solveHandFrame(joints, hand)
        solveHandFrame(joints, hand)
        dy = div(TEA_GLASS.gripY - yCenter, scale)
        contact = [_c.x + _u.x * dy, _c.y + _u.y * dy, _c.z + _u.z * dy]
        gaps = [glassGap(hand, d, scale, yCenter) * scale for d in [0, 1, 2, 3, 4]]
        return Obj(shape=handShapeFromJoints(joints, contact), object=fit.object, kind="glass", axis=[_u.x, _u.y, _u.z],
            toPalm=[0, 1, 0], gaps=gaps)
    return fn

def fitTeaBaseHold(slant=undefined, *_):
    """Cupped lower-body/base hold: palm arched at a gentle slant so the four fingers & thumb cradle
    the waisted belly just above the saucer rim (`<= 1.0 mm` penetration, clear of the dish).
    """
    def fn(frame=undefined, figure=undefined, *_):
        scale = figure.scale
        form = get(get(figure.hands, 0), "form") or HAND_FORM
        fit = fitCylinderGrasp(Obj(radius=0.0268, half=0.028, tilt=22, arch=20, curl=22, figure=figure))
        joints = Float64Array(readHandShape(fit.shape, createHandJoints(), [0, 0, 0]))
        hand = createHandFrame(form)
        solveHandFrame(joints, hand)
        ax = fit.object.axis
        c = fit.object.center
        _u.set(ax[0], ax[1], ax[2]).normalize()
        if _u.x < 0:
            _u.negate()
        if slant:
            _u.applyAxisAngle(_n1.set(0, 1, 0), slant).normalize()
        yCenter = 0.062 + 0.009 * max(0, scale - 1)
        _c.set(c[0], c[1], c[2])
        def closeTo(digit, joint, from_, to):
            lo = clamp(joints[joint] + from_ * DEG, HAND_JOINT_LIMITS[joint][0], HAND_JOINT_LIMITS[joint][1])
            hi = clamp(joints[joint] + to * DEG, HAND_JOINT_LIMITS[joint][0], HAND_JOINT_LIMITS[joint][1])
            for k in range(24):
                joints[joint] = (lo + hi) * 0.5
                solveHandFrame(joints, hand)
                if glassGap(hand, digit, scale, yCenter) > 0.0005:
                    lo = joints[joint]
                else:
                    hi = joints[joint]
            joints[joint] = lo
            solveHandFrame(joints, hand)
        for d in range(1, 5):
            closeTo(d, 4 * d, -32, 48)
        closeTo(0, 2, -32, 42)
        for d in range(3):
            if glassGap(hand, d, scale, yCenter) > 0.0008:
                closeTo(d, 3 if d == 0 else 4 * d + 2, -10, 42)
        for d in range(5):
            g = glassGap(hand, d, scale, yCenter)
            if g < 0.00035:
                J = 1 if d == 0 else 4 * d
                lo = joints[J]
                hi = clamp(joints[J] + (22 if d == 0 else -22) * DEG, HAND_JOINT_LIMITS[J][0], HAND_JOINT_LIMITS[J][1])
                for k in range(20):
                    joints[J] = (lo + hi) * 0.5
                    solveHandFrame(joints, hand)
                    if glassGap(hand, d, scale, yCenter) < 0.0004:
                        lo = joints[J]
                    else:
                        hi = joints[J]
                joints[J] = hi
                solveHandFrame(joints, hand)
        solveHandFrame(joints, hand)
        dy = div(TEA_GLASS.gripY - yCenter, scale)
        contact = [_c.x + _u.x * dy, _c.y + _u.y * dy, _c.z + _u.z * dy]
        gaps = [glassGap(hand, d, scale, yCenter) * scale for d in [0, 1, 2, 3, 4]]
        return Obj(shape=handShapeFromJoints(joints, contact), object=fit.object, kind="glass", axis=[_u.x, _u.y, _u.z],
            toPalm=[0, 1, 0], gaps=gaps)
    return fn

def fitGlassHold(slant=undefined, *_):
    """Thumb, index and middle finger round the neck of the glass, ring and little finger free. `slant`
    turns the glass in the fingers about the line from thumb to index, so they can rise around it.
    """
    def fn(frame=undefined, figure=undefined, *_):
        scale = figure.scale
        form = get(get(figure.hands, 0), "form") or HAND_FORM
        fit = fitPinchGrasp(Obj(thickness=TEA_GLASS.gripRadius * 2, style="chuck", figure=figure))
        slab = fit.object
        joints = Float64Array(readHandShape(fit.shape, createHandJoints(), [0, 0, 0]))
        hand = createHandFrame(form)
        solveHandFrame(joints, hand)
        # The glass stands across the fingertips with its rim on the side of the index finger.
        P = hand.points
        side = slab.across
        sign = 1 if (P[21] - P[33]) * side[0] + (P[22] - P[34]) * side[1] + (P[23] - P[35]) * side[2] > 0 else -1
        _u.set(side[0], side[1], side[2]).multiplyScalar(sign).applyAxisAngle(_n1.set(slab.normal[0], slab.normal[1],
            slab.normal[2]), slant).normalize()
        _c.set(slab.center[0], slab.center[1], slab.center[2])
        def close(digit, joint=undefined, from_=undefined, to=undefined, target=0.00025):
            # Bend one joint until the digit just touches; `from` is open, `to` closed.
            lo = joints[joint] + from_ * DEG
            hi = joints[joint] + to * DEG
            for k in range(22):
                joints[joint] = (lo + hi) / 2
                solveHandFrame(joints, hand)
                if glassGap(hand, digit, scale) > target:
                    lo = joints[joint]
                else:
                    hi = joints[joint]
            joints[joint] = lo
            solveHandFrame(joints, hand)
        close(1, 4, -14, 26, 0.00038)
        close(2, 8, -14, 34, 0.00038)
        close(0, 2, -24, 30, 0.00065)
        # The free fingers stay in an easy curve, a little straighter toward the little finger.
        for k, (j, mcp, pip, dip, *_) in enumerate([[12, 12, 24, 14], [16, -10, 14, 8]]):
            joints[j] = mcp * DEG
            joints[j + 2] = pip * DEG
            joints[j + 3] = dip * DEG
            for n in range(30):
                solveHandFrame(joints, hand)
                if glassGap(hand, 3 + k, scale) > 0.004:
                    break
                joints[j] -= 2 * DEG
        contact = [_c.x, _c.y, _c.z]
        gaps = [glassGap(hand, d, scale) * scale for d in [0, 1, 2, 3, 4]]
        return Obj(shape=handShapeFromJoints(joints, contact), object=slab, kind="glass", axis=[_u.x, _u.y, _u.z],
            toPalm=[-v for v in slab.axis], gaps=gaps)
    return fn

def fitSaucerHold(frame=undefined, figure=undefined, *_):
    """Saucer on an open hand: palm up, the four fingers in an easy curve under the dish and the thumb
    over the rim. The dish is lowered until the first finger carries it, then the others follow.
    """
    scale = figure.scale
    form = get(get(figure.hands, 0), "form") or HAND_FORM
    joints = createHandJoints()
    hand = createHandFrame(form)
    B = hand.balls
    for f, q in enumerate([[13, 3, 20, 10], [11, 0, 22, 12], [15, -3, 24, 12], [22, -7, 26, 12]]):
        def fn(v, k):
            joints[4 + 4 * f + k] = v * DEG
        for_each(q, fn)
    for k, v in enumerate([14, 34, 4, 8]):
        joints[k] = v * DEG
    solveHandFrame(joints, hand)
    # Up out of the palm, leaning a little toward the fingertips, and the way from the web to the tips.
    lean = 0.2
    up = V(0, -math.cos(lean), -math.sin(lean))
    out = V(0.12, 0, 1).addScaledVector(up, -V(0.12, 0, 1).dot(up)).normalize()
    c = V(0.004, 0, 0.128)
    p = V()
    def place(i=undefined, *_):
        p.set(B[i], B[i + 1], B[i + 2]).sub(c)
        h = p.dot(up)
        return [math.sqrt(max(0, p.lengthSq() - h * h)) * scale, h * scale, B[i + 3] * scale]
    def under(digit, *_):
        gap = math.inf
        i = (digit * 16 + form["from"][digit]) * 4
        while i < (digit + 1) * 64:
            rad, h, r = js_take(place(i), 3)
            low = teaSaucerUnder(rad)
            if low < 1:
                gap = min(gap, low - h - r)
            i += 4
        return gap
    def least():
        return min(under(1), under(2), under(3), under(4))
    c.addScaledVector(up, 0.06)
    for k in range(12):
        c.addScaledVector(up, div(-(least() - 0.0002), scale))
    for d in range(1, 5):
        # The remaining fingers rise to the dish.
        lo = joints[4 * d]
        hi = lo + 24 * DEG
        for k in range(20):
            joints[4 * d] = (lo + hi) / 2
            solveHandFrame(joints, hand)
            if under(d) > 0.0003:
                lo = joints[4 * d]
            else:
                hi = joints[4 * d]
        joints[4 * d] = lo
    # The thumb comes over the rim and rests on it.
    def over(*_):
        solveHandFrame(joints, hand)
        gap = math.inf
        i = form["from"][0] * 4
        while i < 64:
            rad, h, r = js_take(place(i), 3)
            top = teaSaucerTop(rad)
            low = teaSaucerUnder(rad)
            if low < 1 and h > (top + low) / 2:
                gap = min(gap, h - r - top)
            elif low < 1:
                gap = min(gap, -r - (h - low))
            i += 4
        return gap
    pad = Float64Array(3)
    goal = V().copy(c).addScaledVector(out, div(-0.047, scale)).addScaledVector(up, div(teaSaucerTop(0.047) + 0.0004,
        scale)).add(V(0.012, 0, 0))
    def miss(*_):
        gap = over()
        fingertipPadTo(hand, 0, pad)
        return p.set(pad[0], pad[1], pad[2]).distanceTo(goal) + 6 * max(0, 0.0002 - gap) + 0.004 * (joints[2] ** 2
            + joints[3] ** 2)
    best = miss()
    step = 12 * DEG
    while step > 0.05 * DEG:
        for round in range(6):
            for k in range(4):
                for d in [step, -step]:
                    was = joints[k]
                    joints[k] = clamp(was + d, HAND_JOINT_LIMITS[k][0], HAND_JOINT_LIMITS[k][1])
                    now = miss()
                    if now < best:
                        best = now
                    else:
                        joints[k] = was
        step *= 0.6
    solveHandFrame(joints, hand)
    contact = V().copy(c).addScaledVector(out, div(-0.049, scale)).addScaledVector(up, div(0.0125, scale))
    return Obj(shape=handShapeFromJoints(joints, contact.toArray()), object=None, kind="saucer", axis=up.toArray(),
        toPalm=out.clone().negate().toArray(), gaps=[over(), under(1), under(2), under(3), under(4)], miss=best)

def fitNip(frame=undefined, figure=undefined, *_):
    """A small thing between the tips of thumb, index and middle finger, the other two curled out of the way."""
    form = get(get(figure.hands, 0), "form") or HAND_FORM
    fit = fitPinchGrasp(Obj(thickness=frame.radius * 2, style="chuck", offset=0.004, figure=figure))
    contact = fit.shape.contact
    joints = Float64Array(readHandShape(fit.shape, createHandJoints(), [0, 0, 0]))
    hand = createHandFrame(form)
    B = hand.balls
    def apart(d, *_):
        # Clear of the thumb, the index and the thing between them.
        gap = math.inf
        solveHandFrame(joints, hand)
        i = (d * 16 + form["from"][d]) * 4
        while i < (d + 1) * 64:
            for k in irange(0, d * 64, 4):
                gap = min(gap, math.hypot(B[i] - B[k], B[i + 1] - B[k + 1], B[i + 2] - B[k + 2]) - B[i + 3] - B[k + 3]
                    + (0 if k < 64 else 0.0018))
            gap = min(gap, math.hypot(B[i] - contact[0], B[i + 1] - contact[1], B[i + 2] - contact[2]) - B[i + 3]
                - 0.006)
            i += 4
        return gap
    for d in range(3, 5):
        # As far closed as the thumb leaves room for.
        curl = 1
        while curl >= 0:
            joints[4 * d] = lerp(16, 34 + 5 * d, curl) * DEG
            joints[4 * d + 2] = lerp(18, 50, curl) * DEG
            joints[4 * d + 3] = lerp(10, 28, curl) * DEG
            if apart(d) > 0.0015:
                break
            curl -= 0.05
    return merge(fit, shape=handShapeFromJoints(joints, contact), kind="pinch")

def fitSpoonHold(turn):
    """Handle of the spoon between thumb and two fingers, leaving the fingertips at `turn` to their direction."""
    def fn(frame=undefined, figure=undefined, *_):
        fit = fitPinchGrasp(Obj(thickness=frame.radius * 2, style="chuck", offset=0.004, figure=figure))
        o = fit.object
        c = math.cos(turn)
        n = math.sin(turn)
        return merge(fit, kind="spoon", axis=[-c * v + n * o.across[i] for i, v in enumerate(o.axis)], toPalm=o.normal)
    return fn

# Slants of the glass in the fingers: taken with the hand level, so the free fingers clear the saucer,
# and drunk from with the wrist low. On the way it swings between thumb and index.
TAKE_SLANTS = freeze_data([-0.06, -0.2, -0.4])
LIP_SLANTS = freeze_data([0.04, 0.18, 0.32, 0.46])
WRAP_SLANTS = freeze_data([0.08, 0.22, 0.36])
TEA_SWIVELS = freeze_data([-1.15, -1, -0.86, -0.72, -0.58, -0.45, -0.3, -0.15, 0, 0.15, 0.3])
TEA_BODY_SWIVELS = freeze_data([-1.15, -0.92, -0.72, -0.50, -0.30, -0.10, 0.08, 0.25, 0.45, 0.68, 0.92, 1.08])
_bq = Q()
_bp = V()

# Cost of a hand at the lips that touches the face or gets between rim and mouth.
def faceCost(figure, hand, hold, key, at, skullMargin=0.008):
    s = figure.dims.scale
    frame = solveHandFrame(readHandShape(hold.shape, createHandJoints(), [0, 0, 0]),
        createHandFrame(get(get(figure.hands, 0), "form") or HAND_FORM))
    c = hold.shape.contact
    mirror = -1 if hand else 1
    B = frame.balls
    _bq.set(key.quat[0], key.quat[1], key.quat[2], key.quat[3])
    rim = V(0, TEA_GLASS.height, -TEA_GLASS.rimRadius).applyQuaternion(at.quaternion).add(at.position)
    cost = 0
    def probe(x, y, z=undefined, r=undefined):
        nonlocal cost
        _bp.set((x - c[0]) * mirror, y - c[1], z - c[2]).multiplyScalar(s).applyQuaternion(_bq)
        _bp.x += key.pos[0]
        _bp.y += key.pos[1]
        _bp.z += key.pos[2]
        k0 = div(math.hypot(div(_bp.x, SKULL[0]), div(_bp.y, SKULL[1]), div(_bp.z, SKULL[2])), s)
        k1 = div(math.hypot(div(_bp.x, SKULL[0] ** 2), div(_bp.y, SKULL[1] ** 2), div(_bp.z, SKULL[2] ** 2)), s)
        cost = max(cost, 320 * max(0, skullMargin - (div(k0 * (k0 - 1), k1) * s - r * s)), 180 * max(0,
            0.012 - (_bp.distanceTo(rim) - r * s)))
    for i in range(0, len(B), 4):
        probe(B[i], B[i + 1], B[i + 2], B[i + 3])
    for z in [0, 0.03, 0.06]:
        for x in [-0.025, 0.025]:
            probe(x, 0, z, 0.016)
    return cost

# ── Clearance ────────────────────────────────────────────────────────────────
_k = V()
_e = V()
_was = V()
_now = V()
_mw = T.Matrix4()
_inv = Q()
# Sleeve radius at the elbow and the cuff, and two rows of the palm, at `RIG.height`.
SLEEVE = [0.051, 0.037]
PALM = [[-0.024, 0.012], [0.024, 0.012], [-0.024, 0.045], [0.024, 0.045]]

def createClearance(figure, space, service, opts):
    """How deep the hand and forearm of the solved figure sit in the table, the saucer, a standing
    glass or the hand under the saucer, in metres; zero when clear. `margin` asks for room around the hand. Returns `{ arm, hand, saucer, glass, other }`.
    """
    table, depth, holding, checkSpoon = fields(opts, table=undefined, depth=undefined, holding=None, checkSpoon=False)
    s = figure.dims.scale
    frames = [createHandFrame(default(figure.arms[h].rig.form, HAND_FORM)) for h in [0, 1]]
    joints = createHandJoints()
    solved = [None, None]
    saucer = service.saucer.position
    glass = service.glass.position
    top = saucer.y
    front = V(*space.dir(0, 0, 1))
    dish = service.dish.position if checkSpoon and service.dish else None
    spoonA = V().copy(service.spoon.position) if checkSpoon and service.spoon else None
    spoonB = V(0, js_length(TEA_SPOON), 0).applyQuaternion(service.spoon.quaternion).add(spoonA) if spoonA else None
    spoonAB = V().subVectors(spoonB, spoonA) if spoonA else None
    spoonLen2 = spoonAB.lengthSq() if spoonAB else 1
    out = Obj(arm=0, hand=0, saucer=0, glass=0, other=0)
    # Spheres of the hand that carries the saucer; it stays where it is.
    still = None

    def toStage(hand):
        node = figure.arms[hand].rig.root
        node.updateWorldMatrix(True, False)
        if figure.root.parent:
            _mw.copy(figure.root.parent.matrixWorld).invert().multiply(node.matrixWorld)
        else:
            _mw.copy(node.matrixWorld)

    if holding and figure.arms[holding.hand].rig.articulated:
        before = figure.pose
        pose = copyPose(createPoseBuffer(), holding.base)
        f = createBodyFrames()
        evalBodyFrames(figure, pose, f)
        writeKey(pose.hands[holding.hand], holding.key, f)
        figure.applyPose(pose)
        solveHandFrame(readHandShape(holding.key.shape, joints, [0, 0, 0]), frames[holding.hand])
        still = Float64Array(frames[holding.hand].balls)
        toStage(holding.hand)
        for i in range(0, len(still), 4):
            _k.set(still[i] * (-1 if holding.hand else 1), still[i + 1], still[i + 2]).applyMatrix4(_mw)
            still[i] = _k.x
            still[i + 1] = _k.y
            still[i + 2] = _k.z
            still[i + 3] *= s
        if before:
            figure.applyPose(before)
    def overTable(p):
        return table and (p.x - saucer.x) * front.x + (p.z - saucer.z) * front.z > -depth
    def ball(p, r, standing=undefined, skipDish=undefined):
        if overTable(p):
            out.hand = max(out.hand, top + r - p.y)
        d = math.hypot(p.x - saucer.x, p.z - saucer.z)
        out.saucer = max(out.saucer, saucer.y + teaSaucerTop(d) + r - p.y)
        if dish and not skipDish:
            dd = math.hypot(p.x - dish.x, p.z - dish.z)
            if dd < 0.036 + r:
                topDish = dish.y + 0.034
                vert = topDish + r - p.y
                rad = 0.036 + r - dd
                if vert > 0 and rad > 0:
                    out.saucer = max(out.saucer, min(vert, rad))
        if spoonA and not skipDish:
            tx = p.x - spoonA.x
            ty = p.y - spoonA.y
            tz = p.z - spoonA.z
            u = clamp(div(tx * spoonAB.x + ty * spoonAB.y + tz * spoonAB.z, spoonLen2), 0, 1)
            sd = math.hypot(tx - spoonAB.x * u, ty - spoonAB.y * u, tz - spoonAB.z * u)
            sr = 0.011 if u < 0.14 else 0.004
            out.saucer = max(out.saucer, sr + r - sd)
        if truthy(still):
            for i in range(0, len(still), 4):
                x = p.x - still[i]
                y = p.y - still[i + 1]
                z = p.z - still[i + 2]
                q = r + still[i + 3]
                if x * x + y * y + z * z < q * q:
                    out.other = max(out.other, q - math.sqrt(x * x + y * y + z * z))
        if standing:
            out.glass = max(out.glass, r - teaGlassDistance(p.x - glass.x, p.y - glass.y, p.z - glass.z))
    def fn(hand=undefined, shape=undefined, opts=undefined, *_):
        standing, margin, skipDish = fields(opts, standing=False, margin=0, skipDish=False)
        st = figure.state.hands[hand]
        rig = figure.arms[hand].rig
        mirror = -1 if hand else 1
        out.arm = out.hand = out.saucer = out.glass = out.other = 0
        for i in range(6 + 1):
            _e.copy(st.elbow).lerp(st.wrist, div(i, 6))
            armR = lerp(SLEEVE[0], SLEEVE[1], div(i, 6)) * s
            if overTable(_e):
                out.arm = max(out.arm, top + armR - _e.y)
            if dish and not skipDish:
                dd = math.hypot(_e.x - dish.x, _e.z - dish.z)
                if dd < 0.036 + armR:
                    vert = dish.y + 0.034 + armR - _e.y
                    rad = 0.036 + armR - dd
                    if vert > 0 and rad > 0:
                        out.saucer = max(out.saucer, min(vert, rad))
        if not rig.articulated:
            return out
        if js_at(solved, hand) != shape or not frozen(shape):
            solveHandFrame(readHandShape(shape, joints, [0, 0, 0]), frames[hand])
            put(solved, hand, shape)
        toStage(hand)
        B = frames[hand].balls
        for i in range(0, len(B), 4):
            ball(_k.set(B[i] * mirror, B[i + 1], B[i + 2]).applyMatrix4(_mw), B[i + 3] * s + margin, standing, skipDish)
        for x, z in PALM:
            ball(_k.set(x, 0, z).applyMatrix4(_mw), 0.014 * s + margin, standing, skipDish)
        return out
    return assign(fn, Obj(frames=frames))

# Writes the forward bend of a reach into a copy of the base pose.
def leanInto(out, base, lean):
    copyPose(out, base)
    out.spine.pitch += lean
    if out.spineDistribution:
        out.spineDistribution.lumbar.pitch += 0.42 * lean
        out.spineDistribution.thoracic.pitch += 0.58 * lean
    return out

# Extra lift and sideways bow with their cost, the smallest first.
DETOURS = sort(flat([[[up, aside, 0.6 * up + 0.7 * abs(aside)] for aside in [0, 0.03, -0.03, 0.06, -0.06,
    0.1]] for up in [0, 0.03, 0.06, 0.09, 0.12, 0.16, 0.2]]), lambda a, b: a[2] - b[2])

def wayRound(m, from_, to, opts=undefined):
    """Lift and sideways bow, in metres, that take the hand from one key to the next clear of table,
    saucer, glass and other hand: the smallest detour of a small set.
    """
    lean, lift, out, standing, skew, duration, ease, grasp, release, open = fields(opts, lean=0, lift=0.045, out=0,
        standing=True, skew=0, duration=1, ease=evenEase, grasp=False, release=False, open=None)
    fig = m.figure
    before = fig.pose
    pose = leanInto(createPoseBuffer(), m.base, lean)
    frames = createBodyFrames()
    h = m.hand
    s = m.scale
    evalBodyFrames(fig, pose, frames)
    a = keyInStage(from_, frames)
    b = keyInStage(to, frames)
    hand = pose.hands[h]
    # The fingers open on the way, so their real course counts, not only the two grips.
    x = from_.shape
    y = to.shape
    fingers = None if x == y else createReachGrasp(merge(Obj({"from": x, "grasp": y, "duration": duration}),
        open)) if grasp else planHandTransition(x, y, Obj(duration=min(duration, 0.35 * duration + 0.05) if release
        else duration))
    shapes = createHandShapeBuffer()
    best = None
    for up, aside, detour, *_ in DETOURS:
        if best and detour >= best.cost:
            break
        L = lift + up
        O = out + aside
        arc = m.space.dir(O * s, L * s, 0)
        cost = detour
        length = 0
        _was.copy(a.p)
        for i in range(1, 28):
            u = div(i, 28)
            w = ease(u)
            e = bow(w, skew)
            k = from_ if w < 0.5 else to

            writeKey(hand, k, frames)
            put(hand.pos, 0, lerp(a.p.x, b.p.x, w) + arc[0] * e)
            put(hand.pos, 1, lerp(a.p.y, b.p.y, w) + arc[1] * e)
            put(hand.pos, 2, lerp(a.p.z, b.p.z, w) + arc[2] * e)
            length += _was.distanceTo(_now.set(hand.pos[0], hand.pos[1], hand.pos[2]))
            _was.copy(_now)
            if w < 0.004 or w > 0.996:
                continue
            if a.q and b.q:
                _bq.copy(a.q).slerp(b.q, w)
                hand.quat = [_bq.x, _bq.y, _bq.z, _bq.w]
            hand.swivel = lerp(from_.swivel, to.swivel, w)
            hand.floor = lerp(from_.floor, to.floor, w) if not nil(from_.floor) and not nil(to.floor) else None
            if fingers:
                hand.shape = fingers.sample(u * duration, shapes)
            fig.applyPose(pose)
            c = m.clearance(h, hand.shape, Obj(standing=standing, margin=(0.018 if w > 0.01 and w < 0.99 else 0.005)
                if m.saucer == "hand" else 0.005 if w > 0.04 and w < 0.94 else 0))
            cost += 200 * (c.arm + c.hand + c.saucer + c.glass + c.other)
        if not best or cost < best.cost - 1e-9:
            best = Obj(lift=L, out=O, skew=skew, cost=cost, length=length + _was.distanceTo(b.p))
    if before:
        fig.applyPose(before)
    return best

def goRound(m, score, key, opts):
    """Moves the drinking hand to a key by the clear way round."""
    at = opts.at
    if at is undefined:
        at = score.time(m.hand)
    duration = opts.duration
    ease = opts.ease
    grasp = opts.grasp
    if grasp is undefined:
        grasp = False
    release = opts.release
    if release is undefined:
        release = False
    open = opts.open
    if open is undefined:
        open = None
    route = omit(opts, "at", "duration", "ease", "grasp", "release", "open")
    src = wayRound(m, score.keyOf(m.hand), key, merge(route, duration=duration, ease=ease, grasp=grasp, release=release,
        open=open))
    lift, out, skew, length = src.lift, src.out, src.skew, src.length
    return score.move(m.hand, key, Obj(at=at, duration=max(duration, 2.35 * length / 0.58,
        math.sqrt(3.6 * length + 9 * abs(lift))), ease=ease, grasp=grasp, release=release, open=open, lift=lift,
        out=out, skew=skew))

def keyInStage(k, frames):
    p = V(*k.pos)
    q = Q().set(*k.quat) if truthy(k.quat) else None
    if k.ref == "head":
        p.applyQuaternion(frames.headQ).add(frames.head)
        undefined if nil(q) else q.premultiply(frames.headQ)
    return Obj(p=p, q=q)

def crowding(c):
    return 420 * (c.arm + c.hand + c.saucer + c.glass + c.other)

# ── The drinker ──────────────────────────────────────────────────────────────
# How the head and trunk meet the glass: a slight bow, held through the sip.
MEET = freeze_data(Obj(head=0.1, trunk=0.045))

# Head frame and orientation of a level glass at the lips, for a base pose with the bow added.
def lipPlacement(figure, base, gap):
    pose = copyPose(createPoseBuffer(), base)
    f = createBodyFrames()
    s = figure.dims.scale
    pose.head.pitch += MEET.head
    if pose.spineDistribution:
        pose.spineDistribution.lumbar.pitch += 0.42 * MEET.trunk
        pose.spineDistribution.thoracic.pitch += 0.58 * MEET.trunk
    else:
        pose.spine.pitch += MEET.trunk
    pose.spine.pitch += MEET.trunk if pose.spineDistribution else 0
    evalBodyFrames(figure, pose, f)
    facing = V(0, 0, 1).applyQuaternion(f.headQ)
    level = Q().setFromAxisAngle(UP, math.atan2(facing.x, facing.z))
    inHead = f.headQ.clone().invert().multiply(level)
    lip = V(MOUTH[0] * s, MOUTH[1] * s, MOUTH[2] * s + gap)
    rim = V(0, TEA_GLASS.height, -TEA_GLASS.rimRadius)
    return Obj(position=lip.clone().sub(rim.applyQuaternion(inHead)), quaternion=inHead, level=level)

# The same place with the glass tipped toward the drinker about the rim at the lips.
def tipAbout(at, angle):
    rim = V(0, TEA_GLASS.height, -TEA_GLASS.rimRadius)
    quaternion = at.quaternion.clone().multiply(Q().setFromAxisAngle(RIGHT, -angle))
    return Obj(quaternion=quaternion,
        position=at.position.clone().add(rim.clone().applyQuaternion(at.quaternion)).sub(rim.applyQuaternion(quaternion)))

# The trunk goes along with a reach (33 mm measured in drinking) and further for a far one, so the
# elbow never locks. `make(leaned)` returns keys for the leaned base; result `{ lean, keys }`.
def leanWith(figure, base, make, least=0.05):
    leaned = copyPose(createPoseBuffer(), base)
    lean = least
    while True:
        keys = make(leanInto(leaned, base, lean))
        if all(k.reach < 0.94 for k in keys):
            return Obj(lean=lean, keys=keys)
        if lean > 0.45:
            if any(k.reach > 0.995 for k in keys):
                raise RangeError("tea: the service is out of reach from this pose")
            return Obj(lean=lean, keys=keys)
        lean += 0.05
    return undefined

def createTeaDrinker(figure, base, opts=undefined):
    """Set-up shared by the tea plans: how the glass sits in the hand, at the lips and on the saucer.

      set        from `createTeaSet`
      hand       0 right, 1 left, the drinking hand
      saucer     'table' (the service stays where `set.home` has it) or 'hand' (the other hand holds it)
      hold       'pinch_rim' (default) | 'wrap_body' | 'base_cupped' | 'saucer_two_hand'
      saucerHand true enables active second-hand saucer support under the glass during lifting & sipping
      depth      table top between the saucer and the edge at the drinker, in metres
    """
    set_, hand, saucer, holdOpt, saucerHandOpt, depth = fields(opts, set=undefined, hand=0, saucer=None, hold=None,
        saucerHand=False, depth=0.38)
    if not get(set_, "glass") or not set_.home:
        raise RangeError("createTeaDrinker: expected a tea set from createTeaSet")
    if hand != 0 and hand != 1:
        raise RangeError("createTeaDrinker: hand must be 0 or 1")
    holdStyle = default(holdOpt, "pinch_rim")
    if not includes(TEA_HOLDS, holdStyle):
        raise RangeError(f"createTeaDrinker: unknown hold \"{text(holdStyle)}\" (expected {join(TEA_HOLDS, ", ")})")
    saucerHand = saucerHandOpt or holdStyle == "saucer_two_hand"
    resolvedSaucer = ("hand" if saucerHand else "table") if nil(saucer) else saucer
    if resolvedSaucer != "table" and resolvedSaucer != "hand":
        raise RangeError("createTeaDrinker: saucer must be 'table' or 'hand'")
    useBody = bool(get(figure.garments, "rest") or not nil(holdOpt) or saucerHand)
    bodyOpt = 2800 if useBody else False
    swivels = TEA_BODY_SWIVELS if useBody else TEA_SWIVELS
    s = figure.dims.scale
    other = 1 - hand
    space = rootSpace(base, hand)
    side = 1 if hand else -1
    service = set_.home
    saucerHold = None
    saucerKey = None
    saucerLiftKey = None
    if resolvedSaucer == "hand":
        # The saucer is carried level in front of the lower chest on the side of the free hand.
        saucerHold = createHold(figure, other, set_.saucer, "edge", Obj(fitter=fitSaucerHold))
        os = rootSpace(base, other)
        coatExtra = 0.032 * max(0, default(figure.build, 1) - 0.85) if useBody else 0
        latX = (0.175 + 0.03 * max(0, default(figure.build, 1) - 0.9) if useBody else 0.075) * s
        fwdZ = (0.375 + coatExtra if useBody else 0.31) * s
        p = os.point(latX, base.hips.dy + 0.235 * s, fwdZ)
        keys = []
        turns = []
        for i in range(16):
            q_2 = Q().setFromAxisAngle(UP, i * math.pi / 8)
            turns.append(q_2)
            keys.append(placeKey(saucerHold, p, q_2))
        # Carried from below: palm up, the grip on the near side of the free hand.
        def prefer(i, *_):
            back = V(0, 1, 0).applyQuaternion(Q().set(*keys[i].quat))
            return 9 * max(0, 0.55 + back.y)
        saucerKey = easiestKey(figure, base, other, keys, Obj(swivels=swivels, body=bodyOpt, prefer=prefer))
        q = turns[saucerKey.index]
        yaw = 2 * math.atan2(q.y, q.w)
        # Glass and spoon travel on the saucer; orient spoon on the far rim clear of the supporting hand.
        service = freeze_data(merge(set_.layout(p.x, p.y, p.z, yaw + math.pi * 0.55 if saucerHand else yaw),
            dish=set_.home.dish, cubes=set_.home.cubes))
        if saucerHand:
            # Elevated saucer-support key tracked smoothly beneath the glass during lift & sip.
            pLift = os.point(latX, base.hips.dy + 0.275 * s, fwdZ + 0.015 * s)
            liftKeys = [placeKey(saucerHold, pLift, q)]
            saucerLiftKey = easiestKey(figure, base, other, liftKeys, Obj(swivels=swivels, body=bodyOpt))
    clearance = createClearance(figure, space, service, Obj(table=resolvedSaucer == "table", depth=depth,
        holding=saucerKey and Obj(hand=other, key=saucerKey, base=base), checkSpoon=useBody
        and resolvedSaucer == "table"))
    def freeArm(_=undefined, h=undefined, k=undefined, *_rest):
        return crowding(clearance(h, k.shape))
    # Over a table the elbow stays on top of it: from the lap or the edge it is let up gradually.
    floor = service.saucer.position.y + 0.047 * s if resolvedSaucer == "table" else None
    over = Obj(floor=floor)
    at = lipPlacement(figure, base, 0.0012)
    # Every way round the glass and several slants of it in the fingers; the easiest arm wins over the
    # level glass and one tipped for a half-empty sip, as long as the hand clears the face and no finger
    # comes between the rim and the lips.
    tipped = tipAbout(at, 0.6)
    # A round glass may stand at any turn, so the hand takes it at the easiest one.
    seats = [freeze_data(Obj(position=service.glass.position, quaternion=Q().setFromAxisAngle(UP,
        i * math.pi / 12))) for i in range(24)]
    lipYaw = V(1, 0, 0).applyQuaternion(at.level)
    lipTurn = math.atan2(-float(lipYaw.z), lipYaw.x)
    def easiestTake(h, from_):
        return easiestKey(figure, from_, hand, [placeKey(h, p.position, p.quaternion, over) for p in seats],
            Obj(swivels=swivels, body=bodyOpt, solved=lambda _, h, k, *_rest: crowding(clearance(h, k.shape,
            Obj(margin=0.007))), prefer=lambda i, *_: 0.12 * abs(math.atan2(math.sin(i * math.pi / 12 - lipTurn),
            math.cos(i * math.pi / 12 - lipTurn)))))

    isPinch = holdStyle == "pinch_rim" or holdStyle == "saucer_two_hand"
    fitterOf = fitTeaWrapHold if holdStyle == "wrap_body" else fitTeaBaseHold if holdStyle == "base_cupped" else fitGlassHold
    lipSlants = ([0.04, 0.18] if useBody else LIP_SLANTS) if isPinch else WRAP_SLANTS
    takeSlants = ([-0.06, -0.2] if useBody else TAKE_SLANTS) if isPinch else WRAP_SLANTS

    hold = None
    lips = None
    slanted = 0
    least = math.inf
    for slant in lipSlants:
        h = createHold(figure, hand, set_.glass, "rim", Obj(fitter=fitterOf(slant)))
        if isPinch and min(h.fit.gaps[3], h.fit.gaps[4]) < 0.0045:
            continue
        def at_(spin, p=undefined):
            if p is undefined:
                p = at
            h.setSpin(spin)
            return freeze_data(merge(placeKey(h, p.position, p.quaternion, over), ref="head"))
        found = comfortSpin(figure, base, hand, lambda spin=undefined, *_, at_=at_: [at_(spin), at_(spin, tipped)],
            Obj(spins=[i * math.pi / 10 for i in range(20)], swivels=swivels, body=bodyOpt, prefer=lambda spin, *_, h=h,
            at_=at_: faceCost(figure, hand, h, at_(spin), at, 0.008) if isPinch else max(faceCost(figure, hand, h,
            at_(spin), at, 0.024), faceCost(figure, hand, h, at_(spin, tipped), tipped, 0.024)), solved=freeArm))
        mouthward = freeze_data(merge(at_(found.spin), swivel=found.swivel, strain=found.cost))
        if found.cost < least:
            least = found.cost
            hold = h
            lips = mouthward
            slanted = slant
    grab = None
    if isPinch:
        least = math.inf
        for slant in takeSlants:
            h_2 = createHold(figure, hand, set_.glass, "rim", Obj(fitter=fitterOf(slant), spin=hold.spin))
            total = easiestTake(h_2, base).strain + (1.4 if useBody else 0.8) * (slanted - slant)
            if total < least:
                least = total
                grab = h_2
    else:
        # Full-hand body/base wraps keep one continuous fitted grip from take through sip (zero mid-air regrip clipping).
        grab = hold

    src = leanWith(figure, base, lambda leaned: [easiestTake(grab, leaned)])
    lean = src.lean
    take = js_at(src.keys, 0)
    seat = seats[take.index]
    chestAt = space.point(0.045 * s, base.hips.dy + 0.33 * s, (0.30 if useBody else 0.27) * s)
    chest = easiestKey(figure, base, hand, [placeKey(hold, chestAt,
        at.level.clone().premultiply(Q().setFromAxisAngle(UP, a)), over) for a in [-0.3, 0, 0.3]], Obj(swivels=swivels,
        body=bodyOpt))
    before = figure.pose
    figure.applyPose(base)
    home = freeze_data(merge(baseKey(base, hand), Obj() if nil(floor) or not nil(base.hands[hand].floor)
        else Obj(floor=figure.state.hands[hand].elbow.y - 0.4)))
    if before:
        figure.applyPose(before)
    return freeze_data(Obj(figure=figure, base=base, set=set_, hand=hand, other=other, home=home, floor=floor,
        side=side, space=space, scale=s, hold=hold, grab=grab, lips=lips, take=take, lean=lean, seat=seat, chest=chest,
        service=service, clearance=clearance, saucer=resolvedSaucer, saucerHold=saucerHold, saucerKey=saucerKey,
        saucerLiftKey=saucerLiftKey, saucerHand=saucerHand, holdStyle=holdStyle, level=at.level))

# Sine of the angle between the upper arm and the sagittal plane.
def elbowOut(figure, hand, space):
    st = figure.state.hands[hand]
    d = space.dir(1, 0, 0)
    return div((st.elbow.x - st.shoulder.x) * d[0] + (st.elbow.z - st.shoulder.z) * d[2],
        st.elbow.distanceTo(st.shoulder))

def teaReadyPose(figure, base, opts=undefined):
    """Base pose with both hands on the table beside the service, palms down, forearms over the edge.
    Start the tea from it wherever the knees are under the table: a hand in the lap would have to come
    up through the top. Same `set` and `depth` as `createTeaDrinker`.
    """
    set_, depth, spread = fields(opts, set=undefined, depth=0.38, spread=0.17)
    if not get(set_, "home"):
        raise RangeError("teaReadyPose: expected a tea set from createTeaSet")
    out = clonePose(base)
    before = figure.pose
    s = figure.dims.scale
    frames = createBodyFrames()
    shape = resolveHandShape("relaxed")
    at = set_.home.saucer.position
    evalBodyFrames(figure, base, frames)
    for hand in [0, 1]:
        space = rootSpace(base, hand)
        clear = createClearance(figure, space, set_.home, Obj(table=True, depth=depth,
            checkSpoon=bool(get(figure.garments, "rest"))))
        front = V(*space.dir(0, 0, 1))
        root = base.root
        near = (at.x - root.x) * front.x + (at.z - root.z) * front.z - depth
        keys = []
        for turn in [0.15, 0.4, 0.65]:
            for roll in [0, 0.2, 0.4]:
                for x in [spread, spread + 0.05]:
                    for z in [0.1, 0.16, 0.22, 0.28]:
                        fingers = space.dir(-math.sin(turn), 0.04, math.cos(turn))
                        palm = space.dir(-math.sin(roll), -math.cos(roll), 0)
                        p = space.point(x * s, 0, near + z * s)
                        mitt = not figure.arms[hand].rig.articulated
                        p.y = at.y + (0.045 * s if mitt else 0.004)
                        key = poseKey(p, fingers, palm, Obj(shape=shape, floor=at.y + 0.047 * s))
                        # Lowered until the hand just lies on the top.
                        k = 0
                        while k < 4 and not mitt:
                            writeKey(out.hands[hand], key, frames)
                            figure.applyPose(out)
                            c = clear(hand, shape)
                            sink = c.hand if c.hand > 0 else -0.004
                            if k == 3 and c.hand <= 0.0004:
                                break
                            p.y += sink + (0.0002 if c.hand > 0 else 0)
                            key = poseKey(p, fingers, palm, Obj(shape=shape, floor=at.y + 0.047 * s))
                            k += 1
                        keys.append(key)
        best = easiestKey(figure, base, hand, keys, Obj(swivels=TEA_SWIVELS, solved=lambda _, h, k, *_rest, clear=clear,
            space=space: crowding(clear(h, k.shape)) + 420 * clear(h, k.shape, Obj(margin=0.02)).saucer + 40 * max(0,
            elbowOut(figure, h, space) - 0.6) ** 2))
        writeKey(out.hands[hand], best, frames)
    if before:
        figure.applyPose(before)
    return out

def drinkerOf(figure, base, o):
    return createTeaDrinker(figure, base, o) if nil(o.drinker) else o.drinker
# Unhurried variation between repeats: about 7% of a duration, a third of a small offset.
def vary(seed, *_):
    n = 0
    def fn(v, share=undefined, *_):
        nonlocal n
        if share is undefined:
            share = 0.07
        return v * (1 + share * (2 * hash01(seed, 11 + 7 * ((n := n + 1) - 1)) - 1))
    return fn

# Time for a stroke that peaks near `peak` m/s: 0.6 for the empty hand, 0.45 with the glass in it.
# Measured peaks are 0.55 to 0.65 and 0.23 to 0.27 m/s over shorter paths (Alt Murphy et al. 2006).
def unhurried(score, hand=undefined, key=undefined, least=undefined, peak=0.6):
    return max(least, 0.9 * score.paceTo(hand, key), div(2.45 * score.pathTo(hand, key), peak))
CARRIED = 0.45
# Small things beside other things: the hand opens less than for a free object and closes earlier.
OPEN = freeze_data(Obj(glass=Obj(overshoot=0.016, peak=0.66), sugar=Obj(overshoot=0.014, peak=0.66),
    spoon=Obj(overshoot=0.012, peak=0.62)))

def begin(m=undefined, holding=undefined, restless=None, *_):
    from_ = [None, None]
    put(from_, m.hand, m.chest if holding else m.home)
    if m.saucerKey:
        put(from_, m.other, m.saucerKey)
    score = createScore(m.figure, m.base, Obj({"from": from_}))
    if m.saucerHold:
        score.prop(m.set.saucer, 0, Obj(hold=m.saucerHold))
    else:
        score.prop(m.set.saucer, 0, Obj(rest=m.service.saucer))
    score.prop(m.set.spoon, 0, Obj(rest=m.service.spoon))
    for i, c in pairs(m.set.cubes):
        score.prop(c, 0, Obj(hidden=True) if get(restless, "dissolved") else Obj(rest=m.service.cubes[i]))
    score.prop(m.set.glass, 0, Obj(hold=m.hold) if holding else Obj(rest=m.seat))
    return score

_gq = Q()
# The tea stays level whatever the solved hand does with the glass.
def pourTea(m, volume):
    def fn(t=undefined, glass=undefined, *_):
        glass.userData.api.setTea(volume(t), _gq.copy(glass.quaternion))
    return fn

# ── Sip ──────────────────────────────────────────────────────────────────────
def planTeaSip(figure, base, opts=undefined, *_):
    """One sip. The eyes and head go to the glass first; the hand follows in a slight arc, closes on the
    way and settles before it lifts. The glass travels level, the head bows a little to meet it, and
    the tilt is just what the tea still in it needs. Then a pause for the swallow, and a slow, soft
    set-down with a rest before the fingers let go.

      from, to   'saucer' or 'chest': where the glass starts and ends
      volume     tea in the glass at the start, cubic metres (default: what the set holds)
      sip        amount taken; `test: true` takes a cautious 2 ml and `blow` breaths cool it first
      seed       varies pace and path slightly, so no two sips are the same
    """
    if opts is undefined:
        opts = Obj()
    m = drinkerOf(figure, base, opts)
    D = TEA_TIMING
    seed = default(opts.seed, 1)
    v = vary(seed)
    h = m.hand
    s = m.scale
    from_ = opts["from"]
    if from_ is undefined:
        from_ = "saucer"
    to = opts.to
    if to is undefined:
        to = "saucer"
    blow = opts.blow
    if blow is undefined:
        blow = 0
    test = opts.test
    if test is undefined:
        test = False
    sugared = opts.sugared
    if sugared is undefined:
        sugared = False
    if not from_ in ("saucer", "chest",) or not to in ("saucer", "chest",):
        raise RangeError("planTeaSip: from and to are 'saucer' or 'chest'")
    volume = m.set.glass.userData.info.volume if nil(opts.volume) else opts.volume
    taken = min(volume, v(2 * ML if test else D.sipVolume, 0.15) if nil(opts.sip) else opts.sip)
    left = volume - taken
    score = begin(m, from_ == "chest", Obj(dissolved=sugared))
    sp = m.space
    def body(name, value=undefined, a=undefined, b=undefined, ease=undefined, *_):
        if ease is undefined:
            ease = evenEase
        return score.body(name, value, a, b, ease)
    t = 0
    if from_ == "saucer":
        # Eyes and head lead the hand.
        g = m.seat.position
        f = score.frames.head
        dir = V(g.x - f.x, 0, g.z - f.z)
        facing = V(*sp.dir(0, 0, 1))
        yaw = clamp(math.atan2(facing.z * dir.x - facing.x * dir.z, facing.x * dir.x + facing.z * dir.z), -0.6, 0.6)
        body("head.yaw", 0.55 * yaw, 0, 0.6)
        body("head.pitch", 0.2, 0.04, 0.66)
        t = v(D.look, 0.12)
        setOff = t
        score.mark("reach", t)
        handOut = 0.052 + 0.08 * max(0, default(figure.build, 1) - 1.0)
        goRound(m, score, m.take, Obj(at=t, duration=unhurried(score, h, m.take, v(D.reach)), grasp=True,
            open=Obj(overshoot=0.020, peak=0.58) if m.saucer == "hand" else OPEN.glass, lean=m.lean,
            lift=0.165 if m.saucer == "hand" else v(0.045, 0.2), out=handOut if m.saucer == "hand" else 0.018,
            skew=0.82 if m.saucer == "hand" else 0.6, ease=reachEase))
        t = score.time(h)
        body("spine.pitch", m.lean, setOff + 0.1, t - 0.1)
        score.mark("grasp", t)
        score.prop(m.set.glass, t, Obj(hold=m.grab))
        score.wait(h, v(D.settle, 0.15))
    # Up and in: off the saucer first, then to a point just short of the lips.
    up = score.time(h)
    cooling = blow > 0
    near = 0.055 if cooling else 0
    lifted = unhurried(score, h, m.lips, v(0.95 if from_ == "chest" else D.lift), CARRIED)
    shy = freeze_data(merge(m.lips, pos=freeze_data([m.lips.pos[0], m.lips.pos[1] - 0.028 * s,
        m.lips.pos[2] + near * s]))) if near else m.lips
    score.mark("lift", up, lifted)
    if from_ == "saucer":
        score.prop(m.set.glass, up, Obj(hold=m.hold, regrip=Obj({"from": m.grab.toProp, "duration": lifted,
            "ease": evenEase})))
    score.move(h, shy, Obj(duration=lifted, lift=0.004 if from_ == "chest" else 0.03, ahead=v(0.035, 0.25), out=0.012,
        ease=evenEase))
    body("head.pitch", MEET.head, up + 0.1, up + 0.8 * lifted)
    if from_ == "saucer":
        body("head.yaw", 0, up + 0.1, up + 0.8 * lifted)
    body("spine.pitch", MEET.trunk, up + 0.05, up + 0.8 * lifted)
    if cooling:
        for k in irange(blow):
            a = score.time(h) + 0.12
            d = v(D.blow, 0.1)
            body("chestLift", 0.006, a - 0.12, a + 0.32)
            score.mark("blow", a + 0.34, d - 0.4)
            body("chestLift", -0.001, a + 0.34, a + d)
            score.wait(h, d + 0.18)
        body("chestLift", 0, score.time(h) + 0.02, score.time(h) + 0.6)
        score.move(h, m.lips, Obj(duration=v(0.55), ease=evenEase))

    # At the lips the glass turns about the rim: quickly to the tea, then slowly after its level.
    on = score.time(h)
    full = teaTiltFor(volume) + 0.02
    end = teaTiltFor(left) + 0.03
    tilted = max(full, end)
    ramp = v(D.tilt) * (0.78 + 0.55 * tilted)
    draw = v(0.45 if test else D.sip, 0.1)
    start = on + 0.1
    drink = start + 0.72 * ramp
    stop = drink + draw
    off = stop + 0.92 * ramp
    # Past an easy wrist and to keep the far rim off the nose, the head goes back with the glass.
    back = clamp(0.52 * (tilted - 0.45), 0, 0.45)
    def inTime(x):
        return evenEase(div(x - start, ramp))
    def outTime(x):
        return evenEase(div(x - stop, off - stop))
    def drained(x):
        return smoothStroke(div(x - drink, draw), 0)
    def tiltAt(x, *_):
        return lerp(full, end, drained(x)) * inTime(x) * (1 - outTime(x))
    if back > 0:
        body("head.pitch", MEET.head - back, start, start + ramp)
    rim = V(0, TEA_GLASS.height, -TEA_GLASS.rimRadius).sub(m.hold.at)
    arm = V()
    turn = Q()
    prop = Q()
    score.mark("contact", on, off - on)
    score.mark("drink", drink, draw, Obj(volume=taken))
    def overlay(u, local=undefined, p=undefined, q=undefined, *_):
        x = on + local
        lean = tiltAt(x) - back * inTime(x) * (1 - outTime(x))
        if lean == 0:
            return
        prop.copy(q).multiply(m.hold.toProp)
        p.add(arm.copy(rim).applyQuaternion(prop))
        prop.multiply(turn.setFromAxisAngle(RIGHT, -lean))
        p.sub(arm.copy(rim).applyQuaternion(prop))
        q.copy(prop).multiply(m.hold.toHand)
    score.wait(h, off - on + 0.12, Obj(overlay=overlay))
    if back > 0:
        body("head.pitch", MEET.head, stop, off)

    # Off the lips to a hand's breadth, a swallow, and down.
    gone = score.time(h)
    clear = freeze_data(merge(m.lips, pos=freeze_data([m.lips.pos[0], m.lips.pos[1] - 0.05 * s,
        m.lips.pos[2] + 0.075 * s])))
    swallow = v(D.swallow, 0.12)
    score.move(h, clear, Obj(duration=v(0.62), ease=evenEase))
    score.mark("swallow", gone + 0.35, swallow)
    body("head.pitch", 0.05, gone + 0.1, gone + 0.75)
    body("head.pitch", 0.075, gone + 0.8, gone + 1.05)
    score.wait(h, max(0.12, swallow - 0.28))
    down = score.time(h)
    nod = max(down + 0.12, gone + 1.05)
    home = m.chest if to == "chest" else m.take
    T1 = unhurried(score, h, home, v(D.toChest if to == "chest" else D.lower), CARRIED)
    score.mark("lower", down, T1)
    if to == "saucer":
        score.prop(m.set.glass, down, Obj(hold=m.grab, regrip=Obj({"from": m.hold.toProp, "duration": T1,
            "ease": landEase})))
    score.move(h, home, Obj(duration=T1, lift=0 if to == "chest" else v(0.04, 0.2), ahead=0.02, ease=landEase))
    landed = score.time(h)
    if to == "saucer":
        body("head.pitch", 0.17, nod, nod + 0.7)
        body("spine.pitch", m.lean, down + 0.3 * T1, landed - 0.05)
        score.mark("land", landed)
        score.wait(h, v(D.rest, 0.15))
        freed = score.time(h)
        score.prop(m.set.glass, freed - 0.12, Obj(rest=m.seat))
        score.mark("release", freed)
        goRound(m, score, m.home, Obj(duration=unhurried(score, h, m.home, v(D.release)), release=True,
            lean=0.5 * m.lean, lift=0.105 if m.saucer == "hand" else 0.035, out=0.035 if m.saucer == "hand" else 0.02,
            skew=-0.78 if m.saucer == "hand" else -0.6, ease=reachEase))
        body("head.pitch", 0, freed + 0.05, freed + 0.85)
        body("spine.pitch", 0, freed + 0.1, freed + 1.1)
    else:
        body("head.pitch", 0, nod, nod + 0.8)
        body("spine.pitch", 0, down, down + 1)
        score.wait(h, 0.25)
    if m.saucerHand and m.saucerLiftKey:
        # Active second-hand saucer support: gently raise the saucer beneath the lifted glass during
        # sipping and lower it smoothly back to the rest height before the glass lands on it.
        saucerUpStart = up + 0.25 * lifted
        saucerUpDur = max(0.75, 0.75 * lifted)
        score.move(m.other, m.saucerLiftKey, Obj(at=saucerUpStart, duration=saucerUpDur, ease=evenEase))
        saucerBackStart = max(score.time(m.other) + 0.1, down)
        saucerBackDur = max(0.75, T1 * 0.88)
        score.move(m.other, m.saucerKey, Obj(at=saucerBackStart, duration=saucerBackDur, ease=landEase))
        # Keep the spoon resting cleanly on the moving saucer throughout the lift & sip.
        dPos = m.service.spoon.position.clone().sub(m.service.saucer.position)
        invQ = m.service.saucer.quaternion.clone().invert()
        dPos.applyQuaternion(invQ)
        dQ = invQ.clone().multiply(m.service.spoon.quaternion)
        def fn(_t=undefined, spoon=undefined, *_):
            spoon.position.copy(dPos).applyQuaternion(m.set.saucer.quaternion).add(m.set.saucer.position)
            spoon.quaternion.copy(m.set.saucer.quaternion).multiply(dQ)
        score.drive(m.set.spoon, fn)
    def tea(x=undefined, *_):
        return volume - taken * drained(x)
    score.drive(m.set.glass, pourTea(m, tea))
    total = max(score.time(h), landed + (1.8 if to == "saucer" else 1.1))
    return score.finish("poseTeaSip", Obj(duration=total, info=Obj({"drinker": m, "volume": left, "taken": taken,
        "tilt": tilted, "tea": tea, "tiltAt": tiltAt, "contact": [start + ramp, stop], "from": from_, "to": to})))

# ── Holding ──────────────────────────────────────────────────────────────────
def planTeaRest(figure, base, opts=undefined, *_):
    """Holds the glass at the chest between sips, or waits with it on the saucer (`at: 'saucer'`)."""
    if opts is undefined:
        opts = Obj()
    m = drinkerOf(figure, base, opts)
    at, duration, seed, sugared = fields(opts, at="chest", duration=3, seed=5, sugared=False)
    volume = m.set.glass.userData.info.volume if nil(opts.volume) else opts.volume
    if not duration >= 1:
        raise RangeError("planTeaRest: duration must be at least 1 s")
    score = begin(m, at == "chest", Obj(dissolved=sugared))
    h = m.hand
    s = m.scale
    rate = 2 * math.pi * (0.16 + 0.05 * hash01(seed, 3))
    phase = 2 * math.pi * hash01(seed, 4)
    # A held glass is never quite still: a few millimetres, eased in and out at the joins.
    def overlay(u, t=undefined, p=undefined, *_):
        w = smoothStroke(min(t, duration - t) / 0.9)
        p.y += 0.0028 * s * w * math.sin(rate * t + phase)
        p.x += 0.0018 * s * w * math.sin(0.71 * rate * t + 1.7 * phase)
    score.wait(h, duration, Obj(overlay=overlay) if at == "chest" else Obj())
    k = 0
    t = 0.4
    while t + 1.6 < duration:
        to = (hash01(seed, 30 + k) - 0.5) * 0.3 if t + 4.2 < duration else 0
        score.body("head.yaw", to, t, t + 0.9, evenEase)
        k += 1
        t += 2.6
    score.drive(m.set.glass, pourTea(m, lambda *_: volume))
    return score.finish("poseTeaRest", Obj(duration=duration, info=Obj(drinker=m, volume=volume)))

# ── Sugar and stirring ───────────────────────────────────────────────────────
def planTeaStir(figure, base, opts=undefined, *_):
    """Drops the sugar in one cube at a time, stirs with the small spoon in uneven circles and lays it back."""
    if opts is undefined:
        opts = Obj()
    m = drinkerOf(figure, base, opts)
    D = TEA_TIMING
    seed = default(opts.seed, 2)
    v = vary(seed)
    h = m.hand
    s = m.scale
    volume = m.set.glass.userData.info.volume if nil(opts.volume) else opts.volume
    turns = D.stirTurns if nil(opts.turns) else opts.turns
    sugar = js_length(m.set.cubes) if nil(opts.sugar) else opts.sugar
    if m.saucerHold:
        raise RangeError("planTeaStir: stirring needs the saucer on the table")
    score = begin(m, False)
    g = m.seat.position
    def body(n, x=undefined, a=undefined, b=undefined, *_):
        return score.body(n, x, a, b, evenEase)
    body("head.pitch", 0.24, 0, 0.7)
    dropAt = V(g.x, g.y + TEA_GLASS.height + 0.028, g.z)
    start = v(0.35)
    cubes = [createHold(figure, h, cube, 0, Obj(fitter=fitNip)) for cube in slice_of(m.set.cubes, 0, sugar)]
    spoon = m.set.spoon
    def clear(_=undefined, hand=undefined, k=undefined, *_rest):
        return crowding(m.clearance(hand, k.shape, Obj(standing=True, margin=0.004)))
    holds = [k for k in [createHold(figure, h, spoon, 0, Obj(fitter=fitSpoonHold(turn))) for turn in [-0.9, -0.45, 0,
        0.45, 0.9]] if stemGap(k.shape, k.object, [-x for x in k.fit.axis], TEA_SPOON.shaft, figure.scale) > -0.0012]
    # Shaft leaning toward the hand, any roll of the round handle.
    tip = 0.2
    tipY = TEA_GLASS.floor + 0.014
    leanKeys = []
    rot = []
    for hold_2 in holds:
        for az_2 in [-0.5, 0.2, 0.9]:
            for i in range(12):
                out = V(*m.space.dir(math.cos(az_2), 0, -math.sin(az_2)))
                y = V(0, math.cos(tip), 0).addScaledVector(out, math.sin(tip)).normalize()
                q = Q().setFromUnitVectors(UP, y).multiply(Q().setFromAxisAngle(UP, i * math.pi / 6))
                leanKeys.append(placeKey(hold_2, V(g.x, g.y + tipY, g.z).addScaledVector(out, -0.003), q,
                    Obj(floor=m.floor)))
                rot.append(hold_2)
    # Held from above: back of the hand up, fingers down and forward along the handle.
    def fn(k):
        q = Q().set(*k.quat)
        return 3 * max(0, 0.45 - V(0, 1, 0).applyQuaternion(q).y) + 3 * max(0, V(0, 0, 1).applyQuaternion(q).y + 0.3)
    fromAbove = [fn(v) for v in leanKeys]
    def fn_2(leaned):
        best = easiestKey(figure, leaned, h, leanKeys, Obj(prefer=lambda i, *_: fromAbove[i], solved=clear))
        spoonHold = rot[best.index]
        def grab(hold, place, o):
            p = pickUp(figure, leaned, h, hold, place, o)
            return merge(p, key=freeze_data(merge(p.key, floor=m.floor)), reach=p.key.reach, hold=hold)
        return [best, grab(spoonHold, m.service.spoon, Obj(steep=0.6, solved=clear, falls=[0.3, 0.5, 0.7])), *[grab(c,
            m.service.cubes[i], Obj(steep=0.8, solved=clear, falls=[0.3, 0.5, 0.7])) for i, c in enumerate(cubes)]]
    src = leanWith(figure, base, fn_2)
    lean = src.lean
    best, pick, *sweets = src.keys
    hold = pick.hold
    score.body("spine.pitch", lean, start, start + 1.3, evenEase)
    for i in range(len(sweets)):
        cube = m.set.cubes[i]
        pick_2 = sweets[i]
        hold_2 = pick_2.hold
        over = freeze_data(merge(pick_2.key, pos=freeze_data([dropAt.x + (hash01(seed, 60 + i) - 0.5) * 0.008,
            dropAt.y + 0.012 * s, dropAt.z])))
        goRound(m, score, pick_2.key, Obj(at=max(start, score.time(h)), duration=max(v(0.8 if i else D.reach),
            score.paceTo(h, pick_2.key)), grasp=True, open=OPEN.sugar, lean=lean, skew=1, ease=reachEase))
        score.wait(h, 0.14)
        got_2 = score.time(h)
        score.prop(cube, got_2 - 0.06, Obj(hold=hold_2, turn=pick_2.turn))
        goRound(m, score, over, Obj(duration=max(v(0.72), score.paceTo(h, over)), lean=lean, lift=0.05, skew=-1,
            ease=evenEase))
        let_ = score.time(h) + 0.08
        q_2 = Q().set(*over.quat).multiply(pick_2.turn)
        p0 = V(*over.pos).sub(hold_2.at.clone().applyQuaternion(q_2))
        surface = g.y + 0.055
        score.wait(h, 0.2)
        def fall(x, p=undefined, r=undefined, *_, p0=p0, surface=surface, q_2=q_2):
            p.copy(p0)
            p.y = max(surface - 0.02, p0.y - 4.905 * x * x)
            r.copy(q_2)
        score.prop(cube, let_, Obj(fall=fall))
        # Under the surface after a fall of a few centimetres; there it dissolves out of sight.
        score.prop(cube, let_ + math.sqrt((p0.y - surface + 0.012) / 4.905), Obj(hidden=True))
        score.mark("sugar", let_)
    goRound(m, score, pick.key, Obj(at=max(start, score.time(h)), duration=max(v(0.95), score.paceTo(h, pick.key)),
        grasp=True, open=OPEN.spoon, lean=lean, skew=1, ease=reachEase))
    score.wait(h, 0.18)
    got = score.time(h)
    above = freeze_data(merge(best, pos=freeze_data([best.pos[0], best.pos[1] + 0.085, best.pos[2]])))
    carry = max(v(1), score.paceTo(h, above))
    score.prop(spoon, got - 0.06, Obj(hold=hold, turn=pick.turn))
    score.prop(spoon, got, Obj(hold=hold, regrip=Obj({"from": pick.turn, "duration": carry})))
    goRound(m, score, above, Obj(duration=carry, lean=lean, lift=0.02, skew=-1, ease=evenEase))
    score.move(h, best, Obj(duration=v(0.62), ease=landEase))
    from_ = score.time(h)
    span = turns * v(D.stirTurn)
    R = 0.0072
    score.mark("stir", from_, span, Obj(turns=turns))
    # Uneven circles: the radius breathes, the pace wavers and the centre wanders.
    p1 = 2 * math.pi * hash01(seed, 90)
    p2 = 2 * math.pi * hash01(seed, 91)
    ax = m.space.dir(1, 0, 0)
    az = m.space.dir(0, 0, 1)
    def overlay(u, x=undefined, p=undefined, *_):
        w = smoothStroke(min(x, span - x) / 0.55)
        a = 2 * math.pi * turns * (u + 0.012 * math.sin(2 * math.pi * 2 * u + p1))
        r = R * w * (0.84 + 0.16 * math.sin(2.3 * a / (2 * math.pi) + p2))
        cx = r * math.cos(a) + 0.0012 * w * math.sin(0.61 * a)
        cz = 0.86 * r * math.sin(a)
        p.x += ax[0] * cx + az[0] * cz
        p.z += ax[2] * cx + az[2] * cz
        p.y += 0.0012 * w * math.sin(1.37 * a + p1)
    score.wait(h, span, Obj(overlay=overlay))
    score.move(h, above, Obj(duration=v(0.62), ease=evenEase))
    score.wait(h, 0.16)
    lay = score.time(h)
    T1 = max(v(1.1), score.paceTo(h, pick.key))
    score.prop(spoon, lay, Obj(hold=hold, regrip=Obj({"from": hold.toProp, "to": pick.turn, "duration": T1})))
    goRound(m, score, pick.key, Obj(duration=T1, lean=lean, lift=0.05, ease=landEase))
    score.mark("laid", score.time(h))
    score.wait(h, 0.2)
    score.prop(spoon, score.time(h) - 0.08, Obj(rest=m.service.spoon))
    freed = score.time(h)
    goRound(m, score, m.home, Obj(duration=unhurried(score, h, m.home, v(D.release)), lean=0.5 * lean, lift=0.035,
        skew=-1, ease=reachEase))
    body("head.pitch", 0, freed, freed + 0.9)
    score.body("spine.pitch", 0, freed + 0.1, min(freed + 1.4, score.time(h)), evenEase)
    score.drive(m.set.glass, pourTea(m, lambda *_: volume))
    return score.finish("poseTeaStir", Obj(info=Obj(drinker=m, volume=volume, stir=[from_, from_ + span], hold=hold)))

# ── A glass of tea ───────────────────────────────────────────────────────────
def planTeaSession(figure, base, opts=undefined):
    """A whole visit to the glass: sugar and stirring, a cautious first sip after a breath or two over
    the hot tea, then sips of slightly different size and pace with rests between them.

      sips      number of sips after the first    `stir`, `blow`  leave either out with `false` or 0
      hold      keeps the glass at the chest between sips instead of setting it down each time
    """
    if opts is undefined:
        opts = Obj()
    m = drinkerOf(figure, base, opts)
    sips, stir, blow, hold, seed = fields(opts, sips=2, stir=True, blow=1, hold=False, seed=1)
    plans = []
    if not (is_integer(sips) and sips >= 0):
        raise RangeError("planTeaSession: sips must be a whole number")
    share = Obj(drinker=m)
    volume = m.set.glass.userData.info.volume if nil(opts.volume) else opts.volume
    sugared = False
    from_ = "saucer"
    if stir:
        plans.append(planTeaStir(figure, base, merge(share, volume=volume, seed=seed)))
        sugared = js_length(m.set.cubes) > 0
    for i in irange(0, sips, last=True):
        last = i == sips
        to = "chest" if hold and not last else "saucer"
        if len(plans):
            plans.append(planTeaRest(figure, base, merge(share, at=from_, volume=volume, sugared=sugared,
                seed=seed + 20 + i, duration=1.4 + 2.2 * hash01(seed, 200 + i))))
        p = planTeaSip(figure, base, merge(share, Obj({"volume": volume, "sugared": sugared, "from": from_, "to": to,
            "seed": seed + 7 * i, "blow": blow if i == 0 else 0, "test": i == 0 and blow > 0})))
        plans.append(p)
        volume = p.info.volume
        from_ = to
    return freeze_data(merge(chainPlans(plans), info=freeze_data(Obj(drinker=m, volume=volume))))

sip = definePropController("poseTeaSip", planTeaSip)
stirring = definePropController("poseTeaStir", planTeaStir)
resting = definePropController("poseTeaRest", planTeaRest)
poseTeaSip = sip.pose
applyTeaSip = sip.apply
poseTeaStir = stirring.pose
applyTeaStir = stirring.apply
poseTeaRest = resting.pose
applyTeaRest = resting.apply

# ── Audit ────────────────────────────────────────────────────────────────────
# Limits of `auditTeaPlan`, SI units.
TEA_LIMITS = freeze_data(Obj(rim=0.004, finger=0.0012, press=0.0008, free=0.0025, saucer=0.0015, level=8 * DEG,
    speed=0.85, accel=6.5, jerkStep=6, through=0.003))

def auditTeaPlan(plan, opts=undefined):
    """Checks a sip as a viewer would: rim on the mouth while drinking, three fingers on the neck and
    none on the belly, glass on its saucer before and after, level on the way, tea inside the glass,
    and hand and glass without a step in speed, acceleration or jerk. `observe(t)` may stand in for
    `plan.apply(t)`.
    """
    observe, limits, rate = fields(opts, observe=None, limits=TEA_LIMITS, rate=240)
    m = plan.info.drinker
    fig = m.figure
    set_ = m.set
    stage = fig.root.parent
    s = fig.dims.scale
    bad = Map()
    def note(code, t=undefined, measured=undefined, limit=undefined, *_):
        was = bad.get(code)
        if not was or measured > was.measured:
            bad.set(code, Obj(code=code, t=t, measured=measured, limit=limit))
    step = (lambda t=undefined, *_: plan.apply(t)) if nil(observe) else observe
    frame = createHandFrame(default(fig.arms[m.hand].rig.form, HAND_FORM))
    joints = createHandJoints()
    rim = V()
    lip = V()
    a = V()
    b = V()
    inv = Q()
    up = V()
    frames = createBodyFrames()
    drinks = [e for e in plan.events if e.type == "contact"]
    window = plan.info.contact
    lands = [e for e in plan.events if e.type == "land"]
    grasps = [e for e in plan.events if e.type == "grasp"]
    lifts = [e for e in plan.events if e.type == "lift"]
    n = math.ceil(plan.duration * rate)
    track = [Float64Array(3 * (n + 1)), Float64Array(3 * (n + 1))]
    coarse = max(1, iround(rate / 30))
    for k in range(n + 1):
        t = div(k, n) * plan.duration
        fine = k % coarse == 0
        if not fine and not observe:
            pose = plan.at(t)
            track[0].set(pose.hands[m.hand].pos, 3 * k)
            plan.propAt(set_.glass, t, a, inv)
            track[1][3 * k] = a.x
            track[1][3 * k + 1] = a.y
            track[1][3 * k + 2] = a.z
            continue
        step(t)
        g = fig.state.hands[m.hand].grasp
        glass = set_.glass
        track[0][3 * k] = g.x
        track[0][3 * k + 1] = g.y
        track[0][3 * k + 2] = g.z
        track[1][3 * k] = glass.position.x
        track[1][3 * k + 1] = glass.position.y
        track[1][3 * k + 2] = glass.position.z
        if not fine:
            continue
        evalBodyFrames(fig, fig.pose, frames)
        rim.set(0, TEA_GLASS.height, -TEA_GLASS.rimRadius).applyQuaternion(glass.quaternion).add(glass.position)
        lip.copy(frames.mouth)
        gap = rim.distanceTo(lip)
        if truthy(window) and t >= window[0] and t <= window[1] and gap > limits.rim:
            note("RIM_OFF_MOUTH", t, gap, limits.rim)
        up.copy(UP).applyQuaternion(glass.quaternion)
        tilt = math.acos(clamp(up.y, -1, 1))
        atLips = any(t >= e.t and t <= e.t + e.duration for e in drinks)
        if not atLips and gap > 0.08 and tilt > limits.level:
            note("GLASS_NOT_LEVEL", t, tilt, limits.level)
        close = m.clearance(m.hand, fig.pose.hands[m.hand].shape, Obj(standing=plan.name == "poseTeaStir",
            skipDish=plan.name == "poseTeaStir"))
        if close.arm > limits.through:
            note("ARM_IN_TABLE", t, close.arm, limits.through)
        if max(close.hand, close.saucer, close.glass) > limits.through:
            note("HAND_IN_SERVICE", t, max(close.hand, close.saucer, close.glass), limits.through)
        if close.other > limits.through:
            note("HANDS_OVERLAP", t, close.other, limits.through)
        tea = glass.userData.info.tea
        if not atLips and tea.highest > TEA_GLASS.height or tea.volume > 0 and tea.volume > TEA_CAPACITY:
            note("TEA_OVER_RIM", t, tea.highest, TEA_GLASS.height)
        held = bool(len(grasps) or plan.info["from"] == "chest") and t > default(get(js_at(grasps, 0), "t"),
            0) + 0.02 and t < default(get(js_at(lands, 0), "t"), math.inf)
        if held and fig.arms[m.hand].rig.articulated:
            # Glass in the canonical hand frame of the solved rig.
            end = fig.arms[m.hand].rig.root
            end.updateWorldMatrix(True, False)
            readHandShape(fig.pose.hands[m.hand].shape, joints, [0, 0, 0])
            solveHandFrame(joints, frame)
            glass.updateWorldMatrix(True, False)
            world = glass.matrixWorld
            mirror = -1 if m.hand else 1
            isPinch = not m.holdStyle or m.holdStyle == "pinch_rim" or m.holdStyle == "saucer_two_hand"
            for d in range(5):
                near = math.inf
                i = (d * 16 + frame.form["from"][d]) * 4
                while i < (d + 1) * 64:
                    a.set(frame.balls[i] * mirror, frame.balls[i + 1], frame.balls[i
                        + 2]).applyMatrix4(end.matrixWorld).applyMatrix4(_n.copy(world).invert())
                    near = min(near, teaGlassDistance(a.x, a.y, a.z) - frame.balls[i + 3] * s)
                    if isPinch and a.y < TEA_GLASS.belly and teaGlassDistance(a.x, a.y,
                            a.z) - frame.balls[i + 3] * s < 0.001:
                        note("FINGER_ON_HOT_BELLY", t, 0.001 - teaGlassDistance(a.x, a.y, a.z) + frame.balls[i + 3] * s,
                            0)
                    i += 4
                if (d < 3 if isPinch else d < 3) and near > limits.finger:
                    note("FINGER_OFF_GLASS", t, near, limits.finger)
                if near < -limits.press:
                    note("FINGER_IN_GLASS", t, -near, limits.press)
                if isPinch and d > 2 and near < limits.free:
                    note("FREE_FINGER_TOUCHES", t, limits.free - near, limits.free)
        resting = plan.info["from"] != "chest" and t < default(get(js_at(lifts, 0), "t"),
            math.inf) - 0.02 or len(lands) and t > lands[0].t + 0.02
        if resting:
            b.copy(m.service.glass.position).applyMatrix4(_n.identity())
            off = glass.position.distanceTo(b)
            if off > limits.saucer:
                note("GLASS_OFF_SAUCER", t, off, limits.saucer)
    dt = div(plan.duration, n)
    if not observe or observe.smooth:
        for i, name in [[0, "HAND"], [1, "GLASS"]]:
            x = track[i]
            for k in range(2, n - 1):
                v2 = 0
                a2 = 0
                for c in range(3):
                    p1 = js_at(x, 3 * (k - 1) + c)
                    p2 = x[3 * k + c]
                    p3 = x[3 * (k + 1) + c]
                    v2 += div(p2 - p1, dt) ** 2
                    a2 += div(p3 - 2 * p2 + p1, dt * dt) ** 2
                if math.sqrt(v2) > limits.speed:
                    note(f"{text(name)}_SPEED", k * dt, math.sqrt(v2), limits.speed)
                if math.sqrt(a2) > limits.accel:
                    note(f"{text(name)}_ACCEL", k * dt, math.sqrt(a2), limits.accel)
    # Jerk just before and just after every join of the hand's path; the glass follows the hand.
    eps = div(1, 4000)
    def side(t, dir=undefined, out=undefined):
        q = [slice_of(plan.at(t + dir * (k + 0.5) * eps).hands[m.hand].pos) for k in [0, 1, 2, 3]]
        return [div(dir * (q[3][c] - 3 * q[2][c] + 3 * q[1][c] - q[0][c]), eps ** 3) for c, _ in enumerate(out)]
    for g in slice_of(plan.segments[m.hand], 1):
        if g.t0 < 4 * eps or g.t0 > plan.duration - 4 * eps:
            continue
        before = side(g.t0, -1, [0, 0, 0])
        after = side(g.t0, 1, [0, 0, 0])
        jump = math.hypot(*[after[c] - v for c, v in enumerate(before)])
        if jump > limits.jerkStep:
            note("JERK_STEP", g.t0, jump, limits.jerkStep)
    violations = [*bad.values()]
    return Obj(ok=len(violations) == 0, violations=violations)

_n = T.Matrix4()
