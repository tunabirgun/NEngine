# SPDX-License-Identifier: MIT
# Translated from src/library/hanging_lights.js. Do not edit.
"""NEngine Chandeliers & Hanging Lights Catalog (1:1 Metres)

Sixteen hung fixtures from a Byzantine polycandelon to an LED ring, each with its period's light
source, its real weight and its real, nearly undamped swing.

  createHangingLight(K, parent, { variant, drop, ... })   origin at the ceiling hook
  planHang({ variant, ceilingY, ... })                    drop height with head clearance
  hangFixture(K, parent, { variant, ceilingY, ... })      both together
  fixture.userData.api.planSwing({ disturbances, wind })  seek-safe pendulum motion

Suspension hardware (hook, chain, rod, cord) carries no mass in the measured body, as the
museum weights exclude it. Every setter is a pure function of its arguments and allocates
nothing; planning allocates once.
"""
import math
from ...js import (Obj, RangeError, assign, at as js_at, default, div, fields, fixed, flat, fold, freeze_data, get,
    iround, is_finite, join, keys, length as js_length, merge, nil, omit, push, put, rem, take, text, truthy, undefined,
    values)
from ...core import three as T
from ...validation.spatial_tags import tagProp
from ..common import uid, seat, expose
from ..bodies import bodySpec
from ..anchors import tagAnchors
from ..physical import airDampingRatio, compoundPendulum, defineVariants
from ..vessels.forms import (createCollector, finish, glassSkin, placed, sweepGeometry, turnedGeometry)
from .fixtures import FIXTURES
from .rows import LIGHT_ROWS, LIGHT_FIXTURE_SOURCES
from .holders import CANDLE_HOLDER_ROWS, CANDLE_HOLDER_SOURCES, HOLDERS
from .sources import LIGHTING_TIMES, createSourceBank, filamentStart, tubeStart
from .suspension import REFERENCE_SWING, applyLean, planSwing
from ...validation.connection_audit import tagLine
from .near_light import limitNearLight
from .air import localAir

from .rows import (LIGHT_FIXTURE_SOURCES)
from .holders import (CANDLE_HOLDER_SOURCES)
from .sources import (CANDLE_BURN, LIGHTING_TIMES, candleBurnRate, filamentStart, tubeStart)
from .suspension import (REFERENCE_SWING, applyLean, planSwing)
from .near_light import (lightSpread, limitNearLight, nearLightGlsl)

HOOK = 0.035  # ceiling to pivot
KEYS = keys(FIXTURES)
HOLDER_KEYS = keys(HOLDERS)

HANGING_LIGHT_VARIANTS = defineVariants(LIGHT_ROWS, Obj(sources=LIGHT_FIXTURE_SOURCES))
HANGING_LIGHT_KEYS = freeze_data(KEYS[:])
CANDLE_HOLDER_VARIANTS = defineVariants(CANDLE_HOLDER_ROWS, Obj(sources=CANDLE_HOLDER_SOURCES))
CANDLE_HOLDER_KEYS = freeze_data(HOLDER_KEYS[:])

# Clear height kept under a fixture where people walk, m: 80 inches, ADA Standards (2010) 307.4.
HEAD_CLEARANCE = 2.03
# Height of the lowest point above a table that people sit at, m; common practice, assumed.
TABLE_CLEARANCE = 0.75

def specOf(variant, fn):
    spec = js_at(FIXTURES, variant)
    if not spec:
        raise RangeError(f"{text(fn)}: unknown variant \"{text(variant)}\" (expected {join(KEYS, ", ")})")
    return spec

def boxGeometry(w, h, d, *_):
    e = 0.12 * min(w, h, d)
    return T.RoundedBoxGeometry(w, h, d, 2, min(e, 0.006)) if T.RoundedBoxGeometry else T.BoxGeometry(w, h, d)

