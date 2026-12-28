# SPDX-License-Identifier: MIT
# Translated from src/characters/footwear.js. Do not edit.
"""Shoes and boots on a figure.

`wearFootwear()` replaces the plain shoes of `createFigure()` with one of `FOOTWEAR_KINDS`. The shoe is one closed
surface, so it bends instead of turning on a hinge: at the ball of the foot with the toes, and a boot follows the shin
at the ankle. Both come from the pose alone, so any order of frames gives the same shoe.

  wearFootwear(K, figure, { kind: 'derby', color: '#5A3420' });
  createFigure(K, stage, { footwear: { kind: 'chelsea', color: '#1E1B1A' } });

The ankle of a figure is 96 mm above the ground at 1.77 m body height. A heel can lift the foot by `HEEL_ROOM` below
it, so higher heels are worn at that height; the same shoe as a prop (`createFootwear()`) keeps its full heel.
"""
import math
from ..js import (Error, Float32Array, Float64Array, Obj, Regex, Uint32Array, assign, at as js_at, default, div,
    entries, fields, flat, fold, freeze_data, get, irange, keys, length, merge, nil, power, push, put, rem, slice_of,
    take, text, truthy, undefined)
from . import figures as _figures
from ..core import three as T
from ..core.math import clamp, lerp, pi as PI
from ..library.footwear import (FOOTWEAR_KINDS, LAST_LENGTH, footwearGeometry, footwearKind, footwearMaterials)

# All footwear kinds supported by `wearFootwear()`, including sculpted `sandals` and `bareFeet`.
WORN_FOOTWEAR_KINDS = freeze_data([*keys(FOOTWEAR_KINDS), "sandals", "bareFeet"])

# Length of the last on a foot and the place of its heel behind the ankle, in rig units.
WORN_LAST = freeze_data(Obj(length=0.243, heel=-0.052))
# Highest heel a figure can wear, in rig units.
HEEL_ROOM = 0.040
# A figure rolls over the tip of a flat toe, so a worn toe is lifted less than one on a shelf
TOE_SPRING = 0.0025

SCALE = div(length(WORN_LAST), LAST_LENGTH)
ANKLE = freeze_data(Obj(half=freeze_data([0.036, 0.040]), rise=0.024))
# A boot that is worn over the trousers is wide enough for them, and they lie close to the leg inside it
OVER_TROUSERS = freeze_data(Obj(girth=1.32))
# Under them it is lower and close to the leg, and the bow is tucked in
UNDER_TROUSERS = freeze_data(Obj(height=0.110, girth=0.94))
DEFAULT_SHOE = Regex("\\.(ankleCap|midSole|shoeVamp|bootShaft|foreSole|toeCap)$")

def smooth(a, b=undefined, x=undefined):
    t = clamp(div(x - a, b - a), 0, 1)
    return t * t * t * (10 + t * (6 * t - 15))

