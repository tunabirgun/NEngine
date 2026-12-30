# SPDX-License-Identifier: MIT
# Translated from src/validation/body_gate.js. Do not edit.
"""NEngine Body Gate (`auditBodies`, `bodiesGate`)

Ensures no part of a figure passes through another part of the same figure, another person, or
any solid scene object. Reads the drawn triangles in every frame (clothes, shoes, and hair
included) and steps linearly between frames whenever a pair moves faster than half the
thickness of its thinner part.

  - Provable slack skipping: a pair measured at depth `d` against limit `L` cannot exceed `L`
    until the sum of max vertex displacements of both parts reaches `L - d` (measured in the
    hips frame for one figure, world frame for two people or props). Disjoint boxes carry slack
    `gap + L`. Every frame is therefore either measured or proven clear.
  - Two stages: `exact` (every faulty frame, 6 mm hand sampling) and `quick` (12 mm sampling
    with on-demand 6 mm hand refinement within 2.5 mm of the limit, faulty pairs without active
    `accept` windows re-checked every 10 frames). Both report the same pairs.
  - Explicit exceptions (`accept`): every field except `from`/`to` is required, no wildcards,
    every used exception is listed in `accepted`, unknown names fail with `ACCEPT_UNKNOWN`, and
    unused exceptions fail with `ACCEPT_NOT_NEEDED`.
  - True `wayOut`: for the deepest frame of each finding, verifies the shortest straight shift
    (<= 300 mm) that actually frees `partA`, or reports `wayOut: null` when none does.
"""
import math
from ..js import (Float64Array, Int32Array, JsTypeError, Map, Obj, RangeError, Regex, Set, at, default, div,
    entries as js_entries, every, fields, fixed, fold, freeze_data, get, has_own, includes, index_of, irange, iround,
    is_finite, is_integer, is_nan, is_number, is_object, join, last_index_of, length, locale_compare, map_with, max_,
    max_pair, merge, min_, min_pair, nil, number, power, push, replace, same as js_same, set_item, slice_of, some, sort,
    splice, take, text, truthy, u32, undefined, values, whole)
from ..core import three as T
from ..characters.clothing import assertClothesDraped
from ..characters.soft_contact import pressOf
from .solid_depth import createSolid, depthAtXYZ, geometryIndex
from .geometry import convexHull2D, distPointPolygon, polygonCentroid
from .body_map import (BODY_CONTACTS, DIGIT_NAMES, bodyPartsOf, figureWorldScale, isHandBase, isShown, pairRule,
    partHalfThickness, resolveBodyLimits, seatFrontThighLimit, thingPairLimit)
from .motion_envelope import poseFigures
from .proof import withChecked

BODY_VIOLATION_CODES = freeze_data(["BODY_THROUGH_SELF", "BODY_THROUGH_OTHER", "BODY_THROUGH_THING", "LIMB_CRUSHED",
    "PART_UNKNOWN", "NON_FINITE_POSE", "ACCEPT_UNKNOWN", "ACCEPT_NOT_NEEDED", "INCOMPLETE_RUN"])

PART_RANK = freeze_data(Obj(thumb=1, index=1, middle=1, ring=1, little=1, palm=2, hand=2, forearm=3, upperarm=4, foot=5,
    shin=6, thigh=7, head=8, neck=8, glasses=8, hat=8, hair=8, longhair=8, trunk=10))

HUMAN_BASE = freeze_data(Obj(thumb="thumb", index="index finger", middle="middle finger", ring="ring finger",
    little="little finger", palm="palm", hand="hand", forearm="forearm", upperarm="upper arm", foot="foot", shin="shin",
    thigh="thigh", head="head", neck="neck", hair="hair", longhair="long hair", hat="hat", glasses="glasses",
    trunk="trunk"))

DIGIT_SET = Set(DIGIT_NAMES)
WILDCARD_RE = Regex("[*?]")
_v0 = T.Vector3()
_q0 = T.Quaternion()
_m0 = T.Matrix4()
_hitOut = Obj(x=0, y=0, z=0, t=-1)

def round(v, digits=undefined, *_):
    if digits is undefined:
        digits = 5
    return div(iround(v * power(10, digits)), power(10, digits))

def rankOfName(name):
    if name.startswith("cloth:"):
        return 9
    base = replace(name, Regex("[RL]$"), "")
    return default(at(PART_RANK, base), 8)

def boxesMeet(a, b):
    return a[0] < b[3] and b[0] < a[3] and a[1] < b[4] and b[1] < a[4] and a[2] < b[5] and b[2] < a[5]

def boxGap(a, b):
    gx = a[0] - b[3] if a[0] > b[3] else b[0] - a[3] if b[0] > a[3] else 0
    gy = a[1] - b[4] if a[1] > b[4] else b[1] - a[4] if b[1] > a[4] else 0
    gz = a[2] - b[5] if a[2] > b[5] else b[2] - a[5] if b[2] > a[5] else 0
    return math.hypot(gx, gy, gz)

def minBoxDim(b):
    return min_(b[3] - b[0], b[4] - b[1], b[5] - b[2])

def unionVisibleBoxes(solids, out):
    a0 = math.inf
    a1 = math.inf
    a2 = math.inf
    b0 = -math.inf
    b1 = -math.inf
    b2 = -math.inf
    for i in range(len(solids)):
        s = solids[i]
        if s.visibleNow is False or s.hasNonFinite:
            continue
        b = s.box
        if b[0] < a0:
            a0 = b[0]
        if b[1] < a1:
            a1 = b[1]
        if b[2] < a2:
            a2 = b[2]
        if b[3] > b0:
            b0 = b[3]
        if b[4] > b1:
            b1 = b[4]
        if b[5] > b2:
            b2 = b[5]
    out[0] = a0
    out[1] = a1
    out[2] = a2
    out[3] = b0
    out[4] = b1
    out[5] = b2

def humanPartName(name):
    if name.startswith("cloth:"):
        return slice_of(name, 6)
    side = ("left " if name.endswith("L") else "right ") if Regex("[RL]$").test(name) else ""
    base = slice_of(name, 0, -1) if side else name
    return f"{side}{text(default(at(HUMAN_BASE, base), base))}"

def directionWords(figure, wayOut):
    if not truthy(wayOut):
        return "outward"
    len_ = math.hypot(wayOut[0], wayOut[1], wayOut[2])
    if len_ < 1e-9:
        return "outward"
    figure.hips.getWorldQuaternion(_q0).invert()
    _v0.set(wayOut[0], wayOut[1], wayOut[2]).applyQuaternion(_q0)
    ax = abs(_v0.x)
    ay = abs(_v0.y)
    az = abs(_v0.z)
    if az >= ax and az >= ay:
        return "to the front" if _v0.z >= 0 else "to the back"
    if ax >= ay:
        return "to the left" if _v0.x >= 0 else "to the right"
    return "upward" if _v0.y >= 0 else "downward"

def formatMessage(entry, fps, dir):
    mm = iround(entry.measured * 1000)
    sec = fixed(div(entry.frame, fps), 2)
    span = f"frame {text(entry["from"])}" if entry["from"] == entry.until else f"frames {text(entry["from"])} to {text(entry.until)}"
    aText = f"the {text(humanPartName(entry.partA))}"
    bText = undefined
    if entry.code == "BODY_THROUGH_SELF":
        bText = f"the own {text(humanPartName(entry.partB))}"
    elif entry.code == "BODY_THROUGH_OTHER":
        bText = f"{text(entry["with"])}'s {text(humanPartName(entry.partB))}"
    else:
        bText = entry.partB or entry["with"]
    if not entry.wayOut:
        return f"{text(entry.id)}: {aText} is {mm} mm inside {text(bText)} at {sec} s ({span}); turn {aText} (no straight shift under 300 mm frees it)"
    outLen = iround(math.hypot(entry.wayOut[0], entry.wayOut[1], entry.wayOut[2]) * 1000)
    return f"{text(entry.id)}: {aText} is {mm} mm inside {text(bText)} at {sec} s ({span}); {outLen} mm {text(dir or "outward")} frees it"

def normalizeFigures(figures, *_):
    """Normalizes `figures` (single figure, array, or map) and rejects duplicate names."""
    if not truthy(figures):
        return []
    list_ = undefined
    if isinstance(figures, list):
        list_ = [v for v in figures if truthy(v)]
    elif truthy(get(figures, "root")) and isinstance(get(figures, "limbs"), list):
        list_ = [figures]
    elif is_object(figures):
        list_ = [v for v in values(figures) if truthy(v)]
    else:
        raise JsTypeError("auditBodies: figures must be a figure, an array, or a name map")

    seen = Set()
    for f in list_:
        nm = f.name if truthy(f.name) else ""
        if not nm:
            raise RangeError("auditBodies: every figure must have a non-empty name")
        if seen.has(nm):
            raise RangeError(f"auditBodies: duplicate figure name \"{text(nm)}\"")
        seen.add(nm)
    return list_

def parseAccepts(accept):
    """Validates every `accept` entry upfront (all fields except `from`/`to` required, no wildcards)."""
    if nil(accept):
        return []
    if not isinstance(accept, list):
        raise JsTypeError("auditBodies: accept must be an array")
    def fn(raw, i):
        if not raw or not is_object(raw):
            raise RangeError(f"auditBodies: accept[{text(i)}] must be an object")
        who = raw.who
        part = raw.part
        withTarget = raw["with"]
        depth = raw.depth
        from_ = raw["from"]
        if from_ is undefined:
            from_ = None
        to = raw.to
        if to is undefined:
            to = None
        why = raw.why
        for k, v in [["who", who], ["part", part], ["with", withTarget]]:
            if not isinstance(v, str) or not v.strip():
                raise RangeError(f"auditBodies: accept[{text(i)}].{text(k)} is required")
            if WILDCARD_RE.test(v):
                raise RangeError(f"auditBodies: accept[{text(i)}].{text(k)} (\"{text(v)}\") must not contain wildcards")
        if not is_number(depth) or not is_finite(depth) or depth < 0:
            raise RangeError(f"auditBodies: accept[{text(i)}].depth must be a non-negative finite number in metres")
        if not isinstance(why, str) or not why.strip():
            raise RangeError(f"auditBodies: accept[{text(i)}].why is required")
        if not nil(from_) and (not is_number(from_) or not is_finite(from_)):
            raise RangeError(f"auditBodies: accept[{text(i)}].from must be finite")
        if not nil(to) and (not is_number(to) or not is_finite(to)):
            raise RangeError(f"auditBodies: accept[{text(i)}].to must be finite")
        if not nil(from_) and not nil(to) and number(from_) > number(to):
            raise RangeError(f"auditBodies: accept[{text(i)}].from ({text(from_)}) exceeds to ({text(to)})")
        return Obj({"who": who, "part": part, "with": withTarget, "depth": depth, "from": from_, "to": to, "why": why,
            "unknown": False, "used": False, "exceeded": False, "measured": 0, "required": 0, "frame": None,
            "firstFrame": None, "lastFrame": None, "frames": 0, "lastCountedFrame": math.nan})
    return map_with(accept, fn)

def solidInsideSolid(inner, outer):
    """True if every welded vertex of `inner` lies strictly inside `outer` (same rigid prop)."""
    ib = inner.box
    ob = outer.box
    if ib[0] < ob[0] or ib[1] < ob[1] or ib[2] < ob[2] or ib[3] > ob[3] or ib[4] > ob[4] or ib[5] > ob[5]:
        return False
    p = inner.p
    for i in range(0, len(p), 3):
        if depthAtXYZ(outer, p[i], p[i + 1], p[i + 2]) <= 0:
            return False
    return True

def buildSeatFronts(mesh, ownerGroup):
    """Builds seat front-edge descriptors (world inverse refreshed per frame) for thigh front-edge 12 mm rule."""
    fronts = []
    places = get(get(get(ownerGroup, "userData"), "anchors"), "places")
    if isinstance(places, list) and len(places):
        for i in range(len(places)):
            pl = at(places, i)
            sa_2 = get(get(get(get(pl, "userData"), "nx"), "anchors"), "seat")
            node_2 = get(sa_2, "node") or pl
            depth_2 = default(get(get(get(pl, "userData"), "info"), "depth") if nil(got := get(sa_2, "depth")) else got,
                0.40)
            halfWidth_2 = default(get(get(get(pl, "userData"), "info"), "width") if nil(got_2 := get(sa_2,
                "width")) else got_2, 0.50) * 0.5
            ahead = default(get(get(get(pl, "userData"), "info"), "ahead"), depth_2 * 0.5)
            fronts.append(Obj(node=node_2, frontZ=ahead, seatY=0, halfWidth=halfWidth_2, depth=depth_2,
                inv=T.Matrix4()))
        return fronts
    sa = get(get(get(get(ownerGroup, "userData"), "nx"), "anchors"), "seat")
    if get(sa, "node"):
        info_2 = get(get(ownerGroup, "userData"), "info")
        depth_2 = default(get(info_2, "depth") if nil(sa.depth) else sa.depth, 0.40)
        halfWidth_2 = default(get(info_2, "width") if nil(sa.width) else sa.width, 0.46) * 0.5
        infoFront = get(info_2, "seatFrontZ")
        frontZ = infoFront - sa.node.position.z if not nil(infoFront) else depth_2 * 0.5
        fronts.append(Obj(node=sa.node, frontZ=frontZ, seatY=0, halfWidth=halfWidth_2, depth=depth_2, inv=T.Matrix4()))
        return fronts
    # Fallback for plain seats tagged with `userData.seat`: local +Z of `ownerGroup` (or `mesh`).
    node = ownerGroup or mesh
    mesh.geometry.computeBoundingBox()
    gb = mesh.geometry.boundingBox
    info = get(get(ownerGroup, "userData"), "info")
    depth = (max_pair(0.20, gb.max.z - gb.min.z) if gb else 0.40) if nil(got_3 := get(info, "depth")) else got_3
    halfWidth = ((gb.max.x - gb.min.x if gb else 0.46) if nil(got_4 := get(info, "width")) else got_4) * 0.5
    localFront = mesh.position.z + (gb.max.z if gb else depth * 0.5) if nil(got_5 := get(info, "seatFrontZ")) else got_5
    localTop = mesh.position.y + (gb.max.y if gb else 0.40) if nil(got_6 := get(info, "seatY")) else got_6
    fronts.append(Obj(node=node, frontZ=localFront, seatY=localTop, halfWidth=halfWidth, depth=depth, inv=T.Matrix4()))
    return fronts

def refreshSeatFronts(seatFronts):
    if not truthy(seatFronts):
        return
    for i in range(len(seatFronts)):
        sf = seatFronts[i]
        m = sf.node.matrixWorld
        sf.inv.copy(m).invert()
        e = m.elements
        ws = (math.hypot(e[0], e[1], e[2]) + math.hypot(e[4], e[5], e[6]) + math.hypot(e[8], e[9], e[10])) / 3
        sf.worldScale = ws if is_finite(ws) and ws > 1e-6 else 1

def inSeatFrontEdge(seatFronts, x, y, z, scale=undefined):
    if scale is undefined:
        scale = 1
    for i in range(len(seatFronts)):
        sf = seatFronts[i]
        s = scale / (sf.worldScale or 1)
        e = sf.inv.elements
        lx = e[0] * x + e[4] * y + e[8] * z + e[12]
        ly = e[1] * x + e[5] * y + e[9] * z + e[13]
        lz = e[2] * x + e[6] * y + e[10] * z + e[14]
        backBand = min_pair(0.10 * s, sf.depth * 0.25)
        fwdBand = 0.06 * s
        downBand = 0.08 * s
        upBand = 0.04 * s
        if abs(lx) <= sf.halfWidth - 0.01 * s and lz >= sf.frontZ - backBand and lz <= sf.frontZ + fwdBand and ly >= sf.seatY - downBand and ly <= sf.seatY + upBand:
            return True
    return False

def refreshNeckCap(solid):
    """Refreshes world centroid, outward normal, and rim radius of a garment's synthetic neck-hole cap."""
    nc = solid.neckCap
    if not nc:
        return None
    if not is_nan(solid.stamp) and nc.stamp == solid.stamp:
        return nc
    nc.stamp = solid.stamp
    p = solid.p
    tri = solid.tri
    tris = nc.tris
    co = 3 * nc.cv
    cx = p[co]
    cy = p[co + 1]
    cz = p[co + 2]
    nx = 0
    ny = 0
    nz = 0
    rMax2 = 0
    for i in range(len(tris)):
        o = int(3 * tris[i])
        ia = tri[o]
        ib = tri[int(o + 1)]
        ic = tri[int(o + 2)]
        a = int(3 * ia)
        b = int(3 * ib)
        c = int(3 * ic)
        ux = p[b] - p[a]
        uy = p[int(b + 1)] - p[int(a + 1)]
        uz = p[int(b + 2)] - p[int(a + 2)]
        vx = p[c] - p[a]
        vy = p[int(c + 1)] - p[int(a + 1)]
        vz = p[int(c + 2)] - p[int(a + 2)]
        nx += uy * vz - uz * vy
        ny += uz * vx - ux * vz
        nz += ux * vy - uy * vx
        if ia != nc.cv:
            d2 = (p[a] - cx) ** 2 + (p[int(a + 1)] - cy) ** 2 + (p[int(a + 2)] - cz) ** 2
            if d2 > rMax2:
                rMax2 = d2
        if ib != nc.cv:
            d2 = (p[b] - cx) ** 2 + (p[int(b + 1)] - cy) ** 2 + (p[int(b + 2)] - cz) ** 2
            if d2 > rMax2:
                rMax2 = d2
        if ic != nc.cv:
            d2 = (p[c] - cx) ** 2 + (p[int(c + 1)] - cy) ** 2 + (p[int(c + 2)] - cz) ** 2
            if d2 > rMax2:
                rMax2 = d2
    len_ = got if truthy(got := math.hypot(nx, ny, nz)) else 1
    nc.cx = cx
    nc.cy = cy
    nc.cz = cz
    nc.nx = nx / len_
    nc.ny = ny / len_
    nc.nz = nz / len_
    nc.rMax = math.sqrt(rMax2)
    return nc

def inNeckCap(solid, x, y, z, scale):
    """True when point `(x, y, z)` lies inside the shallow hollow neck opening under `.garment`'s synthetic cap."""
    nc = refreshNeckCap(solid)
    if not nc:
        return False
    dx = x - nc.cx
    dy = y - nc.cy
    dz = z - nc.cz
    along = dx * nc.nx + dy * nc.ny + dz * nc.nz
    if along > 0.005 * scale or -along > 0.012 * scale:
        return False
    rad2 = dx * dx + dy * dy + dz * dz - along * along
    rLim = nc.rMax * 1.06
    return rad2 <= rLim * rLim

def isPureEffect(mesh):
    """True if all materials on `mesh` are pure visual effects (depth-only veils, additive light shafts,
    shadow catchers, or non-depth-writing volumetric shaders such as smoke/steam/flames).
    Closed transparent glassware and window panes with thickness return `false` and ARE checked.
    """
    mat = mesh.material
    if not truthy(mat):
        return False
    def check(m, *_):
        return bool(m and (m.colorWrite is False or m.blending == T.AdditiveBlending or get(m,
            "isShadowMaterial") or get(m, "isShaderMaterial") and m.transparent and m.depthWrite is False))
    if isinstance(mat, list):
        return len(mat) > 0 and every(mat, check)
    return check(mat)

