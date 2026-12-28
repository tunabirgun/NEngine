# SPDX-License-Identifier: MIT
# Translated from src/validation/appearance_audit.js. Do not edit.
"""NEngine Appearance Audit (Pure CPU)

Nobody may appear, disappear, change or jump while the camera can see them. People and things come from outside
the picture or from behind something, and leave the same way; whatever is exchanged is exchanged out of sight.

Every frame of a scene is posed and read, the join of a loop included. Only where an object or one of its parts
is switched, moved at one stroke or dressed anew are rays sent from the camera, so a minute of film takes seconds.

The audit sees meshes, not pictures. A gap thinner than the spacing of its points stays unnoticed, and so does
what shows a hidden object by other means: its shadow on open ground, or a mirror.
"""
import math
from ..js import (Float32Array, Int32Array, Map, Obj, RangeError, Set, Uint8Array, at as js_at, default, div, entries,
    fields, fixed, freeze_data, from_entries, get, includes, irange, iround, is_number, join, keys, length, max_,
    max_pair, merge, min_pair, nil, pairs, push, put, rem, same, take, text, truthy, undefined, whole)
from ..core import three as T
from ..core.math import hash01
from ..core.render_pipeline import CC_MATTE_FULL, CC_MATTE_TOP
from ..characters.clothing import assertClothesDraped
from .audit_input import readAuditInput
from .sight import createSight

APPEARANCE_LIMITS = freeze_data(Obj(seenShare=Obj({"value": 0.02,
    "from": "E: share of the points of an object that may be in sight while it changes; one or two pixels of an elbow at the edge of a wall"}),
    jumpShare=Obj({"value": 0.012,
    "from": "E: way within one frame as a share of the picture height, beyond the way in the frames beside it; a brisk walk in a wide shot makes 0.0015"}),
    partShare=Obj({"value": 0.005,
    "from": "E: way of a part point within one frame as a share of the picture height, beyond the two steps before and after; honest demos stay at or below 0.0032 while a 15 cm jump in a wide shot makes 0.008"}),
    opacityStep=Obj({"value": 0.004, "from": "E: change of opacity within one frame; people and things do not fade"}),
    scaleStep=Obj({"value": 0.004, "from": "E: change of size within one frame, as a share"}), covers=Obj({"value": 0.5,
    "from": "E: a thing less opaque than this hides nothing"})))

def limit(name, *_):
    return APPEARANCE_LIMITS[name].value

MAX_LOOSE_PIECES = 2000
MAX_NONINDEXED_TRIS = 20000
# Cloth weave maps vary by <= 17/255 across pixels; subtle pinstripes and painted patterns start above 24/255.
PATTERN_RGB_SPAN = 24
VERTEX_COLOR_SPAN = 0.15

def gcd(a, b):
    x = abs(a)
    y = abs(b)
    while y:
        t = rem(x, y)
        x = y
        y = t
    return x

def materialsOf(mesh):
    return mesh.material if isinstance(mesh.material, list) else [mesh.material]

def opacityOf(m=undefined, *_):
    return 0 if get(m, "visible") is False else default(m.opacity, 1) if get(m, "transparent") else 1

def worldScaleOf(obj):
    """Average world scale from an already-updated matrixWorld (handles scale=0 where Matrix4.decompose breaks)."""
    e = obj.matrixWorld.elements
    return (math.hypot(e[0], e[1], e[2]) + math.hypot(e[4], e[5], e[6]) + math.hypot(e[8], e[9], e[10])) / 3

def shownUpTo(o, top):
    """Whether an object and all it hangs on are switched on, up to but without `top`."""
    p = o
    while p and p != top:
        if not p.visible:
            return False
        p = p.parent
    return True

def isAnimatedPart(o, top):
    """Whether a mesh (or an ancestor up to `top`) is explicitly tagged as an animated sub-part or flame."""
    p = o
    while p and p != top:
        if get(p.userData, "nxAnimated") or get(p.userData, "nxOpen") == "flame":
            return True
        p = p.parent
    return bool(get(get(top, "userData"), "nxAnimated") or get(get(top, "userData"), "nxOpen") == "flame")

def smoothstep(a, b=undefined, x=undefined):
    t = max_pair(0, min_pair(1, div(x - a, b - a)))
    return t * t * (3 - 2 * t)

def sameWayMax4(dx, dy, step, q0x, q0y, q1x, q1y, q2x, q2y, q3x, q3y):
    """Maximum magnitude among four neighbour displacement vectors (s-2, s-1, s+1, s+2) within 60 deg of (dx, dy)
    (cos > 0.5), blocking s-2 when s-1 turns round (dot < 0) and blocking s+2 when s+1 turns round (dot < 0).
    Catches 1- and 2-frame glitches and 30 Hz strobes without penalising curved smooth motion or starts.
    """
    best = 0
    d1 = dx * q1x + dy * q1y
    m1 = math.hypot(q1x, q1y)
    if m1 > best and d1 > 0.5 * step * m1:
        best = m1
    if d1 >= 0:
        m0 = math.hypot(q0x, q0y)
        if m0 > best and dx * q0x + dy * q0y > 0.5 * step * m0:
            best = m0
    d2 = dx * q2x + dy * q2y
    m2 = math.hypot(q2x, q2y)
    if m2 > best and d2 > 0.5 * step * m2:
        best = m2
    if d2 >= 0:
        m3 = math.hypot(q3x, q3y)
        if m3 > best and dx * q3x + dy * q3y > 0.5 * step * m3:
            best = m3
    return best

_roundAxisCache = Map()

