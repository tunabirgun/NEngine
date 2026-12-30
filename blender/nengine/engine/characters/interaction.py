# SPDX-License-Identifier: MIT
# Translated from src/characters/interaction.js. Do not edit.
"""NEngine Interaction Layer — one timeline for a figure and the object it works

`planInteraction(figure, object, spec)` turns a choreography into a frozen plan. Planning runs
the object through its own setters, reads where its handles really go, places the hands on
them, leans the body until the arms reach, and writes everything into tables. Playing the plan
only reads the tables, so it is frame-pure, allocates nothing and cannot let a hand and its
handle drift apart.

  plan.seconds, plan.frames          real duration
  plan.sample(t, out)                pose and setter values at `t` seconds, in any order
  plan.drive(t)                      poses the object
  plan.pose(frame)                   a pose of its own, for `chainMotionPhases`
  plan.contacts, plan.events         what touches what, and when
  applyInteraction(figure, plan, frame)   object and figure together

All positions are stage metres (the frame of `figure.root.parent`), all times seconds from the
start of the plan. Hand and foot 0 are the right, 1 the left, as in `figures.js`.

A choreography lists:
  drives   [{ op, at }]              plans of `planOperation`, each with its start time
  body     [{ walk } | { steps } | { stand }]   where the feet and the pelvis go, in order
  lean     [{ channel, amount, at: [rise, full, ease, end] }]   trunk and pelvis on top of it
  gaze     [{ at, target }]          the head turns first; the figures have no eyes
  hands    [[...right], [...left]]   contacts, each with a frame, a grip and its times

Timing follows filmed and measured people: the gaze leads the hand by about half a second
(Land, Mennie & Rusted 1999), a reach lasts 1.11 path^0.4 s and starts during the last step
(`planReachDuration`), and every blend is minimum-jerk (Flash & Hogan 1985).
"""
import math
from ..js import (Error, Float64Array, Int16Array, Map, Obj, RangeError, Set, assign, at as js_at, default, div, fields,
    fill, fixed, flat as js_flat, fold, freeze_data, from_end, get, has as js_has, index_of, irange, iround, is_finite,
    length as js_length, merge, nil, number, power, put as js_put, rem, set_length, sign, slice_of, sort,
    take as js_take, text, truthy, undefined)
from ..core import three as T
from ..core.math import (DEG, clamp, lerp, wrapAngle, pi, tau)
from ..kinematics.index import (evalReverseFoot, minJerk, planHeadTurnDuration, planReachDuration, planWalkDuration)
from ..kinematics.leaf_dynamics import evalDoorAction, evalLeaf, evalPress
from ..library.anchors import anchorAxis, anchorPoint, anchorsOf
from ..library.openings import operationOf
from .figures import RIG, resolveHandShape
from .foot_steps import FOOT_STEP_LIMITS, planFootSteps
from .hand_model import HAND_JOINT_COUNT, copyHandShape, createHandShapeBuffer
from .hand_motion import createReachGrasp, planHandTransition
from .motions import evalCosCruise, planWalk, rootPoint
from .pose_schema import createPoseBuffer
from .cloth_swing import clothSwingForFigure, figureClothSpec, createGarmentLagBuffer

# Table rate in samples per second: two for every frame at 60 fps.
PLAN_RATE = 120
DT = div(1, PLAN_RATE)
EPS = 1e-9

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)
UP = V(0, 1, 0)

# Column offsets of one table row.
def fn():
    at = 0
    def take(n, *_):
        nonlocal at
        o = at
        at += n
        return o
    c = Obj(root=take(4), hips=take(6), spine=take(9), head=take(3), chest=take(1), breath=take(1), garment=take(10),
        feet=[take(11), take(11)], hands=[take(12), take(12)], shapes=[take(9 + HAND_JOINT_COUNT + 3),
        take(9 + HAND_JOINT_COUNT + 3)])
    return freeze_data(merge(c, stride=at))
COL = fn()

# ── Small helpers ────────────────────────────────────────────────────────────
def swell(t, item):
    """Rise, hold and fall of a layered movement, `[start, full, ease, end]` in seconds."""
    a, b, c, d = js_take(item, 4)
    return minJerk((t - a) / max(EPS, b - a)) * (1 - minJerk((t - c) / max(EPS, d - c)))

# Rounded pulse on 0..1 with no speed or acceleration at either end; `p` over `q` skews its peak.
def pulse(u, p=3, q=undefined):
    if q is undefined:
        q = 3
    if not u > 0 or u >= 1:
        return 0
    m = div(p, p + q)
    return div(power(u, p) * power(1 - u, q), power(m, p) * power(1 - m, q))

# Hann average over `reach` samples either side.
def smooth(a, reach=undefined, *_):
    n = js_length(a)
    r = max(1, iround(reach))
    w = Float64Array([1 + math.cos(pi * (i - r) / (r + 1)) for i in range(2 * r + 1)])
    sum = 0
    for v in w:
        sum += v
    out = Float64Array(n)
    for i in irange(n):
        s = 0
        for j in range(-r, r + 1):
            s += w[j + r] * js_at(a, clamp(i + j, 0, n - 1))
        out[i] = div(s, sum)
    return out

# Smooth curve that never falls below `a`: the largest value nearby, averaged over the same window.
def over(a=undefined, reach=undefined, *_):
    n = len(a)
    r = max(1, iround(reach))
    top = Float64Array(n)
    for i in range(n):
        m = -math.inf
        for j in range(max(0, i - r), min(n - 1, i + r) + 1):
            if a[j] > m:
                m = a[j]
        top[i] = m
    return smooth(top, r)

def headingOf(dx, dz):
    """Stage heading of a horizontal direction."""
    return math.atan2(dx, dz)

def stance(x=undefined, z=undefined, yaw=undefined, *_):
    """Place of a standing figure: floor point and heading."""
    return Obj(x=x, z=z, yaw=yaw)

def stageFrameOf(figure, object_):
    """Stage point and direction of an object-space point, for authoring."""
    object_.updateWorldMatrix(True, False)
    stage = figure.root.parent
    m = object_.matrixWorld.clone()
    if stage:
        stage.updateWorldMatrix(True, False)
        m.premultiply(stage.matrixWorld.clone().invert())
    turn = math.atan2(m.elements[8], m.elements[10])
    scale = math.hypot(m.elements[0], m.elements[1], m.elements[2])
    return Obj(matrix=m, yaw=turn, scale=scale, point=lambda p, *_: V(*p).applyMatrix4(m), direction=lambda d,
        *_: V(*d).transformDirection(m))

# ── The object's side of the clock ───────────────────────────────────────────
def readDrive(d, t, out):
    op = d.op
    local = t - d.at
    if op.kind == "custom":
        out.value = op.eval(local)
        out.handle = 0
    elif op.kind == "door":
        evalDoorAction(local, op.plan, op.state)
        out.value = op.state.angle
        out.handle = op.state.handle
    elif op.kind == "press":
        evalPress(local, op.plan, op.state)
        out.value = op.travel - op.state.depth if truthy(op.back) else op.sign * op.state.depth
        out.handle = 0
    else:
        evalLeaf(local, op.plan, op.state)
        out.value = op.state.position
        out.handle = 0
    return out

def durationOf(op):
    return op.plan.duration

# One channel per moving part: its plans in order, and the value it holds between them.
def makeChannels(drives):
    channels = []
    for d in sort(slice_of(drives), lambda a, b: a.at - b.at):
        key = f"{text(d.op.item.set)}/{text(d.op.slot)}"
        ch = next((c for c in channels if c.key == key), undefined)
        if not ch:
            channels.append((ch := Obj(key=key, part=d.op.item.id, set=d.op.set, name=d.op.item.set, slot=d.op.slot,
                turn=d.op.handle, list=[])))
        ch.list.append(d)
    return channels

_read = Obj(value=0, handle=0)

def readChannels(channels, t, values):
    handle = 0
    for i in range(len(channels)):
        list_ = channels[i].list
        k = 0
        while k < len(list_) - 1 and t >= list_[k + 1].at:
            k += 1
        readDrive(list_[k], t, _read)
        values[i].value = _read.value
        if abs(_read.handle) > abs(handle):
            handle = _read.handle
    return handle

def setChannels(channels, values, handle):
    for i in range(len(channels)):
        ch = channels[i]
        if ch.slot is None:
            ch.set(values[i].value)
        else:
            ch.set(ch.slot, values[i].value)
    for i in range(len(channels)):
        if channels[i].turn:
            channels[i].turn(handle)
            break

# Local transforms of everything a setter may move, to leave the object as it was found.
def rememberPose(object_):
    kept = []
    def fn(o, *_):
        if o.userData.nxDynamic:
            kept.append([o, o.position.clone(), o.quaternion.clone(), o.scale.clone()])
    object_.traverse(fn)
    def fn_2(*_):
        for o, p, q, s, *_ in kept:
            o.position.copy(p)
            o.quaternion.copy(q)
            o.scale.copy(s)
        object_.updateMatrixWorld(True)
    return fn_2

# ── Where a hand can take hold ───────────────────────────────────────────────
def handleFrame(object_, index, opts=undefined):
    """A place to touch, as `{ node, at, out, along }` in the node's own space: the point, the
    direction from the object to the hand, and the axis of the gripped section. `at` may be a
    function of time, for a hand that slides over a surface while it pushes.
    """
    opts = default(opts, Obj())
    shift = opts.shift
    if shift is undefined:
        shift = 0
    f = anchorsOf(object_).handle[index]
    along = f.x if f.kind == "ring" else f.y
    return Obj(node=f.node, at=[v + along[i] * shift for i, v in enumerate(f.origin)], out=f.z, along=along, frame=f)

def leafFrame(object_, part, opts):
    """A point on a hung leaf: `u` metres from the hinge line, `y` above its foot, on the `pull` or `push` face."""
    u, y, side = opts.u, opts.y, opts.side
    item = operationOf(object_).parts[part]
    hinge = anchorsOf(object_).hinge[item.index]
    s = sign(hinge.x[0])
    toward = sign(hinge.z[2])
    t = default(object_.userData.info.thickness, 0.04)
    z = 0 if side == "pull" else -toward * t
    def place(d=undefined, *_):
        return [s * d, y, z]
    return Obj(node=item.edge.node, at=(lambda time=undefined, *_: place(u(time))) if callable(u) else place(u), out=[0,
        0, toward if side == "pull" else -toward], along=[0, 1, 0], inward=[-s, 0, 0], frame=None)

def fixedFrame(point, out=undefined, along=undefined):
    """A fixed place in the stage, such as a wall or a spot in the air."""
    if out is undefined:
        out = [0, 0, 1]
    if along is undefined:
        along = [0, 1, 0]
    return Obj(node=None, at=point, out=out, along=along, frame=None)

_w = T.Matrix4()

def readFrame(f, t, toStage, rows, k):
    o = k * 12
    p = f.at(t) if callable(get(f, "at")) else get(f, "at")
    v = _fv.set(p[0], p[1], p[2])
    def put(d=undefined, q=undefined, *_):
        rows[o + q] = d.x
        rows[o + q + 1] = d.y
        rows[o + q + 2] = d.z
    if not get(f, "node"):
        put(v, 0)
        put(v.set(*get(f, "out")).normalize(), 3)
        put(v.set(*get(f, "along")).normalize(), 6)
        put(v.set(*(get(f, "inward") or get(f, "along"))).normalize(), 9)
        return
    get(f, "node").updateWorldMatrix(True, False)
    _w.multiplyMatrices(toStage, get(f, "node").matrixWorld)
    put(v.applyMatrix4(_w), 0)
    # A finger on a rocking switch keeps its own direction.
    if get(f, "steady"):
        get(f, "steady").updateWorldMatrix(True, False)
        _w.multiplyMatrices(toStage, get(f, "steady").matrixWorld)
    put(v.set(*get(f, "out")).transformDirection(_w), 3)
    put(v.set(*get(f, "along")).transformDirection(_w), 6)
    put(v.set(*(get(f, "inward") or get(f, "along"))).transformDirection(_w), 9)

_fv = V()

# ── The body's side of the clock ─────────────────────────────────────────────
FOOT_ROCK = freeze_data(Obj(stanceFraction=0.61, worldAdvance=False, heelStrikeAngle=0.28, ballLiftAngle=0.46,
    toePushAngle=0.14))

# Heel rise of a planted foot as the body passes ahead of it, turning about the pinned ball.
def heelRise(figure, foot, x, z=undefined, out=undefined):
    s = figure.dims.scale
    behind = (x - foot.x) * math.sin(foot.yaw) + (z - foot.z) * math.cos(foot.yaw)
    w = clamp(div(behind - 0.12 * s, 0.34 * s))
    if w <= 0:
        out.pitch = 0
        out.toe = 0
        out.rocker = 2
        return out
    r = evalReverseFoot((0.45 + 0.47 * w * w * (3 - 2 * w)) * 0.61, 1.36 * s, 0.05 * s,
        Obj(ankleHeight=figure.dims.ankle, heelZ=-RIG.heel * s, ballZ=RIG.ball * s, toeZ=RIG.toe * s), FOOT_ROCK)
    out.pitch = -r.footPitch
    out.toe = r.toeBend
    out.rocker = r.rocker
    return out

def footAt(figure, st, i=undefined):
    side = 1 if i else -1
    d = figure.dims.stance
    return Obj(x=st.x + side * d * math.cos(st.yaw), z=st.z - side * d * math.sin(st.yaw), yaw=st.yaw + side * 0.08)

