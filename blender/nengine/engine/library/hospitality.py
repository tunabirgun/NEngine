# SPDX-License-Identifier: MIT
# Translated from src/library/hospitality.js. Do not edit.
"""Hospitality furniture and hand props, in metres. Position each at its supporting plane."""
import math
from ..js import (JsTypeError, Map, Obj, RangeError, fields, fold, irange, is_finite, is_integer, length, merge, nil,
    rem, text, truthy, undefined)
from ..validation.spatial_tags import tagEnclosure, tagFurniture, tagProp, tagSurface
from .common import (expose, gripAnchor, markDynamic, seat, solidBox, uid)
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants, designRow
from ..core.emitter_tags import createEmissiveControl, createEmitterState, tagEmitter

def prop(K, parent, prefix, opts=undefined):
    return seat(K.anchor(parent, uid(prefix, opts.name)), opts)

heights = [0.259, 0.318, 0.236, 0.285, 0.314, 0.210, 0.246]
radii = [0.042, 0.036, 0.049, 0.043, 0.036]
shoulders = [0.59, 0.68, 0.62, 0.51]

def bottleMaterials(K):
    glass = [K.mat(color, 0.36, 0.07, Obj(emissive=color, emissiveIntensity=0.12)) for color in ["#69371C", "#374936",
        "#775125", "#863B25", "#334440", "#926338", "#493129"]]
    labels = [K.mat(color, 0.83) for color in ["#C1A173", "#945548", "#D0B98E", "#A9844D", "#725D41", "#6B7A68"]]
    return Obj(glass=glass, labels=labels)

def createBottle(K, parent, opts=undefined):
    """Select a closed round or square bottle with a nonnegative integer variant."""
    if opts is undefined:
        opts = Obj()
    variant, trim, materials = fields(opts, variant=0, trim=undefined, materials=undefined)
    if trim is undefined:
        trim = K.m.brass
    if materials is undefined:
        materials = bottleMaterials(K)
    if not is_integer(variant) or variant < 0:
        raise RangeError("Invalid bottle variant")
    bottle = prop(K, parent, "Bottle", opts)
    h = heights[rem(variant, len(heights))]
    r = radii[rem(variant, len(radii))]
    shoulder = shoulders[rem(variant, len(shoulders))] * h
    body = materials.glass[rem(variant, length(materials.glass))]
    label = materials.labels[rem(variant, length(materials.labels))]
    square = rem(variant, 5) == 2
    if square:
        K.roundedBox(bottle, body, 0, shoulder / 2, 0, r * 1.84, shoulder, r * 1.63, Obj(radius=0.012))
        K.lathe(bottle, body, [[0, shoulder - 0.013], [r * 0.79, shoulder - 0.01], [0.017, shoulder + 0.025], [0.015,
            h], [0, h]], 0, 0, 0, 14)
        K.box(bottle, label, 0, shoulder * 0.51, r * 0.816, r * 1.50, shoulder * 0.55, 0.002)
    else:
        K.lathe(bottle, body, [[0, 0], [r * 0.88, 0], [r, 0.012], [r, shoulder - 0.016], [r * 0.92, shoulder], [0.018,
            h * 0.802], [0.014, h - 0.014], [0.018, h], [0, h]], 0, 0, 0, 18)
        K.cyl(bottle, label, 0, shoulder * 0.50, 0, r + 0.0009, shoulder * 0.44, 18)
    K.cyl(bottle, trim if truthy(rem(variant, 2)) else materials.labels[1], 0, h - 0.005, 0, 0.018, 0.021, 14)
    if rem(variant, 3) == 1:
        K.cyl(bottle, materials.labels[2], 0, h * 0.855, 0, 0.017, 0.018, 14)
    grip = gripAnchor(K, bottle, text(bottle.name) + ".grip", 0, shoulder * 0.55, 0, "handle_grip")
    mouth = K.anchor(bottle, text(bottle.name) + ".mouth", 0, h, 0)
    tagProp(bottle, merge(Obj(id=bottle.name, shelfRow=opts.shelfRow, held=opts.held), bodySpec(bottle,
        HOSPITALITY_VARIANTS["vessel.spirit_bottle"])))
    tagAnchors(bottle, Obj(grips=Obj(node=grip, y=[0, 1, 0], z=[0, 0, 1], radius=r, length=0.09, hands=1,
        role="support", handPose="handle_grip")))
    return expose(bottle, Obj(), Obj(grip=grip, mouth=mouth), Obj(variant=variant, square=square, height=h + 0.0055))

