# SPDX-License-Identifier: MIT
# Translated from src/validation/scene_fingerprint.js. Do not edit.
"""NEngine Multi-Frame Scene Fingerprint & Diff

Turns an animated scene into deterministic per-frame, per-part, and whole-scene
digests covering everything that changes the rendered picture: drawn meshes,
points, and lines, world transforms (rounded to 1e-6), shadow switches
(`castShadow`, `receiveShadow`, light shadow state), geometry positions,
normals, indices, UVs, vertex colours, morph targets and influences, instanced
matrices and colours, material colour / PBR / emissive / draw state
(`depthWrite`, `depthTest`, `blending`, `side`, `renderOrder`), shader patches
(`onBeforeCompile`, `customProgramCacheKey`, `defines`, own `onBeforeRender`),
`ShaderMaterial` uniforms (scalars, vectors, colours, matrices, textures,
arrays in sorted key order), transparent coplanar sibling order, texture
pixels and UV transforms, lights (with target), camera (including moved parent
rigs), scene background, and fog.

Non-visual state never changes the digest: `uuid`, opaque sibling build order,
object/material/light/texture names (used only to report which part changed),
`userData`, and unused material slots not referenced by `geometry.groups`.
Textures whose pixels cannot be read (e.g. `CanvasTexture` or plain `Texture`
in Node) are reported in `warnings` by part name rather than skipped silently.

Uses SHA-256 in Node.js (`kind: 'sha256'`) and falls back to 64-bit FNV-1a
(`createDigest()`, `kind: 'fnv1a64'`) in browsers without `node:crypto`.
"""
import math
from ..js import (Error, Float32Array, Float64Array, JsTypeError, Map, Obj, RangeError, Set, TextEncoder, Uint32Array,
    Uint8Array, at, bump, char_code, default, div, fields, freeze_data, get, has, has_own, irange, iround, is_finite,
    is_integer, is_nan, is_number, is_object, is_view, join, keys as js_keys, length, min_pair, nil, pop, push,
    same as js_same, slice_of, some, sort, take, text, to_string, truthy, typeof, u32, undefined)
from ..core.three import THREE
from ..characters.clothing import assertClothesDraped
from .physics_audit import createDigest
from .proof import withChecked

_crypto = True

TEXTURE_SLOTS = freeze_data(["map", "emissiveMap", "roughnessMap", "metalnessMap", "normalMap", "bumpMap", "alphaMap",
    "aoMap", "envMap", "lightMap", "specularMap", "gradientMap"])

# Reusable scratch buffers for zero-GC numeric hashing and transparent depth/AABB checks.
_f64 = Float64Array(1)
_f64Bytes = Uint8Array(_f64.buffer)
_u32 = Uint32Array(1)
_u32Bytes = Uint8Array(_u32.buffer)
_batchF64 = Float64Array(1024)
_batchBytes = Uint8Array(_batchF64.buffer)
_textEncoder = TextEncoder() if not True else None
_tmpVec = THREE.Vector3()
_tmpVec4 = THREE.Vector4()
_tmpBox = THREE.Box3()
_tmpMat = THREE.Matrix4()
_tmpVP = THREE.Matrix4()

QUANT_SCALE = 1e6
DEPTH_QUANT = 1e4  # 0.1 mm plane tolerance for coplanar transparent ordering

def round6(v):
    if not is_finite(v):
        return v
    r = iround(v * QUANT_SCALE)
    return 0 if r == 0 else r

def encodeUtf8(str_):
    if _textEncoder:
        return _textEncoder.encode(str_)
    out = Uint8Array(length(str_))
    for i in irange(length(str_)):
        out[i] = u32(char_code(str_, i)) & 0xff
    return out

def hashFloatAttribute(attr, kind, attrCache):
    cached = attrCache.get(attr)
    if cached and cached.version == attr.version:
        return cached.hash
    h = makeHasher(kind)
    h.u32(u32(attr.count))
    h.u32(u32(attr.itemSize))
    arr = attr.array
    used = min_pair(length(arr), attr.count * attr.itemSize)
    h.q6Array(arr, used)
    hash = h.hex()
    attrCache.set(attr, Obj(version=attr.version, hash=hash))
    return hash

def hashIndexAttribute(index, kind, attrCache):
    cached = attrCache.get(index)
    if cached and cached.version == index.version:
        return cached.hash
    h = makeHasher(kind)
    h.u32(u32(index.count))
    arr = index.array
    bytes = Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength)
    h.bytes(bytes)
    hash = h.hex()
    attrCache.set(index, Obj(version=index.version, hash=hash))
    return hash

def tryReadTexturePixels(tex):
    img = get(tex, "image")
    if not img:
        return None
    if is_view(get(img, "data")):
        return Obj(width=default(get(img, "width"), 0), height=default(get(img, "height"), 0), bytes=Uint8Array(get(img,
            "data").buffer, get(img, "data").byteOffset, get(img, "data").byteLength))
    if callable(get(img, "getContext")) and get(img, "width") > 0 and get(img, "height") > 0:
        try:
            ctx = img.getContext("2d")
            if ctx and callable(get(ctx, "getImageData")):
                data = ctx.getImageData(0, 0, get(img, "width"), get(img, "height")).data
                if is_view(data):
                    return Obj(width=get(img, "width"), height=get(img, "height"), bytes=Uint8Array(get(data, "buffer"),
                        get(data, "byteOffset"), get(data, "byteLength")))
        except Error:
            return None
    return None

