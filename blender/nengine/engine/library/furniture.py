# SPDX-License-Identifier: MIT
# Translated from src/library/furniture.js. Do not edit.
"""NEngine Ergonomic Furniture Catalog (14 Grounded Auto-Tagged Pieces)

Every piece stands on local y = 0, declares its collision solids with `tagFurniture`,
and registers every support plane with `tagSurface` (exact `topY`, `underApronY`, and
edge classes). Desks and tables maintain `underApronY - seatY >= 0.22 m` against every
matching chair; `pairChairToDesk()` enforces this ergonomic invariant.
Sitters face local +Z on chairs; the user edge of a desk or bench is local +Z.
"""
import math
from ..js import (Error, Obj, at, div, fields as js_fields, fixed, freeze_data, get, irange, iround, merge, nil, same,
    text, undefined)
from ..validation.spatial_tags import tagSurface, tagFurniture, tagDoorSwing, tagEnclosure
from ..core.math import clamp
from .common import (uid, seat, solidBox, solidSpan, expose, gripAnchor)
from .bodies import bodySpec, measureBody
from .anchors import tagAnchors
from .physical import defineVariants, designRow, inertiaAboutAxis

KNEE_CLEARANCE_MIN = 0.22
pi = math.pi

def pulls(K, parent, x, y, z, width=0.09):
    K.rod(parent, K.m.brass, [x - width / 2, y, z + 0.018], [x + width / 2, y, z + 0.018], 0.005, 8)
    for s in [-1, 1]:
        K.rod(parent, K.m.brass, [x + s * width * 0.42, y, z], [x + s * width * 0.42, y, z + 0.018], 0.004, 8)

def createExecutiveDesk(K, parent, opts=undefined, *_):
    """Twin-pedestal writing desk with kneehole, user-side drawer banks, and modesty panel."""
    if opts is undefined:
        opts = Obj()
    width, depth, topY, backEdge = js_fields(opts, width=1.6, depth=0.8, topY=0.76, backEdge="free")
    name = uid("ExecutiveDesk", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)
    slab = 0.04
    apron = 0.04
    underApronY = topY - slab - apron
    pedW = 0.4
    pedD = depth - 0.1
    pedX = width / 2 - 0.03 - pedW / 2
    kneeW = width - 2 * (0.03 + pedW)

    K.roundedSlab(g, m.walnut, 0, topY - slab, 0, width, slab, depth, 0.014).name = f"{text(name)}.top"
    K.roundedSlab(g, m.brass, 0, topY - slab + 0.008, 0, width + 0.003, 0.006, depth + 0.003,
        0.015).name = f"{text(name)}.banding"
    K.boxOn(g, m.walnut, 0, underApronY, depth / 2 - 0.06, kneeW, apron, 0.02).name = f"{text(name)}.apronFront"
    K.boxOn(g, m.walnut, 0, underApronY, -depth / 2 + 0.05, width - 0.1, apron, 0.02).name = f"{text(name)}.apronBack"
    K.box(g, m.oak, 0, 0.42, -depth / 2 + 0.085, kneeW + 0.002, 0.5, 0.018).name = f"{text(name)}.modesty"

    solids = [solidSpan("top", -width / 2, width / 2, underApronY, topY, -depth / 2, depth / 2), solidBox("modesty", 0,
        0.42, -depth / 2 + 0.085, kneeW, 0.5, 0.018)]

    for sx in [-1, 1]:
        x = sx * pedX
        K.boxOn(g, m.suit, x, 0, 0, pedW - 0.03, 0.06, pedD - 0.03).name = f"{text(name)}.plinth"
        K.boxOn(g, m.walnut, x, 0.06, 0, pedW, underApronY - 0.06, pedD).name = f"{text(name)}.pedestal"
        for i in range(3):
            y = 0.09 + i * 0.196
            K.boxOn(g, m.oak, x, y, pedD / 2 + 0.006, pedW - 0.05, 0.176, 0.012).name = f"{text(name)}.drawer"
            pulls(K, g, x, y + 0.088, pedD / 2 + 0.012)
        solids.append(solidSpan("pedestalLeft" if sx < 0 else "pedestalRight", x - pedW / 2, x + pedW / 2, 0,
            underApronY, -pedD / 2, pedD / 2 + 0.03))

    surface = tagSurface(g, Obj(id=f"{text(name)}.top", type="desk", topY=topY, underApronY=underApronY,
        rect=Obj(minX=-width / 2, maxX=width / 2, minZ=-depth / 2, maxZ=depth / 2), edges=Obj(maxZ="user_edge",
        minZ=backEdge, minX="free", maxX="free")))
    tagFurniture(g, merge(Obj(id=name, kind="desk", solids=solids, wallBacked=opts.wallBacked), bodySpec(g,
        FURNITURE_VARIANTS["table.executive_desk"])))
    tagAnchors(g, Obj(rest=forearmRest(kneeW, topY, depth / 2)))
    return expose(g, Obj(), Obj(seatSpot=K.anchor(g, f"{text(name)}.seatSpot", 0, 0, depth / 2 + 0.18)),
        Obj(width=width, depth=depth, topY=topY, underApronY=underApronY, kneeWidth=kneeW, surfaceId=surface.id))

def createSeminarTable(K, parent, opts=undefined, *_):
    """Long seminar table on four turned legs with an H-stretcher; sitters use both long edges."""
    if opts is undefined:
        opts = Obj()
    width, depth, topY = js_fields(opts, width=2.4, depth=1.0, topY=0.74)
    name = uid("SeminarTable", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)
    slab = 0.036
    apron = 0.03
    underApronY = topY - slab - apron
    lx = width / 2 - 0.14
    lz = depth / 2 - 0.12

    K.roundedSlab(g, m.oak, 0, topY - slab, 0, width, slab, depth, 0.03).name = f"{text(name)}.top"
    solids = [solidSpan("top", -width / 2, width / 2, underApronY, topY, -depth / 2, depth / 2)]

    for sx in [-1, 1]:
        for sz in [-1, 1]:
            K.lathe(g, m.walnut, [[0, 0], [0.03, 0], [0.034, 0.03], [0.026, 0.08], [0.04, 0.3], [0.034,
                underApronY - 0.09], [0.044, underApronY - 0.04], [0.044, underApronY + apron], [0,
                underApronY + apron]], sx * lx, 0, sz * lz, 16).name = f"{text(name)}.leg"
            solids.append(solidBox("leg", sx * lx, (underApronY + apron) / 2, sz * lz, 0.088, underApronY + apron,
                0.088))
        K.boxOn(g, m.walnut, sx * lx, underApronY, 0, 0.022, apron, 2 * lz - 0.088).name = f"{text(name)}.apronEnd"
        K.box(g, m.walnut, sx * lx, 0.13, 0, 0.03, 0.04, 2 * lz - 0.07).name = f"{text(name)}.stretcherEnd"
        solids.append(solidBox("stretcherEnd", sx * lx, 0.13, 0, 0.03, 0.04, 2 * lz - 0.07))

    for sz in [-1, 1]:
        K.boxOn(g, m.walnut, 0, underApronY, sz * lz, 2 * lx - 0.088, apron, 0.022).name = f"{text(name)}.apronLong"
    K.box(g, m.walnut, 0, 0.13, 0, 2 * lx - 0.03, 0.04, 0.03).name = f"{text(name)}.stretcher"
    solids.append(solidBox("stretcher", 0, 0.13, 0, 2 * lx - 0.03, 0.04, 0.03))

    surface = tagSurface(g, Obj(id=f"{text(name)}.top", type="table", topY=topY, underApronY=underApronY,
        rect=Obj(minX=-width / 2, maxX=width / 2, minZ=-depth / 2, maxZ=depth / 2), edges=Obj(maxZ="user_edge",
        minZ="user_edge", minX="free", maxX="free")))
    tagFurniture(g, merge(Obj(id=name, kind="table", solids=solids), bodySpec(g, FURNITURE_VARIANTS["table.seminar"])))
    tagAnchors(g, Obj(rest=[forearmRest(2 * lx, topY, depth / 2), forearmRest(2 * lx, topY, depth / 2, -1)]))
    return expose(g, Obj(), Obj(), Obj(width=width, depth=depth, topY=topY, underApronY=underApronY,
        surfaceId=surface.id))