def createSnackDish(K, parent, opts=undefined):
    """A shallow bowl with a spiralling layer of nuts or olives."""
    if opts is undefined:
        opts = Obj()
    kind, radius, bowl = fields(opts, kind="nuts", radius=0.081, bowl=undefined)
    if bowl is undefined:
        bowl = K.m.clay
    if kind != "nuts" and kind != "olives":
        raise RangeError("Expected nuts or olives")
    if not is_finite(radius) or radius <= 0:
        raise RangeError("Expected a positive dish radius")
    dish = prop(K, parent, "SnackDish", opts)
    scale = radius / 0.081
    food = [K.m.bookOlive] if kind == "olives" else [K.m.walnut, K.m.clay, K.m.oak]
    K.lathe(dish, bowl, [[0, 0], [0.05, 0], [0.081, 0.039], [0.081, 0.052], [0.073, 0.052], [0.045, 0.012], [0, 0.012]],
        0, 0, 0, 22).scale.setScalar(scale)
    dish.children[length(dish.children) - 1].name = text(dish.name) + ".bowl"
    for i in range(13):
        angle = i * 2.4
        distance = 0.015 * math.sqrt(i)
        item = K.egg(dish, food[rem(i, len(food))], scale * distance * math.cos(angle),
            scale * (0.050 - 0.25 * distance), scale * distance * math.sin(angle), 0.016 * scale, 0.011 * scale,
            0.012 * scale)
        item.rotation.y = angle
        item.name = text(dish.name) + ".food"
    tagProp(dish, merge(Obj(id=dish.name, shelfRow=opts.shelfRow), bodySpec(dish,
        HOSPITALITY_VARIANTS["vessel.snack_dish"])))
    return expose(dish, Obj(), Obj(), Obj(radius=radius, kind=kind))

