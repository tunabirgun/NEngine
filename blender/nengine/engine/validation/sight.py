# SPDX-License-Identifier: MIT
# Translated from src/validation/sight.js. Do not edit.
"""NEngine Camera Line-of-Sight Helper (Pure CPU)

Answers one question for every view-based audit: can the camera see this stage point?

A mesh covers a point only when it is visible, matches the camera's layers, at least one material is
visible and at least `covers` (default 0.5) opaque, the hit face's material satisfies that opacity
rule and is not clipped by `clippingPlanes`, the mesh does not carry `userData.nxNoOcclude`, and it
stands between the point and `view.toCamera().distance`.
Rays travel from the point to the camera, so single-sided faces are tested as the camera draws them
(`FrontSide` as `BackSide`, `BackSide` as `FrontSide`, `DoubleSide` unchanged) and always restored.
For `InstancedMesh`, negative-determinant instances match WebGL culling (where `gl.frontFace` does
not flip per instance).
"""
from ..js import (Obj, RangeError, Set, Uint8Array, at, default, fields, get, includes, irange, length, nil, put,
    set_length, text, truthy, undefined)
from ..core import three as T
from .audit_input import isStageShown
from ..characters.clothing import assertClothesDraped

def flipSide(side):
    return T.BackSide if side == T.FrontSide else T.FrontSide if side == T.BackSide else side

def materialCovers(material, covers=0.5):
    """Whether one material is drawn and opaque enough to hide what lies behind it."""
    if not material or material.visible is False:
        return False
    return default(material.opacity, 1) >= covers if material.transparent else True

def meshCovers(mesh, covers=0.5):
    """Whether a mesh can hide anything from the camera."""
    if not get(mesh, "isMesh") or get(mesh.userData, "nxNoOcclude"):
        return False
    mat = mesh.material
    if not truthy(mat):
        return False
    return any(materialCovers(m, covers) for m in mat) if isinstance(mat, list) else materialCovers(mat, covers)

def syncGeometryBounds(geometry):
    """Recomputes boundingSphere and boundingBox whenever `position.version` has changed since the last
    look, so meshes that deform their vertices in place (cloth, litter, bristles) never keep stale bounds.
    """
    pos = get(get(geometry, "attributes"), "position")
    if not pos or not pos.count:
        return False
    ver = default(pos.version, 0)
    prev = geometry.userData._nxBoundsVer
    changed = prev != ver and (ver > 0 or prev is not undefined)
    if not geometry.boundingSphere or changed:
        geometry.computeBoundingSphere()
    if not geometry.boundingBox or changed:
        geometry.computeBoundingBox()
    geometry.userData._nxBoundsVer = ver
    return True

_instMat = T.Matrix4()

def syncInstanceState(mesh):
    count = default(mesh.count, 0)
    if not count > 0:
        return None
    key = f"{text(count)}:{text(default(get(mesh.instanceMatrix, "version"), 0))}:{text(default(get(get(get(mesh.geometry, "attributes"), "position"), "version"), 0))}"
    if not mesh.boundingSphere or mesh.userData._nxInstBoundsKey != key:
        mesh.computeBoundingSphere()
        hasPos = False
        hasNeg = False
        negMask = None
        for i in irange(count):
            mesh.getMatrixAt(i, _instMat)
            if _instMat.determinant() < 0:
                if not truthy(negMask):
                    negMask = Uint8Array(count)
                negMask[i] = 1
                hasNeg = True
            else:
                hasPos = True
        mesh.userData._nxInstBoundsKey = key
        mesh.userData._nxInstDet = Obj(hasPos=hasPos, hasNeg=hasNeg, negMask=negMask)
    return mesh.userData._nxInstDet

def isPointClipped(point, planes, intersection=False):
    """Whether a world point is cut away by Three.js clipping planes (distance < 0 clips)."""
    if not truthy(planes) or not len(planes):
        return False
    if intersection:
        for i in range(len(planes)):
            if planes[i].distanceToPoint(point) >= 0:
                return False
        return True
    for i in range(len(planes)):
        if planes[i].distanceToPoint(point) < 0:
            return True
    return False

def within(o, ancestor, *_):
    q = o
    while q:
        if q == ancestor:
            return True
        q = q.parent
    return False

def uniqueMaterials(material):
    if not isinstance(material, list):
        return [material]
    out = []
    for i in range(len(material)):
        m = at(material, i)
        if m and not includes(out, m):
            out.append(m)
    return out

