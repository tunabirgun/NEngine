# SPDX-License-Identifier: MIT
# Translated from src/library/seating/kit.js. Do not edit.
"""Construction kit of the seating catalog: finishes, tagging, sitter places, motion and pairing.

Every piece stands on local y = 0. The sitter faces local +Z, except on chaises and daybeds,
whose recliner looks along +X. A piece carries one contract `seat` frame for the whole seat
and one group per sitter in `userData.anchors.places`; each place stands at floor level,
carries its own single-sitter `seat` frame, and works wherever a chair is expected, so
`seatSpecOf(figure, sofa.userData.anchors.places[1])` seats somebody on the second cushion.

Angles: `pitch` is the rise of the seat toward its front and `backPitch` the recline of the
back from vertical, both positive for a sitter leaning back.
"""
import math
from ...js import (Error, Float64Array, Obj, RangeError, Set, at as js_at, default, div, entries, fields, fixed, fold,
    freeze_data, from_entries, get, includes, index_of, irange, is_number, length as js_length, map_with, merge, nil,
    omit, push, put, rem, same, slice_of, split, take, text, truthy, u32, undefined, with_getters)
from ...core import three as T
from ...core.math import clamp
from ...validation.geometry import pointInClosedMeshWinding
from ...validation.spatial_tags import localTriangles, tagFurniture, tagSurface
from ..common import uid, seat as standAt, expose
from ..bodies import bodySpec
from ..anchors import anchorsOf, tagAnchors
from ..physical import (GRAVITY, composeBody, cylinderPart, familyBand, inertiaAboutAxis, loadedTip, seatLoadCases,
    swingAngle)
from ..furniture import pairChairToDesk
from . import forms

UP = [0, 1, 0]

# Clearance (m) for thighs folded under a low table: the spatial auditor's hard knee limit.
FLOOR_LAP_CLEARANCE = 0.18
# Distance (m) from the middle of a working sitter to the table edge.
TABLE_REACH = 0.24
# Farthest (m) the hips may sit behind the front edge: the thigh of a 1.55 m figure less its
# calf. On a deeper seat the place moves forward, or the shins would pass through the cushion.
SIT_DEPTH = 0.3
# Width (m) a figure of 1.72 m takes with its arms at its sides.
FIGURE_WIDTH = 0.56
# Largest departure from a variant's own size that `scale` accepts.
SCALE_LIMITS = freeze_data([0.88, 1.12])

# Built pieces may differ from their rows by about this share.
BUILT_SLACK = 0.015

def scaleRange(row):
    """Scales a variant accepts: those limits, its own `dims.range` and its family's band together."""
    band = familyBand(row.family, default(row.form, None))
    lo, hi = take(SCALE_LIMITS, 2)
    def within(value, limits, *_):
        nonlocal lo, hi
        if nil(value) or not truthy(limits):
            return
        if limits[0] > 0:
            lo = max(lo, div(limits[0], value) * (1 + BUILT_SLACK))
        hi = min(hi, div(limits[1], value) * (1 - BUILT_SLACK))
    for k in ["w", "d", "h"]:
        within(row.dims[k], band[k])
        within(row.dims[k], get(row.dims.range, k))
    within(row.seatY, band.seatY)
    return [min(1, lo), max(1, hi)]

# Finishes for the `wood`, `metal` and `cover` options, which also take any theme swatch, lit (`slate`) or `slate.shaded`.
SEATING_FINISHES = freeze_data(Obj(wood=freeze_data(["oak", "walnut", "mahogany", "ebony", "pine", "bamboo"]),
    metal=freeze_data(["steel", "stainless", "chrome", "brass", "bronzeDark", "castIron", "silver"]),
    cover=freeze_data(["leather", "velvet", "woolTwill", "linen", "bookOxblood", "bookOlive", "bookSlate"])))

# Registry material of a variant whatever finish it wears: stain, lacquer or plating changes
# the look and leaves the substance alone.
def bodyOf(finishes, material, mesh):
    def fn(item):
        part, rule = take(item, 2)
        return [part, rule if truthy(rule.material) or rule.density else merge(Obj(material=material), rule)]
    return Obj(fallback=material, material=from_entries([[n, Obj(material=material)] for n in finishes]), 
# A part rule that only thins a part still weighs the variant's own material.
mesh=from_entries([fn(v) for v in entries(mesh)]))

def timber(material, mesh=undefined, *_):
    if mesh is undefined:
        mesh = Obj()
    return bodyOf(SEATING_FINISHES.wood, material, mesh)

def metalwork(material, mesh=undefined):
    if mesh is undefined:
        mesh = Obj()
    return bodyOf(SEATING_FINISHES.metal, material, mesh)

def tubeFill(diameter, wall):
    """Share of a solid bar's section that a tube of `wall` thickness keeps."""
    return 1 - div(diameter - 2 * wall, diameter) ** 2

def finishOf(K, kind, choice):
    if includes(SEATING_FINISHES[kind], choice):
        return K.m[choice]
    name, tone = take(split(text(choice), "."), 2)
    return K.swatch(name, Obj(shaded=tone == "shaded", roughness=0.88 if kind == "cover" else 0.5,
        metalness=0.3 if kind == "metal" else 0.02))

BUILDERS = freeze_data(Obj(box=["K", "box"], boxOn=["K", "boxOn"], rbox=["K", "roundedBox"], slab=["K", "roundedSlab"],
    cyl=["K", "cyl"], cylOn=["K", "cylOn"], rod=["K", "rod"], egg=["K", "egg"], lathe=["K", "lathe"], ring=["K",
    "ring"], plan=["K", "extrudePlan"], sweep=["forms", "sweep"], level=["forms", "level"], turned=["forms", "turned"],
    shell=["forms", "shell"], cushion=["forms", "cushion"], loft=["forms", "loft"], beads=["forms", "beads"],
    board=["forms", "board"]))

# Builder calls bound to one parent group: `at.box('leg', material, ...)` names the mesh.
def bench(K, parent, name, *_):
    out = Obj(node=parent)
    for key, (from_, fn, *_) in entries(BUILDERS):
        def key_2(part, material=undefined, *args, from_=from_, fn=fn):
            args = list(args)
            mesh = K[fn](parent, material, *args) if from_ == "K" else getattr(forms, fn)(K, parent, material, *args)
            mesh.name = f"{text(name)}.{text(part)}"
            return mesh
        out[key] = key_2
    return out

# Grows a finished piece about its floor origin without leaving a scale on any node.
def growTree(root, s):
    done = Set()
    def fn(o, *_):
        if o != root:
            o.position.multiplyScalar(s)
        if get(o, "isMesh") and not done.has(o.geometry):
            done.add(o.geometry)
            o.geometry.scale(s, s, s)
    root.traverse(fn)

# What one more collision box must free to be worth having: a share of the part, and m^3.
BOX_SHARE = 0.015
BOX_VOLUME = 1.5e-4
# A part that fills this share of its bounds keeps one box; one smaller than this (m^3) is only
# sliced along its length.
BOX_FILLED = 0.72
BOX_SMALL = 1.2e-3

def boxVolume(b):
    return fold(b.min, lambda v, lo, k: v * max(1e-4, b.max[k] - lo), 1)

# Every cut below divides twelve, so one pass over the points serves all partitions of a plane.
FINE = 12

# Boxes over a column grid cut into `n` slices, each cut into `m`, with neighbours joined again
# where nothing lies between them. `turned` reads the grid with its axes exchanged.
_ray = T.Ray()
_tri = [T.Vector3(), T.Vector3(), T.Vector3()]
_hit = T.Vector3()

# A point of the finished piece, given in its own frame, expressed in the frame of `node`.
def intoNode(group, node, point):
    m = T.Matrix4()
    o = node
    while o != group:
        o.updateMatrix()
        m.premultiply(o.matrix)
        o = o.parent
    return T.Vector3().fromArray(point).applyMatrix4(m.invert()).toArray()

def scaled(v, s):
    return v * s if is_number(v) else v
LENGTHS = ["width", "depth", "height", "backHeight", "armHeight", "sink", "radius", "length"]

def growFrame(frame, s):
    out = merge(frame, at=[v * s for v in (frame.at if truthy(frame.at) else [0, 0, 0])])
    for k in LENGTHS:
        if not nil(js_at(out, k)):
            out[k] = scaled(out[k], s)
    return out

def seatAxes(pitch, yaw):
    """Seat axes for a sitter turned `yaw` from +Z on a seat that rises toward its front by `pitch`."""
    return Obj(y=[-math.sin(pitch) * math.sin(yaw), math.cos(pitch), -math.sin(pitch) * math.cos(yaw)],
        z=[math.cos(pitch) * math.sin(yaw), math.sin(pitch), math.cos(pitch) * math.cos(yaw)])

def armRest(at, width, depth, kind=undefined, node=undefined):
    """Support for an elbow or a forearm on a level arm at `[x, y, z]`."""
    if kind is undefined:
        kind = "forearm"
    return merge(Obj(kind=kind, at=at, y=UP, z=[0, 0, 1], width=width, depth=depth), Obj(node=node) if node else Obj())

def armRests(item, width, depth, kind=undefined, node=undefined):
    x, y, z = take(item, 3)
    return [armRest([side * x, y, z], width, depth, kind, node) for side in [-1, 1]]

