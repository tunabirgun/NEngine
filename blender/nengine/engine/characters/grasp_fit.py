# SPDX-License-Identifier: MIT
# Translated from src/characters/grasp_fit.js. Do not edit.
"""Plan-time fitting of the single-hand GRASP types. No history is kept by the solver."""
import math
from ..js import (Float64Array, Obj, RangeError, default, div, freeze_data, get, includes, is_finite,
    length as js_length, merge, nil, slice_of, undefined)
from . import hand_grasp as _hand_grasp
from . import disc_grasp as _disc_grasp
from ..core.math import DEG
from .hand_model import (HAND_FORM, clampHandJoints, createHandFrame, digitGap, handShapeFromJoints, palmGap,
    solveHandFrame)
from .grasp_types import graspType, selectGrasp

def unit(a, *_):
    n = math.hypot(*a)

    return [div(v, n) for v in a]

def cross(a, b=undefined, *_):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

def add(a=undefined, b=undefined, k=undefined, *_):
    return [v + b[i] * k for i, v in enumerate(a)]

def dimension(n):
    if not is_finite(n) or n <= 0:
        raise RangeError("Grasp dimensions must be finite and positive")
    return n

def seedFor(profile, spec, scale, form):
    id, geometry = profile.id, profile.geometry
    flat = geometry == "prism" or geometry == "sheet" or geometry == "key"
    radius = dimension((profile.aperture if nil(spec.diameter) else spec.diameter) / 2 if nil(spec.radius)
        else spec.radius)
    length = dimension(js_length(profile) if nil(js_length(spec)) else js_length(spec))
    thickness = dimension((radius * 2 if flat else length) if nil(spec.thickness) else spec.thickness)
    width = dimension((0.12 if geometry == "sheet" else 0.04 if geometry == "key" else 0.01 if id == 24 else 0.034)
        if nil(spec.width) else spec.width)
    opts = Obj(form=form, scale=scale, radius=radius, half=length / 2)
    seed = object_ = undefined
    if geometry == "disk" and id == 24:
        if div(radius, scale) > 0.006 and div(thickness, scale) > 0.001 and div(thickness, scale) < 0.04:
            coin = _disc_grasp.fitDiscGrasp(Obj(radius=div(radius, scale), thickness=div(thickness, scale)))
            seed = merge(coin, grip=freeze_data(Obj(along=coin.object.axis, palm=freeze_data(coin.toPalm))))
        else:
            seed = _hand_grasp.fitPinchGrasp(merge(opts, thickness=2 * radius, size=[2 * radius, thickness]))
            object_ = _hand_grasp.graspCylinder(Obj(center=seed.object.center, axis=seed.grip.along, radius=div(radius,
                scale), half=div(thickness, 2 * scale)))
    elif flat:
        style = "lateral" if id == 16 else "precision" if id in (9, 24,) else "chuck" if id == 8 else "book"
        edge = geometry == "sheet"
        seed = _hand_grasp.fitPinchGrasp(merge(opts, thickness=thickness, style=style, size=[width, length], edge=edge,
            offset=max(0, width / 2 - (0.046 if id == 30 else 0.032 if id == 18 else 0.019)) if edge else 0))
    elif id == 21:
        seed = _hand_grasp.fitPinchGrasp(merge(opts, thickness=radius * 2, size=[0.025, length], style="chuck"))
        object_ = _hand_grasp.graspCylinder(Obj(center=seed.object.center, axis=seed.grip.along, radius=div(radius,
            scale), half=div(length, 2 * scale)))
    elif geometry == "pen":
        seed = _hand_grasp.fitTripodGrasp(merge(opts, half=max(length / 2, 0.04), tip=min(0.034,
            length / 2) if nil(spec.tip) else spec.tip))
    elif id == 23:
        seed = _hand_grasp.fitScissorGrasp(opts)
    elif id == 29:
        seed = _hand_grasp.fitPinchGrasp(merge(opts, thickness=2 * radius, style="lateral", size=[0.03, length]))
        object_ = _hand_grasp.graspCylinder(Obj(center=seed.object.center, axis=seed.grip.along, radius=div(radius,
            scale), half=div(length, 2 * scale)))
    elif geometry == "sphere" or geometry == "disk":
        if profile.kind == "precision" and id != 12 and id != 13:
            style = "precision" if id == 33 else "chuck"
            seed = _hand_grasp.fitPinchGrasp(merge(opts, thickness=min(0.052 * scale, radius * 2), style=style))
        else:
            seed = _hand_grasp.fitSphereGrasp(merge(opts, seat=0.099 if id == 12 or id == 13 else 0.089 if id == 28
                else 0.085 if id == 26 else 0.079))
        center = seed.object.center
        object_ = _hand_grasp.graspSphere(Obj(center=center, radius=div(radius,
            scale))) if geometry == "sphere" else _hand_grasp.graspCylinder(Obj(center=center, axis=[0, 1, 0],
            radius=div(radius, scale), half=div(thickness, 2 * scale)))
    else:
        hook = id == 15 or id == 4
        seed = _hand_grasp.fitCylinderGrasp(merge(opts, tilt=14 if id == 5 else -12 if id == 17 else 0,
            thumb="rest" if hook else "wrap", thumbSeed=[8, 18, 4, 10] if hook else [0, 10, 0, 22] if div(radius,
            scale) < 0.019 else undefined, seat=0.082 if id == 5 else 0.093 if id == 31 else undefined,
            across=0.019 if id == 31 else 0))
    q = Float64Array(seed.shape.joints)
    def set_(d=undefined, a=undefined, b=undefined, c=undefined, spread=undefined, *_):
        if d == 0:
            q.set([a * DEG, b * DEG, c * DEG, spread * DEG])
        else:
            q.set([a * DEG, spread * DEG, b * DEG, c * DEG], d * 4)
    # Free fingers follow their neighbours without being recruited as contacts.
    if id in (7, 14, 26, 27, 28, 31, 33,):
        for d in range(2, 4 + 1):
            if not includes(profile.active, d):
                set_(d, 10 if id == 31 else 38 + 4 * d, 16 if id == 31 else 56 + 3 * d, 10 if id == 31 else 40, 4)
    if id == 4:
        set_(0, 0, 13, 3, 5)
    if id == 5:
        set_(0, 0, 16, 10, 14)
    if id == 15:
        set_(0, 4, 13, 6, 12)
    if id == 17:
        set_(1, 8, 9, 6, 9)
    if id == 18 or id == 22 or id == 30:
        for d in range(1, 4 + 1):
            set_(d, 36 if id == 30 else 23, 6 if id == 22 else 18, 4 if id == 22 else 10,
                0 if id == 22 else 6 if d == 4 else 2)
    if id == 19:
        for d in range(1, 4 + 1):
            set_(d, 31, 56, 44, 2)
    if id == 21:
        set_(1, 24, 31, 18, 3)
        set_(3, 56, 44, 29, 1)
    if id == 25:
        set_(0, 15, 7, 20, 19)
    if id == 32:
        set_(1, 13, 18, 9, 5)
        set_(0, 7, 11, 14, 12)
    if id == 33:
        set_(1, 25, 22, 11, 1)
    return Obj(seed=seed, q=clampHandJoints(q), object=object_ or seed.object)

