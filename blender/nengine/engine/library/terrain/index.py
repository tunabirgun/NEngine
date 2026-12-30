# SPDX-License-Identifier: MIT
# Translated from src/library/terrain.js. Do not edit.
"""NEngine Terrain & Outdoor Ground-Form Kit (1:1 Metres, Y-up)

Complementary to `ground_elements.js` (`createDuneField`, `createSnowBlanket`, `createScree`,
`createRockStrata`), this module builds walkable sculpted height-field terrain slabs, layered
natural covers (turf, trodden earth, moss, snow), raked karesansui gravel beds, harbour quay
walls, stepped mountain switchback trails, Central Asian felt yurts, weathered ruined column
drums, garden water channels, and seated stepping stones.

Every solid mesh is closed and outward-oriented (`auditManifolds`), every height field reports
the exact drawn triangle height via `api.heightAt(x, z)`, and every walkable path and repose
slope is verified by `auditTerrain(root)`.
"""
import math
from ...js import (Obj, RangeError, at, default, div, fields, fixed, freeze_data, get, irange, iround, is_finite,
    length as js_length, merge, nil, number, rem, take, text, truthy, undefined)
from ..arch.geometry import (bar, beam, block, blockOn, concat, loft, mapSoup, move, ringAt, shell, slab, softBlock,
    sweep, turned, turnY)
from .kit import (TERRAIN_SOURCES, REPOSE, WALK_LIMITS, DEG, TAU, atan2, lerp, clamp, smooth, range_, scatter,
    groundMaterial, waterMaterial, positive, choice, begin, finish, createField, fieldSolid, layGround, layCover,
    relief, bend, nearest, rock, tuft, sow, slopeAt)

abs_ = abs
cos = math.cos
hypot = math.hypot
max_ = max
min_ = min
round = iround
sin = math.sin
sqrt = math.sqrt

def maxFieldSlopeDeg(field, margin=0.2):
    worst = 0
    e = max_(0.04, min_(field.dx, field.dz) * 0.5)
    for j in irange(1, field.nz):
        z = field.Z(j)
        if z < field.z0 + margin or z > field.z1 - margin:
            continue
        for i in irange(1, field.nx):
            x = field.X(i)
            if x < field.x0 + margin or x > field.x1 - margin:
                continue
            worst = max_(worst, slopeAt(field.heightAt, x, z, e))
    return div(worst, DEG)

def samplePathMetrics(heightAt, pathPoints):
    if not isinstance(pathPoints, list) or len(pathPoints) < 2:
        return Obj(maxSlopeRad=0, maxStepM=0, samples=0)
    curve = bend(pathPoints, 10)
    maxSlopeRad = 0
    maxStepM = 0
    for i in range(1, len(curve)):
        x0, z0 = take(at(curve, i - 1), 2)
        x1, z1 = take(curve[i], 2)
        ds = hypot(x1 - x0, z1 - z0)
        if ds < 1e-4:
            continue
        y0 = heightAt(x0, z0)
        y1 = heightAt(x1, z1)
        if not is_finite(y0) or not is_finite(y1):
            continue
        dy = abs_(y1 - y0)
        maxSlopeRad = max_(maxSlopeRad, math.atan2(dy, ds))
        maxStepM = max_(maxStepM, dy)
    return Obj(maxSlopeRad=maxSlopeRad, maxStepM=maxStepM, samples=len(curve))

# ── 1. General Sculpted Terrain Field ────────────────────────────────────────
def createTerrainField(K, parent, opts=undefined, *_):
    """Sculpted height-field ground slab on a plinth body, with optional layered covers (turf,
    trodden paths, moss, snow), scattered boulders, and grass/scrub tufts.

      width, depth   footprint in metres (centred on origin)
      step           grid cell size in metres (default 0.3)
      height         `(x, z) => y` height function (default gentle rolling relief)
      material       base ground tone (default `'turf'`)
      bottom         plinth cut depth in metres (default `-0.42`)
      repose         optional key of `REPOSE` checked by `auditTerrain`
      covers         `[{ label, material, cover: (x, z) => m, step?, depth?, crease? }]`
      boulders       `[{ x, z, w, h, d, yaw?, material?, seed?, flat?, lean?, sink? }]`
      tufts          `{ count, material?, height?, seed?, gap?, fit? }`
      walkPath       optional `[[x, z], ...]` polyline checked against `WALK_LIMITS`
    """
    if opts is undefined:
        opts = Obj()
    fn = "createTerrainField"
    width, depth, step, material, bottom, skin, crease, seed, repose, covers, boulders, tufts, walkPath = fields(opts,
        width=10, depth=7.4, step=0.32, material="turf", bottom=-0.44, skin=0.08, crease=0.72, seed=1, repose=None,
        covers=[], boulders=[], tufts=None, walkPath=None)
    positive(fn, Obj(width=width, depth=depth, skin=skin))
    if repose is not None:
        choice(fn, "repose", repose, REPOSE)

    heightFn = get(opts, "height") if callable(get(opts, "height")) else (lambda x=undefined, z=undefined,
        *_: 0.24 * relief(x, z, 4.8, seed) + 0.08 * relief(x + 3.1, z - 2.3, 2.1, seed + 17))

    p = begin(K, parent, "TerrainField", opts)
    f = createField(Obj(x0=-width / 2, x1=width / 2, z0=-depth / 2, z1=depth / 2, step=step), heightFn)
    layGround(p, f, Obj(material=material, bottom=bottom, skin=skin, crease=crease, label="ground"))

    coverFields = []
    for i in range(len(covers)):
        c = covers[i]
        cf = layCover(p, f, c.cover, Obj(material=default(c.material, "trodden"),
            label=f"cover.{i}" if nil(c.label) else c.label, step=default(c.step, None), crease=default(c.crease, 0.88),
            depth=default(c.depth, 0.12)))
        coverFields.append(cf)

    def heightAt(x, z=undefined, *_):
        h = f.heightAt(x, z)
        for i in range(len(coverFields)):
            ch = coverFields[i].heightAt(x, z)
            if ch > h:
                h = ch
        return h

    for i in range(len(boulders)):
        b = boulders[i]
        y = heightAt(b.x, b.z) if nil(b.y) else b.y
        soup = rock(default(b.seed, seed * 31 + i + 1), default(b.w, 0.55), default(b.h, 0.38), default(b.d, 0.48),
            Obj(sides=default(b.sides, 11), lean=default(b.lean, [0, 0]), flat=default(b.flat, 0.55),
            cuts=default(b.cuts, 6), sink=default(b.sink, 0.08), x=b.x, y=y, z=b.z, yaw=default(b.yaw, 0)))
        p.add(default(b.material, "granite"), soup, f"boulder.{i}", Obj(crease=0.42))
        if b.solid is not False and default(b.h, 0.38) >= 0.25:
            rx = default(b.w, 0.55) * 0.44
            rz = default(b.d, 0.48) * 0.44
            p.solid(f"boulder.{i}", b.x - rx, b.x + rx, y, y + default(b.h, 0.38), b.z - rz, b.z + rz)

    if tufts and tufts.count > 0:
        spots = sow(f, Obj(count=tufts.count, seed=seed + 71 if nil(tufts.seed) else tufts.seed, gap=default(tufts.gap,
            0.36), margin=default(tufts.margin, 0.28), fit=default(tufts.fit, None)))
        blades = [tuft(default(tufts.seed, seed) * 19 + idx, tx, heightAt(tx, tz), tz, default(tufts.height,
            0.16) * (0.72 + 0.56 * u), Obj(blades=default(tufts.blades, 5), spread=default(tufts.spread, 0.11),
            width=default(tufts.width, 0.019))) for idx, (tx, tz, u, *_) in enumerate(spots)]
        if len(blades):
            p.add(default(tufts.material, "drygrass"), concat(*blades), "tufts", Obj(crease=0.9))

    maxSlopeDeg = maxFieldSlopeDeg(f)
    pathMetrics = samplePathMetrics(heightAt, walkPath) if walkPath else None
    p.g.userData.terrainAudit = freeze_data(Obj(kind="terrain_field", repose=repose, maxSlopeDeg=maxSlopeDeg,
        walkPath=Obj(maxSlopeRad=pathMetrics.maxSlopeRad, maxStepM=pathMetrics.maxStepM) if walkPath else None))

    if get(opts, "pad") is not False:
        p.pad("ground", f.heightAt(0, 0), Obj(minX=-width / 2, maxX=width / 2, minZ=-depth / 2, maxZ=depth / 2))

    return finish(p, "terrain.field", Obj(width=width, depth=depth, material=material, maxSlopeDeg=maxSlopeDeg,
        repose=repose, walkPath=pathMetrics, field=f), Obj(), Obj(heightAt=heightAt, slopeAt=lambda x, z=undefined,
        *_: slopeAt(heightAt, x, z)))