def roundAxisOf(geo):
    """Axis bounds and radius for a genuinely circular Y-axisymmetric lathe, cylinder or cone; null otherwise."""
    if not geo:
        return None
    pos = get(geo.attributes, "position")
    ver = default(get(pos, "version"), 0)
    count = default(get(pos, "count"), 0)
    cached = _roundAxisCache.get(geo)
    if cached and cached.ver == ver and cached.count == count:
        return cached.result
    t = geo.type
    result = None
    if (t == "LatheGeometry" or t == "CylinderGeometry" or t == "ConeGeometry") and count:
        p = default(geo.parameters, Obj())
        fullTurn = default(p.phiLength, 2 * math.pi) >= 2 * math.pi - 1e-4 and default(p.segments,
            0) >= 8 if t == "LatheGeometry" else default(p.thetaLength, 2
            * math.pi) >= 2 * math.pi - 1e-4 and default(p.radialSegments, 0) >= 8
        if fullTurn:
            yMin = math.inf
            yMax = -math.inf
            rMax = 0
            arr = pos.array
            stride = pos.itemSize
            for i in irange(count):
                o = i * stride
                x = arr[o]
                y = js_at(arr, o + 1)
                z = js_at(arr, o + 2)
                if y < yMin:
                    yMin = y
                if y > yMax:
                    yMax = y
                r = math.hypot(x, z)
                if r > rMax:
                    rMax = r
            spanY = yMax - yMin
            if rMax > 1e-6 and spanY > 1e-6:
                rings = Map()
                rEps = 1e-5 * rMax
                for i in irange(count):
                    o = i * stride
                    x = arr[o]
                    y = js_at(arr, o + 1)
                    z = js_at(arr, o + 2)
                    r = math.hypot(x, z)
                    if r <= rEps:
                        continue
                    key = iround((y - yMin) / spanY * 1e4)
                    ring = rings.get(key)
                    if not ring:
                        ring = Obj(rLo=r, rHi=r, minX=x, maxX=x, minZ=z, maxZ=z)
                        rings.set(key, ring)
                    else:
                        if r < ring.rLo:
                            ring.rLo = r
                        if r > ring.rHi:
                            ring.rHi = r
                        if x < ring.minX:
                            ring.minX = x
                        if x > ring.maxX:
                            ring.maxX = x
                        if z < ring.minZ:
                            ring.minZ = z
                        if z > ring.maxZ:
                            ring.maxZ = z
                roundOk = rings.size > 0
                rTol = 0.02 * rMax
                for ring in rings.values():
                    if ring.rHi - ring.rLo > rTol or ring.maxX < 0.9 * ring.rHi or ring.minX > -0.9 * ring.rHi or ring.maxZ < 0.9 * ring.rHi or ring.minZ > -0.9 * ring.rHi:
                        roundOk = False
                        break
                if roundOk:
                    result = Obj(yMin=yMin, yMid=0.5 * (yMin + yMax), yMax=yMax, radius=rMax)
    _roundAxisCache.set(geo, Obj(ver=ver, count=count, result=result))
    return result

_texPatternCache = Map()

def textureHasPattern(tex):
    if not tex:
        return False
    ver = default(tex.version, 0)
    cached = _texPatternCache.get(tex)
    if cached and cached.ver == ver:
        return cached.patterned
    img = tex.image
    data = get(img, "data")
    if not truthy(data) or not len(data):
        # External or canvas texture whose pixels are unavailable on CPU: opt out conservatively.
        _texPatternCache.set(tex, Obj(ver=ver, patterned=True))
        return True
    w = img.width if img.width > 0 else 0
    pixels = w * img.height if w > 0 and img.height > 0 else math.floor(len(data) / 4)
    channels = max_pair(1, iround(len(data) / pixels)) if pixels > 0 else 4
    scale = 255 if isinstance(data, Float32Array) else 1
    step = max_pair(1, math.floor(pixels / 2048))
    while w > 1 and step > 1 and gcd(step, w) > 1:
        step -= 1
    minR = 255
    maxR = 0
    minG = 255
    maxG = 0
    minB = 255
    maxB = 0
    p = 0
    while p < pixels:
        o = p * channels
        r = data[o] * scale
        g = (data[o + 1] if channels > 1 else data[o]) * scale
        b = (data[o + 2] if channels > 2 else data[o]) * scale
        if r < minR:
            minR = r
        if r > maxR:
            maxR = r
        if g < minG:
            minG = g
        if g > maxG:
            maxG = g
        if b < minB:
            minB = b
        if b > maxB:
            maxB = b
        p += step
    patterned = max_(maxR - minR, maxG - minG, maxB - minB) >= PATTERN_RGB_SPAN
    _texPatternCache.set(tex, Obj(ver=ver, patterned=patterned))
    return patterned

_vcolPatternCache = Map()

def vertexColorHasPattern(geo):
    col = get(get(geo, "attributes"), "color")
    if not get(col, "count"):
        return False
    ver = default(col.version, 0)
    cached = _vcolPatternCache.get(geo)
    if cached and cached.ver == ver:
        return cached.patterned
    arr = col.array
    stride = col.itemSize
    minR = math.inf
    maxR = -math.inf
    minG = math.inf
    maxG = -math.inf
    minB = math.inf
    maxB = -math.inf
    for i in irange(col.count):
        o = i * stride
        r = arr[o]
        g = js_at(arr, o + 1)
        b = js_at(arr, o + 2)
        if r < minR:
            minR = r
        if r > maxR:
            maxR = r
        if g < minG:
            minG = g
        if g > maxG:
            maxG = g
        if b < minB:
            minB = b
        if b > maxB:
            maxB = b
    patterned = max_(maxR - minR, maxG - minG, maxB - minB) >= VERTEX_COLOR_SPAN
    _vcolPatternCache.set(geo, Obj(ver=ver, patterned=patterned))
    return patterned

def meshHasSurfacePattern(mesh):
    if get(mesh.userData, "nxPatterned"):
        return True
    mats = materialsOf(mesh)
    if len(mats) > 1:
        return True
    mat = mats[0]
    if not mat:
        return False
    if get(mat.userData, "nxPatterned"):
        return True
    if textureHasPattern(mat.map) or textureHasPattern(mat.emissiveMap) or textureHasPattern(mat.alphaMap) or textureHasPattern(mat.bumpMap) or textureHasPattern(mat.normalMap) or textureHasPattern(mat.roughnessMap) or textureHasPattern(mat.metalnessMap):
        return True
    if mat.vertexColors and vertexColorHasPattern(mesh.geometry):
        return True
    return False

def roundAxisForMesh(mesh):
    round = roundAxisOf(mesh.geometry)
    if not round or meshHasSurfacePattern(mesh):
        return None
    e = mesh.matrixWorld.elements
    sx = math.hypot(e[0], e[1], e[2])
    sz = math.hypot(e[8], e[9], e[10])
    if abs(sx - sz) > 1e-3 * max_(sx, sz, 1e-9):
        return None
    return round

_roundToCam = Obj(direction=T.Vector3(), distance=0)