def createBend(mesh, ankle):
    """Keeps a mesh bent. Every point knows how far it goes with the toes and how far with the shin; points that do neither
    are never touched. `ankle`: heights between which the shin takes over, or null for a part that ends below it.
    """
    position = mesh.geometry.attributes.position
    normal = mesh.geometry.attributes.normal
    p0, n0 = slice_of(position.array), slice_of(normal.array)
    all_ = Float32Array(position.count) if truthy(ankle) else None  # for audits: what belongs into the trousers
    moving = []
    toe = []
    shin = []
    for i in irange(position.count):
        y = p0[3 * i + 1]
        # Leather high above the sole creases over a longer way than the sole itself
        reach = 0.6 * clamp(y + _figures.RIG.ankleY, 0, 0.06)
        a = smooth(-0.018 - reach, 0.004 + reach, p0[3 * i + 2] - _figures.RIG.ball)
        b = smooth(ankle[0], ankle[1], y) if truthy(ankle) else 0
        if truthy(all_):
            all_[i] = b
        if a <= 0 and b <= 0:
            continue
        moving.append(i)
        toe.append(a)
        shin.append(b)
    points, toeShare, shinShare = Uint32Array(moving), Float32Array(toe), Float32Array(shin)

    if truthy(all_):
        mesh.geometry.userData.nxShinShare = all_

    # `up`: angle of the toes; `axis` and `lean`: turn that brings the upright of the foot onto the shin.
    def fn(up=undefined, ax=undefined, az=undefined, lean=undefined, *_):
        p, n = position.array, normal.array
        for m in range(len(points)):
            k = 3 * points[m]
            x, y, z, nx, ny, nz = p0[k], p0[k + 1], p0[k + 2], n0[k], n0[k + 1], n0[k + 2]
            if toeShare[m] > 0 and up != 0:
                c = math.cos(up * toeShare[m])
                s = math.sin(up * toeShare[m])
                h, f = y + _figures.RIG.ankleY, z - _figures.RIG.ball
                y = h * c + f * s - _figures.RIG.ankleY
                z = f * c - h * s + _figures.RIG.ball
                ny, nz = ny * c + nz * s, nz * c - ny * s
            if shinShare[m] > 0 and lean != 0:
                # Turn about the level axis (ax, 0, az) through the ankle
                c = math.cos(lean * shinShare[m])
                s = math.sin(lean * shinShare[m])
                q = (1 - c) * (ax * x + az * z)
                x, y, z = x * c - az * y * s + ax * q, y * c + (az * x - ax * z) * s, z * c + ax * y * s + az * q
                r = (1 - c) * (ax * nx + az * nz)
                nx, ny, nz = nx * c - az * ny * s + ax * r, ny * c + (az * nx - ax
                    * nz) * s, nz * c + ax * ny * s + az * r
            put(p, k, x)
            put(p, k + 1, y)
            put(p, k + 2, z)
            put(n, k, nx)
            put(n, k + 1, ny)
            put(n, k + 2, nz)
        position.needsUpdate = True
        normal.needsUpdate = True
        mesh.geometry.computeBoundingSphere()
        mesh.geometry.boundingBox = None
    return fn

def legCutFor(top):
    """Width of a one-piece trouser leg inside a high boot, as `clothing.js` measures it: 0..1 thigh, 1..2 shin."""
    def at(height=undefined, *_):
        return 2 - div(height, _figures.RIG.shin)
    return freeze_data(Obj(at=Float64Array([0, 0.20, 0.45, 0.80, 1, at(top + 0.090), at(top + 0.045), at(top + 0.004),
        at(top - 0.050), at(0.030), 2]), width=Float64Array([0.0820, 0.0890, 0.0900, 0.0800, 0.0735, 0.0715, 0.0610,
        0.0440, 0.0380, 0.0230, 0.0180])))

def tuckTrousers(K, figure, leg, top):
    """Trouser leg that narrows into a high boot and ends inside it; `top` is the height of the boot above the ankle."""
    r = 0.074 * (0.94 + 0.06 * figure.build)
    def at(height=undefined, *_):
        return 0.5 - div(height, _figures.RIG.shin)
    lathe = K.lathe(figure.body, leg.b.material, [[0, -0.5], [r * 0.86, -0.494], [r * 0.98, -0.34], [r * 0.90,
        at(top + 0.065)], [0.052, at(top + 0.022)], [0.043, at(top - 0.004)], [0.040, at(top - 0.050)], [0,
        at(top - 0.054)]], 0, 0, 0, 16)
    leg.b.geometry = lathe.geometry
    lathe.removeFromParent()

