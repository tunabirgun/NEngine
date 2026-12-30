# SPDX-License-Identifier: MIT
# Translated from src/library/seating/chairs.js. Do not edit.
"""Chairs and stools of the seating catalog, from an Egyptian folding stool to knotted fibre.

Overall sizes, masses and dates follow the museum and maker records cited in each row; heights
the records leave out are marked in the row's `note`. Sitters face local +Z.
"""
import math
from ...js import (Obj, RangeError, assign, at as js_at, default, div, fields, find_index, freeze_data, irange, iround,
    merge, pairs, power, rem, reverse, sign, take, text, truthy, undefined, values)
from .forms import (arc, curve, curveAt, evenly, filleted, mirrored, outline)
from .kit import (armRest, armRests, backRest, createCasters, createCrossFold, createRocker, edgeGrips, footRest,
    metalwork, railGrip, rockingMotion, startPiece, swivelOf, timber, tubeFill, withSitter)

PI = math.pi
SIDES = [-1, 1]
X = [1, 0, 0]
Y = [0, 1, 0]
Z = [0, 0, 1]
ROWS = Obj()

def mix(a, b=undefined, u=undefined, *_):
    return a + (b - a) * u

def bump(u, at, width=undefined):
    return math.exp(-div(u - at, width) ** 2)

def chair(id, row, *_):
    ROWS[id] = merge(Obj(id=f"chair.{text(id)}", family="chair"), row)

    return ROWS[id]

# ── Antiquity ────────────────────────────────────────────────────────────────
LION = chair("lion_leg", Obj(form="frame", label="Low Egyptian chair on lion legs", factory="createLionLegChair",
    eraStart=-1550, eraEnd=-1070, culture=["egyptian"], style="new_kingdom", status="original", seatY=0.245,
    dims=Obj(w=0.5, d=0.42, h=0.53, basis="rec", src="MET543868"), materials=["cypress", "ebony", "linen"],
    mass=Obj(value=3.85, lo=1.6, hi=4.6, basis="est", src="OPEN_FRAME_BULK"), src=["MET543868"], body=timber("cypress",
    Obj(seat=Obj(density=300), drum=Obj(material="ebony"))),
    note="The boxwood parts are weighed as cypress; the registry has no boxwood."))

def createLionLegChair(K=undefined, parent=undefined, opts=undefined, *_):
    """Knee-high chair with a corded seat, slatted panel back and carved lion legs on drums."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "LionLegChair", LION, opts, Obj(wood="walnut", cover="linen"))
    wood = p.wood
    for sx in SIDES:
        # All four paws walk forward, as Egyptian joiners set them.
        for z, haunch in [[0.155, 0], [-0.165, 1]]:
            x = sx * 0.215
            p.level("leg", wood, curve([[x, 0.238, z], [x, 0.185, z + 0.008 - 0.012 * haunch], [x, 0.12,
                z - 0.006 - 0.022 * haunch], [x, 0.07, z - 0.012 - 0.008 * haunch], [x, 0.034, z - 0.002]], 18),
                Obj(w=[0.048, 0.054, 0.042, 0.032, 0.036], t=[0.066, 0.074 + 0.012 * haunch, 0.05 + 0.008 * haunch,
                0.036, 0.046], corner=0.8, segments=18))
            def bend(item=undefined, *_, z=z):
                a, b, c = take(item, 3)
                return [a, b - 0.012 * max(0, (c - z - 0.012) / 0.039) ** 2 * ((b - 0.018) / 0.03), c]
            p.cushion("paw", wood, [x, 0.018, z + 0.012], [0.05, 0.03, 0.078], Obj(radius=0.014, crown=0.007,
                bend=bend))
            p.rbox("drum", p.m.ebony, x, 0.01, z + 0.006, 0.044, 0.02, 0.066, Obj(radius=0.006))
        p.rbox("rail", wood, sx * 0.215, 0.222, -0.005, 0.034, 0.04, 0.38, Obj(radius=0.008))
        p.sweep("stile", wood, [[sx * 0.215, 0.21, -0.182], [sx * 0.215, 0.36, -0.19], [sx * 0.215, 0.5, -0.203]],
            Obj(w=0.034, t=0.026, up=Z))
        # Raked brace between the seat and the back.
        p.sweep("brace", wood, curve([[sx * 0.215, 0.243, -0.085], [sx * 0.215, 0.3, -0.15], [sx * 0.215, 0.42,
            -0.182]], 8), Obj(w=0.02, t=0.014, up=Z))
    p.rbox("rail", wood, 0, 0.222, 0.168, 0.42, 0.04, 0.03, Obj(radius=0.008))
    p.rbox("rail", wood, 0, 0.222, -0.175, 0.42, 0.04, 0.03, Obj(radius=0.008))
    p.rbox("crest", wood, 0, 0.509, -0.204, 0.5, 0.042, 0.026, Obj(radius=0.01))
    p.rbox("backRail", wood, 0, 0.29, -0.186, 0.41, 0.026, 0.02, Obj(radius=0.006))
    for i in range(-2, 2 + 1):
        p.sweep("slat", wood, [[i * 0.075, 0.295, -0.187], [i * 0.075, 0.5, -0.203]], Obj(w=lambda u,
            *_: 0.022 + 0.022 * bump(u, 0.5, 0.22), t=0.012, up=Z, corner=0.5))
    p.cushion("seat", p.cover, [0, 0.229, -0.004], [0.4, 0.022, 0.318], Obj(radius=0.008, crown=-0.006))
    return p.finish(Obj(seat=Obj(y=0.24, z=-0.045, width=0.4, depth=0.34, frontZ=0.168, backPitch=0.06,
        backHeight=0.53), rest=[backRest([0, 0.4, -0.18], 0.36, 0.2, 0.07)], grips=[railGrip([0, 0.509, -0.204], 0.021,
        0.4)]))

FOLDING = chair("egyptian_folding_stool", Obj(form="stool", label="Egyptian folding stool",
    factory="createEgyptianFoldingStool", eraStart=-1550, eraEnd=-1300, culture=["egyptian"], style="new_kingdom",
    status="original", seatY=0.281, dims=Obj(w=0.405, d=0.345, h=0.325, basis="rec", src="MET544795"),
    materials=["ebony", "ivory", "leather", "bronze"], mass=Obj(value=1.9, lo=1.25, hi=2.85, basis="calc",
    src="DESIGN"), src=["MET544795"], body=timber("ebony", Obj(sling=Obj(material="leather"),
    inlay=Obj(material="ivory"), pin=Obj(material="bronze"))),
    note="The seat height under the sitter follows from the sag of the sling and is not recorded."))

def createEgyptianFoldingStool(K=undefined, parent=undefined, opts=undefined, *_):
    """Two crossed ebony frames ending in goose heads that bite the floor bars; it folds flat."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "EgyptianFoldingStool", FOLDING, opts, Obj(wood="ebony", cover="leather"))
    pivotY = 0.158
    foot = 0.15
    railZ = 0.152
    fold = createCrossFold(p, Obj(axis="x", pivotY=pivotY, foot=[[foot + 0.005, 0.0075, 0.0075], [foot - 0.005, 0.0075,
        0.0075]], rail=[railZ, 0.305], sag=0.03, closed=0.09))
    for i, node in pairs(fold.frames):
        at = p.on(node)
        t = -1 if i else 1
        x = 0.158 + 0.009 * t
        for sx in SIDES:
            at.sweep("leg", p.wood, [[sx * x, 0.044 - pivotY, t * (foot - 0.012)], [sx * x, 0, 0], [sx * x,
                0.298 - pivotY, -t * railZ]], Obj(r=lambda u=undefined, *_: 0.0085 + 0.0035 * u, segments=14))
            # Goose head: neck ring, skull and bill gripping the bar.
            at.egg("leg", p.wood, sx * x, 0.04 - pivotY, t * (foot - 0.014), 0.0135, 0.017, 0.0165, 14)
            at.sweep("inlay", p.K.swatch("ivory"), [[sx * x, 0.062 - pivotY, t * (foot - 0.03)], [sx * x,
                0.071 - pivotY, t * (foot - 0.038)]], Obj(r=0.0115, segments=14))
            at.cyl("pin", p.m.bronzeDark, sx * (x + 0.006), 0, 0, 0.0075, 0.03, 12).rotation.z = PI / 2
        at.sweep("floorBar", p.wood, [[-0.2, 0.0125 - pivotY, t * foot], [0.2, 0.0125 - pivotY, t * foot]], Obj(w=0.025,
            t=0.025, corner=0.6, cap=0.006, segments=16))
        # Dished top rail follows the sitter.
        at.sweep("topRail", p.wood, curve([[-0.2, 0.315 - pivotY, -t * railZ], [-0.1, 0.301 - pivotY, -t * railZ], [0,
            0.297 - pivotY, -t * railZ], [0.1, 0.301 - pivotY, -t * railZ], [0.2, 0.315 - pivotY, -t * railZ]], 16),
            Obj(w=0.03, t=0.021, corner=0.8, cap=0.008, segments=16))
        def fn(u=undefined, v=undefined, *_, t=t):
            xx = mix(-0.14, 0.14, u)
            return [xx, 0.004 - 0.03 * (1 - (1 - v) ** 2) + 0.3 * xx * xx, t * railZ * v]
        p.on(fold.halves[i]).shell("sling", p.cover, fn, Obj(nu=10, nv=8, thickness=0.004))
    return p.finish(Obj(seat=Obj(y=0.285, z=0, width=0.3, depth=0.32, frontZ=0.165), grips=[merge(g,
        at=[(1 if i else -1) * 0.18, 0.311, railZ], y=X, z=Z, node=fold.frames[1]) for i,
        g in enumerate(edgeGrips(0.158, 0.302, 0, 0.012, 0.09))], api=Obj(setFold=fold.setFold), info=Obj(folds=True)))

KLISMOS = chair("klismos", Obj(form="frame", label="Klismos", factory="createKlismos", eraStart=-450, eraEnd=-300,
    culture=["greek"], style="classical", status="revival", seatY=0.45, dims=Obj(w=0.622, d=0.772, h=0.911, basis="rec",
    src="MET491766"), materials=["birch", "parchment"], mass=Obj(value=6.4, lo=4.5, hi=9, basis="rec", src="MET491766"),
    src=["MET491766"], body=timber("birch", Obj(seat=Obj(material="parchment", fill=0.35))),
    note="No ancient klismos survives; size and mass are those of a 1937 revival. The seat height is assumed."))

