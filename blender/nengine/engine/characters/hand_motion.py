# SPDX-License-Identifier: MIT
# Translated from src/characters/hand_motion.js. Do not edit.
"""NEngine Hand Motion — Rate-Limited Transitions, Reach Pre-Shaping & Finger Primitives

Every factory plans once and returns a frozen object whose `sample(x, out)` writes into a
reusable shape buffer: frame-pure, seek-safe and free of per-frame allocation. Put the
buffer straight into `pose.hands[i].shape`.

The thumb never passes through the fingers: every path is cleared by `clearThumb`. Durations
keep each joint inside a tier of the motion envelope (`HAND_RATE_LIMITS`); they are measured
on the finished path, detours included. Pass `figure` (or its `form`) to plan for fingers
fuller or slimmer than average.
"""
import math
from ..js import (Float64Array, Obj, RangeError, at as js_at, default, div, fields, freeze_data, is_integer, map_with,
    put, rem, sign, text, truthy, undefined)
from ..core.math import hash01, tau, DEG
from .hand_model import (BLEND_W, HAND_ENSLAVING, HAND_FORM, HAND_JOINT_COUNT, HAND_RATE_LIMITS, REACH, SHAPE_STILL,
    addFingerMotion, blendShapeTo, clampHandJoints, clearThumb, copyHandJoints, copyHandShape, createHandFrame,
    createHandJoints, createHandShapeBuffer, fingertipPadTo, reachTo, solveDigitFrame)
from .hand_poses import HAND_POSES
from .hand_grasp import placePad
from .figures import resolveHandShape

def limitsOf(tier):
    limits = js_at(HAND_RATE_LIMITS, tier)
    if not limits:
        raise RangeError(f"hand motion: unknown rate tier '{text(tier)}'")
    return limits

# Form of the fingers that will play the path; defaults to `HAND_FORM` for build 1 or mitt figures.
def formOf(figure, form):
    return form or figure and figure.arms[0].rig.form or HAND_FORM

# Reads any shape, articulated or legacy, into a private buffer that never changes again.
# Non-default forms clear endpoints once so detour planning and clearance see the drawn shape.
def freeze(shape, own=undefined):
    if own is undefined:
        own = HAND_FORM
    s = copyHandShape(createHandShapeBuffer(), resolveHandShape(shape))
    if own != HAND_FORM:
        clearThumb(s.joints, own)
    s[SHAPE_STILL] = True
    return s

PLAN_STEPS = 240

# Phase of the running sampler; passing it as an argument would box it.
PHASE = Float64Array(1)

# Shortest duration of a move given as `write(joints)` at `PHASE[0]`, from its sampled joint speeds.
def shortest(write, limits):
    q = createHandJoints()
    p = createHandJoints()
    t = 0
    PHASE[0] = 0
    write(p)
    for i in range(1, PLAN_STEPS + 1):
        PHASE[0] = i / PLAN_STEPS
        write(q)
        for j in range(HAND_JOINT_COUNT):
            t = max(t, div(abs(q[j] - p[j]) * PLAN_STEPS, limits[j]))
        p.set(q)
    return t * 1.01

def planHandTransition(from_, to, opts=undefined):
    """Minimum-jerk transition between two hand shapes, with the thumb routed clear of the
    fingers. `duration` is raised to `minimum`, the shortest time that keeps every finger joint
    inside `tier`. `sample(t, out)` takes seconds.
    """
    tier, duration, figure, form = fields(opts, tier="everyday", duration=0, figure=None, form=None)
    own = formOf(figure, form)
    a = freeze(from_, own)
    b = freeze(to, own)
    scratch = createHandShapeBuffer()
    def fn(q):
        u = PHASE[0]
        BLEND_W[0] = u * u * u * (10 + u * (6 * u - 15))
        blendShapeTo(a, b, scratch, own)
        q.set(scratch.joints)
    minimum = shortest(fn, limitsOf(tier))
    T = max(duration, minimum, 1e-6)
    def sample(t, out=undefined, *_):
        if out is undefined:
            out = createHandShapeBuffer()
        u = 0 if t <= 0 else 1 if t >= T else t / T
        BLEND_W[0] = u * u * u * (10 + u * (6 * u - 15))
        blendShapeTo(a, b, out, own)
        return out
    return freeze_data(Obj(duration=T, minimum=minimum, sample=sample))