def buildLoftGeo(rings, mirrored=False):
    """Builds a closed outward 2-manifold loft from rings of `[x, y, z]` points (first/last capped at centroid).
    Mirrors X and flips winding when `mirrored` is true (right foot mirrors left foot).
    """
    n = length(rings[0])
    pts = flat(rings)
    uvs = flat([[[div(i, n), div(j, len(rings) - 1)] for i, _ in enumerate(r)] for j, r in enumerate(rings)])
    faces = []
    j = 0
    while j + 1 < len(rings):
        for i in irange(n):
            a = j * n + i
            b = j * n + rem(i + 1, n)
            faces.extend([[a, b, b + n], [a, b + n, a + n]])
        j += 1
    def addCap(j, flip):
        mid = len(pts)
        push(pts, [div(fold(rings[j], lambda s, p: s + p[q], 0), n) for q in [0, 1, 2]])
        push(uvs, [0.5, 0.5])
        for i in irange(n):
            a = j * n + i
            b = j * n + rem(i + 1, n)
            faces.append([mid, b, a] if flip else [mid, a, b])
    addCap(0, True)
    addCap(len(rings) - 1, False)
    vol = 0
    for a, b, c, *_ in faces:
        p, q, s = pts[a], pts[b], pts[c]
        vol += p[0] * (q[1] * s[2] - q[2] * s[1]) + p[1] * (q[2] * s[0] - q[0] * s[2]) + p[2] * (q[0] * s[1] - q[1]
            * s[0])
    flip = (vol < 0) != mirrored
    positions = Float32Array(len(pts) * 3)
    uvArr = Float32Array(len(uvs) * 2)
    for i in range(len(pts)):
        positions[3 * i] = -pts[i][0] if mirrored else pts[i][0]
        positions[3 * i + 1] = pts[i][1]
        positions[3 * i + 2] = pts[i][2]
        uvArr[2 * i] = uvs[i][0]
        uvArr[2 * i + 1] = uvs[i][1]
    index = Uint32Array(len(faces) * 3)
    for i in range(len(faces)):
        a, b, c = take(faces[i], 3)
        index[3 * i] = a
        index[3 * i + 1] = c if flip else b
        index[3 * i + 2] = b if flip else c
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.BufferAttribute(positions, 3))
    geo.setAttribute("uv", T.BufferAttribute(uvArr, 2))
    geo.setIndex(T.BufferAttribute(index, 1))
    geo.computeVertexNormals()
    return geo

def mergeClosedGeos(geos):
    """Merges multiple closed indexed `BufferGeometry` shells into one geometry with `nxShells` metadata."""
    totalV = 0
    totalI = 0
    for g in geos:
        totalV += g.attributes.position.count
        totalI += g.index.count
    pos = Float32Array(totalV * 3)
    nrm = Float32Array(totalV * 3)
    uv = Float32Array(totalV * 2)
    idx = Uint32Array(totalI)
    shells = []
    vOff = 0
    iOff = 0
    for g in geos:
        p = g.attributes.position.array
        n = g.attributes.normal.array
        u = g.attributes.uv.array
        ix = g.index.array
        pos.set(p, vOff * 3)
        nrm.set(n, vOff * 3)
        uv.set(u, vOff * 2)
        for k in range(len(ix)):
            idx[iOff + k] = ix[k] + vOff
        shells.append(Obj(start=iOff, count=len(ix), solid=True, open=None))
        vOff += g.attributes.position.count
        iOff += len(ix)
    out = T.BufferGeometry()
    out.setAttribute("position", T.BufferAttribute(pos, 3))
    out.setAttribute("normal", T.BufferAttribute(nrm, 3))
    out.setAttribute("uv", T.BufferAttribute(uv, 2))
    out.setIndex(T.BufferAttribute(idx, 1))
    out.userData.nxShells = shells
    return out

