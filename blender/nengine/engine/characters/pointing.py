# SPDX-License-Identifier: MIT
# Translated from src/characters/pointing.js. Do not edit.
"""NEngine Clicking & Pointing Choreography Controller

Drives pointing, clicking, scrolling, and physical control actuation across the media and
device catalogs with articulated hands (and clean mitt degradation):
- Mouse (`planMouseUse` / `poseMouse` / `applyMouse`): contoured wheel mouse and vintage
  two-button block mouse — arched palm grip (`mouseGrip`) clearing the desk at all heights,
  Fitts-law curved pointer moves, left/right clicks, double-click, click-and-drag, and
  index scroll-wheel motion (`mouseScroll` + `setWheel` + optional screen scroll sync).
- Trackpad (`planTrackpad` / `poseTrackpad` / `applyTrackpad`): standalone glass trackpad
  and laptop pad — smooth 20-60 mm index glides, crisp taps (`pressPad`), and scroll swipes.
- Physical controls, remotes & touchscreens (`planPressControl` / `posePressControl` /
  `applyPressControl`): wall switches/buttons/bell-pull/thermostat (`createWallControl`),
  infrared remote control (`createRemoteControl`), and touchscreens (`createDisplay` /
  `createHandheld` / `createLaptop`), with gaze leading the hand and object state driven
  strictly from fingertip contact depth.
"""
import math
from ..js import (Map, Obj, RangeError, at, default, div, fields, freeze_data, get, includes, irange, iround, length,
    nil, set_item, text, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, hash01, lerp
from ..library.anchors import anchorsOf
from .figures import HAND_PRESETS
from .hand_poses import HAND_POSES
from .hand_grasp import fitGrasp, placeGrasp
from .hand_motion import createFingerPress, createGripDrift, planHandTransition
from .hand_model import createHandShapeBuffer
from .activity_kit import (PI, RAD, ACTIVITY_HAND_POSES, minJerk, minJerkWindow, smoothBell, isArticulated,
    cloneBasePose, setPropHeld, deskElbowFloor, setHandPos, setHandQuat, worldToStage, createStageFrame,
    anchorStageFrame, nodeStageFrame, alignPropAnchor, handQuatFromAxes, handQuatFromDorsalAndFingers, applyGazeToward,
    applyReachLean, applyDeskBreath, applyStandingSway, figureBasis)

# Pre-allocated scratch variables (zero per-call heap allocations in hot loops).
_fwd = T.Vector3()
_right = T.Vector3()
_up = T.Vector3(0, 1, 0)
_hX = T.Vector3()
_hY = T.Vector3()
_hZ = T.Vector3()
_pX = T.Vector3()
_pY = T.Vector3()
_pZ = T.Vector3()
_vA = T.Vector3()
_vB = T.Vector3()
_vC = T.Vector3()
_vHandPos = T.Vector3()
_vRestPos = T.Vector3()
_vHoverPos = T.Vector3()
_vPressPos = T.Vector3()
_vGaze = T.Vector3()
_vRemotePos = T.Vector3()
_qHand = T.Quaternion()
_qRest = T.Quaternion()
_qRemote = T.Quaternion()
_qBlend = T.Quaternion()
_mBasis = T.Matrix4()
_frameA = createStageFrame()
_frameB = createStageFrame()
_breathDesk = Obj(rateHz=0.19, wristLock=True)
_breathFree = Obj(rateHz=0.19, wristLock=False)
_swayOpts = Obj(amp=0.45)
_gazeOpts = Obj(weight=0.85, maxYaw=0.42, maxPitch=0.36, thoraxShare=0.15)
_placeOpts = Obj(hand=0)
_defaultPadUV = freeze_data([0.50, 0.50])

def padStartUV(ev):
    return None if ev.kind == "tap" else ev["from"]

def padEndUV(ev):
    return None if ev.kind == "tap" else ev.to

def touchScreenPt(sf, sw, sh, u, v, dist, outV):
    return outV.copy(sf.origin).addScaledVector(sf.x, (u - 0.5) * sw).addScaledVector(sf.y,
        (v - 0.5) * sh).addScaledVector(sf.z, dist)

# Fitts-law movement time in seconds for travel `dist` (m) to target width `width` (m).
def fittsDuration(dist, width=undefined, minDur=0.34):
    if width is undefined:
        width = 0.014
    id = math.log2(max(0, dist) / max(0.004, width) + 1)
    return max(minDur, 0.14 + id / 4.2)

# ── 1. Mouse Controller ──────────────────────────────────────────────────────
def planMouseUse(opts=undefined, *_):
    """Plans a deterministic mouse-use timeline (`move`, `click`, `right_click`, `double_click`,
    `drag`, `scroll`) on a catalog `createMouse` prop (`contour_mouse_2012` or `block_mouse_1985`).
    """
    mouse, hand, screen, actions, seed = fields(opts, mouse=undefined, hand=0, screen=None, actions=None, seed="mouse")
    if not mouse:
        raise RangeError("planMouseUse: mouse is required")
    if hand != 0 and hand != 1:
        raise RangeError("planMouseUse: hand must be 0 or 1")
    info = mouse.userData.info or Obj()
    btnTravel = default(get(info.button, "travel"), 0.0008)
    hasWheel = not (not nil(info.variant) and includes(info.variant,
        "block")) and not nil(mouse.getObjectByName(f"{text(mouse.name)}.wheel"))

    # Record initial local position & orientation so seek parity is bit-exact.
    restLocalPos = mouse.position.clone()
    restLocalQuat = mouse.quaternion.clone()

    # Primary click uses index (1), secondary uses middle (2) for right hand (swapped for left).
    leftBtnDigit = 1 if hand == 0 else 2
    rightBtnDigit = 2 if hand == 0 else 1
    pressLeft = createFingerPress(ACTIVITY_HAND_POSES.mouseGrip, leftBtnDigit, Obj(travel=0.0042, down=0.34, hold=0.28,
        enslave=0.35))
    pressRight = createFingerPress(ACTIVITY_HAND_POSES.mouseGrip, rightBtnDigit, Obj(travel=0.0042, down=0.34,
        hold=0.28, enslave=0.35))
    pressScroll = createFingerPress(ACTIVITY_HAND_POSES.mouseScroll, 1, Obj(travel=0.0055, down=0.38, hold=0.16,
        enslave=0.22))
    minClickDur = max(pressLeft.minimum("everyday"), pressRight.minimum("everyday")) * 1.25
    clickDur = max(0.24, minClickDur)
    toScroll = planHandTransition(ACTIVITY_HAND_POSES.mouseGrip, ACTIVITY_HAND_POSES.mouseScroll, Obj(duration=0.36,
        tier="everyday"))
    fromScroll = planHandTransition(ACTIVITY_HAND_POSES.mouseScroll, ACTIVITY_HAND_POSES.mouseGrip, Obj(duration=0.36,
        tier="everyday"))

    specs = actions or [Obj(kind="move", to=[0.032, -0.024]), Obj(kind="click"), Obj(kind="move", to=[-0.026, -0.012]),
        Obj(kind="double_click"), Obj(kind="drag", to=[0.028, 0.020]), *([Obj(kind="scroll", cycles=3,
        angle=4.2)] if hasWheel else []), Obj(kind="move", to=[-0.010, -0.018]), Obj(kind="right_click"),
        Obj(kind="move", to=[0, 0])]

    timeline = []
    curX = 0
    curZ = 0
    clock = 0.35

    for i in range(len(specs)):
        a = specs[i]
        if a.kind == "move":
            tx = clamp(default(get(a.to, 0), 0), -0.09, 0.09)
            tz = clamp(default(get(a.to, 1), 0), -0.07, 0.07)
            dist = math.hypot(tx - curX, tz - curZ)
            dur = fittsDuration(dist, default(a.targetWidth, 0.014), 0.36) if nil(a.duration) else a.duration
            bow = (hash01(f"{seed}.mb", i) - 0.5) * min(0.012, dist * 0.28)
            timeline.append(Obj({"kind": "move", "from": [curX, curZ], "to": [tx, tz], "bow": bow, "tStart": clock,
                "tEnd": clock + dur, "duration": dur}))
            curX = tx
            curZ = tz
            clock += dur + 0.14
        elif a.kind == "click" or a.kind == "right_click":
            dur = max(clickDur, default(a.duration, clickDur))
            timeline.append(Obj(kind=a.kind, button=1 if a.kind == "right_click" else 0, pos=[curX, curZ], tStart=clock,
                tEnd=clock + dur, duration=dur))
            clock += dur + 0.18
        elif a.kind == "double_click":
            gap = 0.04
            d1 = max(clickDur, 0.24)
            timeline.append(Obj(kind="double_click", pos=[curX, curZ], tStart=clock, tMid1=clock + d1,
                tStart2=clock + d1 + gap, tEnd=clock + 2 * d1 + gap, clickDur=d1, duration=2 * d1 + gap))
            clock += 2 * d1 + gap + 0.22
        elif a.kind == "drag":
            tx = clamp(default(get(a.to, 0), 0), -0.09, 0.09)
            tz = clamp(default(get(a.to, 1), 0), -0.07, 0.07)
            dist = math.hypot(tx - curX, tz - curZ)
            tDown = max(0.14, clickDur * 0.48)
            tGlide = fittsDuration(dist, default(a.targetWidth, 0.016), 0.52) if nil(a.duration) else a.duration
            tUp = max(0.14, clickDur * 0.48)
            bow = (hash01(f"{seed}.db", i) - 0.5) * min(0.010, dist * 0.2)
            timeline.append(Obj({"kind": "drag", "from": [curX, curZ], "to": [tx, tz], "bow": bow, "tStart": clock,
                "tPressEnd": clock + tDown, "tGlideEnd": clock + tDown + tGlide, "tEnd": clock + tDown + tGlide + tUp,
                "duration": tDown + tGlide + tUp}))
            curX = tx
            curZ = tz
            clock += tDown + tGlide + tUp + 0.20
        elif a.kind == "scroll":
            cycles = max(1, iround(default(a.cycles, 3)))
            cycleDur = max(0.38, pressScroll.minimum("everyday") * 1.45)
            anglePerCycle = default(a.angle, cycles * 1.4) / cycles
            tIn = toScroll.duration
            tRoll = cycles * cycleDur
            tOut = fromScroll.duration
            timeline.append(Obj(kind="scroll", pos=[curX, curZ], cycles=cycles, cycleDur=cycleDur,
                anglePerCycle=anglePerCycle, scrollPerCycle=default(a.scrollPerCycle, 0.026), tStart=clock,
                tRollStart=clock + tIn, tRollEnd=clock + tIn + tRoll, tEnd=clock + tIn + tRoll + tOut,
                duration=tIn + tRoll + tOut))
            clock += tIn + tRoll + tOut + 0.18

    return Obj(mouse=mouse, hand=hand, screen=screen, hasWheel=hasWheel, btnTravel=btnTravel, restLocalPos=restLocalPos,
        restLocalQuat=restLocalQuat, pressLeft=pressLeft, pressRight=pressRight, pressScroll=pressScroll,
        toScroll=toScroll, fromScroll=fromScroll, drift=createGripDrift(ACTIVITY_HAND_POSES.mouseGrip,
        Obj(amplitude=0.45, period=3.8, seed=83)), shapeBuf=createHandShapeBuffer(), timeline=timeline,
        duration=clock + 0.25, seed=seed)

def poseMouse(figure, base, opts=undefined, *_):
    """Evaluates a frame-pure mouse-use pose at time `t` (seconds) along `plan`."""
    plan, t, deskTopY, drive, gazeWeight, out = fields(opts, plan=undefined, t=0, deskTopY=None, drive=True,
        gazeWeight=0.85, out=None)
    if not plan:
        raise RangeError("poseMouse: plan from planMouseUse is required")
    pose = cloneBasePose(base, out)
    stage = figure.root.parent
    s = figure.dims.scale
    tc = clamp(t, 0, plan.duration)
    hand = plan.hand
    api = plan.mouse.userData.api or Obj()
    floor = deskElbowFloor(deskTopY, s)

    applyDeskBreath(figure, pose, tc, _breathDesk)

    # Evaluate cumulative mouse displacement `[dx, dz]` (in mouse rest local XZ), button depths,
    # wheel angle, and articulated finger shape purely from `tc`.
    dx = 0
    dz = 0
    leftDepth = 0
    rightDepth = 0
    wheelAngle = 0
    screenScroll = 0
    activeKind = "rest"
    shapeAssigned = False

    list_ = plan.timeline
    for i in range(len(list_)):
        ev = list_[i]
        if tc >= ev.tEnd:
            if ev.kind == "move" or ev.kind == "drag":
                dx = ev.to[0]
                dz = ev.to[1]
            elif ev.kind == "scroll":
                wheelAngle += ev.cycles * ev.anglePerCycle
                screenScroll += ev.cycles * ev.scrollPerCycle
            continue
        if tc < ev.tStart:
            break

        activeKind = ev.kind
        if ev.kind == "move":
            u = clamp((tc - ev.tStart) / max(1e-9, ev.duration), 0, 1)
            k = minJerk(u)
            ex = ev.to[0] - ev["from"][0]
            ez = ev.to[1] - ev["from"][1]
            len_ = got if truthy(got := math.hypot(ex, ez)) else 1
            b = smoothBell(u) * ev.bow
            dx = lerp(ev["from"][0], ev.to[0], k) - ez / len_ * b
            dz = lerp(ev["from"][1], ev.to[1], k) + ex / len_ * b
        elif ev.kind == "click" or ev.kind == "right_click":
            dx = ev.pos[0]
            dz = ev.pos[1]
            u = clamp((tc - ev.tStart) / max(1e-9, ev.duration), 0, 1)
            press = plan.pressLeft if ev.button == 0 else plan.pressRight
            d = press.depth(u)
            if ev.button == 0:
                leftDepth = d
            else:
                rightDepth = d
            if isArticulated(figure):
                press.sample(u, plan.shapeBuf)
                shapeAssigned = True
        elif ev.kind == "double_click":
            dx = ev.pos[0]
            dz = ev.pos[1]
            u = -1
            if tc <= ev.tMid1:
                u = clamp(div(tc - ev.tStart, ev.clickDur), 0, 1)
            elif tc >= ev.tStart2:
                u = clamp(div(tc - ev.tStart2, ev.clickDur), 0, 1)
            if u >= 0:
                leftDepth = plan.pressLeft.depth(u)
                if isArticulated(figure):
                    plan.pressLeft.sample(u, plan.shapeBuf)
                    shapeAssigned = True
        elif ev.kind == "drag":
            if tc < ev.tPressEnd:
                dx = ev["from"][0]
                dz = ev["from"][1]
                u = clamp((tc - ev.tStart) / max(1e-9, ev.tPressEnd - ev.tStart), 0, 1) * 0.42
                leftDepth = plan.pressLeft.depth(u)
                if isArticulated(figure):
                    plan.pressLeft.sample(u, plan.shapeBuf)
                    shapeAssigned = True
            elif tc <= ev.tGlideEnd:
                u = clamp((tc - ev.tPressEnd) / max(1e-9, ev.tGlideEnd - ev.tPressEnd), 0, 1)
                k = minJerk(u)
                ex = ev.to[0] - ev["from"][0]
                ez = ev.to[1] - ev["from"][1]
                len_ = got_2 if truthy(got_2 := math.hypot(ex, ez)) else 1
                b = smoothBell(u) * ev.bow
                dx = lerp(ev["from"][0], ev.to[0], k) - ez / len_ * b
                dz = lerp(ev["from"][1], ev.to[1], k) + ex / len_ * b
                leftDepth = 1
                if isArticulated(figure):
                    plan.pressLeft.sample(0.48, plan.shapeBuf)
                    shapeAssigned = True
            else:
                dx = ev.to[0]
                dz = ev.to[1]
                u = lerp(0.58, 1.0, clamp((tc - ev.tGlideEnd) / max(1e-9, ev.tEnd - ev.tGlideEnd), 0, 1))
                leftDepth = plan.pressLeft.depth(u)
                if isArticulated(figure):
                    plan.pressLeft.sample(u, plan.shapeBuf)
                    shapeAssigned = True
        elif ev.kind == "scroll":
            dx = ev.pos[0]
            dz = ev.pos[1]
            if tc < ev.tRollStart:
                u = clamp((tc - ev.tStart) / max(1e-9, ev.tRollStart - ev.tStart), 0, 1)
                if isArticulated(figure):
                    plan.toScroll.sample(u * plan.toScroll.duration, plan.shapeBuf)
                    shapeAssigned = True
            elif tc <= ev.tRollEnd:
                elapsed = tc - ev.tRollStart
                cIdx = min(ev.cycles - 1, math.floor(div(elapsed, ev.cycleDur)))
                cu = clamp(div(elapsed - cIdx * ev.cycleDur, ev.cycleDur), 0, 1)
                # Wheel rotates strictly during the downward finger-roll stroke (first 55% of cycle).
                rollProg = minJerk(clamp(cu / 0.55, 0, 1))
                wheelAngle += (cIdx + rollProg) * ev.anglePerCycle
                screenScroll += (cIdx + rollProg) * ev.scrollPerCycle
                if isArticulated(figure):
                    plan.pressScroll.sample(cu, plan.shapeBuf)
                    shapeAssigned = True
            else:
                wheelAngle += ev.cycles * ev.anglePerCycle
                screenScroll += ev.cycles * ev.scrollPerCycle
                u = clamp((tc - ev.tRollEnd) / max(1e-9, ev.tEnd - ev.tRollEnd), 0, 1)
                if isArticulated(figure):
                    plan.fromScroll.sample(u * plan.fromScroll.duration, plan.shapeBuf)
                    shapeAssigned = True
        break

    # Apply deterministic mouse prop transform in parent local space (preserves desk yaw!).
    if drive:
        _vA.set(dx, 0, dz).applyQuaternion(plan.restLocalQuat)
        plan.mouse.position.copy(plan.restLocalPos).add(_vA)
        plan.mouse.quaternion.copy(plan.restLocalQuat)
        plan.mouse.updateMatrix()
        plan.mouse.updateWorldMatrix(False, True)
        if callable(get(api, "pressButton")):
            api.pressButton(0, leftDepth * plan.btnTravel)
            api.pressButton(1, rightDepth * plan.btnTravel)
        if callable(get(api, "setWheel")):
            api.setWheel(wheelAngle)
        if plan.screen and callable(get(get(plan.screen.userData, "api"), "setScroll")):
            plan.screen.userData.api.setScroll(screenScroll)

    # Place arched palm directly over the mouse's `palm` anchor with zero desk clipping across heights.
    palmNode = get(plan.mouse.userData.anchors, "palm") or plan.mouse
    nodeStageFrame(palmNode, stage, _frameA)
    # Mouse nose is `-Z`, hump normal is `+Y`. Subtle lift ensures all fingertips stay > 1.5 mm above desk at 1.89 m.
    _vHandPos.copy(_frameA.origin).addScaledVector(_frameA.y, 0.002 * s)
    _hZ.copy(_frameA.z).negate().normalize()
    handQuatFromDorsalAndFingers(_frameA.y, _hZ, _qHand)

    hState = pose.hands[hand]
    setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z)
    setHandQuat(hState, _qHand, 1)
    hState.floor = floor
    hState.swivel = -0.50
    if isArticulated(figure):
        if not shapeAssigned:
            plan.drift.sample(tc, plan.shapeBuf)
        hState.shape = plan.shapeBuf
    else:
        hState.shape = HAND_PRESETS.rest_flat

    # Gaze stays on the monitor/screen (never staring down at the mouse).
    if plan.screen and get(anchorsOf(plan.screen), "screen"):
        anchorStageFrame(anchorsOf(plan.screen).screen, stage, _frameB)
        _vGaze.copy(_frameB.origin).addScaledVector(_frameB.x, dx * 0.6).addScaledVector(_frameB.y, -dz * 0.6)
    else:
        figureBasis(pose, _fwd, _right)
        _vGaze.set(pose.root.x + _fwd.x * 0.65 * s, (pose.root.y if truthy(pose.root.y) else 0) + (pose.hips.dy or 0)
            + 0.56 * s, pose.root.z + _fwd.z * 0.65 * s)
    pose.spine.pitch = (pose.spine.pitch or 0) + 0.06
    applyReachLean(figure, pose, hand, _vHandPos, 1, 0.18)
    _gazeOpts.weight = gazeWeight
    _gazeOpts.maxYaw = 0.42
    _gazeOpts.maxPitch = 0.36
    _gazeOpts.thoraxShare = 0.15
    applyGazeToward(figure, pose, _vGaze, _gazeOpts)

    pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="mouse", action=activeKind, dx=0, dz=0,
        leftDepth=0, rightDepth=0, wheelAngle=0))
    pose.activity.kind = "mouse"
    pose.activity.action = activeKind
    pose.activity.dx = dx
    pose.activity.dz = dz
    pose.activity.leftDepth = leftDepth
    pose.activity.rightDepth = rightDepth
    pose.activity.wheelAngle = wheelAngle
    return pose