def createDraftingBench(K, parent, opts=undefined, *_):
    """Standing-height drafting bench: trestle frame, hinged drawing board, and level front tool ledge."""
    if opts is undefined:
        opts = Obj()
    width, depth, topY, tiltDeg = js_fields(opts, width=1.5, depth=0.8, topY=0.92, tiltDeg=18)
    name = uid("DraftingBench", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)
    slab = 0.03
    apron = 0.04
    underApronY = topY - slab - apron
    hingeZ = 0.08
    boardLen = depth / 2 + hingeZ - 0.03

    K.roundedSlab(g, m.oak, 0, topY - slab, 0, width, slab, depth, 0.01).name = f"{text(name)}.top"
    solids = [solidSpan("top", -width / 2, width / 2, underApronY, topY, -depth / 2, depth / 2)]

    for sx in [-1, 1]:
        x = sx * (width / 2 - 0.12)
        for sz in [-1, 1]:
            K.boxOn(g, m.walnut, x, 0, sz * (depth / 2 - 0.09), 0.06, underApronY + apron,
                0.06).name = f"{text(name)}.leg"
            solids.append(solidBox("leg", x, (underApronY + apron) / 2, sz * (depth / 2 - 0.09), 0.06,
                underApronY + apron, 0.06))
        K.box(g, m.walnut, x, 0.16, 0, 0.04, 0.05, depth - 0.24).name = f"{text(name)}.foot"
        K.boxOn(g, m.walnut, x, underApronY, 0, 0.03, apron, depth - 0.24).name = f"{text(name)}.apronEnd"
        solids.append(solidBox("foot", x, 0.16, 0, 0.04, 0.05, depth - 0.24))
    K.box(g, m.walnut, 0, 0.16, -depth / 2 + 0.09, width - 0.3, 0.05, 0.03).name = f"{text(name)}.rail"
    solids.append(solidBox("rail", 0, 0.16, -depth / 2 + 0.09, width - 0.3, 0.05, 0.03))

    pivot = K.dynamic(g, f"{text(name)}.boardPivot", 0, topY, hingeZ)
    K.boxOn(pivot, m.linen, 0, 0.004, -boardLen / 2, width - 0.1, 0.018, boardLen).name = f"{text(name)}.board"
    K.boxOn(pivot, m.brass, 0, 0.022, -0.012, width - 0.1, 0.008, 0.02).name = f"{text(name)}.pencilStop"
    strut = K.dynamic(g, f"{text(name)}.strut", 0, topY, hingeZ - boardLen * 0.78)
    K.boxOn(strut, m.brass, 0, 0, 0, 0.012, 1, 0.012).name = f"{text(name)}.strutBar"

    def setTilt(deg, *_):
        a = deg * pi / 180
        pivot.rotation.x = a
        strut.scale.y = max(0.004, boardLen * 0.78 * math.tan(a))

    setTilt(tiltDeg)

    rise = boardLen * math.sin(tiltDeg * pi / 180) + 0.03
    solids.append(solidSpan("board", -width / 2 + 0.05, width / 2 - 0.05, topY, topY + rise, hingeZ - boardLen, hingeZ))

    surface = tagSurface(g, Obj(id=f"{text(name)}.ledge", type="ledge", topY=topY, underApronY=underApronY,
        rect=Obj(minX=-width / 2, maxX=width / 2, minZ=hingeZ + 0.02, maxZ=depth / 2), edges=Obj(maxZ="user_edge",
        minZ="bounded", minX="open_side", maxX="open_side")))
    tagFurniture(g, merge(Obj(id=name, kind="bench", solids=solids), bodySpec(g,
        FURNITURE_VARIANTS["table.drafting_bench"])))
    tagAnchors(g, Obj(rest=forearmRest(width - 0.2, topY, depth / 2)))
    return expose(g, Obj(setTilt=setTilt), Obj(board=pivot), Obj(width=width, depth=depth, topY=topY,
        underApronY=underApronY, surfaceId=surface.id))

def createWorkbench(K, parent, opts=undefined, *_):
    """Heavy joiner's workbench: thick top, square legs, lower shelf, and user-side face vise."""
    if opts is undefined:
        opts = Obj()
    width, depth, topY, backEdge = js_fields(opts, width=2.0, depth=0.75, topY=0.92, backEdge="free")
    name = uid("Workbench", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)
    slab = 0.05
    apron = 0.025
    underApronY = topY - slab - apron
    lx = width / 2 - 0.14
    lz = depth / 2 - 0.09
    shelfY = 0.22

    K.roundedSlab(g, m.oak, 0, topY - slab, 0, width, slab, depth, 0.008).name = f"{text(name)}.top"
    solids = [solidSpan("top", -width / 2, width / 2, underApronY, topY, -depth / 2, depth / 2)]

    for sx in [-1, 1]:
        for sz in [-1, 1]:
            K.boxOn(g, m.walnut, sx * lx, 0, sz * lz, 0.09, underApronY + apron, 0.09).name = f"{text(name)}.leg"
            solids.append(solidBox("leg", sx * lx, (underApronY + apron) / 2, sz * lz, 0.09, underApronY + apron, 0.09))
        K.boxOn(g, m.walnut, sx * lx, underApronY, 0, 0.03, apron, 2 * lz - 0.09).name = f"{text(name)}.apronEnd"
    for sz in [-1, 1]:
        K.boxOn(g, m.walnut, 0, underApronY, sz * lz, 2 * lx - 0.09, apron, 0.03).name = f"{text(name)}.apronLong"
    K.boxOn(g, m.oak, 0, shelfY - 0.03, 0, 2 * lx - 0.09, 0.03, 2 * lz + 0.09).name = f"{text(name)}.shelf"
    solids.append(solidBox("shelf", 0, shelfY - 0.015, 0, 2 * lx - 0.09, 0.03, 2 * lz + 0.09))

    vx = -width / 2 + 0.36
    K.box(g, m.walnut, vx, topY - 0.11, depth / 2 + 0.035, 0.26, 0.16, 0.05).name = f"{text(name)}.viseJaw"
    K.rod(g, m.brass, [vx, topY - 0.13, depth / 2 - 0.06], [vx, topY - 0.13, depth / 2 + 0.12], 0.012,
        12).name = f"{text(name)}.viseScrew"
    K.rod(g, m.steel, [vx - 0.09, topY - 0.13, depth / 2 + 0.11], [vx + 0.09, topY - 0.13, depth / 2 + 0.11], 0.006,
        8).name = f"{text(name)}.viseBar"
    solids.append(solidSpan("vise", vx - 0.13, vx + 0.13, topY - 0.19, topY - 0.03, depth / 2, depth / 2 + 0.125))

    surface = tagSurface(g, Obj(id=f"{text(name)}.top", type="bench", topY=topY, underApronY=underApronY,
        rect=Obj(minX=-width / 2, maxX=width / 2, minZ=-depth / 2, maxZ=depth / 2), edges=Obj(maxZ="user_edge",
        minZ=backEdge, minX="free", maxX="free")))
    shelf = tagSurface(g, Obj(id=f"{text(name)}.shelf", type="shelf", topY=shelfY, rect=Obj(minX=-lx + 0.045,
        maxX=lx - 0.045, minZ=-lz - 0.045, maxZ=lz + 0.045), edges=Obj(maxZ="free", minZ="free", minX="bounded",
        maxX="bounded")))
    tagFurniture(g, merge(Obj(id=name, kind="bench", solids=solids, wallBacked=opts.wallBacked), bodySpec(g,
        FURNITURE_VARIANTS["table.workbench"])))
    tagAnchors(g, Obj(rest=forearmRest(width - 0.2, topY, depth / 2)))
    return expose(g, Obj(), Obj(), Obj(width=width, depth=depth, topY=topY, underApronY=underApronY,
        surfaceId=surface.id, shelfId=shelf.id, shelfY=shelfY))

