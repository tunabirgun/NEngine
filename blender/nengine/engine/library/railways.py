# SPDX-License-Identifier: MIT
# Translated from src/library/railways.js. Do not edit.
"""NEngine Parametric Railway Track & Infrastructure Library

Smooth G2 3D track splines (straight, spiral-eased curve, s_curve, vertical grade,
closed loop, and arbitrary 3D natural-cubic-spline waypoints) with exact arc-length
parameterization `sampleRailway(track, s)`.

Five watertight 2-manifold railway types grounded flush at y = 0 with deterministic
procedural DataTextures:
  1. ballast_timber           (1.435 m standard gauge, UIC 60 Vignoles rails, 0.60 m sleepers)
  2. modern_concrete_catenary (1.435 m electrified, concrete sleepers, upright H-masts,
                               straight tensioned span chords, terminal tension weights & 5.20 m wire)
  3. street_grooved_tramway   (1.435 m flush granite-sett paving with grooved twin tram rails,
                               rail-edge joints, cast-iron drains & worn traction strip)
  4. narrow_gauge_industrial  (1.000 m narrow gauge mountain/quarry timber-sleeper track)
  5. stone_viaduct            (1.435 m multi-arch ashlar masonry railway viaduct with upright
                               piers, wedge voussoir arch rings & hollow pedestrian refuges)

Units: 1:1 metres, Y-up, right-handed, forward +Z along track tangent.
"""
import math
from ..js import (Float64Array, JsTypeError, Obj, RangeError, Uint8Array, at, default, div, fields, freeze_data,
    from_entries, get, i32, includes, irange, iround, is_finite, is_object, join, length as js_length, merge, rem,
    reverse, set_item, sign, slice_of, splice, take, text, truthy, undefined)
from ..core import three as T
from ..core.math import (clamp, lerp, hash2, smoothNoise2, pi)
from ..validation.spatial_tags import tagSurface
from .physical import defineVariants
from .common import uid, seat, expose

GRAVITY = 9.80665
MAX_CANT_RAD = 6 * math.pi / 180  # Real mainline cant ceiling <= 6 degrees (~150 mm)
CONTACT_WIRE_ABOVE_RAIL = 5.2  # UIC / EN 50119 standard contact wire height above TOR (5.0-5.5 m)

RAILWAY_TYPES = freeze_data(["ballast_timber", "modern_concrete_catenary", "street_grooved_tramway",
    "narrow_gauge_industrial", "stone_viaduct"])

RAILWAY_SPECS = freeze_data(Obj(ballast_timber=freeze_data(Obj(id="ballast_timber",
    label="Ballasted Timber-Sleeper Standard Gauge", gauge=1.435, railHeadWidth=0.072, railHeight=0.172,
    railBaseWidth=0.150, railWebWidth=0.0165, sleeperPitch=0.60, sleeperWidth=2.60, sleeperDepth=0.26,
    sleeperHeight=0.16, ballastBottomWidth=4.40, ballastTopWidth=3.16, ballastHeight=0.24, railTopY=0.492,
    electrified=False, contactWireAboveRail=None, era=[1840, None])),
    modern_concrete_catenary=freeze_data(Obj(id="modern_concrete_catenary",
    label="Modern Concrete-Sleeper Electrified Catenary", gauge=1.435, railHeadWidth=0.072, railHeight=0.172,
    railBaseWidth=0.150, railWebWidth=0.0165, sleeperPitch=0.60, sleeperWidth=2.52, sleeperDepth=0.28,
    sleeperHeight=0.20, ballastBottomWidth=4.50, ballastTopWidth=3.24, ballastHeight=0.22, railTopY=0.512,
    electrified=True, contactWireAboveRail=CONTACT_WIRE_ABOVE_RAIL, mastPitch=24.0, mastOffsetX=2.68, mastHeight=7.45,
    staggerMax=0.16, era=[1955, None])), street_grooved_tramway=freeze_data(Obj(id="street_grooved_tramway",
    label="Flush Granite-Sett Grooved Street Tramway", gauge=1.435, railHeadWidth=0.068, railHeight=0.142,
    railBaseWidth=0.140, railWebWidth=0.016, sleeperPitch=0.75, streetWidth=4.80, streetHeight=0.140, railTopY=0.142,
    electrified=False, contactWireAboveRail=None, era=[1885, None])),
    narrow_gauge_industrial=freeze_data(Obj(id="narrow_gauge_industrial",
    label="Narrow-Gauge Industrial & Mountain Railway", gauge=1.000, railHeadWidth=0.056, railHeight=0.125,
    railBaseWidth=0.105, railWebWidth=0.014, sleeperPitch=0.55, sleeperWidth=1.86, sleeperDepth=0.22,
    sleeperHeight=0.14, ballastBottomWidth=3.10, ballastTopWidth=2.18, ballastHeight=0.20, railTopY=0.380,
    electrified=False, contactWireAboveRail=None, era=[1865, None])), stone_viaduct=freeze_data(Obj(id="stone_viaduct",
    label="Multi-Arch Ashlar Stone Railway Viaduct", gauge=1.435, railHeadWidth=0.072, railHeight=0.172,
    railBaseWidth=0.150, railWebWidth=0.0165, sleeperPitch=0.60, sleeperWidth=2.60, sleeperDepth=0.26,
    sleeperHeight=0.16, ballastBottomWidth=4.10, ballastTopWidth=3.16, ballastHeight=0.24, defaultDeckHeight=3.60,
    viaductWidth=5.20, archSpan=7.20, pierWidth=1.80, parapetHeight=1.05, railTopYOffset=0.492, electrified=False,
    contactWireAboveRail=None, era=[1835, None]))))

RAILWAY_SOURCES = freeze_data(Obj(EN13674="EN 13674-1 / UIC 860, Vignoles 60E1 (UIC 60) standard railway rail profile (172 mm height, 72 mm head, 150 mm foot)",
    EN50119="EN 50119, Railway applications - Fixed installations - Electric traction overhead contact lines (5.0-5.5 m nominal wire height)",
    UIC703="UIC Code 703 / Standard 1435 mm gauge and 1000 mm metre-gauge track geometry and superelevation cant conventions"))

RAILWAY_VARIANTS = defineVariants([Obj(id="roof.railway_ballast_timber", family="roof", form="iron",
    label="Ballasted Timber-Sleeper Track (10 m Module)", eraStart=1840, eraEnd=None, culture=["european", "american",
    "industrial"], style="ballast_timber", status="original", dims=Obj(w=4.40, d=10.0, h=0.492, basis="spec",
    src="EN13674"), materials=["granite", "oak", "steel"], mass=Obj(value=18500, lo=12000, hi=26000, basis="calc",
    src="EN13674"), src=["EN13674", "UIC703"], factory="createRailwayTrack", options=Obj(type="ballast_timber",
    length=10)), Obj(id="roof.railway_modern_concrete_catenary", family="roof", form="iron",
    label="Modern Concrete Electrified Catenary Track (10 m Module)", eraStart=1955, eraEnd=None, culture=["european",
    "east_asian", "modern"], style="modern_concrete_catenary", status="original", dims=Obj(w=5.80, d=10.0, h=7.45,
    basis="spec", src="EN50119"), materials=["concrete", "steel", "copper"], mass=Obj(value=24000, lo=16000, hi=34000,
    basis="calc", src="EN50119"), src=["EN13674", "EN50119"], factory="createRailwayTrack",
    options=Obj(type="modern_concrete_catenary", length=10)), Obj(id="stair.railway_street_grooved_tramway",
    family="stair", form="platform", label="Flush Granite-Sett Street Grooved Tramway (10 m Module)", eraStart=1885,
    eraEnd=None, culture=["european", "ottoman", "urban"], style="street_grooved_tramway", status="original",
    dims=Obj(w=4.80, d=10.0, h=0.142, basis="spec", src="UIC703"), materials=["granite", "steel"], mass=Obj(value=14800,
    lo=9000, hi=22000, basis="calc", src="UIC703"), src=["UIC703"], factory="createRailwayTrack",
    options=Obj(type="street_grooved_tramway", length=10)), Obj(id="roof.railway_narrow_gauge_industrial",
    family="roof", form="iron", label="Narrow-Gauge Industrial Track (10 m Module)", eraStart=1865, eraEnd=None,
    culture=["european", "alpine", "industrial"], style="narrow_gauge_industrial", status="original", dims=Obj(w=3.10,
    d=10.0, h=0.42, basis="spec", src="UIC703"), materials=["granite", "oak", "steel"], mass=Obj(value=9200, lo=6000,
    hi=14000, basis="calc", src="UIC703"), src=["UIC703"], factory="createRailwayTrack",
    options=Obj(type="narrow_gauge_industrial", length=10)), Obj(id="roof.railway_stone_viaduct", family="roof",
    form="iron", label="Ashlar Stone Masonry Railway Viaduct (10 m Module)", eraStart=1835, eraEnd=None,
    culture=["european", "victorian", "alpine"], style="stone_viaduct", status="original", dims=Obj(w=5.20, d=10.0,
    h=4.65, basis="spec", src="UIC703"), materials=["limestone", "granite", "steel"], mass=Obj(value=165000, lo=110000,
    hi=198000, basis="calc", src="UIC703"), src=["UIC703", "EN13674"], factory="createRailwayTrack",
    options=Obj(type="stone_viaduct", length=10))], Obj(sources=RAILWAY_SOURCES))

RAILWAY_CATALOG = freeze_data(from_entries([[type_, freeze_data(Obj(type=type_, label=RAILWAY_SPECS[type_].label,
    gauge=RAILWAY_SPECS[type_].gauge, electrified=RAILWAY_SPECS[type_].electrified, era=RAILWAY_SPECS[type_].era,
    factory="createRailwayTrack"))] for type_ in RAILWAY_TYPES]))

# ── Deterministic Procedural DataTextures ────────────────────────────────────
def makeDataTexture(width, height, repeatX, repeatY, painter):
    pixels = Uint8Array(width * height * 4)
    for row in irange(height):
        v = div(row + 0.5, height)
        for col in irange(width):
            u = div(col + 0.5, width)
            r, g, b = take(painter(u, v, col, row), 3)
            idx = (row * width + col) * 4
            pixels[idx] = clamp(iround(r), 0, 255)
            pixels[idx + 1] = clamp(iround(g), 0, 255)
            pixels[idx + 2] = clamp(iround(b), 0, 255)
            pixels[idx + 3] = 255
    tex = T.DataTexture(pixels, width, height)
    tex.colorSpace = T.SRGBColorSpace
    tex.wrapS = T.RepeatWrapping
    tex.wrapT = T.RepeatWrapping
    tex.repeat.set(repeatX, repeatY)
    tex.generateMipmaps = True
    tex.minFilter = T.LinearMipmapLinearFilter
    tex.magFilter = T.LinearFilter
    tex.anisotropy = 4
    tex.needsUpdate = True
    return tex

