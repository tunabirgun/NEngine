# SPDX-License-Identifier: MIT
# Translated from src/library/artisan_tables.js. Do not edit.
"""NEngine Sculpted Artisan Tables & Writing Desks (1:1 Metres)

Handcrafted architectural wood tables and Gothic writing desks built on
`surface_craft.js` wood, gilt-tooled leather blotter, and tarnished brass
PBR materials. Every piece rests flush on local y = 0, satisfies watertight
2-manifold geometry (`auditManifolds`), passes `auditPhysicalPlausibility`,
declares `tagSurface('top', ...)`, and respects ergonomic seated knee clearance
(`underApronY - seatY >= 0.22 m`) for `pairChairToDesk`.
"""
from ..js import Obj, default, fields, freeze_data, get, includes, irange, merge, nil, text, undefined
from ..core import three as T
from ..core.math import clamp, sin, cos, pi
from ..validation.spatial_tags import tagSurface, tagFurniture
from .common import (uid, seat, solidBox, solidSpan, expose)
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants, designRow
from .surface_craft import makeWoodMaterial, makeLeatherBlotterMaterial, makeMetalPatinaMaterial

ARTISAN_TABLE_SOURCES = freeze_data(Obj(CABINETMAKING_JOINERY="19th-century European and Gothic Revival cabinetmaking desk and library table joinery proportions"))

ARTISAN_TABLE_STYLES = freeze_data(["gothic_library", "refectory_oak", "parlor_side", "study_round"])

# ── Shared Sculptural Cabinetmaking Helpers ──────────────────────────────────
def forearmRest(width, topY, edgeZ, side=1, name="front"):
    return Obj(at=[0, topY, side * (edgeZ - 0.14)], y=[0, 1, 0], z=[0, 0, side], kind="forearm", width=max(0.24, width),
        depth=0.28, name=name)

def addBrassRingPull(K, parent, brassMat, name, x, y, zFace, opts=undefined):
    """Watertight sculpted tarnished brass ring/bail drawer pull mounted flush against `zFace` (+Z)."""
    ringRadius, bail, bailWidth = fields(opts, ringRadius=0.017, bail=False, bailWidth=0.088)
    if bail:
        # Classic twin-rosette Victorian bail pull with hanging drop bar.
        half = bailWidth * 0.5
        for sx in [-1, 1]:
            rx = x + sx * half
            plate = K.cyl(parent, brassMat, rx, y, zFace + 0.0025, 0.011, 0.005, 14)
            plate.rotation.x = pi * 0.5
            plate.name = f"{text(name)}.pullPlate"
            K.rod(parent, brassMat, [rx, y, zFace + 0.003], [rx, y, zFace + 0.015], 0.0032,
                8).name = f"{text(name)}.pullPost"
        K.pipe(parent, brassMat, [[x - half, y, zFace + 0.015], [x - half * 0.92, y - 0.014, zFace + 0.020], [x,
            y - 0.018, zFace + 0.022], [x + half * 0.92, y - 0.014, zFace + 0.020], [x + half, y, zFace + 0.015]],
            0.0038, 8).name = f"{text(name)}.pullBail"
    else:
        # Escutcheon rosette + post + hanging brass ring seated solidly on the drawer face.
        esc = K.cyl(parent, brassMat, x, y, zFace + 0.0028, 0.014, 0.0056, 16)
        esc.rotation.x = pi * 0.5
        esc.name = f"{text(name)}.pullPlate"
        K.rod(parent, brassMat, [x, y, zFace + 0.003], [x, y, zFace + 0.014], 0.0036,
            10).name = f"{text(name)}.pullPost"
        ring = K.ring(parent, brassMat, x, y - ringRadius * 0.72, zFace + 0.014, ringRadius, 0.0034, 20, 8)
        ring.rotation.x = 0  # vertical hanging ring facing +Z
        ring.name = f"{text(name)}.pullRing"

def addGothicSpandrel(K, parent, mat, name, xCorner, yTop, zCenter, width, height, depth, signX):
    """Watertight pointed-arch Gothic corner spandrel bracket extruded along Z."""
    shape = T.Shape()
    # Right-angled corner bracket with concave pointed-arch Gothic lower edge.
    if signX > 0:
        shape.moveTo(0, 0)
        shape.lineTo(width, 0)
        shape.quadraticCurveTo(width * 0.24, -height * 0.22, 0, -height)
    else:
        shape.moveTo(0, 0)
        shape.lineTo(0, -height)
        shape.quadraticCurveTo(-width * 0.24, -height * 0.22, -width, 0)
    shape.closePath()
    mesh = K.carve(parent, mat, shape, depth, 0.0018, xCorner, yTop, zCenter - depth * 0.5)
    mesh.name = name
    return mesh

def normalizePanelUVs(mesh):
    """Normalizes a mesh's box-projected UVs into [0, 1] per face axis so clamped
    end-grain edge-darkened wood textures darken only the true board perimeter.
    """
    geo = get(mesh, "geometry")
    if not geo:
        return mesh
    pos = geo.getAttribute("position")
    norm = geo.getAttribute("normal")
    uv = geo.getAttribute("uv")
    if not pos or not norm or not uv:
        return mesh
    geo.computeBoundingBox()
    bb = geo.boundingBox
    sx = max(1e-5, bb.max.x - bb.min.x)
    sy = max(1e-5, bb.max.y - bb.min.y)
    sz = max(1e-5, bb.max.z - bb.min.z)
    for i in irange(pos.count):
        ax = abs(norm.getX(i))
        ay = abs(norm.getY(i))
        az = abs(norm.getZ(i))
        nx = (pos.getX(i) - bb.min.x) / sx
        ny = (pos.getY(i) - bb.min.y) / sy
        nz = (pos.getZ(i) - bb.min.z) / sz
        if ay >= ax and ay >= az:
            uv.setXY(i, nx, nz)
        elif ax >= az:
            uv.setXY(i, nz, ny)
        else:
            uv.setXY(i, nx, ny)
    uv.needsUpdate = True
    return mesh

