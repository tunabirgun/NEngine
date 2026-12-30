# SPDX-License-Identifier: MIT
# Translated from src/characters/ferry_cast.js. Do not edit.
import math
from ..js import (JsTypeError, Obj, RangeError, div, every, fields, freeze_data, get, is_finite, length, nil, power,
    truthy, undefined)
from ..core import three as T
from ..core.math import clamp, DEG, glide, lerp
from ..library.mooring_eye import bearingRadius, createMooringEye, eyeRadius, gripOffset
from .figures import blendHandShape, clonePose
from .hand_grasp import fitCylinderGrasp
from .hand_model import createHandPose

release = 3.46

# Match the mushroom head, flared foot and neck anchor on the ferry pier.
def makeBollard(K, stage, at, yaw):
    base = K.anchor(stage, "mooringPost")
    base.position.copy(at)
    base.rotation.y = yaw
    K.roundedBox(base, K.m.castIron, 0, 0.032, 0, 0.54, 0.064, 0.43, Obj(radius=0.021, segments=1))
    K.lathe(base, K.m.castIron, [[0, 0.06], [0.17, 0.06], [0.137, 0.104], [0.118, 0.315], [0.217, 0.355], [0.22, 0.4],
        [0.183, 0.434], [0, 0.448]])
    for x in [-0.212, 0.212]:
        for z in [-0.156, 0.156]:
            K.cyl(base, K.m.steel, x, 0.072, z, 0.023, 0.026, 6)
    return K.anchor(base, "bollard", 0, 0.258, 0)

