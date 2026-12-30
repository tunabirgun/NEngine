# SPDX-License-Identifier: MIT
# Translated from src/characters/door_actions.js. Do not edit.
"""NEngine Door Actions — opening, passing, holding, closing, knocking and fetching with the whole body

Every planner reads the operating record of a door (`userData.info.operation`) and returns a
frozen plan of `planInteraction`: play it with `applyInteraction(figure, plan, frame)`.
Durations come from the leaf-dynamics plans and the reach, step and head-turn planners, so a
bronze door takes its time and a cupboard does not. Distances scale with the figure. A plan that
would put the body through a leaf, a jamb or a drawer front is not returned: the planner tries
small variations and then throws a `RangeError` that says what is in the way.

  planDoorPassage        hinged door, pulled or pushed: approach, handle, leaf, passage, and
                         the door left open, closed behind, or released to its closer
  planDoorClose          close a door that stands open, from either side
  planDoorPeek           open a hand's breadth, look in, close
  planDoorHold           open for somebody else and hold the door clear of the opening
  planDoorKnock          knock and wait
  planDoubleDoors        both leaves at once (including heavy bronze doors with body weight)
  planSlidingPassage     shoji and barn sliders
  planRevolvingPassage   in step with the wing, inside its compartment
  planCupboardFetch      cabinet door or drawer: open, crouch if low, reach in, close

Which hand does what follows filmed people: the hand nearest the latch opens, the hand nearest
the hinges sees the leaf on. A pull door is drawn with the body: one step back at the pace of the
handle, a change of hands where the shoulders come round the edge, then straight through. A push
door is followed in. The change of hands leaves the leaf to its own momentum for under half a
second, and it gains no speed in that time.
Step, grip and passage times are those of filmed door actions (`OPERATION_SOURCES`); the push
point is 250 to 350 mm from the edge (Chang & Drury 2007).
"""
import math
from ..js import (Error, Map, Obj, RangeError, Regex, assign, at as js_at, default, div, fields, filter_with, fixed,
    fold as js_fold, freeze_data, get, irange, iround, is_finite, is_integer, length, merge, nil, put, rem, set_length,
    sign as js_sign, some, sort, take as js_take, text, truthy, undefined)
from ..core import three as T
from ..core.math import (DEG, clamp, lerp, pi, wrapAngle)
from ..kinematics.index import minJerk, planTurnDuration
from ..library.anchors import anchorsOf
from ..library.openings import operationOf, planOperation
from .door_geometry import (bodyRoom, fitOperation, hingedPart, momentOf, objectGuide, planPasses, positionAt, sideOf,
    untilClear)
from .interaction_grips import (CONTACT_SHAPES, fingerOn, gripFor, palmOn, pinchAt, slideGrip)
from .interaction import (createScript, fixedFrame, handleFrame, headingOf, leafFrame, reachSeconds, stageFrameOf,
    stance)

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)
GRIP_SETTLE = 0.2  # s from touching the handle to turning it
EYE = 0.93  # of the figure's height

def bodyMass(figure):
    return 22 * figure.dims.height ** 2

# How far a body must lean to push or pull with a force: the weight has to move by F h / m g for
# the force at hand height h to balance. A light door needs a couple of degrees, a bronze leaf ten.
def leanFor(figure, force, height):
    shift = div(force * height, bodyMass(figure) * 9.81)
    return clamp(div(shift, figure.dims.hipStand), 0.02, 0.24)

def peakForce(op):
    return default((op.plan.swing or op.plan).peakForce, 30)

# Trunk and pelvis work against a leaf while it gains speed; `sign` is +1 to push, -1 to pull.
def putWeight(s, figure, op, at, height, sign):
    a = leanFor(figure, peakForce(op), height)
    start = at + default(op.plan.start, 0)
    swing = op.plan.swing or op.plan
    rise = default(js_at(swing.t, 1), 0.4)
    times = [start - 0.3, start + 0.35 * rise, start + max(0.25, 0.8 * rise), start + rise + 0.55]
    s.bend("pitch", sign * 0.62 * a, times)
    s.bend("ahead", sign * 0.3 * a, times)
    if a > 0.1:
        s.bend("sink", 0.24 * a, times)
    return a

def need(ok, message, *_):
    if not ok:
        raise RangeError(message)

# Turn of the wrist that starts a knob early, so the end of the turn stays comfortable.
def preTurn(note, release):
    return -0.38 * note.sign * release if get(note, "sign") else 0

# ── Hinged doors ─────────────────────────────────────────────────────────────
def planDoorPassage(figure, door, opts=undefined):
    """A hinged door, walked through.

    `side` is `'pull'` (the leaf comes to the figure) or `'push'`. `after` is `'leave'` (stays
    open), `'close'` (closed behind) or `'closer'` (its own closer shuts it; needs one). `approach`
    and `depart` are the metres walked before and after; zero starts or ends at the door. `open`
    limits the opening angle, `pace` scales hand and feet together (0.8 careful to 1.2 brisk).
    """
    part, side, after, approach, depart, open, pace = fields(opts, part=0, side="pull", after=None, approach=1.5,
        depart=1.4, open=None, pace=1)
    d = hingedPart(figure, door, part)
    need(side == "pull" or side == "push", f"planDoorPassage: side must be 'pull' or 'push' (got {side})")
    finish = ("closer" if d.hinge.closer else "leave") if nil(after) else after
    need(finish in ("leave", "close", "closer",), f"planDoorPassage: unknown ending '{text(finish)}'")
    need(finish != "closer" or d.hinge.closer, f"planDoorPassage: {text(door.name)} has no closer")
    need(d[side], f"planDoorPassage: {text(door.name)} has no handle on its {side} side")
    # A door to be shut again is opened no further than the arm can fetch it back from.
    need(finish != "close" or d.w < 1.1,
        f"planDoorPassage: {text(door.name)} is too wide to be shut in passing; close it with planDoorClose")
    fetch = min(50 * DEG, math.asin(min(1, got if truthy(got := div(0.63 * figure.scale, get(d.pull, "a"))) else 1)))
    limit = min(d.hinge.max, ((71 if d.w > 1.1 else 85) if finish != "close" else div(fetch,
        DEG) if side == "pull" else 60) * DEG if nil(open) else open)
    if side != "pull":
        return untilClear(lambda i, last: pushThrough(figure, door, d, Obj(limit=limit, finish=finish,
            approach=approach, depart=depart, pace=pace, extra=i, bent=get(last, "bent"))))
    # Take the smallest lead-hand retreat clearance bonus at which the leaf is free and wrists stay comfortable, so build 1.0 stays at 0.
    best = None
    lastErr = None
    for clearPad in [0, 0.015, 0.03]:
        try:
            results = Map()
            def fn(i, last):
                made = pullThrough(figure, door, d, Obj(limit=limit, finish=finish, approach=approach, depart=depart,
                    pace=pace, extra=i, bent=get(last, "bent"), clearPad=clearPad))
                results.set(made.plan, made)
                return made
            plan = untilClear(fn)
            chosen = results.get(plan)
            bent = undefined if nil(got_2 := get(chosen, "bent")) else some(got_2, is_finite)
            if not bent or planPasses(plan, ["WRIST_BENT"]):
                return plan
            if not best:
                best = plan
        except Error as err:
            lastErr = err
    if best:
        return best
    raise lastErr

# Opening plan whose leaf has stopped gaining speed by `steady` radians, so that it can run on for
# a moment between one hand and the other without seeming to drive itself, and which is no further
# than `toes` radians open after `clear` seconds, when the feet have left its arc.
def openSteadily(door, part, limit, pace, steady, toes, clear):
    op = planOperation(door, Obj(part=part, action="open", to=limit, pace=pace))
    start = default(op.plan.start, 0)
    i = 0
    while i < 24 and (positionAt(op, start + op.plan.swing.t[1]) > steady or positionAt(op, start + clear) > toes):
        op = planOperation(door, Obj(part=part, action="open", to=limit, pace=pace,
            peakSpeed=op.plan.swing.peakSpeed * 0.95))
        i += 1
    return op

# How far the shoulder of `side` stands off the far face of a leaf at angle `q`; negative on the near side.
def shoulderPast(figure, d, r, side, q):
    w = (1 if side else -1) * figure.dims.shoulderX
    a, n = js_take(d.local(Obj(x=r.x + w * math.cos(r.yaw), z=r.z - w * math.sin(r.yaw))), 2)
    return a * math.sin(q) - n * math.cos(q)

