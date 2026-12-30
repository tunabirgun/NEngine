# SPDX-License-Identifier: MIT
# Translated from src/library/sports.js. Do not edit.
"""NEngine Sports

A football of twelve dark and twenty light panels, so that its rolling can be seen. `characters.planBallPlay()`
plays with it.
"""
import math
from ..js import Obj, RangeError, default, fields, freeze_data, merge, nil, rem, text, truthy, undefined, whole
from ..core import three as T
from .common import expose, markDynamic, seat, uid

def createFootball(K, parent, opts=undefined, *_):
    """Football. Origin at its centre. `radius` in metres: 0.11 is a full-size ball, 0.10 one for children of about ten."""
    if opts is undefined:
        opts = Obj()
    radius, colors = fields(opts, radius=0.11, colors=["#EFEAE0", "#33302C"])
    if not (radius >= 0.05 and radius <= 0.16):
        raise RangeError("createFootball: expected a radius of 0.05 to 0.16 m")
    g = markDynamic(seat(K.anchor(parent, uid("Football", opts.name)), merge(opts, y=default(opts.y, radius))))
    name = g.name
    K.egg(g, K.mat(colors[0], 0.55, 0.02) if nil(opts.lightMat) else opts.lightMat, 0, 0, 0, radius, radius, radius,
        32).name = f"{text(name)}.ball"
    # The dark panels are caps over the corners of an icosahedron, a hair above the skin.
    phi = (1 + math.sqrt(5)) / 2
    corners = []
    for a in [-1, 1]:
        for b in [-phi, phi]:
            corners.extend([[0, a, b], [a, b, 0], [b, 0, a]])
    unit = [T.Vector3(*c).normalize() for c in corners]
    pos = []
    index = []
    RINGS = 3
    for axis in unit:
        near = [u for u in unit if u != axis and u.angleTo(axis) < 1.2]
        x = near[0].clone().addScaledVector(axis, -near[0].dot(axis)).normalize()
        y = T.Vector3().crossVectors(axis, x)
        first = whole(len(pos) / 3)
        def put(tilt=undefined, turn=undefined, r=undefined, *_):
            v = axis.clone().multiplyScalar(math.cos(tilt)).addScaledVector(x, math.sin(tilt)
                * math.cos(turn)).addScaledVector(y, math.sin(tilt) * math.sin(turn)).multiplyScalar(r)
            pos.extend([v.x, v.y, v.z])
        outer = 1.0025 * radius
        put(0, 0, outer)
        # Ten points round: corners and the middles of the straight sides.
        def size(k=undefined, *_):
            return 0.348 * math.cos(math.pi / 5) if truthy(rem(k, 2)) else 0.348
        for ring in range(1, RINGS + 1):
            for k in range(10):
                put(size(k) * ring / RINGS, k * math.pi / 5, outer)
        for k in range(10):
            put(size(k), k * math.pi / 5, 0.985 * radius)
        put(0, 0, 0.985 * radius)
        last = first + 1 + 10 * (RINGS + 1)
        for k in range(10):
            n = (k + 1) % 10
            index.extend([first, first + 1 + k, first + 1 + n])
            for ring in range(RINGS):
                a, b = first + 1 + 10 * ring, first + 1 + 10 * (ring + 1)
                index.extend([a + k, b + k, b + n, a + k, b + n, a + n])
            index.extend([last, first + 1 + 10 * RINGS + n, first + 1 + 10 * RINGS + k])
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setIndex(index)
    geo.computeVertexNormals()
    K.mesh(g, geo, K.mat(colors[1], 0.6, 0.02) if nil(opts.darkMat) else opts.darkMat).name = f"{text(name)}.panels"
    return expose(g, Obj(), Obj(), Obj(kind="football", radius=radius))

SPORTS_CATALOG = freeze_data(Obj(createFootball=createFootball))
