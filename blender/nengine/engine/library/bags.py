# SPDX-License-Identifier: MIT
# Translated from src/library/bags.js. Do not edit.
"""NEngine Everyday Bags & Carryable Loads Catalog (1:1 Metres)

Five sculpted, watertight 2-manifold, era-tagged, physically plausible carryable props:
  - `createShoppingBag`: gusseted kraft/canvas shopping bag with reinforced top cuff,
    brass grommets, interior parcel fill, and converged twin cord handles
  - `createSuitcase`: stitched vintage leather suitcase with corner guards, wrap belts,
    brass flip clasps, stud feet, luggage tag, and ergonomic top carry handle
  - `createBackpack`: contoured dome-top daypack with front organizer pocket, side slip
    pockets, quilted back panel, haul loop, and adaptable twin shoulder straps
  - `createUmbrella`: ribbed chestnut J-crook umbrella with sliding runner, 8 radial ribs,
    stretchers, brass ferrule, and continuous closed-manifold open/close canopy (`setOpen(u)`)
  - `createCardboardBox` / `createCarryBox`: corrugated kraft archival/shipping carton with
    top meeting flaps, kraft packing tape, shipping label, and framed side handholds

Every prop rests on local `y = 0`, exposes `userData.massKg` matching its measured physical
body, tags `tagAnchors` (`grips`, `rest`, and `suspension`/`ferrule` where applicable) plus
scene anchor nodes (`grip`, `gripL`, `gripR`, `straps`, `rest`, `top`), and passes
`auditManifolds` (0 defects) and `auditPhysicalPlausibility` (0 violations).
"""
import math
from ..js import (Float32Array, Obj, RangeError, at, default, div, entries, fields, freeze_data, from_entries, get,
    irange, is_finite, is_number, length as js_length, merge, nil, number, power, rem, sign, take, text, truthy,
    undefined, whole)
from ..core import three as T
from ..core.math import clamp, lerp, pi as PI, tau as TAU
from ..validation.spatial_tags import tagProp
from .common import (expose, gripAnchor, markDynamic, seat, uid)
from .bodies import bodySpec, measureBody
from .anchors import tagAnchors
from .physical import SUSPENSION_DAMPING, compoundPendulum, defineVariants, frictionBetween
from .sweep import sweepTube

UP = freeze_data([0, 1, 0])
DOWN = freeze_data([0, -1, 0])
FWD = freeze_data([0, 0, 1])
RIGHT_X = freeze_data([1, 0, 0])
LEFT_X = freeze_data([-1, 0, 0])

BAG_SOURCES = freeze_data(Obj(DEUBENER1912="Deubener, W. (1912), Reinforced cord-handle paper shopping bag patent dimensions",
    LUGGAGE_SPEC="Standard mid-20th-century 20-inch framed leather suitcase dimensions and loaded weights",
    DAYPACK_SPEC="Standard 20-24 L contoured canvas daypack specifications (height 43-46 cm, loaded 3-6 kg)",
    FOX1852="Fox, S. (1852), Paragon U-section steel rib umbrella frame and crook-handle standard",
    FEFCO0201="FEFCO 0201 regular slotted corrugated shipping carton (400 x 300 x 280 mm)"))

# ── Variant Rows (Validated Against FAMILY_BANDS) ───────────────────────────
BAG_VARIANTS = defineVariants([Obj(id="vessel.shopping_bag", family="vessel",
    label="Gusseted kraft and canvas shopping bag with twin cord handles", factory="createShoppingBag", eraStart=1912,
    eraEnd=None, culture=["american", "european", "international"], style="everyday", status="original",
    dims=Obj(w=0.32, d=0.145, h=0.445, basis="spec", src="DEUBENER1912", range=Obj(w=[0.22, 0.46], d=[0.09, 0.22],
    h=[0.30, 0.58])), mass=Obj(value=1.8, lo=0.35, hi=5.5, basis="est", src="DEUBENER1912"), materials=["cardboard",
    "paper", "cotton", "brass"], src=["DEUBENER1912"], anchors=["grips", "rest", "suspension"],
    body=Obj(fallback="paper", mesh=Obj(body=Obj(material="cardboard", fill=0.18), fill=Obj(material="paper",
    fill=0.18), cuff=Obj(material="cardboard", fill=0.6), handle=Obj(material="cotton", fill=0.85),
    grommet=Obj(material="brass", fill=1.0)))), Obj(id="storage.leather_suitcase", family="storage",
    label="Stitched framed leather suitcase with brass clasps and top handle", factory="createSuitcase", eraStart=1890,
    eraEnd=None, culture=["british", "european", "american"], style="travel", status="original", dims=Obj(w=0.50,
    d=0.19, h=0.435, basis="spec", src="LUGGAGE_SPEC", range=Obj(w=[0.42, 0.68], d=[0.14, 0.28], h=[0.40, 0.58])),
    mass=Obj(value=8.5, lo=6.0, hi=22.0, basis="est", src="LUGGAGE_SPEC"), materials=["leather", "brass", "rubber",
    "linen"], src=["LUGGAGE_SPEC"], anchors=["grips", "rest", "suspension"], body=Obj(fallback="leather",
    mesh=Obj(shell=Obj(material="leather", fill=0.24), welt=Obj(material="leather", fill=0.8),
    corner=Obj(material="leather", fill=0.9), belt=Obj(material="leather", fill=0.85), handle=Obj(material="leather",
    fill=0.9), clasp=Obj(material="brass", fill=1.0), buckle=Obj(material="brass", fill=1.0),
    dring=Obj(material="brass", fill=1.0), rivet=Obj(material="brass", fill=1.0), foot=Obj(material="rubber", fill=1.0),
    tag=Obj(material="leather", fill=0.8)))), Obj(id="vessel.day_backpack", family="vessel",
    label="Contoured canvas daypack with front organizer pocket and twin shoulder straps", factory="createBackpack",
    eraStart=1967, eraEnd=None, culture=["american", "european", "international"], style="everyday", status="original",
    dims=Obj(w=0.31, d=0.185, h=0.445, basis="spec", src="DAYPACK_SPEC", range=Obj(w=[0.24, 0.42], d=[0.13, 0.28],
    h=[0.36, 0.56])), mass=Obj(value=4.2, lo=0.8, hi=12.0, basis="est", src="DAYPACK_SPEC"), materials=["cotton",
    "leather", "brass", "felt"], src=["DAYPACK_SPEC"], anchors=["grips", "rest"], body=Obj(fallback="cotton",
    mesh=Obj(body=Obj(material="cotton", fill=0.18), pocket=Obj(material="cotton", fill=0.22),
    sidePocket=Obj(material="cotton", fill=0.25), backPad=Obj(material="felt", fill=1.0), strap=Obj(material="cotton",
    fill=0.7), haul=Obj(material="leather", fill=0.9), zipper=Obj(material="brass", fill=1.0),
    buckle=Obj(material="brass", fill=1.0), trim=Obj(material="leather", fill=0.85)))), Obj(id="stick.umbrella",
    family="stick", form="cane", label="Ribbed wooden-handle umbrella with 8-gore canopy and brass ferrule",
    factory="createUmbrella", eraStart=1852, eraEnd=None, culture=["british", "european", "international"],
    style="classic", status="original", dims=Obj(w=0.105, d=0.048, h=0.88, basis="spec", src="FOX1852",
    range=Obj(w=[0.04, 0.18], d=[0.025, 0.10], h=[0.74, 1.02])), mass=Obj(value=0.48, lo=0.28, hi=0.85, basis="est",
    src="FOX1852"), materials=["walnut", "steel", "brass", "nylon"], src=["FOX1852"], anchors=["grips", "ferrule",
    "rest", "suspension"], body=Obj(fallback="nylon", mesh=Obj(handle=Obj(material="walnut", fill=1.0),
    shaft=Obj(material="steel", fill=0.35), collar=Obj(material="brass", fill=1.0), ferrule=Obj(material="brass",
    fill=1.0), runner=Obj(material="brass", fill=1.0), rib=Obj(material="steel", fill=0.8),
    stretcher=Obj(material="steel", fill=0.8), canopy=Obj(material="nylon", fill=0.55), wrap=Obj(material="nylon",
    fill=0.8)))), Obj(id="vessel.carry_box", family="vessel",
    label="Taped corrugated kraft archival and shipping box with side handholds", factory="createCardboardBox",
    eraStart=1890, eraEnd=None, culture=["american", "european", "international"], style="utility", status="original",
    dims=Obj(w=0.40, d=0.30, h=0.28, basis="spec", src="FEFCO0201", range=Obj(w=[0.24, 0.62], d=[0.20, 0.48], h=[0.16,
    0.46])), mass=Obj(value=5.2, lo=0.6, hi=18.0, basis="est", src="FEFCO0201"), materials=["cardboard", "paper"],
    src=["FEFCO0201"], anchors=["grips", "rest"], body=Obj(fallback="cardboard", mesh=Obj(body=Obj(material="cardboard",
    fill=0.22), flap=Obj(material="cardboard", fill=0.8), tape=Obj(material="paper", fill=0.9),
    label=Obj(material="paper", fill=0.9), handhold=Obj(material="cardboard", fill=0.8), guard=Obj(material="cardboard",
    fill=0.8))))], Obj(sources=BAG_SOURCES))

