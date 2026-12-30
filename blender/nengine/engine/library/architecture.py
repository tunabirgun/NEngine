# SPDX-License-Identifier: MIT
# Translated from src/library/architecture.js. Do not edit.
"""NEngine Architectural Room Shells & Sculptural Botanical Catalog (1:1 Metres)

Each room shell stands on a chamfered dark-trimmed floating plinth, shows two interior
section-cut walls (camera looks in from +X / +Z), tags its floor and ledges for spatial
auditing, and reports bounding extents for safe-zone framing.

`createSculpturalTree` builds tapering buttressed timber trunks with forked primary &
secondary branches and asymmetric multi-lobed architectural foliage clusters animated by
Zioma/Sousa 3-tier irrational-ratio length-preserving wind gusts (`evalWindGust`).
"""
import math
from ..js import (Obj, at, default, div, fields, freeze_data, irange, iround, is_finite, map_with, merge, put, rem,
    text, truthy, undefined)
from ..validation.spatial_tags import tagSurface, tagWall, tagFurniture, tagEnclosure
from ..core.math import hash01
from ..kinematics.index import evalWindGust
from .common import uid, seat, expose, solidSpan
from .furniture import createHingedDoor

pi = math.pi
tau = math.pi * 2
sin = math.sin
cos = math.cos
BASE_DROP = 0.38

# Floating base, floor slab, and floor/wall tags shared by every shell.
def foundation(K, g, name, opts):
    width, depth, height, floorMat, wallT, backWall, leftWall, backOpenings, leftOpenings = fields(opts,
        width=undefined, depth=undefined, height=None, floorMat=undefined, wallT=0, backWall=True, leftWall=True,
        backOpenings=[], leftOpenings=[])
    m = K.m
    x0 = -width / 2 - (wallT if leftWall else 0)
    x1 = width / 2
    z0 = -depth / 2 - (wallT if backWall else 0)
    z1 = depth / 2
    w = x1 - x0
    d = z1 - z0
    cx = (x0 + x1) / 2
    cz = (z0 + z1) / 2

    K.boxOn(g, m.plinthSlab, cx, -BASE_DROP, cz, w - 0.036, 0.018, d - 0.036).name = f"{text(name)}.baseLip"
    K.boxOn(g, m.plinthSlab, cx, -BASE_DROP + 0.018, cz, w, 0.202, d).name = f"{text(name)}.baseBody"
    K.boxOn(g, m.plinthTrim, cx, -BASE_DROP + 0.024, cz, w + 0.004, 0.006, d + 0.004).name = f"{text(name)}.baseTrim"
    K.boxOn(g, floorMat, cx, -0.16, cz, w, 0.16, d).name = f"{text(name)}.floor"

    floor = tagSurface(g, Obj(id=f"{text(name)}.floor", type="floor", topY=0, rect=Obj(minX=-width / 2, maxX=width / 2,
        minZ=-depth / 2, maxZ=depth / 2), edges=Obj(minZ="wall_backed" if backWall else "free",
        minX="wall_backed" if leftWall else "free", maxZ="free", maxX="free")))
    walls = Obj()
    yMax = height if is_finite(height) else math.inf
    if backWall:
        walls.back = tagWall(g, Obj(id=f"{text(name)}.backWall", point=[0, 0, -depth / 2], normal=[0, 0, 1],
            mode="slab" if wallT > 0 else "halfspace", thickness=wallT, uMin=-width / 2 - (wallT if leftWall else 0),
            uMax=width / 2, yMin=0, yMax=yMax, openings=backOpenings)).id
    if leftWall:
        walls.left = tagWall(g, Obj(id=f"{text(name)}.leftWall", point=[-width / 2, 0, 0], normal=[1, 0, 0],
            mode="slab" if wallT > 0 else "halfspace", thickness=wallT, uMin=-depth / 2, uMax=depth / 2, yMin=0,
            yMax=yMax, openings=leftOpenings)).id
    return Obj(x0=x0, x1=x1, z0=z0, z1=z1, floorId=floor.id, walls=walls)

def backWall(K, g, name, material, opts):
    width, depth, height, wallT, openings = fields(opts, width=undefined, depth=undefined, height=undefined,
        wallT=undefined, openings=[])
    o = K.wallPanel(g, material, Obj(width=width + wallT, height=height, thickness=wallT, openings=[merge(op,
        x=op.x + wallT / 2) for op in openings], x=-wallT / 2, y=0, z=-depth / 2 - wallT))
    o.name = f"{text(name)}.backWall"
    K.boxOn(g, K.m.suit, -wallT / 2, height, -depth / 2 - wallT / 2, width + wallT + 0.004, 0.02,
        wallT + 0.004).name = f"{text(name)}.backCap"
    K.boxOn(g, K.m.suit, width / 2 + 0.008, 0, -depth / 2 - wallT / 2, 0.016, height,
        wallT + 0.004).name = f"{text(name)}.backCut"
    return o

def leftWall(K, g, name, material, opts):
    width, depth, height, wallT, openings = fields(opts, width=undefined, depth=undefined, height=undefined,
        wallT=undefined, openings=[])
    o = K.wallPanel(g, material, Obj(width=depth, height=height, thickness=wallT, openings=[merge(op,
        x=-op.z) for op in openings], x=-width / 2 - wallT, y=0, z=0, yaw=pi / 2))
    o.name = f"{text(name)}.leftWall"
    K.boxOn(g, K.m.suit, -width / 2 - wallT / 2, height, 0, wallT + 0.004, 0.02,
        depth + 0.004).name = f"{text(name)}.leftCap"
    K.boxOn(g, K.m.suit, -width / 2 - wallT / 2, 0, depth / 2 + 0.008, wallT + 0.004, height,
        0.016).name = f"{text(name)}.leftCut"
    return o

