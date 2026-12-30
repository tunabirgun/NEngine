# SPDX-License-Identifier: MIT
# Translated from src/validation/handle_access.js. Do not edit.
"""NEngine Handle Access Auditor (Pure CPU)

A handle is of use only if a hand fits round it and a person can reach it. For every handle in
an object's anchors this lays the hand that would hold it, with the room its fingers need, and
measures the drawn triangles of everything the handle does not move with: jambs, stops, sills,
the other leaf, a wall. Height is checked against the reach of a short adult.

Codes:
  - HANDLE_CRAMPED        something stands where the fingers go
  - HANDLE_OUT_OF_REACH   higher than the person reaches, and not marked as worked with a tool

An object whose handle is worked with a pole or key says so with `userData.info.pole`.
"""
import math
from ..js import (Map, Obj, RangeError, Set, call, default, div, fields, freeze_data, get, iround, length as js_length,
    max_, max_pair, merge, min_, min_pair, nil, omit, pairs, power, text, truthy, undefined)
from ..core import three as T
from ..characters.clothing import assertClothesDraped
from .connection_audit import piecesOf
from .proof import withChecked

HANDLE_VIOLATION_CODES = freeze_data(["HANDLE_CRAMPED", "HANDLE_OUT_OF_REACH"])

# Hand sizes in metres: finger thickness, breadth over the knuckles, and the play a hand wants.
HAND_ROOM = freeze_data(Obj(finger=0.018, breadth=0.085, play=0.006, tip=0.011, approach=0.05))

# Grip height above the floor that a standing person reaches, as a share of stature.
GRIP_REACH = 1.2

_seg = T.Line3()
_tri = T.Triangle()
_ray = T.Ray()
_p = T.Vector3()
_q = T.Vector3()
_s = T.Vector3()
_e = T.Vector3()
_edge = T.Line3()

def round(v, d=undefined, *_):
    if d is undefined:
        d = 5
    return div(iround(v * power(10, d)), power(10, d))

def handRoom(opts):
    """The hand at a handle, in the handle's own frame: a segment and the radius of room round it."""
    kind, y, z, arm, radius, length = fields(opts, kind=undefined, y=undefined, z=undefined, arm=0, radius=0.01,
        length=0.1)
    finger, breadth, play, tip, approach = HAND_ROOM.finger, HAND_ROOM.breadth, HAND_ROOM.play, HAND_ROOM.tip, HAND_ROOM.approach
    out = T.Vector3().fromArray(z)
    along = T.Vector3().fromArray(y)
    # Fingertips come straight in to a recess, a lip, or the edge of a cloth.
    if kind == "pull":
        return Obj(a=out.clone().multiplyScalar(tip + 0.002), b=out.clone().multiplyScalar(approach), r=tip)
    if kind == "knob":
        return Obj(a=T.Vector3(), b=T.Vector3(), r=radius + finger - play / 2)
    r = radius + finger + play
    # One finger hooks a small ring; a larger one is held with the whole hand lying across it.
    wide = (arm if arm < 0.05 else breadth) if kind == "ring" else min_pair(breadth, length)
    axis = along.cross(out).normalize() if kind == "ring" else along
    half = max_pair(0, wide / 2 + play - r)
    off = radius + finger / 2 if kind == "ring" else finger / 3
    return Obj(a=axis.clone().multiplyScalar(-half).addScaledVector(out, off),
        b=axis.clone().multiplyScalar(half).addScaledVector(out, off), r=r)

def between(p0, p1, q0, q1=undefined):
    _seg.set(p0, p1)
    _edge.set(q0, q1)
    return _seg.distanceSqToLine3(_edge, _s, _e)

# Distance between segment a-b and triangle `_tri`.
def toTriangle(a, b):
    _q.subVectors(b, a)
    long = _q.length()
    if long > 1e-9:
        _ray.set(a, _q.divideScalar(long))
        hit = _ray.intersectTriangle(_tri.a, _tri.b, _tri.c, False, _p)
        if hit and hit.distanceTo(a) <= long:
            return 0
    d = min_pair(_tri.closestPointToPoint(a, _p).distanceToSquared(a), _tri.closestPointToPoint(b,
        _p).distanceToSquared(b))
    if long > 1e-9:
        for u, v in [[_tri.a, _tri.b], [_tri.b, _tri.c], [_tri.c, _tri.a]]:
            d = min_pair(d, between(a, b, u, v))
    return math.sqrt(d)

