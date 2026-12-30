# SPDX-License-Identifier: MIT
# Translated from src/library/drinkware.js. Do not edit.
"""Table service. All public dimensions and interaction frames are in metres."""
import math
from ..js import (Obj, RangeError, at, div, entries, fields, freeze_data, from_end, from_entries, get, has_own,
    is_finite, map_with, merge, nil, pairs as js_pairs, reverse, slice_of, take, text, truthy, undefined)
from ..characters.drinking import createFluidVesselVisual
from ..core.math import ease, tau
from ..kinematics.fluid_dynamics import BEVERAGE_PRESETS, vesselInnerRadiusAt, vesselVolumeAtHeight
from ..validation.spatial_tags import tagProp
from .anchors import tagAnchors
from .bodies import bodySpec
from .common import expose, gripAnchor, seat, uid
from .vessels.forms import (finish, glass, patchGeometry, radiiAt, revolveGeometry, smoothProfile, sweepGeometry)

# Workshop dimensions in mm, [radius, height] from the foot upwards.
# The interior is independently turned. A two-point bore gives a true
# frustum even if the outside has a rolled shoulder or a recessed foot.
shapes = Obj(demitasse=Obj(preset="mug", fluid="espresso", glaze="porcelain_white", accent="cobalt", wall=[[19, 0], [20,
    1], [20, 4], [23, 6], [25.5, 10], [27, 27], [28, 45], [28.5, 52]], bore=[[21, 9], [25.5, 52]], ear=[29, 12, 3.1],
    bands=[[11, 15, "cobalt"], [42, 46, "cobalt", 2, 10], [48, 49.2, "gilt"]]), teacup=Obj(preset="mug", fluid="tea",
    glaze="celadon", accent="porcelain_white", wall=[[24, 0], [25, 1], [24, 5], [26, 7], [32, 10], [37, 17], [43, 32],
    [47, 48], [51, 58], [51.6, 61]], bore=[[28, 11], [48.5, 61]], ear=[34, 16, 3.5], reeds=[16, 13, 46, 0.7],
    bands=[[49, 54, "porcelain_white", 1.6, 8], [56, 57.2, "gilt"]]), stoneware=Obj(preset="mug", fluid="coffee",
    glaze="enamel_green", accent="celadon", wall=[[34, 0], [35, 1], [35, 4], [39, 7], [40, 11], [41, 33], [41, 68], [42,
    84], [42, 92], [41.5, 95]], bore=[[35.5, 10], [37.5, 95]], ear=[52, 25, 5.6], reeds=[20, 14, 66, 0.85], bands=[[9,
    13, "slip_white"], [71, 83, "celadon", 3, 10], [87, 88.5, "ochre"]]), teaGlass=Obj(preset="tumbler", fluid="tea",
    tint="#E6ECE5", accent="cobalt", wall=[[23, 0], [24.5, 1.5], [24, 5], [26.5, 10], [28, 22], [26.5, 33], [22, 49],
    [21.5, 57], [24, 73], [29.5, 87], [30, 90]], floor=8, thickness=1.9, grip=[56, 32], reeds=[12, 7, 33, 0.4],
    bands=[[78, 79.2, "gilt"], [83, 85, "cobalt"]]), latte=Obj(preset="tumbler", fluid="latte", tint="#CFDFD9",
    accent="turquoise", wall=[[28, 0], [29.6, 1.6], [30.2, 9], [31.5, 24], [36, 72], [39.5, 111], [40, 116]],
    bore=[[26.8, 11], [37.3, 116]], grip=[59, 74], reeds=[18, 8, 39, 0.55], bands=[[12, 13.4, "turquoise"], [103, 104.2,
    "gilt"]]), pitcher=Obj(preset="pitcher", fluid="water", tint="#A4D3C9", accent="turquoise", wall=[[43, 0], [46, 1],
    [49, 5], [50, 12], [50.3, 35], [48, 92], [45, 151], [44, 183], [44.5, 196], [44, 202]], bore=[[46, 11], [40.5,
    202]], grip=[108, 108], lip=[16, 9], reeds=[16, 14, 78, 1.1], bands=[[81, 83, "turquoise"], [87, 88.5, "gilt"]]),
    waterCarafe=Obj(preset="bottle", fluid="water", tint="#A8D5DC", accent="turquoise", wall=[[38, 0], [41, 1.4], [44,
    6], [45, 13], [45, 51], [43, 89], [37, 128], [31, 162], [29.5, 187], [30, 211], [32, 222], [36, 231], [37, 236]],
    floor=10, thickness=2.8, grip=[168, 78], lip=[10, 7], reeds=[20, 12, 102, 0.8], bands=[[193, 198, "turquoise"],
    [201, 202.4, "gilt"]]), wineCarafe=Obj(preset="bottle", fluid="wine", tint="#D6B997", accent="gilt", wall=[[43, 0],
    [46, 1], [52, 5], [60, 16], [63, 32], [61, 49], [53, 73], [39, 98], [29, 121], [25, 147], [24, 187], [24.5, 221],
    [27, 237], [31, 249], [31.5, 253]], floor=10, thickness=2.6, grip=[178, 76], lip=[7, 6.5], reeds=[12, 8, 78, 0.9],
    bands=[[214, 215.4, "gilt"], [219, 223, "cobalt"], [226, 227.4, "gilt"]]))