def hasNoThickness(mesh):
    """True if geometry has zero local thickness (2D card/plane/shadow sheet rather than a 3D solid)."""
    geo = mesh.geometry
    if not get(get(geo, "attributes"), "position"):
        return True
    geo.computeBoundingBox()
    gb = geo.boundingBox
    if not gb:
        return True
    dx = gb.max.x - gb.min.x
    dy = gb.max.y - gb.min.y
    dz = gb.max.z - gb.min.z
    return min_(dx, dy, dz) < 1e-5

def splitShells(mesh, idx):
    """Splits an index array into disconnected shells (union-find on welded vertex positions)."""
    pos = mesh.geometry.attributes.position
    keyMap = Map()
    node = Int32Array(pos.count)
    for i in irange(pos.count):
        k = f"{iround(pos.getX(i) * 1e6)},{iround(pos.getY(i) * 1e6)},{iround(pos.getZ(i) * 1e6)}"
        id = keyMap.get(k)
        if id is undefined:
            id = keyMap.size
            keyMap.set(k, id)
        node[i] = id
    parent = Int32Array([i for i in irange(keyMap.size)])
    def find(i=undefined, *_):
        while at(parent, i) != i:
            i = set_item(parent, i, at(parent, parent[i]))
        return i
    for t in range(0, len(idx), 3):
        ra = find(at(node, idx[t]))
        parent[find(at(node, idx[t + 1]))] = ra
        parent[find(at(node, idx[t + 2]))] = ra
    groups = Map()
    for t in range(0, len(idx), 3):
        g = find(at(node, idx[t]))
        list_ = groups.get(g)
        if not truthy(list_):
            groups.set(g, (list_ := []))
        push(list_, idx[t], idx[t + 1], idx[t + 2])
    return groups

def readThingOwner(mesh, root):
    """Reads owning prop/furniture metadata by walking up from `mesh` to `root`."""
    ownerName = ""
    ownerGroup = None
    isSeat = False
    isCushion = False
    propNode = None
    cur = mesh
    while cur and cur != root:
        nx = get(cur.userData, "nx")
        if get(nx, "prop"):
            if not propNode:
                propNode = cur
            if not ownerName:
                ownerName = nx.prop.id if truthy(nx.prop.id) else cur.name
                ownerGroup = cur
        if get(nx, "furniture"):
            if not ownerName:
                ownerName = nx.furniture.id if truthy(nx.furniture.id) else cur.name
                ownerGroup = cur
            if not nil(nx.furniture.seatY):
                isSeat = True
        if get(get(nx, "anchors"), "seat"):
            isSeat = True
            if default(nx.anchors.seat.sink, 0) > 0:
                isCushion = True
        if get(cur.userData, "seat"):
            isSeat = True
            if default(cur.userData.seat.sink, 0) > 0:
                isCushion = True
        if get(cur.userData, "held") is not undefined and not propNode:
            propNode = cur
        places = get(get(cur.userData, "anchors"), "places")
        if isinstance(places, list):
            for i in range(len(places)):
                ps = get(get(get(get(at(places, i), "userData"), "nx"), "anchors"), "seat")
                if ps:
                    isSeat = True
                    if default(ps.sink, 0) > 0:
                        isCushion = True
        cur = cur.parent
    rawName = mesh.name if truthy(mesh.name) else ""
    if not ownerName:
        ownerName = rawName or (mesh.parent.name if mesh.parent and mesh.parent != root else "") or "prop"
        ownerGroup = mesh.parent if mesh.parent and mesh.parent != root else mesh
    dynamicLocal = bool(get(mesh.userData, "nxDynamicGeometry"))
    cur = mesh
    while cur and cur != ownerGroup:
        if get(cur.userData, "nxDynamic"):
            dynamicLocal = True
            break
        cur = cur.parent
    return Obj(rawName=rawName, ownerName=ownerName, ownerGroup=ownerGroup, dynamicLocal=dynamicLocal, isSeat=isSeat,
        isCushion=isCushion, propNode=propNode)

def worldExtentsOf(mesh):
    """True extents of `mesh` in world metres using matrix column lengths (rotation-safe)."""
    mesh.geometry.computeBoundingBox()
    gBox = mesh.geometry.boundingBox
    e = mesh.matrixWorld.elements
    sx = (gBox.max.x - gBox.min.x) * math.hypot(e[0], e[1], e[2])
    sy = (gBox.max.y - gBox.min.y) * math.hypot(e[4], e[5], e[6])
    sz = (gBox.max.z - gBox.min.z) * math.hypot(e[8], e[9], e[10])
    return Obj(maxExt=max_(sx, sy, sz), minExt=min_(sx, sy, sz))

def reachSolid_js(a, b, awayBuf, awayCount, awayMargin, seatFronts, baseLim, frontLim, figScale, best, flip, counter,
        fine):
    """Measures deepest sample of solid `a` inside solid `b`. Writes directly into `best`.
    Tests every sample of `a` strictly against `b.box` (never `a.box`) so axis-aligned solids
    completely nested inside `b` are never culled by their own boundary planes.
    """
    bx = b.box
    if not boxesMeet(a.box, bx):
        return
    bx0 = bx[0]
    bx1 = bx[1]
    bx2 = bx[2]
    bx3 = bx[3]
    bx4 = bx[4]
    bx5 = bx[5]

    pts = n = undefined
    if fine:
        f = a.pointsFine(0.006 * (a.parentWs or 1))
        pts = f.pts
        n = f.count
    else:
        pts = a.points()
        n = a.sampleCount
    hasFront = frontLim > baseLim and seatFronts and length(seatFronts) > 0
    checkNeckCap = bool(a.beard and truthy(b.cloth) and b.neckCap)

    for i in irange(n):
        o = 3 * i
        x = pts[o]
        y = at(pts, o + 1)
        z = at(pts, o + 2)
        if x <= bx0 or y <= bx1 or z <= bx2 or x >= bx3 or y >= bx4 or z >= bx5:
            continue
        if checkNeckCap and inNeckCap(b, x, y, z, figScale):
            continue
        if awayCount > 0:
            excluded = False
            for w in irange(awayCount):
                k = 4 * w
                dx = x - awayBuf[k]
                dy = y - awayBuf[k + 1]
                dz = z - awayBuf[k + 2]
                d2 = dx * dx + dy * dy + dz * dz
                if d2 < awayBuf[k + 3]:
                    r = math.sqrt(awayBuf[k + 3])
                    inner = r - awayMargin
                    if inner <= 0 or d2 >= inner * inner:
                        best.nearAway = True
                    excluded = True
                    break
            if excluded:
                continue
        counter.queries += 1
        over = (baseLim + best.excess if best.excess > 0 else 0) if hasFront else best.d
        d = depthAtXYZ(b, x, y, z, over, _hitOut)
        if d <= 0:
            continue

        if hasFront:
            sampleLim = frontLim if inSeatFrontEdge(seatFronts, x, y, z, figScale) else baseLim
            excess = d - sampleLim
            better = excess > best.excess or best.excess <= 0 and excess <= 0 and d > best.d
            if better:
                best.d = d
                best.lim = sampleLim
                best.excess = excess
                best.ax = x
                best.ay = y
                best.az = z
                ox = _hitOut.x - x
                oy = _hitOut.y - y
                oz = _hitOut.z - z
                best.ox = -ox if flip else ox
                best.oy = -oy if flip else oy
                best.oz = -oz if flip else oz
        elif d > best.d:
            best.d = d
            best.lim = baseLim
            best.excess = d - baseLim
            best.ax = x
            best.ay = y
            best.az = z
            ox = _hitOut.x - x
            oy = _hitOut.y - y
            oz = _hitOut.z - z
            best.ox = -ox if flip else ox
            best.oy = -oy if flip else oy
            best.oz = -oz if flip else oz

def foldReach(digitSolid, palmSolid, scale, baseLim, best, flip, counter, fine):
    """Digit vs own palm: tests only the outer 36 mm of a finger (26 mm of thumb), scaled with figure."""
    b = palmSolid.box
    if digitSolid.tipIdx is undefined:
        idx = index_of(digitSolid.src, digitSolid.pole)
        if idx < 0:
            idx = 0
        digitSolid.tipIdx = idx
    tipO = 3 * digitSolid.tipIdx
    tx = digitSolid.p[tipO]
    ty = digitSolid.p[tipO + 1]
    tz = digitSolid.p[tipO + 2]
    radius = (0.026 if digitSolid.digit == 0 else 0.036) * scale
    r2 = radius * radius
    pts = n = undefined
    if fine:
        f = digitSolid.pointsFine(0.006 * (digitSolid.parentWs or 1))
        pts = f.pts
        n = f.count
    else:
        pts = digitSolid.points()
        n = digitSolid.sampleCount
    for i in irange(n):
        o = 3 * i
        x = pts[o]
        y = at(pts, o + 1)
        z = at(pts, o + 2)
        dx = x - tx
        dy = y - ty
        dz = z - tz
        if dx * dx + dy * dy + dz * dz > r2:
            continue
        if x <= b[0] or y <= b[1] or z <= b[2] or x >= b[3] or y >= b[4] or z >= b[5]:
            continue
        counter.queries += 1
        d = depthAtXYZ(palmSolid, x, y, z, best.d, _hitOut)
        if d > best.d:
            best.d = d
            best.lim = baseLim
            best.excess = d - baseLim
            best.ax = x
            best.ay = y
            best.az = z
            ox = _hitOut.x - x
            oy = _hitOut.y - y
            oz = _hitOut.z - z
            best.ox = -ox if flip else ox
            best.oy = -oy if flip else oy
            best.oz = -oz if flip else oz

def measureBetween(A, B, rule, awayBuf, awayCount, awayMargin, seatFronts, baseLim, frontLim, best, counter,
        fine=False):
    """Measures maximum overlap between parts `A` and `B` into `best` (`wayOut` frees `A`)."""
    best.d = 0
    best.lim = baseLim
    best.excess = -baseLim
    best.nearAway = False
    aSolids = A.solids
    bSolids = B.solids
    only = default(rule.only, None)
    checkAB = not only or js_same(A.base, only)
    checkBA = not only or js_same(B.base, only)
    fineA = fine and bool(A.hand)
    fineB = fine and bool(B.hand)

    figScale = figureWorldScale(A.figure)
    for i in range(len(aSolids)):
        sa = aSolids[i]
        if sa.visibleNow is False or sa.hasNonFinite:
            continue
        if rule.bend and (sa.tag == "bend" or sa.tag == "joint"):
            continue
        for j in range(len(bSolids)):
            sb = bSolids[j]
            if sb.visibleNow is False or sb.hasNonFinite:
                continue
            if rule.bend and (sb.tag == "bend" or sb.tag == "joint"):
                continue
            if not boxesMeet(sa.box, sb.box):
                continue
            if rule.fold:
                aIsPalm = sa.digit == 5
                foldReach(sb if aIsPalm else sa, sa if aIsPalm else sb, figScale, baseLim, best, aIsPalm, counter, fine)
                continue
            if checkAB:
                reachSolid(sa, sb, awayBuf, awayCount, awayMargin, seatFronts, baseLim, frontLim, figScale, best, False,
                    counter, fineA)
            if checkBA:
                reachSolid(sb, sa, awayBuf, awayCount, awayMargin, seatFronts, baseLim, frontLim, figScale, best, True,
                    counter, fineB)

def matchSelfWith(target, figureName, partName):
    return target == partName or target == f"self.{text(partName)}" or target == f"{text(figureName)}.{text(partName)}"

def acceptMatchesPair(e, code, id, partA, withWho, partB, rawPartB=undefined):
    if rawPartB is undefined:
        rawPartB = None
    if truthy(get(e, "unknown")):
        return False
    if code == "BODY_THROUGH_SELF":
        if e.who != id:
            return False
        return e.part == partA and matchSelfWith(e["with"], id, partB) or e.part == partB and matchSelfWith(e["with"],
            id, partA)
    if code == "BODY_THROUGH_OTHER":
        return e.who == id and e.part == partA and e["with"] == f"{text(withWho)}.{text(partB)}" or e.who == withWho and e.part == partB and e["with"] == f"{text(id)}.{text(partA)}"
    if code == "BODY_THROUGH_THING":
        return e.who == id and e.part == partA and (js_same(e["with"], partB) or js_same(e["with"],
            withWho) or rawPartB and js_same(e["with"], rawPartB))
    return False

def acceptMatchesFrame(e, frame, prevFrame, currFrame, isSubFrame, subU=0, prevHit=False, currHit=False):
    inExact = (nil(e["from"]) or frame >= e["from"]) and (nil(e.to) or frame <= e.to)
    if inExact:
        return True
    if not isSubFrame:
        return False
    # Loop join (`currFrame < prevFrame`, e.g. 9 -> 0 yielding 9.x): cover ONLY when the window
    # reaches the final frame of the loop (`e.to === prevFrame` or open-ended `e.to == null`).
    if not nil(currFrame) and not nil(prevFrame) and currFrame < prevFrame:
        toOk = nil(e.to) or is_integer(e.to) and js_same(e.to, prevFrame)
        fromOk = nil(e["from"]) or e["from"] <= prevFrame
        return toOk and fromOk
    # Normal between-frame transition (`prevFrame < frame < currFrame`): an integer window only
    # covers continuous exit/entry bleed when the accepted endpoint frame itself is in contact,
    # never an independent mid-step crossing between two clean endpoints.
    if not nil(prevFrame) and not nil(e.to) and is_integer(e.to) and js_same(prevFrame,
            e.to) and (nil(e["from"]) or prevFrame >= e["from"]):
        return prevHit and subU <= 0.35
    if not nil(currFrame) and not nil(e["from"]) and is_integer(e["from"]) and currFrame == e["from"] and (nil(e.to)
            or currFrame <= e.to):
        return currHit and subU >= 0.65
    return False

def findMatchingAccept(accepts, code, id, partA, withWho, partB, frame, prevFrame=undefined, currFrame=undefined,
        isSubFrame=undefined, subU=undefined, prevHit=undefined, currHit=undefined, rawPartB=undefined):
    """Returns the deepest matching `accept` entry for this pair and frame (shallow never shadows deep)."""
    if prevFrame is undefined:
        prevFrame = None
    if currFrame is undefined:
        currFrame = None
    if isSubFrame is undefined:
        isSubFrame = False
    if subU is undefined:
        subU = 0
    if prevHit is undefined:
        prevHit = False
    if currHit is undefined:
        currHit = False
    if rawPartB is undefined:
        rawPartB = None
    best = None
    for i in range(len(accepts)):
        e = accepts[i]
        if not acceptMatchesPair(e, code, id, partA, withWho, partB, rawPartB):
            continue
        if not acceptMatchesFrame(e, frame, prevFrame, currFrame, isSubFrame, subU, prevHit, currHit):
            continue
        if not best or e.depth > best.depth:
            best = e
    return best

def hasAnyAcceptForPair(accepts, code, id, partA, withWho, partB, rawPartB=undefined):
    if rawPartB is undefined:
        rawPartB = None
    for i in range(len(accepts)):
        if acceptMatchesPair(accepts[i], code, id, partA, withWho, partB, rawPartB):
            return True
    return False

def buildCandidateDirections(figure, rawWayOut, partsA, partsB):
    """Deduplicated candidate unit separation directions for true `wayOut` verification."""
    dirs = []
    def add(x=undefined, y=undefined, z=undefined, *_):
        l = math.hypot(x, y, z)
        if l < 1e-9:
            return
        ux = div(x, l)
        uy = div(y, l)
        uz = div(z, l)
        for i in range(len(dirs)):
            if dirs[i][0] * ux + dirs[i][1] * uy + dirs[i][2] * uz > 0.996:
                return
        dirs.append([ux, uy, uz])

    # 1. Raw nearest-face vector and its opposite.
    if truthy(rawWayOut):
        add(rawWayOut[0], rawWayOut[1], rawWayOut[2])
        add(-rawWayOut[0], -rawWayOut[1], -rawWayOut[2])
    # 2. Centroid-to-centroid direction and its opposite.
    def boxCenter(parts):
        a0 = math.inf
        a1 = math.inf
        a2 = math.inf
        b0 = -math.inf
        b1 = -math.inf
        b2 = -math.inf
        for i in range(len(parts)):
            b = parts[i].box
            if b[0] < a0:
                a0 = b[0]
            if b[1] < a1:
                a1 = b[1]
            if b[2] < a2:
                a2 = b[2]
            if b[3] > b0:
                b0 = b[3]
            if b[4] > b1:
                b1 = b[4]
            if b[5] > b2:
                b2 = b[5]
        return [(a0 + b0) * 0.5, (a1 + b1) * 0.5, (a2 + b2) * 0.5]
    cA = boxCenter(partsA)
    cB = boxCenter(partsB)
    add(cA[0] - cB[0], cA[1] - cB[1], cA[2] - cB[2])
    add(cB[0] - cA[0], cB[1] - cA[1], cB[2] - cA[2])

    # 3. World cardinal axes.
    add(1, 0, 0)
    add(-1, 0, 0)
    add(0, 1, 0)
    add(0, -1, 0)
    add(0, 0, 1)
    add(0, 0, -1)

    # 4. Figure-local cardinal axes and 12 face diagonals.
    figure.hips.getWorldQuaternion(_q0)
    localVecs = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1], [1, 1, 0], [1, -1, 0], [-1, 1, 0],
        [-1, -1, 0], [1, 0, 1], [1, 0, -1], [-1, 0, 1], [-1, 0, -1], [0, 1, 1], [0, 1, -1], [0, -1, 1], [0, -1, -1]]
    for i in range(len(localVecs)):
        _v0.set(localVecs[i][0], localVecs[i][1], localVecs[i][2]).applyQuaternion(_q0)
        add(_v0.x, _v0.y, _v0.z)
    return dirs

