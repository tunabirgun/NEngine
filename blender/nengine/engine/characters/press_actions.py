# SPDX-License-Identifier: MIT
# Translated from src/characters/press_actions.js. Do not edit.
"""NEngine Wall Control Actions — switches in passing, buttons, lift calls, doorbells, bell pulls & dials

Every planner reads the operating record of a wall control (`userData.info.operation`), uses
`fingerOn` (single index-finger contact on articulated hands, fingertip-less mitt tip on mitts)
for switches and buttons, and returns a frozen `planInteraction` timeline played with
`applyInteraction(figure, plan, frame)`.

  planSwitchFlick     toggle or rocker switch flicked in passing (the hand arrives within the last step)
                      or from a brief stop; exact travel and snap actuation
  planButtonPress     industrial push button or lift call plate (lights halo at actuation + wait)
  planDoorbell        doorbell push (0.3-1.0 s hold, step back 0.3-0.6 m, look at door) or
                      mechanical brass bell pull
  planThermostatDial  pinch and turn a fluted thermostat dial to a target angle or temperature
"""
import math
from ..js import Obj, RangeError, default, div, fields, fixed, get, includes, merge, nil, text, undefined
from ..core.math import DEG, clamp, pi
from ..kinematics.index import planTurnDuration
from ..library.openings import operationOf, planOperation
from .door_geometry import sideOf
from .interaction_grips import fingerOn, gripFor, pinchOn
from .interaction import (createScript, handleFrame, headingOf, reachSeconds, stageFrameOf, stance)

EYE = 0.93

def need(ok, message, *_):
    if not ok:
        raise RangeError(message)

def controlHelpers(figure, control):
    f = stageFrameOf(figure, control)
    origin = f.point([0, 0, 0])
    def atObj(x, z, y=undefined, *_):
        if y is undefined:
            y = 0
        return f.point([x, y, z])
    def wayObj(x, z, *_):
        p = atObj(x, z)
        return [p.x, p.z]
    def headObj(dx, dz, *_):
        v = f.direction([dx, 0, dz])
        return headingOf(v.x, v.z)
    def stanceObj(x=undefined, z=undefined, dx=undefined, dz=undefined, *_):
        p = atObj(x, z)
        return stance(p.x, p.z, headObj(dx, dz))
    return Obj(f=f, origin=origin, atObj=atObj, wayObj=wayObj, headObj=headObj, stanceObj=stanceObj)

# Time within a press plan at which depth first crosses `actuation`.
def actuationOffset(op, actuation):
    p = op.plan
    down = default(p.down, 0.08)
    travel = default(p.travel, actuation)
    if not travel > 0:
        return down * 0.5
    # Minimum-jerk down stroke reaches `ratio` smoothly; binary-search for exact crossing.
    ratio = clamp(div(actuation, travel), 0, 1)
    lo = 0
    hi = 1
    for i in range(20):
        mid = 0.5 * (lo + hi)
        e = mid * mid * mid * (10 + mid * (6 * mid - 15))
        if e < ratio:
            lo = mid
        else:
            hi = mid
    return down * 0.5 * (lo + hi)

