# SPDX-License-Identifier: MIT
# Translated from src/core/atelier.js. Do not edit.
"""NEngine Procedural Material Atelier, Watertight Geometry & Static Batching

Resolves palettes purely from `../themes/index.js` (`nightStudyTheme`,
`archivalPaperTheme`, or a custom validated theme object).

Units: 1:1 metres, Y-up, right-handed, figures face local +Z.
All procedural DataTextures are deterministic pure functions of texel
coordinates, yielding bit-identical buffers in Node.js and WebGL2.
"""
import math
from ..js import (Error, Float32Array, JsTypeError, Map, Obj, RangeError, Set, Uint16Array, Uint32Array, Uint8Array, at,
    call, default, define_property, div, entries, fields, freeze_data, get, has_own, i32, irange, iround, is_finite,
    is_number, keys, length, merge, nil, omit, parse_int, push, rem, replace, reverse, sign, slice_of, sort, take, text,
    truthy, u32, undefined, values, whole)
from . import three as T
from .math import (clamp, lerp, ease, hash2, smoothNoise2, pi, tau, sin, cos)
from .env import resolveTheme
from ..themes.index import resolveSwatch
from ..runtime.routing_opt import createMaterialInterner
from .pbr import createPBRMaterial, PBR_FINISHES
from .crafted_surfaces import CRAFTED_SURFACES

UNIT_FIGURE_HEIGHT = 1.72

def hexRGB(hex, *_):
    n = parse_int(replace(text(hex), "#", ""), 16)
    return [u32(i32(n) >> 16) & 255, u32(i32(n) >> 8) & 255, u32(n) & 255]

def mix3(a, b, t):
    return [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)]

def add3(c, d):
    return [c[0] + d, c[1] + d, c[2] + d]

def applyAssemblyUVs(mesh, frame, scale=undefined, options=undefined, *_):
    """Bake UVs in a common metric frame. Other instances keep their original geometry."""
    if scale is undefined:
        scale = 1
    if options is undefined:
        options = Obj()
    if not get(mesh, "isMesh") or get(mesh, "isInstancedMesh") or not get(mesh.geometry, "attributes",
            "position") or not get(frame, "isObject3D"):
        raise JsTypeError("applyAssemblyUVs needs a mesh and an Object3D frame")
    sizes = scale if isinstance(scale, list) else [scale, scale, scale]
    if len(sizes) != 3 or not all(is_finite(v) and v > 0 for v in sizes):
        raise RangeError("Expected a positive texture size or three positive axis sizes")
    frame.updateWorldMatrix(True, False)
    mesh.updateWorldMatrix(True, False)
    relative = get(T, "Matrix4")().copy(frame.matrixWorld).invert().multiply(mesh.matrixWorld)
    det = relative.determinant()
    if not is_finite(det) or det == 0:
        raise RangeError("Cannot project a singular transform")
    geometry = mesh.geometry.clone()
    projected = get(T, "BufferGeometry")()
    projected.setAttribute("position", geometry.attributes.position.clone())
    if truthy(geometry.index):
        projected.setIndex(geometry.index)
        if truthy(geometry.attributes.normal):
            projected.setAttribute("normal", geometry.attributes.normal.clone())
    projected.applyMatrix4(relative)
    applyBoxProjectedUVs(projected, scale, options)
    geometry.setAttribute("uv", projected.attributes.uv)
    # A tangent derived from the previous UVs would rotate normal-map highlights.
    if truthy(geometry.attributes.tangent):
        geometry.deleteAttribute("tangent")
    mesh.geometry = geometry
    return mesh

def flipWinding(geo, *_):
    if truthy(geo.index):
        arr = geo.index.array
        for i in range(0, len(arr), 3):
            t = at(arr, i + 1)
            arr[i + 1] = arr[i + 2]
            arr[i + 2] = t
        geo.index.needsUpdate = True
    else:
        for attr in values(geo.attributes):
            n = attr.itemSize
            a = attr.array
            for i in irange(0, attr.count, 3):
                for k in irange(n):
                    t = a[(i + 1) * n + k]
                    a[(i + 1) * n + k] = a[(i + 2) * n + k]
                    a[(i + 2) * n + k] = t
            attr.needsUpdate = True
    return geo

def ensureOutward(geo, *_):
    flipped = signedVolume(geo) < 0
    if flipped:
        flipWinding(geo)
    normal = geo.attributes.normal
    if not normal:
        geo.computeVertexNormals()
    elif flipped:
        for i in range(length(normal.array)):
            normal.array[i] = -normal.array[i]
        normal.needsUpdate = True
    return geo

def normalizeGeometryForBatch(src):
    geo = get(T, "BufferGeometry")()
    count = src.attributes.position.count
    geo.setAttribute("position", src.attributes.position.clone())
    geo.setAttribute("normal", (get(T, "Float32BufferAttribute")(Float32Array(count * 3),
        3) if nil(src.attributes.normal) else src.attributes.normal).clone())
    geo.setAttribute("uv", (get(T, "Float32BufferAttribute")(Float32Array(count * 2),
        2) if nil(src.attributes.uv) else src.attributes.uv).clone())
    if truthy(src.index):
        geo.setIndex(src.index.clone())
    else:
        idxArr = Uint32Array(count) if count > 65535 else Uint16Array(count)
        for i in irange(count):
            idxArr[i] = i
        geo.setIndex(get(T, "BufferAttribute")(idxArr, 1))
    if not truthy(src.attributes.normal):
        geo.computeVertexNormals()
    return geo

def box3ToPlain(bb):
    if not bb:
        return None
    return Obj(min=[bb.min.x, bb.min.y, bb.min.z], max=[bb.max.x, bb.max.y, bb.max.z])

def isDescendantOrSelf(obj, ancestor):
    p = obj
    while p:
        if p == ancestor:
            return True
        p = p.parent
    return False

def extractSourceOwnership(mesh):
    owner = None
    ownerId = None
    ownerKind = None
    tagIds = []
    ancestorNames = []
    seenTags = Set()

    def pushTag(id):
        if id and not seenTags.has(id):
            seenTags.add(id)
            tagIds.append(id)

    p = mesh
    while p:
        if truthy(p.name):
            ancestorNames.append(p.name)
        nx = get(p.userData, "nx")
        if get(get(nx, "focal"), "id"):
            pushTag(nx.focal.id)
        if get(get(nx, "head"), "id"):
            pushTag(nx.head.id)
        if get(get(nx, "prop"), "id"):
            owner = p
            ownerId = nx.prop.id
            ownerKind = "prop"
            pushTag(ownerId)
            break
        if get(get(nx, "furniture"), "id"):
            owner = p
            ownerId = nx.furniture.id
            ownerKind = "furniture"
            pushTag(ownerId)
            break
        if get(p.userData, "nxFigure"):
            owner = p
            ownerId = p.name if truthy(p.name) else "figure"
            ownerKind = "figure"
            pushTag(ownerId)
            break
        if isinstance(get(nx, "surfaces"), list):
            for i in range(length(nx.surfaces)):
                pushTag(get(at(nx.surfaces, i), "id"))
        p = p.parent

    return Obj(sourceName=mesh.name if truthy(mesh.name) else "", owner=owner, ownerId=ownerId, ownerKind=ownerKind,
        tagId=ownerId, tagIds=tagIds, ancestorNames=ancestorNames, noOcclude=bool(get(mesh.userData, "nxNoOcclude")),
        noFrame=bool(get(mesh.userData, "nxNoFrame")), noCollide=bool(get(mesh.userData, "nxNoCollide")))

def summarizeBucketOwnership(ownershipList, root, sourceSet):
    owners = []
    seenOwners = Set()
    tagIds = []
    seenTags = Set()
    hasUnowned = False

    def pushTag(id):
        if id and not seenTags.has(id):
            seenTags.add(id)
            tagIds.append(id)

    for i in range(len(ownershipList)):
        info = ownershipList[i]
        if info.owner:
            if not seenOwners.has(info.owner):
                seenOwners.add(info.owner)
                owners.append(info.owner)
            for j in irange(length(info.tagIds)):
                pushTag(info.tagIds[j])
        else:
            hasUnowned = True
            if not seenOwners.has(None):
                seenOwners.add(None)
                owners.append(None)
            if length(info.tagIds) > 0:
                for j in irange(length(info.tagIds)):
                    pushTag(info.tagIds[j])
            else:
                pushTag(info.sourceName or "__unowned__")

    singleOwner = owners[0] if not hasUnowned and len(owners) == 1 else None
    attachTarget = singleOwner if singleOwner and not sourceSet.has(singleOwner) and isDescendantOrSelf(singleOwner,
        root) else root

    return Obj(owners=owners, tagIds=tagIds, hasUnowned=hasUnowned, singleOwner=singleOwner, attachTarget=attachTarget)

def collectBatchCandidates(root):
    root.updateMatrixWorld(True)
    buckets = Map()
    sources = []
    rigid = []
    def visit(o, *_):
        if o != root and o.userData.nxDynamic:
            rigid.append(o)
            return
        if get(o, "isMesh") and not get(o, "isBatchedMesh") and not get(o,
                "isInstancedMesh") and not o.userData.nxNoBake and not o.userData.nxBaked:
            mat = o.material
            if truthy(mat) and not isinstance(mat, list) and get(get(o.geometry, "attributes"), "position"):
                key = f"{text(get(mat, "uuid"))}|{1 if o.castShadow else 0}{1 if o.receiveShadow else 0}{1 if o.userData.nxNoOcclude else 0}{1 if o.userData.nxNoFrame else 0}"
                if not buckets.has(key):
                    buckets.set(key, [])
                buckets.get(key).append(o)
                sources.append(o)
        for child in [*o.children]:
            visit(child)
    visit(root)
    return Obj(buckets=buckets, sources=sources, rigid=rigid)

def copySemanticUserData(src, dst):
    for k, v in entries(src or Obj()):
        if k == "nxSolid" or k == "nxBaked" or k == "nxBatched" or k == "nxNoBake":
            continue
        dst[k] = v

def replaceSourcesWithStubs(sources):
    stubMap = Map()
    for o in sources:
        parent = o.parent
        if not parent:
            continue
        keepStub = bool(length(o.children) or get(o.userData, "nx") or get(o.userData, "nxFigure"))
        if keepStub:
            stub = get(T, "Group")()
            stub.name = o.name
            stub.position.copy(o.position)
            stub.quaternion.copy(o.quaternion)
            stub.scale.copy(o.scale)
            copySemanticUserData(o.userData, stub.userData)
            for child in [*o.children]:
                stub.add(child)
            parent.add(stub)
            stubMap.set(o, stub)
        parent.remove(o)
        o.geometry.dispose()
    return stubMap

def remapReplacedOwners(meshes, stubMap):
    if not stubMap or stubMap.size == 0:
        return
    def resolveOwner(o, *_):
        return stubMap.get(o) if o and stubMap.has(o) else o
    for i in range(len(meshes)):
        m = meshes[i]
        if isinstance(m.userData.nxSourceOwners, list):
            m.userData.nxSourceOwners = [resolveOwner(v) for v in m.userData.nxSourceOwners]
        if m.userData.nxSingleOwner:
            m.userData.nxSingleOwner = resolveOwner(m.userData.nxSingleOwner)
        for list_ in [m.userData.nxSourcePieces, m.userData.nxBatchInstances, get(get(m.geometry, "userData"),
                "nxShells")]:
            if not isinstance(list_, list):
                continue
            for j in range(len(list_)):
                if get(at(list_, j), "owner"):
                    list_[j].owner = resolveOwner(list_[j].owner)