def auditBodies(options=undefined):
    """Audits that no body part passes through another part of the same figure, another person, or a
    solid scene object across every frame and between fast frames.

    @param {object} options
    @param {object} options.root - Scene root (`Object3D`)
    @param {object|object[]} options.figures - Figure, array of figures, or `{ name: figure }` map
    @param {Function} options.evalFrame - `(frame) => void | pose | pose[]`
    @param {number} [options.start=0] - First frame (inclusive)
    @param {number} [options.end] - End frame (exclusive)
    @param {number[]} [options.frames] - Explicit frame list (sorted and deduplicated internally)
    @param {number} [options.fps=60] - Frame rate for human-readable timestamps
    @param {boolean} [options.loop=false] - Also check the between-frame sweep from the last frame back to the first
    @param {'exact'|'quick'} [options.stage='exact'] - `exact` measures every faulty frame with 6 mm hand sampling; `quick` refines hands at 6 mm near the limit and re-checks unaccepted faulty pairs after 10 frames
    @param {boolean} [options.things=true] - Include solid scene props and furniture
    @param {object[]} [options.accept=[]] - Explicit exceptions `[{ who, part, with, depth, from?, to?, why }]`
    @param {object} [options.limits] - Single-entry overrides for `BODY_CONTACTS`
    """
    if options is undefined:
        options = Obj()
    root, figures, evalFrame, start, end, givenFrames, fps, loop, stage, includeThings, accept, limitOverrides = fields(options,
        root=undefined, figures=undefined, evalFrame=undefined, start=0, end=undefined, frames=None, fps=60, loop=False,
        stage="exact", things=True, accept=[], limits=undefined)
    fpsGiven = has_own(options, "fps") and options.fps is not undefined
    if not root:
        raise RangeError("auditBodies: root is required")
    assertClothesDraped(figures, "auditBodies")
    if stage != "exact" and stage != "quick":
        raise RangeError(f"auditBodies: unknown stage \"{text(stage)}\" (expected \"exact\" or \"quick\")")
    if not is_number(fps) or not is_finite(fps) or not fps > 0:
        raise RangeError("auditBodies: fps must be a positive finite number")

    limits = resolveBodyLimits(limitOverrides)
    accepts = parseAccepts(accept)
    figList = normalizeFigures(figures)
    assertClothesDraped(figList, "auditBodies")

    frameList = undefined
    if not nil(givenFrames):
        if not isinstance(givenFrames, list):
            raise JsTypeError("auditBodies: frames must be an array")
        for i in range(len(givenFrames)):
            if not is_number(givenFrames[i]) or not is_finite(givenFrames[i]):
                raise RangeError(f"auditBodies: frames[{i}] must be a finite number (got {text(givenFrames[i])})")
        sorted_ = sort([*givenFrames], lambda a, b: a - b)
        frameList = []
        for i in range(len(sorted_)):
            if i == 0 or at(sorted_, i) != at(sorted_, i - 1):
                frameList.append(sorted_[i])
    else:
        if not is_number(start) or not is_finite(start) or not is_number(end) or not is_finite(end) or not end > start:
            raise RangeError("auditBodies: expected finite end > start (or an explicit frames array)")
        frameList = []
        f = start
        while f < end:
            frameList.append(f)
            f += 1

    framesAsked = len(frameList)
    skipped = Obj(total=0, batched=0, instanced=0, skinned=0, open=0, noThickness=0, effect=0, noCollide=0, nested=0,
        tooManyShells=0, tooManyTris=0, hiddenThings=0, hiddenParts=0)
    if not len(figList) or not framesAsked:
        emptyReport = withChecked(Obj(ok=True, violations=[], warnings=[], accepted=[], worst=None, skipped=skipped,
            framesAsked=framesAsked, framesDone=0), Obj(figures=len(figList), parts=0, pairs=0, frames=0,
            framesAsked=framesAsked, samples=0), Obj(name="auditBodies"))
        emptyReport.checked = freeze_data(merge(emptyReport.checked, betweenFrames=0, gapsSkipped=0))
        return emptyReport
    if not callable(evalFrame):
        raise JsTypeError("auditBodies: evalFrame must be a function")

    quick = stage == "quick"
    space = 0.012
    handSpace = 0.012 if quick else 0.006

    def poseAt(frame):
        res = evalFrame(frame)
        if res is not undefined:
            poseFigures(figList, res)
        assertClothesDraped(figList, "auditBodies")
        root.updateWorldMatrix(True, False)
        root.updateMatrixWorld(True)

    poseAt(frameList[0])
    if not isShown(root):
        raise RangeError("auditBodies: the stage is switched off; pose it through director.evaluate(frame)")

    warnings = []
    staticViolations = []
    skippedTokens = Set()
    skippedIdCounts = Map()
    def recordSkip(token, id, reason, detail=""):
        if skippedTokens.has(token):
            return
        skippedTokens.add(token)
        n = default(skippedIdCounts.get(id), 0) + 1
        skippedIdCounts.set(id, n)
        uniqueId = id if n == 1 else f"{text(id)}#{text(n)}"
        skipped.total += 1
        if has_own(skipped, reason):
            skipped[reason] += 1
        warnings.append(Obj(code="MESH_SKIPPED", id=uniqueId, reason=reason,
            message=f"{text(uniqueId)}: mesh skipped ({text(reason)}{f": {detail}" if detail else ""})"))

    figureRoots = Set([f.root for f in figList])
    figEntries = [Obj(figure=figure, mapped=False, seenFrames=0, visibleNow=False, hadPrevVisible=False, parts=[],
        knownMeshes=None, reportedUnknowns=Set(), reportedHiddenParts=Set(), reportedNonFinite=Set(),
        prevHips=T.Matrix4(), currHips=T.Matrix4(), invPrevHips=T.Matrix4(), deltaHips=T.Matrix4(),
        hasPrev=False) for figure in figList]

    allParts = []
    pairs = []
    things = []
    seenRootMeshes = Set()
    reportedNonFiniteThings = Set()
    thingNameGroups = Map()
    nextThingUid = 1

    def labelOf(part, keepDigit):
        return f"hand{text(part.hand)}" if not keepDigit and part.hand else part.name

    def addBodyPair(rawA, rawB):
        A = rawA
        B = rawB
        same = A.figure == B.figure
        sameHand = same and A.hand != "" and A.hand == B.hand
        if same:
            lA = labelOf(A, sameHand)
            lB = labelOf(B, sameHand)
            rA = rankOfName(lA)
            rB = rankOfName(lB)
            if rA > rB or rA == rB and lA > lB:
                tmp = A
                A = B
                B = tmp
        rule = pairRule(A, B, limits)
        if not rule:
            return
        partA = labelOf(A, sameHand)
        partB = labelOf(B, sameHand)
        code = "BODY_THROUGH_SELF" if same else "BODY_THROUGH_OTHER"
        withWho = "self" if same else B.figure.name
        awayCount = length(rule.away) if truthy(rule.away) else 0
        pairs.append(Obj(kind="self" if same else "other", code=code, A=A, B=B, same=same, rule=rule,
            baseLimit=rule.limit, frontLimit=0, lastLimit=rule.limit, stepLimit=min_pair(A.halfThick, B.halfThick),
            key=f"{code}|{text(A.figure.name)}|{text(partA)}|{text(withWho)}|{text(partB)}", id=A.figure.name,
            withWho=withWho, partA=partA, partB=partB, rawPartB=None, hasAccept=hasAnyAcceptForPair(accepts, code,
            A.figure.name, partA, withWho, partB), awayCount=awayCount, awayBuf=Float64Array(awayCount * 4) if awayCount
            else None, prevAwayBuf=Float64Array(awayCount * 4) if awayCount else None,
            interpAwayBuf=Float64Array(awayCount * 4) if awayCount else None, slack=-1, skipUntil=-1, prevHit=False))

    def addThingPair(A, B):
        lim = thingPairLimit(A, B, limits)
        if nil(lim):
            return
        frontLim = seatFrontThighLimit(A, B, limits)
        partA = labelOf(A, False)
        pairs.append(Obj(kind="thing", code="BODY_THROUGH_THING", A=A, B=B, same=False, rule=Obj(), baseLimit=lim,
            frontLimit=frontLim, lastLimit=lim, stepLimit=min_pair(A.halfThick, B.halfThick),
            key=f"BODY_THROUGH_THING|{text(A.figure.name)}|{text(partA)}|{text(B.uid)}", id=A.figure.name,
            withWho=B.ownerName, partA=partA, partB=B.name, rawPartB=B.rawName or None,
            hasAccept=hasAnyAcceptForPair(accepts, "BODY_THROUGH_THING", A.figure.name, partA, B.ownerName, B.name,
            B.rawName or None), awayCount=0, awayBuf=None, prevAwayBuf=None, interpAwayBuf=None, slack=-1, skipUntil=-1,
            prevHit=False))

    def meshBaseLabel(o, meta):
        if meta.rawName:
            return meta.rawName
        if o.parent and o.parent != root and o.parent != meta.ownerGroup and truthy(o.parent.name):
            pn = o.parent.name
            if meta.ownerName and meta.ownerName != "prop" and not pn.startswith(meta.ownerName):
                return f"{text(meta.ownerName)}.{text(pn)}"
            return pn
        return meta.ownerName or "prop"

    def syncSceneThings(isInitial):
        """Collects any newly discovered scene meshes outside figure roots (supports late-added props)."""
        if not includeThings:
            return
        newlyBuilt = []
        def walk(o, *_):
            nonlocal nextThingUid
            if figureRoots.has(o):
                return
            if get(o, "isMesh") and not seenRootMeshes.has(o):
                seenRootMeshes.add(o)
                meta = readThingOwner(o, root)
                baseLabel = meshBaseLabel(o, meta)
                if get(o.userData, "nxAtmospheric") or isPureEffect(o):
                    recordSkip(o, baseLabel, "effect")
                elif get(o.userData, "nxNoCollide"):
                    recordSkip(o, baseLabel, "noCollide")
                elif get(o, "isBatchedMesh"):
                    recordSkip(o, baseLabel, "batched")
                elif get(o, "isSkinnedMesh"):
                    recordSkip(o, baseLabel, "skinned")
                elif not get(get(o.geometry, "attributes"), "position"):
                    recordSkip(o, baseLabel, "open", "no position attribute")
                elif hasNoThickness(o):
                    recordSkip(o, baseLabel, "noThickness", "zero-thickness sheet")
                elif get(o, "isInstancedMesh"):
                    count = default(o.count, 0)
                    if count <= 0:
                        recordSkip(o, baseLabel, "instanced", "0 instances")
                    elif count > 60:
                        recordSkip(o, baseLabel, "instanced", f"{text(count)} instances (> 60)")
                    else:
                        idx = geometryIndex(o.geometry)
                        if len(idx) < 12:
                            recordSkip(o, baseLabel, "open", "< 4 triangles")
                        elif len(idx) > 30000:
                            recordSkip(o, baseLabel, "tooManyTris", f"{text(whole(len(idx) / 3))} triangles")
                        else:
                            probe = createSolid(o, Obj(index=idx, closeRims=False, space=space, tag=baseLabel,
                                instanceIndex=0))
                            if probe.rim > 0:
                                recordSkip(o, baseLabel, "open", f"{text(probe.rim)} open edges on instanced mesh")
                            else:
                                src = worldExtentsOf(o)
                                maxExt, minExt = src.maxExt, src.minExt
                                maxSubdiv = 20 if maxExt > 2.5 and minExt >= 0.25 else 160
                                halfThick = max_pair(0.007, min_pair(0.050, minExt * 0.5))
                                for k in irange(count):
                                    uid = (nextThingUid := nextThingUid + 1) - 1
                                    solid = probe if k == 0 else createSolid(o, Obj(index=idx, closeRims=False,
                                        space=space, tag=f"{text(baseLabel)}[{k}]", maxSubdiv=maxSubdiv,
                                        instanceIndex=k))
                                    solid.prevP = Float64Array(solid.nv * 3)
                                    solid.prevBox = Float64Array(6)
                                    solid.hasPrev = False
                                    newlyBuilt.append(Obj(uid=uid, mesh=o, baseLabel=f"{text(baseLabel)}[{k}]",
                                        rawName=baseLabel, name=f"{text(baseLabel)}[{k}]", ownerName=meta.ownerName,
                                        ownerGroup=meta.ownerGroup, dynamicLocal=True, prop=True, isSeat=get(meta,
                                        "isSeat"), isCushion=get(meta, "isCushion"), seatFronts=buildSeatFronts(o,
                                        meta.ownerGroup) if get(meta, "isSeat") else None,
                                        isHeld=lambda *_: bool(get(get(get(get(meta.propNode, "userData"), "nx"),
                                        "prop"), "held") or get(get(meta.propNode, "userData"), "held")),
                                        halfThick=halfThick, solids=[solid], box=Float64Array(6),
                                        prevBox=Float64Array(6), sweptBox=Float64Array(6), world=0, visibleNow=False,
                                        hadPrevVisible=False, seenFrames=0))
                else:
                    idx = geometryIndex(o.geometry)
                    if len(idx) < 12:
                        recordSkip(o, baseLabel, "open", "< 4 triangles")
                    elif len(idx) > 90000:
                        recordSkip(o, baseLabel, "tooManyTris", f"{text(whole(len(idx) / 3))} triangles")
                    else:
                        groups = splitShells(o, idx)
                        if groups.size > 60:
                            recordSkip(o, baseLabel, "tooManyShells", f"{text(groups.size)} disconnected shells")
                        else:
                            src_2 = worldExtentsOf(o)
                            maxExt, minExt = src_2.maxExt, src_2.minExt
                            maxSubdiv = 20 if maxExt > 2.5 and minExt >= 0.25 else 160
                            solids = []
                            openShells = 0
                            for tris in groups.values():
                                solid = createSolid(o, Obj(index=tris, closeRims=False, space=space, tag=baseLabel,
                                    maxSubdiv=maxSubdiv))
                                if solid.rim > 0:
                                    openShells += 1
                                    continue
                                solid.prevP = Float64Array(solid.nv * 3)
                                solid.prevBox = Float64Array(6)
                                solid.hasPrev = False
                                solids.append(solid)
                            if not len(solids):
                                recordSkip(o, baseLabel, "open", f"{openShells} open shell(s)")
                            else:
                                if openShells > 0:
                                    recordSkip(f"{text(o.uuid)}|openShells", f"{text(baseLabel)}#open", "open",
                                        f"{openShells} open shell(s) omitted")
                                uid = (nextThingUid := nextThingUid + 1) - 1
                                isGenericUnnamed = not meta.rawName and baseLabel == "prop"
                                uniqueName = f"prop#{uid}" if isGenericUnnamed else baseLabel
                                halfThick = max_pair(0.007, min_pair(0.050, minExt * 0.5))
                                newlyBuilt.append(Obj(uid=uid, mesh=o, geometry=o.geometry, baseLabel=uniqueName,
                                    rawName=meta.rawName or ("" if isGenericUnnamed else baseLabel), name=uniqueName,
                                    ownerName=uniqueName if isGenericUnnamed else meta.ownerName,
                                    ownerGroup=meta.ownerGroup, dynamicLocal=meta.dynamicLocal, prop=True,
                                    isSeat=get(meta, "isSeat"), isCushion=get(meta, "isCushion"),
                                    seatFronts=buildSeatFronts(o, meta.ownerGroup) if get(meta, "isSeat") else None,
                                    isHeld=lambda *_: bool(get(get(get(get(meta.propNode, "userData"), "nx"), "prop"),
                                    "held") or get(get(meta.propNode, "userData"), "held")), halfThick=halfThick,
                                    solids=solids, box=Float64Array(6), prevBox=Float64Array(6),
                                    sweptBox=Float64Array(6), world=0, visibleNow=False, hadPrevVisible=False,
                                    seenFrames=0))
            for i in range(length(o.children)):
                walk(o.children[i])
        walk(root)
        if not len(newlyBuilt):
            return

        # Disambiguate duplicate sibling names (e.g. multiple meshes named `Door.2.groove` -> `#1`, `#2`, ...).
        for i in range(len(newlyBuilt)):
            th = newlyBuilt[i]
            grp = thingNameGroups.get(th.baseLabel)
            if not truthy(grp):
                thingNameGroups.set(th.baseLabel, (grp := []))
            push(grp, th)
            if len(grp) == 2:
                grp[0].name = f"{text(grp[0].baseLabel)}#1"
                grp[1].name = f"{text(grp[1].baseLabel)}#2"
            elif len(grp) > 2:
                th.name = f"{text(th.baseLabel)}#{len(grp)}"

        # On startup, prune rigid nested solids strictly inside a larger solid of the same prop.
        if isInitial:
            byOwner = Map()
            for i in range(len(newlyBuilt)):
                th = newlyBuilt[i]
                if th.dynamicLocal or not th.ownerGroup or not isShown(th.mesh):
                    continue
                list_ = byOwner.get(th.ownerGroup)
                if not truthy(list_):
                    byOwner.set(th.ownerGroup, (list_ := []))
                for j in range(length(th.solids)):
                    s = th.solids[j]
                    s.load()
                    if s.hasNonFinite:
                        continue
                    b = s.box
                    vol = (b[3] - b[0]) * (b[4] - b[1]) * (b[5] - b[2])
                    push(list_, Obj(thing=th, solid=s, vol=vol, enclosed=False))
            for entries in byOwner.values():
                if len(entries) < 2:
                    continue
                entries.sort(key=lambda b: -b.vol)
                for i in range(1, len(entries)):
                    inner = entries[i]
                    for j in range(i):
                        outer = entries[j]
                        if outer.enclosed or outer.vol <= inner.vol:
                            continue
                        if solidInsideSolid(inner.solid, outer.solid):
                            inner.enclosed = True
                            break
                for i in range(len(entries)):
                    if not entries[i].enclosed:
                        continue
                    arr = entries[i].thing.solids
                    idx = index_of(arr, entries[i].solid)
                    if idx >= 0:
                        splice(arr, idx, 1)

        for i in range(len(newlyBuilt)):
            th = newlyBuilt[i]
            if not length(th.solids):
                recordSkip(th.mesh, th.name, "nested", "enclosed inside larger solid of same prop")
                continue
            things.append(th)
            for j in range(len(allParts)):
                addThingPair(allParts[j], th)

    syncSceneThings(True)

    def emitNonFiniteThing(th, frame):
        if reportedNonFiniteThings.has(th.uid):
            return
        reportedNonFiniteThings.add(th.uid)
        staticViolations.append(Obj({"code": "NON_FINITE_POSE", "id": th.ownerName, "with": "scene", "partA": None,
            "partB": th.name, "frame": frame, "from": frame, "until": frame, "frames": 1, "measured": 0, "required": 0,
            "at": None, "wayOut": None,
            "message": f"{text(th.name)}: non-finite (NaN/Infinity) transform or vertex position at frame {text(frame)}",
            "suggestedFix": Obj(action="fixTransform", id=th.name, frame=frame)}))

    def emitPartUnknown(fe, mesh, frame):
        if fe.reportedUnknowns.has(mesh):
            return
        fe.reportedUnknowns.add(mesh)
        staticViolations.append(Obj({"code": "PART_UNKNOWN", "id": fe.figure.name, "with": "self",
            "partA": mesh.name if truthy(mesh.name) else mesh.type, "partB": None, "frame": frame, "from": frame,
            "until": frame, "frames": 1, "measured": 0, "required": 0, "at": None, "wayOut": None,
            "message": f"{text(fe.figure.name)}: drawn mesh \"{text(mesh.name if truthy(mesh.name) else mesh.type)}\" is not matched by any body-part rule",
            "suggestedFix": Obj(action="mapPart", id=fe.figure.name, mesh=mesh.name if truthy(mesh.name)
            else mesh.type)}))

    def emitNonFinite(fe, partName, frame):
        if fe.reportedNonFinite.has(partName):
            return
        fe.reportedNonFinite.add(partName)
        staticViolations.append(Obj({"code": "NON_FINITE_POSE", "id": fe.figure.name, "with": "self", "partA": partName,
            "partB": None, "frame": frame, "from": frame, "until": frame, "frames": 1, "measured": 0, "required": 0,
            "at": None, "wayOut": None,
            "message": f"{text(fe.figure.name)}: non-finite (NaN/Infinity) vertex position on {text(partName)} at frame {text(frame)}",
            "suggestedFix": Obj(action="fixPose", id=fe.figure.name, part=partName, frame=frame)}))

    def mapFigureEntry(entry, frame):
        """Builds parts, solids, and candidate pairs for a figure on the first frame it is visible."""
        figure = entry.figure
        if not figure.garments:
            warnings.append(Obj(code="BUILT_OF_PIECES", id=figure.name,
                message=f"{text(figure.name)} uses simple panel garments whose shoulder, elbow, waist, hip and knee are separate solids; omit garments (default one-piece cloth) for close views"))
        parentWs = figureWorldScale(figure) / (figure.scale or 1)
        parts = bodyPartsOf(figure, Obj(space=space * parentWs, handSpace=handSpace * parentWs, includeHidden=True))
        entry.knownMeshes = get(parts, "knownMeshes")
        for mesh in get(parts, "unknown"):
            if isShown(mesh):
                emitPartUnknown(entry, mesh, frame)
        priorCount = len(allParts)
        entry.parts = parts
        for i in range(len(parts)):
            p = parts[i]
            p.owner = entry
            p.parentWs = parentWs
            p.box = Float64Array(6)
            p.prevBox = Float64Array(6)
            p.sweptBox = Float64Array(6)
            p.move = 0
            p.world = 0
            p.visibleNow = False
            p.hadPrevVisible = False
            p.seenFrames = 0
            p.halfThick = partHalfThickness(p)
            for j in range(length(p.solids)):
                s = p.solids[j]
                s.parentWs = parentWs
                s.prevP = Float64Array(s.nv * 3)
                s.prevBox = Float64Array(6)
                s.hasPrev = False
                s.visibleNow = False
            allParts.append(p)
        for i in range(len(parts)):
            for j in range(i + 1, len(parts)):
                addBodyPair(parts[i], parts[j])
        for i in range(priorCount):
            for j in range(len(parts)):
                addBodyPair(allParts[i], parts[j])
        for i in range(len(parts)):
            for j in range(len(things)):
                addThingPair(parts[i], things[j])
        entry.mapped = True

    counter = Obj(queries=0, samples=0)
    best = Obj(d=0, lim=0, excess=-1, ax=0, ay=0, az=0, ox=0, oy=0, oz=0, nearAway=False)
    frameHits = Map()
    activeStretches = Map()
    closedStretches = []
    activeCrush = Map()
    closedCrush = []
    worstOverall = None
    maxStretchGap = 10 if quick else 1

    def loadAllSolids(stamp, frame, allowPrev):
        if stamp > 0:
            syncSceneThings(False)

        for i in range(len(figEntries)):
            fe = figEntries[i]
            vis = isShown(fe.figure.root)
            fe.hadPrevVisible = allowPrev and fe.visibleNow
            fe.visibleNow = vis
            if not vis:
                fe.hasPrev = False
                continue
            if not fe.mapped:
                mapFigureEntry(fe, frame)
            else:
                # Detect any late-appearing or newly attached unknown meshes under the figure.
                def fn(o, *_):
                    if get(o, "isMesh") and isShown(o) and not get(fe, "knownMeshes").has(o):
                        emitPartUnknown(fe, o, frame)
                fe.figure.root.traverse(fn)
            fe.seenFrames += 1
            savePrev = fe.hadPrevVisible and fe.hasPrev
            if savePrev:
                fe.prevHips.copy(fe.currHips)
                fe.currHips.copy(fe.figure.hips.matrixWorld)
                fe.invPrevHips.copy(fe.prevHips).invert()
                fe.deltaHips.multiplyMatrices(fe.currHips, fe.invPrevHips)
            else:
                fe.currHips.copy(fe.figure.hips.matrixWorld)
                fe.prevHips.copy(fe.currHips)
                fe.deltaHips.identity()
                fe.hasPrev = True

        for i in range(len(allParts)):
            part = allParts[i]
            fe_2 = part.owner
            if not fe_2.visibleNow:
                part.hadPrevVisible = False
                part.visibleNow = False
                continue
            anyVisible = False
            for j in range(length(part.solids)):
                s = part.solids[j]
                sv = isShown(s.mesh)
                s.visibleNow = sv
                if sv:
                    anyVisible = True
            part.hadPrevVisible = fe_2.hadPrevVisible and part.visibleNow
            part.visibleNow = anyVisible
            if not anyVisible:
                if not fe_2.reportedHiddenParts.has(part.name):
                    fe_2.reportedHiddenParts.add(part.name)
                    skipped.total += 1
                    skipped.hiddenParts += 1
                    warnings.append(Obj(code="PART_HIDDEN", id=fe_2.figure.name, part=part.name, frame=frame,
                        message=f"{text(fe_2.figure.name)}: body part {text(part.name)} is hidden at frame {text(frame)}"))
                continue
            part.seenFrames += 1

            savePrevious = part.hadPrevVisible
            if savePrevious:
                part.prevBox.set(part.box)
            e = fe_2.deltaHips.elements
            e0 = e[0]
            e1 = e[1]
            e2 = e[2]
            e4 = e[4]
            e5 = e[5]
            e6 = e[6]
            e8 = e[8]
            e9 = e[9]
            e10 = e[10]
            e12 = e[12]
            e13 = e[13]
            e14 = e[14]
            maxHips2 = 0
            maxWorld2 = 0

            for j in range(length(part.solids)):
                s = part.solids[j]
                if not s.visibleNow:
                    continue
                hadPrev = savePrevious and s.loaded
                s.load(stamp, s.prevP if hadPrev else None, s.prevBox if hadPrev else None)
                if s.hasNonFinite:
                    emitNonFinite(fe_2, part.name, frame)
                    continue
                if hadPrev and not s.still:
                    s.hasPrev = True
                counter.samples += s.sampleCount
                if hadPrev and not s.still:
                    prev = s.prevP
                    curr = s.p
                    for k in range(0, len(curr), 3):
                        px = prev[k]
                        py = prev[k + 1]
                        pz = prev[k + 2]
                        cx = curr[k]
                        cy = curr[k + 1]
                        cz = curr[k + 2]
                        hx = e0 * px + e4 * py + e8 * pz + e12 - cx
                        hy = e1 * px + e5 * py + e9 * pz + e13 - cy
                        hz = e2 * px + e6 * py + e10 * pz + e14 - cz
                        h2 = hx * hx + hy * hy + hz * hz
                        if h2 > maxHips2:
                            maxHips2 = h2
                        wx = px - cx
                        wy = py - cy
                        wz = pz - cz
                        w2 = wx * wx + wy * wy + wz * wz
                        if w2 > maxWorld2:
                            maxWorld2 = w2
            unionVisibleBoxes(part.solids, part.box)
            if savePrevious:
                for k in range(3):
                    part.sweptBox[k] = part.prevBox[k] if part.prevBox[k] < part.box[k] else part.box[k]
                    part.sweptBox[k + 3] = part.prevBox[k + 3] if part.prevBox[k + 3] > part.box[k + 3] else part.box[k
                        + 3]
                part.move = math.sqrt(maxHips2)
                part.world = math.sqrt(maxWorld2)
            else:
                part.prevBox.set(part.box)
                part.sweptBox.set(part.box)
                part.move = 0
                part.world = 0

        for i in range(len(things)):
            th = things[i]
            vis = isShown(th.mesh)
            th.hadPrevVisible = allowPrev and th.visibleNow
            th.visibleNow = vis
            if not vis:
                continue
            th.seenFrames += 1
            if th.geometry and th.mesh.geometry and th.geometry != th.mesh.geometry:
                idx = geometryIndex(th.mesh.geometry)
                if len(idx) >= 12 and len(idx) <= 90000:
                    groups = splitShells(th.mesh, idx)
                    if groups.size <= 60:
                        src = worldExtentsOf(th.mesh)
                        maxExt, minExt = src.maxExt, src.minExt
                        maxSubdiv = 20 if maxExt > 2.5 and minExt >= 0.25 else 160
                        rebuilt = []
                        for tris in groups.values():
                            s = createSolid(th.mesh, Obj(index=tris, closeRims=False, space=space, tag=th.baseLabel,
                                maxSubdiv=maxSubdiv))
                            if s.rim > 0:
                                continue
                            s.prevP = Float64Array(s.nv * 3)
                            s.prevBox = Float64Array(6)
                            s.hasPrev = False
                            rebuilt.append(s)
                        if len(rebuilt):
                            th.solids = rebuilt
                            th.geometry = th.mesh.geometry
                            th.dynamicLocal = True
                            th.hadPrevVisible = False
                            for pIdx in range(len(pairs)):
                                if pairs[pIdx].B == th:
                                    pairs[pIdx].slack = -1
                                    pairs[pIdx].skipUntil = -1
            if th.seatFronts:
                refreshSeatFronts(th.seatFronts)
            savePrevious = th.hadPrevVisible
            if savePrevious:
                th.prevBox.set(th.box)
            maxWorld2 = 0
            for j in range(length(th.solids)):
                s = th.solids[j]
                s.visibleNow = True
                hadPrev = savePrevious and s.loaded
                s.load(stamp, s.prevP if hadPrev else None, s.prevBox if hadPrev else None)
                if s.hasNonFinite:
                    emitNonFiniteThing(th, frame)
                    continue
                if hadPrev and not s.still:
                    s.hasPrev = True
                if hadPrev and not s.still:
                    prev = s.prevP
                    curr = s.p
                    for k in range(0, len(curr), 3):
                        wx = prev[k] - curr[k]
                        wy = prev[k + 1] - curr[k + 1]
                        wz = prev[k + 2] - curr[k + 2]
                        w2 = wx * wx + wy * wy + wz * wz
                        if w2 > maxWorld2:
                            maxWorld2 = w2
            unionVisibleBoxes(th.solids, th.box)
            if savePrevious:
                for k in range(3):
                    th.sweptBox[k] = th.prevBox[k] if th.prevBox[k] < th.box[k] else th.box[k]
                    th.sweptBox[k + 3] = th.prevBox[k + 3] if th.prevBox[k + 3] > th.box[k + 3] else th.box[k + 3]
                th.world = math.sqrt(maxWorld2)
            else:
                th.prevBox.set(th.box)
                th.sweptBox.set(th.box)
                th.world = 0

        for i in range(len(pairs)):
            q = pairs[i]
            if not q.awayCount or not q.A.visibleNow:
                continue
            savePrev = q.A.hadPrevVisible
            if savePrev:
                q.prevAwayBuf.set(q.awayBuf)
            for w in irange(q.awayCount):
                node, radius = take(q.rule.away[w], 2)
                node.getWorldPosition(_v0)
                k = 4 * w
                q.awayBuf[k] = _v0.x
                q.awayBuf[k + 1] = _v0.y
                q.awayBuf[k + 2] = _v0.z
                q.awayBuf[k + 3] = radius * radius
            if not savePrev:
                q.prevAwayBuf.set(q.awayBuf)

    def recordCandidate(q, frameVal, d, effLimit, prevFrame, currFrame, subU, prevHit=undefined, currHit=undefined):
        nonlocal worstOverall
        if prevHit is undefined:
            prevHit = False
        if currHit is undefined:
            currHit = False
        if not worstOverall or d > worstOverall.measured:
            worstOverall = Obj({"code": q.code, "id": q.id, "with": q.withWho, "partA": q.partA, "partB": q.partB,
                "frame": frameVal, "measured": round(d), "required": round(effLimit)})
        if d <= effLimit:
            return
        prev = frameHits.get(q.key)
        if not prev or d > prev.d:
            frameHits.set(q.key, Obj(q=q, d=d, baseLimit=effLimit, frame=frameVal, prevFrame=prevFrame,
                currFrame=currFrame, subU=subU, prevHit=prevHit, currHit=currHit, ax=best.ax, ay=best.ay, az=best.az,
                ox=best.ox, oy=best.oy, oz=best.oz))

    def flushFrameHits(frameIdx, isSubFrame):
        for key, hit in frameHits:
            q, d, baseLimit, frame, prevFrame, currFrame, subU, prevHit, currHit = hit.q, hit.d, hit.baseLimit, hit.frame, hit.prevFrame, hit.currFrame, hit.subU, hit.prevHit, hit.currHit
            acc = findMatchingAccept(accepts, q.code, q.id, q.partA, q.withWho, q.partB, frame, prevFrame, currFrame,
                isSubFrame, subU, prevHit, currHit, q.rawPartB)
            if acc:
                if d <= acc.depth:
                    acc.used = True
                    if d > acc.measured:
                        acc.measured = d
                        acc.required = baseLimit
                        acc.frame = frame
                    if acc.firstFrame is None:
                        acc.firstFrame = frame
                    acc.lastFrame = frame
                    if acc.lastCountedFrame != frameIdx:
                        acc.frames += 1
                        acc.lastCountedFrame = frameIdx
                    # Close any open violation stretch so `quick` never merges across an accepted gap.
                    openSt = activeStretches.get(key)
                    if openSt:
                        closedStretches.append(openSt)
                        activeStretches.delete(key)
                    continue
                acc.exceeded = True
            req = max_pair(baseLimit, acc.depth) if acc else baseLimit
            st = activeStretches.get(key)
            if st and frameIdx - st.lastIdx > maxStretchGap:
                closedStretches.append(st)
                st = None
            if not st:
                wayOut = [hit.ox, hit.oy, hit.oz]
                st = Obj({"code": q.code, "id": q.id, "with": q.withWho, "partA": q.partA, "partB": q.partB,
                    "figureA": q.A.figure, "figureB": None if q.B.prop else q.B.figure,
                    "thingB": q.B if q.B.prop else None, "frame": frame, "from": frame, "until": frame, "frames": 1,
                    "lastIdx": frameIdx, "lastCountedIdx": frameIdx, "measured": d, "required": req, "at": [hit.ax,
                    hit.ay, hit.az], "wayOut": wayOut, "dir": directionWords(q.A.figure, wayOut),
                    "bestPrevFrame": prevFrame, "bestCurrFrame": currFrame, "bestSubU": subU})
                activeStretches.set(key, st)
            else:
                st.until = frame
                st.lastIdx = frameIdx
                if st.lastCountedIdx != frameIdx:
                    st.frames += 1
                    st.lastCountedIdx = frameIdx
                if d > st.measured:
                    wayOut = [hit.ox, hit.oy, hit.oz]
                    st.measured = d
                    st.required = req
                    st.partB = q.partB
                    st.frame = frame
                    st.at = [hit.ax, hit.ay, hit.az]
                    st.wayOut = wayOut
                    st.dir = directionWords(q.A.figure, wayOut)
                    st.bestPrevFrame = prevFrame
                    st.bestCurrFrame = currFrame
                    st.bestSubU = subU
        frameHits.clear()

    def saveCurrentPart(part):
        if not part.savedBox:
            part.savedBox = Float64Array(6)
        part.savedBox.set(part.box)
        for i in range(length(part.solids)):
            s = part.solids[i]
            if s.still or not s.visibleNow or s.hasNonFinite:
                continue
            if not s.currP:
                s.currP = Float64Array(length(s.p))
                s.currBox = Float64Array(6)
            s.currP.set(s.p)
            s.currBox.set(s.box)

    def interpPart(part, u):
        changed = False
        for i in range(length(part.solids)):
            s = part.solids[i]
            if s.still or not s.visibleNow or s.hasNonFinite:
                continue
            s.loadInterpolated(s.prevP, s.currP, u)
            changed = True
        if changed:
            unionVisibleBoxes(part.solids, part.box)

    def restorePart(part):
        for i in range(length(part.solids)):
            s = part.solids[i]
            if s.still or not s.visibleNow or s.hasNonFinite:
                continue
            s.restorePositions(s.currP, s.currBox)
        part.box.set(part.savedBox)

    def checkBetweenFrames(frameIdx, prevFrame, currFrame, span):
        """Checks straight-line intermediate steps between `prevFrame` and `currFrame` for fast pairs."""
        for i in range(len(pairs)):
            q = pairs[i]
            A = q.A
            B = q.B
            if not A.visibleNow or not A.hadPrevVisible:
                continue
            if not B.visibleNow or not B.hadPrevVisible:
                continue
            if quick and not q.hasAccept and frameIdx < q.skipUntil:
                continue
            move = A.move + B.move if q.same else A.world + B.world
            if move <= q.stepLimit:
                continue
            if not boxesMeet(A.sweptBox, B.sweptBox):
                continue

            lim = thingPairLimit(A, B, limits) if q.kind == "thing" else q.baseLimit
            frontLim = q.frontLimit
            seatFronts = B.seatFronts if B.prop else None
            steps = min_pair(256, math.ceil(div(move, q.stepLimit)))
            saveCurrentPart(A)
            saveCurrentPart(B)
            deepest = 0
            deepestLim = lim
            deepestExcess = -lim
            deepestFrame = prevFrame
            deepestU = 0
            bestAx = 0
            bestAy = 0
            bestAz = 0
            bestOx = 0
            bestOy = 0
            bestOz = 0

            for k in range(1, steps):
                u = div(k, steps)
                interpPart(A, u)
                interpPart(B, u)
                if not boxesMeet(A.box, B.box):
                    continue
                if q.awayCount:
                    for w in irange(q.awayCount):
                        o = 4 * w
                        q.interpAwayBuf[o] = q.prevAwayBuf[o] + u * (q.awayBuf[o] - q.prevAwayBuf[o])
                        q.interpAwayBuf[o + 1] = q.prevAwayBuf[o + 1] + u * (q.awayBuf[o + 1] - q.prevAwayBuf[o + 1])
                        q.interpAwayBuf[o + 2] = q.prevAwayBuf[o + 2] + u * (q.awayBuf[o + 2] - q.prevAwayBuf[o + 2])
                        q.interpAwayBuf[o + 3] = q.awayBuf[o + 3]
                pWs = A.parentWs or 1
                measureBetween(A, B, q.rule, q.interpAwayBuf, q.awayCount, 2 * lim, seatFronts, lim, frontLim, best,
                    counter, False)
                if quick and (A.hand or B.hand) and best.excess <= 0 and (best.d > best.lim - 0.0025 * pWs
                        or min_pair(minBoxDim(A.box), minBoxDim(B.box)) < 0.035 * pWs):
                    measureBetween(A, B, q.rule, q.interpAwayBuf, q.awayCount, 2 * lim, seatFronts, lim, frontLim, best,
                        counter, True)
                if best.excess > deepestExcess or deepestExcess <= 0 and best.excess <= 0 and best.d > deepest:
                    deepest = best.d
                    deepestLim = best.lim
                    deepestExcess = best.excess
                    deepestFrame = round(prevFrame + u * span, 2)
                    deepestU = u
                    bestAx = best.ax
                    bestAy = best.ay
                    bestAz = best.az
                    bestOx = best.ox
                    bestOy = best.oy
                    bestOz = best.oz

            restorePart(A)
            restorePart(B)

            if deepest > 0:
                currHit = False
                if deepest > deepestLim and q.hasAccept and currFrame > prevFrame:
                    if boxesMeet(A.box, B.box):
                        pWs = A.parentWs or 1
                        measureBetween(A, B, q.rule, q.awayBuf, q.awayCount, 2 * lim, seatFronts, lim, frontLim, best,
                            counter, False)
                        if quick and (A.hand or B.hand) and best.excess <= 0 and (best.d > best.lim - 0.0025 * pWs
                                or min_pair(minBoxDim(A.box), minBoxDim(B.box)) < 0.035 * pWs):
                            measureBetween(A, B, q.rule, q.awayBuf, q.awayCount, 2 * lim, seatFronts, lim, frontLim,
                                best, counter, True)
                        currHit = best.excess > 0
                best.ax = bestAx
                best.ay = bestAy
                best.az = bestAz
                best.ox = bestOx
                best.oy = bestOy
                best.oz = bestOz
                recordCandidate(q, deepestFrame, deepest, deepestLim, prevFrame, currFrame, deepestU, q.prevHit,
                    currHit)
        if truthy(frameHits.size):
            flushFrameHits(frameIdx, True)

    # Main timeline loop. Steps up to 0.1 s (`span / fps <= 0.1`) are swept linearly between frames;
    # larger gaps are not swept, are counted in `checked.gapsSkipped`, and emit `FRAME_GAPS_SKIPPED`.
    maxSweepFrames = 0.1 * fps + 1e-9
    betweenFrames = 0
    gapsSkipped = 0
    largestGap = 0
    framesDone = 0
    for fi in range(len(frameList)):
        frame = frameList[fi]
        span = frame - at(frameList, fi - 1) if fi > 0 else 0
        sweepable = fi > 0 and span <= maxSweepFrames
        if fi > 0:
            poseAt(frame)
        loadAllSolids(fi, frame, sweepable)

        if sweepable:
            checkBetweenFrames(fi, at(frameList, fi - 1), frame, span)
            betweenFrames += 1
        elif fi > 0:
            gapsSkipped += 1
            if span > largestGap:
                largestGap = span
            # Gap > 0.1 s: never sweep linearly across skipped frames, never carry slack or quick-skip
            # across the jump, and close any open violation stretches.
            for st in activeStretches.values():
                closedStretches.append(st)
            activeStretches.clear()
            for st in activeCrush.values():
                closedCrush.append(st)
            activeCrush.clear()
            for i in range(len(pairs)):
                pairs[i].slack = -1
                pairs[i].skipUntil = -1
                pairs[i].prevHit = False

        for i in range(len(pairs)):
            q = pairs[i]
            A = q.A
            B = q.B
            if not A.visibleNow or not B.visibleNow:
                q.slack = -1
                continue

            lim = thingPairLimit(A, B, limits) if q.kind == "thing" else q.baseLimit
            frontLim = q.frontLimit
            seatFronts = B.seatFronts if B.prop else None
            if lim != q.lastLimit:
                q.slack = -1
                q.lastLimit = lim

            if quick and not q.hasAccept and fi < q.skipUntil:
                continue

            move = A.move + B.move if q.same else A.world + B.world
            hadPrevPair = A.hadPrevVisible and B.hadPrevVisible
            if hadPrevPair and q.slack > 0:
                q.slack -= move
                if q.slack > 0:
                    q.prevHit = False
                    continue

            if not boxesMeet(A.box, B.box):
                q.slack = boxGap(A.box, B.box) + lim
                q.prevHit = False
                continue

            pWs = A.parentWs or 1
            measureBetween(A, B, q.rule, q.awayBuf, q.awayCount, 2 * lim, seatFronts, lim, frontLim, best, counter,
                False)
            # In `quick`, re-sample hand pairs at 6 mm whenever within 2.5 mm of the limit (or on tiny objects)
            # so `quick` and `exact` always report the same pairs.
            if quick and (A.hand or B.hand) and best.excess <= 0 and (best.d > best.lim - 0.0025 * pWs
                    or min_pair(minBoxDim(A.box), minBoxDim(B.box)) < 0.035 * pWs):
                measureBetween(A, B, q.rule, q.awayBuf, q.awayCount, 2 * lim, seatFronts, lim, frontLim, best, counter,
                    True)

            d = best.d
            effLim = best.lim
            excess = best.excess
            q.prevHit = excess > 0
            if d > 0:
                recordCandidate(q, frame, d, effLim, frame, frame, 0, q.prevHit, q.prevHit)

            if excess > 0:
                acc = findMatchingAccept(accepts, q.code, q.id, q.partA, q.withWho, q.partB, frame, frame, frame, False,
                    0, True, True, q.rawPartB)
                if acc and d <= acc.depth:
                    q.slack = -1
                else:
                    q.slack = -1
                    if quick and not q.hasAccept:
                        q.skipUntil = fi + 10
            elif best.nearAway or frontLim > lim and d > lim:
                q.slack = 0
            else:
                q.slack = lim - d

        if truthy(frameHits.size):
            flushFrameHits(fi, False)

        # Check unpressed leg-on-leg crush limits on every visible clothed figure (exits in one AABB test when apart).
        for i in range(len(figEntries)):
            fe = figEntries[i]
            if not fe.visibleNow or not fe.figure.garments:
                continue
            pr = pressOf(fe.figure)
            if pr.ok:
                continue
            for hit in pr.crushed:
                key = f"{text(fe.figure.name)}|{text(hit.side)}|{text(hit.place)}"
                st = activeCrush.get(key)
                if st and fi - st.lastIdx > 1:
                    closedCrush.append(st)
                    st = None
                if not st:
                    st = Obj({"id": fe.figure.name, "from": frame, "until": frame, "frames": 1, "lastIdx": fi,
                        "frame": frame, "hit": hit})
                    activeCrush.set(key, st)
                else:
                    st.until = frame
                    st.lastIdx = fi
                    st.frames += 1
                    if hit.excess > st.hit.excess or hit.excess == st.hit.excess and hit.depth > st.hit.depth:
                        st.frame = frame
                        st.hit = hit
        framesDone += 1

    # Closing transition across the loop join (`last -> first`) when `loop: true`.
    # Swept only when the frame list covers the loop continuously with no skipped gaps > 0.1 s.
    if loop and len(frameList) >= 2:
        if gapsSkipped == 0:
            lastFrame = frameList[len(frameList) - 1]
            loopSpan = min_pair(maxSweepFrames, lastFrame - frameList[len(frameList) - 2])
            poseAt(frameList[0])
            loadAllSolids(len(frameList), frameList[0], True)
            checkBetweenFrames(len(frameList), lastFrame, frameList[0], loopSpan)
            betweenFrames += 1
        else:
            gapsSkipped += 1
    if gapsSkipped > 0:
        warnings.append(Obj(code="FRAME_GAPS_SKIPPED", id="auditBodies", gapsSkipped=gapsSkipped, largestGap=largestGap,
            largestGapSeconds=round(div(largestGap, fps), 3), fps=fps, fpsDefault=not fpsGiven,
            message=f"auditBodies: skipped between-frame sweep across {gapsSkipped} gap(s) > 0.1 s (largest {text(largestGap)} frames, {fixed(div(largestGap, fps), 2)} s at {text(fps)} fps{"" if fpsGiven else " default"})"))

    for fe in figEntries:
        if fe.seenFrames == 0:
            raise RangeError(f"{text(fe.figure.name)}: figure was hidden in all {framesAsked} frames; the stage or figure is switched off — pose it through director.evaluate(frame)")

    for st in activeStretches.values():
        closedStretches.append(st)
    for st in activeCrush.values():
        closedCrush.append(st)

    def refineWayOuts(stretches):
        """True `wayOut` refinement (cold path: runs once per violation stretch on its deepest frame).
        Evaluates shifted poses with ZERO vertex copies and ZERO BVH refits by offsetting sample
        queries directly (`pA + d` against `B`, `pB - d` against `A`), checking shifted AABBs first
        and returning on the first violating sample. Sets `wayOut = null` if nothing <= 300 mm frees it.
        """
        if not len(stretches):
            return
        savedSamples = counter.samples
        byKey = Map()
        for i in range(len(stretches)):
            st = stretches[i]
            k = f"{text(st.bestPrevFrame)}|{text(st.bestCurrFrame)}|{text(st.bestSubU)}"
            list_ = byKey.get(k)
            if not truthy(list_):
                byKey.set(k, (list_ := []))
            push(list_, st)

        def partsMatching(fig, label):
            fe = next((e for e in figEntries if e.figure == fig), undefined)
            if not fe:
                return []
            if label == "handL" or label == "handR":
                side = slice_of(label, -1)
                return [p for p in fe.parts if p.hand == side and p.visibleNow]
            return [p for p in fe.parts if js_same(p.name, label) and p.visibleNow]

        def boxClearDist(a, b, ux, uy, uz):
            bestD = math.inf
            if ux > 1e-6:
                d = (b[3] - a[0]) / ux
                if d < bestD:
                    bestD = d
            elif ux < -1e-6:
                d = div(a[3] - b[0], -ux)
                if d < bestD:
                    bestD = d
            if uy > 1e-6:
                d = (b[4] - a[1]) / uy
                if d < bestD:
                    bestD = d
            elif uy < -1e-6:
                d = div(a[4] - b[1], -uy)
                if d < bestD:
                    bestD = d
            if uz > 1e-6:
                d = (b[5] - a[2]) / uz
                if d < bestD:
                    bestD = d
            elif uz < -1e-6:
                d = div(a[5] - b[2], -uz)
                if d < bestD:
                    bestD = d
            return bestD if bestD > 0 else 0

        def shiftedBoxesMeet(a, b, dx, dy, dz):
            return a[0] + dx <= b[3] and a[3] + dx >= b[0] and a[1] + dy <= b[4] and a[4] + dy >= b[1] and a[2] + dz <= b[5] and a[5] + dz >= b[2]

        def solidSamplesOf(s, useFine):
            if useFine:
                f = s.pointsFine(0.006 * (s.parentWs or 1))
                return Obj(pts=f.pts, count=f.count)
            return Obj(pts=s.points(), count=s.sampleCount)

        stamp = len(frameList) + 100

        for group in byKey.values():
            sample = group[0]
            if sample.bestSubU > 0:
                poseAt(sample.bestPrevFrame)
                loadAllSolids((stamp := stamp + 1) - 1, sample.bestPrevFrame, False)
                poseAt(sample.bestCurrFrame)
                loadAllSolids((stamp := stamp + 1) - 1, sample.bestCurrFrame, True)
            else:
                poseAt(sample.bestCurrFrame)
                loadAllSolids((stamp := stamp + 1) - 1, sample.bestCurrFrame, False)

            for gi in range(len(group)):
                st = group[gi]
                partsA = partsMatching(st.figureA, st.partA)
                partsB = [st.thingB] if st.thingB else partsMatching(st.figureB, st.partB)
                if not len(partsA) or not len(partsB):
                    continue

                if st.bestSubU > 0:
                    for p in partsA:
                        saveCurrentPart(p)
                        interpPart(p, st.bestSubU)
                    for p in partsB:
                        saveCurrentPart(p)
                        interpPart(p, st.bestSubU)

                # Pre-build solid pair specs & sample caches once per stretch (zero per-step copies/refits).
                pairSpecs = []
                for ia in range(len(partsA)):
                    pA = partsA[ia]
                    fineA = bool(pA.hand)
                    for ib in range(len(partsB)):
                        pB = partsB[ib]
                        fineB = bool(pB.hand)
                        isThing = bool(pB.prop)
                        rule = Obj() if isThing else pairRule(pA, pB, limits)
                        if not rule:
                            continue
                        lim = thingPairLimit(pA, pB, limits) if isThing else rule.limit
                        frontLim = seatFrontThighLimit(pA, pB, limits) if isThing else 0
                        seatFronts = pB.seatFronts if isThing else None
                        figScale = figureWorldScale(pA.figure)
                        only = default(rule.only, None)
                        checkAB = not only or js_same(pA.base, only)
                        checkBA = not only or js_same(pB.base, only)
                        awayBuf = None
                        awayCount = length(rule.away) if truthy(rule.away) else 0
                        if awayCount:
                            awayBuf = Float64Array(awayCount * 4)
                            for w in irange(awayCount):
                                node, radius = take(rule.away[w], 2)
                                node.getWorldPosition(_v0)
                                awayBuf[4 * w] = _v0.x
                                awayBuf[4 * w + 1] = _v0.y
                                awayBuf[4 * w + 2] = _v0.z
                                awayBuf[4 * w + 3] = radius * radius
                        solidPairs = []
                        for saI in range(length(pA.solids)):
                            sa = pA.solids[saI]
                            if not sa.visibleNow or sa.hasNonFinite:
                                continue
                            if rule.bend and (sa.tag == "bend" or sa.tag == "joint"):
                                continue
                            sampA = solidSamplesOf(sa, fineA)
                            for sbI in range(length(pB.solids)):
                                sb = pB.solids[sbI]
                                if not sb.visibleNow or sb.hasNonFinite:
                                    continue
                                if rule.bend and (sb.tag == "bend" or sb.tag == "joint"):
                                    continue
                                sampB = solidSamplesOf(sb, fineB)
                                solidPairs.append(Obj(sa=sa, sb=sb, ptsA=sampA.pts, nA=sampA.count, ptsB=sampB.pts,
                                    nB=sampB.count))
                        if len(solidPairs):
                            pairSpecs.append(Obj(pA=pA, pB=pB, rule=rule, lim=lim, frontLim=frontLim,
                                seatFronts=seatFronts, figScale=figScale, checkAB=checkAB, checkBA=checkBA,
                                awayBuf=awayBuf, awayCount=awayCount, solidPairs=solidPairs,
                                exceededReq=st.required if st.required > lim else 0))

                def isFreeAt(ux, uy, uz, dist):
                    dx = ux * dist
                    dy = uy * dist
                    dz = uz * dist
                    for k in range(len(pairSpecs)):
                        sp = pairSpecs[k]
                        if not shiftedBoxesMeet(sp.pA.box, sp.pB.box, dx, dy, dz):
                            continue
                        rule, lim, frontLim, seatFronts, figScale, checkAB, checkBA, awayBuf, awayCount, solidPairs, exceededReq = sp.rule, sp.lim, sp.frontLim, sp.seatFronts, sp.figScale, sp.checkAB, sp.checkBA, sp.awayBuf, sp.awayCount, sp.solidPairs, sp.exceededReq
                        hasFront = frontLim > lim and seatFronts and length(seatFronts) > 0
                        baseReq = exceededReq if exceededReq > lim else lim

                        for si in range(len(solidPairs)):
                            src = solidPairs[si]
                            sa, sb, ptsA, nA, ptsB, nB = src.sa, src.sb, src.ptsA, src.nA, src.ptsB, src.nB
                            if not shiftedBoxesMeet(sa.box, sb.box, dx, dy, dz):
                                continue

                            if rule.fold:
                                aIsPalm = sa.digit == 5
                                digitSolid = sb if aIsPalm else sa
                                palmSolid = sa if aIsPalm else sb
                                dPts = ptsB if aIsPalm else ptsA
                                dN = nB if aIsPalm else nA
                                sdx = -dx if aIsPalm else dx
                                sdy = -dy if aIsPalm else dy
                                sdz = -dz if aIsPalm else dz
                                if digitSolid.tipIdx is undefined:
                                    idx = index_of(digitSolid.src, digitSolid.pole)
                                    if idx < 0:
                                        idx = 0
                                    digitSolid.tipIdx = idx
                                tipO = 3 * digitSolid.tipIdx
                                tx = digitSolid.p[tipO]
                                ty = digitSolid.p[tipO + 1]
                                tz = digitSolid.p[tipO + 2]
                                r2 = ((0.026 if digitSolid.digit == 0 else 0.036) * figScale) ** 2
                                pb = palmSolid.box
                                for i in irange(dN):
                                    o = 3 * i
                                    rx = dPts[o]
                                    ry = at(dPts, o + 1)
                                    rz = at(dPts, o + 2)
                                    if (rx - tx) ** 2 + (ry - ty) ** 2 + (rz - tz) ** 2 > r2:
                                        continue
                                    qx = rx + sdx
                                    qy = ry + sdy
                                    qz = rz + sdz
                                    if qx <= pb[0] or qy <= pb[1] or qz <= pb[2] or qx >= pb[3] or qy >= pb[4] or qz >= pb[5]:
                                        continue
                                    if depthAtXYZ(palmSolid, qx, qy, qz, baseReq) > baseReq:
                                        return False
                                continue

                            if checkAB:
                                bx = sb.box
                                bx0 = bx[0]
                                bx1 = bx[1]
                                bx2 = bx[2]
                                bx3 = bx[3]
                                bx4 = bx[4]
                                bx5 = bx[5]
                                neckCheck = bool(sa.beard and truthy(sb.cloth) and sb.neckCap)
                                for i in irange(nA):
                                    o = 3 * i
                                    qx = ptsA[o] + dx
                                    qy = ptsA[o + 1] + dy
                                    qz = ptsA[o + 2] + dz
                                    if qx <= bx0 or qy <= bx1 or qz <= bx2 or qx >= bx3 or qy >= bx4 or qz >= bx5:
                                        continue
                                    if neckCheck and inNeckCap(sb, qx, qy, qz, figScale):
                                        continue
                                    if awayCount > 0:
                                        ex = False
                                        for w in irange(awayCount):
                                            wk = 4 * w
                                            if (qx - awayBuf[wk]) ** 2 + (qy - awayBuf[wk + 1]) ** 2 + (qz - awayBuf[wk
                                                    + 2]) ** 2 < awayBuf[wk + 3]:
                                                ex = True
                                                break
                                        if ex:
                                            continue
                                    req = max_pair(frontLim, exceededReq) if hasFront and inSeatFrontEdge(seatFronts,
                                        qx, qy, qz, figScale) else baseReq
                                    if depthAtXYZ(sb, qx, qy, qz, req) > req:
                                        return False

                            if checkBA:
                                ax = sa.box
                                ax0 = ax[0]
                                ax1 = ax[1]
                                ax2 = ax[2]
                                ax3 = ax[3]
                                ax4 = ax[4]
                                ax5 = ax[5]
                                neckCheck = bool(sb.beard and truthy(sa.cloth) and sa.neckCap)
                                for i in irange(nB):
                                    o = 3 * i
                                    wx = ptsB[o]
                                    wy = at(ptsB, o + 1)
                                    wz = at(ptsB, o + 2)
                                    qx = wx - dx
                                    qy = wy - dy
                                    qz = wz - dz
                                    if qx <= ax0 or qy <= ax1 or qz <= ax2 or qx >= ax3 or qy >= ax4 or qz >= ax5:
                                        continue
                                    if neckCheck and inNeckCap(sa, qx, qy, qz, figScale):
                                        continue
                                    if awayCount > 0:
                                        ex = False
                                        for w in irange(awayCount):
                                            wk = 4 * w
                                            if (wx - awayBuf[wk]) ** 2 + (wy - awayBuf[wk + 1]) ** 2 + (wz - awayBuf[wk
                                                    + 2]) ** 2 < awayBuf[wk + 3]:
                                                ex = True
                                                break
                                        if ex:
                                            continue
                                    req = max_pair(frontLim, exceededReq) if hasFront and inSeatFrontEdge(seatFronts,
                                        wx, wy, wz, figScale) else baseReq
                                    if depthAtXYZ(sa, qx, qy, qz, req) > req:
                                        return False
                    return True

                dirs = buildCandidateDirections(st.figureA, st.wayOut, partsA, partsB)
                parentWs = figureWorldScale(st.figureA) / (st.figureA.scale or 1)
                MAX_SHIFT = 0.300 * parentWs
                STEP = 0.020 * parentWs
                bestDist = math.inf
                bestVec = None

                for di in range(len(dirs)):
                    ux, uy, uz = take(dirs[di], 3)
                    dBoxMax = 0
                    for k in range(len(pairSpecs)):
                        dSep = boxClearDist(pairSpecs[k].pA.box, pairSpecs[k].pB.box, ux, uy, uz)
                        if dSep > dBoxMax:
                            dBoxMax = dSep
                    cap = min_(MAX_SHIFT, bestDist, dBoxMax + 1e-4)
                    if cap <= 1e-4:
                        break
                    foundHi = -1
                    foundLo = 0
                    if di == 0:
                        guess = min_pair(cap, max_pair(st.measured, 0.005))
                        if isFreeAt(ux, uy, uz, guess):
                            foundHi = guess
                            foundLo = 0
                    if foundHi < 0:
                        if cap <= STEP:
                            if isFreeAt(ux, uy, uz, cap):
                                foundHi = cap
                                foundLo = 0
                        else:
                            d = STEP
                            while d <= cap + 1e-6:
                                probe = min_pair(d, cap)
                                if isFreeAt(ux, uy, uz, probe):
                                    foundHi = probe
                                    foundLo = max_pair(0, probe - STEP)
                                    break
                                if probe >= cap:
                                    break
                                d += STEP
                    if foundHi < 0:
                        continue
                    lo = foundLo
                    hi = foundHi
                    for it in range(7):
                        mid = 0.5 * (lo + hi)
                        if isFreeAt(ux, uy, uz, mid):
                            hi = mid
                        else:
                            lo = mid
                    if hi < bestDist and hi <= MAX_SHIFT + 1e-9 and isFreeAt(ux, uy, uz, hi):
                        bestDist = hi
                        bestVec = [ux * hi, uy * hi, uz * hi]

                if st.bestSubU > 0:
                    for p in partsA:
                        restorePart(p)
                    for p in partsB:
                        restorePart(p)

                if bestVec:
                    st.wayOut = bestVec
                    st.dir = directionWords(st.figureA, bestVec)
                else:
                    st.wayOut = None
                    st.dir = None
        counter.samples = savedSamples

    refineWayOuts(closedStretches)

    # Record any scene things that remained hidden across every frame of the run.
    shownThingsCount = 0
    for i in range(len(things)):
        th = things[i]
        if th.seenFrames > 0:
            shownThingsCount += 1
        else:
            recordSkip(th.mesh, th.name, "hiddenThings", "hidden in all frames")

    # Validate `accept` names now that every shown figure has been mapped.
    validPartsByFig = Map()
    for entry in figEntries:
        set_ = Set([p.name for p in entry.parts])
        if any(p.hand == "L" for p in entry.parts):
            set_.add("handL")
        if any(p.hand == "R" for p in entry.parts):
            set_.add("handR")
        validPartsByFig.set(entry.figure.name, set_)
    validThingNames = Set()
    for th in things:
        validThingNames.add(th.ownerName)
        validThingNames.add(th.name)
        if th.rawName:
            validThingNames.add(th.rawName)

    def isHandSubpartName(nm):
        if not Regex("[RL]$").test(nm):
            return False
        base = slice_of(nm, 0, -1)
        return base == "palm" or DIGIT_SET.has(base)
    def handSideOf(nm):
        if not Regex("[RL]$").test(nm):
            return ""
        base = slice_of(nm, 0, -1)
        return slice_of(nm, -1) if base == "palm" or DIGIT_SET.has(base) else ""

    for e in accepts:
        ownParts = validPartsByFig.get(e.who)
        known = bool(ownParts and ownParts.has(e.part))
        if known:
            selfPart = None
            if ownParts.has(e["with"]):
                selfPart = e["with"]
            elif e["with"].startswith("self.") and ownParts.has(slice_of(e["with"], 5)):
                selfPart = slice_of(e["with"], 5)
            elif e["with"].startswith(f"{text(e.who)}.") and ownParts.has(slice_of(e["with"], length(e.who) + 1)):
                selfPart = slice_of(e["with"], length(e.who) + 1)

            otherOk = False
            dot = last_index_of(e["with"], ".")
            if dot > 0:
                otherName = slice_of(e["with"], 0, dot)
                otherPart = slice_of(e["with"], dot + 1)
                op = validPartsByFig.get(otherName)
                if op and op.has(otherPart) and not isHandSubpartName(otherPart):
                    otherOk = True
            thingOk = validThingNames.has(e["with"])
            # Individual hand subparts (`palmR`, `thumbR`, `indexR`, ...) are only valid paired with another
            # part of the SAME hand; against trunk, other limbs, other people, or things, they collapse to `handL` / `handR`.
            if isHandSubpartName(e.part):
                known = bool(selfPart and handSideOf(selfPart) == handSideOf(e.part))
            elif selfPart and isHandSubpartName(selfPart):
                known = handSideOf(e.part) == handSideOf(selfPart)
            else:
                known = bool(selfPart) or otherOk or thingOk
        if not known:
            e.unknown = True
            staticViolations.append(Obj({"code": "ACCEPT_UNKNOWN", "id": e.who, "with": e["with"], "partA": e.part,
                "partB": e["with"], "frame": None, "from": e["from"], "until": e.to, "frames": 0, "measured": 0,
                "required": e.depth, "at": None, "wayOut": None,
                "message": f"{text(e.who)}: accept names unknown figure, part, or object ({text(e.part)} with {text(e["with"])})",
                "suggestedFix": Obj({"action": "fixAccept", "who": e.who, "part": e.part, "with": e["with"]})}))

    violations = [*staticViolations]
    if framesDone != framesAsked:
        violations.append(Obj({"code": "INCOMPLETE_RUN", "id": "auditBodies", "with": None, "partA": None,
            "partB": None, "frame": None, "from": frameList[0], "until": frameList[len(frameList) - 1],
            "frames": framesDone, "measured": framesDone, "required": framesAsked, "at": None, "wayOut": None,
            "message": f"auditBodies completed only {framesDone} of {framesAsked} frames asked",
            "suggestedFix": Obj(action="rerunAudit", framesAsked=framesAsked, framesDone=framesDone)}))

    for st in closedStretches:
        wayOut = [round(st.wayOut[0]), round(st.wayOut[1]), round(st.wayOut[2])] if st.wayOut else None
        entry = Obj({"code": st.code, "id": st.id, "with": st["with"], "partA": st.partA, "partB": st.partB,
            "frame": st.frame, "from": st["from"], "until": st.until, "frames": st.frames,
            "measured": round(st.measured), "required": round(st.required), "at": [round(st.at[0]), round(st.at[1]),
            round(st.at[2])], "wayOut": wayOut, "message": "", "suggestedFix": Obj({"action": "clear" if truthy(wayOut)
            else "turn", "id": st.id, "part": st.partA, "with": st["with"], "by": round(st.measured),
            "wayOut": wayOut})})
        entry.message = formatMessage(entry, fps, st.dir)
        violations.append(entry)

    for st in closedCrush:
        h = st.hit
        wayOut = [round(h.wayOut[0]), round(h.wayOut[1]), round(h.wayOut[2])] if h.wayOut else None
        freeMm = max_pair(1, iround((math.hypot(wayOut[0], wayOut[1], wayOut[2]) if truthy(wayOut) else max_pair(0,
            h.depth - h.limit)) * 1000))
        span = f"frame {text(st["from"])}" if st["from"] == st.until else f"frames {text(st["from"])} to {text(st.until)}"
        violations.append(Obj({"code": "LIMB_CRUSHED", "id": st.id, "with": "self", "partA": h.limb,
            "partB": h.otherLimb, "place": h.place, "share": round(h.share, 4), "limit": round(h.limit),
            "limitShare": round(h.limitShare, 4), "ordinary": round(h.ordinary), "excess": round(h.excess),
            "frame": st.frame, "from": st["from"], "until": st.until, "frames": st.frames, "measured": round(h.depth),
            "required": round(h.limit), "at": [round(h.at[0]), round(h.at[1]), round(h.at[2])], "wayOut": wayOut,
            "message": f"{text(st.id)}: the {"left" if h.side == "L" else "right"} {text(h.place)} is pressed {fixed(h.depth * 1000, 1)} mm ({fixed(h.share * 100, 1)}%, limit {fixed(h.limit * 1000, 1)} mm) at {fixed(div(st.frame, fps), 2)} s ({span}); {freeMm} mm apart frees it",
            "suggestedFix": Obj({"action": "separateLegs", "id": st.id, "part": h.limb, "with": h.otherLimb,
            "place": h.place, "share": round(h.share, 4), "limit": round(h.limit), "wayOut": wayOut})}))

    accepted = []
    for e in accepts:
        if truthy(get(e, "unknown")):
            continue
        if e.used:
            accepted.append(Obj({"who": e.who, "part": e.part, "with": e["with"], "depth": round(e.depth),
                "measured": round(e.measured), "required": round(e.required), "frame": e.frame, "from": e.firstFrame,
                "until": e.lastFrame, "frames": e.frames, "why": e.why}))
        elif not e.exceeded:
            violations.append(Obj({"code": "ACCEPT_NOT_NEEDED", "id": e.who, "with": e["with"], "partA": e.part,
                "partB": e["with"], "frame": None, "from": e["from"], "until": e.to, "frames": 0, "measured": 0,
                "required": round(e.depth), "at": None, "wayOut": None,
                "message": f"{text(e.who)}: accept for {text(e.part)} with {text(e["with"])} (up to {fixed(e.depth * 1000, 1)} mm) was never needed",
                "suggestedFix": Obj({"action": "removeAccept", "who": e.who, "part": e.part, "with": e["with"]})}))

    sort(violations, lambda a, b: (got_2 if truthy(got_2 := got if truthy(got := default(b.measured,
        0) - default(a.measured, 0)) else default(a.frame, 0) - default(b.frame, 0)) else locale_compare(a.id,
        b.id)) or locale_compare(text(a.partA), text(b.partA)))

    worst = default(next((v for v in violations if v.measured > 0), undefined), worstOverall)
    shownPartsCount = len([p for p in allParts if p.seenFrames > 0])
    checkedCounts = merge(Obj(figures=len(figList), parts=shownPartsCount, pairs=len(pairs), frames=framesDone,
        framesAsked=framesAsked, samples=counter.samples), Obj(things=shownThingsCount) if shownThingsCount > 0
        else Obj(), Obj(skipped=skipped.total) if skipped.total > 0 else Obj())
    report = withChecked(Obj(ok=len(violations) == 0, violations=violations, warnings=warnings, accepted=accepted,
        worst=worst, skipped=freeze_data(merge(skipped)), framesAsked=framesAsked, framesDone=framesDone),
        checkedCounts, Obj(name="auditBodies"))
    report.checked = freeze_data(merge(report.checked, betweenFrames=betweenFrames, gapsSkipped=gapsSkipped))
    return report

