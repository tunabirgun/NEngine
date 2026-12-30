# SPDX-License-Identifier: MIT
# Translated from src/validation/connection_audit.js. Do not edit.
"""NEngine Connection Auditor (Pure CPU)

A rope, chain, cord, wire, or cloth has to be held by something: its end meets a hook, ring,
knot, or plate, that fixing sits on its support, and whatever hangs meets the line. Measured on
the drawn triangles in any pose, so a line that lets go only while it swings is found too.

  auditLooseParts(object)   every separate piece of an object touches the rest of it
  auditConnections(root)    lines declared with `tagLine`: end to fixing, fixing to support, and
                            hung thing to line

Codes:
  - LOOSE_PART          a piece that touches nothing else of its object
  - LINE_END_LOOSE      a line whose end does not reach its fixing
  - FIXING_UNSUPPORTED  a hook, ring, or plate that touches no wall, ceiling, post, or beam
  - HUNG_LOOSE          a hung thing the line does not reach

Each returns `{ ok, violations, metrics }`; violations carry the gap in metres and a
`suggestedFix`. Both take `poses`, a list of functions that pose the scene (a swing, a gust, a
drawn curtain) before each measurement; without it the present pose is measured.
"""
import math
from ..js import (Float64Array, Int32Array, Map, Obj, RangeError, Regex, Set, at, call, default, div, fields, fold,
    freeze_data, get, includes, irange, iround, join, length, max_ as js_max_, max_pair, merge, min_ as js_min_,
    min_pair, nil, pairs as js_pairs, power, put, set_missing, sort, take, text, truthy, undefined)
from ..core import three as T
from ..characters.clothing import assertClothesDraped
from .proof import withChecked

CONNECTION_VIOLATION_CODES = freeze_data(["LOOSE_PART", "LINE_END_LOOSE", "FIXING_UNSUPPORTED", "HUNG_LOOSE"])

# Largest gap in metres that still counts as touching; faceting alone opens about a millimetre.
CONNECTION_TOLERANCE = 0.0015

FAR = 0.25  # gaps are measured up to here, to report how far something floats

def round(v, d=undefined, *_):
    if d is undefined:
        d = 5
    return div(iround(v * power(10, d)), power(10, d))

def tagLine(owner, opts):
    """Declares a line on `owner`, for `auditConnections`.

      id        name of the line
      line      mesh or group of the line itself
      ends      `[{ fixing, support? }]`: what each end is made fast to, as a mesh, a group, or a
                list of them. `support` is what carries the fixing; left out, any other solid of the
                audited scene will do, and `false` means the fixing is part of the object
      hung      optional mesh or group that hangs on the line
    """
    id, line, ends, hung = fields(opts, id=undefined, line=undefined, ends=[], hung=None)
    def isPart(v):
        return get(v, "isObject3D") or isinstance(v, list) and len(v) > 0 and all(get(o, "isObject3D") for o in v)
    if not get(owner, "isObject3D") or not isPart(line) or not isinstance(ends,
            list) or not len(ends) and not hung or not all(isPart(get(e, "fixing")) for e in ends):
        raise RangeError("tagLine: needs an owner, a line, and at least one end with a fixing or something hung")
    record = freeze_data(Obj(id=default(line.name if nil(id) else id, "line"), line=line,
        ends=freeze_data([freeze_data(merge(Obj(support=None), e)) for e in ends]), hung=hung))
    set_missing(owner.userData, "nxLines", lambda: []).append(record)
    return record

def collectLines(root):
    """Every line declared under `root`, with its owner."""
    out = []
    def fn(o, *_):
        for line in default(o.userData.nxLines, []):
            out.append(Obj(owner=o, line=line))
    root.traverse(fn)
    return out

# ── Triangles ────────────────────────────────────────────────────────────────
def shown(o, *_):
    q = o
    while q:
        if not q.visible:
            return False
        q = q.parent

    return True