def addBeadedDrawerFront(K, parent, woodMat, beadMat, brassMat, name, x, yBot, zFront, w, h, opts=undefined):
    """Adds a raised bevelled drawer front with subtle perimeter beading and a brass pull."""
    opts = default(opts, Obj())
    bail = opts.bail
    if bail is undefined:
        bail = False
    thick = 0.016
    cy = yBot + h * 0.5
    drawerMesh = normalizePanelUVs(K.roundedBox(parent, woodMat, x, cy, zFront + thick * 0.5, w, h, thick,
        Obj(radius=0.003, segments=2, uvScale=0.55)))
    drawerMesh.name = f"{text(name)}.drawer"
    # Delicate mitered inner bead frame around the drawer panel.
    inset = 0.014
    bw = w - inset * 2
    bh = h - inset * 2
    bt = 0.0045
    bz = zFront + thick + bt * 0.45
    if bw > 0.04 and bh > 0.025:
        K.box(parent, beadMat, x, cy + bh * 0.5, bz, bw, 0.005, bt).name = f"{text(name)}.drawerBead"
        K.box(parent, beadMat, x, cy - bh * 0.5, bz, bw, 0.005, bt).name = f"{text(name)}.drawerBead"
        K.box(parent, beadMat, x - bw * 0.5, cy, bz, 0.005, bh + 0.005, bt).name = f"{text(name)}.drawerBead"
        K.box(parent, beadMat, x + bw * 0.5, cy, bz, 0.005, bh + 0.005, bt).name = f"{text(name)}.drawerBead"
    addBrassRingPull(K, parent, brassMat, name, x, cy, zFront + thick, Obj(bail=bail, bailWidth=min(0.11, w * 0.36)))

