# SPDX-License-Identifier: MIT
# Translated from src/library/anchors.js. Do not edit.
"""NEngine Interaction Anchor Contract

Declares where and how a character meets an object. A frame is plain data on
`object.userData.nx.anchors`: a parent `node` that carries any motion, an `origin` in that
node's metres, and right-handed unit axes `x`, `y`, `z`. No scene node is added, so digests,
batching and the named `userData.anchors` stay untouched. SI units and radians throughout.

`grips`, `handle`, `hinge`, `slider` and `rest` are lists; every other frame is single.

| Frame        | +X                        | +Y                             | +Z                                  |
|--------------|---------------------------|--------------------------------|-------------------------------------|
| `grips`      | completes the frame       | along the gripped section      | out of the object, toward the palm  |
| `handle`     | completes the frame       | from the pivot to the free end | operating axis, out toward the user |
| `hinge`      | hinge line to free edge   | along the hinge line           | side the free edge opens toward     |
| `slider`     | opening travel            | up                             | completes the frame                 |
| `revolve`    | completes the frame       | rotation axis, up              | entrance side                       |
| `seat`       | completes the frame       | seat normal, up                | where the sitter faces              |
| `rest`       | completes the frame       | out of the support surface     | toward the person using it          |
| `screen`     | image right               | image up                       | toward the viewer                   |
| `keyPlane`   | toward higher columns     | key normal, against the press  | toward the typist                   |
| `page`       | spine to right fore-edge  | page normal, up                | toward the reader (foot of page)    |
| `mouthpiece` | completes the frame       | up in use                      | draw axis, from object to mouth     |
| `ember`      | completes the frame       | up in use                      | out of the burning face             |
| `ash`        | completes the frame       | up in use                      | along the ash, away from the ember  |
| `suspension` | completes the frame       | pivot toward the support, up   | front of the object                 |
| `ferrule`    | completes the frame       | tip toward the handle          | front of the object                 |
| `vessel`     | completes the frame       | out of the mouth               | toward the drinking or pouring lip  |

Origins: centre of the gripped section (`grips`), of the hand on a `handle`, whose pivot lies
`arm` back along -Y; the hinge line at the sill (`hinge`); the closed position (`slider`); the
axis at floor level (`revolve`); the seat surface under the sitter (`seat`); the middle of the
support (`rest`), of the lit area (`screen`), of the middle key row (`keyPlane`); the gutter at
the page surface (`page`); the lip contact (`mouthpiece`); the middle of the burning face
(`ember`); the root of the ash (`ash`); the pivot (`suspension`); the tip (`ferrule`); the
middle of the mouth (`vessel`). `hinge`, `slider` and `revolve` hang on the part that stays
still, every other frame on the part it moves with.

Fields, in metres, kilograms and radians unless noted (`?` marks an optional one):

  grips       radius, length, hands 1|2, role support|steady|operate, handPose; name?
  handle      kind, motion turn|pull|push|crank|fixed, arm (pivot to hand), min, max (`null` is
              unlimited), radius, length; returnTorque?, handPose?, name?
  hinge       min, max, width (hinge line to free edge), mass, inertia about the hinge line;
              closer { size 1-7, latchAngle }?, friction?, name?
  slider      min, max, mass; mu?, name?          revolve  wings, radius, inertia, maxSpeed
  seat        height above the floor, width, depth, sitters, legless, pitch, backPitch,
              backHeight|null, armHeight|null; sink?
  rest        kind forearm|elbow|hand|foot|back|head, width, depth; name?
  screen      width, height, curve flat|cylinder|sphere, sagitta, luminance (cd/m^2);
              cornerRadius?, whitePoint? [x, y], refreshHz?
  keyPlane    rowPitch, keyPitch, rows, columns, travel
  page        leafWidth, leafHeight, grammage (kg/m^2), stiffness (N m), openAngle
  mouthpiece  radius; bore?       ember  radius; burnable?, rate?       ash  maxLength; radius?
  suspension  length (pivot to centre of mass), rigid, zeta, maxAngle; equivalentLength?
  ferrule     radius, mu          vessel  radius (mouth), depth, capacity (m^3) or profile

A vessel `profile` lists inner `[radius, y]` points from the floor (`y = -depth`) to the mouth
(`y = 0`); it supplies the capacity when none is given.

Signs: a hinge at opening angle `q` has turned its panel by `-q` about +Y, which carries the
free edge toward +Z; a turned handle rotates by `+q` about its own +Z. Zero is the rest
position, so a handle that turns the other way has `min` below zero and `max` at zero.
"""
import math
from ..js import (Obj, RangeError, Set, assign, at as js_at, default, div, entries, every, freeze_data, get, includes,
    is_finite, is_integer, is_number, is_object, join, json_text, keys, length, merge, omit, same, set_item, slice_of,
    text as js_text, truthy, undefined)