def leftWindow(K, g, name, opts):
    width, wallT, z, sill, w, h, arch, cols, rows = fields(opts, width=undefined, wallT=undefined, z=undefined,
        sill=undefined, w=undefined, h=undefined, arch=False, cols=2, rows=3)
    m = K.m
    x = -width / 2 - wallT / 2
    top = sill + h
    rise = w / 2 if arch else 0

    K.boxOn(g, m.nightGlass, x, sill, z, 0.008, h - rise, w).name = f"{text(name)}.glass"
    K.boxOn(g, m.walnut, x + wallT / 2 - 0.01, sill - 0.036, z, 0.06 + wallT, 0.04,
        w + 0.12).name = f"{text(name)}.sill"
    for s in [-1, 1]:
        K.boxOn(g, m.walnut, x, sill, z + s * (w / 2 - 0.02), 0.05, h - rise, 0.04).name = f"{text(name)}.jamb"
    if not arch:
        K.boxOn(g, m.walnut, x, top - 0.04, z, 0.05, 0.04, w).name = f"{text(name)}.head"
    for i in irange(1, cols):
        K.boxOn(g, m.walnut, x, sill, z - w / 2 + div(w * i, cols), 0.03, h - rise,
            0.022).name = f"{text(name)}.mullion"
    for j in irange(1, rows):
        K.boxOn(g, m.walnut, x, sill + div((h - rise) * j, rows) - 0.011, z, 0.03, 0.022,
            w - 0.08).name = f"{text(name)}.transom"
    if arch:
        pts = []
        for i in range(10 + 1):
            pts.append([x, top - rise + sin(div(i, 10) * pi) * (rise - 0.02), z - cos(div(i,
                10) * pi) * (w / 2 - 0.02)])
        K.pipe(g, m.walnut, pts, 0.02, 8, False, 24).name = f"{text(name)}.archHead"

def skirting(K, g, name, opts):
    width, depth, height, back, left, crown = fields(opts, width=undefined, depth=undefined, height=undefined,
        back=True, left=True, crown=True)
    m = K.m
    if back:
        K.boxOn(g, m.walnut, 0, 0, -depth / 2 + 0.009, width, 0.12, 0.018).name = f"{text(name)}.baseboardBack"
        if crown:
            K.boxOn(g, m.walnut, 0, height - 0.08, -depth / 2 + 0.035, width, 0.08,
                0.07).name = f"{text(name)}.crownBack"
    if left:
        K.boxOn(g, m.walnut, -width / 2 + 0.009, 0, 0.009, 0.018, 0.12, depth
            - 0.018).name = f"{text(name)}.baseboardLeft"
        if crown:
            K.boxOn(g, m.walnut, -width / 2 + 0.035, height - 0.08, 0.035, 0.07, 0.08,
                depth - 0.07).name = f"{text(name)}.crownLeft"

def finish(g=undefined, base=undefined, info=undefined, api=undefined, anchors=undefined, *_):
    if api is undefined:
        api = Obj()
    if anchors is undefined:
        anchors = Obj()
    height = info.height
    return expose(g, api, anchors, merge(info, floorId=base.floorId, walls=base.walls, bounds=[base.x0, -BASE_DROP,
        base.z0, base.x1, height + 0.03, base.z1]))

def createStudyShell(K, parent, opts=undefined, *_):
    """Wainscoted study room shell: arched back-wall alcove, tall mullioned window, hardwood floor."""
    if opts is undefined:
        opts = Obj()
    width, depth, height = fields(opts, width=5.4, depth=4.4, height=2.9)
    name = uid("StudyShell", opts.name)
    m = K.m
    wallT = 0.16
    g = seat(K.anchor(parent, name), opts)
    niche = Obj(x=default(opts.nicheX, 1.25), y=1.06, w=0.92, h=1.3, arch=True)
    win = Obj(z=default(opts.windowZ, 0.2), sill=0.98, w=1.16, h=1.66)
    base = foundation(K, g, name, Obj(width=width, depth=depth, height=height, floorMat=m.floorboard, wallT=wallT,
        backOpenings=[Obj(id=f"{text(name)}.niche", kind="niche", u=niche.x, v=niche.y, w=niche.w, h=niche.h, arch=True,
        recessDepth=wallT)], leftOpenings=[Obj(id=f"{text(name)}.window", kind="window", u=-win.z, v=win.sill, w=win.w,
        h=win.h, recessDepth=0)]))
    tagEnclosure(g, Obj(id=f"{text(name)}.enclosure", scope="room", rect=Obj(minX=-width / 2, maxX=width / 2,
        minZ=-depth / 2, maxZ=depth / 2), edges=Obj(minZ="solid", maxX="open", maxZ="open", minX="solid"), minY=0,
        maxY=height, pockets=[Obj(id=f"{text(name)}.niche", rect=Obj(minX=niche.x - niche.w / 2,
        maxX=niche.x + niche.w / 2, minZ=-depth / 2 - wallT, maxZ=-depth / 2), minY=niche.y, maxY=niche.y + niche.h,
        arch=Obj(axis="x", center=niche.x, radius=niche.w / 2, springY=niche.y + niche.h - niche.w / 2))]))

    backWall(K, g, name, m.plaster, Obj(width=width, depth=depth, height=height, wallT=wallT, openings=[merge(niche,
        y=niche.y - 0.004, h=niche.h + 0.004)]))
    leftWall(K, g, name, m.plaster, Obj(width=width, depth=depth, height=height, wallT=wallT, openings=[Obj(z=win.z,
        y=win.sill, w=win.w, h=win.h)]))
    leftWindow(K, g, f"{text(name)}.window", merge(Obj(width=width, wallT=wallT), win))

    K.boxOn(g, m.recess, niche.x, niche.y - 0.02, -depth / 2 - wallT - 0.02, niche.w + 0.12, niche.h + 0.08,
        0.04).name = f"{text(name)}.nicheBack"
    K.boxOn(g, m.walnut, niche.x, niche.y - 0.03, -depth / 2 - wallT / 2 + 0.01, niche.w + 0.08, 0.03,
        wallT + 0.06).name = f"{text(name)}.nicheSill"
    tagSurface(g, Obj(id=f"{text(name)}.niche", type="ledge", topY=niche.y, rect=Obj(minX=niche.x - niche.w / 2,
        maxX=niche.x + niche.w / 2, minZ=-depth / 2 - wallT, maxZ=-depth / 2 + 0.04), edges=Obj(maxZ="free",
        minZ="wall_backed", minX="bounded", maxX="bounded")))

    K.boxOn(g, m.wainscot, 0, 0.12, -depth / 2 + 0.007, width, 0.83, 0.014).name = f"{text(name)}.wainscotBack"
    K.boxOn(g, m.walnut, 0, 0.95, -depth / 2 + 0.014, width, 0.03, 0.028).name = f"{text(name)}.dadoBack"
    K.boxOn(g, m.wainscot, -width / 2 + 0.007, 0.12, 0.007, 0.014, 0.83, depth
        - 0.014).name = f"{text(name)}.wainscotLeft"
    K.boxOn(g, m.walnut, -width / 2 + 0.014, 0.95, 0.014, 0.028, 0.03, depth - 0.028).name = f"{text(name)}.dadoLeft"
    skirting(K, g, name, Obj(width=width, depth=depth, height=height))

    return finish(g, base, Obj(width=width, depth=depth, height=height, wallT=wallT, niche=niche, window=win,
        nicheId=f"{text(name)}.niche"), Obj(), Obj(nicheLight=K.anchor(g, f"{text(name)}.nicheLight", niche.x,
        niche.y + niche.h - 0.25, -depth / 2 - 0.03), windowLight=K.anchor(g, f"{text(name)}.windowLight",
        -width / 2 - 0.5, win.sill + win.h * 0.6, win.z)))

