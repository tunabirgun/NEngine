# SPDX-License-Identifier: MIT
# Translated from src/library/music_instruments.js. Do not edit.
"""NEngine Musical Instruments Catalog (10 Grounded & Ergonomic Held Pieces)

Exports `MUSIC_INSTRUMENT_CATALOG` (distinct from scientific `INSTRUMENT_CATALOG`)
plus all 10 primary factories and convenience aliases (`createTrumpet`,
`createSaxophone`, `createViolin`, `createCello`).

Invariants:
- Every solid is a closed outward 2-manifold (`auditManifolds`: 0 open, 0 inverted);
  thin sheet music, cymbals, drumheads, and bow hair are closed solids >= 0.0015 m thick.
- Grounded instruments rest strictly on local y = 0 (`|minY| < 1e-6`).
- Held instruments (`opts.held: true`) pivot cleanly around their ergonomic origin
  with `nxDynamic = true` and `nxNoBake = true` across the root and descendant meshes.
- All options are validated up front; invalid values throw `RangeError` BEFORE
  creating or attaching any objects to `parent`.
- User-facing edge of seated furniture/instruments (piano, drum kit) is local +Z.
"""
import math
from ..js import (Obj, RangeError, Set, at, default, div, fields, freeze_data, includes, is_finite, is_integer,
    is_number, is_object, join, length as js_length, merge, nil, take, text, truthy, undefined)
from ..core.three import THREE
from ..core.math import clamp
from ..validation.spatial_tags import tagProp, tagFurniture, tagSurface
from .common import (uid, seat, solidBox, solidSpan, expose, gripAnchor)

PI = math.pi
TAU = math.pi * 2
DEG = math.pi / 180

# ── Up-front validation helpers (always run BEFORE attaching to parent) ─────
def assertFiniteRange(value, min_, max_, label, *_):
    if not is_number(value) or not is_finite(value) or value < min_ or value > max_:
        raise RangeError(f"{text(label)} must be finite in [{text(min_)}, {text(max_)}] (got {text(value)})")

def assertPlacementOpts(opts, label):
    if nil(opts):
        return
    if not is_object(opts):
        raise RangeError(f"{text(label)}: options must be an object")
    for key in ["x", "y", "z", "yaw"]:
        if at(opts, key) is not undefined and (not is_number(opts[key]) or not is_finite(opts[key])):
            raise RangeError(f"{text(label)}: {text(key)} must be finite (got {text(opts[key])})")

def assertEnum(value, allowed, label, *_):
    if not includes(allowed, value):
        raise RangeError(f"{text(label)} must be one of [{join(allowed, ", ")}] (got {text(value)})")

def markNoBake(root):
    root.userData.nxNoBake = True
    root.userData.nxDynamic = True
    def fn(o, *_):
        o.userData.nxNoBake = True
    root.traverse(fn)
    return root

def groundGroupToFloor(group):
    group.updateMatrixWorld(True)
    box = THREE.Box3().setFromObject(group, True)
    originY = -box.min.y if is_finite(box.min.y) else 0
    if abs(originY) > 1e-12:
        for child in group.children:
            child.position.y += originY
    return originY

def buildClosedCymbal(K, parent, material, radius, bellR, bellH, thickness=0.0026):
    """Builds a closed-manifold lathe cymbal (thickness >= 0.0024 m) centered at (x, y, z)
    where `y` is the nominal bow strike plane.
    """
    t = max(0.002, thickness)
    rMid = radius * 0.58
    bowDrop = radius * 0.065
    edgeDrop = radius * 0.095
    profile = [[0, bellH], [bellR * 0.72, bellH - 0.003], [bellR, 0.005], [rMid, -bowDrop], [radius, -edgeDrop],
        [radius, -edgeDrop - t], [rMid, -bowDrop - t], [bellR, 0.005 - t], [bellR * 0.72, bellH - 0.003 - t], [0,
        bellH - t]]
    return K.lathe(parent, material, profile, 0, 0, 0, 32)

# ── 1. Upright Piano (88-Key Authentic Geometry + 3 Brass Pedals) ───────────
BLACK_PITCH_CLASSES = Set([1, 3, 6, 8, 10])

