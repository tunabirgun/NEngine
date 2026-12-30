# SPDX-License-Identifier: MIT
# Translated from src/library/pass_points.js. Do not edit.
"""NEngine Universal Prop Pass Points

Table-driven resolver that computes natural giver and receiver grip pairs (`passPointsOf`)
for small handheld props directly from their geometry and metadata, without mutating
individual prop builders. Covers six real-life passing patterns:
  - `rim_base`:      glasses and small vessels (lower body exposes upper rim for taker)
  - `neck_body`:     bottles, tall vessels, stems and table lamps (lower body & upper neck)
  - `handle_base`:   handled cups, saucers and lanterns (supportive base/saucer & rim/handle)
  - `opposite_edges`: books, tablets, boxes, loaves, trays, cases and benchtop objects
  - `ring_blade`:    scissors and shears (ring handle & closed blade spine)
  - `rod_shaft`:     pens, sticks, cigars, combs and remotes (two separated shaft holds)
  - `hang_palm`:     tiny pocket items and keys (pinch/bow hang into cupped open palm)

Intangible effects (e.g. vapor plumes) and wall-mounted controls are explicitly refused with
a human-readable reason.
"""
import math
from ..js import (Obj, RangeError, Regex, Set, default, div, fields, fixed, freeze_data, get, irange,
    length as js_length, match, nil, sort, splice, text, truthy, undefined)
from ..core import three as T
from .anchors import anchorsOf, tagAnchors

def V(x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    return T.Vector3(x, y, z)
_p = V()
_mOwn = T.Matrix4()
_mLocal = T.Matrix4()

def unit(v, *_):
    n = math.hypot(v[0], v[1], v[2])
    return [v[0] / n, v[1] / n, v[2] / n] if n > 1e-9 else [0, 1, 0]

def cross(a, b=undefined, *_):
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]

def makeGripFrame(prop, opts, *_):
    """Builds a frozen interaction grip frame compatible with `anchorsOf(prop).grips`."""
    name, at, y, z, radius, length, role, handPose, hands = fields(opts, name=undefined, at=undefined, y=undefined,
        z=undefined, radius=undefined, length=undefined, role="support", handPose="book_hold", hands=1)
    ay = unit(y)
    az = unit(z)
    ax = unit(cross(ay, az))
    azOrtho = unit(cross(ax, ay))
    return freeze_data(Obj(node=prop, origin=freeze_data([at[0], at[1], at[2]]), x=freeze_data(ax), y=freeze_data(ay),
        z=freeze_data(azOrtho), radius=max(0.0008, radius), length=max(0.008, length), hands=hands, role=role,
        handPose=handPose, name=name))

def localBoundsOf(prop):
    """Local axis-aligned bounds of `prop` in its own unscaled, unrotated coordinate frame."""
    box = T.Box3()
    part = T.Box3()

    # Accumulate child matrices without including the prop or its stage. Transforming
    # a world AABB back into local space would inflate it on a rotated stage.
    def visit(node, matrix=undefined, *_):
        if node.geometry:
            source = node if node.boundingBox is not undefined else node.geometry
            if not source.boundingBox:
                source.computeBoundingBox()
            box.union(part.copy(source.boundingBox).applyMatrix4(matrix))
        for child in node.children:
            if child.matrixAutoUpdate:
                child.updateMatrix()
            visit(child, T.Matrix4().multiplyMatrices(matrix, child.matrix))

    visit(prop, T.Matrix4())
    return box

def radialGirthAt(prop, cx, y, cz, band=0.025, fallback=0.024):
    """Measures the radial girth of `prop` around `(cx, cz)` within `band` metres of height `y`."""
    maxR = 0
    prop.updateWorldMatrix(True, True)
    _mOwn.copy(prop.matrixWorld).invert()
    def fn(o, *_):
        nonlocal maxR
        attr = get(o, "isMesh") and get(get(o.geometry, "attributes"), "position")
        if not attr:
            return
        _mLocal.multiplyMatrices(_mOwn, o.matrixWorld)
        for i in irange(attr.count):
            _p.fromBufferAttribute(attr, i).applyMatrix4(_mLocal)
            if abs(_p.y - y) <= band:
                r = math.hypot(_p.x - cx, _p.z - cz)
                if r > maxR:
                    maxR = r
    prop.traverse(fn)
    return maxR if maxR > 0.004 and maxR < 0.16 else fallback