def applyMouse(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseMouse(figure, base, opts))

# ── 2. Trackpad Controller (standalone & laptop) ─────────────────────────────
def planTrackpad(opts=undefined, *_):
    """Plans a deterministic sequence of trackpad glides, taps, and scroll swipes on a catalog
    `createTrackpad` or `createLaptop` prop.
    """
    trackpad, hand, screen, actions, seed = fields(opts, trackpad=undefined, hand=0, screen=None, actions=None,
        seed="trackpad")
    if not trackpad:
        raise RangeError("planTrackpad: trackpad is required")
    if hand != 0 and hand != 1:
        raise RangeError("planTrackpad: hand must be 0 or 1")
    api = trackpad.userData.api or Obj()
    if not callable(get(api, "padPoint")):
        raise RangeError("planTrackpad: trackpad must expose padPoint(u, v) (createTrackpad or createLaptop)")
    info = trackpad.userData.info or Obj()
    padW = default(get(info.pad, "width"), 0.13)
    padD = default(get(info.pad, "depth"), 0.08)
    travel = default(get(info.pad, "travel"), 0.0003)
    targetScreen = screen or (trackpad if get(anchorsOf(trackpad), "screen") else None)

    specs = actions or [Obj({"kind": "move", "from": [0.32, 0.44], "to": [0.68, 0.58]}), Obj(kind="tap", u=0.68,
        v=0.58), Obj({"kind": "swipe", "from": [0.50, 0.30], "to": [0.50, 0.72]}), Obj({"kind": "move", "from": [0.50,
        0.62], "to": [0.38, 0.48]}), Obj(kind="tap", u=0.38, v=0.48)]

    timeline = []
    clock = 0.40
    for i in range(len(specs)):
        a = specs[i]
        if a.kind == "move":
            from_ = a["from"] or [0.45, 0.45]
            to = a.to if truthy(a.to) else [0.60, 0.55]
            dist = math.hypot((to[0] - from_[0]) * padW, (to[1] - from_[1]) * padD)
            dur = fittsDuration(dist, 0.012, 0.42) if nil(a.duration) else a.duration
            timeline.append(Obj({"kind": "move", "from": from_, "to": to, "tStart": clock, "tTouch": clock + 0.14,
                "tLift": clock + 0.14 + dur, "tEnd": clock + 0.28 + dur}))
            clock += 0.28 + dur + 0.24
        elif a.kind == "swipe":
            from_ = a["from"] or [0.50, 0.30]
            to = a.to if truthy(a.to) else [0.50, 0.72]
            dur = default(a.duration, 0.52)
            timeline.append(Obj({"kind": "swipe", "from": from_, "to": to, "scrollDist": default(a.scrollDist, 0.036),
                "tStart": clock, "tTouch": clock + 0.16, "tLift": clock + 0.16 + dur, "tEnd": clock + 0.32 + dur}))
            clock += 0.32 + dur + 0.28
        else:
            dwell = default(a.dwell, 0.10)  # ~100 ms tap dwell
            dip = 0.16
            timeline.append(Obj(kind="tap", u=default(a.u, 0.5), v=default(a.v, 0.5), tStart=clock, tTouch=clock + dip,
                tLift=clock + dip + dwell, tEnd=clock + 2 * dip + dwell))
            clock += 2 * dip + dwell + 0.28 + 0.12 * hash01(f"{seed}.tp", i)

    return Obj(trackpad=trackpad, hand=hand, screen=targetScreen, padW=padW, padD=padD, travel=travel,
        timeline=timeline, duration=clock + 0.30, seed=seed)