def createUprightPiano(K=undefined, parent=undefined, opts=undefined, *_):
    """Acoustic upright piano with authentic 88-key layout (52 white keys at 23.5 mm pitch,
    36 raised black keys shorter by 50 mm, balance-rail pivot 230 mm behind front, 10 mm dip),
    3 animated brass pedals (55 mm spacing, 11 mm travel), music desk with closed sheet music,
    and `underApronY = 0.70` so `pairChairToDesk(pianoBench, uprightPiano)` clears `>= 0.22 m`.
    """
    if opts is undefined:
        opts = Obj()
    assertPlacementOpts(opts, "createUprightPiano")
    width, height, depth, keybedY, backEdge = fields(opts, width=1.46, height=1.24, depth=0.60, keybedY=0.73,
        backEdge="wall_backed")
    assertFiniteRange(width, 1.32, 1.85, "createUprightPiano.width")
    assertFiniteRange(height, 1.05, 1.55, "createUprightPiano.height")
    assertFiniteRange(depth, 0.52, 0.80, "createUprightPiano.depth")
    assertFiniteRange(keybedY, 0.68, 0.80, "createUprightPiano.keybedY")

    name = uid("UprightPiano", opts.name)
    m = K.m
    materials = default(opts.materials, Obj())
    caseMat = m.walnut if nil(materials.case) else materials.case
    trimMat = m.coal if nil(materials.trim) else materials.trim
    ivoryMat = m.porcelain if nil(materials.whiteKey) else materials.whiteKey
    ebonyMat = m.recess if nil(materials.blackKey) else materials.blackKey
    brassMat = m.brass if nil(materials.brass) else materials.brass
    feltMat = m.bookOxblood if nil(materials.felt) else materials.felt
    paperMat = m.ruledPaper if nil(materials.sheet) else materials.sheet

    g = seat(K.anchor(parent, name), opts)

    halfW = width / 2
    halfD = depth / 2
    upperD = 0.34
    upperBackZ = -halfD
    upperFrontZ = upperBackZ + upperD  # 0.04 for depth = 0.60
    keybedSlab = 0.015
    whiteKeyH = 0.015
    underApronY = keybedY - whiteKeyH - keybedSlab  # 0.73 - 0.03 = 0.70 exact!

    # Main upper & lower acoustic cabinet (recessed behind knees so under-keybed kneehole is open).
    lowerBackD = 0.25
    K.boxOn(g, caseMat, 0, 0, upperBackZ + lowerBackD / 2, width - 0.04, underApronY,
        lowerBackD).name = f"{text(name)}.lowerCabinet"
    K.boxOn(g, caseMat, 0, keybedY, upperBackZ + upperD / 2, width - 0.02, height - keybedY - 0.032,
        upperD).name = f"{text(name)}.upperCabinet"
    K.roundedSlab(g, caseMat, 0, height - 0.032, upperBackZ + upperD / 2 + 0.008, width + 0.02, 0.032, upperD + 0.024,
        0.014).name = f"{text(name)}.topLid"

    # Decorative recessed upper front panel framing
    K.boxOn(g, trimMat, 0, keybedY + 0.08, upperFrontZ + 0.004, width - 0.14, height - keybedY - 0.16,
        0.008).name = f"{text(name)}.frontPanel"

    # Keybed shelf (thin 15 mm structural shelf from y = underApronY to y = keybedY - whiteKeyH).
    keybedFrontZ = halfD
    keybedD = keybedFrontZ - upperBackZ
    K.roundedSlab(g, caseMat, 0, underApronY, upperBackZ + keybedD / 2, width, keybedSlab, keybedD,
        0.01).name = f"{text(name)}.keybed"

    # Left & right structural side cheeks and front console legs grounded strictly at y = 0.
    cheekW = 0.052
    legW = 0.048
    legD = 0.056
    legZ = keybedFrontZ - 0.065
    for sx in [-1, 1]:
        # Toe-block skid grounded at y = 0 connecting lower cabinet to front leg
        K.boxOn(g, caseMat, sx * (halfW - cheekW / 2), 0, 0, cheekW, 0.055, depth - 0.04).name = f"{text(name)}.toeSkid"
        # Console leg supporting front of keybed
        K.boxOn(g, caseMat, sx * (halfW - cheekW / 2), 0.055, legZ, legW, underApronY - 0.055,
            legD).name = f"{text(name)}.frontLeg"
        # End cheek blocks flanking the 88-key bed
        cheekBlockW = max(0.04, (width - 1.224) / 2)
        K.boxOn(g, caseMat, sx * (halfW - cheekBlockW / 2), underApronY + keybedSlab,
            upperFrontZ + (keybedFrontZ - upperFrontZ) / 2, cheekBlockW, 0.044, keybedFrontZ
            - upperFrontZ).name = f"{text(name)}.cheekBlock"

    # Red baize felt rail behind the keys
    whiteKeyLen = 0.150
    whiteFrontZ = keybedFrontZ - 0.020  # 0.280
    keyRearZ = whiteFrontZ - whiteKeyLen  # 0.130
    K.boxOn(g, feltMat, 0, keybedY - 0.002, keyRearZ - 0.008, 1.226, 0.008, 0.014).name = f"{text(name)}.keyFelt"

    # Music desk + closed-manifold sheet music pages (>= 0.002 m thick)
    musicDesk = K.anchor(g, f"{text(name)}.musicDesk", 0, keybedY + 0.16, upperFrontZ + 0.022)
    K.boxOn(musicDesk, caseMat, 0, 0, 0.012, 0.72, 0.014, 0.044).name = f"{text(name)}.musicLedge"
    deskBack = K.anchor(musicDesk, f"{text(name)}.musicBack", 0, 0.014, -0.002)
    deskBack.rotation.x = -0.22
    K.boxOn(deskBack, caseMat, 0, 0, 0, 0.70, 0.23, 0.012).name = f"{text(name)}.musicRack"

    sheetMusic = K.anchor(deskBack, f"{text(name)}.sheetMusic", 0, 0.006, 0.012)
    K.boxOn(sheetMusic, m.bookSlate, 0, 0, -0.003, 0.45, 0.295, 0.004).name = f"{text(name)}.sheetFolio"
    for sx in [-1, 1]:
        K.boxOn(sheetMusic, paperMat, sx * 0.11, 0.004, 0.001, 0.212, 0.285, 0.003).name = f"{text(name)}.sheetPage"

    # ── 88-Key Authentic Keyboard ─────────────────────────────────────────────
    # 52 white keys at 23.5 mm pitch spanning 1.222 m; 36 black keys raised 12 mm and shorter 50 mm.
    # Balance rail pivot sits 230 mm behind white key front; full press dips front by 10 mm.
    whitePitch = 0.0235
    whiteWidth = 0.0222
    blackWidth = 0.0126
    blackRise = 0.012
    blackShorter = 0.050
    blackLen = whiteKeyLen - blackShorter  # 0.100 m
    blackH = whiteKeyH + blackRise  # 0.027 m
    balanceRailOffset = 0.230
    keyDip = 0.010
    pivotZ = whiteFrontZ - balanceRailOffset  # 0.050 m
    pivotY = keybedY - whiteKeyH * 0.5
    maxDipAngle = math.atan2(keyDip, balanceRailOffset)

    keyboard = K.anchor(g, f"{text(name)}.keyboard", 0, 0, 0)
    keyRecords = []
    whiteIdx = 0

    for idx in range(88):
        pc = (idx + 9) % 12  # idx 0 = A0 (pc 9), idx 3 = C1 (pc 0), idx 87 = C8 (pc 0)
        isBlack = BLACK_PITCH_CLASSES.has(pc)

        keyX = undefined
        meshCenterY = undefined
        meshCenterZ = undefined
        meshW = undefined
        meshH = undefined
        meshD = undefined

        if not isBlack:
            keyX = (whiteIdx - 25.5) * whitePitch
            meshW = whiteWidth
            meshH = whiteKeyH
            meshD = whiteKeyLen
            meshCenterY = keybedY - whiteKeyH / 2
            meshCenterZ = keyRearZ + whiteKeyLen / 2
            whiteIdx += 1
        else:
            keyX = (whiteIdx - 26) * whitePitch
            meshW = blackWidth
            meshH = blackH
            meshD = blackLen
            meshCenterY = keybedY + blackRise - blackH / 2
            meshCenterZ = keyRearZ + blackLen / 2

        pivot = K.dynamic(keyboard, f"{text(name)}.keyPivot.{idx}", keyX, pivotY, pivotZ)
        relY = meshCenterY - pivotY
        relZ = meshCenterZ - pivotZ
        keyMesh = K.box(pivot, ebonyMat if isBlack else ivoryMat, 0, relY, relZ, meshW, meshH, meshD)
        keyMesh.name = f"{text(name)}.key.{idx}"
        keyMesh.userData.nxNoBake = True

        keyRecords.append(Obj(idx=idx, isBlack=isBlack, x=keyX, pivot=pivot, mesh=keyMesh, 
# Exact top center of key mesh in pivot-local space:
topLocalY=relY + meshH / 2, topLocalZ=relZ, depth=0))

    # ── 3 Brass Pedals (55 mm spacing, 11 mm travel) ──────────────────────────
    pedalSpacing = 0.055
    pedalTravel = 0.011
    pedalPivotZ = upperBackZ + lowerBackD - 0.02  # -0.07
    pedalPivotY = 0.074
    pedalTipRelZ = 0.145  # tip at z = +0.075 (in front of lower cabinet for heel-rocker foot)
    pedalRestTopY = 0.068
    pedalMaxAngle = math.atan2(pedalTravel, pedalTipRelZ)
    pedalRecords = []
    pedalAnchors = []
    pedalNames = ["soft", "sostenuto", "sustain"]

    for i in range(3):
        px = (i - 1) * pedalSpacing
        pPivot = K.dynamic(g, f"{text(name)}.pedalPivot.{text(pedalNames[i])}", px, pedalPivotY, pedalPivotZ)
        # Brass stem + rounded foot pad
        K.box(pPivot, brassMat, 0, -0.012, pedalTipRelZ * 0.45, 0.014, 0.012, pedalTipRelZ
            * 0.9).name = f"{text(name)}.pedalArm.{i}"
        K.roundedBox(pPivot, brassMat, 0, pedalRestTopY - pedalPivotY - 0.008, pedalTipRelZ, 0.024, 0.016, 0.052,
            Obj(radius=0.004, segments=2)).name = f"{text(name)}.pedalPad.{i}"
        anchor = K.anchor(pPivot, f"{text(name)}.pedalAnchor.{text(pedalNames[i])}", 0, pedalRestTopY - pedalPivotY,
            pedalTipRelZ)
        pedalAnchors.append(anchor)
        pedalRecords.append(Obj(pivot=pPivot, anchor=anchor, u=0))

    # Pure mechanical API
    def pressKey(idx, depth=undefined, *_):
        if depth is undefined:
            depth = 1
        if not is_integer(idx) or idx < 0 or idx >= 88:
            raise RangeError(f"pressKey: key index must be an integer in [0, 87] (got {text(idx)})")
        if not is_number(depth) or not is_finite(depth):
            raise RangeError(f"pressKey: depth must be finite (got {text(depth)})")
        d = clamp(depth, 0, 1)
        rec = keyRecords[idx]
        rec.depth = d
        rec.pivot.rotation.x = maxDipAngle * d
        return rec.pivot.rotation.x

    def resetKeys(*_):
        for i in range(len(keyRecords)):
            keyRecords[i].depth = 0
            keyRecords[i].pivot.rotation.x = 0

    def restKeyPoint(idx, out=undefined, *_):
        if out is undefined:
            out = THREE.Vector3()
        if not is_integer(idx) or idx < 0 or idx >= 88:
            raise RangeError(f"restKeyPoint: key index must be an integer in [0, 87] (got {text(idx)})")
        rec = keyRecords[idx]
        return out.set(rec.x, pivotY + rec.topLocalY, pivotZ + rec.topLocalZ)

    def keyPoint(idx, out=undefined, depth=undefined, *_):
        """Playing point of a key as it stands now, or where it would be at a given `depth` in [0, 1]."""
        if out is undefined:
            out = THREE.Vector3()
        if depth is undefined:
            depth = None
        if not is_integer(idx) or idx < 0 or idx >= 88:
            raise RangeError(f"keyPoint: key index must be an integer in [0, 87] (got {text(idx)})")
        rec = keyRecords[idx]
        a = rec.pivot.rotation.x if nil(depth) else maxDipAngle * clamp(depth, 0, 1)
        cs = math.cos(a)
        sn = math.sin(a)
        ly = rec.topLocalY
        lz = rec.topLocalZ
        # Exact rotation about X-axis around (rec.x, pivotY, pivotZ)
        ry = ly * cs - lz * sn
        rz = ly * sn + lz * cs
        return out.set(rec.x, pivotY + ry, pivotZ + rz)

    def setPedal(idx, u, *_):
        if not is_integer(idx) or idx < 0 or idx >= 3:
            raise RangeError(f"setPedal: pedal index must be an integer in [0, 2] (got {text(idx)})")
        if not is_number(u) or not is_finite(u):
            raise RangeError(f"setPedal: u must be finite (got {text(u)})")
        c = clamp(u, 0, 1)
        rec = pedalRecords[idx]
        rec.u = c
        rec.pivot.rotation.x = pedalMaxAngle * c
        return rec.pivot.rotation.x

    solids = [solidSpan("lowerCabinet", -halfW, halfW, 0, underApronY, upperBackZ, upperBackZ + lowerBackD),
        solidSpan("upperCabinet", -halfW, halfW, keybedY, height, upperBackZ, upperFrontZ), solidSpan("keybed", -halfW,
        halfW, underApronY, keybedY + 0.044, upperBackZ, keybedFrontZ), solidSpan("legLeft", -halfW, -halfW + cheekW, 0,
        underApronY, upperBackZ, keybedFrontZ), solidSpan("legRight", halfW - cheekW, halfW, 0, underApronY, upperBackZ,
        keybedFrontZ)]

    surface = tagSurface(g, Obj(id=f"{text(name)}.keybed", type="desk", topY=keybedY, underApronY=underApronY,
        rect=Obj(minX=-halfW, maxX=halfW, minZ=upperBackZ, maxZ=keybedFrontZ), edges=Obj(maxZ="user_edge",
        minZ=backEdge, minX="free", maxX="free")))
    tagFurniture(g, Obj(id=name, kind="piano", solids=solids, wallBacked=opts.wallBacked))

    seatSpot = K.anchor(g, f"{text(name)}.seatSpot", 0, 0, keybedFrontZ + 0.36)

    return expose(g, Obj(pressKey=pressKey, resetKeys=resetKeys, keyPoint=keyPoint, restKeyPoint=restKeyPoint,
        setPedal=setPedal), Obj(keyboard=keyboard, musicDesk=musicDesk, sheetMusic=sheetMusic, pedals=pedalAnchors,
        softPedal=pedalAnchors[0], sostenutoPedal=pedalAnchors[1], sustainPedal=pedalAnchors[2], seatSpot=seatSpot),
        Obj(width=width, height=height, depth=depth, keybedY=keybedY, topY=keybedY, underApronY=underApronY,
        keyCount=88, whiteKeyCount=52, blackKeyCount=36, whiteKeyPitch=whitePitch, keyDip=keyDip,
        balanceRailOffset=balanceRailOffset, pedalSpacing=pedalSpacing, pedalTravel=pedalTravel,
        pedalRestLocal=[[-pedalSpacing, pedalRestTopY, pedalPivotZ + pedalTipRelZ], [0, pedalRestTopY,
        pedalPivotZ + pedalTipRelZ], [pedalSpacing, pedalRestTopY, pedalPivotZ + pedalTipRelZ]], surfaceId=surface.id))

