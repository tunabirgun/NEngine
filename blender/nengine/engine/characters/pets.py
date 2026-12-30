# SPDX-License-Identifier: MIT
# Translated from src/characters/pets.js. Do not edit.
"""NEngine Sculptural Quadruped Companions & Human-Pet Interaction Controllers (1:1 Metres)

Conventions:
- Right-handed Y-up, local +Z forward, +X left, -X right, floor datum y = 0.
- Foot order `feet[0..3]`:
    0 = RH (right hind, -X, -Z)
    1 = LH (left hind,  +X, -Z)
    2 = RF (right fore, -X, +Z)
    3 = LF (left fore,  +X, +Z)
- Closed-form digitigrade hind-leg pantograph 2-bone IK `(L1 + L3, L2)` keeping
  metatarsus strictly parallel to femur: hind knee points forward (+Z), hock points
  back (-Z), fore elbow points back (-Z), paw pad bottom strictly at y = 0 when planted.
- Exact Hildebrand gait tables (`PET_GAITS`), Alexander Froude stride law
  (`Fr = v^2 / (g * h_hip)`, `lambda = 2.3 * Fr^0.3`), stance-center paw locking
  (<= 0.5 mm paw skate on straight & curved paths), 3-segment follow-through tail,
  stride-8 collision capsule extraction, and height-tiered human-pet interactions.

Every mesh is a watertight outward 2-manifold (`nxNoBake = true`) and every pose
controller is frame-pure, side-effect-free, and bit-exact seek-safe.
"""
import math
from ..js import (Float32Array, Float64Array, Map, Obj, RangeError, Regex, at, default, div, fields, fixed, freeze_data,
    get, has_own, includes, irange, iround, is_finite, is_number, is_object, join, keys, length as js_length, merge,
    nil, number, power, put, rem, slice_of, take, text, truthy, undefined, with_getters)
from ..core import three as T
from .cat_coat import catBody, catFur
from ..core.math import (clamp, lerp, lerpAngle, wrapAngle, glide, hash01, pi, tau)
from ..kinematics.index import minJerk, solve2BoneSoftIK, evalFollowThroughLag, evalBreathCycle
from ..validation.spatial_tags import tagHead
from ..library.common import uid
from .figures import RIG, HAND_PRESETS, blendHandShape, clonePose
from .motions import rootPoint, evalCosCruise, buildWalkCurve, planWalk

GRAVITY = 9.81
PET_CAPSULE_COUNT = 12
PET_CAPSULE_STRIDE = 8
UP = T.Vector3(0, 1, 0)

# ── Hildebrand Gait Tables ──────────────────────────────────────────────────
# [RH, LH, RF, LF]
PET_GAITS = freeze_data(Obj(walk=freeze_data(Obj(name="walk", beats=4, sequence="lateral", phases=freeze_data([0.0, 0.5,
    0.25, 0.75]),
# [RH, LH, RF, LF]
dutyFactor=0.65, duty=0.65)), trot=freeze_data(Obj(name="trot", beats=2, sequence="diagonal", phases=freeze_data([0.0,
    0.5, 0.5, 0.0]),
dutyFactor=0.44, duty=0.44))))

# ── Architectural Coat Swatches ─────────────────────────────────────────────
PET_COAT_SWATCHES = freeze_data(Obj(angora_white=freeze_data(Obj(color="#EEEAE1", secondary="#D8CFC0", nose="#C88279",
    roughness=0.77, pattern="solid")), van_auburn=freeze_data(Obj(color="#F0E6D4", secondary="#B45F32", nose="#BF746A",
    roughness=0.81, pattern="van")), british_blue=freeze_data(Obj(color="#657184", secondary="#8790A0", nose="#453941",
    roughness=0.90, pattern="solid")), short_hair=freeze_data(Obj(color="#5E636A", secondary="#7B8087", nose="#3A3432",
    roughness=0.84, pattern="solid")), tabby=freeze_data(Obj(color="#B39573", secondary="#503E31", nose="#7A5448",
    roughness=0.86, pattern="tabby")), tuxedo=freeze_data(Obj(color="#2B2928", secondary="#C9C1B4", nose="#3A3331",
    roughness=0.83, pattern="tuxedo")), ginger=freeze_data(Obj(color="#D8914F", secondary="#D4A576", nose="#9E6A58",
    roughness=0.86, pattern="tabby")), terrier_wheat=freeze_data(Obj(color="#A58860", secondary="#7E6444",
    nose="#282422", roughness=0.90, pattern="solid")), retriever_gold=freeze_data(Obj(color="#BA9158",
    secondary="#CEAA74", nose="#2B2420", roughness=0.88, pattern="solid")), hound_umber=freeze_data(Obj(color="#6E4C36",
    secondary="#A68362", nose="#26201D", roughness=0.84, pattern="saddle")),
    shepherd_sable=freeze_data(Obj(color="#8F6F4A", secondary="#332B24", nose="#221E1C", roughness=0.87,
    pattern="saddle")), obsidian=freeze_data(Obj(color="#1C1B1F", secondary="#2E2D34", nose="#17161A", roughness=0.68,
    pattern="solid"))))

# ── Species & Variant Specifications ────────────────────────────────────────
def freezeVariant(spec):
    return freeze_data(spec)

PET_SPECIES = freeze_data(Obj(cat=freeze_data(Obj(species="cat", defaultVariant="tabby", gazeStabilize=0.85,
    breathHz=0.42, walkSpeed=0.62, trotSpeed=1.32,
    variants=freeze_data(Obj(turkish_angora=freezeVariant(Obj(species="cat", variant="turkish_angora",
    coat="angora_white", shoulderH=0.254, hipH=0.268, bodyLen=0.313, chestDepth=0.108, chestW=0.092, waistW=0.076,
    pelvisW=0.091, neckLen=0.073, headR=0.047, muzzleLen=0.022, muzzleW=0.026, earStyle="pointed", earH=0.049,
    tailLen=0.318, tailRadius=0.029, tailCarriage=0.69, pawR=0.017, pawH=0.014, pawLen=0.03, legRadius=0.016,
    fur="silky")), turkish_van=freezeVariant(Obj(species="cat", variant="turkish_van", coat="van_auburn",
    shoulderH=0.269, hipH=0.277, bodyLen=0.328, chestDepth=0.123, chestW=0.114, waistW=0.091, pelvisW=0.105,
    neckLen=0.072, headR=0.051, muzzleLen=0.024, muzzleW=0.03, earStyle="pointed", earH=0.043, tailLen=0.30,
    tailRadius=0.031, tailCarriage=0.34, pawR=0.02, pawH=0.015, pawLen=0.034, legRadius=0.019, fur="brush")),
    british_shorthair=freezeVariant(Obj(species="cat", variant="british_shorthair", coat="british_blue",
    shoulderH=0.235, hipH=0.24, bodyLen=0.279, chestDepth=0.127, chestW=0.12, waistW=0.105, pelvisW=0.113,
    neckLen=0.059, headR=0.053, muzzleLen=0.017, muzzleW=0.033, earStyle="pointed", earH=0.034, tailLen=0.245,
    tailRadius=0.022, tailCarriage=0.23, pawR=0.02, pawH=0.015, pawLen=0.033, legRadius=0.02, fur="plush")),
    short_hair=freezeVariant(Obj(species="cat", variant="short_hair", coat="short_hair", shoulderH=0.25, hipH=0.256,
    bodyLen=0.30, chestDepth=0.104, chestW=0.092, waistW=0.072, pelvisW=0.086, neckLen=0.068, headR=0.050,
    muzzleLen=0.022, muzzleW=0.026, earStyle="pointed", earH=0.044, tailLen=0.28, tailRadius=0.014, tailCarriage=0.36,
    pawR=0.017, pawH=0.014, pawLen=0.030, legRadius=0.016)), tabby=freezeVariant(Obj(species="cat", variant="tabby",
    coat="tabby", shoulderH=0.25, hipH=0.256, bodyLen=0.30, chestDepth=0.108, chestW=0.096, waistW=0.076, pelvisW=0.090,
    neckLen=0.068, headR=0.051, muzzleLen=0.022, muzzleW=0.027, earStyle="pointed", earH=0.044, tailLen=0.28,
    tailRadius=0.015, tailCarriage=0.34, pawR=0.018, pawH=0.014, pawLen=0.030, legRadius=0.017)),
    tuxedo=freezeVariant(Obj(species="cat", variant="tuxedo", coat="tuxedo", shoulderH=0.25, hipH=0.256, bodyLen=0.30,
    chestDepth=0.105, chestW=0.094, waistW=0.074, pelvisW=0.088, neckLen=0.068, headR=0.050, muzzleLen=0.022,
    muzzleW=0.026, earStyle="pointed", earH=0.044, tailLen=0.28, tailRadius=0.014, tailCarriage=0.38, pawR=0.017,
    pawH=0.014, pawLen=0.030, legRadius=0.016)), ginger=freezeVariant(Obj(species="cat", variant="ginger",
    coat="ginger", shoulderH=0.25, hipH=0.256, bodyLen=0.30, chestDepth=0.108, chestW=0.096, waistW=0.078,
    pelvisW=0.090, neckLen=0.068, headR=0.052, muzzleLen=0.023, muzzleW=0.028, earStyle="pointed", earH=0.044,
    tailLen=0.28, tailRadius=0.015, tailCarriage=0.32, pawR=0.018, pawH=0.014, pawLen=0.031, legRadius=0.017)))))),
    dog=freeze_data(Obj(species="dog", defaultVariant="retriever", gazeStabilize=0.65, breathHz=0.34, walkSpeed=0.92,
    trotSpeed=1.88, variants=freeze_data(Obj(terrier=freezeVariant(Obj(species="dog", variant="terrier",
    coat="terrier_wheat", shoulderH=0.34, hipH=0.336, bodyLen=0.38, chestDepth=0.142, chestW=0.130, waistW=0.102,
    pelvisW=0.118, neckLen=0.088, headR=0.062, muzzleLen=0.054, muzzleW=0.038, earStyle="perky_fold", earH=0.058,
    tailLen=0.18, tailRadius=0.019, tailCarriage=0.68, pawR=0.023, pawH=0.018, pawLen=0.040, legRadius=0.022)),
    retriever=freezeVariant(Obj(species="dog", variant="retriever", coat="retriever_gold", shoulderH=0.54, hipH=0.528,
    bodyLen=0.62, chestDepth=0.220, chestW=0.204, waistW=0.160, pelvisW=0.180, neckLen=0.146, headR=0.086,
    muzzleLen=0.086, muzzleW=0.054, earStyle="drop", earH=0.104, tailLen=0.38, tailRadius=0.028, tailCarriage=0.22,
    pawR=0.034, pawH=0.026, pawLen=0.060, legRadius=0.032)), hound=freezeVariant(Obj(species="dog", variant="hound",
    coat="hound_umber", shoulderH=0.50, hipH=0.494, bodyLen=0.58, chestDepth=0.204, chestW=0.166, waistW=0.124,
    pelvisW=0.152, neckLen=0.148, headR=0.076, muzzleLen=0.096, muzzleW=0.042, earStyle="long_drop", earH=0.132,
    tailLen=0.35, tailRadius=0.020, tailCarriage=0.18, pawR=0.030, pawH=0.024, pawLen=0.056, legRadius=0.027)),
    shepherd=freezeVariant(Obj(species="dog", variant="shepherd", coat="shepherd_sable", shoulderH=0.58, hipH=0.548,
    bodyLen=0.66, chestDepth=0.228, chestW=0.206, waistW=0.158, pelvisW=0.182, neckLen=0.158, headR=0.086,
    muzzleLen=0.098, muzzleW=0.048, earStyle="erect", earH=0.106, tailLen=0.42, tailRadius=0.030, tailCarriage=0.06,
    pawR=0.036, pawH=0.028, pawLen=0.064, legRadius=0.034))))))))

# ── Coat Materials ──────────────────────────────────────────────────────────
def resolveCoatSwatch(coatOpt, fallbackKey):
    if not coatOpt:
        return at(PET_COAT_SWATCHES, fallbackKey) or PET_COAT_SWATCHES.tabby
    if isinstance(coatOpt, str):
        if has_own(PET_COAT_SWATCHES, coatOpt):
            return PET_COAT_SWATCHES[coatOpt]
        if Regex("^#[0-9a-fA-F]{6}$").test(coatOpt):
            return Obj(color=coatOpt, secondary=coatOpt, nose="#2A2422", roughness=0.86, pattern="solid")
        raise RangeError(f"createPet: unknown coat swatch \"{text(coatOpt)}\"")
    if is_object(coatOpt) and isinstance(get(coatOpt, "color"), str):
        return Obj(color=get(coatOpt, "color"), secondary=get(coatOpt, "secondary") or get(coatOpt, "color"),
            nose=get(coatOpt, "nose") or "#2A2422", roughness=get(coatOpt, "roughness") if is_finite(get(coatOpt,
            "roughness")) else 0.86, pattern=get(coatOpt, "pattern") or "solid")
    raise RangeError("createPet: invalid coat option")

def buildCoatMaterials(K, swatchSpec, tag):
    feline = tag.startswith("cat.")
    map = None if feline else get(K.tex, "woolTwill") or None
    def make(hex=undefined, rough=undefined, label=undefined):
        m = catFur(hex, rough) if feline else K.mapped(map, rough, 0.01, Obj(color=hex)) if map else K.mat(hex, rough,
            0.01)
        m.name = f"pet.{text(tag)}.{text(label)}"
        return m
    return Obj(primary=make(swatchSpec.color, swatchSpec.roughness, "coat"), secondary=make(swatchSpec.secondary,
        swatchSpec.roughness + 0.02, "accent"), nose=K.mat(swatchSpec.nose, 0.44, 0.03))

# ── Watertight Sculptural Geometry Builders ─────────────────────────────────
def buildTorsoLathe(K, parent, mat, len_, rx, ry, backTaper=0.72, frontTaper=0.76, segs=18):
    half = len_ * 0.5
    o = K.lathe(parent, mat, [[0, -half], [0.48 * backTaper, -half * 0.94], [0.86 * backTaper, -half * 0.72], [0.98,
        -half * 0.24], [1.0, half * 0.10], [0.92 * frontTaper, half * 0.68], [0.52 * frontTaper, half * 0.94], [0,
        half]], 0, 0, 0, segs)
    o.rotation.x = pi / 2
    o.scale.set(rx, 1, ry)
    return o

def buildLimbSegment(K, parent, mat, rTop, rBot, segs=12):
    return K.lathe(parent, mat, [[0, -0.5], [rTop * 0.84, -0.492], [rTop * 1.02, -0.32], [lerp(rTop, rBot, 0.45), 0.0],
        [rBot * 1.02, 0.34], [rBot * 0.84, 0.492], [0, 0.5]], 0, 0, 0, segs)

def buildPawMesh(K, parent, mat, pawR, pawH, pawLen, name):
    """Watertight sculpted paw whose bottom pad sits strictly at `y = -pawH` in `end` space
    so `end.position.y = pawH` guarantees exact `y = 0.000000` floor contact.
    """
    bSize = min(0.0035, pawH * 0.25)
    bThick = min(0.0045, pawR * 0.32)
    width = max(0.012, pawR * 2.0 - 2 * bThick)
    s = T.Shape()
    zBack = -pawLen * 0.38 + bSize
    zFront = pawLen * 0.62 - bSize
    yBot = -pawH + bSize
    yTop = max(yBot + 0.003, pawH * 0.35 - bSize)
    s.moveTo(zBack, yBot)
    s.lineTo(zFront - bSize, yBot)
    s.quadraticCurveTo(zFront + bSize * 0.4, yBot + (yTop - yBot) * 0.35, zFront - pawLen * 0.12, yTop * 0.65)
    s.quadraticCurveTo(0, yTop * 1.15, zBack + pawLen * 0.08, yTop)
    s.quadraticCurveTo(zBack - bSize * 0.3, (yBot + yTop) * 0.5, zBack, yBot)
    s.closePath()

    geo = T.ExtrudeGeometry(s, Obj(depth=width, bevelEnabled=True, bevelSize=bSize, bevelThickness=bThick,
        bevelSegments=3, curveSegments=10))
    geo.translate(0, 0, -width * 0.5)
    geo.rotateY(-pi * 0.5)
    geo.computeBoundingBox()
    geo.translate(0, -pawH - geo.boundingBox.min.y, 0)
    geo.computeVertexNormals()
    K.ensureOutward(geo)
    m = K.solid(K.mesh(parent, geo, mat))
    m.name = name
    return m

def buildEar(K, head, mat, accentMat, spec, side, name):
    headR, earStyle, earH = spec.headR, spec.earStyle, spec.earH
    ear = K.dynamic(head, f"{text(name)}.ear{"L" if side > 0 else "R"}", side * headR * (0.78 if earStyle == "drop"
        or earStyle == "long_drop" else 0.56), headR * (0.44 if earStyle == "drop" or earStyle == "long_drop"
        else 0.72), -headR * 0.14)
    ear.rotation.order = "YXZ"

    if earStyle == "pointed" or earStyle == "erect":
        rBase = earH * (0.34 if earStyle == "erect" else 0.38)
        cone = K.lathe(ear, mat, [[0, -0.004], [rBase * 0.85, 0.0], [rBase, earH * 0.18], [rBase * 0.74, earH * 0.58],
            [rBase * 0.32, earH * 0.90], [0, earH]], 0, 0, 0, 12)
        cone.scale.set(0.82, 1, 0.54)
        cone.rotation.set(0.14, side * 0.18, -side * (0.12 if earStyle == "erect" else 0.22))
        cone.name = f"{text(ear.name)}.pinna"
    elif earStyle == "perky_fold":
        rBase = earH * 0.34
        base = K.lathe(ear, mat, [[0, -0.004], [rBase * 0.9, 0.0], [rBase * 0.95, earH * 0.38], [rBase * 0.65,
            earH * 0.66], [0, earH * 0.70]], 0, 0, 0, 12)
        base.scale.set(0.85, 1, 0.46)
        base.rotation.set(0.10, side * 0.16, -side * 0.24)
        base.name = f"{text(ear.name)}.base"

        tip = K.egg(ear, accentMat, side * earH * 0.18, earH * 0.58, earH * 0.22, rBase * 0.72, earH * 0.26,
            rBase * 0.38, 10)
        tip.rotation.set(0.75, side * 0.18, -side * 0.32)
        tip.name = f"{text(ear.name)}.fold"
    else:
        # 'drop' (retriever) or 'long_drop' (hound)
        w = earH * (0.30 if earStyle == "long_drop" else 0.40)
        flap = K.lathe(ear, accentMat, [[0, 0.006], [w * 0.75, -earH * 0.06], [w, -earH * 0.42], [w * 0.88,
            -earH * 0.82], [w * 0.52, -earH * 0.96], [0, -earH]], side * headR * 0.14, 0, 0, 12)
        flap.scale.set(0.36, 1, 0.92)
        flap.rotation.set(0.06, side * 0.08, side * 0.16)
        flap.name = f"{text(ear.name)}.flap"

    return ear