def hashTexture(tex, kind, frameTexCache, warnCtx):
    cached = frameTexCache.get(tex)
    if not cached:
        h = makeHasher(kind)
        px = tryReadTexturePixels(tex)
        unreadable = px is None
        if px:
            h.str("pixels")
            h.u32(u32(px.width))
            h.u32(u32(px.height))
            h.u32(u32(default(get(tex, "format"), 0)))
            h.u32(u32(default(get(tex, "type"), 0)))
            h.bytes(px.bytes)
        else:
            h.str("unreadable")
            h.u32(u32(default(get(get(tex, "image"), "width"), 0)))
            h.u32(u32(default(get(get(tex, "image"), "height"), 0)))
            h.u32(u32(default(get(tex, "format"), 0)))
            h.u32(u32(default(get(tex, "type"), 0)))
        # UV transforms and sampling state affect rendered pixels even on identical texels.
        if get(tex, "repeat"):
            h.q6(get(tex, "repeat").x)
            h.q6(get(tex, "repeat").y)
        if truthy(get(tex, "offset")):
            h.q6(get(tex, "offset").x)
            h.q6(get(tex, "offset").y)
        if truthy(get(tex, "center")):
            h.q6(get(tex, "center").x)
            h.q6(get(tex, "center").y)
        h.q6(get(tex, "rotation") if is_number(get(tex, "rotation")) else 0)
        h.u32(u32(default(get(tex, "wrapS"), 0)))
        h.u32(u32(default(get(tex, "wrapT"), 0)))
        h.u32(1 if get(tex, "flipY") else 0)
        h.str(get(tex, "colorSpace") or "")
        cached = Obj(hash=h.hex(), unreadable=unreadable)
        frameTexCache.set(tex, cached)

    if cached.unreadable and warnCtx:
        warnCtx.warnUnreadable(tex, warnCtx.partName, warnCtx.slot)
    return cached.hash

def hashUniformValueInto(h, val, kind, frameTexCache, warnCtx, seen):
    if val is None:
        h.str("null")
        return
    if val is undefined:
        h.str("undef")
        return
    t = typeof(val)
    if t == "number":
        h.str("num")
        h.q6(val)
        return
    if t == "boolean":
        h.str("bool")
        h.u32(1 if truthy(val) else 0)
        return
    if t == "string":
        h.str("str")
        h.str(val)
        return
    if t != "object":
        h.str("other")
        return
    if get(val, "isTexture"):
        h.str("tex")
        h.str(hashTexture(val, kind, frameTexCache, warnCtx))
        return
    if get(val, "isColor"):
        h.str("col")
        h.q6(get(val, "r"))
        h.q6(get(val, "g"))
        h.q6(get(val, "b"))
        return
    if get(val, "isVector2"):
        h.str("v2")
        h.q6(get(val, "x"))
        h.q6(get(val, "y"))
        return
    if get(val, "isVector3"):
        h.str("v3")
        h.q6(get(val, "x"))
        h.q6(get(val, "y"))
        h.q6(get(val, "z"))
        return
    if get(val, "isVector4") or get(val, "isQuaternion"):
        h.str("q4" if get(val, "isQuaternion") else "v4")
        h.q6(get(val, "x"))
        h.q6(get(val, "y"))
        h.q6(get(val, "z"))
        h.q6(get(val, "w"))
        return
    if get(val, "isMatrix3") or get(val, "isMatrix4"):
        h.str("m4" if get(val, "isMatrix4") else "m3")
        h.q6Array(get(val, "elements"), length(get(val, "elements")))
        return
    if is_view(val):
        h.str("typed")
        if isinstance(val, Float32Array) or isinstance(val, Float64Array):
            h.q6Array(val, len(val))
        else:
            h.bytes(Uint8Array(get(val, "buffer"), get(val, "byteOffset"), get(val, "byteLength")))
        return
    if seen.has(val):
        h.str("cycle")
        return
    seen.add(val)
    if isinstance(val, list):
        h.str("arr")
        h.u32(u32(len(val)))
        for i in range(len(val)):
            hashUniformValueInto(h, val[i], kind, frameTexCache, warnCtx, seen)
    else:
        h.str("obj")
        keys = sort(js_keys(val))
        h.u32(u32(len(keys)))
        for i in range(len(keys)):
            k = keys[i]
            h.str(k)
            hashUniformValueInto(h, val[k], kind, frameTexCache, warnCtx, seen)
    seen.delete(val)

