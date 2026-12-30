# SPDX-License-Identifier: MIT
# Translated from src/validation/body_map.js. Do not edit.
"""NEngine Figure Part Map and Allowed Contact Table

Maps every drawn mesh under a figure into named body parts (head, neck, hair, long hair, hat,
glasses, trunk, upper arms, forearms, palms, five digits per articulated hand, thighs, shins,
feet, and hanging cloth sheets) and defines the allowed penetration depth for every pair of
parts, between two people, and between a person and a scene object.

Any visible mesh below a figure that matches no rule is reported in `parts.unknown` so new
clothes or attachments cannot slip past the gate (`PART_UNKNOWN`). Fewer than 15 drawn parts
throws, because the stage is switched off.
"""
import math
from ..js import (Error, Int32Array, Int8Array, JsTypeError, List, Map, Obj, RangeError, Regex, Set, at, default,
    define_property, div, entries, fields, fill, freeze_data, get as js_get, has_own, i32, irange, is_finite, is_number,
    join, keys, length, map_with, max_, max_pair, merge, min_pair, replace, slice_of, text, truthy, undefined)
from ..core import three as T
from .solid_depth import createSolid, geometryIndex, outerWallIndex

# Allowed contact depths in metres at `RIG.height` (1.768 m), scaled linearly with `figure.scale`.
# Anything not covered by a specific pair rule uses `default`.
# TALK_LIMITS.inBody; any hand, forearm, leg, head or trunk against another part
BODY_CONTACTS = freeze_data(Obj(default=0.004,
digitDigit=0.002,  # HAND_CONTACT_TOLERANCE (1.2 mm) + facets; max 1.7 mm in 58,000 frames
digitPalm=0.003,  # estimate; outer 36 mm of finger, 26 mm of thumb
upperarmTrunk=0.004,  # outside 170 mm round shoulder
forearmUpperarm=0.012,  # soft contact at full bend outside 135 mm round elbow
thighShin=0.012,  # soft contact at full bend outside 170 mm round knee
thighThigh=0.006,  # seated legs may press, outside 170 mm round both hips
legLegCloth=0.006,  # thigh, knee or shin against other leg's shin/knee in one-piece cloth; simple figures use 4 mm
thighTrunk=0.004,  # outside 240 mm round hip; skipped under one-piece cloth
handHair=0.012,  # HAIR_LIMITS.press
hairTrunk=0.004,  # HAIR_LIMITS.collar
handHeld=0.003,  # HAND_CONTACT_TOLERANCE + facets for a held prop
seatCushion=0.010,  # thigh or trunk on a cushioned seat (`seat.sink` set)
seatHard=0.004,  # thigh or trunk on a hard seat
seatFrontThigh=0.012,  # thigh at the front edge of a seat (hard or cushioned)
otherPerson=0.004,  # between two people (same as inside one person)
))

MIN_FIGURE_PARTS = 15
DIGIT_NAMES = freeze_data(["thumb", "index", "middle", "ring", "little"])

HEAD_GROUP = Set(["head", "neck", "hair", "longhair", "hat", "glasses"])
HAND_BASE = Set(["palm", *DIGIT_NAMES])
TRUNK_TRIM_RE = Regex("\\.(collar|lapel|lapelCloth|button|apronBand|apronTie|apronStrap)$")
TRUNK_TRIM_SOLID_RE = Regex("\\.(collar|lapel|lapelCloth|apronBand|apronTie|apronStrap)$")

# Half-thickness in metres at 1.768 m for between-frame sweep step sizing.
HALF_THICKNESS = freeze_data(Obj(thumb=0.007, index=0.007, middle=0.007, ring=0.007, little=0.007, palm=0.014,
    forearm=0.020, upperarm=0.025, shin=0.028, thigh=0.035, foot=0.020, head=0.030, neck=0.030, hair=0.030,
    longhair=0.030, hat=0.030, glasses=0.007, trunk=0.050))

def isShown(obj):
    cur = obj
    while cur:
        if not cur.visible:
            return False
        cur = cur.parent
    return True