UP = [0, 1, 0]
FRONT = [0, 0, 1]

# Forearm rest along a user edge at local +Z, or at -Z when `side` is -1.
def forearmRest(width, topY, edgeZ, side=1, *_):
    return Obj(kind="forearm", at=[0, topY, side * (edgeZ - 0.12)], y=UP, z=[0, 0, side], width=width, depth=0.24)

def seatFrame(node, height, fields):
    return merge(Obj(node=node, y=UP, z=FRONT, height=height, sitters=1, legless=False, pitch=0, backPitch=0,
        backHeight=None, armHeight=None), fields)

def chairTag(g, name, seatY, solids, info, variantId, anchors):
    tagFurniture(g, merge(Obj(id=name, kind="chair", seatY=seatY, solids=solids), bodySpec(g,
        FURNITURE_VARIANTS[variantId])))
    tagAnchors(g, anchors)
    return expose(g, Obj(), Obj(), merge(Obj(seatY=seatY), info))

def createStudyChair(K, parent, opts=undefined, *_):
    """Slat-back side chair with a leather seat pad."""
    if opts is undefined:
        opts = Obj()
    seatY = opts.seatY
    if seatY is undefined:
        seatY = 0.45
    name = uid("StudyChair", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)
    boardY = seatY - 0.05

    K.roundedSlab(g, m.oak, 0, boardY, 0, 0.42, 0.03, 0.4, 0.03).name = f"{text(name)}.seat"
    K.roundedSlab(g, m.leather, 0, boardY + 0.03, 0.005, 0.37, 0.02, 0.35, 0.04).name = f"{text(name)}.pad"
    solids = [solidSpan("seat", -0.21, 0.21, boardY, seatY, -0.2, 0.2)]

    for sx in [-1, 1]:
        K.cylOn(g, m.walnut, sx * 0.17, 0, 0.16, 0.015, boardY, 12, 0.019).name = f"{text(name)}.legFront"
        K.cylOn(g, m.walnut, sx * 0.17, 0, -0.17, 0.016, 0.9, 12, 0.017).name = f"{text(name)}.legBack"
        solids.extend([solidBox("legFront", sx * 0.17, boardY / 2, 0.16, 0.04, boardY, 0.04), solidBox("legBack",
            sx * 0.17, boardY / 2, -0.17, 0.04, boardY, 0.04)])
    K.box(g, m.walnut, 0, 0.865, -0.17, 0.36, 0.07, 0.022).name = f"{text(name)}.topRail"
    K.box(g, m.walnut, 0, 0.56, -0.17, 0.32, 0.035, 0.02).name = f"{text(name)}.lowRail"
    for x in [-0.1, 0, 0.1]:
        K.box(g, m.oak, x, 0.7, -0.17, 0.045, 0.25, 0.012).name = f"{text(name)}.slat"
    for sz in [-1, 1]:
        K.box(g, m.walnut, 0, 0.2, sz * 0.165, 0.31, 0.022, 0.018).name = f"{text(name)}.rung"
    solids.append(solidSpan("back", -0.19, 0.19, seatY, 0.9, -0.19, -0.15))
    sit = K.anchor(g, f"{text(name)}.seatAnchor", 0, seatY, -0.01)
    return chairTag(g, name, seatY, solids, Obj(depth=0.4, width=0.42), "chair.study", Obj(seat=seatFrame(sit, seatY,
        Obj(width=0.42, depth=0.4, backHeight=0.9))))