def hashMaterialInto(h, mat, kind, frameTexCache, partName, warnUnreadable):
    if not mat:
        h.u32(0)
        return
    h.u32(1)
    h.str(get(mat, "type") or "Material")
    h.u32(0 if get(mat, "visible") is False else 1)
    if truthy(get(mat, "color")):
        h.u32(1)
        h.q6(get(mat, "color").r)
        h.q6(get(mat, "color").g)
        h.q6(get(mat, "color").b)
    else:
        h.u32(0)
    h.q6(get(mat, "opacity") if is_number(get(mat, "opacity")) else 1)
    h.u32(1 if get(mat, "transparent") else 0)
    h.q6(get(mat, "alphaTest") if is_number(get(mat, "alphaTest")) else 0)
    h.u32(0 if get(mat, "depthWrite") is False else 1)
    h.u32(0 if get(mat, "depthTest") is False else 1)
    h.u32(u32(THREE.NormalBlending if nil(get(mat, "blending")) else get(mat, "blending")))
    h.u32(u32(THREE.FrontSide if nil(get(mat, "side")) else get(mat, "side")))
    h.u32(1 if get(mat, "wireframe") else 0)
    h.u32(1 if get(mat, "vertexColors") else 0)
    h.q6(get(mat, "roughness") if is_number(get(mat, "roughness")) else -1)
    h.q6(get(mat, "metalness") if is_number(get(mat, "metalness")) else -1)
    if get(mat, "emissive"):
        h.u32(1)
        h.q6(get(mat, "emissive").r)
        h.q6(get(mat, "emissive").g)
        h.q6(get(mat, "emissive").b)
    else:
        h.u32(0)
    h.q6(get(mat, "emissiveIntensity") if is_number(get(mat, "emissiveIntensity")) else 0)
    if is_number(get(mat, "size")):
        h.q6(get(mat, "size"))
    if isinstance(get(mat, "sizeAttenuation"), bool):
        h.u32(1 if get(mat, "sizeAttenuation") else 0)
    if is_number(get(mat, "linewidth")):
        h.q6(get(mat, "linewidth"))
    if is_number(get(mat, "dashSize")):
        h.q6(get(mat, "dashSize"))
    if is_number(get(mat, "gapSize")):
        h.q6(get(mat, "gapSize"))

    for i in range(len(TEXTURE_SLOTS)):
        slot = TEXTURE_SLOTS[i]
        tex = at(mat, slot)
        if tex and get(tex, "isTexture"):
            h.str(slot)
            h.str(hashTexture(tex, kind, frameTexCache, Obj(warnUnreadable=warnUnreadable, partName=partName,
                slot=slot)))

    if get(mat, "uniforms") and is_object(get(mat, "uniforms")):
        h.str("shader")
        if isinstance(get(mat, "vertexShader"), str):
            h.str(get(mat, "vertexShader"))
        if isinstance(get(mat, "fragmentShader"), str):
            h.str(get(mat, "fragmentShader"))
        keys = sort(js_keys(get(mat, "uniforms")))
        h.u32(u32(len(keys)))
        seen = Set()
        for i in range(len(keys)):
            k = keys[i]
            h.str(k)
            entry = at(get(mat, "uniforms"), k)
            val = entry.value if entry and is_object(entry) and has(entry, "value") else entry
            hashUniformValueInto(h, val, kind, frameTexCache, Obj(warnUnreadable=warnUnreadable, partName=partName,
                slot=f"uniform.{text(k)}"), seen)
    if callable(get(mat, "onBeforeCompile")):
        h.str("obc")
        h.str(to_string(get(mat, "onBeforeCompile")))
    if callable(get(mat, "customProgramCacheKey")):
        h.str("pck")
        h.str(text(mat.customProgramCacheKey()))
    if get(mat, "defines") and is_object(get(mat, "defines")):
        dKeys = sort(js_keys(get(mat, "defines")))
        if len(dKeys) > 0:
            h.str("defines")
            h.u32(u32(len(dKeys)))
            for i in range(len(dKeys)):
                h.str(dKeys[i])
                h.str(text(at(get(mat, "defines"), dKeys[i])))
    h.str("|")

def activeMaterialsFor(obj, geom):
    rawMat = obj.material
    if not truthy(rawMat):
        return Obj(mats=[], groups=None)
    if not isinstance(rawMat, list):
        return Obj(mats=[rawMat], groups=None)
    rawGroups = geom.groups if isinstance(get(geom, "groups"), list) else []
    activeGroups = [g for g in rawGroups if g and g.count > 0]
    if len(activeGroups) > 0:
        usedIndices = []
        seen = Set()
        for i in range(len(activeGroups)):
            idx = default(activeGroups[i].materialIndex, 0)
            if not seen.has(idx):
                seen.add(idx)
                usedIndices.append(idx)
        usedIndices.sort()
        mats = [at(rawMat, idx) or None for idx in usedIndices]
        return Obj(mats=mats, groups=activeGroups, usedIndices=usedIndices)
    return Obj(mats=[rawMat[0]] if len(rawMat) > 0 else [], groups=None)

def isMaterialTransparent(mat=undefined, *_):
    if not mat:
        return False
    return bool(get(mat, "transparent")) or is_number(get(mat, "opacity")) and get(mat, "opacity") < 1

def computeWorldBoxOf(obj, geom):
    if not geom.boundingBox:
        geom.computeBoundingBox()
    bb = geom.boundingBox
    if not bb or bb.isEmpty():
        return None
    _tmpBox.copy(bb).applyMatrix4(obj.matrixWorld)
    return Obj(minX=_tmpBox.min.x, minY=_tmpBox.min.y, minZ=_tmpBox.min.z, maxX=_tmpBox.max.x, maxY=_tmpBox.max.y,
        maxZ=_tmpBox.max.z, cx=0.5 * (_tmpBox.min.x + _tmpBox.max.x), cy=0.5 * (_tmpBox.min.y + _tmpBox.max.y),
        cz=0.5 * (_tmpBox.min.z + _tmpBox.max.z))

def boxesOverlap(a, b, eps=1e-4):
    if not a or not b:
        return True
    return a.minX <= b.maxX + eps and a.maxX >= b.minX - eps and a.minY <= b.maxY + eps and a.maxY >= b.minY - eps and a.minZ <= b.maxZ + eps and a.maxZ >= b.minZ - eps

