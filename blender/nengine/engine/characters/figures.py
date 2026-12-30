# SPDX-License-Identifier: MIT
# Translated from src/characters/figures.js. Do not edit.
"""NEngine Sculptural Architectural Figures (1:1 Metres)

Austere plain ovoid head (silhouette-driven characterisation via hair, glasses, hats,
collars, tailored coats/jackets, split coat tails, and articulated 3-panel aprons),
fuller tailored architectural wool/linen proportions, beveled shoes with articulated
Perry 4-rocker forefoot toe-boxes, and seamless 2-mesh sculptural hands (`HAND_PRESETS`).

Directly integrated with `NEngine/src/kinematics/`:
- White & Panjabi (1990) 3-bone spine hierarchy (`lumbar -> thoracic -> cervical -> head`)
  with strict +/- 8 deg lumbar facet yaw cap
- Tolani et al. (2000) swivel-angle 2-bone soft-reach IK (`solve2BoneSoftIK`)
- Perry & Burnfield (2010) 4-rocker foot roll + forefoot `toePivot` flexion
- Duhamel follow-through coat-tail & garment lag (`pose.garmentLag`)

A figure is posed purely via `figure.applyPose(pose)` using plain stage-frame data so
poses can be blended, hashed, and replayed in any order with zero per-frame allocations.
"""
import math
from ..js import (Float32Array, Float64Array, JsTypeError, Obj, RangeError, at as js_at, default, define_property, div,
    fields, freeze_data, frozen, get, has, has_own, includes, irange, is_finite, is_object, join, keys, merge, nil,
    power, put, remove_key, same, set_item, sign, slice_of, text, truthy, undefined, whole, with_getters)
from . import footwear as _footwear
from . import body_outline as _body_outline
from ..core import three as T
from ..core.math import (clamp, lerp, lerpAngle, glide, pi)
from ..kinematics.index import solve2BoneSoftIK, distributeSpine
from ..validation.spatial_tags import tagHead
from ..library.common import uid
from .clothing import GARMENT_CUTS, dressFigure
from .hair import dressHair
from .hand_model import (BLEND_W, NATURAL_HAND_SCALE, blendArticulatedShape, blendMittShapeTo, blendShapeTo,
    createHandShapeBuffer, createMittBlendBuffer, girthOfBuild, handForm, ownHandShape, rememberBlend)
from .hand_poses import HAND_POSES
from .hand_mesh import buildArticulatedHand
from .pose_schema import materializeSpineDistribution

# Height of the resting hip over `RIG.hipY`, in rig units.
REST_RISE = 0.0083

RIG = freeze_data(Obj(height=1.768, hipY=0.944, ankleY=0.096, thigh=0.432, shin=0.428, upperArm=0.321, forearm=0.347,
    shoulderX=0.184, shoulderY=0.46, lumbarY=0.21, cervicalY=0.30, headFromCervicalY=0.178, hipX=0.092, headY=0.688,
    headR=0.136, heel=0.055, ball=0.118, toe=0.192, seatDrop=0.082, stance=0.098, handLength=0.134))

# Natural ANSUR II adult arm lengths at `RIG.height` (forearm/upper-arm ratio = 0.862).
NATURAL_ARM = freeze_data(Obj(upperArm=0.325, forearm=0.280))

# Named trunk build silhouettes for `createFigure({ trunkShape })`.
TRUNK_SHAPES = freeze_data(Obj(slender=freeze_data(Obj(build=0.88, shoulderScale=0.94, depthScale=0.90)),
    average=freeze_data(Obj(build=1.00, shoulderScale=1.00, depthScale=1.00)), broad=freeze_data(Obj(build=1.14,
    shoulderScale=1.10, depthScale=1.10))))

# Supported standing/seated/aged postures for `createFigure({ posture })` and `restPose()`.
FIGURE_POSTURES = freeze_data(["standing", "seated", "elder"])

# Supported hat styles for `createFigure({ hat })`.
HAT_STYLES = freeze_data(["fedora", "flatcap", "flatCap", "topHat", "beret", "sunHat"])

# Tailored architectural wool & woven-linen wardrobe tones (zero glaring flat white).
GARMENT_SWATCHES = freeze_data(Obj(charcoal=freeze_data(Obj(color="#58524B", tex="woolTwill", roughness=0.88)),
    slate=freeze_data(Obj(color="#6E7C86", tex="woolTwill", roughness=0.88)), walnut=freeze_data(Obj(color="#7A624E",
    tex="woolTwill", roughness=0.88)), ochre=freeze_data(Obj(color="#A68856", tex="woolTwill", roughness=0.88)),
    umber=freeze_data(Obj(color="#755D49", tex="woolTwill", roughness=0.88)), espresso=freeze_data(Obj(color="#463C35",
    tex="woolTwill", roughness=0.89)), stone=freeze_data(Obj(color="#8F867A", tex="linen", roughness=0.88)),
    oatmeal=freeze_data(Obj(color="#9E9484", tex="linen", roughness=0.89))))

def buildGarmentMaterial(K, swatchKey):
    spec = js_at(GARMENT_SWATCHES, swatchKey) or GARMENT_SWATCHES.charcoal
    matName = f"garment.{text(swatchKey)}"
    map = get(K.tex, spec.tex) or None
    if map:
        m_2 = K.mapped(map, spec.roughness, 0.01, Obj(color=spec.color, name=matName))
        if not truthy(m_2.name):
            m_2.name = matName
        return m_2
    m = K.mat(spec.color, spec.roughness, 0.01, Obj(name=matName))
    if not truthy(m.name):
        m.name = matName
    return m

def shape(curl, cup=undefined, thumbAbduct=undefined, thumbOppose=undefined, grasp=undefined, wristPitch=0, wristYaw=0):
    return freeze_data(Obj(curl=curl, cup=cup, thumbAbduct=thumbAbduct, thumbOppose=thumbOppose, wristPitch=wristPitch,
        wristYaw=wristYaw, grasp=freeze_data(grasp)))

# Hand shapes. `grasp` is the contact point in the hand frame (wrist origin, +Z fingers, -Y palm).
HAND_PRESETS = freeze_data(Obj(relaxed=shape(0.5, 0.28, 0.12, 0.25, [0, -0.02, 0.062]), rest_flat=shape(0.12, 0.05,
    0.25, 0.1, [0, -0.014, 0.055]), writing_pinch=shape(1.2, 0.45, 0.35, 1.1, [0, -0.026, 0.07]), type_hover=shape(0.6,
    0.2, 0.25, 0.2, [0, -0.03, 0.095], -0.12), handle_grip=shape(1.45, 0.4, 0.22, 1.08, [0, -0.024, 0.058]),
    cup_cradle=shape(0.9, 0.55, 0.3, 0.6, [0, -0.024, 0.062]), book_hold=shape(0.25, 0.1, 0.4, 0.3, [0, -0.016, 0.06]),
    open_gesture=shape(0.1, 0.1, 0.6, 0.05, [0, -0.014, 0.06]), lever_pull=shape(1.5, 0.45, 0.2, 1.15, [0, -0.025,
    0.056])))

def resolveHandShape(value, *_):
    if not value:
        return HAND_PRESETS.relaxed
    if isinstance(value, str):
        return js_at(HAND_PRESETS, value) or js_at(HAND_POSES, value) or HAND_PRESETS.relaxed
    return value

def blendHandShape(a, b, w):
    A = resolveHandShape(a)
    B = resolveHandShape(b)
    if w <= 0:
        return A
    if w >= 1:
        return B
    if truthy(A.joints) or truthy(B.joints):
        return blendArticulatedShape(A, B, w)
    fingertip = lerp(A.fingertip or 0, B.fingertip or 0, w)
    # Articulated hands blend the joints of both ends; the mitt reads the fields below.
    return rememberBlend(merge(Obj(fingertip=fingertip) if fingertip else None, curl=lerp(A.curl, B.curl, w),
        cup=lerp(A.cup, B.cup, w), thumbAbduct=lerp(A.thumbAbduct, B.thumbAbduct, w), thumbOppose=lerp(A.thumbOppose,
        B.thumbOppose, w), wristPitch=lerp(A.wristPitch, B.wristPitch, w), wristYaw=lerp(A.wristYaw, B.wristYaw, w),
        grasp=[lerp(A.grasp[0], B.grasp[0], w), lerp(A.grasp[1], B.grasp[1], w), lerp(A.grasp[2], B.grasp[2], w)]), A,
        B, w)

def reachHandShape(from_, to, opts):
    """Hand shape of a reach or a release: opens from `from` by `openW`, then closes onto `to` by
    `closeW`. The mitt blends exactly those two steps. An articulated hand reads the phase `u`
    and the real `seconds` instead and opens only as far as its joint rates allow, with the
    widest aperture at `peak`.
    """
    openW, closeW, u, seconds, peak = fields(opts, openW=undefined, closeW=undefined, u=undefined, seconds=undefined,
        peak=0.75)
    shape = blendHandShape(blendHandShape(from_, HAND_PRESETS.open_gesture, openW), to, closeW)
    a = resolveHandShape(from_)
    b = resolveHandShape(to)
    if not u > 0:
        return a
    if u >= 1:
        return b
    return rememberBlend(merge(Obj(fingertip=shape.fingertip) if shape.fingertip else None, curl=shape.curl,
        cup=shape.cup, thumbAbduct=shape.thumbAbduct, thumbOppose=shape.thumbOppose, wristPitch=shape.wristPitch,
        wristYaw=shape.wristYaw, grasp=[shape.grasp[0], shape.grasp[1], shape.grasp[2]]), a, b, u, seconds, peak)

# ── Seamless two-mesh sculptural hand (mitt + articulated thumb) ─────────────
MITT_SEGS = 14
CURL_START = 0.42
STATION_S = [0, 0.12, 0.34, 0.56, 0.78, 0.92]
STATION_A = [0.022, 0.0265, 0.038, 0.0375, 0.0335, 0.025]
STATION_B = [0.019, 0.0165, 0.014, 0.012, 0.0105, 0.009]

def station(table, s):
    if s <= 0:
        return table[0]
    for i in range(len(STATION_S) - 1):
        if s <= STATION_S[i + 1]:
            u = div(s - STATION_S[i], STATION_S[i + 1] - STATION_S[i])
            k = u * u * (3 - 2 * u)
            return lerp(table[i], table[i + 1], k)
    return table[len(table) - 1]

def fn():
    rings = [Obj(s=0, back=0.012, scale=0.72)]
    for s in [0, 0.06, 0.12, 0.23, 0.34, 0.45, 0.56, 0.67, 0.78, 0.85, 0.92]:
        rings.append(Obj(s=s, back=0, scale=1))
    for u in [0.5, 0.866]:
        rings.append(Obj(s=0.92 + 0.08 * u, back=0, scale=math.sqrt(1 - u * u)))
    return rings
MITT_RINGS = fn()

def fn_2():
    idx = []
    R = len(MITT_RINGS)
    tip = 1 + R * MITT_SEGS
    for j in range(MITT_SEGS):
        idx.extend([0, 1 + (j + 1) % MITT_SEGS, 1 + j])
    for r in range(R - 1):
        for j in range(MITT_SEGS):
            a = 1 + r * MITT_SEGS + j
            b = 1 + r * MITT_SEGS + (j + 1) % MITT_SEGS
            c = b + MITT_SEGS
            d = a + MITT_SEGS
            idx.extend([a, b, c, a, c, d])
    for j in range(MITT_SEGS):
        idx.extend([1 + (R - 1) * MITT_SEGS + j, 1 + (R - 1) * MITT_SEGS + (j + 1) % MITT_SEGS, tip])
    return idx
MITT_INDEX = fn_2()

# Pre-allocated centreline buffers for zero-GC hand deformation.
_handSteps = 48
_handYs = Float64Array(_handSteps + 1)
_handZs = Float64Array(_handSteps + 1)
_handTh = Float64Array(_handSteps + 1)

def buildHand(K, end, material, side, name):
    root = K.anchor(end, f"{text(name)}.hand")
    count = 2 + len(MITT_RINGS) * MITT_SEGS
    geo = T.BufferGeometry()
    position = T.Float32BufferAttribute(Float32Array(count * 3), 3)
    geo.setAttribute("position", position)
    geo.setAttribute("uv", T.Float32BufferAttribute(Float32Array(count * 2), 2))
    geo.setIndex(MITT_INDEX)
    mitt = K.solid(K.mesh(root, geo, material))
    mitt.name = f"{text(name)}.mitt"
    mitt.userData.nxDynamicGeometry = True
    mitt.userData.nxNoBake = True
    root.userData.nxDynamic = True
    mitt.frustumCulled = False

    thumb = K.dynamic(root, f"{text(name)}.thumb", -side * 0.027, -0.004, 0.034)
    thumb.rotation.order = "YXZ"
    cap = K.lathe(thumb, material, [[0, -0.0125], [0.0088, -0.0088], [0.0125, 0], [0.0098, 0.04], [0.0068, 0.047], [0,
        0.05]], 0, 0, 0, 10)
    cap.rotation.x = pi / 2
    cap.name = f"{text(name)}.thumbMesh"

    L = RIG.handLength
    rig = Obj(root=root, mitt=mitt, thumb=thumb, side=side, shape=None, curl=None, cup=None)

    def setShape(value, *_):
        p = resolveHandShape(value)
        rig.shape = p
        root.rotation.set(p.wristPitch, -side * p.wristYaw, 0)
        thumb.rotation.set(0.75 * p.thumbOppose, -side * (0.45 + 0.5 * p.thumbAbduct), 0)
        press = p.fingertip or 0
        pad = p.grasp if press else None
        # A pooled blend may reuse the same mutable grasp array at another weight.
        if p.curl == rig.curl and p.cup == rig.cup and same(pad, rig.pad) and press == rig.press:
            return
        rig.pad = None if truthy(pad) and not frozen(pad) else pad
        rig.press = press
        rig.curl = p.curl
        rig.cup = p.cup

        arr = position.array
        _handYs[0] = 0
        _handZs[0] = 0
        _handTh[0] = 0
        for i in range(1, _handSteps + 1):
            sm = (i - 0.5) / _handSteps
            u = clamp(div(sm - CURL_START, 1 - CURL_START))
            angle = p.curl * u * u * u * (10 + u * (-15 + 6 * u))
            _handYs[i] = js_at(_handYs, i - 1) - math.sin(angle) * L / _handSteps
            _handZs[i] = js_at(_handZs, i - 1) + math.cos(angle) * L / _handSteps
            ue = clamp(div(i / _handSteps - CURL_START, 1 - CURL_START))
            _handTh[i] = p.curl * ue * ue * ue * (10 + ue * (-15 + 6 * ue))

        arr[0] = 0
        arr[1] = 0
        arr[2] = -0.018
        for r in range(len(MITT_RINGS)):
            ring = MITT_RINGS[r]
            f = clamp(ring.s) * _handSteps
            idx = min(_handSteps - 1, math.floor(f))
            frac = f - idx
            cy = lerp(_handYs[idx], _handYs[idx + 1], frac)
            cz = lerp(_handZs[idx], _handZs[idx + 1], frac)
            angle = lerp(_handTh[idx], _handTh[idx + 1], frac)
            cx = 0
            a = station(STATION_A, ring.s) * ring.scale
            if truthy(pad) and ring.s > 0.45:
                # Arch from the knuckles to the playing surface. Distribute the
                # quarter turn evenly so rings don't fold over on a short reach.
                u = (ring.s - 0.45) / 0.55
                w = u * u * (3 - 2 * u)
                cx = pad[0] * w * press
                cy = lerp(cy, pad[1] * w + 0.066 * u * u * (1 - u), press)
                cz = lerp(cz, lerp(0.45 * L, pad[2], w) + 0.55 * L * u * (1 - u) ** 2, press)
                angle = lerp(angle, 0.5 * pi * u, press)
                a *= 1 - 0.82 * min(1, w * 1.5) * press
            b = station(STATION_B, ring.s) * ring.scale
            env = math.sin(pi * ring.s / 0.92) ** 2 if ring.s > 0 and ring.s < 0.92 else 0
            upY = math.cos(angle)
            upZ = math.sin(angle)
            for j in range(MITT_SEGS):
                t = div(j, MITT_SEGS) * 2 * pi
                ct = math.cos(t)
                st = math.sin(t)
                x = sign(ct) * a * power(abs(ct), 0.83)
                y = sign(st) * b * power(abs(st), 0.83) - p.cup * 0.35 * a * (x / (a or 1)) ** 2 * env
                k_2 = (1 + r * MITT_SEGS + j) * 3
                arr[k_2] = cx + x
                arr[k_2 + 1] = cy + upY * y
                arr[k_2 + 2] = cz + upZ * y - ring.back
        k = (count - 1) * 3
        arr[k] = pad[0] * press if truthy(pad) else 0
        arr[k + 1] = lerp(_handYs[_handSteps], pad[1], press) if truthy(pad) else _handYs[_handSteps]
        arr[k + 2] = lerp(_handZs[_handSteps], pad[2], press) if truthy(pad) else _handZs[_handSteps]
        position.needsUpdate = True
        geo.computeVertexNormals()
        geo.computeBoundingSphere()
    rig.setShape = setShape

    rig.setShape("relaxed")
    return rig

# ── Sculpted tapered Oxford / dress shoe & boot with Perry 4-rocker toe pivot ─
def _extrudeSideProfile(K, shape, width, bevelSize, bevelThickness):
    depth = max(0.008, width - 2 * bevelThickness)
    geo = T.ExtrudeGeometry(shape, Obj(depth=depth, bevelEnabled=True, bevelSize=bevelSize,
        bevelThickness=bevelThickness, bevelSegments=4, curveSegments=16))
    # Shape space: X = shoe forward (+Z in foot space), Y = vertical (+Y in foot space).
    # Extrude along +Z, center on width, then rotate +90 deg around Y -> shape +X maps to foot +Z?
    # Wait: rotateY(-PI/2) maps (x, y, z) -> (-z, y, x), so shape +X -> foot +Z, centered width -> foot X.
    geo.translate(0, 0, -depth * 0.5)
    geo.rotateY(-math.pi * 0.5)
    geo.computeVertexNormals()
    return K.ensureOutward(geo)