STEP_MIN_TAKE = 0.45  # s per step (0.45..0.65 s real-life pace; clears 0.35 s at 24/30/60 fps)
STEP_MIN_REST = FOOT_STEP_LIMITS.minRest + 0.045  # 0.145 s: clears minRest at 24/30/60 fps
STEP_MIN_LEAD = 0.18  # s pre-step weight load
STEP_MIN_SETTLE = 0.18  # s post-step settle
STEP_MAX_LAT = 0.56  # m at 1.768 m: real-life side-step length (0.30..0.55 m) in 1 pair (2 steps)
STEP_MAX_PAIR = 0.58  # m at 1.768 m: combined lateral + turn arc per pair
STEP_MAX_FWD = 0.55  # m at 1.768 m: forward/back stride per step
STEP_MAX_TURN = 95 * DEG  # rad per 2-step pair
STEP_MAX_TURN3 = 148 * DEG  # rad for a 3-step pivot turn (stays <= 220 deg/s everyday heading rate)

# Smooth curve over `path` stances, used both by `createScript.rootAt` and by `makeSteps`.
def stepsCurve(path, seconds, ramp=undefined, t0=undefined):
    if ramp is undefined:
        ramp = 0.42
    if t0 is undefined:
        t0 = 0
    from_ = path[0]
    yaws = [from_.yaw]
    for i in range(1, len(path)):
        yaws.append(js_at(yaws, i - 1) + wrapAngle(path[i].yaw - js_at(yaws, i - 1)))
    pts = [V(p.x, 0, p.z) for p in path]
    still = all(p.distanceTo(pts[0]) < 1e-6 for p in pts)
    curve = None if still else T.LineCurve3(pts[0], pts[1]) if len(pts) == 2 else T.CatmullRomCurve3(pts, False,
        "centripetal")
    knots = [div(i, len(pts) - 1) for i, _ in enumerate(pts)]
    pathLen = 0
    if curve:
        lengths = curve.getLengths(200)
        pathLen = lengths[200]
        if len(pts) > 2:
            for i in range(1, len(pts) - 1):
                knots[i] = div(js_at(lengths, iround(div(200 * i, len(pts) - 1))), pathLen)
    def slope(j, *_):
        return 0 if j == 0 or j == len(knots) - 1 else div(yaws[j + 1] - js_at(yaws, j - 1), knots[j + 1] - js_at(knots,
            j - 1))
    def placeU(p, *_):
        u = clamp(p, 0, 1)
        i = 0
        while i < len(knots) - 2 and u > knots[i + 1]:
            i += 1
        h = knots[i + 1] - knots[i]
        v = clamp((u - knots[i]) / max(EPS, h))
        v2 = v * v
        v3 = v2 * v
        yaw = yaws[0] + (yaws[1] - yaws[0]) * u if len(knots) == 2 else (2 * v3 - 3 * v2 + 1) * yaws[i] + (v3 - 2 * v2
            + v) * h * slope(i) + (3 * v2 - 2 * v3) * yaws[i + 1] + (v3 - v2) * h * slope(i + 1)
        q = curve.getPointAt(u) if curve else pts[0]
        return Obj(x=q.x, z=q.z, yaw=yaw)
    latLen = 0
    totalTurn = 0
    prev = placeU(0)
    for i in range(1, 16 + 1):
        cur = placeU(div(i, 16))
        dx = cur.x - prev.x
        dz = cur.z - prev.z
        midYaw = 0.5 * (prev.yaw + cur.yaw)
        latLen += abs(dx * math.cos(midYaw) - dz * math.sin(midYaw))
        totalTurn += abs(cur.yaw - prev.yaw)
        prev = cur
    def place(time=undefined, *_):
        return placeU(evalCosCruise(clamp((time - t0) / max(EPS, seconds)), ramp))
    return Obj(placeU=placeU, place=place, pathLen=pathLen, latLen=latLen, totalTurn=totalTurn, end=path[len(path) - 1])

# Minimum step count and mode needed for `planFootSteps` to walk `path` at real-life pace.
# Short lateral/diagonal shifts use a 2-step lead-then-close pair; 95..148 deg turns use a 3-step
# pivot turn; longer forward/back paths use alternating strides.
def stepCountOf(figure, info, seconds=undefined):
    if seconds is undefined:
        seconds = 0
    s = figure.dims.scale
    effDist = info.pathLen + figure.dims.stance * info.totalTurn
    if info.totalTurn > STEP_MAX_TURN and info.totalTurn <= STEP_MAX_TURN3 and info.pathLen <= 0.58 * s:
        return Obj(mode="turn3", pairs=0, nSteps=3, stepDist=info.pathLen, turnStep=info.totalTurn)
    pairsMode = info.latLen > 0.55 * info.pathLen or info.totalTurn > 45 * DEG and info.totalTurn / max(0.1,
        div(info.pathLen, s)) > 95 * DEG or info.pathLen <= 0.55 * s
    if pairsMode:
        pairs = max(1, math.ceil(div(info.latLen, STEP_MAX_LAT * s) - 1e-6), math.ceil(div(effDist,
            STEP_MAX_PAIR * s) - 1e-6), math.ceil(div(info.totalTurn, STEP_MAX_TURN) - 1e-6))
        return Obj(mode="pairs", pairs=pairs, nSteps=2 * pairs, stepDist=info.pathLen / pairs,
            turnStep=info.totalTurn / pairs)
    nSteps = max(2, math.ceil(div(effDist, STEP_MAX_FWD * s) - 1e-6) + 1, math.ceil(div(info.totalTurn,
        55 * DEG) - 1e-6) + 1)
    # Long curved walks paced to a moving object (e.g. a revolving door) keep short steps at a cadence of ~0.7 s.
    if info.pathLen > 0.70 * s and seconds > 2.8:
        nSteps = max(nSteps, iround((seconds - STEP_MIN_LEAD - STEP_MIN_SETTLE) / 0.7))
    return Obj(mode="alt", pairs=0, nSteps=nSteps, stepDist=info.pathLen / max(1, nSteps - 1),
        turnStep=info.totalTurn / max(1, nSteps - 1))

# Step take in 0.45..0.65 s scaled to stride length and turn angle so everyday heading/root limits hold.
def minStepTake(stepDist=undefined, turnStep=undefined, scale=undefined):
    if stepDist is undefined:
        stepDist = 0
    if turnStep is undefined:
        turnStep = 0
    if scale is undefined:
        scale = 1
    return max(STEP_MIN_TAKE, min(0.65, max(0.34 + 0.55 * (stepDist / max(0.5, scale)),
        math.sqrt(5.7735 * 0.5 * stepDist / 2.8))), div(1.875 * 0.5 * turnStep, 155 * DEG))

def minStepsDuration(nSteps, stepDist=undefined, turnStep=undefined, scale=undefined):
    if stepDist is undefined:
        stepDist = 0
    if turnStep is undefined:
        turnStep = 0
    if scale is undefined:
        scale = 1
    return STEP_MIN_LEAD + STEP_MIN_SETTLE + nSteps * minStepTake(stepDist, turnStep,
        scale) + (nSteps - 1) * STEP_MIN_REST

# Smallest ankle/ball distance between two foot placements (m).
def feetPairGap(a, b, ballLen):
    least = math.inf
    for ia in [0, ballLen]:
        for ib in [0, ballLen]:
            d = math.hypot(a.x + ia * math.sin(a.yaw) - b.x - ib * math.sin(b.yaw),
                a.z + ia * math.cos(a.yaw) - b.z - ib * math.cos(b.yaw))
            if d < least:
                least = d
    return least

# Steps in any direction planned with `planFootSteps` from `foot_steps.js`: feet lift one at a
# time (>= 0.35 s, >= 0.10 s both down between steps), weight shifts over the standing foot, and
# ankles stay clear while passing. Straight walking stays with `planWalk`.
def makeSteps(figure, spec, t0, feet0):
    path, seconds, ramp = fields(spec, path=undefined, seconds=undefined, ramp=0.42)
    from_ = path[0]
    to = path[len(path) - 1]
    s = figure.dims.scale
    ballLen = 0.12 * s
    info = stepsCurve(path, seconds, ramp, t0)
    base = figure.restPose(Obj(x=from_.x, y=0, z=from_.z, yaw=from_.yaw))
    for i in range(2):
        base.feet[i].pos = [feet0[i].x, 0, feet0[i].z]
        base.feet[i].yaw = feet0[i].yaw
        base.feet[i].planted = True

    def buildList(mode, pairs, nSteps, stepDist, turnStep, dur, flipLead=undefined):
        if flipLead is undefined:
            flipLead = False
        baseTake = minStepTake(stepDist, turnStep, s)
        minDur = minStepsDuration(nSteps, stepDist, turnStep, s)
        extra = max(0, dur - minDur)
        lead = min(0.28, STEP_MIN_LEAD + extra * 0.08)
        settle = min(0.30, STEP_MIN_SETTLE + extra * 0.08)
        used = lead + settle
        avail = max(nSteps * baseTake + (nSteps - 1) * STEP_MIN_REST, dur - used)
        scaleT = div(avail, nSteps * baseTake + (nSteps - 1) * STEP_MIN_REST)
        take = baseTake * scaleT
        rest = STEP_MIN_REST * scaleT
        curFoot = [Obj(x=feet0[0].x, z=feet0[0].z, yaw=feet0[0].yaw), Obj(x=feet0[1].x, z=feet0[1].z, yaw=feet0[1].yaw)]
        def targetFoot(foot, st, extraW=0):
            side = 1 if foot else -1
            d = figure.dims.stance + extraW
            f = Obj(x=st.x + side * d * math.cos(st.yaw), z=st.z - side * d * math.sin(st.yaw),
                yaw=st.yaw + side * 0.08)
            return Obj(x=f.x, z=f.z, yaw=curFoot[foot].yaw + wrapAngle(f.yaw - curFoot[foot].yaw))
        list_ = []
        curT = lead
        if mode == "turn3":
            st0 = info.placeU(0)
            stMid = info.placeU(0.55)
            stEnd = info.placeU(1)
            dYaw = stEnd.yaw - st0.yaw
            near = 1 if dYaw >= 0 else 0
            if flipLead:
                near = 1 - near
            far = 1 - near
            f1 = targetFoot(near, stMid, 0.055 * s)
            f2 = targetFoot(far, stEnd, 0)
            f3 = targetFoot(near, stEnd, 0)
            t1 = max(STEP_MIN_TAKE, take * 0.88)
            t2 = max(minStepTake(stepDist, abs(dYaw), s), take * 1.08)
            t3 = max(STEP_MIN_TAKE, take * 0.86)
            list_.extend([Obj(foot=near, at=curT, take=t1, x=f1.x, z=f1.z, yaw=f1.yaw, ball=False), Obj(foot=far,
                at=curT + t1 + rest, take=t2, x=f2.x, z=f2.z, yaw=f2.yaw, ball=False), Obj(foot=near,
                at=curT + t1 + rest + t2 + rest, take=t3, x=f3.x, z=f3.z, yaw=f3.yaw, ball=False)])
        elif mode == "pairs":
            prevSt = info.placeU(0)
            for j in irange(pairs):
                st = info.placeU(div(j + 1, pairs))
                f0 = targetFoot(0, st)
                f1 = targetFoot(1, st)
                gap0 = feetPairGap(f0, curFoot[1], ballLen)
                gap1 = feetPairGap(f1, curFoot[0], ballLen)
                dYaw = st.yaw - prevSt.yaw
                leadFoot = undefined
                if abs(gap0 - gap1) > 0.008 * s:
                    leadFoot = 0 if gap0 > gap1 else 1
                elif abs(dYaw) > 0.05:
                    leadFoot = 1 if dYaw > 0 else 0
                else:
                    leadFoot = default(spec.first, j % 2)
                if flipLead:
                    leadFoot = 1 - leadFoot
                trailFoot = 1 - leadFoot
                fLead = f1 if leadFoot else f0
                fTrail = f1 if trailFoot else f0
                dx = st.x - prevSt.x
                dz = st.z - prevSt.z
                ball = abs(dYaw) > 25 * DEG and math.hypot(dx, dz) < 0.15 * s
                list_.extend([Obj(foot=leadFoot, at=curT, take=take, x=fLead.x, z=fLead.z, yaw=fLead.yaw, ball=False),
                    Obj(foot=trailFoot, at=curT + take + rest, take=take, x=fTrail.x, z=fTrail.z, yaw=fTrail.yaw,
                    ball=ball)])
                js_put(curFoot, leadFoot, fLead)
                js_put(curFoot, trailFoot, fTrail)
                curT += 2 * (take + rest)
                prevSt = st
        else:
            st1 = info.placeU(div(1, nSteps - 1))
            gap0 = feetPairGap(targetFoot(0, st1), curFoot[1], ballLen)
            gap1 = feetPairGap(targetFoot(1, st1), curFoot[0], ballLen)
            first = ((0 if gap0 > gap1 else 1) if abs(gap0 - gap1) > 0.008 * s
                else 0) if nil(spec.first) else spec.first
            if flipLead:
                first = 1 - first
            # feet a little apart, on a tight arc or where asked, so that the legs pass
            room = ((0.016 if info.totalTurn > 100 * DEG else 0) if nil(spec.wide) else spec.wide) * s
            for k in irange(nSteps):
                foot = rem(first + k, 2)
                u = 1 if k >= nSteps - 2 else div(k + 1, nSteps - 1)
                st = info.placeU(u)
                f = targetFoot(foot, st, room if k < nSteps - 2 else 0)
                list_.append(Obj(foot=foot, at=curT, take=take, x=f.x, z=f.z, yaw=f.yaw, ball=False))
                js_put(curFoot, foot, f)
                curT += take + rest
        return Obj(list=list_, lead=lead, settle=settle)

    baseMode = stepCountOf(figure, info, seconds)
    effDist = info.pathLen + figure.dims.stance * info.totalTurn
    pFallback = max((baseMode.pairs or 1) + 1, math.ceil(div(info.latLen, STEP_MAX_LAT * s)), math.ceil(div(effDist,
        STEP_MAX_PAIR * s)), math.ceil(div(info.totalTurn, STEP_MAX_TURN)))
    tries = [merge(baseMode, flip=False), merge(baseMode, flip=True), Obj(mode="pairs", pairs=pFallback,
        nSteps=2 * pFallback, stepDist=div(info.pathLen, pFallback), turnStep=div(info.totalTurn, pFallback),
        flip=False), Obj(mode="pairs", pairs=pFallback + 1, nSteps=2 * (pFallback + 1), stepDist=div(info.pathLen,
        pFallback + 1), turnStep=div(info.totalTurn, pFallback + 1), flip=False)]
    fsPlan = None
    lastErr = None
    for tr in tries:
        dur = max(seconds, minStepsDuration(tr.nSteps, tr.stepDist, tr.turnStep, s))
        src = buildList(tr.mode, tr.pairs, tr.nSteps, tr.stepDist, tr.turnStep, dur, tr.flip)
        list_, lead, settle = src.list, src.lead, src.settle
        # The outer foot of a pivot turn must not have to stride further than a real step.
        if tr.mode == "turn3" and math.hypot(list_[1].x - feet0[list_[1].foot].x,
                list_[1].z - feet0[list_[1].foot].z) > STEP_MAX_FWD * s:
            continue
        try:
            fsPlan = planFootSteps(figure, base, list_, Obj(lead=max(0.32, lead), settle=settle, chestLead=0,
                headLead=0, legRoom=0.006))
            break
        except Error as err:
            if not isinstance(err, RangeError):
                raise err
            lastErr = err
    if not fsPlan:
        raise lastErr
    endFeet = [footAt(figure, to, 0), footAt(figure, to, 1)]
    return Obj(t0=t0, t1=t0 + seconds, place=info.place, fsPlan=fsPlan, end=to, endFeet=endFeet)

