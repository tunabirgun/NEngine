# SPDX-License-Identifier: MIT
# Translated from src/library/courtyard.js. Do not edit.
"""Courtyard architecture. All three pieces sit on Y = 0 and face local +Z."""
import math
from ..js import (Obj, RangeError, div, fields, freeze_data, irange, is_finite, is_integer, map_with, merge, nil, take,
    text, undefined)
from .common import expose, seat, solidSpan, uid
from .anchors import tagAnchors
from .bodies import bodySpec
from .physical import defineVariants, designRow
from ..validation.spatial_tags import tagFurniture
from ..core.pbr import PBR_FINISHES
from .arch.rules import archCurve
from .arch.geometry import (archRing, concat, emit, move, profileX, softBlock, wallPieces)
from .joinery import (barProfile, buttHinges, fieldedPanel, keyhole, loft, moulding, openingPath, plate, rectPath, rose,
    starPath, tubePull)
from .openings import (begin, bothFaces, finishOpening, hang, recommendedTimes, swingSetters)

sides = [-1, 1]
halfPi = math.pi / 2
bevel = Obj(radius=0.005, segments=2)
stone = Obj(travertine=Obj(material="limestone"), verdigris=Obj(material="copper"))
arcadeId = "span.courtyard_arcade"
shopId = "wall.timber_shopfront"
fountainId = "wall.tiled_fountain"

# Original designs. Dates describe compatible settings, not archaeological attributions.
COURTYARD_VARIANTS = defineVariants([designRow(Obj(id=arcadeId, family="span", form="arcade",
    factory="createCourtyardArcade", label="Courtyard arcade with moulded piers", size=[6.16, 1.02, 3.78],
    range=Obj(w=[3.36, 17.36]), kg=11467, eraStart=1480, eraEnd=None, culture=["mediterranean"], style="classical",
    status="original", materials=["limestone", "sandstone"], body=Obj(material=stone, fallback="limestone"))),
    designRow(Obj(id=shopId, family="wall", factory="createTimberShopfront", label="Recessed timber shopfront",
    size=[4.8, 1.24, 3.42], kg=2838, anchors=["hinge", "handle"], eraStart=1870, eraEnd=None,
    culture=["western_european"], style="traditional", status="original", materials=["oak", "walnut", "limestone",
    "brass", "sodaGlass", "earthenware", "copper"], body=Obj(material=merge(stone,
    terracotta=Obj(material="earthenware"), flutedGlass=Obj(material="sodaGlass"), herringboneOak=Obj(material="oak"),
    ink2=Obj(material="brass")), 
# The signboard, header and reveals are hollow timber boxes.
mesh=Obj(fascia=Obj(fill=0.18), header=Obj(fill=0.20), reveal=Obj(fill=0.36)), fallback="oak"))),
    designRow(Obj(id=fountainId, family="wall", factory="createWallFountain", label="Tiled wall fountain",
    size=[1.60, 0.76, 2.62], kg=3094, anchors=["handle"], eraStart=1800, eraEnd=None, culture=["moroccan"],
    style="maghrebi", status="original", materials=["limestone", "marble", "brass", "copper", "earthenware"],
    body=Obj(material=merge(stone,
    zellige=Obj(material="earthenware")), mesh=Obj(stream=Obj(mode="skip")), fallback="limestone")))])

def setting(id):
    src = COURTYARD_VARIANTS[id]
    eraStart, eraEnd, culture, style = src.eraStart, src.eraEnd, src.culture, src.style
    return Obj(eraStart=eraStart, eraEnd=eraEnd, culture=culture, style=style)

def finish(g=undefined, variant=undefined, kind=undefined, solids=undefined, anchors=undefined, info=undefined,
        api=undefined):
    if api is undefined:
        api = Obj()
    tagFurniture(g, merge(Obj(id=g.name, kind=kind, solids=solids, com="measured"), bodySpec(g,
        COURTYARD_VARIANTS[variant])))
    return expose(g, api, anchors, merge(Obj(variant=variant, setting=setting(variant)), info))

