# SPDX-License-Identifier: MIT
# Translated from src/library/smoking.js. Do not edit.
"""NEngine Smoking Articles & Accessories

Period dressing for studies, coffee houses and conversations: cigars in eight formats,
cigarettes and holders, seven pipes, ashtrays, fire and tools. Sizes follow collection records
and trade tables; every row names its basis. Bands and boxes carry no real maker's marks.

Rod-like articles lie along X with the mouth end at -X. Pipes stand on their bowl with the
stem toward -X. `api.setBurn(state)` takes a state from `evalBurn` and allocates nothing;
coals and flames are `tagEmitter` sources whose flux follows the coal temperature.
"""
import math
from ..js import (Obj, RangeError, assign, at as js_at, default, div, fields, freeze_data, join, keys, merge, power,
    slice_of, take, text, truthy, undefined, values)
from ..validation.spatial_tags import tagProp
from ..core.emitter_tags import createEmitterState, paintGlow, tagEmitter
from ..core.lighting_palettes import kelvinToLinear
from .common import expose, gripAnchor, seat, uid
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants, designRow
from .burning import ASH_LIMITS, BURN_MODEL
from .sweep import arcPoints, sweepTube

PI = math.pi
UP = [0, 1, 0]

def clamp01(v):
    return 0 if v < 0 else 1 if v > 1 else v

# Citations of the rows below that the shared registry does not hold.
SMOKING_SOURCES = freeze_data(Obj(VITOLA1="EGM Cigars, Classification of vitolas (trade table of factory sizes and smoking times)",
    VITOLA2="Simply Cigars, Principal cigar shapes and sizes (trade table)",
    VITOLA3="Wikipedia contributors, Factory name (vitola de galera)",
    FILTERPAT="US Patent 11,737,491 B2, Filtered smoking article (size definitions)",
    CALABASH="pipe.fr, Calabash pipe product record (size and weight)",
    MATCHBOX="Wikipedia contributors, Matchbox (common box size)",
    ROSENBERRY2018="Rosenberry, Z. R. et al. (2018), Large cigars: smoking topography and toxicant exposure"))

def prop(K, parent, prefix, opts=undefined):
    return seat(K.anchor(parent, uid(prefix, opts.name)), opts)

def pick(family, variant=undefined, *_):
    row = js_at(SMOKING_VARIANTS, f"smoking.{text(variant)}")
    if not row or row.factory != family:
        known = [slice_of(r.id, 8) for r in [r for r in values(SMOKING_VARIANTS) if r.factory == family]]
        raise RangeError(f"{text(family)}: unknown variant \"{text(variant)}\" (expected {join(known, ", ")})")
    return row

# ── Coals and flames ─────────────────────────────────────────────────────────
# Luminous exitance of a black body at the draw temperature, lm/m^2 (Planck radiation weighted
# by the photopic curve), times an assumed emissivity of 0.9.
COAL_EXITANCE = 230
WIEN = 23200  # K, second radiation constant over 620 nm
COAL_LOW = kelvinToLinear(1050)
COAL_HIGH = kelvinToLinear(1230)

def coalLevel(kelvin):
    """Flux of a coal at `kelvin` relative to one at the draw temperature."""
    return math.exp(-WIEN * (div(1, kelvin) - div(1, BURN_MODEL.drawKelvin)))

def coalMaterial(K):
    return K.mat("#2A120B", 0.9, 0, Obj(emissive="#FF5A1E", emissiveIntensity=0, unique=True))

# Shows a coal at `glow` 0..1; hue runs from deep red to orange as it heats.
def paintCoal(material, glow):
    w = clamp01(glow)
    material.emissive.setRGB(COAL_LOW[0] + (COAL_HIGH[0] - COAL_LOW[0]) * w, COAL_LOW[1] + (COAL_HIGH[1] - COAL_LOW[1])
        * w, COAL_LOW[2] + (COAL_HIGH[2] - COAL_LOW[2]) * w)
    material.emissiveIntensity = 0.2 + 1.5 * w if glow > 0 else 0

def still(o):
    return assign(o.userData, Obj(nxNoCollide=True, nxNoShadow=True)) and o

def tagCoal(prop, node, opts):
    area, size, draught = fields(opts, area=undefined, size=undefined, draught=0)
    return tagEmitter(prop, Obj(source="ember", anchor=node, lumens=COAL_EXITANCE * area, size=[size, size],
        flicker=Obj(diameter=max(0.006, size), draught=draught), state=Obj(on=True, level=0), look=Obj(color="#FF7A3A",
        intensity=0.05, distance=0.45)))

def buildFlame(K, owner, node, name, opts):
    """Teardrop flame on `node`, `height` metres tall at level 1. `set(level)` scales it and the light;
    the emitter's `drive` adds flicker. A small flame is tagged as a candle flame, the closest
    entry of the source library.
    """
    height, radius, lumens, years, draught = opts.height, opts.radius, opts.lumens, opts.years, opts.draught
    material = K.mat("#F3B667", 0.6, 0, Obj(emissive="#FFB45A", emissiveIntensity=1.7, unique=True))
    core = K.mat("#FFE2A8", 0.6, 0, Obj(emissive="#FFE3AE", emissiveIntensity=2.2, unique=True))
    def shape(r, h=undefined, *_):
        return [[0, -0.12 * h], [0.55 * r, -0.05 * h], [0.95 * r, 0.1 * h], [r, 0.22 * h], [0.86 * r, 0.42 * h],
            [0.5 * r, 0.7 * h], [0.18 * r, 0.9 * h], [0, h]]
    still(K.lathe(node, material, shape(radius, height), 0, 0, 0, 18)).name = f"{text(name)}.flame"
    still(K.lathe(node, core, shape(radius * 0.52, height * 0.5), 0, 0, 0, 14)).name = f"{text(name)}.flameCore"
    node.userData.nxDynamic = True
    amount = 0
    height1 = 1
    width1 = 1
    def place(*_):
        u = max(1e-2, amount)
        node.visible = amount > 0.01
        node.scale.set(width1 * math.sqrt(u), height1 * u, width1 * math.sqrt(u))
    def fn(level=undefined, *_):
        nonlocal amount
        amount = level
        place()
    state = createEmitterState(fn, 0)
    def drive(flick, level=undefined, glow=undefined, *_):
        nonlocal amount, height1, width1
        amount = level
        height1 = flick.height
        width1 = flick.width
        place()
        node.rotation.x = flick.leanX
        node.rotation.z = flick.leanZ
        if glow:
            paintGlow(material, glow, flick.gain * level, 0.2)
            paintGlow(core, glow, flick.gain * level, 0.7)
    emitter = tagEmitter(owner, Obj(id=f"{text(name)}.flame", source="beeswax_candle", anchor=node, lumens=lumens,
        years=years, size=[radius * 2, height], state=state, flicker=Obj(diameter=radius * 2, draught=draught),
        look=Obj(color="#FFB063", intensity=0.42, distance=1.5), drive=drive))
    place()
    def set_(level=undefined, *_):
        state.level = 2 if level > 2 else 0 if level < 0 else level
    return Obj(emitter=emitter, set=set_)

# ── Cigars, cigarettes and holders ───────────────────────────────────────────
def buildBurningRod(K, g, axis, name, opts):
    """Burning end shared by all rods, on `axis` whose +Y runs from the mouth to the coal: a barrel
    that shortens, a charred line, the coal, and an ash column that stands on it.
    """
    material = opts.material
    r = opts.r
    from_ = opts["from"]
    length = opts.length
    ashMax = opts.ashMax
    filler = opts.filler
    barrel = K.anchor(axis, f"{text(name)}.barrelNode", 0, from_, 0)
    K.lathe(barrel, material, [[0, 0], [r, 0], [r, length], [0, length]], 0, 0, 0, 32).name = f"{text(name)}.barrel"
    barrel.userData.nxDynamic = True
    line = K.dynamic(axis, f"{text(name)}.burnLine", 0, from_ + length, 0)
    still(K.lathe(line, filler, [[0, -0.0004], [r * 0.9, -0.0004], [r * 0.84, 0.0005], [0, 0.0003]], 0, 0, 0,
        28)).name = f"{text(name)}.foot"
    char = still(K.lathe(line, K.mat("#15100D", 0.95, 0), [[r * 0.8, -0.0022], [r * 1.006, -0.0022], [r * 0.985, 0],
        [r * 0.8, 0], [r * 0.8, -0.0022]], 0, 0, 0, 28))
    char.name = f"{text(name)}.char"
    glow = coalMaterial(K)
    coal = still(K.lathe(line, glow, [[0, -0.3 * r], [0.95 * r, -0.3 * r], [0.96 * r, 0.02 * r], [0.84 * r, 0.24 * r],
        [0.5 * r, 0.44 * r], [0, 0.52 * r]], 0, 0, 0, 28))
    coal.name = f"{text(name)}.coal"
    pale = K.mat("#A39D92", 0.98, 0, Obj(emissive="#FF5A1E", emissiveIntensity=0, unique=True))
    ash = K.dynamic(line, f"{text(name)}.ash", 0, 0.0011, 0)
    still(K.lathe(ash, pale, [[0, 0], [0.93 * r, 0], [0.955 * r, 0.09], [0.93 * r, 0.2], [0.95 * r, 0.31], [0.915 * r,
        0.44], [0.94 * r, 0.57], [0.9 * r, 0.7], [0.92 * r, 0.82], [0.8 * r, 0.93], [0.5 * r, 0.99], [0, 1]], 0, 0, 0,
        26)).name = f"{text(name)}.ashColumn"
    tip = K.anchor(line, f"{text(name)}.ember", 0, 0.3 * r, 0)
    emitter = tagCoal(g, tip, Obj(area=PI * r * r * 1.3, size=2 * r))

    def setBurn(state, *_):
        left = max(0.004, length - state.burned) - 0.004 * state.stub
        barrel.scale.y = div(left, length)
        line.position.y = from_ + left
        started = state.lit > 0.002 or state.burned > 0
        line.children[0].visible = not started
        char.visible = started
        coal.visible = started
        ash.visible = state.ash > 0.0003
        ash.scale.y = max(1e-3, state.ash)
        paintCoal(glow, state.glow)
        pale.emissiveIntensity = 0.12 * state.glow * state.glow
        emitter.state.level = coalLevel(state.kelvin) * min(1, div(state.glow,
            BURN_MODEL.restGlow)) if state.glow > 0 else 0
        tip.position.y = 0.0011 + state.ash if state.ash > 0.0003 else 0.3 * r
        line.updateMatrix()

    setBurn(Obj(lit=0, burned=0, ash=0, glow=0, kelvin=BURN_MODEL.smoulderKelvin, stub=0))
    return Obj(setBurn=setBurn, line=line, tip=tip, ashMax=ashMax, foot=from_ + length)

def rodAxis(K, g, name, half):
    axis = K.anchor(g, f"{text(name)}.axis", -half, 0, 0)
    axis.rotation.z = -PI / 2
    return axis

