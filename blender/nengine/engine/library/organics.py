# SPDX-License-Identifier: MIT
# Translated from src/library/organics.js. Do not edit.
"""NEngine Procedural Organics & Living Natural Motion Catalog (1:1 Metres)

Frame-pure, seek-safe, closed-manifold living botanical, fluid, fire, atmospheric,
textile, and wildlife models sculpted in an architectural-atelier aesthetic:

  1. `createBotanicalTree`         — Multi-species sculpted tree (`oak`, `cypress`,
                                     `olive`, `weeping_willow`) with Sousa 3-tier
                                     length-preserving `evalWindGust` sway
  2. `createPottedBotanical`       — Grounded terracotta/stone planter (`olive`, `fern`,
                                     `ficus`, `bonsai`) compatible with `placePropSafely`
  3. `createReedCluster`           — Articulated waterside reed/grass tuft with
                                     phase-staggered travelling `evalWindGust` wave
  4. `createWaterRippleSurface`    — Watertight basin/channel water volume with
                                     concentric ripple rings & travelling wave crests
  5. `createLivingFlameAndEmbers`  — Layered sculptural flame & buoyant curl-drifting
                                     embers (`brazier`, `hearth`, `oil_lamp`) with
                                     smooth coal-bed emergence and hood extinction
  6. `createSunbeamDustMotes`      — Bounded volumetric sunbeam frustum with smooth
                                     curl-drifting dust motes (zero boundary pop)
  7. `createLinenCurtain`          — Double-walled closed-manifold draped linen panel
                                     on a brass rod with Float32 dirty-checked billow
  8. `createTwilightFlyers`        — Articulated flapping silhouette birds & moths on
                                     smooth orbital / figure-8 paths with curvature banking
  9. `ORGANICS_CATALOG`            — Frozen catalog manifest exporting all 8 factories

Every solid is a closed outward two-manifold (`auditManifolds`: 0 open, 0 inverted),
every animated/dynamic child mesh carries `userData.nxNoBake = true`, and every
`setTime` / `setWind` setter is strictly stateless and bit-exact across seek orders.
"""
import math
from ..js import (Float32Array, Obj, RangeError, at, default, div, fields, freeze_data, fround, get, irange, iround,
    is_finite, is_object, join, length as js_length, nil, number, power, put, rem, text, truthy, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, ease, glide, hash01, pi, tau, sin, cos)
from ..kinematics.index import evalWindGust, evalCurlSteam
from ..kinematics.water_waves import evalRing, waveOmega
from ..validation.spatial_tags import tagProp, tagFurniture
from ..core.emitter_tags import paintGlow, tagEmitter
from ..core.light_sources import LIGHT_SOURCES
from .common import (uid, seat, solidBox, solidSpan, expose)

MIN_SCALE = 0.01
DEFAULT_WIND_DIR = freeze_data([0.85, 0, 0.52])

# ── Shared helpers & watertight procedural geometry builders ─────────────────
def normalizeWindDir(windDir, out, opts=undefined):
    opts = default(opts, Obj())
    strict = opts.strict
    if strict is undefined:
        strict = False
    wx = DEFAULT_WIND_DIR[0]
    wz = DEFAULT_WIND_DIR[2]
    if isinstance(windDir, list) and len(windDir) >= 3:
        if is_finite(windDir[0]) and is_finite(windDir[2]):
            wx = windDir[0]
            wz = windDir[2]
        elif strict:
            raise RangeError("setWind: windDir components must be finite")
    elif truthy(windDir) and is_object(windDir):
        if is_finite(get(windDir, "x")) and is_finite(get(windDir, "z")):
            wx = get(windDir, "x")
            wz = get(windDir, "z")
        elif strict:
            raise RangeError("setWind: windDir components must be finite")
    len_ = math.hypot(wx, wz)
    if len_ > 1e-6:
        out[0] = wx / len_
        out[1] = 0
        out[2] = wz / len_
    else:
        out[0] = DEFAULT_WIND_DIR[0]
        out[1] = 0
        out[2] = DEFAULT_WIND_DIR[2]
    return out

def makeGustScratch():
    return Obj(gustEnvelope=0, trunkDeflection=0, branchDeflection=0, leafFlutter=0, frequencies=[0, 0, 0],
        rawDisplacement=[0, 0, 0], localPosition=[0, 0, 0], displacement=[0, 0, 0], preservedLength=0)

def makeSteamScratch():
    return Obj(velocity=[0, 0, 0], displacement=[0, 0, 0], position=[0, 0, 0], alpha=1, boundaryRamp=1)

def markAnimatedMesh(mesh, opts=undefined):
    dynamicVertices, noCollide, noShadow, atmospheric = fields(opts, dynamicVertices=False, noCollide=False,
        noShadow=False, atmospheric=False)
    mesh.userData.nxNoBake = True
    mesh.userData.nxSolid = True
    if dynamicVertices:
        mesh.userData.nxDynamicVertices = True
        mesh.userData.nxDynamicGeometry = True
        mesh.frustumCulled = False
    if noCollide:
        mesh.userData.nxNoCollide = True
    if noShadow:
        mesh.userData.nxNoShadow = True
        mesh.castShadow = False
        mesh.receiveShadow = False
    if atmospheric:
        mesh.userData.nxNoOcclude = True
        mesh.userData.nxNoFrame = True
        mesh.userData.nxNoCollide = True
        mesh.userData.nxNoShadow = True
        mesh.castShadow = False
        mesh.receiveShadow = False
    return mesh

def cloneFoliage(m, hex, name, roughness=0.92):
    mat = m.foliage.clone()
    mat.color.set(hex)
    mat.roughness = roughness
    mat.metalness = 0
    mat.name = name
    return mat

def cloneBark(m, hex, name, roughness=0.9):
    mat = m.bark.clone()
    mat.color.set(hex)
    mat.roughness = roughness
    mat.metalness = 0
    mat.name = name
    return mat

def createTaperedTubeGeo(K, points, radiusFnOrPair, radialSegs=8, tubularSegs=12, fallbackRadius=0.01):
    """Watertight closed-manifold tapered tube along a 3D Catmull-Rom curve using
    twist-free Bishop parallel-transport frames and flat pole-capped ends.
    """
    pts = [T.Vector3(p[0], p[1], p[2]) for p in points]
    curve = T.CatmullRomCurve3(pts, False)
    segsT = max(2, iround(tubularSegs))
    segsR = max(5, iround(radialSegs))

    evalRadius = radiusFnOrPair if callable(radiusFnOrPair) else (lambda u=undefined, *_: lerp(radiusFnOrPair[0],
        radiusFnOrPair[1], u)) if isinstance(radiusFnOrPair, list) else (lambda *_: got
        if truthy(got := number(radiusFnOrPair)) else fallbackRadius)

    rings = segsT + 1
    vertCount = rings * segsR + 2
    positions = Float32Array(vertCount * 3)
    uvs = Float32Array(vertCount * 2)

    tanPrev = T.Vector3()
    tanCurr = T.Vector3()
    norm = T.Vector3()
    binorm = T.Vector3()
    qRot = T.Quaternion()
    p = T.Vector3()
    vTmp = T.Vector3()

    for i in range(rings):
        u = div(i, segsT)
        curve.getPointAt(u, p)
        curve.getTangentAt(u, tanCurr).normalize()

        if i == 0:
            if abs(tanCurr.y) < 0.9:
                vTmp.set(0, 1, 0)
            else:
                vTmp.set(1, 0, 0)
            norm.copy(vTmp).addScaledVector(tanCurr, -vTmp.dot(tanCurr)).normalize()
            binorm.crossVectors(tanCurr, norm).normalize()
        else:
            dot = clamp(tanPrev.dot(tanCurr), -1, 1)
            if dot < -0.999:
                if abs(tanCurr.y) < 0.9:
                    vTmp.set(0, 1, 0)
                else:
                    vTmp.set(1, 0, 0)
                norm.copy(vTmp).addScaledVector(tanCurr, -vTmp.dot(tanCurr)).normalize()
            else:
                qRot.setFromUnitVectors(tanPrev, tanCurr)
                norm.applyQuaternion(qRot)
                norm.addScaledVector(tanCurr, -norm.dot(tanCurr)).normalize()
            binorm.crossVectors(tanCurr, norm).normalize()
        tanPrev.copy(tanCurr)

        r = max(0.0005, evalRadius(u))
        for j in range(segsR):
            a = div(j, segsR) * tau
            ca = cos(a)
            sa = sin(a)
            vi = i * segsR + j
            positions[vi * 3] = p.x + (norm.x * ca + binorm.x * sa) * r
            positions[vi * 3 + 1] = p.y + (norm.y * ca + binorm.y * sa) * r
            positions[vi * 3 + 2] = p.z + (norm.z * ca + binorm.z * sa) * r
            uvs[vi * 2] = j / segsR
            uvs[vi * 2 + 1] = u

    startCenter = rings * segsR
    endCenter = startCenter + 1
    curve.getPointAt(0, p)
    positions[startCenter * 3] = p.x
    positions[startCenter * 3 + 1] = p.y
    positions[startCenter * 3 + 2] = p.z
    uvs[startCenter * 2] = 0.5
    uvs[startCenter * 2 + 1] = 0

    curve.getPointAt(1, p)
    positions[endCenter * 3] = p.x
    positions[endCenter * 3 + 1] = p.y
    positions[endCenter * 3 + 2] = p.z
    uvs[endCenter * 2] = 0.5
    uvs[endCenter * 2 + 1] = 1

    indices = []
    for i in range(segsT):
        r0 = i * segsR
        r1 = (i + 1) * segsR
        for j in range(segsR):
            jn = (j + 1) % segsR
            a = r0 + j
            b = r0 + jn
            c = r1 + j
            d = r1 + jn
            indices.extend([a, b, d, a, d, c])
    # Start cap (ring 0)
    for j in range(segsR):
        jn = (j + 1) % segsR
        indices.extend([startCenter, jn, j])
    # End cap (last ring)
    lastRing = segsT * segsR
    for j in range(segsR):
        jn = (j + 1) % segsR
        indices.extend([endCenter, lastRing + j, lastRing + jn])

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(positions, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)
    K.ensureOutward(geo)
    geo.computeVertexNormals()
    return geo

def createSculptedBladeGeo(K, opts=undefined):
    """Watertight lenticular sculpted leaf, reed blade, or wing airfoil geometry.
    Topologically a 4-sided closed spindle (base pole + 4-vertex diamond cross-sections
    + tip pole), guaranteeing zero open/non-manifold edges and strictly positive volume.
    """
    length, width, thickness, arch, cup, sweep, segsL, axis, droop, profileFn = fields(opts, length=0.08, width=0.028,
        thickness=0.0024, arch=0.012, cup=0.0018, sweep=0, segsL=5, axis="z", droop=0.45, profileFn=None)
    nSeg = max(3, iround(segsL))
    midRings = nSeg - 1
    vertCount = 2 + midRings * 4
    positions = Float32Array(vertCount * 3)
    uvs = Float32Array(vertCount * 2)

    evalWidth = profileFn or (lambda u=undefined, *_: power(sin(pi * clamp(u, 0.02, 0.98)), 0.78))

    def spineAt(u):
        along = u * length
        bend = arch * sin(pi * u * 0.85) - arch * droop * u * u
        lat = sweep * u * u
        if axis == "y":
            return [lat, along, bend]
        if axis == "x":
            return [along, bend, lat]
        return [lat, bend, along]

    # Base pole (vertex 0)
    p0 = spineAt(0)
    positions[0] = p0[0]
    positions[1] = p0[1]
    positions[2] = p0[2]
    uvs[0] = 0.5
    uvs[1] = 0

    # Intermediate 4-vertex diamond rings (Left, Top-Midrib, Right, Bottom-Keel)
    for i in range(1, midRings + 1):
        u = div(i, nSeg)
        c = spineAt(u)
        prev = spineAt(max(0, u - 0.02))
        next_ = spineAt(min(1, u + 0.02))
        tx = next_[0] - prev[0]
        ty = next_[1] - prev[1]
        tz = next_[2] - prev[2]
        tLen = got if truthy(got := math.hypot(tx, ty, tz)) else 1
        tx /= tLen
        ty /= tLen
        tz /= tLen

        # Cross-section basis: side (width axis) and normal (thickness axis)
        sx = sy = sz = undefined
        if axis == "x":
            # Blade extends along +X, width along Z, thickness along Y
            sx = 0
            sy = 0
            sz = 1
        else:
            # Blade extends along +Z or +Y, width along X
            sx = 1
            sy = 0
            sz = 0
        # Orthogonalize side against tangent
        ds = sx * tx + sy * ty + sz * tz
        sx -= ds * tx
        sy -= ds * ty
        sz -= ds * tz
        sLen = got_2 if truthy(got_2 := math.hypot(sx, sy, sz)) else 1
        sx /= sLen
        sy /= sLen
        sz /= sLen

        # Thickness normal = tangent x side
        nx = ty * sz - tz * sy
        ny = tz * sx - tx * sz
        nz = tx * sy - ty * sx
        nLen = got_3 if truthy(got_3 := math.hypot(nx, ny, nz)) else 1
        nx /= nLen
        ny /= nLen
        nz /= nLen

        hw = max(0.0007, width * 0.5 * evalWidth(u))
        ht = max(0.00045, thickness * 0.5 * (0.45 + 0.55 * sin(pi * u)))
        cupLift = cup * sin(pi * u)

        base = 1 + (i - 1) * 4
        # 0: Left margin (-side + slight cup along +normal)
        positions[base * 3] = c[0] - sx * hw + nx * cupLift
        positions[base * 3 + 1] = c[1] - sy * hw + ny * cupLift
        positions[base * 3 + 2] = c[2] - sz * hw + nz * cupLift
        uvs[base * 2] = 0
        uvs[base * 2 + 1] = u

        # 1: Top midrib (+normal * ht)
        positions[(base + 1) * 3] = c[0] + nx * ht
        positions[(base + 1) * 3 + 1] = c[1] + ny * ht
        positions[(base + 1) * 3 + 2] = c[2] + nz * ht
        uvs[(base + 1) * 2] = 0.5
        uvs[(base + 1) * 2 + 1] = u

        # 2: Right margin (+side + slight cup along +normal)
        positions[(base + 2) * 3] = c[0] + sx * hw + nx * cupLift
        positions[(base + 2) * 3 + 1] = c[1] + sy * hw + ny * cupLift
        positions[(base + 2) * 3 + 2] = c[2] + sz * hw + nz * cupLift
        uvs[(base + 2) * 2] = 1
        uvs[(base + 2) * 2 + 1] = u

        # 3: Bottom keel (-normal * ht)
        positions[(base + 3) * 3] = c[0] - nx * ht
        positions[(base + 3) * 3 + 1] = c[1] - ny * ht
        positions[(base + 3) * 3 + 2] = c[2] - nz * ht
        uvs[(base + 3) * 2] = 0.5
        uvs[(base + 3) * 2 + 1] = u

    # Tip pole (last vertex)
    tipIdx = vertCount - 1
    pEnd = spineAt(1)
    positions[tipIdx * 3] = pEnd[0]
    positions[tipIdx * 3 + 1] = pEnd[1]
    positions[tipIdx * 3 + 2] = pEnd[2]
    uvs[tipIdx * 2] = 0.5
    uvs[tipIdx * 2 + 1] = 1

    indices = []
    # Base cone (vertex 0 to ring 0 = indices 1..4)
    for j in range(4):
        jn = (j + 1) % 4
        indices.extend([0, 1 + jn, 1 + j])
    # Intermediate ring quads
    for i in range(midRings - 1):
        r0 = 1 + i * 4
        r1 = r0 + 4
        for j in range(4):
            jn = (j + 1) % 4
            indices.extend([r0 + j, r0 + jn, r1 + jn, r0 + j, r1 + jn, r1 + j])
    # Tip cone (last ring to tipIdx)
    lastR = 1 + (midRings - 1) * 4
    for j in range(4):
        jn = (j + 1) % 4
        indices.extend([tipIdx, lastR + j, lastR + jn])

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(positions, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)
    K.ensureOutward(geo)
    geo.computeVertexNormals()
    return geo

