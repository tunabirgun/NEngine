# SPDX-License-Identifier: MIT
# Translated from src/library/operation_guide.js. Do not edit.
"""NEngine Operation Guide — where a person stands, reaches and walks to work a door or control

`guideOperation(obj, options)` turns the operating record of an object (`openings.js`) into the
geometry and timing a character controller needs. It poses nobody and moves nothing: every
position comes from the record, in the object's own metres, and every query is a pure function
of time. Multiply by `obj.matrixWorld` to go to the world.

Working habits behind it, set by hand from ordinary use: a pull door is taken about half a metre
off the leaf and cleared with one step toward the latch; a push door is let go once it stands
about 50 degrees open, a pull door at about 60, where the hand nearest the hinges takes over the
free edge; the hand settles for 0.3 s before it turns a handle.

Nobody is hurried: at natural pace the hands, the turns and the steps stay inside the calm
tier of `MOTION_LIMITS`. Long reaches take longer, a turn starts before the walk it leads into,
and a leaf that would drag its closer along is shut more slowly.
"""
import math
from ..js import (Float64Array, Obj, RangeError, Uint8Array, at as js_at, default, div, entries, flat as js_flat, fold,
    freeze_data, from_entries, get, irange, is_finite, join, length as js_length, merge, nil, put, rem, same,
    sign as js_sign, slice_of, take, text, truthy, undefined)
from ..kinematics.leaf_dynamics import (doorActionState, evalDoorAction, evalLeaf, evalPress, leafState, pressState)
from ..kinematics.biomech import motionLimit, planMinJerkDuration
from .openings import operationOf, planOperation

PI = math.pi
TAU = 2 * PI
DEG = PI / 180
abs_ = abs
atan2 = math.atan2
cos = math.cos
hypot = math.hypot
max_ = max
min_ = min
sign = js_sign
sin = math.sin
sqrt = math.sqrt

def clamp(v, lo=undefined, hi=undefined):
    return lo if v < lo else hi if v > hi else v

def ease(u, *_):
    c = clamp(u, 0, 1)
    return c * c * c * (10 - 15 * c + 6 * c * c)
# Walks reach their speed in the first steps, keep it, and stop as they began; `r` is the share
# of the time spent on either.
def stroll(u, r=undefined):
    c = clamp(u, 0, 1)
    q = min_(0.5, r)
    area = 1 - q
    def ramp(v):
        s = div(v, q)
        return q * (s * s * s - s * s * s * s / 2)
    if c < q:
        return div(ramp(c), area)
    if c > 1 - q:
        return 1 - div(ramp(1 - c), area)
    return div(c - q / 2, area)

def turnBetween(a, b):
    return rem(rem(b - a, TAU) + 3 * PI, TAU) - PI

def mod(a, *_):
    return rem(rem(a, TAU) + TAU, TAU)

def flat(v=undefined, *_):
    n = hypot(v[0], v[2]) or 1
    return [v[0] / n, v[2] / n]

def wingAngle(h):
    return atan2(h.at[0] - h.palm[0] * 0.07, h.at[2] - h.palm[2] * 0.07)
UP = freeze_data([0, 1, 0])
ZERO = freeze_data([0, 0, 0])

# Body measures as shares of standing height, close to the engine's own figure.
BODY_SHARES = freeze_data(Obj(shoulder=0.8,  # height of the shoulder joint
half=0.104,  # midline to shoulder joint
reach=0.4,  # shoulder joint to the middle of a gripping hand
radius=0.145,  # plan radius that holds shoulders and hips
hang=0.41,  # height of a hand hanging at the side
lean=0.27,  # how far a bent trunk carries the shoulder
))

HABIT = freeze_data(Obj(settle=0.3,  # s from touch to effort
pullRelease=60 * DEG, pushRelease=50 * DEG, walk=1,  # m/s through a doorway
gap=0.03,  # m kept between a body and a moving leaf
ahead=0.35,  # m of path a walker looks along
steps=0.45,  # s to get up to walking speed
))

# Calm limits a little inside `MOTION_LIMITS`, so that easing never touches them.
CALM = freeze_data(Obj(hand=0.92 * motionLimit("handSpeed", "calm"),  # m/s
handAccel=0.9 * motionLimit("handAccel", "calm"),  # m/s^2
walk=0.94 * motionLimit("rootSpeed", "calm"),  # m/s
turn=0.68 * motionLimit("headingRate", "calm") * DEG,  # rad/s; people turn at up to about 130 deg/s as they walk
))

def reachTime(distance, least):
    """Seconds a free hand takes over a distance, and no less than `least`."""
    return max_(least, planMinJerkDuration(distance, CALM.hand, CALM.handAccel))
YIELD = 0.08  # s over which a hand takes up or gives up the motion of what it holds

def contact():
    return Obj(active=False, at=[0, 0, 0], palm=[0, 0, 1], along=[0, 1, 0])

def guideState():
    """Result of `guide.at`. Points are `[x, y, z]`, floor places `[x, z]`, in object metres."""
    return Obj(t=0, phase="", value=0, handle=0, lead=contact(), trail=contact(), body=Obj(at=[0, 0], yaw=0,
        moving=False), gaze=[0, 0, 0])