# Links laid from the fixture upward, so a draw range can stop at the pivot. Each link bears on
# the next: the lowest runs under the wire of the fixture's eye, the highest over that of the hook
# `length` metres above, and the size of the links gives a little so that both fit exactly.
# `spare` metres of further links wait above the hook.
def chainGeometry(K, length, opts):
    link, bar, eye, hook, spare = fields(opts, link=undefined, bar=undefined, eye=undefined, hook=undefined, spare=0)
    y0 = eye.y - eye.wire - bar
    span = length + hook.wire + bar - y0
    n = max(1, iround(div(span - 2 * bar, link - 4 * bar)))
    half = (span + 2 * bar * (n - 1)) / (2 * n)
    pitch = 2 * half - 2 * bar
    total = n + math.ceil(div(spare, pitch) - 1e-9)
    wide = link * 0.3
    loop = sweepGeometry(K, [[0, half, 0], [wide * 0.8, half * 0.72, 0], [wide, 0, 0], [wide * 0.8, -half * 0.72, 0],
        [0, -half, 0], [-wide * 0.8, -half * 0.72, 0], [-wide, 0, 0], [-wide * 0.8, half * 0.72, 0]], Obj(width=bar * 2,
        closed=True, tubular=16, radial=6, side=[0, 0, 1]))
    list_ = [loop.clone().applyMatrix4(placed(0, y0 + half + i * pitch, 0, 0, rem(i + 1, 2) * (math.pi / 2),
        0)) for i in range(total)]
    geo = T.mergeGeometries(list_, False) if len(list_) > 1 else list_[0]
    return Obj(geo=geo, pitch=pitch, perLink=loop.index.count, count=total, usual=n)