def bakeStaticGroup(root, opts=undefined, *_):
    """Tier-1 Static Batcher: merges static meshes per `(material, castShadow,
    receiveShadow, nxNoOcclude, nxNoFrame)` into merged `THREE.Mesh` objects,
    preserving child/semantic anchor stubs, single-owner parenting, and
    owner-aware `userData.nxSourceOwners` / `userData.nxSourceTagIds` /
    `geometry.userData.nxShells` metadata so closed-manifold and spatial audits
    accurately resolve every individual source solid.
    """
    opts = default(opts, Obj())
    recursive = opts.recursive
    if recursive is undefined:
        recursive = True
    src = collectBatchCandidates(root)
    buckets, sources, rigid = src.buckets, src.sources, src.rigid
    sourceSet = Set(sources)
    created = []
    merged = 0

    for list_ in buckets.values():
        ownershipList = [extractSourceOwnership(o) for o in list_]
        summary = summarizeBucketOwnership(ownershipList, root, sourceSet)
        targetInverse = get(T, "Matrix4")().copy(summary.attachTarget.matrixWorld).invert()

        parts = []
        shells = []
        indexCursor = 0
        vertexCursor = 0

        for i in range(len(list_)):
            o = list_[i]
            ownership = ownershipList[i]
            geo = normalizeGeometryForBatch(o.geometry)
            geo.computeBoundingBox()
            localBounds = box3ToPlain(geo.boundingBox)

            local = get(T, "Matrix4")().multiplyMatrices(targetInverse, o.matrixWorld)
            geo.applyMatrix4(local)
            if local.determinant() < 0:
                # applyMatrix4 already transforms normals by the inverse-transpose normal matrix
                # (preserving outward orientation under reflection); only triangle winding flips.
                flipWinding(geo)
            geo.computeBoundingBox()
            bounds = box3ToPlain(geo.boundingBox)
            vertexCount = geo.attributes.position.count
            indexCount = geo.index.count

            shells.append(Obj(index=i, name=ownership.sourceName, start=indexCursor, count=indexCount,
                vertexStart=vertexCursor, vertexCount=vertexCount, solid=bool(o.userData.nxSolid),
                open=o.userData.nxOpen or None, owner=ownership.owner, ownerId=ownership.ownerId,
                ownerKind=ownership.ownerKind, tagId=ownership.tagId, tagIds=ownership.tagIds,
                ancestorNames=ownership.ancestorNames, noOcclude=ownership.noOcclude, noFrame=ownership.noFrame,
                noCollide=ownership.noCollide, localBounds=localBounds, bounds=bounds, matrix=local.clone(),
                matrixElements=list(local.elements)))
            indexCursor += indexCount
            vertexCursor += vertexCount
            parts.append(geo)

        geometry = parts[0] if len(parts) == 1 else T.mergeGeometries(parts, False)
        if not geometry:
            raise Error("bakeStaticGroup: mergeGeometries failed")
        geometry.userData.nxShells = shells
        geometry.computeBoundingBox()
        geometry.computeBoundingSphere()

        first = list_[0]
        out = get(T, "Mesh")(geometry, first.material)
        out.castShadow = first.castShadow
        out.receiveShadow = first.receiveShadow
        out.userData.nxBaked = True
        out.userData.nxSourceOwners = summary.owners
        out.userData.nxSourceTagIds = summary.tagIds
        out.userData.nxSingleOwner = summary.singleOwner
        out.userData.nxHasUnownedSources = summary.hasUnowned
        out.userData.nxSourcePieces = shells
        if first.userData.nxNoOcclude:
            out.userData.nxNoOcclude = True
        if first.userData.nxNoFrame:
            out.userData.nxNoFrame = True
        out.name = f"baked.{text(first.material.name if truthy(first.material.name) else "material")}"
        summary.attachTarget.add(out)
        created.append(out)
        merged += 1

    stubMap = replaceSourcesWithStubs(sources)
    remapReplacedOwners(created, stubMap)
    root.updateMatrixWorld(True)

    total = Obj(mode="merged", sourceMeshes=length(sources), bakedMeshes=merged)
    if recursive:
        for body in rigid:
            inner = bakeStaticGroup(body, Obj(recursive=recursive))
            total.sourceMeshes += inner.sourceMeshes
            total.bakedMeshes += inner.bakedMeshes
    return total

def supportsMultiDrawBatching(renderer=None):
    """Checks whether `THREE.BatchedMesh` + `WEBGL_multi_draw` are available.
    When `renderer` is omitted (headless CPU scene construction), availability
    depends solely on `THREE.BatchedMesh` being present.
    """
    if not callable(get(T, "BatchedMesh")):
        return False
    if not renderer:
        return True
    gl = call(renderer.getContext)
    if not gl or not callable(get(gl, "getExtension")):
        return False
    return bool(gl.getExtension("WEBGL_multi_draw"))

def createBatchedStaticGroup(root, opts=undefined, *_):
    """Tier-2 Apple Silicon Multi-Draw Static Batcher (`THREE.BatchedMesh` via
    `WEBGL_multi_draw`, with graceful `bakeStaticGroup` / `mergeGeometries`
    fallback whenever `WEBGL_multi_draw` or `THREE.BatchedMesh` is absent).

    Groups static meshes per `(material, castShadow, receiveShadow, nxNoOcclude,
    nxNoFrame)` into a single multi-draw `THREE.BatchedMesh` with per-object
    frustum culling and per-instance visibility/matrix handles, preserving
    owner-aware `userData.nxSourceOwners`, `userData.nxSourceTagIds`,
    `userData.nxBatchInstances`, and `geometry.userData.nxShells` metadata.
    """
    renderer, recursive, perObjectFrustumCulled, sortObjects, forceMerge = fields(opts, renderer=None, recursive=True,
        perObjectFrustumCulled=True, sortObjects=False, forceMerge=False)
    if forceMerge or not supportsMultiDrawBatching(renderer):
        fallback = bakeStaticGroup(root, Obj(recursive=recursive))
        return merge(fallback, mode="merged_fallback", batchedMeshes=0, instances=0)

    src = collectBatchCandidates(root)
    buckets, sources, rigid = src.buckets, src.sources, src.rigid
    sourceSet = Set(sources)
    identity = get(T, "Matrix4")()
    created = []
    batchedMeshes = 0
    totalInstances = 0

    try:
        for list_ in buckets.values():
            ownershipList = [extractSourceOwnership(o) for o in list_]
            summary = summarizeBucketOwnership(ownershipList, root, sourceSet)
            targetInverse = get(T, "Matrix4")().copy(summary.attachTarget.matrixWorld).invert()

            prepared = []
            totalVerts = 0
            totalIndices = 0

            for i in range(len(list_)):
                o = list_[i]
                ownership = ownershipList[i]
                geo = normalizeGeometryForBatch(o.geometry)
                local = get(T, "Matrix4")().multiplyMatrices(targetInverse, o.matrixWorld)
                instMatrix = local
                if local.determinant() < 0:
                    # Bake mirrored transforms into geometry so front-face winding stays outward.
                    # applyMatrix4 already transforms normals via the inverse-transpose normal matrix.
                    geo.applyMatrix4(local)
                    flipWinding(geo)
                    instMatrix = identity
                geo.computeBoundingBox()
                geo.computeBoundingSphere()
                localBounds = box3ToPlain(geo.boundingBox)
                instBB = geo.boundingBox.clone().applyMatrix4(instMatrix) if geo.boundingBox else None
                bounds = box3ToPlain(instBB)

                totalVerts += geo.attributes.position.count
                totalIndices += geo.index.count
                prepared.append(Obj(source=o, ownership=ownership, geo=geo, matrix=instMatrix, localBounds=localBounds,
                    bounds=bounds, solid=bool(o.userData.nxSolid), open=o.userData.nxOpen or None))

            first = list_[0]
            batch = get(T, "BatchedMesh")(max(1, len(prepared)), max(1, totalVerts), max(1, totalIndices),
                first.material)
            batch.castShadow = first.castShadow
            batch.receiveShadow = first.receiveShadow
            batch.perObjectFrustumCulled = perObjectFrustumCulled
            batch.sortObjects = sortObjects
            get(batch, "userData").nxBaked = True
            get(batch, "userData").nxBatched = True
            get(batch, "userData").nxSourceOwners = summary.owners
            get(batch, "userData").nxSourceTagIds = summary.tagIds
            get(batch, "userData").nxSingleOwner = summary.singleOwner
            get(batch, "userData").nxHasUnownedSources = summary.hasUnowned
            if first.userData.nxNoOcclude:
                get(batch, "userData").nxNoOcclude = True
            if first.userData.nxNoFrame:
                get(batch, "userData").nxNoFrame = True
            batch.name = f"batched.{text(first.material.name if truthy(first.material.name) else "material")}"

            instances = []
            shells = []
            indexCursor = 0
            vertexCursor = 0

            for item in prepared:
                geometryId = batch.addGeometry(item.geo)
                instanceId = batch.addInstance(geometryId)
                batch.setMatrixAt(instanceId, item.matrix)
                range_ = batch.getGeometryRangeAt(geometryId) if callable(get(batch, "getGeometryRangeAt")) else None
                start = range_.start if range_ else indexCursor
                count = range_.count if range_ else item.geo.index.count
                vertexStart = range_.vertexStart if range_ else vertexCursor
                vertexCount = range_.vertexCount if range_ else item.geo.attributes.position.count
                matrixClone = item.matrix.clone()
                matrixElements = list(matrixClone.elements)

                record = Obj(name=item.ownership.sourceName, geometryId=geometryId, instanceId=instanceId, start=start,
                    count=count, vertexStart=vertexStart, vertexCount=vertexCount, solid=item.solid, open=item.open,
                    owner=item.ownership.owner, ownerId=item.ownership.ownerId, ownerKind=item.ownership.ownerKind,
                    tagId=item.ownership.tagId, tagIds=item.ownership.tagIds,
                    ancestorNames=item.ownership.ancestorNames, noOcclude=item.ownership.noOcclude,
                    noFrame=item.ownership.noFrame, noCollide=item.ownership.noCollide, localBounds=item.localBounds,
                    bounds=item.bounds, matrix=matrixClone, matrixElements=matrixElements)
                instances.append(record)
                shells.append(record)
                indexCursor += item.geo.index.count
                vertexCursor += item.geo.attributes.position.count
                item.geo.dispose()
                totalInstances += 1

            batch.computeBoundingBox()
            batch.computeBoundingSphere()
            get(batch, "userData").nxBatchInstances = instances
            get(batch, "geometry").userData.nxShells = shells
            summary.attachTarget.add(batch)
            created.append(batch)
            batchedMeshes += 1
    except Exception:
        for b in created:
            undefined if nil(b.parent) else b.parent.remove(b)
            call(b.dispose)
        # Graceful fallback to standard mergeGeometries if a runtime lacks full BatchedMesh support.
        fallback = bakeStaticGroup(root, Obj(recursive=recursive))
        return merge(fallback, mode="merged_fallback", batchedMeshes=0, instances=0)

    stubMap = replaceSourcesWithStubs(sources)
    remapReplacedOwners(created, stubMap)
    root.updateMatrixWorld(True)

    total = Obj(mode="batched", sourceMeshes=length(sources), bakedMeshes=batchedMeshes, batchedMeshes=batchedMeshes,
        instances=totalInstances)

    if recursive:
        for body in rigid:
            inner = createBatchedStaticGroup(body, Obj(renderer=renderer, recursive=recursive,
                perObjectFrustumCulled=perObjectFrustumCulled, sortObjects=sortObjects, forceMerge=forceMerge))
            total.sourceMeshes += inner.sourceMeshes
            total.bakedMeshes += inner.bakedMeshes
            total.batchedMeshes += inner.batchedMeshes
            total.instances += inner.instances

    return total