# ── 2. Piano Bench ──────────────────────────────────────────────────────────
def createPianoBench(K=undefined, parent=undefined, opts=undefined, *_):
    """Padded walnut and leather piano bench grounded at y = 0 (`seatY = 0.48`).
    Compatible with `pairChairToDesk(bench, uprightPiano)` (`0.70 - 0.48 = 0.22 m`).
    """
    if opts is undefined:
        opts = Obj()
    assertPlacementOpts(opts, "createPianoBench")
    width, depth, seatY = fields(opts, width=0.78, depth=0.36, seatY=0.48)
    assertFiniteRange(width, 0.50, 1.20, "createPianoBench.width")
    assertFiniteRange(depth, 0.28, 0.50, "createPianoBench.depth")
    assertFiniteRange(seatY, 0.42, 0.58, "createPianoBench.seatY")

    name = uid("PianoBench", opts.name)
    m = K.m
    materials = default(opts.materials, Obj())
    woodMat = m.walnut if nil(materials.wood) else materials.wood
    cushionMat = m.leather if nil(materials.cushion) else materials.cushion
    brassMat = m.brass if nil(materials.brass) else materials.brass

    g = seat(K.anchor(parent, name), opts)
    cushionH = 0.055
    apronH = 0.055
    apronBot = seatY - cushionH - apronH
    lx = width / 2 - 0.048
    lz = depth / 2 - 0.048

    solids = [solidSpan("seat", -width / 2, width / 2, apronBot, seatY, -depth / 2, depth / 2)]

    # Four tapered legs resting strictly at y = 0
    for sx in [-1, 1]:
        for sz in [-1, 1]:
            K.cylOn(g, woodMat, sx * lx, 0, sz * lz, 0.017, apronBot + apronH, 14, 0.024).name = f"{text(name)}.leg"
            solids.append(solidBox("leg", sx * lx, apronBot / 2, sz * lz, 0.048, apronBot, 0.048))
        # Side adjustment knobs
        knob = K.cyl(g, brassMat, sx * (width / 2 + 0.012), apronBot + apronH / 2, 0, 0.016, 0.024, 14)
        knob.rotation.z = PI / 2
        knob.name = f"{text(name)}.knob"

    # Apron frame and tufted leather cushion with exact top at seatY
    K.boxOn(g, woodMat, 0, apronBot, 0, width - 0.04, apronH, depth - 0.04).name = f"{text(name)}.apron"
    K.roundedSlab(g, cushionMat, 0, seatY - cushionH, 0, width, cushionH, depth, 0.025).name = f"{text(name)}.cushion"

    seatAnchor = K.anchor(g, f"{text(name)}.seatAnchor", 0, seatY, 0.02)
    tagFurniture(g, Obj(id=name, kind="chair", seatY=seatY, solids=solids))
    return expose(g, Obj(), Obj(seatAnchor=seatAnchor), Obj(width=width, depth=depth, seatY=seatY))