def createCourtyardArcade(K, parent, opts=undefined, *_):
    """One to six round arches. Each new bay adds a pier and a clear passage."""
    if opts is undefined:
        opts = Obj()
    bays, material, trim = fields(opts, bays=2, material=undefined, trim=undefined)
    if material is undefined:
        material = K.m.travertine
    if trim is undefined:
        trim = K.m.sandstone
    if not is_integer(bays) or bays < 1 or bays > 6:
        raise RangeError("Arcade bays must be an integer from 1 to 6")
    g = seat(K.anchor(parent, uid("CourtyardArcade", opts.name)), opts)
    pitch = 2.8
    width = pitch * bays + 0.56
    springY = 2.08
    span = 2.34
    ring = 0.20
    rise = span / 2
    radius = rise + ring
    segments = 68
    curve = archCurve("round", span, Obj(segments=segments))
    openings = []
    passages = []
    solids = []
    def block(mat, label, x, w=undefined, lo=undefined, hi=undefined, depth=undefined, chamfer=undefined):
        return emit(K, g, mat, softBlock(x - w / 2, x + w / 2, lo, hi, -depth / 2, depth / 2, chamfer), Obj(name=label))
    for i in irange(0, bays, last=True):
        x = pitch * (i - bays / 2)
        block(material, "footing", x, 0.56, 0, 0.055, 1.02, 0.012)
        block(trim, "plinth", x, 0.56, 0.055, 0.135, 0.60, 0.014)
        block(material, "torusBase", x, 0.505, 0.135, 0.21, 0.54, 0.018)
        for course in range(5):
            y = 0.21 + 0.334 * course
            block(material, "pier", x, 0.46, y, y + 0.334, 0.48, 0.008)
        block(trim, "necking", x, 0.49, 1.88, 1.92, 0.51, 0.009)
        block(material, "capital", x, 0.53, 1.92, 2.014, 0.56, 0.022)
        block(trim, "impost", x, 0.56, 2.014, springY, 0.60, 0.01)
        solids.extend([solidSpan("footing", x - 0.28, x + 0.28, 0, 0.055, -0.51, 0.51), solidSpan("pier", x - 0.28,
            x + 0.28, 0.055, springY, -0.30, 0.30)])
        if i == bays:
            break
        cx = x + pitch / 2
        passages.append(K.anchor(g, "passage" + text(i + 1), cx, 0, 0))
        openings.append(Obj(x=cx, y=0, w=2 * radius, h=radius, profile="round", segments=segments))
        # The core stops at the back of each cut-stone facing, visible through the joints.
        emit(K, g, material, archRing(curve, ring, 0.41, Obj(x=cx, y=springY)), Obj(name="archBed"))
        for side in sides:
            emit(K, g, material, archRing(curve, ring, 0.04, Obj(x=cx, y=springY, z=side * 0.225, count=17,
                joint=0.008)), Obj(name="voussoirs"))
            base = springY + rise
            key = plate(K, g, trim, [[-0.096, base - 0.024], [0.096, base - 0.024], [0.128, base + 0.26], [-0.128,
                base + 0.26]], side * 0.245, side * 0.293, Obj(x=cx, bevel=0.009))
            K.applyAssemblyUVs(key, g).name = "keystone"
        # Bound the haunches by short steps without closing the route below.
        for step in range(8):
            dy = rise * step / 8
            half = math.sqrt(rise * rise - dy * dy) - 0.002
            for s in sides:
                solids.append(solidSpan("haunch", cx + s * half, cx + s * pitch / 2, springY + dy,
                    springY + dy + rise / 8, -0.245, 0.245))
    head = wallPieces(Obj(width=width - 0.12, height=3.54 - springY, thickness=0.40, openings=openings))
    for piece in head:
        emit(K, g, material, move(piece, 0, springY, 0.20), Obj(name="spandrel"))
    block(trim, "stringCourse", 0, width - 0.063, 3.54, 3.60, 0.48, 0.012)
    block(material, "frieze", 0, width - 0.095, 3.60, 3.685, 0.44, 0.006)
    block(material, "cornice", 0, width, 3.685, 3.78, 0.60, 0.022)
    dentils = []
    i = -10 * bays
    while i <= 10 * bays:
        for s in sides:
            x = i * 0.14
            dentils.append(softBlock(x - 0.036, x + 0.036, 3.61, 3.685, s * 0.25 - 0.03, s * 0.25 + 0.03, 0.004))
        i += 1
    emit(K, g, trim, concat(*dentils), Obj(name="dentils"))
    solids.append(solidSpan("head", -width / 2, width / 2, springY + rise - 0.024, 3.78, -0.30, 0.30))
    g.userData.arch = [Obj(kind="arch", profile="round", span=span, rise=rise, points=curve.points,
        opts=Obj(segments=segments))]
    return finish(g, arcadeId, "arcade", solids, Obj(passages=passages), Obj(bays=bays, pitch=pitch, span=span,
        springY=springY, crownY=springY + rise, width=width, depth=1.02, height=3.78))

