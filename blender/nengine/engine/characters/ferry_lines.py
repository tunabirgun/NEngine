# SPDX-License-Identifier: MIT
# Translated from src/characters/ferry_lines.js. Do not edit.
import math
from ..js import (JsTypeError, Obj, RangeError, at as js_at, div, every, fields, freeze_data, get, is_finite, length,
    nil, power, truthy, undefined)
from ..core import three as T
from ..core.math import clamp, DEG, glide
from ..library.mooring_line import createMooringLine
from .figures import blendHandShape, clonePose
from .hand_grasp import fitCylinderGrasp
from .hand_model import createHandPose

# Draw, check, reach for another bite with the lead hand, then move the tail
# hand up. Times describe a seven-second take and stretch with the action.
pulls = [Obj(start=1.12, check=1.83, change=2.40, ready=2.98, draw=0.27), Obj(start=3.02, check=3.73, change=4.34,
    ready=4.88, draw=0.29), Obj(start=4.94, check=5.56, change=6.10, ready=6.72, draw=0.21)]
radius = 0.024
initialLength = 4.72  # metres from the inner turn to the centre of the stance

def stroke(t, *_):
    grip = [-0.032, 0.303]
    open = [0, 0]
    feed = 0
    load = 0
    tension = 0
    for item in pulls:
        start, check, change, ready, draw = item.start, item.check, item.change, item.ready, item.draw
        pull = glide(start, check, t)
        feed += draw * pull
        load += glide(start - 0.15, check - 0.09, t) - glide(change - 0.14, ready, t)
        tension += glide(start, check - 0.04, t) - glide(check + 0.08, change + 0.22, t)
        for i in range(2):
            # Check the new grip under both hands before the other hand opens.
            a = check if i else change + 0.045
            b = change - 0.045 if i else ready
            open[i] += glide(a, a + 0.17, t) - glide(b - 0.17, b, t)
            grip[i] += draw * (glide(a + 0.09, b - 0.09, t) - pull)
    return Obj(grip=grip, open=open, feed=feed, load=load, tension=tension)