def auditHandleAccess(object_, opts=undefined):
    """Checks every handle of `object` (`nx.anchors.handle`) in each pose.

      around     further objects a hand could knock against, such as the wall it is set in
      stature    height of the person in metres (default 1.55)
      floorY     height of the floor they stand on, in the scene (default the foot of the object)
      poses      functions that pose the object before each measurement; a handle needs its room in
                 all of them
      ignore     `(mesh) => boolean` for what gives way to a hand, such as cloth
    """
    around, stature, floorY, poses, ignore = fields(opts, around=[], stature=1.55, floorY=None, poses=None, ignore=None)
    assertClothesDraped([object_, *around], "auditHandleAccess")
    handles = get(get(get(object_.userData, "nx"), "anchors"), "handle")
    if not isinstance(handles, list) or not len(handles):
        raise RangeError("auditHandleAccess: the object has no handles")
    found = Map()
    tool = get(object_.userData.info, "pole") is True
    for at, pose in pairs(poses if not nil(poses) and js_length(poses) else [None]):
        call(pose)
        assertClothesDraped([object_, *around], "auditHandleAccess")
        object_.updateWorldMatrix(True, True)
        scale = object_.getWorldScale(_s).x
        floor = object_.getWorldPosition(_p).y if nil(floorY) else floorY
        for i, h in pairs(handles):
            id = f"handle.{text(i)}" if nil(h.name) else h.name
            # The handle rides on a leaf; the leaf is not in its own way.
            rider = h.node
            while rider.parent and rider.parent != object_:
                rider = rider.parent
            own = Set()
            if rider != object_:
                rider.traverse(lambda o, *_: own.add(o))
            def place(v=undefined, *_):
                return h.node.localToWorld(v.add(_e.fromArray(h.origin)))
            room = handRoom(h)
            a, b = place(room.a), place(room.b)
            r = room.r * scale
            lo = [min_pair(a.getComponent(k), b.getComponent(k)) - r for k in [0, 1, 2]]
            hi = [max_pair(a.getComponent(k), b.getComponent(k)) + r for k in [0, 1, 2]]
            best = r
            by = None
            for piece in piecesOf([object_, *around], Obj(split=False, skip=lambda o, *_,
                    own=own: own.has(o) or call(ignore, o))):
                if any(piece.min[k] > hi[k] or piece.max[k] < lo[k] for k in [0, 1, 2]):
                    continue
                tris = piece.tris
                for t in range(0, len(tris), 9):
                    near = True
                    k = 0
                    while k < 3 and near:
                        near = min_(tris[t + k], tris[t + 3 + k], tris[t + 6 + k]) <= hi[k] and max_(tris[t + k],
                            tris[t + 3 + k], tris[t + 6 + k]) >= lo[k]
                        k += 1
                    if not near:
                        continue
                    _tri.a.fromArray(tris, t)
                    _tri.b.fromArray(tris, t + 3)
                    _tri.c.fromArray(tris, t + 6)
                    d = toTriangle(a, b)
                    if d < best:
                        best = d
                        by = piece.mesh.name if truthy(piece.mesh.name) else "an unnamed solid"
            short = div(r - best, scale)
            if by and short > default(get(found.get(f"{text(id)}/room"), "measure"), 5e-4):
                found.set(f"{text(id)}/room", Obj(code="HANDLE_CRAMPED", id=id, by=by, pose=at, measure=short,
                    message=f"{text(id)}: {text(by)} leaves the hand {text(round(short * 1000, 1))} mm too little room"))
            height = place(T.Vector3()).y - floor
            if not tool and height > stature * GRIP_REACH and height > default(get(found.get(f"{text(id)}/reach"),
                    "measure"), 0):
                found.set(f"{text(id)}/reach", Obj(code="HANDLE_OUT_OF_REACH", id=id, by=None, pose=at, measure=height,
                    message=f"{text(id)}: {text(round(height, 2))} m up, and a person of {text(stature)} m reaches {text(round(stature * GRIP_REACH, 2))} m"))
    def fn(opts):
        measure = opts.measure
        v = omit(opts, "measure")
        return merge(v, measured=round(measure), suggestedFix=Obj(action="moveHandle" if v.code == "HANDLE_CRAMPED"
            else "lowerHandle", id=v.id, by=round(measure if v.code == "HANDLE_CRAMPED" else measure - stature
            * GRIP_REACH)))
    violations = [fn(v) for v in [*found.values()]]
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, metrics=Obj(handles=len(handles),
        poses=default(undefined if nil(poses) else js_length(poses), 1), tool=tool)), Obj(handles=len(handles)),
        Obj(name="auditHandleAccess"))

