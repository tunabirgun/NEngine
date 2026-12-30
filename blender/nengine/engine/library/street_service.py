# SPDX-License-Identifier: MIT
# Translated from src/library/street_service.js. Do not edit.
"""Street furniture and a small travelling case. Dimensions are in metres."""
import math
from ..js import Obj, RangeError, freeze_data, is_finite, merge, nil, text, undefined
from .common import expose, seat, solidBox, uid
from .anchors import tagAnchors
from .bodies import bodySpec
from .physical import defineVariants, designRow
from .joinery import (barProfile, moulding, plate, rectPath, starPath)
from ..validation.spatial_tags import tagFurniture, tagProp, tagSurface

SIGNS = [-1, 1]
HALF_PI = math.pi / 2

def bevel(radius):
    return Obj(radius=radius, segments=1)

def enamel(K, opts=undefined, *_):
    return K.mat(K.blend(K.palette.recess, K.palette.blueShade, 0.16), 0.35, 0.31,
        Obj(name="castIron")) if nil(opts.enamel) else opts.enamel

# Original designs for the gas-lit street setting. Masses are estimates from the
# default meshes, with hollow ironwork and a folded sheet over the soffit.
setting = Obj(eraStart=1865, eraEnd=1895, culture=["british", "western_european"], style="victorian")
ironwork = Obj(castIron=Obj(fill=0.4))
STREET_SERVICE_VARIANTS = defineVariants([designRow(merge(setting, id="roof.street_shelter", family="roof",
    label="Open street shelter", factory="createStreetShelter", size=[2.15, 1.731, 2.25], kg=526, materials=["castIron",
    "oak", "brass", "bronze"], body=Obj(material=ironwork, mesh=Obj(roof=Obj(mode="shell", thickness=0.0018)),
    fallback="castIron"))), designRow(merge(setting, id="table.service_trolley", family="table",
    label="Two-tier service trolley", factory="createServiceTrolley", size=[1.166, 0.502, 0.985], kg=36.7,
    anchors=["grips", "rest"], materials=["walnut", "castIron", "brass", "bronze", "rubber"],
    body=Obj(material=ironwork, fallback="walnut"))), designRow(merge(setting, id="decor.lidded_box", family="decor",
    label="Inlaid walnut case", factory="createLiddedBox", size=[0.20, 0.149, 0.065], kg=0.56, anchors=["grips"],
    materials=["walnut", "ebony", "brass", "bronze"], body=Obj(fallback="walnut")))])

# Mitred horizontal moulding. The profile runs outward from the inside edge, then up.
def surround(K, g, mat, x, z, profile):
    rim = moulding(K, g, mat, rectPath(-x, x, -z, z), profile, Obj(closed=True))
    rim.rotation.x = -HALF_PI
    return rim

def bracket(K, post, paint, metal, yaw):
    knee = K.anchor(post, "knee", 0, 2.118, 0)
    knee.rotation.y = yaw
    arc = []
    for i in range(12 + 1):
        a = i * HALF_PI / 12
        arc.append([0.38 - 0.36 * math.cos(a), -0.32 + 0.32 * math.sin(a)])
    moulding(K, knee, paint, arc, barProfile(-0.012, 0.024, -0.012, 0.012)).name = "archedBrace"
    K.ring(knee, paint, 0.089, -0.065, 0, 0.059, 0.008).rotation.x = 0
    for i in range(3):
        a = i * math.pi / 3
        x = 0.054 * math.cos(a)
        y = 0.054 * math.sin(a)
        K.rod(knee, paint, [0.089 - x, -0.065 - y, 0], [0.089 + x, -0.065 + y, 0], 0.005)
    K.egg(knee, metal, 0.089, -0.065, 0, 0.017, 0.017, 0.012)

