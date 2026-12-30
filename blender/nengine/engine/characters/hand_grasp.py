# SPDX-License-Identifier: MIT
# Translated from src/characters/hand_grasp.js. Do not edit.
"""NEngine Hand Grasp Fitting — Fingers Closed onto Cylinders, Spheres, Slabs, Pens & Anchors

Objects live in the grip frame: the canonical right-hand frame of `hand_model.js`
(wrist origin, +Z along the fingers, -Y out of the palm, +X toward the thumb), in metres
at `RIG.height`. Pass `figure` (or `scale` and `form`) when sizes are given in stage metres.

Fingers close joint by joint, proximal to distal, until the next phalanx touches the
object or the palm. The thumb and all pinches minimise a small deterministic cost by
compass search from a measured seed posture.

Every fitter has two forms: `fitX(...)` returns a frozen result, `fitXInto(out, ...)`
writes into a buffer from `createGraspBuffer()`. Full type solves are cached
on immutable anchor contracts after the first solve for a given hand and size.
"""
import math
from ..js import (Float64Array, Int32Array, Map, Obj, RangeError, assign, at as js_at, default, div, fields, fill,
    freeze_data, frozen as js_frozen, get, has_own, i32, includes, irange, iround, is_finite, is_view, join, keys,
    length as js_length, merge, nil, pairs, put, rem, same, set_item, take, text, truthy, u32, undefined, whole)
from . import grasp_fit as _grasp_fit
from ..core import three as T
from ..core.math import clamp, lerp, DEG
from .hand_model import (HAND_FORM, HAND_JOINT_COUNT, HAND_JOINT_LIMITS, HAND_DIP_COUPLING, THUMB_OUT, clampHandJoints,
    copyHandJoints, copyHandShape, createHandFrame, createHandJoints, createHandShapeBuffer, digitGapTo, fingertipPadTo,
    freezeHandShape, handShapeFromJoints, palmDistanceTo, palmGapTo, readHandShape, solveDigitFrame, solveHandFrame,
    writeMittFields)
from .figures import HAND_PRESETS, clonePose, resolveHandShape
from .hand_poses import HAND_POSES
from .grasp_types import graspType, selectGrasp
from .body_outline import armDepth, bodyOutlineOf
from .arm_posture import ARM_POSTURE_LIMITS, readArmPosture

# Skin gap left by the fitters, metres: contact without penetration.
GRASP_CLEARANCE = 0.0003

# ── Objects ──────────────────────────────────────────────────────────────────
def unit(v, *_):
    l = math.hypot(v[0], v[1], v[2])
    if not l > 1e-9:
        raise RangeError("grasp object: direction must not be zero")
    return freeze_data([div(v[0], l), div(v[1], l), div(v[2], l)])

def cross(a, b=undefined, *_):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

def mustBePositive(name):
    raise RangeError(f"grasp object: {text(name)} must be positive")

def positive(name, v, *_):
    return v if v > 0 else mustBePositive(name)

def graspCylinder(opts):
    """Cylinder in the grip frame; `half` is its half length."""
    center, axis, radius, half = fields(opts, center=undefined, axis=[1, 0, 0], radius=undefined, half=0.2)
    return freeze_data(Obj(kind="cylinder", center=freeze_data([*center]), axis=unit(axis), radius=positive("radius",
        radius), half=positive("half", half)))

def graspSphere(opts):
    """Sphere in the grip frame."""
    center, radius = opts.center, opts.radius
    return freeze_data(Obj(kind="sphere", center=freeze_data([*center]), radius=positive("radius", radius)))

def graspSlab(opts):
    """Slab in the grip frame: `size` is `[length along axis, width, thickness along normal]`."""
    center, normal, axis, size = fields(opts, center=undefined, normal=[0, 1, 0], axis=[1, 0, 0], size=undefined)
    n = unit(normal)
    k = axis[0] * n[0] + axis[1] * n[1] + axis[2] * n[2]
    a = unit([axis[0] - k * n[0], axis[1] - k * n[1], axis[2] - k * n[2]])
    for v in size:
        positive("size", v)
    return freeze_data(Obj(kind="slab", center=freeze_data([*center]), normal=n, axis=a, across=unit(cross(n, a)),
        size=freeze_data([*size])))

# The object being grasped, packed: kind, centre 1-3, axis 4-6, across 7-9, normal 10-12,
# then radius and half length, or three half sizes.
OBJ = Float64Array(16)
CYLINDER = 0
SPHERE = 1
SLAB = 2
KIND = ["cylinder", "sphere", "slab"]

def packObject(object_):
    c = object_.center
    OBJ[1] = c[0]
    OBJ[2] = c[1]
    OBJ[3] = c[2]
    if object_.kind == "sphere":
        OBJ[0] = SPHERE
        OBJ[13] = object_.radius
        return
    a = object_.axis
    OBJ[4] = a[0]
    OBJ[5] = a[1]
    OBJ[6] = a[2]
    if object_.kind == "cylinder":
        OBJ[0] = CYLINDER
        OBJ[13] = object_.radius
        OBJ[14] = object_.half
        return
    b = object_.across
    n = object_.normal
    s = object_.size
    OBJ[0] = SLAB
    OBJ[7] = b[0]
    OBJ[8] = b[1]
    OBJ[9] = b[2]
    OBJ[10] = n[0]
    OBJ[11] = n[1]
    OBJ[12] = n[2]
    OBJ[13] = s[0] / 2
    OBJ[14] = s[1] / 2
    OBJ[15] = s[2] / 2

SEGMENT_START = [0, 6, 11]

# Gap between one digit, from segment `from` on, and the packed object, in `frame.gap[0]`.
def objectGapTo(frame, digit, from_):
    B = frame.balls
    start = frame.form["from"][digit] if from_ == 0 else SEGMENT_START[from_]
    O = OBJ
    kind = O[0]
    gap = math.inf
    i = (digit * 16 + start) * 4
    while i < (digit + 1) * 64:
        x = B[i] - O[1]
        y = B[i + 1] - O[2]
        z = B[i + 2] - O[3]
        d = 0
        if kind == SPHERE:
            d = math.sqrt(x * x + y * y + z * z) - O[13]
        else:
            s = x * O[4] + y * O[5] + z * O[6]
            p = 0
            q = 0
            r = -1
            if kind == CYLINDER:
                e = x * x + y * y + z * z - s * s
                p = math.sqrt(e if e > 0 else 0) - O[13]
                q = (-s if s < 0 else s) - O[14]
            else:
                t = x * O[7] + y * O[8] + z * O[9]
                n = x * O[10] + y * O[11] + z * O[12]
                p = (-s if s < 0 else s) - O[13]
                q = (-t if t < 0 else t) - O[14]
                r = (-n if n < 0 else n) - O[15]
            inside = (p if p > r else r) if p > q else q if q > r else r
            if inside < 0:
                d = inside
            else:
                a = p if p > 0 else 0
                b = q if q > 0 else 0
                c = r if r > 0 else 0
                d = math.sqrt(a * a + b * b + c * c)
        d -= B[i + 3]
        if d < gap:
            gap = d
        i += 4
    frame.gap[0] = gap

_probeFrame = createHandFrame()

def graspDistance(object_, x, y, z):
    """Signed distance from a point of the grip frame to the surface of a grasp object."""
    packObject(object_)
    B = _probeFrame.balls
    for i in range(44, 64, 4):
        B[i] = x
        B[i + 1] = y
        B[i + 2] = z
        B[i + 3] = 0
    objectGapTo(_probeFrame, 0, 2)
    return _probeFrame.gap[0]

def graspGap(frame, digit, object_, from_=0):
    """Gap between one digit (from segment `from` on) and an object; negative is penetration."""
    packObject(object_)
    objectGapTo(frame, digit, from_)
    return frame.gap[0]

# ── Workspace ────────────────────────────────────────────────────────────────
Q = createHandJoints()
SEED = createHandJoints()
START = createHandJoints()
IDS = Int32Array(16)
TARGET = Float64Array(3)
NORMAL = Float64Array(3)
PAD = Float64Array(3)
PAD2 = Float64Array(3)
AT = Float64Array(3)
N = Float64Array(3)
POINT = Float64Array(3)
ONE = Float64Array(1)
COST = Float64Array(1)
NUM = Float64Array(24)
# Slots of NUM.
FACING = 0
STIFF = 1
THICK = 2
OFFSET = 3
SIZE_A = 4
SIZE_B = 5
REACH = 6
STANDOFF = 9
EXTENT = 10
SCALE = 11
EXTRA = 12
BIAS = 13
ALONG = 14
LEAN = 15
LIFT = 16
ROM_MIN = Float64Array([r[0] for r in HAND_JOINT_LIMITS])
ROM_MAX = Float64Array([r[1] for r in HAND_JOINT_LIMITS])
# Strain is measured from the seed posture; joints with a small comfortable range count for more.
COMFORT = Float64Array([(6 if j > 3 and rem(j, 4) == 1 else 16 if j == 2 else 22 if j == 3 else 30) * DEG
    for j in range(HAND_JOINT_COUNT)])
MM = 1000
STEP = 1.5 * DEG
PENALTY = 60

FRAMES = Map()
F = None  # frame of the running fit
digitUnderFit = 0
othersMask = 0
usesObject = True
pinchStyle = 0

def begin(opts=undefined, *_):
    global F
    rig = opts.figure.arms[0].rig if opts.figure else None
    form = opts.form or rig and rig.form or HAND_FORM
    F = FRAMES.get(form)
    if not F:
        F = createHandFrame(form)
        FRAMES.set(form, F)
    NUM[SCALE] = opts.scale or (opts.figure.scale if opts.figure else 1)

FRAMES.set(HAND_FORM, createHandFrame(HAND_FORM))

NONE = freeze_data(Obj())

# ── Finger closing ───────────────────────────────────────────────────────────
# Gap seen while joint `k` of a finger closes: its own and all later phalanges.
def closingGapTo(digit, k, palm):
    solveDigitFrame(Q, digit, F)
    objectGapTo(F, digit, k)
    if not palm:
        return
    g = F.gap[0]
    palmGapTo(F, digit, Q)
    if g < F.gap[0]:
        F.gap[0] = g

# Turns joint `j` from its current angle toward `NUM[limitSlot]` until the gap closes.
def closeJoint(digit, k, j, limitSlot, palm):
    limit = min(NUM[limitSlot], ROM_MAX[j])
    open = Q[j]
    closingGapTo(digit, k, palm)
    if F.gap[0] < GRASP_CLEARANCE:
        return
    while open < limit:
        next_ = min(limit, open + STEP)
        Q[j] = next_
        closingGapTo(digit, k, palm)
        if F.gap[0] < GRASP_CLEARANCE:
            lo = open
            hi = next_
            for n in range(22):
                Q[j] = (lo + hi) / 2
                closingGapTo(digit, k, palm)
                if F.gap[0] < GRASP_CLEARANCE:
                    hi = Q[j]
                else:
                    lo = Q[j]
            Q[j] = lo
            return
        open = next_

# MCP, PIP and DIP turn in that order, each until its own phalanx or a more distal one
# touches the object or the palm.
def closeFinger(digit):
    J = digit * 4
    closingGapTo(digit, 0, False)
    while F.gap[0] < GRASP_CLEARANCE and Q[J] > ROM_MIN[J]:
        Q[J] = max(ROM_MIN[J], Q[J] - STEP)
        closingGapTo(digit, 0, False)
    closeJoint(digit, 0, J, REACH, False)
    closeJoint(digit, 1, J + 2, REACH + 1, True)
    closeJoint(digit, 2, J + 3, REACH + 2, True)
    solveDigitFrame(Q, digit, F)

def closeFingers(mask):
    for d in range(1, 5):
        if not i32(u32(mask) & (1 << (d & 31) & 0xFFFFFFFF)):
            continue
        J = d * 4
        Q[J] = START[J]
        Q[J + 2] = START[J + 2]
        Q[J + 3] = START[J + 3]
        closeFinger(d)

# Fingers of a loaded hand spread or close until neighbours no longer press into each other.
def separate(mask):
    for round in range(6):
        pressed = False
        for d in range(1, 4):
            if not i32(u32(mask) & (1 << (d & 31) & 0xFFFFFFFF)) or not i32(u32(mask) & (2 << (d & 31) & 0xFFFFFFFF)):
                continue
            digitGapTo(F, d, d + 1)
            g = F.gap[0]
            if g > -0.0002:
                continue
            pressed = True
            turn = min(3 * DEG, -g / 0.05)
            a = d * 4 + 1
            b = d * 4 + 5
            if d == 1:
                Q[a] += turn
                Q[b] -= turn * 0.25
            else:
                Q[b] += turn
        if not pressed:
            return
        clampHandJoints(Q)
        closeFingers(mask)

# ── Compass search ───────────────────────────────────────────────────────────
def addOverlap():
    d = (GRASP_CLEARANCE - F.gap[0]) * MM
    if d > 0:
        COST[0] += PENALTY * d * d + 6 * d

# Everything a digit must stay out of: the object, the palm and the digits in `mask`.
def addTrespass(digit, object_, mask):
    palmGapTo(F, digit, Q)
    addOverlap()
    if object_:
        objectGapTo(F, digit, 0)
        addOverlap()
    for o in range(5):
        if o != digit and i32(u32(mask) & (1 << (o & 31) & 0xFFFFFFFF)):
            digitGapTo(F, digit, o)
            addOverlap()

def addStrain(count, slot):
    e = 0
    for i in irange(count):
        j = IDS[i]
        d = div(Q[j] - SEED[j], COMFORT[j])
        e += d * d
    COST[0] += e * NUM[slot]

PAD_COST = 0
WRAP_COST = 1
PINCH_COST = 2
TOUCH_COST = 3