def getRailwayMaterials(K):
    cache = K._railwayMats or set_item(K, "_railwayMats", Obj())
    if cache.ready:
        return cache

    # 1. Crushed granite ballast
    def fn(u, v, *_):
        gx = u * 28
        gz = v * 28
        ix = math.floor(gx)
        iz = math.floor(gz)
        minD = 9
        cellH = 0.5
        for dx in range(-1, 1 + 1):
            for dz in range(-1, 1 + 1):
                cx = rem(rem(ix + dx, 28) + 28, 28)
                cz = rem(rem(iz + dz, 28) + 28, 28)
                px = ix + dx + 0.15 + 0.7 * hash2(cx, cz, 11)
                pz = iz + dz + 0.15 + 0.7 * hash2(cx, cz, 23)
                d = math.hypot(gx - px, gz - pz)
                if d < minD:
                    minD = d
                    cellH = hash2(cx, cz, 47)
        fine = smoothNoise2(u, v, 40, 40, 19)
        crevice = clamp(1 - minD * 0.92, 0.35, 1.0)
        tone = (78 + cellH * 66 + (fine - 0.5) * 26) * crevice
        warm = 12 if cellH > 0.72 else -8 if cellH < 0.24 else 2
        return [tone + warm, tone + warm * 0.65 - 2, tone - 6 - warm * 0.3]
    ballastTex = makeDataTexture(256, 256, 1, 1, fn)
    cache.ballast = K.mat("#FFFFFF", 0.94, 0, Obj(map=ballastTex, name="railwayBallast"))

    # 2. Weathered creosote timber sleeper grain
    def fn_2(u, v, *_):
        grain = smoothNoise2(u, v, 18, 6, 31) * 0.55 + smoothNoise2(u, v, 54, 12, 71) * 0.3
        split = abs(math.sin(v * 22 + grain * 4.5)) ** 10
        base = 54 + grain * 42 - split * 28
        return [base * 1.18, base * 0.94, base * 0.72]
    sleeperWoodTex = makeDataTexture(256, 128, 1, 1, fn_2)
    cache.timberSleeper = K.mat("#FFFFFF", 0.88, 0, Obj(map=sleeperWoodTex, name="timberSleeper"))

    # 3. Prestressed concrete sleeper texture
    def fn_3(u, v, *_):
        speckle = smoothNoise2(u, v, 36, 36, 97) * 0.6 + hash2(math.floor(u * 128), math.floor(v * 128), 13) * 0.4
        streak = smoothNoise2(u, v, 8, 4, 41)
        base = 166 + (speckle - 0.5) * 28 + (streak - 0.5) * 14
        return [base + 3, base + 1, base - 4]
    concreteTex = makeDataTexture(128, 128, 1, 1, fn_3)
    cache.concrete = K.mat("#FFFFFF", 0.86, 0, Obj(map=concreteTex, name="railwayConcrete"))

    # 4. Granite-sett cobblestone street paving (outer shoulders + worn center traction strip)
    def makeCobbleTex(worn=False):
        def fn(u, v, *_):
            rows = 16
            cols = 10
            ry = v * rows
            row = math.floor(ry)
            fy = ry - row
            rx = u * cols + rem(row, 2) * 0.5
            col = math.floor(rx)
            fx = rx - col
            mx = min(fx, 1 - fx)
            my = min(fy, 1 - fy)
            mortar = mx < 0.065 or my < 0.085
            h = hash2(rem(rem(col, cols) + cols, cols), rem(rem(row, rows) + rows, rows), 59)
            n = smoothNoise2(u, v, 48, 48, 83)
            if mortar:
                m = (54 if worn else 66) + (n - 0.5) * 14
                return [m + 4, m + 1, m - 4]
            bevel = clamp(min(mx / 0.14, my / 0.16), 0.72, 1.0)
            # Worn center paving between tram rails has darker oil/brake-dust patina & polished wheel tracks
            oilBand = 1 - 0.18 * math.exp(-((u - 0.5) * 3.2) ** 2) if worn else 1
            c = (110 + h * 42 + (n - 0.5) * 16) * bevel * oilBand
            return [c + 6, c + 3, c - 3]
        return makeDataTexture(256, 256, 1, 1, fn)
    cache.graniteCobble = K.mat("#FFFFFF", 0.82, 0.02, Obj(map=makeCobbleTex(False), name="tramwayCobble"))
    cache.graniteCobbleWorn = K.mat("#FFFFFF", 0.68, 0.06, Obj(map=makeCobbleTex(True), name="tramwayCobbleWorn"))
    cache.railJoint = K.mat("#2F3134", 0.86, 0.04, Obj(name="tramwayJoint"))
    cache.drainGrate = K.mat("#3A3E42", 0.56, 0.74, Obj(name="tramwayDrain"))

    # 5. Ashlar limestone/sandstone viaduct masonry:
    # 5 blocks wide x 10 courses tall per UV tile -> at 3.0 m x 3.0 m world projection,
    # every stone block is uniformly 0.60 m wide x 0.30 m tall with horizontal courses!
    def fn_4(u, v, *_):
        rows = 10
        cols = 5
        ry = v * rows
        row = math.floor(ry)
        fy = ry - row
        rx = u * cols + rem(row, 2) * 0.5
        col = math.floor(rx)
        fx = rx - col
        mortar = fx < 0.028 or fx > 0.972 or fy < 0.045 or fy > 0.955
        blockH = hash2(rem(rem(col, cols) + cols, cols), rem(rem(row, rows) + rows, rows), 103)
        grain = smoothNoise2(u, v, 32, 32, 127)
        weather = smoothNoise2(u, v, 6, 14, 151)
        if mortar:
            m = 104 + (grain - 0.5) * 12
            return [m + 4, m, m - 7]
        base = 152 + blockH * 28 + (grain - 0.5) * 14 - weather * 16
        return [base + 14, base + 7, base - 8]
    ashlarTex = makeDataTexture(256, 256, 1, 1, fn_4)
    cache.ashlarStone = K.mat("#FFFFFF", 0.87, 0, Obj(map=ashlarTex, name="viaductAshlar"))

    # 6. Oxidized rail web/foot steel + bright polished running railhead steel
    cache.railWeb = K.mat("#584032", 0.68, 0.52, Obj(name="railWebSteel"))
    cache.railHead = K.mat("#C8CED6", 0.22, 0.90, Obj(name="railHeadSteel"))
    cache.tiePlate = K.mat("#3A322D", 0.64, 0.62, Obj(name="ironTiePlate"))
    cache.galvSteel = K.mat("#8E969E", 0.42, 0.78, Obj(name="catenarySteel"))
    cache.darkIron = K.mat("#3C4147", 0.54, 0.76, Obj(name="catenaryWeightIron"))
    cache.insulator = K.mat("#6E3524", 0.24, 0.08, Obj(name="ceramicInsulator"))
    cache.copperWire = K.mat("#54645C", 0.36, 0.82, Obj(name="catenaryWire"))
    cache.curbStone = K.mat("#9E998E", 0.86, 0, Obj(name="curbGranite"))
    cache.voussoirStone = K.mat("#B4AA98", 0.86, 0, Obj(name="viaductVoussoirStone"))
    cache.viaductMortar = K.mat("#7A7368", 0.96, 0, Obj(name="viaductMortar"))

    cache.ready = True
    return cache

# ── 2D Simple Polygon Ear-Clipping Triangulator (Watertight End Caps) ────────
def polygonSignedArea2D(pts):
    a = 0
    for i in range(len(pts)):
        p = pts[i]
        q = pts[rem(i + 1, len(pts))]
        a += p[0] * q[1] - q[0] * p[1]
    return 0.5 * a

def pointInTri2D(p, a, b, c):
    def cross(u, v=undefined, w=undefined):
        return (v[0] - u[0]) * (w[1] - u[1]) - (v[1] - u[1]) * (w[0] - u[0])
    d1 = cross(a, b, p)
    d2 = cross(b, c, p)
    d3 = cross(c, a, p)
    return d1 >= -1e-10 and d2 >= -1e-10 and d3 >= -1e-10

def triangulateSimplePolygon2D(pts):
    n = js_length(pts)
    if n < 3:
        return []
    ccw = polygonSignedArea2D(pts) >= 0
    ring = []
    for i in irange(n):
        ring.append(i if ccw else n - 1 - i)
    tris = []
    guard = n * n + 8
    while len(ring) > 3 and (guard := guard - 1) + 1 > 0:
        clipped = False
        i = 0
        while i < len(ring):
            ia = at(ring, rem(i + len(ring) - 1, len(ring)))
            ib = ring[i]
            ic = ring[rem(i + 1, len(ring))]
            a = pts[ia]
            b = pts[ib]
            c = pts[ic]
            cross = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
            if cross <= 1e-11:
                i += 1
                continue
            inside = False
            for j in range(len(ring)):
                k = ring[j]
                if k == ia or k == ib or k == ic:
                    continue
                if pointInTri2D(pts[k], a, b, c):
                    inside = True
                    break
            if inside:
                i += 1
                continue
            tris.append([ia, ib, ic])
            splice(ring, i, 1)
            clipped = True
            break
            i += 1
        if not clipped:
            break
    if len(ring) == 3:
        tris.append([ring[0], ring[1], ring[2]])
    return tris

def buildClosedSweepGeometry(K, profile, frames, opts=undefined):
    """Builds a strictly closed, outward-wound 2-manifold BufferGeometry by sweeping a
    simple 2D polygon `profile` ([[px, py], ...]) along an array of frames `{ pos, binormal, normal, s }`.
    Options:
      - `flatBottomY`: keeps the bottom profile edge flush on horizontal ground `groundPos.y + flatBottomY`
      - `swapUV`: swaps U (along track `s`) and V (profile perimeter / height) so masonry courses stay horizontal!
      - `upright`: uses strictly horizontal lateral + world-up `(0, 1, 0)` instead of canted normal/binormal.
    """
    closedLoop, uvScaleU, uvScaleV, flatBottomY, swapUV, upright = fields(opts, closedLoop=False, uvScaleU=1,
        uvScaleV=1, flatBottomY=None, swapUV=False, upright=False)
    pts = reverse(slice_of(profile)) if polygonSignedArea2D(profile) < 0 else slice_of(profile)
    M = len(pts)
    N = len(frames)
    perim = [0]
    for j in range(M):
        a = pts[j]
        b = pts[rem(j + 1, M)]
        perim.append(perim[j] + math.hypot(b[0] - a[0], b[1] - a[1]))

    minProfileY = math.inf
    for j in range(M):
        if pts[j][1] < minProfileY:
            minProfileY = pts[j][1]

    verts = []
    uvs = []
    idx = []

    for i in range(N):
        f = frames[i]
        bx = f.binormal.x
        by = f.binormal.y
        bz = f.binormal.z
        nx = f.normal.x
        ny = f.normal.y
        nz = f.normal.z
        px0 = f.pos.x
        py0 = f.pos.y
        pz0 = f.pos.z
        bHorizLen = got if truthy(got := math.hypot(bx, bz)) else 1
        bhx = bx / bHorizLen
        bhz = bz / bHorizLen
        for j in range(M):
            lx = pts[j][0]
            ly = pts[j][1]
            if flatBottomY is not None and abs(ly - minProfileY) < 1e-4:
                verts.extend([f.groundPos.x + lx * bhx, f.groundPos.y + flatBottomY, f.groundPos.z + lx * bhz])
            elif upright:
                verts.extend([f.groundPos.x + lx * bhx, py0 + ly, f.groundPos.z + lx * bhz])
            else:
                verts.extend([px0 + lx * bx + ly * nx, py0 + lx * by + ly * ny, pz0 + lx * bz + ly * nz])
            if swapUV:
                # U runs along track length s (horizontal), V runs vertically with profile height (horizontal stone courses!)
                uvs.extend([f.s * uvScaleU, (ly - minProfileY) * uvScaleV])
            else:
                uvs.extend([perim[j] * uvScaleU, f.s * uvScaleV])

    segCount = N if closedLoop else N - 1
    for i in range(segCount):
        r0 = i * M
        r1 = rem(i + 1, N) * M
        for j in range(M):
            jn = rem(j + 1, M)
            a = r0 + j
            b = r0 + jn
            c = r1 + jn
            d = r1 + j
            idx.extend([a, d, c, a, c, b])

    if not closedLoop:
        capTris = triangulateSimplePolygon2D(pts)
        for t in range(len(capTris)):
            a, b, c = take(capTris[t], 3)
            idx.extend([a, b, c])
        endBase = (N - 1) * M
        for t in range(len(capTris)):
            a, b, c = take(capTris[t], 3)
            idx.extend([endBase + a, endBase + c, endBase + b])

    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(verts, 3))
    geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
    geo.setIndex(idx)
    K.ensureOutward(geo)
    return geo