# `at` is measured from the mouth end along the rod.
def rodFrames(K, g, name, opts):
    half, at, r, bite, mouthR, pose, rod, rate, burnable, gripR, length = fields(opts, half=undefined, at=undefined,
        r=undefined, bite=0, mouthR=undefined, pose=undefined, rod=undefined, rate=undefined, burnable=undefined,
        gripR=undefined, length=0.05)
    if mouthR is undefined:
        mouthR = r
    if gripR is undefined:
        gripR = r
    grip = gripAnchor(K, g, f"{text(name)}.grip", at - half, 0, 0, pose)
    mouth = K.anchor(g, f"{text(name)}.mouth", bite - half, 0, 0)
    tagAnchors(g, Obj(grips=Obj(node=grip, y=[-1, 0, 0], z=[0, -1, 0], radius=gripR, length=length, hands=1,
        role="operate", handPose=pose), mouthpiece=Obj(node=mouth, y=UP, z=[-1, 0, 0], radius=mouthR),
        ember=Obj(node=rod.line, y=[1, 0, 0], z=[0, 1, 0], radius=r, burnable=burnable, rate=rate),
        ash=Obj(node=rod.line, y=[1, 0, 0], z=[0, 1, 0], maxLength=rod.ashMax, radius=0.95 * r)))
    return Obj(grip=grip, mouth=mouth, ember=rod.tip)

WRAPPERS = freeze_data(Obj(claro="#8A6240", colorado="#6E4428", maduro="#452A1C"))

def createCigar(K=undefined, parent=undefined, opts=undefined, *_):
    """Cigar in one of the `smoking.cigar_*` formats. `setCut(true)` takes the cap off; the
    mouthpiece frame sits on the cut. Wrapper shades: claro, colorado, maduro.
    """
    if opts is undefined:
        opts = Obj()
    variant, wrapper = fields(opts, variant="cigar_corona", wrapper="colorado")
    row = pick("createCigar", variant)
    if not js_at(WRAPPERS, wrapper):
        raise RangeError(f"createCigar: unknown wrapper \"{text(wrapper)}\" (expected {join(keys(WRAPPERS), ", ")})")
    g = prop(K, parent, "Cigar", opts)
    name = g.name
    L = row.dims.w
    r = row.dims.d / 2
    half = L / 2
    src = row.build
    taper, pigtail = fields(src, taper=0, pigtail=False)
    leaf = K.mat(WRAPPERS[wrapper], 0.74, 0.01)
    filler = K.mat("#3A2417", 0.95, 0)
    axis = rodAxis(K, g, name, half)
    cut = 0.006 if taper else 0.0028
    bandAt = taper - 0.012 if taper else 0.02
    bandW = min(0.0145, r * 1.5)
    start = bandAt + bandW + 0.002
    def at(y=undefined, *_):
        return r * (0.36 + 0.64 * power(math.sin(PI / 2 * div(y, taper)), 0.9)) if taper and y < taper else r
    cutR = at(cut) if taper else r * 0.9
    cap = K.dynamic(axis, f"{text(name)}.cap")
    K.lathe(cap, leaf, [[0, 0], [cutR * 0.55, 0.0008], [cutR * 0.85, 0.0026], [cutR, cut], [0, cut]] if taper else [[0,
        -0.0045 if pigtail else 0], [0.0016 if pigtail else r * 0.3, -0.004 if pigtail else 0.0001],
        [0.0013 if pigtail else r * 0.42, 0.0002 if pigtail else 0.0003], [r * 0.6, 0.0008], [cutR, cut], [0, cut]], 0,
        0, 0, 32).name = f"{text(name)}.capLeaf"
    def fn(_, i):
        y = cut + (taper - cut) * i / 11
        return [at(y), y]
    head = [fn(undefined, i) for i in range(12)] if taper else [[cutR, cut], [r * 0.975, cut + 0.0022], [r,
        cut + 0.005]]
    K.lathe(axis, leaf, [[0, cut], *head, [r, start], [0, start]], 0, 0, 0, 32).name = f"{text(name)}.head"
    open = still(K.lathe(axis, filler, [[0, cut - 0.0003], [cutR * 0.88, cut - 0.0003], [cutR * 0.88, cut + 0.001], [0,
        cut + 0.001]], 0, 0, 0, 24))
    open.name = f"{text(name)}.cutFace"
    paper = K.m.bookOxblood
    gilt = K.m.gold
    def hoop(y, w=undefined, e=undefined, material=undefined, part=undefined, *_):
        K.lathe(axis, material, [[at(y) - 0.0006, y], [at(y) + e, y], [at(y + w) + e, y + w], [at(y + w) - 0.0006,
            y + w], [at(y) - 0.0006, y]], 0, 0, 0, 32).name = f"{text(name)}.{text(part)}"
    hoop(bandAt, bandW, 0.0004, paper, "band")
    hoop(bandAt + 0.0006, 0.0014, 0.0007, gilt, "bandEdge")
    hoop(bandAt + bandW - 0.002, 0.0014, 0.0007, gilt, "bandEdge")
    rod = buildBurningRod(K, g, axis, name, Obj({"material": leaf, "r": r, "from": start, "length": L - start,
        "ashMax": ASH_LIMITS.cigar, "filler": filler}))
    hold = max(start + 0.012, 0.046)
    burnable = L - max(hold + 0.02, 0.4 * L)
    rate = div(burnable, row.build.minutes * 60) if row.build.minutes else 2.4e-3 / 60
    frames = rodFrames(K, g, name, Obj(half=half, at=hold, r=r, bite=cut, mouthR=cutR, pose="cigar_hold", rod=rod,
        rate=rate, burnable=burnable))
    def setCut(done, *_):
        cap.visible = not done
    setCut(bool(opts.cut))
    tagProp(g, merge(Obj(id=name, bottomY=-r, held=opts.held, com="measured"), bodySpec(g, row)))
    return expose(g, Obj(setBurn=rod.setBurn, setCut=setCut), merge(frames, cap=cap), Obj(kind="cigar", length=L,
        radius=r, hold=hold, burnable=burnable, rate=rate, ashMax=rod.ashMax))

def createCigarette(K=undefined, parent=undefined, opts=undefined, *_):
    """Cigarette, filtered king size or plain."""
    if opts is undefined:
        opts = Obj()
    row = pick("createCigarette", default(opts.variant, "cigarette_filter"))
    g = prop(K, parent, "Cigarette", opts)
    name = g.name
    L = row.dims.w
    r = row.dims.d / 2
    half = L / 2
    tip = row.build.tip
    paper = K.mat("#D8D0BF", 0.86, 0)
    filler = K.mat("#6A4A2C", 0.95, 0)
    axis = rodAxis(K, g, name, half)
    from_ = tip or 0.012
    K.lathe(axis, K.mat("#B07F4C", 0.82, 0) if tip else paper, [[0, 0], [r * 0.96, 0], [r, 0.0005], [r, from_], [0,
        from_]], 0, 0, 0, 24).name = f"{text(name)}.mouthEnd"
    rod = buildBurningRod(K, g, axis, name, Obj({"material": paper, "r": r, "from": from_, "length": L - from_,
        "ashMax": ASH_LIMITS.cigarette, "filler": filler}))
    burnable = L - from_ - 0.012
    rate = div(burnable, row.build.seconds)
    frames = rodFrames(K, g, name, Obj(half=half, at=0.03, r=r, pose="cigar_hold", rod=rod, rate=rate,
        burnable=burnable, length=0.03))
    tagProp(g, merge(Obj(id=name, bottomY=-r, held=opts.held, com="measured"), bodySpec(g, row)))
    return expose(g, Obj(setBurn=rod.setBurn), frames, Obj(kind="cigarette", length=L, radius=r, hold=0.03,
        burnable=burnable, rate=rate, ashMax=rod.ashMax))

def createCigaretteHolder(K=undefined, parent=undefined, opts=undefined, *_):
    """Evening cigarette holder with a cigarette in it: turned resin, or slim metal."""
    if opts is undefined:
        opts = Obj()
    row = pick("createCigaretteHolder", default(opts.variant, "holder_resin"))
    g = prop(K, parent, "CigaretteHolder", opts)
    name = g.name
    src = row.build
    holder, metal = src.holder, src.metal
    stick = row.dims.w - holder
    L = row.dims.w
    half = L / 2
    r = 0.0039
    body = K.m.stainless if metal else K.m.ink2
    trim = K.m.steel if metal else K.m.gold
    axis = rodAxis(K, g, name, half)
    K.lathe(axis, body, [[0, 0], [0.0036, 0], [0.0046, 0.0014], [0.0042, 0.005], [0.0028, 0.012], [0.0029,
        holder * 0.6], [0.0036, holder * 0.84], [0.0056, holder - 0.016], [0.0058, holder - 0.001], [0.0052, holder],
        [0, holder]], 0, 0, 0, 26).name = f"{text(name)}.tube"
    K.lathe(axis, trim, [[0.004, holder - 0.0165], [0.0062, holder - 0.0165], [0.0062, holder - 0.0135], [0.004,
        holder - 0.0135], [0.004, holder - 0.0165]], 0, 0, 0, 26).name = f"{text(name)}.collar"
    rod = buildBurningRod(K, g, axis, name, Obj({"material": K.mat("#D8D0BF", 0.86, 0), "r": r, "from": holder,
        "length": stick, "ashMax": ASH_LIMITS.cigarette, "filler": K.mat("#6A4A2C", 0.95, 0)}))
    burnable = stick - 0.008
    rate = burnable / 252
    hold = holder * 0.42
    frames = rodFrames(K, g, name, Obj(half=half, at=hold, r=r, mouthR=0.0036, gripR=0.0032, pose="cigar_hold", rod=rod,
        rate=rate, burnable=burnable, length=0.04))
    tagProp(g, merge(Obj(id=name, bottomY=-0.0062, held=opts.held, com="measured"), bodySpec(g, row)))
    return expose(g, Obj(setBurn=rod.setBurn), frames, Obj(kind="cigarette", length=L, radius=0.0032, hold=hold,
        burnable=burnable, rate=rate, ashMax=rod.ashMax))

# ── Pipes ────────────────────────────────────────────────────────────────────
# Hollow bowl of revolution: outer wall from the base up, over the rim and down the chamber.
def bowlProfile(outer, chamber, rim, depth):
    top = outer[len(outer) - 1][1]
    return [[0, outer[0][1]], *outer, [rim, top + 0.0004], [chamber, top - 0.0012], [chamber, top - depth * 0.7],
        [chamber * 0.6, top - depth * 0.95], [0, top - depth]]

