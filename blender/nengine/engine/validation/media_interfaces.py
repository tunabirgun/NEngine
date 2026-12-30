# SPDX-License-Identifier: MIT
# Translated from src/validation/media_interfaces.js. Do not edit.
"""NEngine Media Interface Gates

Checks that the frames a character works by agree with the object as modelled, on displays,
keyboards, books and writing tools. The general anchor audit knows the shape of a frame; these
gates compare its claims with the lit face, the caps, the paper and the tip.

  SCREEN_INTERFACE  BACKWARDS, OFF_FACE, SIZE, SAGITTA, LUMINANCE
  KEY_INTERFACE     PITCH, SPACING, TRAVEL
  PAPER_INTERFACE   PAGE_MASS, THICKNESS
  TIP_INTERFACE     OFF_TIP, GRIP_REACH

Reads the scene only. Metres, kilograms and cd/m^2.
"""
import math
from ..js import (Obj, at as js_at, div, fields, freeze_data, get, irange, iround, join, max_pair, merge, min_,
    min_pair, power, push, slice_of, take, text, truthy, undefined)
from ..core.three import THREE
from ..library.anchors import anchorAxis, anchorPoint, anchorsOf

MEDIA_VIOLATION_CODES = freeze_data(Obj(screen="SCREEN_INTERFACE", keys="KEY_INTERFACE", paper="PAPER_INTERFACE",
    tip="TIP_INTERFACE"))

MEDIA_LIMITS = freeze_data(Obj(facing=0.9,  # cosine between the frame and the lit face
faceGap=0.002,  # m between the frame's origin and the lit face
sizeTolerance=0.02,  # share of the declared width, height and pitch
sagittaSlack=0.0015,  # m
luminance=freeze_data([5, 4000]),  # cd/m^2, from a dim monochrome panel to a highlight
typingPitch=freeze_data([0.0165, 0.0205]),  # m; DIN 2111 gives 19 mm +/- 1 mm, notebooks run tighter
keypadPitch=freeze_data([0.006, 0.03]),  # m
typingTravel=freeze_data([0.0005, 0.02]),  # m
keypadTravel=freeze_data([0.0002, 0.006]),  # m
typingColumns=10, pageMass=0.12,  # share of the mass that follows from leaves and grammage
blockThickness=0.2,  # share of the thickness that follows from leaves and caliper
tipGap=0.001,  # m
gripReach=freeze_data([0.018, 0.055]),  # m from the tip to the tripod hold
))

def round(v, n=undefined, *_):
    if n is undefined:
        n = 4
    return div(iround(v * power(10, n)), power(10, n))

def within(v, item, slack=undefined, *_):
    lo, hi = take(item, 2)
    if slack is undefined:
        slack = 1e-9
    return v >= lo - slack and v <= hi + slack

_inverse = THREE.Matrix4()
_basis = THREE.Matrix4()
_p = THREE.Vector3()
_q = THREE.Vector3()
_r = THREE.Vector3()
_n = THREE.Vector3()
_x = THREE.Vector3()
_y = THREE.Vector3()
_z = THREE.Vector3()

# World to frame coordinates, with the frame's own axes and metres.
def toFrame(frame):
    _basis.makeBasis(anchorAxis(frame, "x", _x), anchorAxis(frame, "y", _y), anchorAxis(frame, "z", _z))
    _basis.setPosition(anchorPoint(frame, _p))
    return _inverse.copy(_basis).invert()

def ownMeshes(obj, visit):
    def walk(o, *_):
        if o != obj and get(o.userData.nx, "prop"):
            return
        if get(o, "isMesh") and get(get(o.geometry, "attributes"), "position"):
            visit(o)
        for child in o.children:
            walk(child)
    walk(obj)