# Pigment follows the surface through head and tail articulation.
def coatPigment(mesh, primary, accent, weight):
    pos = mesh.geometry.attributes.position
    colors = T.Float32BufferAttribute(Float32Array(pos.count * 3), 3)
    c = T.Color()
    for i in irange(pos.count):
        c.copy(primary.color).lerp(accent.color, weight(pos.getX(i), pos.getY(i), pos.getZ(i)))
        colors.setXYZ(i, c.r, c.g, c.b)
    mesh.geometry.setAttribute("color", colors)
    mesh.material = primary.clone()
    mesh.material.color.set(0xffffff)
    mesh.material.vertexColors = True

def catEars(spec, mats, skull, ears, van):
    if van:
        r = spec.headR
        coatPigment(skull, mats.primary, mats.secondary, lambda x, y, z: glide(0.06, 0.22, abs(div(x,
            r) + 0.05)) * glide(0.18, 0.38, div(y - 0.26 * z + 0.09 * x, r)))
    for ear in ears:
        ear.position.y *= 0.86
        ear.position.x *= 1.03
        shell = ear.children[0]
        shell.scale.set(1.21, 0.93, 0.65)
        if van:
            shell.material = mats.secondary

def catTail(K, node, spec, mats, index, van):
    length = spec.tailLen / 3
    r = spec.tailRadius
    plush = spec.fur == "plush"
    profile = [[0, -r * 0.69]]
    for j in range(12 + 1):
        u = div(j, 12)
        s = (index + u) / 3
        width = 1 - 0.24 * s if plush else 0.62 + 0.4 * math.sin(pi * s) + 0.035 * math.sin(12 * pi * s)
        profile.append([r * width, length * u])
    profile.extend([[r * (0.54 if plush else 0.36), length + r * 0.45], [0, length + r * 0.73]])
    tail = K.lathe(node, mats.primary, profile, 0, 0, 0, 16)
    if not plush:
        tail.scale.z = 1.17
    if spec.variant == "tabby" or spec.variant == "ginger":
        dark = K.mat("#9D4A1D") if spec.variant == "ginger" else mats.secondary
        coatPigment(tail, mats.primary, dark, lambda x, y, z: max(glide(0.18, 0.91, math.cos(div(4 * tau * y,
            length) * 0.5 + div(0.56 * x, r) + div(0.13 * z, r))), glide(0.65, 0.89, div(y,
            length)) if index == 2 else 0))
    if van:
        ring = K.mat("#854326", 0.85)
        coatPigment(tail, mats.secondary, ring, lambda x, y, z: glide(-0.2, 0.85, math.cos(div(4 * pi * y,
            length) + div(0.53 * x, r) + div(0.18 * z, r))))
    return tail

# ── Leg & Spine Kinematic Metrics ───────────────────────────────────────────
# The seated chord shortens as the spine flexes between the two control joints.
def spineChord(spec, pitch):
    return 1 - 0.245 * glide(0.18, 1.11, -pitch) if spec.species == "cat" else 1

def computeMetrics(spec, scale):
    pelvisY = spec.hipH - spec.chestDepth * 0.34
    thoracicY = spec.shoulderH - spec.chestDepth * 0.34
    hipX = spec.pelvisW * 0.44
    shoulderX = spec.chestW * 0.46
    hipSocketLocalY = -spec.chestDepth * 0.14
    shoulderSocketLocalY = -spec.chestDepth * 0.22
    hipSocketY = pelvisY + hipSocketLocalY
    shoulderSocketY = thoracicY + shoulderSocketLocalY
    hHind = max(0.06, hipSocketY - spec.pawH)
    hFore = max(0.06, shoulderSocketY - spec.pawH)

    # Digitigrade hind-leg pantograph: L_eff1 = L1 + L3 = 0.64*hHind, L_eff2 = L2 = 0.60*hHind
    # -> |L_eff1 - L_eff2| = 0.04*hHind (folds tightly in sit/sleep with zero clamping!)
    femur = 0.40 * hHind
    tibia = 0.60 * hHind
    metatarsus = 0.24 * hHind
    hindEff1 = femur + metatarsus
    hindEff2 = tibia

    # Foreleg 2-bone IK: humerus + radius
    humerus = 0.60 * hFore
    radius = 0.64 * hFore

    lumbarZ = spec.bodyLen * 0.38
    thoracicZ = spec.bodyLen * 0.62
    thoracicDY = thoracicY - pelvisY
    neckOffsetY = spec.chestDepth * (0.099 if spec.species == "cat" else 0.18)
    neckOffsetZ = spec.bodyLen * (0.117 if spec.species == "cat" else 0.18)
    headOffsetY = spec.neckLen * 0.62
    headOffsetZ = spec.neckLen * 0.78
    petZoneOffsetY = spec.chestDepth * 0.34 + 0.014
    petZoneOffsetZ = spec.bodyLen * 0.06
    tailSegLen = spec.tailLen / 3
    tailRootY = spec.chestDepth * 0.20
    tailRootZ = -spec.bodyLen * 0.16

    return freeze_data(Obj(scale=scale, species=spec.species, variant=spec.variant, shoulderH=spec.shoulderH * scale,
        hipH=spec.hipH * scale, bodyLen=spec.bodyLen * scale, chestDepth=spec.chestDepth * scale,
        chestW=spec.chestW * scale, waistW=spec.waistW * scale, pelvisW=spec.pelvisW * scale, headR=spec.headR * scale,
        tailLen=spec.tailLen * scale, pawH=spec.pawH * scale, pawR=spec.pawR * scale, pawLen=spec.pawLen * scale,
        hipX=hipX * scale, shoulderX=shoulderX * scale, legReach=min(hindEff1 + hindEff2,
        humerus + radius) * 0.992 * scale, hindReach=(hindEff1 + hindEff2) * 0.992 * scale,
        foreReach=(humerus + radius) * 0.992 * scale, 
# Unscaled body-frame metrics
raw=freeze_data(Obj(pelvisY=pelvisY, thoracicY=thoracicY, hipX=hipX, shoulderX=shoulderX,
    hipSocketLocalY=hipSocketLocalY, shoulderSocketLocalY=shoulderSocketLocalY, hipSocketY=hipSocketY,
    shoulderSocketY=shoulderSocketY, hHind=hHind, hFore=hFore, femur=femur, tibia=tibia, metatarsus=metatarsus,
    hindEff1=hindEff1, hindEff2=hindEff2, humerus=humerus, radius=radius, lumbarZ=lumbarZ, thoracicZ=thoracicZ,
    thoracicDY=thoracicDY, neckOffsetY=neckOffsetY, neckOffsetZ=neckOffsetZ, headOffsetY=headOffsetY,
    headOffsetZ=headOffsetZ, petZoneOffsetY=petZoneOffsetY, petZoneOffsetZ=petZoneOffsetZ, tailSegLen=tailSegLen,
    tailRootY=tailRootY, tailRootZ=tailRootZ))))

