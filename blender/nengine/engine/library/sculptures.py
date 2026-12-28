# SPDX-License-Identifier: MIT
# Translated from src/library/sculptures.js. Do not edit.
"""NEngine Classical Sculptures Catalog (1:1 Metres)

Watertight 2-manifold neoclassical marble, plaster, and bronze busts on turned stone plinths:
  - `athena`: Crested Corinthian helmet pushed back on brow, calm serene classical face,
    draped aegis shoulders, and a dedicated flat-crowned helmet crest `perch` / `top` anchor.
  - `philosopher`: Bearded classical sage with carved wavy hair locks and draped himation.
  - `laureate`: Classical portrait bust crowned with a sculpted laurel wreath circlet.

Local origin `(0, 0, 0)` rests flush on the underside of the plinth (`y = 0`); faces `+Z`.
"""
import math
from ..js import (Map, Obj, RangeError, Uint8Array, at, default, div, freeze_data, i32, iround, join, keys, merge,
    parse_int, power, replace, text, truthy, u32, undefined)
from ..core import three as T
from ..core.math import clamp, ease, hash2, smoothNoise2
from ..validation.spatial_tags import tagProp, tagSurface
from .common import expose, seat, uid
from .bodies import bodySpec
from .anchors import tagAnchors
from .physical import defineVariants, designRow
from .vessels.forms import beadGeometry, revolveGeometry, sweepGeometry, turnedGeometry

PI = math.pi
TAU = PI * 2
sin = math.sin
cos = math.cos

MARBLE_TEX_CACHE = Map()

def createVeinedMarbleTexture(baseHex=undefined, veinHex="#8C8780", seed=433):
    if baseHex is undefined:
        baseHex = "#C8C2B8"
    key = f"{baseHex}|{veinHex}|{text(seed)}"
    if MARBLE_TEX_CACHE.has(key):
        return MARBLE_TEX_CACHE.get(key)
    def parse(h):
        n = parse_int(replace(text(h), "#", ""), 16)
        return [u32(i32(n) >> 16) & 255, u32(i32(n) >> 8) & 255, u32(n) & 255]
    base = parse(baseHex)
    vein = parse(veinHex)
    N = 128
    data = Uint8Array(N * N * 4)
    for y in range(N):
        for x in range(N):
            u = div(x, N)
            v = div(y, N)
            bend = 2.4 * (smoothNoise2(u, v, 3, 3, seed) - 0.5) + 1.0 * (smoothNoise2(u, v, 9, 9, seed + 6) - 0.5)
            main = 1 - abs(sin(PI * (u + 2 * v) + bend))
            fine = 1 - abs(sin(PI * (2 * u - v) - 1.2 * bend + 0.9))
            str_ = clamp(0.42 * ease(0.74, 1.0, main) * smoothNoise2(u, v, 4, 4, seed + 12) + 0.22 * ease(0.92, 1.0,
                fine), 0, 0.55)
            cloud = (smoothNoise2(u, v, 6, 6, seed + 18) - 0.5) * 9 + (hash2(x, y, seed + 24) - 0.5) * 3
            off = (y * N + x) * 4
            data[off] = iround(clamp(base[0] * (1 - str_) + vein[0] * str_ + cloud, 0, 238))
            data[off + 1] = iround(clamp(base[1] * (1 - str_) + vein[1] * str_ + cloud, 0, 238))
            data[off + 2] = iround(clamp(base[2] * (1 - str_) + vein[2] * str_ + cloud, 0, 238))
            data[off + 3] = 255
    tex = T.DataTexture(data, N, N, T.RGBAFormat)
    tex.colorSpace = T.SRGBColorSpace
    tex.wrapS = T.RepeatWrapping
    tex.wrapT = T.RepeatWrapping
    tex.repeat.set(1.4, 1.4)
    tex.needsUpdate = True
    MARBLE_TEX_CACHE.set(key, tex)
    return tex

