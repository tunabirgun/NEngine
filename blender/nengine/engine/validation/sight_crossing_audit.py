# SPDX-License-Identifier: MIT
# Translated from src/validation/sight_crossing_audit.js. Do not edit.
"""NEngine Line-of-Sight Crossing Audit (Pure CPU)

Detects hands, sleeves and tools of different people that overlap in the camera picture for a
quarter of a second or longer while staying physically apart in 3D, so they read as touching or
grabbing even though 3D collision checks report zero overlap.

Two-pass design:
  Pass 1 (every frame): coarse 2D AABB broadphase, lazy triangle projection with near-plane
    clipping, and 64x64 min/max depth buffers over shared windows; zero 3D mesh distances or
    scene raycasts.
  Pass 2 (only lasting stretches >= seconds): applies whole-stretch `allow` (1-frame tolerance),
    then poses every third hit plus the nearest-depth hit (plus adjacent handover boundary frames
    for dynamic `owner(frame)` tools) to drop whole stretches within `near` in 3D via exact
    dual-tree `buildTriBVH` traversal, hidden by a third-party occluder (boxes + BVH before
    `createSight`), or beyond perspective `depthRatio` on all visible frames.

This check sees drawn meshes, not shaded pixels; it does not promise that no viewer will ever
notice a crossing that passes.
"""
import math
from ..js import (Float32Array, Float64Array, Int32Array, JsTypeError, Map, Obj, RangeError, Set, Uint16Array,
    Uint32Array, Uint8Array, at, concat, default, div, entries, fields, fill, filter_with, fixed, freeze_data, get,
    has_own, i32 as js_i32, includes, irange, iround, is_finite, is_integer, is_number, is_object, is_view, join, keys,
    length, max_, max_pair, merge, min_, min_pair, nil, number, omit, pairs as js_pairs, pop, push as js_push, put, rem,
    same, set_length, slice_of, sort, take, text, truthy, u32, undefined, whole)
from ..core import three as T
from .audit_input import readAuditInput
from .sight import createSight
from .geometry import buildTriBVH, distSegmentSegmentSq, rayTriangle, triTriIntersect
from .proof import withChecked

# V: seen in a finished film or demos. E: own estimate.
SIGHT_CROSSING_LIMITS = freeze_data(Obj(share=freeze_data(Obj({"value": 0.10,
    "from": "V: share of the smaller part drawn area that overlaps; catches a hand over a broom head in a finished film without grazing edges"})),
    span=freeze_data(Obj({"value": 3,
    "from": "V: pixels wide and high in the finished picture, not scaled with picture height (a hand is about 19 pixels wide in a wide shot)"})),
    seconds=freeze_data(Obj({"value": 0.25,
    "from": "V: s; catches crossings seen by a viewer (0.27 s and longer) while dropping passes of 0.10 to 0.15 s"})),
    gap=freeze_data(Obj({"value": 2, "from": "E: frames bridged across brief raster flicker within one crossing"})),
    near=freeze_data(Obj({"value": 0.08,
    "from": "V: m in space; drops a real handover or close work as a whole (goods came to 0.06 m in a finished film, scissors to 0.03 m near a sleeve in the haircut demo)"})),
    depthRatio=freeze_data(Obj({"value": 2.2,
    "from": "E: far depth over near depth for a perspective camera; above this, size tells the two parts apart"})),
    grid=freeze_data(Obj({"value": 64, "from": "E: depth buffer cells per side over the shared window"}))))

def limitOf(overrides, name=undefined):
    ov = get(overrides, name)
    if not nil(ov):
        return ov.value if is_object(ov) else ov
    return SIGHT_CROSSING_LIMITS[name].value

# Reusable scratch state for zero-GC inner loops
_mvMat = T.Matrix4()
_invMat = T.Matrix4()
_matAB = T.Matrix4()
_identMat = T.Matrix4()
_rayPoint = T.Vector3()
_toCam = Obj(direction=T.Vector3(), distance=0)
_rayStack = Int32Array(128)
_leafTrisA = Float32Array(72)  # up to 8 triangles (buildTriBVH leafSize <= 8)
_clipOut = Float32Array(18)  # up to 2 clipped triangles (6 vertices * 3)
_vScreen = Float32Array(3072)
_vCam = Float32Array(3072)

# Reusable binary min-heap for best-first dual-tree BVH distance traversal
_heapCap = 256
_heapA = Int32Array(_heapCap)
_heapB = Int32Array(_heapCap)
_heapD = Float64Array(_heapCap)

# Caches keyed by part / geometry (never mutating Three.js's own boundingBox for clipped sleeves)
_partMeshClips = Map()
_clipCache = Map()
_bvhCache = Map()
_filtTrisA = Float32Array(256 * 9)
_filtTrisB = Float32Array(256 * 9)

def isFigureLike(x):
    return bool(x and is_object(x) and callable(get(x, "applyPose")))

def normalizeFiguresArg(raw):
    if nil(raw):
        return Obj()
    if isFigureLike(raw):
        return Obj({text(get(raw, "name") if truthy(get(raw, "name")) else "figure"): raw})
    if isinstance(raw, list):
        out = Obj()
        for i in range(len(raw)):
            f = at(raw, i)
            if not f or not is_object(f):
                raise RangeError("crossingParts: every entry in figures must be a figure")
            key = f.name if truthy(f.name) else "figure"
            if has_own(out, key):
                raise RangeError(f"crossingParts: two figures share the name \"{text(key)}\"")
            out[key] = f
        return out
    if is_object(raw):
        return raw
    raise RangeError("crossingParts: figures must be a figure, a list of figures, or a { name: figure } map")

def crossingParts(figures, tools=undefined):
    """Collects the parts checked for visual crossings: per person two hands and two sleeves (from the
    middle of the upper arm to the hand: the clipped one-piece sleeve mesh when dressed in continuous
    cloth, otherwise the lower half of the upper arm, elbow and forearm), plus tools. A tool without
    an owner (`owner == null`) is compared with everybody; `owner` may be a function of the frame
    number for an object handed over.
    """
    if tools is undefined:
        tools = []
    map = normalizeFiguresArg(figures)
    parts = []
    for owner, fig in entries(map):
        if not fig or not isinstance(fig.arms, list) or length(fig.arms) < 2:
            raise RangeError(f"crossingParts: figure \"{text(owner)}\" has no arms")
        sleeves = [m for m in default(get(fig.garments, "parts"), []) if not nil(got := get(m,
            "name")) and got.endswith(".sleeve")]
        for i in range(2):
            side = "R" if i == 0 else "L"
            arm = at(fig.arms, i)
            if get(get(arm, "rig"), "root"):
                parts.append(Obj(id=f"{text(owner)}.hand{side}", owner=owner, kind="hand", objects=[arm.rig.root]))
            sleeveObjs = []
            meshClips = None
            if len(sleeves) == 2:
                sleeveObjs.append(sleeves[i])
                # Continuous `.sleeve` stores arc-length y = -t from shoulder (0) to wrist (-l1 - l2) in uv.y;
                # count only from middle of upper arm (-0.5 * l1) to hand, matching simple figures.
                if is_finite(get(arm, "l1")) and arm.l1 > 0:
                    meshClips = Map([[sleeves[i], Obj(axis="uvY", max=-0.5 * arm.l1)]])
            else:
                if get(arm, "b"):
                    sleeveObjs.append(arm.b)
                if get(arm, "joint"):
                    sleeveObjs.append(arm.joint)
                if get(arm, "a"):
                    sleeveObjs.append(arm.a)
                    # Simple upper arm spans local y = -0.5 (shoulder) to +0.5 (elbow); keep lower half (y >= 0)
                    # so both garment styles count a sleeve from the middle of the upper arm to the hand.
                    meshClips = Map([[arm.a, Obj(axis="posY", min=-1e-4)]])
            if len(sleeveObjs):
                entry = Obj(id=f"{text(owner)}.sleeve{side}", owner=owner, kind="sleeve", objects=sleeveObjs)
                if meshClips:
                    _partMeshClips.set(entry, meshClips)
                parts.append(entry)
    if truthy(tools):
        for i in range(len(tools)):
            tool = at(tools, i)
            objects = filter_with(concat([], default(get(tool, "object") if nil(got_2 := get(tool,
                "objects")) else got_2, [])), truthy)
            if not len(objects):
                raise RangeError("crossingParts: each tool needs an object")
            id = get(at(objects, 0), "name") if nil(got_3 := tool.id if nil(tool.name) else tool.name) else got_3
            if not id:
                raise RangeError("crossingParts: each tool needs a name")
            parts.append(Obj(id=id, owner=default(tool.owner, None), kind=default(tool.kind, "tool"), objects=objects))
    return parts

def getMeshClip(geometry, spec):
    """Builds and caches the filtered/clipped triangle subset (mid-upper-arm to hand) of a sleeve or
    upper-arm mesh. For continuous `.sleeve` (`axis: 'uvY'`), filters outer-shell triangles by `uv.y`;
    for simple-figure `arm.a` (`axis: 'posY'`), clips triangles cleanly against local plane `y >= min`
    so sparse lathe rings (e.g. y = -0.10 to +0.458) still cover the exact lower half of the upper arm.
    """
    if not spec:
        return None
    pos = geometry.attributes.position
    if not pos or not pos.count:
        return None
    idx = geometry.index
    n = idx.count if idx else pos.count
    isUv = spec.axis == "uvY"
    attr = geometry.attributes.uv if isUv else pos
    if not attr:
        return None
    attrVer = default(attr.version, 0)
    keyVal = spec.max if isUv else spec.min
    cached = _clipCache.get(geometry)
    if cached and same(cached.axis,
            spec.axis) and cached.keyVal == keyVal and cached.attrVer == attrVer and cached.n == n:
        return cached

    idxArr = idx.array if idx else None

    if not isUv:
        # Exact half-space clip against local y >= keyVal (returns synthetic static vertex array `clipPos`)
        outPos = []
        def pushTri(ax, ay, az, bx, by=undefined, bz=undefined, cx=undefined, cy=undefined, cz=undefined):
            outPos.extend([ax, ay, az, bx, by, bz, cx, cy, cz])
        i = 0
        while i + 2 < n:
            i0 = at(idxArr, i) if truthy(idxArr) else i
            i1 = at(idxArr, i + 1) if truthy(idxArr) else i + 1
            i2 = at(idxArr, i + 2) if truthy(idxArr) else i + 2
            ax = pos.getX(i0)
            ay = pos.getY(i0)
            az = pos.getZ(i0)
            bx = pos.getX(i1)
            by = pos.getY(i1)
            bz = pos.getZ(i1)
            cx = pos.getX(i2)
            cy = pos.getY(i2)
            cz = pos.getZ(i2)
            inA = 1 if ay >= keyVal else 0
            inB = 1 if by >= keyVal else 0
            inC = 1 if cy >= keyVal else 0
            nIn = inA + inB + inC
            if nIn == 0:
                i += 3
                continue
            if nIn == 3:
                pushTri(ax, ay, az, bx, by, bz, cx, cy, cz)
            elif nIn == 1:
                p0x = p0y = p0z = p1x = p1y = p1z = p2x = p2y = p2z = undefined
                if inA:
                    p0x = ax
                    p0y = ay
                    p0z = az
                    p1x = bx
                    p1y = by
                    p1z = bz
                    p2x = cx
                    p2y = cy
                    p2z = cz
                elif inB:
                    p0x = bx
                    p0y = by
                    p0z = bz
                    p1x = cx
                    p1y = cy
                    p1z = cz
                    p2x = ax
                    p2y = ay
                    p2z = az
                else:
                    p0x = cx
                    p0y = cy
                    p0z = cz
                    p1x = ax
                    p1y = ay
                    p1z = az
                    p2x = bx
                    p2y = by
                    p2z = bz
                t1 = div(keyVal - p0y, p1y - p0y)
                t2 = div(keyVal - p0y, p2y - p0y)
                pushTri(p0x, p0y, p0z, p0x + (p1x - p0x) * t1, keyVal, p0z + (p1z - p0z) * t1, p0x + (p2x - p0x) * t2,
                    keyVal, p0z + (p2z - p0z) * t2)
            else:
                p0x = p0y = p0z = p1x = p1y = p1z = p2x = p2y = p2z = undefined
                if not inA:
                    p0x = ax
                    p0y = ay
                    p0z = az
                    p1x = bx
                    p1y = by
                    p1z = bz
                    p2x = cx
                    p2y = cy
                    p2z = cz
                elif not inB:
                    p0x = bx
                    p0y = by
                    p0z = bz
                    p1x = cx
                    p1y = cy
                    p1z = cz
                    p2x = ax
                    p2y = ay
                    p2z = az
                else:
                    p0x = cx
                    p0y = cy
                    p0z = cz
                    p1x = ax
                    p1y = ay
                    p1z = az
                    p2x = bx
                    p2y = by
                    p2z = bz
                t1 = div(keyVal - p0y, p1y - p0y)
                t2 = div(keyVal - p0y, p2y - p0y)
                q1x = p0x + (p1x - p0x) * t1
                q1z = p0z + (p1z - p0z) * t1
                q2x = p0x + (p2x - p0x) * t2
                q2z = p0z + (p2z - p0z) * t2
                pushTri(p1x, p1y, p1z, p2x, p2y, p2z, q1x, keyVal, q1z)
                pushTri(p2x, p2y, p2z, q2x, keyVal, q2z, q1x, keyVal, q1z)
            i += 3
        posArr = Float32Array(outPos)
        vCount = js_i32(whole(len(posArr) / 3))
        indices_2 = Uint32Array(vCount)
        verts = Int32Array(vCount)
        for i in range(vCount):
            indices_2[i] = i
            verts[i] = i
        clipPosAttr = T.BufferAttribute(posArr, 3)
        box = T.Box3()
        for i in range(0, len(posArr), 3):
            x = posArr[i]
            y = at(posArr, i + 1)
            z = at(posArr, i + 2)
            if x < box.min.x:
                box.min.x = x
            if x > box.max.x:
                box.max.x = x
            if y < box.min.y:
                box.min.y = y
            if y > box.max.y:
                box.max.y = y
            if z < box.min.z:
                box.min.z = z
            if z > box.max.z:
                box.max.z = z
        cached = Obj(axis=spec.axis, keyVal=keyVal, attrVer=attrVer, n=n, clipPos=clipPosAttr, indices=indices_2,
            indexAttr=T.BufferAttribute(indices_2, 1), verts=verts, box=box, boxVer=attrVer, bvh=None, bvhVer=-1)
        _clipCache.set(geometry, cached)
        return cached

    kept = []
    used = Uint8Array(pos.count)
    # Double-walled cloth meshes (e.g. continuous `.sleeve`) duplicate the outer shell's UVs verbatim in
    # the second half of the vertex buffer for an inner shell 2 mm inside; keep only the outer shell.
    outerLimit = pos.count
    if u32(pos.count) & 1 == 0 and pos.count >= 64:
        half = js_i32(pos.count) >> 1
        uvTwin = True
        for k in range(0, half, 17):
            if attr.getX(k) != attr.getX(k + half) or attr.getY(k) != attr.getY(k + half):
                uvTwin = False
                break
        if uvTwin:
            outerLimit = half
    i = 0
    while i + 2 < n:
        i0 = at(idxArr, i) if truthy(idxArr) else i
        i1 = at(idxArr, i + 1) if truthy(idxArr) else i + 1
        i2 = at(idxArr, i + 2) if truthy(idxArr) else i + 2
        if i0 >= outerLimit or i1 >= outerLimit or i2 >= outerLimit:
            i += 3
            continue
        if attr.getY(i0) + attr.getY(i1) + attr.getY(i2) <= 3 * keyVal:
            kept.extend([i0, i1, i2])
            used[i0] = 1
            used[i1] = 1
            used[i2] = 1
        i += 3
    indices = Uint16Array(kept) if pos.count <= 65535 else Uint32Array(kept)
    vList = []
    for i in range(len(used)):
        if at(used, i):
            vList.append(i)
    cached = Obj(axis=spec.axis, keyVal=keyVal, attrVer=attrVer, n=n, clipPos=None, indices=indices,
        indexAttr=T.BufferAttribute(indices, 1), verts=Int32Array(vList), box=T.Box3(), boxVer=-1, bvh=None, bvhVer=-1)
    _clipCache.set(geometry, cached)
    return cached

def ancestorsVisible(o):
    p = o
    while p:
        if not p.visible:
            return False
        p = p.parent
    return True

def isDrawnPartMesh(mesh):
    """Crossing parts are checked whenever drawn (even if `nxNoOcclude` or translucent like glass)."""
    mat = mesh.material
    if not truthy(mat):
        return False
    if isinstance(mat, list):
        for i in range(len(mat)):
            m = at(mat, i)
            if m and m.visible is not False and (not m.transparent or default(m.opacity, 1) > 0.05):
                return True
        return False
    return get(mat, "visible") is not False and (not get(mat, "transparent") or default(get(mat, "opacity"), 1) > 0.05)

def isOccluderMesh(mesh):
    """Occluder opacity rule matching `createSight` (`covers = 0.5`)."""
    if get(mesh.userData, "nxNoOcclude"):
        return False
    mat = mesh.material
    if not truthy(mat):
        return False
    if isinstance(mat, list):
        for i in range(len(mat)):
            m = at(mat, i)
            if m and m.visible is not False and (not m.transparent or default(m.opacity, 1) >= 0.5):
                return True
        return False
    return get(mat, "visible") is not False and (not get(mat, "transparent") or default(get(mat, "opacity"), 1) >= 0.5)

def collectPartMeshesInto(obj, out, dedupe):
    if not obj.visible:
        return
    if get(obj, "isMesh") and get(get(get(obj.geometry, "attributes"), "position"), "count") and isDrawnPartMesh(obj):
        if not dedupe or not includes(out, obj):
            out.append(obj)
    kids = obj.children
    for i in range(len(kids)):
        collectPartMeshesInto(kids[i], out, dedupe)

def refreshPartMeshes(state):
    out = state.meshes
    set_length(out, 0)
    state.geomReady = False
    if state.wBvhs:
        set_length(state.wBvhs, 0)
    objs = state.part.objects
    dedupe = len(objs) > 1
    for i in range(len(objs)):
        o = at(objs, i)
        if o and ancestorsVisible(o):
            collectPartMeshesInto(o, out, dedupe)
    return length(out)

def refreshLocalBox(geometry, clip=None):
    pos = geometry.attributes.position if nil(got := get(clip, "clipPos")) else got
    ver = default(geometry.attributes.position.version, 0)
    if clip:
        if clip.clipPos:
            return clip.box if length(clip.verts) else None
        if clip.boxVer != ver:
            minX = math.inf
            minY = math.inf
            minZ = math.inf
            maxX = -math.inf
            maxY = -math.inf
            maxZ = -math.inf
            verts = clip.verts
            pArr = pos.array if not get(pos, "isInterleavedBufferAttribute") and pos.itemSize == 3 else None
            for k in range(len(verts)):
                vi = verts[k]
                x = y = z = undefined
                if pArr:
                    o = vi * 3
                    x = pArr[o]
                    y = pArr[o + 1]
                    z = pArr[o + 2]
                else:
                    x = pos.getX(vi)
                    y = pos.getY(vi)
                    z = pos.getZ(vi)
                if x < minX:
                    minX = x
                if x > maxX:
                    maxX = x
                if y < minY:
                    minY = y
                if y > maxY:
                    maxY = y
                if z < minZ:
                    minZ = z
                if z > maxZ:
                    maxZ = z
            clip.box.min.set(minX, minY, minZ)
            clip.box.max.set(maxX, maxY, maxZ)
            clip.boxVer = ver
        return clip.box if length(clip.verts) else None
    if not geometry.boundingBox or ver > 0 and geometry.userData._nxScBoxVer != ver:
        if not get(pos, "isInterleavedBufferAttribute") and pos.itemSize == 3:
            arr = pos.array
            n = pos.count * 3
            minX = math.inf
            minY = math.inf
            minZ = math.inf
            maxX = -math.inf
            maxY = -math.inf
            maxZ = -math.inf
            for i in irange(0, n, 3):
                x = arr[i]
                y = at(arr, i + 1)
                z = at(arr, i + 2)
                if x < minX:
                    minX = x
                if x > maxX:
                    maxX = x
                if y < minY:
                    minY = y
                if y > maxY:
                    maxY = y
                if z < minZ:
                    minZ = z
                if z > maxZ:
                    maxZ = z
            if not geometry.boundingBox:
                geometry.boundingBox = T.Box3()
            geometry.boundingBox.min.set(minX, minY, minZ)
            geometry.boundingBox.max.set(maxX, maxY, maxZ)
        else:
            geometry.computeBoundingBox()
        geometry.userData._nxScBoxVer = ver
    return geometry.boundingBox

def coarseProject(state, camera, width, height):
    """Coarse screen-space AABB from each mesh's refreshed local bounding box."""
    state.inPic = False
    state.fineDone = False
    state.fine = False
    state.tileDone = False
    state.areaPx2 = -1
    if not refreshPartMeshes(state):
        return False

    near = default(camera.near, 0.05)
    far = default(camera.far, 1000)
    ortho = bool(get(camera, "isOrthographicCamera"))
    viewMat = camera.matrixWorldInverse
    pe = camera.projectionMatrix.elements
    p0 = pe[0]
    p1 = pe[1]
    p3 = pe[3]
    p4 = pe[4]
    p5 = pe[5]
    p7 = pe[7]
    p8 = pe[8]
    p9 = pe[9]
    p11 = pe[11]
    p12 = pe[12]
    p13 = pe[13]
    p15 = pe[15]
    halfW = width * 0.5
    halfH = height * 0.5
    orthoSimple = ortho and p1 == 0 and p4 == 0 and p8 == 0 and p9 == 0
    oxScale = p0 * halfW
    oxOff = (p12 + 1) * halfW
    oyScale = -p5 * halfH
    oyOff = (1 - p13) * halfH

    sx0 = math.inf
    sy0 = math.inf
    sx1 = -math.inf
    sy1 = -math.inf
    anyFront = False
    anyBehindNear = False

    meshes = state.meshes
    meshClips = state.meshClips
    for mi in range(len(meshes)):
        m = meshes[mi]
        clip = getMeshClip(m.geometry, meshClips.get(m)) if meshClips else None
        box = refreshLocalBox(m.geometry, clip)
        if not box:
            continue
        _mvMat.multiplyMatrices(viewMat, m.matrixWorld)
        e = _mvMat.elements
        minX = box.min.x
        minY = box.min.y
        minZ = box.min.z
        maxX = box.max.x
        maxY = box.max.y
        maxZ = box.max.z

        if orthoSimple:
            mx = (minX + maxX) * 0.5
            my = (minY + maxY) * 0.5
            mz = (minZ + maxZ) * 0.5
            hx = (maxX - minX) * 0.5
            hy = (maxY - minY) * 0.5
            hz = (maxZ - minZ) * 0.5
            dMid = -(e[2] * mx + e[6] * my + e[10] * mz + e[14])
            dHalf = abs(e[2]) * hx + abs(e[6]) * hy + abs(e[10]) * hz
            if dMid + dHalf <= near or dMid - dHalf >= far:
                continue
            if dMid - dHalf <= near:
                anyBehindNear = True
            anyFront = True
            cxMid = e[0] * mx + e[4] * my + e[8] * mz + e[12]
            cxHalf = abs(e[0]) * hx + abs(e[4]) * hy + abs(e[8]) * hz
            cyMid = e[1] * mx + e[5] * my + e[9] * mz + e[13]
            cyHalf = abs(e[1]) * hx + abs(e[5]) * hy + abs(e[9]) * hz
            px0 = (cxMid - cxHalf) * oxScale + oxOff
            px1 = (cxMid + cxHalf) * oxScale + oxOff
            pyA = (cyMid - cyHalf) * oyScale + oyOff
            pyB = (cyMid + cyHalf) * oyScale + oyOff
            loX = px0 if px0 < px1 else px1
            hiX = px1 if px0 < px1 else px0
            loY = pyA if pyA < pyB else pyB
            hiY = pyB if pyA < pyB else pyA
            if loX < sx0:
                sx0 = loX
            if hiX > sx1:
                sx1 = hiX
            if loY < sy0:
                sy0 = loY
            if hiY > sy1:
                sy1 = hiY
            continue

        for c in range(8):
            lx = maxX if u32(c) & 1 else minX
            ly = maxY if u32(c) & 2 else minY
            lz = maxZ if u32(c) & 4 else minZ
            cx = e[0] * lx + e[4] * ly + e[8] * lz + e[12]
            cy = e[1] * lx + e[5] * ly + e[9] * lz + e[13]
            cz = e[2] * lx + e[6] * ly + e[10] * lz + e[14]
            depth = -cz
            if depth <= near:
                anyBehindNear = True
                continue
            if depth >= far:
                continue
            anyFront = True
            clipX = p0 * cx + p4 * cy + p8 * cz + p12
            clipY = p1 * cx + p5 * cy + p9 * cz + p13
            clipW = p3 * cx + p7 * cy + p11 * cz + p15
            invW = div(1, clipW) if abs(clipW) > 1e-9 else 1
            px = (clipX * invW + 1) * halfW
            py = (1 - clipY * invW) * halfH
            if px < sx0:
                sx0 = px
            if px > sx1:
                sx1 = px
            if py < sy0:
                sy0 = py
            if py > sy1:
                sy1 = py

    if not anyFront:
        return False
    if anyBehindNear:
        # Part straddles the near plane: expand coarse bounds so fine projection clips it accurately
        sx0 = min_pair(sx0, 0)
        sy0 = min_pair(sy0, 0)
        sx1 = max_pair(sx1, width)
        sy1 = max_pair(sy1, height)
    if sx1 <= 0 or sx0 >= width or sy1 <= 0 or sy0 >= height:
        return False

    state.inPic = True
    state.anyBehindNear = anyBehindNear
    state.cx0 = sx0
    state.cy0 = sy0
    state.cx1 = sx1
    state.cy1 = sy1
    return True