def buildBareFootParts(side, opts=undefined):
    """Watertight sculpted bare foot geometry in shoe-last coordinates (y = 0 sole datum, z = 0 heel, z = WORN_LAST.length toe;
    canonical left foot where +X is lateral/outer and -X is medial/big-toe; mirrored for right foot).
    Includes anatomical heel, plantar arch, dorsal instep, five distinct sculpted toes, and ankle column rising into trouser hem.
    """
    baseY, ankleTop = fields(opts, baseY=0, ankleTop=undefined)
    if ankleTop is undefined:
        ankleTop = _figures.RIG.ankleY + 0.024
    mirrored = side == "right"
    L = length(WORN_LAST)
    # Longitudinal foot stations [zShare, cx, halfW, botY, topY] from heel (0) to forefoot ball/toe base (0.80).
    # medial plantar arch lift
    stations = [[0.005, 0.000, 0.012, baseY + 0.007, baseY + 0.028], [0.05, 0.000, 0.026, baseY + 0.000, baseY + 0.044],
        [0.14, 0.001, 0.030, baseY + 0.000, baseY + 0.056], [0.24, 0.002, 0.031, baseY + 0.001, baseY + 0.068], [0.38,
        0.005, 0.030, baseY + 0.005, baseY + 0.064],
# forefoot ball (aligned with RIG.ball)
[0.54, 0.007, 0.036, baseY + 0.002, baseY + 0.049], [0.70, 0.006, 0.042, baseY + 0.000, baseY + 0.034],
[0.78, 0.004, 0.041, baseY + 0.000, baseY + 0.025],  # metatarsal heads / toe roots
[0.835, 0.002, 0.033, baseY + 0.001, baseY + 0.018]]
    segs = 20
    def fn(item):
        zs, cx, hw, by, ty = take(item, 5)
        z = zs * L
        cy = 0.5 * (by + ty)
        ry = max(0.003, 0.5 * (ty - by))
        def fn(_, i):
            a = 2 * PI * i / segs
            ca = math.cos(a)
            sa = math.sin(a)
            # Flatten plantar contact underside cleanly onto `by` while keeping rounded dorsal dome.
            x = cx + hw * ca
            y = lerp(cy + ry * sa, by, power(-sa, 0.65) * 0.72) if sa < 0 else cy + ry * sa
            return [x, max(by, y), z]
        return [fn(undefined, i) for i in range(segs)]
    footRings = [fn(v) for v in stations]
    bodyGeo = buildLoftGeo(footRings, mirrored)

    # Smooth ankle column rising from the talus into the trouser cuff (avoids `HEM_OPEN` gap).
    ankleZ = -WORN_LAST.heel
    ankleStations = [[baseY + 0.028, 0.031, 0.040, ankleZ + 0.006], [baseY + 0.056, 0.030, 0.037, ankleZ + 0.002],
        [_figures.RIG.ankleY, 0.033, 0.037, ankleZ], [ankleTop, 0.035, 0.038, ankleZ]]
    def fn_2(item):
        y, rx, rz, cz = take(item, 4)
        def fn_2(_, i):
            a = 2 * PI * i / 18
            return [rx * math.cos(a), y, cz + rz * math.sin(a)]
        return [fn_2(undefined, i) for i in range(18)]
    ankleRings = [fn_2(v) for v in ankleStations]
    ankleGeo = buildLoftGeo(ankleRings, mirrored)

    # Five distinct sculpted toes (hallux on medial -X side to pinky on lateral +X side).
    # [cx, zRoot, zTip, rx, ry]
    toeSpecs = [[-0.0215, 0.75 * L, 0.996 * L, 0.0112, 0.0098],  # big toe (hallux)
[-0.0055, 0.76 * L, 0.988 * L, 0.0080, 0.0082],  # second toe
[0.0085, 0.75 * L, 0.958 * L, 0.0074, 0.0076],  # third toe
[0.0215, 0.73 * L, 0.916 * L, 0.0068, 0.0070],  # fourth toe
[0.0332, 0.70 * L, 0.865 * L, 0.0062, 0.0064],  # little toe
]
    def fn_3(item):
        cx, z0, z1, rx, ry = take(item, 5)
        def fn(u):
            rScale = lerp(0.95, 1.0, u / 0.7) if u < 0.7 else math.sqrt(max(0.08, 1 - ((u - 0.7) / 0.32) ** 2))
            z = lerp(z0, z1, u)
            padY = baseY + 0.0000 + 0.0008 * u * u
            cy = padY + ry * rScale
            def fn(_, i):
                a = 2 * PI * i / 12
                return [cx + rx * rScale * math.cos(a), max(baseY, cy + ry * rScale * math.sin(a)), z]
            return [fn(undefined, i) for i in range(12)]
        tRings = [fn(v) for v in [0, 0.28, 0.62, 0.86, 0.97]]
        return buildLoftGeo(tRings, mirrored)
    toeGeos = [fn_3(v) for v in toeSpecs]

    return mergeClosedGeos([bodyGeo, ankleGeo, *toeGeos])