def makeVignolesProfile(cx, yTop, spec):
    h = spec.railHeight
    yBot = yTop - h
    hb = spec.railBaseWidth * 0.5
    hw = spec.railWebWidth * 0.5
    hh = spec.railHeadWidth * 0.5
    footH = h * 0.14
    headH = h * 0.26
    return [[cx - hb, yBot], [cx + hb, yBot], [cx + hb, yBot + footH * 0.6], [cx + hw, yBot + footH], [cx + hw,
        yTop - headH], [cx + hh, yTop - headH * 0.72], [cx + hh, yTop - 0.006], [cx + hh * 0.86, yTop], [cx - hh * 0.86,
        yTop], [cx - hh, yTop - 0.006], [cx - hh, yTop - headH * 0.72], [cx - hw, yTop - headH], [cx - hw,
        yBot + footH], [cx - hb, yBot + footH * 0.6]]

def makeRailCrownProfile(cx, yTop, spec):
    hh = spec.railHeadWidth * 0.45
    capH = 0.012
    return [[cx - hh * 0.96, yTop - capH], [cx + hh * 0.96, yTop - capH], [cx + hh * 0.88, yTop + 0.0005],
        [cx - hh * 0.88, yTop + 0.0005]]

def makeGroovedRailProfile(cx, yTop, sideSign):
    """Grooved tramway rail profile (A4): headW = 0.068 m matching spec.railHeadWidth so inner
    gauge face sits at exact |x| = halfRail - 0.034 = 0.7175 m (1.435 m exact standard gauge!).
    """
    yBot = yTop - 0.138
    grooveDepth = 0.042
    grooveW = 0.036
    headW = 0.068
    lipW = 0.022
    inDir = -sideSign
    outDir = sideSign
    xOut = cx + outDir * (headW * 0.5)
    xHeadIn = cx + inDir * (headW * 0.5)  # exact +/- 0.7175 m!
    xGrooveIn = xHeadIn + inDir * grooveW
    xLipIn = xGrooveIn + inDir * lipW
    return [[xOut, yBot], [xLipIn, yBot], [xLipIn, yTop - 0.004], [xGrooveIn, yTop - 0.004], [xGrooveIn,
        yTop - grooveDepth], [xHeadIn, yTop - grooveDepth], [xHeadIn, yTop], [xOut, yTop]]

# ── G2 Track Spline & Exact Arc-Length Parameterization ──────────────────────
def solveNaturalCubicSpline1D(ys):
    n = len(ys) - 1
    if n < 1:
        return [Obj(a=at(ys, 0) or 0, b=0, c=0, d=0)]
    if n == 1:
        return [Obj(a=ys[0], b=ys[1] - ys[0], c=0, d=0)]
    alpha = Float64Array(n + 1)
    for i in range(1, n):
        alpha[i] = 3 * (ys[i + 1] - 2 * ys[i] + at(ys, i - 1))
    l = Float64Array(n + 1)
    mu = Float64Array(n + 1)
    z = Float64Array(n + 1)
    l[0] = 1
    for i in range(1, n):
        l[i] = 4 - at(mu, i - 1)
        mu[i] = div(1, l[i])
        z[i] = div(alpha[i] - at(z, i - 1), l[i])
    l[n] = 1
    c = Float64Array(n + 1)
    b = Float64Array(n)
    d = Float64Array(n)
    for j in range(n - 1, -1, -1):
        c[j] = z[j] - mu[j] * c[j + 1]
        b[j] = ys[j + 1] - ys[j] - (c[j + 1] + 2 * c[j]) / 3
        d[j] = (c[j + 1] - c[j]) / 3
    segs = []
    for i in range(n):
        segs.append(Obj(a=ys[i], b=b[i], c=c[i], d=d[i]))
    return segs

def evalCubicSeg(seg, u):
    return seg.a + u * (seg.b + u * (seg.c + u * seg.d))

def evalCubicDeriv(seg, u):
    return seg.b + u * (2 * seg.c + 3 * u * seg.d)

def evalCubicSecond(seg, u):
    return 2 * seg.c + 6 * u * seg.d

def buildCenterlineTable(opts):
    layout, length, radius, angle, turnSign, spiralLength, maxGrade, waypoints, closed, step = fields(opts,
        layout="straight", length=60, radius=75, angle=undefined, turnSign=1, spiralLength=12, maxGrade=0.028,
        waypoints=None, closed=False, step=0.25)
    if angle is undefined:
        angle = math.pi / 3
    samples = []

    if isinstance(waypoints, list) and len(waypoints) >= 2:
        pts = [p if isinstance(p, list) else [get(p, "x"), default(get(p, "y"), 0), get(p, "z")] for p in waypoints]
        xs = solveNaturalCubicSpline1D([p[0] for p in pts])
        ys = solveNaturalCubicSpline1D([p[1] for p in pts])
        zs = solveNaturalCubicSpline1D([p[2] for p in pts])
        segCount = len(pts) - 1
        subPerSeg = 32
        totalS = 0
        prevX = pts[0][0]
        prevY = pts[0][1]
        prevZ = pts[0][2]

        for seg in range(segCount):
            kEnd = subPerSeg if seg == segCount - 1 else subPerSeg - 1
            for k in range(kEnd + 1):
                u = div(k, subPerSeg)
                x_2 = evalCubicSeg(xs[seg], u)
                y = evalCubicSeg(ys[seg], u)
                z_2 = evalCubicSeg(zs[seg], u)
                if len(samples) > 0:
                    totalS += math.hypot(x_2 - prevX, y - prevY, z_2 - prevZ)
                prevX = x_2
                prevY = y
                prevZ = z_2
                dx = evalCubicDeriv(xs[seg], u)
                dy = evalCubicDeriv(ys[seg], u)
                dz = evalCubicDeriv(zs[seg], u)
                ddx = evalCubicSecond(xs[seg], u)
                ddz = evalCubicSecond(zs[seg], u)
                horizSpeed = got if truthy(got := math.hypot(dx, dz)) else 1
                speed3 = got_2 if truthy(got_2 := math.hypot(dx, dy, dz)) else 1
                curvature = div(dz * ddx - dx * ddz, horizSpeed ** 3)
                heading = math.atan2(dx, dz)
                grade = dy / speed3
                samples.append(Obj(s=totalS, x=x_2, y=y, z=z_2, heading=heading, curvature=curvature, grade=grade))
        return Obj(samples=samples, totalLength=totalS, closed=closed)

    totalL = length
    def kappaFn(*_):
        return 0
    def yFn(*_):
        return 0
    def gradeFn(*_):
        return 0
    isClosed = closed

    if layout == "straight":
        totalL = max(4, length)
    elif layout == "grade":
        totalL = max(20, length)
        amp = maxGrade * totalL / 2
        def yFn_2(s, *_):
            u = clamp(div(s, totalL), 0, 1)
            return amp * (0.5 - 0.5 * math.cos(math.pi * u))
        yFn = yFn_2
        def gradeFn_2(s, *_):
            u = clamp(div(s, totalL), 0, 1)
            return div(amp * math.pi * 0.5, totalL) * math.sin(math.pi * u)
        gradeFn = gradeFn_2
    elif layout == "curve":
        R = max(28, radius)
        kMax = (1 if turnSign >= 0 else -1) / R
        absAng = abs(angle)
        Lsp = min(spiralLength, R * absAng * 0.45)
        Larc = max(0, R * absAng - Lsp)
        Llead = max(6, (length - (2 * Lsp + Larc)) * 0.5)
        totalL = 2 * Llead + 2 * Lsp + Larc
        s1 = Llead
        s2 = s1 + Lsp
        s3 = s2 + Larc
        s4 = s3 + Lsp
        def kappaFn_2(s, *_):
            if s <= s1 or s >= s4:
                return 0
            if s < s2:
                return kMax * div(s - s1, Lsp)
            if s <= s3:
                return kMax
            return kMax * div(s4 - s, Lsp)
        kappaFn = kappaFn_2
    elif layout == "s_curve":
        R = max(32, radius)
        kMax_2 = (1 if turnSign >= 0 else -1) / R
        absAng = abs(angle) * 0.6
        Lsp_2 = min(spiralLength, R * absAng * 0.45)
        Larc = max(4, R * absAng - Lsp_2)
        Llead = 8
        Lmid = 6
        halfSpan = Lsp_2 + Larc + Lsp_2
        totalL = 2 * Llead + 2 * halfSpan + Lmid
        a0 = Llead
        a1 = a0 + Lsp_2
        a2 = a1 + Larc
        a3 = a2 + Lsp_2
        b0 = a3 + Lmid
        b1 = b0 + Lsp_2
        b2 = b1 + Larc
        b3 = b2 + Lsp_2
        def kappaFn_3(s, *_):
            if s > a0 and s < a3:
                if s < a1:
                    return kMax_2 * div(s - a0, Lsp_2)
                if s <= a2:
                    return kMax_2
                return kMax_2 * div(a3 - s, Lsp_2)
            if s > b0 and s < b3:
                if s < b1:
                    return -kMax_2 * div(s - b0, Lsp_2)
                if s <= b2:
                    return -kMax_2
                return -kMax_2 * div(b3 - s, Lsp_2)
            return 0
        kappaFn = kappaFn_3
    elif layout == "loop":
        isClosed = True
        R = max(32, radius)
        Lstr = max(18, length * 0.25)
        Larc_2 = math.pi * R
        totalL = 2 * Lstr + 2 * Larc_2
        kMax_3 = (1 if turnSign >= 0 else -1) / R
        sA = Lstr
        sB = sA + Larc_2
        sC = sB + Lstr
        easeLen = min(6, Larc_2 * 0.12)
        def turnK(u, span):
            boost = div(span, span - easeLen)
            if u < easeLen:
                return kMax_3 * boost * (0.5 - 0.5 * math.cos(math.pi * u / easeLen))
            if u > span - easeLen:
                return kMax_3 * boost * (0.5 - 0.5 * math.cos(math.pi * (span - u) / easeLen))
            return kMax_3 * boost
        def kappaFn_4(s, *_):
            sw = rem(rem(s, totalL) + totalL, totalL)
            if sw >= sA and sw < sB:
                return turnK(sw - sA, Larc_2)
            if sw >= sC:
                return turnK(sw - sC, Larc_2)
            return 0
        kappaFn = kappaFn_4

    N = max(16, math.ceil(div(totalL, step)))
    ds = totalL / N
    x = 0
    z = 0
    h = 0
    for i in range(N + 1):
        s = i * ds
        y = yFn(s)
        grade = gradeFn(s)
        k = kappaFn(s)
        samples.append(Obj(s=s, x=x, y=y, z=z, heading=h, curvature=k, grade=grade))
        if i == N:
            break

        k1h = kappaFn(s)
        g1 = gradeFn(s)
        c1 = math.sqrt(max(0.01, 1 - g1 * g1))
        k1x = math.sin(h) * c1
        k1z = math.cos(h) * c1

        h2 = h + 0.5 * ds * k1h
        k2h = kappaFn(s + 0.5 * ds)
        g2 = gradeFn(s + 0.5 * ds)
        c2 = math.sqrt(max(0.01, 1 - g2 * g2))
        k2x = math.sin(h2) * c2
        k2z = math.cos(h2) * c2

        h3 = h + 0.5 * ds * k2h
        k3h = k2h
        k3x = math.sin(h3) * c2
        k3z = math.cos(h3) * c2

        h4 = h + ds * k3h
        k4h = kappaFn(s + ds)
        g4 = gradeFn(s + ds)
        c4 = math.sqrt(max(0.01, 1 - g4 * g4))
        k4x = math.sin(h4) * c4
        k4z = math.cos(h4) * c4

        x += ds / 6 * (k1x + 2 * k2x + 2 * k3x + k4x)
        z += ds / 6 * (k1z + 2 * k2z + 2 * k3z + k4z)
        h += ds / 6 * (k1h + 2 * k2h + 2 * k3h + k4h)

    return Obj(samples=samples, totalLength=totalL, closed=isClosed)