# ── Moving points ────────────────────────────────────────────────────────────
# Turns `v` by `a` about the unit `axis`, through the point `at` when `v` is a place.
def spin(out, v, axis, a, at=undefined):
    if at is undefined:
        at = ZERO
    c = cos(a)
    s = sin(a)
    x = v[0] - at[0]
    y = v[1] - at[1]
    z = v[2] - at[2]
    d = (axis[0] * x + axis[1] * y + axis[2] * z) * (1 - c)
    out[0] = x * c + (axis[1] * z - axis[2] * y) * s + axis[0] * d + at[0]
    out[1] = y * c + (axis[2] * x - axis[0] * z) * s + axis[1] * d + at[1]
    out[2] = z * c + (axis[0] * y - axis[1] * x) * s + axis[2] * d + at[2]
    return out

def copy(out, v=undefined):
    out[0] = v[0]

    out[1] = v[1]

    out[2] = v[2]

    return out

_at = [0, 0, 0]
_along = [0, 0, 0]

def carry(joint, handle=undefined, value=undefined, turn=undefined, out=undefined):
    """Moves a handle from its rest place to a part value and a handle rotation."""
    own = handle.sign * turn if turn and handle.sign else 0
    spin(_at, handle.at, handle.palm, own, handle.pivot)
    spin(_along, handle.along, handle.palm, own)
    if joint.kind == "hinge" or joint.kind == "turn":
        a = -value if joint.kind == "hinge" else value
        spin(out.at, _at, joint.axis, a, joint.at)
        spin(out.palm, handle.palm, joint.axis, a)
        spin(out.along, _along, joint.axis, a)
    else:
        for i in range(3):
            out.at[i] = _at[i] + joint.along[i] * value
        copy(out.palm, handle.palm)
        copy(out.along, _along)
    return out

# The leaf on the floor plan: its sector angle at a value, and the clear distance from a floor
# place to its nearer face. The hinge line runs along the face the leaf opens toward.
def leafPlan(opts, sector):
    at, width, thickness = opts.at, opts.width, opts.thickness
    way = sign(sector.to - sector["from"]) or 1
    toward = 1 if cos(sector["from"]) * way > 0 else -1
    def angle(value, *_):
        return sector["from"] + way * value
    def gapTo(value, x, z, *_):
        a = angle(value)
        px = x - at[0] - sin(way * value) * toward * thickness / 2
        pz = z - at[2] + cos(way * value) * toward * thickness / 2
        u = clamp(px * cos(a) + pz * sin(a), 0, width)
        return hypot(px - cos(a) * u, pz - sin(a) * u) - thickness / 2
    return Obj(angle=angle, gapTo=gapTo, toward=toward)

# Track of a body on the floor: legs `{ t0, t1, points, walk }` taken in order, each with a smooth
# start and stop. The body keeps its facing on a side step and looks along the path on a walk.
def trackOf(place, faceYaw=undefined, legs=undefined):
    def fn(leg):
        run = [0]
        for i in range(1, js_length(leg.points)):
            run.append(js_at(run, i - 1) + hypot(leg.points[i][0] - js_at(leg.points, i - 1)[0],
                leg.points[i][1] - js_at(leg.points, i - 1)[1]))
        return merge(leg, run=run, length=run[len(run) - 1])
    made = [fn(v) for v in [Obj(t0=-math.inf, t1=-math.inf, points=[place, place]), *legs]]
    p = [0, 0]
    q = [0, 0]
    def along(leg, d=undefined, out=undefined):
        k = 0
        while k < js_length(leg.run) - 2 and d > leg.run[k + 1]:
            k += 1
        span = leg.run[k + 1] - leg.run[k]
        u = (d - leg.run[k]) / span if span > 1e-9 else 0
        for i in range(2):
            out[i] = leg.points[k][i] + (leg.points[k + 1][i] - leg.points[k][i]) * u
    def fn_2(t, out, *_):
        leg = made[0]
        for i in range(1, len(made)):
            if t >= made[i].t0:
                leg = made[i]
        u = clamp(div(t - leg.t0, leg.t1 - leg.t0), 0, 1) if leg.t1 > leg.t0 else 1
        w = stroll(u, div(HABIT.steps, max_(leg.t1 - leg.t0, 1e-6))) if leg.walk else ease(u)
        if leg.timed:
            f = u * (js_length(leg.points) - 1)
            k = min(js_length(leg.points) - 2, math.floor(f))
            frac = f - k
            put(p, 0, leg.points[k][0] + (leg.points[k + 1][0] - leg.points[k][0]) * frac)
            put(p, 1, leg.points[k][1] + (leg.points[k + 1][1] - leg.points[k][1]) * frac)
        else:
            along(leg, w * js_length(leg), p)
        out.at[0] = p[0]
        out.at[1] = p[1]
        out.moving = u > 0 and u < 1 and js_length(leg) > 1e-6
        if leg.yaws:
            f = (u if leg.timed else w) * (js_length(leg.yaws) - 1)
            k = min(js_length(leg.yaws) - 2, math.floor(f))
            a = leg.yaws[k]
            out.yaw = a + turnBetween(a, leg.yaws[k + 1]) * (f - k)
        elif leg.walk:
            along(leg, w * js_length(leg) + HABIT.ahead, q)
            out.yaw = faceYaw + turnBetween(faceYaw, atan2(q[0] - p[0], q[1] - p[1])) * ease((t - leg.t0) / 0.5)
        else:
            out.yaw = default(leg.yaw, faceYaw)
    return fn_2

# The same track as a person can follow it, tabled at 60 Hz: turns are spread over the time they
# need, beginning before the moment that asks for them, and corners are rounded by a tenth of a
# second. `peak` is the fastest step in m/s.
TICK = div(1, 60)