def backRest(at, width, height, pitch, kind="back", node=undefined):
    """Back or head support whose surface leans back from vertical by `pitch`."""
    return merge(Obj(kind=kind, at=at, y=[0, math.sin(pitch), math.cos(pitch)], z=[0, -math.cos(pitch),
        math.sin(pitch)], width=width, depth=height), Obj(node=node) if node else Obj())

def footRest(at, width, depth, node=undefined):
    """Bar for the feet, along X at `[x, y, z]`."""
    return merge(Obj(kind="foot", at=at, y=UP, z=[0, 0, 1], width=width, depth=depth),
        Obj(node=node) if node else Obj())

def railGrip(at, radius, length, node=undefined):
    """Two-handed hold on a horizontal rail, taken from behind and above."""
    return merge(Obj(name="back", at=at, y=[1, 0, 0], z=[0, math.sqrt(0.5), -math.sqrt(0.5)], radius=radius,
        length=length, hands=2, role="steady", handPose="handle_grip"), Obj(node=node) if node else Obj())

def edgeGrips(x, y, z, radius, length, node=undefined):
    """One hold on each side edge of a stool or bench, palm outward."""
    return [merge(Obj(name="right" if side < 0 else "left", at=[side * x, y, z], y=[0, 0, 1], z=[side, 0, 0],
        radius=radius, length=length, hands=1, role="support", handPose="handle_grip"),
        Obj(node=node) if node else Obj()) for side in [-1, 1]]

def startPiece(K, parent, prefix, row, opts, defaults=undefined):
    """Starts a piece. Returns bound builders plus `wood`, `metal` and `cover` materials resolved
    from the options or the given defaults, `moving()` for articulated groups, and `finish()`.
    """
    if defaults is undefined:
        defaults = Obj()
    name = uid(prefix, opts.name)
    s = default(opts.scale, 1)
    least, most = take(scaleRange(row), 2)
    if not (s >= least - 1e-9 and s <= most + 1e-9):
        raise RangeError(f"{text(prefix)}: scale must lie within {fixed(least, 3)} and {fixed(most, 3)} (got {text(s)})")
    group = standAt(K.anchor(parent, name), opts)
    def finish(kind=undefined, *_):
        return finishOf(K, kind, js_at(SEATING_FINISHES[kind], 0) if nil(got := js_at(defaults, kind) if nil(js_at(opts,
            kind)) else js_at(opts, kind)) else got)
    def wood(*_):
        return finish("wood")
    def metal(*_):
        return finish("metal")
    def cover(*_):
        return finish("cover")
    def moving(part, x=undefined, y=undefined, z=undefined, into=undefined, *_):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if into is undefined:
            into = group
        return (K.anchor if opts.fixed else K.dynamic)(into, f"{text(name)}.{text(part)}", x, y, z)
    def fixedGroup(part, x=undefined, y=undefined, z=undefined, into=undefined, *_):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if into is undefined:
            into = group
        return K.anchor(into, f"{text(name)}.{text(part)}", x, y, z)
    piece = with_getters(merge(bench(K, group, name), K=K, name=name, group=group, s=s, row=row, m=K.m, wood=undefined,
        metal=undefined, cover=undefined, 
# Builders bound to another group of the same piece.
on=lambda node, *_: bench(K, node, name), 
# Moving group; `fixed: true` builds it as a plain group that static batching can merge.
moving=moving, fixedGroup=fixedGroup, finish=lambda spec=undefined, *_: finishPiece(piece, opts, spec)), wood=wood,
    metal=metal, cover=cover)
    return piece

def finishPiece(piece, opts, opts_2):
    """Scales, measures and tags a seat. `seat` describes it whole: `y` (about where the surface under
    the sitter lies; the exact height is read off the mesh), `z` and `x` of the sitter, `width`, `depth`, `frontZ`, `pitch`, `backPitch`, `backHeight`,
    `armHeight`, `yaw`, `legless`, `sink`, `footing` (height of a step the feet rest on), and the
    `node` that carries it. `rail` is the `[y, z]` of the outer edge of a foot rail. `sitters` lists the X
    position of every place, or `[x, z, yaw]`; `info.abreast` tells how many grown figures fit at once. `recline` adds one more place, `anchors.recline`, for
    somebody lying lengthwise on a piece that otherwise seats people side by side. Rests likewise settle onto the surface they name.
    All positions are given in the piece's own frame, also for parts that hang on a moving node.
    """
    kind, seat, sitters, recline, rest, grips, api, anchors, info, support, solids = fields(opts_2, kind="chair",
        seat=undefined, sitters=[0], recline=None, rest=None, grips=None, api=Obj(), anchors=Obj(), info=Obj(),
        support=None, solids=None)
    K, group, name, s, row = piece.K, piece.group, piece.name, piece.s, piece.row
    if s != 1:
        growTree(group, s)
    carrier = seat.node or group
    places = []
    single = len(sitters) == 1
    tris = localTriangles(group)
    def settle(at=undefined, axis=undefined, what=undefined, reach=undefined, *_):
        if reach is undefined:
            reach = 0.09
        hit = surfaceAlong(tris, at, axis, reach * s)
        if not hit:
            raise RangeError(f"{text(name)}: {text(what)} meets no surface within {text(reach)} m of [{", ".join([fixed(v, 3) for v in at])}]")
        return hit
    front = default(seat.z, 0) + seat.depth / 2 if nil(seat.frontZ) else seat.frontZ
    sitZ = default(seat.z, 0) if seat.yaw else max(default(seat.z, 0), front - SIT_DEPTH)
    footing = default(seat.footing, 0) * s
    spots = [entry if isinstance(entry, list) else [entry, sitZ, default(seat.yaw, 0)] for entry in sitters]
    heights = [settle([x * s, seat.y * s, z * s], UP, f"place {text(i)}")[1] for i, (x, z, *_) in enumerate(spots)]
    seatY = div(fold(heights, lambda a, b: a + b, 0), len(heights))
    def frame(height, extra=undefined, *_):
        return merge(Obj(height=height, width=seat.width * s, depth=seat.depth * s, sitters=1,
            legless=bool(seat.legless), pitch=default(seat.pitch, 0), backPitch=default(seat.backPitch, 0),
            backHeight=seat.backHeight * s if not nil(seat.backHeight) else None, armHeight=seat.armHeight * s
            if not nil(seat.armHeight) else None), Obj(sink=seat.sink * s) if seat.sink else Obj(), extra)
    placeWidth = seat.width if single else div(seat.width, len(sitters)) if nil(seat.placeWidth) else seat.placeWidth
    for i, item in enumerate(spots):
        x, z, yaw = take(item, 3)
        place = K.anchor(carrier, f"{text(name)}.place.{text(i)}", *intoNode(group, carrier, [x * s, footing, z * s]))
        # What the legs of this sitter have to clear: the front edge and any foot rail below it.
        place.userData.info = Obj(ahead=(seat.depth / 2 if yaw else front - z) * s, rail=Obj(y=seat.rail[0] * s,
            ahead=(seat.rail[1] - z) * s) if seat.rail else None)
        place.rotation.y = yaw
        sit = K.anchor(place, f"{text(place.name)}.seatAnchor", 0, heights[i] - footing, 0)
        tagAnchors(place, Obj(seat=merge(Obj(node=sit), seatAxes(default(seat.pitch, 0), 0), frame(heights[i] - footing,
            Obj(width=placeWidth * s)))))
        places.append(place)
    if recline:
        x = recline.x
        z = recline.z
        yaw = recline.yaw
        own = omit(recline, "x", "z", "yaw")
        y = settle([x * s, seat.y * s, z * s], UP, "recline")[1]
        place = K.anchor(carrier, f"{text(name)}.recline", *intoNode(group, carrier, [x * s, 0, z * s]))
        place.rotation.y = yaw
        sit = K.anchor(place, f"{text(place.name)}.seatAnchor", 0, y, 0)
        tagAnchors(place, Obj(seat=merge(Obj(node=sit), seatAxes(default(own.pitch, 0), 0), frame(y, merge(own,
            Obj(width=own.width * s, depth=own.depth * s), Obj(backHeight=own.backHeight * s) if own.backHeight
            else Obj())))))
        anchors = merge(anchors, recline=place)
    middle = K.anchor(carrier, f"{text(name)}.seatAnchor", *intoNode(group, carrier, [default(seat.x, 0) * s, seatY,
        sitZ * s]))

    measured = bodySpec(group, row)
    body = merge(measured.body, support=[[v * s for v in p] for p in support]) if truthy(support) else measured.body
    tagFurniture(group, merge(Obj(id=name, kind=kind, seatY=seatY, com="measured", wallBacked=opts.wallBacked,
        allowContactWith=opts.allowContactWith, solids=[Obj(name=b.name, min=[v * s for v in b.min],
        max=[v * s for v in b.max]) for b in solids] if truthy(solids) else fitSolids(group, name)), measured,
        body=body))
    # The load table finds the front edge half a depth ahead of the frame, so a seat used from its
    # edge states only the depth that lies evenly about its sitters.
    ahead = seat.depth if seat.yaw else min(seat.depth, 2 * (front - sitZ))
    contract = Obj(seat=merge(Obj(node=middle), seatAxes(default(seat.pitch, 0), default(seat.yaw, 0)), frame(seatY,
        Obj(sitters=len(sitters), depth=ahead * s))))
    def hung(f, at=undefined):
        if at is undefined:
            at = f.at
        return merge(f, at=intoNode(group, f.node, at) if f.node else at)
    if truthy(rest):
        contract.rest = [hung(f, settle(f.at, f.y, f"rest {text(i)}")) for i, f in enumerate([growFrame(f,
            s) for f in rest])]
    if truthy(grips):
        contract.grips = [hung(growFrame(f, s)) for f in grips]
    tagAnchors(group, contract)
    return expose(group, api, merge(Obj(seat=middle, places=places), anchors), merge(Obj(variant=row.id, seatY=seatY,
        sitters=len(sitters), seatWidth=seat.width * s, seatDepth=seat.depth * s, seatFrontZ=front * s, sitZ=sitZ * s,
        abreast=1 if single else max(1, min(len(sitters), math.floor((seat.width + 0.02) / FIGURE_WIDTH))),
        armY=seat.armHeight * s if not nil(seat.armHeight) else None, scale=s, width=body.bounds.max[0]
        - body.bounds.min[0], depth=body.bounds.max[2] - body.bounds.min[2], height=body.bounds.max[1]
        - body.bounds.min[1]), info))

