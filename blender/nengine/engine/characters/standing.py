# SPDX-License-Identifier: MIT
# Translated from src/characters/standing.js. Do not edit.
import math
from ..js import (Obj, RangeError, default, div, fields, get, has_own, iround, is_finite, merge, nil, number, rem,
    truthy, undefined)
from ..core.math import clamp, glide, hash01, lerp
from .figures import blendPose, clonePose
from .idle_engine import evalIdleProfile, IDLE_PRESETS
from .motions import withIdle

# Alternate asymmetric holds. Jitter the dwell and amplitude without moving either shoe.
def supportSide(time, interval, period, seed):
    cycles = max(1, iround(div(period, 2 * interval))) if period else 0
    span = div(period, 2 * cycles) if cycles else interval
    phase = div(time, span) + hash01(seed, 2401)
    index = math.floor(phase)
    slot = rem(rem(index, 2 * cycles) + 2 * cycles, 2 * cycles) if cycles else index
    next_ = rem(slot + 1, 2 * cycles) if cycles else slot + 1
    side = 1 if rem(slot, 2) == 0 else -1
    amount = 0.55 + 0.45 * hash01(seed, 2411 + slot)
    target = 0.55 + 0.45 * hash01(seed, 2411 + next_)
    start = 0.36 + 0.22 * hash01(seed, 2501 + slot)
    duration = min(0.39, div(1.75, span))
    return side * lerp(amount, -target, glide(start, start + duration, phase - index))

def isHeld(pose=undefined, profile=undefined, i=undefined):
    """Whether something else keeps a hand of the pose in its place."""
    hand = pose.hands[i]
    return bool(pose.wristLocked or profile.wristLocked or hand.grip or hand.gripAnchor or hand.hold
        or truthy(hand.quat) or not nil(hand.floor) or not nil(pose.gripTargets) and any(get(g,
        "hand") == i for g in pose.gripTargets))

def poseStandingIdle(figure, base, t, options=undefined):
    """Shift a standing figure between supports while retaining the base foot targets.
    Time, dwell and optional departure.at are in seconds. departure.foot identifies
    the first swinging foot (0 right, 1 left). The caller supplies the walk start
    pose as base for a seamless handoff. Reserve hands with freeHands: [false, true].
    """
    if options is undefined:
        options = Obj()
    preset, seed, dwell, loopPeriod, departure, freeHands = fields(options, preset="standing_relaxed_shift",
        seed=undefined, dwell=12, loopPeriod=None, departure=undefined, freeHands=undefined)
    if seed is undefined:
        seed = figure.name
    if not has_own(IDLE_PRESETS, preset) or IDLE_PRESETS[preset].posture == "seated":
        raise RangeError("Expected a standing or shared idle preset")
    if not is_finite(t) or not is_finite(dwell) or dwell < 2 or not nil(loopPeriod) and (not is_finite(loopPeriod)
            or number(loopPeriod) <= 0):
        raise RangeError("Invalid standing idle time, dwell or loop period")
    if departure and (loopPeriod or not is_finite(departure.at) or not departure.foot in (0, 1,)):
        raise RangeError("Departure requires a non-looping time and a lead foot")

    if departure and t >= departure.at:
        return clonePose(base)
    time = rem(rem(t, loopPeriod) + loopPeriod, loopPeriod) if loopPeriod else t
    profile = evalIdleProfile(preset, time, merge(options, seed=seed, scale=figure.scale))
    pose = withIdle(base, profile)
    amp = clamp(default(options.amp, 1), 0, 1)
    side = supportSide(time, div(dwell, profile.persona.weightShiftAmp), loopPeriod, seed)
    untilStep = departure.at - t if departure else math.inf
    prepare = glide(-1.05, -0.38, -untilStep)
    load = amp * lerp(side, 1 if get(departure, "foot") == 0 else -1, prepare)
    lateral = 0.043 * load + profile.weightShift * 0.31
    forward = 0.006 * profile.slow + 0.022 * prepare * amp
    roll = 0.041 * load
    pose.hips.dx = base.hips.dx + lateral * figure.scale
    pose.hips.dz += forward * figure.scale
    # Knees stay nearly straight. Only a hand that has to stay where it is needs a little more bend, as reach
    # in reserve when the loaded shoulder rises.
    held = any(get(freeHands, i) is False or isHeld(pose, profile, i) for i in [0, 1])
    pose.hips.dy -= ((0.009 if held else 0.003) * amp + (0.005 if held else 0.004) * load * load + 0.013 * prepare
        * amp) * figure.scale
    pose.hips.roll += roll
    pose.spine.roll -= 0.80 * roll
    pose.spine.pitch += 0.05 * prepare * amp
    if pose.spineDistribution:
        pose.spineDistribution.thoracic.roll -= 0.80 * roll
        pose.spineDistribution.thoracic.pitch += 0.05 * prepare * amp
    pose.head.roll -= 0.20 * roll

    # Let only unoccupied arms follow the centre of the body.
    sn = math.sin(pose.root.yaw)
    cs = math.cos(pose.root.yaw)
    for i in range(2):
        hand = pose.hands[i]
        if get(freeHands, i) is False or isHeld(pose, profile, i):
            continue
        reach = forward + (1 if i else -1) * 0.021 * load
        hand.pos[0] += figure.scale * (lateral * cs + reach * sn)
        hand.pos[1] += pose.hips.dy - base.hips.dy + profile.shoulderBreath + 0.012 * amp * figure.scale
        hand.pos[2] += figure.scale * (reach * cs - lateral * sn)
    if untilStep >= 0.38:
        return pose
    weight = glide(0, 0.38, untilStep)
    release = blendPose(base, pose, weight)
    # Only blend the channels this layer owns. Preserve contact and grip metadata.
    for i in range(2):
        pose.hands[i].pos = release.hands[i].pos
    pose.hips = release.hips
    pose.spine = release.spine
    pose.head = release.head
    pose.spineDistribution = release.spineDistribution
    pose.chestLift = release.chestLift
    pose.shoulderBreath = lerp(default(base.shoulderBreath, 0), pose.shoulderBreath, weight)
    return pose