def solid(o, *_):
    return get(o, "isMesh") and get(get(o.geometry, "attributes"),
        "position") and not o.userData.nxAtmospheric and not o.userData.nxOpen in ("water", "flame", "marks", "sheet",
        "bolt",) and not Regex("\\.skin$").test(o.name)

def pieceOf(tris, mesh):
    min_ = [math.inf, math.inf, math.inf]
    max_ = [-math.inf, -math.inf, -math.inf]
    for i in range(len(tris)):
        k = i % 3
        if tris[i] < min_[k]:
            put(min_, k, tris[i])
        if tris[i] > max_[k]:
            put(max_, k, tris[i])
    return Obj(tris=tris, min=min_, max=max_, mesh=mesh)

def piecesOf(parts, opts=undefined):
    """World-space pieces of the drawn meshes under `parts`, split where they share no vertex."""
    split, skip = fields(opts, split=True, skip=None)
    meshes = []
    for part in parts if isinstance(parts, list) else [parts]:
        part.updateWorldMatrix(True, True)
        def fn(o, *_):
            if solid(o) and shown(o) and not call(skip, o):
                meshes.append(o)
        part.traverse(fn)
    out = []
    p = T.Vector3()
    instance = T.Matrix4()
    for mesh in Set(meshes):
        position = mesh.geometry.attributes.position
        src = mesh.geometry
        index, drawRange = src.index, src.drawRange
        from_ = max_pair(0, drawRange.start)
        to = min_pair(index.count if index else position.count, from_ + drawRange.count)
        copies = mesh.count if get(mesh, "isInstancedMesh") else 1
        # Weld by position, so seams in normals or texture do not cut a piece apart.
        ids = Map()
        node = Int32Array(position.count)
        place = Float64Array(position.count * 3)
        for i in irange(position.count):
            p.fromBufferAttribute(position, i)
            key = f"{iround(p.x * 1e6)},{iround(p.y * 1e6)},{iround(p.z * 1e6)}"
            if not ids.has(key):
                ids.set(key, ids.size)
            node[i] = ids.get(key)
            p.toArray(place, i * 3)
        up = Int32Array([i for i in irange(ids.size)])
        def find(i=undefined, *_):
            while at(up, i) != i:
                up[i] = at(up, up[i])
                i = up[i]
            return i
        def corner(i, *_):
            return index.getX(i) if index else i
        if split:
            i = from_
            while i + 2 < to:
                a = find(node[corner(i)])
                up[find(node[corner(i + 1)])] = a
                up[find(node[corner(i + 2)])] = a
                i += 3
        groups = Map()
        i = from_
        while i + 2 < to:
            key = find(node[corner(i)]) if split else 0
            if not groups.has(key):
                groups.set(key, [])
            groups.get(key).extend([corner(i), corner(i + 1), corner(i + 2)])
            i += 3
        for c in irange(copies):
            matrix = mesh.matrixWorld
            if get(mesh, "isInstancedMesh"):
                mesh.getMatrixAt(c, instance)
                matrix = instance.premultiply(mesh.matrixWorld)
            for corners in groups.values():
                tris = Float64Array(len(corners) * 3)
                for i, v in js_pairs(corners):
                    p.fromArray(place, v * 3).applyMatrix4(matrix).toArray(tris, i * 3)
                out.append(pieceOf(tris, mesh))
    return out

A = [T.Vector3() for _ in [0, 1, 2]]
B = [T.Vector3() for _ in [0, 1, 2]]
_tri = T.Triangle()
_q = T.Vector3()
_u = T.Vector3()
_v = T.Vector3()
_w = T.Vector3()
_n = T.Vector3()