SCULPTURE_SOURCES = freeze_data(Obj(MET_BUST="The Metropolitan Museum of Art, classical marble portrait bust proportions (neoclassical socle and draped shoulders)",
    VAM_BUST="Victoria and Albert Museum, neoclassical plaster and marble helmeted bust records (height and base ratio)"))

SCULPTURE_CATALOG = freeze_data(Obj(athena=freeze_data(Obj(style="athena", label="Helmeted Classical Bust", width=0.24,
    depth=0.21, height=0.43, perchY=0.422, perchZ=-0.008, eraStart=-450, eraEnd=None)),
    philosopher=freeze_data(Obj(style="philosopher", label="Bearded Philosopher Bust", width=0.24, depth=0.20,
    height=0.38, perchY=0.376, perchZ=0.0, eraStart=-400, eraEnd=None)), laureate=freeze_data(Obj(style="laureate",
    label="Laureate Portrait Bust", width=0.24, depth=0.20, height=0.38, perchY=0.376, perchZ=0.0, eraStart=-200,
    eraEnd=None))))

BUST_BODY_RULES = freeze_data(Obj(fallback="marble",
    material=freeze_data(Obj(sculpture_marble=freeze_data(Obj(material="marble", fill=0.65)),
    sculpture_plaster=freeze_data(Obj(material="plaster", fill=0.72)),
    sculpture_bronze=freeze_data(Obj(material="bronze", fill=0.22)),
    sculpture_stone=freeze_data(Obj(material="limestone", fill=0.75)), sculpture_gilt=freeze_data(Obj(material="brass",
    fill=0.3))))))

SCULPTURE_VARIANTS = defineVariants([designRow(Obj(id="decor.classical_bust_athena", family="decor",
    label="Helmeted Classical Bust", eraStart=-450, eraEnd=None, culture=["greek", "roman", "european", "american"],
    style="classical_revival", size=[0.235, 0.182, 0.422], range=Obj(w=[0.16, 0.42], d=[0.14, 0.38], h=[0.28, 0.72]),
    kg=12.9, materials=["marble"], factory="createClassicalBust", options=Obj(style="athena"), body=BUST_BODY_RULES,
    src=["MET_BUST", "VAM_BUST"])), designRow(Obj(id="decor.classical_bust_philosopher", family="decor",
    label="Bearded Philosopher Bust", eraStart=-400, eraEnd=None, culture=["greek", "roman", "european", "american"],
    style="classical_revival", size=[0.235, 0.173, 0.378], range=Obj(w=[0.16, 0.42], d=[0.14, 0.38], h=[0.26, 0.68]),
    kg=11.7, materials=["marble"], factory="createClassicalBust", options=Obj(style="philosopher"),
    body=BUST_BODY_RULES, src=["MET_BUST"])), designRow(Obj(id="decor.classical_bust_laureate", family="decor",
    label="Laureate Portrait Bust", eraStart=-200, eraEnd=None, culture=["roman", "european", "american"],
    style="classical_revival", size=[0.235, 0.169, 0.378], range=Obj(w=[0.16, 0.42], d=[0.14, 0.38], h=[0.26, 0.68]),
    kg=11.2, materials=["marble"], factory="createClassicalBust", options=Obj(style="laureate"), body=BUST_BODY_RULES,
    src=["MET_BUST"]))], Obj(sources=SCULPTURE_SOURCES))