# The reeds of a pane run vertically, even on narrow transom lights. Keep
# the timber's grain along each rail and map the glass in the assembly frame.
def glazing(K, parent, material, frame, cx, cy, z, width, height, columns, rows):
    pane = K.box(parent, material, cx, cy, z, width, height, 0.008)
    pane.userData.nxNoOcclude = True
    K.applyAssemblyUVs(pane, parent).name = "reededPane"
    step = div(width, columns)
    dy = div(height, rows)
    for i in irange(1, columns):
        x = cx + step * (i - columns / 2)
        K.roundedBox(parent, frame, x, cy, z + 0.02, 0.032, height, 0.032, bevel).name = "mullion"
    for i in irange(1, rows):
        for k in irange(columns):
            x = cx + (k - (columns - 1) / 2) * step + (-0.008 if k == 0 else 0.008 if k == columns - 1 else 0)
            y = cy + (i - rows / 2) * dy
            K.roundedBox(parent, frame, x, y, z + 0.018, step - 0.016 * (1 + (k > 0 and k < columns - 1)), 0.026, 0.028,
                bevel).name = "glazingBar"

def canopy(K, g, *_):
    roof = K.anchor(g, "canopy", 0, 3.178, 0.265)
    roof.rotation.x = 0.36
    K.box(roof, K.m.oak, 0, -0.022, 0, 4.72, 0.044, 0.826).name = "soffit"
    # True pan joints need a plain fired body rather than a second set of painted seams.
    src = PBR_FINISHES.terracotta
    color, roughness = src.color, src.roughness
    clay = K.mat(color, roughness, 0, Obj(name="terracotta"))
    arc = archCurve("round", 0.078, Obj(segments=10))
    for j in range(3):
        z = (j - 1) * 0.27
        y = 0.018 * (2 - j)
        bed = K.box(roof, clay, 0, y + 0.009, z, 4.8, 0.018, 0.282)
        K.applyAssemblyUVs(bed, roof).name = "eaveCourse"
        caps = []
        for i in range(-12, 12 + 1):
            caps.append(archRing(arc, 0.01, 0.282, Obj(x=i * 0.195, y=y + 0.018, z=z)))
        emit(K, roof, clay, concat(*caps), Obj(name="ridgeTiles"))
    emit(K, g, K.m.verdigris, profileX([[0.61, 3.026], [0.61, 2.978], [0.624, 2.961], [0.681, 2.961], [0.7, 2.978],
        [0.7, 3.036], [0.692, 3.036], [0.692, 2.981], [0.677, 2.969], [0.628, 2.969], [0.618, 2.981], [0.618, 3.026]],
        4.8), Obj(name="gutter"))
    K.box(g, K.m.verdigris, 0, 3.381, -0.131, 4.8, 0.078, 0.027).name = "flashing"
    for s in sides:
        x = s * 2.285
        emit(K, g, K.m.walnut, profileX([[0.13, 2.669], [0.13, 3.182], [0.61, 3.001], [0.61, 2.97], [0.438, 2.97],
            [0.363, 2.951], [0.29, 2.916], [0.215, 2.839], [0.175, 2.752], [0.17, 2.669]], 0.118, x),
            Obj(name="eaveBracket"))

