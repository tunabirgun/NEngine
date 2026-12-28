# SPDX-License-Identifier: MIT
# Translated from src/library/vessels.js. Do not edit.
"""NEngine Vases & Vessels Catalog (1:1 Metres)

Twenty-one documented forms from Attic pottery to studio ceramics, built from silhouettes
digitised off dated museum objects. Each has a real wall, a hollow foot and an inside, so its
empty mass, capacity, centre of mass and tipping angle follow from the geometry.

  createVessel(K, parent, { variant, height, rest, content, lid })
  arrangeStems(K, vessel, { stems, ... })     stems from the botanical catalogs, on the rim
  vesselStability(vessel, { fill })           tip angle with liquid and stems
  placeVesselSafely(vessel, surface, opts)    furniture, niches and pedestals

The root stays at the resting place; every anchor frame hangs on the `body` node, which a
carrying hand moves with `api.setCarry`. Setters are pure and allocate nothing.
"""
import math
from ...js import (Obj, RangeError, at, default, div, fields, freeze_data, get, is_finite, join, keys, length, merge,
    nil, slice_of, text, truthy, undefined)
from ...core import three as T
from ...validation.spatial_tags import tagProp
from ..common import uid, seat, expose
from ..bodies import bodySpec
from ..anchors import tagAnchors
from ..physical import defineVariants, liquidPart
from .forms import (finish, glass, glassSkin, scaleProfile, smoothProfile, sweepGeometry, vesselGeometry)
from .shapes import GLASS_BODIES, VESSEL_SHAPES
from .rows import VESSEL_ROWS, VESSEL_SOURCES
from .liquid import createLiquidBody, pourAngle, sloshOf

from .rows import (VESSEL_SOURCES)
from .arrangement import (arrangeStems, STEM_KINDS)
from .placing import (placeVesselSafely, vesselStability)
from .liquid import (createLiquidBody, levelLiquid, pourAngle, sliceVessel, volumeUnder)

DEG = math.pi / 180

VESSEL_VARIANTS = defineVariants(VESSEL_ROWS, Obj(sources=VESSEL_SOURCES))

KEYS = keys(VESSEL_SHAPES)

def bodyMaterial(K, key):
    if not key.startswith("glass:"):
        return finish(K, key)
    name = slice_of(key, 6)
    return glass(K, merge(Obj(name=name), GLASS_BODIES[name]))

def boxGeometry(w, h, d):
    e = 0.03 * min(w, h, d)
    return T.RoundedBoxGeometry(w, h, d, 2, e) if T.RoundedBoxGeometry else T.BoxGeometry(w, h, d)

# Hand frames from the short descriptions in the shape table.
def gripFrames(shape, node, s, profile, mass):
    grips = []
    handle = []
    heavy = mass > 2.5
    for g in shape.grips:
        if truthy(g.at):
            x, y_2 = g.at[0] * s, g.at[1] * s
            common = Obj(node=node, radius=g.radius * s, length=length(g) * s, handPose="handle_grip")
            if g.kind == "back":
                frame_2 = merge(common, at=[0, y_2, -x], y=[0, 1, 0], z=[0, 0, -1])
                grips.append(merge(frame_2, hands=1, role="operate", name="backHandle"))
                handle.append(merge(frame_2, name="backHandle", kind="bar", motion="fixed", arm=0, min=None, max=None))
                continue
            for sx in [1, -1]:
                name = "rightHandle" if sx > 0 else "leftHandle"
                frame_2 = merge(common, at=[sx * x, y_2, 0], y=[0, 0, 1] if g.kind == "loop" else [0, 1, 0], z=[sx, 0,
                    0])
                grips.append(merge(frame_2, hands=2 if heavy else 1, role="support", name=name))
                handle.append(merge(frame_2, name=name, kind="bar", motion="fixed", arm=0, min=None, max=None))
            continue
        y = g.y * s
        r = 0
        for p in profile:
            if abs(p[1] - y) < 0.006:
                r = max(r, p[0])
        small = r <= 0.048
        frame = Obj(node=node, at=[0, y, 0], y=[0, 1, 0], radius=r, length=min(0.09, 0.5 * r + 0.03),
            handPose="writing_pinch" if r < 0.014 else "handle_grip" if small else "cup_cradle")
        if small:
            grips.append(merge(frame, z=[0, 0, 1], hands=1, role="steady" if heavy else "support", name=g.kind))
        else:
            for sx in [1, -1]:
                grips.append(merge(frame, z=[sx, 0, 0], hands=2, role="support",
                    name=f"{text(g.kind)}{"Right" if sx > 0 else "Left"}"))
    return merge(Obj(grips=grips), Obj(handle=handle) if len(handle) else Obj())