def clipTriNear(ax, ay, az, bx, by, bz, cx, cy, cz, zClip):
    """Clips one camera-space triangle against `depth = -cz >= zClip`; returns 0, 1 or 2 triangles in `_clipOut`."""
    da = -az - zClip
    db = -bz - zClip
    dc = -cz - zClip
    inA = 1 if da >= 0 else 0
    inB = 1 if db >= 0 else 0
    inC = 1 if dc >= 0 else 0
    nIn = inA + inB + inC
    if nIn == 0:
        return 0

    if nIn == 1:
        # Rotate so `p0` is inside and `p1, p2` are behind near
        p0x_2 = p0y_2 = p0z_2 = p1x_2 = p1y_2 = p1z_2 = p2x_2 = p2y_2 = p2z_2 = undefined
        if inA:
            p0x_2 = ax
            p0y_2 = ay
            p0z_2 = az
            p1x_2 = bx
            p1y_2 = by
            p1z_2 = bz
            p2x_2 = cx
            p2y_2 = cy
            p2z_2 = cz
        elif inB:
            p0x_2 = bx
            p0y_2 = by
            p0z_2 = bz
            p1x_2 = cx
            p1y_2 = cy
            p1z_2 = cz
            p2x_2 = ax
            p2y_2 = ay
            p2z_2 = az
        else:
            p0x_2 = cx
            p0y_2 = cy
            p0z_2 = cz
            p1x_2 = ax
            p1y_2 = ay
            p1z_2 = az
            p2x_2 = bx
            p2y_2 = by
            p2z_2 = bz
        t1_2 = div(-zClip - p0z_2, p1z_2 - p0z_2)
        t2_2 = div(-zClip - p0z_2, p2z_2 - p0z_2)
        _clipOut[0] = p0x_2
        _clipOut[1] = p0y_2
        _clipOut[2] = p0z_2
        _clipOut[3] = p0x_2 + (p1x_2 - p0x_2) * t1_2
        _clipOut[4] = p0y_2 + (p1y_2 - p0y_2) * t1_2
        _clipOut[5] = -zClip
        _clipOut[6] = p0x_2 + (p2x_2 - p0x_2) * t2_2
        _clipOut[7] = p0y_2 + (p2y_2 - p0y_2) * t2_2
        _clipOut[8] = -zClip
        return 1

    # nIn === 2: rotate so `p0` is behind near and `p1, p2` are inside
    p0x = p0y = p0z = p1x = p1y = p1z = p2x = p2y = p2z = undefined
    if not inA:
        p0x = ax
        p0y = ay
        p0z = az
        p1x = bx
        p1y = by
        p1z = bz
        p2x = cx
        p2y = cy
        p2z = cz
    elif not inB:
        p0x = bx
        p0y = by
        p0z = bz
        p1x = cx
        p1y = cy
        p1z = cz
        p2x = ax
        p2y = ay
        p2z = az
    else:
        p0x = cx
        p0y = cy
        p0z = cz
        p1x = ax
        p1y = ay
        p1z = az
        p2x = bx
        p2y = by
        p2z = bz
    t1 = div(-zClip - p0z, p1z - p0z)
    t2 = div(-zClip - p0z, p2z - p0z)
    q1x = p0x + (p1x - p0x) * t1
    q1y = p0y + (p1y - p0y) * t1
    q2x = p0x + (p2x - p0x) * t2
    q2y = p0y + (p2y - p0y) * t2
    _clipOut[0] = p1x
    _clipOut[1] = p1y
    _clipOut[2] = p1z
    _clipOut[3] = p2x
    _clipOut[4] = p2y
    _clipOut[5] = p2z
    _clipOut[6] = q1x
    _clipOut[7] = q1y
    _clipOut[8] = -zClip
    _clipOut[9] = p2x
    _clipOut[10] = p2y
    _clipOut[11] = p2z
    _clipOut[12] = q2x
    _clipOut[13] = q2y
    _clipOut[14] = -zClip
    _clipOut[15] = q1x
    _clipOut[16] = q1y
    _clipOut[17] = -zClip
    return 2

def projectFine(state, camera, width, height, includeBack=False):
    """Lazily projects all triangles of a part once per frame, clipping triangles that straddle `near`.
    Pass 1 culls backfaces on single-sided positive-det meshes (`includeBack = false`) to halve triangle
    counts; Pass 2 surface-gap measurement requests `includeBack = true` so `zMaxBuf` sees back faces.
    """
    global _vScreen, _vCam
    if state.fineDone and (not includeBack or state.fineHasBack):
        return state.fine
    state.fineDone = True
    state.fineHasBack = includeBack

    meshes = state.meshes
    meshClips = state.meshClips
    triTotal = 0
    for mi in range(len(meshes)):
        m = meshes[mi]
        g = m.geometry
        clip = getMeshClip(g, meshClips.get(m)) if meshClips else None
        triTotal += js_i32(whole(length(clip.indices) / 3)) if clip else js_i32((g.index.count if truthy(g.index)
            else g.attributes.position.count) / 3)
    if not triTotal:
        state.fine = False
        return False

    def ensureScreen(need):
        if length(state.screen) < need:
            next_ = Float32Array(max_pair(need, length(state.screen) * 2))
            next_.set(state.screen)
            state.screen = next_
        return state.screen
    screen = ensureScreen(triTotal * 9)

    near = default(camera.near, 0.05)
    zClip = near + 1e-4
    far = default(camera.far, 1000)
    viewMat = camera.matrixWorldInverse
    pe = camera.projectionMatrix.elements
    p0 = pe[0]
    p1 = pe[1]
    p3 = pe[3]
    p4 = pe[4]
    p5 = pe[5]
    p7 = pe[7]
    p8 = pe[8]
    p9 = pe[9]
    p11 = pe[11]
    p12 = pe[12]
    p13 = pe[13]
    p15 = pe[15]
    halfW = width * 0.5
    halfH = height * 0.5
    orthoSimple = bool(get(camera, "isOrthographicCamera")) and p1 == 0 and p4 == 0 and p8 == 0 and p9 == 0
    oxScale = p0 * halfW
    oxOff = (p12 + 1) * halfW
    oyScale = -p5 * halfH
    oyOff = (1 - p13) * halfH

    count = 0
    sx0 = math.inf
    sy0 = math.inf
    sx1 = -math.inf
    sy1 = -math.inf

    def pushCamTri(ax, ay, az, bx, by, bz, cx, cy, cz):
        nonlocal screen, count, sx0, sx1, sy0, sy1
        screen = ensureScreen((count + 1) * 9)
        off = count * 9
        pts = [ax, ay, az, bx, by, bz, cx, cy, cz]
        for k in range(3):
            vx = pts[k * 3]
            vy = pts[k * 3 + 1]
            vz = pts[k * 3 + 2]
            clipX = p0 * vx + p4 * vy + p8 * vz + p12
            clipY = p1 * vx + p5 * vy + p9 * vz + p13
            clipW = p3 * vx + p7 * vy + p11 * vz + p15
            invW = div(1, clipW) if abs(clipW) > 1e-9 else 1
            px = (clipX * invW + 1) * halfW
            py = (1 - clipY * invW) * halfH
            screen[off + k * 3] = px
            screen[off + k * 3 + 1] = py
            screen[off + k * 3 + 2] = -vz
            if px < sx0:
                sx0 = px
            if px > sx1:
                sx1 = px
            if py < sy0:
                sy0 = py
            if py > sy1:
                sy1 = py
        count += 1

    for mi in range(len(meshes)):
        m = meshes[mi]
        g = m.geometry
        clip = getMeshClip(g, meshClips.get(m)) if meshClips else None
        pos = g.attributes.position if nil(got := get(clip, "clipPos")) else got
        vCount = pos.count
        if len(_vScreen) < vCount * 3:
            _vScreen = Float32Array(vCount * 3)
        if len(_vCam) < vCount * 3:
            _vCam = Float32Array(vCount * 3)

        # Backface cull single-sided positive-det meshes when `includeBack` is false (Y-down screen: FrontSide => area < 0)
        cullMode = 0
        if not includeBack and truthy(m.material) and not isinstance(m.material, list):
            side = m.material.side
            if side != T.DoubleSide and m.matrixWorld.determinant() > 0:
                cullMode = 1 if side == T.FrontSide else 2

        _mvMat.multiplyMatrices(viewMat, m.matrixWorld)
        e = _mvMat.elements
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
        pArr = pos.array if not get(pos, "isInterleavedBufferAttribute") and pos.itemSize == 3 else None

        verts = clip.verts if clip else None
        loopLen = len(verts) if truthy(verts) else vCount
        for k in irange(loopLen):
            vi = at(verts, k) if truthy(verts) else k
            lx = ly = lz = undefined
            if pArr:
                po = vi * 3
                lx = pArr[po]
                ly = pArr[po + 1]
                lz = pArr[po + 2]
            else:
                lx = pos.getX(vi)
                ly = pos.getY(vi)
                lz = pos.getZ(vi)
            cx = e0 * lx + e4 * ly + e8 * lz + e12
            cy = e1 * lx + e5 * ly + e9 * lz + e13
            cz = e2 * lx + e6 * ly + e10 * lz + e14
            vo = vi * 3
            _vCam[vo] = cx
            _vCam[vo + 1] = cy
            _vCam[vo + 2] = cz
            depth = -cz
            if depth <= near:
                _vScreen[vo + 2] = -1
                continue
            if depth >= far:
                _vScreen[vo + 2] = -2
                continue
            if orthoSimple:
                _vScreen[vo] = cx * oxScale + oxOff
                _vScreen[vo + 1] = cy * oyScale + oyOff
            else:
                clipX = p0 * cx + p4 * cy + p8 * cz + p12
                clipY = p1 * cx + p5 * cy + p9 * cz + p13
                clipW = p3 * cx + p7 * cy + p11 * cz + p15
                invW = div(1, clipW) if abs(clipW) > 1e-9 else 1
                _vScreen[vo] = (clipX * invW + 1) * halfW
                _vScreen[vo + 1] = (1 - clipY * invW) * halfH
            _vScreen[vo + 2] = depth

        idxArr = clip.indices if clip else g.index.array if truthy(g.index) else None
        n = length(clip.indices) if clip else g.index.count if truthy(g.index) else vCount
        i = 0
        while i + 2 < n:
            o0 = (at(idxArr, i) if truthy(idxArr) else i) * 3
            o1 = (at(idxArr, i + 1) if truthy(idxArr) else i + 1) * 3
            o2 = (at(idxArr, i + 2) if truthy(idxArr) else i + 2) * 3
            d0 = _vScreen[o0 + 2]
            d1 = _vScreen[o1 + 2]
            d2 = _vScreen[o2 + 2]
            if d0 == -2 or d1 == -2 or d2 == -2:
                i += 3
                continue

            if d0 > 0 and d1 > 0 and d2 > 0:
                x0 = _vScreen[o0]
                y0 = _vScreen[o0 + 1]
                x1 = _vScreen[o1]
                y1 = _vScreen[o1 + 1]
                x2 = _vScreen[o2]
                y2 = _vScreen[o2 + 1]
                if cullMode != 0:
                    area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0)
                    if area >= -1e-7 if cullMode == 1 else area <= 1e-7:
                        i += 3
                        continue
                off = count * 9
                if off + 9 > len(screen):
                    screen = ensureScreen(off + 9)
                screen[off] = x0
                screen[off + 1] = y0
                screen[off + 2] = d0
                screen[off + 3] = x1
                screen[off + 4] = y1
                screen[off + 5] = d1
                screen[off + 6] = x2
                screen[off + 7] = y2
                screen[off + 8] = d2
                if x0 < sx0:
                    sx0 = x0
                if x0 > sx1:
                    sx1 = x0
                if y0 < sy0:
                    sy0 = y0
                if y0 > sy1:
                    sy1 = y0
                if x1 < sx0:
                    sx0 = x1
                if x1 > sx1:
                    sx1 = x1
                if y1 < sy0:
                    sy0 = y1
                if y1 > sy1:
                    sy1 = y1
                if x2 < sx0:
                    sx0 = x2
                if x2 > sx1:
                    sx1 = x2
                if y2 < sy0:
                    sy0 = y2
                if y2 > sy1:
                    sy1 = y2
                count += 1
            elif d0 > 0 or d1 > 0 or d2 > 0:
                nt = clipTriNear(_vCam[o0], _vCam[o0 + 1], _vCam[o0 + 2], _vCam[o1], _vCam[o1 + 1], _vCam[o1 + 2],
                    _vCam[o2], _vCam[o2 + 1], _vCam[o2 + 2], zClip)
                for t in range(nt):
                    co = t * 9
                    pushCamTri(_clipOut[co], _clipOut[co + 1], _clipOut[co + 2], _clipOut[co + 3], _clipOut[co + 4],
                        _clipOut[co + 5], _clipOut[co + 6], _clipOut[co + 7], _clipOut[co + 8])
            i += 3

    state.triCount = count
    state.sx0 = sx0
    state.sy0 = sy0
    state.sx1 = sx1
    state.sy1 = sy1
    state.fine = count > 0
    return state.fine

def rasterDepth(state, x0, y0, x1, y1, wCells, hCells, perspective, zMinBuf, zMaxBuf=None):
    """Rasterizes projected triangles into a `wCells x hCells` depth buffer over `[x0, y0, x1, y1]`.
    Depth is metres along the line of sight; perspective cameras interpolate `1 / depth`.
    When `zMaxBuf` is provided, tracks both nearest (`zMinBuf`) and farthest (`zMaxBuf`) surfaces
    per cell so surface-to-surface sight-line gaps exclude the front object's thickness.
    """
    totalCells = wCells * hCells
    fill(zMinBuf, math.inf, 0, totalCells)
    if zMaxBuf:
        fill(zMaxBuf, -math.inf, 0, totalCells)
    w = x1 - x0
    h = y1 - y0
    if not (w > 0 and h > 0):
        return 0
    invCw = div(wCells, w)
    invCh = div(hCells, h)
    s = state.screen
    n = state.triCount * 9
    maxXCell = wCells - 1
    maxYCell = hCells - 1
    covered = 0

    for i in irange(0, n, 9):
        sx0 = s[i]
        sx1 = s[i + 3]
        sx2 = s[i + 6]
        if sx0 < x0 and sx1 < x0 and sx2 < x0 or sx0 > x1 and sx1 > x1 and sx2 > x1:
            continue
        sy0 = s[i + 1]
        sy1 = s[i + 4]
        sy2 = s[i + 7]
        if sy0 < y0 and sy1 < y0 and sy2 < y0 or sy0 > y1 and sy1 > y1 and sy2 > y1:
            continue

        ax = (sx0 - x0) * invCw
        ay = (sy0 - y0) * invCh
        ad = s[i + 2]
        bx = (sx1 - x0) * invCw
        by = (sy1 - y0) * invCh
        bd = s[i + 5]
        cx = (sx2 - x0) * invCw
        cy = (sy2 - y0) * invCh
        cd = s[i + 8]

        minX = max_pair(0, math.ceil(min_(ax, bx, cx) - 0.5))
        maxX = min_pair(maxXCell, math.floor(max_(ax, bx, cx) - 0.5))
        if minX > maxX:
            continue
        minY = max_pair(0, math.ceil(min_(ay, by, cy) - 0.5))
        maxY = min_pair(maxYCell, math.floor(max_(ay, by, cy) - 0.5))
        if minY > maxY:
            continue

        area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
        if area > -1e-9 and area < 1e-9:
            continue
        invArea = div(1, area)

        if minX == maxX and minY == maxY:
            px = minX + 0.5
            py = minY + 0.5
            w0 = ((cx - bx) * (py - by) - (cy - by) * (px - bx)) * invArea
            if w0 < -1e-9:
                continue
            w1 = ((ax - cx) * (py - cy) - (ay - cy) * (px - cx)) * invArea
            if w1 < -1e-9:
                continue
            w2 = 1 - w0 - w1
            if w2 < -1e-9:
                continue
            d = div(1, div(w0, ad) + div(w1, bd) + div(w2, cd)) if perspective else w0 * ad + w1 * bd + w2 * cd
            idx = minY * wCells + minX
            if at(zMinBuf, idx) == math.inf:
                covered += 1
            if d < zMinBuf[idx]:
                zMinBuf[idx] = d
            if zMaxBuf and d > zMaxBuf[idx]:
                zMaxBuf[idx] = d
            continue

        ia = div(1, ad) if perspective else ad
        ib = div(1, bd) if perspective else bd
        ic = div(1, cd) if perspective else cd

        dw0x = -(cy - by) * invArea
        dw0y = (cx - bx) * invArea
        dw1x = -(ay - cy) * invArea
        dw1y = (ax - cx) * invArea
        dw2x = -(by - ay) * invArea
        dw2y = (bx - ax) * invArea

        px0 = minX + 0.5
        py0 = minY + 0.5
        w0Row = ((cx - bx) * (py0 - by) - (cy - by) * (px0 - bx)) * invArea
        w1Row = ((ax - cx) * (py0 - cy) - (ay - cy) * (px0 - cx)) * invArea
        w2Row = ((bx - ax) * (py0 - ay) - (by - ay) * (px0 - ax)) * invArea

        for gy in irange(minY, maxY, last=True):
            w0 = w0Row
            w1 = w1Row
            w2 = w2Row
            row = gy * wCells
            for gx in irange(minX, maxX, last=True):
                if w0 >= -1e-9 and w1 >= -1e-9 and w2 >= -1e-9:
                    interp = w0 * ia + w1 * ib + w2 * ic
                    d = div(1, interp) if perspective else interp
                    idx = row + gx
                    if at(zMinBuf, idx) == math.inf:
                        covered += 1
                    if d < zMinBuf[idx]:
                        zMinBuf[idx] = d
                    if zMaxBuf and d > zMaxBuf[idx]:
                        zMaxBuf[idx] = d
                w0 += dw0x
                w1 += dw1x
                w2 += dw2x
            w0Row += dw0y
            w1Row += dw1y
            w2Row += dw2y
    return covered

def ensurePartTile(state, width, height, grid, perspective):
    """Rasterizes a part ONCE per frame into a rectangular pixel-fitted min-depth tile and computes `areaPx2`."""
    if state.tileDone:
        return state.areaPx2 > 0
    state.tileDone = True
    x0 = max_pair(0, state.sx0)
    y0 = max_pair(0, state.sy0)
    x1 = min_pair(width, state.sx1)
    y1 = min_pair(height, state.sy1)
    state.tileX0 = x0
    state.tileY0 = y0
    state.tileX1 = x1
    state.tileY1 = y1
    if not (x1 > x0 and y1 > y0):
        state.areaPx2 = 0
        return False
    tw = min_pair(grid, max_pair(16, math.ceil(x1 - x0)))
    th = min_pair(grid, max_pair(16, math.ceil(y1 - y0)))
    state.tileW = tw
    state.tileH = th
    n = tw * th
    if not state.tileMin or length(state.tileMin) < n:
        state.tileMin = Float32Array(n)
    cnt = rasterDepth(state, x0, y0, x1, y1, tw, th, perspective, state.tileMin, None)
    state.areaPx2 = cnt * div(x1 - x0, tw) * div(y1 - y0, th)
    return cnt > 0

def tileOverlapsWindow(state, ix0, iy0, ix1, iy1):
    """Fast check whether any occupied cell of `state`'s cached tile (padded by 1 cell) meets `[ix0, iy0, ix1, iy1]`."""
    bw = state.tileX1 - state.tileX0
    bh = state.tileY1 - state.tileY0
    if not (bw > 0 and bh > 0):
        return False
    tw = state.tileW
    th = state.tileH
    c0 = max_pair(0, math.floor(div(ix0 - state.tileX0, bw) * tw) - 1)
    c1 = min_pair(tw - 1, math.floor(div(ix1 - state.tileX0, bw) * tw) + 1)
    r0 = max_pair(0, math.floor(div(iy0 - state.tileY0, bh) * th) - 1)
    r1 = min_pair(th - 1, math.floor(div(iy1 - state.tileY0, bh) * th) + 1)
    tMin = state.tileMin
    for r in irange(r0, r1, last=True):
        off = r * tw
        for c in irange(c0, c1, last=True):
            if at(tMin, off + c) != math.inf:
                return True
    return False

def canReusePartTile(state, iw, ih, minSpan):
    bw = state.tileX1 - state.tileX0
    bh = state.tileY1 - state.tileY0
    okX = bw <= 2.0 * iw or iw >= minSpan and bw <= 2.0 * state.tileW
    okY = bh <= 2.0 * ih or ih >= minSpan and bh <= 2.0 * state.tileH
    return okX and okY

def partTileStillValid(state, camMatEl):
    """Checks whether a part's meshes, transforms, vertex data and camera match the cached tile."""
    if not state.cacheValid or length(state.meshes) != state.cacheMeshCount:
        return False
    ce = state.cacheCam
    for i in range(16):
        if at(ce, i) != at(camMatEl, i):
            return False
    meshes = state.meshes
    cMeshes = state.cacheMeshes
    cMats = state.cacheMats
    cVers = state.cacheVers
    for mi in range(len(meshes)):
        m = meshes[mi]
        if m != at(cMeshes, mi):
            return False
        e = m.matrixWorld.elements
        off = mi * 16
        for k in range(16):
            if at(cMats, off + k) != at(e, k):
                return False
        ver = default(m.geometry.attributes.position.version, 0)
        if ver != at(cVers, mi):
            # Single-mesh cloth parts can bump `position.version` even when that limb stayed still;
            # verify exact vertex bit-equality before discarding the cached tile.
            if len(meshes) != 1 or not state.cacheVerts:
                return False
            g = m.geometry
            clip = getMeshClip(g, state.meshClips.get(m)) if state.meshClips else None
            pos = g.attributes.position if nil(got := get(clip, "clipPos")) else got
            if get(pos, "isInterleavedBufferAttribute") or pos.itemSize != 3:
                return False
            pArr = pos.array
            cv = state.cacheVerts
            verts = clip.verts if clip else None
            if truthy(verts):
                if len(cv) != len(verts) * 3:
                    return False
                for k in range(len(verts)):
                    po = verts[k] * 3
                    co = k * 3
                    if at(cv, co) != at(pArr, po) or at(cv, co + 1) != at(pArr, po + 1) or at(cv, co + 2) != at(pArr,
                            po + 2):
                        state.movedStreak = default(state.movedStreak, 0) + 1
                        return False
            else:
                len_ = pos.count * 3
                if len(cv) != len_:
                    return False
                for k in irange(len_):
                    if at(cv, k) != at(pArr, k):
                        state.movedStreak = default(state.movedStreak, 0) + 1
                        return False
            cVers[mi] = ver
    state.movedStreak = 0
    return True

def savePartTileCache(state, camMatEl):
    meshes = state.meshes
    n = len(meshes)
    if not state.cacheCam:
        state.cacheCam = Float64Array(16)
    for i in range(16):
        state.cacheCam[i] = camMatEl[i]
    if not state.cacheMeshes or length(state.cacheMeshes) < n:
        state.cacheMeshes = [undefined] * n
        state.cacheVers = Int32Array(n)
        state.cacheMats = Float64Array(n * 16)
    state.cacheMeshCount = n
    for mi in range(n):
        m = meshes[mi]
        state.cacheMeshes[mi] = m
        state.cacheVers[mi] = default(m.geometry.attributes.position.version, 0)
        e = m.matrixWorld.elements
        off = mi * 16
        for k in range(16):
            state.cacheMats[off + k] = e[k]
    if n == 1 and state.cacheVers[0] > 0 and (default(state.movedStreak, 0) < 2 or u32(default(state.movedStreak,
            0)) & 15 == 0):
        m = meshes[0]
        g = m.geometry
        clip = getMeshClip(g, state.meshClips.get(m)) if state.meshClips else None
        pos = g.attributes.position if nil(got := get(clip, "clipPos")) else got
        if not get(pos, "isInterleavedBufferAttribute") and pos.itemSize == 3:
            pArr = pos.array
            verts = clip.verts if clip else None
            need = (len(verts) if truthy(verts) else pos.count) * 3
            if not state.cacheVerts or length(state.cacheVerts) != need:
                state.cacheVerts = Float32Array(need)
            cv = state.cacheVerts
            if truthy(verts):
                for k in range(len(verts)):
                    po = verts[k] * 3
                    co = k * 3
                    cv[co] = pArr[po]
                    cv[co + 1] = pArr[po + 1]
                    cv[co + 2] = pArr[po + 2]
            else:
                cv.set(memoryview(pArr)[0:need])
        else:
            state.cacheVerts = None
    else:
        state.cacheVerts = None
    state.cacheAreaPx2 = state.areaPx2
    state.cacheGen = default(state.cacheGen, 0) + 1
    state.cacheValid = True

def rasterDenseIndexedFront(vs, idxArr, n, tw, th, zMinBuf, perspective):
    """Monomorphic hot-path rasterizer for dense FrontSide indexed meshes (zero branch bloat inside V8 loop)."""
    maxXCell = tw - 1
    maxYCell = th - 1
    covered = 0
    if not perspective:
        i = 0
        while i + 2 < n:
            o0 = idxArr[i] * 3
            o1 = idxArr[i + 1] * 3
            o2 = idxArr[i + 2] * 3
            ax = vs[o0]
            bx = vs[o1]
            cx = vs[o2]
            ay = at(vs, o0 + 1)
            by = at(vs, o1 + 1)
            cy = at(vs, o2 + 1)
            area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
            if area >= -1e-9:
                i += 3
                continue

            loX = (ax if ax < cx else cx) if ax < bx else bx if bx < cx else cx
            if loX > maxXCell:
                i += 3
                continue
            hiX = (ax if ax > cx else cx) if ax > bx else bx if bx > cx else cx
            if hiX < 0:
                i += 3
                continue
            minX = 0 if loX <= 0 else math.ceil(loX)
            maxX = maxXCell if hiX >= maxXCell else math.floor(hiX)
            if minX > maxX:
                i += 3
                continue

            loY = (ay if ay < cy else cy) if ay < by else by if by < cy else cy
            if loY > maxYCell:
                i += 3
                continue
            hiY = (ay if ay > cy else cy) if ay > by else by if by > cy else cy
            if hiY < 0:
                i += 3
                continue
            minY = 0 if loY <= 0 else math.ceil(loY)
            maxY = maxYCell if hiY >= maxYCell else math.floor(hiY)
            if minY > maxY:
                i += 3
                continue

            ad = at(vs, o0 + 2)
            bd = at(vs, o1 + 2)
            cd = at(vs, o2 + 2)
            if minX == maxX and minY == maxY:
                d = (ad if ad < cd else cd) if ad < bd else bd if bd < cd else cd
                idx = minY * tw + minX
                if at(zMinBuf, idx) == math.inf:
                    covered += 1
                if d < zMinBuf[idx]:
                    zMinBuf[idx] = d
                i += 3
                continue

            invArea = div(1, area)
            dw0x = -(cy - by) * invArea
            dw0y = (cx - bx) * invArea
            dw1x = -(ay - cy) * invArea
            dw1y = (ax - cx) * invArea
            dw2x = -(by - ay) * invArea
            dw2y = (bx - ax) * invArea
            w0Row = ((cx - bx) * (minY - by) - (cy - by) * (minX - bx)) * invArea
            w1Row = ((ax - cx) * (minY - cy) - (ay - cy) * (minX - cx)) * invArea
            w2Row = ((bx - ax) * (minY - ay) - (by - ay) * (minX - ax)) * invArea

            for gy in irange(minY, maxY, last=True):
                w0 = w0Row
                w1 = w1Row
                w2 = w2Row
                row = gy * tw
                for gx in irange(minX, maxX, last=True):
                    if w0 >= -1e-9 and w1 >= -1e-9 and w2 >= -1e-9:
                        d = w0 * ad + w1 * bd + w2 * cd
                        idx = row + gx
                        if at(zMinBuf, idx) == math.inf:
                            covered += 1
                        if d < zMinBuf[idx]:
                            zMinBuf[idx] = d
                    w0 += dw0x
                    w1 += dw1x
                    w2 += dw2x
                w0Row += dw0y
                w1Row += dw1y
                w2Row += dw2y
            i += 3
        return covered

    i = 0
    while i + 2 < n:
        o0 = idxArr[i] * 3
        o1 = idxArr[i + 1] * 3
        o2 = idxArr[i + 2] * 3
        ax = vs[o0]
        bx = vs[o1]
        cx = vs[o2]
        ay = at(vs, o0 + 1)
        by = at(vs, o1 + 1)
        cy = at(vs, o2 + 1)
        area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
        if area >= -1e-9:
            i += 3
            continue

        loX = (ax if ax < cx else cx) if ax < bx else bx if bx < cx else cx
        if loX > maxXCell:
            i += 3
            continue
        hiX = (ax if ax > cx else cx) if ax > bx else bx if bx > cx else cx
        if hiX < 0:
            i += 3
            continue
        minX = 0 if loX <= 0 else math.ceil(loX)
        maxX = maxXCell if hiX >= maxXCell else math.floor(hiX)
        if minX > maxX:
            i += 3
            continue

        loY = (ay if ay < cy else cy) if ay < by else by if by < cy else cy
        if loY > maxYCell:
            i += 3
            continue
        hiY = (ay if ay > cy else cy) if ay > by else by if by > cy else cy
        if hiY < 0:
            i += 3
            continue
        minY = 0 if loY <= 0 else math.ceil(loY)
        maxY = maxYCell if hiY >= maxYCell else math.floor(hiY)
        if minY > maxY:
            i += 3
            continue

        ad = at(vs, o0 + 2)
        bd = at(vs, o1 + 2)
        cd = at(vs, o2 + 2)
        if minX == maxX and minY == maxY:
            d = (ad if ad < cd else cd) if ad < bd else bd if bd < cd else cd
            idx = minY * tw + minX
            if at(zMinBuf, idx) == math.inf:
                covered += 1
            if d < zMinBuf[idx]:
                zMinBuf[idx] = d
            i += 3
            continue

        invArea = div(1, area)
        ia = div(1, ad)
        ib = div(1, bd)
        ic = div(1, cd)
        dw0x = -(cy - by) * invArea
        dw0y = (cx - bx) * invArea
        dw1x = -(ay - cy) * invArea
        dw1y = (ax - cx) * invArea
        dw2x = -(by - ay) * invArea
        dw2y = (bx - ax) * invArea
        w0Row = ((cx - bx) * (minY - by) - (cy - by) * (minX - bx)) * invArea
        w1Row = ((ax - cx) * (minY - cy) - (ay - cy) * (minX - cx)) * invArea
        w2Row = ((bx - ax) * (minY - ay) - (by - ay) * (minX - ax)) * invArea

        for gy in irange(minY, maxY, last=True):
            w0 = w0Row
            w1 = w1Row
            w2 = w2Row
            row = gy * tw
            for gx in irange(minX, maxX, last=True):
                if w0 >= -1e-9 and w1 >= -1e-9 and w2 >= -1e-9:
                    d = div(1, w0 * ia + w1 * ib + w2 * ic)
                    idx = row + gx
                    if at(zMinBuf, idx) == math.inf:
                        covered += 1
                    if d < zMinBuf[idx]:
                        zMinBuf[idx] = d
                w0 += dw0x
                w1 += dw1x
                w2 += dw2x
            w0Row += dw0y
            w1Row += dw1y
            w2Row += dw2y
        i += 3
    return covered