_frame = createHandFrame()
_pa = Float64Array(3)
_pb = Float64Array(3)

def gripAperture(shape):
    """Distance between the thumb pad and the index pad of a hand shape, metres at `RIG.height`."""
    solveDigitFrame(shape.joints, 0, _frame)
    solveDigitFrame(shape.joints, 1, _frame)
    fingertipPadTo(_frame, 0, _pa)
    fingertipPadTo(_frame, 1, _pb)
    return math.hypot(_pa[0] - _pb[0], _pa[1] - _pb[1], _pa[2] - _pb[2])

def createReachGrasp(opts):
    """Hand shape along a reach. The hand opens past the object, the aperture peaks at `peak` of
    the movement, then the digits close onto `grasp` with the index leading and the thumb last.
    Recorded reaches to a box and a cup peak at 72-81% (Valevicius et al. 2018).

    `overshoot` is how far, in metres, the peak aperture exceeds the grip. `sample(t, out)`
    takes seconds; `duration` is raised to the rate-limited `minimum`.
    """
    from_ = opts["from"]
    if from_ is undefined:
        from_ = "relaxed"
    grasp = opts.grasp
    peak = opts.peak
    if peak is undefined:
        peak = 0.75
    overshoot = opts.overshoot
    if overshoot is undefined:
        overshoot = 0.03
    tier = opts.tier
    if tier is undefined:
        tier = "everyday"
    duration = opts.duration
    if duration is undefined:
        duration = 0
    figure = opts.figure
    if figure is undefined:
        figure = None
    form = opts.form
    if form is undefined:
        form = None
    if not (peak > 0.2 and peak < 0.9):
        raise RangeError("createReachGrasp: peak must lie between 0.2 and 0.9")
    own = formOf(figure, form)
    a = freeze(from_, own)
    c = freeze(grasp, own)
    scratch = createHandShapeBuffer()
    limits = limitsOf(tier)
    def shape(out, *_):
        u = PHASE[0]
        BLEND_W[0] = u * u * u * (10 + u * (6 * u - 15))
        blendShapeTo(a, c, out, own)
        REACH[0] = u
        REACH[1] = 1e6
        REACH[2] = peak
        REACH[3] = overshoot
        reachTo(a.joints, c.joints, out.joints, own)
    def fn(q):
        shape(scratch)
        q.set(scratch.joints)
    minimum = shortest(fn, limits)
    # On non-default hand forms, a tucked thumb can collide with fingers closing ahead of it in `reachTo`.
    # Route opening and closing through the form-aware detour solver whenever that yields a cleaner, shorter path.
    if own != HAND_FORM and minimum > 2.5:
        openShape = createHandShapeBuffer()
        PHASE[0] = peak
        shape(openShape)
        clearThumb(openShape.joints, own)
        openShape[SHAPE_STILL] = True
        def routed(out, *_):
            u = PHASE[0]
            if u <= peak:
                x = div(u, peak)
                BLEND_W[0] = x * x * x * (10 + x * (6 * x - 15))
                blendShapeTo(a, openShape, out, own)
            else:
                v = div(u - peak, 1 - peak)
                BLEND_W[0] = v * v * v * (10 + v * (6 * v - 15))
                blendShapeTo(openShape, c, out, own)
        def fn_2(q):
            routed(scratch)
            q.set(scratch.joints)
        routedMin = shortest(fn_2, limits)
        if routedMin < minimum:
            shape = routed
            minimum = routedMin
    T = max(duration, minimum, 1e-6)
    def sample(t, out=undefined, *_):
        if out is undefined:
            out = createHandShapeBuffer()
        PHASE[0] = 0 if t <= 0 else 1 if t >= T else t / T
        shape(out)
        return out
    return freeze_data(Obj(duration=T, minimum=minimum, peakTime=T * peak, sample=sample))

# Adds `k` units of pressing motion to a digit. Fingers turn mostly at the base joint; the
# thumb shares the motion over its joints as `mix` says.
def press(joints=undefined, digit=undefined, k=undefined, enslave=undefined, mix=undefined):
    if digit > 0:
        return addFingerMotion(joints, digit - 1, k, 0.35 * k, 0.2 * k, enslave)
    for j in range(4):
        joints[j] += mix[j] * k
    return joints