# ── Watertight Loft & Calibration Helpers ───────────────────────────────────
def buildClosedLoft(K, parent, material, rings, name):
    """Builds a closed, outward-wound 2-manifold lofted solid from ordered horizontal rings.
    Each ring is an array of `[x, y, z]` points in consistent counter-clockwise order from +Y.
    """
    n = js_length(rings[0])
    rCount = len(rings)
    pos = []
    idx = []
    for r in range(rCount):
        for i in irange(n):
            p = rings[r][i]
            pos.extend([p[0], p[1], p[2]])
    r = 0
    while r + 1 < rCount:
        baseA = r * n
        baseB = (r + 1) * n
        for i in irange(n):
            j = rem(i + 1, n)
            idx.extend([baseA + i, baseA + j, baseB + j, baseA + i, baseB + j, baseB + i])
        r += 1
    def addCap(ringIdx, reverse):
        centerIdx = whole(len(pos) / 3)
        cx = 0
        cy = 0
        cz = 0
        ring = rings[ringIdx]
        for i in irange(n):
            cx += ring[i][0]
            cy += ring[i][1]
            cz += ring[i][2]
        pos.extend([div(cx, n), div(cy, n), div(cz, n)])
        base = ringIdx * n
        for i in irange(n):
            j = rem(i + 1, n)
            if reverse:
                idx.extend([centerIdx, base + j, base + i])
            else:
                idx.extend([centerIdx, base + i, base + j])
    addCap(0, True)
    addCap(rCount - 1, False)
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(pos, 3))
    geo.setIndex(idx)
    K.ensureOutward(geo)
    flat = geo.toNonIndexed()
    flat.computeVertexNormals()
    K.applyBoxProjectedUVs(flat, 0.25)
    mesh = K.solid(K.mesh(parent, flat, material))
    mesh.name = name
    return mesh

def calibratedBodySpec(group, variant, primaryMesh, targetMassKg=undefined):
    """Calibrates a prop's measured body to match `targetMassKg` (when provided) by scaling the
    density rule of `primaryMesh`, keeping `tagProp.mass === physics.mass === userData.massKg`.
    """
    if targetMassKg is undefined:
        targetMassKg = None
    if nil(targetMassKg):
        return bodySpec(group, variant)
    if not (is_number(targetMassKg) and is_finite(targetMassKg) and number(targetMassKg) > 0):
        raise RangeError(f"bags: massKg must be a finite positive number (got {text(targetMassKg)})")
    baseBody = measureBody(group, variant.body)
    meshRules = merge(get(variant.body, "mesh") or Obj())
    ratio = targetMassKg / max(1e-6, baseBody.mass)
    # Scale all mesh fills proportionally (using density override) so CoM stays unchanged.
    def fn(item):
        k, r = take(item, 2)
        return [k, merge(r)]
    scaledRules = merge(variant.body if truthy(variant.body) else Obj(), mesh=from_entries([fn(v)
        for v in entries(meshRules)]))
    # Measure only the primary part vs rest so adjusting primary density hits exact target mass.
    primaryRule = at(meshRules, primaryMesh)
    if primaryRule and not nil(primaryRule.fill):
        clampedFill = clamp(primaryRule.fill * ratio, 0.01, 1.0)
        scaledRules.mesh[primaryMesh] = merge(primaryRule, fill=clampedFill)
        probe = measureBody(group, scaledRules)
        if div(abs(probe.mass - targetMassKg), targetMassKg) > 0.015:
            # If fill hit 1.0 or rest mass dominated, compute exact uniform density scale across parts.
            baseMass = baseBody.mass
            scaleAll = div(targetMassKg, baseMass)
            scaled_2 = merge(baseBody, mass=targetMassKg, inertia=[v * scaleAll for v in baseBody.inertia])
            return Obj(mass=scaled_2.mass, body=scaled_2, variant=variant)
        return Obj(mass=probe.mass, body=probe, variant=variant)
    scaled = merge(baseBody, mass=targetMassKg, inertia=[v * ratio for v in baseBody.inertia])
    return Obj(mass=scaled.mass, body=scaled, variant=variant)

def makeSolidMat(K, color, roughness, metalness=0.02, name=None):
    m = K.mat(color, roughness, metalness)
    if name:
        m.name = name
    return m