from ..core import three as T
from .physical import ANCHOR_KINDS, liquidPart
from ..characters.grasp_types import GRASP_TYPES

LISTS = freeze_data(["grips", "handle", "hinge", "slider", "rest"])

def positive(v, *_):
    return is_number(v) and is_finite(v) and v > 0

def finite(v=undefined, *_):
    return is_number(v) and is_finite(v)

def atLeastZero(v, *_):
    return finite(v) and v >= 0

def count(v, *_):
    return is_integer(v) and v >= 1

def flag(v, *_):
    return isinstance(v, bool)

def text(v, *_):
    return isinstance(v, str) and length(v) > 0

def limit(v, *_):
    return v is None or finite(v)

def orNull(test):
    return lambda v=undefined, *_: v is None or test(v)

def oneOf(*names):
    names = list(names)
    return assign(lambda v=undefined, *_: includes(names, v), Obj(names=names))

def pair(v, *_):
    return isinstance(v, list) and len(v) == 2 and every(v, finite)

def profile(v, *_):
    return isinstance(v, list) and len(v) >= 2 and all(pair(p) and p[0] >= 0 for p in v)

def closer(v=undefined, *_):
    return v is not None and is_object(v) and is_integer(v.size) and v.size >= 1 and v.size <= 7 and atLeastZero(v.latchAngle)

# Required (`need`) and optional (`may`) fields of every frame.
gripOptions = freeze_data(Obj(graspType=lambda v, *_: any(same(t.id, v) or same(t.name, v) for t in GRASP_TYPES),
    gripShape=oneOf("bar", "cylinder", "sphere", "disk", "disc", "prism", "slab", "sheet", "key", "strap", "pen",
    "ring"), task=text, width=positive, thickness=positive))
FIELDS = freeze_data(Obj(grips=Obj(need=Obj(radius=positive, length=positive, hands=oneOf(1, 2), role=oneOf("support",
    "steady", "operate"), handPose=text), may=merge(Obj(name=text), gripOptions)),
    handle=Obj(need=Obj(kind=oneOf("lever", "knob", "ring", "pull", "bar", "crank", "chain", "latch"),
    motion=oneOf("turn", "pull", "push", "crank", "fixed"), arm=atLeastZero, min=limit, max=limit, radius=positive,
    length=positive), may=merge(Obj(name=text, returnTorque=orNull(atLeastZero), handPose=text), gripOptions)),
    hinge=Obj(need=Obj(min=finite, max=finite, width=positive, mass=positive, inertia=positive), may=Obj(name=text,
    closer=orNull(closer), friction=atLeastZero)), slider=Obj(need=Obj(min=finite, max=finite, mass=positive),
    may=Obj(name=text, mu=atLeastZero)), revolve=Obj(need=Obj(wings=count, radius=positive, inertia=positive,
    maxSpeed=positive), may=Obj()), seat=Obj(need=Obj(height=atLeastZero, width=positive, depth=positive, sitters=count,
    legless=flag, pitch=finite, backPitch=finite, backHeight=orNull(positive), armHeight=orNull(positive)),
    may=Obj(sink=atLeastZero)), rest=Obj(need=Obj(kind=oneOf("forearm", "elbow", "hand", "foot", "back", "head"),
    width=positive, depth=positive), may=Obj(name=text)), screen=Obj(need=Obj(width=positive, height=positive,
    curve=oneOf("flat", "cylinder", "sphere"), sagitta=atLeastZero, luminance=positive),
    may=Obj(cornerRadius=atLeastZero, whitePoint=pair, refreshHz=positive)), keyPlane=Obj(need=Obj(rowPitch=positive,
    keyPitch=positive, rows=count, columns=count, travel=positive), may=Obj()), page=Obj(need=Obj(leafWidth=positive,
    leafHeight=positive, grammage=positive, stiffness=positive, openAngle=finite), may=Obj()),
    mouthpiece=Obj(need=Obj(radius=positive), may=Obj(bore=positive)), ember=Obj(need=Obj(radius=positive),
    may=Obj(burnable=positive, rate=atLeastZero)), ash=Obj(need=Obj(maxLength=positive), may=Obj(radius=positive)),
    suspension=Obj(need=Obj(length=positive, rigid=flag, zeta=atLeastZero, maxAngle=positive),
    may=Obj(equivalentLength=positive)), ferrule=Obj(need=Obj(radius=positive, mu=positive), may=Obj()),
    vessel=Obj(need=Obj(radius=positive, depth=positive, capacity=positive), may=Obj(profile=profile))))