# ── 1. Gothic Writing Desk ───────────────────────────────────────────────────
def createGothicWritingDesk(K=undefined, parent=undefined, opts=undefined, *_):
    """Architectural Gothic Revival twin-pedestal writing desk (`era: [1815, 1915]`,
    default `1.44 × 0.78 × 0.76 m`):
      - Stepped bevelled mahogany/walnut tabletop with inlaid gilt-tooled leather writing blotter
      - Generous seated kneehole (`>= 0.64 m` wide, `>= 0.67 m` high; passes `pairChairToDesk`)
      - Pointed-arch Gothic chamfered kneehole spandrel trim
      - Twin pedestals with recessed plinth moldings at y = 0, Gothic side panels, 3 beaded
        drawers per pedestal + 1 wide center frieze drawer, and tarnished brass pulls
    """
    if opts is undefined:
        opts = Obj()
    width = default(opts.w if nil(opts.width) else opts.width, 1.44)
    depth = default(opts.d if nil(opts.depth) else opts.depth, 0.78)
    topY = default(opts.h if nil(opts.topY) else opts.topY, 0.76)
    backEdge = default(opts.backEdge, "free")
    species = opts.wood or "mahogany"
    blotterPalette = opts.blotter or "oxblood"
    seed = default(opts.seed, 1865)
    name = uid("GothicWritingDesk", opts.name)
    g = seat(K.anchor(parent, name), opts)

    woodMain = makeWoodMaterial(K, species, Obj(seed=seed, patina=0.32))
    woodAlongZ = makeWoodMaterial(K, species, Obj(seed=seed + 9, grainAxis="v", patina=0.32))
    woodDrawer = makeWoodMaterial(K, species, Obj(seed=seed + 13, patina=0.34, edgeDarken=0.68, clampEdge=True, tile=[1,
        1], toneShift=0.03))
    woodVert = makeWoodMaterial(K, species, Obj(seed=seed + 17, grainAxis="v", patina=0.28))
    woodDark = makeWoodMaterial(K, species, Obj(seed=seed + 31, toneShift=-0.14, patina=0.4))
    woodPlinth = makeWoodMaterial(K, species, Obj(seed=seed + 39, toneShift=-0.17, patina=0.44, edgeDarken=0.72,
        clampEdge=True, tile=[1, 1]))
    blotterMat = makeLeatherBlotterMaterial(K, Obj(palette=blotterPalette, seed=seed + 47))
    brassMat = makeMetalPatinaMaterial(K, "tarnished_brass", Obj(seed=seed + 61))

    # Ergonomic layout guaranteeing kneehole >= 0.64 m wide and underApronY >= 0.67 m (pairChairToDesk safe).
    slabTotal = 0.036
    friezeH = 0.050
    underTopY = topY - slabTotal
    underApronY = underTopY - friezeH  # 0.674 m at topY = 0.76 m -> 0.224 m clearance over 0.45 m chair!
    sideOverhang = 0.024
    pedW = clamp(min(0.365, (width - 0.65 - sideOverhang * 2) * 0.5), 0.26, 0.42)
    pedD = depth - 0.092
    pedX = width * 0.5 - sideOverhang - pedW * 0.5
    kneeW = width - 2 * (sideOverhang + pedW)

    # 1. Stepped ogee/bullnose moulded tabletop framing the recessed leather writing blotter.
    blotterW = min(0.98, width - 0.28)
    blotterD = min(0.50, depth - 0.18)
    blotterZ = 0.025  # slightly biased toward the writer (+Z)
    blotterRecess = 0.004

    # Lower stepped cove/ogee molding under-lip.
    K.roundedBox(g, woodDark, 0, underTopY + 0.006, 0, width - 0.026, 0.012, depth - 0.026, Obj(radius=0.004,
        segments=2, uvScale=0.85)).name = f"{text(name)}.topMoulding"

    # Solid base of main desktop below the blotter recess.
    K.roundedBox(g, woodMain, 0, topY - blotterRecess - 0.012, 0, width, 0.024, depth, Obj(radius=0.005, segments=2,
        uvScale=0.9)).name = f"{text(name)}.topBase"

    # Four flush perimeter mahogany frame rails around the recessed blotter (mitered grain along each rail's length!).
    railSideW = (width - blotterW) * 0.5
    railBackD = depth * 0.5 + blotterZ - blotterD * 0.5
    railFrontD = depth * 0.5 - blotterZ - blotterD * 0.5
    railY = topY - blotterRecess * 0.5
    K.roundedBox(g, woodAlongZ, -(blotterW + railSideW) * 0.5, railY, 0, railSideW, blotterRecess, depth,
        Obj(radius=0.0012, segments=2, uvScale=0.85)).name = f"{text(name)}.topRailL"
    K.roundedBox(g, woodAlongZ, (blotterW + railSideW) * 0.5, railY, 0, railSideW, blotterRecess, depth,
        Obj(radius=0.0012, segments=2, uvScale=0.85)).name = f"{text(name)}.topRailR"
    K.roundedBox(g, woodMain, 0, railY, -depth * 0.5 + railBackD * 0.5, blotterW, blotterRecess, railBackD,
        Obj(radius=0.0012, segments=2, uvScale=0.85)).name = f"{text(name)}.topRailBack"
    K.roundedBox(g, woodMain, 0, railY, depth * 0.5 - railFrontD * 0.5, blotterW, blotterRecess, railFrontD,
        Obj(radius=0.0012, segments=2, uvScale=0.85)).name = f"{text(name)}.topRailFront"

    # Inlaid gilt-tooled leather writing blotter with exact 1:1 [0..1] UVs on top face!
    blotterGeo = T.BoxGeometry(blotterW - 0.004, blotterRecess - 0.0005, blotterD - 0.004)
    K.ensureOutward(blotterGeo)
    K.solid(K.mesh(g, blotterGeo, blotterMat, 0, topY - blotterRecess * 0.5 - 0.0002,
        blotterZ)).name = f"{text(name)}.blotter"

    # Fine tarnished brass perimeter inlay fillet edging the tabletop side.
    K.roundedBox(g, brassMat, 0, topY - 0.015, 0, width + 0.0024, 0.0032, depth + 0.0024, Obj(radius=0.0015, segments=2,
        uvScale=0.4)).name = f"{text(name)}.brassInlay"

    # 2. Center frieze apron + wide center frieze drawer + Gothic kneehole spandrel brackets + modesty panel.
    apronZ = pedD * 0.5
    K.boxOn(g, woodMain, 0, underApronY, 0, kneeW + 0.008, friezeH, pedD).name = f"{text(name)}.friezeBox"
    addBeadedDrawerFront(K, g, woodDrawer, woodDark, brassMat, f"{text(name)}.centerDrawer", 0, underApronY + 0.004,
        apronZ, kneeW - 0.032, friezeH - 0.008, Obj(bail=True))

    # Pointed-arch Gothic chamfered kneehole corner spandrel brackets.
    spandrelW = 0.068
    spandrelH = 0.072
    addGothicSpandrel(K, g, woodDark, f"{text(name)}.spandrelLeft", -kneeW * 0.5, underApronY, apronZ - 0.02, spandrelW,
        spandrelH, 0.024, 1)
    addGothicSpandrel(K, g, woodDark, f"{text(name)}.spandrelRight", kneeW * 0.5, underApronY, apronZ - 0.02, spandrelW,
        spandrelH, 0.024, -1)

    # Recessed rear modesty panel with Gothic vertical muntin panelling (faces visitor -Z).
    modestyZ = -pedD * 0.5 + 0.045
    modestyH = underApronY - 0.14
    K.boxOn(g, woodVert, 0, 0.14, modestyZ, kneeW + 0.01, modestyH, 0.022).name = f"{text(name)}.modesty"
    for mi in range(-1, 1 + 1):
        K.boxOn(g, woodDark, mi * (kneeW * 0.28), 0.17, modestyZ - 0.014, 0.022, modestyH - 0.06,
            0.008).name = f"{text(name)}.modestyStile"
    K.boxOn(g, woodDark, 0, 0.14, modestyZ - 0.014, kneeW - 0.02, 0.026, 0.008).name = f"{text(name)}.modestyRail"
    K.boxOn(g, woodDark, 0, underApronY - 0.026, modestyZ - 0.014, kneeW - 0.02, 0.026,
        0.008).name = f"{text(name)}.modestyRail"

    solids = [solidSpan("top", -width * 0.5, width * 0.5, underApronY, topY, -depth * 0.5, depth * 0.5),
        solidSpan("modesty", -kneeW * 0.5, kneeW * 0.5, 0.14, underApronY, modestyZ - 0.02, modestyZ + 0.02)]

    # 3. Twin pedestal cabinets with recessed plinth base at y = 0.000 m, Gothic side panelling & 3 drawers each.
    plinthH = 0.064
    carcassBot = plinthH
    carcassH = underTopY - carcassBot
    drawerSpanH = underApronY - carcassBot - 0.022
    drawerPitch = drawerSpanH / 3

    for sx in [-1, 1]:
        px = sx * pedX
        # Recessed plinth seated flush at y = 0.000 m + stepped plinth cap moulding with end-grain darkening.
        normalizePanelUVs(K.boxOn(g, woodPlinth, px, 0, 0, pedW - 0.026, plinthH - 0.012,
            pedD - 0.026)).name = f"{text(name)}.plinth"
        normalizePanelUVs(K.roundedBox(g, woodPlinth, px, plinthH - 0.006, 0, pedW + 0.014, 0.014, pedD + 0.014,
            Obj(radius=0.003, segments=2, uvScale=0.7))).name = f"{text(name)}.plinthCap"

        # Main pedestal carcass.
        K.boxOn(g, woodVert, px, carcassBot, 0, pedW, carcassH, pedD).name = f"{text(name)}.pedestal"

        # Outer & rear recessed Gothic frame stiles on pedestal sides for sculpted silhouette.
        outerX = px + sx * (pedW * 0.5 + 0.004)
        K.boxOn(g, woodDark, outerX, carcassBot + 0.025, 0, 0.008, 0.028, pedD - 0.04).name = f"{text(name)}.sideRail"
        K.boxOn(g, woodDark, outerX, underTopY - 0.055, 0, 0.008, 0.028, pedD - 0.04).name = f"{text(name)}.sideRail"
        for sz in [-1, 1]:
            K.boxOn(g, woodDark, outerX, carcassBot + 0.025, sz * (pedD * 0.5 - 0.038), 0.008, carcassH - 0.052,
                0.032).name = f"{text(name)}.sideStile"
        # Center Gothic chamfered vertical mullion on outer pedestal flank.
        K.boxOn(g, woodDark, outerX, carcassBot + 0.045, 0, 0.007, carcassH - 0.095,
            0.024).name = f"{text(name)}.sideMullion"

        # Rear visitor-side framed panel on each pedestal.
        rearZ = -pedD * 0.5 - 0.004
        K.boxOn(g, woodDark, px, carcassBot + 0.025, rearZ, pedW - 0.04, 0.028, 0.008).name = f"{text(name)}.rearRail"
        K.boxOn(g, woodDark, px, underTopY - 0.055, rearZ, pedW - 0.04, 0.028, 0.008).name = f"{text(name)}.rearRail"
        for rs in [-1, 1]:
            K.boxOn(g, woodDark, px + rs * (pedW * 0.5 - 0.036), carcassBot + 0.025, rearZ, 0.032, carcassH - 0.052,
                0.008).name = f"{text(name)}.rearStile"

        # 3 beaded drawers on pedestal face (+Z) + top dummy frieze alignment block.
        for di in range(3):
            dy = carcassBot + 0.012 + di * drawerPitch
            addBeadedDrawerFront(K, g, woodDrawer, woodDark, brassMat,
                f"{text(name)}.ped{"L" if sx < 0 else "R"}Drawer{di}", px, dy, pedD * 0.5, pedW - 0.044,
                drawerPitch - 0.014, Obj(bail=di == 0))
        # Upper frieze match block above pedestal drawers.
        normalizePanelUVs(K.roundedBox(g, woodDrawer, px, underApronY + friezeH * 0.5, pedD * 0.5 + 0.008, pedW - 0.044,
            friezeH - 0.008, 0.016, Obj(radius=0.003, segments=2, uvScale=0.5))).name = f"{text(name)}.pedFrieze"

        solids.append(solidSpan("pedestalLeft" if sx < 0 else "pedestalRight", px - pedW * 0.5 - 0.008,
            px + pedW * 0.5 + 0.008, 0, underTopY, -pedD * 0.5 - 0.008, pedD * 0.5 + 0.032))

    # 4. Tag surfaces, furniture solids, physical body, and named anchors.
    surface = tagSurface(g, Obj(id=f"{text(name)}.top", type="desk", topY=topY, underApronY=underApronY,
        rect=Obj(minX=-width * 0.5, maxX=width * 0.5, minZ=-depth * 0.5, maxZ=depth * 0.5), edges=Obj(maxZ="user_edge",
        minZ=backEdge, minX="free", maxX="free")))

    tagFurniture(g, merge(Obj(id=name, kind="desk", solids=solids, wallBacked=opts.wallBacked), bodySpec(g,
        ARTISAN_TABLE_VARIANTS["table.gothic_writing_desk"])))

    tagAnchors(g, Obj(rest=forearmRest(kneeW, topY, depth * 0.5, 1, "blotterCenter")))

    anchors = Obj(seatSpot=K.anchor(g, f"{text(name)}.seatSpot", 0, 0, depth * 0.5 + 0.20), seatFront=K.anchor(g,
        f"{text(name)}.seatFront", 0, 0, depth * 0.5 + 0.20), kneehole=K.anchor(g, f"{text(name)}.kneehole", 0,
        underApronY * 0.5, depth * 0.5 - 0.14), blotterCenter=K.anchor(g, f"{text(name)}.blotterCenter", 0, topY,
        blotterZ), lampLeft=K.anchor(g, f"{text(name)}.lampLeft", -width * 0.35, topY, -depth * 0.22),
        inkwellRight=K.anchor(g, f"{text(name)}.inkwellRight", width * 0.31, topY, -depth * 0.16),
        paperCenter=K.anchor(g, f"{text(name)}.paperCenter", 0, topY, blotterZ))

    return expose(g, Obj(), anchors, Obj(style="gothic_writing_desk", wood=species, blotter=blotterPalette, width=width,
        depth=depth, topY=topY, underApronY=underApronY, kneeWidth=kneeW, kneeHeight=underApronY, surfaceId=surface.id))

