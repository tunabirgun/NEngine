# SPDX-License-Identifier: MIT
# Translated from src/characters/ferry_dispatch.js. Do not edit.
import math
from ..js import JsTypeError, Obj, RangeError, every, fields, get, is_finite, merge, nil, put, take, undefined
from ..core import three as T
from ..core.math import glide
from ..library.anchors import tagAnchors
from .figures import resolveHandShape
from .prop_choreography import (comfortSpin, createHold, createScore, mouthKey, placeKey, poseKey, rootSpace)

def handheld(K, stage):
    radio = K.dynamic(stage, "MarineRadio")
    charcoal = K.mat("#243039", 0.56)
    rubber = K.mat("#181E23", 0.83)
    lamp = K.mat("#D65035", 0.25, 0.01, Obj(unique=True, emissive="#F43A1C", emissiveIntensity=0))
    K.roundedBox(radio, charcoal, 0, 0.009, 0, 0.052, 0.154, 0.047, Obj(radius=0.019, segments=5))
    K.roundedBox(radio, rubber, 0, -0.059, 0, 0.053, 0.026, 0.048, Obj(radius=0.009))
    K.cyl(radio, rubber, -0.014, 0.094, 0, 0.008, 0.027, 14)
    K.cyl(radio, rubber, -0.014, 0.171, 0, 0.0046, 0.137, 14, 0.0031)
    K.cyl(radio, charcoal, 0.011, 0.092, 0, 0.008, 0.02, 16)
    K.roundedBox(radio, rubber, -0.026, 0.034, 0, 0.007, 0.029, 0.017)
    for i in range(6):
        K.box(radio, rubber, 0, 0.04 + 0.005 * i, -0.0234, 0.032, 0.002, 0.002)
    led = K.egg(radio, lamp, 0.015, 0.071, -0.021, 0.0035, 0.0035, 0.0027)
    mic = K.anchor(radio, "Microphone", 0, 0.056, -0.024)
    tagAnchors(radio, Obj(grips=Obj(node=radio, y=[0, 1, 0], z=[-1, 0, 0], radius=0.026, length=0.103, role="operate",
        hands=1, handPose="handle_grip")))
    return Obj(radio=radio, mic=mic, led=led)

# TRT Haber, İstanbul Boğazı'nın emekçileri, 00:59 and 01:37–01:45.
# The radio goes in front of the mouth. The free arm opens low toward the
# boarding lane after the exchange, then returns to the worker's side.
def planFerryDispatch(K, figure, opts=undefined):
    x, y, z, yaw, hand = fields(opts, x=0, y=0, z=0, yaw=0, hand=0)
    stage = get(get(figure, "root"), "parent")
    if not stage or not (not nil(figure.arms) and all(get(a.rig, "articulated") for a in figure.arms)):
        raise JsTypeError("Expected an articulated deck worker")
    if not every([x, y, z, yaw], is_finite) or not hand in (0, 1,):
        raise RangeError("Bad dispatch pose")
    src = handheld(K, stage)
    radio, mic, led = src.radio, src.mic, src.led
    base = figure.restPose(Obj(x=x, y=y, z=z, yaw=yaw), Obj(posture="standing"))
    s = figure.scale
    side = 1 if hand else -1
    space = rootSpace(base, hand)
    free = rootSpace(base, 1 - hand)
    grip = createHold(figure, hand, radio)
    yawQ = T.Quaternion().setFromAxisAngle(K.V(0, 1, 0), yaw)
    def tilt(pitch, roll):
        return T.Quaternion().setFromEuler(T.Euler(pitch, 0, roll * side, "YXZ"))
    speak = tilt(-0.17, 0.11)
    target = K.V(side * 0.079 * s, -0.071 * s, 0.101 * s + 0.093).sub(mic.position.clone().applyQuaternion(speak))
    def keys(spin=undefined, *_):
        grip.setSpin(spin)
        return [placeKey(grip, space.point(0.261 * s, 0.982 * s, 0.223 * s), tilt(1.14, 0.086).premultiply(yawQ)),
            mouthKey(grip, Obj(position=target, quaternion=speak))]
    best = comfortSpin(figure, base, hand, keys, Obj(spins=[i * math.pi / 10 for i in range(20)], body=True))
    ready, call = take([merge(k, swivel=best.swivel) for k in keys(best.spin)], 2)
    from_ = [None, None]
    put(from_, hand, ready)
    score = createScore(figure, base, Obj({"from": from_}))
    rest = score.keyOf(1 - hand)
    score.prop(radio, 0, Obj(hold=grip))
    score.move(hand, call, Obj(at=0.48, duration=1.04, ahead=0.105, out=0.047))
    score.wait(hand, 1.79)
    score.move(hand, ready, Obj(duration=1.13, ahead=0.092, out=0.063))
    guide = poseKey(free.point(0.595 * s, 1.024 * s, 0.255 * s), free.dir(0.91, -0.36, 0.28), free.dir(-0.31, -0.13,
        0.88), Obj(shape=resolveHandShape("relaxed"), swivel=0.33))
    score.move(1 - hand, guide, Obj(at=4.31, duration=0.81, ahead=0.077))
    score.wait(1 - hand, 0.92)
    score.move(1 - hand, rest, Obj(duration=0.88, ahead=0.047))
    score.body("head.yaw", 0.18 * side, 0.05, 0.83)
    score.body("head.yaw", 0.04 * side, 1.05, 1.58)
    score.body("head.pitch", 0.088, 0.68, 1.57)
    score.body("head.pitch", 0, 3.06, 3.72)
    score.body("head.yaw", -0.46 * side, 3.62, 4.71)
    score.body("spine.yaw", -0.143 * side, 3.99, 5.08)
    score.body("hips.dx", -0.031 * side * s, 4.06, 5.12)
    score.body("hips.dx", 0, 5.91, 6.94)
    score.body("head.yaw", 0, 5.79, 6.71)
    score.body("spine.yaw", 0, 6.01, 6.95)
    score.mark("transmit", 1.63, 1.51)
    score.mark("directPassengers", 4.31, 2.61)
    def fn(t=undefined, *_):
        led.material.emissiveIntensity = 2.8 * (glide(1.57, 1.63, t) - glide(3.14, 3.22, t))
    score.drive(radio, fn)
    plan = score.finish("ferryDispatch", Obj(duration=7.25))
    def check(t, *_):
        if not is_finite(t):
            raise RangeError("Expected finite time")
        return t
    return Obj(radio=radio, mic=mic, led=led, duration=plan.duration, events=plan.events, pose=lambda t=undefined,
        *_: plan.at(check(t)), apply=lambda t, *_: plan.apply(check(t)))

