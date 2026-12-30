# SPDX-License-Identifier: MIT
# Translated from src/library/mechanisms.js. Do not edit.
"""NEngine Deterministic Kinetic Mechanisms Catalog ("Noetic Machine" Suite — 7 Mechanisms)

Frame-pure, closed-manifold, horologically exact mechanical assemblies built on
the procedural atelier (`K`) and tagged for spatial & physics validation:
  1. `createVoidConveyor`        — Brass-and-slate conveyor with opaque hooded dark void portals
  2. `createUnderfloorDrive`     — Glazed recessed floor shaft trench with right-angle miter bevel take-offs
  3. `createWallGearTrain`       — Wall-mounted compound horological gear train, escapement & pendulum
  4. `createOverheadLineShaft`   — Ceiling-bracketed power transmission line shaft & vertical belt loops
  5. `createHoodedFeedChute`     — Curved brass chute between upper & lower baffled dark void hoods
  6. `createDifferentialAssembly`— Grounded specimen planetary differential (sun, 3 planets, ring, carrier)
  7. `createCamRockerDrive`      — Grounded pedestal cam, compressing spring roller follower & rocker linkage

All meshes are closed outward two-manifolds (`auditManifolds`: 0 open, 0 inverted),
all moving parts carry `userData.nxNoBake = true` and `userData.nxDynamic = true`,
and every `setTime` / `setPhase` / `setProgress` setter is 100% stateless and seek-safe.
"""
import math
from ..js import (Obj, at, default, div, fields, freeze_data, i32, irange, iround, is_finite, is_number,
    length as js_length, map_with, merge, nil, number, rem, reverse, slice_of, take, text, truthy, undefined)
from ..core import three as T
from ..validation.spatial_tags import tagProp
from ..core.math import (clamp, lerp, pi, tau, sin, cos)
from .common import uid, seat, expose

def begin(K=undefined, parent=undefined, prefix=undefined, opts=undefined, *_):
    name = uid(prefix, opts.name)
    return Obj(name=name, g=seat(K.anchor(parent, name), opts), m=K.m)

def markMovingSubtree(root):
    """Marks a moving pivot and its entire descendant subtree with `nxNoBake = true`
    so static batchers preserve every dynamic moving assembly untouched.
    """
    root.userData.nxNoBake = True
    def fn(o, *_):
        o.userData.nxNoBake = True
    root.traverse(fn)
    return root

def dynPivot(K, parent, name, x=undefined, y=undefined, z=undefined):
    if x is undefined:
        x = 0
    if y is undefined:
        y = 0
    if z is undefined:
        z = 0
    o = K.dynamic(parent, name, x, y, z)
    o.userData.nxNoBake = True
    return o

def safeMod01(x):
    f = x - math.floor(x)
    return 0 if f >= 1 else f + 1 if f < 0 else f

# ── Watertight Closed-Manifold Horological Geometry Builders ────────────────
def polyArea2D(pts):
    a = 0
    for i in range(len(pts)):
        p = pts[i]
        q = pts[rem(i + 1, len(pts))]
        a += p[0] * q[1] - q[0] * p[1]
    return a * 0.5

def pushTri(verts, a, b, c, *_):
    verts.extend([a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]])

def pushQuad(verts, a, b, c, d):
    pushTri(verts, a, b, c)
    pushTri(verts, a, c, d)

def finalizeSolidGeo(K, verts, uvScale=0.25):
    geo = T.BufferGeometry()
    geo.setAttribute("position", T.Float32BufferAttribute(verts, 3))
    geo.computeVertexNormals()
    K.applyBoxProjectedUVs(geo, uvScale)
    K.ensureOutward(geo)
    return geo

def buildStarPrismGeo(K, pts2D, halfW, uvScale=0.25):
    """Closed watertight prism extruded along local Z in [-halfW, +halfW] from a star-shaped
    2D perimeter around the origin (0, 0). Split face normals keep gear teeth and faces crisp.
    """
    ring = reverse(slice_of(pts2D)) if polyArea2D(pts2D) < 0 else pts2D
    n = len(ring)
    verts = []
    fc = [0, 0, halfW]
    bc = [0, 0, -halfW]
    for i in range(n):
        p = ring[i]
        q = ring[rem(i + 1, n)]
        fp = [p[0], p[1], halfW]
        fq = [q[0], q[1], halfW]
        bp = [p[0], p[1], -halfW]
        bq = [q[0], q[1], -halfW]
        pushTri(verts, fc, fp, fq)
        pushTri(verts, bc, bq, bp)
        pushQuad(verts, fp, bp, bq, fq)
    return finalizeSolidGeo(K, verts, uvScale)

def buildAnnularPrismGeo(K, outer2D, inner2D, halfW, uvScale=0.25):
    """Closed watertight annular prism extruded along local Z in [-halfW, +halfW] between
    matched-count CCW outer and inner 2D contours. Guarantees exact 2-manifold edge pairing.
    """
    out = reverse(slice_of(outer2D)) if polyArea2D(outer2D) < 0 else outer2D
    inn = reverse(slice_of(inner2D)) if polyArea2D(inner2D) < 0 else inner2D
    n = len(out)
    verts = []
    for i in range(n):
        j = rem(i + 1, n)
        of0 = [out[i][0], out[i][1], halfW]
        of1 = [out[j][0], out[j][1], halfW]
        ob0 = [out[i][0], out[i][1], -halfW]
        ob1 = [out[j][0], out[j][1], -halfW]
        if0 = [inn[i][0], inn[i][1], halfW]
        if1 = [inn[j][0], inn[j][1], halfW]
        ib0 = [inn[i][0], inn[i][1], -halfW]
        ib1 = [inn[j][0], inn[j][1], -halfW]
        # Front & back annular faces
        pushQuad(verts, of0, of1, if1, if0)
        pushQuad(verts, ob0, ib0, ib1, ob1)
        # Outer & inner side walls
        pushQuad(verts, of0, ob0, ob1, of1)
        pushQuad(verts, if0, if1, ib1, ib0)
    return finalizeSolidGeo(K, verts, uvScale)

def spurGearContour(teeth, mod, opts=undefined):
    """Generates an exact horological spur gear tooth contour (6 vertices per tooth).
    Tooth 0 is centered precisely at angle 0 (+X).
    """
    opts = default(opts, Obj())
    internal = opts.internal
    if internal is undefined:
        internal = False
    z = max(8, iround(teeth))
    rp = mod * z * 0.5
    addendum = mod * 0.90
    dedendum = mod * 1.15
    rRoot = rp + dedendum if internal else max(rp * 0.28, rp - dedendum)
    rTip = max(rp * 0.45, rp - addendum) if internal else rp + addendum
    step = tau / z
    pts = []
    # Half-angles around each tooth center (tooth 0 centered at angle 0)
    offsets = [[-0.31, rRoot], [-0.235, rp], [-0.14, rTip], [0.14, rTip], [0.235, rp], [0.31, rRoot]]
    for i in range(z):
        center = i * step
        for k in range(len(offsets)):
            a = center + offsets[k][0] * step
            r = offsets[k][1]
            pts.append([cos(a) * r, sin(a) * r])
    return Obj(pts=pts, pitchRadius=rp, rootRadius=rRoot, tipRadius=rTip, teeth=z, module=mod)

def meshedSpurAngle(theta1, z1, z2, linkAngle=undefined):
    """Exact meshing angle for external spur gear 2 driven by gear 1 when gear 2's center
    lies at direction `linkAngle` (radians in XY plane) from gear 1's center.
    """
    if linkAngle is undefined:
        linkAngle = 0
    return linkAngle + pi - div(pi, z2) - div(z1, z2) * (theta1 - linkAngle)

def addSpurGear(K, parent, material, opts=undefined):
    """Adds a closed-manifold horological spur gear (solid or spoked annular rim + hub)
    centered in XY with rotation axis along local Z.
    """
    teeth, mod, faceWidth, spokes, hubRadius, hubWidth, hubMaterial, name = fields(opts, teeth=20, module=0.006,
        faceWidth=0.018, spokes=0, hubRadius=0, hubWidth=0, hubMaterial=None, name="spurGear")
    spec = spurGearContour(teeth, mod)
    pts, rp, rRoot = spec.pts, spec.pitchRadius, spec.rootRadius
    halfW = faceWidth * 0.5
    rimInnerR = max(rRoot * 0.68, min(rRoot * 0.80, rRoot - mod * 1.4)) if spokes > 0 else 0
    actualHubR = hubRadius if hubRadius > 0 else min(rRoot * 0.34, max(0.010, rp * 0.24))
    actualHubW = hubWidth if hubWidth > 0 else faceWidth * 1.35

    if spokes > 0 and rimInnerR > actualHubR + 0.008:
        def fn(item):
            x, y = take(item, 2)
            inv = rimInnerR / max(1e-6, math.hypot(x, y))
            return [x * inv, y * inv]
        innerPts = [fn(v) for v in pts]
        rimGeo = buildAnnularPrismGeo(K, pts, innerPts, halfW, 0.22)
        rim = K.solid(K.mesh(parent, rimGeo, material))
        rim.name = f"{name}.rim"

        spokeLen = rimInnerR - actualHubR + 0.006
        spokeW = clamp(rp * 0.11, 0.005, 0.018)
        spokeD = faceWidth * 0.62
        for i in irange(spokes):
            a = i * tau / spokes
            midR = actualHubR + (rimInnerR - actualHubR) * 0.5
            sp = K.box(parent, material, cos(a) * midR, sin(a) * midR, 0, spokeLen, spokeW, spokeD)
            sp.rotation.z = a
            sp.name = f"{name}.spoke.{i}"
    else:
        discGeo = buildStarPrismGeo(K, pts, halfW, 0.22)
        disc = K.solid(K.mesh(parent, discGeo, material))
        disc.name = f"{name}.body"

    hub = K.cyl(parent, hubMaterial or material, 0, 0, 0, actualHubR, actualHubW, 18)
    hub.rotation.x = pi / 2
    hub.name = f"{name}.hub"
    return spec

def addInternalRingGear(K, parent, material, opts=undefined):
    """Adds a closed-manifold internal ring gear (inward-pointing teeth on inner bore,
    smooth exterior rim) centered in XY with rotation axis along local Z.
    """
    teeth, mod, faceWidth, rimWall, name = fields(opts, teeth=42, module=0.0055, faceWidth=0.022, rimWall=0.016,
        name="ringGear")
    spec = spurGearContour(teeth, mod, Obj(internal=True))
    outerR = spec.rootRadius + rimWall
    def fn(item):
        x, y = take(item, 2)
        inv = outerR / max(1e-6, math.hypot(x, y))
        return [x * inv, y * inv]
    outerPts = [fn(v) for v in spec.pts]
    geo = buildAnnularPrismGeo(K, outerPts, spec.pts, faceWidth * 0.5, 0.22)
    mesh = K.solid(K.mesh(parent, geo, material))
    mesh.name = f"{name}.ring"
    return merge(spec, outerRadius=outerR, mesh=mesh)

def addMiterBevelGear(K, parent, material, opts=undefined):
    """Adds a closed-manifold conical 45-degree miter bevel gear aligned along local +Y
    (large back cone at y = 0, small front face at y = coneH, pitch apex at y = pitchRadius).
    """
    teeth, pitchRadius, taper, hubRadius, hubLength, name = fields(opts, teeth=16, pitchRadius=0.048, taper=0.60,
        hubRadius=0.018, hubLength=0.016, name="bevel")
    z = max(10, iround(teeth))
    mod = 2 * pitchRadius / z
    pts = spurGearContour(z, mod).pts
    coneH = pitchRadius * (1 - taper)
    n = len(pts)
    verts = []
    bc = [0, 0, 0]
    tc = [0, coneH, 0]
    for i in range(n):
        p = pts[i]
        q = pts[rem(i + 1, n)]
        # Map 2D contour into XZ plane so tooth 0 points along +X
        b0 = [p[0], 0, p[1]]
        b1 = [q[0], 0, q[1]]
        t0 = [p[0] * taper, coneH, p[1] * taper]
        t1 = [q[0] * taper, coneH, q[1] * taper]
        pushTri(verts, bc, b0, b1)
        pushTri(verts, tc, t1, t0)
        pushQuad(verts, b0, t0, t1, b1)
    geo = finalizeSolidGeo(K, verts, 0.20)
    cone = K.solid(K.mesh(parent, geo, material))
    cone.name = f"{name}.cone"
    hub = K.cyl(parent, material, 0, -hubLength * 0.5, 0, hubRadius, hubLength, 18)
    hub.name = f"{name}.hub"
    return Obj(teeth=z, pitchRadius=pitchRadius, coneH=coneH)

def addEscapementWheel(K, parent, material, opts=undefined):
    """Adds an asymmetric horological club-tooth escapement wheel in XY (axis Z)."""
    teeth, outerRadius, faceWidth, spokes, name = fields(opts, teeth=15, outerRadius=0.064, faceWidth=0.010, spokes=5,
        name="escapeWheel")
    z = max(10, iround(teeth))
    rRoot = outerRadius * 0.74
    rInner = outerRadius * 0.62
    step = tau / z
    outerPts = []
    for i in range(z):
        a = i * step
        outerPts.append([cos(a) * rRoot, sin(a) * rRoot])
        outerPts.append([cos(a + step * 0.20) * (rRoot + (outerRadius - rRoot) * 0.32),
            sin(a + step * 0.20) * (rRoot + (outerRadius - rRoot) * 0.32)])
        outerPts.append([cos(a + step * 0.52) * outerRadius, sin(a + step * 0.52) * outerRadius])
        outerPts.append([cos(a + step * 0.60) * outerRadius, sin(a + step * 0.60) * outerRadius])
        outerPts.append([cos(a + step * 0.48) * rRoot, sin(a + step * 0.48) * rRoot])
    def fn(item):
        x, y = take(item, 2)
        inv = rInner / max(1e-6, math.hypot(x, y))
        return [x * inv, y * inv]
    innerPts = [fn(v) for v in outerPts]
    rimGeo = buildAnnularPrismGeo(K, outerPts, innerPts, faceWidth * 0.5, 0.18)
    rim = K.solid(K.mesh(parent, rimGeo, material))
    rim.name = f"{name}.rim"

    hubR = outerRadius * 0.22
    hub = K.cyl(parent, material, 0, 0, 0, hubR, faceWidth * 1.6, 16)
    hub.rotation.x = pi / 2
    hub.name = f"{name}.hub"
    spokeLen = rInner - hubR + 0.005
    for i in irange(spokes):
        a = div(i * tau, spokes)
        mid = hubR + (rInner - hubR) * 0.5
        sp = K.box(parent, material, cos(a) * mid, sin(a) * mid, 0, spokeLen, outerRadius * 0.075, faceWidth * 0.7)
        sp.rotation.z = a
        sp.name = f"{name}.spoke.{i}"
    return Obj(teeth=z, outerRadius=outerRadius, rootRadius=rRoot)

def buildSweptRibbonGeo(K, frames, width, thickness, uvScale=0.3):
    """Sweeps a closed watertight rectangular ribbon along 2D XY centerline frames `{ p, n }`
    with half-width along Z and thickness along `n`.
    """
    hw = width * 0.5
    ht = thickness * 0.5
    def ring(f=undefined, *_):
        px, py = take(f.p, 2)
        nx, ny = take(f.n, 2)
        return [[px + nx * ht, py + ny * ht, -hw],  # 0: top-back
[px + nx * ht, py + ny * ht, hw],  # 1: top-front
[px - nx * ht, py - ny * ht, hw],  # 2: bot-front
[px - nx * ht, py - ny * ht, -hw],  # 3: bot-back
]
    verts = []
    rings = [ring(v) for v in frames]
    for i in range(len(rings) - 1):
        A = rings[i]
        B = at(rings, i + 1)
        pushQuad(verts, A[0], A[1], B[1], B[0])  # top
        pushQuad(verts, A[1], A[2], B[2], B[1])  # front
        pushQuad(verts, A[2], A[3], B[3], B[2])  # bottom
        pushQuad(verts, A[3], A[0], B[0], B[3])  # back
    S = rings[0]
    E = rings[len(rings) - 1]
    pushQuad(verts, S[0], S[3], S[2], S[1])
    pushQuad(verts, E[0], E[1], E[2], E[3])
    return finalizeSolidGeo(K, verts, uvScale)