def checkScreen(obj, frame, scale, L, fail):
    face = None
    def fn(o=undefined, *_):
        nonlocal face
        if o.name.endswith(".screenFace"):
            face = o
    ownMeshes(obj, fn)
    if not face:
        fail("screen", "OFF_FACE", None, "a child mesh named <name>.screenFace", "has a screen frame but no lit face",
            Obj(action="add_face"))
        return
    pos = face.geometry.attributes.position
    index = face.geometry.index
    # Area-weighted normal of the lit face, taken from its winding rather than stored normals.
    sum = _n.set(0, 0, 0)
    for i in irange(0, index.count, 3):
        _p.fromBufferAttribute(pos, index.getX(i)).applyMatrix4(face.matrixWorld)
        _q.fromBufferAttribute(pos, index.getX(i + 1)).applyMatrix4(face.matrixWorld).sub(_p)
        _r.fromBufferAttribute(pos, index.getX(i + 2)).applyMatrix4(face.matrixWorld).sub(_p)
        sum.add(_q.cross(_r))
    facing = sum.normalize().dot(anchorAxis(frame, "z", _z))
    if facing < L.facing:
        fail("screen", "BACKWARDS", round(facing), L.facing,
            "has a screen frame that does not face the way its lit face does", Obj(action="flip_frame"))
        return
    inverse = toFrame(frame)
    minX = math.inf
    maxX = -math.inf
    minY = math.inf
    maxY = -math.inf
    deep = 0
    near = math.inf
    for i in irange(pos.count):
        _p.fromBufferAttribute(pos, i).applyMatrix4(face.matrixWorld).applyMatrix4(inverse)
        minX = min_pair(minX, _p.x)
        maxX = max_pair(maxX, _p.x)
        minY = min_pair(minY, _p.y)
        maxY = max_pair(maxY, _p.y)
        deep = max_pair(deep, -_p.z)
        near = min_pair(near, math.hypot(_p.x, _p.y, _p.z))
    if near > L.faceGap * scale:
        fail("screen", "OFF_FACE", round(near), round(L.faceGap * scale),
            f"puts its screen frame {text(round(near * 1000, 1))} mm from the lit face", Obj(action="move_frame"))
    live = get(obj.userData.info, "display")
    whole = not live or live.raster >= 0.98
    if whole:
        # A tube that is switching off shows less than its face, so size is judged at full raster only.
        size = [div(maxX - minX, scale), div(maxY - minY, scale)]
        for k, want in [[0, frame.width], [1, frame.height]]:
            if abs(div(size[k], want) - 1) > L.sizeTolerance:
                fail("screen", "SIZE", round(size[k]), round(want),
                    f"lights {text(round(size[k], 3))} m of a declared {text(round(want, 3))} m",
                    Obj(action="set_screen", width=round(size[0]), height=round(size[1])))
        round2 = (frame.cornerRadius or 0) * 0.42 * 2  # rounded corners never reach the full depth
        if abs(div(deep, scale) - frame.sagitta) > L.sagittaSlack + div(frame.sagitta * round2, math.hypot(frame.width,
                frame.height)) * 2:
            fail("screen", "SAGITTA", round(div(deep, scale), 5), round(frame.sagitta, 5),
                "declares a curvature its face does not have", Obj(action="set_screen", sagitta=round(div(deep, scale),
                5)))
    if not within(frame.luminance, L.luminance):
        fail("screen", "LUMINANCE", frame.luminance, slice_of(L.luminance), f"claims {text(frame.luminance)} cd/m^2",
            Obj(action="set_screen"))

def checkKeys(obj, frame, scale, L, fail):
    if frame.rows * frame.columns < 2:
        return
    typing = frame.columns >= L.typingColumns
    pitch = L.typingPitch if typing else L.keypadPitch
    for k in ["keyPitch", "rowPitch"]:
        if not within(frame[k], pitch):
            fail("keys", "PITCH", round(frame[k], 5), slice_of(pitch),
                f"spaces its keys {text(round(frame[k] * 1000, 1))} mm apart; fingers need {join([v * 1000 for v in pitch], " to ")} mm",
                Obj(action="set_pitch", to=round(min_pair(pitch[1], max_pair(pitch[0], frame[k])), 5)))
    travel = L.typingTravel if typing else L.keypadTravel
    if not within(frame.travel, travel):
        fail("keys", "TRAVEL", round(frame.travel, 5), slice_of(travel),
            f"gives its keys {text(round(frame.travel * 1000, 2))} mm of travel", Obj(action="set_travel"))
    keyPoint = (obj.userData.api or Obj()).keyPoint
    rows = get(get(obj.userData.info, "keyboard"), "rows")
    if not keyPoint or not truthy(rows):
        return
    # Two caps of one unit in the middle row and the one behind it show the real spacing.
    row = math.floor(len(rows) / 2)
    col = min_pair(2, rows[row] - 2)
    across = div(keyPoint(row, col, _p).distanceTo(keyPoint(row, col + 1, _q)), scale)
    if abs(div(across, frame.keyPitch) - 1) > L.sizeTolerance:
        fail("keys", "SPACING", round(across, 5), round(frame.keyPitch, 5), "declares a key pitch its caps do not have",
            Obj(action="set_pitch", to=round(across, 5)))
    _basis.identity()
    inverse = toFrame(frame)
    z0 = keyPoint(row, col, _p).applyMatrix4(inverse).z
    z1 = keyPoint(row - 1, col, _q).applyMatrix4(inverse).z
    if abs(div(div(z0 - z1, scale), frame.rowPitch) - 1) > 0.25:
        fail("keys", "SPACING", round(div(z0 - z1, scale), 5), round(frame.rowPitch, 5),
            "declares a row pitch its caps do not have", Obj(action="set_pitch", to=round(div(z0 - z1, scale), 5)))

