# SPDX-License-Identifier: MIT
# Translated from src/validation/hair_audit.js. Do not edit.
"""NEngine Hair Auditor (Pure CPU)

Checks a head dressed by `dressHair()` against what is close to it, frame by frame:

  head     every part of the hair is rooted, and loose lengths stay out of skull and neck
  face     no strand hangs over the face; at a distance one reads as a scratch
  hat      hair stays under a hat instead of coming through it
  collar   hair, beard and scarf do not pass through the clothes
  hands    no hand is inside the head or the hat, and fingers sink into the hair only as far as it gives way

Every check reports how many points it measured, and one that measured nothing fails: a check that never looked is
no proof. `auditVertexColors()` finds materials that would flash single black or white pixels at narrow triangles.
"""
import math
from ..js import (Error, Float64Array, Int32Array, Map, Obj, RangeError, Regex, Set, at as js_at, call, concat, default,
    div, entries, fields, filter_with, fixed, flat, freeze_data, get, i32, index_of, irange, iround, is_integer, join,
    length, match, max_, max_pair, merge, min_, min_pair, nil, pop, push, put, set_item, slice_of, sort, splice, split,
    text, truthy, undefined, whole)
from ..core import three as T
from ..core.steady_material import hasSteadyVertexColors
from ..characters.clothing import assertClothesDraped
from ..characters.head_surface import createHeadSurface
from .geometry import buildTriBVH, rayTriangle, triTriIntersect

HAIR_VIOLATION_CODES = freeze_data(["NOTHING_TESTED", "LOOSE_PART", "IN_HEAD", "IN_NECK", "OVER_FACE", "THROUGH_HAT",
    "THROUGH_CLOTHES", "HAND_IN_HEAD", "HAND_IN_HAT", "HAND_IN_HAIR", "NO_CONTACT", "UNGUARDED_COLORS"])

# Deepest overlap in metres that still counts as contact.
HAIR_LIMITS = freeze_data(Obj(root=0.003,  # gap between a part and the hair or skin it grows from
head=0.003, face=0.002, hat=0.003, collar=0.004, hand=0.003, press=0.012,  # hair gives way under fingers
contact=0.004,  # a hand that is said to touch the head may be no further away
))

# The part of the face that stays free: degrees to each side, and metres over the middle of the head.
FACE_AREA = freeze_data(Obj(phi=42, top=0.030, bottom=-0.120))

HEAD = freeze_data([0.1, 0.136, 0.11])
NECK = freeze_data(Obj(radius=0.056, z=-0.004, bottom=-0.14, top=0.06))  # in the cervical frame
CLOTHES = Regex("\\.(garment|lapelCloth|apronStrap|collar\\w*|torsoUpper|lapel|coatFront\\w*)$")
HAND = Regex("\\.[RL]\\.(skin|mitt|thumbMesh)$")
HAT = Regex("\\.(cap|crown)$")
REACH = 0.26

def suffixOf(mesh):
    return slice_of(mesh.name, index_of(mesh.name, ".hair") + 5)

def isShown(o, *_):
    p = o
    while p:
        if not p.visible:
            return False
        p = p.parent
    return True

def trianglesOf(mesh, matrix=undefined, outer=False):
    """Triangles as flat numbers in the frame of `matrix`; `outer` leaves out the inner wall of one-piece clothes."""
    p = mesh.geometry.attributes.position
    index = get(mesh.geometry.index, "array")
    n = len(index) if truthy(index) else p.count
    half = whole(p.count / 2) if outer and mesh.userData.nxGarment else math.inf
    out = []
    v = T.Vector3()
    for t in irange(0, n, 3):
        ids = [index[t], index[t + 1], index[t + 2]] if truthy(index) else [t, t + 1, t + 2]
        if ids[0] >= half or ids[1] >= half or ids[2] >= half:
            continue
        for i in ids:
            v.fromBufferAttribute(p, i).applyMatrix4(matrix)
            out.extend([v.x, v.y, v.z])
    return Float64Array(out)

_tri = T.Triangle()
_close = T.Vector3()
_normal = T.Vector3()
_q = T.Vector3()