def precomputeCatenarySpans(trackData, spec):
    """Precomputes catenary mast stations & exact straight-chord wire anchor points ONCE (A2 + A3)
    so the 3D builder and `sampleRailway` agree to 0.000 mm along every straight & curved span!
    """
    totalL = trackData.totalLength
    maxAbsK = 0
    for i in range(js_length(trackData.samples)):
        ak = abs(trackData.samples[i].curvature)
        if ak > maxAbsK:
            maxAbsK = ak
    minR = 1 / maxAbsK if maxAbsK > 1e-5 else math.inf
    # A2: mast spacing <= min(24, sqrt(8 * R * 0.32)) so straight chord stays within +/-0.16 m of track center!
    maxSpan = min(spec.mastPitch, math.sqrt(8 * minR * 0.32)) if is_finite(minR) else spec.mastPitch
    sStart = min(0.6, totalL * 0.04)
    sEnd = max(sStart + 2.0, totalL - sStart)
    usable = sEnd - sStart
    spanCount = max(1, math.ceil(usable / max(6.0, maxSpan)))

    mastStations = []
    mastStaggers = []
    mastWireLocal = []  # exact track-local [x, y, z] of contact wire at each mast
    wireH = spec.contactWireAboveRail
    f = Obj(s=0, pos=T.Vector3(), groundPos=T.Vector3(), tangent=T.Vector3(), normal=T.Vector3(), binormal=T.Vector3())

    for i in range(spanCount + 1):
        s = lerp(sStart, sEnd, div(i, spanCount))
        mastStations.append(s)
        sampleRailwayLocal(trackData, s, f)
        # On curves put the wire 0.16 m outside the curve at every mast; on straight alternate +/-0.16 m
        stag = undefined
        if abs(f.curvature) > 1e-4:
            # Positive curvature turns toward +X -> outside of curve is -X
            stag = -sign(f.curvature) * spec.staggerMax
        else:
            stag = (1 if i % 2 == 0 else -1) * spec.staggerMax
        mastStaggers.append(stag)
        # Exact contact wire point above railhead centerline at this mast
        mastWireLocal.append([f.pos.x + f.binormal.x * stag + f.normal.x * wireH,
            f.pos.y + f.binormal.y * stag + f.normal.y * wireH, f.pos.z + f.binormal.z * stag + f.normal.z * wireH])

    trackData.mastStations = mastStations
    trackData.mastStaggers = mastStaggers
    trackData.mastWireLocal = mastWireLocal

def sampleContactWireLocal(data, s, outVec):
    """Evaluates the exact straight tensioned contact-wire chord at arc-length `s` using the
    shared precomputed `mastStations` & `mastWireLocal` (0.000 mm discrepancy with rendered wire!).
    """
    stations = data.mastStations
    pts = data.mastWireLocal
    if not truthy(stations) or len(stations) < 2:
        return None

    spanIdx = 0
    if s <= stations[0]:
        spanIdx = 0
    elif s >= stations[len(stations) - 1]:
        spanIdx = len(stations) - 2
    else:
        lo = 0
        hi = len(stations) - 1
        while hi - lo > 1:
            mid = i32(lo + hi) >> 1
            if stations[mid] <= s:
                lo = mid
            else:
                hi = mid
        spanIdx = lo
    s0 = stations[spanIdx]
    s1 = at(stations, spanIdx + 1)
    u = clamp((s - s0) / max(1e-9, s1 - s0), 0, 1)
    p0 = pts[spanIdx]
    p1 = at(pts, spanIdx + 1)
    outVec.set(lerp(p0[0], p1[0], u), lerp(p0[1], p1[1], u), lerp(p0[2], p1[2], u))
    return outVec

_wireLocalTmp = T.Vector3()

def sampleRailway(track, sInput, out=None):
    """Exact arc-length sampler along a railway track.
    Returns `{ s, pos, groundPos, tangent, normal, binormal, curvature, grade, cantRad, wireY, wirePos, wireStagger, railTopY }`.
    """
    data = get(get(track, "userData"), "track") or track
    if not data or not isinstance(data.samples, list) or js_length(data.samples) < 2:
        raise JsTypeError("sampleRailway: expected a track created by createRailwayTrack")
    samples, totalLength, closed, railTopY, designSpeed, electrified, contactWireAboveRail, originX, originY, originZ, cosYaw, sinYaw = data.samples, data.totalLength, data.closed, data.railTopY, data.designSpeed, data.electrified, data.contactWireAboveRail, data.originX, data.originY, data.originZ, data.cosYaw, data.sinYaw
    s = rem(rem(sInput, totalLength) + totalLength, totalLength) if closed else clamp(sInput, 0, totalLength)

    lo = 0
    hi = len(samples) - 1
    while hi - lo > 1:
        mid = i32(lo + hi) >> 1
        if samples[mid].s <= s:
            lo = mid
        else:
            hi = mid
    a = samples[lo]
    b = samples[hi]
    span = b.s - a.s
    u = (s - a.s) / span if span > 1e-12 else 0

    lx = lerp(a.x, b.x, u)
    ly = lerp(a.y, b.y, u)
    lz = lerp(a.z, b.z, u)
    heading = a.heading + (b.heading - a.heading) * u
    curvature = lerp(a.curvature, b.curvature, u)
    grade = lerp(a.grade, b.grade, u)

    cantRad = 0 if data.enableCant is False else clamp(math.atan(designSpeed * designSpeed * curvature / GRAVITY),
        -MAX_CANT_RAD, MAX_CANT_RAD)

    cosG = math.sqrt(max(1e-6, 1 - grade * grade))
    sinH = math.sin(heading)
    cosH = math.cos(heading)
    tx = sinH * cosG
    ty = grade
    tz = cosH * cosG

    rx0 = cosH
    ry0 = 0
    rz0 = -sinH
    ux0 = ty * rz0 - tz * ry0
    uy0 = tz * rx0 - tx * rz0
    uz0 = tx * ry0 - ty * rx0
    uLen = got if truthy(got := math.hypot(ux0, uy0, uz0)) else 1
    nx0 = ux0 / uLen
    ny0 = uy0 / uLen
    nz0 = uz0 / uLen

    cC = math.cos(cantRad)
    sC = math.sin(cantRad)
    bxL = cC * rx0 - sC * nx0
    byL = cC * ry0 - sC * ny0
    bzL = cC * rz0 - sC * nz0
    nxL = sC * rx0 + cC * nx0
    nyL = sC * ry0 + cC * ny0
    nzL = sC * rz0 + cC * nz0

    rLx = lx
    rLy = ly + railTopY
    rLz = lz

    def toWorldX(vx, vz):
        return vx * cosYaw + vz * sinYaw
    def toWorldZ(vx, vz):
        return -vx * sinYaw + vz * cosYaw

    wx = originX + toWorldX(rLx, rLz)
    wy = originY + rLy
    wz = originZ + toWorldZ(rLx, rLz)

    gx = originX + toWorldX(lx, lz)
    gy = originY + ly
    gz = originZ + toWorldZ(lx, lz)

    wtx = toWorldX(tx, tz)
    wty = ty
    wtz = toWorldZ(tx, tz)
    wnx = toWorldX(nxL, nzL)
    wny = nyL
    wnz = toWorldZ(nxL, nzL)
    wbx = toWorldX(bxL, bzL)
    wby = byL
    wbz = toWorldZ(bxL, bzL)

    wireY = None
    wireStagger = 0
    wireWorldX = 0
    wireWorldY = 0
    wireWorldZ = 0
    hasWirePos = False

    if electrified and contactWireAboveRail is not None:
        if sampleContactWireLocal(data, s, _wireLocalTmp):
            wireWorldX = originX + toWorldX(_wireLocalTmp.x, _wireLocalTmp.z)
            wireWorldY = originY + _wireLocalTmp.y
            wireWorldZ = originZ + toWorldZ(_wireLocalTmp.x, _wireLocalTmp.z)
            wireY = wireWorldY
            # Lateral offset of actual straight contact wire chord from track centerline
            dx = wireWorldX - wx
            dy = wireWorldY - wy
            dz = wireWorldZ - wz
            wireStagger = dx * wbx + dy * wby + dz * wbz
            hasWirePos = True
        else:
            wireY = wy + wny * contactWireAboveRail

    res = out or Obj(s=0, pos=T.Vector3(), groundPos=T.Vector3(), tangent=T.Vector3(), normal=T.Vector3(),
        binormal=T.Vector3(), wirePos=T.Vector3(), curvature=0, grade=0, cantRad=0, wireY=None, wireStagger=0,
        railTopY=railTopY)
    res.s = s
    res.pos.set(wx, wy, wz)
    res.groundPos.set(gx, gy, gz)
    res.tangent.set(wtx, wty, wtz).normalize()
    res.normal.set(wnx, wny, wnz).normalize()
    res.binormal.set(wbx, wby, wbz).normalize()
    if not res.wirePos:
        res.wirePos = T.Vector3()
    if hasWirePos:
        res.wirePos.set(wireWorldX, wireWorldY, wireWorldZ)
    else:
        res.wirePos.set(wx, default(wireY, wy), wz)
    res.curvature = curvature
    res.grade = grade
    res.cantRad = cantRad
    res.wireY = wireY
    res.wireStagger = wireStagger
    res.railTopY = railTopY
    return res