def detectSpillable(prop):
    """Checks whether `prop` or any child declares liquid / open-flame spillable metadata."""
    yes = False
    def fn(o, *_):
        nonlocal yes
        info = get(o.userData, "info")
        anc = anchorsOf(o)
        if get(info, "tea") or get(info, "cupId") or get(info, "kind") == "tea_glass" or get(info,
                "kind") == "saucer" or get(info,
                "kind") == "lantern" or Regex("lantern|candle|coffee|saucer|tea_glass|tumbler|inkwell|mug|cup",
                "i").test(o.name if truthy(o.name) else "") or get(anc, "vessel") and not Regex("pipe",
                "i").test(o.name if truthy(o.name) else "") or get(info, "capacity") > 0 and get(info,
                "mouthRadius") > 0.015:
            yes = True
    prop.traverse(fn)
    return yes

def inspectProp(prop):
    """Collects a compact descriptor of `prop` used by `PASS_POINT_RULES`."""
    name = prop.name if truthy(prop.name) else ""
    info = get(prop.userData, "info") or Obj()
    kind = text((info.kind if truthy(info.kind) else get(get(prop.userData, "nx"), "kind")) or "")
    anchors = anchorsOf(prop)
    existingGrips = default(get(anchors, "grips"), [])
    box = localBoundsOf(prop)
    size = V(0, 0, 0) if box.isEmpty() else box.getSize(V())
    center = V(0, 0, 0) if box.isEmpty() else box.getCenter(V())
    dims = sort([size.x, size.y, size.z], lambda a, b: a - b)
    minDim = dims[0]
    midDim = dims[1]
    maxDim = dims[2]
    horizMax = max(size.x, size.z)
    horizMin = min(size.x, size.z)
    horizRound = horizMax > 1e-4 and div(horizMin, horizMax) > 0.78
    spillable = detectSpillable(prop)
    mounted = bool(info.mounted or not nil(info.mountY) or get(get(prop.userData, "nx"), "mounted"))
    if not mounted and Regex("WallControl", "i").test(name):
        mounted = True
    hasMesh = False
    def fn(o, *_):
        nonlocal hasMesh
        if get(o, "isMesh") and get(get(get(o.geometry, "attributes"), "position"), "count") > 0:
            hasMesh = True
    prop.traverse(fn)
    return Obj(prop=prop, name=name, info=info, kind=kind, anchors=anchors, existingGrips=existingGrips, box=box,
        size=size, center=center, minDim=minDim, midDim=midDim, maxDim=maxDim, horizMax=horizMax, horizMin=horizMin,
        horizRound=horizRound, spillable=spillable, mounted=mounted, hasMesh=hasMesh)

# ── Pattern builders ────────────────────────────────────────────────────────
def buildDishRim(ctx, opts=undefined):
    """Two opposite rim grips on a shallow dish, saucer, tray, or cup-with-saucer."""
    twoHanded, names, rimFraction = fields(opts, twoHanded=False, names=["saucer", "rim"], rimFraction=0.88)
    prop, box, center, size = ctx.prop, ctx.box, ctx.center, ctx.size
    rimR = max(0.025, 0.5 * min(size.x, size.z) * rimFraction)
    rimY = box.min.y + min(0.022, max(0.008, size.y * 0.42))
    rad = max(0.002, min(0.012, (rimY - box.min.y) * 0.5))
    return Obj(pattern="handle_base" if twoHanded else "rim_base", twoHanded=twoHanded,
        grips=freeze_data([makeGripFrame(prop, Obj(name=names[0], at=[center.x + rimR, rimY, center.z], y=[0, 1, 0],
        z=[1, 0, 0], radius=rad, length=0.032, handPose="book_hold")), makeGripFrame(prop, Obj(name=names[1],
        at=[center.x - rimR, rimY, center.z], y=[0, 1, 0], z=[-1, 0, 0], radius=rad, length=0.032,
        handPose="book_hold"))]))