def baseOfPart(name):
    return name if name.startswith("cloth:") else replace(name, Regex("[RL]$"), "")

def sideOfPart(name):
    return slice_of(name, -1) if not name.startswith("cloth:") and Regex("[RL]$").test(name) else ""

def isHandBase(base):
    return HAND_BASE.has(base)

def isHandPart(name):
    return HAND_BASE.has(baseOfPart(name))

def figureWorldScale(figure):
    """Effective world scale of `figure`: `figure.scale` multiplied by the world matrix scale of
    `figure.root` (handles scaled parent groups such as `scale = 2` or `0.5`, staying positive under
    mirrored transforms).
    """
    base = default(js_get(figure, "scale"), 1)
    root = js_get(figure, "root")
    if not js_get(root, "matrixWorld"):
        return base
    e = root.matrixWorld.elements
    sx = math.hypot(e[0], e[1], e[2])
    sy = math.hypot(e[4], e[5], e[6])
    sz = math.hypot(e[8], e[9], e[10])
    ws = (sx + sy + sz) / 3
    return base * ws if is_finite(ws) and ws > 1e-6 else base

def partHalfThickness(part):
    s = figureWorldScale(part.figure)
    if part.base.startswith("cloth:"):
        return 0.007 * s
    return default(at(HALF_THICKNESS, part.base), 0.020) * s

def splitArticulatedHand(rig, mesh, handSpace):
    """Splits a seamless articulated hand mesh into thumb, four fingers, and palm.
    Every digit ends in a tip pole of triangle valence 16. `hand_mesh.js` emits the five digit tip
    poles in ascending vertex-index order `[thumb, index, middle, ring, little]` on both hands, so
    reading them in vertex-index order stays exact even when fingers are tightly curled on frame 0.
    """
    idx = geometryIndex(mesh.geometry)
    pos = mesh.geometry.attributes.position
    n = pos.count
    valence = Int32Array(n)
    for i in range(len(idx)):
        valence[idx[i]] += 1

    rawPoles = []
    for i in irange(n):
        if at(valence, i) == 16:
            rawPoles.append(i)
    if len(rawPoles) != 5:
        raise Error(f"bodyPartsOf: articulated hand \"{text(mesh.name)}\" has {len(rawPoles)} digit tips (expected 5)")
    # In hand_mesh.js, the five valence-16 tip poles appear in ascending vertex-index order
    # [thumb, index, middle, ring, little] for both left and right hands in every pose.
    poles = rawPoles

    near = [Set() for _ in irange(n)]
    for t in range(0, len(idx), 3):
        a = idx[t]
        b = at(idx, t + 1)
        c = at(idx, t + 2)
        near[a].add(b).add(c)
        near[b].add(a).add(c)
        near[c].add(a).add(b)

    owner = fill(Int8Array(n), -1)
    lengths = rig.form.lengths
    curPos = T.Vector3()
    prevMean = T.Vector3()
    nextMean = T.Vector3()

    # Walk rings of 16 vertices back from each tip to the web (`solid` root belongs to the palm).
    for d in range(5):
        solidRoot = 0.035 if d == 0 else 0.0222
        maxLen = lengths[3 * d] + lengths[3 * d + 1] + lengths[3 * d + 2] - solidRoot
        ring = [poles[d]]
        prevMean.fromBufferAttribute(pos, poles[d])
        owner[poles[d]] = d
        dist = 0
        while True:
            next_ = Set()
            for i in range(len(ring)):
                for nb in at(near, ring[i]):
                    if owner[nb] < 0:
                        next_.add(nb)
            if next_.size != 16:
                break
            nextMean.set(0, 0, 0)
            for nb in next_:
                nextMean.add(curPos.fromBufferAttribute(pos, nb))
            nextMean.divideScalar(16)
            dist += nextMean.distanceTo(prevMean)
            if dist > maxLen + 0.0012:
                break
            prevMean.copy(nextMean)
            ring = [*next_]
            for i in range(len(ring)):
                owner[ring[i]] = d

    triBuckets = [[], [], [], [], [], []]
    for t in range(0, len(idx), 3):
        a = idx[t]
        b = at(idx, t + 1)
        c = at(idx, t + 2)
        oa = owner[a]
        ob = owner[b]
        oc = owner[c]
        bucket = oa if oa >= 0 and oa == ob and ob == oc else 5
        triBuckets[bucket].extend([a, b, c])

    names = [*DIGIT_NAMES, "palm"]
    def fn(tris, d):
        solid = createSolid(mesh, Obj(index=tris, space=handSpace, tag=names[d]))
        solid.digit = d
        if d < 5:
            solid.pole = poles[d]
        return solid
    return map_with(triBuckets, fn)

