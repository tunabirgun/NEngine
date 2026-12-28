# SPDX-License-Identifier: MIT
# Translated from src/library/streetscape/patches.js. Do not edit.
"""NEngine Patched Surfaces

A repair is an event with a cause. `planPatch(surface, event)` decides what a mason would have done
and returns outline, edge, height step, colour and wear; `applyPatches` paints one or several
generations of repair over each other, oldest first. Lengths in metres, ages in years.
"""
import math
from ...js import (Obj, RangeError, call, concat, default, div, fields, fill as js_fill, freeze_data, get, has_own,
    join, keys, merge, nil, omit, power, rem, take, text, truthy, undefined)
from .raster import (clamp01, mix, step, noise, fbm, cells, stream, hex)
from .surfaces import surfaceMaterial as material

# Largest change in level that needs no ramp, m: 1/2 inch, ADA Standards (2010) 303.3; above 1/4 inch its edge must be bevelled.
LEVEL_CHANGE_MAX = 0.0127

# shape: outline of the hole. edge: how it ends. h: height step when fresh -> after 20 years (positive stands proud).
causes = Obj(
# streets and pavements
pipeTrench=Obj(why="a water, gas or sewer pipe was dug up and the slot refilled", shape="band", edge="cut", w=0.45,
    h=[0.008, -0.012], material="asphalt"), cableSlot=Obj(why="a narrow slot for a cable", shape="band", edge="cut",
    w=0.18, h=[0.004, -0.006],
    material="concrete"), manhole=Obj(why="the cover was raised to the new road level and boxed in", shape="rect",
    edge="formed", w=1.0, l=1.0, h=[0.006, 0.004],
    material="concrete"), reset=Obj(why="setts sank, were lifted and laid again as far as the money went",
    shape="lobed", edge="unit", w=1.4, l=1.1, h=[0.004, -0.006],
    material="cubes"), pothole=Obj(why="loose setts were lost and the hole was filled from a barrow", shape="dab",
    edge="smear", w=0.7, l=0.5, h=[0.014, 0.004],
    material="asphalt"), overlay=Obj(why="the old patch sank, so a second one was thrown on top", shape="dab",
    edge="smear", w=0.8, l=0.5, h=[0.012, 0.006],
    material="asphalt"), root=Obj(why="a root lifted the paving; it was cut out and cemented", shape="lobed",
    edge="smear", w=0.8, l=0.7, h=[0.02, 0.03], material="concrete"), pole=Obj(why="a pole was set or moved",
    shape="round", edge="smear", w=0.5, l=0.5, h=[0.01, 0.008],
    material="concrete"), gully=Obj(why="a drain was set and the paving cut and made up round it", shape="rect",
    edge="cut", w=0.62, l=0.62, h=[0, -0.003],
    material="cubes"), brokenEdge=Obj(why="a lorry mounted the kerb and broke the edge", shape="lobed", edge="unit",
    w=1.1, l=0.8, h=[0.004, -0.004], material="cubes"), doorway=Obj(why="the paving was made up to a new threshold",
    shape="rect", edge="smear", w=1.0, l=0.35, h=[0.01, 0.008], material="concrete"), 
# walls
closedOpening=Obj(why="the window or door was no longer wanted", shape="arched", edge="formed", w=0.8, l=1.3, h=[-0.01,
    -0.01], material="hollowBlock"), pipeCollar=Obj(why="a new pipe was put through and the hole stopped with cement",
    shape="round", edge="smear", w=0.32, l=0.36, h=[0.012, 0.012],
    material="cement"), chase=Obj(why="a pipe or cable was let into the wall", shape="band", edge="smear", w=0.13,
    h=[0.006, 0.006], material="cement"), damp=Obj(why="the foot of the wall rotted and was rendered in cement",
    shape="foot", edge="smear", w=2, l=0.7, h=[0.012, 0.012],
    material="cement"), fallen=Obj(why="render let go of the brick and nobody has mended it", shape="lobed",
    edge="broken", w=0.9, l=0.7, h=[-0.018, -0.018],
    material="thinBrick"), replaster=Obj(why="a fallen piece was rendered again, close to the colour", shape="dab",
    edge="smear", w=0.9, l=0.7, h=[0.006, 0.006],
    material="render"), corner=Obj(why="the corner was struck by a lorry or cracked and was rebuilt", shape="toothed",
    edge="unit", w=0.6, l=1.6, h=[0, 0], material="redBrick"))
