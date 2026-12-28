# SPDX-License-Identifier: MIT
# Translated from src/library/grooming.js. Do not edit.
"""NEngine Grooming

Hair scissors of two halves on a pivot and a comb with a handle. `characters.planHaircut()` works with both.
"""
import math
from ..js import Obj, RangeError, div, fields, freeze_data, iround, map_with, nil, reverse, take, text, undefined, whole
from ..core import three as T
from .common import (expose, gripAnchor, markDynamic, seat, uid)
from .anchors import tagAnchors

def createHairScissors(K, parent, opts=undefined, *_):
    """Hair scissors. Origin at the pivot, blades along +Z, the halves turn about Y. `length` over all in metres (default
    0.165). `api.open(angle)` sets the angle between the blades in radians, 0 closed. `info.rings` are the middles of
    the rings for finger and thumb in the frame of their own half, `info.half(k, angle)` the turn of a half.
    """
    if opts is undefined:
        opts = Obj()
    length, ring = fields(opts, length=0.165, ring=0.0125)
    if not (length >= 0.12 and length <= 0.24):
        raise RangeError("createHairScissors: expected a length of 0.12 to 0.24 m")
    g = markDynamic(seat(K.anchor(parent, uid("Scissors", opts.name)), opts))
    name = g.name
    steel = K.mat("#C9CDD0", 0.28, 0.85) if nil(opts.steelMat) else opts.steelMat
    blade = 0.42 * length
    back = length - blade - ring
    wire = 0.0024
    def fn(s, k):
        h = markDynamic(K.anchor(g, f"{text(name)}.half.{text(k)}"))
        # Seen from above: the blade with its cutting edge on the middle line, the shank across to the other side.
        edge = [[0, -0.004], [0, blade], [s * 0.0012, blade - 0.001], [s * 0.0052, 0.45 * blade], [s * 0.0062, 0.006],
            [s * 0.0045, -0.006], [-s * 0.0010, -0.4 * back], [-s * (0.0105 - 0.001), -back + ring * 0.75],
            [-s * (0.0105 + 0.0040), -back + ring * 0.75 + 0.002], [-s * 0.0065, -0.4 * back], [-s * 0.0030, -0.008]]
        y0, y1 = take([-0.0017, -0.0001] if k else [0.0001, 0.0017], 2)
        points = reverse([*edge]) if s > 0 else edge
        K.extrudePlan(h, steel, points, y0, y1).name = f"{text(name)}.half.{text(k)}.blade"
        r = K.ring(h, steel, -s * (ring + 0.0035), 0, -back, ring + wire, wire, 22, 8)
        r.name = f"{text(name)}.half.{text(k)}.ring"
        return h
    halves = map_with([1, -1], fn)
    K.cylOn(g, steel, 0, -0.0026, 0, 0.0028, 0.0052, 14).name = f"{text(name)}.pivot"
    def turn(k, angle=undefined, *_):
        return (-0.5 if k else 0.5) * angle

    def open(angle, *_):
        if not (angle >= 0 and angle < 1.2):
            raise RangeError("scissors: expected an angle of 0 to 1.2 rad")
        for k, h in enumerate(halves):
            h.rotation.y = turn(k, angle)

    open(0)
    return expose(g, Obj(open=open), Obj(), Obj(kind="hair_scissors", length=length, blade=blade, ring=ring, wire=wire,
        half=turn, rings=freeze_data([freeze_data([-s * (ring + 0.0035), 0, -back]) for s in [1, -1]])))

def createComb(K, parent, opts=undefined, *_):
    """Comb with a round handle. Origin in the middle of the tips of the teeth, teeth along +Y, the row along X, the
    handle towards -X. `row` is the length of the row of teeth, `teeth` their length in metres.
    """
    if opts is undefined:
        opts = Obj()
    row, teeth, handle, pitch = fields(opts, row=0.105, teeth=0.020, handle=0.085, pitch=0.0034)
    if not (row > 0.04 and row < 0.2) or not (teeth > 0.008 and teeth < 0.05) or not handle > 0.05:
        raise RangeError("createComb: expected a row of 4 to 20 cm, teeth of 8 to 50 mm and a handle over 5 cm")
    g = markDynamic(seat(K.anchor(parent, uid("Comb", opts.name)), opts))
    name = g.name
    mat = K.mat("#D9B98A", 0.42, 0.03) if nil(opts.combMat) else opts.combMat
    spine = 0.011
    K.box(g, mat, 0, -teeth - spine / 2, 0, row, spine, 0.0036).name = f"{text(name)}.spine"
    n = max(6, iround(div(row - 0.006, pitch)))
    pos = []
    index = []
    for i in range(n):
        x = -0.5 * (row - 0.003) + div((row - 0.003) * i, n - 1)
        first = whole(len(pos) / 3)
        for y_2, w, d in [[-teeth - 0.001, 0.42 * pitch, 0.0014], [0, 0.10 * pitch, 0.0005]]:
            for a, b in [[-1, -1], [1, -1], [1, 1], [-1, 1]]:
                pos.extend([x + a * w * 0.5, y_2, b * d])
        for k in range(4):
            m = (k + 1) % 4
            index.extend([first + k, first + 4 + k, first + m, first + m, first + 4 + k, first + 4 + m])
        index.extend([first, first + 1, first + 2, first, first + 2, first + 3, first + 4, first + 6, first + 5,
            first + 4, first + 7, first + 6])
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setIndex(index)
    flat = geo.toNonIndexed()
    flat.computeVertexNormals()
    K.mesh(g, flat, mat).name = f"{text(name)}.teeth"
    radius = 0.0055
    y = -teeth - spine / 2
    rod = K.cyl(g, mat, -row / 2 - handle / 2 + 0.004, y, 0, radius, handle, 14)
    rod.rotation.z = math.pi / 2
    rod.name = f"{text(name)}.handle"
    at = -row / 2 - 0.58 * handle
    tagAnchors(g, Obj(grips=[Obj(name="handle", node=gripAnchor(K, g, f"{text(name)}.grip", at, y, 0, "power_16"), y=[1,
        0, 0], z=[0, 0, 1], radius=radius, length=0.05, hands=1, role="operate", handPose="power_16")]))
    return expose(g, Obj(), Obj(), Obj(kind="comb", row=row, teeth=teeth, spine=spine, handle=handle,
        grip=freeze_data([at, y, 0])))

GROOMING_CATALOG = freeze_data(Obj(createHairScissors=createHairScissors, createComb=createComb))