def coupleFinger(digit):
    J = digit * 4
    bent = div(Q[J], 90 * DEG)
    free = 1 - 0.75 * (0 if bent < 0 else 1 if bent > 1 else bent)
    lo = ROM_MIN[J + 1] * free
    hi = ROM_MAX[J + 1] * free
    if Q[J + 1] < lo:
        Q[J + 1] = lo
    elif Q[J + 1] > hi:
        Q[J + 1] = hi
    Q[J + 3] = Q[J + 2] * HAND_DIP_COUPLING if Q[J + 2] > 0 else 0

# One pad on a target point, facing against `NORMAL`.
def padCost(count):
    d = digitUnderFit
    if d > 0:
        coupleFinger(d)
    solveDigitFrame(Q, d, F)
    fingertipPadTo(F, d, PAD)
    x = (PAD[0] - TARGET[0]) * MM
    y = (PAD[1] - TARGET[1]) * MM
    z = (PAD[2] - TARGET[2]) * MM
    k = d * 9 + 6
    f = F.pads[k] * NORMAL[0] + F.pads[k + 1] * NORMAL[1] + F.pads[k + 2] * NORMAL[2]
    COST[0] = (x * x + y * y + z * z) * 4 + NUM[FACING] * (1 + f) * 12
    addTrespass(d, usesObject, othersMask)
    addStrain(count, STIFF)

# The thumb around the far side of a round object, over the index and middle fingers.
def wrapCost(count):
    solveDigitFrame(Q, 0, F)
    objectGapTo(F, 0, 2)
    tip = (F.gap[0] - GRASP_CLEARANCE) * MM
    objectGapTo(F, 0, 1)
    mid = max(0, F.gap[0] - GRASP_CLEARANCE) * MM
    fingertipPadTo(F, 0, PAD)
    x = PAD[0] - OBJ[1]
    y = PAD[1] - OBJ[2]
    z = PAD[2] - OBJ[3]
    if js_at(OBJ, 0) != SPHERE:
        s = x * OBJ[4] + y * OBJ[5] + z * OBJ[6]
        x -= s * OBJ[4]
        y -= s * OBJ[5]
        z -= s * OBJ[6]
    l = got if truthy(got := math.sqrt(x * x + y * y + z * z)) else 1
    facing = 1 + (F.pads[6] * x + F.pads[7] * y + F.pads[8] * z) / l
    COST[0] = 2 * tip * tip + 0.2 * mid * mid + 14 * facing
    addTrespass(0, True, 30)
    addStrain(count, STIFF)
    addExit()

HELD = Float64Array(4)

# A grip the thumb cannot leave is no grip: the way out has to stay free of the fingers.
def addExit():
    for j in range(4):
        HELD[j] = Q[j]
    for n in range(1, 6):
        for j in range(4):
            v = HELD[j] + THUMB_OUT[j] * 0.28 * n
            Q[j] = ROM_MIN[j] if v < ROM_MIN[j] else ROM_MAX[j] if v > ROM_MAX[j] else v
        solveDigitFrame(Q, 0, F)
        for d in range(1, 5):
            digitGapTo(F, 0, d)
            addOverlap()
    for j in range(4):
        Q[j] = HELD[j]
    solveDigitFrame(Q, 0, F)

# The middle finger carrying a pen on its last phalanx.
def touchCost(count):
    coupleFinger(2)
    solveDigitFrame(Q, 2, F)
    objectGapTo(F, 2, 2)
    tip = max(0, F.gap[0]) * MM
    COST[0] = 3 * tip * tip
    addTrespass(2, True, 2)
    addStrain(count, STIFF)

def evaluate(kind, count=undefined, *_):
    if kind == PAD_COST:
        padCost(count)
    elif kind == WRAP_COST:
        wrapCost(count)
    elif kind == PINCH_COST:
        pinchCost(count)
    else:
        touchCost(count)

# Minimises a cost over the first `count` joints of `IDS`; deterministic and inside the range of motion.
def search(kind, count=undefined):
    step = 10 * DEG
    evaluate(kind, count)
    best = COST[0]
    n = 0
    while n < 220 and step > 0.02 * DEG:
        moved = False
        for i in irange(count):
            j = IDS[i]
            from_ = Q[j]
            for side in range(2):
                v = from_ + (step if side == 0 else -step)
                Q[j] = ROM_MIN[j] if v < ROM_MIN[j] else ROM_MAX[j] if v > ROM_MAX[j] else v
                evaluate(kind, count)
                if COST[0] < best - 1e-12:
                    best = COST[0]
                    moved = True
                    break
                Q[j] = from_
        if not moved:
            step *= 0.5
        n += 1
    evaluate(kind, count)

def useThumb(n):
    for i in range(4):
        IDS[n + i] = i

    return n + 4

def useFinger(n, digit):
    for i in range(3):
        IDS[n + i] = digit * 4 + i
    return n + 3

# Moves one digit so that its pad reaches `TARGET` and faces against `NORMAL`.
def movePad(digit, object_, mask):
    global digitUnderFit, usesObject, othersMask
    digitUnderFit = digit
    usesObject = object_
    othersMask = mask
    search(PAD_COST, useThumb(0) if digit == 0 else useFinger(0, digit))

def placePad(joints, digit, opts):
    """Moves one digit of `joints` in place so that its pad reaches `target` and faces `-normal`,
    staying clear of `object`, the palm and the digits listed in `others`. Returns the pad
    error in metres.
    """
    target, normal, object_, others, seed, facing, stiffness, form = fields(opts, target=undefined, normal=None,
        object=None, others=NONE_LIST, seed=joints, facing=2, stiffness=0.15, form=HAND_FORM)
    begin(Obj(form=form))
    copyHandJoints(SEED, seed)
    copyHandJoints(Q, joints)
    solveHandFrame(Q, F)
    if object_:
        packObject(object_)
    mask = 0
    for o in others:
        mask = i32(mask | 1 << (o & 31) & 0xFFFFFFFF)
    for i in range(3):
        TARGET[i] = target[i]
        NORMAL[i] = js_at(normal, i) if truthy(normal) else 0
    NUM[FACING] = facing if truthy(normal) else 0
    NUM[STIFF] = stiffness
    movePad(digit, object_ is not None, mask)
    copyHandJoints(joints, Q)
    return math.hypot(PAD[0] - target[0], PAD[1] - target[1], PAD[2] - target[2])

NONE_LIST = freeze_data([])

# ── Results ──────────────────────────────────────────────────────────────────
def createGraspBuffer():
    """Reusable result of the `…Into` fitters."""
    def v(*_):
        return [0.1, 0.1, 0.1]
    return Obj(shape=createHandShapeBuffer(), object=Obj(kind="cylinder", center=v(), axis=v(), across=v(), normal=v(),
        size=v(), radius=0.1, half=0.1), 
# Gap between each digit and the object, metres, thumb first.
gaps=Float64Array(5), 
# Grip-frame directions that meet an anchor's +Y and +Z.
grip=Obj(along=v(), palm=v()))

def finish(out=undefined, contact=undefined, opts=undefined, *_):
    clampHandJoints(Q)
    solveHandFrame(Q, F)
    s = out.shape
    o = out.object
    c = s.contact
    g = out.grip
    for d in range(5):
        objectGapTo(F, d, 0)
        out.gaps[d] = F.gap[0]
    s.joints.set(Q)
    c[0] = contact[0]
    c[1] = contact[1]
    c[2] = contact[2]
    writeMittFields(s)
    s.wristPitch = opts.wristPitch or 0
    s.wristYaw = opts.wristYaw or 0
    if opts.grasp:
        for i in range(3):
            s.grasp[i] = opts.grasp[i]
    o.kind = KIND[int(OBJ[0])]
    for i in range(3):
        o.center[i] = OBJ[1 + i]
        o.axis[i] = OBJ[4 + i]
        o.across[i] = OBJ[7 + i]
        put(o.normal, i, OBJ[10 + i])
        o.size[i] = 2 * OBJ[13 + i]
    o.radius = OBJ[13]
    o.half = OBJ[14]
    # Bars and pens run along their axis with the palm on the dorsal side; slabs are entered
    # from the edge, fingers first.
    if js_at(OBJ, 0) == SLAB:
        for i in range(3):
            j = (i + 1) % 3
            k = (i + 2) % 3
            g.palm[i] = -OBJ[4 + i]
            g.along[i] = OBJ[4 + k] * OBJ[10 + j] - OBJ[4 + j] * OBJ[10 + k]
    else:
        ball = js_at(OBJ, 0) == SPHERE
        ax = 1 if ball else OBJ[4]
        ay = 0 if ball else OBJ[5]
        az = 0 if ball else OBJ[6]
        # Up the hand's dorsal axis, or toward the forearm when the bar itself points that way.
        up = 1 if abs(ay) < 0.9 else 0
        k = ay if up else -az
        x = -k * ax
        y = up - k * ay
        z = (0 if up else -1) - k * az
        l = math.sqrt(x * x + y * y + z * z)
        g.along[0] = ax
        g.along[1] = ay
        g.along[2] = az
        g.palm[0] = div(x, l)
        g.palm[1] = div(y, l)
        g.palm[2] = div(z, l)
    return out

def freezeFit(b):
    o = b.object
    base = Obj(center=o.center)
    object_ = graspSphere(merge(base, radius=o.radius)) if o.kind == "sphere" else graspCylinder(merge(base,
        axis=o.axis, radius=o.radius, half=o.half)) if o.kind == "cylinder" else graspSlab(merge(base, normal=o.normal,
        axis=o.axis, size=o.size))
    return freeze_data(Obj(shape=freezeHandShape(b.shape), object=object_, gaps=freeze_data(list(b.gaps)),
        grip=freeze_data(Obj(along=freeze_data([*b.grip.along]), palm=freeze_data([*b.grip.palm])))))

# ── Seeds ────────────────────────────────────────────────────────────────────
def deg(thumb, fingers=undefined, arch=undefined):
    q = createHandJoints()
    for i, v in pairs(thumb):
        q[i] = v * DEG
    for f, item in pairs(fingers):
        mcp, pip, dip, abd = take(item, 4)
        if abd is undefined:
            abd = 0
        J = 4 + f * 4
        q[J] = mcp * DEG
        q[J + 1] = abd * DEG
        q[J + 2] = pip * DEG
        q[J + 3] = dip * DEG
    q[20] = arch * DEG
    return q
# Fingers that take no part in a short grip fold loosely beside it.
FOLDED = deg([0, 0, 0, 0], [[58, 76, 46], [62, 80, 48], [66, 80, 48], [68, 76, 46]], 0)

ALL = freeze_data([1, 2, 3, 4])

# Slides the packed round object along -Y until it just touches the palm, plus the standoff.
def seatOnPalm():
    lo = -0.2
    hi = 0
    ball = js_at(OBJ, 0) == SPHERE
    reach = 0 if ball else min(OBJ[14], NUM[EXTENT])
    for n in range(40):
        y = (lo + hi) / 2
        g = math.inf
        for k in range(-4, 4 + 1):
            if ball and k != 0:
                continue
            s = div(k, 4) * reach
            POINT[0] = OBJ[1] + OBJ[4] * s
            POINT[1] = y + OBJ[5] * s
            POINT[2] = OBJ[3] + OBJ[6] * s
            palmDistanceTo(F.form, Q, POINT, 0, ONE)
            if ONE[0] < g:
                g = ONE[0]
        if g - OBJ[13] > GRASP_CLEARANCE:
            lo = y
        else:
            hi = y
    OBJ[2] = lo - NUM[STANDOFF]

# Closes the packed object from the posture in `Q` and writes the result.
def wrapObject(out, opts, contact):
    digits = opts.digits or ALL
    rest = opts.rest if truthy(opts.rest) else None
    seed = opts.seed or None
    reach = opts.reach or None
    mask = 0
    for i in range(len(digits)):
        mask = i32(mask | 1 << (digits[i] & 31) & 0xFFFFFFFF)
    if seed:
        copyHandJoints(Q, seed)
    if truthy(rest):
        for d in range(1, 5):
            if i32(mask & (1 << (d & 31) & 0xFFFFFFFF)):
                continue
            J = d * 4
            for k in range(4):
                HELD[k] = Q[J + k]
                Q[J + k] = rest[J + k]
            solveDigitFrame(Q, d, F)
            objectGapTo(F, d, 0)
            # A resting finger that would cut into the object closes on it with the others.
            if F.gap[0] < 0:
                mask = i32(mask | 1 << (d & 31) & 0xFFFFFFFF)
                for k in range(4):
                    Q[J + k] = HELD[k]
    NUM[REACH] = js_at(reach, 0) if truthy(reach) else 88 * DEG
    NUM[REACH + 1] = js_at(reach, 1) if truthy(reach) else 104 * DEG
    NUM[REACH + 2] = js_at(reach, 2) if truthy(reach) else 60 * DEG
    START.set(Q)
    SEED.set(Q)
    solveHandFrame(Q, F)
    closeFingers(mask)
    separate(mask)
    if opts.thumb != "rest":
        NUM[STIFF] = 3
        search(WRAP_COST, useThumb(0))
    for i in range(3):
        POINT[i] = js_at(contact, i) if truthy(contact) else OBJ[1 + i]
    return finish(out, POINT, opts)

def seedFingers(thumb, curl, arch):
    fill(Q, 0)
    for i in range(4):
        Q[i] = thumb[i] * DEG
    for d in range(1, 5):
        Q[d * 4] = -6 * DEG
        Q[d * 4 + 2] = curl[0] * DEG
        Q[d * 4 + 3] = curl[0] * 0.5 * DEG
    Q[20] = arch[0] * DEG

_thumb = Float64Array(4)
_curl = Float64Array(1)
_arch = Float64Array(1)

def isAnchor(t):
    return bool(t and t.node and truthy(t.y) and truthy(t.z))

