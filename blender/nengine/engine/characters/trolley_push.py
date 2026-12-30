# SPDX-License-Identifier: MIT
# Translated from src/characters/trolley_push.js. Do not edit.
import math
from ..js import (JsTypeError, Obj, RangeError, div, every, fields, freeze_data, get, is_finite, length, nil, put,
    undefined)
from ..core import three as T
from ..core.math import clamp, glide
from ..library.anchors import anchorsOf
from .hand_grasp import fitCylinderGrasp, placeGrasp
from .motions import evalCosCruise, planWalk
from .support_transfer import rigidTransform

def planTrolleyPush(figure, trolley, opts=undefined):
    """Push in a straight line on level ground, beginning and ending with articulated hands on the bar.
    The trolley's construction pose is the origin of travel. Times are in seconds.
    """
    distance, depart, arrive, fps = fields(opts, distance=undefined, depart=undefined, arrive=undefined, fps=60)
    api = get(get(trolley, "userData"), "api")
    if not get(api, "positionAt") or not api.setTravel or not get(get(figure, "root"),
            "parent") or figure.root.parent != trolley.parent:
        raise JsTypeError("Expected a figure and service trolley on the same stage")
    if (undefined if nil(figure.arms) else length(figure.arms)) != 2 or not all(get(arm.rig,
            "articulated") for arm in figure.arms):
        raise JsTypeError("A trolley push requires a figure with hands: 'articulated'")
    if not every([distance, depart, arrive, fps], is_finite) or distance <= 0 or fps <= 0 or (arrive
            - depart) * fps < 12 or div(distance, arrive - depart) > 1.5:
        raise RangeError("Expected forward travel of at least 12 frames at walking speed")
    trolley.updateMatrix()
    if not rigidTransform(trolley.matrix) or abs(trolley.matrix.elements[5] - 1) > 1e-6:
        raise RangeError("The trolley must be upright and unscaled")
    duration = arrive - depart
    cruise = 0.25
    frames = anchorsOf(trolley).grips
    grips = [T.Vector3(*g.origin).applyQuaternion(trolley.quaternion) for g in frames]
    # Fit both hands to the rail once. Only the position changes on a straight push.
    trolley.updateWorldMatrix(True, False)
    fit = fitCylinderGrasp(Obj(radius=frames[0].radius, tilt=0, figure=figure))
    holds = [placeGrasp(Obj(), fit, frame, figure, Obj(hand=hand)) for hand, frame in enumerate(frames)]
    offset = T.Vector3(-0.42 * figure.scale, 0, 0).applyQuaternion(trolley.quaternion)
    offset.addScaledVector(grips[0], 0.5).addScaledVector(grips[1], 0.5)
    offset.y = 0
    waypoints = [api.positionAt(d, T.Vector3()).add(offset).toArray() for d in [0, distance]]
    walk = planWalk(figure, Obj(waypoints=waypoints, startFrame=0, endFrame=duration * fps, fps=fps, exactPath=True,
        cruise=cruise))
    def travel(t, *_):
        return distance * evalCosCruise(div(t - depart, duration), cruise)

    def apply(t, *_):
        if not is_finite(t):
            raise RangeError("Expected finite time")
        api.setTravel(travel(t))
        step = walk.pose(clamp((t - depart) * fps, 0, walk.endFrame))
        # Lean into the first push, straighten to brake, then look back to the load.
        # Keep the fingers planted while the shoulders breathe and the elbows flex.
        moving = glide(depart - 0.24, depart + duration * 0.15, t) * (1 - glide(arrive - duration * 0.2, arrive, t))
        launch = glide(depart - 0.36, depart + 0.04, t) * (1 - glide(depart + 0.04, depart + duration * 0.32, t))
        brake = glide(arrive - duration * 0.24, arrive - duration * 0.04, t) * (1 - glide(arrive - duration * 0.04,
            arrive + 0.45, t))
        idle = 1 - moving
        step.spine.pitch += 0.05 + 0.04 * moving + 0.045 * launch - 0.035 * brake + idle * 0.009 * math.sin(1.7 * t)
        step.chestLift += 0.0014 * math.sin(1.7 * t + 0.5)
        step.hips.dx += idle * 0.008 * math.sin(1.25 * t)
        step.head.pitch += idle * (0.17 + 0.046 * math.sin(1.3 * t))
        step.head.yaw += idle * 0.095 * math.sin(1.14 * t + 0.4)
        for i in range(2):
            hand = step.hands[i]
            a = grips[i]
            put(hand.pos, 0, trolley.position.x + a.x)
            put(hand.pos, 1, trolley.position.y + a.y)
            put(hand.pos, 2, trolley.position.z + a.z)
            hand.shape = holds[i].shape
            hand.quat = holds[i].quat
            hand.hold = 1
            hand.swivel = 0.08
        return figure.applyPose(step)

    return freeze_data(Obj(figure=figure, trolley=trolley, distance=distance, depart=depart, arrive=arrive, fps=fps,
        travel=travel, apply=apply))

