# SPDX-License-Identifier: MIT
# Translated from src/studio/document.js. Do not edit.
"""NEngine Studio Live-Editable Document Layer (`src/studio/document.js`)

Frame-pure `<scene>.studio.json` override layer shared identically by the
Studio viewport, headless capture, and scene validation gates:
  - `STUDIO_DOCUMENT_VERSION = 1`
  - `createEmptyDocument(scenePath)` / `isEmptyDocument(doc)`
  - `validateStudioDocument(doc)`
  - `loadStudioDocument(filePath)` / `saveStudioDocument(filePath, doc)`
    (atomic disk writes; browser-safe via lazy `IS_NODE` dynamic `node:*` imports)
  - `applyDocument(built, doc)` returning `{ applied, summary, restore() }`

Invariants:
  1. Null or empty documents leave `director` completely untouched -> 100%
     bit-identical scene digests.
  2. Every object, lighting, material, camera/shot, and pose offset override
     is evaluated as a pure function of `frame` (restoring base state before
     applying), so Forward, Reverse, and Shuffled seek orders agree bit for bit.
  3. `restore()` reverts every scene mutation and restores original digests.
"""
import math
from ..js import (JsTypeError, Map, Obj, RangeError, Regex, Set, at, default, div, entries, freeze_data, get, has,
    has_own, is_finite, is_number, is_object, join, keys, length, merge, pairs, remove_key, same, slice_of, some, text,
    truthy, undefined)
from ..core.math import clamp, DEG
from ..core.camera import applyCamSpec
from ..core.lighting_rig import MOODS
from ..core.lighting_palettes import EXTENDED_MOODS
from ..core.room_lighting import ROOM_LIGHTING_PRESETS
from ..characters.figures import clonePose

STUDIO_DOCUMENT_VERSION = 1

HEX_COLOR_RE = Regex("^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$")

def isPlainObject(v):
    return bool(truthy(v)) and is_object(v) and not isinstance(v, list)

def isFiniteNum(v):
    return is_number(v) and is_finite(v)

def isVec3(v):
    return isinstance(v, list) and len(v) == 3 and isFiniteNum(v[0]) and isFiniteNum(v[1]) and isFiniteNum(v[2])

def isColorValue(v):
    if isinstance(v, str):
        return HEX_COLOR_RE.test(v.strip())
    if isVec3(v):
        return v[0] >= 0 and v[1] >= 0 and v[2] >= 0
    return False

def resolveMoodPreset(name):
    if not isinstance(name, str):
        return None
    if has_own(MOODS, name):
        return MOODS[name]
    if has_own(EXTENDED_MOODS, name):
        return EXTENDED_MOODS[name]
    if has_own(ROOM_LIGHTING_PRESETS, name):
        return ROOM_LIGHTING_PRESETS[name]
    return None

def quintic(u, *_):
    if u <= 0:
        return 0
    if u >= 1:
        return 1
    return u * u * u * (u * (u * 6 - 15) + 10)

def evalLayerWeight(frame, layer):
    start = default(layer.startFrame, -math.inf)
    end = default(layer.endFrame, math.inf)
    if frame < start or frame > end:
        return 0
    easeIn = max(0, default(layer.easeIn, 0))
    easeOut = max(0, default(layer.easeOut, 0))
    span = max(0, end - start) if is_finite(start) and is_finite(end) else math.inf
    if is_finite(span) and easeIn + easeOut > span and easeIn + easeOut > 0:
        s = div(span, easeIn + easeOut)
        easeIn *= s
        easeOut *= s
    wIn = quintic((frame - start) / easeIn) if easeIn > 0 and is_finite(start) else 1
    wOut = quintic((end - frame) / easeOut) if easeOut > 0 and is_finite(end) else 1
    return wIn if wIn < wOut else wOut

def createEmptyDocument(scenePath=""):
    """Creates an empty v1 studio override document for `scenePath`."""
    return Obj(version=STUDIO_DOCUMENT_VERSION, scene=scenePath if isinstance(scenePath, str) else "", objects=Obj(),
        light=Obj(), materials=Obj(), camera=None, shots=[], poseOffsets=Obj(), audio=Obj(cues=[]), export=Obj())

def isEmptyDocument(doc):
    """Returns true when `doc` is null/undefined or contains zero active overrides."""
    if not doc or not is_object(doc):
        return True
    hasObjects = isPlainObject(doc.objects) and len(keys(doc.objects)) > 0
    hasLight = isPlainObject(doc.light) and any(at(doc.light, k) is not undefined and at(doc.light,
        k) is not None for k in keys(doc.light))
    hasMaterials = isPlainObject(doc.materials) and len(keys(doc.materials)) > 0
    hasCamera = isPlainObject(doc.camera) and any(at(doc.camera, k) is not undefined and at(doc.camera,
        k) is not None for k in keys(doc.camera))
    hasShots = isinstance(doc.shots, list) and length(doc.shots) > 0
    def fn(k):
        entry = doc.poseOffsets[k]
        return len(entry) > 0 if isinstance(entry, list) else isPlainObject(entry) and len(keys(entry)) > 0
    hasPoseOffsets = isPlainObject(doc.poseOffsets) and some(keys(doc.poseOffsets), fn)
    return not (hasObjects or hasLight or hasMaterials or hasCamera or hasShots or hasPoseOffsets)