# Pulled open. The hand nearest the latch turns the handle and draws the leaf while the feet take
# one step back, clear of its arc. It lets go when the arm would have to reach round the edge. The
# hand nearest the hinges meets the far face as soon as its shoulder has come round, and the body
# goes straight through on the line the edge has just left.
def pullThrough(figure, door, d, opts):
    limit, finish, approach, depart, pace, extra, bent, clearPad = fields(opts, limit=undefined, finish=undefined,
        approach=undefined, depart=undefined, pace=undefined, extra=undefined, bent=undefined, clearPad=0)
    k = figure.scale
    part = d.part
    h = d.pull
    lead = h.lead
    trail = 1 - lead
    s = createScript(figure, door, "pull passage")
    wide = d.w > 1.1
    # With a horizontal lever the near hand wraps over the bar. Give it
    # space to peel away before the other arm reaches around the leaf.
    # Shorter arms meet the far face nearer its edge and a little later.
    transfer = not wide and finish != "close" and limit >= 75 * DEG and h.place.frame.kind == "lever"
    shortReach = clamp((1 - k) / 0.09)
    def fit(regular, short, *_):
        return lerp(regular, short, shortReach)
    more = (0.05 if wide else 0.012) * extra * k
    vary = (1 if truthy(rem(extra, 2)) else -1) * math.ceil(extra / 2)
    s0 = [h.a - 0.02 * k, h.n + 0.5 * k]
    # A leaf that is to be fetched back stands less open, so the way past it keeps to the latch side.
    s1 = [h.a + (0.15 if finish == "close" else 0.02) * k + more, 0]
    put(s1, 1, max(0.9 * k - (0 if finish == "close" else max(0, k - 1)), math.sqrt(max(0, (d.w + 0.3 * k + 0.5 * max(0,
        d.w - 1)) ** 2 - s1[0] ** 2))) + more)
    if transfer:
        s1[0] += 0.02 * shortReach * k
        s1[1] += fit(0.167, 0.19) * k
    # The outer elbow swings past the latch jamb. Move long strides back
    # toward the middle of the opening as the shoulders straighten.
    tall = clamp((k - 1) / 0.06) if transfer else 0
    centre = passLine(d, k, 0.32) - 0.039 * tall

    if approach > 0:
        s.walk([d.way(s0[0] + 0.03, s0[1] + approach), d.way(*s0)], Obj(startYaw=d.heading(0, -1),
            endYaw=d.heading(0.03, -1), pace=1.12 * pace))
    else:
        s.stand(0.4, d.stance(*s0, 0.03, -1))

    reach = reachSeconds(0.56 * k, 0.72)
    touch = s.clock + reach - (0.5 if approach > 0 else 0.2)
    op = openSteadily(door, part, limit, pace, (28 if finish == "close" else 34) * DEG, math.atan2(s0[1] - 0.2 * k,
        h.a + 0.1 * k), div(0.46 + 0.02 * extra, pace))
    t0 = touch + GRIP_SETTLE
    start = t0 + default(op.plan.start, 0)

    # The weight goes back first, while the handle turns; start early enough to absorb the pre-step weight shift.
    stepLead = 0.68 - 0.04 * extra if wide else 0.44 if finish == "close" or d.w < 0.7 else 0.35 - clamp(2 * (k - 1), 0,
        0.16)
    # A tall walker can wait for the low handle to come closer before
    # stepping back. Otherwise the trunk folds forward to keep the grip.
    wait = 0.14 * tall
    s.standUntil(max(s.clock, start - stepLead + wait))
    stepStart = s.clock
    stepEnd = s.steps([d.stance(*s1, -0.12, -1)], max(div(0.95, pace), t0 + momentOf(op, min((48 if wide else 43) * DEG,
        0.94 * limit)) - s.clock), Obj(count=4 if s1[1] - s0[1] > 0.6 * k else 2, first=trail if wide else lead,
        ramp=0.45))
    # The leaf waits a little longer for the feet each time they were in its way.
    if not wide:
        t0 += 0.05 * extra
        start = t0 + default(op.plan.start, 0)
    at43 = t0 + momentOf(op, min((48 if wide else 43) * DEG, 0.94 * limit))
    if not wide and stepEnd > at43 + 0.2:
        pad = min(0.45, stepEnd - at43 - 0.12)
        if not op.plan.start > 0.05:
            t0 += pad
            start = t0 + default(op.plan.start, 0)
        elif finish == "close" and stepEnd - stepStart > 1.5:
            t0 += min(0.24, pad)
            start = t0 + default(op.plan.start, 0)
    def at(deg=undefined, *_):
        return t0 + momentOf(op, min(deg * DEG, 0.94 * limit))
    opened = s.drive(op, t0)
    def angle(t, *_):
        return positionAt(op, t - t0)

    p = d.push if finish == "close" else None
    need(p or finish != "close", f"planDoorPassage: {text(door.name)} has no handle to close it by from the push side")
    # The palm works in front of the body, so the body waits for the edge to go by.
    go = max(s.clock, at(36 if p else 62 if wide else 52) + 0.03 * extra)
    s.standUntil(go)
    grip = gripFor(figure, door, h.index, lead, Obj(turns=preTurn(h, default(get(d.item.latch, "release"), 0))))
    mitt = not figure.hands[lead].articulated
    if transfer:
        # Seat the bar at the fitted contact. The shorter generic mitt grasp
        # drives the fingers into the slab and draws the shoulder forward.
        if mitt:
            grip.shape = merge(grip.shape, grasp=grip.shape.contact)
        # A low lever sits diagonally across the palm of a tall walker.
        grip.grip.follow = fit(0.55, 0.72 if mitt else 0.74) + 0.09 * tall
        grip.grip.slant = fit(0.5, 0.65 if mitt else 0.8) + 0.1 * tall
    doorway = [d.way(*s1), *([d.way(d.w * math.cos(limit) + 0.34 * k + more, 0.62 * d.w)] if finish == "close" else []),
        d.way(centre + (clamp((div(d.w, k) - 0.7) * 0.85 + 0.02 * vary, 0.02, 0.18) if finish == "close" else 0.09) * k,
        0.24 * k), d.way(centre + (clamp((div(d.w, k) - 0.86) * 0.15 + 0.01 * vary, -0.02,
        0.03) if finish == "close" else 0) * k, (-0.06 if finish == "close" else -0.16) * k)]
    turning = 0
    if p:
        s.walk(doorway, Obj(startYaw=d.heading(-0.12, -1), endYaw=d.heading(-0.12, -1),
            pace=(0.72 - 0.02 * extra) * pace))
        turning = s.clock
        # The turn to the door starts in the doorway and brings the shoulder within reach of the handle.
        end = d.stance(min(p.a - 0.18 * k, d.w - (0.3 + 0.02 * extra) * k), p.n - (0.48 + 0.01 * extra) * k,
            -0.8 + 0.05 * extra, 0.6)
        s.steps([d.stance(centre + (0.07 - 0.015 * extra) * k, -(0.33 + 0.015 * extra) * k, -0.9, -0.5), end], div(2.45,
            pace), Obj(count=4, first=trail, ramp=0.45))
    else:
        s.walk([*doorway, d.way(centre, -max(0.9, depart))], Obj(startYaw=d.heading(-0.12, -1), endYaw=d.heading(0, -1),
            pace=1.06 * pace))

    # Past the edge: `out` along the leaf and `near` off its near face, at the angle it has by then.
    def round(out, near=undefined, *_):
        def fn(t=undefined, *_):
            q = angle(t)
            return d.direction(out * math.cos(q) - near * math.sin(q), out * math.sin(q) + near * math.cos(q))
        return fn
    # Hands change where the shoulders come round the edge, one after the other.
    past = s.when(lambda r=undefined, t=undefined, *_: shoulderPast(figure, d, r, lead,
        angle(t)) > (-0.11 if wide else -0.055) * k, at(12), max(at(60), opened - 0.16) if p else at(60))
    across = s.when(lambda r=undefined, *_: abs(wrapAngle(r.yaw - d.heading(0, -1))) > (0.42 if s.clock - turning > 3.2
        else 0.8) + 0.07 * vary, max(opened + 0.1, turning)) if p else max(past + 0.04, s.when(lambda r=undefined,
        t=undefined, *_: shoulderPast(figure, d, r, trail, angle(t)) > ((0.27 if wide else 0.19) + vary * 0.02) * k,
        past, opened - 0.2))
    take = across - fit(0.127, 0.07) if transfer else across
    off = (opened if p else take) - ALONE + 0.01
    release = off if transfer else max(past, off)
    if transfer:
        # Turn from the hips, leading with the shoulder on the handle side.
        times = [start + fit(-0.2, 0.14), release, release + 0.19, take + 0.54]
        sign = -1 if lead else 1
        s.bend("yaw", sign * fit(0.212, 0.2), times)
        s.bend("hipYaw", sign * 0.116, times)
    s.touch(lead, merge(grip, Obj({"from": touch, "to": release, "reach": reach,
        "retreat": (0.785 if transfer else 0.72) + 0.03 * extra, "clear": ((0.21 if wide else 0.145 if transfer
        else 0.13) - 0.009 * extra + clearPad) * k, "ride": True, "leaveAway": round(0.9, 0.7)}), 
# Lift the whole mitt over the lever before swinging the arm out.
transfer and Obj(swivel=fit(1.04, 0.78), reachArc=Obj(out=0.11, ahead=0, lift=0.065 if mitt else 0.042),
    leaveArc=Obj(out=0.231, ahead=fit(0.137, 0.15), lift=0.09 if mitt else 0.07, liftDecay=8 if mitt else 6))))
    events = Obj(touch=touch, turn=t0, start=start, take=take, release=release, go=go, opened=opened)

    if p:
        hold = gripFor(figure, door, p.index, trail, Obj())
        closeAt = take + 0.12
        shut = planOperation(door, Obj({"part": part, "action": "close", "from": limit, "pace": 0.92 * pace}))
        shutAt = s.drive(shut, closeAt)
        s.touch(trail, merge(hold, Obj({"swivel": 0.1, "carry": lambda t, *_: lerp(1, 0,
            minJerk((t - take - 0.6) / 0.6)), "from": take, "to": shutAt + 0.16, "reach": 0.72, "retreat": 0.72,
            "clear": 0.05})))
        s.look(closeAt - 0.6, hold.frame, 0.7)
        putWeight(s, figure, shut, closeAt, p.y, -1)
        assign(events, Obj(closing=closeAt, shut=shutAt))
        s.mark(events)
        if depart > 0:
            leaveDoor(s, figure, d, -1, depart, pace, shutAt)
        else:
            s.look(shutAt + 0.4, None)
    else:
        edge = fit(0.073, 0.04) - 0.01 * tall if transfer else 0.1
        u = min(d.w - edge * k, s1[1] - 0.14 * k)
        y = max(1.19 * k, h.y + 0.135) if transfer else 1.12 * k
        palm = palmOn(leafFrame(door, part, Obj(u=div(u, d.scale), y=div(y, d.scale), side="push")), Obj(tilt=0.42))
        until = max(take + 0.1, min(opened - 0.14, default(get(bent, trail), math.inf) - 0.03, s.within(trail,
            lambda t=undefined, *_: d.leafPoint(u, -d.thickness, angle(t)), take + 0.1, s.clock, 0.82 if wide else 0.6,
            -0.05 if wide else 0.08)))
        events.hold = min(until, take + 0.245) if transfer else until
        guide = Obj(swivel=fit(0.13, 0.11), lift=fit(0.206, 0.18), reach=fit(0.695, 0.73), retreat=0.95,
            clear=fit(0.111, 0.133), reachAway=round(0.95, -0.65), reachArc=Obj(out=fit(0.16, 0.134), ahead=fit(0.045,
            0.01), over=0.94)) if transfer else Obj(swivel=-0.25, carry=0.4, reach=0.98 if wide else 0.86, retreat=0.8,
            clear=0.24, reachAway=round(0.85, -0.9))
        s.touch(trail, merge(palm, guide, Obj({"from": take, "to": events.hold, "leaveAway": [-0.5 if i == 1 else 0.6
            * v for i, v in enumerate(d.direction(0.4, -0.5))]})))
        s.mark(events)
        if finish == "closer":
            clearT = max(opened + 0.02, s.when(lambda r=undefined, *_: d.local(r)[1] < -0.3 * k, go))
            events.shut = s.drive(planOperation(door, Obj({"part": part, "action": "closer", "from": limit})), clearT)
        s.look(s.clock - 0.9, None)

    # Past a leaf that stands less than square the gap is narrower than the opening.
    narrowPass(s, figure, d, go, -1, d.w * math.sin(limit) + 0.06 if p else d.w)
    putWeight(s, figure, op, t0, h.y, -1)
    s.look(0, d.at(h.a, 0, 1.2 * k).toArray())
    s.look(max(0.02, touch - reach - 0.35), grip.frame)
    s.look(start + 0.25, d.at(centre, -2.6, EYE * figure.dims.height * 0.95).toArray())
    plan = s.plan()
    return attended(merge(Obj(plan=plan), clearance(plan, start - 0.1, s.clock if finish == "closer"
        else plan.seconds)), opened - release if p else take - release, opened - default(events.hold, opened))

ALONE = 0.48  # s

# A leaf may run on alone for less than half a second; a plan that leaves it longer is no better than a tight one.
def attended(made, *gaps):
    gaps = list(gaps)
    longest = max(gaps, default=-math.inf)
    return merge(made, room=min(made.room, ALONE - longest),
        why=f"the leaf runs on alone for {fixed(longest, 2)} s") if longest > ALONE else made

# Shoulders and swinging arms take about 0.6 m. Through anything not much wider a person turns the
# trunk toward the leaf, and the arm on the latch side goes first.
def narrowPass(s, figure, d, from_, dir, width=undefined):
    if width is undefined:
        width = d.w
    k = figure.scale
    turn = clamp(div(0.78 * k - width, 0.16 * k)) * 0.95
    if turn < 0.05:
        return
    def n(t, *_):
        return dir * d.local(s.rootAt(t))[1]
    enter = s.when(lambda r=undefined, t=undefined, *_: n(t) > -0.45 * k, from_)
    leave = s.when(lambda r=undefined, t=undefined, *_: n(t) > 0.42 * k, enter)
    sign = js_sign(wrapAngle(d.heading(-1, dir) - d.heading(0, dir)))
    times = [enter - 0.35, enter + 0.2, leave - 0.05, leave + 0.6]
    s.bend("hipYaw", 0.55 * sign * turn, times)
    s.bend("yaw", 0.45 * sign * turn, times)

