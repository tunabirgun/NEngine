# SPDX-License-Identifier: MIT
# Translated from src/validation/overlap_audit.js. Do not edit.
"""NEngine Overlap Auditor (Pure CPU)

Solid things may touch but not pass through each other: a flower through its box, an awning arm
through a frame, a bar through a sill. Joints inside one solid object are modelled by letting
its members run into each other, so the audit compares what is meant to stay apart:

  auditOverlaps(things)       named things against each other, such as a window, its shutters,
                              the box on its sill, and the awning over it
  auditMovingParts(object)    the moving members of one object against its fixed ones, in every
                              pose: a sash against its frame, a leaf against its lining

Unlike the collision gates, which compare tagged boxes and capsules, this reads the drawn
triangles, needs no tags, and skips nothing on account of a flag: exemptions are named pairs.

Code: PASS_THROUGH, with the depth in metres one thing reaches into the other.
"""
import math
from ..js import (Map, Obj, RangeError, Set, at as js_at, call, default, div, fields, fixed, freeze_data, get, irange,
    iround, join, keys, length as js_length, max_, max_pair, merge, min_, min_pair, nil, pairs as js_pairs, power, rem,
    replace, same, set_length, sort, text, truthy, undefined)
from ..core import three as T
from ..characters.clothing import assertClothesDraped
from .connection_audit import piecesOf
from .proof import withChecked

OVERLAP_VIOLATION_CODES = freeze_data(["PASS_THROUGH"])

# Deepest overlap in metres that still counts as contact; bedding, felt, and faceting need some.
OVERLAP_TOLERANCE = 0.002

def round(v, d=undefined, *_):
    if d is undefined:
        d = 5
    return div(iround(v * power(10, d)), power(10, d))
_tri = T.Triangle()
_q = T.Vector3()
_p = T.Vector3()
_a = T.Vector3()
_b = T.Vector3()
_ray = T.Ray()
T0 = T.Vector3()
T1 = T.Vector3()
T2 = T.Vector3()
SLANT = T.Vector3(0.5377, 0.7071, 0.4594).normalize()

def load(tris=undefined, i=undefined, *_):
    T0.fromArray(tris, i)

    T1.fromArray(tris, i + 3)

    T2.fromArray(tris, i + 6)

def boxesMeet(a, b):
    return all(a.min[k] < b.max[k] and b.min[k] < a.max[k] for k in [0, 1, 2])

# Whether every edge of a piece is shared by two faces: only a closed solid has an inside.
def isClosed(piece):
    if piece.closed is not undefined:
        return piece.closed
    tris = piece.tris
    def key(i, *_):
        return f"{iround(tris[i] * 1e5)},{iround(tris[i + 1] * 1e5)},{iround(tris[i + 2] * 1e5)}"
    edges = Map()
    for i in irange(0, js_length(tris), 9):
        k = [key(i), key(i + 3), key(i + 6)]
        if js_at(k, 0) == js_at(k, 1) or js_at(k, 1) == js_at(k, 2) or js_at(k, 2) == js_at(k, 0):
            continue
        for c in range(3):
            e = f"{text(k[c])}|{text(k[(c + 1) % 3])}" if k[c] < k[(c
                + 1) % 3] else f"{text(k[(c + 1) % 3])}|{text(k[c])}"
            edges.set(e, default(edges.get(e), 0) + 1)
    open = 0
    for n in edges.values():
        if truthy(rem(n, 2)):
            open += 1
    piece.closed = open == 0
    return piece.closed

def depthAt(point=undefined, piece=undefined):
    for k in range(3):
        if point.getComponent(k) <= piece.min[k] or point.getComponent(k) >= piece.max[k]:
            return 0
    _ray.set(point, SLANT)
    crossings = 0
    best = math.inf
    for i in irange(0, js_length(piece.tris), 9):
        load(piece.tris, i)
        if _ray.intersectTriangle(T0, T1, T2, False, _q):
            crossings += 1
        _tri.set(T0, T1, T2)
        best = min_pair(best, _tri.closestPointToPoint(point, _q).distanceToSquared(point))
    return math.sqrt(best) if crossings % 2 else 0

