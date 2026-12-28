# SPDX-License-Identifier: MIT
# Translated from src/runtime/solve_cache.js. Do not edit.
"""NEngine Deterministic Content-Addressed Solve Cache

Caches expensive pure planning solves (`solveCanonicalSeatedLap`, standing rest-hand
placement, `comfortSpin`, and unpressed `armDepth`) keyed by
`{ version, solver, figureSig, garmentSig, inputHash }`.

Every numeric input is hashed as exact IEEE-754 float64 bit patterns (`-0` folded to `+0`)
across four independent 32-bit mixing lanes (128-bit digest), so any change to figure
dimensions, garment cut/stiffness, active seat geometry, or input pose invalidates the key.
"""
from ..js import (Float64Array, JsTypeError, Map, Obj, Uint32Array, at, char_code, default, fields, get, i32, imul,
    irange, is_nan, is_object, is_view, json_parse, json_text, keys as js_keys, length, merge, nil, slice_of, sort,
    text, to_string, truthy, typeof, u32 as js_u32, undefined)
SOLVE_CACHE_VERSION = "nengine-solve-v1"

_garmentCuts = Map()

def recordGarmentCut(figure, cutInfo):
    """Records a figure's continuous-garment cut metadata for signature hashing (called by `hanging_cloth.js`)."""
    if figure and is_object(figure):
        _garmentCuts.set(figure, cutInfo)

def isIdentityMat4(el):
    return at(el, 0) == 1 and at(el, 1) == 0 and at(el, 2) == 0 and at(el, 3) == 0 and at(el, 4) == 0 and at(el,
        5) == 1 and at(el, 6) == 0 and at(el, 7) == 0 and at(el, 8) == 0 and at(el, 9) == 0 and at(el,
        10) == 1 and at(el, 11) == 0 and at(el, 12) == 0 and at(el, 13) == 0 and at(el, 14) == 0 and at(el, 15) == 1

def mixVec3(h, v):
    if not v:
        h.step(0x56330000)
        return
    h.mixNum(v.x)
    h.mixNum(v.y)
    h.mixNum(v.z)

def mixBBox(h, box):
    if not box:
        h.step(0x42420000)
        return
    mixVec3(h, box.min)
    mixVec3(h, box.max)

def mixActiveSeats(h, figure, refHip=undefined):
    """Mixes any seat in `figure.seats` whose bounds match a reference hip point (or all seats if `refHip === true`)."""
    if refHip is undefined:
        refHip = None
    if not get(get(figure, "seats"), "size"):
        h.step(0x53454154)
        return
    entries = []
    for node, s, *_ in figure.seats:
        if node.matrixWorldNeedsUpdate:
            node.updateWorldMatrix(True, False)
        m = get(node.matrixWorld, "elements")
        f = get(s["from"], "elements")
        if isinstance(refHip, list) and truthy(m) and truthy(f):
            # Quick world-space distance guard matching `seat_rest.js` bounds (expanded safely for any orientation).
            sx = m[12] + f[12]
            sy = m[13] + f[13]
            sz = m[14] + f[14]
            span = max(s.halfW or 0, abs(s.rear or 0), abs(s.front if truthy(s.front) else 0)) + 1.2
            if abs(refHip[0] - sx) > span or abs(refHip[2] - sz) > span or abs(refHip[1] - (sy + (s.y if truthy(s.y)
                    else 0))) > 1.2:
                continue
        entries.append(Obj(m=m, f=f, s=s))
    h.step(i32(0x53540000 ^ js_u32(len(entries))))
    for i in range(len(entries)):
        src = entries[i]
        m, f, s = src.m, src.f, src.s
        if m:
            h.mixArray(m)
        if f:
            h.mixArray(f)
        h.mixNum(default(s.y, 0))
        h.mixNum(default(s.halfW, 0))
        h.mixNum(default(s.rear, 0))
        h.mixNum(default(s.front, 0))
        h.mixBool(bool(s.hasBack))
        if s.topGrid:
            h.mixNum(default(s.nx, 0))
            h.mixNum(default(s.topNZ, 0))
            h.mixNum(default(s.x0, 0))
            h.mixNum(default(s.topZ0, 0))
            h.mixNum(default(s.cell, 0))
            h.mixNum(default(s.topMax, 0))
            h.mixArray(s.topGrid)
        if s.hasBack and s.backGrid:
            h.mixNum(default(s.low, 0))
            h.mixNum(default(s.backNB, 0))
            h.mixNum(default(s.backMax, 0))
            h.mixArray(s.backGrid)

