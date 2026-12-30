# SPDX-License-Identifier: MIT
# Translated from src/validation/surface_clearance.js. Do not edit.
import math
from ..js import (JsTypeError, Map, Obj, RangeError, at as js_at, default, div, fields, get, irange, is_finite,
    is_integer, length, map_with, max_ as js_max_, max_pair, min_ as js_min_, min_pair, nil, rem, same, set_missing,
    sort, take, text, truthy, undefined)
from ..core.three import Box3, Vector3
from .geometry import SpatialHash2D
from .proof import withChecked

# Keep vertex correspondence even when positions, morph weights or bones change in place.
def surface(mesh, *_):
    if not get(mesh, "isMesh") or get(mesh, "isInstancedMesh") or get(mesh, "isBatchedMesh"):
        raise JsTypeError("Surface clearance needs individual triangle meshes")
    geometry = mesh.geometry
    count = get(geometry.attributes.position, "count")
    start = geometry.drawRange.start
    def size(*_):
        return min_pair(geometry.drawRange.count, default(get(geometry.index, "count"), count) - start)
    n = size()
    if not count or not is_integer(start) or start < 0 or not n > 0 or truthy(rem(n, 3)):
        raise RangeError("Surface clearance needs a nonempty triangle range")
    def index(i):
        return geometry.index.getX(start + i) if truthy(geometry.index) else start + i
    ids = [index(i) for i in irange(n)]
    if any(not is_integer(i) or i < 0 or i >= count for i in ids):
        raise RangeError("Invalid surface vertex index")
    vertices = Map()
    for i in ids:
        if not vertices.has(i):
            vertices.set(i, [Vector3(), Vector3()])
    faces = []
    for i in irange(0, n, 3):
        corners = [vertices.get(j) for j in ids[i:i + 3]]
        faces.append(Obj(poses=[[v[k] for v in corners] for k in [0, 1]], box=Box3()))
    box = Box3()

    def sample(k, first=undefined, *_):
        if mesh.geometry != geometry or get(geometry.attributes.position,
                "count") != count or not same(geometry.drawRange.start, start) or size() != n or any(index(i) != id
                for i, id in enumerate(ids)):
            raise RangeError("Surface topology changed during the walk")
        mesh.updateWorldMatrix(True, False)
        if get(mesh, "isSkinnedMesh"):
            mesh.updateMatrixWorld(True)
            for bone in mesh.skeleton.bones:
                bone.updateWorldMatrix(True, False)
        for i, buffers in vertices:
            v = mesh.getVertexPosition(i, buffers[k]).applyMatrix4(mesh.matrixWorld)
            if not is_finite(v.lengthSq()):
                raise RangeError("Surface positions must be finite")
        box.makeEmpty()
        for face in faces:
            face.box.setFromPoints(face.poses[k])
            if not first:
                for p in js_at(face.poses, 1 - k):
                    face.box.expandByPoint(p)
            box.union(face.box)

    return Obj(faces=faces, box=box, sample=sample)

def vectors():
    return [Vector3(), Vector3(), Vector3()]

def gap(axis, a=undefined, b=undefined):
    return js_min_(axis.dot(a[0]), axis.dot(a[1]), axis.dot(a[2])) - js_max_(axis.dot(b[0]), axis.dot(b[1]),
        axis.dot(b[2]))