# ── 3. Compact Acoustic Jazz Club Drum Kit ──────────────────────────────────
def createJazzDrumKit(K=undefined, parent=undefined, opts=undefined, *_):
    """Compact acoustic club jazz drum kit grounded strictly at y = 0.
    Drummer sits on the local +Z side facing -Z (right = +X, left = -X):
    - Bass drum on telescoping spurs + animated kick pedal (`api.hitKick(u)`)
    - Snare drum at y = 0.64 on tripod stand (`api.hitSnare(u)`)
    - Hi-hat cymbals at y = 0.88 (`api.setHiHatOpen(u)`, `api.hitHiHat(u)`)
    - Ride cymbal at y = 1.04 on boom stand (`api.hitRide(u, phase)` with damped wobble)
    - Floor tom at y = 0.62 on 3 splayed legs (`api.hitTom(u)`)
    """
    if opts is undefined:
        opts = Obj()
    assertPlacementOpts(opts, "createJazzDrumKit")
    snareY, hiHatY, rideY, tomY = fields(opts, snareY=0.64, hiHatY=0.88, rideY=1.04, tomY=0.62)
    assertFiniteRange(snareY, 0.55, 0.78, "createJazzDrumKit.snareY")
    assertFiniteRange(hiHatY, 0.78, 1.05, "createJazzDrumKit.hiHatY")
    assertFiniteRange(rideY, 0.90, 1.25, "createJazzDrumKit.rideY")
    assertFiniteRange(tomY, 0.52, 0.78, "createJazzDrumKit.tomY")

    name = uid("JazzDrumKit", opts.name)
    m = K.m
    materials = default(opts.materials, Obj())
    shellMat = m.bookOxblood if nil(materials.shell) else materials.shell
    hoopMat = m.oak if nil(materials.hoop) else materials.hoop
    headMat = m.paper if nil(materials.head) else materials.head
    chromeMat = m.chrome if nil(materials.chrome) else materials.chrome
    cymbalMat = m.brass if nil(materials.cymbal) else materials.cymbal
    rubberMat = m.castIron if nil(materials.rubber) else materials.rubber

    g = seat(K.anchor(parent, name), opts)

    def addTripodBase(host, cx, cz, legSpan, hubY, tubeTopY, label):
        # Central tube resting strictly above floor via 3 splayed legs + rubber feet at y = 0
        K.cylOn(host, chromeMat, cx, hubY * 0.45, cz, 0.011, tubeTopY - hubY * 0.45, 12).name = f"{text(label)}.post"
        K.cylOn(host, rubberMat, cx, hubY - 0.015, cz, 0.019, 0.036, 12).name = f"{text(label)}.collar"
        for i in range(3):
            a = i * TAU / 3 + PI / 6
            fx = cx + math.cos(a) * legSpan
            fz = cz + math.sin(a) * legSpan
            K.cylOn(host, rubberMat, fx, 0, fz, 0.015, 0.014, 10).name = f"{text(label)}.foot.{i}"
            K.rod(host, chromeMat, [fx, 0.012, fz], [cx, hubY, cz], 0.007, 8).name = f"{text(label)}.leg.{i}"
            K.rod(host, chromeMat, [cx + math.cos(a) * legSpan * 0.52, hubY * 0.48, cz + math.sin(a) * legSpan * 0.52],
                [cx, hubY * 0.52, cz], 0.0045, 6).name = f"{text(label)}.brace.{i}"

    # 1. Bass drum (18" jazz club kick) + telescoping spurs + animated kick pedal
    kickX = 0.06
    kickR = 0.23
    kickD = 0.36
    kickY = 0.255
    kickZ = -0.22
    kickGroup = K.anchor(g, f"{text(name)}.bassDrum", kickX, kickY, kickZ)
    kickShell = K.cyl(kickGroup, shellMat, 0, 0, 0, kickR, kickD, 28)
    kickShell.rotation.x = PI / 2
    kickShell.name = f"{text(name)}.kickShell"
    for sz in [-1, 1]:
        hoop = K.ring(kickGroup, hoopMat, 0, 0, sz * (kickD / 2 - 0.008), kickR + 0.005, 0.010, 28, 10)
        hoop.rotation.set(0, 0, 0)
        hoop.name = f"{text(name)}.kickHoop"
        head = K.cyl(kickGroup, headMat, 0, 0, sz * (kickD / 2 + 0.002), kickR - 0.006, 0.006, 28)
        head.rotation.x = PI / 2
        head.name = f"{text(name)}.kickHead"
    # Bass drum spurs grounded strictly at y = 0
    for sx in [-1, 1]:
        spurX = kickX + sx * (kickR + 0.07)
        spurZ = kickZ - 0.06
        K.cylOn(g, rubberMat, spurX, 0, spurZ, 0.014, 0.012, 10).name = f"{text(name)}.kickSpurFoot"
        K.rod(g, chromeMat, [spurX, 0.01, spurZ], [kickX + sx * kickR * 0.94, kickY - 0.04, kickZ - 0.04], 0.006,
            8).name = f"{text(name)}.kickSpur"

    # Kick pedal assembly grounded strictly at y = 0
    pedalX = kickX + 0.03
    pedalBaseZ = kickZ + kickD / 2 + 0.14  # +0.10
    K.boxOn(g, rubberMat, pedalX, 0, pedalBaseZ, 0.092, 0.012, 0.26).name = f"{text(name)}.kickPedalBase"
    for sx in [-1, 1]:
        K.boxOn(g, chromeMat, pedalX + sx * 0.038, 0.012, pedalBaseZ - 0.10, 0.012, 0.14,
            0.022).name = f"{text(name)}.kickPedalPost"
    footboardPivot = K.dynamic(g, f"{text(name)}.kickFootboard", pedalX, 0.016, pedalBaseZ + 0.11)
    footboardPivot.rotation.x = 0.24
    K.box(footboardPivot, chromeMat, 0, 0.008, -0.105, 0.064, 0.010, 0.21).name = f"{text(name)}.kickFootboardPlate"
    kickPedalAnchor = K.anchor(footboardPivot, f"{text(name)}.kickPedal", 0, 0.016, -0.13)

    beaterPivot = K.dynamic(g, f"{text(name)}.kickBeater", pedalX, 0.135, pedalBaseZ - 0.10)
    K.rod(beaterPivot, chromeMat, [0, 0, 0], [0, 0.13, 0], 0.004, 8).name = f"{text(name)}.beaterRod"
    K.egg(beaterPivot, headMat, 0, 0.135, -0.012, 0.020, 0.024, 0.018, 12).name = f"{text(name)}.beaterHead"

    # 2. Snare drum (y = 0.64 exact top surface) on tripod stand
    snareX = -0.14
    snareZ = 0.16
    snareR = 0.175
    snareH = 0.135
    addTripodBase(g, snareX, snareZ, 0.18, 0.20, snareY - snareH - 0.02, f"{text(name)}.snareStand")
    snareBasket = K.dynamic(g, f"{text(name)}.snareBasket", snareX, snareY, snareZ)
    K.cyl(snareBasket, shellMat, 0, -snareH / 2 - 0.004, 0, snareR, snareH, 28).name = f"{text(name)}.snareShell"
    K.cyl(snareBasket, headMat, 0, -0.002, 0, snareR - 0.004, 0.004, 28).name = f"{text(name)}.snareHead"
    K.ring(snareBasket, chromeMat, 0, -0.004, 0, snareR + 0.002, 0.005, 28, 8).name = f"{text(name)}.snareRimTop"
    K.ring(snareBasket, chromeMat, 0, -snareH - 0.002, 0, snareR + 0.002, 0.005, 28,
        8).name = f"{text(name)}.snareRimBot"
    snareStrike = K.anchor(snareBasket, f"{text(name)}.snareStrike", 0, 0, 0)

    # 3. Hi-hat stand & cymbals (y = 0.88 exact strike height)
    hhX = -0.36
    hhZ = 0.06
    hhR = 0.172
    addTripodBase(g, hhX, hhZ, 0.18, 0.22, hiHatY + 0.08, f"{text(name)}.hiHatStand")
    # Hi-hat foot pedal grounded strictly at y = 0
    K.boxOn(g, rubberMat, hhX + 0.02, 0, hhZ + 0.14, 0.075, 0.012, 0.22).name = f"{text(name)}.hiHatPedalBase"
    hhPedalPivot = K.dynamic(g, f"{text(name)}.hiHatPedalPivot", hhX + 0.02, 0.016, hhZ + 0.23)
    hhPedalPivot.rotation.x = 0.16
    K.box(hhPedalPivot, chromeMat, 0, 0.008, -0.095, 0.056, 0.009, 0.19).name = f"{text(name)}.hiHatPedalPlate"
    hiHatPedal = K.anchor(hhPedalPivot, f"{text(name)}.hiHatPedal", 0, 0.015, -0.11)

    # Bottom fixed hi-hat cymbal (inverted closed lathe) & top animated hi-hat cymbal
    hhBot = buildClosedCymbal(K, g, cymbalMat, hhR, 0.042, 0.018, 0.0024)
    hhBot.position.set(hhX, hiHatY - 0.012, hhZ)
    hhBot.rotation.x = PI
    hhBot.name = f"{text(name)}.hiHatBottom"

    hhTopPivot = K.dynamic(g, f"{text(name)}.hiHatTopPivot", hhX, hiHatY + 0.012, hhZ)
    buildClosedCymbal(K, hhTopPivot, cymbalMat, hhR, 0.042, 0.018, 0.0024).name = f"{text(name)}.hiHatTop"
    hiHatStrike = K.anchor(g, f"{text(name)}.hiHatStrike", hhX + 0.075, hiHatY, hhZ + 0.065)

    # 4. Ride cymbal (y = 1.04 exact strike height) on tripod boom stand with damped wobble
    rideBaseX = 0.44
    rideBaseZ = -0.22
    addTripodBase(g, rideBaseX, rideBaseZ, 0.20, 0.24, 0.92, f"{text(name)}.rideStand")
    rideCx = 0.34
    rideCz = -0.04
    rideR = 0.245
    K.rod(g, chromeMat, [rideBaseX + 0.08, 0.84, rideBaseZ - 0.12], [rideCx, rideY + 0.025, rideCz], 0.007,
        10).name = f"{text(name)}.rideBoom"
    K.egg(g, rubberMat, rideBaseX + 0.08, 0.84, rideBaseZ - 0.12, 0.018, 0.018, 0.018,
        10).name = f"{text(name)}.rideCounterweight"

    ridePivot = K.dynamic(g, f"{text(name)}.ridePivot", rideCx, rideY + 0.015, rideCz)
    ridePivot.rotation.x = 0.12  # gently angled toward drummer
    buildClosedCymbal(K, ridePivot, cymbalMat, rideR, 0.058, 0.028, 0.0028).name = f"{text(name)}.rideCymbal"
    rideStrike = K.anchor(g, f"{text(name)}.rideStrike", rideCx - 0.08, rideY, rideCz + 0.09)

    # 5. Floor tom (y = 0.62 exact top head surface) on 3 splayed steel legs grounded at y = 0
    tomX = 0.36
    tomZ = 0.20
    tomR = 0.180
    tomH = 0.34
    tomGroup = K.dynamic(g, f"{text(name)}.floorTom", tomX, tomY, tomZ)
    K.cyl(tomGroup, shellMat, 0, -tomH / 2 - 0.004, 0, tomR, tomH, 28).name = f"{text(name)}.tomShell"
    K.cyl(tomGroup, headMat, 0, -0.002, 0, tomR - 0.004, 0.004, 28).name = f"{text(name)}.tomHead"
    K.ring(tomGroup, chromeMat, 0, -0.004, 0, tomR + 0.002, 0.005, 28, 8).name = f"{text(name)}.tomRimTop"
    K.ring(tomGroup, chromeMat, 0, -tomH - 0.002, 0, tomR + 0.002, 0.005, 28, 8).name = f"{text(name)}.tomRimBot"
    for i in range(3):
        a = i * TAU / 3 + 0.4
        fx = tomX + math.cos(a) * (tomR + 0.045)
        fz = tomZ + math.sin(a) * (tomR + 0.045)
        K.cylOn(g, rubberMat, fx, 0, fz, 0.013, 0.012, 10).name = f"{text(name)}.tomFoot.{i}"
        K.rod(g, chromeMat, [fx, 0.01, fz], [tomX + math.cos(a) * (tomR + 0.012), tomY - tomH * 0.55,
            tomZ + math.sin(a) * (tomR + 0.012)], 0.0055, 8).name = f"{text(name)}.tomLeg.{i}"
    tomStrike = K.anchor(tomGroup, f"{text(name)}.tomStrike", 0, 0, 0)

    # Pure mechanical setters
    hiHatOpenU = 0
    hiHatHitU = 0

    def updateHiHat():
        hhTopPivot.position.y = hiHatY + 0.004 + 0.024 * hiHatOpenU
        hhPedalPivot.rotation.x = 0.06 + 0.16 * hiHatOpenU
        hhTopPivot.rotation.x = 0.06 * hiHatHitU
        hhTopPivot.rotation.z = -0.05 * hiHatHitU

    def hitKick(u, *_):
        if not is_number(u) or not is_finite(u):
            raise RangeError("hitKick: u must be finite")
        c = clamp(u, 0, 1)
        footboardPivot.rotation.x = 0.24 - 0.18 * c
        beaterPivot.rotation.x = -0.55 * (1 - c) + 0.12 * c

    def hitSnare(u, *_):
        if not is_number(u) or not is_finite(u):
            raise RangeError("hitSnare: u must be finite")
        c = clamp(u, 0, 1)
        snareBasket.position.y = snareY - 0.004 * c

    def setHiHatOpen(u, *_):
        nonlocal hiHatOpenU
        if not is_number(u) or not is_finite(u):
            raise RangeError("setHiHatOpen: u must be finite")
        hiHatOpenU = clamp(u, 0, 1)
        updateHiHat()

    def hitHiHat(u, *_):
        nonlocal hiHatHitU
        if not is_number(u) or not is_finite(u):
            raise RangeError("hitHiHat: u must be finite")
        hiHatHitU = clamp(u, 0, 1)
        updateHiHat()

    def hitRide(u, phase=undefined, *_):
        if phase is undefined:
            phase = 0
        if not is_number(u) or not is_finite(u):
            raise RangeError("hitRide: u must be finite")
        if not is_number(phase) or not is_finite(phase):
            raise RangeError("hitRide: phase must be finite")
        c = clamp(u, 0, 1)
        # Damped cymbal wobble around natural 0.12 rad forward rest angle
        ridePivot.rotation.x = 0.12 + 0.18 * c * math.cos(phase)
        ridePivot.rotation.z = -0.14 * c * math.sin(phase * 0.85 + 0.4)

    def hitTom(u, *_):
        if not is_number(u) or not is_finite(u):
            raise RangeError("hitTom: u must be finite")
        c = clamp(u, 0, 1)
        tomGroup.position.y = tomY - 0.004 * c

    hitKick(0)
    updateHiHat()

    solids = [solidSpan("bassDrum", kickX - kickR, kickX + kickR, 0, kickY + kickR, kickZ - kickD / 2,
        kickZ + kickD / 2), solidSpan("snare", snareX - snareR, snareX + snareR, 0, snareY, snareZ - snareR,
        snareZ + snareR), solidSpan("hiHat", hhX - hhR, hhX + hhR, 0, hiHatY + 0.06, hhZ - hhR, hhZ + hhR),
        solidSpan("ride", rideCx - rideR, rideCx + rideR, 0, rideY + 0.05, rideCz - rideR, rideCz + rideR),
        solidSpan("floorTom", tomX - tomR, tomX + tomR, 0, tomY, tomZ - tomR, tomZ + tomR)]

    tagFurniture(g, Obj(id=name, kind="drum_kit", solids=solids))
    throneSpot = K.anchor(g, f"{text(name)}.throneSpot", 0, 0, 0.58)

    # Rest-frame kit-local coordinates for frame-pure seek-invariant pose evaluation
    g.updateMatrixWorld(True)
    gInv = THREE.Matrix4().copy(g.matrixWorld).invert()
    def restLocalOf(obj):
        p = obj.getWorldPosition(THREE.Vector3()).applyMatrix4(gInv)
        return [p.x, p.y, p.z]
    restAnchors = Obj(snareStrike=[snareX, snareY, snareZ], hiHatStrike=[hhX + 0.075, hiHatY, hhZ + 0.065],
        rideStrike=[rideCx - 0.08, rideY, rideCz + 0.09], tomStrike=[tomX, tomY, tomZ],
        kickPedal=restLocalOf(kickPedalAnchor), hiHatPedal=restLocalOf(hiHatPedal))

    return expose(g, Obj(hitKick=hitKick, hitSnare=hitSnare, setHiHatOpen=setHiHatOpen, hitHiHat=hitHiHat,
        hitRide=hitRide, hitTom=hitTom), Obj(snareStrike=snareStrike, hiHatStrike=hiHatStrike, rideStrike=rideStrike,
        tomStrike=tomStrike, kickPedal=kickPedalAnchor, hiHatPedal=hiHatPedal, throneSpot=throneSpot),
        Obj(snareY=snareY, hiHatY=hiHatY, rideY=rideY, tomY=tomY, restAnchors=restAnchors))

# ── 4. Drum Throne ──────────────────────────────────────────────────────────
def createDrumThrone(K=undefined, parent=undefined, opts=undefined, *_):
    """Round padded leather drum throne on a chrome tripod base (`seatY = 0.50`)."""
    if opts is undefined:
        opts = Obj()
    assertPlacementOpts(opts, "createDrumThrone")
    seatY, radius = fields(opts, seatY=0.50, radius=0.165)
    assertFiniteRange(seatY, 0.42, 0.66, "createDrumThrone.seatY")
    assertFiniteRange(radius, 0.13, 0.22, "createDrumThrone.radius")

    name = uid("DrumThrone", opts.name)
    m = K.m
    materials = default(opts.materials, Obj())
    cushionMat = m.leather if nil(materials.cushion) else materials.cushion
    chromeMat = m.chrome if nil(materials.chrome) else materials.chrome
    rubberMat = m.castIron if nil(materials.rubber) else materials.rubber

    g = seat(K.anchor(parent, name), opts)
    padH = 0.085
    padBot = seatY - padH

    # Tripod legs grounded strictly at y = 0
    legR = 0.24
    hubY = 0.18
    for i in range(3):
        a = i * TAU / 3 + PI / 2
        fx = math.cos(a) * legR
        fz = math.sin(a) * legR
        K.cylOn(g, rubberMat, fx, 0, fz, 0.017, 0.016, 12).name = f"{text(name)}.foot.{i}"
        K.rod(g, chromeMat, [fx, 0.014, fz], [0, hubY, 0], 0.009, 10).name = f"{text(name)}.leg.{i}"
        K.rod(g, chromeMat, [fx * 0.52, hubY * 0.48, fz * 0.52], [0, 0.09, 0], 0.006,
            8).name = f"{text(name)}.brace.{i}"
    K.cylOn(g, rubberMat, 0, 0.08, 0, 0.022, 0.12, 14).name = f"{text(name)}.hub"
    K.cylOn(g, chromeMat, 0, 0.18, 0, 0.014, padBot - 0.18, 16).name = f"{text(name)}.spindle"

    # Round leather cushion closed on axis with top strictly at seatY
    K.lathe(g, cushionMat, [[0, padBot], [radius * 0.94, padBot], [radius, padBot + 0.015], [radius, seatY - 0.016],
        [radius * 0.92, seatY - 0.003], [radius * 0.72, seatY], [0, seatY]], 0, 0, 0, 28).name = f"{text(name)}.seat"

    solids = [solidSpan("base", -legR, legR, 0, padBot, -legR, legR), solidSpan("seat", -radius, radius, padBot, seatY,
        -radius, radius)]

    seatAnchor = K.anchor(g, f"{text(name)}.seatAnchor", 0, seatY, 0)
    tagFurniture(g, Obj(id=name, kind="chair", seatY=seatY, solids=solids))
    return expose(g, Obj(), Obj(seatAnchor=seatAnchor), Obj(seatY=seatY, radius=radius))