def mm(value, *_):
    return value / 1000

def metric(pairs):
    return [[mm(r), mm(y)] for r, y, *_ in pairs]
up = [0, 1, 0]
well = 0.0045

def lipBevel(outside, inside):
    return min(0.001, (outside - inside) * 0.35)

def describe(item, *_):
    id, shape = take(item, 2)
    preset, fluid, wall, bore, ear, grip, lip, tint = shape.preset, shape.fluid, shape.wall, shape.bore, shape.ear, shape.grip, shape.lip, shape.tint
    kind = "carafe" if truthy(lip) else "cup"
    outer = smoothProfile(metric(wall), 0.003)
    rimOuterRadius, yMax = take(from_end(outer, -1), 2)
    inner = metric(bore) if bore else [[radiiAt(outer, mm(shape.floor))[0] - mm(shape.thickness), mm(shape.floor)],
        *[[r - mm(shape.thickness), y] for r, y, *_ in [p for p in outer if p[1] > mm(shape.floor) + 0.0008]]]
    rBottom, yMin = take(inner[0], 2)
    rTop = from_end(inner, -1)[0]
    gripY = mm(ear[0] + ear[1] * math.sin(0.70)) if truthy(ear) else mm(grip[0])
    profile = merge(Obj(rBottom=rBottom, rTop=rTop, yMin=yMin, yMax=yMax, gripY=gripY, rimOuterRadius=rimOuterRadius,
        baseOuterRadius=outer[0][0], inner=freeze_data(map_with(inner, (lambda value, *_: freeze_data(value)))),
        spoutRadius=mm(lip[1]) if truthy(lip) else 0.006), Obj(spoutLocal=freeze_data([lipBevel(rimOuterRadius,
        rTop) - rimOuterRadius - mm(lip[0]), yMax, 0])) if truthy(lip) else lip)
    profile.capacityMl = vesselVolumeAtHeight(profile, yMax) * 1e6
    shape.outer = outer
    return [id, freeze_data(Obj(id=id, kind=kind, preset=preset, fluid=fluid, profile=freeze_data(profile), height=yMax,
        capacityMl=profile.capacityMl, material="sodaGlass" if tint else "stoneware" if id == "stoneware"
        else "porcelain"))]

DRINKWARE = freeze_data(from_entries([describe(v) for v in entries(shapes)]))

def part(K, owner=undefined, suffix=undefined, geometry=undefined, material=undefined, *_):
    mesh = K.solid(K.mesh(owner, geometry, material))
    mesh.name = text(owner.name) + "." + text(suffix)
    if material.transparent:
        mesh.renderOrder = 6  # after the drink, its cap and transmitted tea light
        mesh.userData.nxNoOcclude = True
    return mesh