# ── Track Frame Placement Helpers (Canted vs Strictly Upright A1) ────────────
def orientOnFrame(obj, frame, localOffsetX=0, localOffsetY=0, localOffsetZ=0):
    m = T.Matrix4()
    m.makeBasis(frame.binormal, frame.normal, frame.tangent)
    obj.quaternion.setFromRotationMatrix(m)
    obj.position.set(frame.pos.x + frame.binormal.x * localOffsetX + frame.normal.x * localOffsetY + frame.tangent.x
        * localOffsetZ, frame.pos.y + frame.binormal.y * localOffsetX + frame.normal.y * localOffsetY + frame.tangent.y
        * localOffsetZ, frame.pos.z + frame.binormal.z * localOffsetX + frame.normal.z * localOffsetY + frame.tangent.z
        * localOffsetZ)
    return obj

def orientUpright(obj, frame, localOffsetX=0, worldYOffset=undefined, localOffsetZ=undefined):
    """A1: Strictly upright world-vertical orientation using world-up (0, 1, 0) and horizontal tangent!
    Offsets `(localX, worldYOffsetFromGround, localZ)` are applied in the upright frame rooted at `frame.groundPos`,
    ensuring masts, concrete footings, viaduct piers, plinths, arches, and refuges sit 100% plumb & grounded on canted curves!
    """
    if worldYOffset is undefined:
        worldYOffset = 0
    if localOffsetZ is undefined:
        localOffsetZ = 0
    tLen = math.hypot(frame.tangent.x, frame.tangent.z)
    tH = T.Vector3(frame.tangent.x / tLen, 0, frame.tangent.z / tLen) if tLen > 1e-6 else T.Vector3(0, 0, 1)
    up = T.Vector3(0, 1, 0)
    # Right-handed: bH x up = tH => bH = up x tH? Check: (0,1,0) x (0,0,1) = (1,0,0) -> (1,0,0) x (0,1,0) = (0,0,1)! YES!
    bH = T.Vector3().crossVectors(up, tH).normalize()
    m = T.Matrix4().makeBasis(bH, up, tH)
    obj.quaternion.setFromRotationMatrix(m)
    obj.position.set(frame.groundPos.x + bH.x * localOffsetX + tH.x * localOffsetZ, frame.groundPos.y + worldYOffset,
        frame.groundPos.z + bH.z * localOffsetX + tH.z * localOffsetZ)
    return obj

def uprightPt(frame, localX, worldYOffset, localZ=0):
    tLen = math.hypot(frame.tangent.x, frame.tangent.z)
    tx = frame.tangent.x / tLen if tLen > 1e-6 else 0
    tz = frame.tangent.z / tLen if tLen > 1e-6 else 1
    # bH = (0,1,0) x (tx,0,tz) = (tz, 0, -tx)
    bx = tz
    bz = -tx
    return [frame.groundPos.x + bx * localX + tx * localZ, frame.groundPos.y + worldYOffset,
        frame.groundPos.z + bz * localX + tz * localZ]

def sampleRailwayLocal(data, sInput, out=undefined):
    saved = Obj(originX=data.originX, originY=data.originY, originZ=data.originZ, cosYaw=data.cosYaw,
        sinYaw=data.sinYaw)
    data.originX = 0
    data.originY = 0
    data.originZ = 0
    data.cosYaw = 1
    data.sinYaw = 0
    res = sampleRailway(data, sInput, out)
    data.originX = saved.originX
    data.originY = saved.originY
    data.originZ = saved.originZ
    data.cosYaw = saved.cosYaw
    data.sinYaw = saved.sinYaw
    return res

# ── Track Builders ───────────────────────────────────────────────────────────
def buildBallastAndRails(K, group, frames, spec, mats, opts):
    closedLoop, deckBaseY, sleeperMat, isConcrete = fields(opts, closedLoop=undefined, deckBaseY=0,
        sleeperMat=undefined, isConcrete=False)
    halfRail = (spec.gauge + spec.railHeadWidth) * 0.5
    railBaseLocalY = -spec.railHeight
    ballastTopLocalY = -(spec.railTopY - (deckBaseY + spec.ballastHeight))
    ballastBotLocalY = -(spec.railTopY - deckBaseY)

    bBot = spec.ballastBottomWidth * 0.5
    bTop = spec.ballastTopWidth * 0.5
    ballastProfile = [[-bBot, ballastBotLocalY], [bBot, ballastBotLocalY], [bTop, ballastTopLocalY], [-bTop,
        ballastTopLocalY]]
    ballastGeo = buildClosedSweepGeometry(K, ballastProfile, frames, Obj(closedLoop=closedLoop, uvScaleU=0.45,
        uvScaleV=0.45, flatBottomY=deckBaseY))
    ballastMesh = K.solid(K.mesh(group, ballastGeo, mats.ballast))
    ballastMesh.name = f"{text(group.name)}.ballast"

    for side in [-1, 1]:
        cx = side * halfRail
        railProfile = makeVignolesProfile(cx, 0, spec)
        railGeo = buildClosedSweepGeometry(K, railProfile, frames, Obj(closedLoop=closedLoop, uvScaleU=1.0,
            uvScaleV=0.5))
        K.solid(K.mesh(group, railGeo, mats.railWeb)).name = f"{text(group.name)}.rail_{"L" if side > 0 else "R"}"

        crownProfile = makeRailCrownProfile(cx, 0, spec)
        crownGeo = buildClosedSweepGeometry(K, crownProfile, frames, Obj(closedLoop=closedLoop, uvScaleU=1.0,
            uvScaleV=0.5))
        K.solid(K.mesh(group, crownGeo,
            mats.railHead)).name = f"{text(group.name)}.railCrown_{"L" if side > 0 else "R"}"

    totalL = frames[js_length(frames) - 1].s
    count = max(2, math.floor(div(totalL, spec.sleeperPitch)))
    sleeperY = railBaseLocalY - 0.02 - spec.sleeperHeight * 0.5
    plateY = railBaseLocalY - 0.01
    plateW = spec.railBaseWidth + 0.09
    plateD = spec.sleeperDepth * 0.82

    sleeperGeo = T.BoxGeometry(spec.sleeperWidth, spec.sleeperHeight, spec.sleeperDepth)
    K.applyBoxProjectedUVs(sleeperGeo, [1.2, 0.5, 0.5])
    K.ensureOutward(sleeperGeo)

    plateGeo = T.BoxGeometry(plateW, 0.022, plateD)
    K.ensureOutward(plateGeo)

    clipGeo = T.BoxGeometry(0.045, 0.042, 0.065) if isConcrete else T.BoxGeometry(0.032, 0.036, 0.032)
    K.ensureOutward(clipGeo)

    sleeperGroup = K.group(group)
    sleeperGroup.name = f"{text(group.name)}.sleepers"
    trackData = group.userData.track
    localFrame = Obj(s=0, pos=T.Vector3(), groundPos=T.Vector3(), tangent=T.Vector3(), normal=T.Vector3(),
        binormal=T.Vector3())

    for i in range(count + 1):
        s = min(totalL - 0.15, 0.15 + i * spec.sleeperPitch)
        if closedLoop and i == count:
            break
        sampleRailwayLocal(trackData, s, localFrame)

        sl = K.solid(K.mesh(sleeperGroup, sleeperGeo, sleeperMat))
        orientOnFrame(sl, localFrame, 0, sleeperY, 0)

        for side in [-1, 1]:
            cx = side * halfRail
            pl = K.solid(K.mesh(sleeperGroup, plateGeo, mats.tiePlate))
            orientOnFrame(pl, localFrame, cx, plateY, 0)

            for clampSide in [-1, 1]:
                cl = K.solid(K.mesh(sleeperGroup, clipGeo, mats.tiePlate))
                orientOnFrame(cl, localFrame, cx + clampSide * (spec.railBaseWidth * 0.5 + 0.014), plateY + 0.018, 0)