def buildShoe(K, end, opts):
    shoeMat, soleMat, trouserMat, footwear, name = fields(opts, shoeMat=undefined, soleMat=undefined,
        trouserMat=undefined, footwear="formal", name=undefined)
    # Refined tapered ankle joint bridging trouser cuff smoothly into shoe collar.
    K.egg(end, trouserMat, 0, 0.006, -0.002, 0.043, 0.036, 0.045, 12).name = f"{text(name)}.ankleCap"

    # Ground plane is strictly y = soleBot = -RIG.ankleY = -0.096.
    soleBot = -RIG.ankleY
    isCasual = footwear == "casual"
    heelH = 0.012 if isCasual else 0.018
    soleH = 0.010
    bSoleS = 0.0022
    bSoleT = 0.0032

    # 1. Sleek stacked dress heel + arched waist sole (flush under upper, zero pancake overhang).
    soleShape = T.Shape()
    soleShape.moveTo(-0.048 + bSoleS, soleBot + bSoleS)
    soleShape.lineTo(-0.002 - bSoleS, soleBot + bSoleS)
    if isCasual:
        soleShape.lineTo(RIG.ball + 0.004, soleBot + bSoleS)
    else:
        # Authentic dress-shoe arch lift between heel breast and forefoot ball
        soleShape.lineTo(0.004, soleBot + 0.007 + bSoleS)
        soleShape.lineTo(0.046, soleBot + 0.006 + bSoleS)
        soleShape.lineTo(0.068, soleBot + bSoleS)
        soleShape.lineTo(RIG.ball + 0.004, soleBot + bSoleS)
    soleShape.lineTo(RIG.ball + 0.004, soleBot + soleH - bSoleS)
    soleShape.lineTo(0.004, soleBot + heelH - bSoleS)
    soleShape.lineTo(-0.048 + bSoleS, soleBot + heelH - bSoleS)
    soleShape.closePath()
    midSoleGeo = _extrudeSideProfile(K, soleShape, 0.074, bSoleS, bSoleT)
    midSoleGeo.computeBoundingBox()
    midSoleGeo.translate(0, soleBot - midSoleGeo.boundingBox.min.y, 0)
    midSoleMesh = K.mesh(end, midSoleGeo, soleMat)
    midSoleMesh.name = f"{text(name)}.midSole"

    # 2. Continuous sculpted Oxford / dress shoe hindfoot, quarter & instep vamp (one clean beveled last).
    bUpS = 0.0065
    bUpT = 0.0115
    upperShape = T.Shape()
    yBase = soleBot + soleH - 0.001 + bUpS
    yHeelSeat = soleBot + heelH - 0.002 + bUpS
    zBack = -0.047 + bUpS
    zBall = RIG.ball + 0.010 - bUpS
    yCollar = soleBot + (0.098 if footwear == "boot" else 0.084) - bUpS
    yInstep = soleBot + 0.066 - bUpS
    yBallTop = soleBot + 0.040 - bUpS

    upperShape.moveTo(zBack + 0.004, yHeelSeat)
    upperShape.lineTo(zBall, yBase)
    upperShape.lineTo(zBall, yBallTop)
    # Graceful Oxford instep slope from ball up to tongue / ankle throat
    upperShape.bezierCurveTo(zBall - 0.036, yBallTop + 0.008, 0.040, yInstep + 0.004, 0.026, yCollar - 0.004)
    # Subtle concave ankle quarter dip to rounded Achilles heel counter
    upperShape.quadraticCurveTo(0.002, yCollar - 0.014, -0.028, yCollar - 0.003)
    upperShape.quadraticCurveTo(zBack - 0.004, yCollar - 0.010, zBack, yHeelSeat + 0.020)
    upperShape.quadraticCurveTo(zBack, yHeelSeat, zBack + 0.004, yHeelSeat)
    upperShape.closePath()
    vampMesh = K.mesh(end, _extrudeSideProfile(K, upperShape, 0.076, bUpS, bUpT), shoeMat)
    vampMesh.name = f"{text(name)}.shoeVamp"

    if footwear == "boot":
        K.lathe(end, shoeMat, [[0, soleBot + 0.078], [0.042, soleBot + 0.080], [0.045, soleBot + 0.145], [0.047,
            soleBot + 0.184], [0, soleBot + 0.186]], 0, 0, -0.004, 16).name = f"{text(name)}.bootShaft"

    # 3. Articulated forefoot almond toe-box pivot at metatarsal ball (z = RIG.ball) for Perry Rocker 3 & 4.
    # Keep all toePivot geometry strictly at z >= 0 so upward Rocker 3/4 flexion never dips behind the pivot below y = 0.
    toePivot = K.dynamic(end, f"{text(name)}.toePivot", 0, soleBot, RIG.ball)

    # Flush thin forefoot sole with subtle dress toe spring at the front tip (min.y === 0.0 exact)
    foreSoleShape = T.Shape()
    foreSoleShape.moveTo(bSoleS, bSoleS)
    foreSoleShape.lineTo(0.048, bSoleS)
    foreSoleShape.quadraticCurveTo(0.066 - bSoleS, 0.002, 0.068 - bSoleS, 0.005 + bSoleS)
    foreSoleShape.lineTo(0.064 - bSoleS, soleH + 0.002 - bSoleS)
    foreSoleShape.lineTo(bSoleS, soleH - bSoleS)
    foreSoleShape.closePath()
    foreSoleGeo = _extrudeSideProfile(K, foreSoleShape, 0.066, bSoleS, bSoleT)
    foreSoleGeo.computeBoundingBox()
    foreSoleGeo.translate(0, -foreSoleGeo.boundingBox.min.y, 0)
    foreSoleMesh = K.mesh(toePivot, foreSoleGeo, soleMat)
    foreSoleMesh.name = f"{text(name)}.foreSole"

    # Tapered sculpted almond toe cap seated strictly z >= 0 (overlapped smoothly by hindfoot zBall = RIG.ball + 0.010)
    bToeS = 0.0055
    bToeT = 0.0125
    toeShape = T.Shape()
    yToeBot = soleH + 0.001 + bToeS
    yToeBack = 0.040 - bToeS
    zTip = 0.070 - bToeS
    toeShape.moveTo(bToeS, yToeBot)
    toeShape.lineTo(zTip - 0.008, yToeBot + 0.002)
    # Crisp tapered dress-shoe toe dome
    toeShape.bezierCurveTo(zTip + 0.002, yToeBot + 0.004, zTip + 0.001, 0.022, zTip - 0.014, 0.026)
    toeShape.bezierCurveTo(0.032, 0.033, 0.012, yToeBack, bToeS, yToeBack)
    toeShape.closePath()
    toeCapMesh = K.mesh(toePivot, _extrudeSideProfile(K, toeShape, 0.068, bToeS, bToeT), shoeMat)
    toeCapMesh.name = f"{text(name)}.toeCap"

    return toePivot

# ── Headwear, hairstyles & glasses ──────────────────────────────────────────
def addHair(K, head, style, material, name):
    def egg(x=undefined, y=undefined, z=undefined, a=undefined, b=undefined, c=undefined, rx=undefined, *_):
        if rx is undefined:
            rx = 0
        o = K.egg(head, material, x, y, z, a, b, c, 16)
        o.rotation.x = rx
        o.name = f"{text(name)}.hair"
        return o
    if style == "bald":
        return
    if style == "cropped":
        egg(0, 0.092, -0.02, 0.103, 0.062, 0.108, 0.3)
        return
    egg(0, 0.084, -0.026, 0.106, 0.078, 0.112, 0.36)
    egg(0, 0.03, -0.074, 0.094, 0.098, 0.058, 0.22)
    if style == "swept":
        egg(0.012, 0.126, 0.03, 0.082, 0.04, 0.072, 0.1)
    if style == "bun":
        egg(0, 0.1, -0.112, 0.045, 0.045, 0.045)
    if style == "long":
        egg(0, -0.03, -0.082, 0.1, 0.15, 0.058, 0.08)

def addGlasses(K, head, name):
    m = K.m
    for sx in [-1, 1]:
        lens = K.ring(head, m.bronzeDark, sx * 0.037, 0.012, 0.109, 0.027, 0.0026, 20)
        lens.rotation.set(0, sx * 0.16, 0)
        lens.name = f"{text(name)}.lensFrame"
        # From the lens out to a hinge, then back along the side of the head to where the ear would be
        arm = [[0.063, 0.014, 0.104], [0.090, 0.015, 0.074], [0.1025, 0.016, 0.036], [0.1035, 0.016, -0.002]]
        K.pipe(head, m.bronzeDark, [[sx * x, y, z] for x, y, z in arm], 0.0018, 6).name = f"{text(name)}.temple"
    K.rod(head, m.bronzeDark, [-0.011, 0.016, 0.114], [0.011, 0.016, 0.114], 0.002, 5).name = f"{text(name)}.bridge"

def addHat(K, head, style, name):
    m = K.m
    hat = K.anchor(head, f"{text(name)}.hat", 0, 0.092, 0)
    if style == "fedora":
        K.egg(hat, m.recess, 0, 0, 0, 0.164, 0.014, 0.146, 20).name = f"{text(name)}.brim"
        K.lathe(hat, m.coal, [[0, 0], [0.117, 0], [0.108, 0.084], [0.095, 0.108], [0.06, 0.109], [0.041, 0.082], [0,
            0.08]], 0, 0, 0, 24).name = f"{text(name)}.crown"
        K.cylOn(hat, m.suit, 0, 0.012, 0, 0.119, 0.026, 24).name = f"{text(name)}.band"
        hat.rotation.set(0.065, 0, 0.09)
    elif style == "topHat":
        # 1840s gentleman's stovepipe top hat: curled D'Orsay brim, tall bell-crowned silk plush body, satin band.
        felt = K.mat("#262326", 0.68, 0.03, Obj(name="topHat.felt"))
        band = K.mat("#1B191D", 0.42, 0.05, Obj(name="topHat.band"))
        brim = K.lathe(hat, felt, [[0, -0.004], [0.112, -0.005], [0.148, -0.001], [0.160, 0.009], [0.156, 0.015],
            [0.140, 0.008], [0.108, 0.006], [0, 0.006]], 0, 0, 0, 28)
        brim.scale.set(0.95, 1, 1.08)
        brim.name = f"{text(name)}.brim"
        crown = K.lathe(hat, felt, [[0, 0.002], [0.105, 0.002], [0.101, 0.052], [0.105, 0.125], [0.112, 0.168], [0.104,
            0.176], [0, 0.177]], 0, 0, 0, 28)
        crown.scale.set(0.96, 1, 1.05)
        crown.name = f"{text(name)}.crown"
        ribbon = K.cylOn(hat, band, 0, 0.008, 0, 0.106, 0.030, 28)
        ribbon.scale.set(0.96, 1, 1.05)
        ribbon.name = f"{text(name)}.band"
        hat.rotation.set(-0.04, 0, 0.03)
    elif style == "beret":
        # Draped wool beret with asymmetric cant and central stalk.
        wool = K.mat("#3D3438", 0.90, 0.01, Obj(name="beret.wool"))
        band = K.cylOn(hat, wool, 0, -0.008, 0, 0.103, 0.022, 24)
        band.scale.set(0.96, 1, 1.04)
        band.name = f"{text(name)}.band"
        cap = K.egg(hat, wool, 0.014, 0.028, -0.006, 0.144, 0.038, 0.144, 24)
        cap.rotation.set(0.08, 0, -0.22)
        cap.name = f"{text(name)}.cap"
        stem = K.cylOn(hat, wool, 0.024, 0.062, -0.008, 0.006, 0.018, 10)
        stem.rotation.z = -0.22
        stem.name = f"{text(name)}.crown"
    elif style == "sunHat":
        # Wide woven straw sun hat with gently drooping brim and ribbon band.
        straw = K.mat("#C8B07E", 0.86, 0.01, Obj(name="sunHat.straw"))
        ribbonMat = K.mat("#4C3D35", 0.72, 0.02, Obj(name="sunHat.ribbon"))
        brim = K.lathe(hat, straw, [[0, 0.002], [0.104, 0.002], [0.155, -0.002], [0.210, -0.018], [0.216, -0.012],
            [0.160, 0.006], [0.108, 0.012], [0, 0.012]], 0, 0, 0, 32)
        brim.scale.set(0.97, 1, 1.05)
        brim.name = f"{text(name)}.brim"
        crown = K.lathe(hat, straw, [[0, 0.008], [0.106, 0.008], [0.103, 0.055], [0.088, 0.084], [0.052, 0.092], [0,
            0.094]], 0, 0, 0, 24)
        crown.scale.set(0.96, 1, 1.04)
        crown.name = f"{text(name)}.crown"
        band = K.cylOn(hat, ribbonMat, 0, 0.012, 0, 0.108, 0.022, 24)
        band.scale.set(0.96, 1, 1.04)
        band.name = f"{text(name)}.band"
        hat.rotation.set(-0.08, 0, 0.03)
    else:
        # Classic flatcap (`flatcap` or `flatCap`).
        K.egg(hat, m.coal, 0, 0.022, -0.012, 0.12, 0.04, 0.128, 18).name = f"{text(name)}.cap"
        K.egg(hat, m.coal, 0, 0.004, 0.105, 0.075, 0.008, 0.05, 14).name = f"{text(name)}.peak"
    return hat

# The hand target is measured in ribcage space so turning the torso alone
# doesn't shrug the shoulders. Share this curve with the elbow predictor.
def shoulderSocket(out, dims, pose, hand, stageToChest):
    side = 1 if hand else -1
    x = div(side * dims.shoulderX, dims.scale)
    y = RIG.shoulderY - RIG.lumbarY
    if not dims.articulated:
        return out.set(x, y, 0)
    out.fromArray(pose.hands[hand].pos).applyMatrix4(stageToChest)
    reach = glide(0.16, 0.65, out.z)
    lift = glide(-0.28, 0.42, out.y - y)
    breath = clamp(div(pose.shoulderBreath or 0, dims.scale), -0.008, 0.008)
    return out.set(x - side * 0.009 * reach, y + 0.032 * lift + breath, 0.033 * reach)