PATCH_CAUSES = freeze_data(keys(causes))

def registerCause(key, spec):
    """Adds a cause: `{ why, shape, edge, w, l, h: [new, after 20 years], material }`."""
    if has_own(causes, key):
        raise RangeError(f"registerCause: \"{text(key)}\" exists already")
    if not isinstance(get(spec, "why"), str) or not spec.shape in ("band", "rect", "lobed", "dab", "round", "arched",
            "foot", "toothed",) or not has_own(EDGE, spec.edge) or not isinstance(spec.h, list):
        raise RangeError(f"registerCause: \"{text(key)}\" needs why, shape, edge and h")
    causes[key] = spec
    return key

EDGE = freeze_data(Obj(cut=0.006, formed=0.01, unit=0.016, smear=0.05, broken=0.03))

def planPatch(surface, event):
    """surface: { kind, w, h, seed, options } - the sheet being mended, origin top left, v down.
    event: { cause, age, material, at: [u, v] (centre), size: [w, l], turn (radians), options, seed, wear }.
    With `stones: true` the hole is closed in stone by `createPaving()`: nothing is smeared or poured, so its edge is cut or
    follows whole stones (`surface.cell`), and the result has no fill of its own.
    Returns { cause, why, material, age, at, size, turn, edge: { kind, width }, heightStep, colour, wear, walkable, inside(u, v), at_(u, v) }.
    """
    C = causes[event.cause] if has_own(causes, event.cause) else None
    if not C:
        raise RangeError(f"planPatch: unknown cause \"{text(event.cause)}\" (expected {join(keys(causes), ", ")})")
    seed = default(surface.seed, 1) * 31 + 7 if nil(event.seed) else event.seed
    r = stream(seed)
    age = default(event.age, 10)
    old = clamp01(age / 20)
    laid = event.stones is True
    kind = "stones" if laid else C.material if nil(event.material) else event.material
    fill = None if laid else material(kind, merge(Obj(seed=seed + 3, years=age), event.options))
    w, l = take([C.w * r.range(0.85, 1.2), (math.hypot(surface.w, surface.h) * 1.1 if nil(C.l) else C.l) * r.range(0.85,
        1.2)] if nil(event.size) else event.size, 2)
    cu, cv = take([surface.w * r.range(0.3, 0.7), surface.h * r.range(0.3, 0.7)] if nil(event.at) else event.at, 2)
    turn = (r.range(-0.06, 0.06) if C.shape == "rect" else 0) if nil(event.turn) else event.turn
    cos = math.cos(turn)
    sin = math.sin(turn)
    edge = (("cut" if C.edge == "cut" or C.edge == "formed" else "unit") if laid
        else C.edge) if nil(event.edge) else event.edge
    lobes = [r.range(-0.17, 0.17) for _ in range(4)]
    wear = clamp01(0.15 + 0.75 * old) if nil(event.wear) else event.wear
    sides = [Obj(a=(i + r.range(-0.24, 0.24)) * (math.pi / 3) + (0 if truthy(rem(i, 3)) else 0), d=r.range(0.42, 0.56),
        bow=r.range(-0.05, 0.1)) for i in range(6)]
    ragged = Obj(cut=0.008, formed=0.006, unit=0, smear=0.045 if kind == "asphalt" else 0.014, broken=0.07)[edge]
    def raw(u, v=undefined, *_):
        # signed distance to the outline, positive inside
        x = (u - cu) * cos + (v - cv) * sin
        y = (v - cv) * cos - (u - cu) * sin
        if C.shape == "band":
            return w / 2 - abs(x + default(event.bend, 0.02) * math.sin(y * 1.7 + seed))
        if C.shape == "rect":
            return min(w / 2 - abs(x), l / 2 - abs(y))
        if C.shape == "arched":
            rise = default(event.rise, 0.12)
            top = -l / 2 + rise * min(1, div(2 * x, w) ** 2)
            return min(w / 2 - abs(x), l / 2 - y, y - top)
        if C.shape == "foot":
            return y + l / 2 - 0.16 * fbm(u * 1.6, 3, seed)
        if C.shape == "toothed":
            return w / 2 - abs(x) - 0.12 * rem(math.floor((v + 9) / 0.154), 2)
        if C.shape == "dab" and kind != "asphalt":
            # trowelled: five or six sweeps of the float, each leaving a straight or slightly bowed side and a corner; one side always ran along a board
            k_2 = l * (0.5 + 0.02 * lobes[0]) - y * (1 if lobes[1] > 0 else -1) - 0.03 * x
            for e in sides:
                c = math.cos(e.a)
                s = math.sin(e.a)
                along = div(y, l) * c - div(x, w) * s
                k_2 = min(k_2, (e.d + e.bow * along * along * 4 - div(x, w) * c - div(y, l) * s) * min(w, l))
            return k_2
        if C.shape == "dab":
            # shovelled and tamped: spread with a float or a shovel: a leaning, uneven rectangle with worn corners
            p = div(x + lobes[0] * 0.8 * y, w * (1 + lobes[1] * div(y, l)))
            q = div(y + lobes[2] * 0.7 * x, l * (1 + lobes[3] * div(x, w)))
            return (0.5 - power(power(abs(p), 3.2) + power(abs(q), 3.2), 1 / 3.2) + 0.13 * (fbm(x * 3.1, y * 3.1,
                seed) - 0.5)) * min(w, l)
        t = math.atan2(div(y, l), div(x, w))
        k = 1 + lobes[0] * math.sin(t + lobes[1] * 9) + lobes[2] * math.sin(2 * t + 1) + lobes[3] * math.sin(3 * t) + (0
            if C.shape == "round" else 0.26 * (fbm(1.6 + math.cos(t), 1.6 + math.sin(t), seed) - 0.5))
        return (k / 2 - math.hypot(div(x, w), div(y, l))) * min(w, l)
    cell = (get(fill if event.edgeOf == "fill" else material(surface.kind, surface.options), "cell") if nil(get(surface,
        "cell")) else get(surface, "cell")) if edge == "unit" else None
    def inside(u, v=undefined, *_):
        if cell:
            a, b = take(cell(u, v), 2)
            return 0.05 if raw(a, b) > 0 else -0.05
        return raw(u, v) + ragged * 2 * (fbm(u * 7, v * 7, seed + 9) - 0.5)
    heightStep = mix(C.h[0], C.h[1], old) if nil(event.heightStep) else event.heightStep
    return Obj(cause=event.cause, why=C.why, material=kind, age=age, at=[cu, cv], size=[w, l], turn=turn,
        edge=Obj(kind=edge, width=EDGE[edge]), heightStep=heightStep, colour=None if laid else hex(fill(cu + 0.031,
        cv + 0.027)), wear=wear, walkable=abs(heightStep) <= LEVEL_CHANGE_MAX, inside=inside, outline=raw, fill=fill,
        seed=seed)