def planFerryCast(K, figure, opts=undefined):
    """Swing a spliced eye over a pier bollard and let the ferry draw it tight.
    Placement is in the figure parent's metres, facing +Z at yaw zero. The
    default post is 0.96 m ahead. To use a pier's bollards[i] instead, stand
    that distance behind its neck anchor, on the same deck. The standing part
    runs on to lead (an Object3D or [x,y,z] in the parent, beyond the post).
    Update moving anchors before apply(t). Times are seconds.
    """
    x, y, z, yaw, depart, arrive, bollard, lead = fields(opts, x=0, y=0, z=0, yaw=0, depart=0, arrive=6,
        bollard=undefined, lead=undefined)
    stage = get(get(figure, "root"), "parent")
    if not stage or (undefined if nil(figure.arms) else length(figure.arms)) != 2 or not all(get(a.rig,
            "articulated") for a in figure.arms):
        raise JsTypeError("A deckhand needs a parent and hands: 'articulated'")
    if not every([x, y, z, yaw, depart, arrive], is_finite) or arrive <= depart:
        raise RangeError("Expected a finite placement and increasing times")
    if bollard is not undefined and not get(bollard, "isObject3D"):
        raise JsTypeError("Expected a bollard neck anchor")
    if lead is not undefined and not get(lead, "isObject3D") and not (isinstance(lead,
            list) and len(lead) == 3 and every(lead, is_finite)):
        raise JsTypeError("Expected a fairlead object or a finite [x, y, z] point")

    duration = arrive - depart
    scale = figure.scale
    origin = K.V(x, y, z)
    up = K.V(0, 1, 0)
    along = K.V(1, 0, 0)
    forward = T.Quaternion().setFromAxisAngle(up, yaw)
    inverse = forward.clone().invert()
    def toStage(p):
        return p.applyQuaternion(forward).add(origin)

    def localPoint(anchor, out):
        if get(anchor, "isObject3D"):
            stage.worldToLocal(anchor.getWorldPosition(out))
        else:
            out.fromArray(anchor)
        return out.sub(origin).applyQuaternion(inverse)

    rest = figure.restPose(Obj(x=x, y=y, z=z, yaw=yaw), Obj(posture="standing"))
    handScale = scale * figure.dims.handScale
    tilt = 16
    closed = fitCylinderGrasp(Obj(figure=figure, scale=handScale, tilt=tilt, radius=eyeRadius)).shape
    loose = createHandPose(Obj(thumb=[0, 44, 0, 0], index=[18, 22, 10, -3], middle=[20, 25, 15], ring=[22, 26, 15, 2],
        little=[13, 22, 14, 4], arch=8, contact=closed.contact))
    wrists = [T.Quaternion().setFromAxisAngle(up, side * tilt * DEG) for side in [1, -1]]
    for i in range(2):
        side = 1 if i else -1
        rest.feet[i].pos = toStage(K.V(0.18 * side, 0, 0.126 * side).multiplyScalar(scale)).toArray()
        rest.feet[i].yaw += side * 0.12

    def sample(time, *_):
        if not is_finite(time):
            raise RangeError("Expected finite time")
        t = 6 * clamp(div(time - depart, duration))
        p = clonePose(rest)
        check = glide(0.57, 1.48, t) - glide(1.49, 2.39, t)
        load = glide(1.42, 2.32, t) - glide(2.39, 3.12, t)
        cast = glide(2.32, 3.55, t)
        recover = glide(3.88, 5.62, t)
        bend = glide(2.94, 3.74, t) - recover
        work = 1 - recover
        breath = math.sin(2.3 * t + 0.37)
        p.hips.dx = (0.047 * check - 0.062 * load + 0.031 * bend) * scale
        p.hips.dy -= (0.031 + 0.018 * work + 0.033 * load + 0.077 * bend) * scale
        p.hips.dz = (0.022 * check - 0.051 * load + 0.059 * bend) * scale
        p.hips.yaw = 0.086 * check - 0.125 * load
        p.hips.pitch = 0.04 * work + 0.084 * bend
        p.spine.pitch = 0.035 + 0.083 * work + 0.081 * check - 0.058 * load + 0.29 * bend + 0.007 * breath
        p.spine.yaw = 0.132 * check - 0.23 * load - 0.07 * bend
        p.spine.roll = -0.059 * check + 0.075 * load - 0.032 * bend
        p.chestLift = 0.0026 * breath * scale
        p.head.pitch = 0.17 + 0.16 * work - 0.14 * check - 0.16 * load + 0.174 * bend
        p.head.yaw = -0.21 * (1 - glide(0.11, 1.08, t)) - 0.15 * check + 0.23 * load + 0.19 * recover

        # The second hand joins the crown, checks its weight and swings back.
        # Continue the arms beyond release while the line falls independently.
        lift = glide(2.33, 3.08, t)
        lower = glide(3.04, 3.73, t)
        gather = 1 - glide(0, 1.02, t)
        center = K.V(0.043 * gather + 0.122 * check - 0.099 * load, 1.006 + 0.147 * check - 0.067 * load + 0.202 * lift
            - 0.362 * lower, 0.361 + 0.139 * check - 0.044 * load + 0.251 * cast).multiplyScalar(scale)
        turn = T.Quaternion().setFromEuler(T.Euler(0, 0.19 * check - 0.31 * load,
            0.42 * gather + 0.133 * work + 0.056 * check - 0.27 * load - 0.133 * cast, "YXZ"))
        wristTurn = forward.clone().multiply(turn).multiply(T.Quaternion().setFromAxisAngle(along,
            0.15 + 0.12 * load - 0.24 * lift + 0.26 * lower))
        open = [clamp(1 - glide(0.67, 0.9, t) + glide(3.27, release, t)), clamp(glide(3.32, release, t))]
        for i in range(2):
            side = 1 if i else -1
            h = p.hands[i]
            w = clamp((1 if i else glide(0.04, 0.68, t)) - glide(3.51 + i * 0.08, 5.08 + i * 0.16, t))
            wrist = wristTurn.clone().multiply(wrists[i])
            at = toStage(K.V(side * gripOffset, 0, 0).applyQuaternion(turn).add(center)).add(K.V(0,
                0.082 * power(open[i], 1.5), -0.016 * open[i]).multiplyScalar(handScale).applyQuaternion(wrist))
            arc = math.sin(math.pi * w)
            h.pos = K.V(*h.pos).lerp(at, w).add(K.V(side * (0.108 * (1 - w) + 0.059 * arc), 0.115 * arc,
                0).multiplyScalar(scale).applyQuaternion(forward)).toArray()
            h.elbowCarry = 1
            h.swivel = h.elbowSpread = 0.17 + 0.17 * load
            h.roll *= 1 - w
            h.quat = wrist.toArray()
            h.hold = w
            h.shape = blendHandShape(h.shape, blendHandShape(closed, loose, open[i]), w)
        return Obj(pose=p, t=t, center=center, turn=turn, open=open)

    if nil(bollard):
        bollard = makeBollard(K, stage, toStage(K.V(0, 0, 0.96)), yaw)
    rope = createMooringEye(K, stage)
    line, grips = rope.mesh, rope.grips
    line.position.copy(origin)
    line.quaternion.copy(forward)
    post = K.V()
    outlet = K.V()
    target = K.V()
    launch = sample(depart + duration * release / 6)

    def updateLine(opts):
        t, center, turn, open = opts.t, opts.center, opts.turn, opts.open
        localPoint(bollard, post)
        if truthy(lead):
            localPoint(lead, outlet)
        else:
            outlet.set(0, 0.6, 3.2)
        flight = max(0, t - release)
        tension = glide(3.84, 5.44, t)
        drift = glide(0, 0.29, flight)
        if flight > 0:
            bearing = math.atan2(outlet.x - post.x, outlet.z - post.z) * tension
            turn.setFromAxisAngle(up, bearing)
            target.set(0, -0.148, -lerp(0.28, bearingRadius, tension)).applyQuaternion(turn).add(post)
            center.lerpVectors(launch.center, target, drift)
            center.y = max(target.y, launch.center.y - 0.88 * scale * flight - 4.905 * flight * flight)
        # The far end follows each wrist reversal late. Flatten the opening
        # above the head before gravity seats the crown below the lip.
        swing = glide(0.85, 1.78, t) - glide(1.8, 2.65, t)
        send = glide(2.65, 3.52, t)
        incline = min(0.61 - 0.37 * swing - 0.67 * send, max(0, center.y - 0.54) / 0.79) * (1 - drift)
        bow = (0.46 - 0.21 * swing - 0.29 * send) * (1 - drift)
        spread = 0.4 + 0.3 * glide(0.29, 1.25, t) + 0.24 * swing + 0.3 * send
        # The heavier crown drops first. The distant splice is already carried
        # by the vessel as the two legs take the strain and rise off the plate.
        reach = math.hypot(outlet.x - post.x, outlet.z - post.z)
        slope = clamp(math.atan2(outlet.y - post.y + 0.09, reach), 0, 0.45)
        climb = glide(0.08, 0.39, flight) * (slope + 0.16 * (1 - glide(3.78, 4.32, t)))
        sag = 0.17 + 0.062 * swing - 0.065 * drift - 0.065 * tension
        rope.update(Obj(center=center, turn=turn, incline=incline, bow=bow, spread=spread, climb=climb, tension=tension,
            open=open, lead=outlet, sag=sag))

    def apply(time, *_):
        frame = sample(time)
        updateLine(frame)
        return figure.applyPose(frame.pose)

    updateLine(sample(depart))
    return freeze_data(Obj(figure=figure, line=line, rope=rope, grips=grips, bollard=bollard, depart=depart,
        arrive=arrive, duration=duration, pose=lambda t=undefined, *_: sample(t).pose, apply=apply))