def bodyPartsOf(figure, opts=undefined):
    """Extracts all drawn body parts of a figure as `[{ name, solids, ... }]`.
    Unrecognized visible meshes are attached on `parts.unknown` (non-enumerable) for `PART_UNKNOWN`,
    and `parts.knownMeshes` holds every mesh under `figure.root` accounted for by the map.
    When `includeHidden` is true, hidden sub-meshes (e.g. a hat toggled on in a later frame) are
    still mapped onto their parts so per-frame visibility changes can activate/deactivate them
    without freezing frame-0 visibility. Throws a `RangeError` if fewer than 15 parts are shown.
    """
    space, handSpace, includeHidden = fields(opts, space=0.012, handSpace=0.006, includeHidden=False)
    if not js_get(figure, "root") or not isinstance(figure.limbs, list):
        raise JsTypeError("bodyPartsOf: expected a figure from createFigure()")
    map = Map()
    def get(name, *_):
        part = map.get(name)
        if not part:
            part = Obj(figure=figure, name=name, base=baseOfPart(name), side=sideOfPart(name), solids=[], hand="",
                digit=-1, mitten=False, limb=None, sheet=False, longCoat=False, deepHem=False)
            map.set(name, part)
        return part

    def sideChar(s):
        return "L" if s > 0 else "R"
    taken = Set()
    allMeshes = []
    def fn(o, *_):
        if js_get(o, "isMesh") and (includeHidden or isShown(o)):
            allMeshes.append(o)
    figure.root.traverse(fn)

    clothParts = default(js_get(figure.garments, "parts"), [])
    hasCloth = len(clothParts) > 0
    if hasCloth:
        # Cut one-piece sleeves and trouser legs 66 mm (arm) and 80 mm (leg) from the middle joint
        # using `uv.y` so end caps sit in clean ovals outside the sharp crease of a bend.
        sleeveMeshes = [m for m in clothParts if Regex("\\.sleeve$").test(m.name)]
        trouserMeshes = [m for m in clothParts if Regex("\\.trouser$").test(m.name)]
        si = 0
        ti = 0
        for limb in figure.limbs:
            if limb.a.visible:
                continue
            m = sleeveMeshes[(si := si + 1) - 1] if limb.arm else trouserMeshes[(ti := ti + 1) - 1]
            if not m or not includeHidden and not isShown(m):
                continue
            taken.add(m)
            uv = m.geometry.attributes.uv
            outer = outerWallIndex(m.geometry)
            upper = []
            lower = []
            bend = []
            w = 0.066 if limb.arm else 0.080
            for t in range(0, len(outer), 3):
                a = outer[t]
                b = at(outer, t + 1)
                c = at(outer, t + 2)
                y = max_(uv.getY(a), uv.getY(b), uv.getY(c))
                dest = upper if y > -limb.l1 + w else bend if y > -limb.l1 - w else lower
                dest.extend([a, b, c])
            sc = sideChar(limb.side)
            upPart = get(f"{"upperarm" if limb.arm else "thigh"}{sc}")
            loPart = get(f"{"forearm" if limb.arm else "shin"}{sc}")
            upPart.limb = loPart.limb = limb
            if len(upper):
                upPart.solids.append(createSolid(m, Obj(index=upper, space=space, tag="cloth")))
            if len(lower):
                loPart.solids.append(createSolid(m, Obj(index=lower, space=space, tag="cloth")))
            if len(bend):
                loPart.solids.append(createSolid(m, Obj(index=bend, space=space, tag="bend")))

    # Separate-solid limb pieces (simple panel figures, or limbs without one-piece tubes).
    wristEnds = Map()
    for limb in figure.limbs:
        sc = sideChar(limb.side)
        upPart = get(f"{"upperarm" if limb.arm else "thigh"}{sc}")
        loPart = get(f"{"forearm" if limb.arm else "shin"}{sc}")
        upPart.limb = loPart.limb = limb
        if limb.arm:
            wristEnds.set(limb.end, sc)
        for part, list_ in [[upPart, [limb.a, limb.shoulder]], [loPart, [limb.b, limb.joint]]]:
            for m in list_:
                taken.add(m)
                if isShown(m) or includeHidden and not hasCloth:
                    tag = "joint" if m == limb.joint or m == limb.shoulder else "link"
                    part.solids.append(createSolid(m, Obj(space=space, tag=tag)))

    prefix = default(figure.name, "")
    unknown = []

    for mesh in allMeshes:
        if taken.has(mesh):
            continue
        q = slice_of(mesh.name, length(prefix)) if prefix and mesh.name.startswith(prefix) else mesh.name
        def addSolid(partName, opts=undefined):
            if opts is undefined:
                opts = Obj()
            solid = createSolid(mesh, merge(Obj(space=space, tag=q or mesh.name or partName), opts))
            get(partName).solids.append(solid)
            return solid

        hit = undefined
        if Regex("\\.garment$").test(q):
            s = addSolid("trunk", Obj(outerOnly=True))
            s.cloth = True
            # Identify the top neck-opening cap loop on `.garment` so beard tips dipping into the
            # hollow neck hole do not trigger false alarms against the invisible centroid cap.
            gp = mesh.geometry.attributes.position
            uv = mesh.geometry.attributes.uv
            hasUv = bool(uv and uv.count == gp.count and uv.count > 0)
            if length(s.extra) > 0:
                bestK = -1
                bestY = -math.inf
                for k in range(length(s.extra)):
                    ring = s.extra[k]
                    if not len(ring):
                        continue
                    sumY = 0
                    for i in range(len(ring)):
                        sumY += uv.getY(ring[i]) if hasUv else gp.getY(ring[i])
                    avgY = div(sumY, len(ring))
                    if avgY > bestY:
                        bestY = avgY
                        bestK = k
                if bestK >= 0:
                    cv = s.baseNv + bestK
                    tris = []
                    for t in irange(s.nt):
                        if not at(s.cap, t):
                            continue
                        o = 3 * t
                        if at(s.tri, o) == cv or at(s.tri, o + 1) == cv or at(s.tri, o + 2) == cv:
                            tris.append(t)
                    if len(tris) > 0:
                        s.neckCap = Obj(cv=cv, tris=Int32Array(tris), cx=0, cy=0, cz=0, nx=0, ny=1, nz=0, rMax=0,
                            stamp=math.nan)
            # Classify coat hem length from static `uv.y` (rig units from hips stored by `clothing.js`:
            # waistcoat -0.055, shirt -0.10, jacket -0.20, overcoat -0.40) so seated frame-0 poses never
            # misclassify a knee-length coat as waist-length.
            if hasUv:
                minUvY = math.inf
                for i in irange(uv.count):
                    vy = uv.getY(i)
                    if vy < minUvY:
                        minUvY = vy
                if minUvY < -0.30:
                    get("trunk").longCoat = True
                if minUvY < -0.18:
                    get("trunk").deepHem = True
            else:
                hy = figure.hips.position.y
                hz = figure.hips.position.z
                maxReach = 0
                halfV = i32(gp.count) >> 1
                for i in range(halfV):
                    py = gp.getY(i)
                    if py >= hy + 0.08:
                        continue
                    dy = max_pair(0, hy - py)
                    dz = max_pair(0, abs(gp.getZ(i) - hz) - 0.16)
                    d = math.hypot(dy, dz)
                    if d > maxReach:
                        maxReach = d
                if maxReach > 0.30:
                    get("trunk").longCoat = True
                if maxReach > 0.18:
                    get("trunk").deepHem = True
            taken.add(mesh)
        elif Regex("\\.(torsoLower|torsoUpper|pelvis)$").test(q):
            # Under one-piece cloth `pelvis` and panel torso shells are inner structure hidden beneath `.garment`.
            if not hasCloth:
                addSolid("trunk")
            taken.add(mesh)
        elif Regex("\\.(turtleneck|collarBand)$").test(q):
            # Neck collars (`turtleneck`, `collarBand`) wrap the neck under the jaw; belong to `neck` (exempt vs head/hair/trunk).
            addSolid("neck")
            taken.add(mesh)
        elif TRUNK_TRIM_RE.test(q):
            # Collars, lapels, and apron straps belong to the trunk; tiny decorative buttons stay non-colliding trim.
            if TRUNK_TRIM_SOLID_RE.test(q):
                isSheetTrim = Regex("\\.(lapelCloth|apronTie|apronStrap)$").test(q)
                addSolid("trunk", Obj(open=isSheetTrim))
            taken.add(mesh)
        elif (hit := Regex("\\.([RL])\\.skin$").exec(q)):
            sc = hit[1]
            rig = figure.hands[1 if sc == "L" else 0]
            for solid in splitArticulatedHand(rig, mesh, handSpace):
                part = get(f"{text(solid.tag)}{text(sc)}")
                part.solids.append(solid)
                part.hand = sc
                part.digit = solid.digit
            taken.add(mesh)
        elif (hit := Regex("\\.([RL])\\.(mitt|thumbMesh)$").exec(q)):
            sc = hit[1]
            partName = f"{"palm" if at(hit, 2) == "mitt" else "thumb"}{text(sc)}"
            part = get(partName)
            part.hand = sc
            part.mitten = True
            part.digit = 5 if at(hit, 2) == "mitt" else 0
            part.solids.append(createSolid(mesh, Obj(space=handSpace, tag=q)))
            taken.add(mesh)
        elif Regex("\\.skull$").test(q):
            addSolid("head")
            taken.add(mesh)
        elif Regex("\\.neck$").test(q):
            addSolid("neck")
            taken.add(mesh)
        elif Regex("\\.hair\\.wrap$").test(q):
            # Shawl turns wound around the cervical node belong to `neck` (exempt vs head/trunk, active vs hands/things).
            addSolid("neck", Obj(open=True))
            taken.add(mesh)
        elif Regex("\\.hair\\.end$").test(q):
            # Shawl end lying on the thoracic chest belongs to trunk clothing (exempt vs trunk, active vs hands/things).
            addSolid("trunk", Obj(open=True))
            taken.add(mesh)
        elif Regex("\\.hair(\\.(front|beard))?$").test(q):
            s = addSolid("hair", Obj(open=True))
            if Regex("\\.beard$").test(q):
                s.beard = True
            taken.add(mesh)
        elif Regex("\\.hair\\.(length|scarf)$").test(q):
            addSolid("longhair", Obj(open=True))
            taken.add(mesh)
        elif Regex("\\.(cap|crown|brim|band|peak)$").test(q):
            addSolid("hat", Obj(open=True))
            taken.add(mesh)
        elif Regex("\\.(temple|lensFrame|bridge)$").test(q):
            addSolid("glasses")
            taken.add(mesh)
        elif (hit := Regex("\\.([RL])\\.(ankleCap|midSole|shoeVamp|bootShaft|foreSole|toeCap)$").exec(q)) or (hit := Regex("\\.([RL])\\.shoe\\.\\w+$").exec(q)):
            addSolid(f"foot{text(hit[1])}")
            taken.add(mesh)
        elif (hit := Regex("\\.(tail|coatFront|apron)(\\w*)Mesh$").exec(q)):
            s = addSolid(f"cloth:{text(hit[1])}{text(hit[2])}", Obj(open=True))
            s.sheet = True
            get(f"cloth:{text(hit[1])}{text(hit[2])}").sheet = True
            taken.add(mesh)
        elif Regex("\\.apron$").test(q):
            s = addSolid("cloth:apron", Obj(open=True))
            s.sheet = True
            get("cloth:apron").sheet = True
            taken.add(mesh)
        elif wristEnds.has(mesh.parent) and (mesh.name == "" or q == f".cuff{text(wristEnds.get(mesh.parent))}"):
            sc = wristEnds.get(mesh.parent)
            s = addSolid(f"forearm{text(sc)}")
            s.cuff = True
            taken.add(mesh)
        else:
            unknown.append(mesh)

    parts = List([p for p in [*map.values()] if length(p.solids) > 0])
    shownParts = len([p for p in parts if any(isShown(s.mesh) for s in p.solids)])
    if shownParts < MIN_FIGURE_PARTS:
        raise RangeError(f"{text(figure.name if truthy(figure.name) else "figure")}: only {shownParts} drawn parts found (need at least {MIN_FIGURE_PARTS}); the stage may be switched off — pose it through director.evaluate(frame)")
    define_property(parts, "unknown", Obj(value=unknown, enumerable=False))
    define_property(parts, "knownMeshes", Obj(value=taken, enumerable=False))
    return parts