# Lays the body phases end to end and samples them.
def buildBody(figure, phases, n):
    d = figure.dims
    s = d.scale
    def zero(*_):
        return Float64Array(n)
    B = Obj(x=zero(), y=zero(), z=zero(), yaw=zero(), hip=[zero(undefined, i) for i in range(6)], spine=[zero(undefined,
        i) for i in range(9)], head=[zero(undefined, i) for i in range(3)], garment=[zero(), zero()],
        feet=[[zero(undefined, i) for i in range(11)] for _ in [0, 1]], free=[[zero(undefined,
        i) for i in range(5)] for _ in [0, 1]], walking=zero(), stepping=zero())
    rest = figure.restPose(Obj(x=0, z=0, yaw=0))
    # Where a free hand hangs, `hip` high: beside the cloth of a dressed figure, as at rest.
    def hanging(root, i, hip):
        x, y, z = js_take(rest.hands[i].pos, 3)
        return rootPoint(root, x, y + hip - d.hipRest, z) if figure.garments else rootPoint(root,
            (1 if i else -1) * 0.206 * figure.build * s, hip - 0.246 * s, 0.052 * s)
    foot = Obj(x=0, y=0, z=0, yaw=0, pitch=0, toe=0, planted=1, rocker=2, kx=0, ky=0, kz=0)
    stepBuf = createPoseBuffer()
    marks = []
    last = None
    feet = None
    t0 = 0
    def put(k=undefined, f=undefined, i=undefined, *_):
        q = B.feet[i]
        q[0][k] = f.x
        q[1][k] = f.y
        q[2][k] = f.z
        q[3][k] = f.yaw
        q[4][k] = f.pitch
        q[5][k] = f.toe
        q[6][k] = f.planted
        q[7][k] = f.rocker
        q[8][k] = f.kx or 0
        q[9][k] = f.ky or 0
        q[10][k] = f.kz or 0
    for phase in phases:
        span = phase.seconds
        i0 = iround(t0 * PLAN_RATE)
        i1 = min(n - 1, iround((t0 + span) * PLAN_RATE))
        marks.append(Obj({"kind": "walk" if phase.walk else "steps" if truthy(phase.steps) else "stand", "from": t0,
            "to": t0 + span}))
        if phase.walk:
            plan = phase.walk.plan
            for k in irange(i0, i1, last=True):
                p = plan.pose(clamp(plan.startFrame + (k * DT - t0) * 60, plan.startFrame, plan.endFrame))
                js_put(B.x, k, p.root.x)
                js_put(B.z, k, p.root.z)
                B.yaw[k] = p.root.yaw
                js_put(B.y, k, p.root.y if truthy(p.root.y) else 0)
                B.walking[k] = 1
                for j, key in enumerate(["dx", "dy", "dz", "pitch", "yaw", "roll"]):
                    B.hip[j][k] = p.hips[key]
                sd = p.spineDistribution
                if sd:
                    for j, seg in enumerate(["lumbar", "thoracic", "cervical"]):
                        B.spine[3 * j][k] = sd[seg].pitch
                        B.spine[3 * j + 1][k] = sd[seg].yaw
                        B.spine[3 * j + 2][k] = sd[seg].roll
                else:
                    for j in range(9):
                        B.spine[j][k] = 0
                B.head[0][k] = p.head.pitch
                B.head[1][k] = p.head.yaw
                B.head[2][k] = p.head.roll
                B.garment[0][k] = default(get(p.garmentLag, "trailPitch"), 0)
                B.garment[1][k] = default(get(p.garmentLag, "lateralWhip"), 0)
                for i in range(2):
                    f = p.feet[i]
                    kn = f.knee
                    put(k, Obj(x=f.pos[0], y=f.pos[1], z=f.pos[2], yaw=f.yaw, pitch=f.pitch or 0, toe=f.toeBend or 0,
                        planted=1 if f.planted else 0, rocker=(2 if f.planted else 0) if nil(f.rocker) else f.rocker,
                        kx=js_at(kn, 0) if truthy(kn) else 0, ky=js_at(kn, 1) if truthy(kn) else 0, kz=js_at(kn,
                        2) if truthy(kn) else 0), i)
                    h = p.hands[i]
                    B.free[i][0][k] = h.pos[0]
                    B.free[i][1][k] = h.pos[1]
                    B.free[i][2][k] = h.pos[2]
                    B.free[i][3][k] = h.swivel or 0
                    B.free[i][4][k] = h.roll or 0
            e = plan.pose(plan.endFrame)
            last = stance(e.root.x, e.root.z, e.root.yaw)
            feet = [Obj(x=f.pos[0], z=f.pos[2], yaw=f.yaw) for f in e.feet]
        elif truthy(phase.steps):
            if not last:
                st = phase.steps.path[0]
                last = st
                feet = [footAt(figure, st, 0), footAt(figure, st, 1)]
            go = phase.steps.go or makeSteps(figure, merge(phase.steps, seconds=span), t0, feet)
            fsPlan = go.fsPlan
            for k in irange(i0, i1, last=True):
                p = fsPlan.pose(clamp((k * DT - t0) / max(EPS, span) * fsPlan.duration, 0, fsPlan.duration), stepBuf)
                js_put(B.x, k, p.root.x)
                js_put(B.z, k, p.root.z)
                B.yaw[k] = p.root.yaw
                js_put(B.y, k, p.root.y if truthy(p.root.y) else 0)
                B.walking[k] = 0
                B.stepping[k] = 1
                for j, key in enumerate(["dx", "dy", "dz", "pitch", "yaw", "roll"]):
                    B.hip[j][k] = p.hips[key]
                for j in range(9):
                    B.spine[j][k] = 0
                for j in range(3):
                    B.head[j][k] = 0
                B.garment[0][k] = 0
                B.garment[1][k] = 0
                for i in range(2):
                    f = p.feet[i]
                    put(k, Obj(x=f.pos[0], y=f.pos[1], z=f.pos[2], yaw=f.yaw, pitch=f.pitch or 0, toe=f.toeBend or 0,
                        planted=1 if f.planted else 0, rocker=(2 if f.planted else 0) if nil(f.rocker) else f.rocker,
                        kx=0, ky=0, kz=0), i)
                    h = hanging(p.root, i, B.hip[1][k])
                    for j in range(3):
                        B.free[i][j][k] = h[j]
                    B.free[i][3][k] = rest.hands[i].swivel
                    B.free[i][4][k] = rest.hands[i].roll
            last = go.end
            feet = go.endFeet
        else:
            if not last:
                st = phase.stand
                last = st
                feet = [footAt(figure, st, 0), footAt(figure, st, 1)]
            at = last
            for k in irange(i0, i1, last=True):
                js_put(B.x, k, at.x)
                js_put(B.z, k, at.z)
                B.yaw[k] = at.yaw
                js_put(B.y, k, 0)
                B.walking[k] = 0
                for j in range(6):
                    B.hip[j][k] = 0
                for j in range(9):
                    B.spine[j][k] = 0
                for j in range(3):
                    B.head[j][k] = 0
                B.garment[0][k] = 0
                B.garment[1][k] = 0
                B.hip[1][k] = d.hipRest
                for i in range(2):
                    heelRise(figure, feet[i], at.x, at.z, foot)
                    put(k, merge(feet[i], y=0, pitch=foot.pitch, toe=foot.toe, planted=1, rocker=2, kx=0, ky=0, kz=0),
                        i)
                    h = hanging(at, i, B.hip[1][k])
                    for j in range(3):
                        B.free[i][j][k] = h[j]
                    B.free[i][3][k] = rest.hands[i].swivel
                    B.free[i][4][k] = rest.hands[i].roll
        t0 += span
    # The heading runs on through +-180 degrees instead of jumping.
    for a in [B.yaw, B.feet[0][3], B.feet[1][3]]:
        for k in irange(1, n):
            js_put(a, k, js_at(a, k - 1) + wrapAngle(a[k] - js_at(a, k - 1)))
    # Someone at a door stands as tall as at rest, as far as both shoes allow; a walk rides lower.
    # `planFootSteps` already sets the pelvis height for `steps` phases, so leave stepping heights untouched.
    tall = d.hipRest
    want = Float64Array(n)
    for k in irange(1, n - 1):
        if js_at(B.stepping, k):
            continue
        speed = math.hypot(B.x[k + 1] - js_at(B.x, k - 1), B.z[k + 1] - js_at(B.z,
            k - 1)) * PLAN_RATE / 2 if js_at(B.walking, k) else 0
        want[k] = max(0, tall - B.hip[1][k]) * (1 - minJerk(speed / 0.45))
    rise = smooth(want, 0.24 * PLAN_RATE)
    over0 = Float64Array(n)
    for k in irange(n):
        rise[k] *= minJerk(k * DT / 0.6) * minJerk((n - 1 - k) * DT / 0.6) * (1 - B.stepping[k])
        B.hip[1][k] += rise[k]
        over0[k] = max(0, min(rise[k], B.hip[1][k] - legRoom(figure, B, k)))
    back = over(over0, 0.16 * PLAN_RATE)
    for k in irange(n):
        down = min(back[k], rise[k])
        B.hip[1][k] -= down
        for i in range(2):
            B.free[i][1][k] += rise[k] - down
    B.marks = marks
    B.end = last
    B.endFeet = feet
    return B

# ── Pose arithmetic ──────────────────────────────────────────────────────────
_e = T.Euler(0, 0, 0, "YXZ")
_q = T.Quaternion()
_ma = T.Matrix4()
_mb = T.Matrix4()
_pv = V()
_sv = V()

# Stage matrix of the thorax at sample `k`, as `applyPose` builds it.
def thoraxAt(figure, B, k, out):
    s = figure.dims.scale
    _e.set(0, B.yaw[k], 0, "YXZ")
    out.compose(_pv.set(B.x[k], B.y[k], B.z[k]), _q.setFromEuler(_e), _sv.set(s, s, s))
    _e.set(B.hip[3][k], B.hip[4][k], B.hip[5][k], "YXZ")
    out.multiply(_ma.compose(_pv.set(div(B.hip[0][k], s), div(B.hip[1][k], s), div(B.hip[2][k], s)),
        _q.setFromEuler(_e), _sv.set(1, 1, 1)))
    _e.set(B.spine[0][k], B.spine[1][k], B.spine[2][k], "YXZ")
    out.multiply(_ma.makeRotationFromEuler(_e))
    _e.set(B.spine[3][k], B.spine[4][k], B.spine[5][k], "YXZ")
    return out.multiply(_ma.makeRotationFromEuler(_e).setPosition(0, RIG.lumbarY, 0))

def shoulderAt(figure, B, k, i, out):
    return out.set(div((1 if i else -1) * figure.dims.shoulderX, figure.dims.scale), RIG.shoulderY - RIG.lumbarY,
        0).applyMatrix4(thoraxAt(figure, B, k, _mb))

def headAt(figure, B, k, out):
    return out.set(0, RIG.cervicalY + RIG.headFromCervicalY, 0.008).applyMatrix4(thoraxAt(figure, B, k, _mb))