def createFigure(K, parent, opts=undefined):
    """Builds an articulated architectural figure.

    @param {object} K - Atelier instance from `createAtelier`
    @param {object} parent - Parent Three.js Object3D
    Use armPosture: 'relaxed' for a torso-relative hanging elbow through casual
    reaches. The standard posture retains the original swivel convention.
    Set upperBody: 'articulated' to move the clavicles with breathing and
    reaching, and lower the elbows while preserving total arm length.
    Set hands: 'articulated' for five-digit hands driven by the same shapes; every mitt
    preset has an articulated counterpart and `HAND_POSES` adds named postures. Their girth
    follows `build`; `handGirth` (1 is average) and `handTaper` (0 blunt, 1 natural) override it.
    Figures wear one-piece cloth (`garments: 'continuous'`, see `clothing.js`) by default, with
    `figure.garments` populated and `figure.panels` holding only `null`s. Set `garments: 'panels'`
    for the cheaper simple figure of stacked torso shells and separate coat and apron panels (e.g. for
    crowds, distant figures, or code that drives `figure.panels`).
    Set hair to an object such as `{ model: 'bob', color: '#43322A' }` for modelled hair (see `dressHair()` in `hair.js`).
    Set footwear to an object such as `{ kind: 'derby', color: '#5A3420' }` for modelled shoes (see `wearFootwear()` in `footwear.js`).
    @param {object} [opts] - `{ name, height = 1.72, build = 1, x, y, z, yaw, skin, hair = 'short',
      hairColor, glasses, hat: 'fedora' | 'flatcap', collar: 'band' | 'turtleneck' | 'ironGall' | 'lapel',
      coat: 'jacket' | 'overcoat' | 'waistcoat' | 'shirt', footwear: 'formal' | 'casual' | 'boot',
      wardrobe: 'charcoal' | 'slate' | 'walnut' | 'ochre' | 'umber' | 'espresso' | 'stone' | 'oatmeal',
      coatMat, trouserMat, shirtMat, apronMat, shoeMat, apron }`
    """
    if opts is undefined:
        opts = Obj()
    height, trunkShape, hair, collar, coat, footwear, apron, armPosture, upperBody, proportions, defaultPosture, handStyle, handGirth, handTaper, garments = fields(opts,
        height=1.72, trunkShape="average", hair="short", collar="band", coat="jacket", footwear="formal", apron=False,
        armPosture="standard", upperBody="classic", proportions="classic", posture="standing", hands="mitt",
        handGirth=None, handTaper=1, garments="continuous")
    if not has_own(TRUNK_SHAPES, trunkShape):
        raise RangeError(f"createFigure: unknown trunkShape '{text(trunkShape)}' (expected one of {join(keys(TRUNK_SHAPES), ", ")})")
    if proportions != "classic" and proportions != "natural":
        raise RangeError(f"createFigure: unknown proportions '{text(proportions)}' (expected 'classic' or 'natural')")
    if not includes(FIGURE_POSTURES, defaultPosture):
        raise RangeError(f"createFigure: unknown posture '{text(defaultPosture)}' (expected one of {join(FIGURE_POSTURES, ", ")})")
    shapeSpec = TRUNK_SHAPES[trunkShape]
    build = shapeSpec.build if nil(opts.build) else opts.build
    if garments != "panels" and garments != "continuous":
        raise RangeError(f"createFigure: unknown garments style '{text(garments)}' (expected 'continuous' or 'panels')")
    if not has_own(GARMENT_CUTS, coat):
        raise RangeError(f"createFigure: unknown coat '{text(coat)}' (expected one of {", ".join([f"'{text(c)}'" for c in keys(GARMENT_CUTS)])})")
    onePiece = garments == "continuous"
    natural = proportions == "natural"
    handScale = NATURAL_HAND_SCALE if natural else 1
    modelledHair = hair is not None and is_object(hair)
    modelledShoes = footwear is not None and is_object(footwear)
    if handStyle != "mitt" and handStyle != "articulated":
        raise RangeError(f"createFigure: unknown hands style '{text(handStyle)}'")
    fingers = handForm(Obj(girth=girthOfBuild(build) if nil(handGirth) else handGirth, taper=handTaper,
        scale=handScale)) if handStyle == "articulated" else None
    articulated = upperBody == "articulated"
    name = uid("Figure", opts.name)
    m = K.m
    def V(x=undefined, y=undefined, z=undefined):
        if x is undefined:
            x = 0
        if y is undefined:
            y = 0
        if z is undefined:
            z = 0
        return T.Vector3(x, y, z)
    scale = div(height, RIG.height)

    skin = K.mat(opts.skin or K.blend(K.palette.ash, K.palette.ember, 0.22), 0.76, 0.01)
    hairMat = K.mat(opts.hairColor or K.palette.raised, 0.84, 0.02)

    standingSwivel = -0.08 if armPosture == "relaxed" else -0.72

    # Textured architectural wool & woven-linen wardrobe defaults (never bright flat white).
    defaultCoatSwatch = opts.wardrobe or ("charcoal" if coat == "overcoat" or coat == "frockCoat" else "walnut"
        if coat == "waistcoat" or coat == "cardigan" else "umber" if coat == "shirt" else "stone" if coat == "dress"
        or coat == "skirt" else "espresso" if coat == "longRobe" or coat == "wrappedRobe" else "slate")
    coatMat = opts.coatMat or buildGarmentMaterial(K, defaultCoatSwatch)
    trouserMat = opts.trouserMat or buildGarmentMaterial(K, "espresso")
    shirtMat = opts.shirtMat or buildGarmentMaterial(K, opts.wardrobe or "stone" if coat == "shirt" else "stone")
    apronMat = opts.apronMat or buildGarmentMaterial(K, "oatmeal")
    shoeMat = opts.shoeMat or K.mat("#2A221D", 0.56, 0.04)
    soleMat = m.walnut

    root = K.dynamic(parent, name, opts.x if truthy(opts.x) else 0, opts.y if truthy(opts.y) else 0,
        opts.z if truthy(opts.z) else 0)
    root.rotation.y = opts.yaw or 0
    root.userData.nxFigure = True
    root.userData.figureMetrics = Obj(s=scale)
    body = K.anchor(root, f"{text(name)}.body")
    body.scale.setScalar(scale)

    # White & Panjabi 3-bone spine hierarchy: hips -> lumbar -> thoracic -> cervical -> head.
    hips = K.dynamic(body, f"{text(name)}.hips", 0, RIG.hipY, 0)
    hips.rotation.order = "YXZ"
    lumbar = K.dynamic(hips, f"{text(name)}.lumbar", 0, 0, 0)
    lumbar.rotation.order = "YXZ"
    thoracic = K.dynamic(lumbar, f"{text(name)}.thoracic", 0, RIG.lumbarY, 0)
    thoracic.rotation.order = "YXZ"
    cervical = K.dynamic(thoracic, f"{text(name)}.cervical", 0, RIG.cervicalY, 0.004)
    cervical.rotation.order = "YXZ"
    head = K.dynamic(cervical, f"{text(name)}.head", 0, RIG.headFromCervicalY, 0.004)
    head.rotation.order = "YXZ"

    # Legacy alias: `spine` points to the lumbar/torso root while `spineBones` exposes all 3 joints.
    spine = lumbar

    # Head & neck (signature clean smooth ovoid skull — silhouette-driven characterisation via hair, moustache, hats & collars).
    K.egg(head, skin, 0, 0, 0, 0.1, RIG.headR, 0.11, 24).name = f"{text(name)}.skull"
    K.cylOn(cervical, skin, 0, -0.04, -0.004, 0.056, 0.20, 14).name = f"{text(name)}.neck"
    addHair(K, head, "bald" if modelledHair else hair, hairMat, name)
    if opts.glasses:
        addGlasses(K, head, name)
    hat = addHat(K, head, opts.hat, name) if opts.hat else None
    tagHead(head, Obj(id=f"{text(name)}.head", radius=0.125))

    # Watertight 2-piece overlapping tailored torso (lumbar waist + thoracic ribcage) for 3-bone flexion.
    torsoMat = coatMat if coat == "waistcoat" else shirtMat if coat == "shirt" else coatMat
    lowerTorso = K.lathe(lumbar, torsoMat, [[0, -0.058], [0.156, -0.058], [0.166, 0.015], [0.158, 0.14], [0.154, 0.21],
        [0.140, 0.244], [0.092, 0.258], [0, 0.262]], 0, 0, 0, 26)
    lowerTorso.scale.set(build, 1, 0.66 * shapeSpec.depthScale)
    lowerTorso.name = f"{text(name)}.torsoLower"

    upperTorso = K.lathe(thoracic, torsoMat, [[0, -0.044], [0.112, -0.036], [0.152, -0.008], [0.162, 0.055], [0.188,
        0.205], [0.206, 0.256], [0.186, 0.296], [0.080, 0.336], [0, 0.336]], 0, 0, 0, 26)
    upperTorso.scale.set(build, 1, 0.66 * shapeSpec.depthScale)
    upperTorso.name = f"{text(name)}.torsoUpper"

    # Pelvis / tailored trouser seat.
    K.egg(hips, trouserMat, 0, -0.006, 0, 0.164 * build, 0.096, 0.118 * shapeSpec.depthScale,
        18).name = f"{text(name)}.pelvis"

    # Collars & lapels on thoracic frame.
    colY = 0.336
    if collar == "turtleneck":
        K.cylOn(thoracic, m.suit, 0, colY - 0.046, 0, 0.068, 0.078, 16).name = f"{text(name)}.turtleneck"
    elif collar == "ironGall":
        K.ring(thoracic, m.ironGall, 0, colY + 0.002, 0, 0.068, 0.013, 24).name = f"{text(name)}.collar"
    elif collar == "cravat":
        # 1840s starched standing white linen shirt collar with twin upturned wing points + wrapped silk neckband,
        # crisp sculpted flat silk knot/bow, and thin tailored draped cravat apron tucked cleanly over the waistcoat V.
        linenMat = opts.collarMat or K.mat("#F2ECE0", 0.84, 0.0, Obj(name="cravat.linen"))
        silkMat = opts.cravatMat or K.mat("#2F222A", 0.56, 0.0, Obj(name="cravat.silk"))

        # 1. High standing starched linen shirt collar framing the neck cleanly above the silk cravat (`collarBand` -> neck).
        standCollar = K.lathe(thoracic, linenMat, [[0, colY - 0.016], [0.064, colY - 0.016], [0.066, colY + 0.012],
            [0.070, colY + 0.044], [0.072, colY + 0.056], [0.066, colY + 0.058], [0.060, colY + 0.048], [0.058,
            colY - 0.012], [0, colY - 0.012]], 0, 0, -0.002, 28)
        standCollar.name = f"{text(name)}.collarBand"

        # 2. Twin crisp starched white standing linen collar points rising cleanly along the front-side jawline.
        def collarPointGeo(side):
            steps = 8
            segs = 12
            pts = []
            uvs = []
            idx = []
            for s in range(steps + 1):
                u = div(s, steps)
                y = colY + lerp(0.014, 0.066, u)
                # Curves gently from lateral neck toward forward jaw point with crisp tapered starched peak!
                ang = side * lerp(1.18, 0.44, power(u, 0.85))
                rad = lerp(0.069, 0.076, u) + 0.003 * math.sin(pi * u)
                cx = rad * math.sin(ang)
                cz = rad * math.cos(ang) + 0.004 * u
                halfW = lerp(0.022, 0.0085, power(u, 1.25))
                halfT = lerp(0.0048, 0.0028, u)
                tx = math.cos(ang)
                tz = -math.sin(ang)
                nx = math.sin(ang)
                nz = math.cos(ang)
                for j in range(segs):
                    a = 2 * pi * j / segs
                    cw = halfW * math.cos(a)
                    ct = halfT * math.sin(a)
                    pts.extend([cx + tx * cw + nx * ct, y, cz + tz * cw + nz * ct])
                    uvs.extend([div(j, segs), u])
            botMid = whole(len(pts) / 3)
            ang0 = side * 1.18
            pts.extend([0.069 * math.sin(ang0), colY + 0.013, 0.069 * math.cos(ang0)])
            uvs.extend([0.5, 0])
            topMid = whole(len(pts) / 3)
            ang1 = side * 0.44
            pts.extend([0.076 * math.sin(ang1), colY + 0.067, 0.076 * math.cos(ang1) + 0.004])
            uvs.extend([0.5, 1])
            for s in range(steps):
                for j in range(segs):
                    a = s * segs + j
                    b = s * segs + (j + 1) % segs
                    c = b + segs
                    d = a + segs
                    idx.extend([a, b, c, a, c, d])
            for j in range(segs):
                jn = (j + 1) % segs
                idx.extend([botMid, jn, j])
                idx.extend([topMid, steps * segs + j, steps * segs + jn])
            g = T.BufferGeometry()
            g.setAttribute("position", T.Float32BufferAttribute(pts, 3))
            g.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
            g.setIndex(idx)
            g.computeVertexNormals()
            return K.ensureOutward(g)
        for sx in [-1, 1]:
            wing = K.solid(K.mesh(thoracic, collarPointGeo(sx), linenMat))
            wing.name = f"{text(name)}.collarBand"

        # 3. Pleated wrapped silk cravat neckband hugging the lower collar cleanly so >= 26 mm white linen stands proud above it.
        wrapBand = K.lathe(thoracic, silkMat, [[0, colY - 0.022], [0.073, colY - 0.022], [0.078, colY - 0.008], [0.076,
            colY + 0.008], [0.077, colY + 0.022], [0.072, colY + 0.029], [0, colY + 0.029]], 0, 0, 0.002, 28)
        wrapBand.name = f"{text(name)}.collarBand"

        # 4. Crisp flat wrapped silk center knot + sleek pinched horizontal bow loops resting tightly against the throat.
        chestZ = 0.136 * build * shapeSpec.depthScale
        zBandFront = 0.079 + 0.008 * shapeSpec.depthScale
        def fn():
            steps = 8
            segs = 14
            pts = []
            uvs = []
            idx = []
            for s in range(steps + 1):
                u = div(s, steps)
                y = lerp(0.015, -0.015, u)
                bulge = 1 + 0.18 * math.sin(pi * u)
                hw = lerp(0.017, 0.013, u) * bulge
                hd = 0.0085 * bulge
                for j in range(segs):
                    a = 2 * pi * j / segs
                    pts.extend([hw * math.cos(a), y, hd * math.sin(a)])
                    uvs.extend([div(j, segs), u])
            topMid = whole(len(pts) / 3)
            pts.extend([0, 0.016, 0])
            uvs.extend([0.5, 0])
            botMid = whole(len(pts) / 3)
            pts.extend([0, -0.016, 0])
            uvs.extend([0.5, 1])
            for s in range(steps):
                for j in range(segs):
                    a = s * segs + j
                    b = s * segs + (j + 1) % segs
                    c = b + segs
                    d = a + segs
                    idx.extend([a, d, c, a, c, b])
            for j in range(segs):
                jn = (j + 1) % segs
                idx.extend([topMid, j, jn])
                idx.extend([botMid, steps * segs + jn, steps * segs + j])
            g = T.BufferGeometry()
            g.setAttribute("position", T.Float32BufferAttribute(pts, 3))
            g.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
            g.setIndex(idx)
            g.computeVertexNormals()
            return K.ensureOutward(g)
        knotGeo = fn()
        knot = K.solid(K.mesh(thoracic, knotGeo, silkMat, 0, colY + 0.004, zBandFront))
        knot.name = f"{text(name)}.collar"

        # Sleek flat horizontal silk bow loops sweeping smoothly along the wrapped neckband curve.
        def bowLoopGeo(side):
            steps = 10
            segs = 12
            pts = []
            uvs = []
            idx = []
            for s in range(steps + 1):
                u = div(s, steps)
                x = side * lerp(0.010, 0.052, u)
                # Curves gently back around the neckband radius so bow tips never float out in front!
                z = zBandFront - 0.015 * u * u + 0.002 * math.sin(pi * u)
                y = colY + 0.004 - 0.005 * u
                halfH = lerp(0.011, 0.019, math.sin(pi * clamp(u * 0.92, 0.05, 0.95))) * (lerp(1, 0.42,
                    (u - 0.85) / 0.15) if u > 0.85 else 1)
                halfD = lerp(0.0055, 0.0038, u)
                for j in range(segs):
                    a = 2 * pi * j / segs
                    pts.extend([x, y + halfH * math.cos(a), z + halfD * math.sin(a)])
                    uvs.extend([u, div(j, segs)])
            inMid = whole(len(pts) / 3)
            pts.extend([side * 0.009, colY + 0.004, zBandFront])
            uvs.extend([0, 0.5])
            outMid = whole(len(pts) / 3)
            pts.extend([side * 0.053, colY - 0.001, zBandFront - 0.015])
            uvs.extend([1, 0.5])
            for s in range(steps):
                for j in range(segs):
                    a = s * segs + j
                    b = s * segs + (j + 1) % segs
                    c = b + segs
                    d = a + segs
                    idx.extend([a, b, c, a, c, d])
            for j in range(segs):
                jn = (j + 1) % segs
                idx.extend([inMid, jn, j])
                idx.extend([outMid, steps * segs + j, steps * segs + jn])
            g = T.BufferGeometry()
            g.setAttribute("position", T.Float32BufferAttribute(pts, 3))
            g.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
            g.setIndex(idx)
            g.computeVertexNormals()
            return K.ensureOutward(g)
        for sx in [-1, 1]:
            loop = K.solid(K.mesh(thoracic, bowLoopGeo(sx), silkMat))
            loop.name = f"{text(name)}.collar"

        # 5. Thin, tailored flat overlapping silk cravat ends tucked cleanly into the waistcoat V (zero bulbous lobes).
        def tailShape(wTop, wBot, h, zStart, zChest):
            steps = 12
            segs = 14
            pts = []
            uvs = []
            idx = []
            for s in range(steps + 1):
                u = div(s, steps)
                y = -h * u
                halfW = lerp(wTop, wBot, power(u, 0.72)) * (1 if u < 0.88 else lerp(1, 0.42, (u - 0.88) / 0.12))
                halfD = lerp(0.0048, 0.0030, u)
                zCenter = lerp(zStart, zChest, 1 - power(1 - u, 2.8)) + 0.002 * math.sin(pi * u)
                for j in range(segs):
                    a = 2 * pi * j / segs
                    pts.extend([halfW * math.cos(a), y, zCenter + halfD * math.sin(a)])
                    uvs.extend([div(j, segs), u])
            topMid = whole(len(pts) / 3)
            pts.extend([0, 0.002, zStart])
            uvs.extend([0.5, 0])
            botMid = whole(len(pts) / 3)
            pts.extend([0, -h - 0.002, zChest])
            uvs.extend([0.5, 1])
            for s in range(steps):
                for j in range(segs):
                    a = s * segs + j
                    b = s * segs + (j + 1) % segs
                    c = b + segs
                    d = a + segs
                    idx.extend([a, d, c, a, c, b])
            for j in range(segs):
                jn = (j + 1) % segs
                idx.extend([topMid, j, jn])
                idx.extend([botMid, steps * segs + jn, steps * segs + j])
            g = T.BufferGeometry()
            g.setAttribute("position", T.Float32BufferAttribute(pts, 3))
            g.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
            g.setIndex(idx)
            g.computeVertexNormals()
            return K.ensureOutward(g)
        zKnot = zBandFront + 0.002
        zChestOut = max(0.132, chestZ + 0.011)
        endL = K.solid(K.mesh(thoracic, tailShape(0.016, 0.022, 0.095, zKnot, zChestOut), silkMat))
        endL.position.set(0.008, colY - 0.006, 0)
        endL.rotation.set(0, 0.04, 0.08)
        endL.name = f"{text(name)}.collar"
        endR = K.solid(K.mesh(thoracic, tailShape(0.014, 0.019, 0.084, zKnot - 0.003, zChestOut - 0.004), silkMat))
        endR.position.set(-0.008, colY - 0.008, 0)
        endR.rotation.set(0, -0.04, -0.09)
        endR.name = f"{text(name)}.collar"
    else:
        K.cylOn(thoracic, shirtMat, 0, colY - 0.022, 0, 0.065, 0.028, 16).name = f"{text(name)}.collarBand"
    if collar == "lapel" or coat == "jacket" or coat == "overcoat" or coat == "frockCoat":
        lapelMat = m.coal if coat == "overcoat" else buildGarmentMaterial(K, "espresso")
        for sx in [-1, 1]:
            lap = K.box(thoracic, lapelMat, sx * 0.068 * build, 0.185, 0.122, 0.038, 0.255, 0.016)
            lap.rotation.set(0, sx * 0.4, -sx * 0.34)
            lap.name = f"{text(name)}.lapel"

    # Swept thigh-envelope dynamic closed-manifold coat hems, split overcoat tails & 3-panel aprons.
    panels = Obj(tailL=None, tailR=None, coatFrontL=None, coatFrontR=None, apronFront=None, apronLeft=None,
        apronRight=None)
    garmentRigs = []

    def buildSweptGarmentPanel(key, material, spec):
        rxTop, rzTop, rxBot, rzBot, yTop, yBot, thetaStart, thetaEnd, thickness, segsU, segsV, yAttach, zAttach, kind, side = fields(spec,
            rxTop=undefined, rzTop=undefined, rxBot=undefined, rzBot=undefined, yTop=0, yBot=undefined,
            thetaStart=undefined, thetaEnd=undefined, thickness=0.007, segsU=10, segsV=5, yAttach=0.03, zAttach=0,
            kind=undefined, side=0)

        panel = K.dynamic(hips, f"{text(name)}.{text(key)}", 0, yAttach, zAttach)
        cols = segsU + 1
        rows = segsV + 1
        gridCount = cols * rows
        vertCount = gridCount * 2
        positions = Float32Array(vertCount * 3)
        uvs = Float32Array(vertCount * 2)
        idx = []

        for wall in range(2):
            base = wall * gridCount
            for iv in irange(0, segsV, last=True):
                v = div(iv, segsV)
                for iu in irange(0, segsU, last=True):
                    u = div(iu, segsU)
                    k = (base + iv * cols + iu) * 2
                    uvs[k] = u
                    uvs[k + 1] = v

        outer = 0
        inner = gridCount
        for iv in irange(segsV):
            for iu in irange(segsU):
                a = iv * cols + iu
                b = (iv + 1) * cols + iu
                c = b + 1
                d = a + 1
                idx.extend([outer + a, outer + b, outer + c, outer + a, outer + c, outer + d])
                idx.extend([inner + a, inner + c, inner + b, inner + a, inner + d, inner + c])
        for iu in irange(segsU):
            t0 = iu
            t1 = iu + 1
            b0 = segsV * cols + iu
            b1 = b0 + 1
            idx.extend([outer + t0, outer + t1, inner + t1, outer + t0, inner + t1, inner + t0])
            idx.extend([outer + b0, inner + b1, outer + b1, outer + b0, inner + b0, inner + b1])
        for iv in irange(segsV):
            l0 = iv * cols
            l1 = (iv + 1) * cols
            r0 = l0 + segsU
            r1 = l1 + segsU
            idx.extend([outer + l0, inner + l1, outer + l1, outer + l0, inner + l0, inner + l1])
            idx.extend([outer + r0, outer + r1, inner + r1, outer + r0, inner + r1, inner + r0])

        geo = T.BufferGeometry()
        posAttr = T.Float32BufferAttribute(positions, 3)
        geo.setAttribute("position", posAttr)
        geo.setAttribute("uv", T.Float32BufferAttribute(uvs, 2))
        geo.setIndex(idx)

        meshObj = K.solid(K.mesh(panel, geo, material))
        meshObj.name = f"{text(name)}.{text(key)}Mesh"
        meshObj.userData.nxDynamicGeometry = True
        meshObj.userData.nxDynamicVertices = True
        meshObj.userData.nxNoBake = True
        meshObj.frustumCulled = False

        panels[key] = panel
        garmentRigs.append(Obj(key=key, panel=panel, mesh=meshObj, geo=geo, posAttr=posAttr, rxTop=rxTop, rzTop=rzTop,
            rxBot=rxBot, rzBot=rzBot, yTop=yTop, yBot=yBot, thetaStart=thetaStart, thetaEnd=thetaEnd,
            thickness=thickness, segsU=segsU, segsV=segsV, cols=cols, rows=rows, gridCount=gridCount, yAttach=yAttach,
            zAttach=zAttach, kind=kind, side=side, layerOffset=spec.layerOffset or 0, initialized=False,
            nextPos=Float32Array(vertCount * 3), midPos=Float64Array(gridCount * 3),
            midNrm=Float64Array(gridCount * 3)))
        return panel

    hasCoat = coat == "overcoat" or coat == "jacket" or coat == "frockCoat"
    showShirtCuff = not onePiece or coat == "jacket" or coat == "overcoat" or coat == "frockCoat" or coat == "cardigan"
    isShirtSleeve = onePiece and not showShirtCuff
    if hasCoat and not onePiece:
        isOver = coat == "overcoat"
        tailDrop = -0.40 if isOver else -0.19
        frontDrop = -0.23 if isOver else -0.17
        rxTop = 0.194 * build
        rzTop = 0.136
        rxBot = (0.214 if isOver else 0.204) * build
        rzBot = 0.152 if isOver else 0.144
        for key, a0, a1, side in [["tailL", 1.44, 2.98, 1], ["tailR", -2.98, -1.44, -1]]:
            buildSweptGarmentPanel(key, coatMat, Obj(rxTop=rxTop, rzTop=rzTop, rxBot=rxBot, rzBot=rzBot, yTop=0,
                yBot=tailDrop, thetaStart=a0, thetaEnd=a1, thickness=0.007, segsU=10, segsV=6, yAttach=0.03, zAttach=0,
                kind="tail", side=side))
        for key, a0, a1, side in [["coatFrontL", 0.12, 1.40, 1], ["coatFrontR", -1.40, -0.12, -1]]:
            buildSweptGarmentPanel(key, coatMat, Obj(rxTop=rxTop + 0.002, rzTop=rzTop + 0.002, rxBot=rxBot - 0.002,
                rzBot=rzBot - 0.002, yTop=0, yBot=frontDrop, thetaStart=a0, thetaEnd=a1, thickness=0.007, segsU=10,
                segsV=6, yAttach=0.03, zAttach=0, kind="coatFront", side=side))
    if apron and not onePiece:
        # Separate apron cleanly outside coatFrontL/R (>= 0.008 * s clear air gap between walls
        # plus combined half-thicknesses = 0.018 * s mid-surface layer separation when coat is worn).
        apronLayer = 0.018 if hasCoat else 0
        apronRadial = 0.020 if hasCoat else 0
        band = K.ring(hips, apronMat, 0, 0.064, 0.004, (0.184 + apronRadial * 0.5) * build, 0.014, 24)
        band.scale.set(1, 0.76, 1)
        band.name = f"{text(name)}.apronBand"
        def addApronPanel(key, a0, a1, drop, segs, kind, side):
            buildSweptGarmentPanel(key, apronMat, Obj(rxTop=(0.198 + apronRadial) * build, rzTop=0.142 + apronRadial,
                rxBot=(0.214 + apronRadial) * build, rzBot=0.154 + apronRadial, yTop=0, yBot=drop, thetaStart=a0,
                thetaEnd=a1, thickness=0.006, segsU=segs, segsV=6, yAttach=0.06, zAttach=0.008 + apronLayer * 0.35,
                kind=kind, side=side, layerOffset=apronLayer))
        addApronPanel("apronFront", -0.66, 0.66, -0.36, 10, "apronFront", 0)
        addApronPanel("apronLeft", 0.7, 1.42 if hasCoat else 1.48, -0.345, 7, "apronSide", 1)
        addApronPanel("apronRight", -1.42 if hasCoat else -1.48, -0.7, -0.345, 7, "apronSide", -1)

    # ── Tailored Sculptural Limbs + Tolani Soft-Reach 2-Bone IK ────────────────
    limbs = []
    hands = []
    legFill = 0.94 + 0.06 * build

    def armLink(material, r, a, b):
        return K.lathe(body, material, [[0, -0.5], [r * a * 0.9, -0.494], [r * 1.02, -0.32], [r * 0.98, -0.10], [r * b,
            0.458], [r * b * 0.9, 0.496], [0, 0.5]], 0, 0, 0, 14)

    # Fuller tailored trouser thigh & sculpted calf/cuff profiles (zero spindly stick legs).
    def thighLink(material, r):
        return K.lathe(body, material, [[0, -0.5], [r * 0.84, -0.492], [r * 0.98, -0.36], [r * 1.04, -0.14], [r * 0.96,
            0.14], [r * 0.86, 0.44], [r * 0.78, 0.494], [0, 0.5]], 0, 0, 0, 16)

    def shinLink(material, r):
        return K.lathe(body, material, [[0, -0.5], [r * 0.86, -0.494], [r * 1.02, -0.28], [r * 1.05, -0.06], [r * 0.94,
            0.22], [r * 0.82, 0.44], [r * 0.85, 0.468], [r * 0.82, 0.494], [0, 0.5]], 0, 0, 0, 16)

    UP = V(0, 1, 0)
    FWD = V(0, 0, 1)

    def chain(side, arm, *_):
        start = K.anchor(thoracic if arm else hips,
            f"{text(name)}{".shoulder" if arm else ".hip"}{"L" if side > 0 else "R"}",
            side * (RIG.shoulderX * build if arm else RIG.hipX), RIG.shoulderY - RIG.lumbarY if arm else 0, 0)
        sleeve = shirtMat if coat == "waistcoat" or coat == "shirt" else coatMat
        upperMat = sleeve if arm else trouserMat
        lowerMat = sleeve if arm else trouserMat

        a = armLink(upperMat, (0.068 if coat == "overcoat" else 0.062) * legFill, 0.96,
            0.86) if arm else thighLink(upperMat, 0.088 * legFill)
        b = armLink(lowerMat, (0.056 if coat == "overcoat" else 0.050) * legFill, 0.96,
            0.72) if arm else shinLink(lowerMat, 0.074 * legFill)
        shoulder = K.egg(body, upperMat, 0, 0, 0, (0.062 if arm else 0.080) * legFill,
            (0.060 if arm else 0.076) * legFill, (0.060 if arm else 0.078) * legFill, 14)
        joint = K.egg(body, upperMat, 0, 0, 0, (0.051 if arm else 0.068) * legFill, undefined, undefined, 14)
        end = K.anchor(body, f"{text(name)}{".wrist" if arm else ".ankle"}{"L" if side > 0 else "R"}")

        for o in [a, b, shoulder, joint]:
            o.name = f"{text(name)}{".arm" if arm else ".leg"}"
            o.userData.nxNoBake = True
        end.userData.nxDynamic = True

        rig = None
        toePivot = None
        if arm:
            if showShirtCuff:
                if onePiece:
                    # Continuous coat cuff: seated snugly inside the tapered 0.0345 coat sleeve with 11 mm exposed shirt cuff, zero air gap.
                    K.lathe(end, shirtMat, [[0, -0.024], [0.0318, -0.024], [0.0332, -0.018], [0.0332, 0.003], [0.0305,
                        0.007], [0, 0.007]], 0, 0, -0.003, 16).rotation.x = pi / 2
                else:
                    K.lathe(end, m.coal if coat == "overcoat" else shirtMat, [[0, -0.014], [0.034, -0.014], [0.037,
                        -0.011], [0.037, 0.006], [0.034, 0.009], [0, 0.009]], 0, 0, -0.004, 14).rotation.x = pi / 2
            rig = buildArticulatedHand(K, end, skin, side, f"{text(name)}{".L" if side > 0 else ".R"}",
                resolveHandShape, fingers) if fingers else buildHand(K, end, skin, side,
                f"{text(name)}{".L" if side > 0 else ".R"}")
            if handScale != 1:
                rig.root.scale.setScalar(handScale)
        else:
            end.rotation.order = "YXZ"
            toePivot = buildShoe(K, end, Obj(shoeMat=shoeMat, soleMat=soleMat, trouserMat=trouserMat,
                footwear="formal" if modelledShoes else footwear, name=f"{text(name)}{".L" if side > 0 else ".R"}"))

        # Natural proportions use anatomical ANSUR II arm lengths (0.325 / 0.280); classic redistributes for articulated.
        elbowDrop = 0.035 if articulated else 0
        l1 = (NATURAL_ARM.upperArm if natural else RIG.upperArm + elbowDrop) if arm else RIG.thigh
        l2 = (NATURAL_ARM.forearm if natural else RIG.forearm - elbowDrop) if arm else RIG.shin

        # Pre-allocated zero-GC scratch buffers for Tolani 2-bone soft-reach IK.
        torsoQ = T.Quaternion()
        relaxed = arm and armPosture == "relaxed"
        restDirection = V(0, -0.6, 0.8)
        restPole = V(side * 0.28, -0.8, -0.6).normalize()
        transport = T.Quaternion()
        localDir = V()
        origin = V()
        dir = V()
        pole = V()
        mid = V()
        eff = V()
        low = V()
        across = V()
        _originArr = [0, 0, 0]
        _targetArr = [0, 0, 0]
        _refArr = [0, 0, 0]
        _ikOut = Obj(mid=[0, 0, 0], end=[0, 0, 0], upperDir=[0, 0, 0], lowerDir=[0, 0, 0], bendDir=[0, 0, 0], rawDist=0,
            effDist=0, upperAngle=0, hingeAngle=0, softClamped=False)

        part = Obj(a=a, b=b, shoulder=shoulder, joint=joint, end=end, start=start, side=side, arm=arm, l1=l1, l2=l2,
            rig=rig, toePivot=toePivot, mid=mid, residual=0, elbowFloor=None, softClamped=False)

        # Use the same bend plane and floor clearance for prediction and rendering.
        if arm:
            def resolveElbow(origin, eff, torsoQ, bendDir, swivel, floor, mid, carry=undefined, spread=undefined, *_):
                if carry is undefined:
                    carry = 0
                if spread is undefined:
                    spread = 0
                # For relaxed arms, carry the neutral bend plane through the shortest
                # torso-local rotation to the wrist. This stays stable near a hanging arm.
                if relaxed or not nil(floor) or carry > 0:
                    dir.subVectors(eff, origin)
                    length = max(1e-5, dir.length())
                    dir.divideScalar(length)
                    along = (l1 * l1 - l2 * l2 + length * length) / (2 * length)
                    radius = math.sqrt(max(0, l1 * l1 - along * along))
                    if relaxed or carry > 0:
                        transport.copy(torsoQ).invert()
                        localDir.copy(dir).applyQuaternion(transport)
                        transport.setFromUnitVectors(restDirection, localDir)
                        pole.copy(restPole).applyQuaternion(transport)
                        # The standard rig already swivels its IK plane. Only turn the
                        # carried plane too when the arm must clear a moving obstacle.
                        turn = swivel if relaxed else spread
                        if turn:
                            pole.applyAxisAngle(localDir, side * turn)
                        pole.applyQuaternion(torsoQ).normalize()
                        if not relaxed:
                            # `elbowCarry` turns the standard bend toward the carried one about the arm axis.
                            low.fromArray(bendDir)
                            turn_2 = math.atan2(across.crossVectors(low, pole).dot(dir), low.dot(pole))
                            pole.copy(low).applyAxisAngle(dir, min(1, carry) * turn_2)
                        mid.copy(origin).addScaledVector(dir, along).addScaledVector(pole, radius)
                    else:
                        pole.fromArray(bendDir).normalize()
                    if not nil(floor) and radius > 1e-4:
                        low.set(0, 1, 0).addScaledVector(dir, -dir.y)
                        spanU = low.length()
                        if spanU > 0.05:
                            low.divideScalar(spanU)
                            floorY = min(floor, origin.y - 0.03)
                            across.crossVectors(dir, low)
                            c = pole.dot(low)
                            lim = min(0.94, (floorY - origin.y - along * dir.y) / (radius * spanU))
                            lifted = min(0.94, 0.5 * (c + lim + math.hypot(c - lim, 0.14)))
                            if lifted > c:
                                turn = got if truthy(got := sign(across.x * side)) else 1
                                pole.copy(low).multiplyScalar(lifted).addScaledVector(across, turn * math.sqrt(max(0,
                                    1 - lifted * lifted)))
                                mid.copy(origin).addScaledVector(dir, along).addScaledVector(pole, radius)
                            return floorY
                return None
            part.resolveElbow = resolveElbow

        def solve(target, bend=undefined, *_):
            origin.copy(start.getWorldPosition(origin))
            body.worldToLocal(origin)

            put(_originArr, 0, origin.x)
            put(_originArr, 1, origin.y)
            put(_originArr, 2, origin.z)
            put(_targetArr, 0, target.x)
            put(_targetArr, 1, target.y)
            put(_targetArr, 2, target.z)

            # Body-local orientation of thoracic (arm) or hips (leg).
            torsoQ.copy(hips.quaternion)
            if arm:
                torsoQ.multiply(lumbar.quaternion).multiply(thoracic.quaternion)

            softZone = bend.softZone if bend and not nil(bend.softZone) else 0.004 * (l1 + l2)

            if arm:
                # Side-aware Tolani swivel: biases elbow slightly outward while following torso-local plane.
                swivel = -side * (0.28 + (get(bend, "swivel") or 0))
                solve2BoneSoftIK(_originArr, _targetArr, l1, l2, swivel, Obj(limbType="arm", torsoQuat=torsoQ,
                    softZone=softZone), _ikOut)
                eff.set(_ikOut.end[0], _ikOut.end[1], _ikOut.end[2])
                mid.set(_ikOut.mid[0], _ikOut.mid[1], _ikOut.mid[2])
                part.residual = abs(_ikOut.rawDist - _ikOut.effDist)
                part.softClamped = _ikOut.softClamped
                part.elbowFloor = part.resolveElbow(origin, eff, torsoQ, _ikOut.bendDir, get(bend, "swivel"), get(bend,
                    "floor"), mid, get(bend, "carry"), get(bend, "spread"))
            else:
                put(_refArr, 0, bend.x)
                put(_refArr, 1, bend.y)
                put(_refArr, 2, bend.z)
                solve2BoneSoftIK(_originArr, _targetArr, l1, l2, 0, Obj(limbType="leg", refVector=_refArr,
                    softZone=softZone), _ikOut)
                eff.set(_ikOut.end[0], _ikOut.end[1], _ikOut.end[2])
                mid.set(_ikOut.mid[0], _ikOut.mid[1], _ikOut.mid[2])
                part.residual = abs(_ikOut.rawDist - _ikOut.effDist)
                part.softClamped = _ikOut.softClamped

            K.span(a, origin, mid)
            K.span(b, mid, eff)
            shoulder.position.copy(origin)
            joint.position.copy(mid)
            end.position.copy(eff)
            return part
        part.solve = solve

        limbs.append(part)
        if arm:
            put(hands, 1 if side > 0 else 0, rig)
        return part

    arms = [chain(-1, True), chain(1, True)]
    legs = [chain(-1, False), chain(1, False)]

    # ── Pose application (zero per-frame heap allocations) ─────────────────────
    dims = freeze_data(Obj(articulated=articulated, proportions=proportions, trunkShape=trunkShape, handScale=handScale,
        scale=scale, height=height, hipStand=RIG.hipY * scale, 
# Hip height of the standing rest pose, with a relaxed knee of about 10 deg, and the hip-to-ankle
# length it stands on: no controller needs a planted leg straighter than that.
hipRest=(RIG.hipY + REST_RISE) * scale, legStand=(math.hypot(RIG.hipY + REST_RISE - RIG.ankleY,
    RIG.stance - RIG.hipX)
    + 1e-4) * scale, ankle=RIG.ankleY * scale, stance=RIG.stance * scale, seatDrop=RIG.seatDrop * scale, legReach=(RIG.thigh
    + RIG.shin) * 0.996 * scale, armReach=(NATURAL_ARM.upperArm + NATURAL_ARM.forearm if natural else RIG.upperArm
    + RIG.forearm) * 0.996 * scale, shoulderHeight=(RIG.hipY
    + RIG.shoulderY) * scale, shoulderX=RIG.shoulderX * build * scale, headHeight=(RIG.hipY + RIG.headY) * scale))

    state = Obj(feet=[Obj(contact=V(), soleY=0, soleWorldY=0, planted=False, residual=0, pitch=0, toeBend=0,
        rocker=2) for _ in [0, 1]], hands=[Obj(grasp=V(), elbow=V(), wrist=V(), shoulder=V(), residual=0,
        elbowFloor=None, target=V()) for _ in [0, 1]])

    # Pre-allocated scratch variables for `applyPose` & swept garments (zero GC).
    stageToChest = T.Matrix4()
    tmpA = V()
    tmpB = V()
    tmpC = V()
    goalV = V()
    wristV = V()
    _decompPos = V()
    _decompScale = V()
    _solePt = V()
    qA = T.Quaternion()
    qB = T.Quaternion()
    qLock = T.Quaternion()
    _footYaw = T.Quaternion()
    _hipsQInv = T.Quaternion()
    _panelQInv = T.Quaternion()
    mInv = T.Matrix4()
    mLocal = T.Matrix4()
    _mEndStage = T.Matrix4()
    _mEndWorld = T.Matrix4()
    _mToeStage = T.Matrix4()
    _mToeWorld = T.Matrix4()
    _hipLoc = [V(), V()]
    _kneeLoc = [V(), V()]
    _shinEndLoc = [V(), V()]
    _swings = [0, 0]
    _spreads = [0, 0]
    _bendObj = Obj(swivel=0, floor=None, softZone=None, carry=0, spread=0)
    _spineOut = Obj(lumbar=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), thoracic=Obj(pitch=0, yaw=0, roll=0,
        phaseOffset=0), cervical=Obj(pitch=0, yaw=0, roll=0, phaseOffset=0), lumbarYawClamped=False)
    _spineOptsLegacy = Obj(gazeStabilize=0, pitchWeights=[0.42, 0.58, 0.0], yawWeights=[0.14, 0.86, 0.0],
        rollWeights=[0.35, 0.65, 0.0], cervicalCoupling=0)

    def toBody(p, out):
        return out.set(p[0], p[1], p[2]).applyMatrix4(mInv)
    def softplus(x, k):
        z = div(x, k)
        if z > 30:
            return x
        if z < -30:
            return 0
        return k * math.log1p(math.exp(z))
    def softOver(x, free, k=0.05):
        return softplus(x - free, k)
    def smoothstep(e0, e1=undefined, x=undefined):
        u = clamp(div(x - e0, e1 - e0), 0, 1)
        return u * u * (3 - 2 * u)
    def smoothFloor(v, floor, k=0.014):
        return floor + softplus(v - floor, k)
    def smoothCeil(v, ceil, k=0.014):
        return ceil - softplus(ceil - v, k)
    def smoothMax(a, b, k=0.06):
        return 0.5 * (a + b + math.hypot(a - b, k))

    _thighMaxR = 0.088 * legFill * 1.05
    _shinMaxR = 0.074 * legFill * 1.05
    # >= 11 mm * scale in hips-local space -> guarantees >= 6 mm * scale even over facet sagitta
    _garmentClearance = 0.011

    def pushOutCapsule(px, py, pz, ax, ay, az, bx, by, bz, rClear, legSide, kind, th, swing, out3):
        abx = bx - ax
        aby = by - ay
        abz = bz - az
        abLenSq = abx * abx + aby * aby + abz * abz
        u = ((px - ax) * abx + (py - ay) * aby + (pz - az) * abz) / abLenSq if abLenSq > 1e-9 else 0
        if u < 0:
            u = 0
        elif u > 1:
            u = 1
        cx = ax + abx * u
        cy = ay + aby * u
        cz = az + abz * u

        dx = px - cx
        dy = py - cy
        dz = pz - cz
        distSq = dx * dx + dy * dy + dz * dz
        if distSq >= rClear * rClear:
            out3[0] = px
            out3[1] = py
            out3[2] = pz
            return

        dist = math.sqrt(distSq)
        isBack = kind == "tail"
        sTh = math.sin(th)
        cTh = math.cos(th)

        # C1 smooth ramps eliminate ALL hard threshold pops across capsule entry/exit,
        # medial/lateral transitions (dx * legSide = 0), and standing-to-seated swing transitions.
        penW = smoothstep(0, 0.025, rClear - dist)
        sitW = smoothstep(0.30, 0.60, swing)
        latW = smoothstep(0, 0.030, dx * legSide)

        bxTarget = dx
        byTarget = dy
        bzTarget = dz
        if isBack:
            bzTarget = smoothCeil(dz, -0.035, 0.014)
            latBack = 0.025 * smoothstep(0.0, 0.45, abs(sTh))
            bxTarget = legSide * smoothFloor(dx * legSide, latBack, 0.012)
        else:
            byStand = dy
            bzStand = smoothFloor(dz, 0.035, 0.014)
            latStand = 0.025 * smoothstep(0.25, 0.65, abs(sTh))

            topW = smoothstep(1.30, 0.90, abs(th))
            bySeat = smoothFloor(dy, 0.015 + 0.045 * topW, 0.014)
            bzSeat = smoothFloor(dz, 0.008, 0.014)
            latSeat = 0.035 * smoothstep(0.85, 1.15, abs(th))

            byTarget = lerp(byStand, bySeat, sitW)
            bzTarget = lerp(bzStand, bzSeat, sitW)
            latMin = lerp(latStand, latSeat, sitW)
            bxTarget = legSide * smoothFloor(dx * legSide, latMin, 0.012)

        bxOut = lerp(dx, bxTarget, penW * latW)
        byOut = lerp(dy, byTarget, penW)
        bzOut = lerp(dz, bzTarget, penW)

        # Medial vertices (between the two thighs) project strictly in the (Y, Z) plane so clearing
        # one thigh NEVER pushes fabric into the opposite thigh; matches 3D radial projection at dx = 0.
        if dx * legSide <= 0 and abs(dx) < rClear - 1e-4:
            rYZ = math.sqrt(max(1e-8, rClear * rClear - dx * dx))
            ny = byOut
            nz = bzOut
            lenYZ = math.hypot(ny, nz)
            if lenYZ > 1e-6:
                ny /= lenYZ
                nz /= lenYZ
            elif isBack:
                ny = 0
                nz = -1
            else:
                fbLen = got if truthy(got := math.hypot(sitW, 1 - sitW)) else 1
                ny = sitW / fbLen
                nz = (1 - sitW) / fbLen
            out3[0] = px
            out3[1] = cy + ny * rYZ
            out3[2] = cz + nz * rYZ
            return

        rx = bxOut
        ry = byOut
        rz = bzOut
        len_ = math.hypot(rx, ry, rz)
        if len_ < 1e-6:
            rx = sTh
            ry = 0 if isBack else 0.35
            rz = cTh
            len_ = got_2 if truthy(got_2 := math.hypot(rx, ry, rz)) else 1
        inv = div(rClear, len_)
        out3[0] = cx + rx * inv
        out3[1] = cy + ry * inv
        out3[2] = cz + rz * inv

    _pTmp = [0, 0, 0]

    def updateGarments(pose):
        if len(garmentRigs) == 0:
            return

        # Express both thigh & upper-shin segments natively in `hips`-local space (1 unit = 1 * scale m).
        _hipsQInv.copy(hips.quaternion).invert()
        for li in range(2):
            leg = legs[li]
            _hipLoc[li].set(leg.side * RIG.hipX, 0, 0)
            _kneeLoc[li].copy(leg.joint.position).sub(hips.position).applyQuaternion(_hipsQInv)
            tmpA.copy(leg.end.position).sub(hips.position).applyQuaternion(_hipsQInv)
            _shinEndLoc[li].lerpVectors(_kneeLoc[li], tmpA, 0.42)

            dx = _kneeLoc[li].x - _hipLoc[li].x
            dy = _hipLoc[li].y - _kneeLoc[li].y
            dz = _kneeLoc[li].z - _hipLoc[li].z
            put(_swings, li, math.atan2(dz, max(0.02, dy)))
            put(_spreads, li, math.atan2(leg.side * dx, max(0.08, math.hypot(dy, dz))))

        swingR = _swings[0]
        spreadR = _spreads[0]
        swingL = _swings[1]
        spreadL = _spreads[1]

        lag = pose.garmentLag
        trailPitch = clamp(lag.trailPitch or 0, -0.25, 0.55) if lag else 0
        lateralWhip = clamp(lag.lateralWhip or 0, -0.35, 0.35) if lag else 0

        # Keep macro panel hinge rotations synchronized (also inspected by locomotion/apron integrity checks).
        if panels.apronFront:
            pl = softOver(swingL, 0.18)
            pr = softOver(swingR, 0.18)
            panels.apronFront.rotation.set(-clamp(0.02 + max(pl, pr) * 0.96, 0.02, 1.32), 0, lateralWhip * 0.25)
            panels.apronLeft.rotation.set(-clamp(0.015 + pl * 0.92, 0.015, 1.26), 0,
                0.015 + pl * 0.24 + softOver(spreadL, 0.02, 0.03) * 0.9 + max(0, lateralWhip) * 0.35)
            panels.apronRight.rotation.set(-clamp(0.015 + pr * 0.92, 0.015, 1.26), 0,
                -(0.015 + pr * 0.24 + softOver(spreadR, 0.02, 0.03) * 0.9) + min(0, lateralWhip) * 0.35)
        if panels.tailL:
            baseL = 0.02 + softOver(-swingL, 0.1) * 0.8 + softOver(swingL, 0.5) * 0.9 + max(0, trailPitch) * 0.65
            baseR = 0.02 + softOver(-swingR, 0.1) * 0.8 + softOver(swingR, 0.5) * 0.9 + max(0, trailPitch) * 0.65
            panels.tailL.rotation.set(clamp(baseL, 0.02, 1.25), 0, clamp(lateralWhip * 0.45, -0.32, 0.32))
            panels.tailR.rotation.set(clamp(baseR, 0.02, 1.25), 0, clamp(lateralWhip * 0.45, -0.32, 0.32))
        if panels.coatFrontL:
            fl = softOver(swingL, 0.18)
            fr = softOver(swingR, 0.18)
            panels.coatFrontL.rotation.set(-clamp(0.015 + fl * 0.92, 0.015, 1.32), 0, 0.01 + fl * 0.18)
            panels.coatFrontR.rotation.set(-clamp(0.015 + fr * 0.92, 0.015, 1.32), 0, -(0.01 + fr * 0.18))

        # Swept thigh-envelope vertex deformation: computes each closed double-walled garment panel
        # in `hips`-local space with >= 0.011 * scale clearance (> 6 mm * scale) outside both thighs & shins,
        # then inverse-rotates into the panel's local frame so rendered world geometry matches identically.
        for gIdx in range(len(garmentRigs)):
            rig = garmentRigs[gIdx]
            panel, geo, posAttr, rxTop, rzTop, rxBot, rzBot, yTop, yBot, thetaStart, thetaEnd, thickness, segsU, segsV, cols, rows, gridCount, yAttach, zAttach, kind, side, layerOffset, nextPos, midPos, midNrm = rig.panel, rig.geo, rig.posAttr, rig.rxTop, rig.rzTop, rig.rxBot, rig.rzBot, rig.yTop, rig.yBot, rig.thetaStart, rig.thetaEnd, rig.thickness, rig.segsU, rig.segsV, rig.cols, rig.rows, rig.gridCount, rig.yAttach, rig.zAttach, rig.kind, rig.side, rig.layerOffset, rig.nextPos, rig.midPos, rig.midNrm

            halfT = thickness * 0.5
            rThighClear = _thighMaxR + _garmentClearance + halfT + layerOffset
            rShinClear = _shinMaxR + _garmentClearance + halfT + layerOffset
            isTail = kind == "tail"
            leadSwing = smoothMax(swingL, swingR, 0.06)

            # 1. Progressive contoured macro drape + 2-pass exact thigh/shin capsule clearance in `hips` space.
            for iv in irange(0, segsV, last=True):
                v = div(iv, segsV)
                drop = -(yTop + (yBot - yTop) * v)  # >= 0
                rx = lerp(rxTop, rxBot, v)
                rz = lerp(rzTop, rzBot, v)

                for iu in irange(0, segsU, last=True):
                    u = div(iu, segsU)
                    th = lerp(thetaStart, thetaEnd, u)
                    sTh = math.sin(th)
                    cTh = math.cos(th)

                    sw = swingL if side > 0 else swingR if side < 0 else leadSwing
                    sp = spreadL if side > 0 else spreadR if side < 0 else max(spreadR, spreadL)

                    px = undefined
                    py = undefined
                    pz = undefined
                    if isTail:
                        # Gravity drapes rear coat tails naturally down behind the hamstrings even during
                        # high forward knee flexion (e.g. stair ascent); only backward leg extension (`-sw > 0.08`)
                        # or forward run momentum (`trailPitch`) sweeps the tail rearward.
                        phiBack = clamp(0.02 + softOver(-sw, 0.08, 0.05) * 0.72 + max(0, trailPitch) * 0.48, 0.02, 0.85)
                        sPhi = math.sin(phiBack)
                        cPhi = math.cos(phiBack)
                        flare = 0.08 * sPhi + max(0, sp) * 0.35
                        px = sTh * (rx + flare * drop) + lateralWhip * 0.11 * v
                        py = yAttach - drop * cPhi
                        pz = zAttach + cTh * rz - drop * sPhi
                    else:
                        phi = clamp(softOver(sw, 0.12, 0.06) * 1.02, 0, 1.44)
                        sPhi = math.sin(phi)
                        cPhi = math.cos(phi)
                        flare = 0.10 * sPhi + max(0, sp) * 0.45
                        lapLift = (0.068 + layerOffset * 1.15) * sPhi * sPhi * math.sin(min(1,
                            drop / 0.18) * (pi * 0.5))
                        px = sTh * (rx + flare * drop) + lateralWhip * 0.08 * v
                        py = yAttach - drop * cPhi + lapLift
                        pz = zAttach + cTh * rz + drop * sPhi

                    # Two exact projection passes against both thighs and upper shins.
                    for pass_ in range(2):
                        for li in range(2):
                            legSide = -1 if li == 0 else 1
                            hA = _hipLoc[li]
                            kB = _kneeLoc[li]
                            sC = _shinEndLoc[li]
                            pushOutCapsule(px, py, pz, hA.x, hA.y, hA.z, kB.x, kB.y, kB.z, rThighClear, legSide, kind,
                                th, _swings[li], _pTmp)
                            px = _pTmp[0]
                            py = _pTmp[1]
                            pz = _pTmp[2]
                            pushOutCapsule(px, py, pz, kB.x, kB.y, kB.z, sC.x, sC.y, sC.z, rShinClear, legSide, kind,
                                th, _swings[li], _pTmp)
                            px = _pTmp[0]
                            py = _pTmp[1]
                            pz = _pTmp[2]

                    k3 = (iv * cols + iu) * 3
                    midPos[k3] = px
                    midPos[k3 + 1] = py
                    midPos[k3 + 2] = pz

            # 2. Compute smooth outward normals over the deformed mid-surface grid.
            for iv in irange(0, segsV, last=True):
                iv0 = max(0, iv - 1)
                iv1 = min(segsV, iv + 1)
                for iu in irange(0, segsU, last=True):
                    iu0 = max(0, iu - 1)
                    iu1 = min(segsU, iu + 1)
                    duA = (iv * cols + iu0) * 3
                    duB = (iv * cols + iu1) * 3
                    dvA = (iv0 * cols + iu) * 3
                    dvB = (iv1 * cols + iu) * 3

                    ux = midPos[duB] - midPos[duA]
                    uy = midPos[duB + 1] - midPos[duA + 1]
                    uz = midPos[duB + 2] - midPos[duA + 2]
                    vx = midPos[dvB] - midPos[dvA]
                    vy = midPos[dvB + 1] - midPos[dvA + 1]
                    vz = midPos[dvB + 2] - midPos[dvA + 2]

                    # (dP/dv) x (dP/du) points outward when thetaStart < thetaEnd and yTop > yBot.
                    nx = vy * uz - vz * uy
                    ny = vz * ux - vx * uz
                    nz = vx * uy - vy * ux
                    nLen = math.hypot(nx, ny, nz)
                    if nLen < 1e-8:
                        th = lerp(thetaStart, thetaEnd, div(iu, segsU))
                        nx = math.sin(th)
                        ny = 0 if isTail else 0.25
                        nz = math.cos(th)
                        nLen = got if truthy(got := math.hypot(nx, ny, nz)) else 1
                    invN = div(1, nLen)
                    k3 = (iv * cols + iu) * 3
                    midNrm[k3] = nx * invN
                    midNrm[k3 + 1] = ny * invN
                    midNrm[k3 + 2] = nz * invN

            # 3. Emit closed double-walled outer & inner vertices transformed into `panel`-local space.
            # Compare exact quantized Float32 values before copying or dirtying GPU buffers so:
            # - exact unchanged poses freeze `posAttr.version` for shadow dirty-hash caching
            # - even tiny cumulative sub-millimetre steps NEVER drift without dirtying GPU buffers & normals
            panel.updateMatrix()
            _panelQInv.copy(panel.quaternion).invert()
            arr = posAttr.array
            changed = not rig.initialized
            for i in irange(gridCount):
                k3 = i * 3
                mx = midPos[k3]
                my = midPos[k3 + 1]
                mz = midPos[k3 + 2]
                nx = midNrm[k3]
                ny = midNrm[k3 + 1]
                nz = midNrm[k3 + 2]

                tmpA.set(mx + nx * halfT, my + ny * halfT - yAttach, mz + nz * halfT
                    - zAttach).applyQuaternion(_panelQInv)
                nextPos[k3] = tmpA.x
                nextPos[k3 + 1] = tmpA.y
                nextPos[k3 + 2] = tmpA.z
                if not changed and (js_at(nextPos, k3) != js_at(arr, k3) or js_at(nextPos, k3 + 1) != js_at(arr,
                        k3 + 1) or js_at(nextPos, k3 + 2) != js_at(arr, k3 + 2)):
                    changed = True

                ki3 = (gridCount + i) * 3
                tmpB.set(mx - nx * halfT, my - ny * halfT - yAttach, mz - nz * halfT
                    - zAttach).applyQuaternion(_panelQInv)
                nextPos[ki3] = tmpB.x
                nextPos[ki3 + 1] = tmpB.y
                nextPos[ki3 + 2] = tmpB.z
                if not changed and (js_at(nextPos, ki3) != js_at(arr, ki3) or js_at(nextPos, ki3 + 1) != js_at(arr,
                        ki3 + 1) or js_at(nextPos, ki3 + 2) != js_at(arr, ki3 + 2)):
                    changed = True

            if changed:
                arr.set(nextPos)
                rig.initialized = True
                posAttr.needsUpdate = True
                geo.computeVertexNormals()
                geo.computeBoundingSphere()

    lastPose = None

    def applyPose(pose, *_):
        nonlocal lastPose
        r = pose.root
        h = pose.hips
        sp = pose.spine
        hd = pose.head

        rYaw = r.yaw or 0
        only = default(get(figure, "onlyArm"), None)
        if only is None:
            root.position.set(r.x, r.y if truthy(r.y) else 0, r.z)
            root.rotation.set(0, rYaw, 0)
            hips.position.set(div(h.dx or 0, scale), div(h.dy or 0, scale), div(h.dz or 0, scale))
            hips.rotation.set(h.pitch or 0, h.yaw or 0, h.roll or 0)

            # White & Panjabi 3-bone spine distribution (lumbar -> thoracic -> cervical -> head).
            if pose.spineDistribution:
                d = pose.spineDistribution
                lumbar.rotation.set(d.lumbar.pitch or 0, d.lumbar.yaw or 0, d.lumbar.roll or 0)
                thoracic.rotation.set(d.thoracic.pitch or 0, d.thoracic.yaw or 0, d.thoracic.roll or 0)
                cervical.rotation.set((d.cervical.pitch or 0) + (hd.pitch or 0) * 0.35,
                    (d.cervical.yaw or 0) + (hd.yaw or 0) * 0.35, (d.cervical.roll or 0) + (hd.roll or 0) * 0.35)
                head.rotation.set((hd.pitch or 0) * 0.65, (hd.yaw or 0) * 0.65, (hd.roll or 0) * 0.65)
            else:
                distributeSpine(sp.pitch or 0, sp.yaw or 0, sp.roll or 0, _spineOptsLegacy, _spineOut)
                lumbar.rotation.set(_spineOut.lumbar.pitch, _spineOut.lumbar.yaw, _spineOut.lumbar.roll)
                thoracic.rotation.set(_spineOut.thoracic.pitch, _spineOut.thoracic.yaw, _spineOut.thoracic.roll)
                cervical.rotation.set(_spineOut.cervical.pitch + (hd.pitch or 0) * 0.35,
                    _spineOut.cervical.yaw + (hd.yaw or 0) * 0.35, _spineOut.cervical.roll + (hd.roll or 0) * 0.35)
                head.rotation.set((hd.pitch or 0) * 0.65, (hd.yaw or 0) * 0.65, (hd.roll or 0) * 0.65)

            # Thoracic respiratory chest lift rises only the ribcage/clavicles; wrists stay IK-locked!
            thoracic.position.set(0, RIG.lumbarY + div(pose.chestLift or 0, scale), 0)

            root.updateMatrix()
            body.updateMatrix()
            mLocal.multiplyMatrices(root.matrix, body.matrix)
            mInv.copy(mLocal).invert()
            if articulated:
                hips.updateMatrix()
                lumbar.updateMatrix()
                thoracic.updateMatrix()
                stageToChest.copy(mLocal).multiply(hips.matrix).multiply(lumbar.matrix).multiply(thoracic.matrix).invert()
                for i in range(2):
                    shoulderSocket(arms[i].start.position, dims, pose, i, stageToChest)
            root.updateWorldMatrix(True, True)

            # Legs & Perry 4-rocker reverse-foot articulation.
            for i in range(2):
                f = pose.feet[i]
                leg = legs[i]
                fYaw = f.yaw if is_finite(f.yaw) else rYaw
                yawLocal = fYaw - rYaw
                pitch = f.pitch or 0
                toeBend = f.toeBend or 0
                fx = math.sin(fYaw)
                fz = math.cos(fYaw)

                if truthy(f.anklePos):
                    ao = f._ankleOff
                    if truthy(ao) and len(ao) >= 6 and js_at(ao, 0) == js_at(f.anklePos, 0) and js_at(ao,
                            1) == js_at(f.anklePos, 1) and js_at(ao, 2) == js_at(f.anklePos, 2):
                        ds = scale - 1
                        tmpA.set(f.anklePos[0] + ds * ao[3], f.anklePos[1] + ds * ao[4], f.anklePos[2] + ds * ao[5])
                        tmpB.copy(tmpA).applyMatrix4(mInv)
                    else:
                        toBody(f.anklePos, tmpB)
                else:
                    pivot = RIG.ball * scale if pitch > 0 else -RIG.heel * scale if pitch < 0 else 0
                    forePitch = max(0, pitch - toeBend)
                    toeExtraLen = 0.073 * scale
                    along = pivot - pivot * math.cos(pitch) + dims.ankle * math.sin(pitch) + (toeExtraLen * (1
                        - math.cos(forePitch)) if forePitch > 1e-6 else 0)
                    up = dims.ankle * math.cos(pitch) + pivot * math.sin(pitch) + (toeExtraLen * math.sin(forePitch)
                        if forePitch > 1e-6 else 0)
                    tmpA.set(f.pos[0] + fx * along, f.pos[1] + up, f.pos[2] + fz * along)
                    tmpB.copy(tmpA).applyMatrix4(mInv)

                if isValidKnee(f.knee):
                    tmpC.set(f.knee[0], f.knee[1], f.knee[2])
                else:
                    tmpC.set(leg.side * 0.08, 0, 1).applyAxisAngle(UP, yawLocal)
                leg.solve(tmpB, tmpC)
                if truthy(f.anklePos) and isValidQuat(f.quat):
                    leg.end.quaternion.set(f.quat[0], f.quat[1], f.quat[2],
                        f.quat[3]).normalize().premultiply(_footYaw.setFromAxisAngle(UP, -rYaw)).normalize()
                else:
                    leg.end.rotation.set(pitch, yawLocal, 0)
                if leg.toePivot:
                    leg.toePivot.rotation.x = -toeBend

                # Measure ACTUAL solved sole-bottom stage & world Y directly from solved shoe transforms
                # (never report an idealized anchor that hides IK clamping or floating soles!).
                leg.end.updateMatrix()
                _mEndStage.multiplyMatrices(mLocal, leg.end.matrix)
                _mEndWorld.multiplyMatrices(body.matrixWorld, leg.end.matrix)

                minSoleStageY = math.inf
                minSoleWorldY = math.inf
                for lz in [-0.056, 0, RIG.ball]:
                    _solePt.set(0, -RIG.ankleY, lz).applyMatrix4(_mEndStage)
                    if _solePt.y < minSoleStageY:
                        minSoleStageY = _solePt.y
                    _solePt.set(0, -RIG.ankleY, lz).applyMatrix4(_mEndWorld)
                    if _solePt.y < minSoleWorldY:
                        minSoleWorldY = _solePt.y
                if leg.toePivot:
                    leg.toePivot.updateMatrix()
                    _mToeStage.multiplyMatrices(_mEndStage, leg.toePivot.matrix)
                    _mToeWorld.multiplyMatrices(_mEndWorld, leg.toePivot.matrix)
                    for tz in [-0.009, 0.073]:
                        _solePt.set(0, 0, tz).applyMatrix4(_mToeStage)
                        if _solePt.y < minSoleStageY:
                            minSoleStageY = _solePt.y
                        _solePt.set(0, 0, tz).applyMatrix4(_mToeWorld)
                        if _solePt.y < minSoleWorldY:
                            minSoleWorldY = _solePt.y

                st = state.feet[i]
                touchLocalZ = RIG.ball if pitch >= 0 else -RIG.heel
                _solePt.set(0, -RIG.ankleY, touchLocalZ).applyMatrix4(_mEndStage)
                st.contact.set(_solePt.x, minSoleStageY, _solePt.z)
                st.soleY = minSoleStageY
                st.soleWorldY = minSoleWorldY
                st.planted = bool(f.planted)
                st.residual = leg.residual * scale
                st.pitch = pitch
                st.toeBend = toeBend
                st.rocker = (2 if f.planted else 0) if nil(f.rocker) else f.rocker
        else:
            if articulated:
                shoulderSocket(arms[only].start.position, dims, pose, only, stageToChest)
            arms[only].start.updateWorldMatrix(False, True)
        # Arms: 3 fixed refinement passes solve the wrist so the grasp point lands cleanly on target.
        body.getWorldQuaternion(qB)
        for i_2 in range(2):
            if only is not None and only != i_2:
                continue
            hnd = pose.hands[i_2]
            arm = arms[i_2]
            rig = arm.rig
            shp = resolveHandShape(hnd.shape)
            rig.setShape(shp)

            grasp = rig.contact if truthy(rig.contact) else shp.grasp
            tmpA.set(grasp[0] * handScale, grasp[1] * handScale, grasp[2] * handScale).applyEuler(rig.root.rotation)
            gx = tmpA.x
            gy = tmpA.y
            gz = tmpA.z

            toBody(hnd.pos, goalV)
            _bendObj.swivel = hnd.swivel or 0
            _bendObj.floor = None if nil(hnd.floor) else toBody([r.x, hnd.floor, r.z], tmpB).y
            _bendObj.softZone = default(hnd.softZone, None)
            _bendObj.carry = hnd.elbowCarry or 0
            _bendObj.spread = hnd.elbowSpread or 0

            hasLockQuat = False
            if truthy(hnd.quat) and default(hnd.hold, 1) > 0:
                # Decompose orthonormal rotation from scaled `mLocal` so non-unit figure scales never corrupt wrist lock!
                mLocal.decompose(_decompPos, qA, _decompScale)
                qA.normalize().invert()
                qLock.set(hnd.quat[0], hnd.quat[1], hnd.quat[2], hnd.quat[3]).normalize().premultiply(qA).normalize()
                hasLockQuat = True

            wristV.copy(goalV)
            for pass_ in range(3):
                arm.solve(wristV, _bendObj)
                tmpC.subVectors(arm.end.position, arm.mid).normalize()
                arm.end.quaternion.setFromUnitVectors(FWD, tmpC)
                if hnd.roll:
                    arm.end.rotateZ(arm.side * hnd.roll)
                if hasLockQuat:
                    arm.end.quaternion.slerp(qLock, clamp(default(hnd.hold, 1)))
                wristV.copy(goalV).sub(tmpC.set(gx, gy, gz).applyQuaternion(arm.end.quaternion))
            arm.solve(wristV, _bendObj)

            st = state.hands[i_2]
            st.grasp.set(gx, gy, gz).applyQuaternion(arm.end.quaternion).add(arm.end.position).applyMatrix4(mLocal)
            st.wrist.copy(arm.end.position).applyMatrix4(mLocal)
            st.elbow.copy(arm.mid).applyMatrix4(mLocal)
            st.shoulder.copy(arm.shoulder.position).applyMatrix4(mLocal)
            st.target.set(hnd.pos[0], hnd.pos[1], hnd.pos[2])
            st.residual = st.grasp.distanceTo(st.target)
            st.elbowFloor = None if nil(hnd.floor) else hnd.floor
            poseGripTarget = next((g for g in pose.gripTargets if g and g.hand == i_2),
                undefined) or None if isinstance(pose.gripTargets, list) else None
            st.grip = default(default(hnd.gripAnchor if nil(hnd.grip) else hnd.grip, poseGripTarget), None)

        if only is not None:
            src = arms[only]
            start, a, b, shoulder, joint, end = src.start, src.a, src.b, src.shoulder, src.joint, src.end
            for o in [start, a, b, shoulder, joint, end]:
                o.updateWorldMatrix(False, True)
            lastPose = pose
            return pose
        updateGarments(pose)
        root.updateWorldMatrix(False, True)
        lastPose = pose
        return pose

    figure = None

    def restPose(rootSpec, opts=undefined, *_):
        """Neutral standing, seated, or stooped elder pose for a root placement. Pure function of its arguments."""
        posture, seatHeight, footForward = fields(opts, posture=defaultPosture, seatHeight=0.45, footForward=None)
        r = Obj(x=rootSpec.x, y=rootSpec.y if truthy(rootSpec.y) else 0, z=rootSpec.z, yaw=rootSpec.yaw or 0)
        sn = math.sin(r.yaw)
        cs = math.cos(r.yaw)
        def at(lx=undefined, ly=undefined, lz=undefined, *_):
            return [r.x + lx * cs + lz * sn, r.y + ly, r.z - lx * sn + lz * cs]
        seated = posture == "seated"
        elder = posture == "elder"
        hipY = seatHeight + dims.seatDrop if seated else dims.hipRest - 0.024 * scale if elder else dims.hipRest
        ff = (0.36 * scale if seated else 0) if nil(footForward) else footForward
        # Natural proportions hang wrists at ~48.2% of standing height (ANSUR II adult mean: 0.853 / 1.768 = 0.4825).
        standHandDrop = 0.140 if natural else 0.256
        elderSpine = Obj(lumbar=Obj(pitch=0.07, yaw=0, roll=0), thoracic=Obj(pitch=0.24, yaw=0, roll=0),
            cervical=Obj(pitch=-0.14, yaw=0, roll=0)) if elder else None
        pose = Obj(root=r, hips=Obj(dx=0, dy=hipY, dz=-0.018 * scale if elder else 0, pitch=0.05 if elder else 0, yaw=0,
            roll=0), spine=Obj(pitch=0.31 if elder else 0, yaw=0, roll=0), head=Obj(pitch=-0.10 if elder else 0, yaw=0,
            roll=0), chestLift=0, shoulderBreath=0, spineDistribution=elderSpine, garmentLag=None,
            feet=[Obj(pos=at(side * (0.112 if seated else 0.106 if elder else RIG.stance) * scale, 0, ff),
            yaw=r.yaw + side * (0.06 if seated else 0.09), pitch=0, toeBend=0, planted=True) for side in [-1, 1]],
            hands=[Obj(pos=at(side * 0.175 * scale, hipY + 0.07 * scale, 0.3 * scale) if seated else at(side * 0.202
            * build * scale, hipY - (standHandDrop + (0.018 if elder else 0)) * scale,
            (0.092 if elder else 0.048) * scale), quat=None, hold=0, swivel=-0.58 if seated and armPosture != "relaxed"
            else standingSwivel, roll=0 if seated else -1.32, floor=None, shape=HAND_PRESETS.rest_flat if seated
            else HAND_PRESETS.relaxed) for side in [-1, 1]])
        if figure and figure.garments:
            _body_outline.adjustRestHands(figure, pose, Obj(posture="seated" if seated else "standing",
                seatHeight=seatHeight, footForward=footForward))
            if not seated and (natural or elder):
                naturalY = r.y + hipY - (standHandDrop + (0.018 if elder else 0)) * scale
                for i in range(2):
                    put(pose.hands[i].pos, 1, naturalY)
        return pose

    applyPose(restPose(Obj(x=opts.x if truthy(opts.x) else 0, y=opts.y if truthy(opts.y) else 0,
        z=opts.z if truthy(opts.z) else 0, yaw=opts.yaw or 0)))

    def pose(*_):
        return lastPose
    def stagePoint(obj, out=undefined, *_):
        if out is undefined:
            out = V()
        obj.getWorldPosition(out)
        return root.parent.worldToLocal(out) if root.parent else out
    def stageQuat(obj, out=undefined, *_):
        if out is undefined:
            out = T.Quaternion()
        obj.getWorldQuaternion(out)
        return out.premultiply(root.parent.getWorldQuaternion(qA).invert()) if root.parent else out
    figure = with_getters(Obj(name=name, root=root, body=body, hips=hips, spine=spine, lumbar=lumbar, thoracic=thoracic,
        cervical=cervical, spineBones=freeze_data(Obj(lumbar=lumbar, thoracic=thoracic, cervical=cervical)),
        standingSwivel=standingSwivel, head=head, hat=hat, scale=scale, build=build, proportions=proportions,
        trunkShape=trunkShape, posture=defaultPosture, dims=dims, limbs=limbs, arms=arms, legs=legs, hands=hands,
        feetPivots=freeze_data([legs[0].toePivot, legs[1].toePivot]), panels=panels, state=state, applyPose=applyPose,
        restPose=restPose, pose=undefined, stagePoint=stagePoint, stageQuat=stageQuat), pose=pose)
    root.userData.figure = figure
    _body_outline.registerApplyPose(figure, applyPose)
    if onePiece:
        cut = GARMENT_CUTS[coat]
        # Coat-matched self-faced lapel material (never a jarring white strip in bright themes).
        def fn_2():
            c = coatMat.color.clone().multiplyScalar(0.80 if coat == "frockCoat"
                else 0.84) if truthy(coatMat.color) else T.Color("#302C2A")
            return K.mat(f"#{text(c.getHexString())}", 0.72 if coat == "frockCoat" else 0.84, 0.02,
                Obj(name=f"{text(name)}.lapelMat"))
        selfLapelMat = fn_2()
        hasLapels = bool(cut.lapels or hasCoat or collar == "lapel")
        waistcoatMat = opts.waistcoatMat or K.mat("#2A2628", 0.74, 0.02,
            Obj(name=f"{text(name)}.waistcoatMat")) if cut.waistcoat else None
        btnMat = (K.mat("#221F20", 0.42, 0.18, Obj(name=f"{text(name)}.jetBtn")) if coat == "frockCoat"
            else m.coal) if cut.buttons else None
        waistcoatBtnMat = K.mat("#8F7648", 0.38, 0.52, Obj(name=f"{text(name)}.brassBtn")) if cut.waistcoat else None
        dressFigure(K, figure, Obj(top=Obj(material=torsoMat, hem=cut.hem, flare=cut.flare, spare=cut.spare,
            cloth=cut.cloth, buttons=btnMat, lapels=opts.lapelMat or selfLapelMat if hasLapels else None,
            lapelStyle=cut.lapels or "notched", waistSeam=bool(cut.waistSeam), waistcoat=waistcoatMat,
            waistcoatButtons=waistcoatBtnMat, sash=opts.sashMat or selfLapelMat if cut.sash else None,
            shirtSleeve=isShirtSleeve), apron=Obj(material=apronMat, bib=None if apron == "waist" else undefined)
            if apron else None))
        # Ensure restPose re-drapes cleanly after dressFigure attaches garments (e.g. elder / natural).
        if defaultPosture != "standing" or natural:
            figure.applyPose(restPose(Obj(x=opts.x if truthy(opts.x) else 0, y=opts.y if truthy(opts.y) else 0,
                z=opts.z if truthy(opts.z) else 0, yaw=opts.yaw or 0)))
    if modelledShoes:
        _footwear.wearFootwear(K, figure, footwear)
    if modelledHair:
        dressHair(K, figure, hair)
    return figure