# Time subdivision follows the inclusion principle of Wang et al. (2021),
# https://continuous-collision-detection.github.io/tight_inclusion/
# Here the bounds are on projected triangle separation. Each projected vertex
# difference is affine, so a common separating direction at both ends proves
# clearance for every vertex pair, and hence their convex combinations, throughout.
def intervalTest(maxSteps):
    a = vectors()
    b = vectors()
    ea = vectors()
    eb = vectors()
    axis = Vector3()
    delta = Vector3()
    levels = []
    def test_2(a0, b0, a1, b1, limit, *_):
        steps = 0

        def visit(leftA, leftB=undefined, rightA=undefined, rightB=undefined, lo=undefined, hi=undefined,
                depth=undefined):
            nonlocal steps
            mid = (lo + hi) / 2
            if (steps := steps + 1) > maxSteps or hi > lo and (mid == lo or mid == hi):
                return Obj(lo=lo, hi=hi)
            ma, mb = take(set_missing(levels, depth, lambda: [vectors(), vectors()]), 2)
            for i in range(3):
                ma[i].lerpVectors(leftA[i], rightA[i], 0.5)
                mb[i].lerpVectors(leftB[i], rightB[i], 0.5)
                # Work relative to a common origin when forming the candidate axes.
                a[i].subVectors(ma[i], ma[0])
                b[i].subVectors(mb[i], ma[0])
            for i in range(3):
                ea[i].subVectors(a[(i + 1) % 3], a[i])
                eb[i].subVectors(b[(i + 1) % 3], b[i])
            distance = 0

            def separates():
                nonlocal distance
                if not axis.lengthSq():
                    return False
                axis.normalize()
                d = gap(axis, a, b)
                if d < 0:
                    d = gap(axis.negate(), a, b)
                distance = max_pair(distance, d)
                return d > limit and (lo == hi or gap(axis, leftA, leftB) > limit and gap(axis, rightA, rightB) > limit)

            # Closest features are vertex-face, edge-edge or vertex-edge (including
            # endpoints). The last case also separates disjoint coplanar triangles.
            def vertexEdge(p, q, edge):
                delta.subVectors(p, q)
                t = max_pair(0, min_pair(1, delta.dot(edge) / (edge.lengthSq() or 1)))
                axis.copy(delta).addScaledVector(edge, -t)
                return separates()

            for edges in [ea, eb]:
                axis.crossVectors(edges[0], edges[1])
                if separates():
                    return None
            for i in range(3):
                for j in range(3):
                    axis.crossVectors(ea[i], eb[j])
                    if separates() or vertexEdge(a[i], b[j], eb[j]) or vertexEdge(b[j], a[i], ea[i]):
                        return None
            if distance <= limit:
                return Obj(t=mid, distance=distance)
            return visit(ma, mb, rightA, rightB, mid, hi, depth + 1) if nil(got := visit(leftA, leftB, ma, mb, lo, mid,
                depth + 1)) else got

        return visit(a0, b0, a1, b1, 0, 0 if a0 == a1 else 1, 0)
    return test_2