# ── 1. Gusseted Shopping Bag ────────────────────────────────────────────────
def createShoppingBag(K=undefined, parent=undefined, opts=undefined, *_):
    """Gusseted paper or canvas shopping bag with reinforced turnover cuff, brass grommets,
    interior parcel fill, and converged twin cord handles.

    Local frame: stands on `y = 0`, wide face along X (`width`), thickness along Z (`depth`).
    Top handle grip bar runs along X at `y = bodyH + handleRise` so closed fingers wrap cleanly
    with >= 75 mm clearance above the bag rim.
    """
    if opts is undefined:
        opts = Obj()
    width, depth, height, handleRise, style, massKg = fields(opts, width=0.32, depth=0.145, height=0.34,
        handleRise=0.095, style="kraft", massKg=1.8)
    if not (width >= 0.22 and width <= 0.46) or not (depth >= 0.09 and depth <= 0.22) or not (height >= 0.20
            and height <= 0.48):
        raise RangeError("createShoppingBag: width, depth, or height outside plausible range")
    g = markDynamic(seat(K.anchor(parent, uid("ShoppingBag", opts.name)), opts))
    name = g.name

    palettes = Obj(kraft=Obj(body="#B68F62", cuff="#A47D52", cord="#4E3B2B", fill="#D9CEB8"),
        boutique=Obj(body="#2F4641", cuff="#243733", cord="#C7A973", fill="#E4DCCB"), canvas=Obj(body="#C7BEA9",
        cuff="#B3A78E", cord="#6C543E", fill="#9A8569"))
    pal = at(palettes, style) or palettes.kraft
    bodyMat = makeSolidMat(K, pal.body if nil(opts.color) else opts.color, 0.88, 0.0,
        "cardboard") if nil(opts.bodyMat) else opts.bodyMat
    cuffMat = makeSolidMat(K, pal.cuff, 0.86, 0.0, "cardboard") if nil(opts.cuffMat) else opts.cuffMat
    cordMat = makeSolidMat(K, pal.cord, 0.84, 0.0, "cotton") if nil(opts.cordMat) else opts.cordMat
    fillMat = makeSolidMat(K, pal.fill, 0.92, 0.0, "paper") if nil(opts.fillMat) else opts.fillMat
    brass = K.m.brass

    # Sculpted gusseted bag shell: subtle outward lower fullness & authentic inward V-gusset on ±X.
    hw = width * 0.5
    hd = depth * 0.5
    def ringAt(u, *_):
        y = u * height
        belly = 1 + 0.06 * math.sin(PI * clamp(u, 0, 1)) * (1 - 0.3 * u)
        taperX = lerp(0.95, 1.0, u)
        taperZ = lerp(0.96, 0.88, u) * belly
        gussetIn = (0.012 + 0.010 * u) * (1 if u > 0.04 else u / 0.04)
        x = hw * taperX
        z = hd * taperZ
        c = 0.008
        # 12-point CCW horizontal ring (from +Y): front face (+Z), right gusset (+X), back (-Z), left (-X).
        return [[-x + c, y, z], [0, y, z * 1.02], [x - c, y, z], [x, y, z - c], [x - gussetIn, y, 0], [x, y, -z + c],
            [x - c, y, -z], [0, y, -z * 1.02], [-x + c, y, -z], [-x, y, -z + c], [-x + gussetIn, y, 0], [-x, y, z - c]]
    stations = [ringAt(v) for v in [0, 0.06, 0.25, 0.55, 0.84, 0.96, 1.0]]
    buildClosedLoft(K, g, bodyMat, stations, f"{text(name)}.body")

    # Folded top turnover cuff bands (front & back) and recessed interior tissue/parcel fill.
    cuffH = 0.032
    topZ = hd * 0.88
    for sz in [-1, 1]:
        K.box(g, cuffMat, 0, height - cuffH * 0.5, sz * (topZ + 0.002), width * 0.97, cuffH,
            0.004).name = f"{text(name)}.cuff"
    # Subtle interior parcel fill cresting just below the rim so overhead shots look packed.
    K.roundedBox(g, fillMat, 0, height - 0.045, 0, width * 0.82, 0.075, depth * 0.64,
        Obj(radius=0.012)).name = f"{text(name)}.fill"

    # 4 brass eyelet grommets on the front/back top cuff where the twin handles anchor.
    gromX = min(hw - 0.045, 0.078)
    gromY = height - 0.017
    for sx in [-1, 1]:
        for sz in [-1, 1]:
            grom = K.ring(g, brass, sx * gromX, gromY, sz * (topZ + 0.0045), 0.0065, 0.0018, 16, 8)
            grom.rotation.x = 0
            grom.name = f"{text(name)}.grommet"

    # Twin cord handles converging into a unified straight grip bar at y = gripY (clean finger wrap).
    gripY = height + handleRise
    handleR = 0.0095
    cordR = 0.0052
    gripHalfSpan = 0.062  # 12.4 cm clear central span for 1.56-1.88 m articulated hands

    # Central gathered cord/ribbon grip bar along X.
    sweepTube(K, g, cordMat, Obj(points=[[-gripHalfSpan, gripY, 0], [0, gripY, 0], [gripHalfSpan, gripY, 0]],
        radii=handleR, caps=[0.8, 0.8], sides=18, segments=12)).name = f"{text(name)}.handle"

    # Front and back twin cord legs curving from the grommets up to the converged grip ends.
    for sz in [-1, 1]:
        for sx in [-1, 1]:
            sweepTube(K, g, cordMat, Obj(points=[[sx * gromX, gromY, sz * (topZ + 0.003)], [sx * (gromX * 0.95),
                height + handleRise * 0.34, sz * (topZ * 0.72)], [sx * (gripHalfSpan * 1.05),
                height + handleRise * 0.78, sz * (topZ * 0.28)], [sx * (gripHalfSpan - 0.004), gripY, sz * 0.002]],
                radii=cordR, caps=[0.6, 0.6], sides=12, segments=20)).name = f"{text(name)}.handle"

    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, gripY, 0, "handle_grip")
    gripL = gripAnchor(K, g, f"{text(name)}.gripL", 0, gripY, 0.004, "handle_grip")
    gripR = gripAnchor(K, g, f"{text(name)}.gripR", 0, gripY, -0.004, "handle_grip")
    rest = K.anchor(g, f"{text(name)}.rest", 0, 0, 0)
    top = K.anchor(g, f"{text(name)}.top", 0, height, 0)

    row = BAG_VARIANTS["vessel.shopping_bag"]
    spec = calibratedBodySpec(g, row, "body", massKg)
    pend = compoundPendulum(spec.body, [0, gripY, 0], [1, 0, 0])

    tagProp(g, merge(Obj(id=name, held=bool(opts.held), com="measured"), spec))
    tagAnchors(g, Obj(grips=[Obj(name="grip", node=grip, y=RIGHT_X, z=UP, radius=handleR, length=gripHalfSpan * 2,
        hands=1, role="support", handPose="handle_grip"), Obj(name="gripL", node=gripL, y=RIGHT_X, z=UP, radius=handleR,
        length=gripHalfSpan * 2, hands=1, role="support", handPose="handle_grip"), Obj(name="gripR", node=gripR,
        y=RIGHT_X, z=UP, radius=handleR, length=gripHalfSpan * 2, hands=1, role="support", handPose="handle_grip")],
        rest=[Obj(name="rest", node=rest, y=DOWN, z=FWD, kind="hand", width=width * 0.9, depth=depth * 0.9),
        Obj(name="top", node=top, y=UP, z=FWD, kind="hand", width=width * 0.85, depth=depth * 0.7)],
        suspension=Obj(node=grip, y=UP, z=FWD, length=js_length(pend), equivalentLength=pend.equivalentLength,
        rigid=True, zeta=SUSPENSION_DAMPING.hand.value, maxAngle=0.45)))

    g.userData.massKg = spec.mass
    return expose(g, Obj(), Obj(grip=grip, gripL=gripL, gripR=gripR, straps=freeze_data([gripL, gripR]), rest=rest,
        top=top), Obj(kind="shopping_bag", carryMode="one_hand_hang", width=width, depth=depth, height=gripY + handleR,
        bodyHeight=height, halfWidth=hw, halfDepth=hd, carryHalfThickness=hd + 0.008, handleRadius=handleR, gripY=gripY,
        pendulumLength=pend.equivalentLength, massKg=spec.mass))