def buildSandalParts(side):
    """Watertight contoured sandal footbed + sculpted curved leather vamp/instep/ankle straps
    paired with `buildBareFootParts()` resting cleanly on top of the sole.
    """
    mirrored = side == "right"
    L = length(WORN_LAST)
    soleThick = 0.010
    # Flat contoured leather sole outline [zShare, cx, halfW, botY, topY]
    soleStations = [[0.00, 0.000, 0.016, 0.001, soleThick + 0.002], [0.05, 0.000, 0.030, 0.000, soleThick + 0.002],
        [0.16, 0.001, 0.034, 0.000, soleThick + 0.002], [0.36, 0.004, 0.032, 0.000, soleThick], [0.58, 0.006, 0.041,
        0.000, soleThick], [0.76, 0.005, 0.045, 0.000, soleThick], [0.90, 0.002, 0.041, 0.001, soleThick + 0.001],
        [0.98, -0.003, 0.028, 0.0025, soleThick + 0.002], [1.00, -0.005, 0.012, 0.0035, soleThick + 0.002]]
    def fn(item):
        zs, cx, hw, by, ty = take(item, 5)
        z = zs * L
        cy = 0.5 * (by + ty)
        ry = 0.5 * (ty - by)
        def fn(_, i):
            a = 2 * PI * i / 20
            ca = math.cos(a)
            sa = math.sin(a)
            x = cx + hw * ca
            y = by + 0.15 * ry * (1 + sa) if sa < 0 else ty - 0.15 * ry * (1 - sa)
            return [x, clamp(y, by, ty), z]
        return [fn(undefined, i) for i in range(20)]
    soleRings = [fn(v) for v in soleStations]
    soleGeo = buildLoftGeo(soleRings, mirrored)

    # Helper: arched watertight leather strap spanning cleanly over the dorsal foot from medial to lateral sole edge.
    def archStrap(zMid, xL, xR, archH, zTilt, bandW, thick):
        steps = 16
        def fn(_, s):
            u = s / steps
            x = lerp(xL, xR, u)
            arch = math.sin(PI * u)
            y = soleThick + 0.003 + archH * power(arch, 0.56)
            z = zMid + zTilt * (u - 0.5)
            # Local strap normal points up & slightly outward along the arch
            nx = (u - 0.5) * 0.55
            ny = 1
            nLen = math.hypot(nx, ny)
            ux = nx / nLen
            uy = ny / nLen
            def fn(_, j):
                a = 2 * PI * j / 10
                ca = math.cos(a)
                sa = math.sin(a)
                return [x + ux * thick * sa, y + uy * thick * sa, z + bandW * 0.5 * ca]
            return [fn(undefined, i) for i in range(10)]
        rings = [fn(undefined, i) for i in range(steps + 1)]
        return buildLoftGeo(rings, mirrored)

    # Forefoot vamp strap, diagonal instep strap, and heel/ankle sling strap (clearing dorsal arch cleanly).
    vampStrap = archStrap(0.68 * L, -0.041, 0.051, 0.038, -0.010, 0.024, 0.0038)
    instepStrap = archStrap(0.47 * L, -0.036, 0.044, 0.062, 0.022, 0.020, 0.0036)
    # Ankle collar strap wrapping cleanly around the lower ankle
    ankleZ = -WORN_LAST.heel
    collarY = soleThick + 0.068
    collarSteps = 18
    def fn_2(_, s):
        th = -PI * 0.85 + s / collarSteps * (PI * 1.70)
        rx = 0.036
        rz = 0.042
        cx = rx * math.sin(th)
        cz = ankleZ + rz * math.cos(th)
        ux = math.sin(th)
        uz = math.cos(th)
        def fn(_, j):
            a = 2 * PI * j / 8
            return [cx + ux * 0.0030 * math.cos(a), collarY + 0.0075 * math.sin(a), cz + uz * 0.0030 * math.cos(a)]
        return [fn(undefined, i) for i in range(8)]
    collarRings = [fn_2(undefined, i) for i in range(collarSteps + 1)]
    ankleStrap = buildLoftGeo(collarRings, mirrored)
    strapGeo = mergeClosedGeos([vampStrap, instepStrap, ankleStrap])

    skinGeo = buildBareFootParts(side, Obj(baseY=soleThick - 0.001, ankleTop=_figures.RIG.ankleY + 0.024))
    return Obj(sole=soleGeo, leather=strapGeo, skin=skinGeo)