def signedDistance(point, tris, far):
    """Signed distance from a point to the nearest of the triangles within `far`; negative behind it."""
    best = far * far
    sign = 1
    for i in range(0, len(tris), 9):
        away = False
        k = 0
        while k < 3 and not away:
            c = point.getComponent(k)
            away = tris[i + k] > c + far and tris[i + 3 + k] > c + far and tris[i + 6 + k] > c + far or tris[i
                + k] < c - far and tris[i + 3 + k] < c - far and tris[i + 6 + k] < c - far
            k += 1
        if away:
            continue
        _tri.a.fromArray(tris, i)
        _tri.b.fromArray(tris, i + 3)
        _tri.c.fromArray(tris, i + 6)
        _tri.closestPointToPoint(point, _close)
        d = _close.distanceToSquared(point)
        if d >= best:
            continue
        best = d
        sign = -1 if _q.subVectors(point, _close).dot(_tri.getNormal(_normal)) < 0 else 1
    return sign * math.sqrt(best)

_stack = Int32Array(128)

def wayOut(bvh, o, d, far=0.06):
    """Way out of a closed volume, or of several that overlap, from a point along a direction: the distance to the last wall
    within `far`, 0 when the point is outside. Walls left count against walls entered.
    """
    walls = 0
    last = 0
    top = 0
    _stack[(top := top + 1) - 1] = 0
    while top > 0:
        at = _stack[(top := top - 1)] * 8
        near = 0
        end = far
        for k in range(3):
            c = o.getComponent(k)
            inv = 1 / (d.getComponent(k) or 1e-18)
            a = (bvh.nodesF32[at + k] - 1e-6 - c) * inv
            b = (bvh.nodesF32[at + 3 + k] + 1e-6 - c) * inv
            near = max_pair(near, min_pair(a, b))
            end = min_pair(end, max_pair(a, b))
        if end < near:
            continue
        first = js_at(bvh.nodesI32, at + 6)
        second = js_at(bvh.nodesI32, at + 7)
        if first >= 0:
            _stack[(top := top + 1) - 1] = second
            _stack[(top := top + 1) - 1] = first
            continue
        for k in irange(second):
            i = (~i32(first) + k) * 9
            t = rayTriangle(o.x, o.y, o.z, d.x, d.y, d.z, bvh.tris, i)
            if t <= 0 or t >= far:
                continue
            _tri.a.fromArray(bvh.tris, i)
            _tri.b.fromArray(bvh.tris, i + 3)
            _tri.c.fromArray(bvh.tris, i + 6)
            walls += 1 if _tri.getNormal(_normal).dot(d) > 0 else -1
            last = max_pair(last, t)
    return last if walls > 0 else 0

def partsOf(mesh):
    """The separate parts of a mesh as lists of its corners."""
    n = mesh.geometry.attributes.position.count
    index = mesh.geometry.index.array
    root = Int32Array([i for i in irange(n)])
    def find(i=undefined, *_):
        while js_at(root, i) != i:
            i = set_item(root, i, js_at(root, root[i]))
        return i
    for t in range(0, len(index), 3):
        root[find(index[t])] = find(index[t + 1])
        root[find(index[t + 1])] = find(index[t + 2])
    parts = Map()
    for i in irange(n):
        r = find(i)
        if not parts.has(r):
            parts.set(r, [])
        parts.get(r).append(i)
    return [p for p in [*parts.values()] if length(p) > 3]

def depthInSkull(v):
    return (1 - math.hypot(div(v.x, HEAD[0]), div(v.y, HEAD[1]), div(v.z, HEAD[2]))) * HEAD[0]