_blendSpine = Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0, yaw=0, roll=0), cervical=Obj(pitch=0, yaw=0,
    roll=0))
_blendQa = T.Quaternion()
_blendQb = T.Quaternion()
_blendEuler = T.Euler(0, 0, 0, "YXZ")
_blendOffA = [0, 0, 0]
_blendOffB = [0, 0, 0]
_blendAnkA = [0, 0, 0]
_blendAnkB = [0, 0, 0]
_blendKneeA = [0, 0, 0]
_blendKneeB = [0, 0, 0]

_LJ_UP = T.Vector3(0, 1, 0)
_ljEuler = T.Euler(0, 0, 0, "YXZ")
_ljHip = T.Vector3()
_ljTmp = T.Vector3()
_ljOrigin = [0, 0, 0]
_ljTarget = [0, 0, 0]
_ljRef = [0, 0, 0]
_ljOpts = Obj(limbType="leg", refVector=_ljRef, softZone=0.004 * (RIG.thigh + RIG.shin))
_ljIkOut = Obj(mid=[0, 0, 0], end=[0, 0, 0], upperDir=[0, 0, 0], lowerDir=[0, 0, 0], bendDir=[0, 0, 0])

def footAnkleOffsetUnit(f, fallbackYaw, out):
    """Scale=1 Perry 4-rocker ankle offset from a foot ground contact `(pos, yaw, pitch, toeBend)`."""
    pitch = f.pitch or 0
    toeBend = f.toeBend or 0
    yaw = f.yaw if is_finite(f.yaw) else fallbackYaw or 0
    pivot = RIG.ball if pitch > 0 else -RIG.heel if pitch < 0 else 0
    forePitch = max(0, pitch - toeBend)
    along = pivot - pivot * math.cos(pitch) + RIG.ankleY * math.sin(pitch) + (0.073 * (1 - math.cos(forePitch))
        if forePitch > 1e-6 else 0)
    up = RIG.ankleY * math.cos(pitch) + pivot * math.sin(pitch) + (0.073 * math.sin(forePitch) if forePitch > 1e-6
        else 0)
    out[0] = math.sin(yaw) * along
    out[1] = up
    out[2] = math.cos(yaw) * along
    return out