# ── 2. Raked Karesansui Gravel Bed ───────────────────────────────────────────
def createRakedGravelBed(K, parent, opts=undefined, *_):
    """Japanese *karesansui* dry-landscape raked gravel sea with raised triangular ridge waves,
    concentric ripples wrapping around boulder islands, velvety moss collars, and dressed granite
    curbing. Inspired by Ryoan-ji's compositional proportions (`TERRAIN_SOURCES.RYOANJI`).
    """
    if opts is undefined:
        opts = Obj()
    fn = "createRakedGravelBed"
    width, depth, step, ridgePitch, ridgeAmp, curbHeight, curbWidth, bottom, seed, islands = fields(opts, width=6.8,
        depth=4.6, step=0.065, ridgePitch=0.16, ridgeAmp=0.015, curbHeight=0.08, curbWidth=0.11, bottom=-0.34, seed=7,
        islands=undefined)
    if islands is undefined:
        islands = [Obj(x=-1.75, z=-0.45, radius=0.78, stones=[Obj(dx=0, dz=0, w=0.78, h=0.74, d=0.62, yaw=0.3,
            flat=0.35), Obj(dx=0.44, dz=0.24, w=0.44, h=0.34, d=0.38, yaw=1.1, flat=0.62), Obj(dx=-0.38, dz=0.22,
            w=0.36, h=0.26, d=0.32, yaw=2.1, flat=0.7)]), Obj(x=0.62, z=-0.92, radius=0.68, stones=[Obj(dx=0, dz=0,
            w=0.72, h=0.56, d=0.52, yaw=-0.5, flat=0.48), Obj(dx=-0.42, dz=0.14, w=0.38, h=0.28, d=0.32, yaw=0.8,
            flat=0.65)]), Obj(x=1.65, z=0.78, radius=0.62, stones=[Obj(dx=0, dz=0, w=0.64, h=0.42, d=0.48, yaw=0.9,
            flat=0.55), Obj(dx=0.36, dz=-0.18, w=0.32, h=0.22, d=0.28, yaw=1.8, flat=0.72)])]
    positive(fn, Obj(width=width, depth=depth, ridgePitch=ridgePitch, ridgeAmp=ridgeAmp))

    p = begin(K, parent, "RakedGravel", opts)
    k = div(TAU, ridgePitch)

    def gravelHeight(x=undefined, z=undefined, *_):
        # Primary parallel waves running along X, gently bending near island rings.
        ringW = 0
        ringVal = 0
        for i in range(len(islands)):
            isl = islands[i]
            d = hypot(x - isl.x, z - isl.z)
            outer = isl.radius + ridgePitch * 3.1
            w = 1 - smooth(isl.radius * 0.78, outer, d)
            if w > ringW:
                ringW = w
                innerFade = smooth(isl.radius * 0.58, isl.radius * 0.95, d)
                ringVal = innerFade * sin(k * (d - isl.radius))
        baseWave = sin(k * (z + 0.04 * sin(x * 0.55)))
        blended = lerp(baseWave, ringVal, smooth(0.08, 0.75, ringW))
        # Crisp triangular rake crest profile (slightly sharper crests, softer valleys).
        shaped = blended + 0.18 * sin(2 * math.asin(clamp(blended, -1, 1)))
        edgeFade = smooth(0, 0.18, width / 2 - abs_(x)) * smooth(0, 0.18, depth / 2 - abs_(z))
        return ridgeAmp * shaped * edgeFade

    f = createField(Obj(x0=-width / 2, x1=width / 2, z0=-depth / 2, z1=depth / 2, step=step), gravelHeight)
    layGround(p, f, Obj(material="gravel", bottom=bottom, skin=0.075, crease=0.55, label="gravel"))

    # Velvety moss cushions ringing each boulder cluster.
    def mossCover(x=undefined, z=undefined, *_):
        best = -0.05
        for i in range(len(islands)):
            isl = islands[i]
            d = hypot(x - isl.x, z - isl.z)
            wob = 1 + 0.16 * relief(x + i * 3.7, z - i * 2.1, 0.75, seed + i * 13)
            r = isl.radius * 0.84 * wob
            if d < r + 0.18:
                lift = 0.055 * (1 - smooth(r * 0.35, r, d)) - 0.045 * smooth(r * 0.88, r + 0.14, d)
                if lift > best:
                    best = lift
        return best
    mossField = layCover(p, f, mossCover, Obj(material="moss", label="moss", step=0.11, crease=0.92, depth=0.11))

    def heightAt(x, z=undefined, *_):
        return max_(f.heightAt(x, z), mossField.heightAt(x, z))

    # Dressed granite border curbing framing the raked sea (0.002 m miter separation keeps shells distinct).
    cw = curbWidth
    ch = curbHeight
    hw = width / 2
    hd = depth / 2
    curbs = concat(softBlock(-hw - cw, hw + cw, -0.04, ch, -hd - cw, -hd, 0.012), softBlock(-hw - cw, hw + cw, -0.04,
        ch, hd, hd + cw, 0.012), softBlock(-hw - cw, -hw, -0.04, ch, -hd + 0.002, hd - 0.002, 0.012), softBlock(hw,
        hw + cw, -0.04, ch, -hd + 0.002, hd - 0.002, 0.012))
    p.add("granite", curbs, "curb", Obj(crease=0.45))

    # Sculptural karesansui granite boulders nestled into the moss islands.
    idx = 0
    for i in range(len(islands)):
        isl = islands[i]
        for s in isl.stones:
            sx = isl.x + default(s.dx, 0)
            sz = isl.z + default(s.dz, 0)
            sy = heightAt(sx, sz) - 0.025
            soup = rock(seed * 41 + idx * 7 + 3, s.w, s.h, s.d, Obj(sides=12, lean=[(scatter(seed, idx,
                "lx") - 0.5) * 0.14, (scatter(seed, idx, "lz") - 0.5) * 0.12] if nil(s.lean) else s.lean,
                flat=default(s.flat, 0.42), cuts=7, sink=0.1, x=sx, y=sy, z=sz, yaw=default(s.yaw, 0)))
            p.add(default(s.material, "schist"), soup, f"stone.{idx}", Obj(crease=0.38))
            p.solid(f"stone.{idx}", sx - s.w * 0.46, sx + s.w * 0.46, sy, sy + s.h, sz - s.d * 0.46, sz + s.d * 0.46)
            idx += 1

    p.g.userData.terrainAudit = freeze_data(Obj(kind="raked_gravel", repose="gravel", maxSlopeDeg=maxFieldSlopeDeg(f,
        0.15), walkPath=None))

    return finish(p, "terrain.raked_gravel", Obj(width=width, depth=depth, ridgePitch=ridgePitch, ridgeAmp=ridgeAmp,
        islands=len(islands), stones=idx), Obj(), Obj(heightAt=heightAt, slopeAt=lambda x, z=undefined,
        *_: slopeAt(heightAt, x, z)))

