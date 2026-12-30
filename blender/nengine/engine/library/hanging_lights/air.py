# SPDX-License-Identifier: MIT
# Translated from src/library/hanging_lights/air.js. Do not edit.
"""Moving air at a fixture, turned from the axes of the scene into the fixture's own.

Winds are given for the scene, while flames, swings and stems are posed inside objects that may
be turned any way. `localAir` reads the wind where the object is and undoes the turn.
"""
import math
from ...js import Obj, default, put, set_item, take, truthy, undefined
from ...core import three as T
from ...kinematics.wind_field import airVelocity

def localAir(owner, node, wind=undefined, spot=undefined):
    """`wind` is a wind field, a function `(t, out) => out`, or nothing. A field is read where `spot`
    stands: near the ground the wind dies away, so a flame's own height matters.

      at(t, vx, vz)     air velocity `[x, y, z]` in the axes of `node`; `vx` may be such a function,
                        and `vx`, `vz` numbers in scene axes replace the wind
      turned(wind)      the wind as a function `(t, out) => out` in the axes `owner` has now, for
                        motion planned ahead
      toward(d)         a scene direction, `[x, z]` or an azimuth, in those same axes
    """
    if wind is undefined:
        wind = None
    if spot is undefined:
        spot = node
    v = [0, 0, 0]
    at3 = T.Vector3()
    def reader(source, at):
        if not source:
            return None
        if callable(source):
            return source
        read = airVelocity(source)
        def fn(t, out, *_):
            p = at()
            return read(p.x, p.y, p.z, t, out)
        return fn
    # Turn about the vertical and any tilt, without scale.
    def turn(o, x=undefined, z=undefined, out=undefined, *_):
        e = o.matrixWorld.elements
        sx = got if truthy(got := math.hypot(e[0], e[1], e[2])) else 1
        sz = got_2 if truthy(got_2 := math.hypot(e[8], e[9], e[10])) else 1
        out[0] = (e[0] * x + e[2] * z) / sx
        out[2] = (e[8] * x + e[10] * z) / sz
        return out
    def fn(*_):
        spot.updateWorldMatrix(True, False)
        return at3.setFromMatrixPosition(spot.matrixWorld)
    live = reader(wind, fn)
    def fresh():
        return owner.updateWorldMatrix(True, False)
    def at_2(t=undefined, vx=undefined, vz=undefined, *_):
        node.updateWorldMatrix(True, False)
        put(v, 0, set_item(v, 1, set_item(v, 2, 0)))
        if callable(vx):
            vx(t, v)
        elif vx is undefined:
            if live:
                live(t, v)
        else:
            put(v, 0, vx)
            put(v, 2, default(vz, 0))
        return turn(node, v[0], v[2], v)
    def turned(source, *_):
        if not source:
            return None
        fresh()
        spot.updateWorldMatrix(True, False)
        place = T.Vector3().setFromMatrixPosition(spot.matrixWorld)
        e = owner.matrixWorld.elements
        s = got if truthy(got := math.hypot(e[0], e[2])) else 1
        cx, cz = e[0] / s, e[2] / s
        read = reader(source, lambda *_: place)
        def fn(t=undefined, out=undefined, *_):
            read(t, out)
            x = out[0]
            z = out[2]
            out[0] = cx * x + cz * z
            out[2] = -cz * x + cx * z
            return out
        return fn
    def toward(d=undefined, *_):
        if d is undefined:
            d = [1, 0]
        fresh()
        x, z = take(d if isinstance(d, list) else [math.sin(d), math.cos(d)], 2)
        e = owner.matrixWorld.elements
        s = got if truthy(got := math.hypot(e[0], e[2])) else 1
        return [(e[0] * x + e[2] * z) / s, (-e[2] * x + e[0] * z) / s]
    return Obj(at=at_2, turned=turned, toward=toward)