def hashDrawableRecord(obj, kind, attrCache, frameTexCache, partName, warnUnreadable):
    geom = get(obj, "geometry")
    pos = get(get(geom, "attributes"), "position")
    if not pos:
        return None

    src = activeMaterialsFor(obj, geom)
    mats, groups, usedIndices = src.mats, src.groups, src.usedIndices
    if len(mats) > 0 and all(m and m.visible is False for m in mats):
        return None

    h = makeHasher(kind)
    drawType = "mesh" if get(obj, "isMesh") else "points" if get(obj, "isPoints") else "line_loop" if get(obj,
        "isLineLoop") else "line_segments" if get(obj, "isLineSegments") else "line"
    h.str(drawType)
    h.q6(get(obj, "renderOrder") or 0)
    h.u32(1 if get(obj, "castShadow") else 0)
    h.u32(1 if get(obj, "receiveShadow") else 0)
    h.q6Array(get(obj, "matrixWorld").elements, 16)
    h.str(hashFloatAttribute(pos, kind, attrCache))

    if truthy(geom.attributes.normal):
        h.u32(1)
        h.str(hashFloatAttribute(geom.attributes.normal, kind, attrCache))
    else:
        h.u32(0)
    if truthy(geom.index):
        h.u32(1)
        h.str(hashIndexAttribute(geom.index, kind, attrCache))
    else:
        h.u32(0)
    if truthy(geom.attributes.color):
        h.u32(1)
        h.str(hashFloatAttribute(geom.attributes.color, kind, attrCache))
    else:
        h.u32(0)
    if geom.attributes.uv:
        h.u32(1)
        h.str(hashFloatAttribute(geom.attributes.uv, kind, attrCache))
    else:
        h.u32(0)

    # Draw range if restricted
    dr = geom.drawRange
    if dr and (dr.start != 0 or dr.count != math.inf):
        h.u32(1)
        h.u32(u32(dr.start))
        h.f64(dr.count)
    else:
        h.u32(0)

    # Morph targets and influences
    influences = get(obj, "morphTargetInfluences")
    if isinstance(influences, list) and len(influences) > 0:
        h.u32(1)
        h.q6Array(influences, len(influences))
    else:
        h.u32(0)
    morphAttrs = geom.morphAttributes
    morphKeys = sort(js_keys(morphAttrs)) if morphAttrs and is_object(morphAttrs) else []
    if len(morphKeys) > 0:
        h.u32(u32(len(morphKeys)))
        h.u32(1 if geom.morphTargetsRelative else 0)
        for i in range(len(morphKeys)):
            k = morphKeys[i]
            list_ = morphAttrs[k] if isinstance(morphAttrs[k], list) else []
            h.str(k)
            h.u32(u32(len(list_)))
            for j in range(len(list_)):
                h.str(hashFloatAttribute(list_[j], kind, attrCache))
    else:
        h.u32(0)

    # InstancedMesh matrices and instance colours
    if get(obj, "isInstancedMesh"):
        h.u32(u32(get(obj, "count")))
        if get(get(obj, "instanceMatrix"), "array"):
            h.q6Array(get(obj, "instanceMatrix").array, get(obj, "count") * 16)
        if get(get(obj, "instanceColor"), "array"):
            h.u32(1)
            h.q6Array(get(obj, "instanceColor").array, get(obj, "count") * 3)
        else:
            h.u32(0)
    else:
        h.u32(0)

    # Active material groups & used material slots only (unused slots ignored)
    if truthy(groups):
        h.u32(u32(len(groups)))
        for i in range(len(groups)):
            g = groups[i]
            h.u32(u32(default(g.start, 0)))
            h.u32(u32(default(g.count, 0)))
            h.u32(u32(default(g.materialIndex, 0)))
        h.u32(u32(len(usedIndices)))
        for i in range(len(usedIndices)):
            h.u32(u32(usedIndices[i]))
            hashMaterialInto(h, mats[i], kind, frameTexCache, partName, warnUnreadable)
    else:
        h.u32(0)
        h.u32(u32(len(mats)))
        for i in range(len(mats)):
            hashMaterialInto(h, mats[i], kind, frameTexCache, partName, warnUnreadable)
    if has_own(obj, "onBeforeRender") and callable(get(obj, "onBeforeRender")):
        h.str("obr")
        h.str(to_string(get(obj, "onBeforeRender")))
    else:
        h.u32(0)

    transparent = some(mats, isMaterialTransparent)
    return Obj(hash=h.hex(), transparent=transparent, renderOrder=get(obj, "renderOrder") or 0,
        box=computeWorldBoxOf(obj, geom) if transparent else None)

def hashLightRecord(light, kind):
    h = makeHasher(kind)
    h.str("light")
    h.str(get(light, "type") or "Light")
    h.q6Array(get(light, "matrixWorld").elements, 16)
    if truthy(get(light, "color")):
        h.u32(1)
        h.q6(get(light, "color").r)
        h.q6(get(light, "color").g)
        h.q6(get(light, "color").b)
    else:
        h.u32(0)
    h.q6(get(light, "intensity") if is_number(get(light, "intensity")) else 0)
    if get(light, "groundColor"):
        h.u32(1)
        h.q6(get(light, "groundColor").r)
        h.q6(get(light, "groundColor").g)
        h.q6(get(light, "groundColor").b)
    else:
        h.u32(0)
    if is_number(get(light, "distance")):
        h.q6(get(light, "distance"))
    if is_number(get(light, "decay")):
        h.q6(get(light, "decay"))
    if is_number(get(light, "angle")):
        h.q6(get(light, "angle"))
    if is_number(get(light, "penumbra")):
        h.q6(get(light, "penumbra"))
    if is_number(get(light, "width")):
        h.q6(get(light, "width"))
    if is_number(get(light, "height")):
        h.q6(get(light, "height"))
    h.u32(1 if get(light, "castShadow") else 0)
    if get(light, "castShadow") and get(light, "shadow"):
        h.u32(1)
        h.q6(get(light, "shadow").bias if is_number(get(light, "shadow").bias) else 0)
        h.q6(get(light, "shadow").normalBias if is_number(get(light, "shadow").normalBias) else 0)
        h.q6(get(light, "shadow").radius if is_number(get(light, "shadow").radius) else 1)
        if get(light, "shadow").mapSize:
            h.q6(get(light, "shadow").mapSize.x)
            h.q6(get(light, "shadow").mapSize.y)
    else:
        h.u32(0)
    if get(get(light, "target"), "isObject3D"):
        get(light, "target").updateWorldMatrix(True, False)
        te = get(light, "target").matrixWorld.elements
        h.u32(1)
        h.q6(te[12])
        h.q6(te[13])
        h.q6(te[14])
    else:
        h.u32(0)
    return h.hex()

def hashCameraRecord(camera, kind):
    if not camera:
        return ""
    # updateWorldMatrix(true, false) updates ancestor transforms even if the camera
    # lives inside a parent rig outside `root`.
    camera.updateWorldMatrix(True, False)
    h = makeHasher(kind)
    h.str("camera")
    h.str(camera.type or "Camera")
    h.q6Array(camera.matrixWorld.elements, 16)
    h.q6Array(camera.projectionMatrix.elements, 16)
    return h.hex()