def fitGraspInto(out, target, opts=undefined):
    """Wraps the fingers, and optionally the thumb, onto an object.

    `target` is a grasp object placed in the grip frame, or a contract frame of kind `grips`
    or `handle` from `anchorsOf(object)`: its radius, length and `handPose` then choose the grip,
    and `placeGrasp` puts the hand on it.

    `digits` lists the fingers that close (1 index ... 4 little); the others keep `rest`.
    `curl` is the PIP angle in degrees the fingers start from. `thumb` is `'wrap'` or `'rest'`.
    Returns `{ shape, object, gaps, grip }`, where `shape.contact` is the object centre unless
    `contact` says otherwise.
    """
    if opts is undefined:
        opts = NONE
    if isAnchor(target):
        fit = fitTagged(target, opts)
        if not fit:
            return fitAnchorInto(out, target, opts)
        copyHandShape(out.shape, fit.shape)
        out.gaps.set(fit.gaps)
        out.object.kind = fit.object.kind
        for k in OBJECT_VECTORS:
            for i in range(3):
                out.object[k][i] = default(get(js_at(fit.object, k), i), 0)
        out.object.radius = default(fit.object.radius, 0)
        out.object.half = default(fit.object.half, 0)
        for i in range(3):
            out.grip.along[i] = fit.grip.along[i]
            out.grip.palm[i] = fit.grip.palm[i]
        return out
    begin(opts)
    packObject(target)
    t = opts.thumbSeed
    _thumb[0] = js_at(t, 0) if truthy(t) else 30
    _thumb[1] = js_at(t, 1) if truthy(t) else 30
    _thumb[2] = js_at(t, 2) if truthy(t) else 12
    _thumb[3] = js_at(t, 3) if truthy(t) else 24
    _curl[0] = default(opts.curl, 14)
    _arch[0] = default(opts.arch, 10)
    seedFingers(_thumb, _curl, _arch)
    return wrapObject(out, opts, opts.contact)

def fitCylinderGraspInto(out, opts):
    """Cylindrical grasp. The bar crosses the palm `tilt` degrees off the knuckle line, `seat`
    metres from the wrist, its middle `across` metres toward the thumb. Thin bars sit in the
    palm; wide ones are held `standoff` metres clear of it on curled fingers. Both default to
    the natural value for the radius.
    """
    begin(opts)
    r = div(positive("radius", opts.radius), NUM[SCALE])
    u = max(0, min(1, (r - 0.014) / 0.022))
    tilt = default(opts.tilt, 10) * DEG
    OBJ[0] = CYLINDER
    OBJ[1] = opts.across if truthy(opts.across) else 0
    OBJ[3] = default(opts.seat, 0.0730 + 0.0035 * u)
    OBJ[4] = math.cos(tilt)
    OBJ[5] = 0
    OBJ[6] = math.sin(tilt)
    OBJ[13] = r
    OBJ[14] = div(positive("half", default(opts.half, 0.2)), NUM[SCALE])
    NUM[EXTENT] = 0.024
    NUM[STANDOFF] = default(opts.standoff, 0.011 * u)
    _thumb[0] = 36 - 20 * u
    _thumb[1] = 28 + 12 * u
    _thumb[2] = 22 - 16 * u
    _thumb[3] = 36 - 16 * u
    _curl[0] = default(opts.curl, 14 + 26 * u)
    _arch[0] = default(opts.arch, 10)
    t = opts.thumbSeed
    if truthy(t):
        for i in range(4):
            _thumb[i] = t[i]
    seedFingers(_thumb, _curl, _arch)
    seatOnPalm()
    return wrapObject(out, opts, opts.contact)

# Narrow shafts can slip under the thumb web. Move the shaft toward the
# finger pads and refit the whole chain rather than forcing the thumb shut.
WRAP_SEATS = freeze_data([0.080, 0.084, 0.077, 0.087, 0.073, 0.089])

# Both callers supply a private options record.
def fitWrapInto(out, opts):
    scale = opts.scale or get(opts.figure, "scale") or 1
    if not nil(opts.seat) or opts.thumb == "rest" or opts.radius / scale > 0.018:
        return fitCylinderGraspInto(out, opts)
    best = math.inf
    seat = 0
    for i in range(len(WRAP_SEATS)):
        opts.seat = WRAP_SEATS[i]
        fitCylinderGraspInto(out, opts)
        error = abs(out.gaps[0] - GRASP_CLEARANCE)
        digits = opts.digits or ALL
        for j in range(len(digits)):
            error = max(error, abs(js_at(out.gaps, digits[j]) - GRASP_CLEARANCE))
        if error < 0.0008:
            return out
        if error < best:
            best = error
            seat = WRAP_SEATS[i]
    opts.seat = seat
    return fitCylinderGraspInto(out, opts)

def fitWrapGrasp(radius, opts=undefined):
    """Power grip across the palm. Sizes are in stage metres."""
    if opts is undefined:
        opts = NONE
    return freezeFit(fitWrapInto(RESULT, merge(Obj(tilt=0), opts, radius=radius)))

def fitSphereGraspInto(out, opts):
    """Spherical grasp: fingers fan over a ball seated against the palm, thumb opposing."""
    begin(opts)
    r = div(positive("radius", opts.radius), NUM[SCALE])
    fan = max(0, min(1, (r - 0.018) / 0.022))
    curl = 24 + 14 * fan
    OBJ[0] = SPHERE
    OBJ[1] = 0.002
    OBJ[3] = default(opts.seat, 0.079)
    OBJ[13] = r
    OBJ[4] = 1
    OBJ[5] = 0
    OBJ[6] = 0
    NUM[STANDOFF] = 0.006 + 0.004 * fan
    _thumb[0] = 26 - 18 * fan
    _thumb[1] = 38
    _thumb[2] = 4
    _thumb[3] = 20
    _curl[0] = curl
    _arch[0] = default(opts.arch, 18)
    seedFingers(_thumb, _curl, _arch)
    for d in range(1, 5):
        Q[d * 4 + 3] = 12 * DEG
    Q[5] = 7 * fan * DEG
    Q[13] = 6 * fan * DEG
    Q[17] = 11 * fan * DEG
    seatOnPalm()
    return wrapObject(out, opts, opts.contact)

# Closed and open ends of each pinch, interpolated by object thickness.
PINCH = freeze_data(Obj(precision=Obj(id=0, span=0.055, closed=deg([33, 34, 0, 6], [[37, 44, 28, 1], [33, 40, 24], [27,
    36, 22], [24, 32, 20]], 10), open=deg([4, 44, -2, 4], [[24, 26, 14, 1], [22, 24, 14], [18, 22, 14], [16, 20, 12]],
    8)), chuck=Obj(id=1, span=0.060, closed=deg([36, 34, 0, 6], [[40, 42, 26, 0], [42, 42, 26, -1], [36, 42, 26], [32,
    38, 24]], 14), open=deg([6, 46, -2, 4], [[28, 26, 14, 1], [30, 26, 14, 0], [27, 28, 16], [25, 26, 16]], 10)),
    book=Obj(id=2, span=0.050, closed=deg([32, 40, 2, 14], [[46, 18, 10], [47, 18, 10], [46, 19, 10], [42, 20, 10]], 6),
    open=deg([10, 46, 0, 6], [[30, 14, 8], [31, 14, 8], [30, 15, 8], [27, 16, 8]], 6)), lateral=Obj(id=3, span=0.030,
    closed=deg([14, 6, 8, 14], [[45, 62, 38], [54, 68, 42], [56, 70, 44], [58, 66, 42]], 12), open=deg([2, 14, 4, 4],
    [[45, 62, 38], [54, 68, 42], [56, 70, 44], [58, 66, 42]], 12))))
PRECISION = 0
BOOK = 2
LATERAL = 3

# Contact point `AT` and outward normal `N` of the finger side of the pinch.
def opposite():
    if pinchStyle == LATERAL:
        # Radial side of the index, on the middle phalanx toward the DIP joint.
        D = F.dirs
        P = F.pads
        J = F.points
        w = F.form.width
        r = w[5] + (w[6] - w[5]) * 0.6
        sx = P[13] * D[14] - P[14] * D[13]
        sy = P[14] * D[12] - P[12] * D[14]
        sz = P[12] * D[13] - P[13] * D[12]
        x = sx * 0.94 + P[12] * 0.34
        y = sy * 0.94 + P[13] * 0.34
        z = sz * 0.94 + P[14] * 0.34
        if x < 0:
            x = -x
            y = -y
            z = -z
        l_2 = math.sqrt(x * x + y * y + z * z)
        N[0] = div(x, l_2)
        N[1] = div(y, l_2)
        N[2] = div(z, l_2)
        for i in range(3):
            AT[i] = J[15 + i] + (J[18 + i] - J[15 + i]) * 0.6 + N[i] * r
        return
    fingertipPadTo(F, 1, AT)
    for i in range(3):
        N[i] = F.pads[15 + i]
    if pinchStyle != PRECISION:
        fingertipPadTo(F, 2, PAD2)
        for i in range(3):
            AT[i] = (AT[i] + PAD2[i]) / 2
            N[i] += F.pads[24 + i]
    l = math.sqrt(N[0] * N[0] + N[1] * N[1] + N[2] * N[2])
    for i in range(3):
        N[i] = div(N[i], l)

# The slab between the pads, pushed off the finger side until no phalanx cuts into it.
def slabNow():
    opposite()
    D = F.dirs
    k = D[15] * N[0] + D[16] * N[1] + D[17] * N[2]
    x = D[15] - k * N[0]
    y = D[16] - k * N[1]
    z = D[17] - k * N[2]
    l = math.sqrt(x * x + y * y + z * z)
    OBJ[0] = SLAB
    OBJ[4] = div(x, l)
    OBJ[5] = div(y, l)
    OBJ[6] = div(z, l)
    OBJ[10] = N[0]
    OBJ[11] = N[1]
    OBJ[12] = N[2]
    OBJ[7] = N[1] * OBJ[6] - N[2] * OBJ[5]
    OBJ[8] = N[2] * OBJ[4] - N[0] * OBJ[6]
    OBJ[9] = N[0] * OBJ[5] - N[1] * OBJ[4]
    OBJ[13] = NUM[SIZE_A] / 2
    OBJ[14] = NUM[SIZE_B] / 2
    OBJ[15] = NUM[THICK] / 2
    NUM[LIFT] = GRASP_CLEARANCE
    placeSlab()
    for pass_ in range(3):
        # Flat fingers lie on a book with their whole length, not just the outer segments.
        from_ = 0 if pinchStyle == LATERAL or pinchStyle == BOOK else 1
        objectGapTo(F, 1, from_)
        ONE[0] = F.gap[0]
        if pinchStyle != LATERAL and pinchStyle != PRECISION:
            objectGapTo(F, 2, from_)
            if F.gap[0] < ONE[0]:
                ONE[0] = F.gap[0]
        ONE[0] = GRASP_CLEARANCE - ONE[0]
        if ONE[0] < -0.0005:
            ONE[0] = -0.0005
        NUM[LIFT] += ONE[0]
        placeSlab()

# Centre of the slab at `NUM[LIFT]` off the finger side, moved out along the fingertip.
def placeSlab():
    D = F.dirs
    for i in range(3):
        OBJ[1 + i] = AT[i] + N[i] * (OBJ[15] + NUM[LIFT]) + D[15 + i] * NUM[OFFSET]

def pinchCost(count):
    if pinchStyle != LATERAL:
        coupleFinger(1)
        solveDigitFrame(Q, 1, F)
        if pinchStyle != PRECISION:
            coupleFinger(2)
            solveDigitFrame(Q, 2, F)
    solveDigitFrame(Q, 0, F)
    slabNow()
    fingertipPadTo(F, 0, PAD)
    reach = NUM[THICK] / 2 + GRASP_CLEARANCE
    e = 0
    for i in range(3):
        d = (PAD[i] - OBJ[1 + i] - N[i] * reach + F.dirs[15 + i] * NUM[OFFSET]) * MM
        e += d * d
    f = F.pads[6] * N[0] + F.pads[7] * N[1] + F.pads[8] * N[2]
    objectGapTo(F, 0, 2)
    off = max(0, F.gap[0]) * MM
    e = (e + 10 * (1 + f) if pinchStyle == LATERAL else e * 2 + 24 * (1 + f)) + 3 * off * off
    COST[0] = e
    if pinchStyle != LATERAL and pinchStyle != PRECISION:
        fingertipPadTo(F, 1, AT)
        fingertipPadTo(F, 2, PAD2)
        step = ((AT[0] - PAD2[0]) * N[0] + (AT[1] - PAD2[1]) * N[1] + (AT[2] - PAD2[2]) * N[2]) * MM
        COST[0] += 12 * step * step
        digitGapTo(F, 1, 2)
        addOverlap()
        digitGapTo(F, 2, 3)
        addOverlap()
    addTrespass(0, True, 14)
    addStrain(count, STIFF)

def fitPinchGraspInto(out, opts):
    """Pinch closed to `thickness` metres. `style` is `'precision'` (thumb against index),
    `'chuck'` (thumb against index and middle), `'book'` (thumb against flat fingers) or
    `'lateral'` (thumb on the side of the index, the key grip). The returned slab lies between
    the pads; `size` sets its sides along and across the fingertips and `offset` moves it
    outward along them, so a book or card can be held near its edge.
    """
    global pinchStyle
    begin(opts)
    style = opts.style or "precision"
    P = js_at(PINCH, style)
    if not P:
        raise RangeError(f"fitPinchGrasp: unknown style '{text(style)}'")
    t = div(positive("thickness", opts.thickness), NUM[SCALE])
    if t > P.span + 1e-9:
        raise RangeError(f"fitPinchGrasp: {text(style)} pinch spans at most {text(P.span * NUM[SCALE])} m")
    u = div(t, P.span)
    size = opts.size
    pinchStyle = P.id
    NUM[THICK] = t
    NUM[SIZE_A] = div(js_at(size, 0) if truthy(size) else 0.03, NUM[SCALE])
    NUM[SIZE_B] = div(js_at(size, 1) if truthy(size) else 0.03, NUM[SCALE])
    NUM[OFFSET] = div(opts.offset if truthy(opts.offset) else 0, NUM[SCALE])
    for i in range(HAND_JOINT_COUNT):
        Q[i] = P.closed[i] + (P.open[i] - P.closed[i]) * u
    SEED.set(Q)
    solveHandFrame(Q, F)
    n = 0
    if pinchStyle != LATERAL:
        n = useFinger(n, 1)
        if pinchStyle != PRECISION:
            n = useFinger(n, 2)
    n = useThumb(n)
    NUM[STIFF] = 1.6
    search(PINCH_COST, n)
    if pinchStyle != LATERAL and pinchStyle != PRECISION:
        # Fingers that still hover above the slab settle onto it.
        from_ = 0 if pinchStyle == BOOK else 1
        d = 1
        while d < (5 if pinchStyle == BOOK else 3):
            J = d * 4
            closingGapTo(d, from_, False)
            k = 0
            while k < 40 and F.gap[0] < GRASP_CLEARANCE:
                Q[J] -= 0.5 * DEG
                closingGapTo(d, from_, False)
                k += 1
            NUM[REACH] = Q[J] + 20 * DEG
            closeJoint(d, from_, J, REACH, False)
            d += 1
    if opts.edge:
        for i in range(3):
            POINT[i] = OBJ[1 + i] - OBJ[4 + i] * OBJ[13]
    else:
        for i in range(3):
            POINT[i] = OBJ[1 + i] - F.dirs[15 + i] * NUM[OFFSET]
    return finish(out, POINT, opts)