def createStreetShelter(K, parent, opts=undefined, *_):
    """Open iron shelter. rainRoof() reads a level, world-axis-aligned roof at setup time."""
    if opts is undefined:
        opts = Obj()
    g = seat(K.anchor(parent, uid("StreetShelter", opts.name)), opts)
    paint = enamel(K, opts)
    metal = K.m.brass if nil(opts.trim) else opts.trim
    timber = K.m.oak if nil(opts.wood) else opts.wood
    width = 2.15
    depth = 1.7
    height = 2.25
    roof = K.boxOn(g, K.m.castIron, 0, height - 0.018, 0, width, 0.018, depth)
    roof.name = "roof"
    solids = [solidBox("roof", 0, 2.18, 0, width, 0.14, depth)]
    pitch = 1.39 / 13
    for i in range(13):
        board = K.roundedBox(g, timber, 0, 2.217, (i - 6) * pitch, 1.85, 0.03, pitch - 0.001, bevel(0.002))
        K.applyAssemblyUVs(board, g, 1, Obj(offset=[i * 0.37, 0, 0]))
        board.name = "soffitBoard"
    surround(K, g, paint, 0.925, 0.695, [[0, 2.116], [0.092, 2.116], [0.108, 2.128], [0.108, 2.143], [0.097, 2.148],
        [0.097, 2.189], [0.136, 2.211], [0.136, 2.232], [0, 2.232]]).name = "cornice"
    surround(K, g, metal, 1.02, 0.79, barProfile(0, 0.005, 2.177, 2.184)).name = "fillet"
    for sx in SIGNS:
        for sz in SIGNS:
            x = sx * 0.965
            z = sz * 0.735
            post = K.anchor(g, "column", x, 0, z)
            K.roundedBox(post, paint, 0, 0.012, 0, 0.15, 0.024, 0.15, bevel(0.005))
            for u in SIGNS:
                for v in SIGNS:
                    K.cylOn(post, K.m.bronzeDark, u * 0.056, 0.024, v * 0.056, 0.009, 0.008, 6)
            K.lathe(post, paint, [[0, 0.024], [0.069, 0.024], [0.069, 0.05], [0.055, 0.068], [0.05, 0.28], [0.057,
                0.292], [0.057, 0.313], [0.039, 0.336], [0.031, 0.382], [0.025, 1.776], [0.039, 1.788], [0.039, 1.811],
                [0.031, 1.821], [0.031, 2.025], [0.052, 2.071], [0.062, 2.083], [0.062, 2.116], [0, 2.116]], 0, 0, 0,
                16).name = "shaft"
            for y, r in [[0.304, 0.057], [1.799, 0.039], [2.087, 0.062]]:
                K.ring(post, metal, 0, y, 0, r, 0.004, 16)
            bracket(K, post, paint, metal, 0 if sx < 0 else math.pi)
            bracket(K, post, paint, metal, sz * HALF_PI)
            solids.append(solidBox("column", x, 1.058, z, 0.15, 2.116, 0.15))
            # Three conservative steps bound each arch above the clear aisle.
            for reach, drop in [[0.086, 0.333], [0.163, 0.192], [0.381, 0.101]]:
                # The 12 mm half-profile extends above the knee's centreline into the cornice.
                mid = 2.13 - drop / 2
                solids.append(solidBox("kneeX", x - sx * reach / 2, mid, z, reach, drop, 0.024))
                solids.append(solidBox("kneeZ", x, mid, z - sz * reach / 2, 0.024, drop, reach))

    # The rear edge drains through a hopper, with straps back to the post.
    pipe = K.anchor(g, "downpipe", 0.965, 0, -0.816)
    K.cylOn(pipe, paint, 0, 2.056, 0, 0.025, 0.108, 12, 0.048)
    K.cylOn(pipe, paint, 0, 0.125, 0, 0.021, 1.931, 12)
    K.pipe(pipe, paint, [[0, 0.125, 0], [0, 0.095, 0], [0, 0.067, -0.014], [0, 0.046, -0.056]], 0.021, 12)
    for y in [0.41, 1.32, 2.056]:
        K.box(pipe, paint, 0, y, 0.044, 0.018, 0.024, 0.063)
        K.cyl(pipe, K.m.bronzeDark, 0, y, 0, 0.026, 0.028, 12)
    solids.append(solidBox("downpipe", 0.965, 1.091, -0.828, 0.096, 2.15, 0.136))
    tagFurniture(g, merge(Obj(id=g.name, kind="shelter", solids=solids, com="measured"), bodySpec(g,
        STREET_SERVICE_VARIANTS["roof.street_shelter"])))

    def rainRoof(*_):
        g.updateWorldMatrix(True, False)
        e = g.matrixWorld.elements
        if abs(e[1]) + abs(e[4]) + abs(e[6]) + abs(e[9]) > 1e-8 or e[5] <= 0 or min(abs(e[0]), abs(e[2])) > 1e-8:
            raise RangeError("rainRoof requires a level, axis-aligned shelter")
        dx = (abs(e[0]) * width + abs(e[8]) * depth) / 2
        dz = (abs(e[2]) * width + abs(e[10]) * depth) / 2
        return Obj(minX=e[12] - dx, maxX=e[12] + dx, minZ=e[14] - dz, maxZ=e[14] + dz, y=e[13] + e[5] * height)

    return expose(g, Obj(rainRoof=rainRoof), Obj(), Obj(width=width, depth=depth, height=height))

RADIUS = 0.085