def bustMaterials(K, finishKey=undefined, customColor=None):
    if finishKey is undefined:
        finishKey = "marble"
    if finishKey == "plaster":
        return Obj(main=K.mat(customColor or "#CFC9BC", 0.76, 0.0, Obj(name="sculpture_plaster")),
            plinth=K.mat("#B9B2A5", 0.8, 0.0, Obj(name="sculpture_stone")), accent=K.mat("#C6BFB2", 0.72, 0.0,
            Obj(name="sculpture_plaster")))
    if finishKey == "bronze":
        return Obj(main=K.mat(customColor or "#463C32", 0.42, 0.64, Obj(name="sculpture_bronze")),
            plinth=K.mat("#2A282B", 0.56, 0.05, Obj(name="sculpture_stone")), accent=K.mat("#685842", 0.36, 0.68,
            Obj(name="sculpture_gilt")))
    # Default: calm pallid neoclassical veined Carrara marble calibrated below highlight shoulder (<= 243 sRGB).
    marbleMap = createVeinedMarbleTexture(customColor or "#C8C2B8", "#8D8780", 433)
    plinthMap = createVeinedMarbleTexture("#B3ADA3", "#7A746C", 461)
    accentMap = createVeinedMarbleTexture("#BEB7AB", "#847E76", 479)
    return Obj(main=K.mat("#FFFFFF", 0.50, 0.02, Obj(name="sculpture_marble", map=marbleMap)), plinth=K.mat("#FFFFFF",
        0.60, 0.02, Obj(name="sculpture_stone", map=plinthMap)), accent=K.mat("#FFFFFF", 0.46, 0.04,
        Obj(name="sculpture_marble", map=accentMap)))

def buildDrapedShoulders(K):
    """Watertight sculpted classical bust shoulders & draped torso."""
    profile = [[0, 0.108, 0, 1], [0.056, 0.112, 0.046, 0], [0.092, 0.132, 0.064, 0], [0.116, 0.162, 0.074, 0], [0.120,
        0.194, 0.076, 0], [0.104, 0.214, 0.068, 0], [0.062, 0.226, 0.054, 0], [0.036, 0.232, 0.036, 0], [0, 0.236, 0,
        1]]
    def warp(p, row, th, *_):
        v = clamp((p[1] - 0.108) / 0.128, 0, 1)
        # Slight pectoral fullness in front (+Z) and gentle diagonal drapery ridges.
        front = max(0, cos(th))
        foldWave = sin(th * 4.0 + v * 6.5) * 0.0032 * sin(PI * v)
        p[2] += 0.008 * front * sin(PI * v) + foldWave * cos(th)
        p[0] += foldWave * sin(th)
    return revolveGeometry(K, profile, Obj(segs=32, warp=warp))