def addHorizontalVoidHood(K, parent, opts):
    """Builds an opaque hooded dark void chamber with solid roof/floor/side/back walls,
    deep dark interior recess + upper interior baffle curtain, and open 4-bar brass mouth bezel.
    Mouth faces `+dirX` (`dirX = +1` for left chamber facing +X; `dirX = -1` for right chamber facing -X).
    """
    name, xBack, xMouth, yFloor, yBelt, hoodHeight, innerWidth, wallT, dirX, baffleClearH = fields(opts, name=undefined,
        xBack=undefined, xMouth=undefined, yFloor=undefined, yBelt=undefined, hoodHeight=undefined,
        innerWidth=undefined, wallT=0.024, dirX=1, baffleClearH=0.14)
    m = K.m
    depth = abs(xMouth - xBack)
    cx = (xBack + xMouth) * 0.5
    outerW = innerWidth + 2 * wallT
    yRoof = yBelt + hoodHeight
    boxH = yRoof - yFloor
    mouthInnerH = hoodHeight - wallT

    # Grounded plinth pedestal under the chamber so the housing anchors solidly to y = 0
    if yFloor > 0.01:
        K.boxOn(parent, m.castIron, cx, 0, 0, depth + 0.02, 0.04, outerW + 0.04).name = f"{text(name)}.plinthFoot"
        for sz in [-1, 1]:
            K.boxOn(parent, m.castIron, cx, 0.04, sz * (outerW * 0.5 - 0.03), depth - 0.04, max(0.02, yFloor - 0.04),
                0.05).name = f"{text(name)}.standLeg"
        K.boxOn(parent, m.bronzeDark, cx, max(0.04, yFloor * 0.42), 0, depth - 0.08, 0.036,
            outerW - 0.12).name = f"{text(name)}.standTie"

    # Solid 5-wall opaque enclosure (floor, roof, back wall, left/right side walls — zero coplanar overlap)
    sideLen = depth - wallT
    sideCx = xMouth - dirX * (sideLen * 0.5)
    K.boxOn(parent, m.castIron, cx, yFloor, 0, depth, wallT, outerW).name = f"{text(name)}.floor"
    K.boxOn(parent, m.castIron, cx, yRoof - wallT, 0, depth, wallT, outerW).name = f"{text(name)}.roof"
    K.boxOn(parent, m.castIron, xBack + dirX * (wallT * 0.5), yFloor + wallT, 0, wallT, boxH - 2 * wallT,
        outerW).name = f"{text(name)}.backWall"
    for sz in [-1, 1]:
        K.boxOn(parent, m.castIron, sideCx, yFloor + wallT, sz * (innerWidth * 0.5 + wallT * 0.5), sideLen,
            boxH - 2 * wallT, wallT).name = f"{text(name)}.sideWall"

    # Stepped dark bronze cap molding on roof
    K.roundedBox(parent, m.bronzeDark, cx, yRoof + 0.008, 0, depth + 0.016, 0.016, outerW + 0.016, Obj(radius=0.004,
        segments=2)).name = f"{text(name)}.roofCap"

    # Deep obsidian interior lining (non-coplanar, inset 0.006 m inside enclosure)
    liningT = 0.006
    innerDepth = depth - wallT - 0.016
    innerCx = xBack + dirX * (wallT + 0.006 + innerDepth * 0.5)
    K.boxOn(parent, m.night, xBack + dirX * (wallT + liningT * 0.5 + 0.004), yFloor + wallT + 0.004, 0, liningT,
        boxH - 2 * wallT - 0.008, innerWidth - 0.012).name = f"{text(name)}.voidBack"
    for sz in [-1, 1]:
        K.boxOn(parent, m.night, innerCx, yFloor + wallT + 0.004, sz * (innerWidth * 0.5 - liningT * 0.5 - 0.004),
            innerDepth, boxH - 2 * wallT - 0.008, liningT).name = f"{text(name)}.voidSide"
    K.boxOn(parent, m.night, innerCx, yFloor + wallT + 0.004, 0, innerDepth, liningT,
        innerWidth - 0.024).name = f"{text(name)}.voidFloor"

    # Hidden interior upper dark baffle curtain (hangs above item clearance, darkening interior sightline)
    baffleTop = yRoof - wallT - 0.005
    baffleBot = min(baffleTop - 0.02, yBelt + baffleClearH)
    if baffleTop - baffleBot > 0.018:
        K.boxOn(parent, m.ink2, xMouth - dirX * (depth * 0.34), baffleBot, 0, 0.012, baffleTop - baffleBot,
            innerWidth - 0.028).name = f"{text(name)}.baffle"

    # Open 4-bar brass mouth bezel framing the portal (strictly open in center!)
    bz = 0.016
    bzDepth = 0.020
    bzX = xMouth + dirX * (bzDepth * 0.5)
    portalW = innerWidth
    portalBot = yBelt - 0.018
    portalTop = yBelt + mouthInnerH
    portalH = max(0.06, portalTop - portalBot)
    K.box(parent, m.brass, bzX, portalTop + bz * 0.5, 0, bzDepth, bz, portalW + 2 * bz).name = f"{text(name)}.bezelTop"
    K.box(parent, m.brass, bzX, portalBot - bz * 0.5, 0, bzDepth, bz, portalW + 2 * bz).name = f"{text(name)}.bezelBot"
    for sz in [-1, 1]:
        K.box(parent, m.brass, bzX, portalBot + portalH * 0.5, sz * (portalW * 0.5 + bz * 0.5), bzDepth, portalH,
            bz).name = f"{text(name)}.bezelJamb"

    return Obj(xBack=xBack, xMouth=xMouth, yFloor=yFloor, yRoof=yRoof, depth=depth)

# ── 1. Void-Portal Conveyor ─────────────────────────────────────────────────
def buildConveyorCarrierItem(K, parent, kind, name):
    m = K.m
    if kind == "card":
        K.boxOn(parent, m.slate, 0, 0, 0, 0.132, 0.005, 0.096).name = f"{text(name)}.tray"
        K.boxOn(parent, m.ruledPaper, 0, 0.005, 0, 0.120, 0.004, 0.084).name = f"{text(name)}.card"
        K.boxOn(parent, m.ironGall, -0.036, 0.009, 0, 0.018, 0.002, 0.066).name = f"{text(name)}.band"
        return Obj(length=0.132, width=0.096, height=0.014)
    if kind == "cube":
        K.roundedBox(parent, m.slate, 0, 0.048, 0, 0.096, 0.096, 0.096, Obj(radius=0.006,
            segments=2)).name = f"{text(name)}.block"
        K.boxOn(parent, m.brass, 0, 0.096, 0, 0.062, 0.006, 0.062).name = f"{text(name)}.plate"
        K.cylOn(parent, m.ironGall, 0, 0.102, 0, 0.018, 0.004, 16).name = f"{text(name)}.seal"
        return Obj(length=0.096, width=0.096, height=0.108)
    if kind == "cylinder":
        K.cylOn(parent, m.walnut, 0, 0, 0, 0.042, 0.092, 20).name = f"{text(name)}.body"
        K.cylOn(parent, m.brass, 0, 0.010, 0, 0.0445, 0.010, 20).name = f"{text(name)}.bandLow"
        K.cylOn(parent, m.brass, 0, 0.072, 0, 0.0445, 0.010, 20).name = f"{text(name)}.bandHigh"
        K.lathe(parent, m.gold, [[0, 0.092], [0.038, 0.092], [0.032, 0.106], [0.014, 0.112], [0, 0.114]], 0, 0, 0,
            18).name = f"{text(name)}.cap"
        return Obj(length=0.090, width=0.090, height=0.114)
    # Default: 'folio'
    K.roundedSlab(parent, m.leather, 0, 0, 0, 0.158, 0.006, 0.116, 0.005).name = f"{text(name)}.coverBot"
    K.boxOn(parent, m.pages, 0.002, 0.006, 0, 0.146, 0.012, 0.106).name = f"{text(name)}.pages"
    K.roundedSlab(parent, m.leather, 0, 0.018, 0, 0.158, 0.005, 0.116, 0.005).name = f"{text(name)}.coverTop"
    K.boxOn(parent, m.brass, 0.076, 0.006, 0, 0.008, 0.012, 0.026).name = f"{text(name)}.clasp"
    return Obj(length=0.162, width=0.116, height=0.024)