def createKlismos(K, parent, opts=undefined, *_):
    """Sabre legs sweeping fore and aft under a deep curved tablet."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "Klismos", KLISMOS, opts, Obj(wood="walnut", cover="parchment"))
    wood = p.wood
    for sx in SIDES:
        p.level("frontLeg", wood, curve([[sx * 0.205, 0.456, 0.186], [sx * 0.2, 0.36, 0.178], [sx * 0.204, 0.22, 0.2],
            [sx * 0.224, 0.09, 0.276], [sx * 0.25, 0, 0.37]], 22), Obj(w=[0.042, 0.04, 0.033, 0.028, 0.025], t=[0.046,
            0.052, 0.046, 0.038, 0.03], corner=0.45, segments=16))
        p.level("rearLeg", wood, curve([[sx * 0.25, 0, -0.37], [sx * 0.226, 0.1, -0.275], [sx * 0.206, 0.26, -0.2],
            [sx * 0.202, 0.44, -0.186], [sx * 0.206, 0.62, -0.202], [sx * 0.215, 0.805, -0.232]], 28), Obj(w=[0.025,
            0.029, 0.034, 0.04, 0.033, 0.028], t=[0.03, 0.04, 0.048, 0.05, 0.032, 0.022], corner=0.45, segments=16))
        p.rbox("sideRail", wood, sx * 0.204, 0.427, 0, 0.03, 0.046, 0.36, Obj(radius=0.007))
    for z in [0.186, -0.186]:
        p.rbox("rail", wood, 0, 0.427, z, 0.4, 0.046, 0.03, Obj(radius=0.007))
    p.cushion("seat", p.cover, [0, 0.427, 0], [0.38, 0.03, 0.346], Obj(radius=0.012, crown=-0.007))
    R = 0.34
    def fn(u=undefined, v=undefined, *_):
        a = mix(-1.12, 1.12, u)
        reach = 1 - 0.42 * abs(2 * u - 1) ** 3
        y = 0.843 + (v - 0.5) * 0.136 * reach
        return [R * math.sin(a), y, -0.305 + R * (1 - math.cos(a)) - 0.24 * (y - 0.843)]
    p.shell("crest", wood, fn, Obj(nu=36, nv=8, thickness=lambda u, *_: 0.018 - 0.007 * abs(2 * u - 1) ** 2))
    p.sweep("splat", wood, curve([[0, 0.43, -0.186], [0, 0.62, -0.222], [0, 0.82, -0.292]], 10), Obj(w=[0.085, 0.075,
        0.1], t=0.0105, up=Z, corner=0.5))
    return p.finish(Obj(seat=Obj(y=0.45, z=-0.02, width=0.4, depth=0.4, frontZ=0.2, backPitch=0.2, backHeight=0.911),
        rest=[backRest([0, 0.845, -0.29], 0.4, 0.12, 0.24)], grips=[railGrip([0, 0.9, -0.318], 0.016, 0.3)]))

CURULE = chair("iron_curule", Obj(form="stool", label="Iron X-stool of curule type", factory="createIronCurule",
    eraStart=-500, eraEnd=1100, culture=["roman", "byzantine", "european"], style="curule", status="original",
    seatY=0.427, dims=Obj(w=0.625, d=0.45, h=0.53, basis="rec", src="VAM_O380050"), materials=["wroughtIron", "brass",
    "leather"], mass=Obj(value=12.5, lo=8.15, hi=16, basis="calc", src="DESIGN"), src=["VAM_O380050"],
    body=metalwork("wroughtIron", Obj(sling=Obj(material="leather"), knob=Obj(material="brass"))),
    note="Uncertain: the record calls the eleventh-century date of the measured stool a puzzle. Seat height assumed."))

def createIronCurule(K, parent, opts=undefined, *_):
    """Forged S-curved legs crossed front and back, brass knobs and a leather sling; it folds."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "IronCurule", CURULE, opts, Obj(metal="castIron", cover="leather"))
    pivotY = 0.235
    foot = 0.262
    railX = 0.288
    railY = 0.468
    fold = createCrossFold(p, Obj(axis="z", pivotY=pivotY, foot=[[foot + 0.0055, 0.0055, 0.0055], [foot - 0.0055,
        0.0055, 0.0055]], rail=[railX, railY], sag=0.055, closed=0.13))
    for i, node in pairs(fold.frames):
        at = p.on(node)
        t = -1 if i else 1
        for sz in SIDES:
            z = sz * (0.168 + 0.0105 * t)
            path = [[x, y - pivotY, zz] for x, y, zz, *_ in curve([[t * foot, 0.012, z], [t * 0.235, 0.085, z],
                [t * 0.13, 0.165, z], [0, 0.235, z], [-t * 0.145, 0.312, z], [-t * 0.255, 0.4, z], [-t * railX, 0.5,
                z]], 30)]
            at.sweep("leg", p.metal, path, Obj(r=lambda u=undefined, *_: 0.0085 + 0.0022 * bump(u, 0.5, 0.22),
                segments=12))
            at.egg("knob", p.m.brass, -t * railX, 0.512 - pivotY, z, 0.0175, 0.018, 0.0175, 16)
        at.sweep("floorBar", p.metal, [[t * foot, 0.011 - pivotY, -0.225], [t * foot, 0.011 - pivotY, 0.225]],
            Obj(w=0.022, t=0.022, corner=0.5, cap=0.006))
        at.sweep("topRail", p.metal, [[-t * railX, railY - pivotY, -0.2], [-t * railX, railY - pivotY, 0.2]],
            Obj(r=0.0085, segments=12))
        at.cyl("knob", p.m.brass, 0, 0, (0.168 + 0.006) * t, 0.016, 0.03, 16).rotation.x = PI / 2
        p.on(fold.halves[i]).shell("sling", p.cover, lambda u=undefined, v=undefined, *_, t=t: [t * railX * v,
            0.0115 - 0.055 * (1 - (1 - v) ** 2), mix(-0.155, 0.155, u) * t], Obj(nu=10, nv=10, thickness=0.005))
    return p.finish(Obj(seat=Obj(y=0.425, z=0, width=0.5, depth=0.32, frontZ=0.16, armHeight=None),
        grips=[Obj(name="right" if i else "left", node=fold.frames[0 if i else 1], at=[(-1 if i else 1) * railX, railY,
        0], y=Z, z=[-1 if i else 1, 0, 0], radius=0.0125, length=0.28, hands=1, role="support",
        handPose="handle_grip") for i in [1, 0]], api=Obj(setFold=fold.setFold), info=Obj(folds=True)))

# ── Medieval and early modern ────────────────────────────────────────────────
HORSESHOE = chair("horseshoe_folding", Obj(form="frame", label="Chinese horseshoe-back folding chair",
    factory="createHorseshoeFoldingChair", eraStart=1200, eraEnd=1644, culture=["chinese"], style="jiaoyi",
    status="original", seatY=0.455, dims=Obj(w=0.664, d=0.432, h=0.965, basis="rec", src="MET56375", range=Obj(w=[0.58,
    0.74], d=[0.38, 0.6], h=[0.84, 1.08])), materials=["elm", "rattan", "brass"], mass=Obj(value=4.8, lo=4, hi=11.3,
    basis="est", src="OPEN_FRAME_BULK"), src=["MET56375"], body=timber("elm", Obj(sling=Obj(material="rattan"),
    mount=Obj(material="brass", fill=0.3))),
    note="Seat height assumed. The timber under the lacquer is not named in the record; elm is assumed."))

def createHorseshoeFoldingChair(K=undefined, parent=undefined, opts=undefined, *_):
    """One unbroken curve carries crest and arms above crossed legs; the frame folds front to back."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "HorseshoeFoldingChair", HORSESHOE, opts, Obj(wood="mahogany", cover="linen"))
    pivotY = 0.232
    foot = 0.196
    railZ = 0.196
    fold = createCrossFold(p, Obj(axis="x", pivotY=pivotY, foot=[[foot + 0.0075, 0.0075, 0.0075], [foot - 0.0075,
        0.0075, 0.0075]], rail=[railZ, 0.462], sag=0.028, closed=0.12))
    # Frame A stands on the front bar, crosses back to the rear rail and carries the back.
    a = p.on(fold.frames[0])
    b = p.on(fold.frames[1])
    def rel(list_, *_):
        return [[x, y - pivotY, z] for x, y, z, *_ in list_]
    for sx in SIDES:
        a.sweep("leg", p.wood, rel(curve([[sx * 0.248, 0.016, foot], [sx * 0.248, 0.24, -0.004], [sx * 0.248, 0.44,
            -0.18], [sx * 0.25, 0.53, -0.205], [sx * 0.27, 0.63, -0.166], [sx * 0.299, 0.742, -0.078]], 30)),
            Obj(r=lambda u=undefined, *_: mix(0.0165, 0.0125, u), segments=14))
        b.sweep("leg", p.wood, rel([[sx * 0.216, 0.016, -foot], [sx * 0.216, 0.232, 0], [sx * 0.216, 0.455, railZ]]),
            Obj(r=0.0165, segments=14))
        a.cyl("mount", p.m.brass, sx * 0.232, 0, 0, 0.022, 0.066, 16).rotation.z = PI / 2
        # Hand end of the arm curls outward.
        a.egg("crest", p.wood, sx * 0.31, 0.7 - pivotY, 0.14, 0.021, 0.018, 0.024, 14)
    a.sweep("floorBar", p.wood, rel([[-0.3, 0.015, foot], [0.3, 0.015, foot]]), Obj(w=0.03, t=0.03, corner=0.5,
        cap=0.006))
    b.sweep("floorBar", p.wood, rel([[-0.27, 0.015, -foot], [0.27, 0.015, -foot]]), Obj(w=0.03, t=0.03, corner=0.5,
        cap=0.006))
    a.sweep("rail", p.wood, rel([[-0.248, 0.462, -railZ], [0.248, 0.462, -railZ]]), Obj(w=0.032, t=0.03, corner=0.5))
    b.sweep("rail", p.wood, rel([[-0.29, 0.462, railZ], [0.29, 0.462, railZ]]), Obj(w=0.034, t=0.032, corner=0.5,
        cap=0.008))
    # Low footboard set across the front legs, bound in brass.
    a.rbox("footboard", p.wood, 0, 0.075 - pivotY, 0.183, 0.468, 0.018, 0.082, Obj(radius=0.006))
    a.rbox("mount", p.m.brass, 0, 0.0865 - pivotY, 0.183, 0.2, 0.006, 0.056, Obj(radius=0.003))
    crest = curve([[-0.312, 0.7, 0.14], [-0.318, 0.705, 0.03], [-0.3, 0.745, -0.085], [-0.225, 0.84, -0.176], [-0.115,
        0.92, -0.212], [0, 0.95, -0.22], [0.115, 0.92, -0.212], [0.225, 0.84, -0.176], [0.3, 0.745, -0.085], [0.318,
        0.705, 0.03], [0.312, 0.7, 0.14]], 60)
    a.sweep("crest", p.wood, rel(crest), Obj(r=lambda u=undefined, *_: 0.0145 + 0.002 * bump(u, 0.5, 0.3), segments=16))
    def fn(u=undefined, v=undefined, *_):
        z = curveAt([[-0.2, 0.462], [-0.222, 0.58], [-0.196, 0.7], [-0.194, 0.82], [-0.22, 0.948]], v)
        return [mix(-0.07, 0.07, u) * (1 - 0.1 * v), z[1] - pivotY, z[0]]
    a.shell("splat", p.wood, fn, Obj(nu=4, nv=22, thickness=0.011))
    for i, node in pairs(fold.halves):
        t = -1 if i else 1
        p.on(node).shell("sling", p.cover, lambda u=undefined, v=undefined, *_, t=t: [mix(-0.2, 0.2, u),
            0.0175 - 0.028 * (1 - (1 - v) ** 2), t * railZ * v], Obj(nu=10, nv=8, thickness=0.006))
    return p.finish(Obj(seat=Obj(y=0.45, z=-0.03, width=0.44, depth=0.4, frontZ=0.21, backPitch=0.1, backHeight=0.965,
        armHeight=0.72), rest=[*[armRest([sx * 0.317, 0.72, 0.03], 0.03, 0.24, "forearm",
        fold.frames[0]) for sx in SIDES], backRest([0, 0.74, -0.19], 0.14, 0.4, 0.03, "back", fold.frames[0]),
        footRest([0, 0.09, 0.183], 0.2, 0.056, fold.frames[0])], grips=[railGrip([0, 0.95, -0.22], 0.0165, 0.3,
        fold.frames[0])], api=Obj(setFold=fold.setFold), info=Obj(folds=True)))

SAVONAROLA = chair("savonarola", Obj(form="frame", label="Savonarola chair", factory="createSavonarola", eraStart=1450,
    eraEnd=1550, culture=["italian"], style="renaissance", status="original", seatY=0.421, dims=Obj(w=0.64, d=0.49,
    h=0.818, basis="rec", src="MET460830"), materials=["walnut"], mass=Obj(value=9.55, lo=3.7, hi=10.5, basis="est",
    src="OPEN_FRAME_BULK"), src=["MET460830"], body=timber("walnut"),
    note="Seat height assumed. Folding is left out: the plank back has to be lifted off first."))

def createSavonarola(K, parent, opts=undefined, *_):
    """Ranks of interleaved S-curved slats, crossing below the seat and rising into the arms."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "Savonarola", SAVONAROLA, opts, Obj(wood="walnut"))
    wood = p.wood
    count = 6
    for t in SIDES:
        for i in range(count):
            z = -0.168 + i * 0.067 + (0 if t > 0 else 0.0335) - 0.016
            p.sweep("slat", wood, curve([[t * 0.255, 0.03, z], [t * 0.243, 0.125, z], [t * 0.165, 0.215, z], [0, 0.283,
                z], [-t * 0.165, 0.352, z], [-t * 0.262, 0.455, z], [-t * 0.282, 0.6, z]], 26), Obj(w=0.0275, t=0.0215,
                up=Z, corner=0.3))
        p.sweep("floorBar", wood, [[t * 0.255, 0.02, -0.235], [t * 0.255, 0.02, 0.24]], Obj(w=0.05, t=0.04, corner=0.35,
            cap=0.012))
        # Arms roll over at the front.
        p.sweep("arm", wood, curve([[t * 0.285, 0.612, -0.225], [t * 0.285, 0.612, 0.05], [t * 0.285, 0.608, 0.19],
            [t * 0.285, 0.59, 0.232]], 16), Obj(w=0.066, t=0.034, corner=0.6, cap=0.012))
    p.rbox("seat", wood, 0, 0.412, -0.005, 0.44, 0.018, 0.38, Obj(radius=0.006))
    crest = mirrored([[0.29, 0.6], [0.29, 0.765], [0.24, 0.777], [0.17, 0.77], [0.1, 0.8], [0.05, 0.818]])
    p.board("back", wood, crest, -0.222, 0.024)
    p.lathe("back", wood, [[0, 0], [0.044, 0], [0.05, 0.004], [0.04, 0.01], [0, 0.012]], 0, 0.71, -0.21,
        28).rotation.x = PI / 2
    return p.finish(Obj(seat=Obj(y=0.421, z=-0.045, width=0.44, depth=0.38, frontZ=0.185, backPitch=0, backHeight=0.818,
        armHeight=0.629), rest=[*armRests([0.285, 0.629, 0.02], 0.05, 0.36), backRest([0.12, 0.7, -0.21], 0.5, 0.15,
        0)], grips=[railGrip([0, 0.806, -0.222], 0.014, 0.12)]))

GLASTONBURY = chair("glastonbury", Obj(form="frame", label="Glastonbury chair", factory="createGlastonbury",
    eraStart=1530, eraEnd=1600, culture=["english"], style="tudor", status="original", seatY=0.455, dims=Obj(w=0.605,
    d=0.61, h=1.05, basis="rec", src="VAM_O60628"), materials=["oak"], mass=Obj(value=10.5, lo=5.6, hi=10.9,
    basis="est", src="OPEN_FRAME_BULK"), src=["VAM_O60628"], body=timber("oak")))