def auditHair(figure=undefined, opts=undefined):
    """Audits a dressed head over one or more frames.

    @param {object} figure - Dressed by `dressHair()`
    @param {object} [options]
    @param {number} [options.frames] - Number of frames, 1 for the present pose
    @param {Function} [options.evaluate] - `evaluate(i)` poses the figure and everybody near it for frame `i`
    @param {object[]} [options.others] - Other figures whose hands may come near
    @param {number} [options.touch] - Hand, 0 right or 1 left, that must lie on the head in at least one frame
    @param {object|null} [options.face] - Area to keep free, or null for a cut that is meant to hang over the face
    @param {object} [options.limits] - Overrides of `HAIR_LIMITS`
    @returns {{ ok: boolean, frames: number, checks: object, faults: object[] }} Each check holds `tested`, the number of points
      measured, and `worst` in metres; each fault its `code`, `check`, `part`, `depth`, first `frame` and place `at` in the head frame.
    """
    frames, evaluate, others, touch, face, limits = fields(opts, frames=1, evaluate=None, others=[], touch=None,
        face=FACE_AREA, limits=Obj())
    assertClothesDraped([figure, *others], "auditHair")
    hair = figure.hair
    if not hair:
        raise Error(f"auditHair: {text(figure.name)} has no hair from dressHair()")
    if not (is_integer(frames) and frames >= 1):
        raise RangeError("auditHair: frames must be a whole number above 0")
    L = merge(HAIR_LIMITS, limits)
    checks = Obj()
    for name in ["head", "face", "hat", "collar", "hands"]:
        checks[name] = Obj(tested=0, worst=0, faults=0)
    found = Map()
    def note(check, code=undefined, part=undefined, depth=undefined, limit=undefined, frame=undefined, at=undefined):
        checks[check].worst = max_pair(checks[check].worst, depth)
        if depth <= limit:
            return
        key = f"{text(code)}|{text(part)}"
        f = found.get(key)
        if not f:
            checks[check].faults += 1
        if not f or depth > f.depth:
            found.set(key, Obj(check=check, code=code, part=part, depth=depth, limit=limit, frame=frame,
                at=at.toArray() if at else None))

    def fn(mesh):
        suffix = suffixOf(mesh)
        return Obj(mesh=mesh, suffix=suffix, loose=suffix == ".length", cloth=suffix == ".scarf",
            wound=suffix == ".wrap" or suffix == ".end", bvh=None, matrix=T.Matrix4(), back=T.Matrix4())
    parts = [fn(v) for v in hair.meshes]
    s = figure.scale
    inv = T.Matrix4()
    m = T.Matrix4()
    v = T.Vector3()
    w = T.Vector3()
    d = T.Vector3()
    def place(*_):
        assertClothesDraped([figure, *others], "auditHair")
        figure.root.updateMatrixWorld(True)
        for o in others:
            o.root.updateMatrixWorld(True)
        inv.copy(figure.head.matrixWorld).invert()
        for p in parts:
            p.matrix.multiplyMatrices(inv, p.mesh.matrixWorld)
            p.back.copy(p.matrix).invert()
    call(evaluate, 0)
    place()

    # Rooted parts: from the skin outwards, each part must touch skin or a part that is rooted already
    waiting = []
    rooted = []
    for p in parts:
        if p.wound:
            continue
        index = p.mesh.geometry.index.array
        for ids in partsOf(p.mesh):
            set_ = Set(ids)
            tris = []
            for t in range(0, len(index), 3):
                if set_.has(index[t]):
                    for k in range(3):
                        tris.extend(v.fromBufferAttribute(p.mesh.geometry.attributes.position,
                            index[t + k]).applyMatrix4(p.matrix).toArray())
            points = [T.Vector3().fromBufferAttribute(p.mesh.geometry.attributes.position,
                i).applyMatrix4(p.matrix) for i in ids]
            part = Obj(name=p.suffix or ".scalp", points=points, tris=Float64Array(tris))
            checks.head.tested += len(points)
            if any(depthInSkull(q) > -L.root for q in points):
                rooted.append(part)
            else:
                waiting.append(part)
    grown = rooted
    while len(grown) and len(waiting):
        next_ = []
        for i in range(len(waiting) - 1, -1, -1):
            # Signed distance: a point behind a wall is inside the part it grows from
            if not any(any(signedDistance(q, g.tris, 0.02) < L.root for q in waiting[i].points) for g in grown):
                continue
            next_.extend(splice(waiting, i, 1))
        grown = next_
        rooted = concat(rooted, next_)
    for part in waiting:
        gap = 0.02
        for g in rooted:
            for q in part.points:
                gap = min_pair(gap, signedDistance(q, g.tris, 0.02))
        note("head", "LOOSE_PART", part.name, gap * s, 0, 0, part.points[0])

    # The hat and the head ride together: once is enough
    hats = []
    def fn_2(o, *_):
        if get(o, "isMesh") and HAT.test(o.name) and isShown(o):
            hats.append(o)
    undefined if nil(figure.hat) else figure.hat.traverse(fn_2)
    for hat in hats:
        hat.geometry.computeBoundingBox()
        box = hat.geometry.boundingBox
        middle = box.getCenter(T.Vector3())
        half = box.getSize(T.Vector3()).multiplyScalar(0.5)
        walls = trianglesOf(hat, T.Matrix4())
        m.copy(hat.matrixWorld).invert()
        for p_2 in parts:
            if p_2.wound or p_2.loose:
                continue
            to = T.Matrix4().multiplyMatrices(m, p_2.mesh.matrixWorld)
            points = p_2.mesh.geometry.attributes.position
            for i_2 in irange(points.count):
                v.fromBufferAttribute(points, i_2).applyMatrix4(to)
                if math.hypot(div(v.x - middle.x, half.x), div(v.z - middle.z, half.z)) > 1.02:
                    continue
                checks.hat.tested += 1
                if v.y < middle.y:
                    continue  # below the widest line of the hat hair may leave it
                out = signedDistance(v, walls, 0.06)
                if out > 0:
                    note("hat", "THROUGH_HAT", p_2.suffix or ".scalp", out * s, L.hat, 0, w.fromBufferAttribute(points,
                        i_2).applyMatrix4(p_2.matrix))

    caps = [Obj(mesh=mesh, bvh=buildTriBVH(mesh.geometry), back=T.Matrix4()) for mesh in hats]
    clothes = []
    def fn_3(o, *_):
        if get(o, "isMesh") and CLOTHES.test(o.name):
            clothes.append(o)
    figure.root.traverse(fn_3)
    hands = []
    for owner in [figure, *others]:
        def fn_4(o, *_):
            if get(o, "isMesh") and HAND.test(o.name):
                hands.append(Obj(mesh=o,
                    name=f"{text("own" if owner == figure else owner.name)}{text(slice_of(match(o.name, Regex("\\.[RL]\\."))[0], 0, 2))}"))
        owner.root.traverse(fn_4)
    surface = None if touch is None else createHeadSurface(figure)
    nearest = math.inf

    def sunk(point, bvh, back, *_):
        """How deep a point of the head frame lies in a volume, straight out from the skull."""
        d.set(div(point.x, HEAD[0] ** 2), div(point.y, HEAD[1] ** 2), div(point.z,
            HEAD[2] ** 2)).normalize().transformDirection(back)
        return wayOut(bvh, w.copy(point).applyMatrix4(back), d)

    for frame in irange(frames):
        if frame > 0:
            call(evaluate, frame)
        place()
        toNeck = T.Matrix4().copy(figure.cervical.matrixWorld).invert().multiply(figure.head.matrixWorld)
        def fn_5(o):
            to = m.multiplyMatrices(inv, o.matrixWorld)
            return Obj(name=pop(split(o.name, ".")), outer=trianglesOf(o, to, True), all=trianglesOf(o, to))
        cloth = [fn_5(v) for v in filter_with(clothes, isShown)]

        for p_2 in parts:
            if not p_2.wound and (frame == 0 or p_2.mesh.userData.nxDynamicGeometry):
                p_2.bvh = buildTriBVH(p_2.mesh.geometry)
        for p_2 in parts:
            if p_2.wound:
                continue  # a shawl round the neck lies on the clothes
            points = p_2.mesh.geometry.attributes.position
            low = []
            for i_2 in irange(points.count):
                v.fromBufferAttribute(points, i_2).applyMatrix4(p_2.matrix)
                if p_2.loose:
                    checks.head.tested += 1
                    # Above the ears the lengths start under the top hair, on the skin itself
                    if v.y < -0.03:
                        note("head", "IN_HEAD", p_2.suffix, depthInSkull(v) * s, L.head, frame, v)
                    w.copy(v).applyMatrix4(toNeck)
                    if w.y > NECK.bottom and w.y < NECK.top:
                        note("head", "IN_NECK", p_2.suffix, (NECK.radius - math.hypot(w.x, w.z - NECK.z)) * s, L.head,
                            frame, v)
                if face and not truthy(p_2.cloth) and p_2.suffix != ".beard" and (frame == 0 or p_2.loose):
                    checks.face.tested += 1
                    phi = abs(math.atan2(v.x, v.z) * 180 / math.pi)
                    if phi < face.phi and v.y < face.top and v.y > face.bottom and depthInSkull(v) < 0:
                        note("face", "OVER_FACE", p_2.suffix or ".scalp", min_pair(face.top - v.y,
                            (face.phi - phi) * math.pi / 180 * 0.1) * s, L.face, frame, v)
                if v.y < 0:
                    low.append(v.clone())
            checks.collar.tested += len(low) if len(cloth) else 0
            for c in cloth:
                depth = crossingDepth(p_2, low, c, sunk)
                if depth.worst > 0:
                    note("collar", "THROUGH_CLOTHES", f"{text(p_2.suffix or ".scalp")} {text(c.name)}", depth.worst * s,
                        L.collar, frame, depth.at)

        for cap in caps:
            cap.back.copy(cap.mesh.matrixWorld).invert().multiply(figure.head.matrixWorld)
        for hand in hands:
            points = hand.mesh.geometry.attributes.position
            m.multiplyMatrices(inv, hand.mesh.matrixWorld)
            checks.hands.tested += points.count
            for i_2 in irange(points.count):
                v.fromBufferAttribute(points, i_2).applyMatrix4(m)
                if v.lengthSq() > REACH * REACH:
                    continue
                deep = depthInSkull(v)
                note("hands", "HAND_IN_HEAD", hand.name, deep * s, L.hand, frame, v)
                if deep > 0:
                    continue
                for cap in caps:
                    note("hands", "HAND_IN_HAT", hand.name, sunk(v, cap.bvh, cap.back) * s, L.hand, frame, v)
                for p_2 in parts:
                    if p_2.bvh:
                        note("hands", "HAND_IN_HAIR", f"{text(hand.name)} {text(p_2.suffix or ".scalp")}", sunk(v,
                            p_2.bvh, p_2.back) * s, L.press, frame, v)
        if surface:
            nearest = min_pair(nearest, surface.clearance(touch))

    if surface:
        checks.hands.nearest = nearest
        if nearest > L.contact:
            checks.hands.faults += 1
            found.set("NO_CONTACT", Obj(check="hands", code="NO_CONTACT", part="own.L" if touch else "own.R",
                depth=nearest, limit=L.contact, frame=0, at=None))
    if not len(hats):
        checks.hat.absent = True
    # A scarf lies round the face on purpose; without a strand of hair there is nothing to keep out of it
    if not face or not any(not truthy(p.cloth) and not p.wound and p.suffix != ".beard" for p in parts):
        checks.face.absent = True
    for name, c in entries(checks):
        if c.tested or c.absent or hair.model == "none":
            continue
        c.faults += 1
        found.set(f"NOTHING|{text(name)}", Obj(check=name, code="NOTHING_TESTED", part=None, depth=0, limit=0, frame=0,
            at=None))
    faults = sort([*found.values()], lambda a, b: b.depth - a.depth)
    return Obj(ok=len(faults) == 0, frames=frames, checks=checks, faults=faults)