def createTimberShopfront(K, parent, opts=undefined, *_):
    """A panelled, glazed frontage with a recessed outward-opening leaf. Angles in radians."""
    if opts is undefined:
        opts = Obj()
    ctx = begin(K, parent, opts, "TimberShopfront", COURTYARD_VARIANTS[shopId])
    g, m, name = ctx.g, ctx.m, ctx.name
    wood = m.walnut if nil(opts.wood) else opts.wood
    glass = m.flutedGlass if nil(opts.glass) else opts.glass
    solids = []
    for s in sides:
        x = s * 1.42
        # The stallriser and sill carry the display lights. An inner lining gives the
        # glass depth and leaves the central doorway open through the whole wall.
        K.boxOn(g, m.travertine, s * 1.50, 0, -0.183, 1.8, 0.15, 0.714).name = "plinth"
        K.boxOn(g, m.oak, x, 0.15, -0.512, 1.48, 2.48, 0.056).name = "lining"
        K.boxOn(g, wood, x, 0.15, 0.017, 1.48, 0.406, 0.075).name = "stallriser"
        for hand in sides:
            fieldedPanel(K, g, m.oak, x + hand * 0.365, 0.35, 0.058, 0.666, 0.315).name = "raisedPanel"
        K.roundedBox(g, wood, x, 0.593, 0.08, 1.48, 0.074, 0.188, bevel).name = "sill"
        K.box(g, m.brass, x, 0.59, 0.176, 1.44, 0.006, 0.004).name = "sillInlay"
        glazing(K, g, glass, wood, x, 1.39, 0.054, 1.48, 1.52, 4, 2)
        K.roundedBox(g, wood, x, 2.19, 0.051, 1.48, 0.08, 0.105, bevel).name = "transom"
        glazing(K, g, glass, wood, x, 2.43, 0.054, 1.48, 0.40, 8, 1)
        for px, w_2 in [[0.64, 0.08], [2.28, 0.24]]:
            K.boxOn(g, wood, s * px, 0.15, -0.20, w_2, 2.48, 0.68).name = "reveal"
            fieldedPanel(K, g, m.oak, s * px, 1.398, 0.148, w_2 * 0.68, 2.22, Obj(slope=0.012)).name = "pilaster"
            K.roundedBox(g, wood, s * px, 2.575, 0.14, w_2, 0.11, 0.074, bevel).name = "capital"
        K.box(g, wood, s * 0.552, 1.085, -0.46, 0.096, 2.17, 0.16).name = "jamb"
        solids.extend([solidSpan("display", s * 0.6, s * 2.4, 0, 2.63, -0.54, 0.18), solidSpan("jamb", s * 0.504,
            s * 0.6, 0, 2.17, -0.54, -0.38)])
    K.boxOn(g, m.herringboneOak, 0, 0, -0.18, 1.2, 0.025, 0.72).name = "threshold"
    K.box(g, wood, 0, 2.20, -0.46, 1.2, 0.06, 0.16).name = "lintel"
    glazing(K, g, glass, wood, 0, 2.43, -0.45, 1.20, 0.40, 5, 1)
    K.box(g, wood, 0, 2.815, -0.205, 4.8, 0.37, 0.67).name = "fascia"
    emit(K, g, wood, profileX([[-0.54, 3], [-0.54, 3.333], [-0.117, 3.333], [-0.117, 3.275], [-0.064, 3.254], [-0.064,
        3]], 4.8), Obj(name="header"))
    K.box(g, m.verdigris, 0, 2.812, 0.137, 4.338, 0.27, 0.014).name = "signboard"
    moulding(K, g, m.brass, rectPath(-2.115, 2.115, 2.709, 2.915), barProfile(0, 0.009, 0.144, 0.150),
        Obj(closed=True)).name = "signFillet"
    for x in [-1.97, 0, 1.97]:
        plate(K, g, m.brass, starPath(x, 2.812, 0.075, 0.042, 8), 0.144, 0.152, Obj(bevel=0.002)).name = "rosette"
    canopy(K, g)
    solids.extend([solidSpan("head", -0.60, 0.60, 2.17, 2.63, -0.54, -0.38), solidSpan("canopy", -2.40, 2.40, 2.63,
        3.42, -0.54, 0.70)])

    w = 0.99
    h = 2.12
    t = 0.048
    leaf = hang(ctx, "leaf", Obj(x=-w / 2, z=-0.399, w=w, h=h, t=t, y0=0.036, max=halfPi))
    b = leaf.b
    for s in sides:
        K.boxOn(b, wood, s * 0.44, 0, 0, 0.11, h, t).name = "stile"
    for y, dy in [[0, 0.154], [0.54, 0.105], [2.018, 0.102]]:
        K.boxOn(b, wood, 0, y, 0, 0.77, dy, t).name = "rail"
    fieldedPanel(K, b, m.oak, 0, 0.347, 0, 0.77, 0.386).name = "kickPanel"
    glazing(K, b, glass, wood, 0, 1.3315, -0.004, 0.77, 1.373, 3, 3)
    buttHinges(K, leaf.node, m.brass, name, [0.20, 1.01, 1.92], Obj(z=0.006))
    bothFaces(leaf, lambda face, z: tubePull(K, b, m.brass, name, Obj(x=0.44, y=1.025, z=z, face=face, length=0.38,
        r=0.014, reach=0.061)), Obj(motion="fixed"))
    keyhole(K, b, m.brass, m.ink2, name, Obj(x=0.44, y=0.76, z=0.024, face=1))
    return finishOpening(ctx, Obj(type="hinged", api=swingSetters([leaf]), leaves=[leaf], solids=solids,
        times=recommendedTimes("swingOpen", "pullOpen", "passThrough", "closeBrisk", "closeTrailing", "pushEntry",
        "pullExit"), gaze=[[0.44, 1.06, -0.338], [0, 1.62, -0.399]], anchors=Obj(leaf=leaf.node, sign=K.anchor(g,
        "sign", 0, 2.812, 0.152)), info=Obj(setting=setting(shopId), width=4.8, depth=1.24, height=3.42, leafWidth=w,
        leafHeight=h, thickness=t, clearWidth=1.008, maxAngle=halfPi)))