def createGlastonbury(K=undefined, parent=undefined, opts=undefined, *_):
    """Plank chair on pegged X-frames, with arms that dip like a bent elbow."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "Glastonbury", GLASTONBURY, opts, Obj(wood="oak"))
    wood = p.wood
    for sx in SIDES:
        p.sweep("leg", wood, [[sx * 0.235, 0.028, 0.255], [sx * 0.235, 0.42, -0.2]], Obj(w=0.022, t=0.048, corner=0.3))
        p.sweep("leg", wood, [[sx * 0.262, 0.028, -0.25], [sx * 0.262, 0.44, 0.215]], Obj(w=0.022, t=0.048, corner=0.3))
        for x, z in [[0.235, 0.258], [0.262, -0.255]]:
            p.rbox("foot", wood, sx * x, 0.018, z, 0.034, 0.036, 0.086, Obj(radius=0.008))
        # Elbowed arm: front post, dipped forearm, then up to the back.
        p.sweep("arm", wood, curve([[sx * 0.284, 0.415, 0.232], [sx * 0.284, 0.53, 0.246], [sx * 0.284, 0.626, 0.215],
            [sx * 0.284, 0.6, 0.06], [sx * 0.28, 0.655, -0.1], [sx * 0.272, 0.79, -0.262]], 28), Obj(w=lambda u,
            *_: 0.046 + 0.014 * bump(u, 0.42, 0.16), t=0.034, corner=0.4, cap=0.01, up=X))
        for y, z in [[0.236, 0.008], [0.43, 0.22], [0.768, -0.24]]:
            p.cyl("peg", wood, sx * 0.286, y, z, 0.013, 0.032, 12).rotation.z = PI / 2
    p.rbox("seat", wood, 0, 0.446, -0.005, 0.5, 0.018, 0.41, Obj(radius=0.006))
    p.rbox("seatRail", wood, 0, 0.415, 0.19, 0.5, 0.036, 0.026, Obj(radius=0.005))
    p.rod("stretcher", wood, [-0.27, 0.234, 0.004], [0.27, 0.234, 0.004], 0.014, 14)
    # Panelled back leaning on the rear legs.
    back = p.fixedGroup("backFrame", 0, 0.43, -0.19)
    back.rotation.x = -0.17
    at = p.on(back)
    for sx in SIDES:
        at.rbox("stile", wood, sx * 0.212, 0.305, 0, 0.05, 0.61, 0.022, Obj(radius=0.005))
    at.board("back", wood, mirrored([[0.24, 0.55], [0.24, 0.602], [0.15, 0.612], [0.09, 0.625], [0.03, 0.628]]), 0,
        0.026)
    at.rbox("stile", wood, 0, 0.06, 0, 0.38, 0.07, 0.026, Obj(radius=0.005))
    at.rbox("panel", wood, 0, 0.325, -0.002, 0.38, 0.47, 0.009, Obj(radius=0.003))
    at.board("panel", wood, [[0, 0.21], [0.085, 0.33], [0, 0.45], [-0.085, 0.33]], 0.0045, 0.01)
    return p.finish(Obj(seat=Obj(y=0.455, z=-0.045, width=0.48, depth=0.41, frontZ=0.2, backPitch=0.17, backHeight=1.05,
        armHeight=0.635), rest=[*[armRest([sx * 0.284, 0.628, 0.08], 0.034, 0.16) for sx in SIDES], backRest([0.13,
        0.72, -0.24], 0.36, 0.4, 0.17)], grips=[railGrip([0, 1.03, -0.292], 0.016, 0.24)]))

WINDSOR = chair("windsor_comb", Obj(form="frame", label="Comb-back Windsor armchair", factory="createWindsor",
    eraStart=1720, eraEnd=1840, culture=["english", "american"], style="windsor", status="original", seatY=0.41,
    dims=Obj(w=0.68, d=0.63, h=1.08, basis="rec", src="VAM_O52933"), materials=["elm", "ashWood"], mass=Obj(value=8,
    lo=6.7, hi=13, basis="est", src="OPEN_FRAME_BULK"), src=["VAM_O52933", "MET692598"], body=timber("elm",
    Obj(leg=Obj(material="ashWood"), stretcher=Obj(material="ashWood"), bow=Obj(material="ashWood"),
    spindle=Obj(material="ashWood"), comb=Obj(material="ashWood"))),
    note="A second recorded example has its seat at 0.457 m."))

def createWindsor(K=undefined, parent=undefined, opts=undefined, *_):
    """Saddled plank seat with everything socketed into it: splayed legs, spindles, bow and comb."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "Windsor", WINDSOR, opts, Obj(wood="walnut"))
    wood = p.wood
    def bend(item=undefined, *_):
        x, y, z = take(item, 3)
        zn = z / 0.215
        wide = 1 - 0.2 * max(0, -zn) ** 2 - 0.06 * max(0, zn) ** 4
        deep = 1 - 0.32 * min(1, abs(x) / 0.265) ** 3
        top = max(0, (y - 0.37) / 0.05)
        dish = 0.017 * top * (bump(abs(x), 0.1, 0.085) * bump(z, -0.025, 0.12))
        return [x * wide, y - dish, z * (deep if z < 0 else 1 - 0.1 * (abs(x) / 0.265) ** 2)]
    p.cushion("seat", wood, [0, 0.37, 0], [0.53, 0.05, 0.43], Obj(radius=0.016, crown=0, detail=4, bend=bend))
    legForm = [[0.0125, 0], [0.0155, 0.12], [0.022, 0.42], [0.0165, 0.6], [0.021, 0.63], [0.0165, 0.66], [0.024, 0.8],
        [0.018, 0.94], [0.016, 1]]
    feet = Obj(front=[0.262, 0.262, 0.17, 0.13], rear=[0.232, -0.272, 0.14, -0.125])
    for sx in SIDES:
        for x, z, tx, tz, *_ in values(feet):
            p.turned("leg", wood, [sx * x, 0, z], [sx * tx, 0.385, tz], legForm, 16)
        def at(f=undefined, y=undefined, *_):
            return [sx * mix(f[0], f[2], y / 0.385), y, mix(f[1], f[3], y / 0.385)]
        p.sweep("stretcher", wood, [at(feet.front, 0.155), at(feet.rear, 0.155)], Obj(r=lambda u=undefined,
            *_: 0.0095 + 0.0075 * bump(u, 0.5, 0.2), segments=12))
        # Arm stump, leaning out to the bow.
        p.turned("spindle", wood, [sx * 0.215, 0.405, 0.095], [sx * 0.292, 0.652, 0.125], [[0.011, 0], [0.018, 0.35],
            [0.011, 0.5], [0.0155, 0.72], [0.01, 1]], 12)
        for x0, z0, a in [[0.216, -0.02, 1.42], [0.195, -0.09, 1.08]]:
            p.sweep("spindle", wood, [[sx * x0, 0.405, z0], [sx * 0.305 * math.sin(a), 0.655,
                0.02 - 0.272 * math.cos(a)]], Obj(r=0.0062, segments=10))
    p.sweep("stretcher", wood, [[-0.215, 0.155, -0.002], [0.215, 0.155, -0.002]], Obj(r=lambda u=undefined,
        *_: 0.0095 + 0.0085 * bump(u, 0.5, 0.18), segments=12))
    p.sweep("bow", wood, curve([[-0.322, 0.66, 0.2], [-0.306, 0.66, 0.03], [-0.262, 0.66, -0.12], [-0.15, 0.66, -0.222],
        [0, 0.66, -0.252], [0.15, 0.66, -0.222], [0.262, 0.66, -0.12], [0.306, 0.66, 0.03], [0.322, 0.66, 0.2]], 48),
        Obj(w=lambda u, *_: 0.034 + 0.022 * max(0, abs(2 * u - 1) - 0.72) / 0.28, t=0.019, corner=0.5, cap=0.014))
    for i in range(-3, 3 + 1):
        b = 0.05 * i
        c = 0.0625 * i
        p.sweep("spindle", wood, [[b * 0.9, 0.4, -0.178 + 0.012 * abs(i) * 0.5], [b * 1.12, 0.66,
            -0.25 + 0.0055 * i * i * 0.9], [c, 1.03, -0.347 + 0.0028 * i * i]], Obj(r=lambda u=undefined,
            *_: 0.0068 - 0.0014 * abs(2 * u - 1), segments=10))
    def fn(u=undefined, v=undefined, *_):
        s = 2 * u - 1
        x = 0.245 * s
        top = 1.076 - 0.012 * s * s + 0.016 * bump(abs(s), 0.93, 0.12)
        y = mix(1.004 + 0.008 * s * s, top, v)
        return [x, y, -0.352 + 0.5 * x * x - 0.24 * (y - 1.04)]
    p.shell("comb", wood, fn, Obj(nu=30, nv=4, thickness=0.016))
    return p.finish(Obj(seat=Obj(y=0.405, z=-0.035, width=0.48, depth=0.42, frontZ=0.21, backPitch=0.24,
        backHeight=1.08, armHeight=0.67), rest=[*armRests([0.316, 0.67, 0.12], 0.045, 0.2), backRest([0, 1.04, -0.34],
        0.4, 0.07, 0.24, "head")], grips=[railGrip([0, 1.04, -0.352], 0.034, 0.36)]))

CHIPPENDALE = chair("chippendale", Obj(form="frame", label="Side chair of Chippendale type",
    factory="createChippendale", eraStart=1750, eraEnd=1790, culture=["english", "american"], style="rococo",
    status="original", seatY=0.452, dims=Obj(w=0.584, d=0.495, h=1.003, basis="rec", src="MET203749"),
    materials=["mahogany", "wool"], mass=Obj(value=5.5, lo=4.2, hi=8.2, basis="est", src="OPEN_FRAME_BULK"),
    src=["MET203749"], body=timber("mahogany", Obj(seat=Obj(density=140))), note="Seat height assumed."))

def createChippendale(K, parent, opts=undefined, *_):
    """Serpentine crest with ears, pierced vase splat, cabriole legs on ball feet, drop-in seat."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "Chippendale", CHIPPENDALE, opts, Obj(wood="mahogany", cover="velvet"))
    wood = p.wood
    for sx in SIDES:
        p.level("leg", wood, curve([[sx * 0.246, 0.425, 0.188], [sx * 0.256, 0.365, 0.206], [sx * 0.252, 0.27, 0.202],
            [sx * 0.238, 0.15, 0.184], [sx * 0.238, 0.07, 0.186], [sx * 0.247, 0.034, 0.2]], 26), Obj(w=[0.062, 0.066,
            0.045, 0.032, 0.027, 0.036], t=[0.062, 0.066, 0.045, 0.032, 0.027, 0.04], corner=0.75, segments=20))
        p.egg("leg", wood, sx * 0.249, 0.027, 0.206, 0.0335, 0.027, 0.0355, 18)
        p.level("leg", wood, curve([[sx * 0.198, 0, -0.246], [sx * 0.197, 0.2, -0.212], [sx * 0.196, 0.42, -0.192],
            [sx * 0.198, 0.6, -0.202], [sx * 0.215, 0.8, -0.228], [sx * 0.232, 0.94, -0.25]], 26), Obj(w=[0.03, 0.034,
            0.04, 0.034, 0.03, 0.032], t=[0.036, 0.036, 0.04, 0.03, 0.024, 0.022], corner=0.4, segments=16))
        p.sweep("rail", wood, [[sx * 0.246, 0.396, 0.185], [sx * 0.196, 0.396, -0.19]], Obj(w=0.026, t=0.062,
            corner=0.2))
    p.sweep("rail", wood, [[-0.246, 0.396, 0.197], [0.246, 0.396, 0.197]], Obj(w=0.026, t=0.062, corner=0.2))
    p.sweep("rail", wood, [[-0.196, 0.4, -0.194], [0.196, 0.4, -0.194]], Obj(w=0.026, t=0.07, corner=0.2))
    # Slip seat narrowing toward the back.
    def bend(item=undefined, *_):
        x, y, z = take(item, 3)
        return [x * (0.89 + 0.6 * z), y, z]
    p.cushion("seat", p.cover, [0, 0.41, 0], [0.47, 0.03, 0.37], Obj(radius=0.014, crown=0.012, bend=bend))
    back = p.fixedGroup("backFrame", 0, 0.42, -0.19)
    back.rotation.x = -0.118
    at = p.on(back)
    at.board("crest", wood, outline(mirrored([[0.03, 0.506], [0.1, 0.512], [0.17, 0.52], [0.228, 0.513], [0.264, 0.523],
        [0.286, 0.551], [0.276, 0.573], [0.24, 0.561], [0.18, 0.564], [0.11, 0.578], [0.05, 0.583], [0.018, 0.579]]),
        110), 0.004, 0.026, [], 0.005)
    def slot(x, y=undefined, w=undefined, h=undefined, lean=0):
        def fn(_, i):
            a = i / 10 * 2 * PI
            return [x + w * math.cos(a) + lean * math.sin(a), y + h * math.sin(a)]
        return outline([fn(undefined, i) for i in range(10)], 18)
    at.board("splat", wood, mirrored(curve([[a, b, 0] for a, b in [[0.064, 0], [0.056, 0.05], [0.036, 0.11], [0.042,
        0.17], [0.078, 0.26], [0.092, 0.35], [0.08, 0.44], [0.09, 0.53]]], 28)), 0, 0.013, [slot(0, 0.13, 0.012, 0.055),
        slot(0, 0.36, 0.019, 0.1), slot(-0.048, 0.33, 0.014, 0.075, 0.012), slot(0.048, 0.33, 0.014, 0.075, -0.012),
        slot(0, 0.225, 0.03, 0.017)], 0.003)
    return p.finish(Obj(seat=Obj(y=0.45, z=-0.02, width=0.46, depth=0.39, frontZ=0.2, backPitch=0.118,
        backHeight=1.003), rest=[backRest([0.07, 0.78, -0.225], 0.17, 0.3, 0.118)], grips=[railGrip([0, 0.985, -0.254],
        0.017, 0.24)]))

# ── Vernacular ───────────────────────────────────────────────────────────────
SHAKER = chair("shaker_dining", Obj(form="frame", label="Shaker low-back dining chair", factory="createShakerChair",
    eraStart=1830, eraEnd=1870, culture=["american"], style="shaker", status="original", seatY=0.424, dims=Obj(w=0.438,
    d=0.311, h=0.66, basis="rec", src="MET1866", range=Obj(w=[0.38, 0.5], d=[0.3, 0.4], h=[0.58, 0.74])),
    materials=["maple", "cotton"], mass=Obj(value=2.2, lo=1.3, hi=3.7, basis="est", src="OPEN_FRAME_BULK"),
    src=["MET1866"], body=timber("maple", Obj(seat=Obj(material="cotton", fill=0.5))),
    note="Seat height assumed. The back stays below a table top so the chair can be pushed in."))

def createShakerChair(K=undefined, parent=undefined, opts=undefined, *_):
    """Slim turned posts, taped seat, and a back just two slats high."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "ShakerChair", SHAKER, opts, Obj(wood="oak", cover="slate"))
    wood = p.wood
    for sx in SIDES:
        p.turned("post", wood, [sx * 0.203, 0, 0.138], [sx * 0.203, 0.425, 0.138], [[0.0125, 0], [0.0155, 0.12], [0.016,
            0.9], [0.0135, 1]], 14)
        p.level("post", wood, [[sx * 0.182, 0, -0.139], [sx * 0.182, 0.42, -0.124], [sx * 0.182, 0.622, -0.139]],
            Obj(w=0.031, t=0.031, corner=0.98, segments=16))
        p.lathe("post", wood, [[0, 0], [0.0145, 0], [0.008, 0.007], [0.0125, 0.019], [0.0095, 0.031], [0, 0.038]],
            sx * 0.182, 0.62, -0.139, 14)
        for y in [0.16, 0.29]:
            p.sweep("rung", wood, [[sx * 0.203, y, 0.138], [sx * 0.182, y, -0.133]], Obj(r=lambda u=undefined,
                *_: 0.0068 + 0.0018 * bump(u, 0.5, 0.3), segments=10))
    for y in [0.18, 0.31]:
        p.sweep("rung", wood, [[-0.203, y, 0.138], [0.203, y, 0.138]], Obj(r=lambda u=undefined,
            *_: 0.0072 + 0.002 * bump(u, 0.5, 0.3), segments=10))
    p.sweep("rung", wood, [[-0.182, 0.2, -0.132], [0.182, 0.2, -0.132]], Obj(r=0.0078, segments=10))
    for y_2, h in [[0.5, 0.046], [0.587, 0.05]]:
        def fn(u=undefined, v=undefined, *_, y_2=y_2, h=h):
            s = 2 * u - 1
            return [0.182 * s, y_2 + (v - 0.5) * h + (0.009 * (1 - s * s) if v > 0.5 else 0), mix(-0.13, -0.137,
                (y_2 - 0.42) / 0.2) - 0.018 * (1 - s * s)]
        p.shell("slat", wood, fn, Obj(nu=16, nv=4, thickness=0.008))
    def bend(item=undefined, *_):
        x, y, z = take(item, 3)
        return [x * (0.98 + 0.19 * z), y, z]
    p.cushion("seat", p.cover, [0, 0.396, 0.002], [0.4, 0.034, 0.284], Obj(radius=0.016, crown=-0.006, bend=bend))
    return p.finish(Obj(seat=Obj(y=0.425, z=-0.01, width=0.4, depth=0.29, frontZ=0.146, backPitch=0.07,
        backHeight=0.66), rest=[backRest([0, 0.592, -0.145], 0.34, 0.05, 0.07)], grips=[railGrip([0, 0.605, -0.153],
        0.013, 0.3)]))