def buildClosedGridGeometry(segsU, segsV):
    """Watertight double-walled closed grid topology (front/top grid + back/bottom grid +
    4 stitched perimeter walls). Used for animated water volumes and draped linen curtains.
    """
    cols = segsU + 1
    rows = segsV + 1
    sideVerts = cols * rows
    totalVerts = sideVerts * 2
    positions = Float32Array(totalVerts * 3)
    uvs = Float32Array(totalVerts * 2)

    for iv in irange(0, segsV, last=True):
        v = div(iv, segsV)
        for iu in irange(0, segsU, last=True):
            u = div(iu, segsU)
            f = iv * cols + iu
            b = sideVerts + f
            uvs[f * 2] = u
            uvs[f * 2 + 1] = v
            uvs[b * 2] = u
            uvs[b * 2 + 1] = v

    indices = []
    # Front/Top faces (outward along e_v x e_u) & Back/Bottom faces (opposite)
    for iv in irange(segsV):
        for iu in irange(segsU):
            a = iv * cols + iu
            b = a + 1
            c = a + cols
            d = c + 1
            indices.extend([a, c, d, a, d, b])

            A = sideVerts + a
            B = sideVerts + b
            C = sideVerts + c
            D = sideVerts + d
            indices.extend([A, D, C, A, B, D])
    # Top rim (iv = 0) & Bottom rim (iv = segsV)
    for iu in irange(segsU):
        a = iu
        b = iu + 1
        indices.extend([a, b, sideVerts + b, a, sideVerts + b, sideVerts + a])

        c = segsV * cols + iu
        d = c + 1
        indices.extend([d, c, sideVerts + c, d, sideVerts + c, sideVerts + d])
    # Left rim (iu = 0) & Right rim (iu = segsU)
    for iv in irange(segsV):
        a = iv * cols
        c = (iv + 1) * cols
        indices.extend([c, a, sideVerts + a, c, sideVerts + a, sideVerts + c])

        b = iv * cols + segsU
        d = (iv + 1) * cols + segsU
        indices.extend([b, d, sideVerts + d, b, sideVerts + d, sideVerts + b])

    geo = T.BufferGeometry()
    posAttr = T.Float32BufferAttribute(positions, 3)
    geo.setAttribute("position", posAttr)
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(indices)
    return Obj(geo=geo, posAttr=posAttr, cols=cols, rows=rows, sideVerts=sideVerts)

def createTeardropMesh(K, parent, material, rx, ry, rz, segs=16):
    """Sculpted teardrop flame lathe profile (closed on axis at y = 0 and y = height)."""
    profile = [[0, 0], [rx * 0.52, ry * 0.05], [rx * 0.92, ry * 0.16], [rx * 1.0, ry * 0.30], [rx * 0.86, ry * 0.48],
        [rx * 0.56, ry * 0.68], [rx * 0.28, ry * 0.84], [rx * 0.09, ry * 0.95], [0, ry]]
    m = K.lathe(parent, material, profile, 0, 0, 0, segs)
    if abs(rz - rx) > 1e-6 and rx > 1e-6:
        m.geometry.scale(1, 1, rz / rx)
    return m

# ── 1. Multi-Species Botanical Tree ──────────────────────────────────────────
TREE_SPECIES = freeze_data(Obj(oak=Obj(spreadRatio=0.42, trunkBaseR=0.052, trunkTopR=0.022, forkFrac=0.44,
    trunkTopFrac=0.64, barkHex="#6E6256", foliageDeep="#7C8C74", foliageMid="#98A88E", foliageLit="#B8C6AC",
    swayScale=1.0), cypress=Obj(spreadRatio=0.16, trunkBaseR=0.032, trunkTopR=0.008, forkFrac=0.24, trunkTopFrac=0.86,
    barkHex="#5E5348", foliageDeep="#5C6F5B", foliageMid="#738770", foliageLit="#8EA288", swayScale=0.85),
    olive=Obj(spreadRatio=0.40, trunkBaseR=0.056, trunkTopR=0.024, forkFrac=0.38, trunkTopFrac=0.58, barkHex="#847B6E",
    foliageDeep="#9EAB9B", foliageMid="#B7C4B4", foliageLit="#CFD9CA", swayScale=0.92),
    weeping_willow=Obj(spreadRatio=0.46, trunkBaseR=0.050, trunkTopR=0.021, forkFrac=0.42, trunkTopFrac=0.66,
    barkHex="#6A5E50", foliageDeep="#84967D", foliageMid="#A0B196", foliageLit="#BAC9AE", swayScale=1.18)))