def createHangingLight(K, parent, opts=undefined, *_):
    """Builds a fixture whose local origin is the ceiling point it hangs from; everything is below.

      variant    key of `HANGING_LIGHT_VARIANTS` without its family, such as `'brass_ball'`
      drop       ceiling to lowest point in metres (default: usual for the type)
      lowering   metres of chain that `setLowered(1)` pays out, for fixtures let down to be lit
      clusters   sectors pooled as separate lights (default 1); raise it for a wide fixture in a
                 close shot, at one light slot each
      priority   claim on the scene's light slots

      wind       wind field, or `(t, out) => out` giving the air velocity `[x, y, z]` in m/s at the
                 fixture, in the axes of the scene

    API: `setSwing(x, z)`, `planSwing(opts)`, `poseSwing(plan, t)`, `setLowered(u)`, `setTime(t,
    vx, vz)`, `setLevel(u)`, `setLit(u)`, `setSource(i, u)`, `setBurn(seconds)`, `sourcePoint(i,
    out)`. Light goes through the emitter contract; the object owns no lights.
    """
    if opts is undefined:
        opts = Obj()
    variant = default(opts.variant, "brass_ball")
    spec = specOf(variant, "createHangingLight")
    row = HANGING_LIGHT_VARIANTS[f"chandelier.{text(variant)}"]
    travel = default(opts.lowering, 0)
    if travel < 0 or not is_finite(travel):
        raise RangeError("createHangingLight: lowering must be 0 or a length in metres")
    if travel > 0 and not spec.travel:
        raise RangeError(f"createHangingLight: {text(variant)} was not let down to be lit; it has no lowering chain")
    least = spec.H + HOOK + 0.02
    drop = max(spec.drop, least) if nil(opts.drop) else opts.drop
    if not drop >= least:
        raise RangeError(f"createHangingLight: {text(variant)} needs a drop of at least {fixed(least, 2)} m (got {text(drop)})")

    name = uid("HangingLight", opts.name)
    g = seat(K.anchor(parent, name), opts)
    swing = K.dynamic(g, f"{text(name)}.swing", 0, -HOOK, 0)
    length = drop - spec.H - HOOK  # chain between pivot and fixture
    frame = K.dynamic(swing, f"{text(name)}.frame", 0, -length, 0)

    collector = createCollector(K, frame, name)
    panels = []
    dropTiers = []
    def add(part=undefined, material=undefined, geo=undefined, matrix=undefined, *_):
        if matrix is undefined:
            matrix = None
        return collector.add(part, material, geo, matrix)
    def around(part, material=undefined, geo=undefined, n=undefined, matrix=undefined, phase=undefined, *_):
        if matrix is undefined:
            matrix = None
        if phase is undefined:
            phase = 0
        return collector.around(part, material, geo, n, matrix, phase)
    c = Obj(K=K, name=name, panels=panels, frames=Obj(), hooks=None, block=boxGeometry, add=add, around=around,
        drops=lambda d, *_: push(dropTiers, d))
    points = spec.build(c)
    made = collector.flush()
    for d in dropTiers:
        node = K.dynamic(frame, f"{text(name)}.drops", 0, d.y, 0)
        own = createCollector(K, node, name)
        for at in d.at:
            own.add("drop", d.material, d.geometry, placed(*at))
        own.flush(Obj(nxNoBake=True))
        d.node = node
        node.matrixAutoUpdate = False
        node.updateMatrix()

    # Hook plate and suspension, outside the measured body and its size.
    hardware = Obj(nxNoCollide=True)
    dark = finish(K, "black_iron" if variant == "paper_lantern"
        else "white_metal") if spec.hang == "cord" or spec.hang == "wires" else finish(K,
        "black_iron" if variant in ("iron_ring", "cross_beam", "enamel_pendant",) else "copper_dark"
        if variant == "polycandelon" else "silver_plate" if variant == "cut_crystal" else "latten")
    plate = 0.062 if spec.hang == "wires" else 0.046
    chained = spec.hang == "chain"
    # A pair of parallel wires has a plate for each; every other suspension comes from one point.
    pair = c.hooks if variant == "batten" else None
    canopy = K.anchor(g, f"{text(name)}.canopy")
    def fasten(geo):
        mesh = K.solid(K.mesh(canopy, geo, dark))
        mesh.name = f"{text(name)}.canopy"
        assign(mesh.userData, hardware)
        return mesh
    foot = [[0.009, -0.022], [0, -0.0225]] if chained else [[0.009, -0.026], [0.007, -HOOK - 0.004], [0, -HOOK - 0.005]]
    for x, _, z, *_ in pair if truthy(pair) else [[0, 0, 0]]:
        fasten(turnedGeometry(K, [[0, 0], [plate, 0, None, 1], [plate * 0.96, -0.008], [plate * 0.42, -0.019], *foot],
            28)).position.set(x, 0, z)
    links = None
    line = None
    wires = None
    if chained:
        # The top link rides on a ring under the plate, whose wire is the axis of the swing.
        ring = Obj(r=min(0.3 * spec.link, 0.0125), wire=spec.bar)
        links = chainGeometry(K, length, Obj(link=spec.link, bar=spec.bar, eye=c.hang, hook=ring, spare=travel))
        hook = fasten(sweepGeometry(K, [[ring.r * math.sin(i / 16 * 2 * math.pi),
            ring.r * math.cos(i / 16 * 2 * math.pi), 0] for i in range(16)], Obj(width=2 * ring.wire, closed=True,
            tubular=32, radial=8, side=[0, 0, 1])))
        hook.position.set(0, -HOOK + ring.r, 0)
        # Across the top link, whichever way that one lies.
        hook.rotation.y = 0 if truthy(rem(links.usual, 2)) else math.pi / 2
        line = K.solid(K.mesh(frame, links.geo, dark))
    elif truthy(pair):
        def fn(item):
            x, y, z = take(item, 3)
            node = K.dynamic(g, f"{text(name)}.wire", x, -HOOK, z)
            mesh = K.solid(K.mesh(node, sweepGeometry(K, [[0, 0, 0], [0, (y - length) / 2, 0], [0, y - length, 0]],
                Obj(width=spec.bar * 2, radial=8, tubular=4)), dark))
            mesh.name = f"{text(name)}.line"
            assign(mesh.userData, hardware, Obj(nxNoBake=True))
            return node
        wires = [fn(v) for v in pair]
    else:
        list_ = [sweepGeometry(K, [[x, y, z], [x / 2, (y + length) / 2, z / 2], [0, length, 0]], Obj(width=spec.bar * 2,
            radial=8, tubular=4)) for x, y, z, *_ in c.hooks or [[0, 0, 0]]]
        line = K.solid(K.mesh(frame, T.mergeGeometries(list_, False) if len(list_) > 1 else list_[0], dark))
    if line:
        line.name = f"{text(name)}.line"
        assign(line.userData, hardware, Obj(nxNoBake=True))
    tagLine(g, Obj(id=f"{text(name)}.suspension", line=default(line, wires), ends=[Obj(fixing=canopy)],
        hung=flat(values(made))))

    flux = default(spec.bank.lumens, None)
    n = js_length(points)
    total = default(flux, 13) * n
    bank = createSourceBank(K, g, frame, merge(Obj(name=name, points=points, panels=panels,
        bulb=spec.bulbShape(K) if spec.bulbShape else None, clusters=default(opts.clusters, 1),
        priority=default(opts.priority, 0), years=default(opts.years, None)), spec.bank,
        look=Obj(color="#E8A860" if spec.bank.kind == "candle" or spec.bank.kind == "oil" else "#E6EDE2"
        if spec.bank.source == "fluorescent" else "#EDC48C", intensity=min(7, 0.7 + 0.62 * math.log2(1 + total / 8)),
        distance=min(9, 2.4 + 0.62 * math.log2(1 + total / 8)), decay=1.7)))
    limitNearLight(K, g, points, bank.materials)
    # Light inside the metalwork must not be boxed in by it when a slot casts shadows.
    def fn_2(o, *_):
        if not get(o, "isMesh"):
            return
        o.userData.nxNoShadow = True
        if o.material.transparent:
            o.renderOrder = max(o.renderOrder, 4)
            o.userData.nxNoOcclude = True
    g.traverse(fn_2)
    for list_ in values(made):
        for mesh in list_:
            if mesh.material.transparent and get(mesh.material, "isMeshPhysicalMaterial"):
                glassSkin(K, mesh)

    body = bodySpec(g, row)
    tagProp(g, merge(Obj(id=name, key=bool(opts.key), mounted=True, dynamic=True, com="measured"), body))
    across = compoundPendulum(body.body, [0, -HOOK, 0], [1, 0, 0])
    zeta = airDampingRatio(Obj(mass=body.mass, length=js_length(across), dragArea=spec.drag, amplitude=REFERENCE_SWING))
    maxAngle = default(opts.maxAngle, 0.35)
    tagAnchors(g, merge(Obj(suspension=Obj(node=swing, at=[0, 0, 0], y=[0, 1, 0], z=[0, 0, 1], length=js_length(across),
        equivalentLength=across.equivalentLength, rigid=spec.hang == "rod", zeta=zeta, maxAngle=maxAngle)),
        Obj(handle=[merge(Obj(node=frame), h) for h in c.frames.handle]) if truthy(c.frames.handle) else Obj()))

    lean = [0, 0]
    dangle = [0, 0]
    lowered = 0

    def showLinks():
        if not links:
            return
        line.geometry.setDrawRange(0, min(links.count, links.usual + math.ceil(div(lowered,
            links.pitch) - 1e-9)) * links.perLink)

    showLinks()

    # Two parallel wires keep what they carry level: lengthwise it travels without tilting, and
    # crosswise it turns about the line through both plates.
    def hangAt():
        if not truthy(wires):
            applyLean(swing, lean)
            return
        swing.rotation.set(-lean[1], 0, 0)
        reach = length - pair[0][1]  # to the eye on the fixture
        frame.position.set(reach * math.sin(lean[0]), reach - length - reach * math.cos(lean[0]), 0)
        for i in range(len(wires)):
            wires[i].rotation.set(-lean[1], 0, lean[0], "XZY")

    def setSwing(x=undefined, z=undefined, *_):
        """Leans the fixture `x` toward +X and `z` toward +Z, radians from the vertical."""
        if x is undefined:
            x = 0
        if z is undefined:
            z = 0
        put(lean, 0, x)
        put(lean, 1, z)
        hangAt()

    def setLowered(u=undefined, *_):
        """Pays out chain: 0 hangs at its usual height, 1 is let down by `lowering` metres."""
        nonlocal lowered
        lowered = min(1, max(0, u)) * travel
        frame.position.y = -length - lowered
        showLinks()
        return lowered

    # Small rotation of each drop about its own ring, as a shear of the whole tier.
    def setDrops(tier, x, z):
        e = tier.node.matrix.elements
        e[4] = -math.tan(x)
        e[6] = -math.tan(z)
        tier.node.matrixWorldNeedsUpdate = True

    def poseSwing(plan, t, *_):
        """Poses the fixture and its pendants from a plan of `planSwing` at time `t`."""
        plan.sample(t, lean)
        hangAt()
        for i in range(len(dropTiers)):
            d = dropTiers[i]
            plan.sampleDrops(t, length + d.depth, js_length(d), dangle)
            setDrops(d, dangle[0], dangle[1])
        return lean

    air = localAir(g, frame, opts.wind, bank.emitters[0].anchor)
    def setTime(t, vx=undefined, vz=undefined, *_):
        v = air.at(t, vx, vz)
        bank.setTime(t, v[0], v[2])
    # Winds, gusts and pushes come from the room, whichever way the fixture itself is turned.
    def plan(opts_2=undefined, *_):
        opts_2 = default(opts_2, Obj())
        wind = opts_2.wind
        if wind is undefined:
            wind = opts.wind
        disturbances = opts_2.disturbances
        if disturbances is undefined:
            disturbances = []
        options = omit(opts_2, "wind", "disturbances")
        return planSwing(merge(Obj(mass=body.mass, length=js_length(across), equivalentLength=across.equivalentLength,
            dragArea=spec.drag, maxAngle=maxAngle), options, wind=air.turned(wind), disturbances=[merge(d,
            toward=air.toward(d.toward)) for d in disturbances]))
    def sourcePoint(i=undefined, out=undefined, *_):
        return bank.flames[i].getWorldPosition(out) if js_at(bank.flames, i) else out.set(points[i].x, points[i].y,
            points[i].z).applyMatrix4(frame.matrixWorld)

    how = Obj(candle="taper", oil="oil", gas="gas", bulb="tube" if spec.bank.source == "fluorescent" else "switch",
        panel="switch")[spec.bank.kind]
    def startLevel(t=undefined, *_):
        """Level of a switched lamp `t` seconds after it is turned on."""
        return tubeStart(t) if how == "tube" else (1 if t > 0 else 0) if spec.bank.kind == "panel" else filamentStart(t)
    api = merge(Obj(setSwing=setSwing, planSwing=plan, poseSwing=poseSwing, setTime=setTime, setLevel=bank.setLevel,
        setLit=bank.setLit, setSource=bank.setSource, sourcePoint=sourcePoint), Obj(setLowered=setLowered) if travel > 0
        else Obj(), Obj(setBurn=bank.setBurn) if bank.wax else Obj(), Obj(startLevel=startLevel) if how == "switch"
        or how == "tube" else Obj())
    size = body.body.bounds
    return expose(g, api, Obj(swing=swing, frame=frame, lights=[e.anchor for e in bank.emitters]), Obj(variant=variant,
        drop=drop, height=spec.H, length=js_length(across), period=across.period, radius=max(size.max[0], -size.min[0],
        size.max[2], -size.min[2]), mass=body.mass, dragArea=spec.drag, sources=n, lumens=fold(bank.emitters, lambda s,
        e: s + e.lumens, 0), lighting=how, times=LIGHTING_TIMES[how], lightAll=LIGHTING_TIMES[how].light * n,
        extinguishAll=LIGHTING_TIMES[how].extinguish * n, burnRate=bank.rate, burnable=bank.burnable, lowering=travel,
        bank=bank))