def finishTable(piece, opts, opts_2):
    """Measures and tags a table. `top` gives `y`, `under` and a `rect` or `circle`."""
    kind, type_, top, edges, rest, api, info, solids = fields(opts_2, kind="table", type="table", top=undefined,
        edges=undefined, rest=undefined, api=Obj(), info=Obj(), solids=None)
    group, name, s, row = piece.group, piece.name, piece.s, piece.row
    if s != 1:
        growTree(group, s)
    def span(o, *_):
        return from_entries([[k, v * s] for k, v in entries(o)]) if o else undefined
    surface = tagSurface(group, merge(Obj(id=f"{text(name)}.top", type=type_, topY=top.y * s,
        underApronY=top.under * s), Obj(circle=merge(span(top.circle), segments=32),
        edges=edges or "user_edge") if top.circle else Obj(rect=span(top.rect), edges=edges)))
    measured = bodySpec(group, row)
    tagFurniture(group, merge(Obj(id=name, kind=kind, com="measured", wallBacked=opts.wallBacked,
        allowContactWith=opts.allowContactWith, solids=solids or fitSolids(group, name)), measured))
    tagAnchors(group, Obj(rest=[growFrame(f, s) for f in rest]))
    src = measured.body.bounds
    min_, max_ = src.min, src.max
    return expose(group, api, Obj(), merge(Obj(variant=row.id, width=max_[0] - min_[0], depth=max_[2] - min_[2],
        height=max_[1] - min_[1], topY=top.y * s, underApronY=top.under * s, surfaceId=surface.id, scale=s), info))

def tableRest(width, y, edge, yaw=0, along=0):
    """Forearm support along a table edge that faces `yaw` from +Z, `edge` metres from the middle."""
    sn, cs = math.sin(yaw), math.cos(yaw)
    inset = edge - 0.12
    return Obj(kind="forearm", at=[sn * inset + cs * along, y, cs * inset - sn * along], y=UP, z=[sn, 0, cs],
        width=width, depth=0.24)

# ── Motion ───────────────────────────────────────────────────────────────────
def createCrossFold(piece, opts):
    """Two frames crossed on a pivot, with a slung seat in two halves between their top rails.
    `axis` is the pivot line (`'x'` or `'z'`); coordinates are `[t, y]` in the plane across it.
    `foot` lists the rounded edges `[t, y, radius]` of the bar that stands at +t, `rail` is the top rail at -t,
    and `closed` the folded half-angle from vertical. Feet never leave the floor.
    """
    axis, pivotY, foot, rail, sag, closed = fields(opts, axis=undefined, pivotY=undefined, foot=undefined,
        rail=undefined, sag=undefined, closed=0.1)
    s = piece.s
    frames = [piece.moving("frameA" if side > 0 else "frameB", 0, pivotY, 0) for side in [1, -1]]
    halves = [piece.moving("slingA" if side > 0 else "slingB", -side * rail[0] if axis == "z" else 0, rail[1],
        -side * rail[0] if axis == "x" else 0) for side in [1, -1]]
    open = math.atan2(rail[0], rail[1] - pivotY)
    chord = math.hypot(rail[0], sag)
    rest = math.atan2(sag, rail[0])
    # Turning about +Z runs the other way in the (x, y) plane than about +X in (z, y).
    sense = 1 if axis == "x" else -1
    state = Obj(fold=0)

    def setFold(u=undefined, *_):
        k = clamp(u, 0, 1)
        state.fold = k
        phi = (open - closed) * k
        c = math.cos(phi)
        sn = math.sin(phi)
        lowest = math.inf
        for i in range(len(foot)):
            lowest = min(lowest, (foot[i][1] - pivotY) * c - foot[i][0] * sn - foot[i][2])
        y = -lowest * s
        ty = rail[1] - pivotY
        # The rail sits at -t on the frame that turns by +phi.
        rt = max(1e-4, rail[0] * c - ty * sn)
        ry = rail[0] * sn + ty * c
        drop = math.sqrt(max(0, chord * chord - min(chord, rt) ** 2))
        slope = math.atan2(drop, rt) - rest
        for i in range(2):
            side = -1 if i else 1
            frames[i].rotation[axis] = side * sense * phi
            frames[i].position.y = y
            put(halves[i].position, "z" if axis == "x" else "x", -side * rt * s)
            halves[i].position.y = y + ry * s
            halves[i].rotation[axis] = side * sense * slope

    return Obj(frames=frames, halves=halves, setFold=setFold, state=state)

def swivelOf(node):
    """Turns `node` about its vertical axis; positive angles follow +Y."""
    def fn(angle=undefined, *_):
        node.rotation.y = angle
    return fn

def createCasters(piece, spots, opts):
    """Casters under a five-armed base. `setRoll(distance, heading)` trails every fork behind the
    travel direction and turns the wheels without slip; the caller moves the chair itself.
    """
    radius, trail = opts.radius, opts.trail
    def fn(item, i):
        x, y, z = take(item, 3)
        fork = piece.moving(f"caster.{text(i)}", x, y, z)
        wheel = piece.moving(f"casterWheel.{text(i)}", 0, radius - y, -trail, fork)
        return Obj(fork=fork, wheel=wheel)
    forks = map_with(spots, fn)

    def setRoll(distance, heading=undefined, *_):
        if heading is undefined:
            heading = 0
        turn = div(distance, radius * piece.s)
        for i in range(len(forks)):
            forks[i].fork.rotation.y = heading
            forks[i].wheel.rotation.x = turn

    return Obj(forks=forks, setRoll=setRoll)

def rockingMotion(body, radius, axisZ=0):
    """Free rocking of a body on circular runners. The runner touches the floor under its centre of
    curvature, so the restoring moment is `m g (R - h)` and the inertia that about the contact.
    """
    h = body.com[1]
    inertia = inertiaAboutAxis(body, [0, 0, axisZ], [1, 0, 0])
    stiffness = body.mass * GRAVITY * (radius - h)
    if not stiffness > 0:
        raise RangeError(f"rockingMotion: a runner of radius {text(radius)} m cannot carry a centre of mass at {text(h)} m")
    omega = math.sqrt(div(stiffness, inertia))
    return Obj(period=div(2 * math.pi, omega), omega=omega, balance=math.atan2(body.com[2] - axisZ, radius - h))

def withSitter(body, opts):
    """The same body with a sitter of `mass`: a trunk upright at `[0, seatY, z]`, legs left out."""
    mass, seatY, z = fields(opts, mass=70, seatY=undefined, z=0)
    return composeBody([body, cylinderPart(Obj(material=1000, radius=math.sqrt(0.75 * mass / (1000 * math.pi * 0.75)),
        length=0.75, at=[0, seatY + 0.33, z]))])

def rockAngle(t, opts):
    """Rocking angle at `t` seconds after letting go at `amplitude`; pure and seek-safe."""
    amplitude, period, zeta, phase = fields(opts, amplitude=undefined, period=undefined, zeta=0.03, phase=0)
    return swingAngle(t, Obj(amplitude=amplitude, omega=div(2 * math.pi, period), zeta=zeta, phase=phase))

def createRocker(node, radius, axisZ=0):
    """Pose setter of a rocker on runners of `radius` centred over `axisZ`: rolls without slipping."""
    def fn(angle=undefined, *_):
        c = math.cos(angle)
        s = math.sin(angle)
        node.rotation.x = angle
        node.position.y = radius - radius * c + axisZ * s
        node.position.z = axisZ + radius * angle - radius * s - axisZ * c
    return fn

def stanceFor(figure, place):
    """`footForward` for the sitting controllers: how far ahead of the hips a figure's feet belong so
    that its calves clear the front of the seat and any foot rail, within what its legs can reach.
    """
    src = figure.dims
    scale, legReach, seatDrop, ankle = src.scale, src.legReach, src.seatDrop, src.ankle
    hip = anchorsOf(place).seat.height + seatDrop
    drop = hip - ankle
    src_2 = place.userData.info or Obj()
    ahead, rail = fields(src_2, ahead=0, rail=None)
    calf = 0.085 * scale
    wanted = max(0.36 * scale, ahead + calf)
    # A leg stretched over a rail passes it on the line from hip to ankle.
    if rail:
        wanted = max(wanted, div((rail.ahead + calf) * drop, hip - rail.y))
    return min(wanted, 0.98 * math.sqrt(max(0, legReach * legReach - drop * drop)))