def createFingerPress(shape, digit, opts=undefined):
    """Press of a single digit (0 thumb ... 4 little) by `travel` metres along its pad normal:
    a key, a button or a tap on a screen. `u` runs 0..1 over down, hold and release, with the
    bottom reached at `down` and left at `down + hold`. Neighbouring fingers follow by
    `HAND_ENSLAVING` times `enslave`. `minimum(tier)` is the shortest admissible cycle.
    """
    travel, down, hold, enslave = fields(opts, travel=0.004, down=0.38, hold=0.14, enslave=0.5)
    if not (digit >= 0 and digit <= 4):
        raise RangeError("createFingerPress: digit must be 0 to 4")
    if not (down > 0 and hold >= 0 and down + hold < 1):
        raise RangeError("createFingerPress: down + hold must stay below 1")
    base = freeze(shape)
    q = createHandJoints()
    p0 = Float64Array(3)
    p1 = Float64Array(3)
    n = [0, 0, 0]
    solveDigitFrame(base.joints, digit, _frame)
    fingertipPadTo(_frame, digit, p0)
    for i in range(3):
        put(n, i, _frame.pads[(digit * 3 + 2) * 3 + i])
    def depthOf(*_):
        solveDigitFrame(q, digit, _frame)
        fingertipPadTo(_frame, digit, p1)
        return (p1[0] - p0[0]) * n[0] + (p1[1] - p0[1]) * n[1] + (p1[2] - p0[2]) * n[2]
    # The thumb moves each joint in proportion to how far it carries the pad into the surface.
    mix = [0, 0, 0, 0]
    if digit == 0:
        for j in range(4):
            copyHandJoints(q, base.joints)[j] += 1e-4
            put(mix, j, depthOf())
        most = max(map_with(mix, abs), default=-math.inf)
        for j in range(4):
            mix[j] = div(mix[j], most)
    def reach(k, *_):
        clampHandJoints(press(copyHandJoints(q, base.joints), digit, k, enslave, mix))
        return depthOf()
    lo = 0
    hi = 0.6
    if reach(hi) < travel:
        raise RangeError(f"createFingerPress: travel {text(travel)} m is out of reach")
    for i in range(40):
        k = (lo + hi) / 2
        if reach(k) < travel:
            lo = k
        else:
            hi = k
    end = clampHandJoints(press(copyHandJoints(createHandJoints(), base.joints), digit, hi, enslave, mix))
    up = 1 - down - hold
    start = base.joints
    share = Float64Array(1)
    def depthAt(*_):
        u = PHASE[0]
        v = div(u, down) if u < down else 1 if u < down + hold else 1 - div(u - down - hold, up)
        x = 0 if v < 0 else 1 if v > 1 else v
        share[0] = x * x * x * (10 + x * (6 * x - 15))
    def minimum(tier=undefined, *_):
        if tier is undefined:
            tier = "everyday"
        limits = limitsOf(tier)
        t = 0
        for i in range(HAND_JOINT_COUNT):
            t = max(t, div(1.875 * abs(end[i] - start[i]), limits[i]))
        return div(t, min(down, up))
    def depth(u, *_):
        PHASE[0] = u
        depthAt()
        return share[0]
    def sample(u, out=undefined, *_):
        if out is undefined:
            out = createHandShapeBuffer()
        copyHandShape(out, base)
        PHASE[0] = u
        depthAt()
        w = share[0]
        j = out.joints
        for i in range(HAND_JOINT_COUNT):
            j[i] = start[i] + (end[i] - start[i]) * w
        return out
    return freeze_data(Obj(digit=digit, travel=travel, minimum=minimum, 
# Share of the travel reached at `u`.
depth=depth, sample=sample))

KNOTS = 12