def writeRoundWorldPoints(mesh, round, view, out):
    """Writes 5 view-invariant points (axis min/mid/max and left/right drawn silhouette at mid) into `out` (15 floats)."""
    e = mesh.matrixWorld.elements
    yMin, yMid, yMax, radius = round.yMin, round.yMid, round.yMax, round.radius
    ax = e[4]
    ay = e[5]
    az = e[6]
    tx = e[12]
    ty = e[13]
    tz = e[14]
    out[0] = ax * yMin + tx
    out[1] = ay * yMin + ty
    out[2] = az * yMin + tz
    out[3] = ax * yMid + tx
    out[4] = ay * yMid + ty
    out[5] = az * yMid + tz
    out[6] = ax * yMax + tx
    out[7] = ay * yMax + ty
    out[8] = az * yMax + tz

    aLen = got if truthy(got := math.hypot(ax, ay, az)) else 1
    ux = ax / aLen
    uy = ay / aLen
    uz = az / aLen
    view.toCamera([out[3], out[4], out[5]], _roundToCam)
    vd = _roundToCam.direction
    sx = uy * vd.z - uz * vd.y
    sy = uz * vd.x - ux * vd.z
    sz = ux * vd.y - uy * vd.x
    sLen = math.hypot(sx, sy, sz)
    if sLen < 1e-6:
        # Looking straight down the cylinder axis: project camera right perpendicular to axis.
        ce = view.camera.matrixWorld.elements
        dot = ce[0] * ux + ce[1] * uy + ce[2] * uz
        sx = ce[0] - dot * ux
        sy = ce[1] - dot * uy
        sz = ce[2] - dot * uz
        sLen = got_2 if truthy(got_2 := math.hypot(sx, sy, sz)) else 1
    r = radius * math.hypot(e[0], e[1], e[2])
    dx = div(sx, sLen) * r
    dy = div(sy, sLen) * r
    dz = div(sz, sLen) * r
    out[9] = out[3] + dx
    out[10] = out[4] + dy
    out[11] = out[5] + dz
    out[12] = out[3] - dx
    out[13] = out[4] - dy
    out[14] = out[5] - dz

_componentCache = Map()

def analyzePieces(geo):
    """Splits an indexed or non-indexed geometry into connected pieces, returning `{ reps, unsplit }`."""
    pos = get(get(geo, "attributes"), "position")
    count = default(get(pos, "count"), 0)
    if not count:
        return Obj(reps=None, unsplit=None)
    idx = geo.index
    idxCount = idx.count if idx else 0
    cached = _componentCache.get(geo)
    if cached and cached.count == count and cached.idxCount == idxCount:
        return cached.result

    result = undefined
    if idx:
        parent = Int32Array(count)
        for i in irange(count):
            parent[i] = i
        def find(x=undefined, *_):
            while js_at(parent, x) != x:
                parent[x] = js_at(parent, parent[x])
                x = parent[x]
            return x
        arr = idx.array
        i = 0
        while i + 2 < len(arr):
            a = find(arr[i])
            b = find(arr[i + 1])
            c = find(arr[i + 2])
            if b != a:
                parent[b] = a
            if c != a:
                parent[c] = a
            i += 3
        seen = Uint8Array(count)
        reps = []
        for i in irange(count):
            r = find(i)
            if not js_at(seen, r):
                seen[r] = 1
                reps.append(i)
        result = Obj(reps=None,
            unsplit=f"{len(reps)} loose pieces exceed split limit {MAX_LOOSE_PIECES}") if len(reps) > MAX_LOOSE_PIECES else Obj(reps=Int32Array(reps),
            unsplit=None)
    else:
        tris = math.floor(count / 3)
        if tris <= 0 or rem(count, 3) != 0:
            result = Obj(reps=None, unsplit="non-indexed geometry without whole triangles")
        elif tris > MAX_NONINDEXED_TRIS:
            result = Obj(reps=None, unsplit=f"{tris} non-indexed triangles exceed split limit {MAX_NONINDEXED_TRIS}")
        else:
            parent_2 = Int32Array(tris)
            for t in range(tris):
                parent_2[t] = t
            def find(x=undefined, *_):
                while js_at(parent_2, x) != x:
                    parent_2[x] = js_at(parent_2, parent_2[x])
                    x = parent_2[x]
                return x
            arr = pos.array
            stride = pos.itemSize
            byPos = Map()
            for t in range(tris):
                rootT = find(t)
                for k in range(3):
                    o = (3 * t + k) * stride
                    key = f"{iround(arr[o] * 1e5)},{iround(arr[o + 1] * 1e5)},{iround(arr[o + 2] * 1e5)}"
                    prevT = byPos.get(key)
                    if prevT is not undefined:
                        pr = find(prevT)
                        if pr != rootT:
                            parent_2[pr] = rootT
                    else:
                        byPos.set(key, t)
            seen = Uint8Array(tris)
            reps = []
            for t in range(tris):
                r = find(t)
                if not js_at(seen, r):
                    seen[r] = 1
                    reps.append(3 * t)
            result = Obj(reps=None,
                unsplit=f"{len(reps)} loose pieces exceed split limit {MAX_LOOSE_PIECES}") if len(reps) > MAX_LOOSE_PIECES else Obj(reps=Int32Array(reps),
                unsplit=None)
    _componentCache.set(geo, Obj(count=count, idxCount=idxCount, result=result))
    return result

def isLitterMesh(mesh, stopAt):
    q = mesh
    while q:
        if get(get(q.userData, "info"), "kind") == "litter" or get(get(q.userData, "nx"), "kind") == "litter":
            return True
        if q == stopAt:
            break
        q = q.parent
    return False

def partPicksOf(mesh, stopAt):
    """Vertex indices sampled on one mesh: one per connected piece when >1 piece, padded to 6 for 2..6 pieces, or 6 spread vertices."""
    count = default(get(get(get(mesh.geometry, "attributes"), "position"), "count"), 0)
    if not count:
        return Obj(picks=Int32Array(0), unsplit=None)
    src = analyzePieces(mesh.geometry)
    reps, unsplit = src.reps, src.unsplit
    if unsplit:
        n_2 = min_pair(count, 6)
        picks_2 = Int32Array(n_2)
        for k in irange(n_2):
            picks_2[k] = math.floor(div(k + 0.5, n_2) * count)
        return Obj(picks=picks_2, unsplit=unsplit)
    if reps and length(reps) > 6:
        return Obj(picks=reps, unsplit=None)
    if reps and length(reps) >= 2:
        out = list(reps)
        need = min_pair(count, 6)
        k = 0
        while len(out) < need and k < need:
            idx = math.floor(div(k + 0.5, need) * count)
            if not includes(out, idx):
                push(out, idx)
            k += 1
        return Obj(picks=Int32Array(out), unsplit=None)
    tagged = default(get(get(mesh.userData, "info"), "pieces") if nil(got := get(get(mesh.userData, "nx"),
        "pieces")) else got, 0)
    n = min_pair(count, tagged) if tagged > 6 else min_pair(count, 6)
    picks = Int32Array(n)
    for k in irange(n):
        picks[k] = math.floor(div(k + 0.5, n) * count)
    litterMerged = "litter mesh merged into 1 connected component" if isLitterMesh(mesh,
        stopAt) and reps and length(reps) == 1 and count > 100 else None
    return Obj(picks=picks, unsplit=litterMerged)