# ── 2. Stitched Vintage Leather Suitcase ────────────────────────────────────
def createSuitcase(K=undefined, parent=undefined, opts=undefined, *_):
    """Stitched leather suitcase with 8 corner guards, brass rivets, twin leather wrap straps with
    roller buckles, brass flip clasps, stud feet, luggage tag, and raised ergonomic top handle.

    Local frame: stands on `y = 0`, long axis along X (`width = 0.50 m`), thickness along Z
    (`depth = 0.19 m`), handle bar running along X at `y = 0.422 m`.
    """
    if opts is undefined:
        opts = Obj()
    width, depth, bodyHeight, footHeight, handleRise, massKg = fields(opts, width=0.50, depth=0.19, bodyHeight=0.355,
        footHeight=0.012, handleRise=0.056, massKg=8.5)
    if not (width >= 0.42 and width <= 0.68) or not (depth >= 0.14 and depth <= 0.28) or not (bodyHeight >= 0.28
            and bodyHeight <= 0.48):
        raise RangeError("createSuitcase: dimensions outside plausible suitcase range")
    g = markDynamic(seat(K.anchor(parent, uid("Suitcase", opts.name)), opts))
    name = g.name

    leather = makeSolidMat(K, default(opts.color, "#6E4226"), 0.58, 0.03,
        "leather") if nil(opts.leatherMat) else opts.leatherMat
    darkLeather = makeSolidMat(K, "#432615", 0.52, 0.04, "leather") if nil(opts.trimMat) else opts.trimMat
    stitchTan = makeSolidMat(K, "#8E5B37", 0.64, 0.02, "leather")
    brass = K.m.brass
    rubber = K.m.rubber

    hw = width * 0.5
    hd = depth * 0.5
    bodyCenterY = footHeight + bodyHeight * 0.5
    bodyTopY = footHeight + bodyHeight

    # Main rounded leather suitcase body.
    K.roundedBox(g, leather, 0, bodyCenterY, 0, width, bodyHeight, depth, Obj(radius=0.022,
        segments=3)).name = f"{text(name)}.shell"

    # Clamshell lid parting welt strip running around the perimeter at z = +0.018.
    weltZ = 0.018
    K.box(g, darkLeather, 0, bodyTopY + 0.001, weltZ, width - 0.032, 0.005, 0.008).name = f"{text(name)}.welt"
    K.box(g, darkLeather, 0, footHeight - 0.001, weltZ, width - 0.032, 0.005, 0.008).name = f"{text(name)}.welt"
    for sx in [-1, 1]:
        K.box(g, darkLeather, sx * (hw + 0.001), bodyCenterY, weltZ, 0.005, bodyHeight - 0.032,
            0.008).name = f"{text(name)}.welt"

    # 8 stitched dark-leather corner guards with brass dome rivets.
    cSize = 0.056
    for sx in [-1, 1]:
        for sy in [-1, 1]:
            for sz in [-1, 1]:
                cx = sx * (hw - cSize * 0.36)
                cy = bodyCenterY + sy * (bodyHeight * 0.5 - cSize * 0.36)
                cz = sz * (hd - cSize * 0.36)
                K.roundedBox(g, darkLeather, cx, cy, cz, cSize * 0.82, cSize * 0.82, cSize * 0.82, Obj(radius=0.014,
                    segments=2)).name = f"{text(name)}.corner"
                K.egg(g, brass, sx * (hw - 0.018), cy, sz * (hd + 0.003), 0.0036, 0.0036, 0.0022,
                    8).name = f"{text(name)}.rivet"

    # Twin wrap-around leather luggage belts + front brass roller buckles.
    beltX = hw * 0.54
    for sx in [-1, 1]:
        bx = sx * beltX
        for sz in [-1, 1]:
            K.box(g, darkLeather, bx, bodyCenterY, sz * (hd + 0.003), 0.026, bodyHeight - 0.012,
                0.005).name = f"{text(name)}.belt"
        K.box(g, darkLeather, bx, bodyTopY + 0.0025, 0, 0.026, 0.005, depth + 0.006).name = f"{text(name)}.belt"
        K.box(g, darkLeather, bx, footHeight - 0.002, 0, 0.026, 0.005, depth + 0.006).name = f"{text(name)}.belt"
        # Brass roller buckle on front (+Z) belt.
        K.roundedBox(g, brass, bx, bodyCenterY + 0.015, hd + 0.007, 0.034, 0.026, 0.006,
            Obj(radius=0.002)).name = f"{text(name)}.buckle"

    # Two brass flip-lock clasps flanking the handle + center lock plate.
    for sx in [-1, 1]:
        K.roundedBox(g, brass, sx * (hw * 0.56), bodyTopY + 0.007, weltZ + 0.004, 0.036, 0.016, 0.014,
            Obj(radius=0.003)).name = f"{text(name)}.clasp"
        K.box(g, brass, sx * (hw * 0.56), bodyTopY - 0.008, hd + 0.004, 0.028, 0.026,
            0.006).name = f"{text(name)}.clasp"
    K.roundedBox(g, brass, 0, bodyTopY + 0.005, hd * 0.45, 0.026, 0.010, 0.018,
        Obj(radius=0.002)).name = f"{text(name)}.clasp"

    # 4 rubber stud feet + center anti-sag foot standing cleanly on y = 0.
    for sx in [-1, 1]:
        for sz in [-1, 1]:
            K.cylOn(g, rubber, sx * (hw - 0.068), 0, sz * (hd - 0.036), 0.015, footHeight + 0.003, 14,
                0.012).name = f"{text(name)}.foot"
    K.cylOn(g, rubber, 0, 0, 0, 0.014, footHeight + 0.003, 14, 0.011).name = f"{text(name)}.foot"

    # Raised stitched leather top handle on twin brass D-ring saddle mounts.
    # Clear horizontal grip span 12.6 cm and >= 56 mm vertical clearance above bodyTopY for zero finger clip!
    gripY = bodyTopY + handleRise
    handleR = 0.0115
    postX = 0.088
    for sx in [-1, 1]:
        # Leather saddle pad + brass D-ring anchor loop.
        K.roundedBox(g, darkLeather, sx * postX, bodyTopY + 0.005, 0, 0.028, 0.012, 0.028,
            Obj(radius=0.003)).name = f"{text(name)}.dring"
        K.cylOn(g, brass, sx * postX, bodyTopY + 0.006, 0, 0.006, 0.020, 12).name = f"{text(name)}.dring"
    # Sculpted stitched leather handle arch with clean straight central grip span [-0.063, +0.063].
    sweepTube(K, g, darkLeather, Obj(points=[[-postX, bodyTopY + 0.014, 0], [-postX + 0.006,
        bodyTopY + handleRise * 0.72, 0], [-0.064, gripY, 0], [0, gripY + 0.001, 0], [0.064, gripY, 0], [postX - 0.006,
        bodyTopY + handleRise * 0.72, 0], [postX, bodyTopY + 0.014, 0]], radii=[[0, 0.0085], [0.22, handleR], [0.5,
        handleR * 1.04], [0.78, handleR], [1, 0.0085]], caps=[0.5, 0.5], sides=20,
        segments=42)).name = f"{text(name)}.handle"

    # Small leather luggage tag hanging from the right handle post.
    K.roundedBox(g, stitchTan, postX + 0.024, bodyTopY - 0.032, hd + 0.005, 0.028, 0.048, 0.004,
        Obj(radius=0.003)).name = f"{text(name)}.tag"

    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, gripY, 0, "handle_grip")
    gripL = gripAnchor(K, g, f"{text(name)}.gripL", -0.028, gripY, 0, "handle_grip")
    gripR = gripAnchor(K, g, f"{text(name)}.gripR", 0.028, gripY, 0, "handle_grip")
    strapL = K.anchor(g, f"{text(name)}.strapL", -beltX, bodyTopY + 0.003, 0)
    strapR = K.anchor(g, f"{text(name)}.strapR", beltX, bodyTopY + 0.003, 0)
    rest = K.anchor(g, f"{text(name)}.rest", 0, 0, 0)
    top = K.anchor(g, f"{text(name)}.top", 0, bodyTopY, 0)

    row = BAG_VARIANTS["storage.leather_suitcase"]
    spec = calibratedBodySpec(g, row, "shell", massKg)
    pend = compoundPendulum(spec.body, [0, gripY, 0], [1, 0, 0])

    tagProp(g, merge(Obj(id=name, held=bool(opts.held), com="measured"), spec))
    tagAnchors(g, Obj(grips=[Obj(name="grip", node=grip, y=RIGHT_X, z=UP, radius=handleR, length=0.126, hands=1,
        role="support", handPose="handle_grip"), Obj(name="gripL", node=gripL, y=RIGHT_X, z=UP, radius=handleR,
        length=0.09, hands=1, role="support", handPose="handle_grip"), Obj(name="gripR", node=gripR, y=RIGHT_X, z=UP,
        radius=handleR, length=0.09, hands=1, role="support", handPose="handle_grip")], rest=[Obj(name="rest",
        node=rest, y=DOWN, z=FWD, kind="hand", width=width * 0.9, depth=depth * 0.9), Obj(name="top", node=top, y=UP,
        z=FWD, kind="hand", width=width * 0.9, depth=depth * 0.9)], suspension=Obj(node=grip, y=UP, z=FWD,
        length=js_length(pend), equivalentLength=pend.equivalentLength, rigid=True, zeta=SUSPENSION_DAMPING.hand.value,
        maxAngle=0.42)))

    g.userData.massKg = spec.mass
    return expose(g, Obj(), Obj(grip=grip, gripL=gripL, gripR=gripR, straps=freeze_data([strapL, strapR]), rest=rest,
        top=top), Obj(kind="suitcase", carryMode="one_hand_hang", width=width, depth=depth, height=gripY + handleR,
        bodyHeight=bodyTopY, halfWidth=hw, halfDepth=hd, carryHalfThickness=hd + 0.008, handleRadius=handleR,
        gripY=gripY, pendulumLength=pend.equivalentLength, massKg=spec.mass))