def createThumbSwipe(shape, opts=undefined):
    """Thumb swipe over a flat surface: the pad travels `span` metres along `direction` (a vector
    in the grip frame, by default straight across the thumb) in the plane it rests on, bowing
    outward as the thumb swings about its base, then lifts by `lift` and returns. Pass the
    touched slab as `object` to follow its face and stay clear of it; otherwise the plane is
    the one the pad faces. One cycle is `u` = 0..1 and repeats seamlessly; the stroke itself
    fills the first half. `minimum(tier)` is the shortest cycle that respects the joint rates.
    """
    span, direction, lift, object_ = fields(opts, span=0.026, direction=None, lift=0.006, object=None)
    base = freeze(shape)
    joints = createHandJoints()
    frame = createHandFrame()
    p0 = Float64Array(3)
    copyHandJoints(joints, base.joints)
    solveDigitFrame(joints, 0, frame)
    fingertipPadTo(frame, 0, p0)
    n = [frame.pads[6], frame.pads[7], frame.pads[8]]
    if object_ and truthy(object_.normal):
        s = got if truthy(got := sign(n[0] * object_.normal[0] + n[1] * object_.normal[1] + n[2]
            * object_.normal[2])) else 1
        for i in range(3):
            put(n, i, object_.normal[i] * s)
    c = frame.points
    arm = [p0[0] - c[0], p0[1] - c[1], p0[2] - c[2]]
    across = direction or [n[1] * arm[2] - n[2] * arm[1], n[2] * arm[0] - n[0] * arm[2], n[0] * arm[1] - n[1] * arm[0]]
    k = across[0] * n[0] + across[1] * n[1] + across[2] * n[2]
    d = [v - k * n[i] for i, v in enumerate(across)]
    l = math.hypot(*d)
    if not l > 1e-6:
        raise RangeError("createThumbSwipe: direction must not be normal to the surface")
    # Within the plane, the pad keeps its distance from the thumb base.
    lie = arm[0] * n[0] + arm[1] * n[1] + arm[2] * n[2]
    flat = [v - lie * n[i] for i, v in enumerate(arm)]
    along = div(flat[0] * d[0] + flat[1] * d[1] + flat[2] * d[2], l)
    out0 = [v - div(along * d[i], l) for i, v in enumerate(flat)]
    depth = got_2 if truthy(got_2 := math.hypot(*out0)) else 1
    r2 = along * along + depth * depth
    knots = Float64Array(KNOTS * 4)
    worst = 0
    for i in range(KNOTS):
        a = div(i, KNOTS) * tau
        s_2 = -math.cos(a) * span / 2
        h = max(0, -math.sin(a)) ** 2 * lift
        bow = math.sqrt(max(0, r2 - (along + s_2) ** 2)) - depth
        target = [p0[j] + div(d[j], l) * s_2 + out0[j] / depth * bow - n[j] * h for j in [0, 1, 2]]
        worst = max(worst, placePad(joints, 0, Obj(target=target, object=object_, seed=base.joints, stiffness=0.02)))
        knots.set(memoryview(joints)[0:4], i * 4)
    # Near the ends of a long stroke the thumb rolls onto the side of its pad.
    if worst > max(0.003, 0.2 * span):
        raise RangeError(f"createThumbSwipe: span {text(span)} m is out of the thumb's reach")
    # Periodic Catmull-Rom through the solved knots.
    def thumbAt(q, *_):
        u = PHASE[0]
        x = (u - math.floor(u)) * KNOTS
        i = math.floor(x)
        t = x - i
        i0 = rem(i + KNOTS - 1, KNOTS) * 4
        i1 = rem(i, KNOTS) * 4
        i2 = rem(i + 1, KNOTS) * 4
        i3 = rem(i + 2, KNOTS) * 4
        for j in range(4):
            a = knots[i0 + j]
            b = knots[i1 + j]
            e = knots[i2 + j]
            f = knots[i3 + j]
            q[j] = b + 0.5 * t * (e - a + t * (2 * a - 5 * b + 4 * e - f + t * (3 * (b - e) + f - a)))
    def minimum(tier=undefined, *_):
        if tier is undefined:
            tier = "everyday"
        return shortest(thumbAt, limitsOf(tier))
    def sample(u, out=undefined, *_):
        if out is undefined:
            out = createHandShapeBuffer()
        copyHandShape(out, base)
        PHASE[0] = u
        thumbAt(out.joints)
        clampHandJoints(out.joints)
        return out
    return freeze_data(Obj(span=span, minimum=minimum, sample=sample))