def createVoidConveyor(K=undefined, parent=undefined, opts=undefined, *_):
    """Deterministic brass-and-slate conveyor assembly with opaque hooded dark void entrance &
    exit chambers at both ends, grounded trestles, twin side rails, rotating head/tail brass
    drums, evenly spaced idling rollers, external meshed brass spur drive gearset + crank
    coupler, and continuous zero-pop carrier circulation.
    """
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "VoidConveyor", opts)
    name, g, m = src.name, src.g, src.m
    length = max(1.2, number(default(js_length(opts), 2.4)))
    width = max(0.24, number(default(opts.width, 0.42)))
    height = max(0.45, number(default(opts.height, 0.78)))
    itemKind = opts.itemKind if opts.itemKind in ("folio", "card", "cube", "cylinder",) else "folio"
    itemCount = clamp(iround(default(opts.itemCount, 5)), 1, 16)
    defaultSpeed = abs(opts.speed) if is_finite(opts.speed) else 0.024
    direction = -1 if number(default(opts.direction, 1)) < 0 else 1

    # Probe item footprint first so hood depth guarantees 100% enclosure prior to recycle
    itemDimsMap = Obj(folio=Obj(length=0.162, width=0.116, height=0.024), card=Obj(length=0.132, width=0.096,
        height=0.014), cube=Obj(length=0.096, width=0.096, height=0.108), cylinder=Obj(length=0.090, width=0.090,
        height=0.114))
    itemDims = itemDimsMap[itemKind]
    itemHalfLen = js_length(itemDims) * 0.5

    wallT = 0.024
    hoodDepth = clamp(max(0.36, js_length(itemDims) + 0.20) if nil(opts.hoodDepth) else opts.hoodDepth,
        js_length(itemDims) + 0.14, length * 0.30)
    xLeftOuter = -length * 0.5
    xRightOuter = length * 0.5
    xLeftMouth = xLeftOuter + hoodDepth
    xRightMouth = xRightOuter - hoodDepth
    openSpan = xRightMouth - xLeftMouth

    drumR = 0.062
    rollerR = 0.042
    beltThick = 0.010
    beltTopY = height
    drumCenterY = beltTopY - beltThick - drumR
    rollerCenterY = beltTopY - beltThick - rollerR
    beltW = width - 0.056
    railW = 0.024
    railH = 0.088
    railZ = beltW * 0.5 + railW * 0.5 + 0.006

    # Opaque hooded dark void chambers at BOTH ends
    hoodInnerW = width + 0.04
    hoodH = max(0.24, itemDims.height + 0.14)
    hoodFloorY = max(0.14, drumCenterY - drumR - 0.055)
    addHorizontalVoidHood(K, g, Obj(name=f"{text(name)}.leftVoid", xBack=xLeftOuter, xMouth=xLeftMouth,
        yFloor=hoodFloorY, yBelt=beltTopY, hoodHeight=hoodH, innerWidth=hoodInnerW, wallT=wallT, dirX=1,
        baffleClearH=itemDims.height + 0.032))
    addHorizontalVoidHood(K, g, Obj(name=f"{text(name)}.rightVoid", xBack=xRightOuter, xMouth=xRightMouth,
        yFloor=hoodFloorY, yBelt=beltTopY, hoodHeight=hoodH, innerWidth=hoodInnerW, wallT=wallT, dirX=-1,
        baffleClearH=itemDims.height + 0.032))

    # Twin side rails spanning cleanly between both void chambers
    railSpan = openSpan + 0.04
    railBotY = drumCenterY - railH * 0.48
    for sz in [-1, 1]:
        K.boxOn(g, m.bronzeDark, 0, railBotY, sz * railZ, railSpan, railH, railW).name = f"{text(name)}.sideRail"
        K.boxOn(g, m.brass, 0, railBotY + railH, sz * railZ, railSpan, 0.010, railW
            + 0.004).name = f"{text(name)}.railCap"

    # Static slate belt deck bed (upper & lower return deck between drums)
    deckSpan = openSpan + hoodDepth * 0.6
    K.boxOn(g, m.slate, 0, beltTopY - beltThick, 0, deckSpan, beltThick, beltW).name = f"{text(name)}.beltUpper"
    K.boxOn(g, m.recess, 0, drumCenterY - drumR - 0.004, 0, openSpan - 0.12, 0.008,
        beltW - 0.02).name = f"{text(name)}.beltLower"

    # Grounded support trestles resting strictly on y = 0
    trestleCount = 3 if length > 2.8 else 2
    trestleXs = [xLeftMouth + openSpan * 0.22, xRightMouth - openSpan * 0.22] if trestleCount == 2 else [xLeftMouth
        + openSpan * 0.18, 0, xRightMouth - openSpan * 0.18]
    legH = max(0.08, railBotY - 0.036)
    for ti in range(len(trestleXs)):
        tx = trestleXs[ti]
        for sz in [-1, 1]:
            lz = sz * railZ
            K.roundedBox(g, m.castIron, tx, 0.018, lz, 0.095, 0.036, 0.095, Obj(radius=0.005,
                segments=2)).name = f"{text(name)}.foot"
            K.boxOn(g, m.walnut, tx, 0.036, lz, 0.048, legH, 0.048).name = f"{text(name)}.leg"
            K.boxOn(g, m.brass, tx, 0.036 + legH * 0.5, lz, 0.054, 0.014, 0.054).name = f"{text(name)}.legCollar"
        K.boxOn(g, m.castIron, tx, 0.16, 0, 0.036, 0.042, railZ * 2 - 0.04).name = f"{text(name)}.stretcher"
        K.boxOn(g, m.bronzeDark, tx, railBotY - 0.042, 0, 0.040, 0.042, railZ * 2 - 0.02).name = f"{text(name)}.bolster"

    # Head & tail rotating brass drums seated just inside the chamber thresholds
    drumXs = [xLeftMouth + 0.08, xRightMouth - 0.08]
    def fn(dx, i):
        d = dynPivot(K, g, f"{text(name)}.drum.{text(i)}", dx, drumCenterY, 0)
        cyl = K.cyl(d, m.brass, 0, 0, 0, drumR, beltW - 0.008, 28)
        cyl.rotation.x = pi / 2
        cyl.name = f"{text(name)}.drumBody"
        for sz in [-1, 1]:
            fl = K.cyl(d, m.gold, 0, 0, sz * (beltW * 0.5 - 0.004), drumR + 0.007, 0.008, 28)
            fl.rotation.x = pi / 2
            fl.name = f"{text(name)}.drumFlange"
        # 6 machined axial traction ribs so drum rotation is crisp & unmistakable
        for k in range(6):
            a = k * tau / 6
            rib = K.box(d, m.bronzeDark, cos(a) * (drumR - 0.001), sin(a) * (drumR - 0.001), 0, 0.006, 0.006,
                beltW - 0.016)
            rib.rotation.z = a
            rib.name = f"{text(name)}.drumRib.{k}"
        axleLen = railZ * 2 + railW + (0.095 if i == 1 else 0.04)
        axle = K.cyl(d, m.steel, 0, 0, 0.028 if i == 1 else 0, 0.014, axleLen, 14)
        axle.rotation.x = pi / 2
        axle.name = f"{text(name)}.drumAxle"
        markMovingSubtree(d)
        return d
    drums = map_with(drumXs, fn)

    # Evenly spaced idling rollers tucked cleanly below upper belt surface
    idlerStart = drumXs[0] + drumR + rollerR + 0.04
    idlerEnd = drumXs[1] - drumR - rollerR - 0.04
    idlerSpan = max(0, idlerEnd - idlerStart)
    idlerCount = max(2, math.floor(idlerSpan / 0.24) + 1) if idlerSpan > 0.14 else 1
    rollers = []
    for i in range(idlerCount):
        u = 0.5 if idlerCount == 1 else div(i, idlerCount - 1)
        rx = lerp(idlerStart, idlerEnd, u)
        rPivot = dynPivot(K, g, f"{text(name)}.roller.{i}", rx, rollerCenterY, 0)
        body = K.cyl(rPivot, m.steel, 0, 0, 0, rollerR, beltW - 0.012, 22)
        body.rotation.x = pi / 2
        body.name = f"{text(name)}.rollerBody"
        for k in range(4):
            a = k * tau / 4
            stripe = K.box(rPivot, m.brass, cos(a) * (rollerR - 0.001), sin(a) * (rollerR - 0.001), 0, 0.005, 0.005,
                beltW - 0.02)
            stripe.rotation.z = a
            stripe.name = f"{text(name)}.rollerKey.{k}"
        pin = K.cyl(rPivot, m.brass, 0, 0, 0, 0.008, railZ * 2 + railW + 0.016, 12)
        pin.rotation.x = pi / 2
        pin.name = f"{text(name)}.rollerAxle"
        markMovingSubtree(rPivot)
        rollers.append(rPivot)

    # External meshed brass spur drive gearset + crank/shaft coupler on front (+Z) of head drum
    gearPlaneZ = railZ + railW * 0.5 + 0.032
    gearMod = 0.0045
    zDrumGear = 24
    zDriveGear = 18
    rDrumGear = zDrumGear * gearMod * 0.5
    rDriveGear = zDriveGear * gearMod * 0.5
    gearDist = rDrumGear + rDriveGear
    gearLinkAngle = -2.35  # Down-and-inward toward trestle
    headX = drumXs[1]
    driveX = headX + cos(gearLinkAngle) * gearDist
    driveY = drumCenterY + sin(gearLinkAngle) * gearDist

    # Grounded bronze gear bracket tying drive axle solidly into the front side rail
    K.box(g, m.bronzeDark, (headX + driveX) * 0.5, (drumCenterY + driveY) * 0.5, railZ + railW * 0.5 + 0.010,
        gearDist + 0.05, 0.044, 0.018).name = f"{text(name)}.gearBracket"
    driveBoss = K.cyl(g, m.bronzeDark, driveX, driveY, railZ + railW * 0.5 + 0.012, 0.020, 0.028, 16)
    driveBoss.rotation.x = pi / 2
    driveBoss.name = f"{text(name)}.driveBearing"

    drumGearPivot = dynPivot(K, g, f"{text(name)}.drumGear", headX, drumCenterY, gearPlaneZ)
    addSpurGear(K, drumGearPivot, m.brass, Obj(teeth=zDrumGear, module=gearMod, faceWidth=0.016, spokes=6,
        hubMaterial=m.gold, name=f"{text(name)}.drumSpur"))
    markMovingSubtree(drumGearPivot)

    driveGearPivot = dynPivot(K, g, f"{text(name)}.driveGear", driveX, driveY, gearPlaneZ)
    addSpurGear(K, driveGearPivot, m.gold, Obj(teeth=zDriveGear, module=gearMod, faceWidth=0.016, spokes=4,
        hubMaterial=m.steel, name=f"{text(name)}.driveSpur"))
    # Shaft coupler + crank arm + turned walnut handle
    coupler = K.cyl(driveGearPivot, m.steel, 0, 0, 0.024, 0.012, 0.036, 14)
    coupler.rotation.x = pi / 2
    coupler.name = f"{text(name)}.coupler"
    crankR = 0.056
    K.box(driveGearPivot, m.brass, crankR * 0.5, 0, 0.040, crankR + 0.016, 0.014, 0.008).name = f"{text(name)}.crankArm"
    handle = K.cyl(driveGearPivot, m.walnut, crankR, 0, 0.062, 0.009, 0.042, 12)
    handle.rotation.x = pi / 2
    handle.name = f"{text(name)}.crankHandle"
    markMovingSubtree(driveGearPivot)

    # Void enclosure boundaries (100% enclosed with generous multi-frame margin before hiding/recycling!)
    concealMargin = 0.030
    leftConcealX = xLeftMouth - itemHalfLen - concealMargin
    rightConcealX = xRightMouth + itemHalfLen + concealMargin
    xLeftDeep = min(leftConcealX - 0.035, xLeftOuter + wallT + itemHalfLen + 0.014)
    xRightDeep = max(rightConcealX + 0.035, xRightOuter - wallT - itemHalfLen - 0.014)
    loopSpan = xRightDeep - xLeftDeep

    # Animated transverse brass cleats traveling cleanly inside belt span (hidden deep inside voids)
    cleatCount = max(8, iround(loopSpan / 0.18))
    cleatHalf = 0.006
    cleatLeftHide = xLeftMouth - cleatHalf - 0.014
    cleatRightHide = xRightMouth + cleatHalf + 0.014
    cleats = []
    for i in range(cleatCount):
        cp = dynPivot(K, g, f"{text(name)}.cleat.{i}", 0, beltTopY, 0)
        K.boxOn(cp, m.brass, 0, 0, 0, cleatHalf * 2, 0.0035, beltW - 0.016).name = f"{text(name)}.cleatBar"
        markMovingSubtree(cp)
        cleats.append(cp)

    # Circulating carrier specimens
    items = []
    for i in irange(itemCount):
        ip = dynPivot(K, g, f"{text(name)}.item.{i}", 0, beltTopY + 0.0035, 0)
        buildConveyorCarrierItem(K, ip, itemKind, f"{text(name)}.specimen.{i}")
        markMovingSubtree(ip)
        items.append(ip)

    voidZones = freeze_data(Obj(direction=direction, inVoidEnd=xLeftMouth if direction > 0 else xRightMouth,
        outVoidStart=xRightMouth if direction > 0 else xLeftMouth, leftMouthX=xLeftMouth, rightMouthX=xRightMouth,
        leftConcealX=leftConcealX, rightConcealX=rightConcealX, leftChamber=freeze_data(Obj(minX=xLeftOuter,
        maxX=xLeftMouth)), rightChamber=freeze_data(Obj(minX=xRightMouth, maxX=xRightOuter)),
        itemHalfLength=itemHalfLen, loopSpan=loopSpan))

    def evalItemState(i, travelDist):
        u = safeMod01(div(travelDist, loopSpan) + div(i, itemCount))
        cx = lerp(xLeftDeep, xRightDeep, u)
        minX = cx - itemHalfLen
        maxX = cx + itemHalfLen
        inLeftVoid = maxX <= xLeftMouth - 0.004
        inRightVoid = minX >= xRightMouth + 0.004
        visible = cx > leftConcealX and cx < rightConcealX
        return Obj(index=i, x=cx, y=beltTopY + 0.0035, z=0, u=u, visible=visible, inLeftVoid=inLeftVoid,
            inRightVoid=inRightVoid, inVoid=inLeftVoid or inRightVoid, fullyEnclosedInVoid=cx <= leftConcealX
            or cx >= rightConcealX, minX=minX, maxX=maxX)

    def setPhase(travelDist, *_):
        dist = travelDist if is_finite(travelDist) else 0
        # Exact belt-speed-locked drum & roller angles (clockwise when moving +X: rotation.z = -dist / R)
        drumTheta = -dist / drumR
        rollerTheta = -dist / rollerR
        for i in range(len(drums)):
            drums[i].rotation.z = drumTheta
        for i in range(len(rollers)):
            rollers[i].rotation.z = rollerTheta
        drumGearPivot.rotation.z = drumTheta
        driveGearPivot.rotation.z = meshedSpurAngle(drumTheta, zDrumGear, zDriveGear, gearLinkAngle)

        for i in range(len(cleats)):
            u = safeMod01(div(dist, loopSpan) + div(i, cleatCount))
            cx = lerp(xLeftDeep, xRightDeep, u)
            cleats[i].position.x = cx
            cleats[i].visible = cx > cleatLeftHide and cx < cleatRightHide

        for i in range(len(items)):
            st = evalItemState(i, dist)
            items[i].position.set(st.x, st.y, st.z)
            items[i].visible = st.visible

    def setTime(t, speedOverride=undefined, *_):
        if speedOverride is undefined:
            speedOverride = defaultSpeed
        safeT = t if is_finite(t) else 0
        spd = abs(speedOverride) if is_finite(speedOverride) else defaultSpeed
        setPhase(direction * spd * safeT)

    def getItemStates(t=undefined, speedOverride=undefined, *_):
        if speedOverride is undefined:
            speedOverride = defaultSpeed
        safeT = t if is_finite(t) else 0
        spd = abs(speedOverride) if is_finite(speedOverride) else defaultSpeed
        dist = direction * spd * safeT
        out = []
        for i in irange(itemCount):
            out.append(evalItemState(i, dist))
        return out

    def getVoidZones(*_):
        return voidZones

    setTime(0)
    tagProp(g, Obj(id=name, key=bool(default(opts.key, True)), instrument=True, dynamic=True))
    return expose(g, Obj(setTime=setTime, setPhase=setPhase, getVoidZones=getVoidZones, getItemStates=getItemStates),
        Obj(headDrum=drums[1], tailDrum=drums[0], driveGear=driveGearPivot), Obj(length=length, width=width,
        height=height, beltTopY=beltTopY, drumRadius=drumR, rollerRadius=rollerR, itemKind=itemKind,
        itemCount=itemCount, defaultSpeed=defaultSpeed, direction=direction, voidZones=voidZones))

# ── 2. Under-Floor Drive Shaft Trench ───────────────────────────────────────
def createUnderfloorDrive(K=undefined, parent=undefined, opts=undefined, *_):
    """Recessed glazed floor inspection trench with chamfered brass floor curb, quiet
    `nightGlass` cover panes, rotating horizontal brass main drive shaft, pillow-block
    bearings, and right-angle meshed 45-degree bevel/miter gear take-off junctions.
    """
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "UnderfloorDrive", opts)
    name, g, m = src.name, src.g, src.m
    length = max(0.9, number(default(js_length(opts), 2.6)))
    width = max(0.26, number(default(opts.width, 0.44)))
    depth = max(0.16, number(default(opts.depth, 0.28)))
    defaultSpeed = opts.speed if is_finite(opts.speed) else 0.38

    rawOffsets = opts.takeOffOffsets if isinstance(opts.takeOffOffsets,
        list) and js_length(opts.takeOffOffsets) else [-length * 0.28, length * 0.28]
    takeOffOffsets = [clamp(got if truthy(got := number(x)) else 0, -length * 0.38, length * 0.38) for x in rawOffsets]

    wallT = 0.028
    curbW = 0.036
    curbH = 0.012
    shaftY = -depth * 0.52
    shaftR = clamp(min(width, depth) * 0.068, 0.014, 0.024)

    # Recessed floor slab & four trench walls (strictly below y = 0)
    K.boxOn(g, m.recess, 0, -depth - 0.024, 0, length + 2 * wallT, 0.024, width + 2
        * wallT).name = f"{text(name)}.trenchFloor"
    for sz in [-1, 1]:
        K.boxOn(g, m.castIron, 0, -depth, sz * (width * 0.5 + wallT * 0.5), length + 2 * wallT, depth,
            wallT).name = f"{text(name)}.sideWall"
    for sx in [-1, 1]:
        K.boxOn(g, m.castIron, sx * (length * 0.5 + wallT * 0.5), -depth, 0, wallT, depth,
            width).name = f"{text(name)}.endWall"

    # Chamfered brass floor curb & cross-mullions flush at floor datum y = 0
    for sz in [-1, 1]:
        K.roundedBox(g, m.brass, 0, curbH * 0.5, sz * (width * 0.5 + curbW * 0.5), length + 2 * curbW, curbH, curbW,
            Obj(radius=0.003, segments=2)).name = f"{text(name)}.curbLong"
    for sx in [-1, 1]:
        K.roundedBox(g, m.brass, sx * (length * 0.5 + curbW * 0.5), curbH * 0.5, 0, curbW, curbH, width,
            Obj(radius=0.003, segments=2)).name = f"{text(name)}.curbEnd"

    # Quiet `nightGlass` cover panes divided by brass mullion bars
    paneCount = max(2, iround(default(opts.paneCount, length / 0.72)))
    mullionW = 0.018
    paneSpan = (length - mullionW * (paneCount - 1)) / paneCount
    for i in range(paneCount):
        px = -length * 0.5 + paneSpan * 0.5 + i * (paneSpan + mullionW)
        pane = K.boxOn(g, m.nightGlass, px, -0.010, 0, paneSpan - 0.004, 0.008, width - 0.012)
        pane.name = f"{text(name)}.glassPane.{i}"
        pane.userData.nxNoCollide = True
        if i < paneCount - 1:
            mx = px + paneSpan * 0.5 + mullionW * 0.5
            K.boxOn(g, m.brass, mx, -0.012, 0, mullionW, 0.020, width).name = f"{text(name)}.mullion.{i}"

    # Pillow-block bearings seated on trench floor at ends and midpoint
    bearingXs = [-length * 0.44, 0, length * 0.44]
    for i in range(len(bearingXs)):
        bx = bearingXs[i]
        # Avoid colliding directly with a take-off hub
        if any(abs(tx - bx) < 0.11 for tx in takeOffOffsets):
            continue
        pedH = max(0.03, shaftY + depth - shaftR * 1.4)
        K.boxOn(g, m.castIron, bx, -depth, 0, 0.068, 0.016, 0.12).name = f"{text(name)}.pillowFoot.{i}"
        K.boxOn(g, m.bronzeDark, bx, -depth + 0.016, 0, 0.046, pedH, 0.064).name = f"{text(name)}.pillowBody.{i}"
        cap = K.cyl(g, m.brass, bx, shaftY, 0, shaftR * 1.55, 0.040, 18)
        cap.rotation.z = pi / 2
        cap.name = f"{text(name)}.pillowCap.{i}"
        K.cylOn(g, m.gold, bx, shaftY + shaftR * 1.55, 0, 0.006, 0.014, 10).name = f"{text(name)}.oilCup.{i}"

    # Rotating horizontal brass main drive shaft (axis X)
    mainShaft = dynPivot(K, g, f"{text(name)}.mainShaft", 0, shaftY, 0)
    mainBar = K.cyl(mainShaft, m.brass, 0, 0, 0, shaftR, length - 0.03, 22)
    mainBar.rotation.z = pi / 2
    mainBar.name = f"{text(name)}.shaftBar"
    # Keyway stripe & machined collars so shaft rotation reads crisply through the glass
    K.box(mainShaft, m.bronzeDark, 0, shaftR + 0.0015, 0, length - 0.08, 0.004, 0.005).name = f"{text(name)}.shaftKey"
    for sx in [-1, 1]:
        collar = K.cyl(mainShaft, m.steel, sx * (length * 0.47), 0, 0, shaftR * 1.4, 0.022, 16)
        collar.rotation.z = pi / 2
        collar.name = f"{text(name)}.endCollar"

    # Meshed right-angle 45-degree bevel/miter gear take-off junctions
    bevelR = clamp(min(width, depth) * 0.19, 0.034, 0.062)
    bevelTeeth = 16
    takeOffs = []
    for i in range(len(takeOffOffsets)):
        tx = takeOffOffsets[i]
        sideSign = 1 if i % 2 == 0 else -1

        # Main-shaft miter gear: back cone at x = tx - bevelR, pointing +X toward apex (tx, shaftY, 0)
        mainBevel = K.anchor(mainShaft, f"{text(name)}.mainBevel.{i}", tx - bevelR, 0, 0)
        mainBevel.rotation.z = -pi / 2  # local +Y -> +X
        addMiterBevelGear(K, mainBevel, m.gold, Obj(teeth=bevelTeeth, pitchRadius=bevelR, taper=0.60,
            hubRadius=shaftR * 1.45, hubLength=0.018, name=f"{text(name)}.mainMiter.{i}"))

        # Side-wall take-off bronze gland bearing
        gland = K.cyl(g, m.bronzeDark, tx, shaftY, sideSign * (width * 0.5 - 0.014), shaftR * 1.6, 0.032, 16)
        gland.rotation.x = pi / 2
        gland.name = f"{text(name)}.gland.{i}"

        # Perpendicular branch shaft & meshing miter gear along sideSign * Z
        branchShaft = dynPivot(K, g, f"{text(name)}.takeOff.{i}", tx, shaftY, 0)
        branchBevel = K.anchor(branchShaft, f"{text(name)}.branchBevel.{i}", 0, 0, sideSign * bevelR)
        # Point local +Y back toward apex (0, 0, 0): if sideSign = +1 -> -Z (rotX = -pi/2); if -1 -> +Z (rotX = +pi/2)
        branchBevel.rotation.x = -sideSign * (pi / 2)
        addMiterBevelGear(K, branchBevel, m.brass, Obj(teeth=bevelTeeth, pitchRadius=bevelR, taper=0.60,
            hubRadius=shaftR * 1.35, hubLength=0.016, name=f"{text(name)}.branchMiter.{i}"))

        branchLen = max(0.05, width * 0.5 - bevelR + 0.02)
        bBar = K.cyl(branchShaft, m.steel, 0, 0, sideSign * (bevelR + branchLen * 0.5), shaftR * 0.82, branchLen, 16)
        bBar.rotation.x = pi / 2
        bBar.name = f"{text(name)}.branchShaft.{i}"
        K.box(branchShaft, m.brass, 0, shaftR * 0.85, sideSign * (bevelR + branchLen * 0.45), 0.004, 0.004,
            branchLen * 0.7).name = f"{text(name)}.branchKey.{i}"

        markMovingSubtree(branchShaft)
        takeOffs.append(Obj(shaft=branchShaft, sideSign=sideSign, x=tx, phaseOffset=pi / bevelTeeth))
    markMovingSubtree(mainShaft)

    def setPhase(theta, *_):
        a = theta if is_finite(theta) else 0
        mainShaft.rotation.x = a
        for i in range(len(takeOffs)):
            to = takeOffs[i]
            to.shaft.rotation.z = to.sideSign * a + to.phaseOffset

    def setTime(t, speedOverride=undefined, *_):
        if speedOverride is undefined:
            speedOverride = defaultSpeed
        safeT = t if is_finite(t) else 0
        spd = speedOverride if is_finite(speedOverride) else defaultSpeed
        setPhase(spd * safeT)

    setTime(0)
    tagProp(g, Obj(id=name, key=bool(default(opts.key, True)), instrument=True, mounted=True, dynamic=True))
    return expose(g, Obj(setTime=setTime, setPhase=setPhase), Obj(mainShaft=mainShaft,
        takeOffs=[t.shaft for t in takeOffs]), Obj(length=length, width=width, depth=depth, shaftY=shaftY,
        bevelRadius=bevelR, bevelTeeth=bevelTeeth, takeOffOffsets=takeOffOffsets, defaultSpeed=defaultSpeed))