def planFerryLines(K, figure, opts=undefined):
    """Recover slack through a fairlead, staying to one side of the coil.
    Times are seconds. The worker faces +Z at zero yaw on the figure's parent.
    Supply a moving Object3D or a point [x,y,z] in that parent's metres, off to
    the worker's +X. The default outlet is [2.85, 0.53, 0.76] in worker space.
    Allow a clear patch of deck extending 1.25 m to -X for the coil.
    Update the vessel before apply(t). pose(t) samples just the figure.
    The live grips on the line are ordered right (tail), left (lead).
    """
    x, y, z, yaw, lead, depart, arrive = fields(opts, x=0, y=0, z=0, yaw=0, lead=undefined, depart=0, arrive=7)
    stage = get(get(figure, "root"), "parent")
    if not stage or (undefined if nil(figure.arms) else length(figure.arms)) != 2 or not all(get(arm.rig,
            "articulated") for arm in figure.arms):
        raise JsTypeError("A deckhand needs a parent and hands: 'articulated'")
    if not every([x, y, z, yaw, depart, arrive], is_finite) or arrive <= depart:
        raise RangeError("Expected a finite placement and increasing times")
    if lead is not undefined and not get(lead, "isObject3D") and not (isinstance(lead,
            list) and len(lead) == 3 and every(lead, is_finite)):
        raise JsTypeError("Expected a fairlead object or a finite [x, y, z] point")

    scale = figure.scale
    rest = figure.restPose(Obj(x=x, y=y, z=z, yaw=yaw), Obj(posture="standing"))
    origin = K.V(x, y, z)
    forward = T.Quaternion().setFromAxisAngle(K.V(0, 1, 0), yaw)
    def toStage(p):
        return p.applyQuaternion(forward).add(origin)
    toLocal = forward.clone().invert()
    along = K.V(1, 0, 0)
    handScale = scale * figure.dims.handScale
    tilt = 16
    shape = fitCylinderGrasp(Obj(figure=figure, scale=handScale, tilt=tilt, radius=radius)).shape
    loose = createHandPose(Obj(thumb=[0, 44, 0, 0], index=[18, 22, 10, -3], middle=[20, 25, 15], ring=[22, 26, 15, 2],
        little=[13, 22, 14, 4], arch=8, contact=shape.contact))
    wrists = [T.Quaternion().setFromAxisAngle(K.V(0, 1, 0), side * tilt * DEG) for side in [1, -1]]
    tailSpread = 0.31 + 0.6 * clamp(figure.build - 1, 0, 0.16)
    for i in range(2):
        side = 1 if i else -1
        foot = rest.feet[i]
        foot.pos = toStage(K.V(side * 0.194, 0, side * 0.105).multiplyScalar(scale)).toArray()
        foot.yaw = yaw + side * 0.21

    def sample(time, *_):
        if not is_finite(time):
            raise RangeError("Expected finite time")
        t = div((time - depart) * 7, arrive - depart)
        src = stroke(t)
        grip, open, feed, load, tension = src.grip, src.open, src.feed, src.load, src.tension
        work = glide(0.11, 1.03, t) - glide(5.97, 6.89, t)
        reach = glide(0.26, 0.95, t) - glide(6.28, 6.97, t)
        watch = glide(0, 0.63, t) - glide(6.33, 6.91, t)
        breath = math.sin(1.86 * time + 0.42)
        p = clonePose(rest)
        p.hips.dx = (0.045 * work - 0.111 * load + 0.006 * breath) * scale
        p.hips.dy -= (0.029 + 0.049 * work - 0.034 * load) * scale
        p.hips.dz = -(0.012 + 0.018 * work + 0.022 * load) * scale
        p.hips.yaw = 0.08 * work - 0.15 * load
        p.hips.pitch = 0.055 * work - 0.04 * load
        p.spine.pitch = 0.051 + 0.20 * work - 0.175 * load + 0.009 * breath
        p.spine.yaw = 0.08 + 0.11 * work - 0.36 * load
        p.spine.roll = -0.05 * work + 0.102 * load
        p.chestLift = 0.0023 * scale * breath
        p.head.pitch = 0.11 + 0.31 * watch - 0.14 * tension + 0.032 * breath
        p.head.yaw = 0.49 - 0.43 * watch + 0.23 * open[1] - 0.25 * open[0] + 0.046 * breath

        # A common work plane keeps both power grips coaxial. Positive slope
        # brings the incoming part higher, reversing as the tail is lifted.
        axis = K.V(1, 0.10 + 0.16 * (1 - work) - 0.23 * load, 0.14 * work - 0.19 * load).normalize()
        center = K.V(0, 0.884 + 0.053 * work + 0.131 * load + 0.006 * breath, 0.316 + 0.126 * work - 0.087
            * load).multiplyScalar(scale)
        contacts = [center.clone().addScaledVector(axis, d * scale) for d in grip]
        turn = forward.clone().multiply(T.Quaternion().setFromUnitVectors(along, axis))
        # Raise the returning hand above the line before crossing it. The lead
        # hand stays on the line during both the initial reach and the last release.
        open[0] = max(open[0], 1 - glide(0.95, 1.11, t) + glide(6.145, 6.3, t))
        for i in range(2):
            open[i] = clamp(open[i])
            h = p.hands[i]
            w = 1 if i else reach
            pitch = 0.105 - 0.29 * load + 0.045 * open[i]
            wrist = turn.clone().multiply(T.Quaternion().setFromAxisAngle(along, pitch)).multiply(wrists[i])
            # Ease the thumb back before lifting the palm past the rope's crown.
            at = toStage(contacts[i].clone()).add(K.V(0, 0.082 * power(open[i], 1.5),
                -0.016 * open[i]).multiplyScalar(handScale).applyQuaternion(wrist))
            arc = math.sin(math.pi * w)
            h.pos = K.V(*h.pos).lerp(at, w).add(K.V(-0.098 * (1 - w) - 0.035 * arc, 0.105 * arc,
                0).multiplyScalar(scale).applyQuaternion(forward)).toArray()
            h.elbowCarry = 1
            h.swivel = h.elbowSpread = 0.12 if i else tailSpread
            h.roll *= 1 - w
            h.quat = wrist.toArray()
            h.hold = w
            h.shape = blendHandShape(h.shape, blendHandShape(shape, loose, open[i]), w)
        # Let the tail hang closer to the supporting hand when the other arm
        # returns to the side. The remaining grip keeps the same material mark.
        free = 0.19 * (1 - reach)
        contacts[0].addScaledVector(axis, free * scale)
        return Obj(pose=p, contacts=contacts, axis=axis, open=open, paid=initialLength + (feed + grip[0] + free)
            * scale, tension=tension)

    rope = createMooringLine(K, stage, Obj(radius=radius, scale=scale))
    line = rope.mesh
    line.position.copy(origin)
    line.quaternion.copy(forward)
    grips = [Obj(node=line, name="lead" if i else "tail", origin=[], x=[], y=[], z=[], radius=radius,
        length=0.15 * scale, handPose="handle_grip", closed=False) for i in [0, 1]]
    fairlead = K.V()

    def updateLine(frame):
        if get(lead, "isObject3D"):
            stage.worldToLocal(lead.getWorldPosition(fairlead))
        elif truthy(lead):
            fairlead.fromArray(lead)
        if truthy(lead):
            fairlead.sub(origin).applyQuaternion(toLocal)
        else:
            fairlead.set(2.85, 0.53, 0.76)
        rope.update(frame, fairlead)
        for i in range(2):
            g = grips[i]
            frame.contacts[i].toArray(g.origin)
            frame.axis.toArray(g.y)
            cross = K.V().crossVectors(frame.axis, K.V(0, 1, 0)).normalize()
            cross.toArray(g.x)
            cross.cross(frame.axis).toArray(g.z)
            g.closed = js_at(frame.open, i) == 0

    def apply(time, *_):
        frame = sample(time)
        updateLine(frame)
        return figure.applyPose(frame.pose)

    updateLine(sample(depart))
    return freeze_data(Obj(figure=figure, line=line, grips=grips, depart=depart, arrive=arrive,
        pose=lambda time=undefined, *_: sample(time).pose, apply=apply))

