# SPDX-License-Identifier: MIT
# Translated from src/library/bodies.js. Do not edit.
"""Measures a built object's mass, centre of mass and inertia from its own meshes and the
material registry, so the physical data can never drift away from the modelled geometry.

`rules` come from a variant row's `body` field:
  - `mesh`     — by part name (`"Desk.3.pedestal"` matches `pedestal`), then
  - `material` — by atelier material name, `''` for unnamed materials, then
  - `fallback` — registry key for anything still unresolved.
A rule is `{ material, density, fill, mode, thickness }`. `solid` (default) integrates the
closed mesh, scaled by `fill` for hollow carcasses; `shell` lays `thickness` on its surface;
`skip` leaves out flames, liquids and purely graphic parts.
"""
import math
from ..js import (Float64Array, Obj, RangeError, at, default, fields, freeze_data, get, includes, index_of, irange,
    length, merge, nil, put, slice_of, text, truthy, undefined)
from ..core import three as T
from ..validation.geometry import convexHull2D
from .physical import composeBody, materialKeyOf, shellMeshPart, solidMeshPart

NONE = freeze_data(Obj())
# Vertices this close to the lowest one carry the object, as in the prop base hull (m).
SUPPORT_BAND = 0.006

def partName(meshName, ownerName):
    if not truthy(meshName):
        return ""
    tail = slice_of(meshName, length(ownerName)
        + 1) if ownerName and meshName.startswith(f"{text(ownerName)}.") else meshName
    dot = index_of(tail, ".")
    return tail if dot < 0 else slice_of(tail, 0, dot)

def eachOwnMesh(root, visit):
    """Visits every mesh owned by `root` itself, leaving out nested props, which carry their own mass."""
    def walk(o, *_):
        if o != root and get(o.userData.nx, "prop"):
            return
        if get(o, "isMesh") and get(get(o.geometry, "attributes"), "position"):
            visit(o)
        for child in o.children:
            walk(child)
    walk(root)

def bodySpec(root, variant):
    """Fields to spread into `tagProp` or `tagFurniture`: `mass`, the full `body` and the variant row
    it was measured against. Placement and edge margins keep reading the tag's own `com`; add
    `com: 'measured'` in a new factory so they use the real centre of mass as well.
    """
    body = measureBody(root, variant.body)
    return Obj(mass=body.mass, body=body, variant=variant)



# Written by hand: numpy vectorization of meshTriangles and measureBody.
import numpy as _np