TRIPOD_SEED = deg([30, 28, 2, 24], [[44, 50, 22], [54, 60, 34], [60, 68, 42], [62, 64, 40]], 18)
UP = Float64Array(3)
SIDE = Float64Array(3)
GRIP = Float64Array(3)

# Target on the pen surface at angle `NUM[EXTRA]` around it, `NUM[BIAS]` up the barrel.
def penSpot():
    c = math.cos(NUM[EXTRA])
    s = math.sin(NUM[EXTRA])
    for i in range(3):
        NORMAL[i] = UP[i] * c + SIDE[i] * s
        TARGET[i] = GRIP[i] + OBJ[4 + i] * NUM[BIAS] + NORMAL[i] * (OBJ[13] + GRASP_CLEARANCE)

def fitTripodGraspInto(out, opts):
    """Dynamic tripod on a pen of the given `radius`: index pad on top, thumb pad at the side,
    middle finger underneath, barrel resting against the web. `object.axis` points from the
    writing tip to the far end.
    """
    begin(opts)
    r = div(positive("radius", opts.radius), NUM[SCALE])
    half = div(default(opts.half, 0.07), NUM[SCALE])
    Q.set(TRIPOD_SEED)
    SEED.set(Q)
    solveHandFrame(Q, F)
    # The barrel runs from under the index pad back over the radial side of the index knuckle.
    fingertipPadTo(F, 1, PAD)
    P = F.points
    D = F.pads
    knuckle = F.form.width[4]
    x = P[12] + knuckle + 0.003 + r * 0.6
    y = P[13] - 0.001
    z = P[14] + 0.006
    for i in range(3):
        GRIP[i] = PAD[i] + D[15 + i] * r
    x -= GRIP[0]
    y -= GRIP[1]
    z -= GRIP[2]
    l = math.sqrt(x * x + y * y + z * z)
    slide = half - div(default(opts.tip, 0.030), NUM[SCALE])
    OBJ[0] = CYLINDER
    OBJ[4] = div(x, l)
    OBJ[5] = div(y, l)
    OBJ[6] = div(z, l)
    OBJ[13] = r
    OBJ[14] = half
    # Pen centre slides along the barrel so the pads hold it `tip` metres from the point.
    for i in range(3):
        OBJ[1 + i] = GRIP[i] + OBJ[4 + i] * slide
    k = D[15] * OBJ[4] + D[16] * OBJ[5] + D[17] * OBJ[6]
    m = 0
    for i in range(3):
        UP[i] = k * OBJ[4 + i] - D[15 + i]
        m += UP[i] * UP[i]
    m = math.sqrt(m)
    for i in range(3):
        UP[i] = div(UP[i], m)
    SIDE[0] = UP[1] * OBJ[6] - UP[2] * OBJ[5]
    SIDE[1] = UP[2] * OBJ[4] - UP[0] * OBJ[6]
    SIDE[2] = UP[0] * OBJ[5] - UP[1] * OBJ[4]
    if SIDE[0] < 0:
        for i in range(3):
            SIDE[i] = -SIDE[i]
    NUM[EXTRA] = 0
    NUM[BIAS] = 0
    NUM[FACING] = 0.6
    NUM[STIFF] = 0.15
    penSpot()
    movePad(1, True, 0)
    # The middle finger carries the barrel on the radial side of its last phalanx.
    NUM[STIFF] = 1.5
    search(TOUCH_COST, useFinger(0, 2))
    for d in range(3, 5):
        J = d * 4
        Q[J] = max(Q[J], Q[8] + (d - 2) * 3 * DEG)
        Q[J + 2] = max(Q[J + 2], Q[10] + 4 * DEG)
        Q[J + 3] = Q[J + 2] * HAND_DIP_COUPLING
        solveDigitFrame(Q, d, F)
    NUM[EXTRA] = 112 * DEG
    NUM[BIAS] = 0.004
    NUM[FACING] = 1.2
    NUM[STIFF] = 0.15
    penSpot()
    movePad(0, True, 14)
    return finish(out, GRIP, opts)

SCISSOR_SEED = deg([14, 18, 8, 20], [[20, 26, 12], [24, 26, 13], [44, 48, 30], [52, 48, 30]], 12)

# Room between index and middle for the cigar, in `ONE[0]`; `PAD` and `PAD2` are the two axes.
def scissorRoom():
    solveDigitFrame(Q, 1, F)
    solveDigitFrame(Q, 2, F)
    P = F.points
    w = F.form.width
    u = NUM[ALONG]
    for i in range(3):
        PAD[i] = P[15 + i] + (P[18 + i] - P[15 + i]) * u
        PAD2[i] = P[27 + i] + (P[30 + i] - P[27 + i]) * u
    x = PAD[0] - PAD2[0]
    y = PAD[1] - PAD2[1]
    z = PAD[2] - PAD2[2]
    ONE[0] = math.sqrt(x * x + y * y + z * z) - (w[5] + (w[6] - w[5]) * u) - (w[9] + (w[10] - w[9]) * u) - 2 * (OBJ[13]
        + GRASP_CLEARANCE + NUM[EXTRA])

# Opens the two fingers just far enough and lays the cylinder between them.
def spreadScissor():
    lo = -6
    hi = 22
    for n in range(40):
        u = (lo + hi) / 2
        # The index gives most of the opening, the middle finger the rest.
        Q[5] = u * 0.7 * DEG
        Q[9] = -u * 0.5 * DEG
        scissorRoom()
        if ONE[0] < 0:
            lo = u
        else:
            hi = u
    scissorRoom()
    if ONE[0] < -1e-6:
        raise RangeError("fitScissorGrasp: radius is too large to hold between two fingers")
    w = F.form.width
    off = w[5] + (w[6] - w[5]) * NUM[ALONG] + OBJ[13] + GRASP_CLEARANCE + NUM[EXTRA] + NUM[BIAS]
    x = PAD2[0] - PAD[0]
    y = PAD2[1] - PAD[1]
    z = PAD2[2] - PAD[2]
    l = math.sqrt(x * x + y * y + z * z)
    c = math.cos(NUM[LEAN])
    s = math.sin(NUM[LEAN])
    x = div(x, l)
    y = div(y, l)
    z = div(z, l)
    OBJ[1] = PAD[0] + x * off
    OBJ[2] = PAD[1] + y * off
    OBJ[3] = PAD[2] + z * off
    for i in range(3):
        N[i] = (F.pads[12 + i] + F.pads[21 + i]) * c + (F.dirs[12 + i] + F.dirs[21 + i]) * s
    k = N[0] * x + N[1] * y + N[2] * z
    N[0] -= k * x
    N[1] -= k * y
    N[2] -= k * z
    m = math.sqrt(N[0] * N[0] + N[1] * N[1] + N[2] * N[2])
    OBJ[4] = div(N[0], m)
    OBJ[5] = div(N[1], m)
    OBJ[6] = div(N[2], m)

def fitScissorGraspInto(out, opts):
    """Scissor hold of a slim cylinder between index and middle finger, as for a cigar. `along`
    places it on the fingers as a share of the middle phalanx, farther out for thicker ones;
    the axis stands off the palm.
    """
    begin(opts)
    r = div(positive("radius", opts.radius), NUM[SCALE])
    OBJ[0] = CYLINDER
    OBJ[13] = r
    OBJ[14] = div(default(opts.half, 0.06), NUM[SCALE])
    NUM[ALONG] = 0.5 + 0.5 * max(0, min(1, (r - 0.006) / 0.007)) if nil(opts.along) else opts.along
    NUM[LEAN] = default(opts.lean, 16) * DEG
    NUM[EXTRA] = 0
    NUM[BIAS] = 0
    Q.set(SCISSOR_SEED)
    spreadScissor()
    for n in range(12):
        objectGapTo(F, 1, 0)
        g1 = F.gap[0]
        objectGapTo(F, 2, 0)
        g2 = F.gap[0]
        if abs(g1 - GRASP_CLEARANCE) + abs(g2 - GRASP_CLEARANCE) < 2e-5:
            break
        NUM[EXTRA] += GRASP_CLEARANCE - (g1 + g2) / 2
        NUM[BIAS] += (g2 - g1) / 2
        spreadScissor()
    for i in range(3):
        POINT[i] = OBJ[1 + i]
    return finish(out, POINT, opts)

# ── Anchors ──────────────────────────────────────────────────────────────────
# Options handed from an anchor to its fitter; one reused record.
VIA = Obj(figure=None, form=None, scale=0.1, radius=0.1, half=0.1, across=0.1, digits=ALL, rest=FOLDED, thickness=0.1,
    style="precision", size=[0.1, 0.1], offset=0.1, edge=False, tip=undefined, thumb="wrap", tilt=undefined,
    wristPitch=0.1, wristYaw=0.1)
FIRST = [freeze_data([1]), freeze_data([1]), freeze_data([1, 2]), freeze_data([1, 2, 3]), ALL]
FINGER_PITCH = 0.0205
HOOK_THUMB = freeze_data([8, 18, 4, 10])

relativeGrip = T.Matrix4()

def gripScale(anchor, figure, override=undefined):
    """Metres of anchor space per metre of the canonical hand. A common stage
    transform cancels out, while scaling the prop alone changes its aperture.
    """
    hand = default(get(figure, "scale"), 1) * default(get(get(figure, "dims"), "handScale"),
        1) if nil(override) else override
    node = anchor.node
    stage = get(get(figure, "root"), "parent")
    if not get(node, "isObject3D"):
        return hand
    node.updateWorldMatrix(True, False)
    if stage:
        if node.parent != stage:
            stage.updateWorldMatrix(True, False)
        relativeGrip.copy(stage.matrixWorld).invert().multiply(node.matrixWorld)
    else:
        relativeGrip.copy(node.matrixWorld)
    size = relativeGrip.getMaxScaleOnAxis()
    if not (size > 0 and is_finite(size)) or abs(div(relativeGrip.determinant(), size ** 3) - 1) > 1e-6:
        raise RangeError("Grip anchors require a uniform positive scale")
    # Remove roundoff from rigid rotations before comparing cached dimensions.
    return div(hand, got if truthy(got := iround(size * 1000000000000.0) / 1e12) else size)

def gripProfile(anchor, scale=undefined):
    """Interpret the action before the dimensions. A button and a pen may be the same width."""
    if scale is undefined:
        scale = 1
    pose = get(anchor, "handPose")
    radius = div(get(anchor, "radius"), scale)
    length = div(undefined if nil(anchor) else js_length(anchor), scale)
    push = get(anchor, "motion") == "push" and anchor.kind != "bar" and pose != "handle_grip"
    if pose == "point" or pose == "type_hover" or push and radius < 0.016:
        return "press"
    if pose == "rest_flat" or pose == "flat_rest" or pose == "palm_open" or push:
        return "palm"
    if pose == "cigar_hold":
        return "scissor"
    if pose == "key_pinch":
        return "lateral"
    if pose == "book_hold":
        return "book"
    if pose == "chuck":
        return "chuck"
    if pose == "pinch":
        return "pinch"
    if pose == "tripod":
        return "tripod"
    if get(anchor, "kind") == "knob":
        return "pinch" if radius < 0.022 else "sphere"
    if get(anchor, "kind") == "ring" or pose == "hook" or get(anchor,
            "role") == "support" and radius < 0.007 and pose == "handle_grip":
        return "hook"
    if pose == "writing_pinch":
        if anchor.role == "operate" and length >= 0.03:
            return "tripod"
        return "chuck" if anchor.role == "support" and length >= 0.03 else "pinch"
    if pose == "cup_cradle" and radius <= 0.012 and length <= 0.055:
        return "loop"
    return "wrap"

def gripFingerCount(anchor, scale, profile):
    if profile == "pinch" or profile == "lateral" or profile == "press":
        return 1
    if profile == "tripod" or profile == "chuck" or profile == "scissor" or profile == "loop":
        return 2
    if profile == "palm":
        return 0
    if profile == "sphere" or profile == "book" or div(anchor.radius, scale) > 0.018:
        return 4
    return clamp(math.floor(div(js_length(anchor), scale) / FINGER_PITCH + 0.6), 1, 4)