# ── Rig Factory: createPet / createCat / createDog ──────────────────────────
def createPet(K, parent, opts=undefined, *_):
    """Builds a watertight sculptural quadruped companion rig (`cat` or `dog`).

    @param {object} K - Atelier instance from `createAtelier`
    @param {object} parent - Parent Three.js Object3D
    @param {object} [opts] - `{ species = 'dog', variant, scale = 1, coat, name, x = 0, y = 0, z = 0, yaw = 0 }`
    """
    if opts is undefined:
        opts = Obj()
    species = default(opts.species, "dog")
    if not isinstance(species, str) or not has_own(PET_SPECIES, species):
        raise RangeError(f"createPet: unknown species \"{text(species)}\" (expected \"cat\" or \"dog\")")
    speciesDef = PET_SPECIES[species]
    variant = speciesDef.defaultVariant if nil(opts.variant) else opts.variant
    if not isinstance(variant, str) or not has_own(speciesDef.variants, variant):
        raise RangeError(f"createPet: unknown variant \"{text(variant)}\" for species \"{text(species)}\" (expected one of {join(keys(speciesDef.variants), ", ")})")
    scale = default(opts.scale, 1)
    if not is_number(scale) or not is_finite(scale) or scale <= 0:
        raise RangeError(f"createPet: scale must be a finite positive number, got {text(scale)}")
    x0 = default(opts.x, 0)
    y0 = default(opts.y, 0)
    z0 = default(opts.z, 0)
    yaw0 = default(opts.yaw, 0)
    if not all(is_number(v) and is_finite(v) for v in [x0, y0, z0, yaw0]):
        raise RangeError("createPet: x, y, z, yaw must be finite numbers")

    spec = speciesDef.variants[variant]
    swatchSpec = resolveCoatSwatch(opts.coat, spec.coat)
    name = uid("Cat" if species == "cat" else "Dog", opts.name)
    dims = computeMetrics(spec, scale)
    raw = dims.raw
    mats = buildCoatMaterials(K, swatchSpec, f"{text(species)}.{text(variant)}")

    # All validation succeeded — now create & attach to parent!
    root = K.dynamic(parent, name, x0, y0, z0)
    root.rotation.y = yaw0
    root.userData.nxPet = True

    body = K.anchor(root, f"{text(name)}.body")
    body.scale.setScalar(scale)

    # ── Articulated Spine Hierarchy: pelvis -> lumbar -> thoracic -> neck -> head ─
    pelvis = K.dynamic(body, f"{text(name)}.pelvis", 0, raw.pelvisY, -spec.bodyLen * 0.5)
    pelvis.rotation.order = "YXZ"

    lumbar = K.dynamic(pelvis, f"{text(name)}.lumbar", 0, 0, raw.lumbarZ)
    lumbar.rotation.order = "YXZ"

    thoracic = K.dynamic(lumbar, f"{text(name)}.thoracic", 0, raw.thoracicDY, raw.thoracicZ)
    thoracic.rotation.order = "YXZ"

    neck = K.dynamic(thoracic, f"{text(name)}.neck", 0, raw.neckOffsetY, raw.neckOffsetZ)
    neck.rotation.order = "YXZ"

    head = K.dynamic(neck, f"{text(name)}.head", 0, raw.headOffsetY, raw.headOffsetZ)
    head.rotation.order = "YXZ"

    feline = species == "cat"
    thoracicMesh = thoracicBaseScale = undefined
    if not feline:
        # Sculpted overlapping closed-manifold torso segments
        pelvisMesh = buildTorsoLathe(K, pelvis, mats.secondary if swatchSpec.pattern == "saddle" else mats.primary,
            spec.bodyLen * 0.54, spec.pelvisW * 0.50, spec.chestDepth * 0.44, 0.82, 0.86, 18)
        pelvisMesh.position.set(0, -spec.chestDepth * 0.08, spec.bodyLen * 0.12)
        pelvisMesh.name = f"{text(name)}.pelvisMesh"

        lumbarMesh = buildTorsoLathe(K, lumbar, mats.secondary if swatchSpec.pattern == "saddle" else mats.primary,
            spec.bodyLen * 0.58, spec.waistW * 0.52, spec.chestDepth * 0.42, 0.88, 0.92, 18)
        lumbarMesh.position.set(0, -spec.chestDepth * 0.10, spec.bodyLen * 0.24)
        lumbarMesh.name = f"{text(name)}.lumbarMesh"

        thoracicMesh = buildTorsoLathe(K, thoracic, mats.primary, spec.bodyLen * 0.56, spec.chestW * 0.50,
            spec.chestDepth * 0.50, 0.84, 0.78, 20)
        thoracicMesh.position.set(0, -spec.chestDepth * 0.16, -spec.bodyLen * 0.04)
        thoracicMesh.name = f"{text(name)}.thoracicMesh"
        thoracicBaseScale = thoracicMesh.scale.clone()

        if swatchSpec.pattern == "tuxedo":
            bib = K.egg(thoracic, mats.secondary, 0, -spec.chestDepth * 0.20, spec.bodyLen * 0.16, spec.chestW * 0.34,
                spec.chestDepth * 0.34, spec.bodyLen * 0.12, 14)
            bib.name = f"{text(name)}.chestBib"
        elif swatchSpec.pattern == "tabby":
            for sIdx in range(3):
                zOff = (-0.12 + sIdx * 0.11) * spec.bodyLen
                stripe = K.egg(thoracic, mats.secondary, 0, spec.chestDepth * 0.10, zOff, spec.chestW * 0.46,
                    spec.chestDepth * 0.22, spec.bodyLen * 0.036, 12)
                stripe.name = f"{text(name)}.stripe.{sIdx}"

    # Sculpted neck
    neckMesh = K.lathe(neck, mats.primary, [[0, -0.012], [spec.headR * 0.72, 0.0], [spec.headR * 0.68,
        spec.neckLen * 0.5], [spec.headR * 0.60, spec.neckLen * 0.96], [0, spec.neckLen * 1.04]], 0, 0, 0, 14)
    neckMesh.rotation.x = math.atan2(raw.headOffsetZ, raw.headOffsetY)
    neckMesh.name = f"{text(name)}.neckMesh"

    # Sculpted head + species-distinct muzzle + nose + ears
    skull = K.egg(head, mats.primary, 0, 0, 0, spec.headR * 0.96, spec.headR * 0.90, spec.headR * 1.04,
        36 if feline else 18)
    skull.name = f"{text(name)}.skull"

    muzzleMat = mats.secondary if swatchSpec.pattern == "tuxedo" else mats.primary
    muzzle = buildTorsoLathe(K, head, muzzleMat, spec.muzzleLen * 1.35, spec.muzzleW * 0.56,
        spec.muzzleW * (0.46 if species == "cat" else 0.52), 0.96, 0.88 if variant == "terrier" else 0.64
        if variant == "hound" else 0.72, 14)
    muzzle.position.set(0, -spec.headR * 0.18, spec.headR * 0.78 + spec.muzzleLen * 0.36)
    muzzle.name = f"{text(name)}.muzzle"

    nose = K.egg(head, mats.nose, 0, -spec.headR * 0.08, spec.headR * 0.92 + spec.muzzleLen * 0.88, spec.muzzleW * 0.24,
        spec.muzzleW * 0.18, spec.muzzleW * 0.20, 10)
    nose.name = f"{text(name)}.nose"

    earR = buildEar(K, head, mats.primary, mats.secondary, spec, -1, name)
    earL = buildEar(K, head, mats.primary, mats.secondary, spec, 1, name)
    van = swatchSpec.pattern == "van"
    if feline:
        catEars(spec, mats, skull, [earR, earL], van)
    tagHead(head, Obj(id=f"{text(name)}.head", radius=spec.headR * scale))

    # Named anchors (`petZone` on dorsal withers crest, `crown` on head top)
    petZone = K.anchor(thoracic, f"{text(name)}.petZone", 0, raw.petZoneOffsetY, raw.petZoneOffsetZ)
    crown = K.anchor(head, f"{text(name)}.crown", 0, spec.headR * 0.96, 0)

    # ── 3-Segment Articulated Tail (`tail0 -> tail1 -> tail2`) ────────────────
    tail0 = K.dynamic(pelvis, f"{text(name)}.tail0", 0, raw.tailRootY, raw.tailRootZ)
    tail0.rotation.order = "YXZ"
    tail1 = K.dynamic(tail0, f"{text(name)}.tail1", 0, 0, -raw.tailSegLen)
    tail1.rotation.order = "YXZ"
    tail2 = K.dynamic(tail1, f"{text(name)}.tail2", 0, 0, -raw.tailSegLen)
    tail2.rotation.order = "YXZ"
    tailNodes = [tail0, tail1, tail2]
    tailRadii = [[spec.tailRadius * 1.05, spec.tailRadius * 0.92], [spec.tailRadius * 0.90, spec.tailRadius * 0.72],
        [spec.tailRadius * 0.70, spec.tailRadius * 0.38]]
    for ti in range(3):
        r0, r1 = take(tailRadii[ti], 2)
        segMat = mats.secondary if ti == 2 and swatchSpec.pattern == "tuxedo" else mats.primary
        seg = catTail(K, tailNodes[ti], spec, mats, ti, van) if feline else K.lathe(tailNodes[ti], segMat, [[0, -0.004],
            [r0 * 0.85, 0], [r0, raw.tailSegLen * 0.25], [lerp(r0, r1, 0.5), raw.tailSegLen * 0.62], [r1 * 0.88,
            raw.tailSegLen * 0.94], [0, raw.tailSegLen + 0.004]], 0, 0, 0, 10)
        # Point along -Z in tailNode-local space (rotateX(-pi/2) maps +Y -> -Z).
        seg.rotation.x = -pi / 2
        seg.name = f"{text(name)}.tailSeg{ti}"

    # ── 4 Articulated Legs (0:RH, 1:LH, 2:RF, 3:LF) ───────────────────────────
    def V(x=undefined, y=undefined, z=undefined):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        return T.Vector3(x, y, z)
    legDefs = [Obj(index=0, label="RH", side=-1, isFore=False), Obj(index=1, label="LH", side=1, isFore=False),
        Obj(index=2, label="RF", side=-1, isFore=True), Obj(index=3, label="LF", side=1, isFore=True)]

    pawMat = mats.secondary if swatchSpec.pattern == "tuxedo" else mats.primary
    def fn(opts):
        index, label, side, isFore = opts.index, opts.label, opts.side, opts.isFore
        start = K.anchor(thoracic if isFore else pelvis, f"{text(name)}.{text(label)}.socket",
            side * (raw.shoulderX if isFore else raw.hipX), raw.shoulderSocketLocalY if isFore else raw.hipSocketLocalY,
            0)

        rLeg = spec.legRadius
        upper = buildLimbSegment(K, body, mats.primary, rLeg * (1.24 if isFore else 1.48),
            rLeg * (0.94 if isFore else 1.06), 12)
        lower = buildLimbSegment(K, body, mats.primary, rLeg * 0.94, rLeg * 0.72, 12)
        meta = None if isFore else buildLimbSegment(K, body, pawMat, rLeg * 0.74, rLeg * 0.64, 10)

        hipBall = K.egg(body, mats.primary, 0, 0, 0, rLeg * 1.18, rLeg * 1.18, rLeg * 1.18, 10)
        midBall = K.egg(body, mats.primary, 0, 0, 0, rLeg * 0.94, rLeg * 0.94, rLeg * 0.94, 10)
        hockBall = None if isFore else K.egg(body, mats.primary, 0, 0, 0, rLeg * 0.74, rLeg * 0.74, rLeg * 0.74, 10)

        end = K.dynamic(body, f"{text(name)}.{text(label)}.ankle")
        end.rotation.order = "YXZ"
        pawMesh = buildPawMesh(K, end, pawMat, spec.pawR, spec.pawH, spec.pawLen, f"{text(name)}.{text(label)}.paw")

        upper.name = f"{text(name)}.{text(label)}.upper"
        lower.name = f"{text(name)}.{text(label)}.lower"
        hipBall.name = f"{text(name)}.{text(label)}.socketBall"
        midBall.name = f"{text(name)}.{text(label)}.midBall"
        if meta:
            meta.name = f"{text(name)}.{text(label)}.metatarsus"
        if hockBall:
            hockBall.name = f"{text(name)}.{text(label)}.hockBall"

        # Pre-allocated zero-GC scratch buffers per leg
        origin = V()
        kneeV = V()
        hockV = V()
        effV = V()
        _dirV = V()
        _poleV = V()
        _upV = V()
        _acrossV = V()
        _oArr = [0, 0, 0]
        _tArr = [0, 0, 0]
        _refArr = [0, 0, 1]
        _ikOut = Obj(mid=[0, 0, 0], end=[0, 0, 0], upperDir=[0, 0, 0], lowerDir=[0, 0, 0], bendDir=[0, 0, 0], rawDist=0,
            effDist=0, upperAngle=0, hingeAngle=0, softClamped=False)

        leg = Obj(index=index, label=label, side=side, isFore=isFore, start=start, upper=upper, lower=lower, meta=meta,
            hipBall=hipBall, midBall=midBall, hockBall=hockBall, end=end, pawMesh=pawMesh, 
# Body-local solved joints
origin=origin, knee=kneeV, elbow=kneeV, hock=hockV, eff=effV, residual=0, softClamped=False)

        def solve(targetBody, yawLocal=undefined, stifleFlare=undefined, *_):
            if stifleFlare is undefined:
                stifleFlare = 0
            start.getWorldPosition(origin)
            body.worldToLocal(origin)

            put(_oArr, 0, origin.x)
            put(_oArr, 1, origin.y)
            put(_oArr, 2, origin.z)
            put(_tArr, 0, targetBody.x)
            put(_tArr, 1, targetBody.y)
            put(_tArr, 2, targetBody.z)

            sY = math.sin(yawLocal)
            cY = math.cos(yawLocal)

            if isFore:
                # A paw reaching up to the cheek folds back on itself. Keep the
                # elbow low and outside the ribcage as the wrist rises past it.
                fold = glide(0.31, 0.86, div(targetBody.y, spec.shoulderH)) if feline else 0
                lx = side * (0.04 + 0.56 * fold)
                lz = -1 + 1.12 * fold
                put(_refArr, 0, lx * cY + lz * sY)
                put(_refArr, 1, -fold)
                put(_refArr, 2, -lx * sY + lz * cY)
                softZone = 0.002 * (raw.humerus + raw.radius)
                solve2BoneSoftIK(_oArr, _tArr, raw.humerus, raw.radius, 0, Obj(limbType="leg", refVector=_refArr,
                    softZone=softZone), _ikOut)

                kneeV.set(_ikOut.mid[0], _ikOut.mid[1], _ikOut.mid[2])
                effV.set(_ikOut.end[0], _ikOut.end[1], _ikOut.end[2])

                # Analytical elbow-floor circle clamp: preserves exact humerus & radius lengths while keeping elbow >= floor
                minElbowY = spec.legRadius * 1.12
                if kneeV.y < minElbowY:
                    _dirV.subVectors(effV, origin)
                    len_ = max(1e-5, _dirV.length())
                    _dirV.divideScalar(len_)
                    along = (raw.humerus * raw.humerus - raw.radius * raw.radius + len_ * len_) / (2 * len_)
                    rad = math.sqrt(max(0, raw.humerus * raw.humerus - along * along))
                    _upV.set(0, 1, 0).addScaledVector(_dirV, -_dirV.y)
                    spanU = _upV.length()
                    if rad > 1e-4 and spanU > 0.05:
                        _upV.divideScalar(spanU)
                        _acrossV.crossVectors(_dirV, _upV).normalize()
                        needDot = clamp((minElbowY - origin.y - along * _dirV.y) / (rad * spanU), -1, 0.995)
                        curBack = _acrossV.x * _refArr[0] + _acrossV.y * _refArr[1] + _acrossV.z * _refArr[2]
                        turn = 1 if curBack >= 0 else -1
                        _poleV.copy(_upV).multiplyScalar(needDot).addScaledVector(_acrossV, turn * math.sqrt(max(0,
                            1 - needDot * needDot)))
                        kneeV.copy(origin).addScaledVector(_dirV, along).addScaledVector(_poleV, rad)

                hockV.copy(effV)
                leg.residual = abs(_ikOut.rawDist - _ikOut.effDist)
                leg.softClamped = _ikOut.softClamped

                K.span(upper, origin, kneeV)
                K.span(lower, kneeV, effV)
                hipBall.position.copy(origin)
                midBall.position.copy(kneeV)
                end.position.copy(effV)
            else:
                # Digitigrade hind-leg pantograph 2-bone IK `(L1 + L3, L2)`:
                # Metatarsus (L3) stays strictly parallel to femur (L1).
                # Knee/stifle points FORWARD (+Z) with optional lateral flare during sit;
                # hock points BACK (-Z).
                lx = side * max(0.02, stifleFlare)
                lz = 1.0
                put(_refArr, 0, lx * cY + lz * sY)
                put(_refArr, 1, 0)
                put(_refArr, 2, -lx * sY + lz * cY)
                softZone = 0.002 * (raw.hindEff1 + raw.hindEff2)
                solve2BoneSoftIK(_oArr, _tArr, raw.hindEff1, raw.hindEff2, 0, Obj(limbType="leg", refVector=_refArr,
                    softZone=softZone), _ikOut)

                ux = _ikOut.upperDir[0]
                uy = _ikOut.upperDir[1]
                uz = _ikOut.upperDir[2]
                effV.set(_ikOut.end[0], _ikOut.end[1], _ikOut.end[2])
                kneeV.set(origin.x + raw.femur * ux, origin.y + raw.femur * uy, origin.z + raw.femur * uz)
                hockV.set(effV.x - raw.metatarsus * ux, effV.y - raw.metatarsus * uy, effV.z - raw.metatarsus * uz)

                # Keep hock strictly above floor during extreme crouched/curled poses by rotating bend plane laterally
                minHockY = spec.legRadius * 0.85
                if hockV.y < minHockY:
                    _dirV.subVectors(effV, origin)
                    len_ = max(1e-5, _dirV.length())
                    _dirV.divideScalar(len_)
                    L1e = raw.hindEff1
                    L2e = raw.hindEff2
                    along = (L1e * L1e - L2e * L2e + len_ * len_) / (2 * len_)
                    rad = math.sqrt(max(0, L1e * L1e - along * along))
                    _upV.set(0, 1, 0).addScaledVector(_dirV, -_dirV.y)
                    spanU = _upV.length()
                    if rad > 1e-4 and spanU > 0.05:
                        _upV.divideScalar(spanU)
                        _acrossV.crossVectors(_dirV, _upV).normalize()
                        maxUy = div(effV.y - minHockY, raw.metatarsus)
                        maxDot = clamp((maxUy * L1e - along * _dirV.y) / (rad * spanU), -0.995, 0.995)
                        curLat = _acrossV.x * _refArr[0] + _acrossV.y * _refArr[1] + _acrossV.z * _refArr[2]
                        turn = 1 if curLat >= 0 else -1
                        _poleV.copy(_upV).multiplyScalar(maxDot).addScaledVector(_acrossV, turn * math.sqrt(max(0,
                            1 - maxDot * maxDot)))
                        ux = div(along * _dirV.x + rad * _poleV.x, L1e)
                        uy = div(along * _dirV.y + rad * _poleV.y, L1e)
                        uz = div(along * _dirV.z + rad * _poleV.z, L1e)
                        kneeV.set(origin.x + raw.femur * ux, origin.y + raw.femur * uy, origin.z + raw.femur * uz)
                        hockV.set(effV.x - raw.metatarsus * ux, effV.y - raw.metatarsus * uy,
                            effV.z - raw.metatarsus * uz)

                leg.residual = abs(_ikOut.rawDist - _ikOut.effDist)
                leg.softClamped = _ikOut.softClamped

                K.span(upper, origin, kneeV)
                K.span(lower, kneeV, hockV)
                K.span(meta, hockV, effV)
                hipBall.position.copy(origin)
                midBall.position.copy(kneeV)
                hockBall.position.copy(hockV)
                end.position.copy(effV)
            return leg
        leg.solve = solve

        return leg
    legs = [fn(v) for v in legDefs]

    # Retain the individual contact volumes for placement and for existing
    # callers using paw, muzzle and bone handles. Draw the continuous skin.
    if feline:
        def fn_2(o, *_):
            if get(o, "isMesh"):
                o.visible = False
                o.userData.nxContactProxy = True
        body.traverse(fn_2)
    mantle = catBody(K, body, spec, mats, swatchSpec.pattern, name, Obj(pelvis=pelvis, lumbar=lumbar, head=head,
        tail=tailNodes, legs=legs, ears=[earR, earL])) if feline else None

    # Mark EVERY mesh under pet.root with `nxNoBake = true` so bakeStaticGroup skips all pet meshes!
    def fn_3(o, *_):
        if get(o, "isMesh"):
            o.userData.nxNoBake = True
    root.traverse(fn_3)

    # ── Live State & Zero-GC `applyPose` ──────────────────────────────────────
    state = Obj(feet=[Obj(index=idx, label=legDefs[idx].label, contact=V(), soleY=0, soleWorldY=0, planted=True,
        residual=0, pitch=0) for idx in [0, 1, 2, 3]], petZone=V(), headCenter=V())

    mLocal = T.Matrix4()
    mInv = T.Matrix4()
    mEndStage = T.Matrix4()
    mEndWorld = T.Matrix4()
    tmpA = V()
    tmpB = V()
    solePt = V()

    lastPose = None

    def applyPose(pose, *_):
        nonlocal lastPose
        r = pose.root
        b = pose.body
        sp = pose.spine
        nk = pose.neck
        hd = pose.head

        root.position.set(r.x, r.y if truthy(r.y) else 0, r.z)
        root.rotation.set(0, r.yaw or 0, 0)

        pelvis.position.set(div(b.dx or 0, scale), raw.pelvisY + div(b.dy or 0, scale),
            -spec.bodyLen * 0.5 + div(b.dz or 0, scale))
        pelvis.rotation.set(b.pitch or 0, b.yaw or 0, b.roll or 0)

        lum = get(sp, "lumbar") or Obj(pitch=0, yaw=0, roll=0)
        tho = get(sp, "thoracic") or Obj(pitch=0, yaw=0, roll=0)
        chord = spineChord(spec, pelvis.rotation.x)
        lumbar.position.z = raw.lumbarZ * chord
        thoracic.position.z = raw.thoracicZ * chord
        lumbar.rotation.set(lum.pitch or 0, lum.yaw or 0, lum.roll or 0)
        thoracic.rotation.set(tho.pitch or 0, tho.yaw or 0, tho.roll or 0)

        # Respiratory ribcage expansion (strictly positive scale)
        exp = clamp(get(sp, "chestExpand") or 0, -0.04, 0.08)
        if not feline:
            thoracicMesh.scale.set(thoracicBaseScale.x * (1 + exp), thoracicBaseScale.y,
                thoracicBaseScale.z * (1 + exp * 1.15))

        neck.rotation.set(get(nk, "pitch") or 0, get(nk, "yaw") or 0, get(nk, "roll") or 0)
        head.rotation.set(get(hd, "pitch") or 0, get(hd, "yaw") or 0, get(hd, "roll") or 0)

        earLPose = get(pose.ears, "left")
        earRPose = get(pose.ears, "right")
        earL.rotation.set(get(earLPose, "pitch") or 0, get(earLPose, "yaw") or 0, get(earLPose, "roll") or 0)
        earR.rotation.set(get(earRPose, "pitch") or 0, get(earRPose, "yaw") or 0, get(earRPose, "roll") or 0)

        tailPose = pose.tail
        for ti in range(3):
            tp = get(tailPose, ti)
            tailNodes[ti].rotation.set(get(tp, "pitch") or 0, get(tp, "yaw") or 0, get(tp, "roll") or 0)

        root.updateMatrix()
        body.updateMatrix()
        mLocal.multiplyMatrices(root.matrix, body.matrix)
        mInv.copy(mLocal).invert()
        root.updateWorldMatrix(True, True)

        for i in range(4):
            f = pose.feet[i]
            leg = legs[i]
            yawLocal = wrapAngle(default(r.yaw if nil(f.yaw) else f.yaw, 0) - (r.yaw or 0))
            pitch = f.pitch or 0

            # Convert stage paw-pad contact position -> stage ankle position -> body-local target
            fx = math.sin(default(r.yaw if nil(f.yaw) else f.yaw, 0))
            fz = math.cos(default(r.yaw if nil(f.yaw) else f.yaw, 0))
            ankleUp = dims.pawH * math.cos(pitch)
            ankleAlong = dims.pawH * math.sin(pitch)
            tmpA.set(f.pos[0] + fx * ankleAlong, f.pos[1] + ankleUp, f.pos[2] + fz * ankleAlong)
            tmpB.copy(tmpA).applyMatrix4(mInv)

            leg.solve(tmpB, yawLocal, f.stifleFlare or 0)
            leg.end.rotation.set(pitch, yawLocal, 0)
            leg.end.updateMatrix()

            mEndStage.multiplyMatrices(mLocal, leg.end.matrix)
            mEndWorld.multiplyMatrices(body.matrixWorld, leg.end.matrix)

            minSoleStageY = math.inf
            minSoleWorldY = math.inf
            zBack = -spec.pawLen * 0.36
            zFront = spec.pawLen * 0.58
            for lz in [zBack, 0, zFront]:
                solePt.set(0, -spec.pawH, lz).applyMatrix4(mEndStage)
                if solePt.y < minSoleStageY:
                    minSoleStageY = solePt.y
                solePt.set(0, -spec.pawH, lz).applyMatrix4(mEndWorld)
                if solePt.y < minSoleWorldY:
                    minSoleWorldY = solePt.y

            solePt.set(0, -spec.pawH, 0).applyMatrix4(mEndStage)
            st = state.feet[i]
            st.contact.set(solePt.x, minSoleStageY, solePt.z)
            st.soleY = minSoleStageY
            st.soleWorldY = minSoleWorldY
            st.planted = bool(f.planted)
            st.residual = leg.residual * scale
            st.pitch = pitch

        if mantle:
            mantle(exp, glide(0.25, 1.1, -pelvis.rotation.x), chord)
        root.updateWorldMatrix(False, True)
        petZone.getWorldPosition(state.petZone)
        head.getWorldPosition(state.headCenter)
        if root.parent:
            root.parent.worldToLocal(state.petZone)
            root.parent.worldToLocal(state.headCenter)

        lastPose = pose
        return pose

    def restPose(rootSpec=undefined, *_):
        """Neutral standing pose for a root placement. Pure function of its arguments."""
        if rootSpec is undefined:
            rootSpec = Obj(x=0, y=0, z=0, yaw=0)
        r = Obj(x=rootSpec.x if truthy(rootSpec.x) else 0, y=rootSpec.y if truthy(rootSpec.y) else 0,
            z=rootSpec.z if truthy(rootSpec.z) else 0, yaw=rootSpec.yaw or 0)
        halfLen = dims.bodyLen * 0.5
        feet = [Obj(pos=rootPoint(r, -dims.hipX, 0, -halfLen), yaw=r.yaw, pitch=0, planted=True, contact=1,
            stifleFlare=0), Obj(pos=rootPoint(r, dims.hipX, 0, -halfLen), yaw=r.yaw, pitch=0, planted=True, contact=1,
            stifleFlare=0), Obj(pos=rootPoint(r, -dims.shoulderX, 0, halfLen), yaw=r.yaw, pitch=0, planted=True,
            contact=1, stifleFlare=0), Obj(pos=rootPoint(r, dims.shoulderX, 0, halfLen), yaw=r.yaw, pitch=0,
            planted=True, contact=1, stifleFlare=0)]
        return Obj(root=r, body=Obj(dx=0, dy=0, dz=0, pitch=0, yaw=0, roll=0), spine=Obj(lumbar=Obj(pitch=0, yaw=0,
            roll=0), thoracic=Obj(pitch=0, yaw=0, roll=0), chestExpand=0), neck=Obj(pitch=0, yaw=0, roll=0),
            head=Obj(pitch=0, yaw=0, roll=0), ears=Obj(left=Obj(pitch=0, yaw=0, roll=0), right=Obj(pitch=0, yaw=0,
            roll=0)), tail=[Obj(pitch=spec.tailCarriage, yaw=0, roll=0), Obj(pitch=spec.tailCarriage * 0.35, yaw=0,
            roll=0), Obj(pitch=spec.tailCarriage * 0.20, yaw=0, roll=0)], feet=feet)

    applyPose(restPose(Obj(x=x0, y=y0, z=z0, yaw=yaw0)))

    anchors = freeze_data(Obj(petZone=petZone, crown=crown))
    def pose(*_):
        return lastPose
    def stagePoint(obj, out=undefined, *_):
        if out is undefined:
            out = V()
        obj.getWorldPosition(out)
        return root.parent.worldToLocal(out) if root.parent else out
    pet = with_getters(Obj(name=name, species=species, variant=variant, spec=spec, speciesDef=speciesDef, scale=scale,
        dims=dims, root=root, body=body, pelvis=pelvis, lumbar=lumbar, thoracic=thoracic, neck=neck, head=head,
        ears=freeze_data(Obj(right=earR, left=earL)), tail=freeze_data(tailNodes), legs=freeze_data(legs),
        anchors=anchors, state=state, capsuleCount=PET_CAPSULE_COUNT, capsuleStride=PET_CAPSULE_STRIDE,
        restPose=restPose, applyPose=applyPose, pose=undefined, stagePoint=stagePoint), pose=pose)

    root.userData.pet = pet
    root.userData.anchors = anchors
    return pet