# Metre-scaled deterministic DataTexture builder (bit-identical in Node.js and WebGL2).
def grain(x, y, seed, amp):
    return (hash2(x, y, seed) - 0.5) * amp

def woodGrain(seed=undefined, plankW=undefined, contrast=undefined):
    if plankW is undefined:
        plankW = 0
    if contrast is undefined:
        contrast = 1
    def fn(x, y, w, h, *_):
        u = div(x, w)
        v = div(y, h)
        fibre = (smoothNoise2(u, v, 3, 56, seed) - 0.5) * 22 * contrast
        figure = (smoothNoise2(u + 0.11 * sin(tau * v), v, 2, 9, seed + 7) - 0.5) * 12 * contrast
        d = fibre + figure + grain(x, y, seed + 13, 3)
        if plankW > 0:
            lane = math.floor(v * plankW)
            lv = rem(v * plankW, 1)
            shifted = rem(u + hash2(lane, 3, seed + 31) * 0.7, 1)
            d += (hash2(lane, 0, seed + 19) - 0.5) * 9
            if lv < 0.035 or shifted < 0.006:
                d -= 20
        return d
    return fn

def woodRelief(*pattern):
    pattern = list(pattern)
    sample = woodGrain(*pattern)
    return lambda x=undefined, y=undefined, w=undefined, h=undefined, *_: clamp(0.55 + sample(x, y, w, h) / 48)

BONDS = Obj(ashlar=[2, 4, 0.5, 0.012, 0.024], brick=[2, 8, 0.5, 0.022, 0.07], tile=[2, 2, 0, 0.012, 0.012])

def bondAt(u, v, item):
    cols, rows, bond, jointU, jointV = take(item, 5)
    row = math.floor(v * rows)
    lv = rem(v * rows, 1)
    su = rem(u * cols + rem(row, 2) * bond, cols)
    lu = rem(su, 1)
    mortar = lv < jointV or lv > 1 - jointV or lu < jointU or lu > 1 - jointU
    return Obj(row=row, col=math.floor(su), mortar=mortar)

def copperPatina(u, v):
    return ease(0.62, 0.86, smoothNoise2(u, v, 4, 4, 283))

# Extended timber and stone, one texture per call; every base colour leans on the theme palette
# just enough to sit in the scene while the species stays recognisable.
def bamboo(P=undefined, *_):
    base = mix3([192, 160, 108], hexRGB(P.ash), 0.18)
    fibre = wood(base, 431, 0, 0.55)
    def fn(x, y, w, h):
        u = div(x, w)
        node = -46 if u < 0.018 else 12 if u < 0.05 else 0
        return add3(fibre(x, y, w, h), node)
    return dataTexture(128, 64, fn, Obj(tile=[0.3, 0.12]))

def marble(P=undefined, *_):
    base = mix3([222, 218, 210], hexRGB(P.ash), 0.2)
    vein = mix3([128, 126, 126], hexRGB(P.coal), 0.25)
    def fn(x, y, w, h):
        u = div(x, w)
        v = div(y, h)
        # Two folded waves of whole-number frequency, bent by noise, tile without a seam.
        bend = 2.6 * (smoothNoise2(u, v, 3, 3, 433) - 0.5) + 1.1 * (smoothNoise2(u, v, 10, 10, 439) - 0.5)
        main = 1 - abs(sin(pi * (u + 2 * v) + bend))
        fine = 1 - abs(sin(pi * (2 * u - v) - 1.2 * bend + 1))
        strength = ease(0.72, 1, main) * smoothNoise2(u, v, 4, 4, 443) + 0.35 * ease(0.93, 1, fine)
        cloud = (smoothNoise2(u, v, 6, 6, 449) - 0.5) * 10
        return add3(mix3(base, vein, clamp(strength, 0, 1)), cloud + grain(x, y, 457, 2))
    return dataTexture(128, 128, fn, Obj(tile=[0.8, 0.8]))
STOCK_TEXTURES = freeze_data(Obj(mahogany=lambda P=undefined, *_: dataTexture(128, 128, wood(mix3([106, 54, 38],
    hexRGB(P.recess), 0.14), 401), Obj(tile=[0.9, 0.45])), ebony=lambda P=undefined, *_: dataTexture(128, 128,
    wood(mix3([34, 28, 25], hexRGB(P.recess), 0.08), 409, 0, 0.45), Obj(tile=[0.9, 0.45])), pine=lambda P=undefined,
    *_: dataTexture(128, 128, wood(mix3([182, 146, 100], hexRGB(P.ash), 0.22), 419, 0, 0.85), Obj(tile=[0.9, 0.3])), 
# The culm runs along u: straight fibre with one dark node ring per 0.3 m tile.
bamboo=bamboo, marble=marble))

# Relief in metres over one UV tile. Reuse the albedo's grain, joints and weave.
RELIEF = Obj(oak=[0.0015, woodRelief(101)], walnut=[0.001, woodRelief(127)], floorboard=[0.003, woodRelief(149, 4,
    0.8)], mahogany=[0.0008, woodRelief(401)], ebony=[0.0006, woodRelief(409, 0, 0.45)], pine=[0.0014, woodRelief(419,
    0, 0.85)], stainless=[0.00018, lambda x=undefined, y=undefined, *_: hash2(i32(x) >> 3, y, 269)], brass=[0.00025,
    lambda x=undefined, y=undefined, *_: hash2(i32(x) >> 2, y, 281)], woolTwill=[0.00032, lambda x=undefined,
    y=undefined, *_: 0.84 if rem(x + y, 4) < 2 else 0.16], linen=[0.00019, lambda x=undefined, y=undefined,
    *_: 0.5 + 0.45 * sin((x + y) * pi / 2) * (1 if truthy(rem(x, 2)) else -1)], leather=[0.0007, lambda x=undefined,
    y=undefined, w=undefined, h=undefined, *_: smoothNoise2(div(x, w), div(y, h), 18, 18, 317)])

# Centred derivatives wrap around the tile. Account for non-square texels.
def reliefNormals(height, w, h, tile, *_):
    def fn(x, y, *_):
        dx = at(height, y * w + rem(x + w - 1, w)) - height[y * w + rem(x + 1, w)]
        dy = at(height, rem(y + h - 1, h) * w + x) - height[rem(y + 1, h) * w + x]
        nx = div(dx * w, 2 * tile[0])
        ny = div(dy * h, 2 * tile[1])
        scale = 127.5 / math.sqrt(nx * nx + ny * ny + 1)
        return [127.5 + nx * scale, 127.5 + ny * scale, 127.5 + scale]
    return dataTexture(w, h, fn, Obj(tile=tile, srgb=False))

def craftedMaps(name, palette):
    src = CRAFTED_SURFACES[name]
    tile = src.tile
    w, h = take(src.pixels, 2)
    sample = src.sample
    accent = src.accent
    color = hexRGB(PBR_FINISHES[name].color)
    tint = hexRGB(palette.coal)
    base = mix3(color, tint, 0.04 if name == "flutedGlass" else 0.12)
    second = accent and mix3(hexRGB(accent), tint, 0.12)
    height = Float32Array(w * h)
    channels = Float32Array(w * h * 3)
    # Use one periodic field for pigment, relief, and optical channels.
    def fn(x, y, *_):
        point = sample(div(x + 0.5, w), div(y + 0.5, h))
        i = y * w + x
        height[i] = point.relief * 0.001
        channels[i * 3] = default(point.ao, 1)
        channels[i * 3 + 1] = point.rough
        channels[i * 3 + 2] = default(point.metal, 0)
        pigment = mix3(base, second, point.accent) if truthy(second) else base
        speckle = 0 if name == "flutedGlass" else grain(x, y, 883, 4)
        return add3(pigment, point.tone + speckle)
    map = dataTexture(w, h, fn, Obj(tile=tile))
    def fn_2(x, y, *_):
        k = 3 * (y * w + x)
        return [255 * channels[k], 255 * channels[k + 1], 255 * channels[k + 2]]
    packed = dataTexture(w, h, fn_2, Obj(tile=tile, srgb=False))
    return Obj(map=map, normalMap=reliefNormals(height, w, h, tile), ormMap=packed)

# Slots stay assignable so scenes can substitute their own map or material before first use.
def lazySlot(target, key, make, enumerable=False):
    def settle(value=undefined, *_):
        return define_property(target, key, Obj(value=value, enumerable=True, configurable=True, writable=True))
    define_property(target, key, Obj(configurable=True, enumerable=enumerable, get=lambda *_: settle(make())[key],
        set=settle))

def finishMaps(name, map, tex):
    src = map.image
    w, h = src.width, src.height
    tile = [div(1, map.repeat.x), div(1, map.repeat.y)]
    def data(fill):
        return dataTexture(w, h, fill, Obj(tile=tile, srgb=False))
    src_2 = PBR_FINISHES[name]
    roughness, metalness = src_2.roughness, src_2.metalness
    if name == "wetSlate":
        return Obj(roughnessMap=tex.wetSlateRough, clearcoatMap=tex.wetSlateRough)
    if name == "copper":
        # Oxide is rougher than the conductor below it and reflects as a dielectric.
        def fn(x, y, *_):
            oxide = copperPatina(div(x, w), div(y, h))
            return [255, 255 * lerp(roughness, 0.78, oxide), 255 * (1 - oxide)]
        tex.copperORM = data(fn)
        return Obj(roughnessMap=tex.copperORM, metalnessMap=tex.copperORM)
    bond = at(BONDS, name)
    if not bond and not at(RELIEF, name):
        return Obj()
    depth, sample = take([0.002 if name == "tile" else 0.006] if bond else RELIEF[name], 2)
    height = Float32Array(w * h)
    def fn_2(x, y, *_):
        joint = bond and bondAt(div(x, w), div(y, h), bond).mortar
        level = (0 if joint else 0.9 + grain(x, y, 463, 0.16)) if bond else sample(x, y, w, h)
        height[y * w + x] = level * depth
        r = 0.94 if joint else roughness + (0.5 - level) * 0.16
        return [0 if joint else 255, 255 * r, 255 * metalness]
    packed = data(fn_2)
    normal = reliefNormals(height, w, h, tile)
    tex[f"{text(name)}Normal"] = normal
    tex[f"{text(name)}ORM"] = packed
    maps = Obj(normalMap=normal, roughnessMap=packed)
    if bond:
        maps.aoMap = packed
        maps.aoMapIntensity = 0.25
    if name == "tile":
        maps.clearcoatMap = packed
    return maps