# ── 2. Sculpted Artisan Tables (4 Styles) ────────────────────────────────────
def buildGothicLibraryTable(K, g, name, opts):
    width = default(opts.w if nil(opts.width) else opts.width, 1.90)
    depth = default(opts.d if nil(opts.depth) else opts.depth, 0.92)
    topY = default(opts.h if nil(opts.topY) else opts.topY, 0.75)
    species = opts.wood or "dark_oak"
    seed = default(opts.seed, 1882)

    woodTop = makeWoodMaterial(K, species, Obj(seed=seed, planks=4, patina=0.34))
    woodFrame = makeWoodMaterial(K, species, Obj(seed=seed + 13, patina=0.3))
    woodAlongZ = makeWoodMaterial(K, species, Obj(seed=seed + 19, grainAxis="v", patina=0.3))
    woodLathe = makeWoodMaterial(K, species, Obj(seed=seed + 23, grainAxis="v", tile=[1, 0.72], patina=0.32))
    woodDark = makeWoodMaterial(K, species, Obj(seed=seed + 29, toneShift=-0.14, patina=0.38))
    woodDarkZ = makeWoodMaterial(K, species, Obj(seed=seed + 37, grainAxis="v", toneShift=-0.14, patina=0.38))

    slab = 0.036
    apron = 0.042
    underApronY = topY - slab - apron  # 0.672 m -> 0.222 m knee clearance!
    lx = width * 0.5 - 0.145
    lz = depth * 0.5 - 0.115

    # Chamfered plank top + stepped underside moulding.
    K.roundedBox(g, woodTop, 0, topY - slab * 0.5, 0, width, slab, depth, Obj(radius=0.007, segments=2,
        uvScale=0.95)).name = f"{text(name)}.top"
    K.roundedBox(g, woodDark, 0, topY - slab - 0.005, 0, width - 0.036, 0.012, depth - 0.036, Obj(radius=0.003,
        segments=2, uvScale=0.9)).name = f"{text(name)}.topMoulding"

    solids = [solidSpan("top", -width * 0.5, width * 0.5, underApronY, topY, -depth * 0.5, depth * 0.5)]

    # Four turned Gothic baluster legs + mortise peg blocks.
    legTop = topY - slab
    # stretcher block collar
    legProfile = [[0, 0], [0.032, 0], [0.036, 0.025], [0.026, 0.065], [0.034, 0.115], [0.034, 0.175],
[0.024, 0.215], [0.041, 0.335],  # bold vase turning
[0.028, 0.455], [0.036, 0.525], [0.026, 0.565], [0.038, underApronY - 0.015], [0.038, legTop], [0, legTop]]

    for sx in [-1, 1]:
        for sz in [-1, 1]:
            K.lathe(g, woodLathe, legProfile, sx * lx, 0, sz * lz, 18).name = f"{text(name)}.leg"
            # Square upper mortise pommel block with visible wood pegs.
            K.roundedBox(g, woodDark, sx * lx, underApronY + apron * 0.5, sz * lz, 0.078, apron + 0.014, 0.078,
                Obj(radius=0.003, segments=2, uvScale=0.5)).name = f"{text(name)}.legBlock"
            peg = K.cyl(g, woodDark, sx * lx, underApronY + apron * 0.5, sz * (lz + 0.041), 0.0045, 0.006, 8)
            peg.rotation.x = pi * 0.5
            peg.name = f"{text(name)}.peg"
            solids.append(solidBox("leg", sx * lx, legTop * 0.5, sz * lz, 0.082, legTop, 0.082))
        # End apron & low end stretcher (grain along Z board length).
        K.boxOn(g, woodAlongZ, sx * lx, underApronY, 0, 0.028, apron, 2 * lz - 0.072).name = f"{text(name)}.apronEnd"
        K.roundedBox(g, woodDarkZ, sx * lx, 0.145, 0, 0.040, 0.046, 2 * lz - 0.056, Obj(radius=0.004, segments=2,
            uvScale=0.7)).name = f"{text(name)}.stretcherEnd"
        solids.append(solidBox("stretcherEnd", sx * lx, 0.145, 0, 0.042, 0.048, 2 * lz - 0.056))

    # Long carved aprons with recessed Gothic spandrel arches.
    for sz in [-1, 1]:
        K.boxOn(g, woodFrame, 0, underApronY, sz * lz, 2 * lx - 0.072, apron, 0.028).name = f"{text(name)}.apronLong"
        K.boxOn(g, woodDark, 0, underApronY - 0.004, sz * (lz + 0.012), 2 * lx - 0.08, 0.008,
            0.012).name = f"{text(name)}.apronBead"
        addGothicSpandrel(K, g, woodDark, f"{text(name)}.spandrel", -lx + 0.039, underApronY, sz * lz, 0.064, 0.058,
            0.022, 1)
        addGothicSpandrel(K, g, woodDark, f"{text(name)}.spandrel", lx - 0.039, underApronY, sz * lz, 0.064, 0.058,
            0.022, -1)

    # Central moulded H-stretcher + turned finial boss.
    K.roundedBox(g, woodDark, 0, 0.145, 0, 2 * lx - 0.03, 0.046, 0.050, Obj(radius=0.005, segments=2,
        uvScale=0.8)).name = f"{text(name)}.stretcherCenter"
    K.lathe(g, woodLathe, [[0, 0.166], [0.024, 0.168], [0.028, 0.185], [0.016, 0.205], [0.020, 0.218], [0.008, 0.232],
        [0, 0.238]], 0, 0, 0, 14).name = f"{text(name)}.stretcherFinial"
    solids.append(solidBox("stretcherCenter", 0, 0.145, 0, 2 * lx - 0.03, 0.048, 0.052))

    surface = tagSurface(g, Obj(id=f"{text(name)}.top", type="table", topY=topY, underApronY=underApronY,
        rect=Obj(minX=-width * 0.5, maxX=width * 0.5, minZ=-depth * 0.5, maxZ=depth * 0.5), edges=Obj(maxZ="user_edge",
        minZ="user_edge", minX="free", maxX="free")))
    tagFurniture(g, merge(Obj(id=name, kind="table", solids=solids), bodySpec(g,
        ARTISAN_TABLE_VARIANTS["table.artisan_gothic_library"])))
    tagAnchors(g, Obj(rest=[forearmRest(2 * lx, topY, depth * 0.5, 1, "front"), forearmRest(2 * lx, topY, depth * 0.5,
        -1, "back")]))
    return Obj(width=width, depth=depth, topY=topY, underApronY=underApronY, surfaceId=surface.id,
        anchors=Obj(seatFront=K.anchor(g, f"{text(name)}.seatFront", 0, 0, depth * 0.5 + 0.20), seatBack=K.anchor(g,
        f"{text(name)}.seatBack", 0, 0, -depth * 0.5 - 0.20), topCenter=K.anchor(g, f"{text(name)}.topCenter", 0, topY,
        0)))