def poseTrackpad(figure, base, opts=undefined, *_):
    """Evaluates a frame-pure trackpad pose at time `t` (seconds) along `plan`."""
    plan, t, deskTopY, drive, gazeWeight, out = fields(opts, plan=undefined, t=0, deskTopY=None, drive=True,
        gazeWeight=0.85, out=None)
    if not plan:
        raise RangeError("poseTrackpad: plan from planTrackpad is required")
    pose = cloneBasePose(base, out)
    stage = figure.root.parent
    s = figure.dims.scale
    tc = clamp(t, 0, plan.duration)
    hand = plan.hand
    api = plan.trackpad.userData.api or Obj()
    sideSign = 1 if hand == 0 else -1

    applyDeskBreath(figure, pose, tc, _breathDesk)

    hoverH = 0.018
    contactH = 0.0006
    curU = 0.50
    curV = 0.50
    lift = hoverH
    pressDepth = 0
    scrollTotal = 0
    phase = "hover"

    list_ = plan.timeline
    handled = False
    for i in range(len(list_)):
        ev = list_[i]
        if tc >= ev.tEnd:
            if ev.kind == "swipe":
                scrollTotal += ev.scrollDist
            continue
        if tc < ev.tStart:
            prev = at(list_, i - 1) if i > 0 else None
            fp = padEndUV(prev) if prev else _defaultPadUV
            fx = at(fp, 0) if truthy(fp) else prev.u
            fy = at(fp, 1) if truthy(fp) else prev.v
            tp = padStartUV(ev)
            tx = at(tp, 0) if truthy(tp) else ev.u
            ty = at(tp, 1) if truthy(tp) else ev.v
            t0 = prev.tEnd if prev else 0
            u = clamp((tc - t0) / max(1e-6, ev.tStart - t0), 0, 1)
            k = minJerk(u)
            curU = lerp(fx, tx, k)
            curV = lerp(fy, ty, k)
            lift = hoverH + smoothBell(u) * 0.008
            phase = "travel"
            handled = True
            break
        touchW = minJerkWindow(tc, ev.tStart, ev.tTouch, ev.tLift, ev.tEnd)
        lift = lerp(hoverH, contactH, touchW)
        if ev.kind == "tap":
            curU = ev.u
            curV = ev.v
            pressDepth = touchW
            phase = "tap_contact" if touchW > 0.7 else "tap"
        else:
            slideU = minJerk(clamp((tc - ev.tTouch) / max(1e-6, ev.tLift - ev.tTouch), 0, 1))
            curU = lerp(ev["from"][0], ev.to[0], slideU)
            curV = lerp(ev["from"][1], ev.to[1], slideU)
            if ev.kind == "swipe":
                scrollTotal += ev.scrollDist * slideU
            phase = ("swipe_contact" if ev.kind == "swipe" else "move_contact") if touchW > 0.7 else ev.kind
        handled = True
        break
    if not handled and len(list_) > 0:
        last = list_[len(list_) - 1]
        lp = padEndUV(last)
        curU = at(lp, 0) if truthy(lp) else last.u
        curV = at(lp, 1) if truthy(lp) else last.v
        lift = hoverH

    if drive:
        if callable(get(api, "pressPad")):
            api.pressPad(pressDepth * plan.travel)
        if plan.screen and callable(get(get(plan.screen.userData, "api"), "setScroll")):
            plan.screen.userData.api.setScroll(scrollTotal)

    # Read live surface point & pad normal directly from `padPoint` and pad plate node.
    padNode = get(plan.trackpad.userData.anchors, "plate") or get(plan.trackpad.userData.anchors,
        "pointer") or plan.trackpad
    nodeStageFrame(padNode, stage, _frameA)
    api.padPoint(curU, curV, _vHandPos)
    worldToStage(stage, _vHandPos, _vHandPos)
    _vHandPos.addScaledVector(_frameA.y, lift)

    # Pitch pointing hand ~30 deg above pad so ONLY the index fingertip meets the glass cleanly.
    _hZ.copy(_frameA.z).multiplyScalar(-0.78).addScaledVector(_frameA.x, -sideSign * 0.34).addScaledVector(_frameA.y,
        -0.52).normalize()
    _hY.copy(_frameA.y).addScaledVector(_hZ, -_frameA.y.dot(_hZ)).normalize()
    _hX.crossVectors(_hY, _hZ).normalize()
    handQuatFromAxes(_hX, _hY, _hZ, _qHand)

    hState = pose.hands[hand]
    setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z)
    setHandQuat(hState, _qHand, 1)
    # Keep the sleeve above the worktop while the fingertip follows the pad.
    hState.floor = None if nil(deskTopY) else deskTopY + 0.034 * s
    hState.swivel = -0.46
    hState.shape = ACTIVITY_HAND_POSES.tabletPoint if isArticulated(figure) else HAND_PRESETS.writing_pinch

    # Gaze stays on laptop / desk screen.
    if plan.screen and get(anchorsOf(plan.screen), "screen"):
        anchorStageFrame(anchorsOf(plan.screen).screen, stage, _frameB)
        _vGaze.copy(_frameB.origin)
    else:
        figureBasis(pose, _fwd, _right)
        _vGaze.set(pose.root.x + _fwd.x * 0.62 * s, (pose.root.y if truthy(pose.root.y) else 0) + (pose.hips.dy or 0)
            + 0.54 * s, pose.root.z + _fwd.z * 0.62 * s)
    pose.spine.pitch = (pose.spine.pitch or 0) + 0.08
    applyReachLean(figure, pose, hand, _vHandPos, 1, 0.22)
    _gazeOpts.weight = gazeWeight
    _gazeOpts.maxYaw = 0.42
    _gazeOpts.maxPitch = 0.44
    _gazeOpts.thoraxShare = 0.15
    applyGazeToward(figure, pose, _vGaze, _gazeOpts)

    pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="trackpad", phase=phase, u=curU, v=curV,
        lift=lift, pressDepth=pressDepth, scroll=scrollTotal))
    pose.activity.kind = "trackpad"
    pose.activity.phase = phase
    pose.activity.u = curU
    pose.activity.v = curV
    pose.activity.lift = lift
    pose.activity.pressDepth = pressDepth
    pose.activity.scroll = scrollTotal
    return pose