def shell(K, group, shape, profile, material=undefined, *_):
    outer, reeds, bands, lip = shape.outer, shape.reeds, shape.bands, shape.lip
    yMax, yMin, inner, rimOuterRadius, rTop = profile.yMax, profile.yMin, profile.inner, profile.rimOuterRadius, profile.rTop
    foot = outer[0][0]
    recess = foot - 0.004
    bevel = lipBevel(rimOuterRadius, rTop)
    path = [[0, 0.002], [recess - 0.001, 0.002], [recess, 0.001], [recess, 0], [foot, 0, foot, 1],
        *[p for p in slice_of(outer, 1) if p[1] < yMax - bevel], [rimOuterRadius, yMax - bevel],
        [rimOuterRadius - 0.2 * bevel, yMax - bevel * 0.25], [rimOuterRadius - bevel, yMax], [rTop, yMax]]
    lastOuter = len(path) - 2
    if truthy(lip) and len(inner) == 2:
        for i in range(1, 8 + 1):
            y = yMax - 0.028 * i / 8
            path.append([vesselInnerRadiusAt(profile, y), y])
    path.extend([*reverse(slice_of(inner, 0, -1)), [0, yMin]])

    # Draw the entire lip out into a tongue. The bore stays circular below
    # the pour channel and only the outside receives the moulded ribbing.
    def warp(p, row, theta, *_):
        y = p[1]
        if reeds and row <= lastOuter:
            count, low, high, depth = take(reeds, 4)
            t = div(y - mm(low), mm(high - low))
            if t > 0 and t < 1:
                ridge = mm(depth) * math.sin(math.pi * t) ** 2 * (0.5 + 0.5 * math.cos(count * theta))
                p[0] += ridge * math.sin(theta)
                p[2] += ridge * math.cos(theta)
        if truthy(lip):
            channel = ease(yMax - 0.028, yMax, y) * max(0, -math.sin(theta)) ** 20
            p[0] -= mm(lip[0]) * channel

    part(K, group, "body", revolveGeometry(K, path, Obj(segs=96, warp=warp)), material)
    for item in js_pairs(bands):
        i, part_2 = take(item, 2)
        low, high, key, drop, count = take(part_2, 5)
        if drop is undefined:
            drop = 0
        if count is undefined:
            count = 0
        band = patchGeometry(K, outer, Obj(lower=lambda u, *_, low=low, drop=drop,
            count=count: mm(low - drop * math.cos(tau * count * u)), upper=mm(high), lift=0.00028, sink=0.00036,
            warp=lambda p, _, th, *_rest: warp(p, 0, th)))
        part(K, group, "inlay" + text(i), band, finish(K, key))

def handle(K, group=undefined, shape=undefined, profile=undefined, material=undefined):
    outer, ear, grip, preset = shape.outer, shape.ear, shape.grip, shape.preset
    if truthy(ear):
        y, radius, tube = take([mm(v) for v in ear], 3)
        x = radiiAt(outer, y)[0] + radius + tube - 0.0018
        loop = K.ring(group, finish(K, shape.accent), x, y, 0, radius, tube, 48, 14)
        loop.rotation.x = 0
        loop.name = text(group.name) + ".handle"
        # Two flared roots join the ear to the bowl, following the local wall
        # normal so the collars also sit flush on the steeply flared teacup.
        for side in [-1, 1]:
            h = y + side * radius * math.sqrt(0.5)
            wall = radiiAt(outer, h)[0]
            slope = div(radiiAt(outer, h + tube)[0] - radiiAt(outer, h - tube)[0], 2 * tube)
            root = sweepGeometry(K, [[wall - 0.001, h + slope * 0.001, 0], [wall + 0.001, h - slope * 0.001, 0],
                [x - radius * math.sqrt(0.5), h, 0]], Obj(width=lambda u, *_: tube * (2.75 - 1.25 * u), thick=lambda u,
                *_: tube * (2.2 - 0.8 * u), radial=14))
            part(K, group, "upperRoot" if side > 0 else "lowerRoot", root, material)
        return Obj(x=x + radius * math.cos(0.70), radius=tube, length=radius * 2)
    if preset == "pitcher":
        x = 0.101
        radius_2 = 0.011
        points = [[mm(a), mm(b), 0] for a, b in [[43, 183], [62, 186], [86, 181], [99, 167], [101, 152], [101, 108],
            [101, 64], [99, 48], [87, 34], [67, 30], [49, 33]]]
        bar = sweepGeometry(K, points, Obj(width=lambda u, *_: 2 * radius_2 * (1 + 0.26 * abs(2 * u - 1) ** 6),
            thick=lambda u, *_: 2 * radius_2 * (1 - 0.45 * abs(2 * u - 1) ** 4), radial=16))
        part(K, group, "handle", bar, material)
        return Obj(x=x, radius=radius_2, length=mm(grip[1]))
    return Obj(x=0, radius=radiiAt(outer, profile.gripY)[0], length=mm(grip[1]))

def tag(owner, material, opts):
    tagProp(owner, merge(Obj(id=owner.name, com="measured"), bodySpec(owner, Obj(body=Obj(fallback=material))), opts))

def makeSaucer(K, parent, name, opts, shape, profile):
    saucer = seat(K.dynamic(parent, text(name) + ".saucer"), opts)
    r = profile.rimOuterRadius + 0.029
    seatR = profile.baseOuterRadius + 0.005
    path = [[0, 0.002], [seatR - 0.009, 0.002], [seatR - 0.007, 0], [seatR - 0.003, 0], [seatR, 0.001], [r - 0.015,
        0.006], [r - 0.002, 0.010], [r, 0.012], [r - 0.001, 0.0135], [r - 0.005, 0.0135], [r - 0.016, 0.010],
        [seatR + 0.004, 0.006], [seatR, well], [0, well]]
    part(K, saucer, "dish", revolveGeometry(K, path, Obj(segs=80)), finish(K, "porcelain_white"))
    K.ring(saucer, finish(K, shape.accent), 0, 0.0135, 0, r - 0.004, 0.00065, 80).name = text(name) + ".saucer.edge"
    tag(saucer, "porcelain", Obj(stackTop=Obj(y=well, radius=seatR, kind="nested")))
    return expose(saucer, Obj(), Obj(), Obj(saucerRadius=r, saucerWell=well, saucerHeight=0.01415))