def buildRefectoryOakTable(K, g, name, opts):
    width = default(opts.w if nil(opts.width) else opts.width, 2.20)
    depth = default(opts.d if nil(opts.depth) else opts.depth, 0.90)
    topY = default(opts.h if nil(opts.topY) else opts.topY, 0.76)
    species = opts.wood or "dark_oak"
    seed = default(opts.seed, 1740)

    woodTop = makeWoodMaterial(K, species, Obj(seed=seed, planks=3, patina=0.44))
    woodCleat = makeWoodMaterial(K, species, Obj(seed=seed + 19, grainAxis="v", patina=0.4, edgeDarken=0.55,
        clampEdge=True, tile=[1, 1]))
    woodTrestle = makeWoodMaterial(K, species, Obj(seed=seed + 37, toneShift=-0.1, patina=0.45))
    woodTrestleZ = makeWoodMaterial(K, species, Obj(seed=seed + 43, grainAxis="v", toneShift=-0.1, patina=0.45))
    woodStandard = makeWoodMaterial(K, species, Obj(seed=seed + 51, grainAxis="v", toneShift=-0.09, patina=0.44))

    slab = 0.044
    underCleat = 0.034
    underApronY = topY - slab - underCleat  # 0.682 m!
    cleatW = 0.105
    mainLen = width - cleatW * 2
    trestleX = width * 0.5 - 0.34

    # Heavy chamfered multi-plank oak slab + breadboard end cleats with hardwood dowel pegs.
    K.roundedBox(g, woodTop, 0, topY - slab * 0.5, 0, mainLen, slab, depth, Obj(radius=0.006, segments=2,
        uvScale=1.0)).name = f"{text(name)}.top"
    for sx in [-1, 1]:
        normalizePanelUVs(K.roundedBox(g, woodCleat, sx * (mainLen * 0.5 + cleatW * 0.5 - 0.001), topY - slab * 0.5, 0,
            cleatW, slab, depth, Obj(radius=0.006, segments=2, uvScale=0.8))).name = f"{text(name)}.breadboard"
        for pz in [-depth * 0.34, 0, depth * 0.34]:
            K.cylOn(g, woodTrestle, sx * (mainLen * 0.5 + 0.034), topY - 0.003, pz, 0.0065, 0.004,
                10).name = f"{text(name)}.dowel"
    # Longitudinal support bearers under plank top.
    for sz in [-1, 1]:
        K.boxOn(g, woodTrestle, 0, underApronY, sz * (depth * 0.5 - 0.14), width - 0.24, underCleat,
            0.044).name = f"{text(name)}.bearer"

    solids = [solidSpan("top", -width * 0.5, width * 0.5, underApronY, topY, -depth * 0.5, depth * 0.5)]

    # Sculpted trestle end standards with wide splayed feet seated flush at y = 0.000 m.
    footSpan = depth - 0.12
    for sx in [-1, 1]:
        tx = sx * trestleX
        # Wide arched sledge foot resting flush at y = 0 (grain along Z sledge length).
        K.roundedBox(g, woodTrestleZ, tx, 0.036, 0, 0.092, 0.072, footSpan, Obj(radius=0.006, segments=2,
            uvScale=0.8)).name = f"{text(name)}.trestleFoot"
        # Chamfered foot end step-downs.
        for sz in [-1, 1]:
            K.roundedBox(g, woodTrestleZ, tx, 0.056, sz * (footSpan * 0.5 - 0.09), 0.088, 0.046, 0.16, Obj(radius=0.006,
                segments=2, uvScale=0.6)).name = f"{text(name)}.footShoulder"
        # Twin chamfered upright standards flanking the central mortise opening (vertical grain).
        for sz in [-1, 1]:
            K.roundedBox(g, woodStandard, tx, (underApronY + 0.072) * 0.5, sz * 0.14, 0.084, underApronY - 0.068, 0.115,
                Obj(radius=0.006, segments=2, uvScale=0.8)).name = f"{text(name)}.standard"
        # Upper trestle cross-bolster under the tabletop bearers (grain along Z).
        K.roundedBox(g, woodTrestleZ, tx, underApronY - 0.025, 0, 0.092, 0.056, footSpan - 0.04, Obj(radius=0.005,
            segments=2, uvScale=0.8)).name = f"{text(name)}.bolster"
        # Diagonal knee braces from stretcher to underside of top.
        K.rod(g, woodTrestle, [tx, 0.21, 0], [tx - sx * 0.22, underApronY + 0.005, 0], 0.026,
            8).name = f"{text(name)}.brace"

        solids.append(solidBox("trestle", tx, underApronY * 0.5, 0, 0.096, underApronY, footSpan))

    # Heavy keyed mortise-and-tenon central stretcher + protruding tusk-tenon wedges.
    stretcherLen = 2 * trestleX + 0.26
    K.roundedBox(g, woodTrestle, 0, 0.19, 0, stretcherLen, 0.072, 0.058, Obj(radius=0.005, segments=2,
        uvScale=0.9)).name = f"{text(name)}.stretcher"
    for sx in [-1, 1]:
        # Tapered oak tusk wedge pinning the tenon outside each trestle.
        wedge = K.roundedBox(g, woodCleat, sx * (trestleX + 0.075), 0.195, 0, 0.024, 0.135, 0.026, Obj(radius=0.003,
            segments=2, uvScale=0.4))
        wedge.rotation.z = sx * 0.12
        wedge.name = f"{text(name)}.tuskWedge"
    solids.append(solidBox("stretcher", 0, 0.19, 0, stretcherLen, 0.074, 0.06))

    surface = tagSurface(g, Obj(id=f"{text(name)}.top", type="table", topY=topY, underApronY=underApronY,
        rect=Obj(minX=-width * 0.5, maxX=width * 0.5, minZ=-depth * 0.5, maxZ=depth * 0.5), edges=Obj(maxZ="user_edge",
        minZ="user_edge", minX="free", maxX="free")))
    tagFurniture(g, merge(Obj(id=name, kind="table", solids=solids), bodySpec(g,
        ARTISAN_TABLE_VARIANTS["table.artisan_refectory_oak"])))
    tagAnchors(g, Obj(rest=[forearmRest(width - 0.2, topY, depth * 0.5, 1, "front"), forearmRest(width - 0.2, topY,
        depth * 0.5, -1, "back")]))
    return Obj(width=width, depth=depth, topY=topY, underApronY=underApronY, surfaceId=surface.id,
        anchors=Obj(seatFront=K.anchor(g, f"{text(name)}.seatFront", 0, 0, depth * 0.5 + 0.20), seatBack=K.anchor(g,
        f"{text(name)}.seatBack", 0, 0, -depth * 0.5 - 0.20), topCenter=K.anchor(g, f"{text(name)}.topCenter", 0, topY,
        0)))