def _mesh_tris_np(mesh, toOwner):
    pos = mesh.geometry.attributes.position
    index = mesh.geometry.index
    p_arr = _np.asarray(pos.array, dtype=_np.float64)[:pos.count * 3].reshape(-1, 3)
    if index:
        idx_arr = _np.asarray(index.array, dtype=_np.int64)[:index.count]
        pts = p_arr[idx_arr]
    else:
        pts = p_arr
    m = _np.asarray(toOwner.elements, dtype=_np.float64).reshape(4, 4).T
    if float(_np.linalg.det(m[:3, :3])) < 0.0 and len(pts) >= 3:
        tri_n = (len(pts) // 3) * 3
        pts = pts.copy()
        tri = pts[:tri_n].reshape(-1, 3, 3)
        tri[:, [1, 2]] = tri[:, [2, 1]]
    transformed = pts @ m[:3, :3].T + m[:3, 3]
    if m[3, 0] or m[3, 1] or m[3, 2] or m[3, 3] != 1.0:
        w = pts @ m[3, :3] + m[3, 3]
        transformed = transformed / w[:, None]
    return transformed


def meshTriangles(mesh, toOwner):
    transformed = _mesh_tris_np(mesh, toOwner)
    out = Float64Array(0)
    out.frombytes(_np.ascontiguousarray(transformed, dtype=_np.float64).ravel().tobytes())
    return out


def measureBody(root, rules=undefined, opts=undefined):
    """Body of `root` in its own local frame (numpy vectorized)."""
    if rules is undefined:
        rules = NONE
    under, withNested = fields(opts, under=root, withNested=False)
    root.updateWorldMatrix(True, True)
    inverse = T.Matrix4().copy(root.matrixWorld).invert()
    local = T.Matrix4()
    byMesh = rules.mesh or NONE
    byMaterial = rules.material if truthy(rules.material) else NONE
    parts = []
    unresolved = []
    points = []
    min_ = [math.inf, math.inf, math.inf]
    max_ = [-math.inf, -math.inf, -math.inf]

    def add(mesh=undefined, *_):
        materialName = get(mesh.material, "name") or ""
        rule = at(byMesh, partName(mesh.name, root.name)) or at(byMaterial, materialName) or NONE
        pts = _mesh_tris_np(mesh, local.multiplyMatrices(inverse, mesh.matrixWorld))
        if not mesh.userData.nxNoCollide and len(pts):
            points.append(pts)
            pmin = pts.min(axis=0)
            pmax = pts.max(axis=0)
            if float(pmin[0]) < min_[0]: min_[0] = float(pmin[0])
            if float(pmin[1]) < min_[1]: min_[1] = float(pmin[1])
            if float(pmin[2]) < min_[2]: min_[2] = float(pmin[2])
            if float(pmax[0]) > max_[0]: max_[0] = float(pmax[0])
            if float(pmax[1]) > max_[1]: max_[1] = float(pmax[1])
            if float(pmax[2]) > max_[2]: max_[2] = float(pmax[2])
        if rule.mode == "skip" or not rule.mode and mesh.userData.nxOpen:
            return
        substance = rule.material if nil(rule.density) else rule.density
        if substance is undefined:
            substance = materialKeyOf(materialName) or rules.fallback
            if not materialKeyOf(materialName) and not includes(unresolved, materialName):
                unresolved.append(materialName)
            if not substance:
                return
        parts.append(
            shellMeshPart(pts, substance, rule.thickness)
            if rule.mode == "shell"
            else solidMeshPart(pts, substance, default(rule.fill, 1))
        )

    if withNested:
        def fn(o):
            if get(o, "isMesh") and get(get(o.geometry, "attributes"), "position"):
                add(o)
        under.traverse(fn)
    else:
        eachOwnMesh(under, add)

    if not len(parts):
        raise RangeError(f"measureBody: {text(root.name if truthy(root.name) else 'object')} has no mesh with a known material")

    floor_chunks = []
    if points:
        cut = min_[1] + SUPPORT_BAND
        for pts in points:
            mask = pts[:, 1] <= cut
            if mask.any():
                floor_chunks.append(pts[mask][:, (0, 2)])
    if floor_chunks:
        f_arr = _np.vstack(floor_chunks) if len(floor_chunks) > 1 else floor_chunks[0]
        if len(f_arr) < 3:
            support = f_arr.tolist()
        else:
            u_pts = _np.unique(f_arr, axis=0).tolist()
            if len(u_pts) < 3:
                support = u_pts
            else:
                lower = []
                for p in u_pts:
                    px, py = p[0], p[1]
                    while len(lower) >= 2:
                        ox, oy = lower[-2]
                        ax, ay = lower[-1]
                        if (ax - ox) * (py - oy) - (ay - oy) * (px - ox) <= 1e-12:
                            lower.pop()
                        else:
                            break
                    lower.append(p)
                upper = []
                for p in reversed(u_pts):
                    px, py = p[0], p[1]
                    while len(upper) >= 2:
                        ox, oy = upper[-2]
                        ax, ay = upper[-1]
                        if (ax - ox) * (py - oy) - (ay - oy) * (px - ox) <= 1e-12:
                            upper.pop()
                        else:
                            break
                    upper.append(p)
                lower.pop()
                upper.pop()
                support = lower + upper
    else:
        support = None
    return merge(
        composeBody(parts),
        bounds=Obj(min=min_, max=max_) if len(points) else None,
        support=support,
        unresolved=unresolved,
    )