def createArmchair(K, parent, opts=undefined, *_):
    """Low leather club chair with rolled arms."""
    if opts is undefined:
        opts = Obj()
    seatY = opts.seatY
    if seatY is undefined:
        seatY = 0.42
    name = uid("Armchair", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    for sx in [-1, 1]:
        for sz in [-1, 1]:
            K.cylOn(g, m.walnut, sx * 0.28, 0, sz * 0.28, 0.022, 0.07, 10, 0.03).name = f"{text(name)}.foot"
    K.boxOn(g, m.leather, 0, 0.07, 0, 0.72, 0.23, 0.72).name = f"{text(name)}.base"
    K.roundedSlab(g, m.leather, 0, 0.3, 0.05, 0.5, seatY - 0.3, 0.56, 0.05).name = f"{text(name)}.cushion"
    for sx in [-1, 1]:
        K.boxOn(g, m.leather, sx * 0.305, 0.3, 0, 0.11, 0.26, 0.72).name = f"{text(name)}.arm"
        roll = K.cyl(g, m.leather, sx * 0.305, 0.57, 0, 0.062, 0.72, 14)
        roll.rotation.x = pi / 2
        roll.name = f"{text(name)}.armRoll"
    K.boxOn(g, m.leather, 0, 0.3, -0.29, 0.5, 0.56, 0.14).name = f"{text(name)}.back"
    cap = K.cyl(g, m.leather, 0, 0.86, -0.29, 0.07, 0.5, 14)
    cap.rotation.z = pi / 2
    cap.name = f"{text(name)}.backRoll"

    solids = [solidSpan("base", -0.36, 0.36, 0, 0.3, -0.36, 0.36), solidSpan("cushion", -0.25, 0.25, 0.3, seatY, -0.23,
        0.33), solidSpan("armLeft", -0.36, -0.25, 0.3, 0.632, -0.36, 0.36), solidSpan("armRight", 0.25, 0.36, 0.3,
        0.632, -0.36, 0.36), solidSpan("back", -0.25, 0.25, 0.3, 0.93, -0.36, -0.22)]
    sit = K.anchor(g, f"{text(name)}.seatAnchor", 0, seatY, 0.02)
    return chairTag(g, name, seatY, solids, Obj(depth=0.72, width=0.72), "chair.club_armchair", Obj(seat=seatFrame(sit,
        seatY, Obj(width=0.5, depth=0.55, backHeight=0.93, armHeight=0.632)), rest=[Obj(kind="elbow", at=[side * 0.305,
        0.632, 0.08], y=UP, z=FRONT, width=0.1, depth=0.5) for side in [-1, 1]]))

def createLectureStool(K, parent, opts=undefined, *_):
    """Tall round lecture stool on four splayed legs with a brass foot ring."""
    if opts is undefined:
        opts = Obj()
    seatY = opts.seatY
    if seatY is undefined:
        seatY = 0.62
    name = uid("LectureStool", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    K.lathe(g, m.oak, [[0, seatY - 0.036], [0.16, seatY - 0.036], [0.17, seatY - 0.02], [0.165, seatY - 0.004], [0.14,
        seatY], [0, seatY]], 0, 0, 0, 24).name = f"{text(name)}.seat"

    solids = [solidSpan("seat", -0.17, 0.17, seatY - 0.036, seatY, -0.17, 0.17)]
    for i in range(4):
        a = pi / 4 + i * pi / 2
        cx = math.cos(a)
        cz = math.sin(a)
        K.rod(g, m.walnut, [cx * 0.21, 0.006, cz * 0.21], [cx * 0.1, seatY - 0.03, cz * 0.1], 0.016,
            10).name = f"{text(name)}.leg"
        K.cylOn(g, m.walnut, cx * 0.21, 0, cz * 0.21, 0.022, 0.008, 10).name = f"{text(name)}.pad"
        solids.append(solidBox("leg", cx * 0.155, (seatY - 0.03) / 2, cz * 0.155, 0.15, seatY - 0.03, 0.15))
    K.ring(g, m.brass, 0, 0.24, 0, 0.165, 0.008, 28).name = f"{text(name)}.footRing"
    sit = K.anchor(g, f"{text(name)}.seatAnchor", 0, seatY, 0)
    return chairTag(g, name, seatY, solids, Obj(depth=0.34, width=0.34, footRingY=0.24), "chair.lecture_stool",
        Obj(seat=seatFrame(sit, seatY, Obj(width=0.33, depth=0.33)), rest=Obj(kind="foot", at=[0, 0.248, 0.165], y=UP,
        z=FRONT, width=0.2, depth=0.016)))

def createHoverChair(K, parent, opts=undefined, *_):
    """Suspensor lounge chair: grounded induction base supporting a floating seat shell."""
    if opts is undefined:
        opts = Obj()
    seatY = opts.seatY
    if seatY is undefined:
        seatY = 0.44
    name = uid("HoverChair", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    K.lathe(g, m.bronzeDark, [[0, 0], [0.3, 0], [0.31, 0.012], [0.27, 0.04], [0.12, 0.052], [0, 0.052]], 0, 0, 0,
        32).name = f"{text(name)}.base"
    K.ring(g, m.ironGall, 0, 0.044, 0, 0.2, 0.006, 32).name = f"{text(name)}.coil"

    shell = K.dynamic(g, f"{text(name)}.shell", 0, 0, 0)
    K.lathe(shell, m.slate, [[0, seatY - 0.2], [0.14, seatY - 0.19], [0.25, seatY - 0.13], [0.28, seatY - 0.06], [0,
        seatY - 0.06]], 0, 0, 0, 28).name = f"{text(name)}.keel"
    K.roundedSlab(shell, m.woolTwill, 0, seatY - 0.06, 0.02, 0.5, 0.06, 0.5, 0.09).name = f"{text(name)}.pan"
    K.curvedPanel(shell, m.slate, Obj(rxTop=0.27, rzTop=0.27, rxBot=0.27, rzBot=0.27, yTop=0.5, yBot=-0.02,
        thetaStart=pi - 1.15, thetaEnd=pi + 1.15, thickness=0.03, segsU=18, segsV=5,
        y=seatY)).name = f"{text(name)}.back"
    K.ring(shell, m.ironGall, 0, seatY - 0.16, 0, 0.2, 0.005, 32).name = f"{text(name)}.field"
    seatAnchor = K.anchor(shell, f"{text(name)}.seatAnchor", 0, seatY, 0.02)

    def setHover(t, *_):
        shell.position.y = 0.006 * math.sin(2 * pi * 0.21 * t)

    solids = [solidSpan("base", -0.31, 0.31, 0, 0.052, -0.31, 0.31), solidSpan("pan", -0.28, 0.28, seatY - 0.2, seatY,
        -0.28, 0.28), solidSpan("back", -0.285, 0.285, seatY, seatY + 0.5, -0.285, -0.1)]
    chairTag(g, name, seatY, solids, Obj(depth=0.56, width=0.56), "chair.hover", Obj(seat=seatFrame(seatAnchor, seatY,
        Obj(width=0.5, depth=0.48, backHeight=seatY + 0.5))))
    return expose(g, Obj(setHover=setHover), Obj(seat=seatAnchor, shell=shell))

def createBookcase(K, parent, opts=undefined, *_):
    """Open bookcase. Each shelf is a tagged ledge with a free front lip, bounded sides, and rear panel."""
    if opts is undefined:
        opts = Obj()
    width, height, depth, shelves = js_fields(opts, width=1.0, height=2.0, depth=0.3, shelves=5)
    name = uid("Bookcase", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)
    side = 0.03
    board = 0.025
    plinth = 0.08
    backZ = -depth / 2 + 0.012

    for sx in [-1, 1]:
        K.boxOn(g, m.walnut, sx * (width / 2 - side / 2), 0, 0, side, height, depth).name = f"{text(name)}.side"
    K.boxOn(g, m.oak, 0, plinth, -depth / 2 + 0.006, width - 2 * side, height - plinth - board,
        0.012).name = f"{text(name)}.back"
    K.boxOn(g, m.suit, 0, 0, -0.01, width - 2 * side, plinth, depth - 0.04).name = f"{text(name)}.plinth"
    K.boxOn(g, m.walnut, 0, height - board, 0, width - 2 * side, board, depth).name = f"{text(name)}.topBoard"
    K.boxOn(g, m.walnut, 0, height, 0.015, width + 0.04, 0.05, depth + 0.03).name = f"{text(name)}.cornice"

    solids = [solidSpan("sideLeft", -width / 2, -width / 2 + side, 0, height, -depth / 2, depth / 2),
        solidSpan("sideRight", width / 2 - side, width / 2, 0, height, -depth / 2, depth / 2), solidSpan("back",
        -width / 2, width / 2, 0, height, -depth / 2, backZ), solidSpan("plinth", -width / 2, width / 2, 0, plinth,
        -depth / 2, depth / 2 - 0.03), solidSpan("cornice", -width / 2 - 0.02, width / 2 + 0.02, height - board,
        height + 0.05, -depth / 2, depth / 2 + 0.03)]

    pitch = div(height - board - plinth - board, shelves)
    shelfIds = []
    shelfTops = []
    for i in irange(shelves):
        top = plinth + board + i * pitch
        K.boxOn(g, m.walnut, 0, top - board, 0.003, width - 2 * side, board, depth
            - 0.006).name = f"{text(name)}.shelf.{i}"
        solids.append(solidSpan(f"shelf.{i}", -width / 2 + side, width / 2 - side, top - board, top, -depth / 2,
            depth / 2))
        tag = tagSurface(g, Obj(id=f"{text(name)}.shelf.{i}", type="shelf", topY=top, rect=Obj(minX=-width / 2 + side,
            maxX=width / 2 - side, minZ=backZ, maxZ=depth / 2), edges=Obj(maxZ="free", minZ="wall_backed",
            minX="bounded", maxX="bounded")))
        tagEnclosure(g, Obj(id=f"{text(name)}.bay.{i}", scope="compartment", rect=Obj(minX=-width / 2 + side,
            maxX=width / 2 - side, minZ=backZ, maxZ=depth / 2), edges=Obj(minZ="solid", maxX="solid", maxZ="open",
            minX="solid"), minY=top, maxY=top + pitch - board if i < shelves - 1 else height - board,
            surfaceIds=[tag.id]))
        shelfIds.append(tag.id)
        shelfTops.append(top)
    tagFurniture(g, merge(Obj(id=name, kind="bookcase", cabinetry=True, solids=solids, wallBacked=opts.wallBacked),
        bodySpec(g, FURNITURE_VARIANTS["storage.bookcase"])))
    return expose(g, Obj(), Obj(), Obj(width=width, height=height, depth=depth, shelfIds=shelfIds, shelfTops=shelfTops,
        shelfClear=pitch - board, shelfDepth=depth / 2 - backZ))

def createVitrineCase(K, parent, opts=undefined, *_):
    """Museum vitrine: timber base cabinet under a brass-framed glass hood with a fully bounded deck."""
    if opts is undefined:
        opts = Obj()
    width, depth, deckY, hood = js_fields(opts, width=0.9, depth=0.5, deckY=0.9, hood=0.5)
    name = uid("VitrineCase", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    K.boxOn(g, m.suit, 0, 0, 0, width - 0.06, 0.05, depth - 0.06).name = f"{text(name)}.plinth"
    K.boxOn(g, m.walnut, 0, 0.05, 0, width - 0.02, deckY - 0.08, depth - 0.02).name = f"{text(name)}.cabinet"
    K.roundedSlab(g, m.walnut, 0, deckY - 0.03, 0, width, 0.03, depth, 0.01).name = f"{text(name)}.deck"
    for sx in [-1, 1]:
        K.boxOn(g, m.oak, sx * (width / 4 - 0.005), 0.1, depth / 2 - 0.006, width / 2 - 0.05, deckY - 0.2,
            0.012).name = f"{text(name)}.door"

    ix = width / 2 - 0.035
    iz = depth / 2 - 0.035
    glass = 0.006
    for sx in [-1, 1]:
        K.boxOn(g, m.clearGlass, sx * ix, deckY, 0, glass, hood, 2 * iz).name = f"{text(name)}.glassSide"
        for sz in [-1, 1]:
            K.rod(g, m.brass, [sx * ix, deckY, sz * iz], [sx * ix, deckY + hood, sz * iz], 0.006,
                8).name = f"{text(name)}.post"
    for sz in [-1, 1]:
        K.boxOn(g, m.clearGlass, 0, deckY, sz * iz, 2 * ix, hood, glass).name = f"{text(name)}.glassFace"
    K.boxOn(g, m.clearGlass, 0, deckY + hood, 0, 2 * ix, glass, 2 * iz).name = f"{text(name)}.glassTop"
    for sz in [-1, 1]:
        K.rod(g, m.brass, [-ix, deckY + hood, sz * iz], [ix, deckY + hood, sz * iz], 0.006,
            8).name = f"{text(name)}.rail"
    for sx in [-1, 1]:
        K.rod(g, m.brass, [sx * ix, deckY + hood, -iz], [sx * ix, deckY + hood, iz], 0.006,
            8).name = f"{text(name)}.rail"

    tagEnclosure(g, Obj(id=f"{text(name)}.hood", scope="compartment", rect=Obj(minX=-ix + glass * 0.5,
        maxX=ix - glass * 0.5, minZ=-iz + glass * 0.5, maxZ=iz - glass * 0.5), edges=Obj(minZ="solid", maxX="solid",
        maxZ="solid", minX="solid"), minY=deckY, maxY=deckY + hood, surfaceIds=[f"{text(name)}.deck"]))
    surface = tagSurface(g, Obj(id=f"{text(name)}.deck", type="pedestal", topY=deckY, rect=Obj(minX=-ix + 0.01,
        maxX=ix - 0.01, minZ=-iz + 0.01, maxZ=iz - 0.01), edges=Obj(maxZ="bounded", minZ="bounded", minX="bounded",
        maxX="bounded")))
    tagFurniture(g, merge(bodySpec(g, FURNITURE_VARIANTS["storage.vitrine"]), id=name, kind="vitrine", cabinetry=True,
        wallBacked=opts.wallBacked, solids=[solidSpan("cabinet", -width / 2, width / 2, 0, deckY, -depth / 2,
        depth / 2), solidSpan("glassLeft", -ix - glass / 2, -ix + glass / 2, deckY, deckY + hood, -iz, iz),
        solidSpan("glassRight", ix - glass / 2, ix + glass / 2, deckY, deckY + hood, -iz, iz), solidSpan("glassBack",
        -ix, ix, deckY, deckY + hood, -iz - glass / 2, -iz + glass / 2), solidSpan("glassFront", -ix, ix, deckY,
        deckY + hood, iz - glass / 2, iz + glass / 2), solidSpan("glassTop", -ix, ix, deckY + hood,
        deckY + hood + glass, -iz, iz)]))
    return expose(g, Obj(), Obj(), Obj(width=width, depth=depth, deckY=deckY, hood=hood, surfaceId=surface.id))

def createDrawerCabinet(K, parent, opts=undefined, *_):
    """Three-drawer cabinet with sliding drawers and brass pulls."""
    if opts is undefined:
        opts = Obj()
    width, depth, topY, backEdge = js_fields(opts, width=0.9, depth=0.48, topY=0.85, backEdge="free")
    name = uid("DrawerCabinet", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    K.boxOn(g, m.suit, 0, 0, -0.01, width - 0.05, 0.07, depth - 0.05).name = f"{text(name)}.plinth"
    K.boxOn(g, m.walnut, 0, 0.07, 0, width - 0.02, topY - 0.1, depth - 0.02).name = f"{text(name)}.carcass"
    K.roundedSlab(g, m.walnut, 0, topY - 0.03, 0, width, 0.03, depth, 0.01).name = f"{text(name)}.top"

    drawers = []
    faceH = (topY - 0.14) / 3
    for i in range(3):
        y = 0.09 + i * (faceH + 0.006)
        d = K.dynamic(g, f"{text(name)}.drawer.{i}", 0, y, depth / 2 - 0.01)
        K.boxOn(d, m.oak, 0, 0, 0.007, width - 0.07, faceH, 0.014).name = f"{text(name)}.face"
        K.boxOn(d, m.oak, 0, 0.012, -0.16, width - 0.11, faceH - 0.03, 0.31).name = f"{text(name)}.box"
        pulls(K, d, 0, faceH / 2, 0.014, 0.12)
        gripAnchor(K, d, f"{text(name)}.pull.{i}", 0, faceH / 2, 0.034)
        drawers.append(d)

    def setDrawer(i=undefined, u=undefined, *_):
        drawer = at(drawers, iround(i))
        if drawer:
            drawer.position.z = depth / 2 - 0.01 + 0.26 * clamp(u, 0, 1)

    surface = tagSurface(g, Obj(id=f"{text(name)}.top", type="counter", topY=topY, rect=Obj(minX=-width / 2,
        maxX=width / 2, minZ=-depth / 2, maxZ=depth / 2), edges=Obj(maxZ="free", minZ=backEdge, minX="free",
        maxX="free")))
    tagFurniture(g, merge(bodySpec(g, FURNITURE_VARIANTS["storage.drawer_cabinet"]), id=name, kind="cabinet",
        cabinetry=True, wallBacked=opts.wallBacked, solids=[solidSpan("carcass", -width / 2, width / 2, 0, topY,
        -depth / 2, depth / 2 + 0.03)]))
    drawerMass = measureBody(g, FURNITURE_VARIANTS["storage.drawer_cabinet"].body, Obj(under=drawers[0])).mass
    tagAnchors(g, Obj(slider=[Obj(name=f"drawer.{text(i)}", at=d.position.toArray(), x=FRONT, y=UP, min=0, max=0.26,
        mass=drawerMass) for i, d in enumerate(drawers)], handle=[Obj(node=d, name=f"drawer.{text(i)}", at=[0,
        faceH / 2, 0.034], y=[1, 0, 0], z=FRONT, kind="pull", motion="pull", arm=0, min=0, max=0.26, radius=0.012,
        length=0.12) for i, d in enumerate(drawers)]))
    return expose(g, Obj(setDrawer=setDrawer), Obj(drawers=drawers), Obj(width=width, depth=depth, topY=topY,
        surfaceId=surface.id))

def createLectern(K, parent, opts=undefined, *_):
    """Reading lectern: stepped plinth, octagonal post, sloped book rest, and level rear candle ledge."""
    if opts is undefined:
        opts = Obj()
    ledgeY, withBook = js_fields(opts, ledgeY=1.2, withBook=True)
    name = uid("Lectern", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    K.boxOn(g, m.walnut, 0, 0, 0, 0.5, 0.06, 0.5).name = f"{text(name)}.plinth"
    K.boxOn(g, m.walnut, 0, 0.06, 0, 0.36, 0.05, 0.36).name = f"{text(name)}.step"
    K.cylOn(g, m.oak, 0, 0.11, 0, 0.06, ledgeY - 0.41, 8).name = f"{text(name)}.post"
    K.boxOn(g, m.walnut, 0, ledgeY - 0.3, 0, 0.3, 0.1, 0.3).name = f"{text(name)}.capital"
    K.boxOn(g, m.walnut, 0, ledgeY - 0.2, -0.13, 0.2, 0.17, 0.12).name = f"{text(name)}.neck"
    K.boxOn(g, m.walnut, 0, ledgeY - 0.03, -0.17, 0.56, 0.03, 0.22).name = f"{text(name)}.ledge"

    rest = K.anchor(g, f"{text(name)}.rest", 0, ledgeY - 0.03, -0.055)
    rest.rotation.x = 0.33
    K.boxOn(rest, m.walnut, 0, 0, 0.2, 0.56, 0.026, 0.4).name = f"{text(name)}.slope"
    K.boxOn(rest, m.brass, 0, 0.026, 0.385, 0.5, 0.022, 0.014).name = f"{text(name)}.lip"
    if withBook:
        K.boxOn(rest, m.bookOxblood, 0, 0.026, 0.2, 0.46, 0.008, 0.3).name = f"{text(name)}.bookCover"
        for sx in [-1, 1]:
            K.boxOn(rest, m.ruledPaper, sx * 0.112, 0.034, 0.2, 0.216, 0.012, 0.28).name = f"{text(name)}.bookPage"

    surface = tagSurface(g, Obj(id=f"{text(name)}.ledge", type="ledge", topY=ledgeY, rect=Obj(minX=-0.28, maxX=0.28,
        minZ=-0.28, maxZ=-0.06), edges=Obj(maxZ="free", minZ="free", minX="open_side", maxX="open_side")))
    tagFurniture(g, merge(bodySpec(g, FURNITURE_VARIANTS["stand.lectern"]), id=name, kind="lectern",
        solids=[solidSpan("plinth", -0.25, 0.25, 0, 0.11, -0.25, 0.25), solidSpan("post", -0.06, 0.06, 0.11,
        ledgeY - 0.3, -0.06, 0.06), solidSpan("ledge", -0.28, 0.28, ledgeY - 0.03, ledgeY, -0.28, -0.06),
        solidSpan("neck", -0.1, 0.1, ledgeY - 0.2, ledgeY - 0.03, -0.19, -0.07), solidSpan("slope", -0.28, 0.28,
        ledgeY - 0.2, ledgeY + 0.03, -0.055, 0.34)]))
    return expose(g, Obj(), Obj(rest=rest, readerSpot=K.anchor(g, f"{text(name)}.readerSpot", 0, 0, 0.62)),
        Obj(ledgeY=ledgeY, surfaceId=surface.id))

def createSpecimenPedestal(K, parent, opts=undefined, *_):
    """Square architectural specimen pedestal."""
    if opts is undefined:
        opts = Obj()
    width, height, material = js_fields(opts, width=0.42, height=1.0, material="ashlar")
    name = uid("SpecimenPedestal", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    K.boxOn(g, m.plinthSlab, 0, 0, 0, width + 0.06, 0.08, width + 0.06).name = f"{text(name)}.foot"
    K.boxOn(g, m[material], 0, 0.08, 0, width - 0.06, height - 0.14, width - 0.06).name = f"{text(name)}.shaft"
    K.roundedSlab(g, m[material], 0, height - 0.06, 0, width, 0.06, width, 0.008).name = f"{text(name)}.cap"
    K.boxOn(g, m.plinthTrim, 0, 0.08, 0, width - 0.052, 0.006, width - 0.052).name = f"{text(name)}.trim"

    surface = tagSurface(g, Obj(id=f"{text(name)}.cap", type="pedestal", topY=height, rect=Obj(minX=-width / 2,
        maxX=width / 2, minZ=-width / 2, maxZ=width / 2)))
    tagFurniture(g, merge(bodySpec(g, FURNITURE_VARIANTS["stand.specimen_pedestal"]), id=name, kind="pedestal",
        solids=[solidSpan("body", -width / 2 - 0.03, width / 2 + 0.03, 0, height, -width / 2 - 0.03,
        width / 2 + 0.03)]))
    return expose(g, Obj(), Obj(), Obj(width=width, height=height, surfaceId=surface.id))

def createHingedDoor(K, parent, opts=undefined, *_):
    """Framed hinged door whose leaf swings toward local +Z about the hinge at local -X.
    Supports normalised `setOpen(u)`, radian `setDoorAngle(rad)`, lever-handle pre-turn
    via `setHandle(rad)`, and combined `setDoorState(doorAngle, handleAngle)` for
    `evalDoorSwing()` integration.
    """
    if opts is undefined:
        opts = Obj()
    leafWidth, leafHeight, glazed, maxAngleDeg = js_fields(opts, leafWidth=0.86, leafHeight=2.04, glazed=False,
        maxAngleDeg=96)
    name = uid("HingedDoor", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)
    jamb = 0.07
    frameD = 0.12
    max_ = maxAngleDeg * pi / 180

    for sx in [-1, 1]:
        K.boxOn(g, m.walnut, sx * (leafWidth / 2 + jamb / 2), 0, 0, jamb, leafHeight + 0.01,
            frameD).name = f"{text(name)}.jamb"
    K.boxOn(g, m.walnut, 0, leafHeight + 0.01, 0, leafWidth + 2 * jamb, 0.08, frameD).name = f"{text(name)}.header"

    pivot = K.dynamic(g, f"{text(name)}.leafPivot", -leafWidth / 2, 0, 0)
    lw = leafWidth - 0.008
    if glazed:
        K.boxOn(pivot, m.walnut, lw / 2, 0.006, 0, lw, 0.9, 0.04).name = f"{text(name)}.leafLower"
        for x in [0.05, lw - 0.05]:
            K.boxOn(pivot, m.walnut, x, 0.906, 0, 0.1, leafHeight - 1.0, 0.04).name = f"{text(name)}.stile"
        K.boxOn(pivot, m.walnut, lw / 2, leafHeight - 0.094, 0, lw, 0.1, 0.04).name = f"{text(name)}.leafRail"
        K.boxOn(pivot, m.nightGlass, lw / 2, 0.906, 0, lw - 0.2, leafHeight - 1.0, 0.008).name = f"{text(name)}.light"
    else:
        K.boxOn(pivot, m.walnut, lw / 2, 0.006, 0, lw, leafHeight - 0.006, 0.04).name = f"{text(name)}.leaf"
        for y, h in [[0.16, 0.62], [0.92, 0.94]]:
            for sz in [-1, 1]:
                K.boxOn(pivot, m.oak, lw / 2, y, sz * 0.023, lw - 0.24, h, 0.006).name = f"{text(name)}.panel"

    grips = Obj()
    leverPivots = []
    for sz in [-1, 1]:
        K.rod(pivot, m.brass, [lw - 0.07, 1.02, sz * 0.02], [lw - 0.07, 1.02, sz * 0.062], 0.009,
            10).name = f"{text(name)}.spindle"
        leverPivot = K.dynamic(pivot, f"{text(name)}.leverPivot{"Front" if sz > 0 else "Back"}", lw - 0.07, 1.02,
            sz * 0.058)
        K.rod(leverPivot, m.brass, [0, 0, 0], [-0.12, 0, 0], 0.008, 10).name = f"{text(name)}.lever"
        leverPivots.append(leverPivot)
        grips["handleFront" if sz > 0 else "handleBack"] = gripAnchor(K, leverPivot,
            f"{text(name)}{".handleFront" if sz > 0 else ".handleBack"}", -0.06, 0, 0)

    def setOpen(u, *_):
        pivot.rotation.y = -max_ * clamp(u, 0, 1)

    def setDoorAngle(angleRad, *_):
        pivot.rotation.y = -clamp(angleRad, 0, max_ + 0.08)

    def setHandle(angleRad, *_):
        a = clamp(angleRad, -0.9, 0.9)
        for lp in leverPivots:
            lp.rotation.z = a

    def setDoorState(doorAngleRad, handleAngleRad=undefined, *_):
        if handleAngleRad is undefined:
            handleAngleRad = 0
        setDoorAngle(doorAngleRad)
        setHandle(handleAngleRad)

    tagDoorSwing(g, Obj(id=f"{text(name)}.swing", hinge=[-leafWidth / 2, 0], radius=leafWidth, fromAngle=0,
        toAngle=max_))
    tagFurniture(g, merge(bodySpec(g, FURNITURE_VARIANTS["door.hinged"]), id=name, kind="door", corridorExempt=True,
        solids=[solidSpan("jambLeft", -leafWidth / 2 - jamb, -leafWidth / 2, 0, leafHeight, -frameD / 2, frameD / 2),
        solidSpan("jambRight", leafWidth / 2, leafWidth / 2 + jamb, 0, leafHeight, -frameD / 2, frameD / 2)],
        allowContactWith=opts.allowContactWith))
    leafBody = measureBody(g, FURNITURE_VARIANTS["door.hinged"].body, Obj(under=pivot))
    # Both levers sit on one spindle, so pressing down turns the back one the other way about its +Z.
    def lever(node, side, name):
        return Obj(node=node, name=name, y=[-1, 0, 0], z=[0, 0, side], kind="lever", motion="turn", arm=0.06,
            min=0 if side > 0 else -0.9, max=0.9 if side > 0 else 0, radius=0.008, length=0.12, returnTorque=None,
            handPose="handle_grip")
    tagAnchors(g, Obj(hinge=Obj(at=[-leafWidth / 2, 0, 0], x=[1, 0, 0], y=UP, z=FRONT, min=0, max=max_, width=leafWidth,
        mass=leafBody.mass, inertia=inertiaAboutAxis(leafBody, [-leafWidth / 2, 0, 0], UP), closer=None),
        handle=[lever(grips.handleFront, 1, "front"), lever(grips.handleBack, -1, "back")]))
    return expose(g, Obj(setOpen=setOpen, setDoorAngle=setDoorAngle, setHandle=setHandle, setDoorState=setDoorState),
        merge(Obj(leaf=pivot), grips), Obj(leafWidth=leafWidth, leafHeight=leafHeight, maxAngle=max_))

def pairChairToDesk(chair, desk, surfaceId=None):
    """Pairs a chair with a desk/table surface for the knee-clearance gate and throws
    if `underApronY - seatY < KNEE_CLEARANCE_MIN` (0.22 m).
    """
    seatY = get(chair.userData.info, "seatY")
    info = desk.userData.info or Obj()
    surfaces = get(desk.userData.nx, "surfaces") or []
    tag = next((s for s in surfaces if same(s.id, surfaceId or info.surfaceId)), undefined) or at(surfaces, 0)
    if not tag or nil(tag.underApronY):
        raise Error("pairChairToDesk: desk has no apron datum")
    clear = tag.underApronY - seatY
    if clear < KNEE_CLEARANCE_MIN - 1e-9:
        raise Error(f"pairChairToDesk: {text(chair.name)} under {text(desk.name)} leaves {fixed(clear * 1000, 0)} mm; {text(KNEE_CLEARANCE_MIN * 1000)} mm required")
    chair.userData.nx.furniture.pairedSurfaceId = tag.id
    return clear

FURNITURE_CATALOG = freeze_data(Obj(createExecutiveDesk=createExecutiveDesk, createSeminarTable=createSeminarTable,
    createDraftingBench=createDraftingBench, createWorkbench=createWorkbench, createStudyChair=createStudyChair,
    createArmchair=createArmchair, createLectureStool=createLectureStool, createHoverChair=createHoverChair,
    createBookcase=createBookcase, createVitrineCase=createVitrineCase, createDrawerCabinet=createDrawerCabinet,
    createLectern=createLectern, createSpecimenPedestal=createSpecimenPedestal, createHingedDoor=createHingedDoor))

# Variant rows of the furniture factories. `body` rules correct parts drawn as solid blocks
# that are hollow in use: carcasses, plinths and upholstery take a fill or a bulk density.
FURNITURE_VARIANTS = defineVariants([designRow(Obj(id="table.executive_desk", family="table", form="desk",
    label="Twin-pedestal writing desk", factory="createExecutiveDesk", eraStart=1880, eraEnd=1960, culture=["british",
    "american"], style="pedestal", size=[1.603, 0.803, 0.76], range=Obj(w=[1.1, 2.6], d=[0.6, 1.2], h=[0.7, 0.82]),
    kg=84, materials=["walnut", "oak", "brass"], body=Obj(mesh=Obj(banding=Obj(fill=0.011), plinth=Obj(material="oak",
    fill=0.25), pedestal=Obj(fill=0.18))))), designRow(Obj(id="table.seminar", family="table", form="dining",
    label="Long seminar table", factory="createSeminarTable", eraStart=1850, eraEnd=None, culture=["european"],
    style="turned_leg", size=[2.4, 1, 0.74], range=Obj(w=[1.2, 4.2], d=[0.7, 1.4], h=[0.7, 0.78]), kg=73,
    materials=["oak", "walnut"])), designRow(Obj(id="table.drafting_bench", family="table", form="bench",
    label="Standing drafting bench", factory="createDraftingBench", eraStart=1870, eraEnd=1970, culture=["european"],
    style="trestle", size=[1.5, 0.8, 1.08], range=Obj(w=[1, 2.2], d=[0.6, 1], h=[0.85, 1.3]), kg=43, materials=["oak",
    "walnut", "pine", "brass"], body=Obj(mesh=Obj(board=Obj(material="pine"))))), designRow(Obj(id="table.workbench",
    family="table", form="bench", label="Joiner's workbench", factory="createWorkbench", eraStart=1700, eraEnd=None,
    culture=["european"], style="joiner", size=[2, 0.87, 0.92], range=Obj(w=[1.2, 3], d=[0.55, 1], h=[0.75, 1.05]),
    kg=97, materials=["oak", "walnut", "brass", "steel"])), designRow(Obj(id="chair.study", family="chair",
    form="frame", label="Slat-back study chair", factory="createStudyChair", eraStart=1830, eraEnd=None,
    culture=["european", "american"], style="slat_back", size=[0.42, 0.4, 0.9], kg=8, seatY=0.45, materials=["oak",
    "walnut", "leather"])), designRow(Obj(id="chair.club_armchair", family="chair", form="upholstered",
    label="Leather club armchair", factory="createArmchair", eraStart=1890, eraEnd=None, culture=["british", "french"],
    style="club", size=[0.731, 0.72, 0.928], kg=22, seatY=0.42, materials=["leather", "walnut", "polyurethaneFoam"],
    body=Obj(mesh=Obj(base=Obj(density=95), cushion=Obj(density=45), arm=Obj(density=95), armRoll=Obj(density=60),
    back=Obj(density=95), backRoll=Obj(density=60))))), designRow(Obj(id="chair.lecture_stool", family="chair",
    form="stool", label="Tall lecture stool", factory="createLectureStool", eraStart=1880, eraEnd=None,
    culture=["european", "american"], style="laboratory", size=[0.346, 0.346, 0.62], kg=3.8, seatY=0.62,
    materials=["oak", "walnut", "brass"], body=Obj(mesh=Obj(footRing=Obj(fill=0.35))))), designRow(Obj(id="chair.hover",
    family="chair", form="upholstered", label="Suspensor lounge chair", factory="createHoverChair", eraStart=2090,
    eraEnd=None, culture=["speculative"], style="induction", status="speculative", size=[0.62, 0.62, 0.94], kg=27,
    seatY=0.44, materials=["bronze", "copper", "abs", "wool"], body=Obj(mesh=Obj(base=Obj(density=1600),
    coil=Obj(material="copper"), field=Obj(material="copper"), pan=Obj(density=60), keel=Obj(mode="shell",
    material="abs", thickness=0.004), back=Obj(density=140))))), designRow(Obj(id="storage.bookcase", family="storage",
    label="Open bookcase", factory="createBookcase", eraStart=1780, eraEnd=None, culture=["european"], style="panelled",
    size=[1.04, 0.33, 2.05], range=Obj(w=[0.5, 2.2], d=[0.24, 0.5], h=[0.8, 2.7]), kg=73, materials=["walnut", "oak"],
    body=Obj(mesh=Obj(plinth=Obj(material="oak", fill=0.3), cornice=Obj(fill=0.5))))),
    designRow(Obj(id="storage.vitrine", family="storage", label="Museum vitrine", factory="createVitrineCase",
    eraStart=1850, eraEnd=None, culture=["european"], style="museum", size=[0.9, 0.5, 1.406], range=Obj(w=[0.5, 2],
    d=[0.35, 0.8], h=[1, 2.4]), kg=74, materials=["walnut", "oak", "sodaGlass", "brass"],
    body=Obj(mesh=Obj(plinth=Obj(material="oak", fill=0.25), cabinet=Obj(fill=0.14))))),
    designRow(Obj(id="storage.drawer_cabinet", family="storage", label="Three-drawer cabinet",
    factory="createDrawerCabinet", eraStart=1780, eraEnd=None, culture=["european"], style="plain", size=[0.9, 0.507,
    0.85], range=Obj(w=[0.5, 1.6], d=[0.35, 0.65], h=[0.6, 1.1]), kg=63, anchors=["slider", "handle"],
    materials=["walnut", "oak", "brass"], body=Obj(mesh=Obj(plinth=Obj(material="oak", fill=0.25),
    carcass=Obj(fill=0.13), box=Obj(fill=0.18))))), designRow(Obj(id="stand.lectern", family="stand", form="frame",
    label="Reading lectern", factory="createLectern", eraStart=1300, eraEnd=None, culture=["european"], style="column",
    size=[0.56, 0.612, 1.2], range=Obj(w=[0.5, 0.6], d=[0.5, 0.7], h=[0.95, 1.4]), kg=36, materials=["walnut", "oak",
    "brass", "cardboard", "paper"])), designRow(Obj(id="stand.specimen_pedestal", family="stand", form="stone",
    label="Stone specimen pedestal", factory="createSpecimenPedestal", eraStart=1750, eraEnd=None, culture=["european"],
    style="neoclassical", size=[0.48, 0.48, 1], range=Obj(w=[0.3, 1], d=[0.3, 1], h=[0.4, 1.6]), kg=387,
    materials=["limestone", "brass"], body=Obj(mesh=Obj(trim=Obj(material="brass", fill=0.02)), fallback="limestone"))),
    designRow(Obj(id="door.hinged", family="door", form="framed", label="Panelled hinged door in its frame",
    factory="createHingedDoor", eraStart=1700, eraEnd=None, culture=["european", "american"], style="panelled", size=[1,
    0.132, 2.13], range=Obj(w=[0.75, 1.4], d=[0.1, 0.16], h=[1.9, 2.8]), kg=78, materials=["walnut", "oak", "brass"]))])
