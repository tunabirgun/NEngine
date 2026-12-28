# SPDX-License-Identifier: MIT
# Translated from src/library/wall_controls.js. Do not edit.
"""NEngine Wall Controls — switches, buttons, bells and a thermostat dial

`createWallControl(K, parent, { variant })` builds a fitting on a wall: its back lies on z = 0,
+Z points into the room and the origin is the middle of the plate, so give it `y` or take
`info.mountY`. What the hand does drives the object, never the clock: `setPressed(m)`,
`setPulled(m)` and `setHandle(rad)` move the working part, and `stateOf(value)` tells which
state that position is in. Thresholds, forces and times are in `info.operation`, whose parts
add `travel`, `actuation`, `snap` (over-centre contact) and `force` [least, most] in newtons.
"""
import math
from ..js import (Obj, RangeError, at as js_at, default, div, fields, freeze_data, has_own, includes, join, keys,
    map_with, merge, nil, sign, take, text, truthy, undefined)
from ..validation.spatial_tags import tagProp
from ..kinematics.leaf_dynamics import OPERATION_SOURCES
from .anchors import tagAnchors
from .bodies import bodySpec
from .common import expose
from .physical import defineVariants, designRow
from .joinery import (brightSteel, circlePath, fuse, moulding, plate)
from .openings import begin, recommendedTimes, restOf

PI = math.pi
DEG = PI / 180
sin = math.sin
cos = math.cos

def clamp(v, lo=undefined, hi=undefined):
    return lo if v < lo else hi if v > hi else v

PRESS = recommendedTimes("press", "pressHold", "pressRelease")

# Turned part standing out from the wall.
def boss(ctx, parent, material, profile, part, x=0, y=0, z=0, segs=32):
    o = ctx.K.lathe(parent, material, profile, x, y, z, segs)
    o.rotation.x = PI / 2
    return ctx.n(o, part)

def screws(ctx, parent, material, spots, z=undefined, r=0.0032, *_):
    K, name = ctx.K, ctx.name
    def fn(item):
        x, y = take(item, 2)
        o = K.cyl(parent, material, x, y, z, r, 0.0012, 12)
        o.rotation.x = PI / 2
        return o
    return fuse(K, parent, [fn(v) for v in spots], f"{text(name)}.screw")

# Tags the fitting and writes its anchors and operating record. Every part lists its frame, the
# setter with an optional slot, travel, actuation point and states along the travel.
def finish(ctx=undefined, opts_2=undefined, *_):
    parts, api, stateOf, info, height = fields(opts_2, parts=undefined, api=undefined, stateOf=undefined, info=Obj(),
        height=undefined)
    g, name, row, opts = ctx.g, ctx.name, ctx.row, ctx.opts
    tagProp(g, merge(Obj(id=name, mounted=True, bottomY=-height / 2, key=bool(opts.key), com="measured"), bodySpec(g,
        row)))
    frames = tagAnchors(g, Obj(handle=[merge(Obj(returnTorque=None, handPose="handle_grip"), p.anchor,
        name=p.id) for p in parts])).handle
    def fn(f):
        r = restOf(g, f)
        for k in keys(r):
            freeze_data(js_at(r, k))
        return r
    rests = [fn(v) for v in frames]
    def fn_2(p, i):
        turnSign = default(p.turnSign, 1)
        return freeze_data(Obj(id=p.id, frame="handle", index=i, set=p.set, slot=default(p.slot, None), handing=None,
            latch=None, handles=freeze_data([freeze_data(merge(Obj(index=i, side="both", lead="right", trail="left",
            sign=turnSign, stand=freeze_data([0.12, 0, 0.42]), toward=freeze_data([0, 0, -1])), rests[i]))]),
            joint=freeze_data(Obj(kind="turn", at=rests[i].pivot, axis=freeze_data([v * turnSign
            for v in rests[i].palm])) if p.anchor.motion == "turn" else Obj(kind="press",
            along=freeze_data([v if p.anchor.motion == "pull" else -v for v in rests[i].palm]))), push=None, edge=None,
            travel=p.travel, actuation=p.actuation, snap=bool(p.snap), stays=bool(p.stays), force=freeze_data(p.force),
            states=freeze_data(map_with(p.states, (lambda value, *_: freeze_data(value)))), times=p.times or PRESS))
    operation = Obj(type="control", parts=map_with(parts, fn_2), sweep=freeze_data([]),
        gaze=freeze_data([freeze_data([0, 0, 0.01])]))
    freeze_data(operation.parts)
    return expose(g, merge(api, stateOf=stateOf), Obj(), merge(Obj(mountY=row.mountY if nil(opts.y) else opts.y,
        variant=row.id, operation=freeze_data(operation)), info))