# ── Toggle & rocker switches (flicked in passing) ────────────────────────────
def planSwitchFlick(figure, control, opts=undefined):
    """Flicks a wall toggle switch (`toggle_switch`) or presses a rocker switch (`rocker_switch`).

    With `inPassing: true` (the default) the figure walks along the wall (`direction: 1` toward +X
    with the left hand at the switch, `-1` the other way with the right). The hand sets out while
    the figure walks, meets the switch within the last step before it (`events.lastStepStart` to
    `lastStepEnd`), takes it through its travel with one finger, and the walk goes on without a stop.
    """
    part, action, hand, inPassing, direction, approach, depart, pace = fields(opts, part=None, action="on", hand=None,
        inPassing=True, direction=1, approach=1.4, depart=1.3, pace=1)
    opInfo = operationOf(control)
    need(get(opInfo, "type") == "control", f"planSwitchFlick: {text(control.name)} is not a wall control")
    variant = get(control.userData.info, "variant") or ""
    isRocker = includes(variant, "rocker")
    partIdx = (1 if isRocker and action == "off" else 0) if nil(part) else part
    item = opInfo.parts[partIdx]
    need(item, f"planSwitchFlick: {text(control.name)} has no part {text(partIdx)}")
    need(direction == 1 or direction == -1, f"planSwitchFlick: direction must be +1 or -1 (got {text(direction)})")

    k = figure.scale
    src = controlHelpers(figure, control)
    f, atObj, wayObj, headObj, stanceObj = src.f, src.atObj, src.wayObj, src.headObj, src.stanceObj
    h = item.handles[0]
    sideIdx = sideOf(hand) if hand is not None else (1 if direction > 0 else 0) if inPassing else 0

    s = createScript(figure, control, "switch flick in passing" if inPassing else "switch flick")
    op = planOperation(control, Obj(part=partIdx, action="close" if not isRocker and action == "off" else "open",
        hold=0.05, pace=pace))

    # Single-finger contact; `out: [0, 0, 1]` faces straight out of the wall into the room (even on toggle
    # switches whose anchor `z` runs along the hinge axis), and `steady: control` keeps direction fixed as it tilts.
    frame = merge(handleFrame(control, h.index), out=[0, 0, 1], along=[0, 1, 0], steady=control)
    press = fingerOn(frame, Obj(follow=0.75 if inPassing else 0.42))

    if inPassing:
        # Walk smoothly parallel to the wall (`z = 0.48 * k`) with the near hand flicking the switch in stride.
        passZ = max(h.at[2] + 0.43 * k, 0.49 * k)
        startX = -direction * max(0.95, approach)
        flickX = h.at[0] - direction * 0.04 * k
        endX = direction * max(0.95, depart)
        walkYaw = headObj(direction, 0)
        s.walk([wayObj(startX, passZ), wayObj(flickX, passZ), wayObj(endX, passZ)], Obj(startYaw=walkYaw,
            endYaw=walkYaw, pace=0.78 * pace))

        # Locate the exact time the figure arrives alongside the switch; start reaching ahead during
        # the final step before the switch so contact lands slightly forward of the shoulder and
        # finishes right as the body glides past (never dragging the arm behind the back).
        flickPt = atObj(flickX, passZ)
        arriveT = s.when(lambda r=undefined, *_: (r.x - flickPt.x) * math.sin(walkYaw) + (r.z - flickPt.z)
            * math.cos(walkYaw) >= -0.02, 0)
        reach_2 = reachSeconds(0.5 * k, 0.86)
        touch_2 = max(reach_2 + 0.06, arriveT - div(0.42, pace))
        pressAt_2 = touch_2 + 0.04
        done_2 = s.drive(op, pressAt_2)
        # On an over-centre snap switch, the finger pushes to the snap point (`press`) and lifts off
        # cleanly as the internal spring fires the dolly home (`press..duration`).
        releaseAt_2 = pressAt_2 + op.plan.press if op.plan.snap else done_2 + 0.03
        reachStart_2 = touch_2 - reach_2
        stepSpan = div(0.58, pace)
        lastStepEnd_2 = arriveT
        lastStepStart_2 = max(0, lastStepEnd_2 - stepSpan)

        s.touch(sideIdx, merge(press, Obj({"from": touch_2, "to": releaseAt_2, "reach": reach_2, "retreat": 0.92,
            "clear": 0.12, "leaveAway": [-0.55 if i == 1 else v for i, v in enumerate(f.direction([0.75 * direction, 0,
            0.5]).toArray())]})))

        # Brief glance at the switch before contact, then eyes back ahead along the path.
        s.look(0, atObj(endX + direction * 2.0, passZ, div(EYE * figure.dims.height - f.point([0, 0, 0]).y,
            f.scale)).toArray())
        s.look(max(0.05, reachStart_2 - 0.15), frame)
        s.look(done_2 + 0.08, atObj(endX + direction * 2.5, passZ, div(EYE * figure.dims.height - f.point([0, 0, 0]).y,
            f.scale)).toArray())
        s.look(s.clock - 0.6, None)
        s.mark(Obj(inPassing=True, reachStart=reachStart_2, lastStepStart=lastStepStart_2, lastStepEnd=lastStepEnd_2,
            touch=touch_2, press=pressAt_2, actuated=pressAt_2 + actuationOffset(op, item.actuation), done=done_2))
        return s.plan()

    # Stop-and-flick mode: approach facing the wall, start reaching during the last approach step, flick, and optionally depart.
    standZ = max(h.at[2] + 0.42 * k, 0.46 * k)
    standX = h.at[0] - (-0.1 if sideIdx else 0.1) * k
    lastStepEnd = 0.45
    lastStepStart = 0
    if approach > 0:
        s.walk([wayObj(standX, standZ + approach), wayObj(standX, standZ)], Obj(startYaw=headObj(0, -1),
            endYaw=headObj(0, -1), pace=1.0 * pace))
        lastStepEnd = s.clock
        lastStepStart = max(0, lastStepEnd - div(0.55, pace))
    else:
        s.stand(0.45, stanceObj(standX, standZ, 0, -1))
    reach = reachSeconds(0.52 * k, 0.74)
    touch = s.clock + (0.18 if approach > 0 else reach - 0.12)
    reachStart = touch - reach
    pressAt = touch + 0.06
    done = s.drive(op, pressAt)
    releaseAt = pressAt + op.plan.press if op.plan.snap else done + 0.08
    s.touch(sideIdx, merge(press, Obj({"from": touch, "to": releaseAt, "reach": reach, "retreat": 0.82,
        "clear": 0.05})))
    s.standUntil(done + 0.45)
    s.look(0, frame)
    s.look(done + 0.25, None)
    if depart > 0:
        away = stanceObj(standX, standZ + 0.14, 0, 1)
        s.steps([away], div(max(1.95, planTurnDuration(pi) * 1.15), pace), Obj(count=4, ramp=0.45))
        s.walk([[away.x, away.z], wayObj(standX, standZ + 0.14 + depart)], Obj(startYaw=away.yaw, endYaw=away.yaw,
            pace=1.05 * pace))
    s.mark(Obj(inPassing=False, reachStart=reachStart, lastStepStart=lastStepStart, lastStepEnd=lastStepEnd,
        touch=touch, press=pressAt, actuated=pressAt + actuationOffset(op, item.actuation), done=done))
    return s.plan()