def buildOverheadCatenary(K, group, trackData, spec, mats):
    """Overhead catenary system (A1 upright masts, A2 straight tensioned span chords,
    A3 shared mastStations, A6 terminal end masts with tension weights & back-stays).
    """
    catGroup = K.group(group)
    catGroup.name = f"{text(group.name)}.catenary"

    mastStations = trackData.mastStations
    mastWireLocal = trackData.mastWireLocal
    messengerOffset = 1.18  # vertical height of messenger above contact wire at mast
    messengerSag = 0.58  # vertical parabolic sag at mid-span (in vertical plane only!)

    f = Obj(s=0, pos=T.Vector3(), groundPos=T.Vector3(), tangent=T.Vector3(), normal=T.Vector3(), binormal=T.Vector3())

    mastMessengerPts = []

    for i in range(len(mastStations)):
        s = mastStations[i]
        sampleRailwayLocal(trackData, s, f)
        mastSide = -1  # -X side for clean sightlines
        mx = mastSide * spec.mastOffsetX
        pContact = mastWireLocal[i]
        pMessenger = [pContact[0], pContact[1] + messengerOffset, pContact[2]]
        mastMessengerPts.append(pMessenger)

        mastTopWorldY = pMessenger[1] - f.groundPos.y + 0.72
        mastH = mastTopWorldY

        # A1: Strictly upright concrete footing flush at y = 0 (0 mm lift/sink on canted curves!)
        plinth = K.box(catGroup, mats.concrete, 0, 0, 0, 0.58, 0.44, 0.58)
        orientUpright(plinth, f, mx, 0.22, 0)

        # Strictly upright steel H-column (web + twin flanges) seated solidly inside plinth
        web = K.box(catGroup, mats.galvSteel, 0, 0, 0, 0.036, mastH - 0.10, 0.22)
        orientUpright(web, f, mx, 0.10 + (mastH - 0.10) * 0.5, 0)
        for fl in [-0.105, 0.105]:
            flange = K.box(catGroup, mats.galvSteel, 0, 0, 0, 0.21, mastH - 0.10, 0.026)
            orientUpright(flange, f, mx, 0.10 + (mastH - 0.10) * 0.5, fl)

        # Cantilever geometry anchored from upright mast to exact real contact & messenger wire positions
        pMastTop = uprightPt(f, mx, mastTopWorldY - 0.14, 0)
        pMastMid = uprightPt(f, mx, pContact[1] - f.groundPos.y + 0.26, 0)
        pRegElbow = [lerp(pMastMid[0], pContact[0], 0.80), pContact[1] + 0.34, lerp(pMastMid[2], pContact[2], 0.80)]

        K.rod(catGroup, mats.galvSteel, pMastTop, pMessenger, 0.028, 8)
        K.rod(catGroup, mats.galvSteel, pMastMid, pRegElbow, 0.030, 8)
        K.rod(catGroup, mats.galvSteel, pRegElbow, pContact, 0.016, 8)
        K.rod(catGroup, mats.galvSteel, pMessenger, pRegElbow, 0.018, 8)

        # Ribbed ceramic insulators near mast brackets
        for pa, pb in [[pMastTop, pMessenger], [pMastMid, pRegElbow]]:
            insA = [lerp(pa[0], pb[0], 0.08), lerp(pa[1], pb[1], 0.08), lerp(pa[2], pb[2], 0.08)]
            insB = [lerp(pa[0], pb[0], 0.20), lerp(pa[1], pb[1], 0.20), lerp(pa[2], pb[2], 0.20)]
            K.rod(catGroup, mats.insulator, insA, insB, 0.058, 10)

        # A6: Terminal end masts with tension weights, pulleys, ceramic strain insulators & back-stay anchors!
        isStartEnd = i == 0
        isFinishEnd = i == len(mastStations) - 1
        if not trackData.closed and (isStartEnd or isFinishEnd):
            outDirZ = -1 if isStartEnd else 1  # points away from electrified span
            anchorZ = outDirZ * 2.10
            pAnchorBase = uprightPt(f, mx, 0.32, anchorZ)
            anchorBlock = K.box(catGroup, mats.concrete, 0, 0, 0, 0.56, 0.42, 0.64)
            orientUpright(anchorBlock, f, mx, 0.21, anchorZ)

            # Back-stay diagonal guy rod from mast top down to ground concrete anchor block
            K.rod(catGroup, mats.galvSteel, pMastTop, pAnchorBase, 0.022, 8)
            # Strain insulator in back-stay guy
            gInsA = [lerp(pMastTop[0], pAnchorBase[0], 0.14), lerp(pMastTop[1], pAnchorBase[1], 0.14), lerp(pMastTop[2],
                pAnchorBase[2], 0.14)]
            gInsB = [lerp(pMastTop[0], pAnchorBase[0], 0.24), lerp(pMastTop[1], pAnchorBase[1], 0.24), lerp(pMastTop[2],
                pAnchorBase[2], 0.24)]
            K.rod(catGroup, mats.insulator, gInsA, gInsB, 0.056, 10)

            # Termination cables with strain insulators pulling contact & messenger wires to the tension pulley on mast
            pPulleyTop = uprightPt(f, mx + mastSide * 0.22, pMessenger[1] - f.groundPos.y - 0.15, outDirZ * 0.18)
            pPulleyMid = uprightPt(f, mx + mastSide * 0.22, pContact[1] - f.groundPos.y, outDirZ * 0.18)
            pWeightTop = uprightPt(f, mx + mastSide * 0.36, 2.35, outDirZ * 0.18)

            # Termination insulator + tie-off from messenger & contact wire to mast pulleys
            for pw, pp in [[pMessenger, pPulleyTop], [pContact, pPulleyMid]]:
                K.rod(catGroup, mats.copperWire, pw, pp, 0.013, 6)
                iA = [lerp(pw[0], pp[0], 0.62), lerp(pw[1], pp[1], 0.62), lerp(pw[2], pp[2], 0.62)]
                iB = [lerp(pw[0], pp[0], 0.78), lerp(pw[1], pp[1], 0.78), lerp(pw[2], pp[2], 0.78)]
                K.rod(catGroup, mats.insulator, iA, iB, 0.048, 8)

            # Guide pulley bracket, balance cable & stacked cast-iron tension counterweight discs
            pulleyBracket = K.box(catGroup, mats.galvSteel, 0, 0, 0, 0.42, 0.10, 0.18)
            orientUpright(pulleyBracket, f, mx + mastSide * 0.20, pContact[1] - f.groundPos.y, outDirZ * 0.18)
            pulleyWheel = K.cyl(catGroup, mats.darkIron, 0, 0, 0, 0.16, 0.06, 16)
            orientUpright(pulleyWheel, f, mx + mastSide * 0.36, pContact[1] - f.groundPos.y - 0.06, outDirZ * 0.18)
            pulleyWheel.rotation.x += pi / 2

            K.rod(catGroup, mats.galvSteel, [pPulleyMid[0] + (pWeightTop[0] - pPulleyMid[0]), pPulleyMid[1],
                pPulleyMid[2]], pWeightTop, 0.012, 6)
            # Stacked cast-iron counterweight discs + vertical guide rod anchored into footing
            guideRod = K.cyl(catGroup, mats.galvSteel, 0, 0, 0, 0.016, 2.55, 8)
            orientUpright(guideRod, f, mx + mastSide * 0.36, 1.35, outDirZ * 0.18)
            weightBase = K.box(catGroup, mats.concrete, 0, 0, 0, 0.44, 0.22, 0.44)
            orientUpright(weightBase, f, mx + mastSide * 0.36, 0.11, outDirZ * 0.18)
            for d in range(6):
                disc = K.cyl(catGroup, mats.darkIron, 0, 0, 0, 0.18, 0.11, 16)
                orientUpright(disc, f, mx + mastSide * 0.36, 1.50 + d * 0.135, outDirZ * 0.18)

    # A2: Straight tensioned contact-wire chords per span + messenger sagging strictly in the vertical plane!
    for i in range(len(mastStations) - 1):
        pC0 = mastWireLocal[i]
        pC1 = at(mastWireLocal, i + 1)
        pM0 = mastMessengerPts[i]
        pM1 = at(mastMessengerPts, i + 1)
        spanLen = math.hypot(pC1[0] - pC0[0], pC1[1] - pC0[1], pC1[2] - pC0[2])

        # Contact wire: single straight tensioned chord between masts!
        K.rod(catGroup, mats.copperWire, pC0, pC1, 0.014, 6)

        # Messenger wire: parabolic catenary sag strictly in the vertical plane above the straight chord
        segs = max(8, math.ceil(spanLen / 1.8))
        messengerPts = []
        for k in range(segs + 1):
            u = div(k, segs)
            sag = messengerSag * 4 * u * (1 - u)
            messengerPts.append([lerp(pM0[0], pM1[0], u), lerp(pM0[1], pM1[1], u) - sag, lerp(pM0[2], pM1[2], u)])
        K.pipe(catGroup, mats.galvSteel, messengerPts, 0.012, 6, False, segs)

        # Strictly vertical dropper wires connecting parabolic messenger down to straight contact wire
        dropperCount = max(2, math.floor(spanLen / 4.2))
        for d in range(1, dropperCount):
            u = div(d, dropperCount)
            sag = messengerSag * 4 * u * (1 - u)
            cx = lerp(pC0[0], pC1[0], u)
            cy = lerp(pC0[1], pC1[1], u)
            cz = lerp(pC0[2], pC1[2], u)
            my = lerp(pM0[1], pM1[1], u) - sag
            K.rod(catGroup, mats.copperWire, [cx, my, cz], [cx, cy, cz], 0.007, 6)

def buildStreetGroovedTramway(K, group, frames, trackData, spec, mats, opts):
    """Flush granite-sett street grooved tramway (A4 exact 0.7175 m gauge face + A7 rail-edge joints,
    cast-iron storm drains & worn paving between rails).
    """
    closedLoop = opts.closedLoop
    halfRail = (spec.gauge + spec.railHeadWidth) * 0.5  # (1.435 + 0.068) / 2 = 0.7515 m
    hw = spec.streetWidth * 0.5
    deckTopY = -(spec.railTopY - spec.streetHeight)  # -0.002 m below railhead top
    deckBotY = -spec.railTopY  # flush y = 0

    # Grooved rail spans from xOut = halfRail + 0.034 to xLipIn = halfRail - 0.034 - 0.036 - 0.022 = halfRail - 0.092
    jointW = 0.024
    centerInner = halfRail - 0.092 - jointW
    outerInner = halfRail + 0.034 + jointW
    subDeckTopY = deckTopY - 0.136

    # Continuous concrete sub-base beneath grooves (flush y = 0)
    subBaseGeo = buildClosedSweepGeometry(K, [[-hw, deckBotY], [hw, deckBotY], [hw, subDeckTopY + 0.02], [-hw,
        subDeckTopY + 0.02]], frames, Obj(closedLoop=closedLoop, uvScaleU=0.4, uvScaleV=0.4))
    K.solid(K.mesh(group, subBaseGeo, mats.concrete)).name = f"{text(group.name)}.subbase"

    # Center worn traction paving band between rails (A7) + crisp outer cobble shoulders
    bands = [["centerPaving", -centerInner, centerInner, mats.graniteCobbleWorn], ["leftPaving", outerInner, hw - 0.18,
        mats.graniteCobble], ["rightPaving", -(hw - 0.18), -outerInner, mats.graniteCobble]]
    for label, x0, x1, mat in bands:
        geo = buildClosedSweepGeometry(K, [[x0, deckBotY], [x1, deckBotY], [x1, deckTopY], [x0, deckTopY]], frames,
            Obj(closedLoop=closedLoop, uvScaleU=0.55, uvScaleV=0.55))
        K.solid(K.mesh(group, geo, mat)).name = f"{text(group.name)}.{text(label)}"

    # A7: Dark elastomeric/bitumen rail-edge expansion joints flanking both sides of each grooved rail
    for side in [-1, 1]:
        cx = side * halfRail
        xOut = cx + side * 0.034
        xIn = cx - side * 0.092
        jointSpans = [[min(xOut, xOut + side * jointW), max(xOut, xOut + side * jointW)], [min(xIn,
            xIn - side * jointW), max(xIn, xIn - side * jointW)]]
        for ji in range(len(jointSpans)):
            ja, jb = take(jointSpans[ji], 2)
            jGeo = buildClosedSweepGeometry(K, [[ja, deckBotY], [jb, deckBotY], [jb, deckTopY - 0.0005], [ja,
                deckTopY - 0.0005]], frames, Obj(closedLoop=closedLoop, uvScaleU=1, uvScaleV=0.5))
            K.solid(K.mesh(group, jGeo,
                mats.railJoint)).name = f"{text(group.name)}.railJoint_{"L" if side > 0 else "R"}_{ji}"

    # Granite curb edges along street flanks
    for side in [-1, 1]:
        xA = hw - 0.18 if side > 0 else -hw
        xB = hw if side > 0 else -(hw - 0.18)
        curbGeo = buildClosedSweepGeometry(K, [[xA, deckBotY], [xB, deckBotY], [xB, deckTopY + 0.016], [xA,
            deckTopY + 0.016]], frames, Obj(closedLoop=closedLoop, uvScaleU=0.5, uvScaleV=0.5))
        K.solid(K.mesh(group, curbGeo, mats.curbStone)).name = f"{text(group.name)}.curb_{"L" if side > 0 else "R"}"

    # Recessed grooved twin steel tram rails with exact gauge face at +/- 0.7175 m
    for side in [-1, 1]:
        cx = side * halfRail
        gProf = makeGroovedRailProfile(cx, 0, side)
        gGeo = buildClosedSweepGeometry(K, gProf, frames, Obj(closedLoop=closedLoop, uvScaleU=1.0, uvScaleV=0.5))
        K.solid(K.mesh(group, gGeo, mats.railHead)).name = f"{text(group.name)}.groovedRail_{"L" if side > 0 else "R"}"

    # A7: Periodic cast-iron slotted storm drains along centerline and curb gutters (every ~8 m)
    totalL = trackData.totalLength
    drainCount = max(1, math.floor(totalL / 8.0))
    f = Obj(s=0, pos=T.Vector3(), groundPos=T.Vector3(), tangent=T.Vector3(), normal=T.Vector3(), binormal=T.Vector3())
    for i in range(drainCount):
        s = (i + 0.5) / drainCount * totalL
        sampleRailwayLocal(trackData, s, f)
        # Center track drain box + slotted bars slightly proud (1 mm) above cobble surface, zero z-fighting
        dFrame = K.box(group, mats.drainGrate, 0, 0, 0, 0.34, 0.012, 0.44)
        orientOnFrame(dFrame, f, 0, deckTopY + 0.003, 0)
        for k in range(-2, 2 + 1):
            slot = K.box(group, mats.railJoint, 0, 0, 0, 0.26, 0.008, 0.028)
            orientOnFrame(slot, f, 0, deckTopY + 0.007, k * 0.072)
        # Curb gutter storm drains on both flanks
        for side in [-1, 1]:
            gDrain = K.box(group, mats.drainGrate, 0, 0, 0, 0.26, 0.012, 0.38)
            orientOnFrame(gDrain, f, side * (hw - 0.34), deckTopY + 0.003, 0)