def ensurePartTileFast(state, camera, camMatEl, width, height, grid, perspective):
    """Fused Pass-1 projection + direct min-depth tile rasterizer (zero `state.screen` copy).
    Supports both single-mesh parts (hands/sleeves/tools) and multi-mesh parts (articulated hands).
    Falls back to `projectFine` + `ensurePartTile` only when any vertex is behind `camera.near`.
    """
    global _vScreen
    if state.tileDone:
        return state.areaPx2 > 0
    if partTileStillValid(state, camMatEl):
        state.tileDone = True
        state.fineDone = False
        state.fine = state.cacheAreaPx2 > 0
        state.areaPx2 = state.cacheAreaPx2
        return state.areaPx2 > 0
    meshes = state.meshes
    if state.anyBehindNear or len(meshes) == 0:
        if not projectFine(state, camera, width, height, False):
            state.tileDone = True
            state.areaPx2 = 0
            return False
        ok = ensurePartTile(state, width, height, grid, perspective)
        if ok:
            savePartTileCache(state, camMatEl)
        return ok

    state.tileDone = True
    state.fineDone = False
    multi = len(meshes) > 1
    near = default(camera.near, 0.05)
    far = default(camera.far, 1000)
    pe = camera.projectionMatrix.elements
    p0 = pe[0]
    p1 = pe[1]
    p3 = pe[3]
    p4 = pe[4]
    p5 = pe[5]
    p7 = pe[7]
    p8 = pe[8]
    p9 = pe[9]
    p11 = pe[11]
    p12 = pe[12]
    p13 = pe[13]
    p15 = pe[15]
    halfW = width * 0.5
    halfH = height * 0.5
    orthoSimple = not perspective and p1 == 0 and p4 == 0 and p8 == 0 and p9 == 0
    oxScale = p0 * halfW
    oxOff = (p12 + 1) * halfW
    oyScale = -p5 * halfH
    oyOff = (1 - p13) * halfH

    x0 = 0
    y0 = 0
    x1 = 0
    y1 = 0
    tw = 0
    th = 0
    invCw = 0
    invCh = 0
    xOff = 0
    yOff = 0
    zMinBuf = None
    covered = 0
    sx0 = math.inf
    sy0 = math.inf
    sx1 = -math.inf
    sy1 = -math.inf

    if multi:
        x0 = max_pair(0, state.cx0)
        y0 = max_pair(0, state.cy0)
        x1 = min_pair(width, state.cx1)
        y1 = min_pair(height, state.cy1)
        state.tileX0 = x0
        state.tileY0 = y0
        state.tileX1 = x1
        state.tileY1 = y1
        if not (x1 > x0 and y1 > y0):
            state.areaPx2 = 0
            state.fine = False
            return False
        tw = min_pair(grid, max_pair(16, math.ceil(x1 - x0)))
        th = min_pair(grid, max_pair(16, math.ceil(y1 - y0)))
        state.tileW = tw
        state.tileH = th
        totalCells = tw * th
        if not state.tileMin or length(state.tileMin) < totalCells:
            state.tileMin = Float32Array(totalCells)
        zMinBuf = state.tileMin
        fill(zMinBuf, math.inf, 0, totalCells)
        invCw = div(tw, x1 - x0)
        invCh = div(th, y1 - y0)
        xOff = x0 * invCw + 0.5
        yOff = y0 * invCh + 0.5

    for mi in range(len(meshes)):
        m = meshes[mi]
        g = m.geometry
        clip = getMeshClip(g, state.meshClips.get(m)) if state.meshClips else None
        pos = g.attributes.position if nil(got := get(clip, "clipPos")) else got
        vCount = pos.count
        if not vCount:
            continue
        if len(_vScreen) < vCount * 3:
            _vScreen = Float32Array(vCount * 3)

        cullMode = 0
        if truthy(m.material) and not isinstance(m.material, list):
            side = m.material.side
            if side != T.DoubleSide and m.matrixWorld.determinant() > 0:
                cullMode = 1 if side == T.FrontSide else 2

        _mvMat.multiplyMatrices(camera.matrixWorldInverse, m.matrixWorld)
        e = _mvMat.elements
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
        pArr = pos.array if not get(pos, "isInterleavedBufferAttribute") and pos.itemSize == 3 else None
        verts = clip.verts if clip else None
        loopLen = len(verts) if truthy(verts) else vCount

        anyClip = False
        anyFar = False
        if orthoSimple and truthy(pArr):
            m0 = e0 * oxScale
            m4 = e4 * oxScale
            m8 = e8 * oxScale
            m12 = e12 * oxScale + oxOff
            m1 = e1 * oyScale
            m5 = e5 * oyScale
            m9 = e9 * oyScale
            m13 = e13 * oyScale + oyOff
            if not multi:
                if truthy(verts):
                    for k in irange(loopLen):
                        po = verts[k] * 3
                        lx = pArr[po]
                        ly = at(pArr, po + 1)
                        lz = at(pArr, po + 2)
                        depth = -(e2 * lx + e6 * ly + e10 * lz + e14)
                        if depth <= near:
                            anyClip = True
                            break
                        if depth >= far:
                            anyFar = True
                            _vScreen[po + 2] = -2
                            continue
                        px = m0 * lx + m4 * ly + m8 * lz + m12
                        py = m1 * lx + m5 * ly + m9 * lz + m13
                        if px < sx0:
                            sx0 = px
                        if px > sx1:
                            sx1 = px
                        if py < sy0:
                            sy0 = py
                        if py > sy1:
                            sy1 = py
                        _vScreen[po] = px
                        _vScreen[po + 1] = py
                        _vScreen[po + 2] = depth
                else:
                    for vi in irange(vCount):
                        po = vi * 3
                        lx = pArr[po]
                        ly = at(pArr, po + 1)
                        lz = at(pArr, po + 2)
                        depth = -(e2 * lx + e6 * ly + e10 * lz + e14)
                        if depth <= near:
                            anyClip = True
                            break
                        if depth >= far:
                            anyFar = True
                            _vScreen[po + 2] = -2
                            continue
                        px = m0 * lx + m4 * ly + m8 * lz + m12
                        py = m1 * lx + m5 * ly + m9 * lz + m13
                        if px < sx0:
                            sx0 = px
                        if px > sx1:
                            sx1 = px
                        if py < sy0:
                            sy0 = py
                        if py > sy1:
                            sy1 = py
                        _vScreen[po] = px
                        _vScreen[po + 1] = py
                        _vScreen[po + 2] = depth
            else:
                for k in irange(loopLen):
                    po = (at(verts, k) if truthy(verts) else k) * 3
                    lx = pArr[po]
                    ly = at(pArr, po + 1)
                    lz = at(pArr, po + 2)
                    depth = -(e2 * lx + e6 * ly + e10 * lz + e14)
                    if depth <= near:
                        anyClip = True
                        break
                    if depth >= far:
                        anyFar = True
                        _vScreen[po + 2] = -2
                        continue
                    px = m0 * lx + m4 * ly + m8 * lz + m12
                    py = m1 * lx + m5 * ly + m9 * lz + m13
                    if px < sx0:
                        sx0 = px
                    if px > sx1:
                        sx1 = px
                    if py < sy0:
                        sy0 = py
                    if py > sy1:
                        sy1 = py
                    _vScreen[po] = px * invCw - xOff
                    _vScreen[po + 1] = py * invCh - yOff
                    _vScreen[po + 2] = depth
        else:
            for k in irange(loopLen):
                vi = at(verts, k) if truthy(verts) else k
                lx = ly = lz = undefined
                if truthy(pArr):
                    po = vi * 3
                    lx = pArr[po]
                    ly = pArr[po + 1]
                    lz = pArr[po + 2]
                else:
                    lx = pos.getX(vi)
                    ly = pos.getY(vi)
                    lz = pos.getZ(vi)
                cx = e0 * lx + e4 * ly + e8 * lz + e12
                cy = e1 * lx + e5 * ly + e9 * lz + e13
                cz = e2 * lx + e6 * ly + e10 * lz + e14
                depth = -cz
                vo = vi * 3
                if depth <= near:
                    anyClip = True
                    break
                if depth >= far:
                    anyFar = True
                    _vScreen[vo + 2] = -2
                    continue
                px = py = undefined
                if orthoSimple:
                    px = cx * oxScale + oxOff
                    py = cy * oyScale + oyOff
                else:
                    clipX = p0 * cx + p4 * cy + p8 * cz + p12
                    clipY = p1 * cx + p5 * cy + p9 * cz + p13
                    clipW = p3 * cx + p7 * cy + p11 * cz + p15
                    invW = div(1, clipW) if abs(clipW) > 1e-9 else 1
                    px = (clipX * invW + 1) * halfW
                    py = (1 - clipY * invW) * halfH
                if px < sx0:
                    sx0 = px
                if px > sx1:
                    sx1 = px
                if py < sy0:
                    sy0 = py
                if py > sy1:
                    sy1 = py
                _vScreen[vo] = px * invCw - xOff if multi else px
                _vScreen[vo + 1] = py * invCh - yOff if multi else py
                _vScreen[vo + 2] = depth

        if anyClip:
            state.tileDone = False
            if not projectFine(state, camera, width, height, False):
                state.tileDone = True
                state.areaPx2 = 0
                return False
            ok = ensurePartTile(state, width, height, grid, perspective)
            if ok:
                savePartTileCache(state, camMatEl)
            return ok

        if not multi:
            x0 = max_pair(0, sx0)
            y0 = max_pair(0, sy0)
            x1 = min_pair(width, sx1)
            y1 = min_pair(height, sy1)
            state.tileX0 = x0
            state.tileY0 = y0
            state.tileX1 = x1
            state.tileY1 = y1
            if not (x1 > x0 and y1 > y0):
                state.areaPx2 = 0
                state.fine = False
                return False
            tw = min_pair(grid, max_pair(16, math.ceil(x1 - x0)))
            th = min_pair(grid, max_pair(16, math.ceil(y1 - y0)))
            state.tileW = tw
            state.tileH = th
            totalCells = tw * th
            if not state.tileMin or length(state.tileMin) < totalCells:
                state.tileMin = Float32Array(totalCells)
            zMinBuf = state.tileMin
            fill(zMinBuf, math.inf, 0, totalCells)
            invCw = div(tw, x1 - x0)
            invCh = div(th, y1 - y0)
            xOff = x0 * invCw + 0.5
            yOff = y0 * invCh + 0.5
            if truthy(verts):
                for k in irange(loopLen):
                    po = verts[k] * 3
                    if _vScreen[po + 2] > 0:
                        _vScreen[po] = _vScreen[po] * invCw - xOff
                        _vScreen[po + 1] = _vScreen[po + 1] * invCh - yOff
            else:
                for vi in irange(vCount):
                    po = vi * 3
                    if _vScreen[po + 2] > 0:
                        _vScreen[po] = _vScreen[po] * invCw - xOff
                        _vScreen[po + 1] = _vScreen[po + 1] * invCh - yOff

        idxArr = clip.indices if clip else g.index.array if truthy(g.index) else None
        n = length(clip.indices) if clip else g.index.count if truthy(g.index) else vCount
        vs = _vScreen
        if truthy(idxArr) and not anyFar and cullMode == 1 and n >= 1500:
            covered += rasterDenseIndexedFront(vs, idxArr, n, tw, th, zMinBuf, perspective)
            continue

        maxXCell = tw - 1
        maxYCell = th - 1
        denseMicro = multi or n >= 1500

        i = 0
        while i + 2 < n:
            o0 = (at(idxArr, i) if truthy(idxArr) else i) * 3
            o1 = (at(idxArr, i + 1) if truthy(idxArr) else i + 1) * 3
            o2 = (at(idxArr, i + 2) if truthy(idxArr) else i + 2) * 3
            ad = vs[o0 + 2]
            bd = vs[o1 + 2]
            cd = vs[o2 + 2]
            if ad <= 0 or bd <= 0 or cd <= 0:
                i += 3
                continue

            ax = vs[o0]
            bx = vs[o1]
            cx = vs[o2]
            loX = (ax if ax < cx else cx) if ax < bx else bx if bx < cx else cx
            if loX > maxXCell:
                i += 3
                continue
            hiX = (ax if ax > cx else cx) if ax > bx else bx if bx > cx else cx
            if hiX < 0:
                i += 3
                continue
            minX = 0 if loX <= 0 else math.ceil(loX)
            maxX = maxXCell if hiX >= maxXCell else math.floor(hiX)
            if minX > maxX:
                i += 3
                continue

            ay = vs[o0 + 1]
            by = vs[o1 + 1]
            cy = vs[o2 + 1]
            loY = (ay if ay < cy else cy) if ay < by else by if by < cy else cy
            if loY > maxYCell:
                i += 3
                continue
            hiY = (ay if ay > cy else cy) if ay > by else by if by > cy else cy
            if hiY < 0:
                i += 3
                continue
            minY = 0 if loY <= 0 else math.ceil(loY)
            maxY = maxYCell if hiY >= maxYCell else math.floor(hiY)
            if minY > maxY:
                i += 3
                continue

            area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax)
            if cullMode != 0:
                if area >= -1e-9 if cullMode == 1 else area <= 1e-9:
                    i += 3
                    continue
            elif area > -1e-9 and area < 1e-9:
                i += 3
                continue

            if minX == maxX and minY == maxY:
                d = undefined
                if denseMicro:
                    d = (ad if ad < cd else cd) if ad < bd else bd if bd < cd else cd
                else:
                    invArea_2 = div(1, area)
                    w0 = ((cx - bx) * (minY - by) - (cy - by) * (minX - bx)) * invArea_2
                    if w0 < -1e-9:
                        i += 3
                        continue
                    w1 = ((ax - cx) * (minY - cy) - (ay - cy) * (minX - cx)) * invArea_2
                    if w1 < -1e-9:
                        i += 3
                        continue
                    w2 = 1 - w0 - w1
                    if w2 < -1e-9:
                        i += 3
                        continue
                    d = div(1, div(w0, ad) + div(w1, bd) + div(w2, cd)) if perspective else w0 * ad + w1 * bd + w2 * cd
                idx = minY * tw + minX
                if at(zMinBuf, idx) == math.inf:
                    covered += 1
                if d < zMinBuf[idx]:
                    zMinBuf[idx] = d
                i += 3
                continue
            invArea = div(1, area)

            ia = div(1, ad) if perspective else ad
            ib = div(1, bd) if perspective else bd
            ic = div(1, cd) if perspective else cd
            dw0x = -(cy - by) * invArea
            dw0y = (cx - bx) * invArea
            dw1x = -(ay - cy) * invArea
            dw1y = (ax - cx) * invArea
            dw2x = -(by - ay) * invArea
            dw2y = (bx - ax) * invArea
            w0Row = ((cx - bx) * (minY - by) - (cy - by) * (minX - bx)) * invArea
            w1Row = ((ax - cx) * (minY - cy) - (ay - cy) * (minX - cx)) * invArea
            w2Row = ((bx - ax) * (minY - ay) - (by - ay) * (minX - ax)) * invArea

            for gy in irange(minY, maxY, last=True):
                w0 = w0Row
                w1 = w1Row
                w2 = w2Row
                row = gy * tw
                for gx in irange(minX, maxX, last=True):
                    if w0 >= -1e-9 and w1 >= -1e-9 and w2 >= -1e-9:
                        interp = w0 * ia + w1 * ib + w2 * ic
                        d = div(1, interp) if perspective else interp
                        idx = row + gx
                        if at(zMinBuf, idx) == math.inf:
                            covered += 1
                        if d < zMinBuf[idx]:
                            zMinBuf[idx] = d
                    w0 += dw0x
                    w1 += dw1x
                    w2 += dw2x
                w0Row += dw0y
                w1Row += dw1y
                w2Row += dw2y
            i += 3

    state.sx0 = sx0

    state.sy0 = sy0

    state.sx1 = sx1

    state.sy1 = sy1
    state.areaPx2 = covered * div(x1 - x0, tw) * div(y1 - y0, th) if covered > 0 else 0
    state.fine = covered > 0
    if state.fine:
        savePartTileCache(state, camMatEl)
    return state.fine

def fillWindowMinDepth(state, camera, ix0, iy0, ix1, iy1, width, height, grid, wCells, hCells, minSpan, perspective,
        zMinOut):
    """Fills `zMinOut` (`wCells x hCells`) over `[ix0, iy0, ix1, iy1]` from cached tile or exact `rasterDepth`."""
    if not state.tileDone and not ensurePartTile(state, width, height, grid, perspective):
        return 0
    if not state.areaPx2 > 0 or not tileOverlapsWindow(state, ix0, iy0, ix1, iy1):
        return 0
    if canReusePartTile(state, ix1 - ix0, iy1 - iy0, minSpan):
        tMin = state.tileMin
        tw = state.tileW
        th = state.tileH
        bw = state.tileX1 - state.tileX0
        bh = state.tileY1 - state.tileY0
        cellW = div(ix1 - ix0, wCells)
        cellH = div(iy1 - iy0, hCells)
        scaleX = div(tw, bw)
        scaleY = div(th, bh)
        offX = (ix0 + 0.5 * cellW - state.tileX0) * scaleX
        stepX = cellW * scaleX
        offY = (iy0 + 0.5 * cellH - state.tileY0) * scaleY
        stepY = cellH * scaleY
        maxC = tw - 1
        maxR = th - 1
        covered = 0
        for gy in irange(hCells):
            ty = js_i32(offY + gy * stepY)
            if ty < 0:
                ty = 0
            elif ty > maxR:
                ty = maxR
            srcRow = ty * tw
            dstRow = gy * wCells
            for gx in irange(wCells):
                tx = js_i32(offX + gx * stepX)
                if tx < 0:
                    tx = 0
                elif tx > maxC:
                    tx = maxC
                dMin = tMin[srcRow + tx]
                zMinOut[dstRow + gx] = dMin
                if dMin != math.inf:
                    covered += 1
        return covered
    if not projectFine(state, camera, width, height, False):
        return 0
    return rasterDepth(state, ix0, iy0, ix1, iy1, wCells, hCells, perspective, zMinOut, None)

def unprojectPixelToWorld(px, py, depth, camera, width, height, out):
    """Exact 3D world point on camera ray through pixel `(px, py)` at camera-space depth `depth`."""
    nx = div(px, width) * 2 - 1
    ny = 1 - div(py, height) * 2
    pe = camera.projectionMatrix.elements
    cx = undefined
    cy = undefined
    if get(camera, "isOrthographicCamera"):
        cx = div(nx - pe[12], pe[0])
        cy = div(ny - pe[13], pe[5])
    else:
        cx = div((nx + pe[8]) * depth, pe[0])
        cy = div((ny + pe[9]) * depth, pe[5])
    return out.set(cx, cy, -depth).applyMatrix4(camera.matrixWorld)

# ---------------------------------------------------------------------------
# Pass 2: Exact Dual-Tree `buildTriBVH` Surface-to-Surface Distance
# ---------------------------------------------------------------------------
def getCachedLocalBVH(geometry, clip=None):
    pos = geometry.attributes.position if nil(got := get(clip, "clipPos")) else got
    ver = default(geometry.attributes.position.version, 0)
    if clip:
        if clip.bvh and clip.bvhVer == ver:
            return clip.bvh
        clip.bvh = buildTriBVH(Obj(attributes=Obj(position=pos), index=clip.indexAttr))
        clip.bvhVer = ver
        return clip.bvh
    cached = _bvhCache.get(geometry)
    if cached and cached.version == ver and cached.count == pos.count:
        return cached.bvh
    bvh = buildTriBVH(geometry)
    _bvhCache.set(geometry, Obj(version=ver, count=pos.count, bvh=bvh))
    return bvh

def uniformScaleSq(matrixWorld):
    """Returns uniform squared scale when `matrixWorld` is a uniform similarity transform, else 0."""
    e = matrixWorld.elements
    s0 = e[0] * e[0] + e[1] * e[1] + e[2] * e[2]
    if not s0 > 1e-12:
        return 0
    s1 = e[4] * e[4] + e[5] * e[5] + e[6] * e[6]
    s2 = e[8] * e[8] + e[9] * e[9] + e[10] * e[10]
    tol = 1e-4 * s0
    if abs(s1 - s0) > tol or abs(s2 - s0) > tol:
        return 0
    d01 = e[0] * e[4] + e[1] * e[5] + e[2] * e[6]
    d02 = e[0] * e[8] + e[1] * e[9] + e[2] * e[10]
    d12 = e[4] * e[8] + e[5] * e[9] + e[6] * e[10]
    if abs(d01) > tol or abs(d02) > tol or abs(d12) > tol:
        return 0
    return s0

def buildWorldBVH(mesh, clip=None):
    pos = mesh.geometry.attributes.position if nil(got := get(clip, "clipPos")) else got
    n = pos.count
    worldArr = Float32Array(n * 3)
    e = mesh.matrixWorld.elements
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
    pArr = pos.array if not get(pos, "isInterleavedBufferAttribute") and pos.itemSize == 3 else None
    for i in irange(n):
        x = y = z = undefined
        if truthy(pArr):
            o_2 = i * 3
            x = pArr[o_2]
            y = pArr[o_2 + 1]
            z = pArr[o_2 + 2]
        else:
            x = pos.getX(i)
            y = pos.getY(i)
            z = pos.getZ(i)
        o = i * 3
        worldArr[o] = e0 * x + e4 * y + e8 * z + e12
        worldArr[o + 1] = e1 * x + e5 * y + e9 * z + e13
        worldArr[o + 2] = e2 * x + e6 * y + e10 * z + e14
    return buildTriBVH(Obj(attributes=Obj(position=T.BufferAttribute(worldArr, 3)),
        index=clip.indexAttr if clip else mesh.geometry.index))

def boxBoxGapSq(a, b):
    dx = max_(0, a.min.x - b.max.x, b.min.x - a.max.x)
    dy = max_(0, a.min.y - b.max.y, b.min.y - a.max.y)
    dz = max_(0, a.min.z - b.max.z, b.min.z - a.max.z)
    return dx * dx + dy * dy + dz * dz

def ptTriDistSq(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz):
    """Exact scalar squared distance from point `(px,py,pz)` to triangle `(ax,ay,az)-(bx,by,bz)-(cx,cy,cz)`."""
    abx = bx - ax
    aby = by - ay
    abz = bz - az
    acx = cx - ax
    acy = cy - ay
    acz = cz - az
    apx = px - ax
    apy = py - ay
    apz = pz - az
    d1 = abx * apx + aby * apy + abz * apz
    d2 = acx * apx + acy * apy + acz * apz
    if d1 <= 0 and d2 <= 0:
        return apx * apx + apy * apy + apz * apz

    bpx = px - bx
    bpy = py - by
    bpz = pz - bz
    d3 = abx * bpx + aby * bpy + abz * bpz
    d4 = acx * bpx + acy * bpy + acz * bpz
    if d3 >= 0 and d4 <= d3:
        return bpx * bpx + bpy * bpy + bpz * bpz

    vc = d1 * d4 - d3 * d2
    if vc <= 0 and d1 >= 0 and d3 <= 0:
        v_2 = div(d1, d1 - d3)
        dx_2 = apx - v_2 * abx
        dy_2 = apy - v_2 * aby
        dz_2 = apz - v_2 * abz
        return dx_2 * dx_2 + dy_2 * dy_2 + dz_2 * dz_2

    cpx = px - cx
    cpy = py - cy
    cpz = pz - cz
    d5 = abx * cpx + aby * cpy + abz * cpz
    d6 = acx * cpx + acy * cpy + acz * cpz
    if d6 >= 0 and d5 <= d6:
        return cpx * cpx + cpy * cpy + cpz * cpz

    vb = d5 * d2 - d1 * d6
    if vb <= 0 and d2 >= 0 and d6 <= 0:
        w_2 = div(d2, d2 - d6)
        dx_2 = apx - w_2 * acx
        dy_2 = apy - w_2 * acy
        dz_2 = apz - w_2 * acz
        return dx_2 * dx_2 + dy_2 * dy_2 + dz_2 * dz_2

    va = d3 * d6 - d5 * d4
    if va <= 0 and d4 - d3 >= 0 and d5 - d6 >= 0:
        w_2 = div(d4 - d3, d4 - d3 + (d5 - d6))
        dx_2 = bpx - w_2 * (cx - bx)
        dy_2 = bpy - w_2 * (cy - by)
        dz_2 = bpz - w_2 * (cz - bz)
        return dx_2 * dx_2 + dy_2 * dy_2 + dz_2 * dz_2

    denom = div(1, va + vb + vc)
    v = vb * denom
    w = vc * denom
    dx = apx - v * abx - w * acx
    dy = apy - v * aby - w * acy
    dz = apz - v * abz - w * acz
    return dx * dx + dy * dy + dz * dz

