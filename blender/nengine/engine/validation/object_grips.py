# SPDX-License-Identifier: MIT
# Translated from src/validation/object_grips.js. Do not edit.
import math
from ..js import (JsTypeError, Obj, RangeError, default, div, freeze_data, get, includes, is_finite,
    length as js_length, max_pair, merge, min_, min_pair, nil, text, truthy, undefined)
from ..core import three as T
from ..characters.hand_grasp import (graspCylinder, graspDistance, graspGap, graspSlab, graspSphere, gripProfile,
    gripFingerCount, gripScale)
from ..characters.grasp_types import selectGrasp
from .proof import withChecked

DIGITS = freeze_data(["thumb", "index", "middle", "ring", "little"])

# Bring the live object into the evaluated hand. Reconstructing the object from
# the requested hand pose would make a detached wrist pass this check.
def localGrip(rig, anchor, profile, type_):
    anchor.node.updateWorldMatrix(True, False)
    rig.root.updateWorldMatrix(True, False)
    m = rig.root.matrixWorld.clone().invert().multiply(anchor.node.matrixWorld)
    s = m.getMaxScaleOnAxis()
    if not s > 0 or abs(div(m.determinant(), s * s * s) - 1) > 1e-5:
        raise RangeError("Grip anchors require a uniform positive scale")
    def mirror(v):
        v.x *= -rig.side
        return v
    def dir(a=undefined, *_):
        return mirror(T.Vector3().fromArray(a).transformDirection(m))
    p = mirror(T.Vector3().fromArray(anchor.origin).applyMatrix4(m))
    radius = anchor.radius * s
    length = js_length(anchor) * s
    shaft = anchor.x if anchor.kind == "ring" else anchor.z if anchor.kind == "crank" else anchor.y
    y = dir(shaft)
    x = dir(anchor.x)
    z = dir(anchor.z)
    object_ = undefined
    if get(type_, "geometry") == "sphere" or profile == "sphere":
        object_ = graspSphere(Obj(center=p.toArray(), radius=radius))
    elif type_ and type_.geometry in ("prism", "sheet", "key",):
        depth = ((0.12 if type_.geometry == "sheet" else 0.04 if type_.id == 16 else 0.01 if type_.id == 24 else 0.034)
            if nil(anchor.width) else anchor.width) * s
        if type_.geometry == "sheet":
            p.addScaledVector(z, -depth / 2)
        object_ = graspSlab(Obj(center=p.toArray(), normal=x.toArray(), axis=z.toArray(), size=[depth, length,
            (2 * anchor.radius if nil(anchor.thickness) else anchor.thickness) * s]))
    elif profile == "pinch" or profile == "chuck" or profile == "book" or profile == "lateral":
        depth = 0.12 * s if profile == "book" else 0.04 * s if profile == "lateral" else 2 * radius
        if profile == "book":
            p.addScaledVector(z, -depth / 2)
        object_ = graspSlab(Obj(center=p.toArray(), normal=x.toArray(), axis=z.toArray(), size=[depth, length,
            2 * radius]))
    elif profile == "palm" or profile == "press":
        object_ = graspSlab(Obj(center=p.addScaledVector(z, -0.005 * s).toArray(), normal=z.toArray(), axis=x.toArray(),
            size=[2 * radius, length, 0.01 * s]))
    else:
        half = length / 2
        if get(type_, "geometry") == "disk":
            half = (js_length(anchor) if nil(anchor.thickness) else anchor.thickness) * s / 2
        if profile == "tripod" or get(type_, "geometry") == "pen" and type_.id != 21:
            # The grip is near one end. Measure the shaft, including the segment
            # supported by the side of the middle finger behind the pinch.
            half = max_pair(half, 0.04 * s) if type_ else 0.07 * s
            p.addScaledVector(y, half - (min_pair(0.034 * s, length / 2) if type_ else 0.03 * s))
        object_ = graspCylinder(Obj(center=p.toArray(), axis=y.toArray(), radius=radius, half=half))
    return Obj(object=object_, s=s, x=x, y=y, z=z, p=p)