def hashEnvironmentRecord(sceneObj, kind, frameTexCache, warnUnreadable):
    if not sceneObj:
        return ""
    bg = get(sceneObj, "background")
    fog = get(sceneObj, "fog")
    if not bg and not fog:
        return ""
    h = makeHasher(kind)
    h.str("env")
    if get(bg, "isColor"):
        h.str("bgColor")
        h.q6(bg.r)
        h.q6(bg.g)
        h.q6(bg.b)
    elif get(bg, "isTexture"):
        h.str("bgTex")
        h.str(hashTexture(bg, kind, frameTexCache, Obj(warnUnreadable=warnUnreadable, partName="scene.background",
            slot="background")))
    else:
        h.str("bgNone")
    if is_number(get(sceneObj, "backgroundIntensity")):
        h.q6(get(sceneObj, "backgroundIntensity"))
    if is_number(get(sceneObj, "backgroundBlurriness")):
        h.q6(get(sceneObj, "backgroundBlurriness"))
    if fog:
        h.str("fogExp2" if get(fog, "isFogExp2") else "fogLinear")
        if truthy(get(fog, "color")):
            h.q6(get(fog, "color").r)
            h.q6(get(fog, "color").g)
            h.q6(get(fog, "color").b)
        if is_number(get(fog, "near")):
            h.q6(get(fog, "near"))
        if is_number(get(fog, "far")):
            h.q6(get(fog, "far"))
        if is_number(get(fog, "density")):
            h.q6(get(fog, "density"))
    else:
        h.str("fogNone")
    return h.hex()

def isObjectVisibleInTree(obj):
    p = obj
    while p:
        if p.visible is False:
            return False
        p = p.parent
    return True

def projectWorldBoxToScreen(box, vpMat):
    if not box:
        return None
    minX = math.inf
    maxX = -math.inf
    minY = math.inf
    maxY = -math.inf
    xs = [box.minX, box.maxX]
    ys = [box.minY, box.maxY]
    zs = [box.minZ, box.maxZ]
    for ix in range(2):
        for iy in range(2):
            for iz in range(2):
                _tmpVec4.set(xs[ix], ys[iy], zs[iz], 1).applyMatrix4(vpMat)
                if _tmpVec4.w <= 1e-6:
                    return None
                nx = div(_tmpVec4.x, _tmpVec4.w)
                ny = div(_tmpVec4.y, _tmpVec4.w)
                if nx < minX:
                    minX = nx
                if nx > maxX:
                    maxX = nx
                if ny < minY:
                    minY = ny
                if ny > maxY:
                    maxY = ny
    return Obj(minX=minX, maxX=maxX, minY=minY, maxY=maxY)

def screenItemsOverlap(a, b, eps=1e-4):
    sa = a.screen
    sb = b.screen
    if sa and sb:
        return sa.minX <= sb.maxX + eps and sa.maxX >= sb.minX - eps and sa.minY <= sb.maxY + eps and sa.maxY >= sb.minY - eps
    return boxesOverlap(a.it.box, b.it.box, eps)

def orderTransparentRecords(items, camera):
    """Orders transparent draw records so:
     - `renderOrder` always defines draw order;
     - with a camera, back-to-front view-space depth orders non-coplanar objects
       independent of build order; within equal-depth ties, items whose projected
       picture bounds overlap keep tree traversal order, while disjoint items at
       the same depth sort canonically independent of build order;
     - without a camera, overlapping world-AABB clusters keep traversal order
       (catching coplanar sibling swaps) while disjoint clusters sort canonically.
    """
    if len(items) <= 1:
        return [it.hash for it in items]

    byOrder = Map()
    for i in range(len(items)):
        ro = items[i].renderOrder
        bucket = byOrder.get(ro)
        if not truthy(bucket):
            bucket = []
            byOrder.set(ro, bucket)
        push(bucket, items[i])
    orders = sort(list(byOrder.keys()), lambda a, b: a - b)
    out = []

    if camera:
        camera.updateWorldMatrix(True, False)
        _tmpMat.copy(camera.matrixWorld).invert()
        hasProj = bool(get(camera.projectionMatrix, "elements"))
        if hasProj:
            _tmpVP.multiplyMatrices(camera.projectionMatrix, _tmpMat)
        for oi in range(len(orders)):
            bucket = byOrder.get(orders[oi])
            def fn(it):
                b = it.box
                if b:
                    _tmpVec.set(b.cx, b.cy, b.cz).applyMatrix4(_tmpMat)
                else:
                    _tmpVec.setFromMatrixPosition(it.obj.matrixWorld).applyMatrix4(_tmpMat)
                return Obj(it=it, depthKey=iround(_tmpVec.z * DEPTH_QUANT), screen=None)
            withDepth = [fn(v) for v in bucket]
            # Painter order: more negative view-space z is farther away -> drawn first.
            withDepth.sort(key=lambda a: a.depthKey)

            start = 0
            while start < len(withDepth):
                end = start + 1
                dk = withDepth[start].depthKey
                while end < len(withDepth) and withDepth[end].depthKey == dk:
                    end += 1
                len_ = end - start
                if len_ == 1:
                    out.append(withDepth[start].it.hash)
                else:
                    if hasProj:
                        for k in irange(start, end):
                            withDepth[k].screen = projectWorldBoxToScreen(withDepth[k].it.box, _tmpVP)
                    visited = Uint8Array(len_)
                    clusters = []
                    for i in irange(len_):
                        if at(visited, i):
                            continue
                        comp = []
                        queue = [i]
                        visited[i] = 1
                        while len(queue) > 0:
                            cur = pop(queue)
                            comp.append(withDepth[start + cur].it)
                            for j in irange(len_):
                                if not at(visited, j) and screenItemsOverlap(withDepth[start + cur],
                                        withDepth[start + j]):
                                    visited[j] = 1
                                    queue.append(j)
                        comp.sort(key=lambda a: a.traversalIndex)
                        hashes = [c.hash for c in comp]
                        clusters.append(Obj(key=join(hashes, "|"), hashes=hashes))
                    sort(clusters, lambda a, b: -1 if a.key < b.key else 1 if a.key > b.key else 0)
                    for i in range(len(clusters)):
                        j = 0
                        while j < length(clusters[i].hashes):
                            out.append(clusters[i].hashes[j])
                            j += 1
                start = end
        return out

    for oi in range(len(orders)):
        bucket = byOrder.get(orders[oi])
        n = len(bucket)
        visited = Uint8Array(n)
        clusters = []
        for i in range(n):
            if at(visited, i):
                continue
            comp = []
            queue = [i]
            visited[i] = 1
            while len(queue) > 0:
                cur = pop(queue)
                comp.append(bucket[cur])
                for j in range(n):
                    if not at(visited, j) and boxesOverlap(bucket[cur].box, bucket[j].box):
                        visited[j] = 1
                        queue.append(j)
            comp.sort(key=lambda a: a.traversalIndex)
            hashes = [c.hash for c in comp]
            clusters.append(Obj(key=join(hashes, "|"), hashes=hashes))
        sort(clusters, lambda a, b: -1 if a.key < b.key else 1 if a.key > b.key else 0)
        for i in range(len(clusters)):
            j = 0
            while j < length(clusters[i].hashes):
                out.append(clusters[i].hashes[j])
                j += 1
    return out