ROCKER_RADIUS = 1.08
ROCKER = chair("ladder_rocker", Obj(form="frame", label="Ladder-back rocking chair", factory="createLadderRocker",
    eraStart=1790, eraEnd=None, culture=["american"], style="shaker", status="reconstruction", seatY=0.403,
    dims=Obj(w=0.59, d=0.76, h=1.14, basis="calc", src="DESIGN"), materials=["maple", "cotton"], mass=Obj(value=5.9,
    lo=3.85, hi=8.85, basis="calc", src="DESIGN"), src=["DESIGN"], body=timber("maple", Obj(seat=Obj(material="cotton",
    fill=0.5))),
    note="A composite form: no measured rocking chair was available. The rocking period follows from the measured body."))

def createLadderRocker(K=undefined, parent=undefined, opts=undefined, *_):
    """Four-slat ladder back with mushroom-capped arms on long circular runners."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "LadderRocker", ROCKER, opts, Obj(wood="mahogany", cover="umber"))
    wood = p.wood
    R = ROCKER_RADIUS
    zc = -0.03
    node = p.moving("rocker")
    at = p.on(node)
    def runner(z):
        return R - math.sqrt(R * R - (z - zc) ** 2)
    for sx in SIDES:
        x = sx * 0.258
        at.sweep("runner", wood, arc([x, R, zc], [0, -1, 0], Z, R - 0.021, -0.355, 0.345, 30), Obj(w=0.019, t=0.042,
            corner=0.35, cap=0.02))
        at.level("post", wood, [[x, runner(0.19) + 0.03, 0.19], [x, 0.4, 0.2], [x, 0.6, 0.2]], Obj(w=0.034, t=0.034,
            corner=0.98, segments=16))
        at.lathe("post", wood, [[0, 0], [0.012, 0], [0.034, 0.008], [0.03, 0.02], [0, 0.027]], x, 0.612, 0.2, 18)
        # The back posts lean with the slats, whose ends are let into them.
        at.level("post", wood, [[sx * 0.232, runner(-0.2) + 0.03, -0.2], [sx * 0.232, 0.4, -0.196], [sx * 0.232, 0.55,
            -0.2275], [sx * 0.232, 1.1, -0.3675]], Obj(w=0.034, t=0.034, corner=0.98, segments=16))
        at.lathe("post", wood, [[0, 0], [0.016, 0], [0.009, 0.008], [0.0155, 0.022], [0.01, 0.036], [0, 0.042]],
            sx * 0.232, 1.098, -0.368, 14)
        at.sweep("arm", wood, curve([[sx * 0.232, 0.62, -0.242], [sx * 0.26, 0.624, -0.05], [x, 0.61, 0.215]], 14),
            Obj(w=lambda u, *_: 0.03 + 0.034 * bump(u, 0.75, 0.28), t=0.018, corner=0.6, cap=0.01))
        for y in [0.17, 0.29]:
            at.sweep("rung", wood, [[x, y, 0.193], [sx * 0.232, y, -0.196]], Obj(r=0.0088, segments=10))
    for y in [0.18, 0.3]:
        at.sweep("rung", wood, [[-0.258, y, 0.194], [0.258, y, 0.194]], Obj(r=0.0092, segments=10))
    at.sweep("rung", wood, [[-0.232, 0.22, -0.197], [0.232, 0.22, -0.197]], Obj(r=0.0088, segments=10))
    for i in range(4):
        y_2 = 0.54 + i * 0.15
        z = -0.196 - 0.21 * (y_2 - 0.4) - 0.02 * i / 3
        def fn(u=undefined, v=undefined, *_, y_2=y_2, i=i, z=z):
            s = 2 * u - 1
            return [0.232 * s, y_2 + (v - 0.5) * (0.062 + 0.006 * i) + (0.012 * (1 - s * s) if v > 0.5 else 0),
                z - 0.026 * (1 - s * s) - 0.2 * (v - 0.5) * 0.06]
        at.shell("slat", wood, fn, Obj(nu=16, nv=4, thickness=0.008))
    def bend(item=undefined, *_):
        x, y, z = take(item, 3)
        return [x * (0.98 + 0.13 * z), y, z]
    at.cushion("seat", p.cover, [0, 0.376, 0], [0.49, 0.034, 0.41], Obj(radius=0.016, crown=-0.008, bend=bend))
    # A rocker overturns only at the runner tips, so they bound its support.
    tip = [-0.375, 0.362]
    piece = p.finish(Obj(seat=Obj(node=node, y=0.4, z=-0.06, width=0.48, depth=0.42, frontZ=0.205, backPitch=0.2,
        backHeight=1.14, armHeight=0.63), rest=[*[armRest([sx * 0.26, 0.63, 0.06], 0.05, 0.3, "forearm",
        node) for sx in SIDES], backRest([0, 0.85, -0.3], 0.38, 0.08, 0.2, "back", node)], grips=[railGrip([0, 1.02,
        -0.36], 0.02, 0.34, node)], support=[[-0.267, tip[0]], [0.267, tip[0]], [0.267, tip[1]], [-0.267, tip[1]]],
        api=Obj(setRock=createRocker(node, R * p.s, zc * p.s))))
    body = piece.userData.nx.physics
    src = piece.userData.info
    seatY, sitZ = src.seatY, src.sitZ
    empty = rockingMotion(body, R * p.s, zc * p.s)
    seated = rockingMotion(withSitter(body, Obj(seatY=seatY, z=sitZ)), R * p.s, zc * p.s)
    assign(piece.userData.info, Obj(runnerRadius=R * p.s, runnerZ=zc * p.s, rockPeriod=empty.period,
        rockPeriodSeated=seated.period, rockLimit=0.2))
    return piece

MILKING = chair("milking_stool", Obj(form="stool", label="Three-legged milking stool", factory="createMilkingStool",
    eraStart=1500, eraEnd=None, culture=["european"], style="vernacular", status="reconstruction", seatY=0.293,
    dims=Obj(w=0.32, d=0.32, h=0.3, basis="calc", src="DESIGN"), materials=["elm", "ashWood"], mass=Obj(value=2.15,
    lo=1.4, hi=3.25, basis="calc", src="DESIGN"), src=["DESIGN"], body=timber("elm", Obj(leg=Obj(material="ashWood"))),
    note="A composite form without a measured original. Three legs stand firm on any floor."))

def createMilkingStool(K, parent, opts=undefined, *_):
    """Thick round slab on three splayed pegs."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "MilkingStool", MILKING, opts, Obj(wood="pine"))
    p.lathe("seat", p.wood, [[0, 0.25], [0.128, 0.25], [0.142, 0.258], [0.146, 0.276], [0.138, 0.295], [0.12, 0.3],
        [0.06, 0.296], [0, 0.293]], 0, 0, 0, 36)
    for i in range(3):
        a = PI / 2 + i * 2 * PI / 3
        c, s = math.cos(a), math.sin(a)
        p.turned("leg", p.wood, [c * 0.162, 0, s * 0.162], [c * 0.088, 0.262, s * 0.088], [[0.0145, 0], [0.018, 0.3],
            [0.0185, 0.75], [0.0145, 1]], 14)
    return p.finish(Obj(seat=Obj(y=0.293, z=0, width=0.28, depth=0.28, frontZ=0.14), grips=edgeGrips(0.14, 0.275, 0,
        0.022, 0.12)))

ASESEDWA = chair("asesedwa", Obj(form="stool", label="Asante asesedwa stool", factory="createAsesedwa", eraStart=1700,
    eraEnd=None, culture=["asante", "akan"], style="prestige", status="original", seatY=0.292, dims=Obj(w=0.533,
    d=0.248, h=0.371, basis="rec", src="MET312457"), materials=["mahogany", "silver"], mass=Obj(value=6.05, lo=3.95,
    hi=9.1, basis="calc", src="DESIGN"), src=["MET312457"], body=timber("mahogany", Obj(inlay=Obj(material="silver",
    fill=0.05))),
    note="Carved from one block. The registry lacks the light carving woods of the region, so mahogany stands in. Seat height assumed."))