# ── 3. Wall-Mounted Horological Gear Train ──────────────────────────────────
DEFAULT_WALL_TRAIN_SPECS = freeze_data([Obj(teeth=32, module=0.0080, angle=0, plane=0, spokes=6, material="brass"),
    Obj(teeth=20, module=0.0080, angle=0.42, plane=0, spokes=4, material="steel", compoundTeeth=26,
    compoundModule=0.0070, compoundPlane=1, compoundMaterial="brass"), Obj(teeth=18, module=0.0070, angle=-0.68,
    plane=1, spokes=4, material="gold"), Obj(teeth=14, module=0.0070, angle=0.55, plane=1, spokes=0,
    material="ironGallDeep", compoundTeeth=20, compoundModule=0.0060, compoundPlane=0, compoundMaterial="brass"),
    Obj(teeth=15, module=0.0060, angle=1.35, plane=0, spokes=0, material="steel", escapement=True, escapementTeeth=15)])

def createWallGearTrain(K=undefined, parent=undefined, opts=undefined, *_):
    """Wall-mounted horological brass & blued-steel compound gear train on grounded brass
    mounting plates & axle bosses, driving an oscillating anchor escapement, weighted brass
    pendulum, and taut-cable counterweight.
    """
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "WallGearTrain", opts)
    name, g, m = src.name, src.g, src.m
    s = clamp(number(default(opts.scale, 1.0)), 0.4, 2.5)
    mountDepth = clamp(number(default(opts.mountDepth, 0.095)), 0.05, 0.25) * s
    defaultSpeed = opts.speed if is_finite(opts.speed) else 0.12
    pendulumLen = clamp(number(default(opts.pendulumLength, 0.68)), 0.3, 1.5) * s
    weightDrop = clamp(number(default(opts.weightDrop, 0.44)), 0.18, 1.2) * s

    rawSpecs = opts.gearSpecs if isinstance(opts.gearSpecs,
        list) and js_length(opts.gearSpecs) >= 2 else DEFAULT_WALL_TRAIN_SPECS

    # Solve exact center-to-center pitch geometry and gear ratios across the train
    nodes = []
    for i in range(len(rawSpecs)):
        sp = rawSpecs[i]
        z = max(8, iround(default(sp.teeth, 20)))
        mod = default(sp.module, 0.0075) * s
        rp = z * mod * 0.5
        plane = default(sp.plane, i % 2)
        matKey = sp.material if truthy(sp.material) else "brass" if i % 2 == 0 else "steel"
        cTeeth = max(8, iround(sp.compoundTeeth)) if sp.compoundTeeth else 0
        cMod = default(sp.module if nil(sp.compoundModule) else sp.compoundModule, 0.007) * s
        cRp = cTeeth * cMod * 0.5 if cTeeth > 0 else rp
        cPlane = ((1 if plane == 0 else 0) if nil(sp.compoundPlane) else sp.compoundPlane) if cTeeth > 0 else plane

        if i == 0:
            nodes.append(Obj(index=0, x=0, y=0, teeth=z, module=mod, pitchRadius=rp, plane=plane, matKey=matKey,
                spokes=(6 if z >= 24 else 4) if nil(sp.spokes) else sp.spokes, compoundTeeth=cTeeth,
                compoundModule=cMod, compoundPitchRadius=cRp, compoundPlane=cPlane, compoundMatKey=sp.compoundMaterial
                or "brass", linkAngle=0, ratioFromRoot=1, phaseOffset=0, escapement=bool(sp.escapement),
                escapementTeeth=max(10, iround(default(sp.escapementTeeth, 15)))))
        else:
            prev = at(nodes, i - 1)
            driverTeeth = prev.compoundTeeth if prev.compoundTeeth > 0 else prev.teeth
            driverMod = prev.compoundModule if prev.compoundTeeth > 0 else prev.module
            driverRp = driverTeeth * driverMod * 0.5
            # Match module to driver gear so tooth pitches mesh cleanly!
            meshedMod = driverMod
            meshedRp = z * meshedMod * 0.5
            linkAngle = sp.angle if is_finite(sp.angle) else -0.45 if i % 2 == 0 else 0.45
            dist = driverRp + meshedRp
            cx = prev.x + cos(linkAngle) * dist
            cy = prev.y + sin(linkAngle) * dist
            ratio = -prev.ratioFromRoot * (driverTeeth / z)
            phaseOffset = meshedSpurAngle(prev.phaseOffset, driverTeeth, z, linkAngle)
            nodes.append(Obj(index=i, x=cx, y=cy, teeth=z, module=meshedMod, pitchRadius=meshedRp,
                plane=prev.compoundPlane, matKey=matKey, spokes=(6 if z >= 24 else 4 if z >= 18 else 0)
                if nil(sp.spokes) else sp.spokes, compoundTeeth=cTeeth, compoundModule=cMod, compoundPitchRadius=cRp,
                compoundPlane=((1 if prev.compoundPlane == 0 else 0) if nil(sp.compoundPlane) else sp.compoundPlane)
                if cTeeth > 0 else prev.compoundPlane, compoundMatKey=sp.compoundMaterial or "brass",
                linkAngle=linkAngle, ratioFromRoot=ratio, phaseOffset=phaseOffset, escapement=bool(i == len(rawSpecs)
                - 1 if nil(sp.escapement) else sp.escapement), escapementTeeth=max(10,
                iround(default(sp.escapementTeeth, 15)))))

    # Center gear layout around local X = 0, Y = 0
    minX = math.inf
    maxX = -math.inf
    minY = math.inf
    maxY = -math.inf
    for nd in nodes:
        r = max(nd.pitchRadius, nd.compoundPitchRadius) + nd.module * 1.4
        minX = min(minX, nd.x - r)
        maxX = max(maxX, nd.x + r)
        minY = min(minY, nd.y - r)
        maxY = max(maxY, nd.y + r)
    shiftX = -(minX + maxX) * 0.5
    shiftY = -(minY + maxY) * 0.5
    for nd in nodes:
        nd.x += shiftX
        nd.y += shiftY

    # Grounded architectural backplate & brass mounting frame at z = 0..plateT
    plateW = maxX - minX + 0.14 * s
    plateH = maxY - minY + 0.18 * s
    plateT = 0.018 * s
    K.roundedBox(g, m.bronzeDark, 0, 0, plateT * 0.5, plateW, plateH, plateT, Obj(radius=0.008 * s,
        segments=2)).name = f"{text(name)}.backplate"
    # Perimeter brass bezel molding proud of backplate
    frameBar = 0.014 * s
    for sy in [-1, 1]:
        K.box(g, m.brass, 0, sy * (plateH * 0.5 - frameBar * 0.5), plateT + 0.005 * s, plateW - 0.01 * s, frameBar,
            0.010 * s).name = f"{text(name)}.frameH"
    for sx in [-1, 1]:
        K.box(g, m.brass, sx * (plateW * 0.5 - frameBar * 0.5), 0, plateT + 0.005 * s, frameBar,
            plateH - 2 * frameBar - 0.01 * s, 0.010 * s).name = f"{text(name)}.frameV"
        for sy in [-1, 1]:
            stud = K.cyl(g, m.gold, sx * (plateW * 0.5 - 0.026 * s), sy * (plateH * 0.5 - 0.026 * s),
                plateT + 0.012 * s, 0.010 * s, 0.016 * s, 12)
            stud.rotation.x = pi / 2
            stud.name = f"{text(name)}.cornerBoss"

    # Plane Z coordinates projecting forward from backplate
    zPlanes = [plateT + mountDepth * 0.34, plateT + mountDepth * 0.62, plateT + mountDepth * 0.88]
    faceW = clamp(mountDepth * 0.16, 0.010, 0.024)

    # Build gears, axle bosses & arbors
    gearPivots = []
    escNode = nodes[len(nodes) - 1]
    for i in range(len(nodes)):
        nd = nodes[i]
        zPos = zPlanes[rem(nd.plane, 2)]
        bossLen = max(0.014, zPos - plateT - faceW * 0.55)
        boss = K.cyl(g, m.brass, nd.x, nd.y, plateT + bossLen * 0.5, 0.014 * s, bossLen, 14)
        boss.rotation.x = pi / 2
        boss.name = f"{text(name)}.axleBoss.{i}"

        pivot = dynPivot(K, g, f"{text(name)}.arbor.{i}", nd.x, nd.y, 0)
        matPrimary = at(m, nd.matKey) or m.brass
        gearHolder = K.anchor(pivot, f"{text(name)}.wheel.{i}", 0, 0, zPos)
        addSpurGear(K, gearHolder, matPrimary, Obj(teeth=nd.teeth, module=nd.module, faceWidth=faceW, spokes=nd.spokes,
            hubMaterial=m.gold, name=f"{text(name)}.gear.{i}"))

        if nd.compoundTeeth > 0:
            czPos = zPlanes[rem(nd.compoundPlane, 2)]
            compHolder = K.anchor(pivot, f"{text(name)}.compound.{i}", 0, 0, czPos)
            addSpurGear(K, compHolder, at(m, nd.compoundMatKey) or m.brass, Obj(teeth=nd.compoundTeeth,
                module=nd.compoundModule, faceWidth=faceW, spokes=4 if nd.compoundTeeth >= 22 else 0,
                hubMaterial=m.steel, name=f"{text(name)}.compGear.{i}"))

        maxZ = max(zPos, zPlanes[rem(nd.compoundPlane, 2)] if nd.compoundTeeth > 0 else zPos) + faceW
        if nd.escapement:
            escNode = nd
            escHolder = K.anchor(pivot, f"{text(name)}.escapementWheel", 0, 0, zPlanes[2])
            nd.escRadius = max(0.048 * s, nd.pitchRadius * 1.32)
            addEscapementWheel(K, escHolder, m.gold, Obj(teeth=nd.escapementTeeth, outerRadius=nd.escRadius,
                faceWidth=faceW * 0.72, spokes=5, name=f"{text(name)}.escape"))
            maxZ = zPlanes[2] + faceW * 0.8

        # Winding drum coaxial with Great Wheel (node 0) for counterweight cable
        if i == 0:
            nd.drumR = nd.pitchRadius * 0.42
            drum = K.cyl(pivot, m.bronzeDark, 0, 0, zPlanes[1], nd.drumR, faceW * 1.2, 20)
            drum.rotation.x = pi / 2
            drum.name = f"{text(name)}.windingDrum"
            maxZ = max(maxZ, zPlanes[1] + faceW * 0.9)

        arborLen = maxZ - plateT + 0.008 * s
        arbor = K.cyl(pivot, m.steel, 0, 0, plateT + arborLen * 0.5, 0.0055 * s, arborLen, 12)
        arbor.rotation.x = pi / 2
        arbor.name = f"{text(name)}.steelArbor.{i}"

        markMovingSubtree(pivot)
        gearPivots.append(Obj(pivot=pivot, node=nd))

    # Oscillating anchor escapement & weighted brass pendulum pivoted above escapement wheel
    escR = escNode.escRadius or 0.064 * s
    anchorX = escNode.x
    anchorY = escNode.y + escR * 1.48
    anchorZ = zPlanes[2]
    anchorBoss = K.cyl(g, m.brass, anchorX, anchorY, plateT + (anchorZ - plateT) * 0.5, 0.011 * s, anchorZ - plateT, 14)
    anchorBoss.rotation.x = pi / 2
    anchorBoss.name = f"{text(name)}.anchorBoss"

    anchorPivot = dynPivot(K, g, f"{text(name)}.anchorEscapement", anchorX, anchorY, anchorZ)
    anchorHub = K.cyl(anchorPivot, m.gold, 0, 0, 0, 0.012 * s, faceW * 1.1, 14)
    anchorHub.rotation.x = pi / 2
    anchorHub.name = f"{text(name)}.anchorHub"
    for sx in [-1, 1]:
        K.rod(anchorPivot, m.brass, [0, 0, 0], [sx * escR * 0.94, -escR * 0.58, 0], 0.0048 * s,
            8).name = f"{text(name)}.anchorArm"
        K.rod(anchorPivot, m.ironGall, [sx * escR * 0.94, -escR * 0.58, 0], [sx * escR * 0.64, -escR * 0.92, 0],
            0.0042 * s, 8).name = f"{text(name)}.palletNib"
    # Weighted brass pendulum descending from anchor arbor slightly behind front escape plane
    pendZ = -faceW * 0.95
    K.rod(anchorPivot, m.steel, [0, 0, pendZ], [0, -pendulumLen, pendZ], 0.0038 * s,
        8).name = f"{text(name)}.pendulumRod"
    bob = K.egg(anchorPivot, m.brass, 0, -pendulumLen, pendZ, 0.052 * s, 0.052 * s, 0.016 * s, 18)
    bob.name = f"{text(name)}.pendulumBob"
    bobRing = K.ring(anchorPivot, m.gold, 0, -pendulumLen, pendZ, 0.052 * s, 0.004 * s, 24)
    bobRing.rotation.set(0, 0, 0)
    bobRing.name = f"{text(name)}.pendulumRim"
    K.cyl(anchorPivot, m.gold, 0, -pendulumLen - 0.062 * s, pendZ, 0.009 * s, 0.014 * s,
        12).name = f"{text(name)}.ratingNut"
    markMovingSubtree(anchorPivot)

    # Weighted brass counterweight suspended on taut cable from Great Wheel drum tangent
    drumNode = nodes[0]
    cableX = drumNode.x - drumNode.drumR
    cableTopY = drumNode.y
    cableZ = zPlanes[1]
    cableMinDrop = max(plateH * 0.5 + 0.08 * s, 0.24 * s)

    cablePivot = dynPivot(K, g, f"{text(name)}.weightCable", 0, 0, 0)
    cableRod = K.cyl(cablePivot, m.steel, 0, 0, 0, 0.0024 * s, 1, 8)
    cableRod.name = f"{text(name)}.cableMesh"
    markMovingSubtree(cablePivot)

    weightPivot = dynPivot(K, g, f"{text(name)}.counterweight", cableX, cableTopY - cableMinDrop, cableZ)
    K.lathe(weightPivot, m.brass, [[0, -0.15 * s], [0.026 * s, -0.146 * s], [0.030 * s, -0.138 * s], [0.030 * s,
        -0.014 * s], [0.024 * s, -0.006 * s], [0.010 * s, 0], [0, 0]], 0, 0, 0, 20).name = f"{text(name)}.weightBody"
    hook = K.ring(weightPivot, m.gold, 0, 0.009 * s, 0, 0.009 * s, 0.0024 * s, 14)
    hook.rotation.set(0, 0, 0)
    hook.name = f"{text(name)}.weightHook"
    markMovingSubtree(weightPivot)

    _cableA = T.Vector3()
    _cableB = T.Vector3()

    def setPhase(rootTheta, *_):
        a0 = rootTheta if is_finite(rootTheta) else 0
        for i in range(len(gearPivots)):
            src = gearPivots[i]
            pivot, node = src.pivot, src.node
            pivot.rotation.z = node.ratioFromRoot * a0 + node.phaseOffset

        # Anchor escapement & pendulum oscillate synchronously at exact escape tooth-pass phase
        escAngle = escNode.ratioFromRoot * a0
        tickPhase = escNode.escapementTeeth * escAngle
        anchorPivot.rotation.z = 0.098 * sin(tickPhase)

        # Counterweight travels smoothly on taut cable (periodic bounded travel for endless seek safety)
        haul = 0.5 - 0.5 * cos(a0 * 0.35)
        weightTopY = cableTopY - cableMinDrop - weightDrop * haul
        weightPivot.position.set(cableX, weightTopY, cableZ)
        _cableA.set(cableX, weightTopY + 0.008 * s, cableZ)
        _cableB.set(cableX, cableTopY, cableZ)
        K.span(cableRod, _cableA, _cableB)

    def setTime(t, speedOverride=undefined, *_):
        if speedOverride is undefined:
            speedOverride = defaultSpeed
        safeT = t if is_finite(t) else 0
        spd = speedOverride if is_finite(speedOverride) else defaultSpeed
        setPhase(spd * safeT)

    def getGearAngles(t=undefined, speedOverride=undefined, *_):
        if speedOverride is undefined:
            speedOverride = defaultSpeed
        safeT = t if is_finite(t) else 0
        spd = speedOverride if is_finite(speedOverride) else defaultSpeed
        a0 = spd * safeT
        return [Obj(index=nd.index, teeth=nd.teeth, pitchRadius=nd.pitchRadius, x=nd.x, y=nd.y,
            angle=nd.ratioFromRoot * a0 + nd.phaseOffset, ratio=nd.ratioFromRoot) for nd in nodes]

    setTime(0)
    tagProp(g, Obj(id=name, key=bool(default(opts.key, True)), instrument=True, mounted=True, dynamic=True))
    return expose(g, Obj(setTime=setTime, setPhase=setPhase, getGearAngles=getGearAngles), Obj(anchor=anchorPivot,
        counterweight=weightPivot, gears=[p.pivot for p in gearPivots]), Obj(scale=s, mountDepth=mountDepth,
        plateWidth=plateW, plateHeight=plateH, gearCount=len(nodes), defaultSpeed=defaultSpeed))