def buildClassicalHead(K):
    """Watertight sculpted neoclassical head with clean architectural Greco-Roman facial planes:
    straight Greek nasal bridge, defined superciliary brow ridge, recessed orbital eye sockets
    with serene marble eyelid curves, sculpted classical lips & philtrum, tapered cheekbones,
    jawline, and chin — zero seams, single continuous Carrara marble volume.
    """
    # Dense 33-ring profile for crisp classical facial anatomy with zero facet steps.
    rings = 32
    y0 = 0.242
    y1 = 0.376
    profile = [[0, y0, 0, 1]]
    for i in range(1, rings):
        v = div(i, rings)
        y = y0 + (y1 - y0) * v
        # Classical Greco-Roman cranial oval: narrower tapered chin -> full cheekbones -> broad cranium dome.
        rx = undefined
        rz = undefined
        if v < 0.22:
            u = v / 0.22
            rx = 0.022 + 0.026 * power(u, 0.72)
            rz = 0.028 + 0.030 * power(u, 0.68)
        elif v < 0.72:
            u = (v - 0.22) / 0.50
            rx = 0.048 + 0.011 * sin(PI * power(u, 0.85))
            rz = 0.058 + 0.011 * sin(PI * power(u, 0.82))
        else:
            u = (v - 0.72) / 0.28
            dome = math.sqrt(max(0.01, 1 - u * u))
            rx = 0.054 * dome
            rz = 0.064 * dome
        profile.append([rx, y, rz, 0])
    profile.append([0, y1, 0, 1])

    def warp(p, row, th, *_):
        y = p[1]
        front = max(0, cos(th))
        absSin = abs(sin(th))

        # 1. Forehead plane & arched superciliary brow ridge.
        browArch = 0.321 + 0.004 * math.exp(-((absSin - 0.32) / 0.20) ** 2)
        browBand = math.exp(-((y - browArch) / 0.0085) ** 2) * math.exp(-(absSin / 0.62) ** 2)

        # 2. Straight classical Greek nasal bridge descending cleanly from brow to nasal tip + subtle alar wings.
        noseCenter = math.exp(-(absSin / 0.115) ** 2) * front
        noseProfile = 0
        if y >= 0.286 and y <= 0.324:
            u = (y - 0.286) / 0.038  # 0 = base/tip, 1 = glabella/brow root
            # Straight classical bridge peaking cleanly at nasal tip (u ~ 0.16), curving sharply under septum.
            noseProfile = sin(u / 0.16 * (PI * 0.5)) if u < 0.16 else 1.0 - 0.42 * ((u - 0.16) / 0.84)
        nostrilWing = math.exp(-((y - 0.291) / 0.0048) ** 2) * math.exp(-((absSin - 0.16) / 0.065) ** 2) * front

        # 3. Recessed orbital eye sockets with serene classical marble upper/lower eyelid relief.
        eyeSocket = math.exp(-((y - 0.309) / 0.0085) ** 2) * math.exp(-((absSin - 0.31) / 0.135) ** 2) * front
        upperLid = math.exp(-((y - 0.3125) / 0.0026) ** 2) * math.exp(-((absSin - 0.31) / 0.105) ** 2) * front
        lowerLid = math.exp(-((y - 0.3045) / 0.0024) ** 2) * math.exp(-((absSin - 0.31) / 0.095) ** 2) * front

        # 4. Sculpted classical cheekbones & tapered sub-malar plane.
        cheek = math.exp(-((y - 0.295) / 0.014) ** 2) * math.exp(-((absSin - 0.55) / 0.20) ** 2) * front
        hollow = math.exp(-((y - 0.273) / 0.012) ** 2) * math.exp(-((absSin - 0.50) / 0.18) ** 2) * front

        # 5. Classical lips (Cupid's bow upper lip, parted crease, full lower lip, mentolabial cleft & chin).
        lipSpan = math.exp(-(absSin / 0.24) ** 2) * front
        upperLip = math.exp(-((y - 0.2745) / 0.0032) ** 2) * lipSpan
        lipPart = math.exp(-((y - 0.2712) / 0.0016) ** 2) * math.exp(-(absSin / 0.21) ** 2) * front
        lowerLip = math.exp(-((y - 0.2675) / 0.0034) ** 2) * math.exp(-(absSin / 0.20) ** 2) * front
        chinCleft = math.exp(-((y - 0.2615) / 0.0032) ** 2) * math.exp(-(absSin / 0.24) ** 2) * front
        chin = math.exp(-((y - 0.252) / 0.009) ** 2) * math.exp(-(absSin / 0.34) ** 2) * front

        # 6. Subtle cranial occiput & jaw taper for true sculptural 3/4 profile.
        occiput = math.exp(-((y - 0.326) / 0.032) ** 2) * max(0, -cos(th))

        p[2] += 0.0062 * browBand * front
        p[2] += 0.0142 * noseProfile * noseCenter + 0.0042 * nostrilWing
        p[2] -= 0.0068 * eyeSocket
        p[2] += 0.0034 * upperLid + 0.0022 * lowerLid
        p[2] += 0.0046 * cheek - 0.0028 * hollow
        p[2] += 0.0052 * upperLip - 0.0034 * lipPart + 0.0048 * lowerLip - 0.0028 * chinCleft + 0.0072 * chin
        p[2] -= 0.0085 * occiput
        # Gently sculpt tapered jawline width below cheekbones.
        if y < 0.282 and y > 0.245:
            jawTaper = sin(PI * ((y - 0.245) / 0.037)) * 0.0045 * (1 - front * 0.5)
            p[0] *= 1 - jawTaper * 8.0
    return revolveGeometry(K, profile, Obj(segs=48, warp=warp))