def buildRimBase(ctx, opts=undefined):
    """Vertical cylinder with lower body grip (giver exposes upper half) and upper rim/neck grip."""
    twoHanded, lowFrac, highFrac, names, poseLow, poseHigh = fields(opts, twoHanded=False, lowFrac=0.32, highFrac=0.78,
        names=["body", "rim"], poseLow="cup_cradle", poseHigh="cup_cradle")
    prop, box, center, size = ctx.prop, ctx.box, ctx.center, ctx.size
    yLow = box.min.y + size.y * lowFrac
    yHigh = box.min.y + size.y * highFrac
    fb = min(0.075, 0.5 * min(size.x, size.z))
    rLow = min(0.075, radialGirthAt(prop, center.x, yLow, center.z, max(0.022, size.y * 0.16), fb))
    rHigh = min(0.075, radialGirthAt(prop, center.x, yHigh, center.z, max(0.022, size.y * 0.16), fb))
    return Obj(pattern="rim_base", twoHanded=twoHanded, grips=freeze_data([makeGripFrame(prop, Obj(name=names[0],
        at=[center.x, yLow, center.z], y=[0, 1, 0], z=[0, 0, 1], radius=rLow, length=max(0.025, size.y * 0.32),
        handPose=poseLow)), makeGripFrame(prop, Obj(name=names[1], at=[center.x, yHigh, center.z], y=[0, 1, 0], z=[0, 0,
        -1], radius=rHigh, length=max(0.025, size.y * 0.30), handPose=poseHigh))]))

def buildNeckBody(ctx, opts=undefined):
    """Bottle, candlestick, or lamp: lower body/base grip + upper neck/stem grip."""
    lowFrac, highFrac, names = fields(opts, lowFrac=0.35, highFrac=0.86, names=["body", "neck"])
    prop, box, center, size = ctx.prop, ctx.box, ctx.center, ctx.size
    yBody = box.min.y + size.y * lowFrac
    yNeck = box.min.y + size.y * highFrac
    fbBody = min(0.075, 0.5 * min(size.x, size.z))
    rBody = min(0.075, radialGirthAt(prop, center.x, yBody, center.z, max(0.026, size.y * 0.16), fbBody))
    rNeck = min(0.075, radialGirthAt(prop, center.x, yNeck, center.z, max(0.026, size.y * 0.16), min(0.024, fbBody)))
    return Obj(pattern="neck_body", twoHanded=False, grips=freeze_data([makeGripFrame(prop, Obj(name=names[0],
        at=[center.x, yBody, center.z], y=[0, 1, 0], z=[0, 0, 1], radius=rBody, length=max(0.05, size.y * 0.28),
        handPose="handle_grip")), makeGripFrame(prop, Obj(name=names[1], at=[center.x, yNeck, center.z], y=[0, 1, 0],
        z=[0, 0, -1], radius=rNeck, length=max(0.045, size.y * 0.20), handPose="handle_grip"))]))

def buildOppositeEdges(ctx, opts=undefined):
    """Flat slab, book, box, loaf, or benchtop object held by two opposite long edges so fingers reach the CoM."""
    names, axis, baseLift = fields(opts, names=["rightEdge", "leftEdge"], axis="auto", baseLift=None)
    prop, box, center, size = ctx.prop, ctx.box, ctx.center, ctx.size
    # Grip across the SHORTER horizontal width (holding the two LONG edges) when width is graspable (>= 5.5 cm),
    # so four fingers extend past the center of gravity instead of dangling on a narrow short end.
    useZ = axis == "z" or axis == "auto" and size.x > size.z * 1.12 and size.z >= 0.055 and size.z <= 0.36
    halfSpan = (size.z if useZ else size.x) * 0.5
    alongLen = max(0.04, min(0.28, size.x if useZ else size.z))
    # For taller boxes/appliances, grip the lower-mid base rim so fingers cradle comfortably underneath.
    effH = baseLift if not nil(baseLift) else min(size.y, 0.058)
    gripY = box.min.y + effH * 0.5
    rad = max(0.002, min(0.026, effH * 0.5))
    p1 = [center.x, gripY, center.z + halfSpan] if useZ else [center.x + halfSpan, gripY, center.z]
    p2 = [center.x, gripY, center.z - halfSpan] if useZ else [center.x - halfSpan, gripY, center.z]
    y1 = [1, 0, 0] if useZ else [0, 0, 1]
    z1 = [0, 0, 1] if useZ else [1, 0, 0]
    y2 = [-1, 0, 0] if useZ else [0, 0, -1]
    z2 = [0, 0, -1] if useZ else [-1, 0, 0]
    return Obj(pattern="opposite_edges", twoHanded=False, grips=freeze_data([makeGripFrame(prop, Obj(name=names[0],
        at=p1, y=y1, z=z1, radius=rad, length=alongLen, handPose="book_hold")), makeGripFrame(prop, Obj(name=names[1],
        at=p2, y=y2, z=z2, radius=rad, length=alongLen, handPose="book_hold"))]))