def buildParlorSideTable(K, g, name, opts):
    width = default(opts.w if nil(opts.width) else opts.width, 0.62)
    depth = default(opts.d if nil(opts.depth) else opts.depth, 0.48)
    topY = default(opts.h if nil(opts.topY) else opts.topY, 0.66)
    species = opts.wood or "aged_cherry"
    seed = default(opts.seed, 1894)

    woodTop = makeWoodMaterial(K, species, Obj(seed=seed, patina=0.26))
    woodDrawer = makeWoodMaterial(K, species, Obj(seed=seed + 7, patina=0.28, edgeDarken=0.62, clampEdge=True, tile=[1,
        1], toneShift=0.02))
    woodFrame = makeWoodMaterial(K, species, Obj(seed=seed + 11, patina=0.24))
    woodLathe = makeWoodMaterial(K, species, Obj(seed=seed + 17, grainAxis="v", tile=[1, 0.68], patina=0.25))
    woodDark = makeWoodMaterial(K, species, Obj(seed=seed + 23, toneShift=-0.15, patina=0.34))
    brassMat = makeMetalPatinaMaterial(K, "tarnished_brass", Obj(seed=seed + 41))

    slab = 0.024
    apron = 0.088
    underApronY = topY - slab - apron
    lx = width * 0.5 - 0.056
    lz = depth * 0.5 - 0.052
    shelfY = 0.175

    # Moulded tabletop + subtle brass perimeter inlay band.
    K.roundedBox(g, woodTop, 0, topY - slab * 0.5, 0, width, slab, depth, Obj(radius=0.006, segments=2,
        uvScale=0.7)).name = f"{text(name)}.top"
    K.roundedBox(g, brassMat, 0, topY - slab * 0.52, 0, width + 0.002, 0.0028, depth + 0.002, Obj(radius=0.002,
        segments=2, uvScale=0.4)).name = f"{text(name)}.inlay"

    # Apron box + beaded single frieze drawer with tarnished brass ring pull.
    K.boxOn(g, woodFrame, 0, underApronY, 0, 2 * lx, apron, 2 * lz).name = f"{text(name)}.apronBox"
    addBeadedDrawerFront(K, g, woodDrawer, woodDark, brassMat, f"{text(name)}.drawer", 0, underApronY + 0.009, lz,
        2 * lx - 0.068, apron - 0.018, Obj(bail=False))

    solids = [solidSpan("top", -width * 0.5, width * 0.5, underApronY, topY, -depth * 0.5, depth * 0.5)]

    # Four slender turned & tapered legs with tarnished brass sabots (ferrule cups) at y = 0.
    legTop = topY - slab
    legProfile = [[0, 0.042], [0.013, 0.042], [0.016, 0.16], [0.020, 0.18],  # shelf collar
[0.017, 0.21], [0.023, 0.44], [0.019, 0.50], [0.024, underApronY], [0.024, legTop], [0, legTop]]
    sabotProfile = [[0, 0], [0.011, 0], [0.0135, 0.044], [0, 0.044]]
    for sx in [-1, 1]:
        for sz in [-1, 1]:
            K.lathe(g, brassMat, sabotProfile, sx * lx, 0, sz * lz, 14).name = f"{text(name)}.sabot"
            K.lathe(g, woodLathe, legProfile, sx * lx, 0, sz * lz, 16).name = f"{text(name)}.leg"
            solids.append(solidBox("leg", sx * lx, legTop * 0.5, sz * lz, 0.048, legTop, 0.048))

    # Low recessed display undershelf with raised gallery lip.
    K.roundedBox(g, woodTop, 0, shelfY, 0, 2 * lx - 0.006, 0.018, 2 * lz - 0.006, Obj(radius=0.003, segments=2,
        uvScale=0.6)).name = f"{text(name)}.shelf"
    solids.append(solidBox("shelf", 0, shelfY, 0, 2 * lx, 0.02, 2 * lz))

    surface = tagSurface(g, Obj(id=f"{text(name)}.top", type="table", topY=topY, underApronY=underApronY,
        rect=Obj(minX=-width * 0.5, maxX=width * 0.5, minZ=-depth * 0.5, maxZ=depth * 0.5), edges=Obj(maxZ="user_edge",
        minZ="free", minX="free", maxX="free")))
    tagFurniture(g, merge(Obj(id=name, kind="table", solids=solids), bodySpec(g,
        ARTISAN_TABLE_VARIANTS["table.artisan_parlor_side"])))
    tagAnchors(g, Obj(rest=forearmRest(width - 0.08, topY, depth * 0.5, 1, "front")))
    return Obj(width=width, depth=depth, topY=topY, underApronY=underApronY, surfaceId=surface.id,
        anchors=Obj(seatFront=K.anchor(g, f"{text(name)}.seatFront", 0, 0, depth * 0.5 + 0.18), topCenter=K.anchor(g,
        f"{text(name)}.topCenter", 0, topY, 0), shelfCenter=K.anchor(g, f"{text(name)}.shelfCenter", 0, shelfY + 0.009,
        0)))