def meshLabel(m):
    return (m.name if truthy(m.name) else get(m.parent, "name")) or "mesh"

def createReader(object_, points, root):
    """Reads one object: whether it is there, how it looks and where a fixed set of its points is."""
    a = T.Vector3()
    b = T.Vector3()
    c = T.Vector3()
    picks = None

    def choose(meshes):
        """Points spread evenly over the surfaces of the meshes, always the same ones for the same meshes."""
        list_ = []
        total = 0
        for m in meshes:
            src = m.geometry
            index = src.index
            position = src.attributes.position
            n = index.count if index else position.count
            i = 0
            while i + 2 < n:
                t = [index.getX(i + k) if index else i + k for k in [0, 1, 2]]
                a.fromBufferAttribute(position, t[0]).applyMatrix4(m.matrixWorld)
                b.fromBufferAttribute(position, t[1]).applyMatrix4(m.matrixWorld).sub(a)
                c.fromBufferAttribute(position, t[2]).applyMatrix4(m.matrixWorld).sub(a)
                area = 0.5 * b.cross(c).length()
                if not area > 0:
                    i += 3
                    continue
                total += area
                list_.append([m, t, total])
                i += 3
        out = []
        k = 0
        n = 0
        while n < points and len(list_):
            goal = div(n + hash01(n, 1), points) * total
            while k < len(list_) - 1 and list_[k][2] < goal:
                k += 1
            u = math.sqrt(hash01(n, 2))
            w = hash01(n, 3)
            out.append([list_[k][0], list_[k][1], [1 - u, u * (1 - w), u * w]])
            n += 1
        return out

    def fn(*_):
        nonlocal picks
        meshes = []
        def fn(o, *_):
            if get(o, "isMesh") and get(get(get(o.geometry, "attributes"), "position"),
                    "count") and not isAnimatedPart(o, object_):
                meshes.append(o)
        object_.traverse(fn)
        opacity = 0
        look = []
        partScales = Map()
        for m in meshes:
            vis = shownUpTo(m, root)
            mats = materialsOf(m)
            o = max_(*[opacityOf(v) for v in mats]) if vis else 0
            opacity = max_pair(opacity, o)
            look.append(f"{text(m.geometry.uuid)}:{1 if vis else 0}:{"+".join([f"{text(q.uuid)}/{text(q.color.getHexString() if truthy(q.color) else "")}/{text(default(get(q.map, "uuid"), ""))}" for q in mats])}")
            mScale = worldScaleOf(m)
            mVis = vis and o > limit("opacityStep")
            partScales.set(m, Obj(vis=mVis, drawn=mVis and mScale > 1e-4, scale=mScale, opacity=o))
        scale = worldScaleOf(object_)
        there = shownUpTo(object_, root) and opacity > limit("opacityStep") and scale > 1e-4 and len(meshes) > 0
        key = join([m.uuid for m in meshes])
        if there and get(picks, "key") != key:
            picks = Obj(key=key, list=choose(meshes))
        place = Float32Array(3 * length(picks.list) if there else 0)
        if there:
            for k, (m, t, w, *_) in pairs(picks.list):
                position = m.geometry.attributes.position
                a.fromBufferAttribute(position, t[0]).multiplyScalar(w[0])
                a.addScaledVector(b.fromBufferAttribute(position, t[1]),
                    w[1]).addScaledVector(b.fromBufferAttribute(position, t[2]), w[2])
                a.applyMatrix4(m.matrixWorld).toArray(place, 3 * k)
        return Obj(there=there, opacity=opacity, scale=scale, look=join(look, "|"), place=place, meshes=meshes,
            partScales=partScales)
    return fn

def pictureOf(state, project, width, height):
    """Pixels of the points of a state, and the share of them inside the picture."""
    n = whole(length(state.place) / 3)
    at = Float32Array(2 * n)
    p = [0, 0, 0]
    pixel = [0, 0, 0]
    inside = 0
    for k in irange(n):
        put(p, 0, state.place[3 * k])
        put(p, 1, state.place[3 * k + 1])
        put(p, 2, state.place[3 * k + 2])
        project(p, pixel)
        here = pixel[0] >= 0 and pixel[0] <= width and pixel[1] >= 0 and pixel[1] <= height and pixel[2] > -1 and pixel[2] < 1
        at[2 * k] = pixel[0]
        at[2 * k + 1] = pixel[1]
        if here:
            inside += 1
        elif pixel[2] <= -1 or pixel[2] >= 1:
            at[2 * k] = math.nan
    return Obj(at=at, inside=div(inside, n) if n else 0)

def normalizeFramesInput(opts):
    frames, start, end = fields(opts, frames=undefined, start=0, end=None)
    if is_number(frames):
        return Obj(start=0, end=frames, frames=None)
    return Obj(start=start, end=end, frames=frames)