def resolveBodyLimits(overrides):
    """Resolves a full limits table by merging optional single-entry overrides onto `BODY_CONTACTS`."""
    if not overrides:
        return BODY_CONTACTS
    for key, val in entries(overrides):
        if not has_own(BODY_CONTACTS, key):
            raise RangeError(f"auditBodies: unknown limit \"{text(key)}\"; valid keys are {join(keys(BODY_CONTACTS), ", ")}")
        if not is_number(val) or not is_finite(val) or val < 0:
            raise RangeError(f"auditBodies: limit \"{text(key)}\" must be a non-negative finite number in metres")
    return merge(BODY_CONTACTS, overrides)

def pairRule(partA, partB, limits=undefined):
    """Rule for a pair of body parts (same figure or two figures).
    Returns `null` when the pair is one continuous piece of body (exempt), or
    `{ limit, away, only, bend, fold, sheet }`.
    """
    if limits is undefined:
        limits = BODY_CONTACTS
    a = partA.base
    b = partB.base

    # Between two different figures (coat panels, aprons, and skirts count too).
    if partA.figure != partB.figure:
        s_2 = min_pair(figureWorldScale(partA.figure), figureWorldScale(partB.figure))
        handHair = isHandBase(a) and (b == "hair" or b == "longhair") or isHandBase(b) and (a == "hair"
            or a == "longhair")
        return Obj(limit=(limits.handHair if handHair else limits.otherPerson) * s_2)

    # Same figure.
    sameSide = partA.side != "" and partA.side == partB.side
    s = figureWorldScale(partA.figure)
    def has(x, y=undefined):
        return a == x and b == y or a == y and b == x
    def limbOf(base):
        return (partA if a == base else partB).limb

    if HEAD_GROUP.has(a) and HEAD_GROUP.has(b):
        return None
    if has("neck", "trunk") or has("neck", "upperarm"):
        return None

    if isHandBase(a) and isHandBase(b) and sameSide:
        if partA.mitten or partB.mitten:
            return None
        if a == "palm" or b == "palm":
            return Obj(limit=limits.digitPalm * s, fold=True)
        return Obj(limit=limits.digitDigit * s)
    if sameSide and (isHandBase(a) and b == "forearm" or isHandBase(b) and a == "forearm"):
        return None if a == "palm" or b == "palm" or a == "thumb" or b == "thumb" else Obj(limit=limits.default * s)
    if sameSide and has("upperarm", "forearm"):
        return Obj(limit=limits.forearmUpperarm * s, bend=True, away=[[limbOf("forearm").joint, 0.135 * s]])
    if sameSide and has("thigh", "shin"):
        return Obj(limit=limits.thighShin * s, bend=True, away=[[limbOf("shin").joint, 0.170 * s]])
    if sameSide and has("shin", "foot"):
        return None
    if sameSide and has("thigh", "foot"):
        return Obj(limit=limits.default * s)

    if has("upperarm", "trunk"):
        return Obj(limit=limits.upperarmTrunk * s, away=[[limbOf("upperarm").start, 0.170 * s]], only="upperarm")
    if has("thigh", "trunk"):
        return None if partA.figure.garments else Obj(limit=limits.thighTrunk * s, away=[[limbOf("thigh").start,
            0.240 * s]], only="thigh")
    if has("shin", "trunk"):
        # One-piece clothes hang over raised thighs and bent knees as open-bottom cloth whose synthetic hem cap
        # encloses empty air. Test only real drawn cloth against the shin (`only: 'trunk'`, excluding the knee-bend
        # cap piece `bend: true`), so a covered knee never hits the cap while a shin through the cloth is caught.
        return Obj(limit=limits.default * s, bend=True,
            only="trunk") if partA.figure.garments else Obj(limit=limits.default * s)
    if has("foot", "trunk"):
        # Continuous coats and jackets whose hem drops past the hips (`hem < -0.18`) close their open
        # bottom hem with a synthetic fan cap; test only real drawn coat faces against the foot so
        # tucked shoes under the skirt never hit the cap while a foot pushed through the hem from
        # outside (or inside) is still caught.
        trunkPart = partA if a == "trunk" else partB
        return Obj(limit=limits.default * s,
            only="trunk") if trunkPart.longCoat or trunkPart.deepHem else Obj(limit=limits.default * s)
    if has("thigh", "thigh"):
        return Obj(limit=limits.thighThigh * s, away=[[partA.limb.start, 0.170 * s], [partB.limb.start, 0.170 * s]])
    # Thigh, knee or shin against the other leg's shin or knee: 6 mm in one-piece cloth, 4 mm on simple panel figures.
    if not sameSide and (has("shin", "shin") or has("thigh", "shin")):
        return Obj(limit=(limits.legLegCloth if partA.figure.garments else limits.default) * s)
    if partA.sheet or partB.sheet:
        other = b if partA.sheet else a
        if partA.sheet and partB.sheet:
            return None
        return Obj(limit=limits.default * s, sheet=True) if isHandBase(other) or other == "forearm" else None
    if isHandBase(a) and (b == "hair" or b == "longhair") or isHandBase(b) and (a == "hair" or a == "longhair"):
        return Obj(limit=limits.handHair * s)
    if has("hair", "trunk") or has("longhair", "trunk"):
        return Obj(limit=limits.hairTrunk * s)
    return Obj(limit=limits.default * s)

def thingPairLimit(part, thing, limits=undefined):
    """Rule for a body part against a scene thing (prop/furniture).
    Coat panels, aprons, and skirts are checked at `default` like any other part.
    Re-checks dynamic `held` state on each frame via `thing.isHeld()`.
    """
    if limits is undefined:
        limits = BODY_CONTACTS
    s = figureWorldScale(part.figure)
    a = part.base
    if part.sheet:
        return limits.default * s
    if isHandBase(a) and thing.isHeld():
        return limits.handHeld * s
    # Thigh or trunk on a seat: 10 mm on a cushioned seat (`seat.sink` set), 4 mm on a hard seat.
    if (a == "thigh" or a == "trunk") and js_get(thing, "isSeat"):
        return (limits.seatCushion if js_get(thing, "isCushion") else limits.seatHard) * s
    return limits.default * s

def seatFrontThighLimit(part, thing, limits=undefined):
    """Allowed depth for a thigh at the front edge of a seat (12 mm at 1.768 m on hard and cushioned
    seats), or `0` when not applicable.
    """
    if limits is undefined:
        limits = BODY_CONTACTS
    if part.base != "thigh" or not js_get(thing, "isSeat"):
        return 0
    return limits.seatFrontThigh * figureWorldScale(part.figure)