# Common gate form for composition with other audits in later rounds.
def applies(input, *_):
    if not get(input, "root") or not truthy(get(input, "figures")):
        return False
    if isinstance(get(input, "figures"), list):
        return some(get(input, "figures"), truthy)
    if truthy(get(get(input, "figures"), "root")) and isinstance(get(get(input, "figures"), "limbs"), list):
        return True
    return is_object(get(input, "figures")) and some(values(get(input, "figures")), truthy)
bodiesGate = freeze_data(Obj(name="bodies", needs=freeze_data(["root", "figures", "evalFrame", "end"]), applies=applies,
    run=lambda input=undefined, *_: auditBodies(input)))

from .body_map import (BODY_CONTACTS, bodyPartsOf)
from .solid_depth import (createSolid)

# ── Resting Hand Float Audit (`REST_HAND_FLOAT`) ─────────────────────────────
REST_HAND_LIMITS = freeze_data(Obj(default=0.008, rest=0.008, lap=0.008, armrest=0.008, table=0.008, bed=0.008,
    wall=0.008, hug_back=0.006, hug=0.006, shoulder_pat=0.004, pat=0.004, chin=0.004, jaw=0.004, stationarySpeed=0.04))

_bvhStack = Int32Array(256)

def pointBoxDistSq(b, o, x, y, z=undefined):
    dx = b[o] - x if x < b[o] else x - b[o + 3] if x > b[o + 3] else 0
    dy = b[o + 1] - y if y < b[o + 1] else y - b[o + 4] if y > b[o + 4] else 0
    dz = b[o + 2] - z if z < b[o + 2] else z - b[o + 5] if z > b[o + 5] else 0
    return dx * dx + dy * dy + dz * dz