# How deep piece `a` reaches into the solid `b`: at its own corners, and halfway along the stretch
# of each of its edges that runs inside, which finds a bar that goes in one side and out the other.
def reach(a, b=undefined, enough=undefined):
    if not isClosed(b):
        return 0
    best = 0
    tris = a.tris
    cuts = []
    i = 0
    while i < len(tris):
        hit = True
        k = 0
        while k < 3 and hit:
            lo = min_(tris[i + k], tris[i + 3 + k], tris[i + 6 + k])
            hi = max_(tris[i + k], tris[i + 3 + k], tris[i + 6 + k])
            hit = lo < b.max[k] and hi > b.min[k]
            k += 1
        if not hit:
            i += 9
            continue
        for c in range(3):
            _a.fromArray(tris, i + c * 3)
            _b.fromArray(tris, i + (c + 1) % 3 * 3)
            # Each edge belongs to two faces; look at it once.
            if _a.x > _b.x or same(_a.x, _b.x) and (_a.y > _b.y or same(_a.y, _b.y) and _a.z > _b.z):
                continue
            set_length(cuts, 0)
            cuts.extend([0, 1])
            length = _a.distanceTo(_b)
            if length < 1e-9:
                continue
            _ray.origin.copy(_a)
            _ray.direction.subVectors(_b, _a).divideScalar(length)
            for j in irange(0, js_length(b.tris), 9):
                load(b.tris, j)
                p = _ray.intersectTriangle(T0, T1, T2, False, _q)
                if p:
                    s = div(p.distanceTo(_a), length)
                    if s < 1:
                        cuts.append(s)
            cuts.sort()
            j = 0
            while j + 1 < len(cuts):
                if cuts[j + 1] - cuts[j] < 1e-6:
                    j += 1
                    continue
                from_ = _a.clone()
                to = _b.clone()
                best = max_pair(best, depthAt(_p.lerpVectors(from_, to, (cuts[j] + cuts[j + 1]) / 2), b))
                if j == 0:
                    best = max_pair(best, depthAt(from_, b))
                if best > enough:
                    return best
                _a.copy(from_)
                _b.copy(to)
                j += 1
        i += 9
    return best

def overlapDepth(as_, bs, opts=undefined):
    """Depth in metres to which two lists of pieces run into each other, and the meshes where it is.
    Reads drawn mesh triangles directly; call outside `restClothes()` when comparing dressed figures.
    """
    opts = default(opts, Obj())
    enough = opts.enough
    if enough is undefined:
        enough = math.inf
    best = Obj(depth=0, a=None, b=None)
    for a in as_:
        for b in bs:
            if not boxesMeet(a, b):
                continue
            depth = max_pair(reach(a, b, enough), reach(b, a, enough))
            if depth > best.depth:
                best = Obj(depth=depth, a=a.mesh.name, b=b.mesh.name)
            if best.depth > enough:
                return best
    return best

def allowed(allow, x, y):
    return allow(x, y) if callable(allow) else any(p == x and q == y or p == y and q == x for p, q, *_ in default(allow,
        []))

def gather(found, out, tolerance, checked, name):
    violations = [Obj(code="PASS_THROUGH", a=f.x, b=f.y, partA=f.a, partB=f.b, depth=round(f.depth), pose=f.pose,
        message=f"{text(f.x if nil(f.a) else f.a)} runs {text(round(f.depth * 1000, 1))} mm into {text(f.y if nil(f.b) else f.b)}{"" if f.pose is None else f" in pose {text(f.pose)}"}",
        suggestedFix=Obj(action="separate", a=f.x, b=f.y, by=round(f.depth))) for f in sort([f
        for f in [*found.values()] if f.depth > tolerance], lambda a, b: b.depth - a.depth)]
    report = Obj(ok=len(violations) == 0, violations=violations, metrics=merge(out, deepest=round(max_(0,
        *[f.depth for f in [*found.values()]]))))
    return withChecked(report, checked, Obj(name=name))

def auditOverlaps(things, opts=undefined):
    """Compares named things with each other.

      things      `{ name: Object3D | Object3D[] }`
      allow       pairs of names that may overlap, `[['stems', 'soil']]`, or `(a, b) => boolean`
      poses       functions that pose the scene before each comparison
    """
    tolerance, allow, poses = fields(opts, tolerance=OVERLAP_TOLERANCE, allow=None, poses=None)
    names = keys(things)
    if len(names) < 2:
        raise RangeError("auditOverlaps: needs at least two named things")
    assertClothesDraped(things, "auditOverlaps")
    found = Map()
    seen = Obj()  # solid pieces under each name: a name that matches nothing would pass unseen
    pairs = 0
    for at, pose in js_pairs(poses if not nil(poses) and js_length(poses) else [None]):
        call(pose)
        assertClothesDraped(things, "auditOverlaps")
        pieces = [piecesOf(things[n]) for n in names]
        for i, n in enumerate(names):
            seen[n] = max_pair(default(js_at(seen, n), 0), js_length(pieces[i]))
        for i in range(len(names)):
            for k in range(i + 1, len(names)):
                if allowed(allow, names[i], names[k]):
                    continue
                pairs += 1
                hit = overlapDepth(pieces[i], pieces[k])
                id = f"{text(names[i])}|{text(names[k])}"
                if hit.depth > default(get(found.get(id), "depth"), 0):
                    found.set(id, merge(hit, x=names[i], y=names[k], pose=at if pose else None))
    return gather(found, Obj(things=len(names), pairs=pairs), tolerance, seen, "auditOverlaps")