def paintPatch(sheet, y, opts=undefined):
    """Paints one repair over whatever is already on the sheet."""
    u0, v0 = fields(opts, u0=0, v0=0)
    soft = 0.004
    ground = y.material in ("asphalt", "concrete",)
    wear, seed = y.wear, y.seed
    def fn(su=undefined, sv=undefined, c=undefined, *_):
        u = su + u0
        v = sv + v0
        d = y.inside(u, v)
        if d < -0.07:
            return None
        a = step(-soft, soft, d)
        k = undefined
        if y.edge.kind == "smear":
            # a little slop over the neighbours
            a = max(a, 0.5 * step(-0.028, -0.004, d) * step(0.6, 0.7, noise(u * 21, v * 21, seed + 1)))
        if ground and wear > 0.55:
            # bites out of an old patch
            a *= 1 - step(1.12 - 0.42 * wear, 1.17 - 0.42 * wear, fbm(u * 4.2, v * 4.2,
                seed + 2) + 0.3 * math.exp(-max(0, d) / 0.05))
        lit = 0
        if y.edge.kind == "cut" or y.edge.kind == "formed":
            lit = -58 * math.exp(-(d / 0.011) ** 2)
        if y.edge.kind == "cut" and y.material == "asphalt":
            # bitumen run along the joint
            lit -= 26 * math.exp(-((d - 0.01) / 0.028) ** 2) * noise(u * 12, v * 12, seed + 3)
        if y.edge.kind == "broken":
            # thickness of the render: shadow inside, pale lip outside
            lit = -64 * step(0.05, 0, d) * step(-0.004, 0.004, d)
            if d < 0 and d > -0.016:
                return [c[0] + 26, c[1] + 24, c[2] + 20, c[3]]
        if d > 0:
            lit -= 13 * math.exp(-d / 0.05)  # dirt gathers against the edge
        if a <= 0.003:
            return [c[0] + lit * 0.6, c[1] + lit * 0.6, c[2] + lit * 0.6, c[3]] if lit < -2 and c[3] > 0.02 else None
        k = js_fill(y, u, v)
        if ground and wear > 0.3:
            # map cracks
            bent = 0.35 * noise(u * 9, v * 9, seed + 4)
            q = cells(u * 3.4 + bent, v * 3.4 - bent, seed + 5)
            z = step(0.42, 0.62, fbm(u * 1.7, v * 1.7, seed + 6))
            lit -= 40 * step(0.05, 0.012, q) * z * clamp01(wear * 1.3 - 0.2)
        o = a + c[3] * (1 - a)
        return concat([div((k[i] + lit) * a + c[i] * c[3] * (1 - a), o) for i in [0, 1, 2]], o)
    sheet.adjust(fn)