# ── Push button & lift call plate (with lit halo and natural wait) ───────────
def planButtonPress(figure, control, opts=undefined):
    """Presses an industrial mushroom push button (`push_button`) or a lift call button (`lift_call`).
    On `lift_call`, illuminates the call button's amber halo right at actuation depth via a
    frame-pure custom drive and waits naturally looking toward the lift indicator.
    """
    part, hand, hold, wait, approach, depart, pace = fields(opts, part=0, hand="right", hold=0.2, wait=1.6,
        approach=1.0, depart=0, pace=1)
    opInfo = operationOf(control)
    need(get(opInfo, "type") == "control", f"planButtonPress: {text(control.name)} is not a wall control")
    item = opInfo.parts[part]
    need(item, f"planButtonPress: {text(control.name)} has no part {text(part)}")

    k = figure.scale
    sideIdx = sideOf(hand)
    src = controlHelpers(figure, control)
    f, origin, atObj, wayObj, headObj, stanceObj = src.f, src.origin, src.atObj, src.wayObj, src.headObj, src.stanceObj
    h = item.handles[0]
    isLift = bool(get(control.userData.api, "setLit"))

    standZ = max(h.at[2] + 0.42 * k, 0.46 * k)
    standX = h.at[0] - (-0.1 if sideIdx else 0.1) * k
    s = createScript(figure, control, "lift call" if isLift else "button press")
    if approach > 0:
        s.walk([wayObj(standX, standZ + approach), wayObj(standX, standZ)], Obj(startYaw=headObj(0, -1),
            endYaw=headObj(0, -1), pace=1.0 * pace))
    else:
        s.stand(0.45, stanceObj(standX, standZ, 0, -1))

    reach = reachSeconds(0.52 * k, 0.76)
    touch = s.clock + (0.28 if approach > 0 else reach - 0.14)
    pressAt = touch + 0.08
    op = planOperation(control, Obj(part=part, action="open", hold=clamp(hold, 0.08, 0.8), pace=pace))
    done = s.drive(op, pressAt)
    actuated = pressAt + actuationOffset(op, item.actuation)

    # Frame-pure indicator illumination on `lift_call` triggered strictly at actuation depth.
    if isLift:
        litOp = Obj(kind="custom", item=Obj(id=f"{text(item.id)}.lit", set="setLit"), set=lambda slot=undefined,
            v=undefined, *_: control.userData.api.setLit(slot, v), slot=default(item.slot, part), handle=None,
            plan=Obj(duration=0.08), eval=lambda dt, *_: 0 if dt < 0 else 1 if dt >= 0.08 else dt / 0.08)
        s.drive(litOp, actuated)

    frame = merge(handleFrame(control, h.index), steady=control)
    press = fingerOn(frame, Obj(follow=0.45))
    s.touch(sideIdx, merge(press, Obj({"from": touch, "to": done + 0.08, "reach": reach, "retreat": 0.8,
        "clear": 0.05})))

    s.standUntil(done + 0.78)
    if isLift and wait > 0:
        # Relax slightly back on the heels and watch the floor indicator / lift doors while waiting.
        waitSt = stanceObj(standX, standZ + 0.18 * k, -0.14, -0.99)
        s.steps([waitSt], div(0.95, pace), Obj(count=2, first=1 - sideIdx, ramp=0.45))
        s.stand(max(0.4, wait))
        s.look(done + 0.35, atObj(-0.35, 0, div(1.85 * k - origin.y, f.scale)).toArray(), 0.7)
    elif wait > 0 and depart <= 0:
        s.stand(min(0.6, wait))

    s.look(0, frame)
    if not isLift:
        s.look(done + 0.3, None)
    if depart > 0:
        cur = s.at
        backP = f.direction([0, 0, 1])
        away = stance(cur.x + backP.x * 0.14, cur.z + backP.z * 0.14, headObj(0, 1))
        s.steps([away], div(max(1.95, planTurnDuration(pi) * 1.15), pace), Obj(count=4, ramp=0.45))
        s.walk([[away.x, away.z], [away.x + backP.x * depart, away.z + backP.z * depart]], Obj(startYaw=away.yaw,
            endYaw=away.yaw, pace=1.05 * pace))
    s.mark(Obj(touch=touch, press=pressAt, actuated=actuated, done=done, lit=isLift))
    return s.plan()