def createAtelier(themeOrId=undefined, opts=undefined):
    """Creates a theme-driven PBR material and watertight geometry atelier.

    @param {string|object} [themeOrId] - Registered theme id (`'night_study'`,
      `'archival_paper'`) or a validated theme object from `../themes/index.js`.
    @param {{ pbr?: boolean }} [options] - Use physical finishes on catalogue materials.
    """
    if themeOrId is undefined:
        themeOrId = undefined
    opts = default(opts, Obj())
    pbr = opts.pbr
    if pbr is undefined:
        pbr = False
    if not isinstance(pbr, bool):
        raise JsTypeError("Expected a boolean pbr option")
    theme = resolveTheme(themeOrId)
    pal = theme.palette
    accents = theme.accents or Obj()

    P = freeze_data(Obj(canvas=pal.ground, raised=pal.surfaceRaised, recess=pal.recess, coal=pal.shaded, ash=pal.lit,
        ink=pal.ink, peak=pal.peak, blue=pal.accent, blueShade=pal.accentShade, ember=default(get(get(theme.swatches,
        "ember"), "lit") if nil(got := get(accents.ember, "lit")) else got, "#D98A4E"),
        brass=default(get(get(theme.swatches, "brass"), "lit") if nil(got_2 := get(accents.brass, "lit")) else got_2,
        "#C4A46B"), parchment=default(get(get(theme.swatches, "parchment"), "lit")
        if nil(got_3 := get(accents.parchment, "lit")) else got_3, "#CFC7B8"), aoTarget=default(pal.contactAo,
        "#090807")))

    tex = buildTextures(P, pbr)
    materialInterner = createMaterialInterner()
    def blend(a, b, t, *_):
        return get(T, "Color")(a).lerp(get(T, "Color")(b), t)
    def mat(color=undefined, roughness=undefined, metalness=undefined, opts=undefined, *_):
        if roughness is undefined:
            roughness = 0.68
        if metalness is undefined:
            metalness = 0.02
        if opts is undefined:
            opts = Obj()
        def fn(*_):
            def fn():
                _u = opts.unique
                _s = opts.shared
                rest = omit(opts, "unique", "shared")
                return rest
            cleanOpts = fn() if opts and (has_own(opts, "unique") or has_own(opts, "shared")) else opts
            return get(T, "MeshStandardMaterial")(merge(Obj(color=color, roughness=roughness, metalness=metalness),
                cleanOpts))
        return materialInterner.getOrCreate(color, roughness, metalness, opts, fn)
    def mapped(map, roughness, metalness=undefined, opts=undefined, *_):
        if metalness is undefined:
            metalness = 0.02
        if opts is undefined:
            opts = Obj()
        return mat("#FFFFFF", roughness, metalness, merge(Obj(map=map), opts))
    def solidFinish(name, *legacy):
        legacy = list(legacy)
        return createPBRMaterial(name) if pbr else mat(*legacy)
    def mappedFinish(name, roughness, metalness=undefined, opts=undefined, map=undefined):
        if map is undefined:
            map = tex[name]
        return createPBRMaterial(name, merge(Obj(map=map), finishMaps(name, map, tex))) if pbr else mapped(map,
            roughness, metalness, opts)

    # Strict theme swatch lookup — throws RangeError on unknown swatch keys.
    def swatch(name, opts_2=undefined, *_):
        roughness, metalness, shaded, opts = fields(opts_2, roughness=0.74, metalness=0.02, shaded=False, opts=Obj())
        pair = resolveSwatch(theme, name)
        matName = f"swatch.{text(name)}{".shaded" if shaded else ""}"
        out = mat(pair.shaded if shaded else pair.lit, roughness, metalness, merge(Obj(name=matName), opts))
        if not truthy(out.name):
            out.name = matName
        return out

    m = Obj(
# Neutral ladder & primary accent
coal=mat(P.coal, 0.74), ash=mat(P.ash, 0.66, 0.03), ink=mat(P.ink, 0.62), night=mat(P.canvas, 0.5,
    0.04), suit=mat(P.raised, 0.78), recess=mat(P.recess, 0.6), slate=mat(blend(P.coal, P.blueShade, 0.18), 0.72,
    0.04), ironGall=mat(P.blue, 0.55, 0.04), ironGallDeep=mat(P.blueShade, 0.6, 0.04), 
# Timber
oak=mappedFinish("oak", 0.56), walnut=mappedFinish("walnut", 0.5, 0.03), floorboard=mappedFinish("floorboard",
    0.58), wainscot=mapped(tex.wainscot, 0.5, 0.03), bark=mapped(tex.bark, 0.9, 0), 
# Masonry & floors
ashlar=mappedFinish("ashlar", 0.86, 0), brick=mappedFinish("brick", 0.88, 0), tile=mappedFinish("tile", 0.62,
    0.02), sandstone=mapped(tex.sandstone, 0.9, 0), terrazzo=mapped(tex.terrazzo, 0.48,
    0.04), plaster=mapped(tex.plaster, 0.92, 0), slateBoard=mapped(tex.slateBoard, 0.86,
    0), wetSlate=mappedFinish("wetSlate", 1.0, 0.02, Obj(roughnessMap=tex.wetSlateRough)), plinthSlab=mat(P.raised,
    0.72, 0.04), plinthTrim=mat(blend(P.coal, P.ash, 0.12), 0.44, 0.48), 
# Metals
steel=solidFinish("steel", "#9B958B", 0.4, 0.6), stainless=mappedFinish("stainless", 0.42, 0.64, Obj(color="#C8C2B8"),
    tex.brushedSteel), chrome=solidFinish("chrome", "#B4AFA5", 0.3, 0.78), bronzeDark=solidFinish("bronzeDark",
    "#5A4938", 0.36, 0.72), brass=mappedFinish("brass", 0.36, 0.58), gold=solidFinish("gold", P.brass, 0.32, 0.62,
    Obj(emissive=P.brass, emissiveIntensity=0.05)), copper=mappedFinish("copper", 0.36,
    0.48), castIron=solidFinish("castIron", "#232528", 0.54, 0.46), 
# Cloth, paper, leather, ceramic, botanical
woolTwill=mappedFinish("woolTwill", 0.88), linen=mappedFinish("linen", 0.86, 0), paper=mat(P.parchment, 0.8,
    0), ruledPaper=mapped(tex.ruledPaper, 0.82, 0), leather=mappedFinish("leather", 0.6,
    0.03), bookOxblood=mat("#6B3A2E", 0.84), bookSlate=mat(blend(P.coal, P.blueShade, 0.42),
    0.84), bookOlive=mat("#4D4A36", 0.84), pages=mat("#CFC3AA", 0.84, 0), porcelain=solidFinish("porcelain", "#D9D4CA",
    0.3, 0.03), velvet=solidFinish("velvet", "#3A2326", 0.92, 0), foliage=mapped(tex.foliage, 0.94,
    0), clay=mat("#8A6A52", 0.9, 0), wax=mat("#CDBE9E", 0.5, 0), 
# Emitters remain restrained; the display highlight shoulder caps output <= 243 sRGB.
ember=mat(P.ember, 0.4, 0, Obj(emissive=P.ember, emissiveIntensity=0.85)), amber=mat(P.ember, 0.36, 0.12,
    Obj(emissive=P.ember, emissiveIntensity=0.42)), lampGlass=mat("#5C7A5E", 0.34, 0.05, Obj(emissive="#6E8B63",
    emissiveIntensity=0.3)), gasGlow=mat("#E8D2A0", 0.4, 0, Obj(emissive="#DDB877", emissiveIntensity=0.7)), 
# Optically quiet glazing (depthWrite disabled so interior geometry stays visible).
nightGlass=mat("#D8E3EC", 0.96, 0.0, Obj(transparent=True, opacity=0.045,
    depthWrite=False)), nightGlassFrost=mat("#FFFFFF", 0.96, 0.0, Obj(transparent=True, opacity=0.6, depthWrite=False,
    map=tex.nightGlass)), fresnelGlass=mat("#BFD3E2", 0.3, 0.1, Obj(transparent=True, opacity=0.12,
    depthWrite=False)), clearGlass=mat("#D6D2CA", 0.2, 0.16, Obj(transparent=True, opacity=0.3,
    depthWrite=False)), mirror=mat(blend(P.recess, P.blue, 0.14), 0.24, 0.54), ink2=mat("#1A1716", 0.24,
    0.08), coffee=mat("#1A0F09", 0.2, 0.06))
    for name, material in entries(m):
        material.name = name

    def timber(name, roughness=undefined, metalness=0.02):
        tex[name] = STOCK_TEXTURES[name](P)
        return mappedFinish(name, roughness, metalness, Obj(name=name))
    # Refracting solid glass. `transparent` keeps it out of the shadow pass; opacity stays 1 because
    # transmission carries the see-through. Tag meshes `nxNoOcclude` where sight must pass.
    def pane(name, color, ior=undefined, transmission=undefined):
        return get(T, "MeshPhysicalMaterial")(Obj(name=name, color=color, roughness=0.03, metalness=0, ior=ior,
            transmission=transmission, thickness=0.004, transparent=True))
    # Extended stock is built on first use, so a scene that never asks for it pays nothing.
    stock = Obj(mahogany=lambda *_: timber("mahogany", 0.42, 0.03), ebony=lambda *_: timber("ebony", 0.3, 0.03),
        pine=lambda *_: timber("pine", 0.62), bamboo=lambda *_: timber("bamboo", 0.46),
        marble=lambda *_: timber("marble", 0.3), silver=lambda *_: solidFinish("silver", "#CBC8C1", 0.24, 0.8,
        Obj(name="silver")), rubber=lambda *_: mat(blend(P.recess, "#1F1E1D", 0.6), 0.88, 0, Obj(name="rubber")),
        plastic=lambda *_: mat(blend(P.ash, P.coal, 0.3), 0.5, 0, Obj(name="plastic")),
        plasticGloss=lambda *_: mat(blend(P.recess, P.coal, 0.35), 0.28, 0, Obj(name="plasticGloss")),
        opticalGlass=lambda *_: pane("opticalGlass", "#F3F6F4", 1.52, 0.92),
        crystalGlass=lambda *_: pane("crystalGlass", "#FAFAF8", 1.62, 0.89))
    for name, build in entries(stock):
        lazySlot(m, name, build, True)

    # Keep the original stock enumeration cheap, including for scenes that clone it.
    # Reading a crafted texture directly must work before the material is requested.
    for name_2 in keys(CRAFTED_SURFACES):
        maps = undefined
        def getMaps():
            nonlocal maps
            if nil(maps):
                maps = craftedMaps(name_2, P)
            return maps
        lazySlot(tex, name_2, lambda *_, getMaps=getMaps: getMaps().map)
        lazySlot(tex, text(name_2) + "Normal", lambda *_, getMaps=getMaps: getMaps().normalMap)
        lazySlot(tex, text(name_2) + "ORM", lambda *_, getMaps=getMaps: getMaps().ormMap)
        def fn(*_, name_2=name_2):
            map = at(tex, name_2)
            normalMap = at(tex, text(name_2) + "Normal")
            ormMap = at(tex, text(name_2) + "ORM")
            if pbr:
                return createPBRMaterial(name_2, merge(Obj(map=map, normalMap=normalMap, ormMap=ormMap,
                    aoMapIntensity=0.28), Obj(clearcoatMap=ormMap) if name_2 == "zellige" else Obj()))
            return mapped(map, 1, 1, merge(Obj(name=name_2, normalMap=normalMap, roughnessMap=ormMap,
                metalnessMap=ormMap, aoMap=ormMap, aoMapIntensity=0.28), Obj(transparent=True, opacity=0.33,
                depthWrite=False) if name_2 == "flutedGlass" else Obj()))
        lazySlot(m, name_2, fn)

    def V(*x):
        x = list(x)
        return get(T, "Vector3")(*x)

    def place(p=undefined, o=undefined, x=undefined, y=undefined, z=undefined, *_):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if p:
            p.add(o)
        o.position.set(x, y, z)
        return o

    def group(p=undefined, x=undefined, y=undefined, z=undefined, *_):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        return place(p, get(T, "Group")(), x, y, z)

    def anchor(p=undefined, name=undefined, x=undefined, y=undefined, z=undefined, *_):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        o = group(p, x, y, z)
        o.name = name
        return o

    def dynamic(p=undefined, name=undefined, x=undefined, y=undefined, z=undefined, *_):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        o = anchor(p, name, x, y, z)
        o.userData.nxDynamic = True
        return o

    def mesh(p, geo, material, x=undefined, y=undefined, z=undefined, *_):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        return place(p, get(T, "Mesh")(geo, material), x, y, z)

    def solid(o, *_):
        o.userData.nxSolid = True
        return o

    def boxGeometry(w, h, d):
        geo = get(T, "BoxGeometry")(w, h, d)
        uv = geo.attributes.uv
        faces = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]]
        for f in range(6):
            a, b = take(faces[f], 2)
            for k in range(4):
                i = f * 4 + k
                u = uv.getX(i) * a
                v = uv.getY(i) * b
                if a >= b:
                    uv.setXY(i, u, v)
                else:
                    uv.setXY(i, v, u)
        return geo

    def box(p=undefined, material=undefined, x=undefined, y=undefined, z=undefined, w=undefined, h=undefined,
            d=undefined, *_):
        if h is undefined:
            h = w
        if d is undefined:
            d = w
        return solid(mesh(p, boxGeometry(w, h, d), material, x, y, z))

    def boxOn(p, material, x, yBot, z, w, h, d, *_):
        return box(p, material, x, yBot + h / 2, z, w, h, d)

    # Beveled closed solid box with world-scale box-projected UVs (zero stretched wood/stone).
    def roundedBox(p=undefined, material=undefined, x=undefined, y=undefined, z=undefined, w=undefined, h=undefined,
            d=undefined, opts=undefined, *_):
        if h is undefined:
            h = w
        if d is undefined:
            d = w
        radius, segments, uvScale = fields(opts, radius=0.006, segments=3, uvScale=1.0)
        maxR = min(w, h, d) * 0.45
        r = min(radius, maxR)
        geo = get(T, "RoundedBoxGeometry")(w, h, d, segments, r) if get(T,
            "RoundedBoxGeometry") and r > 1e-5 else boxGeometry(w, h, d)
        applyBoxProjectedUVs(geo, uvScale)
        ensureOutward(geo)
        return solid(mesh(p, geo, material, x, y, z))

    def cyl(p=undefined, material=undefined, x=undefined, y=undefined, z=undefined, r=undefined, l=undefined,
            segs=undefined, rTop=undefined, *_):
        if segs is undefined:
            segs = 20
        if rTop is undefined:
            rTop = r
        geo = get(T, "CylinderGeometry")(rTop, r, l, segs)
        uv = geo.attributes.uv
        for i in irange(uv.count):
            uv.setXY(i, uv.getY(i) * l, uv.getX(i) * tau * r)
        return solid(mesh(p, geo, material, x, y, z))

    def cylOn(p=undefined, material=undefined, x=undefined, yBot=undefined, z=undefined, r=undefined, l=undefined,
            segs=undefined, rTop=undefined, *_):
        if segs is undefined:
            segs = 20
        if rTop is undefined:
            rTop = r
        return cyl(p, material, x, yBot + l / 2, z, r, l, segs, rTop)

    def egg(p=undefined, material=undefined, x=undefined, y=undefined, z=undefined, a=undefined, b=undefined,
            c=undefined, detail=undefined, *_):
        if b is undefined:
            b = a
        if c is undefined:
            c = a
        if detail is undefined:
            detail = 14
        geo = get(T, "SphereGeometry")(1, detail, max(6, iround(detail * 0.7)))
        geo.scale(a, b, c)
        return solid(mesh(p, geo, material, x, y, z))

    def span(o, a=undefined, b=undefined, *_):
        o.position.lerpVectors(a, b, 0.5)
        o.scale.y = max(1e-5, a.distanceTo(b))
        o.quaternion.setFromUnitVectors(V(0, 1, 0), b.clone().sub(a).normalize())
        return o

    def rod(p=undefined, material=undefined, a=undefined, b=undefined, r=undefined, segs=undefined, *_):
        if r is undefined:
            r = 0.012
        if segs is undefined:
            segs = 10
        va = V(*a)
        vb = V(*b)
        o = cyl(p, material, 0, 0, 0, r, va.distanceTo(vb), segs)
        o.position.lerpVectors(va, vb, 0.5)
        o.quaternion.setFromUnitVectors(V(0, 1, 0), vb.sub(va).normalize())
        return o

    # Watertight tube along a Catmull-Rom curve with flat fan caps.
    def pipe(p, material, points, r=undefined, radialSegs=undefined, closed=undefined, tubularSegs=undefined, *_):
        if r is undefined:
            r = 0.01
        if radialSegs is undefined:
            radialSegs = 8
        if closed is undefined:
            closed = False
        if tubularSegs is undefined:
            tubularSegs = 0
        curve = get(T, "CatmullRomCurve3")([V(*a) for a in points], closed)
        segs = tubularSegs or max(8, len(points) * 5)
        geo = get(T, "TubeGeometry")(curve, segs, r, radialSegs, closed)
        if not closed:
            pos = list(geo.attributes.position.array)
            nrm = list(geo.attributes.normal.array)
            uv = list(geo.attributes.uv.array)
            idx = list(geo.index.array)
            stride = radialSegs + 1
            for ringIdx, pt in [[0, curve.getPointAt(0)], [segs, curve.getPointAt(1)]]:
                centre = whole(len(pos) / 3)
                tan = curve.getTangentAt(0 if ringIdx == 0 else 1).multiplyScalar(-1 if ringIdx == 0 else 1)
                push(pos, pt.x, pt.y, pt.z)
                push(nrm, tan.x, tan.y, tan.z)
                push(uv, 0.5, 0.5)
                for j in irange(radialSegs):
                    a = ringIdx * stride + j
                    b = ringIdx * stride + j + 1
                    if ringIdx == 0:
                        push(idx, centre, a, b)
                    else:
                        push(idx, centre, b, a)
            geo.setAttribute("position", get(T, "Float32BufferAttribute")(pos, 3))
            geo.setAttribute("normal", get(T, "Float32BufferAttribute")(nrm, 3))
            geo.setAttribute("uv", get(T, "Float32BufferAttribute")(uv, 2))
            geo.setIndex(idx)
        ensureOutward(geo)
        return solid(mesh(p, geo, material))

    # Closed lathe: profile either closes on the revolution axis or returns to its first point.
    def lathe(p, material, profile=undefined, x=undefined, y=undefined, z=undefined, segs=undefined, *_):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if segs is undefined:
            segs = 28
        pts = [get(T, "Vector2")(max(0, r), py) for r, py, *_ in profile]
        first = pts[0]
        last = pts[len(pts) - 1]
        onAxis = first.x < 1e-6 and last.x < 1e-6
        loop = first.distanceTo(last) < 1e-6
        if not onAxis and not loop:
            raise RangeError("lathe profile must close on the axis or on itself")
        geo = get(T, "LatheGeometry")(pts, segs)
        ensureOutward(geo)
        return solid(mesh(p, geo, material, x, y, z))

    def turnHollow(p, material, outer, inner, x=undefined, y=undefined, z=undefined, segs=undefined, *_):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        if segs is undefined:
            segs = 28
        return lathe(p, material, [*outer, *inner], x, y, z, segs)

    def ring(p=undefined, material=undefined, x=undefined, y=undefined, z=undefined, r=undefined, t=undefined,
            segs=undefined, tubeSegs=undefined, *_):
        if t is undefined:
            t = 0.006
        if segs is undefined:
            segs = 24
        if tubeSegs is undefined:
            tubeSegs = 8
        o = solid(mesh(p, get(T, "TorusGeometry")(r, t, tubeSegs, segs), material, x, y, z))
        o.rotation.x = pi / 2
        return o

    def carve(p, material=undefined, shape=undefined, depth=undefined, bevel=undefined, x=undefined, y=undefined,
            z=undefined, *_):
        if bevel is undefined:
            bevel = 0.003
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        geo = get(T, "ExtrudeGeometry")(shape, Obj(depth=depth, bevelThickness=bevel, bevelSize=bevel, bevelSegments=2,
            curveSegments=14) if bevel > 0 else Obj(depth=depth, bevelEnabled=False, curveSegments=14))
        applyBoxProjectedUVs(geo, 1.0)
        ensureOutward(geo)
        return solid(mesh(p, geo, material, x, y, z))

    def extrudePlan(p, material, xzPoints, yBot, yTop, holes=undefined, *_):
        if holes is undefined:
            holes = []
        def toPath(pts, Ctor):
            s = Ctor()
            s.moveTo(pts[0][0], -pts[0][1])
            for i in range(1, len(pts)):
                s.lineTo(pts[i][0], -pts[i][1])
            s.closePath()
            return s
        def area(pts, *_):
            a = 0
            for i in range(len(pts)):
                pt = pts[i]
                q = pts[rem(i + 1, len(pts))]
                a += pt[0] * q[1] - q[0] * pt[1]
            return a
        shape = toPath(xzPoints, get(T, "Shape"))
        outer = sign(area(xzPoints))
        for hole in holes:
            shape.holes.append(toPath(reverse(slice_of(hole)) if sign(area(hole)) == outer else hole, get(T, "Path")))
        geo = get(T, "ExtrudeGeometry")(shape, Obj(depth=yTop - yBot, bevelEnabled=False, curveSegments=12))
        geo.rotateX(-pi / 2)
        applyBoxProjectedUVs(geo, 1.0)
        ensureOutward(geo)
        return solid(mesh(p, geo, material, 0, yBot, 0))

    def roundedSlab(p, material, x, yBot, z, width, height, depth, radius=undefined, *_):
        if radius is undefined:
            radius = 0.02
        hw = width / 2
        hd = depth / 2
        r = min(radius, hw * 0.9, hd * 0.9)
        s = get(T, "Shape")()
        s.moveTo(-hw + r, -hd)
        s.lineTo(hw - r, -hd)
        s.quadraticCurveTo(hw, -hd, hw, -hd + r)
        s.lineTo(hw, hd - r)
        s.quadraticCurveTo(hw, hd, hw - r, hd)
        s.lineTo(-hw + r, hd)
        s.quadraticCurveTo(-hw, hd, -hw, hd - r)
        s.lineTo(-hw, -hd + r)
        s.quadraticCurveTo(-hw, -hd, -hw + r, -hd)
        geo = get(T, "ExtrudeGeometry")(s, Obj(depth=height, bevelEnabled=False, curveSegments=8))
        geo.rotateX(-pi / 2)
        pos = geo.attributes.position
        uv = geo.attributes.uv
        long = width >= depth
        for i in irange(pos.count):
            a = pos.getX(i) if long else pos.getZ(i)
            b = pos.getZ(i) if long else pos.getX(i)
            uv.setXY(i, a, b + pos.getY(i))
        ensureOutward(geo)
        return solid(mesh(p, geo, material, x, yBot, z))

    def wallPanel(p, material, opts, *_):
        width, height, thickness, openings, x, y, z, yaw = fields(opts, width=undefined, height=undefined,
            thickness=undefined, openings=[], x=0, y=0, z=0, yaw=0)
        wall = group(p, x, y, z)
        wall.rotation.y = yaw
        def piece(pts, *_):
            shape = get(T, "Shape")()
            shape.moveTo(pts[0][0], pts[0][1])
            for i in range(1, len(pts)):
                shape.lineTo(pts[i][0], pts[i][1])
            shape.closePath()
            geo = get(T, "ExtrudeGeometry")(shape, Obj(depth=thickness, bevelEnabled=False))
            applyBoxProjectedUVs(geo, 1.0)
            ensureOutward(geo)
            return solid(mesh(wall, geo, material))
        def rect(x0, x1, y0=undefined, y1=undefined, *_):
            if x1 - x0 > 1e-6 and y1 - y0 > 1e-6:
                piece([[x0, y0], [x1, y0], [x1, y1], [x0, y1]])
        sorted_ = sort(slice_of(openings), lambda a, b: a.x - b.x)
        cursor = -width / 2
        for o in sorted_:
            x0 = o.x - o.w / 2
            x1 = o.x + o.w / 2
            top = min(height, o.y + o.h)
            if x0 < cursor - 1e-6 or x1 > width / 2 + 1e-6:
                raise RangeError("wallPanel: openings overlap or exceed wall width")
            rect(cursor, x0, 0, height)
            rect(x0, x1, 0, o.y)
            if truthy(o.arch):
                r = o.w / 2
                spring = top - r
                if top > height - 1e-6:
                    raise RangeError("wallPanel: an arched opening must stop below wall height")
                arc = []
                for i in range(1, 20):
                    arc.append([o.x - r * math.cos(i / 20 * pi), spring + r * math.sin(i / 20 * pi)])
                piece([[x0, spring], *arc, [x1, spring], [x1, height], [x0, height]])
            else:
                rect(x0, x1, top, height)
            cursor = x1
        rect(cursor, width / 2, 0, height)
        return wall

    def curvedArcSolid(p, material, opts, *_):
        cx, cz, rIn, rOut, yBot, yTop, t0, t1, segs = fields(opts, cx=0, cz=0, rIn=undefined, rOut=undefined, yBot=0,
            yTop=undefined, t0=0, t1=undefined, segs=48)
        if t1 is undefined:
            t1 = pi / 2
        verts = []
        uvs = []
        idx = []
        def pt(r, t, *_):
            return [cx - r * cos(t), cz + r * sin(t)]
        def quad(a=undefined, b=undefined, c=undefined, d=undefined, *_):
            base = whole(len(verts) / 3)
            verts.extend([*a, *b, *c, *d])
            uvs.extend([0, 0, 1, 0, 1, 1, 0, 1])
            idx.extend([base, base + 1, base + 2, base, base + 2, base + 3])
        for i in irange(segs):
            a0 = lerp(t0, t1, div(i, segs))
            a1 = lerp(t0, t1, div(i + 1, segs))
            ox0, oz0 = take(pt(rOut, a0), 2)
            ox1, oz1 = take(pt(rOut, a1), 2)
            ix0, iz0 = take(pt(rIn, a0), 2)
            ix1, iz1 = take(pt(rIn, a1), 2)
            quad([ox0, yBot, oz0], [ox1, yBot, oz1], [ox1, yTop, oz1], [ox0, yTop, oz0])
            quad([ix1, yBot, iz1], [ix0, yBot, iz0], [ix0, yTop, iz0], [ix1, yTop, iz1])
            quad([ox0, yTop, oz0], [ox1, yTop, oz1], [ix1, yTop, iz1], [ix0, yTop, iz0])
            quad([ix0, yBot, iz0], [ix1, yBot, iz1], [ox1, yBot, oz1], [ox0, yBot, oz0])
        oxS, ozS = take(pt(rOut, t0), 2)
        ixS, izS = take(pt(rIn, t0), 2)
        oxE, ozE = take(pt(rOut, t1), 2)
        ixE, izE = take(pt(rIn, t1), 2)
        quad([ixS, yBot, izS], [oxS, yBot, ozS], [oxS, yTop, ozS], [ixS, yTop, izS])
        quad([oxE, yBot, ozE], [ixE, yBot, izE], [ixE, yTop, izE], [oxE, yTop, ozE])
        geo = get(T, "BufferGeometry")()
        geo.setAttribute("position", get(T, "Float32BufferAttribute")(verts, 3))
        geo.setAttribute("uv", get(T, "Float32BufferAttribute")(uvs, 2))
        geo.setIndex(idx)
        ensureOutward(geo)
        return solid(mesh(p, geo, material))

    def curvedPanel(p, material, opts=undefined, *_):
        rxTop, rzTop, rxBot, rzBot, yTop, yBot, thetaStart, thetaEnd, thickness, segsU, segsV, x, y, z = fields(opts,
            rxTop=0.16, rzTop=0.12, rxBot=0.17, rzBot=0.13, yTop=0, yBot=-0.2, thetaStart=-0.7, thetaEnd=0.7,
            thickness=0.005, segsU=12, segsV=6, x=0, y=0, z=0)
        verts = []
        uvs = []
        idx = []
        cols = segsU + 1

        def grid(offset):
            base = whole(len(verts) / 3)
            for iv in irange(0, segsV, last=True):
                v = div(iv, segsV)
                rx = lerp(rxTop, rxBot, v) + offset
                rz = lerp(rzTop, rzBot, v) + offset
                for iu in irange(0, segsU, last=True):
                    th = lerp(thetaStart, thetaEnd, div(iu, segsU))
                    verts.extend([sin(th) * rx, lerp(yTop, yBot, v), cos(th) * rz])
                    uvs.extend([div(iu, segsU), v])
            return base

        outer = grid(thickness / 2)
        inner = grid(-thickness / 2)
        for iv in irange(segsV):
            for iu in irange(segsU):
                a = iv * cols + iu
                b = (iv + 1) * cols + iu
                c = b + 1
                d = a + 1
                idx.extend([outer + a, outer + b, outer + c, outer + a, outer + c, outer + d])
                idx.extend([inner + a, inner + c, inner + b, inner + a, inner + d, inner + c])
        for iu in irange(segsU):
            t0 = iu
            t1 = iu + 1
            b0 = segsV * cols + iu
            b1 = b0 + 1
            idx.extend([outer + t0, outer + t1, inner + t1, outer + t0, inner + t1, inner + t0])
            idx.extend([outer + b0, inner + b1, outer + b1, outer + b0, inner + b0, inner + b1])
        for iv in irange(segsV):
            l0 = iv * cols
            l1 = (iv + 1) * cols
            r0 = l0 + segsU
            r1 = l1 + segsU
            idx.extend([outer + l0, inner + l1, outer + l1, outer + l0, inner + l0, inner + l1])
            idx.extend([outer + r0, outer + r1, inner + r1, outer + r0, inner + r1, inner + r0])
        geo = get(T, "BufferGeometry")()
        geo.setAttribute("position", get(T, "Float32BufferAttribute")(verts, 3))
        geo.setAttribute("uv", get(T, "Float32BufferAttribute")(uvs, 2))
        geo.setIndex(idx)
        ensureOutward(geo)
        return solid(mesh(p, geo, material, x, y, z))

    def sheet(p, material=undefined, w=undefined, h=undefined, x=undefined, y=undefined, z=undefined, *_):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        o = mesh(p, get(T, "PlaneGeometry")(w, h), material, x, y, z)
        o.userData.nxOpen = "sheet"
        return o

    def applyShadowDefaults(root, *_):
        def fn(o, *_):
            if not get(o, "isMesh") or o.userData.nxShadowSet:
                return
            opaque = not get(o.material, "transparent")
            o.castShadow = opaque and not o.userData.nxNoShadow
            o.receiveShadow = opaque
        root.traverse(fn)
        return root

    return Obj(T=T, theme=theme, palette=P, tex=tex, m=m, V=V, mat=mat, mapped=mapped, swatch=swatch,
        materialInterner=materialInterner, blend=blend, hexRGB=hexRGB, place=place, group=group, anchor=anchor,
        dynamic=dynamic, mesh=mesh, solid=solid, box=box, boxOn=boxOn, roundedBox=roundedBox, cyl=cyl, cylOn=cylOn,
        egg=egg, span=span, rod=rod, pipe=pipe, lathe=lathe, turn=lathe, turnHollow=turnHollow, ring=ring, carve=carve,
        extrudePlan=extrudePlan, roundedSlab=roundedSlab, wallPanel=wallPanel, curvedArcSolid=curvedArcSolid,
        curvedPanel=curvedPanel, sheet=sheet, signedVolume=signedVolume, flipWinding=flipWinding,
        ensureOutward=ensureOutward, applyBoxProjectedUVs=applyBoxProjectedUVs, applyAssemblyUVs=applyAssemblyUVs,
        bakeStaticGroup=bakeStaticGroup, createBatchedStaticGroup=createBatchedStaticGroup,
        applyShadowDefaults=applyShadowDefaults)