# Line through the opening: midway between the open leaf with its handle and the latch jamb.
def passLine(d, k, off=0.295):
    return clamp((d.w + 0.05 - (d.push.n if d.push else -0.05)) / 2, d.w - 0.46 * k, d.w - off * k)

def clearance(plan, from_=undefined, to=undefined):
    r = bodyRoom(plan, Obj({"from": from_, "to": to}))

    return Obj(room=r.least, bent=r.bent, why=f"{text(r.what)} at {fixed(r.when, 2)} s")

# Pushed open. The hand nearest the latch starts the leaf with some body weight behind it, the
# feet follow the leaf in, and the other palm takes over once the handle has swung out of reach.
def pushThrough(figure, door, d, opts):
    limit, finish, approach, depart, pace, extra, bent = opts.limit, opts.finish, opts.approach, opts.depart, opts.pace, opts.extra, opts.bent
    k = figure.scale
    part = d.part
    h = d.push
    lead = h.lead
    trail = 1 - lead
    s = createScript(figure, door, "push passage")
    centre = passLine(d, k)
    s0 = [min(h.a - 0.17 * k, d.w - (0.32 + 0.012 * extra) * k), h.n - 0.45 * k]
    if approach > 0:
        s.walk([d.way(s0[0] - 0.02, s0[1] - approach), d.way(*s0)], Obj(startYaw=d.heading(0, 1), endYaw=d.heading(0.06,
            1), pace=1.12 * pace))
    else:
        s.stand(0.4, d.stance(*s0, 0.06, 1))

    reach = reachSeconds(0.55 * k, 0.7)
    touch = s.clock + reach - (0.52 if approach > 0 else 0.2)
    # The handle goes no faster than the body that follows it.
    brisk = planOperation(door, Obj(part=part, action="open", to=limit, pace=pace))
    op = planOperation(door, Obj(part=part, action="open", to=limit, pace=pace,
        peakSpeed=min(brisk.plan.swing.peakSpeed, div((0.7 if finish == "close" else 0.88) * pace, h.a))))
    t0 = touch + GRIP_SETTLE
    start = t0 + default(op.plan.start, 0)
    def at(deg=undefined, *_):
        return t0 + momentOf(op, min(deg * DEG, 0.94 * limit))
    opened = s.drive(op, t0)

    # Behind the leaf, never past it: the body is still level with its palm when the leaf is nearly there.
    go = max(s.clock, at(4) + 0.03 * extra)
    s.standUntil(go)
    u = min(max(d.w - 0.3, d.w * 0.62), 0.95)
    beyond = d.w + 0.5 * k if finish == "close" else max(d.w + 0.5 * k, depart)
    # To shut it again they round the edge of the leaf with room for the thigh.
    exit = 0.98 * d.w if finish == "close" else centre
    # Distance to where the palm is still just ahead; a walk is 0.21 of its length late in getting there.
    level = (h.a if d.w > 1.1 or finish == "close" else u) * math.sin(0.92 * limit) - 0.1 * k - s0[1]
    s.walk([d.way(*s0), d.way(centre, -0.02), *([d.way(centre + 0.18 * k, 0.34 * d.w), d.way(1.04 * d.w,
        0.95 * d.w)] if finish == "close" else [d.way(centre, 0.6 * d.w)]), d.way(exit, beyond)],
        Obj(startYaw=d.heading(0.06, 1), endYaw=d.heading(0, 1), pace=clamp((level + 0.21 * (beyond - s0[1])) / max(0.3,
        opened - 0.4 - go) * (1 - 0.04 * extra), 0.36, 1.08) * pace))

    grip = gripFor(figure, door, h.index, lead, Obj(turns=preTurn(h, default(get(d.item.latch, "release"), 0))))
    def lay(t=undefined, *_):
        return d.leafPoint(u, -d.thickness, positionAt(op, t - t0))
    take = s.when(lambda r=undefined, t=undefined, *_: s.apart(trail, lay(t), r) < 0.6 * k, at(30))
    # One hand sees the leaf all the way if it is to be shut again, or if the other never comes near it.
    single = finish == "close" or take > at(60)
    def held(t, *_):
        return d.leafPoint(h.a, h.n, positionAt(op, t - t0))
    release = min(opened - 0.03, s.within(lead, held, at(40), opened, 0.66, 0.02)) if single else max(at(46),
        take + 0.12)
    # A handle close to the jamb is worked with the elbow tucked in.
    tight = d.w - h.a < 0.09
    s.touch(lead, merge(grip, Obj({"swivel": 0.2 if tight else -0.3, "carry": 0.2 if tight else 0.5, "from": touch,
        "to": release, "reach": reach, "retreat": 0.85, "clear": 0.05})))
    palm = palmOn(leafFrame(door, part, Obj(u=div(u, d.scale), y=div(1.2 * k, d.scale), side="push")), Obj(tilt=0.45))
    until = min(opened + 0.05, default(get(bent, trail), math.inf) - 0.03, s.within(trail, lay, take, s.clock, 0.66,
        0.08))
    letDown = [-0.45 if i == 1 else 0.85 * v for i, v in enumerate(d.direction(0.9, 0.3))]
    if not single:
        s.touch(trail, merge(palm, Obj({"swivel": 0, "carry": 0, "from": take, "to": until, "reach": 0.75,
            "retreat": 0.96 + 0.04 * extra, "clear": 0.13, "reachAway": d.direction(0.2, -1), "leaveAway": letDown})))

    narrowPass(s, figure, d, go, 1)
    putWeight(s, figure, op, t0, h.y, 1)
    s.look(0, d.at(h.a, 0, 1.2 * k).toArray())
    s.look(max(0.02, touch - reach - 0.35), grip.frame)
    s.look(start + 0.05, d.at(centre, 2.8, EYE * figure.dims.height * 0.95).toArray())
    s.mark(Obj(touch=touch, turn=t0, start=start, take=take, release=release, go=go, opened=opened,
        hold=release if single else until))
    if finish == "closer":
        clearT = max(opened + 0.02, s.when(lambda r=undefined, *_: d.local(r)[1] > d.w + 0.3 * k, go))
        s.mark(Obj(shut=s.drive(planOperation(door, Obj({"part": part, "action": "closer", "from": limit})), clearT)))
    if finish == "close":
        closeFromPull(s, figure, door, d, Obj({"from": limit, "after": opened, "pace": pace, "depart": depart,
            "extra": extra}))
    else:
        s.look(s.clock - 0.9, None)
    plan = s.plan()
    return attended(merge(Obj(plan=plan), clearance(plan, start - 0.1, s.clock if finish == "closer"
        else plan.seconds)), opened - (release if single else until))

# Turns from a shut door and walks off; `dir` is the way along `n`.
def leaveDoor(s, figure, d, dir, depart, pace, from_):
    s.standUntil(from_ + 0.16)
    a, n = js_take(d.local(s.at), 2)
    end = d.stance(a - 0.03 * figure.scale, n + dir * 0.12 * figure.scale, 0, dir)
    angle = abs(wrapAngle(end.yaw - s.at.yaw))
    seconds = div(max(1.0, planTurnDuration(angle) * 1.05), pace)
    s.look(from_ + 0.12, d.at(a, n + dir * 3, EYE * figure.dims.height * 0.96).toArray())
    s.steps([end], seconds, Obj(count=max(2, math.ceil(angle / 0.95)), ramp=0.45))
    if depart > 0.4:
        s.walk([[end.x, end.z], d.way(a - 0.03 * figure.scale, n + dir * (0.12 * figure.scale + depart))],
            Obj(startYaw=end.yaw, endYaw=end.yaw, pace=1.12 * pace))
    s.look(s.clock - 0.8, None)

# From the side the leaf opens to, a door is pushed shut: the hand nearest the hinges lays its palm
# on the near face by the edge, one step goes in with the leaf, and the arm finishes the job.
def closeFromPull(s, figure, door, d, opts):
    from_ = opts["from"]
    after = opts.after
    pace = opts.pace
    depart = opts.depart
    extra = opts.extra
    if extra is undefined:
        extra = 0
    k = figure.scale
    hand = d.pull.trail if d.pull else 1 if d.item.handing == "left" else 0
    u = max(d.w - 0.16, 0.78 * d.w)
    spot = d.local(d.leafPoint(u, 0, from_))
    # The shoulder has to be in front of the near face, or the arm would go through the edge.
    P = [spot[0] + 0.27 * k, max(d.w + (0.3 + 0.03 * extra) * k, spot[1] + 0.52 * k)]
    short = (0.12 + 0.015 * extra) * k - (P[1] * math.cos(from_) - (P[0] - 0.17 * k) * math.sin(from_))
    if short > 0:
        P[1] += short / max(0.3, math.cos(from_))
    stand = d.stance(*P, -0.58, -0.82)
    angle = abs(wrapAngle(stand.yaw - s.at.yaw))
    gone = math.hypot(stand.x - s.at.x, stand.z - s.at.z)
    if angle > 0.2 or gone > 0.05:
        s.steps([stand], div(max(0.9, planTurnDuration(angle) * 1.1, gone / 0.5), pace), Obj(count=3, ramp=0.45))
    reach = 0.72
    touch = max(after + 0.45, s.clock - 0.06)
    shutSpec = Obj({"part": d.part, "action": "close", "from": from_, "pace": 0.95 * pace})
    shut = planOperation(door, shutSpec)
    at = touch + 0.08
    palm = palmOn(leafFrame(door, d.part, Obj(u=div(u, d.scale), y=div(1.3 * k, d.scale), side="pull")), Obj(tilt=0.45))
    s.standUntil(at + 0.04 + 0.05 * extra)
    stepEnd = s.steps([d.stance(max(u - 0.08 * k, 0.5 * d.w), 0.61 * k, -0.14, -0.99)], max(1.15,
        shut.plan.duration + 0.11), Obj(count=2, first=1 - hand, ramp=0.45, wide=0.03))
    shut = fitOperation(door, shutSpec, shut, stepEnd - at - 0.05)
    done = s.drive(shut, at)
    s.touch(hand, merge(palm, Obj({"from": touch, "to": done + 0.1, "reach": reach, "retreat": 0.75, "clear": 0.07})))
    s.look(max(0.02, touch - reach - 0.45), palm.frame)
    putWeight(s, figure, shut, at, 1.12 * k, 1)
    s.mark(Obj(closing=at, shut=done))
    if depart > 0:
        leaveDoor(s, figure, d, 1, depart, pace, done)

# From the other side it is drawn shut by its handle while the feet back off with it.
def closeFromPush(s, figure, door, d, opts):
    from_ = opts["from"]
    pace = opts.pace
    depart = opts.depart
    approach = opts.approach
    extra = opts.extra
    if extra is undefined:
        extra = 0
    k = figure.scale
    h = d.push
    need(h, f"{text(door.name)} has no handle on its push side")
    hand = h.lead
    spot = d.local(d.leafPoint(h.a, h.n, from_))
    centre = passLine(d, k)
    P = [centre, max(spot[1] - 0.58 * k, -0.3 * k)]
    if approach > 0:
        s.walk([d.way(P[0], P[1] - approach), d.way(*P)], Obj(startYaw=d.heading(0, 1), endYaw=d.heading(-0.1, 1),
            pace=1.08 * pace))
    else:
        s.stand(0.4, d.stance(*P, -0.1, 1))
    reach = 0.78
    touch = s.clock + reach - (0.42 if approach > 0 else 0.2)
    shutSpec = Obj({"part": d.part, "action": "close", "from": from_, "pace": 0.9 * pace})
    shut = planOperation(door, shutSpec)
    at = touch + GRIP_SETTLE
    grip = gripFor(figure, door, h.index, hand, Obj())
    s.standUntil(at - 0.05)
    stepEnd = s.steps([d.stance(clamp(h.a - 0.12 * k, centre, d.w), h.n - (0.47 + 0.02 * extra) * k, 0.04, 1)],
        max(1.05, 0.78 * shut.plan.duration), Obj(count=3, first=1 - hand, ramp=0.45))
    shut = fitOperation(door, shutSpec, shut, stepEnd - at - 0.05)
    done = s.drive(shut, at)
    s.touch(hand, merge(grip, Obj({"from": touch, "to": done + 0.14, "reach": reach, "retreat": 0.75, "clear": 0.05})))
    s.look(0, d.leafPoint(h.a, h.n, from_).setY(h.y).toArray())
    putWeight(s, figure, shut, at, h.y, -1)
    s.mark(Obj(touch=touch, closing=at, shut=done))
    if depart > 0:
        leaveDoor(s, figure, d, -1, depart, pace, done)