# ── 3. Historic Stone Quay Wall & Mooring Edge ───────────────────────────────
def createQuayWall(K, parent, opts=undefined, *_):
    """Dressed-granite harbour quay deck and retaining wall facing `+Z` over harbour water, with
    heavy coping stones, recessed stone landing steps descending to the waterline, weathered
    timber fender pilings, iron mooring rings, and stout timber/stone bollards.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createQuayWall"
    width, deckDepth, deckY, waterlineY, bedY, stepsWidth, stepsX, bollards, seed = fields(opts, width=10.6,
        deckDepth=4.6, deckY=1.15, waterlineY=0.0, bedY=-0.82, stepsWidth=1.45, stepsX=2.6, bollards=[-3.6, -1.2, 0.9,
        4.2], seed=5)
    positive(fn, Obj(width=width, deckDepth=deckDepth, stepsWidth=stepsWidth))
    if not deckY > waterlineY + 0.35:
        raise RangeError(f"{fn}: deckY must stand at least 0.35 m above waterlineY")

    p = begin(K, parent, "QuayWall", opts)
    hw = width / 2
    frontZ = 0  # Quay face stands at z = 0; deck runs back to -deckDepth.
    backZ = -deckDepth

    # Main coursed ashlar retaining wall face along z = 0, split cleanly around recessed landing steps.
    s0 = stepsX - stepsWidth / 2
    s1 = stepsX + stepsWidth / 2
    stepDepth = 1.18
    spans = []
    if s0 > -hw + 0.2:
        spans.append([-hw, s0])
    if s1 < hw - 0.2:
        spans.append([s1, hw])

    # Substructure masonry plinth below the entire quay deck.
    for si in range(len(spans)):
        ax, bx = take(spans[si], 2)
        # Lower damp sea-washed stone courses below and just above waterline.
        p.add("dampstone", softBlock(ax, bx, bedY, waterlineY + 0.36, backZ, frontZ, 0.014), f"wetWall.{si}")
        # Upper dry dressed granite masonry courses.
        courses = 4
        yStart = waterlineY + 0.35
        courseH = (deckY - 0.14 - yStart) / courses
        blocks = []
        for c in range(courses):
            y0 = yStart + c * courseH
            y1 = y0 + courseH
            count = max_(1, round((bx - ax) / 0.95))
            bw = div(bx - ax, count)
            for k in irange(count):
                x0 = ax + k * bw + 0.004
                x1 = ax + (k + 1) * bw - 0.004
                reliefZ = 0.012 * (scatter(seed, si * 10 + c, k) - 0.5)
                blocks.append(softBlock(x0, x1, y0 + 0.004, y1 - 0.004, backZ, frontZ + reliefZ, 0.012))
        p.add("granite", concat(*blocks), f"wall.{si}")
        # Heavy projecting granite coping slabs along the quay edge.
        nCope = max_(1, round((bx - ax) / 0.85))
        cw = div(bx - ax, nCope)
        copes = range_(nCope, lambda k: softBlock(ax + k * cw + 0.003, ax + (k + 1) * cw - 0.003, deckY - 0.14, deckY,
            -0.58, frontZ + 0.055, 0.016))
        p.add("limestone", concat(*copes), f"coping.{si}")

    # Rear masonry body behind the recessed landing steps.
    p.add("granite", softBlock(s0 - 0.02, s1 + 0.02, bedY, deckY - 0.12, backZ, -stepDepth, 0.014), "stepsBacking")

    # Recessed stepped granite landing cascading smoothly downward from deckY into the harbour water.
    nSteps = 6
    totalRise = deckY - (waterlineY - 0.10)
    rise = totalRise / nSteps
    going = stepDepth / nSteps
    stepTreads = []
    for i in range(nSteps):
        sy = deckY - (i + 1) * rise
        sz0 = -stepDepth
        sz1 = -stepDepth + (i + 1) * going
        mat = "dampstone" if sy < waterlineY + 0.34 else "granite"
        p.add(mat, softBlock(s0 + 0.004, s1 - 0.004, bedY, sy, sz0, sz1, 0.01), f"landingStep.{i}")
        stepTreads.append(Obj(minX=s0, maxX=s1, minZ=sz1 - going, maxZ=sz1, y=sy))

    # Flagstone paved quay apron surface behind coping slabs.
    flagCountX = max_(4, round(width / 0.82))
    flagCountZ = max_(3, round((deckDepth - 0.56) / 0.72))
    fx = div(width, flagCountX)
    fz = div(deckDepth - 0.56, flagCountZ)
    flags = []
    for iz in irange(flagCountZ):
        z0 = backZ + iz * fz
        z1 = z0 + fz
        for ix in irange(flagCountX):
            x0 = -hw + ix * fx
            x1 = x0 + fx
            # Leave the recessed stair cutout open on the front strip.
            if z1 > -stepDepth - 0.02 and x1 > s0 + 0.02 and x0 < s1 - 0.02:
                continue
            drop = 0.005 * (scatter(seed + 13, ix, iz) - 0.5)
            flags.append(softBlock(x0 + 0.005, x1 - 0.005, deckY - 0.14, deckY + drop, z0 + 0.005, z1 - 0.005, 0.01))
    p.add("fieldstone", concat(*flags), "deckFlags")
    p.add("granite", block(-hw, hw, bedY, deckY - 0.135, backZ, -stepDepth), "deckCore")

    # Weathered timber fender pilings bolted along the harbour wall face.
    pileXs = [x for x in [-hw + 0.65, -2.2, 0.15, s0 - 0.38, s1 + 0.38, hw - 0.65] if x > -hw + 0.3 and x < hw - 0.3]
    piles = []
    bands = []
    for px in pileXs:
        piles.append(turned([[0.11, bedY], [0.108, waterlineY + 0.25], [0.102, deckY + 0.24], [0.088, deckY + 0.30],
            [0.02, deckY + 0.32]], 12, px, frontZ + 0.11))
        bands.append(blockOn(px, deckY - 0.22, frontZ + 0.06, 0.25, 0.055, 0.14))
    p.add("weathered", concat(*piles), "fenderPiles")
    p.add("iron", concat(*bands), "fenderStraps")

    # Stout cast-iron / granite mooring bollards with coiled hemp hawser rope.
    bolMetal = []
    ropes = []
    for i in range(len(bollards)):
        bx_2 = bollards[i]
        bz = -0.34
        if bx_2 > s0 - 0.25 and bx_2 < s1 + 0.25:
            continue
        bolMetal.append(turned([[0.16, deckY], [0.16, deckY + 0.05], [0.11, deckY + 0.08], [0.095, deckY + 0.34],
            [0.135, deckY + 0.38], [0.135, deckY + 0.44], [0.11, deckY + 0.47], [0.02, deckY + 0.48]], 18, bx_2, bz))
        # Two snug hemp mooring wraps around the bollard neck as closed toroidal lofts.
        for r in range(2):
            ry = deckY + 0.14 + r * 0.045
            def fn_2(k):
                a = k / 18 * TAU
                cx = cos(a)
                cz = sin(a)
                def fn(j):
                    b = j / 8 * TAU
                    rad = 0.118 + 0.019 * cos(b)
                    return [bx_2 + rad * cx, ry + 0.019 * sin(b), bz + rad * cz]
                return range_(8, fn)
            rings = range_(18, fn_2)
            ropes.append(loft(rings, Obj(loop=True)))
        p.solid(f"bollard.{i}", bx_2 - 0.16, bx_2 + 0.16, deckY, deckY + 0.48, bz - 0.16, bz + 0.16)
    if len(bolMetal):
        p.add("iron", concat(*bolMetal), "bollards")
    if len(ropes):
        p.add("hemp", concat(*ropes), "hawsers")

    p.pad("quayDeck", deckY, Obj(minX=-hw, maxX=hw, minZ=backZ, maxZ=-stepDepth))
    def heightAt(x, z=undefined, *_):
        if x < -hw or x > hw or z < backZ or z > frontZ:
            return -math.inf
        if x >= s0 and x <= s1 and z > -stepDepth:
            idx = clamp(math.floor((z + stepDepth) / going), 0, nSteps - 1)
            return deckY - (idx + 1) * rise
        return deckY

    p.g.userData.terrainAudit = freeze_data(Obj(kind="quay_wall", repose=None, maxSlopeDeg=0,
        walkPath=Obj(maxSlopeRad=0, maxStepM=rise)))
    return finish(p, "terrain.quay_wall", Obj(width=width, deckDepth=deckDepth, deckY=deckY, waterlineY=waterlineY,
        bedY=bedY, stepsRange=[s0, s1], stepTreads=stepTreads, bollards=bollards), Obj(), Obj(heightAt=heightAt))

# ── 4. Stepped Alpine Switchback Trail & Dry-Stone Parapet ───────────────────
def createSwitchbackTrail(K, parent, opts=undefined, *_):
    """High-altitude sculpted mountain pass terrain with a walkable stepped switchback trail
    (`slope <= WALK_LIMITS.slope`), layered snow blanket drifts, dry-stone parapet retaining wall,
    stacked stone trail cairn, and weathered timber pass waymarker post.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createSwitchbackTrail"
    width, depth, step, bottom, snowCover, seed = fields(opts, width=10.4, depth=7.6, step=0.28, bottom=-0.58,
        snowCover=0.72, seed=11)
    positive(fn, Obj(width=width, depth=depth))

    p = begin(K, parent, "SwitchbackTrail", opts)

    # Switchback centreline rising gently from front-right (y ≈ 0.05) toward back-left (y ≈ 1.15).
    rawTrail = [[4.4, 2.55], [1.4, 1.95], [-1.4, 1.05], [-3.1, -0.35], [-1.2, -1.65], [1.8, -2.25], [4.2, -2.55]]
    trail = bend(rawTrail, 14)
    trailWidth = 1.52
    def trailY(s):
        return 0.08 + 0.78 * smooth(0.02, 0.98, s)

    def terrainH(x=undefined, z=undefined, *_):
        src = nearest(trail, x, z)
        d, s = src.d, src.s
        # Natural mountain ridge rising smoothly toward back-left (-X, -Z), dropping gently front-right.
        slopeBase = 0.50 - 0.068 * x - 0.105 * z + 0.15 * relief(x, z, 4.4, seed) + 0.05 * relief(x + 4, z - 2, 2.2,
            seed + 5)
        ty = trailY(s)
        onPath = 1 - smooth(trailWidth * 0.48, trailWidth * 2.15, d)
        return lerp(slopeBase, ty, onPath)

    f = createField(Obj(x0=-width / 2, x1=width / 2, z0=-depth / 2, z1=depth / 2, step=step), terrainH)
    layGround(p, f, Obj(material="schist", bottom=bottom, skin=0.09, crease=0.56, label="rockBed"))

    # Trodden gravelly stone trail surface standing slightly proud along the path, cleanly inset from plinth walls.
    def fn_2(x=undefined, z=undefined, *_):
        rim = min_(width / 2 - abs_(x), depth / 2 - abs_(z))
        if rim < 0.24:
            return -0.05
        d = nearest(trail, x, z).d
        edge = smooth(0.24, 0.44, rim)
        return edge * (0.042 * (1 - smooth(trailWidth * 0.34, trailWidth * 0.56,
            d))) - 0.05 * (1 - edge * (1 - smooth(trailWidth * 0.52, trailWidth * 0.72, d)))
    pathField = layCover(p, f, fn_2, Obj(material="gravel", label="trailBed", step=0.22, crease=0.85, depth=0.10))

    # Layered wind-drifted alpine snow blanket off the trodden centreline, fading cleanly inside the plinth cut edge.
    snowField = None
    if snowCover > 0.02:
        def fn_3(x=undefined, z=undefined, *_):
            rim = min_(width / 2 - abs_(x), depth / 2 - abs_(z))
            if rim < 0.24:
                return -0.05
            d = nearest(trail, x, z).d
            border = smooth(0.24, 0.52, rim)
            offTrail = smooth(trailWidth * 0.38, trailWidth * 0.84, d)
            drift = 0.5 + 0.5 * relief(x * 0.9, z * 0.9, 2.4, seed + 33)
            slope = slopeAt(f.heightAt, clamp(x, f.x0 + 0.1, f.x1 - 0.1), clamp(z, f.z0 + 0.1, f.z1 - 0.1), 0.12)
            cling = 1 - smooth(32 * DEG, REPOSE.snow.value * DEG, slope)
            return border * (0.085 * snowCover * offTrail * (0.45 + 0.65 * drift) * cling) - 0.05 * (1 - border
                * offTrail * cling)
        snowField = layCover(p, f, fn_3, Obj(material="snow", label="snowDrifts", step=0.24, crease=0.94, depth=0.12))

    def heightAt(x, z=undefined, *_):
        h = max_(f.heightAt(x, z), pathField.heightAt(x, z))
        if snowField:
            h = max_(h, snowField.heightAt(x, z))
        return h

    # Broad flat stepped stone trail slabs embedded cleanly along the switchback curve.
    stones = []
    for i in range(2, len(trail) - 2, 3):
        x, z = take(trail[i], 2)
        nx, nz = take(at(trail, min_(len(trail) - 1, i + 1)), 2)
        yaw = atan2(nx - x, nz - z)
        sy = heightAt(x, z)
        slabW = 1.08 + 0.14 * (scatter(seed, i, "w") - 0.5)
        slabD = 0.48 + 0.08 * (scatter(seed, i, "d") - 0.5)
        s = softBlock(-slabW / 2, slabW / 2, -0.08, 0.025, -slabD / 2, slabD / 2, 0.012)
        stones.append(move(turnY(s, yaw), x, sy, z))
    p.add("granite", concat(*stones), "trailSlabs", Obj(crease=0.5))

    # Dry-stone parapet wall lining the outer lower switchback shoulder (front-left bend).
    parapetPts = [[3.8, 3.18], [1.3, 2.66], [-1.4, 1.82], [-3.55, 0.55]]
    paraCurve = bend(parapetPts, 6)
    parapetBlocks = []
    for i in range(len(paraCurve) - 1):
        ax, az = take(paraCurve[i], 2)
        bx, bz = take(paraCurve[i + 1], 2)
        len_ = hypot(bx - ax, bz - az)
        if len_ < 0.05:
            continue
        mx = (ax + bx) / 2
        mz = (az + bz) / 2
        my = heightAt(clamp(mx, f.x0 + 0.1, f.x1 - 0.1), clamp(mz, f.z0 + 0.1, f.z1 - 0.1))
        yaw = atan2(bx - ax, bz - az)
        wallSeg = softBlock(-0.22, 0.22, -0.18, 0.62, -len_ * 0.52, len_ * 0.52, 0.018)
        capSeg = softBlock(-0.26, 0.26, 0.60, 0.70, -len_ * 0.53, len_ * 0.53, 0.016)
        parapetBlocks.extend([move(turnY(wallSeg, yaw), mx, my, mz), move(turnY(capSeg, yaw), mx, my, mz)])
    p.add("fieldstone", concat(*parapetBlocks), "parapet", Obj(crease=0.42))

    # Stacked alpine trail cairn near the hairpin turn.
    cx = -3.75
    cz = -0.42
    cy = heightAt(cx, cz)
    cairnTiers = [[0.54, 0.22, 0.48, 0], [0.42, 0.18, 0.38, 0.18], [0.32, 0.15, 0.29, 0.34], [0.23, 0.13, 0.21, 0.47],
        [0.15, 0.11, 0.14, 0.58]]
    cairnSoups = [rock(seed * 29 + k, w, h, d, Obj(sides=9, flat=0.78, cuts=5, sink=0.06, x=cx + (0.015 if truthy(rem(k,
        2)) else -0.012), y=cy + offY, z=cz + (rem(k, 3) - 1) * 0.01, yaw=k * 0.85)) for k, (w, h, d,
        offY) in enumerate(cairnTiers)]
    p.add("granite", concat(*cairnSoups), "cairn", Obj(crease=0.4))
    p.solid("cairn", cx - 0.28, cx + 0.28, cy, cy + 0.70, cz - 0.28, cz + 0.28)

    # Weathered timber pass waymarker signpost anchored in a stone socket beside the upper trail.
    wx = -0.32
    wz = -0.95
    wy = heightAt(wx, wz)
    p.add("granite", rock(seed + 91, 0.46, 0.22, 0.44, Obj(flat=0.8, x=wx, y=wy, z=wz)), "waymarkerPlinth")
    postWood = concat(softBlock(wx - 0.065, wx + 0.065, wy + 0.08, wy + 2.18, wz - 0.065, wz + 0.065, 0.01), 
# Pointed finger-board pointing up-pass (+X / -Z).
move(turnY(softBlock(-0.04, 0.68, -0.08, 0.08, -0.02, 0.02, 0.006), -0.32), wx, wy + 1.88, wz), 
# Secondary finger-board pointing down-pass.
move(turnY(softBlock(-0.56, 0.04, -0.075, 0.075, -0.02, 0.02, 0.006), 0.48), wx, wy + 1.66, wz), 
# Timber roof cap protecting the post top from mountain snow.
move(softBlock(-0.14, 0.14, 0, 0.06, -0.14, 0.14, 0.012), wx, wy + 2.17, wz))
    p.add("weathered", postWood, "waymarkerPost")
    p.solid("waymarker", wx - 0.22, wx + 0.22, wy, wy + 2.22, wz - 0.22, wz + 0.22)

    # Scattered angular alpine boulders flanking the switchback.
    rockSpots = [[-4.35, 1.85, 0.92, 0.62, 0.78, 0.4], [2.75, 0.32, 0.78, 0.48, 0.64, 1.3], [-2.15, -2.55, 1.05, 0.72,
        0.82, 2.2], [3.85, -0.85, 0.74, 0.46, 0.60, 0.9]]
    for i in range(len(rockSpots)):
        rx, rz, rw, rh, rd, yaw = take(rockSpots[i], 6)
        ry = heightAt(rx, rz)
        p.add("schist", rock(seed * 17 + i, rw, rh, rd, Obj(flat=0.45, sink=0.12, x=rx, y=ry, z=rz, yaw=yaw)),
            f"boulder.{i}", Obj(crease=0.36))
        p.solid(f"boulder.{i}", rx - rw * 0.42, rx + rw * 0.42, ry, ry + rh, rz - rd * 0.42, rz + rd * 0.42)

    pathMetrics = samplePathMetrics(heightAt, rawTrail)
    maxSlopeDeg = maxFieldSlopeDeg(f)
    p.g.userData.terrainAudit = freeze_data(Obj(kind="switchback_trail", repose="crushed_stone",
        maxSlopeDeg=maxSlopeDeg, walkPath=Obj(maxSlopeRad=pathMetrics.maxSlopeRad, maxStepM=pathMetrics.maxStepM)))

    return finish(p, "terrain.switchback_trail", Obj(width=width, depth=depth, trail=rawTrail, maxSlopeDeg=maxSlopeDeg,
        walkPath=pathMetrics, cairn=[cx, cy, cz], waymarker=[wx, wy, wz]), Obj(), Obj(heightAt=heightAt,
        slopeAt=lambda x, z=undefined, *_: slopeAt(heightAt, x, z)))