def validateStudioDocument(doc):
    """Validates a v1 studio document and returns `{ ok, errors, warnings, normalized }`."""
    errors = []
    warnings = []

    if not isPlainObject(doc):
        return Obj(ok=False, errors=["document must be a plain object"], warnings=warnings, normalized=None)

    if get(doc, "version") != STUDIO_DOCUMENT_VERSION:
        errors.append(f"version must be {STUDIO_DOCUMENT_VERSION} (got {text(get(doc, "version"))})")

    if get(doc, "scene") is not undefined and not isinstance(get(doc, "scene"), str):
        errors.append("scene must be a string when provided")

    # Validate objects
    if get(doc, "objects") is not undefined and not isPlainObject(get(doc, "objects")):
        errors.append("objects must be a plain object")
    elif isPlainObject(get(doc, "objects")):
        for name, entry in entries(get(doc, "objects")):
            if not isPlainObject(entry):
                errors.append(f"objects[\"{text(name)}\"] must be a plain object")
                continue
            if get(entry, "pos") is not undefined and not isVec3(get(entry, "pos")):
                errors.append(f"objects[\"{text(name)}\"].pos must be a finite [dx, dy, dz] triple")
            if get(entry, "yaw") is not undefined and not isFiniteNum(get(entry, "yaw")):
                errors.append(f"objects[\"{text(name)}\"].yaw must be a finite number")
            if get(entry, "scale") is not undefined:
                validScalar = isFiniteNum(get(entry, "scale")) and get(entry, "scale") > 0
                validVec = isVec3(get(entry, "scale")) and get(entry, "scale")[0] > 0 and get(entry,
                    "scale")[1] > 0 and get(entry, "scale")[2] > 0
                if not validScalar and not validVec:
                    errors.append(f"objects[\"{text(name)}\"].scale must be a positive number or positive [sx, sy, sz] triple")
            if get(entry, "visible") is not undefined and not isinstance(get(entry, "visible"), bool):
                errors.append(f"objects[\"{text(name)}\"].visible must be a boolean")

    # Validate light
    if get(doc, "light") is not undefined and get(doc, "light") is not None and not isPlainObject(get(doc, "light")):
        errors.append("light must be a plain object or null")
    elif isPlainObject(get(doc, "light")):
        l = get(doc, "light")
        if get(l, "mood") is not undefined and get(l, "mood") is not None:
            if not isinstance(get(l, "mood"), str) or not resolveMoodPreset(get(l, "mood")):
                errors.append(f"light.mood \"{text(get(l, "mood"))}\" is not a known MOODS, EXTENDED_MOODS, or ROOM_LIGHTING_PRESETS key")
        if get(l, "sunElevation") is not undefined and (not isFiniteNum(get(l, "sunElevation")) or get(l,
                "sunElevation") < -90 or get(l, "sunElevation") > 90):
            errors.append("light.sunElevation must be finite within [-90, 90]")
        if get(l, "sunAzimuth") is not undefined and (not isFiniteNum(get(l, "sunAzimuth")) or get(l,
                "sunAzimuth") < -360 or get(l, "sunAzimuth") > 360):
            errors.append("light.sunAzimuth must be finite within [-360, 360]")
        if get(l, "keyIntensity") is not undefined and (not isFiniteNum(get(l, "keyIntensity")) or get(l,
                "keyIntensity") < 0):
            errors.append("light.keyIntensity must be a finite number >= 0")
        if get(l, "hemiIntensity") is not undefined and (not isFiniteNum(get(l, "hemiIntensity")) or get(l,
                "hemiIntensity") < 0):
            errors.append("light.hemiIntensity must be a finite number >= 0")
        if get(l, "exposure") is not undefined and (not isFiniteNum(get(l, "exposure")) or get(l, "exposure") < 0):
            errors.append("light.exposure must be a finite number >= 0")

    # Validate materials
    if get(doc, "materials") is not undefined and not isPlainObject(get(doc, "materials")):
        errors.append("materials must be a plain object")
    elif isPlainObject(get(doc, "materials")):
        for name, mat in entries(get(doc, "materials")):
            if not isPlainObject(mat):
                errors.append(f"materials[\"{text(name)}\"] must be a plain object")
                continue
            if mat.color is not undefined and not isColorValue(mat.color):
                errors.append(f"materials[\"{text(name)}\"].color must be a #RRGGBB hex string or non-negative [r, g, b] triple")
            if mat.roughness is not undefined and (not isFiniteNum(mat.roughness) or mat.roughness < 0
                    or mat.roughness > 1):
                errors.append(f"materials[\"{text(name)}\"].roughness must be finite within [0, 1]")
            if mat.metalness is not undefined and (not isFiniteNum(mat.metalness) or mat.metalness < 0
                    or mat.metalness > 1):
                errors.append(f"materials[\"{text(name)}\"].metalness must be finite within [0, 1]")

    # Validate camera and shots
    def validateCameraSpec(cam, label):
        if not isPlainObject(cam):
            errors.append(f"{text(label)} must be a plain object")
            return
        if cam.azimuth is not undefined and not isFiniteNum(cam.azimuth):
            errors.append(f"{text(label)}.azimuth must be finite")
        if cam.elevation is not undefined and (not isFiniteNum(cam.elevation) or cam.elevation < -89
                or cam.elevation > 89):
            errors.append(f"{text(label)}.elevation must be finite within [-89, 89]")
        if cam.halfHeight is not undefined and (not isFiniteNum(cam.halfHeight) or not cam.halfHeight > 0):
            errors.append(f"{text(label)}.halfHeight must be positive")
        if cam.target is not undefined and not isVec3(cam.target):
            errors.append(f"{text(label)}.target must be a finite [x, y, z] triple")
        if cam.distance is not undefined and (not isFiniteNum(cam.distance) or not cam.distance > 0):
            errors.append(f"{text(label)}.distance must be positive")
        if cam.shiftX is not undefined and not isFiniteNum(cam.shiftX):
            errors.append(f"{text(label)}.shiftX must be finite")
        if cam.fov is not undefined and (not isFiniteNum(cam.fov) or cam.fov <= 0 or cam.fov >= 180):
            errors.append(f"{text(label)}.fov must be finite within (0, 180)")

    if get(doc, "camera") is not undefined and get(doc, "camera") is not None:
        validateCameraSpec(get(doc, "camera"), "camera")

    if get(doc, "shots") is not undefined:
        if not isinstance(get(doc, "shots"), list):
            errors.append("shots must be an array")
        else:
            for i, shot in pairs(get(doc, "shots")):
                validateCameraSpec(shot, f"shots[{text(i)}]")
                if isPlainObject(shot):
                    if shot.startFrame is not undefined and not isFiniteNum(shot.startFrame):
                        errors.append(f"shots[{text(i)}].startFrame must be finite")
                    if shot.endFrame is not undefined and not isFiniteNum(shot.endFrame):
                        errors.append(f"shots[{text(i)}].endFrame must be finite")
                    if isFiniteNum(shot.startFrame) and isFiniteNum(shot.endFrame) and shot.endFrame <= shot.startFrame:
                        errors.append(f"shots[{text(i)}].endFrame must be > startFrame")

    # Validate poseOffsets
    if get(doc, "poseOffsets") is not undefined and not isPlainObject(get(doc, "poseOffsets")):
        errors.append("poseOffsets must be a plain object")
    elif isPlainObject(get(doc, "poseOffsets")):
        angleFields = ["pelvisYaw", "torsoPitch", "torsoYaw", "torsoRoll", "headYaw", "headPitch", "headRoll"]
        for figName, entry in entries(get(doc, "poseOffsets")):
            layers = entry if isinstance(entry, list) else [entry]
            for idx, layer in pairs(layers):
                tag = f"poseOffsets[\"{text(figName)}\"]{f"[{text(idx)}]" if isinstance(entry, list) else ""}"
                if not isPlainObject(layer):
                    errors.append(f"{tag} must be a plain object")
                    continue
                if layer.startFrame is not undefined and not isFiniteNum(layer.startFrame):
                    errors.append(f"{tag}.startFrame must be finite")
                if layer.endFrame is not undefined and not isFiniteNum(layer.endFrame):
                    errors.append(f"{tag}.endFrame must be finite")
                if isFiniteNum(layer.startFrame) and isFiniteNum(layer.endFrame) and layer.endFrame < layer.startFrame:
                    errors.append(f"{tag}.endFrame must be >= startFrame")
                if layer.easeIn is not undefined and (not isFiniteNum(layer.easeIn) or layer.easeIn < 0):
                    errors.append(f"{tag}.easeIn must be >= 0")
                if layer.easeOut is not undefined and (not isFiniteNum(layer.easeOut) or layer.easeOut < 0):
                    errors.append(f"{tag}.easeOut must be >= 0")
                for f in angleFields:
                    if at(layer, f) is not undefined and not isFiniteNum(layer[f]):
                        errors.append(f"{tag}.{text(f)} must be finite")

    if len(errors) > 0:
        return Obj(ok=False, errors=errors, warnings=warnings, normalized=None)

    normalized = Obj(version=STUDIO_DOCUMENT_VERSION, scene=default(get(doc, "scene"), ""), objects=get(doc,
        "objects") if isPlainObject(get(doc, "objects")) else Obj(), light=get(doc, "light") if isPlainObject(get(doc,
        "light")) else Obj(), materials=get(doc, "materials") if isPlainObject(get(doc, "materials")) else Obj(),
        camera=get(doc, "camera") if isPlainObject(get(doc, "camera")) else None, shots=get(doc,
        "shots") if isinstance(get(doc, "shots"), list) else [], poseOffsets=get(doc,
        "poseOffsets") if isPlainObject(get(doc, "poseOffsets")) else Obj(), audio=get(doc,
        "audio") if isPlainObject(get(doc, "audio")) else Obj(cues=[]), export=get(doc,
        "export") if isPlainObject(get(doc, "export")) else Obj())

    return Obj(ok=True, errors=errors, warnings=warnings, normalized=normalized)