def buildRingBlade(ctx):
    """Scissors or shear-like flat tool: ring end vs closed blade spine end."""
    prop, box, center, size = ctx.prop, ctx.box, ctx.center, ctx.size
    alongZ = size.z >= size.x
    half = 0.5 * (size.z if alongZ else size.x)
    rad = max(0.002, min(0.012, size.y * 0.5))
    len_ = max(0.025, size.x if alongZ else size.z)
    pRing = [center.x, center.y, box.min.z + half * 0.12] if alongZ else [box.min.x + half * 0.12, center.y, center.z]
    pBlade = [center.x, center.y, box.max.z - half * 0.12] if alongZ else [box.max.x - half * 0.12, center.y, center.z]
    return Obj(pattern="ring_blade", twoHanded=False, grips=freeze_data([makeGripFrame(prop, Obj(name="ring", at=pRing,
        y=[-1, 0, 0] if alongZ else [0, 0, -1], z=[0, 0, -1] if alongZ else [-1, 0, 0], radius=rad, length=len_,
        handPose="book_hold")), makeGripFrame(prop, Obj(name="blade", at=pBlade, y=[1, 0, 0] if alongZ else [0, 0, 1],
        z=[0, 0, 1] if alongZ else [1, 0, 0], radius=rad, length=len_, handPose="book_hold"))]))

def buildRodShaft(ctx, opts=undefined):
    """Slender elongated rod (pen, cigar, drumstick, comb, remote, tuning fork) along its long axis."""
    opts = default(opts, Obj())
    names = opts.names
    if names is undefined:
        names = ["handle", "shaft"]
    prop, box, center, size = ctx.prop, ctx.box, ctx.center, ctx.size
    # Determine dominant axis (0: X, 1: Y, 2: Z).
    dom = 1 if size.y >= size.x and size.y >= size.z else 2 if size.z >= size.x else 0
    len_ = size.x if dom == 0 else size.y if dom == 1 else size.z
    thickness = max(0.003, min(size.y, size.z) if dom == 0 else min(size.x, size.z) if dom == 1 else min(size.x,
        size.y))
    rad = min(0.024, max(0.003, thickness * 0.5))
    if dom == 1:
        # Vertical rod: two separated cylindrical holds along +Y.
        y0 = box.min.y + len_ * 0.28
        y1 = box.min.y + len_ * 0.72
        return Obj(pattern="rod_shaft", twoHanded=False, grips=freeze_data([makeGripFrame(prop, Obj(name=names[0],
            at=[center.x, y0, center.z], y=[0, 1, 0], z=[0, 0, 1], radius=rad, length=len_ * 0.30,
            handPose="handle_grip")), makeGripFrame(prop, Obj(name=names[1], at=[center.x, y1, center.z], y=[0, 1, 0],
            z=[0, 0, -1], radius=rad, length=len_ * 0.30, handPose="handle_grip"))]))
    # Horizontal rod (along X or Z): two separated shaft holds along the rod's axis.
    alongZ = dom == 2
    minA = box.min.z if alongZ else box.min.x
    a0 = minA + len_ * 0.28
    a1 = minA + len_ * 0.72
    p0 = [center.x, center.y, a0] if alongZ else [a0, center.y, center.z]
    p1 = [center.x, center.y, a1] if alongZ else [a1, center.y, center.z]
    shaftAxis = [0, 0, 1] if alongZ else [1, 0, 0]
    return Obj(pattern="rod_shaft", twoHanded=False, grips=freeze_data([makeGripFrame(prop, Obj(name=names[0], at=p0,
        y=shaftAxis, z=[0, 1, 0], radius=rad, length=max(0.03, len_ * 0.24), handPose="handle_grip")),
        makeGripFrame(prop, Obj(name=names[1], at=p1, y=shaftAxis, z=[0, -1, 0], radius=rad, length=max(0.03,
        len_ * 0.24), handPose="handle_grip"))]))