def wearFootwear(K, figure, opts=undefined):
    """Puts shoes, sandals, or bare feet on a figure and keeps them bent after every `figure.applyPose()`.

    @param {object} K - Atelier instance
    @param {object} figure - Result of `createFigure()`
    @param {object} spec
    @param {string} spec.kind - One of `WORN_FOOTWEAR_KINDS` (`FOOTWEAR_KINDS` + `'sandals'`, `'bareFeet'`)
    @param {string} [spec.color] - Leather or cloth of the shoe (or skin override for `bareFeet`)
    @param {string} [spec.trim] - Laces and stripes
    @param {string} [spec.sock] - Colour of what shows between shoe and trousers; without it, that of the trousers
    @param {number} [spec.segments] - Points round the shoe, see `footwearGeometry()`
    @param {object} [spec.materials] - Replaces the result of `footwearMaterials()`
    @returns {object} Also stored as `figure.footwear`: `{ kind, heel, height, over, legCut, meshes }`, lengths in rig units; `over` is true for
      boots worn over the trousers, `legCut` the width of a trouser leg in them, `meshes` those of the right and the left foot
    """
    kind, color, trim, sock, segments, materials = fields(opts, kind=undefined, color=undefined, trim=None, sock=None,
        segments=72, materials=None)
    if figure.footwear:
        raise Error(f"wearFootwear: {text(figure.name)} already wears {text(figure.footwear.kind)}")
    isBare = kind == "bareFeet"
    isSandal = kind == "sandals"
    k = None if isBare or isSandal else footwearKind(kind)
    heel = min(k.heel, div(HEEL_ROOM, SCALE)) if k else 0
    over = default(get(k.shaft, 0), 0) > 0.20 if k else False
    measures = Obj(heel=heel, spring=min(k.spring, TOE_SPRING)) if k else None
    if k and over:
        measures.shaft = [k.shaft[0], k.shaft[1] * OVER_TROUSERS.girth, k.shaft[2] * OVER_TROUSERS.girth]
    elif k and k.shaft:
        assign(measures, Obj(bow=False, tab=False, shaft=[min(k.shaft[0], UNDER_TROUSERS.height),
            k.shaft[1] * UNDER_TROUSERS.girth, k.shaft[2] * UNDER_TROUSERS.girth]))
    foot = Obj(ankle=[0, div(_figures.RIG.ankleY, SCALE), div(-WORN_LAST.heel, SCALE)], half=[div(h,
        SCALE) for h in ANKLE.half], rise=div(ANKLE.rise, SCALE)) if k and not k.shaft else None
    skinMat = K.mat("#D8B094", 0.76, 0.01) if nil(got := get(undefined if nil(got_2 := get(figure.head,
        "children")) else next((o for o in got_2 if Regex("\\.skull$").test(o.name)), undefined), "material")) else got
    m = (Obj(skin=K.mat(color, 0.76, 0.01, Obj(name="bareFeet.skin")) if color else skinMat) if isBare
        else Obj(sole=K.mat("#4A3222", 0.84, 0.02, Obj(name="sandals.sole")), leather=K.mat(color or "#6E462C", 0.62,
        0.03, Obj(name="sandals.strap")), skin=skinMat) if isSandal else footwearMaterials(K, merge(Obj(kind=kind),
        Obj(color=color) if color else Obj(), trim=trim))) if nil(materials) else materials
    cloth = K.mat(sock, 0.95, 0, Obj(name="sock")) if sock else figure.legs[0].b.material

    height = 0
    def fn(leg):
        nonlocal height
        old = []
        def fn(o, *_):
            if get(o, "isMesh") and DEFAULT_SHOE.test(o.name):
                old.append(o)
        leg.end.traverse(fn)
        for o in old:
            o.removeFromParent()
        side = "left" if leg.side > 0 else "right"
        made = Obj(height=_figures.RIG.ankleY + 0.024,
            parts=Obj(skin=buildBareFootParts(side))) if isBare else Obj(height=_figures.RIG.ankleY + 0.024,
            parts=buildSandalParts(side)) if isSandal else footwearGeometry(Obj(kind=kind, side=side,
            length=length(WORN_LAST), measures=measures, segments=segments, foot=foot))
        height = made.height
        if over:
            tuckTrousers(K, figure, leg, made.height - _figures.RIG.ankleY)
        bends = []
        meshes = []
        for role, geometry in entries(made.parts):
            if role == "lining" and not over:
                continue  # out of sight inside the trousers
            geometry.translate(0, -_figures.RIG.ankleY, WORN_LAST.heel)
            mesh = K.solid(K.mesh(leg.end, geometry, cloth if role == "sock" else js_at(m, role)))
            mesh.name = f"{text(figure.name)}.{"L" if side == "left" else "R"}.shoe.{text(role)}"
            assign(mesh.userData, Obj(nxDynamicGeometry=True, nxDynamicVertices=True, nxNoBake=True, nxFootwear=side))
            ankleRange = [-0.028, 0.032] if get(k, "shaft") else [-0.012,
                0.012] if role == "sock" or role == "skin" else None
            bends.append(createBend(mesh, ankleRange))
            meshes.append(mesh)
        return Obj(leg=leg, bends=bends, meshes=meshes, up=math.nan, ax=0, az=0, lean=math.nan)
    feet = [fn(v) for v in figure.legs]

    shin = T.Vector3()
    back = T.Quaternion()

    def bend(*_):
        for i in range(len(feet)):
            f = feet[i]
            up = -f.leg.toePivot.rotation.x
            shin.subVectors(f.leg.mid,
                f.leg.end.position).applyQuaternion(back.copy(f.leg.end.quaternion).invert()).normalize()
            level = math.hypot(shin.x, shin.z)
            lean = math.atan2(level, shin.y) if level > 1e-6 else 0
            ax, az = take([div(shin.z, level), div(-shin.x, level)] if lean else [1, 0], 2)
            if up == f.up and lean == f.lean and ax == f.ax and az == f.az:
                continue
            assign(f, Obj(up=up, ax=ax, az=az, lean=lean))
            for j in irange(length(f.bends)):
                f.bends[j](up, ax, az, lean)

    applyPose = figure.applyPose
    def applyPoseAndBendShoes_2(pose, *_):
        result = applyPose(pose)
        bend()
        return result
    figure.applyPose = applyPoseAndBendShoes_2
    bend()
    legCut = legCutFor(height - _figures.RIG.ankleY) if over else None
    if legCut:
        undefined if nil(figure.garments) else figure.garments.recutLegs(legCut)
    figure.footwear = freeze_data(Obj(kind=kind, heel=heel * SCALE, height=height, over=over, legCut=legCut,
        meshes=freeze_data([freeze_data(f.meshes) for f in feet])))
    return figure.footwear