def createBotanicalTree(K, parent, opts=undefined, *_):
    """Multi-species sculpted architectural tree (`species: 'oak' | 'cypress' | 'olive' | 'weeping_willow'`)
    with tapered gnarled trunk, forked primary & secondary limbs, layered organic canopy lobes,
    optional stone planter or root flare, and Sousa 3-tier length-preserving `evalWindGust` sway.
    """
    if opts is undefined:
        opts = Obj()
    speciesKey = opts.species if at(TREE_SPECIES, opts.species) else "oak"
    spec = TREE_SPECIES[speciesKey]
    height = max(1.2, default(opts.height, 3.2))
    spread = max(0.28, height * spec.spreadRatio if nil(opts.spread) else opts.spread)
    seed = default(opts.seed, 1)
    planter = opts.planter is not False
    name = uid("BotanicalTree", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    barkMat = cloneBark(m, spec.barkHex, f"bark.{text(speciesKey)}")
    folDeep = cloneFoliage(m, spec.foliageDeep, f"foliageDeep.{text(speciesKey)}")
    folMid = cloneFoliage(m, spec.foliageMid, f"foliageMid.{text(speciesKey)}")
    folLit = cloneFoliage(m, spec.foliageLit, f"foliageLit.{text(speciesKey)}")

    baseR = clamp(height * spec.trunkBaseR, 0.065, 0.22)
    topR = clamp(height * spec.trunkTopR, 0.018, 0.085)
    planterR = max(0.32, baseR * 2.5)
    baseY = 0.14 if planter else 0

    if planter:
        K.lathe(g, m.ashlar, [[0, 0], [planterR, 0], [planterR + 0.014, 0.04], [planterR - 0.008, 0.115],
            [planterR - 0.045, 0.155], [planterR - 0.082, 0.155], [planterR - 0.09, 0.125], [0, 0.125]], 0, 0, 0,
            24).name = f"{text(name)}.planter"
        K.cylOn(g, m.recess, 0, 0.12, 0, planterR - 0.092, 0.024, 20).name = f"{text(name)}.soil"
    else:
        # Grounded flared root collar + 4 sculpted surface root spurs flush at y = 0.
        K.lathe(g, barkMat, [[0, 0], [baseR * 1.48, 0], [baseR * 1.32, 0.035], [baseR * 1.08, 0.11], [baseR * 0.96,
            0.22], [0, 0.24]], 0, 0, 0, 14).name = f"{text(name)}.rootFlare"
        rootCount = 3 if speciesKey == "cypress" else 4
        for i in range(rootCount):
            az = i * tau / rootCount + hash01(seed, 3 + i) * 0.45
            reach = baseR * (1.85 + 0.35 * hash01(seed, 9 + i))
            rootGeo = createTaperedTubeGeo(K, [[cos(az) * baseR * 0.45, 0.18, sin(az) * baseR * 0.45],
                [cos(az) * reach * 0.62, 0.06, sin(az) * reach * 0.62], [cos(az) * reach, 0.016, sin(az) * reach]],
                [baseR * 0.34, 0.016], 7, 8)
            K.solid(K.mesh(g, rootGeo, barkMat)).name = f"{text(name)}.root.{i}"

    # Sculpted gnarled tapering trunk spine.
    gnarl = 0.11 if speciesKey == "olive" else 0.016 if speciesKey == "cypress" else 0.055
    leanX = (hash01(seed, 11) - 0.5) * gnarl * height
    leanZ = (hash01(seed, 17) - 0.5) * gnarl * height
    twistX = (hash01(seed, 23) - 0.5) * gnarl * height * 0.85
    twistZ = (hash01(seed, 27) - 0.5) * gnarl * height * 0.85
    forkY = baseY + height * spec.forkFrac
    trunkTopY = baseY + height * spec.trunkTopFrac

    trunkPts = [[0, baseY, 0], [twistX * 0.45, baseY + height * 0.15, twistZ * 0.45], [leanX * 0.55 - twistX * 0.35,
        baseY + height * 0.32, leanZ * 0.55 - twistZ * 0.35], [leanX * 0.85, forkY, leanZ * 0.85], [leanX, trunkTopY,
        leanZ]]
    trunkGeo = createTaperedTubeGeo(K, trunkPts, lambda u=undefined, *_: lerp(baseR * 1.12, topR, power(u,
        0.72)) * (1 + 0.06 * sin(u * pi * 3)), 12, 14)
    K.solid(K.mesh(g, trunkGeo, barkMat)).name = f"{text(name)}.trunk"

    crown = K.dynamic(g, f"{text(name)}.crown", 0, 0, 0)
    clusters = []
    azBase = hash01(seed, 31) * tau

    if speciesKey == "cypress":
        # Tall columnar Mediterranean cypress with ascending inner branches and tiered spire lobes.
        tiers = 9
        for i in range(tiers):
            u = div(i, tiers - 1)
            yPos = baseY + height * lerp(0.24, 0.93, u)
            env = power(sin(pi * clamp(u * 0.92 + 0.06, 0.04, 0.98)), 0.72) * (1 - 0.35 * u)
            tierR = max(0.08, spread * (0.42 + 0.62 * env))
            lobes = 3 if i < tiers - 2 else 1

            for j in range(lobes):
                az = azBase + i * 2.39996 + j * tau / lobes
                offR = 0 if lobes == 1 else tierR * 0.34
                cx = leanX * u + cos(az) * offR
                cz = leanZ * u + sin(az) * offR

                if i % 2 == 0 and lobes > 1:
                    bGeo = createTaperedTubeGeo(K, [[leanX * u * 0.8, yPos - 0.14, leanZ * u * 0.8], [cx * 0.75,
                        yPos - 0.03, cz * 0.75]], [topR * 0.72, topR * 0.32], 6, 6)
                    K.solid(K.mesh(g, bGeo, barkMat)).name = f"{text(name)}.branch.{i}.{j}"

                pad = K.dynamic(crown, f"{text(name)}.spire.{i}.{j}", cx, yPos, cz)
                mat = folDeep if i < 3 else folMid if i < 6 else folLit
                rx = tierR * (0.62 if lobes == 1 else 0.72)
                ry = height * lerp(0.115, 0.085, u)
                rz = rx * (0.9 + 0.18 * hash01(seed, 40 + i * 7 + j))
                lobe = markAnimatedMesh(K.egg(pad, mat, 0, 0, 0, rx, ry, rz, 14))
                lobe.rotation.set(0.06 * sin(az), az, -0.06 * cos(az))
                lobe.name = f"{text(name)}.spireLobe.{i}.{j}"
                clusters.append(Obj(node=pad, home=[cx, yPos, cz], seed=seed * 13 + i * 3.1 + j * 1.9, pendulum=False))
    else:
        # Broad architectural branching crowns: oak, olive, and weeping_willow.
        branchCount = 4 if speciesKey == "olive" else 5
        for i in range(branchCount):
            az = azBase + i * 2.399963 + (hash01(seed, 41 + i) - 0.5) * 0.32
            ca = cos(az)
            sa = sin(az)
            uTier = div(i, max(1, branchCount - 1))
            yStart = lerp(forkY - height * 0.04, trunkTopY - height * 0.03, uTier)
            reach = spread * lerp(0.88, 0.56, uTier) * (0.92 + 0.18 * hash01(seed, 53 + i))
            tipX = leanX + ca * reach
            tipY = baseY + height * lerp(0.66 if speciesKey == "olive" else 0.68, 0.85, uTier)
            tipZ = leanZ + sa * reach
            midX = lerp(leanX * 0.85, tipX, 0.52)
            midY = max(yStart, tipY) + height * 0.07 if speciesKey == "weeping_willow" else lerp(yStart, tipY, 0.44)
            midZ = lerp(leanZ * 0.85, tipZ, 0.52)

            brR0 = baseR * lerp(0.42, 0.28, uTier)
            brR1 = brR0 * 0.42
            bGeo = createTaperedTubeGeo(K, [[leanX * 0.85 + ca * topR * 0.4, yStart, leanZ * 0.85 + sa * topR * 0.4],
                [midX, midY, midZ], [tipX * 0.94, tipY - 0.03, tipZ * 0.94]], [brR0, brR1], 8, 10)
            K.solid(K.mesh(g, bGeo, barkMat)).name = f"{text(name)}.branch.{i}"

            # Secondary forked bough
            subAz = az + (0.64 if i % 2 == 0 else -0.64)
            subReach = reach * 0.78
            subX = leanX + cos(subAz) * subReach
            subY = tipY + height * (0.02 if speciesKey == "weeping_willow" else 0.065)
            subZ = leanZ + sin(subAz) * subReach
            subGeo = createTaperedTubeGeo(K, [[midX, midY, midZ], [lerp(midX, subX, 0.55), lerp(midY, subY, 0.58),
                lerp(midZ, subZ, 0.55)], [subX * 0.95, subY - 0.025, subZ * 0.95]], [brR0 * 0.62, brR1 * 0.58], 7, 8)
            K.solid(K.mesh(g, subGeo, barkMat)).name = f"{text(name)}.subBranch.{i}"

            # Primary foliage pad + satellite counter-lobe
            pad = K.dynamic(crown, f"{text(name)}.foliagePad.{i}", tipX, tipY, tipZ)
            padMat = folDeep if i < 2 else folMid if i < 4 else folLit
            flatRy = 0.16 if speciesKey == "olive" else 0.21 if speciesKey == "weeping_willow" else 0.20
            lobeRx = spread * lerp(0.42, 0.34, uTier)
            lobeRy = spread * flatRy
            lobeRz = lobeRx * 0.88

            mainLobe = markAnimatedMesh(K.egg(pad, padMat, 0, 0, 0, lobeRx, lobeRy, lobeRz, 14))
            mainLobe.rotation.set((hash01(seed, 61 + i) - 0.5) * 0.16, az, (hash01(seed, 71 + i) - 0.5) * 0.16)
            mainLobe.name = f"{text(name)}.leafPad.{i}"

            wingLobe = markAnimatedMesh(K.egg(pad, folMid if i < 2 else folLit, ca * spread * 0.16, spread * 0.065,
                sa * spread * 0.16, lobeRx * 0.65, lobeRy * 0.72, lobeRz * 0.64, 12))
            wingLobe.name = f"{text(name)}.leafWing.{i}"

            clusters.append(Obj(node=pad, home=[tipX, tipY, tipZ], seed=seed * 11 + i * 3.7, pendulum=False))

            # Secondary sub-branch tuft
            tuft = K.dynamic(crown, f"{text(name)}.foliageTuft.{i}", subX, subY, subZ)
            tuftMesh = markAnimatedMesh(K.egg(tuft, folLit if i % 2 else folMid, 0, 0, 0, lobeRx * 0.72, lobeRy * 0.78,
                lobeRz * 0.70, 12))
            tuftMesh.rotation.set(0.07 * (i - 2), subAz, -0.05)
            tuftMesh.name = f"{text(name)}.leafTuft.{i}"
            clusters.append(Obj(node=tuft, home=[subX, subY, subZ], seed=seed * 17 + i * 5.1 + 1.9, pendulum=False))

            # Weeping willow: drooping curtain tendrils hanging beneath each primary & secondary bough
            if speciesKey == "weeping_willow":
                drapes = 3
                for d in range(drapes):
                    dAz = az + (d - 1) * 0.42
                    dRad = reach * lerp(0.76, 1.06, div(d, max(1, drapes - 1)))
                    anchorX = leanX + cos(dAz) * dRad
                    anchorY = tipY - 0.04
                    anchorZ = leanZ + sin(dAz) * dRad
                    drapeLen = clamp(height * (0.28 + 0.12 * hash01(seed, 90 + i * 5 + d)), 0.45, max(0.5,
                        anchorY - baseY - 0.25))
                    tendrilPivot = K.dynamic(crown, f"{text(name)}.willowDrape.{i}.{d}", anchorX, anchorY, anchorZ)
                    drapeGeo = createTaperedTubeGeo(K, [[0, 0, 0], [cos(dAz) * 0.035, -drapeLen * 0.45,
                        sin(dAz) * 0.035], [cos(dAz) * 0.015, -drapeLen, sin(dAz) * 0.015]], lambda u=undefined,
                        *_: lerp(0.038, 0.011, u) * (0.85 + 0.25 * sin(pi * u)), 6, 8)
                    drapeMesh = markAnimatedMesh(K.mesh(tendrilPivot, drapeGeo, folMid if d % 2 else folLit))
                    drapeMesh.name = f"{text(name)}.willowCurtain.{i}.{d}"
                    clusters.append(Obj(node=tendrilPivot, home=[anchorX, anchorY, anchorZ],
                        seed=seed * 29 + i * 7.3 + d * 2.9, pendulum=True))

        # Upper central leader & sculpted crown apex
        apexX = leanX + cos(azBase + 1.1) * spread * 0.09
        apexY = baseY + height * 0.91
        apexZ = leanZ + sin(azBase + 1.1) * spread * 0.09
        leaderGeo = createTaperedTubeGeo(K, [[leanX, trunkTopY - 0.06, leanZ], [lerp(leanX, apexX, 0.5),
            baseY + height * 0.76, lerp(leanZ, apexZ, 0.5)], [apexX, apexY - 0.05, apexZ]], [topR * 0.85, topR * 0.36],
            7, 8)
        K.solid(K.mesh(g, leaderGeo, barkMat)).name = f"{text(name)}.leaderBranch"

        apex = K.dynamic(crown, f"{text(name)}.foliageApex", apexX, apexY, apexZ)
        markAnimatedMesh(K.egg(apex, folLit, 0, 0, 0, spread * 0.40, spread * 0.20, spread * 0.36,
            14)).name = f"{text(name)}.apexMain"
        markAnimatedMesh(K.egg(apex, folMid, -cos(azBase + 1.1) * spread * 0.14, -spread * 0.035,
            -sin(azBase + 1.1) * spread * 0.14, spread * 0.28, spread * 0.15, spread * 0.26,
            12)).name = f"{text(name)}.apexCounter"
        clusters.append(Obj(node=apex, home=[apexX, apexY, apexZ], seed=seed * 23 + 9.1, pendulum=False))

    maxH = baseY + height
    _gustOut = makeGustScratch()
    _worldAnchor = [0, 0, 0]
    _windDir = [DEFAULT_WIND_DIR[0], 0, DEFAULT_WIND_DIR[2]]

    def setWind(t, strength=undefined, windDir=undefined, *_):
        if strength is undefined:
            strength = 1
        if windDir is undefined:
            windDir = DEFAULT_WIND_DIR
        put(_worldAnchor, 0, g.position.x)
        put(_worldAnchor, 1, g.position.y)
        put(_worldAnchor, 2, g.position.z)
        field = strength if get(strength, "isWindField") else None
        s = max(0, strength if is_finite(strength) else 1) * spec.swayScale
        dir = field.heading(t, _windDir) if field else normalizeWindDir(windDir, _windDir)

        for i in range(len(clusters)):
            cl = clusters[i]
            evalWindGust(_worldAnchor, t, Obj(localPos=cl.home, maxHeight=maxH, windDir=dir, trunkAmp=0.082 * s,
                branchAmp=(0.052 if cl.pendulum else 0.034) * s, leafAmp=(0.026 if cl.pendulum else 0.015) * s,
                seed=cl.seed, field=field), _gustOut)
            cl.node.position.set(_gustOut.localPosition[0], _gustOut.localPosition[1], _gustOut.localPosition[2])
            tiltGain = 1.45 if cl.pendulum else 0.52
            tilt = (_gustOut.branchDeflection + _gustOut.leafFlutter) * tiltGain
            cl.node.rotation.set(tilt * dir[2], 0, -tilt * dir[0])

    def setTime(t, strength=undefined, windDir=undefined, *_):
        if strength is undefined:
            strength = 1
        if windDir is undefined:
            windDir = DEFAULT_WIND_DIR
        return setWind(t, strength, windDir)
    setWind(0, 1)

    footprintR = planterR if planter else baseR * 1.65
    solid = solidSpan("trunk", -footprintR, footprintR, 0, baseY + height * spec.trunkTopFrac, -footprintR, footprintR)
    tagFurniture(g, Obj(id=name, kind="botanical_tree", solids=[solid], grounded=True,
        corridorExempt=bool(opts.corridorExempt)))

    trunkTop = K.anchor(g, f"{text(name)}.trunkTop", leanX, trunkTopY, leanZ)
    return expose(g, Obj(setWind=setWind, setTime=setTime), Obj(crown=crown, trunkTop=trunkTop), Obj(species=speciesKey,
        height=height, spread=spread, seed=seed, planter=planter, clusters=len(clusters), solid=solid))

# ── 2. Potted Botanical Planter ──────────────────────────────────────────────
POTTED_SPECS = freeze_data(Obj(olive=Obj(potH=0.145, potRBase=0.062, potRRim=0.082, plantH=0.34, foliageDeep="#8E9F8B",
    foliageLit="#B8C6B2"), fern=Obj(potH=0.132, potRBase=0.066, potRRim=0.088, plantH=0.24, foliageDeep="#657C5F",
    foliageLit="#869F7B"), ficus=Obj(potH=0.155, potRBase=0.068, potRRim=0.088, plantH=0.38, foliageDeep="#566C52",
    foliageLit="#748E6D"), bonsai=Obj(potH=0.068, potRBase=0.088, potRRim=0.104, plantH=0.26, foliageDeep="#5E725A",
    foliageLit="#7E9476")))

def createPottedBotanical(K, parent, opts=undefined, *_):
    """Tabletop or floor architectural terracotta/stone planter (`kind: 'olive' | 'fern' | 'ficus' | 'bonsai'`)
    with sculpted soil mound, articulated branching stems/fronds, watertight leaf blades,
    grounded base compatible with `placePropSafely`, and gentle air-current sway via `setTime(t, breeze)`.
    """
    if opts is undefined:
        opts = Obj()
    kind = opts.kind if at(POTTED_SPECS, opts.kind) else "olive"
    spec = POTTED_SPECS[kind]
    vessel = "stone" if opts.vessel == "stone" else "terracotta"
    scale = clamp(default(opts.scale, 1), 0.45, 3.0)
    seed = default(opts.seed, 1)
    name = uid("PottedBotanical", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    def fn():
        c = m.clay.clone()
        c.color.set("#96684E")
        c.roughness = 0.84
        c.name = "terracotta"
        return c
    potMat = m.ashlar if vessel == "stone" else fn()
    def fn_2():
        s = m.recess.clone()
        s.color.set("#2A211B")
        s.roughness = 0.96
        s.name = "loamSoil"
        return s
    soilMat = fn_2()
    barkMat = cloneBark(m, "#857B6F" if kind == "olive" else "#645749", f"potBark.{text(kind)}")
    folDeep = cloneFoliage(m, spec.foliageDeep, f"potFoliageDeep.{text(kind)}", 0.88)
    folLit = cloneFoliage(m, spec.foliageLit, f"potFoliageLit.{text(kind)}", 0.86)

    potH = spec.potH * scale
    rBase = spec.potRBase * scale
    rRim = spec.potRRim * scale
    wallT = 0.011 * scale
    soilY = potH - 0.016 * scale

    # Watertight turned hollow architectural vessel resting flush at y = 0.
    K.turnHollow(g, potMat, [[0, 0], [rBase, 0], [rBase * 1.03, potH * 0.12], [lerp(rBase, rRim, 0.78), potH * 0.78],
        [rRim, potH * 0.86], [rRim * 1.03, potH * 0.94], [rRim * 1.01, potH]], [[rRim - wallT, potH], [rRim - wallT,
        potH * 0.88], [rBase - wallT * 0.9, potH * 0.14], [0, potH * 0.14]], 0, 0, 0, 24).name = f"{text(name)}.pot"

    # Sculpted organic domed soil mound seated cleanly inside the pot cavity.
    soilR = rRim - wallT * 1.04
    soilPeak = soilY + 0.014 * scale
    K.lathe(g, soilMat, [[0, potH * 0.15], [rBase - wallT * 1.05, potH * 0.15], [soilR, soilY - 0.004 * scale],
        [soilR * 0.72, soilY + 0.006 * scale], [soilR * 0.34, soilPeak - 0.002 * scale], [0, soilPeak]], 0, 0, 0,
        20).name = f"{text(name)}.soil"

    plantRoot = K.dynamic(g, f"{text(name)}.plant", 0, soilY, 0)
    stems = []

    if kind == "fern":
        frondCount = 10
        pinnaGeo = createSculptedBladeGeo(K, Obj(length=0.036 * scale, width=0.012 * scale, thickness=0.0018 * scale,
            arch=0.004 * scale, cup=0.001 * scale, segsL=4, axis="z"))

        for i in range(frondCount):
            inner = i < 4
            az = i * 2.39996 + hash01(seed, 5 + i) * 0.25
            fLen = (0.145 if inner else 0.195) * scale * (0.9 + 0.18 * hash01(seed, 21 + i))
            tilt = 0.42 if inner else 0.78
            pivot = K.dynamic(plantRoot, f"{text(name)}.frond.{i}", cos(az) * 0.008 * scale, 0.006 * scale,
                sin(az) * 0.008 * scale)
            pivot.rotation.order = "YXZ"
            pivot.rotation.y = az
            pivot.rotation.x = tilt

            # Arched central rachis stem
            rachisGeo = createTaperedTubeGeo(K, [[0, 0, 0], [0, fLen * 0.52, fLen * 0.14], [0, fLen * 0.88,
                fLen * 0.40], [0, fLen * 0.96, fLen * 0.62]], [0.0032 * scale, 0.0011 * scale], 5, 8)
            markAnimatedMesh(K.mesh(pivot, rachisGeo, folDeep)).name = f"{text(name)}.rachis.{i}"

            # Paired opposite pinnae leaf blades tapering toward frond tip
            pairs = 5
            for p in range(pairs):
                u = lerp(0.24, 0.86, div(p, pairs - 1))
                yS = fLen * (u * 0.94)
                zS = fLen * (0.58 * u * u)
                pScale = lerp(0.95, 0.45, div(p, pairs - 1))
                for side in [-1, 1]:
                    leaf = markAnimatedMesh(K.mesh(pivot, pinnaGeo, folLit if p > 2 else folDeep, side * 0.002 * scale,
                        yS, zS))
                    leaf.scale.setScalar(pScale)
                    leaf.rotation.set(0.18 + u * 0.35, side * (pi * 0.42), side * -0.15)
                    leaf.name = f"{text(name)}.pinna.{i}.{p}.{"R" if side > 0 else "L"}"
            stems.append(Obj(node=pivot, baseRx=tilt, baseRy=az, baseRz=0, amp=0.045 if inner else 0.07,
                seed=seed * 11 + i * 2.7))
    elif kind == "bonsai":
        # Gnarled miniature driftwood-style S-curve trunk + surface roots + 3 sculpted foliage clouds.
        h = spec.plantH * scale
        trunkPts = [[0, 0, 0], [0.022 * scale, h * 0.28, 0.012 * scale], [-0.024 * scale, h * 0.58, -0.010 * scale],
            [0.010 * scale, h * 0.84, 0.006 * scale]]
        trunkGeo = createTaperedTubeGeo(K, trunkPts, [0.017 * scale, 0.006 * scale], 8, 10)
        markAnimatedMesh(K.mesh(plantRoot, trunkGeo, barkMat)).name = f"{text(name)}.trunk"

        for r in range(3):
            az = r * tau / 3 + 0.4
            rGeo = createTaperedTubeGeo(K, [[cos(az) * 0.010 * scale, 0.014 * scale, sin(az) * 0.010 * scale],
                [cos(az) * 0.048 * scale, 0.006 * scale, sin(az) * 0.048 * scale]], [0.0065 * scale, 0.0022 * scale], 5,
                5)
            markAnimatedMesh(K.mesh(plantRoot, rGeo, barkMat)).name = f"{text(name)}.nebari.{r}"

        padSpecs = [Obj(pos=[0.075 * scale, h * 0.48, 0.028 * scale], src=trunkPts[1], rx=0.068 * scale,
            ry=0.024 * scale, rz=0.056 * scale, mat=folDeep), Obj(pos=[-0.078 * scale, h * 0.68, -0.022 * scale],
            src=trunkPts[2], rx=0.064 * scale, ry=0.023 * scale, rz=0.052 * scale, mat=folDeep), Obj(pos=[0.012 * scale,
            h * 0.90, 0.008 * scale], src=trunkPts[3], rx=0.072 * scale, ry=0.028 * scale, rz=0.062 * scale,
            mat=folLit)]
        for i, ps in enumerate(padSpecs):
            limbGeo = createTaperedTubeGeo(K, [ps.src, ps.pos], [0.0075 * scale, 0.0032 * scale], 6, 6)
            markAnimatedMesh(K.mesh(plantRoot, limbGeo, barkMat)).name = f"{text(name)}.bough.{text(i)}"

            pivot = K.dynamic(plantRoot, f"{text(name)}.cloud.{text(i)}", ps.pos[0], ps.pos[1], ps.pos[2])
            markAnimatedMesh(K.egg(pivot, ps.mat, 0, 0.006 * scale, 0, ps.rx, ps.ry, ps.rz,
                14)).name = f"{text(name)}.pad.{text(i)}"
            markAnimatedMesh(K.egg(pivot, folLit, ps.rx * 0.25, ps.ry * 0.55, -ps.rz * 0.15, ps.rx * 0.58, ps.ry * 0.62,
                ps.rz * 0.56, 12)).name = f"{text(name)}.padTop.{text(i)}"
            stems.append(Obj(node=pivot, baseRx=0, baseRy=0, baseRz=0, amp=0.032, seed=seed * 17 + i * 4.3))
    else:
        # 'olive' or 'ficus': articulated woody stem forking into branching shoots with watertight leaf blades.
        isOlive = kind == "olive"
        h = spec.plantH * scale
        leafGeo = createSculptedBladeGeo(K, Obj(length=(0.044 if isOlive else 0.066) * scale,
            width=(0.013 if isOlive else 0.036) * scale, thickness=(0.0020 if isOlive else 0.0026) * scale,
            arch=(0.006 if isOlive else 0.011) * scale, cup=(0.0014 if isOlive else 0.0028) * scale, segsL=5, axis="z"))

        mainTrunkGeo = createTaperedTubeGeo(K, [[0, 0, 0], [0.008 * scale, h * 0.24, -0.005 * scale], [-0.004 * scale,
            h * 0.44, 0.006 * scale]], [0.011 * scale, 0.006 * scale], 8, 8)
        markAnimatedMesh(K.mesh(plantRoot, mainTrunkGeo, barkMat)).name = f"{text(name)}.stem"

        branchCount = 4 if isOlive else 3
        for i in range(branchCount):
            az = i * (tau / branchCount) + hash01(seed, 31 + i) * 0.4
            startY = h * lerp(0.32, 0.44, div(i, max(1, branchCount - 1)))
            pivot = K.dynamic(plantRoot, f"{text(name)}.shoot.{i}", -0.002 * scale, startY, 0.002 * scale)
            pivot.rotation.order = "YXZ"
            pivot.rotation.y = az

            sLen = h * (0.48 + 0.14 * hash01(seed, 43 + i))
            reach = (0.088 if isOlive else 0.072) * scale
            shootGeo = createTaperedTubeGeo(K, [[0, 0, 0], [0, sLen * 0.52, reach * 0.55], [0, sLen, reach]],
                [0.0052 * scale, 0.0018 * scale], 6, 7)
            markAnimatedMesh(K.mesh(pivot, shootGeo, barkMat)).name = f"{text(name)}.twig.{i}"

            leafPairs = 4 if isOlive else 3
            for k in range(leafPairs):
                u = lerp(0.32, 0.98, div(k, leafPairs - 1))
                ly = sLen * u
                lz = reach * u
                for side in [-1, 1]:
                    lf = markAnimatedMesh(K.mesh(pivot, leafGeo, folLit if k >= leafPairs - 1 else folDeep, 0, ly, lz))
                    lf.rotation.set(-0.22 + u * 0.18, side * (0.85 if isOlive else 0.98) + (0.18 if k % 2 else -0.18),
                        side * 0.12)
                    lf.name = f"{text(name)}.leaf.{i}.{k}.{"R" if side > 0 else "L"}"
            # Terminal tip leaf
            tipLeaf = markAnimatedMesh(K.mesh(pivot, leafGeo, folLit, 0, sLen, reach))
            tipLeaf.rotation.set(-0.35, 0, 0)
            tipLeaf.name = f"{text(name)}.tipLeaf.{i}"

            if isOlive and i % 2 == 0:
                berry = markAnimatedMesh(K.egg(pivot, m.ink2, 0.009 * scale, sLen * 0.65, reach * 0.65, 0.005 * scale,
                    0.007 * scale, 0.005 * scale, 8))
                berry.name = f"{text(name)}.drupe.{i}"
            stems.append(Obj(node=pivot, baseRx=0, baseRy=az, baseRz=0, amp=0.045 if isOlive else 0.036,
                seed=seed * 19 + i * 3.1))

    _gustOut = makeGustScratch()
    _anchorPos = [0, 0, 0]

    def setTime(t, breeze=undefined, *_):
        if breeze is undefined:
            breeze = 1
        field = breeze if get(breeze, "isWindField") else None
        b = max(0, breeze if is_finite(breeze) else 1)
        put(_anchorPos, 0, g.position.x)
        put(_anchorPos, 1, g.position.y)
        put(_anchorPos, 2, g.position.z)

        for i in range(len(stems)):
            st = stems[i]
            evalWindGust(_anchorPos, t, Obj(localPos=[0, spec.plantH * scale, 0], maxHeight=max(0.25,
                spec.plantH * scale), windDir=DEFAULT_WIND_DIR, trunkFreq=0.22, trunkAmp=0.04 * b, branchAmp=0.025 * b,
                leafAmp=0.012 * b, seed=st.seed, field=field), _gustOut)
            sway = (_gustOut.trunkDeflection + _gustOut.branchDeflection + _gustOut.leafFlutter) * 6.0 * st.amp
            swayCross = _gustOut.leafFlutter * 5.0 * st.amp
            st.node.rotation.set(st.baseRx + sway, st.baseRy, st.baseRz + swayCross)

    setTime(0, 1)

    tagProp(g, Obj(id=name, key=bool(opts.key)))
    crown = K.anchor(g, f"{text(name)}.crown", 0, potH + spec.plantH * scale * 0.7, 0)
    soil = K.anchor(g, f"{text(name)}.soilAnchor", 0, soilPeak, 0)
    return expose(g, Obj(setTime=setTime), Obj(crown=crown, soil=soil, plant=plantRoot), Obj(kind=kind, vessel=vessel,
        scale=scale, potHeight=potH, totalHeight=potH + spec.plantH * scale, stems=len(stems)))

# ── 3. Articulated Reed & Waterside Grass Cluster ────────────────────────────
def createReedCluster(K, parent, opts=undefined, *_):
    """Organic waterside/courtyard tuft of multi-segment curved reeds and sedge grasses
    with tapered watertight blades, select cattail plumes, and phase-staggered
    travelling `evalWindGust` wave motion via `api.setWind(t, strength)`.
    """
    if opts is undefined:
        opts = Obj()
    count = clamp(iround(default(opts.count, 18)), 6, 36)
    height = clamp(default(opts.height, 0.95), 0.3, 2.4)
    radius = clamp(default(opts.radius, 0.22), 0.08, 0.75)
    seed = default(opts.seed, 1)
    hasBase = opts.base is not False
    name = uid("ReedCluster", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    reedDeep = cloneFoliage(m, "#6A7A5B", "reedDeep", 0.86)
    reedMid = cloneFoliage(m, "#85916C", "reedMid", 0.86)
    reedDry = cloneFoliage(m, "#A69D78", "reedDry", 0.90)
    def fn():
        p = m.bark.clone()
        p.color.set("#5A4032")
        p.roughness = 0.95
        p.name = "cattailPlume"
        return p
    plumeMat = fn()

    if hasBase:
        # Grounded waterside mossy soil hummock + nested river stones flush at y = 0.
        K.lathe(g, m.wetSlate, [[0, 0], [radius * 1.02, 0], [radius * 0.96, 0.018], [radius * 0.62, 0.036], [0, 0.044]],
            0, 0, 0, 20).name = f"{text(name)}.mound"

        for p in range(4):
            paz = p * 1.65 + hash01(seed, 3 + p) * 0.5
            pr = radius * (0.48 + 0.30 * hash01(seed, 9 + p))
            rx = 0.032 + 0.018 * hash01(seed, 13 + p)
            ry = 0.014 + 0.008 * hash01(seed, 17 + p)
            rz = rx * 0.78
            K.egg(g, m.ashlar if p % 2 else m.wetSlate, cos(paz) * pr, ry, sin(paz) * pr, rx, ry, rz,
                10).name = f"{text(name)}.pebble.{p}"

    # Unit-length blade segment geometries reused across reeds via non-uniform scale.
    bladeBaseGeo = createSculptedBladeGeo(K, Obj(length=1, width=0.022, thickness=0.0045, arch=0.02, cup=0.0018,
        segsL=4, axis="y", profileFn=lambda u=undefined, *_: lerp(0.95, 0.78, u)))
    bladeMidGeo = createSculptedBladeGeo(K, Obj(length=1, width=0.018, thickness=0.0036, arch=0.035, cup=0.0014,
        segsL=4, axis="y", profileFn=lambda u=undefined, *_: lerp(0.82, 0.56, u)))
    bladeTipGeo = createSculptedBladeGeo(K, Obj(length=1, width=0.013, thickness=0.0026, arch=0.06, cup=0.001, segsL=4,
        axis="y", profileFn=lambda u=undefined, *_: max(0.14, 1 - 0.86 * u)))

    reeds = []
    for i in irange(count):
        uIdx = div(i + 0.5, count)
        radial = math.sqrt(uIdx) * radius * 0.84
        az = i * 2.39996 + hash01(seed, 31 + i) * 0.45
        rx = cos(az) * radial
        rz = sin(az) * radial
        rH = height * (0.62 + 0.48 * hash01(seed, 53 + i))
        leanMag = 0.06 + 0.16 * (radial / max(0.05, radius)) + 0.06 * hash01(seed, 71 + i)
        leanRx = sin(az) * leanMag
        leanRz = -cos(az) * leanMag
        mat = reedDry if i % 5 == 0 else reedDeep if i % 2 == 0 else reedMid
        hasPlume = i % 4 == 1 and rH > height * 0.78

        l0 = rH * 0.34
        l1 = rH * 0.34
        l2 = rH * 0.32
        baseY = 0.012 if hasBase else 0

        seg0 = K.dynamic(g, f"{text(name)}.reed.{i}.s0", rx, baseY, rz)
        m0 = markAnimatedMesh(K.mesh(seg0, bladeBaseGeo, mat))
        m0.scale.set(1, l0, 1)
        m0.rotation.y = az
        m0.name = f"{text(name)}.blade.{i}.0"

        seg1 = K.dynamic(seg0, f"{text(name)}.reed.{i}.s1", 0, l0 * 0.96, 0)
        m1 = markAnimatedMesh(K.mesh(seg1, bladeMidGeo, mat))
        m1.scale.set(1, l1, 1)
        m1.rotation.y = az
        m1.name = f"{text(name)}.blade.{i}.1"

        seg2 = K.dynamic(seg1, f"{text(name)}.reed.{i}.s2", 0, l1 * 0.96, 0)
        m2 = markAnimatedMesh(K.mesh(seg2, bladeTipGeo, reedDry if i % 3 == 0 else mat))
        m2.scale.set(1, l2, 1)
        m2.rotation.y = az
        m2.name = f"{text(name)}.blade.{i}.2"

        if hasPlume:
            pLen = clamp(rH * 0.12, 0.06, 0.14)
            pRad = 0.011
            plume = markAnimatedMesh(K.lathe(seg2, plumeMat, [[0, l2 * 0.42], [pRad * 0.72, l2 * 0.42 + pLen * 0.12],
                [pRad, l2 * 0.42 + pLen * 0.35], [pRad * 0.96, l2 * 0.42 + pLen * 0.78], [pRad * 0.55,
                l2 * 0.42 + pLen * 0.94], [0, l2 * 0.42 + pLen]], 0, 0, 0, 10))
            plume.name = f"{text(name)}.plume.{i}"

        reeds.append(Obj(seg0=seg0, seg1=seg1, seg2=seg2, rx=rx, rz=rz, rH=rH, leanRx=leanRx, leanRz=leanRz,
            seed=seed * 17 + i * 2.13, flex=0.85 if hasPlume else 1.08))

    _gustOut = makeGustScratch()
    _reedAnchor = [0, 0, 0]
    _windDir = [DEFAULT_WIND_DIR[0], 0, DEFAULT_WIND_DIR[2]]

    def setWind(t, strength=undefined, windDir=undefined, *_):
        if strength is undefined:
            strength = 1
        if windDir is undefined:
            windDir = DEFAULT_WIND_DIR
        field = strength if get(strength, "isWindField") else None
        s = max(0, strength if is_finite(strength) else 1)
        dir = field.heading(t, _windDir) if field else normalizeWindDir(windDir, _windDir)

        for i in range(len(reeds)):
            rd = reeds[i]
            put(_reedAnchor, 0, g.position.x + rd.rx)
            put(_reedAnchor, 1, g.position.y)
            put(_reedAnchor, 2, g.position.z + rd.rz)

            evalWindGust(_reedAnchor, t, Obj(localPos=[0, rd.rH, 0], maxHeight=max(0.3, height), windDir=dir,
                wavelength=4.2, gustPeriod=6.4, trunkFreq=0.42, trunkAmp=0.20 * s * rd.flex,
                branchAmp=0.08 * s * rd.flex, leafAmp=0.032 * s * rd.flex, seed=rd.seed, field=field), _gustOut)

            bend = clamp((_gustOut.trunkDeflection + _gustOut.branchDeflection) / max(0.3, rd.rH), -0.65, 0.65)
            flut = clamp(_gustOut.leafFlutter / max(0.3, rd.rH), -0.25, 0.25)

            # Rotate about axis perpendicular to wind direction: (+Z wind -> +X rot, +X wind -> -Z rot)
            bx = dir[2] * bend
            bz = -dir[0] * bend
            fx = dir[2] * flut - dir[0] * flut * 0.4
            fz = -dir[0] * flut - dir[2] * flut * 0.4

            rd.seg0.rotation.set(rd.leanRx + bx * 0.32, 0, rd.leanRz + bz * 0.32)
            rd.seg1.rotation.set(rd.leanRx * 0.55 + bx * 0.48 + fx * 0.35, 0, rd.leanRz * 0.55 + bz * 0.48 + fz * 0.35)
            rd.seg2.rotation.set(rd.leanRx * 0.4 + bx * 0.44 + fx * 0.85, 0, rd.leanRz * 0.4 + bz * 0.44 + fz * 0.85)

    def setTime(t, strength=undefined, windDir=undefined, *_):
        if strength is undefined:
            strength = 1
        if windDir is undefined:
            windDir = DEFAULT_WIND_DIR
        return setWind(t, strength, windDir)
    setWind(0, 1)

    tagProp(g, Obj(id=name, key=bool(opts.key)))
    tuft = K.anchor(g, f"{text(name)}.tuft", 0, height * 0.5, 0)
    return expose(g, Obj(setWind=setWind, setTime=setTime), Obj(tuft=tuft), Obj(count=count, height=height,
        radius=radius, seed=seed, base=hasBase))

# ── 4. Watertight Animated Water Ripple Surface ──────────────────────────────
def createWaterRippleSurface(K=undefined, parent=undefined, opts=undefined, *_):
    """Grounded architectural basin/channel water volume with animated concentric ripple rings
    and subtle travelling wave crests via `api.setTime(t, { dropTimes, wind })`.
    The default waves are 2.2 to 2.5 times too slow for the basin's depth; `physical: true`
    (here or per call) takes every speed from the gravity-capillary dispersion relation.
    Uses a sealed double-walled shallow solid volume so `auditManifolds` passes with 0 open edges.
    """
    if opts is undefined:
        opts = Obj()
    width = clamp(default(opts.width, 1.4), 0.25, 8.0)
    depth = clamp(default(opts.depth, 1.0), 0.25, 8.0)
    thickness = clamp(default(opts.thickness, 0.045), 0.022, 0.35)
    basin = opts.basin is not False
    segsX = clamp(iround(default(opts.segsX, 26)), 8, 64)
    segsZ = clamp(iround(default(opts.segsZ, 20)), 8, 64)
    seed = default(opts.seed, 1)
    name = uid("WaterRippleSurface", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    basinFloorH = 0.032 if basin else 0
    rimW = 0.068 if basin else 0
    rimH = basinFloorH + thickness + 0.026
    waterBaseY = basinFloorH
    waterTopY = waterBaseY + thickness

    if basin:
        # Grounded dark slate basin bed + 4 solid ashlar coping walls enclosing the water volume.
        K.boxOn(g, m.wetSlate, 0, 0, 0, width + rimW * 2, basinFloorH, depth + rimW
            * 2).name = f"{text(name)}.basinFloor"
        for sz in [-1, 1]:
            K.boxOn(g, m.ashlar, 0, basinFloorH, sz * (depth / 2 + rimW / 2), width + rimW * 2, rimH - basinFloorH,
                rimW).name = f"{text(name)}.copingZ"
        for sx in [-1, 1]:
            K.boxOn(g, m.ashlar, sx * (width / 2 + rimW / 2), basinFloorH, 0, rimW, rimH - basinFloorH,
                depth).name = f"{text(name)}.copingX"

    waterMat = K.mat(opts.color if truthy(opts.color) else "#2C3D47", 0.14, 0.22, Obj(transparent=True,
        opacity=clamp(default(opts.opacity, 0.84), 0.35, 1.0), depthWrite=True))
    waterMat.name = "atelierWater"

    src = buildClosedGridGeometry(segsX, segsZ)
    geo, posAttr, cols, rows, sideVerts = src.geo, src.posAttr, src.cols, src.rows, src.sideVerts
    baseX = Float32Array(sideVerts)
    baseZ = Float32Array(sideVerts)
    edgeDamp = Float32Array(sideVerts)

    arr = posAttr.array
    for iv in irange(0, segsZ, last=True):
        v = div(iv, segsZ)
        z = lerp(-depth / 2, depth / 2, v)
        ez = ease(0, 0.12, min(v, 1 - v))
        for iu in irange(0, segsX, last=True):
            u = div(iu, segsX)
            x = lerp(-width / 2, width / 2, u)
            ex = ease(0, 0.12, min(u, 1 - u))
            f = iv * cols + iu
            b = sideVerts + f
            baseX[f] = x
            baseZ[f] = z
            edgeDamp[f] = ex * ez

            arr[f * 3] = x
            arr[f * 3 + 1] = waterTopY
            arr[f * 3 + 2] = z

            arr[b * 3] = x
            arr[b * 3 + 1] = waterBaseY
            arr[b * 3 + 2] = z
    K.ensureOutward(geo)
    geo.computeVertexNormals()

    waterMesh = markAnimatedMesh(K.mesh(g, geo, waterMat), Obj(dynamicVertices=True, noShadow=True))
    waterMesh.name = f"{text(name)}.waterVolume"

    # Deterministic default periodic drip coordinates inside the inner 65% of the basin.
    defaultSites = [Obj(x=(hash01(seed, 3) - 0.5) * width * 0.55, z=(hash01(seed, 5) - 0.5) * depth * 0.55, period=3.7,
        phase=0.35), Obj(x=(hash01(seed, 7) - 0.5) * width * 0.55, z=(hash01(seed, 11) - 0.5) * depth * 0.55,
        period=5.3, phase=1.9), Obj(x=(hash01(seed, 13) - 0.5) * width * 0.55, z=(hash01(seed,
        17) - 0.5) * depth * 0.55, period=7.1, phase=4.1)]

    maxDisp = min(0.014, thickness * 0.28)
    _gustOut = makeGustScratch()
    _anchorPos = [0, 0, 0]
    lastKey = ""
    lastPhysical = None
    _authoredOmega = [2.15, 2.85, 3.7]
    _physicalOmega = [waveOmega(math.hypot(a, b), thickness) for a, b in [[7.4, 3.1], [4.8, 8.6], [11.2, 9.4]]]

    def setTime(t, optsOrWind=undefined, *_):
        nonlocal lastKey, lastPhysical
        if optsOrWind is undefined:
            optsOrWind = Obj()
        isObj = optsOrWind is not None and is_object(optsOrWind)
        wind = max(0, (optsOrWind.wind if is_finite(optsOrWind.wind) else 1) if isObj else optsOrWind
            if is_finite(optsOrWind) else 1)
        dropTimes = optsOrWind.dropTimes if isObj and isinstance(optsOrWind.dropTimes, list) else None
        key = f"{text(t)}|{text(wind)}|{join([f"{text(d.t)},{text(d.x)},{text(d.z)}" if is_object(d) and d else d for d in dropTimes], ",") if truthy(dropTimes) else "auto"}"
        physical = bool(opts.physical) if nil(got := optsOrWind.physical if isObj else undefined) else got
        if key == lastKey and physical == lastPhysical:
            return
        lastKey = key
        lastPhysical = physical
        om = _physicalOmega if physical else _authoredOmega

        put(_anchorPos, 0, g.position.x)
        put(_anchorPos, 1, g.position.y)
        put(_anchorPos, 2, g.position.z)
        evalWindGust(_anchorPos, t, Obj(maxHeight=1, localPos=[0, 1, 0], seed=seed), _gustOut)
        breezeEnv = wind * (0.55 + 0.45 * _gustOut.gustEnvelope)

        # Pre-collect active concentric ripple pulses (either caller-supplied dropTimes or calm auto drips)
        activePulses = []
        if truthy(dropTimes):
            for i in range(len(dropTimes)):
                entry = at(dropTimes, i)
                t0 = default(entry.t, 0) if is_object(entry) and entry is not None else number(entry)
                if not is_finite(t0):
                    continue
                dt = t - t0
                if dt <= 0 or dt > 6.0:
                    continue
                dx = entry.x if is_object(entry) and entry is not None and is_finite(entry.x) else (hash01(seed + i
                    * 19, 31) - 0.5) * width * 0.56
                dz = entry.z if is_object(entry) and entry is not None and is_finite(entry.z) else (hash01(seed + i
                    * 23, 37) - 0.5) * depth * 0.56
                amp = entry.amp if is_object(entry) and entry is not None and is_finite(entry.amp) else 1.0
                activePulses.append(Obj(dt=dt, dx=dx, dz=dz, amp=amp))
        else:
            for i in range(len(defaultSites)):
                s = defaultSites[i]
                dt = rem(rem(t + s.phase, s.period) + s.period, s.period)
                if dt > 0 and dt < 4.5:
                    activePulses.append(Obj(dt=dt, dx=s.x, dz=s.z, amp=0.85))

        waveAmp = maxDisp * 0.34 * breezeEnv
        rippleMaxAmp = maxDisp * 0.58
        dirty = False

        for f in irange(sideVerts):
            x = baseX[f]
            z = baseZ[f]
            damp = edgeDamp[f]

            # 3 non-collinear subtle travelling capillary wave crests
            h = waveAmp * (0.52 * sin(x * 7.4 + z * 3.1 - t * om[0]) + 0.31 * sin(x * -4.8 + z * 8.6 - t * om[1] + 1.1)
                + 0.17 * sin(x * 11.2 - z * 9.4 - t * om[2] + 2.4))

            # Dispersive concentric ripple rings from each active droplet
            for p in range(len(activePulses)):
                pu = activePulses[p]
                r = math.hypot(x - pu.dx, z - pu.dz)
                if physical:
                    h += evalRing(r, pu.dt, Obj(k=34, depth=thickness, amplitude=rippleMaxAmp * pu.amp))
                    continue
                front = 0.42 * pu.dt
                ringW = 0.085 + 0.055 * pu.dt
                delta = r - front
                env = ease(0, 0.09, pu.dt) * math.exp(div(-(delta * delta), 2 * ringW * ringW)) * math.exp(-0.92
                    * pu.dt) / (1 + 2.4 * r)
                h += rippleMaxAmp * pu.amp * env * sin(34.0 * delta)

            fy = fround(waterTopY + clamp(h * damp, -maxDisp, maxDisp))
            idxY = f * 3 + 1
            if at(arr, idxY) != fy:
                arr[idxY] = fy
                dirty = True

        if dirty:
            posAttr.needsUpdate = True
            geo.computeVertexNormals()
            geo.computeBoundingSphere()

    setTime(0, Obj(wind=1))

    outerW = width + rimW * 2
    outerD = depth + rimW * 2
    topBound = rimH if basin else waterTopY + maxDisp
    tagFurniture(g, Obj(id=name, kind="water_basin", solids=[solidSpan("basin", -outerW / 2, outerW / 2, 0, topBound,
        -outerD / 2, outerD / 2)], grounded=True, corridorExempt=True))

    surface = K.anchor(g, f"{text(name)}.surface", 0, waterTopY, 0)
    return expose(g, Obj(setTime=setTime), Obj(surface=surface), Obj(width=width, depth=depth, thickness=thickness,
        waterTopY=waterTopY, basin=basin, outerWidth=outerW, outerDepth=outerD))

# ── 5. Living Flame & Buoyant Curl-Drifting Embers ───────────────────────────
def createLivingFlameAndEmbers(K=undefined, parent=undefined, opts=undefined, *_):
    """Sculpted hearth, bronze brazier, or oil-lamp flame assembly (`kind: 'brazier' | 'hearth' | 'oil_lamp'`)
    with layered warm amber flame teardrops and rising buoyant curl-drifting ember sparks that
    emerge smoothly from inside the coal bed and shrink cleanly to zero inside the upper hood
    before recycling (zero open-air pop).
    """
    if opts is undefined:
        opts = Obj()
    kind = opts.kind if opts.kind == "hearth" or opts.kind == "oil_lamp" else "brazier"
    scale = clamp(default(opts.scale, 1), 0.45, 2.6)
    sparkCount = clamp(iround((6 if kind == "oil_lamp" else 14) if nil(opts.sparkCount) else opts.sparkCount), 2, 28)
    seed = default(opts.seed, 1)
    name = uid("LivingFlameAndEmbers", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    coalMat = K.mat("#2F221C", 0.92, 0.02, Obj(emissive="#C25B28", emissiveIntensity=0.42))
    coalMat.name = "glowingCoals"
    coreMat = K.mat("#F2D296", 0.34, 0, Obj(emissive="#E8B35A", emissiveIntensity=0.90))
    coreMat.name = "flameCore"
    midMat = m.ember.clone()
    midMat.color.set("#DE8A49")
    midMat.emissive.set("#D97E3B")
    midMat.emissiveIntensity = 0.76
    midMat.transparent = True
    midMat.opacity = 0.86
    midMat.depthWrite = False
    midMat.name = "flameMid"
    haloMat = K.mat("#B6572A", 0.46, 0, Obj(emissive="#C4642E", emissiveIntensity=0.48, transparent=True, opacity=0.38,
        depthWrite=False))
    haloMat.name = "flameHalo"
    sparkMat = K.mat("#EEA458", 0.35, 0, Obj(emissive="#E28436", emissiveIntensity=0.88))
    sparkMat.name = "emberSpark"

    bedY = 0.34 * scale
    bedRadius = 0.14 * scale
    hoodY = (0.32 * scale if kind == "oil_lamp" else 0.86 * scale if kind == "hearth" else 0.94
        * scale) if nil(opts.hoodHeight) else opts.hoodHeight
    flameBaseScale = 1.0

    if kind == "oil_lamp":
        bedY = 0.115 * scale
        bedRadius = 0.016 * scale
        flameBaseScale = 0.34

        # Grounded antique brass oil lamp with scroll handle and slender chimney hood collar.
        K.lathe(g, m.brass, [[0, 0], [0.056 * scale, 0], [0.058 * scale, 0.010 * scale], [0.032 * scale, 0.022 * scale],
            [0.024 * scale, 0.042 * scale], [0.068 * scale, 0.068 * scale], [0.064 * scale, 0.092 * scale],
            [0.024 * scale, 0.106 * scale], [0.018 * scale, 0.114 * scale], [0, 0.114 * scale]], 0, 0, 0,
            24).name = f"{text(name)}.lampBody"
        K.cylOn(g, m.ink2, 0, 0.112 * scale, 0, 0.004 * scale, 0.010 * scale, 8).name = f"{text(name)}.wick"
        K.pipe(g, m.brass, [[-0.058 * scale, 0.080 * scale, 0], [-0.095 * scale, 0.094 * scale, 0], [-0.092 * scale,
            0.052 * scale, 0], [-0.046 * scale, 0.036 * scale, 0]], 0.0045 * scale, 7, False,
            14).name = f"{text(name)}.handle"

        # Open-sided brass frame supporting a warm smoke-baffle hood above the lamp flame.
        for sx in [-1, 1]:
            K.rod(g, m.brass, [sx * 0.046 * scale, 0.095 * scale, 0], [sx * 0.036 * scale, hoodY, 0], 0.003 * scale,
                6).name = f"{text(name)}.stay"
        K.lathe(g, m.bronzeDark, [[0, hoodY], [0.052 * scale, hoodY], [0.046 * scale, hoodY + 0.018 * scale],
            [0.018 * scale, hoodY + 0.034 * scale], [0, hoodY + 0.036 * scale]], 0, 0, 0,
            20).name = f"{text(name)}.hoodCap"
    elif kind == "hearth":
        bedY = 0.12 * scale
        bedRadius = 0.22 * scale
        flameBaseScale = 1.12

        # Grounded cast-iron hearth firebox tray, iron grate bars, crossed timber logs, and bronze hood canopy.
        K.boxOn(g, m.castIron, 0, 0, 0, 0.72 * scale, 0.04 * scale, 0.44 * scale).name = f"{text(name)}.hearthBase"
        for i in range(-3, 3 + 1):
            K.boxOn(g, m.castIron, i * 0.088 * scale, 0.04 * scale, 0, 0.022 * scale, 0.055 * scale,
                0.34 * scale).name = f"{text(name)}.grateBar.{i + 3}"
        K.boxOn(g, m.castIron, 0, 0.04 * scale, -0.17 * scale, 0.66 * scale, 0.075 * scale,
            0.024 * scale).name = f"{text(name)}.grateBack"
        K.boxOn(g, m.castIron, 0, 0.04 * scale, 0.17 * scale, 0.66 * scale, 0.075 * scale,
            0.024 * scale).name = f"{text(name)}.grateFront"

        # Crossed charred timber logs
        logA = createTaperedTubeGeo(K, [[-0.24 * scale, 0.11 * scale, -0.05 * scale], [0, 0.135 * scale, 0.01 * scale],
            [0.24 * scale, 0.11 * scale, 0.06 * scale]], [0.042 * scale, 0.034 * scale], 8, 8)
        logB = createTaperedTubeGeo(K, [[-0.18 * scale, 0.15 * scale, 0.08 * scale], [0.02 * scale, 0.175 * scale,
            -0.01 * scale], [0.21 * scale, 0.12 * scale, -0.09 * scale]], [0.036 * scale, 0.030 * scale], 8, 8)
        K.solid(K.mesh(g, logA, m.bark)).name = f"{text(name)}.logA"
        K.solid(K.mesh(g, logB, m.bark)).name = f"{text(name)}.logB"

        # Twin cast-iron side cheeks carrying the architectural smoke hood so embers vanish inside the hood.
        for sx in [-1, 1]:
            K.boxOn(g, m.castIron, sx * 0.34 * scale, 0.04 * scale, -0.16 * scale, 0.036 * scale, hoodY - 0.04 * scale,
                0.048 * scale).name = f"{text(name)}.hoodPost"
        smokeHood = K.lathe(g, m.bronzeDark, [[0, hoodY], [0.44 * scale, hoodY], [0.42 * scale, hoodY + 0.05 * scale],
            [0.24 * scale, hoodY + 0.20 * scale], [0.16 * scale, hoodY + 0.24 * scale], [0, hoodY + 0.24 * scale]], 0,
            0, 0, 4)
        smokeHood.rotation.y = pi / 4
        smokeHood.name = f"{text(name)}.smokeHood"
    else:
        # 'brazier': grounded tripod bronze bowl + coal mound + suspended bronze hood canopy ring.
        bedY = 0.34 * scale
        bedRadius = 0.15 * scale
        flameBaseScale = 0.92

        K.lathe(g, m.bronzeDark, [[0, 0], [0.155 * scale, 0], [0.16 * scale, 0.018 * scale], [0.09 * scale,
            0.045 * scale], [0.042 * scale, 0.12 * scale], [0.048 * scale, 0.24 * scale], [0, 0.245 * scale]], 0, 0, 0,
            20).name = f"{text(name)}.pedestal"

        K.turnHollow(g, m.bronzeDark, [[0, 0.22 * scale], [0.08 * scale, 0.22 * scale], [0.18 * scale, 0.28 * scale],
            [0.215 * scale, 0.36 * scale], [0.225 * scale, 0.385 * scale]], [[0.195 * scale, 0.385 * scale],
            [0.185 * scale, 0.355 * scale], [0.135 * scale, 0.295 * scale], [0, 0.285 * scale]], 0, 0, 0,
            24).name = f"{text(name)}.bowl"

        for i in range(3):
            a = i * tau / 3 + 0.5
            K.rod(g, m.bronzeDark, [cos(a) * 0.205 * scale, 0.37 * scale, sin(a) * 0.205 * scale],
                [cos(a) * 0.165 * scale, hoodY, sin(a) * 0.165 * scale], 0.006 * scale,
                6).name = f"{text(name)}.hoodRod.{i}"
        K.lathe(g, m.bronzeDark, [[0, hoodY], [0.22 * scale, hoodY], [0.20 * scale, hoodY + 0.045 * scale],
            [0.08 * scale, hoodY + 0.13 * scale], [0.025 * scale, hoodY + 0.16 * scale], [0, hoodY + 0.165 * scale]], 0,
            0, 0, 20).name = f"{text(name)}.hood"

    # Sculpted glowing coal bed (for brazier & hearth)
    if kind != "oil_lamp":
        K.lathe(g, coalMat, [[0, bedY - 0.03 * scale], [bedRadius * 1.05, bedY - 0.03 * scale], [bedRadius * 0.88,
            bedY + 0.006 * scale], [bedRadius * 0.44, bedY + 0.024 * scale], [0, bedY + 0.030 * scale]], 0, 0, 0,
            16).name = f"{text(name)}.coalBed"
        for c in range(7):
            ca = c * 2.39996
            cr = bedRadius * (0.22 + 0.56 * hash01(seed, 5 + c))
            K.egg(g, coalMat if c % 2 else m.castIron, cos(ca) * cr, bedY + 0.012 * scale, sin(ca) * cr, 0.026 * scale,
                0.016 * scale, 0.022 * scale, 8).name = f"{text(name)}.coal.{c}"

    # Layered sculptural flame assembly (inner core + mid amber tongue + outer halo + secondary licks)
    flameGroup = K.dynamic(g, f"{text(name)}.flameGroup", 0, bedY + 0.008 * scale, 0)
    fH = 0.24 * scale * flameBaseScale
    fR = 0.056 * scale * flameBaseScale

    corePivot = K.dynamic(flameGroup, f"{text(name)}.corePivot", 0, 0, 0)
    markAnimatedMesh(createTeardropMesh(K, corePivot, coreMat, fR * 0.52, fH * 0.62, fR * 0.52, 14), Obj(noCollide=True,
        noShadow=True)).name = f"{text(name)}.flameCore"

    midPivot = K.dynamic(flameGroup, f"{text(name)}.midPivot", 0, 0, 0)
    markAnimatedMesh(createTeardropMesh(K, midPivot, midMat, fR * 0.84, fH * 0.92, fR * 0.80, 16), Obj(noCollide=True,
        noShadow=True)).name = f"{text(name)}.flameMid"

    haloPivot = K.dynamic(flameGroup, f"{text(name)}.haloPivot", 0, -0.004 * scale, 0)
    markAnimatedMesh(createTeardropMesh(K, haloPivot, haloMat, fR * 1.14, fH * 1.12, fR * 1.10, 14), Obj(noCollide=True,
        noShadow=True)).name = f"{text(name)}.flameHalo"

    licks = []
    lickCount = 0 if kind == "oil_lamp" else 3
    for i in range(lickCount):
        a = div(i * tau, lickCount) + 0.45
        lr = bedRadius * 0.42
        lp = K.dynamic(flameGroup, f"{text(name)}.lick.{i}", cos(a) * lr, 0, sin(a) * lr)
        markAnimatedMesh(createTeardropMesh(K, lp, midMat if i % 2 else haloMat, fR * 0.54, fH * 0.68, fR * 0.50, 12),
            Obj(noCollide=True, noShadow=True)).name = f"{text(name)}.lickBody.{i}"
        licks.append(Obj(node=lp, phase=i * 2.17 + seed * 0.7, angle=a))

    # Rising buoyant curl-drifting ember sparks emerging from coal bed and shrinking to 0 inside hood.
    sparksGroup = K.dynamic(g, f"{text(name)}.sparks", 0, 0, 0)
    sparkGeo = T.SphereGeometry(0.0055 * scale, 8, 6)
    K.ensureOutward(sparkGeo)
    sparks = []
    riseSpan = max(0.14 * scale, hoodY - bedY + 0.012 * scale)

    for i in irange(sparkCount):
        a = i * 2.39996 + hash01(seed, 41 + i) * 0.6
        r = bedRadius * 0.62 * math.sqrt(hash01(seed, 61 + i))
        mesh = markAnimatedMesh(K.mesh(sparksGroup, sparkGeo, sparkMat), Obj(noCollide=True, noShadow=True))
        mesh.name = f"{text(name)}.spark.{i}"
        sparks.append(Obj(node=mesh, x0=cos(a) * r, z0=sin(a) * r, period=1.55 + 1.35 * hash01(seed, 83 + i),
            phase=hash01(seed, 97 + i), baseScale=(0.65 + 0.65 * hash01(seed, 113 + i)) * (0.52 if kind == "oil_lamp"
            else 1.0), curlSeed=seed * 37 + i * 23))

    _steamOut = makeSteamScratch()
    _sparkOrigin = [0, 0, 0]

    def setTime(t, intensity=undefined, *_):
        if intensity is undefined:
            intensity = 1
        u = clamp(intensity if is_finite(intensity) else 1, 0, 2)
        active = u > 0.01

        # Harmonic multi-frequency candle/hearth flicker (irrational ratios, zero looping stiffness)
        f1 = sin(tau * 1.93 * t + seed * 0.7)
        f2 = sin(tau * 4.37 * t + seed * 1.9 + 1.2)
        f3 = sin(tau * 7.81 * t + seed * 3.1 + 0.5)
        swayX = (0.055 * f1 + 0.032 * f2) * u
        swayZ = (0.048 * cos(tau * 1.61 * t + seed) + 0.025 * f3) * u
        stretchY = 1 + (0.075 * f1 + 0.045 * f2 + 0.025 * f3) * min(1.2, u)
        radiusPulse = 1 - 0.035 * f2

        visFlame = u > 0.02
        sFloor = max(MIN_SCALE, u)
        corePivot.visible = visFlame
        midPivot.visible = visFlame
        haloPivot.visible = visFlame

        corePivot.scale.set(max(MIN_SCALE, sFloor * radiusPulse), max(MIN_SCALE, sFloor * (0.94 + 0.06 * stretchY)),
            max(MIN_SCALE, sFloor * radiusPulse))
        corePivot.rotation.set(swayX * 0.55, 0, swayZ * 0.55)

        midPivot.scale.set(max(MIN_SCALE, sFloor * radiusPulse), max(MIN_SCALE, sFloor * stretchY), max(MIN_SCALE,
            sFloor * radiusPulse))
        midPivot.rotation.set(swayX, 0.25 * f1, swayZ)

        haloPivot.scale.set(max(MIN_SCALE, sFloor * (1 + 0.04 * f1)), max(MIN_SCALE, sFloor * (stretchY * 1.03)),
            max(MIN_SCALE, sFloor * (1 + 0.04 * f1)))
        haloPivot.rotation.set(swayX * 1.25, -0.2 * f2, swayZ * 1.25)

        for i in range(len(licks)):
            lk = licks[i]
            w = sin(tau * 2.71 * t + lk.phase) + 0.5 * sin(tau * 6.13 * t + lk.phase * 1.7)
            lk.node.visible = visFlame
            lk.node.scale.set(max(MIN_SCALE, sFloor * (0.88 + 0.14 * w)), max(MIN_SCALE, sFloor * (0.84 + 0.24 * w)),
                max(MIN_SCALE, sFloor * (0.88 + 0.14 * w)))
            lk.node.rotation.set(swayX * 0.9 + 0.08 * sin(lk.angle) * w, 0, swayZ * 0.9 - 0.08 * cos(lk.angle) * w)

        # Restrained emissive glow modulation
        coalMat.emissiveIntensity = 0.12 + 0.34 * u * (0.92 + 0.08 * f1)
        coreMat.emissiveIntensity = 0.90 * min(1.05, u)
        midMat.emissiveIntensity = 0.76 * min(1.05, u)
        haloMat.emissiveIntensity = 0.48 * min(1.05, u)

        # Buoyant curl-drifting sparks: emerge cleanly from inside coal bed, shrink smoothly to 0 inside hood.
        hoodSpan = max(0.08 * scale, hoodY - bedY)
        for i in range(len(sparks)):
            sp = sparks[i]
            age = rem(rem(div(t, sp.period) + sp.phase, 1) + 1, 1)
            inEnv = glide(0.0, 0.14, age)
            outEnv = 1 - glide(0.72, 0.98, age)

            put(_sparkOrigin, 0, sp.x0)
            put(_sparkOrigin, 1, bedY - 0.004 * scale)
            put(_sparkOrigin, 2, sp.z0)
            evalCurlSteam(_sparkOrigin, t, Obj(age=age, plumeHeight=riseSpan, buoyancySpeed=0.24 * scale,
                amplitude=(0.018 if kind == "oil_lamp" else 0.055) * scale, frequency=4.2, octaves=2, seed=sp.curlSeed,
                solidSurfaceY=bedY - 0.02 * scale), _steamOut)

            # Gently taper radial drift inward & damp vertical curl near hood mouth so sparks vanish cleanly inside hood.
            hoodConverge = 1 - 0.38 * glide(0.62, 1.0, age)
            dampY = 1 - glide(0.55, 0.92, age)
            basePy = bedY - 0.004 * scale + riseSpan * age
            px = (sp.x0 + _steamOut.displacement[0]) * hoodConverge
            py = clamp(basePy + _steamOut.displacement[1] * dampY, bedY - 0.006 * scale, hoodY + 0.012 * scale)
            pz = (sp.z0 + _steamOut.displacement[2]) * hoodConverge

            heightFrac = clamp(div(py - bedY, hoodSpan), 0, 1.05)
            hoodEnv = 1 - glide(0.82, 1.0, heightFrac)
            env = inEnv * outEnv * hoodEnv * min(1.2, u) if active else 0

            sp.node.position.set(px, py, pz)
            sc = sp.baseScale * env
            sp.node.scale.setScalar(max(MIN_SCALE, sc))
            sp.node.visible = sc > 0.015

    setTime(0, 1)

    def lightGain(t=undefined, *_):
        """Light output matching the authored flame motion of `setTime(t)`."""
        return 1 + 0.8 * (0.075 * sin(tau * 1.93 * t + seed * 0.7) + 0.045 * sin(tau * 4.37 * t + seed * 1.9 + 1.2)
            + 0.025 * sin(tau * 7.81 * t + seed * 3.1 + 0.5))

    def burn(f=undefined, level=undefined, glow=undefined, *_):
        """Shapes the flame from an `evalFlicker` state, so mesh and light share one clock and the
        puffing rate follows the burner size. The emitter descriptor's `drive` hook; call after
        `setTime`, which still moves the sparks.
        """
        if level is undefined:
            level = 1
        if glow is undefined:
            glow = None
        u = clamp(level, 0, 2)
        lit = u > 0.02
        s = max(MIN_SCALE, u)
        corePivot.visible = lit
        midPivot.visible = lit
        haloPivot.visible = lit
        corePivot.scale.set(s * f.width, s * (0.4 + 0.6 * f.height), s * f.width)
        corePivot.rotation.set(0.55 * f.leanX, 0, 0.55 * f.leanZ)
        midPivot.scale.set(s * f.width, s * f.height, s * f.width)
        midPivot.rotation.set(f.leanX, 0, f.leanZ)
        haloPivot.scale.set(s * (2 - f.width), s * f.height * 1.03, s * (2 - f.width))
        haloPivot.rotation.set(1.25 * f.leanX, 0, 1.25 * f.leanZ)
        for i in range(len(licks)):
            w = 0.72 + 0.28 * sin(licks[i].phase + 2.4 * f.puff)
            licks[i].node.visible = lit
            licks[i].node.scale.set(s * f.width * w, s * f.height * w, s * f.width * w)
            licks[i].node.rotation.set(f.leanX, 0, f.leanZ)
        coalMat.emissiveIntensity = 0.12 + 0.34 * u * f.gain
        if glow:
            # Hot core, orange body, thin outer mantle.
            paintGlow(coreMat, glow, f.gain * min(1, u), 0.45)
            paintGlow(midMat, glow, 0.72 * f.gain * min(1, u), 0.1)
            paintGlow(haloMat, glow, 0.5 * f.gain * min(1, u))
            paintGlow(sparkMat, glow, min(1, u))

    tagProp(g, Obj(id=name, key=bool(opts.key), dynamic=True))
    light = K.anchor(g, f"{text(name)}.light", 0, bedY + fH * 0.65, 0)
    coalBed = K.anchor(g, f"{text(name)}.coalBedAnchor", 0, bedY, 0)
    hood = K.anchor(g, f"{text(name)}.hoodAnchor", 0, hoodY, 0)

    look = Obj(color="#E29754", intensity=1.15 if kind == "oil_lamp" else 2.4 if kind == "hearth" else 1.85,
        distance=2.4 if kind == "oil_lamp" else 4.2, decay=1.6)
    source = "olive_oil_lamp" if kind == "oil_lamp" else kind
    spec = LIGHT_SOURCES[source]
    # Burner diameter and flux scale with the built size of the fire.
    tagEmitter(g, Obj(source=source, anchor=light, lumens=spec.lumens.value if kind == "oil_lamp" else spec.lumens.value
        * scale * scale, size=[spec.size[0] * scale, spec.size[1] * scale], flicker=Obj(diameter=spec.flicker.diameter
        * scale), look=look, drive=burn))

    return expose(g, Obj(setTime=setTime, lightGain=lightGain), Obj(light=light, flame=flameGroup, coalBed=coalBed,
        hood=hood), Obj(kind=kind, scale=scale, sparkCount=sparkCount, bedY=bedY, hoodY=hoodY,
        burnerDiameter=spec.flicker.diameter * scale, light=look))

# ── 6. Bounded Volumetric Sunbeam & Curl-Drifting Dust Motes ─────────────────
def createSunbeamDustMotes(K, parent, opts=undefined, *_):
    """Bounded volumetric sunbeam shaft containing slow curl-drifting organic dust motes
    (`evalCurlSteam`) that fade and scale smoothly to zero at both upper and lower shaft
    boundaries (zero abrupt boundary pop) via `api.setTime(t)`.
    """
    if opts is undefined:
        opts = Obj()
    length = clamp(default(js_length(opts), 3.2), 0.6, 10.0)
    topRadius = clamp(default(opts.topRadius, 0.26), 0.05, 2.5)
    bottomRadius = clamp(default(opts.bottomRadius, 0.56), 0.08, 3.5)
    tiltX = default(opts.tiltX, 0.36)
    tiltZ = default(opts.tiltZ, -0.22)
    moteCount = clamp(iround(default(opts.moteCount, 32)), 6, 96)
    baseOpacity = clamp(default(opts.opacity, 0.052), 0.01, 0.25)
    showShaft = bool(default(opts.showShaft, False))
    seed = default(opts.seed, 1)
    name = uid("SunbeamDustMotes", opts.name)
    g = seat(K.anchor(parent, name), opts)

    beamGroup = K.dynamic(g, f"{text(name)}.beam", 0, 0, 0)
    beamGroup.rotation.set(tiltX, 0, tiltZ)

    shaftMat = K.mat("#E6DEC8", 1.0, 0, Obj(emissive="#DFD4B8", emissiveIntensity=0.22, transparent=True,
        opacity=baseOpacity, depthWrite=False))
    shaftMat.name = "sunbeamShaft"

    coreMat = K.mat("#EDE5CF", 1.0, 0, Obj(emissive="#E5DAC0", emissiveIntensity=0.28, transparent=True,
        opacity=baseOpacity * 0.62, depthWrite=False))
    coreMat.name = "sunbeamCore"

    moteMat = K.mat("#EAE2CE", 0.65, 0, Obj(emissive="#DDD0B0", emissiveIntensity=0.48, transparent=True, opacity=0.78,
        depthWrite=False))
    moteMat.name = "sunbeamDustMote"

    # Watertight closed tapered frustums (THREE.CylinderGeometry caps both ends cleanly).
    outerShaft = markAnimatedMesh(K.cyl(beamGroup, shaftMat, 0, 0, 0, bottomRadius, length, 24, topRadius),
        Obj(atmospheric=True))
    outerShaft.name = f"{text(name)}.outerShaft"

    innerShaft = markAnimatedMesh(K.cyl(beamGroup, coreMat, 0, 0, 0, bottomRadius * 0.58, length * 0.96, 20,
        topRadius * 0.58), Obj(atmospheric=True))
    innerShaft.name = f"{text(name)}.innerShaft"

    moteGeo = T.SphereGeometry(0.0042, 8, 6)
    K.ensureOutward(moteGeo)

    motes = []
    for i in irange(moteCount):
        mesh = markAnimatedMesh(K.mesh(beamGroup, moteGeo, moteMat), Obj(atmospheric=True))
        mesh.name = f"{text(name)}.mote.{i}"
        az = i * 2.39996 + hash01(seed, 5 + i) * 0.8
        radFrac = math.sqrt(hash01(seed, 23 + i)) * 0.74
        motes.append(Obj(node=mesh, u0=hash01(seed, 41 + i), driftRate=(-1 if hash01(seed,
            59 + i) > 0.35 else 1) * (0.016 + 0.022 * hash01(seed, 71 + i)), az=az, radFrac=radFrac,
            baseScale=0.55 + 0.85 * hash01(seed, 89 + i), twinkleFreq=0.28 + 0.42 * hash01(seed, 103 + i),
            twinklePhase=hash01(seed, 127 + i) * tau, curlSeed=seed * 53 + i * 31))

    _steamOut = makeSteamScratch()
    _motePos = [0, 0, 0]

    def setTime(t, opacity=undefined, *_):
        if opacity is undefined:
            opacity = 1
        op = clamp(opacity if is_finite(opacity) else 1, 0, 2)
        shaftMat.opacity = baseOpacity * op
        coreMat.opacity = baseOpacity * 0.62 * op
        beamActive = showShaft and op > 0.01
        outerShaft.visible = beamActive
        innerShaft.visible = beamActive

        for i in range(len(motes)):
            mt = motes[i]
            # Smooth cyclic axial coordinate u in [0, 1] (0 = bottom bound, 1 = top bound)
            u = rem(rem(mt.u0 + mt.driftRate * t, 1) + 1, 1)
            yBase = lerp(-length * 0.5, length * 0.5, u)
            rBound = lerp(bottomRadius, topRadius, u)
            xBase = cos(mt.az) * rBound * mt.radFrac
            zBase = sin(mt.az) * rBound * mt.radFrac

            put(_motePos, 0, xBase)
            put(_motePos, 1, yBase)
            put(_motePos, 2, zBase)
            evalCurlSteam(_motePos, t, Obj(buoyancySpeed=0.035, frequency=1.55, octaves=2, amplitude=min(rBound * 0.38,
                0.14), seed=mt.curlSeed), _steamOut)

            # Softly bound radial excursion inside the frustum wall and keep Y strictly within shaft bounds
            rawX = xBase + _steamOut.displacement[0]
            rawZ = zBase + _steamOut.displacement[2]
            rawR = math.hypot(rawX, rawZ)
            maxR = rBound * 0.94
            softR = maxR * math.tanh(rawR / maxR) if maxR > 1e-5 else 0
            rScale = softR / rawR if rawR > 1e-6 else 1
            px = rawX * rScale
            pz = rawZ * rScale
            py = clamp(yBase + _steamOut.displacement[1] * 0.35, -length * 0.495, length * 0.495)

            uActual = clamp(div(py + length * 0.5, length), 0, 1)
            # Smooth axial fade to 0 at both upper and lower beam ends + smooth radial edge attenuation
            axialEnv = glide(0.0, 0.16, uActual) * (1 - glide(0.84, 1.0, uActual))
            radialEnv = 1 - glide(0.70, 0.95, softR / max(1e-4, rBound))
            twinkle = 0.72 + 0.28 * sin(tau * mt.twinkleFreq * t + mt.twinklePhase)
            sc = mt.baseScale * axialEnv * radialEnv * twinkle * min(1.25, op) if beamActive else 0

            mt.node.position.set(px, py, pz)
            mt.node.scale.setScalar(max(MIN_SCALE, sc))
            mt.node.visible = sc > 0.015

    setTime(0, 1)

    maxR = max(topRadius, bottomRadius)
    tagFurniture(g, Obj(id=name, kind="sunbeam", solids=[solidBox("beamVolume", 0, 0, 0, maxR * 2, length, maxR * 2)],
        grounded=False, corridorExempt=True))

    topAnchor = K.anchor(beamGroup, f"{text(name)}.top", 0, length * 0.5, 0)
    bottomAnchor = K.anchor(beamGroup, f"{text(name)}.bottom", 0, -length * 0.5, 0)
    return expose(g, Obj(setTime=setTime), Obj(beam=beamGroup, top=topAnchor, bottom=bottomAnchor), Obj(length=length,
        topRadius=topRadius, bottomRadius=bottomRadius, moteCount=moteCount, seed=seed))

# ── 7. Double-Walled Closed-Manifold Draped Linen Curtain ────────────────────
def createLinenCurtain(K=undefined, parent=undefined, opts=undefined, *_):
    """Double-walled closed-manifold draped linen window curtain / hanging tapestry hung on
    a turned brass rod with brass rings and continuous harmonic wind-billow vertex deformation
    (exact Float32 dirty-check + `computeVertexNormals`) via `api.setWind(t, breeze)`.

    Local `y = 0` sits on the brass rod axis; the curtain hangs downward to `y = -height`.
    """
    if opts is undefined:
        opts = Obj()
    width = clamp(default(opts.width, 1.25), 0.35, 4.0)
    height = clamp(default(opts.height, 2.15), 0.5, 4.5)
    thickness = clamp(default(opts.thickness, 0.008), 0.004, 0.024)
    folds = clamp(iround(default(opts.folds, 7)), 3, 15)
    ringCount = clamp(iround(default(opts.rings, folds + 2)), 4, 21)
    segsX = clamp(iround(default(opts.segsX, 36)), 12, 72)
    segsY = clamp(iround(default(opts.segsY, 24)), 8, 48)
    seed = default(opts.seed, 1)
    name = uid("LinenCurtain", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    # Turned brass curtain rod along X, end finials, and dark-bronze wall brackets.
    rodLen = width + 0.24
    rodMesh = K.cyl(g, m.brass, 0, 0, 0, 0.011, rodLen, 16)
    rodMesh.rotation.z = pi / 2
    rodMesh.name = f"{text(name)}.rod"

    for sx in [-1, 1]:
        finial = K.lathe(g, m.brass, [[0, 0], [0.012, 0], [0.018, 0.010], [0.022, 0.026], [0.016, 0.044], [0.007,
            0.056], [0, 0.062]], sx * (rodLen / 2), 0, 0, 14)
        finial.rotation.z = -pi / 2 if sx > 0 else pi / 2
        finial.name = f"{text(name)}.finial.{"R" if sx > 0 else "L"}"

        bx = sx * (width / 2 + 0.06)
        K.rod(g, m.bronzeDark, [bx, 0, 0], [bx, 0, -0.075], 0.007, 8).name = f"{text(name)}.bracketArm"
        plate = K.cyl(g, m.bronzeDark, bx, 0, -0.08, 0.022, 0.010, 14)
        plate.rotation.x = pi / 2
        plate.name = f"{text(name)}.bracketPlate"

    # Brass rings & eyelet clips along the rod
    headerY = -0.028
    for i in irange(ringCount):
        u = 0.5 if ringCount == 1 else div(i, ringCount - 1)
        rx = lerp(-width * 0.485, width * 0.485, u)
        ringMesh = K.ring(g, m.brass, rx, 0, 0, 0.019, 0.0032, 16, 6)
        ringMesh.rotation.set(0, pi / 2, 0)
        ringMesh.name = f"{text(name)}.ring.{i}"
        K.cyl(g, m.brass, rx, headerY * 0.72, 0, 0.0028, 0.016, 8).name = f"{text(name)}.clip.{i}"

    # Double-walled watertight draped linen panel
    clothMat = m.linen.clone()
    clothMat.color.set(opts.color if truthy(opts.color) else "#D0C7B8")
    clothMat.roughness = 0.88
    clothMat.metalness = 0
    clothMat.name = "drapedLinen"

    src = buildClosedGridGeometry(segsX, segsY)
    geo, posAttr, cols, rows, sideVerts = src.geo, src.posAttr, src.cols, src.rows, src.sideVerts
    clothMesh = markAnimatedMesh(K.mesh(g, geo, clothMat), Obj(dynamicVertices=True))
    clothMesh.name = f"{text(name)}.panel"

    # Preallocated scratch grids for centerline evaluation (zero GC during setWind)
    midX = Float32Array(sideVerts)
    midY = Float32Array(sideVerts)
    midZ = Float32Array(sideVerts)
    halfT = thickness * 0.5
    clothLen = max(0.2, height + headerY)
    pleatDepth = clamp(div(width, folds * 4.8), 0.014, 0.042)

    _gustOut = makeGustScratch()
    _anchorPos = [0, 0, 0]
    _windDir = [0, 0, 1]
    initialized = False

    def setWind(t, breeze=undefined, *_):
        nonlocal initialized
        if breeze is undefined:
            breeze = 1
        field = breeze if get(breeze, "isWindField") else None
        b = max(0, breeze if is_finite(breeze) else 1)
        put(_anchorPos, 0, g.position.x)
        put(_anchorPos, 1, g.position.y)
        put(_anchorPos, 2, g.position.z)

        evalWindGust(_anchorPos, t, Obj(localPos=[0, height * 0.6, 0], maxHeight=height, windDir=DEFAULT_WIND_DIR,
            gustPeriod=7.4, trunkFreq=0.31, seed=seed, field=field, naturalFreq=0.45, damping=0.45), _gustOut)
        gust = 0.45 + 0.55 * _gustOut.gustEnvelope
        # In a wind field the cloth hangs still in calm air and is pushed the way the wind blows.
        amp = 0.75 * math.sqrt(_gustOut.gustEnvelope) if field else b * gust
        if field:
            field.heading(t, _windDir)
        push = 0.30 * _gustOut.gustEnvelope * (_windDir[0] * sin(g.rotation.y) + _windDir[2]
            * cos(g.rotation.y)) if field else 0

        # 1. Evaluate smooth centerline cloth surface P(u, v)
        for iv in irange(0, segsY, last=True):
            v = div(iv, segsY)
            pin = power(v, 1.55)  # Strictly 0 at the top brass rings (v = 0)
            belly = sin(pi * clamp(v * 0.88, 0, 1)) * 0.65 + v * 0.45
            pleatEnv = lerp(0.88, 1.18, v)

            for iu in irange(0, segsX, last=True):
                u = div(iu, segsX)
                idx = iv * cols + iu

                # Resting vertical pleat drapery
                xRest = lerp(-width / 2, width / 2, u)
                pleatPhase = folds * pi * u
                zPleat = pleatDepth * pleatEnv * cos(pleatPhase)
                xPleat = -pleatDepth * 0.22 * sin(pleatPhase) * (0.4 + 0.6 * v)

                # Continuous multi-harmonic travelling wind billow (irrational ratios)
                sailWave = (0.115 * belly * sin(t * 1.38 - v * 2.1 + u * 1.45 + seed * 0.7) + 0.052 * pin * sin(t * 2.63
                    - v * 4.4 + u * 3.7 + seed * 1.3) + 0.018 * pin * sin(t * 5.17 - v * 7.2 - u * 5.9 + seed
                    * 2.1)) * amp
                billowZ = 0.068 * amp * pin * (0.65 + 0.35 * sin(t * 0.89 + seed)) + sailWave + push * pin
                swayX = (0.048 * pin * sin(t * 1.12 - v * 1.8 + seed * 0.9) + 0.018 * pin * cos(t * 2.91 - v * 3.8 + u
                    * 2.6)) * amp

                # Subtle arc foreshortening so billowing hem rises naturally rather than stretching
                hemLift = min(clothLen * 0.08, (billowZ * billowZ + swayX * swayX) / (2.2 * clothLen))
                scallop = -0.008 * v * (0.5 - 0.5 * cos(pleatPhase))

                midX[idx] = xRest + xPleat + swayX
                midY[idx] = headerY - v * clothLen + hemLift + scallop
                midZ[idx] = zPleat + billowZ

        # 2. Offset front/back walls along smooth cloth normal with exact Float32 dirty-check
        arr = posAttr.array
        dirty = not initialized

        for iv in irange(0, segsY, last=True):
            iv0 = iv - 1 if iv > 0 else 0
            iv1 = iv + 1 if iv < segsY else segsY
            for iu in irange(0, segsX, last=True):
                iu0 = iu - 1 if iu > 0 else 0
                iu1 = iu + 1 if iu < segsX else segsX
                f = iv * cols + iu
                bIdx = sideVerts + f

                iL = iv * cols + iu0
                iR = iv * cols + iu1
                iU = iv0 * cols + iu
                iD = iv1 * cols + iu

                ux = midX[iR] - midX[iL]
                uy = midY[iR] - midY[iL]
                uz = midZ[iR] - midZ[iL]
                vx = midX[iD] - midX[iU]
                vy = midY[iD] - midY[iU]
                vz = midZ[iD] - midZ[iU]

                # Outward front normal = dP/dv x dP/du (points toward +Z)
                nx = vy * uz - vz * uy
                ny = vz * ux - vx * uz
                nz = vx * uy - vy * ux
                nLen = math.hypot(nx, ny, nz)
                if nLen > 1e-8:
                    nx /= nLen
                    ny /= nLen
                    nz /= nLen
                else:
                    nx = 0
                    ny = 0
                    nz = 1

                cx = midX[f]
                cy = midY[f]
                cz = midZ[f]

                fx = fround(cx + nx * halfT)
                fy = fround(cy + ny * halfT)
                fz = fround(cz + nz * halfT)
                bx = fround(cx - nx * halfT)
                by = fround(cy - ny * halfT)
                bz = fround(cz - nz * halfT)

                fi = f * 3
                if at(arr, fi) != fx:
                    arr[fi] = fx
                    dirty = True
                if at(arr, fi + 1) != fy:
                    arr[fi + 1] = fy
                    dirty = True
                if at(arr, fi + 2) != fz:
                    arr[fi + 2] = fz
                    dirty = True

                bi = bIdx * 3
                if at(arr, bi) != bx:
                    arr[bi] = bx
                    dirty = True
                if at(arr, bi + 1) != by:
                    arr[bi + 1] = by
                    dirty = True
                if at(arr, bi + 2) != bz:
                    arr[bi + 2] = bz
                    dirty = True

        if dirty:
            if not initialized:
                K.ensureOutward(geo)
                initialized = True
            posAttr.needsUpdate = True
            geo.computeVertexNormals()
            geo.computeBoundingSphere()

    def setTime(t, breeze=undefined, *_):
        if breeze is undefined:
            breeze = 1
        return setWind(t, breeze)
    setWind(0, 1)

    tagFurniture(g, Obj(id=name, kind="curtain", solids=[solidSpan("curtain", -rodLen / 2, rodLen / 2, -height, 0.04,
        -0.09, 0.14)], grounded=False, corridorExempt=True))

    rod = K.anchor(g, f"{text(name)}.rodAnchor", 0, 0, 0)
    hem = K.anchor(g, f"{text(name)}.hemAnchor", 0, -height, 0)
    return expose(g, Obj(setWind=setWind, setTime=setTime), Obj(rod=rod, hem=hem, panel=clothMesh), Obj(width=width,
        height=height, folds=folds, rings=ringCount, rodY=0, hemY=-height))

# ── 8. Twilight Silhouette Flyers (Birds & Moths) ────────────────────────────
def createTwilightFlyers(K=undefined, parent=undefined, opts=undefined, *_):
    """Sculptural silhouette birds or nocturnal moths (`kind: 'bird' | 'moth'`) with
    articulated flapping wings, banking roll proportional to flight-path curvature,
    and smooth figure-8 or orbital flight paths via `api.setTime(t)`.
    """
    if opts is undefined:
        opts = Obj()
    kind = "moth" if opts.kind == "moth" else "bird"
    isMoth = kind == "moth"
    count = clamp(iround((6 if isMoth else 5) if nil(opts.count) else opts.count), 1, 24)
    orbitRadius = clamp((0.55 if isMoth else 2.1) if nil(opts.orbitRadius) else opts.orbitRadius, 0.18, 12.0)
    height = clamp((1.45 if isMoth else 2.6) if nil(opts.height) else opts.height, 0.3, 12.0)
    pathMode = opts.path if opts.path == "figure8" or opts.path == "orbit" else "orbit" if isMoth else "figure8"
    seed = default(opts.seed, 1)
    name = uid("TwilightFlyers", opts.name)
    m = K.m
    g = seat(K.anchor(parent, name), opts)

    bodyMat = K.mat("#473E35", 0.84, 0.04) if isMoth else K.mat("#3A3835", 0.72, 0.08)
    bodyMat.name = f"{kind}Body"
    wingMat = K.mat("#9B907E", 0.86, 0.02) if isMoth else K.mat("#58544E", 0.74, 0.06)
    wingMat.name = f"{kind}Wing"
    accentMat = K.mat("#6E6152", 0.86, 0.02) if isMoth else K.mat("#2A2826", 0.68, 0.10)
    accentMat.name = f"{kind}Accent"

    # Shared watertight sculpted geometries per flyer kind
    innerWingGeoL = innerWingGeoR = outerWingGeoL = outerWingGeoR = undefined
    hindWingGeoL = hindWingGeoR = tailGeo = antGeoL = antGeoR = undefined

    if isMoth:
        # Broad scalloped nocturnal moth forewings & hindwings
        innerWingGeoR = createSculptedBladeGeo(K, Obj(length=0.036, width=0.024, thickness=0.0018, arch=0.003,
            cup=0.001, sweep=-0.006, segsL=4, axis="x", profileFn=lambda u=undefined,
            *_: power(sin(pi * clamp(u * 0.96 + 0.02, 0.04, 0.98)), 0.55)))
        innerWingGeoL = innerWingGeoR.clone()
        innerWingGeoL.scale(-1, 1, 1)
        K.ensureOutward(innerWingGeoL)
        innerWingGeoL.computeVertexNormals()

        hindWingGeoR = createSculptedBladeGeo(K, Obj(length=0.024, width=0.017, thickness=0.0015, arch=0.0015,
            cup=0.0006, sweep=-0.012, segsL=4, axis="x", profileFn=lambda u=undefined,
            *_: power(sin(pi * clamp(u * 0.95 + 0.03, 0.04, 0.98)), 0.6)))
        hindWingGeoL = hindWingGeoR.clone()
        hindWingGeoL.scale(-1, 1, 1)
        K.ensureOutward(hindWingGeoL)
        hindWingGeoL.computeVertexNormals()

        antGeoR = createTaperedTubeGeo(K, [[0.002, 0.002, 0.011], [0.008, 0.006, 0.018], [0.013, 0.007, 0.024]],
            [0.0011, 0.0006], 5, 5)
        antGeoL = createTaperedTubeGeo(K, [[-0.002, 0.002, 0.011], [-0.008, 0.006, 0.018], [-0.013, 0.007, 0.024]],
            [0.0011, 0.0006], 5, 5)
    else:
        # Graceful architectural swift/dove 2-segment airfoil wings + tail fan
        innerWingGeoR = createSculptedBladeGeo(K, Obj(length=0.145, width=0.068, thickness=0.008, arch=0.010, cup=0.002,
            sweep=-0.022, segsL=5, axis="x", profileFn=lambda u=undefined, *_: lerp(0.95, 0.72, u)))
        innerWingGeoL = innerWingGeoR.clone()
        innerWingGeoL.scale(-1, 1, 1)
        K.ensureOutward(innerWingGeoL)
        innerWingGeoL.computeVertexNormals()

        outerWingGeoR = createSculptedBladeGeo(K, Obj(length=0.135, width=0.052, thickness=0.0052, arch=0.006,
            cup=0.0012, sweep=-0.048, segsL=5, axis="x", profileFn=lambda u=undefined, *_: max(0.16, 1 - 0.84 * power(u,
            0.9))))
        outerWingGeoL = outerWingGeoR.clone()
        outerWingGeoL.scale(-1, 1, 1)
        K.ensureOutward(outerWingGeoL)
        outerWingGeoL.computeVertexNormals()

        tailGeo = createSculptedBladeGeo(K, Obj(length=0.095, width=0.058, thickness=0.0042, arch=-0.004, cup=0.001,
            segsL=4, axis="z", profileFn=lambda u=undefined, *_: lerp(0.32, 1.0, u)))

    flyers = []
    for i in irange(count):
        fScale = 0.86 + 0.28 * hash01(seed, 5 + i)
        root = K.dynamic(g, f"{text(name)}.flyer.{i}", 0, height, 0)
        root.rotation.order = "YXZ"
        root.scale.setScalar(fScale)

        wingL = undefined
        wingR = undefined
        outerL = None
        outerR = None

        if isMoth:
            # Sculpted moth thorax & abdomen along +Z
            body = markAnimatedMesh(K.lathe(root, bodyMat, [[0, -0.016], [0.0038, -0.010], [0.0052, 0.0], [0.0046,
                0.009], [0.0030, 0.014], [0, 0.016]], 0, 0, 0, 10), Obj(noCollide=True))
            body.rotation.x = pi / 2
            body.name = f"{text(name)}.mothBody.{i}"

            markAnimatedMesh(K.mesh(root, antGeoR, accentMat), Obj(noCollide=True)).name = f"{text(name)}.antR.{i}"
            markAnimatedMesh(K.mesh(root, antGeoL, accentMat), Obj(noCollide=True)).name = f"{text(name)}.antL.{i}"

            wingR = K.dynamic(root, f"{text(name)}.wingR.{i}", 0.003, 0.002, 0.004)
            markAnimatedMesh(K.mesh(wingR, innerWingGeoR, wingMat),
                Obj(noCollide=True)).name = f"{text(name)}.foreWingR.{i}"
            markAnimatedMesh(K.mesh(wingR, hindWingGeoR, accentMat, 0, -0.0008, -0.009),
                Obj(noCollide=True)).name = f"{text(name)}.hindWingR.{i}"

            wingL = K.dynamic(root, f"{text(name)}.wingL.{i}", -0.003, 0.002, 0.004)
            markAnimatedMesh(K.mesh(wingL, innerWingGeoL, wingMat),
                Obj(noCollide=True)).name = f"{text(name)}.foreWingL.{i}"
            markAnimatedMesh(K.mesh(wingL, hindWingGeoL, accentMat, 0, -0.0008, -0.009),
                Obj(noCollide=True)).name = f"{text(name)}.hindWingL.{i}"
        else:
            # Streamlined bird fuselage along +Z
            body = markAnimatedMesh(K.lathe(root, bodyMat, [[0, -0.095], [0.012, -0.068], [0.025, -0.015], [0.028,
                0.032], [0.020, 0.072], [0.013, 0.095], [0, 0.105]], 0, 0, 0, 12), Obj(noCollide=True))
            body.rotation.x = pi / 2
            body.name = f"{text(name)}.birdBody.{i}"

            beak = markAnimatedMesh(K.lathe(root, accentMat, [[0, 0], [0.006, 0], [0.0024, 0.022], [0, 0.030]], 0,
                0.002, 0.098, 8), Obj(noCollide=True))
            beak.rotation.x = pi / 2
            beak.name = f"{text(name)}.beak.{i}"

            tail = markAnimatedMesh(K.mesh(root, tailGeo, accentMat, 0, 0.002, -0.082), Obj(noCollide=True))
            tail.rotation.y = pi
            tail.name = f"{text(name)}.tail.{i}"

            # 2-segment articulated wings (shoulder -> wrist)
            wingR = K.dynamic(root, f"{text(name)}.wingR.{i}", 0.018, 0.006, 0.016)
            markAnimatedMesh(K.mesh(wingR, innerWingGeoR, wingMat),
                Obj(noCollide=True)).name = f"{text(name)}.innerWingR.{i}"
            outerR = K.dynamic(wingR, f"{text(name)}.outerWingR.{i}", 0.142, 0.004, -0.020)
            markAnimatedMesh(K.mesh(outerR, outerWingGeoR, accentMat),
                Obj(noCollide=True)).name = f"{text(name)}.outerWingRMesh.{i}"

            wingL = K.dynamic(root, f"{text(name)}.wingL.{i}", -0.018, 0.006, 0.016)
            markAnimatedMesh(K.mesh(wingL, innerWingGeoL, wingMat),
                Obj(noCollide=True)).name = f"{text(name)}.innerWingL.{i}"
            outerL = K.dynamic(wingL, f"{text(name)}.outerWingL.{i}", -0.142, 0.004, -0.020)
            markAnimatedMesh(K.mesh(outerL, outerWingGeoL, accentMat),
                Obj(noCollide=True)).name = f"{text(name)}.outerWingLMesh.{i}"

        flyers.append(Obj(root=root, wingL=wingL, wingR=wingR, outerL=outerL, outerR=outerR,
            rx=orbitRadius * (0.78 + 0.36 * hash01(seed, 19 + i)), rz=orbitRadius * (0.85 if isMoth else 0.72) * (0.78
            + 0.36 * hash01(seed, 31 + i)), baseY=height + (hash01(seed, 43 + i) - 0.5) * (0.38 if isMoth else 0.65),
            ampY=(0.14 if isMoth else 0.24) * (0.7 + 0.6 * hash01(seed, 53 + i)), omega=(1.45 if isMoth else 0.48)
            * (0.84 + 0.32 * hash01(seed, 67 + i)) * (1 if i % 2 == 0 else -1), phase=div(i * tau, count) + hash01(seed,
            79 + i) * 0.6, rotPath=(hash01(seed, 89 + i) - 0.5) * 0.85, flapFreq=7.8 + 2.4 * hash01(seed,
            101 + i) if isMoth else 2.8 + 0.75 * hash01(seed, 101 + i), flapPhase=hash01(seed, 113 + i) * tau))

    def evalPathPoint(fl, time, out):
        u = fl.omega * time + fl.phase
        lx = lz = undefined
        if pathMode == "figure8":
            # Smooth Lissajous figure-8 lemniscate
            lx = fl.rx * sin(u)
            lz = fl.rz * 0.78 * sin(2 * u)
        else:
            # Gently modulated organic orbital loop
            rMod = 1 + 0.12 * sin(2 * u + fl.flapPhase)
            lx = fl.rx * rMod * cos(u)
            lz = fl.rz * rMod * sin(u)
        cR = cos(fl.rotPath)
        sR = sin(fl.rotPath)
        out[0] = lx * cR - lz * sR
        out[1] = fl.baseY + fl.ampY * sin(u * 1.5 + fl.flapPhase) + (0.035 * sin(u * 4.3 + fl.phase) if isMoth else 0)
        out[2] = lx * sR + lz * cR

    _p0 = [0, 0, 0]
    _pPrev = [0, 0, 0]
    _pNext = [0, 0, 0]

    def setTime(t, *_):
        dt = 0.008
        inv2Dt = 1 / (2 * dt)
        invDt2 = 1 / (dt * dt)

        for i in range(len(flyers)):
            fl = flyers[i]
            evalPathPoint(fl, t, _p0)
            evalPathPoint(fl, t - dt, _pPrev)
            evalPathPoint(fl, t + dt, _pNext)

            vx = (_pNext[0] - _pPrev[0]) * inv2Dt
            vy = (_pNext[1] - _pPrev[1]) * inv2Dt
            vz = (_pNext[2] - _pPrev[2]) * inv2Dt

            ax = (_pNext[0] - 2 * _p0[0] + _pPrev[0]) * invDt2
            az = (_pNext[2] - 2 * _p0[2] + _pPrev[2]) * invDt2

            vHoriz = math.hypot(vx, vz)
            yaw = math.atan2(vx, vz)
            # Local +Z forward: nose up corresponds to negative rotation.x
            pitch = clamp(-math.atan2(vy, max(1e-4, vHoriz)), -0.58, 0.58)

            # Signed horizontal curvature kappa = (vz * ax - vx * az) / vHoriz^3
            # Banking roll proportional to curvature (banks cleanly into every turn)
            denom = max(1e-4, vHoriz * vHoriz * vHoriz)
            kappa = (vz * ax - vx * az) / denom
            bankGain = 0.55 if isMoth else 1.15
            maxBank = 0.48 if isMoth else 0.72
            roll = clamp(-math.atan(bankGain * vHoriz * vHoriz * kappa / 3.2), -maxBank, maxBank)

            fl.root.position.set(_p0[0], _p0[1], _p0[2])
            fl.root.rotation.set(pitch, yaw, roll)

            if isMoth:
                beat = sin(tau * fl.flapFreq * t + fl.flapPhase)
                flap = 0.14 + 0.68 * beat
                fl.wingR.rotation.z = flap
                fl.wingL.rotation.z = -flap
            else:
                # Birds modulate wingbeat amplitude with climb rate & graceful intermittent glide cadence
                glideCadence = 0.55 + 0.45 * sin(t * 0.72 + fl.phase * 1.7)
                climbBoost = clamp(0.65 + vy * 0.85, 0.18, 1.15)
                strokeAmp = clamp(0.56 * glideCadence * climbBoost, 0.08, 0.64)
                phase = tau * fl.flapFreq * t + fl.flapPhase
                innerAngle = strokeAmp * sin(phase) + 0.06
                outerLag = strokeAmp * 0.68 * sin(phase - 0.62) - 0.08

                fl.wingR.rotation.z = innerAngle
                fl.wingL.rotation.z = -innerAngle
                fl.outerR.rotation.z = outerLag
                fl.outerL.rotation.z = -outerLag

    setTime(0)

    tagFurniture(g, Obj(id=name, kind="twilight_flyers", solids=[solidBox("flightEnvelope", 0, height, 0,
        orbitRadius * 2.5, 1.4, orbitRadius * 2.5)], grounded=False, corridorExempt=True))

    return expose(g, Obj(setTime=setTime), Obj(flyers=[f.root for f in flyers]), Obj(kind=kind, count=count,
        orbitRadius=orbitRadius, height=height, path=pathMode, seed=seed))

# ── 9. Frozen Organics Catalog Manifest ──────────────────────────────────────
ORGANICS_CATALOG = freeze_data(Obj(createBotanicalTree=createBotanicalTree, createPottedBotanical=createPottedBotanical,
    createReedCluster=createReedCluster, createWaterRippleSurface=createWaterRippleSurface,
    createLivingFlameAndEmbers=createLivingFlameAndEmbers, createSunbeamDustMotes=createSunbeamDustMotes,
    createLinenCurtain=createLinenCurtain, createTwilightFlyers=createTwilightFlyers))