# Highest the pelvis can be with both shoes where they are.
def legRoom(figure, B, k, share=0.9965):
    d = figure.dims
    s = d.scale
    reach = d.legReach * share
    yaw = B.yaw[k] + B.hip[4][k]
    cs = math.cos(yaw)
    sn = math.sin(yaw)
    px = B.x[k] + B.hip[0][k] * math.cos(B.yaw[k]) + B.hip[2][k] * math.sin(B.yaw[k])
    pz = B.z[k] - B.hip[0][k] * math.sin(B.yaw[k]) + B.hip[2][k] * math.cos(B.yaw[k])
    best = math.inf
    for i in range(2):
        fx, fy, fz, fyaw, p, toe = js_take([B.feet[i][j][k] for j in [0, 1, 2, 3, 4, 5]], 6)
        side = 1 if i else -1
        pivot = RIG.ball * s if p > 0 else -RIG.heel * s if p < 0 else 0
        fore = max(0, p - toe)
        ahead = pivot - pivot * math.cos(p) + d.ankle * math.sin(p) + (0.073 * s * (1 - math.cos(fore)) if fore > 1e-6
            else 0)
        up = d.ankle * math.cos(p) + pivot * math.sin(p) + (0.073 * s * math.sin(fore) if fore > 1e-6 else 0)
        flat = math.hypot(fx + math.sin(fyaw) * ahead - px - side * RIG.hipX * s * cs,
            fz + math.cos(fyaw) * ahead - pz + side * RIG.hipX * s * sn)
        tilt = side * RIG.hipX * s * math.sin(B.hip[5][k])
        best = min(best, fy + up + math.sqrt(max(0.01, reach * reach - flat * flat)) - tilt)
    return best

PITCH = 0
YAW = 1
ROLL = 2

def bendTrunk(B, k, axis, a):
    low, high = js_take([0.42, 0.58] if axis == PITCH else [0.14, 0.86] if axis == YAW else [0.35, 0.65], 2)
    B.spine[axis][k] += low * a
    B.spine[3 + axis][k] += high * a

# ── Grips ────────────────────────────────────────────────────────────────────
_X = V()
_Y = V()
_Z = V()
_n = V()
_a = V()
_hint = V()
_from = V()
_mb2 = T.Matrix4()
_mc = T.Matrix4()

# Hand orientation on a contact. `f` is the direction of the forearm: a bar leaves the hand free
# to turn about its axis and a knob to approach from anywhere, so the wrist stays near straight.
#   bar     the section runs across the palm, which faces `palm`
#   knob    fingers past the rim; the frame's own axis carries the turn of the wrist
#   pinch   fingertips at a small knob or a thing to pick up, by the axes `fit` of its grasp
#   palm    flat on a surface with the fingers up
#   finger  the index meets the surface a little from below, on the soft side of its tip
#   edge    fingers along one face of a leaf, thumb on the other
BAR_SLANT = 0.5  # rad

def gripTurn(grip, side, rows, k, f, out):
    o = k * 12
    _n.set(rows[o + 3], rows[o + 4], rows[o + 5])
    _a.set(rows[o + 6], rows[o + 7], rows[o + 8])
    if grip.kind == "palm":
        _Z.copy(f).addScaledVector(_n, -f.dot(_n)).addScaledVector(UP, default(grip.tilt, 0.55))
        if grip.aside:
            _Z.addScaledVector(_a.set(*grip.aside), 1)
        _Z.addScaledVector(_n, -_Z.dot(_n))
        if _Z.lengthSq() < 1e-6:
            _Z.copy(UP).addScaledVector(_n, -UP.dot(_n))
        _Z.normalize()
        # The heel of the hand stands off, so the wrist and its cuff stay clear of the surface.
        c = math.cos(default(grip.pitch, 0))
        q = math.sin(default(grip.pitch, 0))
        _Y.copy(_n).multiplyScalar(c).addScaledVector(_Z, q)
        _Z.multiplyScalar(c).addScaledVector(_n, -q)
        _X.crossVectors(_Y, _Z)
    elif grip.kind == "edge":
        # Fingers lie along one face of the leaf and point toward its hinge, thumb on the other.
        _Z.set(rows[o + 9], rows[o + 10], rows[o + 11])
        _X.copy(_a).multiplyScalar(default(grip.thumb, 1))
        _Z.addScaledVector(_X, -_Z.dot(_X)).normalize()
        _Y.crossVectors(_Z, _X)
    elif grip.kind == "finger":
        # Along the forearm in plan, rising at a set angle so the soft side of the tip lands.
        _Z.copy(_n).multiplyScalar(-1).addScaledVector(f, default(grip.follow, 0.5)).setY(0).normalize()
        c = math.cos(default(grip.rise, 0))
        _Z.multiplyScalar(c).setY(math.sin(default(grip.rise, 0)))
        _Y.copy(UP).addScaledVector(_Z, -_Z.y).normalize()
        if grip.roll:
            _Y.applyAxisAngle(_Z, -grip.roll if side else grip.roll)
        _X.crossVectors(_Y, _Z)
    elif grip.kind == "pinch":
        # Fingertips straight at the object, as the grasp was fitted; round that axis the hand lies along
        # the forearm, and tips after it as far as the fingertips allow.
        m = -1 if side else 1
        _from.set(m * grip.fit.palm[0], grip.fit.palm[1], grip.fit.palm[2])
        _hint.set(-_from.x * _from.z, -_from.y * _from.z, 1 - _from.z * _from.z).normalize()
        _mc.makeBasis(_X.crossVectors(_from, _hint), _from, _hint).transpose()
        _Z.copy(f).addScaledVector(_n, -f.dot(_n)).addScaledVector(UP, -0.12)
        _Z.addScaledVector(_n, -_Z.dot(_n)).normalize()
        _mb2.makeBasis(_X.crossVectors(_n, _Z), _n, _Z).multiply(_mc)
        out.setFromRotationMatrix(_mb2)
        tip = 0.75 * math.tanh(max(0, math.asin(clamp(-f.dot(_n), -1, 1))) / 0.9)
        return out.premultiply(_q.setFromAxisAngle(_X, tip)).normalize()
    elif grip.kind == "knob":
        _Z.copy(_n).multiplyScalar(-1).addScaledVector(f, default(grip.follow, 0.5)).normalize()
        _hint.copy(_a)
        if grip.roll:
            _hint.applyAxisAngle(_n, grip.roll)
        _Y.copy(_hint).addScaledVector(_Z, -_hint.dot(_Z)).normalize()
        _X.crossVectors(_Y, _Z)
    else:
        _Z.copy(_n).multiplyScalar(-(1 - default(grip.follow, 0.55))).addScaledVector(f, default(grip.follow, 0.55))
        _Z.addScaledVector(_a, -_Z.dot(_a)).normalize()
        _hint.set(*grip.palm)
        _X.copy(_a)
        _Y.crossVectors(_Z, _X)
        if _Y.dot(_hint) > 0:
            _X.multiplyScalar(-1)
            _Y.multiplyScalar(-1)
        # Fingers hook over a bar at a slant as readily as square to it, which spares the wrist.
        slant = math.atan2(f.dot(_X), max(0.05, f.dot(_Z)))
        give = default(grip.slant, BAR_SLANT)
        turn = give * math.tanh(div(slant, give))
        _Z.multiplyScalar(math.cos(turn)).addScaledVector(_X, math.sin(turn))
        _X.crossVectors(_Y, _Z)
    return out.setFromRotationMatrix(_ma.makeBasis(_X, _Y, _Z)).normalize()

# Share of the hanging elbow plane a contact keeps; the rest lets `swivel` place the elbow.
def carryOf(c, t):
    return c.carry(t) if callable(get(c, "carry")) else default(get(c, "carry"), 1)

def contactOf(figure, shape=undefined, side=undefined, out=undefined):
    """Point of a hand shape that lands on its target, in the hand frame of the given side."""
    c = (shape.contact if truthy(shape.contact) else shape.grasp) if figure.hands[side].articulated else shape.grasp
    return out.set((-1 if side else 1) * c[0] if figure.hands[side].articulated else c[0], c[1], c[2])

# ── Planning ─────────────────────────────────────────────────────────────────
def need(ok, message, *_):
    if not ok:
        raise RangeError(f"planInteraction: {text(message)}")

def walkPhase(figure, waypoints, opts=undefined):
    """Walk phase from `planWalk`, using natural upright leg-driven cadence."""
    startYaw, endYaw, pace, seconds, cruise, lift = fields(opts, startYaw=None, endYaw=None, pace=1.1, seconds=None,
        cruise=0.3, lift=0.075)
    length = 0
    for i in range(1, len(waypoints)):
        length += math.hypot(waypoints[i][0] - js_at(waypoints, i - 1)[0], waypoints[i][1] - js_at(waypoints, i - 1)[1])
    time = max(1.0, planWalkDuration(length, Obj(height=figure.dims.height, pace=pace,
        cruise=cruise))) if nil(seconds) else seconds
    plan = planWalk(figure, Obj(waypoints=waypoints, startYaw=startYaw, endYaw=endYaw, startFrame=0, endFrame=max(12,
        iround(time * 60)), cruise=cruise, lift=lift, exactPath=True))
    return Obj(walk=Obj(plan=plan), seconds=plan.endFrame / 60)