# ── 5. Drumstick / Jazz Brush ───────────────────────────────────────────────
def createDrumstick(K=undefined, parent=undefined, opts=undefined, *_):
    """Tapered hickory drumstick (`variant = 'stick'`) or retractable wire jazz brush
    (`variant = 'brush'`). When `held: true`, origin `(0, 0, 0)` sits at the ergonomic
    grip fulcrum and the stick extends along local `+Z` toward `anchors.tip`.
    """
    if opts is undefined:
        opts = Obj()
    assertPlacementOpts(opts, "createDrumstick")
    variant, length, held = fields(opts, variant="stick", length=0.406, held=False)
    assertEnum(variant, ["stick", "brush"], "createDrumstick.variant")
    assertFiniteRange(length, 0.30, 0.48, "createDrumstick.length")

    name = uid("JazzBrush" if variant == "brush" else "Drumstick", opts.name)
    m = K.m
    materials = default(opts.materials, Obj())
    woodMat = m.oak if nil(materials.wood) else materials.wood
    handleMat = m.castIron if nil(materials.handle) else materials.handle
    wireMat = m.steel if nil(materials.wire) else materials.wire

    g = K.dynamic(None, name) if held else K.anchor(None, name)
    buttZ = -length * 0.31  # grip fulcrum at z = 0
    tipZ = length + buttZ

    if variant == "stick":
        # Closed lathe along +Y, then rotated +PI/2 around X so +Y maps to +Z.
        neckStart = tipZ - 0.115
        neckEnd = tipZ - 0.018
        profile = [[0, buttZ], [0.0055, buttZ + 0.003], [0.0074, buttZ + 0.012], [0.0074, neckStart], [0.0036, neckEnd],
            [0.0056, tipZ - 0.008], [0.0044, tipZ - 0.002], [0, tipZ]]
        shaft = K.lathe(g, woodMat, profile, 0, 0, 0, 16)
        shaft.rotation.x = PI / 2
        shaft.name = f"{text(name)}.shaft"
    else:
        # Jazz brush: rubber handle + closed wire bristle fan (each wire diameter 1.8 mm >= 1.5 mm)
        handleEnd = tipZ - 0.125
        handleLen = handleEnd - buttZ
        handle = K.cyl(g, handleMat, 0, 0, buttZ + handleLen / 2, 0.0075, handleLen, 16)
        handle.rotation.x = PI / 2
        handle.name = f"{text(name)}.handle"
        ferrule = K.cyl(g, wireMat, 0, 0, handleEnd + 0.006, 0.0065, 0.014, 14)
        ferrule.rotation.x = PI / 2
        ferrule.name = f"{text(name)}.ferrule"
        strands = 9
        for i in range(strands):
            f = div(i, strands - 1) * 2 - 1
            spreadX = f * 0.044
            spreadY = (abs(f) - 0.5) * 0.004
            K.rod(g, wireMat, [f * 0.004, 0, handleEnd + 0.01], [spreadX, spreadY, tipZ], 0.0009,
                6).name = f"{text(name)}.bristle.{i}"

    grip = gripAnchor(K, g, f"{text(name)}.grip", 0, 0, 0, "handle_grip")
    tip = K.anchor(g, f"{text(name)}.tip", 0, 0, tipZ)

    originY = 0 if held else groundGroupToFloor(g)
    if parent:
        parent.add(g)
    seat(g, opts)
    if held:
        markNoBake(g)
    tagProp(g, Obj(id=name, instrument=True, held=held, dynamic=held))

    return expose(g, Obj(), Obj(grip=grip, tip=tip), Obj(variant=variant, length=length, buttZ=buttZ, tipZ=tipZ,
        tipOffset=tipZ, originY=originY))

# ── 6. Brass Horn (Trumpet & Alto Saxophone) ────────────────────────────────
def createBrassHorn(K, parent, opts=undefined, *_):
    """Brass horn (`kind = 'trumpet' | 'alto_sax'`) with sculpted closed-manifold flared bell,
    coiled tubing, and 3 animated valves/keys (`api.pressValve(i, u)`).
    When `held: true`, origin `(0, 0, 0)` sits cleanly at `anchors.mouthpiece`.
    """
    if opts is undefined:
        opts = Obj()
    assertPlacementOpts(opts, "createBrassHorn")
    kind, held = fields(opts, kind="trumpet", held=False)
    assertEnum(kind, ["trumpet", "alto_sax"], "createBrassHorn.kind")

    name = uid("AltoSaxophone" if kind == "alto_sax" else "Trumpet", opts.name)
    m = K.m
    materials = default(opts.materials, Obj())
    brassMat = m.brass if nil(materials.brass) else materials.brass
    accentMat = m.gold if nil(materials.accent) else materials.accent
    pearlMat = m.porcelain if nil(materials.pearl) else materials.pearl
    mouthMat = (m.recess if kind == "alto_sax" else m.chrome) if nil(materials.mouthpiece) else materials.mouthpiece

    g = K.dynamic(None, name) if held else K.anchor(None, name)
    valves = []
    leftGrip = undefined
    rightGrip = undefined
    mouthpiece = undefined

    if kind == "trumpet":
        # Mouthpiece cup & shank with rim center at (0, 0, 0), pointing along +Z
        mp = K.lathe(g, mouthMat, [[0.0085, 0], [0.0135, 0], [0.0135, 0.004], [0.010, 0.016], [0.0058, 0.032], [0.0052,
            0.068], [0, 0.068], [0, 0.022], [0.0085, 0.004], [0.0085, 0]], 0, 0, 0, 20)
        mp.rotation.x = PI / 2
        mp.name = f"{text(name)}.mouthpiece"

        # Main leadpipe + tuning slide U-bend + lower return into valve cluster
        K.pipe(g, brassMat, [[0, 0, 0.060], [0, 0, 0.22], [0, -0.004, 0.34], [0, -0.024, 0.385], [0, -0.048, 0.35], [0,
            -0.052, 0.24], [0, -0.052, 0.14], [0, -0.030, 0.11], [0, -0.006, 0.14], [0, 0.018, 0.22], [0, 0.022, 0.34]],
            0.0062, 10, False, 48).name = f"{text(name)}.tubing"

        # Sculpted closed-manifold flared brass bell (wall thickness >= 0.0022 m)
        bellWall = 0.0024
        bellProfile = [[0.0062, 0.0], [0.0085, 0.045], [0.0145, 0.085], [0.0260, 0.115], [0.0450, 0.138], [0.0620,
            0.150], [0.0620, 0.152], [0.0595, 0.152], [0.0425, 0.138], [0.0235, 0.115], [0.0120, 0.085], [0.0060,
            0.045], [0.0038, 0.0], [0.0062, 0.0]]
        bell = K.lathe(g, brassMat, bellProfile, 0, 0.022, 0.335, 32)
        bell.rotation.x = PI / 2
        bell.name = f"{text(name)}.bell"

        # 3 piston valve casings & animated valve plungers
        valveZs = [0.210, 0.232, 0.254]
        for i in range(3):
            vz = valveZs[i]
            K.cyl(g, brassMat, 0, -0.022, vz, 0.0095, 0.082, 16).name = f"{text(name)}.valveCasing.{i}"
            cap = K.dynamic(g, f"{text(name)}.valvePlunger.{i}", 0, 0.034, vz)
            K.cyl(cap, accentMat, 0, -0.008, 0, 0.004, 0.026, 12).name = f"{text(name)}.valveStem.{i}"
            K.cyl(cap, pearlMat, 0, 0.006, 0, 0.0085, 0.006, 16).name = f"{text(name)}.valveButton.{i}"
            valves.append(Obj(node=cap, restY=0.034, travel=0.014, axis="y"))

        # Finger ring on 3rd valve slide & pinky hook
        K.ring(g, brassMat, 0.016, -0.022, 0.254, 0.012, 0.0022, 18, 8).name = f"{text(name)}.leftFingerRing"
        mouthpiece = K.anchor(g, f"{text(name)}.mouthpieceAnchor", 0, 0, 0)
        leftGrip = gripAnchor(K, g, f"{text(name)}.leftGrip", 0.016, -0.024, 0.232, "handle_grip")
        rightGrip = gripAnchor(K, g, f"{text(name)}.rightGrip", -0.012, 0.044, 0.232, "type_hover")
    else:
        # Alto saxophone: mouthpiece at (0, 0, 0), swan neck curving forward & down to body + U-bow + flared bell
        mp = K.lathe(g, mouthMat, [[0, 0], [0.009, 0.004], [0.011, 0.022], [0.010, 0.056], [0, 0.056]], 0, 0, 0, 16)
        mp.rotation.x = PI / 2
        mp.name = f"{text(name)}.mouthpiece"

        # Curved neck + conical main body + bottom U-bow up toward bell
        K.pipe(g, brassMat, [[0, 0, 0.050], [0, 0.008, 0.115], [0, -0.028, 0.158], [0, -0.095, 0.165]], 0.0095, 12,
            False, 20).name = f"{text(name)}.neck"

        # Tapered conical body tube
        K.cyl(g, brassMat, 0, -0.275, 0.165, 0.024, 0.37, 20, 0.012).name = f"{text(name)}.bodyTube"

        # Bottom U-bow sweeping forward and upward to the bell base
        K.pipe(g, brassMat, [[0, -0.455, 0.165], [0, -0.505, 0.195], [0, -0.510, 0.245], [0, -0.465, 0.278], [0, -0.370,
            0.285]], 0.025, 16, False, 28).name = f"{text(name)}.bow"

        # Sculpted closed-manifold flared bell opening upward & slightly forward
        bellProfile = [[0.025, 0.0], [0.028, 0.045], [0.035, 0.090], [0.048, 0.130], [0.064, 0.158], [0.066, 0.162],
            [0.062, 0.162], [0.045, 0.130], [0.032, 0.090], [0.025, 0.045], [0.022, 0.0], [0.025, 0.0]]
        bell = K.lathe(g, brassMat, bellProfile, 0, -0.372, 0.285, 32)
        bell.rotation.x = 0.22
        bell.name = f"{text(name)}.bell"

        # Brace connecting body tube to bell
        K.rod(g, accentMat, [0, -0.31, 0.185], [0, -0.31, 0.272], 0.0045, 8).name = f"{text(name)}.bellBrace"

        # 3 animated key touchpieces + pearl cups along front of body tube
        keyYs = [-0.155, -0.215, -0.325]
        for i in range(3):
            ky = keyYs[i]
            keyPivot = K.dynamic(g, f"{text(name)}.key.{i}", 0, ky, 0.196)
            K.cyl(keyPivot, accentMat, 0, 0, 0, 0.011, 0.008, 16).rotation.x = PI / 2
            pearl = K.cyl(keyPivot, pearlMat, 0, 0, 0.005, 0.0085, 0.004, 16)
            pearl.rotation.x = PI / 2
            pearl.name = f"{text(name)}.keyPearl.{i}"
            valves.append(Obj(node=keyPivot, restZ=0.196, travel=0.010, axis="z"))

        mouthpiece = K.anchor(g, f"{text(name)}.mouthpieceAnchor", 0, 0, 0)
        leftGrip = gripAnchor(K, g, f"{text(name)}.leftGrip", 0.024, -0.175, 0.168, "handle_grip")
        rightGrip = gripAnchor(K, g, f"{text(name)}.rightGrip", -0.024, -0.335, 0.175, "handle_grip")

    def pressValve(i, u, *_):
        if not is_integer(i) or i < 0 or i >= 3:
            raise RangeError(f"pressValve: valve index must be an integer in [0, 2] (got {text(i)})")
        if not is_number(u) or not is_finite(u):
            raise RangeError(f"pressValve: u must be finite (got {text(u)})")
        c = clamp(u, 0, 1)
        v = valves[i]
        if v.axis == "y":
            v.node.position.y = v.restY - v.travel * c
        else:
            v.node.position.z = v.restZ - v.travel * c
        return c

    originY = 0 if held else groundGroupToFloor(g)
    if parent:
        parent.add(g)
    seat(g, opts)
    if held:
        markNoBake(g)
    tagProp(g, Obj(id=name, instrument=True, held=held, dynamic=held))

    return expose(g, Obj(pressValve=pressValve), Obj(mouthpiece=mouthpiece, leftGrip=leftGrip, rightGrip=rightGrip),
        Obj(kind=kind, valveCount=3, originY=originY))