def planDoorClose(figure, door, opts=undefined):
    """Closes a door that stands open at `from` radians; `side` is where the figure stands. From the
    push side the leaf must be within reach of the doorway, so it starts at 55 degrees by default.
    """
    opts = default(opts, Obj())
    part = opts.part
    if part is undefined:
        part = 0
    side = opts.side
    if side is undefined:
        side = "pull"
    from_ = opts["from"]
    if from_ is undefined:
        from_ = None
    approach = opts.approach
    if approach is undefined:
        approach = 1.1
    depart = opts.depart
    if depart is undefined:
        depart = 0
    pace = opts.pace
    if pace is undefined:
        pace = 1
    d = hingedPart(figure, door, part)
    need(side == "pull" or side == "push", f"planDoorClose: side must be 'pull' or 'push' (got {side})")
    angle = min((60 if side == "pull" else 55) * DEG if nil(from_) else from_, d.hinge.max)
    def fn(extra, *_):
        s = createScript(figure, door, "close door")
        if side == "push":
            closeFromPush(s, figure, door, d, Obj({"from": angle, "pace": pace, "depart": depart, "approach": approach,
                "extra": extra}))
        else:
            k = figure.scale
            P = [d.w * math.cos(angle) + 0.24 * k, d.w + (0.46 + 0.03 * extra) * k]
            if approach > 0:
                s.walk([d.way(P[0] + 0.05, P[1] + approach), d.way(*P)], Obj(startYaw=d.heading(0, -1),
                    endYaw=d.heading(-0.35, -1), pace=1.08 * pace))
            else:
                s.stand(0.4, d.stance(*P, -0.35, -1))
            s.look(0, d.leafPoint(0.8 * d.w, 0, angle).setY(1.1 * k).toArray())
            closeFromPull(s, figure, door, d, Obj({"from": angle, "after": s.clock - 0.5, "pace": pace,
                "depart": depart, "extra": extra}))
        if not depart:
            s.look(s.spec.events.shut + 0.35, None)
        plan = s.plan()
        return merge(Obj(plan=plan), clearance(plan, 0, plan.seconds))
    return untilClear(fn)

# ── Partial open (peek), hold for another person, knock ──────────────────────
def planDoorPeek(figure, door, opts=undefined):
    """Opens a hinged door a hand's breadth (`open`, default 24 deg), leans forward to look inside,
    waits `dwell` seconds, and closes it again.
    """
    part, side, open, dwell, approach, depart, pace = fields(opts, part=0, side="pull", open=undefined, dwell=1.1,
        approach=1.0, depart=0, pace=0.9)
    if open is undefined:
        open = 24 * DEG
    d = hingedPart(figure, door, part)
    need(side == "pull" or side == "push", f"planDoorPeek: side must be 'pull' or 'push' (got {side})")
    h = d[side]
    need(h, f"planDoorPeek: {text(door.name)} has no handle on its {side} side")
    limit = clamp(open, 14 * DEG, min(42 * DEG, d.hinge.max))
    pull = side == "pull"
    dir = 1 if pull else -1

    def fn(extra, *_):
        k = figure.scale
        lead = h.lead
        s = createScript(figure, door, "door peek")
        s0 = [h.a + (0.12 + 0.025 * extra if pull else -0.1) * k, h.n + dir * (0.48 + (0.04 * extra if pull else 0))
            * k]
        if approach > 0:
            s.walk([d.way(s0[0], s0[1] + dir * approach), d.way(*s0)], Obj(startYaw=d.heading(0, -dir),
                endYaw=d.heading(-0.15 if pull else 0.1, -dir), pace=1.0 * pace))
        else:
            s.stand(0.5, d.stance(*s0, -0.15 if pull else 0.1, -dir))

        reach = reachSeconds(0.54 * k, 0.7)
        touch = s.clock + reach - (0.45 if approach > 0 else 0.2)
        openOp = planOperation(door, Obj(part=part, action="open", to=limit, pace=pace))
        t0 = touch + GRIP_SETTLE
        start = t0 + default(openOp.plan.start, 0)
        opened = s.drive(openOp, t0)

        if pull:
            s.standUntil(max(s.clock, start - 0.04))
            back = [d.w + (0.06 + 0.03 * extra) * k, h.n + (0.58 + 0.03 * extra) * k]
            s.steps([d.stance(*back, -0.45, -0.9)], max(0.85, opened - start), Obj(count=2, first=lead))
        closeAt = max(s.clock, opened) + dwell
        closeOp = planOperation(door, Obj({"part": part, "action": "close", "from": limit, "pace": 0.9 * pace}))
        shut = s.drive(closeOp, closeAt)

        s.standUntil(shut + 0.25)
        grip = gripFor(figure, door, h.index, lead, Obj(turns=preTurn(h, default(get(d.item.latch, "release"), 0))))
        s.touch(lead, merge(grip, Obj({"from": touch, "to": shut + 0.14, "reach": reach, "retreat": 0.7,
            "clear": 0.06})))

        s.bend("pitch", 0.1, [opened - 0.25, opened + 0.15, closeAt - 0.15, closeAt + 0.35])
        s.bend("ahead", 0.04, [opened - 0.25, opened + 0.15, closeAt - 0.15, closeAt + 0.35])
        s.look(0, d.at(h.a, 0, 1.25 * k).toArray())
        s.look(touch - reach - 0.3, grip.frame)
        s.look(opened - 0.1, d.at(d.w * 0.55, -dir * 2.2, EYE * figure.dims.height * 0.94).toArray())
        s.look(closeAt + 0.1, grip.frame)
        s.look(shut + 0.4, None)
        if depart > 0:
            leaveDoor(s, figure, d, dir, depart, pace, shut)

        s.mark(Obj(touch=touch, turn=t0, start=start, opened=opened, closing=closeAt, shut=shut))
        plan = s.plan()
        return merge(Obj(plan=plan), clearance(plan, 0, plan.seconds))
    return untilClear(fn)

def planDoorHold(figure, door, opts=undefined):
    """Opens a hinged door for another person and holds it open while standing clear of the doorway
    centre, turning gaze toward the passage, then releases (`leave`), lets a closer finish (`closer`),
    or closes the door (`close`).
    """
    part, side, open, holdSeconds, after, approach, pace = fields(opts, part=0, side="pull", open=None, holdSeconds=2.4,
        after="leave", approach=1.1, pace=1)
    d = hingedPart(figure, door, part)
    need(side == "pull" or side == "push", f"planDoorHold: side must be 'pull' or 'push' (got {side})")
    need(after in ("leave", "close", "closer",), f"planDoorHold: unknown ending '{after}'")
    need(after != "closer" or d.hinge.closer, f"planDoorHold: {text(door.name)} has no closer")
    h = d[side]
    need(h, f"planDoorHold: {text(door.name)} has no handle on its {side} side")
    pull = side == "pull"
    limit = min(d.hinge.max, (66 if pull else 60 if after == "close" else 82) * DEG if nil(open) else open)

    def fn(extra, *_):
        k = figure.scale
        lead = h.lead
        s = createScript(figure, door, "door hold")
        dir = 1 if pull else -1
        s0 = [h.a - 0.2 * k, h.n + 0.62 * k] if pull else [h.a - 0.14 * k, h.n - 0.46 * k]
        if approach > 0:
            s.walk([d.way(s0[0], s0[1] + dir * approach), d.way(*s0)], Obj(startYaw=d.heading(0, -dir),
                endYaw=d.heading(-0.22 if pull else 0.1, -dir), pace=1.02 * pace))
        else:
            s.stand(0.5, d.stance(*s0, -0.22 if pull else 0.1, -dir))

        reach = reachSeconds(0.56 * k, 0.72)
        touch = s.clock + reach - (0.46 if approach > 0 else 0.2)
        openSpec = Obj(part=part, action="open", to=limit, pace=pace)
        openOp = planOperation(door, openSpec)
        t0 = touch + GRIP_SETTLE
        start = t0 + default(openOp.plan.start, 0)
        opened = undefined

        grip = gripFor(figure, door, h.index, lead, Obj(turns=preTurn(h, default(get(d.item.latch, "release"), 0))))

        if pull:
            # Pull open while stepping back onto the pull side of the open leaf in larger steps.
            s.standUntil(max(s.clock, start - 0.18))
            holdPt = d.leafPoint(h.a, h.n, limit)
            ha, hn = js_take(d.local(holdPt), 2)
            nx = -math.sin(limit)
            nz = math.cos(limit)
            off = (0.5 + 0.02 * extra) * k
            aside = [ha + nx * off - nz * 0.02 * k, hn + nz * off + nx * 0.02 * k]
            holdSt = d.stance(*aside, math.sin(limit), -math.cos(limit))
            swingSpan = openOp.plan.duration - default(openOp.plan.start, 0)
            stepEnd = s.steps([holdSt], max(1.75, swingSpan + 0.12), Obj(count=2, first=lead, ramp=0.45))
            openOp = fitOperation(door, openSpec, openOp, stepEnd - start - 0.02)
            opened = s.drive(openOp, t0)
            releaseAt = max(s.clock, opened) + holdSeconds
            s.standUntil(releaseAt)
            if after == "close":
                closeOp = planOperation(door, Obj({"part": part, "action": "close", "from": limit, "pace": 0.9 * pace}))
                shut = s.drive(closeOp, releaseAt)
                s.steps([d.stance(h.a - 0.04 * k, h.n + 0.52 * k, -0.1, -1)], max(1.25, shut - releaseAt + 0.05),
                    Obj(count=2, first=1 - lead, ramp=0.45))
                s.touch(lead, merge(grip, Obj({"from": touch, "to": shut + 0.12, "reach": reach, "retreat": 0.72,
                    "clear": 0.07})))
                s.mark(Obj(closing=releaseAt, shut=shut))
            else:
                pullAway = d.at(nx, nz, 0).sub(d.at(0, 0, 0)).normalize().toArray()
                s.touch(lead, merge(grip, Obj({"from": touch, "to": releaseAt, "reach": reach, "retreat": 0.72,
                    "clear": 0.08, "leaveAway": pullAway})))
                if after == "closer":
                    closeOp = planOperation(door, Obj({"part": part, "action": "closer", "from": limit}))
                    s.drive(closeOp, releaseAt + 0.08)
            s.mark(Obj(release=releaseAt))
        else:
            # Push open, walk in behind the leaf until one pair of steps brings the body beside it, and hold it.
            holdU = max(d.w - 0.16, d.w * 0.78)
            palm = palmOn(leafFrame(door, part, Obj(u=div(holdU, d.scale), y=div(1.14 * k, d.scale), side="push")),
                Obj(tilt=0.42))
            holdSpot = d.leafPoint(holdU, -d.thickness, limit)
            ha, hn = js_take(d.local(holdSpot), 2)
            pnx = math.sin(limit)
            pnz = -math.cos(limit)
            line = passLine(d, k)
            def through(aside, *_):
                return [d.way(*s0), d.way(line, -0.24 * k), d.way(line + 0.04 * k, max(0.16 * k,
                    d.local(aside)[1] - 0.3 * k))]
            aside_2 = d.stance(ha + pnx * (0.45 + 0.025 * extra) * k, max(0.06 * k,
                hn + pnz * (0.45 + 0.025 * extra) * k), -pnx, -pnz)
            swingSpan = openOp.plan.duration - default(openOp.plan.start, 0)
            snap = Obj(clock=s.clock, at=s.at, feet=s.feet, len=length(s.spec.body))
            stepStart0 = max(s.clock, t0 + momentOf(openOp, 6 * DEG) + 0.04 * extra)
            s.standUntil(stepStart0)
            midEnd = undefined
            def follow(*_):
                nonlocal midEnd
                midEnd = s.walk(through(aside_2), Obj(startYaw=s.at.yaw, endYaw=d.heading(-0.4, 1), pace=0.95 * pace))
                return s.steps([aside_2], 1.2, Obj(ramp=0.45))
            stepEnd = follow()
            if stepEnd - start > swingSpan + 0.35:
                openOp = fitOperation(door, openSpec, openOp, (stepEnd - stepStart0) * 0.88)
                s.clock = snap.clock
                s.at = snap.at
                s.feet = snap.feet
                set_length(s.spec.body, snap.len)
                s.standUntil(max(s.clock, t0 + momentOf(openOp, 6 * DEG) + 0.04 * extra))
                stepEnd = follow()
            opened = s.drive(openOp, t0)
            at42 = min(t0 + momentOf(openOp, min(42 * DEG, limit)), midEnd + 0.15)
            releaseAt = max(s.clock, opened) + holdSeconds
            s.standUntil(releaseAt)
            handHold = 1 - lead
            takePalm = min(at42 - 0.06, opened - 0.34)
            pushAway = d.at(0.4, -0.9, 0).sub(d.at(0, 0, 0)).normalize().toArray()
            s.touch(lead, merge(grip, Obj({"from": touch, "to": min(at42, opened - 0.24), "reach": reach,
                "retreat": 1.02 + 0.05 * extra, "clear": 0.08, "leaveAway": pushAway})))
            s.touch(handHold, merge(palm, Obj({"from": takePalm, "to": releaseAt, "reach": 0.98, "retreat": 0.72,
                "clear": 0.08})))
            if after != "leave":
                # Whoever holds it from here stands in its way, and gets out of that before it shuts.
                s.steps([d.stance(d.w + (0.36 + 0.02 * extra) * k, max(hn, 0.6 * d.w), -1, 0)], div(1.5 + 0.1 * extra,
                    pace), Obj(count=2, ramp=0.45))
                if after == "closer":
                    s.drive(planOperation(door, Obj({"part": part, "action": "closer", "from": limit})),
                        releaseAt + 0.08)
                else:
                    closeFromPull(s, figure, door, d, Obj({"from": limit, "after": releaseAt, "pace": pace, "depart": 0,
                        "extra": extra}))
            s.mark(Obj(release=releaseAt))

        putWeight(s, figure, openOp, t0, h.y, -1 if pull else 1)
        s.look(0, d.at(h.a, 0, 1.25 * k).toArray())
        s.look(touch - reach - 0.3, grip.frame)
        s.look(opened, d.at(d.w * 0.45, dir * 1.6, EYE * figure.dims.height * 0.96).toArray())
        s.look(s.spec.events.release + 0.4, None)
        s.mark(Obj(touch=touch, turn=t0, start=start, opened=opened))
        plan = s.plan()
        return merge(Obj(plan=plan), clearance(plan, 0, plan.seconds))
    return untilClear(fn)