# SPDX-License-Identifier: MIT
# Written by hand: lazy DataTexture painting (only when image.data is read) and numpy painters for core/atelier.
import numpy as np
from ..js import with_getters as _with_getters


def _wrap_u32(x):
    return np.fmod(x, 4294967296.0).astype(np.int64).astype(np.uint32)


def _hash2_np(x, y, seed):
    h = _wrap_u32(x * 374761393.0 + y * 668265263.0 + float(seed) * 1442695041.0)
    h = _wrap_u32((h ^ (h >> 13)).astype(np.int32) * 1274126177.0)
    return (h ^ (h >> 16)) / 4294967295.0


def _ease_np(a, b, t):
    u = np.clip((t - a) / (b - a), 0.0, 1.0)
    return u * u * (3.0 - 2.0 * u)


def _smooth_noise2_np(u, v, fx, fy, seed):
    x = u * fx
    y = v * fy
    x0 = np.floor(x).astype(np.int64)
    y0 = np.floor(y).astype(np.int64)
    tx = x - x0
    ty = y - y0
    sx = tx * tx * (3.0 - 2.0 * tx)
    sy = ty * ty * (3.0 - 2.0 * ty)
    ix0 = x0 % fx
    ix1 = (x0 + 1) % fx
    iy0 = y0 % fy
    iy1 = (y0 + 1) % fy
    table = _hash2_np(np.arange(fx, dtype=np.float64)[None, :], np.arange(fy, dtype=np.float64)[:, None], seed)
    if u.shape[0] == 1 and v.shape[1] == 1:
        left = table[:, ix0[0]]
        right = table[:, ix1[0]]
        rows = left + (right - left) * sx
        low = rows[iy0[:, 0]]
        high = rows[iy1[:, 0]]
        return low + (high - low) * sy
    n00 = table[iy0, ix0]
    n10 = table[iy0, ix1]
    n01 = table[iy1, ix0]
    n11 = table[iy1, ix1]
    top = n00 + (n10 - n00) * sx
    bot = n01 + (n11 - n01) * sx
    return top + (bot - top) * sy