def createAsesedwa(K=undefined, parent=undefined, opts=undefined, *_):
    """Crescent seat carried on an openwork drum and four flat corner posts, all cut from one block."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "Asesedwa", ASESEDWA, opts, Obj(wood="oak"))
    wood = p.wood
    depth = 0.244
    # Seat and base in elevation: a lens-shaped crescent with upright ends, and a slab hollowed on top.
    def sweepOf(points, n=24):
        return [[x, y] for x, y, *_ in curve([[x, y, 0] for x, y, *_ in points], n)]
    crown = sweepOf([[0.2665, 0.371], [0.2, 0.33], [0.11, 0.302], [0, 0.292], [-0.11, 0.302], [-0.2, 0.33], [-0.2665,
        0.371]])
    p.board("seat", wood, [*sweepOf([[-0.2665, 0.35], [-0.2, 0.302], [-0.11, 0.263], [0, 0.248], [0.11, 0.263], [0.2,
        0.302], [0.2665, 0.35]]), *crown], 0, depth, [], 0.005)
    p.board("base", wood, [[-0.215, 0], [0.215, 0], *sweepOf([[0.215, 0.034], [0.16, 0.03], [0.08, 0.026], [0, 0.025],
        [-0.08, 0.026], [-0.16, 0.03], [-0.215, 0.034]])], 0, depth, [], 0.005)
    # Drum: three plain bands, and between them two tiers of lozenges left by crossing bars.
    R = 0.064
    def band(y0, y1=undefined, r=undefined, *_):
        if r is undefined:
            r = R
        return p.lathe("column", wood, [[0, y0], [r + 0.007, y0], [r + 0.007, y1], [0, y1]], 0, 0, 0, 40)
    band(0.021, 0.046)
    p.lathe("column", wood, [[R - 0.012, 0.133], [R + 0.007, 0.133], [R + 0.007, 0.149], [R - 0.012, 0.149], [R - 0.012,
        0.133]], 0, 0, 0, 40)
    p.lathe("column", wood, [[0, 0.236], [R + 0.007, 0.236], [R + 0.014, 0.262], [0, 0.262]], 0, 0, 0, 40)
    bars = 7
    for y0, y1 in [[0.042, 0.137], [0.145, 0.24]]:
        for i in range(bars):
            for dir in SIDES:
                from_ = i * 2 * PI / bars
                def fn(_, k):
                    u = k / 8
                    b = from_ + dir * u * (2 * PI / bars)
                    return [R * math.cos(b), mix(y0, y1, u), R * math.sin(b)]
                line = [fn(undefined, i) for i in range(9)]
                p.sweep("column", wood, line, Obj(w=0.0135, t=0.0135, corner=0.18, segments=8))
    # Corner posts: flat bars bowed toward the drum.
    for sx in SIDES:
        for sz in SIDES:
            p.level("strut", wood, curve([[sx * 0.182, 0.028, sz * 0.092], [sx * 0.158, 0.1, sz * 0.092], [sx * 0.156,
                0.18, sz * 0.092], [sx * 0.186, 0.305, sz * 0.092]], 18), Obj(w=[0.044, 0.036, 0.034, 0.044], t=0.032,
                corner=0.16, segments=12))
    # Sheet-silver strips clasp the seat near its horns.
    def top(x, *_):
        def fn(item):
            q = js_at(item, 0)
            return q <= abs(x)
        i = max(1, find_index(crown, fn))
        part, part_2 = take([js_at(crown, i - 1), crown[i]], 2)
        x0, a = take(part, 2)
        x1, b = take(part_2, 2)
        return mix(a, b, div(abs(x) - x0, x1 - x0)) - 0.0004
    for sx_2 in SIDES:
        def fn_2(u=undefined, v=undefined, *_, sx_2=sx_2):
            x = sx_2 * mix(0.172, 0.194, u)
            return [x, top(x) + 0.0012 + 0.0004 * v, mix(-0.121, 0.121, v)]
        p.shell("inlay", p.m.silver, fn_2, Obj(nu=3, nv=6, thickness=0.0016))
        p.beads("inlay", p.m.silver, [[sx_2 * 0.183, top(0.183) + 0.002, z, 0.0055, 0.0032, 0.0055] for z in [-0.09,
            -0.03, 0.03, 0.09]], 10)
    return p.finish(Obj(seat=Obj(y=0.295, z=0, width=0.42, depth=0.24, frontZ=0.12), grips=edgeGrips(0.262, 0.36, 0,
        0.012, 0.12)))

# ── Industry and the modern interior ─────────────────────────────────────────
BENTWOOD = chair("bentwood_cafe", Obj(form="frame", label="Bentwood cafe chair", factory="createBentwoodChair",
    eraStart=1859, eraEnd=None, culture=["austrian", "european"], style="bentwood", status="original", seatY=0.46,
    dims=Obj(w=0.43, d=0.52, h=0.84, basis="spec", src="THONET214"), materials=["beech", "rattan"], mass=Obj(value=2.7,
    lo=2.1, hi=4, basis="spec", src="THONET214"), src=["THONET214", "MOMA110615"], body=timber("beech",
    Obj(cane=Obj(material="rattan", fill=0.5))), note="An 1881 museum example measures 0.43 by 0.476 by 0.93 m."))

def createBentwoodChair(K=undefined, parent=undefined, opts=undefined, *_):
    """Two steamed hoops, a ring seat and a leg ring: six bent rods and nothing else."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "BentwoodChair", BENTWOOD, opts, Obj(wood="walnut", cover="linen"))
    wood = p.wood
    half = [[0.188, 0.0035, -0.247], [0.174, 0.2, -0.2], [0.166, 0.46, -0.158], [0.173, 0.6, -0.182], [0.163, 0.715,
        -0.211], [0.108, 0.797, -0.233]]
    p.sweep("hoop", wood, curve([*half, [0, 0.8275, -0.242], *[[-x, y, z] for x, y, z, *_ in reverse(half[:])]], 70),
        Obj(r=lambda u=undefined, *_: 0.0128 + 0.0026 * bump(abs(2 * u - 1), 0.55, 0.3), segments=12, up=Z))
    # The inner hoop is let into the top of the seat ring, clear of the caning.
    inner = [[0.105, 0.449, -0.147], [0.106, 0.56, -0.176], [0.092, 0.655, -0.202], [0.052, 0.707, -0.215]]
    p.sweep("hoop", wood, curve([*inner, [0, 0.722, -0.219], *[[-x, y, z] for x, y, z, *_ in reverse(inner[:])]], 40),
        Obj(r=0.0098, segments=12, up=Z))
    def circle(r, y, z, n=undefined):
        return [[r * math.sin(div(i, n) * 2 * PI), y, z + r * math.cos(div(i, n) * 2 * PI)] for i in irange(n)]
    p.sweep("ring", wood, circle(0.187, 0.447, 0.012, 48), Obj(w=0.038, t=0.032, corner=0.8, closed=True, segments=16))
    p.lathe("cane", p.cover, [[0, 0.4475], [0.172, 0.4495], [0.172, 0.4545], [0, 0.4525]], 0, 0, 0.012, 40)
    for sx in SIDES:
        p.level("leg", wood, curve([[sx * 0.199, 0, 0.25], [sx * 0.174, 0.13, 0.198], [sx * 0.158, 0.3, 0.166],
            [sx * 0.146, 0.436, 0.152]], 24), Obj(w=[0.024, 0.028, 0.034, 0.039], t=[0.024, 0.028, 0.034, 0.039],
            corner=0.98, segments=16))
    # The stretcher ring is a little squared, so that it bears on all four legs from inside.
    def fn(item):
        x, y, z = take(item, 3)
        k = div(0.2115, power(power(abs(x), 2.5) + power(abs(z), 2.5), 0.4))
        return [x * k, y, z * k - 0.013]
    squared = [fn(v) for v in circle(1, 0.258, 0, 48)]
    p.sweep("ring", wood, squared, Obj(r=0.0078, closed=True, segments=10))
    return p.finish(Obj(seat=Obj(y=0.453, z=-0.01, width=0.38, depth=0.38, frontZ=0.2, backPitch=0.16, backHeight=0.84),
        rest=[backRest([0, 0.722, -0.21], 0.16, 0.05, 0.16)], grips=[railGrip([0, 0.8275, -0.242], 0.013, 0.2)]))

TUB = chair("club_tub", Obj(form="upholstered", label="Tub club chair", factory="createTubChair", eraStart=1910,
    eraEnd=None, culture=["european", "british"], style="club", status="original", seatY=0.45, dims=Obj(w=0.795, d=0.83,
    h=0.83, basis="rec", src="VAM_O130047"), materials=["leather", "polyurethaneFoam", "beech"], mass=Obj(value=26,
    lo=24, hi=34, basis="est", src="UPHOLSTERED_BULK"), src=["VAM_O130047"], body=timber("beech",
    Obj(wrap=Obj(density=100), deck=Obj(density=95), cushion=Obj(density=50), piping=Obj(density=300)))))

def createTubChair(K=undefined, parent=undefined, opts=undefined, *_):
    """One padded band wraps back and arms around a deep loose cushion."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "TubChair", TUB, opts, Obj(wood="ebony", cover="leather"))
    plan = evenly(filleted([[0.328, 0, 0.415], [0.328, 0, -0.344], [-0.328, 0, -0.344], [-0.328, 0, 0.415]], 0.3,
        Obj(steps=16)), 60)
    total = len(plan) - 1
    # Height runs level along the arms, then swells round the back.
    def top(i, *_):
        u = abs(2 * div(i, total) - 1)
        return 0.62 + 0.208 * power(math.cos(min(1, u * 1.3) * PI / 2), 1.4)
    path = [[x, (top(i) + 0.085) / 2, z] for i, (x, _, z, *_) in enumerate(plan)]
    heights = [top(i) - 0.085 for i, _ in enumerate(plan)]
    p.sweep("wrap", p.cover, path, Obj(w=0.136, t=lambda u, *_: heights[min(total, iround(u * total))], corner=0.92,
        cap=0.045, segments=32))
    p.rbox("deck", p.cover, 0, 0.185, 0.02, 0.56, 0.2, 0.7, Obj(radius=0.03))
    def bend(item=undefined, *_):
        x, y, z = take(item, 3)
        return [x * (1 - 1.5 * z * z if z < 0 else 1), y, z]
    p.cushion("cushion", p.cover, [0, 0.285, 0.055], [0.525, 0.145, 0.64], Obj(radius=0.045, crown=0.022, belly=0.008,
        bend=bend))
    for sx in SIDES:
        for z in [0.31, -0.27]:
            p.cylOn("foot", p.wood, sx * 0.29, 0, z, 0.02, 0.09, 16, 0.027)
    return p.finish(Obj(seat=Obj(y=0.452, z=-0.065, width=0.52, depth=0.64, frontZ=0.375, backPitch=0.05,
        backHeight=0.83, armHeight=0.62, sink=0.04), rest=[*armRests([0.328, 0.62, 0.16], 0.1, 0.4), backRest([0, 0.66,
        -0.27], 0.5, 0.3, 0)]))

WASSILY = chair("strap_tube", Obj(form="metal", label="Tubular-steel strap chair", factory="createStrapTubeChair",
    eraStart=1925, eraEnd=None, culture=["german"], style="bauhaus", status="original", seatY=0.364, dims=Obj(w=0.78,
    d=0.68, h=0.73, basis="rec", src="VAM_O114197"), materials=["steel", "leather"], mass=Obj(value=11.3, lo=8.5, hi=14,
    basis="spec", src="KNOLLWASSILY"), src=["VAM_O114197", "KNOLLWASSILY"], body=metalwork("steel",
    Obj(tube=Obj(material="steel", fill=tubeFill(0.02, 0.0025)), strap=Obj(material="leather"))),
    note="The recorded seat height of 0.42 m is that of the front edge; the sling falls toward the back."))

def createStrapTubeChair(K=undefined, parent=undefined, opts=undefined, *_):
    """Runners, arms and a pitched inner frame of 20 mm tube, hung with stretched leather."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "StrapTubeChair", WASSILY, opts, Obj(metal="chrome", cover="leather"))
    r = 0.01
    def tube(path, options=undefined, *_):
        if options is undefined:
            options = Obj()
        return p.sweep("tube", p.metal, path, merge(Obj(r=r, segments=14), options))
    front, rear, inner, outer = 0.33, -0.33, 0.268, 0.38
    def seatY(z):
        return 0.372 + 0.13 * z
    for sx in SIDES:
        tube(filleted([[sx * outer, r, rear + r], [sx * outer, r, front - r], [sx * outer, 0.565, front - r],
            [sx * outer, 0.565, rear + r]], 0.06, Obj(closed=True, steps=8)), Obj(closed=True))
        # Inner frame: front stub, seat rail, bend, back post.
        tube(filleted([[sx * outer, seatY(0.31), 0.31], [sx * inner, seatY(0.31), 0.31], [sx * inner,
            seatY(-0.2) - 0.012, -0.2], [sx * inner, 0.72, -0.33]], [0, 0.035, 0.07, 0], Obj(steps=8)))
        p.shell("strap", p.cover, lambda u=undefined, v=undefined, *_, sx=sx: [sx * (outer + 0.0005), 0.49 + 0.075 * v,
            mix(rear + 0.004, front - 0.004, u)], Obj(nu=2, nv=2, thickness=0.004))
        for z in [rear + r, front - r]:
            p.sweep("strap", p.cover, [[sx * outer, 0.49, z], [sx * outer, 0.565, z]], Obj(r=0.0128, segments=14))
    tube([[-outer, r, rear + 0.1], [outer, r, rear + 0.1]])
    # Cross tubes: the front one drops off the seat rails to clear the sling, the rear one joins the two bends.
    dip = seatY(0.27) - 0.034
    tube(filleted([[-inner, seatY(0.27), 0.27], [-inner + 0.004, dip, 0.27], [inner - 0.004, dip, 0.27], [inner,
        seatY(0.27), 0.27]], [0, 0.014, 0.014, 0], Obj(steps=6)))
    tube([[-inner, 0.3525, -0.1885], [inner, 0.3525, -0.1885]])
    def fn(u=undefined, v=undefined, *_):
        z = mix(-0.165, 0.305, v)
        s = 2 * u - 1
        return [inner * s, seatY(z) + 0.011 - 0.022 * (1 - s * s), z]
    p.shell("strap", p.cover, fn, Obj(nu=18, nv=8, thickness=0.0045))
    # Back post leans; two bands wrap it.
    def post(y, *_):
        return mix(-0.213, -0.33, (y - 0.36) / 0.36)
    for y0, y1 in [[0.41, 0.53], [0.585, 0.705]]:
        def fn_2(u=undefined, v=undefined, *_, y0=y0, y1=y1):
            s = 2 * u - 1
            y = mix(y0, y1, v)
            return [inner * s, y, post(y) + 0.011 - 0.02 * (1 - s * s)]
        p.shell("strap", p.cover, fn_2, Obj(nu=18, nv=3, thickness=0.0045))
        for sx_2 in SIDES:
            p.sweep("strap", p.cover, [[sx_2 * inner, y0, post(y0)], [sx_2 * inner, y1, post(y1)]], Obj(r=0.0128,
                segments=14))
    return p.finish(Obj(seat=Obj(y=0.36, z=-0.08, width=0.5, depth=0.47, frontZ=0.305, pitch=0.13, backPitch=0.31,
        backHeight=0.73, armHeight=0.575, sink=0.015), rest=[*armRests([outer, 0.575, 0.02], 0.02, 0.5), backRest([0,
        0.645, post(0.645)], 0.5, 0.12, 0.31)], grips=[merge(g, y=[0, 0.945, -0.327], z=[0, -0.327,
        -0.945]) for g in [railGrip([0.268, 0.7, -0.322], 0.013, 0.06)]]))

