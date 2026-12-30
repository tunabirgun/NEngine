# SPDX-License-Identifier: MIT
# Translated from src/validation/strap_clearance.js. Do not edit.
from ..js import JsTypeError, Obj, RangeError, Regex, fields, flat, get, is_finite, text, undefined
from ..characters.clothing import assertClothesDraped
from .connection_audit import piecesOf, pieceGap
from .proof import withChecked
from .surface_clearance import createSurfaceClearanceProbe
from .audit_input import isStageShown

def garmentPart(m):
    return m.userData.nxGarment or Regex("\\.(arm|pelvis|torsoUpper|torsoLower|collar|collarBand|lapel|coatFront\\w*Mesh|tail\\w*Mesh)$").test(m.name)

def packPart(m):
    return Regex("\\.(strap|buckle|backPad|body|sidePocket|trim)$").test(m.name)

# Cache geometry and index correspondence during each continuous wear
# interval. A fresh probe is needed after a cut or a change of wearer.
def watchStraps(figure, prop, clearance=0.001):
    straps = []
    garments = []
    def fn(m, *_):
        if get(m, "isMesh") and packPart(m) and isStageShown(m):
            straps.append(m)
    prop.traverse(fn)
    def fn_2(m, *_):
        if get(m, "isMesh") and garmentPart(m) and isStageShown(m):
            garments.append(m)
    figure.root.traverse(fn_2)
    return createSurfaceClearanceProbe(flat([[Obj(a=a, b=b, clearance=clearance,
        id=text(b.name) + "." + text(i) + "/" + text(a.name)) for a in garments] for i, b in enumerate(straps)]))

def auditStrapClearance(opts=undefined):
    """Inspect a worn backpack after applying the pose. Measure actual triangles
    on both walls of each garment, including sleeve caps and trim. The gap
    search stops at 20 mm because the straps should sit closer than that.
    """
    figure, prop, minimum = fields(opts, figure=undefined, prop=undefined, minimum=0.001)
    if not get(figure, "root") or get(get(get(prop, "userData"), "info"), "kind") != "backpack":
        raise JsTypeError("Expected a figure and worn backpack")
    if not is_finite(minimum) or minimum < 0 or minimum >= 0.020:
        raise RangeError("Expected clearance between 0 and 20 mm")
    assertClothesDraped(figure, "auditStrapClearance")
    clothes = piecesOf(figure.root, Obj(split=False, skip=lambda m, *_: not garmentPart(m)))
    parts = piecesOf(prop, Obj(split=False, skip=lambda m, *_: not packPart(m)))
    violations = []
    gaps = []
    checked = Obj(straps=0, buckles=0, pads=0, garments=len(clothes), pairs=0)
    for part in parts:
        name = part.mesh.name
        strap = name.endswith(".strap")
        if strap:
            checked.straps += 1
        if name.endswith(".buckle"):
            checked.buckles += 1
        if name.endswith(".backPad"):
            checked.pads += 1
        nearest = None
        gap = 0.020
        for cloth in clothes:
            d = pieceGap(part, cloth, Obj(far=gap))
            if d < gap:
                gap = d
                nearest = cloth.mesh.name
            checked.pairs += 1
        gaps.append(Obj(part=name, garment=nearest, gap=gap))
        if not is_finite(gap) or gap == 0 or gap < minimum:
            violations.append(Obj(code="STRAP_CLEARANCE", id=name, garment=nearest, measured=gap, required=minimum,
                message=f"{text(name)} is too close to or crosses {text(nearest)}"))
        elif strap and gap >= 0.020:
            violations.append(Obj(code="STRAP_FLOAT", id=name, measured=gap, required=0.020,
                message=f"{text(name)} has no support from the garment"))
    if checked.straps != 2 or checked.buckles != 2 or checked.pads != 3:
        violations.append(Obj(code="STRAP_MISSING", id=prop.name,
            message="Expected two straps, two buckles and three back pads"))
    return withChecked(Obj(violations=violations, gaps=gaps), checked, Obj(name="auditStrapClearance"))