# Squared distance between segments p0-p1 and q0-q1 (Ericson, Real-Time Collision Detection, 5.1.9).
def segments(p0, p1, q0=undefined, q1=undefined):
    _u.subVectors(p1, p0)
    _v.subVectors(q1, q0)
    _w.subVectors(p0, q0)
    a = _u.dot(_u)
    e = _v.dot(_v)
    f = _v.dot(_w)
    c = _u.dot(_w)
    s = 0
    t = 0
    if a > 1e-18 and e > 1e-18:
        b = _u.dot(_v)
        d = a * e - b * b
        s = min_pair(1, max_pair(0, (b * f - c * e) / d)) if d > 1e-18 else 0
        t = (b * s + f) / e
        if t < 0:
            t = 0
            s = min_pair(1, max_pair(0, -c / a))
        elif t > 1:
            t = 1
            s = min_pair(1, max_pair(0, (b - c) / a))
    return _w.addScaledVector(_u, s).addScaledVector(_v, -t).lengthSq()

def pierces(p0, p1, t):
    _u.subVectors(t[1], t[0])
    _v.subVectors(t[2], t[0])
    _n.crossVectors(_u, _v)
    from_ = _w.subVectors(p0, t[0]).dot(_n)
    to = _w.subVectors(p1, t[0]).dot(_n)
    if from_ * to > 0 or from_ == to:
        return False
    _q.lerpVectors(p0, p1, div(from_, from_ - to))
    _tri.set(t[0], t[1], t[2])
    return _tri.containsPoint(_q)

def triangleGap():
    for i in range(3):
        if pierces(A[i], A[(i + 1) % 3], B) or pierces(B[i], B[(i + 1) % 3], A):
            return 0
    best = math.inf
    for i in range(3):
        for k in range(3):
            best = min_pair(best, segments(A[i], A[(i + 1) % 3], B[k], B[(k + 1) % 3]))
    _tri.set(B[0], B[1], B[2])
    for i in range(3):
        best = min_pair(best, _tri.closestPointToPoint(A[i], _q).distanceToSquared(A[i]))
    _tri.set(A[0], A[1], A[2])
    for i in range(3):
        best = min_pair(best, _tri.closestPointToPoint(B[i], _q).distanceToSquared(B[i]))
    return math.sqrt(best)

def apart(a, b=undefined, *_):
    d = 0
    for k in range(3):
        d = js_max_(d, a.min[k] - b.max[k], b.min[k] - a.max[k])
    return d

# Triangles of a piece that come within `reach` of a box, as [offset, min..., max...].
def near(piece, box=undefined, reach=undefined):
    out = []
    tris = piece.tris
    for i in range(0, len(tris), 9):
        hit = True
        b = [i]
        for k in range(3):
            lo = js_min_(tris[i + k], tris[i + 3 + k], tris[i + 6 + k])
            hi = js_max_(tris[i + k], tris[i + 3 + k], tris[i + 6 + k])
            if lo > box.max[k] + reach or hi < box.min[k] - reach:
                hit = False
                break
            put(b, 1 + k, lo)
            put(b, 4 + k, hi)
        if hit:
            out.append(b)
    return out

# Whether a point of `a` lies inside the closed piece `b`, by crossings of a slanted ray.
def inside(a, b=undefined):
    for k in range(3):
        if a.min[k] < b.min[k] or a.max[k] > b.max[k]:
            return False
    o = _u.fromArray(a.tris, 0).clone()
    d = T.Vector3(0.5377, 0.7071, 0.4594).normalize()
    ray = T.Ray(o, d)
    crossings = 0
    for i in irange(0, length(b.tris), 9):
        for c in range(3):
            B[c].fromArray(b.tris, i + c * 3)
        if ray.intersectTriangle(B[0], B[1], B[2], False, _q):
            crossings += 1
    return crossings % 2 == 1