def billiard(K=undefined, g=undefined, name=undefined, *_):
    wood = K.mat("#5B2E1C", 0.34, 0.02)
    ebonite = K.m.ink2
    K.lathe(g, wood, bowlProfile([[0.0115, 0.001], [0.0168, 0.007], [0.0188, 0.017], [0.0192, 0.03], [0.0183, 0.042],
        [0.0172, 0.047]], 0.0096, 0.0155, 0.036), 0, 0, 0, 36).name = f"{text(name)}.bowl"
    sweepTube(K, g, wood, Obj(points=[[-0.012, 0.0135, 0], [-0.03, 0.0145, 0], [-0.062, 0.0175, 0]], radii=[[0, 0.0098],
        [0.4, 0.0076], [1, 0.0074]], sides=22)).name = f"{text(name)}.shank"
    K.lathe(g, K.m.silver, [[0.004, 0], [0.0079, 0], [0.0079, 0.003], [0.004, 0.003], [0.004, 0]], -0.0605, 0.0175, 0,
        24).rotation.z = PI / 2 - 0.09
    sweepTube(K, g, ebonite, Obj(points=[[-0.0625, 0.0176, 0], [-0.09, 0.0205, 0], [-0.1235, 0.0238, 0]], radii=[[0,
        0.0072], [0.55, [0.0044, 0.0062]], [0.93, [0.0026, 0.0076]], [0.97, [0.0033, 0.0079]], [1, [0.0028, 0.0077]]],
        caps=[0, 0.6], sides=22, segments=26)).name = f"{text(name)}.stem"
    return Obj(top=0.047, chamber=0.0096, depth=0.036, mouth=[-0.1256, 0.024, 0], draw=[-1, 0.1, 0], biteR=0.0033,
        bowlR=0.0192, gripY=0.026, stemAt=[-0.088, 0.0203, 0], stemR=0.0052)

def bent(K=undefined, g=undefined, name=undefined, *_):
    wood = K.mat("#4A2417", 0.32, 0.02)
    ebonite = K.m.ink2
    K.lathe(g, wood, bowlProfile([[0.013, 0.001], [0.0185, 0.008], [0.0208, 0.02], [0.0205, 0.034], [0.0188, 0.047],
        [0.0178, 0.052]], 0.0102, 0.0162, 0.039), 0, 0, 0, 36).name = f"{text(name)}.bowl"
    sweepTube(K, g, wood, Obj(points=[[-0.012, 0.014, 0], [-0.03, 0.0145, 0], [-0.045, 0.021, 0], [-0.056, 0.033, 0]],
        radii=[[0, 0.0112], [0.35, 0.0086], [1, 0.0082]], sides=22)).name = f"{text(name)}.shank"
    sweepTube(K, g, ebonite, Obj(points=[[-0.0562, 0.0332, 0], [-0.0665, 0.0485, 0], [-0.081, 0.0605, 0], [-0.1, 0.066,
        0], [-0.1155, 0.0668, 0]], radii=[[0, 0.0079], [0.5, [0.005, 0.0062]], [0.93, [0.0027, 0.0076]], [0.97, [0.0034,
        0.0079]], [1, [0.0029, 0.0077]]], caps=[0, 0.6], sides=22, segments=34)).name = f"{text(name)}.stem"
    return Obj(top=0.052, chamber=0.0102, depth=0.039, mouth=[-0.1176, 0.0668, 0], draw=[-1, 0.03, 0], biteR=0.0033,
        bowlR=0.0208, gripY=0.027, stemAt=[-0.078, 0.0585, 0], stemR=0.0056)

def calabash(K=undefined, g=undefined, name=undefined, *_):
    gourd = K.mat("#A8672F", 0.38, 0.01)
    white = K.mat("#CFC6B2", 0.42, 0)
    ebonite = K.m.ink2
    # The gourd: one swelling curve from the mouth joint to the cup.
    sweepTube(K, g, gourd, Obj(points=[[-0.058, 0.047, 0], [-0.043, 0.026, 0], [-0.022, 0.0165, 0], [-0.004, 0.024, 0],
        [0.004, 0.044, 0], [0.004, 0.066, 0]], radii=[[0, 0.0078], [0.3, 0.0112], [0.6, 0.0158], [0.85, 0.022], [1,
        0.0252]], caps=[0, 0], sides=30, segments=40)).name = f"{text(name)}.gourd"
    K.lathe(g, white, bowlProfile([[0.022, 0.0655], [0.0282, 0.067], [0.0296, 0.0715], [0.0292, 0.0785], [0.0255,
        0.0845], [0.0205, 0.0868]], 0.01, 0.0175, 0.03), 0.004, 0, 0, 36).name = f"{text(name)}.cup"
    sweepTube(K, g, ebonite, Obj(points=[[-0.0572, 0.0458, 0], [-0.0655, 0.0615, 0], [-0.0795, 0.0735, 0], [-0.0985,
        0.0785, 0], [-0.1165, 0.0788, 0]], radii=[[0, 0.0075], [0.5, [0.005, 0.0062]], [0.93, [0.0027, 0.0076]], [0.97,
        [0.0034, 0.0079]], [1, [0.0029, 0.0077]]], caps=[0, 0.6], sides=22, segments=34)).name = f"{text(name)}.stem"
    return Obj(top=0.0868, chamber=0.01, depth=0.03, axisX=0.004, mouth=[-0.1186, 0.0788, 0], draw=[-1, 0.02, 0],
        biteR=0.0033, bowlR=0.021, gripY=0.045, stemAt=[-0.075, 0.0705, 0], stemR=0.0056)

def meerschaum(K=undefined, g=undefined, name=undefined, *_):
    white = K.mat("#D3C6A8", 0.4, 0)
    amber = K.mat("#B4662A", 0.16, 0.02)
    tan = K.mat("#B98D56", 0.36, 0)
    K.lathe(g, white, bowlProfile([[0.0105, 0.001], [0.0158, 0.008], [0.0188, 0.022], [0.0176, 0.045], [0.02, 0.063],
        [0.0268, 0.072], [0.0268, 0.0765], [0.0226, 0.0798]], 0.0124, 0.0172, 0.066), 0, 0, 0,
        40).name = f"{text(name)}.bowl"
    # Carved calyx: twelve leaves lapping up the bowl.
    for i in range(12):
        a = div(i, 12) * 2 * PI + 0.13
        leaf = K.anchor(g, f"{text(name)}.leafNode")
        leaf.rotation.y = a
        sweepTube(K, leaf, white if i % 2 else tan, Obj(points=[[0.0125, 0.004, 0], [0.0173, 0.014, 0], [0.0187, 0.026,
            0], [0.0186, 0.044 if i % 2 else 0.036, 0]], radii=[[0, [0.0016, 0.0034]], [0.5, [0.0022, 0.005]], [1,
            [0.0006, 0.0008]]], caps=[0.4, 0.4], sides=10, segments=12)).name = f"{text(name)}.leaf"
    sweepTube(K, g, tan, Obj(points=[[-0.012, 0.015, 0], [-0.034, 0.014, 0], [-0.056, 0.0195, 0], [-0.073, 0.031, 0]],
        radii=[[0, 0.0118], [0.4, 0.0092], [1, 0.0084]], sides=22)).name = f"{text(name)}.shank"
    K.ring(g, K.m.silver, -0.0725, 0.0306, 0, 0.0076, 0.0016, 24, 8).rotation.set(0, PI / 2, 0.6, "ZYX")
    sweepTube(K, g, amber, Obj(points=[[-0.0735, 0.0314, 0], [-0.0885, 0.044, 0], [-0.109, 0.0535, 0], [-0.13, 0.057,
        0], [-0.1505, 0.0572, 0]], radii=[[0, 0.0078], [0.5, [0.0054, 0.0064]], [0.93, [0.003, 0.0074]], [0.97, [0.0036,
        0.0077]], [1, [0.003, 0.0075]]], caps=[0, 0.6], sides=22, segments=34)).name = f"{text(name)}.stem"
    return Obj(top=0.0798, chamber=0.0124, depth=0.066, mouth=[-0.1528, 0.0572, 0], draw=[-1, 0.01, 0], biteR=0.0035,
        bowlR=0.0195, gripY=0.034, stemAt=[-0.098, 0.049, 0], stemR=0.0058)

def clay(K=undefined, g=undefined, name=undefined, row=undefined, *_):
    clay = K.mat("#CDC5B4", 0.88, 0)
    L = row.dims.w
    long = L > 0.3
    tilt = 0.2 if long else 0.26
    H = row.dims.h
    bowlR = 0.0118 if long else 0.0099
    lean = K.anchor(g, f"{text(name)}.lean", 0, 0.0085, 0)
    lean.rotation.z = -tilt
    h = H - 0.0085 - 0.001
    K.lathe(lean, clay, bowlProfile([[0.004, -0.004], [0.0082, 0.003], [bowlR, h * 0.45], [bowlR * 0.99, h * 0.7],
        [bowlR * 0.86, h]], bowlR * 0.72, bowlR * 0.78, h * 0.84), 0, 0, 0, 30).name = f"{text(name)}.bowl"
    K.lathe(g, clay, [[0, 0], [0.0032, 0], [0.0036, 0.0015], [0.003, 0.0085], [0, 0.0085]], 0.001, 0, 0,
        16).name = f"{text(name)}.spur"
    x1 = bowlR + math.sin(tilt) * h - L
    sag = 0.012 if long else 0.001
    y1 = 0.026 if long else 0.0125
    sweepTube(K, g, clay, Obj(points=[[0.002, 0.0072, 0], [-0.02, 0.009, 0], [x1 * 0.5,
        0.0095 + (y1 - 0.0095) * 0.38 - sag * 0.2, 0], [x1, y1, 0]], radii=[[0, 0.0055], [0.1, 0.0048], [0.5,
        0.0042 if long else 0.0036], [1, 0.0031 if long else 0.0027]], caps=[0.5, 0.8], sides=18,
        segments=48 if long else 28)).name = f"{text(name)}.stem"
    slope = div((y1 - 0.0095) * 1.24, x1 * 0.5)
    n = math.hypot(1, slope)
    top = math.cos(tilt) * h + 0.0085
    return Obj(lean=lean, top=h, frameTop=top, chamber=bowlR * 0.72, depth=h * 0.84, mouth=[x1 - 0.0024, y1, 0],
        draw=[-1 / n, -slope / n, 0], biteR=0.0031 if long else 0.0027, bowlR=0.0046, stemOnly=True,
        stemAt=[-0.075 if long else -0.055, 0.0095, 0], stemR=0.005 if long else 0.0046)

def kiseru(K=undefined, g=undefined, name=undefined, *_):
    metal = K.m.bronzeDark
    bamboo = K.m.bamboo
    K.lathe(g, metal, bowlProfile([[0.0028, 0.006], [0.0062, 0.0105], [0.0072, 0.0165], [0.0074, 0.0185]], 0.005,
        0.0062, 0.0085), 0, 0, 0, 26).name = f"{text(name)}.bowl"
    sweepTube(K, g, metal, Obj(points=[[0, 0.008, 0], [-0.006, 0.0032, 0], [-0.02, 0.0036, 0], [-0.052, 0.0045, 0]],
        radii=[[0, 0.0026], [0.3, 0.0032], [0.9, 0.0045], [1, 0.0046]], caps=[0.5, 0], sides=18,
        segments=26)).name = f"{text(name)}.neck"
    sweepTube(K, g, bamboo, Obj(points=[[-0.05, 0.0045, 0], [-0.142, 0.0045, 0]], radii=[[0, 0.0041], [1, 0.0041]],
        sides=18, segments=8)).name = f"{text(name)}.stem"
    sweepTube(K, g, metal, Obj(points=[[-0.14, 0.0045, 0], [-0.1955, 0.0045, 0]], radii=[[0, 0.0046], [0.2, 0.0044],
        [0.85, 0.0026], [1, 0.0033]], caps=[0, 0.8], sides=18, segments=18)).name = f"{text(name)}.mouthEnd"
    return Obj(top=0.0185, chamber=0.005, depth=0.0085, mouth=[-0.198, 0.0045, 0], draw=[-1, 0, 0], biteR=0.0033,
        bowlR=0.0041, stemOnly=True, stemAt=[-0.082, 0.0045, 0], stemR=0.0041)