def settle(raw=undefined, end=undefined, turn=undefined, *_):
    n = math.ceil(end / TICK) + 2
    x = Float64Array(n)
    z = Float64Array(n)
    y = Float64Array(n)
    moving = Uint8Array(n)
    s = Obj(at=[0, 0], yaw=0, moving=False)
    for i in range(n):
        raw(i * TICK, s)
        x[i] = s.at[0]
        z[i] = s.at[1]
        y[i] = js_at(y, i - 1) + turnBetween(js_at(y, i - 1), s.yaw) if i else s.yaw
        moving[i] = 1 if s.moving else 0
    # Midway between the closest slow-enough curves above and below; it equals the wish wherever
    # that is slow enough itself.
    step = turn * TICK
    hi = slice_of(y)
    lo = slice_of(y)
    for i in range(1, n):
        hi[i] = max_(hi[i], js_at(hi, i - 1) - step)
        lo[i] = min_(lo[i], js_at(lo, i - 1) + step)
    for i in range(n - 2, -1, -1):
        hi[i] = max_(hi[i], hi[i + 1] - step)
        lo[i] = min_(lo[i], lo[i + 1] + step)
    for i in range(1, n):
        y[i] = clamp((hi[i] + lo[i]) / 2, js_at(y, i - 1) - step, js_at(y, i - 1) + step)
    def soften(list_):
        for pass_ in range(2):
            from_ = slice_of(list_)
            for i in range(n):
                sum = 0
                for d in range(-3, 3 + 1):
                    sum += js_at(from_, clamp(i + d, 0, n - 1))
                list_[i] = sum / 7
    soften(x)
    soften(z)
    soften(y)
    peak = 0
    for i in range(1, n):
        peak = max_(peak, hypot(x[i] - js_at(x, i - 1), z[i] - js_at(z, i - 1)) / TICK)
    def read(list_=undefined, i=undefined, u=undefined, *_):
        a = js_at(list_, max_(0, i - 1))
        b = list_[i]
        c = js_at(list_, i + 1)
        d = js_at(list_, min_(n - 1, i + 2))
        return b + 0.5 * u * (c - a + u * (2 * a - 5 * b + 4 * c - d + u * (3 * (b - c) + d - a)))
    def track(t, res=undefined, *_):
        f = clamp(t / TICK, 0, n - 1.000001)
        i = math.floor(f)
        res.at[0] = read(x, i, f - i)
        res.at[1] = read(z, i, f - i)
        res.yaw = read(y, i, f - i)
        res.moving = js_at(moving, i) == 1
    return Obj(track=track, peak=peak)