# Carry a D-shaped section through the foot, rolled rim and the inside of
# the trough, ending on the inner floor so the mouth stays open.
def basin(K, g=undefined):
    def fn(item, i):
        y, w, d = take(item, 3)
        back = 0.19 if i < 10 else 0.222
        points = [[-w, back]]
        for j in range(40 + 1):
            a = math.pi * j / 40
            points.append([-w * math.cos(a), 0.243 + d * math.sin(a)])
        points.append([w, back])
        return Obj(y=y, points=points)
    levels = map_with([[0.34, 0.23, 0.21], [0.37, 0.27, 0.25], [0.405, 0.28, 0.265], [0.46, 0.383, 0.362], [0.541,
        0.477, 0.435], [0.630, 0.535, 0.489], [0.66, 0.54, 0.498], [0.679, 0.566, 0.517], [0.710, 0.566, 0.517], [0.731,
        0.554, 0.505], [0.731, 0.493, 0.452], [0.709, 0.478, 0.44], [0.65, 0.465, 0.428], [0.58, 0.421, 0.39], [0.504,
        0.316, 0.28], [0.479, 0.227, 0.208]], fn)
    loft(K, g, K.m.marble, levels, Obj(round=True)).name = "trough"
    K.cylOn(g, K.m.verdigris, 0, 0.479, 0.414, 0.044, 0.005, 32).name = "drain"
    for i in range(-2, 2 + 1):
        K.box(g, K.m.bronzeDark, i * 0.012, 0.4845, 0.414, 0.005, 0.001, 0.062 - abs(i) * 0.009).name = "drainSlot"