def auditObjectGrip(opts):
    """Validate a loaded grip after applyPose. Report gaps in stage metres."""
    figure, hand, anchor, profile = opts.figure, opts.hand, opts.anchor, opts.profile
    rig = get(get(get(figure, "arms"), hand), "rig")
    if not get(rig, "articulated") or not get(anchor, "node") or not (anchor.radius > 0 and js_length(anchor) > 0):
        raise JsTypeError("Expected an articulated hand and a dimensioned grip anchor")
    scale = gripScale(anchor, figure)
    handScale = figure.scale * default(figure.dims.handScale, 1)
    type_ = selectGrasp(merge(anchor,
        scale=scale)) if not nil(anchor.graspType) or anchor.gripShape or anchor.task else None
    profile = gripProfile(anchor, scale) if nil(got := default(get(type_, "name"), profile)) else got
    src = localGrip(rig, anchor, profile, type_)
    object_, y, p = src.object, src.y, src.p
    n = gripFingerCount(anchor, scale, profile)
    violations = []
    gaps = []
    v = T.Vector3()
    thumbSide = 0
    # The forward direction in the cross section is independent of wrist roll
    # and of the sign of the shaft axis, including a flipped left-hand hold.
    forward = T.Vector3(0, 0, 1).addScaledVector(y, -y.z).normalize()
    if profile == "sphere":
        # A ball has no shaft. The little finger wraps around its side, so use
        # the bisector of the two outer fingers in the palm plane.
        def ray(d, *_):
            return T.Vector3().fromArray(rig.frame.points, d * 12 + 3).sub(p).setY(0).normalize()
        forward.copy(ray(1)).add(ray(4)).normalize()
    for d in range(5):
        gap = graspGap(rig.frame, d, object_) * handScale
        id = text(figure.name) + "." + text(anchor.name if truthy(anchor.name) else hand) + "." + text(DIGITS[d])
        gaps.append(gap)
        required = includes(type_.active,
            d) if type_ else d == 1 if profile == "press" else False if profile == "palm" else d <= n and (d != 0
            or profile != "hook" and profile != "scissor")
        if not is_finite(gap) or gap < -0.001 or required and gap > 0.002:
            violations.append(Obj(code="GRIP_CONTACT", id=id, measured=gap, required=[-0.001,
                0.002 if required else None], message=id + " misses or penetrates the object"))
        if required and (profile == "wrap" or profile == "sphere" or type_ and type_.id <= 3):
            side = v.fromArray(rig.frame.points, d * 12 + 3).sub(p).dot(forward) * (1 if d else -1) * handScale
            if not side > 0:
                violations.append(Obj(code="GRIP_OPPOSITION", id=id, measured=side, required=0,
                    message=id + " crosses to the wrong side of the object"))
        if required and object_.kind == "slab" and profile != "press" and profile != "palm" and d <= 1:
            b = rig.frame.balls
            axis = v.fromArray(object_.normal)
            closest = math.inf
            side = 0
            i = (d * 16 + rig.frame.form["from"][d]) * 4
            while i < (d + 1) * 64:
                a = (b[i] - p.x) * axis.x + (b[i + 1] - p.y) * axis.y + (b[i + 2] - p.z) * axis.z
                distance = graspDistance(object_, b[i], b[i + 1], b[i + 2]) - b[i + 3]
                if distance < closest:
                    closest = distance
                    side = a
                i += 4
            if d == 0:
                thumbSide = side
            elif not side * thumbSide < 0:
                violations.append(Obj(code="GRIP_OPPOSITION", id=id,
                    message="Thumb and index must contact opposite faces"))
    if profile == "palm" and min_(*gaps) > 0.002:
        violations.append(Obj(code="GRIP_CONTACT", id=text(figure.name) + "." + text(hand), measured=min_(*gaps),
            required=0.002, message="Open hand misses the support"))
    return withChecked(Obj(violations=violations, gaps=gaps, profile=profile), Obj(hands=1, digits=len(gaps)),
        Obj(name="auditObjectGrip"))