def createSight(root, view, opts=undefined):
    """Builds a reusable camera sight tester for `root` and `view` (from `createView()` or anything with
    `toCamera(point, out)`). Call `refresh()` after posing a frame, then `hidden(point, { but })` to get
    the nearest covering mesh or `null`.
    """
    ignore, covers, allowHiddenRoot, clippingPlanes, name = fields(opts, ignore=None, covers=0.5, allowHiddenRoot=False,
        clippingPlanes=None, name="createSight")
    if not root or not callable(get(root, "traverseVisible")):
        raise RangeError("createSight: root is required")
    if not view or not callable(get(view, "toCamera")):
        raise RangeError("createSight: view with toCamera() is required")
    if not (covers >= 0 and covers <= 1):
        raise RangeError("createSight: covers must lie in [0, 1]")

    ignoreFn = ignore if callable(ignore) else None
    ignoreNames = None if ignoreFn or nil(ignore) else Set(ignore if isinstance(ignore,
        list) else [ignore] if isinstance(ignore, str) else ignore)
    globalClips = clippingPlanes if isinstance(clippingPlanes, list) and len(clippingPlanes) else None

    occluders = []
    ray = T.Raycaster()
    origin = T.Vector3()
    hitPoint = T.Vector3()
    toCam = Obj(direction=T.Vector3(), distance=0)
    hits = []
    savedSides = []

    def visit(o, *_):
        if not o.visible or get(o.userData, "nxNoOcclude"):
            return
        if get(get(get(o.userData, "figure"), "garments"), "resting") is True or get(get(o.userData, "nxGarments"),
                "resting") is True:
            assertClothesDraped(o, name)
        if ignoreNames and truthy(o.name) and ignoreNames.has(o.name):
            return
        if ignoreFn and ignoreFn(o):
            return
        if get(o, "isMesh") and meshCovers(o, covers) and syncGeometryBounds(o.geometry):
            instInfo = None
            if get(o, "isInstancedMesh"):
                instInfo = syncInstanceState(o)
                if not instInfo:
                    kids_2 = o.children
                    for i in range(len(kids_2)):
                        visit(kids_2[i])
                    return
            box = None if get(o, "isInstancedMesh") or get(o,
                "isBatchedMesh") or not o.geometry.boundingBox else T.Box3().copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld).expandByScalar(1e-5)
            occluders.append(Obj(mesh=o, mats=uniqueMaterials(o.material), box=box, instInfo=instInfo))
        kids = o.children
        for i in range(len(kids)):
            visit(kids[i])

    def refresh(*_):
        set_length(occluders, 0)
        if allowHiddenRoot:
            kids = get(root, "children")
            for i in range(len(kids)):
                visit(kids[i])
        elif isStageShown(root):
            visit(root)
        return len(occluders)

    def hidden(point, opts=undefined, *_):
        but, near = fields(opts, but=None, near=1e-4)
        if get(point, "isVector3"):
            origin.copy(point)
        else:
            origin.set(point[0], point[1], point[2])
        view.toCamera(origin, toCam)
        bestDist = toCam.distance
        if not bestDist > near:
            return None

        ray.set(origin, toCam.direction)
        ray.near = near
        ray.far = bestDist
        if get(get(view, "camera"), "layers"):
            ray.layers.mask = get(view, "camera").layers.mask

        butFn = but if callable(but) else None
        butList = but if not butFn and isinstance(but, list) else None
        butObj = but if not butFn and not truthy(butList) else None

        bestMesh = None
        def scanHits(mesh, instFilter):
            nonlocal bestDist, bestMesh
            for h in range(len(hits)):
                hit = hits[h]
                if hit.distance >= bestDist:
                    break
                if instFilter and not instFilter(hit.instanceId):
                    continue
                faceMat = mesh.material[default(get(hit.face, "materialIndex"), 0)] if isinstance(mesh.material,
                    list) else mesh.material
                if not materialCovers(faceMat, covers):
                    continue
                if not nil(faceMat.clippingPlanes) and length(faceMat.clippingPlanes) and isPointClipped(hit.point,
                        faceMat.clippingPlanes, bool(faceMat.clipIntersection)):
                    continue
                if globalClips and isPointClipped(hit.point, globalClips, False):
                    continue
                if butFn and butFn(mesh, hit.distance):
                    continue
                bestDist = hit.distance
                ray.far = bestDist
                bestMesh = mesh
                break

        i = 0
        while i < len(occluders):
            entry = occluders[i]
            mesh = entry.mesh
            if butObj and within(mesh, butObj):
                i += 1
                continue
            if truthy(butList) and any(within(mesh, b) for b in butList):
                i += 1
                continue
            if entry.box:
                if not ray.ray.intersectBox(entry.box, hitPoint):
                    i += 1
                    continue
                if hitPoint.distanceToSquared(origin) > bestDist * bestDist:
                    i += 1
                    continue

            mats = entry.mats
            anySingleSided = False
            for k in range(len(mats)):
                put(savedSides, k, mats[k].side)
                if at(savedSides, k) != T.DoubleSide:
                    anySingleSided = True
            inst = entry.instInfo
            try:
                if get(inst, "hasNeg") and anySingleSided:
                    if inst.hasPos:
                        for k in range(len(mats)):
                            mats[k].side = flipSide(savedSides[k])
                        set_length(hits, 0)
                        ray.intersectObject(mesh, False, hits)
                        scanHits(mesh, lambda id: not at(inst.negMask, id))
                    # Negative-determinant instances do not flip gl.frontFace in WebGLRenderer, so test unflipped sides.
                    for k in range(len(mats)):
                        mats[k].side = savedSides[k]
                    set_length(hits, 0)
                    ray.intersectObject(mesh, False, hits)
                    scanHits(mesh, lambda id: bool(inst.negMask[id]))
                else:
                    for k in range(len(mats)):
                        mats[k].side = flipSide(savedSides[k])
                    set_length(hits, 0)
                    ray.intersectObject(mesh, False, hits)
                    scanHits(mesh, None)
            finally:
                for k in range(len(mats)):
                    mats[k].side = savedSides[k]
            i += 1
        return bestMesh

    return Obj(refresh=refresh, hidden=hidden)