PAVILION = chair("pavilion_lounge", Obj(form="metal", label="Pavilion lounge chair", factory="createPavilionChair",
    eraStart=1929, eraEnd=None, culture=["german"], style="international", status="original", seatY=0.43,
    dims=Obj(w=0.749, d=0.762, h=0.768, basis="spec", src="KNOLLBARCELONA"), materials=["stainlessSteel", "leather",
    "polyurethaneFoam"], mass=Obj(value=21.3, lo=16, hi=27, basis="spec", src="KNOLLBARCELONA"), src=["KNOLLBARCELONA",
    "MOMA4369"], body=metalwork("stainlessSteel", Obj(pad=Obj(density=57), strap=Obj(material="leather")))))

def createPavilionChair(K, parent, opts=undefined, *_):
    """Two flat bars cross in a single gesture under a pair of quilted leather pads."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "PavilionChair", PAVILION, opts, Obj(metal="chrome", cover="leather"))
    bar = Obj(w=0.034, t=0.0115, corner=0.35, up=Y)
    x = 0.352
    long = curve([[0, 0.006, 0.372], [0, 0.062, 0.215], [0, 0.15, 0.06], [0, 0.285, -0.1], [0, 0.46, -0.228], [0, 0.73,
        -0.362]], 36)
    short = curve([[0, 0.006, -0.366], [0, 0.09, -0.268], [0, 0.205, -0.125], [0, 0.285, 0.03], [0, 0.32, 0.18], [0,
        0.326, 0.33]], 32)
    for sx in SIDES:
        p.sweep("bar", p.metal, [[sx * x, y, z] for _, y, z, *_ in long], bar)
        p.sweep("bar", p.metal, [[sx * x, y, z] for _, y, z, *_ in short], bar)
    for y, z in [[0.712, -0.352], [0.33, -0.15], [0.319, 0.31]]:
        p.sweep("bar", p.metal, [[-x, y, z], [x, y, z]], merge(bar, up=[0, 0.3 if y > 0.5 else 1, 1 if y > 0.5 else 0]))
    for i in range(-2, 2 + 1):
        p.sweep("strap", p.cover, [[i * 0.13, 0.33, -0.15], [i * 0.13, 0.326, 0.3]], Obj(w=0.05, t=0.004, corner=0.5))
    def pad(y, z, tilt, size=undefined):
        g = p.fixedGroup("padFrame", 0, y, z)
        g.rotation.x = tilt
        return p.on(g).cushion("pad", p.cover, [0, 0, 0], size, Obj(radius=0.034, crown=0.004, belly=0.003,
            tuft=Obj(nx=5, nz=5, depth=0.022)))
    pad(0.345, 0.085, -0.075, [0.715, 0.098, 0.57])
    # The back pad stands on the seat pad and leans on the long bars.
    pad(0.546, -0.27, PI / 2 - 0.42, [0.715, 0.09, 0.445])
    return p.finish(Obj(seat=Obj(y=0.435, z=0.02, width=0.7, depth=0.5, frontZ=0.365, pitch=0.075, backPitch=0.4,
        backHeight=0.768, sink=0.03), rest=[backRest([0.07, 0.56, -0.18], 0.6, 0.36, 0.4)], grips=[railGrip([0, 0.712,
        -0.352], 0.017, 0.5)]))

LOUNGE = chair("shell_lounge", Obj(form="upholstered", label="Moulded-plywood swivel lounge chair",
    factory="createShellLounge", eraStart=1956, eraEnd=None, culture=["american"], style="mid_century",
    status="original", seatY=0.41, dims=Obj(w=0.851, d=0.889, h=0.8, basis="spec", src="HMLOUNGE"), materials=["walnut",
    "leather", "aluminium", "polyurethaneFoam"], mass=Obj(value=25, lo=22, hi=43, basis="est", src="HMLOUNGE"),
    src=["HMLOUNGE", "MOMA3325"], body=timber("walnut", Obj(pad=Obj(density=105), welt=Obj(density=300),
    base=Obj(material="aluminium"), spine=Obj(material="aluminium"), column=Obj(material="steel", fill=0.6))),
    note="Uncertain mass: the maker lists 43 kg without saying whether the ottoman is included, so 43 kg is the upper bound here."))

PLIES = 5

def plyShell(at, wood, cover, item, opts=undefined):
    """Bent-ply shell with a loose pad lying inside it. The shell is a round-cornered sheet, its sides
    swept forward by `curl` and its ends by `lip`; five veneers, dark and light in turn, show along
    the whole rim. The pad keeps `margin` clear of the edge all round, so the wood frames it.
    """
    w, h = take(item, 2)
    curl, lip, thick, margin, buttons, ply = fields(opts, curl=0.075, lip=0.012, thick=0.075, margin=0.032,
        buttons=True, ply=0.0145)
    def corner(t, n=undefined, *_):
        return power(1 - power(min(1, abs(t)), n), div(1, n))
    def dish(x, y):
        return curl * power(abs(div(2 * x, w)), 2.2) + lip * abs(div(2 * y, h)) ** 3
    # Rows crowd toward the ends, where the corners turn.
    def row(v=undefined, *_):
        return math.sin((v - 0.5) * PI) * 0.996
    veneer = ply / PLIES
    for k in range(PLIES):
        def fn(u=undefined, v=undefined, *_):
            t = row(v)
            x = w / 2 * (2 * u - 1) * corner(t, 4.2)
            return [x, t * h / 2, dish(x, t * h / 2)]
        sheet = at.shell("ply", at.pale if k % 2 else wood, fn, Obj(nu=22, nv=20, thickness=veneer,
            offset=(k - (PLIES - 1) / 2) * veneer))
        # The outer faces already bound the stack.
        if k > 0 and k < PLIES - 1:
            sheet.userData.nxNoCollide = True
    pw, ph = w - 2 * margin, h - 2 * margin
    def inner(item, *_):
        x, y, z = take(item, 3)
        t = div(2 * z, ph)
        px = x * corner(t * 0.985, 3.6)
        return [px, -z, y + ply / 2 + dish(px, z) * 0.96]
    pad = at.cushion("pad", cover, [0, 0, 0], [pw, thick, ph], Obj(radius=0.03, crown=0.02, belly=0, detail=3,
        bend=inner))
    # Welt round the pad's edge, carried through the same bend, and the buttons that hold it down.
    y = thick * 0.56
    side = [math.sin((i / 22 - 0.5) * PI) * (ph / 2) * 0.995 for i in range(23)]
    end = [0.6, 0.2, -0.2, -0.6]
    welt = [*[inner([pw / 2, y, z]) for z in side], *[inner([e * (pw / 2), y, ph / 2]) for e in end], *[inner([-pw / 2,
        y, z]) for z in reverse(side[:])], *[inner([-e * (pw / 2), y, -ph / 2]) for e in end]]
    at.sweep("welt", cover, welt, Obj(r=0.0048, closed=True, segments=8))
    if buttons:
        for sx in SIDES:
            at.egg("pad", cover, sx * w * 0.19, 0, thick + 0.026 + dish(w * 0.19, 0), 0.015, 0.015, 0.007, 14)
    return pad

def createShellLounge(K, parent, opts=undefined, *_):
    """Three curved shells with buttoned leather pads, tipped back on a five-star swivel base."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "ShellLounge", LOUNGE, opts, Obj(wood="walnut", cover="leather"))
    swivel = p.moving("swivel")
    base = p.m.castIron
    for i in range(5):
        a = PI / 2 + i * 2 * PI / 5
        c, s = math.cos(a), math.sin(a)
        # Black arm with a polished top edge.
        p.sweep("base", p.m.stainless, curve([[0.03 * c, 0.1125, 0.03 * s], [0.14 * c, 0.0925, 0.14 * s], [0.308 * c,
            0.0405, 0.308 * s]], 12), Obj(w=[0.034, 0.028, 0.018], t=0.006, corner=0.5, cap=0.004))
        p.sweep("base", base, curve([[0.02 * c, 0.095, 0.02 * s], [0.14 * c, 0.078, 0.14 * s], [0.315 * c, 0.03,
            0.315 * s]], 12), Obj(w=[0.05, 0.044, 0.03], t=[0.036, 0.026, 0.018], corner=0.5, cap=0.008))
        p.cylOn("base", p.m.steel, 0.3 * c, 0, 0.3 * s, 0.014, 0.026, 14, 0.011)
    p.cylOn("column", p.m.steel, 0, 0.085, 0, 0.021, 0.16, 18)
    at = p.on(swivel)
    at.cylOn("spine", base, 0, 0.215, 0, 0.085, 0.022, 20, 0.105)
    def hold(part, y=undefined, z=undefined, tilt=undefined):
        g = p.fixedGroup(part, 0, y, z, swivel)
        g.rotation.x = tilt
        return merge(p.on(g), pale=p.m.pine)
    # Shells are modelled upright, facing +Z; the seat is the same shell laid on its back.
    def shell(part, y, z, tilt, size=undefined, shape=undefined, *_):
        return plyShell(hold(part, y, z, tilt), p.wood, p.cover, size, shape)
    shell("seatShell", 0.272, 0.13, -PI / 2 - 0.2, [0.76, 0.6], Obj(curl=0.105, lip=0.02, thick=0.095))
    shell("backShell", 0.452, -0.252, -0.5, [0.84, 0.325], Obj(curl=0.165, thick=0.075))
    shell("headShell", 0.664, -0.378, -0.5, [0.79, 0.245], Obj(curl=0.15, thick=0.075))
    for sx in SIDES:
        # Twin aluminium blades carry the back shells clear of the seat and of each other.
        at.sweep("spine", p.m.stainless, curve([[sx * 0.09, 0.224, -0.05], [sx * 0.1, 0.262, -0.225], [sx * 0.105, 0.44,
            -0.29], [sx * 0.105, 0.68, -0.415]], 20), Obj(w=0.036, t=0.011, up=Z, corner=0.5))
        # Arm pad on its own ply plate, bracketed to the back shell.
        at.sweep("spine", base, curve([[sx * 0.35, 0.44, -0.2], [sx * 0.392, 0.445, -0.13], [sx * 0.4, 0.452, -0.05]],
            10), Obj(w=0.03, t=0.011, corner=0.5))
        at.sweep("ply", p.wood, [[sx * 0.392, 0.462, -0.175], [sx * 0.392, 0.462, 0.17]], Obj(w=0.072, t=0.013,
            corner=0.6, cap=0.012))
        at.cushion("pad", p.cover, [sx * 0.392, 0.468, -0.002], [0.066, 0.046, 0.33], Obj(radius=0.021, crown=0.006))
    return p.finish(Obj(seat=Obj(node=swivel, y=0.39, z=0.07, width=0.58, depth=0.52, frontZ=0.4, pitch=0.2,
        backPitch=0.5, backHeight=0.8, armHeight=0.52, sink=0.04), rest=[*[armRest([sx * 0.392, 0.52, 0], 0.06, 0.3,
        "forearm", swivel) for sx in SIDES], backRest([0.03, 0.49, -0.17], 0.6, 0.26, 0.52, "back", swivel),
        backRest([0.03, 0.69, -0.29], 0.5, 0.2, 0.5, "head", swivel)], api=Obj(setSwivel=swivelOf(swivel)),
        anchors=Obj(swivel=swivel)))

OTTOMAN = chair("shell_ottoman", Obj(form="stool", label="Moulded-plywood ottoman", factory="createShellOttoman",
    eraStart=1956, eraEnd=None, culture=["american"], style="mid_century", status="original", seatY=0.44,
    dims=Obj(w=0.66, d=0.53, h=0.44, basis="spec", src="HMLOUNGE"), materials=["walnut", "leather", "aluminium",
    "polyurethaneFoam"], mass=Obj(value=9.65, lo=6.25, hi=14.5, basis="calc", src="DESIGN"), src=["HMLOUNGE",
    "MOMA3325"], body=timber("walnut", Obj(pad=Obj(density=70), welt=Obj(density=300), base=Obj(material="aluminium",
    fill=0.7), column=Obj(material="steel", fill=0.35)))))

