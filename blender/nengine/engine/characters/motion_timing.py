# SPDX-License-Identifier: MIT
# Translated from src/characters/motion_timing.js. Do not edit.
"""NEngine Motion Timing — real-time durations for the pose controllers.

`motionDuration(name, params)` returns the self-paced duration a scene should give a controller,
so authors never guess the frame-to-phase mapping. `min` is the shortest duration that stays in
the everyday tier for figures of 1.55, 1.72 and 1.89 m (null when no single value applies);
`typical` is the recommended pace. Where a row has a plan, the parameters decide.
For a controller or parameters outside this table, measure with `fitMotionDuration`.

Every phase `u` expects linear progress. The controllers ease internally.
"""
import math
from ..js import Obj, RangeError, default, div, fields, freeze_data, get, has_own, merge, nil, text, undefined
from ..core.math import clamp
from ..kinematics.index import (planReachDuration, planHeadTurnDuration, planSitStandDuration, planWalkDuration,
    planTurnDuration, framesForDuration)

def row(phase=undefined, min_=undefined, typical=undefined, basis=undefined, plan=None, *_):
    return freeze_data(Obj(phase=phase, min=min_, typical=typical, basis=basis, plan=plan))
FITTED = "measured against the motion envelope"
GESTURE_BASIS = "controller default; minimum measured against the motion envelope"

# Peak vertical pelvis speed times duration over lift, for the two transfer profiles.
LIFT_PEAK = freeze_data(Obj(stand=3.7, sit=3.75))
CALM_LIFT_SPEED = 0.7

def transferSeconds(opts, *_):
    figure, seat, direction = fields(opts, figure=None, seat=None, direction="stand")
    paced = planSitStandDuration(Obj(direction=direction))
    if not figure or not seat:
        return paced
    d = figure.dims
    lift = d.hipRest - (seat.y - default(seat.floorY, 0)) - d.seatDrop
    return max(paced, LIFT_PEAK[direction] * max(0, lift) / CALM_LIFT_SPEED)

def heightOf(figure):
    return default(get(get(figure, "dims"), "height"), 1.72)

def fn(opts=undefined, *_):
    distance, targetWidth, vigor = fields(opts, distance=0.4, targetWidth=None, vigor=1)
    return planReachDuration(distance, Obj(targetWidth=targetWidth, vigor=vigor))

def fn_2(opts=undefined, *_):
    angle, vigor = fields(opts, angle=0.4, vigor=1)
    return planHeadTurnDuration(angle, Obj(vigor=vigor))

def fn_3(opts=undefined, *_):
    direction = opts.direction
    if direction is undefined:
        direction = "stand"
    return max(2, planSitStandDuration(Obj(direction=direction)))

def fn_4(opts=undefined, *_):
    angle = opts.angle
    if angle is undefined:
        angle = math.pi
    return max(0.6, planTurnDuration(angle))

def fn_5(opts=undefined, *_):
    length, figure, pace, cruise = fields(opts, length=2, figure=None, pace="usual", cruise=0.3)
    return planWalkDuration(length, Obj(height=heightOf(figure), pace=pace, cruise=cruise))

def fn_6(opts=undefined, *_):
    steps = opts.steps
    if steps is undefined:
        steps = 2
    return 0.55 + 0.75 * steps

def fn_7(opts=undefined, *_):
    steps = opts.steps
    if steps is undefined:
        steps = 2
    return 0.8 + steps

def fn_8(opts=undefined, *_):
    standing = opts.standing
    if standing is undefined:
        standing = False
    return 6 if standing else 3.8

def fn_9(opts=undefined, *_):
    standing = opts.standing
    if standing is undefined:
        standing = False
    return 8.6 if standing else 6.2

def fn_10(opts=undefined, *_):
    distance = opts.distance
    if distance is undefined:
        distance = 0.6
    return planReachDuration(distance)

def fn_11(opts=undefined, *_):
    opts = default(opts, Obj())
    kind = opts.kind
    if kind is undefined:
        kind = "cigar"
    return 6.9 if kind == "cigarette" else 6.0 if kind == "pipe" else 7.4