# ── Scene Lookup & Frame-Pure Override Helpers ───────────────────────────────
def collectFigures(built, scene):
    byName = Map()
    def addFig(fig, fallbackKey=undefined):
        if fallbackKey is undefined:
            fallbackKey = None
        if not fig or not is_object(fig) or not truthy(fig.root):
            return
        if truthy(fig.name):
            byName.set(fig.name, fig)
        if get(fig.root, "name"):
            byName.set(fig.root.name, fig)
        if fallbackKey and not byName.has(fallbackKey):
            byName.set(fallbackKey, fig)
    if get(built, "figures"):
        if isinstance(get(built, "figures"), list):
            for f in get(built, "figures"):
                addFig(f)
        elif is_object(get(built, "figures")):
            for k, f in entries(get(built, "figures")):
                addFig(f, k)
    if isinstance(get(built, "players"), list):
        for p in get(built, "players"):
            addFig(get(p, "figure") or p)
    if scene:
        def fn(obj, *_):
            if get(obj.userData, "figure"):
                addFig(obj.userData.figure, obj.name)
        scene.traverse(fn)
    return byName

def findObjectByName(scene, worlds, name):
    if scene:
        direct = scene.getObjectByName(name)
        if direct:
            return direct
    if isinstance(worlds, list):
        for w in worlds:
            if get(w, "root"):
                hit = w.root.getObjectByName(name)
                if hit:
                    return hit
    return None