def buildStoneViaduct(K, group, frames, trackData, spec, mats, opts):
    """Multi-arch ashlar masonry railway viaduct (A1 upright piers/arches/refuges on canted curves,
    A5 uniform 0.6 x 0.3 m horizontal masonry courses, 17 wedge voussoir arch stones with 8 mm
    mortar joints, and hollow open-fronted pedestrian refuges!).
    """
    closedLoop, deckHeight = opts.closedLoop, opts.deckHeight
    vw = spec.viaductWidth
    hvw = vw * 0.5
    deckLocalY = -spec.railTopYOffset
    deckThickness = 0.55
    corniceH = 0.24
    parapetH = spec.parapetHeight
    parapetT = 0.38

    # Uniform 0.60 m x 0.30 m stone block UV scale: ashlarTex is 5 cols x 10 rows -> 1/3.0 m per unit!
    STONE_UV = 1 / 3.0

    # 1. Continuous masonry viaduct deck slab & cornice stringcourse (horizontal courses via swapUV + upright!)
    deckGeo = buildClosedSweepGeometry(K, [[-hvw, deckLocalY - deckThickness], [hvw, deckLocalY - deckThickness],
        [hvw + 0.12, deckLocalY - corniceH], [hvw + 0.12, deckLocalY], [-hvw - 0.12, deckLocalY], [-hvw - 0.12,
        deckLocalY - corniceH]], frames, Obj(closedLoop=closedLoop, uvScaleU=STONE_UV, uvScaleV=STONE_UV, swapUV=True,
        upright=True))
    K.solid(K.mesh(group, deckGeo, mats.ashlarStone)).name = f"{text(group.name)}.viaductDeck"

    # 2. Compute multi-arch bay layout & interior pier stations for hollow refuges
    totalL = trackData.totalLength
    bayLen = spec.archSpan + spec.pierWidth
    archCount = max(1, iround(div(totalL, bayLen)))
    actualBay = totalL / archCount
    pierLen = min(spec.pierWidth, actualBay * 0.24)
    clearSpan = actualBay - pierLen
    archRise = min(clearSpan * 0.38, max(0.8, deckHeight - deckThickness - 0.7))
    springY = deckHeight - deckThickness - archRise

    # Parapet segments split around hollow open-fronted refuge doorway openings above interior piers (A5)!
    refugeOpeningHalfZ = 0.58
    parapetIntervals = []
    cursor = 0
    for i in range(1, archCount):
        sPier = i * actualBay
        if sPier - refugeOpeningHalfZ > cursor + 0.2:
            parapetIntervals.append([cursor, sPier - refugeOpeningHalfZ])
        cursor = sPier + refugeOpeningHalfZ
    if totalL > cursor + 0.2:
        parapetIntervals.append([cursor, totalL])

    fTmp = Obj(s=0, pos=T.Vector3(), groundPos=T.Vector3(), tangent=T.Vector3(), normal=T.Vector3(),
        binormal=T.Vector3())

    for segIdx in range(len(parapetIntervals)):
        s0, s1 = take(parapetIntervals[segIdx], 2)
        segFrames = []
        nSub = max(2, math.ceil((s1 - s0) / 0.8))
        for k in range(nSub + 1):
            segFrames.append(sampleRailwayLocal(trackData, lerp(s0, s1, div(k, nSub))))
        for side in [-1, 1]:
            xOut = side * (hvw + 0.04)
            xIn = side * (hvw - parapetT)
            x0 = min(xOut, xIn)
            x1 = max(xOut, xIn)
            # A5: swapUV: true -> stone courses run horizontally along track length, uniform 0.6 x 0.3 m scale!
            pGeo = buildClosedSweepGeometry(K, [[x0, deckLocalY], [x1, deckLocalY], [x1, deckLocalY + parapetH], [x0,
                deckLocalY + parapetH]], segFrames, Obj(closedLoop=False, uvScaleU=STONE_UV, uvScaleV=STONE_UV,
                swapUV=True, upright=True))
            K.solid(K.mesh(group, pGeo,
                mats.ashlarStone)).name = f"{text(group.name)}.parapet_{"L" if side > 0 else "R"}_{segIdx}"

            capGeo = buildClosedSweepGeometry(K, [[x0 - 0.04, deckLocalY + parapetH], [x1 + 0.04,
                deckLocalY + parapetH], [x1 + 0.04, deckLocalY + parapetH + 0.12], [x0 - 0.04,
                deckLocalY + parapetH + 0.12]], segFrames, Obj(closedLoop=False, uvScaleU=STONE_UV, uvScaleV=STONE_UV,
                swapUV=True, upright=True))
            K.solid(K.mesh(group, capGeo,
                mats.curbStone)).name = f"{text(group.name)}.parapetCap_{"L" if side > 0 else "R"}_{segIdx}"

    archGroup = K.group(group)
    archGroup.name = f"{text(group.name)}.arches"

    # Watertight extruded masonry arch spandrel with uniform 3.0 m x 3.0 m horizontal stone projection
    def buildSpandrelGeo(spanZ, riseY, topExtraY, widthX):
        halfZ = spanZ * 0.5
        topY = riseY + topExtraY
        segs = 18
        shape = T.Shape()
        shape.moveTo(-halfZ, 0)
        shape.lineTo(-halfZ, topY)
        shape.lineTo(halfZ, topY)
        shape.lineTo(halfZ, 0)
        for k in range(segs + 1):
            a = div(k, segs) * math.pi
            shape.lineTo(math.cos(a) * halfZ, math.sin(a) * riseY)
        shape.closePath()
        geo = T.ExtrudeGeometry(shape, Obj(depth=widthX, bevelEnabled=False))
        geo.translate(0, 0, -widthX * 0.5)
        geo.rotateY(math.pi / 2)
        K.applyBoxProjectedUVs(geo, [3.0, 3.0, 3.0])
        K.ensureOutward(geo)
        return geo

    # A5: Discrete wedge voussoir arch stones (17 plain carved limestone stones with 12 mm recessed mortar joints + proud keystone!)
    # Backed by a continuous recessed solid mortar arch ring so ZERO daylight slits penetrate the arch ring!
    VOUSSOIR_COUNT = 17
    def buildVoussoirWedgeGeos(spanZ, riseY, ringThick, widthX):
        halfZ = spanZ * 0.5
        wedges = []
        jointGapRad = 0.012 / max(0.5, 0.5 * (halfZ + riseY))
        for v in range(VOUSSOIR_COUNT):
            isKeystone = v == VOUSSOIR_COUNT >> 1
            a0 = div(v, VOUSSOIR_COUNT) * math.pi + jointGapRad * 0.5
            a1 = div(v + 1, VOUSSOIR_COUNT) * math.pi - jointGapRad * 0.5
            rBoost = 0.11 if isKeystone else 0.02 if v % 2 == 0 else 0.0
            wBoost = 0.12 if isKeystone else 0.025 if v % 2 == 0 else 0.0
            shape = T.Shape()
            shape.moveTo(math.cos(a0) * halfZ, math.sin(a0) * riseY)
            shape.lineTo(math.cos(a0) * (halfZ + ringThick + rBoost), math.sin(a0) * (riseY + ringThick + rBoost))
            shape.lineTo(math.cos(a1) * (halfZ + ringThick + rBoost), math.sin(a1) * (riseY + ringThick + rBoost))
            shape.lineTo(math.cos(a1) * halfZ, math.sin(a1) * riseY)
            shape.closePath()
            geo = T.ExtrudeGeometry(shape, Obj(depth=widthX + wBoost, bevelEnabled=False))
            geo.translate(0, 0, -(widthX + wBoost) * 0.5)
            geo.rotateY(math.pi / 2)
            K.applyBoxProjectedUVs(geo, [2.2, 2.2, 2.2])
            K.ensureOutward(geo)
            wedges.append(Obj(geo=geo, isKeystone=isKeystone))
        return wedges

    # Continuous solid mortar backing ring filling the 12 mm radial joints cleanly behind the voussoir faces
    def buildMortarRingGeo(spanZ, riseY, ringThick, widthX):
        halfZ = spanZ * 0.5
        segs = 34
        shape = T.Shape()
        for k in range(segs + 1):
            a = div(k, segs) * math.pi
            px = math.cos(a) * (halfZ + ringThick)
            py = math.sin(a) * (riseY + ringThick)
            if k == 0:
                shape.moveTo(px, py)
            else:
                shape.lineTo(px, py)
        for k in range(segs, -1, -1):
            a = div(k, segs) * math.pi
            shape.lineTo(math.cos(a) * halfZ, math.sin(a) * riseY)
        shape.closePath()
        geo = T.ExtrudeGeometry(shape, Obj(depth=widthX, bevelEnabled=False))
        geo.translate(0, 0, -widthX * 0.5)
        geo.rotateY(math.pi / 2)
        K.applyBoxProjectedUVs(geo, [2.2, 2.2, 2.2])
        K.ensureOutward(geo)
        return geo

    # Spandrel arch cutout sits 0.16 m behind the voussoir ring intrados so ZERO flat-chord interference shows inside the barrel!
    spandrelGeo = buildSpandrelGeo(clearSpan + 0.34, archRise + 0.16, max(0.18, deckThickness * 0.35 - 0.14), vw - 0.06)
    mortarRingGeo = buildMortarRingGeo(clearSpan + 0.044, archRise + 0.004, 0.332, vw + 0.08)
    voussoirGeos = buildVoussoirWedgeGeos(clearSpan + 0.04, archRise, 0.34, vw + 0.14)

    # Build strictly upright piers, plinths, imposts & hollow open-fronted pedestrian refuges (A1 + A5)!
    for i in range(archCount + 1):
        sPier = clamp(i * actualBay, 0.01, totalL - 0.01)
        sampleRailwayLocal(trackData, sPier, fTmp)
        pierH = max(0.5, deckHeight - deckThickness)
        pierW = vw + 0.22
        pLen = pierLen * 0.65 if i == 0 or i == archCount else pierLen

        pierGeo = T.BoxGeometry(pierW, pierH, pLen)
        K.applyBoxProjectedUVs(pierGeo, [3.0, 3.0, 3.0])
        K.ensureOutward(pierGeo)
        pierShaft = K.solid(K.mesh(archGroup, pierGeo, mats.ashlarStone))
        orientUpright(pierShaft, fTmp, 0, pierH * 0.5, 0)

        plinthH = min(0.65, pierH * 0.35)
        plinth = K.box(archGroup, mats.curbStone, 0, 0, 0, pierW + 0.36, plinthH, pLen + 0.32)
        orientUpright(plinth, fTmp, 0, plinthH * 0.5, 0)

        impost = K.box(archGroup, mats.curbStone, 0, 0, 0, pierW + 0.18, 0.18, pLen + 0.16)
        orientUpright(impost, fTmp, 0, springY, 0)

        # A5: True hollow open-fronted pedestrian refuge bay (cantilevered floor + back wall + 2 side return walls + cap!)
        if i > 0 and i < archCount:
            bayDepth = 0.72
            bayWallT = 0.24
            bayInnerZ = refugeOpeningHalfZ * 2  # 1.16 m clear opening width
            bayOuterZ = bayInnerZ + 2 * bayWallT
            for side in [-1, 1]:
                innerFaceX = side * (hvw - parapetT)
                outerFaceX = side * (hvw + bayDepth)
                floorMidX = 0.5 * (innerFaceX + outerFaceX)
                floorW = abs(outerFaceX - innerFaceX)

                # Cantilever corbel support + refuge floor flush with deckHeight
                floorGeo = T.BoxGeometry(floorW, 0.36, bayOuterZ)
                K.applyBoxProjectedUVs(floorGeo, [3.0, 3.0, 3.0])
                K.ensureOutward(floorGeo)
                orientUpright(K.solid(K.mesh(archGroup, floorGeo, mats.curbStone)), fTmp, floorMidX, deckHeight - 0.18,
                    0)

                # Outer back wall of hollow refuge bay
                backGeo = T.BoxGeometry(bayWallT, parapetH, bayOuterZ)
                K.applyBoxProjectedUVs(backGeo, [3.0, 3.0, 3.0])
                K.ensureOutward(backGeo)
                orientUpright(K.solid(K.mesh(archGroup, backGeo, mats.ashlarStone)), fTmp,
                    outerFaceX - side * bayWallT * 0.5, deckHeight + parapetH * 0.5, 0)
                # Back wall coping cap
                orientUpright(K.box(archGroup, mats.curbStone, 0, 0, 0, bayWallT + 0.08, 0.12, bayOuterZ + 0.08), fTmp,
                    outerFaceX - side * bayWallT * 0.5, deckHeight + parapetH + 0.06, 0)

                # Two side return walls flanking the open-fronted doorway
                sideWallW = floorW - bayWallT
                sideWallMidX = innerFaceX + side * sideWallW * 0.5
                sideGeo = T.BoxGeometry(sideWallW, parapetH, bayWallT)
                K.applyBoxProjectedUVs(sideGeo, [3.0, 3.0, 3.0])
                K.ensureOutward(sideGeo)
                for zSign in [-1, 1]:
                    wz = zSign * (refugeOpeningHalfZ + bayWallT * 0.5)
                    orientUpright(K.solid(K.mesh(archGroup, sideGeo, mats.ashlarStone)), fTmp, sideWallMidX,
                        deckHeight + parapetH * 0.5, wz)
                    orientUpright(K.box(archGroup, mats.curbStone, 0, 0, 0, sideWallW + 0.06, 0.12, bayWallT + 0.08),
                        fTmp, sideWallMidX, deckHeight + parapetH + 0.06, wz)

    # Build strictly upright arch spandrels, recessed solid mortar backing ring & uniform dressed-stone voussoir rings
    for i in range(archCount):
        sMid = (i + 0.5) * actualBay
        sampleRailwayLocal(trackData, sMid, fTmp)
        spandrel = K.solid(K.mesh(archGroup, spandrelGeo, mats.ashlarStone))
        orientUpright(spandrel, fTmp, 0, springY, 0)
        mortarRing = K.solid(K.mesh(archGroup, mortarRingGeo, mats.viaductMortar))
        mortarRing.name = f"{text(group.name)}.archMortar_{i}"
        orientUpright(mortarRing, fTmp, 0, springY, 0)
        for v in range(len(voussoirGeos)):
            vwInfo = voussoirGeos[v]
            wedge = K.solid(K.mesh(archGroup, vwInfo.geo, mats.voussoirStone))
            wedge.name = f"{text(group.name)}.voussoir_{i}_{v}"
            orientUpright(wedge, fTmp, 0, springY, 0)

    # 3. Ballasted timber track deck on top of the viaduct deck (canted rails/sleepers, flat ballast base on deck!)
    buildBallastAndRails(K, group, frames, merge(spec, railTopY=deckHeight + spec.railTopYOffset), mats,
        Obj(closedLoop=closedLoop, deckBaseY=deckHeight, sleeperMat=mats.timberSleeper))