# ── 3. Contoured Two-Strap Backpack ─────────────────────────────────────────
def createBackpack(K, parent, opts=undefined, *_):
    """Contoured two-strap canvas/leather daypack with dome top, front zippered organizer pocket,
    side slip pockets, padded back panel, top haul loop, and adaptable shoulder straps.

    Local frame: stands on `y = 0`. The padded back panel faces `+Z` (toward the wearer's back
    when the wearer faces `+Z`), while the front pocket faces `-Z` (outward behind the wearer).
    `api.fitStraps({ spread, forwardZ, archTopY, lowY, lowerSpread })` sets the display
    arches. The carry controller supplies separate fitted paths for a dressed wearer.
    """
    if opts is undefined:
        opts = Obj()
    width, depth, height, massKg = fields(opts, width=0.31, depth=0.155, height=0.42, massKg=4.2)
    if not (width >= 0.24 and width <= 0.42) or not (depth >= 0.11 and depth <= 0.24) or not (height >= 0.34
            and height <= 0.54):
        raise RangeError("createBackpack: dimensions outside plausible backpack range")
    g = markDynamic(seat(K.anchor(parent, uid("Backpack", opts.name)), opts))
    name = g.name

    canvas = makeSolidMat(K, default(opts.color, "#46544B"), 0.88, 0.01,
        "cotton") if nil(opts.canvasMat) else opts.canvasMat
    accent = makeSolidMat(K, "#354039", 0.86, 0.01, "cotton") if nil(opts.accentMat) else opts.accentMat
    leather = makeSolidMat(K, "#6B4429", 0.56, 0.03, "leather") if nil(opts.trimMat) else opts.trimMat
    padMat = makeSolidMat(K, "#2D3330", 0.92, 0.0, "felt")
    brass = K.m.brass

    hw = width * 0.5
    hd = depth * 0.5
    backZ = hd  # +Z faces wearer's back

    # Contoured dome-top main body lofted with flat back panel (+Z) and softly rounded outer belly (-Z).
    SEGS = 16
    def ringAt(u, *_):
        y = u * height
        dome = math.sqrt(max(0.08, 1 - ((u - 0.72) / 0.28) ** 2 * 0.82)) if u > 0.72 else 1
        taper = lerp(0.98, 0.90, clamp(u / 0.72, 0, 1)) * dome
        rx = hw * taper
        rzOut = hd * (1 + 0.08 * math.sin(PI * u)) * dome
        rzBack = hd * lerp(0.98, 0.92, u)
        pts = []
        for i in range(SEGS):
            a = div(i, SEGS) * TAU
            ca = math.cos(a)
            sa = math.sin(a)
            # Superellipse cross section: flatter on +Z back panel, rounder on -Z exterior.
            sx = sign(ca) * power(abs(ca), 0.72) * rx
            sz = power(abs(sa), 0.55) * rzBack if sa >= 0 else -power(abs(sa), 0.78) * rzOut
            pts.append([sx, y, sz])
        return pts
    bodyRings = [ringAt(v) for v in [0, 0.05, 0.18, 0.38, 0.58, 0.74, 0.86, 0.94, 0.99, 1.0]]
    buildClosedLoft(K, g, canvas, bodyRings, f"{text(name)}.body")

    # Reinforced leather bottom boot trim.
    K.roundedBox(g, leather, 0, 0.028, 0, width * 0.97, 0.056, depth * 0.97, Obj(radius=0.014,
        segments=2)).name = f"{text(name)}.trim"

    # Front gusseted zippered organizer pocket (on -Z exterior face).
    pW = width * 0.78
    pH = height * 0.44
    pD = 0.044
    K.roundedBox(g, accent, 0, 0.045 + pH * 0.5, -hd - pD * 0.42, pW, pH, pD, Obj(radius=0.014,
        segments=2)).name = f"{text(name)}.pocket"
    # Brass zipper rail + leather pull on front pocket & main compartment arch.
    K.box(g, brass, 0, 0.045 + pH - 0.022, -hd - pD + 0.002, pW * 0.86, 0.006, 0.005).name = f"{text(name)}.zipper"
    K.roundedBox(g, leather, 0.055, 0.045 + pH - 0.036, -hd - pD - 0.002, 0.010, 0.024, 0.005,
        Obj(radius=0.002)).name = f"{text(name)}.trim"
    # Twin decorative leather lash tabs on upper front (-Z).
    K.roundedBox(g, leather, 0, height * 0.73, -hd - 0.006, 0.044, 0.030, 0.006,
        Obj(radius=0.003)).name = f"{text(name)}.trim"

    # Side slip pockets (±X).
    for sx in [-1, 1]:
        K.roundedBox(g, accent, sx * (hw + 0.006), 0.105, -0.008, 0.018, 0.145, depth * 0.64, Obj(radius=0.007,
            segments=2)).name = f"{text(name)}.sidePocket"

    # Quilted padded back panel cushions (on +Z back face).
    for sx in [-1, 1]:
        K.roundedBox(g, padMat, sx * (hw * 0.46), height * 0.54, backZ + 0.005, width * 0.34, height * 0.62, 0.014,
            Obj(radius=0.006, segments=2)).name = f"{text(name)}.backPad"
    K.roundedBox(g, padMat, 0, height * 0.17, backZ + 0.005, width * 0.76, height * 0.22, 0.014, Obj(radius=0.006,
        segments=2)).name = f"{text(name)}.backPad"

    # Top leather-wrapped haul handle loop.
    haulY = height + 0.026
    haulR = 0.0075
    sweepTube(K, g, leather, Obj(points=[[-0.048, height - 0.012, backZ * 0.55], [-0.042, haulY, backZ * 0.55], [0,
        haulY + 0.004, backZ * 0.55], [0.042, haulY, backZ * 0.55], [0.048, height - 0.012, backZ * 0.55]], radii=haulR,
        caps=[0.4, 0.4], sides=14, segments=24)).name = f"{text(name)}.haul"

    # Twin contoured padded shoulder straps with fixed-topology closed geometry so `fitStraps`
    # can morph them smoothly from resting (display) to worn around any stature/garment cut!
    STRAP_RINGS = 40
    STRAP_SIDES = 10
    strapMeshes = []
    buckleMeshes = []

    def writeStrapGeometry(geo, side, opts=undefined):
        spread, forwardZ, archTopY, lowY, lowerSpread, chestY, sideZ, sideSpread, paths = fields(opts, spread=0.086,
            forwardZ=0.026, archTopY=undefined, lowY=0.075, lowerSpread=0.102, chestY=undefined, sideZ=None,
            sideSpread=None, paths=None)
        if archTopY is undefined:
            archTopY = height - 0.015
        if chestY is undefined:
            chestY = height * 0.50
        pos = geo.attributes.position
        nrm = geo.attributes.normal
        # Ergonomic S-curve: leaves upper back, arches strictly above shoulder/coat collar, runs down
        # strictly in front of chest, then wraps smoothly around outer waist strictly clear of ribcage!
        sz = default(sideZ, backZ + forwardZ * 0.45)
        sx = default(sideSpread, lowerSpread)
        ctrl = [T.Vector3(side * min(spread * 0.84, hw * 0.60), height - 0.016, backZ + 0.002),
            T.Vector3(side * (spread * 0.96), archTopY - 0.002, backZ + forwardZ * 0.34), T.Vector3(side * spread,
            archTopY + 0.002, backZ + forwardZ * 0.62), T.Vector3(side * (spread * 1.04), archTopY - 0.036,
            backZ + forwardZ), T.Vector3(side * (spread * 1.06), chestY, backZ + forwardZ * 1.04), T.Vector3(side * sx,
            lowY + 0.032, backZ + forwardZ * 0.85), T.Vector3(side * sx, lowY + 0.014, sz),
            T.Vector3(side * (hw * 0.86), lowY, backZ + 0.004)] if nil(got := undefined if nil(paths) else at(paths,
            1 if side > 0 else 0)) else got
        curve = T.CatmullRomCurve3(ctrl, False, "centripetal")
        tang = T.Vector3()
        across = T.Vector3()
        outN = T.Vector3()
        pt = T.Vector3()
        baseSide = T.Vector3(1, 0, 0)
        def frameAt(u):
            curve.getPointAt(u, pt)
            curve.getTangentAt(u, tang).normalize()
            # A flat strap turns through a quarter twist below the adjuster.
            # It runs across the shoulder and stands upright under the arm.
            t = clamp((u - 0.53) / 0.21, 0, 1) if truthy(paths) else 0
            twist = t * t * (3 - 2 * t) * PI * 0.5
            baseSide.set(math.cos(twist), side * math.sin(twist), 0)
            across.copy(baseSide).addScaledVector(tang, -baseSide.dot(tang))
            if across.lengthSq() < 1e-6:
                across.set(0, 0, 1)
            across.normalize()
            outN.crossVectors(tang, across).normalize()

        v = 0
        for i in range(STRAP_RINGS + 1):
            u = div(i, STRAP_RINGS)
            frameAt(u)
            halfW = lerp(0.017, 0.009, clamp((u - 0.55) / 0.45, 0, 1))
            halfT = lerp(0.0048, 0.0028, clamp((u - 0.55) / 0.45, 0, 1))
            for j in range(STRAP_SIDES):
                a = div(j, STRAP_SIDES) * TAU
                ca = math.cos(a) * halfW
                sa = math.sin(a) * halfT
                pos.setXYZ(v, pt.x + across.x * ca + outN.x * sa, pt.y + across.y * ca + outN.y * sa,
                    pt.z + across.z * ca + outN.z * sa)
                v += 1
        curve.getPointAt(0, pt)
        pos.setXYZ((v := v + 1) - 1, pt.x, pt.y, pt.z)
        curve.getPointAt(1, pt)
        pos.setXYZ((v := v + 1) - 1, pt.x, pt.y, pt.z)
        pos.needsUpdate = True
        geo.computeVertexNormals()
        if nrm:
            nrm.needsUpdate = True
        geo.computeBoundingBox()
        geo.computeBoundingSphere()
        frameAt(0.52)
        orientation = T.Quaternion().setFromRotationMatrix(T.Matrix4().makeBasis(across, tang.negate(), outN))
        return Obj(pos=pt.clone(), orientation=orientation, buckle=pt.clone().addScaledVector(outN, 0.005),
            shoulder=curve.getPointAt(0.25))

    for side in [-1, 1]:
        vertCount = (STRAP_RINGS + 1) * STRAP_SIDES + 2
        geo = T.BufferGeometry()
        geo.setAttribute("position", T.Float32BufferAttribute(Float32Array(vertCount * 3), 3))
        idx = []
        for i in range(STRAP_RINGS):
            a0 = i * STRAP_SIDES
            b0 = (i + 1) * STRAP_SIDES
            for j in range(STRAP_SIDES):
                jn = (j + 1) % STRAP_SIDES
                idx.extend([a0 + j, b0 + j, b0 + jn, a0 + j, b0 + jn, a0 + jn])
        cStart = (STRAP_RINGS + 1) * STRAP_SIDES
        cEnd = cStart + 1
        lastRing = STRAP_RINGS * STRAP_SIDES
        for j in range(STRAP_SIDES):
            jn = (j + 1) % STRAP_SIDES
            idx.extend([cStart, j, jn])
            idx.extend([cEnd, lastRing + jn, lastRing + j])
        geo.setIndex(idx)
        frame = writeStrapGeometry(geo, side)
        K.ensureOutward(geo)
        K.applyBoxProjectedUVs(geo, 0.25)
        m = K.solid(K.mesh(g, geo, accent))
        m.name = f"{text(name)}.strap"
        m.userData.nxDynamicGeometry = True
        strapMeshes.append(Obj(side=side, mesh=m, geo=geo))

        bMesh = K.roundedBox(g, brass, frame.buckle.x, frame.buckle.y, frame.buckle.z, 0.032, 0.018, 0.006,
            Obj(radius=0.002))
        bMesh.quaternion.copy(frame.orientation)
        bMesh.name = f"{text(name)}.buckle"
        buckleMeshes.append(bMesh)

    def fitStraps(params=undefined, *_):
        if params is undefined:
            params = Obj()
        for i in range(len(strapMeshes)):
            src = strapMeshes[i]
            side, geo = src.side, src.geo
            frame = writeStrapGeometry(geo, side, params)
            buckleMeshes[i].position.copy(frame.buckle)
            buckleMeshes[i].quaternion.copy(frame.orientation)
            grip = gripL if side > 0 else gripR
            grip.position.copy(frame.pos)
            grip.quaternion.copy(frame.orientation)
            (strapL if side > 0 else strapR).position.copy(frame.shoulder)

    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, haulY + 0.004, backZ * 0.55, "handle_grip")
    strapL = K.anchor(g, f"{text(name)}.strapL", 0.092, height * 0.86, backZ + 0.025)
    strapR = K.anchor(g, f"{text(name)}.strapR", -0.092, height * 0.86, backZ + 0.025)
    gripL = gripAnchor(K, g, f"{text(name)}.gripL", 0.092, height * 0.62, backZ + 0.028, "handle_grip")
    gripR = gripAnchor(K, g, f"{text(name)}.gripR", -0.092, height * 0.62, backZ + 0.028, "handle_grip")
    rest = K.anchor(g, f"{text(name)}.rest", 0, 0, 0)
    backAnchor = K.anchor(g, f"{text(name)}.back", 0, height * 0.50, backZ)
    top = K.anchor(g, f"{text(name)}.top", 0, height, 0)

    row = BAG_VARIANTS["vessel.day_backpack"]
    spec = calibratedBodySpec(g, row, "body", massKg)

    tagProp(g, merge(Obj(id=name, held=bool(opts.held), com="measured"), spec))
    tagAnchors(g, Obj(grips=[Obj(name="grip", node=grip, y=RIGHT_X, z=UP, radius=haulR, length=0.088, hands=1,
        role="support", handPose="handle_grip"), Obj(name="gripL", node=gripL, y=UP, z=FWD, radius=0.016, length=0.12,
        hands=1, role="steady", handPose="handle_grip"), Obj(name="gripR", node=gripR, y=UP, z=FWD, radius=0.016,
        length=0.12, hands=1, role="steady", handPose="handle_grip")], rest=[Obj(name="rest", node=rest, y=DOWN, z=FWD,
        kind="hand", width=width * 0.9, depth=depth * 0.9), Obj(name="back", node=backAnchor, y=FWD, z=UP, kind="back",
        width=width * 0.85, depth=height * 0.78), Obj(name="top", node=top, y=UP, z=FWD, kind="hand", width=width * 0.7,
        depth=depth * 0.7)]))

    g.userData.massKg = spec.mass
    return expose(g, Obj(fitStraps=fitStraps), Obj(grip=grip, gripL=gripL, gripR=gripR, straps=freeze_data([strapL,
        strapR]), rest=rest, back=backAnchor, top=top), Obj(kind="backpack", carryMode="backpack", width=width,
        depth=depth, height=haulY + haulR, bodyHeight=height, halfWidth=hw, halfDepth=hd, backZ=backZ + 0.012,
        handleRadius=haulR, massKg=spec.mass))