def createLectureHallShell(K=undefined, parent=undefined, opts=undefined, *_):
    """Tiered lecture hall: quarter-circle timber tiers, recessed brass-framed blackboard,
    arched clerestory windows, and raised demonstration dais.
    """
    if opts is undefined:
        opts = Obj()
    width, depth, height = fields(opts, width=8.0, depth=6.4, height=3.5)
    name = uid("LectureHallShell", opts.name)
    m = K.m
    wallT = 0.2
    g = seat(K.anchor(parent, name), opts)
    board = Obj(x=1.3, y=1.0, w=3.2, h=1.44)
    clerestory = [Obj(z=z, y=2.1, w=0.78, h=1.0, arch=True) for z in [-1.7, 0.1, 1.9]]
    base = foundation(K, g, name, Obj(width=width, depth=depth, height=height, floorMat=m.floorboard, wallT=wallT,
        backOpenings=[Obj(id=f"{text(name)}.board", kind="niche", u=board.x, v=board.y, w=board.w, h=board.h,
        recessDepth=wallT)], leftOpenings=[Obj(id=f"{text(name)}.clerestory.{text(i)}", kind="window", u=-c.z, v=c.y,
        w=c.w, h=c.h, arch=True, recessDepth=0) for i, c in enumerate(clerestory)]))
    tagEnclosure(g, Obj(id=f"{text(name)}.enclosure", scope="room", rect=Obj(minX=-width / 2, maxX=width / 2,
        minZ=-depth / 2, maxZ=depth / 2), edges=Obj(minZ="solid", maxX="open", maxZ="open", minX="solid"), minY=0,
        maxY=height))

    backWall(K, g, name, m.plaster, Obj(width=width, depth=depth, height=height, wallT=wallT, openings=[board]))
    leftWall(K, g, name, m.plaster, Obj(width=width, depth=depth, height=height, wallT=wallT, openings=clerestory))
    for i, c in enumerate(clerestory):
        leftWindow(K, g, f"{text(name)}.clerestory.{text(i)}", Obj(width=width, wallT=wallT, z=c.z, sill=c.y, w=c.w,
            h=c.h, arch=True, cols=2, rows=2))

    bz = -depth / 2 - wallT
    K.boxOn(g, m.slateBoard, board.x, board.y - 0.02, bz - 0.02, board.w + 0.1, board.h + 0.06,
        0.04).name = f"{text(name)}.blackboard"
    for sy in [0, 1]:
        K.rod(g, m.brass, [board.x - board.w / 2, board.y + sy * board.h, bz + 0.03], [board.x + board.w / 2,
            board.y + sy * board.h, bz + 0.03], 0.012, 8).name = f"{text(name)}.boardFrame"
    for sx in [-1, 1]:
        K.rod(g, m.brass, [board.x + sx * board.w / 2, board.y, bz + 0.03], [board.x + sx * board.w / 2,
            board.y + board.h, bz + 0.03], 0.012, 8).name = f"{text(name)}.boardFrame"
    K.boxOn(g, m.walnut, board.x, board.y - 0.035, -depth / 2 + 0.03, board.w, 0.03,
        0.1).name = f"{text(name)}.chalkRail"

    dais = Obj(x0=board.x - 2.3, x1=min(width / 2, board.x + 2.3), z0=-depth / 2, z1=-depth / 2 + 1.7, y=0.16)
    K.boxOn(g, m.oak, (dais.x0 + dais.x1) / 2, 0, (dais.z0 + dais.z1) / 2, dais.x1 - dais.x0, dais.y,
        dais.z1 - dais.z0).name = f"{text(name)}.dais"
    K.boxOn(g, m.brass, (dais.x0 + dais.x1) / 2, dais.y - 0.012, dais.z1 + 0.003, dais.x1 - dais.x0, 0.012,
        0.006).name = f"{text(name)}.daisNosing"
    tagSurface(g, Obj(id=f"{text(name)}.dais", type="floor", topY=dais.y, rect=Obj(minX=dais.x0, maxX=dais.x1,
        minZ=dais.z0, maxZ=dais.z1), edges=Obj(minZ="wall_backed", maxZ="free", minX="free", maxX="free")))

    centre = [board.x - 0.4, -depth / 2 + 1.2]
    tiers = []
    for i in range(3):
        rIn = 2.5 + i * 0.82
        rOut = rIn + 0.82
        y = 0.18 * (i + 1)
        K.curvedArcSolid(g, m.oak, Obj(cx=centre[0], cz=centre[1], rIn=rIn, rOut=rOut, yBot=0, yTop=y, t0=0.16,
            t1=pi / 2 - 0.1, segs=40)).name = f"{text(name)}.tier.{i}"
        nose = []
        for k in range(16 + 1):
            t = 0.16 + (pi / 2 - 0.26) * div(k, 16)
            nose.append([centre[0] - (rIn + 0.012) * cos(t), y - 0.006, centre[1] + (rIn + 0.012) * sin(t)])
        K.pipe(g, m.brass, nose, 0.008, 6, False, 40).name = f"{text(name)}.tierNosing"
        tiers.append(Obj(rIn=rIn, rOut=rOut, y=y))
    skirting(K, g, name, Obj(width=width, depth=depth, height=height, back=False))

    def seatAt(tier, t, *_):
        row = at(tiers, max(0, min(len(tiers) - 1, iround(tier))))
        r = (row.rIn + row.rOut) / 2
        return [centre[0] - r * cos(t), row.y, centre[1] + r * sin(t)]

    tagFurniture(g, Obj(id=f"{text(name)}.tiers", kind="tiers", corridorExempt=True, grounded=False,
        solids=[solidSpan("tierBlock", centre[0] - 4.96, centre[0] - 2.5, 0, 0.18, centre[1] + 0.4, centre[1] + 2.0)]))
    return finish(g, base, Obj(width=width, depth=depth, height=height, wallT=wallT, board=board, dais=dais,
        tiers=tiers, tierCentre=centre, daisId=f"{text(name)}.dais"), Obj(seatAt=seatAt), Obj(boardLight=K.anchor(g,
        f"{text(name)}.boardLight", board.x, board.y + board.h + 0.5, -depth / 2 + 0.9), lecternSpot=K.anchor(g,
        f"{text(name)}.lecternSpot", board.x - 1.5, dais.y, -depth / 2 + 1.1)))