# ── Public Factory ───────────────────────────────────────────────────────────
def createRailwayTrack(K, parent, opts=undefined):
    if opts is undefined:
        opts = Obj()
    if opts is not undefined and (not is_object(opts) or opts is None or isinstance(opts, list)):
        raise JsTypeError("createRailwayTrack: opts must be a plain object")
    type_, layout, length, radius, angle, turnSign, spiralLength, maxGrade, waypoints, closed, designSpeed, enableCant, deckHeight, x, y, z, yaw, name = fields(opts,
        type="ballast_timber", layout="straight", length=60, radius=75, angle=undefined, turnSign=1, spiralLength=12,
        maxGrade=0.028, waypoints=None, closed=False, designSpeed=16, enableCant=True, deckHeight=undefined, x=0, y=0,
        z=0, yaw=0, name=undefined)
    if angle is undefined:
        angle = math.pi / 3

    if not includes(RAILWAY_TYPES, type_):
        raise RangeError(f"createRailwayTrack: type must be one of {join(RAILWAY_TYPES, ", ")} (got {text(type_)})")
    if not is_finite(length) or length <= 0:
        raise RangeError(f"createRailwayTrack: length must be positive (got {text(length)})")

    baseSpec = RAILWAY_SPECS[type_]
    resolvedDeckHeight = (max(1.8, deckHeight) if is_finite(deckHeight)
        else baseSpec.defaultDeckHeight) if type_ == "stone_viaduct" else 0
    railTopY = resolvedDeckHeight + baseSpec.railTopYOffset if type_ == "stone_viaduct" else baseSpec.railTopY
    halfRailCenter = (baseSpec.gauge + baseSpec.railHeadWidth) * 0.5

    group = seat(K.anchor(parent, uid(f"Railway_{text(type_)}", name)), Obj(x=x, y=y, z=z, yaw=yaw))

    table = buildCenterlineTable(Obj(layout=layout, length=length, radius=radius, angle=angle, turnSign=turnSign,
        spiralLength=spiralLength, maxGrade=maxGrade, waypoints=waypoints, closed=closed, step=0.25))

    cosYaw = math.cos(yaw)
    sinYaw = math.sin(yaw)

    trackData = Obj(type=type_, layout=layout, gauge=baseSpec.gauge, railHeadWidth=baseSpec.railHeadWidth,
        halfRailCenter=halfRailCenter, railTopY=railTopY, deckHeight=resolvedDeckHeight, designSpeed=designSpeed,
        enableCant=False if type_ == "street_grooved_tramway" else bool(enableCant), electrified=baseSpec.electrified,
        contactWireAboveRail=baseSpec.contactWireAboveRail, mastPitch=baseSpec.mastPitch or 24,
        staggerMax=baseSpec.staggerMax or 0, mastStations=None, mastStaggers=None, mastWireLocal=None,
        samples=table.samples, totalLength=table.totalLength, closed=table.closed, originX=x, originY=y, originZ=z,
        yaw=yaw, cosYaw=cosYaw, sinYaw=sinYaw)
    group.userData.track = trackData

    # A2 + A3: Precompute catenary mast stations & straight-chord wire anchor points BEFORE building geometry
    if type_ == "modern_concrete_catenary":
        precomputeCatenarySpans(trackData, baseSpec)

    frameStep = 1.0 if table.totalLength > 80 else 0.6
    frameCount = max(8, math.ceil(table.totalLength / frameStep))
    frames = []
    for i in range(frameCount + 1):
        if table.closed and i == frameCount:
            break
        s = div(i, frameCount) * table.totalLength
        frames.append(sampleRailwayLocal(trackData, s))

    mats = getRailwayMaterials(K)
    if type_ == "ballast_timber":
        buildBallastAndRails(K, group, frames, baseSpec, mats, Obj(closedLoop=table.closed,
            sleeperMat=mats.timberSleeper))
    elif type_ == "modern_concrete_catenary":
        buildBallastAndRails(K, group, frames, baseSpec, mats, Obj(closedLoop=table.closed, sleeperMat=mats.concrete,
            isConcrete=True))
        buildOverheadCatenary(K, group, trackData, baseSpec, mats)
    elif type_ == "street_grooved_tramway":
        buildStreetGroovedTramway(K, group, frames, trackData, baseSpec, mats, Obj(closedLoop=table.closed))
    elif type_ == "narrow_gauge_industrial":
        buildBallastAndRails(K, group, frames, baseSpec, mats, Obj(closedLoop=table.closed,
            sleeperMat=mats.timberSleeper))
    elif type_ == "stone_viaduct":
        buildStoneViaduct(K, group, frames, trackData, baseSpec, mats, Obj(closedLoop=table.closed,
            deckHeight=resolvedDeckHeight))

    startS = sampleRailwayLocal(trackData, 0)
    midS = sampleRailwayLocal(trackData, table.totalLength * 0.5)
    endS = sampleRailwayLocal(trackData, table.totalLength)
    anchors = Obj(start=K.anchor(group, f"{text(group.name)}.start", startS.pos.x, startS.pos.y, startS.pos.z),
        mid=K.anchor(group, f"{text(group.name)}.mid", midS.pos.x, midS.pos.y, midS.pos.z), end=K.anchor(group,
        f"{text(group.name)}.end", endS.pos.x, endS.pos.y, endS.pos.z))

    if layout == "straight":
        hw = (baseSpec.streetWidth or baseSpec.viaductWidth or baseSpec.ballastBottomWidth) * 0.5
        tagSurface(group, Obj(id=f"{text(group.name)}.deck", type="floor", topY=railTopY, rect=Obj(minX=-hw, maxX=hw,
            minZ=0, maxZ=table.totalLength)))

    K.applyShadowDefaults(group)

    return expose(group, Obj(sample=lambda s, out=undefined, *_: sampleRailway(trackData, s, out)), anchors,
        Obj(type=type_, layout=layout, gauge=baseSpec.gauge, railTopY=railTopY, deckHeight=resolvedDeckHeight,
        totalLength=table.totalLength, electrified=baseSpec.electrified,
        contactWireAboveRail=baseSpec.contactWireAboveRail, mastStations=slice_of(trackData.mastStations)
        if truthy(trackData.mastStations) else None, closed=table.closed))