# Find the leading skin point on a straight index or open hand. The contact
# lies on the surface, not at the centre of an imaginary grasped handle.
def surfaceFit(out, opts, press):
    begin(opts)
    Q.set(HAND_POSES.point.joints if press else HAND_POSES.flat_rest.joints)
    solveHandFrame(Q, F)
    b = F.balls
    lead = -math.inf
    at = 0
    for d in range(5):
        i = (16 * d + F.form["from"][d]) * 4
        while i < 64 * (d + 1):
            extent = (b[i + 2] if press else -b[i + 1]) + b[i + 3]
            if extent > lead:
                lead = extent
                at = i
            i += 4
    for i in range(3):
        POINT[i] = b[at + i]
    POINT[2 if press else 1] = (1 if press else -1) * (lead + GRASP_CLEARANCE)
    fill(OBJ, 0)
    OBJ[0] = SLAB
    OBJ[4] = 1
    OBJ[8 if press else 9] = 1
    OBJ[12 if press else 11] = -1 if press else 1
    OBJ[13] = div(opts.radius, NUM[SCALE])
    OBJ[14] = div(opts.half, NUM[SCALE])
    OBJ[15] = 0.005
    for i in range(3):
        OBJ[1 + i] = POINT[i] - OBJ[10 + i] * OBJ[15]
    finish(out, POINT, opts)
    for i in range(3):
        out.grip.along[i] = OBJ[7 + i]
        out.grip.palm[i] = OBJ[10 + i]
    return out

# Chooses the grip an anchor asks for. Radius and length are metres in the object.
def fitAnchorInto(out, anchor, opts):
    if not anchor.radius > 0 or not js_length(anchor) > 0:
        raise RangeError("fitGrasp: only `grips` and `handle` anchors can be grasped")
    v = VIA
    scale = gripScale(anchor, opts.figure, opts.scale)
    profile = gripProfile(anchor, scale)
    v.figure = opts.figure or None
    v.form = opts.form or None
    v.scale = scale
    v.wristPitch = opts.wristPitch or 0
    v.wristYaw = opts.wristYaw or 0
    v.radius = anchor.radius
    v.half = whole(js_length(anchor) / 2) if nil(opts.half) else opts.half
    v.thumb = opts.thumb or "wrap"
    v.tilt = opts.tilt
    v.edge = False
    v.offset = 0
    v.across = 0
    v.digits = ALL
    v.thumbSeed = None
    v.seat = opts.seat
    if profile == "press" or profile == "palm":
        return surfaceFit(out, v, profile == "press")
    if profile == "sphere":
        return fitSphereGraspInto(out, v)
    if profile == "scissor":
        return fitScissorGraspInto(out, v)
    if profile == "loop":
        v.hold = "handle_loop"
        v.handleRadius = anchor.radius
        v.handleLength = js_length(anchor)
        v.across = 0.024
        return fitVesselHoldInto(out, v)
    if profile == "tripod":
        # The pen runs well past the gripped section on both sides.
        v.half = default(opts.half, 0.07)
        v.tip = opts.tip
        return fitTripodGraspInto(out, v)
    if profile == "pinch" or profile == "chuck" or profile == "lateral" or profile == "book":
        book = profile == "book"
        v.style = "precision" if profile == "pinch" else profile
        v.thickness = 2 * anchor.radius
        # A book is entered from its edge; a knob is held at its middle.
        v.size[0] = 0.12 if book else 0.04 if profile == "lateral" else 2 * anchor.radius
        v.size[1] = js_length(anchor)
        v.offset = 0.034 if book else 0
        v.edge = book
        return fitPinchGraspInto(out, v)
    # A short grip takes only as many fingers as it has room for, starting with the index.
    # Around anything wider than a bar all fingers follow, even past the end of the grip.
    n = gripFingerCount(anchor, scale, profile)
    form = opts.form or opts.figure and opts.figure.arms[0].rig.form or HAND_FORM
    v.digits = opts.digits or js_at(FIRST, n)
    v.across = 0
    if js_length(v.digits) < 4:
        for i in irange(js_length(v.digits)):
            v.across += div(form.roots[v.digits[i] * 3], js_length(v.digits))
    if profile == "hook" and not opts.thumb:
        v.thumb = "rest"
        v.thumbSeed = HOOK_THUMB
    # A turning lever crosses the palm diagonally, leaving room for the wrist
    # to descend as the fingers close near the free end.
    v.tilt = (20 if anchor.kind == "lever" and anchor.motion == "turn" else 0) if nil(opts.tilt) else opts.tilt
    return fitWrapInto(out, v)

_pos = T.Vector3()
_qa = T.Quaternion()
_qh = T.Quaternion()
_ma = T.Matrix4()
_mb = T.Matrix4()
_ex = T.Vector3()
_ey = T.Vector3()
_ez = T.Vector3()
_scl = T.Vector3()

def placeGrasp(out, fit, anchor, figure, opts=undefined):
    """Puts a fitted hand on an anchor: writes `pos`, `quat` and `hold` for `pose.hands[hand]` into
    `out`, in the frame of the figure's parent. Call `updateMatrixWorld` on the object first.
    `hand` is 0 (right) or 1 (left); `flip` turns the thumb toward the other end of the grip.
    """
    if opts is undefined:
        opts = NONE
    hand, flip = fields(opts, hand=0, flip=False)
    mirror = 1 if hand == 0 else -1
    turn = -1 if flip else 1
    g = fit.grip
    node = anchor.node
    stage = figure.root.parent
    # Hand basis: along the grip, toward the palm.
    _ey.set(g.along[0] * mirror * turn, g.along[1] * turn, g.along[2] * turn)
    _ez.set(g.palm[0] * mirror, g.palm[1], g.palm[2])
    _ex.crossVectors(_ey, _ez)
    _mb.makeBasis(_ex, _ey, _ez)
    _qh.setFromRotationMatrix(_mb).invert()
    if anchor.kind == "crank":
        # The rotating handle frame's Y runs from hub to knob. The free
        # roller itself runs along Z and the hand can stay above it.
        _ey.fromArray(anchor.z)
        _mb.copy(node.matrixWorld).invert()
        if stage:
            _mb.multiply(stage.matrixWorld)
        _ez.set(0, 1, 0).transformDirection(_mb).projectOnPlane(_ey)
        if _ez.lengthSq() < 1e-8:
            _ez.fromArray(anchor.y)
        _ez.normalize()
        _ma.makeBasis(_ex.crossVectors(_ey, _ez), _ey, _ez)
    elif anchor.kind == "ring":
        _ma.makeBasis(_ex.fromArray(anchor.y).negate(), _ey.fromArray(anchor.x), _ez.fromArray(anchor.z))
    else:
        _ma.makeBasis(_ex.fromArray(anchor.x), _ey.fromArray(anchor.y), _ez.fromArray(anchor.z))
    _ma.setPosition(anchor.origin[0], anchor.origin[1], anchor.origin[2])
    _ma.premultiply(node.matrixWorld)
    if stage:
        _ma.premultiply(_mb.copy(stage.matrixWorld).invert())
    _ma.decompose(_pos, _qa, _scl)
    _qa.multiply(_qh)
    p = out.pos if truthy(out.pos) else set_item(out, "pos", [0.1, 0.1, 0.1])
    q = out.quat if truthy(out.quat) else set_item(out, "quat", [0.1, 0.1, 0.1, 0.1])
    p[0] = _pos.x
    p[1] = _pos.y
    p[2] = _pos.z
    q[0] = _qa.x
    q[1] = _qa.y
    q[2] = _qa.z
    q[3] = _qa.w
    out.hold = 1
    out.shape = fit.shape
    return out

# ── Frozen results ───────────────────────────────────────────────────────────
RESULT = createGraspBuffer()

OBJECT_VECTORS = freeze_data(["center", "axis", "normal", "across", "size"])
FAMILY_TYPE = freeze_data(Obj(book=22, lateral=16, scissor=23, tripod=20, hook=15, pinch=24, chuck=8, sphere=11))

def hasGraspType(a, opts):
    return not nil(a.graspType) or not nil(opts.graspType) or a.gripShape or opts.gripShape or a.task or opts.task
# One solution per immutable contract and wearer. Mutable vector options are
# compared by value so editing a caller-owned array cannot reuse a stale fit.
taggedFits = Map()

def sameOptions(prev, opts):
    for key in keys(prev):
        if not has_own(opts, key):
            return False
    for key in keys(opts):
        a = js_at(prev, key)
        b = js_at(opts, key)
        if same(a, b):
            continue
        if not isinstance(a, list) or len(a) != (undefined if nil(b) else len(b)):
            return False
        for i in range(len(a)):
            if js_at(a, i) != js_at(b, i):
                return False
    return True

def fitTagged(anchor, opts):
    tagged = hasGraspType(anchor, opts)
    if not tagged and anchor.kind != "knob":
        return None
    scale = gripScale(anchor, opts.figure, opts.scale)
    # Near the pinch-to-sphere boundary, seat the knob and little finger
    # together. Keep explicit joint and seating preferences on the fast fitter.
    if not tagged and (gripProfile(anchor, scale) != "sphere" or opts.digits or not nil(opts.seat) or opts.thumb):
        return None
    wearer = default(opts.figure, NONE)
    fits = taggedFits.get(anchor)
    prev = undefined if nil(fits) else fits.get(wearer)
    if prev and prev.scale == scale and sameOptions(prev.opts, opts):
        return prev.fit
    fit = _grasp_fit.fitGraspType((anchor.graspType if nil(opts.graspType) else opts.graspType) if tagged
        else FAMILY_TYPE.sphere, merge(anchor, opts, scale=scale))
    if js_frozen(anchor):
        saved = merge(opts)
        for key in keys(saved):
            value = js_at(saved, key)
            if isinstance(value, list) or is_view(value):
                saved[key] = list(value)
        cache = Map() if nil(fits) else fits
        if not fits:
            taggedFits.set(anchor, cache)
        cache.set(wearer, Obj(scale=scale, opts=saved, fit=fit))
    return fit

def fitGrasp(target, opts=undefined):
    """A declared shape or type requests a full plan-time solve. Standard
    contracts keep their specialized fast fits and report the corresponding type.
    """
    if opts is undefined:
        opts = NONE
    if not isAnchor(target):
        return freezeFit(fitGraspInto(RESULT, target, opts))
    tagged = fitTagged(target, opts)
    if tagged:
        return tagged
    fit = freezeFit(fitAnchorInto(RESULT, target, opts))
    family = gripProfile(target, VIA.scale)
    profile = graspType(FAMILY_TYPE[family]) if js_at(FAMILY_TYPE, family) else selectGrasp(Obj(radius=target.radius,
        scale=VIA.scale)) if family == "wrap" else None
    return freeze_data(merge(fit, profile=profile))

def fitCylinderGrasp(opts):
    """Frozen result of `fitCylinderGraspInto`."""
    return freezeFit(fitCylinderGraspInto(RESULT, opts))

def fitSphereGrasp(opts):
    """Frozen result of `fitSphereGraspInto`."""
    return freezeFit(fitSphereGraspInto(RESULT, opts))

def fitPinchGrasp(opts):
    """Frozen result of `fitPinchGraspInto`."""
    return freezeFit(fitPinchGraspInto(RESULT, opts))

def fitTripodGrasp(opts):
    """Frozen result of `fitTripodGraspInto`."""
    return freezeFit(fitTripodGraspInto(RESULT, opts))

def fitScissorGrasp(opts):
    """Frozen result of `fitScissorGraspInto`."""
    return freezeFit(fitScissorGraspInto(RESULT, opts))

# ── Multi-Hold Vessel Grips & Saucer Cradle ─────────────────────────────────
# Supported realistic vessel holds for glasses, cups, mugs and tea glasses.
VESSEL_HOLDS = freeze_data(["pinch_rim", "wrap_body", "handle_loop", "base_cupped", "saucer_two_hand", "stem_pinch"])

# Soft relaxed ring & little fingers for upper-rim and stem pinches (clear of hot vessel wall).
PINCH_RIM_FREE = deg([0, 0, 0, 0], [[28, 36, 20], [32, 40, 22], [18, 28, 16, -2], [12, 22, 12, -4]], 8)
# Curled ring & little fingers tucked cleanly under an ear-style mug handle.
HANDLE_UNDER_REST = deg([0, 0, 0, 0], [[52, 74, 46], [58, 80, 48], [62, 78, 46, -2], [66, 74, 44, -4]], 10)

def rejectDir(v, n):
    k = v[0] * n[0] + v[1] * n[1] + v[2] * n[2]
    return unit([v[0] - k * n[0], v[1] - k * n[1], v[2] - k * n[2]])

def unbendFreeClear(digit, minGap):
    J = digit * 4
    for n in range(36):
        solveDigitFrame(Q, digit, F)
        objectGapTo(F, digit, 0)
        if F.gap[0] >= minGap:
            return
        Q[J] = max(ROM_MIN[J], Q[J] - 2 * DEG)
        Q[J + 2] = max(4 * DEG, Q[J + 2] - 1.5 * DEG)
        Q[J + 3] = Q[J + 2] * HAND_DIP_COUPLING
    solveDigitFrame(Q, digit, F)