ARC = Float64Array(2)

# Minimum-jerk share of the window `[from, to]` and a unit bump over it, in `ARC`.
def arcOf(u, from_, to, *_):
    y = div(u - from_, to - from_)
    x = 0 if y < 0 else 1 if y > 1 else y
    ARC[0] = x * x * x * (10 + x * (6 * x - 15))
    ARC[1] = 16 * x * x * (1 - x) * (1 - x)

# Swings the thumb out over the folding fingers and back in.
def swingThumb(q, a, b, lift):
    w = ARC[0]
    k = ARC[1] * lift
    for j in range(4):
        q[j] = a[j] + (b[j] - a[j]) * w
    q[0] -= 26 * DEG * k
    q[1] += 10 * DEG * k
    q[2] -= 16 * DEG * k
    q[3] -= 20 * DEG * k

def createIndexPoint(shape, opts=undefined):
    """Points with the index from any posture while the other digits curl. The index leads, the
    fingers fold a beat later and the thumb closes over them last. `sample(t, out)` takes seconds.
    """
    tier, duration, figure, form = fields(opts, tier="everyday", duration=0, figure=None, form=None)
    own = formOf(figure, form)
    a = freeze(shape, own)
    b = freeze(HAND_POSES.point, own)
    A = a.joints
    B = b.joints
    def write(q=undefined, *_):
        u = PHASE[0]
        arcOf(u, 0, 0.6)
        for i in range(4, 8):
            q[i] = A[i] + (B[i] - A[i]) * ARC[0]
        arcOf(u, 0.08, 0.68)
        for i in range(8, HAND_JOINT_COUNT):
            q[i] = A[i] + (B[i] - A[i]) * ARC[0]
        arcOf(u, 0.1, 1)
        swingThumb(q, A, B, 1)
        if u > 0 and u < 1:
            clearThumb(clampHandJoints(q), own)
    minimum = shortest(write, limitsOf(tier))
    T = max(duration, minimum, 1e-6)
    def sample(t, out=undefined, *_):
        if out is undefined:
            out = createHandShapeBuffer()
        u = 0 if t <= 0 else 1 if t >= T else t / T
        BLEND_W[0] = u * u * u * (10 + u * (6 * u - 15))
        blendShapeTo(a, b, out, own)
        PHASE[0] = u
        write(out.joints)
        return out
    return freeze_data(Obj(duration=T, minimum=minimum, sample=sample))

COUNT = ["fist", "count_one", "count_two", "count_three", "count_four", "count_five"]

def createFingerCount(opts=undefined):
    """Counts on the fingers from `from` to `to` (0 is a fist). Each step unfolds the next digit
    once the thumb has moved off it, and lifts its neighbour a little; counting down reverses
    the order. Every count rests for `hold` seconds. `steps[i]` is the time at which count
    `from + i` is reached (down: `from - i`); `sample(t, out)` takes seconds.
    """
    opts = default(opts, Obj())
    from_ = opts["from"]
    if from_ is undefined:
        from_ = 0
    to = opts.to
    if to is undefined:
        to = 5
    hold = opts.hold
    if hold is undefined:
        hold = 0.35
    tier = opts.tier
    if tier is undefined:
        tier = "everyday"
    figure = opts.figure
    if figure is undefined:
        figure = None
    form = opts.form
    if form is undefined:
        form = None
    if not (is_integer(from_) and is_integer(to) and from_ >= 0 and from_ <= 5 and to >= 0 and to <= 5 and from_ != to):
        raise RangeError("createFingerCount: from and to must be different integers from 0 to 5")
    dir = sign(to - from_)
    limits = limitsOf(tier)
    own = formOf(figure, form)
    shapes = []
    starts = []
    spans = []
    steps = [0]
    c = from_
    while c != to + dir:
        shapes.append(freeze(js_at(HAND_POSES, COUNT[c]), own))
        c += dir
    def write(i=undefined, q=undefined, *_):
        # Counting down plays the same step backwards.
        v = PHASE[0]
        up = dir > 0
        u = v if up else 1 - v
        a = shapes[i if up else i + 1].joints
        b = shapes[i + 1 if up else i].joints
        moving = from_ + i if up else from_ - i - 1
        arcOf(u, 0.34, 1)
        for j in range(4, HAND_JOINT_COUNT):
            q[j] = a[j] + (b[j] - a[j]) * ARC[0]
        if moving < 3:
            k = 8 + moving * 4
            pull = ARC[1] * HAND_ENSLAVING[moving][moving + 1]
            q[k] -= pull * 9 * DEG
            q[k + 2] -= pull * 6 * DEG
        arcOf(u, 0, 0.8 if moving == 4 else 1)
        swingThumb(q, a, b, 0 if moving == 4 else 1)
        if u > 0 and u < 1:
            clearThumb(clampHandJoints(q), own)
    t0 = hold
    i = 0
    while i + 1 < len(shapes):
        span = shortest(lambda q: write(i, q), limits)
        starts.append(t0)
        spans.append(span)
        steps.append(t0 + span)
        t0 += span + hold
        i += 1
    at = Float64Array(starts)
    long = Float64Array(spans)
    def sample(t, out=undefined, *_):
        if out is undefined:
            out = createHandShapeBuffer()
        i = 0
        while i + 1 < len(at) and t >= at[i + 1]:
            i += 1
        y = div(t - at[i], long[i])
        v = 0 if y < 0 else 1 if y > 1 else y
        BLEND_W[0] = v * v * v * (10 + v * (6 * v - 15))
        blendShapeTo(shapes[i], shapes[i + 1], out, own)
        PHASE[0] = v
        write(i, out.joints)
        return out
    return freeze_data(Obj(duration=t0, steps=freeze_data(steps), sample=sample))