def wheel(K, g, x, side, paint, metal, *_):
    z = side * 0.205
    w = K.dynamic(g, "wheel", x, RADIUS, z)
    K.lathe(w, K.m.rubber, [[0.072, -0.013], [0.081, -0.013], [RADIUS, -0.009], [RADIUS, 0.009], [0.081, 0.013], [0.072,
        0.013], [0.072, -0.013]], 0, 0, 0, 48).rotation.x = HALF_PI
    K.ring(w, paint, 0, 0, 0, 0.068, 0.008, 32).rotation.x = 0
    for j in range(8):
        a = j * math.pi / 4
        K.rod(w, paint, [0, 0, 0], [0.066 * math.cos(a), 0.066 * math.sin(a), 0], 0.004, 8)
    K.cyl(w, metal, 0, 0, 0, 0.017, 0.036, 16).rotation.x = HALF_PI
    K.cyl(w, K.m.bronzeDark, 0, 0, side * 0.021, 0.01, 0.006, 6).rotation.x = HALF_PI
    K.box(g, paint, x, 0.137, side * 0.178, 0.039, 0.14, 0.011).name = "bearing"
    return w

def createServiceTrolley(K, parent, opts=undefined, *_):
    """Two open decks. setTravel takes signed distance from the parked pose along local +X."""
    if opts is undefined:
        opts = Obj()
    g = seat(K.dynamic(parent, uid("ServiceTrolley", opts.name)), opts)
    paint = enamel(K, opts)
    metal = K.m.brass if nil(opts.trim) else opts.trim
    wood = K.m.walnut if nil(opts.wood) else opts.wood
    width = 0.84
    depth = 0.50
    topY = 0.84
    lowerY = 0.23
    barX = -0.725
    barY = 0.965
    wheels = []
    solids = []
    for name, y in [["top", topY], ["lower", lowerY]]:
        K.roundedBox(g, wood, 0, y - 0.014, 0, width, 0.028, depth, bevel(0.004)).name = name
        surround(K, g, metal, 0.419, 0.249, barProfile(0, 0.002, y - 0.021, y - 0.016))
        apron = 0.071 if name == "top" else 0.048
        surround(K, g, paint, 0.366, 0.21, [[0, y - apron], [0.016, y - apron], [0.016, y - 0.043], [0.031, y - 0.034],
            [0.031, y - 0.028], [0, y - 0.028]]).name = "apron"
        solids.append(solidBox(name, 0, y - 0.014, 0, width, 0.028, depth))
        for s in SIGNS:
            solids.append(solidBox("apronX", 0, y - apron / 2, s * 0.226, 0.794, apron, 0.032))
            solids.append(solidBox("apronZ", s * 0.382, y - apron / 2, 0, 0.032, apron, 0.42))
        tagSurface(g, Obj(id=text(g.name) + "." + text(name), type="table" if name == "top" else "shelf", topY=y,
            rect=Obj(minX=-0.416, maxX=0.416, minZ=-0.246, maxZ=0.246) if name == "top" else Obj(minX=-0.333,
            maxX=0.333, minZ=-0.224, maxZ=0.224)))
    for sx in SIGNS:
        x = sx * 0.325
        K.rod(g, paint, [x, RADIUS, -0.22], [x, RADIUS, 0.22], 0.008)
        solids.append(solidBox("axle", x, RADIUS, 0, 0.016, 0.016, 0.44))
        for sz in SIGNS:
            z = sz * 0.218
            wheels.append(wheel(K, g, x, sz, paint, metal))
            solids.append(solidBox("wheel", x, 0.101, sz * 0.2, 2 * RADIUS, 0.202, 0.062))
            K.cylOn(g, paint, sx * 0.367, lowerY, z, 0.015, topY - lowerY - 0.028, 12)
            for y in [0.23, 0.751]:
                K.cylOn(g, metal, sx * 0.367, y, z, 0.021, 0.024, 12)
                K.ring(g, metal, sx * 0.367, y + 0.04 if y < 0.5 else y - 0.016, z, 0.015, 0.003, 12)
            solids.append(solidBox("upright", sx * 0.367, 0.52, z, 0.042, 0.58, 0.042))
    for s in SIGNS:
        z = 0.224 * s
        K.pipe(g, paint, [[-0.376, 0.786, z], [-0.441, 0.791, z], [-0.484, 0.81, z], [barX + 0.052, barY - 0.02, z],
            [barX, barY, z]], 0.013, 12)
        K.egg(g, metal, barX, barY, z, 0.02)
        solids.append(solidBox("stay", (barX - 0.02 - 0.376) / 2, 0.876, z, -barX + 0.02 - 0.376, 0.22, 0.04))
    K.rod(g, wood, [barX, barY, -0.224], [barX, barY, 0.224], 0.016, 20).name = "pushBar"
    solids.append(solidBox("pushBar", barX, barY, 0, 0.032, 0.032, 0.448))
    tagFurniture(g, merge(Obj(id=g.name, kind="trolley", solids=solids, com="measured"), bodySpec(g,
        STREET_SERVICE_VARIANTS["table.service_trolley"])))
    tagAnchors(g, Obj(grips=[Obj(name="right" if s > 0 else "left", at=[barX, barY, s * 0.145], y=[0, 0, -s],
        z=[math.sin(0.28), math.cos(0.28), 0], hands=1, radius=0.016, length=0.114, handPose="handle_grip",
        role="operate") for s in [1, -1]], 
# The 4 mm roundover on each side cannot support the load.
rest=Obj(name="top", at=[0, topY, 0], y=[0, 1, 0], z=[0, 0, 1], width=width - 0.008, depth=depth - 0.008, kind="hand")))
    origin = g.position.clone()
    forward = K.V(1, 0, 0).applyQuaternion(g.quaternion)

    def positionAt(metres, out, *_):
        if not is_finite(metres):
            raise RangeError("setTravel requires a finite distance")
        return out.copy(origin).addScaledVector(forward, metres)

    def setTravel(metres, *_):
        positionAt(metres, g.position)
        for i in range(len(wheels)):
            wheels[i].rotation.z = -metres / RADIUS

    setTravel(0)
    return expose(g, Obj(setTravel=setTravel, positionAt=positionAt), Obj(wheels=wheels), Obj(width=width, depth=depth,
        topY=topY, lowerY=lowerY, wheelRadius=RADIUS))