_box = [0, 0, 0, 0, 0, 0]

def crossingDepth(part, low, cloth, sunk):
    """How far a hair mesh and a piece of cloth run into each other, once they cross at all: the smaller of the depth of the
    hair behind the outer face of the cloth and the depth of the cloth inside the hair.
    """
    none = Obj(worst=0, at=None)
    if not len(low):
        return none
    for k in range(3):
        put(_box, k, min_(*[q.getComponent(k) for q in low]))
        put(_box, k + 3, max_(*[q.getComponent(k) for q in low]))
    def near(tris, *_):
        out = []
        for i in range(0, len(tris), 9):
            away = False
            k = 0
            while k < 3 and not away:
                away = min_(tris[i + k], tris[i + 3 + k], tris[i + 6 + k]) > _box[k + 3] or max_(tris[i + k],
                    tris[i + 3 + k], tris[i + 6 + k]) < _box[k]
                k += 1
            if not away:
                for k in range(9):
                    out.append(tris[i + k])
        return Float64Array(out)
    walls = near(cloth.all)
    if not len(walls):
        return none
    hair = near(trianglesOf(part.mesh, part.matrix))
    crosses = False
    i = 0
    while i < len(hair) and not crosses:
        j = 0
        while j < len(walls) and not crosses:
            away = False
            k_2 = 0
            while k_2 < 3 and not away:
                away = min_(hair[i + k_2], hair[i + 3 + k_2], hair[i + 6 + k_2]) > max_(walls[j + k_2],
                    walls[j + 3 + k_2], walls[j + 6 + k_2]) or max_(hair[i + k_2], hair[i + 3 + k_2],
                    hair[i + 6 + k_2]) < min_(walls[j + k_2], walls[j + 3 + k_2], walls[j + 6 + k_2])
                k_2 += 1
            if not away:
                crosses = triTriIntersect(hair, i, walls, j)
            j += 9
        i += 9
    if not crosses:
        return none
    outer = near(cloth.outer)
    worst = 0.0005  # they cross, if only by an edge
    at = low[0]
    for q in low:
        depth = -signedDistance(q, outer, 0.05)
        if depth > worst and depth < 0.0499:
            worst, at = depth, q.clone()
    into = 0
    spot = None
    for i in range(0, len(walls), 3):
        _q.fromArray(walls, i)
        depth = sunk(_q.clone(), part.bvh, part.back)
        if depth > into:
            into, spot = depth, T.Vector3().fromArray(walls, i)
    return Obj(worst=into, at=spot) if into > 0 and into < worst else Obj(worst=worst, at=at)

