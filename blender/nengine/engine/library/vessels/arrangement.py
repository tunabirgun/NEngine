# SPDX-License-Identifier: MIT
# Translated from src/library/vessels/arrangement.js. Do not edit.
"""Stems and branches in a vessel, cut from the plants of the botanical catalogs.

Each stem is a straight cut end standing on the vessel floor, leaning until it touches the
wall at the tightest point below or at the lip, and carrying the catalog's own branch above.
Mass and centre of mass come from the meshes, so a tall arrangement can really overturn its
vase: the combined body is tagged on the arrangement and read by the tipping audit.
"""
import math
from ...js import (Obj, RangeError, Regex, at, call, default, div, fields, freeze_data, get, join, keys, length, merge,
    rem, shift, split, text, undefined)
from ...core import three as T
from ...core.math import hash01
from ...validation.spatial_tags import tagProp
from ..botanical_extended import createFloweringShrub
from ..organics import createPottedBotanical, createReedCluster
from ..common import expose, uid
from ..bodies import measureBody
from ..physical import composeBody, liquidPart, tipAngle
from ..hanging_lights.air import localAir

GOLDEN = 2.399963

def shrub(variant, height, spread, node):
    return Obj(node=node, build=lambda K=undefined, seed=undefined, *_: createFloweringShrub(K, None,
        Obj(variant=variant, height=height, spread=spread, seed=seed, name="Cut")))

def potted(kind, node):
    return Obj(node=node, build=lambda K=undefined, seed=undefined, *_: createPottedBotanical(K, None, Obj(kind=kind,
        seed=seed, scale=1.4, name="Cut")))

# Cut material by name: which plant it comes from and which of its nodes are single stems.
STEM_KINDS = freeze_data(Obj(hydrangea=shrub("hydrangea", 0.62, 0.46, "branch"), rose=shrub("rose", 0.62, 0.4,
    "branch"), camellia=shrub("camellia", 0.6, 0.44, "branch"), lavender=shrub("lavender", 0.5, 0.4, "spike"),
    olive=potted("olive", "shoot"), ficus=potted("ficus", "shoot"), fern=potted("fern", "frond"), reed=Obj(node="reed",
    build=lambda K=undefined, seed=undefined, *_: createReedCluster(K, None, Obj(count=9, height=0.7, radius=0.1,
    base=False, seed=seed, name="Cut")))))

# Fresh plant matter, kg/m^3 of modelled volume. Blooms are modelled as solid ovals that stand
# for loose petals, hence their low values. Working assumptions, not measurements.
STEM_RULES = Obj(mesh=Obj(cut=Obj(density=900), cane=Obj(density=900), twig=Obj(density=900),
    spikeStem=Obj(density=900), rachis=Obj(density=900), blade=Obj(density=600), corymb=Obj(density=90),
    floret=Obj(density=90), roseBud=Obj(density=260), rosePetal=Obj(density=260), camelliaPetal=Obj(density=260),
    stamen=Obj(density=200), plume=Obj(density=150), drupe=Obj(density=1000)), fallback="cork", material=Obj())

def restingLean(inner, base, rho):
    """Steepest lean from the vertical at which a stem of radius `rho`, standing on the floor `base`
    metres behind the axis, still clears the inner wall `[radius, y]`. Returns `{ lean, y }`, the
    angle and the height where it touches.
    """
    y0 = inner[0][1] + rho
    lean = 1.2
    y = inner[len(inner) - 1][1]
    for r, h, *_ in inner:
        if h - y0 < 0.02:
            continue
        a = math.atan2(r - rho * 1.15 + base, h - y0)
        if a < lean:
            lean = a
            y = h
    return Obj(lean=lean, y=y)

_box = T.Box3()