def leanAgainstWall(outer, com, angle):
    """Lean of a pointed vessel against a wall behind it: toe on the floor, shoulder on the wall."""
    # Tilted back by `angle` about the toe, the wall touches whatever reaches furthest to -Z.
    reach = 0
    touch = 0
    for r, y, *_ in outer:
        z = y * math.sin(angle) + r * math.cos(angle)
        if z > reach:
            reach = z
            touch = y * math.cos(angle) - r * math.sin(angle)
    lever = com[1] * math.sin(angle)
    return Obj(angle=angle, wallZ=-reach, touchY=touch, friction=div(lever, touch))

def createAmphoraStand(K, parent, opts=undefined, *_):
    """Free-standing iron ring on three splayed legs that carries a pointed amphora upright.
    `ring` is the inside radius and `ringY` the height of the hoop.
    """
    if opts is undefined:
        opts = Obj()
    ring, ringY, spread, iron = fields(opts, ring=0.1395, ringY=0.43, spread=0.31, iron=undefined)
    if iron is undefined:
        iron = finish(K, "black_iron")
    name = uid("AmphoraStand", opts.name)
    g = seat(K.anchor(parent, name), opts)
    bar = 0.0075
    K.ring(g, iron, 0, ringY, 0, ring + bar, bar, 48, 10).name = f"{text(name)}.hoop"
    K.ring(g, iron, 0, 0.14, 0, 0.145, bar * 0.8, 40, 8).name = f"{text(name)}.brace"
    for i in range(3):
        a = div(i, 3) * math.pi * 2 + math.pi / 6
        sn, cs = math.sin(a), math.cos(a)
        points = [[ring + bar, ringY + 0.004], [ring + 0.016, ringY - 0.09], [ring + 0.036, 0.2], [spread - 0.075,
            0.072], [spread - 0.028, 0.015], [spread, bar]]
        geo = sweepGeometry(K, [[r * sn, y, r * cs] for r, y in points], Obj(width=bar * 2, side=[cs, 0, -sn],
            tubular=32))
        geo.computeBoundingBox()
        if geo.boundingBox and abs(geo.boundingBox.min.y) > 1e-5:
            geo.translate(0, -geo.boundingBox.min.y, 0)
        K.solid(K.mesh(g, geo, iron)).name = f"{text(name)}.leg"
        K.rod(g, iron, [0.144 * sn, 0.14, 0.144 * cs], [(ring + 0.052) * sn, 0.152, (ring + 0.052) * cs], bar * 0.7,
            8).name = f"{text(name)}.stay"
    feet = [[spread * math.sin(a), spread * math.cos(a)] for a in [i / 3 * math.pi * 2 + math.pi / 6 for i in [0, 1,
        2]]]
    tagProp(g, merge(Obj(id=name, held=bool(opts.held), stackTop=Obj(y=0, hull=feet, kind="flush"), com="measured"),
        bodySpec(g, VESSEL_VARIANTS["stand.amphora_ring"])))
    return expose(g, Obj(), Obj(), Obj(ring=ring, ringY=ringY, spread=spread))