def planDoorKnock(figure, door, opts=undefined):
    """Approaches a closed door, delivers `knocks` (default 3) crisp knuckle knocks on the upper panel
    with a fist, lowers the hand, steps slightly back and waits attentively.
    """
    part, side, hand, knocks, wait, approach, pace = fields(opts, part=0, side="pull", hand="right", knocks=3, wait=1.4,
        approach=1.0, pace=1)
    d = hingedPart(figure, door, part)
    need(side == "pull" or side == "push", f"planDoorKnock: side must be 'pull' or 'push' (got {side})")
    need(is_integer(knocks) and knocks >= 1 and knocks <= 6, f"planDoorKnock: knocks must be 1..6 (got {text(knocks)})")
    k = figure.scale
    sideIdx = sideOf(hand)
    pull = side == "pull"
    dir = 1 if pull else -1
    s = createScript(figure, door, "door knock")

    panelA = clamp(d.w * 0.56, 0.28, d.w - 0.16)
    lateral = (-1 if sideIdx else 1) * 0.11 * k
    s0 = [panelA + dir * lateral, dir * (0.48 * k + (0.02 if pull else d.thickness + 0.02))]
    if approach > 0:
        s.walk([d.way(s0[0], s0[1] + dir * approach), d.way(*s0)], Obj(startYaw=d.heading(0, -dir), endYaw=d.heading(0,
            -dir), pace=1.02 * pace))
    else:
        s.stand(0.45, d.stance(*s0, 0, -dir))

    reach = reachSeconds(0.55 * k, 0.68)
    firstKnock = s.clock + reach - (0.42 if approach > 0 else 0.16)
    beat = div(0.34, pace)
    knockSpan = knocks * beat
    endKnocks = firstKnock + knockSpan

    # Knuckles meet the door face while the forearm angles away cleanly so the sleeve stays clear of the leaf.
    faceZ = 0.024 if pull else -d.thickness - 0.024
    knockY = clamp(1.36 * k, 0.95, default(get(d.item.joint, "height"), 1.95) * d.scale - 0.25)
    normal = d.at(0, dir, 0).sub(d.at(0, 0, 0)).normalize()
    basePt = d.at(panelA, faceZ, knockY)
    def knockAt(t=undefined, *_):
        u = div(t - firstKnock, beat)
        if u < 0 or u > knocks:
            return [basePt.x + normal.x * 0.042, basePt.y, basePt.z + normal.z * 0.042]
        phase = u - math.floor(u)
        back = 0.042 * (0.5 + 0.5 * math.cos(2 * pi * clamp((phase - 0.02) / 0.96)))
        return [basePt.x + normal.x * back, basePt.y, basePt.z + normal.z * back]
    knockFrame = fixedFrame(knockAt, normal.toArray(), [0, 1, 0])
    s.touch(sideIdx, Obj({"frame": knockFrame, "shape": CONTACT_SHAPES.knock, "grip": Obj(kind="finger", rise=0.2,
        follow=0.35), "from": firstKnock - 0.04, "to": endKnocks + 0.04, "reach": reach, "retreat": 0.68,
        "clear": 0.06}))

    s.bend("pitch", 0.045, [firstKnock - 0.25, firstKnock + 0.1, endKnocks, endKnocks + 0.4])
    s.standUntil(endKnocks + 0.22)
    waitSpot = d.stance(s0[0], s0[1] + dir * 0.16 * k, 0, -dir)
    s.steps([waitSpot], div(0.9, pace), Obj(count=2, first=1 - sideIdx))
    s.stand(max(0.4, wait))

    s.look(0, [basePt.x, basePt.y + 0.1 * k, basePt.z])
    s.look(endKnocks + 0.2, d.at(d.w * 0.5, 0, EYE * figure.dims.height * 0.94).toArray())
    s.mark(Obj(firstKnock=firstKnock, endKnocks=endKnocks, waitEnd=s.clock))
    return s.plan()