def triTriDistSq(A, ia, B, ib, bestSq, pruneSq=undefined):
    """Exact squared distance between two 3D triangles `A[ia..ia+8]` and `B[ib..ib+8]` (0 if intersecting)."""
    if pruneSq is undefined:
        pruneSq = bestSq
    # Fast triangle AABB pre-check against pruneSq
    ax0 = min_(A[ia], A[ia + 3], A[ia + 6])
    ax1 = max_(A[ia], A[ia + 3], A[ia + 6])
    bx0 = min_(B[ib], B[ib + 3], B[ib + 6])
    bx1 = max_(B[ib], B[ib + 3], B[ib + 6])
    gx = max_(0, ax0 - bx1, bx0 - ax1)
    if gx * gx >= pruneSq:
        return bestSq

    ay0 = min_(A[ia + 1], A[ia + 4], A[ia + 7])
    ay1 = max_(A[ia + 1], A[ia + 4], A[ia + 7])
    by0 = min_(B[ib + 1], B[ib + 4], B[ib + 7])
    by1 = max_(B[ib + 1], B[ib + 4], B[ib + 7])
    gy = max_(0, ay0 - by1, by0 - ay1)
    if gx * gx + gy * gy >= pruneSq:
        return bestSq

    az0 = min_(A[ia + 2], A[ia + 5], A[ia + 8])
    az1 = max_(A[ia + 2], A[ia + 5], A[ia + 8])
    bz0 = min_(B[ib + 2], B[ib + 5], B[ib + 8])
    bz1 = max_(B[ib + 2], B[ib + 5], B[ib + 8])
    gz = max_(0, az0 - bz1, bz0 - az1)
    triBoxGapSq = gx * gx + gy * gy + gz * gz
    if triBoxGapSq >= pruneSq:
        return bestSq

    if triBoxGapSq == 0 and triTriIntersect(A, ia, B, ib):
        return 0

    dSq = bestSq
    minVertSq = math.inf
    a0x = A[ia]
    a0y = at(A, ia + 1)
    a0z = at(A, ia + 2)
    a1x = at(A, ia + 3)
    a1y = at(A, ia + 4)
    a1z = at(A, ia + 5)
    a2x = at(A, ia + 6)
    a2y = at(A, ia + 7)
    a2z = at(A, ia + 8)
    b0x = B[ib]
    b0y = at(B, ib + 1)
    b0z = at(B, ib + 2)
    b1x = at(B, ib + 3)
    b1y = at(B, ib + 4)
    b1z = at(B, ib + 5)
    b2x = at(B, ib + 6)
    b2y = at(B, ib + 7)
    b2z = at(B, ib + 8)

    # 3 vertices of A to triangle B
    c = ptTriDistSq(a0x, a0y, a0z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z)
    if c < minVertSq:
        minVertSq = c
    if c < dSq:
        dSq = c
    c = ptTriDistSq(a1x, a1y, a1z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z)
    if c < minVertSq:
        minVertSq = c
    if c < dSq:
        dSq = c
    c = ptTriDistSq(a2x, a2y, a2z, b0x, b0y, b0z, b1x, b1y, b1z, b2x, b2y, b2z)
    if c < minVertSq:
        minVertSq = c
    if c < dSq:
        dSq = c

    # 3 vertices of B to triangle A
    c = ptTriDistSq(b0x, b0y, b0z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z)
    if c < minVertSq:
        minVertSq = c
    if c < dSq:
        dSq = c
    c = ptTriDistSq(b1x, b1y, b1z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z)
    if c < minVertSq:
        minVertSq = c
    if c < dSq:
        dSq = c
    c = ptTriDistSq(b2x, b2y, b2z, a0x, a0y, a0z, a1x, a1y, a1z, a2x, a2y, a2z)
    if c < minVertSq:
        minVertSq = c
    if c < dSq:
        dSq = c
    if dSq <= 1e-12:
        return dSq

    # Exact orthogonal optimality bound for interior edge-edge closest points:
    # if closest points (p, q) are interior to edges eA, eB, then (p-q) is perpendicular to both,
    # so minVertSq <= d^2 + 0.25 * min(maxEA, maxEB) => d^2 >= minVertSq - 0.25 * min(maxEA, maxEB).
    eA0 = (A[ia + 3] - A[ia]) ** 2 + (A[ia + 4] - A[ia + 1]) ** 2 + (A[ia + 5] - A[ia + 2]) ** 2
    eA1 = (A[ia + 6] - A[ia + 3]) ** 2 + (A[ia + 7] - A[ia + 4]) ** 2 + (A[ia + 8] - A[ia + 5]) ** 2
    eA2 = (A[ia] - A[ia + 6]) ** 2 + (A[ia + 1] - A[ia + 7]) ** 2 + (A[ia + 2] - A[ia + 8]) ** 2
    maxEA = (eA0 if eA0 > eA2 else eA2) if eA0 > eA1 else eA1 if eA1 > eA2 else eA2
    eB0 = (B[ib + 3] - B[ib]) ** 2 + (B[ib + 4] - B[ib + 1]) ** 2 + (B[ib + 5] - B[ib + 2]) ** 2
    eB1 = (B[ib + 6] - B[ib + 3]) ** 2 + (B[ib + 7] - B[ib + 4]) ** 2 + (B[ib + 8] - B[ib + 5]) ** 2
    eB2 = (B[ib] - B[ib + 6]) ** 2 + (B[ib + 1] - B[ib + 7]) ** 2 + (B[ib + 2] - B[ib + 8]) ** 2
    maxEB = (eB0 if eB0 > eB2 else eB2) if eB0 > eB1 else eB1 if eB1 > eB2 else eB2
    cutSq = dSq if dSq < pruneSq else pruneSq
    if minVertSq - 0.25 * (maxEA if maxEA < maxEB else maxEB) >= cutSq:
        return dSq

    # 9 edge-to-edge pairs
    for ea in range(3):
        a0 = ia + ea * 3
        a1 = ia + (ea + 1) % 3 * 3
        p0x = A[a0]
        p0y = at(A, a0 + 1)
        p0z = at(A, a0 + 2)
        p1x = A[a1]
        p1y = at(A, a1 + 1)
        p1z = at(A, a1 + 2)
        for eb in range(3):
            b0 = ib + eb * 3
            b1 = ib + (eb + 1) % 3 * 3
            c_2 = distSegmentSegmentSq(p0x, p0y, p0z, p1x, p1y, p1z, B[b0], B[b0 + 1], B[b0 + 2], B[b1], B[b1 + 1],
                B[b1 + 2])
            if c_2 < dSq:
                dSq = c_2
    return dSq

def transformedNodeGapSq(fA, offA, fB, offB, e, s0, s1, s2, orthoCols):
    """Lower-bound squared gap between `bvhA` node (transformed by `e` into B's space) and `bvhB` node."""
    mx = (fA[offA] + fA[offA + 3]) * 0.5
    my = (fA[offA + 1] + fA[offA + 4]) * 0.5
    mz = (fA[offA + 2] + fA[offA + 5]) * 0.5
    hx = (fA[offA + 3] - fA[offA]) * 0.5
    hy = (fA[offA + 4] - fA[offA + 1]) * 0.5
    hz = (fA[offA + 5] - fA[offA + 2]) * 0.5

    cx = e[0] * mx + e[4] * my + e[8] * mz + e[12]
    cy = e[1] * mx + e[5] * my + e[9] * mz + e[13]
    cz = e[2] * mx + e[6] * my + e[10] * mz + e[14]
    ex = abs(e[0]) * hx + abs(e[4]) * hy + abs(e[8]) * hz
    ey = abs(e[1]) * hx + abs(e[5]) * hy + abs(e[9]) * hz
    ez = abs(e[2]) * hx + abs(e[6]) * hy + abs(e[10]) * hz

    dx = max_(0, cx - ex - fB[offB + 3], fB[offB] - (cx + ex))
    dy = max_(0, cy - ey - fB[offB + 4], fB[offB + 1] - (cy + ey))
    dz = max_(0, cz - ez - fB[offB + 5], fB[offB + 2] - (cz + ez))
    aabbSq = dx * dx + dy * dy + dz * dz

    # Rotation-invariant bounding-sphere lower bound (exact for all orthogonal-column TRS transforms)
    if orthoCols:
        mbx = (fB[offB] + fB[offB + 3]) * 0.5
        mby = (fB[offB + 1] + fB[offB + 4]) * 0.5
        mbz = (fB[offB + 2] + fB[offB + 5]) * 0.5
        hbx = (fB[offB + 3] - fB[offB]) * 0.5
        hby = (fB[offB + 4] - fB[offB + 1]) * 0.5
        hbz = (fB[offB + 5] - fB[offB + 2]) * 0.5
        cDist = math.hypot(cx - mbx, cy - mby, cz - mbz)
        rSum = math.sqrt(s0 * hx * hx + s1 * hy * hy + s2 * hz * hz) + math.sqrt(hbx * hbx + hby * hby + hbz * hbz)
        if cDist > rSum:
            spSq = (cDist - rSum) * (cDist - rSum)
            if spSq > aabbSq:
                return spSq
    return aabbSq

def nodeExtentSq(f, off, s0=1, s1=1, s2=1):
    dx = f[off + 3] - f[off]
    dy = f[off + 4] - f[off + 1]
    dz = f[off + 5] - f[off + 2]
    return dx * dx * s0 + dy * dy * s1 + dz * dz * s2

def dualBvhDistSq(bvhA, bvhB, matAB, bestSq, stopSq, eps=undefined):
    """Best-first exact triangle-to-triangle squared distance between two BVHs (`bvhA` transformed by `matAB`).
    When `eps > 0`, stops once the remaining lower bound is within `eps` of `sqrt(bestSq)`.
    """
    if eps is undefined:
        eps = 0
    fA = bvhA.nodesF32
    iA = bvhA.nodesI32
    trisA = bvhA.tris
    fB = bvhB.nodesF32
    iB = bvhB.nodesI32
    trisB = bvhB.tris
    e = matAB.elements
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
    s0 = e0 * e0 + e1 * e1 + e2 * e2
    s1 = e4 * e4 + e5 * e5 + e6 * e6
    s2 = e8 * e8 + e9 * e9 + e10 * e10
    tolOrtho = 1e-4 * max_(s0, s1, s2, 1e-12)
    orthoCols = abs(e0 * e4 + e1 * e5 + e2 * e6) <= tolOrtho and abs(e0 * e8 + e1 * e9 + e2
        * e10) <= tolOrtho and abs(e4 * e8 + e5 * e9 + e6 * e10) <= tolOrtho

    def updatePrune(bSq):
        if not eps > 0 or not is_finite(bSq):
            return bSq
        b = math.sqrt(bSq) - eps
        return b * b if b > 0 else 0
    pruneSq = updatePrune(bestSq)

    rootGap = transformedNodeGapSq(fA, 0, fB, 0, e, s0, s1, s2, orthoCols)
    if rootGap >= pruneSq:
        return bestSq

    def evalLeafPair(offA, offB):
        nonlocal bestSq, pruneSq
        startA = ~js_i32(iA[offA + 6])
        countA = at(iA, offA + 7)
        startB = ~js_i32(iB[offB + 6])
        countB = at(iB, offB + 7)
        for t in irange(countA):
            src = (startA + t) * 9
            dst = t * 9
            for k in range(0, 9, 3):
                x = trisA[src + k]
                y = trisA[src + k + 1]
                z = trisA[src + k + 2]
                _leafTrisA[dst + k] = e0 * x + e4 * y + e8 * z + e12
                _leafTrisA[dst + k + 1] = e1 * x + e5 * y + e9 * z + e13
                _leafTrisA[dst + k + 2] = e2 * x + e6 * y + e10 * z + e14
        for ta in irange(countA):
            oa = ta * 9
            for tb in irange(countB):
                tdSq = triTriDistSq(_leafTrisA, oa, trisB, (startB + tb) * 9, bestSq, pruneSq)
                if tdSq < bestSq:
                    bestSq = tdSq
                    pruneSq = updatePrune(bestSq)
                    if bestSq < stopSq or bestSq <= 1e-12:
                        return True
        return False

    # Greedy descent to one close leaf pair to seed a tight upper bound before heap traversal
    gA = 0
    gB = 0
    while True:
        oA = gA * 8
        oB = gB * 8
        mA = at(iA, oA + 6)
        mB = at(iB, oB + 6)
        if mA < 0 and mB < 0:
            break
        if mB < 0 or mA >= 0 and nodeExtentSq(fA, oA, s0, s1, s2) >= nodeExtentSq(fB, oB):
            c1 = mA
            c2 = at(iA, oA + 7)
            gA = c1 if transformedNodeGapSq(fA, c1 * 8, fB, oB, e, s0, s1, s2, orthoCols) <= transformedNodeGapSq(fA,
                c2 * 8, fB, oB, e, s0, s1, s2, orthoCols) else c2
        else:
            c1 = mB
            c2 = at(iB, oB + 7)
            gB = c1 if transformedNodeGapSq(fA, oA, fB, c1 * 8, e, s0, s1, s2, orthoCols) <= transformedNodeGapSq(fA,
                oA, fB, c2 * 8, e, s0, s1, s2, orthoCols) else c2
    if evalLeafPair(gA * 8, gB * 8):
        return bestSq
    if rootGap >= pruneSq:
        return bestSq

    hLen = 0
    def pushHeap(a, b, d):
        nonlocal hLen
        global _heapCap, _heapA, _heapB, _heapD
        if hLen >= _heapCap:
            _heapCap *= 2
            nA = Int32Array(_heapCap)
            nA.set(_heapA)
            _heapA = nA
            nB = Int32Array(_heapCap)
            nB.set(_heapB)
            _heapB = nB
            nD = Float64Array(_heapCap)
            nD.set(_heapD)
            _heapD = nD
        idx = (hLen := hLen + 1) - 1
        while idx > 0:
            parent = js_i32(idx - 1) >> 1
            if _heapD[parent] <= d:
                break
            _heapA[idx] = _heapA[parent]
            _heapB[idx] = _heapB[parent]
            _heapD[idx] = _heapD[parent]
            idx = parent
        _heapA[idx] = a
        _heapB[idx] = b
        _heapD[idx] = d

    pushHeap(0, 0, rootGap)

    while hLen > 0:
        dGap = _heapD[0]
        if dGap >= pruneSq:
            break
        nA = _heapA[0]
        nB = _heapB[0]
        hLen -= 1
        if hLen > 0:
            lastA = _heapA[hLen]
            lastB = _heapB[hLen]
            lastD = _heapD[hLen]
            idx = 0
            while True:
                l = idx * 2 + 1
                if l >= hLen:
                    break
                r = l + 1
                sm = r if r < hLen and _heapD[r] < _heapD[l] else l
                if lastD <= _heapD[sm]:
                    break
                _heapA[idx] = _heapA[sm]
                _heapB[idx] = _heapB[sm]
                _heapD[idx] = _heapD[sm]
                idx = sm
            _heapA[idx] = lastA
            _heapB[idx] = lastB
            _heapD[idx] = lastD

        offA = nA * 8
        offB = nB * 8
        metaA = at(iA, offA + 6)
        metaB = at(iB, offB + 6)

        if metaA < 0 and metaB < 0:
            if nA == gA and nB == gB:
                continue
            if evalLeafPair(offA, offB):
                return bestSq
        elif metaB < 0 or metaA >= 0 and nodeExtentSq(fA, offA, s0, s1, s2) >= nodeExtentSq(fB, offB):
            c1 = metaA
            c2 = at(iA, offA + 7)
            g1 = transformedNodeGapSq(fA, c1 * 8, fB, offB, e, s0, s1, s2, orthoCols)
            if g1 < pruneSq:
                pushHeap(c1, nB, g1)
            g2 = transformedNodeGapSq(fA, c2 * 8, fB, offB, e, s0, s1, s2, orthoCols)
            if g2 < pruneSq:
                pushHeap(c2, nB, g2)
        else:
            c1 = metaB
            c2 = at(iB, offB + 7)
            g1 = transformedNodeGapSq(fA, offA, fB, c1 * 8, e, s0, s1, s2, orthoCols)
            if g1 < pruneSq:
                pushHeap(nA, c1, g1)
            g2 = transformedNodeGapSq(fA, offA, fB, c2 * 8, e, s0, s1, s2, orthoCols)
            if g2 < pruneSq:
                pushHeap(nA, c2, g2)
    return bestSq

def ensureFrameGeom(state):
    if state.geomReady:
        return
    state.geomReady = True
    meshes = state.meshes
    meshClips = state.meshClips
    n = len(meshes)
    if not state.clips:
        state.clips = []
        state.wBoxes = []
        state.uScales = []
        state.wBvhs = []
        state.wVerts = []
    set_length(state.clips, n)
    set_length(state.wBoxes, n)
    set_length(state.uScales, n)
    set_length(state.wBvhs, n)
    set_length(state.wVerts, n)
    for i in range(n):
        m = meshes[i]
        clip = getMeshClip(m.geometry, meshClips.get(m)) if meshClips else None
        put(state.clips, i, clip)
        put(state.wBoxes, i, worldBoxOfMesh(m, clip))
        put(state.uScales, i, uniformScaleSq(m.matrixWorld))
        put(state.wBvhs, i, None)
        put(state.wVerts, i, None)

def ensureWorldVerts(state, i):
    out = at(state.wVerts, i)
    if out:
        return out
    m = state.meshes[i]
    clip = at(state.clips, i)
    pos = m.geometry.attributes.position if nil(got := get(clip, "clipPos")) else got
    vCount = pos.count
    out = Float32Array(vCount * 3)
    e = m.matrixWorld.elements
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
    pArr = pos.array if not get(pos, "isInterleavedBufferAttribute") and pos.itemSize == 3 else None
    verts = clip.verts if clip else None
    len_ = len(verts) if truthy(verts) else vCount
    for k in irange(len_):
        vi = at(verts, k) if truthy(verts) else k
        x = y = z = undefined
        if pArr:
            o_2 = vi * 3
            x = pArr[o_2]
            y = pArr[o_2 + 1]
            z = pArr[o_2 + 2]
        else:
            x = pos.getX(vi)
            y = pos.getY(vi)
            z = pos.getZ(vi)
        o = vi * 3
        out[o] = e0 * x + e4 * y + e8 * z + e12
        out[o + 1] = e1 * x + e5 * y + e9 * z + e13
        out[o + 2] = e2 * x + e6 * y + e10 * z + e14
    put(state.wVerts, i, out)
    return out

def deformingMeshDistSq(sa, i, sb, j, bestSq, stopSq, eps):
    """Exact world-AABB-culled surface-to-surface distance for deforming meshes (`pos.version > 0`)
    without rebuilding a full BVH every frame. Provably within `eps` of exact triangle-to-triangle distance.
    """
    global _filtTrisA, _filtTrisB
    mA = sa.meshes[i]
    clipA = at(sa.clips, i)
    boxA = sa.wBoxes[i]
    mB = sb.meshes[j]
    clipB = at(sb.clips, j)
    boxB = sb.wBoxes[j]
    wA = ensureWorldVerts(sa, i)
    wB = ensureWorldVerts(sb, j)
    vertsA = clipA.verts if clipA else None
    vertsB = clipB.verts if clipB else None
    lenA = length(vertsA) if vertsA else mA.geometry.attributes.position.count
    lenB = length(vertsB) if vertsB else mB.geometry.attributes.position.count
    if not lenA or not lenB:
        return bestSq

    def nearestVert(wArr, verts, len_, qx, qy, qz):
        minD = math.inf
        bestVi = 0
        for k in irange(len_):
            vi = at(verts, k) if truthy(verts) else k
            o = vi * 3
            dx = wArr[o] - qx
            dy = wArr[o + 1] - qy
            dz = wArr[o + 2] - qz
            d = dx * dx + dy * dy + dz * dz
            if d < minD:
                minD = d
                bestVi = vi
        return Obj(vi=bestVi, dSq=minD)

    # Two-step alternating vertex seed to establish a tight exact upper bound in microseconds
    qx = (boxB.min.x + boxB.max.x) * 0.5
    qy = (boxB.min.y + boxB.max.y) * 0.5
    qz = (boxB.min.z + boxB.max.z) * 0.5
    rA = nearestVert(wA, vertsA, lenA, qx, qy, qz)
    oA = rA.vi * 3
    rB = nearestVert(wB, vertsB, lenB, wA[oA], wA[oA + 1], wA[oA + 2])
    if rB.dSq < bestSq:
        bestSq = rB.dSq
    oB = rB.vi * 3
    rA = nearestVert(wA, vertsA, lenA, wB[oB], wB[oB + 1], wB[oB + 2])
    if rA.dSq < bestSq:
        bestSq = rA.dSq
    oA = rA.vi * 3
    rB = nearestVert(wB, vertsB, lenB, wA[oA], wA[oA + 1], wA[oA + 2])
    if rB.dSq < bestSq:
        bestSq = rB.dSq
    if bestSq < stopSq or bestSq <= 1e-12:
        return bestSq

    def updatePrune(bSq):
        if not eps > 0 or not is_finite(bSq):
            return bSq
        b = math.sqrt(bSq) - eps
        return b * b if b > 0 else 0
    pruneSq = updatePrune(bestSq)
    if boxBoxGapSq(boxA, boxB) >= pruneSq:
        return bestSq

    # Exact triangle AABB cull of A against B's world box
    idxA = clipA.indices if clipA else mA.geometry.index.array if truthy(mA.geometry.index) else None
    nIdxA = length(clipA.indices) if clipA else mA.geometry.index.count if truthy(mA.geometry.index) else mA.geometry.attributes.position.count
    bMinX = boxB.min.x
    bMinY = boxB.min.y
    bMinZ = boxB.min.z
    bMaxX = boxB.max.x
    bMaxY = boxB.max.y
    bMaxZ = boxB.max.z
    fAx0 = math.inf
    fAy0 = math.inf
    fAz0 = math.inf
    fAx1 = -math.inf
    fAy1 = -math.inf
    fAz1 = -math.inf
    nA = 0

    t = 0
    while t + 2 < nIdxA:
        p0 = (at(idxA, t) if truthy(idxA) else t) * 3
        p1 = (at(idxA, t + 1) if truthy(idxA) else t + 1) * 3
        p2 = (at(idxA, t + 2) if truthy(idxA) else t + 2) * 3
        x0 = wA[p0]
        y0 = at(wA, p0 + 1)
        z0 = at(wA, p0 + 2)
        x1 = wA[p1]
        y1 = at(wA, p1 + 1)
        z1 = at(wA, p1 + 2)
        x2 = wA[p2]
        y2 = at(wA, p2 + 1)
        z2 = at(wA, p2 + 2)
        tx0 = (x0 if x0 < x2 else x2) if x0 < x1 else x1 if x1 < x2 else x2
        tx1 = (x0 if x0 > x2 else x2) if x0 > x1 else x1 if x1 > x2 else x2
        gx = tx0 - bMaxX if tx0 > bMaxX else bMinX - tx1 if bMinX > tx1 else 0
        if gx * gx >= pruneSq:
            t += 3
            continue
        ty0 = (y0 if y0 < y2 else y2) if y0 < y1 else y1 if y1 < y2 else y2
        ty1 = (y0 if y0 > y2 else y2) if y0 > y1 else y1 if y1 > y2 else y2
        gy = ty0 - bMaxY if ty0 > bMaxY else bMinY - ty1 if bMinY > ty1 else 0
        if gx * gx + gy * gy >= pruneSq:
            t += 3
            continue
        tz0 = (z0 if z0 < z2 else z2) if z0 < z1 else z1 if z1 < z2 else z2
        tz1 = (z0 if z0 > z2 else z2) if z0 > z1 else z1 if z1 > z2 else z2
        gz = tz0 - bMaxZ if tz0 > bMaxZ else bMinZ - tz1 if bMinZ > tz1 else 0
        if gx * gx + gy * gy + gz * gz >= pruneSq:
            t += 3
            continue

        if (nA + 1) * 9 > len(_filtTrisA):
            next_ = Float32Array(len(_filtTrisA) * 2)
            next_.set(_filtTrisA)
            _filtTrisA = next_
        dst = nA * 9
        _filtTrisA[dst] = x0
        _filtTrisA[dst + 1] = y0
        _filtTrisA[dst + 2] = z0
        _filtTrisA[dst + 3] = x1
        _filtTrisA[dst + 4] = y1
        _filtTrisA[dst + 5] = z1
        _filtTrisA[dst + 6] = x2
        _filtTrisA[dst + 7] = y2
        _filtTrisA[dst + 8] = z2
        nA += 1
        if tx0 < fAx0:
            fAx0 = tx0
        if tx1 > fAx1:
            fAx1 = tx1
        if ty0 < fAy0:
            fAy0 = ty0
        if ty1 > fAy1:
            fAy1 = ty1
        if tz0 < fAz0:
            fAz0 = tz0
        if tz1 > fAz1:
            fAz1 = tz1
        t += 3
    if not nA:
        return bestSq

    # Exact triangle AABB cull of B against filtered A's tight world box
    idxB = clipB.indices if clipB else mB.geometry.index.array if truthy(mB.geometry.index) else None
    nIdxB = length(clipB.indices) if clipB else mB.geometry.index.count if truthy(mB.geometry.index) else mB.geometry.attributes.position.count
    nB = 0

    t = 0
    while t + 2 < nIdxB:
        p0 = (at(idxB, t) if truthy(idxB) else t) * 3
        p1 = (at(idxB, t + 1) if truthy(idxB) else t + 1) * 3
        p2 = (at(idxB, t + 2) if truthy(idxB) else t + 2) * 3
        x0 = wB[p0]
        y0 = at(wB, p0 + 1)
        z0 = at(wB, p0 + 2)
        x1 = wB[p1]
        y1 = at(wB, p1 + 1)
        z1 = at(wB, p1 + 2)
        x2 = wB[p2]
        y2 = at(wB, p2 + 1)
        z2 = at(wB, p2 + 2)
        tx0 = (x0 if x0 < x2 else x2) if x0 < x1 else x1 if x1 < x2 else x2
        tx1 = (x0 if x0 > x2 else x2) if x0 > x1 else x1 if x1 > x2 else x2
        gx = tx0 - fAx1 if tx0 > fAx1 else fAx0 - tx1 if fAx0 > tx1 else 0
        if gx * gx >= pruneSq:
            t += 3
            continue
        ty0 = (y0 if y0 < y2 else y2) if y0 < y1 else y1 if y1 < y2 else y2
        ty1 = (y0 if y0 > y2 else y2) if y0 > y1 else y1 if y1 > y2 else y2
        gy = ty0 - fAy1 if ty0 > fAy1 else fAy0 - ty1 if fAy0 > ty1 else 0
        if gx * gx + gy * gy >= pruneSq:
            t += 3
            continue
        tz0 = (z0 if z0 < z2 else z2) if z0 < z1 else z1 if z1 < z2 else z2
        tz1 = (z0 if z0 > z2 else z2) if z0 > z1 else z1 if z1 > z2 else z2
        gz = tz0 - fAz1 if tz0 > fAz1 else fAz0 - tz1 if fAz0 > tz1 else 0
        if gx * gx + gy * gy + gz * gz >= pruneSq:
            t += 3
            continue

        if (nB + 1) * 9 > len(_filtTrisB):
            next_ = Float32Array(len(_filtTrisB) * 2)
            next_.set(_filtTrisB)
            _filtTrisB = next_
        dst = nB * 9
        _filtTrisB[dst] = x0
        _filtTrisB[dst + 1] = y0
        _filtTrisB[dst + 2] = z0
        _filtTrisB[dst + 3] = x1
        _filtTrisB[dst + 4] = y1
        _filtTrisB[dst + 5] = z1
        _filtTrisB[dst + 6] = x2
        _filtTrisB[dst + 7] = y2
        _filtTrisB[dst + 8] = z2
        nB += 1
        t += 3
    if not nB:
        return bestSq

    if nA * nB <= 192:
        for ta in range(nA):
            oa = ta * 9
            for tb in range(nB):
                tdSq = triTriDistSq(_filtTrisA, oa, _filtTrisB, tb * 9, bestSq, pruneSq)
                if tdSq < bestSq:
                    bestSq = tdSq
                    pruneSq = updatePrune(bestSq)
                    if bestSq < stopSq or bestSq <= 1e-12:
                        return bestSq
        return bestSq

    # Reuse per-version cached local BVHs when many candidate triangles survive AABB culling
    sA = sa.uScales[i]
    sB = sb.uScales[j]
    if sB > 0:
        bvhA = getCachedLocalBVH(mA.geometry, clipA)
        bvhB = getCachedLocalBVH(mB.geometry, clipB)
        if bvhA and bvhB:
            _invMat.copy(mB.matrixWorld).invert()
            _matAB.multiplyMatrices(_invMat, mA.matrixWorld)
            invSB = 1 / sB
            epsLocal = eps * math.sqrt(invSB) if eps > 0 else 0
            return dualBvhDistSq(bvhA, bvhB, _matAB, bestSq * invSB, stopSq * invSB, epsLocal) * sB
    elif sA > 0:
        bvhA = getCachedLocalBVH(mA.geometry, clipA)
        bvhB = getCachedLocalBVH(mB.geometry, clipB)
        if bvhA and bvhB:
            _invMat.copy(mA.matrixWorld).invert()
            _matAB.multiplyMatrices(_invMat, mB.matrixWorld)
            invSA = 1 / sA
            epsLocal = eps * math.sqrt(invSA) if eps > 0 else 0
            return dualBvhDistSq(bvhB, bvhA, _matAB, bestSq * invSA, stopSq * invSA, epsLocal) * sA

    subA = buildTriBVH(Obj(attributes=Obj(position=T.BufferAttribute(memoryview(_filtTrisA)[0:nA * 9], 3)), index=None),
        8)
    subB = buildTriBVH(Obj(attributes=Obj(position=T.BufferAttribute(memoryview(_filtTrisB)[0:nB * 9], 3)), index=None),
        8)
    if not subA or not subB:
        return bestSq
    return dualBvhDistSq(subA, subB, _identMat, bestSq, stopSq, eps)