def createGlassCorridorShell(K=undefined, parent=undefined, opts=undefined, *_):
    """Clinical glass corridor: terrazzo floor, steel mullions, Fresnel-ribbed glass, and hinged glazed door."""
    if opts is undefined:
        opts = Obj()
    width, depth, height, doorZ = fields(opts, width=8.4, depth=3.4, height=2.9, doorZ=0.5)
    name = uid("GlassCorridorShell", opts.name)
    m = K.m
    wallT = 0.14
    g = seat(K.anchor(parent, name), opts)
    doorW = 0.86
    doorH = 2.04
    base = foundation(K, g, name, Obj(width=width, depth=depth, height=height, floorMat=m.terrazzo, wallT=wallT,
        leftOpenings=[Obj(id=f"{text(name)}.door", kind="doorway", u=-doorZ, v=0, w=doorW + 0.14, h=doorH + 0.09)]))
    tagEnclosure(g, Obj(id=f"{text(name)}.enclosure", scope="room", rect=Obj(minX=-width / 2, maxX=width / 2,
        minZ=-depth / 2, maxZ=depth / 2), edges=Obj(minZ="solid", maxX="open", maxZ="open", minX="solid"), minY=0,
        maxY=height, pockets=[Obj(id=f"{text(name)}.door", rect=Obj(minX=-width / 2 - wallT, maxX=-width / 2,
        minZ=doorZ - (doorW + 0.14) / 2, maxZ=doorZ + (doorW + 0.14) / 2), minY=0, maxY=doorH + 0.09)]))

    leftWall(K, g, name, m.plaster, Obj(width=width, depth=depth, height=height, wallT=wallT, openings=[Obj(z=doorZ,
        y=0, w=doorW + 0.14, h=doorH + 0.09)]))

    zc = -depth / 2 - wallT / 2
    bays = 6
    bay = width / bays
    K.boxOn(g, m.steel, 0, 0, zc, width, 0.1, wallT).name = f"{text(name)}.sillRail"
    K.boxOn(g, m.steel, 0, height - 0.12, zc, width, 0.12, wallT).name = f"{text(name)}.headRail"
    K.boxOn(g, m.suit, -wallT / 2, height, zc, width + wallT + 0.004, 0.02, wallT
        + 0.004).name = f"{text(name)}.backCap"
    for i in range(bays + 1):
        K.boxOn(g, m.steel, -width / 2 + i * bay, 0.1, zc, 0.06, height - 0.22, 0.1).name = f"{text(name)}.mullion"
    for i in range(bays):
        x = -width / 2 + (i + 0.5) * bay
        fresnel = i == 2 or i == 3
        K.boxOn(g, m.fresnelGlass if fresnel else m.nightGlass, x, 0.1, zc, bay - 0.06, height - 0.22,
            0.01).name = f"{text(name)}.pane"
        if fresnel:
            for k in range(9):
                K.boxOn(g, m.fresnelGlass, x, 0.42 + k * 0.24, zc + 0.012, bay - 0.1, 0.03,
                    0.014).name = f"{text(name)}.fresnelRib"

    door = createHingedDoor(K, g, Obj(name=f"{text(name)}.door", x=-width / 2 - wallT / 2, z=doorZ, yaw=pi / 2,
        leafWidth=doorW, leafHeight=doorH, glazed=True))
    K.boxOn(g, m.steel, -width / 2 + 0.03, 0, 0.03, 0.02, 0.1, depth - 0.06).name = f"{text(name)}.kickLeft"

    return finish(g, base, Obj(width=width, depth=depth, height=height, wallT=wallT, doorId=door.name),
        Obj(setDoor=door.userData.api.setOpen), Obj(door=door, cageLight=K.anchor(g, f"{text(name)}.cageLight", 0,
        height - 0.2, -depth / 2 + 0.5), doorSpot=K.anchor(g, f"{text(name)}.doorSpot", -width / 2 + 0.75, 0, doorZ)))