def buildHangPalm(ctx, opts=undefined):
    """Tiny pocket item / keys / watch / match / lighter: pinched at top/bow and lowered into an open palm."""
    opts = default(opts, Obj())
    names = opts.names
    if names is undefined:
        names = ["hang", "palm"]
    prop, box, center, size = ctx.prop, ctx.box, ctx.center, ctx.size
    # Choose the longest axis `e` and thinnest axis `n` so the item hangs lengthwise and lies flat in the palm.
    axes = sort([Obj(idx=0, len=size.x, vec=[1, 0, 0]), Obj(idx=1, len=size.y, vec=[0, 1, 0]), Obj(idx=2, len=size.z,
        vec=[0, 0, 1])], lambda a, b: b.len - a.len)
    eAxis = axes[0]  # longest
    aAxis = axes[1]  # middle width
    nAxis = axes[2]  # thinnest
    e = eAxis.vec
    a = aAxis.vec
    # Ensure right-handed frame with z = e, y = a.
    nCheck = cross(a, e)
    if math.hypot(*nCheck) < 0.5:
        a = nAxis.vec
    halfE = eAxis.len * 0.5
    halfN = max(0.0012, nAxis.len * 0.5)
    pTop = [center.x + e[0] * halfE, center.y + e[1] * halfE, center.z + e[2] * halfE]
    pBot = [center.x - e[0] * halfE, center.y - e[1] * halfE, center.z - e[2] * halfE]
    return Obj(pattern="hang_palm", twoHanded=False, grips=freeze_data([makeGripFrame(prop, Obj(name=names[0], at=pTop,
        y=a, z=e, radius=halfN, length=max(0.012, aAxis.len), handPose="pinch")), makeGripFrame(prop, Obj(name=names[1],
        at=pBot, y=[-a[0], -a[1], -a[2]], z=[-e[0], -e[1], -e[2]], radius=halfN, length=max(0.012, aAxis.len),
        handPose="pinch"))]))