def collectVisibleHashes(rootObj, kind, attrCache, frameTexCache, drawRecordCache, partOfObj, warnUnreadable, opaqueOut,
        transparentOut, lightsOut, counter):
    if not rootObj or rootObj.visible is False:
        return
    stack = [rootObj]
    while len(stack) > 0:
        o = pop(stack)
        if not o or o.visible is False:
            continue
        if get(o, "isMesh") or get(o, "isPoints") or get(o, "isLine"):
            rec = drawRecordCache.get(o)
            if rec is undefined:
                partName = partOfObj(o)
                rec = hashDrawableRecord(o, kind, attrCache, frameTexCache, partName, warnUnreadable)
                drawRecordCache.set(o, rec)
            if rec is not None:
                if rec.transparent:
                    transparentOut.append(Obj(obj=o, hash=rec.hash, renderOrder=rec.renderOrder, box=rec.box,
                        traversalIndex=bump(counter, "idx", 1)))
                else:
                    opaqueOut.append(rec.hash)
        elif get(o, "isLight") and truthy(lightsOut):
            lightsOut.append(hashLightRecord(o, kind))
        children = o.children
        i = length(children) - 1
        while i >= 0:
            stack.append(children[i])
            i -= 1

def hasVisualContent(obj):
    if not obj:
        return False
    stack = [obj]
    while len(stack) > 0:
        o = pop(stack)
        if not o:
            continue
        if get(o, "isMesh") or get(o, "isPoints") or get(o, "isLine") or get(o, "isLight"):
            return True
        ch = o.children
        for i in range(len(ch)):
            stack.append(ch[i])
    return False

def resolveParts(partsOption, partsRoot):
    if not nil(partsOption):
        if not is_object(partsOption) or isinstance(partsOption, list):
            raise JsTypeError("fingerprintScene: parts must be an object mapping name to Object3D")
        return [[name, [partsOption[name]]] for name in sort(js_keys(partsOption))]

    byName = Map()
    children = get(partsRoot, "children") if partsRoot and isinstance(get(partsRoot, "children"), list) else []
    usedExplicitNames = Set()
    for i in range(len(children)):
        name = children[i].name.strip() if isinstance(get(at(children, i), "name"), str) else ""
        if name:
            usedExplicitNames.add(name)

    for i in range(len(children)):
        child = at(children, i)
        if not child:
            continue
        name = get(child, "name").strip() if isinstance(get(child, "name"), str) else ""
        if not name:
            # Skip empty unnamed helper objects (such as DirectionalLight.target) that hold no visual content.
            if not hasVisualContent(child):
                continue
            # Stable positional name by place in the tree so unnamed children are never dropped.
            candidate = f"child_{i}"
            suffix = 1
            while usedExplicitNames.has(candidate) or byName.has(candidate):
                candidate = f"child_{i}_{((suffix := suffix + 1) - 1)}"
            name = candidate
        list_ = byName.get(name)
        if not truthy(list_):
            list_ = []
            byName.set(name, list_)
        push(list_, child)

    if byName.size == 0 and partsRoot and (get(partsRoot, "isMesh") or get(partsRoot, "isPoints") or get(partsRoot,
            "isLine")):
        rootName = get(partsRoot, "name").strip() if isinstance(get(partsRoot, "name"), str) and get(partsRoot,
            "name").strip() else "root"
        byName.set(rootName, [partsRoot])

    return sort(list(byName.entries()), lambda a, b: -1 if a[0] < b[0] else 1 if a[0] > b[0] else 0)

def resolveFrameList(start, end, step, frames):
    if not nil(frames):
        if not isinstance(frames, list):
            raise JsTypeError("fingerprintScene: frames must be an array of frame numbers")
        for i in range(len(frames)):
            if not is_number(frames[i]) or not is_finite(frames[i]):
                raise RangeError(f"fingerprintScene: invalid frame at index {i} ({text(frames[i])})")
        return slice_of(frames)
    if not is_integer(step) or step <= 0:
        raise RangeError(f"fingerprintScene: step must be a positive integer (got {text(step)})")
    if not is_number(start) or not is_finite(start) or not is_number(end) or not is_finite(end):
        raise JsTypeError("fingerprintScene: start and end must be finite numbers")
    out = []
    f = start
    while f < end:
        out.append(f)
        f += step
    return out