def pointTriDistSq(p, a, b, c, x, y, z):
    """Exact squared distance from point `(x, y, z)` to triangle `(a, b, c)` in flat vertex buffer `p`."""
    ax = p[a]
    ay = at(p, a + 1)
    az = at(p, a + 2)
    bx = p[b]
    by = at(p, b + 1)
    bz = at(p, b + 2)
    cx = p[c]
    cy = at(p, c + 1)
    cz = at(p, c + 2)
    abx = bx - ax
    aby = by - ay
    abz = bz - az
    acx = cx - ax
    acy = cy - ay
    acz = cz - az
    apx = x - ax
    apy = y - ay
    apz = z - az
    d1 = abx * apx + aby * apy + abz * apz
    d2 = acx * apx + acy * apy + acz * apz
    if d1 <= 0 and d2 <= 0:
        return apx * apx + apy * apy + apz * apz
    bpx = x - bx
    bpy = y - by
    bpz = z - bz
    d3 = abx * bpx + aby * bpy + abz * bpz
    d4 = acx * bpx + acy * bpy + acz * bpz
    if d3 >= 0 and d4 <= d3:
        return bpx * bpx + bpy * bpy + bpz * bpz
    vc = d1 * d4 - d3 * d2
    if vc <= 0 and d1 >= 0 and d3 <= 0:
        v_2 = d1 / (got if truthy(got := d1 - d3) else 1)
        rx_2 = ax + v_2 * abx - x
        ry_2 = ay + v_2 * aby - y
        rz_2 = az + v_2 * abz - z
        return rx_2 * rx_2 + ry_2 * ry_2 + rz_2 * rz_2
    cpx = x - cx
    cpy = y - cy
    cpz = z - cz
    d5 = abx * cpx + aby * cpy + abz * cpz
    d6 = acx * cpx + acy * cpy + acz * cpz
    if d6 >= 0 and d5 <= d6:
        return cpx * cpx + cpy * cpy + cpz * cpz
    vb = d5 * d2 - d1 * d6
    if vb <= 0 and d2 >= 0 and d6 <= 0:
        w_2 = d2 / (got_2 if truthy(got_2 := d2 - d6) else 1)
        rx_2 = ax + w_2 * acx - x
        ry_2 = ay + w_2 * acy - y
        rz_2 = az + w_2 * acz - z
        return rx_2 * rx_2 + ry_2 * ry_2 + rz_2 * rz_2
    va = d3 * d6 - d5 * d4
    if va <= 0 and d4 - d3 >= 0 and d5 - d6 >= 0:
        w_2 = (d4 - d3) / (got_3 if truthy(got_3 := d4 - d3 + (d5 - d6)) else 1)
        rx_2 = bx + w_2 * (cx - bx) - x
        ry_2 = by + w_2 * (cy - by) - y
        rz_2 = bz + w_2 * (cz - bz) - z
        return rx_2 * rx_2 + ry_2 * ry_2 + rz_2 * rz_2
    denom = 1 / (got_4 if truthy(got_4 := va + vb + vc) else 1)
    v = vb * denom
    w = vc * denom
    rx = ax + abx * v + acx * w - x
    ry = ay + aby * v + acy * w - y
    rz = az + abz * v + acz * w - z
    return rx * rx + ry * ry + rz * rz