# ── 4. Ribbed Wooden-Handle Umbrella (Closed / Open State) ──────────────────
def createUmbrella(K=undefined, parent=undefined, opts=undefined, *_):
    """Classic 8-ribbed umbrella with carved chestnut J-crook handle, brass collar and ferrule,
    sliding runner, 8 articulated steel ribs and stretchers, and a continuous closed-manifold
    double-walled 8-gore canopy morphed smoothly via `api.setOpen(u)` (`0` = furled closed,
    `1` = full overhead dome, 0.50 m radius).

    Local frame: handle bottom at `y = 0`, straight shaft rising along `+Y` to ferrule at `y = 0.88 m`.
    """
    if opts is undefined:
        opts = Obj()
    length, canopyRadius, open, massKg = fields(opts, length=0.88, canopyRadius=0.50, open=0, massKg=0.48)
    if not (length >= 0.74 and length <= 1.02) or not (canopyRadius >= 0.36 and canopyRadius <= 0.65):
        raise RangeError("createUmbrella: length or canopyRadius outside plausible umbrella range")
    g = markDynamic(seat(K.anchor(parent, uid("Umbrella", opts.name)), opts))
    name = g.name

    wood = makeSolidMat(K, "#6A3D20", 0.40, 0.02, "walnut") if nil(opts.woodMat) else opts.woodMat
    canopyMat = makeSolidMat(K, default(opts.color, "#223344"), 0.72, 0.02,
        "nylon") if nil(opts.canopyMat) else opts.canopyMat
    steel = K.m.steel
    brass = K.m.brass

    handleR = 0.011
    shaftR = 0.0055
    crookR = 0.056
    crookH = 0.052
    straightTopY = 0.225
    notchY = length - 0.048

    # Carved chestnut J-crook handle with a crisp flat bottom grip span so closed articulated
    # fingers wrap cleanly around the horizontal bar with <= 0.5 mm overlap across all statures!
    flatHalf = 0.036
    cornerR = crookR - flatHalf  # 0.020 m corner radius
    handlePts = [[-2 * crookR, handleR + crookH + 0.014, 0], [-2 * crookR, handleR + cornerR, 0],
        [-2 * crookR + cornerR * 0.29, handleR + cornerR * 0.29, 0], [-crookR - flatHalf, handleR, 0], [-crookR,
        handleR, 0], [-crookR + flatHalf, handleR, 0], [-cornerR * 0.29, handleR + cornerR * 0.29, 0], [0,
        handleR + cornerR, 0], [0, handleR + crookH, 0], [0, straightTopY, 0]]
    sweepTube(K, g, wood, Obj(points=handlePts, radii=[[0, handleR * 0.90], [0.45, handleR], [0.88, handleR * 1.03], [1,
        handleR * 0.92]], caps=[0.85, 0.3], sides=20, segments=88)).name = f"{text(name)}.handle"

    # Brass collar above handle & central slim shaft up to top notch + brass ferrule tip at y = length.
    K.lathe(g, brass, [[shaftR * 0.8, straightTopY - 0.004], [handleR * 1.04, straightTopY - 0.004], [handleR * 1.08,
        straightTopY + 0.008], [shaftR * 1.25, straightTopY + 0.020], [shaftR * 0.8, straightTopY + 0.020],
        [shaftR * 0.8, straightTopY - 0.004]], 0, 0, 0, 22).name = f"{text(name)}.collar"
    K.cylOn(g, steel, 0, straightTopY + 0.012, 0, shaftR, notchY - straightTopY - 0.004,
        14).name = f"{text(name)}.shaft"
    # Top crown notch + brass finial ferrule tip reaching exactly y = length.
    K.lathe(g, brass, [[0, notchY - 0.006], [0.012, notchY - 0.006], [0.013, notchY + 0.004], [0.0065, notchY + 0.012],
        [0.0048, length - 0.004], [0.0024, length], [0, length]], 0, 0, 0, 20).name = f"{text(name)}.ferrule"

    # Sliding brass runner ring.
    runner = K.lathe(g, brass, [[shaftR * 1.08, -0.012], [0.0115, -0.012], [0.0125, -0.006], [0.0125, 0.008], [0.0105,
        0.014], [shaftR * 1.08, 0.014], [shaftR * 1.08, -0.012]], 0, 0.30, 0, 20)
    runner.name = f"{text(name)}.runner"

    # 8 radial ribs and 8 stretcher struts (closed cylinders oriented dynamically in setOpen).
    RIBS = 8
    ribLen = 0.545
    ribMeshes = []
    stretcherMeshes = []
    for i in range(RIBS):
        rMesh = K.cyl(g, steel, 0, 0.55, 0, 0.0020, 1.0, 8)
        rMesh.name = f"{text(name)}.rib"
        ribMeshes.append(rMesh)
        sMesh = K.cyl(g, steel, 0, 0.45, 0, 0.0016, 1.0, 8)
        sMesh.name = f"{text(name)}.stretcher"
        stretcherMeshes.append(sMesh)

    # Fixed-topology watertight double-walled 8-gore scalloped canopy shell!
    # Topology: outer dome (center + RINGS_C rings of N_CIRC verts) + inner dome (same) joined at rim!
    SUB_GORE = 4  # 4 angular subdivisions per gore -> 32 around
    N_CIRC = RIBS * SUB_GORE
    RINGS_C = 7
    sideVerts = 1 + RINGS_C * N_CIRC
    totalVerts = sideVerts * 2
    canopyGeo = T.BufferGeometry()
    canopyGeo.setAttribute("position", T.Float32BufferAttribute(Float32Array(totalVerts * 3), 3))
    cIdx = []
    # Outer cap & rings (outward normal +Y / +radial)
    for j in range(N_CIRC):
        jn = (j + 1) % N_CIRC
        cIdx.extend([0, 1 + jn, 1 + j])
    r = 0
    while r + 1 < RINGS_C:
        a0 = 1 + r * N_CIRC
        b0 = 1 + (r + 1) * N_CIRC
        for j in range(N_CIRC):
            jn = (j + 1) % N_CIRC
            cIdx.extend([a0 + j, a0 + jn, b0 + jn, a0 + j, b0 + jn, b0 + j])
        r += 1
    # Inner cap & rings (reversed winding, normal -Y / -radial)
    inOff = sideVerts
    for j in range(N_CIRC):
        jn = (j + 1) % N_CIRC
        cIdx.extend([inOff, inOff + 1 + j, inOff + 1 + jn])
    r = 0
    while r + 1 < RINGS_C:
        a0 = inOff + 1 + r * N_CIRC
        b0 = inOff + 1 + (r + 1) * N_CIRC
        for j in range(N_CIRC):
            jn = (j + 1) % N_CIRC
            cIdx.extend([a0 + j, b0 + jn, a0 + jn, a0 + j, b0 + j, b0 + jn])
        r += 1
    # Stitch outer rim to inner rim so the shell is 100% closed 2-manifold!
    outRim = 1 + (RINGS_C - 1) * N_CIRC
    inRim = inOff + 1 + (RINGS_C - 1) * N_CIRC
    for j in range(N_CIRC):
        jn = (j + 1) % N_CIRC
        cIdx.extend([outRim + j, outRim + jn, inRim + jn, outRim + j, inRim + jn, inRim + j])
    canopyGeo.setIndex(cIdx)
    canopyMesh = K.solid(K.mesh(g, canopyGeo, canopyMat))
    canopyMesh.name = f"{text(name)}.canopy"
    canopyMesh.userData.nxDynamicGeometry = True

    # Scratch vectors for zero-GC `setOpen(u)`.
    _a = T.Vector3()
    _b = T.Vector3()
    _d = T.Vector3()
    _yUp = T.Vector3(0, 1, 0)
    openState = 0

    def placeStrut(mesh, p0, p1):
        _d.subVectors(p1, p0)
        len_ = max(0.01, _d.length())
        mesh.position.addVectors(p0, p1).multiplyScalar(0.5)
        mesh.scale.set(1, len_, 1)
        mesh.quaternion.setFromUnitVectors(_yUp, _d.divideScalar(len_))

    def setOpen(u, *_):
        """Frame-pure continuous canopy deployment (`u = 0` neatly furled, `u = 1` open dome)."""
        nonlocal openState
        w = clamp(got if truthy(got := number(u)) else 0, 0, 1)
        openState = w
        # Runner slides from y = 0.30 m (closed) up to y = notchY - 0.105 m (open).
        runnerY = lerp(0.30, notchY - 0.105, w)
        runner.position.y = runnerY

        rimR = lerp(0.021, canopyRadius, w)
        dropH = lerp(ribLen, 0.185, w)
        thick = 0.0024
        pos = canopyGeo.attributes.position

        # Apex outer & inner vertices.
        pos.setXYZ(0, 0, notchY + 0.002, 0)
        pos.setXYZ(inOff, 0, notchY - 0.0015, 0)

        for r in range(RINGS_C):
            f = div(r + 1, RINGS_C)
            # Smooth umbrella dome profile when open, gently tapered furled pleats when closed.
            radBase = lerp(0.011 + 0.011 * f, canopyRadius * math.sin(f * PI * 0.5), w)
            yBase = notchY - lerp(f * ribLen, dropH * (1 - math.cos(f * PI * 0.5)), w)
            for j in range(N_CIRC):
                ang = div(j, N_CIRC) * TAU
                gorePhase = div(j % SUB_GORE, SUB_GORE)
                # Scalloped tension curve between ribs (ribs sit at gorePhase === 0).
                sag = math.sin(PI * gorePhase)
                pleat = (1 - w) * 0.0032 * math.cos(gorePhase * TAU)
                rOut = max(0.009, radBase * (1 - w * 0.032 * sag * f) + pleat)
                yOut = yBase + w * 0.012 * sag * f * f
                ca = math.cos(ang)
                sa = math.sin(ang)
                outIdx = 1 + r * N_CIRC + j
                pos.setXYZ(outIdx, rOut * ca, yOut, rOut * sa)

                # Inner wall offset smoothly downward/inward by `thick` so outer & inner never self-intersect.
                rIn = max(0.0068, rOut - thick * (1 - 0.45 * w))
                yIn = yOut - thick * (0.45 + 0.55 * w)
                pos.setXYZ(inOff + outIdx, rIn * ca, yIn, rIn * sa)
        pos.needsUpdate = True
        canopyGeo.computeVertexNormals()
        if canopyGeo.attributes.position.count > 0 and not canopyGeo.attributes.uv:
            K.applyBoxProjectedUVs(canopyGeo, 0.35)

        # Orient 8 ribs from notch to scalloped rib tips & 8 stretchers from runner to mid-rib.
        for i in range(RIBS):
            ang = div(i, RIBS) * TAU
            ca = math.cos(ang)
            sa = math.sin(ang)
            tipR = max(0.012, rimR - 0.004)
            tipY = notchY - dropH - 0.004
            _a.set(0.009 * ca, notchY - 0.004, 0.009 * sa)
            _b.set(tipR * ca, tipY, tipR * sa)
            placeStrut(ribMeshes[i], _a, _b)

            midR = lerp(0.010, canopyRadius * 0.48, w)
            midY = notchY - lerp(ribLen * 0.48, dropH * 0.34, w) - 0.004
            _a.set(0.010 * ca, runnerY, 0.010 * sa)
            _b.set(midR * ca, midY, midR * sa)
            placeStrut(stretcherMeshes[i], _a, _b)
        return openState

    # Initialize closed (u = 0) first for exact baseline plausibility measurement, then honor opts.open.
    setOpen(0)
    K.ensureOutward(canopyGeo)
    K.applyBoxProjectedUVs(canopyGeo, 0.35)

    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, 0.145, 0, "handle_grip")
    gripL = gripAnchor(K, g, f"{text(name)}.gripL", -crookR, handleR, 0, "handle_grip")
    gripR = gripAnchor(K, g, f"{text(name)}.gripR", 0, 0.46, 0, "handle_grip")
    ferruleNode = K.anchor(g, f"{text(name)}.ferrule", 0, length, 0)
    rest = K.anchor(g, f"{text(name)}.rest", -crookR, 0, 0)
    top = K.anchor(g, f"{text(name)}.top", 0, length, 0)

    row = BAG_VARIANTS["stick.umbrella"]
    spec = calibratedBodySpec(g, row, "canopy", massKg)
    pend = compoundPendulum(spec.body, [-crookR, handleR, 0], [1, 0, 0])
    mu = frictionBetween("brass", "oak").muS.value

    tagProp(g, merge(Obj(id=name, held=default(opts.held, True), com="measured"), spec))
    tagAnchors(g, Obj(grips=[Obj(name="grip", node=grip, y=UP, z=FWD, radius=handleR, length=0.11, hands=1,
        role="support", handPose="handle_grip"), Obj(name="gripL", node=gripL, y=RIGHT_X, z=DOWN, radius=handleR,
        length=0.075, hands=1, role="support", handPose="handle_grip"), Obj(name="gripR", node=gripR, y=UP, z=FWD,
        radius=0.018, length=0.10, hands=1, role="steady", handPose="handle_grip")], ferrule=Obj(node=ferruleNode,
        y=DOWN, z=FWD, radius=0.005, mu=mu), rest=[Obj(name="rest", node=rest, y=DOWN, z=FWD, kind="hand", width=0.08,
        depth=0.04), Obj(name="top", node=top, y=UP, z=FWD, kind="hand", width=0.02, depth=0.02)],
        suspension=Obj(node=gripL, y=DOWN, z=FWD, length=js_length(pend), equivalentLength=pend.equivalentLength,
        rigid=True, zeta=SUSPENSION_DAMPING.hand.value, maxAngle=0.45)))

    if open > 0:
        setOpen(open)

    g.userData.massKg = spec.mass
    return expose(g, Obj(setOpen=setOpen, getOpen=lambda *_: openState), Obj(grip=grip, gripL=gripL, gripR=gripR,
        crook=gripL, shaft=gripR, straps=freeze_data([]), rest=rest, top=top, ferrule=ferruleNode), Obj(kind="umbrella",
        carryMode="overhead_umbrella" if open > 0.5 else "one_hand_hang", length=length, canopyRadius=canopyRadius,
        handleRadius=handleR, carryHalfThickness=0.032, pendulumLength=pend.equivalentLength, massKg=spec.mass))