# Ordered table of universal pass-point rules. First matching rule supplies the two-grip descriptor.
# Each rule declares `{ id, pattern, match(ctx), build(ctx) }`.
PASS_POINT_RULES = freeze_data([
# ── Explicit refusals (intangible / fixed / non-solid) ────────────────────
freeze_data(Obj(id="refuse_intangible", pattern="unpassable", match=lambda c, *_: not c.hasMesh or c.box.isEmpty()
    or c.maxDim < 0.004 or Regex("VaporPlume|SmokePlume|SmokeCloud|Flame|DustMote|Sunbeam",
    "i").test(c.name) or c.minDim < 0.0002 and js_length(c.existingGrips) == 0, build=lambda c=undefined,
    *_: Obj(passable=False, pattern="unpassable", twoHanded=False,
    reason=f"{text(c.name if truthy(c.name) else "prop")} is not a solid graspable object"))), freeze_data(Obj(id="refuse_mounted",
    pattern="unpassable", match=lambda c, *_: c.mounted, build=lambda c=undefined, *_: Obj(passable=False,
    pattern="unpassable", twoHanded=False,
    reason=f"{text(c.name if truthy(c.name) else "prop")} is wall-mounted and cannot be handed over"))), 
# ── Tea, coffee cup with saucer, and fragile open-top cups ────────────────
freeze_data(Obj(id="coffee_cup_and_saucer", pattern="handle_base", match=lambda c,
    *_: bool(c.info.cupId) or Regex("CoffeeSaucer|CoffeeCup|TeaCupAndSaucer", "i").test(c.name),
    build=lambda c=undefined, *_: buildDishRim(c, Obj(twoHanded=True, names=["saucer", "rim"],
    rimFraction=0.90)))), freeze_data(Obj(id="tea_saucer", pattern="handle_base", match=lambda c,
    *_: c.kind == "saucer", build=lambda c=undefined, *_: buildDishRim(c, Obj(twoHanded=True, names=["saucer", "rim"],
    rimFraction=0.88)))), freeze_data(Obj(id="tea_glass", pattern="rim_base", match=lambda c,
    *_: c.kind == "tea_glass" or bool(c.info.tea), build=lambda c=undefined, *_: buildRimBase(c, Obj(twoHanded=True,
    lowFrac=0.34, highFrac=0.82, names=["body", "rim"], poseLow="cup_cradle", poseHigh="cup_cradle")))), 
# ── Scissors & shears (ring and closed blade) ─────────────────────────────
freeze_data(Obj(id="scissors_ring_blade", pattern="ring_blade", match=lambda c, *_: c.kind == "hair_scissors"
    or Regex("Scissor|Shear", "i").test(c.name), build=lambda c=undefined, *_: buildRingBlade(c))), 
# ── Tiny pocket items, keys, pocket watch (hang into open palm) ───────────
freeze_data(Obj(id="pocket_hang_palm", pattern="hang_palm", match=lambda c, *_: not c.spillable and c.maxDim <= 0.13
    and (Regex("Key|PocketWatch|Match|FlintLighter|CigarCutter|CigaretteCase|InscribedClay|PipeTamper",
    "i").test(c.name) or c.kind == "match" or c.kind == "lighter" or c.kind == "cutter" or c.kind == "cigarette"
    or c.maxDim <= 0.12 and c.minDim <= 0.036 and not Regex("Ashtray|Dish|Bowl|Plate", "i").test(c.name)),
    build=lambda c=undefined, *_: buildHangPalm(c, Obj(names=["hang", "palm"])))), 
# ── Lanterns & candle holders (upright body / neck) ───────────────────────
freeze_data(Obj(id="ember_lantern", pattern="handle_base", match=lambda c, *_: Regex("EmberLantern|Lantern",
    "i").test(c.name), build=lambda c=undefined, *_: buildNeckBody(c, Obj(lowFrac=0.28, highFrac=0.72, names=["body",
    "handle"])))), freeze_data(Obj(id="tallow_candle_dish", pattern="handle_base", match=lambda c,
    *_: Regex("TallowCandle", "i").test(c.name), build=lambda c=undefined, *_: buildRimBase(c, Obj(twoHanded=False,
    lowFrac=0.25, highFrac=0.65, names=["base", "stem"])))), 
# ── Bottles, candle holders, table lamps (neck and body) ──────────────────
freeze_data(Obj(id="bottle_neck_body", pattern="neck_body", match=lambda c, *_: Regex("Bottle",
    "i").test(c.name) or c.horizRound and c.size.y >= 0.14 and c.size.y > c.horizMax * 1.6 and c.horizMax <= 0.14,
    build=lambda c=undefined, *_: buildNeckBody(c, Obj(lowFrac=0.34, highFrac=0.87, names=["body",
    "neck"])))), freeze_data(Obj(id="shaded_lamp_stem", pattern="neck_body", match=lambda c,
    *_: Regex("ShadedTableLamp|CandleHolder", "i").test(c.name), build=lambda c=undefined, *_: buildNeckBody(c,
    Obj(lowFrac=0.25, highFrac=0.62, names=["base", "stem"])))), 
# ── Bare glasses, tumblers, inkwells (rim and base) ───────────────────────
freeze_data(Obj(id="bare_glass_rim_base", pattern="rim_base", match=lambda c, *_: Regex("Tumbler|Inkwell|Glass|Mug|Cup",
    "i").test(c.name) or bool(get(c.anchors, "vessel")) and c.horizRound and c.size.y >= 0.04 and c.size.y <= 0.18,
    build=lambda c=undefined, *_: buildRimBase(c, Obj(twoHanded=False, lowFrac=0.30, highFrac=0.76, names=["body",
    "rim"])))), 
# ── Shallow dishes, bowls, ashtrays (rim edges) ───────────────────────────
freeze_data(Obj(id="shallow_dish_rim", pattern="rim_base", match=lambda c,
    *_: Regex("Ashtray|SnackDish|Dish|Plate|Bowl|Saucer|Tray", "i").test(c.name) or c.horizRound and c.horizMax >= 0.08
    and c.horizMax <= 0.22 and c.size.y <= c.horizMax * 0.45
    and not Regex("Newspaper|Footwear|Book|Tablet|Box|Laptop|Register|Typewriter|Phone", "i").test(c.name),
    build=lambda c=undefined, *_: buildDishRim(c, Obj(twoHanded=False, names=["rimRight", "rimLeft"],
    rimFraction=0.88)))), 
# ── Slender rods (pens, cigars, drumsticks, combs, remotes, tuning forks) ─
freeze_data(Obj(id="slender_rod_shaft", pattern="rod_shaft", match=lambda c,
    *_: Regex("Pen|WritingInstrument|Cigar(?!Box|Cutter)|Drumstick|Comb|RemoteControl|TuningFork",
    "i").test(c.name) or c.maxDim >= 0.12 and c.midDim <= 0.055 and c.maxDim / max(0.004, c.midDim) >= 2.6,
    build=lambda c=undefined, *_: buildRodShaft(c, Obj(names=["handle", "shaft"])))), 
# ── Bread loaves & soft foods (two opposite sides, comfortable low grip) ──
freeze_data(Obj(id="bread_loaf_edges", pattern="opposite_edges", match=lambda c, *_: Regex("Bread|Loaf|Baguette|Roll",
    "i").test(c.name) or c.kind == "bread", build=lambda c=undefined, *_: buildOppositeEdges(c, Obj(names=["rightEnd",
    "leftEnd"], axis="auto", baseLift=min(c.size.y, 0.055))))), 
# ── Books, tablets, boxes, laptops, footwear, balls, benchtop equipment ───
freeze_data(Obj(id="flat_or_box_opposite_edges", pattern="opposite_edges", match=lambda c, *_: c.maxDim <= 0.48,
    build=lambda c=undefined, *_: buildOppositeEdges(c, Obj(names=["foreEdge", "spineEdge"] if Regex("Book",
    "i").test(c.name) else ["rightSide", "leftSide"], axis="auto", baseLift=min(0.056,
    c.size.y * 0.35) if c.size.y > 0.10 else min(c.size.y, 0.056)))))])