def planInteraction(figure, object_, opts):
    """Plans a choreography. See the head of this file for the fields of `spec`; `seconds` defaults to
    the end of the last movement plus a short settle. Throws when an arm cannot reach a contact.
    """
    name, drives, body, lean, gaze, hands, seconds, breath, events, reachShare, settle = fields(opts,
        name="interaction", drives=[], body=undefined, lean=[], gaze=[], hands=[[], []], seconds=None, breath=1,
        events=Obj(), reachShare=0.955, settle=0.25)
    need(undefined if nil(body) else len(body), "the body needs at least one phase")
    bodySpan = fold(body, lambda t, p: t + p.seconds, 0)
    total = max([bodySpan, *[d.at + durationOf(d.op) for d in drives], *[h.to + default(h.retreat,
        0.6) for h in js_flat(hands)]]) + settle if nil(seconds) else seconds
    n = math.ceil(total * PLAN_RATE - 1e-6) + 1
    total = (n - 1) * DT
    s = figure.dims.scale
    phases = [*body, Obj(stand=None, seconds=total - bodySpan + DT)] if bodySpan < total else body
    B = buildBody(figure, phases, n)
    shoulder = [V(), V()]
    plainHipX = Float64Array(B.hip[0])
    plainHipZ = Float64Array(B.hip[2])
    def fn(i):
        arr = Float64Array(n * 3)
        for k in range(n):
            shoulderAt(figure, B, k, i, shoulder[0])
            arr[3 * k] = shoulder[0].x
            arr[3 * k + 1] = shoulder[0].y
            arr[3 * k + 2] = shoulder[0].z
        return arr
    plainSh = [fn(v) for v in [0, 1]]

    # Object: run it once and note where every contact goes.
    channels = makeChannels(drives)
    values = [Obj(part=c.part, set=c.name, slot=c.slot, value=0) for c in channels]
    toStage = T.Matrix4()
    stage = figure.root.parent
    if stage:
        stage.updateWorldMatrix(True, False)
        toStage.copy(stage.matrixWorld).invert()
    contacts = js_flat([[merge(Obj(reach=0.7, retreat=0.6, clear=0.05, lift=0.02), h, side=side,
        shape=resolveHandShape(h.shape)) for h in list_] for side, list_ in enumerate(hands)])
    def fn_2(*_):
        pass
    restore = rememberPose(object_) if object_ else fn_2
    frames = [*Set([c.frame for c in contacts])]
    rows = Map([[f, Float64Array(n * 12)] for f in frames])
    try:
        if object_:
            object_.updateWorldMatrix(True, False)
        for k in range(n):
            handle = readChannels(channels, k * DT, values)
            setChannels(channels, values, handle)
            for f_2 in frames:
                readFrame(f_2, k * DT, toStage, rows.get(f_2), k)
    finally:
        restore()

    # Layered trunk and pelvis movement.
    stepW = smooth(over(B.stepping, 0.22 * PLAN_RATE), 0.16 * PLAN_RATE)
    CH = Obj(pitch=0, yaw=1, roll=2)
    for l in lean:
        for k in range(n):
            a = l.amount * swell(k * DT, l.at)
            if a == 0:
                continue
            if js_has(CH, l.channel):
                bendTrunk(B, k, CH[l.channel], a)
            elif l.channel == "aside":
                B.hip[0][k] += a * s * (1 - stepW[k])
            elif l.channel == "ahead":
                B.hip[2][k] += a * s * (1 - stepW[k])
            elif l.channel == "bow":
                B.hip[3][k] += a
            elif l.channel == "hipYaw":
                B.hip[4][k] += a
            elif l.channel == "tilt":
                B.hip[5][k] += a
            elif l.channel == "sink":
                B.hip[1][k] -= a * s * (1 - stepW[k])
            else:
                need(False, f"unknown lean channel \"{text(l.channel)}\"")
    chest = Float64Array(n)
    for k in range(n):
        t = k * DT
        w = breath * minJerk(t / 0.5) * minJerk((total - t) / 0.5)
        chest[k] = 0.0035 * s * w * (1 - math.cos(tau * t / 3.9)) * 0.5
        B.hip[0][k] += 0.0028 * s * w * math.sin(tau * t / 5.3) * (1 - B.walking[k]) * (1 - stepW[k])

    # Free arms hang from shoulders that have moved, a moment behind them.
    hang = [[Float64Array(n) for _ in [0, 1, 2]] for _ in [0, 1]]
    freeOf = [[Float64Array(B.free[i][j]) for j in [0, 1, 2]] for i in [0, 1]]
    def settleArms():
        for i in range(2):
            sh0 = plainSh[i]
            for k in range(n):
                shoulderAt(figure, B, k, i, shoulder[0])
                hang[i][0][k] = shoulder[0].x - sh0[3 * k]
                hang[i][1][k] = shoulder[0].y - sh0[3 * k + 1]
                hang[i][2][k] = shoulder[0].z - sh0[3 * k + 2]
            for j in range(3):
                soft = smooth(hang[i][j], 0.11 * PLAN_RATE)
                for k in range(n):
                    freeOf[i][j][k] = B.free[i][j][k] + js_at(soft, max(0, k - 6))

    # ── Hands ──
    plans = [sort([c for c in contacts if c.side == side], lambda a, b: a["from"] - b["from"]) for side in [0, 1]]

    # ── Hand shapes ──
    relaxed = resolveHandShape("relaxed")
    shapeBuffer = createHandShapeBuffer()
    warnings = []
    def fmtS(v, span=undefined):
        if span is undefined:
            span = math.inf
        return (fixed(v, 4) if v > 0 and v < 0.001 else fixed(v, 3)) if span < 0.01 or v > 0 and v < 0.01 else fixed(v,
            2)
    def fn_3(side):
        handName = "left" if side else "right"
        list_ = plans[side]
        items = []
        for i in range(len(list_)):
            c = list_[i]
            prev = js_at(items, i - 1) or None
            before = prev.c if prev else None
            need(is_finite(c["from"]) and is_finite(c.to) and c.to >= c["from"],
                f"{handName} hand contact ends at {fmtS(number(c.to), abs(c.to - c["from"]))} s before it begins at {fmtS(number(c["from"]), abs(c.to - c["from"]))} s")
            if before:
                overlap = before.to - c["from"]
                need(c["from"] >= before.to - 1e-6,
                    f"{handName} hand contacts overlap: previous ends at {fmtS(before.to, abs(overlap))} s, next begins at {fmtS(c["from"], abs(overlap))} s")
            gap = c["from"] - before.to if before else c["from"]
            passed = bool(before and gap <= before.retreat + c.reach)
            prevOutDur = prev.out.duration if get(prev, "out") else 0
            close = gap if passed else c.reach
            plainShape = c.grip.kind == "palm" or c.grip.kind == "finger" or passed
            into = None
            from_ = 0
            if not passed:
                availAfterOut = max(0, gap - prevOutDur)
                cand = planHandTransition(relaxed, c.shape, Obj(duration=min(close * 0.9, availAfterOut),
                    figure=figure)) if plainShape else createReachGrasp(Obj({"from": relaxed, "grasp": c.shape,
                    "duration": close, "overshoot": default(c.open, 0.028), "figure": figure}))
                if cand.duration <= availAfterOut + 1e-6:
                    into = cand
                    from_ = c["from"] - into.duration
                else:
                    # Try dropping overshoot first; if still overlapping `prev.out`, pass directly from `before.shape`.
                    directRelax = planHandTransition(relaxed, c.shape, Obj(duration=min(close, availAfterOut),
                        figure=figure))
                    if directRelax.duration <= availAfterOut + 1e-6:
                        into = directRelax
                        from_ = c["from"] - into.duration
                    elif before:
                        passed = True
                        prev.out = None
                    else:
                        into = directRelax
                        from_ = 0
            if passed:
                if prev:
                    prev.out = None
                into = planHandTransition(before.shape, c.shape, Obj(duration=max(0, gap), figure=figure))
                from_ = before.to
            finish = from_ + into.duration
            late = into.minimum > 0 and finish > c["from"] + 1e-6
            done = min(finish, c.to) if late else c["from"]
            if late:
                has = max(0, c["from"] - from_)
                needs = into.duration
                missing = finish - c.to
                need(missing <= 1e-6,
                    f"{handName} hand grip change ends at {fmtS(finish, missing)} s, after contact ends at {fmtS(c.to, missing)} s (needs {fmtS(needs)} s, has {fmtS(max(0, c.to - from_))} s; {fmtS(missing)} s missing)")
                warnings.append(freeze_data(Obj(code="GRIP_LATE", side=side, at=c["from"], needs=needs, has=has,
                    message=f"{handName} hand grip change at {fmtS(c["from"])} s needs {fmtS(needs)} s, has {fmtS(has)} s: begin the contact {fmtS(finish - c["from"])} s later")))
            holdShape = copyHandShape(createHandShapeBuffer(), into.sample(into.duration, shapeBuffer))
            items.append(Obj({"c": c, "from": from_, "done": done, "into": into, "holdShape": holdShape,
                "out": planHandTransition(holdShape, relaxed, Obj(duration=min(c.retreat, 0.55), figure=figure))}))
        return items
    samplers = [fn_3(v) for v in [0, 1]]
    def shapeAt(side, t):
        list_ = samplers[side]
        cur = None
        for q in list_:
            if t >= q["from"]:
                cur = q
        if not cur:
            return relaxed
        if t < cur.done:
            return cur.into.sample(max(0, t - cur["from"]), shapeBuffer)
        if t <= cur.c.to or not cur.out:
            return cur.holdShape
        return cur.out.sample(t - cur.c.to, shapeBuffer)
    def lateShapeAt(side, t):
        list_ = samplers[side]
        cur = None
        for q in list_:
            if t >= q["from"]:
                cur = q
        return cur.into.sample(max(0, t - cur["from"]),
            shapeBuffer) if cur and cur.done > cur.c["from"] and t < cur.done else None
    H = [Obj(pos=[Float64Array(n) for _ in [0, 1, 2]], quat=Float64Array(n * 4), hold=Float64Array(n),
        engage=Float64Array(n), carry=Float64Array(n), swivel=Float64Array(n), roll=Float64Array(n),
        touch=fill(Int16Array(n), -1)) for _ in [0, 1]]
    fore = [Float64Array(n * 3) for _ in [0, 1]]
    # The same for an arm that hangs and swings free, whatever the hand is doing at the time.
    hung = [Float64Array(n * 3) for _ in [0, 1]]
    l1, l2 = figure.arms[0].l1 * s, figure.arms[0].l2 * s
    wrist = V()
    dir = V()
    pole = V()
    qa = T.Quaternion()
    qb = T.Quaternion()
    qc = T.Quaternion()
    qr = T.Quaternion()
    qz = T.Quaternion()
    FWD = V(0, 0, 1)
    off = V()

    # Slerp along the hemisphere `a` and `b` already share, never snapping when dot crosses 0.
    def slerpNoFlip(a, b, w, out):
        d = clamp(a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w, -1, 1)
        if d > 0.9999:
            return out.set(lerp(a.x, b.x, w), lerp(a.y, b.y, w), lerp(a.z, b.z, w), lerp(a.w, b.w, w)).normalize()
        if d < -0.9999:
            # Antipodal fallback: rotate smoothly about an orthogonal axis.
            ang = pi * w
            return out.set(a.x * math.cos(ang) - a.w * math.sin(ang), a.y * math.cos(ang) + a.z * math.sin(ang),
                a.z * math.cos(ang) - a.y * math.sin(ang), a.w * math.cos(ang) + a.x * math.sin(ang)).normalize()
        theta = math.acos(d)
        inv = div(1, math.sin(theta))
        wa = math.sin((1 - w) * theta) * inv
        wb = math.sin(w * theta) * inv
        return out.set(a.x * wa + b.x * wb, a.y * wa + b.y * wb, a.z * wa + b.z * wb, a.w * wa + b.w * wb).normalize()

    # Stage-space quaternion matching `figures.js` free forearm orientation when hanging/forward,
    # using a sagittal right-axis basis (`X_hint = (1,0,0)`) so trailing arms passing through `-Z`
    # never hit the `setFromUnitVectors((0,0,1), (0,0,-1))` 180 deg singularity.
    def freeHandQuat(k, side, roll, out, arm=undefined):
        if arm is undefined:
            arm = fore
        fx = arm[side][3 * k]
        fy = arm[side][3 * k + 1]
        fz = arm[side][3 * k + 2]
        yaw = B.yaw[k]
        cs = math.cos(yaw)
        sn = math.sin(yaw)
        if fx * fx + fy * fy + fz * fz > 1e-8:
            off.set(fx * cs - fz * sn, fy, fx * sn + fz * cs).normalize()
        else:
            off.set(0, -1, 0)
        _Z.copy(off)
        # Blend X-hint smoothly away from (1,0,0) only if the forearm points almost pure sideways (`|off.x| > 0.85`).
        sideShare = clamp((abs(off.x) - 0.8) / 0.18, 0, 1)
        _hint.set(1 - sideShare, 0, sideShare * (-1 if off.x >= 0 else 1)).normalize()
        _Y.crossVectors(_Z, _hint).normalize()
        _X.crossVectors(_Y, _Z)
        out.setFromRotationMatrix(_ma.makeBasis(_X, _Y, _Z)).normalize()
        if roll:
            qz.setFromAxisAngle(FWD, (1 if side else -1) * roll)
            out.multiply(qz)
        qr.setFromAxisAngle(UP, yaw)
        return out.premultiply(qr).normalize()

    # Direction of the forearm to a point, with the elbow hanging down and a little out.
    def forearm(k, side, target, out):
        from_ = shoulderAt(figure, B, k, side, shoulder[0])
        dir.subVectors(target, from_)
        L = clamp(dir.length(), 0.12, (l1 + l2) * 0.995)
        dir.normalize()
        along = div(l1 * l1 - l2 * l2 + L * L, 2 * L)
        lx = (1 if side else -1) * math.cos(B.yaw[k])
        lz = -(1 if side else -1) * math.sin(B.yaw[k])
        pole.set(0.45 * lx, -0.85, 0.45 * lz)
        pole.addScaledVector(dir, -pole.dot(dir)).normalize()
        elbow = off.copy(from_).addScaledVector(dir, along).addScaledVector(pole, math.sqrt(max(0,
            l1 * l1 - along * along)))
        return out.subVectors(target, elbow).normalize()

    target = V()
    f = V()

    # Contact arcs are specified in the walker's moving frame. Follow the
    # forearm during the free part of a turn, never at either contact.
    def arcOffset(k, side, amount, out, ahead):
        x = (1 if side else -1) * out
        sn = math.sin(B.yaw[k])
        cs = math.cos(B.yaw[k])
        target.x += amount * s * (ahead * sn + x * cs)
        target.z += amount * s * (ahead * cs - x * sn)

    def followForearm(k, side, weight):
        if weight <= 0:
            return
        dir.fromArray(fore[side], 3 * k)
        if dir.lengthSq() < 0.9:
            return  # No estimate on the first pass.
        off.copy(FWD).applyQuaternion(qa)
        qa.premultiply(qz.setFromUnitVectors(off, dir).slerp(qr.identity(), 1 - weight))

    qFreeBuf = Float64Array(n * 4)
    def solveHands():
        for side in range(2):
            list_ = plans[side]
            out = H[side]
            # Continuous free-hand orientation across the whole timeline.
            for k in range(n):
                freeHandQuat(k, side, B.free[side][4][k], qc)
                p = 4 * k
                if k and qc.x * js_at(qFreeBuf, p - 4) + qc.y * js_at(qFreeBuf, p - 3) + qc.z * js_at(qFreeBuf,
                        p - 2) + qc.w * js_at(qFreeBuf, p - 1) < 0:
                    qc.set(-qc.x, -qc.y, -qc.z, -qc.w)
                qFreeBuf[p] = qc.x
                qFreeBuf[p + 1] = qc.y
                qFreeBuf[p + 2] = qc.z
                qFreeBuf[p + 3] = qc.w
            # Precompute exact contact orientations at every contact's arrival (`kFrom`) and release (`kTo`)
            # so `reach` and `leave` slerp smoothly to/from the true contact orientation instead of chasing
            # a hanging/retreating forearm through `gripTurn`.
            qContact = Map()
            def evalTurnAt(c, kIdx, w):
                f.fromArray(fore[side], 3 * kIdx)
                gripTurn(c.grip, side, rows.get(c.frame), kIdx, f, w)
                return w
            for c in list_:
                kFrom = clamp(iround(c["from"] * PLAN_RATE), 0, n - 1)
                kTo = clamp(iround(c.to * PLAN_RATE), 0, n - 1)
                r = rows.get(c.frame)
                pEnd = V(r[12 * kTo], r[12 * kTo + 1], r[12 * kTo + 2])
                kPrev = max(kFrom, kTo - 1)
                vEnd = V((r[12 * kTo] - r[12 * kPrev]) * PLAN_RATE, (r[12 * kTo + 1] - r[12 * kPrev + 1]) * PLAN_RATE,
                    (r[12 * kTo + 2] - r[12 * kPrev + 2]) * PLAN_RATE)
                if vEnd.length() > 1.4:
                    vEnd.setLength(1.4)
                qStart = evalTurnAt(c, kFrom, T.Quaternion())
                # Walk continuity across `[kFrom, kTo]` so `qEnd` shares the exact hemisphere reached at `kTo`.
                qEnd = qStart.clone()
                kk = kFrom + 1
                while kk <= kTo:
                    evalTurnAt(c, kk, qb)
                    if qb.dot(qEnd) < 0:
                        qb.set(-qb.x, -qb.y, -qb.z, -qb.w)
                    qEnd.copy(qb)
                    kk += 1
                qContact.set(c, Obj(start=qStart, end=qEnd, pStart=V().fromArray(r, 12 * kFrom), pEnd=pEnd, vEnd=vEnd))
            # Track hemisphere sign per transition so `slerpNoFlip` never jumps at 180 deg.
            segKey = ""
            segSign = 1
            lastGoal = Map()
            for k_2 in range(n):
                t = k_2 * DT
                # The contact in force, or the two ends of the movement between contacts.
                a = None
                b = None
                for c in list_:
                    if c["from"] <= t + EPS:
                        a = c
                    else:
                        b = c
                        break
                held = a and t <= a.to + EPS
                u = 0
                mode = "free"
                if held:
                    mode = "hold"
                elif a and b and b["from"] - a.to <= a.retreat + b.reach:
                    mode = "pass"
                    u = div(t - a.to, b["from"] - a.to)
                elif b and t > b["from"] - b.reach:
                    mode = "reach"
                    u = 1 - div(b["from"] - t, b.reach)
                elif a and t < a.to + a.retreat:
                    mode = "leave"
                    u = div(t - a.to, a.retreat)
                free = freeOf[side]
                def point(c, w=undefined, *_):
                    r = rows.get(c.frame)
                    return w.set(r[12 * k_2], r[12 * k_2 + 1], r[12 * k_2 + 2])
                def turnOf(c, w):
                    f.fromArray(fore[side], 3 * k_2)
                    gripTurn(c.grip, side, rows.get(c.frame), k_2, f, w)
                    prev = lastGoal.get(c)
                    if truthy(prev):
                        if w.x * prev[0] + w.y * prev[1] + w.z * prev[2] + w.w * prev[3] < 0:
                            w.set(-w.x, -w.y, -w.z, -w.w)
                        prev[0] = w.x
                        prev[1] = w.y
                        prev[2] = w.z
                        prev[3] = w.w
                    else:
                        lastGoal.set(c, [w.x, w.y, w.z, w.w])
                    return w
                def outward(c, w=undefined, m=undefined, phase=undefined):
                    r = rows.get(c.frame)
                    raw = c.away if nil(got := c.reachAway if phase == "reach" else c.leaveAway if phase == "leave"
                        else None) else got
                    d = raw(t) if callable(raw) else raw
                    if truthy(d):
                        w.x += d[0] * m
                        w.y += d[1] * m
                        w.z += d[2] * m
                    else:
                        w.x += r[12 * k_2 + 3] * m
                        w.y += r[12 * k_2 + 4] * m
                        w.z += r[12 * k_2 + 5] * m
                # Unwind the resting elbow before lifting the guiding hand.
                prep = minJerk(1 + (t - b["from"] + b.reach) / 0.4) if get(get(b, "reachArc"), "over") else 0
                homeSwivel = B.free[side][3][k_2] * (1 - prep)
                homeRoll = B.free[side][4][k_2]
                def rollOf(c):
                    return (-1.32 if c.grip.kind == "bar" and abs(c.grip.palm[1]) < 0.5
                        else 0) if nil(c.roll) else c.roll
                def swivelOf(c):
                    return default(c.swivel, -0.5)
                target.set(free[0][k_2], free[1][k_2], free[2][k_2])
                if get(b, "leaveArc"):
                    approach = minJerk(t / 0.5) * minJerk((b["from"] - b.reach - t) / 0.5)
                    arcOffset(k_2, side, approach, 0.022, 0.01)
                if get(get(b, "reachArc"), "over"):
                    # Let the waiting hand hang clear of the coat before lifting it.
                    arcOffset(k_2, side, minJerk(t / 0.55), 0.045, 0)
                if get(a, "reachArc"):
                    freeSwing = minJerk((t - a.to - 0.6) / 0.65) * minJerk((total - t) / 0.65)
                    arcOffset(k_2, side, freeSwing, 0.015, 0.045)
                p = 4 * k_2
                qc.set(qFreeBuf[p], qFreeBuf[p + 1], qFreeBuf[p + 2], qFreeBuf[p + 3])
                hold = 0
                engage = 0
                swivel = homeSwivel
                roll = homeRoll
                qa.copy(qc)
                out.touch[k_2] = -1
                key = f"{mode}/{index_of(contacts, a) if a else -1}/{index_of(contacts, b) if b else -1}"
                if mode == "hold":
                    point(a, target)
                    turnOf(a, qa)
                    hold = 1
                    engage = 1
                    swivel = swivelOf(a)
                    roll = rollOf(a)
                    out.touch[k_2] = index_of(contacts, a)
                    segKey = key
                elif mode == "pass":
                    e = minJerk(u)
                    point(a, target).lerp(point(b, wrist), e)
                    outward(a, target, a.clear * pulse(u, 3, 5), "leave")
                    outward(b, target, b.clear * pulse(u, 5, 3), "reach")
                    qa.copy(qContact.get(a).end)
                    qb.copy(qContact.get(b).start)
                    if segKey != key:
                        segKey = key
                        segSign = -1 if qa.dot(qb) < 0 else 1
                    if segSign < 0:
                        qb.set(-qb.x, -qb.y, -qb.z, -qb.w)
                    slerpNoFlip(qa, qb, minJerk(clamp(u / 0.9)), qa)
                    hold = 1
                    engage = 1
                    swivel = lerp(swivelOf(a), swivelOf(b), e)
                    roll = lerp(rollOf(a), rollOf(b), e)
                elif mode == "reach":
                    e = minJerk(u)
                    arc = b.reachArc
                    point(b, wrist)
                    if get(arc, "over"):
                        wrist.lerp(qContact.get(b).pStart, 1 - e)
                    if arc and not arc.over:
                        arcOffset(k_2, side, pulse(u, 3, 4), arc.out, arc.ahead)
                    target.lerp(wrist, e)
                    outward(b, target, b.clear * pulse(u, 5, 3), "reach")
                    target.y += b.lift * pulse(u)
                    if get(arc, "lift"):
                        target.y += arc.lift * pulse(u, 7, 2)
                    if get(arc, "over"):
                        arcOffset(k_2, side, pulse(u, 3, 4), arc.out, arc.ahead)
                    qb.copy(qContact.get(b).start)
                    if segKey != key:
                        segKey = key
                        segSign = -1 if qc.dot(qb) < 0 else 1
                    if segSign < 0:
                        qb.set(-qb.x, -qb.y, -qb.z, -qb.w)
                    slerpNoFlip(qc, qb, e, qa)
                    if get(arc, "over"):
                        followForearm(k_2, side, swell(u, [0.1, 0.38, 0.65, 1]))
                    hold = minJerk(u / 0.14)
                    engage = minJerk((u - 0.35) / 0.65)
                    swivel = lerp(homeSwivel, swivelOf(b) + arc.over, minJerk(u / 0.5)) - arc.over * minJerk((u - 0.6)
                        / 0.4) if get(arc, "over") else lerp(homeSwivel, swivelOf(b), e)
                    roll = lerp(homeRoll, rollOf(b), e)
                elif mode == "leave":
                    e = minJerk(u)
                    src = qContact.get(a)
                    pEnd, vEnd = src.pEnd, src.vEnd
                    # Retreat from the frozen release spot `pEnd` while decaying pre-release velocity `vEnd` smoothly to rest
                    # so a snapping switch never yanks the hand and a moving leaf release stays C^1 velocity-continuous.
                    # With `ride` the hand draws off a part that is still coming after it, so it goes along at first.
                    if a.ride:
                        target.lerp(point(a, wrist), 1 - e)
                    else:
                        target.lerp(pEnd, 1 - e)
                        dtLeave = u * a.retreat
                        carry = dtLeave * math.exp(-dtLeave / 0.14) * (1 - u) * (1 - u)
                        target.x += vEnd.x * carry
                        target.y += vEnd.y * carry
                        target.z += vEnd.z * carry
                    outward(a, target, a.clear * pulse(u, 3, 4), "leave")
                    # An articulated grip rolls off the lever around the palm. Once
                    # the leaf clears, allow for the extra width of a broad torso.
                    if a.leaveArc:
                        arcOffset(k_2, side, pulse(u, 5, 3), a.leaveArc.out, a.leaveArc.ahead)
                        if a.leaveArc.lift:
                            target.y += a.leaveArc.lift * pulse(u, 2, default(a.leaveArc.liftDecay, 6))
                    elif a.ride and figure.hands[side].articulated and u > 0.35:
                        extra = max(0, figure.dims.shoulderX - RIG.shoulderX * figure.dims.scale)
                        ahead = extra * pulse((u - 0.35) / 0.65)
                        target.x += math.sin(B.yaw[k_2]) * ahead
                        target.z += math.cos(B.yaw[k_2]) * ahead
                    qa.copy(qContact.get(a).end)
                    # A level hand turns straight to where it will hang, as the forearm may swing right round on
                    # its way; one with its fingers up has to come over with the forearm.
                    level = off.set(0, 0, 1).applyQuaternion(qa).y < 0.2
                    if level:
                        freeHandQuat(k_2, side, B.free[side][4][k_2], qc, hung)
                    if segKey != key:
                        segKey = key
                        segSign = -1 if qa.dot(qc) < 0 else 1
                    if segSign < 0:
                        qc.set(-qc.x, -qc.y, -qc.z, -qc.w)
                    slerpNoFlip(qa, qc, minJerk(u / (0.9 if level else 0.78)), qa)
                    if a.leaveArc:
                        followForearm(k_2, side, swell(u, [0, 0.34, 0.65, 1]))
                    hold = 1 - minJerk((u - 0.86) / 0.14)
                    engage = 1 - minJerk(u / 0.65)
                    swivel = lerp(swivelOf(a), homeSwivel, minJerk((u - 0.18) / 0.82) if a.reachArc else e)
                    roll = lerp(rollOf(a), homeRoll, e)
                else:
                    segKey = key
                out.pos[0][k_2] = target.x
                out.pos[1][k_2] = target.y
                out.pos[2][k_2] = target.z
                if k_2 and qa.x * js_at(out.quat, p - 4) + qa.y * js_at(out.quat, p - 3) + qa.z * js_at(out.quat,
                        p - 2) + qa.w * js_at(out.quat, p - 1) < 0:
                    qa.set(-qa.x, -qa.y, -qa.z, -qa.w)
                out.quat[p] = qa.x
                out.quat[p + 1] = qa.y
                out.quat[p + 2] = qa.z
                out.quat[p + 3] = qa.w
                out.hold[k_2] = hold
                out.engage[k_2] = engage
                out.swivel[k_2] = swivel
                out.roll[k_2] = roll
                # Carry the hanging elbow plane through low/trailing reaches to stay clear of the downward IK pole;
                # fade out smoothly only when the arm reaches near-vertical overhead (`upShare > 0.78`).
                shoulderAt(figure, B, k_2, side, shoulder[0])
                dir.subVectors(target, shoulder[0])
                upShare = div(dir.y, dir.length()) if dir.lengthSq() > 1e-6 else -1
                held0 = carryOf(a, t) if a and (mode == "hold" or mode == "leave" or mode == "pass") else 1
                held1 = carryOf(b, t) if b and (mode == "reach" or mode == "pass") else 1
                out.carry[k_2] = (1 - minJerk((upShare - 0.78) / 0.2)) * lerp(1, lerp(held0, held1,
                    minJerk(u)) if mode == "pass" else held0 * held1, 1 if mode == "hold" else engage)
            softCarry = smooth(out.carry, 0.25 * PLAN_RATE)
            for k in range(n):
                out.carry[k] = clamp(softCarry[k], 0, 1)
    def aimForearms():
        for side in range(2):
            raw = [Float64Array(n) for _ in [0, 1, 2]]
            for k in range(n):
                target.set(H[side].pos[0][k], H[side].pos[1][k], H[side].pos[2][k])
                forearm(k, side, target, f)
                raw[0][k] = f.x
                raw[1][k] = f.y
                raw[2][k] = f.z
            soft = [smooth(r, 0.1 * PLAN_RATE) for r in raw]
            for k in range(n):
                f.set(soft[0][k], soft[1][k], soft[2][k]).normalize().toArray(fore[side], 3 * k)
            for k in range(n):
                forearm(k, side, target.set(freeOf[side][0][k], freeOf[side][1][k], freeOf[side][2][k]),
                    f).toArray(hung[side], 3 * k)

    # ── Reaching with the body ──
    # How far the wrist lies outside a comfortably bent arm, along the way to it.
    def gapAt(k, side, share, out):
        from_ = shoulderAt(figure, B, k, side, shoulder[0])
        h = H[side]
        p = 4 * k
        touchIdx = h.touch[k]
        c = from_end(plans[side], -1) if nil(got := next((q for q in plans[side] if q["from"] > k * DT),
            undefined) if nil(js_at(contacts, touchIdx)) else js_at(contacts, touchIdx)) else got
        shape = touchIdx >= 0 and lateShapeAt(side, k * DT) or c.shape
        qa.set(h.quat[p], h.quat[p + 1], h.quat[p + 2], h.quat[p + 3])
        contactOf(figure, shape, side, wrist).multiplyScalar(s).applyQuaternion(qa)
        wrist.set(h.pos[0][k] - wrist.x, h.pos[1][k] - wrist.y, h.pos[2][k] - wrist.z)
        out.subVectors(wrist, from_)
        return out.length() - share * (l1 + l2)
    vac = V()
    def assist():
        for side in range(2):
            if not js_length(plans[side]):
                continue
            ahead = Float64Array(n)
            aside = Float64Array(n)
            most = 0
            for k in range(n):
                if H[side].engage[k] < 0.05:
                    continue
                e = gapAt(k, side, reachShare, vac) * H[side].engage[k]
                if e <= 0:
                    continue
                most = max(most, e)
                # The body closes the gap along the floor, so a high or low target needs a little more.
                flat = got if truthy(got := math.hypot(vac.x, vac.z)) else 1
                more = min(1.8, vac.length() / flat)
                sn = math.sin(B.yaw[k])
                cs = math.cos(B.yaw[k])
                ahead[k] = (vac.x * sn + vac.z * cs) / flat * e * more
                aside[k] = (vac.x * cs - vac.z * sn) / flat * e * more
            if most < 5e-4:
                continue
            window = 0.3 * PLAN_RATE
            fw, bw, lf, rt = js_take([over(v, window) for v in [[max(0, v) for v in ahead], [max(0, -v) for v in ahead],
                [max(0, v) for v in aside], [max(0, -v) for v in aside]]], 4)
            arm = -1 if side else 1
            def softCap(v, lim):
                return lim * math.tanh(div(v, lim))
            def softAdd(raw, cur, lim):
                if raw >= 0:
                    room_2 = max(0, lim - cur)
                    return room_2 * math.tanh(raw / room_2) if room_2 > 1e-6 else 0
                room = max(0, lim + cur)
                return -room * math.tanh(-raw / room) if room > 1e-6 else 0
            for k in range(n):
                z = fw[k] - bw[k]
                x = lf[k] - rt[k]
                # A turn of the ribs brings one shoulder forward; the pelvis and a lean do the rest.
                # While stepping on one foot, reach with the trunk rather than pulling the pelvis off the standing foot.
                maxRoll = 0.22
                maxPitch = 0.36
                curPitch = B.spine[PITCH][k] + B.spine[3 + PITCH][k]
                curRoll = B.spine[ROLL][k] + B.spine[3 + ROLL][k]
                sw = stepW[k]
                hipShare = lerp(0.3, 0, sw)
                trunkBoost = lerp(1, 1.45, sw)
                bendTrunk(B, k, YAW, softCap(div(0.3 * trunkBoost * z, 0.184 * s), lerp(0.26, 0.50, sw)) * arm)
                B.hip[2][k] += softCap(hipShare * z, 0.09 * s)
                bendTrunk(B, k, PITCH, softAdd(div(0.5 * trunkBoost * z, 0.46 * s), curPitch, maxPitch))
                B.hip[0][k] += softCap(hipShare * x, 0.08 * s)
                bendTrunk(B, k, ROLL, softAdd(div(-0.75 * trunkBoost * x, 0.46 * s), curRoll, maxRoll))
    def seatPelvis():
        gap = Float64Array(n)
        for k in range(n):
            # Preserve upright leg-driven gait height on pure walking stretches where no lean shifts the pelvis.
            # `planFootSteps` already handles leg reach inside `steps` phases unless lean/assist shifts the hips.
            plainBody = abs(B.hip[2][k] - plainHipZ[k]) < 0.02 * s and abs(B.hip[0][k]
                - plainHipX[k]) < 0.02 * s if js_at(B.stepping, k) else abs(B.hip[2][k]
                - plainHipZ[k]) < 1e-4 and abs(B.hip[0][k] - plainHipX[k]) < 1e-4
            gap[k] = 0 if js_at(B.stepping, k) and plainBody else max(0, B.hip[1][k] - legRoom(figure, B, k,
                1.0015 if plainBody else 0.9965))
        drop = over(gap, 0.22 * PLAN_RATE)
        for k in range(n):
            if not js_at(B.stepping, k) or gap[k] > 0:
                B.hip[1][k] -= drop[k]

    seatPelvis()
    for pass_ in range(6):
        settleArms()
        solveHands()
        aimForearms()
        solveHands()
        assist()
        seatPelvis()
    settleArms()
    solveHands()
    short = 0
    shortAt = 0
    for side in range(2):
        for k in range(n):
            if H[side].touch[k] >= 0:
                e = gapAt(k, side, 0.99, vac)
                if e > short:
                    short = e
                    shortAt = k * DT
    need(short < 0.002,
        f"{text(figure.name)} cannot reach {text(get(object_, "name") or "the target")}: {fixed(short * 1000, 0)} mm short at {fixed(shortAt, 2)} s")

    # ── Head ──
    aimHead(figure, B, gaze, rows, n)

    # ── Dynamic Cloth Swing over finalized full-body timeline ──
    clothSpec = figureClothSpec(figure)
    def sampleBodyCloth(tau=undefined, scratch=undefined, *_):
        x = clamp(tau, 0, total) * PLAN_RATE
        i = math.floor(x)
        w = x - i
        if i >= n - 1:
            i = n - 1
            w = 0
        j = i + 1 if w else i
        v = 1 - w
        rx = B.x[i] * v + B.x[j] * w
        ry = B.y[i] * v + B.y[j] * w
        rz = B.z[i] * v + B.z[j] * w
        ryaw = B.yaw[i] * v + B.yaw[j] * w
        hdx = B.hip[0][i] * v + B.hip[0][j] * w
        hdy = B.hip[1][i] * v + B.hip[1][j] * w
        hdz = B.hip[2][i] * v + B.hip[2][j] * w
        hyaw = B.hip[4][i] * v + B.hip[4][j] * w
        spPitch = (B.spine[0][i] + B.spine[3][i]) * v + (B.spine[0][j] + B.spine[3][j]) * w
        spYaw = (B.spine[1][i] + B.spine[4][i]) * v + (B.spine[1][j] + B.spine[4][j]) * w
        spRoll = (B.spine[2][i] + B.spine[5][i]) * v + (B.spine[2][j] + B.spine[5][j]) * w
        lx = hdx - 0.20 * s * math.sin(spRoll)
        lz = hdz + 0.20 * s * math.sin(spPitch)
        cs = math.cos(ryaw)
        sn = math.sin(ryaw)
        o = scratch or Obj(x=0, y=0, z=0, yaw=0)
        o.x = rx + lx * cs + lz * sn
        o.y = ry + hdy - 0.20 * s * (1 - math.cos(spPitch))
        o.z = rz - lx * sn + lz * cs
        o.yaw = ryaw + hyaw + 0.45 * spYaw
        if truthy(o.pos):
            js_put(o.pos, 0, o.x)
            js_put(o.pos, 1, o.y)
            js_put(o.pos, 2, o.z)
        return o
    swingBuf = createGarmentLagBuffer()

    # ── Table ──
    S = COL.stride
    table = Float64Array(n * S)
    shapeOut = createHandShapeBuffer()
    for k in range(n):
        o = k * S
        t = k * DT
        table[o] = B.x[k]
        table[o + 1] = B.y[k]
        table[o + 2] = B.z[k]
        table[o + 3] = B.yaw[k]
        for j in range(6):
            table[o + COL.hips + j] = B.hip[j][k]
        for j in range(9):
            table[o + COL.spine + j] = B.spine[j][k]
        for j in range(3):
            table[o + COL.head + j] = B.head[j][k]
        table[o + COL.chest] = chest[k]
        clothSwingForFigure(figure, sampleBodyCloth, t, Obj(dt=1 / 60), swingBuf)
        gOff = o + COL.garment
        table[gOff] = swingBuf.midX
        table[gOff + 1] = swingBuf.midZ
        table[gOff + 2] = swingBuf.hemX
        table[gOff + 3] = swingBuf.hemZ
        table[gOff + 4] = swingBuf.twist
        table[gOff + 5] = swingBuf.flare
        table[gOff + 6] = swingBuf.turnRate
        table[gOff + 7] = swingBuf.speed
        table[gOff + 8] = swingBuf.trailPitch
        table[gOff + 9] = swingBuf.lateralWhip
        for i in range(2):
            for j in range(11):
                table[o + COL.feet[i] + j] = B.feet[i][j][k]
            h = o + COL.hands[i]
            for j in range(3):
                table[h + j] = H[i].pos[j][k]
            for j in range(4):
                table[h + 3 + j] = H[i].quat[4 * k + j]
            table[h + 7] = H[i].hold[k]
            table[h + 8] = H[i].swivel[k]
            table[h + 9] = H[i].roll[k]
            table[h + 10] = H[i].touch[k]
            table[h + 11] = H[i].carry[k]
            copyHandShape(shapeOut, shapeAt(i, t))
            q = o + COL.shapes[i]
            table[q] = shapeOut.curl
            table[q + 1] = shapeOut.cup
            table[q + 2] = shapeOut.thumbAbduct
            table[q + 3] = shapeOut.thumbOppose
            table[q + 4] = shapeOut.wristPitch
            table[q + 5] = shapeOut.wristYaw
            for j in range(3):
                table[q + 6 + j] = shapeOut.grasp[j]
                table[q + 9 + HAND_JOINT_COUNT + j] = shapeOut.contact[j]
            for j in range(HAND_JOINT_COUNT):
                table[q + 9 + j] = shapeOut.joints[j]
    return makePlayer(Obj(name=name, figure=figure, object=object_, table=table, n=n, total=total, channels=channels,
        values=values, contacts=contacts, marks=B.marks, events=events, warnings=freeze_data(warnings), end=B.end,
        clothSpec=clothSpec))