def createTrumpet(K, parent, opts=undefined):
    """Trumpet convenience alias for `createBrassHorn(K, parent, { ...opts, kind: 'trumpet' })`."""
    if opts is undefined:
        opts = Obj()
    return createBrassHorn(K, parent, merge(opts, kind="trumpet"))

def createSaxophone(K, parent, opts=undefined):
    """Alto saxophone convenience alias for `createBrassHorn(K, parent, { ...opts, kind: 'alto_sax' })`."""
    if opts is undefined:
        opts = Obj()
    return createBrassHorn(K, parent, merge(opts, kind="alto_sax"))

# ── 7. Bowed String Instruments (Violin & Cello) ────────────────────────────
def bowedOutline(upperW, waistW, lowerW, halfLen):
    s = THREE.Shape()
    s.moveTo(0, halfLen)
    side = [[upperW * 0.56, halfLen * 1.02, upperW, halfLen * 0.80, upperW, halfLen * 0.52], [upperW, halfLen * 0.32,
        waistW * 1.12, halfLen * 0.24, waistW, halfLen * 0.04], [waistW * 0.96, -halfLen * 0.16, lowerW * 1.02,
        -halfLen * 0.24, lowerW, -halfLen * 0.54], [lowerW, -halfLen * 0.88, lowerW * 0.62, -halfLen * 1.02, 0,
        -halfLen]]
    for seg in side:
        s.bezierCurveTo(*seg)
    for i in range(len(side) - 1, -1, -1):
        a, b, c, d = take(side[i], 4)
        prev = at(side, i - 1)
        s.bezierCurveTo(-c, d, -a, b, -prev[4] if truthy(prev) else 0, at(prev, 5) if truthy(prev) else halfLen)
    s.closePath()
    return s