def create(K, parent=undefined, kind=undefined, opts=undefined):
    variant = ("stoneware" if kind == "cup" else "pitcher") if nil(opts.variant) else opts.variant
    row = at(DRINKWARE, variant)
    if get(row, "kind") != kind:
        raise RangeError("Unknown " + text(kind) + " variant \"" + text(variant) + "\"")
    preset, profile, capacityMl = row.preset, row.profile, row.capacityMl
    fluid, volumeMl = fields(opts, fluid=undefined, volumeMl=undefined)
    if fluid is undefined:
        fluid = row.fluid
    if volumeMl is undefined:
        volumeMl = 0.7 * capacityMl
    if not has_own(BEVERAGE_PRESETS, fluid):
        raise RangeError("Unknown beverage \"" + text(fluid) + "\"")
    if not is_finite(volumeMl):
        raise RangeError("volumeMl must be finite")
    shape = shapes[variant]
    name = uid("Cup" if kind == "cup" else "Carafe", opts.name)
    saucer = makeSaucer(K, parent, name, opts, shape, profile) if kind == "cup" and opts.saucer else None
    group = seat(K.dynamic(parent, name), opts)
    if saucer:
        group.position.y += well
    material = glass(K, Obj(tint=shape.tint, body=0.095, name="service."
        + text(variant))) if truthy(shape.tint) else finish(K, shape.glaze)
    shell(K, group, shape, profile, material)
    src = handle(K, group, shape, profile, material)
    x, radius, length = src.x, src.radius, src.length
    handPose = "handle_grip" if x else "cup_cradle"
    grip = gripAnchor(K, group, text(name) + ".grip", x, profile.gripY, 0, handPose)
    rim = K.anchor(group, text(name) + ".rim", 0, profile.yMax, 0)
    spout = profile.spoutLocal and K.anchor(group, text(name) + ".spout", *profile.spoutLocal)
    tag(group, row.material, merge(Obj(held=opts.held), saucer and Obj(stackParentId=saucer.name, stackKind="nested")))
    tagAnchors(group, Obj(grips=Obj(node=grip, y=up, z=[1, 0, 0] if x else [0, 0, 1], radius=radius, length=length,
        hands=1, role="operate" if x else "support", handPose=handPose, gripShape="bar" if x else "cylinder"),
        vessel=Obj(node=rim, y=up, z=[-1, 0, 0] if spout else [0, 0, -1], radius=profile.rTop,
        depth=profile.yMax - profile.yMin, capacity=capacityMl * 1e-6, profile=[[r, y - profile.yMax] for r, y,
        *_ in profile.inner])))
    fluidVisual = createFluidVesselVisual(K, group, Obj(profile=profile, fluid=fluid, volumeMl=volumeMl,
        name=text(name) + ".liquid", segments=64))
    group.userData.liquid = fluidVisual.mesh

    def setVolumeMl(value=undefined, *_):
        if not is_finite(value):
            raise RangeError("volumeMl must be finite")
        state = fluidVisual.setState(Obj(volumeMl=value))
        fluidVisual.initialVolumeMl = state.volumeMl
        return state

    return expose(group, Obj(variant=variant, preset=preset, profile=profile, capacityMl=capacityMl, fluid=fluid,
        fluidVisual=fluidVisual, saucer=saucer, setVolumeMl=setVolumeMl, setState=fluidVisual.setState,
        getState=fluidVisual.getState), merge(Obj(grip=grip, rim=rim), spout and Obj(spout=spout)), Obj(variant=variant,
        rimY=profile.yMax, rimRadius=profile.rimOuterRadius, bodyRadius=max([p[0] for p in shape.outer],
        default=-math.inf), restY=well if saucer else 0))

def createCup(K, parent, opts=undefined):
    """Cup at table height. With saucer:true a separate sibling supports the foot."""
    if opts is undefined:
        opts = Obj()
    return create(K, parent, "cup", opts)

def createCarafe(K, parent, opts=undefined):
    """Carafe with its pouring lip along local -X and any handle along +X."""
    if opts is undefined:
        opts = Obj()
    return create(K, parent, "carafe", opts)