def createVisibilityProbe(opts):
    """Measures how much of an object or part the camera sees at a frame, using the shared `createSight()`."""
    root, camera, evalFrame, width, height, watch, points, ignore, start, end, frames, loop, director, name = fields(opts,
        root=undefined, camera=undefined, evalFrame=undefined, width=undefined, height=undefined, watch=undefined,
        points=90, ignore=[], start=0, end=None, frames=None, loop=True, director=None, name="auditAppearances")
    assertClothesDraped([root, watch], name)
    norm = normalizeFramesInput(Obj(frames=frames, start=start, end=end))
    input = readAuditInput(merge(Obj(root=root, camera=camera, width=width, height=height, evalFrame=evalFrame), norm,
        loop=loop), Obj(name=name, needs=["root", "camera", "evalFrame", "frames"], allowHiddenRoot=True))
    view, pose = input.view, input.pose
    sight = createSight(root, view, Obj(ignore=ignore, covers=limit("covers"), allowHiddenRoot=True, name=name))
    readers = from_entries([[k, createReader(o, points, root)] for k, o in entries(watch)])
    from_ = T.Vector3()
    px = [0, 0, 0]
    roundPts = Float32Array(15)
    counted = Obj(rays=0)
    posedFrame = None

    def atFrame(frame):
        nonlocal posedFrame
        if posedFrame != frame:
            pose(frame)
            sight.refresh()
            posedFrame = frame

    def hiddenByOverlay(py):
        st = get(director, "state")
        if not st:
            return False
        if st.pureCard or default(st.dip, 0) >= limit("covers"):
            return True
        matte = default(st.ccMatte, 0)
        if matte > 0 and smoothstep(CC_MATTE_TOP, CC_MATTE_FULL, div(py, height)) * matte >= limit("covers"):
            return True
        return False

    def share(name, frame=undefined, *_):
        atFrame(frame)
        state = readers[name]()
        if not state.there:
            return 0
        at = pictureOf(state, view.project, width, height).at
        own = watch[name]
        n = whole(length(state.place) / 3)
        seen = 0
        for k in irange(n):
            py = at[2 * k + 1]
            if not (at[2 * k] >= 0 and at[2 * k] <= width and py >= 0 and py <= height):
                continue
            if hiddenByOverlay(py):
                continue
            from_.set(state.place[3 * k], state.place[3 * k + 1], state.place[3 * k + 2])
            counted.rays += 1
            if not sight.hidden(from_, Obj(but=own, near=0.004)):
                seen += 1
        return div(seen, n) if n else 0

    def partSeen(name, mesh, verts, frame, round=undefined, *_):
        if round is undefined:
            round = None
        atFrame(frame)
        if not shownUpTo(mesh, root):
            return 0
        tested = 0
        seen = 0
        if round:
            writeRoundWorldPoints(mesh, round, view, roundPts)
            for k in range(len(verts)):
                idx = verts[k]
                from_.set(roundPts[3 * idx], roundPts[3 * idx + 1], roundPts[3 * idx + 2])
                view.project([from_.x, from_.y, from_.z], px)
                if not (px[0] >= 0 and px[0] <= width and px[1] >= 0 and px[1] <= height and px[2] > -1 and px[2] < 1):
                    continue
                if hiddenByOverlay(px[1]):
                    continue
                tested += 1
                counted.rays += 1
                if not sight.hidden(from_, Obj(but=mesh, near=0.004)):
                    seen += 1
                    break
            return div(seen, tested) if tested else 0
        pos = get(get(mesh.geometry, "attributes"), "position")
        if not pos:
            return 0
        for k in range(len(verts)):
            vi = verts[k]
            if vi >= pos.count:
                continue
            from_.fromBufferAttribute(pos, vi).applyMatrix4(mesh.matrixWorld)
            view.project([from_.x, from_.y, from_.z], px)
            if not (px[0] >= 0 and px[0] <= width and px[1] >= 0 and px[1] <= height and px[2] > -1 and px[2] < 1):
                continue
            if hiddenByOverlay(px[1]):
                continue
            tested += 1
            counted.rays += 1
            if not sight.hidden(from_, Obj(but=mesh, near=0.004)):
                seen += 1
                break
        return div(seen, tested) if tested else 0

    def resetFrame(*_):
        nonlocal posedFrame
        posedFrame = None
    return Obj(input=input, view=view, pose=pose, share=share, partSeen=partSeen, readers=readers, counted=counted,
        resetFrame=resetFrame)

def stepVecNeighbor(steps, stride, count, s, k, loop, out):
    idx = undefined
    if loop:
        idx = (rem(rem(s, count) + count, count) * stride + k) * 2
    elif s >= 0 and s < count:
        idx = (s * stride + k) * 2
    else:
        out[0] = 0
        out[1] = 0
        return
    out[0] = steps[idx]
    out[1] = steps[idx + 1]

def sampleStepVec(ax, ay, awx, awy, awz, bx, by, bwx, bwy, bwz, view, out):
    """2D pixel displacement between two samples, falling back to signed 3D world metres * perMetre when crossing the near/far plane."""
    aValid = ax == ax
    bValid = bx == bx
    if aValid and bValid:
        out[0] = bx - ax
        out[1] = by - ay
        return
    if aValid == bValid:
        out[0] = 0
        out[1] = 0
        return
    ppm = view.project.perMetre([bwx, bwy, bwz] if bValid else [awx, awy, awz])
    dist = math.hypot(bwx - awx, bwy - awy, bwz - awz) * ppm
    # Positive when entering view across near/far plane, negative when leaving, so out-and-back glitches have opposite signs.
    out[0] = dist if bValid else -dist
    out[1] = 0