# ── Pairing ──────────────────────────────────────────────────────────────────
def pairSeating(piece, table, opts=undefined):
    """Pairs any seat of the engine with a table and, unless `move` is false, sets it in place.
    Chairs and stools go through `pairChairToDesk` and its 220 mm of knee room; a legless seat at
    a low table needs `FLOOR_LAP_CLEARANCE` for folded thighs. `along` slides the seat along the
    edge, `yaw` picks the side of the table (0 is its +Z edge). Arms that would strike the top
    keep the seat outside the edge. Returns `{ clearance, required, reach, mode }`.
    """
    surfaceId, along, yaw, reach, move = fields(opts, surfaceId=None, along=0, yaw=0, reach=TABLE_REACH, move=True)
    info = piece.userData.info or Obj()
    legless = bool(get(get(get(piece.userData.nx, "anchors"), "seat"), "legless"))
    surfaces = get(table.userData.nx, "surfaces") or []
    tag = next((q for q in surfaces if same(q.id, surfaceId or get(table.userData.info, "surfaceId"))),
        undefined) or js_at(surfaces, 0)
    clearance = undefined
    if legless:
        if not tag or nil(tag.underApronY):
            raise Error("pairSeating: table has no apron datum")
        clearance = tag.underApronY - info.seatY
        if clearance < FLOOR_LAP_CLEARANCE - 1e-9:
            raise Error(f"pairSeating: {text(piece.name)} under {text(table.name)} leaves {fixed(clearance * 1000, 0)} mm; {text(FLOOR_LAP_CLEARANCE * 1000)} mm required")
        piece.userData.nx.furniture.pairedSurfaceId = tag.id
    else:
        clearance = pairChairToDesk(piece, table, surfaceId)
    # Distance from the table origin to its edge in the chosen direction.
    sn, cs = math.sin(yaw), math.cos(yaw)
    edge = -math.inf
    for x, z, *_ in tag.polygon:
        edge = max(edge, x * sn + z * cs)
    sitZ = default(info.sitZ, 0)
    stand = reach
    if not nil(info.armY) and info.armY > tag.underApronY - 0.01:
        front = -math.inf
        for box in piece.userData.nx.furniture.solids:
            if box.max[1] > tag.underApronY - 0.01:
                front = max(front, box.max[2])
        stand = max(reach, front - sitZ + 0.02)
    if move:
        # The sitter looks back at the table, so the piece turns half a circle from the edge normal.
        far = edge + stand + sitZ
        x = sn * far + cs * along
        z = cs * far - sn * along
        ts, tc = math.sin(table.rotation.y), math.cos(table.rotation.y)
        piece.position.set(table.position.x + x * tc + z * ts, piece.position.y if legless else table.position.y,
            table.position.z - x * ts + z * tc)
        piece.rotation.y = table.rotation.y + yaw + math.pi
    return Obj(clearance=clearance, required=FLOOR_LAP_CLEARANCE if legless else 0.22, reach=stand,
        mode="floor" if legless else "chair")

# ── Checks ───────────────────────────────────────────────────────────────────
# Narrowest share of a bench (m) that seats one adult.
PLACE_WIDTH_MIN = 0.44

def auditSeatPlaces(piece):
    """What the plausibility gates cannot see from one frame per object: that every sitter place lies
    on the built seat (`PLACE_OFF_SEAT`), looks the way its group does (`PLACE_AXES`), leaves its
    neighbour room (`PLACE_CROWDED`), and that the piece stands under the seating load table with
    the load at its real front edge (`EDGE_LOAD`). Run it at the pose the piece was built in.
    """
    violations = []
    def fail(code, place=undefined, measured=undefined, required=undefined, *_):
        return push(violations, Obj(code=code, id=piece.name, place=place, measured=measured, required=required))
    places = (piece.userData.anchors if truthy(piece.userData.anchors) else Obj()).places
    if places is undefined:
        places = []
    info = piece.userData.info
    body = piece.userData.nx.physics
    tris = localTriangles(piece)
    def fn(place):
        frame = anchorsOf(place).seat
        m = T.Matrix4()
        o = frame.node
        while o != piece:
            o.updateMatrix()
            m.premultiply(o.matrix)
            o = o.parent
        return Obj(frame=frame, at=T.Vector3().setFromMatrixPosition(m).toArray())
    seats = [fn(v) for v in places]
    for i, item in enumerate(seats):
        frame, at = item.frame, item.at
        hit = surfaceAlong(tris, at, UP, 0.12)
        gap = abs(hit[1] - at[1]) if truthy(hit) else math.inf
        if gap > 0.003:
            fail("PLACE_OFF_SEAT", i, gap, 0.003)
        if not (frame.y[1] > 0.5 and frame.z[2] > 0.5 and abs(frame.z[0]) < 1e-6):
            fail("PLACE_AXES", i, [frame.y, frame.z], "+Y up, +Z ahead")
        if i > 0:
            apart = math.hypot(at[0] - js_at(seats, i - 1).at[0], at[2] - js_at(seats, i - 1).at[2])
            if apart < PLACE_WIDTH_MIN * info.scale - 1e-6:
                fail("PLACE_CROWDED", i, apart, PLACE_WIDTH_MIN * info.scale)
    whole = anchorsOf(piece).seat
    if body.support and not whole.legless and abs(whole.z[0]) < 0.5:
        cases = seatLoadCases(Obj(seatY=whole.height, seatWidth=info.seatWidth, seatFrontZ=info.seatFrontZ,
            backY=whole.backHeight, loadZ=info.sitZ))
        for c in cases:
            tip = loadedTip(body, body.support, c.loads)
            if not tip.stable:
                fail("EDGE_LOAD", c.name, tip.overturning, tip.restoring)
    return Obj(ok=len(violations) == 0, violations=violations, places=len(places))



# Written by hand: numpy vectorization of fitSolids, surfacePoints, boundsWithin, enclosed, columns and surfaceAlong.
import numpy as _np