def isStaticGeo(geometry, verMap, deformedSet=undefined):
    if deformedSet is undefined:
        deformedSet = None
    if deformedSet and deformedSet.has(geometry):
        return False
    ver = default(geometry.attributes.position.version, 0)
    if ver == 0:
        return True
    if deformedSet:
        return True
    prev = verMap.get(geometry)
    if prev == ver:
        return True
    verMap.set(geometry, ver)
    return False

def getMaxEdgeLocal(geometry, clip=None):
    pos = geometry.attributes.position if nil(got := get(clip, "clipPos")) else got
    if not pos or not pos.count:
        return math.inf
    ver = default(pos.version, 0)
    if clip:
        if not nil(clip.maxEdge) and (clip.clipPos or clip.maxEdgeVer == ver):
            return clip.maxEdge
    elif not nil(geometry.userData._nxMaxEdge) and (ver == 0 or geometry.userData._nxMaxEdgeVer == ver):
        return geometry.userData._nxMaxEdge
    idxArr = clip.indices if clip else geometry.index.array if truthy(geometry.index) else None
    n = length(clip.indices) if clip else geometry.index.count if truthy(geometry.index) else pos.count
    pArr = pos.array if not get(pos, "isInterleavedBufferAttribute") and pos.itemSize == 3 else None
    maxSq = 0
    i = 0
    while i + 2 < n:
        i0 = at(idxArr, i) if truthy(idxArr) else i
        i1 = at(idxArr, i + 1) if truthy(idxArr) else i + 1
        i2 = at(idxArr, i + 2) if truthy(idxArr) else i + 2
        x0 = y0 = z0 = x1 = y1 = z1 = x2 = y2 = z2 = undefined
        if pArr:
            o0 = i0 * 3
            o1 = i1 * 3
            o2 = i2 * 3
            x0 = pArr[o0]
            y0 = pArr[o0 + 1]
            z0 = pArr[o0 + 2]
            x1 = pArr[o1]
            y1 = pArr[o1 + 1]
            z1 = pArr[o1 + 2]
            x2 = pArr[o2]
            y2 = pArr[o2 + 1]
            z2 = pArr[o2 + 2]
        else:
            x0 = pos.getX(i0)
            y0 = pos.getY(i0)
            z0 = pos.getZ(i0)
            x1 = pos.getX(i1)
            y1 = pos.getY(i1)
            z1 = pos.getZ(i1)
            x2 = pos.getX(i2)
            y2 = pos.getY(i2)
            z2 = pos.getZ(i2)
        d0 = (x1 - x0) ** 2 + (y1 - y0) ** 2 + (z1 - z0) ** 2
        d1 = (x2 - x1) ** 2 + (y2 - y1) ** 2 + (z2 - z1) ** 2
        d2 = (x0 - x2) ** 2 + (y0 - y2) ** 2 + (z0 - z2) ** 2
        m = (d0 if d0 > d2 else d2) if d0 > d1 else d1 if d1 > d2 else d2
        if m > maxSq:
            maxSq = m
        i += 3
    res = math.sqrt(maxSq)
    if clip:
        clip.maxEdge = res
        clip.maxEdgeVer = ver
    else:
        geometry.userData._nxMaxEdge = res
        geometry.userData._nxMaxEdgeVer = ver
    return res

def maxAxisScale(matrixWorld):
    e = matrixWorld.elements
    s0 = e[0] * e[0] + e[1] * e[1] + e[2] * e[2]
    s1 = e[4] * e[4] + e[5] * e[5] + e[6] * e[6]
    s2 = e[8] * e[8] + e[9] * e[9] + e[10] * e[10]
    return math.sqrt((s0 if s0 > s2 else s2) if s0 > s1 else s1 if s1 > s2 else s2)

def exactVertexDistSq(sa, i, sb, j, bestSq):
    """Exact global vertex-to-vertex squared distance (zero BVH builds).
    By orthogonal optimality on every triangle face/edge, when `(L_A + L_B)^2 <= 0.012 * boxGap`,
    global vertex-to-vertex distance is provably within `<= 3 mm` of exact surface-to-surface distance.
    """
    global _filtTrisA, _filtTrisB
    mA = sa.meshes[i]
    clipA = at(sa.clips, i)
    boxA = sa.wBoxes[i]
    mB = sb.meshes[j]
    clipB = at(sb.clips, j)
    boxB = sb.wBoxes[j]
    wA = ensureWorldVerts(sa, i)
    wB = ensureWorldVerts(sb, j)
    vA = clipA.verts if clipA else None
    vB = clipB.verts if clipB else None
    lenA = len(vA) if truthy(vA) else js_i32(whole(length(wA) / 3))
    lenB = len(vB) if truthy(vB) else js_i32(whole(length(wB) / 3))
    if not lenA or not lenB:
        return bestSq

    # 2-step alternating vertex seed
    refX = (boxB.min.x + boxB.max.x) * 0.5
    refY = (boxB.min.y + boxB.max.y) * 0.5
    refZ = (boxB.min.z + boxB.max.z) * 0.5
    ax = 0
    ay = 0
    az = 0
    bx = 0
    by = 0
    bz = 0
    for step in range(2):
        minD = math.inf
        for k in range(lenA):
            o = (at(vA, k) if truthy(vA) else k) * 3
            dx = wA[o] - refX
            dy = wA[o + 1] - refY
            dz = wA[o + 2] - refZ
            d = dx * dx + dy * dy + dz * dz
            if d < minD:
                minD = d
                ax = wA[o]
                ay = wA[o + 1]
                az = wA[o + 2]
        minD = math.inf
        for k in range(lenB):
            o = (at(vB, k) if truthy(vB) else k) * 3
            dx = wB[o] - ax
            dy = wB[o + 1] - ay
            dz = wB[o + 2] - az
            d = dx * dx + dy * dy + dz * dz
            if d < minD:
                minD = d
                bx = wB[o]
                by = wB[o + 1]
                bz = wB[o + 2]
        if minD < bestSq:
            bestSq = minD
        refX = bx
        refY = by
        refZ = bz

    # Filter A vertices against boxB
    bx0 = boxB.min.x
    by0 = boxB.min.y
    bz0 = boxB.min.z
    bx1 = boxB.max.x
    by1 = boxB.max.y
    bz1 = boxB.max.z
    nA = 0
    fAx0 = math.inf
    fAy0 = math.inf
    fAz0 = math.inf
    fAx1 = -math.inf
    fAy1 = -math.inf
    fAz1 = -math.inf
    for k in range(lenA):
        o = (at(vA, k) if truthy(vA) else k) * 3
        x = wA[o]
        y = at(wA, o + 1)
        z = at(wA, o + 2)
        gx = bx0 - x if x < bx0 else x - bx1 if x > bx1 else 0
        if gx * gx >= bestSq:
            continue
        gy = by0 - y if y < by0 else y - by1 if y > by1 else 0
        if gx * gx + gy * gy >= bestSq:
            continue
        gz = bz0 - z if z < bz0 else z - bz1 if z > bz1 else 0
        if gx * gx + gy * gy + gz * gz >= bestSq:
            continue
        if (nA + 1) * 3 > len(_filtTrisA):
            next_ = Float32Array(len(_filtTrisA) * 2)
            next_.set(_filtTrisA)
            _filtTrisA = next_
        dst = nA * 3
        _filtTrisA[dst] = x
        _filtTrisA[dst + 1] = y
        _filtTrisA[dst + 2] = z
        if x < fAx0:
            fAx0 = x
        if x > fAx1:
            fAx1 = x
        if y < fAy0:
            fAy0 = y
        if y > fAy1:
            fAy1 = y
        if z < fAz0:
            fAz0 = z
        if z > fAz1:
            fAz1 = z
        nA += 1
    if not nA:
        return bestSq

    # Filter B vertices against tight AABB of surviving A vertices
    nB = 0
    for k in range(lenB):
        o = (at(vB, k) if truthy(vB) else k) * 3
        x = wB[o]
        y = at(wB, o + 1)
        z = at(wB, o + 2)
        gx = fAx0 - x if x < fAx0 else x - fAx1 if x > fAx1 else 0
        if gx * gx >= bestSq:
            continue
        gy = fAy0 - y if y < fAy0 else y - fAy1 if y > fAy1 else 0
        if gx * gx + gy * gy >= bestSq:
            continue
        gz = fAz0 - z if z < fAz0 else z - fAz1 if z > fAz1 else 0
        if gx * gx + gy * gy + gz * gz >= bestSq:
            continue
        if (nB + 1) * 3 > len(_filtTrisB):
            next_ = Float32Array(len(_filtTrisB) * 2)
            next_.set(_filtTrisB)
            _filtTrisB = next_
        dst = nB * 3
        _filtTrisB[dst] = x
        _filtTrisB[dst + 1] = y
        _filtTrisB[dst + 2] = z
        nB += 1
    if not nB:
        return bestSq

    fA = _filtTrisA
    fB = _filtTrisB
    endA = nA * 3
    endB = nB * 3
    for oa in range(0, endA, 3):
        x0 = fA[oa]
        y0 = fA[oa + 1]
        z0 = fA[oa + 2]
        for ob in range(0, endB, 3):
            dx = x0 - fB[ob]
            dy = y0 - fB[ob + 1]
            dz = z0 - fB[ob + 2]
            d = dx * dx + dy * dy + dz * dz
            if d < bestSq:
                bestSq = d
    return bestSq

def meshMeshDistSq(sa, i, sb, j, bestSq, stopSq, eps, verMap, deformedSet, gapSq=undefined):
    if gapSq is undefined:
        gapSq = 0
    mA = sa.meshes[i]
    clipA = sa.clips[i]
    sA = sa.uScales[i]
    mB = sb.meshes[j]
    clipB = sb.clips[j]
    sB = sb.uScales[j]
    # When both meshes have fine triangles far apart, exact global vertex distance is provably <= 3 mm
    # from exact surface distance with zero BVH builds (skipped whenever triangles are large or close).
    if stopSq == 0 and eps >= 0.003 and gapSq > 0.04:
        lA = getMaxEdgeLocal(mA.geometry, clipA) * maxAxisScale(mA.matrixWorld)
        lB = getMaxEdgeLocal(mB.geometry, clipB) * maxAxisScale(mB.matrixWorld)
        lSum = lA + lB
        if lSum * lSum <= 0.012 * math.sqrt(gapSq):
            return exactVertexDistSq(sa, i, sb, j, bestSq)
    staticA = isStaticGeo(mA.geometry, verMap, deformedSet)
    staticB = isStaticGeo(mB.geometry, verMap, deformedSet)
    # In Stage 2a (`stopSq > 0`), avoid BVH builds on deforming meshes via fast AABB-culled scan;
    # in exact distance post-pass (`stopSq === 0`), go straight to per-version cached local BVHs when uniform.
    if (not staticA or not staticB) and (stopSq > 0 or sA == 0 and sB == 0):
        return deformingMeshDistSq(sa, i, sb, j, bestSq, stopSq, eps)
    if sB > 0:
        bvhA = getCachedLocalBVH(mA.geometry, clipA)
        bvhB = getCachedLocalBVH(mB.geometry, clipB)
        if not bvhA or not bvhB:
            return bestSq
        _invMat.copy(mB.matrixWorld).invert()
        _matAB.multiplyMatrices(_invMat, mA.matrixWorld)
        invSB = 1 / sB
        epsLocal = eps * math.sqrt(invSB) if eps > 0 else 0
        return dualBvhDistSq(bvhA, bvhB, _matAB, bestSq * invSB, stopSq * invSB, epsLocal) * sB
    if sA > 0:
        bvhA = getCachedLocalBVH(mA.geometry, clipA)
        bvhB = getCachedLocalBVH(mB.geometry, clipB)
        if not bvhA or not bvhB:
            return bestSq
        _invMat.copy(mA.matrixWorld).invert()
        _matAB.multiplyMatrices(_invMat, mB.matrixWorld)
        invSA = 1 / sA
        epsLocal = eps * math.sqrt(invSA) if eps > 0 else 0
        return dualBvhDistSq(bvhB, bvhA, _matAB, bestSq * invSA, stopSq * invSA, epsLocal) * sA
    wA = at(sa.wBvhs, i)
    if not wA:
        wA = buildWorldBVH(mA, clipA)
        put(sa.wBvhs, i, wA)
    wB = at(sb.wBvhs, j)
    if not wB:
        wB = buildWorldBVH(mB, clipB)
        put(sb.wBvhs, j, wB)
    if not wA or not wB:
        return bestSq
    return dualBvhDistSq(wA, wB, _identMat, bestSq, stopSq, eps)

def worldBoxOfMesh(mesh, clip=undefined):
    if clip is undefined:
        clip = None
    local = refreshLocalBox(mesh.geometry, clip)
    if not local:
        return None
    return T.Box3().copy(local).applyMatrix4(mesh.matrixWorld)

def partBoxGapSq(sa, sb):
    """Fast world-AABB gap lower bound between parts `sa` and `sb`."""
    ensureFrameGeom(sa)
    ensureFrameGeom(sb)
    boxesA = sa.wBoxes
    boxesB = sb.wBoxes
    minSq = math.inf
    for i in range(len(boxesA)):
        ba = at(boxesA, i)
        if not ba:
            continue
        for j in range(len(boxesB)):
            bb = at(boxesB, j)
            if not bb:
                continue
            g = boxBoxGapSq(ba, bb)
            if g < minSq:
                minSq = g
    return minSq

def partSurfaceDistance3D(sa, sb, capDist, stopDist, eps, verMap, deformedSet=None):
    """Exact 3D surface-to-surface distance between parts `sa` and `sb` via dual-tree `buildTriBVH`
    (or exact world-AABB-culled distance for deforming meshes).
    """
    ensureFrameGeom(sa)
    ensureFrameGeom(sb)
    boxesA = sa.wBoxes
    boxesB = sb.wBoxes

    bestSq = capDist * capDist if is_finite(capDist) else math.inf
    stopSq = stopDist * stopDist
    pairs = []
    for i in range(len(boxesA)):
        if not at(boxesA, i):
            continue
        for j in range(len(boxesB)):
            if not at(boxesB, j):
                continue
            gapSq = boxBoxGapSq(boxesA[i], boxesB[j])
            if gapSq < bestSq:
                pairs.append([i, j, gapSq])
    pairs.sort(key=lambda a: a[2])

    for k in range(len(pairs)):
        i, j, gapSq = take(pairs[k], 3)
        cut = max_pair(0, math.sqrt(bestSq) - eps) if eps > 0 and is_finite(bestSq) else math.sqrt(bestSq)
        if gapSq >= cut * cut:
            break
        dSq = meshMeshDistSq(sa, i, sb, j, bestSq, stopSq, eps, verMap, deformedSet, gapSq)
        if dSq < bestSq:
            bestSq = dSq
            if bestSq < stopSq or bestSq <= 1e-12:
                return math.sqrt(bestSq)
    return math.sqrt(bestSq)

# ---------------------------------------------------------------------------
# Pass 2: Boxes + BVH pre-filtering before `createSight` (fast crowd occlusion)
# ---------------------------------------------------------------------------
def bvhRayHitsAsDrawn(mesh, origin, dir, nearDist, farDist):
    """Single-material BVH raycast testing faces as drawn (matching `createSight` side culling)."""
    bvh = getCachedLocalBVH(mesh.geometry, None)
    if not bvh:
        return False
    mat = mesh.material
    side = mat.side
    detSign = 0 if side == T.DoubleSide else -1 if mesh.matrixWorld.determinant() < 0 else 1

    _invMat.copy(mesh.matrixWorld).invert()
    ie = _invMat.elements
    ox = ie[0] * origin.x + ie[4] * origin.y + ie[8] * origin.z + ie[12]
    oy = ie[1] * origin.x + ie[5] * origin.y + ie[9] * origin.z + ie[13]
    oz = ie[2] * origin.x + ie[6] * origin.y + ie[10] * origin.z + ie[14]
    dx = ie[0] * dir.x + ie[4] * dir.y + ie[8] * dir.z
    dy = ie[1] * dir.x + ie[5] * dir.y + ie[9] * dir.z
    dz = ie[2] * dir.x + ie[6] * dir.y + ie[10] * dir.z

    f32 = bvh.nodesF32
    i32 = bvh.nodesI32
    tris = bvh.tris
    invX = div(1, dx) if abs(dx) > 1e-18 else -1e18 if dx < 0 else 1e18
    invY = div(1, dy) if abs(dy) > 1e-18 else -1e18 if dy < 0 else 1e18
    invZ = div(1, dz) if abs(dz) > 1e-18 else -1e18 if dz < 0 else 1e18

    sp = 0
    _rayStack[(sp := sp + 1) - 1] = 0
    while sp > 0:
        off = _rayStack[(sp := sp - 1)] * 8
        t1 = (f32[off] - ox) * invX
        t2 = (f32[off + 3] - ox) * invX
        tNear = t1 if t1 < t2 else t2
        tFar = t1 if t1 > t2 else t2

        t1 = (f32[off + 1] - oy) * invY
        t2 = (f32[off + 4] - oy) * invY
        tyNear = t1 if t1 < t2 else t2
        tyFar = t1 if t1 > t2 else t2
        if tyNear > tNear:
            tNear = tyNear
        if tyFar < tFar:
            tFar = tyFar

        t1 = (f32[off + 2] - oz) * invZ
        t2 = (f32[off + 5] - oz) * invZ
        tzNear = t1 if t1 < t2 else t2
        tzFar = t1 if t1 > t2 else t2
        if tzNear > tNear:
            tNear = tzNear
        if tzFar < tFar:
            tFar = tzFar

        if tFar < tNear or tFar < nearDist or tNear > farDist:
            continue

        meta0 = at(i32, off + 6)
        if meta0 < 0:
            start = ~js_i32(meta0)
            count = at(i32, off + 7)
            for k in irange(count):
                to = (start + k) * 9
                t = rayTriangle(ox, oy, oz, dx, dy, dz, tris, to)
                if t > nearDist and t < farDist:
                    if side == T.DoubleSide:
                        return True
                    # Outward face normal dot ray-to-camera > 0 means drawn from camera's side (`FrontSide`)
                    e1x = tris[to + 3] - tris[to]
                    e1y = tris[to + 4] - tris[to + 1]
                    e1z = tris[to + 5] - tris[to + 2]
                    e2x = tris[to + 6] - tris[to]
                    e2y = tris[to + 7] - tris[to + 1]
                    e2z = tris[to + 8] - tris[to + 2]
                    nx = e1y * e2z - e1z * e2y
                    ny = e1z * e2x - e1x * e2z
                    nz = e1x * e2y - e1y * e2x
                    dot = detSign * (nx * dx + ny * dy + nz * dz)
                    if dot > 0 if side == T.FrontSide else dot < 0:
                        return True
        elif sp + 2 <= len(_rayStack):
            _rayStack[(sp := sp + 1) - 1] = i32[off + 7]
            _rayStack[(sp := sp + 1) - 1] = meta0
    return False

def getChunkBoxes(g, pos, idxArr, n):
    """Builds a tiny reusable 64-chunk linear AABB skip table for deforming meshes (30x faster than BVH)."""
    ver = default(pos.version, 0)
    info = g.userData._nxChunkSkip
    if info and info.ver == ver and info.n == n:
        return info
    tris = js_i32(n / 3)
    chunks = min_pair(64, max_pair(4, js_i32(tris / 48)))
    trisPer = math.ceil(tris / chunks)
    if not info or length(info.boxes) < chunks * 6:
        info = Obj(ver=-1, n=0, chunks=0, trisPer=0, boxes=Float32Array(chunks * 6))
        g.userData._nxChunkSkip = info
    boxes = info.boxes
    pArr = pos.array if not get(pos, "isInterleavedBufferAttribute") and pos.itemSize == 3 else None
    actual = 0
    for c in range(chunks):
        start = c * trisPer * 3
        if start >= n:
            break
        end = min_pair(n, start + trisPer * 3)
        minX = math.inf
        minY = math.inf
        minZ = math.inf
        maxX = -math.inf
        maxY = -math.inf
        maxZ = -math.inf
        if truthy(pArr) and truthy(idxArr):
            for i in irange(start, end):
                o = idxArr[i] * 3
                x = pArr[o]
                y = at(pArr, o + 1)
                z = at(pArr, o + 2)
                if x < minX:
                    minX = x
                if x > maxX:
                    maxX = x
                if y < minY:
                    minY = y
                if y > maxY:
                    maxY = y
                if z < minZ:
                    minZ = z
                if z > maxZ:
                    maxZ = z
        elif truthy(pArr):
            for i in irange(start, end):
                o = i * 3
                x = pArr[o]
                y = at(pArr, o + 1)
                z = at(pArr, o + 2)
                if x < minX:
                    minX = x
                if x > maxX:
                    maxX = x
                if y < minY:
                    minY = y
                if y > maxY:
                    maxY = y
                if z < minZ:
                    minZ = z
                if z > maxZ:
                    maxZ = z
        else:
            for i in irange(start, end):
                vi = at(idxArr, i) if truthy(idxArr) else i
                x = pos.getX(vi)
                y = pos.getY(vi)
                z = pos.getZ(vi)
                if x < minX:
                    minX = x
                if x > maxX:
                    maxX = x
                if y < minY:
                    minY = y
                if y > maxY:
                    maxY = y
                if z < minZ:
                    minZ = z
                if z > maxZ:
                    maxZ = z
        bo = actual * 6
        boxes[bo] = minX
        boxes[bo + 1] = minY
        boxes[bo + 2] = minZ
        boxes[bo + 3] = maxX
        boxes[bo + 4] = maxY
        boxes[bo + 5] = maxZ
        actual += 1
    info.ver = ver
    info.n = n
    info.chunks = actual
    info.trisPer = trisPer
    return info