PIPE_FORMS = Obj(billiard=billiard, bent=bent, calabash=calabash, meerschaum=meerschaum, 
# White clay: a small forward-leaning bowl on a spur, stem and bowl of one piece.
clay=clay, kiseru=kiseru)

def createPipe(K=undefined, parent=undefined, opts=undefined, *_):
    """Tobacco pipe. `setBurn(state)` lowers the glowing surface in the chamber; `setFill(0..1)` sets
    how full an unlit bowl is. Frames: a bowl grip, a stem grip, the bit, the coal and the bowl as
    a vessel. Clay pipes and the kiseru are held by the stem, since their bowls run hot.
    """
    if opts is undefined:
        opts = Obj()
    row = pick("createPipe", default(opts.variant, "pipe_billiard"))
    g = prop(K, parent, "Pipe", opts)
    name = g.name
    f = PIPE_FORMS[row.build.form](K, g, name, row)
    bowl = K.anchor(f.lean if truthy(f.lean) else g, f"{text(name)}.bowlAxis", f.axisX or 0, 0, 0)
    plug = K.dynamic(bowl, f"{text(name)}.plug", 0, f.top - f.depth, 0)
    leaf = K.mat("#3E2616", 0.97, 0)
    glow = coalMaterial(K)
    grey = K.mat("#8F8980", 0.98, 0)
    R = f.chamber * 0.985
    still(K.lathe(plug, leaf, [[0, -0.0016], [R * 0.9, -0.0016], [R, -0.0004], [R * 0.7, 0.0003], [0, 0.0007]], 0, 0, 0,
        24)).name = f"{text(name)}.tobacco"
    coal = still(K.lathe(plug, glow, [[0, -0.0004], [R * 0.93, -0.0003], [R * 0.86, 0.0006], [R * 0.4, 0.0012], [0,
        0.0013]], 0, 0, 0, 24))
    coal.name = f"{text(name)}.coal"
    ash = still(K.lathe(plug, grey, [[R * 0.55, 0.0003], [R * 0.93, 0.0001], [R * 0.95, 0.0009], [R * 0.7, 0.0014],
        [R * 0.55, 0.0012], [R * 0.55, 0.0003]], 0, 0, 0, 24))
    ash.name = f"{text(name)}.ash"
    tip = K.anchor(plug, f"{text(name)}.ember", 0, 0.0014, 0)
    emitter = tagCoal(g, tip, Obj(area=PI * R * R * 0.6, size=2 * R))
    full = f.depth * 0.86
    burnable = full * 0.88
    rate = div(burnable, row.build.minutes * 60)
    fill = 1

    def setBurn(state, *_):
        level = fill * full - state.burned
        plug.position.y = f.top - f.depth + max(0.0018, level)
        started = state.lit > 0.002 or state.burned > 0
        coal.visible = started
        ash.visible = state.burned > 0.0006
        paintCoal(glow, state.glow)
        emitter.state.level = coalLevel(state.kelvin) * min(1, div(state.glow,
            BURN_MODEL.restGlow)) if state.glow > 0 else 0
        plug.updateMatrix()

    cold = Obj(lit=0, burned=0, ash=0, glow=0, kelvin=BURN_MODEL.smoulderKelvin, stub=0)

    def setFill(v, *_):
        nonlocal fill
        fill = clamp01(v)
        plug.visible = fill > 0.01
        setBurn(cold)

    setFill(default(opts.fill, 1))

    draw = f.draw
    up = [draw[1], -draw[0], 0]
    def unit(v, *_):
        n = math.hypot(*v)

        return [div(a, n) for a in v]
    mouth = K.anchor(g, f"{text(name)}.mouth", *f.mouth)
    stemGrip = gripAnchor(K, g, f"{text(name)}.stemGrip", *f.stemAt, "tripod")
    frames = [Obj(name="stem", node=stemGrip, y=[-1, 0, 0], z=[0, -1, 0], radius=f.stemR, length=0.04, hands=1,
        role="steady", handPose="tripod")]
    bowlGrip = stemGrip
    if not f.stemOnly:
        bowlGrip = gripAnchor(K, g, f"{text(name)}.grip", f.axisX * 0.4 if f.axisX else 0, f.gripY, 0, "pipe_hold")
        frames.insert(0, Obj(name="bowl", node=bowlGrip, y=UP, z=[1, 0, 0], radius=f.bowlR, length=0.04, hands=1,
            role="support", handPose="pipe_hold"))
    rim = K.anchor(bowl, f"{text(name)}.rim", 0, f.top, 0)
    tagAnchors(g, Obj(grips=frames, mouthpiece=Obj(node=mouth, y=unit(up), z=unit(draw), radius=f.biteR),
        ember=Obj(node=plug, y=[0, 0, 1], z=UP, radius=R, burnable=burnable, rate=rate), vessel=Obj(node=rim, y=UP,
        z=[1, 0, 0], radius=f.chamber, depth=f.depth, capacity=PI * f.chamber * f.chamber * f.depth * 0.9)))
    tagProp(g, merge(Obj(id=name, held=default(opts.held, True), com="measured"), bodySpec(g, row)))
    return expose(g, Obj(setBurn=setBurn, setFill=setFill), Obj(grip=bowlGrip, stemGrip=stemGrip, mouth=mouth,
        ember=tip, rim=rim), Obj(kind="pipe", form=row.build.form, length=row.dims.w, bowlRadius=f.bowlR,
        stemRadius=f.stemR, stemOnly=bool(f.stemOnly), burnable=burnable, rate=rate, ashMax=0, mouth=slice_of(f.mouth),
        draw=unit(draw)))

# ── Ashtrays ─────────────────────────────────────────────────────────────────
def salver(K=undefined, g=undefined, name=undefined, *_):
    K.lathe(g, K.m.bronzeDark, [[0, 0], [0.036, 0], [0.039, 0.003], [0.03, 0.006], [0.044, 0.012], [0.066, 0.02], [0.07,
        0.0235], [0.0675, 0.0255], [0.06, 0.0235], [0.04, 0.0125], [0, 0.0105]], 0, 0, 0,
        44).name = f"{text(name)}.dish"
    return Obj(rim=0.0645, floor=0.0105, inner=0.036, y=0.0246)

def ball_and_cone(K=undefined, g=undefined, name=undefined, *_):
    metal = K.m.stainless
    K.lathe(g, metal, [[0, 0], [0.027, 0], [0.029, 0.0035], [0.022, 0.0065], [0.012, 0.009], [0, 0.0095]], 0, 0, 0,
        36).name = f"{text(name)}.foot"
    K.lathe(g, metal, [[0, 0.007], [0.012, 0.0095], [0.031, 0.02], [0.0455, 0.038], [0.0495, 0.0545], [0.047, 0.056],
        [0.0455, 0.0545], [0.042, 0.0395], [0.0285, 0.0235], [0.01, 0.0135], [0, 0.013]], 0, 0, 0,
        44).name = f"{text(name)}.bowl"
    K.lathe(g, metal, [[0.0225, 0.0535], [0.047, 0.0535], [0.0485, 0.0565], [0.047, 0.059], [0.0225, 0.059], [0.0225,
        0.0535]], 0, 0, 0, 44).name = f"{text(name)}.lid"
    K.rod(g, metal, [-0.0465, 0.0605, -0.012], [0.0465, 0.0605, -0.012], 0.0022, 12).name = f"{text(name)}.rest"
    return Obj(rim=0.038, floor=0.0145, inner=0.02, y=0.0592)

def glass(K, g, name=undefined, *_):
    glass = K.mat("#6D7F78", 0.12, 0.12, Obj(transparent=True, opacity=0.62, depthWrite=True))
    K.lathe(g, glass, [[0, 0], [0.052, 0], [0.0575, 0.004], [0.0605, 0.03], [0.0595, 0.055], [0.056, 0.06], [0.05,
        0.058], [0.0425, 0.03], [0.036, 0.0215], [0, 0.0195]], 0, 0, 0, 48).name = f"{text(name)}.block"
    return Obj(rim=0.054, floor=0.0195, inner=0.032, y=0.0592)

def rail(K, g, name=undefined, *_):
    metal = K.m.chrome
    K.lathe(g, metal, [[0, 0], [0.037, 0], [0.0425, 0.004], [0.046, 0.016], [0.05, 0.022], [0.0485, 0.0235], [0.044,
        0.0185], [0.0405, 0.0062], [0.036, 0.0022], [0, 0.0018]], 0, 0, 0, 40).name = f"{text(name)}.dish"
    # Matchbox clip standing at one side.
    K.box(g, metal, 0.0515, 0.022, 0, 0.0016, 0.044, 0.038).name = f"{text(name)}.clip"
    K.box(g, metal, 0.0745, 0.022, 0, 0.0016, 0.044, 0.038).name = f"{text(name)}.clip"
    K.box(g, metal, 0.063, 0.0008, 0, 0.0246, 0.0016, 0.038).name = f"{text(name)}.clip"
    return Obj(rim=0.0455, floor=0.0022, inner=0.034, y=0.023)
TRAY_FORMS = Obj(salver=salver, ball_and_cone=ball_and_cone, glass=glass, rail=rail)