def pieceGap(a, b, opts=undefined):
    """Distance in metres between two pieces: 0 when they cross or one holds the other, at most `far`."""
    enough, far = fields(opts, enough=0, far=FAR)
    if apart(a, b) > far:
        return far
    best = far
    list_ = near(a, b, best)
    other = near(b, a, best)
    # Nearest boxes first lets the bound drop quickly.
    for p in list_:
        for q in other:
            d = 0
            for k in range(3):
                d = js_max_(d, p[1 + k] - q[4 + k], q[1 + k] - p[4 + k])
            if d >= best:
                continue
            for c in range(3):
                A[c].fromArray(a.tris, p[0] + c * 3)
                B[c].fromArray(b.tris, q[0] + c * 3)
            best = min_pair(best, triangleGap())
            if best <= enough:
                return best
    return 0 if inside(a, b) or inside(b, a) else best

def closest(as_, bs, enough):
    """Smallest distance in metres between two lists of pieces, and the pieces it lies between."""
    pairs = []
    for a in as_:
        for b in bs:
            d = apart(a, b)
            if d < FAR:
                pairs.append([d, a, b])
    pairs.sort(key=lambda x: x[0])
    best = Obj(gap=FAR, a=None, b=None)
    for d, a, b, *_ in pairs:
        if d >= best.gap:
            break
        gap = pieceGap(a, b, Obj(enough=enough, far=best.gap))
        if gap < best.gap:
            best = Obj(gap=gap, a=a, b=b)
        if best.gap <= enough:
            break
    return best

def inPoses(poses, measure):
    list_ = poses if not nil(poses) and length(poses) else [None]
    for i, pose in js_pairs(list_):
        call(pose)
        measure(i)

# ── Audits ───────────────────────────────────────────────────────────────────
def auditLooseParts(object_, opts=undefined):
    """Finds pieces of an object that touch nothing else of it. The largest group of touching pieces
    is the object; every other group floats.

      tolerance   gap in metres that still counts as touching
      ignore      `(mesh) => boolean` for things meant to be apart, such as a loose lid
      poses       functions that pose the object before each measurement
    """
    tolerance, ignore, poses, id = fields(opts, tolerance=CONNECTION_TOLERANCE, ignore=None, poses=None, id=undefined)
    if id is undefined:
        id = object_.name
    assertClothesDraped(object_, "auditLooseParts")
    found = Map()
    count = 0
    def fn(pose):
        nonlocal count
        assertClothesDraped(object_, "auditLooseParts")
        pieces = piecesOf(object_, Obj(skip=ignore))
        count = max_pair(count, len(pieces))
        up = [i for i, _ in enumerate(pieces)]
        def find(i=undefined, *_):
            while at(up, i) != i:
                up[i] = at(up, up[i])
                i = up[i]
            return i
        for i in range(len(pieces)):
            for k in range(i + 1, len(pieces)):
                if find(i) == find(k) or apart(pieces[i], pieces[k]) > tolerance:
                    continue
                if pieceGap(pieces[i], pieces[k], Obj(enough=tolerance, far=2 * tolerance)) <= tolerance:
                    up[find(k)] = find(i)
        groups = Map()
        for i, q in enumerate(pieces):
            r = find(i)
            if not groups.has(r):
                groups.set(r, [])
            groups.get(r).append(q)
        sorted_ = sort([*groups.values()], lambda a, b: fold(b, lambda s, q: s + length(q.tris), 0) - fold(a, lambda s,
            q: s + length(q.tris), 0))
        for group in sorted_[1:]:
            part = join([*Set([q.mesh.name if truthy(q.mesh.name) else "unnamed" for q in group])], " + ")
            src = closest(group, [q for q in pieces if not includes(group, q)], 0)
            gap, b = src.gap, src.b
            last = found.get(part)
            if not last or gap > last.gap:
                found.set(part, Obj(gap=gap, pose=pose, to=default(get(b, "mesh", "name"), None),
                    copies=(last.copies if get(last, "pose") == pose else 0) + 1))
            elif last.pose == pose:
                last.copies += 1
    inPoses(poses, fn)
    def fn_2(item):
        part, part_2 = take(item, 2)
        gap, pose, to, copies = part_2.gap, part_2.pose, part_2.to, part_2.copies
        return Obj(code="LOOSE_PART", id=id, part=part, gap=round(gap), pose=pose, copies=copies,
            message=f"{text(id)}: {text(part)}{f" ({text(copies)} pieces)" if copies > 1 else ""} floats {text(f"more than {text(FAR * 1000)}" if gap >= FAR else round(gap * 1000, 1))} mm from {text(default(to, "everything"))}{f" in pose {text(pose)}" if not nil(poses) and length(poses) else ""}",
            suggestedFix=Obj(action="joinParts", id=id, part=part, to=to, by=round(gap)))
    violations = [fn_2(v) for v in [*found]]
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, metrics=Obj(pieces=count,
        poses=default(undefined if nil(poses) else length(poses), 1))), Obj(pieces=count), Obj(name="auditLooseParts"))