def passPointsOf(prop, opts=undefined):
    """Resolves a natural giver + receiver grip pair for `prop`.

    When `prop` already declares >= 2 distinct grip anchors in `anchorsOf(prop).grips` and `force`
    is false, returns those existing grips while still reporting `twoHanded` and `spillable` hints.
    Otherwise evaluates `PASS_POINT_RULES` in order to synthesize two physically grounded grip
    frames without modifying `prop`.
    """
    opts = default(opts, Obj())
    force = opts.force
    if force is undefined:
        force = False
    if not get(prop, "isObject3D"):
        return freeze_data(Obj(passable=False, pattern="unpassable", twoHanded=False, spillable=False,
            grips=freeze_data([]), reason="prop must be a Three.js Object3D"))
    ctx = inspectProp(prop)
    teaOrCupSaucer = bool(ctx.info.cupId or ctx.info.tea or ctx.kind == "tea_glass" or ctx.kind == "saucer"
        or Regex("CoffeeSaucer|TeaCupAndSaucer", "i").test(ctx.name))

    if not force and js_length(ctx.existingGrips) >= 2:
        # Verify the existing grips are not coincident on the same side.
        list_ = [*ctx.existingGrips]
        # For multi-grip books, handhelds, or vessels, prefer an opposite-edge or body+neck pair for indices 0/1 when present.
        spineIdx = next((i_ for i_, g in enumerate(list_) if g.name == "spine" and g.handPose == "book_hold"), -1)
        foreIdx = next((i_ for i_, g in enumerate(list_) if g.name == "foreEdge" and g.handPose == "book_hold"), -1)
        leftIdx = next((i_ for i_, g in enumerate(list_) if g.name == "left" and g.handPose == "book_hold"), -1)
        rightIdx = next((i_ for i_, g in enumerate(list_) if g.name == "right" and g.handPose == "book_hold"), -1)
        neckIdx = next((i_ for i_, g in enumerate(list_) if g.name == "neck"), -1)
        if spineIdx >= 0 and foreIdx >= 0:
            a = list_[spineIdx]
            b = list_[foreIdx]
            splice(list_, 0, len(list_), a, b, *[x for x in list_ if x != a and x != b])
        elif leftIdx >= 0 and rightIdx >= 0 and (leftIdx > 1 or rightIdx > 1):
            a_2 = list_[leftIdx]
            b_2 = list_[rightIdx]
            splice(list_, 0, len(list_), a_2, b_2, *[x for x in list_ if x != a_2 and x != b_2])
        elif neckIdx >= 2:
            n = list_[neckIdx]
            splice(list_, neckIdx, 1)
            splice(list_, 1, 0, n)
        def posOf(g):
            p = V(*g.origin)
            o = g.node
            while o and o != prop:
                p.applyQuaternion(o.quaternion).add(o.position)
                o = o.parent
            return p
        def isDistinct(a, b):
            return not (posOf(a).distanceTo(posOf(b)) < 0.015 and V(*a.z).dot(V(*b.z)) > 0.5)
        pairFound = isDistinct(list_[0], list_[1])
        if not pairFound:
            i = 2
            while i < len(list_):
                if isDistinct(list_[0], list_[i]):
                    d = list_[i]
                    splice(list_, i, 1)
                    splice(list_, 1, 0, d)
                    pairFound = True
                    break
                i += 1
        if pairFound:
            return freeze_data(Obj(passable=True, pattern="declared", twoHanded=teaOrCupSaucer, spillable=ctx.spillable,
                grips=freeze_data(list_), reason=None))

    for rule in PASS_POINT_RULES:
        if not match(rule, ctx):
            continue
        res = rule.build(ctx)
        if res.passable is False:
            return freeze_data(Obj(passable=False, pattern=res.pattern or "unpassable", twoHanded=False,
                spillable=ctx.spillable, grips=freeze_data([]), reason=res.reason
                or f"{text(ctx.name if truthy(ctx.name) else "prop")} cannot be handed over"))
        return freeze_data(Obj(passable=True, pattern=res.pattern, twoHanded=bool(res.twoHanded or teaOrCupSaucer),
            spillable=ctx.spillable, grips=res.grips, reason=None))

    return freeze_data(Obj(passable=False, pattern="unpassable", twoHanded=False, spillable=ctx.spillable,
        grips=freeze_data([]),
        reason=f"{text(ctx.name if truthy(ctx.name) else "prop")} exceeds handheld size ({fixed(ctx.maxDim * 100, 0)} cm) and declares fewer than two grips"))

def isPassableProp(prop, opts=undefined):
    """True when `prop` has or resolves a valid two-grip handover pair."""
    if opts is undefined:
        opts = Obj()
    return passPointsOf(prop, opts).passable

def attachPassPoints(prop, opts=undefined):
    """Convenience helper that attaches the resolved pass-point grips to `prop` via `tagAnchors`.
    Throws a `RangeError` with the refusal reason if `prop` is unpassable.
    """
    if opts is undefined:
        opts = Obj()
    info = passPointsOf(prop, opts)
    if not info.passable:
        raise RangeError(f"attachPassPoints: {text(info.reason)}")
    if info.pattern != "declared":
        existing = default(get(anchorsOf(prop), "grips"), [])
        existingNames = Set([v for v in [g.name for g in existing] if truthy(v)])
        toAdd = [Obj(node=g.node, at=[*g.origin], y=[*g.y], z=[*g.z], radius=g.radius, length=js_length(g),
            hands=g.hands, role=g.role, handPose=g.handPose, name=g.name) for g in [g for g in info.grips
            if not existingNames.has(g.name)]]
        if len(toAdd):
            tagAnchors(prop, Obj(grips=toAdd))
    return info