CORE_KEYS = Set(["node", "at", "x", "y", "z", "origin"])

def frameErrors(kind, frame):
    """Problems in one frame's own fields, without looking at the scene around it."""
    errors = []
    spec = js_at(FIELDS, kind)
    if not spec:
        return [f"unknown frame \"{js_text(kind)}\""]
    for axis in ["x", "y", "z"]:
        a = frame[axis]
        if not isinstance(a, list) or len(a) != 3 or not every(a, finite) or abs(math.hypot(*a) - 1) > 1e-6:
            errors.append(f"{js_text(axis)} must be a unit axis")
    if not isinstance(frame.origin, list) or length(frame.origin) != 3 or not every(frame.origin, finite):
        errors.append("origin must be three finite metres")
    if not len(errors):
        x, y, z = frame.x, frame.y, frame.z
        cross = [y[1] * z[2] - y[2] * z[1], y[2] * z[0] - y[0] * z[2], y[0] * z[1] - y[1] * z[0]]
        if math.hypot(cross[0] - x[0], cross[1] - x[1], cross[2] - x[2]) > 1e-6:
            errors.append("axes must be orthogonal and right-handed")
    for name, test in entries(spec.need):
        if js_at(frame, name) is undefined:
            errors.append(f"{js_text(name)} is required")
        elif not test(js_at(frame, name)):
            errors.append(f"{js_text(name)} has invalid value {js_text(json_text(js_at(frame, name)))}{f" (expected {join(get(test, "names"), ", ")})" if truthy(get(test, "names")) else ""}")
    for name, test in entries(spec.may):
        if js_at(frame, name) is not undefined and not test(js_at(frame, name)):
            errors.append(f"{js_text(name)} has invalid value {js_text(json_text(js_at(frame, name)))}")
    for name in keys(frame):
        if not CORE_KEYS.has(name) and not js_at(spec.need, name) and not js_at(spec.may, name):
            errors.append(f"{js_text(name)} is not a field of {js_text(kind)}")
    if finite(frame.min) and finite(frame.max) and not frame.min < frame.max:
        errors.append("min must be below max")
    if kind == "vessel" and frame.profile and profile(frame.profile):
        floor, lip = frame.profile[0], frame.profile[length(frame.profile) - 1]
        if abs(lip[1]) > 1e-3 or abs(floor[1] + frame.depth) > 1e-3:
            errors.append("profile must run from -depth at the floor to 0 at the mouth")
    if kind == "handle" and (frame.motion == "turn"
            or frame.motion == "crank") and frame.arm == 0 and frame.kind != "knob":
        errors.append("a turning handle needs a positive arm")
    return errors

def unit(v, *_):
    n = math.hypot(v[0], v[1], v[2])
    return [div(v[0], n), div(v[1], n), div(v[2], n)]

def crossOf(a, b):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