def fitVesselHoldInto(out, opts=undefined):
    """Fits a realistic drinking-vessel hold in the canonical grip frame with zero finger-through-vessel
    clipping (`<= 1.0 mm` penetration).

    Supported `hold` values:
    - `'pinch_rim'`        thumb + index + middle near the upper rim/wall, ring & little softly free
    - `'wrap_body'`        full five-digit cylindrical wrap around the vessel body
    - `'handle_loop'`      index + middle hook the ear handle, thumb braces atop the upper arch,
                           ring & little curl below the loop clear of the mug wall
    - `'base_cupped'`      cupped palm & lower fingers cradling the lower body/base at a warm slant
    - `'stem_pinch'`       thumb + index + middle pinching a slim wine-glass stem
    - `'saucer_two_hand'`  drinking-hand hold (`'handle_loop'` if `hasHandle` else `'pinch_rim'`)
                           paired with a second-hand saucer cradle
    """
    if opts is undefined:
        opts = NONE
    hold = opts.hold or "wrap_body"
    if not includes(VESSEL_HOLDS, hold):
        raise RangeError(f"fitVesselHold: unknown hold \"{text(hold)}\" (expected {join(VESSEL_HOLDS, ", ")})")
    effective = ("handle_loop" if opts.hasHandle else "pinch_rim") if hold == "saucer_two_hand" else hold
    radius = positive("radius", default(opts.radius, 0.036))
    rimRadius = positive("rimRadius", opts.rimRadius) if opts.rimRadius else radius
    half = default(opts.half, 0.055)

    if effective == "pinch_rim":
        u = clamp((rimRadius - 0.018) / 0.024, 0, 1)
        fitCylinderGraspInto(out, merge(opts, radius=rimRadius, half=min(half, 0.045), tilt=default(opts.tilt, 8),
            seat=default(opts.seat, 0.080 + 0.004 * u), standoff=default(opts.standoff, 0.015 + 0.008 * u), digits=[1,
            2], rest=PINCH_RIM_FREE, arch=default(opts.arch, 10), thumbSeed=default(opts.thumbSeed, [28 - 14 * u,
            36 + 10 * u, 10 - 8 * u, 24 - 8 * u])))
        # Ensure free ring & little fingers never clip the hot outer wall.
        begin(opts)
        copyHandJoints(Q, out.shape.joints)
        solveHandFrame(Q, F)
        unbendFreeClear(3, 0.0035)
        unbendFreeClear(4, 0.0045)
        finish(out, out.shape.contact, opts)
    elif effective == "handle_loop":
        handleR = positive("handleRadius", default(opts.handleRadius, 0.0072))
        handleHalf = positive("handleLength", default(opts.handleLength, 0.054)) * 0.5
        fitCylinderGraspInto(out, merge(opts, radius=handleR, half=handleHalf, tilt=default(opts.tilt, 6),
            seat=default(opts.seat, 0.078), standoff=default(opts.standoff, 0.004), digits=[1, 2],
            rest=HANDLE_UNDER_REST, arch=default(opts.arch, 10), 
# Thumb braces firmly on top of the upper handle arch (+axis) to counter pitch torque.
thumbSeed=default(opts.thumbSeed, [18, 12, 8, 26])))
        # Keep resting ring & little fingers cleanly outside the adjacent mug body cylinder if offset is given.
        if opts.bodyRadius and opts.handleOffset:
            begin(opts)
            sc = NUM[SCALE]
            bR = div(opts.bodyRadius, sc)
            off = div(max(opts.handleOffset, opts.bodyRadius + handleR + 0.022), sc)
            ax = [OBJ[4], OBJ[5], OBJ[6]]
            c0 = [OBJ[1], OBJ[2], OBJ[3]]
            # Mug wall sits toward the fingertips (+Z / -Y) past the handle loop.
            toBody = rejectDir([0, -0.35, 0.94], ax)
            bodyCyl = graspCylinder(Obj(center=[c0[0] + toBody[0] * off, c0[1] + toBody[1] * off,
                c0[2] + toBody[2] * off], axis=ax, radius=bR, half=div(half, sc)))
            copyHandJoints(Q, out.shape.joints)
            solveHandFrame(Q, F)
            packObject(bodyCyl)
            for d in range(3, 5):
                J = d * 4
                for n in range(30):
                    solveDigitFrame(Q, d, F)
                    objectGapTo(F, d, 0)
                    if F.gap[0] >= GRASP_CLEARANCE:
                        break
                    Q[J] = max(ROM_MIN[J], Q[J] - 1.5 * DEG)
                    Q[J + 2] = max(12 * DEG, Q[J + 2] - 1.5 * DEG)
                    Q[J + 3] = Q[J + 2] * HAND_DIP_COUPLING
            # Restore handle cylinder as the reported object and finish.
            OBJ[0] = CYLINDER
            OBJ[1] = c0[0]
            OBJ[2] = c0[1]
            OBJ[3] = c0[2]
            OBJ[4] = ax[0]
            OBJ[5] = ax[1]
            OBJ[6] = ax[2]
            OBJ[13] = div(handleR, sc)
            OBJ[14] = div(handleHalf, sc)
            finish(out, out.shape.contact, opts)
    elif effective == "base_cupped":
        u = clamp((radius - 0.016) / 0.024, 0, 1)
        fitCylinderGraspInto(out, merge(opts, radius=radius, half=min(half, 0.048), tilt=default(opts.tilt, 22),
            seat=default(opts.seat, 0.075 + 0.004 * u), standoff=default(opts.standoff, 0.008 + 0.007 * u), digits=ALL,
            arch=default(opts.arch, 18), curl=default(opts.curl, 20 + 20 * u), thumbSeed=default(opts.thumbSeed,
            [28 - 14 * u, 36 + 10 * u, 14 - 8 * u, 28 - 10 * u])))
    elif effective == "stem_pinch":
        stemR = positive("stemRadius", default(opts.stemRadius, 0.0055))
        fitCylinderGraspInto(out, merge(opts, radius=stemR, half=0.04, tilt=default(opts.tilt, 6),
            seat=default(opts.seat, 0.084), standoff=default(opts.standoff, 0.022), digits=[1, 2], rest=PINCH_RIM_FREE,
            arch=default(opts.arch, 10), thumbSeed=default(opts.thumbSeed, [32, 24, 10, 20])))
        begin(opts)
        copyHandJoints(Q, out.shape.joints)
        solveHandFrame(Q, F)
        unbendFreeClear(3, 0.004)
        unbendFreeClear(4, 0.005)
        finish(out, out.shape.contact, opts)
    else:
        # 'wrap_body': full five-digit cylindrical wrap around mid-body.
        fitCylinderGraspInto(out, merge(opts, radius=radius, half=half, tilt=default(opts.tilt, 9), digits=ALL,
            arch=default(opts.arch, 12)))

    out.hold = hold
    out.effectiveHold = effective
    return out

def fitVesselHold(opts=undefined):
    """Frozen result of `fitVesselHoldInto`, including canonical `vesselAxis` (+Y) and `toPalm` (radial)."""
    if opts is undefined:
        opts = NONE
    b = fitVesselHoldInto(RESULT, opts)
    frozen = freezeFit(b)
    return freeze_data(merge(frozen, hold=b.hold, effectiveHold=b.effectiveHold, vesselAxis=frozen.grip.along,
        toPalm=frozen.grip.palm))

# ── Saucer Cradle Fitter (for genuine second-hand saucer support) ───────────
_scP = T.Vector3()
_scUp = T.Vector3()
_scOut = T.Vector3()
_scC = T.Vector3()
_scGoal = T.Vector3()
_scContact = T.Vector3()
_scPad = Float64Array(3)

def saucerProfileY(rad, rOuter, rWell, hWell, hRim, upper):
    if rad > rOuter:
        return -math.inf if upper else math.inf
    if rad <= rWell:
        return hWell if upper else 0
    u = clamp((rad - rWell) / max(1e-6, rOuter - rWell), 0, 1)
    if upper:
        return lerp(hWell, hRim + 0.0012, u)
    return lerp(0, hRim, u * u * (3 - 2 * u))

def fitSaucerCradle(opts=undefined):
    """Fits a palm-up saucer cradle: four gently curved fingers supporting the saucer underside and
    the thumb resting cleanly on top of the rim edge (`<= 1.0 mm` penetration).
    """
    if opts is undefined:
        opts = NONE
    begin(opts)
    scale = NUM[SCALE]
    rOuter = positive("radius", default(opts.radius, 0.056))
    rWell = default(opts.wellRadius, rOuter * 0.45)
    hWell = default(opts.wellHeight, 0.0045)
    hRim = default(opts.rimHeight, 0.0135)
    holdR = default(opts.holdRadius, rOuter * 0.875)

    joints = createHandJoints()
    for f, q in enumerate([[13, 3, 20, 10], [11, 0, 22, 12], [15, -3, 24, 12], [22, -7, 26, 12]]):
        for k in range(4):
            joints[4 + 4 * f + k] = q[k] * DEG
    for k, v in enumerate([14, 34, 4, 8]):
        joints[k] = v * DEG
    solveHandFrame(joints, F)
    B = F.balls
    form = F.form

    lean = 0.2
    _scUp.set(0, -math.cos(lean), -math.sin(lean)).normalize()
    _scOut.set(0.12, 0, 1).addScaledVector(_scUp, -(0.12 * _scUp.x + _scUp.z)).normalize()
    _scC.set(0.004, 0, 0.128)

    def under(digit, *_):
        gap = math.inf
        i = (digit * 16 + form["from"][digit]) * 4
        while i < (digit + 1) * 64:
            _scP.set(B[i] - _scC.x, B[i + 1] - _scC.y, B[i + 2] - _scC.z)
            h = _scP.dot(_scUp)
            rad = math.sqrt(max(0, _scP.lengthSq() - h * h)) * scale
            low = saucerProfileY(rad, rOuter, rWell, hWell, hRim, False)
            if low < 1:
                gap = min(gap, low - h * scale - B[i + 3] * scale)
            i += 4
        return gap

    _scC.addScaledVector(_scUp, 0.06)
    for k in range(14):
        least = min(under(1), under(2), under(3), under(4))
        if not is_finite(least):
            break
        _scC.addScaledVector(_scUp, div(-(least - 0.0003), scale))
    for d in range(1, 5):
        lo = joints[4 * d]
        hi = min(ROM_MAX[4 * d], lo + 24 * DEG)
        for k in range(20):
            joints[4 * d] = (lo + hi) * 0.5
            solveHandFrame(joints, F)
            if under(d) > 0.0003:
                lo = joints[4 * d]
            else:
                hi = joints[4 * d]
        joints[4 * d] = lo

    def over(*_):
        solveHandFrame(joints, F)
        gap = math.inf
        i = form["from"][0] * 4
        while i < 64:
            _scP.set(B[i] - _scC.x, B[i + 1] - _scC.y, B[i + 2] - _scC.z)
            h = _scP.dot(_scUp) * scale
            rad = math.sqrt(max(0, _scP.lengthSq() - div(h, scale) ** 2)) * scale
            rBall = B[i + 3] * scale
            top = saucerProfileY(rad, rOuter, rWell, hWell, hRim, True)
            low = saucerProfileY(rad, rOuter, rWell, hWell, hRim, False)
            if low < 1 and h > (top + low) * 0.5:
                gap = min(gap, h - rBall - top)
            elif low < 1:
                gap = min(gap, -rBall - (h - low))
            i += 4
        return gap

    rThumb = rOuter * 0.84
    topThumb = saucerProfileY(rThumb, rOuter, rWell, hWell, hRim, True)
    _scGoal.copy(_scC).addScaledVector(_scOut, div(-rThumb, scale)).addScaledVector(_scUp, div(topThumb + 0.0004,
        scale)).add(_scP.set(0.012, 0, 0))

    def miss(*_):
        g = over()
        fingertipPadTo(F, 0, _scPad)
        return _scP.set(_scPad[0], _scPad[1], _scPad[2]).distanceTo(_scGoal) + 6 * max(0,
            0.00025 - g) + 0.004 * (joints[2] * joints[2] + joints[3] * joints[3])
    best = miss()
    step = 12 * DEG
    while step > 0.05 * DEG:
        for round in range(6):
            for k in range(4):
                for delta in [step, -step]:
                    was = joints[k]
                    joints[k] = clamp(was + delta, ROM_MIN[k], ROM_MAX[k])
                    now = miss()
                    if now < best:
                        best = now
                    else:
                        joints[k] = was
        step *= 0.6
    solveHandFrame(joints, F)
    gaps = freeze_data([over(), under(1), under(2), under(3), under(4)])
    _scContact.copy(_scC).addScaledVector(_scOut, div(-holdR, scale)).addScaledVector(_scUp, div(hRim - 0.001, scale))
    contact = freeze_data([_scContact.x, _scContact.y, _scContact.z])
    axis = freeze_data([_scUp.x, _scUp.y, _scUp.z])
    toPalm = freeze_data([-_scOut.x, -_scOut.y, -_scOut.z])
    return freeze_data(Obj(shape=handShapeFromJoints(joints, contact), gaps=gaps, axis=axis, toPalm=toPalm,
        center=freeze_data([_scC.x, _scC.y, _scC.z]), grip=freeze_data(Obj(along=axis, palm=toPalm))))

# ── Key Pinch & Forearm Pronation/Supination Lock Turn ──────────────────────
# Seed for lateral key pinch: curled index finger supports the key bow on its radial (-X) face
# while the thumb pad presses squarely on the opposite (+X) face, keeping the blade coaxial with +Z.
KEY_PINCH_SEED = deg([16, 4, 8, 12], [[44, 60, 36], [54, 68, 42], [58, 70, 44], [60, 66, 42]], 12)