# Turns the head from target to target, the ribs following a little.
def aimHead(figure, B, gaze, rows, n):
    list_ = sort(slice_of(gaze), lambda a, b: a.at - b.at)
    if not len(list_):
        return
    at = V()
    look = V()
    def want(g, k, out):
        body = B.yaw[k] + B.hip[4][k] + B.spine[1][k] + B.spine[4][k] + B.spine[7][k]
        if not g or not truthy(get(g, "target")):
            out[0] = 0
            out[1] = 0.05
            return out
        headAt(figure, B, k, at)
        p = g.target(k * DT) if callable(get(g, "target")) else memoryview(rows.get(get(g,
            "target")))[12 * k:12 * k + 3] if get(get(g, "target"), "node") is not undefined and rows.has(get(g,
            "target")) else get(g, "target")
        look.set(p[0] - at.x, p[1] - at.y, p[2] - at.z)
        flat = math.hypot(look.x, look.z)
        # Damp horizontal gaze yaw when looking nearly straight down or when a target passes directly behind the head
        # so neither zenith nor +-180 deg ever produces a snap.
        rawYaw = wrapAngle(math.atan2(look.x, look.z) - body)
        backTaper = 1 - minJerk((abs(rawYaw) - 1.65) / 1.15)
        out[0] = rawYaw * clamp((flat - 0.06) / 0.24, 0, 1) * backTaper
        nod = math.atan2(-float(look.y), max(0.05, flat)) - B.hip[3][k] - B.spine[0][k] - B.spine[3][k] - B.spine[6][k]
        # Eyes would cover part of the way down, so the head does not go all of it.
        out[1] = clamp(nod * 0.72, -0.7, 0.62)
        return out
    def soft(a, limit=undefined):
        return limit * math.tanh(div(a, limit))
    a = [0, 0]
    b = [0, 0]
    def fn(g):
        k = clamp(iround(g.at * PLAN_RATE), 0, n - 1)
        i = index_of(list_, g)
        want(js_at(list_, i - 1), k, a)
        want(g, k, b)
        return max(0.32, 1.15 * planHeadTurnDuration(math.hypot(wrapAngle(b[0] - a[0]),
            b[1] - a[1]))) if nil(g.seconds) else g.seconds
    spans = [fn(v) for v in list_]
    yaw = Float64Array(n)
    nod = Float64Array(n)
    for k in irange(n):
        t = k * DT
        y = 0
        p = 0.05
        for i in range(len(list_)):
            w = minJerk(div(t - list_[i].at, spans[i]))
            if w <= 0:
                break
            want(list_[i], k, b)
            y += wrapAngle(soft(b[0], 1.5) - y) * w
            p += (b[1] - p) * w
        yaw[k] = y
        nod[k] = p
    # Targets pass behind the head now and then; a short average keeps that a turn, not a snap.
    ys = smooth(yaw, 0.12 * PLAN_RATE)
    ps = smooth(nod, 0.12 * PLAN_RATE)
    for k in irange(n):
        share = 0.2 * ys[k]
        bendTrunk(B, k, YAW, share)
        B.head[1][k] += ys[k] - share
        B.head[0][k] += ps[k]
        B.head[2][k] += clamp(-0.05 * ys[k], -0.07, 0.07)