# ── Doorbell push & mechanical brass bell pull ───────────────────────────────
def planDoorbell(figure, control, opts=undefined):
    """Rings a doorbell (`doorbell`: finger press for `hold` 0.3-1.0 s, step back 0.3-0.6 m, gaze to
    door) or pulls a mechanical front-door bell pull (`bell_pull`: grasp brass knob, pull cleanly
    through 45 mm travel past 28 mm actuation, ease back, step back, look at door).
    """
    hand, hold, stepBack, wait, doorPoint, approach, pace = fields(opts, hand="right", hold=0.55, stepBack=0.42,
        wait=1.4, doorPoint=None, approach=1.0, pace=1)
    opInfo = operationOf(control)
    item = get(opInfo, "parts", 0)
    need(get(opInfo, "type") == "control" and item,
        f"planDoorbell: {text(control.name)} is not a doorbell or bell pull")

    k = figure.scale
    sideIdx = sideOf(hand)
    isPull = get(item.joint, "kind") == "press" and (undefined if nil(got := get(control.userData.info,
        "variant")) else includes(got, "bell_pull"))
    src = controlHelpers(figure, control)
    f, origin, atObj, wayObj, headObj, stanceObj = src.f, src.origin, src.atObj, src.wayObj, src.headObj, src.stanceObj
    h = item.handles[0]

    backDist = clamp(stepBack, 0.3, 0.6)
    holdSec = clamp(hold, 0.3, 1.0)
    standZ = max(h.at[2] + (0.46 if isPull else 0.42) * k, 0.48 * k)
    standX = h.at[0] - (-0.1 if sideIdx else 0.1) * k

    s = createScript(figure, control, "bell pull" if isPull else "doorbell")
    if approach > 0:
        s.walk([wayObj(standX, standZ + approach), wayObj(standX, standZ)], Obj(startYaw=headObj(0, -1),
            endYaw=headObj(0, -1), pace=1.0 * pace))
    else:
        s.stand(0.45, stanceObj(standX, standZ, 0, -1))

    reach = reachSeconds(0.54 * k, 0.78)
    touch = s.clock + (0.28 if approach > 0 else reach - 0.14)
    opAt = touch + (0.14 if isPull else 0.08)
    op = planOperation(control, Obj(part=0, action="open", hold=holdSec, pace=pace))
    done = s.drive(op, opAt)
    actuated = opAt + actuationOffset(op, item.actuation)

    if isPull:
        # Grasp the brass knob (`pinch` via `gripFor`, since r = 21.5 mm) and pull cleanly outward 45 mm.
        grip = gripFor(figure, control, h.index, sideIdx, Obj(follow=0.45))
        s.touch(sideIdx, merge(grip, Obj({"from": touch, "to": done + 0.1, "reach": reach, "retreat": 0.82,
            "clear": 0.06})))
        s.bend("pitch", -0.055, [opAt - 0.18, actuated, done - 0.12, done + 0.25])
        s.look(0, grip.frame)
    else:
        frame = merge(handleFrame(control, h.index), steady=control)
        press = fingerOn(frame, Obj(follow=0.45))
        s.touch(sideIdx, merge(press, Obj({"from": touch, "to": done + 0.08, "reach": reach, "retreat": 0.8,
            "clear": 0.05})))
        s.look(0, frame)

    # Step back 0.3-0.6 m after ringing and turn gaze attentively toward the door.
    s.standUntil(done + 0.25)
    doorLook = doorPoint or atObj(standX - 0.55, 0, div(EYE * figure.dims.height - origin.y, f.scale)).toArray()
    waitSt = stanceObj(standX, standZ + backDist, -0.22, -0.97)
    s.steps([waitSt], div(max(1.05, div(backDist, 0.42 * k)), pace), Obj(count=2, first=1 - sideIdx, ramp=0.46))
    s.stand(max(0.5, wait))
    s.look(done + 0.3, doorLook, 0.65)

    s.mark(Obj(touch=touch, press=opAt, actuated=actuated, done=done, hold=holdSec, stepBack=backDist, isPull=isPull))
    return s.plan()