def fn_12(opts=undefined, *_):
    kind, duration = fields(opts, kind="cigar", duration=None)
    return (27 if kind == "cigarette" else 24 if kind == "pipe" else 30) if nil(duration) else duration

def fn_13(opts=undefined, *_):
    opts = default(opts, Obj())
    pinches = opts.pinches
    if pinches is undefined:
        pinches = 3
    return 9.5 + 4.5 * pinches

def fn_14(opts=undefined, *_):
    opts = default(opts, Obj())
    duration = opts.duration
    if duration is undefined:
        duration = 16
    return duration + 6.8

def fn_15(opts=undefined, *_):
    opts = default(opts, Obj())
    from_ = opts["from"]
    if from_ is undefined:
        from_ = "saucer"
    to = opts.to
    if to is undefined:
        to = "saucer"
    blow = opts.blow
    if blow is undefined:
        blow = 0
    return (6.7 if from_ == "chest" else 11.2) + (2.2 if to == "saucer" else 0) + 1.4 * blow

def fn_16(opts=undefined, *_):
    opts = default(opts, Obj())
    duration = opts.duration
    if duration is undefined:
        duration = 3
    return duration

def fn_17(opts=undefined, *_):
    opts = default(opts, Obj())
    duration = opts.duration
    if duration is undefined:
        duration = 12
    return duration

def fn_18(opts=undefined, *_):
    opts = default(opts, Obj())
    duration = opts.duration
    if duration is undefined:
        duration = 12
    return duration

def fn_19(opts=undefined, *_):
    opts = default(opts, Obj())
    stay = opts.stay
    if stay is undefined:
        stay = 5
    return stay + 5.4

def fn_20(opts=undefined, *_):
    taps, every = fields(opts, taps=3, every=0.72)
    return 2.4 + taps * every

def fn_21(opts=undefined, *_):
    opts = default(opts, Obj())
    direction = opts.direction
    if direction is undefined:
        direction = "stand"
    return 3.0 if direction == "sit" else 2.9

def fn_22(opts=undefined, *_):
    length, figure, style, pace, cruise = fields(opts, length=2, figure=None, style="support", pace=None, cruise=0.3)
    return planWalkDuration(length, Obj(height=heightOf(figure), pace=(0.9 if style == "support" else 1.15) if nil(pace)
        else pace, cruise=cruise))

def fn_23(opts=undefined, *_):
    phase = opts.phase
    if phase is undefined:
        phase = "mount"
    return 0.9 if phase == "swivel" else 2.0

def fn_24(opts=undefined, *_):
    phase, angle = fields(opts, phase="mount", angle=undefined)
    if angle is undefined:
        angle = math.pi / 2
    return max(1.1, planTurnDuration(angle)) if phase == "swivel" else 3.0

def fn_25(opts=undefined, *_):
    piece, period = fields(opts, piece=None, period=None)
    return default(get(get(get(piece, "userData"), "info"), "rockPeriodSeated") if nil(period) else period, 2.45)

def fn_26(opts=undefined, *_):
    side, after, pace = fields(opts, side="pull", after="leave", pace=1)
    return div(Obj(pull=Obj(leave=8.1, close=14.4, closer=13.1), push=Obj(leave=6.5, close=16.2,
        closer=12.4))[side][after], pace)

def fn_27(opts=undefined, *_):
    side, pace = fields(opts, side="pull", pace=1)
    return div(5.2 if side == "push" else 6.2, pace)

def fn_28(opts=undefined, *_):
    opts = default(opts, Obj())
    dwell = opts.dwell
    if dwell is undefined:
        dwell = 1.1
    return 6.5 + dwell

def fn_29(opts=undefined, *_):
    side, holdSeconds = fields(opts, side="pull", holdSeconds=2.4)
    return (7.5 if side == "push" else 7.0) + holdSeconds

def fn_30(opts=undefined, *_):
    knocks, wait = fields(opts, knocks=3, wait=1.4)
    return 3.2 + 0.34 * knocks + wait

def fn_31(opts=undefined, *_):
    opts = default(opts, Obj())
    side = opts.side
    if side is undefined:
        side = "pull"
    return 7.7 if side == "push" else 9.3