def addCorinthianHelmet(K, g, mainMat, accentMat, name):
    """Adds a true pushed-back Corinthian helmet (with sculpted visor eye-openings, pointed nasal
    guard, sweeping cheek-flanges, and gracefully curved horsehair crest plume) for `style: 'athena'`.
    Returns exact `{ perchY, perchZ }` of the flat crest summit plateau so a bird's talons sit at 0.00 mm.
    """
    # Bake the pushed-back tilt (-0.56 rad) directly into the helmet geometry so its world AABB
    # is tight and never inflates above the horizontal crest perch summit plateau!
    helmTilt = -0.56
    helmY = 0.330
    helmZ = -0.016

    # Sculpted Corinthian helmet dome with recessed frontal visor eye-openings & central nasal guard!
    def warp(p, row, th, *_):
        y = p[1]
        front = max(0, cos(th))
        absSin = abs(sin(th))
        # Subtle Corinthian carinated ridge encircling the helmet mid-crown.
        ridge = math.exp(-((y - 0.018) / 0.006) ** 2) * 0.0038
        # Recessed iconic almond eye-slit visor sockets high on the pushed-back helmet front!
        visorEye = math.exp(-((y - 0.004) / 0.0095) ** 2) * math.exp(-((absSin - 0.34) / 0.145) ** 2) * front
        # Raised nasal guard ridge between the two Corinthian helmet eye-openings.
        nasalGuard = math.exp(-((y + 0.002) / 0.015) ** 2) * math.exp(-(absSin / 0.11) ** 2) * front
        # Flared cheek-guard rims sweeping down the lower helmet front edges.
        cheekRim = math.exp(-((y + 0.016) / 0.012) ** 2) * math.exp(-((absSin - 0.56) / 0.22) ** 2) * front

        p[0] += sin(th) * ridge
        p[2] += cos(th) * ridge
        p[2] -= 0.0085 * visorEye
        p[2] += 0.0068 * nasalGuard + 0.0055 * cheekRim
    bowlGeo = revolveGeometry(K, [[0, -0.036, 0, 1], [0.059, -0.028, 0.068, 0], [0.066, 0.002, 0.076, 0], [0.064, 0.028,
        0.074, 0], [0.056, 0.048, 0.064, 0], [0.038, 0.062, 0.044, 0], [0, 0.068, 0, 1]], Obj(segs=36, warp=warp))
    bowlGeo.rotateX(helmTilt)
    bowlGeo.translate(0, helmY, helmZ)
    K.ensureOutward(bowlGeo)
    K.solid(K.mesh(g, bowlGeo, mainMat)).name = f"{text(name)}.helmetBowl"

    # Sculpted arched brow trim framing the Corinthian eye cutouts & nasal guard.
    for sx in [-1, 1]:
        browRim = sweepGeometry(K, [[0, -0.014, 0.074], [sx * 0.010, 0.012, 0.078], [sx * 0.032, 0.018, 0.072],
            [sx * 0.054, 0.006, 0.056], [sx * 0.062, -0.018, 0.026]], Obj(width=0.0075, thick=0.006, side=[0, 1, 0],
            radial=8, tubular=16))
        browRim.rotateX(helmTilt)
        browRim.translate(0, helmY, helmZ)
        K.ensureOutward(browRim)
        K.solid(K.mesh(g, browRim, accentMat)).name = f"{text(name)}.helmetVisorRim{"L" if sx > 0 else "R"}"

    # Sculpted crest holder pedestal & gracefully sweeping Corinthian horsehair plume!
    # Note: `rotateY(+PI / 2)` maps Shape X -> -Z, so negative X is FRONT (+Z, atop the pushed-back
    # helmet brow) and positive X is REAR (-Z, cascading gracefully down the back of the helmet!).
    # Keeps a broad flat summit plateau (`width 54 mm`, `length 78 mm`) at y = 0.422 m for 0.00 mm perch contact!
    crestShape = T.Shape()
    crestShape.moveTo(-0.046, 0.356)
    crestShape.bezierCurveTo(-0.068, 0.382, -0.064, 0.414, -0.040, 0.419)
    crestShape.lineTo(0.038, 0.419)  # solid horizontal perch summit plateau!
    crestShape.bezierCurveTo(0.078, 0.414, 0.098, 0.372, 0.086, 0.304)  # graceful sweeping rear plume tail!
    crestShape.quadraticCurveTo(0.072, 0.282, 0.056, 0.300)
    crestShape.bezierCurveTo(0.062, 0.342, 0.044, 0.368, -0.012, 0.356)
    crestShape.closePath()

    crestDepth = 0.048
    crestBevel = 0.003
    crestGeo = T.ExtrudeGeometry(crestShape, Obj(depth=crestDepth, bevelEnabled=True, bevelThickness=crestBevel,
        bevelSize=crestBevel, bevelSegments=2, curveSegments=20))
    crestGeo.translate(0, 0, -crestDepth / 2)
    crestGeo.rotateY(PI / 2)
    K.applyBoxProjectedUVs(crestGeo, 0.35)
    K.ensureOutward(crestGeo)
    crestMesh = K.solid(K.mesh(g, crestGeo, accentMat))
    crestMesh.name = f"{text(name)}.helmetCrest"

    # Measure exact summit Y directly from the crest geometry for 0.00 mm perch accuracy!
    crestGeo.computeBoundingBox()
    perchY = crestGeo.boundingBox.max.y
    perchZ = 0.002

    # Softly sculpted wavy classical hair framing the temples & nape seamlessly beneath the helmet rim.
    for sx in [-1, 1]:
        wave1 = sweepGeometry(K, [[sx * 0.044, 0.330, 0.026], [sx * 0.058, 0.312, 0.010], [sx * 0.060, 0.284, -0.008],
            [sx * 0.048, 0.256, -0.024]], Obj(width=lambda u=undefined, *_: 0.019 + 0.006 * sin(PI * u), thick=lambda u,
            *_: 0.015 + 0.004 * sin(PI * u), side=[0, 0, 1], radial=10, tubular=14))
        K.solid(K.mesh(g, wave1, mainMat)).name = f"{text(name)}.curl{"L" if sx > 0 else "R"}"

    return Obj(perchY=perchY, perchZ=perchZ)