# ── One hand's way of working a part ─────────────────────────────────────────
def solve(ctx, *_):
    obj, op, part, action, pace, floor, lead, wall, doorway, handles = ctx.obj, ctx.op, ctx.part, ctx.action, ctx.pace, ctx.floor, ctx.lead, ctx.wall, ctx.doorway, ctx.handles
    joint = part.joint
    body = from_entries([[k, v * ctx.height] for k, v in entries(BODY_SHARES)])
    hand = 1 if lead == "right" else -1
    revolving = part.frame == "revolve"
    control = part.frame == "handle"
    hinged = joint.kind == "hinge"
    upright = hinged and abs_(joint.axis[1]) > 0.5
    sweep = next((s for s in op.sweep if same(s.part, part.id)), undefined) or None
    leaf = leafPlan(joint, sweep) if upright else None
    facing = 1 if handles[0].toward[2] < 0 else -1
    comes = hinged and (handles[0].side == "pull") == (action == "open")

    # Two pulls side by side on one part are for two hands, as on a sash.
    both = not revolving and not control and len(handles) == 2 and abs_(handles[0].at[0] - handles[1].at[0]) > 0.2
    handle = handles[1] if both and hand * facing * (handles[1].at[0] - handles[0].at[0]) > 0 else handles[0]
    second = next((h for h in handles if h != handle), undefined) if both else None

    # From the shoulder of one hand to a point, for a body on the floor.
    seen = contact()
    where = Obj(at=[0, 0], yaw=0, moving=False)
    def span(side, point=undefined, *_):
        return hypot(point[0] - where.at[0] + cos(where.yaw) * side * body.half, point[1] - floor - body.shoulder,
            point[2] - where.at[1] - sin(where.yaw) * side * body.half)

    # ── Start value ──
    from_ = ctx["from"]
    if revolving:
        # A wing stands half a compartment ahead of the walker, who takes that one.
        step = div(TAU, js_length(part.handles))
        from_ = rem(mod(step / 2 - wingAngle(part.handles[0])), step) if nil(from_) else from_
        handle = fold(part.handles, lambda a, b: b if mod(wingAngle(b) + from_) < mod(wingAngle(a) + from_) else a)
    behind = [handle.at[0] - facing * hand * body.half, handle.at[2] + facing * (body.radius + 0.1)]
    if doorway and comes and action == "close":
        # From outside the frame a hand cannot fetch the leaf from full swing: start where it can.
        where.at = behind
        where.yaw = PI if facing > 0 else 0
        from_ = abs_(sweep.to - sweep["from"]) if nil(from_) else from_
        while from_ > 0.2 and span(hand, carry(joint, handle, from_, 0, seen).at) > body.reach + 0.75 * body.lean:
            from_ -= DEG

    # ── The part's own motion ──
    plan = planOperation(obj, Obj({"part": ctx.index, "action": "press" if control and action == "open" else action,
        "from": from_, "to": ctx.to, "pace": pace * ctx.slow}))
    scratch = doorActionState() if plan.kind == "door" else pressState() if plan.kind == "press" else leafState()
    def read(tau=undefined, *_):
        t = max_(0, tau)
        if plan.kind == "door":
            return evalDoorAction(t, plan.plan, scratch).angle
        if plan.kind == "press":
            evalPress(t, plan.plan, scratch)
            return plan.travel - scratch.depth if truthy(plan.back) else plan.sign * scratch.depth
        return evalLeaf(t, plan.plan, scratch).position
    length = plan.plan.duration
    first = read(0)
    last = read(plan.plan.press if plan.kind == "press" else length)
    travel = last - first

    # ── Where to stand ──
    start = slice_of(carry(joint, handle, first, 0, seen).at)
    rest = [-handle.toward[0], 0, -handle.toward[2]]
    out = flat(spin([0, 0, 0], rest, joint.axis, -first) if upright else rest)
    right = [out[1], -out[0]]
    faceYaw = atan2(-out[0], -out[1])
    level = sqrt(max_(0.05 ** 2, body.reach ** 2 - (start[1] - floor - body.shoulder) ** 2))
    comfortable = clamp(0.84 * level, 0.3, 0.62)
    middle = [(handle.at[0] + second.at[0]) / 2 if both else start[0], start[2]]
    # Keeps a place in front of the wall unless it lies in the opening.
    def inFront(p):
        open = doorway and abs_(p[0] - ctx.middle) + body.radius < ctx.opening / 2
        return p if open else [p[0], facing * max_(facing * p[1], wall + body.radius + 0.02)]
    def before(depth):
        return inFront([middle[i] + out[i] * depth - (0 if both else right[i] * hand * body.half) for i in [0, 1]])
    # Floor spot clear of a closing upright leaf at angle `v`, facing its handle.
    def closeSpot(v):
        hAt = carry(joint, handle, v, 0, seen).at
        oV = flat(spin([0, 0, 0], rest, joint.axis, -v))
        rV = [oV[1], -oV[0]]
        depth = max_(comfortable, body.radius + HABIT.gap + 0.04)
        pt = inFront([hAt[0] + oV[0] * depth - rV[0] * hand * body.half, hAt[2] + oV[1] * depth - rV[1] * hand
            * body.half])
        need = body.radius + HABIT.gap + 0.015
        if leaf.gapTo(v, pt[0], pt[1]) < need:
            # Push outward from the leaf's face (or into the room when the leaf is folded past 90 deg).
            pushX = oV[0]
            pushZ = oV[1] if facing * oV[1] >= 0 else facing
            nrm = hypot(pushX, pushZ) or 1
            k = 0
            while k < 40 and leaf.gapTo(v, pt[0], pt[1]) < need:
                pt = inFront([pt[0] + pushX / nrm * 0.025, pt[1] + pushZ / nrm * 0.025])
                k += 1
        yaw = atan2(hAt[0] - pt[0], hAt[2] - pt[1])
        return Obj(pt=pt, yaw=yaw)
    place = before(comfortable)
    aside = None
    if upright and comes:
        clear_2 = joint.width + body.radius + HABIT.gap + 0.01
        def free(p, *_):
            return hypot(p[0] - joint.at[0], p[1] - joint.at[2]) > clear_2
        if doorway and action == "close":
            place = behind
        else:
            # A small leaf is worked from beyond its arc if the arm allows; a door from beside it.
            d = comfortable
            while not doorway and not free(place) and d < level + 0.7 * body.lean:
                place = before(d)
                d += 0.02
            if not free(place):
                aside = inFront([joint.at[0] + (sign(handle.at[0] - joint.at[0]) or 1) * clear_2,
                    joint.at[2] + facing * max_(body.radius + 0.06, 0.34)])
    elif upright and action == "close" and not comes:
        firstSpot = closeSpot(first)
        place = firstSpot.pt
        faceYaw = firstSpot.yaw
    elif joint.kind == "slide" and abs_(joint.along[2]) > 0.5:
        # A drawer starts within reach and the body steps back as it pulls out.
        place = before(max_(comfortable, body.radius + 0.05))
    elif hinged and not upright and comes and sweep.min[1] - floor < ctx.height:
        # A flap that tilts into the room at body height needs its whole depth.
        place = before(max_(comfortable, (sweep.max[2] if facing > 0 else -sweep.min[2]) - facing * start[2]
            + body.radius + HABIT.gap))
    elif revolving:
        place = [0, joint.width + body.radius + 0.3]

    # ── Clock ──
    def hang(state=undefined, side=undefined, res=undefined):
        res[0] = state.at[0] - cos(state.yaw) * side * body.half
        res[1] = floor + body.hang
        res[2] = state.at[1] + sin(state.yaw) * side * body.half
        return res
    side0 = hang(Obj(at=place, yaw=faceYaw), hand, [0, 0, 0])
    swing = div(reachTime(hypot(start[0] - side0[0], start[1] - side0[1], start[2] - side0[2]), 0.45), pace)
    touch = max_(swing, div(0.9, pace)) if revolving else swing
    grip = touch + div(0.04 if control else HABIT.settle, pace)
    moves = grip + (plan.plan.start if plan.kind == "door" else 0)
    rests = grip + length
    # First moment at which the part has come to a value.
    def when(value, *_):
        share = div(value - first, travel) if travel else 1
        if share >= 1:
            return rests
        lo = 0
        hi = length
        for k in range(40):
            mid = (lo + hi) / 2
            if div(read(mid) - first, travel) < share:
                lo = mid
            else:
                hi = mid
        return grip + hi

    # ── Steps, walk and release ──
    legs = []
    path = None
    track = None
    release = grip + plan.plan.press + (plan.plan.hold if is_finite(plan.plan.hold)
        else 0) + 0.02 if control else rests + 0.08
    if revolving:
        ring = joint.width * 0.58
        gone = joint.width + body.radius + 0.35
        release = when(first + 0.97 * PI)
        path = Obj({"points": [place, [0, ring], [ring, 0], [0, -ring], [0, -gone]], "from": 0,
            "to": release + div(max_(0.9, planMinJerkDuration(gone - ring, 0.9 * CALM.walk)), pace), "tight": False})
        enter = trackOf(place, faceYaw, [Obj(t0=0, t1=touch, points=[place, [0, ring]], walk=True)])
        state = leafState()
        # Inside, the walker keeps the middle of the compartment and leaves half a turn later.
        def track_2(t, res=undefined, *_):
            if t <= grip:
                enter(t, res)
                return
            a = min_(evalLeaf(t - grip, plan.plan, state).position - first, PI)
            leave = ease(div(t - release + 0.15, path.to - release + 0.15))
            r = ring + (gone - ring) * leave
            res.at[0] = r * sin(a)
            res.at[1] = r * cos(a)
            res.yaw = PI + (a - PI / 2) * (1 - leave) * ease((t - grip) / 0.8)
            res.moving = leave < 1
        track = track_2
    else:
        if truthy(aside):
            # Out of the way before the leaf gets there, but not before the hand is on the handle.
            lasts = div(max_(0.5, planMinJerkDuration(hypot(aside[0] - place[0], aside[1] - place[1]), CALM.walk)),
                pace)
            def clears(t0):
                go = trackOf(place, faceYaw, [Obj(t0=t0, t1=t0 + lasts, points=[place, aside])])
                t = t0
                while leaf and t <= t0 + lasts:
                    go(t, where)
                    if leaf.gapTo(read(t - grip), where.at[0], where.at[1]) < body.radius + HABIT.gap / 2:
                        return False
                    t += 0.02
                return True
            t0 = moves - 0.12
            while t0 - 0.04 > touch and not clears(t0):
                t0 -= 0.04
            legs.append(Obj(t0=t0, t1=t0 + lasts, points=[place, aside]))
        if upright and action == "close" and not comes:
            # Walk the leaf shut around the outside of its arc, keeping clear of its face at every instant.
            steps = max_(8, math.ceil(abs_(first - last) / (10 * DEG)))
            points = []
            yaws = []
            for i in irange(0, steps, last=True):
                ti = moves + div((rests - moves) * i, steps)
                sp = closeSpot(read(ti - grip))
                points.append(sp.pt)
                yaws.append(sp.yaw)
            legs.append(Obj(t0=moves, t1=rests, points=points, yaws=yaws, timed=True))
        if joint.kind == "slide" and abs_(joint.along[2]) > 0.5:
            endDepth = max_(comfortable, abs_(travel) + body.radius + 0.05) if action == "open" else max_(body.radius
                + 0.05, comfortable - abs_(travel))
            endAt = before(endDepth)
            if hypot(endAt[0] - place[0], endAt[1] - place[1]) > 0.02:
                legs.append(Obj(t0=moves, t1=rests, points=[place, endAt]))
        if joint.kind == "slide" and abs_(joint.along[0]) > 0.5:
            follow_2 = sign(travel) * joint.along[0] * max_(0, abs_(travel) - 0.3)
            if follow_2:
                legs.append(Obj(t0=moves, t1=rests, points=[place, [place[0] + follow_2, place[1]]]))
        if upright and doorway and action == "open":
            release = when(HABIT.pullRelease if comes else HABIT.pushRelease)
        if ctx.walks:
            here = legs[len(legs) - 1].points[1] if len(legs) else place
            room = joint.width - joint.thickness if hinged else abs_(travel)
            centre = joint.at[0] + cos(sweep["from"]) * ((joint.width + joint.thickness)
                / 2) if hinged else (joint.box.min[0] + joint.box.max[0]) / 2 + joint.along[0] * (abs_(travel)
                - joint.box.max[0] + joint.box.min[0]) / 2
            tight = room < 2 * (body.radius + HABIT.gap)
            girth = max_(0.12, room / 2 - 0.03) if tight else body.radius
            near = wall + body.radius + 0.04
            points_2 = [here, [centre, facing * near], [centre, -facing * (near + 0.66)]]
            lasts_2 = div(hypot(centre - here[0], points_2[1][1] - here[1]) + 2 * near + 0.66, HABIT.walk * pace) + 0.25
            # Set off as early as the leaf allows over the whole walk.
            def safe(t0):
                if not leaf:
                    return True
                go = trackOf(place, faceYaw, [*legs, Obj(t0=t0, t1=t0 + lasts_2, points=points_2, walk=True)])
                t = t0
                while t <= max_(t0 + lasts_2, rests):
                    go(t, where)
                    if leaf.gapTo(read(t - grip), where.at[0], where.at[1]) < girth + HABIT.gap / 2:
                        return False
                    t += 0.02
                return True
            t0 = max_(legs[len(legs) - 1].t1 if len(legs) else 0, moves - 0.2 if leaf else when(first + 0.85 * travel))
            while t0 < rests and not safe(t0):
                t0 += 0.04
            legs.append(Obj(t0=t0, t1=t0 + lasts_2, points=points_2, walk=True))
            path = Obj({"points": points_2, "from": t0, "to": t0 + lasts_2, "tight": tight})
        track = trackOf(place, faceYaw, legs)
    # As far as a body can follow it, and how fast its feet have to go.
    src = settle(track, max_(rests, release, path.to if path else 0, legs[len(legs) - 1].t1 if len(legs) else 0) + 2,
        CALM.turn * max_(1, pace))
    followed, peak = src.track, src.peak
    track = followed
    # Whether the leaf ever comes closer to the body than its girth.
    clear = True
    if leaf and not revolving:
        girth_2 = max_(0.12, (joint.width - joint.thickness) / 2 - 0.03) if get(path, "tight") else body.radius
        t = 0
        while clear and t <= max_(rests, release, path.to if path else 0):
            track(t, where)
            clear = leaf.gapTo(read(t - grip), where.at[0], where.at[1]) >= girth_2
            t += 0.02

    # ── How long each arm can hold on ──
    easy = body.reach + 0.8 * body.lean
    if upright and action == "open":
        # A leaf already on its way may be let go and swing on, so no arm is stretched for it.
        t = moves
        while t < release:
            track(t, where)
            value = read(t - grip)
            if value > 0.35 and span(hand, carry(joint, handle, value, scratch.handle, seen).at) > easy:
                release = t
            t += 0.02
    edge = Obj(at=[joint.at[0] + cos(sweep["from"]) * joint.width, floor + clamp(0.62 * ctx.height, 0.7, 1.2),
        joint.at[2] - leaf.toward * joint.thickness / 2], palm=[cos(sweep["from"]), 0, 0], along=UP, pivot=ZERO,
        sign=0) if upright else None
    follow = None
    if path and upright and comes and cos(sweep["from"]) * facing * hand > 0:
        # The hand nearest the hinges takes the free edge and sees the leaf on.
        on = max_(moves + 0.6 * swing, release - 0.12)
        stop = when(first + 0.97 * travel)
        off = on
        while off < stop:
            track(off, where)
            if span(-hand, carry(joint, edge, read(off - grip), 0, seen).at) > easy:
                break
            off += 0.02
        if off - on > 0.25:
            follow = Obj(on=on, off=off)
    needed = 0
    t = touch
    while t <= release:
        track(t, where)
        value = read(t - grip)
        turn = scratch.handle if plan.kind == "door" else 0
        needed = max_(needed, span(hand, carry(joint, handle, value, turn, seen).at))
        if both:
            needed = max_(needed, span(-hand, carry(joint, second, value, turn, seen).at))
        t += 0.02
    # One hand from the body's side to a contact and back. The way there and back is laid out in the
    # body's own frame, so walking and turning carry the arm along instead of whipping it, and it
    # takes up the motion of what it grips and gives it up again without a jerk.
    def holdOf(side, what, on, off, turns):
        idle = [-side * body.half, body.hang, 0]
        def place3(t):
            track(t, where)
            value = read(t - grip)
            carry(joint, what, value, scratch.handle if turns and plan.kind == "door" else 0, seen)
            dx = seen.at[0] - where.at[0]
            dz = seen.at[2] - where.at[1]
            return [dx * cos(where.yaw) - dz * sin(where.yaw), seen.at[1] - floor,
                dx * sin(where.yaw) + dz * cos(where.yaw)]
        tick = div(1, 120)
        at0 = place3(on)
        next_ = place3(on + tick)
        at1 = place3(off)
        before1 = place3(off - tick)
        def far(p):
            return hypot(p[0] - idle[0], p[1] - idle[1], p[2] - idle[2])
        return Obj(side=side, what=what, on=on, off=off, turns=turns, idle=idle, at0=at0, at1=at1,
            v0=[(next_[i] - q) / tick for i, q in enumerate(at0)], v1=[(q - before1[i]) / tick for i,
            q in enumerate(at1)], reach=min_(on, div(reachTime(far(at0), 0.45), pace)), leave=div(reachTime(far(at1),
            0.35), pace))
    leading = holdOf(hand, handle, touch, release, True)
    trailing = holdOf(-hand, second, touch, release, True) if both else holdOf(-hand, edge, follow.on, follow.off,
        False) if follow else None
    return Obj(lead=lead, hand=hand, body=body, both=both, handle=handle, plan=plan, scratch=scratch, read=read,
        first=first, last=last, place=place, faceYaw=faceYaw, touch=touch, grip=grip, moves=moves, rests=rests,
        release=release, path=path, track=track, peak=peak, clear=clear, follow=follow, leaf=leaf, sweep=sweep,
        needed=needed, leading=leading, trailing=trailing, seconds=max_(release + leading.leave, rests,
        path.to if path else 0, trailing.off + trailing.leave if trailing else 0))