def createBottleShelf(K, parent, opts=undefined):
    """Wall-mounted bottle cabinet. The local origin is centred under the first board.
    Each pitch sets the distance to the next board. Pass snack slots as
    {row, index, kind} and reserve openings with skip({row, index, x, y, z}).
    """
    if opts is undefined:
        opts = Obj()
    columns, pitches, snacks, skip, wood, trim, mirror = fields(opts, columns=21, pitches=[0.50, 0.47, 0.42], snacks=[],
        skip=undefined, wood=undefined, trim=undefined, mirror=undefined)
    if wood is undefined:
        wood = K.m.oak
    if trim is undefined:
        trim = K.m.brass
    if mirror is undefined:
        mirror = K.mat("#665241", 0.30, 0.46)
    board = 0.049
    if not is_integer(columns) or columns < 1:
        raise RangeError("Invalid column count")
    if not isinstance(pitches, list) or not len(pitches) or any(not is_finite(pitch) or pitch < 0.38
            for pitch in pitches):
        raise RangeError("Shelf pitches must allow room for the tallest bottle")
    dishes = Map()
    for item in snacks:
        row, index, kind = item.row, item.index, item.kind
        if not is_integer(row) or row < 0 or row >= len(pitches) or not is_integer(index) or index < 0 or index >= columns or not kind in ("olives",
                "nuts",) or dishes.has(row * columns + index):
            raise RangeError("Invalid snack slot")
        dishes.set(row * columns + index, kind)
    cabinet = prop(K, parent, "BottleShelf", opts)
    width = columns * 0.15 + 0.17
    height = board + fold(pitches, lambda a, b: a + b, 0)
    half = width / 2
    materials = bottleMaterials(K) if nil(opts.materials) else opts.materials
    shelfIds = []
    shelfTops = []
    K.box(cabinet, wood, 0, height / 2, -0.145, width + 0.05, height, 0.145).name = text(cabinet.name) + ".back"
    K.box(cabinet, mirror, 0, height / 2, -0.069, width - 0.05, height - 0.06,
        0.027).name = text(cabinet.name) + ".mirror"
    solids = [solidBox("back", 0, height / 2, -0.1365, width + 0.05, height, 0.162)]
    for side in [-1, 1]:
        x = side * (half - 0.02)
        K.box(cabinet, trim, x, height / 2, 0.025, 0.046, height, 0.08).name = text(cabinet.name) + ".post"
        solids.append(solidBox("post." + text(side), x, height / 2, 0.025, 0.046, height, 0.08))
    bottom = 0
    for row in range(len(pitches) + 1):
        top = bottom + board
        K.box(cabinet, wood, 0, bottom + board / 2, 0, width, board, 0.15).name = text(cabinet.name) + ".board"
        solids.append(solidBox("board." + text(row), 0, bottom + board / 2, 0, width, board, 0.15))
        if row == len(pitches):
            break
        K.box(cabinet, trim, 0, top, 0.079, width - 0.01, 0.015, 0.013).name = text(cabinet.name) + ".lip"
        id = text(cabinet.name) + ".shelf." + text(row)
        tagSurface(cabinet, Obj(id=id, type="shelf", topY=top, rect=Obj(minX=-half + 0.043, maxX=half - 0.043,
            minZ=-0.0555, maxZ=0.075), edges=Obj(minZ="wall_backed", maxZ="bounded", minX="bounded", maxX="bounded")))
        tagEnclosure(cabinet, Obj(id=text(cabinet.name) + ".bay." + text(row), scope="compartment",
            rect=Obj(minX=-half + 0.043, maxX=half - 0.043, minZ=-0.0555, maxZ=0.075), edges=Obj(minZ="solid",
            maxZ="open", minX="solid", maxX="solid"), minY=top, maxY=bottom + pitches[row], surfaceIds=[id]))
        shelfIds.append(id)
        shelfTops.append(top)
        for index in irange(columns):
            variant = row * 13 + index
            x = (index - (columns - 1) / 2) * 0.15 - 0.013 + 0.014 * math.sin(7 * variant)
            z = 0.012 + 0.002 * math.cos(variant * 2.73)
            if not nil(skip) and skip(Obj(row=row, index=index, x=x, y=top, z=z)):
                continue
            slot = Obj(name=id + ".slot." + text(index), x=x, y=top, z=z, shelfRow=id)
            kind = dishes.get(row * columns + index)
            if kind:
                createSnackDish(K, cabinet, merge(slot, kind=kind, radius=0.058))
            else:
                createBottle(K, cabinet, merge(slot, variant=variant, materials=materials, trim=trim))
        bottom += pitches[row]
    tagFurniture(cabinet, merge(Obj(id=cabinet.name, kind="shelf", cabinetry=True, grounded=False, solids=solids),
        bodySpec(cabinet, HOSPITALITY_VARIANTS["storage.bottle_shelf"])))
    return expose(cabinet, Obj(), Obj(), Obj(width=width, height=height, shelfIds=shelfIds, shelfTops=shelfTops,
        columns=columns))