def addPhilosopherHairAndBeard(K, g, mainMat, accentMat, name):
    # Full sculpted wavy classical hair mass receding cleanly above the brow and framing temples & nape.
    def warp(p, row, th, *_):
        # Recede hair mass cleanly above the sculpted forehead & brow while keeping full locks at temples & nape.
        faceMask = max(0, cos(th))
        if p[1] < 0.348:
            p[2] -= 0.028 * power(faceMask, 0.72)
        wave = 0.0032 * sin(th * 11.0 + p[1] * 48.0)
        p[0] += sin(th) * wave
        p[2] += cos(th) * wave
    hairCap = revolveGeometry(K, [[0, 0.296, 0, 1], [0.061, 0.304, 0.060, 0], [0.065, 0.338, 0.068, 0], [0.051, 0.368,
        0.056, 0], [0, 0.378, 0, 1]], Obj(segs=28, warp=warp))
    K.solid(K.mesh(g, hairCap, accentMat, 0, 0, -0.010)).name = f"{text(name)}.hairCap"

    # Dignified sculpted classical beard integrated smoothly along jaw, chin, and upper chest (leaving lips clear).
    def warp_2(p, row, th, *_):
        # Sculpt beard predominantly on front jaw/chin (+Z) with organic fluted curl ribs.
        back = max(0, -cos(th))
        p[2] -= 0.034 * back
        p[2] += 0.0035 * sin(th * 14) * max(0, cos(th))
    beardGeo = revolveGeometry(K, [[0, 0.214, 0, 1], [0.030, 0.224, 0.042, 0], [0.045, 0.244, 0.054, 0], [0.051, 0.264,
        0.054, 0], [0.046, 0.278, 0.046, 0], [0, 0.282, 0, 1]], Obj(segs=28, warp=warp_2))
    K.solid(K.mesh(g, beardGeo, accentMat, 0, 0, 0.009)).name = f"{text(name)}.beard"

    return Obj(perchY=0.378, perchZ=-0.010)