def fn_32(opts=undefined, *_):
    after, side = fields(opts, after="leave", side="front")
    return 15.0 if after == "close" else 7.0 if side == "back" else 7.1

def fn_33(opts=undefined, *_):
    opts = default(opts, Obj())
    drawer = opts.drawer
    if drawer is undefined:
        drawer = False
    return 8.8 if drawer else 6.8

def fn_34(opts=undefined, *_):
    opts = default(opts, Obj())
    action = opts.action
    if action is undefined:
        action = "open"
    return 4.8 if action == "close" else 5.2

def fn_35(opts=undefined, *_):
    opts = default(opts, Obj())
    action = opts.action
    if action is undefined:
        action = "open"
    return 4.8 if action == "close" else 5.9

def fn_36(opts=undefined, *_):
    opts = default(opts, Obj())
    action = opts.action
    if action is undefined:
        action = "open"
    return 26.6 if action == "close" else 25.1

def fn_37(opts=undefined, *_):
    opts = default(opts, Obj())
    inPassing = opts.inPassing
    if inPassing is undefined:
        inPassing = True
    return 5.2 if inPassing else 7.9

def fn_38(opts=undefined, *_):
    lift, wait = fields(opts, lift=False, wait=1.6)
    return 4.3 + wait if lift else 3.9

def fn_39(opts=undefined, *_):
    hold, wait = fields(opts, hold=0.55, wait=1.4)
    return 4.45 + hold + wait