LABELS = freeze_data(Obj(head="hair and head", face="free face", hat="hair and hat", collar="hair and clothes",
    hands="hands and head"))

def formatHairAudit(report):
    """The report as lines of text, each with the number of points measured."""
    def mm(x):
        return f"{fixed(x * 1000, 1)} mm"
    lines = [f"{LABELS[name].ljust(17)}{"not there" if c.absent else f"{text(c.tested).rjust(9)} points, deepest {mm(c.worst)}, {text(c.faults)} faults"}{"" if c.nearest is undefined else f", nearest {mm(c.nearest)}"}"
        for name, c in entries(report.checks)]
    for f in report.faults:
        push(lines,
            f"  {text(f.code)} {text(f.check if nil(f.part) else f.part)} {mm(f.depth)} at frame {text(f.frame)}{f", {join([iround(x * 1000) for x in f.at], " ")}" if truthy(f.at) else ""}")
    return join(lines, "\n")

def auditVertexColors(root=undefined, opts=undefined):
    """Finds lit materials with colour in their vertices that lack `steadyVertexColors()` although their mesh has narrow
    triangles, whose height is under `narrow` of their longest edge. `tested` counts the triangles looked at.
    """
    opts = default(opts, Obj())
    narrow = opts.narrow
    if narrow is undefined:
        narrow = 0.12
    assertClothesDraped(root, "auditVertexColors")
    tested = 0
    meshes = 0
    faults = []
    a, b, c = T.Vector3(), T.Vector3(), T.Vector3()
    def fn(o, *_):
        nonlocal meshes, tested
        if not get(o, "isMesh"):
            return
        for material in flat([o.material]):
            if not material.vertexColors or not truthy(material.lights) and not get(material, "isMeshStandardMaterial"):
                continue
            meshes += 1
            tris = trianglesOf(o, o.matrixWorld)
            count = 0
            for i in irange(0, length(tris), 9):
                tested += 1
                a.fromArray(tris, i)
                b.fromArray(tris, i + 3)
                c.fromArray(tris, i + 6)
                long = max_(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a))
                if long > 0 and div(T.Vector3().subVectors(b, a).cross(T.Vector3().subVectors(c, a)).length(),
                        long * long) < narrow:
                    count += 1
            if count and not hasSteadyVertexColors(material):
                faults.append(Obj(code="UNGUARDED_COLORS", mesh=o.name, material=material.name, narrow=count))
    root.traverse(fn)
    return Obj(ok=len(faults) == 0, meshes=meshes, tested=tested, faults=faults)