def isValidKnee(k):
    """True iff `k` is a finite non-zero 3-vector suitable for knee aim."""
    if not truthy(k) or len(k) < 3:
        return False
    x = k[0]
    y = k[1]
    z = k[2]
    return is_finite(x) and is_finite(y) and is_finite(z) and x * x + y * y + z * z > 1e-12

def isValidQuat(q):
    """True iff `q` is a finite non-zero 4-component quaternion."""
    if not truthy(q) or len(q) < 4:
        return False
    x = q[0]
    y = q[1]
    z = q[2]
    w = q[3]
    return is_finite(x) and is_finite(y) and is_finite(z) and is_finite(w) and x * x + y * y + z * z + w * w > 1e-12

def footKneeUnit(f, side, rootYaw, out):
    """Unit knee direction in root frame from `foot.knee` or default `(side * 0.08, 0, 1)` rotated by local foot yaw."""
    if isValidKnee(f.knee):
        x = f.knee[0]
        y = f.knee[1]
        z = f.knee[2]
        len_ = math.hypot(x, y, z)
        out[0] = div(x, len_)
        out[1] = div(y, len_)
        out[2] = div(z, len_)
        return out
    rYaw = rootYaw or 0
    fYaw = f.yaw if is_finite(f.yaw) else rYaw
    yawLocal = fYaw - rYaw
    cs = math.cos(yawLocal)
    sn = math.sin(yawLocal)
    rx = side * 0.08 * cs + sn
    rz = -side * 0.08 * sn + cs
    inv = div(1, math.hypot(rx, rz))
    out[0] = rx * inv
    out[1] = 0
    out[2] = rz * inv
    return out