def auditConnections(root, opts=undefined):
    """Checks every line declared with `tagLine` under `root`.

      support     false skips fixing to support, for an object shown without its wall or ceiling
      tolerance, poses   as for `auditLooseParts`
    """
    tolerance, support, poses = fields(opts, tolerance=CONNECTION_TOLERANCE, support=True, poses=None)
    assertClothesDraped(root, "auditConnections")
    lines = collectLines(root)
    worst = Map()
    def note(key, entry=undefined, *_):
        last = worst.get(key)
        if not last or entry.gap > last.gap:
            worst.set(key, entry)
    def fn(pose):
        assertClothesDraped(root, "auditConnections")
        for item in lines:
            owner, line = item.owner, item.line
            own = piecesOf(line.line, Obj(split=False))
            for i, end in js_pairs(line.ends):
                fixing = piecesOf(end.fixing, Obj(split=False))
                note(f"{text(line.id)}/{text(i)}", Obj(code="LINE_END_LOOSE", line=line, end=i, pose=pose,
                    gap=closest(own, fixing, tolerance).gap))
                if not support or end.support is False:
                    continue
                members = Set()
                owner.traverse(lambda o, *_: members.add(o))
                carriers = piecesOf(end.support, Obj(split=False)) if end.support else piecesOf(root, Obj(split=False,
                    skip=lambda o, *_, members=members: members.has(o)))
                note(f"{text(line.id)}/{text(i)}/support", Obj(code="FIXING_UNSUPPORTED", line=line, end=i, pose=pose,
                    gap=closest(fixing, carriers, tolerance).gap))
            if line.hung:
                note(f"{text(line.id)}/hung", Obj(code="HUNG_LOOSE", line=line, end=None, pose=pose, gap=closest(own,
                    piecesOf(line.hung, Obj(split=False)), tolerance).gap))
    inPoses(poses, fn)
    says = Obj(LINE_END_LOOSE="its end misses the fixing", FIXING_UNSUPPORTED="the fixing misses any support",
        HUNG_LOOSE="what hangs on it is not reached")
    violations = [Obj(code=e.code, id=e.line.id, end=e.end, gap=round(e.gap), pose=e.pose,
        message=f"{text(e.line.id)}{"" if e.end is None else f" end {text(e.end)}"}: {text(says[e.code])} by {text(f"more than {text(FAR * 1000)}" if e.gap >= FAR else round(e.gap * 1000, 1))} mm",
        suggestedFix=Obj(action="moveToSupport" if e.code == "FIXING_UNSUPPORTED" else "joinLine", id=e.line.id,
        end=e.end, by=round(e.gap))) for e in [e for e in [*worst.values()] if e.gap > tolerance]]
    report = Obj(ok=len(violations) == 0, violations=violations, metrics=Obj(lines=len(lines), checks=worst.size,
        poses=default(undefined if nil(poses) else length(poses), 1), largestGap=round(js_max_(0,
        *[e.gap for e in [*worst.values()]]))))
    return withChecked(report, Obj(lines=len(lines)), Obj(name="auditConnections"))