def _as_tris(tris):
    if isinstance(tris, _np.ndarray):
        arr = tris
    else:
        arr = _np.asarray(tris, dtype=_np.float64)
    n = (arr.size // 9) * 9
    if n == 0:
        return _np.empty((0, 3, 3), dtype=_np.float64)
    return arr.ravel()[:n].astype(_np.float64, copy=False).reshape(-1, 3, 3)


def _winding_inside_exact(px, py, pz, a, b, c):
    """Exact Van Oosterom & Strackee solid-angle test for one 3D point."""
    pax = a[:, 0] - px; pay = a[:, 1] - py; paz = a[:, 2] - pz
    pbx = b[:, 0] - px; pby = b[:, 1] - py; pbz = b[:, 2] - pz
    pcx = c[:, 0] - px; pcy = c[:, 1] - py; pcz = c[:, 2] - pz
    la = _np.sqrt(pax * pax + pay * pay + paz * paz)
    lb = _np.sqrt(pbx * pbx + pby * pby + pbz * pbz)
    lc = _np.sqrt(pcx * pcx + pcy * pcy + pcz * pcz)
    ok = (la >= 1e-12) & (lb >= 1e-12) & (lc >= 1e-12)
    if not ok.any():
        return False
    pax = pax[ok]; pay = pay[ok]; paz = paz[ok]
    pbx = pbx[ok]; pby = pby[ok]; pbz = pbz[ok]
    pcx = pcx[ok]; pcy = pcy[ok]; pcz = pcz[ok]
    la = la[ok]; lb = lb[ok]; lc = lc[ok]
    num = pax * (pby * pcz - pbz * pcy) + pay * (pbz * pcx - pbx * pcz) + paz * (pbx * pcy - pby * pcx)
    ab = pax * pbx + pay * pby + paz * pbz
    bc = pbx * pcx + pby * pcy + pbz * pcz
    ca = pcx * pax + pcy * pay + pcz * paz
    den = la * lb * lc + ab * lc + bc * la + ca * lb
    omega = float(2.0 * _np.arctan2(num, den).sum())
    return abs(omega) > 2.0 * math.pi


def _winding_inside_batch(pts, t, tmin, tmax):
    """Fast signed +X ray winding count with exact Van Oosterom fallback on edge grazes."""
    a, b, c = t[:, 0], t[:, 1], t[:, 2]
    tx_max = tmax[:, 0]
    ty_min, ty_max = tmin[:, 1], tmax[:, 1]
    tz_min, tz_max = tmin[:, 2], tmax[:, 2]
    out = []
    for px, py, pz in pts:
        m = (tx_max >= px) & (ty_min <= py) & (ty_max >= py) & (tz_min <= pz) & (tz_max >= pz)
        if not m.any():
            out.append(False)
            continue
        sub = t[m]
        ay = sub[:, 0, 1] - py; az = sub[:, 0, 2] - pz
        by = sub[:, 1, 1] - py; bz = sub[:, 1, 2] - pz
        cy = sub[:, 2, 1] - py; cz = sub[:, 2, 2] - pz
        e0 = by * cz - bz * cy
        e1 = cy * az - cz * ay
        e2 = ay * bz - az * by
        pos_h = (e0 > 1e-12) & (e1 > 1e-12) & (e2 > 1e-12)
        neg_h = (e0 < -1e-12) & (e1 < -1e-12) & (e2 < -1e-12)
        near_edge = (
            ((e0 >= -1e-12) & (e1 >= -1e-12) & (e2 >= -1e-12) & ~pos_h) |
            ((e0 <= 1e-12) & (e1 <= 1e-12) & (e2 <= 1e-12) & ~neg_h)
        )
        if near_edge.any():
            out.append(_winding_inside_exact(px, py, pz, a, b, c))
            continue
        hit = pos_h | neg_h
        if not hit.any():
            out.append(False)
            continue
        h_e0, h_e1, h_e2 = e0[hit], e1[hit], e2[hit]
        s = h_e0 + h_e1 + h_e2
        h_sub = sub[hit]
        x_hit = (h_e0 * (h_sub[:, 0, 0] - px) + h_e1 * (h_sub[:, 1, 0] - px) + h_e2 * (h_sub[:, 2, 0] - px)) / s
        if (_np.abs(x_hit) < 1e-9).any():
            out.append(_winding_inside_exact(px, py, pz, a, b, c))
            continue
        fwd = x_hit > 0.0
        winding = int(_np.where(s[fwd] > 0.0, 1, -1).sum()) if fwd.any() else 0
        out.append(winding != 0)
    return out


def surfacePoints(tris, step):
    """Sample points spread over a triangle soup no further apart than `step`."""
    t = _as_tris(tris)
    if not len(t):
        return _np.empty(0, dtype=_np.float64)
    s0 = _np.linalg.norm(t[:, 0] - t[:, 1], axis=1)
    s1 = _np.linalg.norm(t[:, 1] - t[:, 2], axis=1)
    s2 = _np.linalg.norm(t[:, 2] - t[:, 0], axis=1)
    max_s = _np.maximum(_np.maximum(s0, s1), s2)
    ns = _np.maximum(1, _np.ceil(max_s / step).astype(_np.int64))
    chunks = []
    for n in _np.unique(ns):
        n_int = int(n)
        sub = t[ns == n_int]
        inv_n = 1.0 / n_int
        weights = [
            (u * inv_n, v * inv_n, (n_int - u - v) * inv_n)
            for u in range(n_int + 1) for v in range(n_int - u + 1)
        ]
        w_arr = _np.asarray(weights, dtype=_np.float64)
        pts = _np.einsum('mij,ki->mkj', sub, w_arr)
        chunks.append(pts.reshape(-1))
    return _np.concatenate(chunks) if len(chunks) > 1 else chunks[0]


def _bounds_within_cached(t, tmin, tmax, gmin, gmax, lo, hi, full_mesh=None, clip_axes=(0, 1, 2)):
    lo0, lo1, lo2 = float(lo[0]), float(lo[1]), float(lo[2])
    hi0, hi1, hi2 = float(hi[0]), float(hi[1]), float(hi[2])
    if full_mesh is None and (gmax[0] < lo0 or gmin[0] > hi0 or gmax[1] < lo1 or gmin[1] > hi1 or gmax[2] < lo2
            or gmin[2] > hi2):
        return None
    if full_mesh is None and (gmin[0] >= lo0 and gmax[0] <= hi0 and gmin[1] >= lo1 and gmax[1] <= hi1 and gmin[2] >= lo2
            and gmax[2] <= hi2):
        return Obj(
            min=[float(gmin[0]), float(gmin[1]), float(gmin[2])],
            max=[float(gmax[0]), float(gmax[1]), float(gmax[2])],
        ) if (gmin[0] < gmax[0] and gmin[1] < gmax[1] and gmin[2] < gmax[2]) else None

    if len(clip_axes) == 1:
        ax = clip_axes[0]
        overlap = (tmax[:, ax] >= lo[ax]) & (tmin[:, ax] <= hi[ax])
    elif len(clip_axes) == 2:
        a0, a1 = clip_axes
        overlap = (tmax[:, a0] >= lo[a0]) & (tmin[:, a0] <= hi[a0]) & (tmax[:, a1] >= lo[a1]) & (tmin[:, a1] <= hi[a1])
    else:
        overlap = (
            (tmax[:, 0] >= lo0) & (tmin[:, 0] <= hi0) &
            (tmax[:, 1] >= lo1) & (tmin[:, 1] <= hi1) &
            (tmax[:, 2] >= lo2) & (tmin[:, 2] <= hi2)
        )
    min_ = [math.inf, math.inf, math.inf]
    max_ = [-math.inf, -math.inf, -math.inf]

    if overlap.any():
        t_ov = t[overlap]
        tmin_ov = tmin[overlap]
        tmax_ov = tmax[overlap]
        if len(clip_axes) == 1:
            ax = clip_axes[0]
            fully_in = (tmin_ov[:, ax] >= lo[ax]) & (tmax_ov[:, ax] <= hi[ax])
        elif len(clip_axes) == 2:
            a0, a1 = clip_axes
            fully_in = (tmin_ov[:, a0] >= lo[a0]) & (tmax_ov[:, a0] <= hi[a0]) & (tmin_ov[:,
                a1] >= lo[a1]) & (tmax_ov[:, a1] <= hi[a1])
        else:
            fully_in = (
                (tmin_ov[:, 0] >= lo0) & (tmax_ov[:, 0] <= hi0) &
                (tmin_ov[:, 1] >= lo1) & (tmax_ov[:, 1] <= hi1) &
                (tmin_ov[:, 2] >= lo2) & (tmax_ov[:, 2] <= hi2)
            )
        if fully_in.any():
            f_min = tmin_ov[fully_in].min(axis=0)
            f_max = tmax_ov[fully_in].max(axis=0)
            min_ = [float(f_min[0]), float(f_min[1]), float(f_min[2])]
            max_ = [float(f_max[0]), float(f_max[1]), float(f_max[2])]

        straddle = ~fully_in
        if straddle.any():
            st = t_ov[straddle]
            if len(clip_axes) == 1:
                ax = clip_axes[0]
                v_in = (st[:, :, ax] >= lo[ax]) & (st[:, :, ax] <= hi[ax])
            elif len(clip_axes) == 2:
                a0, a1 = clip_axes
                v_in = (st[:, :, a0] >= lo[a0]) & (st[:, :, a0] <= hi[a0]) & (st[:, :, a1] >= lo[a1]) & (st[:, :,
                    a1] <= hi[a1])
            else:
                v_in = (
                    (st[:, :, 0] >= lo0) & (st[:, :, 0] <= hi0) &
                    (st[:, :, 1] >= lo1) & (st[:, :, 1] <= hi1) &
                    (st[:, :, 2] >= lo2) & (st[:, :, 2] <= hi2)
                )
            if v_in.any():
                pts_in = st[v_in]
                pmin = pts_in.min(axis=0)
                pmax = pts_in.max(axis=0)
                if float(pmin[0]) < min_[0]: min_[0] = float(pmin[0])
                if float(pmin[1]) < min_[1]: min_[1] = float(pmin[1])
                if float(pmin[2]) < min_[2]: min_[2] = float(pmin[2])
                if float(pmax[0]) > max_[0]: max_[0] = float(pmax[0])
                if float(pmax[1]) > max_[1]: max_[1] = float(pmax[1])
                if float(pmax[2]) > max_[2]: max_[2] = float(pmax[2])

            cmin = _np.maximum(tmin_ov[straddle], (lo0, lo1, lo2))
            cmax = _np.minimum(tmax_ov[straddle], (hi0, hi1, hi2))
            can_expand = (
                (cmin[:, 0] < min_[0]) | (cmin[:, 1] < min_[1]) | (cmin[:, 2] < min_[2]) |
                (cmax[:, 0] > max_[0]) | (cmax[:, 1] > max_[1]) | (cmax[:, 2] > max_[2])
            )
            if can_expand.any():
                se = st[can_expand]
                if len(clip_axes) == 1:
                    ax = clip_axes[0]
                    p_e = se
                    q_e = se[:, (1, 2, 0), :]
                    for lim in (float(lo[ax]), float(hi[ax])):
                        dp = p_e[:, :, ax] - lim
                        dq = q_e[:, :, ax] - lim
                        cr = (dp * dq) < 0.0
                        if cr.any():
                            pc = p_e[cr]
                            qc = q_e[cr]
                            dpc = dp[cr]
                            frac = dpc / (dpc - dq[cr])
                            ipts = pc + (qc - pc) * frac[:, None]
                            imin = ipts.min(axis=0)
                            imax = ipts.max(axis=0)
                            if float(imin[0]) < min_[0]: min_[0] = float(imin[0])
                            if float(imin[1]) < min_[1]: min_[1] = float(imin[1])
                            if float(imin[2]) < min_[2]: min_[2] = float(imin[2])
                            if float(imax[0]) > max_[0]: max_[0] = float(imax[0])
                            if float(imax[1]) > max_[1]: max_[1] = float(imax[1])
                            if float(imax[2]) > max_[2]: max_[2] = float(imax[2])
                elif len(clip_axes) == 2:
                    a0, a1 = clip_axes
                    c2 = 3 - a0 - a1
                    la0, ha0 = float(lo[a0]), float(hi[a0])
                    la1, ha1 = float(lo[a1]), float(hi[a1])
                    p_e = se
                    q_e = se[:, (1, 2, 0), :]
                    for ax, oth, lim, lo_o, hi_o in (
                        (a0, a1, la0, la1, ha1),
                        (a0, a1, ha0, la1, ha1),
                        (a1, a0, la1, la0, ha0),
                        (a1, a0, ha1, la0, ha0),
                    ):
                        dp = p_e[:, :, ax] - lim
                        dq = q_e[:, :, ax] - lim
                        cr = (dp * dq) < 0.0
                        if cr.any():
                            pc = p_e[cr]
                            qc = q_e[cr]
                            dpc = dp[cr]
                            frac = dpc / (dpc - dq[cr])
                            ov = pc[:, oth] + (qc[:, oth] - pc[:, oth]) * frac
                            ok = (ov >= lo_o) & (ov <= hi_o)
                            if ok.any():
                                ipts = pc[ok] + (qc[ok] - pc[ok]) * frac[ok, None]
                                imin = ipts.min(axis=0)
                                imax = ipts.max(axis=0)
                                if float(imin[0]) < min_[0]: min_[0] = float(imin[0])
                                if float(imin[1]) < min_[1]: min_[1] = float(imin[1])
                                if float(imin[2]) < min_[2]: min_[2] = float(imin[2])
                                if float(imax[0]) > max_[0]: max_[0] = float(imax[0])
                                if float(imax[1]) > max_[1]: max_[1] = float(imax[1])
                                if float(imax[2]) > max_[2]: max_[2] = float(imax[2])
                    # Prism corner-line intersections with triangle interiors in the (a0, a1) plane.
                    t0, t1, t2 = se[:, 0], se[:, 1], se[:, 2]
                    t0a, t0b, t0c = t0[:, a0], t0[:, a1], t0[:, c2]
                    t1a, t1b, t1c = t1[:, a0], t1[:, a1], t1[:, c2]
                    t2a, t2b, t2c = t2[:, a0], t2[:, a1], t2[:, c2]
                    area2 = (t1a - t0a) * (t2b - t0b) - (t1b - t0b) * (t2a - t0a)
                    nz = _np.abs(area2) > 1e-15
                    if nz.any():
                        t0a, t0b, t0c = t0a[nz], t0b[nz], t0c[nz]
                        t1a, t1b, t1c = t1a[nz], t1b[nz], t1c[nz]
                        t2a, t2b, t2c = t2a[nz], t2b[nz], t2c[nz]
                        a2 = area2[nz]
                        pos_a = a2 > 0.0
                        for ca, cb in ((la0, la1), (la0, ha1), (ha0, la1), (ha0, ha1)):
                            w0 = (t1a - ca) * (t2b - cb) - (t1b - cb) * (t2a - ca)
                            w1 = (t2a - ca) * (t0b - cb) - (t2b - cb) * (t0a - ca)
                            w2 = a2 - w0 - w1
                            hit = _np.where(pos_a, (w0 >= 0.0) & (w1 >= 0.0) & (w2 >= 0.0),
                                (w0 <= 0.0) & (w1 <= 0.0) & (w2 <= 0.0))
                            if hit.any():
                                vc = (w0[hit] * t0c[hit] + w1[hit] * t1c[hit] + w2[hit] * t2c[hit]) / a2[hit]
                                v_lo = float(vc.min())
                                v_hi = float(vc.max())
                                if ca < min_[a0]: min_[a0] = ca
                                if ca > max_[a0]: max_[a0] = ca
                                if cb < min_[a1]: min_[a1] = cb
                                if cb > max_[a1]: max_[a1] = cb
                                if v_lo < min_[c2]: min_[c2] = v_lo
                                if v_hi > max_[c2]: max_[c2] = v_hi
                else:
                    for tri, tl, th in zip(se.tolist(), cmin[can_expand].tolist(), cmax[can_expand].tolist()):
                        if (
                            tl[0] >= min_[0] and tl[1] >= min_[1] and tl[2] >= min_[2]
                            and th[0] <= max_[0] and th[1] <= max_[1] and th[2] <= max_[2]
                        ):
                            continue
                        poly = tri
                        for k in clip_axes:
                            if not poly:
                                break
                            lk, hk = float(lo[k]), float(hi[k])
                            for limit, sign in ((lk, 1.0), (hk, -1.0)):
                                if all(sign * (p[k] - limit) >= 0.0 for p in poly):
                                    continue
                                nxt = []
                                m = len(poly)
                                for e in range(m):
                                    p = poly[e]
                                    q = poly[e + 1 if e + 1 < m else 0]
                                    dp = sign * (p[k] - limit)
                                    dq = sign * (q[k] - limit)
                                    if dp >= 0.0:
                                        nxt.append(p)
                                    if dp * dq < 0.0:
                                        frac = dp / (dp - dq)
                                        nxt.append([p[0] + (q[0] - p[0]) * frac,
                                                    p[1] + (q[1] - p[1]) * frac,
                                                    p[2] + (q[2] - p[2]) * frac])
                                poly = nxt
                                if not poly:
                                    break
                        for p in poly:
                            if p[0] < min_[0]: min_[0] = p[0]
                            if p[1] < min_[1]: min_[1] = p[1]
                            if p[2] < min_[2]: min_[2] = p[2]
                            if p[0] > max_[0]: max_[0] = p[0]
                            if p[1] > max_[1]: max_[1] = p[1]
                            if p[2] > max_[2]: max_[2] = p[2]

    ft, ftmin, ftmax, fgmin, fgmax = full_mesh if full_mesh is not None else (t, tmin, tmax, gmin, gmax)
    cand = []
    for c in range(8):
        px = hi0 - 1e-6 if (c & 1) else lo0 + 1e-6
        py = hi1 - 1e-6 if (c & 2) else lo1 + 1e-6
        pz = hi2 - 1e-6 if (c & 4) else lo2 + 1e-6
        if px < fgmin[0] or px > fgmax[0] or py < fgmin[1] or py > fgmax[1] or pz < fgmin[2] or pz > fgmax[2]:
            continue
        if min_[0] <= px <= max_[0] and min_[1] <= py <= max_[1] and min_[2] <= pz <= max_[2]:
            continue
        cand.append((px, py, pz))
    if cand:
        for (px, py, pz), inside in zip(cand, _winding_inside_batch(cand, ft, ftmin, ftmax)):
            if inside:
                if px < min_[0]: min_[0] = px
                if py < min_[1]: min_[1] = py
                if pz < min_[2]: min_[2] = pz
                if px > max_[0]: max_[0] = px
                if py > max_[1]: max_[1] = py
                if pz > max_[2]: max_[2] = pz

    return Obj(min=min_, max=max_) if (min_[0] < max_[0] and min_[1] < max_[1] and min_[2] < max_[2]) else None


def boundsWithin(tris, lo, hi):
    """Bounds of the part of a closed triangle soup inside a box; `None` where nothing is left."""
    t = _as_tris(tris)
    if not len(t):
        return None
    tmin = t.min(axis=1)
    tmax = t.max(axis=1)
    return _bounds_within_cached(t, tmin, tmax, tmin.min(axis=0), tmax.max(axis=0), lo, hi)


def enclosed(tris):
    """Volume enclosed by a closed triangle soup."""
    t = _as_tris(tris)
    if not len(t):
        return 0.0
    a, b, c = t[:, 0], t[:, 1], t[:, 2]
    det = (
        a[:, 0] * (b[:, 1] * c[:, 2] - b[:, 2] * c[:, 1])
        + a[:, 1] * (b[:, 2] * c[:, 0] - b[:, 0] * c[:, 2])
        + a[:, 2] * (b[:, 0] * c[:, 1] - b[:, 1] * c[:, 0])
    )
    return abs(float(det.sum())) / 6.0


def _columns_np(pts, whole, a, b):
    grid_arr = _np.empty((FINE * FINE, 6), dtype=_np.float64)
    grid_arr[:, :3] = math.inf
    grid_arr[:, 3:] = -math.inf
    if len(pts):
        span_a = float(whole.max[a] - whole.min[a])
        span_b = float(whole.max[b] - whole.min[b])
        ka = FINE / span_a if span_a else 0.0
        kb = FINE / span_b if span_b else 0.0
        u = _np.clip(_np.floor((pts[:, a] - float(whole.min[a])) * ka).astype(_np.int32), 0, FINE - 1)
        v = _np.clip(_np.floor((pts[:, b] - float(whole.min[b])) * kb).astype(_np.int32), 0, FINE - 1)
        idx = (u * FINE + v).astype(_np.uint8)
        order = _np.argsort(idx, kind='stable')
        idx_s = idx[order]
        pts_s = pts[order]
        counts = _np.bincount(idx_s, minlength=FINE * FINE)
        nz = _np.flatnonzero(counts)
        starts = _np.empty(len(nz), dtype=_np.int64)
        starts[0] = 0
        if len(nz) > 1:
            _np.cumsum(counts[nz[:-1]], out=starts[1:])
        grid_arr[nz, :3] = _np.minimum.reduceat(pts_s, starts, axis=0)
        grid_arr[nz, 3:] = _np.maximum.reduceat(pts_s, starts, axis=0)
    return grid_arr.reshape(FINE, FINE, 6)


def columns(points, whole, a, b):
    """Bounds of `points` in each of the 12 by 12 columns across axes `a` and `b`, six numbers a cell."""
    pts = _np.asarray(points, dtype=_np.float64).reshape(-1, 3)
    grid_arr = _columns_np(pts, whole, a, b)
    out = Float64Array(0)
    out.frombytes(grid_arr.ravel().tobytes())
    return out


def _partition_row_reduced(rmin_3d, rmax_3d, n_cnt, m_cnt):
    """Partition pre-row-reduced `(n, 12, 3)` grids into `m_cnt` columns and merge adjacent cells."""
    ni, mi = int(n_cnt), int(m_cnt)
    if mi == 1:
        bmin = rmin_3d.min(axis=1)
        bmax = rmax_3d.max(axis=1)
        valid = bmin[:, 0] < math.inf
        if not valid.any():
            return []
        d = _np.maximum(1e-4, bmax[valid] - bmin[valid])
        vols = (d[:, 0] * d[:, 1] * d[:, 2]).tolist()
        us = _np.flatnonzero(valid).tolist()
        bm = bmin[valid].tolist()
        bx = bmax[valid].tolist()
        return [(bm[i], bx[i], us[i], 0, 0, vols[i]) for i in range(len(us))]
    sv = FINE // mi
    bmin = rmin_3d.reshape(ni, mi, sv, 3).min(axis=2).tolist()
    bmax = rmax_3d.reshape(ni, mi, sv, 3).max(axis=2).tolist()
    inf = math.inf
    cells = []
    for u in range(ni):
        rmin = bmin[u]
        rmax = bmax[u]
        for v in range(mi):
            cmin = rmin[v]
            if cmin[0] == inf:
                continue
            cmax = rmax[v]
            if cells:
                last = cells[-1]
                if last[2] == u and last[4] == v - 1:
                    lmin, lmax = last[0], last[1]
                    jmin0 = lmin[0] if lmin[0] < cmin[0] else cmin[0]
                    jmin1 = lmin[1] if lmin[1] < cmin[1] else cmin[1]
                    jmin2 = lmin[2] if lmin[2] < cmin[2] else cmin[2]
                    jmax0 = lmax[0] if lmax[0] > cmax[0] else cmax[0]
                    jmax1 = lmax[1] if lmax[1] > cmax[1] else cmax[1]
                    jmax2 = lmax[2] if lmax[2] > cmax[2] else cmax[2]
                    dxj = jmax0 - jmin0; dyj = jmax1 - jmin1; dzj = jmax2 - jmin2
                    vj = (dxj if dxj > 1e-4 else 1e-4) * (dyj if dyj > 1e-4 else 1e-4) * (dzj if dzj > 1e-4 else 1e-4)
                    dxl = lmax[0] - lmin[0]; dyl = lmax[1] - lmin[1]; dzl = lmax[2] - lmin[2]
                    vl = (dxl if dxl > 1e-4 else 1e-4) * (dyl if dyl > 1e-4 else 1e-4) * (dzl if dzl > 1e-4 else 1e-4)
                    dxc = cmax[0] - cmin[0]; dyc = cmax[1] - cmin[1]; dzc = cmax[2] - cmin[2]
                    vc = (dxc if dxc > 1e-4 else 1e-4) * (dyc if dyc > 1e-4 else 1e-4) * (dzc if dzc > 1e-4 else 1e-4)
                    if vj < 1.06 * (vl + vc):
                        cells[-1] = ([jmin0, jmin1, jmin2], [jmax0, jmax1, jmax2], u, last[3], v, vj)
                        continue
            dx = cmax[0] - cmin[0]; dy = cmax[1] - cmin[1]; dz = cmax[2] - cmin[2]
            vc = (dx if dx > 1e-4 else 1e-4) * (dy if dy > 1e-4 else 1e-4) * (dz if dz > 1e-4 else 1e-4)
            cells.append((cmin, cmax, u, v, v, vc))
    return cells


def _partition_blocks(g_3d, n, m):
    ni = int(n)
    su = FINE // ni
    rmin = g_3d[..., :3].reshape(ni, su, FINE, 3).min(axis=1)
    rmax = g_3d[..., 3:].reshape(ni, su, FINE, 3).max(axis=1)
    return _partition_row_reduced(rmin, rmax, ni, m)


def partition(grid, turned, n, m, *_):
    """Boxes over a column grid cut into `n` slices, each cut into `m`, merging adjacent cells."""
    g = _np.asarray(grid, dtype=_np.float64).reshape(FINE, FINE, 6)
    if turned:
        g = g.transpose(1, 0, 2)
    return [
        Obj({"min": c[0], "max": c[1], "slice": c[2], "from": c[3], "to": c[4]})
        for c in _partition_blocks(g, n, m)
    ]


def _surface_points_dedup(t, p_unique, step):
    """Unique surface sample points for column bounds: avoids 6x vertex duplication on fine meshes."""
    if not len(t):
        return _np.empty((0, 3), dtype=_np.float64)
    s0 = _np.linalg.norm(t[:, 0] - t[:, 1], axis=1)
    s1 = _np.linalg.norm(t[:, 1] - t[:, 2], axis=1)
    s2 = _np.linalg.norm(t[:, 2] - t[:, 0], axis=1)
    max_s = _np.maximum(_np.maximum(s0, s1), s2)
    ns = _np.maximum(1, _np.ceil(max_s / step).astype(_np.int64))
    chunks = [p_unique]
    large = ns > 1
    if large.any():
        t_lg = t[large]
        ns_lg = ns[large]
        for n in _np.unique(ns_lg):
            n_int = int(n)
            sub = t_lg[ns_lg == n_int]
            inv_n = 1.0 / n_int
            # Skip the 3 corners (u==n, v==n, u==v==0) since p_unique already holds every mesh vertex.
            weights = [
                (u * inv_n, v * inv_n, (n_int - u - v) * inv_n)
                for u in range(n_int + 1)
                for v in range(n_int - u + 1)
                if not ((u == 0 and v == 0) or (u == n_int and v == 0) or (u == 0 and v == n_int))
            ]
            if weights:
                w_arr = _np.asarray(weights, dtype=_np.float64)
                chunks.append(_np.einsum('mij,ki->mkj', sub, w_arr).reshape(-1, 3))
    return _np.vstack(chunks) if len(chunks) > 1 else chunks[0]


def _voxel_grids_3(pts, whole):
    """Bin `pts` once into a 12x12x12 voxel grid and project to all 3 column planes bit-identically."""
    n_vox = FINE * FINE * FINE
    vmin = _np.full((n_vox, 3), math.inf, dtype=_np.float64)
    vmax = _np.full((n_vox, 3), -math.inf, dtype=_np.float64)
    if len(pts):
        wmin = whole.min
        wmax = whole.max
        s0 = float(wmax[0] - wmin[0])
        s1 = float(wmax[1] - wmin[1])
        s2 = float(wmax[2] - wmin[2])
        b0 = _np.clip(_np.floor((pts[:, 0] - float(wmin[0])) * (FINE / s0 if s0 else 0.0)).astype(_np.int32), 0,
            FINE - 1)
        b1 = _np.clip(_np.floor((pts[:, 1] - float(wmin[1])) * (FINE / s1 if s1 else 0.0)).astype(_np.int32), 0,
            FINE - 1)
        b2 = _np.clip(_np.floor((pts[:, 2] - float(wmin[2])) * (FINE / s2 if s2 else 0.0)).astype(_np.int32), 0,
            FINE - 1)
        vid = b0 * (FINE * FINE) + b1 * FINE + b2
        order = _np.argsort(vid, kind='quicksort')
        vid_s = vid[order]
        pts_s = pts[order]
        counts = _np.bincount(vid_s, minlength=n_vox)
        nz = _np.flatnonzero(counts)
        starts = _np.empty(len(nz), dtype=_np.int64)
        starts[0] = 0
        if len(nz) > 1:
            _np.cumsum(counts[nz[:-1]], out=starts[1:])
        vmin[nz] = _np.minimum.reduceat(pts_s, starts, axis=0)
        vmax[nz] = _np.maximum.reduceat(pts_s, starts, axis=0)
    vmin = vmin.reshape(FINE, FINE, FINE, 3)
    vmax = vmax.reshape(FINE, FINE, FINE, 3)
    # Projections onto (0, 1), (0, 2), (1, 2) match _columns_np to the last IEEE-754 bit.
    g01 = _np.concatenate((vmin.min(axis=2), vmax.max(axis=2)), axis=2)
    g02 = _np.concatenate((vmin.min(axis=1), vmax.max(axis=1)), axis=2)
    g12 = _np.concatenate((vmin.min(axis=0), vmax.max(axis=0)), axis=2)
    return {(0, 1): g01, (0, 2): g02, (1, 2): g12}


def fitSolids(root, name):
    """Collision boxes fitted to the finished meshes (numpy vectorized)."""
    root.updateWorldMatrix(True, True)
    inverse = T.Matrix4().copy(root.matrixWorld).invert()
    local = T.Matrix4()
    solids = []

    def fn(mesh):
        if not get(mesh, "isMesh") or mesh.userData.nxNoCollide:
            return
        local.multiplyMatrices(inverse, mesh.matrixWorld)
        pos = mesh.geometry.attributes.position
        index = mesh.geometry.index
        p_arr = _np.asarray(pos.array, dtype=_np.float64)[:pos.count * 3].reshape(-1, 3)
        m = _np.asarray(local.elements, dtype=_np.float64).reshape(4, 4).T
        has_w = bool(m[3, 0] or m[3, 1] or m[3, 2] or m[3, 3] != 1.0)
        p_world = p_arr @ m[:3, :3].T + m[:3, 3]
        if has_w:
            p_world = p_world / (p_arr @ m[3, :3] + m[3, 3])[:, None]
        if index:
            idx_arr = _np.asarray(index.array, dtype=_np.int64)[:index.count]
            tris = p_world[idx_arr]
            used = _np.zeros(len(p_world), dtype=bool)
            used[idx_arr] = True
            p_unique = p_world[used]
        else:
            tris = p_world
            p_unique = p_world

        t = _as_tris(tris)
        tmin = t.min(axis=1)
        tmax = t.max(axis=1)
        gmin = tmin.min(axis=0)
        gmax = tmax.max(axis=0)
        whole = _bounds_within_cached(t, tmin, tmax, gmin, gmax, [-1e3, -1e3, -1e3], [1e3, 1e3, 1e3])
        wmin, wmax = whole.min, whole.max
        size = [wmax[0] - wmin[0], wmax[1] - wmin[1], wmax[2] - wmin[2]]
        bulk = max(1e-4, size[0]) * max(1e-4, size[1]) * max(1e-4, size[2])
        price = BOX_SHARE * bulk + BOX_VOLUME
        small = bulk < BOX_SMALL
        long_axis = 0 if (size[0] >= size[1] and size[0] >= size[2]) else (1 if size[1] >= size[2] else 2)
        best_cost = bulk + price
        best_cut = None
        best_cells = None
        plain = bulk < 3 * BOX_VOLUME or enclosed(t) > BOX_FILLED * bulk
        if not plain:
            pts_surf = _surface_points_dedup(t, p_unique, max(0.02 if small else 0.015, size[long_axis] / 60.0))
            grids = _voxel_grids_3(pts_surf, whole)
            for a, b in ((0, 1), (0, 2), (1, 2)):
                if small and a != long_axis and b != long_axis:
                    continue
                g_ab = grids[(a, b)]
                g_ba = g_ab.transpose(1, 0, 2)
                for turned, g_3d in ((False, g_ab), (True, g_ba)):
                    outer, inner = (b, a) if turned else (a, b)
                    if small and outer != long_axis:
                        continue
                    so, si = size[outer], size[inner]
                    gmin_3 = g_3d[..., :3]
                    gmax_3 = g_3d[..., 3:]
                    for n_cnt in (1, 2, 3, 4, 6):
                        if n_cnt > 1 and so / n_cnt < 0.03:
                            continue
                        su = FINE // n_cnt
                        rmin = gmin_3.reshape(n_cnt, su, FINE, 3).min(axis=1)
                        rmax = gmax_3.reshape(n_cnt, su, FINE, 3).max(axis=1)
                        for m_cnt in ((1,) if small else (1, 4, 6)):
                            if n_cnt * m_cnt == 1 or (m_cnt > 1 and si / m_cnt < 0.03):
                                continue
                            cells = _partition_row_reduced(rmin, rmax, n_cnt, m_cnt)
                            cost = len(cells) * price + sum(c[5] for c in cells)
                            if cost < best_cost:
                                best_cost = cost
                                best_cells = cells
                                best_cut = (outer, n_cnt, inner, m_cnt)
        boxes = []
        if best_cut is None:
            boxes.append(whole)
        else:
            a_2, n_2, b_2, m_2 = best_cut
            used_cells = set()
            clip_ax = (a_2,) if m_2 == 1 else (a_2, b_2)

            # Pre-filter triangles into outer slices so inner cells scan only 1/n_2 of triangles.
            slice_tris = []
            for u_i in range(n_2):
                s_lo = wmin[a_2] + (size[a_2] * u_i) / n_2
                s_hi = wmin[a_2] + (size[a_2] * (u_i + 1)) / n_2
                sm = (tmax[:, a_2] >= s_lo) & (tmin[:, a_2] <= s_hi)
                if sm.any():
                    st_u = t[sm]
                    stmin_u = tmin[sm]
                    stmax_u = tmax[sm]
                    slice_tris.append((st_u, stmin_u, stmax_u, stmin_u.min(axis=0), stmax_u.max(axis=0)))
                else:
                    slice_tris.append(None)

            def cellBox(u, from_, to):
                lo = [wmin[0], wmin[1], wmin[2]]
                hi = [wmax[0], wmax[1], wmax[2]]
                lo[a_2] = wmin[a_2] + (size[a_2] * u) / n_2
                hi[a_2] = wmin[a_2] + (size[a_2] * (u + 1)) / n_2
                lo[b_2] = wmin[b_2] + (size[b_2] * from_) / m_2
                hi[b_2] = wmin[b_2] + (size[b_2] * (to + 1)) / m_2
                sl = slice_tris[u]
                if sl is not None:
                    st_u, stmin_u, stmax_u, sgmin_u, sgmax_u = sl
                    return _bounds_within_cached(
                        st_u, stmin_u, stmax_u, sgmin_u, sgmax_u, lo, hi,
                        full_mesh=(t, tmin, tmax, gmin, gmax), clip_axes=clip_ax,
                    )
                return _bounds_within_cached(t, tmin, tmax, gmin, gmax, lo, hi, clip_axes=clip_ax)

            for c in best_cells:
                u_s, f_s, t_s = c[2], c[3], c[4]
                for v_i in range(f_s, t_s + 1):
                    used_cells.add(u_s * m_2 + v_i)
                box = cellBox(u_s, f_s, t_s)
                if box:
                    boxes.append(box)
            for u_i in range(n_2):
                for v_i in range(m_2):
                    if (u_i * m_2 + v_i) not in used_cells:
                        box = cellBox(u_i, v_i, v_i)
                        if box:
                            boxes.append(box)
        part = slice_of(mesh.name, js_length(name) + 1) if mesh.name.startswith(f"{text(name)}.") else (
            mesh.name if truthy(mesh.name) else "part")
        for i, box in enumerate(boxes):
            solids.append(Obj(name=f"{text(part)}.{text(i)}" if len(boxes) > 1 else part, min=box.min, max=box.max))

    root.traverse(fn)
    return solids


def surfaceAlong(tris, at, axis, reach):
    """First surface point met from `at + reach * axis` looking back along `axis`; `None` if none."""
    t = _as_tris(tris)
    if not len(t):
        return None
    dx, dy, dz = -float(axis[0]), -float(axis[1]), -float(axis[2])
    ox = float(at[0]) - dx * float(reach)
    oy = float(at[1]) - dy * float(reach)
    oz = float(at[2]) - dz * float(reach)

    adx, ady, adz = abs(dx), abs(dy), abs(dz)
    if adx >= ady and adx >= adz:
        dkz = dx
        kz, kx, ky = (0, 1, 2) if dx >= 0 else (0, 2, 1)
    elif ady >= adz:
        dkz = dy
        kz, kx, ky = (1, 2, 0) if dy >= 0 else (1, 0, 2)
    else:
        dkz = dz
        kz, kx, ky = (2, 0, 1) if dz >= 0 else (2, 1, 0)

    if dkz == 0.0:
        return None
    d_arr = (dx, dy, dz)
    sx = d_arr[kx] / dkz
    sy = d_arr[ky] / dkz
    sz = 1.0 / dkz

    rel = t - _np.array([ox, oy, oz], dtype=_np.float64)
    akz, bkz, ckz = rel[:, 0, kz], rel[:, 1, kz], rel[:, 2, kz]
    ax = rel[:, 0, kx] - sx * akz
    ay = rel[:, 0, ky] - sy * akz
    bx = rel[:, 1, kx] - sx * bkz
    by = rel[:, 1, ky] - sy * bkz
    cx = rel[:, 2, kx] - sx * ckz
    cy = rel[:, 2, ky] - sy * ckz

    u = cx * by - cy * bx
    v = ax * cy - ay * cx
    w = bx * ay - by * ax

    hit_mask = (u >= 0.0) & (v >= 0.0) & (w >= 0.0)
    if not hit_mask.any():
        return None
    u, v, w = u[hit_mask], v[hit_mask], w[hit_mask]
    det = u + v + w
    nz = det != 0.0
    if not nz.any():
        return None
    u, v, w, det = u[nz], v[nz], w[nz], det[nz]
    akz, bkz, ckz = akz[hit_mask][nz], bkz[hit_mask][nz], ckz[hit_mask][nz]
    t_scaled = sz * (u * akz + v * bkz + w * ckz)
    pos_mask = _np.where(det > 0.0, t_scaled >= 0.0, t_scaled <= 0.0)
    if not pos_mask.any():
        return None
    t_val = t_scaled[pos_mask] / det[pos_mask]
    d_len = math.hypot(dx, dy, dz)
    dists = _np.abs(t_val) * d_len
    valid = dists < 2.0 * float(reach)
    if not valid.any():
        return None
    t_valid = t_val[valid]
    d_valid = dists[valid]
    best_i = int(_np.argmin(d_valid))
    tb = float(t_valid[best_i])
    return [ox + tb * dx, oy + tb * dy, oz + tb * dz]