def addLaureateWreath(K, g, mainMat, accentMat, name):
    # Classical cropped wavy hair crown.
    def warp(p, row, th, *_):
        faceMask = max(0, cos(th))
        if p[1] < 0.348:
            p[2] -= 0.014 * faceMask
    hairCap = revolveGeometry(K, [[0, 0.304, 0, 1], [0.062, 0.314, 0.066, 0], [0.064, 0.346, 0.070, 0], [0.046, 0.370,
        0.052, 0], [0, 0.378, 0, 1]], Obj(segs=24, warp=warp))
    K.solid(K.mesh(g, hairCap, mainMat, 0, 0, -0.004)).name = f"{text(name)}.hair"

    # Sculpted laurel wreath circlet with paired laurel leaf clusters around temples and brow.
    bandPts = []
    for i in range(16 + 1):
        a = -PI * 0.85 + PI * 1.7 * i / 16
        bandPts.append([0.064 * sin(a), 0.336 + 0.006 * cos(a), 0.069 * cos(a) - 0.003])
    bandGeo = sweepGeometry(K, bandPts, Obj(width=0.008, thick=0.007, side=[0, 1, 0], radial=8, tubular=24))
    K.solid(K.mesh(g, bandGeo, accentMat)).name = f"{text(name)}.wreathBand"

    leafGeo = beadGeometry(0.005, 0.013, 0.0035, 8)
    for i in range(1, 15, 2):
        pt = bandPts[i]
        yaw = math.atan2(pt[0], pt[2])
        for pitchSign in [-1, 1]:
            leaf = K.solid(K.mesh(g, leafGeo, accentMat, pt[0] * 1.03, pt[1] + pitchSign * 0.004, pt[2] * 1.03))
            leaf.rotation.set(pitchSign * 0.45, yaw, pitchSign * 0.32)
            leaf.name = f"{text(name)}.leaf{i}_{"u" if pitchSign > 0 else "d"}"

    return Obj(perchY=0.378, perchZ=-0.004)