def twoStates(at, travel, off="off", on="on"):
    return [Obj({"name": off, "from": 0, "to": at}), Obj({"name": on, "from": at, "to": travel})]

# ── Switches ─────────────────────────────────────────────────────────────────
def toggle(ctx=undefined, *_):
    K, m, g, name, n, opts = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n, ctx.opts
    boss(ctx, g, m.mahogany, [[0, 0], [0.046, 0], [0.047, 0.005], [0.044, 0.013], [0.036, 0.017], [0, 0.017]],
        "pattress")
    boss(ctx, g, m.brass, [[0, 0.017], [0.0305, 0.017], [0.031, 0.021], [0.028, 0.0225], [0.0255, 0.031], [0.018,
        0.0385], [0.0085, 0.0405], [0, 0.0405]], "cover")
    # Reeded skirt round the cover.
    reeds = []
    for i in range(36):
        a = PI * i / 18
        reeds.append(K.egg(g, m.brass, 0.0283 * cos(a), 0.0283 * sin(a), 0.0245, 0.0016, 0.0016, 0.005, 6))
    fuse(K, g, reeds, f"{text(name)}.reed")
    down = opts.on != "up"
    lean = 25 * DEG
    node = K.dynamic(g, f"{text(name)}.dolly", 0, 0, 0.034)
    boss(ctx, node, m.brass, [[0, 0], [0.0036, 0], [0.0028, 0.011], [0.0032, 0.015], [0.0052, 0.0195], [0.0054, 0.0225],
        [0.0036, 0.0262], [0, 0.027]], "dolly", 0, 0, 0, 20)
    travel = 2 * lean
    def setHandle(q, *_):
        a = -lean + clamp(q, 0, travel)
        node.rotation.x = a if down else -a
    setHandle(0)
    return finish(ctx, Obj(height=0.094, api=Obj(setHandle=setHandle, setPressed=setHandle), stateOf=lambda q,
        *_: "on" if q >= lean else "off", parts=[Obj(id="dolly", set="setHandle", travel=travel, actuation=lean,
        snap=True, stays=True, force=[3, 8], states=twoStates(lean, travel), anchor=Obj(node=node, at=[0, 0, 0.0215],
        y=[0, 0, 1], z=[1 if down else -1, 0, 0], kind="lever", motion="turn", arm=0.0215, min=0, max=travel,
        radius=0.0053, length=0.012))]))