# ── Thermostat dial ──────────────────────────────────────────────────────────
def planThermostatDial(figure, control, opts=undefined):
    """Approaches a round dial thermostat (`thermostat`), pinches its fluted ivory ring, and turns it
    smoothly to a target angle `to` (radians) or target `temperature` (degrees C), inspecting the scale.
    """
    opts = default(opts, Obj())
    from_ = opts["from"]
    if from_ is undefined:
        from_ = None
    to = opts.to
    if to is undefined:
        to = None
    temperature = opts.temperature
    if temperature is undefined:
        temperature = None
    hand = opts.hand
    if hand is undefined:
        hand = "right"
    approach = opts.approach
    if approach is undefined:
        approach = 1.0
    depart = opts.depart
    if depart is undefined:
        depart = 0
    pace = opts.pace
    if pace is undefined:
        pace = 1
    opInfo = operationOf(control)
    item = get(opInfo, "parts", 0)
    need(get(opInfo, "type") == "control" and get(get(item, "joint"), "kind") == "turn",
        f"planThermostatDial: {text(control.name)} is not a rotary dial")

    sweep = item.travel
    scale = get(control.userData.info, "scale")
    targetAngle = to
    if temperature is not None and scale:
        u = clamp(div(temperature - scale.low, scale.high - scale.low), 0, 1)
        targetAngle = -sweep + 2 * sweep * u
    startA = clamp(default(from_, 0), -sweep, sweep)
    endA = clamp(default(targetAngle, 36 * DEG), -sweep, sweep)
    need(abs(endA - startA) > 2 * DEG,
        f"planThermostatDial: rotation from {fixed(startA, 2)} to {fixed(endA, 2)} rad is too small")

    k = figure.scale
    sideIdx = sideOf(hand)
    src = controlHelpers(figure, control)
    f, atObj, wayObj, headObj, stanceObj = src.f, src.atObj, src.wayObj, src.headObj, src.stanceObj
    h = item.handles[0]

    standZ = max(h.at[2] + 0.4 * k, 0.44 * k)
    standX = h.at[0] - (-0.09 if sideIdx else 0.09) * k
    s = createScript(figure, control, "thermostat dial")
    if approach > 0:
        s.walk([wayObj(standX, standZ + approach), wayObj(standX, standZ)], Obj(startYaw=headObj(0, -1),
            endYaw=headObj(0, -1), pace=1.0 * pace))
    else:
        s.stand(0.45, stanceObj(standX, standZ, 0, -1))

    reach = reachSeconds(0.54 * k, 0.98)
    touch = s.clock + (0.34 if approach > 0 else reach - 0.14)
    turnAt = touch + 0.16
    turnDur = max(0.75, div(abs(endA - startA), 1.05 * pace))
    def eval(dt, *_):
        if dt <= 0:
            return startA
        if dt >= turnDur:
            return endA
        u = dt / turnDur
        e = u * u * u * (10 + u * (6 * u - 15))
        return startA + (endA - startA) * e
    op = Obj(kind="custom", item=item, set=lambda v=undefined, *_: control.userData.api.setHandle(v), slot=None,
        handle=None, plan=Obj({"duration": turnDur, "from": startA, "to": endA}), eval=eval)
    done = s.drive(op, turnAt)

    # Pinch the fluted dial rim; handleFrame follows the ring rotation smoothly as `setHandle` turns it.
    dialFrame = handleFrame(control, h.index)
    grip = pinchOn(figure, dialFrame, 0.018, Obj(kind="knob", follow=0.45))
    s.touch(sideIdx, merge(grip, Obj({"from": touch, "to": done + 0.16, "reach": reach, "retreat": 0.85,
        "clear": 0.05})))
    s.standUntil(done + 0.95)

    s.look(0, atObj(0, 0.03, 0).toArray())
    s.look(done + 0.35, None)
    if depart > 0:
        away = stanceObj(standX, standZ + 0.14, 0, 1)
        s.steps([away], div(max(1.95, planTurnDuration(pi) * 1.15), pace), Obj(count=4, ramp=0.45))
        s.walk([[away.x, away.z], wayObj(standX, standZ + 0.14 + depart)], Obj(startYaw=away.yaw, endYaw=away.yaw,
            pace=1.05 * pace))
    s.mark(Obj({"touch": touch, "turn": turnAt, "done": done, "from": startA, "to": endA}))
    return s.plan()