def _grain_np(x, y, seed, amp):
    return (_hash2_np(x, y, seed) - 0.5) * amp


def _pack_rgba(rgb, alpha=None):
    h, w = rgb.shape[:2]
    out = np.empty((h, w, 4), dtype=np.uint8)
    out[..., :3] = np.clip(np.floor(rgb + 0.5), 0.0, 255.0).astype(np.uint8)
    if alpha is None:
        out[..., 3] = 255
    else:
        out[..., 3] = np.clip(np.floor(alpha + 0.5), 0.0, 255.0).astype(np.uint8)
    buf = Uint8Array(0)
    buf.frombytes(out.tobytes())
    return buf


def _paint_fill(w, h, fill):
    fn = getattr(fill, "_numpy", None)
    if fn is not None:
        return fn(w, h)
    data = Uint8Array(w * h * 4)
    for y in irange(h):
        for x in irange(w):
            r, g, b, a = take(fill(x, y, w, h), 4)
            if a is undefined:
                a = 255
            i = (y * w + x) * 4
            data[i] = clamp(iround(r), 0, 255)
            data[i + 1] = clamp(iround(g), 0, 255)
            data[i + 2] = clamp(iround(b), 0, 255)
            data[i + 3] = clamp(iround(a), 0, 255)
    return data