def createLiddedBox(K, parent, opts=undefined, *_):
    """A hollow walnut case with a secured lid and two opposite handover grips."""
    if opts is undefined:
        opts = Obj()
    g = seat(K.dynamic(parent, uid("LiddedBox", opts.name)), opts)
    wood = K.m.walnut if nil(opts.wood) else opts.wood
    metal = K.m.brass if nil(opts.trim) else opts.trim
    width = 0.20
    depth = 0.14
    height = 0.065
    K.roundedBox(g, wood, 0, 0.003, 0, width, 0.006, depth, bevel(0.0015)).name = "bottom"
    surround(K, g, wood, 0.092, 0.062, [[0, 0.006], [0.007, 0.006], [0.008, 0.007], [0.008, 0.046], [0.007, 0.047], [0,
        0.047]]).name = "walls"
    surround(K, g, K.m.ebony, 0.092, 0.062, barProfile(0, 0.006, 0.047, 0.048)).name = "lidSeam"
    lid = K.roundedBox(g, wood, 0, 0.055, 0, width, 0.014, depth, bevel(0.002))
    K.applyAssemblyUVs(lid, g).name = "lid"
    star = starPath(0, 0, 0.022, 0.008, 8)
    panel = plate(K, g, wood, rectPath(-0.085, 0.085, -0.055, 0.055), 0.062, height, Obj(holes=[star]))
    panel.rotation.x = -HALF_PI
    K.applyAssemblyUVs(panel, g)
    surround(K, g, metal, 0.085, 0.055, barProfile(0, 0.0016, 0.062, 0.063)).name = "stringing"
    inlay = plate(K, g, metal, star, 0.062, height)
    inlay.rotation.x = -HALF_PI
    inlay.name = "compassInlay"
    for s in SIGNS:
        x = s * 0.059
        K.box(g, metal, x, 0.046, -0.0705, 0.026, 0.018, 0.001)
        K.cyl(g, metal, x, 0.0475, -0.072, 0.002, 0.027, 10).rotation.z = HALF_PI
    K.roundedBox(g, metal, 0, 0.043, 0.071, 0.026, 0.027, 0.002, bevel(0.0008)).name = "hasp"
    K.egg(g, K.m.bronzeDark, 0, 0.037, 0.072, 0.006, 0.004, 0.003)
    tagProp(g, merge(Obj(id=g.name, held=opts.held, com="measured"), bodySpec(g,
        STREET_SERVICE_VARIANTS["decor.lidded_box"])))
    tagAnchors(g, Obj(grips=[Obj(name="foreEdge" if s > 0 else "spineEdge", at=[s * width / 2, height / 2, 0], y=[0, 0,
        s], z=[s, 0, 0], radius=height / 2, length=depth, hands=1, role="support", handPose="book_hold") for s in [1,
        -1]]))
    return expose(g, Obj(), Obj(), Obj(width=width, depth=depth, height=height, rigidBase=True))

STREET_SERVICE_CATALOG = freeze_data(Obj(createStreetShelter=createStreetShelter,
    createServiceTrolley=createServiceTrolley, createLiddedBox=createLiddedBox))