def fitKeyPinchInto(out, opts=undefined):
    """Lateral key-pinch fitter: key bow pinched cleanly between the thumb pad and the radial side of
    the curled index finger (`<= 1.0 mm` penetration), with middle/ring/little curled into the palm.

    The key bow plane is aligned parallel to canonical hand `+Z` (`bladeAxis = [0, 0, 1]`,
    `bowNormal = [1, 0, 0]`, `bowUp = [0, 1, 0]`), so turning the key in a lock is driven purely
    by axial forearm pronation/supination roll with minimal wrist flexion or radial/ulnar deviation.
    """
    if opts is undefined:
        opts = NONE
    begin(opts)
    bowThickness = div(positive("bowThickness", default(opts.thickness if nil(opts.bowThickness) else opts.bowThickness,
        0.0028)), NUM[SCALE])
    bowLength = div(positive("bowLength", default(opts.bowLength, 0.026)), NUM[SCALE])
    bowWidth = div(positive("bowWidth", default(opts.bowWidth, 0.022)), NUM[SCALE])
    Q.set(KEY_PINCH_SEED)
    SEED.set(Q)
    solveHandFrame(Q, F)

    # Place the flat key bow slab parallel to the Y-Z plane (normal = +X, axis = +Z along blade,
    # across = +Y along bow width), seated against the radial side of the curled index middle phalanx.
    J = F.points
    w = F.form.width
    rMid = w[5] + (w[6] - w[5]) * 0.55
    iy = J[16] + (J[19] - J[16]) * 0.55
    iz = J[17] + (J[20] - J[17]) * 0.55
    ix = J[15] + (J[18] - J[15]) * 0.55 + rMid + bowThickness * 0.5 + GRASP_CLEARANCE

    OBJ[0] = SLAB
    OBJ[4] = 0  # axis = +Z (blade toward lock)
    OBJ[5] = 0
    OBJ[6] = 1
    OBJ[7] = 0  # across = +Y (bow width)
    OBJ[8] = 1
    OBJ[9] = 0
    OBJ[10] = 1  # normal = +X (radial, index -> thumb)
    OBJ[11] = 0
    OBJ[12] = 0
    OBJ[13] = bowLength * 0.5
    OBJ[14] = bowWidth * 0.5
    OBJ[15] = bowThickness * 0.5
    OBJ[1] = ix
    OBJ[2] = iy
    OBJ[3] = iz + div(opts.offset if truthy(opts.offset) else 0, NUM[SCALE])

    # Push slab radially along +X until every segment of the index (and curled fingers) clears by GRASP_CLEARANCE.
    for pass_ in range(6):
        minG = math.inf
        for d in range(1, 5):
            objectGapTo(F, d, 0)
            if F.gap[0] < minG:
                minG = F.gap[0]
        shift = GRASP_CLEARANCE - minG
        if abs(shift) < 1e-6:
            break
        OBJ[1] += shift

    # Place the thumb pad squarely onto the +X face of the key bow with zero penetration.
    TARGET[0] = OBJ[1] + OBJ[15] + GRASP_CLEARANCE
    TARGET[1] = OBJ[2]
    TARGET[2] = OBJ[3] - 0.002
    NORMAL[0] = 1
    NORMAL[1] = 0
    NORMAL[2] = 0
    NUM[FACING] = 1.4
    NUM[STIFF] = 0.25
    movePad(0, True, 30)

    POINT[0] = OBJ[1]

    POINT[1] = OBJ[2]

    POINT[2] = OBJ[3]
    return finish(out, POINT, opts)

def fitKeyPinch(opts=undefined):
    """Frozen result of `fitKeyPinchInto` with canonical key axes `(bowNormal, bowUp, bladeAxis)`."""
    if opts is undefined:
        opts = NONE
    b = fitKeyPinchInto(RESULT, opts)
    frozen = freezeFit(b)
    return freeze_data(merge(frozen, bowNormal=freeze_data([1, 0, 0]), bowUp=freeze_data([0, 1, 0]),
        bladeAxis=freeze_data([0, 0, 1])))

def createKeyProp(K, parent, opts=undefined):
    """Builds a closed-manifold brass door key prop whose local origin is the bow pinch centre:
    `+Z` runs along the blade toward the tip, `+X` is the bow thickness normal, `+Y` is the bow width.
    """
    if opts is undefined:
        opts = NONE
    bowThickness = default(opts.bowThickness, 0.0028)
    bowLength = default(opts.bowLength, 0.026)
    bowWidth = default(opts.bowWidth, 0.022)
    bladeLength = default(opts.bladeLength, 0.036)
    name = opts.name if truthy(opts.name) else "BrassKey"
    mat = opts.material if truthy(opts.material) else T.MeshStandardMaterial(Obj(color="#B7924A", roughness=0.28,
        metalness=0.85)) if nil(got := get(get(K, "m"), "brass")) else got

    key = K.dynamic(parent, name) if K and callable(get(K, "dynamic")) else T.Group()
    if not key.parent and parent:
        parent.add(key)
    key.name = name
    key.userData.nxDynamic = True
    key.userData.nxNoBake = True

    def addBox(part, x, y, z, w, h, d, *_):
        def fn():
            m = T.Mesh(T.BoxGeometry(w, h, d), mat)
            m.position.set(x, y, z)
            key.add(m)
            return m
        mesh = K.box(key, mat, x, y, z, w, h, d) if K and callable(get(K, "box")) else fn()
        mesh.name = f"{text(name)}.{text(part)}"
        mesh.userData.nxSolid = True
        mesh.userData.nxNoBake = True
        mesh.userData.nxDynamic = True
        return mesh

    # Flat bow plate centred at origin (pinch zone)
    addBox("bow", 0, 0, 0, bowThickness, bowWidth, bowLength)
    # Collar transition from bow to blade
    collarZ = bowLength * 0.5 + 0.0025
    addBox("collar", 0, 0, collarZ, bowThickness * 1.15, 0.0085, 0.005)
    # Flat grooved blade extending straight along +Z
    bladeStart = bowLength * 0.5 + 0.0045
    bladeSpan = max(0.018, bladeLength - bladeStart)
    addBox("blade", 0, 0, bladeStart + bladeSpan * 0.5, bowThickness * 0.82, 0.0064, bladeSpan)
    # Three discrete bitting teeth along -Y edge of blade
    toothSpecs = [[0.34, 0.0026, 0.0044], [0.58, 0.0034, 0.0042], [0.80, 0.0022, 0.0046]]
    for i in range(len(toothSpecs)):
        frac, depth, len_ = take(toothSpecs[i], 3)
        addBox(f"tooth{i}", 0, -(0.0032 + depth * 0.5), bladeStart + bladeSpan * frac, bowThickness * 0.78, depth, len_)

    key.userData.info = freeze_data(Obj(kind="key", bowThickness=bowThickness, bowLength=bowLength, bowWidth=bowWidth,
        bladeLength=bladeLength))
    return key

KEY_SWIVELS = freeze_data([-0.20, -0.05, 0.08, 0.20, 0.34, 0.48, 0.62, 0.78])
_kFwd = T.Vector3()
_kUp = T.Vector3(0, 1, 0)
_kX = T.Vector3()
_kY = T.Vector3()
_kZ = T.Vector3()
_kPos = T.Vector3()
_kPre = T.Vector3()
_kIns = T.Vector3()
_kRest = T.Vector3()
_kQ0 = T.Quaternion()
_kQ1 = T.Quaternion()
_kQKey = T.Quaternion()
_kQHand = T.Quaternion()
_kM = T.Matrix4()
_kV1 = T.Vector3()
_kV2 = T.Vector3()
_kV3 = T.Vector3()
_kArmPosture = Obj()

def keySmooth(u):
    x = clamp(u, 0, 1)
    return x * x * x * (10 + x * (6 * x - 15))

def keyBell(u):
    x = clamp(u, 0, 1)
    s = math.sin(math.pi * x)
    return s * s

def readWristAndTwist(figure, hand, out):
    st = figure.state.hands[hand]
    side = -1 if hand else 1
    _kQ0.copy(figure.root.quaternion).multiply(figure.arms[hand].end.quaternion)
    _kV1.subVectors(st.wrist, st.elbow).normalize()
    _kV2.subVectors(st.elbow, st.shoulder).normalize()
    _kV3.copy(_kV1).applyQuaternion(_kQ1.copy(_kQ0).invert())
    out.flex = math.atan2(_kV3.y, _kV3.z)
    out.dev = math.atan2(-_kV3.x * side, _kV3.z)
    out.elbowDrop = st.shoulder.y - st.elbow.y
    _kX.crossVectors(_kV2, _kV1)
    len_ = _kX.length()
    if len_ > 1e-4:
        _kX.divideScalar(len_)
        _kY.crossVectors(_kV1, _kX)
        _kV3.set(side, 0, 0).applyQuaternion(_kQ0)
        out.twist = math.atan2(_kV3.dot(_kX) * side, -float(_kV3.dot(_kY)))
    else:
        out.twist = 0
    return out

def keyHandBasis(fit, hand):
    mirror = -1 if hand else 1
    # Map key local (+X bowNormal, +Y bowUp, +Z bladeAxis) into hand local frame.
    # For left hand (mirrored X mesh), negate bowNormal X component and preserve right-handed det = +1.
    bx = fit.bowNormal[0] * mirror
    by = fit.bowNormal[1]
    bz = fit.bowNormal[2]
    zx = fit.bladeAxis[0] * mirror
    zy = fit.bladeAxis[1]
    zz = fit.bladeAxis[2]
    kZ = T.Vector3(zx, zy, zz).normalize()
    kX = T.Vector3(bx, by, bz).addScaledVector(kZ, -(bx * kZ.x + by * kZ.y + bz * kZ.z)).normalize()
    # Keep right-handed frame: Y = Z x X.
    kY = T.Vector3().crossVectors(kZ, kX).normalize()
    qKeyInHand = T.Quaternion().setFromRotationMatrix(T.Matrix4().makeBasis(kX, kY, kZ))
    # If left hand mirrored X, flip kX/kY together by 180 deg around kZ only if needed so thumb stays on top at neutral roll.
    qHandInKey = qKeyInHand.clone().invert()
    return Obj(qKeyInHand=qKeyInHand, qHandInKey=qHandInKey)

def keyQuatAtRoll(lockAxis, rollRad, out):
    _kZ.copy(lockAxis).normalize()
    ref = _kUp if abs(_kZ.y) < 0.92 else _kFwd.set(1, 0, 0)
    # Base key orientation: +Z along lockAxis, +X (bow thickness normal -> thumb) up at roll = 0.
    _kX.copy(ref).addScaledVector(_kZ, -ref.dot(_kZ)).normalize()
    _kY.crossVectors(_kZ, _kX).normalize()
    _kM.makeBasis(_kX, _kY, _kZ)
    out.setFromRotationMatrix(_kM)
    if rollRad != 0:
        _kQ1.setFromAxisAngle(_kZ, rollRad)
        out.premultiply(_kQ1)
    return out

def setKeyStageTransform(prop, stage, pos, quat):
    _kM.compose(pos, quat, prop.scale)
    if stage:
        stage.updateWorldMatrix(True, False)
        _kM.premultiply(_mb.copy(stage.matrixWorld))
    if prop.parent:
        prop.parent.updateWorldMatrix(True, False)
        _kM.premultiply(_ma.copy(prop.parent.matrixWorld).invert())
    _kM.decompose(prop.position, prop.quaternion, _scl)
    prop.updateMatrix()
    prop.updateWorldMatrix(False, True)