def footStageQuat(f, fallbackYaw, qOut):
    """Stage-frame shoe quaternion from `foot.quat` (only when `foot.anklePos` is set) or ground `(pitch, yaw)`."""
    if truthy(f.anklePos) and isValidQuat(f.quat):
        return qOut.set(f.quat[0], f.quat[1], f.quat[2], f.quat[3]).normalize()
    fYaw = f.yaw if is_finite(f.yaw) else fallbackYaw or 0
    return qOut.setFromEuler(_blendEuler.set(f.pitch or 0, fYaw, 0, "YXZ"))

def writeStagePt(dst, x, y, z):
    if truthy(dst) and callable(get(dst, "set")):
        dst.set(x, y, z)
        return dst
    if truthy(dst):
        dst[0] = x
        dst[1] = y
        dst[2] = z
        return dst
    return [x, y, z]

def ensureFootPool(out):
    if out._pool:
        return out._pool
    if out._blendFootPool:
        return out._blendFootPool
    fp = Obj(anklePos=[[0, 0, 0], [0, 0, 0]], footKnee=[[0, 0, 0], [0, 0, 0]], footQuat=[[0, 0, 0, 1], [0, 0, 0, 1]],
        ankleOff=[[0, 0, 0, 0, 0, 0], [0, 0, 0, 0, 0, 0]])
    define_property(out, "_blendFootPool", Obj(enumerable=False, writable=False, value=fp))
    return fp