def rocker(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    skin = K.swatch("ivory", Obj(roughness=0.42))
    n(K.roundedBox(g, skin, 0, 0, 0.0042, 0.086, 0.086, 0.0084, Obj(radius=0.0036)), "plate")
    n(moulding(K, g, m.recess, [[-0.0265, -0.0345], [-0.0265, 0.0345], [0.0265, 0.0345], [0.0265, -0.0345]], [[-0.0002,
        0.007], [0.0012, 0.007], [0.0012, 0.0087], [-0.0002, 0.0087]], Obj(closed=True)), "seam")
    tilt = 4.2 * DEG
    node = K.dynamic(g, f"{text(name)}.rocker", 0, 0, 0.0084)
    # Two faces meeting in a shallow ridge, so the raised half shows which way it lies.
    # Drawn in section, then turned so that X runs up the wall and Y out of it.
    n(plate(K, node, skin, [[-0.0335, -0.003], [-0.0335, 0.0042], [0, 0.0022], [0.0335, 0.0042], [0.0335, -0.003]],
        -0.0255, 0.0255, Obj(bevel=0.0008)), "rocker").quaternion.set(0.5, 0.5, 0.5, 0.5)
    n(K.box(node, m.ember, 0, -0.027, 0.0041, 0.006, 0.0015, 0.0007), "mark")
    arm = 0.024
    travel = 2 * arm * sin(tilt)
    def setPressed(depth, *_):
        node.rotation.x = -tilt + div(2 * tilt * clamp(depth, 0, travel), travel)
    setPressed(0)
    def frame(y, *_):
        return Obj(node=node, at=[0, y, 0.0036], y=[0, sign(y), 0], z=[0, 0, 1], kind="latch", motion="push", arm=arm,
            min=0, max=travel, radius=0.007, length=0.02)
    return finish(ctx, Obj(height=0.086, api=Obj(setPressed=setPressed, setRelease=lambda d=undefined,
        *_: setPressed(travel - d)), stateOf=lambda d, *_: "on" if d >= travel / 2 else "off", parts=[Obj(id="on",
        set="setPressed", travel=travel, actuation=travel / 2, snap=True, stays=True, force=[2, 5],
        states=twoStates(travel / 2, travel), anchor=frame(-arm)), Obj(id="off", set="setRelease", travel=travel,
        actuation=travel / 2, snap=True, stays=True, force=[2, 5], states=twoStates(travel / 2, travel, "on", "off"),
        anchor=frame(arm))]))

# ── Buttons ──────────────────────────────────────────────────────────────────
def plunger(node, z, radius, travel):
    return Obj(node=node, at=[0, 0, z], y=[0, 1, 0], z=[0, 0, 1], kind="knob", motion="push", arm=0, min=0, max=travel,
        radius=radius, length=radius)

def pushButton(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    enamel = K.swatch("charcoal", Obj(roughness=0.46))
    n(K.roundedBox(g, enamel, 0, 0, 0.024, 0.08, 0.112, 0.048, Obj(radius=0.009, segments=4)), "box")
    n(K.cylOn(g, brightSteel(K), 0, 0.055, 0.022, 0.0105, 0.03, 20), "gland")
    boss(ctx, g, brightSteel(K), [[0, 0.047], [0.027, 0.047], [0.027, 0.05], [0.0235, 0.054], [0, 0.054]], "collar")
    screws(ctx, g, brightSteel(K), [[-0.029, 0.045], [0.029, 0.045], [-0.029, -0.045], [0.029, -0.045]], 0.0484)
    travel = 0.006
    node = K.dynamic(g, f"{text(name)}.button", 0, 0, 0)
    boss(ctx, node, K.swatch("accent", Obj(roughness=0.34)), [[0, 0.05], [0.012, 0.05], [0.012, 0.0605], [0.0205,
        0.0625], [0.0212, 0.066], [0.018, 0.0705], [0.01, 0.0735], [0, 0.0742]], "mushroom")
    def setPressed(depth, *_):
        node.position.z = -clamp(depth, 0, travel)
    return finish(ctx, Obj(height=0.112, api=Obj(setPressed=setPressed), stateOf=lambda d,
        *_: "on" if d >= 0.0035 else "off", parts=[Obj(id="button", set="setPressed", travel=travel, actuation=0.0035,
        force=[5, 12], states=twoStates(0.0035, travel), anchor=plunger(node, 0.0742, 0.014, travel))]))

def liftCall(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    n(K.roundedBox(g, brightSteel(K), 0, 0, 0.002, 0.094, 0.236, 0.004, Obj(radius=0.0018)), "plate")
    screws(ctx, g, brightSteel(K), [[-0.037, 0.108], [0.037, 0.108], [-0.037, -0.108], [0.037, -0.108]], 0.0042)
    travel = 0.002
    actuation = 0.0013
    lights = []
    def fn(s):
        y = s * 0.038
        n(moulding(K, g, brightSteel(K, True), circlePath(0, y, 0.0215, 40), [[-0.0022, 0.0035], [-0.0022, 0.0062],
            [0.001, 0.0066], [0.0026, 0.0035]], Obj(closed=True)), "bezel")
        lit = K.mat("#8C4F23", 0.4, 0, Obj(name="lamp", emissive=K.palette.ember, emissiveIntensity=0.02, unique=True))
        node = K.dynamic(g, f"{text(name)}.button.{"up" if s > 0 else "down"}", 0, y, 0)
        n(moulding(K, node, lit, circlePath(0, 0, 0.0165, 40), [[-0.0012, 0.003], [-0.0012, 0.0088], [0.0022, 0.0088],
            [0.0022, 0.003]], Obj(closed=True)), "halo")
        n(plate(K, node, brightSteel(K, True), circlePath(0, 0, 0.0152, 40), 0.003, 0.0092, Obj(bevel=0.0008)), "cap")
        n(plate(K, node, m.recess, [[-0.0062, -s * 0.0042], [0, s * 0.0062], [0.0062, -s * 0.0042]], 0.0091, 0.0097),
            "arrow")
        lights.append(lit)
        return node
    nodes = [fn(v) for v in [1, -1]]
    def setPressed(i, depth=undefined, *_):
        if depth is undefined:
            depth = 0
        if js_at(nodes, i):
            nodes[i].position.z = -clamp(depth, 0, travel)
    def setLit(i, v=undefined, *_):
        if v is undefined:
            v = 1
        if js_at(lights, i):
            lights[i].emissiveIntensity = 0.02 + 0.9 * clamp(v, 0, 1)
    return finish(ctx, Obj(height=0.236, api=Obj(setPressed=setPressed, setLit=setLit), stateOf=lambda d,
        *_: "called" if d >= actuation else "idle", info=Obj(lights=2), parts=[Obj(id=id, set="setPressed", slot=i,
        travel=travel, actuation=actuation, force=[2.5, 5], states=twoStates(actuation, travel, "idle", "called"),
        anchor=plunger(nodes[i], 0.0094, 0.0152, travel)) for i, id in enumerate(["up", "down"])]))

def doorbell(ctx=undefined, *_):
    K, m, g, name = ctx.K, ctx.m, ctx.g, ctx.name
    boss(ctx, g, m.brass, [[0, 0], [0.038, 0], [0.0385, 0.003], [0.035, 0.0062], [0.03, 0.0066], [0.0275, 0.0105],
        [0.0215, 0.0145], [0.0175, 0.0152], [0.0165, 0.0125], [0.0125, 0.0115], [0, 0.0115]], "rosette", 0, 0, 0, 44)
    beads = []
    for i in range(30):
        a = PI * i / 15
        beads.append(K.egg(g, m.brass, 0.0328 * cos(a), 0.0328 * sin(a), 0.0066, 0.0021, 0.0021, 0.0021, 7))
    fuse(K, g, beads, f"{text(name)}.bead")
    travel = 0.004
    node = K.dynamic(g, f"{text(name)}.push", 0, 0, 0)
    boss(ctx, node, m.porcelain, [[0, 0.009], [0.0112, 0.009], [0.0114, 0.0165], [0.0098, 0.0192], [0.005, 0.0205], [0,
        0.0208]], "push", 0, 0, 0, 32)
    def setPressed(depth, *_):
        node.position.z = -clamp(depth, 0, travel)
    return finish(ctx, Obj(height=0.077, api=Obj(setPressed=setPressed), stateOf=lambda d,
        *_: "ringing" if d >= 0.0025 else "silent", parts=[Obj(id="push", set="setPressed", travel=travel,
        actuation=0.0025, force=[2, 6], states=twoStates(0.0025, travel, "silent", "ringing"), anchor=plunger(node,
        0.0208, 0.0112, travel))]))

def bellPull(ctx=undefined, *_):
    K, m, g, name = ctx.K, ctx.m, ctx.g, ctx.name
    boss(ctx, g, m.brass, [[0, 0], [0.05, 0], [0.051, 0.004], [0.046, 0.009], [0.038, 0.01], [0.034, 0.017], [0.022,
        0.0215], [0.0155, 0.022], [0.0135, 0.0205], [0, 0.0205]], "rosette", 0, 0, 0, 44)
    travel = 0.045
    node = K.dynamic(g, f"{text(name)}.pull", 0, 0, 0)
    boss(ctx, node, m.brass, [[0, -0.044], [0.0055, -0.044], [0.0055, 0.034], [0.0095, 0.038], [0.0075, 0.043], [0.0165,
        0.053], [0.0215, 0.063], [0.0205, 0.0715], [0.013, 0.0785], [0, 0.0805]], "knob", 0, 0, 0, 32)
    def setPulled(d=undefined, *_):
        node.position.z = clamp(d, 0, travel)
    return finish(ctx, Obj(height=0.102, api=Obj(setPulled=setPulled, setPressed=setPulled), stateOf=lambda d,
        *_: "ringing" if d >= 0.028 else "silent", parts=[Obj(id="pull", set="setPulled", travel=travel,
        actuation=0.028, force=[10, 22], states=twoStates(0.028, travel, "silent", "ringing"),
        times=recommendedTimes("knobTurn", "pressHold", "pressRelease"), anchor=Obj(node=node, at=[0, 0, 0.064], y=[0,
        1, 0], z=[0, 0, 1], kind="pull", motion="pull", arm=0, min=0, max=travel, radius=0.0215, length=0.03))]))

def thermostat(ctx=undefined, *_):
    K, m, g, name, n = ctx.K, ctx.m, ctx.g, ctx.name, ctx.n
    boss(ctx, g, K.swatch("ivory", Obj(roughness=0.5)), [[0, 0], [0.047, 0], [0.047, 0.004], [0.0445, 0.007], [0,
        0.007]], "base", 0, 0, 0, 48)
    boss(ctx, g, m.brass, [[0, 0.007], [0.034, 0.007], [0.034, 0.024], [0.031, 0.0275], [0, 0.0285]], "face", 0, 0, 0,
        48)
    marks = []
    sweep = 130 * DEG
    for i in range(16 + 1):
        a = PI / 2 + sweep - 2 * sweep * i / 16
        long = i % 4 == 0
        o = K.box(g, m.recess, (0.0268 if long else 0.028) * cos(a), (0.0268 if long else 0.028) * sin(a), 0.0282,
            0.006 if long else 0.0036, 0.0009, 0.0012)
        o.rotation.z = a
        marks.append(o)
    fuse(K, g, marks, f"{text(name)}.scale")
    # Ambient needle stays; the ring carries the set point round.
    n(K.box(g, K.swatch("ember", Obj(roughness=0.5)), 0, 0.011, 0.0289, 0.0016, 0.022, 0.0012), "needle")
    node = K.dynamic(g, f"{text(name)}.dial", 0, 0, 0)
    boss(ctx, node, K.swatch("ivory", Obj(roughness=0.38)), [[0.0345, 0.009], [0.0432, 0.009], [0.044, 0.012], [0.044,
        0.026], [0.0415, 0.031], [0.0365, 0.0325], [0.0345, 0.0305], [0.0345, 0.009]], "ring", 0, 0, 0, 56)
    n(K.box(node, m.recess, 0, 0.0398, 0.0322, 0.0014, 0.0062, 0.0014), "index")
    ribs = []
    for i in range(48):
        a = PI * i / 24
        ribs.append(K.cyl(node, m.recess, 0.0439 * cos(a), 0.0439 * sin(a), 0.019, 0.00065, 0.011, 6))
    for o in ribs:
        o.rotation.x = PI / 2
    fuse(K, node, ribs, f"{text(name)}.grip")
    scale = freeze_data(Obj(low=12, high=28, unit="celsius"))
    def setHandle(q, *_):
        node.rotation.z = -clamp(q, -sweep, sweep)
    # Clockwise raises the set point; the contact closes half a degree above the room at 20.
    actuation = div(0.5, scale.high - scale.low) * 2 * sweep
    return finish(ctx, Obj(height=0.094, api=Obj(setHandle=setHandle, temperatureAt=lambda q=undefined,
        *_: scale.low + (clamp(q, -sweep, sweep) + sweep) / (2 * sweep) * (scale.high - scale.low)), stateOf=lambda q,
        *_: "heating" if q >= actuation else "idle", info=Obj(scale=scale), parts=[Obj(id="dial", set="setHandle",
        travel=sweep, actuation=actuation, stays=True, turnSign=-1, force=[0.5, 2], states=[Obj({"name": "idle",
        "from": -sweep, "to": actuation}), Obj({"name": "heating", "from": actuation, "to": sweep})],
        times=recommendedTimes("knobTurn"), anchor=Obj(node=node, at=[0, 0.0395, 0.024], y=[0, 1, 0], z=[0, 0, 1], x=[1,
        0, 0], kind="knob", motion="turn", arm=0.0395, min=-sweep, max=sweep, radius=0.006, length=0.02))]))

BUILDERS = Obj({"device.toggle_switch": toggle, "device.rocker_switch": rocker, "device.push_button": pushButton,
    "device.lift_call": liftCall, "device.doorbell": doorbell, "device.bell_pull": bellPull,
    "device.thermostat": thermostat})

def createWallControl(K, parent, opts=undefined, *_):
    """Wall fitting of the catalog, by `variant` id (`'device.toggle_switch'` or `'toggle_switch'`).
    Options: `name`, `x`, `y`, `z`, `yaw`; `on: 'up'` for a toggle that is on when raised.
    """
    if opts is undefined:
        opts = Obj()
    id = (opts.variant if includes(opts.variant, ".")
        else f"device.{text(opts.variant)}") if truthy(opts.variant) else "device.toggle_switch"
    build = BUILDERS[id] if has_own(BUILDERS, id) else None
    if not build:
        raise RangeError(f"createWallControl: unknown variant \"{text(opts.variant)}\" (expected one of {join(keys(BUILDERS), ", ")})")
    return build(begin(K, parent, opts, "WallControl", WALL_CONTROL_VARIANTS[id]))

WALL_CONTROL_CATALOG = freeze_data(Obj(createWallControl=createWallControl))

# Citations for the control rows beyond the shared registry.
WALL_CONTROL_SOURCES = freeze_data(merge(OPERATION_SOURCES,
    ADM2024="Approved Document M, volume 2, England (2024 amendments), height of switches and lift controls",
    ADA309="US Access Board (2010), ADA Standards, section 309.4 (at most 22.2 N to work a control)"))

# `mountY` is the usual height of the middle of the fitting above the floor.
WALL_CONTROL_VARIANTS = defineVariants([designRow(Obj(id="device.toggle_switch", family="device",
    label="Brass dolly switch on a pattress", factory="createWallControl", options=Obj(variant="device.toggle_switch"),
    eraStart=1890, eraEnd=1950, culture=["british", "european"], style="edwardian", size=[0.094, 0.059, 0.094],
    kg=0.186, mountY=1.2, anchors=["handle"], materials=["mahogany", "brass"], src=["ADM2024", "DESIGN"],
    body=Obj(mesh=Obj(cover=Obj(fill=0.25))))), designRow(Obj(id="device.rocker_switch", family="device",
    label="Moulded rocker switch", factory="createWallControl", options=Obj(variant="device.rocker_switch"),
    eraStart=1965, eraEnd=None, culture=["international"], style="modern", size=[0.086, 0.015, 0.086], kg=0.0867,
    mountY=1.1, anchors=["handle"], materials=["abs"], src=["ADM2024", "DESIGN"],
    body=Obj(material=Obj({"swatch.ivory": Obj(material="abs")}), fallback="abs"))),
    designRow(Obj(id="device.push_button", family="device", label="Boxed mushroom push button",
    factory="createWallControl", options=Obj(variant="device.push_button"), eraStart=1920, eraEnd=None,
    culture=["international"], style="industrial", size=[0.08, 0.074, 0.141], kg=0.88, mountY=1.1, anchors=["handle"],
    materials=["castIron", "steel", "bakelite"], src=["ADA309", "DESIGN"],
    body=Obj(material=Obj({"swatch.charcoal": Obj(material="castIron", fill=0.22),
    "swatch.accent": Obj(material="bakelite")})))), designRow(Obj(id="device.lift_call", family="device",
    label="Lift call plate with two lit buttons", factory="createWallControl", options=Obj(variant="device.lift_call"),
    eraStart=1950, eraEnd=None, culture=["international"], style="modern", size=[0.094, 0.01, 0.236], kg=0.794,
    mountY=1.1, anchors=["handle"], materials=["stainlessSteel", "steel", "polycarbonate"], src=["APEM", "ADM2024",
    "DESIGN"], body=Obj(material=Obj(lamp=Obj(material="polycarbonate")), fallback="abs"))),
    designRow(Obj(id="device.doorbell", family="device", label="Brass bell push with a porcelain button",
    factory="createWallControl", options=Obj(variant="device.doorbell"), eraStart=1880, eraEnd=1940, culture=["british",
    "american"], style="edwardian", size=[0.077, 0.021, 0.077], kg=0.187, mountY=1.25, anchors=["handle"],
    materials=["brass", "porcelain"], src=["DESIGN"], body=Obj(mesh=Obj(rosette=Obj(fill=0.45))))),
    designRow(Obj(id="device.bell_pull", family="device", label="Mechanical front-door bell pull",
    factory="createWallControl", options=Obj(variant="device.bell_pull"), eraStart=1800, eraEnd=1910,
    culture=["british"], style="victorian", size=[0.102, 0.124, 0.102], kg=0.647, mountY=1.25, anchors=["handle"],
    materials=["brass"], src=["ADA309", "DESIGN"], body=Obj(mesh=Obj(rosette=Obj(fill=0.4), knob=Obj(fill=0.7))))),
    designRow(Obj(id="device.thermostat", family="device", label="Round dial thermostat", factory="createWallControl",
    options=Obj(variant="device.thermostat"), eraStart=1953, eraEnd=None, culture=["american", "international"],
    style="mid_century", size=[0.094, 0.033, 0.094], kg=0.263, mountY=1.4, anchors=["handle"], materials=["abs",
    "brass"], src=["ADA309", "DESIGN"], body=Obj(material=Obj({"swatch.ivory": Obj(material="abs"),
    "swatch.ember": Obj(material="brass")}), mesh=Obj(face=Obj(fill=0.25)), fallback="abs")))],
    Obj(sources=WALL_CONTROL_SOURCES))