# Members of an object by how they move: meshes that make the same rigid motion through all poses
# belong together, those that never move are the frame, and a mesh that changes shape is a member
# of its own. Nothing has to be tagged for this.
def membersOf(object_, poses):
    meshes = []
    def fn(o, *_):
        if get(o, "isMesh"):
            meshes.append(o)
    object_.traverse(fn)
    rest = []
    signs = ["" for _ in meshes]
    m = T.Matrix4()
    for at, pose in js_pairs(poses):
        pose()
        object_.updateWorldMatrix(True, True)
        for i, o in enumerate(meshes):
            version = o.geometry.attributes.position.version
            if at == 0:
                rest.append(Obj(back=o.matrixWorld.clone().invert(), version=version))
                continue
            m.multiplyMatrices(o.matrixWorld, rest[i].back)
            still = all(abs(v - (1 if rem(k, 5) == 0 else 0)) < 1e-7 for k, v in enumerate(m.elements))
            signs[i] += f"soft{text(i)};" if version != rest[i].version else ";" if still else f"{join([replace(fixed(v, 5), "-0.00000", "0.00000") for v in m.elements], ",")};"
    frame = ";" * max_pair(0, len(poses) - 1)
    return Map([[o, "frame" if js_at(signs, i) == frame else signs[i]] for i, o in enumerate(meshes)])

def auditMovingParts(object_, opts=undefined):
    """Compares the moving members of one object with its fixed ones and with each other, in every
    pose. The first pose should be the resting one.

      allow   `(meshA, meshB) => boolean` by mesh name, for parts that run in one another, such as a
              pin in its knuckle; an overlap that is already there at rest and grows no deeper is a
              joint and is not reported, unless `strict` asks for it
    """
    poses, tolerance, allow, strict = fields(opts, poses=undefined, tolerance=OVERLAP_TOLERANCE, allow=None,
        strict=False)
    if not isinstance(poses, list) or len(poses) < 2:
        raise RangeError("auditMovingParts: needs the resting pose and at least one other")
    assertClothesDraped(object_, "auditMovingParts")
    member = membersOf(object_, poses)
    found = Map()
    atRest = Map()
    for at, pose in js_pairs(poses):
        pose()
        assertClothesDraped(object_, "auditMovingParts")
        groups = Map()
        for p in piecesOf(object_):
            k = member.get(p.mesh)
            if not groups.has(k):
                groups.set(k, [])
            groups.get(k).append(p)
        ids = sort([*groups.keys()])
        for i in range(len(ids)):
            for k in range(i + 1, len(ids)):
                for a in groups.get(ids[i]):
                    for b in groups.get(ids[k]):
                        if not boxesMeet(a, b) or call(allow, a.mesh.name, b.mesh.name) or call(allow, b.mesh.name,
                                a.mesh.name):
                            continue
                        depth = max_pair(reach(a, b, math.inf), reach(b, a, math.inf))
                        id = f"{text(a.mesh.name)}|{text(b.mesh.name)}"
                        if at == 0:
                            atRest.set(id, max_pair(depth, default(atRest.get(id), 0)))
                        if not strict and at > 0 and depth <= default(atRest.get(id), 0) + tolerance:
                            continue
                        if not strict and at == 0:
                            continue
                        if depth > default(get(found.get(id), "depth"), 0):
                            found.set(id, Obj(depth=depth, a=a.mesh.name, b=b.mesh.name, x=a.mesh.name, y=b.mesh.name,
                                pose=at))
    moving = Set([k for k in [*member.values()] if k != "frame"]).size
    return gather(found, Obj(members=moving, poses=len(poses)), tolerance, Obj({"moving members": moving,
        "poses": len(poses)}), "auditMovingParts")