def createWallFountain(K, parent, opts=undefined, *_):
    """Tiled niche with an operable quarter-turn tap. setFlow takes a fraction from 0 to 1."""
    if opts is undefined:
        opts = Obj()
    tile, material = fields(opts, tile=undefined, material=undefined)
    if tile is undefined:
        tile = K.m.zellige
    if material is undefined:
        material = K.m.travertine
    g = seat(K.anchor(parent, uid("WallFountain", opts.name)), opts)
    m = K.m
    niche = openingPath(0.96, 1.509, "pointed", Obj(y0=0.731, segs=48, rise=0.659))
    K.boxOn(g, material, 0, 0.066, 0.035, 1.5, 2.414, 0.07).name = "back"
    frame = plate(K, g, material, rectPath(-0.75, 0.75, 0.066, 2.48), 0.07, 0.19, Obj(holes=[niche]))
    K.applyAssemblyUVs(frame, g).name = "wall"
    panel = plate(K, g, tile, niche, 0.07, 0.09)
    K.applyAssemblyUVs(panel, g, 1, Obj(offset=[0.05, -0.01, 0])).name = "tiledRecess"
    moulding(K, g, m.marble, niche, [[0, 0.19], [0.087, 0.19], [0.087, 0.211], [0.063, 0.229], [0.029, 0.229], [0.016,
        0.241], [0, 0.241]], Obj(block=True)).name = "nicheMoulding"
    moulding(K, g, m.brass, niche, barProfile(0.037, 0.009, 0.229, 0.233)).name = "giltLine"
    for side in sides:
        x = 0.654 * side
        K.lathe(g, m.marble, [[0, 0.34], [0.07, 0.34], [0.07, 0.43], [0.058, 0.44], [0.058, 0.46], [0.042, 0.49],
            [0.039, 1.937], [0.047, 1.97], [0.06, 1.99], [0.07, 2.06], [0.07, 2.115], [0, 2.115]], x, 0, 0.26,
            36).name = "colonnette"
        K.roundedBox(g, material, x, 2.143, 0.255, 0.17, 0.056, 0.14, bevel).name = "abacus"
        for y, r in [[0.45, 0.058], [1.989, 0.061]]:
            K.ring(g, m.brass, x, y, 0.26, r, 0.005, 32)
        plate(K, g, m.verdigris, starPath(x * 0.80, 2.227, 0.132, 0.083, 8), 0.19, 0.211,
            Obj(bevel=0.004)).name = "star"
        rose(K, g, m.brass, 1, x * 0.80, 2.227, 0.211, 0.044).name = "boss"
    K.roundedBox(g, material, 0, 2.512, 0.147, 1.55, 0.064, 0.294, bevel).name = "corona"
    K.roundedBox(g, m.verdigris, 0, 2.582, 0.17, 1.6, 0.076, 0.34, bevel).name = "coping"
    # A full foundation below the trough counterbalances the tall rear wall.
    K.boxOn(g, material, 0, 0, 0.38, 1.5, 0.066, 0.76).name = "plinth"
    K.roundedBox(g, material, 0, 0.171, 0.46, 1.42, 0.210, 0.54, bevel).name = "pedestal"
    K.roundedBox(g, m.marble, 0, 0.308, 0.475, 1.5, 0.064, 0.57, bevel).name = "ledge"
    basin(K, g)

    plate(K, g, m.verdigris, starPath(0, 1.18, 0.233, 0.172, 12), 0.09, 0.106, Obj(bevel=0.004)).name = "tapPlate"
    rose(K, g, m.brass, 1, 0, 1.18, 0.106, 0.11, 0.025).name = "escutcheon"
    K.ring(g, m.copper, 0, 1.18, 0.134, 0.084, 0.007, 44).rotation.x = 0
    K.pipe(g, m.copper, [[0, 1.18, 0.131], [0, 1.18, 0.244], [0, 1.18, 0.352], [0, 1.166, 0.396], [0, 1.13, 0.414], [0,
        1.08, 0.414]], 0.024, 20, False, 32).name = "spout"
    K.cylOn(g, m.brass, 0, 1.064, 0.414, 0.029, 0.036, 28).name = "nozzle"
    K.lathe(g, m.brass, [[0, 1.145], [0.027, 1.145], [0.039, 1.169], [0.039, 1.194], [0.025, 1.219], [0.025, 1.232],
        [0.012, 1.232], [0.012, 1.27], [0, 1.27]], 0, 0, 0.282, 28).name = "valve"
    wheel = K.dynamic(g, "tapWheel", 0, 1.272, 0.282)
    K.ring(wheel, m.verdigris, 0, 0, 0, 0.073, 0.008, 32, 12)
    K.cyl(wheel, m.brass, 0, 0, 0, 0.018, 0.026, 8)
    for i in range(3):
        a = 2 * math.pi * i / 3
        K.rod(wheel, m.brass, [0, 0, 0], [0.073 * math.cos(a), 0, 0.073 * math.sin(a)], 0.006)
    outlet = K.anchor(g, "outlet", 0, 1.064, 0.414)
    jet = K.dynamic(outlet, "water")
    water = K.cylOn(jet, m.clearGlass, 0, -0.579, 0, 0.007, 0.579, 16, 0.013)
    water.name = "stream"
    water.userData.nxNoCollide = True
    def setFlow(fraction, *_):
        if not is_finite(fraction) or fraction < 0 or fraction > 1:
            raise RangeError("Flow must be in [0,1]")
        wheel.rotation.y = fraction * halfPi
        jet.visible = fraction > 0
        jet.scale.x = jet.scale.z = math.sqrt(fraction) if fraction else 1
    setFlow(0)
    tagAnchors(g, Obj(handle=Obj(node=wheel, name="tap", at=[0, 0, 0], y=[0, 0, 1], z=[0, 1, 0], kind="knob",
        motion="turn", arm=0, min=0, max=halfPi, radius=0.081, length=0.016)))
    solids = [solidSpan("wall", -0.75, 0.75, 0, 2.48, 0, 0.19), solidSpan("coping", -0.8, 0.8, 2.48, 2.62, 0, 0.34),
        solidSpan("bowl", -0.566, 0.566, 0.34, 0.731, 0.19, 0.76), solidSpan("plinth", -0.75, 0.75, 0, 0.34, 0.19,
        0.76), solidSpan("tap", -0.082, 0.082, 1.064, 1.285, 0.19, 0.445), *[solidSpan("column", s * 0.569, s * 0.739,
        0, 2.171, 0.19, 0.330) for s in sides]]
    return finish(g, fountainId, "fountain", solids, Obj(outlet=outlet, wheel=wheel), Obj(width=1.60, depth=0.76,
        height=2.62, rimY=0.731, outletY=1.064), Obj(setFlow=setFlow))

COURTYARD_CATALOG = freeze_data(Obj(createCourtyardArcade=createCourtyardArcade,
    createTimberShopfront=createTimberShopfront, createWallFountain=createWallFountain))