# Solve for the joint angles and for the object's seat together. Keep free
# digits out of the solid, preserve the chosen posture, respect joint limits,
# and penalise contact on a proximal segment for a fingertip hold.
def settle(profile=undefined, q=undefined, shape=undefined, form=undefined, *_):
    frame = createHandFrame(form)
    center = slice_of(shape.center)
    object_ = merge(shape, center=center)
    active = profile.active
    seed = [*q, *center]
    v = seed[:]

    def residual(x, *_):
        for j in range(21):
            q[j] = x[j]
        clampHandJoints(q)
        for i in range(3):
            center[i] = x[21 + i]
        solveHandFrame(q, frame)
        e = []
        for j in range(21):
            e.extend([(x[j] - seed[j]) * (6 if j == 20 else 1.4), (x[j] - q[j]) * 22])
        for i in range(21, 24):
            e.append((x[i] - seed[i]) * 170)
        for d in range(5):
            gap = _hand_grasp.graspGap(frame, d, object_)
            loaded = includes(active, d)
            e.append(3200 * min(0, gap - 0.00015))
            if loaded:
                e.append(1600 * (gap - _hand_grasp.GRASP_CLEARANCE))
                if profile.opposition == "pad" and profile.id != 22:
                    e.append(260 * max(0, _hand_grasp.graspGap(frame, d, object_, 2) - 0.00065))
            else:
                e.append(380 * min(0, gap - 0.002))
            for i in range(d):
                e.append(3300 * min(0, digitGap(frame, d, i) - 0.0001))
            e.append(3300 * min(0, palmGap(frame, d, q) - 0.0001))
            if d:
                e.append(1.25 * (q[d * 4 + 3] - 0.66 * q[d * 4 + 2]))
        return e

    _disc_grasp.leastSquares(residual, v, 48)
    residual(v)
    gaps = freeze_data([_hand_grasp.graspGap(frame, d, object_) for d in [0, 1, 2, 3, 4]])
    return Obj(object=freeze_data(merge(object_, center=freeze_data(center))), gaps=gaps)

def fitGraspType(type_, spec=undefined):
    """Fit once per object, then place the returned fit on its live anchor each frame."""
    if spec is undefined:
        spec = Obj()
    scale = dimension(default(get(spec.figure, "scale"), 1) * default(get(get(spec.figure, "dims"), "handScale"),
        1) if nil(spec.scale) else spec.scale)
    profile = selectGrasp(merge(spec, scale=scale)) if nil(type_) else graspType(type_)
    form = default(get(get(get(get(spec.figure, "arms"), 0), "rig"), "form") if nil(spec.form) else spec.form,
        HAND_FORM)
    src = seedFor(profile, spec, scale, form)
    seed, q, original = src.seed, src.q, src.object
    src_2 = settle(profile, q, original, form)
    object_, gaps = src_2.object, src_2.gaps
    contact = add(object_.center, add(seed.shape.contact, seed.object.center, -1), 1)
    shape = handShapeFromJoints(q, contact, spec)
    grip = seed.grip
    if object_.kind == "cylinder" and original != seed.object:
        along = object_.axis
        tangent = [0, 1, 0] if abs(along[1]) < 0.9 else [0, 0, -1]
        grip = freeze_data(Obj(along=along, palm=freeze_data(unit(cross(along, cross(tangent, along))))))
    return freeze_data(Obj(profile=profile, shape=shape, object=object_, gaps=gaps, grip=grip))