def blendFreeFootExtras(fa, fb, raYaw, rbYaw, i, t, fo, pool=None):
    """Blends optional free-foot fields (`anklePos`, `_ankleOff`, `knee`, `quat`) from `fa` -> `fb`
    into `fo` at weight `t`. Uses `pool` when provided (zero allocations), allocates fresh arrays
    when `pool` is null (no reference sharing), and never writes `knee: null` or `quat: null` onto
    plain feet that carry none.
    """
    side = 1 if i else -1
    omt = 1 - t

    if t <= 0 or t >= 1:
        src = fa if t <= 0 else fb
        if truthy(src.anklePos):
            ab = pool.anklePos[i] if pool else [0, 0, 0]
            ab[0] = src.anklePos[0]
            ab[1] = src.anklePos[1]
            ab[2] = src.anklePos[2]
            fo.anklePos = ab
            ao = src._ankleOff
            if truthy(ao) and len(ao) >= 6 and js_at(ao, 0) == js_at(src.anklePos, 0) and js_at(ao,
                    1) == js_at(src.anklePos, 1) and js_at(ao, 2) == js_at(src.anklePos, 2):
                dstOff = pool.ankleOff[i] if pool else [0, 0, 0, 0, 0, 0]
                for k in range(6):
                    dstOff[k] = ao[k]
                fo._ankleOff = dstOff
            elif has(fo, "_ankleOff"):
                remove_key(fo, "_ankleOff")
        else:
            if has(fo, "anklePos"):
                fo.anklePos = None
            if has(fo, "_ankleOff"):
                remove_key(fo, "_ankleOff")
        if isValidKnee(src.knee):
            kb = pool.footKnee[i] if pool else [0, 0, 0]
            kb[0] = src.knee[0]
            kb[1] = src.knee[1]
            kb[2] = src.knee[2]
            fo.knee = kb
        elif has(fo, "knee"):
            remove_key(fo, "knee")
        if truthy(src.anklePos) and isValidQuat(src.quat):
            qb = pool.footQuat[i] if pool else [0, 0, 0, 1]
            qb[0] = src.quat[0]
            qb[1] = src.quat[1]
            qb[2] = src.quat[2]
            qb[3] = src.quat[3]
            fo.quat = qb
        elif has(fo, "quat"):
            remove_key(fo, "quat")
        return

    # Free ankle position (and stature-scaling _ankleOff when blending with a grounded foot)
    if truthy(fa.anklePos) or truthy(fb.anklePos):
        hasOff = False
        def readEnd(f, rYaw, ankOut, offOut):
            nonlocal hasOff
            if truthy(f.anklePos):
                ankOut[0] = f.anklePos[0]
                ankOut[1] = f.anklePos[1]
                ankOut[2] = f.anklePos[2]
                ao = f._ankleOff
                if truthy(ao) and len(ao) >= 6 and js_at(ao, 0) == js_at(f.anklePos, 0) and js_at(ao,
                        1) == js_at(f.anklePos, 1) and js_at(ao, 2) == js_at(f.anklePos, 2):
                    offOut[0] = ao[3]
                    offOut[1] = ao[4]
                    offOut[2] = ao[5]
                    hasOff = True
                else:
                    offOut[0] = 0
                    offOut[1] = 0
                    offOut[2] = 0
            else:
                footAnkleOffsetUnit(f, rYaw, offOut)
                ankOut[0] = f.pos[0] + offOut[0]
                ankOut[1] = f.pos[1] + offOut[1]
                ankOut[2] = f.pos[2] + offOut[2]
                hasOff = True
        readEnd(fa, raYaw, _blendAnkA, _blendOffA)
        readEnd(fb, rbYaw, _blendAnkB, _blendOffB)
        ab = pool.anklePos[i] if pool else [0, 0, 0]
        ab[0] = _blendAnkA[0] * omt + _blendAnkB[0] * t
        ab[1] = _blendAnkA[1] * omt + _blendAnkB[1] * t
        ab[2] = _blendAnkA[2] * omt + _blendAnkB[2] * t
        fo.anklePos = ab
        if hasOff:
            dstOff = pool.ankleOff[i] if pool else [0, 0, 0, 0, 0, 0]
            dstOff[0] = ab[0]
            dstOff[1] = ab[1]
            dstOff[2] = ab[2]
            dstOff[3] = _blendOffA[0] * omt + _blendOffB[0] * t
            dstOff[4] = _blendOffA[1] * omt + _blendOffB[1] * t
            dstOff[5] = _blendOffA[2] * omt + _blendOffB[2] * t
            fo._ankleOff = dstOff
        elif has(fo, "_ankleOff"):
            remove_key(fo, "_ankleOff")
    else:
        if has(fo, "anklePos"):
            fo.anklePos = None
        if has(fo, "_ankleOff"):
            remove_key(fo, "_ankleOff")

    # Foot knee direction (never attach null onto plain feet)
    if isValidKnee(fa.knee) or isValidKnee(fb.knee):
        footKneeUnit(fa, side, raYaw, _blendKneeA)
        footKneeUnit(fb, side, rbYaw, _blendKneeB)
        kx = _blendKneeA[0] * omt + _blendKneeB[0] * t
        ky = _blendKneeA[1] * omt + _blendKneeB[1] * t
        kz = _blendKneeA[2] * omt + _blendKneeB[2] * t
        kl = math.hypot(kx, ky, kz)
        if kl < 1e-6:
            kx = side * 0.08
            ky = 0
            kz = 1
            kl = math.hypot(kx, kz)
        kb = pool.footKnee[i] if pool else [0, 0, 0]
        kb[0] = div(kx, kl)
        kb[1] = div(ky, kl)
        kb[2] = div(kz, kl)
        fo.knee = kb
    elif has(fo, "knee"):
        remove_key(fo, "knee")

    # Foot shoe quaternion (only counts together with anklePos; never attach null onto plain feet)
    if truthy(fa.anklePos) and isValidQuat(fa.quat) or truthy(fb.anklePos) and isValidQuat(fb.quat):
        footStageQuat(fa, raYaw, _blendQa)
        footStageQuat(fb, rbYaw, _blendQb)
        _blendQa.slerp(_blendQb, t).normalize()
        qb = pool.footQuat[i] if pool else [0, 0, 0, 1]
        qb[0] = _blendQa.x
        qb[1] = _blendQa.y
        qb[2] = _blendQa.z
        qb[3] = _blendQa.w
        fo.quat = qb
    elif has(fo, "quat"):
        remove_key(fo, "quat")

def legJoints(figure, pose, i, out=None):
    """Exact stage-frame `{ hip, knee, ankle }` of leg `i` (`0` right, `1` left) for `pose`,
    solving the same 2-bone IK that `figure.applyPose(pose)` draws. Zero allocations when
    `out` is supplied with pre-allocated `{ hip, knee, ankle }` arrays or `Vector3`s.
    """
    side = 1 if i else -1
    scale = figure.dims.scale
    invScale = div(1, scale)
    r = pose.root
    h = pose.hips
    f = pose.feet[i]
    rYaw = r.yaw or 0
    rY = r.y if truthy(r.y) else 0
    cs = math.cos(rYaw)
    sn = math.sin(rYaw)

    _ljEuler.set(h.pitch or 0, h.yaw or 0, h.roll or 0, "YXZ")
    _ljHip.set(side * RIG.hipX, 0, 0).applyEuler(_ljEuler)
    put(_ljOrigin, 0, _ljHip.x + (h.dx or 0) * invScale)
    put(_ljOrigin, 1, _ljHip.y + (h.dy or 0) * invScale)
    put(_ljOrigin, 2, _ljHip.z + (h.dz or 0) * invScale)

    fYaw = f.yaw if is_finite(f.yaw) else rYaw
    sx = sy = sz = undefined
    if truthy(f.anklePos):
        ao = f._ankleOff
        if truthy(ao) and len(ao) >= 6 and js_at(ao, 0) == js_at(f.anklePos, 0) and js_at(ao, 1) == js_at(f.anklePos,
                1) and js_at(ao, 2) == js_at(f.anklePos, 2):
            ds = scale - 1
            sx = f.anklePos[0] + ds * ao[3]
            sy = f.anklePos[1] + ds * ao[4]
            sz = f.anklePos[2] + ds * ao[5]
        else:
            sx = f.anklePos[0]
            sy = f.anklePos[1]
            sz = f.anklePos[2]
    else:
        pitch = f.pitch or 0
        toeBend = f.toeBend or 0
        pivot = RIG.ball * scale if pitch > 0 else -RIG.heel * scale if pitch < 0 else 0
        forePitch = max(0, pitch - toeBend)
        toeExtraLen = 0.073 * scale
        along = pivot - pivot * math.cos(pitch) + figure.dims.ankle * math.sin(pitch) + (toeExtraLen * (1
            - math.cos(forePitch)) if forePitch > 1e-6 else 0)
        up = figure.dims.ankle * math.cos(pitch) + pivot * math.sin(pitch) + (toeExtraLen * math.sin(forePitch)
            if forePitch > 1e-6 else 0)
        sx = f.pos[0] + math.sin(fYaw) * along
        sy = f.pos[1] + up
        sz = f.pos[2] + math.cos(fYaw) * along

    dx = sx - r.x
    dy = sy - rY
    dz = sz - r.z
    put(_ljTarget, 0, (dx * cs - dz * sn) * invScale)
    put(_ljTarget, 1, dy * invScale)
    put(_ljTarget, 2, (dx * sn + dz * cs) * invScale)

    if isValidKnee(f.knee):
        put(_ljRef, 0, f.knee[0])
        put(_ljRef, 1, f.knee[1])
        put(_ljRef, 2, f.knee[2])
    else:
        _ljTmp.set(side * 0.08, 0, 1).applyAxisAngle(_LJ_UP, fYaw - rYaw)
        put(_ljRef, 0, _ljTmp.x)
        put(_ljRef, 1, _ljTmp.y)
        put(_ljRef, 2, _ljTmp.z)

    solve2BoneSoftIK(_ljOrigin, _ljTarget, RIG.thigh, RIG.shin, 0, _ljOpts, _ljIkOut)

    res = out or Obj(hip=[0, 0, 0], knee=[0, 0, 0], ankle=[0, 0, 0])
    ox = _ljOrigin[0]
    oy = _ljOrigin[1]
    oz = _ljOrigin[2]
    kx = _ljIkOut.mid[0]
    ky = _ljIkOut.mid[1]
    kz = _ljIkOut.mid[2]
    ex = _ljIkOut.end[0]
    ey = _ljIkOut.end[1]
    ez = _ljIkOut.end[2]
    res.hip = writeStagePt(res.hip, r.x + scale * (ox * cs + oz * sn), rY + scale * oy,
        r.z + scale * (-ox * sn + oz * cs))
    res.knee = writeStagePt(res.knee, r.x + scale * (kx * cs + kz * sn), rY + scale * ky,
        r.z + scale * (-kx * sn + kz * cs))
    res.ankle = writeStagePt(res.ankle, r.x + scale * (ex * cs + ez * sn), rY + scale * ey,
        r.z + scale * (-ex * sn + ez * cs))
    return res