# ── Playing ──────────────────────────────────────────────────────────────────
def interactionState(plan):
    """Reusable result of `plan.sample`: a pose with its own shape buffers, and the setter values."""
    pose = createPoseBuffer()
    pose.spineDistribution = pose._pool.spineDistribution
    pose.garmentLag = pose._pool.garmentLag
    pose._kneeBuf = [[0, 0, 0], [0, 0, 0]]
    for i in range(2):
        pose.hands[i].quat = [0, 0, 0, 1]
        pose.hands[i].shape = createHandShapeBuffer()
    return Obj(t=0, pose=pose, values=[Obj(part=c.part, set=c.name, slot=c.slot, value=0) for c in plan.channels],
        handle=0, touch=[-1, -1])

def makePlayer(opts):
    name, figure, object_, table, n, total, channels, contacts, marks, events, warnings, end, clothSpec = opts.name, opts.figure, opts.object, opts.table, opts.n, opts.total, opts.channels, opts.contacts, opts.marks, opts.events, opts.warnings, opts.end, opts.clothSpec
    S = COL.stride
    spread = [any(c.side == side and c.reachArc for c in contacts) for side in [0, 1]]
    # Grip records in the engine's own form, so motion audits can measure slip.
    grips = [Obj(obj=object_, hand=c.side, anchor=c.frame.node, localPoint=list(c.frame.at)) if c.frame.node
        and not callable(get(c.frame, "at")) else None for c in contacts]
    def frames(fps=undefined, *_):
        if fps is undefined:
            fps = 60
        return math.ceil(total * fps - 1e-6)
    def sample(t, out=undefined, *_):
        if out is undefined:
            out = interactionState(plan)
        x = clamp(t, 0, total) * PLAN_RATE
        i = math.floor(x + 1e-7)
        w = x - i
        if i >= n - 1:
            i = n - 1
            w = 0
        if w < 1e-6:
            w = 0
        a = i * S
        b = a + S if w else a
        v = 1 - w
        pose = out.pose
        q = table
        r = pose.root
        r.x = q[a] * v + q[b] * w
        r.y = q[a + 1] * v + q[b + 1] * w
        r.z = q[a + 2] * v + q[b + 2] * w
        r.yaw = q[a + 3] * v + q[b + 3] * w
        c = COL.hips
        h = pose.hips
        h.dx = q[a + c] * v + q[b + c] * w
        h.dy = q[a + c + 1] * v + q[b + c + 1] * w
        h.dz = q[a + c + 2] * v + q[b + c + 2] * w
        h.pitch = q[a + c + 3] * v + q[b + c + 3] * w
        h.yaw = q[a + c + 4] * v + q[b + c + 4] * w
        h.roll = q[a + c + 5] * v + q[b + c + 5] * w
        c = COL.spine
        src = pose.spineDistribution
        lumbar, thoracic, cervical = src.lumbar, src.thoracic, src.cervical
        lumbar.pitch = q[a + c] * v + q[b + c] * w
        lumbar.yaw = q[a + c + 1] * v + q[b + c + 1] * w
        lumbar.roll = q[a + c + 2] * v + q[b + c + 2] * w
        thoracic.pitch = q[a + c + 3] * v + q[b + c + 3] * w
        thoracic.yaw = q[a + c + 4] * v + q[b + c + 4] * w
        thoracic.roll = q[a + c + 5] * v + q[b + c + 5] * w
        cervical.pitch = q[a + c + 6] * v + q[b + c + 6] * w
        cervical.yaw = q[a + c + 7] * v + q[b + c + 7] * w
        cervical.roll = q[a + c + 8] * v + q[b + c + 8] * w
        pose.spine.pitch = lumbar.pitch + thoracic.pitch
        pose.spine.yaw = lumbar.yaw + thoracic.yaw
        pose.spine.roll = lumbar.roll + thoracic.roll
        c = COL.head
        pose.head.pitch = q[a + c] * v + q[b + c] * w
        pose.head.yaw = q[a + c + 1] * v + q[b + c + 1] * w
        pose.head.roll = q[a + c + 2] * v + q[b + c + 2] * w
        pose.chestLift = q[a + COL.chest] * v + q[b + COL.chest] * w
        c = COL.garment
        gl = pose.garmentLag
        gl.kind = "clothSwing"
        gl.fabric = clothSpec.fabric
        set_length(gl, js_length(clothSpec))
        gl.midX = q[a + c] * v + q[b + c] * w
        gl.midZ = q[a + c + 1] * v + q[b + c + 1] * w
        gl.hemX = q[a + c + 2] * v + q[b + c + 2] * w
        gl.hemZ = q[a + c + 3] * v + q[b + c + 3] * w
        gl.twist = q[a + c + 4] * v + q[b + c + 4] * w
        gl.flare = max(0, q[a + c + 5] * v + q[b + c + 5] * w)
        gl.turnRate = q[a + c + 6] * v + q[b + c + 6] * w
        gl.speed = max(0, q[a + c + 7] * v + q[b + c + 7] * w)
        gl.trailPitch = q[a + c + 8] * v + q[b + c + 8] * w
        gl.lateralWhip = q[a + c + 9] * v + q[b + c + 9] * w
        for k in range(2):
            c = COL.feet[k]
            f = pose.feet[k]
            for j in range(3):
                js_put(f.pos, j, q[a + c + j] * v + q[b + c + j] * w)
            f.yaw = q[a + c + 3] * v + q[b + c + 3] * w
            f.pitch = q[a + c + 4] * v + q[b + c + 4] * w
            f.toeBend = q[a + c + 5] * v + q[b + c + 5] * w
            f.planted = q[a + c + 6] > 0.5 and q[b + c + 6] > 0.5
            f.rocker = q[a + c + 7]
            kx = q[a + c + 8] * v + q[b + c + 8] * w
            ky = q[a + c + 9] * v + q[b + c + 9] * w
            kz = q[a + c + 10] * v + q[b + c + 10] * w
            kl = kx * kx + ky * ky + kz * kz
            if kl > 1e-8:
                invK = div(1, math.sqrt(kl))
                kb = pose._kneeBuf[k]
                kb[0] = kx * invK
                kb[1] = ky * invK
                kb[2] = kz * invK
                f.knee = kb
            else:
                f.knee = None
            c = COL.hands[k]
            hand = pose.hands[k]
            for j in range(3):
                js_put(hand.pos, j, q[a + c + j] * v + q[b + c + j] * w)
            l = 0
            for j in range(4):
                z = q[a + c + 3 + j] * v + q[b + c + 3 + j] * w
                hand.quat[j] = z
                l += z * z
            l = div(1, math.sqrt(l)) if l > 1e-12 else 1
            for j in range(4):
                hand.quat[j] *= l
            hand.hold = q[a + c + 7] * v + q[b + c + 7] * w
            hand.swivel = q[a + c + 8] * v + q[b + c + 8] * w
            hand.roll = q[a + c + 9] * v + q[b + c + 9] * w
            hand.elbowCarry = q[a + c + 11] * v + q[b + c + 11] * w
            hand.elbowSpread = max(0, hand.swivel) if js_at(spread, k) else 0
            touch = int(q[a + c + 10] if js_at(q, a + c + 10) == js_at(q, b + c + 10) else -1)
            out.touch[k] = touch
            hand.grip = grips[touch] if touch >= 0 else None
            c = COL.shapes[k]
            m = hand.shape
            m.curl = q[a + c] * v + q[b + c] * w
            m.cup = q[a + c + 1] * v + q[b + c + 1] * w
            m.thumbAbduct = q[a + c + 2] * v + q[b + c + 2] * w
            m.thumbOppose = q[a + c + 3] * v + q[b + c + 3] * w
            m.wristPitch = q[a + c + 4] * v + q[b + c + 4] * w
            m.wristYaw = q[a + c + 5] * v + q[b + c + 5] * w
            for j in range(3):
                m.grasp[j] = q[a + c + 6 + j] * v + q[b + c + 6 + j] * w
                m.contact[j] = q[a + c + 9 + HAND_JOINT_COUNT + j] * v + q[b + c + 9 + HAND_JOINT_COUNT + j] * w
            for j in range(HAND_JOINT_COUNT):
                m.joints[j] = q[a + c + 9 + j] * v + q[b + c + 9 + j] * w
        out.t = t
        out.handle = readChannels(channels, t, out.values)
        return out
    def drive(t, *_):
        handle = readChannels(channels, t, plan.state.values)
        setChannels(channels, plan.state.values, handle)
        return handle
    def pose(frame=undefined, fps=undefined, *_):
        if fps is undefined:
            fps = 60
        return plan.sample(div(frame, fps)).pose
    plan = Obj(name=name, figure=figure, object=object_, seconds=total, channels=channels, contacts=contacts,
        marks=marks, end=end, events=freeze_data(merge(events)), warnings=warnings, 
# Whole frames of the plan at a frame rate.
frames=frames, 
# Pose and setter values at `t` seconds. Allocates nothing when `out` is given.
sample=sample, 
# Poses the object at `t` seconds and returns the handle angle.
drive=drive, 
# A pose with memory of its own, for `chainMotionPhases` and other callers that keep several.
pose=pose)
    plan.state = interactionState(plan)
    return freeze_data(plan)