def applyPatches(kit, parent, surface, events, opts=undefined):
    """Lays repairs on a ground or wall frame (local x to the right, y up the surface, z out of it).
    events run oldest first. Returns the results, so height steps can be read and stated.
    base: true also paints the surface itself (a whole relaid panel); otherwise only the repairs show.
    """
    x, y, ppm, base, after, lift, name = fields(opts, x=0, y=0, ppm=190, base=False, after=None, lift=0.003,
        name="patches")
    list_ = [planPatch(surface, merge(Obj(seed=default(surface.seed, 1) * 101 + i * 17), e)) for i,
        e in enumerate(events)]
    g = kit.anchor(parent, name, x, y, 0)
    proud = max([0, *[min(k.heightStep, 0.012) for k in list_]])
    def paint(s, *_):
        if base:
            m = material(surface.kind, surface.options)
            s.each(lambda u=undefined, v=undefined, *_: m(u, v))
            if surface.wash:
                s.adjust(lambda u=undefined, v=undefined, c=undefined, *_: surface.wash(u, v, c))
        for k in list_:
            paintPatch(s, k)
        call(after, s, list_)
    if base:
        kit.piece(g, kit.T.PlaneGeometry(surface.w, surface.h), [[0, 4, kit.face(surface.w, surface.h, paint,
            Obj(ppm=ppm)), False]], "matte", 0, 0, lift, False)
    else:
        kit.decal(g, surface.w, surface.h, paint, Obj(ppm=ppm, lift=lift + proud * 0.5))
    def fn(opts):
        inside = opts.inside
        outline = opts.outline
        fill = opts.fill
        k = omit(opts, "inside", "outline", "fill")
        return k
    g.userData.nxPatches = [fn(v) for v in list_]
    return list_