# ── 4. Overhead Belt-and-Pulley Line Shaft ──────────────────────────────────
def buildBeltLoopProfile(rTop, rBot, drop, arcSegs=20):
    """Generates an exact closed-loop belt contour in 2D (z, y) wrapping around an upper
    pulley at (0, 0, rTop) and lower pulley at (0, -drop, rBot) with exact tangent straight runs.
    """
    sinA = clamp((rTop - rBot) / max(0.1, drop), -0.85, 0.85)
    alpha = math.asin(sinA)
    # Angles measured from +Z toward +Y:
    # Top arc wraps from -alpha through +pi/2 to pi + alpha
    # Bottom arc wraps from pi + alpha through 3*pi/2 to 2*pi - alpha
    pts = []
    for i in irange(0, arcSegs, last=True):
        a = lerp(-alpha, pi + alpha, div(i, arcSegs))
        pts.append([cos(a) * rTop, sin(a) * rTop])
    for i in irange(0, arcSegs, last=True):
        a = lerp(pi + alpha, tau - alpha, div(i, arcSegs))
        pts.append([cos(a) * rBot, -drop + sin(a) * rBot])

    # Precompute cumulative arc length for exact constant-speed belt cleat motion
    cumLen = [0]
    total = 0
    for i in range(len(pts)):
        p = pts[i]
        q = pts[rem(i + 1, len(pts))]
        total += math.hypot(q[0] - p[0], q[1] - p[1])
        cumLen.append(total)
    return Obj(pts=pts, cumLen=cumLen, totalLength=total)

def sampleLoopAtDistance(loop, dist):
    d = safeMod01(div(dist, loop.totalLength)) * loop.totalLength
    pts = loop.pts
    cum = loop.cumLen
    lo = 0
    hi = len(pts) - 1
    while lo < hi:
        mid = i32(lo + hi + 1) >> 1
        if cum[mid] <= d:
            lo = mid
        else:
            hi = mid - 1
    p = pts[lo]
    q = pts[rem(lo + 1, len(pts))]
    segLen = max(1e-8, cum[lo + 1] - cum[lo])
    f = clamp((d - cum[lo]) / segLen, 0, 1)
    z = lerp(p[0], q[0], f)
    y = lerp(p[1], q[1], f)
    dz = (q[0] - p[0]) / segLen
    dy = (q[1] - p[1]) / segLen
    return Obj(z=z, y=y, dz=dz, dy=dy)

def buildBeltLoopSolidGeo(K, loopPts, beltThick, beltWidth):
    n = len(loopPts)
    outer = []
    inner = []
    halfT = beltThick * 0.5
    for i in range(n):
        prev = at(loopPts, rem(i - 1 + n, n))
        curr = loopPts[i]
        next_ = loopPts[rem(i + 1, n)]
        t1x = curr[0] - prev[0]
        t1y = curr[1] - prev[1]
        l1 = got if truthy(got := math.hypot(t1x, t1y)) else 1
        t1x /= l1
        t1y /= l1
        t2x = next_[0] - curr[0]
        t2y = next_[1] - curr[1]
        l2 = got_2 if truthy(got_2 := math.hypot(t2x, t2y)) else 1
        t2x /= l2
        t2y /= l2
        # Outward normals for CCW loop: (ty, -tx)
        nx = t1y + t2y
        ny = -(t1x + t2x)
        nl = got_3 if truthy(got_3 := math.hypot(nx, ny)) else 1
        nx /= nl
        ny /= nl
        outer.append([curr[0] + nx * halfT, curr[1] + ny * halfT])
        inner.append([curr[0] - nx * halfT, curr[1] - ny * halfT])
    # Build annular prism in XY, then map (x_2d -> +Z, y_2d -> +Y, z_extrude -> +X)
    geo = buildAnnularPrismGeo(K, outer, inner, beltWidth * 0.5, 0.35)
    geo.rotateY(-pi / 2)
    K.ensureOutward(geo)
    return geo

def createOverheadLineShaft(K, parent, opts=undefined, *_):
    """Classic atelier ceiling/wall-bracketed power transmission line shaft with cast-iron
    drop-hanger brackets, rotating steel line shaft, flanged brass drive pulleys, and
    descending vertical loop drive belts with speed-matched animated lacing clasps.
    """
    if opts is undefined:
        opts = Obj()
    mountY = opts.y if is_finite(opts.y) else 2.6
    src = begin(K, parent, "OverheadLineShaft", merge(opts, y=mountY))
    name, g, m = src.name, src.g, src.m
    length = max(1.0, number(default(js_length(opts), 3.2)))
    dropHeight = clamp(number(default(opts.dropHeight, 1.35)), 0.45, 2.4)
    defaultSpeed = opts.speed if is_finite(opts.speed) else 0.42

    hangerDrop = 0.26
    shaftY = -hangerDrop
    shaftR = 0.020

    rawPulleys = opts.pulleyOffsets if isinstance(opts.pulleyOffsets,
        list) and js_length(opts.pulleyOffsets) else [-length * 0.30, 0, length * 0.30]
    def fn(entry, idx):
        if is_number(entry):
            rTop_2 = [0.108, 0.094, 0.120][rem(idx, 3)]
            return Obj(x=clamp(entry, -length * 0.42, length * 0.42), rTop=rTop_2, rBot=rTop_2 * 0.78, drop=dropHeight)
        rTop = clamp(number(default(entry.radius, 0.105)), 0.055, 0.18)
        rBot = clamp(number(default(entry.lowerRadius, rTop * 0.78)), 0.045, 0.16)
        d = clamp(number(default(entry.dropHeight, dropHeight)), 0.45, 2.4)
        return Obj(x=clamp(number(default(entry.x, 0)), -length * 0.42, length * 0.42), rTop=rTop, rBot=rBot, drop=d)
    pulleys = map_with(rawPulleys, fn)

    # Ceiling drop-hanger brackets mounted flush to local y = 0
    hangerCount = max(2, math.ceil(length / 1.25) + 1)
    for i in range(hangerCount):
        hx = lerp(-length * 0.46, length * 0.46, div(i, hangerCount - 1))
        if i > 0 and i < hangerCount - 1 and any(abs(p.x - hx) < 0.09 for p in pulleys):
            continue
        # Sole plate at ceiling y = 0..-0.022
        K.roundedBox(g, m.castIron, hx, -0.011, 0, 0.088, 0.022, 0.26, Obj(radius=0.004,
            segments=2)).name = f"{text(name)}.hangerPlate.{i}"
        for sz in [-1, 1]:
            K.cyl(g, m.brass, hx, -0.024, sz * 0.10, 0.008, 0.010, 10).name = f"{text(name)}.ceilingBolt"
            K.rod(g, m.castIron, [hx, -0.020, sz * 0.092], [hx, shaftY + 0.014, sz * 0.028], 0.012,
                8).name = f"{text(name)}.hangerLeg"
        K.box(g, m.castIron, hx, shaftY * 0.52, 0, 0.032, 0.018, 0.12).name = f"{text(name)}.hangerBrace"
        journal = K.cyl(g, m.bronzeDark, hx, shaftY, 0, shaftR * 1.7, 0.056, 18)
        journal.rotation.z = pi / 2
        journal.name = f"{text(name)}.journal.{i}"
        K.cylOn(g, m.gold, hx, shaftY + shaftR * 1.7, 0, 0.007, 0.018, 10).name = f"{text(name)}.dripOiler"

    # Rotating horizontal steel line shaft
    shaftPivot = dynPivot(K, g, f"{text(name)}.lineShaft", 0, shaftY, 0)
    shaftCyl = K.cyl(shaftPivot, m.stainless, 0, 0, 0, shaftR, length, 20)
    shaftCyl.rotation.z = pi / 2
    shaftCyl.name = f"{text(name)}.shaftTube"
    K.box(shaftPivot, m.bronzeDark, 0, shaftR + 0.001, 0, length - 0.04, 0.004,
        0.005).name = f"{text(name)}.shaftKeyway"
    # Central flanged shaft coupler
    coupler = K.cyl(shaftPivot, m.bronzeDark, length * 0.14, 0, 0, shaftR * 1.85, 0.048, 18)
    coupler.rotation.z = pi / 2
    coupler.name = f"{text(name)}.shaftCoupler"

    beltStations = []
    beltW = 0.046
    beltT = 0.007

    for i in range(len(pulleys)):
        p = pulleys[i]
        # Upper flanged brass drive pulley keyed onto rotating line shaft
        upper = K.anchor(shaftPivot, f"{text(name)}.upperPulley.{i}", p.x, 0, 0)
        def buildFlangedPulley(holder, r, tag):
            rimOut = []
            rimIn = []
            segs = 28
            rIn = max(shaftR * 1.35, r - 0.014)
            for k in range(segs):
                a = k * tau / segs
                rimOut.append([cos(a) * r, sin(a) * r])
                rimIn.append([cos(a) * rIn, sin(a) * rIn])
            rimGeo = buildAnnularPrismGeo(K, rimOut, rimIn, beltW * 0.56, 0.25)
            rimGeo.rotateY(pi / 2)
            K.ensureOutward(rimGeo)
            K.solid(K.mesh(holder, rimGeo, m.brass)).name = f"{text(tag)}.rim"

            for sx in [-1, 1]:
                fl = K.ring(holder, m.gold, sx * (beltW * 0.56 + 0.003), 0, 0, r + 0.005, 0.0045, 28, 8)
                fl.rotation.set(0, pi / 2, 0)
                fl.name = f"{text(tag)}.flange"
            hub = K.cyl(holder, m.bronzeDark, 0, 0, 0, shaftR * 1.55, beltW * 1.35, 16)
            hub.rotation.z = pi / 2
            hub.name = f"{text(tag)}.hub"
            for k in range(6):
                a = k * tau / 6
                midR = shaftR * 1.45 + (rIn - shaftR * 1.45) * 0.5
                spLen = max(0.012, rIn - shaftR * 1.45 + 0.008)
                sp = K.box(holder, m.brass, 0, sin(a) * midR, cos(a) * midR, 0.012, 0.012, spLen)
                sp.rotation.x = -a
                sp.name = f"{text(tag)}.spoke.{k}"
        buildFlangedPulley(upper, p.rTop, f"{text(name)}.topPulley.{i}")

        # Lower workbench driven pulley & bronze tension yoke bracket
        lowerY = shaftY - p.drop
        K.box(g, m.castIron, p.x, lowerY - p.rBot - 0.036, 0, beltW + 0.08, 0.018,
            0.14).name = f"{text(name)}.benchBase.{i}"
        for sx in [-1, 1]:
            K.box(g, m.bronzeDark, p.x + sx * (beltW * 0.5 + 0.024), lowerY - (p.rBot + 0.027) * 0.5, 0, 0.018,
                p.rBot + 0.044, 0.042).name = f"{text(name)}.benchYoke.{i}"
        lowerPivot = dynPivot(K, g, f"{text(name)}.lowerPulley.{i}", p.x, lowerY, 0)
        buildFlangedPulley(lowerPivot, p.rBot, f"{text(name)}.botPulley.{i}")
        botAxle = K.cyl(lowerPivot, m.steel, 0, 0, 0, shaftR * 0.72, beltW + 0.088, 14)
        botAxle.rotation.z = pi / 2
        botAxle.name = f"{text(name)}.botAxle.{i}"
        markMovingSubtree(lowerPivot)

        # Closed watertight vertical loop leather drive belt
        loop = buildBeltLoopProfile(p.rTop + beltT * 0.6, p.rBot + beltT * 0.6, p.drop, 20)
        beltGeo = buildBeltLoopSolidGeo(K, loop.pts, beltT, beltW)
        beltMesh = K.solid(K.mesh(g, beltGeo, m.leather, p.x, shaftY, 0))
        beltMesh.name = f"{text(name)}.beltLoop.{i}"

        # Animated brass lacing clasps gliding along exact belt centerline
        claspCount = max(6, iround(loop.totalLength / 0.42))
        clasps = []
        for k in range(claspCount):
            cp = dynPivot(K, g, f"{text(name)}.beltClasp.{i}.{k}", p.x, shaftY, 0)
            K.box(cp, m.brass, 0, 0, 0, beltW + 0.004, 0.014, beltT + 0.004).name = f"{text(name)}.claspPlate"
            markMovingSubtree(cp)
            clasps.append(cp)

        beltStations.append(Obj(x=p.x, rTop=p.rTop, rBot=p.rBot, ratio=div(p.rTop, p.rBot), loop=loop,
            lowerPivot=lowerPivot, clasps=clasps))
    markMovingSubtree(shaftPivot)

    def setPhase(theta, *_):
        a = theta if is_finite(theta) else 0
        shaftPivot.rotation.x = a
        for i in range(len(beltStations)):
            st = beltStations[i]
            st.lowerPivot.rotation.x = a * st.ratio
            # Right-hand rotation +X moves +Z downward (-Y), which is negative loop-index direction
            beltDist = -a * st.rTop
            n = js_length(st.clasps)
            for k in irange(n):
                sPos = sampleLoopAtDistance(st.loop, beltDist + div(k, n) * st.loop.totalLength)
                cp = st.clasps[k]
                cp.position.set(st.x, shaftY + sPos.y, sPos.z)
                cp.rotation.x = math.atan2(sPos.dz, sPos.dy)

    def setTime(t, speedOverride=undefined, *_):
        if speedOverride is undefined:
            speedOverride = defaultSpeed
        safeT = t if is_finite(t) else 0
        spd = speedOverride if is_finite(speedOverride) else defaultSpeed
        setPhase(spd * safeT)

    setTime(0)
    tagProp(g, Obj(id=name, key=bool(default(opts.key, True)), instrument=True, mounted=True, dynamic=True))
    return expose(g, Obj(setTime=setTime, setPhase=setPhase), Obj(lineShaft=shaftPivot,
        lowerPulleys=[s.lowerPivot for s in beltStations]), Obj(length=length, mountY=mountY, shaftLocalY=shaftY,
        dropHeight=dropHeight, pulleyCount=len(beltStations), defaultSpeed=defaultSpeed))