# ── Double doors (including heavy bronze doors with body weight) ─────────────
def planDoubleDoors(figure, door, opts=undefined):
    """Opens both leaves of a double door (`salon_pair`, `star_pair`, `swahili_pair`, `bronze_pair`)
    together with both hands and walks through the centre. Heavy cast bronze doors automatically
    use their longer real inertia-governed swing duration and full-body weight lean.
    """
    side, after, approach, depart, open, pace = fields(opts, side="pull", after="leave", approach=1.5, depart=1.4,
        open=None, pace=1)
    opInfo = operationOf(door)
    need((undefined if nil(opInfo) else length(opInfo.parts)) >= 2 and opInfo.parts[0].frame == "hinge"
        and opInfo.parts[1].frame == "hinge", f"planDoubleDoors: {text(door.name)} is not a hinged double door")
    need(side == "pull" or side == "push", f"planDoubleDoors: side must be 'pull' or 'push' (got {side})")
    need(after in ("leave", "close",), f"planDoubleDoors: after must be 'leave' or 'close' (got {after})")

    d0 = hingedPart(figure, door, 0)
    d1 = hingedPart(figure, door, 1)
    h0 = js_at(d0, side)
    h1 = js_at(d1, side)
    need(h0 and h1, f"planDoubleDoors: {text(door.name)} needs handles on its {side} side for both leaves")
    pull = side == "pull"
    maxOpen = min(d0.hinge.max, d1.hinge.max)
    wideLeaf = max(d0.w, d1.w) > 0.75
    limit = min(maxOpen, ((54 if wideLeaf else 62) if pull else 74) * DEG if nil(open) else open)

    f = stageFrameOf(figure, door)
    pullZ = got if truthy(got := js_sign(d0.hinge.z[2])) else 1
    sideZ = pullZ if pull else -pullZ
    def atObj(x, z, y=undefined):
        if y is undefined:
            y = 0
        return f.point([x, y, z])
    def wayObj(x, z):
        p = atObj(x, z)
        return [p.x, p.z]
    def headObj(dx, dz):
        v = f.direction([dx, 0, dz])
        return headingOf(v.x, v.z)
    def stanceObj(x=undefined, z=undefined, dx=undefined, dz=undefined):
        p = atObj(x, z)
        return stance(p.x, p.z, headObj(dx, dz))

    faceDir = f.direction([0, 0, -sideZ])
    leftDir = V().crossVectors(V(0, 1, 0), faceDir).normalize()
    p0Left = h0.place.point.clone().sub(h1.place.point).dot(leftDir) > 0
    hand0 = 1 if p0Left else 0
    hand1 = 1 - hand0

    hz0 = div(h0.n * pullZ, f.scale)
    hingeZ = div(abs(d0.hinge.origin[2]), f.scale)
    leafW = div(max(d0.w, d1.w), f.scale)
    k = figure.scale

    def fn(extra, last):
        s = createScript(figure, door, "double doors")
        def letGo(hand, t):
            return min(t, default(get(get(last, "bent"), hand), math.inf) - 0.03)
        standZ = sideZ * (hingeZ + abs(hz0) + 0.48 * k + (0.03 * extra if pull else 0))
        if approach > 0:
            s.walk([wayObj(0, standZ + sideZ * approach), wayObj(0, standZ)], Obj(startYaw=headObj(0, -sideZ),
                endYaw=headObj(0, -sideZ), pace=1.02 * pace))
        else:
            s.stand(0.55, stanceObj(0, standZ, 0, -sideZ))

        reach = reachSeconds(0.58 * k, 0.74)
        touch = s.clock + reach - (0.48 if approach > 0 else 0.2)

        op0 = planOperation(door, Obj(part=0, action="open", to=limit, pace=pace))
        latchLead = default(op0.plan.start, 0)
        op1 = planOperation(door, Obj(part=1, action="open", to=limit, pace=pace))
        t0 = touch + GRIP_SETTLE
        t1 = t0 + max(0, latchLead - default(op1.plan.start, 0))
        start = t0 + latchLead
        s.drive(op0, t0)
        s.drive(op1, t1)
        opened = max(t0 + op0.plan.duration, t1 + op1.plan.duration)

        # Body-weight lean proportional to combined leaf force (clearly visible on heavy cast bronze doors!).
        combinedForce = peakForce(op0) + peakForce(op1)
        a = leanFor(figure, combinedForce, h0.y)
        swing = op0.plan.swing or op0.plan
        rise = default(js_at(swing.t, 1), 0.5)
        leanTimes = [start - 0.35, start + 0.35 * rise, start + max(0.3, 0.85 * rise), start + rise + 0.7]
        s.bend("pitch", (-0.68 if pull else 0.72) * a, leanTimes)
        s.bend("ahead", (-0.32 if pull else 0.34) * a, leanTimes)
        if a > 0.08:
            s.bend("sink", 0.3 * a, leanTimes)

        g0 = gripFor(figure, door, h0.index, hand0, Obj(turns=preTurn(h0, default(get(d0.item.latch, "release"),
            0)) * 0.6))
        g1 = gripFor(figure, door, h1.index, hand1, Obj(turns=preTurn(h1, default(get(d1.item.latch, "release"),
            0)) * 0.6))

        if pull:
            # Step straight back outside both leaves' swept arcs (hinges are at x = +-leafW, z = hingeZ, body at x = 0).
            s.standUntil(max(s.clock, start - 0.1))
            clearR = leafW + (0.46 + 0.04 * extra) * k
            backZ = sideZ * (hingeZ + max(0.72 * k, math.sqrt(max(0.01, clearR * clearR - leafW * leafW))))
            backDist = abs(backZ - standZ)
            backDur = div(max(1.25, opened - start + 0.1), math.sqrt(pace))
            s.steps([stanceObj(0, backZ, 0, -sideZ)], backDur, Obj(count=max(3, math.ceil(div(backDist, 0.28 * k)))))
            go = max(s.clock, opened + (0.42 if wideLeaf else 0.08))
            s.standUntil(go)
            s.walk([wayObj(0, backZ), wayObj(0, 0), wayObj(0, -sideZ * max(1.0, depart))], Obj(startYaw=headObj(0,
                -sideZ), endYaw=headObj(0, -sideZ), pace=1.02 * pace))
            awayVec = f.direction([0, 0.08, sideZ]).toArray()
            s.touch(hand0, merge(g0, Obj({"from": touch, "to": letGo(hand0, opened + 0.04), "reach": reach,
                "retreat": 0.75, "clear": 0.07, "leaveAway": awayVec})))
            s.touch(hand1, merge(g1, Obj({"from": touch + 0.04, "to": letGo(hand1, opened + 0.04), "reach": reach,
                "retreat": 0.75, "clear": 0.07, "leaveAway": awayVec})))
        else:
            # Push both leaves open with body weight, keeping hands on the handles until the leaves finish opening.
            go = max(s.clock, start + 0.04) + 0.08 * extra
            s.standUntil(go)
            swingSpan = max(1.5, opened - start)
            beyond = max(leafW + 0.55 * k, depart)
            s.walk([wayObj(0, standZ), wayObj(0, 0), wayObj(0, -sideZ * leafW * 0.65), wayObj(0, -sideZ * beyond)],
                Obj(startYaw=headObj(0, -sideZ), endYaw=headObj(0, -sideZ), pace=clamp((leafW + 0.9) / swingSpan, 0.55,
                1.02 * pace)))
            s.touch(hand0, merge(g0, Obj({"from": touch, "to": letGo(hand0, opened + 0.04), "reach": reach,
                "retreat": 1.44, "clear": 0.07})))
            s.touch(hand1, merge(g1, Obj({"from": touch + 0.04, "to": letGo(hand1, opened + 0.04), "reach": reach,
                "retreat": 1.44, "clear": 0.07})))

        s.look(0, atObj(0, 0, 1.25 * k).toArray())
        s.look(touch - reach - 0.3, g0.frame)
        s.look(start + 0.15, atObj(0, -sideZ * 2.8, EYE * figure.dims.height * 0.95).toArray())
        s.look(s.clock - 0.8, None)
        s.mark(Obj(touch=touch, turn=t0, start=start, opened=opened))
        plan = s.plan()
        return merge(Obj(plan=plan), clearance(plan, start - 0.1, plan.seconds))
    return untilClear(fn)

# ── Sliding doors (shoji and barn slider) ────────────────────────────────────
# Fingers in a flush pull lie along the forearm, thumb up, so the hand stands on edge beside the jamb.
FLUSH = freeze_data(Obj(rise=0.16, follow=0.9, roll=1.2))

def planSlidingPassage(figure, door, opts=undefined):
    """Slides a shoji screen or barn door open, steps through the opening, and optionally slides it
    shut behind (`after: 'close'`). It works from either side; `side` is the one the figure starts on.

    Places along the opening are `u` metres the way the leaf goes. A flush pull that lies in the
    opening beside a jamb is taken slantwise from the open side, with the body a pace over from it.
    """
    part, side, after, approach, depart, open, pace = fields(opts, part=0, side="front", after="leave", approach=1.3,
        depart=1.3, open=None, pace=1)
    opInfo = operationOf(door)
    item = get(opInfo, "parts", part)
    need(item and item.frame == "slider",
        f"planSlidingPassage: {text(door.name)} part {text(part)} is not a sliding leaf")
    need(side == "front" or side == "back", f"planSlidingPassage: side must be 'front' or 'back' (got {side})")
    need(after in ("leave", "close",), f"planSlidingPassage: after must be 'leave' or 'close' (got {after})")

    slider = anchorsOf(door).slider[item.index]
    f = stageFrameOf(figure, door)
    k = figure.scale
    faceZ = 1 if side == "front" else -1
    def matchHandle(wantFace):
        return next((h for h in item.handles if js_sign(js_at(h.palm, 2) or h.toward[2] * -1) == wantFace),
            undefined) or js_at(item.handles, 0)
    nearH = matchHandle(faceZ)
    farH = matchHandle(-faceZ)
    need(nearH, f"planSlidingPassage: {text(door.name)} has no handle on its {side} side")
    travel = min(slider.max, slider.max if nil(open) else open)
    alongX = got if truthy(got := js_sign(item.joint.along[0])) else 1
    wallHalf = default(door.userData.info.wallDepth if nil(got_2 := get(door.userData.info.fit, "depth")) else got_2,
        0.14) / 2

    # Jambs, and whether a pull is seen between them from `face` or lies behind one.
    jambs = [b for b in get(get(door.userData.nx, "furniture"), "solids") or [] if Regex("^jamb").test(b.name)]
    def deep(h, face):
        return any(face * h.at[2] < max(face * b.min[2], face * b.max[2]) - 0.05 for b in jambs)
    def hidden(h, face, slid=undefined):
        x = h.at[0] + alongX * slid
        return deep(h, face) and any(x > b.min[0] - 0.01 and x < b.max[0] + 0.01 for b in jambs)
    need(not hidden(nearH, faceZ, 0),
        f"planSlidingPassage: the {side} pull of {text(door.name)} is behind its jamb while the leaf is shut")
    need(not hidden(nearH, faceZ, travel),
        f"planSlidingPassage: the {side} pull of {text(door.name)} goes behind its jamb when the leaf is slid {fixed(travel, 2)} m")
    need(after != "close" or not (hidden(farH, -faceZ, 0) or hidden(farH, -faceZ, travel)),
        f"planSlidingPassage: {text(door.name)} cannot be shut from the far side, its pull goes behind the jamb")

    def at(u=undefined, z=undefined, y=undefined, *_):
        if y is undefined:
            y = 0
        return f.point([alongX * u, y, z])
    def way(u=undefined, z=undefined):
        p = at(u, z)
        return [p.x, p.z]
    def head(du, dz):
        v = f.direction([alongX * du, 0, dz])
        return headingOf(v.x, v.z)
    def place(u=undefined, z=undefined, du=undefined, dz=undefined, *_):
        p = at(u, z)
        return stance(p.x, p.z, head(du, dz))

    # The hand on the side the leaf comes from: the body goes ahead of it and draws the leaf along.
    lead = sideOf("left" if faceZ * alongX > 0 else "right")
    def hold(h, face=undefined, *_):
        flush = len(jambs) > 0 and deep(h, face)
        u = alongX * h.at[0]
        grip = fingerOn(handleFrame(door, h.index),
            FLUSH) if flush and anchorsOf(door).handle[h.index].kind != "bar" else slideGrip(figure, door, h.index,
            lead)
        return Obj(u=u, z=h.at[2] + face * 0.48 * k, grip=grip, flush=flush, before=(0.5 if flush else 0.2) * k,
            behind=(0.36 if flush else 0.14) * k)
    near = hold(nearH, faceZ)
    far = hold(farH, -faceZ) if farH else None

    # The way through lies between the jamb and the trailing edge of the open leaf.
    box = item.joint.box
    edge = min(alongX * box.min[0], alongX * box.max[0]) + travel
    inner = [sort([alongX * b.min[0], alongX * b.max[0]], lambda p, q: p - q) for b in jambs]
    def fn(item):
        a, b = js_take(item, 2)
        return a + b < 0
    left = max([edge - travel, *[b for _, b, *_ in filter_with(inner, fn)]])
    def fn_2(item):
        a, b = js_take(item, 2)
        return a + b > 0
    right = min([edge, *[a for a, *_ in filter_with(inner, fn_2)]])
    mid = (left + right) / 2
    give = max(0, (right - left) / 2 - 0.29 * k)

    # Where the leaf passes in front of the body, the weight goes over with it and the feet stay.
    def stay(from_, to):
        return from_ if abs(to - from_) < 0.2 * k else to
    def sway(s, from_, to=undefined):
        over = (1 if lead else -1) * 0.055
        s.bend("aside", -over, [lerp(from_, to, 0.35), to - 0.15, to + 0.1, to + 0.75])
        s.bend("yaw", (-1 if lead else 1) * 0.12, [lerp(from_, to, 0.35), to - 0.1, to + 0.1, to + 0.75])

    def fn_3(extra, *_):
        s = createScript(figure, door, "sliding passage")
        # A little ahead of an open pull, so that the wrist stays straight at the end of the slide.
        startU = near.u + near.before + (0 if near.flush else 0.03 * k)
        # One pair of steps goes along with the leaf; the arm sees it the rest of the way.
        followU = min(startU + 0.53 * k, stay(startU, near.u + travel - near.behind) if near.flush else max(startU
            + 0.2, near.u + travel - near.behind + 0.05 * k))
        passU = clamp(followU, mid - give, mid + 0.3 * give)
        calm = div(1 + 0.05 * extra, pace)
        if approach > 0:
            s.walk([way(startU, near.z + faceZ * approach), way(startU, near.z)], Obj(startYaw=head(0, -faceZ),
                endYaw=head(0, -faceZ), pace=1.05 * pace))
        else:
            s.stand(0.5, place(startU, near.z, 0, -faceZ))

        reach = reachSeconds(0.54 * k, 0.68)
        touch = s.clock + reach - (0.45 if approach > 0 else 0.18)
        t0 = touch + GRIP_SETTLE
        openSpec = Obj(part=part, action="open", to=travel, pace=pace)
        openOp = planOperation(door, openSpec)

        # Side steps go with the leaf in 1 pair (2 steps), starting at or before the leaf moves.
        def along(from_, to=undefined, *_):
            return max(2, math.ceil(div(abs(to - from_), 0.48 * k)))
        s.standUntil(max(s.clock, t0 - 0.14))
        baseStepDur = max(1.52, openOp.plan.duration + 0.14, div(followU - startU, 0.58 * k))
        stepEnd = s.steps([place(followU, near.z, 0, -faceZ)], baseStepDur, Obj(count=along(startU, followU),
            first=1 - lead, ramp=0.48)) if followU != startU else s.clock
        if followU != startU:
            openOp = fitOperation(door, openSpec, openOp, stepEnd - t0 - 0.02)
        opened = s.drive(openOp, t0)
        if followU == startU:
            sway(s, t0, opened)
        else:
            s.bend("yaw", (-1 if lead else 1) * 0.16, [t0, t0 + 0.35, opened - 0.1, opened + 0.3])
        s.touch(lead, merge(near.grip, Obj({"from": touch, "to": opened + 0.08, "reach": reach, "retreat": 0.68,
            "clear": 0.05})))
        s.standUntil(opened + 0.08)

        # From the side the leaf hangs on the way bends round its edge; from the other it runs straight in.
        def through(z, *_):
            return s.walk([way(followU, near.z), *([] if near.flush else [way(passU, faceZ * 0.2)]), way(passU,
                -faceZ * 0.25), way(passU, z)], Obj(startYaw=head(0, -faceZ), endYaw=head(0, -faceZ),
                pace=div(1.04 if near.flush else 0.98, calm)))
        if after == "close" and far:
            through(far.z)
            # Turn in 3 steps to face the leaf at an open angle while the hand already begins reaching for the pull.
            backU = far.u + travel - far.before + 0.03 * extra * k
            s.steps([place(backU, far.z, -0.78, faceZ)], max(1.95, planTurnDuration(2.4) * 1.05) * calm, Obj(count=3,
                ramp=0.45))
            closeTouch = s.clock + 0.08
            closeAt = closeTouch + GRIP_SETTLE
            closeSpec = Obj({"part": part, "action": "close", "from": travel, "pace": pace})
            closeOp = planOperation(door, closeSpec)
            s.standUntil(closeAt - 0.12)
            endU = stay(backU, far.u + far.behind) if far.flush else min(backU - 0.2, far.u + far.behind)
            closeStepEnd = s.steps([place(endU, far.z, 0, faceZ)], max(1.25, closeOp.plan.duration + 0.1),
                Obj(count=along(backU, endU), first=1 - lead, ramp=0.45)) if endU != backU else s.clock
            if endU != backU:
                closeOp = fitOperation(door, closeSpec, closeOp, closeStepEnd - closeAt - 0.14)
            shut = s.drive(closeOp, closeAt)
            if endU == backU:
                sway(s, closeAt, shut)
            s.touch(lead, merge(far.grip, Obj({"from": closeTouch, "to": shut + 0.1, "reach": 0.68, "retreat": 0.68,
                "clear": 0.05})))
            s.look(closeTouch - 0.55, far.grip.frame, 0.65)
            s.mark(Obj(closing=closeAt, shut=shut))
            if depart > 0:
                s.standUntil(shut + 0.26)
                away = place(endU, far.z - faceZ * 0.12, 0, -faceZ)
                s.steps([away], max(1.95, planTurnDuration(2.4) * 1.05) * calm, Obj(count=3, ramp=0.45))
                s.walk([[away.x, away.z], way(endU, far.z - faceZ * (0.12 + depart))], Obj(startYaw=away.yaw,
                    endYaw=away.yaw, pace=1.08 * pace))
        else:
            through(-faceZ * max(wallHalf + 0.65 * k, depart))

        s.look(0, at(near.u, nearH.at[2], 1.15 * k).toArray())
        s.look(touch - reach - 0.3, near.grip.frame)
        s.look(opened - 0.15, at(passU, -faceZ * 2.5, EYE * figure.dims.height * 0.95).toArray(), 0.65)
        s.look(s.clock - 0.7, None)
        s.mark(Obj(touch=touch, start=t0, opened=opened))
        plan = s.plan()
        return merge(Obj(plan=plan), clearance(plan, touch - reach, plan.seconds))
    return untilClear(fn_3)