def checkPaper(obj, L, fail):
    paper = (obj.userData.info or Obj()).paper
    body = obj.userData.nx.physics
    if not paper or not body:
        return False
    leaves, leafWidth, leafHeight, grammage, caliper, cover = fields(paper, leaves=undefined, leafWidth=undefined,
        leafHeight=undefined, grammage=undefined, caliper=undefined, cover=0)
    expected = leaves * leafWidth * leafHeight * grammage + cover
    if abs(div(body.mass, expected) - 1) > L.pageMass:
        fail("paper", "PAGE_MASS", round(body.mass, 5), round(expected, 5),
            f"weighs {text(round(body.mass, 3))} kg, but {text(leaves)} leaves of {text(round(grammage * 1000, 0))} g/m^2 and their cover weigh {text(round(expected, 3))} kg",
            Obj(action="set_density", factor=round(div(expected, body.mass))))
    if leaves > 1 and body.bounds:
        block = leaves * caliper
        across = min_(*[body.bounds.max[k] - body.bounds.min[k] for k in [0, 1, 2]])
        if across < block * (1 - L.blockThickness):
            fail("paper", "THICKNESS", round(across, 5), round(block, 5),
                f"is {text(round(across * 1000, 1))} mm thick, thinner than its own {text(leaves)} leaves",
                Obj(action="resize"))
    return True

def checkTip(obj, scale, L, fail):
    src = obj.userData.anchors if truthy(obj.userData.anchors) else Obj()
    nib, axis = src.nib, src.axis
    tip = (obj.userData.info or Obj()).tip
    if not nib or not axis or not tip:
        return False
    _inverse.copy(axis.matrixWorld).invert()
    front = math.inf
    def fn(o=undefined, *_):
        nonlocal front
        pos = o.geometry.attributes.position
        for i in irange(pos.count):
            front = min_pair(front, _p.fromBufferAttribute(pos, i).applyMatrix4(o.matrixWorld).applyMatrix4(_inverse).y)
    ownMeshes(obj, fn)
    at = nib.getWorldPosition(_p).applyMatrix4(_inverse).y
    if abs(at - front) > L.tipGap:
        fail("tip", "OFF_TIP", round(at - front, 5), L.tipGap,
            f"marks its tip {text(round(abs(at - front) * 1000, 1))} mm from the end of the point",
            Obj(action="move_frame", by=round(front - at, 5)))
    grip = get(get(anchorsOf(obj), "grips"), 0)
    if grip:
        reach = div(anchorPoint(grip, _q).distanceTo(nib.getWorldPosition(_p)), scale)
        if not within(reach, L.gripReach):
            fail("tip", "GRIP_REACH", round(reach), slice_of(L.gripReach),
                f"is held {text(round(reach * 1000, 0))} mm from its tip", Obj(action="move_frame"))
    return True

def auditMediaInterfaces(root, opts=undefined):
    """Runs every gate on the tagged objects under `root`."""
    if opts is undefined:
        opts = Obj()
    L = merge(MEDIA_LIMITS, opts)
    root.updateMatrixWorld(True)
    violations = []
    stats = Obj(screens=0, keyboards=0, papers=0, tips=0)
    def fn(obj, *_):
        nx = obj.userData.nx
        if not nx or not truthy(nx.anchors) and not nx.physics:
            return
        id = get(nx.prop, "id") or get(nx.furniture, "id") or obj.name or obj.uuid
        scale = obj.getWorldScale(_x).y
        def fail(gate, subcode=undefined, measured=undefined, required=undefined, message=undefined,
                suggestedFix=undefined, *_):
            return push(violations, Obj(code=MEDIA_VIOLATION_CODES[gate], severity="hard", subcode=subcode, ids=[id],
                measured=measured, required=required, message=f"{text(id)} {text(message)}",
                suggestedFix=merge(Obj(id=id), suggestedFix)))
        if get(nx.anchors, "screen"):
            stats.screens += 1
            checkScreen(obj, nx.anchors.screen, scale, L, fail)
        if get(nx.anchors, "keyPlane"):
            stats.keyboards += 1
            checkKeys(obj, nx.anchors.keyPlane, scale, L, fail)
        if checkPaper(obj, L, fail):
            stats.papers += 1
        if checkTip(obj, scale, L, fail):
            stats.tips += 1
    root.traverseVisible(fn)
    counts = Obj()
    for v in violations:
        counts[v.code] = (js_at(counts, v.code) or 0) + 1
    return Obj(ok=len(violations) == 0, violations=violations, counts=counts, stats=stats)