def createVessel(K, parent, opts=undefined, *_):
    """Builds one vessel standing on local `y = 0`.

      variant  key of `VESSEL_VARIANTS` without its family, such as `'meiping_yuan'`
      height   overall height in metres; the whole form scales with it
      rest     pointed forms only: `'stand'` (default), `'lean'` against a wall behind, `'none'`
      content  `{ fill, fluid }` with `fluid` `'water'`, `'wine'` or `'oil'`; adds a liquid body
      lid      closes a Panathenaic amphora

    API: `setCarry(x, y, z, tiltX, tiltZ, yaw)` moves the vessel off its resting place,
    `setLiquid(fill, extraX, extraZ)` levels the surface for the current pose, and `slosh(t,
    motion, out)` gives the extra tilt carrying causes.
    """
    if opts is undefined:
        opts = Obj()
    key = default(opts.variant, "meiping_yuan")
    shape = at(VESSEL_SHAPES, key)
    if not shape:
        raise RangeError(f"createVessel: unknown variant \"{text(key)}\" (expected {join(KEYS, ", ")})")
    row = VESSEL_VARIANTS[f"vessel.{text(key)}"]
    tall = get(shape, "H") if nil(get(shape, "topY")) else get(shape, "topY")
    if opts.height is not undefined and not (opts.height > 0 and is_finite(opts.height)):
        raise RangeError("createVessel: height must be a positive number of metres")
    s = div(default(opts.height, tall), tall)
    rest = default(opts.rest, "stand") if get(shape, "pointed") else "none"
    if not rest in ("stand", "lean", "none",):
        raise RangeError(f"createVessel: unknown rest \"{text(rest)}\" (expected stand, lean, none)")

    name = uid("Vessel", opts.name)
    g = seat(K.anchor(parent, name), opts)
    body = K.dynamic(g, f"{text(name)}.body")
    own = bodyMaterial(K, get(shape, "body"))
    outer = smoothProfile(scaleProfile(get(shape, "outer"), s), 0.0075 * s)
    wall = (lambda y=undefined, *_: shape.wall(div(y, s)) * s) if callable(get(shape, "wall")) else get(shape,
        "wall") * s
    built = vesselGeometry(K, outer, Obj(wall=wall, floorY=get(shape, "floorY") * s, recess=[v * s for v in get(shape,
        "recess")] if truthy(get(shape, "recess")) else get(shape, "recess"), segs=(96 if get(shape,
        "warp") else 64) if nil(opts.segments) else opts.segments, warp=(lambda p=undefined, inside=undefined,
        th=undefined, *_: shape.warp(p, inside, th, s)) if get(shape, "warp") else None))
    def put(part=undefined, geo=undefined, material=undefined, matrix=undefined):
        if matrix:
            geo.applyMatrix4(matrix)
        mesh = K.solid(K.mesh(body, geo, material))
        mesh.name = f"{text(name)}.{text(part)}"
        if material.transparent:
            mesh.renderOrder = 4
            mesh.userData.nxNoOcclude = True
            glassSkin(K, mesh)
        return mesh
    put("wall", built.geometry, own)
    def add(part=undefined, key2=undefined, geo=undefined, matrix=undefined, *_):
        if matrix is undefined:
            matrix = None
        return put(part, geo, finish(K, key2) if key2 else own, matrix)
    undefined if nil(shape.pots) else shape.pots(Obj(K=K, s=s, opts=opts, profile=outer, inner=built.inner,
        warp=(lambda p=undefined, inside=undefined, th=undefined, *_: shape.warp(p, inside, th, s)) if get(shape,
        "warp") else None, block=lambda w, h, d, *_: boxGeometry(w * s, h * s, d * s), add=add))

    # Mouth at the lowest point of the lip, with the inner wall as equal-area radii below it.
    mouthY = (get(shape, "H") if nil(get(shape, "lipLow")) else get(shape, "lipLow")) * s
    inner = []
    for p in built.inner:
        r = math.sqrt(p[0] * p[2])
        if p[1] >= mouthY - 1e-6:
            inner.append([r, 0])
            break
        inner.append([r, p[1] - mouthY])
    depth = -inner[0][1]
    mouth = inner[len(inner) - 1][0]

    spec = bodySpec(g, merge(row, body=merge(row.body, fallback=get(shape, "stuff"))))
    lean = None
    stand = None
    tag = merge(Obj(id=name, key=default(opts.key, True), com="measured"), spec, variant=row)
    if rest == "stand":
        ringY = 0.43 * s
        ring = 0
        for p in outer:
            if abs(p[1] - ringY) < 0.02 * s:
                ring = max(ring, p[0])
        stand = createAmphoraStand(K, g, Obj(name=f"{text(name)}.stand", ring=ring + 0.0008, ringY=ringY,
            spread=0.31 * s, held=bool(opts.held)))
        # The stand carries the amphora, so its feet are what has to be overturned.
        tag.footprint = stand.userData.nx.prop.localBaseHull
        tag.stackParentId = stand.userData.nx.prop.id
    elif rest == "lean":
        lean = leanAgainstWall(outer, spec.body.com, 11 * DEG)
        tag.mounted = True
    if opts.held:
        tag.held = True
    sway = T.Euler(-lean.angle if lean else 0, 0, 0)
    body.rotation.copy(sway)
    tagProp(g, tag)
    tagAnchors(g, merge(Obj(vessel=Obj(node=body, at=[0, mouthY, 0], y=[0, 1, 0], z=[0, 0, 1], radius=mouth,
        depth=depth, profile=inner)), gripFrames(shape, body, s, outer, spec.body.mass)))

    absolute = [[r, y + mouthY] for r, y, *_ in inner]
    content = default(opts.content, None)
    liquid = createLiquidBody(K, body, absolute, Obj(name=f"{text(name)}.liquid", fluid=default(content.fluid, "water"),
        fill=default(content.fill, 0.6))) if content else None
    up = T.Vector3()
    turn = T.Quaternion()
    extra = T.Quaternion()
    euler = T.Euler()
    carry = Obj(x=0, y=0, z=0)

    def setCarry(x=undefined, y=undefined, z=undefined, tiltX=undefined, tiltZ=undefined, yaw=undefined, *_):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if tiltX is undefined:
            tiltX = 0
        if tiltZ is undefined:
            tiltZ = 0
        if yaw is undefined:
            yaw = 0
        carry.x = x
        carry.y = y
        carry.z = z
        body.position.set(x, y, z)
        body.rotation.set(sway.x + tiltX, yaw, tiltZ)
        if liquid:
            setLiquid(liquid.state.fill)

    def setLiquid(fill, extraX=undefined, extraZ=undefined, *_):
        """Levels the liquid for the vessel's present pose; `extraX`, `extraZ` add a slosh tilt."""
        if extraX is undefined:
            extraX = 0
        if extraZ is undefined:
            extraZ = 0
        if not liquid:
            raise RangeError(f"{text(name)}: build the vessel with a content option to fill it")
        g.updateWorldMatrix(True, False)
        body.updateMatrix()
        g.getWorldQuaternion(turn).multiply(body.quaternion)
        if extraX or extraZ:
            turn.multiply(extra.setFromEuler(euler.set(extraX, 0, extraZ)))
        up.set(0, 1, 0).applyQuaternion(turn.invert())
        return liquid.setUp(fill, up.x, up.y, up.z)

    api = merge(Obj(setCarry=setCarry), Obj(setLiquid=setLiquid, slosh=lambda t=undefined, motion=undefined,
        out=undefined, *_: sloshOf(liquid.slices, liquid.state.fill, motion, t, out),
        liquidState=lambda *_: liquid.state) if liquid else Obj())
    capacity = liquidPart(inner, 0).capacity
    return expose(g, api, merge(Obj(body=body), Obj(stand=stand) if stand else Obj(),
        Obj(liquid=liquid.mesh) if liquid else Obj()), Obj(variant=key, height=tall * s, mouthY=mouthY,
        mouthRadius=mouth, floorY=mouthY - depth, capacity=capacity, wall=wall(0) if callable(wall) else wall,
        rest=rest, lean=lean, baseHull=g.userData.nx.prop.localBaseHull, inner=absolute, outer=outer,
        pourAngle=lambda fill, *_: pourAngle(liquid.slices, fill) if liquid else None))

# Factories of this module, for the catalog registry.
VESSEL_CATALOG = freeze_data(Obj(createVessel=createVessel, createAmphoraStand=createAmphoraStand))

# Vessel keys in catalog order, for sheets and pickers.
VESSEL_KEYS = freeze_data(KEYS[:])