def createSmokersAshtray(K=undefined, parent=undefined, opts=undefined, *_):
    """Ashtray with rests for lit articles. Each `rest` frame lies on the rim with +Z outward, the way
    the mouth end points. `setAsh(0..1)` raises the ash bed.
    """
    if opts is undefined:
        opts = Obj()
    row = pick("createSmokersAshtray", default(opts.variant, "ashtray_salver"))
    g = prop(K, parent, "SmokersAshtray", opts)
    name = g.name
    f = TRAY_FORMS[row.build.form](K, g, name)
    metal = g.children[0].material
    angles = row.build.rests
    rests = []
    for i in range(len(angles)):
        a = angles[i]
        c = math.cos(a)
        s = math.sin(a)
        yaw = K.anchor(g, f"{text(name)}.notch{i}")
        yaw.position.set(s * f.rim, 0, c * f.rim)
        yaw.rotation.y = a
        y = f.y
        if row.build.cradle:
            # Two studs hold a cigar from rolling along the rim.
            for sx in [-1, 1]:
                K.egg(yaw, metal, sx * 0.0125, f.y + 0.001, 0, 0.0036, 0.0055, 0.006, 14).name = f"{text(name)}.stud"
            y = f.y + 0.0006
        rests.append(Obj(name=f"notch.{i}", node=yaw, at=[0, y, 0], y=UP, z=[0, 0, 1], kind="hand", width=0.02,
            depth=0.012))
    bed = K.dynamic(g, f"{text(name)}.ashBed", 0, f.floor - 0.0006, 0)
    still(K.lathe(bed, K.mat("#827C73", 0.98, 0), [[0, 0], [f.inner, 0], [f.inner * 0.9, 0.0016], [f.inner * 0.6,
        0.0028], [f.inner * 0.25, 0.0044], [0, 0.0048]], 0, 0, 0, 26)).name = f"{text(name)}.ash"

    def setAsh(v, *_):
        u = clamp01(v)
        bed.visible = u > 0.01
        bed.scale.set(0.45 + 0.55 * u, max(0.05, u), 0.45 + 0.55 * u)

    setAsh(default(opts.ash, 0))
    tap = K.anchor(g, f"{text(name)}.tap", 0, f.y, f.rim * 0.8)
    crush = K.anchor(g, f"{text(name)}.crush", 0, f.floor + 0.001, f.inner * 0.2)
    tagAnchors(g, Obj(rest=rests))
    tagProp(g, merge(Obj(id=name, com="measured"), bodySpec(g, row)))
    return expose(g, Obj(setAsh=setAsh), Obj(tap=tap, crush=crush, notch=rests[0].node), Obj(rimY=f.y, floorY=f.floor,
        rimRadius=f.rim, innerRadius=f.inner))

# ── Fire ─────────────────────────────────────────────────────────────────────
MATCH_LENGTH = 0.043

def createMatch(K=undefined, parent=undefined, opts=undefined, *_):
    """Wooden safety match along X, head at +X. `setMatch(state)` takes a state from `evalMatch`: the
    flame walks back along the stick and leaves it charred. The object is lighter than the lightest
    registered smoking article, so it carries its measured body without a variant row.
    """
    if opts is undefined:
        opts = Obj()
    g = prop(K, parent, "Match", opts)
    name = g.name
    L = MATCH_LENGTH
    half = L / 2
    wood = K.mat("#C7A574", 0.86, 0)
    black = K.mat("#17120F", 0.96, 0)
    K.box(g, wood, 0, 0, 0, L, 0.0021, 0.0021).name = f"{text(name)}.stick"
    glow = K.mat("#6B2A20", 0.7, 0, Obj(emissive="#FF6A28", emissiveIntensity=0, unique=True))
    head = K.egg(g, glow, half, 0, 0, 0.0026, 0.0017, 0.0017, 14)
    head.name = f"{text(name)}.head"
    char = K.dynamic(g, f"{text(name)}.char", half, 0, 0)
    still(K.box(char, black, -0.5, 0, 0, 1, 0.00225, 0.00225)).name = f"{text(name)}.charred"
    front = K.dynamic(g, f"{text(name)}.front", half, 0.001, 0)
    flame = K.dynamic(front, f"{text(name)}.flameNode")
    fire = buildFlame(K, g, flame, name, Obj(height=0.026, radius=0.0046, lumens=11, years=[1827, None], draught=0.4))
    grip = gripAnchor(K, g, f"{text(name)}.grip", -half + 0.008, 0, 0, "pinch")

    def setMatch(s, *_):
        burnt = min(L * 0.72, s.burned)
        char.visible = burnt > 1e-4
        char.scale.x = max(1e-3, burnt)
        front.position.x = half - max(0, burnt - 0.004)
        glow.emissiveIntensity = 1.6 * s.ember * (0.4 if s.flame > 0.02 else 1)
        if s.burned > 0.0008:
            glow.color.setRGB(0.02, 0.014, 0.012)
        else:
            glow.color.setRGB(0.147, 0.023, 0.014)
        fire.set(s.flame)
        front.updateMatrix()

    setMatch(Obj(flame=0, burned=0, ember=0))

    # The flame rises whatever way the stick points: hand it the prop's stage orientation.
    def setUpright(q, *_):
        front.quaternion.copy(q).invert()

    tagAnchors(g, Obj(grips=Obj(node=grip, y=[1, 0, 0], z=[0, -1, 0], radius=0.0012, length=0.014, hands=1,
        role="operate", handPose="pinch"), ember=Obj(node=front, at=[0, 0, 0], y=[0, 0, 1], z=UP, radius=0.0015,
        burnable=L * 0.72, rate=0.0016)))
    body = bodySpec(g, Obj(body=Obj(fallback="pine", material=Obj({"": Obj(material="pine")}))))
    tagProp(g, Obj(id=name, bottomY=-0.0011, held=default(opts.held, True), com="measured", mass=body.mass,
        body=body.body))
    return expose(g, Obj(setMatch=setMatch, setUpright=setUpright), Obj(grip=grip, head=head, flame=flame),
        Obj(kind="match", length=L))

def createMatchbox(K=undefined, parent=undefined, opts=undefined, *_):
    """Card matchbox with a sliding tray; `setOpen(0..1)`. The striking strip runs along both sides."""
    if opts is undefined:
        opts = Obj()
    row = pick("createMatchbox", "matchbox")
    g = prop(K, parent, "Matchbox", opts)
    name = g.name
    w, h, d = 0.05, 0.015, 0.035
    card = K.m.bookSlate
    tray = K.m.pages
    t = 0.0007
    K.boxOn(g, card, 0, 0, 0, w, t, d).name = f"{text(name)}.sleeve"
    K.boxOn(g, card, 0, h - t, 0, w, t, d).name = f"{text(name)}.sleeve"
    strip = K.mat("#4A2B25", 0.98, 0)
    for s in [-1, 1]:
        K.boxOn(g, strip, 0, t, s * (d / 2 - t / 2), w, h - 2 * t, t).name = f"{text(name)}.striker"
    K.box(g, K.m.pages, 0, h + 0.0001, 0, w * 0.62, 0.0003, d * 0.6).name = f"{text(name)}.label"
    slide = K.dynamic(g, f"{text(name)}.tray")
    K.boxOn(slide, tray, 0, t + 0.0002, 0, w - 0.0006, t, d - 0.0022).name = f"{text(name)}.trayFloor"
    for s in [-1, 1]:
        K.boxOn(slide, tray, 0, 2 * t, s * (d / 2 - 0.0018), w - 0.0006, h - 4.4 * t, t).name = f"{text(name)}.traySide"
        K.boxOn(slide, tray, s * (w / 2 - 0.0007), 2 * t, 0, t, h - 4.4 * t, d - 0.005).name = f"{text(name)}.trayEnd"
    for i in range(14):
        z = (i % 7 - 3) * 0.0041
        y = 0.0032 + math.floor(i / 7) * 0.0026
        K.box(slide, K.m.oak, 0, y, z, 0.0425, 0.002, 0.002).name = f"{text(name)}.matches"
        K.egg(slide, K.m.bookOxblood, 0.0205, y, z, 0.0023, 0.0015, 0.0015, 8).name = f"{text(name)}.heads"
    def setOpen(v, *_):
        slide.position.x = 0.032 * clamp01(v)
    setOpen(default(opts.open, 0))
    strike = K.anchor(g, f"{text(name)}.strike", 0, h / 2, d / 2)
    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, h / 2, 0, "pinch")
    tagAnchors(g, Obj(grips=Obj(node=grip, y=[1, 0, 0], z=UP, radius=h / 2, length=w, hands=1, role="steady",
        handPose="pinch"), slider=Obj(at=[0, h / 2, 0], x=[1, 0, 0], y=UP, z=[0, 0, 1], min=0, max=0.032, mass=0.002)))
    tagProp(g, merge(Obj(id=name, held=opts.held, com="measured"), bodySpec(g, row)))
    return expose(g, Obj(setOpen=setOpen), Obj(grip=grip, strike=strike, tray=slide), Obj(width=w, height=h, depth=d))

def createFlintLighter(K=undefined, parent=undefined, opts=undefined, *_):
    """Flint lighter: hinged pocket model with a chimney, or a cubic table model."""
    if opts is undefined:
        opts = Obj()
    row = pick("createFlintLighter", default(opts.variant, "lighter_pocket"))
    g = prop(K, parent, "FlintLighter", opts)
    name = g.name
    table = row.build.table
    src = row.dims
    w, d, h = src.w, src.d, src.h
    metal = K.m.steel if table else K.m.brass
    dark = K.m.castIron
    split = h * 0.62 if table else h * 0.6
    K.roundedBox(g, metal, 0, split / 2, 0, w, split, d, Obj(radius=0.006 if table
        else 0.0022)).name = f"{text(name)}.case"
    y0 = split
    cw = 0.016 if table else w * 0.46
    cd = 0.012 if table else d * 0.72
    cx = -0.004 if table else -w * 0.12
    K.boxOn(g, K.m.stainless, cx, y0 - 0.001, 0, cw, h * 0.2, cd).name = f"{text(name)}.chimney"
    for i in range(3):
        K.cyl(g, dark, cx + (i - 1) * cw * 0.28, y0 + h * 0.1, 0, cw * 0.07, cd + 0.0006, 8).rotation.x = PI / 2
    wheel = K.dynamic(g, f"{text(name)}.wheel", cx + cw * 0.5 + 0.0042, y0 + h * 0.105, 0)
    rim = K.cyl(wheel, dark, 0, 0, 0, 0.0042, cd * 0.7, 18)
    rim.rotation.x = PI / 2
    rim.name = f"{text(name)}.flintWheel"
    hinge = K.dynamic(g, f"{text(name)}.lid", -w / 2, split, 0)
    lidH = h - split
    K.roundedBox(hinge, metal, w / 2, lidH / 2, 0, w, lidH, d, Obj(radius=0.006 if table
        else 0.0022)).name = f"{text(name)}.lidShell"
    spot = K.anchor(g, f"{text(name)}.jet", cx, y0 + h * 0.2, 0)
    flame = K.dynamic(spot, f"{text(name)}.flameNode")
    fire = buildFlame(K, g, flame, name, Obj(height=0.027, radius=0.0042, lumens=11, years=[1910, None], draught=0.35))

    def setLighter(s, *_):
        hinge.rotation.z = 2.05 * s.lid
        wheel.rotation.z = -1.2 * s.wheel
        fire.set(s.flame)

    setLighter(Obj(lid=0, wheel=0, flame=0))

    def setUpright(q, *_):
        spot.quaternion.copy(q).invert()

    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, split * 0.5, 0, "power_25" if table else "power_10")
    side = K.anchor(g, f"{text(name)}.hinge", -w / 2, split, 0)
    tagAnchors(g, Obj(grips=Obj(node=grip, y=UP, z=[0, 0, 1], radius=d / 2, length=split, hands=1, role="operate",
        handPose="power_25" if table else "power_10"), ember=Obj(node=spot, y=[0, 0, 1], z=UP, radius=0.003),
        hinge=Obj(node=side, x=[1, 0, 0], y=[0, 0, -1], z=UP, min=0, max=2.05, width=w, mass=row.mass.value * 0.25,
        inertia=row.mass.value * 0.25 * w * w / 3)))
    tagProp(g, merge(Obj(id=name, held=opts.held, com="measured"), bodySpec(g, row)))
    return expose(g, Obj(setLighter=setLighter, setUpright=setUpright), Obj(grip=grip, wheel=wheel, flame=flame,
        lid=hinge), Obj(kind="lighter", width=w, height=h, depth=d, split=split))