def pointToSolidGap(solid, x, y, z, cap=undefined):
    """Exact Euclidean gap from `(x, y, z)` to the exterior surface of `solid` (0 if touching or inside)."""
    if cap is undefined:
        cap = math.inf
    if not solid or solid.hasNonFinite or solid.nt <= 0:
        return math.inf
    b = solid.box
    boxD2 = pointBoxDistSq(b, 0, x, y, z)
    if boxD2 >= cap * cap:
        return math.inf
    if boxD2 == 0 and depthAtXYZ(solid, x, y, z) > 0:
        return 0

    if solid.fit < 0 or not solid.bb:
        solid.refit()
    bestD2 = cap * cap
    bb, na, nb, nr, order, tri, p, triCap = solid.bb, solid.na, solid.nb, solid.nr, solid.order, solid.tri, solid.p, solid.cap
    sp = 0
    _bvhStack[(sp := sp + 1) - 1] = 0
    while sp > 0:
        node = _bvhStack[(sp := sp - 1)]
        if pointBoxDistSq(bb, node * 6, x, y, z) >= bestD2:
            continue
        right = nr[node]
        if right < 0:
            a = na[node]
            end = nb[node]
            for i in irange(a, end):
                t = order[i]
                if triCap and at(triCap, t):
                    continue
                o = 3 * t
                d2 = pointTriDistSq(p, 3 * tri[o], 3 * tri[o + 1], 3 * tri[o + 2], x, y, z)
                if d2 < bestD2:
                    bestD2 = d2
        else:
            left = node + 1
            dL = pointBoxDistSq(bb, left * 6, x, y, z)
            dR = pointBoxDistSq(bb, right * 6, x, y, z)
            if dL < dR:
                if dR < bestD2:
                    _bvhStack[(sp := sp + 1) - 1] = right
                if dL < bestD2:
                    _bvhStack[(sp := sp + 1) - 1] = left
            else:
                if dL < bestD2:
                    _bvhStack[(sp := sp + 1) - 1] = left
                if dR < bestD2:
                    _bvhStack[(sp := sp + 1) - 1] = right
    return math.sqrt(bestD2) if bestD2 < math.inf else math.inf

def isFigureObject(x):
    return bool(x and is_object(x) and truthy(x.root) and isinstance(x.arms, list) and length(x.arms) >= 2)

def normalizeHandIndex(hand, *_):
    if hand == 0 or hand == "right" or hand == "R" or hand == "handR":
        return 0
    if hand == 1 or hand == "left" or hand == "L" or hand == "handL":
        return 1
    return None

def vec3Array(v):
    if isinstance(v, list) and len(v) >= 3 and is_number(v[0]) and is_number(v[1]) and is_number(v[2]):
        return [v[0], v[1], v[2]]
    if truthy(v) and is_object(v) and is_finite(get(v, "x")) and is_finite(get(v, "y")) and is_finite(get(v, "z")):
        return [get(v, "x"), get(v, "y"), get(v, "z")]
    return None

def sampleHandPoints(figure, handIndex, *_):
    """Collects drawn hand skin surface points in world space (palm + digits only, strictly excluding forearm)."""
    arm = get(figure.arms, handIndex)
    rigRoot = get(get(arm, "rig"), "root")
    pts = []
    if rigRoot:
        meshes = []
        def fn(o, *_):
            if get(o, "isMesh") and get(get(get(o.geometry, "attributes"), "position"), "count") and isShown(o):
                meshes.append(o)
        rigRoot.traverse(fn)
        for mi in range(len(meshes)):
            m = meshes[mi]
            m.updateMatrixWorld(True)
            pos = m.geometry.attributes.position
            e = m.matrixWorld.elements
            for i in irange(pos.count):
                lx = pos.getX(i)
                ly = pos.getY(i)
                lz = pos.getZ(i)
                pts.append([e[0] * lx + e[4] * ly + e[8] * lz + e[12], e[1] * lx + e[5] * ly + e[9] * lz + e[13],
                    e[2] * lx + e[6] * ly + e[10] * lz + e[14]])
    if not len(pts):
        w = get(get(get(figure.state, "hands"), handIndex), "wrist")
        if w:
            pts.append([w.x, w.y, w.z])
        elif get(arm, "end"):
            arm.end.getWorldPosition(_v0)
            pts.append([_v0.x, _v0.y, _v0.z])
    return pts

def handWristWorld(figure, handIndex):
    w = get(get(get(figure.state, "hands"), handIndex), "wrist")
    if w and is_finite(w.x):
        return [w.x, w.y, w.z]
    arm = get(figure.arms, handIndex)
    if get(arm, "end"):
        arm.end.getWorldPosition(_v0)
        return [_v0.x, _v0.y, _v0.z]
    return None

def collectFigureSurfaceMeshes(fig, kind):
    """Collects meshes from a figure suitable as a contact surface for a given resting kind."""
    meshes = []
    def addTree(obj, skipSet=None):
        if not obj:
            return
        def fn(o, *_):
            if skipSet and skipSet.has(o):
                return
            if get(o, "isMesh") and get(get(get(o.geometry, "attributes"), "position"),
                    "count") and isShown(o) and not isPureEffect(o):
                if not includes(meshes, o):
                    meshes.append(o)
        obj.traverse(fn)
    if kind == "chin" or kind == "jaw":
        addTree(fig.head)
        return meshes
    if kind == "lap":
        for p in default(get(fig.garments, "parts"), []):
            if get(p, "isMesh") and (not nil(p.name) and p.name.endswith(".trouser") or not nil(p.name)
                    and p.name.endswith(".garment") or not nil(p.name) and p.name.endswith(".apron")) and isShown(p):
                meshes.append(p)
        if not len(meshes) and isinstance(fig.legs, list):
            for leg in fig.legs:
                if get(leg, "a"):
                    addTree(leg.a)
        return meshes
    # Exclude hands when targeting a partner's back or shoulder so partner hands cannot mask a gap.
    excludeHands = Set()
    if kind == "hug_back" or kind == "hug" or kind == "shoulder_pat" or kind == "pat":
        for arm in default(fig.arms, []):
            if get(get(arm, "rig"), "root"):
                arm.rig.root.traverse(lambda o, *_: excludeHands.add(o))
    addTree(fig.root, excludeHands)
    return meshes