def createVaultedArchiveShell(K=undefined, parent=undefined, opts=undefined, *_):
    """Vaulted brick archive: recessed display niches, portcullis archway, quarter-vault ribs, and stone tiles."""
    if opts is undefined:
        opts = Obj()
    width, depth, height = fields(opts, width=6.6, depth=4.6, height=3.1)
    name = uid("VaultedArchiveShell", opts.name)
    m = K.m
    wallT = 0.3
    g = seat(K.anchor(parent, name), opts)
    niches = [Obj(x=x, y=1.0, w=0.72, h=1.05, arch=True) for x in [-1.9, 0, 1.9]]
    gate = Obj(z=0.4, y=0, w=1.5, h=2.45, arch=True)
    base = foundation(K, g, name, Obj(width=width, depth=depth, height=max(height, 3.12), floorMat=m.tile, wallT=wallT,
        backOpenings=[Obj(id=f"{text(name)}.niche.{text(i)}", kind="niche", u=n.x, v=n.y, w=n.w, h=n.h, arch=True,
        recessDepth=wallT) for i, n in enumerate(niches)], leftOpenings=[Obj(id=f"{text(name)}.gate", kind="doorway",
        u=-gate.z, v=gate.y, w=gate.w, h=gate.h, arch=True)]))
    tagEnclosure(g, Obj(id=f"{text(name)}.enclosure", scope="room", rect=Obj(minX=-width / 2, maxX=width / 2,
        minZ=-depth / 2, maxZ=depth / 2), edges=Obj(minZ="solid", maxX="open", maxZ="open", minX="solid"), minY=0,
        maxY=max(height, 3.12), pockets=[*[Obj(id=f"{text(name)}.niche.{text(i)}", rect=Obj(minX=n.x - n.w / 2,
        maxX=n.x + n.w / 2, minZ=-depth / 2 - wallT, maxZ=-depth / 2), minY=n.y, maxY=n.y + n.h, arch=Obj(axis="x",
        center=n.x, radius=n.w / 2, springY=n.y + n.h - n.w / 2)) for i, n in enumerate(niches)],
        Obj(id=f"{text(name)}.gate", rect=Obj(minX=-width / 2 - wallT, maxX=-width / 2, minZ=gate.z - gate.w / 2,
        maxZ=gate.z + gate.w / 2), minY=0, maxY=gate.h)]))

    backWall(K, g, name, m.brick, Obj(width=width, depth=depth, height=height, wallT=wallT, openings=[merge(n,
        y=n.y - 0.004, h=n.h + 0.004) for n in niches]))
    leftWall(K, g, name, m.brick, Obj(width=width, depth=depth, height=height, wallT=wallT, openings=[gate]))

    def fn(n, i):
        K.boxOn(g, m.recess, n.x, n.y - 0.02, -depth / 2 - wallT - 0.02, n.w + 0.12, n.h + 0.08,
            0.04).name = f"{text(name)}.nicheBack"
        K.boxOn(g, m.ashlar, n.x, n.y - 0.05, -depth / 2 - wallT / 2 + 0.015, n.w + 0.1, 0.05,
            wallT + 0.07).name = f"{text(name)}.nicheSill"
        return tagSurface(g, Obj(id=f"{text(name)}.niche.{text(i)}", type="ledge", topY=n.y,
            rect=Obj(minX=n.x - n.w / 2, maxX=n.x + n.w / 2, minZ=-depth / 2 - wallT, maxZ=-depth / 2 + 0.05),
            edges=Obj(maxZ="free", minZ="wall_backed", minX="bounded", maxX="bounded"))).id
    nicheIds = map_with(niches, fn)

    grille = K.dynamic(g, f"{text(name)}.portcullis", -width / 2 - wallT / 2, 0, gate.z)
    for i in range(6):
        K.rod(grille, m.castIron, [0, 0.02, -gate.w / 2 + 0.125 + i * 0.25], [0, gate.h - 0.1,
            -gate.w / 2 + 0.125 + i * 0.25], 0.016, 6).name = f"{text(name)}.bar"
    for j in range(4):
        K.boxOn(grille, m.castIron, 0, 0.3 + j * 0.56, 0, 0.02, 0.04, gate.w - 0.08).name = f"{text(name)}.strap"

    def setPortcullis(u=undefined, *_):
        grille.position.y = 1.9 * max(0, min(1, u))

    for x in [-2.2, 0, 2.2]:
        pts = []
        for k in range(10 + 1):
            a = div(k, 10) * (pi / 2)
            pts.append([x, 2.0 + 1.0 * sin(a), -depth / 2 + 0.06 + 1.3 * (1 - cos(a))])
        K.pipe(g, m.ashlar, pts, 0.06, 8, False, 30).name = f"{text(name)}.rib"
        K.boxOn(g, m.ashlar, x, 1.86, -depth / 2 + 0.05, 0.2, 0.14, 0.1).name = f"{text(name)}.corbel"
    K.box(g, m.ashlar, 0, 3.0, -depth / 2 + 1.36, width - 0.3, 0.1, 0.12).name = f"{text(name)}.ridge"

    return finish(g, base, Obj(width=width, depth=depth, height=max(height, 3.12), wallT=wallT, niches=niches,
        gate=gate, nicheIds=nicheIds), Obj(setPortcullis=setPortcullis), Obj(portcullis=grille, gasLight=K.anchor(g,
        f"{text(name)}.gasLight", -0.9, 2.2, -depth / 2 + 0.3)))

def createSandstoneDaisShell(K=undefined, parent=undefined, opts=undefined, *_):
    """Stepped sandstone dais under fluted columns, lintel, and recessed rear balcony threshold."""
    if opts is undefined:
        opts = Obj()
    width, depth, height = fields(opts, width=7.4, depth=5.4, height=3.5)
    name = uid("SandstoneDaisShell", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)
    base = foundation(K, g, name, Obj(width=width, depth=depth, floorMat=m.sandstone, backWall=False, leftWall=False))
    tagEnclosure(g, Obj(id=f"{text(name)}.enclosure", scope="room", rect=Obj(minX=-width / 2, maxX=width / 2,
        minZ=-depth / 2, maxZ=depth / 2), edges=Obj(minZ="open", maxX="open", maxZ="open", minX="open"), minY=0,
        maxY=None))
    steps = []
    rise = 0.18

    for i in range(3):
        inset = 0.5 + i * 0.42
        x0 = -width / 2 + inset
        x1 = width / 2 - inset
        z0 = -depth / 2 + 0.2
        z1 = depth / 2 - inset
        K.boxOn(g, m.sandstone, (x0 + x1) / 2, i * rise, (z0 + z1) / 2, x1 - x0, rise,
            z1 - z0).name = f"{text(name)}.step.{i}"
        tagSurface(g, Obj(id=f"{text(name)}.step.{i}", type="floor", topY=(i + 1) * rise, rect=Obj(minX=x0, maxX=x1,
            minZ=z0, maxZ=z1)))
        steps.append(Obj(x0=x0, x1=x1, z0=z0, z1=z1, y=(i + 1) * rise))

    top = steps[2]
    colY = top.y
    colH = height - colY - 0.36
    columns = []
    for x in [-2.0, -0.7, 0.7, 2.0]:
        z = top.z0 + 0.45
        K.boxOn(g, m.sandstone, x, colY, z, 0.5, 0.1, 0.5).name = f"{text(name)}.plinthBlock"
        K.cylOn(g, m.sandstone, x, colY + 0.1, z, 0.2, colH - 0.24, 16, 0.17).name = f"{text(name)}.shaft"
        for k in range(16):
            a = (k + 0.5) * (2 * pi / 16)
            K.rod(g, m.sandstone, [x + cos(a) * 0.196, colY + 0.14, z + sin(a) * 0.196], [x + cos(a) * 0.168,
                colY + colH - 0.18, z + sin(a) * 0.168], 0.014, 5).name = f"{text(name)}.flute"
        K.lathe(g, m.sandstone, [[0, colY + colH - 0.14], [0.17, colY + colH - 0.14], [0.2, colY + colH - 0.1], [0.27,
            colY + colH - 0.04], [0.27, colY + colH], [0, colY + colH]], x, 0, z, 16).name = f"{text(name)}.capital"
        columns.append([x, z])
    K.boxOn(g, m.sandstone, 0, colY + colH, top.z0 + 0.45, 5.0, 0.3, 0.6).name = f"{text(name)}.lintel"
    K.boxOn(g, m.plinthTrim, 0, colY + colH + 0.3, top.z0 + 0.45, 5.08, 0.06, 0.68).name = f"{text(name)}.cornice"

    bz = -depth / 2 + 0.1
    K.boxOn(g, m.sandstone, 0, 0, bz - 0.4, 2.4, top.y, 0.8).name = f"{text(name)}.balcony"
    for sx in [-1, 1]:
        K.boxOn(g, m.sandstone, sx * 1.12, top.y, bz - 0.4, 0.16, 0.9, 0.8).name = f"{text(name)}.balconyCheek"
    K.boxOn(g, m.sandstone, 0, top.y, bz - 0.74, 2.08, 0.9, 0.12).name = f"{text(name)}.balustrade"
    K.boxOn(g, m.plinthTrim, 0, top.y + 0.9, bz - 0.4, 2.44, 0.04, 0.84).name = f"{text(name)}.balconyCoping"

    tagFurniture(g, Obj(id=f"{text(name)}.colonnade", kind="colonnade", corridorExempt=False, grounded=False,
        solids=[solidSpan(f"column.{text(i)}", x - 0.25, x + 0.25, colY, colY + colH, z - 0.25, z + 0.25) for i, (x, z,
        *_) in enumerate(columns)]))
    b = Obj(x0=base.x0, z0=bz - 0.82, x1=base.x1, z1=base.z1)
    return expose(g, Obj(), Obj(sunLight=K.anchor(g, f"{text(name)}.sunLight", 2.6, 3.2, 2.4), thresholdSpot=K.anchor(g,
        f"{text(name)}.threshold", 0, top.y, top.z0 + 1.2)), Obj(width=width, depth=depth, height=height,
        floorId=base.floorId, walls=Obj(), steps=steps, topId=f"{text(name)}.step.2", topY=top.y, columns=columns,
        bounds=[b.x0, -BASE_DROP, b.z0, b.x1, colY + colH + 0.38, b.z1]))