BLADE_OPEN = 0.0225
BLADE_TRAVEL = 0.0205

# ── Tools and containers ─────────────────────────────────────────────────────
def createCigarCutter(K=undefined, parent=undefined, opts=undefined, *_):
    """Guillotine cutter; `setBlade(0..1)` closes the blade across the opening. The palm bears on the
    fixed loop and the fingers draw the blade loop in, so the grip point travels with the blade.
    """
    if opts is undefined:
        opts = Obj()
    row = pick("createCigarCutter", "cutter_guillotine")
    g = prop(K, parent, "CigarCutter", opts)
    name = g.name
    steel = K.m.stainless
    t = 0.0012
    outline = [[x * 1.06, y] for x, y, *_ in arcPoints(0, 0, 0.0182, 0, 2 * PI, 36)[0:-1]]
    hole = [[x, y] for x, y, *_ in arcPoints(0, 0, 0.0118, 0, 2 * PI, 30)[0:-1]]
    for y in [0, 0.004]:
        K.extrudePlan(g, steel, outline, y, y + t, [hole]).name = f"{text(name)}.plate"
    blade = K.dynamic(g, f"{text(name)}.blade", BLADE_OPEN, 0, 0)
    K.box(blade, K.m.steel, -0.001, 0.0026, 0, 0.021, 0.0014, 0.026).name = f"{text(name)}.bladeSteel"
    for node, x in [[g, -0.0255], [blade, 0.005]]:
        K.ring(node, K.m.brass, x, 0.0026, 0, 0.0065, 0.002, 28, 10).name = f"{text(name)}.loop"
    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, 0.0026, 0, "power_36")
    eye = K.anchor(g, f"{text(name)}.eye", 0, 0.0026, 0)
    def setBlade(v, *_):
        blade.position.x = BLADE_OPEN - BLADE_TRAVEL * clamp01(v)
        grip.position.x = (blade.position.x + 0.0135 - 0.034) / 2
    setBlade(default(opts.blade, 0))
    tagAnchors(g, Obj(grips=Obj(node=grip, y=UP, z=[-1, 0, 0], radius=0.035, length=0.02, hands=1, role="operate",
        handPose="power_36"), slider=Obj(at=[BLADE_OPEN, 0.0026, 0], x=[-1, 0, 0], y=UP, z=[0, 0, -1], min=0,
        max=BLADE_TRAVEL, mass=0.008)))
    tagProp(g, merge(Obj(id=name, held=opts.held, com="measured"), bodySpec(g, row)))
    return expose(g, Obj(setBlade=setBlade), Obj(grip=grip, eye=eye, blade=blade), Obj(kind="cutter", openRadius=0.035,
        closedRadius=0.035 - BLADE_TRAVEL / 2, travel=BLADE_TRAVEL))

def createPipeTamper(K=undefined, parent=undefined, opts=undefined, *_):
    """Turned brass tamper, standing on its flat foot."""
    if opts is undefined:
        opts = Obj()
    row = pick("createPipeTamper", "tamper_brass")
    g = prop(K, parent, "PipeTamper", opts)
    name = g.name
    K.lathe(g, K.m.brass, [[0, 0], [0.0062, 0], [0.0066, 0.0012], [0.006, 0.0042], [0.0034, 0.0075], [0.0029, 0.02],
        [0.0033, 0.036], [0.0052, 0.043], [0.0056, 0.052], [0.0042, 0.06], [0.0064, 0.0655], [0.0048, 0.0705], [0,
        0.072]], 0, 0, 0, 26).name = f"{text(name)}.shaft"
    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, 0.048, 0, "tripod")
    foot = K.anchor(g, f"{text(name)}.foot", 0, 0, 0)
    tagAnchors(g, Obj(grips=Obj(node=grip, y=UP, z=[0, 0, 1], radius=0.0055, length=0.03, hands=1, role="operate",
        handPose="tripod")))
    tagProp(g, merge(Obj(id=name, held=opts.held, com="measured"), bodySpec(g, row)))
    return expose(g, Obj(), Obj(grip=grip, foot=foot), Obj(length=0.072))

def createTobaccoPouch(K=undefined, parent=undefined, opts=undefined, *_):
    """Leather roll-up pouch; `setOpen(0..1)` turns back the flap over loose tobacco."""
    if opts is undefined:
        opts = Obj()
    row = pick("createTobaccoPouch", "pouch_leather")
    g = prop(K, parent, "TobaccoPouch", opts)
    name = g.name
    K.roundedBox(g, K.m.leather, 0, 0.011, 0.004, 0.148, 0.022, 0.078, Obj(radius=0.0095,
        segments=4)).name = f"{text(name)}.body"
    still(K.egg(g, K.mat("#4B2E1B", 0.98, 0), 0, 0.0205, 0.012, 0.052, 0.0045, 0.022, 20)).name = f"{text(name)}.leaf"
    flap = K.dynamic(g, f"{text(name)}.flap", 0, 0.0215, -0.034)
    K.roundedBox(flap, K.m.leather, 0, 0.0026, 0.033, 0.144, 0.0044, 0.066,
        Obj(radius=0.002)).name = f"{text(name)}.flapLeather"
    K.cyl(flap, K.m.brass, 0, 0.0052, 0.054, 0.0055, 0.0022, 18).name = f"{text(name)}.stud"
    def setOpen(v, *_):
        flap.rotation.x = -2.35 * clamp01(v)
    setOpen(default(opts.open, 0))
    leaf = K.anchor(g, f"{text(name)}.leafPoint", 0, 0.025, 0.012)
    tagAnchors(g, Obj(hinge=Obj(node=g, at=[0, 0.0215, -0.034], x=[0, 0, 1], y=[1, 0, 0], z=UP, min=0, max=2.35,
        width=0.066, mass=0.02, inertia=2.9e-5)))
    tagProp(g, merge(Obj(id=name, com="measured"), bodySpec(g, row)))
    return expose(g, Obj(setOpen=setOpen), Obj(leaf=leaf, flap=flap), Obj())

def createCigarBox(K=undefined, parent=undefined, opts=undefined, *_):
    """Hinged cedar box. `setLid(radians)`; `info.slots` are the resting centres for cigars inside."""
    if opts is undefined:
        opts = Obj()
    row = pick("createCigarBox", "box_cedar")
    g = prop(K, parent, "CigarBox", opts)
    name = g.name
    src = row.dims
    w, d = src.w, src.d
    h = row.dims.h
    wood = K.mat("#8E5B3A", 0.66, 0.01)
    t = 0.006
    wall = h - 0.012
    K.boxOn(g, wood, 0, 0, 0, w, t, d).name = f"{text(name)}.floor"
    for s in [-1, 1]:
        K.boxOn(g, wood, 0, t, s * (d / 2 - t / 2), w, wall - t, t).name = f"{text(name)}.side"
        K.boxOn(g, wood, s * (w / 2 - t / 2), t, 0, t, wall - t, d - 2 * t).name = f"{text(name)}.end"
    lid = K.dynamic(g, f"{text(name)}.lid", 0, wall, -d / 2 + 0.001)
    K.boxOn(lid, wood, 0, 0.0004, d / 2 - 0.001, w, 0.0116, d).name = f"{text(name)}.lidPanel"
    K.box(lid, K.m.bookOxblood, 0, 0.0121, d / 2, w * 0.5, 0.0006, d * 0.42).name = f"{text(name)}.label"
    K.box(lid, K.m.brass, 0, 0.003, d + 0.0002, 0.014, 0.01, 0.0022).name = f"{text(name)}.catch"
    def setLid(a, *_):
        lid.rotation.x = -min(1.9, max(0, a))
    setLid(default(opts.lid, 0))
    slots = [freeze_data([0, t + 0.0105, (i - 2) * 0.0235]) for i in range(5)]
    inside = K.anchor(g, f"{text(name)}.inside", *slots[3])
    tagAnchors(g, Obj(hinge=Obj(node=g, at=[0, wall, -d / 2 + 0.001], x=[0, 0, 1], y=[1, 0, 0], z=UP, min=0, max=1.9,
        width=d, mass=0.12, inertia=0.12 * d * d / 3), handle=Obj(node=lid, at=[0, 0.006, d], x=[1, 0, 0], y=UP, z=[0,
        0, 1], kind="latch", motion="pull", arm=d, min=0, max=1.9, radius=0.008, length=0.02, handPose="pinch")))
    tagProp(g, merge(Obj(id=name, com="measured"), bodySpec(g, row)))
    return expose(g, Obj(setLid=setLid), Obj(lid=lid, inside=inside), Obj(slots=freeze_data(slots), wall=wall))

def createCigaretteCase(K=undefined, parent=undefined, opts=undefined, *_):
    """Silver pocket case for cigarettes, hinged along its long side; `setOpen(0..1)`."""
    if opts is undefined:
        opts = Obj()
    row = pick("createCigaretteCase", "case_silver")
    g = prop(K, parent, "CigaretteCase", opts)
    name = g.name
    src = row.dims
    w, d, h = src.w, src.d, src.h
    metal = K.m.silver
    K.roundedBox(g, metal, 0, h * 0.27, 0, w, h * 0.54, d, Obj(radius=0.002)).name = f"{text(name)}.back"
    lid = K.dynamic(g, f"{text(name)}.lid", 0, h * 0.54, -d / 2)
    K.roundedBox(lid, metal, 0, h * 0.225, d / 2, w, h * 0.45, d, Obj(radius=0.002)).name = f"{text(name)}.front"
    K.box(lid, K.m.brass, 0, h * 0.2, d + 0.0006, 0.012, 0.0028, 0.0026).name = f"{text(name)}.catch"
    for i in range(7):
        still(K.cyl(g, K.m.pages, (i - 3) * 0.0088, h * 0.46, 0.002, 0.0038, 0.07, 12)).rotation.x = PI / 2
    def setOpen(v, *_):
        lid.rotation.x = -1.95 * clamp01(v)
    setOpen(default(opts.open, 0))
    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, h / 2, 0, "book_hold")
    inside = K.anchor(g, f"{text(name)}.inside", 0.0088, h * 0.6, 0.002)
    tagAnchors(g, Obj(grips=Obj(node=grip, y=[1, 0, 0], z=UP, radius=h / 2, length=w, hands=1, role="support",
        handPose="book_hold"), hinge=Obj(node=g, at=[0, h * 0.54, -d / 2], x=[0, 0, 1], y=[1, 0, 0], z=UP, min=0,
        max=1.95, width=d, mass=row.mass.value * 0.45, inertia=row.mass.value * 0.45 * d * d / 3)))
    tagProp(g, merge(Obj(id=name, held=opts.held, com="measured"), bodySpec(g, row)))
    return expose(g, Obj(setOpen=setOpen), Obj(grip=grip, lid=lid, inside=inside), Obj())