def createShellOttoman(K, parent, opts=undefined, *_):
    """The lounge chair's footstool: one shell, one pad, four feet."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "ShellOttoman", OTTOMAN, opts, Obj(wood="walnut", cover="leather"))
    for i in range(4):
        a = PI / 4 + i * PI / 2
        c, s = math.cos(a), math.sin(a)
        p.sweep("base", p.m.castIron, curve([[0.02 * c, 0.095, 0.02 * s], [0.13 * c, 0.078, 0.13 * s], [0.285 * c, 0.03,
            0.285 * s]], 12), Obj(w=[0.05, 0.044, 0.03], t=[0.036, 0.026, 0.018], corner=0.5, cap=0.008))
        p.cylOn("base", p.m.steel, 0.27 * c, 0, 0.27 * s, 0.014, 0.026, 14, 0.011)
    p.cylOn("column", p.m.steel, 0, 0.085, 0, 0.021, 0.2, 18)
    p.cylOn("base", p.m.castIron, 0, 0.2755, 0, 0.085, 0.03, 20, 0.12)
    g = p.fixedGroup("shell", 0, 0.312, 0)
    g.rotation.x = -PI / 2
    plyShell(merge(p.on(g), pale=p.m.pine), p.wood, p.cover, [0.66, 0.53], Obj(curl=0.052, lip=0.016, thick=0.085))
    return p.finish(Obj(seat=Obj(y=0.42, z=0, width=0.56, depth=0.48, frontZ=0.25, sink=0.04), rest=[footRest([0.03,
        0.43, 0], 0.5, 0.42)], grips=edgeGrips(0.325, 0.372, 0, 0.02, 0.2)))

PANTON = chair("s_cantilever", Obj(label="Moulded S cantilever chair", factory="createSCantilever", eraStart=1959,
    eraEnd=None, culture=["danish", "swiss"], style="pop", status="original", seatY=0.404, dims=Obj(w=0.489, d=0.575,
    h=0.816, basis="rec", src="MOMA3333"), materials=["polypropylene"], mass=Obj(value=4.95, lo=3.2, hi=7.45,
    basis="calc", src="DESIGN"), src=["MOMA3333", "VAM_O120564"], body=Obj(fallback="polypropylene",
    mesh=Obj(sheet=Obj(material="polypropylene"))),
    note="Recorded examples are polyurethane foam or fibre-reinforced plastic; polypropylene is assumed for the weight. Seat height assumed."))

def createSCantilever(K, parent, opts=undefined, *_):
    """A single sheet that is back, seat, leg and foot in turn."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "SCantilever", PANTON, opts, Obj(cover="ember"))
    skin = p.cover if opts.cover else K.swatch("ember", Obj(roughness=0.34))
    # Spine of the sheet in (z, y), its half-width, and how far its edges curl [z, y].
    spine = [[-0.255, 0.814], [-0.226, 0.7], [-0.186, 0.56], [-0.13, 0.437], [0.0, 0.401], [0.13, 0.412], [0.212, 0.4],
        [0.222, 0.33], [0.17, 0.235], [0.13, 0.13], [0.145, 0.05], [0.178, 0.002]]
    half = [0.15, 0.205, 0.222, 0.224, 0.226, 0.226, 0.222, 0.214, 0.206, 0.212, 0.232, 0.2425]
    curlZ = [0.02, 0.055, 0.085, 0.07, 0.012, 0, -0.012, -0.05, -0.11, -0.19, -0.3, -0.4]
    curlY = [-0.05, -0.012, 0.0, 0.03, 0.052, 0.046, 0.02, 0.004, 0, 0, 0, 0]
    def read(list_=undefined, v=undefined, *_):
        return curveAt([[a, 0] for a in list_], v)[0]
    def fn(u=undefined, v=undefined, *_):
        s = 2 * u - 1
        z, y = take(curveAt(spine, v), 2)
        k = power(abs(s), 2.4)
        return [s * read(half, v), max(0.0008, y + read(curlY, v) * k), 1.18 * z - 0.004 + read(curlZ, v) * k]
    p.shell("sheet", skin, fn, Obj(nu=32, nv=66, thickness=lambda u, v, *_: (0.0085 + 0.006 * bump(v, 0.62,
        0.16)) * (0.8 + 0.2 * abs(2 * u - 1))))
    return p.finish(Obj(seat=Obj(y=0.41, z=0.005, width=0.42, depth=0.42, frontZ=0.25, pitch=0.04, backPitch=0.3,
        backHeight=0.816), rest=[backRest([0, 0.62, -0.24], 0.3, 0.3, 0.34)], grips=[railGrip([0, 0.806, -0.303], 0.012,
        0.18)]))

ZAISU = chair("zaisu", Obj(form="floor", label="Legless zaisu floor chair", factory="createZaisu", eraStart=1963,
    eraEnd=None, culture=["japanese"], style="modern", status="original", seatY=0.029, dims=Obj(w=0.33, d=0.5, h=0.4,
    basis="spec", src="SELENCYZAISU"), materials=["beech"], mass=Obj(value=2.1, lo=1.35, hi=3.15, basis="calc",
    src="DESIGN"), src=["SELENCYZAISU"], body=timber("beech", Obj(pad=Obj(density=90))),
    note="Size from a dealer listing, not a collection record. Seat height assumed between 0.02 and 0.05 m."))

def createZaisu(K, parent, opts=undefined, *_):
    """One sheet of ply bent up from the floor, with a carrying hole through the back."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "Zaisu", ZAISU, opts, Obj(wood="walnut"))
    t = 0.011
    spine = [[0.248, 0.0155], [0.15, 0.007], [0, 0.0057], [-0.09, 0.0095], [-0.152, 0.045], [-0.18, 0.125], [-0.204,
        0.225]]
    def fn(u=undefined, v=undefined, *_):
        s = 2 * u - 1
        z, y = take(curveAt(spine, v), 2)
        w = 0.165 * (1 - 0.08 * bump(v, 0.68, 0.12)) * (math.sqrt(1 - ((0.12 - v) / 0.12) ** 2 * 0.35) if v < 0.12
            else 1)
        return [s * w, y + 0.006 * s * s * bump(v, 0.35, 0.3), z]
    p.shell("ply", p.wood, fn, Obj(nu=16, nv=40, thickness=t))
    # The upper back is two cheeks and a crest around the hole.
    lean = [[-0.2, 0.215], [-0.217, 0.27], [-0.234, 0.33], [-0.2445, 0.3945]]
    def patch(x0, x1, v0, v1, round, *_):
        def fn(u=undefined, v=undefined, *_):
            w = mix(v0, v1, v)
            z, y = take(curveAt(lean, w), 2)
            k = 1 - 0.3 * max(0, (v - 0.55) / 0.45) ** 3 if round else 1
            return [mix(x0, x1, u) * k, y, z]
        return p.shell("ply", p.wood, fn, Obj(nu=16, nv=10, thickness=t))
    patch(-0.164, -0.052, 0.04, 0.64, False)
    patch(0.052, 0.164, 0.04, 0.64, False)
    patch(-0.164, 0.164, 0.6, 1, True)
    patch(-0.164, 0.164, 0.04, 0.22, False)
    p.cushion("pad", p.m.velvet, [0, 0.0105, 0.045], [0.27, 0.017, 0.26], Obj(radius=0.008, crown=0.002))
    return p.finish(Obj(kind="chair", seat=Obj(y=0.028, z=0.03, width=0.3, depth=0.34, frontZ=0.23, backPitch=0.17,
        backHeight=0.4, legless=True), rest=[backRest([0.1, 0.24, -0.203], 0.26, 0.2, 0.22)], grips=[Obj(name="carry",
        at=[0, 0.35, -0.237], y=X, z=[0, 0.2, -0.9798], radius=0.02, length=0.1, hands=1, role="support",
        handPose="handle_grip")]))

TASK = chair("task_mesh", Obj(form="metal", label="Mesh task chair on a five-star base", factory="createTaskChair",
    eraStart=1992, eraEnd=None, culture=["american"], style="ergonomic", status="original", seatY=0.423,
    dims=Obj(w=0.72, d=0.72, h=0.98, basis="spec", src="HMTASK", range=Obj(w=[0.62, 0.78], d=[0.6, 0.78], h=[0.89,
    1.05])), materials=["aluminium", "pet", "nylon", "steel"], mass=Obj(value=16.4, lo=13.5, hi=19, basis="spec",
    src="HMTASK"), src=["HMTASK"], body=Obj(fallback="pet", material=Obj(steel=Obj(material="steel")),
    mesh=Obj(base=Obj(material="aluminium", fill=0.72), column=Obj(material="steel", fill=0.55),
    mechanism=Obj(material="aluminium", fill=0.6), mesh=Obj(material="pet", fill=0.35), wheel=Obj(material="nylon"),
    fork=Obj(material="nylon"), pad=Obj(density=180), yoke=Obj(material="aluminium", fill=0.7))),
    note="Published for seat heights of 0.376 to 0.500 m; the published masses span 15.0 to 17.7 kg by configuration."))

def createTaskChair(K=undefined, parent=undefined, opts=undefined, *_):
    """Mesh stretched in two hoops over a tilting yoke, gas column and five castered arms."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "TaskChair", TASK, opts, Obj(cover="charcoal"))
    lift = default(opts.seatHeight, 0.44) - 0.44
    if not (lift >= -0.0641 and lift <= 0.0601):
        raise RangeError(f"TaskChair: seatHeight must lie within 0.376 to 0.5 m (got {text(opts.seatHeight)})")
    frame = p.m.plasticGloss
    mesh = p.cover
    spots = []
    for i in range(5):
        a = PI / 2 + i * 2 * PI / 5
        c, s = math.cos(a), math.sin(a)
        p.sweep("base", p.m.stainless, curve([[0.025 * c, 0.112, 0.025 * s], [0.16 * c, 0.102, 0.16 * s], [0.312 * c,
            0.079, 0.312 * s]], 12), Obj(w=[0.062, 0.048, 0.034], t=[0.046, 0.034, 0.024], corner=0.6, cap=0.01))
        spots.append([0.312 * c, 0.068, 0.312 * s])
    casters = createCasters(p, spots, Obj(radius=0.03, trail=0.018))
    for item in casters.forks:
        fork, wheel = item.fork, item.wheel
        p.on(fork).cyl("fork", p.m.rubber, 0, -0.012, -0.012, 0.017, 0.028, 14)
        for sx in SIDES:
            p.on(wheel).cyl("wheel", p.m.rubber, sx * 0.0145, 0, 0, 0.03, 0.017, 20).rotation.z = PI / 2
    p.cylOn("column", p.m.steel, 0, 0.1, 0, 0.026, 0.12, 20)
    p.cylOn("column", p.m.chrome, 0, 0.2, 0, 0.0145, 0.13 + lift, 18)
    swivel = p.moving("swivel")
    y0 = lift
    at = p.on(swivel)
    at.cushion("mechanism", p.m.castIron, [0, 0.31 + y0, -0.03], [0.17, 0.062, 0.25], Obj(radius=0.022, crown=0.004))
    # Seat hoop: waterfall front, raised rear corners.
    def seatPlan(a, k):
        c, s = math.cos(a), math.sin(a)
        e = 2 / 3.4
        x = sign(c) * power(abs(c), e) * 0.248 * k
        z = sign(s) * power(abs(s), e) * 0.225 * k
        y = 0.436 + 0.032 * (x / 0.248) ** 2 - 1.1 * max(0, z - 0.08) ** 2 + 0.35 * max(0, -z - 0.08) ** 2
        return [x, y + y0, z + 0.02]
    def hoop(f, n=undefined, *_):
        if n is undefined:
            n = 56
        return [f(div(i, n) * 2 * PI) for i in irange(n)]
    at.sweep("frame", frame, hoop(lambda a: seatPlan(a, 1)), Obj(w=0.03, t=0.02, corner=0.7, closed=True, segments=14))
    def fn(u=undefined, v=undefined, *_):
        z = mix(-0.217, 0.217, v)
        x = (2 * u - 1) * 0.244 * power(1 - power(abs(z / 0.225), 3.4), 1 / 3.4)
        y = 0.432 + 0.032 * (x / 0.248) ** 2 - 1.1 * max(0, z - 0.08) ** 2 + 0.35 * max(0,
            -z - 0.08) ** 2 - 0.012 * (1 - (x / 0.24) ** 2) * (1 - (z / 0.217) ** 2)
        return [x, y + y0, z + 0.02]
    at.shell("mesh", mesh, fn, Obj(nu=18, nv=18, thickness=0.005))
    # Back hoop, waisted at the lumbar curve.
    def backAt(x, y):
        h = (y - 0.47) / 0.5
        return -0.205 - 0.13 * h + 0.035 * math.sin(min(1, max(0, h * 1.6)) * PI) + 0.1 * (x / 0.25) ** 2
    def backHoop(a, k=1):
        c, s = math.cos(a), math.sin(a)
        e = div(2, 3)
        y = 0.72 + sign(s) * power(abs(s), e) * 0.25 * k
        x = sign(c) * power(abs(c), e) * (0.222 + 0.05 * (y - 0.72) / 0.25) * k
        return [x, y + y0, backAt(x, y)]
    at.sweep("frame", frame, hoop(lambda a: backHoop(a)), Obj(w=0.02, t=0.03, corner=0.7, closed=True, segments=14,
        up=Z))
    def fn_2(u=undefined, v=undefined, *_):
        y = mix(0.478, 0.962, v)
        half = (0.222 + 0.05 * (y - 0.72) / 0.25) * power(1 - abs((y - 0.72) / 0.25) ** 3, 1 / 3) * 0.985
        x = (2 * u - 1) * half
        return [x, y + y0, backAt(x, y) + 0.002]
    at.shell("mesh", mesh, fn_2, Obj(nu=16, nv=22, thickness=0.004))
    at.sweep("yoke", p.m.stainless, curve([[0, 0.34 + y0, -0.12], [0, 0.36 + y0, -0.222], [0, 0.47 + y0, -0.2295], [0,
        0.62 + y0, -0.2143]], 14), Obj(w=[0.09, 0.07, 0.055, 0.12], t=[0.03, 0.026, 0.022, 0.012], corner=0.5, up=Z))
    for sx_2 in SIDES:
        at.sweep("yoke", p.m.stainless, curve([[sx_2 * 0.06, 0.345 + y0, -0.05], [sx_2 * 0.24, 0.37 + y0, -0.1],
            [sx_2 * 0.305, 0.48 + y0, -0.09], [sx_2 * 0.3, 0.625 + y0, -0.06]], 16), Obj(w=0.036, t=0.018, corner=0.6,
            up=Z))
        def bend(item=undefined, *_, sx_2=sx_2):
            x, y, z = take(item, 3)
            return [x - sx_2 * 0.25 * z * z, y - 0.35 * max(0, z - 0.02) ** 2, z]
        at.cushion("pad", p.m.rubber, [sx_2 * 0.298, 0.622 + y0, -0.005], [0.088, 0.03, 0.27], Obj(radius=0.014,
            crown=0.003, bend=bend))
    return p.finish(Obj(seat=Obj(node=swivel, y=0.42 + y0, z=0.0, width=0.5, depth=0.44, frontZ=0.245, backPitch=0.26,
        backHeight=0.97 + y0, armHeight=0.655 + y0, sink=0.01), rest=[*[armRest([sx * 0.298, 0.655 + y0, -0.02], 0.08,
        0.24, "forearm", swivel) for sx in SIDES], backRest([0, 0.72 + y0, -0.235], 0.4, 0.4, 0.26, "back", swivel)],
        grips=[railGrip([0, 0.97 + y0, backAt(0, 0.97)], 0.015, 0.3, swivel)], api=Obj(setSwivel=swivelOf(swivel),
        setRoll=casters.setRoll), anchors=Obj(swivel=swivel), info=Obj(wheelRadius=0.03 * p.s)))