# ── 5. Hooded Pneumatic / Gravity Feed Chute ────────────────────────────────
def evalCubicBezier2D(p0, p1, p2, p3, u):
    m = 1 - u
    m2 = m * m
    u2 = u * u
    x = m2 * m * p0[0] + 3 * m2 * u * p1[0] + 3 * m * u2 * p2[0] + u2 * u * p3[0]
    y = m2 * m * p0[1] + 3 * m2 * u * p1[1] + 3 * m * u2 * p2[1] + u2 * u * p3[1]
    tx = 3 * m2 * (p1[0] - p0[0]) + 6 * m * u * (p2[0] - p1[0]) + 3 * u2 * (p3[0] - p2[0])
    ty = 3 * m2 * (p1[1] - p0[1]) + 6 * m * u * (p2[1] - p1[1]) + 3 * u2 * (p3[1] - p2[1])
    len_ = got if truthy(got := math.hypot(tx, ty)) else 1
    return Obj(x=x, y=y, tx=tx / len_, ty=ty / len_)

def buildChuteItem(K, parent, kind, name):
    m = K.m
    if kind == "token":
        K.cylOn(parent, m.brass, 0, 0, 0, 0.030, 0.010, 20).name = f"{text(name)}.disc"
        K.cylOn(parent, m.ironGall, 0, 0.010, 0, 0.017, 0.0025, 16).name = f"{text(name)}.inlay"
        return Obj(radius=0.032, height=0.013, rolling=False)
    if kind == "card":
        K.boxOn(parent, m.slate, 0, 0, 0, 0.070, 0.004, 0.052).name = f"{text(name)}.backing"
        K.boxOn(parent, m.ruledPaper, 0, 0.004, 0, 0.064, 0.003, 0.046).name = f"{text(name)}.card"
        return Obj(radius=0.037, height=0.008, rolling=False)
    # Default: 'sphere' (centered at local origin so rolling rotation spins cleanly about sphere center)
    K.egg(parent, m.gold, 0, 0, 0, 0.026, 0.026, 0.026, 16).name = f"{text(name)}.sphere"
    band = K.ring(parent, m.ironGall, 0, 0, 0, 0.0255, 0.0026, 20)
    band.rotation.set(0, 0, 0)
    band.name = f"{text(name)}.band"
    return Obj(radius=0.026, height=0.052, rolling=True)

def createHoodedFeedChute(K=undefined, parent=undefined, opts=undefined, *_):
    """Curved/angled brass & dark-steel delivery chute connecting an upper baffled dark void
    intake hood to a lower baffled void receiver box with an open 4-bar brass bezel.
    Gravity-eased items appear and recycle strictly when 100% enclosed inside the dark voids.
    """
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "HoodedFeedChute", opts)
    name, g, m = src.name, src.g, src.m
    height = clamp(number(default(opts.height, 1.35)), 0.72, 2.4)
    reach = clamp(number(default(opts.reach, 1.15)), 0.56, 2.4)
    itemKind = opts.itemKind if opts.itemKind in ("sphere", "token", "card",) else "sphere"
    defaultPeriod = max(1.2, number(default(opts.period, 6.0)))
    itemCount = clamp(iround(default(opts.itemCount, 4)), 1, 10)

    itemSpec = Obj(sphere=Obj(radius=0.026, height=0.052, normalOffset=0.026, rolling=True), token=Obj(radius=0.032,
        height=0.013, normalOffset=0.001, rolling=False), card=Obj(radius=0.037, height=0.008, normalOffset=0.001,
        rolling=False))[itemKind]

    xLeft = -reach * 0.5
    xRight = reach * 0.5
    chuteW = 0.115
    hoodDepth = 0.28
    hoodW = 0.22
    hoodH = 0.21
    wallT = 0.020

    # Upper baffled dark void intake hood (grounded via vertical cast-iron column to y = 0)
    upperMouthX = xLeft + hoodDepth * 0.5
    upperBackX = xLeft - hoodDepth * 0.5
    upperFloorY = height - 0.045
    addHorizontalVoidHood(K, g, Obj(name=f"{text(name)}.upperHood", xBack=upperBackX, xMouth=upperMouthX,
        yFloor=upperFloorY, yBelt=height, hoodHeight=hoodH, innerWidth=hoodW, wallT=wallT, dirX=1,
        baffleClearH=itemSpec.height + 0.026))

    # Lower baffled void receiver box grounded on y = 0 with open 4-bar top brass bezel
    recvW = 0.24
    recvD = 0.24
    recvH = 0.34
    recvHalfX = recvW * 0.5
    recvHalfZ = recvD * 0.5
    recvWall = 0.020
    K.roundedBox(g, m.castIron, xRight, 0.016, 0, recvW + 0.05, 0.032, recvD + 0.05, Obj(radius=0.005,
        segments=2)).name = f"{text(name)}.recvPlinth"
    # 4 solid outer walls of receiver box (non-overlapping corners)
    for sx in [-1, 1]:
        K.boxOn(g, m.castIron, xRight + sx * (recvHalfX - recvWall * 0.5), 0.032, 0, recvWall, recvH - 0.032,
            recvD).name = f"{text(name)}.recvWallX"
    for sz in [-1, 1]:
        K.boxOn(g, m.castIron, xRight, 0.032, sz * (recvHalfZ - recvWall * 0.5), recvW - 2 * recvWall, recvH - 0.032,
            recvWall).name = f"{text(name)}.recvWallZ"
    # Deep dark interior void floor & lining walls + inner recessed shadow baffle
    K.boxOn(g, m.night, xRight, 0.032, 0, recvW - 2 * recvWall - 0.008, 0.010, recvD - 2 * recvWall
        - 0.008).name = f"{text(name)}.recvVoidFloor"
    for sx in [-1, 1]:
        K.boxOn(g, m.night, xRight + sx * (recvHalfX - recvWall - 0.006), 0.042, 0, 0.006, recvH - 0.052,
            recvD - 2 * recvWall - 0.012).name = f"{text(name)}.recvVoidLinX"
    for sz in [-1, 1]:
        K.boxOn(g, m.night, xRight, 0.042, sz * (recvHalfZ - recvWall - 0.006), recvW - 2 * recvWall - 0.024,
            recvH - 0.052, 0.006).name = f"{text(name)}.recvVoidLinZ"
    # Recessed interior shadow baffle shelf on the far +X inner wall (clear of descending item path)
    K.boxOn(g, m.ink2, xRight + recvHalfX - recvWall - 0.030, recvH - 0.075, 0, 0.032, 0.010,
        recvD - 2 * recvWall - 0.028).name = f"{text(name)}.recvBaffle"

    # Open 4-bar brass bezel framing the open top portal of the lower receiver box
    bz = 0.016
    bzH = 0.018
    for sz in [-1, 1]:
        K.boxOn(g, m.brass, xRight, recvH, sz * (recvHalfZ - bz * 0.5), recvW, bzH,
            bz).name = f"{text(name)}.recvBezelZ"
    for sx in [-1, 1]:
        K.boxOn(g, m.brass, xRight + sx * (recvHalfX - bz * 0.5), recvH, 0, bz, bzH,
            recvD - 2 * bz).name = f"{text(name)}.recvBezelX"

    # Smooth C1 chute centerline:
    # Segment A [0 .. sUpperMouth]: inside upper void chamber -> upper mouth bezel
    # Segment B [sUpperMouth .. sLowerMouth]: graceful curved Bezier chute down to lower bezel
    # Segment C [sLowerMouth .. 1]: vertical drop deep inside lower receiver void box
    pUpperDeep = [upperBackX + wallT + itemSpec.radius + 0.016, height + 0.006]
    pUpperMouth = [upperMouthX, height]
    pLowerMouth = [xRight - 0.012, recvH + bzH]
    pLowerDeep = [xRight - 0.012, 0.055 + itemSpec.radius]

    ctrl1 = [lerp(pUpperMouth[0], pLowerMouth[0], 0.42), height - 0.05]
    ctrl2 = [pLowerMouth[0] - 0.025, lerp(height, recvH, 0.55)]

    # Sample open curve for arc-length parameterization & trough mesh generation
    curveSteps = 44
    curveSamples = []
    curveArc = 0
    for i in range(curveSteps + 1):
        u = div(i, curveSteps)
        pt = evalCubicBezier2D(pUpperMouth, ctrl1, ctrl2, pLowerMouth, u)
        if i > 0:
            prev = at(curveSamples, i - 1)
            curveArc += math.hypot(pt.x - prev.x, pt.y - prev.y)
        curveSamples.append(merge(pt, arc=curveArc))
    lenA = math.hypot(pUpperMouth[0] - pUpperDeep[0], pUpperMouth[1] - pUpperDeep[1])
    lenB = curveArc
    lenC = math.hypot(pLowerDeep[0] - pLowerMouth[0], pLowerDeep[1] - pLowerMouth[1])
    totalPathLen = lenA + lenB + lenC
    sUpperMouth = div(lenA, totalPathLen)
    sLowerMouth = div(lenA + lenB, totalPathLen)

    # Build watertight swept dark-steel trough bed & twin brass side guide rails along curve B
    def fn(c):
        # Upward normal in XY plane for rightward-descending tangent (tx >= 0, ty <= 0): (-ty, tx)
        nx = -c.ty
        ny = c.tx
        return Obj(p=[c.x - nx * 0.007, c.y - ny * 0.007], n=[nx, ny])
    troughFrames = [fn(v) for v in curveSamples]
    troughGeo = buildSweptRibbonGeo(K, troughFrames, chuteW, 0.012, 0.30)
    troughMesh = K.solid(K.mesh(g, troughGeo, m.slate))
    troughMesh.name = f"{text(name)}.troughBed"

    # Twin curved brass guide rails along both edges of the trough
    railPtsL = []
    railPtsR = []
    for i in range(0, len(curveSamples), 2):
        c = curveSamples[i]
        nx = -c.ty
        ny = c.tx
        rx = c.x + nx * 0.022
        ry = c.y + ny * 0.022
        railPtsL.append([rx, ry, -chuteW * 0.5 - 0.006])
        railPtsR.append([rx, ry, chuteW * 0.5 + 0.006])
    K.pipe(g, m.brass, railPtsL, 0.007, 8, False, 44).name = f"{text(name)}.guideRailL"
    K.pipe(g, m.brass, railPtsR, 0.007, 8, False, 44).name = f"{text(name)}.guideRailR"

    # Brass cheek ribs & grounded mid-span support stanchion resting at y = 0
    midIdx = math.floor(len(curveSamples) * 0.5)
    midPt = curveSamples[midIdx]
    K.roundedBox(g, m.castIron, midPt.x, 0.015, 0, 0.12, 0.030, chuteW + 0.06, Obj(radius=0.004,
        segments=2)).name = f"{text(name)}.midBase"
    K.cylOn(g, m.bronzeDark, midPt.x, 0.030, 0, 0.018, max(0.08, midPt.y - 0.044), 14).name = f"{text(name)}.midPillar"
    K.box(g, m.brass, midPt.x, midPt.y - 0.014, 0, 0.046, 0.016, chuteW + 0.028).name = f"{text(name)}.midSaddle"

    for frac in [0.22, 0.5, 0.78]:
        c = at(curveSamples, math.floor(frac * (len(curveSamples) - 1)))
        nx = -c.ty
        ny = c.tx
        for sz in [-1, 1]:
            K.rod(g, m.brass, [c.x - nx * 0.008, c.y - ny * 0.008, sz * (chuteW * 0.5 + 0.006)], [c.x + nx * 0.022,
                c.y + ny * 0.022, sz * (chuteW * 0.5 + 0.006)], 0.004, 6).name = f"{text(name)}.railStanchion"

    def evalChutePath(s):
        dist = clamp(s, 0, 1) * totalPathLen
        if dist <= lenA:
            f_2 = dist / lenA if lenA > 1e-6 else 0
            dx_2 = pUpperMouth[0] - pUpperDeep[0]
            dy_2 = pUpperMouth[1] - pUpperDeep[1]
            l_2 = got if truthy(got := math.hypot(dx_2, dy_2)) else 1
            return Obj(x=lerp(pUpperDeep[0], pUpperMouth[0], f_2), y=lerp(pUpperDeep[1], pUpperMouth[1], f_2),
                tx=dx_2 / l_2, ty=dy_2 / l_2, arc=dist)
        if dist <= lenA + lenB:
            target = dist - lenA
            lo = 0
            hi = len(curveSamples) - 1
            while lo < hi:
                mid = i32(lo + hi + 1) >> 1
                if curveSamples[mid].arc <= target:
                    lo = mid
                else:
                    hi = mid - 1
            a = curveSamples[lo]
            b = at(curveSamples, min(len(curveSamples) - 1, lo + 1))
            seg = max(1e-8, b.arc - a.arc)
            f_2 = clamp((target - a.arc) / seg, 0, 1)
            tx = lerp(a.tx, b.tx, f_2)
            ty = lerp(a.ty, b.ty, f_2)
            tl = got_2 if truthy(got_2 := math.hypot(tx, ty)) else 1
            return Obj(x=lerp(a.x, b.x, f_2), y=lerp(a.y, b.y, f_2), tx=tx / tl, ty=ty / tl, arc=dist)
        f = (dist - lenA - lenB) / lenC if lenC > 1e-6 else 1
        dx = pLowerDeep[0] - pLowerMouth[0]
        dy = pLowerDeep[1] - pLowerMouth[1]
        l = got_3 if truthy(got_3 := math.hypot(dx, dy)) else 1
        return Obj(x=lerp(pLowerMouth[0], pLowerDeep[0], f), y=lerp(pLowerMouth[1], pLowerDeep[1], f), tx=dx / l,
            ty=dy / l, arc=dist)

    # Strict zero-pop void conceal thresholds: generous multi-frame enclosure inside BOTH opaque hoods
    concealUpperPad = itemSpec.radius + 0.048
    concealLowerPad = itemSpec.radius + 0.080
    sUpperConceal = clamp(div(lenA - concealUpperPad, totalPathLen), 0.015, sUpperMouth - 0.012)
    sLowerConceal = clamp(div(lenA + lenB + concealLowerPad, totalPathLen), sLowerMouth + 0.015, 0.96)

    # Gravity-eased monotonic transit profile (gentle acceleration down the chute)
    def gravityEase(u):
        c = clamp(u, 0, 1)
        return 0.42 * c + 0.58 * c * c

    items = []
    for i in irange(itemCount):
        ip = dynPivot(K, g, f"{text(name)}.item.{i}", 0, 0, 0)
        buildChuteItem(K, ip, itemKind, f"{text(name)}.carrier.{i}")
        markMovingSubtree(ip)
        items.append(ip)

    voidZones = freeze_data(Obj(upperMouthX=upperMouthX, upperChamber=freeze_data(Obj(minX=upperBackX, maxX=upperMouthX,
        minY=upperFloorY, maxY=height + hoodH)), lowerMouthY=recvH + bzH, lowerChamber=freeze_data(Obj(minX=xRight
        - recvHalfX, maxX=xRight + recvHalfX, minY=0, maxY=recvH + bzH)), sUpperMouth=sUpperMouth,
        sLowerMouth=sLowerMouth, sUpperConceal=sUpperConceal, sLowerConceal=sLowerConceal, itemRadius=itemSpec.radius))

    def evalItemState(i, progress):
        u = safeMod01(progress + div(i, itemCount))
        s = gravityEase(u)
        pt = evalChutePath(s)
        # Offset rolling sphere along surface upward normal on trough; center smoothly inside vertical drop
        nx = -pt.ty
        ny = pt.tx
        dropBlend = clamp((s - sLowerMouth) / 0.03, 0, 1) if s > sLowerMouth else 0
        lift = itemSpec.normalOffset * (1 - dropBlend)
        ix = pt.x + nx * lift
        iy = pt.y + ny * lift
        inUpperVoid = ix + itemSpec.radius <= upperMouthX - 0.004
        inLowerVoid = iy + itemSpec.radius <= recvH + bzH - 0.004
        visible = s > sUpperConceal and s < sLowerConceal
        angle = div(-pt.arc, itemSpec.radius) if itemSpec.rolling else math.atan2(pt.ty, pt.tx)
        return Obj(index=i, u=u, s=s, x=ix, y=iy, z=0, angle=angle, visible=visible, inUpperVoid=inUpperVoid,
            inLowerVoid=inLowerVoid, inVoid=inUpperVoid or inLowerVoid, fullyEnclosedInVoid=s <= sUpperConceal
            or s >= sLowerConceal)

    def setProgress(u, *_):
        prog = u if is_finite(u) else 0
        for i in range(len(items)):
            st = evalItemState(i, prog)
            items[i].position.set(st.x, st.y, st.z)
            items[i].rotation.z = st.angle
            items[i].visible = st.visible

    def setTime(t, periodOverride=undefined, *_):
        if periodOverride is undefined:
            periodOverride = defaultPeriod
        safeT = t if is_finite(t) else 0
        per = max(0.5, abs(periodOverride) if is_finite(periodOverride) else defaultPeriod)
        setProgress(safeT / per)

    def getItemStates(t=undefined, periodOverride=undefined, *_):
        if periodOverride is undefined:
            periodOverride = defaultPeriod
        safeT = t if is_finite(t) else 0
        per = max(0.5, abs(periodOverride) if is_finite(periodOverride) else defaultPeriod)
        prog = safeT / per
        out = []
        for i in irange(itemCount):
            out.append(evalItemState(i, prog))
        return out

    def getVoidZones(*_):
        return voidZones

    setTime(0)
    tagProp(g, Obj(id=name, key=bool(default(opts.key, True)), instrument=True, dynamic=True))
    return expose(g, Obj(setTime=setTime, setProgress=setProgress, getVoidZones=getVoidZones,
        getItemStates=getItemStates), Obj(upperMouth=K.anchor(g, f"{text(name)}.upperMouthAnchor", upperMouthX, height,
        0), lowerMouth=K.anchor(g, f"{text(name)}.lowerMouthAnchor", xRight, recvH + bzH, 0)), Obj(height=height,
        reach=reach, itemKind=itemKind, itemCount=itemCount, defaultPeriod=defaultPeriod, totalPathLen=totalPathLen,
        voidZones=voidZones))