def createBowedString(K, parent, opts=undefined, *_):
    """Bowed string instrument (`kind = 'violin' | 'cello'`) matching the `strings.js`
    contract: neck along +Y, soundboard facing +Z, 4 strings with `api.stringPoint(index, u, out)`
    (`RangeError` on out-of-range index or u outside `[0, 1]`), carved figure-8 body, f-holes,
    curved bridge, fingerboard, and `chinrest` (violin) / `endpin` (cello) anchor.

    String ordering (index 0..3):
    - Violin: `['G', 'D', 'A', 'E']` from -X to +X
    - Cello:  `['C', 'G', 'D', 'A']` from -X to +X
    """
    if opts is undefined:
        opts = Obj()
    assertPlacementOpts(opts, "createBowedString")
    kind, held = fields(opts, kind="violin", held=False)
    assertEnum(kind, ["violin", "cello"], "createBowedString.kind")

    isCello = kind == "cello"
    name = uid("Cello" if isCello else "Violin", opts.name)
    m = K.m
    materials = default(opts.materials, Obj())
    maple = m.walnut if nil(materials.side) else materials.side
    spruce = m.oak if nil(materials.top) else materials.top
    binding = m.brass if nil(materials.binding) else materials.binding
    ebony = m.recess if nil(materials.board) else materials.board
    wire = m.steel if nil(materials.wire) else materials.wire

    g = K.dynamic(None, name) if held else K.anchor(None, name)

    # Dimensional spec (1:1 metres)
    spec = Obj(halfLen=0.378, upperW=0.172, waistW=0.118, lowerW=0.220, ribDepth=0.116, bridgeY=-0.045, bridgeH=0.082,
        bridgeSpan=0.048, nutY=0.655, nutSpan=0.022, fingerboardEnd=0.105, boardWBot=0.056, boardWTop=0.032,
        stringR=0.0011, endpinLength=0.715, stringNames=["C", "G", "D", "A"]) if isCello else Obj(halfLen=0.178,
        upperW=0.084, waistW=0.056, lowerW=0.104, ribDepth=0.036, bridgeY=-0.020, bridgeH=0.030, bridgeSpan=0.033,
        nutY=0.305, nutSpan=0.016, fingerboardEnd=0.052, boardWBot=0.040, boardWTop=0.024, stringR=0.00085,
        endpinLength=0, stringNames=["G", "D", "A", "E"])

    faceZ = spec.ribDepth / 2
    bodyShape = bowedOutline(spec.upperW, spec.waistW, spec.lowerW, spec.halfLen)
    K.carve(g, maple, bodyShape, spec.ribDepth, 0.005 if isCello else 0.003, 0, 0, -faceZ).name = f"{text(name)}.body"
    K.carve(g, binding, bodyShape, 0.004, 0.0015, 0, 0, faceZ + 0.002).name = f"{text(name)}.binding"
    topPlate = K.carve(g, spruce, bodyShape, 0.004, 0.002, 0, 0, faceZ + 0.006)
    topPlate.scale.set(0.975, 0.985, 1)
    topPlate.name = f"{text(name)}.soundboard"

    # F-holes (closed relief pipes & eyelets on soundboard, zero open planes)
    fZ = faceZ + 0.012
    for sx in [-1, 1]:
        fx = sx * spec.waistW * 0.72
        fScale = 1.0 if isCello else 0.48
        path = [[fx + sx * 0.010 * fScale, 0.055 * fScale, fZ], [fx - sx * 0.002 * fScale, 0.042 * fScale, fZ], [fx,
            -0.015 * fScale, fZ], [fx + sx * 0.014 * fScale, -0.068 * fScale, fZ], [fx + sx * 0.003 * fScale,
            -0.080 * fScale, fZ]]
        K.pipe(g, ebony, path, max(0.0018, 0.0042 * fScale), 7).name = f"{text(name)}.fHole"
        for pt in [path[0], path[len(path) - 1]]:
            K.egg(g, ebony, pt[0], pt[1], pt[2], 0.008 * fScale, 0.008 * fScale, 0.003,
                10).name = f"{text(name)}.fHoleEye"

    # Neck, sloping ebony fingerboard, nut & scroll pegbox
    boardSlope = 0.042 if isCello else 0.028
    boardBaseZ = faceZ + (0.064 if isCello else 0.026)
    def boardDepth(y):
        return boardBaseZ - boardSlope * (y - spec.fingerboardEnd)

    neckLen = spec.nutY - spec.halfLen * 0.88
    neckMidY = spec.halfLen * 0.88 + neckLen / 2
    neck = K.cyl(g, maple, 0, neckMidY, boardDepth(neckMidY) - (0.028 if isCello else 0.014),
        0.022 if isCello else 0.012, neckLen, 18, 0.017 if isCello else 0.010)
    neck.rotation.x = -math.atan(boardSlope)
    neck.name = f"{text(name)}.neck"

    boardShape = THREE.Shape()
    boardShape.moveTo(-spec.boardWBot / 2, spec.fingerboardEnd)
    boardShape.lineTo(-spec.boardWTop / 2, spec.nutY)
    boardShape.lineTo(spec.boardWTop / 2, spec.nutY)
    boardShape.lineTo(spec.boardWBot / 2, spec.fingerboardEnd)
    boardShape.closePath()
    fingerboard = K.carve(g, ebony, boardShape, 0.014 if isCello else 0.007, 0.0015, 0, 0,
        boardDepth(0) - (0.015 if isCello else 0.008))
    fingerboard.rotation.x = -math.atan(boardSlope)
    fingerboard.name = f"{text(name)}.fingerboard"

    # Nut
    K.box(g, ebony, 0, spec.nutY, boardDepth(spec.nutY), spec.boardWTop + 0.003, 0.005,
        0.006).name = f"{text(name)}.nut"

    # Pegbox, scroll volute & 4 tuning pegs
    scroll = K.group(g, 0, spec.nutY, boardDepth(spec.nutY) - (0.016 if isCello else 0.009))
    scroll.rotation.x = -0.26
    sScale = 0.72 if isCello else 0.36
    K.roundedBox(scroll, maple, 0, 0.08 * sScale, -0.008 * sScale, 0.044 * sScale, 0.16 * sScale, 0.036 * sScale,
        Obj(radius=0.003, segments=2)).name = f"{text(name)}.pegbox"
    K.egg(scroll, maple, 0, 0.175 * sScale, 0, 0.028 * sScale, 0.036 * sScale, 0.036 * sScale,
        14).name = f"{text(name)}.scroll"
    for i in range(4):
        sx = -1 if i % 2 == 0 else 1
        py = (0.030 + i * 0.032) * sScale
        K.rod(scroll, ebony, [-0.022 * sScale, py, 0], [sx * 0.056 * sScale, py, 0], max(0.002, 0.005 * sScale),
            8).name = f"{text(name)}.peg.{i}"
        K.egg(scroll, ebony, sx * 0.062 * sScale, py, 0, 0.007 * sScale, 0.014 * sScale, 0.009 * sScale,
            10).name = f"{text(name)}.pegHead.{i}"

    # Arched maple bridge
    bridgeBaseZ = faceZ + 0.010
    bridgeTopZ = bridgeBaseZ + spec.bridgeH
    bridgeShape = THREE.Shape()
    bw = spec.bridgeSpan * 0.78
    bridgeShape.moveTo(-bw, 0)
    bridgeShape.lineTo(-bw * 0.85, spec.bridgeH * 0.86)
    bridgeShape.quadraticCurveTo(0, spec.bridgeH * 1.12, bw * 0.85, spec.bridgeH * 0.86)
    bridgeShape.lineTo(bw, 0)
    bridgeShape.closePath()
    bridge = K.carve(g, spruce, bridgeShape, 0.010 if isCello else 0.0045, 0.001, 0, spec.bridgeY, bridgeBaseZ)
    bridge.rotation.x = PI / 2
    bridge.name = f"{text(name)}.bridge"

    # Tailpiece
    tailBotY = -spec.halfLen * 0.90
    tailTopY = spec.bridgeY - (0.105 if isCello else 0.055)
    tailShape = THREE.Shape()
    tailShape.moveTo(-spec.bridgeSpan * 0.58, tailTopY)
    tailShape.lineTo(spec.bridgeSpan * 0.58, tailTopY)
    tailShape.lineTo(spec.bridgeSpan * 0.25, tailBotY)
    tailShape.lineTo(-spec.bridgeSpan * 0.25, tailBotY)
    tailShape.closePath()
    K.carve(g, ebony, tailShape, 0.012 if isCello else 0.006, 0.0015, 0, 0, faceZ + (0.022 if isCello
        else 0.012)).name = f"{text(name)}.tailpiece"

    # 4 strings with bridge arch curvature (closed cylinders >= 1.7 mm diameter)
    strings = []
    for i in range(4):
        f = (i - 1.5) / 1.5  # -1, -1/3, +1/3, +1
        bx = f * (spec.bridgeSpan * 0.5)
        nx = f * (spec.nutSpan * 0.5)
        archDrop = (0.012 if isCello else 0.005) * f * f
        start = [bx, spec.bridgeY, bridgeTopZ - archDrop + spec.stringR]
        stop = [nx, spec.nutY, boardDepth(spec.nutY) + 0.004 + spec.stringR]
        # Afterlength from tailpiece to bridge
        K.rod(g, wire, [bx * 0.82, tailTopY, faceZ + (0.036 if isCello else 0.018)], start, spec.stringR,
            6).name = f"{text(name)}.afterString.{i}"
        # Playable string segment (bridge u = 0 to nut u = 1)
        strings.append(Obj(start=THREE.Vector3(*start), stop=THREE.Vector3(*stop)))
        K.rod(g, wire, start, stop, spec.stringR, 6).name = f"String {i + 1}"

    # Chinrest (violin) or Endpin (cello)
    anchors = Obj(fingerboard=fingerboard, bridge=bridge, scroll=scroll)
    if isCello:
        K.cyl(g, ebony, 0, -spec.halfLen - 0.010, 0, 0.018, 0.028, 14).name = f"{text(name)}.endpinCollar"
        K.rod(g, wire, [0, -spec.halfLen - 0.015, 0], [0, -spec.endpinLength + 0.006, 0], 0.005,
            10).name = f"{text(name)}.endpinRod"
        K.egg(g, ebony, 0, -spec.endpinLength + 0.008, 0, 0.010, 0.008, 0.010, 10).name = f"{text(name)}.endpinTip"
        anchors.endpin = K.anchor(g, f"{text(name)}.endpin", 0, -spec.endpinLength, 0)
    else:
        # Ebony chinrest cup on lower-left bout (-X when looking at soundboard)
        crX = -0.052
        crY = -0.132
        crZ = faceZ + 0.022
        K.egg(g, ebony, crX, crY, crZ, 0.044, 0.032, 0.008, 16).name = f"{text(name)}.chinrest"
        K.rod(g, binding, [crX - 0.015, -spec.halfLen + 0.01, -faceZ], [crX - 0.015, crY, crZ], 0.0022,
            8).name = f"{text(name)}.chinrestClamp"
        anchors.chinrest = K.anchor(g, f"{text(name)}.chinrestAnchor", crX, crY, crZ + 0.008)

    originY = 0 if held else groundGroupToFloor(g)
    if parent:
        parent.add(g)
    seat(g, opts)
    if held:
        markNoBake(g)
    tagProp(g, Obj(id=name, instrument=True, held=held, dynamic=held))

    def stringPoint(index, u, out=undefined, *_):
        if out is undefined:
            out = THREE.Vector3()
        if not is_integer(index) or index < 0 or index >= len(strings):
            raise RangeError(f"stringPoint: string index must be in [0, {len(strings) - 1}] (got {text(index)})")
        if not is_number(u) or not is_finite(u) or u < 0 or u > 1:
            raise RangeError(f"stringPoint: u must be finite in [0, 1] (got {text(u)})")
        src = strings[index]
        start, stop = src.start, src.stop
        out.lerpVectors(start, stop, u)
        out.y += originY
        return out

    return expose(g, Obj(stringPoint=stringPoint, boardDepth=lambda y, *_: boardDepth(y - originY)), anchors,
        Obj(kind=kind, stringCount=4, stringNames=freeze_data([*spec.stringNames]), bridgeY=spec.bridgeY + originY,
        nutY=spec.nutY + originY, fingerboardEnd=spec.fingerboardEnd + originY, endpinLength=spec.endpinLength,
        originY=originY))

def createViolin(K, parent, opts=undefined):
    """Violin convenience alias for `createBowedString(K, parent, { ...opts, kind: 'violin' })`."""
    if opts is undefined:
        opts = Obj()
    return createBowedString(K, parent, merge(opts, kind="violin"))

def createCello(K, parent, opts=undefined):
    """Cello convenience alias for `createBowedString(K, parent, { ...opts, kind: 'cello' })`."""
    if opts is undefined:
        opts = Obj()
    return createBowedString(K, parent, merge(opts, kind="cello"))

# ── 8. Violin / Cello Bow ───────────────────────────────────────────────────
def createBow(K=undefined, parent=undefined, opts=undefined, *_):
    """Pernambuco bow with tapered cambered stick, ebony frog, silver adjuster screw,
    and closed-manifold horsehair ribbon (`>= 0.002 m` thick).
    When `held: true`, origin `(0, 0, 0)` sits at `anchors.frogGrip` and the hair runs along `+Z`.
    `api.hairPoint(u, out)` samples the exact hair ribbon centerline for `u in [0, 1]`.
    """
    if opts is undefined:
        opts = Obj()
    assertPlacementOpts(opts, "createBow")
    kind, held = fields(opts, kind="violin", held=False)
    assertEnum(kind, ["violin", "cello"], "createBow.kind")
    defaultLen = 0.715 if kind == "cello" else 0.745
    length = default(js_length(opts), defaultLen)
    assertFiniteRange(length, 0.55, 0.85, "createBow.length")

    name = uid("CelloBow" if kind == "cello" else "ViolinBow", opts.name)
    m = K.m
    materials = default(opts.materials, Obj())
    stickMat = m.walnut if nil(materials.stick) else materials.stick
    frogMat = m.recess if nil(materials.frog) else materials.frog
    hairMat = m.paper if nil(materials.hair) else materials.hair
    metalMat = m.chrome if nil(materials.metal) else materials.metal

    g = K.dynamic(None, name) if held else K.anchor(None, name)

    buttZ = -0.060
    hairStartZ = 0.025
    hairEndZ = length + buttZ - 0.018
    hairLen = hairEndZ - hairStartZ
    hairY = -0.017
    hairThick = 0.0022  # >= 0.0015 m closed ribbon solid
    hairWidth = 0.012 if kind == "cello" else 0.010

    # Cambered pernambuco stick dipping gently toward mid-bow
    stickPts = [[0, 0.008, buttZ + 0.016], [0, 0.008, 0.04], [0, 0.004, hairStartZ + hairLen * 0.28], [0, 0.001,
        hairStartZ + hairLen * 0.55], [0, 0.003, hairStartZ + hairLen * 0.82], [0, 0.006, hairEndZ + 0.008]]
    K.pipe(g, stickMat, stickPts, 0.0046 if kind == "cello" else 0.0038, 10, False, 30).name = f"{text(name)}.stick"

    # Silver adjuster button at butt
    screw = K.cyl(g, metalMat, 0, 0.008, buttZ + 0.008, 0.0048, 0.018, 12)
    screw.rotation.x = PI / 2
    screw.name = f"{text(name)}.screw"

    # Ebony frog & ferrule
    K.roundedBox(g, frogMat, 0, -0.006, 0.004, 0.013, 0.022, 0.046, Obj(radius=0.0025,
        segments=2)).name = f"{text(name)}.frog"
    K.box(g, metalMat, 0, -0.013, 0.025, 0.0135, 0.008, 0.007).name = f"{text(name)}.ferrule"

    # Bow head / tip plate bridging stick down to hair end
    K.box(g, stickMat, 0, -0.005, hairEndZ + 0.005, 0.010, 0.024, 0.014).name = f"{text(name)}.head"

    # Closed-manifold horsehair ribbon (exact box center at y = hairY, z in [hairStartZ, hairEndZ])
    hairMesh = K.box(g, hairMat, 0, hairY, hairStartZ + hairLen / 2, hairWidth, hairThick, hairLen)
    hairMesh.name = f"{text(name)}.hair"

    frogGrip = gripAnchor(K, g, f"{text(name)}.frogGrip", 0, 0, 0, "writing_pinch")
    tip = K.anchor(g, f"{text(name)}.tip", 0, hairY, hairEndZ)

    originY = 0 if held else groundGroupToFloor(g)
    if parent:
        parent.add(g)
    seat(g, opts)
    if held:
        markNoBake(g)
    tagProp(g, Obj(id=name, instrument=True, held=held, dynamic=held))

    def hairPoint(u, out=undefined, *_):
        if out is undefined:
            out = THREE.Vector3()
        if not is_number(u) or not is_finite(u) or u < 0 or u > 1:
            raise RangeError(f"hairPoint: u must be finite in [0, 1] (got {text(u)})")
        return out.set(0, hairY + originY, hairStartZ + u * hairLen)

    return expose(g, Obj(hairPoint=hairPoint), Obj(frogGrip=frogGrip, tip=tip), Obj(kind=kind, length=length,
        hairLength=hairLen, hairStartZ=hairStartZ, hairEndZ=hairEndZ, hairY=hairY + originY, originY=originY))