def collectMatchingMaterials(scene, name):
    found = []
    seen = Set()
    def pushMat(m):
        if m and is_object(m) and not seen.has(m):
            seen.add(m)
            found.append(m)
    def visit(obj, inheritedMatch=undefined, *_):
        matched = inheritedMatch or same(obj.name, name)
        if get(obj, "isMesh") and truthy(obj.material):
            mats = obj.material if isinstance(obj.material, list) else [obj.material]
            for m in mats:
                if matched or get(m, "name") == name:
                    pushMat(m)
        for child in obj.children:
            visit(child, matched)
    if scene:
        visit(scene, False)
    return found

def applyLightOverrides(baseState, lightDoc):
    if not baseState or not lightDoc:
        return baseState
    moodPreset = resolveMoodPreset(lightDoc.mood) if lightDoc.mood else None

    hemi = Obj(sky=slice_of(moodPreset.hemi.sky), ground=slice_of(moodPreset.hemi.ground),
        intensity=moodPreset.hemi.intensity) if moodPreset else Obj(sky=slice_of(baseState.hemi.sky),
        ground=slice_of(baseState.hemi.ground), intensity=baseState.hemi.intensity)

    baseDir0 = get(baseState.dirs, 0) or Obj(color=[1, 1, 1], intensity=1, dir=[0, 1, 0])
    baseDir1 = get(baseState.dirs, 1) or Obj(color=[1, 1, 1], intensity=0.3, dir=[0, 1, 0])

    dir0 = Obj(color=slice_of(moodPreset.key.color), intensity=moodPreset.key.intensity,
        dir=slice_of(moodPreset.key.dir)) if moodPreset else Obj(color=slice_of(baseDir0.color),
        intensity=baseDir0.intensity, dir=slice_of(baseDir0.dir))

    dir1 = Obj(color=slice_of(moodPreset.fill.color), intensity=moodPreset.fill.intensity,
        dir=slice_of(moodPreset.fill.dir)) if moodPreset else Obj(color=slice_of(baseDir1.color),
        intensity=baseDir1.intensity, dir=slice_of(baseDir1.dir))

    if lightDoc.sunElevation is not undefined or lightDoc.sunAzimuth is not undefined:
        cur = dir0.dir
        curLen = got if truthy(got := math.hypot(cur[0], cur[1], cur[2])) else 1
        curEl = div(math.asin(clamp(cur[1] / curLen, -1, 1)), DEG)
        curAz = div(math.atan2(cur[0], cur[2]), DEG)
        el = default(lightDoc.sunElevation, curEl) * DEG
        az = default(lightDoc.sunAzimuth, curAz) * DEG
        cEl = math.cos(el)
        dir0.dir = [cEl * math.sin(az), math.sin(el), cEl * math.cos(az)]

    if lightDoc.keyIntensity is not undefined:
        dir0.intensity = lightDoc.keyIntensity
    if lightDoc.hemiIntensity is not undefined:
        hemi.intensity = lightDoc.hemiIntensity

    exposure = lightDoc.exposure if lightDoc.exposure is not undefined else 1.0
    scaleIntensity = exposure != 1.0

    if scaleIntensity:
        hemi.intensity *= exposure
        dir0.intensity *= exposure
        dir1.intensity *= exposure

    points = [merge(p, intensity=p.intensity * exposure) if scaleIntensity else p for p in (baseState.points
        if truthy(baseState.points) else [])]
    spots = [merge(s, intensity=s.intensity * exposure) if scaleIntensity else s for s in (baseState.spots
        if truthy(baseState.spots) else [])]

    return merge(baseState, mood=moodPreset.label if moodPreset else baseState.mood, hemi=hemi, dirs=[dir0, dir1],
        points=points, spots=spots)