# ── Revolving door ───────────────────────────────────────────────────────────
def planRevolvingPassage(figure, door, opts=undefined):
    """Walks into a revolving door compartment in step with the wing, pushes the brass bar round half
    a turn without exceeding the rotor's speed limit, and steps cleanly out on the far side while
    the rotor coasts to rest.
    """
    approach, depart, pace = fields(opts, approach=1.4, depart=1.4, pace=1)
    opInfo = operationOf(door)
    item = get(opInfo, "parts", 0)
    need(item and item.frame == "revolve", f"planRevolvingPassage: {text(door.name)} is not a revolving door")

    g = objectGuide(figure, door, Obj(part=0, action="open", pace=pace, through=True))
    rev = anchorsOf(door).revolve
    R = rev.radius
    wings = rev.wings
    f = g.frame
    k = figure.scale
    from_ = g.values[0]

    def wingAngle(h):
        return math.atan2(h.at[0] - h.palm[0] * 0.07, h.at[2] - h.palm[2] * 0.07)
    def mod(a, *_):
        return rem(rem(a, 2 * pi) + 2 * pi, 2 * pi)
    leadHandle = js_fold(item.handles, lambda a, b: b if mod(wingAngle(b) + from_) < mod(wingAngle(a) + from_) else a)
    op = planOperation(door, Obj({"part": 0, "action": "turn", "from": from_, "through": pi, "walkSpeed": 0.55 / max(1,
        k) * clamp(pace, 0.75, 1.1)}))
    pushDuration = op.plan.duration * 0.75 if nil(op.plan.releasedAt) else op.plan.releasedAt

    def atObj(x, z, y=undefined):
        if y is undefined:
            y = 0
        return f.point([x, y, z])
    def wayObj(x, z):
        p = atObj(x, z)
        return [p.x, p.z]
    def headObj(dx, dz):
        v = f.direction([dx, 0, dz])
        return headingOf(v.x, v.z)
    def stanceObj(x=undefined, z=undefined, dx=undefined, dz=undefined):
        p = atObj(x, z)
        return stance(p.x, p.z, headObj(dx, dz))

    ring = R * 0.6
    entryZ = R + 0.42 * k
    def fn(extra, *_):
        s = createScript(figure, door, "revolving passage")

        def arcYaw(a):
            yawObj = pi + (a - pi / 2) * 0.70
            return [math.sin(yawObj), math.cos(yawObj)]
        reach = reachSeconds(0.55 * k, 0.72)
        enterStart = 0
        enterEnd = 0
        if approach > 0:
            enterStart = s.walk([wayObj(0.06, entryZ + approach), wayObj(0.06, entryZ)], Obj(startYaw=headObj(0, -1),
                endYaw=headObj(0, -1), pace=0.9 * pace))
            enterEnd = s.steps([stanceObj(0, ring, *arcYaw(0))], div(1.4, pace), Obj(ramp=0.4))
        else:
            s.stand(0.45, stanceObj(0.06, entryZ, 0.1, -1))
            enterStart = s.clock
            enterEnd = s.steps([stanceObj(0, ring, *arcYaw(0))], div(1.55, pace), Obj(count=3, ramp=0.4))
        enterDur = enterEnd - enterStart
        touch = enterStart + enterDur * 0.76
        turnAt = max(enterEnd, touch + 0.14)

        def makeArc(revOp, pushDur):
            list_ = []
            for i in range(1, 8 + 1):
                a = clamp(positionAt(revOp, div(i, 8) * pushDur) - from_, 0, pi)
                list_.append(stanceObj(ring * math.sin(a), ring * math.cos(a), *arcYaw(a)))
            return list_
        s.standUntil(turnAt)
        snap = Obj(clock=s.clock, at=s.at, feet=s.feet, len=length(s.spec.body))
        revOp = op
        actPush = pushDuration
        ws = 0.55 / max(1, k) * clamp(pace, 0.75, 1.1)
        arcEnd = s.steps(makeArc(revOp, actPush), actPush, Obj(count=max(9, iround(actPush / 0.42)), ramp=0.32))
        i = 0
        while i < 4 and abs(actPush - (arcEnd - turnAt)) > 0.04:
            ws = clamp(ws * div(actPush, arcEnd - turnAt), 0.15, 0.9)
            revOp = planOperation(door, Obj({"part": 0, "action": "turn", "from": from_, "through": pi,
                "walkSpeed": ws}))
            actPush = revOp.plan.duration * 0.75 if nil(revOp.plan.releasedAt) else revOp.plan.releasedAt
            s.clock = snap.clock
            s.at = snap.at
            s.feet = snap.feet
            set_length(s.spec.body, snap.len)
            arcEnd = s.steps(makeArc(revOp, actPush), actPush, Obj(count=max(9, iround(actPush / 0.42)), ramp=0.32))
            i += 1
        s.drive(revOp, turnAt)

        barGripR = gripFor(figure, door, leadHandle.index, 0, Obj(shift=0.05))
        releaseAt = turnAt + actPush
        s.touch(0, merge(barGripR, Obj({"from": touch, "to": releaseAt, "reach": reach, "retreat": 1.08,
            "clear": 0.04})))

        s.bend("pitch", 0.075, [turnAt - 0.2, turnAt + 0.35, releaseAt - 0.3, releaseAt + 0.3])

        # Walk cleanly out of the exit quadrant ahead of the coasting trailing wing.
        exitSt = stanceObj(0, -(R + 0.32 * k), 0, -1)
        exitZ = -(R + max(0.55 * k, depart))
        exitPts = [[s.at.x, s.at.z], [exitSt.x, exitSt.z], *([wayObj(0, exitZ)] if depart > 0.35 else [])]
        s.walk(exitPts, Obj(startYaw=s.at.yaw, endYaw=headObj(0, -1), pace=(0.82 + 0.03 * extra) * pace))

        s.look(0, atObj(0, ring, 1.15 * k).toArray())
        s.look(touch - reach - 0.2, barGripR.frame)
        s.look(turnAt + actPush * 0.55, atObj(0, exitZ - 1.5, EYE * figure.dims.height * 0.95).toArray(), 0.7)
        s.look(s.clock - 0.7, None)
        s.mark(Obj(touch=touch, start=turnAt, release=releaseAt, exit=turnAt + actPush, wings=wings))
        plan = s.plan()
        return Obj(plan=plan, room=wingRoom(plan))
    return untilClear(fn)

# Distance from the middle of the body to the nearest wing while it is inside the drum.
def wingRoom(plan):
    figure, object_ = plan.figure, plan.object
    src = anchorsOf(object_).revolve
    wings, radius = src.wings, src.radius
    f = stageFrameOf(figure, object_).matrix.invert()
    p = V()
    least = math.inf
    i = 0
    while i <= plan.frames():
        src_2 = plan.sample(div(i, 60), plan.state)
        pose, values = src_2.pose, src_2.values
        p.set(pose.root.x, 0, pose.root.z).applyMatrix4(f)
        r = math.hypot(p.x, p.z)
        if r < 0.12 or r > radius - 0.04:
            i += 1
            continue
        for w in irange(wings):
            a = values[0].value + div(w * 2 * pi, wings) + pi / 4
            if p.x * math.cos(a) - p.z * math.sin(a) > 0:
                least = min(least, abs(p.x * math.sin(a) + p.z * math.cos(a)))
        i += 1
    return least - 0.032 + 0.014