def fingerprintScene(stage, opts=undefined):
    """Fingerprints a scene across sampled frames, returning whole-scene, per-part,
    and per-frame digests plus `warnings` wrapped in `withChecked()`.

    `stage` is either a director (`{ evaluate, scene, camera, totalFrames, worlds }`)
    or a `(frame) => void` evaluator passed together with `root` and `end` (or `frames`).
    """
    root, start, end, step, frames, parts, camera = fields(opts, root=None, start=0, end=undefined, step=15,
        frames=None, parts=None, camera=None)
    isDirector = is_object(stage) and stage is not None and callable(get(stage, "evaluate"))
    if not isDirector and not callable(stage):
        raise JsTypeError("fingerprintScene: stage must be a director or a (frame) => void function")

    evalFn = (lambda f=undefined, *_: stage.evaluate(f)) if isDirector else stage
    sceneRoot = root or get(stage, "scene") if isDirector else root
    if not sceneRoot or not callable(get(sceneRoot, "updateMatrixWorld")):
        raise JsTypeError("fingerprintScene: root Object3D is required")
    assertClothesDraped([stage, sceneRoot] if isDirector else sceneRoot, "fingerprintScene")

    effectiveCamera = camera or (get(stage, "camera") or None if isDirector else None)
    effectiveEnd = end if end is not undefined else get(stage, "totalFrames") if isDirector else undefined
    if nil(frames) and effectiveEnd is undefined:
        raise JsTypeError("fingerprintScene: end or frames is required when stage is a function")

    defaultPartsRoot = root if root else get(stage, "worlds")[0].root if isDirector and isinstance(get(stage, "worlds"),
        list) and length(get(stage, "worlds")) == 1 and get(at(get(stage, "worlds"), 0), "root") else sceneRoot

    partEntries = resolveParts(parts, defaultPartsRoot)
    evalFrames = resolveFrameList(start, effectiveEnd, step, frames)
    kind = "sha256" if _crypto else "fnv1a64"

    warnings = []
    warnedKeys = Set()
    def warnUnreadable(tex, partName, slot, *_):
        key = f"{text(partName)}\u0000{text(slot)}\u0000{text(tex.uuid)}"
        if warnedKeys.has(key):
            return
        warnedKeys.add(key)
        warnings.append(Obj(code="UNREADABLE_TEXTURE", part=partName, slot=slot,
            message=f"Texture pixels on \"{text(partName)}\" ({text(slot)}) cannot be read in this runtime and are excluded from the pixel hash"))

    if len(evalFrames) == 0:
        return withChecked(Obj(kind=kind, total=None, parts=Obj(), frames=[], warnings=warnings), Obj(frames=0,
            meshes=0, parts=len(partEntries)), Obj(name="fingerprintScene"))

    # Map each part root node to its assigned part name for readable warning attribution.
    nodeToPartName = Map()
    for i in range(len(partEntries)):
        pName, nodes = take(partEntries[i], 2)
        for k in range(len(nodes)):
            if at(nodes, k):
                nodeToPartName.set(nodes[k], pName)
    def partOfObj(obj, *_):
        p = obj
        while p:
            hit = nodeToPartName.get(p)
            if hit:
                return hit
            p = p.parent
        return (undefined if nil(get(sceneRoot, "name")) else get(sceneRoot, "name").strip()) or "scene"

    attrCache = Map()
    frameRecords = []
    totalMeshesChecked = 0

    envSceneObj = get(stage, "scene") if isDirector and get(stage, "scene") else sceneRoot
    extraRigGroup = get(stage, "rig").group if isDirector and get(get(stage, "rig"),
        "group") and sceneRoot != get(stage, "scene") else None

    for idx in range(len(evalFrames)):
        f = evalFrames[idx]
        evalFn(f)
        assertClothesDraped(sceneRoot, "fingerprintScene")
        sceneRoot.updateMatrixWorld(True)
        if extraRigGroup:
            extraRigGroup.updateMatrixWorld(True)

        # Per-frame texture cache avoids re-hashing shared textures within a frame while
        # always catching mid-call in-place DataTexture pixel mutations without needsUpdate.
        frameTexCache = Map()
        drawRecordCache = Map()
        frameOpaque = []
        frameTransparent = []
        frameLights = []
        counter = Obj(idx=0)

        collectVisibleHashes(sceneRoot, kind, attrCache, frameTexCache, drawRecordCache, partOfObj, warnUnreadable,
            frameOpaque, frameTransparent, frameLights, counter)
        if extraRigGroup:
            collectVisibleHashes(extraRigGroup, kind, attrCache, frameTexCache, drawRecordCache, partOfObj,
                warnUnreadable, frameOpaque, frameTransparent, frameLights, counter)

        drawnCount = len(frameOpaque) + len(frameTransparent)
        totalMeshesChecked += drawnCount
        sort(frameOpaque)
        orderedTransparent = orderTransparentRecords(frameTransparent, effectiveCamera)
        sort(frameLights)

        frameHasher = makeHasher(kind)
        frameHasher.f64(f)
        frameHasher.str(hashEnvironmentRecord(envSceneObj, kind, frameTexCache, warnUnreadable))
        frameHasher.u32(u32(len(frameOpaque)))
        for i in range(len(frameOpaque)):
            frameHasher.str(frameOpaque[i])
        frameHasher.u32(u32(len(orderedTransparent)))
        for i in range(len(orderedTransparent)):
            frameHasher.str(orderedTransparent[i])
        frameHasher.u32(u32(len(frameLights)))
        for i in range(len(frameLights)):
            frameHasher.str(frameLights[i])
        frameHasher.str(hashCameraRecord(effectiveCamera, kind))
        frameTotal = frameHasher.hex()

        partHashes = Map()
        for p in range(len(partEntries)):
            partName, nodes = take(partEntries[p], 2)
            pOpaque = []
            pTransparent = []
            pLights = []
            pCounter = Obj(idx=0)
            for k in range(len(nodes)):
                node = at(nodes, k)
                if not node or not isObjectVisibleInTree(node):
                    continue
                node.updateWorldMatrix(True, True)
                collectVisibleHashes(node, kind, attrCache, frameTexCache, drawRecordCache, partOfObj, warnUnreadable,
                    pOpaque, pTransparent, pLights, pCounter)
            sort(pOpaque)
            pOrderedTransparent = orderTransparentRecords(pTransparent, effectiveCamera)
            sort(pLights)
            ph = makeHasher(kind)
            ph.f64(f)
            ph.u32(u32(len(pOpaque)))
            for i in range(len(pOpaque)):
                ph.str(pOpaque[i])
            ph.u32(u32(len(pOrderedTransparent)))
            for i in range(len(pOrderedTransparent)):
                ph.str(pOrderedTransparent[i])
            ph.u32(u32(len(pLights)))
            for i in range(len(pLights)):
                ph.str(pLights[i])
            partHashes.set(partName, ph.hex())

        frameRecords.append(Obj(frame=f, order=idx, total=frameTotal, partHashes=partHashes))

    # Canonicalize in ascending frame order so forward, reverse, and shuffled
    # evaluations of a frame-pure scene yield identical digests.
    sort(frameRecords, lambda a, b: a.frame - b.frame if a.frame != b.frame else a.order - b.order)

    totalHasher = makeHasher(kind)
    totalHasher.u32(u32(len(frameRecords)))
    outFrames = []
    for i in range(len(frameRecords)):
        rec = frameRecords[i]
        totalHasher.f64(rec.frame)
        totalHasher.str(rec.total)
        outFrames.append(Obj(frame=rec.frame, total=rec.total))

    outParts = Obj()
    for p in range(len(partEntries)):
        partName = at(partEntries[p], 0)
        ph = makeHasher(kind)
        ph.u32(u32(len(frameRecords)))
        for i in range(len(frameRecords)):
            rec = frameRecords[i]
            ph.f64(rec.frame)
            ph.str(rec.partHashes.get(partName))
        outParts[partName] = ph.hex()

    return withChecked(Obj(kind=kind, total=totalHasher.hex(), parts=outParts, frames=outFrames, warnings=warnings),
        Obj(frames=len(frameRecords), meshes=totalMeshesChecked, parts=len(partEntries)), Obj(name="fingerprintScene"))