def planHang(opts):
    """Drop of a fixture for a ceiling point, keeping people clear of it.

      ceilingY   height of the hook in metres, or `(x, z) => height` for a vault
      floorY     walking level below (default 0)
      over       `'walkway'` (default) keeps `HEAD_CLEARANCE` under it, `'table'` hangs it
                 `TABLE_CLEARANCE` above `tableY`, `'void'` keeps nothing clear (over a stair, altar)
      clearance  overrides that height
      walls      `{ minX, maxX, minZ, maxZ }`; limits the lean so a swing never meets a wall

    Returns `{ ok, y, drop, bottomY, clearance, maxAngle, reason }`. The drop is the usual one for
    the type, shortened when people need the room; `ok` is false when even that does not fit.
    """
    variant, ceilingY, floorY, x, z, over, tableY, clearance, drop, walls = fields(opts, variant="brass_ball",
        ceilingY=undefined, floorY=0, x=0, z=0, over="walkway", tableY=0.74, clearance=None, drop=None, walls=None)
    spec = specOf(variant, "planHang")
    y = ceilingY(x, z) if callable(ceilingY) else ceilingY
    if not is_finite(y):
        raise RangeError("planHang: ceilingY must give a finite height")
    if not over in ("walkway", "table", "void",):
        raise RangeError(f"planHang: unknown setting \"{over}\" (expected walkway, table, void)")
    lowest = floorY + default(clearance, 0) if over == "void" else tableY + default(clearance,
        TABLE_CLEARANCE) if over == "table" else floorY + default(clearance, HEAD_CLEARANCE)
    least = spec.H + HOOK + 0.02
    most = y - lowest
    wish = (most if over == "table" else max(least, min(spec.drop, (y - floorY) * 0.42))) if nil(drop) else drop
    chosen = min(wish, most)
    ok = chosen >= least - 1e-9
    row = HANGING_LIGHT_VARIANTS[f"chandelier.{variant}"]
    radius = max(row.dims.w, row.dims.d) / 2
    maxAngle = 0.35
    tight = None
    if walls:
        gap = min(x - walls.minX, walls.maxX - x, z - walls.minZ, walls.maxZ - z) - radius
        if gap <= 0:
            tight = f"needs {fixed(radius, 2)} m to the nearest wall"
        else:
            maxAngle = min(maxAngle, math.asin(min(1, gap / max(0.2, chosen))))
    return Obj(ok=ok and not tight, y=y, drop=chosen if ok else least, bottomY=y - (chosen if ok else least),
        clearance=y - (chosen if ok else least) - (tableY if over == "table" else floorY), maxAngle=maxAngle,
        reason=f"{variant} needs {fixed(lowest + least - floorY, 2)} m of height here and has {fixed(y - floorY, 2)} m"
        if not ok else tight)