def arrangeStems(K, vessel, opts=undefined):
    """Fills a vessel with cut stems.

      stems    list of `{ kind, count, length?, lean? }`; `kind` is a key of `STEM_KINDS`,
               `length` the visible length in vessel heights (default 1.25), `lean` 0 (upright,
               held by its neighbours) to 1 (fallen as far as the lip allows)
      seed     fixes the arrangement
      turn     azimuth of the first stem in radians
      wind     wind field, or `(t, out) => out` giving the air velocity `[x, y, z]` in m/s at the
               vessel, in the axes of the scene

    Returns the arrangement group; `userData.info` holds `mass`, `tip` (radians, vessel, liquid
    and stems together) and the contact of every stem. `api.setAir(t)` bends stems with `wind`.
    """
    stems, seed, turn, wind, given = fields(opts, stems=undefined, seed=1, turn=0.4, wind=None, name=undefined)
    if stems is undefined:
        stems = [Obj(kind="olive", count=3)]
    src = vessel.userData
    info, anchors = src.info, src.anchors
    if not get(info, "inner") or not get(anchors, "body"):
        raise RangeError("arrangeStems: vessel must come from createVessel")
    if vessel.userData.arrangement:
        raise RangeError(f"arrangeStems: {text(vessel.name)} already holds an arrangement")
    name = given or uid("Stems", f"{text(vessel.name)}.stems")
    g = K.dynamic(anchors.body, name)
    inner = info.inner
    contacts = []
    sway = []
    index = 0
    for spec in stems:
        kind = at(STEM_KINDS, spec.kind)
        if not kind:
            raise RangeError(f"arrangeStems: unknown stem \"{text(spec.kind)}\" (expected {join(keys(STEM_KINDS), ", ")})")
        pool = []
        round = 0
        n = 0
        while n < spec.count:
            if not len(pool):
                plant = kind.build(K, seed * 7 + index + ((round := round + 1) - 1))
                found = []
                def fn(o, *_):
                    if Regex(f"\\.{text(kind.node)}\\.\\d+(\\.s0)?$").test(o.name) and not get(o, "isMesh"):
                        found.append(o)
                plant.traverse(fn)
                # Outer branches first: they carry the fuller heads.
                pool.extend(found)
            stem = shift(pool)
            stem.updateMatrixWorld(True)
            spine = next((o for o in stem.children if get(o, "isMesh")), undefined)
            spine.geometry.computeBoundingBox()
            _box.copy(spine.geometry.boundingBox)
            if spine.scale.y != 1:
                _box.max.y *= spine.scale.y
            natural = 0.7 if kind.node == "reed" else math.hypot(_box.max.y, _box.max.z)
            bow = 0 if kind.node == "reed" else math.atan2(_box.max.z, _box.max.y)
            wild = hash01(seed, 100 + index)
            visible = info.height * default(length(spec), 1.25) * (0.86 + 0.28 * wild)
            scale = min(1.7, max(0.35, div(visible, natural)))
            rho = max(0.0012, min(0.006, abs(_box.max.x) * scale * (0.3 if kind.node == "reed" else 1)))
            floorR = max(0.001, inner[1][0] - rho * 1.4)
            fallen = min(1, max(0, default(spec.lean, 0.35 + 0.65 * (index % 3 / 2))))
            base_2 = floorR * (1.5 * fallen - 0.5)
            azimuth = turn + index * GOLDEN + 0.35 * (hash01(seed, 200 + index) - 0.5)
            touch = restingLean(inner, base_2, rho)
            lean = max(-0.35, touch.lean)
            y0 = inner[0][1] + rho
            exit = max(touch.y, inner[len(inner) - 1][1]) + 0.004
            x0 = -base_2
            x1 = x0 + math.tan(lean) * (exit - y0)
            sn, cs = math.sin(azimuth), math.cos(azimuth)
            over = 0.006
            cut = K.rod(g, spine.material, [x0 * sn, y0, x0 * cs], [(x1 + math.tan(lean) * over) * sn, exit + over,
                (x1 + math.tan(lean) * over) * cs], rho, 8)
            cut.name = f"{text(name)}.cut"
            g.add(stem)
            stem.position.set(x1 * sn, exit, x1 * cs)
            stem.scale.setScalar(scale)
            stem.rotation.order = "YXZ"
            stem.rotation.set(lean - bow, azimuth, 0)
            stem.name = f"{text(name)}.stem.{index}"
            def fn_2(o, *_):
                if not get(o, "isMesh"):
                    return
                parts = split(o.name, ".")
                o.name = f"{text(name)}.{text(at(parts, 1) or "leaf")}"
            stem.traverse(fn_2)
            sway.append(Obj(stem=stem, rest=lean - bow, azimuth=azimuth, give=0.012 * min(2, visible / 0.3),
                seed=300 + index))
            contacts.append(Obj(kind=spec.kind, azimuth=azimuth, lean=lean, touchY=touch.y, base=[x0 * sn, y0, x0 * cs],
                exit=[x1 * sn, exit, x1 * cs], radius=rho, visible=natural * scale))
            n += 1
            index += 1

    own = measureBody(g, STEM_RULES)
    parts = [vessel.userData.nx.physics, own]
    liquid = call(vessel.userData.api.liquidState)
    if get(liquid, "volume") > 0:
        body = liquidPart(inner, liquid.fill).body
        if body:
            parts.append(body)
    all_ = composeBody(parts)
    hull = info.baseHull
    tip = tipAngle(all_, hull, 0)
    base = vessel.userData.nx.prop
    base.stackTop = Obj(y=0, hull=hull, kind="flush")
    tag = tagProp(g, Obj(id=name, stackParentId=base.id, footprint=hull, held=base.held, mounted=base.mounted,
        com=all_.com, mass=all_.mass, body=merge(all_, support=hull, bounds=Obj(min=[min(own.bounds.min[0],
        base.localMinX), 0, min(own.bounds.min[2], base.localMinZ)], max=[max(v, [base.localMaxX, base.localMaxY,
        base.localMaxZ][k]) for k, v in enumerate(own.bounds.max)]))))
    # The tag speaks for vessel, liquid and stems as one body standing on the vessel's foot.
    tag.localMinY = 0
    vessel.userData.arrangement = Obj(group=g, body=own)

    around = localAir(g, g, wind)

    def setAir(t=undefined, *_):
        if not wind:
            return
        air = around.at(t)
        speed = math.hypot(air[0], air[2])
        from_ = math.atan2(air[0], air[2])
        for i in range(len(sway)):
            s = sway[i]
            press = min(0.22, s.give * speed * speed)
            along = math.cos(from_ - s.azimuth)
            flutter = 0.25 * press * math.sin(t * (5.1 + rem(s.seed, 7) * 0.31) + s.seed)
            s.stem.rotation.x = s.rest + press * along + flutter
            s.stem.rotation.z = -press * math.sin(from_ - s.azimuth)

    return expose(g, Obj(setAir=setAir), Obj(), Obj(mass=own.mass, total=all_.mass, com=all_.com, tip=tip.angle,
        contacts=contacts, count=index))