def createClassicalBust(K, parent, opts=undefined):
    """Creates a watertight neoclassical marble/plaster/bronze bust on a turned classical plinth.

    Exposes `anchors.perch` and `anchors.top` at the exact crown/helmet crest height (`0.00 mm`
    contact for a perched bird) plus a registered `pedestal` support surface via `tagSurface`.
    """
    if opts is undefined:
        opts = Obj()
    styleKey = opts.style or "athena"
    spec = at(SCULPTURE_CATALOG, styleKey)
    if not spec:
        raise RangeError(f"createClassicalBust: unknown style \"{text(styleKey)}\" (expected {join(keys(SCULPTURE_CATALOG), ", ")})")

    name = uid(f"ClassicalBust_{text(styleKey)}", opts.name)
    g = seat(K.anchor(parent, name), opts)
    scaleMul = default(opts.scale, 1.0)
    if scaleMul != 1.0:
        g.scale.setScalar(scaleMul)

    mats = bustMaterials(K, opts.finish or "marble", opts.color if truthy(opts.color) else None)

    # 1. Stepped square stone plinth base (y = 0 .. 0.022 m) + turned classical socle (0.022 .. 0.114 m).
    baseSlab = K.roundedBox(g, mats.plinth, 0, 0.011, 0, 0.168, 0.022, 0.168, Obj(radius=0.003, segments=2,
        uvScale=0.4))
    baseSlab.name = f"{text(name)}.plinthBase"

    socleGeo = turnedGeometry(K, [[0, 0.020], [0.072, 0.020, None, 1], [0.072, 0.030, None, 1], [0.060, 0.038], [0.036,
        0.058], [0.032, 0.072], [0.044, 0.082], [0.038, 0.090], [0.058, 0.106], [0.062, 0.114, None, 1], [0, 0.114]],
        32)
    K.solid(K.mesh(g, socleGeo, mats.main)).name = f"{text(name)}.socle"

    # 2. Draped classical shoulders & chest.
    K.solid(K.mesh(g, buildDrapedShoulders(K), mats.main)).name = f"{text(name)}.shoulders"

    # Sculpted diagonal mantle drape sash across the chest + central clasp medallion.
    sashGeo = sweepGeometry(K, [[-0.108, 0.194, 0.024], [-0.046, 0.172, 0.072], [0.026, 0.148, 0.070], [0.088, 0.132,
        0.042]], Obj(width=0.036, thick=0.014, side=[0, 1, 0], radial=10, tubular=16))
    K.solid(K.mesh(g, sashGeo, mats.accent)).name = f"{text(name)}.drapeSash"

    clasp = K.solid(K.mesh(g, beadGeometry(0.016, 0.016, 0.009, 12), mats.accent, 0, 0.172, 0.076))
    clasp.name = f"{text(name)}.clasp"

    # 3. Columnar classical neck & serene head.
    neckGeo = turnedGeometry(K, [[0, 0.218], [0.042, 0.218, None, 1], [0.035, 0.240], [0.034, 0.264], [0, 0.268]], 24)
    K.solid(K.mesh(g, neckGeo, mats.main)).name = f"{text(name)}.neck"

    K.solid(K.mesh(g, buildClassicalHead(K), mats.main)).name = f"{text(name)}.head"

    # 4. Style-specific crown (Athena Corinthian helmet crest, Philosopher beard, or Laureate wreath).
    summit = undefined
    if styleKey == "athena":
        summit = addCorinthianHelmet(K, g, mats.main, mats.accent, name)
    elif styleKey == "philosopher":
        summit = addPhilosopherHairAndBeard(K, g, mats.main, mats.accent, name)
    else:
        summit = addLaureateWreath(K, g, mats.main, mats.accent, name)

    perchY, perchZ = summit.perchY, summit.perchZ

    # 5. Optional carved stone wall corbel bracket below plinth when wall-mounted.
    if opts.includeCorbel:
        K.roundedBox(g, mats.plinth, 0, -0.022, -0.01, 0.22, 0.044, 0.22, Obj(radius=0.004,
            segments=2)).name = f"{text(name)}.corbelShelf"
        scrollGeo = sweepGeometry(K, [[0, -0.044, 0.072], [0, -0.105, 0.042], [0, -0.175, -0.038], [0, -0.22, -0.095]],
            Obj(width=lambda u=undefined, *_: 0.14 - 0.06 * u, thick=lambda u, *_: 0.056 - 0.024 * u, side=[1, 0, 0],
            radial=10, tubular=14))
        K.solid(K.mesh(g, scrollGeo, mats.plinth)).name = f"{text(name)}.corbelBracket"

    # 6. Surface, prop physics, and perch anchor registration.
    variantId = f"decor.classical_bust_{text(styleKey)}"
    variant = SCULPTURE_VARIANTS[variantId]
    perchAnchor = K.anchor(g, f"{text(name)}.perch", 0, perchY, perchZ)
    topAnchor = K.anchor(g, f"{text(name)}.top", 0, perchY, perchZ)

    tagSurface(g, Obj(id=f"{text(name)}.perch", type="pedestal", topY=perchY, circle=Obj(cx=0, cz=perchZ, radius=0.048,
        segments=16), edges="free"))

    if not opts.includeCorbel:
        tagProp(g, merge(Obj(id=name, com="measured"), bodySpec(g, variant)))

    tagAnchors(g, Obj(rest=Obj(name="perch", at=[0, perchY, perchZ], y=[0, 1, 0], z=[0, 0, 1], kind="foot", width=0.06,
        depth=0.08)))

    return expose(g, Obj(), Obj(perch=perchAnchor, top=topAnchor), Obj(style=styleKey, label=spec.label,
        width=spec.width * scaleMul, depth=spec.depth * scaleMul, height=perchY * scaleMul, perchY=perchY * scaleMul,
        perchZ=perchZ * scaleMul, variantId=variantId))