def blendPose(a, b, w):
    """Weighted blend of two poses (`w = 0` yields `a`, `w = 1` yields `b`)."""
    if w <= 0:
        return a
    if w >= 1:
        return b
    def num(x, y):
        return lerp(x or 0, y or 0, w)
    def vec(p=undefined, q=undefined):
        return [lerp(p[0], q[0], w), lerp(p[1], q[1], w), lerp(p[2], q[2], w)]
    def rot(p, q=undefined):
        return Obj(pitch=num(p.pitch, q.pitch), yaw=lerpAngle(p.yaw or 0, q.yaw or 0, w), roll=num(p.roll, q.roll))
    qa = _blendQa
    qb = _blendQb

    # When only one pose spells out its spine segments, the other gives the shares it is posed with.
    spineDistribution = None
    if a.spineDistribution or b.spineDistribution:
        da = a.spineDistribution or materializeSpineDistribution(a, _blendSpine)
        db = b.spineDistribution or materializeSpineDistribution(b, _blendSpine)
        spineDistribution = Obj(lumbar=rot(da.lumbar, db.lumbar), thoracic=rot(da.thoracic, db.thoracic),
            cervical=rot(da.cervical, db.cervical))

    garmentLag = None
    if a.garmentLag or b.garmentLag:
        garmentLag = Obj(trailPitch=num(get(a.garmentLag, "trailPitch"), get(b.garmentLag, "trailPitch")),
            lateralWhip=num(get(a.garmentLag, "lateralWhip"), get(b.garmentLag, "lateralWhip")))

    def fn(i):
        fa = a.feet[i]
        fb = b.feet[i]
        fo = Obj(pos=vec(fa.pos, fb.pos), yaw=lerpAngle(fa.yaw, fb.yaw, w), pitch=num(fa.pitch, fb.pitch),
            toeBend=num(fa.toeBend, fb.toeBend), planted=fa.planted and fb.planted and math.hypot(fa.pos[0] - fb.pos[0],
            fa.pos[1] - fb.pos[1], fa.pos[2] - fb.pos[2]) < 1e-9)
        blendFreeFootExtras(fa, fb, a.root.yaw or 0, b.root.yaw or 0, i, w, fo, None)
        return fo
    def fn_2(i):
        p = a.hands[i]
        q = b.hands[i]
        quat = None
        hold = 0
        if truthy(p.quat) and truthy(q.quat):
            quat = qa.fromArray(p.quat).slerp(qb.fromArray(q.quat), w).toArray()
            hold = num(default(p.hold, 1), default(q.hold, 1))
        elif truthy(p.quat):
            quat = p.quat
            hold = default(p.hold, 1) * (1 - w)
        elif truthy(q.quat):
            quat = q.quat
            hold = default(q.hold, 1) * w
        return Obj(pos=vec(p.pos, q.pos), quat=quat, hold=hold, swivel=num(p.swivel, q.swivel),
            elbowCarry=num(p.elbowCarry, q.elbowCarry), elbowSpread=num(p.elbowSpread, q.elbowSpread), roll=num(p.roll,
            q.roll), floor=(None if nil(q.floor) else q.floor) if nil(p.floor) else p.floor if nil(q.floor)
            else lerp(p.floor, q.floor, w), shape=blendHandShape(p.shape, q.shape, w))
    return Obj(root=Obj(x=num(a.root.x, b.root.x), y=num(a.root.y, b.root.y), z=num(a.root.z, b.root.z),
        yaw=lerpAngle(a.root.yaw, b.root.yaw, w)), hips=merge(Obj(dx=num(a.hips.dx, b.hips.dx), dy=num(a.hips.dy,
        b.hips.dy), dz=num(a.hips.dz, b.hips.dz)), rot(a.hips, b.hips)), spine=rot(a.spine, b.spine), head=rot(a.head,
        b.head), chestLift=num(a.chestLift, b.chestLift), shoulderBreath=num(a.shoulderBreath, b.shoulderBreath),
        spineDistribution=spineDistribution, garmentLag=garmentLag, feet=[fn(v) for v in [0, 1]],
        hands=[fn_2(v) for v in [0, 1]])

def clonePose(p):
    """Deep copy so a controller can modify a pose without mutating its source."""
    def fn(f):
        c = merge(f, pos=slice_of(f.pos), anklePos=list(f.anklePos) if truthy(f.anklePos) else undefined,
            contactPoint=slice_of(f.contactPoint) if truthy(f.contactPoint) else undefined)
        if truthy(f.knee):
            c.knee = list(f.knee)
        elif has(c, "knee"):
            remove_key(c, "knee")
        if truthy(f.quat):
            c.quat = list(f.quat)
        elif has(c, "quat"):
            remove_key(c, "quat")
        if f._ankleOff:
            c._ankleOff = list(f._ankleOff)
        elif has(c, "_ankleOff"):
            remove_key(c, "_ankleOff")
        return c
    def fn_2(h):
        c = merge(h, pos=slice_of(h.pos), quat=slice_of(h.quat) if truthy(h.quat) else None)
        # A shape may live in a reused buffer; the clone keeps its own copy.
        if h.shape:
            c.shape = ownHandShape(h.shape)
        return c
    return Obj(root=merge(p.root), hips=merge(p.hips), spine=merge(p.spine), head=merge(p.head),
        chestLift=p.chestLift or 0, shoulderBreath=p.shoulderBreath or 0, wristLocked=bool(p.wristLocked),
        spineDistribution=Obj(lumbar=merge(p.spineDistribution.lumbar), thoracic=merge(p.spineDistribution.thoracic),
        cervical=merge(p.spineDistribution.cervical)) if p.spineDistribution else None,
        garmentLag=merge(p.garmentLag) if p.garmentLag else None, gripTargets=[merge(g) if g else g
        for g in p.gripTargets] if isinstance(p.gripTargets, list) else undefined, feet=[fn(v) for v in p.feet],
        hands=[fn_2(v) for v in p.hands])

def blendPoseInto(out, a, b, w):
    """Zero-GC in-place pose blend into a preallocated `out` pose buffer (`w = 0 -> a`, `w = 1 -> b`).
    Produces bit-identical values to `blendPose(a, b, w)` while reusing nested objects and arrays.
    """
    if not out or not is_object(out):
        raise JsTypeError("blendPoseInto: preallocated out pose buffer is required")
    t = 0 if w <= 0 else 1 if w >= 1 else w
    omt = 1 - t

    ra = a.root
    rb = b.root
    ro = out.root
    ro.x = (ra.x if truthy(ra.x) else 0) * omt + (rb.x if truthy(rb.x) else 0) * t
    ro.y = (ra.y if truthy(ra.y) else 0) * omt + (rb.y if truthy(rb.y) else 0) * t
    ro.z = (ra.z if truthy(ra.z) else 0) * omt + (rb.z if truthy(rb.z) else 0) * t
    ro.yaw = ra.yaw if t == 0 else rb.yaw if t == 1 else lerpAngle(ra.yaw, rb.yaw, t)

    ha = a.hips
    hb = b.hips
    ho = out.hips
    ho.dx = (ha.dx or 0) * omt + (hb.dx or 0) * t
    ho.dy = (ha.dy or 0) * omt + (hb.dy or 0) * t
    ho.dz = (ha.dz or 0) * omt + (hb.dz or 0) * t
    ho.pitch = (ha.pitch or 0) * omt + (hb.pitch or 0) * t
    ho.yaw = ha.yaw or 0 if t == 0 else hb.yaw or 0 if t == 1 else lerpAngle(ha.yaw or 0, hb.yaw or 0, t)
    ho.roll = (ha.roll or 0) * omt + (hb.roll or 0) * t

    sa = a.spine
    sb = b.spine
    so = out.spine
    so.pitch = (sa.pitch or 0) * omt + (sb.pitch or 0) * t
    so.yaw = sa.yaw or 0 if t == 0 else sb.yaw or 0 if t == 1 else lerpAngle(sa.yaw or 0, sb.yaw or 0, t)
    so.roll = (sa.roll or 0) * omt + (sb.roll or 0) * t

    hda = a.head
    hdb = b.head
    hdo = out.head
    hdo.pitch = (hda.pitch or 0) * omt + (hdb.pitch or 0) * t
    hdo.yaw = hda.yaw or 0 if t == 0 else hdb.yaw or 0 if t == 1 else lerpAngle(hda.yaw or 0, hdb.yaw or 0, t)
    hdo.roll = (hda.roll or 0) * omt + (hdb.roll or 0) * t

    out.chestLift = (a.chestLift or 0) * omt + (b.chestLift or 0) * t
    out.shoulderBreath = (a.shoulderBreath or 0) * omt + (b.shoulderBreath or 0) * t

    if t == 0:
        out.spineDistribution = a.spineDistribution or None
    elif t == 1:
        out.spineDistribution = b.spineDistribution or None
    elif a.spineDistribution or b.spineDistribution:
        da = a.spineDistribution or materializeSpineDistribution(a, _blendSpine)
        db = b.spineDistribution or materializeSpineDistribution(b, _blendSpine)
        sd = out._sdBuf
        if not sd:
            sd = out._sdBuf = Obj(lumbar=Obj(pitch=0, yaw=0, roll=0), thoracic=Obj(pitch=0, yaw=0, roll=0),
                cervical=Obj(pitch=0, yaw=0, roll=0))
        la = da.lumbar
        lb = db.lumbar
        sd.lumbar.pitch = (la.pitch or 0) * omt + (lb.pitch or 0) * t
        sd.lumbar.yaw = lerpAngle(la.yaw or 0, lb.yaw or 0, t)
        sd.lumbar.roll = (la.roll or 0) * omt + (lb.roll or 0) * t
        ta = da.thoracic
        tb = db.thoracic
        sd.thoracic.pitch = (ta.pitch or 0) * omt + (tb.pitch or 0) * t
        sd.thoracic.yaw = lerpAngle(ta.yaw or 0, tb.yaw or 0, t)
        sd.thoracic.roll = (ta.roll or 0) * omt + (tb.roll or 0) * t
        ca = da.cervical
        cb = db.cervical
        sd.cervical.pitch = (ca.pitch or 0) * omt + (cb.pitch or 0) * t
        sd.cervical.yaw = lerpAngle(ca.yaw or 0, cb.yaw or 0, t)
        sd.cervical.roll = (ca.roll or 0) * omt + (cb.roll or 0) * t
        out.spineDistribution = sd
    else:
        out.spineDistribution = None

    if a.garmentLag or b.garmentLag:
        gl = out._glBuf
        if not gl:
            gl = out._glBuf = Obj(trailPitch=0, lateralWhip=0)
        gl.trailPitch = (get(a.garmentLag, "trailPitch") or 0) * omt + (get(b.garmentLag, "trailPitch") or 0) * t
        gl.lateralWhip = (get(a.garmentLag, "lateralWhip") or 0) * omt + (get(b.garmentLag, "lateralWhip") or 0) * t
        out.garmentLag = gl
    else:
        out.garmentLag = None

    for i in range(2):
        fa = a.feet[i]
        fb = b.feet[i]
        fo = out.feet[i]
        fap = fa.pos
        fbp = fb.pos
        fop = fo.pos
        fop[0] = fap[0] * omt + fbp[0] * t
        fop[1] = fap[1] * omt + fbp[1] * t
        fop[2] = fap[2] * omt + fbp[2] * t
        fo.yaw = fa.yaw if t == 0 else fb.yaw if t == 1 else lerpAngle(fa.yaw, fb.yaw, t)
        fo.pitch = (fa.pitch or 0) * omt + (fb.pitch or 0) * t
        fo.toeBend = (fa.toeBend or 0) * omt + (fb.toeBend or 0) * t
        if t == 0:
            fo.planted = bool(fa.planted)
        elif t == 1:
            fo.planted = bool(fb.planted)
        elif fa.planted and fb.planted:
            dx = fap[0] - fbp[0]
            dy = fap[1] - fbp[1]
            dz = fap[2] - fbp[2]
            fo.planted = dx * dx + dy * dy + dz * dz < 1e-18
        else:
            fo.planted = False
        if truthy(fa.anklePos) or truthy(fb.anklePos) or truthy(fa.knee) or truthy(fb.knee) or truthy(fa.quat) or truthy(fb.quat) or has(fo,
                "knee") or has(fo, "quat") or has(fo, "_ankleOff"):
            blendFreeFootExtras(fa, fb, ra.yaw or 0, rb.yaw or 0, i, t, fo, ensureFootPool(out))
        elif has(fo, "anklePos"):
            fo.anklePos = None

        p = a.hands[i]
        q = b.hands[i]
        hOut = out.hands[i]
        pp = p.pos
        qp = q.pos
        hp = hOut.pos
        hp[0] = pp[0] * omt + qp[0] * t
        hp[1] = pp[1] * omt + qp[1] * t
        hp[2] = pp[2] * omt + qp[2] * t

        pq = p.quat
        qq = q.quat
        if t == 0:
            if truthy(pq):
                qb = hOut._qBuf or set_item(hOut, "_qBuf", [0, 0, 0, 1])
                qb[0] = pq[0]
                qb[1] = pq[1]
                qb[2] = pq[2]
                qb[3] = pq[3]
                hOut.quat = qb
            else:
                hOut.quat = None
            hOut.hold = (1 if truthy(pq) else 0) if nil(p.hold) else p.hold
        elif t == 1:
            if truthy(qq):
                qb = hOut._qBuf or set_item(hOut, "_qBuf", [0, 0, 0, 1])
                qb[0] = qq[0]
                qb[1] = qq[1]
                qb[2] = qq[2]
                qb[3] = qq[3]
                hOut.quat = qb
            else:
                hOut.quat = None
            hOut.hold = (1 if truthy(qq) else 0) if nil(q.hold) else q.hold
        elif truthy(pq) and truthy(qq):
            _blendQa.set(pq[0], pq[1], pq[2], pq[3])
            _blendQb.set(qq[0], qq[1], qq[2], qq[3])
            _blendQa.slerp(_blendQb, t)
            qb = hOut._qBuf or set_item(hOut, "_qBuf", [0, 0, 0, 1])
            qb[0] = _blendQa.x
            qb[1] = _blendQa.y
            qb[2] = _blendQa.z
            qb[3] = _blendQa.w
            hOut.quat = qb
            hOut.hold = default(p.hold, 1) * omt + default(q.hold, 1) * t
        elif truthy(pq):
            qb = hOut._qBuf or set_item(hOut, "_qBuf", [0, 0, 0, 1])
            qb[0] = pq[0]
            qb[1] = pq[1]
            qb[2] = pq[2]
            qb[3] = pq[3]
            hOut.quat = qb
            hOut.hold = default(p.hold, 1) * omt
        elif truthy(qq):
            qb = hOut._qBuf or set_item(hOut, "_qBuf", [0, 0, 0, 1])
            qb[0] = qq[0]
            qb[1] = qq[1]
            qb[2] = qq[2]
            qb[3] = qq[3]
            hOut.quat = qb
            hOut.hold = default(q.hold, 1) * t
        else:
            hOut.quat = None
            hOut.hold = 0

        hOut.swivel = (p.swivel or 0) * omt + (q.swivel or 0) * t
        hOut.elbowCarry = (p.elbowCarry or 0) * omt + (q.elbowCarry or 0) * t
        hOut.elbowSpread = (p.elbowSpread or 0) * omt + (q.elbowSpread or 0) * t
        hOut.roll = (p.roll or 0) * omt + (q.roll or 0) * t
        hOut.floor = default(p.floor, None) if t == 0 else default(q.floor, None) if t == 1 else (None if nil(q.floor)
            else q.floor) if nil(p.floor) else p.floor if nil(q.floor) else p.floor * omt + q.floor * t
        if t == 0 or p.shape == q.shape:
            hOut.shape = p.shape
        elif t == 1:
            hOut.shape = q.shape
        else:
            sa_2 = resolveHandShape(p.shape)
            sb_2 = resolveHandShape(q.shape)
            BLEND_W[0] = t
            if truthy(sa_2.joints) or truthy(sb_2.joints):
                blendShapeTo(sa_2, sb_2, set_item(hOut, "shape", hOut._shapeBuf or set_item(hOut, "_shapeBuf",
                    createHandShapeBuffer())))
            else:
                blendMittShapeTo(sa_2, sb_2, set_item(hOut, "shape", hOut._mittBuf or set_item(hOut, "_mittBuf",
                    createMittBlendBuffer())))
    return out