def _with_np(fn_np):
    fn_np._numpy = fn_np
    return fn_np


def dataTexture(w, h, fill=undefined, opts=undefined):
    tile, srgb, clampEdge = fields(opts, tile=[1, 1], srgb=True, clampEdge=False)
    tex = get(T, "DataTexture")(None, w, h, get(T, "RGBAFormat"))
    tex.image.__dict__.pop("data", None)

    def _lazy_data():
        buf = _paint_fill(w, h, fill)
        tex.image.__dict__["data"] = buf
        tex.image.__dict__.pop("__getters__", None)
        return buf

    _with_getters(tex.image, data=_lazy_data)
    tex.wrapS = tex.wrapT = get(T, "ClampToEdgeWrapping") if clampEdge else get(T, "RepeatWrapping")
    tex.repeat.set(div(1, tile[0]), div(1, tile[1]))
    tex.magFilter = get(T, "LinearFilter")
    tex.minFilter = get(T, "LinearMipmapLinearFilter")
    tex.generateMipmaps = True
    tex.anisotropy = 8
    if srgb:
        tex.colorSpace = get(T, "SRGBColorSpace")
    tex.needsUpdate = True
    return tex


def wood(base, seed, plankW=0, contrast=1):
    base_arr = np.asarray(base, dtype=np.float64)

    def fn(x, y, w, h, *_):
        u = div(x, w)
        v = div(y, h)
        fibre = (smoothNoise2(u, v, 3, 56, seed) - 0.5) * 22 * contrast
        figure = (smoothNoise2(u + 0.11 * sin(tau * v), v, 2, 9, seed + 7) - 0.5) * 12 * contrast
        d = fibre + figure + grain(x, y, seed + 13, 3)
        if plankW > 0:
            lane = math.floor(v * plankW)
            lv = rem(v * plankW, 1)
            shifted = rem(u + hash2(lane, 3, seed + 31) * 0.7, 1)
            d += (hash2(lane, 0, seed + 19) - 0.5) * 9
            if lv < 0.035 or shifted < 0.006:
                d -= 20
        return add3(base, d)

    def _np(w, h):
        x = np.arange(w, dtype=np.float64)[None, :]
        y = np.arange(h, dtype=np.float64)[:, None]
        u = x / w
        v = y / h
        fibre = (_smooth_noise2_np(u, v, 3, 56, seed) - 0.5) * (22.0 * contrast)
        figure = (_smooth_noise2_np(u + 0.11 * np.sin(tau * v), np.broadcast_to(v, (h, w)), 2, 9,
            seed + 7) - 0.5) * (12.0 * contrast)
        d = fibre + figure + _grain_np(x, y, seed + 13, 3.0)
        if plankW > 0:
            vp = v * plankW
            lane = np.floor(vp)
            lv = np.fmod(vp, 1.0)
            shifted = np.fmod(u + _hash2_np(lane, 3.0, seed + 31) * 0.7, 1.0)
            d = d + (_hash2_np(lane, 0.0, seed + 19) - 0.5) * 9.0
            d = np.where((lv < 0.035) | (shifted < 0.006), d - 20.0, d)
        return _pack_rgba(base_arr[None, None, :] + d[..., None])

    fn._numpy = _np
    return fn


def buildTextures(P, *_):
    coal = hexRGB(P.coal)
    ash = hexRGB(P.ash)
    ember = hexRGB(P.ember)
    recess = hexRGB(P.recess)
    brass = hexRGB(P.brass)
    parchment = hexRGB(P.parchment)
    blue = hexRGB(P.blue)

    def masonry(base, joint, seed, cols, rows, bond, jointU, jointV, tone=9):
        base_a = np.asarray(base, dtype=np.float64)
        joint_a = np.asarray(joint, dtype=np.float64)

        def _np(w, h):
            x = np.arange(w, dtype=np.float64)[None, :]
            y = np.arange(h, dtype=np.float64)[:, None]
            u, v = x / w, y / h
            vr = v * rows
            row = np.floor(vr)
            lv = np.fmod(vr, 1.0)
            su = np.fmod(u * cols + np.fmod(row, 2.0) * bond, float(cols))
            col = np.floor(su)
            lu = np.fmod(su, 1.0)
            g = _grain_np(x, y, seed + 5, 5.0)
            in_j = (lv < jointV) | (lv > 1.0 - jointV) | (lu < jointU) | (lu > 1.0 - jointU)
            block = (_hash2_np(col, row, seed) - 0.5) * tone
            mottle = (_smooth_noise2_np(u, v, cols * 3, rows * 3, seed + 3) - 0.5) * 8.0
            rgb = np.where(in_j[..., None], joint_a + (g * 0.5)[..., None], base_a + (block + mottle + g)[..., None])
            return _pack_rgba(rgb)

        return _with_np(_np)

    oakBase = mix3(coal, ember, 0.2)
    walnutBase = mix3(recess, ember, 0.17)
    stoneBase = mix3(coal, ash, 0.36)
    sandBase = np.asarray(mix3(mix3(ash, ember, 0.26), coal, 0.22), dtype=np.float64)

    def _wainscot(w, h):
        x, y = np.arange(w, dtype=np.float64)[None, :], np.arange(h, dtype=np.float64)[:, None]
        u, v = x / w, y / h
        lu = np.fmod(u * 2.0, 1.0)
        d = (_smooth_noise2_np(u, v, 40, 3, 163) - 0.5) * 9.0 + _grain_np(x, y, 167, 3.0)
        stile = (lu < 0.085) | (lu > 0.915)
        bevel = ((lu > 0.085) & (lu < 0.11)) | ((lu > 0.89) & (lu < 0.915))
        d = d + np.where(stile, 6.0, np.where(bevel, -12.0, 0.0))
        return _pack_rgba(np.asarray([59.0, 43.0, 33.0]) + d[..., None])

    def _sandstone(w, h):
        xi, yi = np.arange(w, dtype=np.int64)[None, :], np.arange(h, dtype=np.int64)[:, None]
        x, y = xi.astype(np.float64), yi.astype(np.float64)
        u, v = x / w, y / h
        strata = (_smooth_noise2_np(u, v, 2, 22, 223) - 0.5) * 16.0
        pit = np.where(_hash2_np((xi >> 1).astype(np.float64), (yi >> 1).astype(np.float64), 227) > 0.975, -14.0, 0.0)
        return _pack_rgba(sandBase + (strata + pit + _grain_np(x, y, 229, 5.0))[..., None])

    def _terrazzo(w, h):
        xi, yi = np.arange(w, dtype=np.int64)[None, :], np.arange(h, dtype=np.int64)[:, None]
        x, y = xi.astype(np.float64), yi.astype(np.float64)
        u, v = x / w, y / h
        lu, lv = np.fmod(u * 2.0, 1.0), np.fmod(v * 2.0, 1.0)
        g = _grain_np(x, y, 239, 2.5)
        in_j = (lu < 0.007) | (lu > 0.993) | (lv < 0.007) | (lv > 0.993)
        alt = np.where(((np.floor(u * 2.0) + np.floor(v * 2.0)).astype(np.int64) % 2) != 0, 5.0, 0.0)
        chip = _hash2_np((xi >> 1).astype(np.float64), (yi >> 1).astype(np.float64), 241)
        d = (_smooth_noise2_np(u, v, 16, 16, 251) - 0.5) * 3.5 + np.where(chip > 0.965, 11.0, np.where(chip < 0.03,
            -7.0, 0.0))
        body = np.asarray([52.0, 47.0, 42.0]) + alt[..., None] + (d + g)[..., None]
        joint = np.asarray([38.0, 34.0, 30.0]) + (g * 0.4)[..., None]
        return _pack_rgba(np.where(in_j[..., None], joint, body))

    def _plaster(w, h):
        x, y = np.arange(w, dtype=np.float64)[None, :], np.arange(h, dtype=np.float64)[:, None]
        base = np.asarray(mix3(coal, ash, 0.3), dtype=np.float64)
        d = (_smooth_noise2_np(x / w, y / h, 7, 7, 257) - 0.5) * 9.0 + _grain_np(x, y, 263, 3.0)
        return _pack_rgba(base + d[..., None])

    def _brushed_steel(w, h):
        xi = np.arange(w, dtype=np.int64)[None, :]
        x, y = xi.astype(np.float64), np.arange(h, dtype=np.float64)[:, None]
        b = 150.0 + (_hash2_np((xi >> 3).astype(np.float64), y, 269) - 0.5) * 14.0 + _grain_np(x, y, 271, 5.0)
        return _pack_rgba(np.stack((b, b - 2.0, b - 5.0), axis=-1))

    def _brass(w, h):
        xi = np.arange(w, dtype=np.int64)[None, :]
        x, y = xi.astype(np.float64), np.arange(h, dtype=np.float64)[:, None]
        d = (_smooth_noise2_np(x / w, y / h, 5, 5, 277) - 0.5) * 14.0 + (_hash2_np((xi >> 2).astype(np.float64), y,
            281) - 0.5) * 6.0
        return _pack_rgba(np.asarray(brass, dtype=np.float64) + d[..., None])

    def _copper(w, h):
        x, y = np.arange(w, dtype=np.float64)[None, :], np.arange(h, dtype=np.float64)[:, None]
        patina = _ease_np(0.62, 0.86, _smooth_noise2_np(x / w, y / h, 4, 4, 283)) * 0.3
        c0 = np.asarray(mix3(recess, ember, 0.42), dtype=np.float64)
        c1 = np.asarray([74.0, 104.0, 96.0])
        rgb = c0 + (c1 - c0) * patina[..., None] + _grain_np(x, y, 293, 6.0)[..., None]
        return _pack_rgba(rgb)

    def _wool_twill(w, h):
        xi, yi = np.arange(w, dtype=np.int64)[None, :], np.arange(h, dtype=np.int64)[:, None]
        d = np.where(((xi + yi) % 4) < 2, 4.0, -4.0) + _grain_np(xi.astype(np.float64), yi.astype(np.float64), 307, 8.0)
        return _pack_rgba(np.asarray([74.0, 70.0, 65.0]) + d[..., None])

    def _linen(w, h):
        xi, yi = np.arange(w, dtype=np.int64)[None, :], np.arange(h, dtype=np.int64)[:, None]
        weave = np.where((xi % 2) != 0, 3.0, -3.0) + np.where((yi % 2) != 0, 2.0, -2.0)
        d = weave + _grain_np(xi.astype(np.float64), yi.astype(np.float64), 311, 7.0)
        return _pack_rgba(np.asarray([168.0, 160.0, 146.0]) + d[..., None])

    def _ruled_paper(w, h):
        xi, yi = np.arange(w, dtype=np.int64)[None, :], np.arange(h, dtype=np.int64)[:, None]
        u, v = xi.astype(np.float64) / w, yi.astype(np.float64) / h
        line = (np.fmod(v * 16.0, 1.0) < 0.07) & (u > 0.06) & (u < 0.94)
        d = (_hash2_np((xi >> 1).astype(np.float64), (yi >> 1).astype(np.float64), 313) - 0.5) * 4.5 - np.where(line,
            17.0, 0.0)
        return _pack_rgba(np.asarray(parchment, dtype=np.float64) + d[..., None])

    def _leather(w, h):
        x, y = np.arange(w, dtype=np.float64)[None, :], np.arange(h, dtype=np.float64)[:, None]
        d = (_smooth_noise2_np(x / w, y / h, 18, 18, 317) - 0.5) * 16.0 + _grain_np(x, y, 331, 5.0)
        return _pack_rgba(np.asarray([78.0, 44.0, 34.0]) + d[..., None])

    def _bark(w, h):
        x, y = np.arange(w, dtype=np.float64)[None, :], np.arange(h, dtype=np.float64)[:, None]
        d = (_smooth_noise2_np(x / w, y / h, 14, 3, 337) - 0.5) * 26.0 + _grain_np(x, y, 347, 6.0)
        return _pack_rgba(np.asarray([58.0, 49.0, 41.0]) + d[..., None])

    def _slate_board(w, h):
        x, y = np.arange(w, dtype=np.float64)[None, :], np.arange(h, dtype=np.float64)[:, None]
        d = (_smooth_noise2_np(x / w, y / h, 3, 5, 349) - 0.5) * 9.0 + _grain_np(x, y, 353, 3.0)
        return _pack_rgba(np.asarray([35.0, 38.0, 37.0]) + d[..., None])

    def _wet_slate(w, h):
        x, y = np.arange(w, dtype=np.float64)[None, :], np.arange(h, dtype=np.float64)[:, None]
        u, v = x / w, y / h
        wet = _ease_np(0.44, 0.7, 0.6 * _smooth_noise2_np(u, v, 4, 4, 359) + 0.4 * _smooth_noise2_np(u, v, 11, 11, 367))
        c0 = np.asarray([62.0, 64.0, 66.0])
        c1 = np.asarray(mix3([62, 64, 66], blue, 0.12), dtype=np.float64)
        rgb = c0 + (c1 - c0) * wet[..., None] + (-wet * 10.0 + _grain_np(x, y, 373, 5.0))[..., None]
        return _pack_rgba(rgb)

    def _wet_slate_rough(w, h):
        x, y = np.arange(w, dtype=np.float64)[None, :], np.arange(h, dtype=np.float64)[:, None]
        u, v = x / w, y / h
        wet = _ease_np(0.44, 0.7, 0.6 * _smooth_noise2_np(u, v, 4, 4, 359) + 0.4 * _smooth_noise2_np(u, v, 11, 11, 367))
        r = np.clip(0.66 + (0.4 - 0.66) * wet + _grain_np(x, y, 379, 0.03), 0.34, 0.72) * 255.0
        return _pack_rgba(np.broadcast_to(r[..., None], (h, w, 3)))

    def _night_glass(w, h):
        u = np.arange(w, dtype=np.float64)[None, :] / (w - 1)
        v = np.arange(h, dtype=np.float64)[:, None] / (h - 1)
        border = 1.0 - _ease_np(0.0, 0.065, np.minimum(np.minimum(u, 1.0 - u), np.minimum(v, 1.0 - v)))
        mist = border * (0.35 + 0.65 * _smooth_noise2_np(u, v, 32, 32, 383))
        rgb = np.stack((142.0 + mist * 38.0, 162.0 + mist * 34.0, 180.0 + mist * 28.0), axis=-1)
        alpha = np.clip(0.1 + mist * 0.24, 0.0, 1.0) * 255.0
        return _pack_rgba(rgb, alpha)

    def _foliage(w, h):
        x, y = np.arange(w, dtype=np.float64)[None, :], np.arange(h, dtype=np.float64)[:, None]
        d = (_smooth_noise2_np(x / w, y / h, 9, 9, 389) - 0.5) * 20.0 + _grain_np(x, y, 397, 6.0)
        return _pack_rgba(np.asarray([66.0, 78.0, 62.0]) + d[..., None])

    return Obj(
        oak=dataTexture(128, 128, wood(oakBase, 101), Obj(tile=[0.9, 0.45])),
        walnut=dataTexture(128, 128, wood(walnutBase, 127), Obj(tile=[0.9, 0.45])),
        floorboard=dataTexture(128, 128, wood(mix3(oakBase, recess, 0.34), 149, 4, 0.8), Obj(tile=[1.8, 0.52])),
        wainscot=dataTexture(128, 128, _with_np(_wainscot), Obj(tile=[0.6, 0.6])),
        ashlar=dataTexture(128, 128, masonry(stoneBase, [52, 47, 42], 181, 2, 4, 0.5, 0.012, 0.024), Obj(tile=[1.2,
            1.2])),
        brick=dataTexture(128, 128, masonry([98, 64, 50], [64, 58, 52], 193, 2, 8, 0.5, 0.022, 0.07, 13),
            Obj(tile=[0.46, 0.6])),
        tile=dataTexture(128, 128, masonry(mix3(coal, ash, 0.22), [44, 40, 36], 211, 2, 2, 0, 0.012, 0.012, 6),
            Obj(tile=[0.9, 0.9])),
        sandstone=dataTexture(128, 128, _with_np(_sandstone), Obj(tile=[1.4, 1.4])),
        terrazzo=dataTexture(128, 128, _with_np(_terrazzo), Obj(tile=[0.6, 0.6])),
        plaster=dataTexture(128, 128, _with_np(_plaster), Obj(tile=[1.6, 1.6])),
        brushedSteel=dataTexture(128, 64, _with_np(_brushed_steel), Obj(tile=[0.5, 0.25])),
        brass=dataTexture(64, 64, _with_np(_brass), Obj(tile=[0.3, 0.3])),
        copper=dataTexture(64, 64, _with_np(_copper), Obj(tile=[0.3, 0.3])),
        woolTwill=dataTexture(64, 64, _with_np(_wool_twill), Obj(tile=[0.05, 0.05])),
        linen=dataTexture(64, 64, _with_np(_linen), Obj(tile=[0.04, 0.04])),
        ruledPaper=dataTexture(128, 128, _with_np(_ruled_paper), Obj(tile=[0.21, 0.297], clampEdge=False)),
        leather=dataTexture(64, 64, _with_np(_leather), Obj(tile=[0.12, 0.12])),
        bark=dataTexture(64, 128, _with_np(_bark), Obj(tile=[0.5, 1.0])),
        slateBoard=dataTexture(128, 128, _with_np(_slate_board), Obj(tile=[1.5, 1.0])),
        wetSlate=dataTexture(128, 128, _with_np(_wet_slate), Obj(tile=[1.6, 1.6])),
        wetSlateRough=dataTexture(128, 128, _with_np(_wet_slate_rough), Obj(tile=[1.6, 1.6], srgb=False)),
        nightGlass=dataTexture(128, 128, _with_np(_night_glass), Obj(clampEdge=True)),
        foliage=dataTexture(64, 64, _with_np(_foliage), Obj(tile=[0.5, 0.5])),
    )


