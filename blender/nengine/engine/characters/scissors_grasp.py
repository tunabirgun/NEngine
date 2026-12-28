# SPDX-License-Identifier: MIT
# Translated from src/characters/scissors_grasp.js. Do not edit.
"""NEngine Scissors Grasp

Thumb and ring finger through the rings of a pair of scissors, forefinger and middle finger along the shank. The
thumb alone opens and shuts them.
"""
import math
from ..js import Float64Array, Obj, RangeError, default, div, fields, freeze_data, get, undefined
from ..core import three as T
from ..core.math import DEG
from .disc_grasp import leastSquares
from .hand_model import (HAND_FORM, clampHandJoints, createHandFrame, createHandJoints, handShapeFromJoints,
    solveHandFrame)

def fitScissorsGrasp(scissors, opts=undefined):
    """`scissors` from `library.createHairScissors()`. `angles`: the smallest and the widest angle between the blades that
    will be used, in radians. `lead`: where the blades point in the hand, 0 along the fingers to 90 towards the thumb
    side, in degrees.

    Returns `{ shut, wide, place, turn, miss }`: hand shapes for both angles, place and turn of the half with the
    finger ring in the hand (right hand, metres of a person of 1.768 m), and how far the middles of the rings are from
    the bones that go through them, in stage metres. The contact of both shapes is the middle of the finger ring.
    """
    figure, angles, lead = fields(opts, figure=None, angles=[0.05, 0.45], lead=50)
    info = get(get(scissors, "userData"), "info")
    if get(info, "kind") != "hair_scissors":
        raise RangeError("fitScissorsGrasp: expected scissors from createHairScissors")
    scale = default(get(figure, "scale"), 1)
    form = default(get(get(get(get(figure, "arms"), 0), "rig"), "form"), HAND_FORM)
    frame = createHandFrame(form)
    q = createHandJoints()
    rest = [18, 30, 8, 18, 22, -2, 34, 20, 34, 0, 44, 26, 46, 0, 52, 30, 50, 0, 50, 30, 10]
    finger = 3
    def V(*_):
        return T.Vector3()
    e, m, c, axis, p, d = T.Euler(), T.Quaternion(), V(), V(), V(), V()
    halfTurn = T.Quaternion()
    Y = T.Vector3(0, 1, 0)
    MM = 1000
    # Joints of the thumb and of the finger in the ring, then place and turn of the scissors.
    start = [*[rest[i] * DEG for i in [0, 1, 2, 3]], *[rest[finger * 4 + k] * DEG for k in [0, 1, 2, 3]], 0.01, -0.035,
        0.085, 0, (90 - lead) * DEG, -0.4]
    angle = angles[0]
    known = None
    read = Obj(miss=[0, 0], centre=[0, 0, 0])
    def toBone(digit, at):
        """Distance of a point to a digit's bone, and how far along its last two parts it is."""
        best = Obj(gap=math.inf)
        for seg in [1, 2]:
            o = digit * 12 + 3 * seg
            p.set(frame.points[o], frame.points[o + 1], frame.points[o + 2])
            d.set(frame.points[o + 3], frame.points[o + 4], frame.points[o + 5]).sub(p)
            l = d.length()
            d.divideScalar(l)
            u = c.copy(at).sub(p).dot(d)
            off = c.addScaledVector(d, -u)
            past = max(0, -u, u - l)
            gap = math.hypot(off.length(), past)
            if gap < best.gap:
                best = Obj(gap=gap, off=off.toArray(), past=past, along=seg - 1 + div(u, l), dir=d.toArray())
        return best

    def residuals(v, *_):
        for i in range(21):
            q[i] = rest[i] * DEG
        for i in range(4):
            q[i] = v[i]
            q[finger * 4 + i] = default(known, v)[4 + i]
        asked = Float64Array(q)
        clampHandJoints(q)
        out = []
        for i in range(20):
            out.append(20 * (asked[i] - q[i]))
        for i in range(8):
            out.append((4 if i == 2 else 0.7) * (v[i] - start[i]))  # the root of the thumb moves, not its middle joint
        solveHandFrame(q, frame)
        s = default(known, v)
        m.setFromEuler(e.set(s[11], s[12], s[13], "YXZ"))
        out.extend([1.5 * (s[11] - start[11]), 2.5 * (s[12] - start[12]), 1.0 * (s[13] - start[13])])
        # The half with the finger ring carries the frame; the other one turns against it.
        for k, digit in [[0, finger], [1, 0]]:
            axis.fromArray(info.rings[k]).divideScalar(scale)
            if k:
                axis.applyQuaternion(halfTurn.setFromAxisAngle(Y, info.half(1, angle) - info.half(0, angle)))
            axis.applyQuaternion(m).add(d.set(s[8], s[9], s[10]))
            at = axis.clone()
            b = toBone(digit, at)
            read.miss[k] = b.gap
            if not k:
                read.centre = at.toArray()
            w = 0 if known and not k else 1
            out.extend([*[w * MM * x for x in b.off], w * MM * b.past, w * 1.2 * (b.along - (1.35 if k else 1.25))])
            # The digit goes through the ring, not along it.
            through = abs(p.set(*b.dir).dot(d.copy(Y).applyQuaternion(m)))
            out.append(w * 3 * max(0, 0.75 - through))
        return out

    v = [*start]
    leastSquares(residuals, v, 120)
    residuals(v)
    place = v[8:11]
    turn = T.Quaternion().setFromEuler(T.Euler(v[11], v[12], v[13], "YXZ"))
    contact = [*read.centre]
    miss = [read.miss[0], read.miss[1]]
    shut = handShapeFromJoints(q, contact)
    known = [*v]
    w = [*v]
    middle = []
    for f in [0.5, 1]:
        angle = angles[0] + f * (angles[1] - angles[0])
        leastSquares(residuals, w, 80)
        residuals(w)
        miss.append(read.miss[1])
        middle.append(handShapeFromJoints(q, contact))
    return freeze_data(Obj(shut=shut, half=middle[0], wide=middle[1], angles=freeze_data([*angles]),
        place=freeze_data(place), turn=turn, contact=freeze_data(contact), miss=freeze_data([x * scale for x in miss]),
        lead=lead))