def createGripDrift(shape, opts=undefined):
    """Small living adjustments of a hand that holds something, such as a pen or a cigar. Three
    slow incommensurate waves flex index and middle together and let the thumb answer, so the
    grip breathes without letting go. `amplitude` is in degrees; `sample(t, out)` in seconds.
    """
    amplitude, period, seed = fields(opts, amplitude=1.2, period=3.4, seed=1)
    base = freeze(shape)
    phase = Float64Array([tau * hash01(seed, 31 + i) for i in [0, 1, 2, 3, 4, 5]])
    A = amplitude * DEG
    w = div(tau, period)
    q0 = base.joints
    g0 = base.grasp
    c0 = base.contact
    bCurl = base.curl
    bCup = base.cup
    bAbd = base.thumbAbduct
    bOpp = base.thumbOppose
    bPitch = base.wristPitch
    bYaw = base.wristYaw
    bTip = base.fingertip or 0
    g00 = g0[0]
    g01 = g0[1]
    g02 = g0[2]
    c00 = c0[0]
    c01 = c0[1]
    c02 = c0[2]
    def sample(t, out=undefined, *_):
        if out is undefined:
            out = createHandShapeBuffer()
        out.fingertip = bTip
        out.curl = bCurl
        out.cup = bCup
        out.thumbAbduct = bAbd
        out.thumbOppose = bOpp
        out.wristPitch = bPitch
        out.wristYaw = bYaw
        g = out.grasp
        c = out.contact
        q = out.joints
        g[0] = g00
        g[1] = g01
        g[2] = g02
        c[0] = c00
        c[1] = c01
        c[2] = c02
        for i in range(HAND_JOINT_COUNT):
            q[i] = q0[i]
        grip = math.sin(w * t + phase[0]) * 0.6 + math.sin(w * 0.618 * t + phase[1]) * 0.4
        roll = math.sin(w * 0.731 * t + phase[2]) * 0.6 + math.sin(w * 1.27 * t + phase[3]) * 0.25
        idle = math.sin(w * 0.417 * t + phase[4]) * 0.7 + math.sin(w * 0.89 * t + phase[5]) * 0.3
        for k in range(4, 12, 4):
            q[k] += A * 0.6 * grip
            q[k + 2] -= A * 0.9 * grip
            q[k + 3] -= A * 0.3 * grip
        q[2] += A * 0.35 * roll
        q[3] -= A * 0.6 * roll
        for k in range(12, 20, 4):
            q[k] += A * 1.4 * idle
            q[k + 2] += A * 1.8 * idle
            q[k + 3] += A * idle
        clampHandJoints(q)
        return out
    return freeze_data(Obj(sample=sample))