def applyTrackpad(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(poseTrackpad(figure, base, opts))

# ── 3. Physical Button, Wall Control, Remote & Touchscreen Controller ────────
def detectControlKind(target):
    anchors = get(get(target, "userData"), "anchors") or Obj()
    contract = anchorsOf(target) or Obj()
    info = get(get(target, "userData"), "info") or Obj()
    if anchors.beam and contract.keyPlane:
        return "remote"
    if get(info.operation, "type") == "control" and isinstance(contract.handle, list):
        return "wall"
    if contract.screen:
        return "touchscreen"
    raise RangeError("planPressControl: target must be a wall control, remote control, or touchscreen")

def planPressControl(opts=undefined, *_):
    """Plans a deterministic control interaction on a wall switch/button/bell-pull/thermostat
    (`createWallControl`), an infrared remote (`createRemoteControl`), or a touchscreen
    (`createDisplay`, `createHandheld`, `createLaptop`).
    """
    target, hand, partIndex, screen, standing, keys, points, dwell, seed = fields(opts, target=undefined, hand=0,
        partIndex=0, screen=None, standing=False, keys=None, points=None, dwell=0.28, seed="press")
    if not target:
        raise RangeError("planPressControl: target is required")
    if hand != 0 and hand != 1:
        raise RangeError("planPressControl: hand must be 0 or 1")
    kind = detectControlKind(target)
    info = target.userData.info or Obj()
    contract = anchorsOf(target) or Obj()

    if kind == "remote":
        api = target.userData.api or Obj()
        travel = default(get(info.keyboard, "travel"), 0.0012)
        pressThumb = createFingerPress(ACTIVITY_HAND_POSES.remoteHold, 0, Obj(travel=0.0045, down=0.34, hold=0.28,
            enslave=0.20))
        minDur = pressThumb.minimum("everyday") * 1.25
        keySpecs = keys or [[0, 0], [2, 1], [3, 2], [4, 0]]
        taps_2 = []
        clock_2 = 0.55
        for i in range(len(keySpecs)):
            spec = keySpecs[i]
            row = 2
            col = 1
            if isinstance(spec, list):
                row = spec[0]
                col = spec[1]
            elif isinstance(spec, str) and callable(get(api, "keyOf")):
                rc = api.keyOf(spec)
                row = rc[0]
                col = rc[1]
            dur = max(0.28, minDur)
            taps_2.append(Obj(index=i, row=row, col=col, tStart=clock_2, tEnd=clock_2 + dur, duration=dur))
            clock_2 += dur + 0.42 + 0.16 * hash01(f"{seed}.rm", i)
        return Obj(target=target, kind=kind, hand=hand, screen=screen, standing=standing, travel=travel,
            pressThumb=pressThumb, drift=createGripDrift(ACTIVITY_HAND_POSES.remoteHold, Obj(amplitude=0.65, period=3.7,
            seed=91)), shapeBuf=createHandShapeBuffer(), taps=taps_2, duration=clock_2 + 0.35, seed=seed)

    if kind == "wall":
        parts = info.operation.parts
        idx = clamp(partIndex, 0, length(parts) - 1)
        part = parts[idx]
        handleAnchor = contract.handle[part.index]
        motion = handleAnchor.motion or "push"  # 'push' | 'pull' | 'turn'
        isPush = motion == "push"

        # Comfortable everyday timing: gaze leads -> reach (0.95 s) -> actuate -> dwell -> release -> return (0.95 s).
        tReachEnd_2 = 0.95
        tActDur = 0.65 if motion == "pull" else 0.55 if motion == "turn" else 0.24
        tActEnd = tReachEnd_2 + tActDur
        tDwellEnd = tActEnd + max(0.22, dwell)
        tRelDur = 0.55 if motion == "pull" else 0.35 if motion == "turn" else 0.22
        tRelEnd = tDwellEnd + tRelDur
        tEnd_2 = tRelEnd + 0.95

        toPoint_2 = planHandTransition(HAND_POSES.relaxed, ACTIVITY_HAND_POSES.tabletPoint, Obj(duration=tReachEnd_2,
            tier="everyday"))
        fromPoint_2 = planHandTransition(ACTIVITY_HAND_POSES.tabletPoint, HAND_POSES.relaxed, Obj(duration=0.95,
            tier="everyday"))
        graspCache = Map()

        return Obj(target=target, kind=kind, hand=hand, standing=standing, part=part, handleAnchor=handleAnchor,
            motion=motion, isPush=isPush, tReachEnd=tReachEnd_2, tActEnd=tActEnd, tDwellEnd=tDwellEnd, tRelEnd=tRelEnd,
            tEnd=tEnd_2, toPoint=toPoint_2, fromPoint=fromPoint_2, graspCache=graspCache,
            shapeBuf=createHandShapeBuffer(), duration=tEnd_2, seed=seed)

    # Touchscreen pointing & tapping (`createDisplay`, `createHandheld`, `createLaptop`).
    screenAnchor = contract.screen
    pts = points or [[0.42, 0.56], [0.58, 0.44]]
    tReachEnd = 0.90
    toPoint = planHandTransition(HAND_POSES.relaxed, ACTIVITY_HAND_POSES.tabletPoint, Obj(duration=tReachEnd,
        tier="everyday"))
    fromPoint = planHandTransition(ACTIVITY_HAND_POSES.tabletPoint, HAND_POSES.relaxed, Obj(duration=0.90,
        tier="everyday"))
    taps = []
    clock = tReachEnd
    for i in range(len(pts)):
        dip = 0.18
        hold = max(0.10, dwell * 0.45)
        taps.append(Obj(index=i, u=pts[i][0], v=pts[i][1], tStart=clock, tTouch=clock + dip, tLift=clock + dip + hold,
            tEnd=clock + 2 * dip + hold))
        clock += 2 * dip + hold + (0.48 if i + 1 < len(pts) else 0.10)
    tReturnStart = clock
    tEnd = tReturnStart + 0.90

    return Obj(target=target, kind=kind, hand=hand, standing=standing, screenAnchor=screenAnchor, tReachEnd=tReachEnd,
        tReturnStart=tReturnStart, toPoint=toPoint, fromPoint=fromPoint, taps=taps, shapeBuf=createHandShapeBuffer(),
        duration=tEnd, seed=seed)

def getControlGrasp(plan, figure):
    entry = plan.graspCache.get(figure)
    if not entry:
        fit = fitGrasp(plan.handleAnchor, Obj(figure=figure))
        toGrasp = planHandTransition(HAND_POSES.relaxed, fit.shape, Obj(duration=plan.tReachEnd, tier="everyday",
            figure=figure))
        fromGrasp = planHandTransition(fit.shape, HAND_POSES.relaxed, Obj(duration=0.95, tier="everyday",
            figure=figure))
        entry = Obj(fit=fit, toGrasp=toGrasp, fromGrasp=fromGrasp)
        plan.graspCache.set(figure, entry)
    return entry

def posePressControl(figure, base, opts=undefined, *_):
    """Evaluates a frame-pure physical-button, wall-control, remote, or touchscreen pose at `t` (s)."""
    plan, t, deskTopY, drive, gazeWeight, out = fields(opts, plan=undefined, t=0, deskTopY=None, drive=True,
        gazeWeight=0.9, out=None)
    if not plan:
        raise RangeError("posePressControl: plan from planPressControl is required")
    pose = cloneBasePose(base, out)
    stage = figure.root.parent
    s = figure.dims.scale
    tc = clamp(t, 0, plan.duration)
    hand = plan.hand
    sideSign = 1 if hand == 0 else -1
    api = plan.target.userData.api or Obj()

    if plan.standing:
        applyStandingSway(figure, pose, tc, _swayOpts)
    applyDeskBreath(figure, pose, tc, _breathFree)

    # ── A. Infrared Remote Control ─────────────────────────────────────────────
    if plan.kind == "remote":
        figureBasis(pose, _fwd, _right)
        chestY = (pose.root.y if truthy(pose.root.y) else 0) + (pose.hips.dy or 0) + 0.34 * s
        _vRemotePos.set(pose.root.x + _fwd.x * 0.34 * s + _right.x * sideSign * 0.14 * s, chestY,
            pose.root.z + _fwd.z * 0.34 * s + _right.z * sideSign * 0.14 * s)

        # Aim remote `-Z` (IR sender) gently toward `plan.screen` (or slightly upward forward ~18 deg).
        if plan.screen and get(anchorsOf(plan.screen), "screen"):
            anchorStageFrame(anchorsOf(plan.screen).screen, stage, _frameB)
            _vGaze.copy(_frameB.origin)
            _pZ.subVectors(_vRemotePos, _vGaze).normalize()  # remote `-Z` faces screen -> `+Z` away from screen
        else:
            _vGaze.set(pose.root.x + _fwd.x * 2.5, chestY + 0.35 * s, pose.root.z + _fwd.z * 2.5)
            _pZ.copy(_fwd).multiplyScalar(-0.96).addScaledVector(_up, -0.28).normalize()
        _pX.crossVectors(_up, _pZ).normalize()
        _pY.crossVectors(_pZ, _pX).normalize()
        _mBasis.makeBasis(_pX, _pY, _pZ)
        _qRemote.setFromRotationMatrix(_mBasis)

        # Find active button press.
        activeTap = None
        pressDepth = 0
        for i in irange(length(plan.taps)):
            ev = plan.taps[i]
            if tc >= ev.tStart and tc <= ev.tEnd:
                activeTap = ev
                u = clamp((tc - ev.tStart) / max(1e-9, ev.duration), 0, 1)
                pressDepth = plan.pressThumb.depth(u)
                break
            if ev.tStart > tc:
                break

        if drive:
            gripNode = get(get(get(anchorsOf(plan.target), "grips"), 0), "node") or plan.target
            alignPropAnchor(plan.target, gripNode, stage, _vRemotePos, _qRemote)
            setPropHeld(plan.target, True)
            if callable(get(api, "releaseKeys")):
                api.releaseKeys()
            if activeTap and pressDepth > 0.05 and callable(get(api, "pressKey")):
                api.pressKey(activeTap.row, activeTap.col, pressDepth * plan.travel)

        # Cradle remote in palm: dorsal (`+Y_hand`) faces DOWN (`-_pY`), fingers wrap across bottom
        # toward opposite edge (`-sideSign * _pX`), thumb sits directly above the keypad (`+_pY`).
        _hY.copy(_pY).negate()
        _hZ.copy(_pX).multiplyScalar(-sideSign * 0.94).addScaledVector(_pZ, -0.34).normalize()
        _hX.crossVectors(_hY, _hZ).normalize()
        handQuatFromAxes(_hX, _hY, _hZ, _qHand)

        _vHandPos.copy(_vRemotePos).addScaledVector(_pY, 0.013).addScaledVector(_pZ, 0.015)
        hState_2 = pose.hands[hand]
        setHandPos(hState_2, _vHandPos.x, _vHandPos.y, _vHandPos.z)
        setHandQuat(hState_2, _qHand, 1)
        hState_2.floor = None
        hState_2.swivel = -0.44
        if isArticulated(figure):
            if activeTap:
                u = clamp((tc - activeTap.tStart) / max(1e-9, activeTap.duration), 0, 1)
                plan.pressThumb.sample(u, plan.shapeBuf)
                plan.shapeBuf.joints[0] += (activeTap.col - 1) * 0.06 * pressDepth
            else:
                plan.drift.sample(tc, plan.shapeBuf)
            hState_2.shape = plan.shapeBuf
        else:
            hState_2.shape = HAND_PRESETS.cup_cradle

        # Gaze remains on the TV/screen, not on the remote.
        _gazeOpts.weight = gazeWeight
        _gazeOpts.maxYaw = 0.45
        _gazeOpts.maxPitch = 0.30
        _gazeOpts.thoraxShare = 0.15
        applyGazeToward(figure, pose, _vGaze, _gazeOpts)

        pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="remote", activeKey=None, pressDepth=0))
        pose.activity.kind = "remote"
        if activeTap:
            kb = pose._actKeyBuf or set_item(pose, "_actKeyBuf", [0, 0])
            kb[0] = activeTap.row
            kb[1] = activeTap.col
            pose.activity.activeKey = kb
        else:
            pose.activity.activeKey = None
        pose.activity.pressDepth = pressDepth
        return pose

    # ── B. Wall Controls (`createWallControl`) ─────────────────────────────────
    if plan.kind == "wall":
        part = plan.part
        # Compute normalized actuation `actU` in [0, 1].
        actU = 0
        phase_2 = "reach"
        if tc < plan.tReachEnd:
            phase_2 = "reach"
            actU = 0
        elif tc < plan.tActEnd:
            phase_2 = "actuate"
            actU = minJerk((tc - plan.tReachEnd) / max(1e-9, plan.tActEnd - plan.tReachEnd))
        elif tc < plan.tDwellEnd:
            phase_2 = "dwell"
            actU = 1
        elif tc < plan.tRelEnd:
            phase_2 = "release"
            actU = 1 if part.stays else 1 - minJerk((tc - plan.tDwellEnd) / max(1e-9, plan.tRelEnd - plan.tDwellEnd))
        else:
            phase_2 = "return"
            actU = 1 if part.stays else 0

        # Drive control state deterministically BEFORE querying the moving handle anchor!
        rawValue = actU * part.travel
        if drive:
            setter = api[part.set]
            if callable(setter):
                if not nil(part.slot):
                    setter(part.slot, rawValue)
                else:
                    setter(rawValue)
            if callable(get(api, "setLit")) and not nil(part.slot):
                isLit = 1 if rawValue >= part.actuation or phase_2 == "return" and tc >= plan.tActEnd else 0
                api.setLit(part.slot, isLit)

        # Read live handle anchor frame in stage space.
        plan.target.updateWorldMatrix(True, True)
        anchorStageFrame(plan.handleAnchor, stage, _frameA)

        basePos_2 = base.hands[hand].pos
        _vRestPos.set(basePos_2[0], basePos_2[1], basePos_2[2])
        # Hover 42 mm out in front of the wall plate along `+Z` of the control.
        wallNormal = _vA.set(0, 0, 1).applyQuaternion(plan.target.getWorldQuaternion(_qBlend))
        if stage:
            stage.getWorldQuaternion(_qRest)
            wallNormal.applyQuaternion(_qRest.invert())
        wallNormal.normalize()

        hState_2 = pose.hands[hand]

        if get(plan, "isPush") or plan.motion == "turn" and plan.handleAnchor.kind == "lever":
            # Index-finger pressing / toggling: align fingertip directly onto handle surface along `-wallNormal`.
            _vPressPos.copy(_frameA.origin).addScaledVector(wallNormal, 0.0008)
            _vHoverPos.copy(_vPressPos).addScaledVector(wallNormal, 0.042)

            # Hand fingers point horizontally toward the wall (`-wallNormal`), dorsal up & slightly lateral.
            _hZ.copy(wallNormal).negate().addScaledVector(_up, -0.14).normalize()
            _hY.copy(_up).addScaledVector(_hZ, -_up.dot(_hZ)).normalize()
            _hX.crossVectors(_hY, _hZ).normalize()
            handQuatFromAxes(_hX, _hY, _hZ, _qHand)

            holdW_2 = 1
            if tc < plan.tReachEnd:
                u = clamp(tc / max(1e-9, plan.tReachEnd), 0, 1)
                k = minJerk(u)
                _vHandPos.lerpVectors(_vRestPos, _vHoverPos, k)
                _vHandPos.y += smoothBell(u) * 0.03
                holdW_2 = minJerk(clamp((u - 0.1) / 0.9, 0, 1))
                if isArticulated(figure):
                    plan.toPoint.sample(u * plan.toPoint.duration, plan.shapeBuf)
                    hState_2.shape = plan.shapeBuf
                else:
                    hState_2.shape = HAND_PRESETS.writing_pinch
            elif tc < plan.tActEnd:
                k = minJerk((tc - plan.tReachEnd) / max(1e-9, plan.tActEnd - plan.tReachEnd))
                _vHandPos.lerpVectors(_vHoverPos, _vPressPos, k)
                hState_2.shape = ACTIVITY_HAND_POSES.tabletPoint if isArticulated(figure) else HAND_PRESETS.writing_pinch
            elif tc < plan.tDwellEnd:
                _vHandPos.copy(_vPressPos)
                hState_2.shape = ACTIVITY_HAND_POSES.tabletPoint if isArticulated(figure) else HAND_PRESETS.writing_pinch
            elif tc < plan.tRelEnd:
                k = minJerk((tc - plan.tDwellEnd) / max(1e-9, plan.tRelEnd - plan.tDwellEnd))
                _vHandPos.lerpVectors(_vPressPos, _vHoverPos, k)
                hState_2.shape = ACTIVITY_HAND_POSES.tabletPoint if isArticulated(figure) else HAND_PRESETS.writing_pinch
            else:
                u = clamp((tc - plan.tRelEnd) / max(1e-9, plan.tEnd - plan.tRelEnd), 0, 1)
                k = minJerk(u)
                _vHandPos.lerpVectors(_vHoverPos, _vRestPos, k)
                _vHandPos.y += smoothBell(u) * 0.03
                holdW_2 = 1 - minJerk(clamp(u / 0.9, 0, 1))
                if isArticulated(figure):
                    plan.fromPoint.sample(u * plan.fromPoint.duration, plan.shapeBuf)
                    hState_2.shape = plan.shapeBuf
                else:
                    hState_2.shape = HAND_PRESETS.relaxed
            setHandPos(hState_2, _vHandPos.x, _vHandPos.y, _vHandPos.z)
            setHandQuat(hState_2, _qHand, holdW_2)
        else:
            # Pull (`bell_pull`) or knob turn (`thermostat`): fitted grasp tracking moving handle anchor!
            src = getControlGrasp(plan, figure)
            fit, toGrasp, fromGrasp = src.fit, src.toGrasp, src.fromGrasp
            _placeOpts.hand = hand
            placeGrasp(hState_2, fit, plan.handleAnchor, figure, _placeOpts)
            _vPressPos.set(hState_2.pos[0], hState_2.pos[1], hState_2.pos[2])
            _qHand.set(hState_2.quat[0], hState_2.quat[1], hState_2.quat[2], hState_2.quat[3])

            holdW_2 = 1
            if tc < plan.tReachEnd:
                u = clamp(tc / max(1e-9, plan.tReachEnd), 0, 1)
                k = minJerk(u)
                _vHandPos.lerpVectors(_vRestPos, _vPressPos, k)
                _vHandPos.y += smoothBell(u) * 0.03
                holdW_2 = minJerk(clamp((u - 0.1) / 0.9, 0, 1))
                if isArticulated(figure):
                    toGrasp.sample(u * toGrasp.duration, plan.shapeBuf)
                    hState_2.shape = plan.shapeBuf
                else:
                    hState_2.shape = HAND_PRESETS.handle_grip
            elif tc <= plan.tRelEnd:
                _vHandPos.copy(_vPressPos)
                hState_2.shape = fit.shape if isArticulated(figure) else HAND_PRESETS.handle_grip
            else:
                u = clamp((tc - plan.tRelEnd) / max(1e-9, plan.tEnd - plan.tRelEnd), 0, 1)
                k = minJerk(u)
                _vHandPos.lerpVectors(_vPressPos, _vRestPos, k)
                _vHandPos.y += smoothBell(u) * 0.03
                holdW_2 = 1 - minJerk(clamp(u / 0.9, 0, 1))
                if isArticulated(figure):
                    fromGrasp.sample(u * fromGrasp.duration, plan.shapeBuf)
                    hState_2.shape = plan.shapeBuf
                else:
                    hState_2.shape = HAND_PRESETS.relaxed
            setHandPos(hState_2, _vHandPos.x, _vHandPos.y, _vHandPos.z)
            setHandQuat(hState_2, _qHand, holdW_2)

        hState_2.floor = None
        hState_2.swivel = -0.38
        eng_2 = minJerkWindow(tc, 0, plan.tReachEnd, plan.tRelEnd, plan.tEnd)
        applyReachLean(figure, pose, hand, _vPressPos, eng_2, 0.24)

        # Gaze leads hand to the wall control ~0.35 s early, holds through check, returns cleanly.
        gazeEng = minJerkWindow(tc, 0, plan.tReachEnd * 0.65, plan.tDwellEnd + 0.15, plan.tEnd)
        _gazeOpts.weight = gazeWeight * gazeEng
        _gazeOpts.maxYaw = 0.56
        _gazeOpts.maxPitch = 0.45
        _gazeOpts.thoraxShare = 0.18
        applyGazeToward(figure, pose, _frameA.origin, _gazeOpts)

        pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="wall_control", phase=phase_2,
            actuation=rawValue, state=None))
        pose.activity.kind = "wall_control"
        pose.activity.phase = phase_2
        pose.activity.actuation = rawValue
        pose.activity.state = api.stateOf(rawValue) if callable(get(api, "stateOf")) else None
        return pose

    # ── C. Touchscreen Pointing & Pressing ─────────────────────────────────────
    anchorStageFrame(plan.screenAnchor, stage, _frameA)
    sO, sX, sY, sZ = _frameA.origin, _frameA.x, _frameA.y, _frameA.z
    sw = plan.screenAnchor.width
    sh = plan.screenAnchor.height

    basePos = base.hands[hand].pos
    _vRestPos.set(basePos[0], basePos[1], basePos[2])
    hoverD = 0.036
    contactD = 0.0006

    # Hand fingers aim toward the glass (`-sZ`) tilted slightly so ONLY the index tip touches.
    _hZ.copy(sZ).multiplyScalar(-0.84).addScaledVector(sY, 0.34).addScaledVector(sX, -sideSign * 0.24).normalize()
    _hY.copy(_up).addScaledVector(_hZ, -_up.dot(_hZ))
    if _hY.lengthSq() < 1e-6:
        _hY.copy(sZ)
    _hY.normalize()
    _hX.crossVectors(_hY, _hZ).normalize()
    handQuatFromAxes(_hX, _hY, _hZ, _qHand)

    hState = pose.hands[hand]
    holdW = 1
    phase = "hover"
    highlight = -1
    firstTap = plan.taps[0]
    lastTap = plan.taps[length(plan.taps) - 1]

    if tc < plan.tReachEnd:
        phase = "reach"
        u = clamp(tc / max(1e-9, plan.tReachEnd), 0, 1)
        k = minJerk(u)
        touchScreenPt(_frameA, sw, sh, firstTap.u, firstTap.v, hoverD, _vHoverPos)
        _vHandPos.lerpVectors(_vRestPos, _vHoverPos, k)
        _vHandPos.y += smoothBell(u) * 0.028
        holdW = minJerk(clamp((u - 0.1) / 0.9, 0, 1))
        if isArticulated(figure):
            plan.toPoint.sample(u * plan.toPoint.duration, plan.shapeBuf)
            hState.shape = plan.shapeBuf
        else:
            hState.shape = HAND_PRESETS.writing_pinch
    elif tc <= plan.tReturnStart:
        curU = lastTap.u
        curV = lastTap.v
        dist = hoverD
        for i in irange(length(plan.taps)):
            ev = plan.taps[i]
            if tc >= ev.tEnd:
                continue
            if tc < ev.tStart:
                prev = at(plan.taps, i - 1)
                u = clamp((tc - prev.tEnd) / max(1e-6, ev.tStart - prev.tEnd), 0, 1)
                curU = lerp(prev.u, ev.u, minJerk(u))
                curV = lerp(prev.v, ev.v, minJerk(u))
                dist = hoverD + smoothBell(u) * 0.010
                phase = "travel"
                break
            curU = ev.u
            curV = ev.v
            w = minJerkWindow(tc, ev.tStart, ev.tTouch, ev.tLift, ev.tEnd)
            dist = lerp(hoverD, contactD, w)
            if w > 0.7:
                highlight = ev.index
            phase = "contact" if w > 0.7 else "tap"
            break
        touchScreenPt(_frameA, sw, sh, curU, curV, dist, _vHandPos)
        hState.shape = ACTIVITY_HAND_POSES.tabletPoint if isArticulated(figure) else HAND_PRESETS.writing_pinch
    else:
        phase = "return"
        u = clamp((tc - plan.tReturnStart) / max(1e-9, plan.duration - plan.tReturnStart), 0, 1)
        k = minJerk(u)
        touchScreenPt(_frameA, sw, sh, lastTap.u, lastTap.v, hoverD, _vHoverPos)
        _vHandPos.lerpVectors(_vHoverPos, _vRestPos, k)
        _vHandPos.y += smoothBell(u) * 0.028
        holdW = 1 - minJerk(clamp(u / 0.9, 0, 1))
        if isArticulated(figure):
            plan.fromPoint.sample(u * plan.fromPoint.duration, plan.shapeBuf)
            hState.shape = plan.shapeBuf
        else:
            hState.shape = HAND_PRESETS.relaxed

    if drive and callable(get(api, "setHighlight")):
        api.setHighlight(highlight)

    setHandPos(hState, _vHandPos.x, _vHandPos.y, _vHandPos.z)
    setHandQuat(hState, _qHand, holdW)
    hState.floor = None
    hState.swivel = -0.40
    eng = minJerkWindow(tc, 0, plan.tReachEnd, plan.tReturnStart, plan.duration)
    applyReachLean(figure, pose, hand, _vHandPos, eng, 0.26)
    _gazeOpts.weight = gazeWeight * minJerkWindow(tc, 0, plan.tReachEnd * 0.6, plan.tReturnStart, plan.duration)
    _gazeOpts.maxYaw = 0.52
    _gazeOpts.maxPitch = 0.52
    _gazeOpts.thoraxShare = 0.16
    applyGazeToward(figure, pose, sO, _gazeOpts)

    pose.activity = pose._actBuf or set_item(pose, "_actBuf", Obj(kind="touchscreen", phase=phase, highlight=highlight))
    pose.activity.kind = "touchscreen"
    pose.activity.phase = phase
    pose.activity.highlight = highlight
    return pose

def applyPressControl(figure=undefined, base=undefined, opts=undefined, *_):
    return figure.applyPose(posePressControl(figure, base, opts))

POINTING_ACTIVITY_CATALOG = freeze_data(Obj(planMouseUse=planMouseUse, poseMouse=poseMouse, applyMouse=applyMouse,
    planTrackpad=planTrackpad, poseTrackpad=poseTrackpad, applyTrackpad=applyTrackpad,
    planPressControl=planPressControl, posePressControl=posePressControl, applyPressControl=applyPressControl))