def createCat(K, parent, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return createPet(K, parent, merge(opts, species="cat"))

def createDog(K=undefined, parent=undefined, opts=undefined, *_):
    if opts is undefined:
        opts = Obj()
    return createPet(K, parent, merge(opts, species="dog"))

# ── Pose Cloning & Blending ─────────────────────────────────────────────────
def clonePetPose(p, *_):
    return Obj(root=Obj(x=p.root.x, y=p.root.y if truthy(p.root.y) else 0, z=p.root.z, yaw=p.root.yaw or 0),
        body=Obj(dx=p.body.dx or 0, dy=p.body.dy or 0, dz=p.body.dz or 0, pitch=p.body.pitch or 0, yaw=p.body.yaw or 0,
        roll=p.body.roll or 0), spine=Obj(lumbar=Obj(pitch=get(get(p.spine, "lumbar"), "pitch") or 0,
        yaw=get(get(p.spine, "lumbar"), "yaw") or 0, roll=get(get(p.spine, "lumbar"), "roll") or 0),
        thoracic=Obj(pitch=get(get(p.spine, "thoracic"), "pitch") or 0, yaw=get(get(p.spine, "thoracic"), "yaw") or 0,
        roll=get(get(p.spine, "thoracic"), "roll") or 0), chestExpand=get(p.spine, "chestExpand") or 0),
        neck=Obj(pitch=get(p.neck, "pitch") or 0, yaw=get(p.neck, "yaw") or 0, roll=get(p.neck, "roll") or 0),
        head=Obj(pitch=get(p.head, "pitch") or 0, yaw=get(p.head, "yaw") or 0, roll=get(p.head, "roll") or 0),
        ears=Obj(left=Obj(pitch=get(get(p.ears, "left"), "pitch") or 0, yaw=get(get(p.ears, "left"), "yaw") or 0,
        roll=get(get(p.ears, "left"), "roll") or 0), right=Obj(pitch=get(get(p.ears, "right"), "pitch") or 0,
        yaw=get(get(p.ears, "right"), "yaw") or 0, roll=get(get(p.ears, "right"), "roll") or 0)),
        tail=[Obj(pitch=get(get(p.tail, i), "pitch") or 0, yaw=get(get(p.tail, i), "yaw") or 0, roll=get(get(p.tail, i),
        "roll") or 0) for i in [0, 1, 2]], feet=[Obj(pos=slice_of(p.feet[i].pos), yaw=default(p.root.yaw
        if nil(p.feet[i].yaw) else p.feet[i].yaw, 0), pitch=p.feet[i].pitch or 0, planted=bool(p.feet[i].planted),
        contact=(1 if p.feet[i].planted else 0) if nil(p.feet[i].contact) else p.feet[i].contact,
        stifleFlare=p.feet[i].stifleFlare or 0) for i in [0, 1, 2, 3]])

def blendPetPose(a, b, w, *_):
    if w <= 0:
        return clonePetPose(a)
    if w >= 1:
        return clonePetPose(b)
    def num(x, y):
        return lerp(x or 0, y or 0, w)
    def rot(p, q=undefined):
        return Obj(pitch=num(get(p, "pitch"), get(q, "pitch")), yaw=lerpAngle(get(p, "yaw") or 0, get(q, "yaw") or 0,
            w), roll=num(get(p, "roll"), get(q, "roll")))
    def fn(i):
        fa = a.feet[i]
        fb = b.feet[i]
        samePos = math.hypot(fa.pos[0] - fb.pos[0], fa.pos[1] - fb.pos[1], fa.pos[2] - fb.pos[2]) < 1e-9
        return Obj(pos=[lerp(fa.pos[0], fb.pos[0], w), lerp(fa.pos[1], fb.pos[1], w), lerp(fa.pos[2], fb.pos[2], w)],
            yaw=lerpAngle(default(a.root.yaw if nil(fa.yaw) else fa.yaw, 0), default(b.root.yaw if nil(fb.yaw)
            else fb.yaw, 0), w), pitch=num(fa.pitch, fb.pitch), planted=bool(fa.planted and fb.planted and samePos),
            contact=num((1 if fa.planted else 0) if nil(fa.contact) else fa.contact,
            (1 if fb.planted else 0) if nil(fb.contact) else fb.contact), stifleFlare=num(fa.stifleFlare,
            fb.stifleFlare))
    return Obj(root=Obj(x=num(a.root.x, b.root.x), y=num(a.root.y, b.root.y), z=num(a.root.z, b.root.z),
        yaw=lerpAngle(a.root.yaw or 0, b.root.yaw or 0, w)), body=merge(Obj(dx=num(a.body.dx, b.body.dx),
        dy=num(a.body.dy, b.body.dy), dz=num(a.body.dz, b.body.dz)), rot(a.body, b.body)),
        spine=Obj(lumbar=rot(get(a.spine, "lumbar"), get(b.spine, "lumbar")), thoracic=rot(get(a.spine, "thoracic"),
        get(b.spine, "thoracic")), chestExpand=num(get(a.spine, "chestExpand"), get(b.spine, "chestExpand"))),
        neck=rot(a.neck, b.neck), head=rot(a.head, b.head), ears=Obj(left=rot(get(a.ears, "left"), get(b.ears, "left")),
        right=rot(get(a.ears, "right"), get(b.ears, "right"))), tail=[rot(get(a.tail, i), get(b.tail, i)) for i in [0,
        1, 2]], feet=[fn(v) for v in [0, 1, 2, 3]])

# ── Stride-8 Collision Capsule Extraction (Zero-GC Into Float64Array) ───────
_capA = T.Vector3()
_capB = T.Vector3()

def writeCapsule(buf, idx, ax, ay, az, bx, by, bz, r, partId):
    o = idx * PET_CAPSULE_STRIDE
    buf[o] = ax
    buf[o + 1] = ay
    buf[o + 2] = az
    buf[o + 3] = bx
    buf[o + 4] = by
    buf[o + 5] = bz
    buf[o + 6] = r
    buf[o + 7] = partId

def extractPetCapsules(pet=undefined, outBuf=None, *_):
    """Packs body + head + 4 legs into a stride-8 capsule buffer `[ax,ay,az,bx,by,bz,r,partId]`
    (12 capsules = 96 floats) in world space for collision-gate interoperability.
    """
    needed = PET_CAPSULE_COUNT * PET_CAPSULE_STRIDE
    buf = outBuf or Float64Array(needed)
    if js_length(buf) < needed:
        raise RangeError(f"extractPetCapsules: outBuf length {text(js_length(buf))} < required {needed}")
    pet.root.updateWorldMatrix(True, True)
    s = pet.scale
    sp = pet.spec

    # 0: head + muzzle
    _capA.set(0, 0, -sp.headR * 0.15).applyMatrix4(pet.head.matrixWorld)
    _capB.set(0, -sp.headR * 0.10, sp.headR * 0.72 + sp.muzzleLen * 0.72).applyMatrix4(pet.head.matrixWorld)
    writeCapsule(buf, 0, _capA.x, _capA.y, _capA.z, _capB.x, _capB.y, _capB.z, sp.headR * 0.88 * s, 0)

    # 1: thoracic ribcage
    _capA.set(0, -sp.chestDepth * 0.16, -sp.bodyLen * 0.22).applyMatrix4(pet.thoracic.matrixWorld)
    _capB.set(0, -sp.chestDepth * 0.14, sp.bodyLen * 0.16).applyMatrix4(pet.thoracic.matrixWorld)
    writeCapsule(buf, 1, _capA.x, _capA.y, _capA.z, _capB.x, _capB.y, _capB.z, sp.chestW * 0.48 * s, 1)

    # 2: lumbar abdomen
    _capA.set(0, -sp.chestDepth * 0.10, 0).applyMatrix4(pet.lumbar.matrixWorld)
    _capB.set(0, -sp.chestDepth * 0.10, sp.bodyLen * 0.42).applyMatrix4(pet.lumbar.matrixWorld)
    writeCapsule(buf, 2, _capA.x, _capA.y, _capA.z, _capB.x, _capB.y, _capB.z, sp.waistW * 0.48 * s, 2)

    # 3: pelvis rump
    _capA.set(0, -sp.chestDepth * 0.08, -sp.bodyLen * 0.08).applyMatrix4(pet.pelvis.matrixWorld)
    _capB.set(0, -sp.chestDepth * 0.08, sp.bodyLen * 0.26).applyMatrix4(pet.pelvis.matrixWorld)
    writeCapsule(buf, 3, _capA.x, _capA.y, _capA.z, _capB.x, _capB.y, _capB.z, sp.pelvisW * 0.48 * s, 3)

    # 4..11: 4 legs (2 capsules per leg: upper + lower)
    rUpper = sp.legRadius * 1.15 * s
    rLower = sp.legRadius * 0.85 * s
    for i in range(4):
        leg = pet.legs[i]
        baseIdx = 4 + i * 2
        leg.hipBall.getWorldPosition(_capA)
        leg.midBall.getWorldPosition(_capB)
        writeCapsule(buf, baseIdx, _capA.x, _capA.y, _capA.z, _capB.x, _capB.y, _capB.z, rUpper, baseIdx)

        leg.midBall.getWorldPosition(_capA)
        leg.end.getWorldPosition(_capB)
        writeCapsule(buf, baseIdx + 1, _capA.x, _capA.y, _capA.z, _capB.x, _capB.y, _capB.z, rLower, baseIdx + 1)

    return buf

# ── Alexander Froude Stride Law & Quadruped Gait Evaluator ──────────────────
def wrap01(x):
    r = x - math.floor(x)
    return r + 1 if r < 0 else r

def evalQuadrupedGait(phase, gaitName=undefined, opts=undefined, *_):
    """Evaluates Alexander Froude stride law (`Fr = v^2 / (g * h_hip)`, `lambda = 2.3 * Fr^0.3`)
    and exact Hildebrand 4-foot quadruped gait phase state at continuous cycle `phase`.
    """
    if gaitName is undefined:
        gaitName = "walk"
    if opts is undefined:
        opts = Obj()
    gaitSpec = PET_GAITS[gaitName] if isinstance(gaitName, str) else gaitName
    if not gaitSpec or not isinstance(gaitSpec.phases, list):
        raise RangeError(f"evalQuadrupedGait: unknown gait \"{gaitName}\"")
    hHip = max(0.05, default(opts.hHip, 0.35))
    speed = max(0, (1.55 if gaitSpec.name == "trot" else 0.78) if nil(opts.speed) else opts.speed)
    dutyFactor = clamp(gaitSpec.dutyFactor if nil(opts.dutyFactor) else opts.dutyFactor, 0.25, 0.85)
    liftRatio = max(0, default(opts.liftRatio, 0.15))

    # Alexander (1976) dynamic similarity Froude stride law
    froude = speed * speed / (GRAVITY * hHip)
    lambda_ = 2.3 * power(froude, 0.3) if froude > 1e-9 else 0
    strideLen = default(opts.strideLen, lambda_ * hHip)
    strideFreq = speed / strideLen if strideLen > 1e-6 and speed > 1e-6 else 0

    def fn(i):
        phi = wrap01(phase - gaitSpec.phases[i])
        planted = phi < dutyFactor
        stanceU = div(phi, dutyFactor) if planted else 0
        swingU = 0 if planted else div(phi - dutyFactor, 1 - dutyFactor)
        lift = 0 if planted else liftRatio * hHip * math.sin(pi * swingU) ** 2
        along = 0.5 - stanceU if planted else -0.5 + minJerk(swingU)
        return Obj(index=i, phase=phi, planted=planted, contact=1 if planted else 0, stanceU=stanceU, swingU=swingU,
            lift=lift, along=along)
    feet = [fn(v) for v in [0, 1, 2, 3]]

    cycleRad = tau * phase
    isTrot = gaitSpec.name == "trot"
    bodyBob = (0.032 if isTrot else 0.016) * hHip * math.cos(2 * cycleRad)
    spinePitch = (0.045 if isTrot else 0.028) * math.sin(2 * cycleRad)
    spineYaw = (0.040 if isTrot else 0.065) * math.sin(cycleRad)
    bodyRoll = (0.025 if isTrot else 0.038) * math.sin(cycleRad)

    return Obj({"gait": gaitSpec.name, "phase": wrap01(phase), "dutyFactor": dutyFactor, "froude": froude,
        "lambda": lambda_, "strideLen": strideLen, "strideFreq": strideFreq, "speed": speed, "hHip": hHip, "feet": feet,
        "bodyBob": bodyBob, "spinePitch": spinePitch, "spineYaw": spineYaw, "bodyRoll": bodyRoll})

# ── Pure Forward-Kinematics Helpers (Zero Scene-Graph Side Effects) ─────────
_fkMatRoot = T.Matrix4()
_fkMatBody = T.Matrix4()
_fkMatPelvis = T.Matrix4()
_fkMatLumbar = T.Matrix4()
_fkMatThoracic = T.Matrix4()
_fkMatNeck = T.Matrix4()
_fkMatHead = T.Matrix4()
_fkMatTmp = T.Matrix4()
_fkEuler = T.Euler(0, 0, 0, "YXZ")
_fkQuat = T.Quaternion()
_fkPos = T.Vector3()
_fkScale = T.Vector3()

def composeNode(px, py, pz, rx, ry, rz, sx, sy, sz, outMat):
    _fkPos.set(px, py, pz)
    _fkEuler.set(rx, ry, rz, "YXZ")
    _fkQuat.setFromEuler(_fkEuler)
    _fkScale.set(sx, sy, sz)
    return outMat.compose(_fkPos, _fkQuat, _fkScale)

def evalPetPoseFK(pet, petPose):
    """Pure stage-frame FK for pet anchors (`petZone`, `headCenter`, `thoracicCenter`, `pelvisCenter`, `petFwd`)
    directly from a `petPose` object — zero mutation of `pet.root`!
    """
    s = pet.scale
    sp = pet.spec
    raw = pet.dims.raw
    r = petPose.root
    b = petPose.body
    lum = get(petPose.spine, "lumbar") or Obj(pitch=0, yaw=0, roll=0)
    tho = get(petPose.spine, "thoracic") or Obj(pitch=0, yaw=0, roll=0)
    nk = petPose.neck or Obj(pitch=0, yaw=0, roll=0)
    hd = petPose.head or Obj(pitch=0, yaw=0, roll=0)

    composeNode(r.x, r.y if truthy(r.y) else 0, r.z, 0, r.yaw or 0, 0, 1, 1, 1, _fkMatRoot)
    composeNode(0, 0, 0, 0, 0, 0, s, s, s, _fkMatTmp)
    _fkMatBody.multiplyMatrices(_fkMatRoot, _fkMatTmp)

    composeNode(div(b.dx or 0, s), raw.pelvisY + div(b.dy or 0, s), -sp.bodyLen * 0.5 + div(b.dz or 0, s), b.pitch or 0,
        b.yaw or 0, b.roll or 0, 1, 1, 1, _fkMatTmp)
    _fkMatPelvis.multiplyMatrices(_fkMatBody, _fkMatTmp)

    chord = spineChord(sp, b.pitch or 0)
    composeNode(0, 0, raw.lumbarZ * chord, lum.pitch or 0, lum.yaw or 0, lum.roll or 0, 1, 1, 1, _fkMatTmp)
    _fkMatLumbar.multiplyMatrices(_fkMatPelvis, _fkMatTmp)

    composeNode(0, raw.thoracicDY, raw.thoracicZ * chord, tho.pitch or 0, tho.yaw or 0, tho.roll or 0, 1, 1, 1,
        _fkMatTmp)
    _fkMatThoracic.multiplyMatrices(_fkMatLumbar, _fkMatTmp)

    composeNode(0, raw.neckOffsetY, raw.neckOffsetZ, nk.pitch or 0, nk.yaw or 0, nk.roll or 0, 1, 1, 1, _fkMatTmp)
    _fkMatNeck.multiplyMatrices(_fkMatThoracic, _fkMatTmp)

    composeNode(0, raw.headOffsetY, raw.headOffsetZ, hd.pitch or 0, hd.yaw or 0, hd.roll or 0, 1, 1, 1, _fkMatTmp)
    _fkMatHead.multiplyMatrices(_fkMatNeck, _fkMatTmp)

    petZone = T.Vector3(0, raw.petZoneOffsetY, raw.petZoneOffsetZ).applyMatrix4(_fkMatThoracic)
    headCenter = T.Vector3(0, 0, 0).applyMatrix4(_fkMatHead)
    mouth = T.Vector3(0, -sp.headR * 0.3, sp.headR * 0.85 + sp.muzzleLen * 0.85).applyMatrix4(_fkMatHead)
    thoracicCenter = T.Vector3(0, -sp.chestDepth * 0.16, 0).applyMatrix4(_fkMatThoracic)
    pelvisCenter = T.Vector3(0, -sp.chestDepth * 0.08, 0).applyMatrix4(_fkMatPelvis)
    fwdEnd = T.Vector3(0, 0, 1).applyMatrix4(_fkMatThoracic)
    fwdStart = T.Vector3(0, 0, 0).applyMatrix4(_fkMatThoracic)
    petFwd = fwdEnd.sub(fwdStart).normalize()

    return Obj(petZone=petZone, headCenter=headCenter, mouth=mouth, headR=sp.headR * s, thoracicCenter=thoracicCenter,
        pelvisCenter=pelvisCenter, petFwd=petFwd)

def evalHumanPoseFK(human, humanPose):
    """Pure stage-frame FK for human shoulders, hips, and head directly from a `humanPose` object."""
    s = human.dims.scale
    r = humanPose.root
    h = humanPose.hips
    sp = humanPose.spine or Obj(pitch=0, yaw=0, roll=0)
    sd = humanPose.spineDistribution

    lumPitch = sd.lumbar.pitch or 0 if sd else (sp.pitch or 0) * 0.42
    lumYaw = sd.lumbar.yaw or 0 if sd else clamp((sp.yaw or 0) * 0.14, -8 * pi / 180, 8 * pi / 180)
    lumRoll = sd.lumbar.roll or 0 if sd else (sp.roll or 0) * 0.35

    thoPitch = sd.thoracic.pitch or 0 if sd else (sp.pitch or 0) * 0.58
    thoYaw = sd.thoracic.yaw or 0 if sd else (sp.yaw or 0) - lumYaw
    thoRoll = sd.thoracic.roll or 0 if sd else (sp.roll or 0) * 0.65

    composeNode(r.x, r.y if truthy(r.y) else 0, r.z, 0, r.yaw or 0, 0, 1, 1, 1, _fkMatRoot)
    composeNode(0, 0, 0, 0, 0, 0, s, s, s, _fkMatTmp)
    _fkMatBody.multiplyMatrices(_fkMatRoot, _fkMatTmp)

    composeNode(div(h.dx or 0, s), div(h.dy or 0, s), div(h.dz or 0, s), h.pitch or 0, h.yaw or 0, h.roll or 0, 1, 1, 1,
        _fkMatTmp)
    _fkMatPelvis.multiplyMatrices(_fkMatBody, _fkMatTmp)

    composeNode(0, 0, 0, lumPitch, lumYaw, lumRoll, 1, 1, 1, _fkMatTmp)
    _fkMatLumbar.multiplyMatrices(_fkMatPelvis, _fkMatTmp)

    composeNode(0, RIG.lumbarY + div(humanPose.chestLift or 0, s), 0, thoPitch, thoYaw, thoRoll, 1, 1, 1, _fkMatTmp)
    _fkMatThoracic.multiplyMatrices(_fkMatLumbar, _fkMatTmp)

    shoulders = [T.Vector3(-RIG.shoulderX * human.build, RIG.shoulderY - RIG.lumbarY, 0).applyMatrix4(_fkMatThoracic),
        T.Vector3(RIG.shoulderX * human.build, RIG.shoulderY - RIG.lumbarY, 0).applyMatrix4(_fkMatThoracic)]
    hips = [T.Vector3(-RIG.hipX, 0, 0).applyMatrix4(_fkMatPelvis), T.Vector3(RIG.hipX, 0, 0).applyMatrix4(_fkMatPelvis)]
    headPos = T.Vector3(0, RIG.cervicalY + RIG.headFromCervicalY, 0.008).applyMatrix4(_fkMatThoracic)
    return Obj(shoulders=shoulders, hips=hips, headPos=headPos)

# ── Frame-Pure Motion Controllers ───────────────────────────────────────────
def posePetIdle(pet, base, preset=undefined, t=undefined, opts=undefined, *_):
    """Living pet idle: asymmetric respiration, deterministic ear twitches,
    species-specific tail dynamics (cat S-wave / dog joyful wag), and clamped
    gaze tracking (`±90°`) with strong cat gaze stabilization (~0.85).
    """
    if preset is undefined:
        preset = "calm"
    if t is undefined:
        t = 0
    if opts is undefined:
        opts = Obj()
    out = clonePetPose(base)
    sp = pet.spec
    isCat = pet.species == "cat"
    seed = pet.name if nil(opts.seed) else opts.seed
    amp = clamp(default(opts.amp, 1.0), 0, 1.5)
    gazeStabilize = clamp(pet.speciesDef.gazeStabilize if nil(opts.gazeStabilize) else opts.gazeStabilize, 0, 1)

    presetCfg = Obj(breathMul=1.15, tailFreq=0.55 if isCat else 2.2, tailAmp=0.16 if isCat else 0.22,
        earLift=0.14) if preset == "alert" else Obj(breathMul=1.28, tailFreq=0.85 if isCat else 3.2,
        tailAmp=0.34 if isCat else 0.48, earLift=0.18) if preset == "playful" else Obj(breathMul=0.65,
        tailFreq=0.22 if isCat else 0.45, tailAmp=0.08, earLift=-0.14) if preset == "sleepy" else Obj(breathMul=1.0,
        tailFreq=0.45 if isCat else 1.45, tailAmp=0.24 if isCat else 0.28, earLift=0.0)

    # Ribcage breathing via NEngine's asymmetric evalBreathCycle
    bc = evalBreathCycle(t, Obj(rateHz=pet.speciesDef.breathHz * presetCfg.breathMul, phaseOffset=hash01(seed, 11),
        scale=pet.scale))
    out.spine.chestExpand += 0.032 * amp * bc.breath
    out.spine.thoracic.pitch += -0.018 * amp * (bc.breath - 0.5)

    # Subtle weight shift (only when standing, not seated/curled)
    isStanding = abs(out.body.dy) < 0.04 * pet.scale and abs(out.body.pitch) < 0.15
    if isStanding:
        shift = glide(0.04, 0.01, div(abs(out.body.dy), pet.scale)) * glide(0.15, 0.04,
            abs(out.body.pitch)) if sp.fur else 1
        out.body.dx += 0.005 * pet.scale * amp * math.sin(0.52 * t + hash01(seed, 23) * tau) * shift
        out.body.roll += 0.014 * amp * math.sin(0.52 * t + hash01(seed, 23) * tau) * shift

    # Deterministic seek-safe ear twitches (independent left/right bursts)
    for ei in range(2):
        key = "right" if ei == 0 else "left"
        side = -1 if ei == 0 else 1
        slot = 3.2 + ei * 0.7
        cell = math.floor(t / slot)
        localT = t - cell * slot
        triggerAt = 0.4 + hash01(seed, 71 + cell * 19 + ei * 101) * (slot - 0.9)
        age = localT - triggerAt
        twitchDur = 0.26
        flick = 0
        if age > 0 and age < twitchDur and hash01(seed, 137 + cell * 31 + ei * 53) > 0.35:
            flick = math.sin(pi * (age / twitchDur)) ** 2
        out.ears[key].pitch += (presetCfg.earLift - 0.18 * flick) * amp
        out.ears[key].yaw += side * 0.24 * flick * amp
        out.ears[key].roll += side * 0.14 * flick * amp

    # Species-specific tail motion (cat sinusoidal S-wave vs dog joyful wag)
    wTail = tau * presetCfg.tailFreq
    tailPhase0 = hash01(seed, 47) * tau
    for ti in range(3):
        if isCat:
            # Travelling S-wave along the sleek 3-segment feline tail
            wave = math.sin(wTail * t + tailPhase0 - ti * 1.18)
            liftWave = math.cos(wTail * 0.5 * t + tailPhase0 - ti * 0.9)
            flick = glide(0.18, 0.48, math.sin(0.91 * t + tailPhase0)) * glide(0.62, 0.91,
                math.cos(1.81 * t + tailPhase0))
            moving = lerp(1, 0.035 + 0.97 * flick, glide(0.19, 0.94, -out.body.pitch))
            out.tail[ti].yaw += presetCfg.tailAmp * (0.65 + 0.35 * ti) * wave * amp * moving
            out.tail[ti].pitch += 0.09 * (0.6 + 0.35 * ti) * liftWave * amp
        else:
            # Joyful canine wag with progressive whip toward tip
            wag = math.sin(wTail * t + tailPhase0 - ti * 0.42)
            out.tail[ti].yaw += presetCfg.tailAmp * (0.72 + 0.32 * ti) * wag * amp
            out.tail[ti].pitch += 0.04 * math.cos(2 * wTail * t) * amp

    # Head gaze tracking (`lookAt`, yaw clamped ±90°) + strong cat gaze stabilization (~0.85)
    bodyPitchSum = (out.body.pitch or 0) + (out.spine.lumbar.pitch or 0) + (out.spine.thoracic.pitch or 0)
    bodyYawSum = (out.body.yaw or 0) + (out.spine.lumbar.yaw or 0) + (out.spine.thoracic.yaw or 0)
    bodyRollSum = (out.body.roll or 0) + (out.spine.lumbar.roll or 0) + (out.spine.thoracic.roll or 0)

    if opts.lookAt:
        lx = opts.lookAt[0] if isinstance(opts.lookAt, list) else opts.lookAt.x
        ly = opts.lookAt[1] if isinstance(opts.lookAt, list) else opts.lookAt.y
        lz = opts.lookAt[2] if isinstance(opts.lookAt, list) else opts.lookAt.z
        fk = evalPetPoseFK(pet, out)
        dx = lx - fk.headCenter.x
        dy = ly - fk.headCenter.y
        dz = lz - fk.headCenter.z
        horiz = math.hypot(dx, dz)
        desiredWorldYaw = math.atan2(dx, dz) if horiz > 1e-5 else out.root.yaw or 0
        relYaw = clamp(wrapAngle(desiredWorldYaw - (out.root.yaw or 0) - bodyYawSum), -pi * 0.5, pi * 0.5)
        # Negative pitch around +X looks UP (+Y); positive pitch looks DOWN (-Y)
        desiredWorldPitch = -math.atan2(dy, max(1e-4, horiz))
        relPitch = clamp(desiredWorldPitch - bodyPitchSum * gazeStabilize, -0.78, 0.72)
        stabRoll = -bodyRollSum * gazeStabilize

        out.neck.yaw = relYaw * 0.40
        out.head.yaw = relYaw * 0.60
        out.neck.pitch = relPitch * 0.38
        out.head.pitch = relPitch * 0.62
        out.head.roll += stabRoll
    else:
        # Ambient curious glance + gaze stabilization counter-rotation against spine/body motion
        glance = glide(0.21, 0.92, -out.body.pitch) * glide(0.38, 0.95, math.sin(0.57 * t + hash01(seed,
            13) * tau)) if isCat else 0
        scanYaw = amp * (0.14 * math.sin(0.42 * t + hash01(seed, 59) * tau) + 0.81 * glance * math.cos(0.266 * t
            + 0.32))
        scanPitch = 0.05 * amp * math.sin(0.31 * t + hash01(seed, 61) * tau)
        netYaw = clamp(scanYaw - bodyYawSum * gazeStabilize, -pi * 0.5, pi * 0.5)
        seat = glide(0.2, 0.93, -out.body.pitch) if isCat else 0
        netPitch = clamp(scanPitch - bodyPitchSum * gazeStabilize * (1 - seat), -0.65, 0.65)
        out.neck.yaw += netYaw * 0.38
        out.head.yaw += netYaw * 0.62
        out.neck.pitch += netPitch * 0.35
        out.head.pitch += netPitch * 0.65
        out.head.roll += -bodyRollSum * gazeStabilize

    return out

def planPetWalk(pet, opts=undefined, *_):
    """Plans a seek-safe, stance-center paw-locked quadruped walk or trot along straight or curved
    waypoints. Guarantees `<= 0.5 mm` paw skate, exact Hildebrand footfall phases, Alexander Froude
    stride scaling, smooth min-jerk swing lift (`0.15 * h_hip`), spine undulation, head gaze
    stabilization, and Duhamel/delayed tail follow-through.
    """
    waypoints, startFrame, endFrame, gait, fps, speed, startYaw, endYaw, cruise, liftRatio, strideScale = fields(opts,
        waypoints=undefined, startFrame=0, endFrame=180, gait="walk", fps=60, speed=None, startYaw=None, endYaw=None,
        cruise=0.22, liftRatio=0.15, strideScale=1.0)
    if not isinstance(waypoints, list) or len(waypoints) < 2:
        raise RangeError("planPetWalk: expected at least 2 waypoints")
    if not has_own(PET_GAITS, gait):
        raise RangeError(f"planPetWalk: unknown gait \"{gait}\" (expected \"walk\" or \"trot\")")
    if not is_finite(startFrame) or not is_finite(endFrame) or endFrame <= startFrame:
        raise RangeError("planPetWalk: expected finite startFrame < endFrame")
    if not is_finite(fps) or fps <= 0:
        raise RangeError("planPetWalk: expected positive finite fps")

    gaitSpec = PET_GAITS[gait]
    d = pet.dims
    sp = pet.spec
    hHip = d.hipH
    curve = buildWalkCurve(waypoints, startYaw, endYaw)
    L = curve.totalLen
    durSec = max(0.1, div(endFrame - startFrame, fps))
    effSpeed = max(0.15, L / max(0.15, durSec * (1 - cruise))) if nil(speed) else speed

    # Alexander Froude stride law: Fr = v^2 / (g * h_hip), lambda = 2.3 * Fr^0.3
    froude = div(effSpeed * effSpeed, GRAVITY * hHip)
    lambda_ = 2.3 * power(max(1e-4, froude), 0.3)
    rawStride = lambda_ * hHip * strideScale
    maxSafeStride = d.legReach * 0.96
    strideLen = clamp(rawStride, 0.35 * hHip, max(0.40 * hHip, maxSafeStride))

    minCyclesForReach = math.ceil(L * gaitSpec.dutyFactor / max(0.05, d.legReach * 0.72))
    numCycles = max(2, iround(div(L, strideLen)), minCyclesForReach)
    totalCycleSpan = numCycles + 1.0
    duty = gaitSpec.dutyFactor
    swingDur = 1 - duty

    halfLen = d.bodyLen * 0.5
    footLocalOffsets = [[-d.hipX, -halfLen],  # 0: RH
[d.hipX, -halfLen],  # 1: LH
[-d.shoulderX, halfLen],  # 2: RF
[d.shoulderX, halfLen],  # 3: LF
]

    def bodyAtFrame(frame):
        u = clamp((frame - startFrame) / max(1e-6, endFrame - startFrame), 0, 1)
        return curve.sample(L * evalCosCruise(u, cruise))

    def footOnBody(bodySample, i):
        lx, lz = take(footLocalOffsets[i], 2)
        sn = math.sin(bodySample.yaw)
        cs = math.cos(bodySample.yaw)
        return Obj(pos=[bodySample.x + lx * cs + lz * sn, bodySample.y, bodySample.z - lx * sn + lz * cs],
            yaw=bodySample.yaw)

    # Enumerate exact Hildebrand swing windows `[liftFrame, strikeFrame]` per foot so
    # strike ordering matches `gaitSpec.phases` identically while starting and ending cleanly planted.
    def frameOfCycle(c):
        return startFrame + clamp(c, 0, totalCycleSpan) / totalCycleSpan * (endFrame - startFrame)
    windows = [[], [], [], []]
    footholds = [[], [], [], []]

    startBody = bodyAtFrame(startFrame)
    endBody = bodyAtFrame(endFrame)

    for i in range(4):
        phi = gaitSpec.phases[i]
        rawSwings = []
        for k in range(numCycles + 1 + 1):
            cStrike = k + phi
            cLift = cStrike - swingDur
            if cLift >= 0.02 and cStrike <= totalCycleSpan - 0.02:
                rawSwings.append([frameOfCycle(cLift), frameOfCycle(cStrike), cLift, cStrike])
        put(windows, i, rawSwings)

        # Stance 0: starts planted at startBody
        stands = [footOnBody(startBody, i)]
        for m in range(len(rawSwings)):
            strikeF = rawSwings[m][1]
            nextLiftF = rawSwings[m + 1][0] if m + 1 < len(rawSwings) else endFrame
            if m == len(rawSwings) - 1:
                # Final stance lands cleanly at endBody
                stands.append(footOnBody(endBody, i))
            else:
                # Stance-center paw locking: body(t_mid) + R(yaw(t_mid)) * hipOffset
                tMid = 0.5 * (strikeF + nextLiftF)
                stands.append(footOnBody(bodyAtFrame(tMid), i))
        put(footholds, i, stands)

    def footAt(i, frame, bodyNow=undefined):
        sw = windows[i]
        stands = footholds[i]
        done = 0
        for m in range(len(sw)):
            liftF, strikeF = take(sw[m], 2)
            if frame >= strikeF:
                done = m + 1
                continue
            if frame > liftF:
                from_ = stands[m]
                to = at(stands, m + 1)
                v = clamp((frame - liftF) / max(1e-6, strikeF - liftF), 0, 1)
                e = minJerk(v)
                sinV = math.sin(pi * v)
                lift = liftRatio * hHip * (sinV * sinV)

                fx = lerp(from_.pos[0], to.pos[0], e)
                fy = lerp(from_.pos[1], to.pos[1], e) + lift
                fz = lerp(from_.pos[2], to.pos[2], e)

                # Keep swinging paw safely on its lateral lane during tight curves
                side = -1 if rem(i, 2) == 0 else 1
                minLat = (d.hipX if i < 2 else d.shoulderX) * 0.78
                lx = math.cos(bodyNow.yaw)
                lz = -math.sin(bodyNow.yaw)
                signedLat = ((fx - bodyNow.x) * lx + (fz - bodyNow.z) * lz) * side
                if signedLat < minLat:
                    push = (minLat - signedLat) * (sinV * sinV)
                    fx += side * lx * push
                    fz += side * lz * push

                swingPitch = -0.18 * math.sin(tau * v) * math.sin(pi * v)
                return Obj(pos=[fx, fy, fz], yaw=lerpAngle(from_.yaw, to.yaw, e), pitch=swingPitch, planted=False,
                    contact=0, stifleFlare=0)
            break
        st = stands[done]
        return Obj(pos=slice_of(st.pos), yaw=st.yaw, pitch=0, planted=True, contact=1, stifleFlare=0)

    def rootSampler(tSec=undefined, scratch=undefined, *_):
        b = bodyAtFrame(tSec * fps)
        if scratch:
            scratch.x = b.x
            scratch.y = b.y
            scratch.z = b.z
            scratch.yaw = b.yaw
            if truthy(scratch.pos):
                put(scratch.pos, 0, b.x)
                put(scratch.pos, 1, b.y)
                put(scratch.pos, 2, b.z)
            return scratch
        return b

    # Reach-safe body vertical ceiling so planted paws NEVER lose ground contact on long strides/turns.
    def reachDyCeiling(bodyNow, feet):
        raw = d.raw
        sn = math.sin(bodyNow.yaw)
        cs = math.cos(bodyNow.yaw)
        maxDy = 0
        for i in range(4):
            f = feet[i]
            if not f.planted:
                continue
            isFore = i >= 2
            lx, lz = take(footLocalOffsets[i], 2)
            sockX = bodyNow.x + lx * cs + lz * sn
            sockZ = bodyNow.z - lx * sn + lz * cs
            sockBaseY = (raw.shoulderSocketY if isFore else raw.hipSocketY) * pet.scale
            reach = (d.foreReach if isFore else d.hindReach) * 0.978
            horiz = math.hypot(f.pos[0] - sockX, f.pos[2] - sockZ)
            maxVert = math.sqrt(max(1e-4, reach * reach - horiz * horiz))
            allowedDy = f.pos[1] - bodyNow.y + d.pawH + maxVert - sockBaseY
            if allowedDy < maxDy:
                maxDy = allowedDy
        return maxDy

    def pose(frameRaw=undefined, *_):
        frame = clamp(frameRaw, startFrame, endFrame)
        u = (frame - startFrame) / max(1e-6, endFrame - startFrame)
        bodyNow = bodyAtFrame(frame)
        r = Obj(x=bodyNow.x, y=bodyNow.y, z=bodyNow.z, yaw=bodyNow.yaw)
        feet = [footAt(i, frame, bodyNow) for i in [0, 1, 2, 3]]

        env = clamp(math.sin(pi * u) * 2.2, 0, 1)
        cycle = u * totalCycleSpan
        gaitState = evalQuadrupedGait(cycle, gait, Obj(speed=effSpeed, hHip=hHip, liftRatio=liftRatio,
            strideLen=strideLen))

        # Subtle body bob clamped strictly below reach ceiling so planted paws keep 0.000 mm sole error
        maxDy = reachDyCeiling(bodyNow, feet)
        desiredDy = gaitState.bodyBob * env
        bodyDy = min(desiredDy, maxDy)

        # Spine undulation (lateral bending + pitch rhythm)
        isCat = pet.species == "cat"
        undulAmp = 1.25 if isCat else 0.85
        spinePitch = gaitState.spinePitch * env
        spineYaw = gaitState.spineYaw * undulAmp * env
        bodyRoll = gaitState.bodyRoll * env

        # Head gaze stabilization (cat ~0.85, dog ~0.65)
        stab = pet.speciesDef.gazeStabilize
        nextBody = bodyAtFrame(min(endFrame, frame + max(1, fps * 0.12)))
        lookAheadYaw = clamp(wrapAngle(nextBody.yaw - bodyNow.yaw), -0.45, 0.45)

        # 3-segment delayed tail follow-through + gait sway
        follow = evalFollowThroughLag(rootSampler, div(frame, fps), Obj(lags=[0.06, 0.12, 0.18], weights=[0.45, 0.75,
            1.0], dt=div(1, fps)))
        def fn(ti):
            segLag = at(follow.segments, ti) or Obj(trailPitch=0, lateralWhip=0)
            sway = (0.18 if isCat else 0.24) * env * math.sin(tau * cycle - ti * 0.75)
            basePitch = sp.tailCarriage * (1.0 if ti == 0 else 0.35 if ti == 1 else 0.20)
            return Obj(pitch=basePitch - segLag.trailPitch * (0.28 + 0.12 * ti) * env,
                yaw=segLag.lateralWhip * (0.55 + 0.25 * ti) + sway, roll=0)
        tailSegs = [fn(v) for v in [0, 1, 2]]

        base = pet.restPose(r)
        return merge(base, body=Obj(dx=0, dy=bodyDy, dz=0, pitch=spinePitch * 0.35, yaw=-spineYaw * 0.25,
            roll=bodyRoll), spine=Obj(lumbar=Obj(pitch=spinePitch * 0.55, yaw=spineYaw * 0.55, roll=-bodyRoll * 0.35),
            thoracic=Obj(pitch=-spinePitch * 0.40, yaw=-spineYaw * 0.45, roll=-bodyRoll * 0.45),
            chestExpand=0.015 * env * (0.5 + 0.5 * math.sin(tau * cycle))), neck=Obj(pitch=-spinePitch * 0.45 * stab,
            yaw=lookAheadYaw * 0.42 - spineYaw * 0.15 * stab, roll=-bodyRoll * 0.35 * stab),
            head=Obj(pitch=-spinePitch * 0.40 * stab, yaw=lookAheadYaw * 0.58 - spineYaw * 0.20 * stab,
            roll=-bodyRoll * 0.50 * stab), tail=tailSegs, feet=feet)

    return Obj({"pose": pose, "poseAtTime": lambda tSec, *_: pose(tSec * fps), "startFrame": startFrame,
        "endFrame": endFrame, "fps": fps, "gait": gait, "gaitSpec": gaitSpec, "froude": froude, "lambda": lambda_,
        "strideLen": strideLen, "numCycles": numCycles, "curve": curve, "windows": windows, "footholds": footholds,
        "startPose": lambda *_: pose(startFrame), "endPose": lambda *_: pose(endFrame)})

def applyPetWalk(pet=undefined, plan=undefined, frame=undefined, *_):
    return pet.applyPose(plan.pose(frame))

def posePetSit(pet, root, u=undefined, t=undefined, *_):
    """Seated pet posture (`u in [0, 1]`): planted forepaws, smooth haunch drop onto floor,
    folded hind legs with positive lateral stifle-to-ribcage clearance (`>= 5 mm`),
    level gaze, and gentle seated idle breathing at time `t`.
    """
    if u is undefined:
        u = 1
    if t is undefined:
        t = 0
    w = glide(0, 1, clamp(u, 0, 1))
    base = pet.restPose(root)
    d = pet.dims
    sp = pet.spec
    raw = d.raw
    s = pet.scale

    if pet.species == "cat":
        # Fold over the hips with a round lumbar curve. The forefeet stay
        # planted while each rear foot takes a short, staggered step in.
        p = base
        L = d.bodyLen
        pitch = 1.11
        chord = spineChord(sp, -pitch)
        high = sp.pawH + 0.957 * (raw.humerus + raw.radius) + sp.chestDepth * 0.17
        mid = math.asin(clamp(div(high - sp.chestDepth * 0.67 - 0.004 - raw.thoracicDY * 0.8 - math.sin(pitch)
            * raw.lumbarZ * chord, raw.thoracicZ * chord), 0.31, 0.78))
        tuck = L - (math.cos(pitch) * raw.lumbarZ + math.cos(mid) * raw.thoracicZ) * chord * s - 0.029 * s
        p.body.dy = -(raw.pelvisY - sp.chestDepth * 0.67 - 0.004) * s * w - 0.038 * s * w * (1 - w)
        p.body.dz = tuck * w
        p.body.pitch = -pitch * w
        p.spine.lumbar.pitch = (pitch - mid) * w
        p.spine.thoracic.pitch = -0.09 * w
        p.neck.pitch = 0.11 * w
        p.head.pitch = (mid - 0.02) * w
        for i in range(2):
            j = glide(0.055 + i * 0.1, 0.925 + i * 0.07, u)
            side = -1 if i == 0 else 1
            rise = 0.018 * s * math.sin(pi * j)
            f = p.feet[i]
            f.pos = rootPoint(p.root, side * (d.hipX + 0.008 * s * j), rise, -L * 0.5 + (tuck + 0.026 * s) * j)
            f.planted = rise < 1e-7
            f.contact = 1 if f.planted else 0
            f.stifleFlare = 0.187 * w
        p.tail[0].pitch = lerp(sp.tailCarriage, pitch + (0.063 if sp.fur else -0.048), w)
        p.tail[0].yaw = 0.4 * w
        p.tail[1].pitch = lerp(sp.tailCarriage * 0.35, 0.02, w)
        p.tail[1].yaw = 0.81 * w
        p.tail[2].pitch = lerp(sp.tailCarriage * 0.2, 0.015, w)
        p.tail[2].yaw = 0.87 * w
        p.spine.chestExpand = 0.022 * evalBreathCycle(t, Obj(rateHz=pet.speciesDef.breathHz * 0.92, scale=s)).breath
        return p

    # Haunch drops smoothly close to floor while keeping rump bottom safely >= +0.008*s above y = 0
    pelvisStandY = raw.pelvisY * s
    pelvisSitY = (sp.chestDepth * 0.56 + 0.014) * s
    dropY = max(0.02 * s, pelvisStandY - pelvisSitY)

    # Negative pitch around +X lifts +Z (chest/shoulders) upward so forelimbs stay upright above planted forepaws
    sinPitch = clamp(div(dropY * 0.92, d.bodyLen), 0.18, 0.72)
    sitPitch = math.asin(sinPitch)
    dzComp = d.bodyLen * (1 - math.cos(sitPitch)) * 0.82

    out = clonePetPose(base)
    out.body.dy = -dropY * w
    out.body.dz = dzComp * w
    out.body.pitch = -sitPitch * w

    # Gentle upright thoracic curvature
    out.spine.lumbar.pitch = -0.06 * w
    out.spine.thoracic.pitch = 0.08 * w

    # Counter-pitch neck & head to keep gaze level and attentive
    out.neck.pitch = sitPitch * 0.68 * w
    out.head.pitch = sitPitch * 0.26 * w

    # Forepaws (2: RF, 3: LF) remain strictly planted at standing position!
    # Hind paws (0: RH, 1: LH) stay planted on y = 0 with lateral stifle flare >= 5 mm past ribcage!
    hindShiftZ = dzComp * 0.55 * w
    hindOutX = 0.022 * s * w
    sn = math.sin(out.root.yaw)
    cs = math.cos(out.root.yaw)
    for i in range(2):
        side = -1 if i == 0 else 1
        out.feet[i].pos[0] += side * hindOutX * cs + hindShiftZ * sn
        out.feet[i].pos[2] += -(side * hindOutX) * sn + hindShiftZ * cs
        put(out.feet[i].pos, 1, out.root.y if truthy(out.root.y) else 0)
        out.feet[i].planted = True
        out.feet[i].contact = 1
        out.feet[i].stifleFlare = 0.92 * w

    # Sweep tail calmly sideways along floor (stays strictly above y = 0)
    # Thick plumes need extra lift as the pelvis pitches back.
    out.tail[0].pitch = lerp(sp.tailCarriage, max(0.08, sitPitch - 0.24) if sp.fur else 0.08, w)
    out.tail[0].yaw = 0.42 * w
    out.tail[1].pitch = lerp(sp.tailCarriage * 0.35, 0.06, w)
    out.tail[1].yaw = 0.48 * w
    out.tail[2].pitch = lerp(sp.tailCarriage * 0.20, 0.08, w)
    out.tail[2].yaw = 0.36 * w

    if t != 0:
        bc = evalBreathCycle(t, Obj(rateHz=pet.speciesDef.breathHz * 0.92, scale=s))
        out.spine.chestExpand += 0.028 * bc.breath
        out.tail[2].yaw += 0.08 * math.sin(2.4 * t) * w

    return out

def posePetCurlSleep(pet, root, t=undefined, *_):
    """Curled sleeping posture: curled spine, tucked paws (`min.y >= -0.002 m`),
    and slow respiratory ribcage expansion.
    """
    if t is undefined:
        t = 0
    base = pet.restPose(root)
    out = clonePetPose(base)
    d = pet.dims
    sp = pet.spec
    raw = d.raw
    s = pet.scale
    r = out.root
    floorY = r.y if truthy(r.y) else 0

    # Lower torso gently onto floor while keeping all torso/head/tail meshes >= y = 0
    pelvisStandY = raw.pelvisY * s
    pelvisRestY = (sp.chestDepth * 0.68 + 0.008) * s
    out.body.dy = -(pelvisStandY - pelvisRestY)
    out.body.roll = 0.16
    out.body.pitch = 0.04

    # Curled C-spine
    out.spine.lumbar.yaw = 0.56
    out.spine.thoracic.yaw = 0.60
    out.spine.thoracic.pitch = 0.06

    # Head tucked comfortably down near forepaws (strictly above floor y = 0)
    out.neck.yaw = 0.48
    out.neck.pitch = 0.12
    out.head.yaw = 0.34
    out.head.pitch = 0.08
    out.head.roll = -0.14

    # Relaxed lowered ears
    out.ears.left.pitch = -0.18
    out.ears.right.pitch = -0.18

    # Tail curls smoothly around the flank, strictly above floor
    out.tail[0].pitch = 0.08
    out.tail[0].yaw = -0.58
    out.tail[1].pitch = 0.05
    out.tail[1].yaw = -0.68
    out.tail[2].pitch = 0.06
    out.tail[2].yaw = -0.64

    # Tuck all 4 paws neatly on y = floorY close beneath the curled body (within IK reach)
    fk = evalPetPoseFK(pet, out)
    halfLen = d.bodyLen * 0.5
    out.feet[0] = Obj(pos=rootPoint(r, -d.hipX * 0.95, 0, -halfLen * 0.72), yaw=r.yaw + 0.25, pitch=0, planted=True,
        contact=1, stifleFlare=0.72)
    out.feet[1] = Obj(pos=rootPoint(r, d.hipX * 1.10, 0, -halfLen * 0.42), yaw=r.yaw + 0.45, pitch=0, planted=True,
        contact=1, stifleFlare=0.72)
    # Place forepaws cleanly below curled thoracic chest on floorY
    thX = fk.thoracicCenter.x
    thZ = fk.thoracicCenter.z
    thoYaw = r.yaw + out.spine.lumbar.yaw + out.spine.thoracic.yaw
    csT = math.cos(thoYaw)
    snT = math.sin(thoYaw)
    out.feet[2] = Obj(pos=[thX - d.shoulderX * 0.85 * csT + 0.05 * s * snT, floorY,
        thZ + d.shoulderX * 0.85 * snT + 0.05 * s * csT], yaw=thoYaw, pitch=0, planted=True, contact=1, stifleFlare=0)
    out.feet[3] = Obj(pos=[thX + d.shoulderX * 0.85 * csT + 0.08 * s * snT, floorY,
        thZ - d.shoulderX * 0.85 * snT + 0.08 * s * csT], yaw=thoYaw, pitch=0, planted=True, contact=1, stifleFlare=0)

    # Slow deep sleeping breath expansion
    bc = evalBreathCycle(t, Obj(rateHz=pet.speciesDef.breathHz * 0.52, scale=s))
    out.spine.chestExpand = 0.045 * bc.breath

    return out

def posePetStretch(pet, root, u=undefined, *_):
    """Play-bow / front-extension stretch (`u in [0, 1]`):
    - Chest drops `>= 0.25 * shoulderH` while staying strictly `>= 0`
    - Forepaws extend forward `>= 0.22 * bodyLen`
    - Tail elevates joyfully
    """
    if u is undefined:
        u = 1
    w = glide(0, 1, clamp(u, 0, 1))
    base = pet.restPose(root)
    out = clonePetPose(base)
    d = pet.dims
    sp = pet.spec
    s = pet.scale

    # Target chest drop >= 0.32 * shoulderH while keeping chest bottom >= +0.02 * shoulderH > 0
    maxSafeDrop = max(0.28 * d.shoulderH, d.shoulderH - d.chestDepth - 0.025 * d.shoulderH)
    targetDrop = min(0.40 * d.shoulderH, maxSafeDrop)
    stretchPitch = math.asin(clamp(div(targetDrop, d.bodyLen), 0.26, 0.78))

    # Keep rump high while pitching spine forward-down (+X rotation pitches +Z down!)
    out.body.dy = 0.014 * d.shoulderH * w
    out.body.pitch = stretchPitch * w
    out.spine.lumbar.pitch = 0.08 * w
    out.spine.thoracic.pitch = -0.10 * w

    # Counter-pitch neck & head up eagerly
    out.neck.pitch = -stretchPitch * 0.78 * w
    out.head.pitch = -0.16 * w
    out.ears.left.pitch = 0.14 * w
    out.ears.right.pitch = 0.14 * w

    # Forepaws extend smoothly forward >= 0.30 * bodyLen (>= 0.22 * bodyLen) staying flat on floor
    foreExt = 0.32 * d.bodyLen * w
    sn = math.sin(out.root.yaw)
    cs = math.cos(out.root.yaw)
    for i in range(2, 4):
        out.feet[i].pos[0] += foreExt * sn
        out.feet[i].pos[2] += foreExt * cs
        put(out.feet[i].pos, 1, out.root.y if truthy(out.root.y) else 0)
        out.feet[i].planted = True
        out.feet[i].contact = 1

    # Elevate tail (remember: tail points along -Z, so POSITIVE pitch lifts tail UP!)
    out.tail[0].pitch = sp.tailCarriage + 0.62 * w
    out.tail[1].pitch = sp.tailCarriage * 0.35 + 0.26 * w
    out.tail[2].pitch = sp.tailCarriage * 0.20 + 0.14 * w

    return out

def posePetEat(pet, root, t=undefined, u=undefined, height=undefined, *_):
    """Eats or drinks from a bowl on the ground: crouched, the mouth `height` metres above it and nibbling.

    Place the bowl at the returned pose's `mouth` ([x, y, z] at rest). `u` fades the pose in from standing.
    """
    t, u, height = 0 if t is undefined else t, 1 if u is undefined else u, 0.035 if height is undefined else height
    out, d, w = clonePetPose(pet.restPose(root)), pet.dims, glide(0, 1, clamp(u, 0, 1))
    bite, ground = math.sin(2 * pi * 2.1 * t), root.y if truthy(root.y) else 0
    out.spine.lumbar.pitch = 0.06
    out.spine.thoracic.pitch = 0.25
    # A short neck needs a deeper crouch.
    crouch = 0.2
    while crouch < 0.45:
        out.body.dy = -crouch * d.shoulderH
        low, high = 0, 1.45
        for _k in range(14):
            out.neck.pitch = (low + high) / 2
            out.head.pitch = 0.2 + 0.12 * out.neck.pitch
            m = evalPetPoseFK(pet, out).mouth
            out.mouth = [m.x, m.y, m.z]
            if m.y - ground - height > 0:
                low = out.neck.pitch
            else:
                high = out.neck.pitch
        if out.mouth[1] - ground - height < 0.004:
            break
        crouch += 0.04
    out.body.dy *= w
    out.spine.lumbar.pitch *= w
    out.spine.thoracic.pitch *= w
    out.neck.pitch = w * (out.neck.pitch - 0.02 + 0.02 * bite)
    out.head.pitch = w * (out.head.pitch - 0.04 + 0.04 * bite)
    return out

VALID_REACTIONS = freeze_data(["alert", "happy_wag", "head_tilt", "arch_purr"])

def posePetReaction(pet, base, kind, u=undefined, opts=undefined, *_):
    """Expressive pet reaction layered cleanly onto `base` without mutating `base`.
    `kind`: `'alert' | 'happy_wag' | 'head_tilt' | 'arch_purr'`.
    """
    if u is undefined:
        u = 1
    if opts is undefined:
        opts = Obj()
    if not includes(VALID_REACTIONS, kind):
        raise RangeError(f"posePetReaction: unknown reaction kind \"{text(kind)}\" (expected {join(VALID_REACTIONS, ", ")})")
    w = glide(0, 1, clamp(u, 0, 1))
    out = clonePetPose(base)
    t = default(opts.t, 0)
    side = -1 if opts.side == -1 else 1
    s = pet.scale

    if kind == "alert":
        out.body.dz += 0.012 * s * w
        out.neck.pitch += -0.18 * w
        out.head.pitch += -0.10 * w
        out.ears.left.pitch += 0.24 * w
        out.ears.right.pitch += 0.24 * w
        out.ears.left.yaw += -0.12 * w
        out.ears.right.yaw += 0.12 * w
        out.tail[0].pitch += 0.36 * w
        out.tail[1].pitch += 0.14 * w
    elif kind == "happy_wag":
        wagFreq = 7.5 if pet.species == "cat" else 15.5
        out.tail[0].pitch += 0.48 * w
        out.tail[1].pitch += 0.16 * w
        for ti in range(3):
            out.tail[ti].yaw += (0.34 + 0.16 * ti) * math.sin(wagFreq * t - ti * 0.45) * w
        out.body.yaw += 0.07 * math.sin(wagFreq * t) * w
        out.neck.pitch += -0.12 * w
        out.ears.left.pitch += 0.14 * w
        out.ears.right.pitch += 0.14 * w
    elif kind == "head_tilt":
        out.head.roll += side * 0.42 * w
        out.neck.roll += side * 0.12 * w
        out.head.pitch += -0.08 * w
        out.ears.left.pitch += (0.16 if side > 0 else -0.06) * w
        out.ears.right.pitch += (-0.06 if side > 0 else 0.16) * w
    elif kind == "arch_purr":
        # Classic affectionate dorsal arch rising into a petting hand
        out.body.dy += 0.010 * s * w
        out.spine.lumbar.pitch += -0.20 * w
        out.spine.thoracic.pitch += 0.24 * w
        out.neck.pitch += -0.14 * w
        out.head.roll += side * 0.16 * w
        out.tail[0].pitch += 0.72 * w
        out.tail[1].pitch += 0.22 * w
        out.tail[2].pitch += -0.18 * w
        out.spine.chestExpand += 0.025 * (0.6 + 0.4 * math.sin(18 * t)) * w

    return out

# ── Human-Pet Interaction Controllers ───────────────────────────────────────
_palmQ = T.Quaternion()
_palmM = T.Matrix4()
_palmX = T.Vector3()
_palmY = T.Vector3()
_palmZ = T.Vector3()

def buildPalmDownQuat(fwdX, fwdZ):
    """Builds a stage-frame palm-down quaternion (`+Z` fingers along `fwdXZ`, `-Y` palm down)."""
    len_ = math.hypot(fwdX, fwdZ)
    zx = fwdX / len_ if len_ > 1e-5 else 0
    zz = fwdZ / len_ if len_ > 1e-5 else 1
    _palmZ.set(zx, -0.16, zz).normalize()
    _palmY.set(0, 1, 0)
    _palmX.crossVectors(_palmY, _palmZ).normalize()
    _palmY.crossVectors(_palmZ, _palmX).normalize()
    _palmM.makeBasis(_palmX, _palmY, _palmZ)
    _palmQ.setFromRotationMatrix(_palmM)
    return [_palmQ.x, _palmQ.y, _palmQ.z, _palmQ.w]

def maxHumanHipYForFeet(human, pose, legReachFrac=0.980):
    """Computes maximum permissible `hips.dy` keeping both planted human feet within `legReachFrac * legReach`."""
    d = human.dims
    s = d.scale
    r = pose.root
    sn = math.sin(r.yaw)
    cs = math.cos(r.yaw)
    reach = d.legReach * legReachFrac
    best = d.hipRest
    for i in range(2):
        f = pose.feet[i]
        side = 1 if i else -1
        lx = (pose.hips.dx or 0) + side * RIG.hipX * s
        lz = pose.hips.dz or 0
        hipX = r.x + lx * cs + lz * sn
        hipZ = r.z - lx * sn + lz * cs
        horiz = math.hypot(f.pos[0] - hipX, f.pos[2] - hipZ)
        maxVert = math.sqrt(max(0.01 * s * s, reach * reach - horiz * horiz))
        ceilY = f.pos[1] - (r.y if truthy(r.y) else 0) + d.ankle + maxVert
        if ceilY < best:
            best = ceilY
    return best

def measureMaxLegReachRatio(human, pose):
    fk = evalHumanPoseFK(human, pose)
    d = human.dims
    maxRatio = 0
    for i in range(2):
        f = pose.feet[i]
        dist = math.hypot(f.pos[0] - fk.hips[i].x, f.pos[1] + d.ankle - fk.hips[i].y, f.pos[2] - fk.hips[i].z)
        r = div(dist, d.legReach)
        if r > maxRatio:
            maxRatio = r
    return maxRatio

def safePetStrokeTarget(petFK, strokeOff, humanScale):
    """Ensures stroking target stays strictly outside the pet's skull sphere (zero skull penetration)."""
    tx = petFK.petZone.x + petFK.petFwd.x * strokeOff
    ty = petFK.petZone.y + petFK.petFwd.y * strokeOff
    tz = petFK.petZone.z + petFK.petFwd.z * strokeOff
    minSkullDist = petFK.headR + 0.038 * humanScale
    dx = tx - petFK.headCenter.x
    dy = ty - petFK.headCenter.y
    dz = tz - petFK.headCenter.z
    dSkull = math.hypot(dx, dy, dz)
    # Below the limit the push keeps an 8 mm margin; above it the margin fades in over 16 mm without a step.
    spare = dSkull - minSkullDist
    if spare >= 0.016:
        return [tx, ty, tz]
    push = 0.008 - spare if spare <= 0 else (0.016 - spare) ** 2 / 0.032
    return [tx - petFK.petFwd.x * push * 0.85, ty + push * 0.55, tz - petFK.petFwd.z * push * 0.85]

# Pure deterministic plan cache for synchronized walk_alongside / greet_approach (bounded FIFO)
_walkPairCache = Map()

def getCachedPairPlan(key, builder):
    if _walkPairCache.has(key):
        return _walkPairCache.get(key)
    val = builder()
    if _walkPairCache.size >= 24:
        oldest = next(iter(_walkPairCache.keys()), undefined)
        _walkPairCache.delete(oldest)
    _walkPairCache.set(key, val)
    return val

VALID_INTERACTION_MODES = freeze_data(["pet_standing", "pet_seated", "walk_alongside", "greet_approach"])

def poseHumanPetInteraction(human=undefined, pet=undefined, humanBase=undefined, petBase=undefined, opts=undefined, *_):
    """Side-effect-free human-pet interaction controller.
    Never mutates `humanBase` or `petBase`; returns `{ humanPose, petPose, contacts }`
    100% compatible with `human.applyPose(humanPose)` and `pet.applyPose(petPose)`.

    Modes: `'pet_standing' | 'pet_seated' | 'walk_alongside' | 'greet_approach'`.
    """
    if opts is undefined:
        opts = Obj()
    mode = default(opts.mode, "pet_standing")
    if not includes(VALID_INTERACTION_MODES, mode):
        raise RangeError(f"poseHumanPetInteraction: unknown mode \"{text(mode)}\" (expected {join(VALID_INTERACTION_MODES, ", ")})")

    dH = human.dims
    sH = dH.scale
    sP = pet.scale

    # ── Mode 1: Standing Petting (Height-Tiered Stooping) ───
    if mode == "pet_standing":
        t = default(opts.t, 0)
        u_2 = clamp(default(opts.u, 1), 0, 1)
        w = glide(0, 1, u_2)
        hand_2 = 1 if opts.hand == 1 else 0
        strokeAmp = default(opts.strokeAmp, 0.032)
        strokeHz = default(opts.strokeHz, 0.85)

        humanPose_2 = clonePose(humanBase)
        # Pet arches affectionately into the petting hand & looks warmly up toward human's face
        humanBaseFK = evalHumanPoseFK(human, humanPose_2)
        # The stoop is chosen once, from the fully engaged pose. Choosing it from the partial pose would
        # switch tiers partway through the approach.
        petArchPose = posePetReaction(pet, petBase, "arch_purr", 1, Obj(t=0, side=1 if hand_2 == 0 else -1))
        petPose_2 = posePetReaction(pet, petBase, "arch_purr", w, Obj(t=t, side=1 if hand_2 == 0 else -1))
        petPose_2 = posePetIdle(pet, petPose_2, "calm", t, Obj(amp=0.45, lookAt=[humanBaseFK.headPos.x,
            humanBaseFK.headPos.y, humanBaseFK.headPos.z]))

        petNomFK = evalPetPoseFK(pet, petArchPose)
        petFK_2 = evalPetPoseFK(pet, petPose_2)
        strokeOff = strokeAmp * sP * (0.5 * math.sin(tau * strokeHz * t) - 0.5) * w
        target = safePetStrokeTarget(petFK_2, strokeOff, sH)
        # Compute steady stoop depth from the time-invariant arched petZone (plus full stroke margin)
        # so knees & hips stay rock-steady during stroking while the entire stroke arc stays <= 0.90*armReach.
        nominalTarget = safePetStrokeTarget(petNomFK, -0.5 * strokeAmp * sP, sH)

        r = humanPose_2.root
        H = dH.height
        L_torso = (RIG.lumbarY + RIG.cervicalY) * sH
        h_t = nominalTarget[1] - (r.y if truthy(r.y) else 0)

        # Height-tiered stooping kinematics
        tier = undefined
        hinge = 0
        kneeFlex = 0
        hipDz = 0
        spineExtraPitch = 0

        if h_t >= 0.55 * H:
            tier = "stand_reach"
            hinge = clamp(div(0.72 * H - h_t, 0.72 * H), 0.05, 0.22)
            kneeFlex = 0.06
            hipDz = -0.18 * L_torso * math.sin(hinge)
        elif h_t >= 0.30 * H:
            tier = "mid_stoop"
            frac = clamp(div(0.55 * H - h_t, 0.25 * H), 0, 1)
            hinge = lerp(0.38, 0.88, frac)  # strictly <= 0.90 rad
            kneeFlex = lerp(0.30, 0.50, frac)  # 0.3..0.5 rad
            hipDz = -0.35 * L_torso * math.sin(hinge)
        else:
            tier = "deep_stoop"
            frac = clamp(div(0.30 * H - h_t, 0.30 * H), 0, 1)
            hinge = 0.90
            spineExtraPitch = lerp(0.14, 0.24, frac)
            kneeFlex = lerp(0.68, 1.08, frac)
            hipDz = -0.35 * L_torso * math.sin(hinge)

        baseHipY = humanBase.hips.dy
        def computeHipDrop(kf):
            return RIG.thigh * sH * (1 - math.cos(kf)) + RIG.shin * sH * (1 - math.cos(kf * 0.82))

        # Direction from human root to pet in local frame for warm torso & head orientation
        toPetX = nominalTarget[0] - r.x
        toPetZ = nominalTarget[2] - r.z
        toPetYaw_2 = math.atan2(toPetX, toPetZ)
        relYaw_2 = clamp(wrapAngle(toPetYaw_2 - r.yaw), -0.65, 0.65)

        def applyStoop(curHinge, curKnee, curDz, curExtraPitch, w=1):
            targetHipY = max(0.36 * dH.hipStand, baseHipY - computeHipDrop(curKnee))
            humanPose_2.hips.dz = lerp(humanBase.hips.dz or 0, curDz, w)
            maxLegY = maxHumanHipYForFeet(human, humanPose_2, 0.980)
            humanPose_2.hips.dy = min(lerp(baseHipY, targetHipY, w), maxLegY)
            humanPose_2.hips.pitch = lerp(humanBase.hips.pitch or 0, curHinge * 0.32, w)
            humanPose_2.spine.pitch = lerp(humanBase.spine.pitch or 0, curHinge * 0.68 + curExtraPitch, w)
            humanPose_2.spine.yaw = lerp(humanBase.spine.yaw or 0, relYaw_2 * 0.55, w)
            humanPose_2.spineDistribution = None

        applyStoop(hinge, kneeFlex, hipDz, spineExtraPitch)

        # Pure iterative reach refinement ensuring arm reach <= 0.90 * armReach & leg reach <= 0.985 * legReach
        strokeMargin = strokeAmp * sP
        for iter_ in range(8):
            fk = evalHumanPoseFK(human, humanPose_2)
            sh = fk.shoulders[hand_2]
            dist = math.hypot(nominalTarget[0] - sh.x, nominalTarget[1] - sh.y, nominalTarget[2] - sh.z) + strokeMargin
            if dist <= 0.87 * dH.armReach:
                break
            deficit = dist - 0.85 * dH.armReach
            if hinge < 0.90:
                hinge = min(0.90, hinge + deficit / max(0.2, L_torso))
                hipDz = -0.35 * L_torso * math.sin(hinge)
            else:
                spineExtraPitch = min(0.32, spineExtraPitch + deficit * 0.65)
            # Only deepen knee flexion when shoulder is still well above target height
            if sh.y > nominalTarget[1] + 0.16 * sH:
                kneeFlex = min(1.22, kneeFlex + deficit * 1.25)
            else:
                # Already at target height: gently reduce backward COM counter-shift within balance bounds
                hipDz *= 0.80
            applyStoop(hinge, kneeFlex, hipDz, spineExtraPitch)

        # Clamp hipDz if leg reach exceeds 0.982 * legReach
        overReach = measureMaxLegReachRatio(human, humanPose_2) > 0.982
        if overReach:
            hipDz *= 0.65
        applyStoop(hinge, kneeFlex, hipDz, spineExtraPitch, w)
        if overReach:
            humanPose_2.hips.dy = min(humanPose_2.hips.dy, maxHumanHipYForFeet(human, humanPose_2, 0.978))

        fkFinal = evalHumanPoseFK(human, humanPose_2)
        shFinal = fkFinal.shoulders[hand_2]
        armDist = math.hypot(target[0] - shFinal.x, target[1] - shFinal.y, target[2] - shFinal.z)

        # Head looks gently down at the pet's face
        headDx = petFK_2.headCenter.x - fkFinal.headPos.x
        headDy = petFK_2.headCenter.y - fkFinal.headPos.y
        headDz = petFK_2.headCenter.z - fkFinal.headPos.z
        headHoriz = math.hypot(headDx, headDz)
        headPitchTarget = clamp(math.atan2(-float(headDy), max(0.1, headHoriz)) - humanPose_2.spine.pitch
            - humanPose_2.hips.pitch, -0.35, 0.55)
        humanPose_2.head.pitch = lerp(humanBase.head.pitch or 0, headPitchTarget, w)
        humanPose_2.head.yaw = lerp(humanBase.head.yaw or 0, relYaw_2 * 0.45, w)

        # Palm-down petting hand tracking `petZone`
        palmQuat = buildPalmDownQuat(target[0] - shFinal.x, target[2] - shFinal.z)
        fromHand_2 = humanBase.hands[hand_2]
        humanPose_2.hands[hand_2] = merge(fromHand_2, pos=[lerp(fromHand_2.pos[0], target[0], w),
            lerp(fromHand_2.pos[1], target[1], w), lerp(fromHand_2.pos[2], target[2], w)], quat=palmQuat, hold=w,
            swivel=lerp(default(fromHand_2.swivel, -0.72), -0.52, w), roll=lerp(default(fromHand_2.roll, -1.32), 0, w),
            shape=blendHandShape(fromHand_2.shape, HAND_PRESETS.rest_flat, w))

        # Opposite balance hand drops cleanly beside hip/thigh
        other = 1 - hand_2
        otherSide = 1 if other else -1
        balPos = rootPoint(r, otherSide * 0.21 * human.build * sH, humanPose_2.hips.dy - 0.14 * sH,
            (humanPose_2.hips.dz or 0) + 0.08 * sH)
        fromOther = humanBase.hands[other]
        humanPose_2.hands[other] = merge(fromOther, pos=[lerp(fromOther.pos[0], balPos[0], w), lerp(fromOther.pos[1],
            balPos[1], w), lerp(fromOther.pos[2], balPos[2], w)], swivel=lerp(default(fromOther.swivel, -0.72), -0.68,
            w))

        skullClearance = math.hypot(target[0] - petFK_2.headCenter.x, target[1] - petFK_2.headCenter.y,
            target[2] - petFK_2.headCenter.z) - petFK_2.headR

        return Obj(humanPose=humanPose_2, petPose=petPose_2, contacts=Obj(mode=mode, tier=tier, hand=hand_2,
            target=target, hinge=hinge, kneeFlex=kneeFlex, armReachRatio=div(armDist, dH.armReach),
            maxLegReachRatio=measureMaxLegReachRatio(human, humanPose_2), skullClearance=skullClearance))

    # ── Mode 2: Seated Petting Beside Chair ───────────────────────────────────
    if mode == "pet_seated":
        t = default(opts.t, 0)
        u_2 = clamp(default(opts.u, 1), 0, 1)
        w = glide(0, 1, u_2)
        strokeAmp = default(opts.strokeAmp, 0.028)
        strokeHz = default(opts.strokeHz, 0.80)

        humanPose_3 = clonePose(humanBase)
        r = humanPose_3.root
        seatY = r.y + humanBase.hips.dy - dH.seatDrop if nil(got := opts.seatY if nil(got_2 := get(opts.seat,
            "y")) else got_2) else got

        # Pet sits attentively beside the chair and arches slightly toward the human's hand
        petPose_2 = posePetSit(pet, petBase.root, 1, t)
        petPose_2 = posePetReaction(pet, petPose_2, "arch_purr", w * 0.45, Obj(t=t))
        humanBaseFK = evalHumanPoseFK(human, humanPose_3)
        petPose_2 = posePetIdle(pet, petPose_2, "calm", t, Obj(amp=0.35, lookAt=[humanBaseFK.headPos.x,
            humanBaseFK.headPos.y, humanBaseFK.headPos.z]))

        petFK_2 = evalPetPoseFK(pet, petPose_2)
        strokeOff = strokeAmp * sP * (0.5 * math.sin(tau * strokeHz * t) - 0.5) * w
        target = safePetStrokeTarget(petFK_2, strokeOff, sH)
        # The lean is solved once against the engaged pet at mid-stroke, so the trunk stays steady under the hand.
        petNomFK = evalPetPoseFK(pet, posePetReaction(pet, posePetSit(pet, petBase.root, 1, 0), "arch_purr", 0.45,
            Obj(t=0)))
        nominalTarget = safePetStrokeTarget(petNomFK, -0.5 * strokeAmp * sP, sH)

        # Pick nearer hand if not explicitly specified
        lxAxis = math.cos(r.yaw)
        lzAxis = -math.sin(r.yaw)
        petLocalX = (target[0] - r.x) * lxAxis + (target[2] - r.z) * lzAxis
        hand_2 = opts.hand if opts.hand == 0 or opts.hand == 1 else 1 if petLocalX >= 0 else 0
        handSide_2 = 1 if hand_2 else -1

        # Seated human leans smoothly sideways & slightly forward toward the pet without unseating
        leanPitch = 0.22
        leanRoll = -handSide_2 * 0.16
        relYaw_3 = clamp(wrapAngle(math.atan2(target[0] - r.x, target[2] - r.z) - r.yaw), -0.75, 0.75)

        def applySeatedLean(pAng, rAng, w=1):
            humanPose_3.spine.pitch = lerp(humanBase.spine.pitch or 0, pAng, w)
            humanPose_3.spine.roll = lerp(humanBase.spine.roll or 0, rAng, w)
            humanPose_3.spine.yaw = lerp(humanBase.spine.yaw or 0, relYaw_3 * 0.45, w)
            humanPose_3.spineDistribution = None
        applySeatedLean(leanPitch, leanRoll)

        for iter_ in range(5):
            fk = evalHumanPoseFK(human, humanPose_3)
            sh = fk.shoulders[hand_2]
            dist = math.hypot(nominalTarget[0] - sh.x, nominalTarget[1] - sh.y, nominalTarget[2]
                - sh.z) + 0.5 * strokeAmp * sP
            if dist <= 0.88 * dH.armReach:
                break
            excess = dist - 0.86 * dH.armReach
            leanPitch = min(0.62, leanPitch + excess * 1.15)
            leanRoll = -handSide_2 * min(0.36, abs(leanRoll) + excess * 0.75)
            applySeatedLean(leanPitch, leanRoll)
        applySeatedLean(leanPitch, leanRoll, w)

        fkFinal = evalHumanPoseFK(human, humanPose_3)
        shFinal = fkFinal.shoulders[hand_2]
        armDist = math.hypot(target[0] - shFinal.x, target[1] - shFinal.y, target[2] - shFinal.z)

        # Head looks warmly down at the pet
        hDx = petFK_2.headCenter.x - fkFinal.headPos.x
        hDy = petFK_2.headCenter.y - fkFinal.headPos.y
        hDz = petFK_2.headCenter.z - fkFinal.headPos.z
        humanPose_3.head.pitch = lerp(humanBase.head.pitch or 0, clamp(math.atan2(-float(hDy), max(0.1, math.hypot(hDx,
            hDz))) - humanPose_3.spine.pitch, -0.25, 0.55), w)
        humanPose_3.head.yaw = lerp(humanBase.head.yaw or 0, relYaw_3 * 0.55, w)

        # Keep elbow strictly above seat.y!
        elbowFloor = seatY + 0.055 * sH
        palmQuat = buildPalmDownQuat(target[0] - shFinal.x, target[2] - shFinal.z)
        fromHand_2 = humanBase.hands[hand_2]
        humanPose_3.hands[hand_2] = merge(fromHand_2, pos=[lerp(fromHand_2.pos[0], target[0], w),
            lerp(fromHand_2.pos[1], target[1], w), lerp(fromHand_2.pos[2], target[2], w)], quat=palmQuat, hold=w,
            floor=elbowFloor, swivel=lerp(default(fromHand_2.swivel, -0.58), -0.52, w),
            roll=lerp(default(fromHand_2.roll, 0), 0, w), shape=blendHandShape(fromHand_2.shape, HAND_PRESETS.rest_flat,
            w))

        # Estimate minimum horizontal clearance between human legs and pet torso
        legPetClearance = min(math.hypot(fkFinal.hips[0].x - petFK_2.thoracicCenter.x,
            fkFinal.hips[0].z - petFK_2.thoracicCenter.z), math.hypot(fkFinal.hips[1].x - petFK_2.thoracicCenter.x,
            fkFinal.hips[1].z - petFK_2.thoracicCenter.z), math.hypot(humanPose_3.feet[0].pos[0]
            - petFK_2.thoracicCenter.x, humanPose_3.feet[0].pos[2] - petFK_2.thoracicCenter.z),
            math.hypot(humanPose_3.feet[1].pos[0] - petFK_2.thoracicCenter.x, humanPose_3.feet[1].pos[2]
            - petFK_2.thoracicCenter.z)) - (0.075 * sH + pet.dims.chestW * 0.5)

        skullClearance = math.hypot(target[0] - petFK_2.headCenter.x, target[1] - petFK_2.headCenter.y,
            target[2] - petFK_2.headCenter.z) - petFK_2.headR

        return Obj(humanPose=humanPose_3, petPose=petPose_2, contacts=Obj(mode=mode, hand=hand_2, target=target,
            seatY=seatY, elbowFloor=elbowFloor, armReachRatio=div(armDist, dH.armReach),
            legPetClearance=legPetClearance, skullClearance=skullClearance))

    # ── Mode 3: Synchronized Curved Walk Alongside ────────────────────────────
    if mode == "walk_alongside":
        waypoints = opts.waypoints
        if not isinstance(waypoints, list) or len(waypoints) < 2:
            raise RangeError("poseHumanPetInteraction(walk_alongside): expected waypoints array of length >= 2")
        startFrame_2 = default(opts.startFrame, 0)
        endFrame_2 = default(opts.endFrame, 240)
        frame_2 = clamp(default(opts.frame, startFrame_2), startFrame_2, endFrame_2)
        fps_2 = default(opts.fps, 60)
        side = 1 if opts.side == 1 else -1
        # Centerline separation >= 0.72 m ensures >= 0.42 m lateral clearance even surface-to-surface
        lateralOffset = max(0.56, default(opts.lateralOffset, 0.72))
        gait = default(opts.gait, "walk")
        cruise = default(opts.cruise, 0.24)

        humanPlan = opts.humanPlan or None
        petPlan = opts.petPlan or None

        if not humanPlan or not petPlan:
            wpKey = ";".join([",".join([fixed(number(v), 4) for v in p]) for p in waypoints])
            yawKey = f"{text(default(opts.startYaw, "auto"))}|{text(default(opts.endYaw, "auto"))}"
            actorKey = f"{text(default(human.scale, 1))}|{text(default(human.build, 0))}|{text(pet.species)}|{text(pet.variant)}|{text(default(pet.scale, 1))}"
            cacheKey = f"walk|{text(human.name)}|{text(pet.name)}|{actorKey}|{wpKey}|{yawKey}|{text(startFrame_2)}|{text(endFrame_2)}|{text(fps_2)}|{side}|{fixed(lateralOffset, 4)}|{text(gait)}|{text(cruise)}"
            def fn():
                baseCurve = buildWalkCurve(waypoints, default(opts.startYaw, None), default(opts.endYaw, None))
                samples = 11
                petWaypoints = []
                for k in range(samples + 1):
                    s = div(k, samples) * baseCurve.totalLen
                    c = baseCurve.sample(s)
                    # Local +X (left) = (+cos(yaw), 0, -sin(yaw))
                    ox = c.x + side * lateralOffset * math.cos(c.yaw)
                    oz = c.z - side * lateralOffset * math.sin(c.yaw)
                    petWaypoints.append([ox, c.y, oz])
                return Obj(humanPlan=planWalk(human, Obj(waypoints=waypoints, startFrame=startFrame_2,
                    endFrame=endFrame_2, startYaw=default(opts.startYaw, None), endYaw=default(opts.endYaw, None),
                    fps=fps_2, cruise=cruise)), petPlan=planPetWalk(pet, Obj(waypoints=petWaypoints,
                    startFrame=startFrame_2, endFrame=endFrame_2, startYaw=default(opts.startYaw, None),
                    endYaw=default(opts.endYaw, None), gait=gait, fps=fps_2, cruise=cruise)))
            pair = getCachedPairPlan(cacheKey, fn)
            humanPlan = humanPlan or pair.humanPlan
            petPlan = petPlan or pair.petPlan

        humanPose_4 = clonePose(humanPlan.pose(frame_2))
        petPose_2 = clonePetPose(petPlan.pose(frame_2))

        dx = petPose_2.root.x - humanPose_4.root.x
        dz = petPose_2.root.z - humanPose_4.root.z
        centerDistance = math.hypot(dx, dz)
        lx = math.cos(humanPose_4.root.yaw)
        lz = -math.sin(humanPose_4.root.yaw)
        lateralDistance = abs(dx * lx + dz * lz)
        humanBodyHalf = dH.stance + 0.06 * sH
        petBodyHalf = max(pet.dims.chestW * 0.5, pet.dims.shoulderX + pet.dims.pawR)
        surfaceClearance = max(0, lateralDistance - humanBodyHalf - petBodyHalf)

        return Obj(humanPose=humanPose_4, petPose=petPose_2, contacts=Obj(mode=mode, frame=frame_2,
            u=(frame_2 - startFrame_2) / max(1e-6, endFrame_2 - startFrame_2), centerDistance=centerDistance,
            lateralDistance=lateralDistance, lateralClearance=min(lateralDistance, centerDistance),
            surfaceClearance=surfaceClearance))

    # ── Mode 4: Greet Approach (Pet Trots -> Halts >= 0.48 m -> Mutual Gaze) ─
    startFrame = default(opts.startFrame, 0)
    endFrame = default(opts.endFrame, 180)
    frame = clamp(default(opts.frame, startFrame), startFrame, endFrame)
    fps = default(opts.fps, 60)
    haltDist = max(0.50, default(opts.haltDist, 0.58))  # strictly >= 0.48 m
    trotEndFrac = 0.72
    trotEndFrame = startFrame + (endFrame - startFrame) * trotEndFrac

    humanPose = clonePose(humanBase)
    hRoot = humanPose.root
    pStart = petBase.root

    # Direction from human to pet start so pet halts strictly at `haltDist >= 0.48 m` facing human
    rawDx = pStart.x - hRoot.x
    rawDz = pStart.z - hRoot.z
    startDist = math.hypot(rawDx, rawDz)
    dirX = rawDx / startDist if startDist > 1e-4 else math.sin(hRoot.yaw)
    dirZ = rawDz / startDist if startDist > 1e-4 else math.cos(hRoot.yaw)

    haltX = hRoot.x + dirX * haltDist
    haltZ = hRoot.z + dirZ * haltDist
    faceHumanYaw = math.atan2(-float(dirX), -float(dirZ))
    travelDist = math.hypot(haltX - pStart.x, haltZ - pStart.z)

    petPose = undefined
    halted = frame >= trotEndFrame or travelDist < 0.06
    if travelDist >= 0.06:
        petKey = f"{text(pet.species)}|{text(pet.variant)}|{text(default(pet.scale, 1))}"
        cacheKey = f"greet|{text(pet.name)}|{petKey}|{fixed(pStart.x, 4)},{fixed(pStart.y if truthy(pStart.y) else 0, 4)},{fixed(pStart.z, 4)}|{fixed(haltX, 4)},{fixed(hRoot.y if truthy(hRoot.y) else 0, 4)},{fixed(haltZ, 4)}|{text(startFrame)}|{fixed(trotEndFrame, 2)}|{text(fps)}"
        greetPlan = getCachedPairPlan(cacheKey, lambda: planPetWalk(pet, Obj(waypoints=[[pStart.x,
            pStart.y if truthy(pStart.y) else 0, pStart.z], [haltX, hRoot.y if truthy(hRoot.y) else 0, haltZ]],
            startFrame=startFrame, endFrame=trotEndFrame, gait="trot", fps=fps, startYaw=faceHumanYaw,
            endYaw=faceHumanYaw, cruise=0.20)))
        petPose = clonePetPose(greetPlan.pose(min(frame, trotEndFrame)))
    else:
        petPose = pet.restPose(Obj(x=haltX, y=hRoot.y if truthy(hRoot.y) else 0, z=haltZ, yaw=faceHumanYaw))

    u = (frame - startFrame) / max(1e-6, endFrame - startFrame)
    greetW = glide(0.62, 0.94, u)
    tSec = div(frame, fps)

    # After halting (and ramping in near arrival), pet wags happily & looks UP at human's head
    humanFKPre = evalHumanPoseFK(human, humanPose)
    if greetW > 1e-4:
        petPose = posePetReaction(pet, petPose, "happy_wag", greetW, Obj(t=tSec))
    petPose = posePetIdle(pet, petPose, "playful" if halted else "alert", tSec, Obj(amp=0.85 if halted else 0.35,
        lookAt=[humanFKPre.headPos.x, humanFKPre.headPos.y, humanFKPre.headPos.z]))

    # Human looks DOWN toward approaching pet and warmly acknowledges with slight lean & gentle open hand
    petFK = evalPetPoseFK(pet, petPose)
    ackW = glide(0.15, 0.88, u)
    toPetYaw = math.atan2(petFK.headCenter.x - hRoot.x, petFK.headCenter.z - hRoot.z)
    relYaw = clamp(wrapAngle(toPetYaw - hRoot.yaw), -0.78, 0.78)
    downPitch = clamp(math.atan2(humanFKPre.headPos.y - petFK.headCenter.y, max(0.2,
        math.hypot(petFK.headCenter.x - humanFKPre.headPos.x, petFK.headCenter.z - humanFKPre.headPos.z))), 0.15, 0.68)

    humanPose.spine.yaw = lerp(humanBase.spine.yaw or 0, relYaw * 0.35, ackW)
    humanPose.spine.pitch = lerp(humanBase.spine.pitch or 0, 0.09, ackW)
    humanPose.head.yaw = lerp(humanBase.head.yaw or 0, relYaw * 0.65, ackW)
    humanPose.head.pitch = lerp(humanBase.head.pitch or 0, downPitch - 0.08, ackW)
    humanPose.spineDistribution = None

    # Welcoming lower-chest hand acknowledgement
    hand = 1 if opts.hand == 1 else 0
    handSide = 1 if hand else -1
    waveW = glide(0.58, 0.92, u)
    ackHandPos = rootPoint(hRoot, handSide * 0.19 * human.build * sH, humanPose.hips.dy - 0.06 * sH, 0.26 * sH)
    fromHand = humanBase.hands[hand]
    humanPose.hands[hand] = merge(fromHand, pos=[lerp(fromHand.pos[0], ackHandPos[0], waveW), lerp(fromHand.pos[1],
        ackHandPos[1], waveW), lerp(fromHand.pos[2], ackHandPos[2], waveW)], swivel=lerp(default(fromHand.swivel,
        -0.72), -0.58, waveW), shape=blendHandShape(fromHand.shape, HAND_PRESETS.open_gesture, waveW))

    distance = math.hypot(petPose.root.x - hRoot.x, petPose.root.z - hRoot.z)

    return Obj(humanPose=humanPose, petPose=petPose, contacts=Obj(mode=mode, frame=frame, u=u, distance=distance,
        haltDist=haltDist, halted=halted, petLookingUp=petPose.neck.pitch + petPose.head.pitch < -0.05,
        humanLookingDown=humanPose.head.pitch + humanPose.spine.pitch > 0.15))

# ── Frozen Catalog Manifest ─────────────────────────────────────────────────
PET_CATALOG = freeze_data(Obj(PET_SPECIES=PET_SPECIES, PET_GAITS=PET_GAITS, PET_COAT_SWATCHES=PET_COAT_SWATCHES,
    createPet=createPet, createCat=createCat, createDog=createDog, clonePetPose=clonePetPose, blendPetPose=blendPetPose,
    evalQuadrupedGait=evalQuadrupedGait, posePetIdle=posePetIdle, planPetWalk=planPetWalk, applyPetWalk=applyPetWalk,
    posePetSit=posePetSit, posePetCurlSleep=posePetCurlSleep, posePetStretch=posePetStretch, posePetEat=posePetEat,
    posePetReaction=posePetReaction, poseHumanPetInteraction=poseHumanPetInteraction,
    extractPetCapsules=extractPetCapsules))