# ── Cabinet door and chest drawer ────────────────────────────────────────────
def planCupboardFetch(figure, storage, opts=undefined):
    """Opens a cabinet door (`createCabinetUnit`) or chest drawer (`createDrawerUnit`), reaches inside
    for an object (or `reachPoint`), withdraws, and closes it. Uses `guideOperation` to detect
    low drawers (`reach.ok === false` or knee-level pulls) and adds a natural knee-bend crouch.
    """
    part, item, reachPoint, approach, depart, pace = fields(opts, part=0, item=None, reachPoint=None, approach=1.0,
        depart=0, pace=1)
    opInfo = operationOf(storage)
    itemOp = get(opInfo, "parts", part)
    need(itemOp and (itemOp.frame == "hinge" or itemOp.frame == "slider"),
        f"planCupboardFetch: {text(storage.name)} has no operable door or drawer {text(part)}")

    f = stageFrameOf(figure, storage)
    k = figure.scale
    def atObj(x, z, y=undefined):
        if y is undefined:
            y = 0
        return f.point([x, y, z])
    def wayObj(x, z):
        p = atObj(x, z)
        return [p.x, p.z]
    def headObj(dx, dz):
        v = f.direction([dx, 0, dz])
        return headingOf(v.x, v.z)
    def stanceObj(x=undefined, z=undefined, dx=undefined, dz=undefined):
        p = atObj(x, z)
        return stance(p.x, p.z, headObj(dx, dz))

    if itemOp.frame == "slider":
        slider = anchorsOf(storage).slider[itemOp.index]
        h0 = itemOp.handles[0]
        h1 = js_at(itemOp.handles, 1) or None
        hy = h0.at[1] * f.scale
        frontZ = itemOp.joint.box.max[2]
        # The feet stay where the open drawer will still clear shins and knees. From there the trunk
        # folds, the hips go back over the heels, and they sink as far as the arms need: `low` runs from
        # 0 for a drawer at the hips to 1 for one at the floor, which is not drawn right out.
        low = clamp(div(0.76 * k - hy, 0.58 * k))
        travel = slider.max * (1 - 0.25 * low)
        fold = 0.62 + 0.5 * low
        standZ = frontZ + travel + (0.31 + 0.07 * low + 0.12 * low * (1 - low)) * k
        back = 0.02 + 0.12 * low
        over = standZ + back * k - 0.44 * k * math.sin(fold) - frontZ
        shoulderY = hy + math.sqrt(max(0.05, (0.6 * k) ** 2 - over * over))
        crouch = clamp(div(figure.dims.hipStand - shoulderY, k) + 0.44 * math.cos(fold), 0, 0.58)

        s = createScript(figure, storage, "drawer fetch")
        if approach > 0:
            s.walk([wayObj(0, standZ + approach), wayObj(0, standZ)], Obj(startYaw=headObj(0, -1), endYaw=headObj(0,
                -1), pace=1.0 * pace))
        else:
            s.stand(0.45, stanceObj(0, standZ, 0, -1))

        reach = reachSeconds(0.55 * k + crouch * 0.4 * k, 0.88)
        down = 0.75 + 0.85 * low * k
        touch = s.clock + max(reach, down) - (0.3 if approach > 0 else 0.1)
        openOp = planOperation(storage, Obj(part=part, action="open", to=travel, pace=pace))
        t0 = touch + GRIP_SETTLE
        opened = s.drive(openOp, t0)

        # Facing -Z toward the drawer front, the figure's right hand (+X) takes the +X pull and left hand (-X) takes -X.
        rightPull = js_fold(itemOp.handles, lambda a, b: b if b.at[0] > a.at[0] else a)
        leftPull = next((h for h in itemOp.handles if h != rightPull), undefined) if h1 else None
        gripR = gripFor(figure, storage, rightPull.index, 0, Obj(palm=[0, 1, 0]))
        gripL = gripFor(figure, storage, leftPull.index, 1, Obj(palm=[0, 1, 0])) if leftPull else None

        fetchPt = V(*reachPoint) if reachPoint else item.getWorldPosition(V()).applyMatrix4(figure.root.parent.matrixWorld.clone().invert()
            if figure.root.parent else T.Matrix4()) if item else atObj(0.05, frontZ + travel * 0.72,
            itemOp.joint.box.min[1] + 0.09)
        fetchAt = opened + 1.05
        fetchDone = fetchAt + 0.55
        closeTouch = fetchDone + 1.05
        closeOp = planOperation(storage, Obj({"part": part, "action": "close", "from": travel, "pace": pace}))
        closeAt = closeTouch + 0.14
        shut = s.drive(closeOp, closeAt)

        s.touch(0, merge(gripR, Obj({"from": touch, "to": opened + 0.06, "reach": reach, "retreat": 0.55,
            "clear": 0.04})))
        if gripL:
            s.touch(1, merge(gripL, Obj({"from": touch + 0.03, "to": opened + 0.08, "reach": reach, "retreat": 0.58,
                "clear": 0.04})))
        fetchFrame = fixedFrame(fetchPt.toArray(), [0, 1, 0], [1, 0, 0])
        s.touch(0, merge(pinchAt(figure, fetchFrame, 0.02), Obj({"from": fetchAt, "to": fetchDone, "reach": 0.72,
            "retreat": 0.68, "clear": 0.08, "lift": 0.06})))
        s.touch(0, merge(gripR, Obj({"from": closeTouch, "to": shut + 0.1, "reach": 0.72, "retreat": 0.85,
            "clear": 0.04, "lift": 0.05})))
        if gripL:
            s.touch(1, merge(gripL, Obj({"from": closeTouch + 0.03, "to": shut + 0.1, "reach": 0.68, "retreat": 0.85,
                "clear": 0.04, "lift": 0.05})))

        up = shut + 0.3
        s.standUntil(up + down + 0.25)
        hold = [touch - down, touch - 0.05, up, up + down + 0.15]
        s.bend("sink", crouch, hold)
        s.bend("ahead", -back, hold)
        s.bend("bow", fold * 0.42, hold)
        s.bend("pitch", fold * 0.33, hold)
        # The last of the fold is for the drawer when it is shut and furthest off.
        s.bend("pitch", fold * 0.25, [touch - 0.6 * down, touch - 0.05, t0 + 0.15, opened + 0.15])
        s.bend("pitch", fold * 0.25, [closeAt, shut - 0.05, up, up + 0.8 * down])

        s.look(0, atObj(0, frontZ, max(0.3, itemOp.joint.box.min[1] + 0.1)).toArray())
        s.look(opened, fetchPt.toArray())
        s.look(up + 0.2, None)
        if depart > 0:
            awaySt = stanceObj(0, standZ + 0.16, 0, 1)
            s.steps([awaySt], div(max(1.6, planTurnDuration(pi)), pace), Obj(count=4, ramp=0.45))
            s.walk([[awaySt.x, awaySt.z], wayObj(0, standZ + 0.16 + depart)], Obj(startYaw=awaySt.yaw,
                endYaw=awaySt.yaw, pace=1.05 * pace))
        s.mark(Obj(touch=touch, open=t0, opened=opened, fetch=fetchAt, closing=closeAt, shut=shut,
            crouched=crouch > 0.12))
        return s.plan()

    # Cabinet door (hinged): hinge-side hand (`trail`) opens the cabinet door so the open-centre hand (`lead`) reaches straight into the shelf.
    d = hingedPart(figure, storage, part)
    h = d.pull
    need(h, f"planCupboardFetch: {text(storage.name)} has no pull handle on part {text(part)}")
    limit = min(d.hinge.max, 76 * DEG)

    def fn(extra, *_):
        s = createScript(figure, storage, "cabinet fetch")
        openHand = h.trail  # left hand opens left cabinet door, right hand opens right door
        fetchHand = h.lead  # far/centre hand reaches into shelf without crossing the open door
        # Stand centered on the cabinet (`a = d.w + 0.04`) so the hinge-side shoulder stays on the pull side of the open door.
        s0 = [d.w * 0.85 + 0.02 * extra, h.n + (0.64 + 0.03 * extra) * k]
        while math.hypot(*s0) < d.w + 0.38 * k + 0.03 * extra:
            s0[1] += 0.02
        if approach > 0:
            s.walk([d.way(s0[0], s0[1] + approach), d.way(*s0)], Obj(startYaw=d.heading(0, -1), endYaw=d.heading(-0.08,
                -0.99), pace=1.0 * pace))
        else:
            s.stand(0.45, d.stance(*s0, -0.08, -0.99))

        reach = reachSeconds(0.54 * k, 0.72)
        touch = s.clock + reach - (0.42 if approach > 0 else 0.16)
        openOp = planOperation(storage, Obj(part=part, action="open", to=limit, pace=pace))
        t0 = touch + GRIP_SETTLE
        opened = s.drive(openOp, t0)

        shelfPt = V(*reachPoint) if reachPoint else item.getWorldPosition(V()).applyMatrix4(figure.root.parent.matrixWorld.clone().invert()
            if figure.root.parent else T.Matrix4()) if item else d.at(d.w * 0.76, -0.02, 0.62 * f.scale)
        fetchAt = opened + 0.85
        fetchDone = fetchAt + 0.55
        closeAt = fetchDone + 0.85
        closeOp = planOperation(storage, Obj({"part": part, "action": "close", "from": limit, "pace": pace}))
        shut = s.drive(closeOp, closeAt)

        grip = gripFor(figure, storage, h.index, openHand, Obj())
        fetchFrame = fixedFrame(shelfPt.toArray(), d.at(0, 1, 0).sub(d.at(0, 0, 0)).normalize().toArray(), [0, 1, 0])
        pullAway = d.at(-0.2, 0.98, 0).sub(d.at(0, 0, 0)).normalize().toArray()
        fetchAway = d.at(0.5, 0.86, 0).sub(d.at(0, 0, 0)).normalize().toArray()
        s.touch(openHand, merge(grip, Obj({"from": touch, "to": opened + 0.1, "reach": reach, "retreat": 0.72,
            "clear": 0.08, "leaveAway": pullAway})))
        s.touch(fetchHand, merge(pinchAt(figure, fetchFrame, 0.025), Obj({"from": fetchAt, "to": fetchDone,
            "reach": 0.9, "retreat": 0.85, "clear": 0.1, "reachAway": fetchAway, "leaveAway": fetchAway})))
        s.touch(openHand, merge(grip, Obj({"from": closeAt - 0.12, "to": shut + 0.1, "reach": 0.82, "retreat": 0.78,
            "clear": 0.08, "reachAway": pullAway})))

        crouchWindow = [opened - 0.15, fetchAt - 0.05, fetchDone + 0.05, closeAt + 0.25]
        drop = clamp((0.88 * k - shelfPt.y) * 0.55, 0.08 * k, 0.24 * k)
        s.bend("sink", div(drop, k), crouchWindow)
        s.bend("bow", 0.16, crouchWindow)
        s.bend("pitch", 0.18, crouchWindow)
        s.standUntil(shut + 0.35)

        s.look(0, d.at(h.a, 0, h.y).toArray())
        s.look(opened - 0.1, shelfPt.toArray())
        s.look(shut + 0.3, None)
        if depart > 0:
            leaveDoor(s, figure, d, 1, depart, pace, shut)

        s.mark(Obj(touch=touch, open=t0, opened=opened, fetch=fetchAt, closing=closeAt, shut=shut))
        plan = s.plan()
        return merge(Obj(plan=plan), clearance(plan, 0, plan.seconds))
    return untilClear(fn)