# ── Variant rows ─────────────────────────────────────────────────────────────
ERA_NOTE = "Era bounds are working assumptions."

def cigarRow(id, label, length, diameter, build, src, eraStart, style):
    # Weight from the density band of cigar tobacco; no opened source lists it by format.
    volume = PI * (diameter / 2) ** 2 * length * (1 - div(0.3 * build.taper, length) if build.taper else 1)
    return Obj(id=f"smoking.{text(id)}", family="smoking", form="cigar", label=label, factory="createCigar",
        options=Obj(variant=id), build=build, eraStart=eraStart, eraEnd=None, culture=["cuban", "european", "american"],
        style=style, status="original", dims=Obj(w=length, d=diameter, h=diameter, basis="spec", src=src[0],
        range=Obj(d=[diameter * 0.94, diameter * 1.12], h=[diameter * 0.94, diameter * 1.12])),
        mass=Obj(value=280 * volume, lo=200 * volume, hi=360 * volume, basis="est", src="NCI"), materials=["tobacco",
        "paper"], src=[*src, "NCI", "RICE1976"], body=Obj(mesh=Obj(band=Obj(material="paper", fill=0.25),
        bandEdge=Obj(material="paper", fill=0.25), coal=Obj(mode="skip"), ashColumn=Obj(mode="skip"),
        char=Obj(mode="skip"), foot=Obj(mode="skip"), cutFace=Obj(mode="skip")), fallback="tobacco"),
        note=f"{f"Smoking time about {text(build.minutes)} min sets the rate of advance." if build.minutes else "Rate of advance assumed."} {ERA_NOTE}")

ROD_SKIP = Obj(coal=Obj(mode="skip"), ashColumn=Obj(mode="skip"), char=Obj(mode="skip"), foot=Obj(mode="skip"),
    tobacco=Obj(mode="skip"), ash=Obj(mode="skip"), flame=Obj(mode="skip"), flameCore=Obj(mode="skip"))

# `slight` marks a pipe below the size band of its form; it then answers to the family band.
def pipeRow(id, label, form, size, mass, extra):
    w, d, h = take(size, 3)
    return merge(Obj(id=f"smoking.{text(id)}", family="smoking"), Obj(anchors=["mouthpiece", "ember",
        "grips"]) if extra.slight else Obj(form="pipe"), label=label, factory="createPipe", options=Obj(variant=id),
        build=Obj(form=form, minutes=default(extra.minutes, 45)), eraStart=extra.era[0], eraEnd=extra.era[1],
        culture=extra.culture, style=extra.style, status=default(extra.status, "original"), dims=merge(Obj(w=w, d=d,
        h=h, basis=extra.basis, src=extra.src[0]), Obj(range=extra.range) if extra.range else Obj()), mass=mass,
        materials=extra.materials, src=extra.src, body=Obj(mesh=merge(ROD_SKIP, extra.mesh), fallback=extra.fallback),
        note=extra.note)

# Variant rows of every smoking article and accessory.
def fn(item):
    id, label, holder, metal, era, materials, note, kg = take(item, 8)
    return Obj(id=f"smoking.{text(id)}", family="smoking", label=label, factory="createCigaretteHolder",
        options=Obj(variant=id), build=Obj(holder=holder, metal=metal), anchors=["mouthpiece", "ember", "ash", "grips"],
        eraStart=era, eraEnd=1970, culture=["french", "european", "american"], style="art_deco", status="original",
        dims=Obj(w=holder + 0.056, d=0.0124, h=0.0124, basis="rec", src="VAM"), mass=Obj(value=kg, lo=kg * 0.65,
        hi=kg * 1.5, basis="calc", src="DESIGN"), materials=[*materials, "paper", "tobacco"], src=["VAM"],
        body=Obj(mesh=merge(ROD_SKIP, tube=Obj(material="aluminium" if metal else "bakelite",
        fill=0.5 if metal else 0.58), collar=Obj(material="aluminium" if metal else "brass", fill=0.8),
        barrel=Obj(density=260)), fallback="paper"),
        note=f"{text(note)} The recorded length is the holder; the cigarette adds 56 mm.")