def hangFixture(K, parent, opts_2=undefined):
    """Plans the drop and builds the fixture at `(x, ceilingY, z)`. Throws when it cannot hang there."""
    opts_2 = default(opts_2, Obj())
    variant = opts_2.variant
    ceilingY = opts_2.ceilingY
    floorY = opts_2.floorY
    over = opts_2.over
    tableY = opts_2.tableY
    clearance = opts_2.clearance
    walls = opts_2.walls
    drop = opts_2.drop
    opts = omit(opts_2, "variant", "ceilingY", "floorY", "over", "tableY", "clearance", "walls", "drop")
    plan = planHang(Obj(variant=variant, ceilingY=ceilingY, floorY=floorY, over=over, tableY=tableY,
        clearance=clearance, walls=walls, drop=drop, x=opts.x, z=opts.z))
    if not plan.ok:
        raise RangeError(f"hangFixture: {text(plan.reason)}")
    fixture = createHangingLight(K, parent, merge(opts, variant=variant, y=plan.y, drop=plan.drop,
        maxAngle=plan.maxAngle if nil(opts.maxAngle) else opts.maxAngle))
    fixture.userData.info.hang = plan
    return fixture

def createCandleHolder(K, parent, opts=undefined, *_):
    """Builds one standing or wall-mounted candle holder (`chamberstick_brass`,
    `candlestick_baluster`, `candlestick_pair`, `candelabrum_three`, `candelabrum_five`,
    `wall_sconce`, `torchere`). Free-standing forms rest on local `y = 0`; the wall sconce mounts
    flush with `z = 0` projecting toward `+Z`.

      variant    key of `CANDLE_HOLDER_VARIANTS` without its family
      spacing    pair separation in metres (`candlestick_pair` only, default 0.26)
      clusters   sectors pooled as separate lights (default 1)
      priority   claim on the scene's light slots
      wind       wind field, or `(t, out) => out` giving the air velocity `[x, y, z]` in m/s at the
                 holder, in the axes of the scene
      held       marks a portable holder as carried by a figure

    API: `setCarry(x, y, z, tiltX, tiltZ, yaw)`, `setTime(t, vx, vz)`, `setLevel(u)`, `setLit(u)`,
    `setSource(i, u)`, `setBurn(seconds)`, `sourcePoint(i, out)`.
    """
    if opts is undefined:
        opts = Obj()
    variant = default(opts.variant, "candlestick_baluster")
    spec = js_at(HOLDERS, variant)
    if not spec:
        raise RangeError(f"createCandleHolder: unknown variant \"{text(variant)}\" (expected {join(HOLDER_KEYS, ", ")})")
    row = CANDLE_HOLDER_VARIANTS[f"lamp.{text(variant)}"]
    name = uid("CandleHolder", opts.name)
    g = seat(K.anchor(parent, name), opts)
    frame = K.dynamic(g, f"{text(name)}.body")

    collector = createCollector(K, frame, name)
    def add(part=undefined, material=undefined, geo=undefined, matrix=undefined, *_):
        if matrix is undefined:
            matrix = None
        return collector.add(part, material, geo, matrix)
    def around(part, material=undefined, geo=undefined, n=undefined, matrix=undefined, phase=undefined, *_):
        if matrix is undefined:
            matrix = None
        if phase is undefined:
            phase = 0
        return collector.around(part, material, geo, n, matrix, phase)
    c = Obj(K=K, name=name, grips=[], block=boxGeometry, add=add, around=around)
    points = spec.build(c, opts)
    collector.flush()

    n = len(points)
    total = 13 * n
    bank = createSourceBank(K, g, frame, merge(Obj(name=name, points=points, clusters=default(opts.clusters, 1),
        priority=default(opts.priority, 0), years=default(opts.years, None)), spec.bank, look=Obj(color="#E8A860",
        intensity=min(4.2, 0.7 + 0.55 * math.log2(1 + total / 8)), distance=min(6.5,
        2.0 + 0.55 * math.log2(1 + total / 8)), decay=1.7)))
    limitNearLight(K, g, points, bank.materials)
    def fn(o, *_):
        if get(o, "isMesh") and o.name.endswith(".flame"):
            o.userData.nxNoShadow = True
    g.traverse(fn)

    body = bodySpec(g, row)
    tagProp(g, merge(Obj(id=name, key=not spec.mounted if nil(opts.key) else opts.key, mounted=bool(spec.mounted),
        held=bool(opts.held), dynamic=True, com="measured"), body))
    firstPoint = points[0]
    emberHost = bank.tiers[0].tops
    tagAnchors(g, merge(Obj(ember=Obj(node=emberHost, at=[firstPoint.x, 0.0035, firstPoint.z], y=[0, 0, 1], z=[0, 1, 0],
        radius=0.0035, burnable=bank.burnable, rate=bank.rate)), Obj(grips=[merge(Obj(node=frame),
        gr) for gr in c.grips]) if js_length(c.grips) else Obj()))

    air = localAir(g, frame, opts.wind, bank.emitters[0].anchor)
    def setTime(t, vx=undefined, vz=undefined, *_):
        v = air.at(t, vx, vz)
        bank.setTime(t, v[0], v[2])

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
        frame.position.set(x, y, z)
        frame.rotation.set(tiltX, yaw, tiltZ)

    def sourcePoint(i=undefined, out=undefined, *_):
        return bank.flames[i].getWorldPosition(out) if js_at(bank.flames, i) else out.set(points[i].x, points[i].y,
            points[i].z).applyMatrix4(frame.matrixWorld)

    api = Obj(setCarry=setCarry, setTime=setTime, setLevel=bank.setLevel, setLit=bank.setLit, setSource=bank.setSource,
        setBurn=bank.setBurn, sourcePoint=sourcePoint)
    return expose(g, api, Obj(body=frame, lights=[e.anchor for e in bank.emitters]), Obj(variant=variant,
        form=spec.form, mounted=bool(spec.mounted), mass=body.mass, sources=n, lumens=fold(bank.emitters, lambda s,
        e: s + e.lumens, 0), lighting="taper", times=LIGHTING_TIMES.taper, lightAll=LIGHTING_TIMES.taper.light * n,
        extinguishAll=LIGHTING_TIMES.taper.extinguish * n, burnRate=bank.rate, burnable=bank.burnable, bank=bank))

HANGING_LIGHT_CATALOG = freeze_data(Obj(createHangingLight=createHangingLight))
CANDLE_HOLDER_CATALOG = freeze_data(Obj(createCandleHolder=createCandleHolder))