def computeFigureSignature(figure, opts=undefined):
    """Deterministic signature of a figure's body proportions, limb/hand geometry, parent transform, and active seats."""
    opts = default(opts, Obj())
    seatRefHip = opts.seatRefHip
    if seatRefHip is undefined:
        seatRefHip = None
    h = createHasher()
    if not figure:
        return h.hex()
    h.mixNum(default(figure.scale, 1))
    h.mixNum(default(figure.build, 1))
    h.mixNum(default(figure.standingSwivel, 0))
    if figure.dims:
        d = figure.dims
        h.mixBool(bool(d.articulated))
        for k in ["scale", "height", "hipStand", "hipRest", "legStand", "ankle", "stance", "seatDrop", "legReach",
                "armReach", "shoulderHeight", "shoulderX", "headHeight"]:
            h.mixNum(default(at(d, k), 0))
    for bone in [figure.lumbar, figure.thoracic, figure.cervical, figure.head]:
        mixVec3(h, get(bone, "position"))
    for limb in figure.arms if truthy(figure.arms) else []:
        h.mixNum(default(limb.l1, 0))
        h.mixNum(default(limb.l2, 0))
        h.mixNum(default(limb.side, 0))
        mixVec3(h, get(limb.start, "position"))
        h.mixBool(bool(get(limb.a, "visible")))
        h.mixBool(bool(get(limb.b, "visible")))
        mixBBox(h, get(get(limb.a, "geometry"), "boundingBox"))
        mixBBox(h, get(get(limb.b, "geometry"), "boundingBox"))
    for limb in figure.legs if truthy(figure.legs) else []:
        h.mixNum(default(limb.l1, 0))
        h.mixNum(default(limb.l2, 0))
        h.mixNum(default(limb.side, 0))
        mixVec3(h, get(limb.start, "position"))
        h.mixBool(bool(get(limb.a, "visible")))
        h.mixBool(bool(get(limb.b, "visible")))
        mixBBox(h, get(get(limb.a, "geometry"), "boundingBox"))
    for hand in figure.hands if truthy(figure.hands) else []:
        h.mixBool(bool(get(hand, "articulated")))
        h.mixNum(default(get(hand, "side"), 0))
        h.mixValue(default(get(hand, "contact"), None))
        h.mixValue(default(get(hand, "form"), None))
        h.mixNum(default(get(get(get(get(get(hand, "mitt"), "geometry"), "attributes"), "position"), "count"), 0))
        h.mixBool(bool(get(hand, "thumb")))
    parentMat = get(get(get(figure.root, "parent"), "matrixWorld"), "elements")
    if parentMat and not isIdentityMat4(parentMat):
        h.mixArray(parentMat)
    else:
        h.step(0x4944454e)
    if seatRefHip is not None:
        mixActiveSeats(h, figure, seatRefHip)
    return h.hex()