def buildSurfaceEvaluator(rawSurface, kind, nameHint, solidCache):
    if not truthy(rawSurface):
        return None
    label = nameHint or get(rawSurface, "name") or kind or "surface"

    # 1. NEngine Figure as target (e.g. partner in hug/pat, or own head/lap)
    if isFigureObject(rawSurface):
        meshes = collectFigureSurfaceMeshes(rawSurface, kind)
        def fn(m):
            s = solidCache.get(m)
            if not s:
                s = createSolid(m)
                solidCache.set(m, s)
            return s
        solids = [fn(v) for v in meshes]
        def prepare(stamp=undefined, *_):
            get(rawSurface, "root").updateMatrixWorld(True)
            for i in range(len(solids)):
                solids[i].load(stamp)
        def distanceToPoint(x, y=undefined, z=undefined, cap=undefined, *_):
            best = cap
            for i in range(len(solids)):
                d = pointToSolidGap(solids[i], x, y, z, best)
                if d < best:
                    best = d
                    if best == 0:
                        return 0
            return best
        return Obj(name=get(rawSurface, "name") if truthy(get(rawSurface, "name")) else label, prepare=prepare,
            distanceToPoint=distanceToPoint)

    # 2. THREE.Object3D (Mesh or Group)
    if get(rawSurface, "isObject3D"):
        meshes_2 = []
        def fn_2(o, *_):
            if get(o, "isMesh") and get(get(get(o.geometry, "attributes"), "position"),
                    "count") and isShown(o) and not isPureEffect(o):
                meshes_2.append(o)
        rawSurface.traverse(fn_2)
        def fn_3(m):
            s = solidCache.get(m)
            if not s:
                s = createSolid(m)
                solidCache.set(m, s)
            return s
        solids_2 = [fn_3(v) for v in meshes_2]
        def prepare_2(stamp=undefined, *_):
            rawSurface.updateMatrixWorld(True)
            for i in range(len(solids_2)):
                solids_2[i].load(stamp)
        def distanceToPoint_2(x, y=undefined, z=undefined, cap=undefined, *_):
            best = cap
            for i in range(len(solids_2)):
                d = pointToSolidGap(solids_2[i], x, y, z, best)
                if d < best:
                    best = d
                    if best == 0:
                        return 0
            return best
        return Obj(name=get(rawSurface, "name") if truthy(get(rawSurface, "name")) else label, prepare=prepare_2,
            distanceToPoint=distanceToPoint_2)

    # 3. Box3 or { min, max }
    if truthy(get(rawSurface, "min")) and truthy(get(rawSurface, "max")):
        mn = vec3Array(get(rawSurface, "min"))
        mx = vec3Array(get(rawSurface, "max"))
        if truthy(mn) and truthy(mx):
            box = Float64Array([mn[0], mn[1], mn[2], mx[0], mx[1], mx[2]])
            def prepare_3(*_):
                pass
            return Obj(name=label, prepare=prepare_3, distanceToPoint=lambda x, y=undefined, z=undefined,
                *_: math.sqrt(pointBoxDistSq(box, 0, x, y, z)))

    # 4. Point / sphere target { point: [x, y, z], radius? }
    pt = vec3Array((rawSurface if isinstance(rawSurface, list) and len(rawSurface) == 3 else None)
        if nil(get(rawSurface, "point")) else get(rawSurface, "point"))
    if truthy(pt):
        rad = get(rawSurface, "radius") if is_finite(get(rawSurface, "radius")) else 0
        def prepare_4(*_):
            pass
        return Obj(name=label, prepare=prepare_4, distanceToPoint=lambda x, y=undefined, z=undefined, *_: max_pair(0,
            math.hypot(x - pt[0], y - pt[1], z - pt[2]) - rad))

    # 5. Horizontal plane { y, minX?, maxX?, minZ?, maxZ?, twoSided? }
    if is_finite(get(rawSurface, "y")):
        sy = get(rawSurface, "y")
        minX = default(get(rawSurface, "minX"), -math.inf)
        maxX = default(get(rawSurface, "maxX"), math.inf)
        minZ = default(get(rawSurface, "minZ"), -math.inf)
        maxZ = default(get(rawSurface, "maxZ"), math.inf)
        twoSided = bool(get(rawSurface, "twoSided"))
        def prepare_5(*_):
            pass
        def distanceToPoint_3(x, y=undefined, z=undefined, *_):
            dx = minX - x if x < minX else x - maxX if x > maxX else 0
            dz = minZ - z if z < minZ else z - maxZ if z > maxZ else 0
            dy = abs(y - sy) if twoSided else max_pair(0, y - sy)
            return math.hypot(dx, dy, dz)
        return Obj(name=label, prepare=prepare_5, distanceToPoint=distanceToPoint_3)

    return None

def unwrapSurfaceEntry(entry):
    if not truthy(entry) or not is_object(entry):
        return Obj(raw=None, meta=Obj())
    if get(entry, "isObject3D") or isFigureObject(entry) or get(entry, "isBox3") or isinstance(entry, list):
        return Obj(raw=entry, meta=Obj())
    raw = (entry if truthy(get(entry, "min")) and truthy(get(entry, "max")) else entry if truthy(get(entry,
        "point")) else entry if is_finite(get(entry, "y")) else None) if nil(got := get(entry,
        "box") if nil(got_2 := get(entry, "mesh") if nil(got_3 := get(entry, "object") if nil(got_4 := get(entry,
        "target") if nil(get(entry, "surface")) else get(entry, "surface")) else got_4) else got_3) else got_2) else got
    return Obj(raw=raw, meta=entry)

def auditRestingHands(figureOrFigures, propsOrSurfaces=None, opts=undefined):
    """Audits resting or touching hands (`REST_HAND_FLOAT`) against target surfaces, props, faces, or partners.

    Detects hands expected to rest on or touch a surface (lap, armrest, table, bed, chin, hug back,
    shoulder pat) that float in empty air while stationary:
      - default resting (lap / armrest / table / bed / wall): > 8 mm
      - hug back (`hug_back` / `hug`): > 6 mm
      - shoulder pat (`shoulder_pat` / `pat`) or chin (`chin` / `jaw`): > 4 mm

    Samples the drawn hand mesh (palm + digits) only — never the forearm — so a resting forearm
    cannot mask a hovering hand.

    @param {object|object[]} figureOrFigures - Figure, array of figures, or `{ name: figure }` map
    @param {object|object[]|null} [propsOrSurfaces] - Surface(s), prop(s), partner figure(s), or target descriptor(s)
    @param {object} [opts] - Optional `{ targets, hands, kind, maxGap, limits, stationary, evalFrame, start, end, frames, fps }`
    """
    if opts is undefined:
        opts = Obj()
    fn = "auditRestingHands"
    lim = merge(REST_HAND_LIMITS, get(opts, "limits"))
    figList = normalizeFigures(figureOrFigures)
    figByName = Map([[f.name, f] for f in figList])
    solidCache = Map()

    def resolveFigure(ref):
        if not ref:
            return figList[0] if len(figList) == 1 else None
        if isFigureObject(ref):
            return ref
        if isinstance(ref, str):
            return default(figByName.get(ref), None)
        return None

    # Build list of check specs: { figure, hand, kind, limit, stationaryOverride, evaluators: [] }
    checks = []
    rawTargets = get(opts, "targets") if isinstance(get(opts, "targets"), list) else []

    def pushSpec(fig, hand, kind, limit, stationaryOverride, evals):
        valid = [v for v in evals if truthy(v)]
        if not fig or nil(hand) or not len(valid):
            return
        checks.append(Obj(figure=fig, hand=hand, kind=kind, limit=limit, stationaryOverride=stationaryOverride,
            evaluators=valid))

    for i in range(len(rawTargets)):
        t = rawTargets[i]
        fig = resolveFigure(t.figure)
        if not fig:
            continue
        raw = unwrapSurfaceEntry(t).raw
        kind = default(get(opts, "kind") if nil(t.kind) else t.kind, "rest")
        limit = lim.default if nil(got := at(lim, kind) if nil(got_2 := get(opts,
            "maxGap") if nil(t.maxGap) else t.maxGap) else got_2) else got
        hands = [normalizeHandIndex(t.hand)] if not nil(t.hand) else [normalizeHandIndex(v) for v in get(opts,
            "hands")] if isinstance(get(opts, "hands"), list) else [0, 1]
        surfaceObj = raw
        if not surfaceObj and (kind == "chin" or kind == "jaw" or kind == "lap"):
            surfaceObj = fig
        ev = buildSurfaceEvaluator(surfaceObj, kind, t.name if truthy(t.name) else kind, solidCache)
        for h in hands:
            pushSpec(fig, h, kind, limit, t.stationary, [ev])

    # Also parse propsOrSurfaces (may contain targeted descriptors or general shared surfaces)
    sharedSurfaces = []
    def fn_2(item):
        name, val = take(item, 2)
        return merge(Obj(name=name), val) if val and is_object(val) and not get(val,
            "isObject3D") and not isFigureObject(val) and not get(val, "isBox3") else Obj(name=name, surface=val)
    surfaceItems = [] if nil(propsOrSurfaces) else propsOrSurfaces if isinstance(propsOrSurfaces,
        list) else [propsOrSurfaces] if get(propsOrSurfaces,
        "isObject3D") or isFigureObject(propsOrSurfaces) or get(propsOrSurfaces, "isBox3") or get(propsOrSurfaces,
        "surface") or truthy(get(propsOrSurfaces, "target")) or get(propsOrSurfaces,
        "box") or truthy(get(propsOrSurfaces, "point")) or is_finite(get(propsOrSurfaces,
        "y")) else [fn_2(v) for v in js_entries(propsOrSurfaces)]

    for i in range(len(surfaceItems)):
        item = surfaceItems[i]
        src = unwrapSurfaceEntry(item)
        raw, meta = src.raw, src.meta
        if not raw:
            continue
        if not nil(meta.figure) or not nil(meta.hand):
            fig = resolveFigure(meta.figure)
            if not fig:
                continue
            kind = default(get(opts, "kind") if nil(meta.kind) else meta.kind, "rest")
            limit = lim.default if nil(got_3 := at(lim, kind) if nil(got_4 := get(opts,
                "maxGap") if nil(meta.maxGap) else meta.maxGap) else got_4) else got_3
            hands = [normalizeHandIndex(meta.hand)] if not nil(meta.hand) else [0, 1]
            ev = buildSurfaceEvaluator(raw, kind, meta.name if truthy(meta.name) else kind, solidCache)
            for h in hands:
                pushSpec(fig, h, kind, limit, meta.stationary, [ev])
        else:
            kind = default(get(opts, "kind") if nil(meta.kind) else meta.kind, "rest")
            ev = buildSurfaceEvaluator(raw, kind, (meta.name if truthy(meta.name) else raw.name) or f"surface.{i}",
                solidCache)
            if ev:
                sharedSurfaces.append(Obj(ev=ev, raw=raw, kind=kind, maxGap=default(meta.maxGap, None)))

    # If no explicit per-hand checks were declared (or shared surfaces were given), bind figures' hands
    if len(sharedSurfaces) or not len(checks) and truthy(get(opts, "kind")):
        wantedHands = [h for h in [normalizeHandIndex(v) for v in get(opts, "hands")]
            if not nil(h)] if isinstance(get(opts, "hands"), list) else [0, 1]
        for fig_2 in figList:
            for h in wantedHands:
                poseHand = get(get(fig_2.pose, "hands"), h)
                kind = default(get(at(sharedSurfaces, 0), "kind") if nil(got_5 := get(get(poseHand, "contact"),
                    "kind") if nil(got_6 := get(poseHand, "restKind") if nil(get(opts, "kind")) else get(opts,
                    "kind")) else got_6) else got_5, "rest")
                limit = lim.default if nil(got_7 := at(lim, kind) if nil(got_8 := get(at(sharedSurfaces, 0),
                    "maxGap") if nil(get(opts, "maxGap")) else get(opts, "maxGap")) else got_8) else got_7
                evals = [s.ev for s in [s for s in sharedSurfaces if s.raw != fig_2]]
                if not len(evals) and (kind == "chin" or kind == "jaw" or kind == "lap"):
                    evals = [buildSurfaceEvaluator(fig_2, kind, f"{text(fig_2.name)}.{text(kind)}", solidCache)]
                pushSpec(fig_2, h, kind, limit, get(opts, "stationary"), evals)

    fps = default(get(opts, "fps"), 60)
    evalFrame = get(opts, "evalFrame") if callable(get(opts, "evalFrame")) else None
    frameList = undefined
    if isinstance(get(opts, "frames"), list):
        frameList = slice_of(get(opts, "frames"))
    elif evalFrame and is_finite(get(opts, "end")) and get(opts, "end") > default(get(opts, "start"), 0):
        st = default(get(opts, "start"), 0)
        frameList = [st + i for i in irange(get(opts, "end") - st)]
    else:
        frameList = [0]

    if not len(checks) or not len(frameList):
        return withChecked(Obj(ok=True, violations=[], measured=[]), Obj(hands=0, targets=len(checks),
            frames=len(frameList)), Obj(name=fn))

    multiFrame = len(frameList) > 1 and not nil(evalFrame)
    prevWrist = Map()
    worstByCheck = Map()
    measured = []
    stamp = 0
    handsChecked = 0

    for fi in range(len(frameList)):
        frame = frameList[fi]
        if evalFrame:
            res = evalFrame(frame)
            if res is not undefined:
                poseFigures(figList, res)
        stamp += 1
        for k in range(len(figList)):
            figList[k].root.updateMatrixWorld(True)
        prepared = Set()
        for ci in range(len(checks)):
            ch = checks[ci]
            for ei in irange(length(ch.evaluators)):
                ev = ch.evaluators[ei]
                if not prepared.has(ev):
                    prepared.add(ev)
                    ev.prepare(stamp)

        for ci in range(len(checks)):
            ch = checks[ci]
            key = f"{text(ch.figure.name)}:{text(ch.hand)}:{ci}"
            wrist = handWristWorld(ch.figure, ch.hand)
            stationary = bool(ch.stationaryOverride) if ch.stationaryOverride is not undefined else not get(get(get(ch.figure.pose,
                "hands"), ch.hand), "moving")

            if multiFrame and ch.stationaryOverride is undefined and truthy(wrist):
                prev = prevWrist.get(key)
                if prev:
                    dt = max_pair(1e-6, div(abs(frame - prev.frame), fps))
                    speed = math.hypot(wrist[0] - prev.pos[0], wrist[1] - prev.pos[1], wrist[2] - prev.pos[2]) / dt
                    if speed > lim.stationarySpeed:
                        stationary = False
                prevWrist.set(key, Obj(frame=frame, pos=wrist))
            if not stationary:
                continue

            pts = sampleHandPoints(ch.figure, ch.hand)
            if not len(pts):
                continue
            handsChecked += 1

            bestGap = math.inf
            bestTarget = ch.evaluators[0].name
            for ei in irange(length(ch.evaluators)):
                ev = ch.evaluators[ei]
                evBest = bestGap
                for pi in range(len(pts)):
                    p = pts[pi]
                    d = ev.distanceToPoint(p[0], p[1], p[2], evBest)
                    if d < evBest:
                        evBest = d
                        if evBest == 0:
                            break
                if evBest < bestGap:
                    bestGap = evBest
                    bestTarget = ev.name
                    if bestGap == 0:
                        break

            if fi == 0 or not multiFrame:
                measured.append(Obj(id=ch.figure.name, side="left" if ch.hand else "right", hand=ch.hand, kind=ch.kind,
                    target=bestTarget, frame=frame, gap=round(bestGap, 5), limit=round(ch.limit, 5)))

            if bestGap > ch.limit:
                prevW = worstByCheck.get(key)
                if not prevW or bestGap > prevW.measured:
                    side = "left" if ch.hand else "right"
                    worstByCheck.set(key, Obj(code="REST_HAND_FLOAT", id=ch.figure.name, side=side, hand=ch.hand,
                        kind=ch.kind, target=bestTarget, frame=frame, measured=round(bestGap, 5),
                        required=round(ch.limit, 5), unit="m",
                        message=f"{text(ch.figure.name)} {side} hand floats {fixed(bestGap * 1000, 1)} mm from {text(bestTarget)} ({text(ch.kind)}, limit {fixed(ch.limit * 1000, 1)} mm)",
                        suggestedFix=Obj(action="seatRestingHand", id=ch.figure.name, side=side, kind=ch.kind,
                        target=bestTarget, gap=round(bestGap, 5))))

    violations = [*worstByCheck.values()]
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, measured=measured), Obj(hands=handsChecked,
        targets=len(checks), frames=len(frameList)), Obj(name=fn))

# ── Held Prop Balance Audit (`HELD_UNBALANCED`) ──────────────────────────────
HELD_BALANCE_LIMITS = freeze_data(Obj(supportMargin=0.015, minPinchSpanRatio=0.35, thumbContactGap=0.004, minDigits=1,
    contactProximity=0.015))

