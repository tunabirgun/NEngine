# SPDX-License-Identifier: MIT
# Translated from src/characters/grip_interaction.js. Do not edit.
import math
from ..js import (JsTypeError, Obj, RangeError, div, every, fields, freeze_data, get, is_finite, length, merge, nil,
    truthy, undefined)
from ..core.three import Quaternion, Vector3
from ..core.math import clamp, glide
from ..library.anchors import anchorPoint
from .figures import clonePose, blendHandShape
from .clothing import restClothes
from .hand_grasp import gripProfile, gripScale
from .grasp_types import selectGrasp
from .hand_motion import createReachGrasp, planHandTransition
from .motions import poseReachAndGrasp, setPoseGrip
from .prop_choreography import armAngles, wristStrain
from .grip_clearance import planGripClearance

# Rotate only through symmetries of the contact surface. A sheet can
# exchange faces, a pen can roll about its shaft, a fixed handle stays put.
def wristOptions(anchor, type_, scale):
    profile = None if type_ else gripProfile(anchor, scale)
    flat = type_.geometry in ("prism", "sheet", "key",) if type_ else profile in ("pinch", "chuck", "lateral", "book",)
    round = type_.geometry in ("pen", "sphere", "cylinder",) if type_ else profile in ("tripod", "sphere", "scissor",)
    options = []
    if flat or get(type_, "geometry") == "sphere" or get(type_, "id") == 21 or profile == "sphere":
        options.append([anchor.z, math.pi])
    if flat and get(type_, "geometry") != "sheet" and profile != "book":
        options.extend([[anchor.x, math.pi], [anchor.y, math.pi]])
    if round and not truthy(anchor.kind):
        options.extend([[anchor.y, math.pi / 2], [anchor.y, -math.pi / 2], [anchor.y, math.pi]])
    return options

# A few thumb paths take a long detour around the index. For these, route
# through the open hand with two rate-limited moves instead.
def fingerPath(figure, from_, grasp, tier, disk):
    path = createReachGrasp(Obj({"figure": figure, "from": from_, "grasp": grasp, "tier": tier,
        "peak": 0.55 if disk else 0.66, "overshoot": 0.035 if disk else 0.018}))
    if path.duration <= 1.3:
        return path
    open = path.sample(path.peakTime)
    spread = planHandTransition(from_, open, Obj(figure=figure, tier=tier))
    close = planHandTransition(open, grasp, Obj(figure=figure, tier=tier))
    duration = spread.duration + close.duration
    if duration >= path.duration:
        return path
    return Obj(duration=duration, sample=lambda t, *_: spread.sample(t) if t < spread.duration else close.sample(t
        - spread.duration))