MOTION_TIMING = freeze_data(Obj(poseReachAndGrasp=row("u", 0.5, 0.77, "path law from `distance`", fn),
    poseTurnHeadGaze=row("weight", 0.3, 0.6, "head-turn law from `angle`", fn_2), poseSitStand=row("u", 1.45, 1.91,
    "Kerr et al. (1997), longer for a tall lift", transferSeconds), poseStandToSit=row("u", 1.45, 1.97,
    "Kerr et al. (1997), longer for a tall lift", lambda p=undefined, *_: transferSeconds(merge(p, direction="sit"))),
    poseChairTransfer=row("u", 1.2, 2, "Kerr et al. (1997)", fn_3), poseStepTurn=row("u", 1.3, 1.75,
    "peak turn rate 132 deg/s from `angle`", fn_4), planWalk=row("frame", None, None,
    "cruise speed by height and pace from `length`", fn_5), planStairClimb=row("frame", fn_6, 2.8,
    f"{FITTED}, 1 s per step plus start and stop", fn_7), poseCupSip=row("u", 2.8, 4.7, FITTED),
    poseDrinkSequence=row("u", fn_8, 6.2, f"{FITTED}; standing needs the longer return", fn_9), posePourDrink=row("u",
    3.1, 5, FITTED), poseSpillReaction=row("u", None, 3.6,
    "startle at the controller default; audit with the expressive tier"), poseBookTurn=row("u", 2, 3.5, FITTED),
    poseDoorAction=row("u", 2.4, 3.6, FITTED), posePlaceProp=row("t", 0.6, 0.9,
    "path law from `distance`; use as `tLand - tStart`", fn_10), poseGestureExplain=row("t", 1.65, 3.2, GESTURE_BASIS),
    poseSurprise=row("u", 1.8, 2.2, GESTURE_BASIS), poseAnger=row("u", 1.85, 2.6, GESTURE_BASIS), poseRhetoric=row("u",
    1.65, 3.2, GESTURE_BASIS), poseLaugh=row("u", 1.75, 2.8, GESTURE_BASIS), poseGriefSigh=row("u", 1, 3.4,
    GESTURE_BASIS), poseShrug=row("u", 1.3, 2.4, GESTURE_BASIS), poseBeckon=row("u", 1.7, 2.4, GESTURE_BASIS),
    poseDismiss=row("u", 1.6, 2.4, GESTURE_BASIS), poseHug=row("u", 2.4, 5.5, FITTED), poseKiss=row("u", 1.9, 3.5,
    FITTED), poseComfortPat=row("u", 3.3, 4.6, FITTED), posePonderChin=row("weight", 0.85, 1.2, FITTED),
    poseLeanRail=row("weight", 0.8, 1.5, FITTED), 
# Smoking choreography (Kirmizis et al. 2021; Rosenberry et al. 2018; Robinson et al. 2020)
poseTakeArticle=row("u", 3.4, 4.2, FITTED), poseCutCigar=row("u", 6.8, 8.2, FITTED), poseLightMatch=row("u", 19.5, 24.6,
    "strike 0.3 s, flare 0.5 s, five lighting draws 1.3 s apart, shake out"), poseLightLighter=row("u", 13.0, 16.1,
    "flick 0.2 s, lighting draws and return"), posePuff=row("u", 5.2, 7.4,
    "Kirmizis et al. (2021) 4.9 s gesture plus hold and exhale", fn_11), poseSmokeRest=row("u", 15.0, 30.0,
    "Robinson et al. (2020) and Rosenberry et al. (2018) inter-puff gap", fn_12), poseAshTap=row("u", 3.1, 3.9,
    FITTED), poseRestArticle=row("u", 2.4, 2.8, FITTED), poseStubOut=row("u", 3.8, 4.5, FITTED), posePipeFill=row("u",
    17.0, 22.9, "staged fill and tamp (design pace)", fn_13), posePipeInMouth=row("u", 10.0, 22.8,
    "hands-free clench hold with slow pipe cadence", fn_14), posePipeGesture=row("u", 4.0, 5.1,
    FITTED), posePipeKnock=row("u", 4.5, 5.6, FITTED), 
# Tea from a waisted glass (Alt Murphy et al. 2006; Land et al. 1999); the plan's own `duration` is exact
poseTeaSip=row("u", 6.4, 13.4, "reach-to-drink phases with a hot, full glass", fn_15), poseTeaStir=row("u", 14.5, 16.7,
    "two lumps, six uneven turns at 0.72 s, spoon laid back"), poseTeaRest=row("u", 1.0, 3.0, "pause between sips",
    fn_16), 
# Stick, cane and staff choreography (Bradley & Hernandez 2011; Sprint et al. 2016; Kawase et al. 2024)
poseCaneStand=row("u", 4.0, 12.0, "weight-bearing rest shift and settle", fn_17), poseStaffLean=row("u", 5.0, 12.0,
    "two- or one-hand staff lean and return", fn_18), poseStickFetch=row("u", 3.2, 4.1, FITTED), poseHookCane=row("u",
    3.2, 3.8, FITTED), poseTuckStick=row("u", 7.5, 10.4, "two-hand shift to balance and under-arm tuck",
    fn_19), poseStickTap=row("u", 3.2, 4.6, "reflective floor taps (>= 0.5 s beat)", fn_20), poseStickPoint=row("u",
    3.8, 4.8, FITTED), poseShiftGrip=row("u", 2.8, 3.8, FITTED), poseCaneSitStand=row("u", 2.4, 2.9,
    "assisted chair transfer paced for cane support", fn_21), planStickWalk=row("frame", None, None,
    "overlay on planWalk; support gait slows pace by load share", fn_22), 
# Seated postures
poseSettleBack=row("u", 0.7, 1.4, FITTED), poseSitAndSettle=row("u", 2.9, 4.4, FITTED), poseLounge=row("u", 1.0, 2.1,
    FITTED), poseChaiseRecline=row("u", 4.8, 5.8, FITTED), poseFloorSeat=row("u", 3.7, 4.8,
    FITTED), poseBarStool=row("u", fn_23, 3.0, FITTED, fn_24), poseRocking=row("t", 1.6, 2.45,
    "seated rocking period from runner curvature and loaded body", fn_25), poseBenchShare=row("u", 0.6, 1.2,
    FITTED), poseBenchShift=row("u", 2.3, 3.1, FITTED), 
# Doors, windows and wall controls, from the first step of the approach to rest
planDoorPassage=row("frame", 5.8, 8.1, "leaf, step and reach plans; shut behind adds a turn, a closer its sweep",
    fn_26), planDoorClose=row("frame", 5.0, 6.2, "leaf, step and reach plans", fn_27), planDoorPeek=row("frame", 6.5,
    7.6, "open a crack, look in for `dwell`, shut", fn_28), planDoorHold=row("frame", 8.0, 9.4,
    "open, stand clear and hold", fn_29), planDoorKnock=row("frame", 4.5, 5.6, "knuckle raps 0.34 s apart and a wait",
    fn_30), planDoubleDoors=row("frame", 6.0, 9.3, "leaf, step and reach plans; bronze takes about a second more",
    fn_31), planSlidingPassage=row("frame", 6.0, 7.1, "slide, step through; shut behind adds two turns",
    fn_32), planRevolvingPassage=row("frame", 14.0, 16.3,
    "half a turn inside the speed limit of the rotor with calm steps"), planCupboardFetch=row("frame", 6.4, 6.8,
    "open, take, shut; a low drawer adds the crouch", fn_33), planSashWindow=row("frame", 4.6, 5.2,
    "two-handed lift with the legs", fn_34), planCasementWindow=row("frame", 4.6, 5.9,
    "latch, swing and one pair of steps with the leaf", fn_35), planShutters=row("frame", 23.0, 25.1,
    "two leaves in turn, each folded back in two holds with calm steps", fn_36), planShojiWindow=row("frame", 4.4, 4.7,
    "slide with one pair of side steps"), planHatchVent=row("frame", 4.0, 4.2,
    "latch and swing; a flap into the room adds a step back"), planCurtainDraw=row("frame", 4.0, 4.4,
    "both halves at once along the rail"), planSwitchFlick=row("frame", 4.8, 5.2,
    "in passing, reach inside the last step; standing adds the turn away", fn_37), planButtonPress=row("frame", 3.6,
    3.9, "press and withdraw; a lift call adds a step back and `wait`", fn_38), planDoorbell=row("frame", 6.0, 6.4,
    "press for `hold`, step back, wait", fn_39), planThermostatDial=row("frame", 3.5, 3.9, "pinch and turn")))