def createTumbler(K, parent, opts=undefined):
    """Low glass with an optional adjustable fill, a rim anchor, and a grip."""
    if opts is undefined:
        opts = Obj()
    glass, drink, level = fields(opts, glass=undefined, drink=undefined, level=0.5)
    if glass is undefined:
        glass = K.mat("#C1A886", 0.18, 0.18, Obj(transparent=True, opacity=0.55, depthWrite=False))
    if drink is undefined:
        drink = K.mat("#9F5728", 0.29, 0.10)
    cup = prop(K, parent, "Tumbler", opts)
    K.lathe(cup, glass, [[0, 0], [0.035, 0], [0.044, 0.084], [0.039, 0.084], [0.031, 0.012], [0, 0.012]], 0, 0, 0, 18)
    liquid = K.cyl(cup, drink, 0, 0.03, 0, 0.027, 0.036, 18, 0.034)
    markDynamic(liquid)
    liquid.name = text(cup.name) + ".liquid"
    cup.userData.liquid = liquid

    def setLevel(value, *_):
        if not is_finite(value):
            raise JsTypeError("Expected a finite fill level")
        fill = max(0, min(1, value))
        liquid.visible = fill > 0
        liquid.scale.y = max(0.001, fill * 2)
        liquid.position.y = 0.012 + 0.036 * fill
        liquid.scale.x = liquid.scale.z = (0.030 + 0.008 * fill) / 0.034

    setLevel(level)
    grip = gripAnchor(K, cup, text(cup.name) + ".grip", 0, 0.042, 0, "cup_cradle")
    rim = K.anchor(cup, text(cup.name) + ".rim", 0, 0.084, 0)
    tagProp(cup, merge(Obj(id=cup.name, held=opts.held), bodySpec(cup, HOSPITALITY_VARIANTS["vessel.tumbler"])))
    tagAnchors(cup, Obj(grips=Obj(node=grip, y=[0, 1, 0], z=[0, 0, 1], radius=0.04, length=0.07, hands=1,
        role="support", handPose="cup_cradle"), vessel=Obj(node=rim, y=[0, 1, 0], z=[0, 0, 1], radius=0.039,
        depth=0.072, capacity=math.pi * 0.072 * 0.0353 ** 2)))
    return expose(cup, Obj(setLevel=setLevel), Obj(grip=grip, rim=rim))

def createAshtray(K, parent, opts=undefined):
    """Ashtray without contents, so small props may be positioned or animated independently."""
    if opts is undefined:
        opts = Obj()
    shape = opts.shape
    if shape is undefined:
        shape = "round"
    if not shape in ("round", "square", "triangle",):
        raise RangeError("Unknown ashtray shape")
    tray = prop(K, parent, "Ashtray", opts)
    material = K.m.bronzeDark if nil(opts.material) else opts.material
    if shape == "round":
        K.lathe(tray, material, [[0, 0], [0.054, 0], [0.061, 0.009], [0.061, 0.023], [0.053, 0.023], [0.042, 0.011], [0,
            0.011]])
    elif shape == "square":
        K.box(tray, material, 0, 0.008, 0, 0.119, 0.016, 0.114)
        for side in [-1, 1]:
            K.box(tray, material, 0.051 * side, 0.019, 0, 0.016, 0.022, 0.111)
            for sign in [-1, 1]:
                K.box(tray, material, 0.033 * sign, 0.019, 0.05 * side, 0.034, 0.022, 0.014)
    else:
        K.lathe(tray, material, [[0, 0], [0.066, 0], [0.068, 0.015], [0.068, 0.025], [0.057, 0.025], [0.055, 0.016], [0,
            0.016]], 0, 0, 0, 3)
    tagProp(tray, merge(Obj(id=tray.name), bodySpec(tray, HOSPITALITY_VARIANTS["smoking.ashtray"])))
    return expose(tray, Obj(), Obj(), Obj(shape=shape))

def createShadedTableLamp(K, parent, opts=undefined):
    """Use the light anchor and descriptor with a scene's lighting rig."""
    if opts is undefined:
        opts = Obj()
    trim, iron, bulb, shade = fields(opts, trim=undefined, iron=undefined, bulb=undefined, shade=undefined)
    if trim is undefined:
        trim = K.m.brass
    if iron is undefined:
        iron = K.m.castIron
    if bulb is undefined:
        bulb = K.m.gasGlow
    if shade is undefined:
        shade = K.mat("#956846", 0.69, 0, Obj(emissive="#EDA353", emissiveIntensity=0.49))
    lamp = prop(K, parent, "ShadedTableLamp", opts)
    K.cyl(lamp, trim, 0, 0.011, 0, 0.047, 0.022, 16)
    K.cyl(lamp, iron, 0, 0.061, 0, 0.012, 0.094, 16)
    cover = K.lathe(lamp, shade, [[0.071, 0], [0.046, 0.080], [0.041, 0.080], [0.066, 0], [0.071, 0]], 0, 0.090, 0, 18)
    K.ring(lamp, trim, 0, 0.091, 0, 0.070, 0.0038)
    globe = K.cyl(lamp, bulb, 0, 0.115, 0, 0.024, 0.039, 12, 0.018)
    light = K.anchor(lamp, text(lamp.name) + ".light", 0, 0.17, 0)
    tagProp(lamp, merge(Obj(id=lamp.name), bodySpec(lamp, HOSPITALITY_VARIANTS["lamp.shaded_table"])))
    look = Obj(color="#FFB775", intensity=1.14, distance=2.45, decay=1.5)
    body = createEmissiveControl(cover, globe)
    filament = createEmissiveControl(globe)
    tagEmitter(lamp, Obj(source="tungsten", anchor=light, lumens=220, look=look, state=createEmitterState(body.dim),
        drive=filament.drive))
    return expose(lamp, Obj(), Obj(light=light), Obj(light=look))