def resolveCameraOverrideForFrame(doc, frame):
    override = None
    if isPlainObject(doc.camera):
        override = merge(doc.camera)
    if isinstance(doc.shots, list) and length(doc.shots) > 0:
        for i in range(length(doc.shots)):
            s = doc.shots[i]
            start = default(s.startFrame, -math.inf)
            end = default(s.endFrame, math.inf)
            if frame >= start and frame < end:
                override = merge(override, s) if override else merge(s)
                break
    return override

def applyDocument(built, doc):
    """Applies a `<scene>.studio.json` override document to a built scene or director.

    Non-mutating when `doc` is null/empty (returns `{ applied: false, summary, restore }`
    immediately for 100% bit-identical digests).

    When non-empty, wraps world updates, lighting, `director.evaluate`, and
    `director.signature` cleanly so every frame evaluates purely from rest state +
    authored state + document overrides (Forward === Reverse === Shuffled seek order)
    and `restore()` reverts all changes cleanly.
    """
    emptySummary = freeze_data(Obj(objects=0, light=False, materials=0, camera=False, shots=0, poseOffsets=0))

    if not built or not is_object(built):
        raise JsTypeError("applyDocument: built scene or director object is required")
    director = built.director if built.director and callable(get(built.director, "evaluate")) else built
    if not director or not callable(get(director, "evaluate")):
        raise JsTypeError("applyDocument: expected built scene with director.evaluate()")

    # If a previous document is active on this director, restore it first so Tier-1 edits never compound.
    if callable(get(director, "__studioDocumentRestore")):
        director.__studioDocumentRestore()

    if not doc or isEmptyDocument(doc):
        def restore_2(*_):
            pass
        return Obj(applied=False, summary=emptySummary, restore=restore_2)

    check = validateStudioDocument(doc)
    if not check.ok:
        raise RangeError(f"applyDocument: invalid studio document: {join(check.errors, "; ")}")
    normalized = check.normalized

    scene = get(director, "scene")
    worlds = get(director, "worlds") if isinstance(get(director, "worlds"), list) else []
    origEvaluate = get(director, "evaluate")
    origSignature = get(director, "signature")

    # 1. Snapshot & bind object placement overrides.
    objectEntries = []
    for name, spec in entries(normalized.objects):
        obj = findObjectByName(scene, worlds, name)
        if not obj:
            continue
        objectEntries.append(Obj(name=name, obj=obj, spec=spec, base=Obj(px=obj.position.x, py=obj.position.y,
            pz=obj.position.z, rx=obj.rotation.x, ry=obj.rotation.y, rz=obj.rotation.z, sx=obj.scale.x, sy=obj.scale.y,
            sz=obj.scale.z, visible=obj.visible)))

    # 2. Snapshot & apply material overrides immediately (and keep snapshots for restore).
    materialEntries = []
    seenMats = Set()
    for name, spec in entries(normalized.materials):
        mats = collectMatchingMaterials(scene, name)
        for mat in mats:
            if seenMats.has(mat):
                continue
            seenMats.add(mat)
            base = Obj(color=mat.color.clone() if truthy(mat.color) else None, roughness=mat.roughness,
                metalness=mat.metalness)
            materialEntries.append(Obj(name=name, mat=mat, spec=spec, base=base))
            if get(spec, "color") is not undefined and truthy(mat.color):
                if isinstance(get(spec, "color"), str):
                    mat.color.set(get(spec, "color"))
                else:
                    mat.color.setRGB(get(spec, "color")[0], get(spec, "color")[1], get(spec, "color")[2])
            if get(spec, "roughness") is not undefined and has(mat, "roughness"):
                mat.roughness = get(spec, "roughness")
            if get(spec, "metalness") is not undefined and has(mat, "metalness"):
                mat.metalness = get(spec, "metalness")
            mat.needsUpdate = True

    # 3. Snapshot & bind figure pose offset layers.
    figureMap = collectFigures(built, scene)
    poseEntries = []
    for figName, rawLayers in entries(normalized.poseOffsets):
        figure = figureMap.get(figName)
        if not figure:
            continue
        layers = rawLayers if isinstance(rawLayers, list) else [rawLayers]
        if not length(layers):
            continue
        poseEntries.append(Obj(name=figName, figure=figure, layers=layers, basePose=clonePose(figure.pose)
            if figure.pose else None, baseBones=Obj(hips=[figure.hips.rotation.x, figure.hips.rotation.y,
            figure.hips.rotation.z] if figure.hips else None, lumbar=[figure.lumbar.rotation.x,
            figure.lumbar.rotation.y, figure.lumbar.rotation.z] if figure.lumbar else None,
            thoracic=[figure.thoracic.rotation.x, figure.thoracic.rotation.y, figure.thoracic.rotation.z]
            if figure.thoracic else None, cervical=[figure.cervical.rotation.x, figure.cervical.rotation.y,
            figure.cervical.rotation.z] if figure.cervical else None, head=[figure.head.rotation.x,
            figure.head.rotation.y, figure.head.rotation.z] if figure.head else None)))

    hasLightOverride = any(at(normalized.light, k) is not undefined and at(normalized.light,
        k) is not None for k in keys(normalized.light))
    hasCameraOverride = bool(normalized.camera) or length(normalized.shots) > 0

    # 4. Wrap world.update and world.lighting cleanly.
    def fn(world):
        origUpdate = world.update
        origLighting = world.lighting

        def update(ctx=undefined, *_):
            # Restore base transforms before authored update so static props never accumulate offsets.
            for i in range(len(objectEntries)):
                src = objectEntries[i]
                obj, base = src.obj, src.base
                obj.position.set(base.px, base.py, base.pz)
                obj.rotation.set(base.rx, base.ry, base.rz)
                obj.scale.set(base.sx, base.sy, base.sz)
                obj.visible = base.visible
            for i in range(len(poseEntries)):
                src_2 = poseEntries[i]
                figure, basePose, baseBones = src_2.figure, src_2.basePose, src_2.baseBones
                if basePose and callable(get(figure, "applyPose")):
                    figure.applyPose(basePose)
                else:
                    if get(figure, "hips") and baseBones.hips:
                        get(figure, "hips").rotation.set(*baseBones.hips)
                    if get(figure, "lumbar") and baseBones.lumbar:
                        get(figure, "lumbar").rotation.set(*baseBones.lumbar)
                    if get(figure, "thoracic") and baseBones.thoracic:
                        get(figure, "thoracic").rotation.set(*baseBones.thoracic)
                    if get(figure, "cervical") and baseBones.cervical:
                        get(figure, "cervical").rotation.set(*baseBones.cervical)
                    if get(figure, "head") and baseBones.head:
                        get(figure, "head").rotation.set(*baseBones.head)

            updateRes = origUpdate(ctx) if callable(origUpdate) else undefined
            frame = default(get(ctx, "frame"), 0)

            # Apply eased additive pose offsets purely from `frame`.
            for i in range(len(poseEntries)):
                src_3 = poseEntries[i]
                figure, layers = src_3.figure, src_3.layers
                pelvisYaw = 0
                torsoPitch = 0
                torsoYaw = 0
                torsoRoll = 0
                headYaw = 0
                headPitch = 0
                headRoll = 0
                anyWeight = False

                for j in range(len(layers)):
                    layer = layers[j]
                    w = evalLayerWeight(frame, layer)
                    if w <= 0:
                        continue
                    anyWeight = True
                    if layer.pelvisYaw:
                        pelvisYaw += layer.pelvisYaw * w
                    if layer.torsoPitch:
                        torsoPitch += layer.torsoPitch * w
                    if layer.torsoYaw:
                        torsoYaw += layer.torsoYaw * w
                    if layer.torsoRoll:
                        torsoRoll += layer.torsoRoll * w
                    if layer.headYaw:
                        headYaw += layer.headYaw * w
                    if layer.headPitch:
                        headPitch += layer.headPitch * w
                    if layer.headRoll:
                        headRoll += layer.headRoll * w

                if not anyWeight:
                    continue

                if get(figure, "pose") and callable(get(figure, "applyPose")):
                    nextPose = clonePose(get(figure, "pose"))
                    nextPose.hips.yaw = (nextPose.hips.yaw or 0) + pelvisYaw
                    nextPose.spine.pitch = (nextPose.spine.pitch or 0) + torsoPitch
                    nextPose.spine.yaw = (nextPose.spine.yaw or 0) + torsoYaw
                    nextPose.spine.roll = (nextPose.spine.roll or 0) + torsoRoll
                    if nextPose.spineDistribution:
                        sd = nextPose.spineDistribution
                        sd.lumbar.pitch = (sd.lumbar.pitch or 0) + torsoPitch * 0.42
                        sd.lumbar.yaw = (sd.lumbar.yaw or 0) + torsoYaw * 0.42
                        sd.lumbar.roll = (sd.lumbar.roll or 0) + torsoRoll * 0.42
                        sd.thoracic.pitch = (sd.thoracic.pitch or 0) + torsoPitch * 0.46
                        sd.thoracic.yaw = (sd.thoracic.yaw or 0) + torsoYaw * 0.46
                        sd.thoracic.roll = (sd.thoracic.roll or 0) + torsoRoll * 0.46
                        sd.cervical.pitch = (sd.cervical.pitch or 0) + torsoPitch * 0.12
                        sd.cervical.yaw = (sd.cervical.yaw or 0) + torsoYaw * 0.12
                        sd.cervical.roll = (sd.cervical.roll or 0) + torsoRoll * 0.12
                    nextPose.head.yaw = (nextPose.head.yaw or 0) + headYaw
                    nextPose.head.pitch = (nextPose.head.pitch or 0) + headPitch
                    nextPose.head.roll = (nextPose.head.roll or 0) + headRoll
                    figure.applyPose(nextPose)
                else:
                    if get(figure, "hips"):
                        get(figure, "hips").rotation.y += pelvisYaw
                    if get(figure, "lumbar"):
                        get(figure, "lumbar").rotation.x += torsoPitch * 0.45
                        get(figure, "lumbar").rotation.y += torsoYaw * 0.45
                        get(figure, "lumbar").rotation.z += torsoRoll * 0.45
                    if get(figure, "thoracic"):
                        get(figure, "thoracic").rotation.x += torsoPitch * 0.55
                        get(figure, "thoracic").rotation.y += torsoYaw * 0.55
                        get(figure, "thoracic").rotation.z += torsoRoll * 0.55
                    if get(figure, "head"):
                        get(figure, "head").rotation.y += headYaw
                        get(figure, "head").rotation.x += headPitch
                        get(figure, "head").rotation.z += headRoll

            # Apply relative object placement offsets AFTER pose offsets so figure root overrides stack cleanly.
            for i in range(len(objectEntries)):
                src_4 = objectEntries[i]
                obj, spec = src_4.obj, src_4.spec
                if truthy(spec.pos):
                    obj.position.x += spec.pos[0]
                    obj.position.y += spec.pos[1]
                    obj.position.z += spec.pos[2]
                if spec.yaw is not undefined:
                    obj.rotation.y += spec.yaw
                if spec.scale is not undefined:
                    if isinstance(spec.scale, list):
                        obj.scale.set(obj.scale.x * spec.scale[0], obj.scale.y * spec.scale[1],
                            obj.scale.z * spec.scale[2])
                    else:
                        obj.scale.multiplyScalar(spec.scale)
                if spec.visible is not undefined:
                    obj.visible = spec.visible

            return updateRes
        world.update = update

        if hasLightOverride and callable(origLighting):
            world.lighting = lambda ctx=undefined, *_: applyLightOverrides(origLighting(ctx), normalized.light)

        return Obj(world=world, origUpdate=origUpdate, origLighting=origLighting)
    wrappedWorlds = [fn(v) for v in worlds]

    # 5. Wrap director.evaluate & director.signature so camera/shot overrides apply everywhere identically.
    origCameraFov = get(director, "camera").fov if get(director, "camera") and has(get(director, "camera"),
        "fov") else None

    def wrappedEvaluate(frameRaw, opts=undefined, *_):
        res = origEvaluate(frameRaw, opts)
        if hasCameraOverride and get(res, "camSpec"):
            camOv = resolveCameraOverrideForFrame(normalized, res.frame)
            if camOv:
                merged = merge(res.camSpec, Obj(azimuth=camOv.azimuth) if camOv.azimuth is not undefined else Obj(),
                    Obj(elevation=camOv.elevation) if camOv.elevation is not undefined else Obj(),
                    Obj(halfHeight=camOv.halfHeight) if camOv.halfHeight is not undefined else Obj(),
                    Obj(target=slice_of(camOv.target)) if camOv.target is not undefined else Obj(),
                    Obj(distance=camOv.distance) if camOv.distance is not undefined else Obj(),
                    Obj(shiftX=camOv.shiftX) if camOv.shiftX is not undefined else Obj(),
                    Obj(fov=camOv.fov) if camOv.fov is not undefined else Obj())
                applyCamSpec(get(director, "camera"), merged, get(director, "aspect"))
                if camOv.fov is not undefined and get(get(director, "camera"), "isPerspectiveCamera"):
                    get(director, "camera").fov = camOv.fov
                    get(director, "camera").updateProjectionMatrix()
                res.camSpec = merged
                if camOv.target is not undefined and get(director, "rig") and get(res.world, "lighting"):
                    get(director, "rig").apply(res.world.lighting(res.ctx), Obj(focus=merged.target,
                        tLocal=res.ctx.tLocal))
        return res

    def wrappedSignature(frame=undefined, *_):
        if frame is not undefined:
            wrappedEvaluate(frame)
        return origSignature()

    director.evaluate = wrappedEvaluate
    if callable(origSignature):
        director.signature = wrappedSignature

    restored = False

    def restore(*_):
        nonlocal restored
        if restored:
            return
        restored = True

        for i in range(len(wrappedWorlds)):
            src = wrappedWorlds[i]
            world, origUpdate, origLighting = src.world, src.origUpdate, src.origLighting
            world.update = origUpdate
            world.lighting = origLighting

        director.evaluate = origEvaluate
        if callable(origSignature):
            director.signature = origSignature
        if get(director, "__studioDocumentRestore") is restore:
            remove_key(director, "__studioDocumentRestore")

        for i in range(len(objectEntries)):
            src_2 = objectEntries[i]
            obj, base = src_2.obj, src_2.base
            obj.position.set(base.px, base.py, base.pz)
            obj.rotation.set(base.rx, base.ry, base.rz)
            obj.scale.set(base.sx, base.sy, base.sz)
            obj.visible = base.visible

        for i in range(len(materialEntries)):
            src_3 = materialEntries[i]
            mat, base = src_3.mat, src_3.base
            if truthy(base.color) and truthy(mat.color):
                mat.color.copy(base.color)
            if base.roughness is not undefined and has(mat, "roughness"):
                mat.roughness = base.roughness
            if base.metalness is not undefined and has(mat, "metalness"):
                mat.metalness = base.metalness
            mat.needsUpdate = True

        for i in range(len(poseEntries)):
            src_4 = poseEntries[i]
            figure, basePose, baseBones = src_4.figure, src_4.basePose, src_4.baseBones
            if basePose and callable(get(figure, "applyPose")):
                figure.applyPose(basePose)
            else:
                if get(figure, "hips") and baseBones.hips:
                    get(figure, "hips").rotation.set(*baseBones.hips)
                if get(figure, "lumbar") and baseBones.lumbar:
                    get(figure, "lumbar").rotation.set(*baseBones.lumbar)
                if get(figure, "thoracic") and baseBones.thoracic:
                    get(figure, "thoracic").rotation.set(*baseBones.thoracic)
                if get(figure, "cervical") and baseBones.cervical:
                    get(figure, "cervical").rotation.set(*baseBones.cervical)
                if get(figure, "head") and baseBones.head:
                    get(figure, "head").rotation.set(*baseBones.head)

        if origCameraFov is not None and get(director, "camera") and has(get(director, "camera"), "fov"):
            get(director, "camera").fov = origCameraFov
            get(director, "camera").updateProjectionMatrix()

        if scene:
            scene.updateMatrixWorld(True)

    director.__studioDocumentRestore = restore

    summary = freeze_data(Obj(objects=len(objectEntries), light=hasLightOverride, materials=len(materialEntries),
        camera=bool(normalized.camera), shots=length(normalized.shots), poseOffsets=len(poseEntries)))

    return Obj(applied=True, summary=summary, restore=restore)