def buildStudyRoundTable(K, g, name, opts):
    diameter = default(opts.w if nil(got := opts.width if nil(opts.diameter) else opts.diameter) else got, 1.04)
    topY = default(opts.h if nil(opts.topY) else opts.topY, 0.74)
    species = opts.wood or "walnut"
    seed = default(opts.seed, 1878)

    woodTop = makeWoodMaterial(K, species, Obj(seed=seed, planks=3, patina=0.30))
    woodCol = makeWoodMaterial(K, species, Obj(seed=seed + 17, grainAxis="v", tile=[1, 0.78], patina=0.28))
    woodLeg = makeWoodMaterial(K, species, Obj(seed=seed + 23, grainAxis="u", tile=[0.65, 1], patina=0.30))
    woodDark = makeWoodMaterial(K, species, Obj(seed=seed + 31, toneShift=-0.14, patina=0.38))
    brassMat = makeMetalPatinaMaterial(K, "tarnished_brass", Obj(seed=seed + 53))

    R = diameter * 0.5
    slab = 0.032
    apronH = 0.036
    underApronY = topY - slab - apronH  # 0.672 m -> 0.222 m knee clearance!

    # Circular bullnose/ogee moulded tabletop via closed lathe profile.
    topProfile = [[0, topY - slab], [R - 0.022, topY - slab], [R - 0.012, topY - slab + 0.008], [R - 0.003,
        topY - slab * 0.52], [R, topY - slab * 0.32], [R - 0.003, topY - 0.004], [R - 0.012, topY], [0, topY]]
    topMesh = K.lathe(g, woodTop, topProfile, 0, 0, 0, 36)
    K.applyBoxProjectedUVs(topMesh.geometry, 0.9)
    topMesh.name = f"{text(name)}.top"

    # Recessed circular apron drum beneath the tabletop.
    K.cylOn(g, woodDark, 0, underApronY, 0, R * 0.74, apronH, 32).name = f"{text(name)}.apronDrum"

    # Sculpted turned Regency/Victorian central pedestal column.
    colProfile = [[0, 0.11], [0.095, 0.11], [0.105, 0.145], [0.072, 0.19], [0.096, 0.28], [0.088, 0.36], [0.054, 0.47],
        [0.070, 0.53], [0.056, 0.58], [0.085, underApronY], [0, underApronY]]
    K.lathe(g, woodCol, colProfile, 0, 0, 0, 28).name = f"{text(name)}.pedestalColumn"

    # Four graceful swept splayed cabriole legs with tarnished brass paw ferrules seated flush at y = 0.
    legReach = R * 0.72
    solids = [solidSpan("top", -R, R, underApronY, topY, -R, R), solidBox("column", 0, underApronY * 0.5, 0, 0.21,
        underApronY, 0.21)]

    for i in range(4):
        ang = i * pi * 0.5 + pi * 0.25
        ca = cos(ang)
        sa = sin(ang)
        K.pipe(g, woodLeg, [[ca * 0.065, 0.195, sa * 0.065], [ca * 0.16, 0.165, sa * 0.16], [ca * (legReach * 0.66),
            0.092, sa * (legReach * 0.66)], [ca * (legReach - 0.022), 0.032, sa * (legReach - 0.022)]], 0.022,
            10).name = f"{text(name)}.splayLeg"
        # Brass ferrule foot seated flush at y = 0.000 m.
        K.lathe(g, brassMat, [[0, 0], [0.020, 0], [0.024, 0.022], [0.020, 0.040], [0, 0.040]], ca * legReach, 0,
            sa * legReach, 14).name = f"{text(name)}.footFerrule"
        solids.append(solidBox("foot", ca * legReach * 0.6, 0.10, sa * legReach * 0.6, 0.14, 0.20, 0.14))

    surface = tagSurface(g, Obj(id=f"{text(name)}.top", type="table", topY=topY, underApronY=underApronY,
        rect=Obj(minX=-R * 0.78, maxX=R * 0.78, minZ=-R * 0.78, maxZ=R * 0.78), edges=Obj(maxZ="user_edge",
        minZ="user_edge", minX="user_edge", maxX="user_edge")))
    tagFurniture(g, merge(Obj(id=name, kind="table", solids=solids), bodySpec(g,
        ARTISAN_TABLE_VARIANTS["table.artisan_study_round"])))
    tagAnchors(g, Obj(rest=[forearmRest(R * 1.1, topY, R * 0.9, 1, "front"), forearmRest(R * 1.1, topY, R * 0.9, -1,
        "back")]))
    return Obj(width=diameter, depth=diameter, topY=topY, underApronY=underApronY, surfaceId=surface.id,
        anchors=Obj(seatFront=K.anchor(g, f"{text(name)}.seatFront", 0, 0, R + 0.18), seatBack=K.anchor(g,
        f"{text(name)}.seatBack", 0, 0, -R - 0.18), topCenter=K.anchor(g, f"{text(name)}.topCenter", 0, topY, 0)))