def extractPropGeometry(propBoxOrMesh, opts=undefined):
    if opts is undefined:
        opts = Obj()
    if not propBoxOrMesh:
        return None
    solidCache = Map()
    corners = None
    com = vec3Array(opts.com)
    name = (opts.name if truthy(opts.name) else propBoxOrMesh.name) or "prop"
    evaluator = None

    if get(propBoxOrMesh, "isObject3D"):
        propBoxOrMesh.updateMatrixWorld(True)
        evaluator = buildSurfaceEvaluator(propBoxOrMesh, "prop", name, solidCache)
        if evaluator:
            evaluator.prepare(1)
        box = T.Box3().setFromObject(propBoxOrMesh)
        if box.isEmpty():
            return None
        # Collect oriented corners when a single mesh has a local bounding box, else world AABB corners.
        meshes = []
        def fn(o, *_):
            if get(o, "isMesh") and get(get(get(o.geometry, "attributes"), "position"), "count") and isShown(o):
                meshes.append(o)
        propBoxOrMesh.traverse(fn)
        if len(meshes) == 1:
            m = meshes[0]
            m.geometry.computeBoundingBox()
            lb = m.geometry.boundingBox
            e = m.matrixWorld.elements
            corners = []
            for c in range(8):
                lx = lb.max.x if u32(c) & 1 else lb.min.x
                ly = lb.max.y if u32(c) & 2 else lb.min.y
                lz = lb.max.z if u32(c) & 4 else lb.min.z
                corners.append([e[0] * lx + e[4] * ly + e[8] * lz + e[12], e[1] * lx + e[5] * ly + e[9] * lz + e[13],
                    e[2] * lx + e[6] * ly + e[10] * lz + e[14]])
            if not truthy(com):
                lCom = get(propBoxOrMesh.userData, "com") if nil(got := get(get(get(propBoxOrMesh.userData, "nx"),
                    "prop"), "com")) else got
                lc = vec3Array(lCom)
                if truthy(lc):
                    me = propBoxOrMesh.matrixWorld.elements
                    com = [me[0] * lc[0] + me[4] * lc[1] + me[8] * lc[2] + me[12],
                        me[1] * lc[0] + me[5] * lc[1] + me[9] * lc[2] + me[13], me[2] * lc[0] + me[6] * lc[1] + me[10]
                        * lc[2] + me[14]]
                else:
                    com = [0, 0, 0]
                    for i in range(8):
                        com[0] += corners[i][0] / 8
                        com[1] += corners[i][1] / 8
                        com[2] += corners[i][2] / 8
        else:
            corners = []
            for c in range(8):
                corners.append([box.max.x if u32(c) & 1 else box.min.x, box.max.y if u32(c) & 2 else box.min.y,
                    box.max.z if u32(c) & 4 else box.min.z])
            if not truthy(com):
                com = [(box.min.x + box.max.x) * 0.5, (box.min.y + box.max.y) * 0.5, (box.min.z + box.max.z) * 0.5]
        return Obj(name=name, corners=corners, com=com, distanceToPoint=lambda x, y=undefined, z=undefined,
            *_: evaluator.distanceToPoint(x, y, z, math.inf) if evaluator else 0)

    if truthy(propBoxOrMesh.min) and truthy(propBoxOrMesh.max):
        mn = vec3Array(propBoxOrMesh.min)
        mx = vec3Array(propBoxOrMesh.max)
        if not truthy(mn) or not truthy(mx):
            return None
        corners = []
        for c in range(8):
            corners.append([mx[0] if u32(c) & 1 else mn[0], mx[1] if u32(c) & 2 else mn[1],
                mx[2] if u32(c) & 4 else mn[2]])
        if not truthy(com):
            com = [(mn[0] + mx[0]) * 0.5, (mn[1] + mx[1]) * 0.5, (mn[2] + mx[2]) * 0.5]
        box_2 = Float64Array([mn[0], mn[1], mn[2], mx[0], mx[1], mx[2]])
        return Obj(name=name, corners=corners, com=com, distanceToPoint=lambda x, y=undefined, z=undefined,
            *_: math.sqrt(pointBoxDistSq(box_2, 0, x, y, z)))

    if truthy(propBoxOrMesh.center) and (truthy(propBoxOrMesh.size) or propBoxOrMesh.halfExtents):
        ctr = vec3Array(propBoxOrMesh.center)
        sz = vec3Array(propBoxOrMesh.size)
        he = ([sz[0] * 0.5, sz[1] * 0.5, sz[2] * 0.5] if truthy(sz)
            else None) if nil(got_2 := vec3Array(propBoxOrMesh.halfExtents)) else got_2
        if not truthy(ctr) or not truthy(he):
            return None
        ax = default(propBoxOrMesh.axes, [[1, 0, 0], [0, 1, 0], [0, 0, 1]])
        corners = []
        for c in range(8):
            sx = he[0] if u32(c) & 1 else -he[0]
            sy = he[1] if u32(c) & 2 else -he[1]
            sz2 = he[2] if u32(c) & 4 else -he[2]
            corners.append([ctr[0] + sx * ax[0][0] + sy * ax[1][0] + sz2 * ax[2][0],
                ctr[1] + sx * ax[0][1] + sy * ax[1][1] + sz2 * ax[2][1], ctr[2] + sx * ax[0][2] + sy * ax[1][2] + sz2
                * ax[2][2]])
        if not truthy(com):
            com = slice_of(ctr)
        def distanceToPoint(x, y=undefined, z=undefined, *_):
            dx = x - ctr[0]
            dy = y - ctr[1]
            dz = z - ctr[2]
            px = dx * ax[0][0] + dy * ax[0][1] + dz * ax[0][2]
            py = dx * ax[1][0] + dy * ax[1][1] + dz * ax[1][2]
            pz = dx * ax[2][0] + dy * ax[2][1] + dz * ax[2][2]
            qx = max_pair(0, abs(px) - he[0])
            qy = max_pair(0, abs(py) - he[1])
            qz = max_pair(0, abs(pz) - he[2])
            return math.hypot(qx, qy, qz)
        return Obj(name=name, corners=corners, com=com, distanceToPoint=distanceToPoint)

    return None

def normalizePointList(raw):
    if not truthy(raw):
        return []
    single = vec3Array(raw)
    if single:
        return [single]
    if isinstance(raw, list):
        out = []
        for i in range(len(raw)):
            p = vec3Array(raw[i])
            if p:
                out.append(p)
        return out
    return []

def buildHorizontalBasis(upRaw):
    u = default(vec3Array(upRaw), [0, 1, 0])
    ul = got if truthy(got := math.hypot(u[0], u[1], u[2])) else 1
    ux = u[0] / ul
    uy = u[1] / ul
    uz = u[2] / ul
    rx = 1 if abs(ux) < 0.9 else 0
    ry = 0 if abs(ux) < 0.9 else 1
    rz = 0
    e1x = ry * uz - rz * uy
    e1y = rz * ux - rx * uz
    e1z = rx * uy - ry * ux
    l1 = got_2 if truthy(got_2 := math.hypot(e1x, e1y, e1z)) else 1
    e1x /= l1
    e1y /= l1
    e1z /= l1
    e2x = uy * e1z - uz * e1y
    e2y = uz * e1x - ux * e1z
    e2z = ux * e1y - uy * e1x
    return Obj(up=[ux, uy, uz], e1=[e1x, e1y, e1z], e2=[e2x, e2y, e2z], proj2D=lambda p,
        *_: [p[0] * e1x + p[1] * e1y + p[2] * e1z, p[0] * e2x + p[1] * e2y + p[2] * e2z], dotUp=lambda p,
        *_: p[0] * ux + p[1] * uy + p[2] * uz)

def extractGripContacts(handPointsOrGrip, prop, basis, lim, opts=undefined):
    if opts is undefined:
        opts = Obj()
    support = []
    opposing = []
    secondHandPoints = []
    digitsTouching = None
    thumbMissed = False
    id = opts.id if truthy(opts.id) else "hand"
    sampledInputs = 0

    if isinstance(handPointsOrGrip, list):
        pts = normalizePointList(handPointsOrGrip)
        support.extend(pts)
        sampledInputs = len(pts)
    elif isFigureObject(handPointsOrGrip) or isFigureObject(get(handPointsOrGrip, "figure")):
        fig = handPointsOrGrip if isFigureObject(handPointsOrGrip) else get(handPointsOrGrip, "figure")
        id = (get(handPointsOrGrip, "id") if truthy(get(handPointsOrGrip, "id")) else fig.name) or id
        fig.root.updateMatrixWorld(True)
        hands = []
        if isinstance(get(handPointsOrGrip, "hands"), list):
            for h in get(handPointsOrGrip, "hands"):
                idx = normalizeHandIndex(h)
                if not nil(idx):
                    hands.append(idx)
        elif isinstance(opts.hands, list):
            for h in opts.hands:
                idx = normalizeHandIndex(h)
                if not nil(idx):
                    hands.append(idx)
        else:
            idx = normalizeHandIndex(default(opts.hand if nil(got := get(handPointsOrGrip, "hand")) else got, 0))
            if not nil(idx):
                hands.append(idx)
        comUp = basis.dotUp(prop.com)
        for hi in range(len(hands)):
            hPts = sampleHandPoints(fig, hands[hi], 240)
            sampledInputs += len(hPts)
            touching = [p for p in hPts if prop.distanceToPoint(p[0], p[1], p[2]) <= lim.contactProximity]
            if hi == 0:
                for p in touching:
                    if basis.dotUp(p) >= comUp + 0.004:
                        opposing.append(p)
                    else:
                        support.append(p)
                # If all touching points sit above or level with CoM (e.g. pinching from top/sides), treat them as support too.
                if not len(support) and len(opposing):
                    support.extend(opposing)
            else:
                secondHandPoints.extend(touching)
        if get(handPointsOrGrip, "thumbMissed"):
            thumbMissed = True
        if is_finite(get(handPointsOrGrip, "digitsTouching")):
            digitsTouching = get(handPointsOrGrip, "digitsTouching")
    elif truthy(handPointsOrGrip) and is_object(handPointsOrGrip):
        id = get(handPointsOrGrip, "id") if truthy(get(handPointsOrGrip, "id")) else id
        support.extend([*normalizePointList(get(handPointsOrGrip, "supportPoints")),
            *normalizePointList(get(handPointsOrGrip, "points")), *normalizePointList(get(handPointsOrGrip, "palm")),
            *normalizePointList(get(handPointsOrGrip, "fingers"))])
        opposing.extend([*normalizePointList(get(handPointsOrGrip, "thumb")), *normalizePointList(get(handPointsOrGrip,
            "opposingPoints"))])
        if get(handPointsOrGrip, "secondHand"):
            sh = get(handPointsOrGrip, "secondHand")
            secondHandPoints = normalizePointList(sh) if isinstance(sh, list) else [*normalizePointList(get(sh,
                "supportPoints")), *normalizePointList(get(sh, "points")), *normalizePointList(get(sh, "palm")),
                *normalizePointList(get(sh, "fingers")), *normalizePointList(get(sh, "thumb"))]
        if get(handPointsOrGrip, "thumbMissed"):
            thumbMissed = True
        if is_finite(get(handPointsOrGrip, "digitsTouching")):
            digitsTouching = get(handPointsOrGrip, "digitsTouching")
        sampledInputs = len(support) + len(opposing) + len(secondHandPoints)

    return Obj(id=id, support=support, opposing=opposing, secondHandPoints=secondHandPoints,
        digitsTouching=digitsTouching, thumbMissed=thumbMissed, sampledInputs=sampledInputs)

def auditHeldBalance(handPointsOrGrip, propBoxOrMesh, opts=undefined):
    """Audits whether a held prop is mechanically balanced by the holding hand(s) (`HELD_UNBALANCED`).

    Passes when the prop's center of mass projects onto the horizontal support polygon of the
    holding hand(s) (within `supportMargin`, default 15 mm), OR when an engaged opposing thumb or
    second-hand pinch provides counter-torque spanning at least `minPinchSpanRatio` (default 35%)
    of the prop's balance span along the cantilever axis.

    @param {Array|object} handPointsOrGrip - Support points, grip descriptor `{ supportPoints/fingers/palm, thumb, secondHand, digitsTouching, thumbMissed }`, or NEngine figure
    @param {object} propBoxOrMesh - Held `THREE.Object3D`/`Mesh`, `THREE.Box3`, `{ min, max }`, or `{ center, size/halfExtents, axes? }`
    @param {object} [opts] - Optional `{ com, up, supportMargin, minPinchSpanRatio, thumbContactGap, minDigits, contactProximity, limits, id, name }`
    """
    if opts is undefined:
        opts = Obj()
    fn = "auditHeldBalance"
    lim = merge(HELD_BALANCE_LIMITS, opts.limits)
    if not nil(opts.supportMargin):
        lim.supportMargin = opts.supportMargin
    if not nil(opts.minPinchSpanRatio):
        lim.minPinchSpanRatio = opts.minPinchSpanRatio
    if not nil(opts.thumbContactGap):
        lim.thumbContactGap = opts.thumbContactGap
    if not nil(opts.minDigits):
        lim.minDigits = opts.minDigits
    if not nil(opts.contactProximity):
        lim.contactProximity = opts.contactProximity

    prop = extractPropGeometry(propBoxOrMesh, opts)
    if not prop:
        return withChecked(Obj(ok=True, violations=[], metrics=None), Obj(props=0, contacts=0), Obj(name=fn))

    basis = buildHorizontalBasis(opts.up)
    grip = extractGripContacts(handPointsOrGrip, prop, basis, lim, opts)
    combinedSupport = [*grip.support, *grip.secondHandPoints]
    com2D = basis.proj2D(prop.com)

    # Filter engaged opposing points (within thumbContactGap of prop surface).
    engagedOpposing = [p for p in grip.opposing if prop.distanceToPoint(p[0], p[1], p[2]) <= lim.thumbContactGap]
    support2D = map_with(combinedSupport, basis.proj2D)
    supportHull = convexHull2D(support2D) if len(support2D) >= 3 else support2D
    comOutside = distPointPolygon(com2D, supportHull) if len(supportHull) else math.inf

    # Cantilever direction from support centroid toward projected CoM (or longest horizontal prop axis).
    dirX = 1
    dirY = 0
    if len(support2D):
        sc = polygonCentroid(supportHull) if len(supportHull) >= 3 else fold(support2D, lambda acc,
            p: [acc[0] + div(p[0], len(support2D)), acc[1] + div(p[1], len(support2D))], [0, 0])
        dx = com2D[0] - sc[0]
        dy = com2D[1] - sc[1]
        dl = math.hypot(dx, dy)
        if dl > 1e-6:
            dirX = dx / dl
            dirY = dy / dl
        else:
            # CoM directly over centroid: pick longest horizontal axis of prop corners.
            maxD2 = 0
            c2 = map_with(prop.corners, basis.proj2D)
            for i in range(len(c2)):
                for j in range(i + 1, len(c2)):
                    d2 = (c2[j][0] - c2[i][0]) ** 2 + (c2[j][1] - c2[i][1]) ** 2
                    if d2 > maxD2:
                        maxD2 = d2
                        l = got if truthy(got := math.sqrt(d2)) else 1
                        dirX = (c2[j][0] - c2[i][0]) / l
                        dirY = (c2[j][1] - c2[i][1]) / l

    minProp = math.inf
    maxProp = -math.inf
    for i in range(length(prop.corners)):
        p2 = basis.proj2D(prop.corners[i])
        proj = p2[0] * dirX + p2[1] * dirY
        if proj < minProp:
            minProp = proj
        if proj > maxProp:
            maxProp = proj
    propSpan = max_pair(0, maxProp - minProp)

    allEngaged = [*combinedSupport, *engagedOpposing]
    minGrip = math.inf
    maxGrip = -math.inf
    for i in range(len(allEngaged)):
        p2 = basis.proj2D(allEngaged[i])
        proj = p2[0] * dirX + p2[1] * dirY
        if proj < minGrip:
            minGrip = proj
        if proj > maxGrip:
            maxGrip = proj
    gripSpan = max_pair(0, maxGrip - minGrip) if len(allEngaged) >= 2 else 0
    spanRatio = gripSpan / propSpan if propSpan > 1e-6 else 1

    # Check whether opposing contacts truly counter-torque the support contacts.
    opposesSupport = False
    if length(grip.secondHandPoints) > 0 and length(grip.support) > 0:
        opposesSupport = True
    elif len(engagedOpposing) > 0 and len(combinedSupport) > 0:
        meanSupUp = 0
        for i in range(len(combinedSupport)):
            meanSupUp += basis.dotUp(combinedSupport[i]) / len(combinedSupport)
        for i in range(len(engagedOpposing)):
            if abs(basis.dotUp(engagedOpposing[i]) - meanSupUp) >= 0.005:
                opposesSupport = True
                break
    hasOpposingPinch = not grip.thumbMissed and opposesSupport and (len(engagedOpposing) > 0
        or length(grip.secondHandPoints) > 0)
    digitsFailed = not nil(grip.digitsTouching) and grip.digitsTouching < lim.minDigits

    balanced = len(combinedSupport) > 0 and not grip.thumbMissed and not digitsFailed and (comOutside <= lim.supportMargin
        or hasOpposingPinch and spanRatio >= lim.minPinchSpanRatio)

    violations = []
    if not balanced:
        reasons = []
        if not len(combinedSupport):
            reasons.append("no support points touching prop")
        if grip.thumbMissed:
            reasons.append("opposing thumb missed target")
        if digitsFailed:
            reasons.append(f"only {text(grip.digitsTouching)} digit(s) touching (minimum {text(lim.minDigits)})")
        if comOutside > lim.supportMargin:
            reasons.append(f"CoM overhangs support polygon by {fixed(comOutside * 1000, 1)} mm (limit {fixed(lim.supportMargin * 1000, 1)} mm)")
        if not hasOpposingPinch:
            reasons.append("no engaged opposing thumb/second-hand counter-torque")
        elif spanRatio < lim.minPinchSpanRatio:
            reasons.append(f"grip spans only {fixed(spanRatio * 100, 1)}% of prop balance span (need >= {fixed(lim.minPinchSpanRatio * 100, 0)}%)")
        violations.append(Obj(code="HELD_UNBALANCED", id=grip.id, prop=prop.name, comOutside=round(comOutside,
            5) if is_finite(comOutside) else None, spanRatio=round(spanRatio, 4), propSpan=round(propSpan, 5),
            gripSpan=round(gripSpan, 5), hasOpposingPinch=hasOpposingPinch, measured=round(comOutside,
            5) if is_finite(comOutside) else math.inf, required=round(lim.supportMargin, 5), unit="m",
            message=f"{text(grip.id)} holding {text(prop.name)} is unbalanced: {join(reasons, "; ")}",
            suggestedFix=Obj(action="rebalanceHold", id=grip.id, prop=prop.name, moveSupportTowardCom=round(comOutside,
            5) if is_finite(comOutside) else None)))

    metrics = Obj(comOutside=round(comOutside, 5) if is_finite(comOutside) else math.inf, spanRatio=round(spanRatio, 4),
        propSpan=round(propSpan, 5), gripSpan=round(gripSpan, 5), hasOpposingPinch=hasOpposingPinch,
        supportCount=len(combinedSupport), opposingCount=length(grip.opposing),
        engagedOpposingCount=len(engagedOpposing))

    return withChecked(Obj(ok=len(violations) == 0, violations=violations, metrics=metrics), Obj(props=1,
        contacts=grip.sampledInputs), Obj(name=fn))



# Written by hand: most sample points in the box of the other solid lie outside it; numpy sorts them out together,
# the translated function measures the rest.
import numpy as np

from .solid_depth import surelyOutside


def reachSolid(a, b, awayBuf, awayCount, awayMargin, seatFronts, baseLim, frontLim, figScale, best, flip, counter,
        fine):
    if not boxesMeet(a.box, b.box):
        return
    if a.beard and b.cloth and b.neckCap:
        return reachSolid_js(a, b, awayBuf, awayCount, awayMargin, seatFronts, baseLim, frontLim, figScale, best, flip,
            counter, fine)
    pts = a.pointsFine(0.006 * (a.parentWs or 1)).pts if fine else a.points()
    Q, box = np.frombuffer(pts).reshape(-1, 3), np.frombuffer(b.box)
    Q = Q[((Q > box[:3]) & (Q < box[3:])).all(1)]
    if awayCount and len(Q):
        x, y, z, r2 = np.array(awayBuf[: 4 * int(awayCount)]).reshape(-1, 4).T
        d2 = [Q[:, k, None] - v for k, v in enumerate((x, y, z))]
        d2 = d2[0] * d2[0] + d2[1] * d2[1] + d2[2] * d2[2]
        within = d2 < r2
        out = within.any(1)
        first = within.argmax(1)[out]
        inner = np.sqrt(r2)[first] - awayMargin
        if ((inner <= 0) | (d2[out, first] >= inner * inner)).any():
            best.nearAway = True
        Q = Q[~out]
    counter.queries += len(Q)
    if len(Q):
        Q = Q[~surelyOutside(b, Q)]
    if len(Q):
        rest = Obj(box=a.box, points=lambda: Q.ravel().tolist(), sampleCount=len(Q))
        reachSolid_js(rest, b, awayBuf, 0, awayMargin, seatFronts, baseLim, frontLim, figScale, best, flip,
            Obj(queries=0), False)