def computeGarmentSignature(figure):
    """Deterministic signature of a figure's clothing cut, fabric stiffness, apron/lapel/button layout, and leg recut."""
    h = createHasher()
    if not figure:
        return h.hex()
    h.mixBool(bool(figure.garments))
    cut = _garmentCuts.get(figure)
    if cut:
        h.step(0x43555401)
        h.mixNum(cut.hem)
        h.mixNum(cut.collar)
        h.mixNum(cut.rows)
        h.mixNum(cut.columns)
        h.mixNum(cut.flare)
        h.mixNum(cut.spare)
        h.mixValue(cut.open)
        h.mixStr(default(cut.cloth, ""))
        sheets = cut.sheets or []
        h.step(i32(0x53480000 ^ js_u32(len(sheets))))
        for i in range(len(sheets)):
            s = sheets[i]
            h.mixNum(s.first)
            h.mixNum(s.count)
            h.mixNum(s.step)
            h.mixNum(s.M)
            h.mixNum(default(s.extra, 0))
            h.mixNum(default(s.turn, 0))
            h.mixNum(default(s.folds, 0))
            h.mixArray(s.angle)
            h.mixArray(s.lift)
            h.mixArray(s.x)
            h.mixArray(s.z)
    prefix = figure.name if truthy(figure.name) else ""
    if get(figure.garments, "parts"):
        parts = figure.garments.parts
        h.step(i32(0x50540000 ^ js_u32(len(parts))))
        for i in range(len(parts)):
            m = parts[i]
            suffix = slice_of(m.name, length(prefix)) if prefix and (not nil(m.name)
                and m.name.startswith(prefix)) else m.name if truthy(m.name) else ""
            h.mixStr(suffix)
            h.mixBool(bool(m.visible))
            h.mixStr(default(get(get(m.material, "userData"), "cloth"), ""))
            h.mixNum(default(get(get(get(m.geometry, "attributes"), "position"), "count"), 0))
            h.mixNum(default(get(get(m.geometry, "index"), "count"), 0))
            uv = get(get(get(m.geometry, "attributes"), "uv"), "array")
            if uv:
                h.mixArray(uv)
    elif truthy(figure.panels):
        keys = sort(js_keys(figure.panels))
        h.step(i32(0x504e0000 ^ js_u32(len(keys))))
        for i in range(len(keys)):
            panel = at(figure.panels, at(keys, i))
            h.mixStr(keys[i])
            h.mixBool(bool(get(panel, "visible")))
            if get(panel, "children"):
                for j in range(length(panel.children)):
                    h.mixNum(default(get(get(get(panel.children[j].geometry, "attributes"), "position"), "count"), 0))
    legTubes = get(figure.garments, "_legTubes")
    if not nil(legTubes) and len(legTubes):
        h.step(i32(0x4c540000 ^ js_u32(len(legTubes))))
        probes = [0, 0.25, 0.5, 0.8, 1.0, 1.25, 1.6, 1.88, 2.0]
        for i in range(len(legTubes)):
            for j in range(len(probes)):
                h.mixNum(legTubes[i].drawnWidth(probes[j]))
    if figure.footwear:
        h.mixStr(default(figure.footwear.kind, ""))
        h.mixValue(default(figure.footwear.legCut, None))
    if get(figure.body, "children"):
        buttons = 0
        for i in range(length(figure.body.children)):
            if not nil(figure.body.children[i].name) and figure.body.children[i].name.endswith(".button"):
                buttons += 1
        h.mixNum(buttons)
    return h.hex()

def hashSolveInput(value):
    """Deterministic content hash for arbitrary plain solver inputs (poses, targets, options)."""
    h = createHasher()
    h.mixValue(value)
    return h.hex()

def formatSolveCacheKey(opts):
    """Formats the canonical content-addressed cache key `{ version, solver, figureSig, garmentSig, inputHash }`."""
    version, solver, figureSig, garmentSig, inputHash = fields(opts, version=SOLVE_CACHE_VERSION, solver=undefined,
        figureSig=undefined, garmentSig=undefined, inputHash=undefined)
    if not solver or not isinstance(solver, str):
        raise JsTypeError("solveCache: solver name must be a non-empty string")
    return f"{version}|{text(solver)}|{text(default(figureSig, ""))}|{text(default(garmentSig, ""))}|{text(default(inputHash, ""))}"