# SPDX-License-Identifier: MIT
def _checkedDocument(data):
    check = validateStudioDocument(data)
    if not check.ok:
        raise ValueError('Invalid Studio document. ' + '. '.join(check.errors))
    return check.normalized


def loadStudioDocument(filePath):
    """Read and validate a local NEngine Studio scene document."""
    from pathlib import Path
    from ..js import json_parse
    if not str(filePath).strip():
        raise ValueError('Choose a Studio document')
    return _checkedDocument(json_parse(Path(filePath).read_text(encoding='utf-8-sig')))


def saveStudioDocument(filePath, doc):
    """Validate and atomically save a Studio document using Blender's Python."""
    from pathlib import Path
    from tempfile import NamedTemporaryFile
    from ..js import json_text
    if not str(filePath).strip():
        raise ValueError('Choose a Studio document')
    target = Path(filePath)
    if target.is_symlink():
        raise ValueError('Choose the original file rather than a link')
    payload = json_text(_checkedDocument(doc), indent=2) + '\n'
    target.parent.mkdir(parents=True, exist_ok=True)
    with NamedTemporaryFile(mode='w', encoding='utf-8', dir=target.parent, delete=False) as output:
        temporary = Path(output.name)
        try:
            output.write(payload)
            output.flush()
            output.close()
            temporary.replace(target)
        finally:
            if temporary.exists():
                temporary.unlink()
    return str(target)