def planKeyTurn(figure, base, opts=undefined):
    """Plans a deterministic, seek-safe door-key insertion and forearm pronation/supination turn.

    Grounded in real-life lock operation:
    - Pinch-holds the key bow between thumb pad & radial side of curled index (`<= 1.0 mm` penetration)
    - Inserts the blade straight along `lockAxis`
    - Turns `60–90 deg` (default `78 deg`) via axial forearm pronation/supination roll (not wrist snap!)
    - Pauses briefly at peak turn, then either unturns & extracts smoothly (`extract: true`) or pushes
      smoothly forward (`extract: false`)
    """
    if opts is undefined:
        opts = NONE
    if not figure or not base:
        raise RangeError("planKeyTurn: figure and base pose are required")
    hand = default(opts.hand, 0)
    if hand != 0 and hand != 1:
        raise RangeError("planKeyTurn: hand must be 0 or 1")
    s = figure.dims.scale
    side = 1 if hand else -1
    yaw = get(base.root, "yaw") or 0
    sn = math.sin(yaw)
    cs = math.cos(yaw)

    bowThickness = default(get(get(get(opts.key, "userData"), "info"), "bowThickness") if nil(opts.bowThickness)
        else opts.bowThickness, 0.0028)
    bowLength = default(get(get(get(opts.key, "userData"), "info"), "bowLength") if nil(opts.bowLength)
        else opts.bowLength, 0.026)
    bowWidth = default(get(get(get(opts.key, "userData"), "info"), "bowWidth") if nil(opts.bowWidth) else opts.bowWidth,
        0.022)
    bladeLength = default(get(get(get(opts.key, "userData"), "info"), "bladeLength") if nil(opts.bladeLength)
        else opts.bladeLength, 0.036)
    insertDepth = clamp(default(opts.insertDepth, 0.024), 0.010, bladeLength - 0.004)
    preClearance = default(opts.preClearance, 0.030)
    turnAngle = clamp(default(opts.turnAngle, 78 * DEG), 45 * DEG, 105 * DEG)
    turnDir = -1 if opts.turnDirection == -1 else 1
    extract = opts.extract is not False

    lockAxis = T.Vector3(opts.lockAxis[0], opts.lockAxis[1],
        opts.lockAxis[2]).normalize() if opts.lockAxis else T.Vector3(sn, 0, cs).normalize()

    # Default lock keyhole at natural door-lock height (~1.07 m at 1.768 m, aligned near elbow height
    # and shoulder-to-elbow lateral track) so the forearm runs coaxially into the lock with a straight
    # wrist and elbow comfortably below the shoulder and clear of dressed coats.
    rootY = get(base.root, "y") or 0
    hipY = figure.dims.hipStand if nil(got := get(base.hips, "dy")) else got
    lockX = side * (0.24 + 0.05 * max(0, default(figure.build, 1) - 1)) * s
    lockPos = T.Vector3(opts.lockPos[0], opts.lockPos[1],
        opts.lockPos[2]) if opts.lockPos else T.Vector3((get(base.root, "x") or 0) + sn * 0.44 * s + cs * lockX,
        rootY + hipY + 0.145 * s, (get(base.root, "z") or 0) + cs * 0.44 * s - sn * lockX)

    # Bow centre positions along the coaxial lock line.
    preBowPos = lockPos.clone().addScaledVector(lockAxis, -(bladeLength + preClearance))
    insertedBowPos = lockPos.clone().addScaledVector(lockAxis, -(bladeLength - insertDepth))

    fit = fitKeyPinch(Obj(figure=figure, bowThickness=bowThickness, bowLength=bowLength, bowWidth=bowWidth))
    src = keyHandBasis(fit, hand)
    qKeyInHand, qHandInKey = src.qKeyInHand, src.qHandInKey

    # Split the forearm turn symmetrically around neutral mid-pronation so twist stays well inside ROM.
    # Aligning the hand's longitudinal +Z axis closely with the forearm axis while keeping the key
    # blade strictly coaxial with `lockAxis` keeps radial/ulnar deviation <= 12 deg across the turn.
    baseRoll = default(opts.baseRoll, -turnDir * turnAngle * 0.44)
    endRoll = baseRoll + turnDir * turnAngle

    # Probe swivels at both start-of-turn and end-of-turn to guarantee clear dressed body outline,
    # elbow strictly below shoulder, and relaxed wrist (<= 34 deg flex/ext, <= 12 deg radial/ulnar).
    before = figure.pose
    probePose = clonePose(base)
    outline = bodyOutlineOf(figure) if figure.garments else None
    metrics = Obj(flex=0, dev=0, twist=0, elbowDrop=0)
    baseSw = default(base.hands[hand].swivel, 0)

    bestSwivel = baseSw
    bestScore = math.inf
    def runProbe(*_):
        nonlocal bestScore, bestSwivel
        if outline:
            figure.applyPose(probePose)
            outline.update(None, Obj(unpressed=True))
        qStart = keyQuatAtRoll(lockAxis, baseRoll, T.Quaternion()).multiply(qHandInKey)
        qEnd = keyQuatAtRoll(lockAxis, endRoll, T.Quaternion()).multiply(qHandInKey)
        for sw in KEY_SWIVELS:
            score = 0
            for qh in [qStart, qEnd]:
                hs = probePose.hands[hand]
                hs.pos = [insertedBowPos.x, insertedBowPos.y, insertedBowPos.z]
                hs.quat = [qh.x, qh.y, qh.z, qh.w]
                hs.hold = 1
                hs.swivel = sw
                hs.roll = 0
                hs.elbowCarry = 0
                hs.shape = fit.shape if figure.arms[hand].rig.articulated else HAND_PRESETS.writing_pinch
                figure.applyPose(probePose)
                readWristAndTwist(figure, hand, metrics)
                readArmPosture(figure, hand, _kArmPosture)
                flexDeg = div(abs(metrics.flex), DEG)
                devDeg = div(abs(metrics.dev), DEG)
                bodyPen = armDepth(figure, hand, Obj(outline=outline, includeHand=True,
                    skipUpdate=True)) if outline else 0
                # Strongly refuse any coat/trunk penetration (matches exact body gate across overcoat/jacket).
                score += 12000 * bodyPen
                if bodyPen > 0.001:
                    score += 200
                score += (flexDeg / 24) ** 2 + (devDeg / 9) ** 2 * 2.0
                if flexDeg > 32:
                    score += 40 * (flexDeg - 32)
                if devDeg > 11:
                    score += 80 * (devDeg - 11)
                if metrics.elbowDrop < 0.08 * s:
                    score += 200 * (0.08 * s - metrics.elbowDrop)
                if _kArmPosture.abduction > ARM_POSTURE_LIMITS.abduction - 4:
                    score += 4 * (_kArmPosture.abduction - (ARM_POSTURE_LIMITS.abduction - 4))
                if _kArmPosture.inside > 0:
                    score += 1200 * _kArmPosture.inside
                if _kArmPosture.drawnIn > ARM_POSTURE_LIMITS.drawnIn and _kArmPosture.goesOut > ARM_POSTURE_LIMITS.goesOut:
                    score += 120
                score += (figure.state.hands[hand].residual / 0.003) ** 2
            if score < bestScore:
                bestScore = score
                bestSwivel = sw
        if before:
            figure.applyPose(before)
    if get(figure.garments, "rest"):
        figure.garments.rest(runProbe)
    else:
        runProbe()
    qHandInKeyFinal = qHandInKey
    qKeyInHandFinal = qKeyInHand

    # Timeline segments (seconds), unhurried & matched to real-life door unlock timing.
    d = opts.durations or NONE
    dRaise = max(0.65, default(d["raise"], 0.95))
    dInsert = max(0.45, default(d.insert, 0.65))
    dTurn = max(0.48, default(d.turn, 0.72))
    dPause = max(0.25, default(d.pause, 0.45))
    dUnturn = max(0.45, default(d.unturn, 0.62)) if extract else 0
    dExtract = max(0.45, default(d.extract, 0.65)) if extract else 0
    dLower = max(0.65, default(d.lower, 0.95)) if extract else 0.65

    t0 = 0
    tInsertStart = t0 + dRaise
    tTurnStart = tInsertStart + dInsert
    tPauseStart = tTurnStart + dTurn
    tReturnStart = tPauseStart + dPause
    tExtractStart = tReturnStart + dUnturn
    tLowerStart = tExtractStart + dExtract
    duration = tLowerStart + dLower

    events = freeze_data([freeze_data(Obj(type="raise", t=t0, duration=dRaise)), freeze_data(Obj(type="insert",
        t=tInsertStart, duration=dInsert)), freeze_data(Obj(type="turn", t=tTurnStart, duration=dTurn,
        angle=turnAngle)), freeze_data(Obj(type="pause", t=tPauseStart, duration=dPause)),
        *([freeze_data(Obj(type="unturn", t=tReturnStart, duration=dUnturn)), freeze_data(Obj(type="extract",
        t=tExtractStart, duration=dExtract)), freeze_data(Obj(type="lower", t=tLowerStart,
        duration=dLower))] if extract else [freeze_data(Obj(type="open", t=tReturnStart, duration=dLower))])])

    shapeBuf = createHandShapeBuffer()
    baseRestShape = resolveHandShape(base.hands[hand].shape)
    baseJoints = readHandShape(baseRestShape, createHandJoints(), [0, 0, 0])
    keyJoints = readHandShape(fit.shape, createHandJoints(), [0, 0, 0])
    baseContact = baseRestShape.contact if truthy(baseRestShape.contact) else [0, -0.02, 0.062]
    keyContact = fit.shape.contact

    def at_2(t=undefined, out=undefined, *_):
        if out is undefined:
            out = None
        return poseKeyTurn(figure, base, Obj(plan=plan, t=t, out=out)).pose
    def apply(t, keyProp=undefined, *_):
        if keyProp is undefined:
            keyProp = opts.key
        return applyKeyTurn(figure, base, Obj(plan=plan, t=t, key=keyProp))
    plan = Obj(figure=figure, base=base, hand=hand, key=opts.key or None, lockPos=lockPos, lockAxis=lockAxis,
        preBowPos=preBowPos, insertedBowPos=insertedBowPos, bladeLength=bladeLength, insertDepth=insertDepth,
        turnAngle=turnAngle, turnDir=turnDir, baseRoll=baseRoll, endRoll=endRoll, extract=extract, fit=fit,
        qKeyInHand=qKeyInHandFinal, qHandInKey=qHandInKeyFinal, qKeyInHandRigid=qKeyInHand, swivel=bestSwivel,
        timing=freeze_data(Obj(tInsertStart=tInsertStart, tTurnStart=tTurnStart, tPauseStart=tPauseStart,
        tReturnStart=tReturnStart, tExtractStart=tExtractStart, tLowerStart=tLowerStart, duration=duration)),
        duration=duration, events=events, _shapeBuf=shapeBuf, _baseJoints=baseJoints, _keyJoints=keyJoints,
        _baseContact=baseContact, _keyContact=keyContact, at=at_2, apply=apply)
    return plan

def poseKeyTurn(figure, base, opts=undefined):
    """Pure side-effect-free key-in-lock evaluator at time `t` (seconds).
    Returns `{ pose, props: { key }, state }` without mutating `base`.
    """
    if opts is undefined:
        opts = NONE
    plan, t, out = fields(opts, plan=undefined, t=0, out=None)
    if not plan:
        raise RangeError("poseKeyTurn: plan from planKeyTurn is required")
    pose = assign(out, clonePose(base)) if out else clonePose(base)
    tc = clamp(t, 0, plan.duration)
    hand = plan.hand
    s = figure.dims.scale
    side = 1 if hand else -1
    T0 = plan.timing

    baseH = base.hands[hand]
    _kRest.set(baseH.pos[0], baseH.pos[1], baseH.pos[2])
    _kPre.copy(plan.preBowPos)
    _kIns.copy(plan.insertedBowPos)

    phase = "raise"
    insertion = 0  # 0 = pre-insert, 1 = fully inserted
    roll = plan.baseRoll
    holdW = 1
    shapeW = 1
    armW = 1

    if tc < T0.tInsertStart:
        phase = "raise"
        u = tc / max(1e-9, T0.tInsertStart)
        k = keySmooth(u)
        _kPos.lerpVectors(_kRest, _kPre, k)
        # Gentle outward & slightly lifted approach arc clear of coat/hip.
        arc = keyBell(u)
        _kPos.y += 0.025 * s * arc
        yaw = get(base.root, "yaw") or 0
        _kPos.x += side * math.cos(yaw) * 0.032 * s * arc
        _kPos.z -= side * math.sin(yaw) * 0.032 * s * arc
        holdW = keySmooth(clamp((u - 0.50) / 0.50, 0, 1))
        shapeW = keySmooth(clamp(u / 0.72, 0, 1))
        armW = k
    elif tc < T0.tTurnStart:
        phase = "insert"
        u = (tc - T0.tInsertStart) / max(1e-9, T0.tTurnStart - T0.tInsertStart)
        insertion = keySmooth(u)
        _kPos.lerpVectors(_kPre, _kIns, insertion)
    elif tc < T0.tPauseStart:
        phase = "turn"
        u = (tc - T0.tTurnStart) / max(1e-9, T0.tPauseStart - T0.tTurnStart)
        insertion = 1
        _kPos.copy(_kIns)
        roll = lerp(plan.baseRoll, plan.endRoll, keySmooth(u))
    elif tc < T0.tReturnStart:
        phase = "pause"
        insertion = 1
        _kPos.copy(_kIns)
        roll = plan.endRoll
    elif plan.extract:
        if tc < T0.tExtractStart:
            phase = "unturn"
            u = (tc - T0.tReturnStart) / max(1e-9, T0.tExtractStart - T0.tReturnStart)
            insertion = 1
            _kPos.copy(_kIns)
            roll = lerp(plan.endRoll, plan.baseRoll, keySmooth(u))
        elif tc < T0.tLowerStart:
            phase = "extract"
            u = (tc - T0.tExtractStart) / max(1e-9, T0.tLowerStart - T0.tExtractStart)
            insertion = 1 - keySmooth(u)
            _kPos.lerpVectors(_kPre, _kIns, insertion)
        else:
            phase = "lower"
            u = (tc - T0.tLowerStart) / max(1e-9, T0.duration - T0.tLowerStart)
            k = keySmooth(u)
            _kPos.lerpVectors(_kPre, _kRest, k)
            arc = keyBell(u)
            _kPos.y += 0.025 * s * arc
            yaw = get(base.root, "yaw") or 0
            _kPos.x += side * math.cos(yaw) * 0.032 * s * arc
            _kPos.z -= side * math.sin(yaw) * 0.032 * s * arc
            holdW = 1 - keySmooth(clamp(u / 0.50, 0, 1))
            shapeW = 1 - keySmooth(clamp((u - 0.15) / 0.78, 0, 1))
            armW = 1 - k
    else:
        # Open smoothly forward along lock axis after unlock pause.
        phase = "open"
        u = (tc - T0.tReturnStart) / max(1e-9, T0.duration - T0.tReturnStart)
        push = keySmooth(u) * 0.06 * s
        insertion = 1
        _kPos.copy(_kIns).addScaledVector(plan.lockAxis, push)
        roll = plan.endRoll

    keyQuatAtRoll(plan.lockAxis, roll, _kQKey)
    _kQHand.copy(_kQKey).multiply(plan.qHandInKey)

    # Subtle attentive gaze toward the keyhole while working.
    lookW = armW
    pose.head.pitch = (base.head.pitch or 0) + 0.14 * lookW
    pose.spine.pitch = (base.spine.pitch or 0) + 0.03 * lookW

    hState = pose.hands[hand]
    hState.pos = [_kPos.x, _kPos.y, _kPos.z]
    hState.quat = [_kQHand.x, _kQHand.y, _kQHand.z,
        _kQHand.w] if holdW > 1e-4 else [*baseH.quat] if truthy(baseH.quat) else None
    hState.hold = holdW if holdW > 1e-4 else baseH.hold or 0
    hState.swivel = lerp(default(baseH.swivel, 0), plan.swivel, armW)
    hState.roll = lerp(baseH.roll or 0, 0, armW)
    hState.elbowCarry = 0

    # Keep the lateral key pinch held cleanly throughout so the key bow never clips an open palm.
    if figure.arms[hand].rig.articulated:
        hState.shape = plan.fit.shape
    else:
        hState.shape = HAND_PRESETS.writing_pinch

    return Obj(pose=pose, props=Obj(key=Obj(pos=[_kPos.x, _kPos.y, _kPos.z], quat=[_kQKey.x, _kQKey.y, _kQKey.z,
        _kQKey.w], held=True)), state=Obj(phase=phase, insertion=insertion, turnAngle=roll - plan.baseRoll, roll=roll,
        t=tc))

def applyKeyTurn(figure, base, opts=undefined):
    """Applies `poseKeyTurn` to `figure` and optional key prop `opts.key`."""
    if opts is undefined:
        opts = NONE
    res = poseKeyTurn(figure, base, opts)
    figure.applyPose(res.pose)
    keyProp = opts.key or get(opts.plan, "key") or None
    if get(keyProp, "isObject3D"):
        # Align the key rigidly in the pinch plane of the solved hand so bow-to-finger gap stays exact.
        st = figure.state.hands[opts.plan.hand]
        handQ = _kQ0.copy(figure.root.quaternion).multiply(figure.arms[opts.plan.hand].end.quaternion)
        keyQ = _kQ1.copy(handQ).multiply(opts.plan.qKeyInHandRigid)
        setKeyStageTransform(keyProp, figure.root.parent, st.grasp, keyQ)
        if get(get(keyProp.userData, "nx"), "prop"):
            keyProp.userData.nx.prop.held = True
        res.props.key.pos = [st.grasp.x, st.grasp.y, st.grasp.z]
        res.props.key.quat = [keyQ.x, keyQ.y, keyQ.z, keyQ.w]
    return res