# ── Guide ────────────────────────────────────────────────────────────────────
def guideOperation(obj, opts=undefined):
    """Plans one operation for one person.

      part         index of the operable part (default 0)
      action       'open' (also slides, turns and presses) or 'close'
      side         'pull' or 'push' for a hinged leaf, by default the first handle's side
      height       standing height, in metres of the object
      handedness   'right' or 'left': the hand that leads unless only the other can reach
      pace         1 natural, 0.7 careful, 1.35 brisk
      through      walk through afterwards; true for doors that are opened, false for the rest
      from, to     part values to work between, by default the ends of its range
      floor        height of the floor under the person in the object's metres; by default the
                   object's own foot, or the usual sill or mounting height below it

    Returns a frozen guide:

      seconds, timeline   whole length, and `{ touch, grip, start, release, end, pass }` in seconds:
                          first touch, effort, the part's first movement, the lead hand's release,
                          the part at rest, and `[from, to]` of the walk or null
      plan                the part's motion: `driveOperation(plan, t - timeline.grip)` poses it in
                          step with the guide
      stand               `{ at: [x, z], yaw }` before the reach; yaw 0 faces +Z, as for figures
      hands               `{ lead, trail, both }`: `trail` is null when no second hand is needed
      reach               `{ needed, limit, lean, ok }` in metres: the longest stretch from the
                          shoulder, an arm's length, and what the trunk has to add. `ok` is false
                          beyond a bent trunk, as for a clerestory ring that needs a pole
      values, floor       `[from, to]` of the part, and the floor height used
      radius              plan radius of the body
      path                `{ points: [[x, z], ...], from, to, tight }` or null; `tight` means the
                          shoulders have to turn to pass
      at(t, out)          everything at a moment, see `guideState`. A hand that is not `active` is
                          on its way to or from the body's side
      keepOut(t, horizon, out)   floor region the part sweeps from `t` to `t + horizon`:
                          `{ shape: 'sector', hinge, radius, from, to, thickness }` with angles from
                          +X toward +Z and the leaf's thickness behind them, or `{ shape: 'box',
                          min, max }`, or null for a control. With `inside: true`, for a person in
                          a revolving door, the sector is the compartment to stay in

    Both queries reuse their result when `out` is left out, and allocate nothing.
    """
    opts = default(opts, Obj())
    index = opts.part
    if index is undefined:
        index = 0
    action = opts.action
    if action is undefined:
        action = "open"
    side = opts.side
    if side is undefined:
        side = None
    height = opts.height
    if height is undefined:
        height = 1.72
    handedness = opts.handedness
    if handedness is undefined:
        handedness = "right"
    pace = opts.pace
    if pace is undefined:
        pace = 1
    through = opts.through
    if through is undefined:
        through = True
    from_ = opts["from"]
    if from_ is undefined:
        from_ = None
    to = opts.to
    if to is undefined:
        to = None
    floor = opts.floor
    if floor is undefined:
        floor = None
    fn = "guideOperation"
    op = operationOf(obj)
    part = get(op, "parts", index)
    if not part:
        raise RangeError(f"{fn}: {text(get(obj, "name") or "object")} has no operable part {text(index)}")
    if not (height >= 0.9 and height <= 2.3):
        raise RangeError(f"{fn}: height must be a standing height from 0.9 to 2.3 m (got {text(height)})")
    if handedness != "right" and handedness != "left":
        raise RangeError(f"{fn}: handedness must be 'right' or 'left' (got {handedness})")
    if action != "open" and action != "close":
        raise RangeError(f"{fn}: action must be 'open' or 'close' (got {action})")
    if not pace > 0:
        raise RangeError(f"{fn}: pace must be positive (got {text(pace)})")
    wanted = side or get(js_at(part.handles, 0), "side")
    sided = [h for h in part.handles if h.side == wanted]
    if not len(sided):
        raise RangeError(f"{fn}: {text(obj.name)} {text(part.id)} has no {text(wanted or "")} handle (it has {join([h.side for h in part.handles], ", ") or "none"})")

    info = obj.userData.info
    joint = part.joint
    ground = -default(info.sill if nil(info.mountY) else info.mountY, 0) if nil(floor) else floor
    foot, top = take([joint.box.min[1], joint.box.max[1]] if joint.box else [default(get(joint.at, 1), 0),
        default(get(joint.at, 1), 0) + default(joint.height, 0)], 2)
    doorway = part.frame != "handle" and op.type != "curtain" and foot - ground < 0.3 and top - foot > 1.4 and default(joint.width,
        1) > 0.38
    spans = js_flat([[s.hinge[0], s.hinge[0] + cos(s["from"]) * s.radius] for s in [s for s in op.sweep
        if s.shape == "sector"]])
    ctx = Obj({"obj": obj, "op": op, "part": part, "index": index, "action": action, "height": height, "pace": pace,
        "floor": ground, "from": from_, "to": to, "doorway": doorway, "walks": doorway and action == "open" and through,
        "handles": [h for h in sided if js_at(h.toward, 2) == js_at(sided[0].toward, 2)],
        "wall": default(info.wallDepth if nil(got := get(info.fit, "depth")) else got, 0) / 2, "opening": max(spans,
        default=-math.inf) - min(spans, default=math.inf) if len(spans) else 0, "middle": (max(spans,
        default=-math.inf) + min(spans, default=math.inf)) / 2 if len(spans) else 0})
    # A part that drags the person along faster than a calm walk, or that would catch a person
    # stepping clear, is worked more slowly.
    def unhurried(lead, *_):
        slow = 1
        best = solve(merge(ctx, lead=lead, slow=slow))
        for k in range(6):
            hurried = best.peak > CALM.walk * max_(1, pace) * 1.02
            if not hurried and best.clear:
                break
            slow *= clamp(div(0.97 * CALM.walk * max_(1, pace), best.peak), 0.5, 0.95) if hurried else 0.85
            best = solve(merge(ctx, lead=lead, slow=slow))
        return best
    made = unhurried(handedness)
    reachMax = made.body.reach + made.body.lean
    if not made.both and made.needed > reachMax:
        swapped = unhurried("left" if handedness == "right" else "right")
        if swapped.needed <= reachMax or swapped.needed < made.needed - 0.05:
            made = swapped
    lead, hand, body, both, handle, plan, scratch, read, first, last, place, touch, grip, moves, rests, release, path, track, follow, leaf, sweep, needed, leading, trailing, seconds = made.lead, made.hand, made.body, made.both, made.handle, made.plan, made.scratch, made.read, made.first, made.last, made.place, made.touch, made.grip, made.moves, made.rests, made.release, made.path, made.track, made.follow, made.leaf, made.sweep, made.needed, made.leading, made.trailing, made.seconds
    revolving = part.frame == "revolve"
    end = undefined if nil(path) else js_at(path.points, js_length(path.points) - 1)
    goal = [end[0], ground + 0.93 * height, end[1]] if truthy(end) else None
    grab = contact()
    own = guideState()
    ownRegion = Obj()

    # Writes one hand at time `t`; without a hold it hangs at the body's side.
    def pose(res=undefined, side=undefined, h=undefined, t=undefined, body0=undefined):
        c = cos(body0.yaw)
        s = sin(body0.yaw)
        res.active = bool(h) and t >= h.on - 1e-9 and t <= h.off + 1e-9
        if h:
            # Before and after the contact the palm keeps the pose it has at its ends.
            value = read(clamp(t, h.on, h.off) - grip)
            carry(joint, h.what, value, scratch.handle if truthy(h.turns) and plan.kind == "door" else 0, grab)
            copy(res.palm, grab.palm)
            copy(res.along, grab.along)
            if truthy(res.active):
                copy(res.at, grab.at)
                return
        x = -side * body.half
        y = body.hang
        z = 0
        if h:
            early = t < h.on
            w = ease(div(t - h.on + h.reach, h.reach)) if early else 1 - ease(div(t - h.off, h.leave))
            lag = -YIELD * (1 - math.exp((t - h.on) / YIELD)) if early else YIELD * (1 - math.exp((h.off - t) / YIELD))
            p = h.at0 if early else h.at1
            v = h.v0 if early else h.v1
            x += (p[0] + v[0] * lag - x) * w
            y += (p[1] + v[1] * lag - y) * w
            z += (p[2] + v[2] * lag - z) * w
        res.at[0] = body0.at[0] + x * c + z * s
        res.at[1] = ground + y
        res.at[2] = body0.at[1] - x * s + z * c

    def at(t=undefined, out=undefined, *_):
        if out is undefined:
            out = own
        track(t, out.body)
        pose(out.trail, -hand, trailing, t, out.body)
        pose(out.lead, hand, leading, t, out.body)
        value = read(t - grip)
        turn = scratch.handle if plan.kind == "door" else 0
        out.t = t
        out.value = value
        out.handle = turn
        carry(joint, handle, value, turn, grab)
        copy(out.gaze, goal if truthy(goal) and t >= release - 0.3 else grab.at)
        out.phase = "reach" if t < touch else "grip" if t < grip else "handle" if t < moves else "move" if t < min_(release,
            rests) else "follow" if t < rests else "pass" if path and t < path.to else "withdraw" if t < seconds else "done"
        return out

    def keepOut(t, horizon=undefined, out=undefined, *_):
        if horizon is undefined:
            horizon = 0.25
        if out is undefined:
            out = ownRegion
        if part.frame == "handle":
            return None
        a = read(t - grip)
        b = read(t + horizon - grip)
        out.shape = "sector" if leaf or revolving else "box"
        out.inside = False
        if leaf:
            out.hinge = sweep.hinge
            out["from"] = leaf.angle(a)
            out.to = leaf.angle(b)
            out.thickness = joint.thickness
        elif revolving:
            # The compartment behind the wing that is pushed, where that wing stands at `t`.
            out.hinge = sweep.center
            out.inside = t > 0 and t < path.to
            out.to = PI / 2 - wingAngle(handle) - a
            out["from"] = out.to + (div(TAU, js_length(part.handles)) if out.inside else TAU)
            out.thickness = 0
        else:
            box = joint.box or sweep
            out.min = copy(out.min if truthy(out.min) else [0, 0, 0], box.min)
            out.max = copy(out.max if truthy(out.max) else [0, 0, 0], box.max)
            i = 0
            while joint.box and i < 3:
                out.min[i] += min_(joint.along[i] * a, joint.along[i] * b)
                out.max[i] += max_(joint.along[i] * a, joint.along[i] * b)
                i += 1
            return out
        out.radius = joint.width
        return out

    return freeze_data(Obj(object=obj.name, part=part.id, type=op.type, action=action, side=wanted, height=height,
        handedness=handedness, seconds=seconds, plan=plan, timeline=freeze_data(Obj({"touch": touch, "grip": grip,
        "start": moves, "release": release, "end": rests, "pass": freeze_data([path["from"],
        path.to]) if path else None})), stand=freeze_data(Obj(at=freeze_data(slice_of(place)), yaw=made.faceYaw)),
        hands=freeze_data(Obj(lead=lead, trail=("left" if lead == "right" else "right") if both or follow else None,
        both=both)), reach=freeze_data(Obj(needed=needed, limit=body.reach, lean=max_(0, needed - body.reach),
        ok=needed <= body.reach + body.lean)), values=freeze_data([first, last]), floor=ground, radius=body.radius,
        path=freeze_data(merge(path, points=freeze_data([freeze_data(slice_of(p)) for p in path.points]))) if path
        else None, at=at, keepOut=keepOut))