def applyInteraction(figure, plan, frame, fps=60):
    """Poses the object, then the figure, at a frame of the plan. Allocates no pose data."""
    t = div(frame, fps)
    plan.sample(t, plan.state)
    setChannels(plan.channels, plan.state.values, plan.state.handle)
    return figure.applyPose(plan.state.pose)

_frameRow = Float64Array(12)
_toStage = T.Matrix4()

def contactPoint(plan, index, t, out=undefined):
    """Stage point that contact `index` asks its hand to hold at `t`, read from the posed object."""
    if out is undefined:
        out = V()
    stage = plan.figure.root.parent
    _toStage.identity()
    if stage:
        stage.updateWorldMatrix(True, False)
        _toStage.copy(stage.matrixWorld).invert()
    readFrame(plan.contacts[index].frame, t, _toStage, _frameRow, 0)
    return out.set(_frameRow[0], _frameRow[1], _frameRow[2])

# ── Reading handles ──────────────────────────────────────────────────────────
def handlePlace(figure, object_, index):
    """World place of a handle in its object's closed state, in stage metres, with its outward direction."""
    f = anchorsOf(object_).handle[index]
    f.node.updateWorldMatrix(True, False)
    p = anchorPoint(f, V())
    out = anchorAxis(f, "z", V())
    stage = figure.root.parent
    if stage:
        stage.updateWorldMatrix(True, False)
        inv = stage.matrixWorld.clone().invert()
        p.applyMatrix4(inv)
        out.transformDirection(inv)
    return Obj(point=p, out=out, frame=f)

def reachSeconds(distance, floor=0.5):
    """Reach time for a hand path, at least `floor` seconds."""
    return max(floor, planReachDuration(distance))

# ── Writing a choreography ───────────────────────────────────────────────────
def createScript(figure, object_, name):
    """Notebook for a choreography: it keeps the clock and the place while the body phases are laid
    end to end, and hands everything to `planInteraction`.

      walk(points, opts)   steps(path, seconds, opts)   stand(seconds)   standUntil(t)
      drive(op, at)   touch(side, contact)   look(at, target)   bend(channel, amount, times)
      rootAt(t)       place of the body at a time already laid down
    """
    spec = Obj(name=name, body=[], drives=[], lean=[], gaze=[], hands=[[], []], events=Obj())
    def walk(points, opts=undefined, *_):
        phase = walkPhase(figure, points, opts)
        spec.body.append(phase)
        s.clock += phase.seconds
        e = phase.walk.plan.pose(phase.walk.plan.endFrame)
        s.at = stance(e.root.x, e.root.z, e.root.yaw)
        s.feet = [Obj(x=f.pos[0], z=f.pos[2], yaw=f.yaw) for f in e.feet]
        return s.clock
    def steps(path, seconds, opts=undefined, *_):
        if opts is undefined:
            opts = Obj()
        fullPath = [s.at, *path] if truthy(s.at) else path
        feet0 = s.feet if truthy(s.feet) else [footAt(figure, fullPath[0], 0), footAt(figure, fullPath[0], 1)]
        go = makeSteps(figure, merge(Obj(path=fullPath, seconds=seconds), opts), s.clock, feet0)
        dur = max(seconds, go.fsPlan.duration)
        spec.body.append(Obj(steps=merge(Obj(path=fullPath), opts, go=go), seconds=dur))
        s.at = go.end
        s.feet = go.endFeet
        s.clock += dur
        return s.clock
    def stand(seconds, place=undefined, *_):
        if place is undefined:
            place = None
        if place:
            s.at = place
            if not truthy(s.feet):
                s.feet = [footAt(figure, place, 0), footAt(figure, place, 1)]
        if seconds > 1e-6:
            spec.body.append(Obj(stand=s.at, seconds=seconds))
            s.clock += seconds
        return s.clock
    def drive(op, at=undefined, *_):
        spec.drives.append(Obj(op=op, at=at))
        return at + durationOf(op)
    def touch(side, contact, *_):
        spec.hands[side].append(contact)
        return contact
    def look(at=undefined, target=undefined, seconds=undefined, *_):
        spec.gaze.append(Obj(at=max(0, at), target=target, seconds=seconds))
    def bend(channel=undefined, amount=undefined, at=undefined, *_):
        spec.lean.append(Obj(channel=channel, amount=amount, at=at))
    def mark(events=undefined, *_):
        assign(spec.events, events)
    def rootAt(t, *_):
        t0 = 0
        last = s.at
        for p in spec.body:
            if t <= t0 + p.seconds or p == from_end(spec.body, -1):
                if p.walk:
                    plan = p.walk.plan
                    r = plan.pose(clamp(plan.startFrame + (t - t0) * 60, plan.startFrame, plan.endFrame)).root
                    return stance(r.x, r.z, r.yaw)
                if p.stand:
                    return p.stand
                if get(p.steps.go, "fsPlan"):
                    fsPlan = p.steps.go.fsPlan
                    r = fsPlan.pose(clamp((t - t0) / max(EPS, p.seconds) * fsPlan.duration, 0, fsPlan.duration)).root
                    return stance(r.x, r.z, r.yaw)
                path = p.steps.path
                if not s.tracks.has(p):
                    s.tracks.set(p, stepsCurve(path, p.seconds, default(p.steps.ramp, 0.42)))
                return s.tracks.get(p).place(t - t0)
            t0 += p.seconds
            last = p.stand or last
        return last
    def when(test, t=undefined, end=undefined, *_):
        if t is undefined:
            t = 0
        if end is undefined:
            end = s.clock
        q = t
        while q <= end:
            if test(s.rootAt(q), q):
                return q
            q += 1 / 60
        return end
    def apart(side, p=undefined, r=undefined, *_):
        w = (1 if side else -1) * figure.dims.shoulderX
        return math.hypot(p.x - r.x - w * math.cos(r.yaw), p.z - r.z + w * math.sin(r.yaw))
    def within(side, point, t=undefined, end=undefined, reach=undefined, ahead=undefined, *_):
        if reach is undefined:
            reach = 0.56
        if ahead is undefined:
            ahead = -0.24
        q = t
        while q <= end:
            r = s.rootAt(q)
            p = point(q)
            front = (p.x - r.x) * math.sin(r.yaw) + (p.z - r.z) * math.cos(r.yaw)
            if front < ahead * figure.scale:
                return q
            if s.apart(side, p, r) > reach * figure.scale:
                return q
            q += 1 / 60
        return end
    def plan(extra=undefined, *_):
        if extra is undefined:
            extra = Obj()
        return planInteraction(figure, object_, merge(spec, extra, events=merge(spec.events, extra.events)))
    s = Obj(spec=spec, clock=0, at=None, feet=None, tracks=Map(), walk=walk, steps=steps, stand=stand,
        standUntil=lambda t, *_: s.stand(max(0, t - s.clock)), drive=drive, touch=touch, look=look, bend=bend,
        mark=mark, rootAt=rootAt, 
# First time from `t` on at which `test(root)` holds, up to `end`.
when=when, 
# Distance in plan from the shoulder of `side` to a point, for a body at `r`.
apart=apart, 
# Last time up to `end` at which the shoulder of `side` is within `reach` metres of `point(t)`,
# in plan, and the point no less than `ahead` metres in front of the body.
within=within, plan=plan)
    return s

