# SPDX-License-Identifier: MIT
# Translated from src/characters/ferry_hitch.js. Do not edit.
import math
from ..js import (JsTypeError, Obj, RangeError, at as js_at, div, every, fields, freeze_data, get, is_finite, length,
    map_with, nil, power, undefined)
from ..core import three as T
from ..core.math import clamp, glide, lerp
from ..library.cleat_hitch import createCleatHitch, hitchPath
from .figures import blendHandShape, clonePose
from .hand_grasp import fitWrapGrasp
from .hand_model import createHandPose

def planFerryHitch(K, figure, opts=undefined):
    """Making fast a small boat line. The raised fitting stands in front of the
    worker (+Z at zero yaw). Leave room to +X for the lead and -X for the tail.
    Times in seconds. pose() samples the figure alone, apply() also dresses
    the line and refreshes the two grip anchors, right hand first. The lead
    and free end are live points in cleat space. The line can slide through
    curled guiding fingers while the opposing hand seats a turn.
    """
    x, y, z, yaw, depart, arrive = fields(opts, x=0, y=0, z=0, yaw=0, depart=0, arrive=8)
    stage = get(get(figure, "root"), "parent")
    if not stage or (undefined if nil(figure.arms) else length(figure.arms)) != 2 or not all(get(arm.rig,
            "articulated") for arm in figure.arms):
        raise JsTypeError("A deckhand needs a parent and hands: 'articulated'")
    if not every([x, y, z, yaw, depart, arrive], is_finite) or arrive <= depart:
        raise RangeError("Expected a finite placement and increasing times")
    duration = arrive - depart
    scale = figure.scale
    root = K.anchor(stage, "makingFast", x, y, z)
    root.rotation.y = yaw
    src = createCleatHitch(K, root, 0.94 * scale, 0.435 * scale)
    cleat, line, anchors, update = src.cleat, src.line, src.anchors, src.update
    def stagePoint(p, *_):
        return p.applyQuaternion(root.quaternion).add(root.position).toArray()
    rest = figure.restPose(Obj(x=x, y=y, z=z, yaw=yaw), Obj(posture="standing"))
    handScale = scale * figure.dims.handScale
    shape = fitWrapGrasp(anchors.radius + 0.00047, Obj(figure=figure, scale=handScale)).shape
    guide = fitWrapGrasp(anchors.radius + 0.001, Obj(figure=figure, scale=handScale, seat=shape.contact[2])).shape
    loose = createHandPose(Obj(thumb=[0, 39, 0, 0], index=[17, 19, 11, -4], middle=[22, 25, 12], ring=[24, 30, 15, 2],
        little=[19, 29, 14, 5], arch=8, contact=shape.contact))
    def fn(side, i):
        rest.feet[i].pos = stagePoint(K.V(side * 0.165, 0, side * 0.045).multiplyScalar(scale))
        rest.feet[i].yaw = yaw + side * 0.16
        return Obj(node=line, name="lockingTurn" if i else "firstTurn", radius=anchors.radius, length=0.118,
            handPose="handle_grip", origin=[], x=[], y=[], z=[], closed=False)
    grips = map_with([-1, 1], fn)

    def sample(time, *_):
        if not is_finite(time):
            raise RangeError("Expected finite time")
        t = 8 * clamp(div(time - depart, duration))
        frame = hitchPath(t)
        path, first, second, end = frame.path, frame.first, frame.second, frame.end
        p = clonePose(rest)
        across = glide(0.24, 2.8, t) - glide(3.14, 4.57, t)
        lock = glide(3.9, 5.8, t) - glide(6.17, 7.16, t)
        pull = glide(6.04, 7.18, t) - glide(7.32, 8, t)
        work = 1 - glide(7.27, 8, t)
        lean = lock - across - 0.72 * pull
        p.hips.dx = 0.038 * scale * lean
        p.hips.dy -= scale * (0.036 + 0.031 * work + 0.017 * (across + lock))
        p.hips.dz = scale * (0.013 * work - 0.031 * pull)
        p.hips.pitch = 0.062 * work
        p.hips.yaw = -0.065 * lean
        p.spine.pitch = 0.13 + 0.17 * work + 0.085 * (lock + across) - 0.112 * pull
        p.spine.yaw = -0.095 * lean
        p.spine.roll = -0.06 * lean
        p.chestLift = 0.0025 * scale * math.sin(2.06 * t)
        p.head.pitch = 0.46 + 0.045 * work - 0.08 * (lock + across)
        p.head.yaw = 0.37 * (glide(3, 4.8, t) - glide(5.52, 6.98, t)) - 0.31 * (glide(0.14, 1.83, t) - glide(3.24, 4.88,
            t)) - 0.12 * pull

        # Free the right fingers before changing from the bight to the tail.
        # The left hand keeps the other bight until the right has taken up.
        change = glide(3.13, 3.93, t)
        finish = glide(6.16, 7.77, t)
        open = [glide(2.76, 3.12, t) - glide(3.87, 4.15, t) + glide(7.23, 7.5, t), glide(5.74, 6.09, t)]
        feed = [glide(3.9, 4.14, t) - glide(6.7, 6.9, t), 1 - glide(5.76, 6.1, t)]
        contacts = [first if change < 0.5 else end, second]
        for i in range(2):
            h = p.hands[i]
            side = 1 if i else -1
            free = finish if i else glide(7.48, 8, t)
            swing = 0 if i else change
            grip = frame.left if i else frame.right
            at = grip.clone().lerp(path[end], swing)
            # Rotate about the line, keeping the knuckle line transverse to the
            # forearm. Aim the fingers forward even when the tail hangs nearly down.
            roll = frame.roll if i else -frame.dip
            along = K.V(math.cos(roll), math.sin(roll), 0)
            tail = K.V().subVectors(js_at(path, end - 1), path[end + 1]).normalize()
            along.lerp(tail, swing).lerp(K.V(1, 0, 0), free).normalize()
            arc = math.sin(swing * math.pi)
            rise = 3 * at.y - 0.15 - 0.16 * swing + 0.24 * open[i] + 0.29 * arc
            forward = K.V(-side * 0.11, lerp(rise, 0.055, free), 1)
            up = K.V().crossVectors(forward, along).normalize()
            forward.crossVectors(along, up)
            wrist = T.Quaternion().setFromRotationMatrix(T.Matrix4().makeBasis(along, up, forward))
            at.add(K.V(0, 0.092 * power(open[i], 1.8), -0.026
                * open[i] ** 2).multiplyScalar(handScale).applyQuaternion(wrist))
            at.y += 0.043 * arc
            at.lerp(K.V(side * 0.3, 0.105, -0.16), free)
            h.pos = stagePoint(at.add(cleat.position))
            h.quat = wrist.premultiply(root.quaternion).toArray()
            h.hold = 1
            h.roll = 0
            h.elbowCarry = 1
            h.swivel = h.elbowSpread = -0.19 + 0.04 * open[i]
            h.shape = blendHandShape(blendHandShape(shape, guide, feed[i]), loose, open[i])
        return Obj(frame=frame, pose=p, contacts=contacts, open=open, feed=feed)

    def place(opts=undefined, *_):
        frame, contacts, open, feed = opts.frame, opts.contacts, opts.open, opts.feed
        update(frame)
        for i in range(2):
            j = contacts[i]
            g = grips[i]
            axis = K.V().subVectors(frame.path[j + 1], js_at(frame.path, j - 1)).normalize()
            cross = K.V().crossVectors(axis, K.V(0, 1, 0)).normalize()
            frame.path[j].toArray(g.origin)
            axis.toArray(g.y)
            cross.toArray(g.x)
            cross.cross(axis).toArray(g.z)
            g.closed = js_at(open, i) == 0
            g.guiding = g.closed and feed[i] > 0

    def apply(time, *_):
        state = sample(time)
        place(state)
        return figure.applyPose(state.pose)

    place(sample(depart))
    return freeze_data(Obj(figure=figure, root=root, cleat=cleat, line=line, rope=line, anchors=anchors, grips=grips,
        depart=depart, arrive=arrive, duration=duration, pose=lambda time=undefined, *_: sample(time).pose,
        apply=apply))