# ── 6. Planetary Differential Assembly ──────────────────────────────────────
def createDifferentialAssembly(K=undefined, parent=undefined, opts=undefined, *_):
    """Grounded specimen-scale brass planetary differential / balancing cage featuring a central
    sun gear, 3 meshed planet gears mounted on a rotating brass carrier ring, an outer toothed
    internal ring gear, and arched brass stanchions (`setPhase(thetaA, thetaB)` & `setTime(t)`).
    """
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "DifferentialAssembly", opts)
    name, g, m = src.name, src.g, src.m
    s = clamp(number(default(opts.scale, 1.0)), 0.4, 2.5)
    planetCount = 3
    # Enforce exact 3-planet epicyclic assembly condition: (z_s + z_r) % 3 === 0, z_r = z_s + 2*z_p
    zSun = max(12, iround(default(opts.sunTeeth, 18)))
    zPlanet = max(9, iround(default(opts.planetTeeth, 12)))
    while rem(zSun + zSun + 2 * zPlanet, planetCount) != 0:
        zSun += 1
    zRing = zSun + 2 * zPlanet
    mod = clamp(number(default(opts.module, 0.0055)), 0.003, 0.015) * s

    defaultSpeedA = opts.speedA if is_finite(opts.speedA) else 0.36
    defaultSpeedB = opts.speedB if is_finite(opts.speedB) else -0.18

    rSun = zSun * mod * 0.5
    rPlanet = zPlanet * mod * 0.5
    rCarrier = rSun + rPlanet
    rRing = zRing * mod * 0.5
    rimWall = 0.018 * s
    rOuter = rRing + mod * 1.15 + rimWall
    faceW = 0.022 * s
    baseH = 0.044 * s
    centerY = baseH + rOuter + 0.068 * s

    # Grounded walnut & bronze specimen pedestal resting on y = 0
    baseW = rOuter * 2.45
    baseD = max(0.24 * s, rOuter * 1.45)
    K.roundedSlab(g, m.walnut, 0, 0, 0, baseW, baseH * 0.72, baseD, 0.016 * s).name = f"{text(name)}.baseSlab"
    K.roundedSlab(g, m.bronzeDark, 0, baseH * 0.72, 0, baseW * 0.90, baseH * 0.28, baseD * 0.86,
        0.012 * s).name = f"{text(name)}.baseDeck"

    # Twin arched brass stanchions cradling front & rear coaxial bearing hubs (leaving ring silhouette clear)
    zStanchion = faceW * 2.45
    footSpanX = rOuter * 0.88
    for sz in [-1, 1]:
        zs = sz * zStanchion
        for sx in [-1, 1]:
            K.roundedBox(g, m.brass, sx * footSpanX, baseH + 0.010 * s, zs, 0.036 * s, 0.020 * s, 0.036 * s,
                Obj(radius=0.003 * s, segments=2)).name = f"{text(name)}.stanchionFoot"
            K.pipe(g, m.brass, [[sx * footSpanX, baseH + 0.014 * s, zs], [sx * footSpanX * 0.86,
                centerY - rOuter * 0.45, zs], [sx * footSpanX * 0.36, centerY - 0.022 * s, zs], [0, centerY, zs]],
                0.0085 * s, 10, False, 24).name = f"{text(name)}.stanchionArch"
        boss = K.cyl(g, m.bronzeDark, 0, centerY, zs, 0.022 * s, 0.024 * s, 18)
        boss.rotation.x = pi / 2
        boss.name = f"{text(name)}.bearingHub"

    # Coaxial sun gear & input shaft (thetaA)
    sunPivot = dynPivot(K, g, f"{text(name)}.sun", 0, centerY, 0)
    addSpurGear(K, sunPivot, m.gold, Obj(teeth=zSun, module=mod, faceWidth=faceW, spokes=0, hubRadius=rSun * 0.42,
        hubWidth=faceW * 1.4, hubMaterial=m.steel, name=f"{text(name)}.sunGear"))
    sunShaft = K.cyl(sunPivot, m.steel, 0, 0, 0, 0.009 * s, zStanchion * 2 + 0.044 * s, 14)
    sunShaft.rotation.x = pi / 2
    sunShaft.name = f"{text(name)}.sunShaft"
    # Front brass indicator dial hand keyed to sun shaft
    K.box(sunPivot, m.ironGall, rSun * 0.38, 0, zStanchion + 0.018 * s, rSun * 0.78, 0.007 * s,
        0.005 * s).name = f"{text(name)}.sunPointer"
    markMovingSubtree(sunPivot)

    # Rotating brass carrier spider & 3 meshed planet gears (thetaCarrier)
    carrierPivot = dynPivot(K, g, f"{text(name)}.carrier", 0, centerY, 0)
    spiderZ = -faceW * 0.92
    spiderRing = K.ring(carrierPivot, m.brass, 0, 0, spiderZ, rCarrier, 0.0075 * s, 36, 10)
    spiderRing.rotation.set(0, 0, 0)
    spiderRing.name = f"{text(name)}.carrierRing"
    spiderHub = K.cyl(carrierPivot, m.brass, 0, 0, spiderZ, 0.018 * s, 0.018 * s, 18)
    spiderHub.rotation.x = pi / 2
    spiderHub.name = f"{text(name)}.carrierHub"

    planets = []
    for j in range(planetCount):
        psi = j * tau / planetCount
        px = cos(psi) * rCarrier
        py = sin(psi) * rCarrier
        K.rod(carrierPivot, m.brass, [0, 0, spiderZ], [px, py, spiderZ], 0.0065 * s,
            8).name = f"{text(name)}.carrierArm.{j}"
        pin = K.cyl(carrierPivot, m.steel, px, py, spiderZ * 0.45, 0.0065 * s, faceW * 1.85, 12)
        pin.rotation.x = pi / 2
        pin.name = f"{text(name)}.planetPin.{j}"

        pPivot = dynPivot(K, carrierPivot, f"{text(name)}.planet.{j}", px, py, 0)
        addSpurGear(K, pPivot, m.ironGall, Obj(teeth=zPlanet, module=mod, faceWidth=faceW * 0.92, spokes=0,
            hubRadius=rPlanet * 0.36, hubWidth=faceW * 1.12, hubMaterial=m.brass, name=f"{text(name)}.planetGear.{j}"))
        # Index dot on planet face so orbital + spin motion is visibly crisp
        K.cyl(pPivot, m.gold, rPlanet * 0.56, 0, faceW * 0.50, 0.004 * s, 0.004 * s, 10).rotation.x = pi / 2
        markMovingSubtree(pPivot)
        planets.append(Obj(pivot=pPivot, psi=psi))
    # Carrier balance index pointer rising from carrier ring
    K.box(carrierPivot, m.gold, 0, rCarrier + 0.016 * s, spiderZ, 0.008 * s, 0.032 * s,
        0.006 * s).name = f"{text(name)}.carrierPointer"
    markMovingSubtree(carrierPivot)

    # Outer internal toothed ring gear + dark bronze outer balance band (thetaB)
    ringPivot = dynPivot(K, g, f"{text(name)}.outerRing", 0, centerY, 0)
    addInternalRingGear(K, ringPivot, m.brass, Obj(teeth=zRing, module=mod, faceWidth=faceW, rimWall=rimWall,
        name=f"{text(name)}.internalRing"))
    # Sculptural outer bezel rings & 12 cardinal vernier bosses around exterior of ring gear
    for sz in [-1, 1]:
        bezel = K.ring(ringPivot, m.bronzeDark, 0, 0, sz * (faceW * 0.52), rOuter - 0.004 * s, 0.0055 * s, 44, 8)
        bezel.rotation.set(0, 0, 0)
        bezel.name = f"{text(name)}.ringBezel"
    for i in range(12):
        a = i * tau / 12
        lug = K.box(ringPivot, m.gold if i % 3 == 0 else m.bronzeDark, cos(a) * (rOuter + 0.004 * s),
            sin(a) * (rOuter + 0.004 * s), 0, 0.010 * s, 0.010 * s, faceW * 0.86)
        lug.rotation.z = a
        lug.name = f"{text(name)}.vernierLug.{i}"
    markMovingSubtree(ringPivot)

    # Exact ring tooth-phase alignment: even zPlanet has valley opposite valley -> ring tooth crest at 0;
    # odd zPlanet has crest opposite valley -> ring valley at 0 (offset pi / zRing)
    ringPhaseOffset = 0 if rem(zPlanet, 2) == 0 else div(pi, zRing)

    def computeKinematics(thetaA, thetaB, *_):
        a = thetaA if is_finite(thetaA) else 0
        b = thetaB if is_finite(thetaB) else 0
        # Exact Willis epicyclic differential coupling:
        thetaCarrier = div(zSun * a + zRing * b, zSun + zRing)
        sunRel = a - thetaCarrier
        planetAngles = [meshedSpurAngle(sunRel, zSun, zPlanet, it.psi) for it in planets]
        return Obj(thetaSun=a, thetaRing=b, thetaCarrier=thetaCarrier, planetAngles=planetAngles,
            ratios=Obj(sunWeight=div(zSun, zSun + zRing), ringWeight=div(zRing, zSun + zRing)))

    def setPhase(thetaA, thetaB=undefined, *_):
        if thetaB is undefined:
            thetaB = 0
        st = computeKinematics(thetaA, thetaB)
        sunPivot.rotation.z = st.thetaSun
        carrierPivot.rotation.z = st.thetaCarrier
        ringPivot.rotation.z = st.thetaRing + ringPhaseOffset
        for j in range(len(planets)):
            planets[j].pivot.rotation.z = st.planetAngles[j]

    def setTime(t, speedAOverride=undefined, speedBOverride=undefined, *_):
        if speedAOverride is undefined:
            speedAOverride = defaultSpeedA
        if speedBOverride is undefined:
            speedBOverride = defaultSpeedB
        safeT = t if is_finite(t) else 0
        sA = speedAOverride if is_finite(speedAOverride) else defaultSpeedA
        sB = speedBOverride if is_finite(speedBOverride) else defaultSpeedB
        setPhase(sA * safeT, sB * safeT)

    setTime(0)
    tagProp(g, Obj(id=name, key=bool(default(opts.key, True)), instrument=True, dynamic=True))
    return expose(g, Obj(setPhase=setPhase, setTime=setTime, getKinematicState=computeKinematics), Obj(sun=sunPivot,
        carrier=carrierPivot, ring=ringPivot, planets=[p.pivot for p in planets]), Obj(scale=s, centerY=centerY,
        sunTeeth=zSun, planetTeeth=zPlanet, ringTeeth=zRing, module=mod, rSun=rSun, rPlanet=rPlanet, rCarrier=rCarrier,
        rRing=rRing, rOuter=rOuter, defaultSpeedA=defaultSpeedA, defaultSpeedB=defaultSpeedB))