def buildFrame(owner, kind, input):
    label = f"tagAnchors {js_text(owner.name if truthy(owner.name) else "object")}.{js_text(kind)}"
    node = input.node
    if node is undefined:
        node = owner
    at = input.at
    if at is undefined:
        at = [0, 0, 0]
    x = input.x
    y = input.y
    z = input.z
    fields = omit(input, "node", "at", "x", "y", "z")
    if not get(node, "isObject3D"):
        raise RangeError(f"{label}: node must be a scene object")
    # Batching swaps meshes for merged buffers, so a frame has to hang on a group or anchor.
    if get(node, "isMesh"):
        raise RangeError(f"{label}: node must be a group or anchor, not a mesh")
    up = node
    while up and up != owner:
        up = up.parent
    if not up:
        raise RangeError(f"{label}: node lies outside the object")
    given = len([v for v in [x, y, z] if truthy(v)])
    if given < 2:
        raise RangeError(f"{label}: give at least two of the axes x, y and z")
    ay = unit(y) if y else None
    az = unit(z) if z else None
    ax = unit(x) if x else unit(crossOf(ay, az))
    frame = merge(Obj(node=node, origin=slice_of(at), x=ax, y=ay if truthy(ay) else unit(crossOf(az, ax)),
        z=az if truthy(az) else unit(crossOf(ax, ay))), fields)
    if kind == "vessel" and frame.capacity is undefined and frame.profile:
        frame.capacity = liquidPart(frame.profile, 0).capacity
    errors = frameErrors(kind, frame)
    if len(errors):
        raise RangeError(f"{label}: {join(errors, "; ")}")
    return freeze_data(frame)

def tagAnchors(obj, spec):
    """Attaches interaction frames to `obj`. Each frame takes `node` (default `obj`), `at`, two or
    three of the axes `x`, `y`, `z` in node space, and its own fields. List frames accept one
    frame or an array and append to earlier ones; single frames replace. Throws on a bad frame.
    """
    nx = obj.userData.nx or set_item(obj.userData, "nx", Obj())
    next_ = merge(nx.anchors if truthy(nx.anchors) else Obj())
    for kind, value in entries(spec):
        if not includes(ANCHOR_KINDS, kind):
            raise RangeError(f"tagAnchors {js_text(obj.name if truthy(obj.name) else "object")}: unknown frame \"{js_text(kind)}\"")
        if includes(LISTS, kind):
            added = [buildFrame(obj, kind, f) for f in (value if isinstance(value, list) else [value])]
            next_[kind] = freeze_data([*(js_at(next_, kind) or []), *added])
        else:
            next_[kind] = buildFrame(obj, kind, value)
    nx.anchors = freeze_data(next_)
    return nx.anchors

def anchorsOf(obj):
    """Contract frames of an object, or `null` when it declares none."""
    return default(get(get(get(obj, "userData"), "nx"), "anchors"), None)

def eachAnchor(obj, visit):
    """Visits every frame as `(kind, frame, index)`; single frames have index 0."""
    anchors = anchorsOf(obj)
    if not anchors:
        return
    for kind in ANCHOR_KINDS:
        value = js_at(anchors, kind)
        if not truthy(value):
            continue
        if includes(LISTS, kind):
            for i in range(len(value)):
                visit(kind, value[i], i)
        else:
            visit(kind, value, 0)

_basis = T.Matrix4()
_x = T.Vector3()
_y = T.Vector3()
_z = T.Vector3()
_scale = T.Vector3()

def anchorPoint(frame, out):
    """World point of a frame's origin. Uses the node's current `matrixWorld`; allocates nothing."""
    return out.fromArray(frame.origin).applyMatrix4(frame.node.matrixWorld)

def anchorAxis(frame, axis, out):
    """World direction of a frame axis (`'x'`, `'y'` or `'z'`), normalised. Allocates nothing."""
    return out.fromArray(frame[axis]).transformDirection(frame.node.matrixWorld)

def anchorPose(frame, outPosition, outQuaternion):
    """World position and orientation of a frame, free of scale. Allocates nothing."""
    _basis.makeBasis(_x.fromArray(frame.x), _y.fromArray(frame.y), _z.fromArray(frame.z))
    _basis.setPosition(frame.origin[0], frame.origin[1], frame.origin[2])
    _basis.premultiply(frame.node.matrixWorld)
    _basis.decompose(outPosition, outQuaternion, _scale)
    return outPosition