SMOKING_VARIANTS = defineVariants([cigarRow("cigar_panatela", "Slim panatela", 0.115, 0.01032, Obj(), ["VITOLA3"], 1920,
    "panatela"), cigarRow("cigar_petit_corona", "Petit corona", 0.129, 0.01667, Obj(minutes=30), ["VITOLA1", "VITOLA2"],
    1880, "petit_corona"), cigarRow("cigar_corona", "Corona", 0.142, 0.01667, Obj(minutes=33), ["VITOLA1", "VITOLA2"],
    1850, "corona"), cigarRow("cigar_lancero", "Lancero with pigtail cap", 0.192, 0.01508, Obj(minutes=60,
    pigtail=True), ["VITOLA2"], 1900, "lancero"), cigarRow("cigar_robusto", "Robusto", 0.124, 0.01984, Obj(minutes=35),
    ["VITOLA1"], 1930, "robusto"), cigarRow("cigar_piramide", "Piramide with tapered head", 0.156, 0.02064,
    Obj(minutes=60, taper=0.05), ["VITOLA1"], 1850, "figurado"), cigarRow("cigar_julieta", "Long corona (julieta)",
    0.178, 0.01865, Obj(minutes=65), ["VITOLA1"], 1900, "julieta"), cigarRow("cigar_double_corona", "Double corona",
    0.194, 0.01945, Obj(minutes=75), ["VITOLA1"], 1880, "double_corona"), Obj(id="smoking.cigarette_filter",
    family="smoking", form="cigarette", label="King-size filter cigarette", factory="createCigarette",
    options=Obj(variant="cigarette_filter"), build=Obj(tip=0.026, seconds=300), eraStart=1950, eraEnd=None,
    culture=["american", "european"], style="filter", status="original", dims=Obj(w=0.083, d=0.0078, h=0.0078,
    basis="spec", src="FILTERPAT", range=Obj(w=[0.075, 0.091])), mass=Obj(value=0.0009, lo=0.0006, hi=0.0013,
    basis="est", src="ASSUMED"), materials=["paper", "tobacco"], src=["FILTERPAT", "ROSENBERRY2018"],
    body=Obj(mesh=merge(ROD_SKIP, mouthEnd=Obj(density=180), barrel=Obj(density=250)), fallback="paper"),
    note=f"Length and girth lie inside the patent's size class. {ERA_NOTE}"), Obj(id="smoking.cigarette_plain",
    family="smoking", form="cigarette", label="Plain rolled cigarette", factory="createCigarette",
    options=Obj(variant="cigarette_plain"), build=Obj(tip=0, seconds=300), eraStart=1845, eraEnd=None,
    culture=["european", "ottoman", "american"], style="plain", status="reconstruction", dims=Obj(w=0.07, d=0.0082,
    h=0.0082, basis="assumed", src="ASSUMED"), mass=Obj(value=0.00095, lo=0.0006, hi=0.0014, basis="est",
    src="ASSUMED"), materials=["paper", "tobacco"], src=["ASSUMED"], body=Obj(mesh=merge(ROD_SKIP,
    mouthEnd=Obj(density=260), barrel=Obj(density=260)), fallback="paper"), note="No measured record opened."),
    *[fn(v) for v in [["holder_resin", "Resin evening holder with cigarette", 0.224, False, 1915, ["bakelite", "gold"],
    "V&A S.44-1993, about 1924.", 0.0085], ["holder_metal", "Aluminium holder with cigarette", 0.27, True, 1920,
    ["aluminium", "steel"], "V&A CIRC.40-1972, about 1925.", 0.0145]]], pipeRow("pipe_billiard",
    "Straight briar billiard", "billiard", [0.1448, 0.0384, 0.0474], Obj(value=0.044, lo=0.028, hi=0.065, basis="est",
    src="WOODDB"), Obj(era=[1850, None], culture=["french", "british"], style="billiard", basis="assumed",
    src=["ASSUMED", "WOODDB"], status="reconstruction", materials=["briar", "ebonite", "silver"], fallback="briar",
    mesh=Obj(stem=Obj(material="ebonite", fill=0.65), bowl=Obj(material="briar", fill=0.86), shank=Obj(material="briar",
    fill=0.68)), note="Maker sizes were not opened; proportions assumed.")), pipeRow("pipe_bent", "Bent briar", "bent",
    [0.1386, 0.0416, 0.07], Obj(value=0.054, lo=0.032, hi=0.08, basis="est", src="WOODDB"), Obj(era=[1860, None],
    culture=["french", "british"], style="bent", basis="assumed", src=["ASSUMED", "WOODDB"], status="reconstruction",
    materials=["briar", "ebonite"], fallback="briar", mesh=Obj(stem=Obj(material="ebonite", fill=0.68),
    shank=Obj(material="briar", fill=0.68), bowl=Obj(material="briar", fill=0.89)),
    note="Maker sizes were not opened; proportions assumed.")), pipeRow("pipe_calabash", "Calabash with meerschaum cup",
    "calabash", [0.154, 0.0592, 0.0872], Obj(value=0.082, lo=0.06, hi=0.105, basis="spec", src="CALABASH"),
    Obj(era=[1890, None], culture=["british", "french", "south_african"], style="calabash", basis="spec",
    src=["CALABASH", "ETBSOLID"], materials=["mahogany", "meerschaum", "ebonite"], fallback="mahogany",
    mesh=Obj(gourd=Obj(material="mahogany", fill=0.54), cup=Obj(material="meerschaum"), stem=Obj(material="ebonite",
    fill=0.7)), note="Chamber 20 mm wide and 30 mm deep as recorded. Hollow under the cup.")),
    pipeRow("pipe_meerschaum", "Carved meerschaum with amber bit", "meerschaum", [0.18, 0.055, 0.08], Obj(value=0.07,
    lo=0.055, hi=0.1, basis="rec", src="SMG"), Obj(era=[1750, 1920], culture=["austrian", "german", "european"],
    style="carved", basis="rec", src=["SMG", "ETBSOLID"], materials=["meerschaum", "amberResin", "silver"],
    fallback="meerschaum", mesh=Obj(bowl=Obj(material="meerschaum", fill=0.6), leaf=Obj(material="meerschaum",
    fill=0.25), shank=Obj(material="meerschaum", fill=0.58), stem=Obj(material="amberResin", fill=0.66)),
    note="Science Museum Group A54836, 1851 to 1900.")), pipeRow("pipe_clay_short", "Short London clay", "clay", [0.19,
    0.0216, 0.053], Obj(value=0.02, lo=0.015, hi=0.027, basis="rec", src="SMG"), Obj(era=[1580, 1900],
    culture=["english", "dutch"], style="spurred_clay", basis="rec", src=["SMG"], minutes=18, materials=["clay"],
    fallback="clay", mesh=Obj(stem=Obj(material="clay", fill=0.52), bowl=Obj(material="clay", fill=0.85)),
    note="Science Museum Group A653282, 1740 to 1790.")), pipeRow("pipe_churchwarden", "Long clay churchwarden", "clay",
    [0.552, 0.0244, 0.05], Obj(value=0.05, lo=0.034, hi=0.07, basis="calc", src="ETBSOLID"), Obj(era=[1700, 1900],
    culture=["dutch", "english"], style="churchwarden", basis="rec", src=["VAM", "ETBSOLID"], minutes=22,
    materials=["clay"], fallback="clay", mesh=Obj(stem=Obj(material="clay", fill=0.65), bowl=Obj(material="clay")),
    note="V&A 4118J-1901, Gouda, mid-19th century; only the length is recorded.")), pipeRow("pipe_kiseru",
    "Kiseru with bamboo stem", "kiseru", [0.2054, 0.0148, 0.0189], Obj(value=0.022, lo=0.013, hi=0.036, basis="est",
    src="WOODDB"), Obj(slight=True, era=[1600, 1950], culture=["japanese"], style="edo", basis="rec", src=["CMA",
    "WOODDB"], minutes=2.5, materials=["bamboo", "bronze"], fallback="bamboo", mesh=Obj(bowl=Obj(material="bronze",
    fill=0.72), neck=Obj(material="bronze", fill=0.34), mouthEnd=Obj(material="bronze", fill=0.34),
    stem=Obj(material="bamboo", fill=0.7)), note="Cleveland 1939.308; only the length is recorded.")),
    designRow(Obj(id="smoking.ashtray_salver", family="smoking", form="ashtray", label="Bronze cigar salver",
    factory="createSmokersAshtray", options=Obj(variant="ashtray_salver"), build=Obj(form="salver", rests=[0, 2.094,
    4.189], cradle=True), anchors=["rest"], eraStart=1850, eraEnd=1930, culture=["european"], style="victorian",
    size=[0.14, 0.14, 0.031], kg=0.81, materials=["bronze"], body=Obj(mesh=Obj(ash=Obj(mode="skip")),
    fallback="bronze"), note="Composite period form.")), Obj(id="smoking.ashtray_ball_cone", family="smoking",
    form="ashtray", label="Ball-and-cone table ashtray", factory="createSmokersAshtray",
    options=Obj(variant="ashtray_ball_cone"), build=Obj(form="ball_and_cone", rests=[2.7], cradle=False),
    anchors=["rest"], eraStart=1924, eraEnd=1933, culture=["german"], style="modernist", status="original",
    dims=Obj(w=0.099, d=0.099, h=0.0627, basis="rec", src="VAM", range=Obj(h=[0.058, 0.07])), mass=Obj(value=0.42,
    lo=0.24, hi=0.68, basis="est", src="ETBMETAL"), materials=["brass"], src=["VAM", "ETBMETAL"],
    body=Obj(mesh=Obj(ash=Obj(mode="skip"), bowl=Obj(fill=0.5), foot=Obj(fill=0.6), lid=Obj(fill=0.45)),
    fallback="brass", material=Obj(stainless=Obj(material="brass", fill=0.5))), note="V&A M.73&A-1988."),
    Obj(id="smoking.ashtray_glass", family="smoking", form="ashtray", label="Thick glass ashtray",
    factory="createSmokersAshtray", options=Obj(variant="ashtray_glass"), build=Obj(form="glass", rests=[0, 1.571,
    3.142, 4.712], cradle=False), anchors=["rest"], eraStart=1935, eraEnd=1980, culture=["dutch", "european"],
    style="modern", status="original", dims=Obj(w=0.121, d=0.121, h=0.06, basis="rec", src="MOMA"), mass=Obj(value=1.02,
    lo=0.8, hi=1.6, basis="calc", src="ETBSOLID"), materials=["sodaGlass"], src=["MOMA", "ETBSOLID"],
    body=Obj(mesh=Obj(ash=Obj(mode="skip")), fallback="sodaGlass"), note="MoMA 130.1948."),
    Obj(id="smoking.ashtray_rail", family="smoking", form="ashtray", label="Railway chrome ashtray with match holder",
    factory="createSmokersAshtray", options=Obj(variant="ashtray_rail"), build=Obj(form="rail", rests=[3.665, 5.236],
    cradle=False), anchors=["rest"], eraStart=1925, eraEnd=1950, culture=["british"], style="railway",
    status="original", dims=Obj(w=0.128, d=0.1, h=0.044, basis="rec", src="SMG"), mass=Obj(value=0.17, lo=0.12, hi=0.24,
    basis="rec", src="SMG"), materials=["steel"], src=["SMG"], body=Obj(mesh=Obj(ash=Obj(mode="skip"),
    dish=Obj(material="steel", fill=0.62), clip=Obj(material="steel", fill=0.8)), fallback="steel"),
    note="Science Museum Group 1990-7713/2; height assumed."), Obj(id="smoking.matchbox", family="smoking",
    form="small", label="Card matchbox with sliding tray", factory="createMatchbox", anchors=["grips", "slider"],
    eraStart=1890, eraEnd=None, culture=["swedish", "british", "european"], style="safety", status="original",
    dims=Obj(w=0.05, d=0.035, h=0.015, basis="rec", src="MATCHBOX"), mass=Obj(value=0.0058, lo=0.004, hi=0.013,
    basis="calc", src="ETBSOLID"), materials=["cardboard", "poplar"], src=["MATCHBOX", "ETBSOLID"],
    body=Obj(mesh=Obj(matches=Obj(material="poplar"), heads=Obj(material="poplar")), fallback="cardboard"),
    note="Fourteen matches."), Obj(id="smoking.lighter_pocket", family="smoking", form="lighter",
    label="Pocket flint lighter with hinged lid", factory="createFlintLighter", options=Obj(variant="lighter_pocket"),
    build=Obj(table=False), eraStart=1933, eraEnd=None, culture=["american"], style="windproof", status="original",
    dims=Obj(w=0.034, d=0.01, h=0.053, basis="rec", src="VAM"), mass=Obj(value=0.056, lo=0.04, hi=0.085, basis="est",
    src="ETBMETAL"), materials=["brass", "steel"], src=["VAM", "ETBMETAL"], body=Obj(mesh=merge(ROD_SKIP,
    case=Obj(fill=0.42), lidShell=Obj(fill=0.24), chimney=Obj(fill=0.35)), fallback="steel"),
    note="V&A loan 2493. No weight is recorded."), Obj(id="smoking.lighter_table", family="smoking", form="lighter",
    label="Cubic table lighter", factory="createFlintLighter", options=Obj(variant="lighter_table"),
    build=Obj(table=True), eraStart=1930, eraEnd=1960, culture=["british"], style="table", status="original",
    dims=Obj(w=0.055, d=0.055, h=0.055, basis="rec", src="SMG"), mass=Obj(value=0.133, lo=0.1, hi=0.17, basis="rec",
    src="SMG"), materials=["steel", "bakelite"], src=["SMG"], body=Obj(mesh=merge(ROD_SKIP, case=Obj(material="steel",
    fill=0.11), lidShell=Obj(material="steel", fill=0.086), chimney=Obj(fill=0.42)), fallback="steel"),
    note="Science Museum Group 2005-212."), designRow(Obj(id="smoking.cutter_guillotine", family="smoking",
    form="small", label="Guillotine cigar cutter", factory="createCigarCutter", anchors=["grips", "slider"],
    eraStart=1880, eraEnd=None, culture=["european", "american"], style="guillotine", size=[0.07, 0.0364, 0.0052],
    range=Obj(w=[0.055, 0.085]), kg=0.022, materials=["stainlessSteel", "brass"],
    body=Obj(mesh=Obj(loop=Obj(material="brass", fill=0.6)), fallback="stainlessSteel"),
    note="No measured record opened.")), designRow(Obj(id="smoking.tamper_brass", family="smoking",
    label="Turned brass pipe tamper", factory="createPipeTamper", anchors=["grips"], eraStart=1650, eraEnd=None,
    culture=["english", "european"], style="turned", size=[0.0132, 0.0132, 0.072], kg=0.038, tipMin=0.12,
    materials=["brass"], body=Obj(fallback="brass"), note="No measured record opened.")),
    designRow(Obj(id="smoking.pouch_leather", family="smoking", form="small", label="Leather tobacco pouch",
    factory="createTobaccoPouch", anchors=["hinge"], eraStart=1800, eraEnd=None, culture=["european", "american"],
    style="roll_up", size=[0.148, 0.078, 0.0288], range=Obj(h=[0.024, 0.034]), kg=0.098, materials=["leather",
    "tobacco", "brass"], body=Obj(mesh=Obj(body=Obj(density=260), leaf=Obj(mode="skip"),
    flapLeather=Obj(material="leather"), stud=Obj(material="brass")), fallback="leather"),
    note="No measured record opened.")), designRow(Obj(id="smoking.box_cedar", family="smoking",
    label="Hinged cedar cigar box", factory="createCigarBox", anchors=["hinge", "handle"], eraStart=1840, eraEnd=None,
    culture=["cuban", "european", "american"], style="boite_nature", size=[0.23, 0.15, 0.056], kg=0.284,
    materials=["cedar", "brass", "paper"], body=Obj(mesh=Obj(label=Obj(material="paper"), catch=Obj(material="brass")),
    fallback="cedar"), note="No measured record opened.")), Obj(id="smoking.case_silver", family="smoking",
    form="small", label="Silver cigarette case", factory="createCigaretteCase", anchors=["grips", "hinge"],
    eraStart=1880, eraEnd=1960, culture=["british", "european"], style="edwardian", status="original", dims=Obj(w=0.093,
    d=0.08, h=0.01, basis="rec", src="VAM"), mass=Obj(value=0.1595, lo=0.12, hi=0.2, basis="rec", src="VAM"),
    materials=["silver", "brass"], src=["VAM"], body=Obj(mesh=Obj(back=Obj(material="silver", fill=0.21),
    front=Obj(material="silver", fill=0.21)), material=Obj(pages=Obj(mode="skip")), fallback="brass"),
    note="V&A T.111:1, 2-1998, London 1903.")], Obj(sources=SMOKING_SOURCES))

SMOKING_CATALOG = freeze_data(Obj(createCigar=createCigar, createCigarette=createCigarette,
    createCigaretteHolder=createCigaretteHolder, createPipe=createPipe, createSmokersAshtray=createSmokersAshtray,
    createMatch=createMatch, createMatchbox=createMatchbox, createFlintLighter=createFlintLighter,
    createCigarCutter=createCigarCutter, createPipeTamper=createPipeTamper, createTobaccoPouch=createTobaccoPouch,
    createCigarBox=createCigarBox, createCigaretteCase=createCigaretteCase))

def createSmokingArticle(K, parent, id, opts=undefined):
    """Builds the article a variant row describes."""
    if opts is undefined:
        opts = Obj()
    key = id if id.startswith("smoking.") else f"smoking.{text(id)}"
    row = js_at(SMOKING_VARIANTS, key)
    if not row:
        raise RangeError(f"createSmokingArticle: unknown variant \"{text(id)}\"")
    return SMOKING_CATALOG[row.factory](K, parent, merge(row.options, opts))