def rayMeshAsDrawn(mesh, origin, dir, nearDist, farDist):
    """Zero-BVH direct raycast for deforming or small positive-det meshes (with 16-chunk AABB skip for large cloth)."""
    g = mesh.geometry
    pos = g.attributes.position
    if not pos or not pos.count:
        return False
    box = g.boundingBox

    _invMat.copy(mesh.matrixWorld).invert()
    ie = _invMat.elements
    ox = ie[0] * origin.x + ie[4] * origin.y + ie[8] * origin.z + ie[12]
    oy = ie[1] * origin.x + ie[5] * origin.y + ie[9] * origin.z + ie[13]
    oz = ie[2] * origin.x + ie[6] * origin.y + ie[10] * origin.z + ie[14]
    dx = ie[0] * dir.x + ie[4] * dir.y + ie[8] * dir.z
    dy = ie[1] * dir.x + ie[5] * dir.y + ie[9] * dir.z
    dz = ie[2] * dir.x + ie[6] * dir.y + ie[10] * dir.z
    invX = div(1, dx) if abs(dx) > 1e-18 else -1e18 if dx < 0 else 1e18
    invY = div(1, dy) if abs(dy) > 1e-18 else -1e18 if dy < 0 else 1e18
    invZ = div(1, dz) if abs(dz) > 1e-18 else -1e18 if dz < 0 else 1e18

    if box:
        t1 = (box.min.x - ox) * invX
        t2 = (box.max.x - ox) * invX
        tNear = t1 if t1 < t2 else t2
        tFar = t1 if t1 > t2 else t2
        t1 = (box.min.y - oy) * invY
        t2 = (box.max.y - oy) * invY
        tyNear = t1 if t1 < t2 else t2
        tyFar = t1 if t1 > t2 else t2
        if tyNear > tNear:
            tNear = tyNear
        if tyFar < tFar:
            tFar = tyFar
        t1 = (box.min.z - oz) * invZ
        t2 = (box.max.z - oz) * invZ
        tzNear = t1 if t1 < t2 else t2
        tzFar = t1 if t1 > t2 else t2
        if tzNear > tNear:
            tNear = tzNear
        if tzFar < tFar:
            tFar = tzFar
        if tFar < tNear or tFar < nearDist or tNear > farDist:
            return False

    side = mesh.material.side
    checkFront = side == T.FrontSide
    checkBack = side == T.BackSide
    pArr = pos.array if not get(pos, "isInterleavedBufferAttribute") and pos.itemSize == 3 else None
    idx = g.index
    idxArr = idx.array if idx else None
    n = idx.count if idx else pos.count

    def scanRange(start, end):
        i = start
        while i + 2 < end:
            i0 = at(idxArr, i) if idxArr else i
            i1 = at(idxArr, i + 1) if idxArr else i + 1
            i2 = at(idxArr, i + 2) if idxArr else i + 2
            x0 = y0 = z0 = x1 = y1 = z1 = x2 = y2 = z2 = undefined
            if pArr:
                o0 = i0 * 3
                o1 = i1 * 3
                o2 = i2 * 3
                x0 = pArr[o0]
                y0 = pArr[o0 + 1]
                z0 = pArr[o0 + 2]
                x1 = pArr[o1]
                y1 = pArr[o1 + 1]
                z1 = pArr[o1 + 2]
                x2 = pArr[o2]
                y2 = pArr[o2 + 1]
                z2 = pArr[o2 + 2]
            else:
                x0 = pos.getX(i0)
                y0 = pos.getY(i0)
                z0 = pos.getZ(i0)
                x1 = pos.getX(i1)
                y1 = pos.getY(i1)
                z1 = pos.getZ(i1)
                x2 = pos.getX(i2)
                y2 = pos.getY(i2)
                z2 = pos.getZ(i2)
            e1x = x1 - x0
            e1y = y1 - y0
            e1z = z1 - z0
            e2x = x2 - x0
            e2y = y2 - y0
            e2z = z2 - z0
            px = dy * e2z - dz * e2y
            py = dz * e2x - dx * e2z
            pz = dx * e2y - dy * e2x
            det = e1x * px + e1y * py + e1z * pz
            if det > -1e-12 and det < 1e-12:
                i += 3
                continue
            # det = -(n . d): FrontSide (drawn facing camera) requires n . d > 0 => det < 0
            if det >= 0 if checkFront else det <= 0 if checkBack else False:
                i += 3
                continue
            inv = div(1, det)
            tx = ox - x0
            ty = oy - y0
            tz = oz - z0
            u = (tx * px + ty * py + tz * pz) * inv
            if u < 0 or u > 1:
                i += 3
                continue
            qx = ty * e1z - tz * e1y
            qy = tz * e1x - tx * e1z
            qz = tx * e1y - ty * e1x
            v = (dx * qx + dy * qy + dz * qz) * inv
            if v < 0 or u + v > 1:
                i += 3
                continue
            t = (e2x * qx + e2y * qy + e2z * qz) * inv
            if t > nearDist and t < farDist:
                return True
            i += 3
        return False

    if n >= 1536:
        info = getChunkBoxes(g, pos, idxArr, n)
        boxes = info.boxes
        step = info.trisPer * 3
        for c in irange(info.chunks):
            bo = c * 6
            t1 = (boxes[bo] - ox) * invX
            t2 = (boxes[bo + 3] - ox) * invX
            tNear = t1 if t1 < t2 else t2
            tFar = t1 if t1 > t2 else t2
            t1 = (boxes[bo + 1] - oy) * invY
            t2 = (boxes[bo + 4] - oy) * invY
            tyNear = t1 if t1 < t2 else t2
            tyFar = t1 if t1 > t2 else t2
            if tyNear > tNear:
                tNear = tyNear
            if tyFar < tFar:
                tFar = tyFar
            t1 = (boxes[bo + 2] - oz) * invZ
            t2 = (boxes[bo + 5] - oz) * invZ
            tzNear = t1 if t1 < t2 else t2
            tzFar = t1 if t1 > t2 else t2
            if tzNear > tNear:
                tNear = tzNear
            if tzFar < tFar:
                tFar = tzFar
            if tFar < tNear or tFar < nearDist or tNear > farDist:
                continue
            start = c * step
            if scanRange(start, min_pair(n, start + step)):
                return True
        return False

    return scanRange(0, n)

def buildFrameOccluderBoxes(root, camera, width, height, ignorePred, out):
    """Projects every potential occluder mesh in `root` to its 2D screen box + min depth once per Pass-2 frame."""
    set_length(out, 0)
    near = default(camera.near, 0.05)
    far = default(camera.far, 1000)
    ortho = bool(get(camera, "isOrthographicCamera"))
    viewMat = camera.matrixWorldInverse
    pe = camera.projectionMatrix.elements
    p0 = pe[0]
    p1 = pe[1]
    p3 = pe[3]
    p4 = pe[4]
    p5 = pe[5]
    p7 = pe[7]
    p8 = pe[8]
    p9 = pe[9]
    p11 = pe[11]
    p12 = pe[12]
    p13 = pe[13]
    p15 = pe[15]
    halfW = width * 0.5
    halfH = height * 0.5
    orthoSimple = ortho and p1 == 0 and p4 == 0 and p8 == 0 and p9 == 0
    oxScale = p0 * halfW
    oxOff = (p12 + 1) * halfW
    oyScale = -p5 * halfH
    oyOff = (1 - p13) * halfH
    layerMask = camera.layers.mask if truthy(camera.layers) else 1

    def visit(o, *_):
        if not o.visible or get(o.userData, "nxNoOcclude"):
            return
        if ignorePred and ignorePred(o):
            return
        if get(o, "isMesh") and js_i32(u32(o.layers.mask) & u32(layerMask)) != 0 and isOccluderMesh(o):
            g = o.geometry
            pos = get(get(g, "attributes"), "position")
            if get(pos, "count"):
                triCount = js_i32((g.index.count if truthy(g.index) else pos.count) / 3)
                mat = o.material
                directSafe = not get(o, "isInstancedMesh") and not get(o, "isBatchedMesh") and not get(o,
                    "isSkinnedMesh") and not isinstance(mat, list) and not (not nil(get(mat,
                    "clippingPlanes")) and length(get(mat, "clippingPlanes"))) and o.matrixWorld.determinant() > 0
                # Static large meshes (`version === 0`) share a cached local BVH; deforming meshes use chunk-skipped direct rays (0 BVH builds)
                mode = 2 if not directSafe else 1 if triCount >= 200 and default(pos.version, 0) == 0 else 0

                if get(o, "isInstancedMesh") or get(o, "isBatchedMesh"):
                    out.append(Obj(mesh=o, unbounded=True, mode=2, triCount=triCount, x0=0, y0=0, x1=width, y1=height,
                        minD=near))
                else:
                    box = refreshLocalBox(g, None)
                    if box:
                        _mvMat.multiplyMatrices(viewMat, o.matrixWorld)
                        e = _mvMat.elements
                        minX = box.min.x
                        minY = box.min.y
                        minZ = box.min.z
                        maxX = box.max.x
                        maxY = box.max.y
                        maxZ = box.max.z
                        sx0 = math.inf
                        sy0 = math.inf
                        sx1 = -math.inf
                        sy1 = -math.inf
                        minD = math.inf
                        anyFront = False
                        anyBehind = False

                        if orthoSimple:
                            mx = (minX + maxX) * 0.5
                            my = (minY + maxY) * 0.5
                            mz = (minZ + maxZ) * 0.5
                            hx = (maxX - minX) * 0.5
                            hy = (maxY - minY) * 0.5
                            hz = (maxZ - minZ) * 0.5
                            dMid = -(e[2] * mx + e[6] * my + e[10] * mz + e[14])
                            dHalf = abs(e[2]) * hx + abs(e[6]) * hy + abs(e[10]) * hz
                            if dMid + dHalf > near and dMid - dHalf < far:
                                anyFront = True
                                minD = max_pair(near, dMid - dHalf)
                                cxMid = e[0] * mx + e[4] * my + e[8] * mz + e[12]
                                cxHalf = abs(e[0]) * hx + abs(e[4]) * hy + abs(e[8]) * hz
                                cyMid = e[1] * mx + e[5] * my + e[9] * mz + e[13]
                                cyHalf = abs(e[1]) * hx + abs(e[5]) * hy + abs(e[9]) * hz
                                px0 = (cxMid - cxHalf) * oxScale + oxOff
                                px1 = (cxMid + cxHalf) * oxScale + oxOff
                                pyA = (cyMid - cyHalf) * oyScale + oyOff
                                pyB = (cyMid + cyHalf) * oyScale + oyOff
                                sx0 = px0 if px0 < px1 else px1
                                sx1 = px1 if px0 < px1 else px0
                                sy0 = pyA if pyA < pyB else pyB
                                sy1 = pyB if pyA < pyB else pyA
                        else:
                            for c in range(8):
                                lx = maxX if u32(c) & 1 else minX
                                ly = maxY if u32(c) & 2 else minY
                                lz = maxZ if u32(c) & 4 else minZ
                                cx = e[0] * lx + e[4] * ly + e[8] * lz + e[12]
                                cy = e[1] * lx + e[5] * ly + e[9] * lz + e[13]
                                cz = e[2] * lx + e[6] * ly + e[10] * lz + e[14]
                                d = -cz
                                if d <= near:
                                    anyBehind = True
                                    continue
                                if d >= far:
                                    continue
                                anyFront = True
                                if d < minD:
                                    minD = d
                                clipX = p0 * cx + p4 * cy + p8 * cz + p12
                                clipY = p1 * cx + p5 * cy + p9 * cz + p13
                                clipW = p3 * cx + p7 * cy + p11 * cz + p15
                                invW = div(1, clipW) if abs(clipW) > 1e-9 else 1
                                px = (clipX * invW + 1) * halfW
                                py = (1 - clipY * invW) * halfH
                                if px < sx0:
                                    sx0 = px
                                if px > sx1:
                                    sx1 = px
                                if py < sy0:
                                    sy0 = py
                                if py > sy1:
                                    sy1 = py
                            if anyFront and anyBehind:
                                sx0 = 0
                                sy0 = 0
                                sx1 = width
                                sy1 = height
                                minD = near
                        if anyFront and sx1 >= 0 and sx0 <= width and sy1 >= 0 and sy0 <= height:
                            out.append(Obj(mesh=o, unbounded=False, mode=mode, triCount=triCount, x0=sx0 - 1,
                                y0=sy0 - 1, x1=sx1 + 1, y1=sy1 + 1, minD=minD))
        kids = o.children
        for i in range(len(kids)):
            visit(kids[i])

    visit(root)
    if len(out) > 1:
        out.sort(key=lambda a: a.minD)
    return out

# ---------------------------------------------------------------------------
# Input validation, Owner, Allow & Stretch helpers
# ---------------------------------------------------------------------------
def parseLimits(overrides):
    if not nil(overrides) and (not is_object(overrides) or isinstance(overrides, list)):
        raise RangeError("auditSightCrossings: limits must be an object")
    share = limitOf(overrides, "share")
    span = limitOf(overrides, "span")
    seconds = limitOf(overrides, "seconds")
    gap = limitOf(overrides, "gap")
    near = limitOf(overrides, "near")
    depthRatio = limitOf(overrides, "depthRatio")
    grid = limitOf(overrides, "grid")

    if not is_integer(grid) or grid < 1:
        raise RangeError("auditSightCrossings: limits.grid must be an integer >= 1")
    if not (is_finite(share) and share > 0 and share <= 1):
        raise RangeError("auditSightCrossings: limits.share must lie in (0, 1]")
    if not (is_finite(span) and span >= 0):
        raise RangeError("auditSightCrossings: limits.span must be finite and >= 0")
    if not (is_finite(seconds) and seconds > 0):
        raise RangeError("auditSightCrossings: limits.seconds must be finite and > 0")
    if not is_integer(gap) or gap < 0:
        raise RangeError("auditSightCrossings: limits.gap must be an integer >= 0")
    if not (is_finite(near) and near >= 0):
        raise RangeError("auditSightCrossings: limits.near must be finite and >= 0")
    if not (is_finite(depthRatio) and depthRatio > 1):
        raise RangeError("auditSightCrossings: limits.depthRatio must be finite and > 1")

    return Obj(share=share, span=span, seconds=seconds, gap=gap, near=near, depthRatio=depthRatio, grid=grid)

def validateFramesContiguous(frameList):
    if not is_integer(frameList[0]):
        raise RangeError("auditSightCrossings: frames must be consecutive integers (step 1)")
    for i in range(1, len(frameList)):
        if at(frameList, i) != at(frameList, i - 1) + 1:
            raise RangeError("auditSightCrossings: frames must be consecutive integers (step 1); Pass 1 checks every frame")

def parseIgnore(ignore):
    if nil(ignore):
        return None
    if callable(ignore):
        return ignore
    if isinstance(ignore, str):
        if not len(ignore):
            raise RangeError("auditSightCrossings: ignore name must be non-empty")
        return lambda o, *_: same(o.name, ignore)
    if isinstance(ignore, list) or isinstance(ignore, Set):
        names = Set()
        for item in ignore:
            if not isinstance(item, str) or not length(item):
                raise RangeError("auditSightCrossings: ignore must be a name, a list of names, or a function")
            names.add(item)
        return lambda o, *_: bool(truthy(o.name) and names.has(o.name))
    raise RangeError("auditSightCrossings: ignore must be a name, a list of names, or a function")

def ownerAt(part, frame):
    return part.owner(frame) if callable(get(part, "owner")) else get(part, "owner")

def sameOwner(oa, ob):
    if not truthy(oa) or not truthy(ob):
        return False
    if isinstance(oa, list):
        return any(includes(ob, x) for x in oa) if isinstance(ob, list) else includes(oa, ob)
    if isinstance(ob, list):
        return includes(ob, oa)
    return same(oa, ob)

def matchesRuleSide(target, partId, owner):
    if target == partId:
        return True
    if not truthy(owner):
        return False
    if isinstance(owner, list):
        return includes(owner, target)
    return same(target, owner)

def isAllowedAt(allow, a, b, oa, ob, t, tol):
    for i in range(len(allow)):
        rule = at(allow, i)
        if not rule:
            continue
        fwd = matchesRuleSide(rule.a, a.id, oa) and matchesRuleSide(rule.b, b.id, ob)
        rev = matchesRuleSide(rule.a, b.id, ob) and matchesRuleSide(rule.b, a.id, oa)
        if not fwd and not rev:
            continue
        if not nil(rule["from"]) and t < rule["from"] - tol:
            continue
        if not nil(rule.until) and t > rule.until + tol:
            continue
        return True
    return False

def buildStretches(hits, gapFrames, loop, frameCount):
    if not len(hits):
        return []
    runs = []
    for i in range(len(hits)):
        h = hits[i]
        cur = runs[len(runs) - 1] if len(runs) else None
        if truthy(cur) and h.k - cur[len(cur) - 1].k <= gapFrames + 1:
            cur.append(h)
        else:
            runs.append([h])
    if loop and len(runs) > 1:
        firstK = runs[0][0].k
        lastRun = runs[len(runs) - 1]
        lastK = lastRun[len(lastRun) - 1].k
        if firstK + frameCount - lastK <= gapFrames + 1:
            put(runs, 0, [*lastRun, *runs[0]])
            pop(runs)
    return runs

def stretchFrameSpan(run, frameCount):
    if len(run) <= 1:
        return len(run)
    firstK = run[0].k
    lastK = run[len(run) - 1].k
    return lastK - firstK + 1 if lastK >= firstK else lastK + frameCount - firstK + 1

def collectMeshesUnderInto(objs, set_):
    for i in range(len(objs)):
        root = at(objs, i)
        if not root:
            continue
        stack = [root]
        while len(stack):
            o = pop(stack)
            if get(o, "isMesh"):
                set_.add(o)
            kids = o.children
            for k in range(len(kids)):
                stack.append(kids[k])

def dynamicBoundaryNearKs(pa, pb, run, gapFrames, loop, frameList, fps):
    """Collects adjacent handover `sameOwner` boundary frame indices for a dynamic-owner stretch."""
    frameCount = length(frameList)
    out = []
    seen = Set()
    maxDualWalk = math.ceil(0.5 * fps)

    def probeSide(edgeK, dir):
        startK = -1
        for step in irange(1, gapFrames + 1, last=True):
            k = rem(edgeK + dir * step + frameCount, frameCount) if loop else edgeK + dir * step
            if k < 0 or k >= frameCount:
                break
            oa = ownerAt(pa, frameList[k])
            ob = ownerAt(pb, frameList[k])
            if sameOwner(oa, ob):
                startK = k
                break
        if startK < 0:
            return

        # Sample the ownership-change boundary and any contiguous shared-hold frames
        for d in range(maxDualWalk + 1):
            k = rem(startK + dir * d + frameCount, frameCount) if loop else startK + dir * d
            if k < 0 or k >= frameCount:
                break
            oa = ownerAt(pa, frameList[k])
            ob = ownerAt(pb, frameList[k])
            if not sameOwner(oa, ob):
                break
            dualHold = isinstance(oa, list) and len(oa) > 1 or isinstance(ob, list) and len(ob) > 1
            if d == 0 or d <= 6 and d % 3 == 0 or dualHold and d % 3 == 0:
                if not seen.has(k):
                    seen.add(k)
                    out.append(k)
            if not dualHold and d >= 6:
                break

    probeSide(run[len(run) - 1].k, 1)
    probeSide(run[0].k, -1)
    return out