# Variant rows of the hospitality factories. Bottles are weighed full, tumblers empty.
HOSPITALITY_VARIANTS = defineVariants([designRow(Obj(id="vessel.spirit_bottle", family="vessel", form="filled",
    label="Closed spirit bottle", factory="createBottle", eraStart=1880, eraEnd=None, culture=["european", "american"],
    style="back_bar", size=[0.084, 0.084, 0.264], range=Obj(w=[0.07, 0.1], d=[0.07, 0.1], h=[0.2, 0.33]), kg=1.2,
    materials=["sodaGlass", "paper", "brass"], 
# The label cylinders overlap the body, so the bulk density is set below that of glass and liquid.
body=Obj(material=Obj({"": Obj(density=880), "brass": Obj(fill=0.15)}), fallback="cork"))),
    designRow(Obj(id="vessel.snack_dish", family="vessel", form="cup", label="Shallow snack dish", factory="createSnackDish", anchors=[], eraStart=1900, eraEnd=None, culture=["european"], style="plain", size=[0.162,
    0.162, 0.061], range=Obj(w=[0.1, 0.2], d=[0.1, 0.2], h=[0.035,
    0.08]), kg=0.77, materials=["earthenware"], body=Obj(mesh=Obj(food=Obj(density=950)), fallback="earthenware"))),
    designRow(Obj(id="storage.bottle_shelf", family="storage", label="Mirrored back-bar shelf", factory="createBottleShelf", eraStart=1880, eraEnd=None, culture=["american",
    "european"], style="back_bar", size=[3.37, 0.303, 1.439], range=Obj(w=[0.3, 4], d=[0.28, 0.32], h=[0.4,
    2.8]), kg=215, materials=["oak", "sodaGlass", "brass"], body=Obj(mesh=Obj(back=Obj(fill=0.15),
    mirror=Obj(material="sodaGlass", fill=0.18), post=Obj(fill=0.1), lip=Obj(fill=0.3)), fallback="oak"))),
    designRow(Obj(id="vessel.tumbler", family="vessel", form="cup", label="Low glass tumbler", factory="createTumbler", eraStart=1850, eraEnd=None, culture=["european",
    "american"], style="rocks", size=[0.088, 0.088,
    0.084], kg=0.33, materials=["sodaGlass"], body=Obj(mesh=Obj(liquid=Obj(mode="skip")), fallback="sodaGlass"))),
    designRow(Obj(id="smoking.ashtray", family="smoking", form="ashtray", label="Cast bronze ashtray", factory="createAshtray", eraStart=1900, eraEnd=1990, culture=["european",
    "american"], style="plain", size=[0.122, 0.122, 0.023], range=Obj(w=[0.1, 0.14], d=[0.1, 0.14], h=[0.02,
    0.035]), kg=1.45, materials=["bronze"], body=Obj(fallback="bronze"))),
    designRow(Obj(id="lamp.shaded_table", family="lamp", form="table", label="Small shaded table lamp", factory="createShadedTableLamp", eraStart=1910, eraEnd=None, culture=["european",
    "american"], style="cafe", size=[0.148, 0.148, 0.17], kg=1.85, materials=["brass", "castIron", "parchment",
    "sodaGlass"], body=Obj(material=Obj(gasGlow=Obj(mode="shell", material="sodaGlass", thickness=0.001)),
    fallback="parchment")))])