def createSolveCache(opts=undefined):
    """Creates a deterministic, content-addressed solve cache with LRU eviction and JSON persistence."""
    version, maxEntries, maxEphemeral, enabled = fields(opts, version=SOLVE_CACHE_VERSION, maxEntries=32768,
        maxEphemeral=131072, enabled=True)
    store = Map()
    ephemeral = Map()
    isEnabled = enabled
    hits = 0
    misses = 0

    def resolveKey(keyOrParts, *_):
        return keyOrParts if isinstance(keyOrParts, str) else formatSolveCacheKey(merge(Obj(version=version),
            keyOrParts))

    def setEnabled(flag, *_):
        nonlocal isEnabled
        isEnabled = bool(flag)
        return isEnabled
    def has_2(keyOrParts, opts=undefined, *_):
        opts = default(opts, Obj())
        isEph = opts.ephemeral
        if isEph is undefined:
            isEph = False
        if not isEnabled:
            return False
        map = ephemeral if isEph else store
        return map.has(resolveKey(keyOrParts))
    def get_2(keyOrParts, opts=undefined, *_):
        nonlocal hits, misses
        opts = default(opts, Obj())
        isEph = opts.ephemeral
        if isEph is undefined:
            isEph = False
        if not isEnabled:
            return undefined
        map = ephemeral if isEph else store
        k = resolveKey(keyOrParts)
        if not map.has(k):
            misses += 1
            return undefined
        val = map.get(k)
        if not isEph:
            # Refresh insertion order for LRU eviction on persistent entries.
            map.delete(k)
            map.set(k, val)
        hits += 1
        return val
    def set_(keyOrParts=undefined, value=undefined, opts=undefined, *_):
        opts = default(opts, Obj())
        isEph = opts.ephemeral
        if isEph is undefined:
            isEph = False
        if not isEnabled:
            return False
        map = ephemeral if isEph else store
        cap = maxEphemeral if isEph else maxEntries
        k = resolveKey(keyOrParts)
        if not isEph and map.has(k):
            map.delete(k)
        map.set(k, value)
        while map.size > cap:
            oldest = next(iter(map.keys()), undefined)
            map.delete(oldest)
        return True
    def clear(*_):
        nonlocal hits, misses
        store.clear()
        ephemeral.clear()
        hits = 0
        misses = 0
    def fromJSON(data, opts=undefined, *_):
        opts = default(opts, Obj())
        replace = opts.replace
        if replace is undefined:
            replace = False
        obj = json_parse(data) if isinstance(data, str) else data
        if not obj or not is_object(obj) or not isinstance(obj.entries, list):
            raise JsTypeError("solveCache.fromJSON: expected { version, entries: [...] }")
        if replace:
            store.clear()
        if obj.version != version:
            return Obj(imported=0, skipped=length(obj.entries))
        prefix = f"{version}|"
        imported = 0
        skipped = 0
        for i in irange(length(obj.entries)):
            pair = obj.entries[i]
            if not isinstance(pair, list) or len(pair) != 2 or not isinstance(pair[0],
                    str) or not pair[0].startswith(prefix):
                skipped += 1
                continue
            if store.has(pair[0]):
                store.delete(pair[0])
            store.set(pair[0], pair[1])
            imported += 1
            while store.size > maxEntries:
                oldest = next(iter(store.keys()), undefined)
                store.delete(oldest)
        return Obj(imported=imported, skipped=skipped)
    return Obj(version=version, keyOf=resolveKey, isEnabled=lambda *_: isEnabled, setEnabled=setEnabled, has=has_2,
        get=get_2, set=set_, clear=clear, stats=lambda *_: Obj(version=version, enabled=isEnabled, size=store.size,
        ephemeralSize=ephemeral.size, maxEntries=maxEntries, maxEphemeral=maxEphemeral, hits=hits, misses=misses),
        toJSON=lambda *_: Obj(version=version, entries=list(store.entries())), fromJSON=fromJSON)

_globalSolveCache = createSolveCache()

def getGlobalSolveCache():
    return _globalSolveCache

def setGlobalSolveCache(cache):
    global _globalSolveCache
    if not cache or not callable(get(cache, "get")) or not callable(get(cache, "set")) or not callable(get(cache,
            "clear")):
        raise JsTypeError("setGlobalSolveCache: expected a cache created by createSolveCache()")
    _globalSolveCache = cache
    return _globalSolveCache

def clearSolveCache():
    _globalSolveCache.clear()

def setSolveCacheEnabled(enabled):
    return _globalSolveCache.setEnabled(enabled)

def exportSolveCacheJSON(cache=undefined):
    if cache is undefined:
        cache = _globalSolveCache
    return json_text(cache.toJSON())

def importSolveCacheJSON(json, cache=undefined, opts=undefined):
    if cache is undefined:
        cache = _globalSolveCache
    if opts is undefined:
        opts = Obj()
    return cache.fromJSON(json, opts)



# Written by hand: keys with hashlib. They follow the same rules (-0 is 0, exact bits), but read differently
# from the JavaScript's, so a cache saved by one language is of no use to the other.
import hashlib
import struct
from array import array


def createHasher():
    h = hashlib.blake2b(digest_size=16)
    number = struct.Struct("<d").pack

    def mix_text(s):
        h.update(b"s" + str(s).encode() + b"\0")

    def mix_array(a, *_):
        h.update(b"a%d;" % len(a))
        h.update(array("d", [v+0.0 for v in a]))

    def mix_value(v):
        if v is None or v is undefined or isinstance(v, (bool, str)):
            mix_text(repr(v))
        elif isinstance(v, (int, float)):
            h.update(b"n" + number(v+0.0))
        elif isinstance(v, array):
            mix_array(v)
        elif isinstance(v, list):
            h.update(b"l%d;" % len(v))
            for x in v:
                mix_value(x)
        else:
            names = sorted(js_keys(v))
            h.update(b"o%d;" % len(names))
            for k in names:
                mix_text(k)
                mix_value(v[k])

    return Obj(step=lambda w, *_: h.update(b"w%d;" % w), mixNum=lambda v, *_: h.update(number(v+0.0)),
               mixBool=lambda v: h.update(b"1" if v else b"0"), mixStr=mix_text, mixArray=mix_array,
               mixValue=mix_value, hex=lambda *_: h.hexdigest())