BAR = chair("loop_bar_stool", Obj(form="bar_stool", label="Loop-seat bar stool", factory="createLoopBarStool",
    eraStart=1999, eraEnd=None, culture=["british", "italian"], style="contemporary", status="original", seatY=0.723,
    dims=Obj(w=0.355, d=0.44, h=0.82, basis="rec", src="VAM_O165200", range=Obj(w=[0.31, 0.41], d=[0.38, 0.5], h=[0.7,
    0.92])), materials=["steel", "birch"], mass=Obj(value=14, lo=9.1, hi=21, basis="calc", src="DESIGN"),
    src=["VAM_O165200"], body=metalwork("steel", Obj(seat=Obj(material="birch"), column=Obj(material="steel",
    fill=0.35), base=Obj(material="steel", fill=0.42))),
    note="Overall height includes the low back; the seat height within the gas lift is assumed."))

def createLoopBarStool(K=undefined, parent=undefined, opts=undefined, *_):
    """Ply seat held in one endless steel loop that drops to become the footrest."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "LoopBarStool", BAR, opts, Obj(wood="walnut", metal="chrome"))
    seatHeight = default(opts.seatHeight, 0.72)
    if not (seatHeight >= 0.62 and seatHeight <= 0.8):
        raise RangeError(f"LoopBarStool: seatHeight must lie within 0.62 to 0.8 m (got {text(seatHeight)})")
    y0 = seatHeight - 0.72
    p.lathe("base", p.metal, [[0, 0], [0.183, 0], [0.185, 0.005], [0.175, 0.011], [0.06, 0.019], [0.03, 0.032], [0,
        0.032]], 0, 0, 0, 48)
    p.cylOn("column", p.metal, 0, 0.02, 0, 0.025, 0.42, 22)
    p.cylOn("column", p.metal, 0, 0.42, 0, 0.0165, 0.276 + y0, 18)
    swivel = p.moving("swivel")
    at = p.on(swivel)
    at.cylOn("mount", p.metal, 0, 0.689 + y0, 0, 0.055, 0.024, 20, 0.07)
    # One closed band: under the seat, over its front, down to the feet and back up.
    band = filleted([[0, 0.7135, -0.12], [0, 0.7135, 0.12], [0, 0.32, 0.2], [0, 0.305, 0.13], [0, 0.672, 0.02], [0,
        0.69, -0.12]], [0.01, 0.035, 0.018, 0.018, 0.05, 0.01], Obj(closed=True, steps=6))
    for sx in SIDES:
        at.sweep("band", p.metal, [[sx * 0.122, y + y0, z] for _, y, z, *_ in band], Obj(w=0.012, t=0.007, corner=0.4,
            closed=True, up=[0, 0.3, 1]))
    at.sweep("footBar", p.metal, [[-0.128, 0.318 + y0, 0.194], [0.128, 0.318 + y0, 0.194]], Obj(w=0.03, t=0.011,
        corner=0.5))
    spine = [[0.205, 0.708], [0.185, 0.722], [0.08, 0.719], [-0.08, 0.718], [-0.165, 0.735], [-0.198, 0.785], [-0.21,
        0.817]]
    def fn(u=undefined, v=undefined, *_):
        s = 2 * u - 1
        z, y = take(curveAt(spine, v), 2)
        w = 0.1775 * (1 - 0.18 * bump(v, 0, 0.14) - 0.12 * bump(v, 1, 0.14))
        return [s * w, y + y0 + 0.012 * s * s * bump(v, 0.45, 0.3), z + 0.035 * s * s * max(0, (v - 0.62) / 0.38)]
    at.shell("seat", p.wood, fn, Obj(nu=20, nv=34, thickness=0.011))
    return p.finish(Obj(seat=Obj(node=swivel, y=0.724 + y0, z=0, width=0.33, depth=0.36, frontZ=0.2, rail=[0.318 + y0,
        0.209], backPitch=0.25, backHeight=0.82 + y0), rest=[merge(footRest([0, 0.325 + y0, 0.194], 0.24, 0.03,
        swivel))], grips=[railGrip([0, 0.808 + y0, -0.207], 0.014, 0.2, swivel)], api=Obj(setSwivel=swivelOf(swivel)),
        anchors=Obj(swivel=swivel), info=Obj(footRailY=(0.3235 + y0) * p.s)))

KNOTTED = chair("knotted_fibre", Obj(label="Knotted-fibre lounge chair", factory="createKnottedChair", eraStart=1996,
    eraEnd=None, culture=["dutch"], style="contemporary", status="original", seatY=0.27, dims=Obj(w=0.51, d=0.62,
    h=0.73, basis="rec", src="VAM_O115748"), materials=["nylon"], mass=Obj(value=3, lo=1.8, hi=4, basis="assumed",
    src="ASSUMED"), src=["VAM_O115748", "VAM_O1299501"], body=Obj(mesh=Obj(cord=Obj(density=670), knot=Obj(density=670),
    edge=Obj(density=670)), fallback="nylon"),
    note="Uncertain mass: none is recorded. The rope is modelled thick for legibility; carbon and aramid cord in epoxy with the air between its strands is weighed at an assumed 670 kg per cubic metre."))

def createKnottedChair(K=undefined, parent=undefined, opts=undefined, *_):
    """Rope knotted into a slack net, hung in a chair's shape and frozen in resin, legs and all."""
    if opts is undefined:
        opts = Obj()
    p = startPiece(K, parent, "KnottedChair", KNOTTED, opts, Obj(cover="parchment"))
    cord = p.cover
    spine = [[0.285, 0.365], [0.19, 0.335], [0.05, 0.287], [-0.085, 0.284], [-0.175, 0.365], [-0.225, 0.5], [-0.258,
        0.62], [-0.288, 0.715]]
    def surface(u, v=undefined, *_):
        s = 2 * u - 1
        z, y = take(curveAt(spine, v), 2)
        k = s * s
        # The net hangs from its rim, so the middle bellies down in the seat and back in the rest.
        slack = (1 - k) * bump(v, 0.32, 0.28)
        return [s * (0.248 - 0.022 * bump(v, 0.55, 0.22)), y - 0.026 * slack + 0.045 * k * bump(v, 0.35,
            0.25) - 0.016 * k * max(0, v - 0.8) * 5, z - 0.03 * (1 - k) * max(0, (v - 0.55) / 0.45) + 0.04 * k * max(0,
            (v - 0.5) / 0.5)]
    across = 6
    rows = 10
    def wobble(i, j, salt):
        return math.sin(i * 12.9898 + j * 78.233 + salt * 37.719)
    # Knots sit on a lozenge lattice and never quite in line; the rim holds the outermost.
    def node(i, j, *_):
        u, v = i / across, j / rows
        free = 1 if i > 0 and i < across and j > 0 and j < rows else 0
        q = surface(min(1, max(0, u + 0.012 * free * wobble(i, j, 1))), min(1, max(0, v + 0.008 * free * wobble(i, j,
            2))))
        return q
    ROPE = 0.0062
    knots = []
    ropes = []
    j = 0
    while j <= rows:
        i = 0.5 if truthy(rem(j * 2, 2)) else 0
        while i <= across:
            at = node(i, j)
            knots.append([*at, 0.0135 + 0.0012 * wobble(i, j, 3), 0.0118, 0.0135])
            for di in [-0.5, 0.5]:
                if j + 0.5 > rows or i + di < 0 or i + di > across:
                    continue
                ropes.append([at, node(i + di, j + 0.5)])
            i += 1
        j += 0.5
    # Between two knots a slack rope droops a few millimetres.
    for a, b, *_ in ropes:
        run = math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])
        droop = 0.075 * run
        p.sweep("cord", cord, [[mix(a[0], b[0], u), mix(a[1], b[1], u) - droop * 4 * u * (1 - u), mix(a[2], b[2],
            u)] for u in [0, 0.25, 0.5, 0.75, 1]], Obj(r=ROPE, segments=7)).userData.nxNoCollide = True
    # The knots are what a sitter rests on, so they alone stand for the net in collisions.
    p.beads("knot", cord, knots, 9)
    # Doubled rope runs round the rim, dipping between the knots that hang from it.
    loop = []
    for i in range(across * 4 + 1):
        loop.append([i / (across * 4), 0, i % 4])
    for j in range(1, rows * 4 + 1):
        loop.append([1, j / (rows * 4), j % 4])
    for i in range(across * 4 - 1, -1, -1):
        loop.append([i / (across * 4), 1, rem(i, 4)])
    for j in range(rows * 4 - 1, 0, -1):
        loop.append([0, j / (rows * 4), rem(j, 4)])
    def fn(item):
        u, v, k = take(item, 3)
        q = surface(u, v)
        return [q[0], q[1] - 0.004 * math.sin(k * PI / 4), q[2]]
    rim = [fn(v) for v in loop]
    p.sweep("edge", cord, rim, Obj(r=0.0098, segments=10, closed=True))
    # Legs: four ropes gathered from the rim and bound with knots on the way down.
    bindings = []
    for sx in SIDES:
        for v, foot in [[0.05, [0.236, 0.264]], [0.47, [0.222, -0.258]]]:
            waist = [sx * foot[0], 0.2, foot[1] * 0.96]
            for dv in [-1, 0, 1, 2] if v < 0.1 else [-1.5, -0.5, 0.5, 1.5]:
                from_ = surface(0.8 if sx > 0 else 0.2, 0) if dv < 0 and v < 0.1 else surface(1 if sx > 0 else 0,
                    v + dv * 0.05)
                low = [sx * foot[0] + 0.0055 * math.cos(dv * 1.6 + 0.7), 0.006, foot[1] + 0.0055 * math.sin(dv * 1.6
                    + 0.7)]
                p.sweep("edge", cord, [*curve([from_, [mix(from_[0], waist[0], 0.72), mix(from_[1], waist[1], 0.55),
                    mix(from_[2], waist[2], 0.72)], waist], 9), [mix(waist[0], low[0], 0.5) + 0.004 * dv, 0.1,
                    mix(waist[2], low[2], 0.5)], low], Obj(r=0.0072, segments=8))
            for y, r in [[0.2, 0.0185], [0.108, 0.0175]]:
                bindings.append([mix(sx * foot[0], waist[0], y / 0.2), y, mix(foot[1], waist[2], y / 0.2), r, r * 0.78,
                    r])
            p.lathe("edge", cord, [[0, 0], [0.018, 0], [0.0205, 0.009], [0.016, 0.022], [0, 0.027]], sx * foot[0], 0,
                foot[1], 14)
    p.beads("edge", cord, bindings, 12)
    return p.finish(Obj(seat=Obj(y=0.27, x=node(div(across, 2), 3)[0], z=node(div(across, 2), 3)[2], width=0.46,
        depth=0.4, frontZ=0.285, pitch=0.16, backPitch=0.35, backHeight=0.73, sink=0.01), grips=[railGrip([0, 0.715,
        -0.318], 0.0125, 0.3)]))

CHAIR_FACTORIES = freeze_data(Obj(createEgyptianFoldingStool=createEgyptianFoldingStool,
    createLionLegChair=createLionLegChair, createKlismos=createKlismos, createIronCurule=createIronCurule,
    createHorseshoeFoldingChair=createHorseshoeFoldingChair, createSavonarola=createSavonarola,
    createGlastonbury=createGlastonbury, createWindsor=createWindsor, createChippendale=createChippendale,
    createAsesedwa=createAsesedwa, createMilkingStool=createMilkingStool, createShakerChair=createShakerChair,
    createLadderRocker=createLadderRocker, createBentwoodChair=createBentwoodChair, createTubChair=createTubChair,
    createStrapTubeChair=createStrapTubeChair, createPavilionChair=createPavilionChair,
    createShellLounge=createShellLounge, createShellOttoman=createShellOttoman, createSCantilever=createSCantilever,
    createZaisu=createZaisu, createTaskChair=createTaskChair, createKnottedChair=createKnottedChair,
    createLoopBarStool=createLoopBarStool))

CHAIR_ROWS = freeze_data(values(ROWS))