# ── 9. Orchestra Music Stand ────────────────────────────────────────────────
def createMusicStand(K=undefined, parent=undefined, opts=undefined, *_):
    """Weighted tripod music stand with telescoping shaft, tilted slotted desk facing +Z,
    and closed-manifold sheet music pages (`>= 0.002 m` thick). Grounded strictly at y = 0.
    """
    if opts is undefined:
        opts = Obj()
    assertPlacementOpts(opts, "createMusicStand")
    height, tiltDeg, withSheet = fields(opts, height=1.08, tiltDeg=32, withSheet=True)
    assertFiniteRange(height, 0.65, 1.55, "createMusicStand.height")
    assertFiniteRange(tiltDeg, 0, 75, "createMusicStand.tiltDeg")

    name = uid("MusicStand", opts.name)
    m = K.m
    materials = default(opts.materials, Obj())
    metalMat = m.castIron if nil(materials.metal) else materials.metal
    brassMat = m.brass if nil(materials.brass) else materials.brass
    paperMat = m.ruledPaper if nil(materials.sheet) else materials.sheet

    g = seat(K.anchor(parent, name), opts)

    # Weighted tripod base resting strictly at y = 0
    legR = 0.25
    hubY = 0.12
    for i in range(3):
        a = i * TAU / 3 + PI / 2
        fx = math.cos(a) * legR
        fz = math.sin(a) * legR
        K.cylOn(g, metalMat, fx, 0, fz, 0.016, 0.014, 12).name = f"{text(name)}.foot.{i}"
        K.rod(g, metalMat, [fx, 0.012, fz], [0, hubY, 0], 0.0085, 8).name = f"{text(name)}.leg.{i}"
    K.cylOn(g, metalMat, 0, 0.05, 0, 0.022, 0.10, 16).name = f"{text(name)}.hub"

    # Telescoping vertical shaft
    midY = min(height - 0.20, 0.68)
    K.cylOn(g, metalMat, 0, 0.14, 0, 0.012, midY - 0.14, 14).name = f"{text(name)}.outerShaft"
    K.cylOn(g, brassMat, 0, midY - 0.015, 0, 0.017, 0.032, 16).name = f"{text(name)}.clutch"
    K.cylOn(g, metalMat, 0, midY, 0, 0.0085, height - midY, 14).name = f"{text(name)}.innerShaft"

    # Tilted slotted desk facing +Z (all closed solid bars, zero open edges)
    desk = K.anchor(g, f"{text(name)}.desk", 0, height, 0)
    desk.rotation.x = -tiltDeg * DEG

    deskW = 0.49
    deskH = 0.34
    deskT = 0.005
    # Top bar, bottom bar, outer stiles, and 4 inner vertical ribs forming 5 decorative slots
    K.box(desk, metalMat, 0, deskH / 2 - 0.022, 0, deskW, 0.044, deskT).name = f"{text(name)}.deskTopBar"
    K.box(desk, metalMat, 0, -deskH / 2 + 0.024, 0, deskW, 0.048, deskT).name = f"{text(name)}.deskBotBar"
    ribCount = 6
    for i in range(ribCount):
        rx = -deskW / 2 + 0.024 + div(i, ribCount - 1) * (deskW - 0.048)
        K.box(desk, metalMat, rx, 0, 0, 0.036, deskH - 0.088, deskT).name = f"{text(name)}.deskRib.{i}"
    # Bottom sheet ledge lip projecting toward +Z
    K.box(desk, metalMat, 0, -deskH / 2 + 0.004, 0.024, deskW, 0.008, 0.048).name = f"{text(name)}.deskLip"

    if withSheet:
        K.box(desk, m.bookSlate, 0, -0.005, 0.006, 0.44, 0.30, 0.003).name = f"{text(name)}.sheetCover"
        for sx in [-1, 1]:
            K.box(desk, paperMat, sx * 0.106, -0.005, 0.009, 0.206, 0.288, 0.0025).name = f"{text(name)}.sheetPage"

    sheetTarget = K.anchor(desk, f"{text(name)}.sheetTarget", 0, 0, 0.012)
    tagProp(g, Obj(id=name, instrument=False))
    return expose(g, Obj(), Obj(desk=desk, sheetTarget=sheetTarget), Obj(height=height, tiltDeg=tiltDeg,
        withSheet=withSheet))

# ── 10. Vintage Condenser Mic Stand ─────────────────────────────────────────
def createVintageMicStand(K=undefined, parent=undefined, opts=undefined, *_):
    """Weighted cast-iron round base, telescoping shaft, articulated boom arm, and
    vintage condenser capsule with `anchors.micTarget`. Grounded strictly at y = 0.
    """
    if opts is undefined:
        opts = Obj()
    assertPlacementOpts(opts, "createVintageMicStand")
    height, boomLength, boomAngleDeg = fields(opts, height=1.52, boomLength=0.42, boomAngleDeg=22)
    assertFiniteRange(height, 0.80, 2.05, "createVintageMicStand.height")
    assertFiniteRange(boomLength, 0, 0.85, "createVintageMicStand.boomLength")
    assertFiniteRange(boomAngleDeg, -45, 75, "createVintageMicStand.boomAngleDeg")

    name = uid("VintageMicStand", opts.name)
    m = K.m
    materials = default(opts.materials, Obj())
    ironMat = m.castIron if nil(materials.base) else materials.base
    chromeMat = m.chrome if nil(materials.chrome) else materials.chrome
    brassMat = m.brass if nil(materials.brass) else materials.brass

    g = seat(K.anchor(parent, name), opts)

    # Heavy cast-iron dome base resting strictly at y = 0
    K.lathe(g, ironMat, [[0, 0], [0.148, 0], [0.148, 0.010], [0.132, 0.022], [0.065, 0.032], [0.024, 0.042], [0,
        0.042]], 0, 0, 0, 28).name = f"{text(name)}.base"

    boomRad = boomAngleDeg * DEG
    frontBoom = boomLength * 0.72
    rearBoom = boomLength * 0.28
    clampY = max(0.45, height - frontBoom * math.sin(boomRad))
    midY = min(clampY - 0.16, 0.88)

    # Telescoping chrome shaft
    K.cylOn(g, chromeMat, 0, 0.040, 0, 0.011, midY - 0.040, 14).name = f"{text(name)}.lowerShaft"
    K.cylOn(g, ironMat, 0, midY - 0.018, 0, 0.016, 0.038, 16).name = f"{text(name)}.clutch"
    K.cylOn(g, chromeMat, 0, midY, 0, 0.008, clampY - midY, 14).name = f"{text(name)}.upperShaft"

    # Boom pivot clamp
    K.egg(g, ironMat, 0, clampY, 0, 0.020, 0.022, 0.022, 12).name = f"{text(name)}.boomClamp"

    tipY = clampY + frontBoom * math.sin(boomRad)
    tipZ = frontBoom * math.cos(boomRad)
    rearY = clampY - rearBoom * math.sin(boomRad)
    rearZ = -rearBoom * math.cos(boomRad)

    if boomLength > 0.01:
        K.rod(g, chromeMat, [0, rearY, rearZ], [0, tipY, tipZ], 0.006, 10).name = f"{text(name)}.boomArm"
        K.egg(g, ironMat, 0, rearY, rearZ, 0.018, 0.018, 0.026, 12).name = f"{text(name)}.counterweight"

    # Vintage pill-shaped condenser microphone capsule + yoke mount
    micHead = K.anchor(g, f"{text(name)}.micHead", 0, tipY, tipZ)
    # Shock-mount yoke ring
    yoke = K.ring(micHead, brassMat, 0, 0.038, 0, 0.034, 0.0035, 22, 8)
    yoke.rotation.set(0, 0, 0)
    yoke.name = f"{text(name)}.yoke"
    # Microphone body & chrome grille capsule
    K.cyl(micHead, ironMat, 0, 0.012, 0, 0.013, 0.030, 16).name = f"{text(name)}.micBase"
    K.egg(micHead, chromeMat, 0, 0.046, 0, 0.024, 0.038, 0.022, 18).name = f"{text(name)}.capsule"
    K.ring(micHead, brassMat, 0, 0.044, 0, 0.0245, 0.0028, 22, 8).name = f"{text(name)}.capsuleBand"

    micTarget = K.anchor(micHead, f"{text(name)}.micTarget", 0, 0.048, 0.026)
    tagProp(g, Obj(id=name, instrument=False))
    return expose(g, Obj(), Obj(micTarget=micTarget, micHead=micHead), Obj(height=tipY + 0.048, boomLength=boomLength,
        boomAngleDeg=boomAngleDeg))

# ── Catalog Barrel (Distinct from scientific INSTRUMENT_CATALOG) ────────────
MUSIC_INSTRUMENT_CATALOG = freeze_data(Obj(createUprightPiano=createUprightPiano, createPianoBench=createPianoBench,
    createJazzDrumKit=createJazzDrumKit, createDrumThrone=createDrumThrone, createDrumstick=createDrumstick,
    createBrassHorn=createBrassHorn, createBowedString=createBowedString, createBow=createBow,
    createMusicStand=createMusicStand, createVintageMicStand=createVintageMicStand))