def createSculpturalTree(K, parent, opts=undefined):
    """Architectural sculptural tree: chamfered ashlar planter curb, buttressed tapering bark
    trunk, forked primary and secondary timber branches, and asymmetric multi-lobed canopy
    foliage clusters animated by Zioma/Sousa 3-tier length-preserving wind gusts (`evalWindGust`).
    """
    if opts is undefined:
        opts = Obj()
    height, spread, seed, planter = fields(opts, height=3.0, spread=0.95, seed=1, planter=True)
    name = uid("SculpturalTree", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    # Subtle tonal foliage pair so lower shade shelves separate visually from upper crown lobes.
    foliageDeep = m.foliage.clone()
    foliageDeep.color.set("#BFC6BA")
    foliageDeep.name = "foliageDeep"
    foliageLit = m.foliage.clone()
    foliageLit.color.set("#E6ECE0")
    foliageLit.name = "foliageLit"

    baseY = 0.14 if planter else 0
    if planter:
        K.lathe(g, m.ashlar, [[0, 0], [0.36, 0], [0.37, 0.04], [0.35, 0.11], [0.31, 0.15], [0.27, 0.15], [0.26, 0.12],
            [0, 0.12]], 0, 0, 0, 24).name = f"{text(name)}.planter"
        K.cylOn(g, m.recess, 0, 0.115, 0, 0.255, 0.025, 20).name = f"{text(name)}.soil"

    # Sculpted tapering trunk with buttressed root flare up to the primary crown fork.
    forkY = baseY + height * 0.46
    trunkTopY = baseY + height * 0.62
    leanX = (hash01(seed, 11) - 0.5) * 0.07 * spread
    leanZ = (hash01(seed, 17) - 0.5) * 0.07 * spread
    K.lathe(g, m.bark, [[0, baseY], [0.148, baseY], [0.126, baseY + height * 0.06], [0.102, baseY + height * 0.18],
        [0.088, baseY + height * 0.34], [0.082, forkY], [0.064, trunkTopY - 0.04], [0.042, trunkTopY], [0,
        trunkTopY + 0.015]], 0, 0, 0, 14).name = f"{text(name)}.trunk"

    # Primary forked timber boughs fanning outward at golden-angle azimuths.
    crown = K.dynamic(g, f"{text(name)}.crown", 0, 0, 0)
    clusters = []
    azBase = hash01(seed, 29) * tau
    primarySpecs = [Obj(az=azBase, y0=0.44, reach=0.54, y1=0.67, r=0.042, lobeRx=0.44, lobeRy=0.21, lobeRz=0.39,
        deep=True), Obj(az=azBase + 2.15, y0=0.47, reach=0.48, y1=0.72, r=0.038, lobeRx=0.41, lobeRy=0.20, lobeRz=0.36,
        deep=True), Obj(az=azBase + 4.18, y0=0.50, reach=0.46, y1=0.76, r=0.036, lobeRx=0.38, lobeRy=0.20, lobeRz=0.35,
        deep=False), Obj(az=azBase + 5.45, y0=0.54, reach=0.34, y1=0.84, r=0.032, lobeRx=0.36, lobeRy=0.21, lobeRz=0.33,
        deep=False)]

    for i, b in enumerate(primarySpecs):
        ca = cos(b.az)
        sa = sin(b.az)
        yStart = baseY + height * b.y0
        tipX = leanX + ca * spread * b.reach
        tipY = baseY + height * b.y1
        tipZ = leanZ + sa * spread * b.reach
        midX = tipX * 0.52
        midY = yStart + (tipY - yStart) * 0.42
        midZ = tipZ * 0.52

        # Closed curved timber branch from trunk fork out into the canopy.
        K.pipe(g, m.bark, [[ca * 0.035, yStart, sa * 0.035], [midX, midY, midZ], [tipX * 0.92, tipY - 0.04,
            tipZ * 0.92]], b.r, 8, False, 14).name = f"{text(name)}.branch.{text(i)}"

        # Secondary forked sub-branch splitting laterally for architectural silhouette richness.
        subAz = b.az + (0.62 if rem(i, 2) == 0 else -0.62)
        subReach = b.reach * 0.72
        subX = leanX + cos(subAz) * spread * subReach
        subY = baseY + height * (b.y1 + 0.07)
        subZ = leanZ + sin(subAz) * spread * subReach
        K.pipe(g, m.bark, [[midX, midY, midZ], [(midX + subX) * 0.54, (midY + subY) * 0.52, (midZ + subZ) * 0.54],
            [subX * 0.94, subY - 0.03, subZ * 0.94]], b.r * 0.62, 7, False,
            10).name = f"{text(name)}.subBranch.{text(i)}"

        # Primary sculpted oblate foliage pad + satellite lobe (asymmetric layered architectural crown).
        pad = K.dynamic(crown, f"{text(name)}.foliagePad.{text(i)}", tipX, tipY, tipZ)
        mainMat = foliageDeep if b.deep else foliageLit
        padMain = K.egg(pad, mainMat, 0, 0, 0, spread * b.lobeRx, spread * b.lobeRy, spread * b.lobeRz, 16)
        padMain.rotation.set((hash01(seed, 41 + i) - 0.5) * 0.18, b.az, (hash01(seed, 53 + i) - 0.5) * 0.16)
        padMain.name = f"{text(name)}.leafPad.{text(i)}"

        wing = K.egg(pad, m.foliage if b.deep else foliageLit, ca * spread * 0.22, spread * 0.075, sa * spread * 0.22,
            spread * b.lobeRx * 0.64, spread * b.lobeRy * 0.72, spread * b.lobeRz * 0.62, 14)
        wing.name = f"{text(name)}.leafWing.{text(i)}"

        clusters.append(Obj(node=pad, home=[tipX, tipY, tipZ], tier=i, seed=seed * 11 + i * 3.7))

        # Secondary sub-branch foliage tuft.
        tuft = K.dynamic(crown, f"{text(name)}.foliageTuft.{text(i)}", subX, subY, subZ)
        tuftEgg = K.egg(tuft, foliageLit if truthy(rem(i, 2)) else m.foliage, 0, 0, 0, spread * b.lobeRx * 0.72,
            spread * b.lobeRy * 0.76, spread * b.lobeRz * 0.70, 14)
        tuftEgg.rotation.set(0.08 * (i - 1.5), subAz, -0.06)
        tuftEgg.name = f"{text(name)}.leafTuft.{text(i)}"

        clusters.append(Obj(node=tuft, home=[subX, subY, subZ], tier=i + 0.5, seed=seed * 17 + i * 5.3 + 2.1))

    # Off-center sculpted crown apex resting on a central upper leader branch.
    apexX = leanX + cos(azBase + 1.05) * spread * 0.12
    apexY = baseY + height * 0.90
    apexZ = leanZ + sin(azBase + 1.05) * spread * 0.12
    K.pipe(g, m.bark, [[0, trunkTopY - 0.08, 0], [apexX * 0.5, baseY + height * 0.74, apexZ * 0.5], [apexX,
        apexY - 0.06, apexZ]], 0.028, 7, False, 10).name = f"{text(name)}.leaderBranch"

    apex = K.dynamic(crown, f"{text(name)}.foliageApex", apexX, apexY, apexZ)
    K.egg(apex, foliageLit, 0, 0, 0, spread * 0.42, spread * 0.22, spread * 0.38, 16).name = f"{text(name)}.apexMain"
    K.egg(apex, m.foliage, -cos(azBase + 1.05) * spread * 0.16, -spread * 0.04, -sin(azBase + 1.05) * spread * 0.16,
        spread * 0.30, spread * 0.17, spread * 0.28, 14).name = f"{text(name)}.apexCounter"
    clusters.append(Obj(node=apex, home=[apexX, apexY, apexZ], tier=4, seed=seed * 23 + 9.1))

    maxH = baseY + height
    _gustOut = Obj(gustEnvelope=0, trunkDeflection=0, branchDeflection=0, leafFlutter=0, frequencies=[0, 0, 0],
        rawDisplacement=[0, 0, 0], localPosition=[0, 0, 0], displacement=[0, 0, 0], preservedLength=0)
    _worldAnchor = [opts.x if truthy(opts.x) else 0, opts.y if truthy(opts.y) else 0, opts.z if truthy(opts.z) else 0]

    def setWind(t, strength=undefined, windDir=undefined, *_):
        """Frame-pure Zioma/Sousa 3-tier irrational-ratio length-preserving wind gust sway."""
        if strength is undefined:
            strength = 1
        if windDir is undefined:
            windDir = [0.85, 0, 0.52]
        put(_worldAnchor, 0, g.position.x)
        put(_worldAnchor, 1, g.position.y)
        put(_worldAnchor, 2, g.position.z)
        s = max(0, strength)
        dir = windDir if isinstance(windDir, list) and len(windDir) >= 3 else [0.85, 0, 0.52]
        for i in range(len(clusters)):
            cl = clusters[i]
            evalWindGust(_worldAnchor, t, Obj(localPos=cl.home, maxHeight=maxH, windDir=dir, trunkAmp=0.085 * s,
                branchAmp=0.036 * s, leafAmp=0.016 * s, seed=cl.seed), _gustOut)
            cl.node.position.set(_gustOut.localPosition[0], _gustOut.localPosition[1], _gustOut.localPosition[2])
            tilt = (_gustOut.branchDeflection + _gustOut.leafFlutter) * 0.55
            cl.node.rotation.set(tilt * dir[2], 0, -tilt * dir[0])

    setWind(0, 1)

    solid = solidSpan(name, (opts.x if truthy(opts.x) else 0) - 0.36, (opts.x if truthy(opts.x) else 0) + 0.36,
        opts.y if truthy(opts.y) else 0, (opts.y if truthy(opts.y) else 0) + height * 0.62,
        (opts.z if truthy(opts.z) else 0) - 0.36, (opts.z if truthy(opts.z) else 0) + 0.36)

    return expose(g, Obj(setWind=setWind), Obj(crown=crown), Obj(height=height, spread=spread, seed=seed,
        clusters=len(clusters), solid=solid))

def createTwilightGroveShell(K, parent, opts=undefined, *_):
    """Twilight grove: stepped stone courtyard and terrace behind a low parapet, flat-arched
    footbridge over a dark channel, and sculptural branching trees driven by `evalWindGust()`.
    """
    if opts is undefined:
        opts = Obj()
    width, depth = fields(opts, width=8.2, depth=6.0)
    name = uid("TwilightGroveShell", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)
    base = foundation(K, g, name, Obj(width=width, depth=depth, floorMat=m.wetSlate, backWall=False, leftWall=False))
    tagEnclosure(g, Obj(id=f"{text(name)}.enclosure", scope="room", rect=Obj(minX=-width / 2, maxX=width / 2,
        minZ=-depth / 2, maxZ=depth / 2), edges=Obj(minZ="open", maxX="open", maxZ="open", minX="open"), minY=0,
        maxY=None))

    terrace = Obj(x0=-width / 2 + 0.3, x1=width / 2 - 0.3, z0=-depth / 2 + 0.3, z1=-depth / 2 + 2.3, y=0.3)
    K.boxOn(g, m.ashlar, (terrace.x0 + terrace.x1) / 2, 0, (terrace.z0 + terrace.z1) / 2, terrace.x1 - terrace.x0,
        terrace.y, terrace.z1 - terrace.z0).name = f"{text(name)}.terrace"
    K.boxOn(g, m.ashlar, 0.4, 0, terrace.z1 + 0.16, 2.2, 0.15, 0.32).name = f"{text(name)}.step"
    tagSurface(g, Obj(id=f"{text(name)}.terrace", type="floor", topY=terrace.y, rect=Obj(minX=terrace.x0,
        maxX=terrace.x1, minZ=terrace.z0, maxZ=terrace.z1)))
    tagSurface(g, Obj(id=f"{text(name)}.step", type="floor", topY=0.15, rect=Obj(minX=-0.7, maxX=1.5, minZ=terrace.z1,
        maxZ=terrace.z1 + 0.32)))

    K.boxOn(g, m.ashlar, 0, terrace.y, -depth / 2 + 0.15, width - 0.2, 0.62, 0.3).name = f"{text(name)}.parapetBack"
    K.boxOn(g, m.plinthTrim, 0, terrace.y + 0.62, -depth / 2 + 0.15, width - 0.14, 0.05,
        0.36).name = f"{text(name)}.copingBack"
    K.boxOn(g, m.ashlar, -width / 2 + 0.15, 0, 0.3, 0.3, 0.62, depth - 1.0).name = f"{text(name)}.parapetLeft"
    K.boxOn(g, m.plinthTrim, -width / 2 + 0.15, 0.62, 0.3, 0.36, 0.05, depth - 0.94).name = f"{text(name)}.copingLeft"

    channel = Obj(x=2.3, w=0.7)
    K.boxOn(g, m.night, channel.x, 0, (terrace.z1 + depth / 2) / 2 + 0.16, channel.w, 0.004,
        depth / 2 - terrace.z1 - 0.34).name = f"{text(name)}.channel"
    bridgeZ = 1.4
    span = channel.w + 0.5
    arch = K.T.Shape()
    arch.moveTo(-span / 2, 0)
    arch.lineTo(-span / 2, 0.1)
    arch.quadraticCurveTo(0, 0.24, span / 2, 0.1)
    arch.lineTo(span / 2, 0)
    arch.lineTo(span / 2 - 0.16, 0)
    arch.quadraticCurveTo(0, 0.14, -span / 2 + 0.16, 0)
    arch.closePath()
    K.carve(g, m.ashlar, arch, 0.9, 0, channel.x, 0.004, bridgeZ - 0.45).name = f"{text(name)}.bridge"
    for sz in [-1, 1]:
        K.pipe(g, m.bronzeDark, [[channel.x - span / 2, 0.5, bridgeZ + sz * 0.42], [channel.x, 0.66,
            bridgeZ + sz * 0.42], [channel.x + span / 2, 0.5, bridgeZ + sz * 0.42]], 0.014,
            8).name = f"{text(name)}.bridgeRail"
        for sx in [-1, 1]:
            K.rod(g, m.bronzeDark, [channel.x + sx * span / 2, 0.1, bridgeZ + sz * 0.42], [channel.x + sx * span / 2,
                0.5, bridgeZ + sz * 0.42], 0.012, 6).name = f"{text(name)}.bridgePost"

    trees = [createSculpturalTree(K, g, Obj(name=f"{text(name)}.tree.0", x=-2.9, y=terrace.y, z=-1.75, height=3.05,
        spread=1.05, seed=1)), createSculpturalTree(K, g, Obj(name=f"{text(name)}.tree.1", x=-0.9, y=terrace.y, z=-2.0,
        height=2.65, spread=0.86, seed=2)), createSculpturalTree(K, g, Obj(name=f"{text(name)}.tree.2", x=3.2,
        y=terrace.y, z=-1.9, height=2.9, spread=0.96, seed=3))]

    def setWind(t, strength=undefined, windDir=undefined, *_):
        if strength is undefined:
            strength = 1
        if windDir is undefined:
            windDir = [0.85, 0, 0.52]
        for i in range(len(trees)):
            trees[i].userData.api.setWind(t, strength, windDir)

    setWind(0, 1)

    tagFurniture(g, Obj(id=f"{text(name)}.grove", kind="grove", grounded=False, solids=[*[tr.userData.info.solid
        for tr in trees], solidSpan("parapetBack", -width / 2 + 0.1, width / 2 - 0.1, terrace.y, terrace.y + 0.67,
        -depth / 2, -depth / 2 + 0.3), solidSpan("parapetLeft", -width / 2, -width / 2 + 0.3, 0, 0.67, -depth / 2 + 0.8,
        depth / 2 - 0.2)]))
    return expose(g, Obj(setWind=setWind), Obj(lanternSpot=K.anchor(g, f"{text(name)}.lanternSpot", -0.4, 0, 1.3),
        moonLight=K.anchor(g, f"{text(name)}.moonLight", -3.0, 4.2, 1.0), trees=trees), Obj(width=width, depth=depth,
        height=3.6, floorId=base.floorId, walls=Obj(), terrace=terrace, terraceId=f"{text(name)}.terrace",
        channel=channel, bridgeZ=bridgeZ, bounds=[base.x0, -BASE_DROP, base.z0, base.x1, 3.75, base.z1]))

ARCHITECTURE_CATALOG = freeze_data(Obj(createStudyShell=createStudyShell, createLectureHallShell=createLectureHallShell,
    createGlassCorridorShell=createGlassCorridorShell, createVaultedArchiveShell=createVaultedArchiveShell,
    createSandstoneDaisShell=createSandstoneDaisShell, createTwilightGroveShell=createTwilightGroveShell))