# ── 5. Central Asian Circular Felt Yurt (Ger) ────────────────────────────────
def createYurt(K, parent, opts=undefined, *_):
    """Circular nomadic felt yurt (*ger*): cylindrical felt wall (~2.1 m eaves) rising in a gentle
    conical dome (+1.05 m) to a spoked timber smoke-ring crown (*toono*), encircled by woven madder
    and saffron bands, tension ropes pegged to stakes, and a painted low timber doorway facing +Z.
    Proportions cite `TERRAIN_SOURCES.YURT_HEIGHT` and `TERRAIN_SOURCES.YURT_CALC`.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createYurt"
    radius, wallHeight, crownHeight, crownRadius, trimColor, accentColor, doorOpen = fields(opts, radius=2.15,
        wallHeight=1.85, crownHeight=2.95, crownRadius=0.56, trimColor="madder", accentColor="saffron", doorOpen=False)
    positive(fn, Obj(radius=radius, wallHeight=wallHeight, crownHeight=crownHeight, crownRadius=crownRadius))
    if not crownHeight > wallHeight + 0.35:
        raise RangeError(f"{fn}: crownHeight must rise above wallHeight")

    p = begin(K, parent, "Yurt", opts)
    segs = 36

    # Low timber & compacted earth skirt ring so the felt wall seats flush on uneven steppe ground.
    p.add("weathered", turned([[radius + 0.05, -0.06], [radius + 0.05, 0.14], [radius - 0.04, 0.14], [radius - 0.04,
        -0.06]], segs), "baseSkirt")

    # Main felt wall drum + softly cambered domed roof rising to the smoke-ring crown collar.
    domeSteps = 8
    def fn_2(i):
        u = (i + 1) / domeSteps
        r = lerp(radius + 0.015, crownRadius + 0.06, u)
        # Slight convex belly over the uni roof poles.
        y = lerp(wallHeight, crownHeight - 0.08, u) + 0.09 * sin(math.pi * u)
        return [r, y]
    feltProfile = [[radius - 0.02, 0.10], [radius + 0.01, 0.20], [radius + 0.02, wallHeight * 0.52], [radius + 0.015,
        wallHeight], *range_(domeSteps, fn_2), [crownRadius, crownHeight - 0.06], [crownRadius, crownHeight - 0.16],
        [0.02, crownHeight - 0.22]]
    p.add("felt", turned(feltProfile, segs), "feltBody", Obj(crease=0.95))

    # Woven encircling tension bands (madder-red & saffron-ochre decorative belly & eave bands).
    def band(y0, y1=undefined, rOut=undefined, *_):
        return turned([[rOut - 0.018, y0], [rOut, y0], [rOut, y1], [rOut - 0.018, y1]], segs)
    p.add(trimColor, concat(band(wallHeight - 0.20, wallHeight - 0.04, radius + 0.036), band(0.54, 0.66,
        radius + 0.034)), "trimBands")
    p.add(accentColor, concat(band(wallHeight - 0.04, wallHeight + 0.03, radius + 0.038), band(1.16, 1.24,
        radius + 0.033)), "accentBands")

    # Subtle exterior vertical khana lattice impression & roof-pole ribs under tension ropes.
    ropeRibs = []
    for i in range(12):
        a = div(i, 12) * TAU + 0.13
        c = cos(a)
        s = sin(a)
        # Keep guy-ropes clear of the +Z entrance doorway.
        if s > 0.86:
            continue
        ropeRibs.append(bar([c * (radius + 0.02), wallHeight - 0.06, s * (radius + 0.02)], [c * (radius + 0.62), -0.02,
            s * (radius + 0.62)], 0.010, 6))
    p.add("hemp", concat(*ropeRibs), "guyRopes")

    # Wooden pegs anchoring the guy ropes.
    pegs = []
    for i in range(12):
        a = div(i, 12) * TAU + 0.13
        if sin(a) > 0.86:
            continue
        px = cos(a) * (radius + 0.64)
        pz = sin(a) * (radius + 0.64)
        pegs.append(bar([px, -0.06, pz], [px + cos(a) * 0.06, 0.18, pz + sin(a) * 0.06], 0.022, 6))
    p.add("weathered", concat(*pegs), "stakes")

    # Wooden smoke-ring crown (toono / shanyrak) with arched cross-ribs on top of the dome.
    crownRim = turned([[crownRadius - 0.05, crownHeight - 0.12], [crownRadius + 0.07, crownHeight - 0.12],
        [crownRadius + 0.07, crownHeight + 0.08], [crownRadius - 0.05, crownHeight + 0.08]], 24)
    crownSpokes = []
    for i in range(6):
        a_2 = div(i, 6) * math.pi
        def fn_3(k):
            t = k / 8 * 2 - 1
            r = t * crownRadius
            return [r * cos(a_2), crownHeight + 0.04 + 0.19 * (1 - t * t), r * sin(a_2)]
        pts = range_(9, fn_3)
        crownSpokes.append(sweep(pts, [[-0.018, -0.018], [0.018, -0.018], [0.018, 0.018], [-0.018, 0.018]], [0, 1, 0]))
    p.add("madder", concat(crownRim, *crownSpokes), "crownRing")

    # Painted low timber door frame projecting slightly at +Z with recessed double-panelled wooden door.
    dz = radius - 0.06
    dw = 0.96
    dh = 1.54
    frame = concat(softBlock(-dw / 2 - 0.10, -dw / 2, 0.144, dh - 0.004, dz - 0.076, dz + 0.156, 0.012),
        softBlock(dw / 2, dw / 2 + 0.10, 0.144, dh - 0.004, dz - 0.076, dz + 0.156, 0.012), softBlock(-dw / 2 - 0.12,
        dw / 2 + 0.12, dh, dh + 0.13, dz - 0.10, dz + 0.18, 0.014), softBlock(-dw / 2 - 0.10, dw / 2 + 0.10, -0.04,
        0.14, dz - 0.08, dz + 0.16, 0.012))
    p.add(trimColor, frame, "doorFrame")

    # Recessed interior shadow backing + painted wooden door leaves (partially ajar or closed).
    p.add("tar", block(-dw / 2 + 0.01, dw / 2 - 0.01, 0.12, dh, dz - 0.12, dz - 0.04), "doorShadow")
    leafW = dw / 2 - 0.02
    leafH = dh - 0.16
    leftLeaf = softBlock(0, leafW, 0.14, 0.14 + leafH, -0.022, 0.022, 0.008)
    rightLeaf = softBlock(-leafW, 0, 0.14, 0.14 + leafH, -0.022, 0.022, 0.008)
    openAng = 0.42 if doorOpen else 0.0
    p.add("saffron", concat(move(turnY(leftLeaf, -openAng), -dw / 2 + 0.01, 0, dz + 0.04), move(turnY(rightLeaf,
        openAng * 0.5), dw / 2 - 0.01, 0, dz + 0.04)), "doorLeaves")

    p.solid("yurtBody", -radius, radius, 0, crownHeight, -radius, radius + 0.18)
    entrance = p.K.anchor(p.g, f"{text(p.name)}.entrance", 0, 0, radius + 0.55)

    return finish(p, "terrain.yurt", Obj(radius=radius, wallHeight=wallHeight, crownHeight=crownHeight,
        crownRadius=crownRadius), Obj(entrance=entrance), Obj())

# ── 6. Weathered Ruined Classical Column & Fallen Drums ──────────────────────
def createRuinedColumn(K, parent, opts=undefined, *_):
    """Weathered classical fluted stone column for ruined settings:
      state: `'broken'` (standing fractured shaft on plinth) | `'fallen'` (tumbled fluted drums
             half-embedded in sand/earth) | `'architrave'` (broken lintel block resting on sand)
    """
    if opts is undefined:
        opts = Obj()
    fn = "createRuinedColumn"
    state, diameter, height, flutes, material, seed = fields(opts, state="broken", diameter=0.56, height=2.05,
        flutes=20, material="sandstone", seed=3)
    choice(fn, "state", state, ["broken", "fallen", "architrave"])
    positive(fn, Obj(diameter=diameter, height=height))

    p = begin(K, parent, "RuinedColumn", opts)
    R = diameter / 2

    def flutedDrum(h, rBot, rTop, tiltTop=0):
        steps = 6
        def fn(s):
            u = s / steps
            r = lerp(rBot, rTop, u)
            pts = []
            for i in irange(flutes):
                for ph in [0, 0.25, 0.5, 0.75]:
                    a = div(i + ph, flutes) * TAU
                    depth = 0.075 * sin(math.pi * ph)
                    rad = r * (1 - depth)
                    yOff = tiltTop * (0.5 + 0.5 * cos(a - 0.6)) if u == 1 else 0
                    pts.append([rad * cos(a), u * h + yOff, rad * sin(a)])
            return pts
        rings = range_(steps + 1, fn)
        return loft(rings)

    if state == "broken":
        # Moulded square plinth + Attic torus base + fractured standing fluted shaft.
        p.add(material, concat(softBlock(-R * 1.38, R * 1.38, -0.06, 0.18, -R * 1.38, R * 1.38, 0.018),
            turned([[R * 1.24, 0.17], [R * 1.26, 0.24], [R * 1.08, 0.30], [R * 1.14, 0.36], [R * 1.02, 0.42]], 28)),
            "base")
        p.add(material, move(flutedDrum(height - 0.40, R, R * 0.90, 0.24), 0, 0.40, 0), "shaft", Obj(crease=0.48))
        p.solid("shaft", -R * 1.38, R * 1.38, 0, height, -R * 1.38, R * 1.38)
    elif state == "fallen":
        # Three tumbled fluted column drums lying in a broken train half-buried in sand.
        drumCount = default(opts.drums, 3)
        for i in irange(drumCount):
            dLen = 0.68 + 0.14 * scatter(seed, i, "l")
            r = R * (0.96 - 0.04 * i)
            soup = flutedDrum(dLen, r, r * 0.985, 0.03)
            # Lay drum horizontally along +X, slightly buried into y = 0.
            def fn_2(item):
                x, y, z = take(item, 3)
                return [y - dLen / 2, z + r * 0.72, -x]
            laid = mapSoup(soup, fn_2)
            ox = (i - (drumCount - 1) / 2) * (dLen + 0.16)
            oz = (scatter(seed, i, "z") - 0.5) * 0.26
            yaw = (scatter(seed, i, "y") - 0.5) * 0.42
            p.add(material, move(turnY(laid, yaw), ox, 0, oz), f"drum.{i}", Obj(crease=0.48))
        spanX = drumCount * 0.84 / 2
        p.solid("fallenDrums", -spanX, spanX, 0, R * 1.72, -R - 0.22, R + 0.22)
    else:
        # Fallen carved sandstone architrave / frieze block partially buried at an oblique rest.
        len_ = default(js_length(opts), 2.15)
        h = default(opts.blockHeight, 0.52)
        d = default(opts.blockDepth, 0.58)
        blockSoup = concat(softBlock(-len_ / 2, len_ / 2, -0.05, h * 0.72, -d / 2, d / 2, 0.022),
            softBlock(-len_ / 2 - 0.04, len_ / 2 + 0.04, h * 0.70, h, -d / 2 - 0.05, d / 2 + 0.05, 0.02))
        p.add(material, blockSoup, "architraveBlock", Obj(crease=0.42))
        p.solid("architrave", -len_ / 2, len_ / 2, 0, h, -d / 2, d / 2)

    return finish(p, f"terrain.ruined_column.{text(state)}", Obj(state=state, diameter=diameter, height=height,
        flutes=flutes), Obj(), Obj())

# ── 7. Courtyard Water Channels (Rills) & Stepping Stones ────────────────────
def createWaterChannel(K, parent, opts=undefined, *_):
    """Carved marble/limestone courtyard water channels (e.g. Nasrid/Ottoman four-channel runnels)
    radiating from a central basin along X and Z, each with recessed stone channel walls and a
    thin reflective water strip.
    """
    if opts is undefined:
        opts = Obj()
    fn = "createWaterChannel"
    length, channelWidth, curbWidth, curbHeight, waterY, material, label = fields(opts, length=3.2, channelWidth=0.22,
        curbWidth=0.09, curbHeight=0.065, waterY=0.032, material="statuary", label="channel")
    positive(fn, Obj(length=length, channelWidth=channelWidth, curbWidth=curbWidth, curbHeight=curbHeight))

    p = begin(K, parent, "WaterChannel", opts)
    hl = length / 2
    hw = channelWidth / 2
    cw = curbWidth
    # Floor bed + left and right moulded marble kerbs.
    stone = concat(softBlock(-hl, hl, -0.02, 0.015, -hw - cw, hw + cw, 0.008), softBlock(-hl, hl, 0.01, curbHeight,
        -hw - cw, -hw, 0.01), softBlock(-hl, hl, 0.01, curbHeight, hw, hw + cw, 0.01))
    p.add(material, stone, f"{text(label)}.stone", Obj(crease=0.45))
    p.water(block(-hl + 0.01, hl - 0.01, 0.016, waterY, -hw + 0.004, hw - 0.004), waterY, Obj(minX=-hl, maxX=hl,
        minZ=-hw, maxZ=hw), f"{text(label)}.water")

    return finish(p, "terrain.water_channel", Obj(length=length, channelWidth=channelWidth, curbHeight=curbHeight,
        waterY=waterY), Obj(), Obj())

def createSteppingStones(K, parent, opts=undefined, *_):
    """Flat dressed stepping stones seated along `(x, z)` points on any `heightAt(x, z)` surface."""
    if opts is undefined:
        opts = Obj()
    fn = "createSteppingStones"
    stones, heightAt, radius, thickness, material, seed = fields(opts, stones=[[0, 0]], heightAt=undefined, radius=0.28,
        thickness=0.065, material="granite", seed=5)
    if heightAt is undefined:
        heightAt = lambda *_: 0
    if not isinstance(stones, list) or not len(stones):
        raise RangeError(f"{fn}: stones must list at least one [x, z] pair")

    p = begin(K, parent, "SteppingStones", opts)
    soups = []
    for i in range(len(stones)):
        entry = stones[i]
        sx, sz = take(entry if isinstance(entry, list) else [get(entry, "x"), get(entry, "z")], 2)
        r = (radius if isinstance(entry, list) else default(get(entry, "r"), radius)) * (0.88 + 0.24 * scatter(seed, i,
            "r"))
        sy = heightAt(sx, sz)
        def fn_2(k):
            a = k / 9 * TAU + scatter(seed, i, k) * 0.18
            rad = r * (0.86 + 0.22 * scatter(seed + 7, i, k))
            return [sx + rad * cos(a), sz + rad * sin(a)]
        poly = range_(9, fn_2)
        soups.append(slab(poly, sy - 0.03, sy + thickness))
    p.add(material, concat(*soups), "stones", Obj(crease=0.48))
    return finish(p, "terrain.stepping_stones", Obj(count=len(stones), radius=radius, thickness=thickness), Obj(),
        Obj())

# ── Terrain Audit & Catalog ──────────────────────────────────────────────────
def auditTerrain(root):
    """Audits every terrain part under `root` for angle-of-repose limits (`REPOSE`) and walkable
    path slope / step limits (`WALK_LIMITS`).
    """
    violations = []
    checked = []
    def fn(o, *_):
        rec = get(o.userData, "terrainAudit")
        if not rec:
            return
        checked.append(merge(Obj(id=o.name), rec))
        if rec.repose and at(REPOSE, rec.repose):
            lim = REPOSE[rec.repose].hi + 2.0
            if rec.maxSlopeDeg > lim:
                violations.append(Obj(code="TERRAIN_REPOSE_EXCEEDED", id=o.name, measured=number(fixed(rec.maxSlopeDeg,
                    2)), limit=lim,
                    message=f"{text(o.name)}: slope {fixed(rec.maxSlopeDeg, 1)} deg exceeds {text(rec.repose)} repose limit ({fixed(lim, 1)} deg)",
                    suggestedFix=Obj(action="flattenSlope", id=o.name, maxSlopeDeg=lim)))
        if rec.walkPath:
            if rec.walkPath.maxSlopeRad > WALK_LIMITS.slope.hi + 0.01:
                violations.append(Obj(code="TERRAIN_WALK_SLOPE", id=o.name,
                    measured=number(fixed(rec.walkPath.maxSlopeRad, 3)), limit=WALK_LIMITS.slope.hi,
                    message=f"{text(o.name)}: walkable trail slope {fixed(rec.walkPath.maxSlopeRad, 3)} rad exceeds {text(WALK_LIMITS.slope.hi)} rad",
                    suggestedFix=Obj(action="lengthenTrail", id=o.name)))
            if rec.walkPath.maxStepM > WALK_LIMITS.step.hi + 0.005:
                violations.append(Obj(code="TERRAIN_WALK_STEP", id=o.name, measured=number(fixed(rec.walkPath.maxStepM,
                    3)), limit=WALK_LIMITS.step.hi,
                    message=f"{text(o.name)}: step height {fixed(rec.walkPath.maxStepM, 3)} m exceeds {text(WALK_LIMITS.step.hi)} m",
                    suggestedFix=Obj(action="addSteps", id=o.name)))
    root.traverse(fn)
    return Obj(ok=len(violations) == 0, violations=violations, checked=checked)

TERRAIN_CATALOG = freeze_data(Obj(createTerrainField=createTerrainField, createRakedGravelBed=createRakedGravelBed,
    createQuayWall=createQuayWall, createSwitchbackTrail=createSwitchbackTrail, createYurt=createYurt,
    createRuinedColumn=createRuinedColumn, createWaterChannel=createWaterChannel,
    createSteppingStones=createSteppingStones))

__all__ = ["TERRAIN_SOURCES", "REPOSE", "WALK_LIMITS", "lerp", "clamp", "smooth", "groundMaterial", "waterMaterial",
    "createField", "fieldSolid", "layGround", "layCover", "relief", "bend", "nearest", "rock", "tuft", "sow", "slopeAt",
    "createTerrainField", "createRakedGravelBed", "createQuayWall", "createSwitchbackTrail", "createYurt",
    "createRuinedColumn", "createWaterChannel", "createSteppingStones", "auditTerrain", "TERRAIN_CATALOG"]