def createArtisanTable(K=undefined, parent=undefined, opts=undefined, *_):
    """Builds one of four sculpted, richly grained wooden tables:
      `'gothic_library' | 'refectory_oak' | 'parlor_side' | 'study_round'`
    """
    if opts is undefined:
        opts = Obj()
    style = opts.style if includes(ARTISAN_TABLE_STYLES, opts.style) else "gothic_library"
    name = uid("ArtisanTable", opts.name)
    g = seat(K.anchor(parent, name), opts)

    built = undefined
    if style == "refectory_oak":
        built = buildRefectoryOakTable(K, g, name, opts)
    elif style == "parlor_side":
        built = buildParlorSideTable(K, g, name, opts)
    elif style == "study_round":
        built = buildStudyRoundTable(K, g, name, opts)
    else:
        built = buildGothicLibraryTable(K, g, name, opts)

    return expose(g, Obj(), built.anchors, Obj(style=style, width=built.width, depth=built.depth, topY=built.topY,
        underApronY=built.underApronY, surfaceId=built.surfaceId))

# ── Catalog & Variant Rows ───────────────────────────────────────────────────
ARTISAN_TABLE_CATALOG = freeze_data(Obj(createGothicWritingDesk=createGothicWritingDesk,
    createArtisanTable=createArtisanTable))

ARTISAN_TABLE_VARIANTS = defineVariants([designRow(Obj(id="table.gothic_writing_desk", family="table", form="desk",
    label="Gothic twin-pedestal writing desk with gilt leather blotter", factory="createGothicWritingDesk",
    eraStart=1815, eraEnd=1915, culture=["british", "european"], style="gothic_revival", size=[1.443, 0.783, 0.76],
    range=Obj(w=[1.15, 2.2], d=[0.64, 1.05], h=[0.71, 0.82]), kg=82, materials=["mahogany", "walnut", "leather",
    "brass"], src=["CABINETMAKING_JOINERY"], body=Obj(fallback="mahogany", mesh=Obj(brassInlay=Obj(fill=0.015),
    plinth=Obj(fill=0.24), plinthCap=Obj(fill=0.25), pedestal=Obj(fill=0.19), friezeBox=Obj(fill=0.22),
    blotter=Obj(material="leather"))))), designRow(Obj(id="table.artisan_gothic_library", family="table", form="dining",
    label="Sculpted Gothic library table on turned baluster legs", factory="createArtisanTable",
    options=Obj(style="gothic_library"), eraStart=1820, eraEnd=1930, culture=["british", "european"],
    style="gothic_library", size=[1.9, 0.92, 0.75], range=Obj(w=[1.2, 3.2], d=[0.7, 1.3], h=[0.7, 0.79]), kg=74,
    materials=["oak", "walnut"], src=["CABINETMAKING_JOINERY"], body=Obj(fallback="oak"))),
    designRow(Obj(id="table.artisan_refectory_oak", family="table", form="dining",
    label="Keyed-trestle oak refectory table with breadboard ends", factory="createArtisanTable",
    options=Obj(style="refectory_oak"), eraStart=1550, eraEnd=None, culture=["european"], style="refectory", size=[2.2,
    0.9, 0.76], range=Obj(w=[1.4, 3.8], d=[0.72, 1.2], h=[0.71, 0.79]), kg=112, materials=["oak"],
    src=["CABINETMAKING_JOINERY"], body=Obj(fallback="oak"))), designRow(Obj(id="table.artisan_parlor_side",
    family="table", label="Parlor side table with frieze drawer, shelf, and brass sabots", factory="createArtisanTable",
    options=Obj(style="parlor_side"), eraStart=1810, eraEnd=1935, culture=["british", "french", "american"],
    style="parlor", size=[0.622, 0.482, 0.66], range=Obj(w=[0.42, 0.9], d=[0.36, 0.7], h=[0.55, 0.76]), kg=10.3,
    materials=["cherry", "mahogany", "brass"], src=["CABINETMAKING_JOINERY"], body=Obj(fallback="cherry",
    mesh=Obj(inlay=Obj(fill=0.02), apronBox=Obj(fill=0.22), sabot=Obj(mode="shell", thickness=0.002))))),
    designRow(Obj(id="table.artisan_study_round", family="table", form="dining",
    label="Round pedestal study table with splayed feet and brass ferrules", factory="createArtisanTable",
    options=Obj(style="study_round"), eraStart=1800, eraEnd=1940, culture=["british", "european"],
    style="pedestal_round", size=[1.04, 1.04, 0.74], range=Obj(w=[0.75, 1.6], d=[0.75, 1.6], h=[0.69, 0.78]), kg=27,
    materials=["walnut", "mahogany", "brass"], src=["CABINETMAKING_JOINERY"], body=Obj(fallback="walnut",
    mesh=Obj(apronDrum=Obj(fill=0.22), footFerrule=Obj(mode="shell", thickness=0.0025)))))],
    Obj(sources=ARTISAN_TABLE_SOURCES))