def createSurfaceClearanceProbe(pairs, opts=undefined):
    """Watch explicit { a, b, id?, clearance? } pairs in an already posed scene.
    Call frame(f) once per sample in traversal order. Each step joins corresponding
    world vertices linearly. Contact (including coplanar overlap) or a gap at or
    below the requested clearance in metres fails. Enclosed volume is out of scope.
    maxSteps bounds the subdivision work per triangle pair. A reported frame is
    a witness to contact and does not necessarily mark the first time of impact.
    """
    clearance, maxSteps = fields(opts, clearance=0, maxSteps=1024)
    if not isinstance(pairs, list):
        raise JsTypeError("Expected a list of surface pairs")
    if not is_integer(maxSteps) or maxSteps < 1:
        raise RangeError("Expected positive maxSteps")
    surfaces = Map()

    def read(mesh=undefined, *_):
        if not surfaces.has(mesh):
            surfaces.set(mesh, surface(mesh))
        return surfaces.get(mesh)

    def fn(opts, i):
        a, b, margin, id = fields(opts, a=undefined, b=undefined, clearance=clearance, id=undefined)
        if a == b:
            raise JsTypeError("Surface pairs need distinct meshes")
        if not is_finite(margin) or margin < 0:
            raise RangeError("Expected finite nonnegative clearance")
        return Obj(a=read(a), b=read(b), margin=margin, id=f"pair-{text(i)}" if nil(id) else id, hit=False)
    checks = map_with(pairs, fn)
    violations = []
    checked = Obj(frames=0, pairs=0, triangles=0)
    grid = SpatialHash2D()
    query = Box3()
    test = intervalTest(maxSteps)
    previous = undefined

    # Swept boxes and minimum separation follow IPC Toolkit's CCD broad phase.
    # https://ipctk.xyz/v1.4.0/tutorials/getting_started.html#continuous-collision-detection
    def check(pair, k=undefined, frame=undefined):
        a, b, id, margin = pair.a, pair.b, pair.id, pair.margin
        scale = js_max_(1, a.box.min.length(), a.box.max.length(), b.box.min.length(), b.box.max.length())
        # Allow for roundoff in interpolated coordinates and projected differences.
        limit = margin + 64 * 2.0**-52 * scale
        sweep = previous is not undefined and not pair.hit
        pair.hit = False
        if not query.copy(a.box).expandByScalar(limit).intersectsBox(b.box):
            return
        span = max_pair(b.box.max.x - b.box.min.x, b.box.max.z - b.box.min.z)
        grid.clear(js_max_(0.001, div(span, math.sqrt(length(b.faces))), scale * 2.0**-52 * 64))
        for j in irange(length(b.faces)):
            src = b.faces[j].box
            min_, max_ = src.min, src.max
            grid.insert(j, min_.x, min_.z, max_.x, max_.z)
        start = min_pair(default(previous, frame), frame)
        end = max_pair(default(previous, frame), frame)
        s = 1 - k if previous < frame else k
        finding = undefined
        i = 0
        while i < length(a.faces) and not pair.hit:
            face = a.faces[i]
            A = face.poses
            query.copy(face.box).expandByScalar(limit).intersect(b.box)
            if query.isEmpty():
                i += 1
                continue
            min_, max_ = query.min, query.max
            def fn(j=undefined, *_, A=A, i=i):
                nonlocal finding
                # The hash order can depend on the preceding pose. Pick a stable
                # witness for a static overlap even when playing the walk backwards.
                if pair.hit and j >= finding.triangles[1]:
                    return undefined
                other = b.faces[j]
                B = other.poses
                if not query.intersectsBox(other.box):
                    return undefined
                hit = test(A[k], B[k], A[k], B[k], limit)
                if hit:
                    finding = Obj(code="SURFACE_OVERLAP", id=id, frame=frame, triangles=[i, j], measured=hit.distance,
                        required=margin,
                        message=f"{text(id)} has insufficient surface clearance at frame {text(frame)}")
                    pair.hit = True
                    if j == 0:
                        return False
                    return undefined
                if not sweep or finding:
                    return undefined
                spanHit = test(A[s], B[s], js_at(A, 1 - s), js_at(B, 1 - s), limit)
                if not spanHit:
                    return undefined
                def at(t=undefined, *_):
                    return start + t * (end - start)
                if spanHit.t is not undefined:
                    finding = Obj(code="SURFACE_PASS_THROUGH", id=id, frame=at(spanHit.t), triangles=[i, j],
                        measured=spanHit.distance, required=margin, interval=[start, end],
                        message=f"{text(id)} loses surface clearance between frames {text(start)} and {text(end)}")
                else:
                    finding = Obj(code="SURFACE_UNRESOLVED", id=id, frame=start, triangles=[i, j], required=margin,
                        interval=[at(spanHit.lo), at(spanHit.hi)],
                        message=f"Could not establish clearance for {text(id)}")
                return undefined
            grid.query(min_.x, min_.z, max_.x, max_.z, fn)
            i += 1
        if finding:
            violations.append(finding)

    def frame(f, *_):
        nonlocal previous
        if not is_finite(f):
            raise RangeError("Expected a finite frame number")
        k = rem(checked.frames, 2)
        for item in surfaces.values():
            item.sample(k, previous is undefined)
            checked.triangles += length(item.faces)
        for pair in checks:
            check(pair, k, f)
            checked.pairs += 1
            if previous is not undefined:
                checked.intervals = default(checked.intervals, 0) + 1
        checked.frames += 1
        previous = f
    def report(*_):
        ordered = sort(violations[:], lambda a, b: a.frame - b.frame)
        return withChecked(Obj(violations=ordered), checked, Obj(name="createSurfaceClearanceProbe"))
    return Obj(frame=frame, report=report)