def auditAppearances(opts=undefined):
    """Checks a scene over `[0, frames)` (or `[start, end)` or an explicit `frames` list).

    `root` holds everything that is drawn, `camera` is a three.js camera or a shot `{ target, azimuth, elevation, halfHeight }`,
    `evalFrame(frame)` poses the scene. `watch`: `{ name: Object3D }`, people, animals and things that come, go or
    change. `loop`: the last frame is followed by the first. `points`: how many points stand for an object.
    `ignore`: names or a predicate for objects that hide nothing. `parts`: check single meshes for jumps (`PART_JUMPS_IN_VIEW`,
    default `true`). `mayBeAway`: names of watched objects that may stay outside the picture for the whole run.

    Returns `{ ok, violations, warnings, checked, events }`; `events` lists every change that was found, seen or not,
    with the share of the object that was in sight, and `warnings` names any mesh that could not be split into loose
    pieces. Any watched object that was never in the picture (unless listed in `mayBeAway`) fails with `NOTHING_CHECKED`.
    """
    root, camera, evalFrame, frames, start, end, watch, width, height, loop, points, ignore, parts, mayBeAway, director = fields(opts,
        root=undefined, camera=undefined, evalFrame=undefined, frames=None, start=0, end=None, watch=undefined,
        width=undefined, height=undefined, loop=True, points=90, ignore=[], parts=True, mayBeAway=[], director=None)
    names = keys(default(watch, Obj()))
    if not len(names):
        raise RangeError("Expected at least one object to watch")
    if not width > 0 or not height > 0:
        raise RangeError("Expected frames, width and height")
    probe = createVisibilityProbe(Obj(root=root, camera=camera, evalFrame=evalFrame, width=width, height=height,
        watch=watch, points=points, ignore=ignore, start=start, end=end, frames=frames, loop=loop, director=director))
    frameList = probe.input.frames
    N = len(frameList)
    if N < 2:
        raise RangeError("Expected frames, width and height")
    view, pose, share, partSeen = probe.view, probe.pose, probe.share, probe.partSeen

    violations = []
    warnings = []
    events = []
    checked = Obj(objects=len(names), frames=N, steps=0, changes=0, rays=0, inPicture=0)
    inPictureByName = Int32Array(len(names))

    was = [None for _ in names]
    first = [None for _ in names]
    ways = [[] for _ in names]
    doubts = []
    stepCount = N if loop else N - 1
    # Per-watched-object map of mesh -> track
    partTracks = [Map() for _ in names]
    roundPts = Float32Array(15)
    tmpPt = [0, 0, 0]
    tmpPx = [0, 0, 0]
    tmpVec = [0, 0]
    n0 = [0, 0]
    n1 = [0, 0]
    n2 = [0, 0]
    n3 = [0, 0]
    n4 = [0, 0]
    ROUND_INDICES = Int32Array([0, 1, 2, 3, 4])

    def recordParts(i, t, state):
        if not parts:
            return
        tracks = partTracks[i]
        if not state.there:
            for tr in tracks.values():
                if t == 0:
                    tr.firstDrawn = False
                tr.prevDrawn = False
            return
        own = js_at(watch, names[i])
        active = None if length(state.meshes) == tracks.size else Set(state.meshes)
        if active:
            for m, tr, *_ in tracks:
                if not active.has(m):
                    if t == 0:
                        tr.firstDrawn = False
                    tr.prevDrawn = False
        for mi in range(length(state.meshes)):
            m = state.meshes[mi]
            info = state.partScales.get(m)
            tr = tracks.get(m)
            if not tr:
                round = roundAxisForMesh(m)
                picks = undefined
                if round:
                    picks = ROUND_INDICES
                else:
                    split = partPicksOf(m, own)
                    picks = split.picks
                    if split.unsplit:
                        part = meshLabel(m)
                        warnings.append(Obj(code="PART_UNSPLIT", name=names[i], part=part,
                            message=f"{text(names[i])} ({text(part)}) could not be split into individual pieces ({text(split.unsplit)}); sampled {text(length(picks))} points instead"))
                if not length(picks):
                    continue
                K = length(picks)
                tr = Obj(round=round, picks=picks, prevAt=Float32Array(2 * K), prevW=Float32Array(3 * K),
                    firstAt=Float32Array(2 * K) if loop else None, firstW=Float32Array(3 * K) if loop else None,
                    prevDrawn=False, firstDrawn=False, steps=Float32Array(2 * stepCount * K))
                tracks.set(m, tr)
            drawn = bool(get(info, "drawn"))
            if drawn:
                round, picks, prevAt, prevW, firstAt, firstW, steps = tr.round, tr.picks, tr.prevAt, tr.prevW, tr.firstAt, tr.firstW, tr.steps
                K = len(picks)
                prevValid = t > 0 and tr.prevDrawn
                base = (t - 1) * K
                if round:
                    writeRoundWorldPoints(m, round, view, roundPts)
                    for k in range(K):
                        wx = roundPts[3 * k]
                        wy = roundPts[3 * k + 1]
                        wz = roundPts[3 * k + 2]
                        put(tmpPt, 0, wx)
                        put(tmpPt, 1, wy)
                        put(tmpPt, 2, wz)
                        view.project(tmpPt, tmpPx)
                        valid = tmpPx[2] > -1 and tmpPx[2] < 1
                        x = tmpPx[0] if valid else math.nan
                        y = tmpPx[1] if valid else math.nan
                        if prevValid:
                            sampleStepVec(prevAt[2 * k], prevAt[2 * k + 1], prevW[3 * k], prevW[3 * k + 1],
                                prevW[3 * k + 2], x, y, wx, wy, wz, view, tmpVec)
                            steps[(base + k) * 2] = tmpVec[0]
                            steps[(base + k) * 2 + 1] = tmpVec[1]
                        prevAt[2 * k] = x
                        prevAt[2 * k + 1] = y
                        prevW[3 * k] = wx
                        prevW[3 * k + 1] = wy
                        prevW[3 * k + 2] = wz
                        if t == 0 and truthy(firstAt):
                            firstAt[2 * k] = x
                            firstAt[2 * k + 1] = y
                            firstW[3 * k] = wx
                            firstW[3 * k + 1] = wy
                            firstW[3 * k + 2] = wz
                else:
                    pos = m.geometry.attributes.position
                    arr = pos.array
                    stride = pos.itemSize
                    me = m.matrixWorld.elements
                    for k in range(K):
                        o = picks[k] * stride
                        lx = arr[o]
                        ly = js_at(arr, o + 1)
                        lz = js_at(arr, o + 2)
                        wx = me[0] * lx + me[4] * ly + me[8] * lz + me[12]
                        wy = me[1] * lx + me[5] * ly + me[9] * lz + me[13]
                        wz = me[2] * lx + me[6] * ly + me[10] * lz + me[14]
                        put(tmpPt, 0, wx)
                        put(tmpPt, 1, wy)
                        put(tmpPt, 2, wz)
                        view.project(tmpPt, tmpPx)
                        valid = tmpPx[2] > -1 and tmpPx[2] < 1
                        x = tmpPx[0] if valid else math.nan
                        y = tmpPx[1] if valid else math.nan
                        if prevValid:
                            sampleStepVec(prevAt[2 * k], prevAt[2 * k + 1], prevW[3 * k], prevW[3 * k + 1],
                                prevW[3 * k + 2], x, y, wx, wy, wz, view, tmpVec)
                            steps[(base + k) * 2] = tmpVec[0]
                            steps[(base + k) * 2 + 1] = tmpVec[1]
                        prevAt[2 * k] = x
                        prevAt[2 * k + 1] = y
                        prevW[3 * k] = wx
                        prevW[3 * k + 1] = wy
                        prevW[3 * k + 2] = wz
                        if t == 0 and truthy(firstAt):
                            firstAt[2 * k] = x
                            firstAt[2 * k + 1] = y
                            firstW[3 * k] = wx
                            firstW[3 * k + 1] = wy
                            firstW[3 * k + 2] = wz
            if t == 0:
                tr.firstDrawn = drawn
            tr.prevDrawn = drawn

    def compare(i, a, b, before, after):
        checked.steps += 1
        def doubt(kind, value, extra=None):
            return push(doubts, merge(Obj(i=i, kind=kind, before=before, after=after, value=value), extra))
        if a.state.there != b.state.there:
            doubt("APPEARS" if b.state.there else "DISAPPEARS", 1)
            ways[i].append([0, 0])
            return
        if not b.state.there:
            ways[i].append([0, 0])
            return
        if not same(a.state.look, b.state.look):
            doubt("CHANGES", 1)
        rootFaded = abs(a.state.opacity - b.state.opacity) > limit("opacityStep")
        if rootFaded:
            doubt("FADES", abs(a.state.opacity - b.state.opacity))
        rootResized = abs(div(a.state.scale, b.state.scale) - 1) > limit("scaleStep")
        if rootResized:
            doubt("RESIZES", abs(div(a.state.scale, b.state.scale) - 1))

        # Per-mesh visibility, opacity, add/remove and world scale: any drawn part that vanishes or resizes is caught and named.
        for m, pb, *_ in b.state.partScales:
            pa = a.state.partScales.get(m)
            if not pa:
                if pb.drawn:
                    doubt("APPEARS", 1, Obj(mesh=m))
                continue
            if pa.drawn != pb.drawn:
                doubt("APPEARS" if pb.drawn else "DISAPPEARS", pb.scale if pb.drawn else pa.scale, Obj(mesh=m))
            elif pb.drawn:
                if not rootResized and abs(div(pa.scale, pb.scale) - 1) > limit("scaleStep"):
                    doubt("RESIZES", abs(div(pa.scale, pb.scale) - 1), Obj(mesh=m))
                if not rootFaded and abs(pa.opacity - pb.opacity) > limit("opacityStep"):
                    doubt("FADES", abs(pa.opacity - pb.opacity), Obj(mesh=m))
        for m, pa, *_ in a.state.partScales:
            if not b.state.partScales.has(m) and pa.drawn:
                doubt("DISAPPEARS", 1, Obj(mesh=m))

        # Componentwise median of all points: a fast hand or spinning rim does not flip the whole object's translation direction.
        way = [0, 0]
        if a.roundAt and b.roundAt:
            xs = []
            ys = []
            for k in range(5):
                sampleStepVec(a.roundAt[2 * k], a.roundAt[2 * k + 1], a.roundW[3 * k], a.roundW[3 * k + 1],
                    a.roundW[3 * k + 2], b.roundAt[2 * k], b.roundAt[2 * k + 1], b.roundW[3 * k], b.roundW[3 * k + 1],
                    b.roundW[3 * k + 2], view, tmpVec)
                xs.append(tmpVec[0])
                ys.append(tmpVec[1])
            xs.sort()
            ys.sort()
            mid = math.floor(len(xs) / 2)
            if len(xs):
                way = [xs[mid], ys[mid]]
        elif length(a.at) == length(b.at):
            xs = []
            ys = []
            aPl = a.state.place
            bPl = b.state.place
            k = 0
            p = 0
            while k < length(a.at):
                sampleStepVec(a.at[k], a.at[k + 1], aPl[p], aPl[p + 1], aPl[p + 2], b.at[k], b.at[k + 1], bPl[p],
                    bPl[p + 1], bPl[p + 2], view, tmpVec)
                xs.append(tmpVec[0])
                ys.append(tmpVec[1])
                k += 2
                p += 3
            xs.sort()
            ys.sort()
            mid = math.floor(len(xs) / 2)
            if len(xs):
                way = [xs[mid], ys[mid]]
        ways[i].append(way)

    for t in range(N):
        f = frameList[t]
        pose(f)
        for i, _ in enumerate(names):
            state = js_at(probe.readers, names[i])()
            src = pictureOf(state, view.project, width, height) if state.there else Obj(at=Float32Array(0), inside=0)
            at, inside = src.at, src.inside
            if inside > 0:
                checked.inPicture += 1
                inPictureByName[i] += 1
            recordParts(i, t, state)
            roundAt = None
            roundW = None
            if state.there and length(state.meshes) == 1:
                round = roundAxisForMesh(state.meshes[0])
                if round:
                    roundW = Float32Array(15)
                    roundAt = Float32Array(10)
                    writeRoundWorldPoints(state.meshes[0], round, view, roundW)
                    for k in range(5):
                        put(tmpPt, 0, roundW[3 * k])
                        put(tmpPt, 1, roundW[3 * k + 1])
                        put(tmpPt, 2, roundW[3 * k + 2])
                        view.project(tmpPt, tmpPx)
                        valid = tmpPx[2] > -1 and tmpPx[2] < 1
                        roundAt[2 * k] = tmpPx[0] if valid else math.nan
                        roundAt[2 * k + 1] = tmpPx[1] if valid else math.nan
            now = Obj(state=state, at=at, roundAt=roundAt, roundW=roundW)
            if js_at(was, i):
                compare(i, was[i], now, js_at(frameList, t - 1), f)
            else:
                first[i] = now
            was[i] = now
    if loop:
        for i, _ in enumerate(names):
            compare(i, was[i], first[i], js_at(frameList, N - 1), frameList[0])
            if parts:
                for tr in partTracks[i].values():
                    if not tr.prevDrawn or not tr.firstDrawn:
                        continue
                    K = length(tr.picks)
                    base = (N - 1) * K
                    for k in irange(K):
                        sampleStepVec(tr.prevAt[2 * k], tr.prevAt[2 * k + 1], tr.prevW[3 * k], tr.prevW[3 * k + 1],
                            tr.prevW[3 * k + 2], tr.firstAt[2 * k], tr.firstAt[2 * k + 1], tr.firstW[3 * k],
                            tr.firstW[3 * k + 1], tr.firstW[3 * k + 2], view, tmpVec)
                        tr.steps[(base + k) * 2] = tmpVec[0]
                        tr.steps[(base + k) * 2 + 1] = tmpVec[1]

    # A jump is a single step or 2-step same-direction pair far beyond non-reversing outer neighbours.
    jumpLim = limit("jumpShare") * height
    for i, w in enumerate(ways):
        n = len(w)
        def at(q=undefined, *_):
            return w[rem(rem(q, n) + n, n)] if loop else default(js_at(w, q), [0, 0])
        for k in range(n):
            dx, dy = take(w[k], 2)
            way = math.hypot(dx, dy)
            if way <= jumpLim:
                continue
            a0, a1 = take(at(k - 2), 2)
            b0, b1 = take(at(k - 1), 2)
            c0, c1 = take(at(k + 1), 2)
            d0, d1 = take(at(k + 2), 2)
            over = way - sameWayMax4(dx, dy, way, a0, a1, b0, b1, c0, c1, d0, d1)
            if over <= jumpLim and (n >= 2 if loop else k + 1 < n):
                nextWay = math.hypot(c0, c1)
                pairStep = min_pair(way, nextWay)
                if pairStep > jumpLim and dx * c0 + dy * c1 > 0.5 * way * nextWay:
                    px = dx + c0
                    py = dy + c1
                    pLen = math.hypot(px, py)
                    e0, e1 = take(at(k + 3), 2)
                    pairOver = pairStep - sameWayMax4(px, py, pLen, a0, a1, b0, b1, d0, d1, e0, e1)
                    if pairOver > over:
                        over = pairOver
            if over > jumpLim:
                doubts.append(Obj(i=i, kind="JUMPS", before=frameList[k], after=frameList[rem(k + 1, N)], value=over))

    # Per-mesh part jumps: any sampled point moving past `partShare * height` (single step or 2-step pair) beyond outer neighbours.
    if parts:
        threshold = limit("partShare") * height
        for i in range(len(names)):
            for m, tr, *_ in partTracks[i]:
                picks, steps, round = tr.picks, tr.steps, tr.round
                K = len(picks)
                for s in range(stepCount):
                    base = s * K
                    moved = None
                    worstOver = 0
                    for k in range(K):
                        idx = (base + k) * 2
                        dx = steps[idx]
                        dy = steps[idx + 1]
                        step = math.hypot(dx, dy)
                        if step <= threshold:
                            continue
                        stepVecNeighbor(steps, K, stepCount, s - 2, k, loop, n0)
                        stepVecNeighbor(steps, K, stepCount, s - 1, k, loop, n1)
                        stepVecNeighbor(steps, K, stepCount, s + 1, k, loop, n2)
                        stepVecNeighbor(steps, K, stepCount, s + 2, k, loop, n3)
                        over = step - sameWayMax4(dx, dy, step, n0[0], n0[1], n1[0], n1[1], n2[0], n2[1], n3[0], n3[1])
                        if over <= threshold and (stepCount >= 2 if loop else s + 1 < stepCount):
                            nextStep = math.hypot(n2[0], n2[1])
                            pairStep = min_pair(step, nextStep)
                            if pairStep > threshold and dx * n2[0] + dy * n2[1] > 0.5 * step * nextStep:
                                px = dx + n2[0]
                                py = dy + n2[1]
                                pLen = math.hypot(px, py)
                                stepVecNeighbor(steps, K, stepCount, s + 3, k, loop, n4)
                                pairOver = pairStep - sameWayMax4(px, py, pLen, n0[0], n0[1], n1[0], n1[1], n3[0],
                                    n3[1], n4[0], n4[1])
                                if pairOver > over:
                                    over = pairOver
                        if over > threshold:
                            if not truthy(moved):
                                moved = []
                            moved.append(picks[k])
                            if over > worstOver:
                                worstOver = over
                    if truthy(moved):
                        doubts.append(Obj(i=i, kind="PART_JUMPS", mesh=m, round=round, verts=moved, before=frameList[s],
                            after=frameList[rem(s + 1, N)], value=worstOver))

    probe.resetFrame()
    VERB = Obj(APPEARS="appears", DISAPPEARS="disappears", CHANGES="changes its look", FADES="fades",
        RESIZES="changes its size", JUMPS="jumps", PART_JUMPS="jumps")
    for d in doubts:
        name = names[d.i]
        if d.mesh:
            part = meshLabel(d.mesh)
            verts = partPicksOf(d.mesh, watch[name]).picks if nil(d.verts) else d.verts
            seenBefore = 0 if d.kind == "APPEARS" else partSeen(name, d.mesh, verts, d.before, default(d.round, None))
            seenAfter = 0 if seenBefore > 0 or d.kind == "DISAPPEARS" else partSeen(name, d.mesh, verts, d.after,
                default(d.round, None))
            seen_2 = max_pair(seenBefore, seenAfter)
            checked.changes += 1
            events.append(Obj(name=name, part=part, kind=d.kind, frame=d.after, seen=seen_2))
            if seen_2 > 0:
                violations.append(Obj(code=f"{text(d.kind)}_IN_VIEW", name=name, part=part, frame=d.after,
                    value=div(d.value, height) if d.kind == "PART_JUMPS" else d.value, limit=limit("partShare")
                    if d.kind == "PART_JUMPS" else limit("scaleStep") if d.kind == "RESIZES" else limit("opacityStep")
                    if d.kind == "FADES" else 1e-4,
                    message=f"{text(name)} ({text(part)}) {text(VERB[d.kind])} at frame {text(d.after)} while in sight"))
            continue
        seen = max_pair(0 if d.kind == "APPEARS" else share(name, d.before), 0 if d.kind == "DISAPPEARS"
            else share(name, d.after))
        checked.changes += 1
        events.append(Obj(name=name, kind=d.kind, frame=d.after, seen=seen))
        if seen > limit("seenShare"):
            violations.append(Obj(code=f"{text(d.kind)}_IN_VIEW", name=name, frame=d.after, value=seen,
                limit=limit("seenShare"),
                message=f"{text(name)} {text(VERB[d.kind])} at frame {text(d.after)} while {fixed(100 * seen, 0)} percent of it is in sight"))
    checked.rays = probe.counted.rays

    away = Set(default(mayBeAway, []))
    for i in range(len(names)):
        if js_at(inPictureByName, i) == 0 and not away.has(names[i]):
            violations.append(Obj(code="NOTHING_CHECKED", name=names[i], frame=None, value=0, limit=1,
                message=f"{text(names[i])} was never in the picture"))
    return Obj(ok=len(violations) == 0, violations=violations, warnings=warnings, checked=checked, events=events)

def findHidden(options, name, opts=undefined):
    """Stretches in which the camera sees nothing of an object, `[[from, to]]` in frames, both included: the times at
    which it may be exchanged, moved or dressed anew. `every`: distance of the frames that are looked at.
    """
    opts = default(opts, Obj())
    every = opts.every
    if every is undefined:
        every = 6
    if not get(options.watch, name):
        raise RangeError(f"Unknown object \"{text(name)}\"")
    probe = createVisibilityProbe(merge(options, watch=Obj({text(name): options.watch[name]}), name="findHidden"))
    frameList = probe.input.frames
    out = []
    open = None
    i = 0
    while i < length(frameList):
        f = frameList[i]
        if probe.share(name, f) == 0:
            if nil(open):
                open = f
        elif not nil(open):
            out.append([open, js_at(frameList, i - every)])
            open = None
        i += every
    if not nil(open):
        out.append([open, frameList[length(frameList) - 1]])
    return out