# ── 7. Cam-Rocker Drive ─────────────────────────────────────────────────────
def solveEllipticalCamRollerY(theta, a, b, rollerR):
    """Exact vertical roller center height on a rotated elliptical cam (semi-axes a, b)
    for a roller of radius `rollerR` constrained to move vertically along x = 0 above cam center.
    Stateless 8-step bisection/secant solve — exact to < 1e-12 m, 100% seek-safe.
    """
    ct = cos(theta)
    st = sin(theta)
    def evalX(phi):
        cp = cos(phi)
        sp = sin(phi)
        px = a * cp * ct - b * sp * st
        nx = b * cp * ct - a * sp * st
        ny = b * cp * st + a * sp * ct
        nl = got if truthy(got := math.hypot(nx, ny)) else 1
        return px + rollerR * nx / nl
    def evalY(phi):
        cp = cos(phi)
        sp = sin(phi)
        py = a * cp * st + b * sp * ct
        nx = b * cp * ct - a * sp * st
        ny = b * cp * st + a * sp * ct
        nl = got if truthy(got := math.hypot(nx, ny)) else 1
        return py + rollerR * ny / nl

    # Top tangent angle of rotated ellipse maximizes y(phi) = a*sin(theta)*cos(phi) + b*cos(theta)*sin(phi)
    phi0 = math.atan2(b * ct, a * st)
    lo = phi0 - 0.55
    hi = phi0 + 0.55
    fLo = evalX(lo)
    # Ensure bracket crosses zero
    for step in range(26):
        mid = 0.5 * (lo + hi)
        fMid = evalX(mid)
        if fLo <= 0 and fMid <= 0 or fLo > 0 and fMid > 0:
            lo = mid
            fLo = fMid
        else:
            hi = mid
    return evalY(0.5 * (lo + hi))

def createCamRockerDrive(K=undefined, parent=undefined, opts=undefined, *_):
    """Grounded cast-bronze pedestal carrying an elliptical/eccentric brass cam, compressing
    helical spring-loaded roller follower, and weighted brass rocker beam + rigid linkage rod.
    """
    if opts is undefined:
        opts = Obj()
    src = begin(K, parent, "CamRockerDrive", opts)
    name, g, m = src.name, src.g, src.m
    s = clamp(number(default(opts.scale, 1.0)), 0.4, 2.5)
    camKind = opts.camKind if opts.camKind in ("elliptical", "eccentric",) else "elliptical"
    defaultSpeed = opts.speed if is_finite(opts.speed) else 0.45
    rBase = clamp(number(default(opts.camBaseRadius, 0.064)), 0.035, 0.14) * s
    camLift = clamp(number(default(opts.camLift, 0.026)), 0.010, rBase * 0.65) * s
    rollerR = 0.017 * s

    baseH = 0.048 * s
    baseW = 0.58 * s
    baseD = 0.26 * s
    camX = -0.14 * s
    camY = baseH + rBase + camLift + 0.046 * s
    pivotX = 0.08 * s
    leftArm = pivotX - camX  # 0.22 * s — left clevis aligns vertically over follower at rest
    rightArm = 0.20 * s
    stemLen = 0.168 * s
    guideY = camY + rBase + camLift + rollerR + 0.098 * s
    linkLen = 0.086 * s
    midRollerY = camY + rBase + camLift * 0.5 + rollerR
    pivotY = midRollerY + stemLen + linkLen

    # Grounded cast-bronze stepped pedestal (y = 0)
    K.roundedBox(g, m.bronzeDark, 0, baseH * 0.42, 0, baseW, baseH * 0.84, baseD, Obj(radius=0.008 * s,
        segments=2)).name = f"{text(name)}.pedestal"
    K.roundedBox(g, m.brass, 0, baseH * 0.92, 0, baseW - 0.03 * s, baseH * 0.16, baseD - 0.03 * s, Obj(radius=0.004 * s,
        segments=2)).name = f"{text(name)}.pedestalTrim"

    # Twin cam-shaft stanchions + rear counter-flywheel clearance
    for sz in [-1, 1]:
        K.boxOn(g, m.castIron, camX, baseH, sz * 0.048 * s, 0.048 * s, camY - baseH + 0.020 * s,
            0.024 * s).name = f"{text(name)}.camStanchion"
        bush = K.cyl(g, m.brass, camX, camY, sz * 0.048 * s, 0.016 * s, 0.030 * s, 14)
        bush.rotation.x = pi / 2
        bush.name = f"{text(name)}.camBushing"

    # Cantilevered bronze guide bracket holding the vertical follower sleeve & upper spring seat
    K.boxOn(g, m.bronzeDark, camX - 0.088 * s, baseH, 0, 0.032 * s, guideY - baseH + 0.012 * s,
        0.044 * s).name = f"{text(name)}.guideColumn"
    K.box(g, m.bronzeDark, camX - 0.044 * s, guideY, 0, 0.104 * s, 0.022 * s, 0.044 * s).name = f"{text(name)}.guideArm"
    K.cyl(g, m.brass, camX, guideY, 0, 0.019 * s, 0.032 * s, 18).name = f"{text(name)}.guideSleeve"

    # Rocker fulcrum column rising cleanly from pedestal to pivotY
    K.lathe(g, m.bronzeDark, [[0, baseH], [0.038 * s, baseH], [0.032 * s, baseH + 0.024 * s], [0.020 * s,
        pivotY - 0.036 * s], [0.026 * s, pivotY - 0.018 * s], [0.018 * s, pivotY], [0, pivotY]], pivotX, 0, 0,
        20).name = f"{text(name)}.fulcrumColumn"
    fulcrumPin = K.cyl(g, m.steel, pivotX, pivotY, 0, 0.008 * s, 0.056 * s, 14)
    fulcrumPin.rotation.x = pi / 2
    fulcrumPin.name = f"{text(name)}.fulcrumPin"

    # Rotating brass cam (closed watertight prism built from analytical profile)
    camPivot = dynPivot(K, g, f"{text(name)}.cam", camX, camY, 0)
    camSegs = 64
    camPts = []
    ecc = camLift * 0.5
    ellipseA = rBase + camLift
    ellipseB = rBase
    for i in range(camSegs):
        a = i * tau / camSegs
        if camKind == "eccentric":
            camPts.append([ecc + cos(a) * (rBase + ecc), sin(a) * (rBase + ecc)])
        else:
            camPts.append([cos(a) * ellipseA, sin(a) * ellipseB])
    camGeo = buildStarPrismGeo(K, camPts, 0.014 * s, 0.22)
    K.solid(K.mesh(camPivot, camGeo, m.brass)).name = f"{text(name)}.camBody"
    camHub = K.cyl(camPivot, m.gold, 0, 0, 0, 0.018 * s, 0.044 * s, 16)
    camHub.rotation.x = pi / 2
    camHub.name = f"{text(name)}.camHub"
    camShaft = K.cyl(camPivot, m.steel, 0, 0, -0.010 * s, 0.009 * s, 0.16 * s, 14)
    camShaft.rotation.x = pi / 2
    camShaft.name = f"{text(name)}.camShaft"
    # Rear index balance wheel on cam shaft
    flyRim = K.ring(camPivot, m.bronzeDark, 0, 0, -0.076 * s, rBase * 0.85, 0.008 * s, 28, 8)
    flyRim.rotation.set(0, 0, 0)
    flyRim.name = f"{text(name)}.camFlywheel"
    for k in range(4):
        a = k * tau / 4
        K.rod(camPivot, m.brass, [0, 0, -0.076 * s], [cos(a) * rBase * 0.82, sin(a) * rBase * 0.82, -0.076 * s],
            0.004 * s, 6).name = f"{text(name)}.camSpoke.{k}"
    markMovingSubtree(camPivot)

    # Spring-loaded roller follower assembly
    followerPivot = dynPivot(K, g, f"{text(name)}.follower", camX, midRollerY, 0)
    # Fork clevis holding the rolling brass follower wheel
    for sz in [-1, 1]:
        K.box(followerPivot, m.bronzeDark, 0, 0.016 * s, sz * 0.014 * s, 0.022 * s, 0.036 * s,
            0.006 * s).name = f"{text(name)}.forkEar"
    K.box(followerPivot, m.bronzeDark, 0, 0.034 * s, 0, 0.026 * s, 0.010 * s, 0.034
        * s).name = f"{text(name)}.forkCrown"
    K.cylOn(followerPivot, m.steel, 0, 0.039 * s, 0, 0.0075 * s, stemLen - 0.039 * s,
        14).name = f"{text(name)}.plungerRod"
    K.cyl(followerPivot, m.brass, 0, 0.046 * s, 0, 0.018 * s, 0.008 * s, 16).name = f"{text(name)}.springSeatLower"
    clevisEye = K.cyl(followerPivot, m.gold, 0, stemLen, 0, 0.011 * s, 0.024 * s, 14)
    clevisEye.rotation.x = pi / 2
    clevisEye.name = f"{text(name)}.followerClevis"

    rollerPivot = dynPivot(K, followerPivot, f"{text(name)}.roller", 0, 0, 0)
    rollerWheel = K.cyl(rollerPivot, m.gold, 0, 0, 0, rollerR, 0.020 * s, 22)
    rollerWheel.rotation.x = pi / 2
    rollerWheel.name = f"{text(name)}.rollerWheel"
    rollerAxle = K.cyl(rollerPivot, m.steel, 0, 0, 0, 0.005 * s, 0.036 * s, 10)
    rollerAxle.rotation.x = pi / 2
    rollerAxle.name = f"{text(name)}.rollerAxle"
    # Index bar on roller so rolling contact rotation is visibly legible
    K.box(rollerPivot, m.ironGall, 0, 0, 0.011 * s, rollerR * 1.4, 0.004 * s, 0.003
        * s).name = f"{text(name)}.rollerMark"
    markMovingSubtree(followerPivot)

    # Compressing helical coil spring between lower follower seat and fixed guide collar
    springTopY = guideY - 0.016 * s
    springPivot = dynPivot(K, g, f"{text(name)}.coilSpring", camX, springTopY, 0)
    helixPts = []
    coilTurns = 5.5
    coilSteps = 66
    coilR = 0.0155 * s
    for i in range(coilSteps + 1):
        f = div(i, coilSteps)
        a = f * coilTurns * tau
        # Unit-height helix from y = 0 downward to y = -1 so scaling Y compresses strictly downward
        helixPts.append([cos(a) * coilR, -f, sin(a) * coilR])
    K.pipe(springPivot, m.steel, helixPts, 0.0026 * s, 6, False, 72).name = f"{text(name)}.springCoil"
    markMovingSubtree(springPivot)

    # Weighted brass rocker beam pivoted at (pivotX, pivotY, 0)
    rockerPivot = dynPivot(K, g, f"{text(name)}.rockerBeam", pivotX, pivotY, 0)
    beamTotal = leftArm + rightArm
    K.roundedBox(rockerPivot, m.brass, (rightArm - leftArm) * 0.5, 0, 0, beamTotal + 0.028 * s, 0.020 * s, 0.018 * s,
        Obj(radius=0.003 * s, segments=2)).name = f"{text(name)}.beamBar"
    rHub = K.cyl(rockerPivot, m.gold, 0, 0, 0, 0.020 * s, 0.036 * s, 18)
    rHub.rotation.x = pi / 2
    rHub.name = f"{text(name)}.beamHub"
    # Vertical iron-gall balance pointer needle rising from fulcrum hub
    K.rod(rockerPivot, m.ironGall, [0, 0.016 * s, 0], [0, 0.088 * s, 0], 0.0032 * s, 8).name = f"{text(name)}.pointer"
    leftPin = K.cyl(rockerPivot, m.steel, -leftArm, 0, 0, 0.006 * s, 0.032 * s, 12)
    leftPin.rotation.x = pi / 2
    leftPin.name = f"{text(name)}.leftClevisPin"
    # Heavy turned brass counterweight seated cleanly at the right arm tip
    K.lathe(rockerPivot, m.gold, [[0, -0.044 * s], [0.030 * s, -0.040 * s], [0.034 * s, -0.030 * s], [0.034 * s,
        0.024 * s], [0.024 * s, 0.034 * s], [0, 0.036 * s]], rightArm, 0, 0, 22).name = f"{text(name)}.counterweight"
    markMovingSubtree(rockerPivot)

    # Rigid articulated steel linkage rod spanning follower top clevis -> rocker left clevis
    linkPivot = dynPivot(K, g, f"{text(name)}.linkage", 0, 0, 0)
    linkRod = K.cyl(linkPivot, m.steel, 0, 0, 0, 0.005 * s, 1, 10)
    linkRod.name = f"{text(name)}.linkBar"
    markMovingSubtree(linkPivot)

    _pA = T.Vector3()
    _pB = T.Vector3()

    def evalKinematics(theta, *_):
        a = theta if is_finite(theta) else 0
        relRollerY = undefined
        if camKind == "eccentric":
            rCirc = rBase + ecc
            dx = ecc * cos(a)
            relRollerY = ecc * sin(a) + math.sqrt(max(1e-6, (rCirc + rollerR) ** 2 - dx * dx))
        else:
            relRollerY = solveEllipticalCamRollerY(a, ellipseA, ellipseB, rollerR)
        rollerY = camY + relRollerY
        clevisY = rollerY + stemLen

        # Exact rigid-link circle-circle intersection: |R(beta) - F| === linkLen, |R(beta) - P| === leftArm
        fx = camX - pivotX
        fy = clevisY - pivotY
        d = math.hypot(fx, fy)
        phiFP = math.atan2(fy, fx)
        cosGamma = clamp(div(leftArm * leftArm + d * d - linkLen * linkLen, 2 * leftArm * max(1e-6, d)), -0.999, 0.999)
        gamma = math.acos(cosGamma)
        # Upper-left branch places R above F near angle = -pi
        anglePR = phiFP - gamma
        rx = pivotX + leftArm * cos(anglePR)
        ry = pivotY + leftArm * sin(anglePR)
        # Rocker beam local -X axis maps to world anglePR = pi + rockerAngle
        rockerAngle = math.atan2(sin(anglePR - pi), cos(anglePR - pi))

        seatLowerY = rollerY + 0.050 * s
        springHeight = max(0.020 * s, springTopY - seatLowerY)
        rollerSpin = div(-(a * (rBase + camLift * 0.5)), rollerR)
        return Obj(camAngle=a, rollerY=rollerY, clevisY=clevisY, rockerAngle=rockerAngle, rx=rx, ry=ry,
            springHeight=springHeight, rollerSpin=rollerSpin, linkLength=math.hypot(rx - camX, ry - clevisY))

    def setPhase(theta, *_):
        st = evalKinematics(theta)
        camPivot.rotation.z = st.camAngle
        followerPivot.position.set(camX, st.rollerY, 0)
        rollerPivot.rotation.z = st.rollerSpin
        springPivot.scale.set(1, st.springHeight, 1)
        rockerPivot.rotation.z = st.rockerAngle

        # Pass lower point first so (B - A) points predominantly +Y (avoids quaternion flip)
        _pA.set(camX, st.clevisY, 0)
        _pB.set(st.rx, st.ry, 0)
        K.span(linkRod, _pA, _pB)

    def setTime(t, speedOverride=undefined, *_):
        if speedOverride is undefined:
            speedOverride = defaultSpeed
        safeT = t if is_finite(t) else 0
        spd = speedOverride if is_finite(speedOverride) else defaultSpeed
        setPhase(spd * safeT)

    setTime(0)
    tagProp(g, Obj(id=name, key=bool(default(opts.key, True)), instrument=True, dynamic=True))
    return expose(g, Obj(setTime=setTime, setPhase=setPhase, getKinematicState=evalKinematics), Obj(cam=camPivot,
        follower=followerPivot, rocker=rockerPivot, link=linkPivot), Obj(scale=s, camKind=camKind, camX=camX, camY=camY,
        pivotX=pivotX, pivotY=pivotY, leftArm=leftArm, rightArm=rightArm, linkLen=linkLen, defaultSpeed=defaultSpeed))

# ── Frozen Mechanisms Catalog Manifest ──────────────────────────────────────
MECHANISMS_CATALOG = freeze_data(Obj(createVoidConveyor=createVoidConveyor, createUnderfloorDrive=createUnderfloorDrive,
    createWallGearTrain=createWallGearTrain, createOverheadLineShaft=createOverheadLineShaft,
    createHoodedFeedChute=createHoodedFeedChute, createDifferentialAssembly=createDifferentialAssembly,
    createCamRockerDrive=createCamRockerDrive))