# ---------------------------------------------------------------------------
# Main Audit Entry Point
# ---------------------------------------------------------------------------
def auditSightCrossings(opts=undefined):
    """Finds hands, sleeves and tools of different owners that overlap along the camera's line of sight
    for at least `seconds` while remaining at least `near` apart in 3D.
    """
    root, figures, camera, width, height, evalFrame, start, end, frames, fps, loop, tools, allow, ignore, limits = fields(opts,
        root=undefined, figures=undefined, camera=undefined, width=undefined, height=undefined, evalFrame=undefined,
        start=0, end=None, frames=None, fps=60, loop=False, tools=[], allow=[], ignore=None, limits=Obj())
    input = readAuditInput(Obj(root=root, figures=figures, camera=camera, width=width, height=height,
        evalFrame=evalFrame, start=start, end=end, frames=frames, fps=fps, loop=loop), Obj(name="auditSightCrossings",
        needs=["root", "figures", "camera", "evalFrame", "frames"]))

    L = parseLimits(limits)
    frameList = input.frames
    validateFramesContiguous(frameList)
    ignorePred = parseIgnore(ignore)

    minShare = L.share
    minSpan = L.span
    minSeconds = L.seconds
    gapFrames = L.gap
    nearLimit = L.near
    maxDepthRatio = L.depthRatio
    grid = L.grid

    parts = crossingParts(input.figures, tools)
    states = [Obj(part=part, meshClips=default(_partMeshClips.get(part), None), meshes=[], inPic=False, cx0=0, cy0=0,
        cx1=0, cy1=0, fineDone=False, fine=False, tileDone=False, tileX0=0, tileY0=0, tileX1=0, tileY1=0, tileMin=None,
        screen=Float32Array(0), triCount=0, sx0=0, sy0=0, sx1=0, sy1=0, areaPx2=-1) for part in parts]

    pairDefs = []
    for i in range(len(parts)):
        a = parts[i]
        dynA = callable(get(a, "owner"))
        for j in range(i + 1, len(parts)):
            b = parts[j]
            dynB = callable(get(b, "owner"))
            if not dynA and not dynB and sameOwner(get(a, "owner"), get(b, "owner")):
                continue
            pairDefs.append(Obj(i=i, j=j, dynamic=dynA or dynB))

    frameCount = len(frameList)
    view = input.view
    cam = view.camera
    W = view.width
    H = view.height

    zMinA = Float32Array(grid * grid)
    zMaxA = Float32Array(grid * grid)
    zMinB = Float32Array(grid * grid)

    checked = Obj(figures=len(keys(input.figures)), parts=len(parts), pairs=len(pairDefs), frames=frameCount,
        inPicture=0)
    dropped = Obj(short=0, near=0, hidden=0, far=0, allowed=0)
    allowedList = []

    hitsByPair = Map()
    prevPairGenA = Int32Array(len(pairDefs))
    prevPairGenB = Int32Array(len(pairDefs))
    prevPairHit = [undefined] * len(pairDefs)
    geoInitVer = Map()
    deformedGeos = Set()
    camPV = T.Matrix4()

    # ── Pass 1: every frame (2D broadphase + fused min-depth tiles only) ──────
    for k in range(frameCount):
        f = frameList[k]
        input.pose(f)
        perspective_2 = not get(cam, "isOrthographicCamera")
        pe = cam.projectionMatrix.elements
        p0 = pe[0]
        p5 = pe[5]
        p8 = pe[8]
        p9 = pe[9]
        camPV.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
        camPVEl = camPV.elements

        for pi in range(len(states)):
            st = states[pi]
            if coarseProject(st, cam, W, H):
                checked.inPicture += 1
            # Track which part geometries deform across frames so Pass 2 caches BVHs only on static ones
            ms = st.meshes
            for mi in range(len(ms)):
                g = ms[mi].geometry
                v = default(g.attributes.position.version, 0)
                prev = geoInitVer.get(g)
                if prev is undefined:
                    geoInitVer.set(g, v)
                elif prev != v:
                    deformedGeos.add(g)

        for pd in range(len(pairDefs)):
            def_ = pairDefs[pd]
            sa = states[def_.i]
            sb = states[def_.j]
            if not sa.inPic or not sb.inPic:
                continue

            oa = ownerAt(sa.part, f) if def_.dynamic else sa.part.owner
            ob = ownerAt(sb.part, f) if def_.dynamic else sb.part.owner
            if def_.dynamic and sameOwner(oa, ob):
                continue

            # Coarse 2D overlap broadphase
            if min_(W, sa.cx1, sb.cx1) - max_(0, sa.cx0, sb.cx0) < minSpan:
                continue
            if min_(H, sa.cy1, sb.cy1) - max_(0, sa.cy0, sb.cy0) < minSpan:
                continue

            if not ensurePartTileFast(sa, cam, camPVEl, W, H, grid, perspective_2):
                continue
            if not ensurePartTileFast(sb, cam, camPVEl, W, H, grid, perspective_2):
                continue

            gA = default(sa.cacheGen, 0)
            gB = default(sb.cacheGen, 0)
            if gA > 0 and gB > 0 and at(prevPairGenA, pd) == gA and at(prevPairGenB, pd) == gB:
                cached = at(prevPairHit, pd)
                if cached:
                    list__2 = hitsByPair.get(pd)
                    if not truthy(list__2):
                        list__2 = []
                        hitsByPair.set(pd, list__2)
                    js_push(list__2, Obj(k=k, f=f, share=cached.share, minDepthGap=cached.minDepthGap,
                        minRayDist=cached.minRayDist, meanRatio=cached.meanRatio, aFront=cached.aFront,
                        shared=cached.shared, oa=oa, ob=ob))
                continue

            prevPairGenA[pd] = gA
            prevPairGenB[pd] = gB
            prevPairHit[pd] = None

            ix0 = max_(0, sa.sx0, sb.sx0)
            iy0 = max_(0, sa.sy0, sb.sy0)
            ix1 = min_(W, sa.sx1, sb.sx1)
            iy1 = min_(H, sa.sy1, sb.sy1)
            iw = ix1 - ix0
            ih = iy1 - iy0
            if iw < minSpan or ih < minSpan:
                continue

            if not tileOverlapsWindow(sa, ix0, iy0, ix1, iy1) or not tileOverlapsWindow(sb, ix0, iy0, ix1, iy1):
                continue

            reuseA = canReusePartTile(sa, iw, ih, minSpan)
            reuseB = canReusePartTile(sb, iw, ih, minSpan)
            cmpW = min_pair(grid, max_pair(16, math.ceil(iw))) if reuseA and reuseB else grid
            cmpH = min_pair(grid, max_pair(16, math.ceil(ih))) if reuseA and reuseB else grid
            cellW = div(iw, cmpW)
            cellH = div(ih, cmpH)

            shared = 0
            ox0 = cmpW
            oy0 = cmpH
            ox1 = -1
            oy1 = -1
            minDepthGap = math.inf
            minRayDist = math.inf
            sumRatio = 0
            aFront = 0

            if reuseA and reuseB:
                # Direct tile-to-tile overlap check with zero intermediate buffer copy
                tMinA = sa.tileMin
                twA = sa.tileW
                thA = sa.tileH
                scaleXA = div(twA, sa.tileX1 - sa.tileX0)
                scaleYA = div(thA, sa.tileY1 - sa.tileY0)
                offXA = (ix0 + 0.5 * cellW - sa.tileX0) * scaleXA
                stepXA = cellW * scaleXA
                offYA = (iy0 + 0.5 * cellH - sa.tileY0) * scaleYA
                stepYA = cellH * scaleYA
                maxCA = twA - 1
                maxRA = thA - 1

                tMinB = sb.tileMin
                twB = sb.tileW
                thB = sb.tileH
                scaleXB = div(twB, sb.tileX1 - sb.tileX0)
                scaleYB = div(thB, sb.tileY1 - sb.tileY0)
                offXB = (ix0 + 0.5 * cellW - sb.tileX0) * scaleXB
                stepXB = cellW * scaleXB
                offYB = (iy0 + 0.5 * cellH - sb.tileY0) * scaleYB
                stepYB = cellH * scaleYB
                maxCB = twB - 1
                maxRB = thB - 1

                for gy in irange(cmpH):
                    tyA = js_i32(offYA + gy * stepYA)
                    if tyA < 0:
                        tyA = 0
                    elif tyA > maxRA:
                        tyA = maxRA
                    tyB = js_i32(offYB + gy * stepYB)
                    if tyB < 0:
                        tyB = 0
                    elif tyB > maxRB:
                        tyB = maxRB
                    rowA = tyA * twA
                    rowB = tyB * twB
                    ny = 1 - div(iy0 + (gy + 0.5) * cellH, H) * 2 if perspective_2 else 0
                    ry = div(ny + p9, p5) if perspective_2 else 0
                    for gx in irange(cmpW):
                        txA = js_i32(offXA + gx * stepXA)
                        if txA < 0:
                            txA = 0
                        elif txA > maxCA:
                            txA = maxCA
                        za = tMinA[rowA + txA]
                        if za == math.inf:
                            continue
                        txB = js_i32(offXB + gx * stepXB)
                        if txB < 0:
                            txB = 0
                        elif txB > maxCB:
                            txB = maxCB
                        zb = tMinB[rowB + txB]
                        if zb == math.inf:
                            continue
                        shared += 1
                        if gx < ox0:
                            ox0 = gx
                        if gx > ox1:
                            ox1 = gx
                        if gy < oy0:
                            oy0 = gy
                        if gy > oy1:
                            oy1 = gy
                        aIsFront = za < zb
                        if aIsFront:
                            aFront += 1
                        dNear = za if aIsFront else zb
                        dFar = zb if aIsFront else za
                        gapZ = dFar - dNear
                        if gapZ < minDepthGap:
                            minDepthGap = gapZ
                        rayDist = gapZ
                        if perspective_2:
                            nx = div(ix0 + (gx + 0.5) * cellW, W) * 2 - 1
                            rx = div(nx + p8, p0)
                            rayDist = gapZ * math.hypot(1, rx, ry)
                        if rayDist < minRayDist:
                            minRayDist = rayDist
                        sumRatio += dFar / max_pair(1e-4, dNear)
            else:
                if not fillWindowMinDepth(sa, cam, ix0, iy0, ix1, iy1, W, H, grid, cmpW, cmpH, minSpan, perspective_2,
                        zMinA):
                    continue
                if not fillWindowMinDepth(sb, cam, ix0, iy0, ix1, iy1, W, H, grid, cmpW, cmpH, minSpan, perspective_2,
                        zMinB):
                    continue
                for gy in irange(cmpH):
                    row = gy * cmpW
                    ny = 1 - div(iy0 + (gy + 0.5) * cellH, H) * 2 if perspective_2 else 0
                    ry = div(ny + p9, p5) if perspective_2 else 0
                    for gx in irange(cmpW):
                        idx = row + gx
                        za = zMinA[idx]
                        zb = zMinB[idx]
                        if za == math.inf or zb == math.inf:
                            continue
                        shared += 1
                        if gx < ox0:
                            ox0 = gx
                        if gx > ox1:
                            ox1 = gx
                        if gy < oy0:
                            oy0 = gy
                        if gy > oy1:
                            oy1 = gy
                        aIsFront = za < zb
                        if aIsFront:
                            aFront += 1
                        dNear = za if aIsFront else zb
                        dFar = zb if aIsFront else za
                        gapZ = dFar - dNear
                        if gapZ < minDepthGap:
                            minDepthGap = gapZ
                        rayDist = gapZ
                        if perspective_2:
                            nx = div(ix0 + (gx + 0.5) * cellW, W) * 2 - 1
                            rx = div(nx + p8, p0)
                            rayDist = gapZ * math.hypot(1, rx, ry)
                        if rayDist < minRayDist:
                            minRayDist = rayDist
                        sumRatio += dFar / max_pair(1e-4, dNear)
            if not shared:
                continue

            spanW = (ox1 - ox0 + 1) * cellW
            spanH = (oy1 - oy0 + 1) * cellH
            if spanW < minSpan or spanH < minSpan:
                continue

            areaA = sa.areaPx2
            areaB = sb.areaPx2
            minArea = min_pair(areaA, areaB)
            overlapPx2 = shared * cellW * cellH
            share = min_pair(1, overlapPx2 / max_pair(1e-6, minArea))
            if share < minShare:
                continue

            hitRec = Obj(k=k, f=f, share=share, minDepthGap=minDepthGap, minRayDist=minRayDist, meanRatio=div(sumRatio,
                shared), aFront=aFront, shared=shared, oa=oa, ob=ob)
            prevPairHit[pd] = hitRec
            list_ = hitsByPair.get(pd)
            if not truthy(list_):
                list_ = []
                hitsByPair.set(pd, list_)
            js_push(list_, hitRec)

    # ── Build stretches first, filter short, apply whole-stretch `allow` ──────
    allowTol = div(1, input.fps) + 1e-9
    candidates = []
    for pd, hits in js_pairs(hitsByPair):
        def_ = pairDefs[pd]
        pa = states[def_.i].part
        pb = states[def_.j].part
        runs = buildStretches(hits, gapFrames, input.loop, frameCount)

        for r in range(len(runs)):
            run = runs[r]
            spanFrames = stretchFrameSpan(run, frameCount)
            if div(spanFrames, input.fps) < minSeconds - 1e-9:
                dropped.short += 1
                continue

            # A stretch is allowed only when `allow` covers every hit (with 1-frame tolerance), and is always listed
            if not nil(allow) and length(allow) and all(isAllowedAt(allow, pa, pb, h.oa, h.ob, div(h.f, input.fps),
                    allowTol) for h in run):
                dropped.allowed += 1
                peak = run[0]
                minGap = run[0].minDepthGap
                for i in range(1, len(run)):
                    if run[i].share > peak.share:
                        peak = run[i]
                    if run[i].minDepthGap < minGap:
                        minGap = run[i].minDepthGap
                aInFront = peak.aFront >= peak.shared * 0.5
                id = pa.id if aInFront else pb.id
                other = pb.id if aInFront else pa.id
                seconds = div(spanFrames, input.fps)
                allowedList.append(Obj({"code": "SIGHT_CROSSING", "id": id, "with": other, "frame": run[0].f,
                    "until": run[len(run) - 1].f, "seconds": number(fixed(seconds, 3)),
                    "share": number(fixed(peak.share, 3)), "gap": number(fixed(minGap, 3)),
                    "message": f"{text(id)} crosses in front of {text(other)} for {fixed(seconds, 2)} s (frames {text(run[0].f)}-{text(run[len(run) - 1].f)}, allowed)"}))
                continue

            # Select every third frame (aligned to k % 3 === 0 so stretches share Pass-2 poses) plus the nearest-depth hit
            nearestIdx = 0
            for i in range(1, len(run)):
                if run[i].minDepthGap < run[nearestIdx].minDepthGap:
                    nearestIdx = i
            pickSet = Set([nearestIdx])
            for i in range(len(run)):
                if rem(run[i].k, 3) == 0:
                    pickSet.add(i)
            if pickSet.size == 1 and len(run) > 1:
                pickSet.add(0)
            sampleHits = [run[idx] for idx in [*pickSet]]

            # Non-overlapping surface gap along one ray < nearLimit guarantees true 3D distance < nearLimit
            earlyNear = False
            for i in range(len(sampleHits)):
                if sampleHits[i].minRayDist < nearLimit:
                    earlyNear = True
                    break
            if earlyNear:
                dropped.near += 1
                continue

            nearOnlyKs = dynamicBoundaryNearKs(pa, pb, run, gapFrames, input.loop, frameList,
                input.fps) if def_.dynamic else []

            candidates.append(Obj({"def": def_, "run": run, "spanFrames": spanFrames, "sampleHits": sampleHits,
                "nearOnlyKs": nearOnlyKs, "nearestK": run[nearestIdx].k, "nearDrop": False, "anyQualifying": False,
                "allFar": True, "minDist3D": math.inf, "minSurfGap": math.inf, "boxGapByK": Map(),
                "measuredKs": Set()}))

    # ── Pass 2: verify lasting stretches (near BVH, occlusion boxes+BVH+createSight, perspective ratio) ─
    if len(candidates) > 0:
        distVerMap = Map()
        hotSightMeshes = None
        def sightIgnore(o=undefined, *_):
            if ignorePred and ignorePred(o):
                return True
            if hotSightMeshes and get(o, "isMesh") and not hotSightMeshes.has(o):
                return True
            return False
        sight = createSight(root, view, Obj(ignore=sightIgnore))

        def measureSurfGap(sa, sb, hit, camPVEl, perspective):
            aFront = hit.aFront >= hit.shared * 0.5
            sFront = sa if aFront else sb
            sBack = sb if aFront else sa
            if not projectFine(sFront, cam, W, H, True):
                return math.inf
            if not ensurePartTileFast(sBack, cam, camPVEl, W, H, grid, perspective):
                return math.inf
            ix0 = max_(0, sFront.sx0, sBack.sx0)
            iy0 = max_(0, sFront.sy0, sBack.sy0)
            ix1 = min_(W, sFront.sx1, sBack.sx1)
            iy1 = min_(H, sFront.sy1, sBack.sy1)
            if not (ix1 > ix0 and iy1 > iy0):
                return math.inf
            gW = min_pair(grid, max_pair(24, math.ceil(ix1 - ix0)))
            gH = min_pair(grid, max_pair(24, math.ceil(iy1 - iy0)))
            if not rasterDepth(sFront, ix0, iy0, ix1, iy1, gW, gH, perspective, zMinA, zMaxA):
                return math.inf
            if not fillWindowMinDepth(sBack, cam, ix0, iy0, ix1, iy1, W, H, grid, gW, gH, minSpan, perspective, zMinB):
                return math.inf
            minGap = math.inf
            total = gW * gH
            for i in irange(total):
                zf = zMinA[i]
                zb = zMinB[i]
                if zf == math.inf or zb == math.inf:
                    continue
                raw = zb - zMaxA[i]
                g = raw if raw > 0 else 0
                if g < minGap:
                    minGap = g
            return minGap

        nearestKs = Set()
        otherKs = Set()
        byFrame = Map()
        def addJob(k, cand, hit, isPriority):
            if isPriority:
                nearestKs.add(k)
            else:
                otherKs.add(k)
            list_ = byFrame.get(k)
            if not truthy(list_):
                list_ = []
                byFrame.set(k, list_)
            js_push(list_, [cand, hit])

        for ci in range(len(candidates)):
            cand = candidates[ci]
            # Check dynamic handover boundary frames first so real handover grips drop immediately
            for ni in irange(length(cand.nearOnlyKs)):
                addJob(cand.nearOnlyKs[ni], cand, None, True)
            for si in irange(length(cand.sampleHits)):
                hit = cand.sampleHits[si]
                # Prioritize shared k%3===0 frames and close-gap nearestKs so crowd stretches resolve together
                prio = rem(hit.k, 3) == 0 or hit.k == cand.nearestK and hit.minDepthGap < 0.25
                addJob(hit.k, cand, hit, prio)

        orderedKs = [*sort([*nearestKs], lambda a, b: a - b), *sort([k for k in [*otherKs] if not nearestKs.has(k)],
            lambda a, b: a - b)]

        occlBoxes = []
        sampleCells = []

        def sameOwnerPartsObjects(oa, ob, frame):
            objs = []
            for pi in range(len(parts)):
                p = parts[pi]
                po = ownerAt(p, frame)
                if not po:
                    continue
                if oa and sameOwner(po, oa) or ob and sameOwner(po, ob):
                    for oi in irange(length(p.objects)):
                        o = at(p.objects, oi)
                        if o and not includes(objs, o):
                            objs.append(o)
            return objs

        oi = 0
        while oi < len(orderedKs):
            k = orderedKs[oi]
            jobs = byFrame.get(k)
            anyLive = False
            for j in range(len(jobs)):
                if not jobs[j][0].nearDrop:
                    anyLive = True
                    break
            if not anyLive:
                oi += 1
                continue

            f_2 = frameList[k]
            input.pose(f_2)
            perspective_2 = not get(cam, "isOrthographicCamera")
            camPV.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
            camPVEl = camPV.elements
            refreshedParts = Set()

            def ensurePart(pi):
                if refreshedParts.has(pi):
                    return states[pi]
                refreshedParts.add(pi)
                coarseProject(states[pi], cam, W, H)
                return states[pi]

            # Stage 2a: exact BVH `near` check for every live job on frame `k`
            needOccl = []
            for j in range(len(jobs)):
                cand, hit = take(jobs[j], 2)
                if cand.nearDrop:
                    continue

                sa = ensurePart(cand["def"].i)
                sb = ensurePart(cand["def"].j)
                if not length(sa.meshes) or not length(sb.meshes):
                    continue

                bGapSq = partBoxGapSq(sa, sb)
                if hit:
                    cand.boxGapByK.set(k, bGapSq)
                if bGapSq < nearLimit * nearLimit:
                    nearDist = partSurfaceDistance3D(sa, sb, nearLimit, nearLimit, 0, distVerMap, deformedGeos)
                    if nearDist < nearLimit:
                        cand.minDist3D = nearDist
                        cand.nearDrop = True
                        continue
                # Boundary near-only job (dynamic handover check): never affects occlusion/far/distance
                if not hit:
                    continue

                isFar = perspective_2 and hit.meanRatio > maxDepthRatio
                if not isFar:
                    cand.allFar = False

                if not isFar and not cand.anyQualifying:
                    needOccl.append([cand, hit, sa, sb])

            # Stage 2b: boxes + direct/BVH rays before `createSight` ONLY for non-far, not-yet-visible stretches
            if len(needOccl) > 0:
                ownerMeshCache = Map()
                def getButMeshes(sa, sb, hit):
                    key = f"{text(sa.part.id)}|{text(sb.part.id)}"
                    entry = ownerMeshCache.get(key)
                    if entry:
                        return entry
                    objs = [*sa.part.objects, *sb.part.objects]
                    extra = sameOwnerPartsObjects(hit.oa, hit.ob, f_2)
                    for ei in range(len(extra)):
                        if not includes(objs, extra[ei]):
                            objs.append(extra[ei])
                    meshSet = Set()
                    collectMeshesUnderInto(objs, meshSet)
                    entry = Obj(objs=objs, meshSet=meshSet)
                    ownerMeshCache.set(key, entry)
                    return entry

                # Fast temporal check: if a stretch's previous blocking mesh still hides every sample point
                # on this frame, skip rebuilding scene occluder boxes for it completely (100% exact).
                layerMask = cam.layers.mask if truthy(cam.layers) else 1
                validBlockerCache = Map()
                def isStillValidBlocker(mesh):
                    ok = validBlockerCache.get(mesh)
                    if ok is not undefined:
                        return ok
                    ok = False
                    if get(mesh,
                            "isMesh") and js_i32(u32(mesh.layers.mask) & u32(layerMask)) != 0 and isOccluderMesh(mesh) and not get(mesh,
                            "isInstancedMesh") and not get(mesh, "isBatchedMesh") and not get(mesh,
                            "isSkinnedMesh") and not isinstance(mesh.material,
                            list) and not (not nil(mesh.material.clippingPlanes)
                            and length(mesh.material.clippingPlanes)) and mesh.matrixWorld.determinant() > 0:
                        cur = mesh
                        inRoot = False
                        vis = True
                        while cur:
                            if not cur.visible or get(cur.userData, "nxNoOcclude") or ignorePred and ignorePred(cur):
                                vis = False
                                break
                            if cur == root:
                                inRoot = True
                                break
                            cur = cur.parent
                        if vis and inRoot and refreshLocalBox(mesh.geometry, None):
                            ok = True
                    validBlockerCache.set(mesh, ok)
                    return ok

                occlBoxesBuilt = False
                deferredSight = []
                frameHot = Set()

                ni = 0
                while ni < len(needOccl):
                    cand, hit, sa, sb = take(needOccl[ni], 4)
                    if cand.anyQualifying:
                        ni += 1
                        continue
                    if not ensurePartTileFast(sa, cam, camPVEl, W, H, grid, perspective_2):
                        ni += 1
                        continue
                    if not ensurePartTileFast(sb, cam, camPVEl, W, H, grid, perspective_2):
                        ni += 1
                        continue

                    ix0 = max_(0, sa.sx0, sb.sx0)
                    iy0 = max_(0, sa.sy0, sb.sy0)
                    ix1 = min_(W, sa.sx1, sb.sx1)
                    iy1 = min_(H, sa.sy1, sb.sy1)
                    iw = ix1 - ix0
                    ih = iy1 - iy0
                    if not (iw > 0 and ih > 0):
                        ni += 1
                        continue
                    gW = min_pair(grid, max_pair(16, math.ceil(iw)))
                    gH = min_pair(grid, max_pair(16, math.ceil(ih)))
                    if not fillWindowMinDepth(sa, cam, ix0, iy0, ix1, iy1, W, H, grid, gW, gH, minSpan, perspective_2,
                            zMinA):
                        ni += 1
                        continue
                    if not fillWindowMinDepth(sb, cam, ix0, iy0, ix1, iy1, W, H, grid, gW, gH, minSpan, perspective_2,
                            zMinB):
                        ni += 1
                        continue

                    cellW = div(iw, gW)
                    cellH = div(ih, gH)
                    set_length(sampleCells, 0)
                    for gy in irange(gH):
                        row = gy * gW
                        for gx in irange(gW):
                            za = zMinA[row + gx]
                            zb = zMinB[row + gx]
                            if za == math.inf or zb == math.inf:
                                continue
                            # Test from the back part's front surface so a wall in front OR between hides the crossing
                            sampleCells.extend([gx, gy, za if za > zb else zb])
                    total = whole(len(sampleCells) / 3)
                    if not total:
                        ni += 1
                        continue

                    src = getButMeshes(sa, sb, hit)
                    butObjs, butMeshes = src.objs, src.meshSet
                    picks = min_pair(5, total)

                    lastB = cand.lastBlocker
                    if lastB and not butMeshes.has(lastB) and isStillValidBlocker(lastB):
                        g = lastB.geometry
                        triC = js_i32((g.index.count if truthy(g.index) else g.attributes.position.count) / 3)
                        useBvh = triC >= 200 and default(g.attributes.position.version, 0) == 0
                        allHit = True
                        for s in irange(picks):
                            idx = math.floor(div(s + 0.5, picks) * total) * 3
                            px = ix0 + (sampleCells[idx] + 0.5) * cellW
                            py = iy0 + (sampleCells[idx + 1] + 0.5) * cellH
                            zBack = at(sampleCells, idx + 2)
                            unprojectPixelToWorld(px, py, zBack, cam, W, H, _rayPoint)
                            view.toCamera(_rayPoint, _toCam)
                            if not _toCam.distance > 0.002:
                                allHit = False
                                break
                            hitB = bvhRayHitsAsDrawn(lastB, _rayPoint, _toCam.direction, 0.002,
                                _toCam.distance) if useBvh else rayMeshAsDrawn(lastB, _rayPoint, _toCam.direction,
                                0.002, _toCam.distance)
                            if not hitB:
                                allHit = False
                                break
                        if allHit:
                            ni += 1
                            continue

                    if not occlBoxesBuilt:
                        buildFrameOccluderBoxes(root, cam, W, H, ignorePred, occlBoxes)
                        occlBoxesBuilt = True

                    sightPoints = []
                    visibleFound = False

                    for s in irange(picks):
                        idx = math.floor(div(s + 0.5, picks) * total) * 3
                        px = ix0 + (sampleCells[idx] + 0.5) * cellW
                        py = iy0 + (sampleCells[idx + 1] + 0.5) * cellH
                        zBack = at(sampleCells, idx + 2)

                        # 1. 2D screen box + depth pre-filter (preserves minD ascending order, promoting prior blocker first)
                        fastMatches = []
                        sightMatches = []
                        priorOb = None
                        for oi2 in range(len(occlBoxes)):
                            ob = occlBoxes[oi2]
                            if butMeshes.has(ob.mesh):
                                continue
                            if not ob.unbounded:
                                if px < ob.x0 or px > ob.x1 or py < ob.y0 or py > ob.y1:
                                    continue
                                if ob.minD >= zBack - 0.002:
                                    continue
                            if ob.mode == 2:
                                sightMatches.append(ob.mesh)
                            elif ob.mesh == lastB:
                                priorOb = ob
                            else:
                                fastMatches.append(ob)

                        if not priorOb and len(fastMatches) == 0 and len(sightMatches) == 0:
                            visibleFound = True
                            break

                        # 2. Fast local-box + direct/BVH ray checks before `createSight` (lazy BVH promotion on hot cloth)
                        unprojectPixelToWorld(px, py, zBack, cam, W, H, _rayPoint)
                        view.toCamera(_rayPoint, _toCam)
                        if not _toCam.distance > 0.002:
                            visibleFound = True
                            break

                        def testFast(ob):
                            return bvhRayHitsAsDrawn(ob.mesh, _rayPoint, _toCam.direction, 0.002,
                                _toCam.distance) if ob.mode == 1 else rayMeshAsDrawn(ob.mesh, _rayPoint,
                                _toCam.direction, 0.002, _toCam.distance)

                        blocked = False
                        if priorOb and testFast(priorOb):
                            blocked = True
                        if not blocked:
                            for fi in range(len(fastMatches)):
                                ob = fastMatches[fi]
                                if testFast(ob):
                                    cand.lastBlocker = ob.mesh
                                    blocked = True
                                    break
                        if blocked:
                            continue

                        if len(sightMatches) == 0:
                            visibleFound = True
                            break

                        for si2 in range(len(sightMatches)):
                            frameHot.add(sightMatches[si2])
                        sightPoints.append(Obj(point=_rayPoint.clone(), butObjs=butObjs, matches=sightMatches))

                    if visibleFound:
                        cand.anyQualifying = True
                    elif len(sightPoints) > 0:
                        deferredSight.append([cand, sightPoints])
                    ni += 1

                if len(deferredSight) > 0 and frameHot.size > 0:
                    hotSightMeshes = frameHot
                    sight.refresh()
                    hotSightMeshes = None
                    for di in range(len(deferredSight)):
                        cand, sightPoints = take(deferredSight[di], 2)
                        if cand.anyQualifying:
                            continue
                        for pi in range(len(sightPoints)):
                            sp = sightPoints[pi]
                            # Pass `but` function rejecting same-owner meshes and meshes whose 2D box missed this ray
                            matchSet = Set(sp.matches) if length(sp.matches) < frameHot.size else None
                            hitMesh = sight.hidden(sp.point, Obj(but=lambda mesh=undefined, *_, matchSet=matchSet,
                                sp=sp: matchSet and not matchSet.has(mesh) or any(isWithin(mesh,
                                b) for b in sp.butObjs), near=0.002))
                            if not hitMesh:
                                cand.anyQualifying = True
                                break

            # Stage 2c: measure surface gap on `nearestK` (or first visible frame) right away to avoid re-posing later
            for j in range(len(jobs)):
                cand, hit = take(jobs[j], 2)
                if not hit or cand.nearDrop or not cand.anyQualifying:
                    continue
                if k == cand.nearestK or cand.minSurfGap == math.inf:
                    sa = ensurePart(cand["def"].i)
                    sb = ensurePart(cand["def"].j)
                    if length(sa.meshes) and length(sb.meshes):
                        sg = measureSurfGap(sa, sb, hit, camPVEl, perspective_2)
                        if sg < cand.minSurfGap:
                            cand.minSurfGap = sg
            oi += 1

        # Post-pass: now that `boxGapByK` is known for all sample frames, measure exact distance on ONLY the
        # single closest-box frame per survivor (and a second frame only if another frame's box beats dBest - 3.5 mm).
        for pass_ in range(2):
            missingByFrame = Map()
            for ci in range(len(candidates)):
                cand = candidates[ci]
                if cand.nearDrop or not cand.anyQualifying:
                    continue
                cutSq = max_pair(0, cand.minDist3D - 0.0035) ** 2 if is_finite(cand.minDist3D) else math.inf
                bestHit = None
                bestGap = math.inf
                for si in irange(length(cand.sampleHits)):
                    hit = cand.sampleHits[si]
                    if cand.measuredKs.has(hit.k):
                        continue
                    bGapSq = default(cand.boxGapByK.get(hit.k), 0)
                    if bGapSq < cutSq and bGapSq < bestGap:
                        bestGap = bGapSq
                        bestHit = hit
                if not bestHit:
                    continue
                list_ = missingByFrame.get(bestHit.k)
                if not truthy(list_):
                    list_ = []
                    missingByFrame.set(bestHit.k, list_)
                js_push(list_, [cand, bestHit])
            if missingByFrame.size == 0:
                break
            ks = sort([*missingByFrame.keys()], lambda a, b: a - b)
            for ki in range(len(ks)):
                k = ks[ki]
                input.pose(frameList[k])
                perspective_2 = not get(cam, "isOrthographicCamera")
                camPV.multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)
                camPVEl = camPV.elements
                jobs = missingByFrame.get(k)
                refreshed = Set()
                for j in range(len(jobs)):
                    cand, hit = take(jobs[j], 2)
                    cand.measuredKs.add(k)
                    if not refreshed.has(cand["def"].i):
                        refreshed.add(cand["def"].i)
                        coarseProject(states[cand["def"].i], cam, W, H)
                    if not refreshed.has(cand["def"].j):
                        refreshed.add(cand["def"].j)
                        coarseProject(states[cand["def"].j], cam, W, H)
                    sa = states[cand["def"].i]
                    sb = states[cand["def"].j]
                    if not length(sa.meshes) or not length(sb.meshes):
                        continue
                    pKey = pairPoseKey(sa, sb)
                    bGapSq = partBoxGapSq(sa, sb) if nil(got := cand.boxGapByK.get(k)) else got
                    if pKey != cand.lastDistKey and (cand.minDist3D == math.inf or bGapSq < max_pair(0,
                            cand.minDist3D - 0.0045) ** 2):
                        cap = min_pair(cand.minDist3D, hit.minRayDist + 1e-4 if is_finite(hit.minRayDist) else math.inf)
                        exact = partSurfaceDistance3D(sa, sb, cap, 0, 0.0045, distVerMap, deformedGeos)
                        if exact < cand.minDist3D:
                            cand.minDist3D = exact
                        cand.lastDistKey = pKey
                    if cand.minSurfGap == math.inf:
                        sg = measureSurfGap(sa, sb, hit, camPVEl, perspective_2)
                        if sg < cand.minSurfGap:
                            cand.minSurfGap = sg

    violations = []
    warnings = []
    perspective = not get(cam, "isOrthographicCamera")

    for ci in range(len(candidates)):
        cand = candidates[ci]
        if cand.nearDrop:
            dropped.near += 1
            continue
        if not cand.anyQualifying:
            if perspective and cand.allFar:
                dropped.far += 1
            else:
                dropped.hidden += 1
            continue

        pa_2 = states[cand["def"].i].part
        pb_2 = states[cand["def"].j].part
        run_2 = cand.run
        peak = run_2[0]
        minGap = run_2[0].minDepthGap
        for i in range(1, len(run_2)):
            if run_2[i].share > peak.share:
                peak = run_2[i]
            if run_2[i].minDepthGap < minGap:
                minGap = run_2[i].minDepthGap
        if is_finite(cand.minSurfGap) and cand.minSurfGap < minGap:
            minGap = cand.minSurfGap
        aInFront = peak.aFront >= peak.shared * 0.5
        id = pa_2.id if aInFront else pb_2.id
        other = pb_2.id if aInFront else pa_2.id
        seconds = div(cand.spanFrames, input.fps)
        dist = cand.minDist3D if is_finite(cand.minDist3D) else minGap

        entry = Obj({"code": "SIGHT_CROSSING", "id": id, "with": other, "frame": run_2[0].f,
            "until": run_2[len(run_2) - 1].f, "seconds": number(fixed(seconds, 3)), "share": number(fixed(peak.share,
            3)), "gap": number(fixed(minGap, 3)), "distance": number(fixed(dist, 3)),
            "message": f"{text(id)} crosses in front of {text(other)} for {fixed(seconds, 2)} s (frames {text(run_2[0].f)}-{text(run_2[len(run_2) - 1].f)}, {fixed(100 * peak.share, 0)}% overlap, {fixed(minGap, 2)} m along sight line, {fixed(dist, 2)} m apart)"})

        if pa_2.kind == "sleeve" and pb_2.kind == "sleeve":
            warnings.append(entry)
        else:
            violations.append(entry)

    return withChecked(Obj(ok=len(violations) == 0, violations=violations, warnings=warnings, allowed=allowedList,
        dropped=dropped), checked, Obj(name="auditSightCrossings"))

def isWithin(o, ancestor):
    q = o
    while q:
        if q == ancestor:
            return True
        q = q.parent
    return False