def planGripInteraction(figure, base, opts=undefined):
    """Reach from idle, hold a live grips/handle frame, open the fingers and return.
    All times are seconds. `base` is an idle pose or a pure function of time.
    Set the prop transform before sampling. The figure follows it during the
    hold, and the prop stays under the caller's control throughout.

    `pose(t, currentBase?)` returns a fresh pose. `apply(t, currentBase?)`
    applies that pose to the figure. Reach and withdrawal may lengthen to
    respect joint rates. Use contactAt, releaseAt, withdrawAt and duration
    to time the prop's motion and the next action.
    """
    hand, anchor, reach, hold, release, withdraw, lift, bow, floor, tier = fields(opts, hand=0, anchor=undefined,
        reach=0.9, hold=0.6, release=0.14, withdraw=0.82, lift=0.055, bow=-0.03, floor=None, tier="everyday")
    if hand != 0 and hand != 1 or not get(get(figure, "root"), "parent") or not get(get(get(figure.arms, hand), "rig"),
            "articulated"):
        raise JsTypeError("Expected a staged figure with an articulated hand (0 or 1)")
    if not get(get(anchor, "node"), "isObject3D") or not all((undefined if nil(v) else len(v)) == 3 and every(v,
            is_finite) for v in [anchor.origin, anchor.x, anchor.y,
            anchor.z]) or not is_finite(anchor.radius) or not is_finite(length(anchor)) or anchor.radius <= 0 or length(anchor) <= 0:
        raise JsTypeError("Expected a dimensioned grip anchor")
    if not every([reach, hold, release, withdraw, lift, bow],
            is_finite) or reach <= 0 or hold < 0 or release <= 0 or withdraw <= 0:
        raise RangeError("Expected positive grip timings and a nonnegative hold")

    idle = base if callable(base) else (lambda *_: base)
    initial = idle(0)
    if not get(get(initial, "hands"), hand):
        raise JsTypeError("Expected a base pose or a function of time")
    # The shared reach solver caches the fit and places it on the live frame.
    options = Obj(hand=hand, target=anchor, lift=lift, bow=bow, floor=floor)
    loaded = poseReachAndGrasp(figure, initial, merge(options, u=1))
    frame = loaded.hands[hand]
    scale = gripScale(anchor, figure)
    type_ = selectGrasp(merge(anchor,
        scale=scale)) if not nil(anchor.graspType) or anchor.gripShape or anchor.task else None
    disk = get(type_, "geometry") == "disk"
    fingers = fingerPath(figure, initial.hands[hand].shape, frame.shape, tier, disk)
    # Keep the same turning direction even when the forearm passes through
    # a half-turn relative to a pinch. Probe the idle wrist only at setup.
    saved = figure.pose
    start = Quaternion()
    up = Vector3(0, 1, 0)
    target = Quaternion().fromArray(frame.quat)
    end = target.clone()
    toStage = figure.root.parent.getWorldQuaternion(Quaternion()).invert()
    swivel = 0
    def fn(*_):
        nonlocal swivel
        try:
            figure.applyPose(initial)
            start.copy(figure.arms[hand].end.quaternion)
            figure.applyPose(loaded)
            cost = wristStrain(armAngles(figure, hand))
            for axis, angle, *_ in wristOptions(anchor, type_, scale):
                turn = Vector3(*axis).transformDirection(anchor.node.matrixWorld).applyQuaternion(toStage)
                q = Quaternion().setFromAxisAngle(turn, angle).multiply(target)
                frame.quat = q.toArray()
                figure.applyPose(loaded)
                strain = wristStrain(armAngles(figure, hand)) + 0.08 * abs(angle)
                if strain < cost:
                    cost = strain
                    end.copy(q)
            # Let a loaded wrist recruit the elbow instead of twisting the
            # forearm as the fingers turn across the edge of a flat object.
            if cost > 1:
                home = frame.swivel
                frame.quat = end.toArray()
                for offset in [-0.34, 0.34, 0.68]:
                    frame.swivel = home + offset
                    figure.applyPose(loaded)
                    strain = wristStrain(armAngles(figure, hand)) + abs(offset)
                    if strain < cost:
                        cost = strain
                        swivel = offset
        finally:
            if saved:
                figure.applyPose(saved)
    restClothes(figure, fn)
    reference = target.clone()
    adjustment = target.invert().multiply(end)
    end.premultiply(Quaternion().setFromAxisAngle(up, -initial.root.yaw))
    middle = start.clone().slerp(end, 0.5)
    contactAt = max(reach, fingers.duration)
    releaseAt = contactAt + hold
    withdrawAt = releaseAt + release
    duration = withdrawAt + max(withdraw, fingers.duration - release)

    def phase(t, *_):
        if not is_finite(t):
            raise RangeError("Expected a finite time")
        if t <= 0 or t >= duration:
            return "idle"
        if t < contactAt:
            return "reach"
        if t <= releaseAt:
            return "hold"
        return "release" if t < withdrawAt else "withdraw"

    approach = retreat = undefined

    def pose(t=undefined, currentBase=undefined, *_):
        part = phase(t)
        rest = idle(t) if nil(currentBase) else currentBase
        if part == "idle":
            return clonePose(rest)
        outbound = t < contactAt
        arm = div(t, contactAt) if outbound else min(1, div(duration - t, duration - withdrawAt))
        digits = arm if outbound else min(1, div(duration - t, duration - releaseAt))
        p = poseReachAndGrasp(figure, rest, merge(options, u=arm, duration=contactAt if outbound else duration
            - withdrawAt))
        h = p.hands[hand]
        rotation = Quaternion().fromArray(h.quat) if truthy(h.quat) else reference
        h.swivel += swivel * glide(0, 0.45, arm)
        if truthy(h.quat):
            h.quat = Quaternion().fromArray(h.quat).multiply(adjustment).toArray()
        if part != "hold":
            setPoseGrip(p, hand, None)
            h.shape = blendHandShape(rest.hands[hand].shape, fingers.sample(digits * fingers.duration), glide(0, 0.2,
                digits))
            turn = glide(0.14, 0.76 if disk else 0.95, arm)
            heading = Quaternion().setFromAxisAngle(up, rest.root.yaw)
            wrist = heading.multiply(start.clone().slerp(middle, 2
                * turn)) if turn <= 0.5 else heading.multiply(middle).slerp(Quaternion().fromArray(h.quat),
                2 * turn - 1)
            h.quat = wrist.toArray()
            h.hold = glide(0, 0.32, arm)
            correct = approach if outbound else retreat
            if correct:
                correct(h, rotation, digits)

        # Look toward the target first. A smaller trunk turn follows the gaze
        # while both feet and the other hand keep the live idle animation.
        anchor.node.updateWorldMatrix(True, False)
        target = figure.root.parent.worldToLocal(anchorPoint(anchor, Vector3()))
        root, hips = rest.root, rest.hips
        dx = target.x - root.x
        dz = target.z - root.z
        c = math.cos(root.yaw)
        s = math.sin(root.yaw)
        forward = max(0.05, dx * s + dz * c)
        yaw = clamp(math.atan2(dx * c - dz * s, forward), -0.65, 0.65)
        shoulder = root.y + hips.dy + figure.dims.shoulderHeight - figure.dims.hipStand
        pitch = clamp(math.atan2(shoulder - target.y, forward), -0.4, 0.8)
        look = glide(0, 0.5, arm)
        lean = glide(0.08, 0.85, arm)
        p.head.yaw += 0.48 * yaw * look
        p.head.pitch += 0.35 * pitch * look
        p.spine.yaw += 0.14 * yaw * lean
        p.spine.pitch += 0.06 * lean
        if p.spineDistribution:
            p.spineDistribution.thoracic.yaw += 0.14 * yaw * lean
            p.spineDistribution.thoracic.pitch += 0.06 * lean
        return p

    def path(time, *_):
        return planGripClearance(figure, hand, anchor, reference, frame.pos, lambda u: pose(time(u),
            initial).hands[hand])
    approach = path(lambda u=undefined, *_: u * contactAt)
    retreat = path(lambda u=undefined, *_: duration - u * (duration - releaseAt))

    return freeze_data(Obj(figure=figure, hand=hand, anchor=anchor, contactAt=contactAt, releaseAt=releaseAt,
        withdrawAt=withdrawAt, duration=duration, phase=phase, pose=pose, apply=lambda t, currentBase=undefined,
        *_: figure.applyPose(pose(t, currentBase))))