def motionDuration(controller, params=undefined, opts=undefined):
    """Recommended real time for a controller. Pass its name or the function itself.
    `params` depends on the row: `distance`, `targetWidth`, `angle`, `length`, `pace`, `steps`,
    `figure`, `seat`, `direction`, `standing`. Returns `{ seconds, frames, min, phase, basis }`.
    """
    if params is undefined:
        params = Obj()
    opts = default(opts, Obj())
    fps = opts.fps
    if fps is undefined:
        fps = 60
    name = controller.name if callable(controller) else controller
    entry = MOTION_TIMING[name] if has_own(MOTION_TIMING, name) else None
    if not entry:
        raise RangeError(f"No timing for \"{text(name)}\"; measure it with fitMotionDuration")
    seconds = entry.plan(params) if get(entry, "plan") else get(entry, "typical")
    min_ = entry.min(params) if callable(get(entry, "min")) else get(entry, "min")
    return Obj(seconds=seconds, frames=framesForDuration(seconds, fps), min=min_, phase=get(entry, "phase"),
        basis=get(entry, "basis"))

def planHandoffFrames(opts=undefined):
    """Frame plan for `planContactHandoff`: both hands arrive together, share the prop, then part.
    Distances are hand paths in metres.
    """
    start, giverPath, receiverPath, retreatPath, sharedSeconds, fps = fields(opts, start=0, giverPath=0.45,
        receiverPath=0.45, retreatPath=0.45, sharedSeconds=0.6, fps=60)
    contact = start + framesForDuration(max(planReachDuration(giverPath), planReachDuration(receiverPath)), fps)
    release = contact + max(4, framesForDuration(sharedSeconds, fps))
    # The giver leaves after the first 12% of the retreat window.
    return Obj(reach=start, contact=contact, release=release, retreat=release
        + framesForDuration(planReachDuration(retreatPath) / 0.88, fps))

def motionPhase(frame, start, seconds, fps=60):
    """Linear phase in [0, 1] of a motion that starts at `start` and lasts `seconds`."""
    return clamp(div(frame - start, framesForDuration(seconds, fps)))