def signedVolume(geo, *_):
    pos = geo.attributes.position
    idx = geo.index
    p = np.asarray(pos.array, dtype=np.float64)[:pos.count * 3].reshape(-1, 3)
    if idx:
        tri = p[np.asarray(idx.array, dtype=np.int64)[:idx.count].reshape(-1, 3)]
    else:
        n = (pos.count // 3) * 3
        tri = p[:n].reshape(-1, 3, 3)
    if not len(tri):
        return 0.0
    a, b, c = tri[:, 0], tri[:, 1], tri[:, 2]
    det = a[:, 0] * (b[:, 1] * c[:, 2] - b[:, 2] * c[:, 1]) + a[:, 1] * (b[:, 2] * c[:, 0] - b[:, 0] * c[:, 2]) + a[:,
        2] * (b[:, 0] * c[:, 1] - b[:, 1] * c[:, 0])
    return float(det.sum()) / 6.0


def applyBoxProjectedUVs(geo, worldScale=1.0, options=undefined):
    if options is undefined:
        options = Obj()
    pos = get(get(geo, "attributes"), "position")
    if not pos:
        return geo
    sx = sy = sz = 1.0
    if isinstance(worldScale, list):
        sx = float(worldScale[0] or 1.0)
        sy = float(sx if nil(at(worldScale, 1)) else worldScale[1])
        sz = float(sx if nil(at(worldScale, 2)) else worldScale[2])
    elif is_number(worldScale) and is_finite(worldScale) and worldScale > 0:
        sx = sy = sz = float(worldScale)
    offset = options.offset if not nil(options.offset) else [0, 0, 0]
    ox, oy, oz = float(offset[0]), float(offset[1]), float(offset[2])
    vSign = -1.0 if truthy(options.flipV) else 1.0

    uv = geo.attributes.uv
    if not uv or uv.count != pos.count:
        uv = T.Float32BufferAttribute(Float32Array(pos.count * 2), 2)
        geo.setAttribute("uv", uv)

    p = np.asarray(pos.array, dtype=np.float64)[:pos.count * 3].reshape(-1, 3)
    x = p[:, 0] + ox
    y = p[:, 1] + oy
    z = p[:, 2] + oz

    if not truthy(geo.index):
        n = (pos.count // 3) * 3
        tri = p[:n].reshape(-1, 3, 3)
        e1 = tri[:, 1] - tri[:, 0]
        e2 = tri[:, 2] - tri[:, 0]
        fn = np.empty_like(e1)
        fn[:, 0] = e1[:, 1] * e2[:, 2] - e1[:, 2] * e2[:, 1]
        fn[:, 1] = e1[:, 2] * e2[:, 0] - e1[:, 0] * e2[:, 2]
        fn[:, 2] = e1[:, 0] * e2[:, 1] - e1[:, 1] * e2[:, 0]
        nrm = np.repeat(fn, 3, axis=0)
        if n < pos.count:
            pad = np.zeros((pos.count - n, 3), dtype=np.float64)
            nrm = np.vstack((nrm, pad))
    else:
        if not truthy(geo.attributes.normal):
            geo.computeVertexNormals()
        nrm = np.asarray(geo.attributes.normal.array, dtype=np.float64)[:pos.count * 3].reshape(-1, 3)

    ax = np.abs(nrm[:, 0])
    ay = np.abs(nrm[:, 1])
    az = np.abs(nrm[:, 2])
    cond_y = (ay >= ax) & (ay >= az)
    cond_x = (~cond_y) & (ax >= az)
    u = np.where(cond_y, x / sx, np.where(cond_x, z / sz, x / sx))
    v = np.where(cond_y, (z / sz) * vSign, np.where(cond_x, (y / sy) * vSign, (y / sy) * vSign))
    uv_out = np.empty((pos.count, 2), dtype=np.float32)
    uv_out[:, 0] = u
    uv_out[:, 1] = v
    flat = uv_out.ravel()
    if isinstance(uv.array, Float32Array):
        np.asarray(uv.array)[:pos.count * 2] = flat
    else:
        arr = Float32Array(0)
        arr.frombytes(flat.tobytes())
        uv.array = arr
    uv.needsUpdate = True
    return geo