def pairPoseKey(sa, sb):
    out = ""
    for p in range(2):
        ms = sa.meshes if p == 0 else sb.meshes
        for i in range(len(ms)):
            m = ms[i]
            e = m.matrixWorld.elements
            out += f"{text(default(m.geometry.attributes.position.version, 0))}:{fixed(e[0], 4)},{fixed(e[1], 4)},{fixed(e[2], 4)},{fixed(e[4], 4)},{fixed(e[5], 4)},{fixed(e[6], 4)},{fixed(e[8], 4)},{fixed(e[9], 4)},{fixed(e[10], 4)},{fixed(e[12], 4)},{fixed(e[13], 4)},{fixed(e[14], 4)};"
        out += "|"
    return out

# ── Subject Framing Audit (`SUBJECT_OUT_OF_FRAME`) ───────────────────────────
FRAMING_LIMITS = freeze_data(Obj(margin=0.03, maxOutsideShare=0.15))

_pvMat = T.Matrix4()
_tmpBox = T.Box3()

def readVec3(v, *_):
    if isinstance(v, list) and len(v) >= 3 and is_number(v[0]) and is_number(v[1]) and is_number(v[2]):
        return [v[0], v[1], v[2]]
    if truthy(v) and is_object(v) and is_finite(get(v, "x")) and is_finite(get(v, "y")) and is_finite(get(v, "z")):
        return [get(v, "x"), get(v, "y"), get(v, "z")]
    return None

def normalizeSubjectEntries(subjects, includeSecondary):
    if not truthy(subjects):
        return []
    rawList = []
    if isinstance(subjects, list):
        for i in range(len(subjects)):
            s = at(subjects, i)
            if not s:
                continue
            if get(s, "isObject3D"):
                rawList.append(Obj(name=s.name if truthy(s.name) else f"subject.{i}", object=s, primary=True))
            elif get(s, "isBox3") or truthy(s.min) and truthy(s.max) and not s.object and not s.box:
                rawList.append(Obj(name=f"subject.{i}", box=s, primary=True))
            else:
                rawList.append(merge(Obj(name=(s.name if truthy(s.name) else s.id) or get(s.object,
                    "name") or f"subject.{i}"), s))
    elif get(subjects, "isObject3D"):
        rawList.append(Obj(name=get(subjects, "name") if truthy(get(subjects, "name")) else "subject", object=subjects,
            primary=True))
    elif is_object(subjects):
        for name, val in entries(subjects):
            if not val:
                continue
            if get(val, "isObject3D"):
                rawList.append(Obj(name=name, object=val, primary=True))
            elif get(val, "isBox3") or truthy(val.min) and truthy(val.max) and not val.object and not val.box:
                rawList.append(Obj(name=name, box=val, primary=True))
            else:
                rawList.append(merge(Obj(name=val.name if truthy(val.name) else name), val))
    return [s for s in rawList if includeSecondary or s.primary is not False]

def subjectWorldAABB(entry):
    rawBox = (entry if truthy(entry.min) and truthy(entry.max) else None) if nil(entry.box) else entry.box
    if rawBox:
        mn = readVec3(rawBox.min)
        mx = readVec3(rawBox.max)
        if truthy(mn) and truthy(mx):
            return [mn[0], mn[1], mn[2], mx[0], mx[1], mx[2]]
    obj = (entry.root if get(entry.root, "isObject3D") else None) if nil(got := entry.mesh if nil(entry.object)
        else entry.object) else got
    if get(obj, "isObject3D"):
        obj.updateMatrixWorld(True)
        _tmpBox.setFromObject(obj)
        if not _tmpBox.isEmpty():
            return [_tmpBox.min.x, _tmpBox.min.y, _tmpBox.min.z, _tmpBox.max.x, _tmpBox.max.y, _tmpBox.max.z]
    return None

def projectBoxToNDC(aabb, pvEl):
    """Projects the 8 world AABB corners through `camera.projectionMatrix * camera.matrixWorldInverse` into NDC `[-1, 1]`."""
    minX, minY, minZ, maxX, maxY, maxZ = take(aabb, 6)
    ndcMinX = math.inf
    ndcMaxX = -math.inf
    ndcMinY = math.inf
    ndcMaxY = -math.inf
    ndcMinZ = math.inf
    ndcMaxZ = -math.inf
    behindCount = 0
    for c in range(8):
        x = maxX if u32(c) & 1 else minX
        y = maxY if u32(c) & 2 else minY
        z = maxZ if u32(c) & 4 else minZ
        cx = pvEl[0] * x + pvEl[4] * y + pvEl[8] * z + pvEl[12]
        cy = pvEl[1] * x + pvEl[5] * y + pvEl[9] * z + pvEl[13]
        cz = pvEl[2] * x + pvEl[6] * y + pvEl[10] * z + pvEl[14]
        cw = pvEl[3] * x + pvEl[7] * y + pvEl[11] * z + pvEl[15]
        if cw <= 1e-7:
            behindCount += 1
            continue
        invW = div(1, cw)
        nx = cx * invW
        ny = cy * invW
        nz = cz * invW
        if not is_finite(nx) or not is_finite(ny) or not is_finite(nz):
            behindCount += 1
            continue
        if nx < ndcMinX:
            ndcMinX = nx
        if nx > ndcMaxX:
            ndcMaxX = nx
        if ny < ndcMinY:
            ndcMinY = ny
        if ny > ndcMaxY:
            ndcMaxY = ny
        if nz < ndcMinZ:
            ndcMinZ = nz
        if nz > ndcMaxZ:
            ndcMaxZ = nz
    return Obj(ndcMinX=ndcMinX, ndcMaxX=ndcMaxX, ndcMinY=ndcMinY, ndcMaxY=ndcMaxY, ndcMinZ=ndcMinZ, ndcMaxZ=ndcMaxZ,
        behindCount=behindCount)

def auditSubjectsInFrame(camera=undefined, subjects=undefined, opts=undefined):
    """Audits that every named primary focal subject stays inside the camera frame (`SUBJECT_OUT_OF_FRAME`).

    Projects each subject's 8 world AABB corners through `camera.projectionMatrix * camera.matrixWorldInverse`
    into NDC `[-1, 1]` and flags `SUBJECT_OUT_OF_FRAME` when clipped past the frame margin (default
    `0.03` NDC) or when more than `maxOutsideShare` (default `15%`) of its projected bounds lies outside
    the frame.

    @param {object} camera - Three.js `Camera` (`PerspectiveCamera` or `OrthographicCamera`)
    @param {Array|object} subjects - Named primary focal subjects (Object3Ds, `{ name, object|box, primary? }[]`, or `{ name: object|box }` map)
    @param {object} [opts] - Optional `{ margin, maxOutsideShare, checkDepth, includeSecondary, evalFrame, start, end, frames }`
    """
    if opts is undefined:
        opts = Obj()
    fn = "auditSubjectsInFrame"
    if not get(camera, "projectionMatrix") or not get(camera, "matrixWorldInverse"):
        raise JsTypeError(f"{fn}: camera with projectionMatrix and matrixWorldInverse is required")
    margin = FRAMING_LIMITS.margin if nil(get(opts, "margin")) else get(opts, "margin")
    maxOutsideShare = FRAMING_LIMITS.maxOutsideShare if nil(get(opts, "maxOutsideShare")) else get(opts,
        "maxOutsideShare")
    checkDepth = get(opts, "checkDepth") is not False
    includeSecondary = bool(get(opts, "includeSecondary"))

    list_ = normalizeSubjectEntries(subjects, includeSecondary)
    evalFrame = get(opts, "evalFrame") if callable(get(opts, "evalFrame")) else None
    frameList = undefined
    if isinstance(get(opts, "frames"), list):
        frameList = slice_of(get(opts, "frames"))
    elif evalFrame and is_finite(get(opts, "end")) and get(opts, "end") > default(get(opts, "start"), 0):
        st = default(get(opts, "start"), 0)
        frameList = [st + i for i in irange(get(opts, "end") - st)]
    else:
        frameList = [0]

    if not len(list_) or not len(frameList):
        return withChecked(Obj(ok=True, violations=[], subjects=[]), Obj(subjects=0, frames=len(frameList)),
            Obj(name=fn))

    worstByName = Map()
    details = []
    checkedCount = 0

    for fi in range(len(frameList)):
        frame = frameList[fi]
        if evalFrame:
            evalFrame(frame)
        if callable(get(camera, "updateMatrixWorld")):
            camera.updateMatrixWorld(True)
        if get(camera, "matrixWorldInverse") and get(camera, "matrixWorld"):
            get(camera, "matrixWorldInverse").copy(get(camera, "matrixWorld")).invert()
        _pvMat.multiplyMatrices(get(camera, "projectionMatrix"), get(camera, "matrixWorldInverse"))
        pvEl = _pvMat.elements

        for si in range(len(list_)):
            entry = list_[si]
            aabb = subjectWorldAABB(entry)
            if not aabb:
                continue
            checkedCount += 1

            sMargin = default(entry.margin, margin)
            sMaxOut = default(entry.maxOutsideShare, maxOutsideShare)
            proj = projectBoxToNDC(aabb, pvEl)
            safeLo = -1 + sMargin
            safeHi = 1 - sMargin

            clippedEdges = []
            overshoot = 0
            outsideShare = 0

            if proj.behindCount == 8:
                clippedEdges.append("near")
                overshoot = 2
                outsideShare = 1
            else:
                if proj.behindCount > 0 and checkDepth:
                    clippedEdges.append("near")
                overL = max_pair(0, safeLo - proj.ndcMinX)
                overR = max_pair(0, proj.ndcMaxX - safeHi)
                overB = max_pair(0, safeLo - proj.ndcMinY)
                overT = max_pair(0, proj.ndcMaxY - safeHi)
                if overL > 0:
                    clippedEdges.append("left")
                if overR > 0:
                    clippedEdges.append("right")
                if overB > 0:
                    clippedEdges.append("bottom")
                if overT > 0:
                    clippedEdges.append("top")
                overshoot = max_(overL, overR, overB, overT)

                if checkDepth:
                    if proj.ndcMinZ < -1:
                        clippedEdges.append("near")
                        overshoot = max_pair(overshoot, -1 - proj.ndcMinZ)
                    if proj.ndcMaxZ > 1:
                        clippedEdges.append("far")
                        overshoot = max_pair(overshoot, proj.ndcMaxZ - 1)

                totalW = max_pair(0, proj.ndcMaxX - proj.ndcMinX)
                totalH = max_pair(0, proj.ndcMaxY - proj.ndcMinY)
                inW = max_pair(0, min_pair(1, proj.ndcMaxX) - max_pair(-1, proj.ndcMinX))
                inH = max_pair(0, min_pair(1, proj.ndcMaxY) - max_pair(-1, proj.ndcMinY))
                if totalW * totalH > 1e-12:
                    outsideShare = 1 - div(inW * inH, totalW * totalH)
                else:
                    inside = proj.ndcMinX >= -1 and proj.ndcMaxX <= 1 and proj.ndcMinY >= -1 and proj.ndcMaxY <= 1
                    outsideShare = 0 if inside else 1
                if proj.behindCount > 0:
                    outsideShare = max_pair(outsideShare, proj.behindCount / 8)

            info = Obj(name=entry.name, frame=frame, ndc=Obj(minX=number(fixed(proj.ndcMinX,
                4)) if is_finite(proj.ndcMinX) else None, maxX=number(fixed(proj.ndcMaxX,
                4)) if is_finite(proj.ndcMaxX) else None, minY=number(fixed(proj.ndcMinY,
                4)) if is_finite(proj.ndcMinY) else None, maxY=number(fixed(proj.ndcMaxY,
                4)) if is_finite(proj.ndcMaxY) else None, minZ=number(fixed(proj.ndcMinZ,
                4)) if is_finite(proj.ndcMinZ) else None, maxZ=number(fixed(proj.ndcMaxZ,
                4)) if is_finite(proj.ndcMaxZ) else None), overshoot=number(fixed(overshoot, 4)),
                outsideShare=number(fixed(outsideShare, 4)), clippedEdges=[*Set(clippedEdges)])
            if fi == 0:
                details.append(info)

            failed = overshoot > 0 or outsideShare > sMaxOut or checkDepth and proj.behindCount > 0
            if failed:
                severity = max_pair(overshoot, outsideShare)
                prev = worstByName.get(entry.name)
                if not prev or severity > prev._severity:
                    worstByName.set(entry.name, Obj(_severity=severity, code="SUBJECT_OUT_OF_FRAME", id=entry.name,
                        frame=frame, ndc=info.ndc, overshoot=info.overshoot, outsideShare=info.outsideShare,
                        clippedEdges=info.clippedEdges, measured=info.outsideShare if info.outsideShare > sMaxOut
                        else info.overshoot, limit=sMaxOut if info.outsideShare > sMaxOut else sMargin,
                        message=f"{text(entry.name)}: clipped out of frame on {join(info.clippedEdges, ", ") or "border"} ({fixed(info.outsideShare * 100, 1)}% outside, NDC overshoot {fixed(info.overshoot, 3)}, margin {text(sMargin)})",
                        suggestedFix=Obj(action="reframeSubject", id=entry.name, clippedEdges=info.clippedEdges)))

    def fn_2(opts):
        _severity = opts._severity
        v = omit(opts, "_severity")
        return v
    violations = [fn_2(v) for v in [*worstByName.values()]]
    return withChecked(Obj(ok=len(violations) == 0, violations=violations, subjects=details), Obj(subjects=checkedCount,
        frames=len(frameList)), Obj(name=fn))

# ── Silhouette Contrast Audit (`SILHOUETTE_LOST`) ────────────────────────────
SILHOUETTE_LIMITS = freeze_data(Obj(minLumaDiff=0.035, maxLostShare=0.60, darkThreshold=0.45, ringWidth=4,
    innerDepth=3))

def pixelLuma(buf, width, x, y):
    o = (y * width + x) * 4
    return (0.2126 * buf[o] + 0.7152 * buf[o + 1] + 0.0722 * buf[o + 2]) / 255

def isMaskArray(x, totalPixels):
    return bool(truthy(x) and (is_view(x) or isinstance(x, list)) and len(x) >= totalPixels and is_number(x[0]))

def projectRegionFrom3D(entry, width, height):
    cam = entry.camera
    if not get(cam, "projectionMatrix") or not get(cam, "matrixWorldInverse"):
        return None
    aabb = subjectWorldAABB(entry)
    if not aabb:
        return None
    if callable(get(cam, "updateMatrixWorld")):
        cam.updateMatrixWorld(True)
    if get(cam, "matrixWorld"):
        get(cam, "matrixWorldInverse").copy(get(cam, "matrixWorld")).invert()
    _pvMat.multiplyMatrices(get(cam, "projectionMatrix"), get(cam, "matrixWorldInverse"))
    proj = projectBoxToNDC(aabb, _pvMat.elements)
    if proj.behindCount == 8:
        return None
    x0 = iround((proj.ndcMinX + 1) * 0.5 * width)
    x1 = iround((proj.ndcMaxX + 1) * 0.5 * width)
    y0 = iround((1 - proj.ndcMaxY) * 0.5 * height)
    y1 = iround((1 - proj.ndcMinY) * 0.5 * height)
    return Obj(x0=x0, y0=y0, x1=x1, y1=y1)

def parseBoxRegion(r, width, height):
    if not r or not is_object(r):
        return None
    if r.camera and (r.object or r.box or truthy(r.min) and truthy(r.max)):
        return projectRegionFrom3D(r, width, height)
    if is_finite(r.x0) and is_finite(r.y0) and is_finite(r.x1) and is_finite(r.y1):
        return Obj(x0=iround(r.x0), y0=iround(r.y0), x1=iround(r.x1), y1=iround(r.y1))
    if is_finite(r.minX) and is_finite(r.minY) and is_finite(r.maxX) and is_finite(r.maxY):
        return Obj(x0=iround(r.minX), y0=iround(r.minY), x1=iround(r.maxX), y1=iround(r.maxY))
    if is_finite(r.x) and is_finite(r.y) and is_finite(r.width) and is_finite(r.height):
        return Obj(x0=iround(r.x), y0=iround(r.y), x1=iround(r.x + r.width - 1), y1=iround(r.y + r.height - 1))
    return None

def normalizeSilhouetteRegions(maskOrRegions, width, height):
    totalPixels = width * height
    if not truthy(maskOrRegions):
        return []
    if isMaskArray(maskOrRegions, totalPixels):
        return [Obj(name="subject", mask=maskOrRegions, box=None)]
    list_ = []
    def push(name=undefined, item=undefined, *_):
        if not item:
            return
        if isMaskArray(item, totalPixels):
            list_.append(Obj(name=name, mask=item, box=None))
            return
        if is_object(item):
            id = (item.name if truthy(item.name) else item.id) or name
            if isMaskArray(item.mask, totalPixels):
                list_.append(Obj(name=id, mask=item.mask, box=None, opts=item))
                return
            box = parseBoxRegion(item, width, height)
            if box:
                list_.append(Obj(name=id, mask=None, box=box, opts=item))
    if isinstance(maskOrRegions, list):
        for i in range(len(maskOrRegions)):
            push(f"subject.{i}", maskOrRegions[i])
    elif is_object(maskOrRegions):
        if get(maskOrRegions, "mask") or parseBoxRegion(maskOrRegions, width, height):
            push(get(maskOrRegions, "name") if truthy(get(maskOrRegions, "name")) else "subject", maskOrRegions)
        else:
            for k, v in entries(maskOrRegions):
                push(k, v)
    return list_

def measureMaskSilhouette(buf, width, height, mask, minLumaDiff, ringWidth, innerDepth):
    perimeterPixels = 0
    lostPixels = 0
    sumDiff = 0
    sumFg = 0
    sumBg = 0

    for y in irange(height):
        row = y * width
        for x in irange(width):
            if not mask[row + x] > 0:
                continue
            outL = x > 0 and not at(mask, row + x - 1) > 0
            outR = x + 1 < width and not mask[row + x + 1] > 0
            outU = y > 0 and not at(mask, row - width + x) > 0
            outD = y + 1 < height and not mask[row + width + x] > 0
            if not outL and not outR and not outU and not outD:
                continue

            # Local outward normal from 3x3 neighborhood of outside pixels.
            nx = 0
            ny = 0
            for dy in range(-1, 1 + 1):
                yy = y + dy
                if yy < 0 or yy >= height:
                    continue
                r2 = yy * width
                for dx in range(-1, 1 + 1):
                    xx = x + dx
                    if xx < 0 or xx >= width:
                        continue
                    if not mask[r2 + xx] > 0:
                        nx += dx
                        ny += dy
            nl = math.hypot(nx, ny)
            if nl < 1e-6:
                continue
            nx = div(nx, nl)
            ny = div(ny, nl)

            fgSum = 0
            fgN = 0
            for s in irange(innerDepth):
                sx = iround(x - nx * s)
                sy = iround(y - ny * s)
                if sx < 0 or sx >= width or sy < 0 or sy >= height:
                    break
                if at(mask, sy * width + sx) > 0:
                    fgSum += pixelLuma(buf, width, sx, sy)
                    fgN += 1
            bgSum = 0
            bgN = 0
            for s in irange(1, ringWidth, last=True):
                sx = iround(x + nx * s)
                sy = iround(y + ny * s)
                if sx < 0 or sx >= width or sy < 0 or sy >= height:
                    break
                if not mask[sy * width + sx] > 0:
                    bgSum += pixelLuma(buf, width, sx, sy)
                    bgN += 1
            if not fgN or not bgN:
                continue
            fgL = div(fgSum, fgN)
            bgL = div(bgSum, bgN)
            diff = abs(fgL - bgL)
            perimeterPixels += 1
            sumDiff += diff
            sumFg += fgL
            sumBg += bgL
            if diff < minLumaDiff:
                lostPixels += 1
    return Obj(perimeterPixels=perimeterPixels, lostPixels=lostPixels, sumDiff=sumDiff, sumFg=sumFg, sumBg=sumBg)

def measureBoxSilhouette(buf, width, height, box, minLumaDiff, ringWidth, innerDepth):
    x0 = max_pair(0, min_pair(width - 1, box.x0))
    y0 = max_pair(0, min_pair(height - 1, box.y0))
    x1 = max_pair(0, min_pair(width - 1, box.x1))
    y1 = max_pair(0, min_pair(height - 1, box.y1))
    if x1 < x0 or y1 < y0:
        return Obj(perimeterPixels=0, lostPixels=0, sumDiff=0, sumFg=0, sumBg=0)

    perimeterPixels = 0
    lostPixels = 0
    sumDiff = 0
    sumFg = 0
    sumBg = 0

    def sampleEdgePixel(px, py, nx, ny):
        nonlocal perimeterPixels, sumDiff, sumFg, sumBg, lostPixels
        fgSum = 0
        fgN = 0
        for s in irange(innerDepth):
            sx = px - nx * s
            sy = py - ny * s
            if sx < x0 or sx > x1 or sy < y0 or sy > y1:
                break
            fgSum += pixelLuma(buf, width, sx, sy)
            fgN += 1
        bgSum = 0
        bgN = 0
        for s in irange(1, ringWidth, last=True):
            sx = px + nx * s
            sy = py + ny * s
            if sx < 0 or sx >= width or sy < 0 or sy >= height:
                break
            bgSum += pixelLuma(buf, width, sx, sy)
            bgN += 1
        if not fgN or not bgN:
            return
        fgL = div(fgSum, fgN)
        bgL = div(bgSum, bgN)
        diff = abs(fgL - bgL)
        perimeterPixels += 1
        sumDiff += diff
        sumFg += fgL
        sumBg += bgL
        if diff < minLumaDiff:
            lostPixels += 1

    x = x0
    while x <= x1:
        sampleEdgePixel(x, y0, 0, -1)
        if y1 > y0:
            sampleEdgePixel(x, y1, 0, 1)
        x += 1
    y = y0 + 1
    while y < y1:
        sampleEdgePixel(x0, y, -1, 0)
        if x1 > x0:
            sampleEdgePixel(x1, y, 1, 0)
        y += 1

    return Obj(perimeterPixels=perimeterPixels, lostPixels=lostPixels, sumDiff=sumDiff, sumFg=sumFg, sumBg=sumBg)

def auditSilhouetteSeparation(rgbaBuffer=undefined, width=undefined, height=undefined, maskOrRegions=undefined,
        opts=undefined):
    """Audits foreground-to-background silhouette luminance contrast (`SILHOUETTE_LOST`) on an RGBA pixel buffer.

    Samples each subject's perimeter (from a binary/alpha pixel mask or a screen-space bounding box)
    against its immediate outward background ring. Flags `SILHOUETTE_LOST` when the luminance
    difference is `< minLumaDiff` (default `0.035`, ~9/255 sRGB) over `> maxLostShare` (default `60%`)
    of the subject's perimeter.

    @param {Uint8Array|Uint8ClampedArray|number[]} rgbaBuffer - Flat RGBA pixel buffer (`width * height * 4` bytes)
    @param {number} width - Image width in pixels
    @param {number} height - Image height in pixels
    @param {Uint8Array|Array|object} maskOrRegions - Pixel mask (`width * height`), region `{ x, y, width, height }` / `{ x0, y0, x1, y1 }`, array of regions, or `{ name: regionOrMask }` map
    @param {object} [opts] - Optional `{ minLumaDiff, maxLostShare, ringWidth, innerDepth, darkOnly, darkThreshold, limits }`
    """
    if opts is undefined:
        opts = Obj()
    fn = "auditSilhouetteSeparation"
    if not is_integer(width) or not is_integer(height) or width <= 0 or height <= 0:
        raise RangeError(f"{fn}: width and height must be positive integers")
    if not rgbaBuffer or length(rgbaBuffer) < width * height * 4:
        raise RangeError(f"{fn}: rgbaBuffer must hold at least width * height * 4 bytes")
    lim = merge(SILHOUETTE_LIMITS, opts.limits)
    if not nil(opts.minLumaDiff):
        lim.minLumaDiff = opts.minLumaDiff
    if not nil(opts.maxLostShare):
        lim.maxLostShare = opts.maxLostShare
    if not nil(opts.ringWidth):
        lim.ringWidth = opts.ringWidth
    if not nil(opts.innerDepth):
        lim.innerDepth = opts.innerDepth
    if not nil(opts.darkThreshold):
        lim.darkThreshold = opts.darkThreshold
    darkOnly = bool(opts.darkOnly)

    regions = normalizeSilhouetteRegions(maskOrRegions, width, height)
    if not len(regions):
        return withChecked(Obj(ok=True, violations=[], subjects=[]), Obj(subjects=0, perimeterPixels=0), Obj(name=fn))

    violations = []
    details = []
    checkedSubjects = 0
    totalPerimeter = 0

    for i in range(len(regions)):
        reg = regions[i]
        minLumaDiff = lim.minLumaDiff if nil(got := get(reg.opts, "minLumaDiff")) else got
        maxLostShare = lim.maxLostShare if nil(got_2 := get(reg.opts, "maxLostShare")) else got_2
        ringWidth = max_pair(1, iround(lim.ringWidth if nil(got_3 := get(reg.opts, "ringWidth")) else got_3))
        innerDepth = max_pair(1, iround(lim.innerDepth if nil(got_4 := get(reg.opts, "innerDepth")) else got_4))

        m = measureMaskSilhouette(rgbaBuffer, width, height, reg.mask, minLumaDiff, ringWidth,
            innerDepth) if reg.mask else measureBoxSilhouette(rgbaBuffer, width, height, reg.box, minLumaDiff,
            ringWidth, innerDepth)

        if m.perimeterPixels <= 0:
            continue
        checkedSubjects += 1
        totalPerimeter += m.perimeterPixels

        lostShare = div(m.lostPixels, m.perimeterPixels)
        meanLumaDiff = div(m.sumDiff, m.perimeterPixels)
        subjectLuma = div(m.sumFg, m.perimeterPixels)
        backgroundLuma = div(m.sumBg, m.perimeterPixels)

        info = Obj(name=reg.name, perimeterPixels=m.perimeterPixels, lostPixels=m.lostPixels,
            lostShare=number(fixed(lostShare, 4)), meanLumaDiff=number(fixed(meanLumaDiff, 4)),
            subjectLuma=number(fixed(subjectLuma, 4)), backgroundLuma=number(fixed(backgroundLuma, 4)))
        details.append(info)

        eligible = not darkOnly or subjectLuma <= lim.darkThreshold
        if eligible and lostShare > maxLostShare:
            violations.append(Obj(code="SILHOUETTE_LOST", id=reg.name, lostShare=info.lostShare,
                maxLostShare=maxLostShare, meanLumaDiff=info.meanLumaDiff, minLumaDiff=minLumaDiff,
                subjectLuma=info.subjectLuma, backgroundLuma=info.backgroundLuma, perimeterPixels=m.perimeterPixels,
                measured=info.lostShare, limit=maxLostShare, unit="ratio",
                message=f"{text(reg.name)}: silhouette lost over {fixed(lostShare * 100, 1)}% of perimeter (mean luma diff {fixed(meanLumaDiff, 4)} < {text(minLumaDiff)}, limit {fixed(maxLostShare * 100, 0)}%)",
                suggestedFix=Obj(action="increaseRimOrBackgroundContrast", id=reg.name, minLumaDiff=minLumaDiff)))

    return withChecked(Obj(ok=len(violations) == 0, violations=violations, subjects=details),
        Obj(subjects=checkedSubjects, perimeterPixels=totalPerimeter), Obj(name=fn))