def diffFingerprints(a, b):
    """Compares two fingerprints from `fingerprintScene()`.
    Throws when digest `kind` or sampled `frames` lists do not match.
    """
    if not a or not is_object(a) or not isinstance(get(a, "frames"), list) or not truthy(get(a,
            "parts")) or not isinstance(get(a, "kind"), str):
        raise JsTypeError("diffFingerprints: first argument must be a fingerprint from fingerprintScene()")
    if not b or not is_object(b) or not isinstance(get(b, "frames"), list) or not truthy(get(b,
            "parts")) or not isinstance(get(b, "kind"), str):
        raise JsTypeError("diffFingerprints: second argument must be a fingerprint from fingerprintScene()")
    if not js_same(get(a, "kind"), get(b, "kind")):
        raise Error(f"diffFingerprints: mismatched digest kind (\"{text(get(a, "kind"))}\" vs \"{text(get(b, "kind"))}\")")
    if length(get(a, "frames")) != length(get(b, "frames")):
        raise Error(f"diffFingerprints: mismatched frames lists ({length(get(a, "frames"))} frames vs {length(get(b, "frames"))} frames)")
    for i in range(length(get(a, "frames"))):
        if get(at(get(a, "frames"), i), "frame") != get(at(get(b, "frames"), i), "frame"):
            raise Error(f"diffFingerprints: mismatched frames lists at index {i} (frame {text(get(at(get(a, "frames"), i), "frame"))} vs {text(get(at(get(b, "frames"), i), "frame"))})")

    aKeys = js_keys(get(a, "parts"))
    bKeys = js_keys(get(b, "parts"))
    aSet = Set(aKeys)
    bSet = Set(bKeys)

    added = sort([k for k in bKeys if not aSet.has(k)])
    removed = sort([k for k in aKeys if not bSet.has(k)])
    parts = sort([k for k in aKeys if bSet.has(k) and at(get(a, "parts"), k) != at(get(b, "parts"), k)])

    frames = []
    for i in range(length(get(a, "frames"))):
        if get(a, "frames")[i].total != get(b, "frames")[i].total:
            frames.append(get(a, "frames")[i].frame)

    same = get(a, "total") == get(b,
        "total") and len(parts) == 0 and len(added) == 0 and len(removed) == 0 and len(frames) == 0

    return Obj(same=same, parts=parts, added=added, removed=removed, frames=frames)



# SPDX-License-Identifier: MIT
def makeHasher(kind):
    """Write the same little-endian records to the standard library SHA-256 implementation."""
    import hashlib
    from struct import pack
    if kind != 'sha256':
        raise ValueError("Unsupported scene digest")
    digest = hashlib.sha256()

    def word(n, *_):
        digest.update(pack('<I', int(n) & 0xffffffff))

    def real(v, *_):
        digest.update(pack('<d', 0.0 if v == 0 else v))

    def quantized(v, *_):
        if math.isfinite(v):
            real(round6(v))
        else:
            word(0xdead0001 if math.isnan(v) else 0xdead0002 if v > 0 else 0xdead0003)

    def blob(value, *_):
        raw = memoryview(value).cast('B')
        word(raw.nbytes)
        digest.update(raw)

    def string(value, *_):
        blob(text(value).encode('utf-8'))

    def numbers(values, count=undefined, *_):
        n = len(values) if count is undefined else count
        word(n)
        for i in range(0, n, 1024):
            batch = values[i:min(n, i+1024)]
            digest.update(pack('<%dd' % len(batch), *(round6(v) if math.isfinite(v) else math.nan for v in batch)))

    return Obj(u32=word, f64=real, q6=quantized, str=string, bytes=blob,
               q6Array=numbers, hex=lambda *_: digest.hexdigest())