# ── 5. Taped Archival / Shipping Cardboard Box ──────────────────────────────
def createCardboardBox(K=undefined, parent=undefined, opts=undefined, *_):
    """Corrugated kraft shipping/archival carton with double top meeting flaps, kraft packing tape,
    front shipping label, bottom edge guards, and framed side handholds (`gripL`, `gripR`).

    Local frame: stands on `y = 0`, width along X (`0.40 m`), depth along Z (`0.30 m`),
    height along Y (`0.28 m`). When carried in front of a walker facing `+Z`, `+X` meets the
    left hand (`gripL`) and `-X` meets the right hand (`gripR`).
    """
    if opts is undefined:
        opts = Obj()
    width, depth, height, massKg = fields(opts, width=0.40, depth=0.30, height=0.28, massKg=5.2)
    if not (width >= 0.24 and width <= 0.62) or not (depth >= 0.20 and depth <= 0.48) or not (height >= 0.16
            and height <= 0.46):
        raise RangeError("createCardboardBox: dimensions outside plausible carry box range")
    g = markDynamic(seat(K.anchor(parent, uid("CarryBox", opts.name)), opts))
    name = g.name

    kraft = makeSolidMat(K, default(opts.color, "#B28A5B"), 0.90, 0.0, "cardboard") if nil(opts.boxMat) else opts.boxMat
    kraftDark = makeSolidMat(K, "#8E6A42", 0.92, 0.0, "cardboard")
    tapeMat = makeSolidMat(K, "#C8A575", 0.46, 0.02, "paper") if nil(opts.tapeMat) else opts.tapeMat
    labelMat = makeSolidMat(K, "#E8E0CE", 0.85, 0.0, "paper")
    inkMat = makeSolidMat(K, "#2D2A26", 0.82, 0.0, "paper")

    hw = width * 0.5
    hd = depth * 0.5

    # Main corrugated carton carcass.
    K.roundedBox(g, kraft, 0, height * 0.5, 0, width, height, depth, Obj(radius=0.005,
        segments=2)).name = f"{text(name)}.body"

    # Top meeting flaps (left & right raised kraft panels separated by 3 mm center seam).
    flapW = hw - 0.003
    for sx in [-1, 1]:
        K.box(g, kraft, sx * (flapW * 0.5 + 0.0015), height + 0.0015, 0, flapW - 0.002, 0.003,
            depth - 0.004).name = f"{text(name)}.flap"

    # Kraft packing tape sealing the top seam and wrapping 4.5 cm down front (+Z) & back (-Z).
    tapeW = 0.048
    K.box(g, tapeMat, 0, height + 0.0036, 0, tapeW, 0.0018, depth + 0.003).name = f"{text(name)}.tape"
    for sz in [-1, 1]:
        K.box(g, tapeMat, 0, height - 0.022, sz * (hd + 0.0012), tapeW, 0.048, 0.0018).name = f"{text(name)}.tape"

    # Front shipping / archival label plate (+Z) with crisp printed header & barcode stripes.
    lblX = hw * 0.36
    lblY = height * 0.64
    K.box(g, labelMat, lblX, lblY, hd + 0.0014, 0.105, 0.072, 0.0018).name = f"{text(name)}.label"
    K.box(g, inkMat, lblX, lblY + 0.022, hd + 0.0024, 0.088, 0.007, 0.0012).name = f"{text(name)}.label"
    K.box(g, inkMat, lblX - 0.008, lblY + 0.006, hd + 0.0024, 0.072, 0.004, 0.0012).name = f"{text(name)}.label"
    for i in range(6):
        K.box(g, inkMat, lblX - 0.032 + i * 0.012, lblY - 0.017, hd + 0.0024, 0.004 + i % 2 * 0.002, 0.018,
            0.0012).name = f"{text(name)}.label"

    # Reinforced side handhold frames on ±X (watertight solid recessed backing + top grip lip).
    holdY = height * 0.56
    holdSpan = 0.095
    for sx in [-1, 1]:
        faceX = sx * (hw + 0.0012)
        # Dark recessed handhold slot plate + corrugated perimeter frame.
        K.box(g, kraftDark, faceX, holdY, 0, 0.0024, 0.026, holdSpan).name = f"{text(name)}.handhold"
        K.roundedBox(g, kraft, sx * (hw + 0.0022), holdY + 0.017, 0, 0.0045, 0.008, holdSpan + 0.016,
            Obj(radius=0.0015)).name = f"{text(name)}.handhold"
        K.roundedBox(g, kraft, sx * (hw + 0.0022), holdY - 0.017, 0, 0.0045, 0.008, holdSpan + 0.016,
            Obj(radius=0.0015)).name = f"{text(name)}.handhold"

    # Subtle kraft bottom corner edge guards.
    for sx in [-1, 1]:
        K.box(g, kraftDark, sx * (hw - 0.001), 0.012, 0, 0.004, 0.022, depth - 0.008).name = f"{text(name)}.guard"

    # Side grips: +X is left hand (`gripL`), -X is right hand (`gripR`), palms press gently inward.
    gripL = gripAnchor(K, g, f"{text(name)}.gripL", hw, holdY, 0, "book_hold")
    gripR = gripAnchor(K, g, f"{text(name)}.gripR", -hw, holdY, 0, "book_hold")
    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, height, 0, "rest_flat")
    rest = K.anchor(g, f"{text(name)}.rest", 0, 0, 0)
    top = K.anchor(g, f"{text(name)}.top", 0, height, 0)

    row = BAG_VARIANTS["vessel.carry_box"]
    spec = calibratedBodySpec(g, row, "body", massKg)

    tagProp(g, merge(Obj(id=name, held=bool(opts.held), com="measured"), spec))
    tagAnchors(g, Obj(grips=[Obj(name="gripL", node=gripL, y=FWD, z=RIGHT_X, radius=0.012, length=holdSpan, hands=2,
        role="support", handPose="book_hold"), Obj(name="gripR", node=gripR, y=FWD, z=LEFT_X, radius=0.012,
        length=holdSpan, hands=2, role="support", handPose="book_hold"), Obj(name="grip", node=grip, y=RIGHT_X, z=UP,
        radius=0.016, length=0.14, hands=2, role="steady", handPose="rest_flat")], rest=[Obj(name="rest", node=rest,
        y=DOWN, z=FWD, kind="hand", width=width * 0.95, depth=depth * 0.95), Obj(name="top", node=top, y=UP, z=FWD,
        kind="hand", width=width * 0.95, depth=depth * 0.95)]))

    g.userData.massKg = spec.mass
    return expose(g, Obj(), Obj(grip=grip, gripL=gripL, gripR=gripR, straps=freeze_data([]), rest=rest, top=top),
        Obj(kind="carry_box", carryMode="two_hand_front", width=width, depth=depth, height=height, halfWidth=hw,
        halfDepth=hd, holdY=holdY, handleRadius=0.012, massKg=spec.mass))

# Alias of `createCardboardBox` for ergonomic callers.
createCarryBox = createCardboardBox

# ── Catalog Barrel ──────────────────────────────────────────────────────────
BAG_CATALOG = freeze_data(Obj(createShoppingBag=createShoppingBag, createSuitcase=createSuitcase,
    createBackpack=createBackpack, createUmbrella=createUmbrella, createCardboardBox=createCardboardBox,
    createCarryBox=createCarryBox))
